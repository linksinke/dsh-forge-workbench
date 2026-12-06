//! 把本机 Blender 的窗口嵌入工作台页面。
//!
//! 原理：Blender 的顶层窗口本身是一个普通 HWND。启动后找到它，把窗口样式从
//! 弹出式改成 WS_CHILD，用 SetParent 挂到主窗口上，再按页面占位区域的位置和
//! 尺寸摆放。这不是截图镜像：菜单、视口、快捷键都是 Blender 本体的，输入由
//! Windows 直接派发给子窗口。
//!
//! 约束：设置/移动子窗口必须在页面给出的物理像素矩形内；切换页签时用
//! ShowWindow 隐藏而不是关闭进程，避免每次都重新加载场景。

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::State;
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM};
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, TerminateProcess};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetParent, GetWindow, GetWindowLongPtrW,
    GetWindowThreadProcessId, IsWindow, IsWindowVisible, SendMessageW, SetParent,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_STYLE, GW_OWNER, SWP_FRAMECHANGED,
    SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, WM_CLOSE, WS_CAPTION,
    WS_CHILD, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
};

use crate::Workbench;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub open: bool,
    pub embedded: bool,
    pub pid: u32,
}

impl ShellInfo {
    fn closed() -> Self {
        Self { open: false, embedded: false, pid: 0 }
    }
}

struct Shell {
    pid: u32,
    hwnd: HWND,
    blend: PathBuf,
}

// HWND 是进程内句柄，只在状态里保存；跨线程读写由 Mutex 串行化。
unsafe impl Send for Shell {}

static SHELL: Mutex<Option<Shell>> = Mutex::new(None);

unsafe extern "system" fn collect_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut (u32, Option<HWND>));
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut owner = 0u32;
    GetWindowThreadProcessId(hwnd, &mut owner);
    if owner != ctx.0 {
        return 1;
    }
    if GetWindow(hwnd, GW_OWNER) != std::ptr::null_mut() {
        return 1;
    }
    let mut buffer = [0u16; 128];
    let len = GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32);
    let class = String::from_utf16_lossy(&buffer[..len.max(0) as usize]);
    // Blender 的主窗口类是 GHOST_WindowClass；退而求其次取第一个可见顶层窗口。
    if class.starts_with("GHOST") || ctx.1.is_none() {
        ctx.1 = Some(hwnd);
        if class.starts_with("GHOST") {
            return 0;
        }
    }
    1
}

fn window_of(pid: u32) -> Option<HWND> {
    let mut context = (pid, None::<HWND>);
    unsafe {
        EnumWindows(Some(collect_window), &mut context as *mut _ as LPARAM);
    }
    context.1
}

fn main_window() -> Option<HWND> {
    let pid = unsafe { GetCurrentProcessId() };
    let mut found = window_of(pid);
    if found.is_none() {
        // 主窗口可能一时不可见（最小化），退化为按进程取任意顶层窗口。
        let mut context = (pid, None::<HWND>);
        unsafe {
            EnumWindows(Some(collect_window), &mut context as *mut _ as LPARAM);
        }
        found = context.1;
    }
    found
}

fn is_alive(hwnd: HWND) -> bool {
    hwnd != std::ptr::null_mut() && unsafe { IsWindow(hwnd) } != 0
}

fn lock_path(blend: &Path) -> PathBuf {
    blend.parent().map(|dir| dir.join("editing.lock")).unwrap_or_else(|| PathBuf::from("editing.lock"))
}

/// 前台编辑标记：Agent 发布产物前据此避让，避免与 GUI 会话互写同一个 scene.blend。
fn write_lock(blend: &Path, pid: u32) {
    let value = serde_json::json!({
        "pid": pid,
        "blend": blend.to_string_lossy(),
        "at": chrono::Utc::now().to_rfc3339(),
    });
    let _ = std::fs::write(lock_path(blend), value.to_string());
}

fn remove_lock(blend: &Path) {
    let _ = std::fs::remove_file(lock_path(blend));
}

/// 只允许打开程序工作区 `creative/works/<w-*>/scene.blend`，不接受任意 .blend。
fn allowed_blend(workbench: &Workbench, blend: &Path) -> bool {
    if !blend.file_name().map(|name| name.eq_ignore_ascii_case("scene.blend")).unwrap_or(false) {
        return false;
    }
    let Ok(storage) = workbench.storage.load() else { return false };
    let root = storage
        .state
        .pointer("/programWorkspace/directory")
        .and_then(|value| value.as_str())
        .map(PathBuf::from)
        .unwrap_or_else(|| workbench.paths.workspace_dir.clone());
    let (Ok(root), Ok(blend)) = (std::fs::canonicalize(root), std::fs::canonicalize(blend)) else {
        return false;
    };
    let Ok(works) = std::fs::canonicalize(root.join("creative").join("works")) else { return false };
    blend.starts_with(works)
}

fn place(hwnd: HWND, x: i32, y: i32, width: i32, height: i32) {
    unsafe {
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            x,
            y,
            width.max(80),
            height.max(60),
            SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE,
        );
    }
}

fn embed(hwnd: HWND, x: i32, y: i32, width: i32, height: i32) -> bool {
    let Some(parent) = main_window() else { return false };
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        let style = (style & !(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU)) | WS_CHILD | WS_VISIBLE;
        SetWindowLongPtrW(hwnd, GWL_STYLE, style as isize);
        SetParent(hwnd, parent);
        place(hwnd, x, y, width, height);
        GetParent(hwnd) == parent
    }
}

