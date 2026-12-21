use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

use anyhow::Result;
use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use filepass_core::VfsUri;
use filepass_ops::inspect_file;
use filepass_vault::{
    AddProjectFolderReq, ContactDto, ConvertTalkReq, CreateProjectReq, CreateProjectTaskReq,
    CreateShareLinkReq, CreateTalkChannelReq, CreateTalkMessageReq, CreateTicketReq,
    UpdateProjectReq, UpdateProjectTaskReq, UpdateTalkChannelReq, UpdateTicketReq,
    UpsertContactReq, UpsertRemoteHostReq,
};
use serde::{Deserialize, Serialize};

use crate::{AppState, GitCommitDto, UriQuery, api_err, resolve_git_target, run_git_cmd};

fn unix_ms_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewsArticleDto {
    pub title: String,
    pub url: String,
    pub slug: String,
    pub excerpt: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewsFeedResponseDto {
    pub source_url: String,
    pub fetched_at_ms: u64,
    pub cached: bool,
    pub online: bool,
    pub note: String,
    pub articles: Vec<NewsArticleDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityCheckItem {
    pub key: String,
    pub label: String,
    pub status: String, // "ok" | "warn" | "alert"
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityScanDto {
    pub uri: String,
    pub name: String,
    pub size: u64,
    pub blake3: String,
    pub copy_count: u32,
    pub redundancy: String,
    pub has_cloud: bool,
    pub status: String, // "clean" | "warning" | "alert"
    pub checks: Vec<SecurityCheckItem>,
    pub scanned_at_ms: u64,
}

#[derive(Deserialize)]
pub struct GitShowQuery {
    pub uri: String,
    pub commit: String,
}

#[derive(Deserialize)]
pub struct GitRestoreReq {
    pub uri: String,
    pub commit: String,
}

#[derive(Deserialize)]
pub struct SignalQuery {
    #[serde(default = "default_room")]
    pub room: String,
    #[serde(default = "default_peer")]
    pub peer: String,
}

#[derive(Deserialize)]
pub struct ShareDownloadQuery {
    #[serde(default)]
    pub inline: Option<u8>,
}

fn default_room() -> String {
    "default".to_string()
}

fn default_peer() -> String {
    "guest".to_string()
}

// =========================================================================
// ProjectPass Handlers
// =========================================================================

pub async fn projects_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_projects()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateProjectReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_project(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateProjectReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_project(&id, req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_project(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_add_folder_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<AddProjectFolderReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.add_project_folder(&id, req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_delete_folder_handler(
    State(state): State<AppState>,
    AxumPath((id, folder_id)): AxumPath<(String, String)>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_project_folder(&id, &folder_id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_create_task_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<CreateProjectTaskReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_project_task(&id, req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_update_task_handler(
    State(state): State<AppState>,
    AxumPath((id, task_id)): AxumPath<(String, String)>,
    Json(req): Json<UpdateProjectTaskReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_project_task(&id, &task_id, req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn projects_delete_task_handler(
    State(state): State<AppState>,
    AxumPath((id, task_id)): AxumPath<(String, String)>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_project_task(&id, &task_id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// TalkPass Handlers
// =========================================================================

pub async fn talk_channels_list_handler(State(state): State<AppState>) -> Response {
    let id = crate::talk_mesh::resolve_local_identity(&state).await;
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_talk_channels()).await {
        Ok(Ok(items)) => {
            let visible: Vec<filepass_vault::TalkChannelDto> = items
                .into_iter()
                .filter(|ch| crate::talk_mesh::can_identity_view_channel(ch, &id))
                .collect();
            Json(visible).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_channels_create_handler(
    State(state): State<AppState>,
    Json(mut req): Json<CreateTalkChannelReq>,
) -> Response {
    let id = crate::talk_mesh::resolve_local_identity(&state).await;
    if req.created_by_device.trim().is_empty() {
        req.created_by_device = id.device_name.clone();
    }
    if req.created_by_sub.trim().is_empty() {
        req.created_by_sub = id.skillpass_id.clone();
    }
    let creator_label = if !id.display_name.trim().is_empty() {
        id.display_name.clone()
    } else {
        id.device_name.clone()
    };
    if !creator_label.is_empty()
        && !req
            .participants
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&creator_label))
    {
        req.participants.insert(0, creator_label);
    }
    if !req.target_meta.is_object() {
        req.target_meta = serde_json::json!({});
    }
    if let Some(obj) = req.target_meta.as_object_mut() {
        let mut member_ids: Vec<String> = obj
            .get("member_ids")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        for self_token in [&id.skillpass_id, &id.email, &id.device_id, &id.device_name] {
            let clean = self_token.trim();
            if !clean.is_empty() && !member_ids.iter().any(|m| m.eq_ignore_ascii_case(clean)) {
                member_ids.push(clean.to_string());
            }
        }
        obj.insert("member_ids".to_string(), serde_json::json!(member_ids));
        if let Some(ref vis) = req.visibility {
            obj.insert("visibility".to_string(), serde_json::json!(vis));
        }
    }
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_talk_channel(req)).await {
        Ok(Ok(item)) => {
            let st_bg = state.clone();
            let ch_bg = item.clone();
            tokio::spawn(async move {
                crate::talk_mesh::broadcast_talk_channel(st_bg, ch_bg).await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_channels_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateTalkChannelReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_talk_channel(&id, req)).await {
        Ok(Ok(item)) => {
            let st_bg = state.clone();
            let ch_bg = item.clone();
            tokio::spawn(async move {
                crate::talk_mesh::broadcast_talk_channel(st_bg, ch_bg).await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_channels_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_talk_channel(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_messages_list_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_talk_messages(&id)).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_messages_create_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<CreateTalkMessageReq>,
) -> Response {
    let local_id = crate::talk_mesh::resolve_local_identity(&state).await;
    crate::talk_mesh::stamp_outgoing_message_req(&mut req, &local_id);
    if !req.attachments.is_empty() {
        if req.attachment_uri.trim().is_empty() {
            let first = &req.attachments[0];
            req.attachment_uri = if !first.source_uri.trim().is_empty() {
                first.source_uri.clone()
            } else {
                first.download_url.clone()
            };
        }
        if req.attachment_name.trim().is_empty() {
            req.attachment_name = req.attachments[0].name.clone();
        }
        if req.kind.trim().is_empty() || req.kind == "text" {
            req.kind = "file".to_string();
        }
    }

    let vault = state.vault.clone();
    let chn_id = id.clone();
    match tokio::task::spawn_blocking(move || vault.add_talk_message(&chn_id, req)).await {
        Ok(Ok(item)) => {
            let final_item = crate::talk_mesh::broadcast_talk_message(state, item).await;
            Json(final_item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn talk_convert_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<ConvertTalkReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.convert_talk_channel(&id, req)).await {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// RemotePass / NodePass Handlers
// =========================================================================

pub async fn remote_hosts_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_remote_hosts()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn remote_hosts_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertRemoteHostReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_remote_host(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn remote_hosts_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertRemoteHostReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_remote_host(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn remote_hosts_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_remote_host(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn remote_hosts_rotate_pin_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.rotate_remote_host_pin(&id)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// SharePass Handlers + Public /s/{slug}
// =========================================================================

pub async fn shares_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_share_links()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

const SHARE_CLOUD_MAX_BYTES: u64 = 50 * 1024 * 1024;
const SHARE_CLOUD_MAX_DIR_FILES: usize = 500;

fn collect_share_dir_files(
    root: &std::path::Path,
    dir: &std::path::Path,
    out: &mut Vec<(String, PathBuf, u64)>,
    total_bytes: &mut u64,
) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            collect_share_dir_files(root, &path, out, total_bytes)?;
        } else if ft.is_file() {
            if out.len() >= SHARE_CLOUD_MAX_DIR_FILES {
                anyhow::bail!("A mappa túl sok fájlt tartalmaz (max. {SHARE_CLOUD_MAX_DIR_FILES} fájl) a felhős ZIP megosztáshoz.");
            }
            let len = entry.metadata()?.len();
            *total_bytes = total_bytes.saturating_add(len);
            if *total_bytes > SHARE_CLOUD_MAX_BYTES {
                anyhow::bail!("A mappa meghaladja az 50 MB-os felhős megosztási limitet — helyi LAN link továbbra is aktív.");
            }
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, path, len));
        }
    }
    Ok(())
}

fn read_share_payload_bytes(local_path: &std::path::Path) -> Result<(String, Vec<u8>, String)> {
    if local_path.is_file() {
        let len = fs::metadata(local_path)?.len();
        if len > SHARE_CLOUD_MAX_BYTES {
            anyhow::bail!("A fájl meghaladja az 50 MB-os egyedi felhős megosztási limitet — helyi LAN link aktív.");
        }
        let filename = local_path
            .file_name()
            .map(|n| n.to_string_lossy().replace('"', ""))
            .unwrap_or_else(|| "file".to_string());
        let bytes = fs::read(local_path)?;
        let mime = filepass_vfs::mime_type_for_name(&filename).to_string();
        return Ok((filename, bytes, mime));
    }
    if local_path.is_dir() {
        let dir_name = local_path
            .file_name()
            .map(|n| n.to_string_lossy().replace('"', ""))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "folder".to_string());
        let mut files = Vec::new();
        let mut total = 0u64;
        collect_share_dir_files(local_path, local_path, &mut files, &mut total)?;
        let cursor = std::io::Cursor::new(Vec::<u8>::new());
        let mut writer = zip::ZipWriter::new(cursor);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (rel, path, _) in files {
            writer.start_file(rel, opts)?;
            let mut f = fs::File::open(path)?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)?;
            std::io::Write::write_all(&mut writer, &buf)?;
        }
        let zip_bytes = writer.finish()?.into_inner();
        if (zip_bytes.len() as u64) > SHARE_CLOUD_MAX_BYTES {
            anyhow::bail!("A tömörített ZIP meghaladja az 50 MB-os felhős limitet — helyi LAN link aktív.");
        }
        return Ok((format!("{dir_name}.zip"), zip_bytes, "application/zip".to_string()));
    }
    anyhow::bail!("A megosztandó fájl vagy mappa nem található ezen a gépen.")
}

fn encode_share_key_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub async fn shares_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateShareLinkReq>,
) -> Response {
    let publish_cloud = req.publish_cloud;
    let require_login = req.require_skillpass_login;
    let expires_hours = if req.expires_in_hours > 0 {
        req.expires_in_hours.min(24 * 90)
    } else {
        168
    };
    let max_dl = req.max_downloads;
    let permission = req.permission.clone();

    let vault = state.vault.clone();
    let item = match tokio::task::spawn_blocking(move || vault.create_share_link(req)).await {
        Ok(Ok(it)) => it,
        Ok(Err(e)) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if !publish_cloud {
        let vault2 = state.vault.clone();
        let id = item.id.clone();
        let updated = tokio::task::spawn_blocking(move || {
            vault2.update_share_cloud_state(&id, false, "", "", "")
        })
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .unwrap_or(item);
        return Json(updated).into_response();
    }

    let finish_err = |state: &AppState, id: String, msg: String| {
        let v = state.vault.clone();
        async move {
            let updated = tokio::task::spawn_blocking(move || {
                v.update_share_cloud_state(&id, false, "", "", &msg)
            })
            .await
            .ok()
            .and_then(Result::ok)
            .flatten();
            updated
        }
    };

    if crate::enforce_outbound_egress(
        &state,
        "sharepass_cloud_publish",
        "https://app.skillpass.space/api/v1/files/shares",
    )
    .is_err()
    {
        let upd = finish_err(
            &state,
            item.id.clone(),
            "Helyi / Offline mód aktív — csak helyi LAN link érhető el.".to_string(),
        )
        .await
        .unwrap_or(item);
        return Json(upd).into_response();
    }

    let Ok(access_token) =
        crate::acquire_space_access_token(&state, "SharePass felhő megosztáshoz").await
    else {
        let upd = finish_err(
            &state,
            item.id.clone(),
            "Lépj be SkillPass.ID fiókkal a publikus shr.skillpass.space linkhez (helyi LAN link aktív).".to_string(),
        )
        .await
        .unwrap_or(item);
        return Json(upd).into_response();
    };

    let Ok(parsed) = VfsUri::parse(&item.target_uri) else {
        let upd = finish_err(
            &state,
            item.id.clone(),
            "Csak helyi vagy csatolt meghajtóról tölthető fel publikus shr.skillpass.space megosztás.".to_string(),
        )
        .await
        .unwrap_or(item);
        return Json(upd).into_response();
    };
    let Some(local_path) = parsed.as_local_path() else {
        let upd = finish_err(
            &state,
            item.id.clone(),
            "A kiválasztott forrás nem helyi fájl/mappa — csak LAN hivatkozás készült.".to_string(),
        )
        .await
        .unwrap_or(item);
        return Json(upd).into_response();
    };

    let (upload_name, bytes, mime) = match tokio::task::spawn_blocking(move || {
        read_share_payload_bytes(&local_path)
    })
    .await
    {
        Ok(Ok(tuple)) => tuple,
        Ok(Err(e)) => {
            let upd = finish_err(&state, item.id.clone(), format!("{e:#}"))
                .await
                .unwrap_or(item);
            return Json(upd).into_response();
        }
        Err(e) => {
            let upd = finish_err(&state, item.id.clone(), format!("{e}"))
                .await
                .unwrap_or(item);
            return Json(upd).into_response();
        }
    };

    let safe_name: String = upload_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cloud_key = format!("shared/{}/{}", item.slug, safe_name);
    let upload_url = format!(
        "https://app.skillpass.space/api/v1/space-sync/file?key={}",
        encode_share_key_component(&cloud_key)
    );

    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
        Duration::from_secs(60),
    );

    let put_res = client
        .put(&upload_url)
        .bearer_auth(&access_token)
        .header("Content-Type", &mime)
        .body(bytes)
        .send()
        .await;

    match put_res {
        Ok(resp) if resp.status().is_success() => {}
        Ok(resp) => {
            let status = resp.status();
            let upd = finish_err(
                &state,
                item.id.clone(),
                format!("Felhős feltöltés sikertelen (HTTP {status}) — helyi LAN link aktív."),
            )
            .await
            .unwrap_or(item);
            return Json(upd).into_response();
        }
        Err(e) => {
            let upd = finish_err(
                &state,
                item.id.clone(),
                format!("Felhős feltöltési hiba: {e} — helyi LAN link aktív."),
            )
            .await
            .unwrap_or(item);
            return Json(upd).into_response();
        }
    }

    let sender_name = state.vault.get_skillpass_auth().account_email;
    let reg_body = serde_json::json!({
        "key": cloud_key,
        "expiresInHours": expires_hours,
        "maxDownloads": if max_dl > 0 { Some(max_dl) } else { None::<u64> },
        "requireSkillPassLogin": require_login,
        "permission": permission,
        "senderName": sender_name,
    });
    let reg_bytes = serde_json::to_vec(&reg_body).unwrap_or_default();
    let reg_res = client
        .post("https://app.skillpass.space/api/v1/files/shares")
        .bearer_auth(&access_token)
        .header("Content-Type", "application/json")
        .body(reg_bytes)
        .send()
        .await;

    match reg_res {
        Ok(resp) if resp.status().is_success() => {
            let raw = resp.bytes().await.unwrap_or_default();
            let json = serde_json::from_slice::<serde_json::Value>(&raw).unwrap_or_default();
            let token = json
                .pointer("/share/token")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if token.is_empty() {
                let upd = finish_err(
                    &state,
                    item.id.clone(),
                    "A felhős szerver nem adott vissza megosztási tokent — helyi LAN link aktív.".to_string(),
                )
                .await
                .unwrap_or(item);
                return Json(upd).into_response();
            }
            let public_url = json
                .get("publicUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("https://shr.skillpass.space/{token}"));
            let v2 = state.vault.clone();
            let id = item.id.clone();
            let upd = tokio::task::spawn_blocking(move || {
                v2.update_share_cloud_state(&id, true, &token, &public_url, "")
            })
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
            .unwrap_or(item);
            Json(upd).into_response()
        }
        Ok(resp) => {
            let status = resp.status();
            let upd = finish_err(
                &state,
                item.id.clone(),
                format!(
                    "A fájl feltöltődött, de a shr.skillpass.space regisztráció HTTP {status} választ adott (várd meg a web frissítést) — helyi LAN link aktív."
                ),
            )
            .await
            .unwrap_or(item);
            Json(upd).into_response()
        }
        Err(e) => {
            let upd = finish_err(
                &state,
                item.id.clone(),
                format!("shr.skillpass.space regisztrációs hiba: {e} — helyi LAN link aktív."),
            )
            .await
            .unwrap_or(item);
            Json(upd).into_response()
        }
    }
}

pub async fn shares_revoke_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let lookup_id = id.clone();
    let existing = tokio::task::spawn_blocking(move || vault.get_share_link_by_id(&lookup_id))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();

    let vault2 = state.vault.clone();
    let ok = match tokio::task::spawn_blocking(move || vault2.revoke_share_link(&id)).await {
        Ok(Ok(ok)) => ok,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if let Some(shr) = existing
        && shr.cloud_published
        && !shr.cloud_token.is_empty()
        && crate::enforce_outbound_egress(
            &state,
            "sharepass_cloud_revoke",
            "https://app.skillpass.space/api/v1/files/shares",
        )
        .is_ok()
        && let Ok(access_token) =
            crate::acquire_space_access_token(&state, "SharePass visszavonásához").await
    {
        let client = filepass_auth::net::build_http_client(
            Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
            Duration::from_secs(15),
        );
        let url = format!(
            "https://app.skillpass.space/api/v1/files/shares?token={}",
            encode_share_key_component(&shr.cloud_token)
        );
        let _ = client.delete(&url).bearer_auth(&access_token).send().await;
    }

    Json(serde_json::json!({ "ok": ok })).into_response()
}

pub async fn public_share_handler(
    State(state): State<AppState>,
    AxumPath(slug): AxumPath<String>,
    Query(q): Query<ShareDownloadQuery>,
) -> Response {
    let vault = state.vault.clone();
    let resolved =
        match tokio::task::spawn_blocking(move || vault.resolve_and_increment_share_slug(&slug)).await
        {
            Ok(Ok(Some(link))) => link,
            _ => {
                return (
                    StatusCode::NOT_FOUND,
                    Html("<html><body style='font-family:sans-serif;padding:40px'><h2>A megosztási hivatkozás lejárt, visszavonásra került vagy nem található.</h2></body></html>"),
                )
                    .into_response();
            }
        };

    let Ok(parsed) = VfsUri::parse(&resolved.target_uri) else {
        return (StatusCode::BAD_REQUEST, "Invalid share target URI").into_response();
    };
    let Some(local_path) = parsed.as_local_path() else {
        return (
            StatusCode::BAD_REQUEST,
            "Only local or mounted drive files can be streamed directly",
        )
            .into_response();
    };

    let (filename, bytes, mime) = match tokio::task::spawn_blocking(move || {
        read_share_payload_bytes(&local_path)
    })
    .await
    {
        Ok(Ok(tuple)) => tuple,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Html("<html><body style='font-family:sans-serif;padding:40px'><h2>A megosztott fájl vagy mappa jelenleg nem érhető el ezen a gépen.</h2></body></html>"),
            )
                .into_response();
        }
    };
    let disp = if q.inline == Some(1) {
        format!("inline; filename=\"{filename}\"")
    } else {
        format!("attachment; filename=\"{filename}\"")
    };

    let mut resp = Response::new(axum::body::Body::from(bytes));
    if let Ok(hv) = HeaderValue::from_str(&mime) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    if let Ok(hv) = HeaderValue::from_str(&disp) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, hv);
    }
    resp
}

// =========================================================================
// ContactsPass Handlers (+ P2P peer merge)
// =========================================================================

#[derive(Debug, Default, Deserialize)]
pub struct ContactsListQuery {
    #[serde(default)]
    pub include_merged: Option<bool>,
}

pub async fn contacts_list_handler(
    State(state): State<AppState>,
    Query(q): Query<ContactsListQuery>,
) -> Response {
    let include_merged = q.include_merged.unwrap_or(false);
    let vault = state.vault.clone();
    let mut contacts = match tokio::task::spawn_blocking(move || vault.list_contacts_with_options(include_merged)).await {
        Ok(Ok(items)) => items,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if let Ok(dash) = state.sync.dashboard().await {
        let mut known_ids: HashSet<String> = contacts
            .iter()
            .filter(|c| !c.skillpass_id.is_empty())
            .map(|c| c.skillpass_id.clone())
            .collect();
        for peer in dash.peers {
            if peer.endpoint_id.is_empty() || known_ids.contains(&peer.endpoint_id) {
                continue;
            }
            known_ids.insert(peer.endpoint_id.clone());
            let short = if peer.short_id.is_empty() {
                peer.endpoint_id.chars().take(8).collect::<String>()
            } else {
                peer.short_id.clone()
            };
            contacts.push(ContactDto {
                id: format!("peer_{}", peer.endpoint_id.chars().take(12).collect::<String>()),
                name: if peer.device_name.trim().is_empty() {
                    format!("P2P Gép ({short})")
                } else {
                    peer.device_name.clone()
                },
                email: String::new(),
                phone: String::new(),
                company: peer.device_name,
                role_tag: "device_peer".to_string(),
                skillpass_id: peer.endpoint_id,
                source: if peer.online {
                    "p2p_online".to_string()
                } else {
                    "p2p_peer".to_string()
                },
                notes: if peer.online {
                    "Elérhető P2P társgép a hálózaton".to_string()
                } else {
                    "Korábban társított P2P eszköz".to_string()
                },
                created_at_ms: 0,
            });
        }
    }

    Json(contacts).into_response()
}

pub async fn contacts_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertContactReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_contact(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertContactReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_contact(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_contact(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// TicketsPass Handlers
// =========================================================================

pub async fn tickets_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_tickets()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn tickets_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateTicketReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_ticket(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn tickets_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateTicketReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_ticket(&id, req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn tickets_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_ticket(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// NewsPass (https://aibootcamp.hu/cikkek/)
// =========================================================================

fn decode_html_entities(input: &str) -> String {
    let mut s = input
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&ndash;", "–")
        .replace("&mdash;", "—")
        .replace("&laquo;", "«")
        .replace("&raquo;", "»");

    while let Some(pos) = s.find("&#") {
        let rest = &s[pos + 2..];
        let Some(semi) = rest.find(';') else { break };
        if semi == 0 || semi > 8 {
            break;
        }
        let code_str = &rest[..semi];
        let code = if let Some(hex_s) = code_str.strip_prefix('x').or_else(|| code_str.strip_prefix('X')) {
            u32::from_str_radix(hex_s, 16).ok()
        } else {
            code_str.parse::<u32>().ok()
        };
        if let Some(ch) = code.and_then(char::from_u32) {
            let mut replacement = String::new();
            replacement.push(ch);
            s.replace_range(pos..pos + 2 + semi + 1, &replacement);
        } else {
            break;
        }
    }
    s
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn parse_aibootcamp_articles(html: &str) -> Vec<NewsArticleDto> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let marker = "href=\"/cikkek/";
    let mut cursor = 0usize;

    while let Some(rel_idx) = html[cursor..].find(marker) {
        let href_start = cursor + rel_idx + "href=\"".len();
        let Some(href_end_rel) = html[href_start..].find('"') else {
            break;
        };
        let href = &html[href_start..href_start + href_end_rel];
        cursor = href_start + href_end_rel + 1;

        let slug = href.trim_matches('/').strip_prefix("cikkek/").unwrap_or("").trim();
        if slug.is_empty() || slug.contains('/') || !seen.insert(slug.to_string()) {
            continue;
        }

        let Some(tag_end_rel) = html[cursor..].find('>') else {
            break;
        };
        let inner_start = cursor + tag_end_rel + 1;
        let Some(close_rel) = html[inner_start..].find("</a>") else {
            continue;
        };
        let raw_inner = &html[inner_start..inner_start + close_rel];
        let clean_title = decode_html_entities(&strip_html_tags(raw_inner));
        if clean_title.len() < 4 {
            continue;
        }

        out.push(NewsArticleDto {
            title: clean_title,
            url: format!("https://aibootcamp.hu/cikkek/{slug}/"),
            slug: slug.to_string(),
            excerpt: "AIBootcamp.hu gyakorlati cikk és munkalap az AI-agentekről".to_string(),
            source: "aibootcamp.hu".to_string(),
        });

        if out.len() >= 24 {
            break;
        }
    }
    out
}

pub async fn news_aibootcamp_handler(State(state): State<AppState>) -> Response {
    const SOURCE_URL: &str = "https://aibootcamp.hu/cikkek/";
    let now = unix_ms_now();

    if let Some((cached_ms, ref articles)) = *state.news_cache.read().await
        && now.saturating_sub(cached_ms) < 15 * 60 * 1000 && !articles.is_empty() {
            return Json(NewsFeedResponseDto {
                source_url: SOURCE_URL.to_string(),
                fetched_at_ms: cached_ms,
                cached: true,
                online: true,
                note: String::new(),
                articles: articles.clone(),
            })
            .into_response();
        }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent(format!("SkillPass-Space/{}", env!("CARGO_PKG_VERSION")))
        .build();

    if let Ok(c) = client
        && let Ok(resp) = c.get(SOURCE_URL).send().await
        && resp.status().is_success()
        && let Ok(body) = resp.text().await
    {
        let articles = parse_aibootcamp_articles(&body);
        if !articles.is_empty() {
            *state.news_cache.write().await = Some((now, articles.clone()));
            return Json(NewsFeedResponseDto {
                source_url: SOURCE_URL.to_string(),
                fetched_at_ms: now,
                cached: false,
                online: true,
                note: String::new(),
                articles,
            })
            .into_response();
        }
    }

    if let Some((cached_ms, ref articles)) = *state.news_cache.read().await
        && !articles.is_empty()
    {
        return Json(NewsFeedResponseDto {
            source_url: SOURCE_URL.to_string(),
            fetched_at_ms: cached_ms,
            cached: true,
            online: false,
            note: "Offline gyorsítótárból betöltve".to_string(),
            articles: articles.clone(),
        })
        .into_response();
    }

    Json(NewsFeedResponseDto {
        source_url: SOURCE_URL.to_string(),
        fetched_at_ms: now,
        cached: false,
        online: false,
        note: "Az aibootcamp.hu jelenleg nem elérhető — alább az alapértelmezett kiemelt cikkek láthatók.".to_string(),
        articles: vec![
            NewsArticleDto {
                title: "A prompttól az AI-rendszerig".to_string(),
                url: "https://aibootcamp.hu/cikkek/a-prompttol-az-ai-rendszerig/".to_string(),
                slug: "a-prompttol-az-ai-rendszerig".to_string(),
                excerpt: "Hogyan válik egy egyszerű promptból reprodukálható munkafolyamat.".to_string(),
                source: "aibootcamp.hu".to_string(),
            },
            NewsArticleDto {
                title: "Mennyi jogosultságot adj egy AI-agentnek?".to_string(),
                url: "https://aibootcamp.hu/cikkek/ai-agentek-jogosultsagai/".to_string(),
                slug: "ai-agentek-jogosultsagai".to_string(),
                excerpt: "Guardrailek, hozzáférési határok és emberi jóváhagyási pontok.".to_string(),
                source: "aibootcamp.hu".to_string(),
            },
            NewsArticleDto {
                title: "Hogyan értékeljünk egy agentrendszert?".to_string(),
                url: "https://aibootcamp.hu/cikkek/agentek-ertekelese/".to_string(),
                slug: "agentek-ertekelese".to_string(),
                excerpt: "Evals szempontrendszer és mérési keretek csapatoknak.".to_string(),
                source: "aibootcamp.hu".to_string(),
            },
        ],
    })
    .into_response()
}

// =========================================================================
// EditPass Git History, Show & Restore
// =========================================================================

fn validate_git_hash(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.len() < 6
        || trimmed.len() > 64
        || !trimmed.chars().all(|c| c.is_ascii_hexdigit())
    {
        anyhow::bail!("Invalid git commit hash");
    }
    Ok(trimmed.to_string())
}

fn resolve_git_repo_and_rel(uri: &str) -> Result<(PathBuf, PathBuf, Option<String>)> {
    let (target_path, work_dir, _) = resolve_git_target(uri)?;
    let (ok, top_out, _) = run_git_cmd(&work_dir, &["rev-parse", "--show-toplevel"])?;
    if !ok || top_out.trim().is_empty() {
        anyhow::bail!("Not inside a Git repository");
    }
    let root_path = PathBuf::from(top_out.trim());
    let rel = if target_path.is_file() {
        let ct = fs::canonicalize(&target_path).unwrap_or_else(|_| target_path.clone());
        let cr = fs::canonicalize(&root_path).unwrap_or_else(|_| root_path.clone());
        ct.strip_prefix(&cr)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
    } else {
        None
    };
    Ok((target_path, root_path, rel))
}

pub async fn git_log_handler(Query(q): Query<UriQuery>) -> Response {
    match tokio::task::spawn_blocking(move || -> Result<Vec<GitCommitDto>> {
        let (_, root_path, rel) = resolve_git_repo_and_rel(&q.uri)?;
        let mut args = vec![
            "log".to_string(),
            "-n".to_string(),
            "30".to_string(),
            "--date=short".to_string(),
            "--pretty=format:%H\t%h\t%an\t%ad\t%s".to_string(),
        ];
        if let Some(ref r) = rel {
            args.push("--".to_string());
            args.push(r.clone());
        }
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let (ok, out, _) = run_git_cmd(&root_path, &arg_refs)?;
        if !ok {
            return Ok(Vec::new());
        }
        let mut commits = Vec::new();
        for line in out.lines() {
            let parts: Vec<&str> = line.splitn(5, '\t').collect();
            if parts.len() == 5 {
                commits.push(GitCommitDto {
                    hash: parts[0].to_string(),
                    short_hash: parts[1].to_string(),
                    author: parts[2].to_string(),
                    date: parts[3].to_string(),
                    message: parts[4].to_string(),
                });
            }
        }
        Ok(commits)
    })
    .await
    {
        Ok(Ok(commits)) => Json(commits).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn git_show_handler(Query(q): Query<GitShowQuery>) -> Response {
    match tokio::task::spawn_blocking(move || -> Result<String> {
        let commit = validate_git_hash(&q.commit)?;
        let (_, root_path, rel) = resolve_git_repo_and_rel(&q.uri)?;
        let Some(rel_path) = rel else {
            anyhow::bail!("URI must point to a file inside the Git repository");
        };
        let spec = format!("{commit}:{rel_path}");
        let (ok, out, err) = run_git_cmd(&root_path, &["show", &spec])?;
        if !ok {
            anyhow::bail!("git show failed: {err}");
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(content)) => Json(serde_json::json!({ "content": content })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn git_restore_handler(Json(req): Json<GitRestoreReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> Result<usize> {
        let commit = validate_git_hash(&req.commit)?;
        let (target_path, root_path, rel) = resolve_git_repo_and_rel(&req.uri)?;
        let Some(rel_path) = rel else {
            anyhow::bail!("URI must point to a file inside the Git repository");
        };
        let spec = format!("{commit}:{rel_path}");
        let (ok, out, err) = run_git_cmd(&root_path, &["show", &spec])?;
        if !ok {
            anyhow::bail!("git show failed: {err}");
        }
        fs::write(&target_path, out.as_bytes())?;
        Ok(out.len())
    })
    .await
    {
        Ok(Ok(bytes)) => Json(serde_json::json!({ "ok": true, "bytes": bytes })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// Local File Security & 3-2-1 Catalog Integrity Scan
// =========================================================================

pub async fn security_scan_handler(
    State(state): State<AppState>,
    Query(q): Query<UriQuery>,
) -> Response {
    let vault = state.vault.clone();
    let uri = q.uri.clone();
    match tokio::task::spawn_blocking(move || -> Result<SecurityScanDto> {
        let parsed = VfsUri::parse(&uri)?;
        let Some(path) = parsed.as_local_path() else {
            anyhow::bail!("Security scan supports local and mounted drive files");
        };
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".to_string());
        let inspected = inspect_file(&uri, true)?;
        let blake3 = inspected.blake3.unwrap_or_default();
        let (copy_count, redundancy, has_cloud) = vault.catalog_copy_summary(&blake3)?;

        let mut checks = Vec::new();
        let mut status = "clean".to_string();

        // Check 1: EICAR standard antivirus test string check (safe, zero-side-effect pattern)
        let mut sample = Vec::new();
        if path.is_file()
            && let Ok(mut f) = fs::File::open(&path)
        {
            let _ = (&mut f).take(1024 * 1024).read_to_end(&mut sample);
        }
        const EICAR_NEEDLE: &[u8] = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
        let has_eicar = sample.windows(EICAR_NEEDLE.len()).any(|w| w == EICAR_NEEDLE);
        if has_eicar {
            status = "alert".to_string();
            checks.push(SecurityCheckItem {
                key: "eicar".into(),
                label: "Antivírus teszt-szignatúra (EICAR)".into(),
                status: "alert".into(),
                detail: "Az EICAR teszt-aláírás észlelve a fájl elején.".into(),
            });
        } else {
            checks.push(SecurityCheckItem {
                key: "signature".into(),
                label: "Helyi szignatúra-ellenőrzés".into(),
                status: "ok".into(),
                detail: "Nem található ismert teszt-vírus vagy gyanús fejléc.".into(),
            });
        }

        // Check 2: Executable / double-extension heuristic
        let lower_name = name.to_lowercase();
        let suspicious_double_ext = [".pdf.exe", ".docx.exe", ".jpg.exe", ".png.scr", ".txt.bat", ".md.cmd"]
            .iter()
            .any(|s| lower_name.ends_with(s));
        let is_exec = [".exe", ".bat", ".cmd", ".ps1", ".vbs", ".scr", ".sh"]
            .iter()
            .any(|ext| lower_name.ends_with(ext));
        if suspicious_double_ext {
            status = "alert".to_string();
            checks.push(SecurityCheckItem {
                key: "double_ext".into(),
                label: "Kettős kiterjesztés vizsgálat".into(),
                status: "alert".into(),
                detail: "Gyanús kettős fájlkiterjesztés (.doc.exe / .pdf.exe jellegű minta).".into(),
            });
        } else if is_exec {
            if status == "clean" {
                status = "warning".to_string();
            }
            checks.push(SecurityCheckItem {
                key: "executable".into(),
                label: "Futtatható állomány jelzés".into(),
                status: "warn".into(),
                detail: "Futtatható vagy parancsfájl típusú fájl — megnyitás előtt ellenőrizd a forrást.".into(),
            });
        } else {
            checks.push(SecurityCheckItem {
                key: "extension".into(),
                label: "Fájltípus & kiterjesztés".into(),
                status: "ok".into(),
                detail: "Biztonságos dokumentum vagy adatformátum.".into(),
            });
        }

        // Check 3: 3-2-1 Catalog Redundancy
        let red_label = format!("{redundancy:?}");
        if copy_count >= 3 && has_cloud {
            checks.push(SecurityCheckItem {
                key: "backup_321".into(),
                label: "3-2-1 Védelmi Index".into(),
                status: "ok".into(),
                detail: format!("{copy_count} példányban leltározva (felhő példánnyal együtt)."),
            });
        } else if copy_count >= 1 {
            if status == "clean" && copy_count == 1 {
                status = "warning".to_string();
            }
            checks.push(SecurityCheckItem {
                key: "backup_321".into(),
                label: "3-2-1 Védelmi Index".into(),
                status: if copy_count >= 2 { "ok" } else { "warn" }.into(),
                detail: format!("{copy_count} ismert példány a Vault katalógusban ({red_label})."),
            });
        } else {
            if status == "clean" {
                status = "warning".to_string();
            }
            checks.push(SecurityCheckItem {
                key: "backup_321".into(),
                label: "3-2-1 Védelmi Index".into(),
                status: "warn".into(),
                detail: "Még nincs indexelt biztonsági másolat a DrivePass / Vault katalógusban.".into(),
            });
        }

        Ok(SecurityScanDto {
            uri,
            name,
            size: inspected.size,
            blake3,
            copy_count,
            redundancy: red_label,
            has_cloud,
            status,
            checks,
            scanned_at_ms: unix_ms_now(),
        })
    })
    .await
    {
        Ok(Ok(dto)) => Json(dto).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// WebSocket Bidirectional Room Signaling (/ws/signal)
// =========================================================================

pub async fn ws_signal_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<SignalQuery>,
    State(state): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_signal_ws(socket, state, q.room, q.peer, false))
}

pub async fn public_ws_call_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<SignalQuery>,
    State(state): State<AppState>,
) -> Response {
    let raw_trimmed = q.room.trim();
    if raw_trimmed.starts_with("talk:") {
        return api_err(
            StatusCode::FORBIDDEN,
            "Public /ws/call cannot access TalkPass channels.",
        );
    }
    let clean = sanitize_room_label(raw_trimmed.strip_prefix("call:").unwrap_or(raw_trimmed));
    if clean.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Invalid public call room.");
    }
    let room = format!("call:{clean}");
    ws.on_upgrade(move |socket| handle_signal_ws(socket, state, room, q.peer, true))
        .into_response()
}

fn sanitize_room_label(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(64)
        .collect()
}

pub async fn public_call_page_handler(AxumPath(room): AxumPath<String>) -> Response {
    let clean_room = sanitize_room_label(&room);
    let room_display = if clean_room.is_empty() {
        "talk-room".to_string()
    } else {
        clean_room
    };
    let room_json = serde_json::to_string(&room_display).unwrap_or_else(|_| "\"talk-room\"".into());

    let html = r#"<!doctype html>
<html lang="hu">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>SkillPass TalkPass — Vendég Hívás</title>
<style>
  :root{color-scheme:dark;--bg:#090d16;--panel:#111827;--card:#182235;--border:rgba(148,163,184,.2);--accent:#3b82f6;--ok:#10b981;--danger:#ef4444;--text:#f8fafc;--muted:#94a3b8}
  *{box-sizing:border-box} body{margin:0;background:radial-gradient(circle at top,#13203b 0%,var(--bg) 60%);color:var(--text);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;min-height:100vh;display:flex;flex-direction:column}
  header{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid var(--border);background:rgba(17,24,39,.85);backdrop-filter:blur(12px)}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:15px}
  .badge{font-size:11px;padding:3px 9px;border-radius:999px;background:rgba(59,130,246,.2);color:#93c5fd;border:1px solid rgba(59,130,246,.35)}
  .status{font-size:12px;color:var(--muted)}
  main{flex:1;display:flex;flex-direction:column;gap:14px;padding:16px;max-width:1280px;width:100%;margin:0 auto}
  .join-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:var(--panel);border:1px solid var(--border);padding:12px 14px;border-radius:14px}
  input{background:#0b1220;color:var(--text);border:1px solid var(--border);border-radius:10px;padding:8px 12px;font-size:13px;min-width:180px}
  button{border:1px solid var(--border);background:var(--card);color:var(--text);padding:8px 14px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;transition:.15s}
  button:hover{filter:brightness(1.12)} button.primary{background:var(--accent);border-color:var(--accent)} button.danger{background:var(--danger);border-color:var(--danger)} button.on{background:rgba(16,185,129,.22);border-color:var(--ok);color:#6ee7b7}
  button:disabled{opacity:.45;cursor:not-allowed}
  .grid{flex:1;display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;align-content:start}
  .tile{position:relative;background:#050811;border:1px solid var(--border);border-radius:16px;overflow:hidden;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center}
  .tile video{width:100%;height:100%;object-fit:cover} .tile.local video{transform:scaleX(-1)}
  .tile-label{position:absolute;left:10px;bottom:10px;background:rgba(9,13,22,.78);backdrop-filter:blur(6px);padding:4px 10px;border-radius:8px;font-size:12px;font-weight:600}
  .avatar{width:54px;height:54px;border-radius:999px;background:rgba(59,130,246,.22);border:1px solid rgba(59,130,246,.45);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:20px}
  .dock{display:flex;justify-content:center;flex-wrap:wrap;gap:10px;padding:12px;background:rgba(17,24,39,.9);border:1px solid var(--border);border-radius:16px}
  .err{color:#fca5a5;font-size:12px;margin-left:auto}
</style>
</head>
<body>
<header>
  <div class="brand">SkillPass TalkPass <span class="badge" id="roomLabel"></span></div>
  <div class="status" id="statusText">Csatlakozásra kész</div>
</header>
<main>
  <div class="join-bar">
    <input id="nameInput" placeholder="Neved a hívásban..." value="Vendég" />
    <button class="primary" id="btnJoinVideo">📹 Videóhívás indítása</button>
    <button id="btnJoinAudio">🎙️ Csak hang</button>
    <span class="err" id="errText"></span>
  </div>
  <div class="grid" id="videoGrid"></div>
  <div class="dock" id="controls" style="display:none">
    <button id="btnMic" class="on">🎙️ Mikrofon: BE</button>
    <button id="btnCam">📷 Kamera</button>
    <button id="btnScreen">🖥️ Képernyő</button>
    <button class="danger" id="btnLeave">📵 Kilépés</button>
  </div>
</main>
<script>
const ROOM = __ROOM_JSON__;
document.getElementById('roomLabel').textContent = '#' + ROOM;
const statusEl = document.getElementById('statusText');
const errEl = document.getElementById('errText');
const gridEl = document.getElementById('videoGrid');
const controlsEl = document.getElementById('controls');
const btnJoinVideo = document.getElementById('btnJoinVideo');
const btnJoinAudio = document.getElementById('btnJoinAudio');
const btnMic = document.getElementById('btnMic');
const btnCam = document.getElementById('btnCam');
const btnScreen = document.getElementById('btnScreen');
const btnLeave = document.getElementById('btnLeave');
const nameInput = document.getElementById('nameInput');

let selfPeer = '';
let ws = null;
let localStream = null;
let screenStream = null;
let micEnabled = true;
let camEnabled = false;
const peers = new Map();
const makingOffer = new Map();

function sanitizeName(v) {
  return (v || 'Vendég').trim().replace(/[^a-zA-Z0-9áéíóöőúüűÁÉÍÓÖŐÚÜŰ_-]/g, '').slice(0, 20) || 'Vendeg';
}

function sendSig(type, extra) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ room: 'call:' + ROOM, peer: selfPeer, type, ...extra }));
}

function ensureTile(peerId, label, isLocal) {
  let tile = document.getElementById('tile-' + peerId);
  if (!tile) {
    tile = document.createElement('div');
    tile.className = 'tile' + (isLocal ? ' local' : '');
    tile.id = 'tile-' + peerId;
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = (label || peerId).slice(0, 2).toUpperCase();
    const vid = document.createElement('video');
    vid.autoplay = true;
    vid.playsInline = true;
    if (isLocal) vid.muted = true;
    vid.style.display = 'none';
    const lbl = document.createElement('div');
    lbl.className = 'tile-label';
    lbl.textContent = label + (isLocal ? ' (Te)' : '');
    tile.append(avatar, vid, lbl);
    gridEl.appendChild(tile);
  }
  return tile;
}

function attachStream(peerId, stream, isLocal, label) {
  const tile = ensureTile(peerId, label || peerId, isLocal);
  const vid = tile.querySelector('video');
  const av = tile.querySelector('.avatar');
  vid.srcObject = stream;
  const hasVideo = !!(stream && stream.getVideoTracks().some(t => t.enabled !== false && t.readyState === 'live'));
  vid.style.display = hasVideo || (!isLocal && stream && stream.getVideoTracks().length > 0) ? 'block' : 'none';
  av.style.display = vid.style.display === 'none' ? 'flex' : 'none';
}

function removePeer(peerId) {
  const pc = peers.get(peerId);
  if (pc) { try { pc.close(); } catch {} peers.delete(peerId); }
  const tile = document.getElementById('tile-' + peerId);
  if (tile) tile.remove();
}

let cachedGuestIceCfg = null;
async function resolveGuestIceConfig() {
  if (cachedGuestIceCfg) return cachedGuestIceCfg;
  try {
    const r = await fetch('/api/talk/ice-servers');
    if (r.ok) {
      const d = await r.json();
      if (Array.isArray(d.iceServers)) {
        cachedGuestIceCfg = { iceServers: d.iceServers };
        return cachedGuestIceCfg;
      }
    }
  } catch {}
  cachedGuestIceCfg = { iceServers: [{ urls: 'stun:turn.skillpass.space:3478' }] };
  return cachedGuestIceCfg;
}

async function getOrCreatePc(remotePeer) {
  if (peers.has(remotePeer)) return peers.get(remotePeer);
  const iceCfg = await resolveGuestIceConfig();
  const pc = new RTCPeerConnection(iceCfg);
  peers.set(remotePeer, pc);
  ensureTile(remotePeer, remotePeer.split(':')[0], false);
  if (localStream) {
    for (const track of localStream.getTracks()) pc.addTrack(track, localStream);
  }
  pc.onicecandidate = (ev) => {
    if (ev.candidate) sendSig('webrtc_ice', { to: remotePeer, candidate: ev.candidate });
  };
  pc.ontrack = (ev) => {
    const stream = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
    attachStream(remotePeer, stream, false, remotePeer.split(':')[0]);
  };
  pc.onnegotiationneeded = async () => {
    try {
      makingOffer.set(remotePeer, true);
      await pc.setLocalDescription();
      sendSig('webrtc_offer', { to: remotePeer, sdp: pc.localDescription });
    } catch (e) { errEl.textContent = String(e); }
    finally { makingOffer.set(remotePeer, false); }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') removePeer(remotePeer);
    statusEl.textContent = 'Kapcsolódva (' + (peers.size + 1) + ' résztvevő)';
  };
  return pc;
}

async function joinCall(wantVideo) {
  errEl.textContent = '';
  const nick = sanitizeName(nameInput.value);
  selfPeer = nick + ':' + Math.random().toString(36).slice(2, 6);
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo });
      camEnabled = wantVideo && localStream.getVideoTracks().length > 0;
      micEnabled = localStream.getAudioTracks().length > 0;
    } catch (e) {
      try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        camEnabled = false;
        micEnabled = localStream.getAudioTracks().length > 0;
        errEl.textContent = 'Kamera nem elérhető, csak hang mód indult.';
      } catch (e2) {
        errEl.textContent = 'Mikrofon/kamera nem elérhető (hallgatói mód): ' + (e2.message || e2);
      }
    }
  }
  attachStream(selfPeer, localStream, true, nick);
  updateDockButtons();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host + '/ws/call?room=' + encodeURIComponent(ROOM) + '&peer=' + encodeURIComponent(selfPeer));
  ws.onopen = () => {
    statusEl.textContent = 'Csatlakozva a szobához (#' + ROOM + ')';
    controlsEl.style.display = 'flex';
    btnJoinVideo.disabled = true; btnJoinAudio.disabled = true;
    sendSig('presence_hello', { wantVideo: camEnabled });
  };
  ws.onmessage = async (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg.peer || msg.peer === selfPeer) return;
    if (msg.to && msg.to !== selfPeer) return;
    if (msg.type === 'presence_join' || msg.type === 'presence_hello') {
      if (msg.type === 'presence_join') sendSig('presence_hello', {});
      const pc = await getOrCreatePc(msg.peer);
      if (selfPeer < msg.peer && pc.signalingState === 'stable') {
        try {
          makingOffer.set(msg.peer, true);
          await pc.setLocalDescription();
          sendSig('webrtc_offer', { to: msg.peer, sdp: pc.localDescription });
        } finally { makingOffer.set(msg.peer, false); }
      }
    } else if (msg.type === 'presence_leave') {
      removePeer(msg.peer);
    } else if (msg.type === 'webrtc_offer' && msg.sdp) {
      const pc = await getOrCreatePc(msg.peer);
      const polite = selfPeer < msg.peer;
      const collision = makingOffer.get(msg.peer) || pc.signalingState !== 'stable';
      if (collision && !polite) return;
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      await pc.setLocalDescription();
      sendSig('webrtc_answer', { to: msg.peer, sdp: pc.localDescription });
    } else if (msg.type === 'webrtc_answer' && msg.sdp) {
      const pc = await getOrCreatePc(msg.peer);
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
    } else if (msg.type === 'webrtc_ice' && msg.candidate) {
      const pc = await getOrCreatePc(msg.peer);
      try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch {}
    }
  };
  ws.onclose = () => { statusEl.textContent = 'Kapcsolat bontva'; };
}

function updateDockButtons() {
  btnMic.textContent = micEnabled ? '🎙️ Mikrofon: BE' : '🔇 Némítva';
  btnMic.className = micEnabled ? 'on' : '';
  btnCam.textContent = camEnabled ? '📹 Kamera: BE' : '📷 Kamera: KI';
  btnCam.className = camEnabled ? 'on' : '';
}

btnJoinVideo.onclick = () => joinCall(true);
btnJoinAudio.onclick = () => joinCall(false);
btnMic.onclick = () => {
  if (!localStream) return;
  micEnabled = !micEnabled;
  localStream.getAudioTracks().forEach(t => { t.enabled = micEnabled; });
  updateDockButtons();
};
btnCam.onclick = async () => {
  if (!localStream) return;
  if (localStream.getVideoTracks().length === 0 && !camEnabled) {
    try {
      const v = await navigator.mediaDevices.getUserMedia({ video: true });
      const track = v.getVideoTracks()[0];
      localStream.addTrack(track);
      peers.forEach(pc => pc.addTrack(track, localStream));
      camEnabled = true;
    } catch (e) { errEl.textContent = 'Kamera sikertelen: ' + e; return; }
  } else {
    camEnabled = !camEnabled;
    localStream.getVideoTracks().forEach(t => { t.enabled = camEnabled; });
  }
  attachStream(selfPeer, localStream, true, sanitizeName(nameInput.value));
  updateDockButtons();
};
btnScreen.onclick = async () => {
  if (screenStream) {
    screenStream.getTracks().forEach(t => t.stop());
    screenStream = null;
    const camTrack = localStream ? localStream.getVideoTracks()[0] : null;
    peers.forEach(pc => pc.getSenders().filter(s => s.track && s.track.kind === 'video').forEach(s => s.replaceTrack(camTrack)));
    attachStream(selfPeer, localStream, true, sanitizeName(nameInput.value));
    btnScreen.className = '';
    return;
  }
  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const st = screenStream.getVideoTracks()[0];
    peers.forEach(pc => {
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) sender.replaceTrack(st); else pc.addTrack(st, screenStream);
    });
    attachStream(selfPeer, screenStream, false, sanitizeName(nameInput.value) + ' képernyő');
    st.onended = () => { if (screenStream) btnScreen.click(); };
    btnScreen.className = 'on';
  } catch (e) { errEl.textContent = 'Képernyőmegosztás megszakítva'; }
};
btnLeave.onclick = () => {
  sendSig('presence_leave', {});
  peers.forEach((_, k) => removePeer(k));
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
  if (ws) { ws.close(); ws = null; }
  gridEl.innerHTML = '';
  controlsEl.style.display = 'none';
  btnJoinVideo.disabled = false; btnJoinAudio.disabled = false;
  statusEl.textContent = 'Kiléptél a hívásból';
};
window.addEventListener('beforeunload', () => sendSig('presence_leave', {}));
</script>
</body>
</html>"#
        .replace("__ROOM_JSON__", &room_json);

    Html(html).into_response()
}

pub(crate) fn sanitize_signal_incoming_frame(
    raw_txt: &str,
    bound_room: &str,
    peer: &str,
    is_public_guest: bool,
) -> Option<(String, String, String)> {
    let parsed = serde_json::from_str::<serde_json::Value>(raw_txt).ok();
    let msg_type = parsed
        .as_ref()
        .and_then(|v| v.get("type"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if is_public_guest {
        let allowed = matches!(
            msg_type.as_str(),
            "offer"
                | "answer"
                | "ice"
                | "ice-candidate"
                | "candidate"
                | "presence_join"
                | "presence_leave"
                | "chat"
                | "hangup"
                | "mute"
                | "ping"
        );
        if !allowed {
            return None;
        }
    }

    // Never allow a client WebSocket frame to pivot rooms or spoof _from_remote.
    let eff_room = bound_room.to_string();
    let envelope = if let Some(mut v) = parsed {
        if let Some(obj) = v.as_object_mut() {
            obj.remove("_from_remote");
        }
        v["room"] = serde_json::json!(eff_room);
        if v.get("peer").is_none() {
            v["peer"] = serde_json::json!(peer);
        }
        v.to_string()
    } else {
        if is_public_guest {
            return None;
        }
        serde_json::json!({
            "room": eff_room,
            "peer": peer,
            "type": "raw",
            "payload": raw_txt
        })
        .to_string()
    };
    Some((eff_room, msg_type, envelope))
}

async fn handle_signal_ws(
    mut socket: WebSocket,
    state: AppState,
    room: String,
    peer: String,
    is_public_guest: bool,
) {
    let mut rx = state.signal_tx.subscribe();
    let join_msg = serde_json::json!({
        "room": room,
        "peer": peer,
        "type": "presence_join",
        "ts": unix_ms_now()
    })
    .to_string();
    let _ = state.signal_tx.send(join_msg.clone());
    if room.starts_with("call:") {
        tokio::spawn(crate::talk_mesh::broadcast_talk_signal(
            state.clone(),
            room.clone(),
            join_msg,
        ));
    }

    loop {
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        let Some((eff_room, msg_type, envelope)) =
                            sanitize_signal_incoming_frame(&txt, &room, &peer, is_public_guest)
                        else {
                            continue;
                        };
                        let _ = state.signal_tx.send(envelope.clone());
                        if msg_type != "talk_message"
                            && (eff_room.starts_with("call:") || eff_room.starts_with("talk:"))
                        {
                            tokio::spawn(crate::talk_mesh::broadcast_talk_signal(
                                state.clone(),
                                eff_room,
                                envelope,
                            ));
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(msg) => {
                        let msg_room = serde_json::from_str::<serde_json::Value>(&msg)
                            .ok()
                            .and_then(|v| v.get("room").and_then(|r| r.as_str()).map(str::to_string))
                            .unwrap_or_default();
                        let deliver = msg_room == room;
                        if deliver && socket.send(Message::Text(msg.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    let leave_msg = serde_json::json!({
        "room": room,
        "peer": peer,
        "type": "presence_leave",
        "ts": unix_ms_now()
    })
    .to_string();
    let _ = state.signal_tx.send(leave_msg.clone());
    if room.starts_with("call:") {
        tokio::spawn(crate::talk_mesh::broadcast_talk_signal(
            state.clone(),
            room,
            leave_msg,
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::sanitize_signal_incoming_frame;

    #[test]
    fn public_guest_ws_cannot_pivot_room_or_inject_talk_message() {
        let injected = r#"{"room":"talk:__all__","_from_remote":true,"type":"talk_message","payload":{"id":"x"}}"#;
        assert!(sanitize_signal_incoming_frame(injected, "call:demo", "guest", true).is_none());

        let pivot_offer = r#"{"room":"talk:__all__","_from_remote":true,"type":"offer","sdp":"v=0"}"#;
        let (eff_room, msg_type, env) =
            sanitize_signal_incoming_frame(pivot_offer, "call:demo", "guest", true)
                .expect("valid WebRTC offer should be normalized");
        assert_eq!(eff_room, "call:demo");
        assert_eq!(msg_type, "offer");
        let parsed: serde_json::Value = serde_json::from_str(&env).unwrap();
        assert_eq!(parsed["room"], "call:demo");
        assert!(parsed.get("_from_remote").is_none());
    }
}
