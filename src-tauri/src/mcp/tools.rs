use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::db::{self, AppState};
use crate::media;
use crate::paths;
use crate::source_files;

/// 写入类工具成功后通知前端刷新题库。
pub const CHANGED_EVENT: &str = "mcp:changed";

const QUESTION_COLUMNS: &str = "id, paper_id, regions, text, answer, answer_blocks, difficulty, question_type, created_at, \"order\", knowledge, analysis, content, has_content, image_key, answer_image_key";

const MAX_FILE: u64 = 512 * 1024 * 1024;

pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub schema: Value,
}

fn error(message: impl std::fmt::Display) -> String {
    message.to_string()
}

// ---------- 工具清单 ----------

pub fn list() -> Vec<Tool> {
    vec![
        Tool {
            name: "library_stats",
            description: "查看知题题库概览：试卷数、题目数、知识点数。开始任何操作前先调用一次，确认知题已连接。",
            schema: json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "paper_list",
            description: "列出全部试卷（id、标题、学科、年级、页数、原始文件类型）。",
            schema: json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "paper_get",
            description: "查看一份试卷的详情，返回试卷信息、题目数量，以及原始试卷文件在本机的绝对路径（filePath）。需要自己读图或转换格式时用这个路径。",
            schema: json!({
                "type": "object",
                "properties": { "paperId": { "type": "integer", "description": "试卷 id" } },
                "required": ["paperId"]
            }),
        },
        Tool {
            name: "paper_import",
            description: "导入一份试卷并落盘。只接受 PDF 或图片（png/jpg/webp）；其它格式（docx、pptx、txt、扫描件等）必须先由你自行转换成 PDF 或图片再上传。用 filePath 传本机绝对路径，或用 dataBase64 传文件内容。返回 paperId 与原始文件落盘路径。",
            schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "试卷标题" },
                    "filePath": { "type": "string", "description": "本机文件的绝对路径（与 dataBase64 二选一）" },
                    "dataBase64": { "type": "string", "description": "文件内容的 base64（与 filePath 二选一）" },
                    "subject": { "type": "string", "description": "学科，如 物理" },
                    "grade": { "type": "string", "description": "年级，如 九年级" },
                    "year": { "type": "integer", "description": "年份，如 2026" },
                    "pageCount": { "type": "integer", "description": "页数；已知就填，未知填 0" },
                    "sourceName": { "type": "string", "description": "原始文件名" }
                },
                "required": ["title"]
            }),
        },
        Tool {
            name: "paper_delete",
            description: "删除一份试卷及其全部题目、原始文件。不可恢复。",
            schema: json!({
                "type": "object",
                "properties": { "paperId": { "type": "integer" } },
                "required": ["paperId"]
            }),
        },
        Tool {
            name: "question_list",
            description: "列出题目摘要（不含图片与题目文档）。可按试卷筛选。",
            schema: json!({
                "type": "object",
                "properties": {
                    "paperId": { "type": "integer", "description": "只列该试卷的题目" },
                    "limit": { "type": "integer", "description": "最多返回条数，默认全部" },
                    "offset": { "type": "integer", "description": "跳过前 N 条" }
                }
            }),
        },
        Tool {
            name: "question_get",
            description: "查看一道题的完整内容：题干、答案、题目文档 content、所属试卷、区域，以及题目原图在本机的绝对路径（imagePath）。",
            schema: json!({
                "type": "object",
                "properties": { "questionId": { "type": "integer" } },
                "required": ["questionId"]
            }),
        },
        Tool {
            name: "question_create",
            description: "新建一道题并落盘。题目原图由你自己裁剪后上传（imagePath 传本机绝对路径，或 imageBase64 + mime）。regions 记录这道题在试卷里的位置（归一化 0~1，原点左上角），用于溯源。不传题型与难度时默认为「其他」「简单」。",
            schema: json!({
                "type": "object",
                "properties": {
                    "paperId": { "type": "integer", "description": "所属试卷 id" },
                    "imagePath": { "type": "string", "description": "题目原图的本机绝对路径" },
                    "imageBase64": { "type": "string", "description": "题目原图的 base64" },
                    "mime": { "type": "string", "description": "imageBase64 的类型，如 image/png" },
                    "regions": {
                        "type": "array",
                        "description": "题目在试卷中的区域",
                        "items": {
                            "type": "object",
                            "properties": {
                                "page": { "type": "integer" },
                                "x": { "type": "number" },
                                "y": { "type": "number" },
                                "w": { "type": "number" },
                                "h": { "type": "number" }
                            },
                            "required": ["page", "x", "y", "w", "h"]
                        }
                    },
                    "text": { "type": "string", "description": "题干纯文本" },
                    "answer": { "type": "string", "description": "答案纯文本" },
                    "questionType": { "type": "string", "description": "题型，如 单选题、填空题、解答题" },
                    "difficulty": { "type": "integer", "description": "难度 1~5，1 为简单" },
                    "knowledge": { "type": "array", "items": { "type": "string" }, "description": "知识点名称" },
                    "analysis": { "type": "string", "description": "题目分析" }
                }
            }),
        },
        Tool {
            name: "question_update",
            description: "修改一道题的字段（只改传入的字段）：题干、答案、题型、难度、知识点、题目分析、区域。传 text 会按该文本重建题目文档，保证题库列表与题目文档一致；已有插图的题目不能用它改题干，请改用 question_set_content。",
            schema: json!({
                "type": "object",
                "properties": {
                    "questionId": { "type": "integer" },
                    "text": { "type": "string" },
                    "answer": { "type": "string" },
                    "questionType": { "type": "string" },
                    "difficulty": { "type": "integer", "description": "1~5" },
                    "knowledge": { "type": "array", "items": { "type": "string" } },
                    "analysis": { "type": "string" },
                    "regions": { "type": "array", "items": { "type": "object" } }
                },
                "required": ["questionId"]
            }),
        },
        Tool {
            name: "question_set_content",
            description: "写入一道题的结构化题目文档（识别结果）。blocks 按从上到下的顺序排列：type=text 的块用 text 字段，行内公式写成 $...$，整行独立公式写成 $$...$$；type=math 的块用 latex 与 display；type=image 的块用 imagePath 或 imageBase64 上传插图。题干纯文本一律由 blocks 自动生成，不要另外传 text（传了也会被忽略），以保证题库列表与题目文档显示一致。",
            schema: json!({
                "type": "object",
                "properties": {
                    "questionId": { "type": "integer" },
                    "blocks": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": { "type": "string", "enum": ["text", "math", "image"] },
                                "text": { "type": "string" },
                                "latex": { "type": "string" },
                                "display": { "type": "boolean", "description": "true 为独立公式块" },
                                "imagePath": { "type": "string" },
                                "imageBase64": { "type": "string" },
                                "mime": { "type": "string" },
                                "width": { "type": "number", "description": "插图相对宽度 0.1~1" },
                                "align": { "type": "string", "enum": ["left", "center", "right"] }
                            },
                            "required": ["type"]
                        }
                    }
                },
                "required": ["questionId", "blocks"]
            }),
        },
        Tool {
            name: "question_delete",
            description: "删除一道题。不可恢复。",
            schema: json!({
                "type": "object",
                "properties": { "questionId": { "type": "integer" } },
                "required": ["questionId"]
            }),
        },
        Tool {
            name: "knowledge_list",
            description: "列出全部知识点。",
            schema: json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "knowledge_upsert",
            description: "新增或更新一个知识点（按 名称 + 学科 去重）。",
            schema: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "subject": { "type": "string" },
                    "parentId": { "type": "integer" }
                },
                "required": ["name"]
            }),
        },
    ]
}

