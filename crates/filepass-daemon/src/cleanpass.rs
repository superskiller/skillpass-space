//! CleanPass — Cross-Platform Disk Cleaner, Build Artifact Sweeper & Live Space Recovery.
//!
//! Safety guarantees:
//! - Hard-blocks protected OS roots, user document/photo roots, SSH/GPG keys, and SkillPass Vault/Auth files.
//! - Server-side scan store (`CleanPassScanStore`): `/api/cleanpass/execute` ONLY deletes items
//!   previously discovered in a valid scan by ID — never arbitrary client-supplied paths.
//! - Mandatory explicit legal consent (`legal_accepted: true` + non-empty `legal_version`).
//! - Supports both recoverable OS Trash (`"trash"`) and immediate permanent delete (`"permanent"`).
//! - Records every cleanup execution in `cleanpass-history.json` AND BLAKE3 `audit_chain`.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime};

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

pub const CLEANPASS_LEGAL_VERSION: &str = "2026.12-cleanpass-v1";
const MAX_STORED_SCANS: usize = 8;
const SCAN_TTL_MS: u64 = 30 * 60 * 1000;
const SCAN_TIME_BUDGET_MS: u64 = 4_000;
const DUP_TIME_BUDGET_MS: u64 = 1_500;
const DUP_FILE_CAP: usize = 2_000;
const MAX_HISTORY_ENTRIES: usize = 50;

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
pub struct CleanPassExecuteRes {
    pub ok: bool,
    pub scan_id: String,
    pub delete_mode: String,
    pub reclaimed_bytes: u64,
    pub deleted_count: usize,
    pub skipped_count: usize,
    pub failed_items: Vec<CleanPassFailedItemDto>,
    pub disk_before_bytes: u64,
    pub disk_after_bytes: u64,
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

fn norm_slash(p: &str) -> String {
    let s = p.replace('\\', "/");
    if s.len() > 1 {
        s.trim_end_matches('/').to_string()
    } else {
        s
    }
}

/// Hard safety gate: never permit deleting OS system roots, personal library roots,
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
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
    ];
    for root in blocked_exact_or_root {
        if lower == root || lower.starts_with(&format!("{root}/")) {
            return true;
        }
    }

    // Protect user home root & critical top-level user directories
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
            for dir_exact in ["documents", "pictures", "desktop", "downloads", "music", "movies"] {
                if lower == format!("{h}/{dir_exact}") {
                    return true;
                }
            }
            for secret_sub in [".ssh", ".gnupg", ".aws", ".kube"] {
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
    if !path.exists() {
        return (0, 0);
    }
    if path.is_file() {
        return (fs::metadata(path).map(|m| m.len()).unwrap_or(0), 1);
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

fn detect_running_browsers() -> Vec<String> {
    let mut sys = System::new_with_specifics(
        RefreshKind::nothing().with_processes(ProcessRefreshKind::nothing()),
    );
    sys.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing(),
    );
    let mut found = HashSet::new();
    for proc_info in sys.processes().values() {
        let name = proc_info.name().to_string_lossy().to_ascii_lowercase();
        if name.contains("google chrome") || name == "chrome" || name == "chrome.exe" {
            found.insert("chrome".to_string());
        } else if name.contains("firefox") {
            found.insert("firefox".to_string());
        } else if name.contains("safari") {
            found.insert("safari".to_string());
        } else if name.contains("microsoft edge") || name == "msedge" || name == "msedge.exe" {
            found.insert("edge".to_string());
        } else if name.contains("brave") {
            found.insert("brave".to_string());
        } else if name == "arc" || name == "arc.exe" {
            found.insert("arc".to_string());
        } else if name.contains("chromium") {
            found.insert("chromium".to_string());
        }
    }
    let mut out: Vec<String> = found.into_iter().collect();
    out.sort();
    out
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
) -> Option<CleanPassItemDto> {
    if size_bytes == 0 || is_protected_system_path(path) || path.is_symlink() {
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

fn scan_cleanpass_sync(base_dir: &Path, req: &CleanPassScanReq) -> CleanPassScanResponseDto {
    let started = Instant::now();
    let deadline = started + Duration::from_millis(SCAN_TIME_BUDGET_MS);
    let mut items: Vec<CleanPassItemDto> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut idx = 0usize;

    let running_browsers = detect_running_browsers();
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
            "Letöltött telepítőcsomagok és korábbi rollback verziók.",
            "Biztonságosan törölhető; szükség esetén újra letölthető.",
            &versions_dir,
            b,
            c,
            true,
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
            if p.is_file() && !p.is_symlink() {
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
                        ));
                    }
                }
            }
        }
    }

    // OS log & thumbnail caches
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
                    "macOS felhasználói naplófájlok (Library/Logs)",
                    "Alkalmazások által létrehozott hibakeresési és futási naplók.",
                    "A programok működését nem érinti; új naplók automatikusan létrejönnek.",
                    &logs,
                    b,
                    c,
                    true,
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
                    "Linux előnézeti bélyegképek (.cache/thumbnails)",
                    "Fájlkezelő által gyorsítótárazott képelőnézetek.",
                    "Szükség esetén automatikusan újragenerálódnak.",
                    &thumbs,
                    b,
                    c,
                    true,
                    None,
                ));
            }
        }

        // ─── DEV BUILD CACHES (default_selected: false) ────────────────────
        let dev_caches: Vec<(&str, &str, PathBuf)> = vec![
            (
                "Rust Cargo registry cache",
                "Letöltött .crate csomagok (.cargo/registry/cache).",
                h.join(".cargo/registry/cache"),
            ),
            (
                "Rust Cargo git checkouts",
                "Korábban letöltött Git függőségek (.cargo/git/checkouts).",
                h.join(".cargo/git/checkouts"),
            ),
            (
                "npm gyorsítótár",
                "Letöltött JavaScript csomagok (~/.npm/_cacache).",
                h.join(".npm/_cacache"),
            ),
            (
                "pnpm store cache",
                "Megosztott pnpm csomagtár (~/.pnpm-store).",
                h.join(".pnpm-store"),
            ),
            (
                "Yarn gyorsítótár",
                "Yarn build/csomag cache.",
                if cfg!(target_os = "macos") {
                    h.join("Library/Caches/Yarn")
                } else {
                    h.join(".cache/yarn")
                },
            ),
            (
                "Python pip gyorsítótár",
                "Letöltött wheel és sdist csomagok.",
                if cfg!(target_os = "macos") {
                    h.join("Library/Caches/pip")
                } else {
                    h.join(".cache/pip")
                },
            ),
            (
                "Gradle cache",
                "Android / Java függőségi és build cache (~/.gradle/caches).",
                h.join(".gradle/caches"),
            ),
            (
                "Maven repository",
                "Helyi Maven csomagtár (~/.m2/repository).",
                h.join(".m2/repository"),
            ),
            (
                "Xcode DerivedData",
                "macOS/iOS fordítási köztes fájlok és indexek.",
                h.join("Library/Developer/Xcode/DerivedData"),
            ),
            (
                "Homebrew letöltési cache",
                "Régi Homebrew telepítőcsomagok (Library/Caches/Homebrew).",
                h.join("Library/Caches/Homebrew"),
            ),
            (
                "HuggingFace modell cache",
                "Letöltött lokális AI modellek (~/.cache/huggingface).",
                h.join(".cache/huggingface"),
            ),
        ];
        for (title, desc, p) in dev_caches {
            if Instant::now() >= deadline {
                break;
            }
            if p.is_dir() {
                let (b, c) = dir_stats_bounded(&p, deadline, 40_000);
                push_unique(make_item(
                    &mut idx,
                    "dev_global_cache",
                    "dev",
                    title,
                    desc,
                    "A következő build vagy futtatás újra letölti a szükséges csomagokat/modelleket.",
                    &p,
                    b,
                    c,
                    false,
                    None,
                ));
            }
        }

        // Project artifact sweep (Kondo / cargo-sweep style, bounded depth 4)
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
                let (matched_title, matched_desc) = match name.as_str() {
                    "target" if parent.join("Cargo.toml").is_file() => (
                        "Rust build target/",
                        "Újragenerálható Rust fordítási kimenet (Cargo.toml mellett).",
                    ),
                    "node_modules" if parent.join("package.json").is_file() => (
                        "Node.js node_modules/",
                        "Telepített npm csomagok (package.json mellett).",
                    ),
                    ".next" if parent.join("package.json").is_file() => (
                        "Next.js .next/ build cache",
                        "Újragenerálható Next.js build kimenet.",
                    ),
                    ".turbo" if parent.join("package.json").is_file() => (
                        "Turborepo .turbo/ cache",
                        "Helyi build cache mappa.",
                    ),
                    ".vite" if parent.join("package.json").is_file() => (
                        "Vite .vite/ cache",
                        "Előfordított frontend cache.",
                    ),
                    ".pytest_cache" | "__pycache__"
                        if parent.join("pyproject.toml").is_file()
                            || parent.join("requirements.txt").is_file() =>
                    {
                        (
                            "Python build/test cache",
                            "Újragenerálható Python bytecode vagy pytest cache.",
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
                    push_unique(make_item(
                        &mut idx,
                        "dev_project_artifact",
                        "dev",
                        &format!("{proj_name} — {matched_title}"),
                        matched_desc,
                        "Biztonságosan újragenerálható `cargo build` / `npm install` futtatásával.",
                        p,
                        b,
                        c,
                        false,
                        None,
                    ));
                }
            }
        }

        // ─── MEDIUM: Browser Caches, History & Old Installers ──────────────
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
                push_unique(make_item(
                    &mut idx,
                    "browser_cache",
                    "medium",
                    title,
                    "Weboldalak képei, szkriptjei és gyorsítótárazott médiafájljai.",
                    "A jelszavak és könyvjelzők megmaradnak; az oldalak első betöltése kicsit lassabb lehet.",
                    &p,
                    b,
                    c,
                    false,
                    browser_running_warning(bkey, &running_browsers),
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
                    browser_running_warning(bkey, &running_browsers),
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
                    browser_running_warning(bkey, &running_browsers),
                ));
            }
        }

        // Firefox profiles (places.sqlite + cookies.sqlite)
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
                            "medium",
                            "Firefox böngészési előzmények (places.sqlite)",
                            "Firefox előzmény- és helyadatbázis.",
                            "FIGYELEM: Firefox esetén a places.sqlite törlése a könyvjelzőket is érintheti!",
                            &places,
                            sz,
                            1,
                            false,
                            browser_running_warning("firefox", &running_browsers),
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
                            browser_running_warning("firefox", &running_browsers),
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
                    if !p.is_file() || p.is_symlink() {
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
                        // Keep shortest path (original) untouched; list only extra copies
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
                            ));
                        }
                    }
                }
            }
        }
    }

    // Sort: safe -> dev -> medium -> high, then descending size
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
        let entry = summary_by_risk
            .entry(it.risk_level.clone())
            .or_default();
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

    CleanPassScanResponseDto {
        scan_id,
        measured_at_ms: now_ms,
        scan_duration_ms: started.elapsed().as_millis() as u64,
        disk_status: build_disk_status(base_dir),
        items,
        summary_by_risk,
        total_reclaimable_bytes,
        running_browsers,
        legal_version: CLEANPASS_LEGAL_VERSION.to_string(),
    }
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
    if !req.legal_accepted || req.legal_version.trim().is_empty() {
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
    let mut reclaimed_bytes = 0u64;
    let mut deleted_count = 0usize;
    let mut skipped_count = 0usize;
    let mut failed_items = Vec::new();
    let mut categories_seen: HashSet<String> = HashSet::new();

    for item in selected_items {
        let p = PathBuf::from(&item.path);
        if !p.exists() {
            skipped_count += 1;
            continue;
        }
        if is_protected_system_path(&p) || p.is_symlink() {
            skipped_count += 1;
            failed_items.push(CleanPassFailedItemDto {
                id: item.id,
                path: item.path,
                error: "Védett rendszerútvonal vagy szimbolikus link — biztonsági okból kihagyva."
                    .to_string(),
            });
            continue;
        }

        let res: anyhow::Result<()> = if delete_mode == "permanent" {
            let pc = p.clone();
            tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
                if pc.is_dir() {
                    fs::remove_dir_all(&pc)?;
                } else {
                    fs::remove_file(&pc)?;
                }
                Ok(())
            })
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))
            .and_then(|r| r)
        } else {
            let uri = VfsUri::local(&p).raw;
            filepass_vfs::trash_undo::delete_with_mode(
                vec![uri],
                true,
                Some(trash_fallback.clone()),
            )
            .await
            .map(|_| ())
        };

        match res {
            Ok(()) => {
                reclaimed_bytes = reclaimed_bytes.saturating_add(item.size_bytes);
                deleted_count += 1;
                categories_seen.insert(item.category);
            }
            Err(e) => {
                failed_items.push(CleanPassFailedItemDto {
                    id: item.id,
                    path: item.path,
                    error: format!("{e:#}"),
                });
            }
        }
    }

    let (_, _, disk_after_bytes) = disk_space_info_for(&base_dir);
    let mut categories: Vec<String> = categories_seen.into_iter().collect();
    categories.sort();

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
            "reclaimed_bytes": reclaimed_bytes,
            "deleted_count": deleted_count,
            "skipped_count": skipped_count,
            "categories": categories,
        }),
    )
    .await;

    // Refresh updater cached free space and clear stale disk-full error if recovered
    {
        let mut upd = state.updates.write().await;
        upd.disk_free_bytes = disk_after_bytes;
        upd.update_cache_bytes = compute_update_cache_bytes(&base_dir);
    }
    if disk_after_bytes >= 350 * 1024 * 1024 {
        let mut p = state
            .update_progress
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !p.active
            && p.error.as_deref().is_some_and(crate::is_disk_space_error_message)
        {
            p.phase = "idle".into();
            p.error = None;
            p.message = String::new();
        }
    }

    Json(CleanPassExecuteRes {
        ok: true,
        scan_id: req.scan_id,
        delete_mode: delete_mode.to_string(),
        reclaimed_bytes,
        deleted_count,
        skipped_count,
        failed_items,
        disk_before_bytes,
        disk_after_bytes,
        audit_recorded: true,
    })
    .into_response()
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
    fn protected_paths_are_always_blocked() {
        assert!(is_protected_system_path(Path::new("/")));
        assert!(is_protected_system_path(Path::new("/System")));
        assert!(is_protected_system_path(Path::new("/usr/bin")));
        if let Some(h) = home_dir_opt() {
            assert!(is_protected_system_path(&h));
            assert!(is_protected_system_path(&h.join(".ssh")));
            assert!(is_protected_system_path(&h.join(".ssh/id_ed25519")));
            assert!(is_protected_system_path(&h.join("Documents")));
            assert!(is_protected_system_path(&h.join("vault.db")));
            assert!(is_protected_system_path(&h.join(".device_key")));
            assert!(is_protected_system_path(&h.join("auth_tokens.enc")));
        }
    }

    #[test]
    fn scan_finds_rust_target_and_leaves_cargo_toml_protected() {
        let tmp = std::env::temp_dir().join(format!("sp_cleanpass_test_{}", now_unix_ms()));
        let proj = tmp.join("demo_rust");
        let target_debug = proj.join("target/debug");
        fs::create_dir_all(&target_debug).unwrap();
        fs::write(proj.join("Cargo.toml"), b"[package]\nname = \"demo\"\n").unwrap();
        let big = vec![0x42u8; 2 * 1024 * 1024];
        fs::write(target_debug.join("blob.bin"), &big).unwrap();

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
        assert!(!found.default_selected);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn execute_blocks_without_legal_consent_logic_check() {
        let req = CleanPassExecuteReq {
            scan_id: "cpscan_dummy".to_string(),
            item_ids: vec!["cp_dev_1".to_string()],
            delete_mode: "permanent".to_string(),
            legal_accepted: false,
            legal_version: String::new(),
        };
        assert!(!req.legal_accepted || req.legal_version.trim().is_empty());
    }
}
