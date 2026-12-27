//! `RolePass`: 4D Role Matrix, Custom Workspace Blueprints, Audit History & LAN Remote Machine Edit.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use filepass_sync::remote::MonitorAdminUpdateReq;
use filepass_vault::{
    DeviceDirectoryDto, RoleAccessEvalReq, UpsertRoleAssignmentReq, UpsertRoleReq,
};

use crate::monitor::{load_monitor_rules, save_monitor_rules};
use crate::{AppState, api_err, local_machine_label, now_unix_ms, record_audit_event, updater_base_dir};

#[derive(Debug, Serialize)]
pub struct RoleHistoryEntryDto {
    pub seq: u64,
    pub ts_ms: u64,
    pub who: String,
    pub what: String,
    pub where_host: String,
    pub how: String,
    pub target: String,
    pub detail_json: String,
}

#[derive(Debug, Deserialize)]
pub struct RoleHistoryQuery {
    pub limit: Option<usize>,
    pub q: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct RemoteMachineUpdatePayload {
    #[serde(default)]
    pub actor_subject_id: String,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub is_lan: bool,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub physical_location: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_company_id: String,
    #[serde(default)]
    pub allowed_contact_ids: Vec<String>,
    #[serde(default)]
    pub notes: String,
}

pub async fn install_monitor_admin_rpc_handler(state: &AppState) {
    let p2p = state.remote_p2p.clone();
    let vault = state.vault.clone();
    let base_dir = updater_base_dir(state);
    let state_outer = state.clone();
    p2p.set_monitor_admin_handler(Arc::new(move |req, viewer, allow_control| {
        let vault = vault.clone();
        let base_dir = base_dir.clone();
        let state_c = state_outer.clone();
        Box::pin(async move {
            if !allow_control {
                anyhow::bail!("A távoli gépkezeléshez irányítási engedély (RolePass full_remote / full_lan_only) szükséges.");
            }
            let host_name = local_machine_label();
            let detail = serde_json::json!({
                "custom_name": req.custom_name,
                "group_name": req.group_name,
                "owner_name": req.owner_name,
                "has_rules": req.rules_json.is_some(),
                "trigger_app_update": req.trigger_app_update.unwrap_or(false),
                "trigger_sync_now": req.trigger_sync_now.unwrap_or(false),
                "target_version": req.target_version,
                "via": "iroh_p2p_lan",
            });
            let trigger_upd = req.trigger_app_update == Some(true);
            let trigger_sync = req.trigger_sync_now == Some(true);
            let vault_c = vault.clone();
            let viewer_c = viewer.clone();
            let host_c = host_name.clone();
            tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                if let Some(rj) = req.rules_json.as_deref()
                    && let Ok(parsed) = serde_json::from_str::<crate::monitor::MonitorAlertRuleConfig>(rj)
                {
                    save_monitor_rules(&base_dir, &parsed)?;
                }
                if req.custom_name.is_some() || req.group_name.is_some() || req.owner_name.is_some() {
                    let existing = vault_c
                        .list_devices()
                        .unwrap_or_default()
                        .into_iter()
                        .find(|d| d.device_name.eq_ignore_ascii_case(&host_c));
                    let mut dto = existing.unwrap_or_else(|| DeviceDirectoryDto {
                        device_name: host_c.clone(),
                        ..Default::default()
                    });
                    if let Some(cn) = req.custom_name {
                        dto.custom_name = cn;
                    }
                    if let Some(gn) = req.group_name {
                        dto.group_name = gn;
                    }
                    if let Some(on) = req.owner_name {
                        dto.owner_name = on;
                    }
                    dto.updated_at_ms = now_unix_ms();
                    let _ = vault_c.upsert_device(&dto);
                }
                let action = if trigger_upd {
                    "remote_app_update_triggered"
                } else if trigger_sync {
                    "remote_sync_triggered"
                } else {
                    "remote_machine_admin_applied"
                };
                let _ = vault_c.append_audit_chain_entry(
                    &format!("{viewer_c}@{host_c}"),
                    action,
                    &host_c,
                    detail,
                );
                Ok(())
            })
            .await??;
            if trigger_upd {
                if crate::is_store_managed_build() {
                    return Err(anyhow::anyhow!(
                        "Áruházi kiadásban a frissítést az alkalmazásbolt kezeli."
                    ));
                }
                crate::trigger_self_app_update_background(&state_c);
                return Ok(serde_json::json!({
                    "ok": true,
                    "host": host_name,
                    "action": "app_update_started",
                    "app_version": crate::CURRENT_VERSION,
                })
                .to_string());
            }
            if trigger_sync {
                crate::schedule_superapp_cloud_sync(&state_c);
                return Ok(serde_json::json!({
                    "ok": true,
                    "host": host_name,
                    "action": "sync_started",
                    "app_version": crate::CURRENT_VERSION,
                })
                .to_string());
            }
            Ok(serde_json::json!({ "ok": true, "host": host_name, "app_version": crate::CURRENT_VERSION }).to_string())
        })
    }))
    .await;
}

