use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{OnceLock, RwLock};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::Mutex as AsyncMutex;

use crate::{
    AppState, CURRENT_VERSION, HEADER_ZK_AEAD, HEADER_ZK_AEAD_VAL, SpaceProfileConfig, api_err,
    apply_profile_import_sync, build_snapshot_export_mask, enforce_outbound_egress,
    filter_profile_by_mask, load_enriched_profile, now_unix_ms, open_profile_from_cloud,
    profile_file_path_for, record_audit_event, resolve_active_profile_sub, save_profile_file,
    seal_profile_for_cloud, validate_cloud_endpoint,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncCoordinatorStatusDto {
    pub phase: String, // "idle" | "syncing" | "offline_queued" | "auth_required" | "zk_locked" | "disabled" | "error"
    pub cloud_sync_enabled: bool,
    pub authenticated: bool,
    pub dirty: bool,
    pub pending_changes: u64,
    pub revision: u64,
    pub last_sync_at_ms: u64,
    pub last_pull_at_ms: u64,
    pub last_push_at_ms: u64,
    pub last_etag: String,
    pub last_error: String,
    pub consecutive_failures: u32,
    pub trash_count: usize,
    pub p2p_peers_synced: usize,
}

impl Default for SyncCoordinatorStatusDto {
    fn default() -> Self {
        Self {
            phase: "idle".to_string(),
            cloud_sync_enabled: false,
            authenticated: false,
            dirty: false,
            pending_changes: 0,
            revision: 0,
            last_sync_at_ms: 0,
            last_pull_at_ms: 0,
            last_push_at_ms: 0,
            last_etag: String::new(),
            last_error: String::new(),
            consecutive_failures: 0,
            trash_count: 0,
            p2p_peers_synced: 0,
        }
    }
}

fn coord_state() -> &'static RwLock<SyncCoordinatorStatusDto> {
    static ST: OnceLock<RwLock<SyncCoordinatorStatusDto>> = OnceLock::new();
    ST.get_or_init(|| RwLock::new(SyncCoordinatorStatusDto::default()))
}

fn coord_run_lock() -> &'static AsyncMutex<()> {
    static LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| AsyncMutex::new(()))
}

fn debounce_gen() -> &'static AtomicU64 {
    static GEN: AtomicU64 = AtomicU64::new(0);
    &GEN
}

fn update_status<F: FnOnce(&mut SyncCoordinatorStatusDto)>(f: F) -> SyncCoordinatorStatusDto {
    let mut g = coord_state().write().unwrap_or_else(|e| e.into_inner());
    f(&mut g);
    g.clone()
}

pub(crate) fn snapshot_status() -> SyncCoordinatorStatusDto {
    coord_state()
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub(crate) fn bump_revision() {
    let _ = update_status(|s| {
        s.revision = s.revision.saturating_add(1);
    });
}

async fn refresh_trash_count(state: &AppState) -> usize {
    let vault = state.vault.clone();
    let cnt = tokio::task::spawn_blocking(move || {
        vault
            .list_sync_tombstones(false, None)
            .map(|v| v.len())
            .unwrap_or(0)
    })
    .await
    .unwrap_or(0);
    let _ = update_status(|s| s.trash_count = cnt);
    cnt
}

/// Marks local state dirty and schedules a debounced single-flight cloud sync cycle.
pub(crate) fn mark_dirty_and_schedule(state: &AppState) {
    let my_gen = debounce_gen().fetch_add(1, Ordering::SeqCst) + 1;
    let _ = update_status(|s| {
        s.dirty = true;
        s.pending_changes = s.pending_changes.saturating_add(1);
    });
    let st = state.clone();
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
            if debounce_gen().load(Ordering::SeqCst) != my_gen {
                return;
            }
            let _ = run_coordinated_sync(&st, "auto_push").await;
        });
    }
}

