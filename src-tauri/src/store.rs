use rusqlite::{params, Connection, Row};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::db::{self, AppState};
use crate::media;
use crate::source_files;

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

#[derive(Debug, Serialize)]
pub struct Paper {
    pub id: i64,
    pub title: String,
    pub year: i64,
    pub subject: String,
    pub grade: String,
    pub created_at: String,
    pub page_count: i64,
    pub source_name: Option<String>,
    pub source_type: String,
}

/// 列表摘要：不含 analysis 长文本（详情走 question_get），降低启动 IPC 载荷
#[derive(Debug, Clone, Serialize)]
pub struct QuestionSummary {
    pub id: i64,
    pub paper_id: Option<i64>,
    pub regions: Value,
    pub text: String,
    pub answer: String,
    pub difficulty: i64,
    pub question_type: String,
    pub created_at: String,
    pub order: i64,
    pub knowledge: Value,
    pub has_content: bool,
    pub image_key: Option<String>,
    pub answer_image_key: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Question {
    #[serde(flatten)]
    pub summary: QuestionSummary,
    pub analysis: String,
    pub answer_blocks: Option<Value>,
    pub content: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct KnowledgePoint {
    pub id: i64,
    pub name: String,
    pub parent_id: Option<i64>,
    pub subject: String,
}

const SUMMARY_COLUMNS: &str = "id, paper_id, regions, text, answer, difficulty, question_type, created_at, \"order\", knowledge, analysis, has_content, image_key, answer_image_key";
/// 列表查询列：比详情少一个 analysis，has_content 起各列前移一位
const LIST_COLUMNS: &str = "id, paper_id, regions, text, answer, difficulty, question_type, created_at, \"order\", knowledge, has_content, image_key, answer_image_key";

fn parse_json(text: String, fallback: Value) -> Value {
    serde_json::from_str(&text).unwrap_or(fallback)
}

fn summary_from_row(row: &Row<'_>, has_content_col: usize) -> rusqlite::Result<QuestionSummary> {
    Ok(QuestionSummary {
        id: row.get(0)?,
        paper_id: row.get(1)?,
        regions: parse_json(row.get(2)?, json!([])),
        text: row.get(3)?,
        answer: row.get(4)?,
        difficulty: row.get(5)?,
        question_type: row.get(6)?,
        created_at: row.get(7)?,
        order: row.get(8)?,
        knowledge: parse_json(row.get(9)?, json!([])),
        has_content: row.get::<_, i64>(has_content_col)? != 0,
        image_key: row.get(has_content_col + 1)?,
        answer_image_key: row.get(has_content_col + 2)?,
    })
}

fn question_from_row(row: &Row<'_>) -> rusqlite::Result<Question> {
    let summary = summary_from_row(row, 11)?;
    let answer_blocks: Option<String> = row.get(14)?;
    let content: Option<String> = row.get(15)?;
    Ok(Question {
        summary,
        analysis: row.get(10)?,
        answer_blocks: answer_blocks.map(|text| parse_json(text, Value::Null)),
        content: content.map(|text| parse_json(text, Value::Null)),
    })
}

#[tauri::command(async)]
pub fn papers_list(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<Paper>, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, title, year, subject, grade, created_at, page_count, source_name, source_type
             FROM papers ORDER BY created_at DESC, id DESC",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Paper {
                id: row.get(0)?,
                title: row.get(1)?,
                year: row.get(2)?,
                subject: row.get(3)?,
                grade: row.get(4)?,
                created_at: row.get(5)?,
                page_count: row.get(6)?,
                source_name: row.get(7)?,
                source_type: row.get(8)?,
            })
        })
        .map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}