pub async fn roles_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_roles()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn roles_create_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertRoleReq>,
) -> Response {
    let vault = state.vault.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_role(None, &req_c)).await {
        Ok(Ok(role)) => {
            record_audit_event(
                &state,
                "role_created",
                &role.id,
                serde_json::json!({ "name": role.name, "subject_type": role.subject_type, "machine_access": role.machine_access_level, "how": "RolePass UI" }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "role": role })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn roles_update_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<UpsertRoleReq>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_role(Some(&id_c), &req_c)).await {
        Ok(Ok(role)) => {
            record_audit_event(
                &state,
                "role_updated",
                &role.id,
                serde_json::json!({ "name": role.name, "machine_access": role.machine_access_level, "how": "RolePass Matrix" }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "role": role })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn roles_delete_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_role(&id_c)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "role_deleted",
                    &id,
                    serde_json::json!({ "how": "RolePass Matrix" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn role_assignments_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_role_assignments()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn role_assignments_create_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertRoleAssignmentReq>,
) -> Response {
    let vault = state.vault.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_role_assignment(&req_c)).await {
        Ok(Ok(asgn)) => {
            record_audit_event(
                &state,
                "role_assigned",
                &asgn.subject_id,
                serde_json::json!({ "role_id": asgn.role_id, "subject": asgn.subject_label, "how": "RolePass Assignment" }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "assignment": asgn })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn role_assignments_delete_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_role_assignment(&id_c)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "role_assignment_revoked",
                    &id,
                    serde_json::json!({ "how": "RolePass Assignment" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn roles_evaluate_handler(
    State(state): State<AppState>,
    Json(req): Json<RoleAccessEvalReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.evaluate_role_access(&req)).await {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn roles_history_handler(
    State(state): State<AppState>,
    Query(q): Query<RoleHistoryQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let q_str = q.q.clone();
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.list_audit_chain_filtered(limit, None, q_str.as_deref())
    })
    .await
    {
        Ok(Ok(entries)) => {
            let formatted: Vec<RoleHistoryEntryDto> = entries
                .into_iter()
                .map(|e| {
                    let v: serde_json::Value =
                        serde_json::from_str(&e.detail_json).unwrap_or(serde_json::Value::Null);
                    let where_host = v
                        .get("machine")
                        .and_then(|s| s.as_str())
                        .or_else(|| v.get("via").and_then(|s| s.as_str()))
                        .unwrap_or("")
                        .to_string();
                    let how = v
                        .get("how")
                        .and_then(|s| s.as_str())
                        .or_else(|| v.get("via").and_then(|s| s.as_str()))
                        .unwrap_or("Daemon API")
                        .to_string();
                    RoleHistoryEntryDto {
                        seq: e.seq.max(0) as u64,
                        ts_ms: e.ts_ms,
                        who: e.actor,
                        what: e.action,
                        where_host,
                        how,
                        target: e.target,
                        detail_json: e.detail_json,
                    }
                })
                .collect();
            Json(formatted).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn monitor_peer_remote_update_handler(
    State(state): State<AppState>,
    Path(peer_id): Path<String>,
    Json(payload): Json<RemoteMachineUpdatePayload>,
) -> Response {
    // 1. Verify RolePass permission if a role/subject check applies
    if payload.role_id.is_some() || !payload.actor_subject_id.trim().is_empty() {
        let vault_c = state.vault.clone();
        let eval_req = RoleAccessEvalReq {
            role_id: payload.role_id.clone(),
            subject_id: payload.actor_subject_id.clone(),
            machine_id: peer_id.clone(),
            is_lan: payload.is_lan,
            action: "remote_admin_write".into(),
            requested_tokens: 0,
        };
        if let Ok(Ok(eval)) = tokio::task::spawn_blocking(move || vault_c.evaluate_role_access(&eval_req)).await
            && !eval.allowed
        {
            return api_err(StatusCode::FORBIDDEN, eval.reason);
        }
    }

    // 2. Always persist device metadata locally in vault directory
    let base_dir = updater_base_dir(&state);
    let _rules_snapshot = load_monitor_rules(&base_dir);
    let vault_u = state.vault.clone();
    let pid_c = peer_id.clone();
    let p_c = RemoteMachineUpdatePayload {
        actor_subject_id: payload.actor_subject_id.clone(),
        role_id: payload.role_id.clone(),
        is_lan: payload.is_lan,
        device_id: payload.device_id.clone(),
        device_name: payload.device_name.clone(),
        custom_name: payload.custom_name.clone(),
        group_name: payload.group_name.clone(),
        physical_location: payload.physical_location.clone(),
        color: payload.color.clone(),
        owner_name: payload.owner_name.clone(),
        owner_contact_id: payload.owner_contact_id.clone(),
        owner_company_id: payload.owner_company_id.clone(),
        allowed_contact_ids: payload.allowed_contact_ids.clone(),
        notes: payload.notes.clone(),
    };
    let saved_dev = tokio::task::spawn_blocking(move || {
        vault_u.upsert_device(&DeviceDirectoryDto {
            id: p_c.device_id.unwrap_or_else(|| pid_c.clone()),
            device_name: if p_c.device_name.is_empty() {
                pid_c.clone()
            } else {
                p_c.device_name
            },
            custom_name: p_c.custom_name,
            color: p_c.color,
            group_name: p_c.group_name,
            physical_location: p_c.physical_location,
            owner_name: p_c.owner_name,
            owner_contact_id: p_c.owner_contact_id,
            owner_company_id: p_c.owner_company_id,
            allowed_contact_ids: p_c.allowed_contact_ids,
            notes: p_c.notes,
            peer_id: pid_c,
            updated_at_ms: now_unix_ms(),
            ..Default::default()
        })
    })
    .await;

    let Ok(Ok(device)) = saved_dev else {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, "Nem sikerült menteni a gép adatait.");
    };

    // 3. Best-effort P2P push over Iroh LAN
    let mut delivered_p2p = false;
    let mut p2p_note = String::new();
    if payload.is_lan && state.remote_p2p.is_enabled() && peer_id != state.remote_p2p.node_id() {
        match state
            .remote_p2p
            .send_monitor_admin_update(
                &peer_id,
                MonitorAdminUpdateReq {
                    custom_name: Some(device.custom_name.clone()),
                    group_name: Some(device.group_name.clone()),
                    owner_name: Some(device.owner_name.clone()),
                    rules_json: None,
                    trigger_app_update: None,
                    trigger_sync_now: None,
                    target_version: None,
                },
            )
            .await
        {
            Ok(_) => delivered_p2p = true,
            Err(e) => {
                p2p_note = format!("Helyi könyvtár frissítve; P2P szinkron függőben: {e:#}");
            }
        }
    }

    record_audit_event(
        &state,
        "remote_machine_admin_update",
        &device.device_name,
        serde_json::json!({
            "peer_id": peer_id,
            "delivered_p2p": delivered_p2p,
            "custom_name": device.custom_name,
            "group_name": device.group_name,
            "how": if delivered_p2p { "Iroh LAN P2P" } else { "Device Directory" },
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "delivered_p2p": delivered_p2p,
        "note": p2p_note,
        "device": device,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use filepass_vault::VaultManager;
    use std::fs;

    #[test]
    fn rolepass_policy_eval_matches_lan_and_tokens() {
        let tmp = std::env::temp_dir().join(format!("sp_roles_mod_{}", now_unix_ms()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        let eval = vm
            .evaluate_role_access(&RoleAccessEvalReq {
                role_id: Some("role_owner_admin".into()),
                action: "remote_admin_write".into(),
                is_lan: false,
                ..Default::default()
            })
            .unwrap();
        assert!(eval.allowed);
        let _ = fs::remove_dir_all(&tmp);
    }
}
