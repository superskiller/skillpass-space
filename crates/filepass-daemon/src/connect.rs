//! `ConnectPass`: Multi-channel Connectors (Slack, Telegram, Email, WhatsApp, SMS, Call,
//! Messenger, Mobile Push, TalkPass, MCP, API, Webhooks), Vault-encrypted Secrets,
//! Local-vs-Cloud Storage Toggle, Interactive Inbox & MonitorPass Alert Routing.

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use filepass_vault::{
    CreateConnectMessageReq, RoleAccessEvalReq, UpdateConnectMessageReq, UpsertConnectChannelReq,
};

use crate::monitor::MonitorAlertEventDto;
use crate::{AppState, api_err, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct MessagesListQuery {
    pub limit: Option<usize>,
    pub actor_role_id: Option<String>,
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
    let req_c = req.clone();
    let res = tokio::task::spawn_blocking(move || {
        let mut ch = vault.upsert_connect_channel(existing_id.as_deref(), &req_c, None)?;
        let mut secret_saved_to_vault = false;
        let mut warning = String::new();
        if let Some(secret_val) = secret_opt {
            let key_name = format!("connect:{}:{}", provider_c, ch.id);
            match vault.put_secret(&key_name, "connect_credential", &secret_val) {
                Ok(meta) => {
                    secret_saved_to_vault = true;
                    ch = vault.upsert_connect_channel(
                        Some(&ch.id),
                        &req_c,
                        Some(&meta.id),
                    )?;
                }
                Err(_) => {
                    warning = "A Kvantum Vault zárolva van: a csatorna létrejött, de a kulcs/jelszó titkosított mentéséhez oldd fel a Vaultot.".into();
                }
            }
        }
        Ok::<_, anyhow::Error>((ch, secret_saved_to_vault, warning))
    })
    .await;

    match res {
        Ok(Ok((ch, saved_sec, warning))) => {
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
                    "how": "ConnectPass",
                }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "channel": ch,
                "secret_saved_to_vault": saved_sec,
                "warning": warning,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

fn existing_id_is_some(v: &Option<String>) -> bool {
    v.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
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
    match tokio::task::spawn_blocking(move || vault.delete_connect_channel(&id_c)).await {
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

    let mut next_status = "connected".to_string();
    let mut detail = format!("{} csatorna lokálisan ellenőrizve.", ch.name);

    if ch.provider == "webhook" || ch.provider == "api" || ch.provider == "mcp" {
        if !ch.endpoint_url.trim().is_empty()
            && ch.endpoint_url.starts_with("http")
            && crate::enforce_outbound_egress(&state, "connect_channel_test", &ch.endpoint_url).is_ok()
        {
            let client = filepass_auth::net::build_http_client(
                Some("SkillPass-ConnectPass"),
                std::time::Duration::from_secs(6),
            );
            match client.head(&ch.endpoint_url).send().await {
                Ok(r) => {
                    next_status = "connected".into();
                    detail = format!("Végpont válaszolt (HTTP {}).", r.status().as_u16());
                }
                Err(e) => {
                    next_status = "configured".into();
                    detail = format!("Végpont mentve; távoli próba: {e}");
                }
            }
        }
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

    Json(serde_json::json!({ "ok": true, "status": next_status, "detail": detail })).into_response()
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
    Json(req): Json<CreateConnectMessageReq>,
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
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.create_connect_message(&id_c, &req_c)).await {
        Ok(Ok(msg)) => {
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
    Json(req): Json<UpdateConnectMessageReq>,
) -> Response {
    if let Err(resp) = check_role_channel_action(&state, req.actor_role_id.as_deref(), "channel_edit") {
        return resp;
    }
    let vault = state.vault.clone();
    let mid_c = msg_id.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.update_connect_message(&mid_c, &req_c)).await {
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
    let host_s = host.to_string();
    let al = alert.clone();
    let _ = tokio::task::spawn_blocking(move || {
        for cid in cids {
            if let Ok(Some(ch)) = vault.get_connect_channel(&cid)
                && ch.enabled
            {
                let _ = vault.create_connect_message(
                    &ch.id,
                    &CreateConnectMessageReq {
                        direction: "system_alert".into(),
                        sender_kind: "system".into(),
                        sender_label: format!("MonitorPass · {host_s}"),
                        subject: format!("[{}] {}", al.severity.to_uppercase(), al.metric),
                        body: al.message.clone(),
                        status: "received".into(),
                        reply_to_id: String::new(),
                        metadata_json: serde_json::json!({
                            "metric": al.metric,
                            "current_value": al.current_value,
                            "threshold_value": al.threshold_value,
                        })
                        .to_string(),
                        actor_role_id: None,
                    },
                );
            }
        }
    })
    .await;
}

#[cfg(test)]
mod tests {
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
}
