use crate::portable::PortablePaths;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::PathBuf;

const MAX_FILE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteCandidate {
    path: String,
    content: String,
    call_seq: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactCheck {
    path: String,
    status: &'static str,
    message: String,
    expected_sha256: Option<String>,
    actual_sha256: Option<String>,
    call_seq: u64,
}

pub fn verify(
    paths: &PortablePaths,
    scene_roots: &[PathBuf],
    directory: &str,
    candidates: Vec<WriteCandidate>,
) -> Result<Vec<ArtifactCheck>, String> {
    if candidates.len() > 128
        || candidates
            .iter()
            .map(|candidate| candidate.content.len())
            .sum::<usize>()
            > MAX_FILE_BYTES
    {
        return Err("本次文件核验超过 128 项或 16 MiB 限制".into());
    }
    let directory =
        dunce::canonicalize(directory).map_err(|e| format!("目标工作目录不可用 {e}"))?;
    let mut roots = scene_roots.to_vec();
    roots.push(paths.workspace_dir.clone());
    roots.push(paths.root.join("场景工作区"));
    if !roots.iter().any(|root| directory.starts_with(root)) {
        return Err("核验目录必须属于已保存的工作区".into());
    }
    Ok(candidates
        .into_iter()
        .map(|candidate| {
            let requested = PathBuf::from(&candidate.path);
            let target = if requested.is_absolute() {
                requested
            } else {
                directory.join(requested)
            };
            let expected_sha256 = format!("{:x}", Sha256::digest(candidate.content.as_bytes()));
            let mut check = ArtifactCheck {
                path: target.to_string_lossy().into_owned(),
                status: "error",
                message: String::new(),
                expected_sha256: Some(expected_sha256),
                actual_sha256: None,
                call_seq: candidate.call_seq,
            };
            let resolved = match paths.resolve_document(&check.path, false, scene_roots) {
                Ok(path) if path.starts_with(&directory) => path,
                Ok(_) => {
                    check.status = "unknown";
                    check.message = "该文件位于本目标目录之外".into();
                    return check;
                }
                Err(error) => {
                    check.status = "unknown";
                    check.message = format!("文件路径无法核验 {error}");
                    return check;
                }
            };
            let file = match std::fs::File::open(&resolved) {
                Ok(file) => file,
                Err(error) => {
                    check.status = if error.kind() == std::io::ErrorKind::NotFound {
                        "fail"
                    } else {
                        "error"
                    };
                    check.message = format!("文件读取失败 {error}");
                    return check;
                }
            };
            let mut bytes = Vec::new();
            if let Err(error) = file
                .take((MAX_FILE_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
            {
                check.message = error.to_string();
                return check;
            }
            if bytes.len() > MAX_FILE_BYTES {
                check.message = "文件超过 16 MiB 核验限制".into();
                return check;
            }
            check.actual_sha256 = Some(format!("{:x}", Sha256::digest(&bytes)));
            check.status = if check.actual_sha256 == check.expected_sha256 {
                "pass"
            } else {
                "fail"
            };
            check.message = if check.status == "pass" {
                "文件内容与本次 write 完全一致"
            } else {
                "当前文件内容已发生变化"
            }
            .into();
            check
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_current_bytes_missing_changed_and_outside_files() {
        let root = std::env::temp_dir().join(format!("forge-verify-{}", uuid::Uuid::new_v4()));
        let paths = PortablePaths::create(root.clone()).unwrap();
        std::fs::write(paths.workspace_dir.join("结果.md"), "完成").unwrap();
        let candidates = [
            ("结果.md", "完成"),
            ("结果.md", "旧版本"),
            ("missing.md", "内容"),
            ("../data/app/test.md", "x"),
        ]
        .into_iter()
        .map(|(path, content)| WriteCandidate {
            path: path.into(),
            content: content.into(),
            call_seq: 6,
        })
        .collect();
        let checks = verify(
            &paths,
            &[],
            &paths.workspace_dir.to_string_lossy(),
            candidates,
        )
        .unwrap();
        assert_eq!(
            checks.iter().map(|check| check.status).collect::<Vec<_>>(),
            ["pass", "fail", "fail", "unknown"]
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
