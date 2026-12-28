//! `LocalAgentLoopDriver` — Built-in Rust ReAct + OpenAI-compatible `/v1/chat/completions` (`tools`) loop.
//!
//! Supports `Ollama` (`11434`), `MLX-LM` (`8080`), `LM Studio` (`1234`), `llama.cpp` (`8081`),
//! `GENESIS Core`, and P2P `ModellPass` Q-Nodes with:
//! - **Zero-Egress Guard:** verifies private/LAN/VPN host; never blocked in Store builds.
//! - **Turn Enclosure:** monotonic `step_index`, hard `max_steps` cap, paired start/end records.
//! - **Tool Output Spill Policy (16 KiB+):** spills oversized tool outputs to disk.
//! - **After-Call Compaction:** keeps system + brief + latest 6 messages verbatim.
//! - **0-GPU Pause & Exact Resume:** serializes `LocalLoopCheckpoint` to SQLCipher `checkpoint_json`.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use filepass_vault::harness::{CreateEscalationReq, EscalationOptionDto};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    BoxFuture, DriverHealth, EscalationResolutionPayload, HarnessDriver, HarnessHandle,
    HarnessKind, HarnessLaunchContext, dod_verifier, spill_output_if_large,
};
use crate::{AppState, record_audit_event};

pub const DEFAULT_MAX_STEPS: i64 = 20;
pub const DEFAULT_COMPACTION_MAX_CHARS: usize = 32_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalLoopCheckpoint {
    pub endpoint_url: String,
    pub model_name: String,
    pub provider: String,
    pub messages: Vec<Value>,
    pub step_index: i64,
    pub max_steps: i64,
    pub dod_commands: Vec<String>,
    pub dod_required_files: Vec<String>,
    pub worktree_path: String,
    pub worktree_branch: Option<String>,
    pub project_id: String,
    pub task_id: String,
    pub thread_id: String,
    pub agent_id: String,
    pub spill_base_dir: String,
}

pub fn default_endpoint_for_provider(provider: &str) -> &'static str {
    let p = provider.trim().to_ascii_lowercase();
    if p.contains("mlx") {
        "http://127.0.0.1:8080"
    } else if p.contains("lmstudio") || p.contains("lm_studio") {
        "http://127.0.0.1:1234"
    } else if p.contains("llamacpp") || p.contains("llama_cpp") || p.contains("llama.cpp") {
        "http://127.0.0.1:8081"
    } else {
        "http://127.0.0.1:11434"
    }
}

fn verify_private_local_endpoint(endpoint: &str, enforce_private: bool) -> Result<String> {
    let trimmed = endpoint.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        bail!("LocalAgentLoopDriver endpoint URL is empty");
    }
    let host = crate::extract_host_for_egress(&trimmed);
    if enforce_private && !crate::is_private_or_vpn_host(&host) {
        bail!(
            "LocalAgentLoopDriver zero-egress guard blocked non-private endpoint host '{host}'."
        );
    }
    Ok(trimmed)
}

fn is_forbidden_local_path(rel: &str) -> bool {
    let norm = rel.replace('\\', "/").to_ascii_lowercase();
    if norm.split('/').any(|seg| seg == ".git" || seg == ".." || seg == "vault") {
        return true;
    }
    let fname = norm.rsplit('/').next().unwrap_or(&norm);
    fname == ".env"
        || fname.starts_with(".env.")
        || fname.ends_with(".pem")
        || fname.ends_with(".key")
        || fname.ends_with(".p12")
        || fname.ends_with(".pfx")
}

fn resolve_sandboxed_path(worktree_path: &Path, rel_path: &str) -> Result<PathBuf> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() || trimmed.contains("..") {
        bail!("Invalid sandbox path: '{rel_path}'");
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        bail!("Absolute paths are forbidden in LocalAgentLoopDriver sandbox: '{rel_path}'");
    }
    if is_forbidden_local_path(trimmed) {
        bail!("Access to forbidden/secret path is blocked: '{rel_path}'");
    }
    let canonical_root = worktree_path
        .canonicalize()
        .unwrap_or_else(|_| worktree_path.to_path_buf());
    let candidate = canonical_root.join(p);
    if candidate.exists() {
        let canon = candidate.canonicalize()?;
        if !canon.starts_with(&canonical_root) {
            bail!("Path escapes worktree sandbox: '{rel_path}'");
        }
        return Ok(canon);
    }
    Ok(candidate)
}

