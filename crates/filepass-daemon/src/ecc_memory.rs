//! `BrainPass` Memory Vault v2 (`ecc.memory.v1`) & Continuous Learning v2.1 Instincts Handlers.
//!
//! - Create-only immutable memory entries (default `trust: "unreviewed"`).
//! - Pre-write secret blocker & bidi spoofing protection via `ecc_shield`.
//! - Optional Markdown mirror under `<sync_dir>/.skillpass/memory/<id>.md` (symlink-safe).
//! - Offline deterministic instinct extractor (zero external cloud calls).

use std::fs;
use std::path::Path;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use filepass_vault::{CreateInstinctReq, CreateMemoryEntryReq, MemoryListFilter};

use crate::ecc_shield::{
    contains_bidi_or_control_injection, detect_prompt_injection_patterns, detect_secret_matches,
    load_risk_events,
};
use crate::{AppState, api_err, record_audit_event, updater_base_dir};

fn mirror_memory_markdown(sync_dir: &str, id: &str, title: &str, kind: &str, scope: &str, body: &str) {
    if sync_dir.trim().is_empty() {
        return;
    }
    let dir = Path::new(sync_dir.trim()).join(".skillpass").join("memory");
    if let Ok(meta) = fs::symlink_metadata(&dir)
        && meta.file_type().is_symlink()
    {
        return;
    }
    let _ = fs::create_dir_all(&dir);
    let path = dir.join(format!("{id}.md"));
    if let Ok(meta) = fs::symlink_metadata(&path)
        && meta.file_type().is_symlink()
    {
        return;
    }
    // Create-only mirror: never overwrite an existing file
    if path.exists() {
        return;
    }
    let md = format!(
        "---\nschema: ecc.memory.v1\nid: {id}\ntitle: \"{}\"\nkind: {kind}\nscope: {scope}\ntrust: unreviewed\n---\n\n{body}\n",
        title.replace('"', "'")
    );
    let _ = fs::write(path, md.as_bytes());
}

// ============================================================================
// Memory Vault v2 Handlers
// ============================================================================

#[derive(Debug, Deserialize, Default)]
pub struct MemoryListQuery {
    pub q: Option<String>,
    pub scope: Option<String>,
    pub kind: Option<String>,
    pub trust: Option<String>,
    pub status: Option<String>,
    pub workspace_id: Option<String>,
    pub limit: Option<usize>,
}

pub async fn brain_memory_list_handler(
    State(state): State<AppState>,
    Query(q): Query<MemoryListQuery>,
) -> Response {
    let vault = state.vault.clone();
    let filter = MemoryListFilter {
        query: q.q,
        scope: q.scope,
        kind: q.kind,
        trust: q.trust,
        status: q.status,
        workspace_id: q.workspace_id,
        limit: q.limit.unwrap_or(100),
    };
    match tokio::task::spawn_blocking(move || vault.list_memory_entries(&filter)).await {
        Ok(Ok((items, truncated))) => Json(json!({
            "items": items,
            "truncated_by_budget": truncated,
        }))
        .into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

fn validate_memory_safety(title: &str, body: &str) -> Result<(), Response> {
    if contains_bidi_or_control_injection(title) || contains_bidi_or_control_injection(body) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": "bidi_control_rejected",
                "message": "Hidden Unicode bidirectional control characters are not allowed in Memory Vault.",
            })),
        )
            .into_response());
    }
    let combined = format!("{title}\n{body}");
    let secrets = detect_secret_matches(&combined);
    if !secrets.is_empty() {
        let rules: Vec<String> = secrets.into_iter().map(|(r, _)| r).collect();
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": "secret_leak_blocked",
                "message": "Secret pattern detected and blocked before saving to Memory Vault.",
                "rules": rules,
            })),
        )
            .into_response());
    }
    Ok(())
}

