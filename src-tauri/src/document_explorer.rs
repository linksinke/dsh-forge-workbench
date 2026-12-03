//! 文件资源管理器只按需读取一层目录。目录选择不修改场景或引擎工作目录。
use serde::Serialize;
use std::path::{Component, Path, PathBuf};

const PAGE_SIZE: usize = 200;
const MAX_ENTRIES: usize = 50_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: PathBuf,
    directory: bool,
    size: u64,
    modified_at: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    directory: Option<PathBuf>,
    parent: Option<PathBuf>,
    entries: Vec<Entry>,
    total: usize,
    skipped: usize,
    next_offset: Option<usize>,
}

pub fn resolve_directory(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if value.is_empty() || value.len() > 4096 || !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err("请输入有效的绝对目录地址".into());
    }
    let actual = dunce::canonicalize(path).map_err(|error| format!("目录不可用：{error}"))?;
    if !actual.is_dir() { return Err("请选择文件夹".into()); }
    Ok(actual)
}

fn roots() -> Vec<Entry> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
        let drives = unsafe { GetLogicalDrives() };
        (0..26).filter(|index| drives & (1 << index) != 0).map(|index| {
            let name = format!("{}:\\", (b'A' + index as u8) as char);
            Entry { path: PathBuf::from(&name), name, directory: true, size: 0, modified_at: 0 }
        }).collect()
    }
    #[cfg(not(windows))]
    { vec![Entry { name: "/".into(), path: PathBuf::from("/"), directory: true, size: 0, modified_at: 0 }] }
}

fn browse(directory: Option<String>, kind: String, offset: usize) -> Result<Listing, String> {
    if !["directories", "files"].contains(&kind.as_str()) { return Err("未知的文件列表类型".into()); }
    if offset > MAX_ENTRIES { return Err("文件列表分页位置无效".into()); }
    let Some(directory) = directory else {
        let entries = roots();
        return Ok(Listing { directory: None, parent: None, total: entries.len(), entries, skipped: 0, next_offset: None });
    };
    let root = resolve_directory(&directory)?;
    let mut entries = Vec::new();
    let mut skipped = 0;
    for (index, item) in std::fs::read_dir(&root).map_err(|error| format!("目录读取失败：{error}"))?.enumerate() {
        if index >= MAX_ENTRIES { return Err("当前目录超过50000个条目，请选择下级目录后查看".into()); }
        let Ok(item) = item else { skipped += 1; continue; };
        let Ok(metadata) = std::fs::symlink_metadata(item.path()) else { skipped += 1; continue; };
        #[cfg(windows)]
        let reparse = { use std::os::windows::fs::MetadataExt; metadata.file_attributes() & 0x400 != 0 };
        #[cfg(not(windows))]
        let reparse = false;
        if metadata.file_type().is_symlink() || reparse { skipped += 1; continue; }
        if (kind == "directories" && !metadata.is_dir()) || (kind == "files" && !metadata.is_file()) { continue; }
        entries.push(Entry {
            name: item.file_name().to_string_lossy().into_owned(), path: item.path(), directory: metadata.is_dir(), size: metadata.len(),
            modified_at: metadata.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|duration| duration.as_millis() as u64).unwrap_or(0),
        });
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.name.cmp(&b.name)));
    let total = entries.len();
    let page = entries.into_iter().skip(offset).take(PAGE_SIZE).collect::<Vec<_>>();
    let next = offset.saturating_add(page.len());
    Ok(Listing { directory: Some(root.clone()), parent: root.parent().map(Path::to_path_buf), entries: page, total, skipped, next_offset: (next < total).then_some(next) })
}

#[tauri::command]
pub async fn document_directory_entries(webview: tauri::Webview, directory: Option<String>, kind: String, offset: Option<usize>) -> Result<Listing, String> {
    if webview.label() != "main" { return Err("仅主工作台可浏览目录".into()); }
    tauri::async_runtime::spawn_blocking(move || browse(directory, kind, offset.unwrap_or(0))).await.map_err(|error| format!("目录读取任务失败：{error}"))?
}

#[tauri::command]
pub async fn select_document_directory(webview: tauri::Webview, directory: String) -> Result<String, String> {
    if webview.label() != "main" { return Err("仅主工作台可选择目录".into()); }
    tauri::async_runtime::spawn_blocking(move || resolve_directory(&directory).map(|path| path.to_string_lossy().into_owned())).await.map_err(|error| error.to_string())?
}
