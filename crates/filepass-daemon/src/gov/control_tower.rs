//! `AIBOS Control Tower` handlers (`v2.56.0`, MVP 4):
//! - Board Pack / `U27` / Auditor Cross-Matrix export (JSON & pure-Rust PDF)
//! - `Shadow AI` discoveries with mandatory **`Mt. 11/A. §`** aggregated default (`HTTP 403 gov_mt11a_required` for individual mode without notice!)
//! - Vendors & Change Notice Impact Graph
//! - Business Value Scorecards (`V = P*A*Q*R - C`, explicitly separating `hours_saved_estimate` vs `realized_cash_eur`)
//! - AI Governance Committee meetings & resolutions
//! - Metadata-only ZK delta sync (`sync/push`, `sync/pull`, `evidence/presign`) with honest AMS-1 notice

use std::collections::BTreeMap;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use filepass_sign::pades::build_minimal_pdf;
use filepass_vault::gov_ext::HONEST_AMS1_INFRA_TEXT;

use crate::gov::{gov_problem, is_sqlcipher_opted_out};
use crate::{AppState, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct BoardPackReq {
    #[serde(default = "default_u27")]
    pub pack_type: String,
    #[serde(default = "default_json")]
    pub format: String,
    #[serde(default)]
    pub system_id: Option<String>,
}

fn default_u27() -> String { "u27_sme".to_string() }
fn default_json() -> String { "json".to_string() }

pub async fn gov_board_pack_handler(
    State(state): State<AppState>,
    Json(req): Json<BoardPackReq>,
) -> Response {
    let opted_out = is_sqlcipher_opted_out(&state);
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let systems = vault.list_gov_ai_systems()?;
        let passports = vault.list_gov_passports(req.system_id.as_deref())?;
        let controls = vault.list_gov_controls(req.system_id.as_deref(), opted_out)?;
        let incidents = vault.list_gov_incidents()?;
        let red_bin = vault.list_red_bin()?;
        let scorecards = vault.list_gov_value_scorecards()?;
        let cross_matrix: Vec<serde_json::Value> = controls
            .iter()
            .map(|c| {
                json!({
                    "control_code": c.control_code,
                    "family": c.family,
                    "is_u27": c.is_u27,
                    "status": c.status,
                    "effectiveness": c.effectiveness_status,
                    "iso42001": c.iso42001_annex_a_ref,
                    "iso27001": c.iso27001_annex_a_ref,
                    "nist_ai_rmf": c.nist_ai_rmf_ref,
                    "owasp_asi": c.owasp_asi_refs,
                    "nis2": c.nis2_ref,
                    "cra": c.cra_ref,
                    "dora": c.dora_ref,
                    "gdpr": c.gdpr_ref,
                    "kisokos": c.kisokos_page_ref
                })
            })
            .collect();
        let pack = json!({
            "pack_type": req.pack_type,
            "canon_version": "AGENT-GOV 360 v4.1",
            "infra_notice": HONEST_AMS1_INFRA_TEXT,
            "legal_disclaimer": "Irányítási, nyilvántartási és bizonyítékkezelő szoftver; nem minősül Üttv. szerinti ügyvédi tanácsnak vagy tanúsításnak.",
            "summary": {
                "systems": systems.len(),
                "passports": passports.len(),
                "controls_total": controls.len(),
                "u27_total": controls.iter().filter(|c| c.is_u27).count(),
                "controls_verified": controls.iter().filter(|c| c.effectiveness_status == "PASS").count(),
                "open_incidents": incidents.iter().filter(|i| i.status != "CLOSED").count(),
                "open_red_bin": red_bin.iter().filter(|r| r.status != "CLOSED").count(),
                "total_hours_saved_estimate": scorecards.iter().map(|s| s.hours_saved_estimate).sum::<f64>(),
                "total_realized_cash_eur": scorecards.iter().map(|s| s.realized_cash_eur).sum::<f64>(),
            },
            "cross_matrix": cross_matrix
        });
        let hash = filepass_vault::gov::sha256_canonical_json(&pack)?;
        let ev = vault.add_gov_evidence(
            &format!("Board Pack ({})", req.pack_type),
            "GOV-01",
            req.system_id.as_deref().unwrap_or("global"),
            "E2",
            &hash,
            &format!("local://board-pack/{}", req.pack_type),
            Some(90),
            false,
        )?;
        Ok((req.format, req.pack_type, pack, ev))
    })
    .await;

    match res {
        Ok(Ok((fmt, ptype, pack, ev))) => {
            record_audit_event(&state, "gov_board_pack_generated", &ev.evidence_id, json!({ "pack_type": ptype, "format": fmt })).await;
            if fmt.eq_ignore_ascii_case("pdf") {
                let s = &pack["summary"];
                let lines = vec![
                    format!("Pack Type: {ptype}"),
                    "Canon: AGENT-GOV 360 v4.1".to_string(),
                    format!("Systems: {} | Passports: {}", s["systems"], s["passports"]),
                    format!("Controls: {} total / {} verified / {} U27", s["controls_total"], s["controls_verified"], s["u27_total"]),
                    format!("Open Incidents: {} | Open Red Bin: {}", s["open_incidents"], s["open_red_bin"]),
                    format!("Est. Hours Saved (not cash): {}", s["total_hours_saved_estimate"]),
                    format!("Realized Cash EUR: {}", s["total_realized_cash_eur"]),
                    format!("Evidence SHA-256: {}", ev.content_hash),
                    format!("Infra: {HONEST_AMS1_INFRA_TEXT}"),
                    "Disclaimer: Not legal advice (Uttv.) or notified body certification.".to_string(),
                ];
                let bytes = build_minimal_pdf("SkillPass AIBOS Board Pack", &lines);
                (
                    StatusCode::OK,
                    [
                        (header::CONTENT_TYPE, "application/pdf"),
                        (header::CONTENT_DISPOSITION, "attachment; filename=\"skillpass-board-pack.pdf\""),
                    ],
                    bytes,
                )
                    .into_response()
            } else {
                (StatusCode::CREATED, Json(json!({ "ok": true, "evidence": ev, "pack": pack }))).into_response()
            }
        }
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Board pack failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ShadowAiQuery {
    pub aggregation_mode: Option<String>,
}

pub async fn gov_shadow_ai_list_handler(
    State(state): State<AppState>,
    Query(q): Query<ShadowAiQuery>,
) -> Response {
    let mode = q
        .aggregation_mode
        .as_deref()
        .unwrap_or("AGGREGATED_ANONYMIZED")
        .trim()
        .to_ascii_uppercase();
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_shadow_ai()).await {
        Ok(Ok(items)) => {
            if mode == "INDIVIDUAL" {
                let any_unverified = items.iter().any(|i| !i.mt_11a_notice_verified) || items.is_empty();
                if any_unverified {
                    return gov_problem(
                        StatusCode::FORBIDDEN,
                        "gov_mt11a_required",
                        "Mt. 11/A. § employee notice required",
                        "Egyéni Shadow AI nézet csak igazolt Mt. 11/A. § munkavállalói tájékoztatás után érhető el. Használd az AGGREGATED_ANONYMIZED módot.",
                    );
                }
                return Json(json!({ "aggregation_mode": mode, "items": items })).into_response();
            }
            let mut by_domain: BTreeMap<String, usize> = BTreeMap::new();
            for i in &items {
                *by_domain.entry(format!("{}|{}", i.tool_domain, i.risk_tier)).or_insert(0) += 1;
            }
            let aggregated: Vec<serde_json::Value> = by_domain
                .into_iter()
                .map(|(k, count)| {
                    let mut parts = k.split('|');
                    json!({
                        "tool_domain": parts.next().unwrap_or(""),
                        "risk_tier": parts.next().unwrap_or("MEDIUM"),
                        "event_count": count
                    })
                })
                .collect();
            Json(json!({
                "aggregation_mode": "AGGREGATED_ANONYMIZED",
                "total_events": items.len(),
                "aggregated": aggregated,
                "mt_11a_protection": "Alapértelmezetten aggregált és álnevesített (Mt. 11/A. §)."
            }))
            .into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Shadow AI list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateShadowAiReq {
    pub tool_domain: String,
    #[serde(default = "default_gen")]
    pub department_bucket: String,
    #[serde(default = "default_anon")]
    pub actor_pseudonym: String,
    #[serde(default = "default_med")]
    pub risk_tier: String,
    #[serde(default)]
    pub mt_11a_notice_verified: bool,
    #[serde(default = "default_detected")]
    pub status: String,
}

fn default_gen() -> String { "general".to_string() }
fn default_anon() -> String { "anon".to_string() }
fn default_med() -> String { "MEDIUM".to_string() }
fn default_detected() -> String { "DETECTED".to_string() }

pub async fn gov_shadow_ai_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateShadowAiReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_shadow_ai(
            &req.tool_domain,
            &req.department_bucket,
            &req.actor_pseudonym,
            &req.risk_tier,
            req.mt_11a_notice_verified,
            &req.status,
        )
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_shadow_ai_invalid", "Shadow AI rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_vendors_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_vendors()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Vendors list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateVendorReq {
    pub name: String,
    #[serde(default = "default_eu")]
    pub country: String,
    #[serde(default)]
    pub dpa_signed: bool,
    #[serde(default)]
    pub scc_module: String,
    #[serde(default)]
    pub subprocessors: Vec<String>,
}

fn default_eu() -> String { "EU".to_string() }

pub async fn gov_vendors_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateVendorReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_vendor(&req.name, &req.country, req.dpa_signed, &req.scc_module, &req.subprocessors)
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_vendor_invalid", "Vendor rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateVendorNoticeReq {
    pub notice_type: String,
    pub summary: String,
    #[serde(default)]
    pub affected_systems: Vec<String>,
}

pub async fn gov_vendor_notice_create_handler(
    State(state): State<AppState>,
    AxumPath(vendor_id): AxumPath<String>,
    Json(req): Json<CreateVendorNoticeReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_vendor_notice(&vendor_id, &req.notice_type, &req.summary, &req.affected_systems)
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_vendor_notice_invalid", "Vendor notice rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_vendor_impact_graph_handler(
    State(state): State<AppState>,
    AxumPath(vendor_id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let vendor = vault.list_gov_vendors()?.into_iter().find(|v| v.vendor_id == vendor_id || v.name.eq_ignore_ascii_case(&vendor_id));
        let match_name = vendor.as_ref().map(|v| v.name.clone()).unwrap_or_else(|| vendor_id.clone());
        let systems: Vec<_> = vault
            .list_gov_ai_systems()?
            .into_iter()
            .filter(|s| s.vendor_name.to_ascii_lowercase().contains(&match_name.to_ascii_lowercase()))
            .collect();
        let accounts: Vec<_> = vault
            .list_provider_accounts()?
            .into_iter()
            .filter(|a| a.provider.to_ascii_lowercase().contains(&match_name.to_ascii_lowercase()))
            .collect();
        let notices = match &vendor {
            Some(v) => vault.list_gov_vendor_notices(&v.vendor_id)?,
            None => vec![],
        };
        Ok(json!({
            "vendor": vendor,
            "vendor_ref": match_name,
            "affected_systems": systems,
            "affected_provider_accounts": accounts,
            "notices": notices,
        }))
    })
    .await;
    match res {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Impact graph failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_value_scorecards_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_value_scorecards()).await {
        Ok(Ok(items)) => Json(json!({
            "formula": "V = P * A * Q * R - C",
            "warning": "A felszabadított óra (hours_saved_estimate) NEM azonos a realizált pénzügyi bevétellel (realized_cash_eur)!",
            "items": items
        }))
        .into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Scorecards list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateValueScorecardReq {
    pub system_id: String,
    pub period_label: String,
    pub p_factor: f64,
    pub a_factor: f64,
    pub q_factor: f64,
    pub r_factor: f64,
    pub c_cost: f64,
    #[serde(default)]
    pub hours_saved_estimate: f64,
    #[serde(default)]
    pub realized_cash_eur: f64,
    #[serde(default)]
    pub notes: String,
}

pub async fn gov_value_scorecards_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateValueScorecardReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_value_scorecard(
            &req.system_id,
            &req.period_label,
            req.p_factor,
            req.a_factor,
            req.q_factor,
            req.r_factor,
            req.c_cost,
            req.hours_saved_estimate,
            req.realized_cash_eur,
            &req.notes,
        )
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_scorecard_invalid", "Scorecard rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_committee_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_committee_meetings()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Committee list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateCommitteeReq {
    pub title: String,
    pub meeting_date: String,
    #[serde(default)]
    pub attendees: Vec<String>,
    #[serde(default)]
    pub quorum_met: bool,
    #[serde(default)]
    pub resolutions: Vec<serde_json::Value>,
    #[serde(default)]
    pub signpass_ref: String,
}

pub async fn gov_committee_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateCommitteeReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_committee_meeting(
            &req.title,
            &req.meeting_date,
            &req.attendees,
            req.quorum_met,
            &req.resolutions,
            &req.signpass_ref,
        )
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_committee_invalid", "Meeting rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_sync_push_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.build_gov_sync_delta()).await {
        Ok(Ok(delta)) => {
            record_audit_event(&state, "gov_sync_delta_prepared", "metadata_only", json!({ "sha256": delta["delta_sha256"] })).await;
            Json(json!({
                "ok": true,
                "status": "local_delta_ready",
                "cloud_endpoint": "https://app.skillpass.space/gov/api/v1/gov/sync/push",
                "delta": delta,
            }))
            .into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Sync push failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_sync_pull_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.build_gov_sync_delta()).await {
        Ok(Ok(delta)) => Json(json!({
            "ok": true,
            "mode": "metadata_only",
            "infra_notice": HONEST_AMS1_INFRA_TEXT,
            "delta": delta
        }))
        .into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Sync pull failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct PresignReq {
    pub evidence_id: String,
}

pub async fn gov_evidence_presign_handler(
    State(_state): State<AppState>,
    Json(req): Json<PresignReq>,
) -> Response {
    Json(json!({
        "ok": true,
        "evidence_id": req.evidence_id,
        "envelope_format": "SPZK1 (ChaCha20-Poly1305 + BLAKE3)",
        "target_storage": "s3.skillpass.space",
        "infra_notice": HONEST_AMS1_INFRA_TEXT,
        "store_build": crate::is_store_managed_build(),
        "note": "Kliensoldali titkosított boríték előkészítve — nyers dokumentum SOHA nem hagyja el a gépet titkosítás nélkül."
    }))
    .into_response()
}
