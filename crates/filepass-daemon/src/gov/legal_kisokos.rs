//! `LegalPass` *AI-jogi kisokos* Core handlers (`v2.49.0`):
//! - 8-block immutable Decision Logs (+ clone to revise, + fictional example generator)
//! - BrainPass RAG Source Rights (strict anti-oracle: 0 title/snippet leak for blocked/HR sources!)
//! - Provider Account Hygiene (`credential_ref` only; rejects raw secrets via `ecc_shield`)

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::ecc_shield::detect_secret_matches;
use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

pub async fn gov_decision_logs_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_decision_logs()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Decision logs list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateDecisionLogReq {
    pub title: String,
    #[serde(default = "default_yellow")]
    pub gate_tag: String,
    #[serde(default = "default_obj")]
    pub legal_band: serde_json::Value,
    #[serde(default)]
    pub b1_purpose: String,
    #[serde(default)]
    pub b2_data_fields: String,
    #[serde(default)]
    pub b3_legal_basis_ip: String,
    #[serde(default)]
    pub b4_tool_region_deletion: String,
    #[serde(default)]
    pub b5_harm_reversibility: String,
    #[serde(default)]
    pub b6_human_control: String,
    #[serde(default)]
    pub b7_decision_evidence: String,
    #[serde(default)]
    pub b8_owner_review: String,
    #[serde(default)]
    pub locked_after_gate: bool,
    #[serde(default = "default_user")]
    pub created_by: String,
}

fn default_yellow() -> String { "gate:yellow_consult".to_string() }
fn default_obj() -> serde_json::Value { json!({}) }
fn default_user() -> String { "user".to_string() }

pub async fn gov_decision_logs_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDecisionLogReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_decision_log(
            &req.title,
            &req.gate_tag,
            &req.legal_band,
            &req.b1_purpose,
            &req.b2_data_fields,
            &req.b3_legal_basis_ip,
            &req.b4_tool_region_deletion,
            &req.b5_harm_reversibility,
            &req.b6_human_control,
            &req.b7_decision_evidence,
            &req.b8_owner_review,
            req.locked_after_gate,
            &req.created_by,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_decision_log_created", &item.log_id, json!({ "gate_tag": item.gate_tag, "locked": item.locked_after_gate })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_decision_log_invalid", "Decision log rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CloneDecisionLogReq {
    #[serde(default = "default_user")]
    pub created_by: String,
}

pub async fn gov_decision_logs_clone_handler(
    State(state): State<AppState>,
    AxumPath(log_id): AxumPath<String>,
    body: Option<Json<CloneDecisionLogReq>>,
) -> Response {
    let actor = body.map(|Json(b)| b.created_by).unwrap_or_else(default_user);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.clone_decision_log(&log_id, &actor)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "Clone failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct FictionalizeReq {
    pub prompt: String,
}

/// Deterministic offline scrubber generating a fictitious redacted template (zero cloud calls).
pub async fn gov_decision_logs_fictionalize_handler(Json(req): Json<FictionalizeReq>) -> Response {
    let has_email = req.prompt.contains('@');
    let mut text = req.prompt;
    let replacements = [
        ("@", " [AT] "),
        ("+36", "+36-XX-XXX-XXXX"),
        ("06", "06-XX-XXX-XXXX"),
    ];
    for (needle, rep) in replacements {
        if text.contains(needle) && needle != "@" {
            text = text.replace(needle, rep);
        }
    }
    let secrets = detect_secret_matches(&text);
    let example = json!({
        "fictional_prompt": if secrets.is_empty() {
            format!("Fiktív példa (ellenőrizd személyes adatra!): Ügyfél A [cégnév nélkül], email: pelda@example.invalid — feladat: {}", text.chars().take(240).collect::<String>())
        } else {
            "FIGYELEM: API kulcs/titok észlelve — távolítsd el mielőtt AI-ba másolod!".to_string()
        },
        "warnings": {
            "secret_detected": !secrets.is_empty(),
            "possible_email_detected": has_email,
        },
        "next_step": "Használd a Zöld lámpa + 4 gyors kérdés ellenőrzést, majd rögzítsd a 8-blokkos Döntési Naplóban."
    });
    Json(example).into_response()
}