/// Executes a unified single-flight Pull -> Tombstone-aware LWW Merge -> Push cycle.
pub(crate) async fn run_coordinated_sync(
    state: &AppState,
    reason: &str,
) -> SyncCoordinatorStatusDto {
    let _guard = coord_run_lock().lock().await;
    let now = now_unix_ms();

    let cfg = match load_enriched_profile(state).await {
        Ok(c) => c,
        Err(e) => {
            let _ = refresh_trash_count(state).await;
            return update_status(|s| {
                s.phase = "error".into();
                s.last_error = format!("Profile load failed: {e:#}");
            });
        }
    };

    let trash_count = refresh_trash_count(state).await;
    if !cfg.sync_mask.cloud_sync_enabled {
        return update_status(|s| {
            s.cloud_sync_enabled = false;
            s.trash_count = trash_count;
            s.phase = "disabled".into();
        });
    }

    let access_token = match state.auth.access_token().await {
        Ok(tok) => tok,
        Err(_) => {
            return update_status(|s| {
                s.cloud_sync_enabled = true;
                s.authenticated = false;
                s.trash_count = trash_count;
                s.phase = "auth_required".into();
            });
        }
    };

    let endpoint = match validate_cloud_endpoint(&cfg.cloud_endpoint_url) {
        Ok(ep) => ep,
        Err(e) => {
            return update_status(|s| {
                s.cloud_sync_enabled = true;
                s.authenticated = true;
                s.phase = "error".into();
                s.last_error = format!("Invalid cloud endpoint: {e:#}");
            });
        }
    };

    if enforce_outbound_egress(state, "skillpass_space_auto_sync", &endpoint).is_err() {
        return update_status(|s| {
            s.cloud_sync_enabled = true;
            s.authenticated = true;
            s.phase = "error".into();
            s.last_error = "Outbound cloud egress blocked by policy.".into();
        });
    }

    let was_dirty = snapshot_status().dirty;
    let need_push = was_dirty || reason == "manual" || reason == "auto_push";
    let _ = update_status(|s| {
        s.phase = "syncing".into();
        s.cloud_sync_enabled = true;
        s.authenticated = true;
        s.trash_count = trash_count;
    });

    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{CURRENT_VERSION}")),
        std::time::Duration::from_secs(20),
    );
    let active_sub = resolve_active_profile_sub(state).await.unwrap_or_default();
    let prof_path = profile_file_path_for(
        state,
        if active_sub.is_empty() {
            None
        } else {
            Some(active_sub.as_str())
        },
    );

    let mut current_etag: Option<String> = cfg
        .etag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut remote_was_404 = false;
    let mut applied_remote_changes = false;

    // Step 1: Pull remote (ETag-guarded when clean auto_pull)
    let mut get_req = client.get(&endpoint).bearer_auth(access_token.as_str());
    if reason == "auto_pull"
        && !need_push
        && let Some(tag) = current_etag.as_deref()
    {
        get_req = get_req.header("If-None-Match", tag);
    }

    match get_req.send().await {
        Ok(resp) if resp.status() == reqwest::StatusCode::NOT_MODIFIED => {
            let _ = refresh_trash_count(state).await;
            return update_status(|s| {
                s.phase = "idle".into();
                s.last_pull_at_ms = now;
                s.last_sync_at_ms = now;
                s.last_error.clear();
                s.consecutive_failures = 0;
            });
        }
        Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => {
            current_etag = None;
            remote_was_404 = true;
        }
        Ok(resp) if resp.status().is_success() => {
            let h_etag = resp
                .headers()
                .get("etag")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            if let Ok(bytes) = resp.bytes().await
                && let Ok(parsed) = serde_json::from_slice::<SpaceProfileConfig>(&bytes)
            {
                let opened = if parsed.zk_sections_envelope.is_some() {
                    match open_profile_from_cloud(&state.vault, &active_sub, parsed) {
                        Ok(p) => p,
                        Err(e) => {
                            return update_status(|s| {
                                s.phase = "zk_locked".into();
                                s.last_error = format!("ZK decrypt failed: {e:#}");
                            });
                        }
                    }
                } else {
                    parsed
                };
                current_etag = h_etag.or(opened.etag.clone());
                let mut remote_for_profile = opened;
                let remote_snap = remote_for_profile.sections.superapp_snapshot.take();
                if let Some(snap) = remote_snap {
                    let vault = state.vault.clone();
                    if let Ok(Ok(stats)) =
                        tokio::task::spawn_blocking(move || vault.import_superapp_snapshot(&snap))
                            .await
                        && (stats.notes_imported > 0
                            || stats.projects_imported > 0
                            || stats.contacts_imported > 0
                            || stats.automations_imported > 0
                            || stats.clipboard_items_imported > 0
                            || stats.tombstones_applied > 0
                            || stats.recordpass_imported > 0)
                    {
                        applied_remote_changes = true;
                    }
                }
                if !need_push {
                    let ws_dir = state.workspaces_dir.clone();
                    let loc_dir = state.locales_dir.clone();
                    let pp = prof_path.clone();
                    let mask = cfg.sync_mask.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        apply_profile_import_sync(&ws_dir, &loc_dir, &pp, &remote_for_profile, &mask)
                    })
                    .await;
                }
            }
        }
        Ok(resp) => {
            let st_code = resp.status();
            let err_txt = resp.text().await.unwrap_or_default();
            return update_status(|s| {
                s.phase = "offline_queued".into();
                s.consecutive_failures = s.consecutive_failures.saturating_add(1);
                s.last_error = format!("Cloud GET HTTP {st_code}: {}", err_txt.chars().take(120).collect::<String>());
            });
        }
        Err(e) => {
            return update_status(|s| {
                s.phase = "offline_queued".into();
                s.consecutive_failures = s.consecutive_failures.saturating_add(1);
                s.last_error = format!("Cloud unreachable: {e}");
            });
        }
    }

    let mut did_push = false;
    let mut final_etag = current_etag.clone().unwrap_or_default();

    // Step 2: Push local merged state (with tombstones!) with up to 3 attempts on 412 conflict
    if need_push || remote_was_404 {
        let mut pushed_ok = false;
        let mut last_put_err = String::new();
        for _attempt in 0..3 {
            let payload_ts = now_unix_ms();
            let mut payload = filter_profile_by_mask(&cfg, &cfg.sync_mask);
            let exp_mask = build_snapshot_export_mask(&cfg.sync_mask);
            let vault = state.vault.clone();
            match tokio::task::spawn_blocking(move || vault.export_superapp_snapshot(&exp_mask)).await
            {
                Ok(Ok(snap)) => {
                    payload.sections.superapp_snapshot = Some(snap);
                }
                Ok(Err(e)) => {
                    last_put_err = format!("export_superapp_snapshot: {e:#}");
                    break;
                }
                Err(e) => {
                    last_put_err = format!("export join: {e}");
                    break;
                }
            }
            payload.updated_at_ms = payload_ts;
            let sealed = match seal_profile_for_cloud(&state.vault, &active_sub, payload) {
                Ok(s) => s,
                Err(e) => {
                    last_put_err = format!("seal_profile_for_cloud: {e:#}");
                    break;
                }
            };
            let body = match serde_json::to_vec(&sealed) {
                Ok(b) => b,
                Err(e) => {
                    last_put_err = format!("serialize: {e}");
                    break;
                }
            };
            if body.len() > 19 * 1024 * 1024 {
                last_put_err = format!(
                    "Snapshot too large ({:.1} MB > 19 MB limit)",
                    body.len() as f64 / (1024.0 * 1024.0)
                );
                break;
            }
            let mut rb = client
                .put(&endpoint)
                .bearer_auth(access_token.as_str())
                .header("Content-Type", "application/json")
                .header(HEADER_ZK_AEAD, HEADER_ZK_AEAD_VAL);
            if let Some(tag) = current_etag.as_deref() {
                rb = rb.header("If-Match", tag);
            }
            match rb.body(body).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let new_etag = resp
                        .headers()
                        .get("etag")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string);
                    let mut updated = cfg.clone();
                    if let Some(et) = new_etag {
                        final_etag = et.clone();
                        updated.etag = Some(et);
                    }
                    updated.updated_at_ms = payload_ts;
                    let _ = save_profile_file(&prof_path, &updated);
                    pushed_ok = true;
                    did_push = true;
                    break;
                }
                Ok(resp) if resp.status() == reqwest::StatusCode::PRECONDITION_FAILED => {
                    // Re-pull & tombstone-merge before retrying
                    if let Ok(gr) = client
                        .get(&endpoint)
                        .bearer_auth(access_token.as_str())
                        .send()
                        .await
                        && gr.status().is_success()
                    {
                        let h_etag = gr
                            .headers()
                            .get("etag")
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        if let Ok(bytes) = gr.bytes().await
                            && let Ok(parsed) = serde_json::from_slice::<SpaceProfileConfig>(&bytes)
                        {
                            let opened = if parsed.zk_sections_envelope.is_some() {
                                match open_profile_from_cloud(&state.vault, &active_sub, parsed) {
                                    Ok(p) => p,
                                    Err(e) => {
                                        last_put_err = format!("ZK decrypt on 412 retry: {e:#}");
                                        break;
                                    }
                                }
                            } else {
                                parsed
                            };
                            current_etag = h_etag.or(opened.etag.clone());
                            if let Some(snap) = opened.sections.superapp_snapshot {
                                let vr = state.vault.clone();
                                let _ = tokio::task::spawn_blocking(move || {
                                    vr.import_superapp_snapshot(&snap)
                                })
                                .await;
                                applied_remote_changes = true;
                            }
                            continue;
                        }
                    }
                    last_put_err = "412 Precondition Failed".into();
                    break;
                }
                Ok(resp) => {
                    let st_code = resp.status();
                    let err_txt = resp.text().await.unwrap_or_default();
                    last_put_err = format!("HTTP {st_code}: {}", err_txt.chars().take(120).collect::<String>());
                    break;
                }
                Err(e) => {
                    last_put_err = format!("Network error: {e}");
                    break;
                }
            }
        }
        if !pushed_ok {
            let tc = refresh_trash_count(state).await;
            return update_status(|s| {
                s.phase = "offline_queued".into();
                s.dirty = true;
                s.trash_count = tc;
                s.consecutive_failures = s.consecutive_failures.saturating_add(1);
                s.last_error = last_put_err;
            });
        }
    }

    // Optional P2P trigger on explicit manual sync
    if reason == "manual" {
        let _ = state.sync.sync_now().await;
    }

    let tc = refresh_trash_count(state).await;
    let done_ms = now_unix_ms();
    update_status(|s| {
        s.phase = "idle".into();
        s.dirty = false;
        s.pending_changes = 0;
        s.consecutive_failures = 0;
        s.last_error.clear();
        s.last_pull_at_ms = now;
        if did_push {
            s.last_push_at_ms = done_ms;
        }
        s.last_sync_at_ms = done_ms;
        if !final_etag.is_empty() {
            s.last_etag = final_etag;
        }
        s.trash_count = tc;
        if applied_remote_changes {
            s.revision = s.revision.saturating_add(1);
        }
    })
}

