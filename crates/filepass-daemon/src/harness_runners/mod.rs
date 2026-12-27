//! Multi-Harness Agent Dispatch Runners (`SPEC-PROJECTPASS-HARNESS-V1` M2).
//!
//! All external CLI execution, HTTP/Connect requests, and Git worktree operations
//! stay strictly inside `filepass-daemon` (never exposed to browser/WebView).

pub mod acp;
pub mod antigravity;
pub mod claude_code;
pub mod codex;
pub mod dod_verifier;
pub mod local_loop;
pub mod m4_innovations;
pub mod sanitize;
pub mod worktree;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use anyhow::Result;
use filepass_vault::harness::{AgentHarnessThreadDto, UpsertHarnessThreadReq};
use filepass_vault::superapp::UpdateProjectTaskReq;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::RwLock;

use crate::{AppState, record_audit_event, schedule_superapp_cloud_sync};

pub const SPILL_THRESHOLD_BYTES: usize = 16 * 1024;
pub const BYO_PROVIDER_NOTICE: &str = "BYO CLI Notice: OpenAI (Codex), Anthropic (Claude Code), and Google (Antigravity/Gemini CLI) are used under your own account as external third-party providers — they are NOT SuperSkiller.com ZRt. data processors under GDPR Art. 28.";

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessKind {
    Codex,
    ClaudeCode,
    Antigravity,
    LocalLoop,
    Acp,
}

