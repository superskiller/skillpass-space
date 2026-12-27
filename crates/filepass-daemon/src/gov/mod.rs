//! SkillPass Compliance & Governance Suite REST API (`/api/v1/gov/*`, v2.49.0).
//!
//! Aligns with `contracts/govpass/govpass-openapi-v3.1.yaml` and enforces:
//! - RFC 7807 Problem Details responses (`https://aibos.space/errors/<slug>`)
//! - Pure-Rust metadata scrubbing with mandatory C2PA / AudioSeal / Art. 50 whitelist
//! - Canonical AGENT-GOV 360 v4.1 invariants (`R0` = Elhanyagolható, `A5` & `prohibited` HARD STOP)

pub mod control_tower;
pub mod iso;
pub mod legal_kisokos;
pub mod nis;
pub mod passport;
pub mod privacy;
pub mod rdpa;
pub mod red_bin;
pub mod runtime;
pub mod scrubber;
pub mod tags;

use axum::Json;
use axum::Router;
use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use serde::Deserialize;
use serde_json::json;

use filepass_vault::sqlcipher;

use crate::{AppState, record_audit_event};

pub const ERR_BASE: &str = "https://aibos.space/errors/";

/// Builds an RFC 7807 Problem Details JSON response.
pub fn gov_problem(status: StatusCode, slug: &str, title: &str, detail: impl Into<String>) -> Response {
    let body = json!({
        "type": format!("{ERR_BASE}{slug}"),
        "title": title,
        "status": status.as_u16(),
        "code": slug,
        "detail": detail.into(),
    });
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        Json(body),
    )
        .into_response()
}

pub fn is_sqlcipher_opted_out(state: &AppState) -> bool {
    let mode = sqlcipher::load_db_encryption_mode(&state.vault.vault_dir());
    mode != "encrypted"
}

