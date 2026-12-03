use crate::portable::PortablePaths;
use crate::process_owner::{configure_child, ProcessOwner};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use url::Url;

pub fn moli_binary(paths: &PortablePaths) -> Option<PathBuf> {
    let directory = paths.root.join("bundled-runtime/browser/moli");
    let filename = if cfg!(windows) { "moli.exe" } else { "moli" };
    let direct = directory.join(filename);
    if direct.is_file() {
        return Some(direct);
    }
    for entry in std::fs::read_dir(directory).ok()?.flatten() {
        let nested = entry.path().join(filename);
        if nested.is_file() {
            return Some(nested);
        }
    }
    None
}

pub async fn fetch(paths: &PortablePaths, url: &str) -> Result<Value, String> {
    let parsed = Url::parse(url).map_err(|_| "请输入有效网页 URL")?;
    if !["http", "https"].contains(&parsed.scheme())
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("浏览器读取仅支持无内嵌账号的 HTTP/HTTPS 页面".into());
    }
    let executable =
        moli_binary(paths).ok_or("Moli 尚未安装，请检查 bundled-runtime/browser/moli")?;
    let start = Instant::now();
    let mut command = tokio::process::Command::new(executable);
    command
        .args([
            "fetch",
            "--dump",
            "markdown",
            "--wait",
            "done",
            parsed.as_str(),
        ])
        .current_dir(paths.data_dir.join("browser"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_child(&mut command, paths);
    let mut child = command.spawn().map_err(|e| format!("无法启动 Moli {e}"))?;
    let owner = match ProcessOwner::attach(&child) {
        Ok(owner) => owner,
        Err(error) => {
            let _ = child.kill().await;
            return Err(error);
        }
    };
    let stdout = child.stdout.take().ok_or("无法读取 Moli 正文")?;
    let stderr = child.stderr.take().ok_or("无法读取 Moli 诊断")?;
    let read_output = async {
        let mut content = Vec::new();
        stdout
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut content)
            .await
            .map_err(|_| "Moli 正文读取失败")?;
        if content.len() > 4 * 1024 * 1024 {
            return Err("网页正文超过 4 MiB 限制".to_string());
        }
        Ok::<_, String>(content)
    };
    let read_errors = async {
        let mut output = Vec::new();
        stderr
            .take(64 * 1024 + 1)
            .read_to_end(&mut output)
            .await
            .map_err(|_| "Moli 诊断读取失败")?;
        if output.len() > 64 * 1024 {
            return Err("Moli 诊断输出超过限制".to_string());
        }
        Ok::<_, String>(())
    };
    let outcome = tokio::time::timeout(Duration::from_secs(45), async {
        let (content, _) = tokio::try_join!(read_output, read_errors)?;
        let status = child.wait().await.map_err(|_| "无法取得 Moli 退出状态")?;
        if !status.success() {
            return Err(format!(
                "Moli 读取失败，退出码 {}",
                status
                    .code()
                    .map_or_else(|| "unknown".into(), |n| n.to_string())
            ));
        }
        String::from_utf8(content).map_err(|_| "Moli 返回了非 UTF-8 正文".into())
    })
    .await;
    let result = match outcome {
        Ok(result) => result,
        Err(_) => Err("Moli 网页读取超过 45 秒".into()),
    };
    if result.is_err() {
        let _ = child.kill().await;
    }
    drop(owner);
    let elapsed_ms = start.elapsed().as_millis();
    let trace_id = uuid::Uuid::new_v4().to_string();
    // Trace metadata excludes query strings, cookies and page contents.
    let trace = json!({
        "id": trace_id, "provider": "moli", "host": parsed.host_str(),
        "elapsedMs": elapsed_ms, "status": if result.is_ok() { "pass" } else { "error" },
        "requestedUrl": format!("{}://{}{}", parsed.scheme(), parsed.host_str().unwrap_or(""), parsed.path())
    });
    std::fs::write(
        paths
            .data_dir
            .join("browser/traces")
            .join(format!("{trace_id}.json")),
        serde_json::to_vec_pretty(&trace).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "markdown": result?, "finalUrl": parsed.as_str(), "elapsedMs": elapsed_ms,
        "provider": "moli", "traceId": trace_id,
        "finalUrlVerified": false
    }))
}