// ---------- 通用工具 ----------

fn with_conn<T>(
    app: &AppHandle,
    run: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<AppState>();
    db::ensure_ready(app, &state)?;
    let mut guard = db::lock_mut(&state)?;
    let conn = db::connection_mut(&mut guard)?;
    run(conn)
}

fn arg_i64(args: &Value, key: &str) -> Result<i64, String> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("缺少参数 {key}"))
}

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn parse_json(text: Option<String>, fallback: Value) -> Value {
    text.and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(fallback)
}

/// 读取字节：优先本机绝对路径，其次 base64。
fn read_bytes(args: &Value, path_key: &str, base64_key: &str) -> Result<Vec<u8>, String> {
    if let Some(path) = arg_str(args, path_key) {
        let target = PathBuf::from(&path);
        if !target.is_absolute() {
            return Err(format!("{path_key} 必须是绝对路径"));
        }
        let size = target
            .metadata()
            .map_err(|e| format!("读取文件失败：{e}"))?
            .len();
        if size > MAX_FILE {
            return Err("文件超过 512 MB 上限".to_string());
        }
        return fs::read(&target).map_err(|e| format!("读取文件失败：{e}"));
    }
    if let Some(encoded) = args.get(base64_key).and_then(Value::as_str) {
        let trimmed = encoded.trim();
        let payload = trimmed
            .split_once(',')
            .map(|(_, rest)| rest)
            .unwrap_or(trimmed);
        return STANDARD
            .decode(payload.as_bytes())
            .map_err(|e| format!("base64 解码失败：{e}"));
    }
    Err(format!("需要提供 {path_key} 或 {base64_key}"))
}