pub fn gov_router() -> Router<AppState> {
    Router::new()
        // Core overview & vault encryption transparency
        .route("/api/v1/gov/overview", get(gov_overview_handler))
        .route(
            "/api/v1/gov/vault/encryption-status",
            get(gov_vault_encryption_status_handler),
        )
        .route(
            "/api/v1/gov/compliance-requirements",
            get(rdpa::gov_compliance_requirements_handler),
        )
        // Tags
        .route(
            "/api/v1/gov/tags",
            get(tags::gov_tags_list_handler).post(tags::gov_tags_assign_handler),
        )
        .route("/api/v1/gov/tags/assign", post(tags::gov_tags_assign_handler))
        .route(
            "/api/v1/gov/tags/resource",
            get(tags::gov_resource_tags_list_handler),
        )
        // R-D-P-A, AI Inventory, Controls & Gates
        .route("/api/v1/gov/rdpa/classify", post(rdpa::gov_rdpa_classify_handler))
        .route(
            "/api/v1/gov/systems",
            get(rdpa::gov_systems_list_handler).post(rdpa::gov_systems_create_handler),
        )
        .route(
            "/api/v1/gov/systems/{system_id}",
            get(rdpa::gov_system_get_handler).patch(rdpa::gov_system_patch_handler),
        )
        .route("/api/v1/gov/controls", get(rdpa::gov_controls_list_handler))
        .route(
            "/api/v1/gov/controls/{control_code}",
            patch(rdpa::gov_control_patch_handler),
        )
        .route(
            "/api/v1/gov/gates",
            get(rdpa::gov_gates_list_handler).post(rdpa::gov_gates_create_handler),
        )
        // Corporate Agent Passport (7-pillar immutable snapshot + SignPass PDF)
        .route(
            "/api/v1/gov/passports",
            get(passport::gov_passports_list_handler).post(passport::gov_passports_create_handler),
        )
        .route(
            "/api/v1/gov/passports/{passport_id}/snapshot",
            get(passport::gov_passport_snapshot_get_handler)
                .post(passport::gov_passport_snapshot_publish_handler),
        )
        .route(
            "/api/v1/gov/passports/{passport_id}/publish",
            post(passport::gov_passport_snapshot_publish_handler),
        )
        .route(
            "/api/v1/gov/passports/{passport_id}/verify",
            post(passport::gov_passport_verify_handler),
        )
        .route(
            "/api/v1/gov/passports/{passport_id}/pdf",
            get(passport::gov_passport_pdf_handler),
        )
        // RACI, Evidence Vault & AI Red Bin
        .route(
            "/api/v1/gov/raci",
            get(gov_raci_list_handler).post(gov_raci_create_handler),
        )
        .route(
            "/api/v1/gov/evidence",
            get(gov_evidence_list_handler).post(gov_evidence_create_handler),
        )
        .route(
            "/api/v1/gov/red-bin",
            get(red_bin::gov_red_bin_list_handler).post(red_bin::gov_red_bin_create_handler),
        )
        .route(
            "/api/v1/gov/red-bin/{red_bin_id}",
            patch(red_bin::gov_red_bin_patch_handler),
        )
        // Runtime Harness 11-step PDP, Audit Chain & 9-Scope Kill Switch (MVP 2)
        .route(
            "/api/v1/gov/runtime/evaluate",
            post(runtime::gov_runtime_evaluate_handler),
        )
        .route(
            "/api/v1/gov/runtime/audit",
            get(runtime::gov_runtime_audit_list_handler),
        )
        .route(
            "/api/v1/gov/runtime/kill-switch",
            get(runtime::gov_kill_switch_list_handler)
                .post(runtime::gov_kill_switch_trigger_handler),
        )
        .route(
            "/api/v1/gov/runtime/kill-switch/{id}/lift",
            post(runtime::gov_kill_switch_lift_handler),
        )
        // NISPass: Incidents, Parallel Clocks, First Aid, Scope & SBOM (MVP 2–3)
        .route(
            "/api/v1/gov/incidents",
            get(nis::gov_incidents_list_handler).post(nis::gov_incidents_create_handler),
        )
        .route(
            "/api/v1/gov/incidents/{incident_id}",
            patch(nis::gov_incidents_patch_handler),
        )
        .route(
            "/api/v1/gov/nis/scope",
            get(nis::gov_nis_scope_list_handler).post(nis::gov_nis_scope_save_handler),
        )
        .route(
            "/api/v1/gov/nis/sbom",
            get(nis::gov_nis_sbom_list_handler).post(nis::gov_nis_sbom_create_handler),
        )
        // ISOPass: SoA, Internal Audits & Read-Only Auditor Room (MVP 3)
        .route(
            "/api/v1/gov/iso/soa",
            get(iso::gov_iso_soa_list_handler).post(iso::gov_iso_soa_upsert_handler),
        )
        .route(
            "/api/v1/gov/iso/audits",
            get(iso::gov_iso_audits_list_handler).post(iso::gov_iso_audits_create_handler),
        )
        .route(
            "/api/v1/gov/iso/auditor-room",
            get(iso::gov_iso_auditor_room_list_handler)
                .post(iso::gov_iso_auditor_room_create_handler),
        )
        // PrivacyPass: ROPA, DPIA/LIA/TIA, DSAR Cascade & Re-id Risk Test (MVP 3)
        .route(
            "/api/v1/gov/privacy/ropa",
            get(privacy::gov_privacy_ropa_list_handler)
                .post(privacy::gov_privacy_ropa_create_handler),
        )
        .route(
            "/api/v1/gov/privacy/dpia",
            get(privacy::gov_privacy_dpia_list_handler)
                .post(privacy::gov_privacy_dpia_create_handler),
        )
        .route(
            "/api/v1/gov/privacy/dsar",
            get(privacy::gov_privacy_dsar_list_handler)
                .post(privacy::gov_privacy_dsar_create_handler),
        )
        .route(
            "/api/v1/gov/privacy/dsar/{dsar_id}/verify-cascade",
            post(privacy::gov_privacy_dsar_verify_cascade_handler),
        )
        .route(
            "/api/v1/gov/privacy/reid-test",
            post(privacy::gov_privacy_reid_test_handler),
        )
        // LegalPass Kisokos Core + Art. 4 Literacy + Commercial Guardrails
        .route(
            "/api/v1/gov/decision-logs",
            get(legal_kisokos::gov_decision_logs_list_handler)
                .post(legal_kisokos::gov_decision_logs_create_handler),
        )
        .route(
            "/api/v1/gov/decision-logs/{log_id}/clone",
            post(legal_kisokos::gov_decision_logs_clone_handler),
        )
        .route(
            "/api/v1/gov/decision-logs/fictionalize",
            post(legal_kisokos::gov_decision_logs_fictionalize_handler),
        )
        .route(
            "/api/v1/gov/rag-rights",
            get(legal_kisokos::gov_rag_rights_list_handler)
                .post(legal_kisokos::gov_rag_rights_create_handler),
        )
        .route(
            "/api/v1/gov/rag-rights/check",
            post(legal_kisokos::gov_rag_rights_check_handler),
        )
        .route(
            "/api/v1/gov/provider-accounts",
            get(legal_kisokos::gov_provider_accounts_list_handler)
                .post(legal_kisokos::gov_provider_accounts_create_handler),
        )
        .route(
            "/api/v1/gov/literacy",
            get(legal_kisokos::gov_literacy_list_handler)
                .post(legal_kisokos::gov_literacy_submit_handler),
        )
        .route(
            "/api/v1/gov/legal/commercial-check",
            post(legal_kisokos::gov_commercial_check_handler),
        )
        // AIBOS Control Tower (MVP 4)
        .route(
            "/api/v1/gov/reports/board-pack",
            post(control_tower::gov_board_pack_handler),
        )
        .route(
            "/api/v1/gov/shadow-ai",
            get(control_tower::gov_shadow_ai_list_handler)
                .post(control_tower::gov_shadow_ai_create_handler),
        )
        .route(
            "/api/v1/gov/vendors",
            get(control_tower::gov_vendors_list_handler)
                .post(control_tower::gov_vendors_create_handler),
        )
        .route(
            "/api/v1/gov/vendors/{vendor_id}/notices",
            post(control_tower::gov_vendor_notice_create_handler),
        )
        .route(
            "/api/v1/gov/vendors/{vendor_id}/impact-graph",
            get(control_tower::gov_vendor_impact_graph_handler),
        )
        .route(
            "/api/v1/gov/value-scorecards",
            get(control_tower::gov_value_scorecards_list_handler)
                .post(control_tower::gov_value_scorecards_create_handler),
        )
        .route(
            "/api/v1/gov/committee/meetings",
            get(control_tower::gov_committee_list_handler)
                .post(control_tower::gov_committee_create_handler),
        )
        .route(
            "/api/v1/gov/sync/push",
            post(control_tower::gov_sync_push_handler),
        )
        .route(
            "/api/v1/gov/sync/pull",
            get(control_tower::gov_sync_pull_handler),
        )
        .route(
            "/api/v1/gov/evidence/presign",
            post(control_tower::gov_evidence_presign_handler),
        )
        // Non-destructive Metadata Scrubber (Art. 50 / C2PA / AudioSeal whitelist)
        .route(
            "/api/v1/gov/files/scrub-metadata",
            post(scrubber::gov_scrub_metadata_handler),
        )
}

