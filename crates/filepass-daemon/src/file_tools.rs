//! RustyFiles-inspired Pure-Rust File Tools for SkillPass Space (v2.44.0):
//! - Undo Stack (`file-undo-history.json`, rename / mkdir / recoverable trash restore)
//! - Squarified Treemap (Bruls-Huizing-van Wijk layout + bounded symlink-safe dir scan)
//! - File-Locker Detector (macOS/Linux `lsof -F pcn` without shell, Windows `sysinfo`)
//! - Fast In-Memory Local Filename Index (`GET /api/vfs/fast-search`, `POST /api/vfs/index/refresh`)
//! - Offline Pure-Rust File Converter (`image` PNG/JPG/WebP/BMP/GIF/ICO/TIFF + CSV/JSON/MD/TXT)

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, RwLock};
use std::time::Instant;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_core::VfsUri;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{AppState, api_err, generate_session_token, now_unix_ms, record_audit_event, updater_base_dir};

const UNDO_HISTORY_MAX: usize = 100;
const TREEMAP_MAX_DEPTH: usize = 3;
const TREEMAP_MAX_ENTRIES: usize = 25_000;
const TREEMAP_TIME_BUDGET_MS: u64 = 2500;
const FAST_INDEX_MAX_ENTRIES: usize = 150_000;
const CONVERT_IMAGE_MAX_BYTES: u64 = 50 * 1024 * 1024;
const CONVERT_TEXT_MAX_BYTES: u64 = 10 * 1024 * 1024;

// ============================================================================
// 1. Undo Stack (`rename` / `mkdir` / `trash_restore`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileUndoEntryDto {
    pub id: String,
    pub ts_ms: u64,
    pub kind: String, // "rename" | "mkdir" | "trash_restore"
    pub from_path: String,
    pub to_path: String,
    pub detail: String,
}

fn undo_path(base_dir: &Path) -> PathBuf {
    base_dir.join("file-undo-history.json")
}

