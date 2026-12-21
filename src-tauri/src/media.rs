use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State};

use crate::db::{self, AppState};
use crate::paths;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GcReport {
    pub removed: usize,
    pub bytes: u64,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

pub fn media_dir(app: &AppHandle) -> PathBuf {
    paths::resolve_dir(app).join(paths::MEDIA_DIR)
}

fn extension_for(mime: &str) -> Option<&'static str> {
    match mime.to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

pub fn is_valid_key(key: &str) -> bool {
    let Some((stem, ext)) = key.split_once('.') else {
        return false;
    };
    if stem.len() < 8 || stem.len() > 64 {
        return false;
    }
    if !matches!(ext, "jpg" | "png" | "webp") {
        return false;
    }
    stem.chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

pub fn write_media(dir: &Path, mime: &str, bytes: &[u8]) -> Result<String, String> {
    let ext = extension_for(mime).ok_or_else(|| format!("不支持的图片类型：{mime}"))?;
    fs::create_dir_all(dir).map_err(error)?;
    let key = format!("{}.{}", uuid::Uuid::new_v4(), ext);
    let target = dir.join(&key);
    let tmp = dir.join(format!("{key}.tmp"));
    fs::write(&tmp, bytes).map_err(|e| format!("写入图片失败：{e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("保存图片失败：{e}"))?;
    Ok(key)
}

/// 从 `data:image/...;base64,...` 中取出 MIME 与字节；不是图片 dataURL 时返回 None。
pub fn extract_data_url(value: &str) -> Option<(String, Vec<u8>)> {
    let (header, payload) = value.split_once(',')?;
    let header = header.strip_prefix("data:")?;
    let (mime, encoding) = header.split_once(';')?;
    if !encoding.eq_ignore_ascii_case("base64") {
        return None;
    }
    extension_for(mime)?;
    let bytes = STANDARD.decode(payload.as_bytes()).ok()?;
    Some((mime.to_string(), bytes))
}

pub fn media_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    if !is_valid_key(key) {
        return Err("非法的图片标识".to_string());
    }
    Ok(media_dir(app).join(key))
}

#[tauri::command(async)]
pub fn media_put(
    app: AppHandle,
    _state: State<'_, AppState>,
    mime: String,
    data_base64: String,
) -> Result<String, String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("图片数据解码失败：{e}"))?;
    write_media(&media_dir(&app), &mime, &bytes)
}

#[tauri::command(async)]
pub fn media_get(
    app: AppHandle,
    _state: State<'_, AppState>,
    key: String,
) -> Result<Response, String> {
    let path = media_path(&app, &key)?;
    let bytes = fs::read(&path).map_err(|e| format!("读取图片失败：{e}"))?;
    Ok(Response::new(bytes))
}

fn collect_refs(text: &str, out: &mut HashSet<String>) {
    let mut rest = text;
    while let Some(index) = rest.find("media:") {
        let tail = &rest[index + "media:".len()..];
        let end = tail
            .find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.'))
            .unwrap_or(tail.len());
        let key = &tail[..end];
        if is_valid_key(key) {
            out.insert(key.to_string());
        }
        rest = &tail[end..];
    }
}

pub fn referenced_keys(state: &AppState) -> Result<HashSet<String>, String> {
    let guard = db::lock_mut(state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare("SELECT image_key, answer_image_key, content FROM questions")
        .map_err(error)?;
    let mut rows = stmt.query([]).map_err(error)?;
    let mut keys = HashSet::new();
    while let Some(row) = rows.next().map_err(error)? {
        for index in 0..2 {
            if let Some(key) = row.get::<_, Option<String>>(index).map_err(error)? {
                if is_valid_key(&key) {
                    keys.insert(key);
                }
            }
        }
        if let Some(content) = row.get::<_, Option<String>>(2).map_err(error)? {
            collect_refs(&content, &mut keys);
        }
    }
    Ok(keys)
}

#[tauri::command(async)]
pub fn media_gc(app: AppHandle, state: State<'_, AppState>) -> Result<GcReport, String> {
    gc(&app, &state)
}

/// 延迟合并 GC：删除题目/试卷后不再每次立即全表扫描 + 目录遍历，
/// 5 秒窗口内的多次删除合并为一次清理；设置页仍可手动触发 media_gc。
pub fn schedule_gc(app: &AppHandle, state: &AppState) {
    if state.gc_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        let state = handle.state::<AppState>();
        state.gc_pending.store(false, Ordering::SeqCst);
        let _ = gc(&handle, &state);
    });
}

pub fn gc(app: &AppHandle, state: &AppState) -> Result<GcReport, String> {
    db::ensure_ready(app, state)?;
    let references = referenced_keys(state)?;
    let dir = media_dir(app);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(GcReport {
            removed: 0,
            bytes: 0,
        });
    };
    let now = SystemTime::now();
    let mut removed = 0usize;
    let mut bytes = 0u64;

    for entry in entries.filter_map(|entry| entry.ok()) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        // 写入失败遗留的 {key}.tmp 孤儿文件一并回收
        let is_tmp = name.ends_with(".tmp");
        if references.contains(name) || (!is_valid_key(name) && !is_tmp) {
            continue;
        }
        // 刚写入的图片可能还没落库，保留一小时避免误删
        let recent = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .map(|age| age < Duration::from_secs(3600))
            .unwrap_or(false);
        if recent {
            continue;
        }
        let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        if fs::remove_file(&path).is_ok() {
            removed += 1;
            bytes += size;
        }
    }

    Ok(GcReport { removed, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_media_keys() {
        let key = "123e4567-e89b-12d3-a456-426614174000.jpg";
        assert!(is_valid_key(key));
        assert!(!is_valid_key("../secret.jpg"));
        assert!(!is_valid_key("short.jpg"));
        assert!(!is_valid_key("123e4567-e89b-12d3-a456-426614174000.exe"));
        assert!(!is_valid_key("123e4567-e89b-12d3-a456-426614174000"));
    }

    #[test]
    fn extracts_image_data_url() {
        let (mime, bytes) = extract_data_url("data:image/png;base64,AAEC").unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(bytes, vec![0, 1, 2]);
        assert!(extract_data_url("data:text/plain;base64,AAEC").is_none());
        assert!(extract_data_url("not a data url").is_none());
    }

    #[test]
    fn collects_media_references_from_content() {
        let mut keys = HashSet::new();
        collect_refs(
            r#"{"type":"doc","content":[{"type":"figure","attrs":{"src":"media:123e4567-e89b-12d3-a456-426614174000.jpg"}}]}"#,
            &mut keys,
        );
        assert!(keys.contains("123e4567-e89b-12d3-a456-426614174000.jpg"));
    }

    #[test]
    fn writes_media_with_unique_key() {
        let temp = tempfile::tempdir().unwrap();
        let first = write_media(temp.path(), "image/jpeg", b"a").unwrap();
        let second = write_media(temp.path(), "image/jpeg", b"b").unwrap();
        assert_ne!(first, second);
        assert!(temp.path().join(&first).is_file());
        assert!(first.ends_with(".jpg"));
        assert!(write_media(temp.path(), "text/plain", b"c").is_err());
    }
}
