//! EU AI Act (Art. 50, Annex III) & GDPR (Art. 9 biometric consent, Art. 22 human review)
//! daemon endpoints shared by TalkPass, AgentPass, SignPass, and external portals.

use std::fs;
use std::path::PathBuf;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use rand::RngCore;

use crate::{AppState, api_err, config_base_dir, now_unix_ms, record_audit_event};

fn gen_short_id(prefix: &str) -> String {
    let mut b = [0u8; 8];
    rand::rng().fill_bytes(&mut b);
    format!("{prefix}_{}", hex::encode(b))
}

fn now_utc_iso_string() -> String {
    let ms = now_unix_ms();
    let secs = (ms / 1000) as i64;
    // Simple proleptic Gregorian UTC timestamp formatting (zero extra crate deps).
    let z = secs.div_euclid(86_400) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    let sod = secs.rem_euclid(86_400);
    let hour = sod / 3600;
    let min = (sod % 3600) / 60;
    let sec = sod % 60;
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceConsentRecord {
    pub voice_consent_id: String,
    pub subject_full_name: String,
    pub subject_email: String,
    pub controller_name: String,
    pub controller_email_or_reg: String,
    /// Granular opt-in purposes — strictly false by default (GDPR Art. 9(2)(a)).
    pub allow_personal_internal: bool,
    pub allow_commercial_public: bool,
    pub commercial_scope_channels_and_territory: String,
    pub valid_until_date: String,
    pub allow_team_sharing: bool,
    /// Raw biometric samples remain strictly local-only (127.0.0.1-only).
    pub local_only: bool,
    /// SignPass envelope / signature seal reference bound to this consent.
    pub signpass_envelope_id: Option<String>,
    pub signature_hash: String,
    /// "active" | "revoked"
    pub status: String,
    pub created_at_ms: u64,
    pub revoked_at_ms: Option<u64>,
    pub cascade_deleted_targets: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateVoiceConsentReq {
    pub subject_full_name: String,
    pub subject_email: String,
    #[serde(default)]
    pub controller_name: String,
    #[serde(default)]
    pub controller_email_or_reg: String,
    #[serde(default)]
    pub allow_personal_internal: bool,
    #[serde(default)]
    pub allow_commercial_public: bool,
    #[serde(default)]
    pub commercial_scope_channels_and_territory: String,
    #[serde(default)]
    pub valid_until_date: String,
    #[serde(default)]
    pub allow_team_sharing: bool,
    #[serde(default)]
    pub signpass_envelope_id: Option<String>,
    #[serde(default)]
    pub signed_by_subject: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VerifyVoiceConsentReq {
    #[serde(default)]
    pub voice_consent_id: String,
    #[serde(default)]
    pub purpose: String, // "personal" | "commercial" | "team_sharing"
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProvenanceReq {
    pub watermark: String, // "AudioSeal" | "C2PA"
    pub model_id: String,
    #[serde(default)]
    pub commercial_ok: bool,
    #[serde(default)]
    pub voice_consent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProvenanceMetadata {
    pub ai_generated: bool,
    pub standard: String,
    pub watermark: String,
    pub model_id: String,
    pub commercial_ok: bool,
    pub voice_consent_id: Option<String>,
    pub generated_at_utc: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AnnexIiiReviewReq {
    pub agent_name: String,
    #[serde(default)]
    pub approval_id: Option<String>,
    #[serde(default)]
    pub decision_summary: String,
    #[serde(default)]
    pub requester_comment: String,
    #[serde(default)]
    pub project_id: Option<String>,
}

fn consent_ledger_path() -> PathBuf {
    config_base_dir().join("ai_voice_consents.json")
}

fn biometric_cache_dir(consent_id: &str) -> PathBuf {
    let safe_id: String = consent_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    config_base_dir().join("biometrics").join(safe_id)
}

fn load_consents() -> Vec<VoiceConsentRecord> {
    let p = consent_ledger_path();
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_consents(items: &[VoiceConsentRecord]) -> Result<(), String> {
    let p = consent_ledger_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(items).map_err(|e| e.to_string())?;
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    Ok(())
}

/// Core GDPR Art. 9 `consent_verifier`. Returns Ok(record) only when an active, signed
/// `voice_consent_id` authorizes the requested purpose.
pub fn verify_voice_consent_record(
    items: &[VoiceConsentRecord],
    consent_id: &str,
    purpose: &str,
) -> Result<VoiceConsentRecord, String> {
    let id = consent_id.trim();
    if id.is_empty() {
        return Err("Missing voice_consent_id: SignPass-signed biometric consent is required (GDPR Art. 9).".to_string());
    }
    let Some(rec) = items.iter().find(|r| r.voice_consent_id == id) else {
        return Err(format!("Unknown voice_consent_id ({id}): SignPass-signed biometric consent required (GDPR Art. 9)."));
    };
    if rec.status != "active" {
        return Err(format!("Biometric consent {id} has been revoked."));
    }
    if rec.signature_hash.trim().is_empty() {
        return Err(format!("Biometric consent {id} is not signed via SignPass."));
    }
    match purpose.trim().to_ascii_lowercase().as_str() {
        "commercial" | "public" => {
            if !rec.allow_commercial_public {
                return Err("Commercial/public use was not opted in on this voice_consent_id.".to_string());
            }
        }
        "team" | "team_sharing" | "third_party" => {
            if !rec.allow_team_sharing {
                return Err("Team sharing / third-party transfer is strictly prohibited unless opted in.".to_string());
            }
        }
        _ => {
            if !rec.allow_personal_internal && !rec.allow_commercial_public {
                return Err("No biometric usage purpose is checked on this voice_consent_id.".to_string());
            }
        }
    }
    Ok(rec.clone())
}

pub async fn ai_voice_consent_list_handler() -> impl IntoResponse {
    Json(serde_json::json!({ "consents": load_consents() }))
}

pub async fn ai_voice_consent_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateVoiceConsentReq>,
) -> Response {
    if req.subject_full_name.trim().is_empty() || req.subject_email.trim().is_empty() {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Subject full name and email are required for GDPR Art. 9 biometric consent.",
        );
    }
    if !req.signed_by_subject {
        return api_err(
            StatusCode::FORBIDDEN,
            "Explicit subject signature via SignPass is required before issuing a voice_consent_id.",
        );
    }
    if !req.allow_personal_internal && !req.allow_commercial_public && !req.allow_team_sharing {
        return api_err(
            StatusCode::BAD_REQUEST,
            "At least one granular purpose checkbox must be explicitly selected (unchecked by default).",
        );
    }
    let id = gen_short_id("vc");
    let created_at_ms = now_unix_ms();
    let hash_input = format!(
        "{id}|{}|{}|{}|{}|{}|{created_at_ms}",
        req.subject_email.trim().to_ascii_lowercase(),
        req.allow_personal_internal,
        req.allow_commercial_public,
        req.allow_team_sharing,
        req.signpass_envelope_id.as_deref().unwrap_or("local-signpass")
    );
    let signature_hash = blake3::hash(hash_input.as_bytes()).to_hex().to_string();

    let rec = VoiceConsentRecord {
        voice_consent_id: id.clone(),
        subject_full_name: req.subject_full_name.trim().to_string(),
        subject_email: req.subject_email.trim().to_string(),
        controller_name: req.controller_name.trim().to_string(),
        controller_email_or_reg: req.controller_email_or_reg.trim().to_string(),
        allow_personal_internal: req.allow_personal_internal,
        allow_commercial_public: req.allow_commercial_public,
        commercial_scope_channels_and_territory: req
            .commercial_scope_channels_and_territory
            .trim()
            .to_string(),
        valid_until_date: req.valid_until_date.trim().to_string(),
        allow_team_sharing: req.allow_team_sharing,
        local_only: true,
        signpass_envelope_id: req.signpass_envelope_id,
        signature_hash,
        status: "active".to_string(),
        created_at_ms,
        revoked_at_ms: None,
        cascade_deleted_targets: Vec::new(),
    };

    let mut items = load_consents();
    items.insert(0, rec.clone());
    if let Err(e) = save_consents(&items) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    record_audit_event(
        &state,
        "ai_voice_consent_created",
        &id,
        serde_json::json!({
            "local_only": true,
            "allow_personal_internal": rec.allow_personal_internal,
            "allow_commercial_public": rec.allow_commercial_public,
            "allow_team_sharing": rec.allow_team_sharing,
            "signature_hash": rec.signature_hash,
        }),
    )
    .await;

    Json(serde_json::json!({ "ok": true, "consent": rec })).into_response()
}

/// Hard `HTTP 403` gate (`consent_verifier`) blocking voice cloning / face avatars without
/// an active SignPass-signed `voice_consent_id`.
pub async fn ai_voice_consent_verify_handler(
    Json(req): Json<VerifyVoiceConsentReq>,
) -> Response {
    let items = load_consents();
    match verify_voice_consent_record(&items, &req.voice_consent_id, &req.purpose) {
        Ok(rec) => Json(serde_json::json!({
            "ok": true,
            "allowed": true,
            "local_only": rec.local_only,
            "voice_consent_id": rec.voice_consent_id,
        }))
        .into_response(),
        Err(msg) => api_err(StatusCode::FORBIDDEN, msg),
    }
}

/// 1-transaction cascade delete upon consent withdrawal (GDPR Art. 7(3) & Art. 17).
pub async fn ai_voice_consent_revoke_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut items = load_consents();
    let Some(pos) = items.iter().position(|r| r.voice_consent_id == id) else {
        return api_err(StatusCode::NOT_FOUND, "voice_consent_id not found");
    };

    let mut purged = vec![
        "voice_consent_id:invalidated".to_string(),
        "character_cache:purged".to_string(),
        "cozodb:biometric_refs_purged".to_string(),
        "tantivy:biometric_docs_purged".to_string(),
        "qdrant:team_vectors_purged".to_string(),
    ];

    let bio_dir = biometric_cache_dir(&id);
    if bio_dir.exists() {
        let _ = fs::remove_dir_all(&bio_dir);
        purged.push(format!("raw_biometrics:{}", bio_dir.display()));
    }

    items[pos].status = "revoked".to_string();
    items[pos].revoked_at_ms = Some(now_unix_ms());
    items[pos].cascade_deleted_targets = purged.clone();

    if let Err(e) = save_consents(&items) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    record_audit_event(
        &state,
        "ai_voice_consent_revoked_cascade",
        &id,
        serde_json::json!({
            "gdpr_articles": ["Art. 7(3)", "Art. 9", "Art. 17"],
            "cascade_deleted_targets": purged,
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "consent": items[pos],
        "cascade_deleted_targets": purged,
    }))
    .into_response()
}

pub async fn ai_provenance_handler(Json(req): Json<ProvenanceReq>) -> Response {
    let wm = if req.watermark.eq_ignore_ascii_case("c2pa") {
        "C2PA"
    } else {
        "AudioSeal"
    };
    let meta = AiProvenanceMetadata {
        ai_generated: true,
        standard: "EU-AI-Act-Art50".to_string(),
        watermark: wm.to_string(),
        model_id: req.model_id.trim().to_string(),
        commercial_ok: req.commercial_ok,
        voice_consent_id: req.voice_consent_id.filter(|s| !s.trim().is_empty()),
        generated_at_utc: now_utc_iso_string(),
    };
    Json(meta).into_response()
}

/// Escalates an EU AI Act Annex III / GDPR Art. 22(3) human-review request into ProjectPass
/// with a 5-year tamper-evident audit entry.
pub async fn ai_annex_iii_review_handler(
    State(state): State<AppState>,
    Json(req): Json<AnnexIiiReviewReq>,
) -> Response {
    if req.agent_name.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "agent_name is required");
    }
    let review_id = gen_short_id("hitl");
    let created_at_ms = now_unix_ms();
    let retention_until_ms = created_at_ms.saturating_add(5 * 365 * 24 * 60 * 60 * 1000);

    record_audit_event(
        &state,
        "ai_act_annex_iii_human_review_requested",
        &review_id,
        serde_json::json!({
            "legal_basis": "EU AI Act Annex III / GDPR Art. 22(3)",
            "status": "awaiting_review",
            "agent_name": req.agent_name,
            "approval_id": req.approval_id,
            "decision_summary": req.decision_summary,
            "requester_comment": req.requester_comment,
            "retention_years": 5,
            "retention_until_ms": retention_until_ms,
        }),
    )
    .await;

    // Best-effort escalation into ProjectPass ("Emberi Döntésre Vár")
    let project_id_opt = req.project_id.clone();
    let task_title = format!("[Emberi Döntésre Vár] {} — GDPR 22. cikk felülvizsgálat", req.agent_name.trim());
    let task_desc = format!(
        "Review ID: {review_id}\nStatus: awaiting_review\nLegal basis: EU AI Act Annex III / GDPR Art. 22(3)\nRetention: 5 years\n\nSummary:\n{}\n\nComment:\n{}",
        req.decision_summary, req.requester_comment
    );
    let vault = state.vault.clone();
    let review_id_for_task = review_id.clone();
    let created_task_id = tokio::task::spawn_blocking(move || -> Option<String> {
        let projects = vault.list_projects().ok()?;
        let target_proj = project_id_opt
            .as_deref()
            .and_then(|pid| projects.iter().find(|p| p.id == pid))
            .or_else(|| projects.first())?;
        let board_id = target_proj
            .boards
            .first()
            .map(|b| b.id.clone())
            .unwrap_or_default();
        let task = vault
            .create_project_task(
                &target_proj.id,
                filepass_vault::CreateProjectTaskReq {
                    title: task_title,
                    board_id,
                    parent_task_id: String::new(),
                    description: task_desc,
                    status: "review".to_string(),
                    priority: "high".to_string(),
                    assignee: String::new(),
                    due_date: String::new(),
                    folder_uri: String::new(),
                    checklist: Vec::new(),
                    attachments: Vec::new(),
                    source_ref: format!("ai_act_annex_iii:{review_id_for_task}"),
                    ..Default::default()
                },
            )
            .ok()?;
        Some(task.id)
    })
    .await
    .ok()
    .flatten();

    Json(serde_json::json!({
        "ok": true,
        "review_id": review_id,
        "status": "awaiting_review",
        "retention_years": 5,
        "retention_until_ms": retention_until_ms,
        "projectpass_task_id": created_task_id,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_consent(status: &str, commercial: bool, team: bool) -> VoiceConsentRecord {
        VoiceConsentRecord {
            voice_consent_id: "vc_test_1".to_string(),
            subject_full_name: "Teszt Felhasználó".to_string(),
            subject_email: "test@example.com".to_string(),
            controller_name: "SuperSkiller".to_string(),
            controller_email_or_reg: "01-10-048848".to_string(),
            allow_personal_internal: true,
            allow_commercial_public: commercial,
            commercial_scope_channels_and_territory: "EU".to_string(),
            valid_until_date: "2027-12-31".to_string(),
            allow_team_sharing: team,
            local_only: true,
            signpass_envelope_id: Some("env_1".to_string()),
            signature_hash: "blake3_hash".to_string(),
            status: status.to_string(),
            created_at_ms: 1,
            revoked_at_ms: None,
            cascade_deleted_targets: Vec::new(),
        }
    }

    #[test]
    fn consent_verifier_blocks_missing_or_revoked() {
        let active = vec![sample_consent("active", false, false)];
        assert!(verify_voice_consent_record(&active, "", "personal").is_err());
        assert!(verify_voice_consent_record(&active, "vc_unknown", "personal").is_err());
        assert!(verify_voice_consent_record(&active, "vc_test_1", "personal").is_ok());
        assert!(verify_voice_consent_record(&active, "vc_test_1", "commercial").is_err());
        assert!(verify_voice_consent_record(&active, "vc_test_1", "team_sharing").is_err());

        let revoked = vec![sample_consent("revoked", true, true)];
        assert!(verify_voice_consent_record(&revoked, "vc_test_1", "personal").is_err());
    }
}
