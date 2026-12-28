//! Isolated Git Worktree & Non-Code Output Manager + EU AI Act Art. 50 Provenance (`L-1`).

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{sanitize_slug, spill_output_if_large};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedWorkspace {
    pub worktree_path: PathBuf,
    pub worktree_branch: Option<String>,
    pub repo_root: Option<PathBuf>,
    pub is_git_worktree: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeDiffFileDto {
    pub path: String,
    pub status: String,
    pub insertions: i64,
    pub deletions: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeDiffDto {
    pub worktree_path: String,
    pub branch: Option<String>,
    pub is_git_worktree: bool,
    pub files_changed: i64,
    pub insertions: i64,
    pub deletions: i64,
    pub files: Vec<WorktreeDiffFileDto>,
    pub unified_diff: String,
    pub spill_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeMergeReceiptDto {
    pub merged: bool,
    pub commit_sha: Option<String>,
    pub branch: Option<String>,
    pub target_branch: Option<String>,
    pub ai_generated_by_trailer: Option<String>,
    pub provenance_file: Option<String>,
    pub blake3_hash: String,
    pub preserved_ai_provenance: bool,
}

pub fn worktrees_root_dir() -> PathBuf {
    if let Ok(ov) = std::env::var("SKILLPASS_WORKTREES_DIR")
        && !ov.trim().is_empty()
    {
        return PathBuf::from(ov.trim());
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".skillpass").join("worktrees")
}

pub fn outputs_root_dir() -> PathBuf {
    if let Ok(ov) = std::env::var("SKILLPASS_OUTPUTS_DIR")
        && !ov.trim().is_empty()
    {
        return PathBuf::from(ov.trim());
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".skillpass").join("outputs")
}

fn detect_git_root(dir: &Path) -> Option<PathBuf> {
    if !dir.exists() {
        return None;
    }
    let out = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(dir)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s))
    }
}

pub fn prepare_task_workspace(
    folder_path_opt: Option<&str>,
    project_id: &str,
    task_id: &str,
    agent_slug: &str,
) -> Result<PreparedWorkspace> {
    let git_root = folder_path_opt.and_then(|p| detect_git_root(Path::new(p)));
    if let Some(root) = git_root {
        let p_slug = sanitize_slug(project_id);
        let t_slug = sanitize_slug(task_id);
        let a_slug = sanitize_slug(agent_slug);
        let branch = format!("sp/{t_slug}-{a_slug}");
        let wt_path = worktrees_root_dir()
            .join(p_slug)
            .join(format!("{t_slug}-{a_slug}"));
        if let Some(parent) = wt_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        if wt_path.exists() {
            let _ = Command::new("git")
                .args(["worktree", "remove", "--force", &wt_path.to_string_lossy()])
                .current_dir(&root)
                .output();
            if wt_path.exists() {
                let _ = std::fs::remove_dir_all(&wt_path);
            }
        }
        let status = Command::new("git")
            .args([
                "worktree",
                "add",
                "-B",
                &branch,
                &wt_path.to_string_lossy(),
                "HEAD",
            ])
            .current_dir(&root)
            .output()
            .context("Failed to execute git worktree add")?;
        if !status.status.success() {
            bail!(
                "git worktree add failed: {}",
                String::from_utf8_lossy(&status.stderr).trim()
            );
        }
        Ok(PreparedWorkspace {
            worktree_path: wt_path,
            worktree_branch: Some(branch),
            repo_root: Some(root),
            is_git_worktree: true,
        })
    } else {
        let out_dir = outputs_root_dir().join(sanitize_slug(task_id));
        std::fs::create_dir_all(&out_dir)?;
        Ok(PreparedWorkspace {
            worktree_path: out_dir,
            worktree_branch: None,
            repo_root: None,
            is_git_worktree: false,
        })
    }
}

