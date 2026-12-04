#[cfg(windows)]
pub struct ProcessOwner(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for ProcessOwner {}

#[cfg(windows)]
impl ProcessOwner {
    pub fn attach(child: &tokio::process::Child) -> Result<Self, String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let process = child.raw_handle().ok_or("引擎进程句柄不可用")?;
        let configured = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            )
        };
        let attached = configured != 0 && unsafe { AssignProcessToJobObject(job, process) } != 0;
        if !attached {
            let error = std::io::Error::last_os_error().to_string();
            unsafe {
                CloseHandle(job);
            }
            return Err(format!("无法托管引擎进程树 {error}"));
        }
        Ok(Self(job))
    }
}

#[cfg(windows)]
impl Drop for ProcessOwner {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(not(windows))]
pub struct ProcessOwner;

#[cfg(not(windows))]
impl ProcessOwner {
    pub fn attach(_child: &tokio::process::Child) -> Result<Self, String> {
        Ok(Self)
    }
}

pub fn configure_child(
    command: &mut tokio::process::Command,
    paths: &crate::portable::PortablePaths,
) {
    let mut executable_paths = vec![
        paths.component("vc-runtime"),
        paths.component("node"),
    ];
    if let Some(current) = std::env::var_os("PATH") {
        executable_paths.extend(std::env::split_paths(&current));
    }
    if let Ok(value) = std::env::join_paths(executable_paths) {
        command.env("PATH", value);
    }
    let temporary = paths.data_dir.join("tmp");
    command
        .env("TEMP", &temporary)
        .env("TMP", &temporary)
        .env("TMPDIR", &temporary);
    command.env(
        "NODE_COMPILE_CACHE",
        paths.component("node-cache"),
    );
    let portable_home = paths.component("home");
    command
        .env("HOME", &portable_home)
        .env("USERPROFILE", &portable_home)
        .env("APPDATA", portable_home.join("AppData/Roaming"))
        .env("LOCALAPPDATA", portable_home.join("AppData/Local"))
        .env("XDG_CACHE_HOME", portable_home.join(".cache"))
        .env("XDG_CONFIG_HOME", portable_home.join(".config"))
        .env("XDG_DATA_HOME", portable_home.join(".local/share"))
        .env("npm_config_cache", paths.component("npm-cache"))
        .env("pnpm_config_store_dir", paths.component("npm-cache").join("pnpm-store"));
    command.kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
}