/// DeepSeek-Harness invariant: compress middle messages when total serialized size exceeds `max_chars`.
/// Always preserves `messages[0..2]` (system + brief) and the last 6 messages verbatim.
pub fn compact_messages_after_call(messages: &mut Vec<Value>, max_chars: usize) -> bool {
    let total_chars: usize = messages.iter().map(|m| m.to_string().len()).sum();
    if total_chars <= max_chars || messages.len() <= 8 {
        return false;
    }
    let keep_head = 2_usize.min(messages.len());
    let keep_tail = 6_usize.min(messages.len().saturating_sub(keep_head));
    let mid_end = messages.len().saturating_sub(keep_tail);
    if mid_end <= keep_head {
        return false;
    }
    let compacted_count = mid_end - keep_head;
    let mut snippets = Vec::new();
    for m in &messages[keep_head..mid_end] {
        let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("msg");
        let txt = m
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(120)
            .collect::<String>();
        snippets.push(format!("- [{role}] {}", txt.replace('\n', " ")));
    }
    let summary_msg = json!({
        "role": "user",
        "content": format!(
            "[After-Call Compaction: {compacted_count} earlier turn(s) compressed]\n{}",
            snippets.into_iter().take(12).collect::<Vec<_>>().join("\n")
        )
    });
    messages.splice(keep_head..mid_end, std::iter::once(summary_msg));
    true
}

fn tool_definitions() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "list_files",
                "description": "List files inside the isolated task worktree.",
                "parameters": {
                    "type": "object",
                    "properties": { "dir": { "type": "string" } }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "read_file",
                "description": "Read a text file inside the isolated worktree (optional line range).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "start_line": { "type": "integer" },
                        "end_line": { "type": "integer" }
                    },
                    "required": ["path"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "write_file",
                "description": "Create or overwrite a file inside the isolated worktree.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string" },
                        "content": { "type": "string" }
                    },
                    "required": ["path", "content"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "run_command",
                "description": "Run a shell command inside the isolated worktree.",
                "parameters": {
                    "type": "object",
                    "properties": { "command": { "type": "string" } },
                    "required": ["command"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "escalate_question",
                "description": "Pause execution (0 GPU held) and ask the responsible human owner a question.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "category": { "type": "string" },
                        "severity": { "type": "string" },
                        "question_title": { "type": "string" },
                        "context_summary": { "type": "string" },
                        "options": { "type": "array", "items": { "type": "object" } },
                        "blocking": { "type": "boolean" }
                    },
                    "required": ["question_title"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "complete_task",
                "description": "Finish task and trigger deterministic DoD Verifier.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "summary": { "type": "string" },
                        "deliverables": { "type": "array", "items": { "type": "string" } },
                        "verification_commands_run": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["summary"]
                }
            }
        }
    ])
}