pub async fn brain_memory_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateMemoryEntryReq>,
) -> Response {
    if let Err(resp) = validate_memory_safety(&req.title, &req.body_markdown) {
        return resp;
    }
    let inj = detect_prompt_injection_patterns(&req.body_markdown);
    let vault = state.vault.clone();
    let sync_dir = state
        .sync
        .dashboard()
        .await
        .map(|d| d.sync_dir)
        .unwrap_or_default();
    match tokio::task::spawn_blocking(move || vault.create_memory_entry(&req)).await {
        Ok(Ok(entry)) => {
            mirror_memory_markdown(
                &sync_dir,
                &entry.id,
                &entry.title,
                &entry.kind,
                &entry.scope,
                &entry.body_markdown,
            );
            record_audit_event(
                &state,
                "brain_memory_created",
                &entry.id,
                json!({
                    "kind": entry.kind,
                    "scope": entry.scope,
                    "trust": entry.trust,
                    "sha256": entry.provenance.sha256,
                }),
            )
            .await;
            Json(json!({
                "ok": true,
                "item": entry,
                "injection_warnings": inj,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_memory_supersede_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<CreateMemoryEntryReq>,
) -> Response {
    if let Err(resp) = validate_memory_safety(&req.title, &req.body_markdown) {
        return resp;
    }
    let vault = state.vault.clone();
    let old_id = id.clone();
    let sync_dir = state
        .sync
        .dashboard()
        .await
        .map(|d| d.sync_dir)
        .unwrap_or_default();
    match tokio::task::spawn_blocking(move || vault.supersede_memory_entry(&old_id, &req)).await {
        Ok(Ok((old, created))) => {
            mirror_memory_markdown(
                &sync_dir,
                &created.id,
                &created.title,
                &created.kind,
                &created.scope,
                &created.body_markdown,
            );
            record_audit_event(
                &state,
                "brain_memory_superseded",
                &old.id,
                json!({ "superseded_by": created.id }),
            )
            .await;
            Json(json!({ "ok": true, "superseded": old, "item": created })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct MemoryReviewReq {
    pub decision: String, // "reviewed" | "rejected"
    #[serde(default)]
    pub reviewer: String,
}

pub async fn brain_memory_review_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<MemoryReviewReq>,
) -> Response {
    let vault = state.vault.clone();
    let mid = id.clone();
    match tokio::task::spawn_blocking(move || {
        vault.review_memory_entry(&mid, &req.decision, &req.reviewer)
    })
    .await
    {
        Ok(Ok(Some(item))) => {
            record_audit_event(
                &state,
                "brain_memory_reviewed",
                &item.id,
                json!({ "trust": item.trust, "reviewer": item.provenance.reviewed_by }),
            )
            .await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "memory entry not found"),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

// ============================================================================
// Continuous Learning v2.1 — Instincts Handlers
// ============================================================================

#[derive(Debug, Deserialize, Default)]
pub struct InstinctsListQuery {
    pub scope: Option<String>,
    pub project_id: Option<String>,
    pub domain: Option<String>,
    pub status: Option<String>,
}

pub async fn brain_instincts_list_handler(
    State(state): State<AppState>,
    Query(q): Query<InstinctsListQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.list_instincts(
            q.scope.as_deref(),
            q.project_id.as_deref(),
            q.domain.as_deref(),
            q.status.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateInstinctHttpReq {
    #[serde(flatten)]
    pub inner: CreateInstinctReq,
    #[serde(default)]
    pub source_session_id: String,
    #[serde(default)]
    pub source_event_id: String,
}

pub async fn brain_instincts_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateInstinctHttpReq>,
) -> Response {
    if (!req.source_session_id.trim().is_empty()
        && state.vault.is_red_bin_quarantined(&req.source_session_id))
        || (!req.source_event_id.trim().is_empty()
            && state.vault.is_red_bin_quarantined(&req.source_event_id))
        || state
            .vault
            .has_any_open_red_bin_for_system(&req.inner.project_id)
    {
        return crate::gov::gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_red_bin_quarantined",
            "AI Red Bin quarantine blocks instinct creation",
            "Karanténozott (AI Red Bin) munkamenetből vagy projektből tilos brain_instincts tanítást kinyerni.",
        );
    }
    if let Err(resp) = validate_memory_safety(&req.inner.trigger_pattern, &req.inner.action_guidance) {
        return resp;
    }
    let vault = state.vault.clone();
    let inner = req.inner;
    match tokio::task::spawn_blocking(move || vault.create_or_merge_instinct(&inner)).await {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "brain_instinct_created",
                &item.id,
                json!({ "scope": item.scope, "domain": item.domain, "confidence": item.confidence }),
            )
            .await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct InstinctReinforceReq {
    pub positive: bool,
    #[serde(default)]
    pub project_id: String,
}

pub async fn brain_instinct_reinforce_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<InstinctReinforceReq>,
) -> Response {
    let vault = state.vault.clone();
    let pid = if req.project_id.trim().is_empty() {
        None
    } else {
        Some(req.project_id)
    };
    match tokio::task::spawn_blocking(move || {
        vault.reinforce_instinct(&id, req.positive, pid.as_deref())
    })
    .await
    {
        Ok(Ok(Some(item))) => Json(json!({ "ok": true, "item": item })).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "instinct not found"),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct InstinctPromoteReq {
    #[serde(default)]
    pub target: String, // "global" | "skill"
}

pub async fn brain_instinct_promote_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Option<Json<InstinctPromoteReq>>,
) -> Response {
    let target = body
        .map(|Json(b)| b.target)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "global".to_string());
    let vault = state.vault.clone();
    let iid = id.clone();
    let res = tokio::task::spawn_blocking(move || {
        let skill_mem_id = if target.eq_ignore_ascii_case("skill") {
            let existing = vault
                .list_instincts(None, None, None, None)?
                .into_iter()
                .find(|x| x.id == iid);
            if let Some(inst) = existing {
                let mem = vault.create_memory_entry(&CreateMemoryEntryReq {
                    title: format!("Promoted Skill: {}", inst.trigger_pattern),
                    kind: "runbook".to_string(),
                    scope: "team".to_string(),
                    workspace_id: String::new(),
                    source_harness: "instinct-evolution".to_string(),
                    tags: vec!["instinct".to_string(), inst.domain.clone(), "skill".to_string()],
                    links: vec![inst.id.clone()],
                    source: format!("instinct:{}", inst.id),
                    author: "continuous-learning-v2".to_string(),
                    confidence: Some(inst.confidence),
                    body_markdown: format!(
                        "# {}\n\n- **Trigger:** {}\n- **Guidance:** {}\n- **Confidence:** {:.0}%\n- **Evidence:** {} observations across {} project(s)\n",
                        inst.trigger_pattern,
                        inst.trigger_pattern,
                        inst.action_guidance,
                        inst.confidence * 100.0,
                        inst.evidence_count,
                        inst.seen_projects.len().max(1),
                    ),
                })?;
                Some(mem.id)
            } else {
                None
            }
        } else {
            None
        };
        vault.promote_instinct(&iid, &target, skill_mem_id.as_deref())
    })
    .await;
    match res {
        Ok(Ok(Some(item))) => {
            record_audit_event(
                &state,
                "brain_instinct_promoted",
                &item.id,
                json!({ "scope": item.scope, "status": item.status, "skill_id": item.promoted_to_skill_id }),
            )
            .await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "instinct not found"),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_instinct_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_instinct(&id)).await {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => api_err(StatusCode::NOT_FOUND, "instinct not found"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ExtractInstinctsReq {
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub project_name: String,
}

/// Deterministic offline instinct extractor from local BrainPass docs & AgentPass risk history.
/// Makes zero external cloud calls (100% EU Sovereign).
pub async fn brain_instincts_extract_handler(
    State(state): State<AppState>,
    body: Option<Json<ExtractInstinctsReq>>,
) -> Response {
    let req = body.map(|Json(b)| b).unwrap_or_default();
    if state.vault.has_any_open_red_bin_for_system(&req.project_id) {
        return crate::gov::gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_red_bin_quarantined",
            "AI Red Bin quarantine blocks instinct extraction",
            "Nyitott AI Red Bin karantén rekord miatt az automatikus instinct kinyerés blokkolva van.",
        );
    }
    let base_dir = updater_base_dir(&state);
    let risk_events = load_risk_events(&base_dir);
    let vault = state.vault.clone();

    let res = tokio::task::spawn_blocking(move || {
        let mut created = Vec::new();
        let pid = req.project_id.trim().to_string();
        let pname = if req.project_name.trim().is_empty() {
            "Default Workspace".to_string()
        } else {
            req.project_name.trim().to_string()
        };

        let blocked_count = risk_events
            .iter()
            .filter(|e| e.suggested_action == "block")
            .count();
        if blocked_count > 0 {
            let inst = vault.create_or_merge_instinct(&CreateInstinctReq {
                trigger_pattern: "when running high-risk or destructive tool calls".to_string(),
                action_guidance: format!(
                    "Keep Hook Profile at 'strict' or 'standard' and require human approval ({blocked_count} recent block event(s) observed)."
                ),
                domain: "security".to_string(),
                scope: "project".to_string(),
                project_id: pid.clone(),
                project_name: pname.clone(),
                confidence: Some(0.68),
                source: "offline-risk-extractor".to_string(),
            })?;
            created.push(inst);
        }

        let docs = vault
            .search_brain_docs(None, None, None, None, None, 30)
            .unwrap_or_default();
        let pii_docs = docs.iter().filter(|d| d.pii_tokens_count > 0).count();
        if pii_docs > 0 {
            let inst = vault.create_or_merge_instinct(&CreateInstinctReq {
                trigger_pattern: "when sharing or summarizing indexed documents".to_string(),
                action_guidance: format!(
                    "Always pass content through AnonimPass PII masking first ({pii_docs} document(s) contain masked PII entities)."
                ),
                domain: "compliance".to_string(),
                scope: "project".to_string(),
                project_id: pid.clone(),
                project_name: pname.clone(),
                confidence: Some(0.72),
                source: "offline-brain-extractor".to_string(),
            })?;
            created.push(inst);
        }

        if created.is_empty() {
            let inst = vault.create_or_merge_instinct(&CreateInstinctReq {
                trigger_pattern: "when updating shared workspace memory or runbooks".to_string(),
                action_guidance: "Create new versioned entries (supersede) and complete human review before promoting memories to trusted instructions.".to_string(),
                domain: "workflow".to_string(),
                scope: "project".to_string(),
                project_id: pid,
                project_name: pname,
                confidence: Some(0.58),
                source: "offline-baseline-seed".to_string(),
            })?;
            created.push(inst);
        }

        Ok::<_, anyhow::Error>(created)
    })
    .await;

    match res {
        Ok(Ok(items)) => Json(json!({ "ok": true, "extracted": items })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}
