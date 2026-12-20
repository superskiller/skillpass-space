//! `ConnectPass`: Multi-channel Connectors (Telegram, Microsoft Teams, Slack, Email, WhatsApp,
//! SMS, Call/SIP, Messenger, Mobile Push, TalkPass, MCP Server, REST API, Webhooks),
//! Vault/Device-Sealed Credentials, Real Auth-Aware Verification, Outbound Dispatch & Sync.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use filepass_vault::{
    ConnectChannelDto, ConnectMessageDto, CreateConnectMessageReq, RoleAccessEvalReq,
    UpdateConnectMessageReq, UpsertConnectChannelReq,
};

use crate::monitor::MonitorAlertEventDto;
use crate::{AppState, api_err, record_audit_event};

static TELEGRAM_POLL_IN_FLIGHT: OnceLock<AtomicBool> = OnceLock::new();

#[derive(Debug, Deserialize)]
pub struct MessagesListQuery {
    pub limit: Option<usize>,
    pub actor_role_id: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct TelegramProbeReq {
    #[serde(default)]
    pub channel_id: Option<String>,
    #[serde(default)]
    pub secret_value: Option<String>,
    #[serde(default)]
    pub endpoint_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TelegramBotInfo {
    pub id: i64,
    pub first_name: String,
    #[serde(default)]
    pub username: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TelegramDiscoveredChat {
    pub chat_id: String,
    pub title: String,
    pub chat_type: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TelegramSendResult {
    pub telegram_message_id: i64,
    pub chat_id: String,
    pub chat_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TelegramSyncSummary {
    pub bot: Option<TelegramBotInfo>,
    pub imported_count: usize,
    pub total_updates_seen: usize,
    pub discovered_chats: Vec<TelegramDiscoveredChat>,
    pub updated_channel: Option<ConnectChannelDto>,
    pub new_messages: Vec<(ConnectMessageDto, String, String, String, String, String)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct OutboundDispatchResult {
    pub delivered: bool,
    pub external_id: String,
    pub target_label: String,
    pub extra_meta: Value,
}

// ---------------------------------------------------------------------------
// Generic Auth, Crypto & Parsing Helpers
// ---------------------------------------------------------------------------

pub(crate) fn hmac_sha256_hex(secret: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(secret);
        key_block[..hashed.len()].copy_from_slice(&hashed);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    hex::encode(outer.finalize())
}

pub(crate) fn base64_encode_std(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn redact_secrets(msg: &str, secrets: &[Option<&str>]) -> String {
    let mut out = msg.to_string();
    for secret in secrets {
        if let Some(s) = secret.map(str::trim).filter(|v| !v.is_empty()) {
            out = out.replace(s, "***");
        }
    }
    out
}

fn redact_secret(msg: &str, secret: Option<&str>) -> String {
    redact_secrets(msg, &[secret])
}

fn sanitize_telegram_err(msg: &str, token: &str) -> String {
    redact_secret(msg, Some(token))
}

fn parse_config_map(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn cfg_str<'a>(cfg: &'a Map<String, Value>, key: &str) -> &'a str {
    cfg.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
}

fn parse_headers_json(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw) {
        for (k, v) in obj {
            let key = k.trim();
            if key.is_empty() {
                continue;
            }
            let val = match v {
                Value::String(s) => s,
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            map.insert(key.to_string(), val);
        }
    }
    map
}

fn split_shell_args(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in raw.chars() {
        match (quote, ch) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => quote = Some(ch),
            (None, c) if c.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

async fn resolve_channel_secret_opt(
    state: &AppState,
    ch: &ConnectChannelDto,
) -> anyhow::Result<Option<String>> {
    if ch.vault_secret_key.trim().is_empty() {
        return Ok(None);
    }
    let vault = state.vault.clone();
    let skey = ch.vault_secret_key.clone();
    let plain = tokio::task::spawn_blocking(move || vault.get_connect_secret_plaintext(&skey))
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))??;
    Ok(Some(plain))
}

fn egress_guard(state: &AppState, service: &str, url: &str) -> anyhow::Result<()> {
    crate::enforce_outbound_egress(state, service, url).map_err(|_| {
        anyhow::anyhow!(
            "A Helyi / Air-Gapped tűzfal tiltja a külső kapcsolatokat ({url}). Kapcsold át a Hálózati Módot."
        )
    })
}

async fn fetch_oauth2_client_token(
    state: &AppState,
    token_url: &str,
    client_id: &str,
    client_secret: &str,
    scope: &str,
) -> anyhow::Result<String> {
    if token_url.trim().is_empty() || client_id.trim().is_empty() || client_secret.trim().is_empty() {
        anyhow::bail!("Az OAuth2 hitelesítéshez Token URL, Client ID és Client Secret szükséges.");
    }
    egress_guard(state, "connectpass_oauth2", token_url)?;
    let client = filepass_auth::net::build_http_client(
        Some("SkillPass-ConnectPass/2.16"),
        Duration::from_secs(12),
    );
    let mut params = vec![
        ("grant_type", "client_credentials".to_string()),
        ("client_id", client_id.trim().to_string()),
        ("client_secret", client_secret.trim().to_string()),
    ];
    if !scope.trim().is_empty() {
        params.push(("scope", scope.trim().to_string()));
    }
    let body_str = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(params)
        .finish();
    let resp = client
        .post(token_url.trim())
        .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body_str)
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("OAuth2 token lekérés hiba: {}", redact_secret(&e.to_string(), Some(client_secret))))?;
    let status = resp.status();
    let bytes = resp.bytes().await?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|e| anyhow::anyhow!("Érvénytelen OAuth2 token JSON (HTTP {}): {e}", status.as_u16()))?;
    if !status.is_success() {
        let err_desc = json
            .get("error_description")
            .or_else(|| json.get("error"))
            .and_then(|v| v.as_str())
            .unwrap_or("OAuth2 hiba");
        anyhow::bail!("OAuth2 token elutasítva (HTTP {}): {}", status.as_u16(), redact_secret(err_desc, Some(client_secret)));
    }
    json.get("access_token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("Hiányzik az access_token az OAuth2 válaszból."))
}

async fn apply_http_auth_headers(
    state: &AppState,
    mut req: reqwest::RequestBuilder,
    auth_mode: &str,
    cfg: &Map<String, Value>,
    secret_opt: Option<&str>,
    body_bytes: &[u8],
) -> anyhow::Result<reqwest::RequestBuilder> {
    let mode = auth_mode.trim();
    match mode {
        "" | "none" | "local_push" | "smtp_none" | "sip_none" | "ntfy_none" | "skillpass_mobile" | "talkpass" => {}
        "bearer" | "bot_token" | "meta_cloud" | "meta_page_token" | "resend_api" | "ntfy_token" => {
            let sec = secret_opt
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("A választott hitelesítéshez ({mode}) Token / API Kulcs megadása kötelező."))?;
            req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", sec.trim()));
        }
        "api_key_header" => {
            let sec = secret_opt
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Hiányzik az API kulcs a fejléc hitelesítéshez."))?;
            let hdr_name = cfg_str(cfg, "api_key_header");
            let hdr = if hdr_name.is_empty() { "X-API-Key" } else { hdr_name };
            req = req.header(hdr, sec.trim());
        }
        "basic" | "ntfy_basic" | "twilio" | "twilio_voice" => {
            let sec = secret_opt
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Hiányzik a jelszó / Auth Token a Basic hitelesítéshez."))?;
            let user = cfg_str(cfg, "auth_username");
            let user_fallback = if user.is_empty() {
                cfg_str(cfg, "provider_account_id")
            } else {
                user
            };
            if user_fallback.is_empty() {
                anyhow::bail!("Hiányzik a felhasználónév / Account SID a Basic hitelesítéshez.");
            }
            let encoded = base64_encode_std(format!("{user_fallback}:{}", sec.trim()).as_bytes());
            req = req.header(reqwest::header::AUTHORIZATION, format!("Basic {encoded}"));
        }
        "hmac_sha256" => {
            let sec = secret_opt
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Hiányzik a Webhook aláíró kulcs (HMAC Secret)."))?;
            let hdr_name = cfg_str(cfg, "hmac_header");
            let hdr = if hdr_name.is_empty() { "X-Signature-256" } else { hdr_name };
            let sig = hmac_sha256_hex(sec.trim().as_bytes(), body_bytes);
            req = req.header(hdr, format!("sha256={sig}"));
        }
        "oauth2" | "graph_oauth" => {
            let sec = secret_opt
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Hiányzik az OAuth2 Client Secret."))?;
            let token_url = if mode == "graph_oauth" {
                let tid = cfg_str(cfg, "tenant_id");
                if tid.is_empty() {
                    anyhow::bail!("Hiányzik a Microsoft Entra Tenant ID.");
                }
                format!("https://login.microsoftonline.com/{tid}/oauth2/v2.0/token")
            } else {
                cfg_str(cfg, "oauth_token_url").to_string()
            };
            let client_id = {
                let cid = cfg_str(cfg, "oauth_client_id");
                if cid.is_empty() { cfg_str(cfg, "client_id") } else { cid }
            };
            let scope = if mode == "graph_oauth" {
                "https://graph.microsoft.com/.default"
            } else {
                cfg_str(cfg, "oauth_scope")
            };
            let access = fetch_oauth2_client_token(state, &token_url, client_id, sec, scope).await?;
            req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {access}"));
        }
        "custom_headers" => {}
        _ => {
            if let Some(sec) = secret_opt.filter(|s| !s.trim().is_empty()) {
                req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", sec.trim()));
            }
        }
    }

    let custom_raw = cfg_str(cfg, "custom_headers_json");
    if !custom_raw.is_empty() {
        for (k, mut v) in parse_headers_json(custom_raw) {
            if let Some(sec) = secret_opt {
                v = v.replace("{{SECRET}}", sec.trim());
            }
            req = req.header(&k, &v);
        }
    }
    Ok(req)
}

fn check_role_channel_action(
    state: &AppState,
    role_id_opt: Option<&str>,
    action: &str,
) -> Result<(), Response> {
    let Some(rid) = role_id_opt.filter(|s| !s.trim().is_empty()) else {
        return Ok(());
    };
    let req = RoleAccessEvalReq {
        role_id: Some(rid.to_string()),
        action: action.to_string(),
        ..Default::default()
    };
    match state.vault.evaluate_role_access(&req) {
        Ok(eval) if !eval.allowed => Err(api_err(StatusCode::FORBIDDEN, eval.reason)),
        _ => Ok(()),
    }
}

fn existing_id_is_some(v: &Option<String>) -> bool {
    v.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Telegram Bot Engine
// ---------------------------------------------------------------------------

fn telegram_api_base(endpoint_url: &str) -> String {
    let trimmed = endpoint_url.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return trimmed.to_string();
    }
    "https://api.telegram.org".to_string()
}

fn build_http_client(secs: u64) -> reqwest::Client {
    filepass_auth::net::build_http_client(
        Some("SkillPass-ConnectPass/2.16"),
        Duration::from_secs(secs),
    )
}

fn extract_chat_from_value(chat: &Value, now_ms: u64) -> Option<TelegramDiscoveredChat> {
    let id_val = chat.get("id")?;
    let chat_id = if let Some(n) = id_val.as_i64() {
        n.to_string()
    } else if let Some(s) = id_val.as_str() {
        s.to_string()
    } else {
        return None;
    };
    let chat_type = chat
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("private")
        .to_string();
    let username = chat
        .get("username")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let title = chat
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let first = chat.get("first_name").and_then(|v| v.as_str()).unwrap_or("").trim();
            let last = chat.get("last_name").and_then(|v| v.as_str()).unwrap_or("").trim();
            let combined = format!("{first} {last}").trim().to_string();
            if !combined.is_empty() {
                combined
            } else if !username.is_empty() {
                format!("@{username}")
            } else {
                format!("Chat {chat_id}")
            }
        });
    Some(TelegramDiscoveredChat {
        chat_id,
        title,
        chat_type,
        username,
        last_seen_ms: now_ms,
    })
}

fn merge_discovered_chat(list: &mut Vec<TelegramDiscoveredChat>, item: TelegramDiscoveredChat) {
    if let Some(existing) = list.iter_mut().find(|c| c.chat_id == item.chat_id) {
        if !item.title.is_empty() {
            existing.title = item.title;
        }
        if !item.chat_type.is_empty() {
            existing.chat_type = item.chat_type;
        }
        if !item.username.is_empty() {
            existing.username = item.username;
        }
        existing.last_seen_ms = existing.last_seen_ms.max(item.last_seen_ms);
    } else {
        list.insert(0, item);
        if list.len() > 50 {
            list.truncate(50);
        }
    }
}

fn extract_sender_display(msg_obj: &Value, fallback_chat_title: &str) -> (String, String, String) {
    if let Some(from) = msg_obj.get("from").and_then(|v| v.as_object()) {
        let id = from
            .get("id")
            .and_then(|v| v.as_i64())
            .map(|n| n.to_string())
            .unwrap_or_default();
        let username = from
            .get("username")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let first = from.get("first_name").and_then(|v| v.as_str()).unwrap_or("").trim();
        let last = from.get("last_name").and_then(|v| v.as_str()).unwrap_or("").trim();
        let full = format!("{first} {last}").trim().to_string();
        let label = match (full.is_empty(), username.is_empty()) {
            (false, false) => format!("{full} (@{username})"),
            (false, true) => full,
            (true, false) => format!("@{username}"),
            (true, true) => {
                if !fallback_chat_title.is_empty() {
                    fallback_chat_title.to_string()
                } else {
                    "Telegram felhasználó".to_string()
                }
            }
        };
        return (label, username, id);
    }
    (fallback_chat_title.to_string(), String::new(), String::new())
}

fn extract_telegram_message_body(msg_obj: &Value) -> Option<String> {
    if let Some(t) = msg_obj.get("text").and_then(|v| v.as_str()) {
        let tr = t.trim();
        if !tr.is_empty() {
            return Some(tr.to_string());
        }
    }
    let caption = msg_obj
        .get("caption")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if msg_obj.get("photo").is_some() {
        return Some(if caption.is_empty() {
            "[Fotó érkezett]".to_string()
        } else {
            format!("[Fotó] {caption}")
        });
    }
    if let Some(doc) = msg_obj.get("document") {
        let fname = doc
            .get("file_name")
            .and_then(|v| v.as_str())
            .unwrap_or("dokumentum");
        return Some(if caption.is_empty() {
            format!("[Dokumentum: {fname}]")
        } else {
            format!("[Dokumentum: {fname}] {caption}")
        });
    }
    if msg_obj.get("voice").is_some() {
        return Some("[Hangüzenet érkezett]".to_string());
    }
    if !caption.is_empty() {
        return Some(caption.to_string());
    }
    None
}

async fn telegram_get_me(
    state: &AppState,
    api_base: &str,
    token: &str,
) -> anyhow::Result<TelegramBotInfo> {
    let clean_token = token.trim();
    if clean_token.is_empty() {
        anyhow::bail!("Hiányzik a Telegram Bot Token.");
    }
    egress_guard(state, "connectpass_telegram", api_base)?;
    let url = format!("{api_base}/bot{clean_token}/getMe");
    let client = build_http_client(12);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram kapcsolódási hiba: {}", sanitize_telegram_err(&e.to_string(), clean_token)))?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram válasz olvasási hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(&e.to_string(), clean_token)))?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|e| anyhow::anyhow!("Érvénytelen Telegram válasz (HTTP {}): {e}", status.as_u16()))?;
    if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let desc = json
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("Ismeretlen Telegram Bot API hiba");
        anyhow::bail!("Telegram API hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(desc, clean_token));
    }
    let res = json
        .get("result")
        .ok_or_else(|| anyhow::anyhow!("Hiányzó result mező a Telegram getMe válaszból"))?;
    Ok(TelegramBotInfo {
        id: res.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        first_name: res
            .get("first_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        username: res
            .get("username")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

async fn telegram_get_updates(
    state: &AppState,
    api_base: &str,
    token: &str,
    offset: Option<i64>,
    limit: u32,
) -> anyhow::Result<Vec<Value>> {
    let clean_token = token.trim();
    if clean_token.is_empty() {
        anyhow::bail!("Hiányzik a Telegram Bot Token.");
    }
    egress_guard(state, "connectpass_telegram", api_base)?;
    let mut url = format!("{api_base}/bot{clean_token}/getUpdates?limit={limit}&timeout=0");
    if let Some(off) = offset {
        url.push_str(&format!("&offset={off}"));
    }
    let client = build_http_client(12);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram getUpdates hiba: {}", sanitize_telegram_err(&e.to_string(), clean_token)))?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram getUpdates olvasási hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(&e.to_string(), clean_token)))?;
    let json: Value = serde_json::from_slice(&bytes)
        .map_err(|e| anyhow::anyhow!("Érvénytelen Telegram getUpdates JSON (HTTP {}): {e}", status.as_u16()))?;
    if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let desc = json
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("Ismeretlen Telegram getUpdates hiba");
        anyhow::bail!("Telegram getUpdates hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(desc, clean_token));
    }
    Ok(json
        .get("result")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default())
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedTelegramUpdate {
    pub update_id: i64,
    pub chat: Option<TelegramDiscoveredChat>,
    pub inbound: Option<ParsedTelegramInbound>,
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedTelegramInbound {
    pub telegram_message_id: i64,
    pub chat_id: String,
    pub chat_title: String,
    pub chat_type: String,
    pub sender_label: String,
    pub sender_username: String,
    pub sender_id: String,
    pub body: String,
    pub command: String,
    pub command_args: String,
    pub telegram_date: i64,
}

pub(crate) fn parse_telegram_command_parts(text: &str) -> (String, String) {
    let trimmed = text.trim();
    if !trimmed.starts_with('/') {
        return (String::new(), String::new());
    }
    let mut parts = trimmed.splitn(2, char::is_whitespace);
    let raw_cmd = parts.next().unwrap_or("");
    let args = parts.next().unwrap_or("").trim().to_string();
    let base_cmd = raw_cmd.split('@').next().unwrap_or(raw_cmd).to_ascii_lowercase();
    (base_cmd, args)
}

pub(crate) fn parse_telegram_update_item(item: &Value, now_ms: u64) -> Option<ParsedTelegramUpdate> {
    let update_id = item.get("update_id").and_then(|v| v.as_i64())?;
    let mut chat_info: Option<TelegramDiscoveredChat> = None;

    if let Some(member_upd) = item.get("my_chat_member").or_else(|| item.get("chat_member"))
        && let Some(c) = member_upd.get("chat")
    {
        chat_info = extract_chat_from_value(c, now_ms);
    }

    let msg_obj = item
        .get("message")
        .or_else(|| item.get("edited_message"))
        .or_else(|| item.get("channel_post"));

    let mut inbound = None;
    if let Some(m) = msg_obj {
        if let Some(c) = m.get("chat")
            && let Some(parsed_chat) = extract_chat_from_value(c, now_ms)
        {
            chat_info = Some(parsed_chat);
        }
        let is_bot_sender = m
            .get("from")
            .and_then(|f| f.get("is_bot"))
            .and_then(|b| b.as_bool())
            .unwrap_or(false);
        if !is_bot_sender
            && let Some(body) = extract_telegram_message_body(m)
            && let Some(ref c) = chat_info
        {
            let msg_id = m.get("message_id").and_then(|v| v.as_i64()).unwrap_or(0);
            let date = m.get("date").and_then(|v| v.as_i64()).unwrap_or(0);
            let (sender_label, sender_username, sender_id) = extract_sender_display(m, &c.title);
            let (command, command_args) = parse_telegram_command_parts(&body);
            inbound = Some(ParsedTelegramInbound {
                telegram_message_id: msg_id,
                chat_id: c.chat_id.clone(),
                chat_title: c.title.clone(),
                chat_type: c.chat_type.clone(),
                sender_label,
                sender_username,
                sender_id,
                body,
                command,
                command_args,
                telegram_date: date,
            });
        }
    }

    Some(ParsedTelegramUpdate {
        update_id,
        chat: chat_info,
        inbound,
    })
}

pub(crate) async fn send_telegram_text(
    state: &AppState,
    ch: &ConnectChannelDto,
    chat_id_override: Option<&str>,
    reply_to_telegram_msg_id: Option<i64>,
    text: &str,
) -> anyhow::Result<TelegramSendResult> {
    let body_text = text.trim();
    if body_text.is_empty() {
        anyhow::bail!("Az elküldendő Telegram üzenet nem lehet üres.");
    }
    let token = resolve_channel_secret_opt(state, ch).await?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow::anyhow!("Hiányzik a Telegram Bot Token (@BotFather). Add meg a csatorna szerkesztésénél!"))?;

    let cfg = parse_config_map(&ch.config_json);
    let chat_id = chat_id_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            cfg.get("default_chat_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| {
            cfg.get("discovered_chats")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|c| c.get("chat_id"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Nincs beállított Telegram Chat ID. Nyisd meg a botot Telegramon, küldj neki egy /start üzenetet (vagy add hozzá csoporthoz), majd kattints a 'Szinkronizálás' gombra!"
            )
        })?;

    let parse_mode = cfg
        .get("parse_mode")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("HTML");

    let api_base = telegram_api_base(&ch.endpoint_url);
    egress_guard(state, "connectpass_telegram", &api_base)?;
    let url = format!("{api_base}/bot{}/sendMessage", token.trim());
    let client = build_http_client(12);

    let mut payload = serde_json::json!({
        "chat_id": chat_id,
        "text": body_text,
    });
    if parse_mode.eq_ignore_ascii_case("HTML")
        || parse_mode.eq_ignore_ascii_case("Markdown")
        || parse_mode.eq_ignore_ascii_case("MarkdownV2")
    {
        payload["parse_mode"] = serde_json::json!(parse_mode);
    }
    if let Some(reply_id) = reply_to_telegram_msg_id.filter(|&id| id > 0) {
        payload["reply_to_message_id"] = serde_json::json!(reply_id);
    }

    let body_bytes = serde_json::to_vec(&payload)?;
    let mut resp = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body_bytes)
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram sendMessage hiba: {}", sanitize_telegram_err(&e.to_string(), &token)))?;
    let mut status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| anyhow::anyhow!("Telegram sendMessage válasz hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(&e.to_string(), &token)))?;
    let mut json: Value = serde_json::from_slice(&bytes)
        .map_err(|e| anyhow::anyhow!("Érvénytelen Telegram sendMessage válasz (HTTP {}): {e}", status.as_u16()))?;

    if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)
        && payload.get("parse_mode").is_some()
        && json
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .contains("parse entities")
    {
        if let Some(obj) = payload.as_object_mut() {
            obj.remove("parse_mode");
        }
        let retry_bytes = serde_json::to_vec(&payload)?;
        resp = client
            .post(&url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(retry_bytes)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("Telegram sendMessage hiba: {}", sanitize_telegram_err(&e.to_string(), &token)))?;
        status = resp.status();
        let bytes2 = resp
            .bytes()
            .await
            .map_err(|e| anyhow::anyhow!("Telegram válasz hiba (HTTP {}): {}", status.as_u16(), sanitize_telegram_err(&e.to_string(), &token)))?;
        json = serde_json::from_slice(&bytes2)
            .map_err(|e| anyhow::anyhow!("Érvénytelen Telegram válasz (HTTP {}): {e}", status.as_u16()))?;
    }

    if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let desc = json
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("Ismeretlen Telegram sendMessage hiba");
        anyhow::bail!(
            "Telegram küldési hiba (HTTP {}): {}",
            status.as_u16(),
            sanitize_telegram_err(desc, &token)
        );
    }

    let res = json.get("result").cloned().unwrap_or(Value::Null);
    let msg_id = res.get("message_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let resolved_chat = res
        .get("chat")
        .and_then(|c| extract_chat_from_value(c, crate::now_unix_ms()))
        .unwrap_or(TelegramDiscoveredChat {
            chat_id: chat_id.clone(),
            title: chat_id.clone(),
            ..Default::default()
        });

    Ok(TelegramSendResult {
        telegram_message_id: msg_id,
        chat_id: resolved_chat.chat_id,
        chat_title: resolved_chat.title,
    })
}

pub(crate) async fn sync_telegram_channel_internal(
    state: &AppState,
    ch: &ConnectChannelDto,
    advance_offset: bool,
    trigger_automations: bool,
) -> anyhow::Result<TelegramSyncSummary> {
    let token = resolve_channel_secret_opt(state, ch).await?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow::anyhow!("Hiányzik a Telegram Bot Token."))?;

    let api_base = telegram_api_base(&ch.endpoint_url);
    let bot = telegram_get_me(state, &api_base, &token).await?;

    let mut cfg = parse_config_map(&ch.config_json);
    let prev_last_update_id = cfg
        .get("last_update_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let offset = if advance_offset && prev_last_update_id > 0 {
        Some(prev_last_update_id + 1)
    } else {
        None
    };

    let updates = telegram_get_updates(state, &api_base, &token, offset, 100).await?;
    let total_updates_seen = updates.len();
    let now_ms = crate::now_unix_ms();

    let mut discovered: Vec<TelegramDiscoveredChat> = cfg
        .get("discovered_chats")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    let mut parsed_updates = Vec::with_capacity(updates.len());
    let mut max_update_id = prev_last_update_id;
    for raw in &updates {
        if let Some(p) = parse_telegram_update_item(raw, now_ms) {
            if p.update_id > max_update_id {
                max_update_id = p.update_id;
            }
            if let Some(ref c) = p.chat {
                merge_discovered_chat(&mut discovered, c.clone());
            }
            parsed_updates.push(p);
        }
    }

    cfg.insert("bot_id".into(), Value::from(bot.id));
    if !bot.first_name.is_empty() {
        cfg.insert("bot_name".into(), Value::from(bot.first_name.clone()));
    }
    if !bot.username.is_empty() {
        let uname = if bot.username.starts_with('@') {
            bot.username.clone()
        } else {
            format!("@{}", bot.username)
        };
        cfg.insert("bot_username".into(), Value::from(uname));
    }
    cfg.insert("last_update_id".into(), Value::from(max_update_id));
    cfg.insert(
        "discovered_chats".into(),
        serde_json::to_value(&discovered).unwrap_or(Value::Array(Vec::new())),
    );
    let existing_default_chat = cfg
        .get("default_chat_id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if existing_default_chat.is_empty()
        && let Some(first_chat) = discovered.first()
    {
        cfg.insert(
            "default_chat_id".into(),
            Value::from(first_chat.chat_id.clone()),
        );
    }

    let cfg_json_str = serde_json::to_string(&cfg)?;
    let vault_db = state.vault.clone();
    let ch_id = ch.id.clone();
    let (updated_channel, inserted_msgs) = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let mut inserted = Vec::new();
        for p in parsed_updates {
            if let Some(inb) = p.inbound {
                let needle = format!("\"telegram_update_id\":{}", p.update_id);
                if vault_db.has_connect_message_metadata_token(&ch_id, &needle)? {
                    continue;
                }
                let meta_str = serde_json::json!({
                    "telegram_update_id": p.update_id,
                    "telegram_message_id": inb.telegram_message_id,
                    "chat_id": inb.chat_id,
                    "chat_title": inb.chat_title,
                    "chat_type": inb.chat_type,
                    "sender_username": inb.sender_username,
                    "sender_id": inb.sender_id,
                    "command": inb.command,
                    "command_args": inb.command_args,
                    "telegram_date": inb.telegram_date,
                })
                .to_string();
                let saved = vault_db.create_connect_message(
                    &ch_id,
                    &CreateConnectMessageReq {
                        direction: "inbound".into(),
                        sender_kind: "external".into(),
                        sender_label: inb.sender_label.clone(),
                        subject: inb.chat_title.clone(),
                        body: inb.body.clone(),
                        status: "received".into(),
                        reply_to_id: String::new(),
                        metadata_json: meta_str,
                        actor_role_id: None,
                    },
                )?;
                inserted.push((
                    saved,
                    inb.chat_id,
                    inb.sender_label,
                    inb.command,
                    inb.command_args,
                    inb.telegram_message_id.to_string(),
                ));
            }
        }
        let upd_ch = vault_db.update_connect_channel_runtime(
            &ch_id,
            Some(&cfg_json_str),
            Some("connected"),
        )?;
        Ok((upd_ch, inserted))
    })
    .await
    .map_err(|e| anyhow::anyhow!("{e}"))??;

    for (msg, _, _, _, _, _) in &inserted_msgs {
        let _ = state.signal_tx.send(
            serde_json::json!({
                "type": "connect_message_received",
                "channel_id": ch.id,
                "message": msg,
            })
            .to_string(),
        );
    }

    if trigger_automations && !inserted_msgs.is_empty() {
        let ch_for_auto = updated_channel.clone().unwrap_or_else(|| ch.clone());
        for (msg, chat_id, sender_label, command, command_args, tg_msg_id) in &inserted_msgs {
            crate::suite::trigger_connect_message_automations(
                state,
                &ch_for_auto,
                msg,
                chat_id,
                sender_label,
                command,
                command_args,
                tg_msg_id,
            )
            .await;
        }
    }

    Ok(TelegramSyncSummary {
        bot: Some(bot),
        imported_count: inserted_msgs.len(),
        total_updates_seen,
        discovered_chats: discovered,
        updated_channel,
        new_messages: inserted_msgs,
    })
}

// ---------------------------------------------------------------------------
// MCP Server Engine (Stdio + Streamable HTTP + SSE, All Auth Modes)
// ---------------------------------------------------------------------------

pub(crate) fn parse_mcp_jsonrpc_body(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed)
        && v.is_object()
    {
        return Some(v);
    }
    for line in trimmed.lines() {
        let l = line.trim();
        let payload = if let Some(rest) = l.strip_prefix("data:") {
            rest.trim()
        } else {
            l
        };
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(payload)
            && (v.get("result").is_some() || v.get("error").is_some())
        {
            return Some(v);
        }
    }
    None
}

async fn test_mcp_channel(
    state: &AppState,
    ch: &ConnectChannelDto,
) -> anyhow::Result<(String, Value)> {
    let mut cfg = parse_config_map(&ch.config_json);
    let transport = cfg_str(&cfg, "mcp_transport").to_string();
    let transport = if transport.is_empty() { "stdio".to_string() } else { transport };
    let secret_opt = resolve_channel_secret_opt(state, ch).await?;

    if transport == "stdio" {
        let cmd_raw = ch.endpoint_url.trim();
        if cmd_raw.is_empty() {
            anyhow::bail!("Add meg az MCP parancsot (pl. npx, uvx, node vagy bináris útvonal).");
        }
        let mut tokens = split_shell_args(cmd_raw);
        let program = tokens.remove(0);
        let extra_args = split_shell_args(cfg_str(&cfg, "mcp_args"));
        tokens.extend(extra_args);

        let mut cmd = tokio::process::Command::new(&program);
        cmd.args(&tokens)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let cwd = cfg_str(&cfg, "mcp_cwd");
        if !cwd.is_empty() {
            cmd.current_dir(cwd);
        }
        let env_raw = cfg_str(&cfg, "mcp_env_json");
        if !env_raw.is_empty() {
            for (k, v) in parse_headers_json(env_raw) {
                cmd.env(k, v);
            }
        }
        if let Some(ref sec) = secret_opt
            && ch.auth_mode != "none"
        {
            let env_name = cfg_str(&cfg, "mcp_secret_env_name");
            if !env_name.is_empty() {
                cmd.env(env_name, sec.trim());
            }
        }

        let mut child = cmd.spawn().map_err(|e| {
            anyhow::anyhow!("Nem sikerült elindítani az MCP parancsot ({program}): {e}")
        })?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow::anyhow!("MCP stdin nem elérhető"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow::anyhow!("MCP stdout nem elérhető"))?;

        let init_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "SkillPass-ConnectPass", "version": env!("CARGO_PKG_VERSION") }
            }
        });
        let init_line = format!("{init_req}\n");
        stdin.write_all(init_line.as_bytes()).await?;
        let _ = stdin.flush().await;

        let mut reader = BufReader::new(stdout).lines();
        let mut server_name = program.clone();
        let mut server_ver = String::new();
        let mut tool_names: Vec<String> = Vec::new();
        let mut got_init = false;

        let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
        while let Ok(Ok(Some(line))) = tokio::time::timeout_at(deadline, reader.next_line()).await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                if v.get("id").and_then(|x| x.as_i64()) == Some(1) {
                    if let Some(err) = v.get("error") {
                        let _ = child.kill().await;
                        anyhow::bail!("MCP initialize hiba: {}", err);
                    }
                    if let Some(info) = v.get("result").and_then(|r| r.get("serverInfo")) {
                        if let Some(n) = info.get("name").and_then(|x| x.as_str()) {
                            server_name = n.to_string();
                        }
                        if let Some(ver) = info.get("version").and_then(|x| x.as_str()) {
                            server_ver = ver.to_string();
                        }
                    }
                    got_init = true;
                    let notif = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n";
                    let _ = stdin.write_all(notif.as_bytes()).await;
                    let _ = stdin.flush().await;
                } else if v.get("id").and_then(|x| x.as_i64()) == Some(2) {
                    if let Some(arr) = v
                        .get("result")
                        .and_then(|r| r.get("tools"))
                        .and_then(|t| t.as_array())
                    {
                        for t in arr.iter().take(40) {
                            if let Some(tn) = t.get("name").and_then(|x| x.as_str()) {
                                tool_names.push(tn.to_string());
                            }
                        }
                    }
                    break;
                }
            }
        }
        let _ = child.kill().await;

        if !got_init {
            anyhow::bail!(
                "Az MCP folyamat elindult ({program}), de 6 másodpercen belül nem válaszolt a JSON-RPC initialize kérésre."
            );
        }

        cfg.insert("mcp_server_name".into(), Value::from(server_name.clone()));
        cfg.insert("mcp_tools".into(), serde_json::json!(tool_names));
        let cfg_str_out = serde_json::to_string(&cfg)?;
        let vault = state.vault.clone();
        let cid = ch.id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            vault.update_connect_channel_runtime(&cid, Some(&cfg_str_out), Some("connected"))
        })
        .await;

        let ver_part = if server_ver.is_empty() {
            String::new()
        } else {
            format!(" v{server_ver}")
        };
        let detail = format!(
            "Stdio MCP aktív: {server_name}{ver_part} · {} elérhető eszköz.",
            tool_names.len()
        );
        return Ok((detail, serde_json::json!({ "server_name": server_name, "tools": tool_names })));
    }

    // Streamable HTTP or SSE MCP Server
    let url = ch.endpoint_url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        anyhow::bail!("Add meg az MCP szerver HTTP/HTTPS URL-jét (pl. http://127.0.0.1:3000/mcp).");
    }
    egress_guard(state, "connectpass_mcp", url)?;

    let init_payload = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "SkillPass-ConnectPass", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let init_bytes = serde_json::to_vec(&init_payload)?;
    let client = build_http_client(12);
    let mut req = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
        .body(init_bytes.clone());
    req = apply_http_auth_headers(state, req, &ch.auth_mode, &cfg, secret_opt.as_deref(), &init_bytes).await?;

    let resp = req
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("MCP szerver kapcsolódási hiba: {}", redact_secret(&e.to_string(), secret_opt.as_deref())))?;
    let status = resp.status();
    let session_id = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let text = resp.text().await.unwrap_or_default();

    if !status.is_success() {
        anyhow::bail!(
            "MCP szerver HTTP {} hibát adott ({}).",
            status.as_u16(),
            text.chars().take(180).collect::<String>()
        );
    }

    let mut server_name = url.to_string();
    let mut tool_names: Vec<String> = Vec::new();
    if let Some(parsed) = parse_mcp_jsonrpc_body(&text) {
        if let Some(err) = parsed.get("error") {
            anyhow::bail!("MCP JSON-RPC hiba: {err}");
        }
        if let Some(n) = parsed
            .get("result")
            .and_then(|r| r.get("serverInfo"))
            .and_then(|s| s.get("name"))
            .and_then(|v| v.as_str())
        {
            server_name = n.to_string();
        }
        // Best-effort tools/list follow-up
        let tools_bytes = serde_json::to_vec(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))?;
        let mut req2 = client
            .post(url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
            .body(tools_bytes.clone());
        if let Some(ref sid) = session_id {
            req2 = req2.header("Mcp-Session-Id", sid);
        }
        if let Ok(r2_built) = apply_http_auth_headers(state, req2, &ch.auth_mode, &cfg, secret_opt.as_deref(), &tools_bytes).await
            && let Ok(r2) = r2_built.send().await
            && r2.status().is_success()
            && let Ok(t2) = r2.text().await
            && let Some(p2) = parse_mcp_jsonrpc_body(&t2)
            && let Some(arr) = p2.get("result").and_then(|r| r.get("tools")).and_then(|t| t.as_array())
        {
            for t in arr.iter().take(40) {
                if let Some(tn) = t.get("name").and_then(|x| x.as_str()) {
                    tool_names.push(tn.to_string());
                }
            }
        }
    }

    cfg.insert("mcp_server_name".into(), Value::from(server_name.clone()));
    cfg.insert("mcp_tools".into(), serde_json::json!(tool_names));
    let cfg_str_out = serde_json::to_string(&cfg)?;
    let vault = state.vault.clone();
    let cid = ch.id.clone();
    let _ = tokio::task::spawn_blocking(move || {
        vault.update_connect_channel_runtime(&cid, Some(&cfg_str_out), Some("connected"))
    })
    .await;

    let auth_label = if ch.auth_mode == "none" { "Auth nélkül" } else { &ch.auth_mode };
    let detail = format!(
        "MCP ({transport} · {auth_label}) csatlakozva: {server_name} · {} eszköz.",
        tool_names.len()
    );
    Ok((detail, serde_json::json!({ "server_name": server_name, "tools": tool_names })))
}

