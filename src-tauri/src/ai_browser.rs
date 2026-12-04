//! AI 官网独立子 WebView；各站持久 profile 与工作台 IPC 隔离。
use crate::Workbench;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use tauri::{Emitter, Manager, State};
use url::Url;

#[derive(Clone, Copy)]
struct Site {
    id: &'static str,
    home: &'static str,
    domains: &'static [&'static str],
}
const SITES: &[Site] = &[
    Site {
        id: "deepseek",
        home: "https://chat.deepseek.com/",
        domains: &["deepseek.com"],
    },
    Site {
        id: "tongyi",
        home: "https://www.qianwen.com/",
        domains: &[
            "qianwen.com",
            "aliyun.com",
            "alibaba.com",
            "taobao.com",
            "alipay.com",
        ],
    },
    Site {
        id: "doubao",
        home: "https://www.doubao.com/chat/",
        domains: &["doubao.com", "douyin.com", "bytedance.com", "feishu.cn"],
    },
    Site {
        id: "kimi",
        home: "https://www.kimi.com/",
        domains: &["kimi.com", "moonshot.cn"],
    },
    Site {
        id: "chatglm",
        home: "https://chatglm.cn/",
        domains: &["chatglm.cn", "zhipuai.cn", "bigmodel.cn"],
    },
];
fn site(id: &str) -> Result<Site, String> {
    SITES
        .iter()
        .copied()
        .find(|value| value.id == id)
        .ok_or_else(|| "未知 AI 官网".into())
}

#[derive(Default)]
pub struct AiBrowser {
    gate: tokio::sync::Mutex<HashMap<String, BrowserState>>,
}

#[derive(Default)]
struct BrowserState {
    owner: Option<String>,
    navigation: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    site: String,
    owner: String,
    visible: bool,
    bounds: Option<Bounds>,
    navigation: Option<Navigation>,
}

#[derive(Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
pub struct Navigation {
    id: String,
    action: String,
    url: Option<String>,
}

