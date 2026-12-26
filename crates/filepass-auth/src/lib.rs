pub mod browser;
pub mod jwt;
pub mod net;
pub mod store;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use axum::Router;
use axum::extract::{Query, State};
use axum::response::Html;
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use filepass_vault::{OidcEndpointsOverride, SkillPassAuthConfig, VaultManager};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock, oneshot};
use url::Url;
use zeroize::Zeroizing;

pub use browser::{BrowserOpener, DetectedBrowserDto, SystemBrowserOpener, detect_installed_browsers};
pub use jwt::{
    IdTokenClaims, Jwk, JwkSet, JwtVerificationError, compute_verified_superadmin, verify_id_token,
};
pub use store::{MemoryTokenStore, OsKeyringStore, TokenStore};

fn now_unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_true() -> bool {
    true
}

fn random_base64url(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn pkce_challenge_s256(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn validate_issuer_url(raw: &str, allow_insecure_http: bool) -> Result<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("Issuer URL cannot be empty");
    }
    let parsed = Url::parse(trimmed).context("Invalid issuer URL")?;
    match parsed.scheme() {
        "https" => Ok(parsed),
        "http" => {
            let host = parsed.host_str().unwrap_or_default();
            if allow_insecure_http && is_loopback_host(host) {
                Ok(parsed)
            } else if !is_loopback_host(host) {
                bail!("Plain HTTP issuer is only permitted for loopback dev stacks (localhost/127.0.0.1)");
            } else {
                bail!("Enable 'allow_insecure_http_issuer' for HTTP loopback issuers ({trimmed})");
            }
        }
        other => bail!("Unsupported issuer URL scheme: {other}"),
    }
}

fn validate_endpoint_url(raw: &str, allow_insecure_http: bool, field: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("Missing required OIDC endpoint: {field}");
    }
    let parsed = Url::parse(trimmed).with_context(|| format!("Invalid {field} URL"))?;
    match parsed.scheme() {
        "https" => Ok(trimmed.to_string()),
        "http" => {
            let host = parsed.host_str().unwrap_or_default();
            if allow_insecure_http && is_loopback_host(host) {
                Ok(trimmed.to_string())
            } else {
                bail!("Refusing non-HTTPS {field} endpoint: {trimmed}");
            }
        }
        other => bail!("Unsupported URL scheme in {field}: {other}"),
    }
}

fn token_account_key(cfg: &SkillPassAuthConfig) -> String {
    format!(
        "{}::{}",
        jwt::normalize_issuer(&cfg.issuer_url),
        cfg.client_id.trim()
    )
}

fn token_account_key_for_sub(cfg: &SkillPassAuthConfig, sub: Option<&str>) -> String {
    let base = token_account_key(cfg);
    if let Some(s) = sub.map(str::trim).filter(|s| !s.is_empty()) {
        format!("{base}::{s}")
    } else {
        base
    }
}

pub fn normalize_avatar_url(raw: Option<&str>, issuer_url: &str) -> Option<String> {
    let val = raw?.trim();
    if val.is_empty() {
        return None;
    }
    if val.starts_with("https://")
        || val.starts_with("data:image/")
        || val.starts_with("http://127.0.0.1")
        || val.starts_with("http://localhost")
    {
        return Some(val.to_string());
    }
    if val.starts_with('/') {
        let base = jwt::normalize_issuer(issuer_url);
        if base.starts_with("https://")
            || base.starts_with("http://127.0.0.1")
            || base.starts_with("http://localhost")
        {
            return Some(format!("{base}{val}"));
        }
    }
    None
}

fn pick_avatar_alias(
    picture: Option<&str>,
    avatar_url: Option<&str>,
    avatar: Option<&str>,
    image: Option<&str>,
    photo_url: Option<&str>,
    issuer_url: &str,
) -> Option<String> {
    for candidate in [picture, avatar_url, avatar, image, photo_url] {
        if let Some(normalized) = normalize_avatar_url(candidate, issuer_url) {
            return Some(normalized);
        }
    }
    None
}

#[derive(Debug, Clone, Deserialize)]
struct RawUserInfoResponse {
    pub sub: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    #[serde(default)]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub picture: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub photo_url: Option<String>,
    #[serde(default)]
    pub membership_tier: Option<String>,
    #[serde(default)]
    pub entitlements: Vec<String>,
    #[serde(default)]
    pub is_superadmin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillPassUserProfile {
    pub sub: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_verified: Option<bool>,
    #[serde(default)]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub picture: Option<String>,
    #[serde(default)]
    pub membership_tier: Option<String>,
    #[serde(default)]
    pub entitlements: Vec<String>,
    #[serde(default)]
    pub is_superadmin: bool,
}

impl SkillPassUserProfile {
    fn from_claims_with_issuer(claims: &IdTokenClaims, issuer_url: &str) -> Self {
        let is_superadmin = compute_verified_superadmin(
            claims.email.as_deref(),
            claims.email_verified,
            claims.is_superadmin,
        );
        let picture = pick_avatar_alias(
            claims.picture.as_deref(),
            claims.avatar_url.as_deref(),
            claims.avatar.as_deref(),
            claims.image.as_deref(),
            claims.photo_url.as_deref(),
            issuer_url,
        );
        Self {
            sub: claims.sub.clone(),
            name: claims.name.clone(),
            email: claims.email.clone(),
            email_verified: claims.email_verified,
            preferred_username: claims.preferred_username.clone(),
            picture,
            membership_tier: claims.membership_tier.clone(),
            entitlements: claims.entitlements.clone(),
            is_superadmin,
        }
    }
}

/// Safe DTO exposed to the UI/HTTP layer. NEVER includes access, refresh, or ID tokens.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillPassSessionStatusDto {
    pub authenticated: bool,
    pub connected: bool,
    pub needs_reauth: bool,
    pub login_in_progress: bool,
    pub pending_auth_url: Option<String>,
    pub issuer_url: String,
    pub client_id: String,
    pub scopes: String,
    pub org_id: String,
    pub fixed_redirect_port: Option<u16>,
    pub allow_insecure_http_issuer: bool,
    pub custom_endpoints: Option<OidcEndpointsOverride>,
    pub user: Option<SkillPassUserProfile>,
    pub has_refresh_token: bool,
    pub access_token_expires_at_ms: Option<u64>,
    pub storage_backend: String,
    pub last_error: Option<String>,
}

