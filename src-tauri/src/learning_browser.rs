//! B 站独立子 WebView，与官方引擎认证和工作台 IPC 隔离。
use crate::Workbench;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{Emitter, Manager, State};
use url::Url;

const LABEL: &str = "learning-bilibili";

#[derive(Default)]
pub struct LearningBrowser {
    gate: tokio::sync::Mutex<BrowserState>,
}

#[derive(Default)]
struct BrowserState {
    owner: Option<String>,
    navigation: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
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

fn allowed(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && (host == "bilibili.com" || host.ends_with(".bilibili.com") || host == "b23.tv")
}

#[tauri::command]
pub async fn learning_browser_sync(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    workbench: State<'_, Workbench>,
    browser: State<'_, LearningBrowser>,
    request: Request,
) -> Result<Value, String> {
    if webview.label() != "main" || request.owner.is_empty() || request.owner.len() > 128 {
        return Err("无效的学习网页请求".into());
    }
    let mut state = browser.gate.lock().await;
    if !request.visible {
        if state.owner.as_deref() == Some(request.owner.as_str()) {
            if let Some(view) = app.get_webview(LABEL) {
                view.hide().map_err(|e| e.to_string())?;
            }
        }
        return Ok(json!({"visible": false}));
    }
    let bounds = request.bounds.ok_or("缺少学习网页区域")?;
    if [bounds.x, bounds.y, bounds.width, bounds.height]
        .iter()
        .any(|value| !value.is_finite() || *value < 0.0)
        || bounds.width < 1.0
        || bounds.height < 1.0
    {
        return Err("学习网页区域无效".into());
    }
    let navigation = request.navigation.as_ref();
    let target = navigation
        .and_then(|value| value.url.as_deref())
        .map(|value| Url::parse(value).map_err(|_| "B 站地址无效"))
        .transpose()?;
    if target.as_ref().is_some_and(|url| !allowed(url)) {
        return Err("学习网页仅支持 B 站官网 HTTPS 地址".into());
    }
    if navigation.is_some_and(|value| {
        value.id.is_empty()
            || value.id.len() > 128
            || !["navigate", "back", "forward", "reload"].contains(&value.action.as_str())
            || (value.action == "navigate" && target.is_none())
    }) {
        return Err("学习网页操作无效".into());
    }
    let window = app.get_window("main").ok_or("主窗口不可用")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let width = bounds.width.min(f64::from(size.width) / scale - bounds.x);
    let height = bounds.height.min(f64::from(size.height) / scale - bounds.y);
    if width < 1.0 || height < 1.0 {
        return Err("学习网页区域超出窗口".into());
    }
    if app.get_webview(LABEL).is_none() {
        let events = app.clone();
        let popups = app.clone();
        window
            .add_child(
                tauri::webview::WebviewBuilder::new(
                    LABEL,
                    tauri::WebviewUrl::External(
                        "https://www.bilibili.com/"
                            .parse()
                            .map_err(|_| "B 站地址无效")?,
                    ),
                )
                .data_directory(workbench.paths.component("webview").join("bilibili"))
                .initialization_script(include_str!("viewport_bridge.js"))
                .on_navigation(move |url| {
                    let valid = allowed(url);
                    if valid && crate::viewport_menu::forward(&events, url, "bilibili") {
                        return false;
                    }
                    if valid {
                        let _ = events.emit_to(
                            "main",
                            "forge:learning-url",
                            json!({"url": url.as_str(), "title": ""}),
                        );
                    }
                    valid
                })
                .on_document_title_changed(|view, title| {
                    if let Ok(url) = view.url() {
                        if allowed(&url) {
                            let _ = view.app_handle().emit_to(
                                "main",
                                "forge:learning-url",
                                json!({"url":url.as_str(),"title":title}),
                            );
                        }
                    }
                })
                .on_page_load(|view, payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Finished
                        && allowed(payload.url())
                    {
                        let _ = view.app_handle().emit_to(
                            "main",
                            "forge:learning-url",
                            json!({"url":payload.url().as_str()}),
                        );
                    }
                })
                .on_new_window(move |url, _| {
                    if allowed(&url) {
                        if let Some(view) = popups.get_webview(LABEL) {
                            let _ = view.navigate(url);
                        }
                    }
                    tauri::webview::NewWindowResponse::Deny
                }),
                tauri::LogicalPosition::new(bounds.x, bounds.y),
                tauri::LogicalSize::new(width, height),
            )
            .map_err(|e| format!("B 站内嵌页面创建失败 {e}"))?;
        if let Some(main) = app.get_webview("main") {
            main.set_auto_resize(true).map_err(|e| e.to_string())?;
        }
        state.navigation = None;
    }
    let view = app.get_webview(LABEL).ok_or("B 站网页不可用")?;
    if let Some(navigation) = navigation {
        if state.navigation.as_deref() != Some(navigation.id.as_str()) {
            match navigation.action.as_str() {
                "navigate" => view.navigate(target.ok_or("缺少 B 站地址")?),
                "reload" => view.reload(),
                "back" => view.eval("history.back()"),
                "forward" => view.eval("history.forward()"),
                _ => return Err("学习网页操作无效".into()),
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
    view.show().map_err(|e| e.to_string())?;
    crate::native_host::parent_position_changed(&view)?;
    state.owner = Some(request.owner);
    Ok(json!({"visible": true}))
}
