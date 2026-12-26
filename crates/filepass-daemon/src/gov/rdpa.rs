//! Canonical `AGENT-GOV 360 v4.1` `R-D-P-A` classifier, AI Inventory, 72 controls & `G0-G7` gates.

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use filepass_vault::gov::{CreateGovAiSystemReq, d_rank, p_rank};

use crate::gov::{gov_problem, is_sqlcipher_opted_out};
use crate::{AppState, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct RdpaClassifyReq {
    #[serde(default = "default_r0")]
    pub r_level: String,
    #[serde(default = "default_d0")]
    pub d_level: String,
    #[serde(default = "default_p0")]
    pub p_level: String,
    #[serde(default = "default_a0")]
    pub a_level: String,
    #[serde(default = "default_other_ai")]
    pub ai_act_category: String,
    #[serde(default)]
    pub has_email_mailbox: bool,
    #[serde(default)]
    pub external_audience: bool,
    #[serde(default)]
    pub uses_rag_or_memory: bool,
    #[serde(default)]
    pub multi_agent: bool,
    #[serde(default)]
    pub external_vendor_or_gpai: bool,
    #[serde(default)]
    pub nis2_critical: bool,
    #[serde(default)]
    pub source_d_levels: Vec<String>,
    #[serde(default)]
    pub source_p_levels: Vec<String>,
}

fn default_r0() -> String { "R0".to_string() }
fn default_d0() -> String { "D0".to_string() }
fn default_p0() -> String { "P0".to_string() }
fn default_a0() -> String { "A0".to_string() }
fn default_other_ai() -> String { "other_ai".to_string() }

pub fn compute_rdpa_classification(req: &RdpaClassifyReq) -> serde_json::Value {
    let mut max_d = d_rank(&req.d_level);
    for sd in &req.source_d_levels {
        max_d = max_d.max(d_rank(sd));
    }
    let mut max_p = p_rank(&req.p_level);
    for sp in &req.source_p_levels {
        max_p = max_p.max(p_rank(sp));
    }
    if req.has_email_mailbox {
        max_p = max_p.max(4);
    }
    let d_eff = format!("D{max_d}");
    let p_eff = format!("P{max_p}");
    let s_max = max_d.max(max_p);

    let r_num = match req.r_level.trim().to_ascii_uppercase().as_str() {
        "R4" => 4,
        "R3" => 3,
        "R2" => 2,
        "R1" => 1,
        _ => 0,
    };
    let a_num = match req.a_level.trim().to_ascii_uppercase().as_str() {
        "A5" => 5,
        "A4" => 4,
        "A3" => 3,
        "A2" => 2,
        "A1" => 1,
        _ => 0,
    };

    let prohibited = req.ai_act_category.eq_ignore_ascii_case("prohibited");
    let hard_stop = prohibited || a_num == 5;

    let high_risk = matches!(
        req.ai_act_category.as_str(),
        "high_risk_annex_i" | "high_risk_annex_iii"
    );
    let ap_profile = if r_num >= 4 || s_max >= 4 || high_risk || req.nis2_critical {
        "AP-4"
    } else if r_num == 3 || s_max == 3 || a_num == 4 {
        "AP-3"
    } else if r_num == 2 || s_max == 2 || a_num == 3 {
        "AP-2"
    } else {
        "AP-1"
    };

    let max_exception_days = match ap_profile {
        "AP-4" => 14,
        "AP-3" => 30,
        "AP-2" => 60,
        _ => 90,
    };

    let mut modules = Vec::new();
    if max_p >= 1 { modules.push("M-P"); }
    if req.external_audience { modules.push("M-E"); }
    if a_num >= 3 { modules.push("M-A"); }
    if req.uses_rag_or_memory { modules.push("M-W"); }
    if req.multi_agent { modules.push("M-M"); }
    if req.external_vendor_or_gpai { modules.push("M-V"); }
    if high_risk { modules.push("M-HR"); }
    if r_num >= 3 { modules.push("M-R"); }
    if req.nis2_critical { modules.push("M-C"); }

    let r_label = match r_num {
        0 => "Elhanyagolható",
        1 => "Alacsony",
        2 => "Mérsékelt",
        3 => "Magas",
        _ => "Kritikus",
    };

    json!({
        "canon": "AGENT-GOV 360 v4.1",
        "r_level": format!("R{r_num}"),
        "r_label_hu": r_label,
        "d_eff": d_eff,
        "p_eff": p_eff,
        "s_eff": format!("S{s_max}"),
        "a_level": format!("A{a_num}"),
        "p4_capable_mailbox_alert": req.has_email_mailbox,
        "dpia_recommended": max_p >= 3 || req.has_email_mailbox || high_risk,
        "fria_recommended": high_risk,
        "ai_act_category": req.ai_act_category,
        "hard_stop": hard_stop,
        "hard_stop_reason": if prohibited {
            "EU AI Act Art. 5 tiltott gyakorlat (Art. 99(3) max. 35M EUR / 7%; KKV: alacsonyabb, Art. 99(6))"
        } else if a_num == 5 {
            "A5 felügyelet nélküli kritikus autonómia — HARD STOP / tiltott célállapot"
        } else {
            ""
        },
        "ap_profile": ap_profile,
        "max_exception_days": max_exception_days,
        "active_modules": modules,
        "mandatory_u27_packs": [1, 2, 3, 4, 5],
        "art50_live_notice": "2026-12-02 óta a Digital Omnibus (EU) 2026/1744 alapján minden generatív / szintetikus kimenetre átmenet nélkül kötelező az Art. 50 jelölés."
    })
}

pub async fn gov_rdpa_classify_handler(Json(req): Json<RdpaClassifyReq>) -> Response {
    Json(compute_rdpa_classification(&req)).into_response()
}

pub async fn gov_compliance_requirements_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_compliance_requirements()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to list compliance requirements", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_systems_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_ai_systems()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to list AI systems", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_system_get_handler(
    State(state): State<AppState>,
    AxumPath(system_id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_gov_ai_system(&system_id)).await {
        Ok(Ok(Some(item))) => Json(json!({ "item": item })).into_response(),
        Ok(Ok(None)) => gov_problem(StatusCode::NOT_FOUND, "gov_not_found", "AI system not found", "Unknown system_id"),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to load AI system", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_systems_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateGovAiSystemReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_gov_ai_system(&req)).await {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_ai_system_created", &item.system_id, json!({ "code": item.system_code, "a_level": item.a_level, "status": item.lifecycle_status })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => map_system_error(&format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PatchSystemReq {
    pub lifecycle_status: String,
    pub a_level: Option<String>,
    pub enforcement_mode: Option<String>,
}

pub async fn gov_system_patch_handler(
    State(state): State<AppState>,
    AxumPath(system_id): AxumPath<String>,
    Json(req): Json<PatchSystemReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.update_gov_ai_system_status(
            &system_id,
            &req.lifecycle_status,
            req.a_level.as_deref(),
            req.enforcement_mode.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_ai_system_updated", &item.system_id, json!({ "lifecycle_status": item.lifecycle_status, "a_level": item.a_level })).await;
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        Ok(Err(e)) => map_system_error(&format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

fn map_system_error(msg: &str) -> Response {
    if msg.contains("GOV_HARD_STOP_A5") {
        gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_hard_stop_a5", "A5 HARD STOP veto", msg)
    } else if msg.contains("GOV_HARD_STOP_PROHIBITED") {
        gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_hard_stop_prohibited", "EU AI Act Art. 5 prohibited", msg)
    } else {
        gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_sandbox_readonly", "Passport required", msg)
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ControlsQuery {
    pub system_id: Option<String>,
}

pub async fn gov_controls_list_handler(
    State(state): State<AppState>,
    Query(q): Query<ControlsQuery>,
) -> Response {
    let opted_out = is_sqlcipher_opted_out(&state);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_controls(q.system_id.as_deref(), opted_out)).await {
        Ok(Ok(items)) => Json(json!({
            "items": items,
            "sqlcipher_opted_out": opted_out,
        }))
        .into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Failed to list controls", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PatchControlReq {
    #[serde(default = "default_global")]
    pub system_id: String,
    #[serde(default = "default_ap1")]
    pub profile: String,
    pub status: String,
    #[serde(default = "default_observe")]
    pub enforcement_mode: String,
    #[serde(default = "default_none")]
    pub evidence_level_achieved: String,
    #[serde(default = "default_unverified")]
    pub effectiveness_status: String,
    pub evidence_id: Option<String>,
    pub exception_owner_id: Option<String>,
    pub exception_days: Option<i64>,
    pub exception_reason: Option<String>,
}

fn default_global() -> String { "global".to_string() }
fn default_ap1() -> String { "AP-1".to_string() }
fn default_observe() -> String { "OBSERVE_ONLY".to_string() }
fn default_none() -> String { "NONE".to_string() }
fn default_unverified() -> String { "UNVERIFIED".to_string() }

pub async fn gov_control_patch_handler(
    State(state): State<AppState>,
    AxumPath(control_code): AxumPath<String>,
    Json(req): Json<PatchControlReq>,
) -> Response {
    let vault = state.vault.clone();
    let code = control_code.clone();
    match tokio::task::spawn_blocking(move || {
        vault.upsert_gov_control_implementation(
            &code,
            &req.system_id,
            &req.profile,
            &req.status,
            &req.enforcement_mode,
            &req.evidence_level_achieved,
            &req.effectiveness_status,
            req.evidence_id.as_deref(),
            req.exception_owner_id.as_deref(),
            req.exception_days,
            req.exception_reason.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(())) => {
            record_audit_event(&state, "gov_control_updated", &control_code, json!({ "control_code": control_code })).await;
            Json(json!({ "ok": true, "control_code": control_code })).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_control_invalid", "Control update rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct GatesQuery {
    pub system_id: Option<String>,
}

pub async fn gov_gates_list_handler(
    State(state): State<AppState>,
    Query(q): Query<GatesQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_stage_gates(q.system_id.as_deref())).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Gates list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateGateReq {
    pub system_id: String,
    pub gate: String,
    #[serde(default)]
    pub book_gate_ref: String,
    pub outcome: String,
    #[serde(default)]
    pub conditions: Vec<String>,
    pub approver_id: String,
    #[serde(default)]
    pub signpass_ref: String,
    #[serde(default)]
    pub rationale: String,
}

pub async fn gov_gates_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateGateReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.record_stage_gate(
            &req.system_id,
            &req.gate,
            &req.book_gate_ref,
            &req.outcome,
            &req.conditions,
            &req.approver_id,
            &req.signpass_ref,
            &req.rationale,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_gate_decided", &item.decision_id, json!({ "gate": item.gate, "outcome": item.outcome, "system_id": item.system_id })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_hard_stop_prohibited", "Gate decision blocked", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}