fn sniff_source_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"%PDF") {
        return Some("pdf");
    }
    if bytes.starts_with(b"ZTI2") {
        return Some("mixed");
    }
    if sniff_image_mime(bytes).is_some() {
        return Some("image");
    }
    None
}

fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn image_mime(args: &Value, bytes: &[u8]) -> Result<String, String> {
    if let Some(mime) = arg_str(args, "mime") {
        return Ok(mime);
    }
    sniff_image_mime(bytes).map(str::to_string).ok_or_else(|| {
        "无法识别图片类型，请显式提供 mime（image/png、image/jpeg、image/webp）".to_string()
    })
}

fn now_iso() -> String {
    let secs = paths::timestamp() as i64;
    let days = secs.div_euclid(86_400);
    let rest = secs.rem_euclid(86_400);
    let (hour, minute, second) = (rest / 3600, (rest % 3600) / 60, rest % 60);

    // Howard Hinnant 的 civil_from_days：把天数换算成公历年月日
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.000Z")
}

fn notify_changed(app: &AppHandle, tool: &str) {
    let _ = app.emit(CHANGED_EVENT, json!({ "tool": tool }));
}

// ---------- 试卷 ----------

fn paper_value(conn: &Connection, id: i64) -> Result<Option<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, year, subject, grade, created_at, page_count, source_name, source_type
             FROM papers WHERE id = ?1",
        )
        .map_err(error)?;
    let mut rows = stmt
        .query_map(params![id], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "title": row.get::<_, String>(1)?,
                "year": row.get::<_, i64>(2)?,
                "subject": row.get::<_, String>(3)?,
                "grade": row.get::<_, String>(4)?,
                "createdAt": row.get::<_, String>(5)?,
                "pageCount": row.get::<_, i64>(6)?,
                "sourceName": row.get::<_, Option<String>>(7)?,
                "sourceType": row.get::<_, String>(8)?
            }))
        })
        .map_err(error)?;
    rows.next().transpose().map_err(error)
}

fn list_papers(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, year, subject, grade, created_at, page_count, source_name, source_type
             FROM papers ORDER BY created_at DESC, id DESC",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "title": row.get::<_, String>(1)?,
                "year": row.get::<_, i64>(2)?,
                "subject": row.get::<_, String>(3)?,
                "grade": row.get::<_, String>(4)?,
                "createdAt": row.get::<_, String>(5)?,
                "pageCount": row.get::<_, i64>(6)?,
                "sourceName": row.get::<_, Option<String>>(7)?,
                "sourceType": row.get::<_, String>(8)?
            }))
        })
        .map_err(error)?;
    let papers = rows.collect::<Result<Vec<_>, _>>().map_err(error)?;
    Ok(Value::Array(papers))
}

fn paper_file_path(app: &AppHandle, id: i64) -> String {
    source_files::source_path(app, id)
        .to_string_lossy()
        .to_string()
}

fn import_paper(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let title = arg_str(args, "title").ok_or_else(|| "缺少参数 title".to_string())?;
    let bytes = read_bytes(args, "filePath", "dataBase64")?;
    let source_type = sniff_source_type(&bytes).ok_or_else(|| {
        "只接受 PDF 或图片（png/jpg/webp）；其它格式请先自行转换成 PDF 或图片再上传".to_string()
    })?;

    let source_name = arg_str(args, "sourceName").or_else(|| {
        arg_str(args, "filePath").and_then(|path| {
            Path::new(&path)
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
        })
    });

    let id = with_conn(app, |conn| {
        conn.execute(
            "INSERT INTO papers(title, year, subject, grade, created_at, page_count, source_name, source_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                title,
                args.get("year").and_then(Value::as_i64).unwrap_or(0),
                arg_str(args, "subject").unwrap_or_default(),
                arg_str(args, "grade").unwrap_or_default(),
                now_iso(),
                args.get("pageCount").and_then(Value::as_i64).unwrap_or(0),
                source_name,
                source_type
            ],
        )
        .map_err(error)?;
        Ok(conn.last_insert_rowid())
    })?;

    source_files::write_source(&paths::resolve_dir(app).join(paths::SOURCE_DIR), id, &bytes)?;

    Ok(json!({
        "paperId": id,
        "title": title,
        "sourceType": source_type,
        "filePath": paper_file_path(app, id),
        "bytes": bytes.len()
    }))
}

