//! `gov_tags` catalog & resource tag assignment handlers with upward propagation and downgrade guard.

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

pub async fn gov_tags_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_tags()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to list gov_tags", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct AssignTagReq {
    pub resource_type: String,
    pub resource_id: String,
    pub tag_id: String,
    #[serde(default = "default_actor")]
    pub applied_by: String,
    pub inherited_from_id: Option<String>,
    pub downgrade_evidence_id: Option<String>,
    pub signpass_ref: Option<String>,
}

fn default_actor() -> String { "user".to_string() }

pub async fn gov_tags_assign_handler(
    State(state): State<AppState>,
    Json(req): Json<AssignTagReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.assign_gov_tag(
            &req.resource_type,
            &req.resource_id,
            &req.tag_id,
            &req.applied_by,
            req.inherited_from_id.as_deref(),
            req.downgrade_evidence_id.as_deref(),
            req.signpass_ref.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_tag_assigned",
                &item.assignment_id,
                json!({ "resource_type": item.resource_type, "resource_id": item.resource_id, "tag_id": item.tag_id }),
            )
            .await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => {
            let msg = format!("{e:#}");
            if msg.contains("GOV_DOWNGRADE_FORBIDDEN") {
                gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_downgrade_forbidden", "Classification downgrade forbidden", msg)
            } else {
                gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_tag_invalid", "Tag assignment failed", msg)
            }
        }
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct ResourceTagsQuery {
    pub resource_type: String,
    pub resource_id: String,
}

pub async fn gov_resource_tags_list_handler(
    State(state): State<AppState>,
    Query(q): Query<ResourceTagsQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_resource_tags(&q.resource_type, &q.resource_id)).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to list resource tags", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
