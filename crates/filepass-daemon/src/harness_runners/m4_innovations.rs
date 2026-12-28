//! `ProjectPass` Multi-Harness **`M4`** Innovations (`SPEC-PROJECTPASS-HARNESS-V1` v1.1-approved):
//! 1. Enriched `Context Brief Pack` (BrainPass + NotesPass + FilePass + DoD + GovPass Passport / `SANDBOX_READONLY`).
//! 2. `Smart Agent Matcher` (data classification, local RAM, store build, cost/privacy scores).
//! 3. `Race & Consensus Mode` (2–3 parallel isolated Git worktrees + select winner & discard losers).
//! 4. `Agent Pipeline Handoff` (configurable ordered multi-agent stage chain with L-3 validation).
//! 5. `Post-Task BrainPass Memory` (Legal **`L-5`**: mandatory `HTTP 422 RED_BIN_QUARANTINED` + upward `gov_tags` inheritance).
//! 6. `app.skillpass.space` E2EE `XChaCha20-Poly1305` relay hooks with honest AMS-1 notice.

use axum::http::StatusCode;
use filepass_vault::brain::IngestBrainDocReq;
use filepass_vault::harness::{
    AgentHarnessThreadDto, HONEST_AMS1_INFRA_NOTICE, HarnessRelayEnvelopeDto,
    ResolveEscalationReq, UpsertHarnessThreadReq, derive_harness_relay_key,
    open_harness_relay_envelope, seal_harness_relay_envelope,
};
use filepass_vault::superapp::UpdateProjectTaskReq;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sysinfo::System;

use super::{HarnessKind, sanitize, sanitize_slug, worktree};
use crate::{AppState, record_audit_event, schedule_superapp_cloud_sync};

// =========================================================================
// 1. Enriched Context Brief Pack
// =========================================================================

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ContextBriefPackReq {
    #[serde(default)]
    pub dod_commands: Vec<String>,
    #[serde(default)]
    pub dod_required_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContextBriefPackDto {
    pub project_id: String,
    pub task_id: String,
    pub markdown: String,
    pub brain_docs_included: usize,
    pub notes_included: usize,
    pub attachments_included: usize,
    pub gov_passport_scope: String,
    pub eu_ai_act_art50: bool,
}

pub fn build_enriched_context_brief_pack(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: &ContextBriefPackReq,
) -> std::result::Result<ContextBriefPackDto, (StatusCode, String)> {
    let project = state
        .vault
        .get_project(project_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("Project not found: {project_id}")))?;
    let task = state
        .vault
        .get_project_task(task_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("Task not found: {task_id}")))?;

    let brain_docs = state
        .vault
        .search_brain_docs(Some(&project.name), None, None, None, None, 5)
        .unwrap_or_default();
    let notes: Vec<_> = state
        .vault
        .list_notes()
        .unwrap_or_default()
        .into_iter()
        .filter(|n| n.linked_task_id == task_id || n.linked_project_id == project_id)
        .take(5)
        .collect();
    let passports = state.vault.list_gov_passports(None).unwrap_or_default();
    let matched_passport = passports.iter().find(|p| {
        p.certification_status.eq_ignore_ascii_case("active")
            || p.certification_status.eq_ignore_ascii_case("approved")
    });
    let gov_scope = if let Some(p) = matched_passport {
        format!("PASSPORT:{} ({})", p.passport_id, p.certification_status)
    } else {
        "SANDBOX_READONLY".to_string()
    };

    let mut md = Vec::new();
    md.push("# SkillPass Context Brief Pack".to_string());
    md.push(format!("- **Project:** {} (`{}`)", project.name, project.id));
    md.push(format!("- **Task:** {} (`{}`)", task.title, task.id));
    md.push(format!("- **GovPass Scope:** `{gov_scope}`"));
    if !project.tags.is_empty() {
        md.push(format!("- **Project Tags:** {}", project.tags.join(", ")));
    }
    if !task.description.trim().is_empty() {
        md.push(format!("\n## Description\n{}", task.description.trim()));
    }
    if !task.folder_uri.trim().is_empty() || !task.attachments.is_empty() {
        md.push("\n## FilePass Context".to_string());
        if !task.folder_uri.trim().is_empty() {
            md.push(format!("- Folder: `{}`", task.folder_uri));
        }
        for att in &task.attachments {
            md.push(format!("- Attachment: {} (`{}`)", att.name, att.uri));
        }
    }
    if !brain_docs.is_empty() {
        md.push("\n## BrainPass Rules & Memory".to_string());
        for d in &brain_docs {
            let snippet: String = d.markdown_anonymized.chars().take(180).collect();
            md.push(format!("- **{}** ({}): {}", d.title, d.sensitivity, snippet.replace('\n', " ")));
        }
    }
    if !notes.is_empty() {
        md.push("\n## Linked NotesPass".to_string());
        for n in &notes {
            let snippet: String = n.body.chars().take(160).collect();
            md.push(format!("- **{}**: {}", n.title, snippet.replace('\n', " ")));
        }
    }
    if !req.dod_commands.is_empty() || !req.dod_required_files.is_empty() {
        md.push("\n## Definition of Done (DoD)".to_string());
        for c in &req.dod_commands {
            md.push(format!("- Command: `{c}`"));
        }
        for f in &req.dod_required_files {
            md.push(format!("- Deliverable: `{f}`"));
        }
    }

    Ok(ContextBriefPackDto {
        project_id: project.id,
        task_id: task.id,
        markdown: md.join("\n"),
        brain_docs_included: brain_docs.len(),
        notes_included: notes.len(),
        attachments_included: task.attachments.len(),
        gov_passport_scope: gov_scope,
        eu_ai_act_art50: true,
    })
}

