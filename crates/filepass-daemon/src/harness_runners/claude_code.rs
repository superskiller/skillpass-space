//! `ClaudeCodeDriver` — Anthropic Claude Code CLI (`stream-json` + 0-token pause / `--resume`).

use std::path::Path;
use std::process::Stdio;

use anyhow::{Context, Result};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use super::{
    BoxFuture, DriverHealth, EscalationResolutionPayload, HarnessDriver, HarnessHandle,
    HarnessKind, HarnessLaunchContext, cleanup_ephemeral_mcp_config, resolve_binary,
    write_ephemeral_mcp_config,
};
use crate::AppState;

pub struct ClaudeCodeDriver {
    state: Option<AppState>,
}

impl ClaudeCodeDriver {
    pub fn new(state: Option<AppState>) -> Self {
        Self { state }
    }

    fn resolve_claude() -> Option<std::path::PathBuf> {
        resolve_binary("SKILLPASS_CLAUDE_BIN", "claude")
    }

    fn spawn_stream_reader(
        state: Option<AppState>,
        child: tokio::process::Child,
        task_id: String,
        project_id: String,
        thread_id: String,
        worktree_path: std::path::PathBuf,
        ephemeral_mcp: Option<std::path::PathBuf>,
        dod_commands: Vec<String>,
        dod_required_files: Vec<String>,
    ) {
        tokio::spawn(async move {
            let mut child = child;
            let mut saw_session = false;
            if let Some(stdout) = child.stdout.take() {
                let mut lines = BufReader::new(stdout).lines();
                let mut step = 0_i64;
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                        if !saw_session
                            && let Some(sess_id) = val
                                .get("session_id")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                        {
                            saw_session = true;
                            if let Some(ref st) = state {
                                let v_ext = st.vault.clone();
                                let tid_e = thread_id.clone();
                                let ext_c = sess_id.to_string();
                                let _ = tokio::task::spawn_blocking(move || {
                                    v_ext.update_harness_thread_external_id(&tid_e, &ext_c)
                                })
                                .await;
                                st.harness_registry.update_external_id(&task_id, sess_id).await;
                            }
                        }

                        // Usage & cost extraction
                        let inp = val
                            .get("usage")
                            .and_then(|u| u.get("input_tokens"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        let outp = val
                            .get("usage")
                            .and_then(|u| u.get("output_tokens"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(0);
                        let cost_cents = val
                            .get("total_cost_usd")
                            .and_then(|v| v.as_f64())
                            .map(|usd| (usd * 100.0).round() as i64)
                            .unwrap_or(0);
                        if (inp > 0 || outp > 0 || cost_cents > 0) && let Some(ref st) = state {
                            let v_u = st.vault.clone();
                            let tid_u = thread_id.clone();
                            let _ = tokio::task::spawn_blocking(move || {
                                v_u.update_harness_thread_usage(&tid_u, inp, outp, cost_cents)
                            })
                            .await;
                        }

                        let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("stream");
                        let text_preview = val
                            .get("result")
                            .or_else(|| val.get("message").and_then(|m| m.get("text")))
                            .or_else(|| val.get("subtype"))
                            .and_then(|v| v.as_str())
                            .unwrap_or(ev_type);
                        step += 1;
                        if let Some(ref st) = state {
                            let v_p = st.vault.clone();
                            let tid_p = task_id.clone();
                            let txt: String = text_preview.chars().take(180).collect();
                            let _ = tokio::task::spawn_blocking(move || {
                                v_p.update_harness_thread_progress(&tid_p, step, step, &txt, None)
                            })
                            .await;
                        }
                    }
                }
            }

            let exit = child.wait().await;
            cleanup_ephemeral_mcp_config(ephemeral_mcp.as_deref());

            let Some(ref st) = state else { return };
            // 0-token pause check: if task entered awaiting_human_decision, keep paused with 0 running processes!
            let is_paused = {
                let v_c = st.vault.clone();
                let tid_c = task_id.clone();
                tokio::task::spawn_blocking(move || {
                    v_c.get_latest_harness_thread(&tid_c)
                        .ok()
                        .flatten()
                        .map(|t| t.run_state == "awaiting_human")
                        .unwrap_or(false)
                })
                .await
                .unwrap_or(false)
            };
            if is_paused {
                st.harness_registry.set_state(&task_id, "awaiting_human").await;
                return;
            }

            match exit {
                Ok(status) if status.success() => {
                    let _ = super::dod_verifier::run_dod_and_handle_strikes(
                        st,
                        &project_id,
                        &task_id,
                        &thread_id,
                        &worktree_path,
                        super::dod_verifier::DodProfile {
                            code_commands: dod_commands,
                            required_files: dod_required_files,
                            require_all_checklist_done: false,
                            run_ecc_shield: true,
                            require_human_test_approval: false,
                        },
                    )
                    .await;
                }
                Ok(status) => {
                    let v_f = st.vault.clone();
                    let tid_f = task_id.clone();
                    let msg = format!("Claude Code exited with status {}", status.code().unwrap_or(-1));
                    let _ = tokio::task::spawn_blocking(move || {
                        v_f.update_harness_thread_progress(&tid_f, 0, 0, &msg, Some("failed"))
                    })
                    .await;
                }
                Err(e) => {
                    let v_f = st.vault.clone();
                    let tid_f = task_id.clone();
                    let msg = format!("Claude Code wait error: {e}");
                    let _ = tokio::task::spawn_blocking(move || {
                        v_f.update_harness_thread_progress(&tid_f, 0, 0, &msg, Some("failed"))
                    })
                    .await;
                }
            }
        });
    }
}

impl HarnessDriver for ClaudeCodeDriver {
    fn kind(&self) -> HarnessKind {
        HarnessKind::ClaudeCode
    }

    fn health_check(&self) -> BoxFuture<'_, DriverHealth> {
        Box::pin(async move {
            if let Some(p) = Self::resolve_claude() {
                DriverHealth {
                    kind: HarnessKind::ClaudeCode,
                    available: true,
                    mode: "stream_json".to_string(),
                    binary_or_endpoint: p.to_string_lossy().to_string(),
                    version_hint: "claude CLI".to_string(),
                    store_restricted: false,
                    note: "Ready (supports 0-token pause + --resume).".to_string(),
                }
            } else {
                DriverHealth {
                    kind: HarnessKind::ClaudeCode,
                    available: false,
                    mode: "stream_json".to_string(),
                    binary_or_endpoint: "claude".to_string(),
                    version_hint: String::new(),
                    store_restricted: false,
                    note: "claude binary not found on PATH (set SKILLPASS_CLAUDE_BIN or install Claude Code CLI).".to_string(),
                }
            }
        })
    }

    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>> {
        let state = self.state.clone();
        Box::pin(async move {
            let bin = Self::resolve_claude()
                .ok_or_else(|| anyhow::anyhow!("Claude Code CLI binary not found on PATH"))?;
            let child = Command::new(&bin)
                .arg("-p")
                .arg(&ctx.brief_pack)
                .args(["--output-format", "stream-json", "--verbose", "--mcp-config"])
                .arg(&ctx.ephemeral_mcp_config)
                .args(["--permission-prompt-tool", "mcp__skillpass__approval_gate"])
                .current_dir(&ctx.worktree_path)
                .env("SKILLPASS_TASK_ID", &ctx.task_id)
                .env("SKILLPASS_PROJECT_ID", &ctx.project_id)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .with_context(|| format!("Failed to spawn {}", bin.display()))?;
            let pid = child.id();

            let handle = HarnessHandle {
                thread_id: ctx.thread_id.clone(),
                task_id: ctx.task_id.clone(),
                project_id: ctx.project_id.clone(),
                kind: HarnessKind::ClaudeCode,
                external_thread_id: None,
                worktree_path: ctx.worktree_path.clone(),
                worktree_branch: ctx.worktree_branch.clone(),
                pid,
                mode: "stream_json".to_string(),
                ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config.clone()),
            };

            Self::spawn_stream_reader(
                state,
                child,
                ctx.task_id,
                ctx.project_id,
                ctx.thread_id,
                ctx.worktree_path,
                Some(ctx.ephemeral_mcp_config),
                ctx.dod_commands,
                ctx.dod_required_files,
            );
            Ok(handle)
        })
    }

