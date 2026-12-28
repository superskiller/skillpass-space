//! Dynamic Companion Module Manager (`P3`, `SPEC-COMPANION-PLATFORM-V1` `v1.1-approved`).
//!
//! Enforces:
//! - Dynamic catalog cache (`~/.config/skillpass/module-catalog.cache.json`, `0o600` at creation)
//!   with fallback to the built-in 10-app catalog (`bizdevpass` & `govpass` included).
//! - **`SP_STORE_BUILD` (`Apple 3.1.1` / `MSG-20261228-020-APP`):**
//!   - NEVER advertises uninstalled paid modules, prices, external download URLs, or "buy on web" copy.
//!   - `download-ticket` and `install` return **`HTTP 403 SP_STORE_BUILD_FORBIDDEN`**.
//! - **Cryptographic Verification (`Direct Build` only):**
//!   - Local `SHA-256` + `Ed25519` (`ed25519-dalek`) verification before installing.
//!   - On ANY signature/hash mismatch, the temp file is **immediately deleted** and `HTTP 422` is returned.
//! - **Entitlement Assertion (`7-day` offline grace + `revocation_epoch`):**
//!   - Online revocation (`status == "revoked"` or `epoch < min_revocation_epoch`) blocks launch immediately.
//!   - **Anti-lock-in (`MSG-20261228-020-APP`):** revocation/expiry NEVER deletes user local files!

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::companion_shell::{atomic_write_json, shell_config_dir};
use crate::{AppState, api_err, is_store_managed_build, local_machine_label, record_audit_event};

pub const OFFLINE_GRACE_SECONDS: u64 = 7 * 24 * 60 * 60; // 7 days
const CATALOG_CACHE_FILE: &str = "module-catalog.cache.json";

