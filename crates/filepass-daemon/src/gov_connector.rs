//! Thin `GovernanceConnector` (`P3`, `L-MOD-2`).
//!
//! - **`base_safety_floor`** ALWAYS stays active even when `GovernancePass` companion is not installed:
//!   blocks `A5`/`prohibited` runs, blocks external egress on `P3/P4`, preserves `Art. 50` transparency,
//!   and enforces `CAS` human approval on high-risk actions.
//! - Configurable `fail_mode`: `"base_floor"` (default, visible degraded banner) or `"strict_lock"`
//!   (enterprise **`400 ms` fail-closed** timeout returning `HTTP 503` if `GovPass` is unreachable!).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::companion_shell::{atomic_write_json, shell_config_dir};
use crate::{AppState, api_err, is_store_managed_build};

pub const STRICT_LOCK_TIMEOUT_MS: u64 = 400;
const CONFIG_FILE: &str = "gov-connector.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovConnectorConfig {
    pub fail_mode: String, // "base_floor" | "strict_lock"
    #[serde(default)]
    pub companion_url: String, // loopback URL of GovPass companion when connected
}

impl Default for GovConnectorConfig {
    fn default() -> Self {
        Self {
            fail_mode: "base_floor".to_string(),
            companion_url: String::new(),
        }
    }
}

fn config_path(base: &Path) -> PathBuf {
    base.join(CONFIG_FILE)
}

pub fn load_gov_connector_config(base: &Path) -> GovConnectorConfig {
    fs::read(config_path(base))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn evaluate_base_safety_floor(
    risk_level: &str,
    privacy_tier: &str,
    external_egress: bool,
    human_approved: bool,
) -> (bool, String, &'static str) {
    let r = risk_level.trim().to_ascii_uppercase();
    let p = privacy_tier.trim().to_ascii_uppercase();
    if r == "A5" || r == "PROHIBITED" {
        return (false, "BASE_FLOOR_BLOCK: A5 / prohibited AI practice blocked (EU AI Act Art. 5).".into(), "BLOCK");
    }
    if external_egress && matches!(p.as_str(), "P3" | "P4" | "D3" | "NDA") {
        return (false, "BASE_FLOOR_BLOCK: P3/P4/D3/NDA external egress forbidden (L-MOD-6).".into(), "BLOCK");
    }
    if r == "A4" && !human_approved {
        return (false, "BASE_FLOOR_ESCALATE: A4 action requires CAS human approval.".into(), "REQUIRE_APPROVAL");
    }
    (true, "BASE_FLOOR_ALLOW: EU AI Act Art. 50 transparency active.".into(), "ALLOW")
}

pub async fn gov_connector_status_handler() -> Response {
    let base = shell_config_dir();
    let cfg = load_gov_connector_config(&base);
    let installed = base.join("suite-apps").join("governance.json").exists()
        || base.join("suite-apps").join("govpass.json").exists();
    Json(json!({
        "govpass_installed": installed,
        "govpass_connected": !cfg.companion_url.trim().is_empty(),
        "fail_mode": cfg.fail_mode,
        "timeout_ms": STRICT_LOCK_TIMEOUT_MS,
        "base_safety_floor_active": true,
        "is_store_managed_build": is_store_managed_build(),
    }))
    .into_response()
}

/// Strict URL validation for `GovPass` companion loopback endpoint.
/// Blocks `@` userinfo bypasses like `http://127.0.0.1:4790@evil.example`.
pub fn is_valid_loopback_companion_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw.trim()) else {
        return false;
    };
    parsed.scheme() == "http"
        && parsed.host_str() == Some("127.0.0.1")
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.port().is_some()
}

