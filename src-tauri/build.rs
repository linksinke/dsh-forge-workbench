fn main() {
    let commands = &[
        "bootstrap",
        "save_state",
        "read_document",
        "write_document",
        "workspace_files",
        "document_directory_entries",
        "select_document_directory",
        "verify_artifacts",
        "engine_start",
        "engine_stop",
        "engine_status",
        "engine_open_ui",
        "engine_ui_insert_text",
        "engine_ui_sync",
        "speech_recognize",
        "speech_cancel",
        "learning_browser_sync",
        "ai_browser_sync",
        "ai_browser_open",
        "engine_rpc",
        "engine_subscribe",
        "engine_unsubscribe",
        "open_path",
        "browser_fetch",
        "diagnostics",
        "runtime_metrics",
        "account_balance",
        "open_account_usage",
        "wechat_watch_poll",
    ];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("Tauri build configuration failed");
}
