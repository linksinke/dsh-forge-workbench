use serde::Serialize;
use std::path::{Component, Path, PathBuf};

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
}

impl PortablePaths {
    pub fn discover() -> Result<Self, String> {
        let root = match std::env::var_os("DSH_FORGE_ROOT") {
            Some(path) => PathBuf::from(path),
            None => std::env::current_exe()
                .map_err(|e| e.to_string())?
                .parent()
                .ok_or("无法解析程序所在目录")?
                .to_path_buf(),
        };
        if !root.is_absolute() {
            return Err("DSH_FORGE_ROOT 必须是绝对路径".into());
        }
        let paths = Self::create(root)?;
        // Configure the host before SQLite or WebView can create temporary files.
        let temporary = paths.data_dir.join("tmp");
        for variable in ["TEMP", "TMP", "TMPDIR", "SQLITE_TMPDIR"] {
            std::env::set_var(variable, &temporary);
        }
        let webview = paths.root.join("bundled-runtime/webview2");
        if webview.join("msedgewebview2.exe").is_file() {
            std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", &webview);
        }
        Ok(paths)
    }

    pub fn create(root: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
        for relative in [
            "data/app",
            "data/engine",
            "data/webview",
            "data/browser/profiles",
            "data/browser/downloads",
            "data/browser/traces",
            "data/logs",
            "data/logs/runtime",
            "data/logs/audit",
            "data/logs/safety",
            "data/logs/archive",
            "data/backups",
            "data/tmp",
            "data/home",
            "data/home/AppData/Local",
            "data/home/AppData/Roaming",
            "data/home/.cache",
            "data/home/.config",
            "data/home/.local/share",
            "程序工作区",
            "场景工作区",
        ] {
            std::fs::create_dir_all(root.join(relative)).map_err(|e| e.to_string())?;
        }
        for directory in PORTABLE_HOME_DIRECTORIES {
            std::fs::create_dir_all(root.join("data/home").join(directory))
                .map_err(|e| e.to_string())?;
        }
        Ok(Self {
            data_dir: root.join("data"),
            workspace_dir: root.join("程序工作区"),
            engine_home: root.join("data/engine"),
            root,
        })
    }

    pub fn node(&self) -> PathBuf {
        self.root.join(if cfg!(windows) {
            "bundled-runtime/node/node.exe"
        } else {
            "bundled-runtime/node/bin/node"
        })
    }

    pub fn engine_entry(&self) -> PathBuf {
        self.root
            .join("bundled-runtime/engine/node_modules/@deepseek-ai/dsh/lib/bin.js")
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
        let mut roots = vec![self.workspace_dir.clone(), self.root.join("场景工作区")];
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

#[cfg(test)]
mod tests {
    use super::*;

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
