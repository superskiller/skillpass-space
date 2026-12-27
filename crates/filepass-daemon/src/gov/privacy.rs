//! `PrivacyPass` handlers (`v2.56.0`, MVP 3):
//! - GDPR Art. 30 ROPA
//! - DPIA (Art. 35 + NAIH 13/16/17), LIA & TIA
//! - DSAR (Art. 15–22) 1+2 month clock + 7-surface cascade verification
//! - Local EDPB 28/2024 quasi-identifier & k-anonymity re-identification risk tester

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

pub async fn gov_privacy_ropa_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_privacy_ropa_entries()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "ROPA list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateRopaReq {
    pub activity_name: String,
    pub purpose: String,
    pub legal_basis: String,
    #[serde(default)]
    pub data_subjects: String,
    #[serde(default)]
    pub data_categories: String,
    #[serde(default)]
    pub recipients: String,
    #[serde(default = "default_eu_ams1")]
    pub third_country_transfers: String,
    #[serde(default)]
    pub retention_period: String,
    #[serde(default = "default_sec")]
    pub security_measures: String,
    #[serde(default)]
    pub system_id: String,
}

fn default_eu_ams1() -> String { "EU (AMS-1)".to_string() }
fn default_sec() -> String { "SQLCipher AES-256 / ChaCha20-Poly1305".to_string() }

pub async fn gov_privacy_ropa_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRopaReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_privacy_ropa_entry(
            &req.activity_name,
            &req.purpose,
            &req.legal_basis,
            &req.data_subjects,
            &req.data_categories,
            &req.recipients,
            &req.third_country_transfers,
            &req.retention_period,
            &req.security_measures,
            &req.system_id,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_privacy_ropa_created", &item.ropa_id, json!({ "legal_basis": item.legal_basis })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_ropa_invalid", "ROPA entry rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_privacy_dpia_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_privacy_dpias()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "DPIA list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateDpiaReq {
    #[serde(default = "default_dpia")]
    pub assessment_type: String,
    pub title: String,
    #[serde(default)]
    pub system_id: String,
    #[serde(default)]
    pub naih_list_item: String,
    #[serde(default = "default_med")]
    pub risk_level: String,
    #[serde(default)]
    pub reidentification_risk_score: Option<f64>,
    #[serde(default)]
    pub mitigations: Vec<String>,
    #[serde(default)]
    pub dpo_consulted: bool,
    #[serde(default = "default_draft")]
    pub status: String,
}

fn default_dpia() -> String { "DPIA".to_string() }
fn default_med() -> String { "MEDIUM".to_string() }
fn default_draft() -> String { "DRAFT".to_string() }

pub async fn gov_privacy_dpia_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDpiaReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_privacy_dpia(
            &req.assessment_type,
            &req.title,
            &req.system_id,
            &req.naih_list_item,
            &req.risk_level,
            req.reidentification_risk_score,
            &req.mitigations,
            req.dpo_consulted,
            &req.status,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_privacy_dpia_created", &item.dpia_id, json!({ "type": item.assessment_type, "risk": item.risk_level })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_dpia_invalid", "DPIA rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_privacy_dsar_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_privacy_dsars()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "DSAR list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateDsarReq {
    #[serde(default = "default_erasure")]
    pub request_type: String,
    pub requester_ref: String,
    #[serde(default)]
    pub notes: String,
}

fn default_erasure() -> String { "erasure_art17".to_string() }

pub async fn gov_privacy_dsar_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDsarReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_privacy_dsar(&req.request_type, &req.requester_ref, &req.notes)
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_privacy_dsar_created", &item.dsar_id, json!({ "type": item.request_type })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_dsar_invalid", "DSAR rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_privacy_dsar_verify_cascade_handler(
    State(state): State<AppState>,
    AxumPath(dsar_id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.check_dsar_cascade_propagation(&dsar_id)).await {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_privacy_dsar_cascade_verified", &item.dsar_id, json!({ "status": item.status })).await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "DSAR cascade verification failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct ReidTestReq {
    pub quasi_identifiers: Vec<String>,
    pub rows: Vec<serde_json::Map<String, serde_json::Value>>,
    #[serde(default = "default_k")]
    pub target_k: usize,
}

fn default_k() -> usize { 5 }

/// Pure-Rust local EDPB 28/2024 quasi-identifier & k-anonymity re-identification risk test.
pub async fn gov_privacy_reid_test_handler(Json(req): Json<ReidTestReq>) -> Response {
    if req.quasi_identifiers.is_empty() || req.rows.is_empty() {
        return gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_reid_invalid",
            "Invalid re-identification input",
            "Adj meg legalább 1 kvázi-azonosítót és 1 minta sort.",
        );
    }
    let mut groups: HashMap<String, usize> = HashMap::new();
    for row in &req.rows {
        let key = req
            .quasi_identifiers
            .iter()
            .map(|col| {
                row.get(col)
                    .map(|v| match v {
                        serde_json::Value::String(s) => s.trim().to_ascii_lowercase(),
                        other => other.to_string(),
                    })
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join("|");
        *groups.entry(key).or_insert(0) += 1;
    }
    let min_k = groups.values().copied().min().unwrap_or(0);
    let singling_out_count = groups.values().filter(|&&c| c == 1).count();
    let total_rows = req.rows.len();
    let singling_out_ratio = (singling_out_count as f64) / (total_rows as f64);
    let risk_level = if min_k == 1 || singling_out_ratio > 0.2 {
        "HIGH"
    } else if min_k < req.target_k {
        "MEDIUM"
    } else {
        "LOW"
    };
    let recommendations = if risk_level == "LOW" {
        vec!["A k-anonimitás eléri a megadott célküszöböt. Ismételd meg új oszlop hozzáadásakor."]
    } else {
        vec![
            "Általánosítsd a kvázi-azonosítókat (pl. pontos születési dátum -> korcsoport, irányítószám -> régió).",
            "Távolítsd el a ritka kombinációkat vagy alkalmazd az AnonimPass helyettesítő modulját.",
        ]
    };
    Json(json!({
        "framework": "EDPB 28/2024",
        "total_rows": total_rows,
        "equivalence_classes": groups.len(),
        "min_k": min_k,
        "target_k": req.target_k,
        "singling_out_count": singling_out_count,
        "singling_out_ratio": (singling_out_ratio * 1000.0).round() / 1000.0,
        "risk_level": risk_level,
        "recommendations": recommendations,
    }))
    .into_response()
}
