//! Local extension source/version vault. It does not execute packages or change Harness profiles.
//! Registry records describe preserved candidates; only official Harness receipts can establish use.
use crate::portable::PortablePaths;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_FILES: usize = 100_000;
const MAX_FILE: u64 = 128 * 1024 * 1024;
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_JSON: u64 = 32 * 1024 * 1024;

fn err(code: &str) -> String { format!("EXTENSION_VAULT_{code}") }
fn now() -> String { chrono::Utc::now().to_rfc3339() }
fn digest(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
fn identifier(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.len() > 100 || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)) { return Err(err("INVALID_ID")); }
    Ok(value)
}
fn kind(value: &str) -> Result<(), String> { if ["plugin", "skill", "mcp"].contains(&value) { Ok(()) } else { Err(err("INVALID_KIND")) } }
fn text(value: &str, max: usize) -> Result<String, String> {
    if value.len() > max || value.contains('\0') { return Err(err("TEXT_LIMIT")); }
    Ok(value.to_string())
}
fn segment(value: &str) -> Result<(), String> {
    let stem = value.split('.').next().unwrap_or("").to_ascii_uppercase();
    if value.is_empty() || value == "." || value == ".." || value.len() > 240 || value.ends_with(['.', ' '])
        || value.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit()
    { return Err(err("UNSAFE_FILE_NAME")); }
    Ok(())
}
fn no_links(path: &Path) -> Result<(), String> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) => {
                #[cfg(windows)]
                let link = { use std::os::windows::fs::MetadataExt; meta.file_attributes() & 0x400 != 0 };
                #[cfg(not(windows))]
                let link = meta.file_type().is_symlink();
                if link { return Err(err("LINK_DENIED")); }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(err("PATH_UNREADABLE")),
        }
    }
    Ok(())
}
fn canonical(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) { return Err(err("ABSOLUTE_DIRECTORY_REQUIRED")); }
    no_links(path)?;
    let path = dunce::canonicalize(path).map_err(|_| err("SOURCE_UNAVAILABLE"))?;
    if !path.is_dir() { return Err(err("DIRECTORY_REQUIRED")); }
    Ok(path)
}
fn mkdir(path: &Path) -> Result<(), String> {
    no_links(path)?;
    fs::create_dir_all(path).map_err(|_| err("CREATE_DIRECTORY"))?;
    no_links(path)
}
fn read_json(path: &Path) -> Result<Value, String> {
    no_links(path)?;
    let meta = fs::symlink_metadata(path).map_err(|_| err("METADATA_UNREADABLE"))?;
    if !meta.is_file() || meta.len() > MAX_JSON { return Err(err("METADATA_LIMIT")); }
    let bytes = fs::read(path).map_err(|_| err("METADATA_UNREADABLE"))?;
    serde_json::from_slice(&bytes).map_err(|_| err("METADATA_INVALID"))
}
fn write_new(path: &Path, value: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| err("METADATA_INVALID"))?;
    if bytes.len() as u64 > MAX_JSON { return Err(err("METADATA_LIMIT")); }
    no_links(path)?;
    // A partial record remains visible as an incomplete operation; never overwrite it.
    // create_new works on portable filesystems without relying on hard-link support.
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|_| err("TARGET_EXISTS_OR_UNWRITABLE"))?;
    file.write_all(&bytes).and_then(|_| file.sync_all()).map_err(|_| err("WRITE_INCOMPLETE"))
}
fn hash_file(path: &Path) -> Result<(u64, String), String> {
    no_links(path)?;
    let meta = fs::symlink_metadata(path).map_err(|_| err("SOURCE_CHANGED"))?;
    if !meta.is_file() || meta.len() > MAX_FILE { return Err(err("FILE_LIMIT_OR_SPECIAL")); }
    let mut input = File::open(path).map_err(|_| err("SOURCE_UNREADABLE"))?;
    let mut hasher = Sha256::new(); let mut size = 0u64; let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = input.read(&mut buffer).map_err(|_| err("SOURCE_UNREADABLE"))?;
        if count == 0 { break; }
        size += count as u64; if size > MAX_FILE { return Err(err("FILE_LIMIT_OR_SPECIAL")); }
        hasher.update(&buffer[..count]);
    }
    no_links(path)?;
    if size != meta.len() { return Err(err("SOURCE_CHANGED")); }
    Ok((size, format!("{:x}", hasher.finalize())))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileRecord { path: String, bytes: u64, sha256: String }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inventory { files: Vec<FileRecord>, directories: Vec<String>, bytes: u64, sha256: String }
