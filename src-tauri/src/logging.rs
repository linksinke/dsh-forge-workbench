use crate::portable::PortablePaths;
use chrono::{DateTime, Local, NaiveDate, SecondsFormat};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

const MAX_EVENT_BYTES: usize = 16 * 1024;
const DEBUG_MINUTES: i64 = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum LogChannel {
    Runtime,
    Audit,
    Safety,
}

impl LogChannel {
    fn name(self) -> &'static str {
        match self {
            Self::Runtime => "runtime",
            Self::Audit => "audit",
            Self::Safety => "safety",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPolicy {
    pub enabled: bool,
    pub retention_days: u16,
    pub max_total_mib: u32,
}

impl ChannelPolicy {
    fn runtime() -> Self {
        Self {
            enabled: true,
            retention_days: 14,
            max_total_mib: 256,
        }
    }

    fn audit() -> Self {
        Self {
            enabled: true,
            retention_days: 90,
            max_total_mib: 128,
        }
    }

    fn safety() -> Self {
        Self {
            enabled: true,
            retention_days: 30,
            max_total_mib: 32,
        }
    }

    fn normalize(&mut self, channel: LogChannel) {
        let (max_days, min_mib, max_mib) = match channel {
            LogChannel::Runtime => (14, 16, 256),
            LogChannel::Audit => (90, 8, 128),
            LogChannel::Safety => (30, 4, 32),
        };
        self.retention_days = self.retention_days.clamp(1, max_days);
        self.max_total_mib = self.max_total_mib.clamp(min_mib, max_mib);
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPolicy {
    pub runtime: ChannelPolicy,
    pub audit: ChannelPolicy,
    pub safety: ChannelPolicy,
}

impl Default for LogPolicy {
    fn default() -> Self {
        Self {
            runtime: ChannelPolicy::runtime(),
            audit: ChannelPolicy::audit(),
            safety: ChannelPolicy::safety(),
        }
    }
}

impl LogPolicy {
    fn normalize(&mut self) {
        self.runtime.normalize(LogChannel::Runtime);
        self.audit.normalize(LogChannel::Audit);
        self.safety.normalize(LogChannel::Safety);
    }

    fn channel(&self, channel: LogChannel) -> &ChannelPolicy {
        match channel {
            LogChannel::Runtime => &self.runtime,
            LogChannel::Audit => &self.audit,
            LogChannel::Safety => &self.safety,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPolicyUpdate {
    pub runtime: ChannelPolicy,
    pub audit: ChannelPolicy,
    pub safety: ChannelPolicy,
    #[serde(default)]
    pub temporary_debug: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelStatus {
    pub enabled: bool,
    pub retention_days: u16,
    pub max_total_mib: u32,
    pub total_bytes: u64,
    pub file_count: u64,
    pub oldest_date: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStatus {
    pub root_dir: PathBuf,
    pub policy: LogPolicy,
    pub runtime: ChannelStatus,
    pub audit: ChannelStatus,
    pub safety: ChannelStatus,
    pub total_bytes: u64,
    pub file_count: u64,
    pub write_failures: u64,
    pub rejected_events: u64,
    pub debug_active: bool,
    pub debug_until: Option<String>,
    pub last_maintenance: Option<String>,
}

struct LogState {
    policy: LogPolicy,
    write_failures: u64,
    rejected_events: u64,
    debug_until: Option<DateTime<Local>>,
    last_maintenance: Option<String>,
}

#[derive(Clone)]
pub struct LogService {
    root: PathBuf,
    policy_path: PathBuf,
    state: Arc<Mutex<LogState>>,
    io_lock: Arc<Mutex<()>>,
}

struct EventSpec {
    channel: LogChannel,
    level: &'static str,
    attrs: &'static [&'static str],
}

impl LogService {
    pub fn new(paths: &PortablePaths) -> Self {
        Self::from_paths(
            paths.data_dir.join("logs"),
            paths.component("config").join("logging-policy.json"),
        )
    }

    fn from_paths(root: PathBuf, policy_path: PathBuf) -> Self {
        let mut policy = read_policy(&policy_path).unwrap_or_default();
        policy.normalize();
        let service = Self {
            root,
            policy_path,
            state: Arc::new(Mutex::new(LogState {
                policy,
                write_failures: 0,
                rejected_events: 0,
                debug_until: None,
                last_maintenance: None,
            })),
            io_lock: Arc::new(Mutex::new(())),
        };
        service.initialize();
        service
    }

    fn initialize(&self) {
        if self.ensure_directories().is_err() {
            self.increment_write_failure();
            return;
        }
        self.repair_partial_files();
        if self.maintain().is_err() {
            self.increment_write_failure();
        }
    }

    fn ensure_directories(&self) -> Result<(), String> {
        for name in ["runtime", "audit", "safety", "archive"] {
            std::fs::create_dir_all(self.root.join(name)).map_err(|error| error.to_string())?;
        }
        if let Some(parent) = self.policy_path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub fn status(&self) -> LogStatus {
        let (policy, write_failures, rejected_events, debug_until, last_maintenance) = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.debug_until.is_some_and(|until| until <= Local::now()) {
                state.debug_until = None;
            }
            (
                state.policy.clone(),
                state.write_failures,
                state.rejected_events,
                state.debug_until,
                state.last_maintenance.clone(),
            )
        };
        let runtime = self.channel_status(LogChannel::Runtime, &policy.runtime);
        let audit = self.channel_status(LogChannel::Audit, &policy.audit);
        let safety = self.channel_status(LogChannel::Safety, &policy.safety);
        LogStatus {
            root_dir: self.root.clone(),
            policy,
            total_bytes: runtime.total_bytes + audit.total_bytes + safety.total_bytes,
            file_count: runtime.file_count + audit.file_count + safety.file_count,
            runtime,
            audit,
            safety,
            write_failures,
            rejected_events,
            debug_active: debug_until.is_some_and(|until| until > Local::now()),
            debug_until: debug_until.map(timestamp),
            last_maintenance,
        }
    }

    pub fn update_policy(&self, update: LogPolicyUpdate) -> Result<LogStatus, String> {
        let mut policy = LogPolicy {
            runtime: update.runtime,
            audit: update.audit,
            safety: update.safety,
        };
        policy.normalize();
        let bytes = serde_json::to_vec_pretty(&policy).map_err(|error| error.to_string())?;
        atomic_write(&self.policy_path, &bytes)?;
        let audit_was_enabled = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .policy
            .audit
            .enabled;
        if audit_was_enabled {
            self.record_policy_change();
        }
        {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.policy = policy.clone();
            if let Some(enabled) = update.temporary_debug {
                state.debug_until =
                    enabled.then(|| Local::now() + chrono::Duration::minutes(DEBUG_MINUTES));
            }
        }
        if !audit_was_enabled && policy.audit.enabled {
            self.record_policy_change();
        }
        self.maintain()?;
        Ok(self.status())
    }

    pub fn cleanup(&self) -> Result<LogStatus, String> {
        self.maintain()?;
        self.record(
            "workbench.log.maintenance.completed",
            "success",
            None,
            BTreeMap::from([("reason", Value::String("manual".into()))]),
        );
        Ok(self.status())
    }

    pub fn record(
        &self,
        event: &str,
        status: &str,
        duration_ms: Option<u64>,
        attrs: BTreeMap<&str, Value>,
    ) {
        if self.try_record(event, status, duration_ms, attrs).is_err() {
            self.increment_rejected_event();
        }
    }

    fn try_record(
        &self,
        event: &str,
        status: &str,
        duration_ms: Option<u64>,
        attrs: BTreeMap<&str, Value>,
    ) -> Result<(), ()> {
        let spec = event_spec(event).ok_or(())?;
        if !matches!(
            status,
            "started"
                | "success"
                | "failed"
                | "timeout"
                | "canceled"
                | "rejected"
                | "rate_limited"
                | "unavailable"
        ) {
            return Err(());
        }
        let policy = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.debug_until.is_some_and(|until| until <= Local::now()) {
                state.debug_until = None;
            }
            if spec.level == "DEBUG" && state.debug_until.is_none() {
                return Ok(());
            }
            state.policy.channel(spec.channel).clone()
        };
        if !policy.enabled {
            return Ok(());
        }
        if let Some(available) = available_disk_bytes(&self.root) {
            if available < 64 * 1024 * 1024
                || (available < 256 * 1024 * 1024 && spec.level == "INFO")
            {
                self.increment_write_failure();
                return Ok(());
            }
        }

        let filtered = attrs
            .into_iter()
            .filter(|(key, value)| spec.attrs.contains(key) && safe_value(value))
            .map(|(key, value)| (key.to_string(), value))
            .collect::<Map<String, Value>>();
        let now = Local::now();
        let id = Uuid::new_v4().simple().to_string();
        let mut entry = Map::new();
        entry.insert("schema_version".into(), Value::from(1));
        entry.insert("ts".into(), Value::String(timestamp(now)));
        entry.insert("level".into(), Value::String(spec.level.into()));
        entry.insert("event".into(), Value::String(event.into()));
        entry.insert(
            "trace_id".into(),
            Value::String(format!("trc_{}", &id[..24])),
        );
        entry.insert(
            "span_id".into(),
            Value::String(format!("spn_{}", &id[24..])),
        );
        entry.insert("component".into(), Value::String("desktop".into()));
        entry.insert(
            "app_version".into(),
            Value::String(env!("CARGO_PKG_VERSION").into()),
        );
        entry.insert("status".into(), Value::String(status.into()));
        if let Some(duration) = duration_ms.filter(|value| *value <= 86_400_000) {
            entry.insert("duration_ms".into(), Value::from(duration));
        }
        entry.insert("attrs".into(), Value::Object(filtered));
        let bytes = serde_json::to_vec(&Value::Object(entry)).map_err(|_| ())?;
        if bytes.len() > MAX_EVENT_BYTES {
            return Err(());
        }
        if self
            .append(spec.channel, &now.format("%Y-%m-%d").to_string(), &bytes)
            .is_err()
        {
            self.increment_write_failure();
        }
        Ok(())
    }

    fn append(&self, channel: LogChannel, date: &str, bytes: &[u8]) -> Result<(), String> {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.ensure_directories()?;
        let max_bytes = max_file_bytes(channel);
        let directory = self.root.join(channel.name());
        let mut selected = None;
        for index in 0..=999u16 {
            let path = directory.join(format!("{}-{date}.{index:03}.jsonl", channel.name()));
            let length = path.metadata().map(|meta| meta.len()).unwrap_or(0);
            if !path.exists() || length.saturating_add(bytes.len() as u64 + 1) <= max_bytes {
                selected = Some(path);
                break;
            }
        }
        let path = selected.ok_or_else(|| "当日日志分片已达到上限".to_string())?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.write_all(b"\n").map_err(|error| error.to_string())?;
        file.flush().map_err(|error| error.to_string())
    }

    fn maintain(&self) -> Result<(), String> {
        let _guard = self
            .io_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.ensure_directories()?;
        let today = Local::now().format("%Y-%m-%d").to_string();
        for channel in [LogChannel::Runtime, LogChannel::Audit, LogChannel::Safety] {
            self.archive_closed_files(channel, &today)?;
        }
        let policy = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .policy
            .clone();
        self.enforce_policy(LogChannel::Runtime, &policy.runtime, &today)?;
        self.enforce_policy(LogChannel::Audit, &policy.audit, &today)?;
        self.enforce_policy(LogChannel::Safety, &policy.safety, &today)?;
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .last_maintenance = Some(timestamp(Local::now()));
        Ok(())
    }

    fn archive_closed_files(&self, channel: LogChannel, today: &str) -> Result<(), String> {
        let directory = self.root.join(channel.name());
        let entries = match std::fs::read_dir(directory) {
            Ok(entries) => entries,
            Err(error) => return Err(error.to_string()),
        };
        for entry in entries.flatten() {
            let source = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.ends_with(".jsonl") || file_date(&name, channel).as_deref() == Some(today) {
                continue;
            }
            let destination = self.root.join("archive").join(format!("{name}.gz"));
            if destination.exists() {
                validate_archive(&destination)?;
                std::fs::remove_file(&source).map_err(|error| error.to_string())?;
                continue;
            }
            let temporary = destination.with_extension("gz.tmp");
            let mut input = File::open(&source).map_err(|error| error.to_string())?;
            let output = File::create(&temporary).map_err(|error| error.to_string())?;
            let mut encoder = GzEncoder::new(output, Compression::default());
            std::io::copy(&mut input, &mut encoder).map_err(|error| error.to_string())?;
            encoder
                .finish()
                .map_err(|error| error.to_string())?
                .sync_all()
                .map_err(|error| error.to_string())?;
            validate_archive(&temporary)?;
            replace_file(&temporary, &destination)?;
            std::fs::remove_file(&source).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    fn enforce_policy(
        &self,
        channel: LogChannel,
        policy: &ChannelPolicy,
        today: &str,
    ) -> Result<(), String> {
        let mut files = self.channel_files(channel);
        let now = Local::now().date_naive();
        for file in &files {
            if file.date.as_deref() == Some(today) && !file.archived {
                continue;
            }
            let expired = file
                .date
                .as_deref()
                .and_then(|value| NaiveDate::parse_from_str(value, "%Y-%m-%d").ok())
                .is_some_and(|date| {
                    now.signed_duration_since(date).num_days() >= policy.retention_days as i64
                });
            if expired {
                let _ = std::fs::remove_file(&file.path);
            }
        }
        files = self.channel_files(channel);
        files.sort_by_key(|file| (file.date.clone(), file.modified));
        let max_bytes = policy.max_total_mib as u64 * 1024 * 1024;
        let mut total = files.iter().map(|file| file.bytes).sum::<u64>();
        for file in files {
            if total <= max_bytes {
                break;
            }
            if file.date.as_deref() == Some(today) && !file.archived {
                continue;
            }
            if std::fs::remove_file(&file.path).is_ok() {
                total = total.saturating_sub(file.bytes);
            }
        }
        Ok(())
    }

    fn channel_status(&self, channel: LogChannel, policy: &ChannelPolicy) -> ChannelStatus {
        let files = self.channel_files(channel);
        ChannelStatus {
            enabled: policy.enabled,
            retention_days: policy.retention_days,
            max_total_mib: policy.max_total_mib,
            total_bytes: files.iter().map(|file| file.bytes).sum(),
            file_count: files.len() as u64,
            oldest_date: files.iter().filter_map(|file| file.date.clone()).min(),
        }
    }

    fn channel_files(&self, channel: LogChannel) -> Vec<LogFile> {
        let mut files = Vec::new();
        collect_files(&self.root.join(channel.name()), channel, false, &mut files);
        collect_files(&self.root.join("archive"), channel, true, &mut files);
        files
    }

    fn repair_partial_files(&self) {
        for channel in [LogChannel::Runtime, LogChannel::Audit, LogChannel::Safety] {
            let directory = self.root.join(channel.name());
            let Ok(entries) = std::fs::read_dir(directory) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
                    continue;
                }
                let Ok(mut bytes) = std::fs::read(&path) else {
                    continue;
                };
                if bytes.is_empty() || bytes.last() == Some(&b'\n') {
                    continue;
                }
                if let Some(position) = bytes.iter().rposition(|byte| *byte == b'\n') {
                    bytes.truncate(position + 1);
                } else {
                    bytes.clear();
                }
                let _ = std::fs::write(path, bytes);
            }
        }
    }

    fn increment_write_failure(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.write_failures = state.write_failures.saturating_add(1);
    }

    fn increment_rejected_event(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.rejected_events = state.rejected_events.saturating_add(1);
    }

    fn record_policy_change(&self) {
        self.record(
            "audit.workbench.log_policy.changed",
            "success",
            None,
            BTreeMap::from([("change_kind", Value::String("policy_update".into()))]),
        );
    }
}

struct LogFile {
    path: PathBuf,
    bytes: u64,
    date: Option<String>,
    modified: std::time::SystemTime,
    archived: bool,
}

fn collect_files(directory: &Path, channel: LogChannel, archived: bool, output: &mut Vec<LogFile>) {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with(&format!("{}-", channel.name())) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        output.push(LogFile {
            path,
            bytes: metadata.len(),
            date: file_date(&name, channel),
            modified: metadata.modified().unwrap_or(std::time::UNIX_EPOCH),
            archived,
        });
    }
}

fn file_date(name: &str, channel: LogChannel) -> Option<String> {
    let prefix = format!("{}-", channel.name());
    let value = name.strip_prefix(&prefix)?.get(..10)?;
    NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?;
    Some(value.to_string())
}

fn max_file_bytes(channel: LogChannel) -> u64 {
    match channel {
        LogChannel::Runtime => 16 * 1024 * 1024,
        LogChannel::Audit => 8 * 1024 * 1024,
        LogChannel::Safety => 4 * 1024 * 1024,
    }
}

fn event_spec(event: &str) -> Option<EventSpec> {
    Some(match event {
        "workbench.app.lifecycle.completed" => EventSpec {
            channel: LogChannel::Runtime,
            level: "INFO",
            attrs: &["launch_kind"],
        },
        "workbench.engine.start.completed" | "workbench.engine.start.failed" => EventSpec {
            channel: LogChannel::Runtime,
            level: "INFO",
            attrs: &["startup_mode", "error_type", "startup_stage", "address_ready_ms", "auth_ready_ms", "carrier_import_ms"],
        },
        "workbench.engine.stop.completed" => EventSpec {
            channel: LogChannel::Runtime,
            level: "INFO",
            attrs: &[],
        },
        "workbench.engine.rpc.completed" => EventSpec {
            channel: LogChannel::Runtime,
            level: "INFO",
            attrs: &["method_id", "error_type"],
        },
        "workbench.engine.status.sampled" => EventSpec {
            channel: LogChannel::Runtime,
            level: "DEBUG",
            attrs: &["connection_state", "startup_stage"],
        },
        "workbench.speech.recognize.completed" => EventSpec {
            channel: LogChannel::Runtime,
            level: "INFO",
            attrs: &[
                "recognizer_kind",
                "language",
                "text_length_bucket",
                "recognition_stage",
                "recognition_code",
                "error_type",
            ],
        },
        "workbench.log.maintenance.completed" => EventSpec {
            channel: LogChannel::Safety,
            level: "WARN",
            attrs: &["reason"],
        },
        "audit.workbench.log_policy.changed" => EventSpec {
            channel: LogChannel::Audit,
            level: "INFO",
            attrs: &["change_kind"],
        },
        _ => return None,
    })
}

fn safe_value(value: &Value) -> bool {
    match value {
        Value::String(value) => {
            value.len() <= 256
                && !value.contains("://")
                && !value.starts_with('/')
                && !value.starts_with("\\\\")
                && !(value.len() > 2
                    && value.as_bytes()[1] == b':'
                    && value.as_bytes()[2].is_ascii_graphic())
                && !["authorization", "cookie", "api_key", "apikey", "token="]
                    .iter()
                    .any(|needle| value.to_ascii_lowercase().contains(needle))
        }
        Value::Number(_) | Value::Bool(_) | Value::Null => true,
        _ => false,
    }
}

fn timestamp(value: DateTime<Local>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, false)
}

#[cfg(windows)]
fn available_disk_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let mut available = 0_u64;
    let result = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (result != 0).then_some(available)
}

#[cfg(not(windows))]
fn available_disk_bytes(_path: &Path) -> Option<u64> {
    None
}

fn read_policy(path: &Path) -> Option<LogPolicy> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "日志策略目录无效".to_string())?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = parent.join(format!(".logging-policy-{}.tmp", Uuid::new_v4().simple()));
    let result = (|| {
        let mut file = File::create(&temporary).map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        replace_file(&temporary, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

#[cfg(windows)]
fn replace_file(source: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let source = source
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let destination = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error().to_string())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(source, destination).map_err(|error| error.to_string())
}

fn validate_archive(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let decoder = GzDecoder::new(file);
    for line in BufReader::new(decoder).lines() {
        let line = line.map_err(|error| error.to_string())?;
        serde_json::from_str::<Value>(&line).map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn safe_error_type(error: &str) -> &'static str {
    if error.contains("超时") {
        "engine_timeout"
    } else if error.contains("未启动") || error.contains("连接") {
        "engine_unavailable"
    } else if error.contains("HTTP") || error.contains("协议") || error.contains("响应") {
        "engine_protocol"
    } else if error.contains("未开放") || error.contains("无效") {
        "validation_failed"
    } else {
        "internal"
    }
}

pub fn text_length_bucket(length: usize) -> &'static str {
    match length {
        0 => "0",
        1..=16 => "1_16",
        17..=64 => "17_64",
        65..=256 => "65_256",
        _ => "257_plus",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn service() -> (LogService, PathBuf) {
        let root = std::env::temp_dir().join(format!("forge-log-test-{}", Uuid::new_v4()));
        let service =
            LogService::from_paths(root.join("logs"), root.join("app/logging-policy.json"));
        (service, root)
    }

    #[test]
    fn unknown_events_are_rejected_and_unknown_fields_are_dropped() {
        let (service, root) = service();
        service.record("unknown.event", "success", None, BTreeMap::new());
        service.record(
            "workbench.app.lifecycle.completed",
            "success",
            Some(4),
            BTreeMap::from([
                ("launch_kind", Value::String("desktop".into())),
                ("prompt", Value::String("SENSITIVE_CANARY".into())),
            ]),
        );
        let files = service.channel_files(LogChannel::Runtime);
        assert_eq!(files.len(), 1);
        let content = std::fs::read_to_string(&files[0].path).unwrap();
        assert!(content.contains("launch_kind"));
        assert!(!content.contains("SENSITIVE_CANARY"));
        assert_eq!(service.status().rejected_events, 1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn suspicious_paths_and_credentials_never_reach_disk() {
        let (service, root) = service();
        service.record(
            "workbench.engine.rpc.completed",
            "failed",
            None,
            BTreeMap::from([
                (
                    "method_id",
                    Value::String("C:\\Users\\sample\\secret.txt".into()),
                ),
                (
                    "error_type",
                    Value::String("Authorization: Bearer canary".into()),
                ),
            ]),
        );
        let content =
            std::fs::read_to_string(&service.channel_files(LogChannel::Runtime)[0].path).unwrap();
        assert!(!content.contains("Users"));
        assert!(!content.contains("Bearer"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn policy_is_clamped_and_debug_is_transient() {
        let (service, root) = service();
        let status = service
            .update_policy(LogPolicyUpdate {
                runtime: ChannelPolicy {
                    enabled: true,
                    retention_days: 999,
                    max_total_mib: 9999,
                },
                audit: ChannelPolicy {
                    enabled: true,
                    retention_days: 0,
                    max_total_mib: 1,
                },
                safety: ChannelPolicy {
                    enabled: false,
                    retention_days: 0,
                    max_total_mib: 1,
                },
                temporary_debug: Some(true),
            })
            .unwrap();
        assert_eq!(status.policy.runtime.retention_days, 14);
        assert_eq!(status.policy.audit.retention_days, 1);
        assert_eq!(status.policy.safety.max_total_mib, 4);
        assert!(status.debug_active);
        let restarted =
            LogService::from_paths(root.join("logs"), root.join("app/logging-policy.json"));
        assert!(!restarted.status().debug_active);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn debug_events_only_write_inside_temporary_window() {
        let (service, root) = service();
        service.record(
            "workbench.engine.status.sampled",
            "success",
            None,
            BTreeMap::from([("connection_state", Value::String("running".into()))]),
        );
        assert!(service.channel_files(LogChannel::Runtime).is_empty());
        let defaults = LogPolicy::default();
        service
            .update_policy(LogPolicyUpdate {
                runtime: defaults.runtime,
                audit: defaults.audit,
                safety: defaults.safety,
                temporary_debug: Some(true),
            })
            .unwrap();
        service.record(
            "workbench.engine.status.sampled",
            "success",
            None,
            BTreeMap::from([("connection_state", Value::String("running".into()))]),
        );
        let content =
            std::fs::read_to_string(&service.channel_files(LogChannel::Runtime)[0].path).unwrap();
        assert!(content.contains("\"level\":\"DEBUG\""));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn partial_tail_is_removed_on_startup() {
        let (service, root) = service();
        let today = Local::now().format("%Y-%m-%d");
        let path = service
            .root
            .join(format!("runtime/runtime-{today}.000.jsonl"));
        std::fs::write(&path, b"{\"valid\":true}\n{\"partial\"").unwrap();
        let restarted =
            LogService::from_paths(root.join("logs"), root.join("app/logging-policy.json"));
        assert_eq!(std::fs::read_to_string(path).unwrap(), "{\"valid\":true}\n");
        drop(restarted);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_writes_remain_complete_json_lines() {
        let (service, root) = service();
        let workers = (0..8)
            .map(|_| {
                let logs = service.clone();
                std::thread::spawn(move || {
                    for _ in 0..50 {
                        logs.record(
                            "workbench.app.lifecycle.completed",
                            "success",
                            None,
                            BTreeMap::from([("launch_kind", Value::String("desktop".into()))]),
                        );
                    }
                })
            })
            .collect::<Vec<_>>();
        for worker in workers {
            worker.join().unwrap();
        }
        let mut count = 0;
        for file in service.channel_files(LogChannel::Runtime) {
            for line in BufReader::new(File::open(file.path).unwrap()).lines() {
                serde_json::from_str::<Value>(&line.unwrap()).unwrap();
                count += 1;
            }
        }
        assert_eq!(count, 400);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn closed_day_files_are_validated_and_compressed() {
        let (service, root) = service();
        let day = (Local::now().date_naive() - chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        let source = service
            .root
            .join(format!("runtime/runtime-{day}.000.jsonl"));
        std::fs::write(&source, b"{\"schema_version\":1}\n").unwrap();
        service.cleanup().unwrap();
        let archive = service
            .root
            .join(format!("archive/runtime-{day}.000.jsonl.gz"));
        assert!(!source.exists());
        assert!(archive.is_file());
        validate_archive(&archive).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
