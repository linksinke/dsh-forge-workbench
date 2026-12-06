mod account_balance;
mod ai_browser;
mod browser;
mod blender_shell;
mod creative;
mod local_mcp;
mod document_explorer;
mod knowledge_archive;
mod engine;
mod factory_presets;
mod extension_vault;
mod self_iteration;
mod engine_ui;
mod environment;
mod learning_browser;
mod logging;
mod native_host;
mod portable;
mod process_owner;
mod runtime_metrics;
mod speech;
mod storage;
mod verification;
mod viewport_menu;
mod wechat_watch;

#[tauri::command]
async fn extension_library(webview: tauri::Webview, workbench: tauri::State<'_, Workbench>, action: String, input: serde_json::Value) -> Result<serde_json::Value, String> {
    if webview.label() != "main" { return Err("仅主工作台可管理自定义扩展".into()); }
    let paths = workbench.paths.clone();
    tauri::async_runtime::spawn_blocking(move || extension_vault::dispatch(&paths, &action, input))
        .await.map_err(|_| "扩展版本库操作未完成".to_string())?
}

use account_balance::{account_balance, open_account_usage, AccountBalance};
use ai_browser::{ai_browser_open, ai_browser_sync, AiBrowser};
use document_explorer::{document_directory_entries, select_document_directory};
use engine::Engine;
use engine_ui::{engine_open_ui, engine_ui_insert_text, engine_ui_speech, engine_ui_sync, EngineUi};
use learning_browser::{learning_browser_sync, LearningBrowser};
use logging::{safe_error_type, LogPolicyUpdate, LogService, LogStatus};
use portable::PortablePaths;
use runtime_metrics::{runtime_metrics, RuntimeMetrics};
use serde_json::{json, Value};
use speech::{speech_cancel, speech_recognize, SpeechInput};
use std::collections::BTreeMap;
use std::time::Instant;
use storage::Storage;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{ipc::Channel, Emitter, Manager, State, Theme};
use wechat_watch::{wechat_watch_poll, WechatWatch};

struct Workbench {
    paths: PortablePaths,
    storage: Storage,
    engine: Engine,
    logs: LogService,
    browser_slots: tokio::sync::Semaphore,
}

#[tauri::command]
fn factory_preset_context(workbench: State<'_, Workbench>) -> Result<Value, String> {
    factory_presets::prepare(&workbench.paths)
}

#[tauri::command]
async fn bootstrap(workbench: State<'_, Workbench>) -> Result<Value, String> {
    let snapshot = workbench.storage.load()?;
    Ok(json!({
        "root": workbench.paths.root,
        "dataDir": workbench.paths.data_dir,
        "workspaceDir": snapshot.state.pointer("/programWorkspace/directory").and_then(Value::as_str).map(std::path::PathBuf::from).unwrap_or_else(|| workbench.paths.workspace_dir.clone()),
        "defaultWorkspaceDir": workbench.paths.workspace_dir,
        "sceneWorkspacesDir": workbench.paths.scenes(),
        "layoutVersion": workbench.paths.layout_version,
        "engineHome": workbench.paths.engine_home,
        "version": env!("CARGO_PKG_VERSION"),
        "state": snapshot.state,
        "revision": snapshot.revision,
        "engine": workbench.engine.status().await,
    }))
}

#[tauri::command]
fn save_state(
    workbench: State<'_, Workbench>,
    state: Value,
    expected_revision: u64,
) -> Result<Value, String> {
    Ok(json!({ "revision": workbench.storage.save(state, expected_revision)? }))
}

#[tauri::command]
fn read_document(
    workbench: State<'_, Workbench>,
    path: String,
) -> Result<storage::Document, String> {
    workbench.storage.read_document(&workbench.paths, &path)
}

#[tauri::command]
fn workspace_files(
    workbench: State<'_, Workbench>,
    directory: String,
) -> Result<storage::WorkspaceListing, String> {
    workbench
        .storage
        .workspace_files(&workbench.paths, &directory)
}

#[tauri::command]
fn write_document(
    workbench: State<'_, Workbench>,
    path: String,
    content: String,
    expected_revision: Option<String>,
) -> Result<Value, String> {
    Ok(
        json!({"revision": workbench.storage.write_document(&workbench.paths, &path, &content, expected_revision.as_deref())?}),
    )
}

#[tauri::command]
async fn verify_artifacts(
    workbench: State<'_, Workbench>,
    directory: String,
    candidates: Vec<verification::WriteCandidate>,
) -> Result<Vec<verification::ArtifactCheck>, String> {
    let paths = workbench.paths.clone();
    let roots = workbench.storage.scene_roots()?;
    tauri::async_runtime::spawn_blocking(move || {
        verification::verify(&paths, &roots, &directory, candidates)
    })
    .await
    .map_err(|error| format!("产物核验任务失败 {error}"))?
}

