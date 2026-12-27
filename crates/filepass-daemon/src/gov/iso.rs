//! `ISOPass` handlers (`v2.56.0`, MVP 3):
//! - ISO/IEC 42001, 27001, 23894 & NIST AI RMF live Statement of Applicability (SoA)
//! - Internal audits, findings & CAPA linkage
//! - Time-boxed, strictly `read_only = true` external Auditor Room link/snapshot generator

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::gov::{gov_problem, is_sqlcipher_opted_out};
use crate::{AppState, record_audit_event};

#[derive(Debug, Deserialize, Default)]
pub struct SoaQuery {
    pub standard: Option<String>,
}

pub async fn gov_iso_soa_list_handler(
    State(state): State<AppState>,
    Query(q): Query<SoaQuery>,
) -> Response {
    let opted_out = is_sqlcipher_opted_out(&state);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        if let Ok(controls) = vault.list_gov_controls(None, opted_out) {
            let _ = vault.seed_iso_soa_from_catalog_if_empty(&controls);
        }
        vault.list_iso_soa_entries(q.standard.as_deref())
    })
    .await
    {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "SoA list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct UpsertSoaReq {
    pub standard: String,
    pub clause_ref: String,
    #[serde(default)]
    pub control_code: String,
    pub title: String,
    #[serde(default = "default_true")]
    pub applicable: bool,
    #[serde(default)]
    pub justification: String,
    #[serde(default = "default_planned")]
    pub implementation_status: String,
    #[serde(default)]
    pub evidence_id: Option<String>,
}

fn default_true() -> bool { true }
fn default_planned() -> String { "PLANNED".to_string() }

pub async fn gov_iso_soa_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertSoaReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.upsert_iso_soa_entry(
            &req.standard,
            &req.clause_ref,
            &req.control_code,
            &req.title,
            req.applicable,
            &req.justification,
            &req.implementation_status,
            req.evidence_id.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_iso_soa_updated", &item.soa_id, json!({ "standard": item.standard, "clause": item.clause_ref })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_iso_soa_invalid", "SoA rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_iso_audits_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_iso_audits()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Audits list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateAuditReq {
    #[serde(default = "default_42001")]
    pub standard: String,
    #[serde(default = "default_internal")]
    pub audit_type: String,
    pub scope_summary: String,
    #[serde(default)]
    pub auditor_name: String,
    #[serde(default = "default_none")]
    pub finding_severity: String,
    #[serde(default)]
    pub finding_summary: String,
    #[serde(default)]
    pub capa_id: Option<String>,
    #[serde(default = "default_audit_planned")]
    pub status: String,
    #[serde(default)]
    pub management_review_signpass_ref: String,
}

fn default_42001() -> String { "ISO42001".to_string() }
fn default_internal() -> String { "internal".to_string() }
fn default_none() -> String { "NONE".to_string() }
fn default_audit_planned() -> String { "PLANNED".to_string() }

pub async fn gov_iso_audits_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateAuditReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_iso_audit(
            &req.standard,
            &req.audit_type,
            &req.scope_summary,
            &req.auditor_name,
            &req.finding_severity,
            &req.finding_summary,
            req.capa_id.as_deref(),
            &req.status,
            &req.management_review_signpass_ref,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_iso_audit_created", &item.audit_id, json!({ "standard": item.standard, "severity": item.finding_severity })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_iso_audit_invalid", "Audit rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_iso_auditor_room_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_iso_auditor_rooms()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Auditor rooms list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateAuditorRoomReq {
    pub title: String,
    #[serde(default = "default_stds")]
    pub standards: Vec<String>,
    #[serde(default)]
    pub scope_summary: String,
    #[serde(default = "default_days")]
    pub expires_days: i64,
    #[serde(default = "default_user")]
    pub created_by: String,
}

fn default_stds() -> Vec<String> { vec!["ISO42001".to_string(), "ISO27001".to_string()] }
fn default_days() -> i64 { 14 }
fn default_user() -> String { "user".to_string() }

pub async fn gov_iso_auditor_room_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateAuditorRoomReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_iso_auditor_room(
            &req.title,
            &req.standards,
            &req.scope_summary,
            req.expires_days,
            &req.created_by,
        )
    })
    .await
    {
        Ok(Ok((room, share_token))) => {
            record_audit_event(&state, "gov_iso_auditor_room_created", &room.room_id, json!({ "read_only": true, "expires_at": room.expires_at })).await;
            (
                StatusCode::CREATED,
                Json(json!({
                    "ok": true,
                    "item": room,
                    "share_token_once": share_token,
                    "portal_url_preview": format!("https://app.skillpass.space/gov/auditor/{}", room.room_id),
                    "read_only": true,
                })),
            )
                .into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_auditor_room_invalid", "Auditor room rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
