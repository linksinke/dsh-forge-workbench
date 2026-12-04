//! Application-owned immutable preset assets. Official profile is changed only via Harness APIs.
use crate::portable::PortablePaths;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const ASSETS: &[(&str, &str)] = &[
    ("package.json", include_str!("../../integrations/factory/reporting/package.json")),
    ("package-lock.json", include_str!("../../integrations/factory/reporting/package-lock.json")),
    ("index.mjs", include_str!("../../integrations/factory/reporting/index.mjs")),
    ("cordis.patch.yml", include_str!("../../integrations/factory/reporting/cordis.patch.yml")),
    ("skills/forge-work-reports/SKILL.md", include_str!("../../integrations/factory/reporting/skills/forge-work-reports/SKILL.md")),
    ("LICENSE", include_str!("../../integrations/factory/reporting/LICENSE")),
];

pub fn bundle_path(paths: &PortablePaths) -> PathBuf {
    let mut hash = Sha256::new();
    for (name, content) in ASSETS { hash.update(name.as_bytes()); hash.update(content.as_bytes()); }
    paths.root.join("extensions/installed/plugins/forge-work-report-presets").join(format!("1.0.0-{:x}", hash.finalize()))
}

pub fn launcher(paths: &PortablePaths) -> Result<PathBuf, String> {
    let assets = [
        ("engine-launcher.mjs", include_str!("../../integrations/engine-launcher.mjs")),
        ("portable-layout.mjs", include_str!("../../integrations/portable-layout.mjs")),
        ("portable-layout.json", include_str!("../../integrations/portable-layout.json")),
    ];
    let mut hash = Sha256::new();
    for (name, content) in assets { hash.update(name.as_bytes()); hash.update(content.as_bytes()); }
    let target = paths.component("config").join(format!("engine-carrier-v1-{:x}", hash.finalize()));
    for (name, content) in assets {
        let file = target.join(name);
        no_links(&paths.root, &file)?;
        std::fs::create_dir_all(&target).map_err(|_| "无法创建引擎启动适配目录")?;
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(mut output) => { use std::io::Write; output.write_all(content.as_bytes()).and_then(|_| output.sync_all()).map_err(|_| "引擎启动适配写入失败")?; }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::read(&file).map_err(|_| "引擎启动适配读取失败")? != content.as_bytes() { return Err("引擎启动适配完整性检查失败".into()); }
            }
            Err(_) => return Err("引擎启动适配写入失败".into()),
        }
    }
    Ok(target.join("engine-launcher.mjs"))
}

// Reject redirected managed assets, including Windows junctions; never overwrite an installed version.
fn no_links(root: &Path, path: &Path) -> Result<(), String> {
    if !path.starts_with(root) { return Err("预设包路径越界".into()); }
    let mut cursor = path;
    while cursor != root {
        if let Ok(meta) = std::fs::symlink_metadata(cursor) {
            #[cfg(windows)]
            let link = { use std::os::windows::fs::MetadataExt; meta.file_attributes() & 0x400 != 0 };
            #[cfg(not(windows))]
            let link = meta.file_type().is_symlink();
            if link { return Err("预设包不能通过链接跳转".into()); }
        }
        cursor = cursor.parent().ok_or("预设包路径无效")?;
    }
    Ok(())
}

pub fn prepare(paths: &PortablePaths) -> Result<Value, String> {
    let bundle = bundle_path(paths);
    for (name, content) in ASSETS {
        let target = bundle.join(name);
        no_links(&paths.root, &target)?;
        std::fs::create_dir_all(target.parent().ok_or("预设包路径无效")?).map_err(|_| "无法创建预设包目录")?;
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&target) {
            Ok(mut file) => { use std::io::Write; file.write_all(content.as_bytes()).and_then(|_| file.sync_all()).map_err(|_| "预设包写入失败")?; }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::read(&target).map_err(|_| "预设包读取失败")? != content.as_bytes() { return Err("预设包内容已改变，保留原文件，请核对安装来源".into()); }
            }
            Err(_) => return Err("无法写入预设包".into()),
        }
    }
    let provider = paths.component("engine").join("node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js");
    if !provider.is_file() { return Err("缺少官方技能提供器".into()); }
    let mut servers = serde_json::Map::new();
    let mut unavailable = Vec::new();
    let sdk = paths.component("sdk").join("package.json");
    let policy = paths.component("message-policy").join("policies.json");
    no_links(&paths.root, &policy)?;
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&policy) {
        Ok(mut file) => {
            use std::io::Write;
            let off = json!({"version":1,"enabled":false,"rules":[],"isolated":[]});
            let value = json!({"version":1,"channels":{"wechat":off,"qq":off}});
            file.write_all(value.to_string().as_bytes()).and_then(|_| file.sync_all()).map_err(|_| "消息默认隔离策略写入失败")?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err("消息默认隔离策略不可用".into()),
    }
    for key in ["creative", "desktop"] {
        let script = paths.component(key).join("server.mjs");
        no_links(&paths.root, &script)?;
        if !script.is_file() || !sdk.is_file() || !paths.node().is_file() { unavailable.push(format!("forge-{key}")); continue; }
        servers.insert(format!("forge-{key}"), json!({"transport":"stdio","command":paths.node(),"args":[script,"--root",paths.root,"--sdk",sdk],"cwd":paths.workspace_dir}));
    }
    for channel in ["wechat", "qq"] {
        let script = paths.component("message").join("integrations/message-mcp/server.mjs");
        no_links(&paths.root, &script)?;
        if !script.is_file() || !sdk.is_file() || !paths.node().is_file() { unavailable.push(format!("forge-{channel}")); continue; }
        servers.insert(format!("forge-{channel}"), json!({"transport":"stdio","command":paths.node(),"args":["--experimental-strip-types",script,"--channel",channel,"--policy",paths.component("message-policy").join("policies.json"),"--sdk",sdk],"cwd":paths.workspace_dir}));
    }
    let ready = paths.component("pnpm").join("package.json").is_file();
    if !ready { unavailable.push("报告插件包管理器 pnpm".into()); }
    Ok(json!({"bundle":if ready { bundle.to_string_lossy().into_owned() } else { String::new() },"mcp":servers,"unavailable":unavailable}))
}