/// Background pull/retry loop (every 45 s when idle, 15 s retry backoff when offline_queued).
pub(crate) fn spawn_background_sync_loop(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut first = true;
        loop {
            let st = snapshot_status();
            let delay_secs = if first {
                first = false;
                6
            } else if st.phase == "offline_queued" {
                (15u64.saturating_mul(2u64.pow(st.consecutive_failures.min(3)))).min(120)
            } else {
                45
            };
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(delay_secs)) => {}
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
            }
            if *stop_rx.borrow() {
                break;
            }
            let cur = snapshot_status();
            let reason = if cur.dirty { "auto_push" } else { "auto_pull" };
            let _ = run_coordinated_sync(&state, reason).await;
        }
    });
}

// =========================================================================
// Axum HTTP Handlers (Coordinator + Global Synced Trash)
// =========================================================================

pub(crate) async fn coordinator_status_handler(State(state): State<AppState>) -> Response {
    let trash_count = refresh_trash_count(&state).await;
    let enabled = load_enriched_profile(&state)
        .await
        .map(|c| c.sync_mask.cloud_sync_enabled)
        .unwrap_or(false);
    let authed = state.auth.access_token().await.is_ok();
    let dto = update_status(|s| {
        s.trash_count = trash_count;
        s.cloud_sync_enabled = enabled;
        s.authenticated = authed;
        if !enabled && s.phase != "syncing" {
            s.phase = "disabled".into();
        } else if !authed && s.phase != "syncing" {
            s.phase = "auth_required".into();
        }
    });
    Json(dto).into_response()
}