pub async fn gov_overview_handler(State(state): State<AppState>) -> Response {
    let opted_out = is_sqlcipher_opted_out(&state);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<serde_json::Value> {
        let systems = vault.list_gov_ai_systems()?;
        let passports = vault.list_gov_passports(None)?;
        let controls = vault.list_gov_controls(None, opted_out)?;
        let evidence = vault.list_gov_evidence()?;
        let red_bin = vault.list_red_bin()?;
        let decision_logs = vault.list_decision_logs()?;
        let tags = vault.list_gov_tags()?;
        let reqs = vault.list_gov_compliance_requirements()?;
        let incidents = vault.list_gov_incidents().unwrap_or_default();
        let iso_soa = vault.list_iso_soa_entries(None).unwrap_or_default();
        let iso_audits = vault.list_iso_audits().unwrap_or_default();
        let nis_sbom = vault.list_nis_sbom_records().unwrap_or_default();
        let ropa = vault.list_privacy_ropa_entries().unwrap_or_default();
        let dpias = vault.list_privacy_dpias().unwrap_or_default();
        let dsars = vault.list_privacy_dsars().unwrap_or_default();
        let literacy = vault.list_gov_literacy_completions().unwrap_or_default();
        let active_ks = vault.list_gov_kill_switches(true).unwrap_or_default();

        let u27_total = controls.iter().filter(|c| c.is_u27).count();
        let u27_verified = controls
            .iter()
            .filter(|c| c.is_u27 && c.effectiveness_status == "PASS")
            .count();
        let controls_verified = controls
            .iter()
            .filter(|c| c.effectiveness_status == "PASS")
            .count();
        let controls_degraded = controls
            .iter()
            .filter(|c| c.effectiveness_status == "DEGRADED")
            .count();
        let legacy_count = systems.iter().filter(|s| s.legacy_migration).count();
        let open_red_bin = red_bin.iter().filter(|r| r.status != "CLOSED").count();

        Ok(json!({
            "canon_version": "AGENT-GOV 360 v4.1",
            "date_anchor": "2026-12-26",
            "runtime_enforcement_ready": true,
            "systems_count": systems.len(),
            "legacy_migration_count": legacy_count,
            "passports_total": passports.len(),
            "passports_active": passports.iter().filter(|p| p.certification_status == "ACTIVE").count(),
            "controls_total": controls.len(),
            "controls_verified": controls_verified,
            "controls_degraded": controls_degraded,
            "u27_total": u27_total,
            "u27_verified": u27_verified,
            "evidence_count": evidence.len(),
            "open_red_bin_count": open_red_bin,
            "incidents_open_count": incidents.iter().filter(|i| i.status != "CLOSED").count(),
            "iso_soa_count": iso_soa.len(),
            "iso_audits_count": iso_audits.len(),
            "nis_sbom_count": nis_sbom.len(),
            "ropa_count": ropa.len(),
            "dpia_count": dpias.len(),
            "dsar_open_count": dsars.iter().filter(|d| d.status != "COMPLETED" && d.status != "REFUSED").count(),
            "literacy_passed_count": literacy.iter().filter(|l| l.passed).count(),
            "active_kill_switches_count": active_ks.len(),
            "decision_logs_count": decision_logs.len(),
            "tags_count": tags.len(),
            "compliance_requirements": reqs,
            "encryption": {
                "mode": if opted_out { "plaintext_user_opted_out" } else { "sqlcipher_aes256" },
                "sec01_status": if opted_out { "DEGRADED" } else { "PASS" },
                "residual_risk_warning": if opted_out {
                    "SQLCipher kikapcsolva (plaintext_user_opted_out) — a SEC-01 és DAT-05 kontrollok DEGRADED / RESIDUAL_RISK állapotban vannak."
                } else {
                    ""
                }
            },
            "store_build": crate::is_store_managed_build(),
            "legal_disclaimer": "Irányítási, nyilvántartási és bizonyítékkezelő szoftver; nem minősül Üttv. szerinti ügyvédi tanácsnak vagy bejelentett szervezet (notified body) általi tanúsításnak."
        }))
    })
    .await
    {
        Ok(Ok(payload)) => Json(payload).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "GovPass error", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "GovPass join error", format!("{e}")),
    }
}

