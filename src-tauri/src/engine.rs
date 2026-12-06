use crate::portable::PortablePaths;
use crate::process_owner::{configure_child, ProcessOwner};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, oneshot, watch, Mutex};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use url::Url;

const EVENTS_STREAM: &str = "forge-native-events";
const MAX_RPC_BYTES: usize = 16 * 1024 * 1024;

const RPC_METHODS: &[&str] = &[
    "pluginInventory/list",
    "skills/list",
    "session/list",
    "session/search",
    "session/create",
    "session/selectModel",
    "session/modelCatalog",
    "session/initializeDefaultModel",
    "session/rename",
    "session/fork",
    "session/prompt",
    "session/updateQueue",
    "session/cancel",
    "session/events",
    "session/page",
    "session/state",
    "session/wait",
    "session/projections",
    "settings/describe",
    "settings/update",
    "settings/replace",
    "settings/mutate",
    "schedule/catalog",
    "schedule/create",
    "credentials/describe",
    "credentials/set",
    "credentials/unset",
    "$events/result",
    "workspace/create",
    "workspace/initializeDefault",
    "workspace/rename",
    "workspace/insertBefore",
    "workspace/insertSessionBefore",
    "workspace/archiveSession",
    "workspace/unarchiveSession",
    "workspace/pinSession",
    "workspace/unpinSession",
    "pluginManager/listPlugins",
    "pluginManager/listBundles",
    "pluginManager/readBundleDetail",
    "pluginManager/listVersionExemptions",
    "pluginManager/registries",
    "pluginManager/inspect",
    "pluginManager/listVersions",
    "pluginManager/setPluginEnabled",
    "pluginManager/setBundleEnabled",
    "pluginManager/installBundle",
    "pluginManager/waitForInstall",
    "pluginManager/cancelInstall",
    "pluginManager/removeBundle",
    "pluginManager/updateBundle",
    "mcpManager/probe",
    "mcpManager/restart",
    "connectors/setServerEnabled",
];
const STREAM_METHODS: &[&str] = &[
    "$events",
    "session/follow",
    "session/control",
    "session/observeState",
    "session/observeEvent",
    "session/observeProjections",
    "workspace/follow",
    "mcpManager/watch",
    "connectors/watchServers",
];

pub(crate) fn safe_rpc_method_id(method: &str) -> &'static str {
    RPC_METHODS
        .iter()
        .copied()
        .find(|candidate| *candidate == method)
        .unwrap_or("rejected")
}

struct Subscription {
    method: String,
    channel: Channel<Value>,
}

#[derive(Default)]
struct EngineInner {
    startup_ready: Option<oneshot::Receiver<(String, String)>>,
    address_ready_ms: Option<u64>,
    auth_ready_ms: Option<u64>,
    carrier_import_ms: Option<u64>,
    child: Option<tokio::process::Child>,
    owner: Option<ProcessOwner>,
    origin: Option<String>,
    launch_token: Option<String>,
    cookie: Option<String>,
    sender: Option<mpsc::Sender<Value>>,
    subscriptions: HashMap<String, Subscription>,
    events_ready: Option<Value>,
    pending_events: HashMap<String, Value>,
    generation: u64,
    last_error: Option<String>,
    starting: bool,
    startup_started_at: Option<Instant>,
    startup_stage: Option<String>,
    last_startup_ms: Option<u64>,
}

#[derive(Clone)]
pub struct Engine {
    stop_signal: watch::Sender<u64>,
    inner: Arc<Mutex<EngineInner>>,
    lifecycle: Arc<Mutex<()>>,
    client: reqwest::Client,
    paths: PortablePaths,
}

