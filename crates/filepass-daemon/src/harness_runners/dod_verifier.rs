//! Deterministic Definition-of-Done (`DoD Verifier`) & `3-Strike Loop Breaker`.

use std::path::Path;
use std::process::Command;

use anyhow::Result;
use filepass_vault::harness::{
    CreateEscalationReq, EscalationOptionDto, ProjectTaskVerificationDto, RecordVerificationReq,
};
use filepass_vault::superapp::UpdateProjectTaskReq;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::spill_output_if_large;
use crate::{AppState, record_audit_event, schedule_superapp_cloud_sync};

pub const MAX_STRIKES_BEFORE_ESCALATION: i64 = 3;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DodProfile {
    #[serde(default)]
    pub code_commands: Vec<String>,
    #[serde(default)]
    pub required_files: Vec<String>,
    #[serde(default)]
    pub require_all_checklist_done: bool,
    #[serde(default = "default_true")]
    pub run_ecc_shield: bool,
    /// BütyökAI M5 honest test status: when true, marks risky unrun tests as `tests_written_awaiting_approval` instead of false green.
    #[serde(default)]
    pub require_human_test_approval: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum DodRunOutcome {
    AllPassed {
        verifications: Vec<ProjectTaskVerificationDto>,
    },
    RetryWithFeedback {
        strike_count: i64,
        feedback_summary: String,
        verifications: Vec<ProjectTaskVerificationDto>,
    },
    EscalatedThreeStrike {
        strike_count: i64,
        escalation_id: String,
        verifications: Vec<ProjectTaskVerificationDto>,
    },
    TestsWrittenAwaitingApproval {
        verifications: Vec<ProjectTaskVerificationDto>,
    },
}

fn run_shell_cmd(worktree_path: &Path, cmd: &str) -> (i32, String) {
    #[cfg(windows)]
    let out = Command::new("cmd")
        .args(["/C", cmd])
        .current_dir(worktree_path)
        .output();
    #[cfg(not(windows))]
    let out = Command::new("sh")
        .args(["-c", cmd])
        .current_dir(worktree_path)
        .output();
    match out {
        Ok(o) => {
            let code = o.status.code().unwrap_or(-1);
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            )
            .trim()
            .to_string();
            (code, combined)
        }
        Err(e) => (-1, format!("Failed to spawn command: {e}")),
    }
}

fn is_safe_relative_deliverable(worktree_path: &Path, rel: &str) -> Option<std::path::PathBuf> {
    let trimmed = rel.trim();
    if trimmed.is_empty() || trimmed.contains("..") {
        return None;
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return None;
    }
    Some(worktree_path.join(p))
}

