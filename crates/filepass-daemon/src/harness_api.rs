use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::harness::{
    AgentHarnessThreadDto, CreateEscalationReq, EscalationOptionDto, ProjectTaskEscalationDto,
    ProjectTaskVerificationDto, ResolveEscalationReq,
};
use filepass_vault::superapp::{CreateTalkChannelReq, CreateTalkMessageReq, UpdateProjectTaskReq};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{AppState, api_err, record_audit_event, schedule_superapp_cloud_sync};

#[derive(Debug, Clone)]
pub(crate) struct McpScopedAuth(pub filepass_vault::harness::ScopedMcpTokenRecord);

pub(crate) fn active_user_id(state: &AppState) -> String {
    let auth = state.vault.get_skillpass_auth();
    if !auth.account_email.trim().is_empty() {
        auth.account_email
    } else if !auth.subject_id.trim().is_empty() {
        auth.subject_id
    } else {
        "local-operator".to_string()
    }
}

pub(crate) async fn ensure_task_talk_channel(
    state: &AppState,
    project_id: &str,
    task_id: &str,
) -> anyhow::Result<String> {
    let vault = state.vault.clone();
    let pid = project_id.to_string();
    let tid = task_id.to_string();
    let target_tag = format!("task:{tid}");

    let existing = tokio::task::spawn_blocking(move || {
        let chns = vault.list_talk_channels().unwrap_or_default();
        chns.into_iter()
            .find(|c| c.target_type == "task_harness" && c.target_id == target_tag)
            .map(|c| c.id)
    })
    .await?;
    if let Some(id) = existing {
        return Ok(id);
    }

    let vault2 = state.vault.clone();
    let pid2 = pid.clone();
    let tid2 = tid.clone();
    let ch_name = tokio::task::spawn_blocking(move || {
        let pname = vault2
            .get_project(&pid2)
            .ok()
            .flatten()
            .map(|p| p.name)
            .unwrap_or_else(|| "Project".to_string());
        let tname = vault2
            .get_project_task(&tid2)
            .ok()
            .flatten()
            .map(|t| t.title)
            .unwrap_or_else(|| tid2.clone());
        let short_title: String = tname.chars().take(48).collect();
        format!("{pname} · #{short_title}")
    })
    .await?;

    let vault3 = state.vault.clone();
    let created = tokio::task::spawn_blocking(move || {
        vault3.create_talk_channel(CreateTalkChannelReq {
            name: ch_name,
            topic: format!("Agent task thread · {tid}"),
            kind: "channel".to_string(),
            project_id: pid,
            linked_folder_uri: String::new(),
            participants: Vec::new(),
            meeting_notes: String::new(),
            target_type: "task_harness".to_string(),
            target_id: format!("task:{tid}"),
            target_label: tid,
            target_meta: json!({ "source": "projectpass_harness" }),
            created_by_device: String::new(),
            created_by_sub: String::new(),
            visibility: Some("public".to_string()),
        })
    })
    .await??;
    Ok(created.id)
}

pub(crate) async fn post_task_thread_message(
    state: &AppState,
    project_id: &str,
    task_id: &str,
    sender: &str,
    sender_type: &str,
    kind: &str,
    body: String,
    agent_id: &str,
) -> Option<filepass_vault::superapp::TalkMessageDto> {
    let ch_id = ensure_task_talk_channel(state, project_id, task_id)
        .await
        .ok()?;
    let local_id = crate::talk_mesh::resolve_local_identity(state).await;
    let mut req = CreateTalkMessageReq {
        sender: sender.to_string(),
        kind: kind.to_string(),
        body,
        translated_body: String::new(),
        lang: "hu".to_string(),
        attachment_uri: String::new(),
        attachment_name: String::new(),
        sender_type: sender_type.to_string(),
        sender_agent_id: agent_id.to_string(),
        sender_agent_provider: if sender_type == "agent" {
            "harness".to_string()
        } else {
            String::new()
        },
        sender_agent_model: String::new(),
        ..Default::default()
    };
    crate::talk_mesh::stamp_outgoing_message_req(&mut req, &local_id);
    let vault = state.vault.clone();
    let msg = tokio::task::spawn_blocking(move || vault.add_talk_message(&ch_id, req))
        .await
        .ok()?
        .ok()?;
    let sent = crate::talk_mesh::broadcast_talk_message(state.clone(), msg).await;
    Some(sent)
}

