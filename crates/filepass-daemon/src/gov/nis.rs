//! `NISPass` handlers (`v2.56.0`, MVP 2–3):
//! - Parallel incident clocks (`NIS2` 24h+phone/72h/1m, `CRA Art. 14` 24h/72h/14d, `GDPR 72h`, `AI Act Art. 73`, `DORA`)
//! - 1-click *Téves feltöltés Elsősegély* 6-step containment wizard (`auto_submitted = false` always!)
//! - NIS2 / 2024. évi LXIX. tv., CRA, DORA scope assessment
//! - CycloneDX 1.5 SBOM & MCP server hash pin (`OWASP ASI04`)

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

fn default_sev2() -> String { "SEV2".to_string() }
fn default_type() -> String { "security_ai_incident".to_string() }
fn default_true() -> bool { true }

#[derive(Debug, Deserialize)]
pub struct CreateIncidentReq {
    #[serde(default)]
    pub system_id: String,
    #[serde(default = "default_sev2")]
    pub severity: String,
    pub summary: String,
    #[serde(default = "default_type")]
    pub incident_type: String,
    #[serde(default)]
    pub nis2_immediate_phone_required: bool,
    #[serde(default = "default_true")]
    pub nis2_in_scope: bool,
    #[serde(default = "default_true")]
    pub cra_in_scope: bool,
    #[serde(default)]
    pub dora_in_scope: bool,
    #[serde(default = "default_true")]
    pub gdpr_affected: bool,
    #[serde(default = "default_true")]
    pub ai_act_high_risk: bool,
}

pub async fn gov_incidents_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_incidents()).await {
        Ok(Ok(items)) => Json(json!({ "items": items, "auto_submit_supported": false })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Incidents list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_incidents_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateIncidentReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_gov_incident(
            &req.system_id,
            &req.severity,
            &req.summary,
            &req.incident_type,
            req.nis2_immediate_phone_required,
            req.nis2_in_scope,
            req.cra_in_scope,
            req.dora_in_scope,
            req.gdpr_affected,
            req.ai_act_high_risk,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_incident_created",
                &item.incident_id,
                json!({ "severity": item.severity, "type": item.incident_type, "auto_submitted": false }),
            )
            .await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_incident_invalid", "Incident rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PatchIncidentReq {
    pub status: Option<String>,
    pub first_aid_checklist: Option<serde_json::Value>,
}

pub async fn gov_incidents_patch_handler(
    State(state): State<AppState>,
    AxumPath(incident_id): AxumPath<String>,
    Json(req): Json<PatchIncidentReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.update_gov_incident(&incident_id, req.status.as_deref(), req.first_aid_checklist.as_ref())
    })
    .await
    {
        Ok(Ok(item)) => Json(json!({ "ok": true, "item": item })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_incident_invalid", "Incident update failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct SaveNisScopeReq {
    pub sector_code: String,
    #[serde(default = "default_sme")]
    pub size_category: String,
    #[serde(default = "default_review")]
    pub nis2_status: String,
    #[serde(default = "default_alap")]
    pub security_class: String,
    #[serde(default)]
    pub cra_in_scope: bool,
    #[serde(default)]
    pub dora_in_scope: bool,
    #[serde(default = "default_obj")]
    pub nki_contact: serde_json::Value,
    #[serde(default)]
    pub sbom_evidence_id: Option<String>,
}

fn default_sme() -> String { "sme".to_string() }
fn default_review() -> String { "REVIEW".to_string() }
fn default_alap() -> String { "alap".to_string() }
fn default_obj() -> serde_json::Value { json!({}) }

pub async fn gov_nis_scope_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_nis_scope_assessments()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "NIS scope list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_nis_scope_save_handler(
    State(state): State<AppState>,
    Json(req): Json<SaveNisScopeReq>,
) -> Response {
    let mapped_class = match req.security_class.trim().to_ascii_lowercase().as_str() {
        "basic" | "alap" => "alap",
        "significant" | "jelentős" => "jelentős",
        "high" | "magas" => "magas",
        other => other,
    }
    .to_string();
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.save_nis_scope_assessment(
            &req.sector_code,
            &req.size_category,
            &req.nis2_status,
            &mapped_class,
            req.cra_in_scope,
            req.dora_in_scope,
            &req.nki_contact,
            req.sbom_evidence_id.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_nis_scope_saved", &item.scope_id, json!({ "sector": item.sector_code, "class": item.security_class })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_nis_scope_invalid", "NIS scope invalid", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct AddSbomReq {
    pub component_name: String,
    #[serde(default = "default_ver")]
    pub version: String,
    #[serde(default = "default_cdx")]
    pub format: String,
    #[serde(default)]
    pub cyclonedx_sha256: String,
    #[serde(default)]
    pub mcp_server_hash: String,
    #[serde(default)]
    pub vuln_critical: i64,
    #[serde(default)]
    pub vuln_high: i64,
}

fn default_ver() -> String { "1.0.0".to_string() }
fn default_cdx() -> String { "CycloneDX-1.5".to_string() }

pub async fn gov_nis_sbom_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_nis_sbom_records()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "SBOM list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_nis_sbom_create_handler(
    State(state): State<AppState>,
    Json(req): Json<AddSbomReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_nis_sbom_record(
            &req.component_name,
            &req.version,
            &req.format,
            &req.cyclonedx_sha256,
            &req.mcp_server_hash,
            req.vuln_critical,
            req.vuln_high,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_nis_sbom_added", &item.sbom_id, json!({ "component": item.component_name, "mcp_hash": item.mcp_server_hash })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_sbom_invalid", "SBOM rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
