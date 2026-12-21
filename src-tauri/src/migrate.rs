use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::Serialize;
use serde_json::Value;

use crate::db;
use crate::media;
use crate::paths;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationReport {
    pub migrated: bool,
    pub papers: usize,
    pub questions: usize,
    pub knowledge: usize,
    pub settings: usize,
    pub media: usize,
    pub skipped: Vec<String>,
    pub backup_dir: Option<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

fn read_json_rows(dir: &Path, report: &mut MigrationReport) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .collect();
    files.sort_by_key(|path| {
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .and_then(|stem| stem.parse::<i64>().ok())
            .unwrap_or(i64::MAX)
    });

    let mut rows = Vec::new();
    for path in files {
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("?");
        match fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(value) => rows.push(value),
                Err(e) => report.skipped.push(format!("{name} 不是有效 JSON：{e}")),
            },
            Err(e) => report.skipped.push(format!("{name} 读取失败：{e}")),
        }
    }
    rows
}

fn text_of(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn int_of(value: &Value, key: &str, fallback: i64) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(fallback)
}

fn json_of(value: &Value, key: &str, fallback: &str) -> String {
    value
        .get(key)
        .filter(|item| !item.is_null())
        .map(|item| item.to_string())
        .unwrap_or_else(|| fallback.to_string())
}

fn migrate_image(
    media_dir: &Path,
    raw: Option<&str>,
    report: &mut MigrationReport,
) -> Option<String> {
    let src = raw?.trim();
    if src.is_empty() {
        return None;
    }
    if src.starts_with("media:") {
        return Some(src.trim_start_matches("media:").to_string());
    }
    if !src.starts_with("data:") {
        return None;
    }
    match media::extract_data_url(src) {
        Some((mime, bytes)) => match media::write_media(media_dir, &mime, &bytes) {
            Ok(key) => {
                report.media += 1;
                Some(key)
            }
            Err(e) => {
                report.skipped.push(format!("图片写入失败：{e}"));
                None
            }
        },
        None => {
            report
                .skipped
                .push("图片 dataURL 无法解码，已跳过".to_string());
            None
        }
    }
}

fn migrate_content(media_dir: &Path, content: &Value, report: &mut MigrationReport) -> Value {
    let mut doc = content.clone();
    let Some(nodes) = doc.get_mut("content").and_then(Value::as_array_mut) else {
        return doc;
    };
    for node in nodes {
        if node.get("type").and_then(Value::as_str) != Some("figure") {
            continue;
        }
        let Some(attrs) = node.get_mut("attrs").and_then(Value::as_object_mut) else {
            continue;
        };
        let src = attrs.get("src").and_then(Value::as_str).map(str::to_string);
        if let Some(key) = migrate_image(media_dir, src.as_deref(), report) {
            attrs.insert("src".to_string(), Value::String(format!("media:{key}")));
        } else {
            attrs.insert("src".to_string(), Value::String(String::new()));
            attrs.insert("unresolved".to_string(), Value::Bool(true));
        }
    }
    doc
}

