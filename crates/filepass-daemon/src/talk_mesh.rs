use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Path as AxumPath, State};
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

    LocalTalkIdentity {
        display_name,
        skillpass_id,
        email,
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

fn emit_local_talk_event(state: &AppState, room: &str, msg_type: &str, payload: serde_json::Value) {
    let env_room = serde_json::json!({
        "room": room,
        "type": msg_type,
        "payload": &payload,
    })
    .to_string();
    let _ = state.signal_tx.send(env_room);
    if room != "talk:__all__" {
        let env_all = serde_json::json!({
            "room": "talk:__all__",
            "target_room": room,
            "type": msg_type,
            "payload": payload,
        })
        .to_string();
        let _ = state.signal_tx.send(env_all);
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
    p2p.set_talk_handler(std::sync::Arc::new(move |env, _viewer, _allow_ctrl| {
        let st = state.clone();
        Box::pin(async move { handle_incoming_talk_p2p(&st, env).await })
    }))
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
                emit_local_talk_event(
                    state,
                    &room,
                    "talk_message",
                    serde_json::to_value(&msg).unwrap_or_default(),
                );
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
                emit_local_talk_event(
                    state,
                    &room,
                    "talk_message",
                    serde_json::to_value(&m).unwrap_or_default(),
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
                        emit_local_talk_event(
                            state,
                            &format!("talk:{}", m.channel_id),
                            "talk_message",
                            serde_json::to_value(&m).unwrap_or_default(),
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
            emit_local_talk_event(
                state,
                &format!("talk:{}", m.channel_id),
                "talk_message",
                serde_json::to_value(&m).unwrap_or_default(),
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

pub async fn build_talk_directory(state: &AppState) -> TalkDirectoryDto {
    let self_id = resolve_local_identity(state).await;
    let vault = state.vault.clone();
    let (devices, contacts, agents) = tokio::task::spawn_blocking(move || {
        let d = vault.list_devices().unwrap_or_default();
        let c = vault.list_contacts().unwrap_or_default();
        let a = vault.list_agents().unwrap_or_default();
        (d, c, a)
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
    let mut seen_machine_keys: HashSet<String> = HashSet::new();
    let mut users_by_key: HashMap<String, TalkUserEntryDto> = HashMap::new();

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
    seen_machine_keys.insert(self_id.device_id.to_lowercase());
    seen_machine_keys.insert(self_id.device_name.to_lowercase());

    let self_user_key = if !self_id.skillpass_id.is_empty() {
        format!("sub:{}", self_id.skillpass_id.to_lowercase())
    } else if !self_id.email.is_empty() {
        format!("email:{}", self_id.email.to_lowercase())
    } else {
        format!("local:{}", self_id.display_name.to_lowercase())
    };
    users_by_key.insert(
        self_user_key,
        TalkUserEntryDto {
            id: if self_id.skillpass_id.is_empty() {
                self_id.display_name.clone()
            } else {
                self_id.skillpass_id.clone()
            },
            display_name: self_id.display_name.clone(),
            email: self_id.email.clone(),
            skillpass_id: self_id.skillpass_id.clone(),
            verified: self_id.verified,
            is_self: true,
            online: true,
            source: if self_id.verified {
                "skillpass_id".to_string()
            } else {
                "local".to_string()
            },
            role_tag: "Te".to_string(),
            active_devices: vec![self_id.device_name.clone()],
        },
    );

    let record_user_on_device =
        |map: &mut HashMap<String, TalkUserEntryDto>,
         display_name: &str,
         email: &str,
         sub: &str,
         verified: bool,
         online: bool,
         source: &str,
         role_tag: &str,
         device_name: Option<&str>| {
            let clean_name = display_name.trim();
            let clean_email = email.trim();
            let clean_sub = sub.trim();
            if clean_name.is_empty() && clean_email.is_empty() && clean_sub.is_empty() {
                return;
            }
            let key = if !clean_sub.is_empty() {
                format!("sub:{}", clean_sub.to_lowercase())
            } else if !clean_email.is_empty() {
                format!("email:{}", clean_email.to_lowercase())
            } else {
                format!("name:{}", clean_name.to_lowercase())
            };
            let entry = map.entry(key).or_insert_with(|| TalkUserEntryDto {
                id: if !clean_sub.is_empty() {
                    clean_sub.to_string()
                } else if !clean_email.is_empty() {
                    clean_email.to_string()
                } else {
                    clean_name.to_string()
                },
                display_name: if clean_name.is_empty() {
                    clean_email.to_string()
                } else {
                    clean_name.to_string()
                },
                email: clean_email.to_string(),
                skillpass_id: clean_sub.to_string(),
                verified,
                is_self: false,
                online,
                source: source.to_string(),
                role_tag: role_tag.to_string(),
                active_devices: Vec::new(),
            });
            if verified {
                entry.verified = true;
            }
            if online {
                entry.online = true;
            }
            if let Some(dev) = device_name {
                let d = dev.trim().to_string();
                if !d.is_empty() && !entry.active_devices.contains(&d) {
                    entry.active_devices.push(d);
                }
            }
        };

    // 2. Live Discovered P2P Peers (LAN beacon + Iroh P2P + sync dir announcements)
    let mut authorized_peers = 0usize;
    let mut online_peers = 0usize;
    for peer in &p2p_peers {
        if peer.node_id == self_id.device_id {
            continue;
        }
        let authorized = is_peer_authorized(peer, &self_id.account_hash, &self_id.sync_key_hash);
        if authorized {
            authorized_peers += 1;
        }
        online_peers += 1;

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

        seen_machine_keys.insert(peer.node_id.to_lowercase());
        seen_machine_keys.insert(display_machine.to_lowercase());

        machines.push(TalkMachineEntryDto {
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
        });

        if authorized {
            record_user_on_device(
                &mut users_by_key,
                &user_name,
                &user_email,
                &user_sub,
                user_verified,
                true,
                if user_verified {
                    "skillpass_id"
                } else {
                    "p2p_peer"
                },
                "Csatlakozott gép",
                Some(&display_machine),
            );
        }
    }

    // 3. FilePass Sync Peers (may be online even before UDP beacon)
    if let Some(ref d) = dash {
        for sp in &d.peers {
            let name_key = sp.device_name.to_lowercase();
            let id_key = sp.endpoint_id.to_lowercase();
            if seen_machine_keys.contains(&name_key) || seen_machine_keys.contains(&id_key) {
                continue;
            }
            seen_machine_keys.insert(name_key);
            seen_machine_keys.insert(id_key);
            let is_up = sp.online;
            if is_up {
                online_peers += 1;
                authorized_peers += 1;
            }
            machines.push(TalkMachineEntryDto {
                id: sp.endpoint_id.clone(),
                node_id: sp.endpoint_id.clone(),
                name: sp.device_name.clone(),
                os: "sync-peer".to_string(),
                is_self: false,
                online: is_up,
                authorized: true,
                transport: "sync_mesh".to_string(),
                logged_in_user_name: String::new(),
                logged_in_email: String::new(),
                logged_in_skillpass_id: String::new(),
                logged_in_verified: false,
                last_seen_ms: sp.last_seen_ms,
            });
        }
    }

    // 4. Registered Devices from Vault DeviceDirectory (so offline / previously seen machines like Windows laptop remain listed!)
    for dev in devices {
        let label = if !dev.custom_name.trim().is_empty() {
            dev.custom_name.clone()
        } else {
            dev.device_name.clone()
        };
        let key_name = dev.device_name.to_lowercase();
        let key_peer = dev.peer_id.to_lowercase();
        if seen_machine_keys.contains(&key_name)
            || (!key_peer.is_empty() && seen_machine_keys.contains(&key_peer))
        {
            // Enrich user list from recorded logged_in_users
            for rec in &dev.logged_in_users {
                record_user_on_device(
                    &mut users_by_key,
                    &rec.user_name,
                    &rec.user_email,
                    &rec.user_sub,
                    !rec.user_sub.trim().is_empty(),
                    false,
                    "skillpass_id",
                    "Csapattárs",
                    Some(&label),
                );
            }
            continue;
        }
        seen_machine_keys.insert(key_name);
        if !key_peer.is_empty() {
            seen_machine_keys.insert(key_peer);
        }

        machines.push(TalkMachineEntryDto {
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
        });

        for rec in &dev.logged_in_users {
            record_user_on_device(
                &mut users_by_key,
                &rec.user_name,
                &rec.user_email,
                &rec.user_sub,
                !rec.user_sub.trim().is_empty(),
                false,
                "skillpass_id",
                "Csapattárs",
                Some(&label),
            );
        }
    }

    // 5. ContactsPass People
    for cnt in contacts {
        let verified = !cnt.skillpass_id.trim().is_empty();
        record_user_on_device(
            &mut users_by_key,
            &cnt.name,
            &cnt.email,
            &cnt.skillpass_id,
            verified,
            false,
            if verified { "skillpass_id" } else { "contact" },
            &cnt.role_tag,
            None,
        );
    }

    let mut users: Vec<TalkUserEntryDto> = users_by_key.into_values().collect();
    users.sort_by(|a, b| {
        b.is_self
            .cmp(&a.is_self)
            .then(b.online.cmp(&a.online))
            .then(b.verified.cmp(&a.verified))
            .then(a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
    });

    let agent_entries: Vec<TalkAgentEntryDto> = agents
        .into_iter()
        .map(|a| TalkAgentEntryDto {
            id: a.id,
            name: a.name,
            provider: a.provider,
            kind: a.kind,
            model_name: a.model_name,
            status: a.status,
            machine_name: self_id.device_name.clone(),
        })
        .collect();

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
}
