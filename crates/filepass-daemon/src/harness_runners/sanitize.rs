//! Legal `L-3` External CLI Hard-Block Gate & Worktree Sanitizer.
//!
//! Because external CLIs (`Codex`, `Claude Code`, `Antigravity`) read `<worktree>` directly,
//! masking only the prompt brief is NOT sufficient. This module enforces:
//! 1. Store-managed builds (`SP_STORE_BUILD`): external host CLIs disabled.
//! 2. `P3`/`P4`, `local_only`, and `sector:*` (`Üttv.`, `Eüak.`, `Hpt.`): hard-blocked on cloud CLIs.
//! 3. `D3`/`NDA`: requires verified `business`/`enterprise`/`api` DPA + `nda_approved` scope
//!    (`training_opt_out_verified` alone NEVER overrides NDA).
//! 4. Personal/consumer BYO accounts: capped at `D0-D1` + `P0`.
//! 5. Worktree sanitization: strips `.env*`, `*.pem`, `*.key`, `*secret*`, `*credential*`,
//!    `id_rsa*`, `id_ed25519*`, `vault/` dirs, and redacts raw secrets/PII for `D2`/`P1-P2`.

use std::path::Path;

use anyhow::Result;
use filepass_vault::VaultManager;
use filepass_vault::pii::PiiRedactionPolicy;
use filepass_vault::superapp::{ProjectDto, ProjectTaskDto};
use serde::{Deserialize, Serialize};

use super::{BYO_PROVIDER_NOTICE, HarnessKind};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SanitizeGateDecision {
    pub allowed: bool,
    pub error_code: Option<String>,
    pub reason: String,
    pub d_level: u8,
    pub p_level: u8,
    pub is_nda: bool,
    pub is_local_only: bool,
    pub sector_tags: Vec<String>,
    pub detected_tags: Vec<String>,
    pub byo_provider_notice: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WorktreeSanitizeReport {
    pub removed_paths: Vec<String>,
    pub redacted_files: Vec<String>,
    pub secrets_redacted_count: usize,
    pub pii_tokens_count: usize,
    #[serde(default)]
    pub prompt_pii_tokens: usize,
    #[serde(default)]
    pub prompt_secrets_redacted: usize,
}

/// Applies `AnonimPass` (`full_anonim` on `D2+`/`P1+`, default secret redaction on `D0-D1`)
/// to any task brief before it leaves for an external cloud CLI (`Codex`, `Claude Code`, `Antigravity`, `ACP`).
pub fn redact_brief_for_cloud_cli(
    vault: &VaultManager,
    task_id: &str,
    brief: &str,
    d_level: u8,
    p_level: u8,
) -> (String, usize, usize) {
    let policy = if d_level >= 2 || p_level >= 1 {
        PiiRedactionPolicy::full_anonim()
    } else {
        PiiRedactionPolicy::default()
    };
    match vault.redact_for_ai(brief, &policy, Some(task_id)) {
        Ok(res) => (res.redacted_text, res.pii_tokens_count, res.secrets_redacted_count),
        Err(_) => (brief.to_string(), 0, 0),
    }
}

/// Rehydrates `AnonimPass` tokens locally after receiving output from a cloud CLI.
#[allow(dead_code)]
pub fn rehydrate_harness_text(vault: &VaultManager, task_id: &str, text: &str) -> String {
    vault
        .rehydrate_from_ai(text, None, Some(task_id))
        .unwrap_or_else(|_| text.to_string())
}

fn canonical_provider_key(agent_provider: &str, kind: HarnessKind) -> &'static str {
    let p = agent_provider.trim().to_ascii_lowercase();
    if p.contains("openai") || p.contains("codex") || kind == HarnessKind::Codex {
        "openai"
    } else if p.contains("anthropic") || p.contains("claude") || kind == HarnessKind::ClaudeCode {
        "anthropic"
    } else if p.contains("google") || p.contains("gemini") || p.contains("antigravity") || kind == HarnessKind::Antigravity {
        "google"
    } else {
        "other"
    }
}