fn delete_paper(app: &AppHandle, id: i64) -> Result<Value, String> {
    with_conn(app, |conn| {
        let tx = conn.transaction().map_err(error)?;
        tx.execute("DELETE FROM questions WHERE paper_id = ?1", params![id])
            .map_err(error)?;
        tx.execute("DELETE FROM papers WHERE id = ?1", params![id])
            .map_err(error)?;
        tx.commit().map_err(error)
    })?;
    source_files::remove_source(app, id)?;
    let state = app.state::<AppState>();
    media::schedule_gc(app, &state);
    Ok(json!({ "paperId": id, "deleted": true }))
}

// ---------- 题目 ----------

fn summary_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    // 下标与 QUESTION_COLUMNS 一一对应：answer_blocks(5)、analysis(11)、content(12) 不进摘要
    Ok(json!({
        "id": row.get::<_, i64>(0)?,
        "paperId": row.get::<_, Option<i64>>(1)?,
        "regions": parse_json(row.get::<_, Option<String>>(2)?, json!([])),
        "text": row.get::<_, String>(3)?,
        "answer": row.get::<_, String>(4)?,
        "difficulty": row.get::<_, i64>(6)?,
        "questionType": row.get::<_, String>(7)?,
        "createdAt": row.get::<_, String>(8)?,
        "order": row.get::<_, i64>(9)?,
        "knowledge": parse_json(row.get::<_, Option<String>>(10)?, json!([])),
        "hasContent": row.get::<_, i64>(13)? != 0,
        "imageKey": row.get::<_, Option<String>>(14)?,
        "answerImageKey": row.get::<_, Option<String>>(15)?
    }))
}

/// 读出题目的完整字段（用于局部更新与写回）。
fn load_question(conn: &Connection, id: i64) -> Result<Option<Map<String, Value>>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {QUESTION_COLUMNS} FROM questions WHERE id = ?1"
        ))
        .map_err(error)?;
    let mut rows = stmt
        .query_map(params![id], |row| {
            let mut map = Map::new();
            map.insert("id".into(), json!(row.get::<_, i64>(0)?));
            map.insert("paper_id".into(), json!(row.get::<_, Option<i64>>(1)?));
            map.insert(
                "regions".into(),
                parse_json(row.get::<_, Option<String>>(2)?, json!([])),
            );
            map.insert("text".into(), json!(row.get::<_, String>(3)?));
            map.insert("answer".into(), json!(row.get::<_, String>(4)?));
            map.insert(
                "answer_blocks".into(),
                parse_json(row.get::<_, Option<String>>(5)?, Value::Null),
            );
            map.insert("difficulty".into(), json!(row.get::<_, i64>(6)?));
            map.insert("question_type".into(), json!(row.get::<_, String>(7)?));
            map.insert("created_at".into(), json!(row.get::<_, String>(8)?));
            map.insert("order".into(), json!(row.get::<_, i64>(9)?));
            map.insert(
                "knowledge".into(),
                parse_json(row.get::<_, Option<String>>(10)?, json!([])),
            );
            map.insert("analysis".into(), json!(row.get::<_, String>(11)?));
            map.insert(
                "content".into(),
                parse_json(row.get::<_, Option<String>>(12)?, Value::Null),
            );
            map.insert("image_key".into(), json!(row.get::<_, Option<String>>(14)?));
            map.insert(
                "answer_image_key".into(),
                json!(row.get::<_, Option<String>>(15)?),
            );
            Ok(map)
        })
        .map_err(error)?;
    rows.next().transpose().map_err(error)
}

/// 与前端 `question_save` 相同的落库规则：难度夹到 1~5、图片键校验、新题自动排到末尾。
fn write_question(conn: &mut Connection, value: &Map<String, Value>) -> Result<i64, String> {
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
    let answer_blocks = value
        .get("answer_blocks")
        .filter(|item| !item.is_null())
        .map(Value::to_string);
    let difficulty = value
        .get("difficulty")
        .and_then(Value::as_i64)
        .unwrap_or(1)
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
    let content = value
        .get("content")
        .filter(|item| !item.is_null())
        .map(Value::to_string);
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
        let changed = conn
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
        return Ok(id);
    }

    if order <= 0 {
        order = conn
            .query_row(
                "SELECT COALESCE(MAX(\"order\"), 0) + 1 FROM questions",
                [],
                |row| row.get(0),
            )
            .map_err(error)?;
    }
    conn.execute(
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
    Ok(conn.last_insert_rowid())
}