pub(crate) fn emit_harness_signal(state: &AppState, event_type: &str, payload: serde_json::Value) {
    let env = json!({
        "type": event_type,
        "payload": payload,
    });
    let _ = state.signal_tx.send(env.to_string());
}

pub(crate) async fn create_and_broadcast_escalation(
    state: &AppState,
    mut req: CreateEscalationReq,
) -> anyhow::Result<ProjectTaskEscalationDto> {
    let fallback_user = active_user_id(state);
    let vault = state.vault.clone();
    let pid = req.project_id.clone();
    let tid = req.task_id.clone();
    let cat = req.category.clone();
    let fb = fallback_user.clone();
    let routing = tokio::task::spawn_blocking(move || {
        vault.resolve_escalation_recipient(&pid, &tid, &cat, &fb)
    })
    .await??;

    if req.routed_to_user_id.trim().is_empty() {
        req.routed_to_user_id = routing.routed_to_user_id.clone();
    }
    if req.substitute_user_id.is_none() {
        req.substitute_user_id = routing.substitute_user_id.clone();
    }
    if req.dispatched_by_user_id.trim().is_empty() {
        let v_disp = state.vault.clone();
        let tid_d = req.task_id.clone();
        let inferred = tokio::task::spawn_blocking(move || {
            v_disp
                .get_project_task(&tid_d)
                .ok()
                .flatten()
                .map(|t| {
                    if !t.reporter_human_id.trim().is_empty() {
                        t.reporter_human_id
                    } else {
                        String::new()
                    }
                })
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        if !inferred.is_empty() {
            req.dispatched_by_user_id = inferred;
        }
    }

    let vault2 = state.vault.clone();
    let esc = tokio::task::spawn_blocking(move || vault2.create_escalation(req)).await??;

    if esc.blocking {
        let v3 = state.vault.clone();
        let pid3 = esc.project_id.clone();
        let tid3 = esc.task_id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = v3.update_project_task(
                &pid3,
                &tid3,
                UpdateProjectTaskReq {
                    status: Some("awaiting_human_decision".to_string()),
                    ..Default::default()
                },
            );
            let _ = v3.update_harness_thread_progress(
                &tid3,
                0,
                0,
                "awaiting_human_decision",
                Some("awaiting_human"),
            );
        })
        .await;
    }

    let card_payload = json!({
        "escalation_id": esc.id,
        "project_id": esc.project_id,
        "task_id": esc.task_id,
        "session_id": esc.session_id,
        "agent_id": esc.agent_id,
        "category": esc.category,
        "severity": esc.severity,
        "question_title": esc.question_title,
        "context_summary": esc.context_summary,
        "options": esc.options,
        "diff_preview_ref": esc.diff_preview_ref,
        "blocking": esc.blocking,
        "routed_to_user_id": esc.routed_to_user_id,
        "substitute_user_id": esc.substitute_user_id,
        "content_hash_blake3": esc.content_hash_blake3,
        "status": esc.status,
        "sla_due_at_ms": esc.sla_due_at_ms,
        "eu_ai_act_art50": true,
    });
    let _ = post_task_thread_message(
        state,
        &esc.project_id,
        &esc.task_id,
        if esc.agent_id.is_empty() {
            "AI Agent"
        } else {
            &esc.agent_id
        },
        "agent",
        "escalation_card",
        card_payload.to_string(),
        &esc.agent_id,
    )
    .await;

    record_audit_event(
        state,
        "harness.escalation_created",
        &esc.task_id,
        json!({
            "escalation_id": esc.id,
            "project_id": esc.project_id,
            "category": esc.category,
            "severity": esc.severity,
            "routed_to_user_id": esc.routed_to_user_id,
            "routing_reason": routing.reason,
            "content_hash_blake3": esc.content_hash_blake3,
            "eu_ai_act_art50": true,
        }),
    )
    .await;

    emit_harness_signal(state, "escalation_created", serde_json::to_value(&esc)?);
    schedule_superapp_cloud_sync(state);
    Ok(esc)
}

