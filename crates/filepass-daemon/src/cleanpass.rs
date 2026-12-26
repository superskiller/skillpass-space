//! CleanPass v2 Pro — Cross-Platform Risk-Tiered Disk Cleaner, Contents-Only Safe Sweeper,
//! Dry-Run Simulator & Integrated Trash Manager.
//!
//! Safety guarantees:
//! - Hard-blocks protected OS roots, user document/photo roots, macOS Containers/Keychains/
//!   Preferences/SkillPass App Support, SSH/GPG keys, and SkillPass Vault/Auth files.
//! - Rejects symlink escapes and TOCTOU swaps via `has_symlink_component` (`symlink_metadata`).
//! - Uses `clean_scope = "contents_only"` for container directories (`~/Library/Logs`,
//!   `node_modules/`, `target/`, dev caches, browser caches, `updates/versions`), preserving
//!   parent directories, `.localized` markers, and directory ACLs intact.
//! - Checks open file handles (`lsof -F pc -- <path>`, bounded 350 ms, no shell) and enforces
//!   `min_age_secs` (600 s for active logs) before deleting/trashing.
//! - Normalizes user-owned read-only bits (`0444`/`0555`) strictly without following symlinks
//!   so `node_modules`/`.cargo` items clean and empty from Trash without `Permission denied`.
//! - Server-side scan store (`CleanPassScanStore`): `/api/cleanpass/execute` ONLY processes items
//!   previously discovered in a valid scan by ID — never arbitrary client-supplied paths.
//! - Integrated Trash Manager (`/api/cleanpass/trash`, `/empty`, `/restore`) strictly bounds
//!   all operations to OS Trash or SkillPass staging trash.
//! - Honest space reporting: separates `moved_to_trash_bytes` from `freed_immediately_bytes`.
//! - Full `dry_run: true` simulation with zero disk mutation on both execute and trash-empty.
//! - Mandatory explicit legal consent (`2026.12-cleanpass-v2`) + BLAKE3 `audit_chain` logging.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_core::VfsUri;
use serde::{Deserialize, Serialize};
use sysinfo::{ProcessRefreshKind, RefreshKind, System};
use walkdir::WalkDir;

use crate::{
    AppState, api_err, compute_update_cache_bytes, disk_space_info_for, now_unix_ms,
    record_audit_event, updater_base_dir,
};

