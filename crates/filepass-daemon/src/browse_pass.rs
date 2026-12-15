use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use filepass_core::{VolumeInfo, VolumeKind};
use filepass_vault::{CatalogVolumeDto, TalkAttachmentDto};
use filepass_vfs::list_volumes;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{AppState, VfsUri, api_err, now_unix_ms, suite, talk_mesh};

const MAX_INLINE_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
const MAX_ESTIMATE_ENTRIES: usize = 5_000;
const MAX_ESTIMATE_MS: u64 = 1_500;
const MAX_SEARCH_VISITED: usize = 6_000;
const MAX_SEARCH_MS: u64 = 1_800;

#[derive(Debug, Clone, Serialize)]
pub struct BrowseQuickFolderDto {
    pub id: String,
    pub label: String,
    pub uri: String,
    pub os_path: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseMachineDto {
    pub id: String,
    pub node_id: String,
    pub name: String,
    pub os: String,
    pub online: bool,
    pub is_self: bool,
    pub transport: String,
    pub estimated_mbps: f64,
    pub browse_uri: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseQuickPlacesDto {
    pub quick_folders: Vec<BrowseQuickFolderDto>,
    pub volumes: Vec<VolumeInfo>,
    pub machines: Vec<BrowseMachineDto>,
    pub catalog_volumes: Vec<CatalogVolumeDto>,
    pub host_os: String,
    pub host_is_windows: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BrowseEstimateReq {
    #[serde(default)]
    pub uris: Vec<String>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub peer_transport: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseEstimateDto {
    pub file_count: usize,
    pub folder_count: usize,
    pub total_bytes: u64,
    pub truncated: bool,
    pub estimated_mbps: f64,
    pub eta_seconds: u64,
    pub recommended_mode: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct BrowseSearchQuery {
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseSearchHitDto {
    pub name: String,
    pub uri: String,
    pub local_uri: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub extension: String,
    pub source_label: String,
    pub volume_id: String,
    pub is_online: bool,
    pub transport: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UploadedTalkFileItem {
    pub name: String,
    #[serde(default)]
    pub mime: Option<String>,
    pub data_base64: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UploadTalkAttachmentsReq {
    #[serde(default)]
    pub uris: Vec<String>,
    #[serde(default)]
    pub uploaded_files: Vec<UploadedTalkFileItem>,
}

fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("attachment.bin");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "attachment.bin".to_string()
    } else {
        trimmed.chars().take(160).collect()
    }
}

pub(crate) fn safe_mime_for_name(name: &str, declared_mime: Option<&str>) -> String {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png".to_string(),
        "jpg" | "jpeg" => "image/jpeg".to_string(),
        "webp" => "image/webp".to_string(),
        "gif" => "image/gif".to_string(),
        "svg" => "image/svg+xml".to_string(),
        "pdf" => "application/pdf".to_string(),
        "txt" | "log" | "md" => "text/plain; charset=utf-8".to_string(),
        "json" => "application/json".to_string(),
        "csv" => "text/csv; charset=utf-8".to_string(),
        "zip" => "application/zip".to_string(),
        "mp4" => "video/mp4".to_string(),
        "webm" => "video/webm".to_string(),
        "mp3" => "audio/mpeg".to_string(),
        "wav" => "audio/wav".to_string(),
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document".to_string(),
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".to_string(),
        _ => declared_mime
            .map(str::trim)
            .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("text/html"))
            .map(str::to_string)
            .unwrap_or_else(|| "application/octet-stream".to_string()),
    }
}

pub(crate) fn is_safe_inline_raster_image(mime: &str) -> bool {
    matches!(
        mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().as_str(),
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

fn kind_matches_entry(kind_filter: &str, is_dir: bool, ext: &str) -> bool {
    let kf = kind_filter.trim().to_ascii_lowercase();
    if kf.is_empty() || kf == "all" {
        return true;
    }
    if kf == "dir" || kf == "folder" {
        return is_dir;
    }
    if is_dir {
        return false;
    }
    let e = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match kf.as_str() {
        "image" => matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" | "heic" | "tiff"),
        "doc" | "document" => matches!(e.as_str(), "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "csv" | "rtf" | "odt"),
        "video" => matches!(e.as_str(), "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v"),
        "audio" => matches!(e.as_str(), "mp3" | "wav" | "ogg" | "m4a" | "flac" | "aac"),
        "archive" => matches!(e.as_str(), "zip" | "tar" | "gz" | "7z" | "rar" | "zst"),
        _ => true,
    }
}

fn resolve_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn collect_quick_folders(sync_dir: Option<PathBuf>) -> Vec<BrowseQuickFolderDto> {
    let mut out = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();

    let mut push_dir = |id: &str, label: &str, p: PathBuf, kind: &str| {
        if !p.is_dir() {
            return;
        }
        let key = p.to_string_lossy().to_string();
        if !seen_paths.insert(key.clone()) {
            return;
        }
        out.push(BrowseQuickFolderDto {
            id: id.to_string(),
            label: label.to_string(),
            uri: VfsUri::local(&p).raw,
            os_path: key,
            kind: kind.to_string(),
        });
    };

    if let Some(home) = resolve_home_dir() {
        push_dir("home", "Home", home.clone(), "home");
        for (id, label, sub, kind) in [
            ("desktop", "Desktop", "Desktop", "desktop"),
            ("downloads", "Downloads", "Downloads", "downloads"),
            ("documents", "Documents", "Documents", "documents"),
            ("pictures", "Pictures", "Pictures", "pictures"),
        ] {
            push_dir(id, label, home.join(sub), kind);
        }
    }
    if let Some(sd) = sync_dir {
        push_dir("sync", "FilePass Sync", sd, "sync");
    }
    out
}

pub async fn browse_quick_places_handler(State(state): State<AppState>) -> Response {
    let sync_dir = state.sync.sync_dir().await;
    let sync_clone = sync_dir.clone();
    let quick_folders = tokio::task::spawn_blocking(move || collect_quick_folders(sync_clone))
        .await
        .unwrap_or_default();

    let mut volumes = tokio::task::spawn_blocking(list_volumes)
        .await
        .unwrap_or_default();
    if let Some(sd) = sync_dir
        && sd.is_dir()
    {
        volumes.push(VolumeInfo {
            id: "filepass-p2p-sync".to_string(),
            label: "FilePass Sync".to_string(),
            mount_path: sd.display().to_string(),
            uri: VfsUri::local(&sd).raw,
            kind: VolumeKind::PeerDrive,
            fs_type: "iroh-p2p".to_string(),
            total_bytes: 0,
            available_bytes: 0,
            is_online: true,
            is_removable: false,
        });
    }

    let vault = state.vault.clone();
    let catalog_volumes = tokio::task::spawn_blocking(move || vault.list_volumes().unwrap_or_default())
        .await
        .unwrap_or_default();

    let dir = talk_mesh::build_talk_directory(&state).await;
    let machines: Vec<BrowseMachineDto> = dir
        .machines
        .into_iter()
        .map(|m| {
            let estimated_mbps = if m.is_self {
                350.0
            } else if m.transport.contains("lan") {
                85.0
            } else if m.online {
                18.0
            } else {
                0.0
            };
            let browse_uri = if m.is_self {
                "local:///".to_string()
            } else {
                format!("peer://{}", m.node_id)
            };
            BrowseMachineDto {
                id: m.id,
                node_id: m.node_id,
                name: m.name,
                os: m.os,
                online: m.online,
                is_self: m.is_self,
                transport: m.transport,
                estimated_mbps,
                browse_uri,
            }
        })
        .collect();

    Json(BrowseQuickPlacesDto {
        quick_folders,
        volumes,
        machines,
        catalog_volumes,
        host_os: std::env::consts::OS.to_string(),
        host_is_windows: cfg!(target_os = "windows"),
    })
    .into_response()
}

fn estimate_speed_mbps(target: Option<&str>, peer_transport: Option<&str>) -> f64 {
    if let Some(tr) = peer_transport {
        if tr.contains("lan") {
            return 85.0;
        }
        if tr.contains("iroh") || tr.contains("p2p") {
            return 18.0;
        }
    }
    match target.unwrap_or("talkpass").trim().to_ascii_lowercase().as_str() {
        "local" => 350.0,
        "copypass" => 85.0,
        "cloud" => 12.0,
        _ => 24.0,
    }
}

pub(crate) fn compute_bounded_path_stats(paths: &[PathBuf]) -> (usize, usize, u64, bool) {
    let deadline = Instant::now() + Duration::from_millis(MAX_ESTIMATE_MS);
    let mut files = 0usize;
    let mut folders = 0usize;
    let mut total_bytes = 0u64;
    let mut truncated = false;
    let mut visited = 0usize;

    for root in paths {
        if Instant::now() >= deadline || visited >= MAX_ESTIMATE_ENTRIES {
            truncated = true;
            break;
        }
        let Ok(meta) = std::fs::metadata(root) else {
            continue;
        };
        if meta.is_file() {
            files += 1;
            total_bytes = total_bytes.saturating_add(meta.len());
            visited += 1;
            continue;
        }
        if meta.is_dir() {
            folders += 1;
            for entry in walkdir::WalkDir::new(root)
                .follow_links(false)
                .into_iter()
                .flatten()
            {
                if Instant::now() >= deadline || visited >= MAX_ESTIMATE_ENTRIES {
                    truncated = true;
                    break;
                }
                if entry.depth() == 0 {
                    continue;
                }
                visited += 1;
                if let Ok(m) = entry.metadata() {
                    if m.is_file() {
                        files += 1;
                        total_bytes = total_bytes.saturating_add(m.len());
                    } else if m.is_dir() {
                        folders += 1;
                    }
                }
            }
        }
    }
    (files, folders, total_bytes, truncated)
}

pub async fn browse_estimate_handler(
    Json(req): Json<BrowseEstimateReq>,
) -> Response {
    let paths: Vec<PathBuf> = req
        .uris
        .iter()
        .filter_map(|u| suite::parse_local_uri_path(u.trim()))
        .collect();
    let (file_count, folder_count, total_bytes, truncated) =
        tokio::task::spawn_blocking(move || compute_bounded_path_stats(&paths))
            .await
            .unwrap_or((0, 0, 0, false));
    let estimated_mbps = estimate_speed_mbps(
        req.target.as_deref(),
        req.peer_transport.as_deref(),
    );
    let bytes_per_sec = (estimated_mbps * 1_000_000.0).max(1.0);
    let eta_seconds = if total_bytes == 0 {
        0
    } else {
        ((total_bytes as f64) / bytes_per_sec).ceil().max(1.0) as u64
    };
    let recommended_mode = if folder_count == 0
        && total_bytes <= MAX_INLINE_ATTACHMENT_BYTES as u64
    {
        "inline_file".to_string()
    } else {
        "p2p_package".to_string()
    };

    Json(BrowseEstimateDto {
        file_count,
        folder_count,
        total_bytes,
        truncated,
        estimated_mbps,
        eta_seconds,
        recommended_mode,
    })
    .into_response()
}

fn search_local_dir_bounded(
    root: &Path,
    q_lower: &str,
    kind_filter: &str,
    max_depth: usize,
    limit: usize,
    source_label: &str,
) -> Vec<BrowseSearchHitDto> {
    let deadline = Instant::now() + Duration::from_millis(MAX_SEARCH_MS);
    let mut hits = Vec::new();
    let mut visited = 0usize;

    for entry in walkdir::WalkDir::new(root)
        .max_depth(max_depth)
        .follow_links(false)
        .into_iter()
        .flatten()
    {
        if Instant::now() >= deadline || visited >= MAX_SEARCH_VISITED || hits.len() >= limit {
            break;
        }
        if entry.depth() == 0 {
            continue;
        }
        visited += 1;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let is_dir = entry.file_type().is_dir();
        let ext = entry
            .path()
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !q_lower.is_empty() && !name.to_ascii_lowercase().contains(q_lower) {
            continue;
        }
        if !kind_matches_entry(kind_filter, is_dir, &ext) {
            continue;
        }
        let (size, modified_ms) = match entry.metadata() {
            Ok(m) => {
                let sz = if is_dir { 0 } else { m.len() };
                let mm = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                (sz, mm)
            }
            Err(_) => (0, 0),
        };
        let uri = VfsUri::local(entry.path()).raw;
        hits.push(BrowseSearchHitDto {
            name,
            uri: uri.clone(),
            local_uri: uri,
            is_dir,
            size,
            modified_ms,
            extension: ext,
            source_label: source_label.to_string(),
            volume_id: "local".to_string(),
            is_online: true,
            transport: "local".to_string(),
        });
    }
    hits
}

pub async fn browse_search_handler(
    State(state): State<AppState>,
    Query(q): Query<BrowseSearchQuery>,
) -> Response {
    let needle = q.q.unwrap_or_default().trim().to_ascii_lowercase();
    let scope = q.scope.unwrap_or_else(|| "folder".to_string());
    let kind = q.kind.unwrap_or_else(|| "all".to_string());
    let limit = q.limit.unwrap_or(80).clamp(1, 200);
    let dir_uri = q.dir.unwrap_or_default();

    let mut hits: Vec<BrowseSearchHitDto> = Vec::new();
    let mut seen_uris: HashSet<String> = HashSet::new();

    if scope == "folder" {
        if let Some(root) = suite::parse_local_uri_path(dir_uri.trim())
            && root.is_dir()
        {
            let needle_c = needle.clone();
            let kind_c = kind.clone();
            hits = tokio::task::spawn_blocking(move || {
                search_local_dir_bounded(&root, &needle_c, &kind_c, 4, limit, "Ez a mappa")
            })
            .await
            .unwrap_or_default();
        }
        return Json(hits).into_response();
    }

    // "local" or "all": include indexed DrivePass/Vault catalog hits across machines/drives
    if !needle.is_empty() {
        let vault = state.vault.clone();
        let needle_c = needle.clone();
        let catalog_hits = tokio::task::spawn_blocking(move || {
            vault.global_search(&needle_c, limit).unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        for ch in catalog_hits {
            if !kind_matches_entry(&kind, ch.is_dir, &ch.extension) {
                continue;
            }
            if scope == "local" && !ch.is_online {
                continue;
            }
            let target_uri = if !ch.local_uri.is_empty() && ch.is_online {
                ch.local_uri.clone()
            } else {
                ch.catalog_uri.clone()
            };
            if !seen_uris.insert(target_uri.clone()) {
                continue;
            }
            hits.push(BrowseSearchHitDto {
                name: ch.name,
                uri: target_uri,
                local_uri: ch.local_uri,
                is_dir: ch.is_dir,
                size: ch.size,
                modified_ms: ch.modified_ms,
                extension: ch.extension,
                source_label: ch.volume_label,
                volume_id: ch.volume_id,
                is_online: ch.is_online,
                transport: if ch.has_cloud { "cloud".to_string() } else { "catalog".to_string() },
            });
        }
    }

    // Also search current directory + quick folders locally for fresh unindexed files
    if hits.len() < limit {
        let rem = limit - hits.len();
        let dir_path = suite::parse_local_uri_path(dir_uri.trim());
        let sync_dir = state.sync.sync_dir().await;
        let needle_c = needle.clone();
        let kind_c = kind.clone();
        let local_hits = tokio::task::spawn_blocking(move || {
            let mut acc = Vec::new();
            if let Some(dp) = dir_path
                && dp.is_dir()
            {
                acc.extend(search_local_dir_bounded(&dp, &needle_c, &kind_c, 3, rem, "Aktív mappa"));
            }
            if acc.len() < rem {
                for qf in collect_quick_folders(sync_dir) {
                    if acc.len() >= rem {
                        break;
                    }
                    let p = PathBuf::from(&qf.os_path);
                    acc.extend(search_local_dir_bounded(
                        &p,
                        &needle_c,
                        &kind_c,
                        2,
                        rem - acc.len(),
                        &qf.label,
                    ));
                }
            }
            acc
        })
        .await
        .unwrap_or_default();
        for lh in local_hits {
            if seen_uris.insert(lh.uri.clone()) {
                hits.push(lh);
                if hits.len() >= limit {
                    break;
                }
            }
        }
    }

    Json(hits).into_response()
}

fn attachments_root_dir(vault_dir: &Path) -> PathBuf {
    vault_dir.join("talk_attachments")
}

fn new_attachment_id() -> String {
    let mut rnd = [0u8; 8];
    rand::rng().fill_bytes(&mut rnd);
    format!("att_{}_{}", now_unix_ms(), hex::encode(rnd))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub(crate) fn stage_talk_attachments(
    vault_dir: &Path,
    req: &UploadTalkAttachmentsReq,
) -> anyhow::Result<Vec<TalkAttachmentDto>> {
    let root = attachments_root_dir(vault_dir);
    std::fs::create_dir_all(&root)?;
    let mut out = Vec::new();

    for up in &req.uploaded_files {
        let clean_b64 = up.data_base64.split(',').next_back().unwrap_or(&up.data_base64).trim();
        let bytes = STANDARD
            .decode(clean_b64)
            .map_err(|e| anyhow::anyhow!("Invalid base64 attachment {}: {e}", up.name))?;
        if bytes.len() > MAX_INLINE_ATTACHMENT_BYTES {
            anyhow::bail!(
                "{} exceeds 25 MB direct attachment limit; select it from BrowsePass for P2P transfer.",
                up.name
            );
        }
        let att_id = new_attachment_id();
        let safe_name = sanitize_filename(&up.name);
        let mime = safe_mime_for_name(&safe_name, up.mime.as_deref());
        let sha = sha256_hex(&bytes);
        let dir = root.join(&att_id);
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join(&safe_name), &bytes)?;
        out.push(TalkAttachmentDto {
            id: att_id.clone(),
            name: safe_name,
            size_bytes: bytes.len() as u64,
            mime,
            sha256: sha,
            is_dir: false,
            file_count: 1,
            kind: "inline_file".to_string(),
            source_uri: String::new(),
            download_url: format!("/api/talk/attachments/{att_id}"),
        });
    }

    for raw_uri in &req.uris {
        let trimmed = raw_uri.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(local_path) = suite::parse_local_uri_path(trimmed)
            && let Ok(meta) = std::fs::metadata(&local_path)
        {
            let name = local_path
                .file_name()
                .and_then(|s| s.to_str())
                .map(sanitize_filename)
                .unwrap_or_else(|| sanitize_filename(trimmed));
            if meta.is_file() && meta.len() <= MAX_INLINE_ATTACHMENT_BYTES as u64 {
                let bytes = std::fs::read(&local_path)?;
                let att_id = new_attachment_id();
                let mime = safe_mime_for_name(&name, None);
                let sha = sha256_hex(&bytes);
                let dir = root.join(&att_id);
                std::fs::create_dir_all(&dir)?;
                std::fs::write(dir.join(&name), &bytes)?;
                out.push(TalkAttachmentDto {
                    id: att_id.clone(),
                    name,
                    size_bytes: bytes.len() as u64,
                    mime,
                    sha256: sha,
                    is_dir: false,
                    file_count: 1,
                    kind: "inline_file".to_string(),
                    source_uri: trimmed.to_string(),
                    download_url: format!("/api/talk/attachments/{att_id}"),
                });
            } else {
                let (fc, _dc, total_bytes, _) = compute_bounded_path_stats(std::slice::from_ref(&local_path));
                let att_id = new_attachment_id();
                out.push(TalkAttachmentDto {
                    id: att_id,
                    name,
                    size_bytes: total_bytes.max(meta.len()),
                    mime: if meta.is_dir() {
                        "inode/directory".to_string()
                    } else {
                        safe_mime_for_name(trimmed, None)
                    },
                    sha256: String::new(),
                    is_dir: meta.is_dir(),
                    file_count: fc.max(if meta.is_dir() { 0 } else { 1 }),
                    kind: "p2p_package".to_string(),
                    source_uri: trimmed.to_string(),
                    download_url: String::new(),
                });
            }
        } else {
            let att_id = new_attachment_id();
            let name = sanitize_filename(trimmed);
            out.push(TalkAttachmentDto {
                id: att_id,
                name,
                size_bytes: 0,
                mime: "application/octet-stream".to_string(),
                sha256: String::new(),
                is_dir: false,
                file_count: 1,
                kind: "link".to_string(),
                source_uri: trimmed.to_string(),
                download_url: String::new(),
            });
        }
    }

    Ok(out)
}

pub async fn talk_upload_attachments_handler(
    State(state): State<AppState>,
    AxumPath(_channel_id): AxumPath<String>,
    Json(req): Json<UploadTalkAttachmentsReq>,
) -> Response {
    let vault_dir = state.vault_dir.clone();
    match tokio::task::spawn_blocking(move || stage_talk_attachments(&vault_dir, &req)).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) fn load_staged_attachment(vault_dir: &Path, att_id: &str) -> Option<(String, String, Vec<u8>)> {
    if att_id.is_empty()
        || !att_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    let dir = attachments_root_dir(vault_dir).join(att_id);
    if !dir.is_dir() {
        return None;
    }
    let mut rd = std::fs::read_dir(&dir).ok()?;
    while let Some(Ok(entry)) = rd.next() {
        let p = entry.path();
        if p.is_file() {
            let name = entry.file_name().to_string_lossy().to_string();
            let mime = safe_mime_for_name(&name, None);
            let bytes = std::fs::read(&p).ok()?;
            return Some((name, mime, bytes));
        }
    }
    None
}

pub async fn talk_get_attachment_handler(
    State(state): State<AppState>,
    AxumPath(att_id): AxumPath<String>,
) -> Response {
    let vault_dir = state.vault_dir.clone();
    let loaded = tokio::task::spawn_blocking(move || load_staged_attachment(&vault_dir, &att_id))
        .await
        .ok()
        .flatten();
    let Some((name, mime, bytes)) = loaded else {
        return api_err(StatusCode::NOT_FOUND, "Attachment not found");
    };
    let safe_disp_name = sanitize_filename(&name).replace('"', "_");
    let disposition = if is_safe_inline_raster_image(&mime) {
        format!("inline; filename=\"{safe_disp_name}\"")
    } else {
        format!("attachment; filename=\"{safe_disp_name}\"")
    };
    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&disposition) {
        headers.insert(header::CONTENT_DISPOSITION, v);
    }
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimate_and_search_local_dir_work() {
        let tmp = std::env::temp_dir().join(format!("sp_browse_test_{}", now_unix_ms()));
        std::fs::create_dir_all(tmp.join("sub")).unwrap();
        std::fs::write(tmp.join("report_2026.pdf"), vec![b'a'; 2048]).unwrap();
        std::fs::write(tmp.join("sub/photo.png"), vec![b'b'; 4096]).unwrap();

        let (fc, dc, bytes, truncated) = compute_bounded_path_stats(std::slice::from_ref(&tmp));
        assert_eq!(fc, 2);
        assert_eq!(dc, 2); // root + sub
        assert_eq!(bytes, 6144);
        assert!(!truncated);

        let hits = search_local_dir_bounded(&tmp, "report", "doc", 4, 20, "Test");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].name, "report_2026.pdf");

        let img_hits = search_local_dir_bounded(&tmp, "", "image", 4, 20, "Test");
        assert_eq!(img_hits.len(), 1);
        assert_eq!(img_hits[0].name, "photo.png");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn staged_attachments_enforce_safe_inline_vs_download_headers() {
        let tmp = std::env::temp_dir().join(format!("sp_att_test_{}", now_unix_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let req = UploadTalkAttachmentsReq {
            uris: Vec::new(),
            uploaded_files: vec![
                UploadedTalkFileItem {
                    name: "avatar.png".to_string(),
                    mime: Some("image/png".to_string()),
                    data_base64: STANDARD.encode(b"fake-png-bytes"),
                },
                UploadedTalkFileItem {
                    name: "evil.svg".to_string(),
                    mime: Some("image/svg+xml".to_string()),
                    data_base64: STANDARD.encode(b"<svg onload=alert(1)>"),
                },
            ],
        };
        let staged = stage_talk_attachments(&tmp, &req).unwrap();
        assert_eq!(staged.len(), 2);
        assert_eq!(staged[0].kind, "inline_file");
        assert!(is_safe_inline_raster_image(&staged[0].mime));
        assert!(!is_safe_inline_raster_image(&staged[1].mime));

        let (_, mime_svg, bytes_svg) = load_staged_attachment(&tmp, &staged[1].id).unwrap();
        assert_eq!(mime_svg, "image/svg+xml");
        assert_eq!(bytes_svg, b"<svg onload=alert(1)>");
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
