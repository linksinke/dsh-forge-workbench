//! 官方页面作为主窗口的子 WebView。官方运行时和认证实现保持原样。
use crate::Workbench;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager, State};

const LABEL: &str = "engine-inline";
const SESSION_EVENT: &str = "forge:engine-ui-session";

#[derive(Default)]
pub struct EngineUi {
    gate: tokio::sync::Mutex<UiState>,
    selection: Arc<Mutex<Option<String>>>,
    target: Arc<Mutex<Option<String>>>,
    compact: Arc<AtomicBool>,
    hide_header: Arc<AtomicBool>,
}

#[derive(Default)]
struct UiState {
    visible: bool,
    owner: Option<String>,
    generation: Option<u64>,
}

#[tauri::command]
pub async fn engine_ui_speech(app: tauri::AppHandle, webview: tauri::Webview, ui: State<'_, EngineUi>, owner: String, frame: Value) -> Result<(), String> {
    if webview.label() != "main" { return Err("无效的语音输入请求".into()); }
    let state = ui.gate.lock().await;
    if !state.visible || state.owner.as_deref() != Some(owner.as_str()) { return Err("语音输入宿主已切换".into()); }
    let kind = frame["kind"].as_str().ok_or("无效的语音事件")?;
    if !["begin", "ready", "partial", "final", "done", "error"].contains(&kind)
        || frame["runId"].as_str().is_none_or(|id| uuid::Uuid::parse_str(id).is_err())
        || frame["sequence"].as_u64().is_none()
        || frame["text"].as_str().is_none_or(|text| text.chars().count() > 10_000) { return Err("无效的语音事件".into()); }
    app.get_webview(LABEL).ok_or("官方输入框尚未加载")?
        .eval(format!("window.__forgeSpeech?.({});", frame)).map_err(|_| "无法更新语音输入".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiRequest {
    owner: String,
    visible: bool,
    bounds: Option<Bounds>,
    session_id: Option<String>,
    #[serde(default)]
    reload: bool,
    #[serde(default)]
    compact: bool,
    #[serde(default)]
    hide_header: bool,
}

#[derive(Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn valid_session(id: &str) -> bool {
    !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
}

/// 此旧入口只通知主界面切换页，不再创建窗口。
#[tauri::command]
pub fn engine_open_ui(app: tauri::AppHandle) -> Result<(), String> {
    app.emit_to("main", "forge:open-engine-ui", ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn engine_ui_insert_text(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    text: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("无效的语音输入请求".into());
    }
    if text.trim().is_empty() || text.chars().count() > 10_000 {
        return Err("语音识别文本为空或过长".into());
    }
    let view = app.get_webview(LABEL).ok_or("官方输入框尚未加载")?;
    let script = include_str!("engine_ui_insert_text.js")
        .replace("__FORGE_INSERT_TEXT__", &json!(text).to_string());
    view.eval(script).map_err(|_| "无法写入官方输入框".into())
}

#[tauri::command]
pub async fn engine_ui_sync(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    workbench: State<'_, Workbench>,
    ui: State<'_, EngineUi>,
    request: UiRequest,
) -> Result<Value, String> {
    if webview.label() != "main" || request.owner.is_empty() || request.owner.len() > 128 {
        return Err("无效的内嵌页面请求".into());
    }
    let mut state = ui.gate.lock().await;
    if !request.visible {
        // 卸载旧宿主的异步请求不能盖住新宿主。
        if state.owner.as_deref() == Some(request.owner.as_str()) {
            state.visible = false;
            if let Some(view) = app.get_webview(LABEL) {
                let _ = view.eval("window.__forgeSpeechReset?.();");
                view.hide().map_err(|e| e.to_string())?;
            }
        }
        return Ok(json!({"visible":false}));
    }
    let bounds = request.bounds.ok_or("缺少内嵌区域尺寸")?;
    if [bounds.x, bounds.y, bounds.width, bounds.height]
        .iter()
        .any(|v| !v.is_finite())
        || bounds.x < 0.0
        || bounds.y < 0.0
        || bounds.width < 1.0
        || bounds.height < 1.0
    {
        return Err("无效的内嵌区域尺寸".into());
    }
    let window = app.get_window("main").ok_or("主窗口不可用")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let width = bounds.width.min(f64::from(size.width) / scale - bounds.x);
    let height = bounds.height.min(f64::from(size.height) / scale - bounds.y);
    if width < 1.0 || height < 1.0 {
        return Err("内嵌区域超出主窗口".into());
    }
    let requested = request.session_id.filter(|id| !id.is_empty());
    if requested.as_deref().is_some_and(|id| !valid_session(id)) {
        return Err("无效的官方会话标识".into());
    }
    let status = workbench.engine.status().await;
    if status["connected"] != true {
        state.visible = false;
        if let Some(view) = app.get_webview(LABEL) {
            let _ = view.hide();
        }
        return Err("官方引擎尚未连接".into());
    }
    let generation = status["generation"].as_u64().ok_or("引擎代次不可用")?;
    ui.compact.store(request.compact, Ordering::Relaxed);
    ui.hide_header.store(request.hide_header, Ordering::Relaxed);
    let needs_auth = state.generation != Some(generation) || app.get_webview(LABEL).is_none();
    if needs_auth {
        *ui.target.lock().map_err(|_| "会话选择状态不可用")? = requested.clone();
        let (origin, cookie) = workbench.engine.console_cookie().await?;
        // 重启后的端口和认证可能改变，旧页面不可继续作为新引擎页面使用。
        if let Some(view) = app.get_webview(LABEL) {
            view.close().map_err(|e| e.to_string())?;
        }
        let allowed = origin.origin();
        let loaded_origin = allowed.clone();
        let target = ui.target.clone();
        let event_app = app.clone();
        let selection = ui.selection.clone();
        let compact = ui.compact.clone();
        let hide_header = ui.hide_header.clone();
        *selection.lock().map_err(|_| "会话联动状态不可用")? = requested.clone();
        let script = include_str!("engine_ui_bridge.js")
            .replace("__FORGE_INITIAL_SELECTION__", &json!(requested).to_string())
            .replace(
                "__FORGE_BOOT_MARKER__",
                &json!(uuid::Uuid::new_v4().to_string()).to_string(),
            );
        let view = window
            .add_child(
                tauri::webview::WebviewBuilder::new(
                    LABEL,
                    tauri::WebviewUrl::External(
                        "about:blank".parse().map_err(|_| "内嵌初始化失败")?,
                    ),
                )
                .data_directory(workbench.paths.component("webview").join("engine-console"))
                .initialization_script(script)
                .initialization_script(format!("window.__forgeEngineLayoutCompact = {};", request.compact))
                .initialization_script(format!("window.__forgeEngineHideHeader = {};", request.hide_header))
                .initialization_script(include_str!("engine_ui_speech.js"))
                .initialization_script(include_str!("viewport_bridge.js"))
                .on_page_load(move |view, payload| {
                    // 初次加载中收到的目标不能在 about:blank 上执行后丢失。
                    if payload.event() == tauri::webview::PageLoadEvent::Finished
                        && payload.url().origin() == loaded_origin
                    {
                        let _ = view.eval(format!("window.__forgeEngineLayout?.({}, {});", compact.load(Ordering::Relaxed), hide_header.load(Ordering::Relaxed)));
                        let desired = target.lock().ok().and_then(|mut value| value.take());
                        if desired.is_some() {
                            let script = include_str!("engine_ui_select.js")
                                .replace("__FORGE_TARGET_SELECTION__", &json!(desired).to_string());
                            let _ = view.eval(script);
                        }
                    }
                })
                .on_navigation(move |url| {
                    if url.origin() == allowed && url.path() == "/_forge/speech" {
                        if let Some((_, action)) = url.query_pairs().find(|(key, _)| key == "action") {
                            if matches!(action.as_ref(), "start" | "stop" | "cancel") {
                                if let Some((_, id)) = url.query_pairs().find(|(key, _)| key == "runId") {
                                    if uuid::Uuid::parse_str(&id).is_ok() {
                                        let _ = event_app.emit_to("main", "forge:engine-ui-speech", json!({"action":action,"runId":id}));
                                    }
                                }
                            }
                        }
                        return false;
                    }
                    if url.origin() == allowed && crate::viewport_menu::forward(&event_app, url, "engine") {
                        return false;
                    }
                    if url.origin() == allowed && url.path() == "/_forge/search" {
                        let _ = event_app.emit_to("main", "forge:engine-ui-search", ());
                        return false;
                    }
                    // 单向的会话选择通知，不暴露工作台 IPC 或登录凭据。
                    if url.origin() == allowed && url.path() == "/_forge/selection" {
                        if let Some((_, id)) = url.query_pairs().find(|(key, _)| key == "id") {
                            if valid_session(&id) {
                                if let Ok(mut current) = selection.lock() {
                                    *current = Some(id.to_string());
                                }
                                let _ = event_app.emit_to("main", SESSION_EVENT, id.to_string());
                            }
                        }
                        return false;
                    }
                    url.as_str() == "about:blank" || url.origin() == allowed
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny),
                tauri::LogicalPosition::new(bounds.x, bounds.y),
                tauri::LogicalSize::new(width, height),
            )
            .map_err(|e| format!("官方内嵌页面创建失败 {e}"))?;
        if let Some(main) = app.get_webview("main") {
            main.set_auto_resize(true).map_err(|e| e.to_string())?;
        }
        // 原生注入 HttpOnly Cookie，不向 React 返回 token，不修改 SameSite。
        for previous in view
            .cookies_for_url(origin.clone())
            .map_err(|_| "官方页面 Cookie 检查失败")?
        {
            if previous.name().starts_with("dsh-auth-") && previous.name() != cookie.name() {
                view.delete_cookie(previous)
                    .map_err(|_| "官方页面旧登录清理失败")?;
            }
        }
        view.set_cookie(cookie)
            .map_err(|_| "官方页面认证注入失败")?;
        view.navigate(origin.clone())
            .map_err(|_| "官方页面加载失败")?;
        state.generation = Some(generation);
    }
    let view = app.get_webview(LABEL).ok_or("官方内嵌页面不可用")?;
    view.eval(format!("window.__forgeEngineLayoutCompact = {}; window.__forgeEngineHideHeader = {}; window.__forgeEngineLayout?.({}, {});", request.compact, request.hide_header, request.compact, request.hide_header))
        .map_err(|_| "官方对话布局更新失败")?;
    let current = ui
        .selection
        .lock()
        .map_err(|_| "会话联动状态不可用")?
        .clone();
    if !needs_auth && requested.is_some() && requested != current {
        *ui.target.lock().map_err(|_| "会话选择状态不可用")? = requested.clone();
        // 官方当前没有公开的外部导航协议。固定版本的恢复键隔离在此 Adapter。
        // 仅在明确换会话时刷新；缩放、收起、重新展开不刷新。
        let script = include_str!("engine_ui_select.js")
            .replace("__FORGE_TARGET_SELECTION__", &json!(requested).to_string());
        view.eval(script).map_err(|_| "官方会话切换失败")?;
        *ui.selection.lock().map_err(|_| "会话联动状态不可用")? = requested;
    }
    if request.reload && !needs_auth && state.owner.as_deref() == Some(request.owner.as_str()) {
        view.reload().map_err(|_| "官方对话页面刷新失败")?;
    }
    view.set_bounds(tauri::Rect {
        position: tauri::LogicalPosition::new(bounds.x, bounds.y).into(),
        size: tauri::LogicalSize::new(width, height).into(),
    })
    .map_err(|e| e.to_string())?;
    view.show().map_err(|e| e.to_string())?;
    crate::native_host::parent_position_changed(&view)?;
    if state.owner.as_deref() != Some(request.owner.as_str()) {
        let _ = view.eval("window.__forgeSpeechReset?.();");
    }
    state.owner = Some(request.owner);
    state.visible = true;
    Ok(json!({"visible":true,"generation":generation}))
}