pub async fn run_dod_and_handle_strikes(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    thread_id: &str,
    worktree_path: &Path,
    profile: DodProfile,
) -> Result<DodRunOutcome> {
    let spill_base = crate::updater_base_dir(state);
    let mut records: Vec<ProjectTaskVerificationDto> = Vec::new();
    let mut failures: Vec<String> = Vec::new();

    // Update thread to verifying
    let v_ver = state.vault.clone();
    let tid_v = task_id.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        v_ver.update_harness_thread_progress(&tid_v, 0, 0, "Verifying DoD...", Some("verifying"))
    })
    .await;

    // 1. code_verifier
    for cmd in &profile.code_commands {
        let cmd_s = cmd.trim().to_string();
        if cmd_s.is_empty() {
            continue;
        }
        let wt_c = worktree_path.to_path_buf();
        let cmd_exec = cmd_s.clone();
        let (exit_code, raw_out) =
            tokio::task::spawn_blocking(move || run_shell_cmd(&wt_c, &cmd_exec)).await?;
        let passed = exit_code == 0;
        let (summary, spill_ref) = spill_output_if_large(&spill_base, task_id, "dod_cmd", &raw_out);
        if !passed {
            failures.push(format!("code_verifier `{cmd_s}` exit {exit_code}"));
        }
        let v_r = state.vault.clone();
        let rec_req = RecordVerificationReq {
            task_id: task_id.to_string(),
            thread_id: thread_id.to_string(),
            profile_kind: "code_verifier".to_string(),
            command_or_rule: cmd_s,
            exit_code: Some(exit_code.into()),
            passed,
            summary_text: summary.chars().take(1200).collect(),
            output_spill_ref: spill_ref,
        };
        records.push(tokio::task::spawn_blocking(move || v_r.record_task_verification(rec_req)).await??);
    }

    // 2. file_verifier
    for rel in &profile.required_files {
        let Some(full) = is_safe_relative_deliverable(worktree_path, rel) else {
            failures.push(format!("file_verifier invalid path `{rel}`"));
            continue;
        };
        let exists = full.exists();
        let json_ok = if exists && rel.to_ascii_lowercase().ends_with(".json") {
            std::fs::read_to_string(&full)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .is_some()
        } else {
            true
        };
        let passed = exists && json_ok;
        let summary = if !exists {
            format!("Missing required deliverable: {rel}")
        } else if !json_ok {
            format!("Invalid JSON in deliverable: {rel}")
        } else {
            format!("Verified deliverable: {rel}")
        };
        if !passed {
            failures.push(summary.clone());
        }
        let v_r = state.vault.clone();
        let rec_req = RecordVerificationReq {
            task_id: task_id.to_string(),
            thread_id: thread_id.to_string(),
            profile_kind: "file_verifier".to_string(),
            command_or_rule: rel.to_string(),
            exit_code: Some(if passed { 0 } else { 1 }),
            passed,
            summary_text: summary,
            output_spill_ref: None,
        };
        records.push(tokio::task::spawn_blocking(move || v_r.record_task_verification(rec_req)).await??);
    }

    // 3. checklist_verifier
    if profile.require_all_checklist_done {
        let v_t = state.vault.clone();
        let tid_t = task_id.to_string();
        if let Some(task) = tokio::task::spawn_blocking(move || v_t.get_project_task(&tid_t)).await?? {
            let total = task.checklist.len();
            let open = task.checklist.iter().filter(|c| !c.done).count();
            let passed = open == 0;
            let summary = if passed {
                format!("Checklist complete ({total}/{total})")
            } else {
                format!("Checklist incomplete ({open}/{total} open)")
            };
            if !passed {
                failures.push(summary.clone());
            }
            let v_r = state.vault.clone();
            let rec_req = RecordVerificationReq {
                task_id: task_id.to_string(),
                thread_id: thread_id.to_string(),
                profile_kind: "checklist_verifier".to_string(),
                command_or_rule: "checklist_all_done".to_string(),
                exit_code: Some(if passed { 0 } else { 1 }),
                passed,
                summary_text: summary,
                output_spill_ref: None,
            };
            records.push(tokio::task::spawn_blocking(move || v_r.record_task_verification(rec_req)).await??);
        }
    }

    // 4. ecc_shield security & secret leak check
    if profile.run_ecc_shield && worktree_path.exists() {
        let wt_s = worktree_path.to_path_buf();
        let report = tokio::task::spawn_blocking(move || {
            crate::ecc_shield::scan_roots_for_shield(&[wt_s], None)
        })
        .await?;
        let critical_count = report
            .findings
            .iter()
            .filter(|f| {
                matches!(
                    f.severity.to_ascii_lowercase().as_str(),
                    "critical" | "high"
                )
            })
            .count();
        let passed = critical_count == 0;
        let summary = if passed {
            format!("ECC Shield clean ({} finding(s) info/low)", report.findings.len())
        } else {
            format!("ECC Shield flagged {critical_count} high/critical finding(s)")
        };
        if !passed {
            failures.push(summary.clone());
        }
        let v_r = state.vault.clone();
        let rec_req = RecordVerificationReq {
            task_id: task_id.to_string(),
            thread_id: thread_id.to_string(),
            profile_kind: "ecc_shield".to_string(),
            command_or_rule: "secret_and_sink_scan".to_string(),
            exit_code: Some(if passed { 0 } else { 1 }),
            passed,
            summary_text: summary,
            output_spill_ref: None,
        };
        records.push(tokio::task::spawn_blocking(move || v_r.record_task_verification(rec_req)).await??);
    }

    if failures.is_empty() {
        let v_ok = state.vault.clone();
        let pid_ok = project_id.to_string();
        let tid_ok = task_id.to_string();
        tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let _ = v_ok.reset_harness_strike_count(&tid_ok);
            let _ = v_ok.update_harness_thread_progress(
                &tid_ok,
                1,
                1,
                "All DoD checks passed — In Review",
                Some("in_review"),
            );
            let _ = v_ok.update_project_task(
                &pid_ok,
                &tid_ok,
                UpdateProjectTaskReq {
                    status: Some("review".to_string()),
                    ..Default::default()
                },
            );
            Ok(())
        })
        .await??;

        let _ = crate::harness_api::post_task_thread_message(
            state,
            project_id,
            task_id,
            "DoD Verifier",
            "system",
            "system",
            format!(
                "Completion Receipt: {} verification check(s) passed — ready for In Review.",
                records.len()
            ),
            "",
        )
        .await;
        record_audit_event(
            state,
            "harness.dod_passed",
            task_id,
            json!({
                "project_id": project_id,
                "thread_id": thread_id,
                "checks": records.len(),
            }),
        )
        .await;
        crate::harness_api::emit_harness_signal(
            state,
            "harness_in_review",
            json!({ "project_id": project_id, "task_id": task_id }),
        );
        schedule_superapp_cloud_sync(state);
        if profile.require_human_test_approval {
            let v_ap = state.vault.clone();
            let tid_ap = task_id.to_string();
            let _ = tokio::task::spawn_blocking(move || {
                v_ap.update_harness_thread_progress(
                    &tid_ap,
                    0,
                    0,
                    "tests_written_awaiting_approval",
                    Some("awaiting_human"),
                )
            })
            .await;
            return Ok(DodRunOutcome::TestsWrittenAwaitingApproval {
                verifications: records,
            });
        }
        return Ok(DodRunOutcome::AllPassed {
            verifications: records,
        });
    }

    // Failure path -> increment strike counter
    let v_st = state.vault.clone();
    let tid_st = task_id.to_string();
    let strikes = tokio::task::spawn_blocking(move || v_st.increment_harness_strike_count(&tid_st)).await??;
    let feedback = failures.join("; ");

    if strikes >= MAX_STRIKES_BEFORE_ESCALATION {
        let esc = crate::harness_api::create_and_broadcast_escalation(
            state,
            CreateEscalationReq {
                project_id: project_id.to_string(),
                task_id: task_id.to_string(),
                session_id: thread_id.to_string(),
                agent_id: "dod_verifier".to_string(),
                category: "VERIFICATION_FAILED_3STRIKE".to_string(),
                severity: "high".to_string(),
                question_title: format!("DoD failed {strikes} times — Tech Lead review required"),
                context_summary: format!("3-Strike Loop Breaker halted automatic retries. Last failures: {feedback}"),
                options: vec![
                    EscalationOptionDto {
                        id: "retry_with_guidance".to_string(),
                        label: "Retry with guidance".to_string(),
                        description: "Provide extra instructions and resume agent".to_string(),
                        recommended: true,
                    },
                    EscalationOptionDto {
                        id: "take_over_human".to_string(),
                        label: "Take over manually".to_string(),
                        description: "Keep worktree and switch task to human".to_string(),
                        recommended: false,
                    },
                    EscalationOptionDto {
                        id: "discard_worktree".to_string(),
                        label: "Discard worktree".to_string(),
                        description: "Abort run and clean isolated worktree".to_string(),
                        recommended: false,
                    },
                ],
                blocking: true,
                ..Default::default()
            },
        )
        .await?;
        Ok(DodRunOutcome::EscalatedThreeStrike {
            strike_count: strikes,
            escalation_id: esc.id,
            verifications: records,
        })
    } else {
        let v_f = state.vault.clone();
        let tid_f = task_id.to_string();
        let msg = format!("DoD strike {strikes}/{MAX_STRIKES_BEFORE_ESCALATION}: {feedback}");
        let _ = tokio::task::spawn_blocking(move || {
            v_f.update_harness_thread_progress(&tid_f, 0, 0, &msg, Some("running"))
        })
        .await;
        Ok(DodRunOutcome::RetryWithFeedback {
            strike_count: strikes,
            feedback_summary: feedback,
            verifications: records,
        })
    }
}