fn import(dir: &Path, db_path: &Path, report: &mut MigrationReport) -> Result<(), String> {
    let media_dir = dir.join(paths::MEDIA_DIR);
    let mut conn = db::open_file(db_path)?;
    let tx = conn.transaction().map_err(error)?;

    let paper_rows = read_json_rows(&dir.join("papers"), report);
    let mut paper_ids = HashSet::new();
    for value in &paper_rows {
        let id = int_of(value, "id", 0);
        if id <= 0 {
            report.skipped.push("试卷缺少有效 id，已跳过".to_string());
            continue;
        }
        tx.execute(
            "INSERT INTO papers(id, title, year, subject, grade, created_at, page_count, source_name, source_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                text_of(value, "title"),
                int_of(value, "year", 0),
                text_of(value, "subject"),
                text_of(value, "grade"),
                text_of(value, "created_at"),
                int_of(value, "page_count", 0),
                value.get("source_name").and_then(Value::as_str),
                value
                    .get("source_type")
                    .and_then(Value::as_str)
                    .unwrap_or("pdf")
            ],
        )
        .map_err(error)?;
        paper_ids.insert(id);
        report.papers += 1;
    }

    let question_rows = read_json_rows(&dir.join("questions"), report);
    for (index, value) in question_rows.iter().enumerate() {
        let id = int_of(value, "id", 0);
        if id <= 0 {
            report.skipped.push("题目缺少有效 id，已跳过".to_string());
            continue;
        }
        let paper_id = int_of(value, "paper_id", 0);
        let paper_id = if paper_ids.contains(&paper_id) {
            Some(paper_id)
        } else {
            None
        };
        let image = value.get("image").and_then(Value::as_str);
        let image_key = migrate_image(&media_dir, image, report);
        let answer_image = value.get("answerImage").and_then(Value::as_str);
        let answer_image_key = migrate_image(&media_dir, answer_image, report);

        let content = value
            .get("content")
            .filter(|item| item.is_object())
            .map(|item| migrate_content(&media_dir, item, report));
        let has_content = content
            .as_ref()
            .map(|item| db::content_has_effective_nodes(&item.to_string()))
            .unwrap_or(false);

        let answer_blocks = value
            .get("answerBlocks")
            .filter(|item| !item.is_null())
            .map(|item| item.to_string());

        tx.execute(
            "INSERT INTO questions(id, paper_id, regions, text, answer, answer_blocks, difficulty,
             question_type, created_at, \"order\", knowledge, analysis, content, has_content,
             image_key, answer_image_key)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                id,
                paper_id,
                json_of(value, "regions", "[]"),
                {
                    let text = text_of(value, "text");
                    if text.is_empty() {
                        text_of(value, "ocr_text")
                    } else {
                        text
                    }
                },
                text_of(value, "answer"),
                answer_blocks,
                int_of(value, "difficulty", 3).clamp(1, 5),
                {
                    let kind = text_of(value, "question_type");
                    if kind.is_empty() {
                        "其他".to_string()
                    } else {
                        kind
                    }
                },
                text_of(value, "created_at"),
                int_of(value, "order", index as i64 + 1),
                json_of(value, "knowledge", "[]"),
                text_of(value, "analysis"),
                content.map(|item| item.to_string()),
                has_content as i64,
                image_key,
                answer_image_key
            ],
        )
        .map_err(error)?;
        report.questions += 1;
    }

    for value in read_json_rows(&dir.join("knowledge"), report) {
        let name = text_of(&value, "name");
        if name.trim().is_empty() {
            continue;
        }
        tx.execute(
            "INSERT OR IGNORE INTO knowledge(id, name, parent_id, subject) VALUES (?1, ?2, ?3, ?4)",
            params![
                int_of(&value, "id", 0),
                name,
                value.get("parent_id").and_then(Value::as_i64),
                text_of(&value, "subject")
            ],
        )
        .map_err(error)?;
        report.knowledge += 1;
    }

    for value in read_json_rows(&dir.join("settings"), report) {
        let Some(key) = value.get("key").and_then(Value::as_str) else {
            report.skipped.push("设置项缺少 key，已跳过".to_string());
            continue;
        };
        let payload = value.get("value").cloned().unwrap_or(Value::Null);
        tx.execute(
            "INSERT OR REPLACE INTO settings(key, value) VALUES (?1, ?2)",
            params![key, payload.to_string()],
        )
        .map_err(error)?;
        report.settings += 1;
    }

    tx.commit().map_err(error)?;
    // 确保迁移数据全部落回主库，避免重命名时把 WAL 里的页面落下。
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
        .map_err(error)?;
    Ok(())
}

fn backup_legacy(dir: &Path, report: &mut MigrationReport) -> Result<(), String> {
    let names = ["papers", "questions", "knowledge", "settings"];
    if !names.iter().any(|name| dir.join(name).is_dir()) {
        return Ok(());
    }
    let root = dir
        .join(paths::BACKUP_DIR)
        .join(format!("legacy-json-{}", paths::timestamp()));
    fs::create_dir_all(&root).map_err(error)?;
    for name in names {
        let source = dir.join(name);
        if source.is_dir() {
            fs::rename(&source, root.join(name))
                .map_err(|e| format!("备份旧数据目录 {name} 失败：{e}"))?;
        }
    }
    report.backup_dir = Some(root.to_string_lossy().to_string());
    Ok(())
}

