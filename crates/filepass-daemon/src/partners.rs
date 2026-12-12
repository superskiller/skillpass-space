//! Zero-Trust External Partner Tunnels (`filepass-daemon::partners`).
//!
//! Creates, revokes, deletes, and joins scoped `sp-partner://` invites for
//! external accountants, vendors, and subcontractors without ever sharing the
//! organization's internal `sync_key`.

use std::net::SocketAddr;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use filepass_vault::{CreateTalkChannelReq, CreateTalkMessageReq};

use crate::{AppState, api_err, local_machine_label, now_unix_ms, updater_base_dir};

pub async fn partners_list_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base_dir = updater_base_dir(&state);
    let st = filepass_sync::load_partner_state(&base_dir);
    let local_node_id = state.remote_p2p.node_id().to_string();
    Json(serde_json::json!({
        "local_node_id": local_node_id,
        "grants": st.grants,
        "incoming": st.incoming,
    }))
}

#[derive(Deserialize)]
pub struct CreatePartnerGrantReq {
    pub partner_name: String,
    #[serde(default)]
    pub partner_org: String,
    #[serde(default)]
    pub partner_email: String,
    #[serde(default)]
    pub partner_node_id: Option<String>,
    #[serde(default)]
    pub shared_folder: String,
    #[serde(default = "default_ro")]
    pub access_mode: String,
    #[serde(default = "default_ttl_days")]
    pub ttl_days: u64,
}

fn default_ro() -> String {
    "read_only".to_string()
}

fn default_ttl_days() -> u64 {
    30
}

pub async fn partners_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreatePartnerGrantReq>,
) -> Response {
    let mode = match filepass_sync::PartnerAccessMode::parse(&req.access_mode) {
        Ok(m) => m,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };

    // Create a dedicated TalkPass channel scoped for this external partner
    let vault = state.vault.clone();
    let pname = req.partner_name.trim().to_string();
    let pfolder = req.shared_folder.trim().to_string();
    let mode_str = mode.as_str().to_string();
    let pq_key_id = vault
        .device_hybrid_pq_public_key()
        .ok()
        .map(|k| k.key_id);
    let talk_channel_id = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        let ch = vault.create_talk_channel(CreateTalkChannelReq {
            name: format!("Partner · {pname}"),
            kind: "partner".to_string(),
            topic: format!("Zero-Trust mappa: {pfolder} ({mode_str})"),
            linked_folder_uri: pfolder,
            ..Default::default()
        })?;
        let _ = vault.add_talk_message(
            &ch.id,
            CreateTalkMessageReq {
                sender: "SkillPass Guard".to_string(),
                kind: "system".to_string(),
                body: format!(
                    "Titkosított külső partner csatorna létrehozva ({pname} · {}). Belső céges kulcs nem került megosztásra.",
                    mode_str
                ),
                sender_type: "system".to_string(),
                ..Default::default()
            },
        );
        Ok(ch.id)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_default();

    let (grant, raw_token) = match filepass_sync::create_partner_grant(
        &req.partner_name,
        &req.partner_org,
        &req.partner_email,
        req.partner_node_id,
        pq_key_id,
        &req.shared_folder,
        mode,
        req.ttl_days,
        talk_channel_id,
    ) {
        Ok(pair) => pair,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };

    let base_dir = updater_base_dir(&state);
    let mut st = filepass_sync::load_partner_state(&base_dir);
    st.grants.insert(0, grant.clone());
    if let Err(e) = filepass_sync::save_partner_state(&base_dir, &st) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }

    let addrs: Vec<SocketAddr> = state
        .remote_p2p
        .endpoint_addr()
        .map(|a| a.ip_addrs().copied().collect())
        .unwrap_or_default();
    let invite_uri = filepass_sync::format_sp_partner_uri(
        state.remote_p2p.node_id(),
        &addrs,
        &grant,
        &raw_token,
        &local_machine_label(),
    );

    crate::record_audit_event(
        &state,
        "partner_grant_created",
        &grant.id,
        serde_json::json!({
            "partner_name": grant.partner_name,
            "partner_org": grant.partner_org,
            "shared_folder": grant.shared_folder,
            "access_mode": grant.access_mode.as_str(),
            "expires_at_ms": grant.expires_at_ms,
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "grant": grant,
        "invite_uri": invite_uri,
        "grants": st.grants,
    }))
    .into_response()
}

pub async fn partners_revoke_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let mut st = filepass_sync::load_partner_state(&base_dir);
    let Some(found) = st.grants.iter_mut().find(|g| g.id == id) else {
        return api_err(StatusCode::NOT_FOUND, format!("Partner grant not found: {id}"));
    };
    found.revoked = true;
    let partner_name = found.partner_name.clone();
    if let Err(e) = filepass_sync::save_partner_state(&base_dir, &st) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "partner_grant_revoked",
        &id,
        serde_json::json!({ "partner_name": partner_name }),
    )
    .await;
    Json(serde_json::json!({ "ok": true, "grants": st.grants })).into_response()
}

pub async fn partners_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let mut st = filepass_sync::load_partner_state(&base_dir);
    let before = st.grants.len() + st.incoming.len();
    st.grants.retain(|g| g.id != id);
    st.incoming.retain(|t| t.id != id && t.grant_id != id);
    let removed = (st.grants.len() + st.incoming.len()) < before;
    if let Err(e) = filepass_sync::save_partner_state(&base_dir, &st) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    if removed {
        crate::record_audit_event(&state, "partner_grant_deleted", &id, serde_json::json!({}))
            .await;
    }
    Json(serde_json::json!({
        "ok": true,
        "removed": removed,
        "grants": st.grants,
        "incoming": st.incoming,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct JoinPartnerUriReq {
    pub uri: String,
}

pub async fn partners_join_handler(
    State(state): State<AppState>,
    Json(req): Json<JoinPartnerUriReq>,
) -> Response {
    let parsed = match filepass_sync::parse_sp_partner_uri(&req.uri) {
        Ok(p) => p,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };

    if !parsed.addrs.is_empty() {
        let peer = filepass_sync::StaticVpnPeer {
            node_id: parsed.host_node_id.clone(),
            addrs: parsed.addrs.clone(),
            label: format!("Partner · {}", parsed.host_label),
            is_hub: false,
            added_at_ms: now_unix_ms(),
        };
        let _ = state.remote_p2p.register_static_vpn_peer(&peer).await;
    }

    let base_dir = updater_base_dir(&state);
    let mut st = filepass_sync::load_partner_state(&base_dir);
    st.incoming.retain(|t| t.grant_id != parsed.grant_id);
    let tunnel = filepass_sync::PartnerIncomingTunnel {
        id: format!("ptun_{}", parsed.grant_id),
        grant_id: parsed.grant_id.clone(),
        host_node_id: parsed.host_node_id.clone(),
        host_label: parsed.host_label.clone(),
        addrs: parsed.addrs.clone(),
        shared_folder: parsed.shared_folder.clone(),
        access_mode: parsed.access_mode,
        token: parsed.token.clone(),
        expires_at_ms: parsed.expires_at_ms,
        joined_at_ms: now_unix_ms(),
    };
    st.incoming.insert(0, tunnel.clone());
    if let Err(e) = filepass_sync::save_partner_state(&base_dir, &st) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }

    crate::record_audit_event(
        &state,
        "partner_tunnel_joined",
        &tunnel.grant_id,
        serde_json::json!({
            "host_label": tunnel.host_label,
            "shared_folder": tunnel.shared_folder,
            "access_mode": tunnel.access_mode.as_str(),
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "tunnel": tunnel,
        "incoming": st.incoming,
    }))
    .into_response()
}
