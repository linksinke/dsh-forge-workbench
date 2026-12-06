use std::ffi::OsString;
use std::path::Path;
use std::sync::OnceLock;

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentSettings {
    pub root_override_variable: String,
    pub temporary_variables: Vec<String>,
    pub temporary_path_key: String,
    pub webview_runtime_variable: String,
    pub webview_path_key: String,
}

pub fn settings() -> &'static EnvironmentSettings {
    static SETTINGS: OnceLock<EnvironmentSettings> = OnceLock::new();
    SETTINGS.get_or_init(|| {
        serde_json::from_str(include_str!("../environment.json"))
            .expect("embedded Tauri environment configuration")
    })
}

pub fn root_override() -> Option<OsString> {
    std::env::var_os(&settings().root_override_variable)
}

pub fn configure_host(temporary: &Path, webview_runtime: &Path) {
    let settings = settings();
    for variable in &settings.temporary_variables {
        std::env::set_var(variable, temporary);
    }
    if webview_runtime.join("msedgewebview2.exe").is_file() {
        std::env::set_var(&settings.webview_runtime_variable, webview_runtime);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn environment_names_are_centralized_and_non_empty() {
        let settings = settings();
        assert_eq!(settings.root_override_variable, "DSH_FORGE_ROOT");
        assert!(settings
            .temporary_variables
            .iter()
            .all(|name| !name.is_empty()));
        assert_eq!(settings.temporary_path_key, "tmp");
        assert_eq!(
            settings.webview_runtime_variable,
            "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"
        );
        assert_eq!(settings.webview_path_key, "webview2");
    }
}
