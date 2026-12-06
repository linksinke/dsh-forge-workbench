use crate::Workbench;
use serde_json::{json, Value};
use std::process::Stdio;
use tauri::State;
use tokio::io::AsyncWriteExt;

#[tauri::command]
pub async fn creative_command(
    workbench: State<'_, Workbench>,
    action: String,
    input: Value,
    scene_id: String,
    expected_directory: Option<String>,
) -> Result<Value, String> {
    if !["status", "configure", "submit", "list", "job", "cancel", "preview"].contains(&action.as_str()) {
        return Err("未知建模操作".into());
    }
    let mut payload = input;
    // Only the native operator UI may configure the executable. MCP has no config tool.
    if action == "configure"
        && (payload.as_object().map(|v| v.len()) != Some(1)
            || payload.get("blender").and_then(Value::as_str).is_none())
    {
        return Err("只能设置 Blender 程序位置".into());
    }
    let state = workbench.storage.load()?.state;
    if action == "submit" && !state.get("scenes").and_then(Value::as_array)
        .map(|scenes| scenes.iter().any(|s| s.get("id").and_then(Value::as_str) == Some(scene_id.as_str()))).unwrap_or(false) {
        return Err("场景尚未保存".into());
    }
    let workspace = if let Some(ref expected) = expected_directory {
        let root = program_root(&workbench, &state)?;
        if dunce::canonicalize(expected).map_err(|_| "工作区不可用")? != root {
            return Err("工作区已改变，本次操作停止".into());
        }
        Some(root)
    } else if action == "submit" {
        // Existing /design callers retain their explicitly selected scene directory.
        let directory = state.get("scenes").and_then(Value::as_array)
            .and_then(|scenes| scenes.iter().find(|s| s.get("id").and_then(Value::as_str) == Some(scene_id.as_str())))
            .and_then(|scene| scene.get("directory")).and_then(Value::as_str).ok_or("场景目录未配置")?;
        let root = dunce::canonicalize(directory).map_err(|_| "场景目录不可用")?;
        if !root.is_dir() { return Err("场景目录不可用".into()); }
        Some(root)
    } else { None };
    let entry = workbench.paths.component("creative").join("cli.mjs");
    if !entry.is_file() { return Err("建模组件尚未随程序安装".into()); }
    if payload.is_null() { payload = json!({}); }
    let bytes = serde_json::to_vec(&payload).map_err(|_| "建模参数无效")?;
    if bytes.len() > 16384 { return Err("建模参数过长".into()); }
    let mut command = tokio::process::Command::new(workbench.paths.node());
    command.arg(entry).arg("--root").arg(&workbench.paths.root).arg("--action").arg(action);
    if let Some(ref directory) = workspace { command.arg("--workspace").arg(directory); }
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    if let Some(ref expected) = workspace {
        if expected_directory.is_some() && program_root(&workbench, &workbench.storage.load()?.state)? != *expected {
            return Err("工作区已改变，本次操作停止".into());
        }
    }
    let mut child = command.spawn().map_err(|_| "无法启动建模组件")?;
    child.stdin.take().ok_or("建模输入不可用")?.write_all(&bytes).await.map_err(|_| "建模请求未送达")?;
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), child.wait_with_output())
        .await.map_err(|_| "提交结果待核对，请先查询作业，勿重复新建")?
        .map_err(|_| "建模组件未返回")?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| "建模回执不可读")?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(format!("建模操作未完成：{}", result.get("error").and_then(Value::as_str).unwrap_or("CREATIVE_REQUEST_FAILED")));
    }
    Ok(result.get("data").cloned().unwrap_or(Value::Null))
}

fn program_root(workbench: &Workbench, state: &Value) -> Result<std::path::PathBuf, String> {
    let requested = state.pointer("/programWorkspace/directory").and_then(Value::as_str)
        .map(std::path::PathBuf::from).unwrap_or_else(|| workbench.paths.workspace_dir.clone());
    let canonical = dunce::canonicalize(&requested).map_err(|_| "程序工作区目录不可用")?;
    if !canonical.is_dir() { return Err("程序工作区目录不可用".into()); }
    Ok(canonical)
}

