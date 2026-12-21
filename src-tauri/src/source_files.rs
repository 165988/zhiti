use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::ipc::Response;
use tauri::AppHandle;

use crate::paths;

/// 原始试卷统一以 `files/<paperId>.pdf` 保存（Word 也使用该文件名），
/// 前端通过文件头魔数区分 PDF 与 docx，因此这里不需要扩展名分支。
pub fn source_path(app: &AppHandle, paper_id: i64) -> PathBuf {
    paths::resolve_dir(app)
        .join(paths::SOURCE_DIR)
        .join(format!("{paper_id}.pdf"))
}

pub fn write_source(dir: &Path, paper_id: i64, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建试卷目录失败：{e}"))?;
    let target = dir.join(format!("{paper_id}.pdf"));
    let tmp = dir.join(format!("{paper_id}.pdf.tmp"));
    fs::write(&tmp, bytes).map_err(|e| format!("写入试卷失败：{e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("保存试卷失败：{e}"))
}

pub fn remove_source(app: &AppHandle, paper_id: i64) -> Result<(), String> {
    let path = source_path(app, paper_id);
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("删除试卷文件失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn source_save(app: AppHandle, paper_id: i64, data_base64: String) -> Result<(), String> {
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("试卷数据解码失败：{e}"))?;
    write_source(
        &paths::resolve_dir(&app).join(paths::SOURCE_DIR),
        paper_id,
        &bytes,
    )
}

#[tauri::command(async)]
pub fn source_read(app: AppHandle, paper_id: i64) -> Result<Response, String> {
    let path = source_path(&app, paper_id);
    if !path.is_file() {
        return Err("找不到原始试卷文件，请重新导入该试卷".to_string());
    }
    let bytes = fs::read(path).map_err(|e| format!("读取试卷失败：{e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command(async)]
pub fn source_remove(app: AppHandle, paper_id: i64) -> Result<(), String> {
    remove_source(&app, paper_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_removes_source_file() {
        let temp = tempfile::tempdir().unwrap();
        write_source(temp.path(), 7, b"pdf-bytes").unwrap();
        assert_eq!(fs::read(temp.path().join("7.pdf")).unwrap(), b"pdf-bytes");
        write_source(temp.path(), 7, b"new-bytes").unwrap();
        assert_eq!(fs::read(temp.path().join("7.pdf")).unwrap(), b"new-bytes");
        assert!(!temp.path().join("7.pdf.tmp").exists());
    }
}