#[tauri::command]
async fn engine_start(workbench: State<'_, Workbench>) -> Result<Value, String> {
    let started = Instant::now();
    let result = workbench.engine.start().await;
    let mut attrs = BTreeMap::from([("startup_mode", Value::String("bundled".into()))]);
    let status = workbench.engine.status().await;
    for (key, field) in [("address_ready_ms", "addressReadyMs"), ("auth_ready_ms", "authReadyMs"), ("carrier_import_ms", "carrierImportMs")] {
        if let Some(value) = status.get(field).filter(|value| value.is_u64()) { attrs.insert(key, value.clone()); }
    }
    if let Some(stage) = status.get("startupStage") { attrs.insert("startup_stage", stage.clone()); }
    if let Err(error) = &result {
        attrs.insert("error_type", Value::String(safe_error_type(error).into()));
    }
    workbench.logs.record(
        if result.is_ok() {
            "workbench.engine.start.completed"
        } else {
            "workbench.engine.start.failed"
        },
        if result.is_ok() { "success" } else { "failed" },
        Some(started.elapsed().as_millis() as u64),
        attrs,
    );
    result
}

#[tauri::command]
async fn engine_stop(workbench: State<'_, Workbench>) -> Result<Value, String> {
    let result = workbench.engine.stop().await;
    workbench.logs.record(
        "workbench.engine.stop.completed",
        if result.is_ok() { "success" } else { "failed" },
        None,
        BTreeMap::new(),
    );
    result
}

#[tauri::command]
async fn engine_status(workbench: State<'_, Workbench>) -> Result<Value, String> {
    let status = workbench.engine.status().await;
    let mut attrs = BTreeMap::new();
    if let Some(value) = status.get("status").and_then(Value::as_str) {
        attrs.insert("connection_state", Value::String(value.into()));
    }
    if let Some(value) = status.get("startupStage").and_then(Value::as_str) {
        attrs.insert("startup_stage", Value::String(value.into()));
    }
    workbench.logs.record(
        "workbench.engine.status.sampled",
        "success",
        None,
        attrs,
    );
    Ok(status)
}

#[tauri::command]
async fn engine_rpc(
    workbench: State<'_, Workbench>,
    method: String,
    args: Value,
) -> Result<Value, String> {
    let started = Instant::now();
    let method_id = engine::safe_rpc_method_id(&method);
    let result = workbench.engine.rpc(&method, args).await;
    let mut attrs = BTreeMap::from([("method_id", Value::String(method_id.into()))]);
    if let Err(error) = &result {
        attrs.insert("error_type", Value::String(safe_error_type(error).into()));
    }
    workbench.logs.record(
        "workbench.engine.rpc.completed",
        if result.is_ok() { "success" } else { "failed" },
        Some(started.elapsed().as_millis() as u64),
        attrs,
    );
    result
}

#[tauri::command]
fn log_status(workbench: State<'_, Workbench>) -> LogStatus {
    workbench.logs.status()
}

#[tauri::command]
fn log_update_policy(
    workbench: State<'_, Workbench>,
    policy: LogPolicyUpdate,
) -> Result<LogStatus, String> {
    workbench.logs.update_policy(policy)
}

#[tauri::command]
fn log_cleanup(workbench: State<'_, Workbench>) -> Result<LogStatus, String> {
    workbench.logs.cleanup()
}

#[tauri::command]
async fn engine_subscribe(
    workbench: State<'_, Workbench>,
    method: String,
    args: Value,
    on_event: Channel<Value>,
) -> Result<String, String> {
    workbench.engine.subscribe(method, args, on_event).await
}

#[tauri::command]
async fn engine_unsubscribe(
    workbench: State<'_, Workbench>,
    subscription_id: String,
) -> Result<(), String> {
    workbench.engine.unsubscribe(&subscription_id).await
}