fn execute_local_fs_tool(
    worktree_path: &Path,
    spill_base: &Path,
    task_id: &str,
    tool_name: &str,
    args: &Value,
) -> Result<String> {
    match tool_name {
        "list_files" => {
            let target = match args.get("dir").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
                Some(rel) => resolve_sandboxed_path(worktree_path, rel)?,
                None => worktree_path.to_path_buf(),
            };
            let mut files = Vec::new();
            for entry in walkdir::WalkDir::new(&target)
                .max_depth(4)
                .into_iter()
                .filter_entry(|e| {
                    let n = e.file_name().to_string_lossy();
                    n != ".git" && n != "node_modules" && n != "target"
                })
                .flatten()
            {
                if entry.file_type().is_file() {
                    let rel = entry
                        .path()
                        .strip_prefix(worktree_path)
                        .unwrap_or(entry.path())
                        .to_string_lossy()
                        .to_string();
                    files.push(rel);
                    if files.len() >= 250 {
                        break;
                    }
                }
            }
            let (out, _) = spill_output_if_large(spill_base, task_id, "local_list", &files.join("\n"));
            Ok(out)
        }
        "read_file" => {
            let rel = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("Missing 'path'"))?;
            let path = resolve_sandboxed_path(worktree_path, rel)?;
            let content = std::fs::read_to_string(&path)?;
            let start = args
                .get("start_line")
                .and_then(|v| v.as_u64())
                .map(|n| n.saturating_sub(1) as usize)
                .unwrap_or(0);
            let end = args
                .get("end_line")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            let lines: Vec<&str> = content.lines().collect();
            let slice_end = end.unwrap_or(lines.len()).min(lines.len());
            let slice_start = start.min(slice_end);
            let sliced = lines[slice_start..slice_end].join("\n");
            let (out, _) = spill_output_if_large(spill_base, task_id, "local_read", &sliced);
            Ok(out)
        }
        "write_file" => {
            let rel = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("Missing 'path'"))?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("Missing 'content'"))?;
            let path = resolve_sandboxed_path(worktree_path, rel)?;
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&path, content)?;
            Ok(format!("Wrote {} bytes to {rel}", content.len()))
        }
        "run_command" => {
            let cmd = args
                .get("command")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("Missing 'command'"))?;
            let risk = crate::ecc_shield::assess_tool_risk("local_loop_run_command", cmd, "strict");
            if matches!(
                risk.suggested_action.to_ascii_lowercase().as_str(),
                "block" | "deny" | "hard_stop"
            ) {
                bail!(
                    "Blocked dangerous command by ECC Shield: {}",
                    risk.reasons.join("; ")
                );
            }
            #[cfg(windows)]
            let out = Command::new("cmd")
                .args(["/C", cmd])
                .current_dir(worktree_path)
                .output()?;
            #[cfg(not(windows))]
            let out = Command::new("sh")
                .args(["-c", cmd])
                .current_dir(worktree_path)
                .output()?;
            let code = out.status.code().unwrap_or(-1);
            let combined = format!(
                "exit_code={code}\n{}\n{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            let (spilled, _) = spill_output_if_large(spill_base, task_id, "local_cmd", &combined);
            Ok(spilled)
        }
        other => bail!("Unknown local tool: {other}"),
    }
}