pub async fn gov_vault_encryption_status_handler(State(state): State<AppState>) -> Response {
    let opted_out = is_sqlcipher_opted_out(&state);
    Json(json!({
        "mode": if opted_out { "plaintext_user_opted_out" } else { "sqlcipher_aes256" },
        "sec01_status": if opted_out { "DEGRADED" } else { "PASS" },
        "dat05_status": if opted_out { "DEGRADED" } else { "PASS" },
        "residual_risk_warning": if opted_out {
            "SQLCipher kikapcsolva (plaintext_user_opted_out) — a lokális adatbázis titkosítatlanul tárolódik (RESIDUAL_RISK)."
        } else {
            ""
        }
    }))
    .into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct RaciQuery {
    pub resource_id: Option<String>,
}

pub async fn gov_raci_list_handler(
    State(state): State<AppState>,
    Query(q): Query<RaciQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_raci(q.resource_id.as_deref())).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "RACI list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateRaciReq {
    pub resource_type: String,
    pub resource_id: String,
    pub activity_type: String,
    pub user_id: String,
    #[serde(default)]
    pub role_id: String,
    #[serde(default = "default_human")]
    pub actor_type: String,
    pub raci_type: String,
    #[serde(default = "default_p")]
    pub rapid_role: String,
    #[serde(default = "default_r1")]
    pub risk_tier: String,
    #[serde(default)]
    pub maker_user_id: String,
    #[serde(default)]
    pub approver_user_id: String,
    #[serde(default)]
    pub substitute_user_id: String,
}

