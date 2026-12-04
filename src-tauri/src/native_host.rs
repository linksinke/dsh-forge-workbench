//! Native child surfaces retain their page while parent geometry changes.

pub fn parent_position_changed(view: &tauri::Webview) -> Result<(), String> {
    #[cfg(windows)]
    view.with_webview(|platform| unsafe {
        // Child HWNDs do not reliably receive their parent's WM_MOVE on screen changes.
        let _ = platform.controller().NotifyParentWindowPositionChanged();
    })
    .map_err(|_| "网页位置同步失败".to_string())?;
    #[cfg(not(windows))]
    let _ = view;
    Ok(())
}