pub fn load_undo_history(base_dir: &Path) -> Vec<FileUndoEntryDto> {
    fs::read_to_string(undo_path(base_dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_undo_history(base_dir: &Path, items: &[FileUndoEntryDto]) {
    let p = undo_path(base_dir);
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = p.with_extension("json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(items)
        && fs::write(&tmp, json.as_bytes()).is_ok()
    {
        let _ = fs::rename(&tmp, &p);
    }
}

pub fn record_undo_entry(base_dir: &Path, kind: &str, from_path: &str, to_path: &str, detail: &str) {
    let mut list = load_undo_history(base_dir);
    list.insert(
        0,
        FileUndoEntryDto {
            id: format!("undo_{}", &generate_session_token()[..10]),
            ts_ms: now_unix_ms(),
            kind: kind.to_string(),
            from_path: from_path.to_string(),
            to_path: to_path.to_string(),
            detail: detail.to_string(),
        },
    );
    list.truncate(UNDO_HISTORY_MAX);
    save_undo_history(base_dir, &list);
}

pub async fn vfs_undo_list_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    let items = load_undo_history(&base_dir);
    Json(json!({ "items": items })).into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct UndoApplyReq {
    #[serde(default)]
    pub id: String,
}

pub async fn vfs_undo_apply_handler(
    State(state): State<AppState>,
    body: Option<Json<UndoApplyReq>>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let target_id = body.map(|Json(b)| b.id).unwrap_or_default();
    let mut items = load_undo_history(&base_dir);
    let idx = if target_id.trim().is_empty() {
        if items.is_empty() {
            return api_err(StatusCode::NOT_FOUND, "No undoable file operation available");
        }
        0
    } else {
        match items.iter().position(|x| x.id == target_id.trim()) {
            Some(i) => i,
            None => return api_err(StatusCode::NOT_FOUND, "Undo entry not found"),
        }
    };

    let entry = items[idx].clone();
    let exec_res = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        match entry.kind.as_str() {
            "rename" => {
                let cur = Path::new(&entry.to_path);
                let orig = Path::new(&entry.from_path);
                if !cur.exists() {
                    anyhow::bail!("Current path no longer exists: {}", cur.display());
                }
                if orig.exists() {
                    anyhow::bail!("Original path already exists; refusing to overwrite: {}", orig.display());
                }
                fs::rename(cur, orig)?;
                Ok(format!("{} -> {}", cur.display(), orig.display()))
            }
            "mkdir" => {
                let created = Path::new(&entry.to_path);
                if !created.exists() {
                    return Ok(format!("Already removed: {}", created.display()));
                }
                // Only remove if empty so Undo can never destroy user files!
                fs::remove_dir(created)?;
                Ok(format!("Removed empty dir: {}", created.display()))
            }
            "trash_restore" => {
                let staged = Path::new(&entry.to_path);
                let orig = Path::new(&entry.from_path);
                if !staged.exists() {
                    anyhow::bail!("Staged trash item not found: {}", staged.display());
                }
                if orig.exists() {
                    anyhow::bail!("Original location already exists; refusing to overwrite: {}", orig.display());
                }
                if let Some(parent) = orig.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(staged, orig)?;
                Ok(format!("Restored: {}", orig.display()))
            }
            other => anyhow::bail!("Unsupported undo kind: {other}"),
        }
    })
    .await;

    match exec_res {
        Ok(Ok(summary)) => {
            let removed = items.remove(idx);
            save_undo_history(&base_dir, &items);
            record_audit_event(
                &state,
                "file_op_undone",
                &removed.from_path,
                json!({ "kind": removed.kind, "summary": summary }),
            )
            .await;
            Json(json!({ "ok": true, "undone": removed, "summary": summary, "remaining": items.len() }))
                .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::CONFLICT, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

// ============================================================================
// 2. Squarified Treemap (`POST /api/drives/treemap`)
// ============================================================================

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TreemapRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveTreemapItemDto {
    pub name: String,
    pub path: String,
    pub uri: String,
    pub bytes: u64,
    pub pct: f32,
    pub is_dir: bool,
    pub file_count: u64,
    pub rect: TreemapRect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveTreemapResponseDto {
    pub root_path: String,
    pub root_uri: String,
    pub total_bytes: u64,
    pub scanned_files: u64,
    pub truncated: bool,
    pub items: Vec<DriveTreemapItemDto>,
}

fn worst_ratio(row: &[f64], sum: f64, side: f64) -> f64 {
    if sum <= 0.0 || side <= 0.0 {
        return f64::MAX;
    }
    let mut mn = f64::MAX;
    let mut mx = 0.0f64;
    for &a in row {
        mn = mn.min(a);
        mx = mx.max(a);
    }
    let s2 = side * side;
    ((s2 * mx) / (sum * sum)).max((sum * sum) / (s2 * mn))
}

/// Bruls-Huizing-van Wijk squarified treemap layout for descending weights.
pub fn compute_squarified_treemap(weights: &[f64], bounds: TreemapRect) -> Vec<TreemapRect> {
    let mut out = vec![TreemapRect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }; weights.len()];
    let total_w: f64 = weights.iter().copied().filter(|w| *w > 0.0).sum();
    if total_w <= 0.0 || bounds.w <= 0.0 || bounds.h <= 0.0 {
        return out;
    }
    let area_scale = (f64::from(bounds.w) * f64::from(bounds.h)) / total_w;
    let indexed: Vec<(usize, f64)> = weights
        .iter()
        .enumerate()
        .filter(|(_, w)| **w > 0.0)
        .map(|(i, w)| (i, *w * area_scale))
        .collect();

    let (mut x, mut y, mut w, mut h) = (
        f64::from(bounds.x),
        f64::from(bounds.y),
        f64::from(bounds.w),
        f64::from(bounds.h),
    );
    let mut pos = 0usize;
    while pos < indexed.len() {
        let horiz = w >= h;
        let side = if horiz { h } else { w };
        let mut row: Vec<(usize, f64)> = Vec::new();
        let mut row_areas: Vec<f64> = Vec::new();
        let mut row_sum = 0.0f64;

        while pos < indexed.len() {
            let cand = indexed[pos];
            let mut next_areas = row_areas.clone();
            next_areas.push(cand.1);
            let next_sum = row_sum + cand.1;
            if row.is_empty() || worst_ratio(&next_areas, next_sum, side) <= worst_ratio(&row_areas, row_sum, side) {
                row.push(cand);
                row_areas.push(cand.1);
                row_sum = next_sum;
                pos += 1;
            } else {
                break;
            }
        }

        let thickness = if side > 0.0 { row_sum / side } else { 0.0 };
        let mut cursor = 0.0f64;
        for (idx, area) in row {
            let span = if thickness > 0.0 { area / thickness } else { 0.0 };
            if horiz {
                out[idx] = TreemapRect {
                    x: x as f32,
                    y: (y + cursor) as f32,
                    w: thickness as f32,
                    h: span as f32,
                };
            } else {
                out[idx] = TreemapRect {
                    x: (x + cursor) as f32,
                    y: y as f32,
                    w: span as f32,
                    h: thickness as f32,
                };
            }
            cursor += span;
        }
        if horiz {
            x += thickness;
            w = (w - thickness).max(0.0);
        } else {
            y += thickness;
            h = (h - thickness).max(0.0);
        }
    }
    out
}

fn dir_size_bounded(
    dir: &Path,
    depth: usize,
    start: Instant,
    seen: &mut usize,
    truncated: &mut bool,
) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    let Ok(rd) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in rd.flatten() {
        if *seen >= TREEMAP_MAX_ENTRIES || start.elapsed().as_millis() as u64 >= TREEMAP_TIME_BUDGET_MS {
            *truncated = true;
            break;
        }
        *seen += 1;
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_file() {
            bytes = bytes.saturating_add(meta.len());
            files += 1;
        } else if meta.is_dir() && depth < TREEMAP_MAX_DEPTH {
            let (sb, sf) = dir_size_bounded(&p, depth + 1, start, seen, truncated);
            bytes = bytes.saturating_add(sb);
            files += sf;
        }
    }
    (bytes, files)
}

#[derive(Debug, Deserialize)]
pub struct TreemapReq {
    pub path: String,
    #[serde(default)]
    pub max_items: Option<usize>,
}

pub fn scan_treemap_sync(raw_path: &str, max_items: usize) -> anyhow::Result<DriveTreemapResponseDto> {
    let clean_path = if raw_path.starts_with("local://") {
        VfsUri::parse(raw_path)?.as_local_path().unwrap_or_else(|| PathBuf::from(raw_path))
    } else {
        PathBuf::from(raw_path)
    };
    if !clean_path.is_dir() {
        anyhow::bail!("Treemap target is not a directory: {}", clean_path.display());
    }
    let start = Instant::now();
    let mut seen = 0usize;
    let mut truncated = false;
    let mut children: Vec<(String, PathBuf, u64, bool, u64)> = Vec::new();
    let mut total_bytes = 0u64;
    let mut total_files = 0u64;

    if let Ok(rd) = fs::read_dir(&clean_path) {
        for entry in rd.flatten() {
            if seen >= TREEMAP_MAX_ENTRIES || start.elapsed().as_millis() as u64 >= TREEMAP_TIME_BUDGET_MS {
                truncated = true;
                break;
            }
            seen += 1;
            let p = entry.path();
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let (sz, fc, is_dir) = if meta.is_dir() {
                let (b, f) = dir_size_bounded(&p, 1, start, &mut seen, &mut truncated);
                (b, f, true)
            } else {
                (meta.len(), 1, false)
            };
            total_bytes = total_bytes.saturating_add(sz);
            total_files += fc;
            if sz > 0 {
                children.push((name, p, sz, is_dir, fc));
            }
        }
    }

    children.sort_by(|a, b| b.2.cmp(&a.2));
    children.truncate(max_items.clamp(5, 60));

    let weights: Vec<f64> = children.iter().map(|c| c.2 as f64).collect();
    let rects = compute_squarified_treemap(
        &weights,
        TreemapRect { x: 0.0, y: 0.0, w: 1000.0, h: 600.0 },
    );
    let denom = (total_bytes.max(1)) as f32;
    let items = children
        .into_iter()
        .zip(rects)
        .map(|((name, p, bytes, is_dir, file_count), rect)| DriveTreemapItemDto {
            name,
            uri: VfsUri::local(&p).raw,
            path: p.display().to_string(),
            bytes,
            pct: ((bytes as f32 / denom) * 1000.0).round() / 10.0,
            is_dir,
            file_count,
            rect,
        })
        .collect();

    Ok(DriveTreemapResponseDto {
        root_uri: VfsUri::local(&clean_path).raw,
        root_path: clean_path.display().to_string(),
        total_bytes,
        scanned_files: total_files,
        truncated,
        items,
    })
}

pub async fn drives_treemap_handler(Json(req): Json<TreemapReq>) -> Response {
    let max_items = req.max_items.unwrap_or(36);
    let path = req.path;
    match tokio::task::spawn_blocking(move || scan_treemap_sync(&path, max_items)).await {
        Ok(Ok(dto)) => Json(dto).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

// ============================================================================
// 3. File-Locker Detector (`POST /api/vfs/lockers`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileLockerDto {
    pub pid: u32,
    pub command: String,
    pub detail: String,
}

#[derive(Debug, Deserialize)]
pub struct LockersReq {
    pub uri: String,
}

pub async fn vfs_lockers_handler(Json(req): Json<LockersReq>) -> Response {
    let parsed_path = match VfsUri::parse(&req.uri).ok().and_then(|u| u.as_local_path()) {
        Some(p) => p,
        None => PathBuf::from(&req.uri),
    };
    let path_str = parsed_path.display().to_string();

    #[cfg(target_os = "android")]
    {
        let _ = path_str;
        return Json(json!({ "supported": false, "path": parsed_path.display().to_string(), "lockers": [] })).into_response();
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let res = tokio::task::spawn_blocking(move || -> Vec<FileLockerDto> {
            let Ok(out) = std::process::Command::new("lsof")
                .args(["-F", "pcn", "--", &path_str])
                .output()
            else {
                return Vec::new();
            };
            let text = String::from_utf8_lossy(&out.stdout);
            let mut lockers = Vec::new();
            let mut cur_pid = 0u32;
            let mut cur_cmd = String::new();
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix('p') {
                    cur_pid = rest.trim().parse().unwrap_or(0);
                    cur_cmd.clear();
                } else if let Some(rest) = line.strip_prefix('c') {
                    cur_cmd = rest.trim().to_string();
                } else if let Some(rest) = line.strip_prefix('n')
                    && cur_pid > 0
                {
                    if !lockers.iter().any(|l: &FileLockerDto| l.pid == cur_pid) {
                        lockers.push(FileLockerDto {
                            pid: cur_pid,
                            command: cur_cmd.clone(),
                            detail: rest.trim().to_string(),
                        });
                    }
                }
            }
            lockers
        })
        .await
        .unwrap_or_default();
        return Json(json!({ "supported": true, "path": parsed_path.display().to_string(), "lockers": res })).into_response();
    }

    #[cfg(target_os = "windows")]
    {
        let res = tokio::task::spawn_blocking(move || -> Vec<FileLockerDto> {
            use sysinfo::System;
            let mut sys = System::new_all();
            sys.refresh_all();
            let target_low = path_str.to_ascii_lowercase();
            let mut lockers = Vec::new();
            for (pid, proc_info) in sys.processes() {
                let exe_match = proc_info
                    .exe()
                    .map(|e| e.to_string_lossy().to_ascii_lowercase().starts_with(&target_low))
                    .unwrap_or(false);
                let cmd_match = proc_info
                    .cmd()
                    .iter()
                    .any(|c| c.to_string_lossy().to_ascii_lowercase().contains(&target_low));
                if exe_match || cmd_match {
                    lockers.push(FileLockerDto {
                        pid: pid.as_u32(),
                        command: proc_info.name().to_string_lossy().to_string(),
                        detail: proc_info
                            .exe()
                            .map(|e| e.display().to_string())
                            .unwrap_or_default(),
                    });
                }
            }
            lockers
        })
        .await
        .unwrap_or_default();
        return Json(json!({ "supported": true, "path": parsed_path.display().to_string(), "lockers": res })).into_response();
    }
}

// ============================================================================
// 4. Fast In-Memory Local Filename Index (`GET /api/vfs/fast-search`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FastSearchHitDto {
    pub name: String,
    pub path: String,
    pub uri: String,
    pub is_dir: bool,
    pub size_bytes: u64,
}

#[derive(Default)]
struct FastNameIndex {
    entries: Vec<(String, FastSearchHitDto)>, // (lowercased_name, hit)
    indexed_at_ms: u64,
    building: bool,
    live_watcher_active: bool,
    live_updates_count: u64,
}

static FAST_INDEX: LazyLock<RwLock<FastNameIndex>> =
    LazyLock::new(|| RwLock::new(FastNameIndex::default()));

fn is_ignored_index_component(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    matches!(
        low.as_str(),
        ".git" | "node_modules" | "target" | "cache" | "library" | "appdata"
    )
}

fn path_has_ignored_component_under(path: &Path, roots: &[PathBuf]) -> bool {
    if let Some(rel) = roots.iter().find_map(|r| path.strip_prefix(r).ok()) {
        return rel.components().any(|c| {
            matches!(c, std::path::Component::Normal(s) if is_ignored_index_component(&s.to_string_lossy()))
        });
    }
    // Without a matching watched root, only check the leaf filename so system ancestors
    // (such as Windows `C:\Users\...\AppData\Local\Temp`) are never misclassified.
    path.file_name()
        .is_some_and(|s| is_ignored_index_component(&s.to_string_lossy()))
}

#[cfg(test)]
pub fn upsert_fast_index_path(path: &Path) -> bool {
    upsert_fast_index_path_under(path, &[])
}

pub fn upsert_fast_index_path_under(path: &Path, roots: &[PathBuf]) -> bool {
    if path_has_ignored_component_under(path, roots) {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return false;
    }
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if name.is_empty() {
        return false;
    }
    let low = name.to_ascii_lowercase();
    let hit = FastSearchHitDto {
        name,
        uri: VfsUri::local(path).raw,
        path: path.display().to_string(),
        is_dir: meta.is_dir(),
        size_bytes: if meta.is_file() { meta.len() } else { 0 },
    };
    if let Ok(mut idx) = FAST_INDEX.write() {
        if let Some(existing) = idx.entries.iter_mut().find(|(_, h)| h.path == hit.path) {
            *existing = (low, hit);
        } else if idx.entries.len() < FAST_INDEX_MAX_ENTRIES {
            idx.entries.push((low, hit));
        } else {
            return false;
        }
        idx.indexed_at_ms = now_unix_ms();
        idx.live_updates_count = idx.live_updates_count.saturating_add(1);
        return true;
    }
    false
}

pub fn remove_fast_index_path(path: &Path) -> usize {
    let target = path.display().to_string();
    let prefix = format!("{}{}", target, std::path::MAIN_SEPARATOR);
    if let Ok(mut idx) = FAST_INDEX.write() {
        let before = idx.entries.len();
        idx.entries
            .retain(|(_, h)| h.path != target && !h.path.starts_with(&prefix));
        let removed = before.saturating_sub(idx.entries.len());
        if removed > 0 {
            idx.indexed_at_ms = now_unix_ms();
            idx.live_updates_count = idx.live_updates_count.saturating_add(removed as u64);
        }
        return removed;
    }
    0
}

async fn resolve_fast_index_roots(state: &AppState) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(dash) = state.sync.dashboard().await
        && !dash.sync_dir.trim().is_empty()
    {
        roots.push(PathBuf::from(dash.sync_dir));
    }
    if let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
    {
        for sub in ["Documents", "Desktop", "Downloads", "Pictures", "SkillPass"] {
            roots.push(home.join(sub));
        }
    }
    roots.sort();
    roots.dedup();
    roots
}

/// Spawns an OS-native live filesystem watcher (`FSEvents` / `inotify` / `ReadDirectoryChangesW`)
/// keeping the in-memory fast filename index incrementally up to date with `< 5 ms` query latency.
pub fn spawn_fast_index_watcher(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if *stop_rx.borrow() {
            return;
        }
        let roots = resolve_fast_index_roots(&state).await;
        let existing_roots: Vec<PathBuf> = roots.into_iter().filter(|p| p.is_dir()).collect();
        if existing_roots.is_empty() {
            return;
        }
        if let Ok(mut idx) = FAST_INDEX.write() {
            idx.building = true;
        }
        let build_roots = existing_roots.clone();
        let watch_roots = existing_roots.clone();
        let built = tokio::task::spawn_blocking(move || build_fast_index(&build_roots))
            .await
            .unwrap_or_default();
        if let Ok(mut idx) = FAST_INDEX.write() {
            idx.entries = built;
            idx.indexed_at_ms = now_unix_ms();
            idx.building = false;
        }

        let (tx, mut rx) = tokio::sync::mpsc::channel::<notify::Result<notify::Event>>(256);
        let watcher_res = std::thread::Builder::new()
            .name("skillpass-fast-index-watch".to_string())
            .spawn(move || {
                use notify::{RecursiveMode, Watcher};
                let tx_cb = tx.clone();
                let Ok(mut watcher) = notify::recommended_watcher(move |res| {
                    let _ = tx_cb.blocking_send(res);
                }) else {
                    return;
                };
                for r in &existing_roots {
                    let _ = watcher.watch(r, RecursiveMode::Recursive);
                }
                if let Ok(mut idx) = FAST_INDEX.write() {
                    idx.live_watcher_active = true;
                }
                // Keep thread alive until channel closes (on daemon shutdown).
                while !tx.is_closed() {
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
                if let Ok(mut idx) = FAST_INDEX.write() {
                    idx.live_watcher_active = false;
                }
            });

        if watcher_res.is_err() {
            return;
        }

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                maybe_ev = rx.recv() => {
                    let Some(ev_res) = maybe_ev else { break };
                    if let Ok(ev) = ev_res {
                        match ev.kind {
                            notify::EventKind::Create(_) | notify::EventKind::Modify(notify::event::ModifyKind::Name(_)) => {
                                for p in ev.paths {
                                    if p.exists() {
                                        let _ = upsert_fast_index_path_under(&p, &watch_roots);
                                    } else {
                                        let _ = remove_fast_index_path(&p);
                                    }
                                }
                            }
                            notify::EventKind::Remove(_) => {
                                for p in ev.paths {
                                    let _ = remove_fast_index_path(&p);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        if let Ok(mut idx) = FAST_INDEX.write() {
            idx.live_watcher_active = false;
        }
    });
}

fn build_fast_index(roots: &[PathBuf]) -> Vec<(String, FastSearchHitDto)> {
    let mut out = Vec::new();
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let mut stack = vec![(root.clone(), 0usize)];
        while let Some((cur, depth)) = stack.pop() {
            if depth > 6 || out.len() >= FAST_INDEX_MAX_ENTRIES {
                continue;
            }
            let Ok(rd) = fs::read_dir(&cur) else {
                continue;
            };
            for entry in rd.flatten() {
                if out.len() >= FAST_INDEX_MAX_ENTRIES {
                    break;
                }
                let p = entry.path();
                let Ok(meta) = fs::symlink_metadata(&p) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let low = name.to_ascii_lowercase();
                if meta.is_dir() {
                    if matches!(low.as_str(), ".git" | "node_modules" | "target" | "cache" | "library" | "appdata") {
                        continue;
                    }
                    stack.push((p.clone(), depth + 1));
                }
                out.push((
                    low,
                    FastSearchHitDto {
                        name,
                        uri: VfsUri::local(&p).raw,
                        path: p.display().to_string(),
                        is_dir: meta.is_dir(),
                        size_bytes: if meta.is_file() { meta.len() } else { 0 },
                    },
                ));
            }
        }
    }
    out
}

#[derive(Debug, Deserialize, Default)]
pub struct FastSearchQuery {
    pub q: Option<String>,
    pub kind: Option<String>, // "all" | "files" | "dirs"
    pub limit: Option<usize>,
}

pub async fn vfs_index_refresh_handler(State(state): State<AppState>) -> Response {
    let roots = resolve_fast_index_roots(&state).await;
    if let Ok(mut idx) = FAST_INDEX.write() {
        idx.building = true;
    }
    let built = tokio::task::spawn_blocking(move || build_fast_index(&roots))
        .await
        .unwrap_or_default();
    let count = built.len();
    let now = now_unix_ms();
    let live_watcher_active = if let Ok(mut idx) = FAST_INDEX.write() {
        idx.entries = built;
        idx.indexed_at_ms = now;
        idx.building = false;
        idx.live_watcher_active
    } else {
        false
    };
    Json(json!({
        "ok": true,
        "indexed_count": count,
        "indexed_at_ms": now,
        "live_watcher_active": live_watcher_active,
    }))
    .into_response()
}

pub async fn vfs_fast_search_handler(Query(q): Query<FastSearchQuery>) -> Response {
    let needle = q.q.unwrap_or_default().trim().to_ascii_lowercase();
    let kind = q.kind.unwrap_or_else(|| "all".to_string());
    let limit = q.limit.unwrap_or(80).clamp(1, 300);

    let (hits, indexed_count, indexed_at_ms, building, live_watcher_active, live_updates_count) =
        match FAST_INDEX.read() {
            Ok(idx) => {
                let mut matched = Vec::new();
                for (low, hit) in &idx.entries {
                    if kind == "files" && hit.is_dir {
                        continue;
                    }
                    if kind == "dirs" && !hit.is_dir {
                        continue;
                    }
                    if needle.is_empty() || low.contains(&needle) {
                        matched.push(hit.clone());
                        if matched.len() >= limit {
                            break;
                        }
                    }
                }
                (
                    matched,
                    idx.entries.len(),
                    idx.indexed_at_ms,
                    idx.building,
                    idx.live_watcher_active,
                    idx.live_updates_count,
                )
            }
            Err(_) => (vec![], 0, 0, false, false, 0),
        };
    Json(json!({
        "hits": hits,
        "indexed_count": indexed_count,
        "indexed_at_ms": indexed_at_ms,
        "building": building,
        "live_watcher_active": live_watcher_active,
        "live_updates_count": live_updates_count,
    }))
    .into_response()
}

// ============================================================================
// 5. Offline Pure-Rust File Converter (`POST /api/vfs/convert`)
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct ConvertFileReq {
    pub source_uri: String,
    pub target_format: String, // png|jpg|jpeg|webp|bmp|gif|ico|tiff|json|csv|md|txt
    #[serde(default)]
    pub overwrite: bool,
}

#[derive(Debug, Serialize)]
pub struct FileConvertResultDto {
    pub ok: bool,
    pub output_path: String,
    pub output_uri: String,
    pub target_format: String,
    pub bytes: u64,
}

fn choose_output_path(src: &Path, ext: &str, overwrite: bool) -> PathBuf {
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "converted".to_string());
    let parent = src.parent().unwrap_or_else(|| Path::new("."));
    let primary = parent.join(format!("{stem}.{ext}"));
    if (overwrite && primary != src) || !primary.exists() {
        return primary;
    }
    let alt = parent.join(format!("{stem}_converted.{ext}"));
    if !alt.exists() {
        return alt;
    }
    parent.join(format!("{stem}_{}.{ext}", &generate_session_token()[..6]))
}

fn csv_to_rows(text: &str) -> Vec<Vec<String>> {
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|line| {
            let delim = if line.contains(';') && !line.contains(',') { ';' } else { ',' };
            line.split(delim)
                .map(|cell| cell.trim().trim_matches('"').to_string())
                .collect()
        })
        .collect()
}

pub fn convert_file_sync(src: &Path, target_fmt: &str, overwrite: bool) -> anyhow::Result<FileConvertResultDto> {
    let meta = fs::metadata(src)?;
    if !meta.is_file() {
        anyhow::bail!("Source is not a regular file");
    }
    let src_ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let tgt = target_fmt.trim().trim_start_matches('.').to_ascii_lowercase();
    let img_exts = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "ico", "tiff"];
    let txt_exts = ["csv", "json", "md", "txt"];

    if img_exts.contains(&tgt.as_str()) {
        if meta.len() > CONVERT_IMAGE_MAX_BYTES {
            anyhow::bail!("Image exceeds 50 MiB offline conversion limit");
        }
        let img = image::open(src)?;
        let out_path = choose_output_path(src, &tgt, overwrite);
        let tmp_path = out_path.with_extension(format!("{tgt}.part"));
        let fmt = match tgt.as_str() {
            "png" => image::ImageFormat::Png,
            "jpg" | "jpeg" => image::ImageFormat::Jpeg,
            "webp" => image::ImageFormat::WebP,
            "bmp" => image::ImageFormat::Bmp,
            "gif" => image::ImageFormat::Gif,
            "ico" => image::ImageFormat::Ico,
            "tiff" => image::ImageFormat::Tiff,
            _ => anyhow::bail!("Unsupported image target format: {tgt}"),
        };
        let mut f = fs::File::create(&tmp_path)?;
        if matches!(fmt, image::ImageFormat::Jpeg | image::ImageFormat::Bmp) {
            image::DynamicImage::ImageRgb8(img.to_rgb8()).write_to(&mut f, fmt)?;
        } else {
            img.write_to(&mut f, fmt)?;
        }
        drop(f);
        fs::rename(&tmp_path, &out_path)?;
        let bytes = fs::metadata(&out_path)?.len();
        return Ok(FileConvertResultDto {
            ok: true,
            output_uri: VfsUri::local(&out_path).raw,
            output_path: out_path.display().to_string(),
            target_format: tgt,
            bytes,
        });
    }

    if tgt == "md"
        && mdpass::is_supported_extension(&src_ext)
        && !matches!(src_ext.as_str(), "csv" | "json" | "md" | "txt")
    {
        if meta.len() > 128 * 1024 * 1024 {
            anyhow::bail!("File exceeds 128 MiB MDPass offline conversion limit");
        }
        let res = mdpass::MdPass::new(mdpass::MdPassOptions {
            allow_network: false,
            ..Default::default()
        })
        .convert_path(src)?;
        let out_path = choose_output_path(src, "md", overwrite);
        let tmp_path = out_path.with_extension("md.part");
        fs::write(&tmp_path, res.markdown.as_bytes())?;
        fs::rename(&tmp_path, &out_path)?;
        let bytes = fs::metadata(&out_path)?.len();
        return Ok(FileConvertResultDto {
            ok: true,
            output_uri: VfsUri::local(&out_path).raw,
            output_path: out_path.display().to_string(),
            target_format: "md".to_string(),
            bytes,
        });
    }

    if txt_exts.contains(&tgt.as_str()) && txt_exts.contains(&src_ext.as_str()) {
        if meta.len() > CONVERT_TEXT_MAX_BYTES {
            anyhow::bail!("Text file exceeds 10 MiB offline conversion limit");
        }
        let raw = fs::read_to_string(src)?;
        let converted = match (src_ext.as_str(), tgt.as_str()) {
            ("csv", "json") => {
                let rows = csv_to_rows(&raw);
                if rows.len() >= 2 {
                    let headers = &rows[0];
                    let arr: Vec<serde_json::Value> = rows[1..]
                        .iter()
                        .map(|r| {
                            let mut obj = serde_json::Map::new();
                            for (i, h) in headers.iter().enumerate() {
                                obj.insert(
                                    h.clone(),
                                    serde_json::Value::String(r.get(i).cloned().unwrap_or_default()),
                                );
                            }
                            serde_json::Value::Object(obj)
                        })
                        .collect();
                    serde_json::to_string_pretty(&arr)?
                } else {
                    serde_json::to_string_pretty(&rows)?
                }
            }
            ("csv", "md") => {
                let rows = csv_to_rows(&raw);
                let mut md = String::new();
                if let Some(hdr) = rows.first() {
                    md.push_str(&format!("| {} |\n", hdr.join(" | ")));
                    let sep: Vec<&str> = hdr.iter().map(|_| "---").collect();
                    md.push_str(&format!("| {} |\n", sep.join(" | ")));
                    for r in rows.iter().skip(1) {
                        md.push_str(&format!("| {} |\n", r.join(" | ")));
                    }
                }
                md
            }
            ("json", "csv") => {
                let val: serde_json::Value = serde_json::from_str(&raw)?;
                if let Some(arr) = val.as_array()
                    && let Some(first) = arr.first().and_then(|v| v.as_object())
                {
                    let keys: Vec<String> = first.keys().cloned().collect();
                    let mut out = format!("{}\n", keys.join(","));
                    for row in arr {
                        let line: Vec<String> = keys
                            .iter()
                            .map(|k| match row.get(k) {
                                Some(serde_json::Value::String(s)) => s.replace(',', " "),
                                Some(other) => other.to_string().replace(',', " "),
                                None => String::new(),
                            })
                            .collect();
                        out.push_str(&format!("{}\n", line.join(",")));
                    }
                    out
                } else {
                    raw
                }
            }
            _ => raw,
        };
        let out_path = choose_output_path(src, &tgt, overwrite);
        let tmp_path = out_path.with_extension(format!("{tgt}.part"));
        fs::write(&tmp_path, converted.as_bytes())?;
        fs::rename(&tmp_path, &out_path)?;
        let bytes = fs::metadata(&out_path)?.len();
        return Ok(FileConvertResultDto {
            ok: true,
            output_uri: VfsUri::local(&out_path).raw,
            output_path: out_path.display().to_string(),
            target_format: tgt,
            bytes,
        });
    }

    anyhow::bail!("Unsupported conversion pair: .{src_ext} -> .{tgt}")
}

pub async fn vfs_convert_handler(
    State(state): State<AppState>,
    Json(req): Json<ConvertFileReq>,
) -> Response {
    let src = match VfsUri::parse(&req.source_uri).ok().and_then(|u| u.as_local_path()) {
        Some(p) => p,
        None => return api_err(StatusCode::BAD_REQUEST, "Only local:// files are supported"),
    };
    let tgt = req.target_format.clone();
    let ov = req.overwrite;
    match tokio::task::spawn_blocking(move || convert_file_sync(&src, &tgt, ov)).await {
        Ok(Ok(dto)) => {
            record_audit_event(
                &state,
                "file_converted",
                &req.source_uri,
                json!({ "output": dto.output_path, "format": dto.target_format, "bytes": dto.bytes }),
            )
            .await;
            Json(dto).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn squarified_treemap_fills_bounds_and_converts_files() {
        let rects = compute_squarified_treemap(
            &[600.0, 250.0, 150.0],
            TreemapRect { x: 0.0, y: 0.0, w: 1000.0, h: 600.0 },
        );
        assert_eq!(rects.len(), 3);
        let total_area: f32 = rects.iter().map(|r| r.w * r.h).sum();
        assert!((total_area - 600_000.0).abs() < 200.0);

        let dir = std::env::temp_dir().join(format!("sp_ftools_{}", generate_session_token()));
        fs::create_dir_all(&dir).unwrap();

        // PNG -> WebP offline conversion
        let img = image::RgbImage::from_pixel(8, 8, image::Rgb([37, 99, 235]));
        let png_path = dir.join("dot.png");
        img.save(&png_path).unwrap();
        let res = convert_file_sync(&png_path, "webp", false).unwrap();
        assert!(Path::new(&res.output_path).exists());
        assert_eq!(res.target_format, "webp");

        // CSV -> JSON & CSV -> MD offline conversion
        let csv_path = dir.join("data.csv");
        fs::write(&csv_path, "name,role\nAnna,Admin\nBela,Viewer\n").unwrap();
        let j = convert_file_sync(&csv_path, "json", false).unwrap();
        let j_txt = fs::read_to_string(&j.output_path).unwrap();
        assert!(j_txt.contains("Anna") && j_txt.contains("Admin"));
        let m = convert_file_sync(&csv_path, "md", false).unwrap();
        let m_txt = fs::read_to_string(&m.output_path).unwrap();
        assert!(m_txt.contains("| name | role |"));

        // Treemap bounded scan
        let tm = scan_treemap_sync(&dir.display().to_string(), 20).unwrap();
        assert!(tm.total_bytes > 0);
        assert!(!tm.items.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fast_index_finds_matching_filenames() {
        let dir = std::env::temp_dir().join(format!("sp_fidx_{}", generate_session_token()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("annual_report_2026.pdf"), b"pdf").unwrap();
        let rows = build_fast_index(&[dir.clone()]);
        assert!(rows.iter().any(|(low, _)| low.contains("annual_report_2026")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fast_index_incremental_upsert_and_remove_works() {
        let dir = std::env::temp_dir().join(format!("sp_fidx_live_{}", generate_session_token()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("live_contract_2027.md");
        fs::write(&file, b"# contract").unwrap();

        assert!(upsert_fast_index_path(&file));
        let found = FAST_INDEX
            .read()
            .unwrap()
            .entries
            .iter()
            .any(|(low, h)| low == "live_contract_2027.md" && h.path == file.display().to_string());
        assert!(found);

        let nm_dir = dir.join("node_modules");
        fs::create_dir_all(&nm_dir).unwrap();
        let nm_file = nm_dir.join("pkg.js");
        fs::write(&nm_file, b"module.exports = {};").unwrap();
        assert!(!upsert_fast_index_path_under(&nm_file, std::slice::from_ref(&dir)));

        let removed = remove_fast_index_path(&file);
        assert!(removed >= 1);
        let still_there = FAST_INDEX
            .read()
            .unwrap()
            .entries
            .iter()
            .any(|(_, h)| h.path == file.display().to_string());
        assert!(!still_there);
        let _ = fs::remove_dir_all(&dir);
    }
}