pub(crate) async fn coordinator_run_handler(State(state): State<AppState>) -> Response {
    let dto = run_coordinated_sync(&state, "manual").await;
    record_audit_event(
        &state,
        "sync_coordinator_manual_run",
        "sync",
        json!({
            "phase": dto.phase,
            "revision": dto.revision,
            "trash_count": dto.trash_count,
        }),
    )
    .await;
    Json(dto).into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct TrashQuery {
    #[serde(default)]
    pub entity_type: String,
    #[serde(default)]
    pub include_purged: bool,
}

pub(crate) async fn list_trash_handler(
    State(state): State<AppState>,
    Query(q): Query<TrashQuery>,
) -> Response {
    let vault = state.vault.clone();
    let filter = q.entity_type.trim().to_string();
    let inc = q.include_purged;
    match tokio::task::spawn_blocking(move || {
        vault.list_sync_tombstones(inc, if filter.is_empty() { None } else { Some(&filter) })
    })
    .await
    {
        Ok(Ok(items)) => Json(json!({ "items": items })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct TrashItemReq {
    #[serde(default)]
    pub entity_type: String,
    #[serde(default)]
    pub entity_id: String,
}

pub(crate) async fn restore_trash_handler(
    State(state): State<AppState>,
    Json(req): Json<TrashItemReq>,
) -> Response {
    let vault = state.vault.clone();
    let et = req.entity_type.trim().to_string();
    let eid = req.entity_id.trim().to_string();
    if et.is_empty() || eid.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "entity_type and entity_id required");
    }
    match tokio::task::spawn_blocking(move || vault.restore_sync_trash_item(&et, &eid)).await {
        Ok(Ok(ok)) => {
            if ok {
                bump_revision();
                mark_dirty_and_schedule(&state);
            }
            let _ = refresh_trash_count(&state).await;
            Json(json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn purge_trash_handler(
    State(state): State<AppState>,
    Json(req): Json<TrashItemReq>,
) -> Response {
    let vault = state.vault.clone();
    let et = req.entity_type.trim().to_string();
    let eid = req.entity_id.trim().to_string();
    if et.is_empty() || eid.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "entity_type and entity_id required");
    }
    match tokio::task::spawn_blocking(move || vault.purge_sync_trash_item(&et, &eid)).await {
        Ok(Ok(ok)) => {
            if ok {
                bump_revision();
                mark_dirty_and_schedule(&state);
            }
            let _ = refresh_trash_count(&state).await;
            Json(json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct EmptyTrashReq {
    #[serde(default)]
    pub entity_type: String,
}

pub(crate) async fn empty_trash_handler(
    State(state): State<AppState>,
    Json(req): Json<EmptyTrashReq>,
) -> Response {
    let vault = state.vault.clone();
    let et = req.entity_type.trim().to_string();
    match tokio::task::spawn_blocking(move || {
        vault.empty_sync_trash(if et.is_empty() { None } else { Some(&et) })
    })
    .await
    {
        Ok(Ok(count)) => {
            if count > 0 {
                bump_revision();
                mark_dirty_and_schedule(&state);
            }
            let _ = refresh_trash_count(&state).await;
            Json(json!({ "ok": true, "purged": count })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coordinator_default_status_is_safe() {
        let dto = SyncCoordinatorStatusDto::default();
        assert_eq!(dto.phase, "idle");
        assert!(!dto.dirty);
        assert_eq!(dto.trash_count, 0);
    }
}
