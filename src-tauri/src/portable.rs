use serde::Serialize;
use std::path::{Component, Path, PathBuf};

use crate::environment;

const PORTABLE_HOME_DIRECTORIES: &[&str] = &[
    "Desktop",
    "Documents",
    "Downloads",
    "Pictures",
    "Music",
    "Videos",
];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortablePaths {
    pub root: PathBuf,
    pub data_dir: PathBuf,
    pub workspace_dir: PathBuf,
    pub engine_home: PathBuf,
    pub layout_version: u64,
}

impl PortablePaths {
    pub fn discover() -> Result<Self, String> {
        let root = match environment::root_override() {
            Some(path) => PathBuf::from(path),
            None => std::env::current_exe()
                .map_err(|e| e.to_string())?
                .parent()
                .ok_or("无法解析程序所在目录")?
                .to_path_buf(),
        };
        if !root.is_absolute() {
            return Err(format!("{} 必须是绝对路径", environment::settings().root_override_variable));
        }
        let paths = Self::create(root)?;
        // Configure the host before SQLite or WebView can create temporary files.
        let environment = environment::settings();
        environment::configure_host(
            &paths.component(&environment.temporary_path_key),
            &paths.component(&environment.webview_path_key),
        );
        Ok(paths)
    }

    pub fn create(root: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
        let marker = root.join("layout.json");
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).map_err(|_| "目录合同无效")?;
        let layout_version = if marker.exists() {
            let text = std::fs::read_to_string(&marker).map_err(|e| e.to_string())?;
            let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "目录标识损坏")?;
            if value["layoutVersion"] != 2 || value["roots"] != contract["roots"] {
                return Err("目录标识版本或根映射不受支持".into());
            }
            for key in ["state", "workspace", "scenes"] {
                let old = contract["paths"][key][0].as_str().ok_or("目录合同无效")?;
                if root.join(old).exists() { return Err("发现旧版数据与新版目录标识并存，请先核验迁移，不自动创建空历史".into()); }
            }
            2
        } else {
            let app_root = contract_root("app");
            if root.join(app_root).exists() { return Err("新版目录缺少layout.json，拒绝按旧版启动".into()); }
            1
        };
        let mut paths = Self { data_dir: root.join(contract_root("data")), workspace_dir: PathBuf::new(), engine_home: PathBuf::new(), root, layout_version };
        paths.workspace_dir = paths.component("workspace");
        paths.engine_home = paths.component("engine-home");
        if layout_version == 2 {
            // Existing nested v2 instances stay readable until an offline migration.
            for (key, old) in contract["previousStatePaths"].as_object().ok_or("状态路径合同无效")? {
                let old = paths.root.join(old.as_str().ok_or("旧状态路径无效")?);
                let flat = paths.root.join(contract["paths"][key][1].as_str().ok_or("状态路径无效")?);
                let occupied = if key == "state" {
                    ["workbench.sqlite", "workbench.sqlite-wal", "workbench.sqlite-shm"].iter().any(|name| flat.join(name).exists())
                } else { flat.exists() };
                if old.exists() && occupied { return Err("新旧状态目录同时存在，请核对后再启动，禁止静默选择历史".into()); }
            }
        }
        // Verify existing path components before creating or opening any mutable state.
        for key in ["state", "config", "engine-home", "webview", "home", "workspace", "scenes", "creative-state", "creative-config", "local-policy", "message-policy", "node-cache", "npm-cache"] {
            let target = paths.component(key);
            paths.create_managed(&target)?;
        }
        for key in [
            "logs",
            "logs-runtime",
            "logs-audit",
            "logs-safety",
            "logs-archive",
            "backups",
            "tmp",
        ] {
            paths.create_managed(&paths.component(key))?;
        }
        for directory in PORTABLE_HOME_DIRECTORIES.iter().copied().chain(["AppData/Local", "AppData/Roaming", ".cache", ".config", ".local/share"]) {
            paths.create_managed(&paths.component("home").join(directory))?;
        }
        if layout_version == 2 {
            for key in ["extensions-installed", "extensions-sources", "memory", "cache-downloads", "cache-indexes", "cache-previews", "projects"] {
                paths.create_managed(&paths.component(key))?;
            }
        }
        Ok(paths)
    }

    pub fn prepare_browser_storage(&self) -> Result<(), String> {
        for key in ["browser-home", "browser-traces"] {
            self.create_managed(&self.component(key))?;
        }
        Ok(())
    }

    fn create_managed(&self, target: &Path) -> Result<(), String> {
        let mut current = target;
        while current != self.root {
            if let Ok(metadata) = std::fs::symlink_metadata(current) {
                #[cfg(windows)]
                let link = { use std::os::windows::fs::MetadataExt; metadata.file_attributes() & 0x400 != 0 };
                #[cfg(not(windows))]
                let link = metadata.file_type().is_symlink();
                if link { return Err("程序管理目录不能通过链接跳转".into()); }
            }
            current = current.parent().ok_or("目录根无效")?;
        }
        std::fs::create_dir_all(target).map_err(|e| e.to_string())
    }

    pub fn component(&self, key: &str) -> PathBuf {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).expect("embedded layout contract");
        if self.layout_version == 2 {
            if let Some(previous) = contract["previousStatePaths"][key].as_str() {
                let previous = self.root.join(previous);
                if previous.exists() { return previous; }
            }
        }
        self.root.join(contract["paths"][key][(self.layout_version - 1) as usize].as_str().expect("known layout key"))
    }

    pub fn database(&self) -> PathBuf { self.component("state").join("workbench.sqlite") }

    pub fn scenes(&self) -> PathBuf { self.component("scenes") }

    pub fn node(&self) -> PathBuf {
        self.component("node").join(if cfg!(windows) { "node.exe" } else { "bin/node" })
    }

    pub fn engine_entry(&self) -> PathBuf {
        self.component("engine").join("node_modules/@deepseek-ai/dsh/lib/bin.js")
    }

    pub fn mcp_runtime(&self) -> PathBuf {
        self.component("sdk").join(if self.layout_version == 2 { "runtime.mjs" } else { "package.json" })
    }

    pub fn resolve_document(
        &self,
        value: &str,
        create_parent: bool,
        scene_roots: &[PathBuf],
    ) -> Result<PathBuf, String> {
        if value.is_empty() || value.len() > 4096 {
            return Err("文档路径为空或过长".into());
        }
        let requested = Path::new(value);
        if requested
            .components()
            .any(|part| matches!(part, Component::ParentDir))
        {
            return Err("文档路径不能包含上级目录跳转".into());
        }
        let candidate = if requested.is_absolute() {
            requested.to_path_buf()
        } else {
            self.workspace_dir.join(requested)
        };
        let mut roots = vec![self.workspace_dir.clone(), self.scenes()];
        roots.extend_from_slice(scene_roots);
        let parent = candidate.parent().ok_or("文档必须有父目录")?;
        let mut ancestor = parent;
        while !ancestor.exists() {
            ancestor = ancestor.parent().ok_or("文档父目录无效")?;
        }
        let actual_ancestor = dunce::canonicalize(ancestor).map_err(|e| e.to_string())?;
        if !roots.iter().any(|root| actual_ancestor.starts_with(root)) {
            return Err("文档仅允许位于程序工作区或已绑定的场景目录".into());
        }
        if create_parent {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let actual_parent = dunce::canonicalize(parent).map_err(|e| e.to_string())?;
        if !roots.iter().any(|root| actual_parent.starts_with(root)) {
            return Err("文档目录超出工作区".into());
        }
        if candidate.exists() {
            let actual = dunce::canonicalize(&candidate).map_err(|e| e.to_string())?;
            if !roots.iter().any(|root| actual.starts_with(root)) || !actual.is_file() {
                return Err("文档目标无效或超出工作区".into());
            }
            return Ok(actual);
        }
        Ok(actual_parent.join(candidate.file_name().ok_or("缺少文档名称")?))
    }

    pub fn resolve_open(&self, value: &str) -> Result<PathBuf, String> {
        let path = Path::new(value);
        let candidate = if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.root.join(path)
        };
        let actual = dunce::canonicalize(candidate).map_err(|e| e.to_string())?;
        if !actual.is_dir() {
            return Err("请选择目录，文档请在工作台编辑器中打开".into());
        }
        Ok(actual)
    }
}