fn default_human() -> String { "human".to_string() }
fn default_p() -> String { "P".to_string() }
fn default_r1() -> String { "R1".to_string() }

pub async fn gov_raci_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRaciReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.assign_raci(
            &req.resource_type,
            &req.resource_id,
            &req.activity_type,
            &req.user_id,
            &req.role_id,
            &req.actor_type,
            &req.raci_type,
            &req.rapid_role,
            &req.risk_tier,
            &req.maker_user_id,
            &req.approver_user_id,
            &req.substitute_user_id,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_raci_assigned", &item.assignment_id, json!({ "raci": item.raci_type, "resource": item.resource_id })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_raci_violation", "RACI constraint rejected", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

pub async fn gov_evidence_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_gov_evidence()).await {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Evidence list failed", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateEvidenceReq {
    pub title: String,
    #[serde(default)]
    pub control_code: String,
    #[serde(default = "default_global")]
    pub system_id: String,
    pub assurance_level: String,
    pub content_hash: String,
    #[serde(default)]
    pub storage_ref: String,
    pub validity_days: Option<i64>,
    #[serde(default)]
    pub legal_hold: bool,
}

fn default_global() -> String { "global".to_string() }

pub async fn gov_evidence_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateEvidenceReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.add_gov_evidence(
            &req.title,
            &req.control_code,
            &req.system_id,
            &req.assurance_level,
            &req.content_hash,
            &req.storage_ref,
            req.validity_days,
            req.legal_hold,
        )
    })
    .await
    {
        Ok(Ok(item)) => {
            record_audit_event(&state, "gov_evidence_added", &item.evidence_id, json!({ "control": item.control_code, "level": item.assurance_level })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_evidence_invalid", "Evidence invalid", format!("{e:#}")),
        Err(e) => gov_problem(StatusCode::INTERNAL_SERVER_ERROR, "gov_internal_error", "Join error", format!("{e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DaemonConfig, build_router_with_sync, generate_session_token};

    async fn send_http(addr: std::net::SocketAddr, method: &str, path: &str, body: Option<&str>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let payload = body.unwrap_or("");
        let raw = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-FilePass-Token: gov-test-token\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        stream.write_all(raw.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[tokio::test]
    async fn gov_http_integration_hard_stop_downgrade_rag_red_bin_and_opted_out() {
        let tmp = std::env::temp_dir().join(format!("sp_gov_http_{}", generate_session_token()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut cfg = DaemonConfig::default();
        cfg.token = "gov-test-token".to_string();
        cfg.vault_dir = tmp.join("vault");
        cfg.workspaces_dir = tmp.join("workspaces");
        cfg.locales_dir = tmp.join("locales");
        cfg.snapshots_dir = tmp.join("snapshots");
        cfg.use_memory_token_store = true;
        let app = build_router_with_sync(&cfg, filepass_sync::SyncService::disabled());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        // 1. A5 HARD STOP -> HTTP 422 gov_hard_stop_a5
        let r1 = send_http(
            addr,
            "POST",
            "/api/v1/gov/systems",
            Some(r#"{"system_code":"S-A5","system_name":"Unsafe","a_level":"A5","lifecycle_status":"ACTIVE"}"#),
        )
        .await;
        assert!(r1.starts_with("HTTP/1.1 422"), "expected 422 got {r1}");
        assert!(r1.contains("gov_hard_stop_a5"), "{r1}");

        // 2. Downgrade without E3/E4 evidence -> HTTP 422 gov_downgrade_forbidden
        let _ = send_http(
            addr,
            "POST",
            "/api/v1/gov/tags/assign",
            Some(r#"{"resource_type":"ai_system","resource_id":"sys_x","tag_id":"rdpa:D3"}"#),
        )
        .await;
        let r2 = send_http(
            addr,
            "POST",
            "/api/v1/gov/tags/assign",
            Some(r#"{"resource_type":"ai_system","resource_id":"sys_x","tag_id":"rdpa:D1"}"#),
        )
        .await;
        assert!(r2.starts_with("HTTP/1.1 422"), "expected 422 got {r2}");
        assert!(r2.contains("gov_downgrade_forbidden"), "{r2}");

        // 3. RAG anti-oracle -> blocked title never leaked, check returns 422 gov_rag_rights_blocked
        let _ = send_http(
            addr,
            "POST",
            "/api/v1/gov/rag-rights",
            Some(r#"{"title":"TOP_SECRET_SALARIES","source_ref":"doc://salaries","ip_tag":"ip:hr_excluded","hr_excluded":true}"#),
        )
        .await;
        let r3_list = send_http(addr, "GET", "/api/v1/gov/rag-rights", None).await;
        assert!(r3_list.starts_with("HTTP/1.1 200"));
        assert!(!r3_list.contains("TOP_SECRET_SALARIES"), "anti-oracle leaked title! {r3_list}");
        let r3_chk = send_http(
            addr,
            "POST",
            "/api/v1/gov/rag-rights/check",
            Some(r#"{"source_ref_or_id":"doc://salaries"}"#),
        )
        .await;
        assert!(r3_chk.starts_with("HTTP/1.1 422"));
        assert!(r3_chk.contains("gov_rag_rights_blocked"), "{r3_chk}");

        // 4. AI Red Bin blocks brain_instincts extraction -> HTTP 422 gov_red_bin_quarantined
        let _ = send_http(
            addr,
            "POST",
            "/api/v1/gov/red-bin",
            Some(r#"{"system_id":"proj_q","session_id":"sess_q","quarantined_reason":"bad output"}"#),
        )
        .await;
        let r4 = send_http(
            addr,
            "POST",
            "/api/brain/instincts/extract",
            Some(r#"{"project_id":"proj_q"}"#),
        )
        .await;
        assert!(r4.starts_with("HTTP/1.1 422"), "expected 422 got {r4}");
        assert!(r4.contains("gov_red_bin_quarantined"), "{r4}");

        // 5. SQLCipher opted-out -> sec01_status DEGRADED
        sqlcipher::save_db_encryption_mode(&cfg.vault_dir, false).unwrap();
        let r5 = send_http(addr, "GET", "/api/v1/gov/vault/encryption-status", None).await;
        assert!(r5.starts_with("HTTP/1.1 200"));
        assert!(r5.contains("plaintext_user_opted_out"), "{r5}");
        assert!(r5.contains("DEGRADED"), "{r5}");

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn gov_http_integration_mvp2_3_4_full_compliance_suite() {
        let tmp = std::env::temp_dir().join(format!("sp_gov_full_{}", generate_session_token()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut cfg = DaemonConfig::default();
        cfg.token = "gov-test-token".to_string();
        cfg.vault_dir = tmp.join("vault");
        cfg.workspaces_dir = tmp.join("workspaces");
        cfg.locales_dir = tmp.join("locales");
        cfg.snapshots_dir = tmp.join("snapshots");
        cfg.use_memory_token_store = true;
        let app = build_router_with_sync(&cfg, filepass_sync::SyncService::disabled());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let parse_json = |raw: &str| -> serde_json::Value {
            let body = raw.split("\r\n\r\n").nth(1).unwrap_or("{}");
            serde_json::from_str(body).unwrap()
        };

        // 1. Register system + publish immutable Passport
        let s_raw = send_http(addr, "POST", "/api/v1/gov/systems", Some(r#"{"system_code":"CT-1","system_name":"Support Copilot","vendor_name":"Anthropic","hosting_type":"local_only","enforcement_mode":"ENFORCED","lifecycle_status":"SANDBOX_READONLY","a_level":"A2","reversibility_max":"Rev1"}"#)).await;
        assert!(s_raw.starts_with("HTTP/1.1 201"), "{s_raw}");
        let sys_id = parse_json(&s_raw)["item"]["system_id"].as_str().unwrap().to_string();

        // Missing passport -> DENY
        let eval_no_p = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","action_id":"read_note"}}"#))).await;
        assert!(eval_no_p.contains("passport_invalid_or_missing"), "{eval_no_p}");

        let p_raw = send_http(addr, "POST", "/api/v1/gov/passports", Some(&format!(r#"{{"system_id":"{sys_id}","passport_version":"1.0.0"}}"#))).await;
        let pid = parse_json(&p_raw)["item"]["passport_id"].as_str().unwrap().to_string();
        let pub_raw = send_http(addr, "POST", &format!("/api/v1/gov/passports/{pid}/snapshot"), Some(r#"{"signpass_signature_ref":"sig-1"}"#)).await;
        let phash = parse_json(&pub_raw)["item"]["passport_hash"].as_str().unwrap().to_string();

        // Valid ALLOW + BLAKE3 audit event
        let eval_ok = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","passport_hash":"{phash}","action_id":"read_note"}}"#))).await;
        assert!(eval_ok.contains("\"decision\":\"ALLOW\""), "{eval_ok}");

        // ASI07 privilege escalation -> DENY
        let eval_asi07 = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","passport_hash":"{phash}","action_id":"delegate","parent_scopes":["read"],"requested_scopes":["read","admin_write"]}}"#))).await;
        assert!(eval_asi07.contains("asi07_privilege_escalation"), "{eval_asi07}");

        // ASI05 unsandboxed code execution -> DENY
        let eval_asi05 = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","passport_hash":"{phash}","action_id":"code_execution","sandbox_enabled":false}}"#))).await;
        assert!(eval_asi05.contains("asi05_unsandboxed_code_execution"), "{eval_asi05}");

        // Rev3 without approval_hash -> REQUIRE_APPROVAL
        let eval_rev3 = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","passport_hash":"{phash}","action_id":"send_email","reversibility":"Rev3"}}"#))).await;
        assert!(eval_rev3.contains("REQUIRE_APPROVAL"), "{eval_rev3}");

        // 2. 9-scope Kill Switch -> TERMINATE
        let ks_raw = send_http(addr, "POST", "/api/v1/gov/runtime/kill-switch", Some(&format!(r#"{{"scope":"single_agent","target_id":"{sys_id}","reason":"Emergency test"}}"#))).await;
        assert!(ks_raw.starts_with("HTTP/1.1 201"), "{ks_raw}");
        let ks_id = parse_json(&ks_raw)["item"]["id"].as_str().unwrap().to_string();
        let eval_killed = send_http(addr, "POST", "/api/v1/gov/runtime/evaluate", Some(&format!(r#"{{"system_id":"{sys_id}","passport_hash":"{phash}","action_id":"read_note"}}"#))).await;
        assert!(eval_killed.contains("TERMINATE"), "{eval_killed}");
        let _ = send_http(addr, "POST", &format!("/api/v1/gov/runtime/kill-switch/{ks_id}/lift"), None).await;

        // 3. NISPass incident parallel clocks + first aid (auto_submitted == false)
        let inc_raw = send_http(addr, "POST", "/api/v1/gov/incidents", Some(&format!(r#"{{"system_id":"{sys_id}","severity":"SEV1","summary":"Accidental upload","incident_type":"accidental_upload_first_aid","nis2_immediate_phone_required":true,"nis2_in_scope":true,"cra_in_scope":true,"dora_in_scope":true,"gdpr_affected":true,"ai_act_high_risk":true}}"#))).await;
        assert!(inc_raw.starts_with("HTTP/1.1 201"), "{inc_raw}");
        let inc = parse_json(&inc_raw);
        assert_eq!(inc["item"]["auto_submitted"], false);
        assert!(inc["item"]["nis2_24h_due_at"].is_string());
        assert!(inc["item"]["cra_early_warning_24h_due_at"].is_string());
        assert!(inc["item"]["gdpr_72h_due_at"].is_string());
        assert!(inc["item"]["ai_act_art73_due_at"].is_string());
        assert!(inc["item"]["dora_notification_due_at"].is_string());
        assert_eq!(inc["item"]["first_aid_checklist"].as_array().unwrap().len(), 6);

        // 4. ISOPass SoA auto-seed + read-only auditor room
        let soa_raw = send_http(addr, "GET", "/api/v1/gov/iso/soa", None).await;
        assert!(soa_raw.starts_with("HTTP/1.1 200") && parse_json(&soa_raw)["items"].as_array().unwrap().len() > 10);
        let ar_raw = send_http(addr, "POST", "/api/v1/gov/iso/auditor-room", Some(r#"{"title":"Q4 Audit","expires_days":7}"#)).await;
        assert!(ar_raw.starts_with("HTTP/1.1 201") && parse_json(&ar_raw)["read_only"] == true);

        // 5. PrivacyPass DSAR 7-surface cascade + re-id test
        let dsar_raw = send_http(addr, "POST", "/api/v1/gov/privacy/dsar", Some(r#"{"request_type":"erasure_art17","requester_ref":"alice@example.com"}"#)).await;
        let dsar_id = parse_json(&dsar_raw)["item"]["dsar_id"].as_str().unwrap().to_string();
        let casc_raw = send_http(addr, "POST", &format!("/api/v1/gov/privacy/dsar/{dsar_id}/verify-cascade"), None).await;
        assert_eq!(parse_json(&casc_raw)["item"]["propagation_verified"].as_object().unwrap().len(), 7);
        let reid_raw = send_http(addr, "POST", "/api/v1/gov/privacy/reid-test", Some(r#"{"quasi_identifiers":["zip","age"],"target_k":3,"rows":[{"zip":"1011","age":"30"},{"zip":"1012","age":"41"}]}"#)).await;
        assert_eq!(parse_json(&reid_raw)["risk_level"], "HIGH");

        // 6. LegalPass Art. 4 literacy + Art. 5(1)(f) commercial check
        let lit_raw = send_http(addr, "POST", "/api/v1/gov/literacy", Some(r#"{"user_id":"istvan","answers":{"s1_shadow_pii":"no_red_stop","s2_art50_mark":"yes_mandatory","s3_c2pa_keep":"never_keep_whitelist","s4_rag_hr":"no_hard_block","s5_a5_prohibited":"hard_stop","s6_upload_first_aid":"no_human_only"}}"#)).await;
        assert_eq!(parse_json(&lit_raw)["item"]["passed"], true);
        let cc_raw = send_http(addr, "POST", "/api/v1/gov/legal/commercial-check", Some(r#"{"text":"Ready/Willing/Able érzelemfelismerés"}"#)).await;
        assert_eq!(parse_json(&cc_raw)["gate_tag"], "gate:red_stop");

        // 7. Control Tower Shadow AI Mt. 11/A. § -> HTTP 403 gov_mt11a_required
        let _ = send_http(addr, "POST", "/api/v1/gov/shadow-ai", Some(r#"{"tool_domain":"chat.openai.com","mt_11a_notice_verified":false}"#)).await;
        let sai_ind = send_http(addr, "GET", "/api/v1/gov/shadow-ai?aggregation_mode=INDIVIDUAL", None).await;
        assert!(sai_ind.starts_with("HTTP/1.1 403"), "{sai_ind}");
        assert!(sai_ind.contains("gov_mt11a_required"), "{sai_ind}");
        let sai_agg = send_http(addr, "GET", "/api/v1/gov/shadow-ai", None).await;
        assert!(sai_agg.starts_with("HTTP/1.1 200") && sai_agg.contains("AGGREGATED_ANONYMIZED"));

        // 8. Board Pack JSON + Value Scorecard + Vendor Impact Graph + Sync Delta
        let bp_raw = send_http(addr, "POST", "/api/v1/gov/reports/board-pack", Some(r#"{"pack_type":"u27_sme","format":"json"}"#)).await;
        assert!(bp_raw.starts_with("HTTP/1.1 201") && bp_raw.contains("cross_matrix"));
        let sc_raw = send_http(addr, "POST", "/api/v1/gov/value-scorecards", Some(&format!(r#"{{"system_id":"{sys_id}","period_label":"2026-Q4","p_factor":2.0,"a_factor":3.0,"q_factor":1.0,"r_factor":1.0,"c_cost":1.5,"hours_saved_estimate":20,"realized_cash_eur":0}}"#))).await;
        assert_eq!(parse_json(&sc_raw)["item"]["value_score"], 4.5);
        let ig_raw = send_http(addr, "GET", "/api/v1/gov/vendors/Anthropic/impact-graph", None).await;
        assert!(ig_raw.contains("Support Copilot"), "{ig_raw}");
        let sync_raw = send_http(addr, "POST", "/api/v1/gov/sync/push", None).await;
        assert!(sync_raw.contains("metadata_only") && sync_raw.contains("\"raw_prompts_included\":false"));

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