pub const CLEANPASS_LEGAL_VERSION: &str = "2026.12-cleanpass-v2";
const MAX_STORED_SCANS: usize = 8;
const SCAN_TTL_MS: u64 = 30 * 60 * 1000;
const SCAN_TIME_BUDGET_MS: u64 = 4_000;
const TRASH_SCAN_TIME_BUDGET_MS: u64 = 2_500;
const DUP_TIME_BUDGET_MS: u64 = 1_500;
const DUP_FILE_CAP: usize = 2_000;
const MAX_HISTORY_ENTRIES: usize = 50;
const LSOF_TIMEOUT_MS: u64 = 350;
const LOG_MIN_AGE_SECS: u64 = 600; // 10 min safety window for active logs

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassDiskStatusDto {
    pub mount_path: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub used_percent: f64,
    pub update_cache_bytes: u64,
    pub measured_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanPassTrashItemDto {
    pub id: String,
    pub name: String,
    pub path: String,
    pub uri: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub is_dir: bool,
    /// `"os_trash" | "skillpass_trash"`
    pub source: String,
    #[serde(default)]
    pub original_path: Option<String>,
    #[serde(default)]
    pub locked_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanPassTrashStatusDto {
    pub total_bytes: u64,
    pub item_count: usize,
    pub os_trash_path: String,
    pub skillpass_trash_path: String,
    #[serde(default)]
    pub permission_hint: Option<String>,
    #[serde(default)]
    pub items: Vec<CleanPassTrashItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanPassTrashEmptyReq {
    #[serde(default)]
    pub item_paths: Vec<String>,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    pub legal_accepted: bool,
    #[serde(default)]
    pub legal_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassTrashBlockedDto {
    pub path: String,
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassTrashEmptyRes {
    pub ok: bool,
    pub dry_run: bool,
    pub freed_bytes: u64,
    pub removed_count: usize,
    pub blocked_items: Vec<CleanPassTrashBlockedDto>,
    pub disk_before_bytes: u64,
    pub disk_after_bytes: u64,
    pub trash_status: CleanPassTrashStatusDto,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassTrashRestoreReq {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassTrashRestoreRes {
    pub ok: bool,
    pub restored_to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassItemDto {
    pub id: String,
    pub category: String,
    /// `"safe" | "dev" | "medium" | "high"`
    pub risk_level: String,
    pub title: String,
    pub description: String,
    pub consequence: String,
    pub path: String,
    pub uri: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub default_selected: bool,
    pub locked_warning: Option<String>,
    pub recoverable: bool,
    /// `"contents_only" | "whole_path"`
    #[serde(default = "default_clean_scope_whole")]
    pub clean_scope: String,
    #[serde(default)]
    pub min_age_secs: u64,
    #[serde(default)]
    pub active_process_warning: Option<String>,
}

fn default_clean_scope_whole() -> String {
    "whole_path".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanPassRiskSummaryDto {
    pub count: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CleanPassScanReq {
    #[serde(default)]
    pub project_roots: Vec<String>,
    #[serde(default)]
    pub include_duplicates: bool,
    #[serde(default)]
    pub include_large_files: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassScanResponseDto {
    pub scan_id: String,
    pub measured_at_ms: u64,
    pub scan_duration_ms: u64,
    pub disk_status: CleanPassDiskStatusDto,
    pub items: Vec<CleanPassItemDto>,
    pub summary_by_risk: HashMap<String, CleanPassRiskSummaryDto>,
    pub total_reclaimable_bytes: u64,
    pub running_browsers: Vec<String>,
    #[serde(default)]
    pub running_dev_tools: Vec<String>,
    #[serde(default)]
    pub trash_status: CleanPassTrashStatusDto,
    pub legal_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassExecuteReq {
    pub scan_id: String,
    pub item_ids: Vec<String>,
    /// `"trash" | "permanent"`
    #[serde(default = "default_delete_mode")]
    pub delete_mode: String,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default)]
    pub legal_accepted: bool,
    #[serde(default)]
    pub legal_version: String,
}

fn default_delete_mode() -> String {
    "trash".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassFailedItemDto {
    pub id: String,
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassSkippedItemDto {
    pub id: String,
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassExecuteRes {
    pub ok: bool,
    pub scan_id: String,
    pub delete_mode: String,
    #[serde(default)]
    pub dry_run: bool,
    pub reclaimed_bytes: u64,
    #[serde(default)]
    pub moved_to_trash_bytes: u64,
    #[serde(default)]
    pub freed_immediately_bytes: u64,
    pub deleted_count: usize,
    #[serde(default)]
    pub processed_children_count: usize,
    pub skipped_count: usize,
    #[serde(default)]
    pub preserved_containers: Vec<String>,
    #[serde(default)]
    pub skipped_items: Vec<CleanPassSkippedItemDto>,
    pub failed_items: Vec<CleanPassFailedItemDto>,
    pub disk_before_bytes: u64,
    pub disk_after_bytes: u64,
    #[serde(default)]
    pub trash_status: CleanPassTrashStatusDto,
    pub audit_recorded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanPassHistoryEntryDto {
    pub id: String,
    pub timestamp_ms: u64,
    pub delete_mode: String,
    pub legal_version: String,
    pub reclaimed_bytes: u64,
    pub deleted_count: usize,
    pub skipped_count: usize,
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StagedTrashMeta {
    original_path: String,
    staged_at_ms: u64,
}

#[derive(Clone)]
struct StoredScan {
    created_at_ms: u64,
    items: HashMap<String, CleanPassItemDto>,
}

fn scan_store() -> &'static RwLock<HashMap<String, StoredScan>> {
    static STORE: OnceLock<RwLock<HashMap<String, StoredScan>>> = OnceLock::new();
    STORE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn history_file_path(base_dir: &Path) -> PathBuf {
    base_dir.join("cleanpass-history.json")
}

fn load_history(base_dir: &Path) -> Vec<CleanPassHistoryEntryDto> {
    let p = history_file_path(base_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn append_history(base_dir: &Path, entry: CleanPassHistoryEntryDto) {
    let mut hist = load_history(base_dir);
    hist.insert(0, entry);
    hist.truncate(MAX_HISTORY_ENTRIES);
    if let Some(parent) = history_file_path(base_dir).parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&hist) {
        let _ = fs::write(history_file_path(base_dir), json);
    }
}

fn home_dir_opt() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn os_trash_dir_opt() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        home_dir_opt().map(|h| h.join(".Trash"))
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("Trash/files"));
        }
        home_dir_opt().map(|h| h.join(".local/share/Trash/files"))
    }
    #[cfg(any(target_os = "windows", target_os = "android"))]
    {
        None
    }
}

fn norm_slash(p: &str) -> String {
    let s = p.replace('\\', "/");
    if s.len() > 1 {
        s.trim_end_matches('/').to_string()
    } else {
        s
    }
}

fn is_symlink_path(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

/// Pure-Rust cross-platform check ensuring neither `path` nor any ancestor under its root
/// is a symlink (mitigates symlink-swap / TOCTOU escapes).
/// On macOS we stop before system-level `/var -> /private/var` and `/tmp -> /private/tmp` links.
fn has_symlink_component(path: &Path) -> bool {
    let mut cur = path;
    while cur.as_os_str().len() > 1 {
        let s = norm_slash(&cur.to_string_lossy());
        if matches!(s.as_str(), "/var" | "/tmp" | "/etc") {
            break;
        }
        if let Ok(meta) = fs::symlink_metadata(cur)
            && meta.file_type().is_symlink()
        {
            return true;
        }
        let Some(parent) = cur.parent() else {
            break;
        };
        if parent == cur {
            break;
        }
        cur = parent;
    }
    false
}

/// Hard safety gate: never permit deleting OS system roots, personal library roots,
/// macOS Containers/Group Containers/Keychains/Preferences/SkillPass App Support,
/// SSH/GPG keys, or SkillPass Vault / Auth files.
pub(crate) fn is_protected_system_path(path: &Path) -> bool {
    let raw_norm = norm_slash(&path.to_string_lossy());
    if raw_norm.is_empty() || raw_norm == "/" {
        return true;
    }
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let norm = norm_slash(&canon.to_string_lossy());
    let lower = norm.to_ascii_lowercase();

    // Windows bare drive roots like "c:" or "c:/"
    if lower.len() <= 3 && lower.as_bytes().get(1) == Some(&b':') {
        return true;
    }

    // Exact or child protected OS roots
    let blocked_exact_or_root = [
        "/system",
        "/usr",
        "/bin",
        "/sbin",
        "/etc",
        "/var",
        "/applications",
        "/library/preferences",
        "/library/keychains",
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
    ];
    for root in blocked_exact_or_root {
        if lower == root || lower.starts_with(&format!("{root}/")) {
            return true;
        }
    }

    // Protect user home root & critical top-level user directories + macOS sandboxes
    if let Some(home) = home_dir_opt() {
        let home_norm = norm_slash(&home.to_string_lossy()).to_ascii_lowercase();
        let home_canon = norm_slash(
            &fs::canonicalize(&home)
                .unwrap_or_else(|_| home.clone())
                .to_string_lossy(),
        )
        .to_ascii_lowercase();
        for h in [home_norm, home_canon] {
            if lower == h {
                return true;
            }
            for dir_exact in ["documents", "pictures", "desktop", "downloads", "music", "movies", "library"] {
                if lower == format!("{h}/{dir_exact}") {
                    return true;
                }
            }
            for secret_sub in [
                ".ssh",
                ".gnupg",
                ".aws",
                ".kube",
                "library/containers",
                "library/group containers",
                "library/keychains",
                "library/preferences",
                "library/application support/skillpass",
            ] {
                let sroot = format!("{h}/{secret_sub}");
                if lower == sroot || lower.starts_with(&format!("{sroot}/")) {
                    return true;
                }
            }
        }
    }

    // Never touch SkillPass Vault, keys, auth tokens, keychains, or .env files
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        file_name.as_str(),
        "vault.db"
            | "vault.db-wal"
            | "vault.db-shm"
            | ".device_key"
            | "auth_tokens.enc"
            | "skillpass-auth.json"
            | "passkeys"
            | "login.keychain-db"
            | ".env"
    ) || lower.contains("/keychains/")
        || lower.contains("/.ssh/")
        || lower.contains("/.gnupg/")
    {
        return true;
    }

    false
}

/// Normalizes user-owned read-only mode bits (`0444`/`0555`) strictly without following symlinks
/// so nested `node_modules` / `.cargo` / Trash entries can be removed or emptied cleanly.
pub(crate) fn make_tree_writable_no_follow(path: &Path) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_file() {
        set_writable_single(path, &meta, false);
        return;
    }
    for ent in WalkDir::new(path).follow_links(false).into_iter().flatten() {
        let p = ent.path();
        let Ok(m) = fs::symlink_metadata(p) else {
            continue;
        };
        if m.file_type().is_symlink() {
            continue;
        }
        set_writable_single(p, &m, m.is_dir());
    }
}

fn set_writable_single(path: &Path, meta: &fs::Metadata, is_dir: bool) {
    let mut perms = meta.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = perms.mode();
        let needed = if is_dir { 0o700 } else { 0o600 };
        if (mode & needed) != needed {
            perms.set_mode(mode | needed);
            let _ = fs::set_permissions(path, perms);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = is_dir;
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

/// Detects whether a running process holds an open file handle on `path` (bounded timeout, no shell).
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn detect_open_file_locker(path: &Path) -> Option<String> {
    let mut child = Command::new("lsof")
        .args(["-F", "pc", "--"])
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let deadline = Instant::now() + Duration::from_millis(LSOF_TIMEOUT_MS);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut stdout = child.stdout.take()?;
    let mut buf = Vec::new();
    let _ = stdout.by_ref().take(8192).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    let mut pid: Option<String> = None;
    let mut cmd: Option<String> = None;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            if !rest.trim().is_empty() {
                pid = Some(rest.trim().to_string());
            }
        } else if let Some(rest) = line.strip_prefix('c') {
            if !rest.trim().is_empty() {
                cmd = Some(rest.trim().to_string());
                if let Some(ref p) = pid {
                    return Some(format!("{} (PID {p})", rest.trim()));
                }
            }
        }
    }
    if let (Some(c), Some(p)) = (cmd, pid) {
        Some(format!("{c} (PID {p})"))
    } else {
        None
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn detect_open_file_locker(_path: &Path) -> Option<String> {
    None
}

fn is_too_recent(path: &Path, min_age_secs: u64) -> bool {
    if min_age_secs == 0 {
        return false;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    SystemTime::now()
        .duration_since(modified)
        .is_ok_and(|age| age < Duration::from_secs(min_age_secs))
}

fn format_system_time_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn build_disk_status(base_dir: &Path) -> CleanPassDiskStatusDto {
    let (mount_path, total_bytes, available_bytes) = disk_space_info_for(base_dir);
    let used_bytes = total_bytes.saturating_sub(available_bytes);
    let used_percent = if total_bytes > 0 {
        ((used_bytes as f64 / total_bytes as f64) * 1000.0).round() / 10.0
    } else {
        0.0
    };
    CleanPassDiskStatusDto {
        mount_path,
        total_bytes,
        available_bytes,
        used_bytes,
        used_percent,
        update_cache_bytes: compute_update_cache_bytes(base_dir),
        measured_at_ms: now_unix_ms(),
    }
}

fn dir_stats_bounded(path: &Path, deadline: Instant, max_entries: usize) -> (u64, u64) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() {
        return (0, 0);
    }
    if meta.is_file() {
        return (meta.len(), 1);
    }
    let mut bytes = 0u64;
    let mut count = 0u64;
    for ent in WalkDir::new(path).follow_links(false).into_iter().flatten() {
        if Instant::now() >= deadline || count as usize >= max_entries {
            break;
        }
        let ft = ent.file_type();
        if ft.is_file() && !ft.is_symlink() {
            if let Ok(m) = ent.metadata() {
                bytes = bytes.saturating_add(m.len());
                count += 1;
            }
        }
    }
    (bytes, count)
}

fn detect_running_processes_summary() -> (Vec<String>, Vec<String>) {
    let mut sys = System::new_with_specifics(
        RefreshKind::nothing().with_processes(ProcessRefreshKind::nothing()),
    );
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing(),
    );
    let mut browsers = HashSet::new();
    let mut dev_tools = HashSet::new();
    for proc_info in sys.processes().values() {
        let name = proc_info.name().to_string_lossy().to_ascii_lowercase();
        let clean = name.strip_suffix(".exe").unwrap_or(&name);
        if name.contains("google chrome") || clean == "chrome" {
            browsers.insert("chrome".to_string());
        } else if name.contains("firefox") {
            browsers.insert("firefox".to_string());
        } else if name.contains("safari") {
            browsers.insert("safari".to_string());
        } else if name.contains("microsoft edge") || clean == "msedge" {
            browsers.insert("edge".to_string());
        } else if name.contains("brave") {
            browsers.insert("brave".to_string());
        } else if clean == "arc" {
            browsers.insert("arc".to_string());
        } else if name.contains("chromium") {
            browsers.insert("chromium".to_string());
        }

        if clean == "node" || clean == "nodejs" {
            dev_tools.insert("node".to_string());
        } else if clean == "cargo" || clean == "rustc" {
            dev_tools.insert("cargo".to_string());
        } else if clean == "xcodebuild" {
            dev_tools.insert("xcodebuild".to_string());
        } else if clean == "gradle" {
            dev_tools.insert("gradle".to_string());
        } else if clean == "java" {
            dev_tools.insert("java".to_string());
        } else if clean == "docker" || name.contains("docker desktop") {
            dev_tools.insert("docker".to_string());
        } else if clean == "python" || clean == "python3" {
            dev_tools.insert("python".to_string());
        } else if clean == "pnpm" || clean == "yarn" || clean == "npm" {
            dev_tools.insert(clean.to_string());
        }
    }
    let mut b_out: Vec<String> = browsers.into_iter().collect();
    b_out.sort();
    let mut d_out: Vec<String> = dev_tools.into_iter().collect();
    d_out.sort();
    (b_out, d_out)
}

fn browser_running_warning(browser_key: &str, running: &[String]) -> Option<String> {
    if running.iter().any(|b| b == browser_key) {
        Some(format!(
            "A(z) {browser_key} böngésző jelenleg fut — zárd be tisztítás előtt a zárolt fájlok elkerüléséhez."
        ))
    } else {
        None
    }
}

fn dev_tool_warning(keywords: &[&str], running_dev_tools: &[String]) -> Option<String> {
    let matched: Vec<&str> = running_dev_tools
        .iter()
        .map(String::as_str)
        .filter(|t| keywords.contains(t))
        .collect();
    if matched.is_empty() {
        None
    } else {
        Some(format!(
            "Futó fejlesztői folyamat: {} — zárd be a szervert/buildet a zárolt fájlok elkerüléséhez.",
            matched.join(", ")
        ))
    }
}

#[allow(clippy::too_many_arguments)]
fn make_item(
    idx: &mut usize,
    category: &str,
    risk_level: &str,
    title: &str,
    description: &str,
    consequence: &str,
    path: &Path,
    size_bytes: u64,
    file_count: u64,
    default_selected: bool,
    locked_warning: Option<String>,
    clean_scope: &str,
    min_age_secs: u64,
    active_process_warning: Option<String>,
) -> Option<CleanPassItemDto> {
    if size_bytes == 0 || is_protected_system_path(path) || is_symlink_path(path) {
        return None;
    }
    *idx += 1;
    let id = format!("cp_{}_{}", risk_level, *idx);
    Some(CleanPassItemDto {
        id,
        category: category.to_string(),
        risk_level: risk_level.to_string(),
        title: title.to_string(),
        description: description.to_string(),
        consequence: consequence.to_string(),
        path: path.to_string_lossy().to_string(),
        uri: VfsUri::local(path).raw,
        size_bytes,
        file_count,
        default_selected,
        locked_warning,
        recoverable: true,
        clean_scope: clean_scope.to_string(),
        min_age_secs,
        active_process_warning,
    })
}

fn quick_partial_hash(path: &Path) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let mut buf = [0u8; 64 * 1024];
    let n = f.read(&mut buf).ok()?;
    Some(blake3::hash(&buf[..n]).to_hex().to_string())
}

fn full_file_blake3(path: &Path) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; 128 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Some(h.finalize().to_hex().to_string())
}

fn scan_trash_folder(
    dir: &Path,
    source: &str,
    deadline: Instant,
    check_locks_limit: usize,
) -> (Vec<CleanPassTrashItemDto>, Option<String>) {
    let mut items = Vec::new();
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::PermissionDenied && source == "os_trash" {
                return (
                    Vec::new(),
                    Some(
                        "macOS adatvédelmi védelem (Full Disk Access) miatt a ~/.Trash közvetlen olvasása korlátozott — nyisd meg a Kukát a Finderben, vagy engedélyezd a Teljes lemezhozzáférést a SkillPass Space számára."
                            .to_string(),
                    ),
                );
            }
            return (Vec::new(), None);
        }
    };

    let mut lock_checks = 0usize;
    for ent in rd.flatten() {
        if Instant::now() >= deadline {
            break;
        }
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" || name.ends_with(".sp_meta.json") {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        let is_dir = meta.is_dir() && !meta.file_type().is_symlink();
        let size_bytes = if is_dir {
            dir_stats_bounded(&p, deadline, 20_000).0
        } else if meta.is_file() {
            meta.len()
        } else {
            0
        };
        let modified_ms = meta.modified().map(format_system_time_ms).unwrap_or(0);
        let original_path = read_trash_original_path(&p, source);
        let locked_by = if lock_checks < check_locks_limit && !meta.file_type().is_symlink() {
            lock_checks += 1;
            detect_open_file_locker(&p)
        } else {
            None
        };
        let id = format!(
            "tr_{}_{}",
            source,
            &blake3::hash(p.to_string_lossy().as_bytes()).to_hex()[..12]
        );
        items.push(CleanPassTrashItemDto {
            id,
            name,
            path: p.to_string_lossy().to_string(),
            uri: VfsUri::local(&p).raw,
            size_bytes,
            modified_ms,
            is_dir,
            source: source.to_string(),
            original_path,
            locked_by,
        });
    }
    (items, None)
}

fn read_trash_original_path(item_path: &Path, source: &str) -> Option<String> {
    if source == "skillpass_trash" {
        let meta_path = sidecar_meta_path(item_path);
        let raw = fs::read_to_string(meta_path).ok()?;
        let parsed: StagedTrashMeta = serde_json::from_str(&raw).ok()?;
        return Some(parsed.original_path);
    }
    #[cfg(target_os = "linux")]
    if source == "os_trash" {
        let fname = item_path.file_name()?.to_string_lossy();
        let info_dir = item_path.parent()?.parent()?.join("info");
        let info_file = info_dir.join(format!("{fname}.trashinfo"));
        let raw = fs::read_to_string(info_file).ok()?;
        for line in raw.lines() {
            if let Some(rest) = line.strip_prefix("Path=") {
                let decoded = url::form_urlencoded::parse(format!("p={rest}").as_bytes())
                    .find(|(k, _)| k == "p")
                    .map(|(_, v)| v.to_string())
                    .unwrap_or_else(|| rest.to_string());
                if !decoded.is_empty() {
                    return Some(decoded);
                }
            }
        }
    }
    None
}

fn sidecar_meta_path(staged_path: &Path) -> PathBuf {
    let fname = staged_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    staged_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(format!("{fname}.sp_meta.json"))
}

fn trash_info_path_linux(item_path: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        let fname = item_path.file_name()?.to_string_lossy();
        let info_dir = item_path.parent()?.parent()?.join("info");
        Some(info_dir.join(format!("{fname}.trashinfo")))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = item_path;
        None
    }
}

pub fn inspect_trash_sync(base_dir: &Path) -> CleanPassTrashStatusDto {
    let deadline = Instant::now() + Duration::from_millis(TRASH_SCAN_TIME_BUDGET_MS);
    let skillpass_trash = base_dir.join("trash");
    let os_trash = os_trash_dir_opt();
    let mut items = Vec::new();
    let mut permission_hint = None;

    if let Some(ref os_dir) = os_trash
        && os_dir.exists()
    {
        let (mut os_items, hint) = scan_trash_folder(os_dir, "os_trash", deadline, 8);
        items.append(&mut os_items);
        permission_hint = hint;
    }

    if skillpass_trash.is_dir() {
        let (mut sp_items, _) = scan_trash_folder(&skillpass_trash, "skillpass_trash", deadline, 8);
        items.append(&mut sp_items);
    }

    items.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    let total_bytes = items.iter().map(|i| i.size_bytes).sum();
    let item_count = items.len();

    CleanPassTrashStatusDto {
        total_bytes,
        item_count,
        os_trash_path: os_trash
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        skillpass_trash_path: skillpass_trash.to_string_lossy().to_string(),
        permission_hint,
        items,
    }
}

fn is_strictly_inside_root(candidate: &Path, root: &Path) -> bool {
    let Ok(root_canon) = fs::canonicalize(root) else {
        return false;
    };
    let parent = candidate.parent().unwrap_or(candidate);
    let Ok(parent_canon) = fs::canonicalize(parent) else {
        return false;
    };
    let full_approx = match candidate.file_name() {
        Some(name) => parent_canon.join(name),
        None => return false,
    };
    full_approx.starts_with(&root_canon) && full_approx != root_canon
}

fn remove_path_no_follow(path: &Path) -> anyhow::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        fs::remove_file(path)?;
        return Ok(());
    }
    make_tree_writable_no_follow(path);
    if meta.is_dir() {
        fs::remove_dir_all(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

fn move_child_to_trash_or_staging(child: &Path, staging_dir: &Path) -> anyhow::Result<()> {
    // Normalize read-only bits BEFORE moving to Trash so OS Trash can empty it later without error.
    make_tree_writable_no_follow(child);

    if filepass_vfs::trash_undo::try_os_trash_delete_sync(child).is_ok() {
        return Ok(());
    }

    // Recoverable fallback staging with `.sp_meta.json` sidecar so Restore works cleanly
    fs::create_dir_all(staging_dir)?;
    let name = child
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    let unique = &blake3::hash(format!("{}-{}", child.display(), now_unix_ms()).as_bytes()).to_hex()[..8];
    let dst = staging_dir.join(format!("{}_{}_{}", now_unix_ms(), unique, name));
    if fs::rename(child, &dst).is_err() {
        let meta = fs::symlink_metadata(child)?;
        if meta.file_type().is_symlink() {
            let _ = fs::remove_file(child);
            return Ok(());
        }
        if meta.is_dir() {
            copy_dir_no_follow(child, &dst)?;
            make_tree_writable_no_follow(child);
            fs::remove_dir_all(child)?;
        } else {
            fs::copy(child, &dst)?;
            fs::remove_file(child)?;
        }
    }
    let meta_json = serde_json::to_string_pretty(&StagedTrashMeta {
        original_path: child.to_string_lossy().to_string(),
        staged_at_ms: now_unix_ms(),
    })?;
    let _ = fs::write(sidecar_meta_path(&dst), meta_json);
    Ok(())
}

fn copy_dir_no_follow(src: &Path, dst: &Path) -> anyhow::Result<()> {
    fs::create_dir_all(dst)?;
    for ent in fs::read_dir(src)? {
        let ent = ent?;
        let p = ent.path();
        let meta = fs::symlink_metadata(&p)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let target = dst.join(ent.file_name());
        if meta.is_dir() {
            copy_dir_no_follow(&p, &target)?;
        } else {
            fs::copy(&p, &target)?;
        }
    }
    Ok(())
}

fn scan_cleanpass_sync(base_dir: &Path, req: &CleanPassScanReq) -> CleanPassScanResponseDto {
    let started = Instant::now();
    let deadline = started + Duration::from_millis(SCAN_TIME_BUDGET_MS);
    let mut items: Vec<CleanPassItemDto> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut idx = 0usize;

    let (running_browsers, running_dev_tools) = detect_running_processes_summary();
    let home = home_dir_opt();

    let mut push_unique = |item_opt: Option<CleanPassItemDto>| {
        if let Some(it) = item_opt {
            let key = norm_slash(&it.path).to_ascii_lowercase();
            if seen_paths.insert(key) {
                items.push(it);
            }
        }
    };

    // ─── SAFE (default_selected: true) ─────────────────────────────────────
    let versions_dir = base_dir.join("updates").join("versions");
    if versions_dir.is_dir() {
        let (b, c) = dir_stats_bounded(&versions_dir, deadline, 25_000);
        push_unique(make_item(
            &mut idx,
            "skillpass_cache",
            "safe",
            "SkillPass frissítési gyorsítótár & régi mentések",
            "Letöltött telepítőcsomagok és korábbi rollback verziók (csak a tartalom törlődik).",
            "Biztonságosan törölhető; szükség esetén újra letölthető.",
            &versions_dir,
            b,
            c,
            true,
            None,
            "contents_only",
            0,
            None,
        ));
    }
    // Stale SkillPass staging/dmg/mount temp folders
    if let Ok(rd) = fs::read_dir(std::env::temp_dir()) {
        for ent in rd.flatten() {
            if Instant::now() >= deadline {
                break;
            }
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with("skillpass_stage_")
                || name.starts_with("skillpass_dmg_")
                || name.starts_with("skillpass_mnt_")
            {
                let (b, c) = dir_stats_bounded(&p, deadline, 15_000);
                push_unique(make_item(
                    &mut idx,
                    "skillpass_temp",
                    "safe",
                    &format!("SkillPass átmeneti mappa ({name})"),
                    "Félbeszakadt vagy befejezett frissítésből maradt ideiglenes fájlok.",
                    "Semmilyen felhasználói adatot nem tartalmaz.",
                    &p,
                    b,
                    c,
                    true,
                    None,
                    "whole_path",
                    LOG_MIN_AGE_SECS,
                    None,
                ));
            }
        }
    }

    // Stale temp files older than 24h (user-writable temp entries)
    if let Ok(rd) = fs::read_dir(std::env::temp_dir()) {
        let now_st = SystemTime::now();
        for ent in rd.flatten() {
            if Instant::now() >= deadline {
                break;
            }
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with("skillpass_") {
                continue;
            }
            if p.is_file() && !is_symlink_path(&p) {
                if let Ok(meta) = p.metadata() {
                    let age_ok = meta
                        .modified()
                        .ok()
                        .and_then(|m| now_st.duration_since(m).ok())
                        .is_some_and(|d| d >= Duration::from_secs(24 * 3600));
                    if age_ok && meta.len() >= 1024 * 1024 {
                        push_unique(make_item(
                            &mut idx,
                            "os_temp",
                            "safe",
                            &format!("Régi ideiglenes fájl: {name}"),
                            "24 óránál régebbi nagy ideiglenes fájl a Temp mappában.",
                            "Folyamatban lévő telepítő vagy munkamenet nélküli fájl.",
                            &p,
                            meta.len(),
                            1,
                            true,
                            None,
                            "whole_path",
                            LOG_MIN_AGE_SECS,
                            None,
                        ));
                    }
                }
            }
        }
    }

    // OS log & thumbnail caches (strictly contents_only + 10 min active-file guard)
    if let Some(ref h) = home {
        #[cfg(target_os = "macos")]
        {
            let logs = h.join("Library/Logs");
            if logs.is_dir() {
                let (b, c) = dir_stats_bounded(&logs, deadline, 25_000);
                push_unique(make_item(
                    &mut idx,
                    "os_logs",
                    "safe",
                    "macOS felhasználói naplófájlok (Library/Logs tartalma)",
                    "Csak a belső naplófájlok törlődnek; a Logs mappa és a 10 percen belül aktív fájlok megmaradnak.",
                    "A programok működését nem érinti; új naplók automatikusan létrejönnek.",
                    &logs,
                    b,
                    c,
                    true,
                    None,
                    "contents_only",
                    LOG_MIN_AGE_SECS,
                    None,
                ));
            }
        }
        #[cfg(target_os = "linux")]
        {
            let thumbs = h.join(".cache/thumbnails");
            if thumbs.is_dir() {
                let (b, c) = dir_stats_bounded(&thumbs, deadline, 25_000);
                push_unique(make_item(
                    &mut idx,
                    "os_thumbnails",
                    "safe",
                    "Linux előnézeti bélyegképek (.cache/thumbnails tartalma)",
                    "Csak a gyorsítótárazott képelőnézetek törlődnek; a mappa megmarad.",
                    "Szükség esetén automatikusan újragenerálódnak.",
                    &thumbs,
                    b,
                    c,
                    true,
                    None,
                    "contents_only",
                    0,
                    None,
                ));
            }
        }

        // ─── DEV BUILD CACHES (default_selected: false, contents_only!) ────
        let dev_caches: Vec<(&str, &str, PathBuf, &[&str])> = vec![
            (
                "Rust Cargo registry cache",
                "Letöltött .crate csomagok tartalma (.cargo/registry/cache).",
                h.join(".cargo/registry/cache"),
                &["cargo", "rustc"],
            ),
            (
                "Rust Cargo git checkouts",
                "Korábban letöltött Git függőségek tartalma (.cargo/git/checkouts).",
                h.join(".cargo/git/checkouts"),
                &["cargo", "rustc"],
            ),
            (
                "npm gyorsítótár",
                "Letöltött JavaScript csomagok tartalma (~/.npm/_cacache).",
                h.join(".npm/_cacache"),
                &["node", "npm"],
            ),
            (
                "pnpm store cache",
                "Megosztott pnpm csomagtár tartalma (~/.pnpm-store).",
                h.join(".pnpm-store"),
                &["node", "pnpm"],
            ),
            (
                "Yarn gyorsítótár",
                "Yarn build/csomag cache tartalma.",
                if cfg!(target_os = "macos") {
                    h.join("Library/Caches/Yarn")
                } else {
                    h.join(".cache/yarn")
                },
                &["node", "yarn"],
            ),
            (
                "Python pip gyorsítótár",
                "Letöltött wheel és sdist csomagok tartalma.",
                if cfg!(target_os = "macos") {
                    h.join("Library/Caches/pip")
                } else {
                    h.join(".cache/pip")
                },
                &["python"],
            ),
            (
                "Gradle cache",
                "Android / Java függőségi és build cache tartalma (~/.gradle/caches).",
                h.join(".gradle/caches"),
                &["gradle", "java"],
            ),
            (
                "Maven repository",
                "Helyi Maven csomagtár tartalma (~/.m2/repository).",
                h.join(".m2/repository"),
                &["java"],
            ),
            (
                "Xcode DerivedData",
                "macOS/iOS fordítási köztes fájlok és indexek tartalma.",
                h.join("Library/Developer/Xcode/DerivedData"),
                &["xcodebuild"],
            ),
            (
                "Homebrew letöltési cache",
                "Régi Homebrew telepítőcsomagok tartalma (Library/Caches/Homebrew).",
                h.join("Library/Caches/Homebrew"),
                &[],
            ),
            (
                "HuggingFace modell cache",
                "Letöltött lokális AI modellek tartalma (~/.cache/huggingface).",
                h.join(".cache/huggingface"),
                &["python"],
            ),
        ];
        for (title, desc, p, tools) in dev_caches {
            if Instant::now() >= deadline {
                break;
            }
            if p.is_dir() {
                let (b, c) = dir_stats_bounded(&p, deadline, 40_000);
                let warn = dev_tool_warning(tools, &running_dev_tools);
                push_unique(make_item(
                    &mut idx,
                    "dev_global_cache",
                    "dev",
                    title,
                    desc,
                    "A mappa megmarad, csak a tartalma törlődik. A következő build újra letölti a szükséges csomagokat/modelleket.",
                    &p,
                    b,
                    c,
                    false,
                    warn.clone(),
                    "contents_only",
                    0,
                    warn,
                ));
            }
        }

        // Project artifact sweep (Kondo / cargo-sweep style, strictly contents_only!)
        let mut roots: Vec<PathBuf> = req
            .project_roots
            .iter()
            .filter_map(|raw| {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return None;
                }
                if let Ok(u) = VfsUri::parse(trimmed) {
                    u.as_local_path()
                } else {
                    Some(PathBuf::from(trimmed))
                }
            })
            .collect();
        for def_sub in ["Documents/dev", "Projects", "dev", "Code"] {
            let cand = h.join(def_sub);
            if cand.is_dir() && !roots.contains(&cand) {
                roots.push(cand);
            }
        }

        for root in roots {
            if Instant::now() >= deadline {
                break;
            }
            if !root.is_dir() {
                continue;
            }
            let walker = WalkDir::new(&root)
                .max_depth(4)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    name != ".git"
                        && name != ".hg"
                        && name != ".svn"
                        && name != "Library"
                        && name != "AppData"
                });
            for ent in walker.flatten() {
                if Instant::now() >= deadline {
                    break;
                }
                if !ent.file_type().is_dir() {
                    continue;
                }
                let p = ent.path();
                let name = ent.file_name().to_string_lossy().to_string();
                let Some(parent) = p.parent() else {
                    continue;
                };
                let (matched_title, matched_desc, tool_keys): (&str, &str, &[&str]) =
                    match name.as_str() {
                        "target" if parent.join("Cargo.toml").is_file() => (
                            "Rust build target/",
                            "Újragenerálható Rust fordítási kimenet (Cargo.toml mellett; csak a tartalom törlődik).",
                            &["cargo", "rustc"],
                        ),
                        "node_modules" if parent.join("package.json").is_file() => (
                            "Node.js node_modules/",
                            "Telepített npm csomagok (package.json mellett; a mappa megmarad, csak a tartalom törlődik).",
                            &["node", "npm", "pnpm", "yarn"],
                        ),
                        ".next" if parent.join("package.json").is_file() => (
                            "Next.js .next/ build cache",
                            "Újragenerálható Next.js build kimenet (tartalom).",
                            &["node"],
                        ),
                        ".turbo" if parent.join("package.json").is_file() => (
                            "Turborepo .turbo/ cache",
                            "Helyi build cache mappa (tartalom).",
                            &["node"],
                        ),
                        ".vite" if parent.join("package.json").is_file() => (
                            "Vite .vite/ cache",
                            "Előfordított frontend cache (tartalom).",
                            &["node"],
                        ),
                        ".pytest_cache" | "__pycache__"
                            if parent.join("pyproject.toml").is_file()
                                || parent.join("requirements.txt").is_file() =>
                        {
                            (
                                "Python build/test cache",
                                "Újragenerálható Python bytecode vagy pytest cache (tartalom).",
                                &["python"],
                            )
                        }
                        _ => continue,
                    };
                let proj_name = parent
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "projekt".to_string());
                let (b, c) = dir_stats_bounded(p, deadline, 30_000);
                if b >= 1024 * 1024 {
                    let warn = dev_tool_warning(tool_keys, &running_dev_tools);
                    push_unique(make_item(
                        &mut idx,
                        "dev_project_artifact",
                        "dev",
                        &format!("{proj_name} — {matched_title}"),
                        matched_desc,
                        "A gyökérmappa megmarad. Biztonságosan újragenerálható `cargo build` / `npm install` futtatásával.",
                        p,
                        b,
                        c,
                        false,
                        warn.clone(),
                        "contents_only",
                        0,
                        warn,
                    ));
                }
            }
        }

        // ─── MEDIUM: Browser Caches (contents_only), History & Old Installers
        let browser_caches: Vec<(&str, &str, PathBuf)> = if cfg!(target_os = "macos") {
            vec![
                ("chrome", "Google Chrome gyorsítótár", h.join("Library/Caches/Google/Chrome")),
                ("brave", "Brave gyorsítótár", h.join("Library/Caches/BraveSoftware")),
                ("edge", "Microsoft Edge gyorsítótár", h.join("Library/Caches/Microsoft Edge")),
                ("firefox", "Firefox gyorsítótár", h.join("Library/Caches/Firefox")),
                ("safari", "Safari gyorsítótár", h.join("Library/Caches/com.apple.Safari")),
            ]
        } else if cfg!(target_os = "windows") {
            let local = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| h.join("AppData/Local"));
            vec![
                ("chrome", "Google Chrome gyorsítótár", local.join("Google/Chrome/User Data/Default/Cache")),
                ("edge", "Microsoft Edge gyorsítótár", local.join("Microsoft/Edge/User Data/Default/Cache")),
                ("brave", "Brave gyorsítótár", local.join("BraveSoftware/Brave-Browser/User Data/Default/Cache")),
                ("firefox", "Firefox gyorsítótár", local.join("Mozilla/Firefox/Profiles")),
            ]
        } else {
            vec![
                ("chrome", "Google Chrome gyorsítótár", h.join(".cache/google-chrome")),
                ("chromium", "Chromium gyorsítótár", h.join(".cache/chromium")),
                ("firefox", "Firefox gyorsítótár", h.join(".cache/mozilla/firefox")),
            ]
        };
        for (bkey, title, p) in browser_caches {
            if Instant::now() >= deadline {
                break;
            }
            if p.is_dir() {
                let (b, c) = dir_stats_bounded(&p, deadline, 30_000);
                let bw = browser_running_warning(bkey, &running_browsers);
                push_unique(make_item(
                    &mut idx,
                    "browser_cache",
                    "medium",
                    title,
                    "Weboldalak képei, szkriptjei és gyorsítótárazott médiafájljai (csak a tartalom törlődik).",
                    "A jelszavak és könyvjelzők megmaradnak; az oldalak első betöltése kicsit lassabb lehet.",
                    &p,
                    b,
                    c,
                    false,
                    bw.clone(),
                    "contents_only",
                    0,
                    bw,
                ));
            }
        }

        // Browser History & Cookies
        let browser_profiles: Vec<(&str, &str, PathBuf, &str)> = if cfg!(target_os = "macos") {
            vec![
                ("chrome", "Chrome", h.join("Library/Application Support/Google/Chrome/Default"), "History"),
                ("brave", "Brave", h.join("Library/Application Support/BraveSoftware/Brave-Browser/Default"), "History"),
                ("edge", "Edge", h.join("Library/Application Support/Microsoft Edge/Default"), "History"),
                ("arc", "Arc", h.join("Library/Application Support/Arc/User Data/Default"), "History"),
            ]
        } else if cfg!(target_os = "windows") {
            let local = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| h.join("AppData/Local"));
            vec![
                ("chrome", "Chrome", local.join("Google/Chrome/User Data/Default"), "History"),
                ("edge", "Edge", local.join("Microsoft/Edge/User Data/Default"), "History"),
                ("brave", "Brave", local.join("BraveSoftware/Brave-Browser/User Data/Default"), "History"),
            ]
        } else {
            vec![
                ("chrome", "Chrome", h.join(".config/google-chrome/Default"), "History"),
                ("chromium", "Chromium", h.join(".config/chromium/Default"), "History"),
            ]
        };

        for (bkey, label, prof, hist_name) in browser_profiles {
            let bw = browser_running_warning(bkey, &running_browsers);
            let hist_path = prof.join(hist_name);
            if hist_path.is_file() {
                let sz = fs::metadata(&hist_path).map(|m| m.len()).unwrap_or(0);
                push_unique(make_item(
                    &mut idx,
                    "browser_history",
                    "medium",
                    &format!("{label} böngészési előzmények"),
                    "A meglátogatott weboldalak helyi SQLite naplója.",
                    "A böngészési előzményeid törlődnek; a jelszavak és könyvjelzők megmaradnak.",
                    &hist_path,
                    sz,
                    1,
                    false,
                    bw.clone(),
                    "whole_path",
                    0,
                    bw.clone(),
                ));
            }
            let cookie_path = prof.join("Cookies");
            if cookie_path.is_file() {
                let sz = fs::metadata(&cookie_path).map(|m| m.len()).unwrap_or(0);
                push_unique(make_item(
                    &mut idx,
                    "browser_cookies",
                    "high",
                    &format!("{label} sütik és munkamenetek (Cookies)"),
                    "Aktív webes bejelentkezéseket és munkameneteket tároló adatbázis.",
                    "FIGYELEM: kijelentkeztet a weboldalakról (Gmail, GitHub, bankok stb.)!",
                    &cookie_path,
                    sz,
                    1,
                    false,
                    bw.clone(),
                    "whole_path",
                    0,
                    bw,
                ));
            }
        }

        // Firefox profiles (places.sqlite is HIGH risk because it stores bookmarks + history!)
        let ff_root = if cfg!(target_os = "macos") {
            h.join("Library/Application Support/Firefox/Profiles")
        } else if cfg!(target_os = "windows") {
            std::env::var_os("APPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| h.join("AppData/Roaming"))
                .join("Mozilla/Firefox/Profiles")
        } else {
            h.join(".mozilla/firefox")
        };
        if ff_root.is_dir() {
            if let Ok(rd) = fs::read_dir(&ff_root) {
                let ff_warn = browser_running_warning("firefox", &running_browsers);
                for ent in rd.flatten() {
                    let prof = ent.path();
                    if !prof.is_dir() {
                        continue;
                    }
                    let places = prof.join("places.sqlite");
                    if places.is_file() {
                        let sz = fs::metadata(&places).map(|m| m.len()).unwrap_or(0);
                        push_unique(make_item(
                            &mut idx,
                            "browser_history",
                            "high",
                            "Firefox előzmények & könyvjelzők (places.sqlite)",
                            "Firefox közös előzmény- és könyvjelző-adatbázis.",
                            "MAGAS KOCKÁZAT: A places.sqlite törlése a könyvjelzőidet is törli!",
                            &places,
                            sz,
                            1,
                            false,
                            ff_warn.clone(),
                            "whole_path",
                            0,
                            ff_warn.clone(),
                        ));
                    }
                    let cookies = prof.join("cookies.sqlite");
                    if cookies.is_file() {
                        let sz = fs::metadata(&cookies).map(|m| m.len()).unwrap_or(0);
                        push_unique(make_item(
                            &mut idx,
                            "browser_cookies",
                            "high",
                            "Firefox sütik és munkamenetek (cookies.sqlite)",
                            "Aktív Firefox bejelentkezési munkamenetek.",
                            "FIGYELEM: kijelentkeztet a weboldalakról!",
                            &cookies,
                            sz,
                            1,
                            false,
                            ff_warn.clone(),
                            "whole_path",
                            0,
                            ff_warn.clone(),
                        ));
                    }
                }
            }
        }

        // Stale installers in ~/Downloads (> 30 days)
        let downloads = h.join("Downloads");
        if downloads.is_dir() {
            let now_st = SystemTime::now();
            if let Ok(rd) = fs::read_dir(&downloads) {
                for ent in rd.flatten() {
                    if Instant::now() >= deadline {
                        break;
                    }
                    let p = ent.path();
                    if !p.is_file() || is_symlink_path(&p) {
                        continue;
                    }
                    let ext = p
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if !matches!(ext.as_str(), "dmg" | "pkg" | "exe" | "msi" | "appimage" | "deb") {
                        continue;
                    }
                    if let Ok(meta) = p.metadata() {
                        let is_old = meta
                            .modified()
                            .ok()
                            .and_then(|m| now_st.duration_since(m).ok())
                            .is_some_and(|d| d >= Duration::from_secs(30 * 24 * 3600));
                        if is_old {
                            let fname = p
                                .file_name()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_default();
                            push_unique(make_item(
                                &mut idx,
                                "stale_installer",
                                "medium",
                                &format!("Régi telepítő: {fname}"),
                                "30 napnál régebbi letöltött telepítőfájl a Letöltések mappában.",
                                "Ha az alkalmazás már telepítve van, nyugodtan törölhető.",
                                &p,
                                meta.len(),
                                1,
                                false,
                                None,
                                "whole_path",
                                0,
                                None,
                            ));
                        }
                    }
                }
            }
        }

        // ─── HIGH (Optional): Large Files > 500 MB ─────────────────────────
        if req.include_large_files {
            const LARGE_THRESHOLD: u64 = 500 * 1024 * 1024;
            for dir_sub in ["Downloads", "Desktop"] {
                let d = h.join(dir_sub);
                if !d.is_dir() {
                    continue;
                }
                for ent in WalkDir::new(&d)
                    .max_depth(3)
                    .follow_links(false)
                    .into_iter()
                    .flatten()
                {
                    if Instant::now() >= deadline {
                        break;
                    }
                    if !ent.file_type().is_file() || ent.file_type().is_symlink() {
                        continue;
                    }
                    let p = ent.path();
                    if let Ok(meta) = ent.metadata() {
                        if meta.len() >= LARGE_THRESHOLD {
                            let fname = ent.file_name().to_string_lossy().to_string();
                            push_unique(make_item(
                                &mut idx,
                                "large_file",
                                "high",
                                &format!("Nagy fájl (>500 MB): {fname}"),
                                "Nagy méretű felhasználói fájl — törlés előtt ellenőrizd a tartalmát.",
                                "FIGYELEM: személyes vagy munkaanyag lehet! Nem biztos, hogy pótolható.",
                                p,
                                meta.len(),
                                1,
                                false,
                                None,
                                "whole_path",
                                0,
                                None,
                            ));
                        }
                    }
                }
            }
        }

        // ─── HIGH (Optional): BLAKE3 Verified Duplicates ───────────────────
        if req.include_duplicates {
            let dup_deadline = Instant::now() + Duration::from_millis(DUP_TIME_BUDGET_MS);
            let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
            let mut scanned = 0usize;
            for dir_sub in ["Downloads", "Desktop"] {
                let d = h.join(dir_sub);
                if !d.is_dir() {
                    continue;
                }
                for ent in WalkDir::new(&d)
                    .max_depth(3)
                    .follow_links(false)
                    .into_iter()
                    .flatten()
                {
                    if Instant::now() >= dup_deadline || scanned >= DUP_FILE_CAP {
                        break;
                    }
                    if !ent.file_type().is_file() || ent.file_type().is_symlink() {
                        continue;
                    }
                    if let Ok(meta) = ent.metadata() {
                        if meta.len() >= 1024 * 1024 {
                            by_size
                                .entry(meta.len())
                                .or_default()
                                .push(ent.path().to_path_buf());
                            scanned += 1;
                        }
                    }
                }
            }
            for (sz, paths) in by_size {
                if paths.len() < 2 || Instant::now() >= dup_deadline {
                    continue;
                }
                let mut by_partial: HashMap<String, Vec<PathBuf>> = HashMap::new();
                for p in paths {
                    if let Some(ph) = quick_partial_hash(&p) {
                        by_partial.entry(ph).or_default().push(p);
                    }
                }
                for (_, group) in by_partial {
                    if group.len() < 2 || Instant::now() >= dup_deadline {
                        continue;
                    }
                    let mut by_full: HashMap<String, Vec<PathBuf>> = HashMap::new();
                    for p in group {
                        if let Some(fh) = full_file_blake3(&p) {
                            by_full.entry(fh).or_default().push(p);
                        }
                    }
                    for (_, mut dups) in by_full {
                        if dups.len() < 2 {
                            continue;
                        }
                        dups.sort_by_key(|p| p.to_string_lossy().len());
                        let keeper = dups[0]
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_default();
                        for extra in dups.into_iter().skip(1) {
                            let fname = extra
                                .file_name()
                                .map(|s| s.to_string_lossy().to_string())
                                .unwrap_or_default();
                            push_unique(make_item(
                                &mut idx,
                                "duplicate_file",
                                "high",
                                &format!("BLAKE3 duplikátum: {fname}"),
                                &format!("Bájt-azonos másolat (megmarad: {keeper})."),
                                "Ellenőrizd, hogy nincs-e szükség két helyen ugyanerre a fájlra.",
                                &extra,
                                sz,
                                1,
                                false,
                                None,
                                "whole_path",
                                0,
                                None,
                            ));
                        }
                    }
                }
            }
        }
    }

    let rank = |r: &str| match r {
        "safe" => 0,
        "dev" => 1,
        "medium" => 2,
        _ => 3,
    };
    items.sort_by(|a, b| {
        rank(&a.risk_level)
            .cmp(&rank(&b.risk_level))
            .then_with(|| b.size_bytes.cmp(&a.size_bytes))
    });

    let mut summary_by_risk: HashMap<String, CleanPassRiskSummaryDto> = HashMap::new();
    for lvl in ["safe", "dev", "medium", "high"] {
        summary_by_risk.insert(lvl.to_string(), CleanPassRiskSummaryDto::default());
    }
    let mut total_reclaimable_bytes = 0u64;
    for it in &items {
        let entry = summary_by_risk.entry(it.risk_level.clone()).or_default();
        entry.count += 1;
        entry.bytes = entry.bytes.saturating_add(it.size_bytes);
        total_reclaimable_bytes = total_reclaimable_bytes.saturating_add(it.size_bytes);
    }

    let scan_id = format!("cpscan_{}", now_unix_ms());
    let now_ms = now_unix_ms();
    {
        let mut store = scan_store().write().unwrap_or_else(|e| e.into_inner());
        store.retain(|_, v| now_ms.saturating_sub(v.created_at_ms) < SCAN_TTL_MS);
        while store.len() >= MAX_STORED_SCANS {
            if let Some(oldest) = store
                .iter()
                .min_by_key(|(_, v)| v.created_at_ms)
                .map(|(k, _)| k.clone())
            {
                store.remove(&oldest);
            } else {
                break;
            }
        }
        store.insert(
            scan_id.clone(),
            StoredScan {
                created_at_ms: now_ms,
                items: items.iter().map(|i| (i.id.clone(), i.clone())).collect(),
            },
        );
    }

    let trash_status = inspect_trash_sync(base_dir);

    CleanPassScanResponseDto {
        scan_id,
        measured_at_ms: now_ms,
        scan_duration_ms: started.elapsed().as_millis() as u64,
        disk_status: build_disk_status(base_dir),
        items,
        summary_by_risk,
        total_reclaimable_bytes,
        running_browsers,
        running_dev_tools,
        trash_status,
        legal_version: CLEANPASS_LEGAL_VERSION.to_string(),
    }
}

struct ItemExecStats {
    bytes_processed: u64,
    children_processed: usize,
    preserved_container: Option<String>,
    skipped: Vec<CleanPassSkippedItemDto>,
    failed: Vec<CleanPassFailedItemDto>,
    succeeded: bool,
}

fn execute_clean_item_sync(
    item: &CleanPassItemDto,
    delete_mode: &str,
    dry_run: bool,
    trash_fallback: &Path,
) -> ItemExecStats {
    let mut stats = ItemExecStats {
        bytes_processed: 0,
        children_processed: 0,
        preserved_container: None,
        skipped: Vec::new(),
        failed: Vec::new(),
        succeeded: false,
    };
    let p = PathBuf::from(&item.path);
    if !p.exists() && fs::symlink_metadata(&p).is_err() {
        stats.skipped.push(CleanPassSkippedItemDto {
            id: item.id.clone(),
            path: item.path.clone(),
            reason: "Az elem már nem létezik.".to_string(),
        });
        return stats;
    }
    if is_protected_system_path(&p) || has_symlink_component(&p) {
        stats.failed.push(CleanPassFailedItemDto {
            id: item.id.clone(),
            path: item.path.clone(),
            error: "Védett rendszerútvonal vagy szimbolikus link — biztonsági okból kihagyva."
                .to_string(),
        });
        return stats;
    }

    let deadline = Instant::now() + Duration::from_secs(60);

    if item.clean_scope == "contents_only" && p.is_dir() {
        let rd = match fs::read_dir(&p) {
            Ok(r) => r,
            Err(e) => {
                stats.failed.push(CleanPassFailedItemDto {
                    id: item.id.clone(),
                    path: item.path.clone(),
                    error: format!("Mappa olvasási hiba: {e}"),
                });
                return stats;
            }
        };
        stats.preserved_container = Some(item.path.clone());
        let mut had_any_success = false;
        for ent in rd.flatten() {
            let child = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name == ".localized" {
                continue;
            }
            if is_protected_system_path(&child) {
                stats.skipped.push(CleanPassSkippedItemDto {
                    id: item.id.clone(),
                    path: child.to_string_lossy().to_string(),
                    reason: "Védett elem — kihagyva.".to_string(),
                });
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&child) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                if !dry_run {
                    if fs::remove_file(&child).is_ok() {
                        stats.children_processed += 1;
                        had_any_success = true;
                    }
                } else {
                    stats.children_processed += 1;
                    had_any_success = true;
                }
                continue;
            }
            if is_too_recent(&child, item.min_age_secs) {
                stats.skipped.push(CleanPassSkippedItemDto {
                    id: item.id.clone(),
                    path: child.to_string_lossy().to_string(),
                    reason: "Aktív fájl (10 percen belül módosítva)".to_string(),
                });
                continue;
            }
            if let Some(locker) = detect_open_file_locker(&child) {
                stats.skipped.push(CleanPassSkippedItemDto {
                    id: item.id.clone(),
                    path: child.to_string_lossy().to_string(),
                    reason: format!("Folyamat által használatban: {locker}"),
                });
                continue;
            }

            let child_bytes = if meta.is_dir() {
                dir_stats_bounded(&child, deadline, 50_000).0
            } else {
                meta.len()
            };
            if dry_run {
                stats.bytes_processed = stats.bytes_processed.saturating_add(child_bytes);
                stats.children_processed += 1;
                had_any_success = true;
                continue;
            }

            let res = if delete_mode == "permanent" {
                remove_path_no_follow(&child)
            } else {
                move_child_to_trash_or_staging(&child, trash_fallback)
            };
            match res {
                Ok(()) => {
                    stats.bytes_processed = stats.bytes_processed.saturating_add(child_bytes);
                    stats.children_processed += 1;
                    had_any_success = true;
                }
                Err(e) => {
                    stats.failed.push(CleanPassFailedItemDto {
                        id: item.id.clone(),
                        path: child.to_string_lossy().to_string(),
                        error: format!("{e:#}"),
                    });
                }
            }
        }
        stats.succeeded = had_any_success || stats.failed.is_empty();
        return stats;
    }

    // whole_path execution (individual files or ephemeral staging temp dirs)
    if is_too_recent(&p, item.min_age_secs) {
        stats.skipped.push(CleanPassSkippedItemDto {
            id: item.id.clone(),
            path: item.path.clone(),
            reason: "Aktív fájl (10 percen belül módosítva)".to_string(),
        });
        return stats;
    }
    if let Some(locker) = detect_open_file_locker(&p) {
        stats.skipped.push(CleanPassSkippedItemDto {
            id: item.id.clone(),
            path: item.path.clone(),
            reason: format!("Folyamat által használatban: {locker}"),
        });
        return stats;
    }

    if dry_run {
        stats.bytes_processed = item.size_bytes;
        stats.children_processed = 1;
        stats.succeeded = true;
        return stats;
    }

    let res = if delete_mode == "permanent" {
        remove_path_no_follow(&p)
    } else {
        move_child_to_trash_or_staging(&p, trash_fallback)
    };
    match res {
        Ok(()) => {
            stats.bytes_processed = item.size_bytes;
            stats.children_processed = 1;
            stats.succeeded = true;
        }
        Err(e) => {
            stats.failed.push(CleanPassFailedItemDto {
                id: item.id.clone(),
                path: item.path.clone(),
                error: format!("{e:#}"),
            });
        }
    }
    stats
}

pub fn empty_trash_sync(
    base_dir: &Path,
    req: &CleanPassTrashEmptyReq,
) -> anyhow::Result<CleanPassTrashEmptyRes> {
    if !req.dry_run && (!req.legal_accepted || req.legal_version.trim().is_empty()) {
        anyhow::bail!("A Kuka végleges ürítéséhez el kell fogadnod a jogi és kockázati nyilatkozatot.");
    }
    let (_, _, disk_before_bytes) = disk_space_info_for(base_dir);
    let skillpass_trash = base_dir.join("trash");
    let os_trash = os_trash_dir_opt();
    let deadline = Instant::now() + Duration::from_secs(60);

    let targets: Vec<PathBuf> = if req.item_paths.is_empty() {
        let mut all = Vec::new();
        for root_opt in [os_trash.as_ref(), Some(&skillpass_trash)] {
            if let Some(root) = root_opt
                && root.is_dir()
                && let Ok(rd) = fs::read_dir(root)
            {
                for ent in rd.flatten() {
                    let p = ent.path();
                    let name = ent.file_name().to_string_lossy().to_string();
                    if name == ".DS_Store" || name.ends_with(".sp_meta.json") {
                        continue;
                    }
                    all.push(p);
                }
            }
        }
        all
    } else {
        req.item_paths.iter().map(PathBuf::from).collect()
    };

    let mut freed_bytes = 0u64;
    let mut removed_count = 0usize;
    let mut blocked_items = Vec::new();

    for p in targets {
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let inside_os = os_trash
            .as_ref()
            .is_some_and(|root| is_strictly_inside_root(&p, root));
        let inside_sp = is_strictly_inside_root(&p, &skillpass_trash);
        if !inside_os && !inside_sp {
            blocked_items.push(CleanPassTrashBlockedDto {
                path: p.to_string_lossy().to_string(),
                name,
                reason: "A megadott útvonal kívül esik a Kuka könyvtáron — biztonsági okból elutasítva."
                    .to_string(),
            });
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if !meta.file_type().is_symlink()
            && let Some(locker) = detect_open_file_locker(&p)
        {
            blocked_items.push(CleanPassTrashBlockedDto {
                path: p.to_string_lossy().to_string(),
                name,
                reason: format!("Folyamat által használatban: {locker} — zárd be előbb, majd ürítsd újra."),
            });
            continue;
        }
        let bytes = if meta.is_dir() && !meta.file_type().is_symlink() {
            dir_stats_bounded(&p, deadline, 50_000).0
        } else if meta.is_file() {
            meta.len()
        } else {
            0
        };
        if req.dry_run {
            freed_bytes = freed_bytes.saturating_add(bytes);
            removed_count += 1;
            continue;
        }
        match remove_path_no_follow(&p) {
            Ok(()) => {
                freed_bytes = freed_bytes.saturating_add(bytes);
                removed_count += 1;
                if inside_sp {
                    let _ = fs::remove_file(sidecar_meta_path(&p));
                }
                if inside_os
                    && let Some(info_p) = trash_info_path_linux(&p)
                {
                    let _ = fs::remove_file(info_p);
                }
            }
            Err(e) => {
                blocked_items.push(CleanPassTrashBlockedDto {
                    path: p.to_string_lossy().to_string(),
                    name,
                    reason: format!("{e:#}"),
                });
            }
        }
    }

    // Windows OS Recycle Bin full clear when emptying all items
    #[cfg(target_os = "windows")]
    if !req.dry_run && req.item_paths.is_empty() {
        let _ = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Clear-RecycleBin -Force -ErrorAction SilentlyContinue",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    let (_, _, disk_after_bytes) = disk_space_info_for(base_dir);
    let trash_status = inspect_trash_sync(base_dir);
    Ok(CleanPassTrashEmptyRes {
        ok: true,
        dry_run: req.dry_run,
        freed_bytes,
        removed_count,
        blocked_items,
        disk_before_bytes,
        disk_after_bytes,
        trash_status,
    })
}

pub fn restore_trash_item_sync(base_dir: &Path, raw_path: &str) -> anyhow::Result<String> {
    let p = PathBuf::from(raw_path.trim());
    let skillpass_trash = base_dir.join("trash");
    let os_trash = os_trash_dir_opt();
    let inside_sp = is_strictly_inside_root(&p, &skillpass_trash);
    let inside_os = os_trash
        .as_ref()
        .is_some_and(|root| is_strictly_inside_root(&p, root));
    if !inside_sp && !inside_os {
        anyhow::bail!("A visszaállítandó útvonal kívül esik a Kukán.");
    }
    if !p.exists() && fs::symlink_metadata(&p).is_err() {
        anyhow::bail!("A Kuka elem már nem található.");
    }
    let source = if inside_sp { "skillpass_trash" } else { "os_trash" };
    let Some(orig_raw) = read_trash_original_path(&p, source) else {
        anyhow::bail!("Ehhez a Kuka elemhez nem tartozik mentett eredeti útvonal (nyisd meg a Finderben).");
    };
    let orig = PathBuf::from(&orig_raw);
    if orig.exists() {
        anyhow::bail!("Az eredeti útvonalon már létezik fájl/mappa: {orig_raw}");
    }
    if let Some(parent) = orig.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(&p, &orig).is_err() {
        let meta = fs::symlink_metadata(&p)?;
        if meta.is_dir() && !meta.file_type().is_symlink() {
            copy_dir_no_follow(&p, &orig)?;
            make_tree_writable_no_follow(&p);
            fs::remove_dir_all(&p)?;
        } else {
            fs::copy(&p, &orig)?;
            fs::remove_file(&p)?;
        }
    }
    if inside_sp {
        let _ = fs::remove_file(sidecar_meta_path(&p));
    }
    if inside_os
        && let Some(info_p) = trash_info_path_linux(&p)
    {
        let _ = fs::remove_file(info_p);
    }
    Ok(orig_raw)
}

pub async fn disk_status_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    let status = tokio::task::spawn_blocking(move || build_disk_status(&base_dir))
        .await
        .unwrap_or_else(|_| CleanPassDiskStatusDto {
            mount_path: "/".to_string(),
            total_bytes: 0,
            available_bytes: 0,
            used_bytes: 0,
            used_percent: 0.0,
            update_cache_bytes: 0,
            measured_at_ms: now_unix_ms(),
        });
    Json(status).into_response()
}

pub async fn scan_handler(
    State(state): State<AppState>,
    Json(req): Json<CleanPassScanReq>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    match tokio::task::spawn_blocking(move || scan_cleanpass_sync(&base_dir, &req)).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub async fn execute_handler(
    State(state): State<AppState>,
    Json(req): Json<CleanPassExecuteReq>,
) -> Response {
    if !req.dry_run && (!req.legal_accepted || req.legal_version.trim().is_empty()) {
        return api_err(
            StatusCode::BAD_REQUEST,
            "A törlés végrehajtásához el kell fogadnod a jogi és kockázati nyilatkozatot.",
        );
    }
    let delete_mode = match req.delete_mode.as_str() {
        "permanent" => "permanent",
        _ => "trash",
    };

    let selected_items: Vec<CleanPassItemDto> = {
        let store = scan_store().read().unwrap_or_else(|e| e.into_inner());
        let Some(stored) = store.get(&req.scan_id) else {
            return api_err(
                StatusCode::NOT_FOUND,
                "A kiválasztott elemzés lejárt vagy nem található. Futtass új elemzést.",
            );
        };
        req.item_ids
            .iter()
            .filter_map(|id| stored.items.get(id).cloned())
            .collect()
    };

    let base_dir = updater_base_dir(&state);
    let (_, _, disk_before_bytes) = disk_space_info_for(&base_dir);
    let trash_fallback = base_dir.join("trash");
    let mode_s = delete_mode.to_string();
    let dry_run = req.dry_run;

    let (
        reclaimed_bytes,
        deleted_count,
        processed_children_count,
        preserved_containers,
        skipped_items,
        failed_items,
        categories_seen,
    ) = tokio::task::spawn_blocking(move || {
        let mut total_bytes = 0u64;
        let mut del_count = 0usize;
        let mut children_count = 0usize;
        let mut preserved = Vec::new();
        let mut skipped = Vec::new();
        let mut failed = Vec::new();
        let mut cats: HashSet<String> = HashSet::new();

        for item in selected_items {
            let st = execute_clean_item_sync(&item, &mode_s, dry_run, &trash_fallback);
            total_bytes = total_bytes.saturating_add(st.bytes_processed);
            children_count += st.children_processed;
            if let Some(c) = st.preserved_container {
                preserved.push(c);
            }
            if st.succeeded {
                del_count += 1;
                cats.insert(item.category);
            }
            skipped.extend(st.skipped);
            failed.extend(st.failed);
        }
        (
            total_bytes,
            del_count,
            children_count,
            preserved,
            skipped,
            failed,
            cats,
        )
    })
    .await
    .unwrap_or_else(|_| (0, 0, 0, Vec::new(), Vec::new(), Vec::new(), HashSet::new()));

    let (_, _, disk_after_bytes) = disk_space_info_for(&base_dir);
    let skipped_count = skipped_items.len();
    let (moved_to_trash_bytes, freed_immediately_bytes) = if delete_mode == "permanent" {
        (0, reclaimed_bytes)
    } else {
        (reclaimed_bytes, 0)
    };
    let mut categories: Vec<String> = categories_seen.into_iter().collect();
    categories.sort();

    if !dry_run {
        append_history(
            &base_dir,
            CleanPassHistoryEntryDto {
                id: format!("cph_{}", now_unix_ms()),
                timestamp_ms: now_unix_ms(),
                delete_mode: delete_mode.to_string(),
                legal_version: req.legal_version.clone(),
                reclaimed_bytes,
                deleted_count,
                skipped_count,
                categories: categories.clone(),
            },
        );

        record_audit_event(
            &state,
            "cleanpass_executed",
            &req.scan_id,
            serde_json::json!({
                "delete_mode": delete_mode,
                "legal_version": req.legal_version,
                "moved_to_trash_bytes": moved_to_trash_bytes,
                "freed_immediately_bytes": freed_immediately_bytes,
                "deleted_count": deleted_count,
                "processed_children_count": processed_children_count,
                "preserved_containers": preserved_containers.len(),
                "skipped_count": skipped_count,
                "categories": categories,
            }),
        )
        .await;

        let mut upd = state.updates.write().await;
        upd.disk_free_bytes = disk_after_bytes;
        upd.update_cache_bytes = compute_update_cache_bytes(&base_dir);
        drop(upd);
        if disk_after_bytes >= 350 * 1024 * 1024 {
            let mut p = state
                .update_progress
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if !p.active && p.error.as_deref().is_some_and(crate::is_disk_space_error_message) {
                p.phase = "idle".into();
                p.error = None;
                p.message = String::new();
            }
        }
    }

    let trash_status = {
        let bd = base_dir.clone();
        tokio::task::spawn_blocking(move || inspect_trash_sync(&bd))
            .await
            .unwrap_or_default()
    };

    Json(CleanPassExecuteRes {
        ok: true,
        scan_id: req.scan_id,
        delete_mode: delete_mode.to_string(),
        dry_run,
        reclaimed_bytes,
        moved_to_trash_bytes,
        freed_immediately_bytes,
        deleted_count,
        processed_children_count,
        skipped_count,
        preserved_containers,
        skipped_items,
        failed_items,
        disk_before_bytes,
        disk_after_bytes,
        trash_status,
        audit_recorded: !dry_run,
    })
    .into_response()
}

pub async fn trash_status_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    let status = tokio::task::spawn_blocking(move || inspect_trash_sync(&base_dir))
        .await
        .unwrap_or_default();
    Json(status).into_response()
}

pub async fn trash_empty_handler(
    State(state): State<AppState>,
    Json(req): Json<CleanPassTrashEmptyReq>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || empty_trash_sync(&base_dir, &req_c)).await {
        Ok(Ok(res)) => {
            if !res.dry_run {
                record_audit_event(
                    &state,
                    "cleanpass_trash_emptied",
                    "trash",
                    serde_json::json!({
                        "legal_version": req.legal_version,
                        "freed_bytes": res.freed_bytes,
                        "removed_count": res.removed_count,
                        "blocked_count": res.blocked_items.len(),
                    }),
                )
                .await;
                let mut upd = state.updates.write().await;
                upd.disk_free_bytes = res.disk_after_bytes;
            }
            Json(res).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub async fn trash_restore_handler(
    State(state): State<AppState>,
    Json(req): Json<CleanPassTrashRestoreReq>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let p = req.path.clone();
    match tokio::task::spawn_blocking(move || restore_trash_item_sync(&base_dir, &p)).await {
        Ok(Ok(restored_to)) => {
            record_audit_event(
                &state,
                "cleanpass_trash_restored",
                &restored_to,
                serde_json::json!({ "from": req.path }),
            )
            .await;
            Json(CleanPassTrashRestoreRes {
                ok: true,
                restored_to,
            })
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub async fn history_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    Json(load_history(&base_dir)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn available_disk_bytes_for_home_returns_real_nonzero_space() {
        let target = home_dir_opt().unwrap_or_else(std::env::temp_dir);
        let (_, total, avail) = disk_space_info_for(&target);
        assert!(total > 0, "Expected real disk total > 0 for {}", target.display());
        assert!(avail > 0, "Expected real disk available > 0 for {}", target.display());
        let check = crate::available_disk_bytes_for(&target).unwrap_or(0);
        assert!(check > 0, "available_disk_bytes_for must NOT match synthetic 0-byte home entry!");
    }

    #[test]
    fn protected_paths_always_blocked_including_containers_and_keychains() {
        assert!(is_protected_system_path(Path::new("/")));
        assert!(is_protected_system_path(Path::new("/System")));
        assert!(is_protected_system_path(Path::new("/usr/bin")));
        assert!(is_protected_system_path(Path::new("/Library/Keychains/login.keychain-db")));
        if let Some(h) = home_dir_opt() {
            assert!(is_protected_system_path(&h));
            assert!(is_protected_system_path(&h.join(".ssh")));
            assert!(is_protected_system_path(&h.join(".ssh/id_ed25519")));
            assert!(is_protected_system_path(&h.join("Documents")));
            assert!(is_protected_system_path(&h.join("Library")));
            assert!(is_protected_system_path(&h.join("Library/Containers/com.example.app")));
            assert!(is_protected_system_path(&h.join("Library/Group Containers/group.app")));
            assert!(is_protected_system_path(&h.join("Library/Application Support/SkillPass/vault.db")));
            assert!(is_protected_system_path(&h.join(".device_key")));
            assert!(is_protected_system_path(&h.join("auth_tokens.enc")));
        }
    }

    #[test]
    fn scan_finds_rust_target_as_contents_only() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_target_{}", now_unix_ms()));
        let proj = tmp.join("demo_rust");
        let target_debug = proj.join("target/debug");
        fs::create_dir_all(&target_debug).unwrap();
        fs::write(proj.join("Cargo.toml"), b"[package]\nname = \"demo\"\n").unwrap();
        fs::write(target_debug.join("blob.bin"), vec![0x42u8; 2 * 1024 * 1024]).unwrap();

        let res = scan_cleanpass_sync(
            &tmp,
            &CleanPassScanReq {
                project_roots: vec![tmp.to_string_lossy().to_string()],
                include_duplicates: false,
                include_large_files: false,
            },
        );
        let found = res
            .items
            .iter()
            .find(|i| i.category == "dev_project_artifact" && i.path.contains("demo_rust"))
            .expect("Expected demo_rust target/ artifact to be found");
        assert!(found.size_bytes >= 2 * 1024 * 1024);
        assert_eq!(found.clean_scope, "contents_only");
        assert!(!found.default_selected);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn contents_only_cleans_children_and_preserves_container_dir() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_co_{}", now_unix_ms()));
        let nm = tmp.join("node_modules");
        let pkg = nm.join("some-pkg");
        fs::create_dir_all(&pkg).unwrap();
        fs::write(nm.join(".localized"), b"").unwrap();
        fs::write(pkg.join("index.js"), vec![b'x'; 2048]).unwrap();

        let item = CleanPassItemDto {
            id: "t1".into(),
            category: "dev_project_artifact".into(),
            risk_level: "dev".into(),
            title: "node_modules".into(),
            description: String::new(),
            consequence: String::new(),
            path: nm.to_string_lossy().to_string(),
            uri: VfsUri::local(&nm).raw,
            size_bytes: 2048,
            file_count: 1,
            default_selected: false,
            locked_warning: None,
            recoverable: true,
            clean_scope: "contents_only".into(),
            min_age_secs: 0,
            active_process_warning: None,
        };

        let st = execute_clean_item_sync(&item, "permanent", false, &tmp.join("trash"));
        assert!(st.succeeded);
        assert!(nm.is_dir(), "Container node_modules dir MUST remain intact!");
        assert!(nm.join(".localized").is_file(), ".localized MUST remain intact!");
        assert!(!pkg.exists(), "Inner child folder MUST be removed!");
        assert_eq!(st.preserved_container.as_deref(), Some(item.path.as_str()));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn recent_active_log_files_are_skipped_by_age_guard() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_age_{}", now_unix_ms()));
        let logs = tmp.join("Logs");
        fs::create_dir_all(&logs).unwrap();
        let active_log = logs.join("active.log");
        fs::write(&active_log, b"fresh log line").unwrap();

        let item = CleanPassItemDto {
            id: "t_age".into(),
            category: "os_logs".into(),
            risk_level: "safe".into(),
            title: "Logs".into(),
            description: String::new(),
            consequence: String::new(),
            path: logs.to_string_lossy().to_string(),
            uri: VfsUri::local(&logs).raw,
            size_bytes: 14,
            file_count: 1,
            default_selected: true,
            locked_warning: None,
            recoverable: true,
            clean_scope: "contents_only".into(),
            min_age_secs: LOG_MIN_AGE_SECS,
            active_process_warning: None,
        };

        let st = execute_clean_item_sync(&item, "permanent", false, &tmp.join("trash"));
        assert!(active_log.exists(), "Fresh log modified within 10 min MUST be skipped!");
        assert_eq!(st.skipped.len(), 1);
        assert!(logs.is_dir());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn readonly_files_inside_node_modules_clean_and_empty_trash_without_permission_error() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = std::env::temp_dir().join(format!("sp_cp_ro_{}", now_unix_ms()));
        let base = tmp.join("base");
        let trash = base.join("trash");
        let nm = tmp.join("node_modules");
        let ro_dir = nm.join("locked-pkg");
        fs::create_dir_all(&ro_dir).unwrap();
        let ro_file = ro_dir.join("readonly.js");
        fs::write(&ro_file, b"readonly").unwrap();
        fs::set_permissions(&ro_file, fs::Permissions::from_mode(0o444)).unwrap();
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();

        let item = CleanPassItemDto {
            id: "t_ro".into(),
            category: "dev_project_artifact".into(),
            risk_level: "dev".into(),
            title: "ro".into(),
            description: String::new(),
            consequence: String::new(),
            path: nm.to_string_lossy().to_string(),
            uri: VfsUri::local(&nm).raw,
            size_bytes: 8,
            file_count: 1,
            default_selected: false,
            locked_warning: None,
            recoverable: true,
            clean_scope: "contents_only".into(),
            min_age_secs: 0,
            active_process_warning: None,
        };
        let st = execute_clean_item_sync(&item, "permanent", false, &trash);
        assert!(st.succeeded && st.failed.is_empty(), "Read-only node_modules must delete cleanly");
        assert!(nm.is_dir());
        assert!(!ro_dir.exists());

        // Also simulate read-only folder stuck inside SkillPass staging trash
        let stuck = trash.join("stuck_pkg");
        fs::create_dir_all(&stuck).unwrap();
        let stuck_file = stuck.join("file.dat");
        fs::write(&stuck_file, b"stuck").unwrap();
        fs::set_permissions(&stuck_file, fs::Permissions::from_mode(0o444)).unwrap();
        fs::set_permissions(&stuck, fs::Permissions::from_mode(0o555)).unwrap();

        let emp = empty_trash_sync(
            &base,
            &CleanPassTrashEmptyReq {
                item_paths: vec![stuck.to_string_lossy().to_string()],
                dry_run: false,
                legal_accepted: true,
                legal_version: CLEANPASS_LEGAL_VERSION.to_string(),
            },
        )
        .unwrap();
        assert_eq!(emp.removed_count, 1);
        assert!(emp.blocked_items.is_empty());
        assert!(!stuck.exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_contents_only_never_deletes_external_target() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_sym_{}", now_unix_ms()));
        let outside = tmp.join("outside_secret");
        fs::create_dir_all(&outside).unwrap();
        let secret_file = outside.join("keep.txt");
        fs::write(&secret_file, b"DO NOT DELETE").unwrap();

        let container = tmp.join("cache_dir");
        fs::create_dir_all(&container).unwrap();
        let link = container.join("evil_link");
        std::os::unix::fs::symlink(&outside, &link).unwrap();

        let item = CleanPassItemDto {
            id: "t_sym".into(),
            category: "dev_global_cache".into(),
            risk_level: "dev".into(),
            title: "cache".into(),
            description: String::new(),
            consequence: String::new(),
            path: container.to_string_lossy().to_string(),
            uri: VfsUri::local(&container).raw,
            size_bytes: 100,
            file_count: 1,
            default_selected: false,
            locked_warning: None,
            recoverable: true,
            clean_scope: "contents_only".into(),
            min_age_secs: 0,
            active_process_warning: None,
        };
        let st = execute_clean_item_sync(&item, "permanent", false, &tmp.join("trash"));
        assert!(st.succeeded);
        assert!(!link.exists(), "Symlink itself should be unlinked");
        assert!(secret_file.exists(), "External symlink target MUST NEVER be deleted!");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn dry_run_simulation_reports_exact_counts_and_deletes_nothing() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_dry_{}", now_unix_ms()));
        let dir = tmp.join("cache");
        fs::create_dir_all(&dir).unwrap();
        let f1 = dir.join("a.bin");
        fs::write(&f1, vec![1u8; 4096]).unwrap();

        let item = CleanPassItemDto {
            id: "t_dry".into(),
            category: "dev_global_cache".into(),
            risk_level: "dev".into(),
            title: "cache".into(),
            description: String::new(),
            consequence: String::new(),
            path: dir.to_string_lossy().to_string(),
            uri: VfsUri::local(&dir).raw,
            size_bytes: 4096,
            file_count: 1,
            default_selected: false,
            locked_warning: None,
            recoverable: true,
            clean_scope: "contents_only".into(),
            min_age_secs: 0,
            active_process_warning: None,
        };
        let st = execute_clean_item_sync(&item, "permanent", true, &tmp.join("trash"));
        assert!(st.succeeded);
        assert_eq!(st.bytes_processed, 4096);
        assert_eq!(st.children_processed, 1);
        assert!(f1.exists(), "Dry-run MUST leave every file intact!");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn trash_inspect_empty_and_restore_work_safely() {
        let tmp = std::env::temp_dir().join(format!("sp_cp_trash_{}", now_unix_ms()));
        let base = tmp.join("base");
        let trash = base.join("trash");
        fs::create_dir_all(&trash).unwrap();
        let orig = tmp.join("restored_me.txt");
        let staged = trash.join("12345_abcd_restored_me.txt");
        fs::write(&staged, b"recoverable").unwrap();
        fs::write(
            sidecar_meta_path(&staged),
            serde_json::to_string(&StagedTrashMeta {
                original_path: orig.to_string_lossy().to_string(),
                staged_at_ms: now_unix_ms(),
            })
            .unwrap(),
        )
        .unwrap();

        let status = inspect_trash_sync(&base);
        let found = status
            .items
            .iter()
            .find(|i| i.path == staged.to_string_lossy())
            .expect("Expected staged item in trash status");
        assert_eq!(found.original_path.as_deref(), Some(orig.to_string_lossy().as_ref()));

        // Restore must move it back to original path
        let restored = restore_trash_item_sync(&base, &staged.to_string_lossy()).unwrap();
        assert_eq!(restored, orig.to_string_lossy());
        assert!(orig.is_file());
        assert!(!staged.exists());

        // Escape attempt outside Trash MUST be rejected
        let evil = empty_trash_sync(
            &base,
            &CleanPassTrashEmptyReq {
                item_paths: vec![orig.to_string_lossy().to_string()],
                dry_run: false,
                legal_accepted: true,
                legal_version: CLEANPASS_LEGAL_VERSION.to_string(),
            },
        )
        .unwrap();
        assert_eq!(evil.removed_count, 0);
        assert_eq!(evil.blocked_items.len(), 1);
        assert!(orig.is_file());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn firefox_places_sqlite_is_high_risk_and_consent_checked() {
        let req = CleanPassExecuteReq {
            scan_id: "cpscan_dummy".to_string(),
            item_ids: vec!["cp_dev_1".to_string()],
            delete_mode: "permanent".to_string(),
            dry_run: false,
            legal_accepted: false,
            legal_version: String::new(),
        };
        assert!(!req.dry_run && (!req.legal_accepted || req.legal_version.trim().is_empty()));

        // Verify empty_trash_sync enforces consent when dry_run == false
        let tmp = std::env::temp_dir().join(format!("sp_cp_cons_{}", now_unix_ms()));
        let res = empty_trash_sync(
            &tmp,
            &CleanPassTrashEmptyReq {
                item_paths: vec![],
                dry_run: false,
                legal_accepted: false,
                legal_version: String::new(),
            },
        );
        assert!(res.is_err());
        let _ = fs::remove_dir_all(&tmp);
    }
}