pub async fn gov_rag_rights_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    // Anti-oracle: never leak titles/counts/snippets of blocked or hr_excluded sources!
    match tokio::task::spawn_blocking(move || vault.list_rag_source_rights_safe(false)).await {
        Ok(Ok((items, _))) => Json(json!({ "items": items, "anti_oracle_active": true })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "RAG rights list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateRagRightReq {
    pub title: String,
    pub source_ref: String,
    #[serde(default = "default_v1")]
    pub version: String,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default = "default_szjt")]
    pub license_or_exception: String,
    #[serde(default = "default_own_cleared")]
    pub ip_tag: String,
    #[serde(default = "default_checked")]
    pub machine_opt_out_status: String,
    #[serde(default = "default_ops")]
    pub allowed_ops: String,
    #[serde(default)]
    pub role_acl: Vec<String>,
    #[serde(default = "default_cap")]
    pub verbatim_output_cap: i64,
    #[serde(default)]
    pub hr_excluded: bool,
}

fn default_v1() -> String { "1.0".to_string() }
fn default_szjt() -> String { "Szjt. 35/A.".to_string() }
fn default_own_cleared() -> String { "ip:own_cleared".to_string() }
fn default_checked() -> String { "CHECKED".to_string() }
fn default_ops() -> String { "read,rag_summary".to_string() }
fn default_cap() -> i64 { 300 }

pub async fn gov_rag_rights_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRagRightReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.upsert_rag_source_right(
            &req.title,
            &req.source_ref,
            &req.version,
            &req.owner_id,
            &req.license_or_exception,
            &req.ip_tag,
            &req.machine_opt_out_status,
            &req.allowed_ops,
            &req.role_acl,
            req.verbatim_output_cap,
            req.hr_excluded,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_rag_right_registered", &item.source_id, json!({ "ip_tag": item.ip_tag, "hr_excluded": item.hr_excluded })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_rag_rights_blocked", "RAG source right rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct RagCheckReq {
    pub source_ref_or_id: String,
}

pub async fn gov_rag_rights_check_handler(
    State(state): State<AppState>,
    Json(req): Json<RagCheckReq>,
) -> Response {
    let vault = state.vault.clone();
    let blocked = tokio::task::spawn_blocking(move || vault.is_rag_source_blocked(&req.source_ref_or_id))
        .await
        .unwrap_or(true);
    if blocked {
        return gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_rag_rights_blocked",
            "RAG ingestion blocked",
            "Forrás nem indexelhető vagy jogosultság alatt tiltott.",
        );
    }
    Json(json!({ "allowed": true })).into_response()
}

pub async fn gov_provider_accounts_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_provider_accounts()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Provider accounts list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateProviderAccountReq {
    pub provider: String,
    #[serde(default)]
    pub account_label: String,
    #[serde(default = "default_business")]
    pub account_tier: String,
    #[serde(default)]
    pub credential_ref: String,
    #[serde(default)]
    pub training_opt_out_verified: bool,
    #[serde(default = "default_ret")]
    pub retention_days: i64,
    #[serde(default = "default_ws")]
    pub access_scope: String,
    #[serde(default = "default_eu")]
    pub transfer_countries: String,
    #[serde(default)]
    pub contract_snapshot_evidence_id: String,
}

fn default_business() -> String { "business".to_string() }
fn default_ret() -> i64 { 30 }
fn default_ws() -> String { "workspace".to_string() }
fn default_eu() -> String { "EU".to_string() }

pub async fn gov_provider_accounts_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateProviderAccountReq>,
) -> Response {
    if !detect_secret_matches(&req.credential_ref).is_empty() {
        return gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_secret_in_credential_ref",
            "Raw secret refused",
            "Csak Vault referencia adható meg a credential_ref mezőben, nyers API kulcs SOHA!",
        );
    }
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_provider_account(
            &req.provider,
            &req.account_label,
            &req.account_tier,
            &req.credential_ref,
            req.training_opt_out_verified,
            req.retention_days,
            &req.access_scope,
            &req.transfer_countries,
            &req.contract_snapshot_evidence_id,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_provider_account_added", &item.account_id, json!({ "provider": item.provider, "tier": item.account_tier })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_provider_account_invalid", "Provider account rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
