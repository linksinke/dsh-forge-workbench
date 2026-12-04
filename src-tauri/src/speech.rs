use crate::logging::{text_length_bucket, LogService};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};

struct ActiveSpeech { id: String, cancel: Option<oneshot::Sender<bool>> }
#[derive(Default)]
pub struct SpeechInput { active: Mutex<Option<ActiveSpeech>> }
#[derive(Clone, Deserialize, Serialize)]
pub struct SpeechFrame { kind: String, text: String }

#[tauri::command]
pub async fn speech_recognize(
    state: State<'_, SpeechInput>, logs: State<'_, LogService>,
    run_id: String, on_event: Channel<SpeechFrame>,
) -> Result<String, String> {
    if !cfg!(target_os = "windows") { return Err("语音输入当前仅支持 Windows".into()); }
    if uuid::Uuid::parse_str(&run_id).is_err() { return Err("无效的语音输入标识".into()); }
    let started = Instant::now();
    let (cancel, mut cancelled) = oneshot::channel();
    {
        let mut active = state.active.lock().await;
        if active.is_some() { return Err("已有语音输入正在进行".into()); }
        *active = Some(ActiveSpeech { id: run_id.clone(), cancel: Some(cancel) });
    }
    let mut command = tokio::process::Command::new("powershell.exe");
    command.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", include_str!("speech_stream.ps1")])
        .kill_on_drop(true).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    { use std::os::windows::process::CommandExt; command.as_std_mut().creation_flags(0x08000000); }
    let mut stage = "bootstrap";
    let mut code = "none";
    let mut text_count = 0usize;
    let result: Result<String, String> = async {
        let mut child = command.spawn().map_err(|_| "无法启动 Windows 语音识别服务".to_string())?;
        let mut stdin = child.stdin.take().ok_or("语音停止通道不可用")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("语音输出通道不可用")?).lines();
        let mut deadline = tokio::time::Instant::now() + Duration::from_secs(70);
        let mut stopping = false;
        loop {
            tokio::select! {
                line = lines.next_line() => {
                    let Some(line) = line.map_err(|_| "语音识别进程通信失败")? else { break; };
                    if line.len() > 64 * 1024 { return Err("语音识别返回过长文本".into()); }
                    let Some(frame) = decode_frame(&line) else { continue; };
                    match frame.kind.as_str() {
                        "ready" => stage = "recognition",
                        "partial" | "final" => {
                            if frame.text.chars().count() > 10_000 { return Err("语音识别返回过长文本".into()); }
                            if frame.kind == "final" { text_count += frame.text.chars().count(); }
                        }
                        "error" => { code = speech_code(&frame.text); return Err(speech_message(code).into()); }
                        "done" => break,
                        _ => continue,
                    }
                    on_event.send(frame).map_err(|_| "语音输入窗口已关闭")?;
                }
                discard = &mut cancelled, if !stopping => {
                    if discard.unwrap_or(true) { code = "cancelled"; return Err("语音输入已停止".into()); }
                    stopping = true;
                    stdin.write_all(b"stop\n").await.map_err(|_| "无法停止语音输入")?;
                    deadline = tokio::time::Instant::now() + Duration::from_secs(5);
                }
                _ = tokio::time::sleep_until(deadline) => { code = "timeout"; return Err("语音识别已超时，请重试".into()); }
            }
        }
        let status = tokio::time::timeout(Duration::from_secs(2), child.wait()).await
            .map_err(|_| "语音识别进程退出超时")?.map_err(|_| "语音识别进程异常退出")?;
        if !status.success() { return Err("Windows 语音服务启动失败，请查看语音诊断阶段".into()); }
        if text_count == 0 { code = "no_speech"; return Err("没有识别到语音，请检查当前通信麦克风".into()); }
        Ok(String::new())
    }.await;
    let mut active = state.active.lock().await;
    if active.as_ref().is_some_and(|current| current.id == run_id) { *active = None; }
    drop(active);
    logs.record("workbench.speech.recognize.completed", if result.is_ok() { "success" } else { "failed" },
        Some(started.elapsed().as_millis() as u64), BTreeMap::from([
            ("recognizer_kind", Value::String("windows_offline_stream".into())),
            ("language", Value::String("zh-CN".into())),
            ("recognition_stage", Value::String(stage.into())),
            ("recognition_code", Value::String(code.into())),
            ("text_length_bucket", Value::String(text_length_bucket(text_count).into())),
        ]));
    result
}

#[tauri::command]
pub async fn speech_cancel(state: State<'_, SpeechInput>, run_id: String, discard: Option<bool>) -> Result<bool, String> {
    let mut active = state.active.lock().await;
    if active.as_ref().is_some_and(|current| current.id == run_id) {
        if let Some(current) = active.as_mut() { if let Some(cancel) = current.cancel.take() { let _ = cancel.send(discard.unwrap_or(true)); } }
        Ok(true)
    } else { Ok(false) }
}

fn speech_code(raw: &str) -> &'static str {
    match raw {
        "recognizer_missing" => "recognizer_missing", "recognizer_failed" => "recognizer_failed",
        "grammar_failed" => "grammar_failed", "microphone_denied" => "microphone_denied",
        "microphone_failed" => "microphone_failed", "recognition_failed" => "recognition_failed",
        _ => "bootstrap_failed",
    }
}
fn decode_frame(line: &str) -> Option<SpeechFrame> {
    let mut frame: SpeechFrame = serde_json::from_str(line).ok()?;
    if frame.kind == "partial" || frame.kind == "final" { frame.text = frame.text.trim().to_string(); }
    Some(frame)
}
fn speech_message(code: &str) -> &'static str {
    match code {
        "recognizer_missing" => "系统未安装中文语音识别器",
        "recognizer_failed" => "中文语音识别器初始化失败",
        "grammar_failed" => "中文听写语法加载失败",
        "microphone_denied" => "麦克风访问被拒绝，请检查 Windows 麦克风隐私设置",
        "microphone_failed" => "默认录音设备不可用，请检查麦克风连接及默认设备",
        "recognition_failed" => "Windows 语音识别过程中断，请重试",
        _ => "Windows 语音组件加载失败",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn diagnostics_never_echo_unknown_error() {
        assert_eq!(speech_code("private transcript"), "bootstrap_failed");
        assert_ne!(speech_message("microphone_failed"), speech_message("grammar_failed"));
    }
    #[test] fn recognition_output_is_trimmed() {
        assert_eq!(decode_frame(r#"{"kind":"final","text":"  测试语音  \r\n"}"#).unwrap().text, "测试语音");
    }
}