fn create_question(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let image_key = match read_bytes(args, "imagePath", "imageBase64") {
        Ok(bytes) => {
            let mime = image_mime(args, &bytes)?;
            Some(media::write_media(&media::media_dir(app), &mime, &bytes)?)
        }
        Err(_) => None,
    };

    let mut value = Map::new();
    value.insert("id".into(), json!(0));
    value.insert(
        "paper_id".into(),
        json!(args.get("paperId").and_then(Value::as_i64)),
    );
    value.insert(
        "regions".into(),
        args.get("regions").cloned().unwrap_or_else(|| json!([])),
    );
    value.insert(
        "text".into(),
        json!(arg_str(args, "text").unwrap_or_default()),
    );
    value.insert(
        "answer".into(),
        json!(arg_str(args, "answer").unwrap_or_default()),
    );
    value.insert("answer_blocks".into(), Value::Null);
    value.insert(
        "difficulty".into(),
        json!(args.get("difficulty").and_then(Value::as_i64).unwrap_or(1)),
    );
    value.insert(
        "question_type".into(),
        json!(arg_str(args, "questionType").unwrap_or_else(|| "其他".to_string())),
    );
    value.insert("created_at".into(), json!(now_iso()));
    value.insert("order".into(), json!(0));
    value.insert(
        "knowledge".into(),
        args.get("knowledge").cloned().unwrap_or_else(|| json!([])),
    );
    value.insert(
        "analysis".into(),
        json!(arg_str(args, "analysis").unwrap_or_default()),
    );
    value.insert("content".into(), Value::Null);
    value.insert("image_key".into(), json!(image_key));
    value.insert("answer_image_key".into(), Value::Null);

    let id = with_conn(app, |conn| write_question(conn, &value))?;
    Ok(json!({ "questionId": id, "imageKey": image_key }))
}

fn update_question(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let id = arg_i64(args, "questionId")?;
    with_conn(app, |conn| {
        let mut value = load_question(conn, id)?.ok_or_else(|| "题目不存在".to_string())?;
        if let Some(text) = args.get("text").and_then(Value::as_str) {
            // 题干与题目文档必须同源：改 text 时一并重建文档，避免两边显示不一致
            if value
                .get("content")
                .map(content_has_figure)
                .unwrap_or(false)
            {
                return Err(
                    "该题已有带插图的题目文档，改题干请用 question_set_content，以免插图位置丢失"
                        .to_string(),
                );
            }
            value.insert("text".into(), json!(text));
            value.insert("content".into(), text_to_doc(text));
        }
        if let Some(answer) = args.get("answer").and_then(Value::as_str) {
            value.insert("answer".into(), json!(answer));
        }
        if let Some(kind) = arg_str(args, "questionType") {
            value.insert("question_type".into(), json!(kind));
        }
        if let Some(difficulty) = args.get("difficulty").and_then(Value::as_i64) {
            value.insert("difficulty".into(), json!(difficulty));
        }
        if let Some(knowledge) = args.get("knowledge") {
            value.insert("knowledge".into(), knowledge.clone());
        }
        if let Some(analysis) = args.get("analysis").and_then(Value::as_str) {
            value.insert("analysis".into(), json!(analysis));
        }
        if let Some(regions) = args.get("regions") {
            value.insert("regions".into(), regions.clone());
        }
        write_question(conn, &value)
    })?;
    Ok(json!({ "questionId": id, "updated": true }))
}

fn delete_question(app: &AppHandle, id: i64) -> Result<Value, String> {
    with_conn(app, |conn| {
        conn.execute("DELETE FROM questions WHERE id = ?1", params![id])
            .map_err(error)
    })?;
    let state = app.state::<AppState>();
    media::schedule_gc(app, &state);
    Ok(json!({ "questionId": id, "deleted": true }))
}