#[tauri::command(async)]
pub fn paper_save(app: AppHandle, state: State<'_, AppState>, value: Value) -> Result<i64, String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;

    let id = value.get("id").and_then(Value::as_i64).unwrap_or(0);
    let title = value
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let year = value.get("year").and_then(Value::as_i64).unwrap_or(0);
    let subject = value
        .get("subject")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let grade = value
        .get("grade")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let created_at = value
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let page_count = value.get("page_count").and_then(Value::as_i64).unwrap_or(0);
    let source_name = value
        .get("source_name")
        .and_then(Value::as_str)
        .map(str::to_string);
    let source_type = value
        .get("source_type")
        .and_then(Value::as_str)
        .unwrap_or("pdf")
        .to_string();

    if id > 0 {
        let changed = conn
            .execute(
                "UPDATE papers SET title = ?1, year = ?2, subject = ?3, grade = ?4, created_at = ?5,
                 page_count = ?6, source_name = ?7, source_type = ?8 WHERE id = ?9",
                params![
                    title,
                    year,
                    subject,
                    grade,
                    created_at,
                    page_count,
                    source_name,
                    source_type,
                    id
                ],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err("试卷不存在".to_string());
        }
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO papers(title, year, subject, grade, created_at, page_count, source_name, source_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                title,
                year,
                subject,
                grade,
                created_at,
                page_count,
                source_name,
                source_type
            ],
        )
        .map_err(error)?;
        Ok(conn.last_insert_rowid())
    }
}

#[tauri::command(async)]
pub fn paper_remove(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    {
        let mut guard = db::lock_mut(&state)?;
        let conn = db::connection_mut(&mut guard)?;
        let tx = conn.transaction().map_err(error)?;
        tx.execute("DELETE FROM questions WHERE paper_id = ?1", params![id])
            .map_err(error)?;
        tx.execute("DELETE FROM papers WHERE id = ?1", params![id])
            .map_err(error)?;
        tx.commit().map_err(error)?;
    }
    source_files::remove_source(&app, id)?;
    media::schedule_gc(&app, &state);
    Ok(())
}

#[tauri::command(async)]
pub fn questions_list(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<QuestionSummary>, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {LIST_COLUMNS} FROM questions ORDER BY \"order\" ASC, id ASC"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map([], |row| summary_from_row(row, 10))
        .map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}

#[tauri::command(async)]
pub fn question_get(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<Option<Question>, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {SUMMARY_COLUMNS}, answer_blocks, content FROM questions WHERE id = ?1"
        ))
        .map_err(error)?;
    let mut rows = stmt
        .query_map(params![id], question_from_row)
        .map_err(error)?;
    rows.next().transpose().map_err(error)
}

fn optional_json_text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .filter(|item| !item.is_null())
        .map(|item| item.to_string())
}

#[tauri::command(async)]
pub fn question_save(
    app: AppHandle,
    state: State<'_, AppState>,
    value: Value,
) -> Result<i64, String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    let tx = conn.transaction().map_err(error)?;

    let id = value.get("id").and_then(Value::as_i64).unwrap_or(0);
    let paper_id = value.get("paper_id").and_then(Value::as_i64);
    let regions = value
        .get("regions")
        .cloned()
        .unwrap_or_else(|| json!([]))
        .to_string();
    let text = value
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let answer = value
        .get("answer")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let answer_blocks = optional_json_text(&value, "answer_blocks");
    let difficulty = value
        .get("difficulty")
        .and_then(Value::as_i64)
        .unwrap_or(3)
        .clamp(1, 5);
    let question_type = value
        .get("question_type")
        .and_then(Value::as_str)
        .unwrap_or("其他")
        .to_string();
    let created_at = value
        .get("created_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let knowledge = value
        .get("knowledge")
        .cloned()
        .unwrap_or_else(|| json!([]))
        .to_string();
    let analysis = value
        .get("analysis")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let content = optional_json_text(&value, "content");
    let has_content = content
        .as_deref()
        .map(db::content_has_effective_nodes)
        .unwrap_or(false);
    let image_key = value
        .get("image_key")
        .and_then(Value::as_str)
        .map(str::to_string);
    let answer_image_key = value
        .get("answer_image_key")
        .and_then(Value::as_str)
        .map(str::to_string);

    for key in [&image_key, &answer_image_key].into_iter().flatten() {
        if !media::is_valid_key(key) {
            return Err("非法的图片标识".to_string());
        }
    }

    let mut order = value.get("order").and_then(Value::as_i64).unwrap_or(0);

    if id > 0 {
        let changed = tx
            .execute(
                "UPDATE questions SET paper_id = ?1, regions = ?2, text = ?3, answer = ?4,
                 answer_blocks = ?5, difficulty = ?6, question_type = ?7, created_at = ?8,
                 \"order\" = ?9, knowledge = ?10, analysis = ?11, content = ?12,
                 has_content = ?13, image_key = ?14, answer_image_key = ?15 WHERE id = ?16",
                params![
                    paper_id,
                    regions,
                    text,
                    answer,
                    answer_blocks,
                    difficulty,
                    question_type,
                    created_at,
                    order,
                    knowledge,
                    analysis,
                    content,
                    has_content as i64,
                    image_key,
                    answer_image_key,
                    id
                ],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err("题目不存在".to_string());
        }
        tx.commit().map_err(error)?;
        Ok(id)
    } else {
        if order <= 0 {
            order = tx
                .query_row(
                    "SELECT COALESCE(MAX(\"order\"), 0) + 1 FROM questions",
                    [],
                    |row| row.get(0),
                )
                .map_err(error)?;
        }
        tx.execute(
            "INSERT INTO questions(paper_id, regions, text, answer, answer_blocks, difficulty,
             question_type, created_at, \"order\", knowledge, analysis, content, has_content,
             image_key, answer_image_key)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                paper_id,
                regions,
                text,
                answer,
                answer_blocks,
                difficulty,
                question_type,
                created_at,
                order,
                knowledge,
                analysis,
                content,
                has_content as i64,
                image_key,
                answer_image_key
            ],
        )
        .map_err(error)?;
        let id = tx.last_insert_rowid();
        tx.commit().map_err(error)?;
        Ok(id)
    }
}