/// 在指定数据目录执行一次性迁移；纯文件操作，便于单元测试。
pub fn migrate_dir(dir: &Path) -> Result<MigrationReport, String> {
    fs::create_dir_all(dir).map_err(error)?;
    paths::ensure_layout(dir)?;

    let final_db = dir.join(paths::DB_FILE);
    if final_db.is_file() {
        return Ok(MigrationReport {
            migrated: false,
            ..Default::default()
        });
    }

    let tmp = dir.join("zhiti.db.tmp");
    let _ = fs::remove_file(&tmp);
    let _ = fs::remove_file(format!("{}-wal", tmp.display()));
    let _ = fs::remove_file(format!("{}-shm", tmp.display()));

    let mut report = MigrationReport {
        migrated: true,
        ..Default::default()
    };

    if let Err(failure) = import(dir, &tmp, &mut report) {
        let _ = fs::remove_file(&tmp);
        return Err(failure);
    }

    fs::rename(&tmp, &final_db).map_err(|e| format!("启用新数据库失败：{e}"))?;

    let conn = db::open_file(&final_db)?;
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(error)?;
    drop(conn);
    if integrity != "ok" {
        return Err(format!("数据库完整性检查失败：{integrity}"));
    }

    if let Err(e) = backup_legacy(dir, &mut report) {
        report.skipped.push(e);
    }

    let report_path = dir.join(paths::REPORT_FILE);
    let text = serde_json::to_string_pretty(&report).map_err(error)?;
    if let Err(e) = paths::write_text_atomic(&report_path, &text) {
        report.skipped.push(format!("迁移报告写入失败：{e}"));
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_json(path: &Path, value: &Value) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, value.to_string()).unwrap();
    }

    fn fixture(dir: &Path) {
        write_json(
            &dir.join("papers/1.json"),
            &serde_json::json!({
                "id": 1,
                "title": "初三物理",
                "year": 2024,
                "subject": "物理",
                "grade": "初三",
                "created_at": "2026-01-01T00:00:00Z",
                "page_count": 4,
                "source_name": "paper.pdf",
                "source_type": "pdf"
            }),
        );
        write_json(
            &dir.join("questions/1.json"),
            &serde_json::json!({
                "id": 1,
                "paper_id": 1,
                "image": "data:image/png;base64,AAEC",
                "regions": [{ "page": 1, "x": 0.1, "y": 0.2, "w": 0.5, "h": 0.3 }],
                "text": "题干",
                "answer": "答案",
                "difficulty": 4,
                "question_type": "计算题",
                "created_at": "2026-01-01T00:00:00Z",
                "order": 1,
                "knowledge": ["力学"],
                "analysis": "",
                "content": {
                    "type": "doc",
                    "content": [
                        { "type": "paragraph", "content": [{ "type": "text", "text": "题干" }] },
                        {
                            "type": "figure",
                            "attrs": { "src": "data:image/jpeg;base64,AAEC", "bbox": [0, 0, 1, 1], "width": 1 }
                        }
                    ]
                }
            }),
        );
        write_json(
            &dir.join("questions/2.json"),
            &serde_json::json!({
                "id": 2,
                "paper_id": 99,
                "image": "",
                "regions": [],
                "text": "",
                "answer": "",
                "difficulty": 3,
                "question_type": "其他",
                "created_at": "",
                "order": 2,
                "knowledge": [],
                "analysis": ""
            }),
        );
        write_json(
            &dir.join("knowledge/1.json"),
            &serde_json::json!({ "id": 1, "name": "力学", "parent_id": null, "subject": "物理" }),
        );
        write_json(
            &dir.join("settings/app.json"),
            &serde_json::json!({ "key": "app", "value": { "ai": { "provider": "deepseek", "apiKey": "sk-legacy" } } }),
        );
        fs::write(dir.join("questions/3.json"), "not json").unwrap();
    }

    #[test]
    fn migrates_legacy_json_into_sqlite() {
        let temp = tempfile::tempdir().unwrap();
        fixture(temp.path());

        let report = migrate_dir(temp.path()).unwrap();
        assert!(report.migrated);
        assert_eq!(report.papers, 1);
        assert_eq!(report.questions, 2);
        assert_eq!(report.knowledge, 1);
        assert_eq!(report.settings, 1);
        assert_eq!(report.media, 2);
        assert!(report.skipped.iter().any(|item| item.contains("3.json")));
        assert!(temp.path().join(paths::DB_FILE).is_file());
        assert!(temp.path().join("backups").is_dir());
        assert!(!temp.path().join("questions").exists());

        let conn = db::open_file(&temp.path().join(paths::DB_FILE)).unwrap();
        let (text, image_key, has_content, paper_id): (String, String, i64, Option<i64>) = conn
            .query_row(
                "SELECT text, image_key, has_content, paper_id FROM questions WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(text, "题干");
        assert!(image_key.ends_with(".png"));
        assert_eq!(has_content, 1);
        assert_eq!(paper_id, Some(1));

        let content: String = conn
            .query_row("SELECT content FROM questions WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(content.contains("media:"));
        assert!(!content.contains("data:image"));

        let orphan_paper: Option<i64> = conn
            .query_row("SELECT paper_id FROM questions WHERE id = 2", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(orphan_paper, None);

        let api_key: String = conn
            .query_row("SELECT value FROM settings WHERE key = 'app'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(api_key.contains("sk-legacy"));

        let second = migrate_dir(temp.path()).unwrap();
        assert!(!second.migrated);
    }

    #[test]
    fn skips_invalid_rows_and_still_finishes() {
        let temp = tempfile::tempdir().unwrap();
        write_json(
            &temp.path().join("papers/1.json"),
            &serde_json::json!({ "id": -1, "title": "坏数据" }),
        );
        fs::create_dir_all(temp.path().join("questions")).unwrap();
        let report = migrate_dir(temp.path()).unwrap();
        assert!(report.migrated);
        assert_eq!(report.papers, 0);
        assert!(report.skipped.iter().any(|item| item.contains("有效 id")));
        assert!(temp.path().join(paths::DB_FILE).is_file());
        assert!(temp.path().join("backups").is_dir());
    }
}