// ---------------------------------------------------------------------------
// Microsoft Teams Engine (Workflow Webhook + Microsoft Graph API OAuth2)
// ---------------------------------------------------------------------------

pub(crate) fn build_teams_adaptive_card(title: &str, body: &str) -> Value {
    let mut blocks = Vec::new();
    if !title.trim().is_empty() {
        blocks.push(serde_json::json!({
            "type": "TextBlock",
            "text": title.trim(),
            "weight": "Bolder",
            "size": "Medium",
            "wrap": true
        }));
    }
    blocks.push(serde_json::json!({
        "type": "TextBlock",
        "text": body.trim(),
        "wrap": true
    }));
    serde_json::json!({
        "type": "message",
        "attachments": [
            {
                "contentType": "application/vnd.microsoft.card.adaptive",
                "contentUrl": Value::Null,
                "content": {
                    "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
                    "type": "AdaptiveCard",
                    "version": "1.4",
                    "body": blocks
                }
            }
        ]
    })
}

async fn send_teams_message(
    state: &AppState,
    ch: &ConnectChannelDto,
    subject: &str,
    body: &str,
) -> anyhow::Result<OutboundDispatchResult> {
    let cfg = parse_config_map(&ch.config_json);
    let secret_opt = resolve_channel_secret_opt(state, ch).await?;

    if ch.auth_mode == "graph_oauth" {
        let team_id = cfg_str(&cfg, "team_id");
        let channel_id = cfg_str(&cfg, "channel_id");
        if team_id.is_empty() || channel_id.is_empty() {
            anyhow::bail!("Hiányzik a Teams Team ID vagy Channel ID a Microsoft Graph küldéshez.");
        }
        let sec = secret_opt
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow::anyhow!("Hiányzik az Entra ID Client Secret."))?;
        let token_url = format!(
            "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
            cfg_str(&cfg, "tenant_id")
        );
        let client_id = cfg_str(&cfg, "client_id");
        let access = fetch_oauth2_client_token(
            state,
            &token_url,
            client_id,
            &sec,
            "https://graph.microsoft.com/.default",
        )
        .await?;
        let url = format!(
            "https://graph.microsoft.com/v1.0/teams/{team_id}/channels/{channel_id}/messages"
        );
        egress_guard(state, "connectpass_teams_graph", &url)?;
        let html_content = if subject.trim().is_empty() {
            body.trim().to_string()
        } else {
            format!("<b>{}</b><br/>{}", subject.trim(), body.trim())
        };
        let payload = serde_json::json!({
            "body": { "contentType": "html", "content": html_content }
        });
        let client = build_http_client(12);
        let resp = client
            .post(&url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {access}"))
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(serde_json::to_vec(&payload)?)
            .send()
            .await?;
        let status = resp.status();
        let json: Value = serde_json::from_slice(&resp.bytes().await?).unwrap_or(Value::Null);
        if !status.is_success() {
            let msg = json
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("Microsoft Graph hiba");
            anyhow::bail!("Teams Graph küldés sikertelen (HTTP {}): {msg}", status.as_u16());
        }
        let ext_id = json.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        return Ok(OutboundDispatchResult {
            delivered: true,
            external_id: ext_id.clone(),
            target_label: channel_id.to_string(),
            extra_meta: serde_json::json!({ "teams_message_id": ext_id, "delivered": true }),
        });
    }

    // Power Automate Workflow / Incoming Webhook
    let url = ch.endpoint_url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        anyhow::bail!("Add meg a Microsoft Teams Workflow / Webhook URL-t.");
    }
    egress_guard(state, "connectpass_teams_webhook", url)?;
    let card = build_teams_adaptive_card(subject, body);
    let bytes = serde_json::to_vec(&card)?;
    let sub_auth = cfg_str(&cfg, "sub_auth_mode");
    let effective_auth = if sub_auth.is_empty() { "none" } else { sub_auth };

    let client = build_http_client(12);
    let mut req = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(bytes.clone());
    req = apply_http_auth_headers(state, req, effective_auth, &cfg, secret_opt.as_deref(), &bytes).await?;
    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() {
        let err_txt = resp.text().await.unwrap_or_default();
        anyhow::bail!(
            "Teams Webhook küldés sikertelen (HTTP {}): {}",
            status.as_u16(),
            err_txt.chars().take(180).collect::<String>()
        );
    }
    Ok(OutboundDispatchResult {
        delivered: true,
        external_id: String::new(),
        target_label: "Teams Webhook".to_string(),
        extra_meta: serde_json::json!({ "delivered": true, "teams_mode": "webhook" }),
    })
}