pub async fn gov_connector_config_put_handler(
    Json(mut cfg): Json<GovConnectorConfig>,
) -> Response {
    if cfg.fail_mode != "base_floor" && cfg.fail_mode != "strict_lock" {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, "fail_mode must be 'base_floor' or 'strict_lock'.");
    }
    if !cfg.companion_url.is_empty() && !is_valid_loopback_companion_url(&cfg.companion_url) {
        return api_err(
            StatusCode::UNPROCESSABLE_ENTITY,
            "companion_url must be a strict loopback URL http://127.0.0.1:<port> with no userinfo.",
        );
    }
    cfg.companion_url = cfg.companion_url.trim().to_string();
    let base = shell_config_dir();
    if let Err(e) = atomic_write_json(&config_path(&base), &cfg) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, e);
    }
    Json(json!({ "ok": true, "config": cfg })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct EvaluateReq {
    #[serde(default = "default_a1")]
    pub risk_level: String,
    #[serde(default = "default_p0")]
    pub privacy_tier: String,
    #[serde(default)]
    pub external_egress: bool,
    #[serde(default)]
    pub human_approved: bool,
}

fn default_a1() -> String { "A1".to_string() }
fn default_p0() -> String { "P0".to_string() }

pub async fn gov_connector_evaluate_handler(
    State(_state): State<AppState>,
    Json(req): Json<EvaluateReq>,
) -> Response {
    let base = shell_config_dir();
    let cfg = load_gov_connector_config(&base);

    // 1. Always enforce base_safety_floor first!
    let (floor_ok, floor_reason, floor_decision) = evaluate_base_safety_floor(
        &req.risk_level,
        &req.privacy_tier,
        req.external_egress,
        req.human_approved,
    );
    if !floor_ok {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "allowed": false,
                "decision": floor_decision,
                "reason": floor_reason,
                "source": "base_safety_floor",
                "art50_transparency": true,
            })),
        )
            .into_response();
    }

    // 2. Try live GovPass companion within 400ms timeout (re-validate URL at call time!)
    if !cfg.companion_url.trim().is_empty() && is_valid_loopback_companion_url(&cfg.companion_url) {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(STRICT_LOCK_TIMEOUT_MS))
            .build();
        if let Ok(c) = client {
            let url = format!("{}/api/v1/gov/evaluate", cfg.companion_url.trim_end_matches('/'));
            let req_body = serde_json::to_vec(&json!({
                "risk_level": req.risk_level,
                "privacy_tier": req.privacy_tier,
                "external_egress": req.external_egress,
                "human_approved": req.human_approved,
            }))
            .unwrap_or_default();
            if let Ok(resp) = c
                .post(&url)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(req_body)
                .send()
                .await
                && resp.status().is_success()
                && let Ok(raw) = resp.bytes().await
                && let Ok(val) = serde_json::from_slice::<serde_json::Value>(&raw)
            {
                return Json(json!({
                    "allowed": val["allowed"].as_bool().unwrap_or(false),
                    "decision": val["decision"],
                    "source": "govpass_companion",
                    "degraded_to_base_floor": false,
                    "art50_transparency": true,
                }))
                .into_response();
            }
        }
    }

    // 3. Companion offline/timeout -> L-MOD-2 fail_mode decision
    if cfg.fail_mode == "strict_lock" {
        return api_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "STRICT_LOCK_FAIL_CLOSED: GovPass companion unreachable within 400ms (L-MOD-2).",
        );
    }

    Json(json!({
        "allowed": true,
        "decision": floor_decision,
        "reason": floor_reason,
        "source": "base_safety_floor",
        "degraded_to_base_floor": true,
        "art50_transparency": true,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_safety_floor_blocks_a5_and_p3_external() {
        assert!(!evaluate_base_safety_floor("A5", "P0", false, true).0);
        assert!(!evaluate_base_safety_floor("prohibited", "P0", false, true).0);
        assert!(!evaluate_base_safety_floor("A1", "P3", true, true).0);
        assert!(!evaluate_base_safety_floor("A4", "P0", false, false).0);
        assert!(evaluate_base_safety_floor("A1", "P3", false, false).0);
    }

    #[test]
    fn loopback_url_rejects_userinfo_bypass() {
        assert!(is_valid_loopback_companion_url("http://127.0.0.1:4790"));
        assert!(!is_valid_loopback_companion_url("http://127.0.0.1:4790@evil.example"));
        assert!(!is_valid_loopback_companion_url("http://user:pass@127.0.0.1:4790"));
        assert!(!is_valid_loopback_companion_url("https://127.0.0.1:4790"));
        assert!(!is_valid_loopback_companion_url("http://evil.example:4790"));
        assert!(!is_valid_loopback_companion_url("http://127.0.0.1"));
    }

    #[tokio::test]
    async fn gov_connector_base_floor_and_strict_lock_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let tmp = std::env::temp_dir().join(format!("sp_govconn_{}", crate::generate_session_token()));
        std::fs::create_dir_all(&tmp).unwrap();
        // SAFETY: isolated test config dir read only in this test process
        unsafe { std::env::set_var("SKILLPASS_SUITE_CONFIG_DIR", &tmp); }
        let mut cfg = crate::DaemonConfig::default();
        cfg.token = "gc-tok".to_string();
        cfg.vault_dir = tmp.join("vault");
        cfg.workspaces_dir = tmp.join("workspaces");
        cfg.locales_dir = tmp.join("locales");
        cfg.snapshots_dir = tmp.join("snapshots");
        cfg.use_memory_token_store = true;
        let app = crate::build_router_with_sync(&cfg, filepass_sync::SyncService::disabled());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        async fn req(addr: std::net::SocketAddr, method: &str, path: &str, body: &str) -> String {
            let raw = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-FilePass-Token: gc-tok\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
            s.write_all(raw.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            s.read_to_end(&mut buf).await.unwrap();
            String::from_utf8_lossy(&buf).into_owned()
        }
        // Default base_floor degrades cleanly when companion offline
        let r1 = req(addr, "POST", "/api/v1/gov-connector/evaluate", r#"{"risk_level":"A1","privacy_tier":"P0"}"#).await;
        assert!(r1.starts_with("HTTP/1.1 200") && r1.contains("\"degraded_to_base_floor\":true"), "{r1}");
        // Switch to strict_lock -> unreachable companion fails closed HTTP 503
        let c1 = req(addr, "PUT", "/api/v1/gov-connector/config", r#"{"fail_mode":"strict_lock","companion_url":"http://127.0.0.1:1"}"#).await;
        assert!(c1.starts_with("HTTP/1.1 200"), "{c1}");
        let r2 = req(addr, "POST", "/api/v1/gov-connector/evaluate", r#"{"risk_level":"A1","privacy_tier":"P0"}"#).await;
        assert!(r2.starts_with("HTTP/1.1 503") && r2.contains("STRICT_LOCK_FAIL_CLOSED"), "{r2}");
        srv.abort();
        unsafe { std::env::remove_var("SKILLPASS_SUITE_CONFIG_DIR"); }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
