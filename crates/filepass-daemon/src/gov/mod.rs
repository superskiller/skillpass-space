//! SkillPass Compliance & Governance Suite REST API (`/api/v1/gov/*`, v2.49.0).
//!
//! Aligns with `contracts/govpass/govpass-openapi-v3.1.yaml` and enforces:
//! - RFC 7807 Problem Details responses (`https://aibos.space/errors/<slug>`)
//! - Pure-Rust metadata scrubbing with mandatory C2PA / AudioSeal / Art. 50 whitelist
//! - Canonical AGENT-GOV 360 v4.1 invariants (`R0` = Elhanyagolható, `A5` & `prohibited` HARD STOP)

pub mod legal_kisokos;
pub mod passport;
pub mod rdpa;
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
            get(gov_red_bin_list_handler).post(gov_red_bin_create_handler),
        )
        // LegalPass Kisokos Core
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

fn default_safety_anomaly() -> String { "safety_anomaly".to_string() }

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
            record_audit_event(&state, "gov_red_bin_quarantined", &item.red_bin_id, json!({ "session_id": item.session_id, "allow_training_use": false })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response()
        }
        Ok(Err(e)) => gov_problem(StatusCode::UNPROCESSABLE_ENTITY, "gov_red_bin_error", "Red Bin quarantine failed", format!("{e:#}")),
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
}