impl HarnessKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            HarnessKind::Codex => "codex",
            HarnessKind::ClaudeCode => "claude_code",
            HarnessKind::Antigravity => "antigravity",
            HarnessKind::LocalLoop => "local_loop",
            HarnessKind::Acp => "acp",
        }
    }

    pub fn from_agent(provider: &str, agent_id: &str) -> Self {
        let p = provider.trim().to_ascii_lowercase();
        let a = agent_id.trim().to_ascii_lowercase();
        if p.contains("codex") || p == "openai" || a.contains("codex") {
            HarnessKind::Codex
        } else if p.contains("claude") || p == "anthropic" || a.contains("claude") {
            HarnessKind::ClaudeCode
        } else if p.contains("antigravity") || a.contains("antigravity") || a.contains("agy") {
            HarnessKind::Antigravity
        } else if matches!(
            p.as_str(),
            "ollama" | "mlx" | "lmstudio" | "llamacpp" | "local" | "genesis"
        ) || a.contains("ollama")
            || a.contains("mlx")
            || a.contains("lmstudio")
            || a.contains("llamacpp")
        {
            HarnessKind::LocalLoop
        } else {
            HarnessKind::Acp
        }
    }

    pub fn is_external_cloud_cli(&self) -> bool {
        matches!(
            self,
            HarnessKind::Codex
                | HarnessKind::ClaudeCode
                | HarnessKind::Antigravity
                | HarnessKind::Acp
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriverHealth {
    pub kind: HarnessKind,
    pub available: bool,
    pub mode: String,
    pub binary_or_endpoint: String,
    pub version_hint: String,
    pub store_restricted: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarnessLaunchContext {
    pub project_id: String,
    pub task_id: String,
    pub thread_id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub agent_provider: String,
    pub agent_model: String,
    #[serde(default)]
    pub endpoint_url: String,
    pub prompt: String,
    pub brief_pack: String,
    pub worktree_path: PathBuf,
    pub worktree_branch: Option<String>,
    pub mcp_url: String,
    pub scoped_mcp_token: String,
    pub ephemeral_mcp_config: PathBuf,
    pub spill_base_dir: PathBuf,
    pub dod_commands: Vec<String>,
    pub dod_required_files: Vec<String>,
    pub classification_tags: Vec<String>,
    pub max_runtime_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarnessHandle {
    pub thread_id: String,
    pub task_id: String,
    pub project_id: String,
    pub kind: HarnessKind,
    pub external_thread_id: Option<String>,
    pub worktree_path: PathBuf,
    pub worktree_branch: Option<String>,
    pub pid: Option<u32>,
    pub mode: String,
    pub ephemeral_mcp_config: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EscalationResolutionPayload {
    pub escalation_id: String,
    pub option_id: Option<String>,
    pub free_text: Option<String>,
    pub answer_json: Option<String>,
    pub resolved_by_user_id: String,
    pub resolved_channel: String,
}

pub trait HarnessDriver: Send + Sync {
    #[allow(dead_code)]
    fn kind(&self) -> HarnessKind;
    fn health_check(&self) -> BoxFuture<'_, DriverHealth>;
    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>>;
    fn resume_with_decision(
        &self,
        handle: &HarnessHandle,
        decision: EscalationResolutionPayload,
        mcp_url: &str,
        scoped_mcp_token: &str,
        spill_base_dir: &Path,
    ) -> BoxFuture<'_, Result<()>>;
    fn cancel(&self, handle: &HarnessHandle, reason: &str) -> BoxFuture<'_, Result<()>>;
}

#[derive(Debug, Clone)]
pub struct ActiveHarnessRun {
    pub handle: HarnessHandle,
    pub state: String,
    #[allow(dead_code)]
    pub started_at_ms: i64,
}

#[derive(Clone, Default)]
pub struct ActiveHarnessRegistry {
    runs: Arc<RwLock<HashMap<String, ActiveHarnessRun>>>,
}

impl ActiveHarnessRegistry {
    pub async fn register(&self, handle: HarnessHandle) {
        let now = crate::now_unix_ms() as i64;
        self.runs.write().await.insert(
            handle.task_id.clone(),
            ActiveHarnessRun {
                handle,
                state: "running".to_string(),
                started_at_ms: now,
            },
        );
    }

    pub async fn get(&self, task_id: &str) -> Option<ActiveHarnessRun> {
        self.runs.read().await.get(task_id).cloned()
    }

    pub async fn update_external_id(&self, task_id: &str, ext_id: &str) {
        if let Some(run) = self.runs.write().await.get_mut(task_id) {
            run.handle.external_thread_id = Some(ext_id.to_string());
        }
    }

    pub async fn set_state(&self, task_id: &str, st: &str) {
        if let Some(run) = self.runs.write().await.get_mut(task_id) {
            run.state = st.to_string();
        }
    }

    pub async fn remove(&self, task_id: &str) -> Option<ActiveHarnessRun> {
        self.runs.write().await.remove(task_id)
    }

    /// Marks matching active harness runs as killed for the 9-scope GovPass Kill Switch.
    pub async fn kill_matching(&self, scope: &str, target_id: &str) -> usize {
        let mut runs = self.runs.write().await;
        let mut killed = 0usize;
        for run in runs.values_mut() {
            if run.state == "killed" {
                continue;
            }
            let hit = match scope {
                "organization" => true,
                "single_run" => run.handle.task_id == target_id || target_id == "*",
                "single_agent" => run.handle.kind.as_str() == target_id || target_id == "*",
                "workflow" => run.handle.project_id == target_id || target_id == "*",
                _ => target_id == "*" || run.handle.task_id == target_id || run.handle.project_id == target_id,
            };
            if hit {
                run.state = "killed".to_string();
                killed += 1;
            }
        }
        killed
    }
}

/// Writes outputs larger than 16 KiB to disk so context windows stay clean.
pub fn spill_output_if_large(
    base_dir: &Path,
    task_id: &str,
    label: &str,
    text: &str,
) -> (String, Option<String>) {
    if text.len() <= SPILL_THRESHOLD_BYTES {
        return (text.to_string(), None);
    }
    let safe_task = sanitize_slug(task_id);
    let safe_label = sanitize_slug(label);
    let spill_dir = base_dir.join("harness_spills").join(safe_task);
    let _ = std::fs::create_dir_all(&spill_dir);
    let fname = format!("{}_{}.log", safe_label, crate::now_unix_ms());
    let path = spill_dir.join(fname);
    let _ = std::fs::write(&path, text);

    let head: String = text.chars().take(4096).collect();
    let tail_start = text.len().saturating_sub(2048);
    let tail = if text.is_char_boundary(tail_start) {
        &text[tail_start..]
    } else {
        let mut idx = tail_start;
        while idx < text.len() && !text.is_char_boundary(idx) {
            idx += 1;
        }
        &text[idx..]
    };
    let preview = format!(
        "{head}\n\n... [output spilled ({} bytes) -> {}] ...\n\n{tail}",
        text.len(),
        path.display()
    );
    (preview, Some(path.to_string_lossy().to_string()))
}

pub fn sanitize_slug(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() {
        "item".to_string()
    } else {
        trimmed.chars().take(40).collect()
    }
}

/// Writes an ephemeral MCP config JSON with strict `0600` permissions on Unix.
pub fn write_ephemeral_mcp_config(
    base_dir: &Path,
    task_id: &str,
    session_id: &str,
    mcp_url: &str,
    scoped_token: &str,
) -> Result<PathBuf> {
    let dir = base_dir.join("harness_mcp_configs");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!(
        "mcp_{}_{}.json",
        sanitize_slug(task_id),
        sanitize_slug(session_id)
    ));
    let payload = json!({
        "mcpServers": {
            "skillpass": {
                "type": "http",
                "url": mcp_url,
                "headers": {
                    "Authorization": format!("Bearer {scoped_token}")
                }
            }
        }
    });
    std::fs::write(&path, serde_json::to_vec_pretty(&payload)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}

pub fn cleanup_ephemeral_mcp_config(path: Option<&Path>) {
    if let Some(p) = path {
        let _ = std::fs::remove_file(p);
    }
}

pub fn build_driver(kind: HarnessKind, state: Option<AppState>) -> Box<dyn HarnessDriver> {
    match kind {
        HarnessKind::Codex => Box::new(codex::CodexDriver::new(state)),
        HarnessKind::ClaudeCode => Box::new(claude_code::ClaudeCodeDriver::new(state)),
        HarnessKind::Antigravity => Box::new(antigravity::AntigravityDriver::new(state)),
        HarnessKind::LocalLoop => Box::new(local_loop::LocalAgentLoopDriver::new(state)),
        HarnessKind::Acp => Box::new(acp::AcpUniversalDriver::new(state)),
    }
}

pub async fn drivers_health_summary(state: &AppState) -> Vec<DriverHealth> {
    let store_restricted = crate::is_store_managed_build();
    let mut codex_h = codex::CodexDriver::new(Some(state.clone()))
        .health_check()
        .await;
    let mut claude_h = claude_code::ClaudeCodeDriver::new(Some(state.clone()))
        .health_check()
        .await;
    let mut agy_h = antigravity::AntigravityDriver::new(Some(state.clone()))
        .health_check()
        .await;
    let local_h = local_loop::LocalAgentLoopDriver::new(Some(state.clone()))
        .health_check()
        .await;
    let mut acp_h = acp::AcpUniversalDriver::new(Some(state.clone()))
        .health_check()
        .await;
    if store_restricted {
        for h in [&mut codex_h, &mut claude_h, &mut agy_h, &mut acp_h] {
            h.available = false;
            h.store_restricted = true;
            h.note = "Disabled in Store-managed build (external host CLI restricted).".to_string();
        }
    }
    vec![codex_h, claude_h, agy_h, local_h, acp_h]
}

pub fn resolve_binary(env_override: &str, default_name: &str) -> Option<PathBuf> {
    if let Ok(ov) = std::env::var(env_override) {
        let trimmed = ov.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(default_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            for ext in ["exe", "cmd", "bat"] {
                let c = dir.join(format!("{default_name}.{ext}"));
                if c.is_file() {
                    return Some(c);
                }
            }
        }
    }
    None
}

pub fn build_context_brief_pack(
    project_name: &str,
    task_title: &str,
    task_description: &str,
    dod_commands: &[String],
    dod_required_files: &[String],
    classification_tags: &[String],
    worktree_path: &Path,
) -> String {
    let mut parts = vec![
        format!("# SkillPass Task Brief"),
        format!("Project: {project_name}"),
        format!("Task: {task_title}"),
        format!("Workspace: {}", worktree_path.display()),
    ];
    if !classification_tags.is_empty() {
        parts.push(format!("Data Classification: {}", classification_tags.join(", ")));
    }
    if !task_description.trim().is_empty() {
        parts.push(format!("\n## Description\n{}", task_description.trim()));
    }
    if !dod_commands.is_empty() || !dod_required_files.is_empty() {
        parts.push("\n## Definition of Done (DoD)".to_string());
        for cmd in dod_commands {
            parts.push(format!("- Verify command: `{cmd}`"));
        }
        for f in dod_required_files {
            parts.push(format!("- Required deliverable: `{f}`"));
        }
    }
    parts.push("\n## Protocol Rules".to_string());
    parts.push("- Call `skillpass_claim_task` when starting.".to_string());
    parts.push("- Call `skillpass_report_progress` on milestones.".to_string());
    parts.push("- Call `skillpass_escalate_question` for ambiguity, high-risk approvals, or blockers (0-token pause).".to_string());
    parts.push("- Call `skillpass_complete_task` when finished; DoD Verifier validates before In Review.".to_string());
    parts.push("- Respect SANDBOX_READONLY unless explicitly granted higher GovPass Passport scope.".to_string());
    parts.join("\n")
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DispatchHarnessHttpReq {
    pub agent_id: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub driver_override: Option<String>,
    #[serde(default)]
    pub dod_commands: Vec<String>,
    #[serde(default)]
    pub dod_required_files: Vec<String>,
    #[serde(default)]
    pub classification_tags: Vec<String>,
    #[serde(default)]
    pub byo_cli_acknowledged: bool,
    #[serde(default)]
    pub max_runtime_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DispatchHarnessResultDto {
    pub thread: AgentHarnessThreadDto,
    pub driver_kind: String,
    pub mode: String,
    pub worktree_path: String,
    pub worktree_branch: Option<String>,
    pub is_git_worktree: bool,
    pub sanitize_report: sanitize::WorktreeSanitizeReport,
    pub byo_provider_notice: String,
    pub eu_ai_act_art50: bool,
}

pub async fn dispatch_task_harness(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: DispatchHarnessHttpReq,
) -> std::result::Result<DispatchHarnessResultDto, (axum::http::StatusCode, String)> {
    use axum::http::StatusCode;

    let vault = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let aid = req.agent_id.clone();

    let (project, task, agent) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let project = vault
            .get_project(&pid)?
            .ok_or_else(|| anyhow::anyhow!("Project not found: {pid}"))?;
        let task = vault
            .get_project_task(&tid)?
            .ok_or_else(|| anyhow::anyhow!("Task not found: {tid}"))?;
        let agent = vault
            .get_agent(&aid)?
            .ok_or_else(|| anyhow::anyhow!("Agent not found: {aid}"))?;
        Ok((project, task, agent))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;

    let kind = match req.driver_override.as_deref().map(|s| s.trim().to_ascii_lowercase()) {
        Some(ref ov) if ov == "codex" => HarnessKind::Codex,
        Some(ref ov) if ov == "claude_code" || ov == "claude" => HarnessKind::ClaudeCode,
        Some(ref ov) if ov == "antigravity" || ov == "agy" => HarnessKind::Antigravity,
        Some(ref ov) if ov == "local_loop" || ov == "local" => HarnessKind::LocalLoop,
        Some(ref ov) if ov == "acp" => HarnessKind::Acp,
        _ => HarnessKind::from_agent(&agent.provider, &agent.id),
    };

    // Legal L-3 Hard-Block gate BEFORE creating worktree or spawning CLI!
    let store_build = crate::is_store_managed_build();
    let v_gate = state.vault.clone();
    let proj_g = project.clone();
    let task_g = task.clone();
    let prov_g = agent.provider.clone();
    let tags_g = req.classification_tags.clone();
    let gate = tokio::task::spawn_blocking(move || {
        sanitize::evaluate_external_cli_gate(
            &v_gate,
            &proj_g,
            &task_g,
            kind,
            &prov_g,
            &tags_g,
            store_build,
        )
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if !gate.allowed {
        record_audit_event(
            state,
            "harness.l3_hard_block",
            task_id,
            json!({
                "project_id": project_id,
                "agent_id": agent.id,
                "driver_kind": kind.as_str(),
                "error_code": gate.error_code,
                "reason": gate.reason,
                "d_level": gate.d_level,
                "p_level": gate.p_level,
            }),
        )
        .await;
        return Err((
            StatusCode::FORBIDDEN,
            format!("{}: {}", gate.error_code.unwrap_or_default(), gate.reason),
        ));
    }

    // Prepare isolated Git worktree or non-code output folder
    let folder_opt = if !task.folder_uri.trim().is_empty() {
        Some(task.folder_uri.trim().strip_prefix("local://").unwrap_or(task.folder_uri.trim()).to_string())
    } else {
        project.folders.first().map(|f| {
            f.uri.trim().strip_prefix("local://").unwrap_or(f.uri.trim()).to_string()
        })
    };
    let slug = sanitize_slug(&agent.name);
    let pid_wt = project_id.to_string();
    let tid_wt = task_id.to_string();
    let workspace = tokio::task::spawn_blocking(move || {
        worktree::prepare_task_workspace(folder_opt.as_deref(), &pid_wt, &tid_wt, &slug)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    // Legal L-3 Worktree Sanitizer (strips .env/.pem/.key/*secret*/vault/ and redacts D2/P1-P2)
    let v_san = state.vault.clone();
    let wt_san = workspace.worktree_path.clone();
    let tid_san = task_id.to_string();
    let d_lvl = gate.d_level;
    let p_lvl = gate.p_level;
    let mut sanitize_report = if kind.is_external_cloud_cli() {
        tokio::task::spawn_blocking(move || {
            sanitize::sanitize_worktree_for_external_cli(&v_san, &wt_san, &tid_san, d_lvl, p_lvl)
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?
    } else {
        sanitize::WorktreeSanitizeReport::default()
    };

    // Issue 256-bit CSPRNG scoped MCP token (SHA-256 hash stored only in vault)
    let thread_id = format!("hth_{}", crate::generate_session_token().chars().take(24).collect::<String>());
    let v_tok = state.vault.clone();
    let pid_tok = project_id.to_string();
    let tid_tok = task_id.to_string();
    let aid_tok = agent.id.clone();
    let sid_tok = thread_id.clone();
    let (scoped_token, _rec) = tokio::task::spawn_blocking(move || {
        v_tok.issue_scoped_mcp_token(&pid_tok, &tid_tok, &aid_tok, &sid_tok, 4 * 3_600_000)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let port = state.local_port.load(std::sync::atomic::Ordering::Relaxed);
    let mcp_url = if port > 0 {
        format!("http://127.0.0.1:{port}/mcp")
    } else {
        "http://127.0.0.1:47832/mcp".to_string()
    };
    let base_dir = crate::updater_base_dir(state);
    let ephemeral_mcp_config = write_ephemeral_mcp_config(
        &base_dir,
        task_id,
        &thread_id,
        &mcp_url,
        &scoped_token,
    )
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let effective_prompt = if !req.prompt.trim().is_empty() {
        req.prompt.trim().to_string()
    } else {
        format!("{}\n\n{}", task.title, task.description).trim().to_string()
    };
    let raw_brief_pack = build_context_brief_pack(
        &project.name,
        &task.title,
        &effective_prompt,
        &req.dod_commands,
        &req.dod_required_files,
        &gate.detected_tags,
        &workspace.worktree_path,
    );
    let brief_pack = if kind.is_external_cloud_cli() {
        let v_an = state.vault.clone();
        let tid_an = task_id.to_string();
        let raw_b = raw_brief_pack.clone();
        let (redacted_brief, pii_tok, sec_tok) = tokio::task::spawn_blocking(move || {
            sanitize::redact_brief_for_cloud_cli(&v_an, &tid_an, &raw_b, d_lvl, p_lvl)
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        sanitize_report.prompt_pii_tokens = pii_tok;
        sanitize_report.prompt_secrets_redacted = sec_tok;
        if pii_tok > 0 || sec_tok > 0 {
            record_audit_event(
                state,
                "harness.anonim_brief_redacted",
                task_id,
                json!({
                    "project_id": project_id,
                    "driver_kind": kind.as_str(),
                    "prompt_pii_tokens": pii_tok,
                    "prompt_secrets_redacted": sec_tok,
                }),
            )
            .await;
        }
        redacted_brief
    } else {
        raw_brief_pack
    };

    // Record initial thread row
    let v_th = state.vault.clone();
    let th_req = UpsertHarnessThreadReq {
        id: Some(thread_id.clone()),
        task_id: task_id.to_string(),
        project_id: project_id.to_string(),
        agent_id: agent.id.clone(),
        driver_kind: kind.as_str().to_string(),
        external_thread_id: None,
        worktree_path: Some(workspace.worktree_path.to_string_lossy().to_string()),
        worktree_branch: workspace.worktree_branch.clone(),
        run_state: "dispatched".to_string(),
        step_index: 0,
        step_total: req.dod_commands.len().max(1) as i64,
        status_text: Some("Dispatched".to_string()),
        checkpoint_json: None,
        input_tokens: 0,
        output_tokens: 0,
        cost_usd_cents: 0,
        strike_count: 0,
    };
    let mut thread = tokio::task::spawn_blocking(move || v_th.upsert_harness_thread(th_req))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    // Update task dual-accountability fields
    let v_up = state.vault.clone();
    let pid_up = project_id.to_string();
    let tid_up = task_id.to_string();
    let aid_up = agent.id.clone();
    let sid_up = thread_id.clone();
    let br_up = workspace.worktree_branch.clone().unwrap_or_default();
    let _ = tokio::task::spawn_blocking(move || {
        v_up.update_project_task(
            &pid_up,
            &tid_up,
            UpdateProjectTaskReq {
                status: Some("in_progress".to_string()),
                assignee_kind: Some("agent".to_string()),
                executor_agent_id: Some(aid_up),
                active_session_id: Some(sid_up),
                worktree_branch: Some(br_up),
                ..Default::default()
            },
        )
    })
    .await;

    let ctx = HarnessLaunchContext {
        project_id: project_id.to_string(),
        task_id: task_id.to_string(),
        thread_id: thread_id.clone(),
        agent_id: agent.id.clone(),
        agent_name: agent.name.clone(),
        agent_provider: agent.provider.clone(),
        agent_model: agent.model_name.clone(),
        endpoint_url: agent.endpoint_url.clone(),
        prompt: effective_prompt,
        brief_pack,
        worktree_path: workspace.worktree_path.clone(),
        worktree_branch: workspace.worktree_branch.clone(),
        mcp_url,
        scoped_mcp_token: scoped_token,
        ephemeral_mcp_config,
        spill_base_dir: base_dir,
        dod_commands: req.dod_commands,
        dod_required_files: req.dod_required_files,
        classification_tags: gate.detected_tags.clone(),
        max_runtime_secs: if req.max_runtime_secs == 0 {
            1800
        } else {
            req.max_runtime_secs.min(7200)
        },
    };

    let driver = build_driver(kind, Some(state.clone()));
    let handle = driver.spawn_task(ctx).await.map_err(|e| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("Harness launch failed: {e:#}"))
    })?;

    if let Some(ext_id) = handle.external_thread_id.as_deref() {
        let v_ext = state.vault.clone();
        let tid_e = thread_id.clone();
        let ext_c = ext_id.to_string();
        let _ = tokio::task::spawn_blocking(move || v_ext.update_harness_thread_external_id(&tid_e, &ext_c)).await;
        thread.external_thread_id = Some(ext_id.to_string());
    }
    state.harness_registry.register(handle.clone()).await;

    let v_run = state.vault.clone();
    let tid_r = task_id.to_string();
    let mode_lbl = handle.mode.clone();
    if let Ok(Ok(Some(updated))) = tokio::task::spawn_blocking(move || {
        v_run.update_harness_thread_progress(
            &tid_r,
            0,
            thread.step_total,
            &format!("Running ({mode_lbl})"),
            Some("running"),
        )
    })
    .await
    {
        thread = updated;
    }

    record_audit_event(
        state,
        "harness.dispatched",
        task_id,
        json!({
            "project_id": project_id,
            "thread_id": thread_id,
            "agent_id": agent.id,
            "driver_kind": kind.as_str(),
            "mode": handle.mode,
            "worktree_path": workspace.worktree_path,
            "worktree_branch": workspace.worktree_branch,
            "sanitized_removed": sanitize_report.removed_paths.len(),
            "sanitized_redacted": sanitize_report.redacted_files.len(),
            "byo_cli_acknowledged": req.byo_cli_acknowledged,
            "eu_ai_act_art50": true,
        }),
    )
    .await;
    crate::harness_api::emit_harness_signal(
        state,
        "harness_dispatched",
        json!({
            "project_id": project_id,
            "task_id": task_id,
            "thread": thread,
        }),
    );
    schedule_superapp_cloud_sync(state);

    Ok(DispatchHarnessResultDto {
        thread,
        driver_kind: kind.as_str().to_string(),
        mode: handle.mode,
        worktree_path: workspace.worktree_path.to_string_lossy().to_string(),
        worktree_branch: workspace.worktree_branch,
        is_git_worktree: workspace.is_git_worktree,
        sanitize_report,
        byo_provider_notice: gate.byo_provider_notice,
        eu_ai_act_art50: true,
    })
}

pub async fn resume_task_driver(
    state: &AppState,
    task_id: &str,
    decision: EscalationResolutionPayload,
) -> Result<bool> {
    let active = state.harness_registry.get(task_id).await;
    let handle = if let Some(run) = active {
        run.handle
    } else {
        // Reconstruct from vault thread so daemon restart or 0-token pause resumes cleanly!
        let v = state.vault.clone();
        let tid = task_id.to_string();
        let Some(thread) = tokio::task::spawn_blocking(move || v.get_latest_harness_thread(&tid)).await?? else {
            return Ok(false);
        };
        let kind = match thread.driver_kind.as_str() {
            "codex" => HarnessKind::Codex,
            "claude_code" => HarnessKind::ClaudeCode,
            "antigravity" => HarnessKind::Antigravity,
            "local_loop" => HarnessKind::LocalLoop,
            "acp" => HarnessKind::Acp,
            _ => return Ok(false),
        };
        let Some(wt) = thread.worktree_path.as_deref().filter(|s| !s.is_empty()) else {
            return Ok(false);
        };
        HarnessHandle {
            thread_id: thread.id,
            task_id: thread.task_id,
            project_id: thread.project_id,
            kind,
            external_thread_id: thread.external_thread_id,
            worktree_path: PathBuf::from(wt),
            worktree_branch: thread.worktree_branch,
            pid: None,
            mode: "resumed".to_string(),
            ephemeral_mcp_config: None,
        }
    };

    let v_tok = state.vault.clone();
    let pid_t = handle.project_id.clone();
    let tid_t = handle.task_id.clone();
    let sid_t = handle.thread_id.clone();
    let (scoped_token, _) = tokio::task::spawn_blocking(move || {
        v_tok.issue_scoped_mcp_token(&pid_t, &tid_t, "resumed-agent", &sid_t, 2 * 3_600_000)
    })
    .await??;

    let port = state.local_port.load(std::sync::atomic::Ordering::Relaxed);
    let mcp_url = if port > 0 {
        format!("http://127.0.0.1:{port}/mcp")
    } else {
        "http://127.0.0.1:47832/mcp".to_string()
    };
    let spill_base_dir = crate::updater_base_dir(state);
    let driver = build_driver(handle.kind, Some(state.clone()));
    driver
        .resume_with_decision(&handle, decision, &mcp_url, &scoped_token, &spill_base_dir)
        .await?;
    state.harness_registry.set_state(task_id, "resumed").await;
    Ok(true)
}

pub async fn cancel_task_driver(state: &AppState, task_id: &str, reason: &str) -> Result<()> {
    if let Some(run) = state.harness_registry.remove(task_id).await {
        let driver = build_driver(run.handle.kind, Some(state.clone()));
        let _ = driver.cancel(&run.handle, reason).await;
        cleanup_ephemeral_mcp_config(run.handle.ephemeral_mcp_config.as_deref());
    }
    Ok(())
}
