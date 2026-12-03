//! 只读微信 / QQ / TIM 适配器，不暴露发送/点击/回填/附件执行接口。
use serde::Deserialize;
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tauri::State;
use tokio::io::AsyncWriteExt;

#[derive(Default)]
pub struct WechatWatch {
    wechat: tokio::sync::Mutex<()>,
    qq: tokio::sync::Mutex<()>,
}

#[derive(Default, Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WatchChannel {
    #[default]
    Wechat,
    Qq,
}

#[derive(Deserialize, serde::Serialize)]
pub struct Rule {
    name: String,
    kind: String,
    #[serde(rename = "mentionsOnly")]
    mentions_only: bool,
}
#[derive(Deserialize, serde::Serialize)]
pub struct Isolation {
    name: String,
    reason: String,
}
#[derive(Deserialize, serde::Serialize)]
pub struct Request {
    #[serde(default)]
    channel: WatchChannel,
    version: u8,
    enabled: bool,
    rules: Vec<Rule>,
    isolated: Vec<Isolation>,
}

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 128
        && !name.chars().any(|ch| ['\r', '\n', '\0'].contains(&ch))
}

#[tauri::command]
pub async fn wechat_watch_poll(
    webview: tauri::Webview,
    watch: State<'_, WechatWatch>,
    request: Request,
) -> Result<Value, String> {
    let label = match request.channel {
        WatchChannel::Wechat => "微信",
        WatchChannel::Qq => "QQ / TIM",
    };
    if webview.label() != "main"
        || request.version != 1
        || request.rules.len() > 100
        || request.isolated.len() > 200
        || request.rules.iter().any(|rule| {
            !valid_name(&rule.name) || !["contact", "group"].contains(&rule.kind.as_str())
        })
        || request.isolated.iter().any(|rule| {
            !valid_name(&rule.name) || !["work", "family", "other"].contains(&rule.reason.as_str())
        })
    {
        return Err("消息只读规则无效".into());
    }
    let gate = match request.channel {
        WatchChannel::Wechat => &watch.wechat,
        WatchChannel::Qq => &watch.qq,
    };
    let _gate = gate.try_lock().map_err(|_| "当前渠道检测正在进行")?;
    if !cfg!(windows) {
        return Ok(
            json!({"channel":request.channel,"state":"unsupported","reason":"消息只读观察目前仅支持 Windows","sourceSession":"","sampledAt":"","partial":false,"items":[]}),
        );
    }
    let system = std::env::var_os("SystemRoot").ok_or("Windows 目录不可用")?;
    let executable =
        std::path::PathBuf::from(system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut command = tokio::process::Command::new(executable);
    command.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Mta",
        "-Command",
        include_str!("wechat_watch.ps1"),
    ]);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|_| "无法启动消息只读检测")?;
    let _owner = crate::process_owner::ProcessOwner::attach(&child)
        .map_err(|_| "无法托管消息只读检测进程")?;
    let encoded = serde_json::to_vec(&request).map_err(|_| "消息规则编码失败")?;
    let output = tokio::time::timeout(Duration::from_secs(8), async move {
        if let Some(mut input) = child.stdin.take() {
            input
                .write_all(&encoded)
                .await
                .map_err(|_| "消息规则传递失败")?;
        }
        child
            .wait_with_output()
            .await
            .map_err(|_| "消息只读检测失败")
    })
    .await
    .map_err(|_| "消息可访问性检测超时；没有点击或打开会话")??;
    if !output.status.success() || output.stdout.len() > 512_000 {
        return Err("消息只读接口暂不可用；未读取聊天数据库或修改客户端配置".into());
    }
    let mut result: Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "未返回可验证的会话列表")?;
    let state = result
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let reason = match state {
        "not-running" => "客户端尚未运行",
        "window-unavailable" => "主窗口不可读或存在多个可用列表",
        "accessibility-unavailable" => "没有找到可唯一识别的会话列表，尚未接通消息",
        "ready" if result.get("source").and_then(Value::as_str) == Some("notifications") => {
            "系统通知接口可用；未读列表仍不可读"
        }
        "ready" if request.enabled => "只读会话列表已接通",
        "ready" => "会话列表可读，跟踪已暂停",
        _ => return Err("消息只读状态无法核实".into()),
    };
    result["channel"] = json!(request.channel);
    result["reason"] = json!(format!("{label}：{reason}"));
    Ok(result)
}