#[tauri::command]
async fn open_path(workbench: State<'_, Workbench>, path: String) -> Result<(), String> {
    let target = workbench.paths.resolve_open(&path)?;
    #[cfg(windows)]
    let program = "explorer.exe";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    let mut command = tokio::process::Command::new(program);
    command
        .arg(target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command.spawn().map_err(|e| format!("打开目录失败 {e}"))?;
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[tauri::command]
async fn browser_fetch(workbench: State<'_, Workbench>, url: String) -> Result<Value, String> {
    let _slot = workbench
        .browser_slots
        .acquire()
        .await
        .map_err(|_| "浏览器执行队列已关闭")?;
    browser::fetch(&workbench.paths, &url).await
}

#[tauri::command]
async fn diagnostics(workbench: State<'_, Workbench>) -> Result<Value, String> {
    let snapshot = workbench.storage.load()?;
    Ok(json!({
        "appVersion": env!("CARGO_PKG_VERSION"), "platform": std::env::consts::OS,
        "architecture": std::env::consts::ARCH, "portableRoot": workbench.paths.root,
        "database": workbench.paths.database(),
        "stateRevision": snapshot.revision,
        "engine": workbench.engine.status().await,
        "browser": {"provider":"moli","installed":browser::moli_binary(&workbench.paths).is_some(),"capabilities":["fetch-markdown"],"maxParallel":2},
        "dataDirectories": {"webview":workbench.paths.component("webview"),"temporary":workbench.paths.data_dir.join("tmp"),"engine":workbench.paths.engine_home}
    }))
}

pub fn run() {
    let launched = Instant::now();
    let runtime = RuntimeMetrics::default();
    let paths = PortablePaths::discover().expect("无法创建便携数据目录，请将程序放在可写目录");
    let storage = Storage::open_portable(&paths).expect("无法打开工作台数据库");
    let engine = Engine::new(paths.clone()).expect("无法创建引擎客户端");
    let logs = LogService::new(&paths);
    logs.record(
        "workbench.app.lifecycle.completed",
        "success",
        Some(launched.elapsed().as_millis() as u64),
        BTreeMap::from([("launch_kind", Value::String("desktop".into()))]),
    );
    let webview_directory = paths.component("webview");
    let app = tauri::Builder::default()
        .manage(Workbench {
            paths,
            storage,
            engine,
            logs: logs.clone(),
            browser_slots: tokio::sync::Semaphore::new(2),
        })
        .manage(logs)
        .manage(EngineUi::default())
        .manage(SpeechInput::default())
        .manage(LearningBrowser::default())
        .manage(AiBrowser::default())
        .manage(runtime)
        .manage(AccountBalance::default())
        .manage(WechatWatch::default())
        .invoke_handler(tauri::generate_handler![
            creative::creative_command,
            creative::creative_workspace,
            creative::creative_artifact,
            blender_shell::blender_shell_open,
            blender_shell::blender_shell_bounds,
            blender_shell::blender_shell_visible,
            blender_shell::blender_shell_state,
            blender_shell::blender_shell_close,
            local_mcp::local_mcp_control,
            bootstrap,
            factory_preset_context,
            extension_library,
            self_iteration::self_iteration,
            save_state,
            read_document,
            workspace_files,
            document_directory_entries,
            select_document_directory,
            knowledge_archive::knowledge_archive,
            write_document,
            verify_artifacts,
            engine_start,
            engine_stop,
            engine_status,
            engine_open_ui,
            engine_ui_insert_text,
            engine_ui_speech,
            engine_ui_sync,
            speech_recognize,
            speech_cancel,
            learning_browser_sync,
            ai_browser_sync,
            ai_browser_open,
            engine_rpc,
            engine_subscribe,
            engine_unsubscribe,
            open_path,
            browser_fetch,
            diagnostics,
            log_status,
            log_update_policy,
            log_cleanup,
            runtime_metrics,
            account_balance,
            open_account_usage,
            wechat_watch_poll,
        ])
        .setup(move |app| {
            // Start in parallel with WebView initialization, before React bootstrap.
            let warm_engine = app.state::<Workbench>().engine.clone();
            let warm_logs = app.state::<Workbench>().logs.clone();
            tauri::async_runtime::spawn(async move {
                let started = Instant::now();
                let result = warm_engine.start().await;
                let status = warm_engine.status().await;
                let mut attrs = BTreeMap::from([("startup_mode", Value::String("native_prewarm".into()))]);
                for (key, field) in [("address_ready_ms", "addressReadyMs"), ("auth_ready_ms", "authReadyMs"), ("carrier_import_ms", "carrierImportMs"), ("startup_stage", "startupStage")] {
                    if let Some(value) = status.get(field).filter(|value| !value.is_null()) { attrs.insert(key, value.clone()); }
                }
                if let Err(error) = &result { attrs.insert("error_type", Value::String(safe_error_type(error).into())); }
                warm_logs.record(if result.is_ok() { "workbench.engine.start.completed" } else { "workbench.engine.start.failed" },
                    if result.is_ok() { "success" } else { "failed" }, Some(started.elapsed().as_millis() as u64), attrs);
            });
            let window_icon = Image::from_bytes(include_bytes!("../icons/icon.ico")).ok();

            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("DSH Forge")
            .inner_size(1440.0, 940.0)
            .min_inner_size(1080.0, 720.0)
            .theme(Some(Theme::Dark))
            .data_directory(webview_directory.clone());

            if let Some(icon) = window_icon.clone() {
                builder = builder.icon(icon)?;
            }

            let main_window = builder.build()?;
            let layout_events = app.handle().clone();
            main_window.on_window_event(move |event| {
                if matches!(event,
                    tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
                    | tauri::WindowEvent::Focused(true)
                ) {
                    // DOM ResizeObserver cannot observe a move with unchanged CSS dimensions.
                    let _ = layout_events.emit_to("main", "forge:native-window-layout", ());
                }
            });

            let show_item = MenuItem::with_id(app, "show", "显示", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .menu(&tray_menu)
                .tooltip("DSH Forge")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => {
                        // Frontend owns unsaved state; never force exit on a timeout.
                        if let Some(window) = app.get_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                            let _ = window.emit("workbench-request-exit", ());
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                });

            if let Some(icon) = window_icon {
                tray = tray.icon(icon);
            }

            tray.build(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("工作台启动失败");
    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            // 嵌入的 Blender 是独立进程：主窗口退出前收尾，避免留下孤儿进程和编辑锁。
            blender_shell::shutdown();
            let workbench = handle.state::<Workbench>();
            tauri::async_runtime::block_on(workbench.engine.stop()).ok();
        }
    });
}
