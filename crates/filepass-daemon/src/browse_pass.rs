use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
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
use filepass_sync::TalkAttachmentChunkMeta;
use filepass_vault::{CatalogVolumeDto, TalkAttachmentDto, VaultManager};
use filepass_vfs::list_volumes;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    AppState, VfsUri, api_err, load_remote_mesh_drives, now_unix_ms, record_audit_event,
    resolve_drive_identity, suite, talk_mesh,
};

const MAX_INLINE_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
const MAX_PREVIEW_B64_BYTES: usize = 48 * 1024;
const MAX_P2P_ATTACHMENT_FETCH_BYTES: u64 = 256 * 1024 * 1024;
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
pub struct BrowseMachineDriveDto {
    pub id: String,
    pub label: String,
    pub uri: String,
    pub kind: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub is_online: bool,
    pub is_removable: bool,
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
    pub drives: Vec<BrowseMachineDriveDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseQuickPlacesDto {
    pub quick_folders: Vec<BrowseQuickFolderDto>,
    pub volumes: Vec<VolumeInfo>,
    pub machines: Vec<BrowseMachineDto>,
    pub catalog_volumes: Vec<CatalogVolumeDto>,
    pub host_os: String,
    pub host_is_windows: bool,
    pub default_save_uri: String,
    pub default_save_path: String,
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
    if cfg!(target_os = "android") || std::env::var_os("FILEPASS_MOBILE_HOME").is_some() {
        let internal = PathBuf::from("/storage/emulated/0");
        if internal.is_dir() {
            return Some(internal);
        }
        if let Some(mh) = std::env::var_os("FILEPASS_MOBILE_HOME").filter(|v| !v.is_empty()) {
            let p = PathBuf::from(mh);
            let _ = std::fs::create_dir_all(&p);
            return Some(p);
        }
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

pub(crate) fn resolve_default_save_dir(subdir: Option<&str>) -> PathBuf {
    let sub = subdir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.replace(['/', '\\'], "-"));

    let base = if cfg!(target_os = "android") || std::env::var_os("FILEPASS_MOBILE_HOME").is_some() {
        let android_dl = PathBuf::from("/storage/emulated/0/Download");
        if android_dl.is_dir() || std::fs::create_dir_all(&android_dl).is_ok() {
            android_dl
        } else if let Some(mh) = std::env::var_os("FILEPASS_MOBILE_HOME").filter(|v| !v.is_empty()) {
            PathBuf::from(mh).join("Downloads")
        } else {
            resolve_home_dir().unwrap_or_else(std::env::temp_dir).join("Downloads")
        }
    } else {
        let home = resolve_home_dir().unwrap_or_else(std::env::temp_dir);
        let dl = home.join("Downloads");
        if dl.is_dir() {
            dl
        } else {
            home.join("FilePass")
        }
    };

    match sub {
        Some(s) => base.join(s),
        None => base,
    }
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

    let android_storage = PathBuf::from("/storage/emulated/0");
    if cfg!(target_os = "android") || std::env::var_os("FILEPASS_MOBILE_HOME").is_some() || android_storage.is_dir() {
        if android_storage.is_dir() {
            push_dir("home", "Belső tárhely", android_storage.clone(), "home");
            for (id, label, sub, kind) in [
                ("downloads", "Letöltések", "Download", "downloads"),
                ("documents", "Dokumentumok", "Documents", "documents"),
                ("dcim", "Fotók (DCIM)", "DCIM", "pictures"),
                ("pictures", "Képek", "Pictures", "pictures"),
            ] {
                push_dir(id, label, android_storage.join(sub), kind);
            }
        }
        if let Some(mh) = std::env::var_os("FILEPASS_MOBILE_HOME").filter(|v| !v.is_empty()) {
            let p = PathBuf::from(mh);
            let _ = std::fs::create_dir_all(&p);
            push_dir("mobile_home", "SkillPass mappa", p, "home");
        }
    }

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
    static QUICK_PLACES_CACHE: std::sync::Mutex<Option<(Instant, BrowseQuickPlacesDto)>> =
        std::sync::Mutex::new(None);
    if let Ok(guard) = QUICK_PLACES_CACHE.lock()
        && let Some((ts, ref cached)) = *guard
        && ts.elapsed() < Duration::from_secs(15)
    {
        return Json(cached.clone()).into_response();
    }

    let sync_dir = state.sync.sync_dir().await;
    let sync_clone = sync_dir.clone();
    let vault = state.vault.clone();
    let state_for_id = state.clone();
    let state_for_dir = state.clone();

    let (quick_folders, volumes_res, catalog_volumes, (self_dev, self_sub, _self_label, mesh_sync_dir, online_peer_names), dir) = tokio::join!(
        async move {
            tokio::task::spawn_blocking(move || collect_quick_folders(sync_clone))
                .await
                .unwrap_or_default()
        },
        async move {
            tokio::task::spawn_blocking(list_volumes)
                .await
                .unwrap_or_default()
        },
        async move {
            tokio::task::spawn_blocking(move || vault.list_volumes().unwrap_or_default())
                .await
                .unwrap_or_default()
        },
        resolve_drive_identity(&state_for_id),
        talk_mesh::build_talk_directory(&state_for_dir),
    );

    let mut volumes = volumes_res;
    if let Some(sd) = &sync_dir
        && sd.is_dir()
    {
        volumes.push(VolumeInfo {
            id: "filepass-p2p-sync".to_string(),
            label: "FilePass Sync".to_string(),
            mount_path: sd.display().to_string(),
            uri: VfsUri::local(sd).raw,
            kind: VolumeKind::PeerDrive,
            fs_type: "iroh-p2p".to_string(),
            total_bytes: 0,
            available_bytes: 0,
            is_online: true,
            is_removable: false,
        });
    }

    let remote_mesh_drives = tokio::task::spawn_blocking(move || {
        load_remote_mesh_drives(&mesh_sync_dir, &self_dev, &self_sub, &online_peer_names)
    })
    .await
    .unwrap_or_default();

    let self_drives: Vec<BrowseMachineDriveDto> = volumes
        .iter()
        .map(|v| BrowseMachineDriveDto {
            id: v.id.clone(),
            label: v.label.clone(),
            uri: v.uri.clone(),
            kind: if v.is_removable {
                "removable".to_string()
            } else if v.kind == VolumeKind::CloudDrive {
                "cloud".to_string()
            } else if v.kind == VolumeKind::PeerDrive {
                "sync".to_string()
            } else {
                "local".to_string()
            },
            total_bytes: v.total_bytes,
            available_bytes: v.available_bytes,
            is_online: v.is_online,
            is_removable: v.is_removable,
        })
        .collect();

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
            let drives = if m.is_self {
                self_drives.clone()
            } else {
                let mut matched: Vec<BrowseMachineDriveDto> = Vec::new();
                let mut seen_ids = HashSet::new();
                for (_doc, rd) in &remote_mesh_drives {
                    if rd.last_device_name.eq_ignore_ascii_case(&m.name)
                        && seen_ids.insert(rd.id.clone())
                    {
                        let disp = if rd.custom_name.trim().is_empty() {
                            rd.label.clone()
                        } else {
                            rd.custom_name.clone()
                        };
                        matched.push(BrowseMachineDriveDto {
                            id: rd.id.clone(),
                            label: disp,
                            uri: format!("catalog://{}/", rd.id),
                            kind: if rd.is_removable {
                                "removable".to_string()
                            } else {
                                "catalog".to_string()
                            },
                            total_bytes: rd.total_bytes,
                            available_bytes: rd.available_bytes,
                            is_online: rd.is_online,
                            is_removable: rd.is_removable,
                        });
                    }
                }
                matched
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
                drives,
            }
        })
        .collect();