/// 读一步配方作业的模型产物：只认作业记录里的 output，且必须落在它的 workspace 内。
/// 返回 base64，供页面三维视口直接加载，不暴露任意路径读取。
#[tauri::command]
pub async fn creative_artifact(
    workbench: State<'_, Workbench>,
    job: String,
) -> Result<Value, String> {
    if !(1..=80).contains(&job.len()) || !job.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("作业标识无效".into());
    }
    let root = workbench.paths.root.clone();
    let mut record = None;
    for folder in [
        root.join("data").join("state").join("services").join("creative").join("jobs"),
        root.join("data").join("creative").join("jobs"),
    ] {
        let path = folder.join(format!("{job}.json"));
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                record = Some(value);
                break;
            }
        }
    }
    let record = record.ok_or("没有找到该作业")?;
    let output = record.get("output").and_then(Value::as_str).ok_or("作业产物目录缺失")?;
    let workspace = record.get("workspace").and_then(Value::as_str).ok_or("作业工作区缺失")?;
    let output = dunce::canonicalize(output).map_err(|_| "产物目录不可用")?;
    let workspace = dunce::canonicalize(workspace).map_err(|_| "作业工作区不可用")?;
    if !output.starts_with(&workspace) {
        return Err("产物目录越界".into());
    }
    let file = output.join("model.glb");
    let info = std::fs::metadata(&file).map_err(|_| "产物里没有 model.glb")?;
    if info.len() > 24 * 1024 * 1024 {
        return Err("模型文件过大".into());
    }
    let bytes = std::fs::read(&file).map_err(|_| "读取模型失败")?;
    Ok(json!({ "name": "model.glb", "bytes": bytes.len(), "data": base64(&bytes) }))
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let value = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((value >> 18) & 63) as usize] as char);
        out.push(TABLE[((value >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((value >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(value & 63) as usize] as char } else { '=' });
    }
    out
}

#[tauri::command]
pub async fn creative_workspace(
    workbench: State<'_, Workbench>, action: String, input: Value,
    request_id: Option<String>, expected_directory: String,
) -> Result<Value, String> {
    if !["list", "get", "create", "save", "commit", "version", "link", "session", "export", "request", "asset"].contains(&action.as_str()) {
        return Err("未知作品操作".into());
    }
    let state = workbench.storage.load()?.state;
    let workspace = program_root(&workbench, &state)?;
    let expected = dunce::canonicalize(expected_directory).map_err(|_| "工作区已改变，请重新打开作品")?;
    if expected != workspace { return Err("工作区已改变，本次操作停止".into()); }
    let entry = workbench.paths.component("creative").join("catalog-cli.mjs");
    if !entry.is_file() { return Err("作品管理组件尚未随程序安装".into()); }
    let payload = serde_json::to_vec(&json!({"input": input, "requestId": request_id})).map_err(|_| "作品参数无效")?;
    if payload.len() > 28 * 1024 * 1024 { return Err("作品请求过大".into()); }
    let mut command = tokio::process::Command::new(workbench.paths.node());
    command.arg(entry).arg("--workspace").arg(&workspace).arg("--action").arg(action)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    if program_root(&workbench, &workbench.storage.load()?.state)? != workspace {
        return Err("工作区已改变，本次操作停止".into());
    }
    let mut child = command.spawn().map_err(|_| "无法启动作品管理组件")?;
    child.stdin.take().ok_or("作品输入不可用")?.write_all(&payload).await.map_err(|_| "作品请求未送达")?;
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), child.wait_with_output()).await
        .map_err(|_| "操作结果待核对，请查询原请求")?.map_err(|_| "作品组件未返回")?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| "作品回执不可读")?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(format!("作品操作未完成：{}", result.get("error").and_then(Value::as_str).unwrap_or("CATALOG_FAILED")));
    }
    Ok(result.get("data").cloned().unwrap_or(Value::Null))
}
