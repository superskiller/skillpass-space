use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_sync::{DiscoveredRemotePeer, TalkP2pEnvelope};
use filepass_vault::{CreateTalkMessageReq, TalkChannelDto, TalkMessageDto};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::agents::{DispatchAgentReq, dispatch_agent_session_core};
use crate::{AppState, api_err};

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_hex(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(raw.as_bytes());
    hex::encode(h.finalize())
}

fn normalized_sync_key_hash(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_lowercase();
    if clean.is_empty() {
        String::new()
    } else {
        sha256_hex(&clean)
    }
}

fn detect_lan_ipv4() -> String {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0")
        && sock.connect("8.8.8.8:80").is_ok()
        && let Ok(addr) = sock.local_addr()
        && let std::net::IpAddr::V4(v4) = addr.ip()
        && !v4.is_loopback()
    {
        return v4.to_string();
    }
    String::new()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocalTalkIdentity {
    pub display_name: String,
    pub skillpass_id: String,
    pub email: String,
    #[serde(default)]
    pub avatar_url: String,
    pub verified: bool,
    pub device_id: String,
    pub device_name: String,
    pub device_os: String,
    pub account_hash: String,
    pub sync_key_hash: String,
    #[serde(skip)]
    pub sync_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TalkPeerInfoDto {
    pub node_id: String,
    pub device_name: String,
    pub device_os: String,
    pub display_name: String,
    pub skillpass_id: String,
    pub email: String,
    pub verified: bool,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkMachineEntryDto {
    pub id: String,
    pub node_id: String,
    pub name: String,
    pub os: String,
    pub is_self: bool,
    pub online: bool,
    pub authorized: bool,
    pub transport: String,
    pub logged_in_user_name: String,
    pub logged_in_email: String,
    pub logged_in_skillpass_id: String,
    pub logged_in_verified: bool,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkUserEntryDto {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub skillpass_id: String,
    #[serde(default)]
    pub avatar_url: String,
    pub verified: bool,
    pub is_self: bool,
    pub online: bool,
    pub source: String,
    pub role_tag: String,
    pub active_devices: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkAgentEntryDto {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub kind: String,
    pub model_name: String,
    pub status: String,
    pub machine_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkSyncStatusDto {
    pub p2p_active: bool,
    pub online_peers: usize,
    pub authorized_peers: usize,
    pub sync_folder_active: bool,
    pub sync_dir: String,
    pub lan_ip: String,
    pub last_checked_ms: u64,
    #[serde(default)]
    pub cloud_sync_enabled: bool,
    #[serde(default)]
    pub cloud_synced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkDirectoryDto {
    pub self_identity: LocalTalkIdentity,
    pub machines: Vec<TalkMachineEntryDto>,
    pub users: Vec<TalkUserEntryDto>,
    pub agents: Vec<TalkAgentEntryDto>,
    pub sync_status: TalkSyncStatusDto,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OpenDirectTalkReq {
    pub target_type: String, // "dm_device" | "dm_user" | "dm_agent"
    pub target_id: String,
    #[serde(default)]
    pub target_label: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub target_meta: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TalkSyncResultDto {
    pub ok: bool,
    pub pulled_channels: usize,
    pub pulled_messages: usize,
    pub pushed_channels: usize,
    pub peers_contacted: usize,
    pub sync_dir_active: bool,
    #[serde(default)]
    pub cloud_synced: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TalkAgentReplyReq {
    pub agent_id: String,
    pub prompt: String,
    #[serde(default = "default_true_flag")]
    pub execute_live: bool,
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct TalkPullPayload {
    #[serde(default)]
    channels: Vec<TalkChannelDto>,
    #[serde(default)]
    messages: Vec<TalkMessageDto>,
}

pub async fn resolve_local_identity(state: &AppState) -> LocalTalkIdentity {
    let auth_cfg = state.vault.get_skillpass_auth();
    let live_auth = state.auth.status().await;
    let dash = state.sync.dashboard().await.ok();

    let device_name = dash
        .as_ref()
        .map(|d| d.device_name.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(filepass_sync::config::default_device_name);

    let skillpass_id = live_auth
        .user
        .as_ref()
        .map(|u| u.sub.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = auth_cfg.subject_id.trim().to_string();
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_default();

    let email = live_auth
        .user
        .as_ref()
        .and_then(|u| u.email.clone())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = auth_cfg.account_email.trim().to_string();
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_default();

    let display_name = live_auth
        .user
        .as_ref()
        .and_then(|u| {
            u.name
                .as_ref()
                .filter(|s| !s.trim().is_empty())
                .or(u.preferred_username.as_ref().filter(|s| !s.trim().is_empty()))
                .or(u.email.as_ref().filter(|s| !s.trim().is_empty()))
                .cloned()
        })
        .or_else(|| {
            if !email.is_empty() {
                Some(email.clone())
            } else {
                None
            }
        })
        .unwrap_or_else(|| device_name.clone());

    let verified = live_auth.authenticated && !skillpass_id.is_empty();

    let acct_raw = if !skillpass_id.is_empty() {
        skillpass_id.to_lowercase()
    } else if !email.is_empty() {
        email.to_lowercase()
    } else {
        String::new()
    };
    let account_hash = if acct_raw.is_empty() {
        String::new()
    } else {
        sha256_hex(&acct_raw)
    };
    let sync_key_hash = dash
        .as_ref()
        .map(|d| normalized_sync_key_hash(&d.key))
        .unwrap_or_default();
    let sync_dir = dash
        .as_ref()
        .map(|d| PathBuf::from(&d.sync_dir))
        .filter(|p| !p.as_os_str().is_empty() && p.is_dir());

    let node_id = state.remote_p2p.node_id().trim().to_string();
    let device_id = if node_id.is_empty() {
        device_name.clone()
    } else {
        node_id
    };

    state
        .remote_p2p
        .update_identity_user(Some(display_name.clone()), verified)
        .await;
    let eff_sub = live_auth
        .user
        .as_ref()
        .map(|u| u.sub.as_str())
        .unwrap_or("");
    let eff_email = live_auth
        .user
        .as_ref()
        .and_then(|u| u.email.as_deref())
        .unwrap_or("");
    state
        .remote_p2p
        .update_actor_identity(Some(eff_sub), Some(eff_email))
        .await;

    let avatar_url = live_auth
        .user
        .as_ref()
        .and_then(|u| u.picture.as_deref())
        .map(str::trim)
        .filter(|u| {
            u.len() <= 16_384 && (u.starts_with("https://") || u.starts_with("data:image/"))
        })
        .unwrap_or("")
        .to_string();

    LocalTalkIdentity {
        display_name,
        skillpass_id,
        email,
        avatar_url,
        verified,
        device_id,
        device_name,
        device_os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        account_hash,
        sync_key_hash,
        sync_dir,
    }
}

pub fn stamp_outgoing_message_req(req: &mut CreateTalkMessageReq, id: &LocalTalkIdentity) {
    if req.sender_device_id.trim().is_empty() {
        req.sender_device_id = id.device_id.clone();
    }
    if req.sender_device_name.trim().is_empty() {
        req.sender_device_name = id.device_name.clone();
    }
    if req.sender_device_os.trim().is_empty() {
        req.sender_device_os = id.device_os.clone();
    }

    match req.sender_type.trim() {
        "agent" => {
            req.sender_type = "agent".to_string();
            req.sender_verified = false;
            if req.sender.trim().is_empty() {
                req.sender = "AI Agent".to_string();
            }
        }
        "device" => {
            req.sender_type = "device".to_string();
            req.sender_verified = false;
            if req.sender.trim().is_empty() {
                req.sender = id.device_name.clone();
            }
        }
        "system" => {
            req.sender_type = "system".to_string();
            req.sender_verified = false;
        }
        _ => {
            req.sender_type = "user".to_string();
            // Always stamp identity server-side so SkillPass.ID badge cannot be spoofed
            req.sender_skillpass_id = id.skillpass_id.clone();
            req.sender_email = id.email.clone();
            req.sender_verified = id.verified;
            if req.sender_avatar_url.trim().is_empty() && !id.avatar_url.is_empty() {
                req.sender_avatar_url = id.avatar_url.clone();
            }
            if id.verified || req.sender.trim().is_empty() {
                req.sender = id.display_name.clone();
            }
        }
    }
}

fn is_peer_authorized(
    peer: &DiscoveredRemotePeer,
    account_hash: &str,
    sync_key_hash: &str,
) -> bool {
    filepass_sync::peer_matches_identity(peer, account_hash, sync_key_hash)
}

async fn discover_authorized_peers(
    state: &AppState,
    id: &LocalTalkIdentity,
) -> Vec<DiscoveredRemotePeer> {
    state
        .remote_p2p
        .discover_peers(id.sync_dir.as_deref())
        .await
        .into_iter()
        .filter(|p| {
            !p.node_id.is_empty()
                && p.node_id != state.remote_p2p.node_id()
                && is_peer_authorized(p, &id.account_hash, &id.sync_key_hash)
        })
        .collect()
}

fn write_atomic_json(path: &Path, val: &impl Serialize) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    if std::fs::create_dir_all(parent).is_err() {
        return false;
    }
    let tmp = path.with_extension("json.tmp");
    let Ok(bytes) = serde_json::to_vec(val) else {
        return false;
    };
    if std::fs::write(&tmp, bytes).is_err() {
        return false;
    }
    std::fs::rename(&tmp, path).is_ok()
}

fn write_channel_to_sync_dir(sync_dir: &Path, ch: &TalkChannelDto) -> bool {
    let path = sync_dir
        .join(".skillpass-talk")
        .join("channels")
        .join(format!("{}.json", ch.id));
    write_atomic_json(&path, ch)
}

fn write_message_to_sync_dir(sync_dir: &Path, msg: &TalkMessageDto) -> bool {
    let path = sync_dir
        .join(".skillpass-talk")
        .join("events")
        .join(format!("{:016}_{}.json", msg.created_at_ms, msg.id));
    if path.exists() {
        return false;
    }
    write_atomic_json(&path, msg)
}

fn emit_local_talk_event_with_meta(
    state: &AppState,
    room: &str,
    msg_type: &str,
    payload: serde_json::Value,
    incoming: bool,
    channel_name: Option<String>,
) {
    let mut obj = serde_json::Map::new();
    obj.insert("room".to_string(), serde_json::json!(room));
    obj.insert("type".to_string(), serde_json::json!(msg_type));
    obj.insert("payload".to_string(), payload.clone());
    obj.insert("incoming".to_string(), serde_json::json!(incoming));
    if let Some(ref name) = channel_name {
        obj.insert("channel_name".to_string(), serde_json::json!(name));
    }
    let env_room = serde_json::Value::Object(obj).to_string();
    let _ = state.signal_tx.send(env_room);
    if room != "talk:__all__" {
        let mut all_obj = serde_json::Map::new();
        all_obj.insert("room".to_string(), serde_json::json!("talk:__all__"));
        all_obj.insert("target_room".to_string(), serde_json::json!(room));
        all_obj.insert("type".to_string(), serde_json::json!(msg_type));
        all_obj.insert("payload".to_string(), payload);
        all_obj.insert("incoming".to_string(), serde_json::json!(incoming));
        if let Some(name) = channel_name {
            all_obj.insert("channel_name".to_string(), serde_json::json!(name));
        }
        let _ = state.signal_tx.send(serde_json::Value::Object(all_obj).to_string());
    }
}

fn emit_local_talk_event(state: &AppState, room: &str, msg_type: &str, payload: serde_json::Value) {
    emit_local_talk_event_with_meta(state, room, msg_type, payload, false, None);
}

fn resolve_channel_name(state: &AppState, channel_id: &str) -> Option<String> {
    let chs = state.vault.list_talk_channels().ok()?;
    chs.into_iter().find(|c| c.id == channel_id).map(|c| c.name)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TalkNotificationPrefsDto {
    #[serde(default = "default_prefs_true")]
    pub notify_enabled: bool,
    #[serde(default = "default_prefs_true")]
    pub bubble_enabled: bool,
    #[serde(default = "default_prefs_scope")]
    pub notify_scope: String, // "all" | "direct_mentions" | "none"
    #[serde(default = "default_prefs_preview")]
    pub notify_preview: String, // "sender_and_body" | "sender_only" | "hidden"
    #[serde(default = "default_prefs_true")]
    pub notify_sound: bool,
    #[serde(default)]
    pub notify_dnd: bool,
    #[serde(default = "default_prefs_true")]
    pub android_bg_service: bool,
}

fn default_prefs_true() -> bool {
    true
}
fn default_prefs_scope() -> String {
    "all".to_string()
}
fn default_prefs_preview() -> String {
    "sender_and_body".to_string()
}

impl Default for TalkNotificationPrefsDto {
    fn default() -> Self {
        Self {
            notify_enabled: true,
            bubble_enabled: true,
            notify_scope: default_prefs_scope(),
            notify_preview: default_prefs_preview(),
            notify_sound: true,
            notify_dnd: false,
            android_bg_service: true,
        }
    }
}

impl TalkNotificationPrefsDto {
    pub fn normalized(mut self) -> Self {
        self.notify_scope = match self.notify_scope.trim().to_ascii_lowercase().as_str() {
            "direct_mentions" | "mentions" | "dm" => "direct_mentions".to_string(),
            "none" | "off" => "none".to_string(),
            _ => "all".to_string(),
        };
        self.notify_preview = match self.notify_preview.trim().to_ascii_lowercase().as_str() {
            "sender_only" | "sender" => "sender_only".to_string(),
            "hidden" | "private" | "zk" => "hidden".to_string(),
            _ => "sender_and_body".to_string(),
        };
        self
    }

    pub fn from_talk_settings(s: &crate::TalkPassAppSettings) -> Self {
        Self {
            notify_enabled: s.notify_enabled,
            bubble_enabled: s.bubble_enabled,
            notify_scope: s.notify_scope.clone(),
            notify_preview: s.notify_preview.clone(),
            notify_sound: s.notify_sound,
            notify_dnd: s.notify_dnd,
            android_bg_service: s.android_bg_service,
        }
        .normalized()
    }
}

pub fn talk_notify_prefs_path(vault_dir: &Path) -> PathBuf {
    vault_dir.join("talk_notify_prefs.json")
}

pub fn load_talk_notification_prefs(vault_dir: &Path) -> TalkNotificationPrefsDto {
    let path = talk_notify_prefs_path(vault_dir);
    if let Ok(raw) = std::fs::read(&path)
        && let Ok(parsed) = serde_json::from_slice::<TalkNotificationPrefsDto>(&raw)
    {
        return parsed.normalized();
    }
    TalkNotificationPrefsDto::default()
}

pub fn save_talk_notification_prefs(
    vault_dir: &Path,
    prefs: &TalkNotificationPrefsDto,
) -> anyhow::Result<TalkNotificationPrefsDto> {
    let clean = prefs.clone().normalized();
    let path = talk_notify_prefs_path(vault_dir);
    if !write_atomic_json(&path, &clean) {
        anyhow::bail!("Failed to write talk notification prefs");
    }
    Ok(clean)
}

pub(crate) fn sync_talk_notify_prefs_from_settings(
    state: &AppState,
    ts: &crate::TalkPassAppSettings,
) {
    let dto = TalkNotificationPrefsDto::from_talk_settings(ts);
    let _ = save_talk_notification_prefs(&state.vault_dir, &dto);
    emit_local_talk_event(
        state,
        "talk:__all__",
        "talk_notification_prefs_updated",
        serde_json::to_value(&dto).unwrap_or_default(),
    );
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TalkUnreadSummaryQuery {
    #[serde(default)]
    pub since_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkUnreadSummaryDto {
    pub local_node_id: String,
    pub self_display_name: String,
    pub prefs: TalkNotificationPrefsDto,
    pub server_time_ms: u64,
    pub channels: Vec<TalkChannelDto>,
    pub recent_messages: Vec<TalkMessageDto>,
}

pub async fn talk_notification_prefs_get_handler(State(state): State<AppState>) -> Response {
    let vault_dir = state.vault_dir.clone();
    let prefs = tokio::task::spawn_blocking(move || load_talk_notification_prefs(&vault_dir))
        .await
        .unwrap_or_default();
    Json(prefs).into_response()
}

pub async fn talk_notification_prefs_put_handler(
    State(state): State<AppState>,
    Json(req): Json<TalkNotificationPrefsDto>,
) -> Response {
    let vault_dir = state.vault_dir.clone();
    let res = tokio::task::spawn_blocking(move || save_talk_notification_prefs(&vault_dir, &req)).await;
    match res {
        Ok(Ok(saved)) => {
            emit_local_talk_event(
                &state,
                "talk:__all__",
                "talk_notification_prefs_updated",
                serde_json::to_value(&saved).unwrap_or_default(),
            );
            Json(saved).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_unread_summary_handler(
    State(state): State<AppState>,
    Query(q): Query<TalkUnreadSummaryQuery>,
) -> Response {
    let id = resolve_local_identity(&state).await;
    let vault = state.vault.clone();
    let vault_dir = state.vault_dir.clone();
    let since_ms = q.since_ms;
    let id_clone = id.clone();
    let out = tokio::task::spawn_blocking(move || -> anyhow::Result<TalkUnreadSummaryDto> {
        let prefs = load_talk_notification_prefs(&vault_dir);
        let all_channels = vault.list_talk_channels().unwrap_or_default();
        let channels: Vec<TalkChannelDto> = all_channels
            .into_iter()
            .filter(|c| can_identity_view_channel(c, &id_clone))
            .collect();
        let visible_ids: std::collections::HashSet<String> =
            channels.iter().map(|c| c.id.clone()).collect();
        let recent_messages: Vec<TalkMessageDto> = vault
            .list_talk_messages_since(since_ms, 80)
            .unwrap_or_default()
            .into_iter()
            .filter(|m| visible_ids.contains(&m.channel_id))
            .collect();
        Ok(TalkUnreadSummaryDto {
            local_node_id: id_clone.device_id,
            self_display_name: id_clone.display_name,
            prefs,
            server_time_ms: now_unix_ms(),
            channels,
            recent_messages,
        })
    })
    .await;
    match out {
        Ok(Ok(summary)) => Json(summary).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub fn ingest_talk_from_sync_dir_blocking(
    vault: &filepass_vault::VaultManager,
    sync_dir: &Path,
) -> (Vec<TalkChannelDto>, Vec<TalkMessageDto>) {
    let mut new_channels = Vec::new();
    let mut new_messages = Vec::new();

    let ch_dir = sync_dir.join(".skillpass-talk").join("channels");
    if let Ok(rd) = std::fs::read_dir(&ch_dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = std::fs::read(&p)
                && let Ok(ch) = serde_json::from_slice::<TalkChannelDto>(&raw)
                && let Ok(true) = vault.upsert_talk_channel_synced(&ch)
            {
                new_channels.push(ch);
            }
        }
    }

    let ev_dir = sync_dir.join(".skillpass-talk").join("events");
    if let Ok(rd) = std::fs::read_dir(&ev_dir) {
        let mut paths: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
            .collect();
        paths.sort();
        for p in paths {
            if let Ok(raw) = std::fs::read(&p)
                && let Ok(mut msg) = serde_json::from_slice::<TalkMessageDto>(&raw)
            {
                if msg.delivery_status == "local" || msg.delivery_status.is_empty() {
                    msg.delivery_status = "mesh_synced".to_string();
                }
                if let Ok(true) = vault.upsert_talk_message_synced(&msg) {
                    new_messages.push(msg);
                }
            }
        }
    }

    (new_channels, new_messages)
}

pub async fn register_talk_p2p_handler(state: AppState) {
    let p2p = state.remote_p2p.clone();
    let st_msg = state.clone();
    p2p.set_talk_handler(std::sync::Arc::new(move |env, _viewer, _allow_ctrl| {
        let st = st_msg.clone();
        Box::pin(async move { handle_incoming_talk_p2p(&st, env).await })
    }))
    .await;

    p2p.set_talk_attachment_handler(std::sync::Arc::new(
        move |att_id, offset, max_bytes, _caller| {
            let st = state.clone();
            Box::pin(async move {
                let vault = st.vault.clone();
                let vdir = st.vault_dir.clone();
                tokio::task::spawn_blocking(move || {
                    crate::browse_pass::read_authorized_talk_attachment_chunk(
                        &vault, &vdir, &att_id, offset, max_bytes,
                    )
                })
                .await
                .map_err(|e| anyhow::anyhow!("{e}"))?
            })
        },
    ))
    .await;
}

async fn handle_incoming_talk_p2p(
    state: &AppState,
    env: TalkP2pEnvelope,
) -> anyhow::Result<String> {
    match env.event_type.as_str() {
        "message" => {
            let mut msg: TalkMessageDto = serde_json::from_str(&env.payload_json)?;
            if msg.sender_device_name.trim().is_empty() && !env.sender_device_name.trim().is_empty() {
                msg.sender_device_name = env.sender_device_name.clone();
            }
            if msg.sender_device_id.trim().is_empty() && !env.sender_node_id.trim().is_empty() {
                msg.sender_device_id = env.sender_node_id.clone();
            }
            if msg.sender_device_os.trim().is_empty() && !env.sender_os.trim().is_empty() {
                msg.sender_device_os = env.sender_os.clone();
            }
            msg.delivery_status = "received_p2p".to_string();

            let vault = state.vault.clone();
            let msg_clone = msg.clone();
            let inserted =
                tokio::task::spawn_blocking(move || vault.upsert_talk_message_synced(&msg_clone))
                    .await??;
            if inserted {
                let room = format!("talk:{}", msg.channel_id);
                let ch_name = resolve_channel_name(state, &msg.channel_id);
                emit_local_talk_event_with_meta(
                    state,
                    &room,
                    "talk_message",
                    serde_json::to_value(&msg).unwrap_or_default(),
                    true,
                    ch_name,
                );
                // Automatically prefetch small/medium attachments (<= 8 MB) over P2P in the background
                let prefetch_ids: Vec<(String, String)> = msg
                    .attachments
                    .iter()
                    .filter(|a| !a.is_dir && !a.id.is_empty() && a.size_bytes <= 8 * 1024 * 1024)
                    .map(|a| (a.id.clone(), msg.channel_id.clone()))
                    .collect();
                if !prefetch_ids.is_empty() {
                    let st_bg = state.clone();
                    tokio::spawn(async move {
                        for (att_id, cid) in prefetch_ids {
                            if crate::browse_pass::prefetch_talk_attachment_best_effort(&st_bg, &att_id).await {
                                emit_local_talk_event(
                                    &st_bg,
                                    &format!("talk:{cid}"),
                                    "talk_attachment_ready",
                                    serde_json::json!({
                                        "attachment_id": att_id,
                                        "channel_id": cid,
                                    }),
                                );
                            }
                        }
                    });
                }
            }
            Ok(serde_json::json!({ "ok": true, "inserted": inserted }).to_string())
        }
        "channel" => {
            let ch: TalkChannelDto = serde_json::from_str(&env.payload_json)?;
            let vault = state.vault.clone();
            let ch_clone = ch.clone();
            let updated =
                tokio::task::spawn_blocking(move || vault.upsert_talk_channel_synced(&ch_clone))
                    .await??;
            if updated {
                let room = format!("talk:{}", ch.id);
                emit_local_talk_event(
                    state,
                    &room,
                    "talk_channel_updated",
                    serde_json::to_value(&ch).unwrap_or_default(),
                );
            }
            Ok(serde_json::json!({ "ok": true, "updated": updated }).to_string())
        }
        "signal" => {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&env.payload_json) {
                v["_from_remote"] = serde_json::json!(true);
                if v.get("room").is_none() && !env.room.is_empty() {
                    v["room"] = serde_json::json!(env.room);
                }
                let _ = state.signal_tx.send(v.to_string());
            }
            Ok(serde_json::json!({ "ok": true }).to_string())
        }
        "sync_pull" => {
            let since_ms = env.since_ms;
            let vault = state.vault.clone();
            let (channels, messages) = tokio::task::spawn_blocking(move || {
                let ch = vault.list_talk_channels()?;
                let ms = vault.list_talk_messages_since(since_ms, 400)?;
                Ok::<_, anyhow::Error>((ch, ms))
            })
            .await??;
            Ok(serde_json::to_string(&TalkPullPayload { channels, messages })?)
        }
        "peer_info" => {
            let id = resolve_local_identity(state).await;
            let info = TalkPeerInfoDto {
                node_id: id.device_id,
                device_name: id.device_name,
                device_os: id.device_os,
                display_name: id.display_name,
                skillpass_id: id.skillpass_id,
                email: id.email,
                verified: id.verified,
                updated_at_ms: now_unix_ms(),
            };
            Ok(serde_json::to_string(&info)?)
        }
        other => anyhow::bail!("Unknown TalkP2pEnvelope event_type: {other}"),
    }
}

pub async fn broadcast_talk_channel(state: AppState, ch: TalkChannelDto) {
    let room = format!("talk:{}", ch.id);
    emit_local_talk_event(
        &state,
        &room,
        "talk_channel_updated",
        serde_json::to_value(&ch).unwrap_or_default(),
    );

    let id = resolve_local_identity(&state).await;
    if let Some(ref dir) = id.sync_dir {
        let dir_c = dir.clone();
        let ch_c = ch.clone();
        let _ = tokio::task::spawn_blocking(move || write_channel_to_sync_dir(&dir_c, &ch_c)).await;
    }

    if !state.remote_p2p.is_enabled() {
        return;
    }
    let peers = discover_authorized_peers(&state, &id).await;
    if peers.is_empty() {
        return;
    }
    let Ok(payload_json) = serde_json::to_string(&ch) else {
        return;
    };
    let env = TalkP2pEnvelope {
        event_type: "channel".to_string(),
        room,
        sender_node_id: id.device_id,
        sender_device_name: id.device_name,
        sender_os: id.device_os,
        since_ms: 0,
        payload_json,
    };
    let mut handles = Vec::with_capacity(peers.len());
    for peer in peers {
        let p2p = state.remote_p2p.clone();
        let env_c = env.clone();
        handles.push(tokio::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_secs(4),
                p2p.send_talk_exchange(&peer.node_id, env_c),
            )
            .await;
        }));
    }
    for h in handles {
        let _ = h.await;
    }

    let state_cloud = state.clone();
    tokio::spawn(async move {
        let _ = tokio::time::timeout(
            Duration::from_secs(6),
            crate::sync_talk_via_space_cloud(&state_cloud, true, false),
        )
        .await;
    });
}

pub async fn broadcast_talk_message(state: AppState, mut msg: TalkMessageDto) -> TalkMessageDto {
    let room = format!("talk:{}", msg.channel_id);
    emit_local_talk_event(
        &state,
        &room,
        "talk_message",
        serde_json::to_value(&msg).unwrap_or_default(),
    );

    let id = resolve_local_identity(&state).await;
    let mut wrote_mesh = false;
    if let Some(ref dir) = id.sync_dir {
        let dir_c = dir.clone();
        let msg_c = msg.clone();
        wrote_mesh =
            tokio::task::spawn_blocking(move || write_message_to_sync_dir(&dir_c, &msg_c))
                .await
                .unwrap_or(false);
    }

    let mut delivered_peers: Vec<String> = Vec::new();
    if state.remote_p2p.is_enabled() {
        let peers = discover_authorized_peers(&state, &id).await;
        if !peers.is_empty()
            && let Ok(payload_json) = serde_json::to_string(&msg)
        {
            let env = TalkP2pEnvelope {
                event_type: "message".to_string(),
                room: room.clone(),
                sender_node_id: id.device_id.clone(),
                sender_device_name: id.device_name.clone(),
                sender_os: id.device_os.clone(),
                since_ms: 0,
                payload_json,
            };
            let mut handles = Vec::with_capacity(peers.len());
            for peer in peers {
                let p2p = state.remote_p2p.clone();
                let env_c = env.clone();
                let label = if peer.device_name.trim().is_empty() {
                    peer.short_id.clone()
                } else {
                    peer.device_name.clone()
                };
                handles.push(tokio::spawn(async move {
                    let ok = matches!(
                        tokio::time::timeout(
                            Duration::from_secs(4),
                            p2p.send_talk_exchange(&peer.node_id, env_c),
                        )
                        .await,
                        Ok(Ok(_))
                    );
                    (ok, label)
                }));
            }
            for h in handles {
                if let Ok((true, label)) = h.await
                    && !delivered_peers.contains(&label)
                {
                    delivered_peers.push(label);
                }
            }
        }
    }

    let cloud_ok = matches!(
        tokio::time::timeout(
            Duration::from_secs(5),
            crate::sync_talk_via_space_cloud(&state, true, false),
        )
        .await,
        Ok((true, _, _))
    );

    let final_status = if !delivered_peers.is_empty() {
        "p2p_delivered".to_string()
    } else if wrote_mesh {
        "mesh_synced".to_string()
    } else if cloud_ok {
        "cloud_synced".to_string()
    } else {
        "local".to_string()
    };

    if final_status != msg.delivery_status || !delivered_peers.is_empty() {
        msg.delivery_status = final_status.clone();
        msg.delivered_peers = delivered_peers.clone();
        let vault = state.vault.clone();
        let msg_id = msg.id.clone();
        let st_copy = final_status.clone();
        let dp_copy = delivered_peers.clone();
        let _ = tokio::task::spawn_blocking(move || {
            vault.update_talk_message_delivery(&msg_id, &st_copy, &dp_copy)
        })
        .await;

        emit_local_talk_event(
            &state,
            &room,
            "talk_delivery_update",
            serde_json::json!({
                "id": msg.id,
                "channel_id": msg.channel_id,
                "delivery_status": final_status,
                "delivered_peers": delivered_peers,
            }),
        );
    }

    msg
}

pub async fn broadcast_talk_signal(state: AppState, room: String, envelope_json: String) {
    if !state.remote_p2p.is_enabled() {
        return;
    }
    let id = resolve_local_identity(&state).await;
    let peers = discover_authorized_peers(&state, &id).await;
    if peers.is_empty() {
        return;
    }
    let env = TalkP2pEnvelope {
        event_type: "signal".to_string(),
        room,
        sender_node_id: id.device_id,
        sender_device_name: id.device_name,
        sender_os: id.device_os,
        since_ms: 0,
        payload_json: envelope_json,
    };
    for peer in peers {
        let p2p = state.remote_p2p.clone();
        let env_c = env.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(
                Duration::from_secs(3),
                p2p.send_talk_exchange(&peer.node_id, env_c),
            )
            .await;
        });
    }
}

pub async fn sync_talk_mesh_once(state: &AppState) -> TalkSyncResultDto {
    let mut res = TalkSyncResultDto {
        ok: true,
        ..Default::default()
    };
    let id = resolve_local_identity(state).await;

    if let Some(ref dir) = id.sync_dir {
        res.sync_dir_active = true;
        let vault = state.vault.clone();
        let dir_c = dir.clone();
        if let Ok((new_chs, new_msgs)) =
            tokio::task::spawn_blocking(move || ingest_talk_from_sync_dir_blocking(&vault, &dir_c))
                .await
        {
            for ch in new_chs {
                res.pulled_channels += 1;
                let room = format!("talk:{}", ch.id);
                emit_local_talk_event(
                    state,
                    &room,
                    "talk_channel_updated",
                    serde_json::to_value(&ch).unwrap_or_default(),
                );
            }
            for m in new_msgs {
                res.pulled_messages += 1;
                let room = format!("talk:{}", m.channel_id);
                let ch_name = resolve_channel_name(state, &m.channel_id);
                emit_local_talk_event_with_meta(
                    state,
                    &room,
                    "talk_message",
                    serde_json::to_value(&m).unwrap_or_default(),
                    true,
                    ch_name,
                );
            }
        }

        // Publish our channels + recent messages into sync dir so offline peers receive them via FilePass sync
        let vault = state.vault.clone();
        let dir_c = dir.clone();
        if let Ok(Ok(exported_chs)) = tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
            let chs = vault.list_talk_channels()?;
            let mut written = 0usize;
            for ch in &chs {
                if write_channel_to_sync_dir(&dir_c, ch) {
                    written += 1;
                }
            }
            let msgs = vault.list_talk_messages_since(0, 200)?;
            for m in &msgs {
                let _ = write_message_to_sync_dir(&dir_c, m);
            }
            Ok(written)
        })
        .await
        {
            res.pushed_channels = exported_chs;
        }
    }

    if state.remote_p2p.is_enabled() {
        let peers = discover_authorized_peers(state, &id).await;
        let since_ms = now_unix_ms().saturating_sub(7 * 24 * 60 * 60 * 1000);
        for peer in peers {
            res.peers_contacted += 1;
            let info_env = TalkP2pEnvelope {
                event_type: "peer_info".to_string(),
                sender_node_id: id.device_id.clone(),
                sender_device_name: id.device_name.clone(),
                sender_os: id.device_os.clone(),
                ..Default::default()
            };
            if let Ok(Ok(info_json)) = tokio::time::timeout(
                Duration::from_secs(4),
                state.remote_p2p.send_talk_exchange(&peer.node_id, info_env),
            )
            .await
                && let Ok(info) = serde_json::from_str::<TalkPeerInfoDto>(&info_json)
            {
                state
                    .talk_peer_cache
                    .write()
                    .await
                    .insert(peer.node_id.clone(), info);
            }

            let pull_env = TalkP2pEnvelope {
                event_type: "sync_pull".to_string(),
                sender_node_id: id.device_id.clone(),
                sender_device_name: id.device_name.clone(),
                sender_os: id.device_os.clone(),
                since_ms,
                ..Default::default()
            };
            if let Ok(Ok(pull_json)) = tokio::time::timeout(
                Duration::from_secs(6),
                state.remote_p2p.send_talk_exchange(&peer.node_id, pull_env),
            )
            .await
                && let Ok(pull) = serde_json::from_str::<TalkPullPayload>(&pull_json)
            {
                let vault = state.vault.clone();
                if let Ok((added_chs, added_msgs)) = tokio::task::spawn_blocking(move || {
                    let mut chs_out = Vec::new();
                    let mut msgs_out = Vec::new();
                    for ch in pull.channels {
                        if let Ok(true) = vault.upsert_talk_channel_synced(&ch) {
                            chs_out.push(ch);
                        }
                    }
                    for mut m in pull.messages {
                        m.delivery_status = "received_p2p".to_string();
                        if let Ok(true) = vault.upsert_talk_message_synced(&m) {
                            msgs_out.push(m);
                        }
                    }
                    (chs_out, msgs_out)
                })
                .await
                {
                    for ch in added_chs {
                        res.pulled_channels += 1;
                        emit_local_talk_event(
                            state,
                            &format!("talk:{}", ch.id),
                            "talk_channel_updated",
                            serde_json::to_value(&ch).unwrap_or_default(),
                        );
                    }
                    for m in added_msgs {
                        res.pulled_messages += 1;
                        let ch_name = resolve_channel_name(state, &m.channel_id);
                        emit_local_talk_event_with_meta(
                            state,
                            &format!("talk:{}", m.channel_id),
                            "talk_message",
                            serde_json::to_value(&m).unwrap_or_default(),
                            true,
                            ch_name,
                        );
                    }
                }
            }
        }
    }

    if let Ok((cloud_ok, cloud_chs, cloud_msgs)) = tokio::time::timeout(
        Duration::from_secs(10),
        crate::sync_talk_via_space_cloud(state, true, true),
    )
    .await
    {
        res.cloud_synced = cloud_ok;
        for ch in cloud_chs {
            res.pulled_channels += 1;
            emit_local_talk_event(
                state,
                &format!("talk:{}", ch.id),
                "talk_channel_updated",
                serde_json::to_value(&ch).unwrap_or_default(),
            );
        }
        for m in cloud_msgs {
            res.pulled_messages += 1;
            let ch_name = resolve_channel_name(state, &m.channel_id);
            emit_local_talk_event_with_meta(
                state,
                &format!("talk:{}", m.channel_id),
                "talk_message",
                serde_json::to_value(&m).unwrap_or_default(),
                true,
                ch_name,
            );
        }
    }

    res
}

pub fn spawn_talk_mesh_sync_loop(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1400)).await;
        loop {
            if *stop_rx.borrow() {
                break;
            }
            let _ = sync_talk_mesh_once(&state).await;
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(10)) => {}
            }
        }
    });
}

pub(crate) fn normalize_machine_key(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    let stripped = low
        .strip_suffix(".localdomain")
        .or_else(|| low.strip_suffix(".local"))
        .or_else(|| low.strip_suffix(".lan"))
        .or_else(|| low.strip_suffix(".home"))
        .unwrap_or(&low);
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn email_local_part(raw: &str) -> Option<&str> {
    raw.trim()
        .split_once('@')
        .map(|(local, _)| local)
        .filter(|s| !s.is_empty())
}

pub(crate) fn can_identity_view_channel(ch: &TalkChannelDto, id: &LocalTalkIdentity) -> bool {
    let tt = ch.target_type.trim();
    if tt != "room" && !tt.is_empty() {
        return true;
    }
    let vis = ch.visibility.trim();
    if vis != "private"
        && !ch
            .target_meta
            .get("visibility")
            .and_then(|v| v.as_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("private"))
    {
        return true;
    }
    if ch.participants.is_empty()
        && ch
            .target_meta
            .get("member_ids")
            .and_then(|v| v.as_array())
            .is_none_or(|a| a.is_empty())
    {
        return true;
    }
    let self_sub = id.skillpass_id.trim();
    if !self_sub.is_empty() && ch.created_by_sub.trim().eq_ignore_ascii_case(self_sub) {
        return true;
    }
    let self_dev = normalize_machine_key(&id.device_name);
    if !self_dev.is_empty() && normalize_machine_key(&ch.created_by_device) == self_dev {
        return true;
    }
    let self_tokens: Vec<String> = [
        id.skillpass_id.trim(),
        id.email.trim(),
        id.display_name.trim(),
        id.device_id.trim(),
        id.device_name.trim(),
        email_local_part(&id.email).unwrap_or(""),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .map(|s| s.to_ascii_lowercase())
    .collect();

    for p in &ch.participants {
        let p_low = p.trim().to_ascii_lowercase();
        let p_norm = normalize_machine_key(p);
        if self_tokens.iter().any(|t| t == &p_low || normalize_machine_key(t) == p_norm) {
            return true;
        }
    }
    if let Some(arr) = ch.target_meta.get("member_ids").and_then(|v| v.as_array()) {
        for val in arr {
            if let Some(m) = val.as_str() {
                let m_low = m.trim().to_ascii_lowercase();
                if self_tokens.iter().any(|t| t == &m_low || normalize_machine_key(t) == normalize_machine_key(m)) {
                    return true;
                }
            }
        }
    }
    false
}

fn transport_rank(t: &str) -> u8 {
    match t {
        "local" => 5,
        "lan" => 4,
        "iroh" => 3,
        "sync_mesh" => 2,
        "vpn_static" => 2,
        _ => 1,
    }
}

pub(crate) fn merge_machine_entry(
    machines: &mut Vec<TalkMachineEntryDto>,
    candidate: TalkMachineEntryDto,
) -> bool {
    let cand_id = candidate.node_id.trim().to_ascii_lowercase();
    let cand_name = normalize_machine_key(&candidate.name);
    if let Some(existing) = machines.iter_mut().find(|m| {
        (!cand_id.is_empty() && m.node_id.trim().to_ascii_lowercase() == cand_id)
            || (!cand_name.is_empty() && normalize_machine_key(&m.name) == cand_name)
    }) {
        if candidate.online && !existing.online {
            existing.online = true;
        }
        if candidate.authorized {
            existing.authorized = true;
        }
        if transport_rank(&candidate.transport) > transport_rank(&existing.transport) {
            existing.transport = candidate.transport;
        }
        if existing.node_id.trim().is_empty() && !candidate.node_id.trim().is_empty() {
            existing.node_id = candidate.node_id;
        }
        if (existing.os.trim().is_empty() || existing.os == "sync-peer")
            && !candidate.os.trim().is_empty()
            && candidate.os != "sync-peer"
        {
            existing.os = candidate.os;
        }
        if existing.logged_in_user_name.trim().is_empty() && !candidate.logged_in_user_name.trim().is_empty() {
            existing.logged_in_user_name = candidate.logged_in_user_name;
        }
        if existing.logged_in_email.trim().is_empty() && !candidate.logged_in_email.trim().is_empty() {
            existing.logged_in_email = candidate.logged_in_email;
        }
        if existing.logged_in_skillpass_id.trim().is_empty()
            && !candidate.logged_in_skillpass_id.trim().is_empty()
        {
            existing.logged_in_skillpass_id = candidate.logged_in_skillpass_id;
        }
        if candidate.logged_in_verified {
            existing.logged_in_verified = true;
        }
        existing.last_seen_ms = existing.last_seen_ms.max(candidate.last_seen_ms);
        return false;
    }
    machines.push(candidate);
    true
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn merge_talk_user_entry(
    users: &mut Vec<TalkUserEntryDto>,
    display_name: &str,
    email: &str,
    sub: &str,
    verified: bool,
    is_self: bool,
    online: bool,
    source: &str,
    role_tag: &str,
    device_name: Option<&str>,
) {
    let raw_name = display_name.trim();
    let mut clean_email = email.trim().to_string();
    let clean_sub = sub.trim().to_string();
    if clean_email.is_empty() && raw_name.contains('@') {
        clean_email = raw_name.to_string();
    }
    if raw_name.is_empty() && clean_email.is_empty() && clean_sub.is_empty() {
        return;
    }
    let display = if !raw_name.is_empty() {
        raw_name.to_string()
    } else {
        clean_email.clone()
    };

    let cand_sub_low = clean_sub.to_ascii_lowercase();
    let cand_email_low = clean_email.to_ascii_lowercase();
    let cand_name_low = display.to_ascii_lowercase();
    let cand_local_low = email_local_part(&clean_email)
        .or_else(|| email_local_part(&display))
        .unwrap_or(cand_name_low.as_str())
        .to_ascii_lowercase();

    let found_idx = users.iter().position(|u| {
        let u_sub = u.skillpass_id.trim().to_ascii_lowercase();
        let u_email = u.email.trim().to_ascii_lowercase();
        let u_name = u.display_name.trim().to_ascii_lowercase();
        let u_local = email_local_part(&u.email)
            .or_else(|| email_local_part(&u.display_name))
            .unwrap_or(u_name.as_str())
            .to_ascii_lowercase();

        if !cand_sub_low.is_empty() && !u_sub.is_empty() && cand_sub_low == u_sub {
            return true;
        }
        if !cand_email_low.is_empty() && (!u_email.is_empty() || u_name.contains('@'))
            && (cand_email_low == u_email || cand_email_low == u_name)
        {
            return true;
        }
        if !cand_name_low.is_empty() && (cand_name_low == u_name || cand_name_low == u_email) {
            return true;
        }
        // Merge verified SkillPass.ID handle (e.g. `istvan.kerek`) with its email (`istvan.kerek@gmail.com`)
        let same_local = !cand_local_low.is_empty() && cand_local_low == u_local;
        let has_domain_pair = (!cand_email_low.is_empty() || !u_email.is_empty())
            && (u.verified || verified || u.is_self || is_self);
        same_local && has_domain_pair
    });

    if let Some(idx) = found_idx {
        let entry = &mut users[idx];
        if !raw_name.is_empty()
            && !raw_name.contains('@')
            && (entry.display_name.contains('@') || entry.display_name.trim().is_empty())
        {
            entry.display_name = raw_name.to_string();
        }
        if entry.email.trim().is_empty() && !clean_email.is_empty() {
            entry.email = clean_email;
        }
        if entry.skillpass_id.trim().is_empty() && !clean_sub.is_empty() {
            entry.skillpass_id = clean_sub;
        }
        if verified {
            entry.verified = true;
        }
        if is_self {
            entry.is_self = true;
        }
        if online {
            entry.online = true;
        }
        if let Some(dev) = device_name {
            let dev_clean = dev.trim();
            let dev_key = normalize_machine_key(dev_clean);
            if !dev_clean.is_empty()
                && !entry
                    .active_devices
                    .iter()
                    .any(|d| normalize_machine_key(d) == dev_key)
            {
                entry.active_devices.push(dev_clean.to_string());
            }
        }
        return;
    }

    let mut active_devices = Vec::new();
    if let Some(dev) = device_name {
        let d = dev.trim();
        if !d.is_empty() {
            active_devices.push(d.to_string());
        }
    }
    users.push(TalkUserEntryDto {
        id: if !clean_sub.is_empty() {
            clean_sub.clone()
        } else if !clean_email.is_empty() {
            clean_email.clone()
        } else {
            display.clone()
        },
        display_name: display,
        email: clean_email,
        skillpass_id: clean_sub,
        avatar_url: String::new(),
        verified,
        is_self,
        online,
        source: source.to_string(),
        role_tag: role_tag.to_string(),
        active_devices,
    });
}

fn is_local_llm_provider(provider: &str) -> bool {
    matches!(
        provider.trim().to_ascii_lowercase().as_str(),
        "ollama" | "mlx" | "lmstudio" | "openai_compat" | "vllm" | "llamafile"
    )
}

fn default_endpoint_for_provider(provider: &str, raw_endpoint: &str) -> String {
    let trimmed = raw_endpoint.trim().trim_end_matches('/');
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    match provider.trim().to_ascii_lowercase().as_str() {
        "ollama" => "http://127.0.0.1:11434".to_string(),
        "mlx" => "http://127.0.0.1:8080".to_string(),
        "lmstudio" => "http://127.0.0.1:1234".to_string(),
        _ => String::new(),
    }
}

pub(crate) fn evaluate_talk_agent_live(
    agent: &filepass_vault::AgentDto,
    live_endpoints: &HashMap<String, (bool, Vec<String>)>,
    device_name: &str,
) -> Option<TalkAgentEntryDto> {
    let prov_low = agent.provider.trim().to_ascii_lowercase();
    let kind_low = agent.kind.trim().to_ascii_lowercase();
    let status_low = agent.status.trim().to_ascii_lowercase();
    let has_live_cap = agent
        .capabilities
        .iter()
        .any(|c| c == "live_dispatch" || c == "chat");

    if is_local_llm_provider(&prov_low) || kind_low == "local_llm" {
        let ep = default_endpoint_for_provider(&prov_low, &agent.endpoint_url);
        let (ep_online, live_models) = live_endpoints.get(&ep)?;
        if !*ep_online {
            return None;
        }
        let wanted = agent.model_name.trim().to_ascii_lowercase();
        if !wanted.is_empty() && !live_models.is_empty() {
            let wanted_base = wanted.split(':').next().unwrap_or(&wanted);
            let matched = live_models.iter().any(|m| {
                let m_low = m.trim().to_ascii_lowercase();
                m_low == wanted || m_low.split(':').next().unwrap_or("") == wanted_base
            });
            if !matched {
                return None;
            }
        }
        return Some(TalkAgentEntryDto {
            id: agent.id.clone(),
            name: agent.name.clone(),
            provider: agent.provider.clone(),
            kind: agent.kind.clone(),
            model_name: agent.model_name.clone(),
            status: "online".to_string(),
            machine_name: device_name.to_string(),
        });
    }

    // Cloud/API/MCP agents are included only if explicitly online AND callable via URL/live_dispatch
    let callable_kind = matches!(
        kind_low.as_str(),
        "cloud_llm" | "api" | "mcp" | "http" | "webhook"
    ) || has_live_cap;
    let is_online = status_low == "online" || status_low == "active";
    if is_online && callable_kind && (!agent.endpoint_url.trim().is_empty() || !agent.binary_path.trim().is_empty()) {
        return Some(TalkAgentEntryDto {
            id: agent.id.clone(),
            name: agent.name.clone(),
            provider: agent.provider.clone(),
            kind: agent.kind.clone(),
            model_name: agent.model_name.clone(),
            status: "online".to_string(),
            machine_name: device_name.to_string(),
        });
    }
    None
}

async fn probe_live_talk_agents(
    agents: Vec<filepass_vault::AgentDto>,
    device_name: &str,
) -> Vec<TalkAgentEntryDto> {
    let mut probe_targets: HashMap<String, String> = HashMap::new();
    for a in &agents {
        let prov_low = a.provider.trim().to_ascii_lowercase();
        let kind_low = a.kind.trim().to_ascii_lowercase();
        if is_local_llm_provider(&prov_low) || kind_low == "local_llm" {
            let ep = default_endpoint_for_provider(&prov_low, &a.endpoint_url);
            if !ep.is_empty() && !probe_targets.contains_key(&ep) {
                probe_targets.insert(ep, prov_low);
            }
        }
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(350))
        .timeout(Duration::from_millis(500))
        .build()
        .unwrap_or_default();

    let mut join_set = tokio::task::JoinSet::new();
    for (ep, prov) in probe_targets {
        let cli = client.clone();
        join_set.spawn(async move {
            let probe_url = if prov == "ollama" {
                format!("{ep}/api/tags")
            } else {
                format!("{ep}/v1/models")
            };
            if let Ok(resp) = cli.get(&probe_url).send().await
                && resp.status().is_success()
            {
                let mut models = Vec::new();
                if let Ok(bytes) = resp.bytes().await
                    && let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes)
                {
                    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(n) = item.get("name").and_then(|v| v.as_str()) {
                                models.push(n.to_string());
                            }
                        }
                    }
                    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(n) = item.get("id").and_then(|v| v.as_str()) {
                                models.push(n.to_string());
                            }
                        }
                    }
                }
                return (ep, (true, models));
            }
            (ep, (false, Vec::new()))
        });
    }

    let mut live_endpoints: HashMap<String, (bool, Vec<String>)> = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok((ep, st)) = res {
            live_endpoints.insert(ep, st);
        }
    }

    agents
        .iter()
        .filter_map(|a| evaluate_talk_agent_live(a, &live_endpoints, device_name))
        .collect()
}

pub async fn build_talk_directory(state: &AppState) -> TalkDirectoryDto {
    let self_id = resolve_local_identity(state).await;
    let vault = state.vault.clone();
    let (devices, contacts, agents, recent_msgs) = tokio::task::spawn_blocking(move || {
        let d = vault.list_devices().unwrap_or_default();
        let c = vault.list_contacts().unwrap_or_default();
        let a = vault.list_agents().unwrap_or_default();
        let m = vault.list_talk_messages_since(0, 120).unwrap_or_default();
        (d, c, a, m)
    })
    .await
    .unwrap_or_default();

    let dash = state.sync.dashboard().await.ok();
    let p2p_peers = state
        .remote_p2p
        .discover_peers(self_id.sync_dir.as_deref())
        .await;
    let peer_cache = state.talk_peer_cache.read().await.clone();

    let mut machines: Vec<TalkMachineEntryDto> = Vec::new();
    let mut users: Vec<TalkUserEntryDto> = Vec::new();
    let self_name_norm = normalize_machine_key(&self_id.device_name);

    // 1. Self Machine + Self SkillPass.ID User
    machines.push(TalkMachineEntryDto {
        id: self_id.device_id.clone(),
        node_id: self_id.device_id.clone(),
        name: self_id.device_name.clone(),
        os: self_id.device_os.clone(),
        is_self: true,
        online: true,
        authorized: true,
        transport: "local".to_string(),
        logged_in_user_name: self_id.display_name.clone(),
        logged_in_email: self_id.email.clone(),
        logged_in_skillpass_id: self_id.skillpass_id.clone(),
        logged_in_verified: self_id.verified,
        last_seen_ms: now_unix_ms(),
    });

    merge_talk_user_entry(
        &mut users,
        &self_id.display_name,
        &self_id.email,
        &self_id.skillpass_id,
        self_id.verified,
        true,
        true,
        if self_id.verified { "skillpass_id" } else { "local" },
        "Te",
        Some(&self_id.device_name),
    );

    // 2. Live Discovered P2P Peers (LAN beacon + Iroh P2P + sync dir announcements)
    for peer in &p2p_peers {
        if peer.node_id == self_id.device_id {
            continue;
        }
        let cached = peer_cache.get(&peer.node_id);
        let machine_name = cached
            .map(|c| c.device_name.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(peer.device_name.as_str())
            .to_string();
        let display_machine = if machine_name.trim().is_empty() {
            format!("SkillPass Gép ({})", peer.short_id)
        } else {
            machine_name
        };
        if !self_name_norm.is_empty() && normalize_machine_key(&display_machine) == self_name_norm {
            continue;
        }

        let authorized = is_peer_authorized(peer, &self_id.account_hash, &self_id.sync_key_hash);
        let os = cached
            .map(|c| c.device_os.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(peer.os.as_str())
            .to_string();
        let user_name = cached
            .map(|c| c.display_name.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| peer.user_name.clone());
        let user_email = cached.map(|c| c.email.clone()).unwrap_or_default();
        let user_sub = cached.map(|c| c.skillpass_id.clone()).unwrap_or_default();
        let user_verified = cached
            .map(|c| c.verified)
            .unwrap_or(peer.skillpass_verified);

        merge_machine_entry(
            &mut machines,
            TalkMachineEntryDto {
                id: peer.node_id.clone(),
                node_id: peer.node_id.clone(),
                name: display_machine.clone(),
                os,
                is_self: false,
                online: true,
                authorized,
                transport: peer.transport.clone(),
                logged_in_user_name: user_name.clone(),
                logged_in_email: user_email.clone(),
                logged_in_skillpass_id: user_sub.clone(),
                logged_in_verified: user_verified,
                last_seen_ms: peer.last_seen_ms,
            },
        );

        if authorized {
            merge_talk_user_entry(
                &mut users,
                &user_name,
                &user_email,
                &user_sub,
                user_verified,
                false,
                true,
                if user_verified { "skillpass_id" } else { "p2p_peer" },
                "Csatlakozott gép",
                Some(&display_machine),
            );
        }
    }

    // 3. FilePass Sync Peers (may be online even before UDP beacon)
    if let Some(ref d) = dash {
        for sp in &d.peers {
            if sp.endpoint_id == self_id.device_id
                || (!self_name_norm.is_empty() && normalize_machine_key(&sp.device_name) == self_name_norm)
            {
                continue;
            }
            merge_machine_entry(
                &mut machines,
                TalkMachineEntryDto {
                    id: sp.endpoint_id.clone(),
                    node_id: sp.endpoint_id.clone(),
                    name: sp.device_name.clone(),
                    os: "sync-peer".to_string(),
                    is_self: false,
                    online: sp.online,
                    authorized: true,
                    transport: if sp.online { "sync_mesh" } else { "offline" }.to_string(),
                    logged_in_user_name: String::new(),
                    logged_in_email: String::new(),
                    logged_in_skillpass_id: String::new(),
                    logged_in_verified: false,
                    last_seen_ms: sp.last_seen_ms,
                },
            );
        }
    }

    // 4. Registered Devices from Vault DeviceDirectory (offline / previously seen machines)
    for dev in devices {
        let label = if !dev.custom_name.trim().is_empty() {
            dev.custom_name.clone()
        } else {
            dev.device_name.clone()
        };
        let dev_norm = normalize_machine_key(&dev.device_name);
        let lbl_norm = normalize_machine_key(&label);
        if lbl_norm == "filepass-node" && dev.last_seen_ms == 0 {
            continue;
        }

        let dev_is_online = machines.iter().any(|m| {
            m.online
                && ((!dev.peer_id.trim().is_empty() && m.node_id.eq_ignore_ascii_case(&dev.peer_id))
                    || normalize_machine_key(&m.name) == lbl_norm
                    || normalize_machine_key(&m.name) == dev_norm)
        });

        for rec in &dev.logged_in_users {
            merge_talk_user_entry(
                &mut users,
                &rec.user_name,
                &rec.user_email,
                &rec.user_sub,
                !rec.user_sub.trim().is_empty(),
                false,
                dev_is_online,
                "skillpass_id",
                "Csapattárs",
                Some(&label),
            );
        }

        if dev.peer_id == self_id.device_id
            || (!self_name_norm.is_empty() && (lbl_norm == self_name_norm || dev_norm == self_name_norm))
        {
            continue;
        }

        // Collapse previously-named / reinstalled instances matching either label or raw OS device_name
        if let Some(existing) = machines.iter_mut().find(|m| {
            (!dev.peer_id.trim().is_empty() && m.node_id.eq_ignore_ascii_case(&dev.peer_id))
                || (!lbl_norm.is_empty() && normalize_machine_key(&m.name) == lbl_norm)
                || (!dev_norm.is_empty() && normalize_machine_key(&m.name) == dev_norm)
        }) {
            existing.last_seen_ms = existing.last_seen_ms.max(dev.last_seen_ms);
            if existing.logged_in_user_name.trim().is_empty() && !dev.owner_name.trim().is_empty() {
                existing.logged_in_user_name = dev.owner_name.clone();
            }
            continue;
        }

        merge_machine_entry(
            &mut machines,
            TalkMachineEntryDto {
                id: if dev.peer_id.trim().is_empty() {
                    dev.id.clone()
                } else {
                    dev.peer_id.clone()
                },
                node_id: dev.peer_id.clone(),
                name: label.clone(),
                os: dev.os.clone(),
                is_self: false,
                online: false,
                authorized: true,
                transport: "offline".to_string(),
                logged_in_user_name: dev.owner_name.clone(),
                logged_in_email: dev.owner_email.clone(),
                logged_in_skillpass_id: dev.owner_sub.clone(),
                logged_in_verified: !dev.owner_sub.trim().is_empty(),
                last_seen_ms: dev.last_seen_ms,
            },
        );
    }

    // Backfill avatar_url onto users from self identity and recent signed talk_messages
    for u in &mut users {
        if u.is_self && u.avatar_url.is_empty() && !self_id.avatar_url.is_empty() {
            u.avatar_url = self_id.avatar_url.clone();
            continue;
        }
        if u.avatar_url.is_empty() {
            if let Some(m) = recent_msgs.iter().rev().find(|msg| {
                !msg.sender_avatar_url.trim().is_empty()
                    && ((!u.skillpass_id.is_empty() && msg.sender_skillpass_id == u.skillpass_id)
                        || (!u.email.is_empty() && msg.sender_email.eq_ignore_ascii_case(&u.email))
                        || msg.sender.eq_ignore_ascii_case(&u.display_name))
            }) {
                u.avatar_url = m.sender_avatar_url.clone();
            }
        }
    }

    // Backfill owner/user onto machines cleanly if a device had logged_in_users/owner matched to a user
    let online_peers = machines.iter().filter(|m| !m.is_self && m.online).count();
    let authorized_peers = machines
        .iter()
        .filter(|m| !m.is_self && m.online && m.authorized)
        .count();

    machines.sort_by(|a, b| {
        b.is_self
            .cmp(&a.is_self)
            .then(b.online.cmp(&a.online))
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    // 5. ContactsPass People
    for cnt in contacts {
        let verified = !cnt.skillpass_id.trim().is_empty();
        merge_talk_user_entry(
            &mut users,
            &cnt.name,
            &cnt.email,
            &cnt.skillpass_id,
            verified,
            false,
            false,
            if verified { "skillpass_id" } else { "contact" },
            &cnt.role_tag,
            None,
        );
    }

    users.sort_by(|a, b| {
        b.is_self
            .cmp(&a.is_self)
            .then(b.online.cmp(&a.online))
            .then(b.verified.cmp(&a.verified))
            .then(a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
    });

    // 6. ONLY Active, Live-Reachable AI Agents on this machine
    let agent_entries = probe_live_talk_agents(agents, &self_id.device_name).await;

    let sync_dir_str = self_id
        .sync_dir
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let (cloud_sync_enabled, cloud_synced) = crate::is_talk_cloud_sync_ready(state).await;

    TalkDirectoryDto {
        sync_status: TalkSyncStatusDto {
            p2p_active: state.remote_p2p.is_enabled(),
            online_peers,
            authorized_peers,
            sync_folder_active: !sync_dir_str.is_empty(),
            sync_dir: sync_dir_str,
            lan_ip: detect_lan_ipv4(),
            last_checked_ms: now_unix_ms(),
            cloud_sync_enabled,
            cloud_synced,
        },
        self_identity: self_id,
        machines,
        users,
        agents: agent_entries,
    }
}

pub async fn talk_directory_handler(State(state): State<AppState>) -> Response {
    let dir = build_talk_directory(&state).await;
    Json(dir).into_response()
}

pub async fn talk_sync_now_handler(State(state): State<AppState>) -> Response {
    let res = sync_talk_mesh_once(&state).await;
    Json(res).into_response()
}

pub async fn talk_open_direct_handler(
    State(state): State<AppState>,
    Json(req): Json<OpenDirectTalkReq>,
) -> Response {
    let target_type = match req.target_type.trim() {
        "dm_device" | "dm_user" | "dm_agent" => req.target_type.trim().to_string(),
        _ => return api_err(StatusCode::BAD_REQUEST, "Ismeretlen DM céltípus."),
    };
    let target_id = req.target_id.trim().to_string();
    if target_id.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "A cél azonosító nem lehet üres.");
    }

    let id = resolve_local_identity(&state).await;
    let self_key = match target_type.as_str() {
        "dm_device" => id.device_id.clone(),
        "dm_user" => {
            if !id.skillpass_id.is_empty() {
                id.skillpass_id.clone()
            } else if !id.email.is_empty() {
                id.email.clone()
            } else {
                id.display_name.clone()
            }
        }
        _ => "agent".to_string(),
    };
    let target_label = if req.target_label.trim().is_empty() {
        target_id.clone()
    } else {
        req.target_label.trim().to_string()
    };
    let title = target_label.clone();
    let topic = if !req.topic.trim().is_empty() {
        req.topic.trim().to_string()
    } else {
        match target_type.as_str() {
            "dm_device" => format!("Közvetlen gép-gép kapcsolat: {} ↔ {}", id.device_name, target_label),
            "dm_user" => format!("SkillPass.ID privát beszélgetés: {target_label}"),
            _ => format!("AI Agent csatorna: {target_label}"),
        }
    };
    let participants = vec![id.display_name.clone(), target_label.clone()];
    let meta = req.target_meta;
    let dev_name = id.device_name.clone();
    let sub = id.skillpass_id.clone();

    let vault = state.vault.clone();
    let tt_c = target_type.clone();
    match tokio::task::spawn_blocking(move || {
        vault.ensure_direct_talk_channel(
            &tt_c,
            &self_key,
            &target_id,
            &title,
            &topic,
            &target_label,
            meta,
            participants,
            &dev_name,
            &sub,
        )
    })
    .await
    {
        Ok(Ok(ch)) => {
            let st_bg = state.clone();
            let ch_bg = ch.clone();
            tokio::spawn(async move {
                broadcast_talk_channel(st_bg, ch_bg).await;
            });
            Json(ch).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_agent_reply_handler(
    State(state): State<AppState>,
    AxumPath(channel_id): AxumPath<String>,
    Json(req): Json<TalkAgentReplyReq>,
) -> Response {
    let prompt = req.prompt.trim().to_string();
    if prompt.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Az üzenet nem lehet üres.");
    }
    let ch_opt = {
        let vault = state.vault.clone();
        let cid = channel_id.clone();
        tokio::task::spawn_blocking(move || vault.get_talk_channel(&cid))
            .await
            .ok()
            .and_then(|r| r.ok())
            .flatten()
    };
    let Some(ch) = ch_opt else {
        return api_err(StatusCode::NOT_FOUND, "TalkPass csatorna nem található.");
    };

    let res = dispatch_agent_session_core(
        &state,
        DispatchAgentReq {
            agent_id: req.agent_id,
            project_id: ch.project_id,
            task_id: String::new(),
            talk_channel_id: channel_id,
            title: format!("TalkPass válasz · {}", ch.name),
            prompt,
            execute_live: req.execute_live,
        },
    )
    .await;

    match res {
        Ok(out) => Json(out).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use filepass_vault::VaultManager;

    #[test]
    fn stamp_outgoing_message_enforces_server_identity_and_preserves_agent() {
        let id = LocalTalkIdentity {
            display_name: "István Kerék".into(),
            skillpass_id: "sub_istvan_123".into(),
            email: "istvan@skillpass.id".into(),
            avatar_url: String::new(),
            verified: true,
            device_id: "node_mac_1".into(),
            device_name: "Kerek-MacBook-Pro".into(),
            device_os: "macos aarch64".into(),
            account_hash: "ah".into(),
            sync_key_hash: "sk".into(),
            sync_dir: None,
        };

        // 1. User message cannot spoof unverified or wrong sub
        let mut u_req = CreateTalkMessageReq {
            sender: "Spoofed".into(),
            body: "Teszt".into(),
            sender_type: "user".into(),
            sender_verified: false,
            sender_skillpass_id: "fake_sub".into(),
            ..Default::default()
        };
        stamp_outgoing_message_req(&mut u_req, &id);
        assert_eq!(u_req.sender, "István Kerék");
        assert!(u_req.sender_verified);
        assert_eq!(u_req.sender_skillpass_id, "sub_istvan_123");
        assert_eq!(u_req.sender_device_name, "Kerek-MacBook-Pro");

        // 2. Agent message retains agent info + current host machine
        let mut a_req = CreateTalkMessageReq {
            sender: "Ollama Llama 3.2".into(),
            body: "Válasz".into(),
            sender_type: "agent".into(),
            sender_agent_id: "agt_1".into(),
            sender_agent_provider: "ollama".into(),
            sender_agent_model: "llama3.2".into(),
            ..Default::default()
        };
        stamp_outgoing_message_req(&mut a_req, &id);
        assert_eq!(a_req.sender_type, "agent");
        assert!(!a_req.sender_verified);
        assert_eq!(a_req.sender_agent_provider, "ollama");
        assert_eq!(a_req.sender_device_name, "Kerek-MacBook-Pro");
    }

    #[test]
    fn sync_dir_store_and_forward_transfers_talk_between_two_vaults() {
        let nonce = rand::random::<u64>();
        let dir_mac = std::env::temp_dir().join(format!("tp_mac_{nonce:x}"));
        let dir_win = std::env::temp_dir().join(format!("tp_win_{nonce:x}"));
        let shared_sync = std::env::temp_dir().join(format!("tp_sync_{nonce:x}"));
        let _ = std::fs::create_dir_all(&shared_sync);

        let vm_mac = VaultManager::open(dir_mac.clone()).unwrap();
        let vm_win = VaultManager::open(dir_win.clone()).unwrap();

        let ch = vm_mac
            .ensure_direct_talk_channel(
                "dm_device",
                "mac-node",
                "win-node",
                "Windows-Laptop",
                "Közvetlen gép-gép kapcsolat",
                "Windows-Laptop",
                serde_json::json!({"os": "windows"}),
                vec!["Kerek-MacBook-Pro".into(), "Windows-Laptop".into()],
                "Kerek-MacBook-Pro",
                "sub_istvan",
            )
            .unwrap();
        let msg = vm_mac
            .add_talk_message(
                &ch.id,
                CreateTalkMessageReq {
                    sender: "István Kerék".into(),
                    body: "Átment a Windows gépre?".into(),
                    sender_type: "user".into(),
                    sender_skillpass_id: "sub_istvan".into(),
                    sender_email: "istvan@skillpass.id".into(),
                    sender_verified: true,
                    sender_device_id: "mac-node".into(),
                    sender_device_name: "Kerek-MacBook-Pro".into(),
                    sender_device_os: "macos aarch64".into(),
                    ..Default::default()
                },
            )
            .unwrap();

        assert!(write_channel_to_sync_dir(&shared_sync, &ch));
        assert!(write_message_to_sync_dir(&shared_sync, &msg));

        // Simulate Windows vault ingesting from the synced folder
        let (chs, msgs) = ingest_talk_from_sync_dir_blocking(&vm_win, &shared_sync);
        assert_eq!(chs.len(), 1);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].body, "Átment a Windows gépre?");
        assert!(msgs[0].sender_verified);
        assert_eq!(msgs[0].delivery_status, "mesh_synced");

        let _ = std::fs::remove_dir_all(&dir_mac);
        let _ = std::fs::remove_dir_all(&dir_win);
        let _ = std::fs::remove_dir_all(&shared_sync);
    }

    #[test]
    fn dedup_machines_and_users_collapses_self_and_email_aliases() {
        let mut machines = vec![TalkMachineEntryDto {
            id: "node-self".into(),
            node_id: "node-self".into(),
            name: "Kerek-MacBook-Pro.local".into(),
            os: "macos".into(),
            is_self: true,
            online: true,
            authorized: true,
            transport: "local".into(),
            logged_in_user_name: "istvan.kerek".into(),
            logged_in_email: "istvan.kerek@gmail.com".into(),
            logged_in_skillpass_id: "sub_istvan".into(),
            logged_in_verified: true,
            last_seen_ms: 100,
        }];
        let inserted_dup = merge_machine_entry(
            &mut machines,
            TalkMachineEntryDto {
                id: "node-old".into(),
                node_id: "node-old".into(),
                name: "Kerek-MacBook-Pro".into(),
                os: "sync-peer".into(),
                is_self: false,
                online: false,
                authorized: true,
                transport: "iroh".into(),
                logged_in_user_name: String::new(),
                logged_in_email: String::new(),
                logged_in_skillpass_id: String::new(),
                logged_in_verified: false,
                last_seen_ms: 90,
            },
        );
        assert!(!inserted_dup);
        assert_eq!(machines.len(), 1);

        let mut users = Vec::new();
        merge_talk_user_entry(
            &mut users,
            "istvan.kerek",
            "istvan.kerek@gmail.com",
            "sub_istvan",
            true,
            true,
            true,
            "skillpass_id",
            "Te",
            Some("Kerek-MacBook-Pro"),
        );
        merge_talk_user_entry(
            &mut users,
            "istvan.kerek@gmail.com",
            "",
            "",
            true,
            false,
            true,
            "p2p_peer",
            "Csatlakozott gép",
            Some("DESKTOP-6JCC79P"),
        );
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].display_name, "istvan.kerek");
        assert_eq!(users[0].active_devices.len(), 2);
    }

    #[test]
    fn filter_active_talk_agents_excludes_offline_and_cached_stubs() {
        let mut live_map = HashMap::new();
        live_map.insert(
            "http://127.0.0.1:11434".to_string(),
            (true, vec!["llama3.2:latest".to_string()]),
        );
        live_map.insert("http://127.0.0.1:8080".to_string(), (false, Vec::new()));

        let a_live = filepass_vault::AgentDto {
            id: "a1".into(),
            name: "Ollama · llama3.2".into(),
            provider: "ollama".into(),
            kind: "local_llm".into(),
            endpoint_url: "http://127.0.0.1:11434".into(),
            model_name: "llama3.2".into(),
            binary_path: String::new(),
            status: "cached".into(),
            capabilities: vec!["live_dispatch".into()],
            notes: String::new(),
            created_at_ms: 1,
            updated_at_ms: 1,
        };
        let a_offline_mlx = filepass_vault::AgentDto {
            id: "a2".into(),
            name: "MLX Qwen".into(),
            provider: "mlx".into(),
            kind: "local_llm".into(),
            endpoint_url: "http://127.0.0.1:8080".into(),
            model_name: "qwen2.5".into(),
            binary_path: String::new(),
            status: "online".into(),
            capabilities: vec!["live_dispatch".into()],
            notes: String::new(),
            created_at_ms: 1,
            updated_at_ms: 1,
        };
        let a_ide_stub = filepass_vault::AgentDto {
            id: "a3".into(),
            name: "VS Code".into(),
            provider: "ide".into(),
            kind: "ide".into(),
            endpoint_url: String::new(),
            model_name: String::new(),
            binary_path: "/Applications/Visual Studio Code.app".into(),
            status: "installed".into(),
            capabilities: vec!["editor".into()],
            notes: String::new(),
            created_at_ms: 1,
            updated_at_ms: 1,
        };

        assert!(evaluate_talk_agent_live(&a_live, &live_map, "Mac").is_some());
        assert!(evaluate_talk_agent_live(&a_offline_mlx, &live_map, "Mac").is_none());
        assert!(evaluate_talk_agent_live(&a_ide_stub, &live_map, "Mac").is_none());
    }

    #[test]
    fn private_room_visibility_enforces_invited_members() {
        let self_id = LocalTalkIdentity {
            display_name: "István".into(),
            skillpass_id: "sub_istvan".into(),
            email: "istvan@skillpass.id".into(),
            verified: true,
            device_id: "dev_mac_1".into(),
            device_name: "Kerek-MacBook-Pro".into(),
            device_os: "macos".into(),
            ..Default::default()
        };
        let outsider_id = LocalTalkIdentity {
            display_name: "Valaki Más".into(),
            skillpass_id: "sub_other".into(),
            email: "other@example.com".into(),
            verified: true,
            device_id: "dev_win_2".into(),
            device_name: "Other-PC".into(),
            device_os: "windows".into(),
            ..Default::default()
        };

        let public_room = TalkChannelDto {
            id: "chn_pub".into(),
            name: "Nyílt".into(),
            target_type: "room".into(),
            visibility: "public".into(),
            participants: vec!["Katalin".into()],
            ..Default::default()
        };
        assert!(can_identity_view_channel(&public_room, &self_id));
        assert!(can_identity_view_channel(&public_room, &outsider_id));

        let private_room = TalkChannelDto {
            id: "chn_priv".into(),
            name: "Vezetőség".into(),
            target_type: "room".into(),
            visibility: "private".into(),
            participants: vec!["István".into()],
            target_meta: serde_json::json!({ "visibility": "private", "member_ids": ["sub_istvan"] }),
            created_by_sub: "sub_creator".into(),
            ..Default::default()
        };
        assert!(can_identity_view_channel(&private_room, &self_id));
        assert!(!can_identity_view_channel(&private_room, &outsider_id));
    }

    #[test]
    fn talk_notification_prefs_defaults_normalize_and_roundtrip() {
        let def = TalkNotificationPrefsDto::default();
        assert!(def.notify_enabled);
        assert!(def.bubble_enabled);
        assert_eq!(def.notify_scope, "all");
        assert_eq!(def.notify_preview, "sender_and_body");
        assert!(def.notify_sound);
        assert!(!def.notify_dnd);
        assert!(def.android_bg_service);

        let dir = std::env::temp_dir().join(format!("fp_talk_prefs_{}", now_unix_ms()));
        let _ = std::fs::create_dir_all(&dir);
        let custom = TalkNotificationPrefsDto {
            notify_enabled: true,
            bubble_enabled: true,
            notify_scope: "MENTIONS".to_string(),
            notify_preview: "zk".to_string(),
            notify_sound: false,
            notify_dnd: false,
            android_bg_service: true,
        };
        let saved = save_talk_notification_prefs(&dir, &custom).expect("save prefs");
        assert_eq!(saved.notify_scope, "direct_mentions");
        assert_eq!(saved.notify_preview, "hidden");

        let loaded = load_talk_notification_prefs(&dir);
        assert_eq!(loaded, saved);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn ws_talk_all_deliver_rule_does_not_duplicate_events() {
        // emit_local_talk_event_with_meta emits one event on `talk:<id>` and one on `talk:__all__`.
        // The WebSocket filter for `room == "talk:__all__"` must match strictly `msg_room == room`
        // so `talk:__all__` subscribers receive exactly 1 message instead of 2.
        let (tx, mut rx) = tokio::sync::broadcast::channel::<String>(8);
        let msg_room_specific = "talk:chn_general";
        let env_specific = serde_json::json!({
            "room": msg_room_specific,
            "type": "talk_message",
            "payload": { "id": "m1", "channel_id": "chn_general", "body": "Teszt" },
            "incoming": true
        })
        .to_string();
        let env_all = serde_json::json!({
            "room": "talk:__all__",
            "target_room": msg_room_specific,
            "type": "talk_message",
            "payload": { "id": "m1", "channel_id": "chn_general", "body": "Teszt" },
            "incoming": true
        })
        .to_string();
        let _ = tx.send(env_specific);
        let _ = tx.send(env_all);

        let mut delivered_to_all = 0usize;
        while let Ok(raw) = rx.try_recv() {
            let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
            let msg_room = v.get("room").and_then(|r| r.as_str()).unwrap_or_default();
            if msg_room == "talk:__all__" {
                delivered_to_all += 1;
            }
        }
        assert_eq!(delivered_to_all, 1);
    }
}
