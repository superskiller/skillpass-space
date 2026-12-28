//! `CodexDriver` — OpenAI Codex CLI (`codex exec --json -C <worktree>` & `codex exec resume <thread_id>`).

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

pub struct CodexDriver {
    state: Option<AppState>,
}

impl CodexDriver {
    pub fn new(state: Option<AppState>) -> Self {
        Self { state }
    }

    fn resolve_codex() -> Option<std::path::PathBuf> {
        resolve_binary("SKILLPASS_CODEX_BIN", "codex")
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
            let mut saw_ext_id = false;
            if let Some(stdout) = child.stdout.take() {
                let mut lines = BufReader::new(stdout).lines();
                let mut step = 0_i64;
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                        // Extract thread_id for 0-token pause/resume
                        if !saw_ext_id
                            && let Some(ext_id) = val
                                .get("thread_id")
                                .or_else(|| val.get("session_id"))
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.trim().is_empty())
                        {
                            saw_ext_id = true;
                            if let Some(ref st) = state {
                                let v_ext = st.vault.clone();
                                let tid_e = thread_id.clone();
                                let ext_c = ext_id.to_string();
                                let _ = tokio::task::spawn_blocking(move || {
                                    v_ext.update_harness_thread_external_id(&tid_e, &ext_c)
                                })
                                .await;
                                st.harness_registry.update_external_id(&task_id, ext_id).await;
                            }
                        }

                        // Usage telemetry
                        if let Some(usage) = val.get("usage") {
                            let inp = usage
                                .get("input_tokens")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0);
                            let outp = usage
                                .get("output_tokens")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0);
                            if (inp > 0 || outp > 0) && let Some(ref st) = state {
                                let v_u = st.vault.clone();
                                let tid_u = thread_id.clone();
                                let _ = tokio::task::spawn_blocking(move || {
                                    v_u.update_harness_thread_usage(&tid_u, inp, outp, 0)
                                })
                                .await;
                            }
                        }

                        // Progress line
                        let status_text = val
                            .get("message")
                            .or_else(|| val.get("status_text"))
                            .or_else(|| val.get("text"))
                            .or_else(|| val.get("type"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("running");
                        step += 1;
                        if let Some(ref st) = state {
                            let v_p = st.vault.clone();
                            let tid_p = task_id.clone();
                            let txt: String = status_text.chars().take(180).collect();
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
            // If awaiting_human_decision, stay cleanly paused (0 idle tokens)!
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
                    let msg = format!("Codex exited with status {}", status.code().unwrap_or(-1));
                    let _ = tokio::task::spawn_blocking(move || {
                        v_f.update_harness_thread_progress(&tid_f, 0, 0, &msg, Some("failed"))
                    })
                    .await;
                }
                Err(e) => {
                    let v_f = st.vault.clone();
                    let tid_f = task_id.clone();
                    let msg = format!("Codex wait error: {e}");
                    let _ = tokio::task::spawn_blocking(move || {
                        v_f.update_harness_thread_progress(&tid_f, 0, 0, &msg, Some("failed"))
                    })
                    .await;
                }
            }
        });
    }
}

impl HarnessDriver for CodexDriver {
    fn kind(&self) -> HarnessKind {
        HarnessKind::Codex
    }

    fn health_check(&self) -> BoxFuture<'_, DriverHealth> {
        Box::pin(async move {
            let bin = Self::resolve_codex();
            let mode = if std::env::var("SKILLPASS_CODEX_MODE").as_deref() == Ok("app-server") {
                "app-server"
            } else {
                "exec_json"
            };
            if let Some(p) = bin {
                DriverHealth {
                    kind: HarnessKind::Codex,
                    available: true,
                    mode: mode.to_string(),
                    binary_or_endpoint: p.to_string_lossy().to_string(),
                    version_hint: "codex CLI".to_string(),
                    store_restricted: false,
                    note: "Ready (supports exec resume 0-token pause).".to_string(),
                }
            } else {
                DriverHealth {
                    kind: HarnessKind::Codex,
                    available: false,
                    mode: mode.to_string(),
                    binary_or_endpoint: "codex".to_string(),
                    version_hint: String::new(),
                    store_restricted: false,
                    note: "codex binary not found on PATH (set SKILLPASS_CODEX_BIN or install Codex CLI).".to_string(),
                }
            }
        })
    }

    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>> {
        let state = self.state.clone();
        Box::pin(async move {
            let bin = Self::resolve_codex()
                .ok_or_else(|| anyhow::anyhow!("Codex CLI binary not found on PATH"))?;
            let mode = "exec_json".to_string();
            let mut cmd = Command::new(&bin);
            cmd.arg("exec")
                .arg(&ctx.brief_pack)
                .arg("--json")
                .arg("-C")
                .arg(&ctx.worktree_path)
                .current_dir(&ctx.worktree_path)
                .env("SKILLPASS_MCP_URL", &ctx.mcp_url)
                .env("SKILLPASS_MCP_TOKEN", &ctx.scoped_mcp_token)
                .env("SKILLPASS_MCP_CONFIG", &ctx.ephemeral_mcp_config)
                .env("SKILLPASS_TASK_ID", &ctx.task_id)
                .env("SKILLPASS_PROJECT_ID", &ctx.project_id)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());

            let child = cmd.spawn().with_context(|| format!("Failed to spawn {}", bin.display()))?;
            let pid = child.id();

            let handle = HarnessHandle {
                thread_id: ctx.thread_id.clone(),
                task_id: ctx.task_id.clone(),
                project_id: ctx.project_id.clone(),
                kind: HarnessKind::Codex,
                external_thread_id: None,
                worktree_path: ctx.worktree_path.clone(),
                worktree_branch: ctx.worktree_branch.clone(),
                pid,
                mode,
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
            let bin = Self::resolve_codex()
                .ok_or_else(|| anyhow::anyhow!("Codex CLI binary not found for resume"))?;
            let ext_id = handle
                .external_thread_id
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Missing Codex thread_id for resume"))?;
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
                .args(["exec", "resume", ext_id, &decision_text, "--json", "-C"])
                .arg(&handle.worktree_path)
                .current_dir(&handle.worktree_path)
                .env("SKILLPASS_MCP_URL", &mcp_url)
                .env("SKILLPASS_MCP_TOKEN", &scoped_token)
                .env("SKILLPASS_MCP_CONFIG", &eph_cfg)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .with_context(|| "Failed to resume Codex CLI")?;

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