pub fn get_worktree_diff(
    worktree_path: &Path,
    branch: Option<&str>,
    spill_base_dir: &Path,
    task_id: &str,
) -> Result<WorktreeDiffDto> {
    if !worktree_path.exists() {
        bail!("Worktree path does not exist: {}", worktree_path.display());
    }
    let is_git = detect_git_root(worktree_path).is_some();
    if !is_git {
        let mut files = Vec::new();
        for entry in walkdir::WalkDir::new(worktree_path)
            .max_depth(4)
            .into_iter()
            .flatten()
        {
            if entry.file_type().is_file() {
                let rel = entry
                    .path()
                    .strip_prefix(worktree_path)
                    .unwrap_or(entry.path())
                    .to_string_lossy()
                    .to_string();
                files.push(WorktreeDiffFileDto {
                    path: rel,
                    status: "added".to_string(),
                    insertions: 0,
                    deletions: 0,
                });
            }
        }
        return Ok(WorktreeDiffDto {
            worktree_path: worktree_path.to_string_lossy().to_string(),
            branch: None,
            is_git_worktree: false,
            files_changed: files.len() as i64,
            insertions: 0,
            deletions: 0,
            files,
            unified_diff: String::new(),
            spill_ref: None,
        });
    }

    let numstat = Command::new("git")
        .args(["diff", "--numstat", "HEAD"])
        .current_dir(worktree_path)
        .output()?;
    let mut files = Vec::new();
    let mut ins_total = 0_i64;
    let mut del_total = 0_i64;
    for line in String::from_utf8_lossy(&numstat.stdout).lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() >= 3 {
            let ins = cols[0].parse::<i64>().unwrap_or(0);
            let del = cols[1].parse::<i64>().unwrap_or(0);
            ins_total += ins;
            del_total += del;
            files.push(WorktreeDiffFileDto {
                path: cols[2].to_string(),
                status: "modified".to_string(),
                insertions: ins,
                deletions: del,
            });
        }
    }

    // Include untracked files
    let untracked = Command::new("git")
        .args(["ls-files", "--others", "--exclude-standard"])
        .current_dir(worktree_path)
        .output()?;
    for line in String::from_utf8_lossy(&untracked.stdout).lines() {
        let p = line.trim();
        if !p.is_empty() && !files.iter().any(|f| f.path == p) {
            files.push(WorktreeDiffFileDto {
                path: p.to_string(),
                status: "added".to_string(),
                insertions: 0,
                deletions: 0,
            });
        }
    }

    let diff_out = Command::new("git")
        .args(["diff", "HEAD"])
        .current_dir(worktree_path)
        .output()?;
    let raw_diff = String::from_utf8_lossy(&diff_out.stdout).to_string();
    let (unified_diff, spill_ref) =
        spill_output_if_large(spill_base_dir, task_id, "worktree_diff", &raw_diff);

    Ok(WorktreeDiffDto {
        worktree_path: worktree_path.to_string_lossy().to_string(),
        branch: branch.map(String::from),
        is_git_worktree: true,
        files_changed: files.len() as i64,
        insertions: ins_total,
        deletions: del_total,
        files,
        unified_diff,
        spill_ref,
    })
}

/// Computes BLAKE3 digest over sorted output files and writes C2PA-compatible `.sp-provenance.json` (`L-1`).
pub fn write_output_provenance(
    output_dir: &Path,
    task_id: &str,
    agent_name: &str,
    agent_model: &str,
    human_editorial_override: bool,
) -> Result<(PathBuf, String)> {
    let mut entries = Vec::new();
    let mut hasher = blake3::Hasher::new();
    for entry in walkdir::WalkDir::new(output_dir)
        .max_depth(6)
        .sort_by_file_name()
        .into_iter()
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy();
        if name == ".sp-provenance.json" {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(output_dir)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .to_string();
        if let Ok(bytes) = std::fs::read(entry.path()) {
            hasher.update(rel.as_bytes());
            hasher.update(&bytes);
            entries.push(json!({
                "path": rel,
                "size_bytes": bytes.len(),
                "blake3": blake3::hash(&bytes).to_hex().to_string(),
            }));
        }
    }
    let digest = hasher.finalize().to_hex().to_string();
    let prov = json!({
        "schema": "skillpass.ai_provenance.v1",
        "task_id": task_id,
        "c2pa_compatible": true,
        "eu_ai_act_art50": !human_editorial_override,
        "human_editorial_override_art50_4": human_editorial_override,
        "preserved_ai_provenance": true,
        "generator_agent": agent_name,
        "generator_model": agent_model,
        "bundle_blake3": digest,
        "generated_at_ms": crate::now_unix_ms(),
        "files": entries,
    });
    let prov_path = output_dir.join(".sp-provenance.json");
    std::fs::write(&prov_path, serde_json::to_vec_pretty(&prov)?)?;
    Ok((prov_path, digest))
}