impl Engine {
    pub fn new(paths: PortablePaths) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            stop_signal: watch::channel(0).0,
            inner: Arc::new(Mutex::new(EngineInner::default())),
            lifecycle: Arc::new(Mutex::new(())),
            client,
            paths,
        })
    }

    pub async fn status(&self) -> Value {
        let mut inner = self.inner.lock().await;
        let exited = inner
            .child
            .as_mut()
            .and_then(|child| child.try_wait().ok().flatten());
        if let Some(exit) = exited {
            inner.child = None;
            inner.startup_ready = None;
            inner.origin = None;
            inner.launch_token = None;
            inner.owner = None;
            inner.sender = None;
            inner.cookie = None;
            inner.events_ready = None;
            inner.last_error = Some(format!("引擎进程已退出 {exit}"));
        }
        let connected = inner.sender.is_some() && inner.events_ready.is_some();
        let startup_elapsed_ms = inner
            .startup_started_at
            .map(|started| started.elapsed().as_millis() as u64);
        let message = inner.starting.then(|| {
            format!(
                "{}（{} 秒）",
                inner.startup_stage.as_deref().unwrap_or("正在启动引擎"),
                startup_elapsed_ms.unwrap_or_default() / 1000
            )
        });
        json!({
            "status": if inner.starting { "starting" } else if connected { "running" } else if inner.last_error.is_some() { "error" } else { "stopped" },
            "connected": connected,
            "pid": inner.child.as_ref().and_then(|child| child.id()),
            "generation": inner.generation,
            "lastError": inner.last_error,
            "message": message,
            "startupStage": inner.startup_stage,
            "startupElapsedMs": startup_elapsed_ms,
            "lastStartupMs": inner.last_startup_ms,
            "addressReadyMs": inner.address_ready_ms,
            "authReadyMs": inner.auth_ready_ms,
            "carrierImportMs": inner.carrier_import_ms,
            "version": "0.2.3-alpha.3",
            "nodeReady": self.paths.node().is_file(),
            "engineReady": self.paths.engine_entry().is_file()
        })
    }

    pub async fn start(&self) -> Result<Value, String> {
        let joined_start = self.inner.lock().await.starting;
        let _lifecycle = self.lifecycle.lock().await;
        if self.status().await["connected"] == true {
            return Ok(self.status().await);
        }
        if joined_start {
            return Err(self.inner.lock().await.last_error.clone().unwrap_or_else(|| "引擎启动尚未完成，请重试连接".into()));
        }
        {
            let mut inner = self.inner.lock().await;
            inner.starting = true;
            inner.startup_started_at = Some(Instant::now());
            inner.startup_stage = Some("正在检查便携运行时".into());
            inner.last_error = None;
        }
        let mut stop_signal = self.stop_signal.subscribe();
        let result = tokio::select! {
            result = self.start_inner() => result,
            _ = stop_signal.changed() => Err("引擎启动已取消".into()),
        };
        {
            let mut inner = self.inner.lock().await;
            inner.starting = false;
            inner.last_startup_ms = inner
                .startup_started_at
                .take()
                .map(|started| started.elapsed().as_millis() as u64);
            inner.startup_stage = Some(if result.is_ok() {
                "引擎已连接".into()
            } else {
                format!("{}：启动失败", inner.startup_stage.as_deref().unwrap_or("引擎"))
            });
            if let Err(error) = &result {
                inner.last_error = Some(error.clone());
            }
        }
        result?;
        Ok(self.status().await)
    }

    async fn start_inner(&self) -> Result<(), String> {
        let needs_spawn = self.inner.lock().await.child.is_none();
        if needs_spawn {
            self.spawn_host().await?;
        }
        self.wait_host().await?;
        self.connect_peer().await
    }

    async fn set_startup_stage(&self, stage: &str) {
        let mut inner = self.inner.lock().await;
        if inner.starting {
            inner.startup_stage = Some(stage.into());
        }
    }

    async fn spawn_host(&self) -> Result<(), String> {
        if !self.paths.node().is_file() {
            return Err("缺少便携 Node，请检查发行清单中的 Node 组件".into());
        }
        if !self.paths.engine_entry().is_file() {
            return Err("缺少官方 Harness 运行时，请检查发行清单中的引擎组件".into());
        }
        // 场景目录已通过 workspace/create 注册。默认补丁只影响首次空账户，
        // 但会让当前固定版本在启动时重复扫描插件，因此不再放在热路径中。
        let mut patches = Vec::new();
        if let Some(patch) = std::env::var_os("DSH_FORGE_ENGINE_PATCH") {
            let patch =
                dunce::canonicalize(patch).map_err(|e| format!("引擎配置补丁不可用 {e}"))?;
            if !patch.is_file() || !patch.starts_with(&self.paths.data_dir) {
                return Err("引擎配置补丁必须位于当前便携数据目录".into());
            }
            patches.push(patch);
        }
        self.set_startup_stage("正在启动官方引擎进程").await;
        self.inner.lock().await.carrier_import_ms = None;
        let mut command = tokio::process::Command::new(self.paths.node());
        command
            .arg(crate::factory_presets::launcher(&self.paths)?)
            .args(web_arguments(&patches))
            .env("DSH_FORGE_ROOT", &self.paths.root)
            .env("DSH_HOME", &self.paths.engine_home)
            .env("DSH_FORGE_SKILL_PROVIDER", self.paths.component("engine").join("node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js"))
            .env("DSH_FORGE_REPORT_SKILLS", crate::factory_presets::bundle_path(&self.paths).join("skills"))
            .env("NO_COLOR", "1")
            .current_dir(&self.paths.workspace_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_child(&mut command, &self.paths);
        let mut child = command.spawn().map_err(|e| format!("无法启动引擎 {e}"))?;
        let owner = match ProcessOwner::attach(&child) {
            Ok(owner) => owner,
            Err(error) => {
                let _ = child.kill().await;
                return Err(error);
            }
        };
        let stdout = child.stdout.take().ok_or("无法读取引擎启动输出")?;
        let stderr = child.stderr.take().ok_or("无法读取引擎诊断输出")?;
        let (ready_sender, ready_receiver) = oneshot::channel::<(String, String)>();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut ready_sender = Some(ready_sender);
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(address) = parse_startup_url(&line) {
                    if let Some(sender) = ready_sender.take() {
                        let _ = sender.send(address);
                    }
                }
                // Startup output may carry credentials. It is never forwarded or logged.
            }
        });
        let diagnostic_inner = self.inner.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(elapsed) = parse_import_milestone(&line) {
                    let mut inner = diagnostic_inner.lock().await;
                    inner.carrier_import_ms = Some(elapsed);
                    if inner.starting && inner.origin.is_none() {
                        inner.startup_stage = Some("官方模块已加载，正在初始化引擎配置与插件".into());
                    }
                }
                // All other stderr remains private and is discarded.
            }
        });
        {
            let mut inner = self.inner.lock().await;
            inner.child = Some(child);
            inner.owner = Some(owner);
            inner.startup_ready = Some(ready_receiver);
            inner.address_ready_ms = None;
            inner.auth_ready_ms = None;
            inner.last_error = None;
        }
        Ok(())
    }

    async fn wait_host(&self) -> Result<(), String> {
        let mut receiver = {
            let mut inner = self.inner.lock().await;
            if inner.origin.is_some() && inner.launch_token.is_some() { return Ok(()); }
            inner.startup_ready.take().ok_or("引擎启动地址通道不可用，请重新启动引擎")?
        };
        self.set_startup_stage("正在等待引擎发布本机地址").await;
        match tokio::time::timeout(Duration::from_secs(120), &mut receiver).await {
            Ok(Ok((origin, token))) => {
                let mut inner = self.inner.lock().await;
                inner.origin = Some(origin);
                inner.launch_token = Some(token);
                inner.address_ready_ms = inner.startup_started_at.map(|at| at.elapsed().as_millis() as u64);
                Ok(())
            }
            Ok(Err(_)) => Err("引擎在发布地址前退出，请查看日志与存储中的启动诊断".into()),
            Err(_) => {
                // Keep the owned process and address channel alive: retry attaches to this launch.
                self.inner.lock().await.startup_ready = Some(receiver);
                Err("引擎冷启动等待超时（120 秒），已保留启动进程；点击启动继续连接，可在日志与存储查看诊断".into())
            }
        }
    }

    async fn connect_peer(&self) -> Result<(), String> {
        self.set_startup_stage("正在认证本机引擎").await;
        let (origin, token) = {
            let inner = self.inner.lock().await;
            (
                inner.origin.clone().ok_or("引擎地址尚未就绪")?,
                inner.launch_token.clone().ok_or("引擎认证尚未就绪")?,
            )
        };
        let mut connect_url =
            Url::parse(&format!("{origin}/connect")).map_err(|_| "引擎连接地址无效")?;
        connect_url
            .query_pairs_mut()
            .append_pair("token", &token)
            .append_pair("interactions", "answer");
        let response = self
            .client
            .get(connect_url)
            .send()
            .await
            .map_err(|_| "引擎认证请求失败")?;
        if response.status() != reqwest::StatusCode::FOUND {
            return Err(format!("引擎认证失败 HTTP {}", response.status().as_u16()));
        }
        let cookie = response
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .filter_map(|value| value.split(';').next())
            .collect::<Vec<_>>()
            .join("; ");
        if cookie.is_empty() {
            return Err("引擎认证未返回 peer cookie".into());
        }
        {
            let mut inner = self.inner.lock().await;
            inner.auth_ready_ms = inner.startup_started_at.map(|at| at.elapsed().as_millis() as u64);
        }
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or("引擎认证未返回 mux 位置")?;
        let mut websocket_url = Url::parse(&format!("{origin}/"))
            .map_err(|_| "引擎地址无效")?
            .join(location)
            .map_err(|_| "引擎 mux 地址无效")?;
        if websocket_url.origin() != Url::parse(&origin).map_err(|_| "引擎地址无效")?.origin()
            || websocket_url.path() != "/api/remote.mux"
        {
            return Err("引擎 mux 位置超出本机受信地址".into());
        }
        websocket_url
            .set_scheme("ws")
            .map_err(|_| "无法建立 WebSocket 地址")?;
        let mut request = websocket_url
            .as_str()
            .into_client_request()
            .map_err(|_| "无法建立 mux 请求")?;
        request
            .headers_mut()
            .insert("cookie", cookie.parse().map_err(|_| "peer cookie 无效")?);
        let (socket, _) = tokio::time::timeout(
            Duration::from_secs(15),
            tokio_tungstenite::connect_async(request),
        )
        .await
        .map_err(|_| "连接引擎事件流超时")?
        .map_err(|_| "连接引擎事件流失败")?;
        self.set_startup_stage("正在等待引擎事件流").await;
        let (sender, mut outgoing) = mpsc::channel::<Value>(128);
        let (ready_sender, ready_receiver) = oneshot::channel::<()>();
        let generation = {
            let mut inner = self.inner.lock().await;
            inner.generation += 1;
            inner.cookie = Some(cookie);
            inner.sender = Some(sender.clone());
            inner.events_ready = None;
            inner.pending_events.clear();
            inner.last_error = None;
            inner.generation
        };
        let engine = self.clone();
        tokio::spawn(async move {
            let (mut writer, mut reader) = socket.split();
            let mut ready_sender = Some(ready_sender);
            loop {
                tokio::select! {
                    outbound = outgoing.recv() => {
                        let Some(frame) = outbound else { break };
                        if writer.send(Message::Text(frame.to_string().into())).await.is_err() { break; }
                    }
                    incoming = reader.next() => {
                        match incoming {
                            Some(Ok(Message::Text(text))) => {
                                if text.len() > MAX_RPC_BYTES { break; }
                                let Ok(frame) = serde_json::from_str::<Value>(&text) else { break };
                                if engine.receive_frame(frame, generation).await {
                                    if let Some(ready) = ready_sender.take() { let _ = ready.send(()); }
                                }
                            }
                            Some(Ok(Message::Ping(payload))) => { if writer.send(Message::Pong(payload)).await.is_err() { break; } }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                            _ => {}
                        }
                    }
                }
            }
            let _ = writer.close().await;
            engine.disconnected(generation).await;
        });
        sender.send(json!({"type":"open","streamId":EVENTS_STREAM,"endpoint":"$events","payload":{"args":{}}}))
            .await.map_err(|_| "引擎事件流已断开")?;
        sender
            .send(json!({"type":"end","streamId":EVENTS_STREAM}))
            .await
            .map_err(|_| "引擎事件流已断开")?;
        tokio::time::timeout(Duration::from_secs(15), ready_receiver)
            .await
            .map_err(|_| "等待引擎事件代际超时")?
            .map_err(|_| "引擎事件流未就绪")?;
        self.set_startup_stage("引擎已连接").await;
        Ok(())
    }

    async fn receive_frame(&self, frame: Value, generation: u64) -> bool {
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return false;
        }
        let Some(stream_id) = frame["streamId"].as_str() else {
            return false;
        };
        if stream_id == EVENTS_STREAM {
            let value = &frame["value"];
            let ready = frame["type"] == "item"
                && value["type"] == "ready"
                && value["clientId"].is_string();
            if ready {
                inner.events_ready = Some(value.clone());
            }
            if value["type"] == "waterfall" {
                if let Some(event_id) = value["eventId"].as_str() {
                    inner
                        .pending_events
                        .insert(event_id.to_owned(), value.clone());
                }
            }
            if value["type"] == "cancel" {
                if let Some(event_id) = value["eventId"].as_str() {
                    inner.pending_events.remove(event_id);
                }
            }
            for (id, subscription) in &inner.subscriptions {
                if subscription.method == "$events" {
                    let mut delivered = frame.clone();
                    delivered["streamId"] = json!(id);
                    let _ = subscription.channel.send(delivered);
                }
            }
            return ready;
        }
        if let Some(subscription) = inner.subscriptions.get(stream_id) {
            let _ = subscription.channel.send(frame.clone());
        }
        if frame["type"] == "end" || frame["type"] == "error" {
            inner.subscriptions.remove(stream_id);
        }
        false
    }

    async fn disconnected(&self, generation: u64) {
        let mut inner = self.inner.lock().await;
        if inner.generation != generation {
            return;
        }
        inner.sender = None;
        inner.cookie = None;
        inner.events_ready = None;
        inner.pending_events.clear();
        inner.last_error = Some("引擎事件流已断开，请重新连接".into());
        for (id, subscription) in inner.subscriptions.drain() {
            let _ = subscription.channel.send(json!({"type":"error","streamId":id,"error":{"code":"forge/disconnected","message":"引擎连接已断开","details":{"generation":generation}}}));
        }
    }

    pub async fn rpc(&self, method: &str, args: Value) -> Result<Value, String> {
        if !RPC_METHODS.contains(&method) {
            return Err(format!("当前原生适配器未开放方法 {method}"));
        }
        if !args.is_object() {
            return Err("RPC args 必须为对象".into());
        }
        if serde_json::to_vec(&args).map_err(|e| e.to_string())?.len() > MAX_RPC_BYTES {
            return Err("RPC 参数过大".into());
        }
        let (origin, cookie, generation) = {
            let inner = self.inner.lock().await;
            if inner.events_ready.is_none() {
                return Err("引擎未连接".into());
            }
            if method == "$events/result" {
                if args["clientId"] != inner.events_ready.as_ref().unwrap()["clientId"] {
                    return Err("审批卡片属于已失效的连接代际".into());
                }
                let event_id = args["eventId"].as_str().ok_or("审批 eventId 无效")?;
                if !inner.pending_events.contains_key(event_id) {
                    return Err("审批已完成或撤销".into());
                }
            }
            (
                inner.origin.clone().ok_or("引擎未启动")?,
                inner.cookie.clone().ok_or("引擎未认证")?,
                inner.generation,
            )
        };
        let rpc_id = uuid::Uuid::new_v4().to_string();
        let mut response = self.client.post(format!("{origin}/api/{method}"))
            .header(reqwest::header::COOKIE, cookie)
            .json(&json!({"type":"client-request","rpcId":rpc_id,"method":method,"payload":{"args":args}}))
            .send().await.map_err(|_| "引擎 RPC 传输失败，请检查连接状态")?;
        if !response.status().is_success() {
            return Err(format!("引擎 RPC HTTP {}", response.status().as_u16()));
        }
        if !response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .starts_with("application/json")
        {
            return Err("当前原生适配器仅支持 JSON RPC 响应".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "引擎 RPC 响应读取失败")?
        {
            if bytes.len() + chunk.len() > MAX_RPC_BYTES {
                return Err("引擎响应超过 16 MiB".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| "引擎响应不是有效 JSON")?;
        if body["type"] != "server-response" || body["rpcId"] != rpc_id {
            return Err("引擎 RPC 响应关联无效".into());
        }
        if self.inner.lock().await.generation != generation {
            return Err("引擎连接代际已变化，请刷新状态".into());
        }
        if body["result"]["ok"] != true {
            let code = body["result"]["error"]["code"]
                .as_str()
                .unwrap_or("engine/error");
            let message = body["result"]["error"]["message"]
                .as_str()
                .unwrap_or("引擎操作失败");
            return Err(format!("{code} {message}"));
        }
        if method == "$events/result" {
            if let Some(event_id) = args["eventId"].as_str() {
                self.inner.lock().await.pending_events.remove(event_id);
            }
        }
        Ok(body["result"]["value"].clone())
    }

    /// 只允许固定余额插件路由，并通过现有引擎认证读取；不暴露通用HTTP代理。
    pub async fn balance_plugin(&self) -> Option<Value> {
        let (origin, cookie, generation) = {
            let inner = self.inner.lock().await;
            if inner.events_ready.is_none() { return None; }
            (inner.origin.clone()?, inner.cookie.clone()?, inner.generation)
        };
        let mut response = self.client.get(format!("{origin}/plugins/deepseek-balance/balance"))
            .header(reqwest::header::COOKIE, cookie).timeout(Duration::from_secs(4)).send().await.ok()?;
        if !response.status().is_success() { return None; }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 64 * 1024 { return None; }
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&bytes).ok()?;
        if body["ok"] != true || self.inner.lock().await.generation != generation { return None; }
        let currency = body["currency"].as_str()?;
        if currency.len() != 3 || !currency.bytes().all(|value| value.is_ascii_uppercase()) { return None; }
        let amount = |name: &str| -> Option<String> {
            let raw = match &body[name] { Value::String(value) => value.clone(), Value::Number(value) => value.to_string(), _ => return None };
            let digits = raw.strip_prefix('-').unwrap_or(&raw);
            let mut parts = digits.split('.');
            let whole = parts.next()?;
            if whole.is_empty() || !whole.bytes().all(|value| value.is_ascii_digit()) || raw.len() > 99 { return None; }
            if let Some(fraction) = parts.next() { if fraction.is_empty() || !fraction.bytes().all(|value| value.is_ascii_digit()) { return None; } }
            if parts.next().is_some() { return None; }
            Some(raw)
        };
        Some(json!({"provider":"DeepSeek","status":"ready","source":"plugin","checkedAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64,
            "available":body["isAvailable"].as_bool()?,"balances":[{"currency":currency,"total":amount("total")?,"granted":amount("granted")?,"toppedUp":amount("toppedUp")?}]}))
    }

    pub async fn console_cookie(&self) -> Result<(Url, tauri::webview::Cookie<'static>), String> {
        let (origin, token) = {
            let inner = self.inner.lock().await;
            if inner.events_ready.is_none() {
                return Err("请先启动官方引擎".into());
            }
            (
                inner.origin.clone().ok_or("引擎地址未就绪")?,
                inner.launch_token.clone().ok_or("引擎认证未就绪")?,
            )
        };
        let origin_url = Url::parse(&origin).map_err(|_| "引擎地址无效")?;
        let mut login = origin_url.clone();
        login.query_pairs_mut().append_pair("token", &token);
        let response = self
            .client
            .get(login)
            .send()
            .await
            .map_err(|_| "官方控制台认证失败")?;
        if response.status() != reqwest::StatusCode::SEE_OTHER {
            return Err("官方控制台未返回登录重定向".into());
        }
        if response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|header| header.to_str().ok())
            != Some("./")
        {
            return Err("官方控制台登录跳转无效".into());
        }
        let raw = response
            .headers()
            .get(reqwest::header::SET_COOKIE)
            .and_then(|header| header.to_str().ok())
            .ok_or("官方控制台未返回认证 cookie")?;
        let mut cookie = tauri::webview::Cookie::parse(raw.to_owned())
            .map_err(|_| "官方控制台 cookie 无效")?
            .into_owned();
        cookie.set_domain("127.0.0.1");
        cookie.set_path("/");
        cookie.set_http_only(true);
        Ok((origin_url, cookie))
    }

    pub async fn subscribe(
        &self,
        method: String,
        args: Value,
        channel: Channel<Value>,
    ) -> Result<String, String> {
        if !STREAM_METHODS.contains(&method.as_str()) || !args.is_object() {
            return Err("未开放的订阅方法或参数无效".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let sender = {
            let mut inner = self.inner.lock().await;
            let sender = inner.sender.clone().ok_or("引擎未连接")?;
            if method == "$events" {
                if let Some(ready) = &inner.events_ready {
                    channel
                        .send(json!({"type":"item","streamId":id,"value":ready}))
                        .map_err(|_| "事件通道已关闭")?;
                }
                for event in inner.pending_events.values() {
                    channel
                        .send(json!({"type":"item","streamId":id,"value":event}))
                        .map_err(|_| "事件通道已关闭")?;
                }
            }
            inner.subscriptions.insert(
                id.clone(),
                Subscription {
                    method: method.clone(),
                    channel,
                },
            );
            sender
        };
        if method != "$events" {
            if sender
                .send(
                    json!({"type":"open","streamId":id,"endpoint":method,"payload":{"args":args}}),
                )
                .await
                .is_err()
                || sender
                    .send(json!({"type":"end","streamId":id}))
                    .await
                    .is_err()
            {
                self.inner.lock().await.subscriptions.remove(&id);
                return Err("引擎事件流已断开".into());
            }
        }
        Ok(id)
    }

    pub async fn unsubscribe(&self, subscription_id: &str) -> Result<(), String> {
        let (removed, sender) = {
            let mut inner = self.inner.lock().await;
            (
                inner.subscriptions.remove(subscription_id),
                inner.sender.clone(),
            )
        };
        if let Some(subscription) = removed {
            if subscription.method != "$events" {
                if let Some(sender) = sender {
                    let _ = sender
                        .send(json!({"type":"cancel","streamId":subscription_id}))
                        .await;
                }
            }
        }
        Ok(())
    }

    pub async fn stop(&self) -> Result<Value, String> {
        // Wake cold-start/auth waits before acquiring their lifecycle lock.
        self.stop_signal.send_modify(|generation| *generation = generation.wrapping_add(1));
        let _lifecycle = self.lifecycle.lock().await;
        self.stop_inner().await;
        Ok(self.status().await)
    }

    async fn stop_inner(&self) {
        let mut inner = self.inner.lock().await;
        inner.generation += 1;
        inner.sender = None;
        inner.cookie = None;
        inner.origin = None;
        inner.launch_token = None;
        inner.startup_ready = None;
        inner.events_ready = None;
        inner.pending_events.clear();
        inner.subscriptions.clear();
        // Closing the Windows Job Object terminates only this application's process tree.
        inner.owner = None;
        if let Some(mut child) = inner.child.take() {
            let _ = child.kill().await;
        }
        inner.last_error = None;
    }
}

fn parse_import_milestone(line: &str) -> Option<u64> {
    line.strip_prefix("FORGE_ENGINE_IMPORT_MS ")?.parse::<u64>().ok().filter(|value| *value <= 1_200_000)
}

fn web_arguments(patches: &[PathBuf]) -> Vec<OsString> {
    let mut arguments = vec![OsString::from("--profile"), OsString::from("web")];
    // Launcher flags must precede the first flag owned by the web profile.
    for patch in patches {
        arguments.push(OsString::from("--patch"));
        arguments.push(patch.as_os_str().to_owned());
    }
    arguments.extend(["--host", "127.0.0.1", "--port", "0", "--no-open"].map(OsString::from));
    arguments
}

fn parse_startup_url(line: &str) -> Option<(String, String)> {
    let (_, raw_url) = line.split_once("dsh web: ")?;
    let url = Url::parse(raw_url.trim()).ok()?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
    {
        return None;
    }
    let token = url
        .query_pairs()
        .find(|(key, _)| key == "token")?
        .1
        .into_owned();
    if token.is_empty() {
        return None;
    }
    Some((url.origin().ascii_serialization(), token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_arguments_only_add_explicit_launcher_patches() {
        let forge_patch = PathBuf::from(r"D:\便携数据\forge patch.yml");
        let user_patch = PathBuf::from(r"D:\便携数据\user patch.yml");
        assert_eq!(
            web_arguments(&[forge_patch, user_patch]),
            [
                "--profile",
                "web",
                "--patch",
                r"D:\便携数据\forge patch.yml",
                "--patch",
                r"D:\便携数据\user patch.yml",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--no-open",
            ]
            .map(OsString::from)
        );
        assert_eq!(
            web_arguments(&[]),
            [
                "--profile",
                "web",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--no-open"
            ]
            .map(OsString::from)
        );
    }

    #[test]
    fn startup_parser_restricts_authority_and_extracts_private_token() {
        assert_eq!(
            parse_startup_url("dsh web: http://127.0.0.1:3456/?token=private"),
            Some(("http://127.0.0.1:3456".into(), "private".into()))
        );
        assert!(parse_startup_url("dsh web: http://evil.example/?token=private").is_none());
        assert!(parse_startup_url("dsh web: opening the default browser").is_none());
    }

    #[test]
    fn startup_import_milestone_accepts_only_bounded_numeric_payload() {
        assert_eq!(parse_import_milestone("FORGE_ENGINE_IMPORT_MS 1234"), Some(1234));
        for text in ["FORGE_ENGINE_IMPORT_MS -1", "FORGE_ENGINE_IMPORT_MS 1200001", "FORGE_ENGINE_IMPORT_MS token=private", "official warning", "FORGE_ENGINE_IMPORT_MS 12 extra"] {
            assert_eq!(parse_import_milestone(text), None);
        }
    }

    #[tokio::test]
    #[ignore = "requires the staged official portable runtime and an explicit test root"]
    async fn portable_runtime_connects_rpc_and_stream_without_model_credentials() {
        let root = std::env::var_os("DSH_FORGE_TEST_ROOT").expect("set DSH_FORGE_TEST_ROOT");
        let paths = PortablePaths::create(root.into()).unwrap();
        let engine = Engine::new(paths).unwrap();
        let validation = async {
            assert_eq!(engine.start().await?["connected"], true);
            let sessions = engine.rpc("session/list", json!({"_request":{}})).await?;
            assert!(sessions["items"].is_array());
            let inventory = engine.rpc("pluginInventory/list", json!({})).await?;
            assert!(inventory["entries"].is_array());
            let session = engine
                .rpc(
                    "session/create",
                    json!({"request":{"cwd":std::env::var("DSH_FORGE_TEST_ROOT").unwrap()}}),
                )
                .await?;
            let skills = engine
                .rpc(
                    "skills/list",
                    json!({"request":{"sessionId":session["sessionId"]}}),
                )
                .await?;
            assert!(skills.is_object());
            let settings = engine.rpc("settings/describe", json!({})).await?;
            assert!(settings.is_object());
            let (console_url, console_cookie) = engine.console_cookie().await?;
            assert_eq!(console_url.host_str(), Some("127.0.0.1"));
            assert!(console_url.query().is_none());
            assert_eq!(console_cookie.http_only(), Some(true));
            assert!(!console_cookie.value().is_empty());
            let (sender, mut receiver) = mpsc::unbounded_channel();
            let channel = Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    let value: Value = serde_json::from_str(&text).unwrap();
                    let _ = sender.send(value);
                }
                Ok(())
            });
            let subscription = engine
                .subscribe("workspace/follow".into(), json!({}), channel)
                .await?;
            let frame = tokio::time::timeout(Duration::from_secs(10), receiver.recv())
                .await
                .map_err(|_| "workspace stream timeout".to_string())?
                .ok_or("workspace stream ended")?;
            assert_eq!(frame["type"], "item");
            assert!(frame["value"].is_object());
            engine.unsubscribe(&subscription).await?;
            let generation = engine.status().await["generation"].as_u64().unwrap();
            engine.stop().await?;
            assert_eq!(engine.start().await?["connected"], true);
            assert!(engine.status().await["generation"].as_u64().unwrap() > generation);
            Ok::<_, String>(())
        }
        .await;
        engine.stop().await.unwrap();
        validation.unwrap();
        assert_eq!(engine.status().await["status"], "stopped");
    }
}