// ---------------------------------------------------------------------------
// Unified Provider Outbound Dispatcher (Slack, Email, WhatsApp, SMS, Mobile Push, Webhook, API)
// ---------------------------------------------------------------------------

pub(crate) async fn dispatch_connect_outbound(
    state: &AppState,
    ch: &ConnectChannelDto,
    subject: &str,
    body: &str,
    meta: &mut Map<String, Value>,
    reply_orig_opt: Option<&ConnectMessageDto>,
) -> anyhow::Result<OutboundDispatchResult> {
    let cfg = parse_config_map(&ch.config_json);
    let secret_opt = resolve_channel_secret_opt(state, ch).await?;
    let client = build_http_client(12);

    match ch.provider.as_str() {
        "telegram" => {
            let mut chat_override = meta
                .get("chat_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mut reply_tg_msg_id = meta.get("reply_to_telegram_message_id").and_then(|v| v.as_i64());
            if let Some(orig) = reply_orig_opt {
                let orig_meta = parse_config_map(&orig.metadata_json);
                if chat_override.is_none() {
                    chat_override = orig_meta.get("chat_id").and_then(|v| v.as_str()).map(str::to_string);
                }
                if reply_tg_msg_id.is_none() {
                    reply_tg_msg_id = orig_meta.get("telegram_message_id").and_then(|v| v.as_i64());
                }
            }
            let outbound_text = if !subject.trim().is_empty() {
                format!("<b>{}</b>\n{}", subject.trim(), body.trim())
            } else {
                body.trim().to_string()
            };
            let sent = send_telegram_text(state, ch, chat_override.as_deref(), reply_tg_msg_id, &outbound_text).await?;
            meta.insert("telegram_message_id".into(), Value::from(sent.telegram_message_id));
            meta.insert("chat_id".into(), Value::from(sent.chat_id));
            meta.insert("chat_title".into(), Value::from(sent.chat_title.clone()));
            meta.insert("delivered".into(), Value::from(true));
            Ok(OutboundDispatchResult {
                delivered: true,
                external_id: sent.telegram_message_id.to_string(),
                target_label: sent.chat_title,
                extra_meta: Value::Null,
            })
        }
        "teams" => {
            let res = send_teams_message(state, ch, subject, body).await?;
            if let Some(obj) = res.extra_meta.as_object() {
                for (k, v) in obj {
                    meta.insert(k.clone(), v.clone());
                }
            }
            Ok(res)
        }
        "slack" => {
            if ch.auth_mode == "bot_token" {
                let tok = secret_opt
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| anyhow::anyhow!("Hiányzik a Slack Bot OAuth Token (xoxb-...)."))?;
                let sl_ch = cfg_str(&cfg, "slack_channel");
                if sl_ch.is_empty() {
                    anyhow::bail!("Add meg a Slack csatorna azonosítóját (#csatorna vagy C...).");
                }
                let url = "https://slack.com/api/chat.postMessage";
                egress_guard(state, "connectpass_slack", url)?;
                let text = if subject.trim().is_empty() {
                    body.trim().to_string()
                } else {
                    format!("*{}*\n{}", subject.trim(), body.trim())
                };
                let payload = serde_json::json!({ "channel": sl_ch, "text": text });
                let resp = client
                    .post(url)
                    .header(reqwest::header::AUTHORIZATION, format!("Bearer {}", tok.trim()))
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(serde_json::to_vec(&payload)?)
                    .send()
                    .await?;
                let json: Value = serde_json::from_slice(&resp.bytes().await?).unwrap_or(Value::Null);
                if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                    let err = json.get("error").and_then(|v| v.as_str()).unwrap_or("Slack hiba");
                    anyhow::bail!("Slack API hiba: {err}");
                }
                let ts = json.get("ts").and_then(|v| v.as_str()).unwrap_or("").to_string();
                meta.insert("slack_ts".into(), Value::from(ts.clone()));
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: ts,
                    target_label: sl_ch.to_string(),
                    extra_meta: Value::Null,
                })
            } else {
                let url = ch.endpoint_url.trim();
                if !(url.starts_with("http://") || url.starts_with("https://")) {
                    anyhow::bail!("Add meg a Slack Incoming Webhook URL-t.");
                }
                egress_guard(state, "connectpass_slack_webhook", url)?;
                let text = if subject.trim().is_empty() {
                    body.trim().to_string()
                } else {
                    format!("*{}*\n{}", subject.trim(), body.trim())
                };
                let resp = client
                    .post(url)
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(serde_json::to_vec(&serde_json::json!({ "text": text }))?)
                    .send()
                    .await?;
                if !resp.status().is_success() {
                    anyhow::bail!("Slack Webhook HTTP {} hiba.", resp.status().as_u16());
                }
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: "Slack Webhook".to_string(),
                    extra_meta: Value::Null,
                })
            }
        }
        "mobile_push" => {
            if ch.auth_mode == "skillpass_mobile" {
                meta.insert("delivered".into(), Value::from(true));
                return Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: "SkillPass Mobile P2P".to_string(),
                    extra_meta: Value::Null,
                });
            }
            let base = ch.endpoint_url.trim().trim_end_matches('/');
            if !(base.starts_with("http://") || base.starts_with("https://")) {
                anyhow::bail!("Add meg a Push Gateway URL-t (pl. https://ntfy.sh/topic).");
            }
            let topic = cfg_str(&cfg, "push_topic");
            let full_url = if !topic.is_empty() && !base.ends_with(topic) {
                format!("{base}/{topic}")
            } else {
                base.to_string()
            };
            egress_guard(state, "connectpass_push", &full_url)?;
            let prio = cfg_str(&cfg, "push_priority");
            let mut req = client.post(&full_url).body(body.trim().as_bytes().to_vec());
            if !subject.trim().is_empty() {
                req = req.header("Title", subject.trim());
            }
            if !prio.is_empty() {
                req = req.header("Priority", prio);
            }
            req = apply_http_auth_headers(state, req, &ch.auth_mode, &cfg, secret_opt.as_deref(), body.as_bytes()).await?;
            let resp = req.send().await?;
            if !resp.status().is_success() {
                anyhow::bail!("Mobil Push HTTP {} hiba.", resp.status().as_u16());
            }
            meta.insert("delivered".into(), Value::from(true));
            Ok(OutboundDispatchResult {
                delivered: true,
                external_id: String::new(),
                target_label: full_url,
                extra_meta: Value::Null,
            })
        }
        "whatsapp" => {
            if ch.auth_mode == "meta_cloud" || ch.auth_mode == "api_key" {
                let phone_id = cfg_str(&cfg, "wa_phone_id");
                let to = {
                    let s = meta.get("to").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if s.is_empty() { cfg_str(&cfg, "default_recipient") } else { s }
                }
                .to_string();
                if phone_id.is_empty() || to.is_empty() {
                    anyhow::bail!("WhatsApp Cloud API küldéshez Phone Number ID és alapértelmezett címzett szám kell.");
                }
                let ver = {
                    let v = cfg_str(&cfg, "wa_api_version");
                    if v.is_empty() { "v21.0" } else { v }
                };
                let url = format!("https://graph.facebook.com/{ver}/{phone_id}/messages");
                egress_guard(state, "connectpass_whatsapp", &url)?;
                let tok = secret_opt
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| anyhow::anyhow!("Hiányzik a WhatsApp Access Token."))?;
                let payload = serde_json::json!({
                    "messaging_product": "whatsapp",
                    "to": &to,
                    "type": "text",
                    "text": { "body": body.trim() }
                });
                let resp = client
                    .post(&url)
                    .header(reqwest::header::AUTHORIZATION, format!("Bearer {}", tok.trim()))
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(serde_json::to_vec(&payload)?)
                    .send()
                    .await?;
                if !resp.status().is_success() {
                    let t = resp.text().await.unwrap_or_default();
                    anyhow::bail!("WhatsApp API hiba: {}", t.chars().take(180).collect::<String>());
                }
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: to,
                    extra_meta: Value::Null,
                })
            } else {
                // Custom self-hosted gateway (Evolution / WAHA)
                let url = ch.endpoint_url.trim();
                if !(url.starts_with("http://") || url.starts_with("https://")) {
                    anyhow::bail!("Add meg a WhatsApp Gateway URL-t.");
                }
                egress_guard(state, "connectpass_whatsapp_gw", url)?;
                let payload = serde_json::json!({
                    "to": cfg_str(&cfg, "default_recipient"),
                    "text": body.trim()
                });
                let bytes = serde_json::to_vec(&payload)?;
                let sub_auth = cfg_str(&cfg, "sub_auth_mode");
                let mut req = client
                    .post(url)
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(bytes.clone());
                req = apply_http_auth_headers(state, req, if sub_auth.is_empty() { "none" } else { sub_auth }, &cfg, secret_opt.as_deref(), &bytes).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    anyhow::bail!("WhatsApp Gateway HTTP {} hiba.", resp.status().as_u16());
                }
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: url.to_string(),
                    extra_meta: Value::Null,
                })
            }
        }
        "sms" => {
            if ch.auth_mode == "twilio" {
                let sid = cfg_str(&cfg, "provider_account_id");
                let from = cfg_str(&cfg, "sender_number");
                let to = cfg_str(&cfg, "default_recipient");
                if sid.is_empty() || from.is_empty() || to.is_empty() {
                    anyhow::bail!("Twilio SMS küldéshez Account SID, feladó és címzett szám kell.");
                }
                let url = format!("https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json");
                egress_guard(state, "connectpass_sms", &url)?;
                let form = url::form_urlencoded::Serializer::new(String::new())
                    .extend_pairs([("From", from), ("To", to), ("Body", body.trim())])
                    .finish();
                let mut req = client
                    .post(&url)
                    .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(form);
                req = apply_http_auth_headers(state, req, "twilio", &cfg, secret_opt.as_deref(), &[]).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    let t = resp.text().await.unwrap_or_default();
                    anyhow::bail!("Twilio SMS hiba: {}", t.chars().take(180).collect::<String>());
                }
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: to.to_string(),
                    extra_meta: Value::Null,
                })
            } else {
                let url = ch.endpoint_url.trim();
                if !(url.starts_with("http://") || url.starts_with("https://")) {
                    anyhow::bail!("Add meg az SMS Gateway URL-t.");
                }
                egress_guard(state, "connectpass_sms_gw", url)?;
                let payload = serde_json::json!({
                    "from": cfg_str(&cfg, "sender_number"),
                    "to": cfg_str(&cfg, "default_recipient"),
                    "text": body.trim()
                });
                let bytes = serde_json::to_vec(&payload)?;
                let sub_auth = cfg_str(&cfg, "sub_auth_mode");
                let mut req = client
                    .post(url)
                    .header(reqwest::header::CONTENT_TYPE, "application/json")
                    .body(bytes.clone());
                req = apply_http_auth_headers(state, req, if sub_auth.is_empty() { "none" } else { sub_auth }, &cfg, secret_opt.as_deref(), &bytes).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    anyhow::bail!("SMS Gateway HTTP {} hiba.", resp.status().as_u16());
                }
                meta.insert("delivered".into(), Value::from(true));
                Ok(OutboundDispatchResult {
                    delivered: true,
                    external_id: String::new(),
                    target_label: url.to_string(),
                    extra_meta: Value::Null,
                })
            }
        }
        "email" if ch.auth_mode == "mailgun_api" => {
            let api_key = secret_opt
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Hiányzik a Mailgun API kulcs."))?;
            let domain = cfg_str(&cfg, "mailgun_domain");
            if domain.is_empty() {
                anyhow::bail!("Add meg a Mailgun domain nevet (pl. mg.skillpass.space).");
            }
            let base = resolve_mailgun_base_url(&cfg, &ch.endpoint_url)?;
            let url = format!("{base}/v3/{}/messages", domain.trim());
            let from = cfg_str(&cfg, "email_from");
            let from_eff = if from.is_empty() {
                format!("SkillPass SignPass <noreply@{}>", domain.trim())
            } else {
                from.to_string()
            };
            let to = meta
                .get("to_email")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| cfg_str(&cfg, "default_recipient").to_string());
            if to.trim().is_empty() {
                anyhow::bail!("Mailgun küldéshez címzett e-mail cím szükséges.");
            }
            egress_guard(state, "connectpass_mailgun", &url)?;

            let subj_str = if subject.trim().is_empty() {
                "SkillPass ConnectPass üzenet"
            } else {
                subject.trim()
            };
            let att_path_opt = meta
                .get("attachment_path")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let att_tuple = if let Some(ap) = att_path_opt {
                let path_obj = std::path::Path::new(ap);
                if let Ok(bytes) = tokio::fs::read(path_obj).await {
                    if bytes.len() <= 20 * 1024 * 1024 {
                        let fname = path_obj
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("document.pdf")
                            .to_string();
                        Some((fname, bytes))
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            };

            let (boundary, multipart_bytes) = build_mailgun_multipart_body(
                &from_eff,
                to.trim(),
                subj_str,
                body.trim(),
                att_tuple.as_ref().map(|(n, b)| (n.as_str(), b.as_slice())),
            );
            let req = client
                .post(&url)
                .basic_auth("api", Some(api_key.trim()))
                .header(
                    reqwest::header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(multipart_bytes);
            let (req, proxy_token) = attach_mailgun_proxy_auth(state, &url, req).await?;
            let resp = req
                .send()
                .await
                .map_err(|e| {
                    anyhow::anyhow!(
                        "Mailgun küldési hiba: {}",
                        redact_secrets(&e.to_string(), &[Some(api_key), proxy_token.as_deref()])
                    )
                })?;
            let status = resp.status();
            let resp_txt = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                let safe_body = redact_secrets(
                    &resp_txt.chars().take(200).collect::<String>(),
                    &[Some(api_key), proxy_token.as_deref()],
                );
                anyhow::bail!("Mailgun hiba (HTTP {}): {}", status.as_u16(), safe_body);
            }
            let ext_id = serde_json::from_str::<Value>(&resp_txt)
                .ok()
                .and_then(|v| v.get("id").and_then(|x| x.as_str()).map(str::to_string))
                .unwrap_or_default();
            meta.insert("delivered".into(), Value::from(true));
            meta.insert("mailgun_endpoint".into(), Value::from(base));
            Ok(OutboundDispatchResult {
                delivered: true,
                external_id: ext_id,
                target_label: format!("{to} ({})", domain.trim()),
                extra_meta: Value::Null,
            })
        }
        "email" if ch.auth_mode == "resend_api" => {
            let url = if ch.endpoint_url.trim().is_empty() {
                "https://api.resend.com/emails"
            } else {
                ch.endpoint_url.trim()
            };
            let from = cfg_str(&cfg, "email_from");
            let to = meta
                .get("to_email")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| cfg_str(&cfg, "default_recipient").to_string());
            if from.is_empty() || to.trim().is_empty() {
                anyhow::bail!("HTTP Email küldéshez feladó és címzett e-mail cím szükséges.");
            }
            egress_guard(state, "connectpass_email_api", url)?;
            let payload = serde_json::json!({
                "from": from,
                "to": [to],
                "subject": if subject.trim().is_empty() { "SkillPass ConnectPass üzenet" } else { subject.trim() },
                "text": body.trim()
            });
            let bytes = serde_json::to_vec(&payload)?;
            let mut req = client
                .post(url)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(bytes.clone());
            req = apply_http_auth_headers(state, req, "resend_api", &cfg, secret_opt.as_deref(), &bytes).await?;
            let resp = req.send().await?;
            if !resp.status().is_success() {
                let t = resp.text().await.unwrap_or_default();
                anyhow::bail!("Email API hiba: {}", t.chars().take(180).collect::<String>());
            }
            meta.insert("delivered".into(), Value::from(true));
            Ok(OutboundDispatchResult {
                delivered: true,
                external_id: String::new(),
                target_label: to,
                extra_meta: Value::Null,
            })
        }
        "webhook" | "api" => {
            let url = ch.endpoint_url.trim();
            if !(url.starts_with("http://") || url.starts_with("https://")) {
                anyhow::bail!("Add meg a HTTP/HTTPS végpont URL-t.");
            }
            egress_guard(state, "connectpass_http", url)?;
            let method_str = cfg_str(&cfg, "http_method");
            let payload = match cfg_str(&cfg, "payload_format") {
                "slack_compat" => serde_json::json!({ "text": format!("*{}*\n{}", subject.trim(), body.trim()) }),
                "discord_compat" => serde_json::json!({ "content": if subject.trim().is_empty() { body.trim().to_string() } else { format!("**{}**\n{}", subject.trim(), body.trim()) } }),
                "teams_card" => build_teams_adaptive_card(subject, body),
                _ => serde_json::json!({
                    "source": "SkillPass-ConnectPass",
                    "channel": ch.name,
                    "subject": subject.trim(),
                    "body": body.trim(),
                }),
            };
            let bytes = serde_json::to_vec(&payload)?;
            let req_base = match method_str.to_ascii_uppercase().as_str() {
                "GET" => client.get(url),
                "PUT" => client.put(url).header(reqwest::header::CONTENT_TYPE, "application/json").body(bytes.clone()),
                "PATCH" => client.patch(url).header(reqwest::header::CONTENT_TYPE, "application/json").body(bytes.clone()),
                _ => client.post(url).header(reqwest::header::CONTENT_TYPE, "application/json").body(bytes.clone()),
            };
            let req = apply_http_auth_headers(state, req_base, &ch.auth_mode, &cfg, secret_opt.as_deref(), &bytes).await?;
            let resp = req.send().await?;
            if !resp.status().is_success() {
                let err_t = resp.text().await.unwrap_or_default();
                anyhow::bail!("Végpont hiba (HTTP): {}", err_t.chars().take(180).collect::<String>());
            }
            meta.insert("delivered".into(), Value::from(true));
            Ok(OutboundDispatchResult {
                delivered: true,
                external_id: String::new(),
                target_label: url.to_string(),
                extra_meta: Value::Null,
            })
        }
        _ => Ok(OutboundDispatchResult {
            delivered: false,
            external_id: String::new(),
            target_label: ch.name.clone(),
            extra_meta: Value::Null,
        }),
    }
}

