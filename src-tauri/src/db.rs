use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;
use serde_json::Value;
use tauri::AppHandle;

use crate::paths;

pub const SCHEMA_VERSION: i64 = 1;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    year INTEGER NOT NULL DEFAULT 0,
    subject TEXT NOT NULL DEFAULT '',
    grade TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    page_count INTEGER NOT NULL DEFAULT 0,
    source_name TEXT,
    source_type TEXT NOT NULL DEFAULT 'pdf'
);

CREATE TABLE IF NOT EXISTS questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id INTEGER REFERENCES papers(id) ON DELETE CASCADE,
    regions TEXT NOT NULL DEFAULT '[]',
    text TEXT NOT NULL DEFAULT '',
    answer TEXT NOT NULL DEFAULT '',
    answer_blocks TEXT,
    difficulty INTEGER NOT NULL DEFAULT 3,
    question_type TEXT NOT NULL DEFAULT '其他',
    created_at TEXT NOT NULL DEFAULT '',
    "order" INTEGER NOT NULL DEFAULT 0,
    knowledge TEXT NOT NULL DEFAULT '[]',
    analysis TEXT NOT NULL DEFAULT '',
    content TEXT,
    has_content INTEGER NOT NULL DEFAULT 0,
    image_key TEXT,
    answer_image_key TEXT
);

CREATE INDEX IF NOT EXISTS idx_questions_paper ON questions(paper_id);
CREATE INDEX IF NOT EXISTS idx_questions_order ON questions("order");

CREATE TABLE IF NOT EXISTS knowledge (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    parent_id INTEGER,
    subject TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_name_subject ON knowledge(name, subject);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

#[derive(Default)]
pub struct AppState {
    pub conn: Mutex<Option<Connection>>,
    /// 已有延迟媒体 GC 在排队时为 true，用于合并高频删除触发的清理
    pub gc_pending: std::sync::atomic::AtomicBool,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

pub fn open(dir: &Path) -> Result<Connection, String> {
    fs::create_dir_all(dir).map_err(error)?;
    paths::ensure_layout(dir)?;
    open_file(&dir.join(paths::DB_FILE))
}

pub fn open_file(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(error)?;
    }
    let conn = Connection::open(path).map_err(error)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(error)?;
    ensure_schema(&conn)?;
    Ok(conn)
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(error)?;
    if version < SCHEMA_VERSION {
        conn.execute_batch(SCHEMA_SQL).map_err(error)?;
        conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(error)?;
    }
    Ok(())
}

/// 打开数据库；若尚未迁移则返回可识别的错误，由前端先调用 `storage_migrate`。
pub fn ensure_ready(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let mut guard = state.conn.lock().map_err(error)?;
    if guard.is_some() {
        return Ok(());
    }
    let dir = paths::resolve_dir(app);
    if !dir.join(paths::DB_FILE).is_file() {
        return Err("数据库尚未初始化，请先升级数据格式".to_string());
    }
    *guard = Some(open(&dir)?);
    Ok(())
}

pub fn lock_mut<'a>(state: &'a AppState) -> Result<MutexGuard<'a, Option<Connection>>, String> {
    state.conn.lock().map_err(error)
}

pub fn connection_mut<'a>(
    guard: &'a mut MutexGuard<'_, Option<Connection>>,
) -> Result<&'a mut Connection, String> {
    guard
        .as_mut()
        .ok_or_else(|| "数据库尚未初始化，请先升级数据格式".to_string())
}

pub fn connection_ref<'a>(
    guard: &'a MutexGuard<'_, Option<Connection>>,
) -> Result<&'a Connection, String> {
    guard
        .as_ref()
        .ok_or_else(|| "数据库尚未初始化，请先升级数据格式".to_string())
}

/// 与前端 `hasContentDoc` 保持一致的“是否有可导出内容”判断。
pub fn content_has_effective_nodes(content: &str) -> bool {
    let Ok(doc) = serde_json::from_str::<Value>(content) else {
        return false;
    };
    let Some(nodes) = doc.get("content").and_then(|value| value.as_array()) else {
        return false;
    };

    nodes.iter().any(
        |node| match node.get("type").and_then(|value| value.as_str()) {
            Some("paragraph") => node
                .get("content")
                .and_then(|value| value.as_array())
                .map(|children| {
                    children.iter().any(|child| {
                        match child.get("type").and_then(|value| value.as_str()) {
                            Some("text") => child
                                .get("text")
                                .and_then(|value| value.as_str())
                                .map(|text| !text.trim().is_empty())
                                .unwrap_or(false),
                            Some("mathInline") => true,
                            _ => false,
                        }
                    })
                })
                .unwrap_or(false),
            Some("mathBlock") => true,
            Some("figure") => node
                .get("attrs")
                .and_then(|attrs| attrs.get("src"))
                .and_then(|value| value.as_str())
                .map(|src| !src.is_empty())
                .unwrap_or(false),
            _ => false,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();
        conn
    }

    #[test]
    fn creates_schema_once_and_sets_version() {
        let conn = mem();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        ensure_schema(&conn).unwrap();

        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('papers','questions','knowledge','settings','meta')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(tables, 5);
    }

    #[test]
    fn cascades_question_delete_with_paper() {
        let conn = mem();
        conn.execute(
            "INSERT INTO papers(id, title, created_at) VALUES (1, 'p', '2026-01-01')",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO questions(paper_id, text) VALUES (1, 'q')", [])
            .unwrap();
        conn.execute("DELETE FROM papers WHERE id = 1", []).unwrap();
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM questions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn detects_effective_content() {
        let paragraph = r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"题干"}]}]}"#;
        let blank = r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"  "}]}]}"#;
        let math = r#"{"type":"doc","content":[{"type":"mathBlock","attrs":{"latex":"x"}}]}"#;
        let figure =
            r#"{"type":"doc","content":[{"type":"figure","attrs":{"src":"media:abc.jpg"}}]}"#;
        let empty_figure = r#"{"type":"doc","content":[{"type":"figure","attrs":{"src":""}}]}"#;

        assert!(content_has_effective_nodes(paragraph));
        assert!(!content_has_effective_nodes(blank));
        assert!(content_has_effective_nodes(math));
        assert!(content_has_effective_nodes(figure));
        assert!(!content_has_effective_nodes(empty_figure));
        assert!(!content_has_effective_nodes("not json"));
        assert!(!content_has_effective_nodes("{}"));
    }
}