fn find_repo_root_for_worktree(worktree_path: &Path) -> Option<PathBuf> {
    let out = Command::new("git")
        .args(["rev-parse", "--git-common-dir"])
        .current_dir(worktree_path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let common_raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let common_path = PathBuf::from(&common_raw);
    let abs = if common_path.is_absolute() {
        common_path
    } else {
        worktree_path.join(common_path)
    };
    abs.parent().map(|p| p.to_path_buf())
}

pub fn merge_worktree(
    worktree_path: &Path,
    branch: Option<&str>,
    task_id: &str,
    commit_title: &str,
    agent_name: &str,
    agent_model: &str,
    human_editorial_override: bool,
) -> Result<WorktreeMergeReceiptDto> {
    let is_git = detect_git_root(worktree_path).is_some() && branch.is_some();
    if !is_git {
        let (prov_path, hash) = write_output_provenance(
            worktree_path,
            task_id,
            agent_name,
            agent_model,
            human_editorial_override,
        )?;
        return Ok(WorktreeMergeReceiptDto {
            merged: true,
            commit_sha: None,
            branch: None,
            target_branch: None,
            ai_generated_by_trailer: None,
            provenance_file: Some(prov_path.to_string_lossy().to_string()),
            blake3_hash: hash,
            preserved_ai_provenance: true,
        });
    }

    let br = branch.unwrap();
    let repo_root = find_repo_root_for_worktree(worktree_path)
        .ok_or_else(|| anyhow::anyhow!("Could not resolve parent git repository for worktree"))?;

    let trailer = if human_editorial_override {
        None
    } else {
        Some(if agent_model.trim().is_empty() {
            format!("AI-Generated-By: {agent_name}")
        } else {
            format!("AI-Generated-By: {agent_name} ({agent_model})")
        })
    };

    // Stage & commit any changes in the worktree
    let _ = Command::new("git")
        .args(["add", "-A"])
        .current_dir(worktree_path)
        .output()?;
    let st = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(worktree_path)
        .output()?;
    if !String::from_utf8_lossy(&st.stdout).trim().is_empty() {
        let mut msg = commit_title.trim().to_string();
        if let Some(ref tr) = trailer {
            msg.push_str(&format!(
                "\n\n{tr}\nCo-Authored-By: SkillPass Agent ({agent_name}) <agent@skillpass.space>"
            ));
        }
        let c_out = Command::new("git")
            .args(["commit", "-m", &msg])
            .current_dir(worktree_path)
            .output()?;
        if !c_out.status.success() {
            bail!(
                "git commit in worktree failed: {}",
                String::from_utf8_lossy(&c_out.stderr).trim()
            );
        }
    }

    let target_out = Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(&repo_root)
        .output()?;
    let target_branch = String::from_utf8_lossy(&target_out.stdout).trim().to_string();

    let mut merge_msg = format!("Merge branch '{br}': {}", commit_title.trim());
    if let Some(ref tr) = trailer {
        merge_msg.push_str(&format!(
            "\n\n{tr}\nCo-Authored-By: SkillPass Agent ({agent_name}) <agent@skillpass.space>"
        ));
    }
    let m_out = Command::new("git")
        .args(["merge", "--no-ff", br, "-m", &merge_msg])
        .current_dir(&repo_root)
        .output()?;
    if !m_out.status.success() {
        bail!(
            "git merge failed: {}",
            String::from_utf8_lossy(&m_out.stderr).trim()
        );
    }

    let sha_out = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(&repo_root)
        .output()?;
    let commit_sha = String::from_utf8_lossy(&sha_out.stdout).trim().to_string();
    let b3 = blake3::hash(commit_sha.as_bytes()).to_hex().to_string();

    let _ = discard_worktree(Some(&repo_root), worktree_path, Some(br));

    Ok(WorktreeMergeReceiptDto {
        merged: true,
        commit_sha: Some(commit_sha),
        branch: Some(br.to_string()),
        target_branch: Some(target_branch),
        ai_generated_by_trailer: trailer,
        provenance_file: None,
        blake3_hash: b3,
        preserved_ai_provenance: true,
    })
}

pub fn discard_worktree(
    repo_root_opt: Option<&Path>,
    worktree_path: &Path,
    branch_opt: Option<&str>,
) -> Result<()> {
    let resolved_root = repo_root_opt
        .map(|p| p.to_path_buf())
        .or_else(|| find_repo_root_for_worktree(worktree_path));

    if let Some(root) = resolved_root {
        if worktree_path.exists() {
            let _ = Command::new("git")
                .args(["worktree", "remove", "--force", &worktree_path.to_string_lossy()])
                .current_dir(&root)
                .output();
        }
        if let Some(br) = branch_opt
            && br.starts_with("sp/")
        {
            let _ = Command::new("git")
                .args(["branch", "-D", br])
                .current_dir(&root)
                .output();
        }
    }
    if worktree_path.exists() {
        let _ = std::fs::remove_dir_all(worktree_path);
    }
    Ok(())
}

pub const MAX_FILES_PER_PR: usize = 15;

/// Enforces BütyökAI `M5` worker worktree guardrails:
/// - Rejects diffs exceeding `MAX_FILES_PER_PR` (15 files — must split into lanes)
/// - Rejects worker edits to version manifests (`Cargo.toml` / `package.json` `version`) unless `allow_version_bump`
pub fn enforce_worker_worktree_guardrails(
    diff: &WorktreeDiffDto,
    allow_version_bump: bool,
) -> Result<()> {
    if diff.files.len() > MAX_FILES_PER_PR {
        bail!(
            "MAX_FILES_PER_PR_EXCEEDED: diff touches {} files (limit {MAX_FILES_PER_PR}); split task into smaller lanes",
            diff.files.len()
        );
    }
    if !allow_version_bump {
        let touched_manifest = diff.files.iter().find(|f| {
            let p = f.path.replace('\\', "/");
            let fname = p.rsplit('/').next().unwrap_or(&p);
            matches!(fname, "Cargo.toml" | "package.json" | "tauri.conf.json")
        });
        if let Some(mf) = touched_manifest {
            let mut in_manifest = false;
            for line in diff.unified_diff.lines() {
                if line.starts_with("+++ b/") || line.starts_with("diff --git ") {
                    in_manifest = line.ends_with("Cargo.toml")
                        || line.ends_with("package.json")
                        || line.ends_with("tauri.conf.json");
                    continue;
                }
                if in_manifest
                    && line.starts_with('+')
                    && !line.starts_with("+++")
                    && (line.contains("\"version\"")
                        || line.trim_start_matches('+').trim_start().starts_with("version"))
                {
                    bail!(
                        "VERSION_BUMP_FORBIDDEN_FOR_WORKER: worker may not alter version field in {}",
                        mf.path
                    );
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn init_temp_repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sp_wt_repo_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Command::new("git").args(["init", "-b", "main"]).current_dir(&dir).output().unwrap();
        Command::new("git").args(["config", "user.email", "test@skillpass.space"]).current_dir(&dir).output().unwrap();
        Command::new("git").args(["config", "user.name", "Test User"]).current_dir(&dir).output().unwrap();
        std::fs::write(dir.join("hello.txt"), "initial").unwrap();
        Command::new("git").args(["add", "."]).current_dir(&dir).output().unwrap();
        Command::new("git").args(["commit", "-m", "init"]).current_dir(&dir).output().unwrap();
        dir
    }

    #[test]
    fn worktree_lifecycle_merge_adds_art50_trailers() {
        let repo = init_temp_repo();
        let wt_root = std::env::temp_dir().join(format!(
            "sp_wt_out_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        let ws = prepare_task_workspace(
            Some(&repo.to_string_lossy()),
            "prj_t",
            "tsk_m1",
            "Claude Code",
        )
        .unwrap();
        assert!(ws.is_git_worktree);
        std::fs::write(ws.worktree_path.join("feature.rs"), "pub fn ok() -> bool { true }\n").unwrap();

        let diff = get_worktree_diff(
            &ws.worktree_path,
            ws.worktree_branch.as_deref(),
            &wt_root,
            "tsk_m1",
        )
        .unwrap();
        assert_eq!(diff.files_changed, 1);

        let receipt = merge_worktree(
            &ws.worktree_path,
            ws.worktree_branch.as_deref(),
            "tsk_m1",
            "Add feature",
            "Claude Code",
            "claude-sonnet-4",
            false,
        )
        .unwrap();
        assert!(receipt.merged);
        assert!(receipt.ai_generated_by_trailer.unwrap().contains("AI-Generated-By: Claude Code"));

        let log = Command::new("git")
            .args(["log", "-1", "--format=%B"])
            .current_dir(&repo)
            .output()
            .unwrap();
        let log_str = String::from_utf8_lossy(&log.stdout);
        assert!(log_str.contains("AI-Generated-By: Claude Code (claude-sonnet-4)"));
        assert!(log_str.contains("Co-Authored-By: SkillPass Agent (Claude Code)"));

        let _ = std::fs::remove_dir_all(&repo);
        let _ = std::fs::remove_dir_all(&wt_root);
    }

    #[test]
    fn non_code_output_writes_provenance_json() {
        let dir = std::env::temp_dir().join(format!(
            "sp_noncode_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("summary.md"), "# Report\nDone").unwrap();
        let receipt = merge_worktree(&dir, None, "tsk_doc", "Report", "Codex", "gpt-5-codex", false).unwrap();
        assert!(receipt.preserved_ai_provenance);
        let p = PathBuf::from(receipt.provenance_file.unwrap());
        let txt = std::fs::read_to_string(&p).unwrap();
        assert!(txt.contains("\"preserved_ai_provenance\": true"));
        assert!(txt.contains("\"eu_ai_act_art50\": true"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