// ---------------------------------------------------------------------------
// HTTP Handlers
// ---------------------------------------------------------------------------

pub async fn connect_channels_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_connect_channels()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

async fn save_channel_internal(
    state: &AppState,
    existing_id: Option<String>,
    req: UpsertConnectChannelReq,
) -> Response {
    let vault = state.vault.clone();
    let secret_opt = req
        .secret_value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let is_update = existing_id_is_some(&existing_id);
    let provider_c = req.provider.clone();
    let mut req_c = req.clone();
    let res = tokio::task::spawn_blocking(move || {
        if let Some(ref eid) = existing_id
            && let Ok(Some(prev)) = vault.get_connect_channel(eid)
        {
            let prev_map = parse_config_map(&prev.config_json);
            let mut next_map = parse_config_map(&req_c.config_json);
            for key in [
                "last_update_id",
                "discovered_chats",
                "bot_id",
                "secret_storage",
                "mcp_server_name",
                "mcp_tools",
            ] {
                if !next_map.contains_key(key)
                    && let Some(v) = prev_map.get(key)
                {
                    next_map.insert(key.to_string(), v.clone());
                }
            }
            req_c.config_json = serde_json::to_string(&next_map).unwrap_or(req_c.config_json);
        }

        let mut ch = vault.upsert_connect_channel(existing_id.as_deref(), &req_c, None)?;
        let mut secret_saved_to_vault = !ch.vault_secret_key.is_empty();
        let mut secret_storage = String::new();
        let mut warning = String::new();

        if let Some(secret_val) = secret_opt {
            let key_name = format!("connect:{}:{}", provider_c, ch.id);
            match vault.put_connect_secret(&key_name, &secret_val) {
                Ok((sec_id, storage_mode)) => {
                    secret_saved_to_vault = true;
                    secret_storage = storage_mode.clone();
                    let mut cfg_map = parse_config_map(&ch.config_json);
                    cfg_map.insert("secret_storage".into(), Value::from(storage_mode.clone()));
                    req_c.config_json = serde_json::to_string(&cfg_map).unwrap_or(req_c.config_json);
                    ch = vault.upsert_connect_channel(Some(&ch.id), &req_c, Some(&sec_id))?;
                    if storage_mode == "device_sealed" {
                        warning = "A Kvantum Vault zárolva van: a kulcs biztonságos helyi eszközkulccsal (ChaCha20-Poly1305) került tárolásra, így a csatorna azonnal működik.".into();
                    }
                }
                Err(e) => {
                    secret_saved_to_vault = false;
                    warning = format!("A titkos kulcs mentése sikertelen: {e:#}");
                }
            }
        }
        Ok::<_, anyhow::Error>((ch, secret_saved_to_vault, secret_storage, warning))
    })
    .await;

    match res {
        Ok(Ok((ch, saved_sec, secret_storage, warning))) => {
            record_audit_event(
                state,
                if is_update {
                    "connect_channel_updated"
                } else {
                    "connect_channel_created"
                },
                &ch.name,
                serde_json::json!({
                    "channel_id": ch.id,
                    "provider": ch.provider,
                    "auth_mode": ch.auth_mode,
                    "sync_scope": ch.sync_scope,
                    "secret_saved_to_vault": saved_sec,
                    "secret_storage": secret_storage,
                    "how": "ConnectPass",
                }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "channel": ch,
                "secret_saved_to_vault": saved_sec,
                "secret_storage": secret_storage,
                "warning": warning,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn connect_channels_create_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertConnectChannelReq>,
) -> Response {
    save_channel_internal(&state, None, req).await
}

pub async fn connect_channels_update_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertConnectChannelReq>,
) -> Response {
    save_channel_internal(&state, Some(id), req).await
}

pub async fn connect_channels_delete_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || {
        let prev = vault.get_connect_channel(&id_c)?;
        let deleted = vault.delete_connect_channel(&id_c)?;
        if deleted
            && let Some(ch) = prev
            && !ch.vault_secret_key.is_empty()
        {
            let _ = vault.delete_connect_secret(&ch.vault_secret_key);
        }
        Ok::<_, anyhow::Error>(deleted)
    })
    .await
    {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "connect_channel_deleted",
                    &id,
                    serde_json::json!({ "how": "ConnectPass" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn connect_telegram_probe_handler(
    State(state): State<AppState>,
    Json(req): Json<TelegramProbeReq>,
) -> Response {
    let mut token = req
        .secret_value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_default();
    let mut api_base = telegram_api_base(req.endpoint_url.as_deref().unwrap_or(""));

    if token.is_empty()
        && let Some(cid) = req.channel_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        let vault = state.vault.clone();
        let cid_s = cid.to_string();
        if let Ok(Ok(Some(ch))) =
            tokio::task::spawn_blocking(move || vault.get_connect_channel(&cid_s)).await
        {
            if !ch.endpoint_url.trim().is_empty()
                && req.endpoint_url.as_deref().unwrap_or("").trim().is_empty()
            {
                api_base = telegram_api_base(&ch.endpoint_url);
            }
            if !ch.vault_secret_key.is_empty() {
                match resolve_channel_secret_opt(&state, &ch).await {
                    Ok(Some(plain)) => token = plain,
                    Ok(None) => {}
                    Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
                }
            }
        }
    }

    if token.is_empty() {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Add meg a Bot Tokent (@BotFather), vagy mentsd el előbb a csatornát.",
        );
    }

    let bot = match telegram_get_me(&state, &api_base, &token).await {
        Ok(b) => b,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };

    let updates = telegram_get_updates(&state, &api_base, &token, None, 100)
        .await
        .unwrap_or_default();
    let now_ms = crate::now_unix_ms();
    let mut discovered = Vec::new();
    for u in &updates {
        if let Some(p) = parse_telegram_update_item(u, now_ms)
            && let Some(c) = p.chat
        {
            merge_discovered_chat(&mut discovered, c);
        }
    }

    Json(serde_json::json!({
        "ok": true,
        "bot": bot,
        "discovered_chats": discovered,
    }))
    .into_response()
}

pub async fn connect_channel_sync_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    let ch_opt = tokio::task::spawn_blocking(move || vault.get_connect_channel(&id_c))
        .await
        .ok()
        .and_then(|r| r.ok())
        .flatten();
    let Some(ch) = ch_opt else {
        return api_err(StatusCode::NOT_FOUND, "Csatorna nem található.");
    };

    if ch.provider == "telegram" {
        match sync_telegram_channel_internal(&state, &ch, true, true).await {
            Ok(sum) => {
                let new_list: Vec<ConnectMessageDto> =
                    sum.new_messages.into_iter().map(|t| t.0).collect();
                return Json(serde_json::json!({
                    "ok": true,
                    "bot": sum.bot,
                    "imported_count": sum.imported_count,
                    "total_updates_seen": sum.total_updates_seen,
                    "discovered_chats": sum.discovered_chats,
                    "channel": sum.updated_channel,
                    "new_messages": new_list,
                }))
                .into_response();
            }
            Err(e) => {
                let vault_u = state.vault.clone();
                let cid_u = id.clone();
                let _ = tokio::task::spawn_blocking(move || vault_u.set_connect_channel_status(&cid_u, "error")).await;
                return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
            }
        }
    }

    if ch.provider == "slack" && ch.auth_mode == "bot_token" {
        let cfg = parse_config_map(&ch.config_json);
        let sl_ch = cfg_str(&cfg, "slack_channel").to_string();
        if sl_ch.is_empty() {
            return api_err(StatusCode::BAD_REQUEST, "Hiányzik a Slack csatorna ID (pl. C012345).");
        }
        let Ok(Some(tok)) = resolve_channel_secret_opt(&state, &ch).await else {
            return api_err(StatusCode::BAD_REQUEST, "Hiányzik a Slack Bot Token.");
        };
        let url = format!(
            "https://slack.com/api/conversations.history?channel={}&limit=25",
            url::form_urlencoded::byte_serialize(sl_ch.as_bytes()).collect::<String>()
        );
        if let Err(e) = egress_guard(&state, "connectpass_slack_sync", &url) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
        let client = build_http_client(12);
        let Ok(resp) = client
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {}", tok.trim()))
            .send()
            .await
        else {
            return api_err(StatusCode::BAD_REQUEST, "Slack API elérése sikertelen.");
        };
        let json: Value = serde_json::from_slice(&resp.bytes().await.unwrap_or_default()).unwrap_or(Value::Null);
        if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let err = json.get("error").and_then(|v| v.as_str()).unwrap_or("Slack szinkron hiba");
            return api_err(StatusCode::BAD_REQUEST, format!("Slack hiba: {err}"));
        }
        let msgs_arr = json.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let vault_w = state.vault.clone();
        let ch_id = ch.id.clone();
        let imported = tokio::task::spawn_blocking(move || {
            let mut cnt = 0usize;
            for m in msgs_arr {
                if m.get("bot_id").is_some() {
                    continue;
                }
                let ts = m.get("ts").and_then(|v| v.as_str()).unwrap_or("");
                let text = m.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                if ts.is_empty() || text.is_empty() {
                    continue;
                }
                let needle = format!("\"slack_ts\":\"{ts}\"");
                if vault_w.has_connect_message_metadata_token(&ch_id, &needle).unwrap_or(true) {
                    continue;
                }
                let user = m.get("user").and_then(|v| v.as_str()).unwrap_or("Slack felhasználó");
                if vault_w
                    .create_connect_message(
                        &ch_id,
                        &CreateConnectMessageReq {
                            direction: "inbound".into(),
                            sender_kind: "external".into(),
                            sender_label: user.into(),
                            subject: sl_ch.clone(),
                            body: text.into(),
                            status: "received".into(),
                            metadata_json: serde_json::json!({ "slack_ts": ts }).to_string(),
                            ..Default::default()
                        },
                    )
                    .is_ok()
                {
                    cnt += 1;
                }
            }
            cnt
        })
        .await
        .unwrap_or(0);
        return Json(serde_json::json!({
            "ok": true,
            "imported_count": imported,
            "total_updates_seen": imported,
            "discovered_chats": [],
            "channel": ch,
        }))
        .into_response();
    }

    if ch.provider == "teams" && ch.auth_mode == "graph_oauth" {
        let cfg = parse_config_map(&ch.config_json);
        let team_id = cfg_str(&cfg, "team_id").to_string();
        let channel_id = cfg_str(&cfg, "channel_id").to_string();
        let tenant_id = cfg_str(&cfg, "tenant_id").to_string();
        let client_id = cfg_str(&cfg, "client_id").to_string();
        let Ok(Some(sec)) = resolve_channel_secret_opt(&state, &ch).await else {
            return api_err(StatusCode::BAD_REQUEST, "Hiányzik az Entra ID Client Secret.");
        };
        let token_url = format!("https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/token");
        let access = match fetch_oauth2_client_token(
            &state,
            &token_url,
            &client_id,
            &sec,
            "https://graph.microsoft.com/.default",
        )
        .await
        {
            Ok(t) => t,
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        };
        let url = format!(
            "https://graph.microsoft.com/v1.0/teams/{team_id}/channels/{channel_id}/messages?$top=25"
        );
        if let Err(e) = egress_guard(&state, "connectpass_teams_sync", &url) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
        let client = build_http_client(12);
        let Ok(resp) = client
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {access}"))
            .send()
            .await
        else {
            return api_err(StatusCode::BAD_REQUEST, "Microsoft Graph üzenetlekérés sikertelen.");
        };
        let status = resp.status();
        let json: Value = serde_json::from_slice(&resp.bytes().await.unwrap_or_default()).unwrap_or(Value::Null);
        if !status.is_success() {
            let err = json
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("Microsoft Graph hiba");
            return api_err(StatusCode::BAD_REQUEST, format!("Teams Graph HTTP {}: {err}", status.as_u16()));
        }
        let items = json.get("value").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let vault_w = state.vault.clone();
        let ch_id = ch.id.clone();
        let imported = tokio::task::spawn_blocking(move || {
            let mut cnt = 0usize;
            for m in items {
                let tid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let content = m
                    .get("body")
                    .and_then(|b| b.get("content"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if tid.is_empty() || content.is_empty() {
                    continue;
                }
                let needle = format!("\"teams_message_id\":\"{tid}\"");
                if vault_w.has_connect_message_metadata_token(&ch_id, &needle).unwrap_or(true) {
                    continue;
                }
                let sender = m
                    .get("from")
                    .and_then(|f| f.get("user"))
                    .and_then(|u| u.get("displayName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Teams felhasználó");
                if vault_w
                    .create_connect_message(
                        &ch_id,
                        &CreateConnectMessageReq {
                            direction: "inbound".into(),
                            sender_kind: "external".into(),
                            sender_label: sender.into(),
                            subject: "Microsoft Teams".into(),
                            body: content.into(),
                            status: "received".into(),
                            metadata_json: serde_json::json!({ "teams_message_id": tid }).to_string(),
                            ..Default::default()
                        },
                    )
                    .is_ok()
                {
                    cnt += 1;
                }
            }
            cnt
        })
        .await
        .unwrap_or(0);
        return Json(serde_json::json!({
            "ok": true,
            "imported_count": imported,
            "total_updates_seen": imported,
            "discovered_chats": [],
            "channel": ch,
        }))
        .into_response();
    }

    Json(serde_json::json!({
        "ok": true,
        "imported_count": 0,
        "total_updates_seen": 0,
        "discovered_chats": [],
        "channel": ch,
    }))
    .into_response()
}

pub async fn connect_channel_test_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    let ch_opt = tokio::task::spawn_blocking(move || vault.get_connect_channel(&id_c))
        .await
        .ok()
        .and_then(|r| r.ok())
        .flatten();
    let Some(ch) = ch_opt else {
        return api_err(StatusCode::NOT_FOUND, "Csatorna nem található.");
    };

    if ch.provider == "telegram" {
        match sync_telegram_channel_internal(&state, &ch, true, false).await {
            Ok(sum) => {
                let bot_desc = sum
                    .bot
                    .as_ref()
                    .map(|b| {
                        let uname = if b.username.is_empty() {
                            String::new()
                        } else {
                            format!(" (@{})", b.username)
                        };
                        format!("{}{}", b.first_name, uname)
                    })
                    .unwrap_or_else(|| ch.name.clone());
                let detail = format!(
                    "Telegram bot hitelesítve: {bot_desc} · {} felderített chat · {} új üzenet szinkronizálva.",
                    sum.discovered_chats.len(),
                    sum.imported_count
                );
                record_audit_event(
                    &state,
                    "connect_channel_tested",
                    &ch.name,
                    serde_json::json!({
                        "status": "connected",
                        "provider": "telegram",
                        "discovered_chats": sum.discovered_chats.len(),
                        "imported_messages": sum.imported_count,
                        "how": "ConnectPass",
                    }),
                )
                .await;
                return Json(serde_json::json!({
                    "ok": true,
                    "status": "connected",
                    "detail": detail,
                    "bot": sum.bot,
                    "discovered_chats": sum.discovered_chats,
                    "imported_messages": sum.imported_count,
                    "channel": sum.updated_channel,
                }))
                .into_response();
            }
            Err(e) => {
                let err_msg = format!("{e:#}");
                let vault_u = state.vault.clone();
                let cid_u = id.clone();
                let _ = tokio::task::spawn_blocking(move || vault_u.set_connect_channel_status(&cid_u, "error")).await;
                return Json(serde_json::json!({
                    "ok": false,
                    "status": "error",
                    "detail": err_msg,
                }))
                .into_response();
            }
        }
    }

    if ch.provider == "mcp" {
        return match test_mcp_channel(&state, &ch).await {
            Ok((detail, extra)) => {
                record_audit_event(
                    &state,
                    "connect_channel_tested",
                    &ch.name,
                    serde_json::json!({ "status": "connected", "provider": "mcp", "detail": detail }),
                )
                .await;
                Json(serde_json::json!({
                    "ok": true,
                    "status": "connected",
                    "detail": detail,
                    "mcp": extra,
                }))
                .into_response()
            }
            Err(e) => {
                let msg = format!("{e:#}");
                let vault_u = state.vault.clone();
                let cid_u = id.clone();
                let _ = tokio::task::spawn_blocking(move || vault_u.set_connect_channel_status(&cid_u, "error")).await;
                Json(serde_json::json!({ "ok": false, "status": "error", "detail": msg })).into_response()
            }
        };
    }

    let cfg = parse_config_map(&ch.config_json);
    let secret_opt = resolve_channel_secret_opt(&state, &ch).await.ok().flatten();
    let client = build_http_client(8);

    let test_res: anyhow::Result<String> = async {
        match ch.provider.as_str() {
            "talkpass" => Ok("Belső Iroh P2P TalkPass csatorna aktív.".into()),
            "teams" => {
                if ch.auth_mode == "graph_oauth" {
                    let tid = cfg_str(&cfg, "tenant_id");
                    let cid_app = cfg_str(&cfg, "client_id");
                    let team_id = cfg_str(&cfg, "team_id");
                    let chan_id = cfg_str(&cfg, "channel_id");
                    let sec = secret_opt
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| anyhow::anyhow!("Hiányzik az Entra ID Client Secret."))?;
                    let token_url = format!("https://login.microsoftonline.com/{tid}/oauth2/v2.0/token");
                    let access = fetch_oauth2_client_token(
                        &state,
                        &token_url,
                        cid_app,
                        sec,
                        "https://graph.microsoft.com/.default",
                    )
                    .await?;
                    let g_url = format!("https://graph.microsoft.com/v1.0/teams/{team_id}/channels/{chan_id}");
                    egress_guard(&state, "connectpass_teams_test", &g_url)?;
                    let resp = client
                        .get(&g_url)
                        .header(reqwest::header::AUTHORIZATION, format!("Bearer {access}"))
                        .send()
                        .await?;
                    let status = resp.status();
                    let json: Value = serde_json::from_slice(&resp.bytes().await?).unwrap_or(Value::Null);
                    if !status.is_success() {
                        anyhow::bail!("Teams Graph HTTP {} hiba.", status.as_u16());
                    }
                    let disp = json.get("displayName").and_then(|v| v.as_str()).unwrap_or(chan_id);
                    Ok(format!("Microsoft Teams Graph csatorna hitelesítve: {disp}"))
                } else {
                    let url = ch.endpoint_url.trim();
                    if !(url.starts_with("http://") || url.starts_with("https://")) {
                        anyhow::bail!("Add meg a Teams Workflow / Webhook URL-t.");
                    }
                    egress_guard(&state, "connectpass_teams_test", url)?;
                    let sub_auth = cfg_str(&cfg, "sub_auth_mode");
                    let req = client.head(url);
                    let req = apply_http_auth_headers(&state, req, if sub_auth.is_empty() { "none" } else { sub_auth }, &cfg, secret_opt.as_deref(), &[]).await?;
                    match req.send().await {
                        Ok(r) if r.status().as_u16() < 500 => {
                            Ok(format!("Teams Workflow végpont elérhető (HTTP {}).", r.status().as_u16()))
                        }
                        Ok(r) => anyhow::bail!("Teams végpont hiba (HTTP {}).", r.status().as_u16()),
                        Err(e) => anyhow::bail!("Teams végpont nem elérhető: {e}"),
                    }
                }
            }
            "slack" => {
                if ch.auth_mode == "bot_token" {
                    let tok = secret_opt
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| anyhow::anyhow!("Hiányzik a Slack Bot OAuth Token (xoxb-...)."))?;
                    let url = "https://slack.com/api/auth.test";
                    egress_guard(&state, "connectpass_slack_test", url)?;
                    let resp = client
                        .post(url)
                        .header(reqwest::header::AUTHORIZATION, format!("Bearer {}", tok.trim()))
                        .send()
                        .await?;
                    let json: Value = serde_json::from_slice(&resp.bytes().await?).unwrap_or(Value::Null);
                    if !json.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                        let err = json.get("error").and_then(|v| v.as_str()).unwrap_or("auth_failed");
                        anyhow::bail!("Slack auth.test hiba: {err}");
                    }
                    let team = json.get("team").and_then(|v| v.as_str()).unwrap_or("Workspace");
                    let user = json.get("user").and_then(|v| v.as_str()).unwrap_or("bot");
                    Ok(format!("Slack Bot hitelesítve: {user} @ {team}"))
                } else {
                    let url = ch.endpoint_url.trim();
                    if !(url.starts_with("http://") || url.starts_with("https://")) {
                        anyhow::bail!("Add meg a Slack Incoming Webhook URL-t.");
                    }
                    egress_guard(&state, "connectpass_slack_test", url)?;
                    let resp = client.head(url).send().await?;
                    Ok(format!("Slack Webhook elérhető (HTTP {}).", resp.status().as_u16()))
                }
            }
            "email" => {
                if ch.auth_mode == "mailgun_api" {
                    let sec = secret_opt
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| anyhow::anyhow!("Hiányzik a Mailgun API kulcs."))?;
                    let domain = cfg_str(&cfg, "mailgun_domain");
                    if domain.is_empty() {
                        anyhow::bail!("Add meg a Mailgun domain nevet (pl. mg.skillpass.space).");
                    }
                    let base = resolve_mailgun_base_url(&cfg, &ch.endpoint_url)?;
                    let ep = format!("{base}/v3/domains/{}", domain.trim());
                    egress_guard(&state, "connectpass_mailgun_test", &ep)?;
                    let req = client
                        .get(&ep)
                        .basic_auth("api", Some(sec.trim()));
                    let (req, proxy_token) = attach_mailgun_proxy_auth(&state, &ep, req).await?;
                    let resp = req
                        .send()
                        .await
                        .map_err(|e| {
                            anyhow::anyhow!(
                                "Mailgun kapcsolódási hiba: {}",
                                redact_secrets(&e.to_string(), &[Some(sec), proxy_token.as_deref()])
                            )
                        })?;
                    if !resp.status().is_success() {
                        anyhow::bail!("Mailgun API HTTP {} hiba ({base}).", resp.status().as_u16());
                    }
                    Ok(format!("Mailgun kapcsolat OK ({base} · {}).", domain.trim()))
                } else if ch.auth_mode == "resend_api" {
                    let sec = secret_opt
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| anyhow::anyhow!("Hiányzik az HTTP Email API kulcs."))?;
                    let ep = if ch.endpoint_url.trim().is_empty() {
                        "https://api.resend.com/domains"
                    } else {
                        ch.endpoint_url.trim()
                    };
                    egress_guard(&state, "connectpass_email_test", ep)?;
                    let resp = client
                        .get(ep)
                        .header(reqwest::header::AUTHORIZATION, format!("Bearer {}", sec.trim()))
                        .send()
                        .await?;
                    if !resp.status().is_success() {
                        anyhow::bail!("Email API HTTP {} hiba.", resp.status().as_u16());
                    }
                    Ok("HTTP Email API kapcsolat sikeres.".into())
                } else {
                    let host = ch.endpoint_url.trim();
                    let port: u16 = cfg_str(&cfg, "smtp_port").parse().unwrap_or(587);
                    if host.is_empty() {
                        anyhow::bail!("Add meg az SMTP szerver címét.");
                    }
                    egress_guard(&state, "connectpass_smtp", &format!("https://{host}:{port}"))?;
                    let mut stream = tokio::time::timeout(
                        Duration::from_secs(5),
                        TcpStream::connect((host, port)),
                    )
                    .await
                    .map_err(|_| anyhow::anyhow!("SMTP kapcsolódási időtúllépés ({host}:{port})"))?
                    .map_err(|e| anyhow::anyhow!("SMTP TCP hiba ({host}:{port}): {e}"))?;
                    let mut buf = [0u8; 256];
                    let n = tokio::time::timeout(Duration::from_secs(3), tokio::io::AsyncReadExt::read(&mut stream, &mut buf))
                        .await
                        .ok()
                        .and_then(|r| r.ok())
                        .unwrap_or(0);
                    let banner = String::from_utf8_lossy(&buf[..n]).trim().to_string();
                    Ok(format!("SMTP szerver elérhető ({host}:{port}) {}", if banner.is_empty() { "" } else { &banner }))
                }
            }
            "call" => {
                if ch.auth_mode == "twilio_voice" {
                    let sid = cfg_str(&cfg, "provider_account_id");
                    if sid.is_empty() {
                        anyhow::bail!("Hiányzik a Twilio Account SID.");
                    }
                    let url = format!("https://api.twilio.com/2010-04-01/Accounts/{sid}.json");
                    egress_guard(&state, "connectpass_call_twilio", &url)?;
                    let req = apply_http_auth_headers(&state, client.get(&url), "twilio_voice", &cfg, secret_opt.as_deref(), &[]).await?;
                    let resp = req.send().await?;
                    if !resp.status().is_success() {
                        anyhow::bail!("Twilio HTTP {} hiba.", resp.status().as_u16());
                    }
                    Ok("Twilio Voice fiók hitelesítve.".into())
                } else {
                    let host = ch.endpoint_url.trim();
                    let port: u16 = cfg_str(&cfg, "sip_port").parse().unwrap_or(5060);
                    if host.is_empty() {
                        anyhow::bail!("Add meg a SIP szerver címét.");
                    }
                    tokio::time::timeout(Duration::from_secs(5), TcpStream::connect((host, port)))
                        .await
                        .map_err(|_| anyhow::anyhow!("SIP szerver időtúllépés ({host}:{port})"))?
                        .map_err(|e| anyhow::anyhow!("SIP TCP hiba ({host}:{port}): {e}"))?;
                    Ok(format!("SIP szerver elérhető ({host}:{port})."))
                }
            }
            "whatsapp" if ch.auth_mode == "meta_cloud" => {
                let pid = cfg_str(&cfg, "wa_phone_id");
                let ver = { let v = cfg_str(&cfg, "wa_api_version"); if v.is_empty() { "v21.0" } else { v } };
                if pid.is_empty() {
                    anyhow::bail!("Hiányzik a WhatsApp Phone Number ID.");
                }
                let url = format!("https://graph.facebook.com/{ver}/{pid}");
                egress_guard(&state, "connectpass_whatsapp_test", &url)?;
                let req = apply_http_auth_headers(&state, client.get(&url), "meta_cloud", &cfg, secret_opt.as_deref(), &[]).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    anyhow::bail!("WhatsApp Graph HTTP {} hiba.", resp.status().as_u16());
                }
                Ok(format!("WhatsApp Business Cloud API aktív (Phone ID: {pid})."))
            }
            "sms" if ch.auth_mode == "twilio" => {
                let sid = cfg_str(&cfg, "provider_account_id");
                if sid.is_empty() {
                    anyhow::bail!("Hiányzik a Twilio Account SID.");
                }
                let url = format!("https://api.twilio.com/2010-04-01/Accounts/{sid}.json");
                egress_guard(&state, "connectpass_sms_test", &url)?;
                let req = apply_http_auth_headers(&state, client.get(&url), "twilio", &cfg, secret_opt.as_deref(), &[]).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    anyhow::bail!("Twilio HTTP {} hiba.", resp.status().as_u16());
                }
                Ok(format!("Twilio SMS hitelesítve ({sid})."))
            }
            "messenger" if ch.auth_mode == "meta_page_token" => {
                let page_id = cfg_str(&cfg, "fb_page_id");
                if page_id.is_empty() {
                    anyhow::bail!("Hiányzik a Facebook Page ID.");
                }
                let url = format!("https://graph.facebook.com/v21.0/{page_id}?fields=name,id");
                egress_guard(&state, "connectpass_messenger_test", &url)?;
                let req = apply_http_auth_headers(&state, client.get(&url), "meta_page_token", &cfg, secret_opt.as_deref(), &[]).await?;
                let resp = req.send().await?;
                if !resp.status().is_success() {
                    anyhow::bail!("Messenger Graph HTTP {} hiba.", resp.status().as_u16());
                }
                let json: Value = serde_json::from_slice(&resp.bytes().await?).unwrap_or(Value::Null);
                let pname = json.get("name").and_then(|v| v.as_str()).unwrap_or(page_id);
                Ok(format!("Messenger oldal hitelesítve: {pname}"))
            }
            "mobile_push" => {
                if ch.auth_mode == "skillpass_mobile" {
                    Ok("SkillPass Mobile P2P push csatorna aktív.".into())
                } else {
                    let url = ch.endpoint_url.trim();
                    if !(url.starts_with("http://") || url.starts_with("https://")) {
                        anyhow::bail!("Add meg a Push Gateway URL-t.");
                    }
                    egress_guard(&state, "connectpass_push_test", url)?;
                    let req = apply_http_auth_headers(&state, client.head(url), &ch.auth_mode, &cfg, secret_opt.as_deref(), &[]).await?;
                    let resp = req.send().await?;
                    if resp.status().as_u16() >= 500 {
                        anyhow::bail!("Push Gateway HTTP {} hiba.", resp.status().as_u16());
                    }
                    Ok(format!("Mobil Push átjáró elérhető (HTTP {}).", resp.status().as_u16()))
                }
            }
            _ => {
                let url = ch.endpoint_url.trim();
                if !(url.starts_with("http://") || url.starts_with("https://")) {
                    anyhow::bail!("Add meg a HTTP/HTTPS végpont URL-t.");
                }
                egress_guard(&state, "connectpass_test", url)?;
                let req = apply_http_auth_headers(&state, client.head(url), &ch.auth_mode, &cfg, secret_opt.as_deref(), &[]).await?;
                let resp = req.send().await?;
                let code = resp.status().as_u16();
                if code >= 500 || code == 401 || code == 403 {
                    anyhow::bail!("Végpont HTTP {code} hiba.");
                }
                Ok(format!("Végpont ellenőrizve (HTTP {code} · {}).", if ch.auth_mode == "none" { "Auth nélkül" } else { &ch.auth_mode }))
            }
        }
    }
    .await;

    let (ok, next_status, detail) = match test_res {
        Ok(d) => (true, "connected".to_string(), d),
        Err(e) => (false, "error".to_string(), format!("{e:#}")),
    };

    let vault_u = state.vault.clone();
    let cid_u = id.clone();
    let st_u = next_status.clone();
    let _ = tokio::task::spawn_blocking(move || vault_u.set_connect_channel_status(&cid_u, &st_u)).await;

    record_audit_event(
        &state,
        "connect_channel_tested",
        &ch.name,
        serde_json::json!({ "status": next_status, "detail": detail, "how": "ConnectPass" }),
    )
    .await;

    Json(serde_json::json!({ "ok": ok, "status": next_status, "detail": detail })).into_response()
}

