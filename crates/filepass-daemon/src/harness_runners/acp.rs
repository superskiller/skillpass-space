//! `AcpUniversalDriver` — Standard ACP JSON-RPC 2.0 stdio adapter (`Apache-2.0`/`MIT`).
//!
//! Supports `Gemini CLI` (`gemini`), `DeepSeek Harness` (`dsh`), `OpenCode` (`opencode`),
//! and `Goose` (`goose`) using newline-delimited JSON-RPC over stdio (`initialize`,
//! `session/new`, `session/prompt`, `session/update`, `session/request_permission`).

use std::path::{Path, PathBuf};
use std::process::Stdio;

use anyhow::{Context, Result};
use filepass_vault::harness::CreateEscalationReq;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use super::{
    BoxFuture, DriverHealth, EscalationResolutionPayload, HarnessDriver, HarnessHandle,
    HarnessKind, HarnessLaunchContext, cleanup_ephemeral_mcp_config, resolve_binary,
};
use crate::AppState;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum AcpIncomingEvent {
    SessionCreated { session_id: String },
    Progress { text: String },
    PermissionRequest { title: String, summary: String, blocking: bool },
    Completed { summary: String },
    Ignored,
}

pub fn build_acp_initialize_req(id: u64) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": "1.0",
            "clientInfo": { "name": "skillpass-space", "version": crate::CURRENT_VERSION }
        }
    })
}

pub fn build_acp_session_new_req(id: u64, cwd: &Path, mcp_url: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/new",
        "params": {
            "cwd": cwd.to_string_lossy(),
            "mcpServers": [{ "name": "skillpass", "url": mcp_url }]
        }
    })
}

pub fn build_acp_session_prompt_req(id: u64, session_id: &str, prompt: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": session_id,
            "prompt": [{ "type": "text", "text": prompt }]
        }
    })
}