fn scan(root: &Path) -> Result<Inventory, String> {
    fn walk(root: &Path, current: &Path, depth: usize, files: &mut Vec<FileRecord>, directories: &mut Vec<String>, bytes: &mut u64, names: &mut BTreeSet<String>) -> Result<(), String> {
        if depth > 64 { return Err(err("TREE_DEPTH")); }
        no_links(current)?;
        let mut entries = fs::read_dir(current).map_err(|_| err("SOURCE_UNREADABLE"))?.collect::<Result<Vec<_>, _>>().map_err(|_| err("SOURCE_UNREADABLE"))?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let name = entry.file_name().into_string().map_err(|_| err("NON_UTF8_NAME"))?;
            segment(&name)?; let path = entry.path(); no_links(&path)?;
            let relative = path.strip_prefix(root).map_err(|_| err("SCOPE_DENIED"))?.to_string_lossy().replace('\\', "/");
            if !names.insert(relative.to_lowercase()) { return Err(err("CASE_COLLISION")); }
            let info = fs::symlink_metadata(&path).map_err(|_| err("SOURCE_CHANGED"))?;
            if info.is_dir() {
                if directories.len() >= MAX_FILES { return Err(err("FILE_COUNT_LIMIT")); }
                directories.push(relative); walk(root, &path, depth + 1, files, directories, bytes, names)?;
            } else if info.is_file() {
                let (size, sha256) = hash_file(&path)?;
                *bytes = bytes.checked_add(size).ok_or_else(|| err("SIZE_LIMIT"))?;
                if files.len() >= MAX_FILES || *bytes > MAX_BYTES { return Err(err("SIZE_LIMIT")); }
                files.push(FileRecord { path: relative, bytes: size, sha256 });
            } else { return Err(err("SPECIAL_FILE_DENIED")); }
        }
        Ok(())
    }
    let mut files = Vec::new(); let mut directories = Vec::new(); let mut bytes = 0;
    walk(root, root, 0, &mut files, &mut directories, &mut bytes, &mut BTreeSet::new())?;
    files.sort_by(|a, b| a.path.cmp(&b.path)); directories.sort();
    let sha256 = digest(&serde_json::to_vec(&json!({"files":files,"directories":directories})).map_err(|_| err("METADATA_INVALID"))?);
    Ok(Inventory { files, directories, bytes, sha256 })
}
fn copy_snapshot(source: &Path, target: &Path, inventory: &Inventory) -> Result<(), String> {
    no_links(target)?;
    fs::create_dir(target).map_err(|_| err("TARGET_EXISTS_OR_UNWRITABLE"))?;
    for name in &inventory.directories { mkdir(&target.join(name))?; }
    for entry in &inventory.files {
        let from = source.join(&entry.path); let to = target.join(&entry.path);
        if hash_file(&from)? != (entry.bytes, entry.sha256.clone()) { return Err(err("SOURCE_CHANGED")); }
        no_links(&to)?;
        let mut output = OpenOptions::new().write(true).create_new(true).open(&to).map_err(|_| err("TARGET_EXISTS_OR_UNWRITABLE"))?;
        let mut input = File::open(&from).map_err(|_| err("SOURCE_CHANGED"))?;
        std::io::copy(&mut input, &mut output).and_then(|_| output.sync_all()).map_err(|_| err("COPY_INCOMPLETE"))?;
        #[cfg(unix)]
        { use std::os::unix::fs::PermissionsExt; let mode = fs::metadata(&from).map_err(|_| err("SOURCE_CHANGED"))?.permissions().mode() & 0o777; fs::set_permissions(&to, fs::Permissions::from_mode(mode)).map_err(|_| err("COPY_PERMISSIONS"))?; }
        if hash_file(&from)? != (entry.bytes, entry.sha256.clone()) || hash_file(&to)? != (entry.bytes, entry.sha256.clone()) { return Err(err("SOURCE_CHANGED")); }
    }
    if scan(source)? != *inventory || scan(target)? != *inventory { return Err(err("SOURCE_CHANGED")); }
    Ok(())
}
fn stable_id(kind: &str, name: &str) -> String {
    let mut slug = String::new(); let mut last_dash = false;
    for b in name.to_ascii_lowercase().bytes() {
        let safe = b.is_ascii_alphanumeric();
        if safe { slug.push(b as char); last_dash = false; } else if !last_dash && !slug.is_empty() { slug.push('-'); last_dash = true; }
        if slug.len() >= 45 { break; }
    }
    format!("{kind}-{}-{}", slug.trim_matches('-'), &digest(format!("{kind}:{name}").as_bytes())[..10])
}
fn npm_name(name: &str) -> bool {
    let atom = |part: &str| !part.is_empty() && part.as_bytes()[0].is_ascii_alphanumeric() && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b));
    if let Some(scoped) = name.strip_prefix('@') { scoped.split_once('/').map(|(scope, package)| atom(scope) && atom(package)).unwrap_or(false) }
    else { atom(name) && !["node_modules", "favicon.ico"].contains(&name) }
}
fn expected_hash(expected: Option<&str>, actual: &str) -> Result<(), String> {
    if let Some(expected) = expected {
        if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) || !expected.eq_ignore_ascii_case(actual) { return Err(err("INSPECTED_SOURCE_CHANGED")); }
    }
    Ok(())
}
fn version_label(version: &str) -> Result<(), String> {
    if version.is_empty() || version.len() > 80 || !version.bytes().all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b)) || version == "." || version == ".." { return Err(err("INVALID_VERSION")); }
    Ok(())
}
fn semver(version: &str) -> Result<(), String> {
    version_label(version)?;
    let (release, build) = version.split_once('+').map(|(a, b)| (a, Some(b))).unwrap_or((version, None));
    let (core, prerelease) = release.split_once('-').map(|(a, b)| (a, Some(b))).unwrap_or((release, None));
    let parts = core.split('.').collect::<Vec<_>>();
    if parts.len() != 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) || p.len() > 1 && p.starts_with('0')) { return Err(err("SEMVER_REQUIRED")); }
    let identifiers = |suffix: &str, numeric_zero: bool| suffix.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') && (!numeric_zero || !part.bytes().all(|b| b.is_ascii_digit()) || part.len() == 1 || !part.starts_with('0')));
    if prerelease.map(|p| !identifiers(p, true)).unwrap_or(false) || build.map(|b| !identifiers(b, false)).unwrap_or(false) { return Err(err("SEMVER_REQUIRED")); }
    Ok(())
}
fn package_relative(root: &Path, value: &str) -> Result<PathBuf, String> {
    let cleaned = value.strip_prefix("./").unwrap_or(value);
    if cleaned.is_empty() || Path::new(cleaned).is_absolute() || cleaned.split(['/', '\\']).any(|s| segment(s).is_err()) { return Err(err("PACKAGE_PATH_ESCAPE")); }
    let path = root.join(cleaned); no_links(&path)?;
    if !path.exists() { return Err(err("PACKAGE_ENTRY_MISSING")); }
    Ok(path)
}
fn frontmatter_name(root: &Path) -> Result<Option<(String, String)>, String> {
    let path = root.join("SKILL.md"); no_links(&path)?;
    if !path.is_file() { return Ok(None); }
    // Only read the bounded front matter. Do not return the instruction body.
    let mut input = File::open(path).map_err(|_| err("SKILL_UNREADABLE"))?; let mut bytes = vec![0u8; 16 * 1024];
    let count = input.read(&mut bytes).map_err(|_| err("SKILL_UNREADABLE"))?;
    let content = String::from_utf8_lossy(&bytes[..count]); let mut lines = content.lines();
    if lines.next().map(|v| v.trim_start_matches('\u{feff}').trim()) != Some("---") { return Err(err("SKILL_FRONTMATTER_REQUIRED")); }
    let mut name = None; let mut description = String::new(); let mut closed = false;
    for line in lines {
        if line.trim() == "---" { closed = true; break; }
        if let Some(value) = line.strip_prefix("name:") { name = Some(value.trim().trim_matches(['\'', '"']).to_string()); }
        if let Some(value) = line.strip_prefix("description:") { description = value.trim().trim_matches(['\'', '"']).to_string(); }
    }
    let name = name.filter(|v| !v.is_empty() && v.len() <= 200).ok_or_else(|| err("SKILL_NAME_REQUIRED"))?;
    if !closed { return Err(err("SKILL_FRONTMATTER_LIMIT")); }
    Ok(Some((name, text(&description, 4000)?)))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InspectInput { directory: PathBuf, kind: String }
fn inspect_directory(input: &InspectInput) -> Result<Value, String> {
    kind(&input.kind)?; let directory = canonical(&input.directory)?;
    if !directory.join("package.json").is_file() {
        if input.kind == "skill" {
            if let Some((name, description)) = frontmatter_name(&directory)? {
                let inventory = scan(&directory)?;
                if frontmatter_name(&directory)? != Some((name.clone(), description.clone())) { return Err(err("SOURCE_CHANGED")); }
                return Ok(json!({"id":stable_id("skill", &name),"kind":"skill","name":name,"version":"1.0.0","versionSource":"wrapperDefault","license":"UNLICENSED","licenseSource":"wrapperNoAdditionalGrant","dependencies":[],"lockfiles":[],"dependencyState":"needsWrapper","rawSkill":true,"description":description,"directory":directory,"needsWrapper":true,"sha256":inventory.sha256,"files":inventory.files,"directories":inventory.directories,"fileCount":inventory.files.len(),"bytes":inventory.bytes}));
            }
        }
        return Err(err("PACKAGE_MANIFEST_REQUIRED"));
    }
    let manifest = read_json(&directory.join("package.json"))?;
    let name = manifest["name"].as_str().filter(|n| n.len() <= 214 && npm_name(n)).ok_or_else(|| err("PACKAGE_NAME_REQUIRED"))?;
    let version = manifest["version"].as_str().ok_or_else(|| err("PACKAGE_VERSION_REQUIRED"))?; version_label(version)?;
    let mut dependencies = BTreeSet::new();
    for field in ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"] {
        if let Some(map) = manifest[field].as_object() {
            for (name, spec) in map {
                let spec = spec.as_str().ok_or_else(|| err("DEPENDENCY_INVALID"))?;
                if spec.starts_with("link:") || spec.starts_with("workspace:") { return Err(err("EXTERNAL_DEPENDENCY_DENIED")); }
                if let Some(relative) = spec.strip_prefix("file:") { package_relative(&directory, relative)?; }
                dependencies.insert(name.clone());
            }
        } else if !manifest[field].is_null() { return Err(err("DEPENDENCY_INVALID")); }
    }
    for field in ["main", "module"] { if let Some(path) = manifest[field].as_str() { package_relative(&directory, path)?; } }
    match &manifest["bin"] {
        Value::String(path) => { package_relative(&directory, path)?; }
        Value::Object(entries) => { for value in entries.values() { package_relative(&directory, value.as_str().ok_or_else(|| err("PACKAGE_ENTRY_INVALID"))?)?; } }
        Value::Null => {}
        _ => return Err(err("PACKAGE_ENTRY_INVALID")),
    }
    let patch = manifest.pointer("/dsh/bundle/patch").and_then(Value::as_str);
    if let Some(path) = patch { package_relative(&directory, path)?; }
    let lockfiles = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock"].iter().filter(|name| directory.join(name).is_file()).copied().collect::<Vec<_>>();
    let inventory = scan(&directory)?;
    if read_json(&directory.join("package.json"))? != manifest { return Err(err("SOURCE_CHANGED")); }
    let license = manifest["license"].as_str().map(|v| text(v, 200)).transpose()?.unwrap_or_default();
    Ok(json!({"id":stable_id(&input.kind, name),"kind":input.kind,"name":name,"version":version,"rawSkill":false,"directory":directory,"license":license,"dependencies":dependencies,"lockfiles":lockfiles,
        "dependencyState":if dependencies.is_empty() {"noneDeclared"} else {"requiresOfficialResolution"},"harnessBundle":patch.is_some(),"sha256":inventory.sha256,"files":inventory.files,"directories":inventory.directories,"fileCount":inventory.files.len(),"bytes":inventory.bytes}))
}