fn now_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleCatalogEntryDto {
    pub slug: String,
    pub app_id: String,
    pub name: String,
    pub tagline_hu: String,
    pub tagline_en: String,
    pub vendor: String,
    pub latest_version: String,
    pub min_shell_version: String,
    pub installed: bool,
    pub entitled: bool,
    pub status: String, // active | suspended | revoked | expired | available
    pub revocation_epoch: u64,
    #[serde(default)]
    pub local_files_preserved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModuleCatalogCache {
    pub version: String,
    pub updated_at_sec: u64,
    pub items: Vec<ModuleCatalogEntryDto>,
}

fn catalog_cache_path(base: &Path) -> PathBuf {
    base.join(CATALOG_CACHE_FILE)
}

pub fn load_catalog_cache(base: &Path) -> Option<ModuleCatalogCache> {
    let raw = fs::read(catalog_cache_path(base)).ok()?;
    serde_json::from_slice(&raw).ok()
}

pub fn builtin_ten_modules(base: &Path) -> Vec<ModuleCatalogEntryDto> {
    let suite_dir = base.join("suite-apps");
    let entries: &[(&str, &str, &str, &str, &str)] = &[
        ("everengine", "space.skillpass.everengine", "EverEngine AI Creative Agency", "5-fázisú Lean Marketing OS & AI OS", "5-Phase Lean Marketing OS & AI OS"),
        ("vpe-studio", "space.skillpass.vpe", "VPE Studio", "Videó perszonalizáció & Signage", "Video Personalization & Signage"),
        ("sqe", "space.skillpass.sqe", "SQE (Squeezy Engine)", "Ügyfélépítési folyamat & MCP szervező", "Customer Acquisition Engine & MCP"),
        ("cjm-guru", "space.skillpass.cjm", "CJM.Guru", "Ügyfélút, scoring & szimulátor", "Customer Journey, Scoring & Simulator"),
        ("cmn-studio", "space.skillpass.cmn", "CMN Studio", "Hirdetési hálózat, kredit & audit", "Ad Network, Credits & Audit"),
        ("aisentinel", "space.skillpass.aisentinel", "AI Sentinel", "Biztonság, AIOps, patch & audit", "Security, AIOps, Patch & Audit"),
        ("smm", "space.skillpass.squeezy.smm", "SMM", "Social Media naptár, inbox & hirdetések", "Social Media Calendar, Inbox & Ads"),
        ("aibuilder", "space.skillpass.aibuilder", "AI Builder Studio", "Tiszta kódú weboldalkészítő & MCP", "Clean-Code Web Builder & MCP"),
        ("bizdevpass", "space.skillpass.bizdev", "AI BizDevPass", "Vezetői irányítópult & 60 eszköz (L-MOD-3)", "Executive Command Center & 60 tools (L-MOD-3)"),
        ("govpass", "space.skillpass.govpass", "GovernancePass", "AI Governance, NIS2, ISO & AI-Érettség", "AI Governance, NIS2, ISO & AI Readiness"),
    ];
    entries
        .iter()
        .map(|(slug, app_id, name, th, te)| {
            let installed = suite_dir.join(format!("{slug}.json")).exists();
            ModuleCatalogEntryDto {
                slug: (*slug).into(),
                app_id: (*app_id).into(),
                name: (*name).into(),
                tagline_hu: (*th).into(),
                tagline_en: (*te).into(),
                vendor: "SuperSkiller.com ZRt.".into(),
                latest_version: "0.1.0".into(),
                min_shell_version: "2.57.0".into(),
                installed,
                entitled: installed,
                status: if installed { "active".into() } else { "available".into() },
                revocation_epoch: 1,
                local_files_preserved: true,
            }
        })
        .collect()
}

/// Filters catalog entries for `SP_STORE_BUILD` (Apple 3.1.1 anti-steering):
/// uninstalled paid/closed modules are NEVER advertised in Store builds!
pub fn filter_catalog_for_build(
    items: Vec<ModuleCatalogEntryDto>,
    store_build: bool,
) -> Vec<ModuleCatalogEntryDto> {
    if !store_build {
        return items;
    }
    items
        .into_iter()
        .filter(|m| m.installed || m.entitled)
        .collect()
}

/// Verifies `SHA-256` AND `Ed25519` signature of a downloaded artifact.
/// Always deletes `artifact_path` on ANY verification failure!
pub fn verify_artifact_or_delete(
    artifact_path: &Path,
    expected_sha256_hex: &str,
    ed25519_pubkey_b64: &str,
    ed25519_sig_b64: &str,
) -> Result<(), String> {
    let cleanup = || {
        let _ = fs::remove_file(artifact_path);
    };
    let bytes = match fs::read(artifact_path) {
        Ok(b) => b,
        Err(e) => {
            cleanup();
            return Err(format!("Read artifact failed: {e}"));
        }
    };
    let digest = Sha256::digest(&bytes);
    let actual_hex = hex::encode(digest);
    if !constant_time_eq::constant_time_eq(
        actual_hex.to_ascii_lowercase().as_bytes(),
        expected_sha256_hex.trim().to_ascii_lowercase().as_bytes(),
    ) {
        cleanup();
        return Err("SIGNATURE_VERIFICATION_FAILED: SHA-256 mismatch (artifact deleted)".into());
    }
    let pk_bytes = match B64.decode(ed25519_pubkey_b64.trim()) {
        Ok(b) if b.len() == 32 => {
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&b);
            arr
        }
        _ => {
            cleanup();
            return Err("SIGNATURE_VERIFICATION_FAILED: invalid Ed25519 public key (artifact deleted)".into());
        }
    };
    let sig_bytes = match B64.decode(ed25519_sig_b64.trim()) {
        Ok(b) if b.len() == 64 => {
            let mut arr = [0u8; 64];
            arr.copy_from_slice(&b);
            arr
        }
        _ => {
            cleanup();
            return Err("SIGNATURE_VERIFICATION_FAILED: invalid Ed25519 signature bytes (artifact deleted)".into());
        }
    };
    let vk = match VerifyingKey::from_bytes(&pk_bytes) {
        Ok(k) => k,
        Err(_) => {
            cleanup();
            return Err("SIGNATURE_VERIFICATION_FAILED: malformed verifying key (artifact deleted)".into());
        }
    };
    let sig = Signature::from_bytes(&sig_bytes);
    if vk.verify(&bytes, &sig).is_err() {
        cleanup();
        return Err("SIGNATURE_VERIFICATION_FAILED: Ed25519 signature invalid (artifact deleted)".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntitlementAssertionPayload {
    pub slug: String,
    pub device_id: String,
    pub status: String, // active | revoked | suspended | expired
    pub revocation_epoch: u64,
    pub issued_at_sec: u64,
}

/// Verifies signed `Ed25519` entitlement assertion with:
/// - `device_id` binding
/// - Immediate block on `status == "revoked"` or `epoch < min_revocation_epoch`
/// - **`7-day` offline grace window**
/// - Anti-lock-in: never deletes local user files on failure!
pub fn verify_entitlement_assertion(
    payload_json: &[u8],
    sig_b64: &str,
    pubkey_b64: &str,
    expected_device_id: &str,
    min_revocation_epoch: u64,
    current_sec: u64,
) -> Result<EntitlementAssertionPayload, String> {
    let pk_raw = B64
        .decode(pubkey_b64.trim())
        .map_err(|_| "ENTITLEMENT_INVALID: bad pubkey".to_string())?;
    let pk_arr: [u8; 32] = pk_raw
        .try_into()
        .map_err(|_| "ENTITLEMENT_INVALID: pubkey length".to_string())?;
    let vk = VerifyingKey::from_bytes(&pk_arr)
        .map_err(|_| "ENTITLEMENT_INVALID: pubkey decode".to_string())?;
    let sig_raw = B64
        .decode(sig_b64.trim())
        .map_err(|_| "ENTITLEMENT_INVALID: bad sig".to_string())?;
    let sig_arr: [u8; 64] = sig_raw
        .try_into()
        .map_err(|_| "ENTITLEMENT_INVALID: sig length".to_string())?;
    let sig = Signature::from_bytes(&sig_arr);
    vk.verify(payload_json, &sig)
        .map_err(|_| "ENTITLEMENT_INVALID: Ed25519 verification failed".to_string())?;

    let payload: EntitlementAssertionPayload = serde_json::from_slice(payload_json)
        .map_err(|e| format!("ENTITLEMENT_INVALID: json error {e}"))?;
    if !expected_device_id.is_empty() && payload.device_id != expected_device_id {
        return Err("ENTITLEMENT_REVOKED: device_id mismatch (local files preserved)".into());
    }
    if payload.status != "active" {
        return Err(format!(
            "ENTITLEMENT_REVOKED: status={} (local files preserved)",
            payload.status
        ));
    }
    if payload.revocation_epoch < min_revocation_epoch {
        return Err("ENTITLEMENT_REVOKED: outdated revocation_epoch (local files preserved)".into());
    }
    if current_sec.saturating_sub(payload.issued_at_sec) > OFFLINE_GRACE_SECONDS {
        return Err(
            "ENTITLEMENT_EXPIRED: 7-day offline grace exceeded; reconnect SkillPass.ID (local files preserved)"
                .into(),
        );
    }
    Ok(payload)
}

pub async fn modules_entitlements_handler(State(state): State<AppState>) -> Response {
    let base = shell_config_dir();
    let store_build = is_store_managed_build();
    let cached = load_catalog_cache(&base);
    let mut items = cached
        .as_ref()
        .map(|c| c.items.clone())
        .unwrap_or_else(|| builtin_ten_modules(&base));
    let mut source = if cached.is_some() { "cache_0600" } else { "builtin_fallback" };

    // Refresh from SkillPass.ID when authenticated online (best-effort, non-blocking)
    let auth_st = state.auth.status().await;
    if auth_st.authenticated {
        if let Ok(tok) = state.auth.access_token().await {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .build();
            if let Ok(c) = client {
                if let Ok(resp) = c
                    .get("https://skillpass.id/api/v1/modules/entitlements")
                    .bearer_auth(tok.as_str())
                    .send()
                    .await
                    && resp.status().is_success()
                    && let Ok(body_bytes) = resp.bytes().await
                    && let Ok(remote) = serde_json::from_slice::<ModuleCatalogCache>(&body_bytes)
                    && !remote.items.is_empty()
                {
                    let _ = atomic_write_json(&catalog_cache_path(&base), &remote);
                    items = remote.items;
                    source = "skillpass_id_live";
                }
            }
        }
    }

    let filtered = filter_catalog_for_build(items, store_build);
    Json(json!({
        "is_store_managed_build": store_build,
        "source": source,
        "offline_grace_days": 7,
        "anti_lock_in": true,
        "items": filtered,
    }))
    .into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct DownloadTicketReq {
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub arch: String,
    #[serde(default)]
    pub current_version: String,
}

pub async fn module_download_ticket_handler(
    State(state): State<AppState>,
    AxumPath(slug): AxumPath<String>,
    Json(req): Json<DownloadTicketReq>,
) -> Response {
    if is_store_managed_build() {
        return api_err(
            StatusCode::FORBIDDEN,
            "SP_STORE_BUILD_FORBIDDEN: binary downloads are disabled in Store-managed builds.",
        );
    }
    let tok = match state.auth.access_token().await {
        Ok(t) => t,
        Err(_) => {
            return api_err(
                StatusCode::UNAUTHORIZED,
                "SkillPass.ID sign-in required for module download ticket.",
            );
        }
    };
    let device_id = local_machine_label();
    let url = format!(
        "https://skillpass.id/api/v1/modules/{}/download-ticket",
        slug.trim()
    );
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };
    let req_body = serde_json::to_vec(&json!({
        "os": if req.os.is_empty() { std::env::consts::OS } else { &req.os },
        "arch": if req.arch.is_empty() { std::env::consts::ARCH } else { &req.arch },
        "device_id": device_id,
        "current_version": req.current_version,
    }))
    .unwrap_or_default();
    match client
        .post(&url)
        .bearer_auth(tok.as_str())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(req_body)
        .send()
        .await
    {
        Ok(r) => {
            let st = StatusCode::from_u16(r.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let raw = r.bytes().await.unwrap_or_default();
            let body = serde_json::from_slice::<serde_json::Value>(&raw).unwrap_or_else(|_| json!({}));
            (st, Json(body)).into_response()
        }
        Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("Upstream ticket error: {e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct InstallModuleReq {
    pub artifact_b64: String,
    pub sha256_hex: String,
    pub ed25519_pubkey_b64: String,
    pub ed25519_sig_b64: String,
    #[serde(default = "default_ver")]
    pub version: String,
}

fn default_ver() -> String { "0.1.0".to_string() }

pub async fn module_install_handler(
    State(state): State<AppState>,
    AxumPath(slug): AxumPath<String>,
    Json(req): Json<InstallModuleReq>,
) -> Response {
    if is_store_managed_build() {
        return api_err(
            StatusCode::FORBIDDEN,
            "SP_STORE_BUILD_FORBIDDEN: module installation is disabled in Store-managed builds.",
        );
    }
    let clean_slug = slug.trim().to_ascii_lowercase();
    if clean_slug.is_empty() || clean_slug.contains('/') || clean_slug.contains("..") {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, "Invalid module slug.");
    }
    let bytes = match B64.decode(req.artifact_b64.trim()) {
        Ok(b) => b,
        Err(_) => return api_err(StatusCode::UNPROCESSABLE_ENTITY, "Invalid artifact_b64."),
    };
    let base = shell_config_dir();
    let tmp_dir = base.join("staging-modules");
    let _ = fs::create_dir_all(&tmp_dir);
    let tmp_path = tmp_dir.join(format!("{clean_slug}-{}.bin.tmp", now_sec()));
    if let Err(e) = fs::write(&tmp_path, &bytes) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("Staging write error: {e}"));
    }
    if let Err(err) = verify_artifact_or_delete(
        &tmp_path,
        &req.sha256_hex,
        &req.ed25519_pubkey_b64,
        &req.ed25519_sig_b64,
    ) {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, err);
    }
    let _ = fs::remove_file(&tmp_path);

    let reg_path = base.join("suite-apps").join(format!("{clean_slug}.json"));
    let entry = json!({
        "slug": clean_slug,
        "version": req.version,
        "sha256": req.sha256_hex,
        "verified_ed25519": true,
        "updated_at_ms": now_sec() * 1000,
    });
    if let Err(e) = atomic_write_json(&reg_path, &entry) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    record_audit_event(&state, "module_installed_verified", &clean_slug, json!({ "version": req.version })).await;
    (StatusCode::CREATED, Json(json!({ "ok": true, "slug": clean_slug, "verified_ed25519": true }))).into_response()
}

#[derive(Debug, Deserialize)]
pub struct VerifyLaunchReq {
    pub payload_json: String,
    pub ed25519_sig_b64: String,
    pub ed25519_pubkey_b64: String,
    #[serde(default)]
    pub device_id: String,
    #[serde(default = "default_epoch")]
    pub min_revocation_epoch: u64,
}

fn default_epoch() -> u64 { 1 }

pub async fn module_verify_launch_handler(
    AxumPath(slug): AxumPath<String>,
    Json(req): Json<VerifyLaunchReq>,
) -> Response {
    match verify_entitlement_assertion(
        req.payload_json.as_bytes(),
        &req.ed25519_sig_b64,
        &req.ed25519_pubkey_b64,
        &req.device_id,
        req.min_revocation_epoch,
        now_sec(),
    ) {
        Ok(p) if p.slug == slug.trim().to_ascii_lowercase() => {
            Json(json!({ "ok": true, "allowed": true, "payload": p, "local_files_preserved": true })).into_response()
        }
        Ok(_) => api_err(StatusCode::FORBIDDEN, "ENTITLEMENT_REVOKED: slug mismatch (local files preserved)"),
        Err(e) => api_err(StatusCode::FORBIDDEN, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn test_keypair() -> (SigningKey, String) {
        let sk = SigningKey::from_bytes(&[42u8; 32]);
        let pk_b64 = B64.encode(sk.verifying_key().to_bytes());
        (sk, pk_b64)
    }

    #[test]
    fn tampered_signature_deletes_temp_artifact_and_fails() {
        let (sk, pk_b64) = test_keypair();
        let data = b"signed-companion-binary";
        let sha = hex::encode(Sha256::digest(data));
        let mut sig = sk.sign(data).to_bytes();
        sig[0] ^= 0xFF; // tamper!
        let tmp = std::env::temp_dir().join(format!("sp_mod_tamper_{}.bin", now_sec()));
        fs::write(&tmp, data).unwrap();
        let res = verify_artifact_or_delete(&tmp, &sha, &pk_b64, &B64.encode(sig));
        assert!(res.is_err() && res.unwrap_err().contains("SIGNATURE_VERIFICATION_FAILED"));
        assert!(!tmp.exists(), "tampered temp artifact MUST be deleted immediately");
    }

    #[test]
    fn valid_signature_passes_verification() {
        let (sk, pk_b64) = test_keypair();
        let data = b"authentic-companion-binary";
        let sha = hex::encode(Sha256::digest(data));
        let sig_b64 = B64.encode(sk.sign(data).to_bytes());
        let tmp = std::env::temp_dir().join(format!("sp_mod_ok_{}.bin", now_sec()));
        fs::write(&tmp, data).unwrap();
        assert!(verify_artifact_or_delete(&tmp, &sha, &pk_b64, &sig_b64).is_ok());
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn entitlement_assertion_offline_grace_and_revocation_rules() {
        let (sk, pk_b64) = test_keypair();
        let now = 1_800_000_000u64;

        // Valid within 7-day offline grace
        let ok_payload = serde_json::to_vec(&EntitlementAssertionPayload {
            slug: "bizdevpass".into(),
            device_id: "SP-DEV-1".into(),
            status: "active".into(),
            revocation_epoch: 3,
            issued_at_sec: now - (OFFLINE_GRACE_SECONDS - 60),
        })
        .unwrap();
        let ok_sig = B64.encode(sk.sign(&ok_payload).to_bytes());
        assert!(verify_entitlement_assertion(&ok_payload, &ok_sig, &pk_b64, "SP-DEV-1", 3, now).is_ok());

        // Expired (> 7 days)
        let exp_payload = serde_json::to_vec(&EntitlementAssertionPayload {
            slug: "bizdevpass".into(),
            device_id: "SP-DEV-1".into(),
            status: "active".into(),
            revocation_epoch: 3,
            issued_at_sec: now - (OFFLINE_GRACE_SECONDS + 10),
        })
        .unwrap();
        let exp_sig = B64.encode(sk.sign(&exp_payload).to_bytes());
        assert!(verify_entitlement_assertion(&exp_payload, &exp_sig, &pk_b64, "SP-DEV-1", 3, now).unwrap_err().contains("7-day offline grace"));

        // Outdated revocation_epoch
        assert!(verify_entitlement_assertion(&ok_payload, &ok_sig, &pk_b64, "SP-DEV-1", 4, now).unwrap_err().contains("revocation_epoch"));
    }

    #[test]
    fn store_build_hides_uninstalled_paid_modules() {
        let tmp = std::env::temp_dir().join(format!("sp_store_filter_{}", now_sec()));
        let items = builtin_ten_modules(&tmp);
        assert_eq!(items.len(), 10);
        let store_items = filter_catalog_for_build(items, true);
        assert_eq!(store_items.len(), 0, "SP_STORE_BUILD must never advertise uninstalled closed modules");
    }
}
