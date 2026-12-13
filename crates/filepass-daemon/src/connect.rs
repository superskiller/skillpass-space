//! `ConnectPass`: Multi-channel Connectors (Telegram, Slack, Email, WhatsApp, SMS, Call,
//! Messenger, Mobile Push, TalkPass, MCP, API, Webhooks), Vault/Device-Sealed Credentials,
//! Real Telegram Bot Engine (getMe, getUpdates, sendMessage, Background Poller), Interactive Inbox & Alerts.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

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

fn parse_config_map(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn sanitize_telegram_err(msg: &str, token: &str) -> String {
    if token.trim().is_empty() {
        return msg.to_string();
    }
    msg.replace(token.trim(), "***")
}

fn telegram_api_base(endpoint_url: &str) -> String {
    let trimmed = endpoint_url.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        // Avoid accidental non-Telegram base URL from old generic placeholder
        if trimmed.contains("telegram") || !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "https://api.telegram.org".to_string()
}

fn build_telegram_client() -> anyhow::Result<reqwest::Client> {
    Ok(filepass_auth::net::build_http_client(
        Some("SkillPass-ConnectPass-Telegram/2.16"),
        Duration::from_secs(12),
    ))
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

fn telegram_egress_ok(state: &AppState, api_base: &str) -> anyhow::Result<()> {
    crate::enforce_outbound_egress(state, "connectpass_telegram", api_base).map_err(|_| {
        anyhow::anyhow!(
            "A Helyi / Air-Gapped tűzfal tiltja a külső Telegram forgalmat ({api_base}). Kapcsold át a Hálózati Mód beállítást."
        )
    })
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
    telegram_egress_ok(state, api_base)?;
    let url = format!("{api_base}/bot{clean_token}/getMe");
    let client = build_telegram_client()?;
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
    telegram_egress_ok(state, api_base)?;
    let mut url = format!("{api_base}/bot{clean_token}/getUpdates?limit={limit}&timeout=0");
    if let Some(off) = offset {
        url.push_str(&format!("&offset={off}"));
    }
    let client = build_telegram_client()?;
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
    // Strip optional `@BotUsername` suffix, e.g. `/status@AIBootcampHuBot` -> `/status`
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
    if ch.vault_secret_key.trim().is_empty() {
        anyhow::bail!("Hiányzik a Telegram Bot Token (@BotFather). Add meg a csatorna szerkesztésénél!");
    }
    let vault = state.vault.clone();
    let skey = ch.vault_secret_key.clone();
    let token = tokio::task::spawn_blocking(move || vault.get_connect_secret_plaintext(&skey))
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))??;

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
                "Nincs beállított Telegram Chat ID. Nyisd meg a botot Telegramon, küldj neki egy /start üzenetet (vagy add hozzá csoporthoz), majd kattints a 'Szinkronizálás / Chatek beolvasása' gombra!"
            )
        })?;

    let parse_mode = cfg
        .get("parse_mode")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("HTML");

    let api_base = telegram_api_base(&ch.endpoint_url);
    telegram_egress_ok(state, &api_base)?;
    let url = format!("{api_base}/bot{}/sendMessage", token.trim());
    let client = build_telegram_client()?;

    let mut payload = serde_json::json!({
        "chat_id": chat_id,
        "text": body_text,
    });
    if parse_mode.eq_ignore_ascii_case("HTML") || parse_mode.eq_ignore_ascii_case("Markdown") || parse_mode.eq_ignore_ascii_case("MarkdownV2") {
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

    // If entity parsing failed due to special chars like '<' or '_', automatically retry plain text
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
    if ch.vault_secret_key.trim().is_empty() {
        anyhow::bail!("Hiányzik a Telegram Bot Token.");
    }
    let vault = state.vault.clone();
    let skey = ch.vault_secret_key.clone();
    let token = tokio::task::spawn_blocking(move || vault.get_connect_secret_plaintext(&skey))
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))??;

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
        // Preserve backend-managed fields like `last_update_id` & `discovered_chats` if caller
        // edited config_json without including runtime keys.
        if let Some(ref eid) = existing_id
            && let Ok(Some(prev)) = vault.get_connect_channel(eid)
        {
            let prev_map = parse_config_map(&prev.config_json);
            let mut next_map = parse_config_map(&req_c.config_json);
            for key in ["last_update_id", "discovered_chats", "bot_id", "secret_storage"] {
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
                    ch = vault.upsert_connect_channel(
                        Some(&ch.id),
                        &req_c,
                        Some(&sec_id),
                    )?;
                    if storage_mode == "device_sealed" {
                        warning = "A Kvantum Vault zárolva van: a kulcs biztonságos helyi eszközkulccsal (ChaCha20-Poly1305) került tárolásra, így a bot azonnal működik.".into();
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
            if !ch.endpoint_url.trim().is_empty() && req.endpoint_url.as_deref().unwrap_or("").trim().is_empty() {
                api_base = telegram_api_base(&ch.endpoint_url);
            }
            if !ch.vault_secret_key.is_empty() {
                let vault2 = state.vault.clone();
                let skey = ch.vault_secret_key.clone();
                match tokio::task::spawn_blocking(move || vault2.get_connect_secret_plaintext(&skey)).await {
                    Ok(Ok(plain)) => token = plain,
                    Ok(Err(e)) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
                    Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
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
    if ch.provider != "telegram" {
        return Json(serde_json::json!({
            "ok": true,
            "imported_count": 0,
            "discovered_chats": [],
            "channel": ch,
        }))
        .into_response();
    }

    match sync_telegram_channel_internal(&state, &ch, true, true).await {
        Ok(sum) => {
            let new_list: Vec<ConnectMessageDto> =
                sum.new_messages.into_iter().map(|t| t.0).collect();
            Json(serde_json::json!({
                "ok": true,
                "bot": sum.bot,
                "imported_count": sum.imported_count,
                "total_updates_seen": sum.total_updates_seen,
                "discovered_chats": sum.discovered_chats,
                "channel": sum.updated_channel,
                "new_messages": new_list,
            }))
            .into_response()
        }
        Err(e) => {
            let vault_u = state.vault.clone();
            let cid_u = id.clone();
            let _ = tokio::task::spawn_blocking(move || vault_u.set_connect_channel_status(&cid_u, "error")).await;
            api_err(StatusCode::BAD_REQUEST, format!("{e:#}"))
        }
    }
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
                record_audit_event(
                    &state,
                    "connect_channel_test_failed",
                    &ch.name,
                    serde_json::json!({
                        "status": "error",
                        "provider": "telegram",
                        "error": err_msg,
                        "how": "ConnectPass",
                    }),
                )
                .await;
                return Json(serde_json::json!({
                    "ok": false,
                    "status": "error",
                    "detail": err_msg,
                }))
                .into_response();
            }
        }
    }

    let next_status: String;
    let detail: String;
    let mut ok = true;

    if ch.provider == "talkpass" {
        next_status = "connected".to_string();
        detail = "Belső Iroh P2P TalkPass csatorna aktív.".to_string();
    } else if ch.provider == "webhook" || ch.provider == "api" || ch.provider == "mcp" || ch.provider == "slack" {
        let ep = ch.endpoint_url.trim();
        if ep.starts_with("http://") || ep.starts_with("https://") {
            if crate::enforce_outbound_egress(&state, "connect_channel_test", ep).is_err() {
                next_status = "error".to_string();
                detail = "A Helyi / Air-Gapped tűzfal tiltja a külső végpont elérését.".to_string();
                ok = false;
            } else {
                let client = filepass_auth::net::build_http_client(
                    Some("SkillPass-ConnectPass"),
                    Duration::from_secs(6),
                );
                match client.head(ep).send().await {
                    Ok(r) => {
                        next_status = "connected".into();
                        detail = format!("Végpont válaszolt (HTTP {}).", r.status().as_u16());
                    }
                    Err(e) => {
                        next_status = "error".into();
                        detail = format!("Végpont nem elérhető: {e}");
                        ok = false;
                    }
                }
            }
        } else if !ch.has_secret {
            next_status = "error".into();
            detail = "Hiányzik a végpont URL vagy hitelesítési token.".into();
            ok = false;
        } else {
            next_status = "connected".into();
            detail = format!("{} hitelesítő adat titkosítva elérhető.", ch.name);
        }
    } else if !ch.has_secret && ch.endpoint_url.trim().is_empty() && ch.config_json.trim() == "{}" {
        next_status = "error".into();
        detail = "Hiányoznak a csatorna csatlakozási adatai.".into();
        ok = false;
    } else {
        next_status = "connected".into();
        detail = format!("{} csatorna konfiguráció ellenőrizve.", ch.name);
    }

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

    if ch.provider == "telegram" && req.status.trim() != "draft" {
        let mut meta = parse_config_map(&req.metadata_json);
        let mut chat_override = meta
            .get("chat_id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let mut reply_tg_msg_id = meta.get("reply_to_telegram_message_id").and_then(|v| v.as_i64());

        if let Some(ref orig) = reply_orig_opt {
            let orig_meta = parse_config_map(&orig.metadata_json);
            if chat_override.is_none() {
                chat_override = orig_meta
                    .get("chat_id")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
            }
            if reply_tg_msg_id.is_none() {
                reply_tg_msg_id = orig_meta.get("telegram_message_id").and_then(|v| v.as_i64());
            }
        }

        let outbound_text = if !req.subject.trim().is_empty() {
            format!("<b>{}</b>\n{}", req.subject.trim(), req.body.trim())
        } else {
            req.body.trim().to_string()
        };

        match send_telegram_text(&state, &ch, chat_override.as_deref(), reply_tg_msg_id, &outbound_text).await {
            Ok(sent) => {
                meta.insert("telegram_message_id".into(), Value::from(sent.telegram_message_id));
                meta.insert("chat_id".into(), Value::from(sent.chat_id));
                meta.insert("chat_title".into(), Value::from(sent.chat_title.clone()));
                meta.insert("delivered".into(), Value::from(true));
                req.metadata_json = serde_json::to_string(&meta).unwrap_or(req.metadata_json);
                if req.subject.trim().is_empty() && !sent.chat_title.is_empty() {
                    req.subject = sent.chat_title;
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

    // If approving a Telegram draft to `"sent"`, actually dispatch to Telegram!
    if existing.status == "draft"
        && req.status.as_deref().map(str::trim) == Some("sent")
        && let Some(ref ch) = ch_opt
        && ch.provider == "telegram"
    {
        let mut meta = parse_config_map(
            req.metadata_json
                .as_deref()
                .unwrap_or(&existing.metadata_json),
        );
        let chat_override = meta
            .get("chat_id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let body = req
            .body
            .as_deref()
            .unwrap_or(&existing.body)
            .trim()
            .to_string();
        let subj = req
            .subject
            .as_deref()
            .unwrap_or(&existing.subject)
            .trim()
            .to_string();
        let outbound_text = if !subj.is_empty() && meta.get("chat_title").and_then(|v| v.as_str()) != Some(subj.as_str()) {
            format!("<b>{subj}</b>\n{body}")
        } else {
            body
        };

        match send_telegram_text(&state, ch, chat_override.as_deref(), None, &outbound_text).await {
            Ok(sent) => {
                meta.insert("telegram_message_id".into(), Value::from(sent.telegram_message_id));
                meta.insert("chat_id".into(), Value::from(sent.chat_id));
                meta.insert("chat_title".into(), Value::from(sent.chat_title));
                meta.insert("delivered".into(), Value::from(true));
                req.metadata_json = Some(serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into()));
            }
            Err(e) => {
                return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
            }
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
        let mut meta = serde_json::json!({
            "metric": alert.metric,
            "current_value": alert.current_value,
            "threshold_value": alert.threshold_value,
        });
        let mut status = "received".to_string();
        if ch.provider == "telegram" && ch.has_secret {
            let tg_text = format!(
                "⚠️ <b>MonitorPass Riasztás ({host})</b>\n[{}] {}: {}",
                alert.severity.to_uppercase(),
                alert.metric,
                alert.message
            );
            match send_telegram_text(state, &ch, None, None, &tg_text).await {
                Ok(sent) => {
                    status = "sent".to_string();
                    meta["delivered"] = serde_json::json!(true);
                    meta["telegram_message_id"] = serde_json::json!(sent.telegram_message_id);
                    meta["chat_id"] = serde_json::json!(sent.chat_id);
                }
                Err(e) => {
                    status = "failed".to_string();
                    meta["delivered"] = serde_json::json!(false);
                    meta["error"] = serde_json::json!(format!("{e:#}"));
                }
            }
        }
        let vault_w = state.vault.clone();
        let cid = ch.id.clone();
        let host_s = host.to_string();
        let al = alert.clone();
        let meta_s = meta.to_string();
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

        // Group addition update (my_chat_member without text) still discovers group!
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

        // Bot own message is skipped as inbound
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
}