fn collect_classification_signals(
    project: &ProjectDto,
    task: &ProjectTaskDto,
    explicit_tags: &[String],
) -> (u8, u8, bool, bool, Vec<String>, Vec<String>) {
    let mut raw_tokens: Vec<String> = Vec::new();
    for t in &project.tags {
        raw_tokens.push(t.to_ascii_lowercase());
    }
    for t in explicit_tags {
        raw_tokens.push(t.to_ascii_lowercase());
    }
    let combined_text = format!(
        "{} {} {}",
        project.description, task.title, task.description
    )
    .to_ascii_lowercase();
    for word in combined_text.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}')) {
        let w = word.trim_matches(|c: char| c == '#' || c == '"' || c == '\'');
        if w.starts_with("sector:")
            || matches!(
                w,
                "p0" | "p1" | "p2" | "p3" | "p4" | "d0" | "d1" | "d2" | "d3" | "nda" | "local_only" | "local-only" | "ütv." | "üttv." | "üttv" | "eüak." | "eüak" | "hpt." | "hpt"
            )
        {
            raw_tokens.push(w.to_string());
        }
    }

    let mut d_level: u8 = 0;
    let mut p_level: u8 = 0;
    let mut is_nda = false;
    let mut is_local_only = false;
    let mut sector_tags: Vec<String> = Vec::new();
    let mut detected_tags: Vec<String> = Vec::new();

    for tok in raw_tokens {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        if matches!(t, "p4" | "gov:p4") {
            p_level = p_level.max(4);
            detected_tags.push("P4".to_string());
        } else if matches!(t, "p3" | "gov:p3") {
            p_level = p_level.max(3);
            detected_tags.push("P3".to_string());
        } else if matches!(t, "p2" | "gov:p2") {
            p_level = p_level.max(2);
            detected_tags.push("P2".to_string());
        } else if matches!(t, "p1" | "gov:p1") {
            p_level = p_level.max(1);
            detected_tags.push("P1".to_string());
        } else if matches!(t, "d3" | "gov:d3") {
            d_level = d_level.max(3);
            detected_tags.push("D3".to_string());
        } else if matches!(t, "d2" | "gov:d2") {
            d_level = d_level.max(2);
            detected_tags.push("D2".to_string());
        } else if matches!(t, "d1" | "gov:d1") {
            d_level = d_level.max(1);
            detected_tags.push("D1".to_string());
        } else if t == "nda" || t.contains("nda") || t.contains("trade_secret") {
            is_nda = true;
            d_level = d_level.max(3);
            detected_tags.push("NDA".to_string());
        } else if t == "local_only" || t == "local-only" || t.contains("local_only") {
            is_local_only = true;
            detected_tags.push("local_only".to_string());
        } else if t.starts_with("sector:")
            || matches!(t, "üttv" | "üttv." | "uttv" | "eüak" | "eüak." | "euak" | "hpt" | "hpt.")
        {
            let norm = if t.starts_with("sector:") {
                t.to_string()
            } else {
                format!("sector:{}", t.trim_end_matches('.'))
            };
            if !sector_tags.contains(&norm) {
                sector_tags.push(norm.clone());
            }
            detected_tags.push(norm);
        }
    }

    detected_tags.sort();
    detected_tags.dedup();
    (d_level, p_level, is_nda, is_local_only, sector_tags, detected_tags)
}