pub async fn connect_messages_list_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<MessagesListQuery>,
) -> Response {
    if let Err(resp) = check_role_channel_action(&state, q.actor_role_id.as_deref(), "channel_read") {
        return resp;
    }
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.list_connect_messages(&id_c, limit)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn connect_messages_create_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut req): Json<CreateConnectMessageReq>,
) -> Response {
    let action = if req.status == "draft" {
        "channel_draft"
    } else if !req.reply_to_id.trim().is_empty() {
        "channel_reply"
    } else {
        "channel_draft"
    };
    if let Err(resp) = check_role_channel_action(&state, req.actor_role_id.as_deref(), action) {
        return resp;
    }

    let vault = state.vault.clone();
    let id_c = id.clone();
    let reply_to_c = req.reply_to_id.clone();
    let (ch_opt, reply_orig_opt) = tokio::task::spawn_blocking(move || {
        let ch = vault.get_connect_channel(&id_c).ok().flatten();
        let orig = if reply_to_c.trim().is_empty() {
            None
        } else {
            vault.get_connect_message(reply_to_c.trim()).ok().flatten()
        };
        (ch, orig)
    })
    .await
    .unwrap_or((None, None));

    let Some(ch) = ch_opt else {
        return api_err(StatusCode::NOT_FOUND, "Csatorna nem található.");
    };

    if req.status.trim() != "draft" {
        let mut meta = parse_config_map(&req.metadata_json);
        match dispatch_connect_outbound(
            &state,
            &ch,
            &req.subject,
            &req.body,
            &mut meta,
            reply_orig_opt.as_ref(),
        )
        .await
        {
            Ok(out) => {
                if !meta.is_empty() {
                    req.metadata_json = serde_json::to_string(&meta).unwrap_or(req.metadata_json);
                }
                if req.subject.trim().is_empty() && out.delivered && !out.target_label.is_empty() && ch.provider == "telegram" {
                    req.subject = out.target_label;
                }
                req.status = "sent".into();
            }
            Err(e) => {
                return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
            }
        }
    }

    let vault2 = state.vault.clone();
    let id_c2 = id.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault2.create_connect_message(&id_c2, &req_c)).await {
        Ok(Ok(msg)) => {
            let _ = state.signal_tx.send(
                serde_json::json!({
                    "type": "connect_message_received",
                    "channel_id": msg.channel_id,
                    "message": msg,
                })
                .to_string(),
            );
            record_audit_event(
                &state,
                if msg.status == "draft" {
                    "connect_message_drafted"
                } else {
                    "connect_message_sent"
                },
                &msg.channel_id,
                serde_json::json!({
                    "message_id": msg.id,
                    "sender_kind": msg.sender_kind,
                    "sender_label": msg.sender_label,
                    "how": "ConnectPass",
                }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "message": msg })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn connect_messages_update_handler(
    State(state): State<AppState>,
    Path(msg_id): Path<String>,
    Json(mut req): Json<UpdateConnectMessageReq>,
) -> Response {
    if let Err(resp) = check_role_channel_action(&state, req.actor_role_id.as_deref(), "channel_edit") {
        return resp;
    }

    let vault = state.vault.clone();
    let mid_lookup = msg_id.clone();
    let (existing_opt, ch_opt) = tokio::task::spawn_blocking(move || {
        let msg = vault.get_connect_message(&mid_lookup).ok().flatten();
        let ch = msg
            .as_ref()
            .and_then(|m| vault.get_connect_channel(&m.channel_id).ok().flatten());
        (msg, ch)
    })
    .await
    .unwrap_or((None, None));

    let Some(existing) = existing_opt else {
        return api_err(StatusCode::NOT_FOUND, "Üzenet nem található.");
    };

    if existing.status == "draft"
        && req.status.as_deref().map(str::trim) == Some("sent")
        && let Some(ref ch) = ch_opt
    {
        let mut meta = parse_config_map(
            req.metadata_json
                .as_deref()
                .unwrap_or(&existing.metadata_json),
        );
        let body = req.body.as_deref().unwrap_or(&existing.body).trim().to_string();
        let subj = req.subject.as_deref().unwrap_or(&existing.subject).trim().to_string();
        let effective_subj = if meta.get("chat_title").and_then(|v| v.as_str()) == Some(subj.as_str()) {
            String::new()
        } else {
            subj
        };
        match dispatch_connect_outbound(&state, ch, &effective_subj, &body, &mut meta, None).await {
            Ok(_) => {
                if !meta.is_empty() {
                    req.metadata_json = Some(serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into()));
                }
            }
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        }
    }

    let vault2 = state.vault.clone();
    let mid_c = msg_id.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault2.update_connect_message(&mid_c, &req_c)).await {
        Ok(Ok(Some(msg))) => {
            record_audit_event(
                &state,
                "connect_message_edited",
                &msg.channel_id,
                serde_json::json!({ "message_id": msg.id, "status": msg.status, "how": "ConnectPass" }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "message": msg })).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Üzenet nem található."),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct DeleteMessageQuery {
    pub actor_role_id: Option<String>,
}

pub async fn connect_messages_delete_handler(
    State(state): State<AppState>,
    Path(msg_id): Path<String>,
    Query(q): Query<DeleteMessageQuery>,
) -> Response {
    if let Err(resp) = check_role_channel_action(&state, q.actor_role_id.as_deref(), "channel_delete") {
        return resp;
    }
    let vault = state.vault.clone();
    let mid_c = msg_id.clone();
    match tokio::task::spawn_blocking(move || vault.soft_delete_connect_message(&mid_c)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "connect_message_deleted",
                    &msg_id,
                    serde_json::json!({ "how": "ConnectPass" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn dispatch_monitor_alert_to_channels(
    state: &AppState,
    channel_ids: &[String],
    host: &str,
    alert: &MonitorAlertEventDto,
) {
    if channel_ids.is_empty() {
        return;
    }
    let vault = state.vault.clone();
    let cids = channel_ids.to_vec();
    let channels: Vec<ConnectChannelDto> = tokio::task::spawn_blocking(move || {
        cids.into_iter()
            .filter_map(|cid| vault.get_connect_channel(&cid).ok().flatten())
            .filter(|ch| ch.enabled)
            .collect()
    })
    .await
    .unwrap_or_default();

    for ch in channels {
        let mut meta = serde_json::Map::new();
        meta.insert("metric".into(), serde_json::json!(alert.metric));
        meta.insert("current_value".into(), serde_json::json!(alert.current_value));
        meta.insert("threshold_value".into(), serde_json::json!(alert.threshold_value));
        let subj = format!("MonitorPass ({host}) [{}] {}", alert.severity.to_uppercase(), alert.metric);
        let status = match dispatch_connect_outbound(state, &ch, &subj, &alert.message, &mut meta, None).await {
            Ok(res) if res.delivered => "sent".to_string(),
            Ok(_) => "received".to_string(),
            Err(e) => {
                meta.insert("delivered".into(), Value::from(false));
                meta.insert("error".into(), Value::from(format!("{e:#}")));
                "failed".to_string()
            }
        };
        let vault_w = state.vault.clone();
        let cid = ch.id.clone();
        let host_s = host.to_string();
        let al = alert.clone();
        let meta_s = Value::Object(meta).to_string();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = vault_w.create_connect_message(
                &cid,
                &CreateConnectMessageReq {
                    direction: "system_alert".into(),
                    sender_kind: "system".into(),
                    sender_label: format!("MonitorPass · {host_s}"),
                    subject: format!("[{}] {}", al.severity.to_uppercase(), al.metric),
                    body: al.message,
                    status,
                    reply_to_id: String::new(),
                    metadata_json: meta_s,
                    actor_role_id: None,
                },
            );
        })
        .await;
    }
}

pub fn spawn_telegram_poller_loop(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(4)) => {}
            _ = stop_rx.changed() => {
                if *stop_rx.borrow() {
                    return;
                }
            }
        }
        loop {
            if *stop_rx.borrow() {
                break;
            }
            let flag = TELEGRAM_POLL_IN_FLIGHT.get_or_init(|| AtomicBool::new(false));
            if flag
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
            {
                let base_dir = crate::updater_base_dir(&state);
                let profile = filepass_sync::load_network_sovereignty_profile(&base_dir);
                if profile.mode != filepass_sync::NetworkSovereigntyMode::LocalOnly {
                    let vault = state.vault.clone();
                    let channels = tokio::task::spawn_blocking(move || vault.list_connect_channels())
                        .await
                        .ok()
                        .and_then(|r| r.ok())
                        .unwrap_or_default();

                    for ch in channels {
                        if ch.provider != "telegram" || !ch.enabled || !ch.has_secret {
                            continue;
                        }
                        let cfg = parse_config_map(&ch.config_json);
                        let poll_enabled = cfg
                            .get("poll_enabled")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true);
                        if !poll_enabled {
                            continue;
                        }
                        if let Err(e) = sync_telegram_channel_internal(&state, &ch, true, true).await {
                            tracing::debug!(channel_id = %ch.id, "Telegram background poll failed: {e:#}");
                        }
                    }
                }
                flag.store(false, Ordering::SeqCst);
            }

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use filepass_vault::{UpsertConnectChannelReq, VaultManager};
    use std::fs;

    #[test]
    fn connectpass_channel_defaults_and_alert_write_work() {
        let tmp = std::env::temp_dir().join(format!("sp_conn_mod_{}", crate::now_unix_ms()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        let ch = vm
            .upsert_connect_channel(
                None,
                &UpsertConnectChannelReq {
                    name: "Alerts Slack".into(),
                    provider: "slack".into(),
                    sync_scope: "local_only".into(),
                    enabled: true,
                    ..Default::default()
                },
                None,
            )
            .unwrap();
        assert_eq!(ch.status, "local_ready");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parse_telegram_updates_extracts_dm_group_and_skips_bot_echoes() {
        let dm_update = serde_json::json!({
            "update_id": 1001,
            "message": {
                "message_id": 55,
                "date": 1797198000,
                "from": { "id": 8994506984_i64, "is_bot": false, "first_name": "István", "username": "kerek" },
                "chat": { "id": 8994506984_i64, "type": "private", "first_name": "István", "username": "kerek" },
                "text": "/status cpu"
            }
        });
        let p1 = parse_telegram_update_item(&dm_update, 1000).unwrap();
        assert_eq!(p1.update_id, 1001);
        assert_eq!(p1.chat.as_ref().unwrap().chat_id, "8994506984");
        let inb = p1.inbound.unwrap();
        assert_eq!(inb.command, "/status");
        assert_eq!(inb.command_args, "cpu");
        assert_eq!(inb.sender_label, "István (@kerek)");

        let grp_update = serde_json::json!({
            "update_id": 1002,
            "my_chat_member": {
                "chat": { "id": -100199228833_i64, "type": "supergroup", "title": "AI2Know.IT" },
                "from": { "id": 8994506984_i64, "is_bot": false, "first_name": "István" }
            }
        });
        let p2 = parse_telegram_update_item(&grp_update, 2000).unwrap();
        assert_eq!(p2.chat.as_ref().unwrap().title, "AI2Know.IT");
        assert!(p2.inbound.is_none());

        let bot_update = serde_json::json!({
            "update_id": 1003,
            "message": {
                "message_id": 56,
                "date": 1797198010,
                "from": { "id": 777_i64, "is_bot": true, "first_name": "AIBootcamp.hu" },
                "chat": { "id": -100199228833_i64, "type": "supergroup", "title": "AI2Know.IT" },
                "text": "Bot reply"
            }
        });
        let p3 = parse_telegram_update_item(&bot_update, 3000).unwrap();
        assert!(p3.inbound.is_none());
    }

    #[test]
    fn sanitize_telegram_err_redacts_token() {
        let masked = sanitize_telegram_err(
            "error sending request for url (https://api.telegram.org/bot123:SECRET_TOKEN/getMe)",
            "123:SECRET_TOKEN",
        );
        assert!(!masked.contains("SECRET_TOKEN"));
        assert!(masked.contains("bot***/getMe"));
    }

    #[test]
    fn hmac_sha256_and_base64_match_rfc_vectors() {
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let mac = hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            mac,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // RFC 4648 Basic Auth vector
        assert_eq!(base64_encode_std(b"Aladdin:open sesame"), "QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
    }

    #[test]
    fn teams_adaptive_card_and_mcp_sse_parser_work() {
        let card = build_teams_adaptive_card("Alert", "Disk low");
        assert_eq!(card["type"], "message");
        assert_eq!(card["attachments"][0]["content"]["type"], "AdaptiveCard");
        assert_eq!(card["attachments"][0]["content"]["body"][0]["text"], "Alert");

        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"serverInfo\":{\"name\":\"SkillPass-MCP\"}}}\n\n";
        let parsed = parse_mcp_jsonrpc_body(sse).unwrap();
        assert_eq!(parsed["result"]["serverInfo"]["name"], "SkillPass-MCP");
    }

    #[test]
    fn mailgun_region_resolves_eu_default_and_global() {
        let mut cfg = Map::new();
        assert_eq!(resolve_mailgun_base_url(&cfg, "").unwrap(), "https://mgeu.skillpass.space");
        cfg.insert("mailgun_region".into(), Value::String("eu".into()));
        assert_eq!(resolve_mailgun_base_url(&cfg, "").unwrap(), "https://mgeu.skillpass.space");
        cfg.insert("mailgun_region".into(), Value::String("us".into()));
        assert_eq!(resolve_mailgun_base_url(&cfg, "").unwrap(), "https://mg.skillpass.space");
        cfg.insert("mailgun_region".into(), Value::String("direct_eu".into()));
        assert_eq!(resolve_mailgun_base_url(&cfg, "").unwrap(), "https://api.eu.mailgun.net");
        cfg.insert("mailgun_region".into(), Value::String("direct_us".into()));
        assert_eq!(resolve_mailgun_base_url(&cfg, "").unwrap(), "https://api.mailgun.net");
        cfg.insert("mailgun_region".into(), Value::String("custom".into()));
        assert_eq!(
            resolve_mailgun_base_url(&cfg, "https://mailgun-proxy.cegem.hu/").unwrap(),
            "https://mailgun-proxy.cegem.hu"
        );
        assert!(resolve_mailgun_base_url(&cfg, "http://mailgun-proxy.cegem.hu").is_err());
        assert!(resolve_mailgun_base_url(&cfg, "").is_err());
        assert!(resolve_mailgun_base_url(&cfg, "https://user:pass@mailgun-proxy.cegem.hu").is_err());

        // Host check for X-SkillPass-Auth invariant
        assert!(is_skillpass_mailgun_proxy_url("https://mgeu.skillpass.space/v3/domains/test"));
        assert!(is_skillpass_mailgun_proxy_url("https://mg.skillpass.space/v3/test/messages"));
        assert!(is_skillpass_mailgun_proxy_url("https://mgeu.skillpass.space:443/v3/test/messages"));
        assert!(!is_skillpass_mailgun_proxy_url("http://mgeu.skillpass.space/v3/test/messages"));
        assert!(!is_skillpass_mailgun_proxy_url("https://api.eu.mailgun.net/v3/test/messages"));
        assert!(!is_skillpass_mailgun_proxy_url("https://api.mailgun.net/v3/test/messages"));
        assert!(!is_skillpass_mailgun_proxy_url("https://mgeu.skillpass.space.evil.com/v3/test"));
        assert!(!is_skillpass_mailgun_proxy_url("https://user:pass@mgeu.skillpass.space/v3/test"));
        assert!(!is_skillpass_mailgun_proxy_url("https://mailgun-proxy.cegem.hu/v3/test"));
        assert!(!is_skillpass_mailgun_proxy_url("https://mgeu.skillpass.space:8443/v3/test"));

        // Redaction masks both api_key and access_token
        let redacted = redact_secrets(
            "err key-abc123 and ory_at_xyz987",
            &[Some("key-abc123"), Some("ory_at_xyz987")],
        );
        assert!(!redacted.contains("key-abc123"));
        assert!(!redacted.contains("ory_at_xyz987"));
        assert_eq!(redacted, "err *** and ***");

        let (b, raw) = build_mailgun_multipart_body("a@mg.skillpass.space", "b@x.hu", "Teszt", "Helló", None);
        assert!(!b.is_empty());
        assert!(String::from_utf8_lossy(&raw).contains("a@mg.skillpass.space"));
    }
}

pub(crate) fn is_skillpass_mailgun_proxy_url(raw_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    if !matches!(parsed.port(), None | Some(443)) {
        return false;
    }
    matches!(
        parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("mgeu.skillpass.space") | Some("mg.skillpass.space")
    )
}

pub(crate) fn resolve_mailgun_base_url(
    cfg: &Map<String, Value>,
    endpoint_url: &str,
) -> anyhow::Result<String> {
    let region = cfg_str(cfg, "mailgun_region");
    let ep_raw = if !endpoint_url.trim().is_empty() {
        endpoint_url.trim()
    } else {
        cfg_str(cfg, "mailgun_custom_url")
    };
    let ep = ep_raw.trim_end_matches('/');

    if region == "custom" || !endpoint_url.trim().is_empty() {
        if ep.is_empty() {
            anyhow::bail!("Saját Mailgun proxy módban add meg a HTTPS címet (pl. https://mailgun-proxy.cegem.hu).");
        }
        let parsed = reqwest::Url::parse(ep)
            .map_err(|_| anyhow::anyhow!("Érvénytelen Mailgun proxy URL: https://... formátum szükséges."))?;
        if parsed.scheme() != "https" {
            anyhow::bail!("Biztonsági okokból a saját Mailgun proxy csak https:// címet használhat (HTTP tiltott).");
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            anyhow::bail!("A Mailgun proxy URL nem tartalmazhat beágyazott felhasználónevet vagy jelszót.");
        }
        if parsed.host_str().is_none_or(str::is_empty) {
            anyhow::bail!("A Mailgun proxy URL-ből hiányzik a hostnév.");
        }
        return Ok(ep.to_string());
    }

    Ok(match region {
        "us" => "https://mg.skillpass.space".to_string(),
        "direct_eu" => "https://api.eu.mailgun.net".to_string(),
        "direct_us" => "https://api.mailgun.net".to_string(),
        _ => "https://mgeu.skillpass.space".to_string(),
    })
}

async fn attach_mailgun_proxy_auth(
    state: &AppState,
    url: &str,
    req: reqwest::RequestBuilder,
) -> anyhow::Result<(reqwest::RequestBuilder, Option<String>)> {
    if !is_skillpass_mailgun_proxy_url(url) {
        return Ok((req, None));
    }
    match crate::acquire_space_access_token(state, "Mailgun fix IP proxy használatához").await {
        Ok(token) => Ok((
            req.header("X-SkillPass-Auth", format!("Bearer {token}")),
            Some(token),
        )),
        Err(resp) => {
            let status = resp.status();
            if status == axum::http::StatusCode::UNAUTHORIZED {
                anyhow::bail!(
                    "A SkillPass Fix IP Proxy használatához aktív SkillPass.ID bejelentkezés szükséges. Lépj be a SkillPass.ID fiókoddal, vagy válts Közvetlen / Saját host módra."
                );
            }
            anyhow::bail!(
                "Nem sikerült lekérni a SkillPass.ID hozzáférési tokent a Mailgun fix IP proxyhoz (HTTP {}). Lépj be újra, vagy válts Közvetlen / Saját host módra.",
                status.as_u16()
            );
        }
    }
}

fn build_mailgun_multipart_body(
    from: &str,
    to: &str,
    subject: &str,
    text: &str,
    attachment: Option<(&str, &[u8])>,
) -> (String, Vec<u8>) {
    let boundary = "----SkillPassMailgunBoundary9F4A2C";
    let mut out = Vec::with_capacity(2048);
    let mut push_field = |name: &str, val: &str| {
        out.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n").as_bytes());
    };
    push_field("from", from);
    push_field("to", to);
    push_field("subject", subject);
    push_field("text", text);
    if let Some((fname, bytes)) = attachment {
        let safe_name: String = fname
            .chars()
            .map(|c| if matches!(c, '"' | '\r' | '\n' | '\\') { '_' } else { c })
            .collect();
        out.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"attachment\"; filename=\"{safe_name}\"\r\nContent-Type: application/pdf\r\n\r\n"
            )
            .as_bytes(),
        );
        out.extend_from_slice(bytes);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (boundary.to_string(), out)
}
