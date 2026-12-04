use crate::Workbench;
use serde_json::Value;
use std::process::Stdio;
use tauri::State;
use tokio::io::AsyncWriteExt;

#[tauri::command]
pub async fn local_mcp_control(
    workbench: State<'_, Workbench>,
    action: String,
    input: Value,
) -> Result<Value, String> {
    if !["status", "set"].contains(&action.as_str()) {
        return Err("未知本地能力操作".into());
    }
    let entry = workbench.paths.component("local-mcp").join("cli.mjs");
    if !entry.is_file() { return Err("本地能力管理组件尚未安装".into()); }
    let bytes = serde_json::to_vec(&input).map_err(|_| "本地能力参数无效")?;
    if bytes.len() > 4096 { return Err("本地能力参数过长".into()); }
    let mut command = tokio::process::Command::new(workbench.paths.node());
    command.arg(entry).arg("--root").arg(&workbench.paths.root).arg("--action").arg(action);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|_| "无法启动本地能力组件")?;
    child.stdin.take().ok_or("本地能力输入不可用")?.write_all(&bytes).await.map_err(|_| "设置未送达")?;
    let output = tokio::time::timeout(std::time::Duration::from_secs(12), child.wait_with_output())
        .await.map_err(|_| "设置结果待核对，请刷新状态")?
        .map_err(|_| "本地能力组件未返回")?;
    let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| "本地能力回执不可读，请刷新核对")?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(format!("本地能力操作未完成：{}", result.get("error").and_then(Value::as_str).unwrap_or("LOCAL_MCP_FAILED")));
    }
    Ok(result.get("data").cloned().unwrap_or(Value::Null))
}
