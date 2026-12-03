//! 复用DSHhub的插件优先/官方API回退策略；不向渲染层返回凭据。
use crate::{process_owner::configure_child, Workbench};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct AccountBalance(Mutex<Option<(Instant, Value)>>);

#[tauri::command]
pub async fn open_account_usage(webview: tauri::Webview) -> Result<(), String> {
    if webview.label() != "main" { return Err("仅主工作台可打开用量页面".into()); }
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    let mut command = tokio::process::Command::new(program);
    command.arg("https://platform.deepseek.com/usage").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.spawn().map_err(|_| "无法打开 DeepSeek 用量页面")?;
    Ok(())
}

#[tauri::command]
pub async fn account_balance(webview: tauri::Webview, workbench: State<'_, Workbench>, balance: State<'_, AccountBalance>, force: Option<bool>) -> Result<Value, String> {
    if webview.label() != "main" { return Err("仅主工作台可查询余额".into()); }
    // 合并并发请求，自动刷新30秒缓存；手动刷新保留5秒下限。
    let mut cache = balance.inner().0.lock().await;
    if let Some((at, value)) = cache.as_ref() {
        if at.elapsed() < Duration::from_secs(if force.unwrap_or(false) { 5 } else { 30 }) { return Ok(value.clone()); }
    }
    let value = match workbench.engine.balance_plugin().await {
        Some(value) => value,
        None => {
            let mut command = tokio::process::Command::new(workbench.paths.node());
            command.arg("-e").arg(concat!(include_str!("account-balance.cjs"), "\nmodule.exports.queryBalance({home:process.argv[1],engineEntry:process.argv[2]}).then(value=>process.stdout.write(JSON.stringify(value))).catch(()=>process.exitCode=1);"))
                .arg(&workbench.paths.engine_home).arg(workbench.paths.engine_entry())
                .current_dir(&workbench.paths.workspace_dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
            configure_child(&mut command, &workbench.paths);
            match tokio::time::timeout(Duration::from_secs(18), command.output()).await {
                Ok(Ok(output)) if output.status.success() && output.stdout.len() <= 64 * 1024 => serde_json::from_slice::<Value>(&output.stdout).map_err(|_| "余额查询响应无效")?,
                _ => json!({"provider":"DeepSeek","status":"error","code":"runtime","message":"余额查询暂不可用，请检查便携 Node 运行时后重试"}),
            }
        }
    };
    *cache = Some((Instant::now(), value.clone()));
    Ok(value)
}