#[tauri::command(async)]
pub fn question_remove(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    {
        let mut guard = db::lock_mut(&state)?;
        let conn = db::connection_mut(&mut guard)?;
        conn.execute("DELETE FROM questions WHERE id = ?1", params![id])
            .map_err(error)?;
    }
    media::schedule_gc(&app, &state);
    Ok(())
}

#[tauri::command(async)]
pub fn questions_clear(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    {
        let mut guard = db::lock_mut(&state)?;
        let conn = db::connection_mut(&mut guard)?;
        conn.execute("DELETE FROM questions", []).map_err(error)?;
    }
    media::schedule_gc(&app, &state);
    Ok(())
}

#[tauri::command(async)]
pub fn knowledge_list(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<KnowledgePoint>, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare("SELECT id, name, parent_id, subject FROM knowledge ORDER BY name ASC")
        .map_err(error)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(KnowledgePoint {
                id: row.get(0)?,
                name: row.get(1)?,
                parent_id: row.get(2)?,
                subject: row.get(3)?,
            })
        })
        .map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}

#[tauri::command(async)]
pub fn knowledge_save(
    app: AppHandle,
    state: State<'_, AppState>,
    value: Value,
) -> Result<i64, String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return Err("知识点名称不能为空".to_string());
    }
    let subject = value
        .get("subject")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let parent_id = value.get("parent_id").and_then(Value::as_i64);

    conn.execute(
        "INSERT INTO knowledge(name, parent_id, subject) VALUES (?1, ?2, ?3)
         ON CONFLICT(name, subject) DO UPDATE SET parent_id = excluded.parent_id",
        params![name, parent_id, subject],
    )
    .map_err(error)?;
    conn.query_row(
        "SELECT id FROM knowledge WHERE name = ?1 AND subject = ?2",
        params![name, subject],
        |row| row.get(0),
    )
    .map_err(error)
}

#[tauri::command(async)]
pub fn knowledge_remove(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    conn.execute("DELETE FROM knowledge WHERE id = ?1", params![id])
        .map_err(error)?;
    Ok(())
}

#[tauri::command(async)]
pub fn knowledge_clear(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    conn.execute("DELETE FROM knowledge", []).map_err(error)?;
    Ok(())
}