/// Short-lived assertion handed exclusively over loopback to trusted first-party sibling apps
/// (e.g. `space.skillpass.squeezy.smm`). Refresh tokens NEVER leave SkillPass Space App.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SiblingSsoAssertionDto {
    pub ok: bool,
    pub issuer_url: String,
    pub client_id: String,
    pub access_token: String,
    #[serde(default)]
    pub id_token: String,
    pub expires_at_ms: Option<u64>,
    pub user: Option<SkillPassUserProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginStartResponse {
    pub started: bool,
    pub auth_url: String,
    pub redirect_uri: String,
    #[serde(default)]
    pub browser_warning: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LogoutRequest {
    #[serde(default = "default_true")]
    pub revoke: bool,
    #[serde(default)]
    pub browser_logout: bool,
    #[serde(default)]
    pub sub: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedEndpoints {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub userinfo_endpoint: Option<String>,
    pub jwks_uri: String,
    pub revocation_endpoint: Option<String>,
    pub end_session_endpoint: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DiscoveryDocument {
    #[serde(default)]
    issuer: Option<String>,
    #[serde(default)]
    authorization_endpoint: Option<String>,
    #[serde(default)]
    token_endpoint: Option<String>,
    #[serde(default)]
    userinfo_endpoint: Option<String>,
    #[serde(default)]
    jwks_uri: Option<String>,
    #[serde(default)]
    revocation_endpoint: Option<String>,
    #[serde(default)]
    end_session_endpoint: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenEndpointResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default)]
    token_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OAuthErrorBody {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CallbackQuery {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

struct CallbackSubmission {
    result: Result<CallbackQuery, String>,
    reply_tx: Option<oneshot::Sender<Result<Option<String>, String>>>,
}

#[derive(Clone)]
struct CachedAccountSession {
    access_token: Zeroizing<String>,
    id_token: Option<Zeroizing<String>>,
    access_token_expires_at_ms: Option<u64>,
    profile: SkillPassUserProfile,
}

#[derive(Default)]
struct AuthRuntimeState {
    access_token: Option<Zeroizing<String>>,
    id_token: Option<Zeroizing<String>>,
    access_token_expires_at_ms: Option<u64>,
    profile: Option<SkillPassUserProfile>,
    sessions_by_sub: HashMap<String, CachedAccountSession>,
    login_in_progress: bool,
    pending_auth_url: Option<String>,
    pending_redirect_uri: Option<String>,
    login_started_at_ms: Option<u64>,
    pending_cancel_tx: Option<oneshot::Sender<()>>,
    pending_manual_tx: Option<Arc<Mutex<Option<oneshot::Sender<CallbackSubmission>>>>>,
    needs_reauth: bool,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct SkillPassAuthService {
    vault: VaultManager,
    store: Arc<dyn TokenStore>,
    browser: Arc<dyn BrowserOpener>,
    http: reqwest::Client,
    local_http: reqwest::Client,
    refresh_lock: Arc<Mutex<()>>,
    state: Arc<RwLock<AuthRuntimeState>>,
    jwks_cache: Arc<RwLock<HashMap<String, JwkSet>>>,
    store_timeout: Duration,
}

fn build_end_session_url(end_session: &str, id_token: Option<&str>) -> Result<String> {
    let mut url = Url::parse(end_session).context("Invalid end_session_endpoint")?;
    if let Some(itok) = id_token
        && !itok.trim().is_empty()
    {
        url.query_pairs_mut().append_pair("id_token_hint", itok);
    }
    Ok(url.to_string())
}

impl SkillPassAuthService {
    pub fn new(vault: VaultManager) -> Self {
        Self::with_dependencies(
            vault,
            Arc::new(OsKeyringStore),
            Arc::new(SystemBrowserOpener),
        )
    }

    pub fn with_dependencies(
        vault: VaultManager,
        store: Arc<dyn TokenStore>,
        browser: Arc<dyn BrowserOpener>,
    ) -> Self {
        let http = net::build_http_client(None, Duration::from_secs(20));
        let local_http = net::build_direct_http_client(None, Duration::from_secs(20));
        Self {
            vault,
            store,
            browser,
            http,
            local_http,
            refresh_lock: Arc::new(Mutex::new(())),
            state: Arc::new(RwLock::new(AuthRuntimeState::default())),
            jwks_cache: Arc::new(RwLock::new(HashMap::new())),
            store_timeout: Duration::from_secs(5),
        }
    }

    #[cfg(test)]
    pub fn with_store_timeout(mut self, timeout: Duration) -> Self {
        self.store_timeout = timeout;
        self
    }

    async fn store_get_refresh_token(&self, account: String) -> Result<Option<Zeroizing<String>>> {
        let store = self.store.clone();
        let res = tokio::time::timeout(
            self.store_timeout,
            tokio::task::spawn_blocking(move || store.get_refresh_token(&account)),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Timed out reading refresh token from token store"))?
        .map_err(|e| anyhow::anyhow!("Token store task failed: {e}"))??;
        Ok(res)
    }

    async fn store_set_refresh_token(&self, account: String, token: String) -> Result<()> {
        let store = self.store.clone();
        tokio::time::timeout(
            self.store_timeout,
            tokio::task::spawn_blocking(move || store.set_refresh_token(&account, &token)),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Timed out writing refresh token to token store"))?
        .map_err(|e| anyhow::anyhow!("Token store task failed: {e}"))??;
        Ok(())
    }

    async fn store_delete_refresh_token(&self, account: String) -> Result<()> {
        let store = self.store.clone();
        tokio::time::timeout(
            self.store_timeout,
            tokio::task::spawn_blocking(move || store.delete_refresh_token(&account)),
        )
        .await
        .map_err(|_| anyhow::anyhow!("Timed out deleting refresh token from token store"))?
        .map_err(|e| anyhow::anyhow!("Token store task failed: {e}"))??;
        Ok(())
    }

    fn client_for(&self, raw_url: &str) -> &reqwest::Client {
        if net::proxy_env_is_dead() {
            return &self.local_http;
        }
        if let Ok(parsed) = Url::parse(raw_url)
            && let Some(host) = parsed.host_str()
            && is_loopback_host(host)
        {
            &self.local_http
        } else {
            &self.http
        }
    }

    fn fresh_client_for(&self, raw_url: &str) -> reqwest::Client {
        let timeout = std::time::Duration::from_secs(20);
        if net::proxy_env_is_dead() {
            return net::build_direct_http_client(Some("SkillPass-Auth/2.7"), timeout);
        }
        if let Ok(parsed) = Url::parse(raw_url)
            && let Some(host) = parsed.host_str()
            && is_loopback_host(host)
        {
            net::build_direct_http_client(Some("SkillPass-Auth/2.7"), timeout)
        } else {
            net::build_http_client(Some("SkillPass-Auth/2.7"), timeout)
        }
    }

    async fn send_with_retry<F, Fut>(
        &self,
        raw_url: &str,
        mut build_and_send: F,
    ) -> std::result::Result<reqwest::Response, reqwest::Error>
    where
        F: FnMut(reqwest::Client) -> Fut,
        Fut: std::future::Future<Output = std::result::Result<reqwest::Response, reqwest::Error>>,
    {
        const RETRY_DELAYS_MS: &[u64] = &[350, 700, 1200, 2000];
        let initial_client = self.client_for(raw_url).clone();
        retry_transient_async(
            |err: &reqwest::Error| err.is_connect() || err.is_timeout() || err.is_request(),
            RETRY_DELAYS_MS,
            move |attempt| {
                let cli = if attempt == 0 {
                    initial_client.clone()
                } else {
                    self.fresh_client_for(raw_url)
                };
                build_and_send(cli)
            },
        )
        .await
    }

    async fn get_refresh_token_for_sub(
        &self,
        cfg: &SkillPassAuthConfig,
        sub: Option<&str>,
    ) -> Result<(String, Option<Zeroizing<String>>)> {
        let per_sub_key = token_account_key_for_sub(cfg, sub);
        if let Some(tok) = self.store_get_refresh_token(per_sub_key.clone()).await? {
            return Ok((per_sub_key, Some(tok)));
        }
        if sub.map(str::trim).filter(|s| !s.is_empty()).is_some() {
            let legacy_key = token_account_key(cfg);
            if let Some(tok) = self.store_get_refresh_token(legacy_key.clone()).await? {
                return Ok((legacy_key, Some(tok)));
            }
        }
        Ok((per_sub_key, None))
    }

    pub async fn has_stored_session_for_sub(&self, sub: &str) -> bool {
        let clean = sub.trim();
        if clean.is_empty() {
            return false;
        }
        {
            let rt = self.state.read().await;
            if rt.sessions_by_sub.contains_key(clean) {
                return true;
            }
        }
        let cfg = self.vault.get_skillpass_auth();
        let key = token_account_key_for_sub(&cfg, Some(clean));
        if self
            .store_get_refresh_token(key)
            .await
            .ok()
            .flatten()
            .is_some()
        {
            return true;
        }
        cfg.subject_id.trim() == clean
            && self
                .store_get_refresh_token(token_account_key(&cfg))
                .await
                .ok()
                .flatten()
                .is_some()
    }

    pub async fn signed_in_subs(&self) -> Vec<String> {
        let rt = self.state.read().await;
        rt.sessions_by_sub.keys().cloned().collect()
    }

    pub async fn switch_active_account(
        &self,
        target_sub: Option<&str>,
        fallback_profile: Option<SkillPassUserProfile>,
    ) -> Result<SkillPassSessionStatusDto> {
        let _refresh_guard = self.refresh_lock.lock().await;
        let cfg = self.vault.get_skillpass_auth();
        let Some(sub) = target_sub.map(str::trim).filter(|s| !s.is_empty()) else {
            // Switch to Local (Offline) Mode WITHOUT deleting any stored per-account refresh tokens!
            {
                let mut rt = self.state.write().await;
                rt.access_token = None;
                rt.id_token = None;
                rt.access_token_expires_at_ms = None;
                rt.profile = None;
                rt.needs_reauth = false;
                rt.last_error = None;
            }
            let mut updated = cfg;
            updated.connected = false;
            updated.subject_id.clear();
            updated.account_email.clear();
            updated.account_name.clear();
            updated.preferred_username.clear();
            updated.picture_url.clear();
            let vault = self.vault.clone();
            tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated)).await??;
            return Ok(self.status().await);
        };

        let cached = {
            let rt = self.state.read().await;
            rt.sessions_by_sub.get(sub).cloned()
        };
        let (_, stored_rt) = self.get_refresh_token_for_sub(&cfg, Some(sub)).await?;
        let profile = cached
            .as_ref()
            .map(|c| c.profile.clone())
            .or(fallback_profile)
            .unwrap_or_else(|| SkillPassUserProfile {
                sub: sub.to_string(),
                name: None,
                email: None,
                email_verified: None,
                preferred_username: None,
                picture: None,
                membership_tier: None,
                entitlements: Vec::new(),
                is_superadmin: false,
            });

        {
            let mut rt = self.state.write().await;
            if let Some(c) = cached {
                rt.access_token = Some(c.access_token);
                rt.id_token = c.id_token;
                rt.access_token_expires_at_ms = c.access_token_expires_at_ms;
                rt.profile = Some(c.profile);
                rt.needs_reauth = false;
                rt.last_error = None;
            } else {
                rt.access_token = None;
                rt.id_token = None;
                rt.access_token_expires_at_ms = None;
                rt.profile = Some(profile.clone());
                rt.needs_reauth = stored_rt.is_none();
                rt.last_error = None;
            }
        }

        let mut updated = cfg;
        updated.connected = stored_rt.is_some()
            || self.state.read().await.access_token.is_some();
        updated.subject_id = sub.to_string();
        updated.account_email = profile.email.clone().unwrap_or_default();
        updated.account_name = profile.name.clone().unwrap_or_default();
        updated.preferred_username = profile.preferred_username.clone().unwrap_or_default();
        updated.picture_url = profile.picture.clone().unwrap_or_default();
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated)).await??;
        drop(_refresh_guard);

        let has_valid_at = {
            let rt = self.state.read().await;
            rt.access_token.is_some()
                && rt
                    .access_token_expires_at_ms
                    .map(|e| e > now_unix_ms().saturating_add(60_000))
                    .unwrap_or(false)
        };
        if !has_valid_at && stored_rt.is_some() {
            let _ = self.refresh_session(false).await;
        }
        Ok(self.status().await)
    }

    pub async fn status(&self) -> SkillPassSessionStatusDto {
        let cfg = self.vault.get_skillpass_auth();
        let active_sub = (!cfg.subject_id.trim().is_empty()).then_some(cfg.subject_id.trim());
        let has_refresh_token = self
            .get_refresh_token_for_sub(&cfg, active_sub)
            .await
            .ok()
            .and_then(|(_, tok)| tok)
            .is_some();

        let guard = self.state.read().await;
        let cached_pic = normalize_avatar_url(
            (!cfg.picture_url.trim().is_empty()).then_some(cfg.picture_url.as_str()),
            &cfg.issuer_url,
        );
        let fallback_profile = if guard.profile.is_none()
            && cfg.connected
            && (!cfg.subject_id.is_empty() || !cfg.account_email.is_empty())
        {
            Some(SkillPassUserProfile {
                sub: cfg.subject_id.clone(),
                name: (!cfg.account_name.trim().is_empty()).then(|| cfg.account_name.clone()),
                email: (!cfg.account_email.is_empty()).then(|| cfg.account_email.clone()),
                email_verified: None,
                preferred_username: (!cfg.preferred_username.trim().is_empty())
                    .then(|| cfg.preferred_username.clone()),
                picture: cached_pic,
                membership_tier: None,
                entitlements: Vec::new(),
                is_superadmin: false,
            })
        } else {
            guard.profile.clone().map(|mut p| {
                if p.picture.is_none() {
                    p.picture = cached_pic.clone();
                }
                if p.name.is_none() && !cfg.account_name.trim().is_empty() {
                    p.name = Some(cfg.account_name.clone());
                }
                if p.preferred_username.is_none() && !cfg.preferred_username.trim().is_empty() {
                    p.preferred_username = Some(cfg.preferred_username.clone());
                }
                p
            })
        };

        let authenticated = guard.access_token.is_some() || (cfg.connected && has_refresh_token);
        SkillPassSessionStatusDto {
            authenticated,
            connected: cfg.connected,
            needs_reauth: guard.needs_reauth,
            login_in_progress: guard.login_in_progress,
            pending_auth_url: guard.pending_auth_url.clone(),
            issuer_url: cfg.issuer_url,
            client_id: cfg.client_id,
            scopes: cfg.scopes,
            org_id: cfg.org_id,
            fixed_redirect_port: cfg.fixed_redirect_port,
            allow_insecure_http_issuer: cfg.allow_insecure_http_issuer,
            custom_endpoints: cfg.custom_endpoints,
            user: fallback_profile,
            has_refresh_token,
            access_token_expires_at_ms: guard.access_token_expires_at_ms,
            storage_backend: self.store.backend_name().to_string(),
            last_error: guard.last_error.clone(),
        }
    }

    pub async fn update_config(&self, mut cfg: SkillPassAuthConfig) -> Result<SkillPassAuthConfig> {
        cfg.issuer_url = cfg.issuer_url.trim().to_string();
        cfg.client_id = cfg.client_id.trim().to_string();
        cfg.scopes = if cfg.scopes.trim().is_empty() {
            "openid profile email offline_access".to_string()
        } else {
            cfg.scopes.trim().to_string()
        };
        cfg.org_id = cfg.org_id.trim().to_string();
        if cfg.client_id.is_empty() {
            bail!("Client ID cannot be empty");
        }
        validate_issuer_url(&cfg.issuer_url, cfg.allow_insecure_http_issuer)?;

        let old_cfg = self.vault.get_skillpass_auth();
        if jwt::normalize_issuer(&old_cfg.issuer_url) != jwt::normalize_issuer(&cfg.issuer_url)
            || old_cfg.client_id != cfg.client_id
        {
            self.jwks_cache.write().await.clear();
            let mut rt = self.state.write().await;
            rt.access_token = None;
            rt.id_token = None;
            rt.access_token_expires_at_ms = None;
            rt.profile = None;
            rt.needs_reauth = false;
            rt.last_error = None;
            cfg.connected = false;
            cfg.subject_id.clear();
        }

        let vault = self.vault.clone();
        let saved = tokio::task::spawn_blocking(move || vault.set_skillpass_auth(cfg)).await??;
        Ok(saved)
    }

    pub async fn discover_endpoints(&self, cfg: &SkillPassAuthConfig) -> Result<ResolvedEndpoints> {
        let issuer_url = validate_issuer_url(&cfg.issuer_url, cfg.allow_insecure_http_issuer)?;
        let normalized_issuer = jwt::normalize_issuer(issuer_url.as_str()).to_string();
        let ov = cfg.custom_endpoints.as_ref();

        let has_manual_core = ov
            .map(|o| {
                !o.authorization_endpoint.trim().is_empty()
                    && !o.token_endpoint.trim().is_empty()
                    && !o.jwks_uri.trim().is_empty()
            })
            .unwrap_or(false);

        let disc = if !has_manual_core {
            let discovery_url = format!("{normalized_issuer}/.well-known/openid-configuration");
            let resp = self
                .send_with_retry(&discovery_url, |cli| {
                    let u = discovery_url.clone();
                    async move { cli.get(&u).send().await }
                })
                .await
                .with_context(|| format!("Failed to fetch OIDC discovery from {discovery_url}"))?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                bail!("OIDC discovery failed ({status}): {body}");
            }
            let bytes = resp.bytes().await?;
            let doc: DiscoveryDocument =
                serde_json::from_slice(&bytes).context("Invalid OIDC discovery JSON")?;
            if let Some(ref doc_iss) = doc.issuer
                && ov.is_none()
                && jwt::normalize_issuer(doc_iss) != normalized_issuer
            {
                bail!(
                    "OIDC discovery issuer mismatch: expected '{normalized_issuer}', got '{doc_iss}'"
                );
            }
            Some(doc)
        } else {
            None
        };

        let pick_required = |override_val: Option<&str>, disc_val: Option<&str>, field: &str| {
            let candidate = override_val
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| disc_val.map(str::trim).filter(|s| !s.is_empty()))
                .ok_or_else(|| anyhow::anyhow!("OIDC discovery missing '{field}'"))?;
            validate_endpoint_url(candidate, cfg.allow_insecure_http_issuer, field)
        };

        let pick_optional = |override_val: Option<&str>, disc_val: Option<&str>, field: &str| -> Result<Option<String>> {
            let candidate = override_val
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| disc_val.map(str::trim).filter(|s| !s.is_empty()));
            match candidate {
                Some(raw) => Ok(Some(validate_endpoint_url(
                    raw,
                    cfg.allow_insecure_http_issuer,
                    field,
                )?)),
                None => Ok(None),
            }
        };

        Ok(ResolvedEndpoints {
            issuer: normalized_issuer,
            authorization_endpoint: pick_required(
                ov.map(|o| o.authorization_endpoint.as_str()),
                disc.as_ref().and_then(|d| d.authorization_endpoint.as_deref()),
                "authorization_endpoint",
            )?,
            token_endpoint: pick_required(
                ov.map(|o| o.token_endpoint.as_str()),
                disc.as_ref().and_then(|d| d.token_endpoint.as_deref()),
                "token_endpoint",
            )?,
            userinfo_endpoint: pick_optional(
                ov.map(|o| o.userinfo_endpoint.as_str()),
                disc.as_ref().and_then(|d| d.userinfo_endpoint.as_deref()),
                "userinfo_endpoint",
            )?,
            jwks_uri: pick_required(
                ov.map(|o| o.jwks_uri.as_str()),
                disc.as_ref().and_then(|d| d.jwks_uri.as_deref()),
                "jwks_uri",
            )?,
            revocation_endpoint: pick_optional(
                ov.map(|o| o.revocation_endpoint.as_str()),
                disc.as_ref().and_then(|d| d.revocation_endpoint.as_deref()),
                "revocation_endpoint",
            )?,
            end_session_endpoint: pick_optional(
                ov.map(|o| o.end_session_endpoint.as_str()),
                disc.as_ref().and_then(|d| d.end_session_endpoint.as_deref()),
                "end_session_endpoint",
            )?,
        })
    }

    pub async fn start_login(&self) -> Result<LoginStartResponse> {
        self.start_login_with_options(None, None).await
    }

    pub async fn start_login_with_hint(&self, login_hint: Option<String>) -> Result<LoginStartResponse> {
        self.start_login_with_options(login_hint, None).await
    }

    pub async fn start_login_with_options(
        &self,
        login_hint: Option<String>,
        browser_id: Option<String>,
    ) -> Result<LoginStartResponse> {
        // Guard against accidental double-clicks killing the active 127.0.0.1 callback port,
        // but expire stale pending logins after 180s (especially after mobile background suspend).
        if login_hint.as_deref().map(str::trim).unwrap_or("").is_empty() {
            let rt = self.state.read().await;
            let fresh = rt
                .login_started_at_ms
                .map(|ts| now_unix_ms().saturating_sub(ts) < 180_000)
                .unwrap_or(false);
            if rt.login_in_progress
                && fresh
                && let (Some(existing_url), Some(existing_redir)) =
                    (&rt.pending_auth_url, &rt.pending_redirect_uri)
            {
                let url_copy = existing_url.clone();
                let redir_copy = existing_redir.clone();
                drop(rt);
                let browser_warning = match self
                    .browser
                    .open_with_browser(&url_copy, browser_id.as_deref())
                {
                    Ok(()) => None,
                    Err(err) => Some(format!(
                        "Browser could not be opened automatically ({err}). Open the Auth URL manually."
                    )),
                };
                return Ok(LoginStartResponse {
                    started: true,
                    auth_url: url_copy,
                    redirect_uri: redir_copy,
                    browser_warning,
                });
            }
        }

        let cfg = self.vault.get_skillpass_auth();
        if cfg.client_id.trim().is_empty() {
            bail!("Client ID must be configured before login");
        }
        let endpoints = self.discover_endpoints(&cfg).await?;

        let bind_port = cfg.fixed_redirect_port.unwrap_or(0);
        let listener = TcpListener::bind(("127.0.0.1", bind_port))
            .await
            .with_context(|| format!("Failed to bind OAuth callback listener on 127.0.0.1:{bind_port}"))?;
        let local_addr = listener.local_addr()?;
        let redirect_uri = format!("http://127.0.0.1:{}/callback", local_addr.port());

        let code_verifier = random_base64url(48);
        let code_challenge = pkce_challenge_s256(&code_verifier);
        let state = random_base64url(24);
        let nonce = random_base64url(24);

        let mut auth_url = Url::parse(&endpoints.authorization_endpoint)
            .context("Invalid authorization_endpoint")?;
        {
            let mut pairs = auth_url.query_pairs_mut();
            pairs
                .append_pair("response_type", "code")
                .append_pair("client_id", cfg.client_id.trim())
                .append_pair("redirect_uri", &redirect_uri)
                .append_pair("scope", cfg.scopes.trim())
                .append_pair("code_challenge", &code_challenge)
                .append_pair("code_challenge_method", "S256")
                .append_pair("state", &state)
                .append_pair("nonce", &nonce);
            if !cfg.org_id.trim().is_empty() {
                pairs.append_pair("org", cfg.org_id.trim());
            }
            if let Some(hint) = login_hint.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if hint == "__add_account__" {
                    pairs.append_pair("prompt", "login");
                } else {
                    pairs.append_pair("login_hint", hint);
                }
            }
        }
        let auth_url_str = auth_url.to_string();

        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        let (done_tx, done_rx) = oneshot::channel::<CallbackSubmission>();
        let shared_done = Arc::new(Mutex::new(Some(done_tx)));
        {
            let mut rt = self.state.write().await;
            if let Some(prev) = rt.pending_cancel_tx.take() {
                let _ = prev.send(());
            }
            rt.login_in_progress = true;
            rt.pending_auth_url = Some(auth_url_str.clone());
            rt.pending_redirect_uri = Some(redirect_uri.clone());
            rt.login_started_at_ms = Some(now_unix_ms());
            rt.pending_cancel_tx = Some(cancel_tx);
            rt.pending_manual_tx = Some(shared_done.clone());
            rt.last_error = None;
        }

        let svc = self.clone();
        let cfg_clone = cfg.clone();
        let endpoints_clone = endpoints.clone();
        let redirect_clone = redirect_uri.clone();
        tokio::spawn(async move {
            svc.run_callback_listener(
                listener,
                cancel_rx,
                shared_done,
                done_rx,
                cfg_clone,
                endpoints_clone,
                redirect_clone,
                code_verifier,
                state,
                nonce,
            )
            .await;
        });

        let browser_warning = match self
            .browser
            .open_with_browser(&auth_url_str, browser_id.as_deref())
        {
            Ok(()) => None,
            Err(err) => Some(format!(
                "Browser could not be opened automatically ({err}). Open the Auth URL manually."
            )),
        };

        Ok(LoginStartResponse {
            started: true,
            auth_url: auth_url_str,
            redirect_uri,
            browser_warning,
        })
    }

    pub async fn reopen_pending_login(&self, browser_id: Option<String>) -> Result<String> {
        let rt = self.state.read().await;
        let url = rt
            .pending_auth_url
            .clone()
            .ok_or_else(|| anyhow::anyhow!("No pending login URL active"))?;
        drop(rt);
        self.browser
            .open_with_browser(&url, browser_id.as_deref())?;
        Ok(url)
    }

    pub async fn cancel_login(&self) {
        let mut rt = self.state.write().await;
        if let Some(tx) = rt.pending_cancel_tx.take() {
            let _ = tx.send(());
        }
        rt.login_in_progress = false;
        rt.pending_auth_url = None;
        rt.pending_redirect_uri = None;
        rt.login_started_at_ms = None;
        rt.pending_manual_tx = None;
    }

    /// Completes a pending PKCE login when the user pastes the browser's callback URL manually
    /// (for example if firewall/antivirus or browser blocked the 127.0.0.1 loopback redirect).
    pub async fn complete_manual_callback(
        &self,
        raw_callback_url: &str,
    ) -> Result<SkillPassSessionStatusDto> {
        let trimmed = raw_callback_url.trim();
        if trimmed.is_empty() {
            bail!("Callback URL cannot be empty");
        }
        let normalized = if trimmed.starts_with('?') {
            format!("http://127.0.0.1/callback{trimmed}")
        } else if trimmed.starts_with("code=") {
            format!("http://127.0.0.1/callback?{trimmed}")
        } else {
            trimmed.to_string()
        };
        let parsed = Url::parse(&normalized).context("Invalid callback URL format")?;
        let mut cb = CallbackQuery {
            code: None,
            state: None,
            error: None,
            error_description: None,
        };
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "code" => cb.code = Some(v.into_owned()),
                "state" => cb.state = Some(v.into_owned()),
                "error" => cb.error = Some(v.into_owned()),
                "error_description" => cb.error_description = Some(v.into_owned()),
                _ => {}
            }
        }
        if let Some(err) = cb.error {
            let desc = cb
                .error_description
                .unwrap_or_else(|| "Authentication cancelled or denied".to_string());
            bail!("{err}: {desc}");
        }
        if cb.code.as_deref().map(str::is_empty).unwrap_or(true) {
            bail!("Missing authorization `code` parameter in callback URL");
        }

        let shared_tx = {
            let rt = self.state.read().await;
            if !rt.login_in_progress {
                bail!("No SkillPass.ID login is currently in progress. Start login first.");
            }
            rt.pending_manual_tx.clone()
        }
        .context("OAuth callback listener is no longer active")?;

        let tx_opt = {
            let mut guard = shared_tx.lock().await;
            guard.take()
        };
        let Some(tx) = tx_opt else {
            bail!("This login session was already completed or cancelled");
        };
        tx.send(CallbackSubmission {
            result: Ok(cb),
            reply_tx: None,
        })
        .map_err(|_| anyhow::anyhow!("OAuth callback receiver was closed"))?;

        for _ in 0..150 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let st = self.status().await;
            if !st.login_in_progress {
                if let Some(err) = st.last_error {
                    bail!("{err}");
                }
                return Ok(st);
            }
        }
        Ok(self.status().await)
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_callback_listener(
        self,
        listener: TcpListener,
        mut cancel_rx: oneshot::Receiver<()>,
        shared: Arc<Mutex<Option<oneshot::Sender<CallbackSubmission>>>>,
        done_rx: oneshot::Receiver<CallbackSubmission>,
        cfg: SkillPassAuthConfig,
        endpoints: ResolvedEndpoints,
        redirect_uri: String,
        code_verifier: String,
        expected_state: String,
        expected_nonce: String,
    ) {
        let expected_state_for_route = expected_state.clone();

        async fn callback_handler(
            State(shared): State<Arc<Mutex<Option<oneshot::Sender<CallbackSubmission>>>>>,
            Query(query): Query<CallbackQuery>,
            expected: String,
        ) -> Html<String> {
            let mut sender_guard = shared.lock().await;
            let Some(tx) = sender_guard.take() else {
                return Html(render_callback_html(
                    true,
                    "Munkamenet már feldolgozva",
                    "Visszatérhetsz a SkillPass Space alkalmazásba.",
                ));
            };
            drop(sender_guard);

            if let Some(ref err) = query.error {
                let desc = query.error_description.as_deref().unwrap_or("Authentication cancelled or denied");
                let _ = tx.send(CallbackSubmission {
                    result: Err(format!("{err}: {desc}")),
                    reply_tx: None,
                });
                return Html(render_callback_html(
                    false,
                    "Sikertelen belépés",
                    &format!("Hiba: {err}. Térj vissza a SkillPass Space alkalmazásba."),
                ));
            }

            if query.state.as_deref() != Some(expected.as_str()) {
                let _ = tx.send(CallbackSubmission {
                    result: Err("OAuth state mismatch (CSRF check rejected callback)".to_string()),
                    reply_tx: None,
                });
                return Html(render_callback_html(
                    false,
                    "Érvénytelen state paraméter",
                    "A biztonsági ellenőrzés elutasította a választ. Próbáld újra az alkalmazásból.",
                ));
            }

            if query.code.as_deref().map(str::is_empty).unwrap_or(true) {
                let _ = tx.send(CallbackSubmission {
                    result: Err("Missing authorization code in callback".to_string()),
                    reply_tx: None,
                });
                return Html(render_callback_html(
                    false,
                    "Hiányzó authorization code",
                    "A böngészős válasz nem tartalmazott kódot.",
                ));
            }

            let (reply_tx, reply_rx) = oneshot::channel::<Result<Option<String>, String>>();
            if tx
                .send(CallbackSubmission {
                    result: Ok(query),
                    reply_tx: Some(reply_tx),
                })
                .is_err()
            {
                return Html(render_callback_html(
                    false,
                    "Lejárt bejelentkezés",
                    "A munkamenet megszakadt. Nyisd meg újra a bejelentkezést az alkalmazásból.",
                ));
            }

            match tokio::time::timeout(Duration::from_secs(25), reply_rx).await {
                Ok(Ok(Ok(user_label))) => {
                    let body = if let Some(lbl) = user_label.filter(|s| !s.trim().is_empty()) {
                        format!(
                            "Belépve mint {lbl}. Visszatérhetsz a SkillPass Space alkalmazásba — ezt a lapot bezárhatod."
                        )
                    } else {
                        "Visszatérhetsz a SkillPass Space alkalmazásba — ezt a lapot nyugodtan bezárhatod."
                            .to_string()
                    };
                    Html(render_callback_html(true, "Kész, sikeres belépés!", &body))
                }
                Ok(Ok(Err(err_msg))) => Html(render_callback_html(
                    false,
                    "Sikertelen belépés",
                    &format!("Nem sikerült befejezni a token-cserét: {err_msg}"),
                )),
                Ok(Err(_)) => Html(render_callback_html(
                    false,
                    "Bejelentkezés megszakítva",
                    "A folyamat megszakadt. Térj vissza a SkillPass Space alkalmazásba.",
                )),
                Err(_) => Html(render_callback_html(
                    true,
                    "Belépés ellenőrzése folyamatban",
                    "Visszatérhetsz a SkillPass Space alkalmazásba.",
                )),
            }
        }

        let app = Router::new().route(
            "/callback",
            get(move |state, query| callback_handler(state, query, expected_state_for_route.clone())),
        ).with_state(shared);

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
        });

        let submission = tokio::select! {
            res = done_rx => match res {
                Ok(sub) => sub,
                Err(_) => CallbackSubmission {
                    result: Err("OAuth callback channel closed unexpectedly".to_string()),
                    reply_tx: None,
                },
            },
            _ = &mut cancel_rx => CallbackSubmission {
                result: Err("Login cancelled by user".to_string()),
                reply_tx: None,
            },
            _ = tokio::time::sleep(Duration::from_secs(600)) => CallbackSubmission {
                result: Err("Login timed out after 600 seconds".to_string()),
                reply_tx: None,
            },
        };

        let reply_tx = submission.reply_tx;
        match submission.result {
            Ok(cb) if cb.state.as_deref() != Some(expected_state.as_str()) => {
                let msg = "OAuth state mismatch (CSRF check rejected callback)".to_string();
                let mut rt = self.state.write().await;
                rt.login_in_progress = false;
                rt.pending_auth_url = None;
                rt.pending_redirect_uri = None;
                rt.login_started_at_ms = None;
                rt.pending_cancel_tx = None;
                rt.pending_manual_tx = None;
                rt.last_error = Some(msg.clone());
                drop(rt);
                if let Some(tx) = reply_tx {
                    let _ = tx.send(Err(msg));
                }
            }
            Ok(cb) => {
                let code = cb.code.unwrap_or_default();
                match self
                    .complete_authorization_code(
                        &cfg,
                        &endpoints,
                        &code,
                        &redirect_uri,
                        &code_verifier,
                        &expected_nonce,
                    )
                    .await
                {
                    Ok(st) => {
                        let label = st.user.as_ref().and_then(|u| {
                            u.email
                                .clone()
                                .or_else(|| u.name.clone())
                                .or_else(|| u.preferred_username.clone())
                        });
                        if let Some(tx) = reply_tx {
                            let _ = tx.send(Ok(label));
                        }
                    }
                    Err(err) => {
                        let msg = format!("{err:#}");
                        let mut rt = self.state.write().await;
                        rt.login_in_progress = false;
                        rt.pending_auth_url = None;
                        rt.pending_redirect_uri = None;
                        rt.login_started_at_ms = None;
                        rt.pending_cancel_tx = None;
                        rt.pending_manual_tx = None;
                        rt.last_error = Some(msg.clone());
                        drop(rt);
                        if let Some(tx) = reply_tx {
                            let _ = tx.send(Err(msg));
                        }
                    }
                }
            }
            Err(msg) => {
                let mut rt = self.state.write().await;
                rt.login_in_progress = false;
                rt.pending_auth_url = None;
                rt.pending_redirect_uri = None;
                rt.login_started_at_ms = None;
                rt.pending_cancel_tx = None;
                rt.pending_manual_tx = None;
                rt.last_error = Some(msg.clone());
                drop(rt);
                if let Some(tx) = reply_tx {
                    let _ = tx.send(Err(msg));
                }
            }
        }
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2000)).await;
            let _ = shutdown_tx.send(());
        });
        bring_desktop_app_to_front();
    }

    async fn complete_authorization_code(
        &self,
        cfg: &SkillPassAuthConfig,
        endpoints: &ResolvedEndpoints,
        code: &str,
        redirect_uri: &str,
        code_verifier: &str,
        expected_nonce: &str,
    ) -> Result<SkillPassSessionStatusDto> {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("grant_type", "authorization_code")
            .append_pair("code", code)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("client_id", cfg.client_id.trim())
            .append_pair("code_verifier", code_verifier)
            .finish();

        let token_resp = self.post_token_form(&endpoints.token_endpoint, body).await?;
        let id_token_raw = token_resp
            .id_token
            .as_deref()
            .context("OIDC token response did not include an id_token")?;
        let _ = token_resp.token_type.as_deref();

        let claims = self
            .verify_id_token_with_refresh(
                id_token_raw,
                &endpoints.jwks_uri,
                &endpoints.issuer,
                cfg.client_id.trim(),
                Some(expected_nonce),
            )
            .await?;

        let mut profile = SkillPassUserProfile::from_claims_with_issuer(&claims, &endpoints.issuer);
        let account_key = token_account_key_for_sub(cfg, Some(&profile.sub));
        if let Some(ref refresh_tok) = token_resp.refresh_token
            && !refresh_tok.is_empty()
        {
            self.store_set_refresh_token(account_key, refresh_tok.clone())
                .await
                .context("Failed to store refresh token in OS keyring")?;
        }
        if let Some(ref userinfo_url) = endpoints.userinfo_endpoint
            && let Ok(extra) = self
                .call_userinfo_endpoint(userinfo_url, &token_resp.access_token)
                .await
            && extra.sub == profile.sub
        {
            if extra.name.is_some() {
                profile.name = extra.name;
            }
            if extra.email.is_some() {
                profile.email = extra.email;
            }
            if extra.email_verified.is_some() {
                profile.email_verified = extra.email_verified;
            }
            if extra.preferred_username.is_some() {
                profile.preferred_username = extra.preferred_username;
            }
            if extra.picture.is_some() {
                profile.picture = extra.picture;
            }
            if extra.membership_tier.is_some() {
                profile.membership_tier = extra.membership_tier;
            }
            if !extra.entitlements.is_empty() {
                profile.entitlements = extra.entitlements;
            }
            profile.is_superadmin = compute_verified_superadmin(
                profile.email.as_deref(),
                profile.email_verified,
                profile.is_superadmin || extra.is_superadmin,
            );
        }

        let expires_in_secs = token_resp.expires_in.unwrap_or(3600);
        let expires_at_ms = now_unix_ms().saturating_add(expires_in_secs.saturating_mul(1000));

        {
            let at_z = Zeroizing::new(token_resp.access_token);
            let it_z = Zeroizing::new(id_token_raw.to_string());
            let mut rt = self.state.write().await;
            rt.sessions_by_sub.insert(
                profile.sub.clone(),
                CachedAccountSession {
                    access_token: at_z.clone(),
                    id_token: Some(it_z.clone()),
                    access_token_expires_at_ms: Some(expires_at_ms),
                    profile: profile.clone(),
                },
            );
            rt.access_token = Some(at_z);
            rt.id_token = Some(it_z);
            rt.access_token_expires_at_ms = Some(expires_at_ms);
            rt.profile = Some(profile.clone());
            rt.login_in_progress = false;
            rt.pending_auth_url = None;
            rt.pending_redirect_uri = None;
            rt.pending_cancel_tx = None;
            rt.pending_manual_tx = None;
            rt.needs_reauth = false;
            rt.last_error = None;
        }

        let mut updated_cfg = cfg.clone();
        updated_cfg.connected = true;
        updated_cfg.subject_id = profile.sub.clone();
        updated_cfg.account_email = profile.email.clone().unwrap_or_default();
        updated_cfg.account_name = profile.name.clone().unwrap_or_default();
        updated_cfg.preferred_username = profile.preferred_username.clone().unwrap_or_default();
        updated_cfg.picture_url = profile.picture.clone().unwrap_or_default();
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated_cfg)).await??;

        Ok(self.status().await)
    }

    pub async fn refresh_session(&self, force: bool) -> Result<SkillPassSessionStatusDto> {
        let _refresh_guard = self.refresh_lock.lock().await;

        if !force {
            let rt = self.state.read().await;
            if rt.access_token.is_some()
                && let Some(exp_ms) = rt.access_token_expires_at_ms
                && exp_ms > now_unix_ms().saturating_add(60_000)
            {
                drop(rt);
                return Ok(self.status().await);
            }
        }

        let cfg = self.vault.get_skillpass_auth();
        let active_sub = (!cfg.subject_id.trim().is_empty()).then_some(cfg.subject_id.trim());
        let per_sub_key = token_account_key_for_sub(&cfg, active_sub);
        let legacy_key = token_account_key(&cfg);
        let endpoints = self.discover_endpoints(&cfg).await?;

        let mut attempt = 0u8;
        let (status, bytes, resolved_key) = loop {
            let (used_key, refresh_opt) = self.get_refresh_token_for_sub(&cfg, active_sub).await?;
            let refresh_tok = refresh_opt.ok_or_else(|| {
                anyhow::anyhow!("No refresh token stored in OS keyring; login required")
            })?;

            let body = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("grant_type", "refresh_token")
                .append_pair("refresh_token", refresh_tok.as_str())
                .append_pair("client_id", cfg.client_id.trim())
                .finish();

            let resp = self
                .send_with_retry(&endpoints.token_endpoint, |cli| {
                    let u = endpoints.token_endpoint.clone();
                    let b = body.clone();
                    async move {
                        cli.post(&u)
                            .header("Content-Type", "application/x-www-form-urlencoded")
                            .body(b)
                            .send()
                            .await
                    }
                })
                .await
                .context("Failed to contact OAuth token endpoint for refresh")?;

            let status = resp.status();
            let bytes = resp.bytes().await?;
            if status.is_success() {
                break (status, bytes, used_key);
            }
            if attempt == 0
                && let Ok(oauth_err) = serde_json::from_slice::<OAuthErrorBody>(&bytes)
                && oauth_err.error == "invalid_grant"
                && let Ok(Some(reloaded_tok)) =
                    self.store_get_refresh_token(used_key.clone()).await
                && reloaded_tok.as_str() != refresh_tok.as_str()
            {
                // Another instance/process rotated the refresh token concurrently; retry with it once.
                attempt = 1;
                continue;
            }
            break (status, bytes, used_key);
        };
        if !status.is_success() {
            if let Ok(oauth_err) = serde_json::from_slice::<OAuthErrorBody>(&bytes)
                && oauth_err.error == "invalid_grant"
            {
                let _ = self.store_delete_refresh_token(resolved_key.clone()).await;
                let mut rt = self.state.write().await;
                if let Some(sub) = active_sub {
                    rt.sessions_by_sub.remove(sub);
                }
                rt.access_token = None;
                rt.id_token = None;
                rt.access_token_expires_at_ms = None;
                rt.needs_reauth = true;
                let msg = format!(
                    "invalid_grant: {}",
                    oauth_err
                        .error_description
                        .as_deref()
                        .unwrap_or("Refresh token revoked or expired; please log in again.")
                );
                rt.last_error = Some(msg.clone());
                drop(rt);

                let mut cleared = cfg.clone();
                cleared.connected = false;
                let vault = self.vault.clone();
                let _ = tokio::task::spawn_blocking(move || vault.set_skillpass_auth(cleared)).await;
                bail!(msg);
            }
            let text = String::from_utf8_lossy(&bytes);
            let msg = format!("Token refresh failed ({status}): {text}");
            self.state.write().await.last_error = Some(msg.clone());
            bail!(msg);
        }

        let token_resp: TokenEndpointResponse =
            serde_json::from_slice(&bytes).context("Invalid token refresh response JSON")?;

        let mut new_profile = None;
        if let Some(ref id_tok) = token_resp.id_token {
            let claims = self
                .verify_id_token_with_refresh(
                    id_tok,
                    &endpoints.jwks_uri,
                    &endpoints.issuer,
                    cfg.client_id.trim(),
                    None,
                )
                .await?;
            new_profile = Some(SkillPassUserProfile::from_claims_with_issuer(
                &claims,
                &endpoints.issuer,
            ));
        }

        // Migrate legacy key -> per-sub key cleanly on refresh rotation
        let write_key = if let Some(ref prof) = new_profile {
            token_account_key_for_sub(&cfg, Some(&prof.sub))
        } else if active_sub.is_some() {
            per_sub_key.clone()
        } else {
            legacy_key.clone()
        };
        if let Some(ref next_refresh) = token_resp.refresh_token
            && !next_refresh.is_empty()
        {
            self.store_set_refresh_token(write_key.clone(), next_refresh.clone())
                .await
                .context("Failed to persist rotated refresh token in OS keyring")?;
        }

        // Preserve cached picture/name/username when id_token omits them & fetch userinfo if avatar is missing
        let existing_profile = {
            let rt = self.state.read().await;
            rt.profile.clone().or_else(|| {
                active_sub.and_then(|s| rt.sessions_by_sub.get(s).map(|c| c.profile.clone()))
            })
        };
        let mut merged_profile = match (new_profile, existing_profile) {
            (Some(mut np), Some(ep)) if np.sub == ep.sub => {
                if np.picture.is_none() {
                    np.picture = ep.picture;
                }
                if np.name.is_none() {
                    np.name = ep.name;
                }
                if np.preferred_username.is_none() {
                    np.preferred_username = ep.preferred_username;
                }
                Some(np)
            }
            (Some(np), _) => Some(np),
            (None, Some(ep)) => Some(ep),
            (None, None) => None,
        };
        if merged_profile
            .as_ref()
            .and_then(|p| p.picture.as_deref())
            .is_none()
            && !cfg.picture_url.trim().is_empty()
            && let Some(ref mut p) = merged_profile
        {
            p.picture = normalize_avatar_url(Some(&cfg.picture_url), &endpoints.issuer);
        }
        if merged_profile
            .as_ref()
            .and_then(|p| p.picture.as_deref())
            .is_none()
            && let Some(ref userinfo_url) = endpoints.userinfo_endpoint
            && let Ok(extra) = self
                .call_userinfo_endpoint(userinfo_url, &token_resp.access_token)
                .await
        {
            merged_profile = Some(match merged_profile {
                Some(mut p) if p.sub == extra.sub => {
                    if extra.picture.is_some() {
                        p.picture = extra.picture;
                    }
                    if extra.name.is_some() {
                        p.name = extra.name;
                    }
                    if extra.preferred_username.is_some() {
                        p.preferred_username = extra.preferred_username;
                    }
                    if extra.email.is_some() {
                        p.email = extra.email;
                    }
                    if extra.email_verified.is_some() {
                        p.email_verified = extra.email_verified;
                    }
                    p.is_superadmin = compute_verified_superadmin(
                        p.email.as_deref(),
                        p.email_verified,
                        p.is_superadmin || extra.is_superadmin,
                    );
                    p
                }
                _ => extra,
            });
        }

        let expires_in_secs = token_resp.expires_in.unwrap_or(3600);
        let expires_at_ms = now_unix_ms().saturating_add(expires_in_secs.saturating_mul(1000));

        {
            let at_z = Zeroizing::new(token_resp.access_token);
            let it_z = token_resp.id_token.map(Zeroizing::new);
            let mut rt = self.state.write().await;
            rt.access_token = Some(at_z.clone());
            if let Some(ref id_tok) = it_z {
                rt.id_token = Some(id_tok.clone());
            }
            rt.access_token_expires_at_ms = Some(expires_at_ms);
            if let Some(ref prof) = merged_profile {
                rt.profile = Some(prof.clone());
                let existing_id_token = rt.id_token.clone();
                rt.sessions_by_sub.insert(
                    prof.sub.clone(),
                    CachedAccountSession {
                        access_token: at_z,
                        id_token: it_z.or(existing_id_token),
                        access_token_expires_at_ms: Some(expires_at_ms),
                        profile: prof.clone(),
                    },
                );
            }
            rt.needs_reauth = false;
            rt.last_error = None;
        }
        if let Some(prof) = merged_profile {
            let mut updated = cfg.clone();
            updated.connected = true;
            updated.subject_id = prof.sub;
            if let Some(em) = prof.email {
                updated.account_email = em;
            }
            if let Some(nm) = prof.name {
                updated.account_name = nm;
            }
            if let Some(un) = prof.preferred_username {
                updated.preferred_username = un;
            }
            if let Some(pic) = prof.picture {
                updated.picture_url = pic;
            }
            let vault = self.vault.clone();
            let _ = tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated)).await;
        }

        Ok(self.status().await)
    }

    /// Returns `true` ONLY when the active cryptographically verified SkillPass.ID session
    /// has `email_verified == Some(true)` and either `is_superadmin` claim or canonical owner email.
    pub async fn is_verified_superadmin(&self) -> bool {
        let rt = self.state.read().await;
        match rt.profile.as_ref() {
            Some(p) => compute_verified_superadmin(
                p.email.as_deref(),
                p.email_verified,
                p.is_superadmin,
            ),
            None => false,
        }
    }

    pub async fn fetch_userinfo(&self) -> Result<SkillPassSessionStatusDto> {
        let access_token = self.ensure_access_token().await?;
        let cfg = self.vault.get_skillpass_auth();
        let endpoints = self.discover_endpoints(&cfg).await?;
        let userinfo_url = endpoints
            .userinfo_endpoint
            .as_deref()
            .context("OIDC provider does not advertise a userinfo_endpoint")?;
        let mut profile = self
            .call_userinfo_endpoint(userinfo_url, &access_token)
            .await?;
        profile.is_superadmin = compute_verified_superadmin(
            profile.email.as_deref(),
            profile.email_verified,
            profile.is_superadmin,
        );

        {
            let mut rt = self.state.write().await;
            rt.profile = Some(profile.clone());
            rt.last_error = None;
        }

        let mut updated = cfg.clone();
        updated.connected = true;
        updated.subject_id = profile.sub.clone();
        if let Some(ref email) = profile.email {
            updated.account_email = email.clone();
        }
        if let Some(ref name) = profile.name {
            updated.account_name = name.clone();
        }
        if let Some(ref uname) = profile.preferred_username {
            updated.preferred_username = uname.clone();
        }
        if let Some(ref pic) = profile.picture {
            updated.picture_url = pic.clone();
        }
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated)).await??;

        Ok(self.status().await)
    }

    pub async fn logout(&self, req: LogoutRequest) -> Result<SkillPassSessionStatusDto> {
        let _refresh_guard = self.refresh_lock.lock().await;
        let cfg = self.vault.get_skillpass_auth();
        let target_sub = req
            .sub
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| (!cfg.subject_id.trim().is_empty()).then_some(cfg.subject_id.trim()))
            .map(str::to_string);
        let account_key = token_account_key_for_sub(&cfg, target_sub.as_deref());
        let legacy_key = token_account_key(&cfg);
        let refresh_tok = self
            .get_refresh_token_for_sub(&cfg, target_sub.as_deref())
            .await
            .ok()
            .and_then(|(_, tok)| tok);
        let id_tok = {
            let rt = self.state.read().await;
            target_sub
                .as_deref()
                .and_then(|s| rt.sessions_by_sub.get(s).and_then(|c| c.id_token.clone()))
                .or_else(|| rt.id_token.clone())
        };

        if (req.revoke || req.browser_logout)
            && let Ok(endpoints) = self.discover_endpoints(&cfg).await
        {
            if req.revoke
                && let Some(ref revoke_url) = endpoints.revocation_endpoint
                && let Some(ref rtok) = refresh_tok
            {
                let body = url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("token", rtok.as_str())
                    .append_pair("token_type_hint", "refresh_token")
                    .append_pair("client_id", cfg.client_id.trim())
                    .finish();
                let _ = self
                    .client_for(revoke_url)
                    .post(revoke_url)
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .body(body)
                    .send()
                    .await;
            }

            if req.browser_logout
                && let Some(ref end_session) = endpoints.end_session_endpoint
                && let Ok(logout_url) = build_end_session_url(
                    end_session,
                    id_tok.as_ref().map(|s| s.as_str()),
                )
            {
                let _ = self.browser.open(&logout_url);
            }
        }

        let _ = self.store_delete_refresh_token(account_key).await;
        if target_sub.as_deref() == (!cfg.subject_id.trim().is_empty()).then_some(cfg.subject_id.trim())
        {
            let _ = self.store_delete_refresh_token(legacy_key).await;
        }
        let next_active_session = {
            let mut rt = self.state.write().await;
            if let Some(ref s) = target_sub {
                rt.sessions_by_sub.remove(s);
            } else {
                rt.sessions_by_sub.clear();
            }
            if target_sub.as_deref() == (!cfg.subject_id.trim().is_empty()).then_some(cfg.subject_id.trim())
                || target_sub.is_none()
            {
                if let Some(tx) = rt.pending_cancel_tx.take() {
                    let _ = tx.send(());
                }
                rt.login_in_progress = false;
                rt.pending_auth_url = None;
                rt.needs_reauth = false;
                rt.last_error = None;
                if let Some(next_sess) = rt.sessions_by_sub.values().next().cloned() {
                    rt.access_token = Some(next_sess.access_token.clone());
                    rt.id_token = next_sess.id_token.clone();
                    rt.access_token_expires_at_ms = next_sess.access_token_expires_at_ms;
                    rt.profile = Some(next_sess.profile.clone());
                    Some(next_sess.profile)
                } else {
                    rt.access_token = None;
                    rt.id_token = None;
                    rt.access_token_expires_at_ms = None;
                    rt.profile = None;
                    None
                }
            } else {
                rt.profile.clone()
            }
        };

        let mut updated = cfg;
        if let Some(prof) = next_active_session {
            updated.connected = true;
            updated.subject_id = prof.sub;
            updated.account_email = prof.email.unwrap_or_default();
            updated.account_name = prof.name.unwrap_or_default();
            updated.preferred_username = prof.preferred_username.unwrap_or_default();
            updated.picture_url = prof.picture.unwrap_or_default();
        } else {
            updated.connected = false;
            updated.subject_id.clear();
            updated.account_email.clear();
            updated.account_name.clear();
            updated.preferred_username.clear();
            updated.picture_url.clear();
        }
        let vault = self.vault.clone();
        tokio::task::spawn_blocking(move || vault.set_skillpass_auth(updated)).await??;

        Ok(self.status().await)
    }

    /// Internal Rust-only helper for native API callers; never exposed over daemon JSON API.
    pub async fn access_token(&self) -> Result<Zeroizing<String>> {
        self.ensure_access_token().await
    }

    /// Requests a short-lived one-time web session bootstrap ticket URL from `skillpass.id`
    /// using the active native OAuth access token. Returns `None` gracefully until the IdP
    /// deploys `POST /api/auth/native-session-ticket`.
    pub async fn request_web_session_ticket(&self, return_to: &str) -> Option<String> {
        let access_token = self.ensure_access_token().await.ok()?;
        let cfg = self.vault.get_skillpass_auth();
        let issuer = cfg.issuer_url.trim().trim_end_matches('/').to_string();
        let issuer_parsed = url::Url::parse(&issuer).ok()?;
        let issuer_host = issuer_parsed.host_str()?.to_ascii_lowercase();
        let allowed_issuer = issuer_parsed.scheme() == "https"
            || (issuer_parsed.scheme() == "http"
                && matches!(issuer_host.as_str(), "127.0.0.1" | "localhost"));
        if !allowed_issuer {
            return None;
        }
        let endpoint = format!("{issuer}/api/auth/native-session-ticket");
        let client = net::build_http_client(
            Some("SkillPass-WebPass-SSO/2.51.2"),
            std::time::Duration::from_secs(3),
        );
        let body = serde_json::json!({ "return_to": return_to }).to_string();
        let resp = client
            .post(&endpoint)
            .bearer_auth(access_token.as_str())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().await.ok()?;
        let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        let ticket_url = val.get("ticket_url").and_then(|v| v.as_str())?.trim();
        let parsed = url::Url::parse(ticket_url).ok()?;
        if parsed.scheme() != issuer_parsed.scheme() {
            return None;
        }
        if parsed.host_str().map(|h| h.to_ascii_lowercase()) != Some(issuer_host) {
            return None;
        }
        Some(parsed.to_string())
    }

    /// Returns a short-lived SkillPass.ID assertion for trusted first-party sibling desktop apps.
    /// Keeps rotating Ory Hydra refresh tokens owned exclusively by SkillPass Space App.
    pub async fn sibling_assertion(&self) -> Result<SiblingSsoAssertionDto> {
        let access_token = self.ensure_access_token().await?;
        let cfg = self.vault.get_skillpass_auth();
        let (id_token, expires_at_ms, mut profile) = {
            let rt = self.state.read().await;
            (
                rt.id_token.clone(),
                rt.access_token_expires_at_ms,
                rt.profile.clone(),
            )
        };
        if profile.is_none() {
            let _ = self.fetch_userinfo().await;
            let rt = self.state.read().await;
            profile = rt.profile.clone();
        }
        if profile.is_none() && (!cfg.subject_id.is_empty() || !cfg.account_email.is_empty()) {
            profile = Some(SkillPassUserProfile {
                sub: cfg.subject_id.clone(),
                name: None,
                email: (!cfg.account_email.is_empty()).then(|| cfg.account_email.clone()),
                email_verified: None,
                preferred_username: None,
                picture: None,
                membership_tier: None,
                entitlements: Vec::new(),
                is_superadmin: false,
            });
        }
        Ok(SiblingSsoAssertionDto {
            ok: true,
            issuer_url: cfg.issuer_url,
            client_id: cfg.client_id,
            access_token: access_token.to_string(),
            id_token: id_token.map(|z| z.to_string()).unwrap_or_default(),
            expires_at_ms,
            user: profile,
        })
    }

    async fn ensure_access_token(&self) -> Result<Zeroizing<String>> {
        {
            let rt = self.state.read().await;
            if let Some(ref tok) = rt.access_token
                && let Some(exp_ms) = rt.access_token_expires_at_ms
                && exp_ms > now_unix_ms().saturating_add(60_000)
            {
                return Ok(tok.clone());
            }
        }
        self.refresh_session(false).await?;
        let rt = self.state.read().await;
        rt.access_token
            .clone()
            .context("Access token unavailable after refresh")
    }

    async fn post_token_form(&self, url: &str, body: String) -> Result<TokenEndpointResponse> {
        let resp = self
            .send_with_retry(url, |cli| {
                let u = url.to_string();
                let b = body.clone();
                async move {
                    cli.post(&u)
                        .header("Content-Type", "application/x-www-form-urlencoded")
                        .body(b)
                        .send()
                        .await
                }
            })
            .await
            .with_context(|| format!("Failed to POST token request to {url}"))?;
        let status = resp.status();
        let bytes = resp.bytes().await?;
        if !status.is_success() {
            if let Ok(oauth_err) = serde_json::from_slice::<OAuthErrorBody>(&bytes) {
                bail!(
                    "{}: {}",
                    oauth_err.error,
                    oauth_err.error_description.unwrap_or_default()
                );
            }
            bail!(
                "Token endpoint error ({status}): {}",
                String::from_utf8_lossy(&bytes)
            );
        }
        serde_json::from_slice(&bytes).context("Invalid OAuth token response JSON")
    }

    async fn call_userinfo_endpoint(
        &self,
        userinfo_url: &str,
        access_token: &str,
    ) -> Result<SkillPassUserProfile> {
        let resp = self
            .send_with_retry(userinfo_url, |cli| {
                let u = userinfo_url.to_string();
                let tok = access_token.to_string();
                async move { cli.get(&u).bearer_auth(&tok).send().await }
            })
            .await
            .context("Failed to call userinfo endpoint")?;
        if !resp.status().is_success() {
            let st = resp.status();
            let text = resp.text().await.unwrap_or_default();
            bail!("UserInfo request failed ({st}): {text}");
        }
        let bytes = resp.bytes().await?;
        let raw: RawUserInfoResponse =
            serde_json::from_slice(&bytes).context("Invalid UserInfo JSON")?;
        let origin_base = Url::parse(userinfo_url)
            .ok()
            .and_then(|u| {
                let host = u.host_str()?;
                let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
                Some(format!("{}://{host}{port}", u.scheme()))
            })
            .unwrap_or_else(|| userinfo_url.to_string());
        let picture = pick_avatar_alias(
            raw.picture.as_deref(),
            raw.avatar_url.as_deref(),
            raw.avatar.as_deref(),
            raw.image.as_deref(),
            raw.photo_url.as_deref(),
            &origin_base,
        );
        Ok(SkillPassUserProfile {
            sub: raw.sub,
            name: raw.name,
            email: raw.email,
            email_verified: raw.email_verified,
            preferred_username: raw.preferred_username,
            picture,
            membership_tier: raw.membership_tier,
            entitlements: raw.entitlements,
            is_superadmin: raw.is_superadmin,
        })
    }

    async fn verify_id_token_with_refresh(
        &self,
        id_token: &str,
        jwks_uri: &str,
        issuer: &str,
        client_id: &str,
        expected_nonce: Option<&str>,
    ) -> Result<IdTokenClaims> {
        let jwks = self.get_jwks(jwks_uri, false).await?;
        let now = now_unix_secs();
        match verify_id_token(id_token, &jwks, issuer, client_id, expected_nonce, now) {
            Ok(claims) => Ok(claims),
            Err(JwtVerificationError::MissingKeyId(_)) => {
                let fresh = self.get_jwks(jwks_uri, true).await?;
                match verify_id_token(id_token, &fresh, issuer, client_id, expected_nonce, now) {
                    Ok(claims) => Ok(claims),
                    Err(JwtVerificationError::MissingKeyId(kid)) => {
                        bail!("ID token signing key '{kid}' not found in JWKS")
                    }
                    Err(JwtVerificationError::Other(e)) => Err(e),
                }
            }
            Err(JwtVerificationError::Other(e)) => Err(e),
        }
    }

    async fn get_jwks(&self, jwks_uri: &str, force_refresh: bool) -> Result<JwkSet> {
        if !force_refresh
            && let Some(cached) = self.jwks_cache.read().await.get(jwks_uri).cloned()
        {
            return Ok(cached);
        }
        let resp = self
            .send_with_retry(jwks_uri, |cli| {
                let u = jwks_uri.to_string();
                async move { cli.get(&u).send().await }
            })
            .await
            .with_context(|| format!("Failed to fetch JWKS from {jwks_uri}"))?;
        if !resp.status().is_success() {
            let st = resp.status();
            bail!("JWKS fetch failed ({st})");
        }
        let bytes = resp.bytes().await?;
        let jwks: JwkSet = serde_json::from_slice(&bytes).context("Invalid JWKS JSON")?;
        self.jwks_cache
            .write()
            .await
            .insert(jwks_uri.to_string(), jwks.clone());
        Ok(jwks)
    }
}