pub fn evaluate_external_cli_gate(
    vault: &VaultManager,
    project: &ProjectDto,
    task: &ProjectTaskDto,
    kind: HarnessKind,
    agent_provider: &str,
    explicit_tags: &[String],
    is_store_build: bool,
) -> SanitizeGateDecision {
    let (d_level, p_level, is_nda, is_local_only, sector_tags, detected_tags) =
        collect_classification_signals(project, task, explicit_tags);

    if !kind.is_external_cloud_cli() {
        return SanitizeGateDecision {
            allowed: true,
            error_code: None,
            reason: "Local/non-cloud runner permitted.".to_string(),
            d_level,
            p_level,
            is_nda,
            is_local_only,
            sector_tags,
            detected_tags,
            byo_provider_notice: String::new(),
        };
    }

    // 1. Store-managed builds cannot spawn external host CLIs (no download link either).
    if is_store_build {
        return SanitizeGateDecision {
            allowed: false,
            error_code: Some("STORE_BUILD_HOST_CLI_DISABLED".to_string()),
            reason: "External host CLI execution is disabled in Store-managed builds.".to_string(),
            d_level,
            p_level,
            is_nda,
            is_local_only,
            sector_tags,
            detected_tags,
            byo_provider_notice: BYO_PROVIDER_NOTICE.to_string(),
        };
    }

    // 2. Hard-block P3/P4, local_only, and sector:* (Üttv./Eüak./Hpt.) on external cloud CLIs.
    if p_level >= 3 || is_local_only || !sector_tags.is_empty() {
        let mut reasons = Vec::new();
        if p_level >= 3 {
            reasons.push(format!("P{p_level} personal data"));
        }
        if is_local_only {
            reasons.push("local_only".to_string());
        }
        if !sector_tags.is_empty() {
            reasons.push(sector_tags.join(", "));
        }
        return SanitizeGateDecision {
            allowed: false,
            error_code: Some("L3_DATA_CLASSIFICATION_BLOCKED".to_string()),
            reason: format!(
                "External cloud CLI ({}) blocked by L-3 data protection gate ({}). Use LocalAgentLoopDriver or EU Cosmos instead.",
                kind.as_str(),
                reasons.join(" + ")
            ),
            d_level,
            p_level,
            is_nda,
            is_local_only,
            sector_tags,
            detected_tags,
            byo_provider_notice: BYO_PROVIDER_NOTICE.to_string(),
        };
    }

    // Check BYO provider account hygiene in gov_provider_accounts
    let provider_key = canonical_provider_key(agent_provider, kind);
    let accounts = vault.list_provider_accounts().unwrap_or_default();
    let matching: Vec<_> = accounts
        .into_iter()
        .filter(|a| {
            let ap = a.provider.trim().to_ascii_lowercase();
            ap == provider_key || ap.contains(provider_key) || ap == kind.as_str()
        })
        .collect();

    let has_business_dpa = matching.iter().any(|a| {
        matches!(a.account_tier.as_str(), "business" | "enterprise" | "api")
            && !a.contract_snapshot_evidence_id.trim().is_empty()
    });
    let has_nda_approval = matching.iter().any(|a| {
        matches!(a.account_tier.as_str(), "business" | "enterprise" | "api")
            && !a.contract_snapshot_evidence_id.trim().is_empty()
            && a.access_scope.to_ascii_lowercase().contains("nda_approved")
    });
    let is_personal_account = matching.is_empty()
        || matching.iter().all(|a| a.account_tier == "personal");

    // 3. D3 / NDA requires BOTH verified business/enterprise/api DPA AND explicit nda_approved scope.
    //    NOTE: training_opt_out_verified alone NEVER overrides NDA!
    if d_level >= 3 || is_nda {
        if !has_nda_approval {
            return SanitizeGateDecision {
                allowed: false,
                error_code: Some("L3_NDA_DPA_REQUIRED".to_string()),
                reason: format!(
                    "D3/NDA task blocked for external cloud CLI ({}). Verified business/enterprise/api DPA snapshot AND access_scope containing 'nda_approved' are required (training opt-out alone never overrides NDA).",
                    kind.as_str()
                ),
                d_level,
                p_level,
                is_nda,
                is_local_only,
                sector_tags,
                detected_tags,
                byo_provider_notice: BYO_PROVIDER_NOTICE.to_string(),
            };
        }
    }

    // 4. Consumer / personal BYO account hygiene: enforce D0-D1 + P0 ceiling.
    if (d_level >= 2 || p_level >= 1) && (is_personal_account || !has_business_dpa) {
        return SanitizeGateDecision {
            allowed: false,
            error_code: Some("L3_PERSONAL_ACCOUNT_SCOPE_LIMIT".to_string()),
            reason: format!(
                "Personal/unverified BYO account for {} is limited to D0-D1 and P0 data (detected D{d_level}/P{p_level}). Add a verified business/enterprise/api DPA account in GovPass or use a local model.",
                kind.as_str()
            ),
            d_level,
            p_level,
            is_nda,
            is_local_only,
            sector_tags,
            detected_tags,
            byo_provider_notice: BYO_PROVIDER_NOTICE.to_string(),
        };
    }

    SanitizeGateDecision {
        allowed: true,
        error_code: None,
        reason: "External CLI permitted under L-3 policy.".to_string(),
        d_level,
        p_level,
        is_nda,
        is_local_only,
        sector_tags,
        detected_tags,
        byo_provider_notice: BYO_PROVIDER_NOTICE.to_string(),
    }
}