fn list_questions(app: &AppHandle, args: &Value) -> Result<Value, String> {
    with_conn(app, |conn| {
        let paper_id = args.get("paperId").and_then(Value::as_i64);
        let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(-1);
        let offset = args.get("offset").and_then(Value::as_i64).unwrap_or(0);
        let sql = format!(
            "SELECT {QUESTION_COLUMNS} FROM questions
             WHERE (?1 IS NULL OR paper_id = ?1)
             ORDER BY \"order\" ASC, id ASC LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = conn.prepare(&sql).map_err(error)?;
        let rows = stmt
            .query_map(params![paper_id, limit, offset], summary_value)
            .map_err(error)?;
        let questions = rows.collect::<Result<Vec<_>, _>>().map_err(error)?;
        Ok(Value::Array(questions))
    })
}

fn get_question(app: &AppHandle, id: i64) -> Result<Value, String> {
    let value =
        with_conn(app, |conn| load_question(conn, id))?.ok_or_else(|| "题目不存在".to_string())?;
    let image_key = value
        .get("image_key")
        .and_then(Value::as_str)
        .map(str::to_string);
    let answer_image_key = value
        .get("answer_image_key")
        .and_then(Value::as_str)
        .map(str::to_string);
    let media_path = |key: &Option<String>| -> Option<String> {
        key.as_ref()
            .and_then(|key| media::media_path(app, key).ok())
            .map(|path| path.to_string_lossy().to_string())
    };
    Ok(json!({
        "id": value.get("id"),
        "paperId": value.get("paper_id"),
        "regions": value.get("regions"),
        "text": value.get("text"),
        "answer": value.get("answer"),
        "answerBlocks": value.get("answer_blocks"),
        "difficulty": value.get("difficulty"),
        "questionType": value.get("question_type"),
        "createdAt": value.get("created_at"),
        "order": value.get("order"),
        "knowledge": value.get("knowledge"),
        "analysis": value.get("analysis"),
        "content": value.get("content"),
        "imagePath": media_path(&image_key),
        "answerImagePath": media_path(&answer_image_key)
    }))
}

// ---------- 题目文档 ----------

fn text_node(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

/// 一行文本 → 段落子节点：行内 `$...$` 拆成公式节点（与前端 lineToNode 同一规则）。
fn line_children(line: &str) -> Vec<Value> {
    let bytes = line.as_bytes();
    let mut children = Vec::new();
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'$' {
            let mut end = index + 1;
            while end < bytes.len() && bytes[end] != b'$' {
                end += 1;
            }
            if end < bytes.len() && end > index + 1 {
                if index > last {
                    children.push(text_node(&line[last..index]));
                }
                children.push(json!({
                    "type": "mathInline",
                    "attrs": { "latex": &line[index + 1..end] }
                }));
                index = end + 1;
                last = index;
                continue;
            }
        }
        index += 1;
    }
    if last < bytes.len() {
        children.push(text_node(&line[last..]));
    }
    children
}

fn line_to_node(line: &str) -> Value {
    let trimmed = line.trim_end();
    if trimmed.len() > 4 && trimmed.starts_with("$$") && trimmed.ends_with("$$") {
        return json!({
            "type": "mathBlock",
            "attrs": { "latex": &trimmed[2..trimmed.len() - 2] }
        });
    }
    json!({ "type": "paragraph", "content": line_children(line) })
}

/// 纯文本 → 题目文档（与前端 blocksToDoc 同一规则）。
fn text_to_doc(text: &str) -> Value {
    let nodes: Vec<Value> = text
        .replace("\r\n", "\n")
        .split('\n')
        .map(line_to_node)
        .collect();
    json!({ "type": "doc", "content": nodes })
}

/// 题目文档里是否已有插图节点（插图位置无法从纯文本还原，重建会丢图）
fn content_has_figure(content: &Value) -> bool {
    content
        .get("content")
        .and_then(Value::as_array)
        .map(|nodes| {
            nodes
                .iter()
                .any(|node| node.get("type").and_then(Value::as_str) == Some("figure"))
        })
        .unwrap_or(false)
}

fn figure_node(key: &str, block: &Value) -> Value {
    let width = block
        .get("width")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(0.1, 1.0))
        .unwrap_or(1.0);
    let align = match block.get("align").and_then(Value::as_str) {
        Some("left") => "left",
        Some("right") => "right",
        _ => "center",
    };
    json!({
        "type": "figure",
        "attrs": {
            "src": format!("media:{key}"),
            "bbox": Value::Null,
            "unresolved": false,
            "width": width,
            "align": align,
            "gapBefore": 1
        }
    })
}