    fn resume_with_decision(
        &self,
        handle: &HarnessHandle,
        decision: EscalationResolutionPayload,
        mcp_url: &str,
        scoped_mcp_token: &str,
        spill_base_dir: &Path,
    ) -> BoxFuture<'_, Result<()>> {
        let state = self.state.clone();
        let handle = handle.clone();
        let mcp_url = mcp_url.to_string();
        let scoped_token = scoped_mcp_token.to_string();
        let spill_dir = spill_base_dir.to_path_buf();
        Box::pin(async move {
            let bin = Self::resolve_claude()
                .ok_or_else(|| anyhow::anyhow!("Claude Code CLI binary not found for --resume"))?;
            let sess_id = handle
                .external_thread_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Missing Claude Code session_id for --resume"))?;
            let eph_cfg = write_ephemeral_mcp_config(
                &spill_dir,
                &handle.task_id,
                &handle.thread_id,
                &mcp_url,
                &scoped_token,
            )?;
            let decision_text = format!(
                "Human decision resolved by {} via {}: option={:?} text={:?} json={:?}",
                decision.resolved_by_user_id,
                decision.resolved_channel,
                decision.option_id,
                decision.free_text,
                decision.answer_json
            );
            let child = Command::new(&bin)
                .arg("-p")
                .arg(&decision_text)
                .args([
                    "--resume",
                    sess_id,
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--mcp-config",
                ])
                .arg(&eph_cfg)
                .current_dir(&handle.worktree_path)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .with_context(|| "Failed to resume Claude Code CLI")?;

            Self::spawn_stream_reader(
                state,
                child,
                handle.task_id,
                handle.project_id,
                handle.thread_id,
                handle.worktree_path,
                Some(eph_cfg),
                Vec::new(),
                Vec::new(),
            );
            Ok(())
        })
    }

    fn cancel(&self, handle: &HarnessHandle, _reason: &str) -> BoxFuture<'_, Result<()>> {
        let pid = handle.pid;
        let eph = handle.ephemeral_mcp_config.clone();
        Box::pin(async move {
            if let Some(p) = pid {
                #[cfg(unix)]
                let _ = Command::new("kill").args(["-TERM", &p.to_string()]).output().await;
                #[cfg(windows)]
                let _ = Command::new("taskkill").args(["/PID", &p.to_string(), "/F"]).output().await;
            }
            cleanup_ephemeral_mcp_config(eph.as_deref());
            Ok(())
        })
    }
}