    let default_save = resolve_default_save_dir(None);
    let dto = BrowseQuickPlacesDto {
        quick_folders,
        volumes,
        machines,
        catalog_volumes,
        host_os: std::env::consts::OS.to_string(),
        host_is_windows: cfg!(target_os = "windows"),
        default_save_uri: VfsUri::local(&default_save).raw,
        default_save_path: default_save.to_string_lossy().to_string(),
    };
    if let Ok(mut guard) = QUICK_PLACES_CACHE.lock() {
        *guard = Some((Instant::now(), dto.clone()));
    }
    Json(dto).into_response()
}

#[derive(Debug, Deserialize)]
pub struct BrowseThumbQuery {
    pub uri: String,
}

fn is_thumb_image_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg"
    )
}

pub async fn browse_thumb_handler(Query(q): Query<BrowseThumbQuery>) -> Response {
    const MAX_THUMB_BYTES: u64 = 12 * 1024 * 1024;
    let uri = q.uri.trim().to_string();
    let Some(path) = suite::parse_local_uri_path(&uri) else {
        return api_err(StatusCode::BAD_REQUEST, "Only local image URIs supported for thumbnails");
    };
    if !is_thumb_image_path(&path) {
        return api_err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Not a supported image extension");
    }
    let meta = match std::fs::metadata(&path) {
        Ok(m) if m.is_file() => m,
        _ => return api_err(StatusCode::NOT_FOUND, "Image not found"),
    };
    if meta.len() > MAX_THUMB_BYTES {
        return api_err(StatusCode::PAYLOAD_TOO_LARGE, "Image exceeds 12 MB thumbnail limit");
    }
    let mime = safe_mime_for_name(
        path.file_name().and_then(|s| s.to_str()).unwrap_or("thumb.png"),
        None,
    );
    let read_res = tokio::task::spawn_blocking(move || std::fs::read(&path)).await;
    match read_res {
        Ok(Ok(bytes)) => {
            let mut resp = Response::new(Body::from(bytes));
            *resp.status_mut() = StatusCode::OK;
            let hdrs = resp.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&mime) {
                hdrs.insert(header::CONTENT_TYPE, v);
            }
            hdrs.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            hdrs.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=300"),
            );
            resp
        }
        _ => api_err(StatusCode::NOT_FOUND, "Failed to read image"),
    }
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
    origin_device_id: &str,
    origin_node_id: &str,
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
        let inline_preview_b64 = if is_safe_inline_raster_image(&mime) && bytes.len() <= MAX_PREVIEW_B64_BYTES {
            STANDARD.encode(&bytes)
        } else {
            String::new()
        };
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
            origin_device_id: origin_device_id.to_string(),
            origin_node_id: origin_node_id.to_string(),
            inline_preview_b64,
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
                let inline_preview_b64 = if is_safe_inline_raster_image(&mime) && bytes.len() <= MAX_PREVIEW_B64_BYTES {
                    STANDARD.encode(&bytes)
                } else {
                    String::new()
                };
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
                    origin_device_id: origin_device_id.to_string(),
                    origin_node_id: origin_node_id.to_string(),
                    inline_preview_b64,
                });
            } else {
                let (fc, _dc, total_bytes, _) = compute_bounded_path_stats(std::slice::from_ref(&local_path));
                let att_id = new_attachment_id();
                let is_file = meta.is_file();
                let dl_url = if is_file {
                    format!("/api/talk/attachments/{att_id}")
                } else {
                    String::new()
                };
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
                    download_url: dl_url,
                    origin_device_id: origin_device_id.to_string(),
                    origin_node_id: origin_node_id.to_string(),
                    inline_preview_b64: String::new(),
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
                origin_device_id: origin_device_id.to_string(),
                origin_node_id: origin_node_id.to_string(),
                inline_preview_b64: String::new(),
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
    let origin_node_id = state.remote_p2p.node_id().to_string();
    let origin_device_id = origin_node_id.clone();
    match tokio::task::spawn_blocking(move || {
        stage_talk_attachments(&vault_dir, &origin_device_id, &origin_node_id, &req)
    })
    .await
    {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn is_valid_attachment_id(att_id: &str) -> bool {
    !att_id.is_empty()
        && att_id.len() <= 128
        && att_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn load_staged_attachment(vault_dir: &Path, att_id: &str) -> Option<(String, String, Vec<u8>)> {
    if !is_valid_attachment_id(att_id) {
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

fn save_cached_attachment_bytes(
    vault_dir: &Path,
    att_id: &str,
    name: &str,
    bytes: &[u8],
) -> anyhow::Result<PathBuf> {
    if !is_valid_attachment_id(att_id) {
        anyhow::bail!("Érvénytelen csatolmány azonosító.");
    }
    let safe_name = sanitize_filename(name);
    let dir = attachments_root_dir(vault_dir).join(att_id);
    std::fs::create_dir_all(&dir)?;
    let final_path = dir.join(&safe_name);
    let tmp_path = dir.join(format!(".{safe_name}.tmp.{}", now_unix_ms()));
    std::fs::write(&tmp_path, bytes)?;
    std::fs::rename(&tmp_path, &final_path)?;
    Ok(final_path)
}

pub(crate) fn read_authorized_talk_attachment_chunk(
    vault: &VaultManager,
    vault_dir: &Path,
    att_id: &str,
    offset: u64,
    max_bytes: u32,
) -> anyhow::Result<(TalkAttachmentChunkMeta, Vec<u8>)> {
    if !is_valid_attachment_id(att_id) {
        anyhow::bail!("Érvénytelen csatolmány azonosító.");
    }
    let chunk_cap = (max_bytes as usize).clamp(4096, 4 * 1024 * 1024);

    // 1. Check staged attachment directory first
    let staged_dir = attachments_root_dir(vault_dir).join(att_id);
    let mut source_file: Option<(String, String, String, PathBuf)> = None;
    if staged_dir.is_dir()
        && let Ok(mut rd) = std::fs::read_dir(&staged_dir)
    {
        while let Some(Ok(entry)) = rd.next() {
            let p = entry.path();
            let fname = entry.file_name().to_string_lossy().to_string();
            if p.is_file() && !fname.starts_with('.') {
                let mime = safe_mime_for_name(&fname, None);
                source_file = Some((fname, mime, String::new(), p));
                break;
            }
        }
    }

    // 2. Fallback: look up authorized attachment metadata from vault messages (for > 25 MB P2P packages)
    let mut expected_sha = String::new();
    if let Ok(Some((_, att))) = vault.find_talk_attachment_by_id(att_id) {
        expected_sha = att.sha256.clone();
        if source_file.is_none()
            && !att.is_dir
            && !att.source_uri.trim().is_empty()
            && let Some(local_p) = suite::parse_local_uri_path(&att.source_uri)
            && local_p.is_file()
        {
            let name = if att.name.trim().is_empty() {
                local_p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(sanitize_filename)
                    .unwrap_or_else(|| "attachment.bin".to_string())
            } else {
                sanitize_filename(&att.name)
            };
            let mime = safe_mime_for_name(&name, Some(&att.mime));
            source_file = Some((name, mime, expected_sha.clone(), local_p));
        }
    }

    let Some((name, mime, sha_hint, file_path)) = source_file else {
        anyhow::bail!("A kért TalkPass csatolmány nem érhető el ezen a gépen ({att_id}).");
    };
    let final_sha = if !sha_hint.is_empty() {
        sha_hint
    } else if !expected_sha.is_empty() {
        expected_sha
    } else if offset == 0 && std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0) <= 32 * 1024 * 1024 {
        std::fs::read(&file_path)
            .map(|b| sha256_hex(&b))
            .unwrap_or_default()
    } else {
        String::new()
    };

    let mut fh = std::fs::File::open(&file_path)?;
    let total_bytes = fh.metadata()?.len();
    if offset >= total_bytes {
        return Ok((
            TalkAttachmentChunkMeta {
                attachment_id: att_id.to_string(),
                name,
                mime,
                sha256: final_sha,
                total_bytes,
                offset,
                eof: true,
            },
            Vec::new(),
        ));
    }
    fh.seek(SeekFrom::Start(offset))?;
    let to_read = (total_bytes - offset).min(chunk_cap as u64) as usize;
    let mut buf = vec![0u8; to_read];
    fh.read_exact(&mut buf)?;
    let next_off = offset.saturating_add(to_read as u64);
    let eof = next_off >= total_bytes;
    Ok((
        TalkAttachmentChunkMeta {
            attachment_id: att_id.to_string(),
            name,
            mime,
            sha256: final_sha,
            total_bytes,
            offset,
            eof,
        },
        buf,
    ))
}

pub(crate) async fn ensure_talk_attachment_available(
    state: &AppState,
    att_id: &str,
) -> anyhow::Result<(String, String, Vec<u8>, String)> {
    if !is_valid_attachment_id(att_id) {
        anyhow::bail!("Érvénytelen csatolmány azonosító.");
    }
    let vault_dir = state.vault_dir.clone();
    let att_id_s = att_id.to_string();
    if let Some((name, mime, bytes)) = tokio::task::spawn_blocking(move || {
        load_staged_attachment(&vault_dir, &att_id_s)
    })
    .await?
    {
        let sha = sha256_hex(&bytes);
        return Ok((name, mime, bytes, sha));
    }

    // Look up originating message & local source_uri fallback (if this machine originally attached it as p2p_package)
    let vault = state.vault.clone();
    let att_lookup = att_id.to_string();
    let found = tokio::task::spawn_blocking(move || vault.find_talk_attachment_by_id(&att_lookup))
        .await??;

    if let Some((_, ref att)) = found
        && !att.is_dir
        && !att.source_uri.trim().is_empty()
        && let Some(local_p) = suite::parse_local_uri_path(&att.source_uri)
        && local_p.is_file()
        && let Ok(meta) = std::fs::metadata(&local_p)
        && meta.len() <= MAX_P2P_ATTACHMENT_FETCH_BYTES
    {
        let bytes = std::fs::read(&local_p)?;
        let sha = sha256_hex(&bytes);
        let name = if att.name.trim().is_empty() {
            local_p
                .file_name()
                .and_then(|s| s.to_str())
                .map(sanitize_filename)
                .unwrap_or_else(|| "attachment.bin".to_string())
        } else {
            sanitize_filename(&att.name)
        };
        let mime = safe_mime_for_name(&name, Some(&att.mime));
        return Ok((name, mime, bytes, sha));
    }

    // Build candidate P2P peers (origin first, then online mesh peers)
    let self_node_id = state.remote_p2p.node_id().to_string();
    let mut candidates: Vec<String> = Vec::new();
    let mut push_peer = |nid: &str| {
        let clean = nid.trim();
        if !clean.is_empty() && clean != self_node_id && !candidates.iter().any(|x| x == clean) {
            candidates.push(clean.to_string());
        }
    };
    if let Some((ref msg, ref att)) = found {
        push_peer(&att.origin_node_id);
        push_peer(&att.origin_device_id);
        push_peer(&msg.sender_device_id);
    }
    let sync_dir = state
        .sync
        .dashboard()
        .await
        .ok()
        .map(|d| PathBuf::from(d.sync_dir))
        .filter(|p| !p.as_os_str().is_empty());
    let discovered = state.remote_p2p.discover_peers(sync_dir.as_deref()).await;
    for p in discovered {
        push_peer(&p.node_id);
    }

    let expected_sha = found
        .as_ref()
        .map(|(_, a)| a.sha256.trim().to_ascii_lowercase())
        .unwrap_or_default();

    for peer_id in &candidates {
        match state
            .remote_p2p
            .fetch_talk_attachment_full(peer_id, att_id, MAX_P2P_ATTACHMENT_FETCH_BYTES)
            .await
        {
            Ok((chunk_meta, bytes)) => {
                let actual_sha = sha256_hex(&bytes);
                let meta_sha = chunk_meta.sha256.trim().to_ascii_lowercase();
                let check_sha = if !expected_sha.is_empty() {
                    expected_sha.clone()
                } else {
                    meta_sha
                };
                if !check_sha.is_empty() && actual_sha != check_sha {
                    continue;
                }
                let safe_name = sanitize_filename(&chunk_meta.name);
                let mime = safe_mime_for_name(&safe_name, Some(&chunk_meta.mime));
                let vd = state.vault_dir.clone();
                let aid = att_id.to_string();
                let nm = safe_name.clone();
                let bytes_clone = bytes.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    save_cached_attachment_bytes(&vd, &aid, &nm, &bytes_clone)
                })
                .await;
                return Ok((safe_name, mime, bytes, actual_sha));
            }
            Err(_) => continue,
        }
    }

    // Final fallback: embed small preview bytes if available on message record
    if let Some((_, att)) = found
        && !att.inline_preview_b64.trim().is_empty()
        && let Ok(bytes) = STANDARD.decode(att.inline_preview_b64.trim())
    {
        let sha = sha256_hex(&bytes);
        let safe_name = sanitize_filename(&att.name);
        let mime = safe_mime_for_name(&safe_name, Some(&att.mime));
        let vd = state.vault_dir.clone();
        let aid = att_id.to_string();
        let nm = safe_name.clone();
        let b2 = bytes.clone();
        let _ = tokio::task::spawn_blocking(move || save_cached_attachment_bytes(&vd, &aid, &nm, &b2))
            .await;
        return Ok((safe_name, mime, bytes, sha));
    }

    anyhow::bail!(
        "A fájl küldő gépe jelenleg nem elérhető P2P hálózaton — amint online lesz, automatikusan letölthető."
    )
}

pub(crate) async fn prefetch_talk_attachment_best_effort(state: &AppState, att_id: &str) -> bool {
    ensure_talk_attachment_available(state, att_id).await.is_ok()
}

#[derive(Debug, Default, Deserialize)]
pub struct TalkAttachmentGetQuery {
    #[serde(default)]
    pub download: Option<String>,
}

pub async fn talk_get_attachment_handler(
    State(state): State<AppState>,
    AxumPath(att_id): AxumPath<String>,
    Query(q): Query<TalkAttachmentGetQuery>,
) -> Response {
    let loaded = ensure_talk_attachment_available(&state, &att_id).await;
    let Ok((name, mime, bytes, _sha)) = loaded else {
        return api_err(
            StatusCode::NOT_FOUND,
            loaded.err().map(|e| format!("{e:#}")).unwrap_or_else(|| "Attachment not found".to_string()),
        );
    };
    let force_dl = matches!(q.download.as_deref(), Some("1") | Some("true") | Some("yes"));
    let safe_disp_name = sanitize_filename(&name).replace('"', "_");
    let disposition = if !force_dl && is_safe_inline_raster_image(&mime) {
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

#[derive(Debug, Default, Deserialize)]
pub struct SaveTalkAttachmentReq {
    #[serde(default)]
    pub dest_dir: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub overwrite: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub struct BrowseSaveFileReq {
    #[serde(default)]
    pub dest_dir: Option<String>,
    pub filename: String,
    #[serde(default)]
    pub content_text: Option<String>,
    #[serde(default)]
    pub content_base64: Option<String>,
    #[serde(default)]
    pub overwrite: Option<bool>,
    #[serde(default)]
    pub default_subdir: Option<String>,
}

fn write_bytes_to_target_dir(
    dest_dir: Option<&str>,
    default_subdir: Option<&str>,
    raw_filename: &str,
    bytes: &[u8],
    overwrite: bool,
) -> anyhow::Result<(PathBuf, String)> {
    let target_dir = match dest_dir.map(str::trim).filter(|s| !s.is_empty() && *s != "default") {
        Some(raw) => {
            if let Some(p) = suite::parse_local_uri_path(raw) {
                if p.is_file() {
                    p.parent().map(Path::to_path_buf).unwrap_or(p)
                } else {
                    p
                }
            } else {
                resolve_default_save_dir(default_subdir)
            }
        }
        None => resolve_default_save_dir(default_subdir),
    };

    std::fs::create_dir_all(&target_dir)?;
    let safe = sanitize_filename(raw_filename);
    let mut dest = target_dir.join(&safe);
    if !overwrite && dest.exists() {
        let stem = Path::new(&safe)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file");
        let ext = Path::new(&safe)
            .extension()
            .and_then(|s| s.to_str())
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        let mut idx = 1u32;
        while dest.exists() {
            dest = target_dir.join(format!("{stem}_{idx}{ext}"));
            idx += 1;
            if idx > 10_000 {
                dest = target_dir.join(format!("{stem}_{}{}", now_unix_ms() % 100_000, ext));
                break;
            }
        }
    }
    std::fs::write(&dest, bytes)?;
    let actual_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&safe)
        .to_string();
    Ok((dest, actual_name))
}

pub async fn talk_save_attachment_handler(
    State(state): State<AppState>,
    AxumPath(att_id): AxumPath<String>,
    req_opt: Option<Json<SaveTalkAttachmentReq>>,
) -> Response {
    let req = req_opt.map(|Json(r)| r).unwrap_or_default();
    let dest_override = req
        .dest_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let custom_name = req
        .filename
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let overwrite = req.overwrite.unwrap_or(false);

    let (name, _mime, bytes, sha) = match ensure_talk_attachment_available(&state, &att_id).await {
        Ok(res) => res,
        Err(e) => return api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
    };
    let final_raw_name = custom_name.unwrap_or(name);

    let write_res = tokio::task::spawn_blocking(move || {
        write_bytes_to_target_dir(
            dest_override.as_deref(),
            Some("SkillPass-TalkPass"),
            &final_raw_name,
            &bytes,
            overwrite,
        )
    })
    .await;

    match write_res {
        Ok(Ok((saved_path, final_name))) => {
            let path_str = saved_path.to_string_lossy().to_string();
            let local_uri = VfsUri::local(&saved_path).raw;
            let parent_uri = saved_path
                .parent()
                .map(|p| VfsUri::local(p).raw)
                .unwrap_or_else(|| local_uri.clone());
            record_audit_event(
                &state,
                "talk_attachment_saved",
                &path_str,
                serde_json::json!({ "attachment_id": att_id, "filename": final_name }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "saved_path": path_str,
                "local_uri": local_uri,
                "parent_uri": parent_uri,
                "filename": final_name,
                "sha256": sha,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn browse_save_file_handler(
    State(state): State<AppState>,
    Json(req): Json<BrowseSaveFileReq>,
) -> Response {
    const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;
    let b64_opt = req.content_base64.clone();
    let txt_opt = req.content_text.clone();
    let dest_dir = req.dest_dir.clone();
    let default_subdir = req.default_subdir.clone();
    let raw_name = req.filename.clone();
    let overwrite = req.overwrite.unwrap_or(false);

    // Decode base64 + write file off the Tokio async runtime thread for snappy UI responsiveness
    let write_res = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String, usize), (StatusCode, String)> {
        let bytes = if let Some(b64_raw) = b64_opt.as_deref() {
            let trimmed = b64_raw.trim();
            let payload = if let Some((_hdr, rest)) = trimmed.split_once(";base64,") {
                rest
            } else {
                trimmed
            };
            STANDARD
                .decode(payload)
                .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid base64 payload: {e}")))?
        } else if let Some(txt) = txt_opt {
            txt.into_bytes()
        } else {
            return Err((
                StatusCode::BAD_REQUEST,
                "Provide either content_text or content_base64".to_string(),
            ));
        };

        if bytes.len() > MAX_SAVE_BYTES {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                "File exceeds 64 MB universal save limit".to_string(),
            ));
        }

        let len = bytes.len();
        let (saved_path, final_name) = write_bytes_to_target_dir(
            dest_dir.as_deref(),
            default_subdir.as_deref(),
            &raw_name,
            &bytes,
            overwrite,
        )
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))?;
        Ok((saved_path, final_name, len))
    })
    .await;

    match write_res {
        Ok(Ok((saved_path, final_name, len))) => {
            let path_str = saved_path.to_string_lossy().to_string();
            let local_uri = VfsUri::local(&saved_path).raw;
            let parent_uri = saved_path
                .parent()
                .map(|p| VfsUri::local(p).raw)
                .unwrap_or_else(|| local_uri.clone());
            record_audit_event(
                &state,
                "file_saved",
                &path_str,
                serde_json::json!({ "filename": final_name, "bytes": len }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "saved_path": path_str,
                "local_uri": local_uri,
                "parent_uri": parent_uri,
                "filename": final_name,
                "bytes": len,
            }))
            .into_response()
        }
        Ok(Err((code, msg))) => api_err(code, msg),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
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
        let staged = stage_talk_attachments(&tmp, "dev-node", "node-abc", &req).unwrap();
        assert_eq!(staged.len(), 2);
        assert_eq!(staged[0].kind, "inline_file");
        assert_eq!(staged[0].origin_node_id, "node-abc");
        assert!(!staged[0].inline_preview_b64.is_empty());
        assert!(is_safe_inline_raster_image(&staged[0].mime));
        assert!(!is_safe_inline_raster_image(&staged[1].mime));

        let (_, mime_svg, bytes_svg) = load_staged_attachment(&tmp, &staged[1].id).unwrap();
        assert_eq!(mime_svg, "image/svg+xml");
        assert_eq!(bytes_svg, b"<svg onload=alert(1)>");

        // Chunked authorized read & path traversal rejection
        let test_vault = VaultManager::open(tmp.join("vault")).unwrap();
        assert!(read_authorized_talk_attachment_chunk(
            &test_vault,
            &tmp,
            "../etc/passwd",
            0,
            4096
        )
        .is_err());
        let (meta, chunk) = read_authorized_talk_attachment_chunk(
            &test_vault,
            &tmp,
            &staged[0].id,
            0,
            4096,
        )
        .unwrap();
        assert!(meta.eof);
        assert_eq!(chunk, b"fake-png-bytes");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn write_bytes_to_target_dir_handles_collision_overwrite_and_traversal() {
        let tmp = std::env::temp_dir().join(format!("sp_save_file_test_{}", now_unix_ms()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let dest_uri = VfsUri::local(&tmp).raw;

        let (p1, n1) = write_bytes_to_target_dir(
            Some(&dest_uri),
            None,
            "../../secret/report.md",
            b"first",
            false,
        )
        .unwrap();
        assert_eq!(n1, "report.md");
        assert_eq!(p1.parent().unwrap(), tmp);
        assert_eq!(std::fs::read(&p1).unwrap(), b"first");

        // Collision without overwrite produces _1 suffix
        let (p2, n2) =
            write_bytes_to_target_dir(Some(&dest_uri), None, "report.md", b"second", false)
                .unwrap();
        assert_eq!(n2, "report_1.md");
        assert_eq!(std::fs::read(&p2).unwrap(), b"second");

        // Overwrite replaces original
        let (p3, n3) =
            write_bytes_to_target_dir(Some(&dest_uri), None, "report.md", b"updated", true)
                .unwrap();
        assert_eq!(n3, "report.md");
        assert_eq!(p3, p1);
        assert_eq!(std::fs::read(&p1).unwrap(), b"updated");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn browse_thumb_extension_guard_works() {
        assert!(is_thumb_image_path(Path::new("/tmp/photo.png")));
        assert!(is_thumb_image_path(Path::new("/tmp/shot.JPEG")));
        assert!(is_thumb_image_path(Path::new("/tmp/icon.webp")));
        assert!(!is_thumb_image_path(Path::new("/tmp/doc.pdf")));
        assert!(!is_thumb_image_path(Path::new("/tmp/script.sh")));
    }
}