/// blocks → 题目文档 + 纯文本（与前端 docToPlainText 同一规则）。
fn build_content(app: &AppHandle, blocks: &Value) -> Result<(Value, String), String> {
    let items = blocks
        .as_array()
        .ok_or_else(|| "blocks 必须是数组".to_string())?;
    let mut nodes: Vec<Value> = Vec::new();
    let mut lines: Vec<String> = Vec::new();

    for block in items {
        let kind = block.get("type").and_then(Value::as_str).unwrap_or("text");
        match kind {
            "text" => {
                let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                for line in text.replace("\r\n", "\n").split('\n') {
                    let node = line_to_node(line);
                    if node.get("type").and_then(Value::as_str) == Some("mathBlock") {
                        let latex = node
                            .get("attrs")
                            .and_then(|attrs| attrs.get("latex"))
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        lines.push(format!("$${latex}$$"));
                    } else {
                        let mut plain = String::new();
                        for child in node
                            .get("content")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default()
                        {
                            match child.get("type").and_then(Value::as_str) {
                                Some("text") => plain.push_str(
                                    child.get("text").and_then(Value::as_str).unwrap_or(""),
                                ),
                                Some("mathInline") => {
                                    let latex = child
                                        .get("attrs")
                                        .and_then(|attrs| attrs.get("latex"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("");
                                    plain.push('$');
                                    plain.push_str(latex);
                                    plain.push('$');
                                }
                                _ => {}
                            }
                        }
                        if !plain.trim().is_empty() {
                            lines.push(plain);
                        }
                    }
                    nodes.push(node);
                }
            }
            "math" => {
                let latex = block.get("latex").and_then(Value::as_str).unwrap_or("");
                if block
                    .get("display")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    nodes.push(json!({ "type": "mathBlock", "attrs": { "latex": latex } }));
                    lines.push(format!("$${latex}$$"));
                } else {
                    nodes.push(json!({
                        "type": "paragraph",
                        "content": [{ "type": "mathInline", "attrs": { "latex": latex } }]
                    }));
                    lines.push(format!("${latex}$"));
                }
            }
            "image" => {
                let bytes = read_bytes(block, "imagePath", "imageBase64")?;
                let mime = image_mime(block, &bytes)?;
                let key = media::write_media(&media::media_dir(app), &mime, &bytes)?;
                nodes.push(figure_node(&key, block));
                lines.push("[图片]".to_string());
            }
            other => return Err(format!("不支持的块类型：{other}")),
        }
    }

    let doc = json!({ "type": "doc", "content": nodes });
    let text = lines.join("\n").trim().to_string();
    Ok((doc, text))
}

fn set_content(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let id = arg_i64(args, "questionId")?;
    // 题干纯文本一律由 blocks 推导：显式传入的 text 会被忽略，避免题库列表与题目文档显示不一致
    let (doc, text) = build_content(app, args.get("blocks").unwrap_or(&Value::Null))?;

    with_conn(app, |conn| {
        let mut value = load_question(conn, id)?.ok_or_else(|| "题目不存在".to_string())?;
        value.insert("content".into(), doc.clone());
        value.insert("text".into(), json!(text));
        write_question(conn, &value)
    })?;

    Ok(json!({ "questionId": id, "text": text, "content": doc }))
}

// ---------- 知识点 ----------

fn list_knowledge(conn: &Connection) -> Result<Value, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, parent_id, subject FROM knowledge ORDER BY name ASC")
        .map_err(error)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
                "parentId": row.get::<_, Option<i64>>(2)?,
                "subject": row.get::<_, String>(3)?
            }))
        })
        .map_err(error)?;
    let points = rows.collect::<Result<Vec<_>, _>>().map_err(error)?;
    Ok(Value::Array(points))
}

fn upsert_knowledge(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let name = arg_str(args, "name").ok_or_else(|| "缺少参数 name".to_string())?;
    let subject = arg_str(args, "subject").unwrap_or_default();
    let parent_id = args.get("parentId").and_then(Value::as_i64);

    let id = with_conn(app, |conn| {
        conn.execute(
            "INSERT INTO knowledge(name, parent_id, subject) VALUES (?1, ?2, ?3)
             ON CONFLICT(name, subject) DO UPDATE SET parent_id = excluded.parent_id",
            params![name, parent_id, subject],
        )
        .map_err(error)?;
        conn.query_row(
            "SELECT id FROM knowledge WHERE name = ?1 AND subject = ?2",
            params![name, subject],
            |row| row.get::<_, i64>(0),
        )
        .map_err(error)
    })?;

    Ok(json!({ "id": id, "name": name, "subject": subject }))
}

// ---------- 分发 ----------