pub async fn run_local_react_loop(
    state: AppState,
    mut cp: LocalLoopCheckpoint,
) -> Result<String> {
    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass-LocalLoop/{}", crate::CURRENT_VERSION)),
        Duration::from_secs(60),
    );
    let wt_path = PathBuf::from(&cp.worktree_path);
    let spill_base = PathBuf::from(&cp.spill_base_dir);
    let url = format!("{}/v1/chat/completions", cp.endpoint_url.trim_end_matches('/'));
    let default_ctx: i64 = 8192;
    let model_label = if cp.model_name.trim().is_empty() { "default" } else { cp.model_name.trim() }.to_string();
    let v_q = state.vault.clone();
    let j_id = cp.task_id.clone();
    let th_q = cp.thread_id.clone();
    let est_mb = filepass_vault::swarm_s1::estimate_vram_footprint_mb(4096, default_ctx, 1);
    let queue_slot_id = tokio::task::spawn_blocking(move || {
        v_q.enqueue_local_compute_slot(&j_id, &th_q, "local", 2, &model_label, default_ctx, est_mb, "D1/P0")
            .ok()
            .map(|s| s.id)
    })
    .await
    .ok()
    .flatten();

    while cp.step_index < cp.max_steps {
        cp.step_index += 1;
        let step = cp.step_index;
        record_audit_event(
            &state,
            "harness.local_turn_start",
            &cp.task_id,
            json!({ "thread_id": cp.thread_id, "step": step, "queue_slot_id": queue_slot_id }),
        )
        .await;

        let req_body = json!({
            "model": if cp.model_name.trim().is_empty() { "default" } else { cp.model_name.trim() },
            "messages": cp.messages,
            "tools": tool_definitions(),
            "tool_choice": "auto",
            "temperature": 0.2,
            "options": { "num_ctx": default_ctx }
        });
        let resp = client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&req_body)?)
            .send()
            .await
            .with_context(|| format!("Local model request failed: {url}"))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let err_txt = resp.text().await.unwrap_or_default();
            bail!("Local model HTTP {status}: {err_txt}");
        }
        let bytes = resp.bytes().await?;
        let val: Value = serde_json::from_slice(&bytes)?;

        // Track token usage (cost is always $0.00 on local GPU!)
        if let Some(usage) = val.get("usage") {
            let inp = usage.get("prompt_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let outp = usage.get("completion_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            if inp > 0 || outp > 0 {
                let v_u = state.vault.clone();
                let tid_u = cp.thread_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    v_u.update_harness_thread_usage(&tid_u, inp, outp, 0)
                })
                .await;
            }
        }

        let Some(msg) = val
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|c0| c0.get("message"))
            .cloned()
        else {
            bail!("Local model returned empty choices");
        };
        cp.messages.push(msg.clone());

        let tool_calls = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() {
            // No tool calls -> treat content as completion attempt and verify DoD
            let summary = msg
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("Completed local turn")
                .to_string();
            let v_p = state.vault.clone();
            let tid_p = cp.task_id.clone();
            let st_txt: String = summary.chars().take(160).collect();
            let _ = tokio::task::spawn_blocking(move || {
                v_p.update_harness_thread_progress(&tid_p, step, cp.max_steps, &st_txt, None)
            })
            .await;
            record_audit_event(
                &state,
                "harness.local_turn_end",
                &cp.task_id,
                json!({ "thread_id": cp.thread_id, "step": step, "tools": 0 }),
            )
            .await;
            let outcome = dod_verifier::run_dod_and_handle_strikes(
                &state,
                &cp.project_id,
                &cp.task_id,
                &cp.thread_id,
                &wt_path,
                dod_verifier::DodProfile {
                    code_commands: cp.dod_commands.clone(),
                    required_files: cp.dod_required_files.clone(),
                    require_all_checklist_done: false,
                    run_ecc_shield: true,
                    require_human_test_approval: false,
                },
            )
            .await?;
            return match outcome {
                dod_verifier::DodRunOutcome::AllPassed { .. } => {
                    if let Some(sid) = queue_slot_id.clone() {
                        let v_s = state.vault.clone();
                        let _ = tokio::task::spawn_blocking(move || v_s.complete_local_slot(&sid, false)).await;
                    }
                    Ok("in_review".to_string())
                }
                dod_verifier::DodRunOutcome::TestsWrittenAwaitingApproval { .. } => {
                    if let Some(sid) = queue_slot_id.clone() {
                        let v_s = state.vault.clone();
                        let _ = tokio::task::spawn_blocking(move || v_s.release_local_slot_pause(&sid)).await;
                    }
                    Ok("awaiting_human".to_string())
                }
                dod_verifier::DodRunOutcome::EscalatedThreeStrike { .. } => {
                    if let Some(sid) = queue_slot_id.clone() {
                        let v_s = state.vault.clone();
                        let _ = tokio::task::spawn_blocking(move || v_s.release_local_slot_pause(&sid)).await;
                    }
                    let cp_json = serde_json::to_string(&cp)?;
                    let v_cp = state.vault.clone();
                    let th_id = cp.thread_id.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        v_cp.update_harness_thread_checkpoint(&th_id, Some(&cp_json), Some("awaiting_human"))
                    })
                    .await;
                    Ok("awaiting_human".to_string())
                }
                dod_verifier::DodRunOutcome::RetryWithFeedback { feedback_summary, .. } => {
                    cp.messages.push(json!({
                        "role": "user",
                        "content": format!("DoD verification failed: {feedback_summary}. Please fix and call complete_task.")
                    }));
                    compact_messages_after_call(&mut cp.messages, DEFAULT_COMPACTION_MAX_CHARS);
                    continue;
                }
            };
        }

        for tc in tool_calls {
            let call_id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("call_0").to_string();
            let fn_obj = tc.get("function").cloned().unwrap_or(json!({}));
            let tool_name = fn_obj.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args: Value = match fn_obj.get("arguments") {
                Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!({})),
                Some(other) => other.clone(),
                None => json!({}),
            };

            let v_p = state.vault.clone();
            let tid_p = cp.task_id.clone();
            let st_txt = format!("Local tool: {tool_name}");
            let _ = tokio::task::spawn_blocking(move || {
                v_p.update_harness_thread_progress(&tid_p, step, cp.max_steps, &st_txt, Some("running"))
            })
            .await;

            if tool_name == "escalate_question" {
                let category = args
                    .get("category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("REQUIREMENT_AMBIGUITY")
                    .to_string();
                let severity = args
                    .get("severity")
                    .and_then(|v| v.as_str())
                    .unwrap_or("normal")
                    .to_string();
                let question_title = args
                    .get("question_title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Local AI needs guidance")
                    .to_string();
                let context_summary = args
                    .get("context_summary")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let blocking = args.get("blocking").and_then(|v| v.as_bool()).unwrap_or(true);
                let options: Vec<EscalationOptionDto> = args
                    .get("options")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();

                let esc = crate::harness_api::create_and_broadcast_escalation(
                    &state,
                    CreateEscalationReq {
                        project_id: cp.project_id.clone(),
                        task_id: cp.task_id.clone(),
                        session_id: cp.thread_id.clone(),
                        agent_id: cp.agent_id.clone(),
                        category,
                        severity,
                        question_title,
                        context_summary,
                        options,
                        blocking,
                        ..Default::default()
                    },
                )
                .await?;
                cp.messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": format!("Escalation created ({}). Execution paused with 0 GPU held.", esc.id)
                }));
                if blocking {
                    if let Some(sid) = queue_slot_id.clone() {
                        let v_s = state.vault.clone();
                        let _ = tokio::task::spawn_blocking(move || v_s.release_local_slot_pause(&sid)).await;
                    }
                    let cp_json = serde_json::to_string(&cp)?;
                    let v_cp = state.vault.clone();
                    let th_id = cp.thread_id.clone();
                    tokio::task::spawn_blocking(move || {
                        v_cp.update_harness_thread_checkpoint(&th_id, Some(&cp_json), Some("awaiting_human"))
                    })
                    .await??;
                    state.harness_registry.set_state(&cp.task_id, "awaiting_human").await;
                    record_audit_event(
                        &state,
                        "harness.local_turn_end",
                        &cp.task_id,
                        json!({ "thread_id": cp.thread_id, "step": step, "paused": true }),
                    )
                    .await;
                    return Ok("awaiting_human".to_string());
                }
                continue;
            }

            if tool_name == "complete_task" {
                let cmds: Vec<String> = args
                    .get("verification_commands_run")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_else(|| cp.dod_commands.clone());
                let delivs: Vec<String> = args
                    .get("deliverables")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_else(|| cp.dod_required_files.clone());
                let outcome = dod_verifier::run_dod_and_handle_strikes(
                    &state,
                    &cp.project_id,
                    &cp.task_id,
                    &cp.thread_id,
                    &wt_path,
                    dod_verifier::DodProfile {
                        code_commands: cmds,
                        required_files: delivs,
                        require_all_checklist_done: false,
                        run_ecc_shield: true,
                        require_human_test_approval: false,
                    },
                )
                .await?;
                match outcome {
                    dod_verifier::DodRunOutcome::AllPassed { .. } => {
                        if let Some(sid) = queue_slot_id.clone() {
                            let v_s = state.vault.clone();
                            let _ = tokio::task::spawn_blocking(move || v_s.complete_local_slot(&sid, false)).await;
                        }
                        let v_cp = state.vault.clone();
                        let th_id = cp.thread_id.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            v_cp.update_harness_thread_checkpoint(&th_id, None, Some("in_review"))
                        })
                        .await;
                        record_audit_event(
                            &state,
                            "harness.local_turn_end",
                            &cp.task_id,
                            json!({ "thread_id": cp.thread_id, "step": step, "outcome": "in_review" }),
                        )
                        .await;
                        return Ok("in_review".to_string());
                    }
                    dod_verifier::DodRunOutcome::TestsWrittenAwaitingApproval { .. } => {
                        if let Some(sid) = queue_slot_id.clone() {
                            let v_s = state.vault.clone();
                            let _ = tokio::task::spawn_blocking(move || v_s.release_local_slot_pause(&sid)).await;
                        }
                        return Ok("awaiting_human".to_string());
                    }
                    dod_verifier::DodRunOutcome::EscalatedThreeStrike { escalation_id, .. } => {
                        if let Some(sid) = queue_slot_id.clone() {
                            let v_s = state.vault.clone();
                            let _ = tokio::task::spawn_blocking(move || v_s.release_local_slot_pause(&sid)).await;
                        }
                        cp.messages.push(json!({
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": format!("3-Strike Loop Breaker escalated ({escalation_id}). Paused with 0 GPU held.")
                        }));
                        let cp_json = serde_json::to_string(&cp)?;
                        let v_cp = state.vault.clone();
                        let th_id = cp.thread_id.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            v_cp.update_harness_thread_checkpoint(&th_id, Some(&cp_json), Some("awaiting_human"))
                        })
                        .await;
                        return Ok("awaiting_human".to_string());
                    }
                    dod_verifier::DodRunOutcome::RetryWithFeedback {
                        strike_count,
                        feedback_summary,
                        ..
                    } => {
                        cp.messages.push(json!({
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": format!("DoD failed (strike {strike_count}/3): {feedback_summary}. Fix and retry.")
                        }));
                        continue;
                    }
                }
            }

            let tool_out = match execute_local_fs_tool(&wt_path, &spill_base, &cp.task_id, &tool_name, &args) {
                Ok(s) => s,
                Err(e) => format!("ERROR: {e:#}"),
            };
            cp.messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": tool_out
            }));
        }

        compact_messages_after_call(&mut cp.messages, DEFAULT_COMPACTION_MAX_CHARS);
        let cp_json = serde_json::to_string(&cp)?;
        let v_cp = state.vault.clone();
        let th_id = cp.thread_id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            v_cp.update_harness_thread_checkpoint(&th_id, Some(&cp_json), None)
        })
        .await;
        record_audit_event(
            &state,
            "harness.local_turn_end",
            &cp.task_id,
            json!({ "thread_id": cp.thread_id, "step": step }),
        )
        .await;
    }

    let v_f = state.vault.clone();
    let tid_f = cp.task_id.clone();
    let _ = tokio::task::spawn_blocking(move || {
        v_f.update_harness_thread_progress(&tid_f, cp.step_index, cp.max_steps, "Max steps reached", Some("failed"))
    })
    .await;
    Ok("max_steps".to_string())
}