struct Vault<'a> { paths: &'a PortablePaths, state: PathBuf, sources: PathBuf, installed: PathBuf, upgrades: PathBuf }
impl<'a> Vault<'a> {
    fn new(paths: &'a PortablePaths) -> Result<Self, String> {
        if paths.layout_version != 2 { return Err(err("LAYOUT_V2_REQUIRED")); }
        let value = Self { paths, state: paths.component("extensions-vault"), sources: paths.component("extensions-sources"), installed: paths.component("extensions-installed"), upgrades: paths.component("extensions-upgrades") };
        for path in [&value.state, &value.sources, &value.installed, &value.upgrades] { no_links(path)?; }
        Ok(value)
    }
    fn relative(&self, path: &Path) -> Result<String, String> { Ok(path.strip_prefix(&self.paths.root).map_err(|_| err("SCOPE_DENIED"))?.to_string_lossy().replace('\\', "/")) }
    fn managed(&self, value: &Value) -> Result<PathBuf, String> {
        let relative = value.as_str().ok_or_else(|| err("RECORD_INVALID"))?;
        if relative.is_empty() || Path::new(relative).is_absolute() || relative.split(['/', '\\']).any(|s| segment(s).is_err()) { return Err(err("SCOPE_DENIED")); }
        let path = self.paths.root.join(relative); no_links(&path)?; Ok(path)
    }
    fn public_record(&self, mut value: Value) -> Result<Value, String> {
        for field in ["sourceDirectory", "packageDirectory", "directory"] {
            if !value[field].is_null() { value[field] = json!(self.managed(&value[field])?); }
        }
        Ok(value)
    }
    fn version(&self, id: &str, revision: &str) -> Result<Value, String> {
        identifier(id)?; version_label(revision)?;
        let value = read_json(&self.state.join("versions").join(id).join(format!("{revision}.json")))?;
        if value["schemaVersion"] != 1 || value["id"] != id || value["revision"] != revision || !["plugin", "skill", "mcp"].contains(&value["kind"].as_str().unwrap_or("")) { return Err(err("RECORD_INVALID")); }
        let package = self.managed(&value["packageDirectory"])?;
        if package != self.installed.join(id).join(revision) || self.managed(&value["sourceDirectory"])? != self.sources.join(id).join(revision) { return Err(err("RECORD_INVALID")); }
        Ok(value)
    }
    fn verify(&self, value: &Value) -> Result<Inventory, String> {
        let package = self.managed(&value["packageDirectory"])?;
        let actual = scan(&package)?;
        if json!(actual.sha256) != value["sha256"] || json!(actual.files) != value["files"] || json!(actual.directories) != value["directories"] { return Err(err("INSTALLED_SNAPSHOT_CHANGED")); }
        Ok(actual)
    }
    fn lock(&self, request: &str) -> Result<(), String> {
        mkdir(&self.state)?;
        write_new(&self.state.join("mutation.lock"), &json!({"requestId":request,"pid":std::process::id(),"begunAt":now(),"note":"Pending operation; never remove by age"})).map_err(|_| err("LOCKED_INSPECT_PENDING_OPERATION"))
    }
    fn unlock(&self, request: &str) -> Result<(), String> {
        let lock = self.state.join("mutation.lock");
        if read_json(&lock)?["requestId"] != request { return Err(err("LOCK_OWNERSHIP_CHANGED")); }
        no_links(&lock)?;
        fs::remove_file(lock).map_err(|_| err("LOCK_RELEASE_FAILED"))
    }
    fn operation(&self, request: &str, action: &str, input: &Value) -> Result<Option<Value>, String> {
        identifier(request)?; let dir = self.state.join("operations").join(request);
        no_links(&dir)?;
        if dir.exists() {
            let old = read_json(&dir.join("request.json"))?;
            if old["action"] != action || old["inputHash"] != digest(&serde_json::to_vec(input).map_err(|_| err("METADATA_INVALID"))?) { return Err(err("REQUEST_CONFLICT")); }
            if dir.join("result.json").is_file() { return Ok(Some(read_json(&dir.join("result.json"))?)); }
            return Err(err("OPERATION_INTERRUPTED_PRESERVED"));
        }
        Ok(None)
    }
    fn begin(&self, request: &str, action: &str, input: &Value) -> Result<PathBuf, String> {
        self.lock(request)?;
        let root = self.state.join("operations"); mkdir(&root)?;
        let dir = root.join(request); no_links(&dir)?;
        fs::create_dir(&dir).map_err(|_| err("OPERATION_EXISTS"))?;
        write_new(&dir.join("request.json"), &json!({"schemaVersion":1,"requestId":request,"action":action,"inputHash":digest(&serde_json::to_vec(input).map_err(|_| err("METADATA_INVALID"))?),"begunAt":now()}))?;
        Ok(dir)
    }
    fn complete(&self, dir: &Path, request: &str, result: &Value) -> Result<(), String> {
        write_new(&dir.join("result.json"), result)?; self.unlock(request)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImportInput { request_id: String, directory: PathBuf, kind: String, id: Option<String>, source: Option<String>, note: Option<String>, expected_sha256: Option<String> }
fn import(vault: &Vault<'_>, input: ImportInput, provenance: Option<Value>, action: &str, original: &Value, prepared: Option<PathBuf>) -> Result<Value, String> {
    identifier(&input.request_id)?; kind(&input.kind)?;
    if prepared.is_none() { if let Some(result) = vault.operation(&input.request_id, action, original)? { return vault.public_record(result); } }
    let source = canonical(&input.directory)?;
    if provenance.is_none() && (source.starts_with(vault.paths.root.join("app")) || source.starts_with(&vault.installed) || source.starts_with(&vault.state)) { return Err(err("USE_EXPLICIT_FACTORY_FORK_OR_SOURCE")); }
    let inspected = inspect_directory(&InspectInput { directory: source.clone(), kind: input.kind.clone() })?;
    expected_hash(input.expected_sha256.as_deref(), inspected["sha256"].as_str().ok_or_else(|| err("RECORD_INVALID"))?)?;
    if inspected["rawSkill"] == true { return Err(err("RAW_SKILL_NEEDS_WRAPPER")); }
    let id = input.id.as_deref().unwrap_or(inspected["id"].as_str().ok_or_else(|| err("RECORD_INVALID"))?).to_string(); identifier(&id)?;
    let version = inspected["version"].as_str().ok_or_else(|| err("PACKAGE_VERSION_REQUIRED"))?;
    ensure_no_pending(vault, inspected["name"].as_str().ok_or_else(|| err("RECORD_INVALID"))?, None)?;
    let sha = inspected["sha256"].as_str().ok_or_else(|| err("RECORD_INVALID"))?;
    let revision = format!("{}-{}", version, &sha[..16]); version_label(&revision)?;
    let registry = vault.state.join("versions").join(&id); let target = registry.join(format!("{revision}.json"));
    let note = text(input.note.as_deref().unwrap_or(""), 4000)?;
    let reference = text(input.source.as_deref().unwrap_or(""), 2000)?;
    let upgrade = if provenance.is_none() {
        read_records(&vault.state.join("candidates"), false)?.into_iter().find(|record| vault.managed(&record["directory"]).map(|path| path == source).unwrap_or(false))
    } else { None };
    if let Some(upgrade) = &upgrade { if upgrade["id"] != id || upgrade["name"] != inspected["name"] || upgrade["kind"] != input.kind { return Err(err("STABLE_ID_CONFLICT")); } }
    no_links(&target)?;
    if target.exists() {
        let previous = vault.version(&id, &revision)?;
        if previous["sha256"] != inspected["sha256"] || previous["name"] != inspected["name"] || previous["kind"] != input.kind { return Err(err("ID_OR_DIGEST_CONFLICT")); }
        vault.verify(&previous)?;
        // Preserve the original source and provenance, including editable local changes.
        let op = if let Some(op) = prepared { op } else { vault.begin(&input.request_id, action, original)? };
        vault.complete(&op, &input.request_id, &previous)?;
        return vault.public_record(previous);
    }
    // Stable identity cannot silently change name or kind across versions.
    for record in read_records(&registry, false)? {
        if record["name"] != inspected["name"] || record["kind"] != input.kind { return Err(err("STABLE_ID_CONFLICT")); }
    }
    let installed = vault.installed.join(&id).join(&revision); let editable = vault.sources.join(&id).join(&revision);
    for target in [&installed, &editable] {
        no_links(target)?;
        if source == *target || target.starts_with(&source) { return Err(err("OVERLAPPING_SOURCE")); }
        if target.exists() { return Err(err("UNREGISTERED_TARGET_PRESERVED")); }
    }
    let inventory: Inventory = serde_json::from_value(json!({"files":inspected["files"],"directories":inspected["directories"],"bytes":inspected["bytes"],"sha256":inspected["sha256"]})).map_err(|_| err("RECORD_INVALID"))?;
    let op = if let Some(op) = prepared { op } else { vault.begin(&input.request_id, action, original)? };
    let stage = op.join("package"); copy_snapshot(&source, &stage, &inventory)?;
    let record = json!({"schemaVersion":1,"id":id,"revision":revision,"kind":input.kind,"name":inspected["name"],"version":version,"sha256":sha,"license":inspected["license"],"dependencies":inspected["dependencies"],"dependencyState":inspected["dependencyState"],"lockfiles":inspected["lockfiles"],"harnessBundle":inspected["harnessBundle"],
        "sourceDirectory":vault.relative(&editable)?,"packageDirectory":vault.relative(&installed)?,"source":provenance.unwrap_or_else(||json!({"type":if upgrade.is_some(){"candidate"}else{"local"},"directory":source,"reference":reference})),"baseRevision":upgrade.as_ref().map(|value|&value["baseRevision"]),"candidateRequestId":upgrade.as_ref().map(|value|&value["requestId"]),"note":note,"createdAt":now(),"files":inventory.files,"directories":inventory.directories,"fileCount":inventory.files.len(),"bytes":inventory.bytes,"state":"readyCandidate"});
    write_new(&op.join("prepared.json"), &record)?;
    mkdir(installed.parent().ok_or_else(|| err("SCOPE_DENIED"))?)?;
    mkdir(editable.parent().ok_or_else(|| err("SCOPE_DENIED"))?)?;
    copy_snapshot(&stage, &editable, &inventory)?;
    no_links(&installed)?;
    fs::rename(&stage, &installed).map_err(|_| err("PUBLISH_INCOMPLETE_PRESERVED"))?;
    mkdir(&registry)?; write_new(&target, &record)?;
    vault.complete(&op, &input.request_id, &record)?;
    vault.public_record(record)
}

fn read_records(root: &Path, recursive: bool) -> Result<Vec<Value>, String> {
    no_links(root)?;
    if !root.exists() { return Ok(Vec::new()); }
    let mut output = Vec::new();
    for entry in fs::read_dir(root).map_err(|_| err("METADATA_UNREADABLE"))? {
        let entry = entry.map_err(|_| err("METADATA_UNREADABLE"))?; no_links(&entry.path())?;
        let meta = entry.metadata().map_err(|_| err("METADATA_UNREADABLE"))?;
        if recursive && meta.is_dir() { output.extend(read_records(&entry.path(), false)?); }
        else if meta.is_file() && entry.path().extension().and_then(|s| s.to_str()) == Some("json") { output.push(read_json(&entry.path())?); }
        if output.len() > 10_000 { return Err(err("REGISTRY_LIMIT")); }
    }
    Ok(output)
}
fn list(vault: &Vault<'_>, input: &Value) -> Result<Value, String> {
    if input.as_object().map(|v| !v.is_empty()).unwrap_or(true) { return Err(err("INVALID_ARGUMENT")); }
    let mut versions = read_records(&vault.state.join("versions"), true)?.into_iter().map(|v| vault.public_record(v)).collect::<Result<Vec<_>, _>>()?;
    versions.sort_by(|a, b| a["createdAt"].as_str().cmp(&b["createdAt"].as_str()).reverse());
    let mut candidates = read_records(&vault.state.join("candidates"), false)?.into_iter().map(|v| vault.public_record(v)).collect::<Result<Vec<_>, _>>()?;
    candidates.sort_by(|a, b| a["createdAt"].as_str().cmp(&b["createdAt"].as_str()).reverse());
    let installs = vault.state.join("installs"); no_links(&installs)?; let mut install_records = Vec::new();
    if installs.is_dir() {
        for entry in fs::read_dir(&installs).map_err(|_| err("METADATA_UNREADABLE"))? {
            let path = entry.map_err(|_| err("METADATA_UNREADABLE"))?.path(); no_links(&path)?;
            if !path.is_dir() { continue; }
            let mut begun = read_json(&path.join("begin.json"))?;
            if let Some(finish) = install_outcome(&path)? { begun["outcome"] = finish["outcome"].clone(); begun["officialReceipt"] = finish["officialReceipt"].clone(); begun["finishedAt"] = finish["finishedAt"].clone(); }
            install_records.push(begun);
            if install_records.len() > 10_000 { return Err(err("REGISTRY_LIMIT")); }
        }
    }
    let operations = vault.state.join("operations"); no_links(&operations)?; let mut pending = Vec::new();
    if operations.is_dir() {
        for entry in fs::read_dir(operations).map_err(|_| err("METADATA_UNREADABLE"))? {
            let path = entry.map_err(|_| err("METADATA_UNREADABLE"))?.path(); no_links(&path)?;
            if path.is_dir() && !path.join("result.json").exists() {
                if path.join("request.json").is_file() { pending.push(read_json(&path.join("request.json"))?); }
                else { pending.push(json!({"requestId":path.file_name().and_then(|s| s.to_str()),"state":"unreadablePreserved"})); }
            }
            if pending.len() > 10_000 { return Err(err("REGISTRY_LIMIT")); }
        }
    }
    let lock = vault.state.join("mutation.lock"); no_links(&lock)?;
    let catalog: Value = serde_json::from_str(include_str!("../../integrations/factory-packages.json")).map_err(|_| err("FACTORY_DESCRIPTOR_INVALID"))?;
    let factory = catalog["packages"].as_array().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?.iter().filter(|p| p["id"] == "forge-work-report-presets").map(|p| json!({"id":p["id"],"name":p["name"],"version":p["version"]})).collect::<Vec<_>>();
    Ok(json!({"schemaVersion":1,"versions":versions,"candidates":candidates,"installRecords":install_records,"pendingOperations":pending,"lock":if lock.exists(){read_json(&lock)?}else{Value::Null},"roots":{"sources":vault.sources,"installed":vault.installed,"upgrades":vault.upgrades,"state":vault.state},"factory":factory}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CandidateInput { request_id: String, id: String, base_revision: String, version: String, note: Option<String> }
fn candidate(vault: &Vault<'_>, input: CandidateInput, original: &Value) -> Result<Value, String> {
    identifier(&input.request_id)?; identifier(&input.id)?; semver(&input.version)?;
    if let Some(result) = vault.operation(&input.request_id, "candidate", original)? { return vault.public_record(result); }
    let base = vault.version(&input.id, &input.base_revision)?;
    ensure_no_pending(vault, base["name"].as_str().ok_or_else(|| err("RECORD_INVALID"))?, None)?;
    if base["version"] == input.version { return Err(err("NEW_VERSION_REQUIRED")); }
    let inventory = vault.verify(&base)?;
    let parent = vault.upgrades.join(&input.id); let directory = parent.join(&input.request_id);
    no_links(&directory)?; if directory.exists() { return Err(err("UNREGISTERED_TARGET_PRESERVED")); }
    let note = text(input.note.as_deref().unwrap_or(""), 4000)?;
    let op = vault.begin(&input.request_id, "candidate", original)?;
    mkdir(&parent)?; fs::create_dir(&directory).map_err(|_| err("TARGET_EXISTS_OR_UNWRITABLE"))?;
    let package = directory.join("package"); copy_snapshot(&vault.managed(&base["packageDirectory"])?, &package, &inventory)?;
    let manifest_path = package.join("package.json"); let mut manifest = read_json(&manifest_path)?; manifest["version"] = json!(input.version);
    // This is an isolated editable copy. The base package and dependency locks remain untouched.
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|_| err("METADATA_INVALID"))?;
    no_links(&manifest_path)?;
    let mut file = OpenOptions::new().write(true).truncate(true).open(&manifest_path).map_err(|_| err("CANDIDATE_VERSION_WRITE"))?;
    file.write_all(&manifest_bytes).and_then(|_| file.sync_all()).map_err(|_| err("CANDIDATE_VERSION_WRITE"))?;
    let record = json!({"schemaVersion":1,"id":input.id,"requestId":input.request_id,"baseRevision":input.base_revision,"version":input.version,"name":base["name"],"kind":base["kind"],"directory":vault.relative(&package)?,"createdAt":now(),"note":note,"state":"editableCandidate","dependencyState":"requiresReview","notice":"Not imported or installed; review dependency locks and tests, then import this directory"});
    write_new(&directory.join("candidate.json"), &record)?;
    let registry = vault.state.join("candidates"); mkdir(&registry)?; write_new(&registry.join(format!("{}.json", input.request_id)), &record)?;
    vault.complete(&op, &input.request_id, &record)?;
    vault.public_record(record)
}

fn replace_owned(path: &Path, bytes: &[u8]) -> Result<(), String> {
    no_links(path)?;
    let mut file = OpenOptions::new().write(true).truncate(true).open(path).map_err(|_| err("CANDIDATE_VERSION_WRITE"))?;
    file.write_all(bytes).and_then(|_| file.sync_all()).map_err(|_| err("CANDIDATE_VERSION_WRITE"))
}
fn skill_provider(id: &str) -> String {
    format!("// Local public skill-provider adapter. No bundled implementation or factory path.\nimport {{ pathToFileURL, fileURLToPath }} from 'node:url'\nif (!process.env.DSH_FORGE_SKILL_PROVIDER) throw new Error('FORGE_SKILL_PROVIDER_REQUIRED')\nconst provider = await import(pathToFileURL(process.env.DSH_FORGE_SKILL_PROVIDER).href)\nexport const name = 'forge-custom-skill-{id}'\nexport const inject = provider.inject\nexport const Config = provider.Config\nexport const apply = (ctx, config) => provider.apply(ctx, {{ ...config, bundledSkillDir: fileURLToPath(new URL('./skills/', import.meta.url)) }})\n")
}
fn skill_patch(id: &str) -> String {
    format!("- insert:\n    - id: forge-custom-skill-{id}\n      name: './index.mjs'\n      config:\n        providerName: forge-custom-skill-{id}\n        includeDefaultRoots: false\n        watch: true\n")
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WrapSkill { request_id: String, directory: PathBuf, version: Option<String>, note: Option<String>, expected_sha256: Option<String> }
fn wrap_skill(vault: &Vault<'_>, input: WrapSkill, original: &Value) -> Result<Value, String> {
    identifier(&input.request_id)?;
    if let Some(result) = vault.operation(&input.request_id, "wrap-skill", original)? { return vault.public_record(result); }
    let source = canonical(&input.directory)?;
    let (name, description) = frontmatter_name(&source)?.ok_or_else(|| err("RAW_SKILL_REQUIRED"))?;
    // Skill directory names also become provider roots: keep them deterministic and portable.
    if name.len() > 80 || !name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') || name.starts_with('-') || name.ends_with('-') { return Err(err("SKILL_NAME_INVALID")); }
    let package_name = format!("@dsh-forge/skill-{name}"); let id = stable_id("skill", &package_name);
    ensure_no_pending(vault, &package_name, None)?;
    let version = input.version.unwrap_or_else(|| "1.0.0".into()); semver(&version)?;
    let note = text(input.note.as_deref().unwrap_or(""), 4000)?;
    let inventory = scan(&source)?;
    expected_hash(input.expected_sha256.as_deref(), &inventory.sha256)?;
    if frontmatter_name(&source)? != Some((name.clone(), description.clone())) { return Err(err("SOURCE_CHANGED")); }
    let op = vault.begin(&input.request_id, "wrap-skill", original)?;
    let package = op.join("wrapper"); fs::create_dir(&package).map_err(|_| err("TARGET_EXISTS_OR_UNWRITABLE"))?;
    let skills = package.join("skills"); mkdir(&skills)?;
    copy_snapshot(&source, &skills.join(&name), &inventory)?;
    write_new(&package.join("package.json"), &json!({"name":package_name,"version":version,"description":description,"license":"UNLICENSED","private":true,"type":"module","dsh":{"bundle":{"patch":"./cordis.patch.yml"}},"engines":{"dsh":"0.2.3-alpha.3"}}))?;
    let mut provider = OpenOptions::new().write(true).create_new(true).open(package.join("index.mjs")).map_err(|_| err("WRAPPER_WRITE"))?;
    provider.write_all(skill_provider(&id).as_bytes()).and_then(|_| provider.sync_all()).map_err(|_| err("WRAPPER_WRITE"))?;
    let mut patch = OpenOptions::new().write(true).create_new(true).open(package.join("cordis.patch.yml")).map_err(|_| err("WRAPPER_WRITE"))?;
    patch.write_all(skill_patch(&id).as_bytes()).and_then(|_| patch.sync_all()).map_err(|_| err("WRAPPER_WRITE"))?;
    write_new(&package.join("forge-source.json"), &json!({"schemaVersion":1,"type":"localSkill","directory":source,"sha256":inventory.sha256,"license":"UNLICENSED","notice":"Original skill files and any license are retained under skills; wrapper grants no additional rights"}))?;
    import(vault, ImportInput { request_id: input.request_id, directory: package, kind: "skill".into(), id: Some(id), source: None, note: Some(note), expected_sha256: None }, Some(json!({"type":"localSkill","directory":source,"upstreamSha256":inventory.sha256,"license":"UNLICENSED"})), "wrap-skill", original, Some(op))
}

fn install_outcome(directory: &Path) -> Result<Option<Value>, String> {
    let finish = directory.join("finish.json"); let reconciled = directory.join("reconciled.json");
    no_links(&finish)?; no_links(&reconciled)?;
    if reconciled.is_file() { Ok(Some(read_json(&reconciled)?)) }
    else if finish.is_file() { Ok(Some(read_json(&finish)?)) }
    else { Ok(None) }
}
fn ensure_no_pending(vault: &Vault<'_>, name: &str, except: Option<&str>) -> Result<(), String> {
    let root = vault.state.join("installs"); no_links(&root)?;
    if !root.exists() { return Ok(()); }
    for entry in fs::read_dir(&root).map_err(|_| err("METADATA_UNREADABLE"))? {
        let directory = entry.map_err(|_| err("METADATA_UNREADABLE"))?.path(); no_links(&directory)?;
        if !directory.is_dir() { continue; }
        let begin = read_json(&directory.join("begin.json"))?;
        if begin["requestId"].as_str() == except { continue; }
        if begin["name"].as_str().map(|value| value.eq_ignore_ascii_case(name)).unwrap_or(true) {
            let result = install_outcome(&directory)?;
            if result.as_ref().map(|value| value["outcome"] != "uncertain").unwrap_or(false) { continue; }
            return Err(err("INSTALL_PENDING_RECONCILE_FIRST"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ForkInput { request_id: String, bundle_id: String, id: Option<String>, note: Option<String> }
fn fork(vault: &Vault<'_>, input: ForkInput, original: &Value) -> Result<Value, String> {
    identifier(&input.request_id)?;
    if input.bundle_id != "forge-work-report-presets" { return Err(err("FACTORY_NOT_ALLOWLISTED")); }
    if let Some(result) = vault.operation(&input.request_id, "fork", original)? { return vault.public_record(result); }
    let catalog: Value = serde_json::from_str(include_str!("../../integrations/factory-packages.json")).map_err(|_| err("FACTORY_DESCRIPTOR_INVALID"))?;
    let package = catalog["packages"].as_array().and_then(|items| items.iter().find(|p| p["id"] == input.bundle_id)).ok_or_else(|| err("FACTORY_NOT_ALLOWLISTED"))?;
    if let Some(id) = &input.id { identifier(id)?; }
    text(input.note.as_deref().unwrap_or(""), 4000)?;
    ensure_no_pending(vault, package["name"].as_str().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?, None)?;
    let folder = vault.paths.component("plugins").join(&input.bundle_id).join(package["version"].as_str().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?);
    no_links(&folder)?;
    let inventory = scan(&folder)?;
    let files = package["files"].as_array().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?;
    if inventory.files.len() != files.len() { return Err(err("FACTORY_PACKAGE_CHANGED")); }
    for file in &inventory.files {
        if !files.iter().any(|name| name.as_str() == Some(file.path.as_str())) || catalog["sha256"][&input.bundle_id][&file.path].as_str() != Some(file.sha256.as_str()) { return Err(err("FACTORY_PACKAGE_CHANGED")); }
    }
    // Convert the known factory provider into a self-contained skill bundle.
    // The original report package uses a fixed factory skills path, unsuitable for a fork.
    let op = vault.begin(&input.request_id, "fork", original)?;
    let editable = op.join("factory-fork"); copy_snapshot(&folder, &editable, &inventory)?;
    let inspected = inspect_directory(&InspectInput { directory: editable.clone(), kind: "plugin".into() })?;
    let id = input.id.clone().unwrap_or_else(|| inspected["id"].as_str().unwrap_or("").into()); identifier(&id)?;
    replace_owned(&editable.join("index.mjs"), skill_provider(&id).as_bytes())?;
    replace_owned(&editable.join("cordis.patch.yml"), skill_patch(&id).as_bytes())?;
    import(vault, ImportInput { request_id: input.request_id, directory: editable, kind: "plugin".into(), id: Some(id), source: None, note: input.note, expected_sha256: None }, Some(json!({"type":"factory","bundleId":input.bundle_id,"version":package["version"],"upstreamSha256":inventory.sha256,"adaptation":"Self-contained skill root; factory original unchanged"})), "fork", original, Some(op))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BeginInstall { request_id: String, id: String, revision: String, profile: String, operation: String, previous_revision: Option<String>, previous_enabled: Option<bool>, previous_spec: Option<String> }
fn validate_previous_spec(vault: &Vault<'_>, spec: &str, expected_name: &str) -> Result<(), String> {
    if spec.len() > 4096 { return Err(err("PREVIOUS_SPEC_DENIED")); }
    let literal = spec.strip_prefix("link:").unwrap_or(spec);
    let directory = canonical(Path::new(literal)).map_err(|_| err("PREVIOUS_SPEC_DENIED"))?;
    for record in read_records(&vault.state.join("versions"), true)? {
        if vault.managed(&record["packageDirectory"])? == directory {
            if record["name"] != expected_name { return Err(err("PREVIOUS_SPEC_DENIED")); }
            let record = vault.version(record["id"].as_str().ok_or_else(|| err("RECORD_INVALID"))?, record["revision"].as_str().ok_or_else(|| err("RECORD_INVALID"))?)?;
            vault.verify(&record)?; return Ok(());
        }
    }
    let catalog: Value = serde_json::from_str(include_str!("../../integrations/factory-packages.json")).map_err(|_| err("FACTORY_DESCRIPTOR_INVALID"))?;
    if let Some(package) = catalog["packages"].as_array().and_then(|items| items.iter().find(|p| p["id"] == "forge-work-report-presets")) {
        let factory = vault.paths.component("plugins").join("forge-work-report-presets").join(package["version"].as_str().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?);
        if directory == factory && package["name"] == expected_name {
            let inventory = scan(&factory)?;
            if inventory.files.len() == package["files"].as_array().ok_or_else(|| err("FACTORY_DESCRIPTOR_INVALID"))?.len() && inventory.files.iter().all(|file| catalog["sha256"]["forge-work-report-presets"][&file.path].as_str() == Some(file.sha256.as_str())) { return Ok(()); }
        }
    }
    Err(err("PREVIOUS_SPEC_DENIED"))
}
fn install_begin(vault: &Vault<'_>, input: BeginInstall) -> Result<Value, String> {
    identifier(&input.request_id)?; identifier(&input.id)?; version_label(&input.revision)?;
    if !["install", "activate", "disable", "rollback"].contains(&input.operation.as_str()) || input.profile.is_empty() || input.profile.len() > 200 || input.profile.chars().any(char::is_control) { return Err(err("INSTALL_ARGUMENT")); }
    let record = vault.version(&input.id, &input.revision)?; vault.verify(&record)?;
    if let Some(revision) = &input.previous_revision { let previous = vault.version(&input.id, revision)?; vault.verify(&previous)?; }
    if let Some(spec) = &input.previous_spec { validate_previous_spec(vault, spec, record["name"].as_str().ok_or_else(|| err("RECORD_INVALID"))?)?; }
    let directory = vault.state.join("installs").join(&input.request_id); no_links(&directory)?;
    let begin = json!({"schemaVersion":1,"requestId":input.request_id,"id":input.id,"revision":input.revision,"name":record["name"],"profile":input.profile,"operation":input.operation,"sha256":record["sha256"],"packageDirectory":record["packageDirectory"],"previousRevision":input.previous_revision,"previousEnabled":input.previous_enabled,"previousSpec":input.previous_spec});
    if directory.exists() {
        let old = read_json(&directory.join("begin.json"))?; let mut expected = old.clone(); expected.as_object_mut().ok_or_else(|| err("RECORD_INVALID"))?.remove("begunAt");
        if expected != begin { return Err(err("REQUEST_CONFLICT")); }
        return Ok(old);
    }
    ensure_no_pending(vault, record["name"].as_str().ok_or_else(|| err("RECORD_INVALID"))?, Some(&input.request_id))?;
    vault.lock(&input.request_id)?;
    if let Err(error) = ensure_no_pending(vault, record["name"].as_str().ok_or_else(|| err("RECORD_INVALID"))?, Some(&input.request_id)) { vault.unlock(&input.request_id)?; return Err(error); }
    mkdir(directory.parent().ok_or_else(|| err("SCOPE_DENIED"))?)?;
    fs::create_dir(&directory).map_err(|_| err("INSTALL_ALREADY_PENDING"))?;
    let mut begin = begin; begin["begunAt"] = json!(now());
    write_new(&directory.join("begin.json"), &begin)?;
    vault.unlock(&input.request_id)?;
    Ok(begin)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FinishInstall { request_id: String, outcome: String, official_receipt: Option<Value> }
fn install_finish(vault: &Vault<'_>, input: FinishInstall) -> Result<Value, String> {
    identifier(&input.request_id)?;
    if !["succeeded", "failed", "uncertain"].contains(&input.outcome.as_str()) { return Err(err("INSTALL_OUTCOME")); }
    let receipt = input.official_receipt.unwrap_or_else(|| json!({}));
    let receipt_map = receipt.as_object().ok_or_else(|| err("RECEIPT_INVALID"))?;
    if serde_json::to_vec(&receipt).map_err(|_| err("RECEIPT_INVALID"))?.len() > 8192 || receipt_map.iter().any(|(name, value)| !["id", "name", "version", "enabled", "status", "errorCode"].contains(&name.as_str()) || !matches!(value, Value::String(_) | Value::Bool(_) | Value::Number(_) | Value::Null)) { return Err(err("RECEIPT_INVALID")); }
    let directory = vault.state.join("installs").join(&input.request_id); let begin = read_json(&directory.join("begin.json"))?;
    let finish = json!({"schemaVersion":1,"requestId":input.request_id,"outcome":input.outcome,"officialReceipt":receipt});
    let original = directory.join("finish.json"); no_links(&original)?;
    // Preserve an uncertain receipt; a later official query may reconcile it once.
    let path = if original.is_file() && read_json(&original)?["outcome"] == "uncertain" && input.outcome != "uncertain" { directory.join("reconciled.json") } else { original }; no_links(&path)?;
    if path.exists() {
        let old = read_json(&path)?; let mut expected = old.clone(); expected.as_object_mut().ok_or_else(|| err("RECORD_INVALID"))?.remove("finishedAt");
        if expected != finish { return Err(err("REQUEST_CONFLICT")); }
        return Ok(json!({"begin":begin,"finish":old}));
    }
    let mut finish = finish; finish["finishedAt"] = json!(now()); write_new(&path, &finish)?;
    Ok(json!({"begin":begin,"finish":finish}))
}

/// Call from the main-window-only native IPC wrapper on a blocking worker.
/// No action executes an extension, registers one, or guesses active state.
pub fn dispatch(paths: &PortablePaths, action: &str, input: Value) -> Result<Value, String> {
    let vault = Vault::new(paths)?;
    let parse = |error: serde_json::Error| format!("{}:{error}", err("INVALID_ARGUMENT"));
    match action {
        "list" => list(&vault, &input),
        "inspect" => inspect_directory(&serde_json::from_value(input).map_err(parse)?),
        "import" => import(&vault, serde_json::from_value(input.clone()).map_err(parse)?, None, "import", &input, None),
        "candidate" => candidate(&vault, serde_json::from_value(input.clone()).map_err(parse)?, &input),
        "fork" => fork(&vault, serde_json::from_value(input.clone()).map_err(parse)?, &input),
        "wrap-skill" => wrap_skill(&vault, serde_json::from_value(input.clone()).map_err(parse)?, &input),
        "install-begin" => install_begin(&vault, serde_json::from_value(input).map_err(parse)?),
        "install-finish" => install_finish(&vault, serde_json::from_value(input).map_err(parse)?),
        _ => Err(err("UNKNOWN_ACTION")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, PortablePaths, PathBuf) {
        let root = std::env::temp_dir().join(format!("forge-extension-vault-{}", uuid::Uuid::new_v4()));
        let application = root.join("application"); fs::create_dir_all(&application).unwrap();
        let contract: Value = serde_json::from_str(include_str!("../../integrations/portable-layout.json")).unwrap();
        fs::write(application.join("layout.json"), json!({"layoutVersion":2,"roots":contract["roots"]}).to_string()).unwrap();
        let paths = PortablePaths::create(application).unwrap();
        let package = root.join("external"); fs::create_dir(&package).unwrap();
        fs::write(package.join("package.json"), json!({"name":"@synthetic/plugin","version":"1.0.0","license":"UNLICENSED","type":"module","main":"index.mjs"}).to_string()).unwrap();
        fs::write(package.join("index.mjs"), "export const value = 'synthetic'").unwrap();
        fs::write(package.join("LICENSE"), "Synthetic license; preserve this text").unwrap();
        (root, paths, package)
    }
    fn imported(paths: &PortablePaths, package: &Path, request: &str) -> Value {
        dispatch(paths, "import", json!({"requestId":request,"kind":"plugin","directory":package,"note":"Synthetic fixture"})).unwrap()
    }
    fn path(value: &Value) -> PathBuf { PathBuf::from(value.as_str().unwrap()) }
    #[test]
    fn import_keeps_sources_dependencies_licenses_and_freezes_independent_snapshot() {
        let (root, paths, source) = fixture();
        let mut manifest = read_json(&source.join("package.json")).unwrap(); manifest["dependencies"] = json!({"synthetic-dependency":"1.0.0"});
        fs::write(source.join("package.json"), manifest.to_string()).unwrap(); fs::write(source.join("package-lock.json"), "{\"lockfileVersion\":3}").unwrap();
        fs::create_dir_all(source.join("node_modules/synthetic-dependency")).unwrap();
        fs::write(source.join("node_modules/synthetic-dependency/package.json"), "{\"name\":\"synthetic-dependency\",\"version\":\"1.0.0\"}").unwrap();
        fs::write(source.join("node_modules/synthetic-dependency/LICENSE"), "Preserve dependency license").unwrap();
        let before = scan(&source).unwrap();
        let inspection = dispatch(&paths, "inspect", json!({"directory":source,"kind":"plugin"})).unwrap();
        let record = imported(&paths, &source, "first");
        assert_eq!(inspection["id"], record["id"]);
        assert_eq!(record["state"], "readyCandidate"); assert!(record.get("active").is_none());
        assert_eq!(scan(&path(&record["packageDirectory"])).unwrap(), before);
        assert_eq!(fs::read_to_string(path(&record["packageDirectory"]).join("node_modules/synthetic-dependency/LICENSE")).unwrap(), "Preserve dependency license");
        assert_eq!(scan(&path(&record["sourceDirectory"])).unwrap(), before);
        fs::write(path(&record["sourceDirectory"]).join("index.mjs"), "external edit").unwrap();
        assert_eq!(fs::read_to_string(path(&record["packageDirectory"]).join("index.mjs")).unwrap(), "export const value = 'synthetic'");
        let duplicate = imported(&paths, &source, "duplicate");
        assert_eq!(duplicate, record);
        assert_eq!(fs::read_to_string(path(&record["sourceDirectory"]).join("index.mjs")).unwrap(), "external edit");
        assert_eq!(scan(&source).unwrap(), before);
        let list = dispatch(&paths, "list", json!({})).unwrap();
        assert_eq!(list["versions"].as_array().unwrap().len(), 1); assert_eq!(list["roots"]["installed"], json!(paths.component("extensions-installed")));
        assert_eq!(list["factory"][0]["id"], "forge-work-report-presets");
        assert!(dispatch(&paths, "import", json!({"requestId":"duplicate","kind":"plugin","directory":source,"note":"changed request"})).unwrap_err().contains("REQUEST_CONFLICT"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn candidate_uses_immutable_base_and_requires_explicit_import_after_review() {
        let (root, paths, source) = fixture(); let record = imported(&paths, &source, "base");
        fs::write(path(&record["sourceDirectory"]).join("index.mjs"), "not the immutable base").unwrap();
        let input = json!({"requestId":"upgrade","id":record["id"],"baseRevision":record["revision"],"version":"1.1.0","note":"Improve behavior"});
        let candidate = dispatch(&paths, "candidate", input.clone()).unwrap();
        assert_eq!(dispatch(&paths, "candidate", input).unwrap(), candidate);
        let directory = path(&candidate["directory"]);
        assert_eq!(read_json(&directory.join("package.json")).unwrap()["version"], "1.1.0");
        assert_eq!(fs::read_to_string(directory.join("index.mjs")).unwrap(), "export const value = 'synthetic'");
        assert_eq!(read_json(&path(&record["packageDirectory"]).join("package.json")).unwrap()["version"], "1.0.0");
        assert_eq!(dispatch(&paths, "list", json!({})).unwrap()["versions"].as_array().unwrap().len(), 1);
        assert!(dispatch(&paths, "candidate", json!({"requestId":"bad","id":record["id"],"baseRevision":record["revision"],"version":"../2"})).is_err());
        let next = dispatch(&paths, "import", json!({"requestId":"freeze-upgrade","id":record["id"],"kind":"plugin","directory":directory})).unwrap();
        assert_eq!(next["version"], "1.1.0"); assert_ne!(next["revision"], record["revision"]);
        assert_eq!(next["baseRevision"], record["revision"]);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn raw_skill_is_explicitly_wrapped_with_self_contained_root_and_no_invented_license() {
        let (root, paths, _) = fixture(); let source = root.join("raw-skill"); fs::create_dir(&source).unwrap();
        fs::write(source.join("SKILL.md"), "---\nname: synthetic-design\ndescription: A synthetic design helper\n---\nInstruction body is preserved, never executed\n").unwrap();
        fs::write(source.join("LICENSE"), "Synthetic original license").unwrap();
        fs::create_dir(source.join("references")).unwrap(); fs::write(source.join("references/example.txt"), "example").unwrap();
        assert_eq!(dispatch(&paths, "inspect", json!({"directory":source,"kind":"skill"})).unwrap()["rawSkill"], true);
        assert!(dispatch(&paths, "import", json!({"requestId":"raw","directory":source,"kind":"skill"})).unwrap_err().contains("RAW_SKILL_NEEDS_WRAPPER"));
        let record = dispatch(&paths, "wrap-skill", json!({"requestId":"wrapped","directory":source})).unwrap();
        let package = path(&record["packageDirectory"]); let manifest = read_json(&package.join("package.json")).unwrap();
        assert_eq!(manifest["name"], "@dsh-forge/skill-synthetic-design"); assert_eq!(manifest["license"], "UNLICENSED");
        assert_eq!(fs::read_to_string(package.join("skills/synthetic-design/LICENSE")).unwrap(), "Synthetic original license");
        assert!(package.join("skills/synthetic-design/references/example.txt").is_file());
        let script = fs::read_to_string(package.join("index.mjs")).unwrap();
        assert!(script.contains("new URL('./skills/', import.meta.url)")); assert!(script.contains("provider.apply(ctx, { ...config, bundledSkillDir:"));
        assert!(!script.contains("DSH_FORGE_REPORT_SKILLS"));
        let patch = fs::read_to_string(package.join("cordis.patch.yml")).unwrap(); assert!(patch.contains("includeDefaultRoots: false")); assert!(patch.contains("watch: true"));
        assert!(source.join("SKILL.md").is_file()); fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn factory_fork_is_allowlisted_preserves_original_and_adapts_skill_root() {
        let (root, paths, _) = fixture(); let catalog: Value = serde_json::from_str(include_str!("../../integrations/factory-packages.json")).unwrap();
        let descriptor = &catalog["packages"][0]; let bundle = paths.component("plugins").join("forge-work-report-presets/1.0.0");
        for name in descriptor["files"].as_array().unwrap() {
            let name = name.as_str().unwrap(); let destination = bundle.join(name); fs::create_dir_all(destination.parent().unwrap()).unwrap();
            fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../integrations/factory/reporting").join(name), destination).unwrap();
        }
        let before = scan(&bundle).unwrap();
        let record = dispatch(&paths, "fork", json!({"requestId":"factory-fork","bundleId":"forge-work-report-presets"})).unwrap();
        assert_eq!(scan(&bundle).unwrap(), before);
        assert!(fs::read_to_string(path(&record["packageDirectory"]).join("index.mjs")).unwrap().contains("new URL('./skills/', import.meta.url)"));
        assert_eq!(record["source"]["type"], "factory");
        assert!(dispatch(&paths, "fork", json!({"requestId":"wrong","bundleId":"unknown"})).unwrap_err().contains("NOT_ALLOWLISTED"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn install_wal_preserves_uncertain_receipt_blocks_conflicts_and_reconciles_without_active_claim() {
        let (root, paths, source) = fixture(); let record = imported(&paths, &source, "base");
        let begin = json!({"requestId":"install-one","id":record["id"],"revision":record["revision"],"profile":"synthetic-profile","operation":"install","previousEnabled":false});
        dispatch(&paths, "install-begin", begin.clone()).unwrap();
        assert!(dispatch(&paths, "install-begin", json!({"requestId":"install-two","id":record["id"],"revision":record["revision"],"profile":"synthetic-profile","operation":"activate"})).unwrap_err().contains("PENDING"));
        dispatch(&paths, "install-finish", json!({"requestId":"install-one","outcome":"uncertain","officialReceipt":{"status":"unknown"}})).unwrap();
        assert!(dispatch(&paths, "candidate", json!({"requestId":"upgrade","id":record["id"],"baseRevision":record["revision"],"version":"1.1.0"})).unwrap_err().contains("RECONCILE"));
        assert!(dispatch(&paths, "install-finish", json!({"requestId":"install-one","outcome":"succeeded","officialReceipt":{"token":"synthetic"}})).unwrap_err().contains("RECEIPT_INVALID"));
        dispatch(&paths, "install-finish", json!({"requestId":"install-one","outcome":"succeeded","officialReceipt":{"name":"@synthetic/plugin","enabled":true}})).unwrap();
        let list = dispatch(&paths, "list", json!({})).unwrap(); assert_eq!(list["installRecords"][0]["outcome"], "succeeded"); assert!(list["versions"][0].get("active").is_none());
        assert!(paths.component("extensions-vault").join("installs/install-one/finish.json").is_file());
        assert!(paths.component("extensions-vault").join("installs/install-one/reconciled.json").is_file());
        let previous_spec = format!("link:{}", record["packageDirectory"].as_str().unwrap());
        let disabled = dispatch(&paths, "install-begin", json!({"requestId":"disable","id":record["id"],"revision":record["revision"],"profile":"synthetic-profile","operation":"disable","previousRevision":record["revision"],"previousEnabled":true,"previousSpec":previous_spec})).unwrap();
        assert_eq!(disabled["previousSpec"], previous_spec);
        assert!(validate_previous_spec(&Vault::new(&paths).unwrap(), "https://example.test/secret", "@synthetic/plugin").is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn bad_paths_cross_package_dependencies_and_changed_installed_files_are_rejected() {
        let (root, paths, source) = fixture(); let mut manifest = read_json(&source.join("package.json")).unwrap();
        manifest["dependencies"] = json!({"borrowed":"file:../other"}); fs::write(source.join("package.json"), manifest.to_string()).unwrap();
        assert!(dispatch(&paths, "inspect", json!({"directory":source,"kind":"plugin"})).unwrap_err().contains("PACKAGE_PATH_ESCAPE"));
        manifest["dependencies"] = json!({}); fs::write(source.join("package.json"), manifest.to_string()).unwrap();
        let record = imported(&paths, &source, "base"); fs::write(path(&record["packageDirectory"]).join("index.mjs"), "tampered").unwrap();
        assert!(dispatch(&paths, "install-begin", json!({"requestId":"bad","id":record["id"],"revision":record["revision"],"profile":"test","operation":"activate"})).unwrap_err().contains("SNAPSHOT_CHANGED"));
        assert!(!paths.component("extensions-vault").join("installs/bad").exists());
        assert!(identifier("../escape").is_err()); assert!(segment("file.txt:stream").is_err()); assert!(segment("CON.txt").is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn stale_lock_and_incomplete_operation_are_visible_and_never_cleared_automatically() {
        let (root, paths, source) = fixture(); let state = paths.component("extensions-vault"); mkdir(&state).unwrap();
        write_new(&state.join("mutation.lock"), &json!({"requestId":"interrupted","pid":0,"begunAt":"2000-01-01"})).unwrap();
        let op = state.join("operations/interrupted"); mkdir(&op).unwrap(); write_new(&op.join("request.json"), &json!({"requestId":"interrupted","action":"import","inputHash":"synthetic"})).unwrap();
        assert!(dispatch(&paths, "import", json!({"requestId":"new","directory":source,"kind":"plugin"})).unwrap_err().contains("LOCKED"));
        let list = dispatch(&paths, "list", json!({})).unwrap(); assert_eq!(list["lock"]["requestId"], "interrupted"); assert_eq!(list["pendingOperations"].as_array().unwrap().len(), 1);
        assert!(state.join("mutation.lock").is_file()); fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn linked_sources_cannot_escape_the_local_package() {
        let (root, paths, source) = fixture(); let outside = root.join("outside"); fs::create_dir(&outside).unwrap();
        #[cfg(windows)] std::os::windows::fs::symlink_dir(&outside, source.join("redirect")).or_else(|_| {
            use std::os::windows::process::CommandExt;
            let status = std::process::Command::new("cmd").creation_flags(0x08000000).args(["/c", "mklink", "/J"]).arg(source.join("redirect")).arg(&outside).output()?;
            if status.status.success() { Ok(()) } else { Err(std::io::Error::other("junction failed")) }
        }).unwrap();
        #[cfg(not(windows))] std::os::unix::fs::symlink(&outside, source.join("redirect")).unwrap();
        assert!(dispatch(&paths, "inspect", json!({"directory":source,"kind":"plugin"})).unwrap_err().contains("LINK_DENIED"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn strict_candidate_semver_and_raw_skill_limits_are_enforced() {
        for version in ["1.0", "01.0.0", "1.0.0-01", "1.0.0-a..b", "1.0.0+", "1.0.0+build+extra", "1.0.0-a_b"] { assert!(semver(version).is_err(), "{version}"); }
        for version in ["1.0.0", "1.2.3-alpha.1", "2.0.0+build.01", "2.0.0-rc.2+build-a"] { assert!(semver(version).is_ok(), "{version}"); }
    }
    #[test]
    fn inspected_source_hash_pins_import_and_original_raw_skill_before_any_writes() {
        let (root, paths, source) = fixture();
        let inspected = dispatch(&paths, "inspect", json!({"directory":source,"kind":"plugin"})).unwrap();
        fs::write(source.join("index.mjs"), "changed after inspect").unwrap();
        assert!(dispatch(&paths, "import", json!({"requestId":"changed","directory":source,"kind":"plugin","expectedSha256":inspected["sha256"]})).unwrap_err().contains("INSPECTED_SOURCE_CHANGED"));
        assert!(!paths.component("extensions-vault").exists());
        let raw = root.join("raw"); fs::create_dir(&raw).unwrap(); fs::write(raw.join("SKILL.md"), "---\nname: synthetic-raw\ndescription: Example\n---\nOriginal\n").unwrap();
        let checked = dispatch(&paths, "inspect", json!({"directory":raw,"kind":"skill"})).unwrap();
        assert_eq!(checked["sha256"].as_str().unwrap().len(), 64);
        fs::write(raw.join("reference.txt"), "new reference").unwrap();
        assert!(dispatch(&paths, "wrap-skill", json!({"requestId":"changed-raw","directory":raw,"expectedSha256":checked["sha256"]})).unwrap_err().contains("INSPECTED_SOURCE_CHANGED"));
        assert!(!paths.component("extensions-vault").exists());
        let fresh = dispatch(&paths, "inspect", json!({"directory":raw,"kind":"skill"})).unwrap();
        let wrapped = dispatch(&paths, "wrap-skill", json!({"requestId":"fresh-raw","directory":raw,"expectedSha256":fresh["sha256"]})).unwrap();
        assert_eq!(wrapped["source"]["upstreamSha256"], fresh["sha256"]);
        assert_ne!(wrapped["sha256"], fresh["sha256"]);
        fs::remove_dir_all(root).unwrap();
    }
}