fn wait_for_window(pid: u32, budget: Duration) -> Option<isize> {
    let deadline = Instant::now() + budget;
    while Instant::now() < deadline {
        if let Some(hwnd) = window_of(pid) {
            return Some(hwnd as isize);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    None
}

/// 已有会话时：同一文件就地重摆，另一个文件先关掉。没有可复用会话返回 None。
fn try_reuse(blend: &Path, x: i32, y: i32, width: i32, height: i32) -> Option<ShellInfo> {
    let (pid, hwnd, current) = SHELL
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|item| (item.pid, item.hwnd, item.blend.clone())))?;
    if !is_alive(hwnd) {
        remove_lock(&current);
        if let Ok(mut guard) = SHELL.lock() {
            *guard = None;
        }
        return None;
    }
    if current != blend {
        shutdown();
        return None;
    }
    place(hwnd, x, y, width, height);
    let embedded = embed(hwnd, x, y, width, height);
    Some(ShellInfo { open: true, embedded, pid })
}

fn configured_exe(root: &Path) -> Option<PathBuf> {
    if let Ok(value) = std::env::var("DSH_FORGE_BLENDER_EXE") {
        let path = PathBuf::from(value);
        if path.is_file() {
            return Some(path);
        }
    }
    for candidate in [
        root.join("data").join("config").join("creative").join("creative-tools.local.json"),
        root.join("data").join("creative").join("creative-tools.local.json"),
    ] {
        let Ok(text) = std::fs::read_to_string(&candidate) else { continue };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        if let Some(path) = value.get("blender").and_then(|item| item.as_str()) {
            let path = PathBuf::from(path);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn blender_shell_open(
    workbench: State<'_, Workbench>,
    blend_path: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<ShellInfo, String> {
    let root = workbench.paths.root.clone();
    let exe = configured_exe(&root).ok_or_else(|| "先在工作台里配置 Blender 程序位置".to_string())?;
    let blend = PathBuf::from(&blend_path);
    if !blend.is_file() {
        return Err("作品目录里还没有 scene.blend，先让 Agent 生成".into());
    }
    if !allowed_blend(&workbench, &blend) {
        return Err("只能打开程序工作区 creative/works/<作品>/scene.blend".into());
    }

    // 复用同一作品的会话；换作品则先收尾。放在同步函数里，避免把 HWND 带过 await。
    if let Some(info) = try_reuse(&blend, x, y, width, height) {
        return Ok(info);
    }

    let child = Command::new(&exe)
        .arg(&blend)
        .spawn()
        .map_err(|error| format!("无法启动 Blender：{error}"))?;
    let pid = child.id();

    let found = tauri::async_runtime::spawn_blocking(move || wait_for_window(pid, Duration::from_secs(45)))
        .await
        .map_err(|_| "等待 Blender 窗口时被中断".to_string())?;

    let Some(raw) = found else {
        return Err("Blender 已启动，但 45 秒内没有找到它的窗口；可能仍在加载，稍后再点一次嵌入".into());
    };
    let hwnd = raw as HWND;
    let embedded = embed(hwnd, x, y, width, height);
    write_lock(&blend, pid);
    if let Ok(mut guard) = SHELL.lock() {
        *guard = Some(Shell { pid, hwnd, blend });
    }
    Ok(ShellInfo { open: true, embedded, pid })
}

#[tauri::command]
pub fn blender_shell_bounds(x: i32, y: i32, width: i32, height: i32) -> ShellInfo {
    let mut guard = match SHELL.lock() {
        Ok(value) => value,
        Err(_) => return ShellInfo::closed(),
    };
    let Some(shell) = guard.as_mut() else { return ShellInfo::closed() };
    if !is_alive(shell.hwnd) {
        *guard = None;
        return ShellInfo::closed();
    }
    let embedded = embed(shell.hwnd, x, y, width, height);
    place(shell.hwnd, x, y, width, height);
    ShellInfo { open: true, embedded, pid: shell.pid }
}

#[tauri::command]
pub fn blender_shell_visible(show: bool) -> ShellInfo {
    let guard = match SHELL.lock() {
        Ok(value) => value,
        Err(_) => return ShellInfo::closed(),
    };
    let Some(shell) = guard.as_ref() else { return ShellInfo::closed() };
    if !is_alive(shell.hwnd) {
        return ShellInfo::closed();
    }
    unsafe {
        ShowWindow(shell.hwnd, if show { SW_SHOW } else { SW_HIDE });
    }
    ShellInfo { open: true, embedded: true, pid: shell.pid }
}

#[tauri::command]
pub fn blender_shell_state() -> ShellInfo {
    let guard = match SHELL.lock() {
        Ok(value) => value,
        Err(_) => return ShellInfo::closed(),
    };
    match guard.as_ref() {
        Some(shell) if is_alive(shell.hwnd) => ShellInfo { open: true, embedded: true, pid: shell.pid },
        _ => ShellInfo::closed(),
    }
}

/// 收尾：先礼后兵地关掉 Blender（WM_CLOSE → 4 秒 → 终止进程），并清掉前台编辑标记。
/// 页面切作品、用户点关闭、程序退出都走这一条路径。
pub fn shutdown() -> ShellInfo {
    let Some(shell) = SHELL.lock().ok().and_then(|mut guard| guard.take()) else {
        return ShellInfo::closed();
    };
    if is_alive(shell.hwnd) {
        unsafe {
            SendMessageW(shell.hwnd, WM_CLOSE, 0, 0);
        }
        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline {
            if !is_alive(shell.hwnd) {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        if is_alive(shell.hwnd) {
            unsafe {
                let handle = OpenProcess(0x0001, 0, shell.pid);
                if !handle.is_null() {
                    TerminateProcess(handle, 1);
                }
            }
        }
    }
    remove_lock(&shell.blend);
    ShellInfo::closed()
}

#[tauri::command]
pub async fn blender_shell_close() -> ShellInfo {
    shutdown()
}