#[allow(dead_code)]
fn macos_app_bundle_for_exe(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    exe.ancestors()
        .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
        .map(|p| p.to_path_buf())
}

fn bring_desktop_app_to_front() {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        if std::process::Command::new("open")
            .args(["-b", "space.skillpass.desktop"])
            .spawn()
            .is_err()
            && let Ok(exe) = std::env::current_exe()
            && let Some(bundle) = macos_app_bundle_for_exe(&exe)
        {
            let _ = std::process::Command::new("open").arg(bundle).spawn();
        }
        let _ = std::process::Command::new("osascript")
            .args(["-e", r#"tell application id "space.skillpass.desktop" to activate"#])
            .spawn();
    }
}

fn escape_html_text(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn render_callback_html(ok: bool, title: &str, body: &str) -> String {
    let badge_bg = if ok { "#10b981" } else { "#ef4444" };
    let symbol = if ok { "✓" } else { "!" };
    let title_esc = escape_html_text(title);
    let body_esc = escape_html_text(body);
    let (return_btn, auto_bounce_script) = if ok {
        (
            r#"<a id="sp-return-btn" class="btn" href="space.skillpass.desktop://auth-done">Vissza a SkillPass Space-be</a>"#,
            r#"<script>(function(){try{var ua=navigator.userAgent||"";var intentUrl="intent://auth-done#Intent;scheme=space.skillpass.desktop;package=space.skillpass.desktop;end";var schemeUrl="space.skillpass.desktop://auth-done";var btn=document.getElementById("sp-return-btn");if(/Android/i.test(ua)){if(btn)btn.href=intentUrl;setTimeout(function(){window.location.href=intentUrl;},180);setTimeout(function(){window.location.href=schemeUrl;},900);}else if(/iPhone|iPad|iPod/i.test(ua)){setTimeout(function(){window.location.href=schemeUrl;},200);}else{setTimeout(function(){try{var f=document.createElement("iframe");f.style.display="none";f.src=schemeUrl;document.body.appendChild(f);}catch(e){}},220);setTimeout(function(){try{window.close();}catch(e){}},650);}}catch(e){}})();</script>"#,
        )
    } else {
        ("", "")
    };
    format!(
        r#"<!doctype html>
<html lang="hu">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SkillPass.ID — {title_esc}</title>
  <style>
    body {{
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #0d1117; color: #f0f6fc;
      display: grid; place-items: center; min-height: 100vh; padding: 16px;
    }}
    .card {{
      background: #161b22; border: 1px solid #30363d; border-radius: 14px;
      padding: 28px 28px; max-width: 440px; text-align: center;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }}
    .badge {{
      width: 48px; height: 48px; border-radius: 999px; margin: 0 auto 14px;
      display: grid; place-items: center; font-size: 24px; font-weight: 700;
      background: {badge_bg}; color: #fff;
    }}
    h1 {{ font-size: 19px; margin: 0 0 8px; }}
    p {{ font-size: 14px; line-height: 1.5; color: #9ca3af; margin: 0; }}
    .btn {{
      display: inline-block; margin-top: 18px; padding: 10px 18px;
      border-radius: 10px; background: #2563eb; color: #fff;
      font-size: 14px; font-weight: 600; text-decoration: none;
    }}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">{symbol}</div>
    <h1>{title_esc}</h1>
    <p>{body_esc}</p>
    {return_btn}
  </div>
  {auto_bounce_script}
</body>
</html>"#
    )
}

async fn retry_transient_async<T, E, F, Fut>(
    is_transient: fn(&E) -> bool,
    delays_ms: &[u64],
    mut op: F,
) -> std::result::Result<T, E>
where
    F: FnMut(usize) -> Fut,
    Fut: std::future::Future<Output = std::result::Result<T, E>>,
{
    let mut attempt = 0usize;
    loop {
        match op(attempt).await {
            Ok(v) => return Ok(v),
            Err(err) if is_transient(&err) && attempt < delays_ms.len() => {
                let delay = delays_ms[attempt];
                tracing::warn!(
                    attempt = attempt + 1,
                    delay_ms = delay,
                    "Transient OIDC HTTP/DNS failure; rebuilding HTTP client and retrying"
                );
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Form;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::IntoResponse;
    use axum::routing::post;
    use axum::Json;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct MockBrowser {
        last_url: std::sync::Mutex<Option<String>>,
    }

    impl MockBrowser {
        fn new() -> Self {
            Self {
                last_url: std::sync::Mutex::new(None),
            }
        }
    }

    impl BrowserOpener for MockBrowser {
        fn open(&self, url: &str) -> Result<()> {
            *self.last_url.lock().unwrap() = Some(url.to_string());
            Ok(())
        }
    }

    struct MockOidcState {
        issuer: String,
        keypair: Ed25519KeyPair,
        jwk: Jwk,
        codes: Mutex<HashMap<String, (String, String, String)>>,
        active_refresh: Mutex<HashSet<String>>,
        revoked_refresh: Mutex<HashSet<String>>,
        token_calls: AtomicUsize,
        revoke_calls: AtomicUsize,
        force_invalid_grant: Mutex<bool>,
    }

    impl MockOidcState {
        fn new(issuer: String) -> Self {
            let rng = SystemRandom::new();
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
            let keypair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
            let pub_bytes = keypair.public_key().as_ref();
            let jwk = Jwk {
                kty: "OKP".to_string(),
                kid: Some("mock-ed25519-1".to_string()),
                alg: Some("EdDSA".to_string()),
                crv: Some("Ed25519".to_string()),
                n: None,
                e: None,
                x: Some(URL_SAFE_NO_PAD.encode(pub_bytes)),
                y: None,
            };
            Self {
                issuer,
                keypair,
                jwk,
                codes: Mutex::new(HashMap::new()),
                active_refresh: Mutex::new(HashSet::new()),
                revoked_refresh: Mutex::new(HashSet::new()),
                token_calls: AtomicUsize::new(0),
                revoke_calls: AtomicUsize::new(0),
                force_invalid_grant: Mutex::new(false),
            }
        }

        fn sign_id_token(&self, client_id: &str, nonce: Option<&str>, exp: u64) -> String {
            let header = serde_json::json!({
                "alg": "EdDSA",
                "typ": "JWT",
                "kid": "mock-ed25519-1"
            });
            let mut payload = serde_json::json!({
                "iss": self.issuer,
                "sub": "user-uuid-42",
                "aud": client_id,
                "exp": exp,
                "name": "Kerek Teszt",
                "email": "kerek@skillpass.id",
                "email_verified": true
            });
            if let Some(n) = nonce {
                payload["nonce"] = serde_json::json!(n);
            }
            let h = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).unwrap());
            let p = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
            let signing_input = format!("{h}.{p}");
            let sig = self.keypair.sign(signing_input.as_bytes());
            let s = URL_SAFE_NO_PAD.encode(sig.as_ref());
            format!("{signing_input}.{s}")
        }
    }

    async fn spawn_mock_oidc() -> (String, Arc<MockOidcState>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let issuer = format!("http://127.0.0.1:{}", addr.port());
        let st = Arc::new(MockOidcState::new(issuer.clone()));
        let st_clone = st.clone();

        async fn discovery(State(st): State<Arc<MockOidcState>>) -> Json<serde_json::Value> {
            Json(serde_json::json!({
                "issuer": st.issuer,
                "authorization_endpoint": format!("{}/oauth2/auth", st.issuer),
                "token_endpoint": format!("{}/oauth2/token", st.issuer),
                "userinfo_endpoint": format!("{}/userinfo", st.issuer),
                "jwks_uri": format!("{}/.well-known/jwks.json", st.issuer),
                "revocation_endpoint": format!("{}/oauth2/revoke", st.issuer),
                "end_session_endpoint": format!("{}/oauth2/sessions/logout", st.issuer),
            }))
        }

        async fn jwks(State(st): State<Arc<MockOidcState>>) -> Json<serde_json::Value> {
            Json(serde_json::json!({ "keys": [st.jwk] }))
        }

        async fn token(
            State(st): State<Arc<MockOidcState>>,
            Form(form): Form<HashMap<String, String>>,
        ) -> axum::response::Response {
            st.token_calls.fetch_add(1, Ordering::SeqCst);
            let grant = form.get("grant_type").map(String::as_str).unwrap_or("");
            let client_id = form.get("client_id").cloned().unwrap_or_default();

            if grant == "authorization_code" {
                let code = form.get("code").cloned().unwrap_or_default();
                let redirect_uri = form.get("redirect_uri").cloned().unwrap_or_default();
                let verifier = form.get("code_verifier").cloned().unwrap_or_default();
                let stored = st.codes.lock().await.remove(&code);
                let Some((exp_redirect, exp_challenge, nonce)) = stored else {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "invalid_grant" })),
                    )
                        .into_response();
                };
                if exp_redirect != redirect_uri || pkce_challenge_s256(&verifier) != exp_challenge {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "invalid_grant", "error_description": "PKCE mismatch" })),
                    )
                        .into_response();
                }
                let refresh = format!("rt-{}", random_base64url(12));
                st.active_refresh.lock().await.insert(refresh.clone());
                let id_token = st.sign_id_token(&client_id, Some(&nonce), now_unix_secs() + 3600);
                return Json(serde_json::json!({
                    "access_token": format!("at-{}", random_base64url(12)),
                    "refresh_token": refresh,
                    "id_token": id_token,
                    "expires_in": 3600,
                    "token_type": "Bearer"
                }))
                .into_response();
            }

            if grant == "refresh_token" {
                if *st.force_invalid_grant.lock().await {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "invalid_grant", "error_description": "Revoked in account center" })),
                    )
                        .into_response();
                }
                let rtok = form.get("refresh_token").cloned().unwrap_or_default();
                let mut active = st.active_refresh.lock().await;
                if !active.remove(&rtok) {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "invalid_grant", "error_description": "Refresh token reused or unknown" })),
                    )
                        .into_response();
                }
                let next_rt = format!("rt-{}", random_base64url(12));
                active.insert(next_rt.clone());
                let id_token = st.sign_id_token(&client_id, None, now_unix_secs() + 3600);
                return Json(serde_json::json!({
                    "access_token": format!("at-{}", random_base64url(12)),
                    "refresh_token": next_rt,
                    "id_token": id_token,
                    "expires_in": 3600,
                    "token_type": "Bearer"
                }))
                .into_response();
            }

            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "unsupported_grant_type" })),
            )
                .into_response()
        }

        async fn userinfo(headers: HeaderMap) -> axum::response::Response {
            if headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.starts_with("Bearer at-"))
                .unwrap_or(false)
            {
                Json(serde_json::json!({
                    "sub": "user-uuid-42",
                    "name": "Kerek Teszt",
                    "email": "kerek@skillpass.id",
                    "email_verified": true,
                    "preferred_username": "kerek"
                }))
                .into_response()
            } else {
                StatusCode::UNAUTHORIZED.into_response()
            }
        }

        async fn revoke(
            State(st): State<Arc<MockOidcState>>,
            Form(form): Form<HashMap<String, String>>,
        ) -> StatusCode {
            st.revoke_calls.fetch_add(1, Ordering::SeqCst);
            if let Some(tok) = form.get("token") {
                st.active_refresh.lock().await.remove(tok);
                st.revoked_refresh.lock().await.insert(tok.clone());
            }
            StatusCode::OK
        }

        let app = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/.well-known/jwks.json", get(jwks))
            .route("/oauth2/token", post(token))
            .route("/userinfo", get(userinfo))
            .route("/oauth2/revoke", post(revoke))
            .with_state(st);

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        (issuer, st_clone)
    }

    #[tokio::test]
    async fn pkce_login_state_check_refresh_mutex_invalid_grant_and_logout() {
        let tmp = std::env::temp_dir().join(format!("skillpass_auth_test_{}", random_base64url(6)));
        let _ = std::fs::remove_dir_all(&tmp);
        let vault = VaultManager::open(tmp.join("vault")).unwrap();
        let store = Arc::new(MemoryTokenStore::new());
        let browser = Arc::new(MockBrowser::new());
        let svc = SkillPassAuthService::with_dependencies(vault, store.clone(), browser.clone());

        let (issuer, mock) = spawn_mock_oidc().await;
        let cfg = SkillPassAuthConfig {
            issuer_url: issuer.clone(),
            client_id: "skillpass-space".to_string(),
            allow_insecure_http_issuer: true,
            ..SkillPassAuthConfig::default()
        };
        svc.update_config(cfg.clone()).await.unwrap();

        // 1. Wrong state must be rejected cleanly
        let started_bad = svc.start_login().await.unwrap();
        let auth_parsed = Url::parse(&started_bad.auth_url).unwrap();
        let redirect_uri = auth_parsed
            .query_pairs()
            .find(|(k, _)| k == "redirect_uri")
            .unwrap()
            .1
            .to_string();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let bad_cb = client
            .get(format!("{redirect_uri}?code=abc&state=WRONG_STATE"))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_cb.status(), StatusCode::OK);
        tokio::time::sleep(Duration::from_millis(180)).await;
        let st_after_bad = svc.status().await;
        assert!(!st_after_bad.authenticated);
        assert!(
            st_after_bad
                .last_error
                .as_deref()
                .unwrap_or("")
                .contains("state mismatch")
        );

        // 2. Full PKCE S256 login flow
        let started = svc.start_login().await.unwrap();
        let parsed = Url::parse(&started.auth_url).unwrap();
        let qmap: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(qmap.get("code_challenge_method").map(String::as_str), Some("S256"));
        let code = "auth-code-1".to_string();
        mock.codes.lock().await.insert(
            code.clone(),
            (
                qmap["redirect_uri"].clone(),
                qmap["code_challenge"].clone(),
                qmap["nonce"].clone(),
            ),
        );
        let ok_cb = client
            .get(format!(
                "{}?code={}&state={}",
                qmap["redirect_uri"], code, qmap["state"]
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(ok_cb.status(), StatusCode::OK);
        tokio::time::sleep(Duration::from_millis(250)).await;

        let logged_in = svc.status().await;
        assert!(logged_in.authenticated, "error: {:?}", logged_in.last_error);
        assert!(logged_in.connected);
        assert!(logged_in.has_refresh_token);
        assert_eq!(logged_in.user.as_ref().unwrap().email.as_deref(), Some("kerek@skillpass.id"));
        assert_eq!(
            logged_in.user.as_ref().unwrap().preferred_username.as_deref(),
            Some("kerek")
        );

        let account_key = token_account_key_for_sub(
            &cfg,
            logged_in.user.as_ref().map(|u| u.sub.as_str()),
        );
        let first_rt = store.get_refresh_token(&account_key).unwrap().unwrap();
        let first_at = svc.access_token().await.unwrap();

        // 3. Concurrent refresh calls when access token is expired must serialize behind mutex
        {
            let mut rt = svc.state.write().await;
            rt.access_token_expires_at_ms = Some(1);
        }
        mock.token_calls.store(0, Ordering::SeqCst);
        let (r1, r2, r3, r4, r5) = tokio::join!(
            svc.access_token(),
            svc.access_token(),
            svc.access_token(),
            svc.access_token(),
            svc.access_token()
        );
        assert_eq!(mock.token_calls.load(Ordering::SeqCst), 1);
        for res in [r1, r2, r3, r4, r5] {
            let tok = res.unwrap();
            assert_ne!(tok.as_str(), first_at.as_str());
        }
        let rotated_rt = store.get_refresh_token(&account_key).unwrap().unwrap();
        assert_ne!(rotated_rt.as_str(), first_rt.as_str());

        // 4. Explicit force refresh rotates again cleanly
        svc.refresh_session(true).await.unwrap();
        let rotated_rt2 = store.get_refresh_token(&account_key).unwrap().unwrap();
        assert_ne!(rotated_rt2.as_str(), rotated_rt.as_str());

        // 5. invalid_grant deletes refresh token & marks needs_reauth
        *mock.force_invalid_grant.lock().await = true;
        let err = svc.refresh_session(true).await.unwrap_err();
        assert!(err.to_string().contains("invalid_grant"));
        assert!(store.get_refresh_token(&account_key).unwrap().is_none());
        let st_revoked = svc.status().await;
        assert!(!st_revoked.authenticated);
        assert!(st_revoked.needs_reauth);

        // 6. Re-login then logout -> revokes + empties store
        *mock.force_invalid_grant.lock().await = false;
        let started2 = svc.start_login().await.unwrap();
        let parsed2 = Url::parse(&started2.auth_url).unwrap();
        let qmap2: HashMap<String, String> = parsed2.query_pairs().into_owned().collect();
        mock.codes.lock().await.insert(
            "auth-code-2".to_string(),
            (
                qmap2["redirect_uri"].clone(),
                qmap2["code_challenge"].clone(),
                qmap2["nonce"].clone(),
            ),
        );
        let _ = client
            .get(format!(
                "{}?code=auth-code-2&state={}",
                qmap2["redirect_uri"], qmap2["state"]
            ))
            .send()
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(svc.status().await.authenticated);

        let st_out = svc
            .logout(LogoutRequest {
                revoke: true,
                browser_logout: false,
                sub: None,
            })
            .await
            .unwrap();
        assert!(!st_out.authenticated);
        assert!(!st_out.connected);
        assert!(!st_out.has_refresh_token);
        assert_eq!(mock.revoke_calls.load(Ordering::SeqCst), 1);
        assert!(store.get_refresh_token(&account_key).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn jwt_verification_rejects_tampered_nonce_aud_and_expired() {
        let (_issuer, mock) = spawn_mock_oidc().await;
        let jwks = JwkSet {
            keys: vec![mock.jwk.clone()],
        };
        let now = now_unix_secs();
        let good = mock.sign_id_token("skillpass-space", Some("nonce-1"), now + 300);

        assert!(
            verify_id_token(&good, &jwks, &mock.issuer, "skillpass-space", Some("nonce-1"), now)
                .is_ok()
        );
        assert!(
            verify_id_token(&good, &jwks, &mock.issuer, "skillpass-space", Some("wrong"), now)
                .is_err()
        );
        assert!(
            verify_id_token(&good, &jwks, &mock.issuer, "other-client", Some("nonce-1"), now)
                .is_err()
        );

        let expired = mock.sign_id_token("skillpass-space", Some("nonce-1"), now.saturating_sub(500));
        assert!(
            verify_id_token(&expired, &jwks, &mock.issuer, "skillpass-space", Some("nonce-1"), now)
                .is_err()
        );

        let mut parts: Vec<String> = good.split('.').map(String::from).collect();
        parts[2] = URL_SAFE_NO_PAD.encode(b"tampered-signature");
        let tampered = parts.join(".");
        assert!(
            verify_id_token(&tampered, &jwks, &mock.issuer, "skillpass-space", Some("nonce-1"), now)
                .is_err()
        );
    }

    #[test]
    fn end_session_url_has_only_id_token_hint() {
        let with_tok = build_end_session_url(
            "https://skillpass.id/oauth2/sessions/logout",
            Some("id-tok-123"),
        )
        .unwrap();
        assert!(with_tok.contains("id_token_hint=id-tok-123"));
        assert!(!with_tok.contains("post_logout_redirect_uri"));
        assert!(!with_tok.contains("state="));

        let no_tok =
            build_end_session_url("https://skillpass.id/oauth2/sessions/logout", None).unwrap();
        assert_eq!(no_tok, "https://skillpass.id/oauth2/sessions/logout");
    }

    #[tokio::test]
    async fn status_never_blocks_tokio_on_hanging_token_store() {
        struct HangingTokenStore;

        impl TokenStore for HangingTokenStore {
            fn backend_name(&self) -> &'static str {
                "Hanging Mock Store"
            }

            fn get_refresh_token(&self, _account: &str) -> Result<Option<Zeroizing<String>>> {
                std::thread::sleep(Duration::from_millis(500));
                Ok(Some(Zeroizing::new("never-seen".to_string())))
            }

            fn set_refresh_token(&self, _account: &str, _token: &str) -> Result<()> {
                Ok(())
            }

            fn delete_refresh_token(&self, _account: &str) -> Result<()> {
                Ok(())
            }
        }

        let tmp = std::env::temp_dir().join(format!(
            "skillpass_auth_hanging_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let vault = VaultManager::open(tmp.clone()).unwrap();
        let svc = SkillPassAuthService::with_dependencies(
            vault,
            Arc::new(HangingTokenStore),
            Arc::new(SystemBrowserOpener),
        )
        .with_store_timeout(Duration::from_millis(60));

        let start = std::time::Instant::now();
        let (st, quick_task) = tokio::join!(svc.status(), async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            42usize
        });
        let elapsed = start.elapsed();
        assert_eq!(quick_task, 42);
        assert!(!st.has_refresh_token);
        assert!(
            elapsed < Duration::from_millis(250),
            "status() blocked too long on hanging token store: {elapsed:?}"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn android_deeplink_manual_callback_and_html_bounce_work() {
        let html = render_callback_html(true, "OK", "Done");
        assert!(html.contains("space.skillpass.desktop://auth-done"));
        assert!(html.contains("intent://auth-done#Intent;scheme=space.skillpass.desktop;package=space.skillpass.desktop;end"));

        let tmp = std::env::temp_dir().join(format!(
            "skillpass_auth_android_cb_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let vault = VaultManager::open(tmp.clone()).unwrap();
        let store = Arc::new(MemoryTokenStore::new());
        let browser = Arc::new(MockBrowser::new());
        let svc = SkillPassAuthService::with_dependencies(vault, store, browser);

        let (issuer, mock) = spawn_mock_oidc().await;
        svc.update_config(SkillPassAuthConfig {
            issuer_url: issuer,
            client_id: "skillpass-space".to_string(),
            allow_insecure_http_issuer: true,
            ..SkillPassAuthConfig::default()
        })
        .await
        .unwrap();

        let started = svc.start_login().await.unwrap();
        let parsed = Url::parse(&started.auth_url).unwrap();
        let qmap: HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        let code = "android-auth-code-1".to_string();
        mock.codes.lock().await.insert(
            code.clone(),
            (
                qmap["redirect_uri"].clone(),
                qmap["code_challenge"].clone(),
                qmap["nonce"].clone(),
            ),
        );

        let deep_link = format!(
            "space.skillpass.desktop:/callback?code={}&state={}",
            code, qmap["state"]
        );
        let st = svc.complete_manual_callback(&deep_link).await.unwrap();
        assert!(st.authenticated, "expected authenticated via deep link");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn transient_dns_retry_helper_succeeds_after_initial_failures() {
        let attempts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let a_clone = attempts.clone();
        let res: std::result::Result<&'static str, &'static str> = retry_transient_async(
            |err| *err == "transient_dns",
            &[5, 5, 5, 5],
            move |idx| {
                let a = a_clone.clone();
                async move {
                    a.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if idx < 2 {
                        Err("transient_dns")
                    } else {
                        Ok("connected")
                    }
                }
            },
        )
        .await;
        assert_eq!(res.unwrap(), "connected");
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 3);

        // Non-transient error stops immediately on first attempt
        let perm_attempts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let p_clone = perm_attempts.clone();
        let perm: std::result::Result<&'static str, &'static str> = retry_transient_async(
            |err| *err == "transient_dns",
            &[5, 5, 5],
            move |_| {
                let p = p_clone.clone();
                async move {
                    p.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Err("invalid_grant")
                }
            },
        )
        .await;
        assert_eq!(perm.unwrap_err(), "invalid_grant");
        assert_eq!(perm_attempts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn macos_app_bundle_helper_extracts_enclosing_bundle() {
        assert_eq!(
            macos_app_bundle_for_exe(std::path::Path::new(
                "/Applications/SkillPass Space.app/Contents/MacOS/skillpass-space"
            )),
            Some(std::path::PathBuf::from("/Applications/SkillPass Space.app"))
        );
        assert_eq!(
            macos_app_bundle_for_exe(std::path::Path::new("/tmp/target/debug/filepass-daemon")),
            None
        );
    }

    #[tokio::test]
    async fn refresh_recovers_when_concurrent_rotation_updated_keyring() {
        let (issuer, mock) = spawn_mock_oidc().await;
        let tmp = std::env::temp_dir().join(format!("fp_auth_race_{}", now_unix_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg = SkillPassAuthConfig {
            issuer_url: issuer,
            client_id: "skillpass-space".to_string(),
            allow_insecure_http_issuer: true,
            ..SkillPassAuthConfig::default()
        };
        let acct = token_account_key(&cfg);
        let store = Arc::new(MemoryTokenStore::new());
        store.set_refresh_token(&acct, "fresh-rt-2").unwrap();

        // Simulate a stale token on the first keyring read while MockOidc only accepts `fresh-rt-2`.
        mock.revoked_refresh.lock().await.insert("stale-rt-1".to_string());
        mock.active_refresh.lock().await.insert("fresh-rt-2".to_string());

        struct RaceSwappingStore {
            inner: Arc<MemoryTokenStore>,
            reads: AtomicUsize,
        }
        impl TokenStore for RaceSwappingStore {
            fn backend_name(&self) -> &'static str {
                "race-mock"
            }
            fn get_refresh_token(&self, account: &str) -> Result<Option<Zeroizing<String>>> {
                let n = self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if n == 0 {
                    Ok(Some(Zeroizing::new("stale-rt-1".to_string())))
                } else {
                    self.inner.get_refresh_token(account)
                }
            }
            fn set_refresh_token(&self, account: &str, token: &str) -> Result<()> {
                self.inner.set_refresh_token(account, token)
            }
            fn delete_refresh_token(&self, account: &str) -> Result<()> {
                self.inner.delete_refresh_token(account)
            }
        }
        let race_store = Arc::new(RaceSwappingStore {
            inner: store,
            reads: AtomicUsize::new(0),
        });
        let vault2 = VaultManager::open(tmp.join("vault2")).unwrap();
        let svc2 = SkillPassAuthService::with_dependencies(
            vault2,
            race_store,
            Arc::new(MockBrowser::new()),
        );
        svc2.update_config(cfg).await.unwrap();

        let st = svc2
            .refresh_session(true)
            .await
            .expect("should recover with rotated token");
        assert!(st.authenticated);
        assert!(!st.needs_reauth);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn browser_detection_includes_default_and_copy_only_without_launching() {
        let list = detect_installed_browsers();
        assert!(list.iter().any(|b| b.id == "default" && b.is_default));
        assert!(list.iter().any(|b| b.id == "copy_only"));
        let opener = SystemBrowserOpener;
        opener
            .open_with_browser("https://skillpass.id/oauth2/auth?client_id=test", Some("copy_only"))
            .expect("copy_only should validate URL without spawning browser");
        assert!(
            opener
                .open_with_browser("file:///etc/passwd", Some("copy_only"))
                .is_err()
        );
    }

    #[test]
    fn superadmin_check_requires_verified_email() {
        assert!(compute_verified_superadmin(Some("istvan.kerek@gmail.com"), Some(true), false));
        assert!(compute_verified_superadmin(Some("Istvan.Kerek@GMAIL.com"), Some(true), false));
        assert!(!compute_verified_superadmin(Some("istvan.kerek@gmail.com"), Some(false), false));
        assert!(!compute_verified_superadmin(Some("istvan.kerek@gmail.com"), None, true));
        assert!(!compute_verified_superadmin(Some("other@example.com"), Some(true), false));
        assert!(compute_verified_superadmin(Some("admin@skillpass.id"), Some(true), true));
    }

    #[test]
    fn normalize_avatar_url_supports_relative_and_aliases() {
        assert_eq!(
            normalize_avatar_url(Some("https://skillpass.id/img/a.jpg"), "https://skillpass.id"),
            Some("https://skillpass.id/img/a.jpg".to_string())
        );
        assert_eq!(
            normalize_avatar_url(Some("/uploads/ava.png"), "https://skillpass.id/"),
            Some("https://skillpass.id/uploads/ava.png".to_string())
        );
        assert_eq!(
            normalize_avatar_url(Some("javascript:alert(1)"), "https://skillpass.id"),
            None
        );
        assert_eq!(
            pick_avatar_alias(
                None,
                Some("/avatars/user1.webp"),
                None,
                None,
                None,
                "https://skillpass.id"
            ),
            Some("https://skillpass.id/avatars/user1.webp".to_string())
        );
    }

    #[tokio::test]
    async fn multi_account_switch_preserves_other_accounts() {
        let tmp = std::env::temp_dir().join(format!("fp_auth_multi_{}", now_unix_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let vault = VaultManager::open(tmp.join("vault")).unwrap();
        let cfg = SkillPassAuthConfig {
            issuer_url: "http://127.0.0.1:9".to_string(),
            client_id: "skillpass-space".to_string(),
            ..SkillPassAuthConfig::default()
        };
        vault.set_skillpass_auth(cfg.clone()).unwrap();
        let store = Arc::new(MemoryTokenStore::new());
        let key_a = token_account_key_for_sub(&cfg, Some("sub-a"));
        let key_b = token_account_key_for_sub(&cfg, Some("sub-b"));
        store.set_refresh_token(&key_a, "rt-a").unwrap();
        store.set_refresh_token(&key_b, "rt-b").unwrap();

        let svc = SkillPassAuthService::with_dependencies(
            vault,
            store.clone(),
            Arc::new(SystemBrowserOpener),
        );
        let prof_a = SkillPassUserProfile {
            sub: "sub-a".to_string(),
            name: Some("Alice".to_string()),
            email: Some("alice@skillpass.id".to_string()),
            email_verified: Some(true),
            preferred_username: Some("alice".to_string()),
            picture: Some("https://skillpass.id/img/alice.png".to_string()),
            membership_tier: None,
            entitlements: Vec::new(),
            is_superadmin: false,
        };
        let prof_b = SkillPassUserProfile {
            sub: "sub-b".to_string(),
            name: Some("Bob".to_string()),
            email: Some("bob@skillpass.id".to_string()),
            email_verified: Some(true),
            preferred_username: Some("bob".to_string()),
            picture: Some("https://skillpass.id/img/bob.png".to_string()),
            membership_tier: None,
            entitlements: Vec::new(),
            is_superadmin: false,
        };

        let st_a = svc.switch_active_account(Some("sub-a"), Some(prof_a)).await.unwrap();
        assert_eq!(st_a.user.as_ref().unwrap().sub, "sub-a");
        assert_eq!(
            st_a.user.as_ref().unwrap().picture.as_deref(),
            Some("https://skillpass.id/img/alice.png")
        );

        let st_b = svc.switch_active_account(Some("sub-b"), Some(prof_b)).await.unwrap();
        assert_eq!(st_b.user.as_ref().unwrap().sub, "sub-b");
        assert!(svc.has_stored_session_for_sub("sub-a").await);
        assert!(svc.has_stored_session_for_sub("sub-b").await);

        let st_local = svc.switch_active_account(None, None).await.unwrap();
        assert!(!st_local.authenticated);
        assert!(store.get_refresh_token(&key_a).unwrap().is_some());
        assert!(store.get_refresh_token(&key_b).unwrap().is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
