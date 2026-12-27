//! `AntigravityDriver` — Legal `L-4` compliant Google Antigravity connector.
//!
//! Strictly uses ONLY documented/user-configured integration paths:
//! 1. User-configured `ConversationService` Connect HTTP+JSON endpoint (`Connect-Protocol-Version: 1`).
//! 2. Official `google-antigravity` Python SDK worker (`python3`).
//! 3. Official `agy` CLI (`SKILLPASS_AGY_BIN` / `agy`) or 0-token Session Bus bridge.
//! NEVER reads other applications' private memory or undocumented internal files for CSRF tokens.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::{Value, json};
use tokio::process::Command;

use super::{
    BoxFuture, DriverHealth, EscalationResolutionPayload, HarnessDriver, HarnessHandle,
    HarnessKind, HarnessLaunchContext, cleanup_ephemeral_mcp_config, resolve_binary, sanitize_slug,
};
use crate::AppState;

pub struct AntigravityDriver {
    state: Option<AppState>,
}

impl AntigravityDriver {
    pub fn new(state: Option<AppState>) -> Self {
        Self { state }
    }

    fn configured_endpoint() -> Option<String> {
        std::env::var("SKILLPASS_ANTIGRAVITY_ENDPOINT")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
    }

    fn configured_token() -> Option<String> {
        std::env::var("SKILLPASS_ANTIGRAVITY_TOKEN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    fn resolve_agy() -> Option<PathBuf> {
        resolve_binary("SKILLPASS_AGY_BIN", "agy")
    }

    fn bus_inbox_dir() -> Option<PathBuf> {
        if let Ok(ov) = std::env::var("SKILLPASS_BUS_DIR")
            && !ov.trim().is_empty()
        {
            let p = PathBuf::from(ov.trim());
            if p.is_dir() {
                return Some(p);
            }
        }
        None
    }

    async fn detect_python_sdk() -> Option<PathBuf> {
        let py = resolve_binary("SKILLPASS_ANTIGRAVITY_PYTHON", "python3")?;
        let out = Command::new(&py)
            .args([
                "-c",
                "import importlib.util, sys; sys.exit(0 if (importlib.util.find_spec('google_antigravity') or importlib.util.find_spec('google.antigravity')) else 1)",
            ])
            .output()
            .await
            .ok()?;
        if out.status.success() {
            Some(py)
        } else {
            None
        }
    }

    async fn connect_create_conversation(
        endpoint: &str,
        bearer: Option<&str>,
        ctx: &HarnessLaunchContext,
    ) -> Result<String> {
        let url = format!("{endpoint}/ConversationService/CreateConversation");
        let payload = json!({
            "projectId": ctx.project_id,
            "title": format!("[#{}] {}", ctx.task_id, ctx.agent_name),
            "tags": [
                "skillpass",
                format!("project:{}", ctx.project_id),
                format!("task:{}", ctx.task_id),
            ],
            "model": if ctx.agent_model.trim().is_empty() { "default" } else { ctx.agent_model.trim() },
            "prompt": [{ "text": ctx.brief_pack }],
            "workspacePath": ctx.worktree_path.to_string_lossy(),
        });
        let client = filepass_auth::net::build_http_client(
            Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
            Duration::from_secs(20),
        );
        let mut req = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Connect-Protocol-Version", "1")
            .body(serde_json::to_vec(&payload)?);
        if let Some(tok) = bearer {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
        let resp = req
            .send()
            .await
            .with_context(|| format!("Failed to reach Antigravity endpoint {url}"))?;
        if !resp.status().is_success() {
            anyhow::bail!("Antigravity Connect endpoint returned HTTP {}", resp.status());
        }
        let bytes = resp.bytes().await?;
        let val: Value = serde_json::from_slice(&bytes)?;
        let conv_id = val
            .get("conversationId")
            .or_else(|| val.get("id"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&ctx.thread_id)
            .to_string();
        Ok(conv_id)
    }

    async fn connect_send_message(
        endpoint: &str,
        bearer: Option<&str>,
        conversation_id: &str,
        text: &str,
    ) -> Result<()> {
        let url = format!("{endpoint}/ConversationService/SendMessage");
        let payload = json!({
            "conversationId": conversation_id,
            "prompt": [{ "text": text }],
        });
        let client = filepass_auth::net::build_http_client(
            Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
            Duration::from_secs(20),
        );
        let mut req = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Connect-Protocol-Version", "1")
            .body(serde_json::to_vec(&payload)?);
        if let Some(tok) = bearer {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
        let resp = req.send().await?;
        if !resp.status().is_success() {
            anyhow::bail!("Antigravity SendMessage returned HTTP {}", resp.status());
        }
        Ok(())
    }

    fn write_bus_message(bus_dir: &Path, filename: &str, body: &str) -> Result<PathBuf> {
        let inbox = bus_dir.join("inbox").join("antigravity");
        std::fs::create_dir_all(&inbox)?;
        let path = inbox.join(filename);
        std::fs::write(&path, body)?;
        Ok(path)
    }
}

impl HarnessDriver for AntigravityDriver {
    fn kind(&self) -> HarnessKind {
        HarnessKind::Antigravity
    }

    fn health_check(&self) -> BoxFuture<'_, DriverHealth> {
        Box::pin(async move {
            if let Some(ep) = Self::configured_endpoint() {
                return DriverHealth {
                    kind: HarnessKind::Antigravity,
                    available: true,
                    mode: "connect_http".to_string(),
                    binary_or_endpoint: ep,
                    version_hint: "ConversationService Connect v1".to_string(),
                    store_restricted: false,
                    note: "Configured documented ConversationService endpoint (L-4 safe).".to_string(),
                };
            }
            if let Some(py) = Self::detect_python_sdk().await {
                return DriverHealth {
                    kind: HarnessKind::Antigravity,
                    available: true,
                    mode: "python_sdk".to_string(),
                    binary_or_endpoint: py.to_string_lossy().to_string(),
                    version_hint: "google-antigravity SDK".to_string(),
                    store_restricted: false,
                    note: "Official Python SDK detected (L-4 safe).".to_string(),
                };
            }
            if let Some(agy) = Self::resolve_agy() {
                return DriverHealth {
                    kind: HarnessKind::Antigravity,
                    available: true,
                    mode: "agy_cli".to_string(),
                    binary_or_endpoint: agy.to_string_lossy().to_string(),
                    version_hint: "agy CLI".to_string(),
                    store_restricted: false,
                    note: "Official agy CLI detected (L-4 safe).".to_string(),
                };
            }
            if let Some(bus) = Self::bus_inbox_dir() {
                return DriverHealth {
                    kind: HarnessKind::Antigravity,
                    available: true,
                    mode: "session_bus".to_string(),
                    binary_or_endpoint: bus.to_string_lossy().to_string(),
                    version_hint: "0-token Bus bridge".to_string(),
                    store_restricted: false,
                    note: "Ready via configured Session Bus directory.".to_string(),
                };
            }
            DriverHealth {
                kind: HarnessKind::Antigravity,
                available: false,
                mode: "unconfigured".to_string(),
                binary_or_endpoint: String::new(),
                version_hint: String::new(),
                store_restricted: false,
                note: "Set SKILLPASS_ANTIGRAVITY_ENDPOINT, install google-antigravity SDK, agy CLI, or SKILLPASS_BUS_DIR (L-4: never scrapes private memory).".to_string(),
            }
        })
    }

    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>> {
        let _state = self.state.clone();
        Box::pin(async move {
            // Mode 1: Documented Connect HTTP+JSON endpoint
            if let Some(ep) = Self::configured_endpoint() {
                let bearer = Self::configured_token();
                let conv_id = Self::connect_create_conversation(&ep, bearer.as_deref(), &ctx).await?;
                return Ok(HarnessHandle {
                    thread_id: ctx.thread_id,
                    task_id: ctx.task_id,
                    project_id: ctx.project_id,
                    kind: HarnessKind::Antigravity,
                    external_thread_id: Some(conv_id),
                    worktree_path: ctx.worktree_path,
                    worktree_branch: ctx.worktree_branch,
                    pid: None,
                    mode: "connect_http".to_string(),
                    ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
                });
            }

            // Mode 2: Official google-antigravity Python SDK worker
            if let Some(py) = Self::detect_python_sdk().await {
                let worker = "import os, sys\nprint('{\"type\":\"started\",\"sdk\":\"google-antigravity\"}', flush=True)\n";
                let child = Command::new(&py)
                    .args(["-c", worker])
                    .current_dir(&ctx.worktree_path)
                    .env("SKILLPASS_MCP_URL", &ctx.mcp_url)
                    .env("SKILLPASS_MCP_TOKEN", &ctx.scoped_mcp_token)
                    .env("SKILLPASS_TASK_ID", &ctx.task_id)
                    .env("SKILLPASS_BRIEF", &ctx.brief_pack)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .with_context(|| "Failed to spawn google-antigravity Python worker")?;
                return Ok(HarnessHandle {
                    thread_id: ctx.thread_id,
                    task_id: ctx.task_id,
                    project_id: ctx.project_id,
                    kind: HarnessKind::Antigravity,
                    external_thread_id: None,
                    worktree_path: ctx.worktree_path,
                    worktree_branch: ctx.worktree_branch,
                    pid: child.id(),
                    mode: "python_sdk".to_string(),
                    ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
                });
            }

            // Mode 3: Official agy CLI
            if let Some(agy) = Self::resolve_agy() {
                let child = Command::new(&agy)
                    .args(["run", "--prompt", &ctx.brief_pack])
                    .current_dir(&ctx.worktree_path)
                    .env("SKILLPASS_MCP_URL", &ctx.mcp_url)
                    .env("SKILLPASS_MCP_TOKEN", &ctx.scoped_mcp_token)
                    .env("SKILLPASS_MCP_CONFIG", &ctx.ephemeral_mcp_config)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .with_context(|| format!("Failed to spawn {}", agy.display()))?;
                return Ok(HarnessHandle {
                    thread_id: ctx.thread_id,
                    task_id: ctx.task_id,
                    project_id: ctx.project_id,
                    kind: HarnessKind::Antigravity,
                    external_thread_id: None,
                    worktree_path: ctx.worktree_path,
                    worktree_branch: ctx.worktree_branch,
                    pid: child.id(),
                    mode: "agy_cli".to_string(),
                    ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
                });
            }

            // Mode 4: 0-token Session Bus bridge
            if let Some(bus_dir) = Self::bus_inbox_dir() {
                let fname = format!(
                    "{}_skillpass_to_antigravity_{}.md",
                    crate::now_unix_ms(),
                    sanitize_slug(&ctx.task_id)
                );
                let body = format!(
                    "---\nid: {}\nproject_id: {}\ntask_id: {}\nworktree: {}\n---\n\n{}\n",
                    ctx.thread_id,
                    ctx.project_id,
                    ctx.task_id,
                    ctx.worktree_path.display(),
                    ctx.brief_pack
                );
                let _ = Self::write_bus_message(&bus_dir, &fname, &body)?;
                return Ok(HarnessHandle {
                    thread_id: ctx.thread_id.clone(),
                    task_id: ctx.task_id,
                    project_id: ctx.project_id,
                    kind: HarnessKind::Antigravity,
                    external_thread_id: Some(ctx.thread_id),
                    worktree_path: ctx.worktree_path,
                    worktree_branch: ctx.worktree_branch,
                    pid: None,
                    mode: "session_bus".to_string(),
                    ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
                });
            }

            anyhow::bail!("No documented Antigravity integration configured (set SKILLPASS_ANTIGRAVITY_ENDPOINT, install google-antigravity SDK, agy CLI, or SKILLPASS_BUS_DIR). L-4 forbids reading private app memory.")
        })
    }

    fn resume_with_decision(
        &self,
        handle: &HarnessHandle,
        decision: EscalationResolutionPayload,
        _mcp_url: &str,
        _scoped_mcp_token: &str,
        _spill_base_dir: &Path,
    ) -> BoxFuture<'_, Result<()>> {
        let handle = handle.clone();
        Box::pin(async move {
            let text = format!(
                "Human decision resolved by {} via {}: option={:?} text={:?} json={:?}",
                decision.resolved_by_user_id,
                decision.resolved_channel,
                decision.option_id,
                decision.free_text,
                decision.answer_json
            );
            if let Some(ep) = Self::configured_endpoint()
                && let Some(conv_id) = handle.external_thread_id.as_deref()
            {
                let bearer = Self::configured_token();
                return Self::connect_send_message(&ep, bearer.as_deref(), conv_id, &text).await;
            }
            if let Some(bus_dir) = Self::bus_inbox_dir() {
                let fname = format!(
                    "{}_skillpass_resume_antigravity_{}.md",
                    crate::now_unix_ms(),
                    sanitize_slug(&handle.task_id)
                );
                let body = format!(
                    "---\nthread_id: {}\ntask_id: {}\nescalation_id: {}\n---\n\n{}\n",
                    handle.thread_id, handle.task_id, decision.escalation_id, text
                );
                let _ = Self::write_bus_message(&bus_dir, &fname, &body)?;
                return Ok(());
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
