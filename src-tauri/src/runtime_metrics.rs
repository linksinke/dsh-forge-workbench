//! 主程序存活期间的单调运行时长；Windows 采样本程序可访问的进程树。
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[derive(Clone)]
pub struct RuntimeMetrics {
    started: Instant,
    previous: Arc<Mutex<Option<Sample>>>,
}

impl Default for RuntimeMetrics {
    fn default() -> Self {
        Self { started: Instant::now(), previous: Arc::new(Mutex::new(None)) }
    }
}

struct ProcessReading {
    pid: u32,
    created: u64,
    cpu_ticks: u64,
    working_set: u64,
}
struct Sample {
    at: Instant,
    readings: HashMap<u32, (u64, u64)>,
}
struct Processes {
    readings: Vec<ProcessReading>,
    count: usize,
    total_memory: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    sampled_at: u64,
    uptime_seconds: u64,
    supported: bool,
    scope: &'static str,
    cpu_percent: Option<f64>,
    memory_bytes: Option<u64>,
    total_memory_bytes: Option<u64>,
    logical_cpu_count: Option<usize>,
    process_count: Option<usize>,
    sampled_process_count: usize,
    partial: bool,
    warning: Option<String>,
}

impl RuntimeMetrics {
    fn snapshot(&self) -> Result<Snapshot, String> {
        let mut previous = self.previous.lock().map_err(|_| "运行指标采样状态不可用")?;
        let sampled_at = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        let mut result = Snapshot {
            sampled_at, uptime_seconds: self.started.elapsed().as_secs(),
            supported: cfg!(windows), scope: "工作台可访问进程树（含 WebView 与引擎子进程）",
            cpu_percent: None, memory_bytes: None, total_memory_bytes: None,
            logical_cpu_count: std::thread::available_parallelism().ok().map(usize::from),
            process_count: None, sampled_process_count: 0, partial: false, warning: None,
        };
        if !cfg!(windows) {
            result.warning = Some("当前平台暂未接入进程树资源采样；运行时长来自主程序单调时钟".into());
            return Ok(result);
        }
        let processes = collect_processes()?;
        let at = Instant::now();
        result.process_count = Some(processes.count);
        result.sampled_process_count = processes.readings.len();
        result.partial = processes.readings.len() < processes.count;
        result.total_memory_bytes = processes.total_memory;
        if !processes.readings.is_empty() {
            result.memory_bytes = Some(processes.readings.iter().map(|value| value.working_set).sum());
        }
        if let (Some(last), Some(cpus)) = (previous.as_ref(), result.logical_cpu_count) {
            let mut ticks = 0_u64;
            let mut matched = 0;
            for process in &processes.readings {
                if let Some((created, cpu)) = last.readings.get(&process.pid) {
                    // PID 重用和新加入进程不把历史 CPU 时间计入本次增量。
                    if *created == process.created && process.cpu_ticks >= *cpu {
                        ticks = ticks.saturating_add(process.cpu_ticks - cpu);
                        matched += 1;
                    }
                }
            }
            let elapsed = at.duration_since(last.at).as_secs_f64();
            if matched > 0 && elapsed > 0.0 && cpus > 0 {
                result.cpu_percent = Some((ticks as f64 / 10_000_000.0 / elapsed / cpus as f64 * 100.0).clamp(0.0, 100.0));
            }
        }
        if result.partial || processes.readings.is_empty() {
            result.warning = Some(format!("本次仅可读取 {} / {} 个进程；受限或退出进程未计入", processes.readings.len(), processes.count));
        }
        *previous = Some(Sample { at, readings: processes.readings.iter().map(|value| (value.pid, (value.created, value.cpu_ticks))).collect() });
        Ok(result)
    }
}

#[tauri::command]
pub async fn runtime_metrics(metrics: tauri::State<'_, RuntimeMetrics>) -> Result<Snapshot, String> {
    let sampler = metrics.inner().clone();
    tauri::async_runtime::spawn_blocking(move || sampler.snapshot()).await.map_err(|error| format!("运行指标采样任务失败 {error}"))?
}

#[cfg(not(windows))]
fn collect_processes() -> Result<Processes, String> { Err("当前平台未接入资源采样".into()) }

#[cfg(windows)]
fn collect_processes() -> Result<Processes, String> {
    use std::collections::HashSet;
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ};

    struct Handle(HANDLE);
    impl Drop for Handle { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }
    fn ticks(value: FILETIME) -> u64 { (u64::from(value.dwHighDateTime) << 32) | u64::from(value.dwLowDateTime) }
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE { return Err("进程树枚举失败".into()); }
        let list = Handle(raw);
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut relations = Vec::new();
        if Process32FirstW(list.0, &mut entry) == 0 { return Err("无法读取进程树快照".into()); }
        loop {
            relations.push((entry.th32ProcessID, entry.th32ParentProcessID));
            if Process32NextW(list.0, &mut entry) == 0 { break; }
        }
        let mut owned = HashSet::from([std::process::id()]);
        loop {
            let before = owned.len();
            for (pid, parent) in &relations { if owned.contains(parent) { owned.insert(*pid); } }
            if before == owned.len() { break; }
        }
        let mut readings = Vec::new();
        for pid in &owned {
            let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, *pid);
            if raw.is_null() { continue; }
            let process = Handle(raw);
            let mut created: FILETIME = zeroed();
            let mut exited: FILETIME = zeroed();
            let mut kernel: FILETIME = zeroed();
            let mut user: FILETIME = zeroed();
            let mut memory: PROCESS_MEMORY_COUNTERS = zeroed();
            memory.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            if GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) == 0 ||
                GetProcessMemoryInfo(process.0, &mut memory, size_of::<PROCESS_MEMORY_COUNTERS>() as u32) == 0 { continue; }
            readings.push(ProcessReading { pid: *pid, created: ticks(created), cpu_ticks: ticks(kernel).saturating_add(ticks(user)), working_set: memory.WorkingSetSize as u64 });
        }
        let mut memory: MEMORYSTATUSEX = zeroed();
        memory.dwLength = size_of::<MEMORYSTATUSEX>() as u32;
        let total_memory = if GlobalMemoryStatusEx(&mut memory) != 0 { Some(memory.ullTotalPhys) } else { None };
        Ok(Processes { readings, count: owned.len(), total_memory })
    }
}
