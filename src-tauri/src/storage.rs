use crate::portable::PortablePaths;
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

const MAX_DOCUMENT_BYTES: usize = 16 * 1024 * 1024;
const MAX_STATE_BYTES: usize = 8 * 1024 * 1024;

pub struct Storage {
    connection: Mutex<Connection>,
    document_writer: Mutex<()>,
}

#[derive(Serialize)]
pub struct StateSnapshot {
    pub state: Value,
    pub revision: u64,
}

#[derive(Serialize)]
pub struct Document {
    pub content: String,
    pub revision: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    path: PathBuf,
    relative_path: PathBuf,
    size: u64,
    modified_at: u64,
}

#[derive(Serialize)]
pub struct WorkspaceListing {
    files: Vec<WorkspaceFile>,
    truncated: bool,
}

impl Storage {
    pub fn open_portable(paths: &PortablePaths) -> Result<Self, String> {
        let storage = Self::open(&paths.database())?;
        let snapshot = storage.load()?;
        if let Some(state) = relocated_state(snapshot.state, &paths.root) {
            storage.save_snapshot(state, snapshot.revision, false)?;
        }
        Ok(storage)
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        let connection = Connection::open(path).map_err(|e| e.to_string())?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             CREATE TABLE IF NOT EXISTS app_state (
               id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, payload TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS state_history (
               revision INTEGER PRIMARY KEY, payload TEXT NOT NULL, saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );
             INSERT OR IGNORE INTO app_state(id,revision,payload) VALUES(1,0,'null');",
        ).map_err(|e| e.to_string())?;
        Ok(Self {
            connection: Mutex::new(connection),
            document_writer: Mutex::new(()),
        })
    }

