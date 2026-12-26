//! Immutable 7-pillar `Corporate Agent Passport` handlers + canonical SHA-256 + pure-Rust SignPass PDF export.

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use filepass_sign::pades::build_minimal_pdf;
use filepass_vault::gov::compute_passport_hash;

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

#[derive(Debug, Deserialize, Default)]
pub struct PassportQuery {
    pub system_id: Option<String>,
}

pub async fn gov_passports_list_handler(
    State(state): State<AppState>,
    Query(q): Query<PassportQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_passports(q.system_id.as_deref())).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Passports list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreatePassportReq {
    pub system_id: String,
    #[serde(default = "default_ver")]
    pub passport_version: String,
    #[serde(default = "default_obj")]
    pub p1_human: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p2_prompt_goal: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p3_context_data_memory: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p4_skills: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p5_tools_mcp: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p6_orchestration: serde_json::Value,
    #[serde(default = "default_obj")]
    pub p7_governance: serde_json::Value,
}

fn default_ver() -> String { "1.0.0".to_string() }
fn default_obj() -> serde_json::Value { json!({}) }

pub async fn gov_passports_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreatePassportReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_gov_passport_draft(
            &req.system_id,
            &req.passport_version,
            &req.p1_human,
            &req.p2_prompt_goal,
            &req.p3_context_data_memory,
            &req.p4_skills,
            &req.p5_tools_mcp,
            &req.p6_orchestration,
            &req.p7_governance,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_passport_draft_created", &item.passport_id, json!({ "system_id": item.system_id, "version": item.passport_version })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_passport_invalid", "Passport draft failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_passport_snapshot_get_handler(
    State(state): State<AppState>,
    AxumPath(passport_id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        let p = vault.get_gov_passport(&passport_id)?;
        Ok::<_, anyhow::Error>(p.map(|item| {
            let computed = compute_passport_hash(&item).unwrap_or_default();
            let integrity = if item.passport_hash.is_empty() {
                "DRAFT"
            } else if item.passport_hash == computed {
                "VERIFIED"
            } else {
                "TAMPERED"
            };
            (item, computed, integrity.to_string())
        }))
    })
    .await
    {
        Ok(Ok(Some((item, computed_hash, integrity_status)))) => Json(json!({
            "passport": item,
            "computed_sha256": computed_hash,
            "integrity_status": integrity_status,
        }))
        .into_response(),
        Ok(Ok(None)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "Passport not found", "Unknown passport_id"),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Snapshot read failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PublishPassportReq {
    #[serde(default = "default_sign_ref")]
    pub signpass_signature_ref: String,
    #[serde(default = "default_valid_days")]
    pub valid_days: i64,
}

fn default_sign_ref() -> String { "signpass-local-pending".to_string() }
fn default_valid_days() -> i64 { 180 }

pub async fn gov_passport_snapshot_publish_handler(
    State(state): State<AppState>,
    AxumPath(passport_id): AxumPath<String>,
    Json(req): Json<PublishPassportReq>,
) -> Response {
    let vault = state.vault.clone();
    let pid = passport_id.clone();
    let chain_res = tokio::task::spawn_blocking(move || {
        let entry = vault.append_audit_chain_entry(
            "govpass",
            "gov_passport_published",
            &pid,
            json!({ "signpass_signature_ref": req.signpass_signature_ref }),
        )?;
        vault.publish_gov_passport_snapshot(
            &pid,
            &req.signpass_signature_ref,
            &entry.entry_hash,
            req.valid_days,
        )
    })
    .await;

    match chain_res {
        Ok(Ok(item)) => {
            record_audit_event(
                &state,
                "gov_passport_published",
                &item.passport_id,
                json!({ "sha256": item.passport_hash, "blake3": item.audit_chain_hash }),
            )
            .await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => {
            let msg = format!("{e:#}");
            if msg.contains("GOV_HARD_STOP_A5") {
                gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_hard_stop_a5", "A5 HARD STOP veto", msg)
            } else if msg.contains("GOV_HARD_STOP_PROHIBITED") {
                gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_hard_stop_prohibited", "EU AI Act Art. 5 prohibited", msg)
            } else {
                gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_passport_immutable", "Passport publish rejected", msg)
            }
        }
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_passport_verify_handler(
    State(state): State<AppState>,
    AxumPath(passport_id): AxumPath<String>,
) -> Response {
    gov_passport_snapshot_get_handler(State(state), AxumPath(passport_id)).await
}

pub async fn gov_passport_pdf_handler(
    State(state): State<AppState>,
    AxumPath(passport_id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_gov_passport(&passport_id)).await {
        Ok(Ok(Some(p))) => {
            let title = format!("Corporate Agent Passport {} (v{})", p.passport_id, p.passport_version);
            let lines = vec![
                format!("System ID: {}", p.system_id),
                format!("Status: {}", p.certification_status),
                format!("SHA-256 Hash: {}", p.passport_hash),
                format!("BLAKE3 Audit Chain: {}", p.audit_chain_hash),
                format!("SignPass Ref: {}", p.signpass_signature_ref),
                "Canon: AGENT-GOV 360 v4.1 (2026-12-26)".to_string(),
                format!("Pillar 1 (Human/RACI): {}", p.p1_human),
                format!("Pillar 2 (Prompt & Goal): {}", p.p2_prompt_goal),
                format!("Pillar 3 (Data & Memory): {}", p.p3_context_data_memory),
                format!("Pillar 4 (Skills): {}", p.p4_skills),
                format!("Pillar 5 (Tools & MCP): {}", p.p5_tools_mcp),
                format!("Pillar 6 (Orchestration): {}", p.p6_orchestration),
                format!("Pillar 7 (Governance & Evals): {}", p.p7_governance),
                "Disclaimer: Not legal advice (Uttv.) or notified body certification.".to_string(),
            ];
            let pdf_bytes = build_minimal_pdf(&title, &lines);
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "application/pdf"),
                    (header::CONTENT_DISPOSITION, "attachment; filename=\"corporate-agent-passport.pdf\""),
                ],
                pdf_bytes,
            )
                .into_response()
        }
        Ok(Ok(None)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "Passport not found", "Unknown passport_id"),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "PDF generation failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
