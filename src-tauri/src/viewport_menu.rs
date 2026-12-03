//! 调用方先验证页面来源；本桥只接受菜单/刷新意图和有限坐标。
use serde_json::json;
use tauri::Emitter;
use url::Url;

pub fn forward(app: &tauri::AppHandle, url: &Url, target: &str) -> bool {
    if url.path() != "/_forge/viewport" {
        return false;
    }
    let pairs = url.query_pairs().collect::<Vec<_>>();
    let value = |key: &str| pairs.iter().find(|(name, _)| name == key).map(|(_, value)| value.as_ref());
    let action = value("action").unwrap_or_default();
    let coordinate = |key| value(key).and_then(|value| value.parse::<f64>().ok());
    if ["menu", "refresh"].contains(&action) {
        if let (Some(x), Some(y)) = (coordinate("x"), coordinate("y")) {
            if x.is_finite() && y.is_finite() && (0.0..=100_000.0).contains(&x) && (0.0..=100_000.0).contains(&y) {
                let _ = app.emit_to("main", "forge:viewport-action", json!({"target":target,"action":action,"x":x,"y":y}));
            }
        }
    }
    // 包括畸形桥接请求在内一律取消，避免导航离开当前页面。
    true
}