    pub fn load(&self) -> Result<StateSnapshot, String> {
        let connection = self.connection.lock().map_err(|_| "状态数据库锁失败")?;
        let (revision, payload): (i64, String) = connection
            .query_row(
                "SELECT revision,payload FROM app_state WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        Ok(StateSnapshot {
            state: serde_json::from_str(&payload).map_err(|e| e.to_string())?,
            revision: u64::try_from(revision).map_err(|_| "数据库状态版本无效")?,
        })
    }

    pub fn save(&self, state: Value, expected_revision: u64) -> Result<u64, String> {
        self.save_snapshot(state, expected_revision, true)
    }

    fn save_snapshot(
        &self,
        state: Value,
        expected_revision: u64,
        prepare_scene_directories: bool,
    ) -> Result<u64, String> {
        let payload = serde_json::to_string(&state).map_err(|e| e.to_string())?;
        if payload.len() > MAX_STATE_BYTES {
            return Err("应用状态超过 8 MiB，请将大型正文存为工作区文档".into());
        }
        let mut connection = self.connection.lock().map_err(|_| "状态数据库锁失败")?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let (current, previous_payload): (i64, String) = transaction
            .query_row(
                "SELECT revision,payload FROM app_state WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        if u64::try_from(current).map_err(|_| "数据库状态版本无效")? != expected_revision {
            return Err(format!(
                "STATE_CONFLICT 当前版本为 {current}，提交版本为 {expected_revision}"
            ));
        }
        if prepare_scene_directories {
            let previous_state: Value =
                serde_json::from_str(&previous_payload).map_err(|e| e.to_string())?;
            if state.pointer("/programWorkspace/directory") != previous_state.pointer("/programWorkspace/directory") {
                if let Some(directory) = state.pointer("/programWorkspace/directory").and_then(Value::as_str) {
                    crate::document_explorer::resolve_directory(directory)?;
                }
            }
            let previous_directories = scene_directories(&previous_state)?;
            for directory in scene_directories(&state)? {
                // An unavailable existing scene must not prevent saving work in another scene.
                if previous_directories.contains(&directory) {
                    continue;
                }
                // A scene binding is saved only after its workspace is usable.
                std::fs::create_dir_all(&directory)
                    .map_err(|e| format!("无法创建场景目录 {} {e}", directory.display()))?;
                if !directory.is_dir() {
                    return Err(format!("场景路径必须为目录 {}", directory.display()));
                }
            }
        }
        let revision = current.checked_add(1).ok_or("状态版本已超出范围")?;
        transaction.execute(
            "INSERT INTO state_history(revision,payload) SELECT revision,payload FROM app_state WHERE id=1", [],
        ).map_err(|e| e.to_string())?;
        transaction
            .execute(
                "UPDATE app_state SET revision=?1,payload=?2 WHERE id=1",
                params![revision, payload],
            )
            .map_err(|e| e.to_string())?;
        transaction
            .execute(
                "DELETE FROM state_history WHERE revision < ?1",
                [revision.saturating_sub(30)],
            )
            .map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())?;
        Ok(revision as u64)
    }

    pub fn read_document(&self, paths: &PortablePaths, path: &str) -> Result<Document, String> {
        let roots = self.document_roots()?;
        let target = paths.resolve_document(path, false, &roots)?;
        let bytes = read_bounded(&target)?;
        Ok(Document {
            revision: revision_of(&bytes),
            content: String::from_utf8(bytes).map_err(|_| "文档必须为 UTF-8 文本")?,
        })
    }

    pub fn workspace_files(
        &self,
        paths: &PortablePaths,
        directory: &str,
    ) -> Result<WorkspaceListing, String> {
        let requested = Path::new(directory);
        if !requested.is_absolute()
            || requested
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err("工作目录必须为有效的绝对路径".into());
        }
        let root = dunce::canonicalize(requested).map_err(|e| format!("工作目录不可用 {e}"))?;
        let mut allowed = self.scene_roots()?;
        allowed.push(paths.workspace_dir.clone());
        allowed.push(paths.scenes());
        if !root.is_dir() || !allowed.iter().any(|path| root.starts_with(path)) {
            return Err("仅允许读取程序工作区或已保存的场景目录".into());
        }
        let mut listing = WorkspaceListing {
            files: Vec::new(),
            truncated: false,
        };
        let mut pending = vec![(root.clone(), 0)];
        let mut visited = 0;
        while let Some((directory, depth)) = pending.pop() {
            let entries =
                std::fs::read_dir(directory).map_err(|e| format!("工作目录读取失败 {e}"))?;
            for entry in entries {
                visited += 1;
                if listing.files.len() >= 300 || visited > 3000 {
                    listing.truncated = true;
                    break;
                }
                let entry = entry.map_err(|e| e.to_string())?;
                let metadata =
                    std::fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
                if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
                    continue;
                }
                let actual = dunce::canonicalize(entry.path()).map_err(|e| e.to_string())?;
                if !actual.starts_with(&root) {
                    continue;
                }
                if metadata.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_lowercase();
                    if depth < 2
                        && ![".git", "node_modules", "target", ".cache"].contains(&name.as_str())
                    {
                        pending.push((actual, depth + 1));
                    }
                } else if metadata.is_file() {
                    let modified_at = metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|duration| duration.as_millis() as u64)
                        .unwrap_or(0);
                    listing.files.push(WorkspaceFile {
                        relative_path: actual
                            .strip_prefix(&root)
                            .map_err(|e| e.to_string())?
                            .to_path_buf(),
                        path: actual,
                        size: metadata.len(),
                        modified_at,
                    });
                }
            }
            if listing.truncated {
                break;
            }
        }
        listing.files.sort_by(|a, b| {
            b.modified_at
                .cmp(&a.modified_at)
                .then(a.relative_path.cmp(&b.relative_path))
        });
        Ok(listing)
    }

    pub fn write_document(
        &self,
        paths: &PortablePaths,
        path: &str,
        content: &str,
        expected_revision: Option<&str>,
    ) -> Result<String, String> {
        if content.len() > MAX_DOCUMENT_BYTES {
            return Err("文档超过 16 MiB 限制".into());
        }
        let _writer = self.document_writer.lock().map_err(|_| "文档写入锁失败")?;
        let roots = self.document_roots()?;
        let target = paths.resolve_document(path, true, &roots)?;
        let current = if target.exists() {
            Some(read_bounded(&target)?)
        } else {
            None
        };
        let actual_revision = current.as_ref().map(|bytes| revision_of(bytes));
        if actual_revision.as_deref() != expected_revision {
            return Err("DOCUMENT_CONFLICT 文件内容已变化，请重新读取后合并".into());
        }
        let temporary = target.with_file_name(format!(".forge-{}.tmp", uuid::Uuid::new_v4()));
        let mut pending = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        let result = (|| {
            pending
                .write_all(content.as_bytes())
                .map_err(|e| e.to_string())?;
            pending.sync_all().map_err(|e| e.to_string())?;
            drop(pending);
            if let Some(bytes) = &current {
                let backup = paths
                    .data_dir
                    .join("backups")
                    .join(format!("document-{}.bak", uuid::Uuid::new_v4()));
                std::fs::write(&backup, bytes).map_err(|e| e.to_string())?;
            }
            // Recheck external edits immediately before publishing our replacement.
            let latest = if target.exists() {
                Some(revision_of(&read_bounded(&target)?))
            } else {
                None
            };
            if latest != actual_revision {
                return Err("DOCUMENT_CONFLICT 提交前文件被其他程序修改".into());
            }
            atomic_replace(&temporary, &target)
        })();
        if temporary.exists() {
            let _ = std::fs::remove_file(&temporary);
        }
        result?;
        Ok(revision_of(content.as_bytes()))
    }

    pub(crate) fn scene_roots(&self) -> Result<Vec<PathBuf>, String> {
        let state = self.load()?.state;
        let mut directories = scene_directories(&state)?;
        if let Some(directory) = state.pointer("/programWorkspace/directory").and_then(Value::as_str) {
            directories.push(PathBuf::from(directory));
        }
        Ok(directories
            .into_iter()
            .filter_map(|path| dunce::canonicalize(path).ok())
            .filter(|path| path.is_dir())
            .collect())
    }

    fn document_roots(&self) -> Result<Vec<PathBuf>, String> {
        let mut roots = self.scene_roots()?;
        let state = self.load()?.state;
        let selected = state.get("documentDirectories").and_then(Value::as_object).into_iter().flat_map(|map| map.values()).filter_map(Value::as_str);
        let opened = state.get("documents").and_then(Value::as_array).into_iter().flatten().filter_map(|document| document.get("sourceRoot").and_then(Value::as_str));
        for value in selected.chain(opened) {
            // 已由用户选择并保存的文档目录，不变更场景/引擎权限根。
            if let Ok(path) = crate::document_explorer::resolve_directory(value) {
                if !roots.contains(&path) { roots.push(path); }
            }
        }
        let root = state.get("portableRoot").and_then(Value::as_str);
        for binding in state.pointer("/workbenchChats/bindings").and_then(Value::as_array).into_iter().flatten() {
            if binding["status"] != "verified" || binding["active"] != true || binding["root"].as_str() != root { continue; }
            if let Some(value) = binding["canonicalDirectory"].as_str() {
                if let Ok(path) = crate::document_explorer::resolve_directory(value) {
                    if !roots.contains(&path) { roots.push(path); }
                }
            }
        }
        for directory in state.pointer("/workReports/records").and_then(Value::as_array).into_iter().flatten().filter_map(|record| record.get("directory").and_then(Value::as_str)) {
            // Saved report destination survives choosing a different program workspace.
            let folder = Path::new(directory);
            let base = if folder.exists() { Some(folder) } else { folder.parent() };
            if let Some(base) = base {
                if let Ok(path) = crate::document_explorer::resolve_directory(&base.to_string_lossy()) {
                    if !roots.contains(&path) { roots.push(path); }
                }
            }
        }
        Ok(roots)
    }
}

