//! `AI Red Bin` quarantine, RCA & CAPA handlers (`v2.56.0`, MVP 2).
//! Hard-enforces `allow_training_use = false` on every record.

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

pub async fn gov_red_bin_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_red_bin()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Red Bin list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateRedBinReq {
    #[serde(default)]
    pub system_id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub event_id: String,
    #[serde(default = "default_safety_anomaly")]
    pub category: String,
    pub quarantined_reason: String,
}

fn default_safety_anomaly() -> String {
    "safety_anomaly".to_string()
}

pub async fn gov_red_bin_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRedBinReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.quarantine_red_bin(
            &req.system_id,
            &req.session_id,
            &req.event_id,
            &req.category,
            &req.quarantined_reason,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_red_bin_quarantined",
                &item.red_bin_id,
                json!({ "session_id": item.session_id, "allow_training_use": false }),
            )
            .await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_red_bin_error", "Red Bin quarantine failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PatchRedBinReq {
    pub status: Option<String>,
    pub rca_summary: Option<String>,
    pub capa_ref: Option<String>,
}

pub async fn gov_red_bin_patch_handler(
    State(state): State<AppState>,
    AxumPath(red_bin_id): AxumPath<String>,
    Json(req): Json<PatchRedBinReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.update_gov_red_bin_record(
            &red_bin_id,
            req.status.as_deref(),
            req.rca_summary.as_deref(),
            req.capa_ref.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_red_bin_updated",
                &item.red_bin_id,
                json!({ "status": item.status, "allow_training_use": false }),
            )
            .await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_red_bin_error", "Red Bin update failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