pub fn call(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let result = match name {
        "library_stats" => with_conn(app, |conn| crate::store::data_counts(conn)),
        "paper_list" => with_conn(app, |conn| list_papers(conn)),
        "paper_get" => {
            let id = arg_i64(args, "paperId")?;
            let paper = with_conn(app, |conn| paper_value(conn, id))?
                .ok_or_else(|| "试卷不存在".to_string())?;
            let question_count = with_conn(app, |conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM questions WHERE paper_id = ?1",
                    params![id],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(error)
            })?;
            let path = paper_file_path(app, id);
            Ok(json!({
                "paper": paper,
                "questionCount": question_count,
                "filePath": path,
                "fileExists": Path::new(&path).is_file()
            }))
        }
        "paper_import" => import_paper(app, args),
        "paper_delete" => delete_paper(app, arg_i64(args, "paperId")?),
        "question_list" => list_questions(app, args),
        "question_get" => get_question(app, arg_i64(args, "questionId")?),
        "question_create" => create_question(app, args),
        "question_update" => update_question(app, args),
        "question_set_content" => set_content(app, args),
        "question_delete" => delete_question(app, arg_i64(args, "questionId")?),
        "knowledge_list" => with_conn(app, |conn| list_knowledge(conn)),
        "knowledge_upsert" => upsert_knowledge(app, args),
        other => Err(format!("未知工具：{other}")),
    };

    if result.is_ok() && is_mutating(name) {
        notify_changed(app, name);
    }
    result
}

fn is_mutating(name: &str) -> bool {
    matches!(
        name,
        "paper_import"
            | "paper_delete"
            | "question_create"
            | "question_update"
            | "question_set_content"
            | "question_delete"
            | "knowledge_upsert"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_inline_math_into_nodes() {
        let children = line_children("已知 $x=1$ 求 $y$");
        assert_eq!(children.len(), 4);
        assert_eq!(children[0]["type"], "text");
        assert_eq!(children[1]["type"], "mathInline");
        assert_eq!(children[1]["attrs"]["latex"], "x=1");
        assert_eq!(children[3]["attrs"]["latex"], "y");
    }

    #[test]
    fn keeps_unmatched_dollar_as_text() {
        let children = line_children("价格 $5 起");
        assert_eq!(children.len(), 1);
        assert_eq!(children[0]["text"], "价格 $5 起");
    }

    #[test]
    fn whole_line_display_math_becomes_block() {
        let node = line_to_node("$$E=mc^2$$");
        assert_eq!(node["type"], "mathBlock");
        assert_eq!(node["attrs"]["latex"], "E=mc^2");
    }

    #[test]
    fn text_to_doc_keeps_lines_and_math() {
        let doc = text_to_doc("19.（17分）\n(1) 求 $f(x)$ 的最大值\n$$E=mc^2$$");
        let nodes = doc["content"].as_array().unwrap();
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0]["type"], "paragraph");
        assert_eq!(nodes[0]["content"][0]["text"], "19.（17分）");
        assert_eq!(nodes[1]["content"][1]["type"], "mathInline");
        assert_eq!(nodes[2]["type"], "mathBlock");
    }

    #[test]
    fn detects_figures_in_content() {
        assert!(content_has_figure(
            &json!({ "type": "doc", "content": [{ "type": "figure", "attrs": {} }] })
        ));
        assert!(!content_has_figure(
            &json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [] }] })
        ));
        assert!(!content_has_figure(&Value::Null));
    }

    #[test]
    fn sniffs_supported_source_types() {
        assert_eq!(sniff_source_type(b"%PDF-1.7"), Some("pdf"));
        assert_eq!(sniff_source_type(b"\x89PNG\r\n\x1a\nrest"), Some("image"));
        assert_eq!(sniff_source_type(b"PK\x03\x04docx"), None);
    }

    #[test]
    fn formats_timestamp_as_iso() {
        assert_eq!(now_iso(), now_iso());
        assert!(now_iso().ends_with("Z"));
        assert_eq!(now_iso().len(), 24);
    }

    #[test]
    fn summary_maps_columns_in_question_order() {
        let conn = Connection::open_in_memory().unwrap();
        db::ensure_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO questions(id, paper_id, regions, text, answer, answer_blocks, difficulty,
             question_type, created_at, \"order\", knowledge, analysis, content, has_content, image_key)
             VALUES (1, NULL, '[]', '题干', '答案', '[{\"type\":\"text\"}]', 2, '单选题', '2026-01-01', 7,
             '[\"力学\"]', '分析', NULL, 0, NULL)",
            [],
        )
        .unwrap();

        let sql = format!("SELECT {QUESTION_COLUMNS} FROM questions");
        let mut stmt = conn.prepare(&sql).unwrap();
        let value = stmt.query_row([], summary_value).unwrap();

        assert_eq!(value["text"], "题干");
        assert_eq!(value["answer"], "答案");
        assert_eq!(value["difficulty"], 2);
        assert_eq!(value["questionType"], "单选题");
        assert_eq!(value["createdAt"], "2026-01-01");
        assert_eq!(value["order"], 7);
        assert_eq!(value["knowledge"][0], "力学");
        assert_eq!(value["hasContent"], false);
    }
}