// =========================================================================
// 2. Smart Agent Matcher
// =========================================================================

#[derive(Debug, Clone, Serialize)]
pub struct AgentMatchRecommendationDto {
    pub agent_id: String,
    pub agent_name: String,
    pub provider: String,
    pub driver_kind: String,
    pub allowed: bool,
    pub score: i32,
    pub recommended: bool,
    pub cost_label: String,
    pub privacy_badge: String,
    pub reason: String,
}

pub fn recommend_agents_for_task(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    explicit_tags: &[String],
) -> std::result::Result<Vec<AgentMatchRecommendationDto>, (StatusCode, String)> {
    let project = state
        .vault
        .get_project(project_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("Project not found: {project_id}")))?;
    let task = state
        .vault
        .get_project_task(task_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("Task not found: {task_id}")))?;
    let agents = state
        .vault
        .list_agents()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let store_build = crate::is_store_managed_build();
    let mut sys = System::new();
    sys.refresh_memory();
    let avail_ram_gb = sys.total_memory() / (1024 * 1024 * 1024);

    let mut recs = Vec::with_capacity(agents.len());
    for a in agents {
        let kind = HarnessKind::from_agent(&a.provider, &a.id);
        let gate = sanitize::evaluate_external_cli_gate(
            &state.vault,
            &project,
            &task,
            kind,
            &a.provider,
            explicit_tags,
            store_build,
        );
        let is_local = kind == HarnessKind::LocalLoop;
        let high_privacy = gate.p_level >= 3 || gate.is_local_only || !gate.sector_tags.is_empty();

        let base_score = if !gate.allowed {
            0
        } else if is_local && high_privacy {
            98
        } else if is_local && avail_ram_gb >= 16 {
            85
        } else if is_local {
            72
        } else if matches!(kind, HarnessKind::ClaudeCode | HarnessKind::Codex) && !high_privacy {
            90
        } else if kind == HarnessKind::Antigravity && !high_privacy {
            86
        } else {
            78
        };
        let rating_adj = if gate.allowed {
            state
                .vault
                .list_agent_category_ratings(None)
                .ok()
                .and_then(|rs| rs.into_iter().find(|r| r.agent_id == a.id))
                .map(|r| ((r.ewma_score - 0.5) * 16.0).round() as i32)
                .unwrap_or(0)
        } else {
            0
        };
        let score: i32 = if base_score == 0 {
            0
        } else {
            (base_score as i32 + rating_adj).clamp(1, 100)
        };

        let privacy_badge = if is_local {
            "100% Local · Zero-Egress".to_string()
        } else if !gate.allowed {
            gate.error_code.clone().unwrap_or_else(|| "BLOCKED".to_string())
        } else {
            "BYO CLI · AnonimPass + L-3".to_string()
        };
        let cost_label = if is_local {
            "$0.00 · Local GPU".to_string()
        } else {
            "BYO Subscription / API".to_string()
        };
        let reason = if !gate.allowed {
            gate.reason
        } else if is_local && high_privacy {
            "Recommended: satisfies P3/P4 / local_only / sector:* with zero external egress.".to_string()
        } else if is_local {
            format!("Zero-cost local ReAct loop ({avail_ram_gb} GB RAM detected).")
        } else {
            "Capable external harness (protected by AnonimPass + L-3 Worktree Sanitizer).".to_string()
        };

        recs.push(AgentMatchRecommendationDto {
            agent_id: a.id,
            agent_name: a.name,
            provider: a.provider,
            driver_kind: kind.as_str().to_string(),
            allowed: gate.allowed,
            score,
            recommended: false,
            cost_label,
            privacy_badge,
            reason,
        });
    }

    recs.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.agent_name.cmp(&b.agent_name)));
    if let Some(first_allowed) = recs.iter_mut().find(|r| r.allowed) {
        first_allowed.recommended = true;
    }
    Ok(recs)
}