fn allowed(site: Site, url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && site
            .domains
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

#[tauri::command]
pub async fn ai_browser_sync(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    workbench: State<'_, Workbench>,
    browser: State<'_, AiBrowser>,
    request: Request,
) -> Result<Value, String> {
    if webview.label() != "main" || request.owner.is_empty() || request.owner.len() > 128 {
        return Err("无效的AI 网页请求".into());
    }
    let site = site(&request.site)?;
    let label = format!("ai-site-{}", site.id);
    let mut states = browser.gate.lock().await;
    let state = states.entry(site.id.to_string()).or_default();
    if !request.visible {
        if state.owner.as_deref() == Some(request.owner.as_str()) {
            if let Some(view) = app.get_webview(&label) {
                view.hide().map_err(|e| e.to_string())?;
            }
        }
        return Ok(json!({"visible": false}));
    }
    let bounds = request.bounds.ok_or("缺少AI 网页区域")?;
    if [bounds.x, bounds.y, bounds.width, bounds.height]
        .iter()
        .any(|value| !value.is_finite() || *value < 0.0)
        || bounds.width < 1.0
        || bounds.height < 1.0
    {
        return Err("AI 网页区域无效".into());
    }
    let navigation = request.navigation.as_ref();
    let target = navigation
        .and_then(|value| value.url.as_deref())
        .map(|value| Url::parse(value).map_err(|_| "AI 官网地址无效"))
        .transpose()?;
    if target.as_ref().is_some_and(|url| !allowed(site, url)) {
        return Err("仅支持所选官网及其登录站点的 HTTPS 地址".into());
    }
    if navigation.is_some_and(|value| {
        value.id.is_empty()
            || value.id.len() > 128
            || !["navigate", "back", "forward", "reload"].contains(&value.action.as_str())
            || (value.action == "navigate" && target.is_none())
    }) {
        return Err("AI 网页操作无效".into());
    }
    let window = app.get_window("main").ok_or("主窗口不可用")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let width = bounds.width.min(f64::from(size.width) / scale - bounds.x);
    let height = bounds.height.min(f64::from(size.height) / scale - bounds.y);
    if width < 1.0 || height < 1.0 {
        return Err("AI 网页区域超出窗口".into());
    }
    if app.get_webview(&label).is_none() {
        let events = app.clone();
        let popup_label = label.clone();
        let popups = app.clone();
        window
            .add_child(
                tauri::webview::WebviewBuilder::new(
                    &label,
                    tauri::WebviewUrl::External(site.home.parse().map_err(|_| "官网地址无效")?),
                )
                .data_directory(
                    workbench
                        .paths
                        .component("webview")
                        .join(format!("ai-sites/{}", site.id)),
                )
                .initialization_script(include_str!("viewport_bridge.js"))
                .on_navigation(move |url| {
                    let valid = allowed(site, url);
                    if valid && crate::viewport_menu::forward(&events, url, "ai-site") {
                        return false;
                    }
                    if valid {
                        let _ = events.emit_to(
                            "main",
                            "forge:ai-site-url",
                            json!({"site":site.id,"url": url.as_str(), "title": ""}),
                        );
                    }
                    valid
                })
                .on_document_title_changed(move |view, title| {
                    if let Ok(url) = view.url() {
                        if allowed(site, &url) {
                            let _ = view.app_handle().emit_to(
                                "main",
                                "forge:ai-site-url",
                                json!({"site":site.id,"url":url.as_str(),"title":title}),
                            );
                        }
                    }
                })
                .on_page_load(move |view, payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Finished
                        && allowed(site, payload.url())
                    {
                        let _ = view.app_handle().emit_to(
                            "main",
                            "forge:ai-site-url",
                            json!({"site":site.id,"url":payload.url().as_str()}),
                        );
                    }
                })
                .on_new_window(move |url, _| {
                    if allowed(site, &url) {
                        if let Some(view) = popups.get_webview(&popup_label) {
                            let _ = view.navigate(url);
                        }
                    }
                    tauri::webview::NewWindowResponse::Deny
                }),
                tauri::LogicalPosition::new(bounds.x, bounds.y),
                tauri::LogicalSize::new(width, height),
            )
            .map_err(|e| format!("AI 官网内嵌页面创建失败 {e}"))?;
        if let Some(main) = app.get_webview("main") {
            main.set_auto_resize(true).map_err(|e| e.to_string())?;
        }
        state.navigation = None;
    }
    let view = app.get_webview(&label).ok_or("AI 官网网页不可用")?;
    if let Some(navigation) = navigation {
        if state.navigation.as_deref() != Some(navigation.id.as_str()) {
            match navigation.action.as_str() {
                "navigate" => view.navigate(target.ok_or("缺少 AI 官网地址")?),
                "reload" => view.reload(),
                "back" => view.eval("history.back()"),
                "forward" => view.eval("history.forward()"),
                _ => return Err("AI 网页操作无效".into()),
            }
            .map_err(|e| e.to_string())?;
            state.navigation = Some(navigation.id.clone());
        }
    }
    view.set_bounds(tauri::Rect {
        position: tauri::LogicalPosition::new(bounds.x, bounds.y).into(),
        size: tauri::LogicalSize::new(width, height).into(),
    })
    .map_err(|e| e.to_string())?;
    // 只显示当前站点；离开页面仅隐藏，保留登录态、历史和正在编辑的网页。
    for other in SITES.iter().filter(|other| other.id != site.id) {
        if let Some(other_view) = app.get_webview(&format!("ai-site-{}", other.id)) {
            other_view.hide().map_err(|e| e.to_string())?;
        }
    }
    view.show().map_err(|e| e.to_string())?;
    crate::native_host::parent_position_changed(&view)?;
    state.owner = Some(request.owner);
    Ok(json!({"visible": true,"url":view.url().ok().map(|url|url.to_string())}))
}

/// 外部浏览器只允许用户所选官网的 HTTPS 地址，网页本身不能调用本命令。
#[tauri::command]
pub async fn ai_browser_open(
    webview: tauri::Webview,
    site_id: String,
    address: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("仅主工作台可打开官网".into());
    }
    let site = site(&site_id)?;
    let url = Url::parse(&address).map_err(|_| "官网地址无效")?;
    if !allowed(site, &url) {
        return Err("请使用所选官网地址".into());
    }
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    let mut command = tokio::process::Command::new(program);
    command
        .arg(url.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.spawn().map_err(|_| "无法打开官网")?;
    Ok(())
}