#[tauri::command(async)]
pub fn settings_get(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> Result<Option<Value>, String> {
    db::ensure_ready(&app, &state)?;
    let guard = db::lock_mut(&state)?;
    let conn = db::connection_ref(&guard)?;
    let mut stmt = conn
        .prepare("SELECT value FROM settings WHERE key = ?1")
        .map_err(error)?;
    let mut rows = stmt
        .query_map(params![key], |row| row.get::<_, String>(0))
        .map_err(error)?;
    match rows.next().transpose().map_err(error)? {
        Some(text) => Ok(Some(parse_json(text, Value::Null))),
        None => Ok(None),
    }
}

#[tauri::command(async)]
pub fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: Value,
) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    let text = serde_json::to_string(&value).map_err(error)?;
    conn.execute(
        "INSERT INTO settings(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, text],
    )
    .map_err(error)?;
    Ok(())
}

/// 清空题库数据（保留 AI 设置与知识点以外的一切），同时删除原始试卷与无引用图片。
#[tauri::command(async)]
pub fn library_clear(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    db::ensure_ready(&app, &state)?;
    let paper_ids: Vec<i64> = {
        let mut guard = db::lock_mut(&state)?;
        let conn = db::connection_mut(&mut guard)?;
        let ids = {
            let mut stmt = conn.prepare("SELECT id FROM papers").map_err(error)?;
            let rows = stmt
                .query_map([], |row| row.get::<_, i64>(0))
                .map_err(error)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(error)?
        };
        let tx = conn.transaction().map_err(error)?;
        tx.execute("DELETE FROM questions", []).map_err(error)?;
        tx.execute("DELETE FROM papers", []).map_err(error)?;
        tx.execute("DELETE FROM knowledge", []).map_err(error)?;
        tx.commit().map_err(error)?;
        ids
    };

    for id in paper_ids {
        let _ = source_files::remove_source(&app, id);
    }
    media::schedule_gc(&app, &state);
    Ok(())
}

pub fn data_counts(conn: &Connection) -> Result<Value, String> {
    let papers: i64 = conn
        .query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))
        .map_err(error)?;
    let questions: i64 = conn
        .query_row("SELECT COUNT(*) FROM questions", [], |row| row.get(0))
        .map_err(error)?;
    let knowledge: i64 = conn
        .query_row("SELECT COUNT(*) FROM knowledge", [], |row| row.get(0))
        .map_err(error)?;
    Ok(json!({ "papers": papers, "questions": questions, "knowledge": knowledge }))
}

pub fn schema_version(conn: &Connection) -> Result<i64, String> {
    conn.query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        db::ensure_schema(&conn).unwrap();
        conn
    }

    #[test]
    fn parses_question_rows_with_defaults() {
        let conn = setup();
        conn.execute(
            "INSERT INTO questions(paper_id, regions, text) VALUES (NULL, '[]', 'q')",
            [],
        )
        .unwrap();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS}, answer_blocks, content FROM questions"
            ))
            .unwrap();
        let question = stmt.query_row([], question_from_row).unwrap();
        assert_eq!(question.summary.text, "q");
        assert_eq!(question.summary.difficulty, 3);
        assert!(!question.summary.has_content);
        assert!(question.content.is_none());
    }

    #[test]
    fn parses_list_rows_without_analysis() {
        let conn = setup();
        conn.execute(
            "INSERT INTO questions(paper_id, regions, text, has_content, image_key)
             VALUES (NULL, '[]', 'q', 1, '123e4567-e89b-12d3-a456-426614174000.jpg')",
            [],
        )
        .unwrap();
        let mut stmt = conn
            .prepare(&format!("SELECT {LIST_COLUMNS} FROM questions"))
            .unwrap();
        let summary = stmt.query_row([], |row| summary_from_row(row, 10)).unwrap();
        assert_eq!(summary.text, "q");
        assert!(summary.has_content);
        assert_eq!(
            summary.image_key.as_deref(),
            Some("123e4567-e89b-12d3-a456-426614174000.jpg")
        );
        assert!(summary.answer_image_key.is_none());
    }

    #[test]
    fn upserts_knowledge_by_name_and_subject() {
        let conn = setup();
        conn.execute(
            "INSERT INTO knowledge(name, subject) VALUES ('力学', '物理')
             ON CONFLICT(name, subject) DO UPDATE SET parent_id = excluded.parent_id",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO knowledge(name, parent_id, subject) VALUES ('力学', 3, '物理')
             ON CONFLICT(name, subject) DO UPDATE SET parent_id = excluded.parent_id",
            [],
        )
        .unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM knowledge", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }
}