fn relocated_state(mut state: Value, root: &Path) -> Option<Value> {
    if state.get("schema").and_then(Value::as_u64) != Some(1) {
        return None;
    }
    let previous_root = PathBuf::from(state.get("portableRoot")?.as_str()?);
    if !previous_root.is_absolute() || previous_root == root {
        return None;
    }
    for (collection, field) in [
        ("scenes", "directory"),
        ("documents", "exportedPath"),
        ("documents", "sourceRoot"),
        ("learning", "directory"),
        ("learning", "exportedPath"),
        ("missions", "directory"),
    ] {
        if let Some(rows) = state.get_mut(collection).and_then(Value::as_array_mut) {
            for row in rows {
                if let Some(value) = row.get_mut(field) {
                    if let Some(path) = value
                        .as_str()
                        .and_then(|path| relocated_path(Path::new(path), &previous_root, root))
                    {
                        *value = Value::String(path.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    if let Some(directories) = state.get_mut("documentDirectories").and_then(Value::as_object_mut) {
        for value in directories.values_mut() {
            if let Some(path) = value.as_str().and_then(|path| relocated_path(Path::new(path), &previous_root, root)) {
                *value = Value::String(path.to_string_lossy().into_owned());
            }
        }
    }
    if let Some(workspace) = state.get_mut("programWorkspace").and_then(Value::as_object_mut) {
        if let Some(path) = workspace.get("directory").and_then(Value::as_str).and_then(|path| relocated_path(Path::new(path), &previous_root, root)) {
            workspace.insert("directory".into(), Value::String(path.to_string_lossy().into_owned()));
        }
        workspace.remove("workspaceId");
        workspace.remove("canonicalDirectory");
    }
    if let Some(records) = state.pointer_mut("/workReports/records").and_then(Value::as_array_mut) {
        for record in records {
            if let Some(path) = record.get("directory").and_then(Value::as_str).and_then(|path| relocated_path(Path::new(path), &previous_root, root)) {
                record["directory"] = Value::String(path.to_string_lossy().into_owned());
            }
        }
    }
    if let Some(missions) = state.get_mut("missions").and_then(Value::as_array_mut) {
        for mission in missions {
            if let Some(files) = mission
                .pointer_mut("/verification/files")
                .and_then(Value::as_array_mut)
            {
                for file in files {
                    if let Some(path) = file
                        .get("path")
                        .and_then(Value::as_str)
                        .and_then(|path| relocated_path(Path::new(path), &previous_root, root))
                    {
                        file["path"] = Value::String(path.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    state["portableRoot"] = Value::String(root.to_string_lossy().into_owned());
    Some(state)
}

fn relocated_path(path: &Path, previous_root: &Path, root: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return None;
    }
    let mut suffix = path.components();
    for expected in previous_root.components() {
        let actual = suffix.next()?;
        #[cfg(windows)]
        let matches = actual
            .as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&expected.as_os_str().to_string_lossy());
        #[cfg(not(windows))]
        let matches = actual == expected;
        if !matches {
            return None;
        }
    }
    Some(root.join(suffix.as_path()))
}

#[cfg(windows)]
fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &std::fs::Metadata) -> bool {
    false
}

fn scene_directories(state: &Value) -> Result<Vec<PathBuf>, String> {
    let Some(scenes) = state.get("scenes").and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    scenes
        .iter()
        .map(|scene| {
            let value = scene
                .get("directory")
                .and_then(Value::as_str)
                .ok_or("场景缺少工作目录")?;
            let path = PathBuf::from(value);
            if value.len() > 4096
                || !path.is_absolute()
                || path
                    .components()
                    .any(|part| matches!(part, Component::ParentDir))
            {
                return Err("场景目录必须为有效的绝对路径".into());
            }
            Ok(path)
        })
        .collect()
}

fn read_bounded(path: &Path) -> Result<Vec<u8>, String> {
    if std::fs::metadata(path).map_err(|e| e.to_string())?.len() > MAX_DOCUMENT_BYTES as u64 {
        return Err("文档超过 16 MiB 限制".into());
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take((MAX_DOCUMENT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err("文档超过 16 MiB 限制".into());
    }
    Ok(bytes)
}

fn revision_of(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[cfg(windows)]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let succeeded = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if succeeded == 0 {
        Err(std::io::Error::last_os_error().to_string())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(source, destination).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relocated_portable_database_rebases_known_paths_before_first_read() {
        let parent = std::env::temp_dir().join(format!("forge-move-test-{}", uuid::Uuid::new_v4()));
        let old_root = parent.join("原程序 空格");
        let new_root = parent.join("移动程序 中文");
        let external = parent.join("外部场景");
        let old_paths = PortablePaths::create(old_root.clone()).unwrap();
        let scene = old_paths.root.join("自定义目录/学习");
        let document = scene.join("笔记.md");
        let original = serde_json::json!({
            "schema":1, "portableRoot":old_paths.root,
            "scenes":[{"directory":scene},{"directory":external}],
            "documents":[{"exportedPath":document}],
            "missions":[{"directory":scene,"sessionId":"official-session"}],
            "unrelated":{"directory":scene}
        });
        {
            let store = Storage::open_portable(&old_paths).unwrap();
            store.save(original.clone(), 0).unwrap();
            store
                .write_document(&old_paths, &document.to_string_lossy(), "保留笔记", None)
                .unwrap();
        }
        std::fs::rename(&old_root, &new_root).unwrap();
        let new_paths = PortablePaths::create(new_root.clone()).unwrap();
        let store = Storage::open_portable(&new_paths).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.revision, 2);
        assert_eq!(
            snapshot.state["portableRoot"],
            new_paths.root.to_string_lossy().as_ref()
        );
        assert_eq!(
            snapshot.state["scenes"][0]["directory"],
            new_root.join("自定义目录/学习").to_string_lossy().as_ref()
        );
        assert_eq!(
            snapshot.state["scenes"][1]["directory"],
            external.to_string_lossy().as_ref()
        );
        assert_eq!(
            snapshot.state["missions"][0]["sessionId"],
            "official-session"
        );
        assert_eq!(snapshot.state["unrelated"], original["unrelated"]);
        let moved_document = snapshot.state["documents"][0]["exportedPath"]
            .as_str()
            .unwrap();
        assert_eq!(
            store
                .read_document(&new_paths, moved_document)
                .unwrap()
                .content,
            "保留笔记"
        );
        let connection = store.connection.lock().unwrap();
        let previous: String = connection
            .query_row(
                "SELECT payload FROM state_history WHERE revision=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&previous).unwrap(), original);
        drop(connection);
        drop(store);
        assert_eq!(
            Storage::open_portable(&new_paths)
                .unwrap()
                .load()
                .unwrap()
                .revision,
            2
        );
        assert!(!old_root.exists());
        std::fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn relocation_preserves_external_siblings_and_relative_document_paths() {
        let root = std::env::temp_dir().join("portable-original");
        let moved = std::env::temp_dir().join("portable-moved");
        assert!(relocated_path(
            &root
                .with_file_name("portable-original-extra")
                .join("test.md"),
            &root,
            &moved
        )
        .is_none());
        assert!(relocated_path(Path::new("relative.md"), &root, &moved).is_none());
        assert!(relocated_path(&root.join("../outside.md"), &root, &moved).is_none());
    }

    #[test]
    fn unavailable_existing_scene_does_not_recreate_paths_during_unrelated_save() {
        let root =
            std::env::temp_dir().join(format!("forge-offline-test-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.join("portable")).unwrap();
        let external = root.join("external");
        let store = Storage::open_portable(&paths).unwrap();
        let state = serde_json::json!({"scenes":[{"directory":external}],"title":"before"});
        store.save(state.clone(), 0).unwrap();
        std::fs::remove_dir(&external).unwrap();
        let mut changed = state;
        changed["title"] = Value::String("after".into());
        store.save(changed, 1).unwrap();
        assert!(!external.exists());
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn workspace_listing_obeys_saved_roots_depth_and_limit() {
        let root = std::env::temp_dir().join(format!("forge-list-test-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.clone()).unwrap();
        let store = Storage::open(&paths.database()).unwrap();
        std::fs::create_dir_all(paths.workspace_dir.join("a/b/c")).unwrap();
        std::fs::create_dir_all(paths.workspace_dir.join("node_modules")).unwrap();
        std::fs::write(paths.workspace_dir.join("report.md"), "report").unwrap();
        std::fs::write(paths.workspace_dir.join("a/b/visible.txt"), "visible").unwrap();
        std::fs::write(paths.workspace_dir.join("a/b/c/hidden.txt"), "hidden").unwrap();
        std::fs::write(
            paths.workspace_dir.join("node_modules/hidden.txt"),
            "hidden",
        )
        .unwrap();
        let listing = store
            .workspace_files(&paths, &paths.workspace_dir.to_string_lossy())
            .unwrap();
        assert_eq!(listing.files.len(), 2);
        assert!(!listing.truncated);
        assert!(store
            .workspace_files(&paths, &paths.data_dir.to_string_lossy())
            .is_err());
        assert!(store.workspace_files(&paths, "../outside").is_err());
        for index in 0..301 {
            std::fs::write(paths.workspace_dir.join(format!("file-{index}.txt")), "").unwrap();
        }
        let listing = store
            .workspace_files(&paths, &paths.workspace_dir.to_string_lossy())
            .unwrap();
        assert_eq!(listing.files.len(), 300);
        assert!(listing.truncated);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_active_verified_chat_workspaces_authorize_document_reads() {
        let root = std::env::temp_dir().join(format!("forge-chat-roots-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.join("portable")).unwrap();
        let external = root.join("external"); std::fs::create_dir_all(&external).unwrap();
        let file = external.join("report.md"); std::fs::write(&file, "synthetic report").unwrap();
        let store = Storage::open(&paths.database()).unwrap();
        assert!(store.read_document(&paths, &file.to_string_lossy()).is_err());
        let binding = serde_json::json!({"root":paths.root,"status":"preparing","active":false,"canonicalDirectory":external});
        let mut state = serde_json::json!({"schema":1,"portableRoot":paths.root,"scenes":[],"workbenchChats":{"bindings":[binding]}});
        store.save(state.clone(), 0).unwrap();
        assert!(store.read_document(&paths, &file.to_string_lossy()).is_err());
        state["workbenchChats"]["bindings"][0]["status"] = serde_json::json!("verified");
        state["workbenchChats"]["bindings"][0]["active"] = serde_json::json!(true);
        store.save(state.clone(), 1).unwrap();
        assert_eq!(store.read_document(&paths, &file.to_string_lossy()).unwrap().content, "synthetic report");
        assert!(!store.scene_roots().unwrap().contains(&external));
        state["workbenchChats"]["bindings"][0]["active"] = serde_json::json!(false);
        store.save(state, 2).unwrap();
        assert!(store.read_document(&paths, &file.to_string_lossy()).is_err());
        drop(store); std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn state_survives_reopen_and_rejects_stale_writes() {
        let root = std::env::temp_dir().join(format!("forge-store-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let database = root.join("state.sqlite");
        {
            let store = Storage::open(&database).unwrap();
            assert_eq!(
                store.save(serde_json::json!({"title":"知识"}), 0).unwrap(),
                1
            );
            assert!(store
                .save(Value::Null, 0)
                .unwrap_err()
                .contains("STATE_CONFLICT"));
        }
        let store = Storage::open(&database).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.revision, 1);
        assert_eq!(snapshot.state["title"], "知识");
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn document_revisions_detect_external_edits() {
        let root = std::env::temp_dir().join(format!("forge-doc-test-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.clone()).unwrap();
        let store = Storage::open(&paths.database()).unwrap();
        let revision = store.write_document(&paths, "test.md", "一", None).unwrap();
        assert!(store.write_document(&paths, "test.md", "二", None).is_err());
        std::fs::write(paths.workspace_dir.join("test.md"), "external").unwrap();
        assert!(store
            .write_document(&paths, "test.md", "二", Some(&revision))
            .is_err());
        let actual = store.read_document(&paths, "test.md").unwrap();
        store
            .write_document(&paths, "test.md", "合并", Some(&actual.revision))
            .unwrap();
        assert_eq!(
            store.read_document(&paths, "test.md").unwrap().content,
            "合并"
        );
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn saved_scene_bindings_create_and_authorize_external_workspaces() {
        let root = std::env::temp_dir().join(format!("forge-scene-test-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.join("portable")).unwrap();
        let store = Storage::open(&paths.database()).unwrap();
        let external = root.join("my-scene");
        let document = external
            .join("notes/学习.md")
            .to_string_lossy()
            .into_owned();
        assert!(store
            .write_document(&paths, &document, "笔记", None)
            .is_err());
        store
            .save(serde_json::json!({"scenes":[{"directory":external}]}), 0)
            .unwrap();
        assert!(external.is_dir());
        store
            .write_document(&paths, &document, "笔记", None)
            .unwrap();
        assert_eq!(
            store.read_document(&paths, &document).unwrap().content,
            "笔记"
        );
        store.save(serde_json::json!({"scenes":[]}), 1).unwrap();
        assert!(store.read_document(&paths, &document).is_err());
        assert!(external.join("notes/学习.md").is_file());
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
