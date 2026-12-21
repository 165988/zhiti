use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db::{self, AppState};
use crate::migrate::{self, MigrationReport};
use crate::paths::{self, StorageState};
use crate::store;

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

#[tauri::command(async)]
pub fn storage_state(app: AppHandle) -> StorageState {
    paths::state_of(&app)
}

#[tauri::command(async)]
pub fn storage_migrate(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MigrationReport, String> {
    let dir = paths::resolve_dir(&app);
    let report = migrate::migrate_dir(&dir)?;
    let conn = db::open(&dir)?;
    *state.conn.lock().map_err(error)? = Some(conn);
    Ok(report)
}

#[tauri::command(async)]
pub fn storage_change_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    new_dir: String,
) -> Result<StorageState, String> {
    let target = PathBuf::from(new_dir.trim());
    if target.as_os_str().is_empty() {
        return Err("请选择有效的存储目录".to_string());
    }
    let current = paths::resolve_dir(&app);
    if current == target {
        paths::ensure_layout(&target)?;
        return Ok(paths::state_of(&app));
    }
    if target.join(paths::DB_FILE).exists() {
        return Err("目标目录已有知题数据，请选择空目录或先在设置中备份".to_string());
    }
    if paths::has_legacy_data(&target) {
        return Err("目标目录包含旧版数据，请选择空目录".to_string());
    }

    fs::create_dir_all(&target).map_err(error)?;
    paths::ensure_layout(&target)?;

    let mut guard = state.conn.lock().map_err(error)?;
    if let Some(conn) = guard.as_ref() {
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(error)?;
    }
    *guard = None;

    if let Err(failure) = paths::copy_data(&current, &target) {
        *guard = Some(db::open(&current)?);
        return Err(format!("复制数据目录失败：{failure}"));
    }
    if let Err(failure) = paths::write_config(&app, &target) {
        *guard = Some(db::open(&current)?);
        return Err(failure);
    }
    match db::open(&target) {
        Ok(conn) => {
            *guard = Some(conn);
            Ok(paths::state_of(&app))
        }
        Err(failure) => {
            let _ = paths::write_config(&app, &current);
            *guard = Some(db::open(&current)?);
            Err(format!("打开新数据目录失败：{failure}"))
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSize {
    pub db: u64,
    pub media: u64,
    pub files: u64,
    pub total: u64,
}

#[tauri::command(async)]
pub fn storage_size(app: AppHandle) -> StorageSize {
    let dir = paths::resolve_dir(&app);
    let db = paths::file_size(&dir.join(paths::DB_FILE));
    let media = paths::dir_size(&dir.join(paths::MEDIA_DIR));
    let files = paths::dir_size(&dir.join(paths::SOURCE_DIR));
    StorageSize {
        db,
        media,
        files,
        total: db + media + files,
    }
}

#[tauri::command(async)]
pub fn storage_open_dir(app: AppHandle) -> Result<(), String> {
    let dir = paths::resolve_dir(&app);
    paths::ensure_layout(&dir)?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开目录失败：{e}"))?;
    }

    Ok(())
}

#[tauri::command(async)]
pub fn storage_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    dest_dir: String,
) -> Result<String, String> {
    db::ensure_ready(&app, &state)?;
    let dest = PathBuf::from(dest_dir.trim());
    if dest.as_os_str().is_empty() {
        return Err("请选择备份目录".to_string());
    }
    let target = dest.join(format!("zhiti-backup-{}", paths::timestamp()));
    fs::create_dir_all(&target).map_err(error)?;

    let db_path = target.join(paths::DB_FILE);
    let counts = {
        let guard = db::lock_mut(&state)?;
        let conn = db::connection_ref(&guard)?;
        conn.execute("VACUUM INTO ?1", [db_path.to_string_lossy().as_ref()])
            .map_err(|e| format!("创建数据库快照失败：{e}"))?;
        store::data_counts(conn)?
    };

    let dir = paths::resolve_dir(&app);
    paths::copy_dir_all(&dir.join(paths::MEDIA_DIR), &target.join(paths::MEDIA_DIR))?;
    paths::copy_dir_all(
        &dir.join(paths::SOURCE_DIR),
        &target.join(paths::SOURCE_DIR),
    )?;
    paths::write_text_atomic(
        &target.join("manifest.json"),
        &serde_json::to_string_pretty(&json!({
            "createdAt": paths::timestamp(),
            "version": env!("CARGO_PKG_VERSION"),
            "counts": counts
        }))
        .map_err(error)?,
    )?;
    Ok(target.to_string_lossy().to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub data_dir: String,
    pub schema_version: i64,
    pub counts: serde_json::Value,
    pub size: StorageSize,
}

#[tauri::command(async)]
pub fn db_info(app: AppHandle, state: State<'_, AppState>) -> Result<DbInfo, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let counts = store::data_counts(conn)?;
    let schema_version = store::schema_version(conn)?;
    drop(guard);
    let size = storage_size(app.clone());
    Ok(DbInfo {
        data_dir: paths::resolve_dir(&app).to_string_lossy().to_string(),
        schema_version,
        counts,
        size,
    })
}

fn allowed_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .as_deref(),
        Some("pdf" | "zip")
    )
}

#[tauri::command(async)]
pub fn export_write_file(app: AppHandle, path: String, data_base64: String) -> Result<(), String> {
    let target = PathBuf::from(path.trim());
    if target.as_os_str().is_empty() {
        return Err("未选择保存路径".to_string());
    }
    if !target.is_absolute() {
        return Err("导出路径必须是绝对路径".to_string());
    }
    if !allowed_extension(&target) {
        return Err("仅支持导出为 PDF / ZIP 文件".to_string());
    }
    if target.is_dir() {
        return Err("导出路径是文件夹，请选择文件名".to_string());
    }

    let data_dir = paths::resolve_dir(&app);
    if paths::is_inside(&target, &data_dir) {
        return Err("不能把导出文件写入数据目录内部".to_string());
    }
    if let Ok(config_dir) = app.path().app_config_dir() {
        if paths::is_inside(&target, &config_dir) {
            return Err("不能把导出文件写入应用配置目录".to_string());
        }
    }

    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("文件数据解码失败：{e}"))?;
    if bytes.len() as u64 > 2 * 1024 * 1024 * 1024 {
        return Err("导出文件超过 2 GB 限制".to_string());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(error)?;
    }
    let tmp = target.with_file_name(format!(
        ".{}.{}.tmp",
        target
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("export"),
        uuid::Uuid::new_v4()
    ));
    fs::write(&tmp, &bytes).map_err(|e| format!("写入文件失败：{e}"))?;
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("保存文件失败：{e}")
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allows_export_file_extensions() {
        assert!(allowed_extension(Path::new("C:/tmp/a.pdf")));
        assert!(allowed_extension(Path::new("C:/tmp/a.PDF")));
        assert!(allowed_extension(Path::new("C:/tmp/a.zip")));
        assert!(!allowed_extension(Path::new("C:/tmp/a.exe")));
        assert!(!allowed_extension(Path::new("C:/tmp/a")));
    }
}