// =========================================================================
// 3. Race & Consensus Mode (2–3 Parallel Worktrees)
// =========================================================================

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RaceDispatchReq {
    pub agent_ids: Vec<String>,
    #[serde(default)]
    pub classification_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RaceCandidateDto {
    pub agent_id: String,
    pub driver_kind: String,
    pub allowed: bool,
    pub thread_id: Option<String>,
    pub worktree_path: Option<String>,
    pub worktree_branch: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RaceDispatchResultDto {
    pub race_group_id: String,
    pub project_id: String,
    pub task_id: String,
    pub candidates: Vec<RaceCandidateDto>,
}

pub async fn dispatch_race_mode(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: RaceDispatchReq,
) -> std::result::Result<RaceDispatchResultDto, (StatusCode, String)> {
    if req.agent_ids.len() < 2 || req.agent_ids.len() > 3 {
        return Err((
            StatusCode::BAD_REQUEST,
            "Race & Consensus Mode requires 2 or 3 agent_ids".to_string(),
        ));
    }

    let v = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let (project, task) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let p = v.get_project(&pid)?.ok_or_else(|| anyhow::anyhow!("Project not found"))?;
        let t = v.get_project_task(&tid)?.ok_or_else(|| anyhow::anyhow!("Task not found"))?;
        Ok((p, t))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;

    let folder_opt = if !task.folder_uri.trim().is_empty() {
        Some(task.folder_uri.trim().strip_prefix("local://").unwrap_or(task.folder_uri.trim()).to_string())
    } else {
        project.folders.first().map(|f| f.uri.trim().strip_prefix("local://").unwrap_or(f.uri.trim()).to_string())
    };
    let race_group_id = format!("race_{}", crate::generate_session_token().chars().take(12).collect::<String>());
    let store_build = crate::is_store_managed_build();
    let mut candidates = Vec::new();

    for (idx, aid) in req.agent_ids.iter().enumerate() {
        let v_a = state.vault.clone();
        let aid_c = aid.clone();
        let agent_opt = tokio::task::spawn_blocking(move || v_a.get_agent(&aid_c).ok().flatten())
            .await
            .unwrap_or(None);
        let (agent_name, agent_provider) = match agent_opt {
            Some(a) => (a.name, a.provider),
            None => (aid.clone(), aid.clone()),
        };
        let kind = HarnessKind::from_agent(&agent_provider, aid);
        let gate = sanitize::evaluate_external_cli_gate(
            &state.vault,
            &project,
            &task,
            kind,
            &agent_provider,
            &req.classification_tags,
            store_build,
        );
        if !gate.allowed {
            candidates.push(RaceCandidateDto {
                agent_id: aid.clone(),
                driver_kind: kind.as_str().to_string(),
                allowed: false,
                thread_id: None,
                worktree_path: None,
                worktree_branch: None,
                error: Some(format!("{}: {}", gate.error_code.unwrap_or_default(), gate.reason)),
            });
            continue;
        }

        let slug = format!("r{}-{}", idx + 1, sanitize_slug(&agent_name));
        let f_opt = folder_opt.clone();
        let pid_w = project_id.to_string();
        let tid_w = task_id.to_string();
        let ws = tokio::task::spawn_blocking(move || {
            worktree::prepare_task_workspace(f_opt.as_deref(), &pid_w, &tid_w, &slug)
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

        let meta_cp = json!({ "race_group_id": race_group_id, "candidate_index": idx }).to_string();
        let v_th = state.vault.clone();
        let th_req = UpsertHarnessThreadReq {
            task_id: task_id.to_string(),
            project_id: project_id.to_string(),
            agent_id: aid.clone(),
            driver_kind: kind.as_str().to_string(),
            worktree_path: Some(ws.worktree_path.to_string_lossy().to_string()),
            worktree_branch: ws.worktree_branch.clone(),
            run_state: "running".to_string(),
            status_text: Some(format!("Race candidate #{}/{}", idx + 1, req.agent_ids.len())),
            checkpoint_json: Some(meta_cp),
            ..Default::default()
        };
        let th = tokio::task::spawn_blocking(move || v_th.upsert_harness_thread(th_req))
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

        candidates.push(RaceCandidateDto {
            agent_id: aid.clone(),
            driver_kind: kind.as_str().to_string(),
            allowed: true,
            thread_id: Some(th.id),
            worktree_path: Some(ws.worktree_path.to_string_lossy().to_string()),
            worktree_branch: ws.worktree_branch,
            error: None,
        });
    }

    record_audit_event(
        state,
        "harness.race_dispatched",
        task_id,
        json!({ "project_id": project_id, "race_group_id": race_group_id, "count": candidates.len() }),
    )
    .await;
    schedule_superapp_cloud_sync(state);

    Ok(RaceDispatchResultDto {
        race_group_id,
        project_id: project_id.to_string(),
        task_id: task_id.to_string(),
        candidates,
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct SelectRaceWinnerReq {
    pub winner_thread_id: String,
    #[serde(default = "default_true")]
    pub discard_losers: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct SelectRaceWinnerResultDto {
    pub winner_thread: AgentHarnessThreadDto,
    pub discarded_thread_ids: Vec<String>,
}

pub async fn select_race_winner(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: SelectRaceWinnerReq,
) -> std::result::Result<SelectRaceWinnerResultDto, (StatusCode, String)> {
    let v = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let winner_id = req.winner_thread_id.clone();
    let discard_losers = req.discard_losers;

    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<SelectRaceWinnerResultDto> {
        let all_threads = v.list_harness_threads_for_project(&pid)?;
        let winner = all_threads
            .iter()
            .find(|t| t.id == winner_id && t.task_id == tid)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Winner thread not found: {winner_id}"))?;

        let race_group = winner
            .checkpoint_json
            .as_deref()
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .and_then(|val| val.get("race_group_id").and_then(|x| x.as_str()).map(String::from));

        let mut discarded = Vec::new();
        for t in all_threads {
            if t.task_id != tid || t.id == winner.id {
                continue;
            }
            let same_group = match &race_group {
                Some(rg) => t
                    .checkpoint_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|val| val.get("race_group_id").and_then(|x| x.as_str()).map(String::from))
                    .as_deref()
                    == Some(rg.as_str()),
                None => true,
            };
            if same_group {
                if discard_losers
                    && let Some(wt) = t.worktree_path.as_deref().filter(|s| !s.is_empty())
                {
                    let _ = worktree::discard_worktree(
                        None,
                        std::path::Path::new(wt),
                        t.worktree_branch.as_deref(),
                    );
                }
                let _ = v.update_harness_thread_checkpoint(&t.id, t.checkpoint_json.as_deref(), Some("cancelled"));
                discarded.push(t.id);
            }
        }

        let _ = v.update_harness_thread_checkpoint(&winner.id, winner.checkpoint_json.as_deref(), Some("in_review"));
        let _ = v.update_project_task(
            &pid,
            &tid,
            UpdateProjectTaskReq {
                status: Some("review".to_string()),
                active_session_id: Some(winner.id.clone()),
                worktree_branch: winner.worktree_branch.clone(),
                executor_agent_id: Some(winner.agent_id.clone()),
                ..Default::default()
            },
        );
        let refreshed = v.get_harness_thread_by_id(&winner.id)?.unwrap_or(winner);
        Ok(SelectRaceWinnerResultDto {
            winner_thread: refreshed,
            discarded_thread_ids: discarded,
        })
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;

    record_audit_event(
        state,
        "harness.race_winner_selected",
        task_id,
        json!({
            "project_id": project_id,
            "winner_thread_id": res.winner_thread.id,
            "discarded": res.discarded_thread_ids,
        }),
    )
    .await;
    Ok(res)
}

// =========================================================================
// 4. Agent Pipeline Handoff
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineStageDto {
    pub name: String,
    pub agent_id: String,
    #[serde(default)]
    pub role: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DispatchPipelineReq {
    #[serde(default)]
    pub stages: Vec<PipelineStageDto>,
    #[serde(default)]
    pub classification_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PipelineDispatchResultDto {
    pub thread: AgentHarnessThreadDto,
    pub stages: Vec<PipelineStageDto>,
    pub current_stage_index: usize,
    pub worktree_path: String,
    pub worktree_branch: Option<String>,
}

pub fn model_family(provider_or_agent: &str) -> &'static str {
    let low = provider_or_agent.trim().to_ascii_lowercase();
    if low.contains("openai") || low.contains("codex") || low.contains("gpt") {
        "openai"
    } else if low.contains("anthropic") || low.contains("claude") {
        "anthropic"
    } else if low.contains("google") || low.contains("gemini") || low.contains("antigravity") {
        "google"
    } else if low.contains("ollama") || low.contains("mlx") || low.contains("llamacpp") || low.contains("lmstudio") || low.contains("local") || low.contains("qwen") {
        "local"
    } else {
        "other"
    }
}

pub async fn dispatch_pipeline_handoff(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: DispatchPipelineReq,
) -> std::result::Result<PipelineDispatchResultDto, (StatusCode, String)> {
    let stages = if req.stages.is_empty() {
        vec![
            PipelineStageDto { name: "1. Plan".into(), agent_id: "agent_antigravity".into(), role: "architect".into() },
            PipelineStageDto { name: "2. Implement".into(), agent_id: "agent_claude".into(), role: "builder".into() },
            PipelineStageDto { name: "3. Verify & Security".into(), agent_id: "agent_ollama_local".into(), role: "verifier".into() },
            PipelineStageDto { name: "4. Human Merge".into(), agent_id: "human_owner".into(), role: "approver".into() },
        ]
    } else {
        req.stages
    };

    // BütyökAI M5: Cross-Model Independent Review (Author Family != Reviewer Family)
    let author_stage = stages.iter().find(|s| {
        let r = s.role.to_ascii_lowercase();
        r.contains("build") || r.contains("implement") || r.contains("author")
    });
    if let Some(author) = author_stage {
        let author_fam = model_family(&author.agent_id);
        for rev in stages.iter().filter(|s| {
            let r = s.role.to_ascii_lowercase();
            (r.contains("review") || r.contains("verify")) && s.agent_id != "human_owner"
        }) {
            let rev_fam = model_family(&rev.agent_id);
            if author_fam != "other" && author_fam == rev_fam {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!(
                        "CROSS_MODEL_REVIEW_REQUIRED: author '{}' ({author_fam}) and reviewer '{}' ({rev_fam}) share the same model family.",
                        author.agent_id, rev.agent_id
                    ),
                ));
            }
        }
    }

    let v = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let (project, task) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let p = v.get_project(&pid)?.ok_or_else(|| anyhow::anyhow!("Project not found"))?;
        let t = v.get_project_task(&tid)?.ok_or_else(|| anyhow::anyhow!("Task not found"))?;
        Ok((p, t))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;

    let store_build = crate::is_store_managed_build();
    for st in &stages {
        if st.agent_id == "human_owner" {
            continue;
        }
        let kind = HarnessKind::from_agent(&st.agent_id, &st.agent_id);
        let gate = sanitize::evaluate_external_cli_gate(
            &state.vault,
            &project,
            &task,
            kind,
            &st.agent_id,
            &req.classification_tags,
            store_build,
        );
        if !gate.allowed {
            return Err((
                StatusCode::FORBIDDEN,
                format!(
                    "Pipeline stage '{}' blocked by L-3 ({}): {}",
                    st.name,
                    gate.error_code.unwrap_or_default(),
                    gate.reason
                ),
            ));
        }
    }

    let folder_opt = if !task.folder_uri.trim().is_empty() {
        Some(task.folder_uri.trim().strip_prefix("local://").unwrap_or(task.folder_uri.trim()).to_string())
    } else {
        project.folders.first().map(|f| f.uri.trim().strip_prefix("local://").unwrap_or(f.uri.trim()).to_string())
    };
    let pid_w = project_id.to_string();
    let tid_w = task_id.to_string();
    let ws = tokio::task::spawn_blocking(move || {
        worktree::prepare_task_workspace(folder_opt.as_deref(), &pid_w, &tid_w, "pipeline")
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let cp_json = json!({
        "pipeline_stages": stages,
        "current_stage_index": 0,
    })
    .to_string();
    let first_agent = stages.first().map(|s| s.agent_id.clone()).unwrap_or_else(|| "pipeline".into());
    let first_kind = HarnessKind::from_agent(&first_agent, &first_agent);
    let v_th = state.vault.clone();
    let th_req = UpsertHarnessThreadReq {
        task_id: task_id.to_string(),
        project_id: project_id.to_string(),
        agent_id: first_agent,
        driver_kind: first_kind.as_str().to_string(),
        worktree_path: Some(ws.worktree_path.to_string_lossy().to_string()),
        worktree_branch: ws.worktree_branch.clone(),
        run_state: "running".to_string(),
        step_index: 1,
        step_total: stages.len() as i64,
        status_text: Some(format!("Pipeline stage: {}", stages[0].name)),
        checkpoint_json: Some(cp_json),
        ..Default::default()
    };
    let thread = tokio::task::spawn_blocking(move || v_th.upsert_harness_thread(th_req))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    record_audit_event(
        state,
        "harness.pipeline_started",
        task_id,
        json!({ "project_id": project_id, "thread_id": thread.id, "stages": stages.len() }),
    )
    .await;
    schedule_superapp_cloud_sync(state);

    Ok(PipelineDispatchResultDto {
        thread,
        stages,
        current_stage_index: 0,
        worktree_path: ws.worktree_path.to_string_lossy().to_string(),
        worktree_branch: ws.worktree_branch,
    })
}

// =========================================================================
// 5. Post-Task BrainPass Memory (Legal L-5: RED_BIN_QUARANTINED + Upward gov_tags)
// =========================================================================

#[derive(Debug, Clone, Default, Deserialize)]
pub struct SaveBrainMemoryReq {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub extra_notes: String,
    #[serde(default)]
    pub extra_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrainMemoryReceiptDto {
    pub doc_id: String,
    pub inherited_gov_tags: Vec<String>,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub eu_ai_act_art50: bool,
}

pub async fn save_post_task_brain_memory(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    req: SaveBrainMemoryReq,
) -> std::result::Result<BrainMemoryReceiptDto, (StatusCode, String)> {
    let v = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();

    let (project, task, thread, red_bin, prj_gov_tags, tsk_gov_tags, escalations, verifications) =
        tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
            let p = v.get_project(&pid)?.ok_or_else(|| anyhow::anyhow!("Project not found"))?;
            let t = v.get_project_task(&tid)?.ok_or_else(|| anyhow::anyhow!("Task not found"))?;
            let th = v.get_latest_harness_thread(&tid).ok().flatten();
            let rb = v.list_red_bin().unwrap_or_default();
            let p_tags = v.list_gov_resource_tags("project", &pid).unwrap_or_default();
            let t_tags = v.list_gov_resource_tags("task", &tid).unwrap_or_default();
            let escs = v.list_escalations(None, Some(&pid), Some(&tid), None).unwrap_or_default();
            let vers = v.list_task_verifications(&tid).unwrap_or_default();
            Ok((p, t, th, rb, p_tags, t_tags, escs, vers))
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::NOT_FOUND, format!("{e:#}")))?;

    // Legal L-5 Check 1: AI Red Bin HARD BLOCK -> HTTP 422 RED_BIN_QUARANTINED
    let thread_id = thread.as_ref().map(|t| t.id.as_str()).unwrap_or("");
    let matched_rb = red_bin.iter().find(|r| {
        (!thread_id.is_empty() && r.session_id == thread_id)
            || r.event_id == task_id
            || r.system_id == task_id
            || r.system_id == project_id
    });
    if let Some(rb_rec) = matched_rb {
        record_audit_event(
            state,
            "harness.brain_memory_red_bin_blocked",
            task_id,
            json!({
                "project_id": project_id,
                "red_bin_id": rb_rec.red_bin_id,
                "category": rb_rec.category,
            }),
        )
        .await;
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!(
                "RED_BIN_QUARANTINED: Post-task BrainPass memory blocked by Legal L-5 (record {}, reason: {})",
                rb_rec.red_bin_id, rb_rec.quarantined_reason
            ),
        ));
    }

    // Legal L-5 Check 2: Upward inheritance of (d_eff, p_eff, ip:*, sector:*) gov_tags
    let mut all_tags: Vec<String> = Vec::new();
    for t in &project.tags {
        all_tags.push(t.clone());
    }
    for t in &req.extra_tags {
        all_tags.push(t.clone());
    }
    for gt in prj_gov_tags.iter().chain(tsk_gov_tags.iter()) {
        all_tags.push(gt.tag_id.clone());
    }

    let mut d_eff: u8 = 0;
    let mut p_eff: u8 = 0;
    let mut ip_tags: Vec<String> = Vec::new();
    let mut sector_tags: Vec<String> = Vec::new();
    for raw in &all_tags {
        let low = raw.trim().to_ascii_lowercase();
        if low == "d3" || low == "gov:d3" || low.contains("nda") {
            d_eff = d_eff.max(3);
        } else if low == "d2" || low == "gov:d2" {
            d_eff = d_eff.max(2);
        } else if low == "d1" || low == "gov:d1" {
            d_eff = d_eff.max(1);
        }
        if low == "p4" || low == "gov:p4" {
            p_eff = p_eff.max(4);
        } else if low == "p3" || low == "gov:p3" {
            p_eff = p_eff.max(3);
        } else if low == "p2" || low == "gov:p2" {
            p_eff = p_eff.max(2);
        } else if low == "p1" || low == "gov:p1" {
            p_eff = p_eff.max(1);
        }
        if low.starts_with("ip:") {
            ip_tags.push(raw.trim().to_string());
        } else if low.starts_with("sector:") {
            sector_tags.push(raw.trim().to_string());
        }
    }

    let mut inherited_tags: Vec<String> = Vec::new();
    if d_eff > 0 {
        inherited_tags.push(format!("D{d_eff}"));
    }
    if p_eff > 0 {
        inherited_tags.push(format!("P{p_eff}"));
    }
    if let Some(strict_ip) = filepass_vault::gov::strictest_ip_tag(&ip_tags) {
        inherited_tags.push(strict_ip.to_string());
    } else {
        for ip in &ip_tags {
            inherited_tags.push(ip.clone());
        }
    }
    for s in sector_tags {
        inherited_tags.push(s);
    }
    inherited_tags.push("eu_ai_act:art50".to_string());
    inherited_tags.push("source:post_task_harness".to_string());
    inherited_tags.sort();
    inherited_tags.dedup();

    let mut md_lines = vec![
        format!("# Post-Task Learning: {}", task.title),
        format!("- Project: {} (`{}`)", project.name, project.id),
        format!("- Task: `{}`", task.id),
        format!("- Inherited Gov Tags: {}", inherited_tags.join(", ")),
    ];
    if !req.extra_notes.trim().is_empty() {
        md_lines.push(format!("\n## Human Summary\n{}", req.extra_notes.trim()));
    }
    if !escalations.is_empty() {
        md_lines.push("\n## Resolved Escalations".to_string());
        for e in &escalations {
            md_lines.push(format!(
                "- [{}] {} → status: {}, answer: {}",
                e.category,
                e.question_title,
                e.status,
                e.answer_json.as_deref().unwrap_or("-")
            ));
        }
    }
    if !verifications.is_empty() {
        md_lines.push("\n## DoD Verifications".to_string());
        for ver in &verifications {
            md_lines.push(format!(
                "- [{}] {} ({}): {}",
                if ver.passed { "PASS" } else { "FAIL" },
                ver.profile_kind,
                ver.command_or_rule,
                ver.summary_text
            ));
        }
    }
    let raw_md = md_lines.join("\n");
    let sensitivity = if d_eff >= 3 || p_eff >= 3 {
        "restricted"
    } else if d_eff >= 2 || p_eff >= 1 {
        "confidential"
    } else {
        "internal"
    };
    let doc_title = if !req.title.trim().is_empty() {
        req.title.trim().to_string()
    } else {
        format!("Lesson: {}", task.title)
    };

    let v_ing = state.vault.clone();
    let tags_for_ing = inherited_tags.clone();
    let pid_tag = project_id.to_string();
    let tid_tag = task_id.to_string();
    let doc = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let doc = v_ing.ingest_brain_document(&IngestBrainDocReq {
            source_kind: "project_lesson".to_string(),
            source_uri: format!("skillpass://projects/{pid_tag}/tasks/{tid_tag}"),
            source_machine: "local".to_string(),
            title: doc_title,
            mime_or_ext: "md".to_string(),
            raw_markdown: raw_md,
            sensitivity: sensitivity.to_string(),
            allowed_role_ids: vec![],
            allowed_agent_ids: vec![],
            tags: tags_for_ing.clone(),
            byte_size: 0,
            force_reindex: true,
        })?;
        // Best-effort assign matching gov_tags rows in vault
        for t in &tags_for_ing {
            let _ = v_ing.assign_gov_tag("brain_doc", &doc.id, t, "harness_m4", Some(&tid_tag), None, None);
        }
        Ok(doc)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    record_audit_event(
        state,
        "harness.brain_memory_saved",
        task_id,
        json!({
            "project_id": project_id,
            "doc_id": doc.id,
            "inherited_gov_tags": inherited_tags,
            "eu_ai_act_art50": true,
        }),
    )
    .await;
    schedule_superapp_cloud_sync(state);

    Ok(BrainMemoryReceiptDto {
        doc_id: doc.id,
        inherited_gov_tags: inherited_tags,
        pii_tokens_count: doc.pii_tokens_count,
        secrets_redacted_count: doc.secrets_redacted_count,
        eu_ai_act_art50: true,
    })
}

// =========================================================================
// 6. app.skillpass.space E2EE XChaCha20-Poly1305 Relay Hooks
// =========================================================================

pub fn relay_key_for_project(state: &AppState, project_id: &str) -> [u8; 32] {
    derive_harness_relay_key(state.token.as_str(), project_id)
}

pub async fn export_e2ee_relay_snapshot(
    state: &AppState,
    project_id: &str,
    task_id: &str,
) -> std::result::Result<HarnessRelayEnvelopeDto, (StatusCode, String)> {
    let v = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let (thread, escalations, verifications) =
        tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
            let th = v.get_latest_harness_thread(&tid)?;
            let escs = v.list_escalations(None, Some(&pid), Some(&tid), None)?;
            let vers = v.list_task_verifications(&tid)?;
            Ok((th, escs, vers))
        })
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let payload = json!({
        "project_id": project_id,
        "task_id": task_id,
        "infra_notice": HONEST_AMS1_INFRA_NOTICE,
        "thread": thread,
        "escalations": escalations,
        "verifications": verifications,
        "eu_ai_act_art50": true,
    });
    let key = relay_key_for_project(state, project_id);
    seal_harness_relay_envelope(&key, project_id, task_id, "snapshot", &payload)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))
}

pub async fn resolve_e2ee_relay_decision(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    envelope: HarnessRelayEnvelopeDto,
) -> std::result::Result<Value, (StatusCode, String)> {
    if envelope.project_id != project_id || envelope.task_id != task_id {
        return Err((
            StatusCode::FORBIDDEN,
            "Relay envelope project/task mismatch".to_string(),
        ));
    }
    let key = relay_key_for_project(state, project_id);
    let opened = open_harness_relay_envelope(&key, &envelope)
        .map_err(|e| (StatusCode::FORBIDDEN, format!("E2EE relay auth failed: {e:#}")))?;

    let escalation_id = opened
        .get("escalation_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "Missing escalation_id in E2EE payload".to_string()))?
        .to_string();
    let req = ResolveEscalationReq {
        resolved_by_user_id: opened
            .get("resolved_by_user_id")
            .and_then(|v| v.as_str())
            .unwrap_or("web-operator")
            .to_string(),
        option_id: opened.get("option_id").and_then(|v| v.as_str()).map(String::from),
        free_text: opened.get("free_text").and_then(|v| v.as_str()).map(String::from),
        answer_json: opened.get("answer_json").and_then(|v| v.as_str()).map(String::from),
        resolved_channel: opened
            .get("resolved_channel")
            .and_then(|v| v.as_str())
            .unwrap_or("web")
            .to_string(),
        maker_user_id: opened.get("maker_user_id").and_then(|v| v.as_str()).map(String::from),
        expected_content_hash: opened
            .get("expected_content_hash")
            .and_then(|v| v.as_str())
            .map(String::from),
    };

    let v = state.vault.clone();
    let eid = escalation_id.clone();
    let resolved = tokio::task::spawn_blocking(move || v.resolve_escalation_cas(&eid, req))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| {
            let msg = format!("{e:#}");
            let code = if msg.contains("cas_conflict") {
                StatusCode::CONFLICT
            } else if msg.contains("maker_checker_violation")
                || msg.contains("hard_stop")
                || msg.contains("content_hash_mismatch")
            {
                StatusCode::FORBIDDEN
            } else if msg.contains("not_found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            (code, msg)
        })?;

    record_audit_event(
        state,
        "harness.e2ee_relay_resolved",
        task_id,
        json!({
            "project_id": project_id,
            "escalation_id": resolved.id,
            "resolved_by": resolved.resolved_by_user_id,
            "infra_notice": HONEST_AMS1_INFRA_NOTICE,
        }),
    )
    .await;
    schedule_superapp_cloud_sync(state);

    let st_r = state.clone();
    let tid_r = task_id.to_string();
    let payload_r = super::EscalationResolutionPayload {
        escalation_id: resolved.id.clone(),
        option_id: None,
        free_text: None,
        answer_json: resolved.answer_json.clone(),
        resolved_by_user_id: resolved.resolved_by_user_id.clone().unwrap_or_default(),
        resolved_channel: "web".to_string(),
    };
    tokio::spawn(async move {
        let _ = super::resume_task_driver(&st_r, &tid_r, payload_r).await;
    });

    Ok(json!({
        "ok": true,
        "escalation": resolved,
        "relay_infra_notice": HONEST_AMS1_INFRA_NOTICE,
    }))
}