// =========================================================================
// REST API Handlers
// =========================================================================

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ListEscalationsQuery {
    pub owner: Option<String>,
    pub project_id: Option<String>,
    pub task_id: Option<String>,
    pub status: Option<String>,
    pub include_all: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct EnrichedEscalationDto {
    #[serde(flatten)]
    pub escalation: ProjectTaskEscalationDto,
    pub project_name: String,
    pub task_title: String,
    pub executor_agent_id: String,
}

pub(crate) async fn escalations_mine_handler(
    State(state): State<AppState>,
    Query(q): Query<ListEscalationsQuery>,
) -> Response {
    let vault = state.vault.clone();
    let owner_default = active_user_id(&state);
    let include_all = q.include_all.unwrap_or(false);
    let owner_filter = if include_all {
        None
    } else {
        q.owner
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .or(Some(owner_default))
    };
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<EnrichedEscalationDto>> {
        let now_ms = crate::now_unix_ms() as i64;
        let _ = vault.sweep_overdue_escalations(now_ms);
        let list = vault.list_escalations(
            if q.project_id.is_some() || q.task_id.is_some() {
                q.owner.as_deref()
            } else {
                owner_filter.as_deref()
            },
            q.project_id.as_deref(),
            q.task_id.as_deref(),
            q.status.as_deref(),
        )?;
        let mut out = Vec::with_capacity(list.len());
        for esc in list {
            let p_name = vault
                .get_project(&esc.project_id)
                .ok()
                .flatten()
                .map(|p| p.name)
                .unwrap_or_default();
            let task = vault.get_project_task(&esc.task_id).ok().flatten();
            let t_title = task.as_ref().map(|t| t.title.clone()).unwrap_or_default();
            let exec_agent = task
                .as_ref()
                .map(|t| t.executor_agent_id.clone())
                .unwrap_or_else(|| esc.agent_id.clone());
            out.push(EnrichedEscalationDto {
                escalation: esc,
                project_name: p_name,
                task_title: t_title,
                executor_agent_id: exec_agent,
            });
        }
        Ok(out)
    })
    .await;

    match res {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CreateEscalationHttpReq {
    pub project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub agent_id: String,
    pub category: String,
    #[serde(default)]
    pub severity: String,
    pub question_title: String,
    #[serde(default)]
    pub context_summary: String,
    #[serde(default)]
    pub options: Vec<EscalationOptionDto>,
    #[serde(default)]
    pub requested_schema: Option<String>,
    #[serde(default)]
    pub diff_preview_ref: Option<String>,
    #[serde(default = "default_true")]
    pub blocking: bool,
    #[serde(default)]
    pub dispatched_by_user_id: String,
}

fn default_true() -> bool {
    true
}

pub(crate) async fn escalations_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateEscalationHttpReq>,
) -> Response {
    let create_req = CreateEscalationReq {
        project_id: req.project_id,
        task_id: req.task_id,
        session_id: req.session_id,
        agent_id: req.agent_id,
        category: req.category,
        severity: if req.severity.trim().is_empty() {
            "normal".to_string()
        } else {
            req.severity
        },
        question_title: req.question_title,
        context_summary: req.context_summary,
        options: req.options,
        requested_schema: req.requested_schema,
        diff_preview_ref: req.diff_preview_ref,
        blocking: req.blocking,
        dispatched_by_user_id: req.dispatched_by_user_id,
        ..Default::default()
    };
    match create_and_broadcast_escalation(&state, create_req).await {
        Ok(esc) => Json(esc).into_response(),
        Err(e) => {
            let msg = format!("{e:#}");
            if msg.contains("hard_stop") {
                api_err(StatusCode::FORBIDDEN, msg)
            } else {
                api_err(StatusCode::BAD_REQUEST, msg)
            }
        }
    }
}

pub(crate) async fn escalations_resolve_handler(
    State(state): State<AppState>,
    AxumPath(escalation_id): AxumPath<String>,
    Json(mut req): Json<ResolveEscalationReq>,
) -> Response {
    if req.resolved_by_user_id.trim().is_empty() {
        req.resolved_by_user_id = active_user_id(&state);
    }
    let vault = state.vault.clone();
    let eid = escalation_id.clone();
    let res = tokio::task::spawn_blocking(move || vault.resolve_escalation_cas(&eid, req)).await;

    let resolved = match res {
        Ok(Ok(item)) => item,
        Ok(Err(e)) => {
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
            return api_err(code, msg);
        }
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    // Resume task and thread cleanly
    let v2 = state.vault.clone();
    let pid = resolved.project_id.clone();
    let tid = resolved.task_id.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = v2.update_project_task(
            &pid,
            &tid,
            UpdateProjectTaskReq {
                status: Some("in_progress".to_string()),
                ..Default::default()
            },
        );
        let _ = v2.update_harness_thread_progress(&tid, 0, 0, "resumed", Some("resumed"));
    })
    .await;

    let confirm_body = format!(
        "Decision resolved by {} via {} (escalation {})",
        resolved.resolved_by_user_id.as_deref().unwrap_or("operator"),
        resolved.resolved_channel.as_deref().unwrap_or("projectpass"),
        resolved.id
    );
    let _ = post_task_thread_message(
        &state,
        &resolved.project_id,
        &resolved.task_id,
        resolved.resolved_by_user_id.as_deref().unwrap_or("operator"),
        "system",
        "system",
        confirm_body,
        "",
    )
    .await;

    record_audit_event(
        &state,
        "harness.escalation_resolved",
        &resolved.task_id,
        json!({
            "escalation_id": resolved.id,
            "project_id": resolved.project_id,
            "category": resolved.category,
            "resolved_by_user_id": resolved.resolved_by_user_id,
            "resolved_channel": resolved.resolved_channel,
            "content_hash_blake3": resolved.content_hash_blake3,
        }),
    )
    .await;

    emit_harness_signal(&state, "escalation_resolved", serde_json::to_value(&resolved).unwrap_or_default());
    schedule_superapp_cloud_sync(&state);
    Json(resolved).into_response()
}