fn is_forbidden_secret_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".p12")
        || lower.ends_with(".pfx")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
        || lower.contains("secret")
        || lower.contains("credential")
}

fn is_text_like_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase()) else {
        return false;
    };
    matches!(
        ext.as_str(),
        "txt" | "md" | "json" | "yaml" | "yml" | "toml" | "ini" | "cfg" | "csv" | "log" | "ts" | "tsx" | "js" | "jsx" | "rs" | "py" | "go" | "java" | "cs" | "php" | "sql" | "xml" | "html"
    )
}

/// Removes sensitive files/dirs inside an isolated worktree BEFORE launching an external CLI.
/// Never modifies `.git/`. For `D2` or `P1-P2`, redacts inline secrets/PII in text files (< 256 KB).
pub fn sanitize_worktree_for_external_cli(
    vault: &VaultManager,
    worktree_path: &Path,
    task_id: &str,
    d_level: u8,
    p_level: u8,
) -> Result<WorktreeSanitizeReport> {
    let mut report = WorktreeSanitizeReport::default();
    if !worktree_path.exists() {
        return Ok(report);
    }

    let mut to_remove_dirs = Vec::new();
    let mut to_remove_files = Vec::new();
    let mut to_scan_files = Vec::new();

    for entry in walkdir::WalkDir::new(worktree_path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".git" && name != "node_modules" && name != "target"
        })
    {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if path == worktree_path {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.file_type().is_dir() {
            if name.eq_ignore_ascii_case("vault") {
                to_remove_dirs.push(path.to_path_buf());
            }
        } else if entry.file_type().is_file() {
            if is_forbidden_secret_filename(&name) {
                to_remove_files.push(path.to_path_buf());
            } else if (d_level >= 2 || p_level >= 1) && is_text_like_ext(path) {
                if let Ok(meta) = entry.metadata()
                    && meta.len() <= 256 * 1024
                {
                    to_scan_files.push(path.to_path_buf());
                }
            }
        }
    }

    for dir in to_remove_dirs {
        if dir.exists() && std::fs::remove_dir_all(&dir).is_ok() {
            let rel = dir.strip_prefix(worktree_path).unwrap_or(&dir).to_string_lossy().to_string();
            report.removed_paths.push(rel);
        }
    }
    for file in to_remove_files {
        if file.exists() && std::fs::remove_file(&file).is_ok() {
            let rel = file.strip_prefix(worktree_path).unwrap_or(&file).to_string_lossy().to_string();
            report.removed_paths.push(rel);
        }
    }

    for file in to_scan_files {
        let Ok(content) = std::fs::read_to_string(&file) else {
            continue;
        };
        let secret_hits = crate::ecc_shield::detect_secret_matches(&content);
        let red_res = vault.redact_for_ai(&content, &PiiRedactionPolicy::default(), Some(task_id));
        if let Ok(res) = red_res {
            if res.secrets_redacted_count > 0 || res.pii_tokens_count > 0 || !secret_hits.is_empty() {
                let mut next = res.redacted_text;
                for (_rule, matched) in &secret_hits {
                    if !matched.is_empty() && next.contains(matched) {
                        next = next.replace(matched, "[REDACTED_SECRET]");
                    }
                }
                if next != content && std::fs::write(&file, next).is_ok() {
                    let rel = file.strip_prefix(worktree_path).unwrap_or(&file).to_string_lossy().to_string();
                    report.redacted_files.push(rel);
                    report.secrets_redacted_count += res.secrets_redacted_count + secret_hits.len();
                    report.pii_tokens_count += res.pii_tokens_count;
                }
            }
        }
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use filepass_vault::superapp::{ProjectDto, ProjectTaskDto};

    fn test_vault() -> VaultManager {
        let dir = std::env::temp_dir().join(format!(
            "sp_l3_test_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        VaultManager::open(dir).unwrap()
    }

    fn dummy_project(vault: &VaultManager, tags: Vec<&str>) -> ProjectDto {
        vault
            .create_project(filepass_vault::superapp::CreateProjectReq {
                name: "Legal Test".into(),
                description: String::new(),
                color: "#2563eb".into(),
                tags: tags.into_iter().map(String::from).collect(),
                ..Default::default()
            })
            .unwrap()
    }

    fn dummy_task(vault: &VaultManager, project_id: &str, title: &str, desc: &str) -> ProjectTaskDto {
        vault
            .create_project_task(
                project_id,
                filepass_vault::superapp::CreateProjectTaskReq {
                    title: title.into(),
                    description: desc.into(),
                    ..Default::default()
                },
            )
            .unwrap()
    }

    #[test]
    fn l3_hard_blocks_p3_p4_local_only_and_sector_tags() {
        let vault = test_vault();
        for tag in ["P3", "P4", "local_only", "sector:uttv", "sector:euak", "sector:hpt"] {
            let proj = dummy_project(&vault, vec![tag]);
            let task = dummy_task(&vault, &proj.id, "Task", "desc");
            let dec = evaluate_external_cli_gate(
                &vault,
                &proj,
                &task,
                HarnessKind::ClaudeCode,
                "anthropic",
                &[],
                false,
            );
            assert!(!dec.allowed, "Expected L-3 block for tag {tag}");
            assert_eq!(dec.error_code.as_deref(), Some("L3_DATA_CLASSIFICATION_BLOCKED"));
        }
    }

    #[test]
    fn l3_d3_nda_requires_dpa_and_nda_approved_not_just_opt_out() {
        let vault = test_vault();
        let proj = dummy_project(&vault, vec!["D3", "NDA"]);
        let task = dummy_task(&vault, &proj.id, "Secret", "Contract");
        // Add account with training_opt_out_verified = true BUT no nda_approved scope
        vault
            .add_provider_account(
                "anthropic",
                "Work Claude",
                "business",
                "cred_1",
                true,
                0,
                "workspace",
                "EU",
                "ev_dpa_1",
            )
            .unwrap();
        let blocked = evaluate_external_cli_gate(
            &vault,
            &proj,
            &task,
            HarnessKind::ClaudeCode,
            "anthropic",
            &[],
            false,
        );
        assert!(!blocked.allowed);
        assert_eq!(blocked.error_code.as_deref(), Some("L3_NDA_DPA_REQUIRED"));

        // Now add account with BOTH DPA evidence AND nda_approved scope -> allowed
        vault
            .add_provider_account(
                "anthropic",
                "Enterprise NDA Claude",
                "enterprise",
                "cred_2",
                true,
                0,
                "workspace,nda_approved",
                "EU",
                "ev_dpa_2",
            )
            .unwrap();
        let allowed = evaluate_external_cli_gate(
            &vault,
            &proj,
            &task,
            HarnessKind::ClaudeCode,
            "anthropic",
            &[],
            false,
        );
        assert!(allowed.allowed, "Expected allowed with DPA + nda_approved");
    }

    #[test]
    fn l3_personal_account_limited_to_d0_d1_p0_and_store_build_blocked() {
        let vault = test_vault();
        let proj_d2 = dummy_project(&vault, vec!["D2"]);
        let task_d2 = dummy_task(&vault, &proj_d2.id, "Internal", "Code");
        vault
            .add_provider_account(
                "openai",
                "Personal Plus",
                "personal",
                "cred_p",
                false,
                30,
                "workspace",
                "US",
                "",
            )
            .unwrap();
        let blocked_d2 = evaluate_external_cli_gate(
            &vault,
            &proj_d2,
            &task_d2,
            HarnessKind::Codex,
            "openai",
            &[],
            false,
        );
        assert!(!blocked_d2.allowed);
        assert_eq!(blocked_d2.error_code.as_deref(), Some("L3_PERSONAL_ACCOUNT_SCOPE_LIMIT"));

        let proj_d0 = dummy_project(&vault, vec!["D0"]);
        let task_d0 = dummy_task(&vault, &proj_d0.id, "Public", "Code");
        let blocked_store = evaluate_external_cli_gate(
            &vault,
            &proj_d0,
            &task_d0,
            HarnessKind::Codex,
            "openai",
            &[],
            true,
        );
        assert!(!blocked_store.allowed);
        assert_eq!(blocked_store.error_code.as_deref(), Some("STORE_BUILD_HOST_CLI_DISABLED"));
    }

    #[test]
    fn worktree_sanitizer_strips_secrets_and_vault_dir() {
        let vault = test_vault();
        let wt = std::env::temp_dir().join(format!(
            "sp_san_wt_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        std::fs::create_dir_all(wt.join("vault")).unwrap();
        std::fs::write(wt.join(".env"), "API_KEY=sk-test-12345").unwrap();
        std::fs::write(wt.join("private.pem"), "-----BEGIN KEY-----").unwrap();
        std::fs::write(wt.join("server.key"), "secretkey").unwrap();
        std::fs::write(wt.join("vault/catalog.db"), "db").unwrap();
        std::fs::write(wt.join("README.md"), "Hello clean repo").unwrap();

        let rep = sanitize_worktree_for_external_cli(&vault, &wt, "tsk_1", 1, 0).unwrap();
        assert!(!wt.join(".env").exists());
        assert!(!wt.join("private.pem").exists());
        assert!(!wt.join("server.key").exists());
        assert!(!wt.join("vault").exists());
        assert!(wt.join("README.md").exists());
        assert!(rep.removed_paths.len() >= 4);
        let _ = std::fs::remove_dir_all(&wt);
    }

    #[test]
    fn anonimpass_redacts_d2_brief_and_rehydrates_locally() {
        let vault = test_vault();
        let _ = vault.init("test-passphrase-123").unwrap();
        let raw = "Contact Dr. Nagy Anna at anna.nagy@example.hu, phone +36 30 555 1234, key sk-1234567890abcdefghijklmnop.";
        let (redacted, pii_count, secret_count) =
            redact_brief_for_cloud_cli(&vault, "tsk_anon_m3", raw, 2, 1);
        assert!(pii_count > 0 || secret_count > 0, "Expected redaction on D2/P1 brief");
        assert!(!redacted.contains("anna.nagy@example.hu"), "Email must be redacted: {redacted}");
        assert!(!redacted.contains("sk-1234567890abcdefghijklmnop"), "Secret must be redacted: {redacted}");

        let restored = rehydrate_harness_text(&vault, "tsk_anon_m3", &redacted);
        assert!(restored.contains("anna.nagy@example.hu"), "Email should rehydrate locally: {restored}");
        assert!(!restored.contains("sk-1234567890abcdefghijklmnop"), "Secrets remain irreversibly redacted");
    }
}
