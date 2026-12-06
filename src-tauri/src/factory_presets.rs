//! Application-owned immutable preset assets. Official profile is changed only via Harness APIs.
use crate::portable::PortablePaths;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

// Embed the descriptor only. The distribution owns the sole factory package contents.
fn report_package() -> Value {
    let catalog: Value = serde_json::from_str(include_str!("../../integrations/factory-packages.json")).expect("factory catalog");
    let mut package = catalog["packages"].as_array().expect("factory packages").iter()
        .find(|item| item["id"] == "forge-work-report-presets").expect("report package").clone();
    package["sha256"] = catalog["sha256"]["forge-work-report-presets"].clone();
    package
}

pub fn bundle_path(paths: &PortablePaths) -> PathBuf {
    let package = report_package();
    paths.component("plugins").join(package["id"].as_str().expect("package id"))
        .join(package["version"].as_str().expect("package version"))
}

fn validate_bundle(paths: &PortablePaths) -> Result<Option<PathBuf>, String> {
    let bundle = bundle_path(paths);
    no_links(&paths.root, &bundle)?;
    if !bundle.exists() { return Ok(None); }
    let package = report_package();
    for name in package["files"].as_array().ok_or("出厂包文件清单无效")? {
        let name = name.as_str().ok_or("出厂包文件名无效")?;
        if name.split('/').any(|part| part.is_empty() || part == "." || part == ".." || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))) {
            return Err("出厂包文件名越界".into());
        }
        let target = bundle.join(name);
        no_links(&paths.root, &target)?;
        if !target.is_file() { return Err("出厂报告插件不完整，请恢复同版发行包".into()); }
        let bytes = std::fs::read(&target).map_err(|_| "出厂报告插件不可读")?;
        if package["sha256"][name].as_str() != Some(format!("{:x}", Sha256::digest(&bytes)).as_str()) {
            return Err("出厂报告插件摘要不符，请恢复同版发行包".into());
        }
    }
    let manifest: Value = serde_json::from_slice(&std::fs::read(bundle.join("package.json")).map_err(|_| "出厂报告插件不可读")?)
        .map_err(|_| "出厂报告插件清单损坏")?;
    if manifest["name"] != package["name"] || manifest["version"] != package["version"] || manifest["license"] != package["license"] || manifest["engines"]["dsh"] != package["harness"] {
        return Err("出厂报告插件版本与发行合同不符".into());
    }
    Ok(Some(bundle))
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
    let bundle = validate_bundle(paths)?;
    let provider = paths.component("engine").join("node_modules/@deepseek-ai/dsh-skill-filesystem/lib/index.js");
    if !provider.is_file() { return Err("缺少官方技能提供器".into()); }
    let mut servers = serde_json::Map::new();
    let mut unavailable = Vec::new();
    let sdk = paths.mcp_runtime();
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
    if bundle.is_none() { unavailable.push("出厂报告插件包".into()); }
    Ok(json!({"bundle":if ready { bundle.map(|path| path.to_string_lossy().into_owned()).unwrap_or_default() } else { String::new() },"mcp":servers,"unavailable":unavailable}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn factory_bundle_uses_distribution_without_creating_or_touching_instance_copy() {
        let root = std::env::temp_dir().join(format!("forge-factory-source-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let contract: Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).unwrap();
        std::fs::write(root.join("layout.json"), json!({"layoutVersion":2,"roots":contract["roots"]}).to_string()).unwrap();
        let paths = PortablePaths::create(root.clone()).unwrap();
        let legacy = paths.component("extensions-installed").join("plugins/forge-work-report-presets/legacy");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("keep.txt"), "existing installed source").unwrap();
        assert!(validate_bundle(&paths).unwrap().is_none());
        assert!(!bundle_path(&paths).exists());
        let package = report_package();
        let bundle = bundle_path(&paths);
        assert_eq!(bundle, paths.root.join(package["target"].as_str().unwrap()));
        for name in package["files"].as_array().unwrap() {
            let name = name.as_str().unwrap();
            let target = bundle.join(name);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../integrations/factory/reporting").join(name), target).unwrap();
        }
        assert_eq!(validate_bundle(&paths).unwrap(), Some(bundle.clone()));
        assert_eq!(std::fs::read_to_string(legacy.join("keep.txt")).unwrap(), "existing installed source");
        let mut manifest: Value = serde_json::from_slice(&std::fs::read(bundle.join("package.json")).unwrap()).unwrap();
        manifest["version"] = json!("wrong");
        std::fs::write(bundle.join("package.json"), manifest.to_string()).unwrap();
        assert!(validate_bundle(&paths).unwrap_err().contains("摘要"));
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../integrations/factory/reporting/package.json"), bundle.join("package.json")).unwrap();
        std::fs::remove_file(bundle.join("index.mjs")).unwrap();
        assert!(validate_bundle(&paths).unwrap_err().contains("不完整"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