#[derive(Debug, Serialize)]
pub(crate) struct TaskHarnessStatusDto {
    pub thread: Option<AgentHarnessThreadDto>,
    pub escalations: Vec<ProjectTaskEscalationDto>,
    pub verifications: Vec<ProjectTaskVerificationDto>,
}

pub(crate) async fn task_harness_status_handler(
    State(state): State<AppState>,
    AxumPath((project_id, task_id)): AxumPath<(String, String)>,
) -> Response {
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<TaskHarnessStatusDto> {
        let thread = vault.get_latest_harness_thread(&task_id)?;
        let escalations = vault.list_escalations(None, Some(&project_id), Some(&task_id), None)?;
        let verifications = vault.list_task_verifications(&task_id)?;
        Ok(TaskHarnessStatusDto {
            thread,
            escalations,
            verifications,
        })
    })
    .await;

    match res {
        Ok(Ok(dto)) => Json(dto).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct IssueScopedTokenReq {
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub ttl_ms: i64,
}

pub(crate) async fn task_issue_scoped_token_handler(
    State(state): State<AppState>,
    AxumPath((project_id, task_id)): AxumPath<(String, String)>,
    Json(req): Json<IssueScopedTokenReq>,
) -> Response {
    let agent_id = if req.agent_id.trim().is_empty() {
        "mcp-agent".to_string()
    } else {
        req.agent_id.trim().to_string()
    };
    let session_id = if req.session_id.trim().is_empty() {
        format!("sess_{}", crate::generate_session_token())
    } else {
        req.session_id.trim().to_string()
    };
    let ttl_ms = if req.ttl_ms <= 0 {
        2 * 3_600_000
    } else {
        req.ttl_ms.min(24 * 3_600_000)
    };
    let vault = state.vault.clone();
    let pid = project_id.clone();
    let tid = task_id.clone();
    let aid = agent_id.clone();
    let sid = session_id.clone();
    let res = tokio::task::spawn_blocking(move || {
        vault.issue_scoped_mcp_token(&pid, &tid, &aid, &sid, ttl_ms)
    })
    .await;

    match res {
        Ok(Ok((token, rec))) => {
            record_audit_event(
                &state,
                "harness.scoped_token_issued",
                &task_id,
                json!({
                    "project_id": project_id,
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "scope": rec.scope,
                    "expires_at_ms": rec.expires_at_ms,
                }),
            )
            .await;
            Json(json!({
                "token": token,
                "scope": rec.scope,
                "session_id": rec.session_id,
                "expires_at_ms": rec.expires_at_ms,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, e),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