pub fn parse_acp_incoming_line(line: &str) -> AcpIncomingEvent {
    let Ok(val) = serde_json::from_str::<Value>(line.trim()) else {
        return AcpIncomingEvent::Ignored;
    };
    if let Some(sid) = val
        .get("result")
        .and_then(|r| r.get("sessionId"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        return AcpIncomingEvent::SessionCreated {
            session_id: sid.to_string(),
        };
    }
    let method = val.get("method").and_then(|v| v.as_str()).unwrap_or("");
    match method {
        "session/update" => {
            let txt = val
                .get("params")
                .and_then(|p| p.get("message").or_else(|| p.get("status")))
                .and_then(|v| v.as_str())
                .unwrap_or("ACP update")
                .to_string();
            AcpIncomingEvent::Progress { text: txt }
        }
        "session/request_permission" | "input-required" => {
            let params = val.get("params");
            let title = params
                .and_then(|p| p.get("title").or_else(|| p.get("question")))
                .and_then(|v| v.as_str())
                .unwrap_or("ACP agent requested approval")
                .to_string();
            let summary = params
                .and_then(|p| p.get("description").or_else(|| p.get("context")))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            AcpIncomingEvent::PermissionRequest {
                title,
                summary,
                blocking: true,
            }
        }
        _ => {
            if let Some(res) = val.get("result")
                && (res.get("stopReason").is_some() || res.get("summary").is_some())
            {
                let summary = res
                    .get("summary")
                    .or_else(|| res.get("stopReason"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("completed")
                    .to_string();
                return AcpIncomingEvent::Completed { summary };
            }
            AcpIncomingEvent::Ignored
        }
    }
}

pub fn resolve_acp_binary(provider: &str, agent_id: &str) -> Option<(String, PathBuf)> {
    if let Some(p) = resolve_binary("SKILLPASS_ACP_BIN", "acp") {
        return Some(("acp".to_string(), p));
    }
    let hint = format!("{} {}", provider, agent_id).to_ascii_lowercase();
    let candidates: &[(&str, &str, &str)] = if hint.contains("dsh") || hint.contains("deepseek") {
        &[("dsh", "SKILLPASS_DSH_BIN", "dsh")]
    } else if hint.contains("opencode") {
        &[("opencode", "SKILLPASS_OPENCODE_BIN", "opencode")]
    } else if hint.contains("goose") {
        &[("goose", "SKILLPASS_GOOSE_BIN", "goose")]
    } else if hint.contains("gemini") {
        &[("gemini", "SKILLPASS_GEMINI_BIN", "gemini")]
    } else {
        &[
            ("gemini", "SKILLPASS_GEMINI_BIN", "gemini"),
            ("dsh", "SKILLPASS_DSH_BIN", "dsh"),
            ("opencode", "SKILLPASS_OPENCODE_BIN", "opencode"),
            ("goose", "SKILLPASS_GOOSE_BIN", "goose"),
        ]
    };
    for (name, env_var, bin_name) in candidates {
        if let Some(p) = resolve_binary(env_var, bin_name) {
            return Some(((*name).to_string(), p));
        }
    }
    None
}

pub fn detect_installed_acp_adapters() -> Vec<String> {
    let mut found = Vec::new();
    for (label, env_var, bin) in [
        ("gemini", "SKILLPASS_GEMINI_BIN", "gemini"),
        ("dsh", "SKILLPASS_DSH_BIN", "dsh"),
        ("opencode", "SKILLPASS_OPENCODE_BIN", "opencode"),
        ("goose", "SKILLPASS_GOOSE_BIN", "goose"),
    ] {
        if resolve_binary(env_var, bin).is_some() {
            found.push(label.to_string());
        }
    }
    found
}

pub struct AcpUniversalDriver {
    state: Option<AppState>,
}

impl AcpUniversalDriver {
    pub fn new(state: Option<AppState>) -> Self {
        Self { state }
    }
}

impl HarnessDriver for AcpUniversalDriver {
    fn kind(&self) -> HarnessKind {
        HarnessKind::Acp
    }

    fn health_check(&self) -> BoxFuture<'_, DriverHealth> {
        Box::pin(async move {
            let adapters = detect_installed_acp_adapters();
            if !adapters.is_empty() {
                DriverHealth {
                    kind: HarnessKind::Acp,
                    available: true,
                    mode: "acp_stdio".to_string(),
                    binary_or_endpoint: adapters.join(", "),
                    version_hint: "ACP JSON-RPC 2.0".to_string(),
                    store_restricted: false,
                    note: format!("Detected ACP adapter(s): {}", adapters.join(", ")),
                }
            } else {
                DriverHealth {
                    kind: HarnessKind::Acp,
                    available: false,
                    mode: "acp_stdio".to_string(),
                    binary_or_endpoint: "gemini / dsh / opencode / goose".to_string(),
                    version_hint: "ACP JSON-RPC 2.0".to_string(),
                    store_restricted: false,
                    note: "No ACP CLI adapter found on PATH (supports Gemini CLI, dsh, OpenCode, Goose).".to_string(),
                }
            }
        })
    }

    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>> {
        let state = self.state.clone();
        Box::pin(async move {
            let (adapter_name, bin) = resolve_acp_binary(&ctx.agent_provider, &ctx.agent_id)
                .ok_or_else(|| anyhow::anyhow!("No ACP CLI adapter found for {} ({})", ctx.agent_provider, ctx.agent_id))?;

            let mut child = Command::new(&bin)
                .arg("--acp")
                .current_dir(&ctx.worktree_path)
                .env("SKILLPASS_MCP_URL", &ctx.mcp_url)
                .env("SKILLPASS_MCP_TOKEN", &ctx.scoped_mcp_token)
                .env("SKILLPASS_MCP_CONFIG", &ctx.ephemeral_mcp_config)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .with_context(|| format!("Failed to spawn ACP adapter {}", bin.display()))?;
            let pid = child.id();

            if let Some(mut stdin) = child.stdin.take() {
                let init_line = format!("{}\n", build_acp_initialize_req(1));
                let sess_line = format!("{}\n", build_acp_session_new_req(2, &ctx.worktree_path, &ctx.mcp_url));
                let prompt_line = format!("{}\n", build_acp_session_prompt_req(3, &ctx.thread_id, &ctx.brief_pack));
                let _ = stdin.write_all(init_line.as_bytes()).await;
                let _ = stdin.write_all(sess_line.as_bytes()).await;
                let _ = stdin.write_all(prompt_line.as_bytes()).await;
                let _ = stdin.flush().await;
            }

            let task_id = ctx.task_id.clone();
            let project_id = ctx.project_id.clone();
            let thread_id = ctx.thread_id.clone();
            let agent_id = ctx.agent_id.clone();
            let wt_path = ctx.worktree_path.clone();
            let eph = ctx.ephemeral_mcp_config.clone();
            let dod_cmds = ctx.dod_commands.clone();
            let dod_files = ctx.dod_required_files.clone();

            tokio::spawn(async move {
                if let Some(stdout) = child.stdout.take() {
                    let mut lines = BufReader::new(stdout).lines();
                    let mut step = 0_i64;
                    while let Ok(Some(line)) = lines.next_line().await {
                        match parse_acp_incoming_line(&line) {
                            AcpIncomingEvent::SessionCreated { session_id } => {
                                if let Some(ref st) = state {
                                    let v = st.vault.clone();
                                    let th = thread_id.clone();
                                    let sid = session_id.clone();
                                    let _ = tokio::task::spawn_blocking(move || {
                                        v.update_harness_thread_external_id(&th, &sid)
                                    })
                                    .await;
                                    st.harness_registry.update_external_id(&task_id, &session_id).await;
                                }
                            }
                            AcpIncomingEvent::Progress { text } => {
                                step += 1;
                                if let Some(ref st) = state {
                                    let v = st.vault.clone();
                                    let tid = task_id.clone();
                                    let txt: String = text.chars().take(180).collect();
                                    let _ = tokio::task::spawn_blocking(move || {
                                        v.update_harness_thread_progress(&tid, step, step, &txt, Some("running"))
                                    })
                                    .await;
                                }
                            }
                            AcpIncomingEvent::PermissionRequest { title, summary, blocking } => {
                                if let Some(ref st) = state {
                                    let _ = crate::harness_api::create_and_broadcast_escalation(
                                        st,
                                        CreateEscalationReq {
                                            project_id: project_id.clone(),
                                            task_id: task_id.clone(),
                                            session_id: thread_id.clone(),
                                            agent_id: agent_id.clone(),
                                            category: "HIGH_RISK_ACTION_APPROVAL".to_string(),
                                            severity: "high".to_string(),
                                            question_title: title,
                                            context_summary: summary,
                                            blocking,
                                            ..Default::default()
                                        },
                                    )
                                    .await;
                                }
                            }
                            AcpIncomingEvent::Completed { .. } => {
                                if let Some(ref st) = state {
                                    let _ = super::dod_verifier::run_dod_and_handle_strikes(
                                        st,
                                        &project_id,
                                        &task_id,
                                        &thread_id,
                                        &wt_path,
                                        super::dod_verifier::DodProfile {
                                            code_commands: dod_cmds.clone(),
                                            required_files: dod_files.clone(),
                                            require_all_checklist_done: false,
                                            run_ecc_shield: true,
                                            require_human_test_approval: false,
                                        },
                                    )
                                    .await;
                                }
                            }
                            AcpIncomingEvent::Ignored => {}
                        }
                    }
                }
                let _ = child.wait().await;
                cleanup_ephemeral_mcp_config(Some(&eph));
            });

            Ok(HarnessHandle {
                thread_id: ctx.thread_id,
                task_id: ctx.task_id,
                project_id: ctx.project_id,
                kind: HarnessKind::Acp,
                external_thread_id: None,
                worktree_path: ctx.worktree_path,
                worktree_branch: ctx.worktree_branch,
                pid,
                mode: format!("acp_stdio:{adapter_name}"),
                ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
            })
        })
    }

    fn resume_with_decision(
        &self,
        handle: &HarnessHandle,
        decision: EscalationResolutionPayload,
        mcp_url: &str,
        scoped_mcp_token: &str,
        _spill_base_dir: &Path,
    ) -> BoxFuture<'_, Result<()>> {
        let handle = handle.clone();
        let mcp_url = mcp_url.to_string();
        let scoped_token = scoped_mcp_token.to_string();
        Box::pin(async move {
            let Some((_name, bin)) = resolve_acp_binary("acp", &handle.mode) else {
                anyhow::bail!("No ACP CLI adapter found to resume session");
            };
            let ext_sid = handle
                .external_thread_id
                .as_deref()
                .unwrap_or(&handle.thread_id);
            let decision_text = format!(
                "Human decision resolved by {} via {}: option={:?} text={:?} json={:?}",
                decision.resolved_by_user_id,
                decision.resolved_channel,
                decision.option_id,
                decision.free_text,
                decision.answer_json
            );
            let mut child = Command::new(&bin)
                .arg("--acp")
                .current_dir(&handle.worktree_path)
                .env("SKILLPASS_MCP_URL", &mcp_url)
                .env("SKILLPASS_MCP_TOKEN", &scoped_token)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            if let Some(mut stdin) = child.stdin.take() {
                let prompt_line = format!("{}\n", build_acp_session_prompt_req(4, ext_sid, &decision_text));
                let _ = stdin.write_all(prompt_line.as_bytes()).await;
                let _ = stdin.flush().await;
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acp_jsonrpc_framing_update_and_permission_escalation() {
        let init = build_acp_initialize_req(1);
        assert_eq!(init["jsonrpc"], "2.0");
        assert_eq!(init["method"], "initialize");

        let snew = build_acp_session_new_req(2, Path::new("/tmp/wt"), "http://127.0.0.1:47832/mcp");
        assert_eq!(snew["method"], "session/new");
        assert_eq!(snew["params"]["cwd"], "/tmp/wt");

        let prompt = build_acp_session_prompt_req(3, "acp_s1", "hello");
        assert_eq!(prompt["method"], "session/prompt");
        assert_eq!(prompt["params"]["sessionId"], "acp_s1");

        let ev_created = parse_acp_incoming_line(r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"acp_s1"}}"#);
        assert_eq!(ev_created, AcpIncomingEvent::SessionCreated { session_id: "acp_s1".into() });

        let ev_upd = parse_acp_incoming_line(r#"{"jsonrpc":"2.0","method":"session/update","params":{"message":"Step 1"}}"#);
        assert_eq!(ev_upd, AcpIncomingEvent::Progress { text: "Step 1".into() });

        let ev_perm = parse_acp_incoming_line(r#"{"jsonrpc":"2.0","method":"session/request_permission","params":{"title":"Run deploy?","description":"prod"}}"#);
        assert_eq!(
            ev_perm,
            AcpIncomingEvent::PermissionRequest {
                title: "Run deploy?".into(),
                summary: "prod".into(),
                blocking: true
            }
        );

        let ev_done = parse_acp_incoming_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","summary":"done"}}"#);
        assert_eq!(ev_done, AcpIncomingEvent::Completed { summary: "done".into() });
    }
}
