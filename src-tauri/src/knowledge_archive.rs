//! Durable originals and catalogue share one transaction in an owned workspace DB.
//! No source files are moved, renamed or removed. Not part of cache cleanup.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::State;

const MAX_FILE: usize = 16 * 1024 * 1024;
const CATEGORIES: &[&str] = &["law", "research", "enterprise", "design", "reference", "inbox"];
fn valid_id(id: &str) -> bool { id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn validate_record(record: &Value, bytes: &[u8]) -> Result<String, String> {
    let id = record["id"].as_str().filter(|id| valid_id(id)).ok_or("档案标识无效")?;
    if bytes.len() > MAX_FILE || record["size"].as_u64() != Some(bytes.len() as u64) { return Err("文件大小无效或超过16MB".into()); }
    if format!("{:x}", Sha256::digest(bytes)) != id { return Err("文件完整性校验失败".into()); }
    for key in ["name", "relativePath", "mime", "importedAt", "text"] {
        if !record[key].is_string() { return Err("档案元数据无效".into()); }
    }
    if record["name"].as_str().unwrap_or("").len() > 4096 || record["relativePath"].as_str().unwrap_or("").len() > 8192 || record["text"].as_str().unwrap_or("").len() > 2 * 1024 * 1024 || !record["modifiedAt"].is_number() || record["manualCategory"].as_bool() != Some(false) || chrono::DateTime::parse_from_rfc3339(record["importedAt"].as_str().unwrap_or("")).is_err() { return Err("档案元数据超限或无效".into()); }
    for key in ["category", "automaticCategory"] { if !CATEGORIES.contains(&record[key].as_str().unwrap_or("")) { return Err("档案分类无效".into()); } }
    if !["indexed", "unsupported", "too-large", "unreadable"].contains(&record["textStatus"].as_str().unwrap_or("")) { return Err("索引状态无效".into()); }
    Ok(id.to_owned())
}
fn execute(root: std::path::PathBuf, action: String, record: Option<Value>, bytes: Option<Vec<u8>>, id: Option<String>, category: Option<String>) -> Result<Value, String> {
    if !["list", "import", "category", "read"].contains(&action.as_str()) { return Err("未知档案操作".into()); }
    let directory = root.join("知识档案");
    for path in [&directory, &directory.join("archive-v1.sqlite3")] {
        if let Ok(metadata) = std::fs::symlink_metadata(path) {
            #[cfg(windows)]
            let link = { use std::os::windows::fs::MetadataExt; metadata.file_attributes() & 0x400 != 0 };
            #[cfg(not(windows))]
            let link = metadata.file_type().is_symlink();
            if link { return Err("知识档案路径包含链接，请核验真实位置后重试".into()); }
        }
    }
    std::fs::create_dir_all(&directory).map_err(|_| "知识档案目录不可写")?;
    let mut db = Connection::open(directory.join("archive-v1.sqlite3")).map_err(|_| "知识档案无法打开，请保留数据后检查")?;
    db.busy_timeout(std::time::Duration::from_secs(5)).map_err(|_| "档案存储暂不可用")?;
    let version: u32 = db.query_row("PRAGMA user_version", [], |row| row.get(0)).map_err(|_| "档案版本不可读")?;
    if version > 1 { return Err("档案来自更新版本，请使用对应版本打开，未修改资料".into()); }
    db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS archive_assets(id TEXT PRIMARY KEY, metadata TEXT NOT NULL, original BLOB NOT NULL);").map_err(|_| "档案目录初始化失败，已有资料未清空")?;
    if version == 0 { db.pragma_update(None, "user_version", 1).map_err(|_| "档案版本登记失败")?; }
    let failed = |_| "档案操作失败，请检查空间或权限后重试".to_owned();
    if action == "list" {
        let mut statement = db.prepare("SELECT metadata FROM archive_assets ORDER BY id").map_err(failed)?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0)).map_err(failed)?;
        let mut values = Vec::new();
        for row in rows { values.push(serde_json::from_str::<Value>(&row.map_err(failed)?).map_err(|_| "档案目录格式异常，原件仍保留")?); }
        return Ok(json!(values));
    }
    if action == "import" {
        let mut record = record.ok_or("缺少档案元数据")?;
        let bytes = bytes.ok_or("缺少文件内容")?;
        let id = validate_record(&record, &bytes)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(failed)?;
        let previous: Option<String> = tx.query_row("SELECT metadata FROM archive_assets WHERE id=?1", [&id], |row| row.get(0)).optional().map_err(failed)?;
        if let Some(previous) = previous {
            let old: Value = serde_json::from_str(&previous).map_err(|_| "已有档案格式异常，未覆盖原件")?;
            record["importedAt"] = old["importedAt"].clone();
            record["manualCategory"] = old["manualCategory"].clone();
            if old["manualCategory"] == true { record["category"] = old["category"].clone(); }
            tx.execute("UPDATE archive_assets SET metadata=?1 WHERE id=?2", params![record.to_string(), id]).map_err(failed)?;
        } else {
            tx.execute("INSERT INTO archive_assets(id,metadata,original) VALUES(?1,?2,?3)", params![id, record.to_string(), bytes]).map_err(failed)?;
        }
        tx.commit().map_err(failed)?;
        return Ok(record);
    }
    let id = id.filter(|value| valid_id(value)).ok_or("档案标识无效")?;
    if action == "read" {
        let original: Vec<u8> = db.query_row("SELECT original FROM archive_assets WHERE id=?1", [&id], |row| row.get(0)).map_err(failed)?;
        if original.len() > MAX_FILE || format!("{:x}", Sha256::digest(&original)) != id { return Err("原件完整性校验失败，请保留档案并检查备份".into()); }
        return Ok(json!(original));
    }
    let category = category.ok_or("缺少分类")?;
    if category != "auto" && !CATEGORIES.contains(&category.as_str()) { return Err("档案分类无效".into()); }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(failed)?;
    let metadata: String = tx.query_row("SELECT metadata FROM archive_assets WHERE id=?1", [&id], |row| row.get(0)).map_err(failed)?;
    let mut record: Value = serde_json::from_str(&metadata).map_err(|_| "档案目录格式异常，未修改")?;
    record["manualCategory"] = json!(category != "auto");
    record["category"] = if category == "auto" { record["automaticCategory"].clone() } else { json!(category) };
    tx.execute("UPDATE archive_assets SET metadata=?1 WHERE id=?2", params![record.to_string(), id]).map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn knowledge_archive(webview: tauri::Webview, workbench: State<'_, crate::Workbench>, action: String, record: Option<Value>, bytes: Option<Vec<u8>>, id: Option<String>, category: Option<String>) -> Result<Value, String> {
    if webview.label() != "main" { return Err("仅主工作台可读取知识档案".into()); }
    let root = workbench.paths.workspace_dir.clone();
    tauri::async_runtime::spawn_blocking(move || execute(root, action, record, bytes, id, category)).await.map_err(|_| "档案任务未完成，请重试")?
}