fn contract_root(key: &str) -> String {
    let contract: serde_json::Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).expect("embedded layout contract");
    contract["roots"][key].as_str().expect("known layout root").to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_v2_state_stays_readable_and_conflicts_are_rejected() {
        let root = std::env::temp_dir().join(format!("forge-state-compat-{}", uuid::Uuid::new_v4()));
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).unwrap();
        let old = root.join(contract["previousStatePaths"]["state"].as_str().unwrap());
        let creative = root.join(contract["previousStatePaths"]["creative-state"].as_str().unwrap());
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&creative).unwrap();
        std::fs::write(root.join("layout.json"), serde_json::json!({"layoutVersion": 2, "roots": contract["roots"]}).to_string()).unwrap();
        std::fs::write(old.join("workbench.sqlite"), "synthetic preserved").unwrap();
        let paths = PortablePaths::create(root.clone()).unwrap();
        assert_eq!(paths.database(), old.join("workbench.sqlite"));
        assert_eq!(paths.component("creative-state"), creative);
        assert!(!root.join("data/state/creative").exists());
        assert_eq!(std::fs::read_to_string(paths.database()).unwrap(), "synthetic preserved");
        std::fs::write(root.join("data/state/workbench.sqlite-wal"), "synthetic WAL").unwrap();
        assert!(PortablePaths::create(root.clone()).is_err());
        std::fs::remove_file(root.join("data/state/workbench.sqlite-wal")).unwrap();
        std::fs::create_dir_all(root.join("data/state/creative")).unwrap();
        assert!(PortablePaths::create(root.clone()).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn layout_v2_has_separate_state_config_and_workspaces() {
        let root = std::env::temp_dir().join(format!("forge-layout-v2-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).unwrap();
        std::fs::write(root.join("layout.json"), serde_json::json!({"layoutVersion": 2, "roots": contract["roots"]}).to_string()).unwrap();
        let paths = PortablePaths::create(root.clone()).unwrap();
        assert_eq!(paths.layout_version, 2);
        assert_eq!(paths.database(), paths.root.join("data/state/workbench.sqlite"));
        assert_eq!(paths.component("config"), paths.root.join("data/config/app"));
        assert_eq!(paths.workspace_dir, paths.root.join("work/default"));
        assert!(paths.engine_home.ends_with("data/engine"));
        assert!(!root.join("data/app").exists());
        // Optional resource storage is created by its owner only when needed.
        assert!(!paths.component("assets").exists());
        assert!(!paths.component("browser-home").exists());
        assert!(!paths.component("browser-traces").exists());
        // The main WebView is required on launch; optional Moli storage is lazy.
        assert!(paths.component("webview").is_dir());
        paths.prepare_browser_storage().unwrap();
        assert!(paths.component("browser-home").is_dir());
        assert!(paths.component("browser-traces").is_dir());
        let retained = paths.component("browser-home").join("synthetic-state.txt");
        std::fs::write(&retained, "preserve").unwrap();
        paths.prepare_browser_storage().unwrap();
        assert_eq!(std::fs::read_to_string(retained).unwrap(), "preserve");
        std::fs::create_dir_all(root.join("data/app")).unwrap();
        assert!(PortablePaths::create(root.clone()).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn document_paths_reject_traversal_and_outside_roots() {
        let root = std::env::temp_dir().join(format!("forge-path-test-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.clone()).unwrap();
        assert!(paths.resolve_document("../escape.md", true, &[]).is_err());
        assert!(paths
            .resolve_document(&root.join("app.md").to_string_lossy(), true, &[])
            .is_err());
        let target = paths.resolve_document("notes/学习.md", true, &[]).unwrap();
        assert!(target.starts_with(&paths.workspace_dir));
        assert!(target.parent().unwrap().exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn initialization_preserves_existing_workspace_drafts() {
        let root = std::env::temp_dir().join(format!("forge-draft-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("程序工作区")).unwrap();
        let draft = root.join("程序工作区/workspace_map.yml");
        std::fs::write(&draft, "base.inbox: 01-收件箱\n").unwrap();
        let paths = PortablePaths::create(root.clone()).unwrap();
        assert_eq!(
            std::fs::read_to_string(draft).unwrap(),
            "base.inbox: 01-收件箱\n"
        );
        assert!(paths.data_dir.join("home/.cache").is_dir());
        for directory in PORTABLE_HOME_DIRECTORIES {
            assert!(paths.data_dir.join("home").join(directory).is_dir());
        }
        assert!(paths.engine_home.starts_with(&root));
        std::fs::remove_dir_all(root).unwrap();
    }
}