pub struct LocalAgentLoopDriver {
    state: Option<AppState>,
}

impl LocalAgentLoopDriver {
    pub fn new(state: Option<AppState>) -> Self {
        Self { state }
    }
}

impl HarnessDriver for LocalAgentLoopDriver {
    fn kind(&self) -> HarnessKind {
        HarnessKind::LocalLoop
    }

    fn health_check(&self) -> BoxFuture<'_, DriverHealth> {
        Box::pin(async move {
            DriverHealth {
                kind: HarnessKind::LocalLoop,
                available: true,
                mode: "react_local_loop".to_string(),
                binary_or_endpoint: "Ollama / MLX / LM Studio / llama.cpp / Q-Node".to_string(),
                version_hint: "Built-in Rust ReAct v1".to_string(),
                store_restricted: false,
                note: "100% local/zero-egress capable ($0 GPU, 0-GPU pause checkpoint, P3/P4 allowed).".to_string(),
            }
        })
    }

    fn spawn_task(&self, ctx: HarnessLaunchContext) -> BoxFuture<'_, Result<HarnessHandle>> {
        let state = self.state.clone();
        Box::pin(async move {
            let raw_ep = if ctx.endpoint_url.trim().is_empty() {
                default_endpoint_for_provider(&ctx.agent_provider).to_string()
            } else {
                ctx.endpoint_url.clone()
            };
            let enforce_private = ctx
                .classification_tags
                .iter()
                .any(|t| matches!(t.as_str(), "P3" | "P4" | "local_only") || t.starts_with("sector:"));
            let endpoint_url = verify_private_local_endpoint(&raw_ep, enforce_private)?;

            let messages = vec![
                json!({
                    "role": "system",
                    "content": "You are a local SkillPass ReAct agent working inside an isolated worktree. Use tools (list_files, read_file, write_file, run_command, escalate_question, complete_task) carefully."
                }),
                json!({
                    "role": "user",
                    "content": ctx.brief_pack
                }),
            ];
            let cp = LocalLoopCheckpoint {
                endpoint_url,
                model_name: ctx.agent_model.clone(),
                provider: ctx.agent_provider.clone(),
                messages,
                step_index: 0,
                max_steps: DEFAULT_MAX_STEPS,
                dod_commands: ctx.dod_commands.clone(),
                dod_required_files: ctx.dod_required_files.clone(),
                worktree_path: ctx.worktree_path.to_string_lossy().to_string(),
                worktree_branch: ctx.worktree_branch.clone(),
                project_id: ctx.project_id.clone(),
                task_id: ctx.task_id.clone(),
                thread_id: ctx.thread_id.clone(),
                agent_id: ctx.agent_id.clone(),
                spill_base_dir: ctx.spill_base_dir.to_string_lossy().to_string(),
            };

            if let Some(st) = state {
                let cp_json = serde_json::to_string(&cp)?;
                let v_cp = st.vault.clone();
                let th_id = cp.thread_id.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    v_cp.update_harness_thread_checkpoint(&th_id, Some(&cp_json), Some("running"))
                })
                .await;

                tokio::spawn(async move {
                    if let Err(e) = run_local_react_loop(st.clone(), cp.clone()).await {
                        let v_e = st.vault.clone();
                        let tid_e = cp.task_id.clone();
                        let msg = format!("Local loop error: {e:#}");
                        let _ = tokio::task::spawn_blocking(move || {
                            v_e.update_harness_thread_progress(&tid_e, cp.step_index, cp.max_steps, &msg, Some("failed"))
                        })
                        .await;
                    }
                });
            }

            Ok(HarnessHandle {
                thread_id: ctx.thread_id,
                task_id: ctx.task_id,
                project_id: ctx.project_id,
                kind: HarnessKind::LocalLoop,
                external_thread_id: None,
                worktree_path: ctx.worktree_path,
                worktree_branch: ctx.worktree_branch,
                pid: None,
                mode: "react_local_loop".to_string(),
                ephemeral_mcp_config: Some(ctx.ephemeral_mcp_config),
            })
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
        let state = self.state.clone();
        let handle = handle.clone();
        Box::pin(async move {
            let Some(st) = state else { return Ok(()) };
            let v = st.vault.clone();
            let th_id = handle.thread_id.clone();
            let tid = handle.task_id.clone();
            let thread = tokio::task::spawn_blocking(move || {
                v.get_harness_thread_by_id(&th_id)
                    .ok()
                    .flatten()
                    .or_else(|| v.get_latest_harness_thread(&tid).ok().flatten())
            })
            .await?;
            let Some(cp_raw) = thread.and_then(|t| t.checkpoint_json).filter(|s| !s.trim().is_empty()) else {
                bail!("No checkpoint_json found to resume LocalAgentLoopDriver");
            };
            let mut cp: LocalLoopCheckpoint = serde_json::from_str(&cp_raw)?;
            cp.messages.push(json!({
                "role": "user",
                "content": format!(
                    "Human decision resolved by {} via {}: option={:?} text={:?} json={:?}. Continue.",
                    decision.resolved_by_user_id,
                    decision.resolved_channel,
                    decision.option_id,
                    decision.free_text,
                    decision.answer_json
                )
            }));
            let v_r = st.vault.clone();
            let th_r = cp.thread_id.clone();
            let _ = tokio::task::spawn_blocking(move || {
                v_r.update_harness_thread_checkpoint(&th_r, None, Some("running"))
            })
            .await;

            tokio::spawn(async move {
                let _ = run_local_react_loop(st, cp).await;
            });
            Ok(())
        })
    }

    fn cancel(&self, handle: &HarnessHandle, _reason: &str) -> BoxFuture<'_, Result<()>> {
        let state = self.state.clone();
        let th_id = handle.thread_id.clone();
        Box::pin(async move {
            if let Some(st) = state {
                let v = st.vault.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    v.update_harness_thread_checkpoint(&th_id, None, Some("cancelled"))
                })
                .await;
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_loop_after_call_compaction_and_spill_policy() {
        let mut msgs = vec![
            json!({ "role": "system", "content": "SYS" }),
            json!({ "role": "user", "content": "BRIEF" }),
        ];
        for i in 0..14 {
            msgs.push(json!({ "role": "user", "content": format!("turn-{i} {}", "x".repeat(400)) }));
        }
        let compacted = compact_messages_after_call(&mut msgs, 2000);
        assert!(compacted);
        assert_eq!(msgs[0]["content"], "SYS");
        assert_eq!(msgs[1]["content"], "BRIEF");
        assert!(msgs[2]["content"].as_str().unwrap().contains("After-Call Compaction"));
        assert!(msgs.last().unwrap()["content"].as_str().unwrap().contains("turn-13"));

        let tmp = std::env::temp_dir().join(format!(
            "sp_spill_m3_{}",
            crate::generate_session_token().chars().take(12).collect::<String>()
        ));
        let big = "A".repeat(20 * 1024);
        let (preview, spill_ref) = spill_output_if_large(&tmp, "tsk_s", "tool", &big);
        assert!(spill_ref.is_some());
        assert!(preview.contains("output spilled"));
        assert!(PathBuf::from(spill_ref.unwrap()).is_file());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
