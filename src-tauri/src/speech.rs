use crate::logging::{safe_error_type, text_length_bucket, LogService};
use serde_json::Value;
use std::collections::BTreeMap;
use std::process::Stdio;
use std::time::Instant;
use tauri::State;
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

const RECOGNIZE_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Speech
$engine = $null
try {
  $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq 'zh-CN' } |
    Select-Object -First 1
  if ($null -eq $recognizer) { exit 3 }
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($recognizer)
  $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(8)
  $engine.BabbleTimeout = [TimeSpan]::FromSeconds(5)
  $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(700)
  $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(1000)
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $engine.SetInputToDefaultAudioDevice()
  $result = $engine.Recognize([TimeSpan]::FromSeconds(20))
  if ($null -eq $result -or [String]::IsNullOrWhiteSpace($result.Text)) { exit 2 }
  [Console]::Out.Write($result.Text)
} catch {
  exit 4
} finally {
  if ($null -ne $engine) { $engine.Dispose() }
}
"#;

struct ActiveSpeech {
    id: Uuid,
    cancel: oneshot::Sender<()>,
}

#[derive(Default)]
pub struct SpeechInput {
    active: Mutex<Option<ActiveSpeech>>,
}

#[tauri::command]
pub async fn speech_recognize(
    state: State<'_, SpeechInput>,
    logs: State<'_, LogService>,
) -> Result<String, String> {
    #[cfg(not(target_os = "windows"))]
    return Err("语音输入当前仅支持 Windows".into());

    let started = Instant::now();
    let id = Uuid::new_v4();
    let (cancel, mut cancelled) = oneshot::channel();
    {
        let mut active = state.active.lock().await;
        if active.is_some() {
            return Err("已有语音输入正在进行".into());
        }
        *active = Some(ActiveSpeech { id, cancel });
    }

    let mut command = tokio::process::Command::new("powershell.exe");
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            RECOGNIZE_SCRIPT,
        ])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.as_std_mut().creation_flags(0x08000000);
    }

    let result = match command.spawn() {
        Ok(child) => {
            let output = child.wait_with_output();
            tokio::pin!(output);
            tokio::select! {
                value = &mut output => decode_result(value),
                _ = &mut cancelled => Err("语音输入已停止".into()),
                _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => {
                    Err("语音识别已超时，请重试".into())
                }
            }
        }
        Err(_) => Err("无法启动 Windows 语音识别服务".into()),
    };

    let mut active = state.active.lock().await;
    if active.as_ref().is_some_and(|current| current.id == id) {
        *active = None;
    }
    let duration = started.elapsed().as_millis() as u64;
    let attrs = match &result {
        Ok(text) => BTreeMap::from([
            ("recognizer_kind", Value::String("windows_offline".into())),
            ("language", Value::String("zh-CN".into())),
            (
                "text_length_bucket",
                Value::String(text_length_bucket(text.chars().count()).into()),
            ),
        ]),
        Err(error) => BTreeMap::from([
            ("recognizer_kind", Value::String("windows_offline".into())),
            ("language", Value::String("zh-CN".into())),
            ("error_type", Value::String(safe_error_type(error).into())),
        ]),
    };
    logs.record(
        "workbench.speech.recognize.completed",
        if result.is_ok() { "success" } else { "failed" },
        Some(duration),
        attrs,
    );
    result
}

#[tauri::command]
pub async fn speech_cancel(state: State<'_, SpeechInput>) -> Result<bool, String> {
    let active = state.active.lock().await.take();
    if let Some(active) = active {
        let _ = active.cancel.send(());
        Ok(true)
    } else {
        Ok(false)
    }
}

fn decode_result(result: std::io::Result<std::process::Output>) -> Result<String, String> {
    let output = result.map_err(|_| "Windows 语音识别进程异常退出".to_string())?;
    match output.status.code() {
        Some(0) => {
            let text = String::from_utf8(output.stdout)
                .map_err(|_| "语音识别返回了无效文本".to_string())?;
            let text = text.trim().to_string();
            if text.is_empty() {
                Err("没有识别到语音，请重试".into())
            } else {
                Ok(text)
            }
        }
        Some(2) => Err("没有识别到语音，请重试".into()),
        Some(3) => Err("系统未安装中文语音识别器".into()),
        _ => Err("无法使用麦克风，请检查 Windows 麦克风隐私设置".into()),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn recognition_output_is_trimmed() {
        use std::os::windows::process::ExitStatusExt;
        let output = std::process::Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: "  测试语音  \r\n".as_bytes().to_vec(),
            stderr: Vec::new(),
        };
        assert_eq!(decode_result(Ok(output)).unwrap(), "测试语音");
    }
}
