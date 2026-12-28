use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_auth::{BrowserOpener, SystemBrowserOpener};
use filepass_vault::{UpsertAgentBlueprintReq, UpsertAgentReq};
use serde::{Deserialize, Serialize};

use crate::{AppState, CURRENT_VERSION, api_err, load_enriched_profile, local_machine_label, record_audit_event};

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn shell_config_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("SKILLPASS_SUITE_CONFIG_DIR")
        && !custom.trim().is_empty()
    {
        return PathBuf::from(custom);
    }
    crate::config_base_dir()
}

fn suite_apps_dir(base: &Path) -> PathBuf {
    base.join("suite-apps")
}

fn suite_context_path(base: &Path) -> PathBuf {
    base.join("suite-context.json")
}

fn shell_manifest_path(base: &Path) -> PathBuf {
    base.join("skillpass-shell-manifest.json")
}

fn shell_audit_path(base: &Path) -> PathBuf {
    base.join("shell-access-audit.json")
}

fn imported_assets_path(base: &Path) -> PathBuf {
    base.join("imported-ecosystem-assets.json")
}

fn imported_skills_dir(base: &Path) -> PathBuf {
    base.join("imported-skills")
}

#[cfg(unix)]
fn set_mode_0600(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn set_mode_0600(_path: &Path) {}

pub(crate) fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create dir {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension("json.tmp");
    let data = serde_json::to_vec_pretty(value).map_err(|e| format!("JSON serialize error: {e}"))?;
    let mut opts = fs::OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(&tmp)
        .map_err(|e| format!("Write open error {}: {e}", tmp.display()))?;
    f.write_all(&data)
        .map_err(|e| format!("Write error {}: {e}", tmp.display()))?;
    f.sync_all().ok();
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("Rename error {}: {e}", path.display()))?;
    set_mode_0600(path);
    Ok(())
}

#[derive(Debug, Clone, Copy)]
struct CompanionSpec {
    slug: &'static str,
    legacy_slugs: &'static [&'static str],
    app_id: &'static str,
    name: &'static str,
    short_name: &'static str,
    tagline_hu: &'static str,
    tagline_en: &'static str,
    accent: &'static str,
    mac_bundle: &'static str,
    win_exe: &'static str,
    linux_bin: &'static str,
    machine_bound: bool,
    capabilities: &'static [&'static str],
}

const COMPANION_CATALOG: &[CompanionSpec] = &[
    CompanionSpec {
        slug: "ai-creative-agency",
        legacy_slugs: &["everengine"],
        app_id: "space.skillpass.everengine",
        name: "EverEngine AI Creative Agency",
        short_name: "EverEngine",
        tagline_hu: "5-fázisú Lean Marketing OS & AI OS",
        tagline_en: "5-Phase Lean Marketing OS & AI OS",
        accent: "#2563eb",
        mac_bundle: "EverEngine Creative Agency.app",
        win_exe: "EverEngine Creative Agency.exe",
        linux_bin: "ai-creative-agency",
        machine_bound: true,
        capabilities: &["agency", "kb", "flywheel", "workflows", "projects"],
    },
    CompanionSpec {
        slug: "vpe",
        legacy_slugs: &["vpe-studio"],
        app_id: "space.skillpass.vpe",
        name: "VPE Studio",
        short_name: "VPE Studio",
        tagline_hu: "Videó perszonalizáció & Signage",
        tagline_en: "Video Personalization & Signage",
        accent: "#0284c7",
        mac_bundle: "VPE Studio.app",
        win_exe: "VPE Studio.exe",
        linux_bin: "vpe",
        machine_bound: true,
        capabilities: &["video", "signage", "render", "datasets"],
    },
    CompanionSpec {
        slug: "sqe",
        legacy_slugs: &[],
        app_id: "space.skillpass.sqe",
        name: "SQE (Squeezy Engine)",
        short_name: "SQE",
        tagline_hu: "Ügyfélépítési folyamat & MCP szervező",
        tagline_en: "Customer Acquisition Engine & MCP",
        accent: "#4f46e5",
        mac_bundle: "Squeezy Engine.app",
        win_exe: "Squeezy Engine.exe",
        linux_bin: "sqe",
        machine_bound: true,
        capabilities: &["icp", "research", "prospecting", "outreach", "mcp"],
    },
    CompanionSpec {
        slug: "cjm",
        legacy_slugs: &["cjm-guru"],
        app_id: "space.skillpass.cjm",
        name: "CJM.Guru",
        short_name: "CJM.Guru",
        tagline_hu: "Ügyfélút, scoring & szimulátor",
        tagline_en: "Customer Journey, Scoring & Simulator",
        accent: "#7c3aed",
        mac_bundle: "CJM.Guru.app",
        win_exe: "CJM.Guru.exe",
        linux_bin: "cjm",
        machine_bound: true,
        capabilities: &["cjm", "crm", "scoring", "simulator"],
    },
    CompanionSpec {
        slug: "cmn",
        legacy_slugs: &["cmn-studio"],
        app_id: "space.skillpass.cmn",
        name: "CMN Studio",
        short_name: "CMN Studio",
        tagline_hu: "Hirdetési hálózat, kredit & audit",
        tagline_en: "Ad Network, Credits & Audit",
        accent: "#059669",
        mac_bundle: "CMN Studio.app",
        win_exe: "CMN Studio.exe",
        linux_bin: "cmn",
        machine_bound: true,
        capabilities: &["ads", "publishers", "credits", "monitorcat"],
    },
    CompanionSpec {
        slug: "aisentinel",
        legacy_slugs: &[],
        app_id: "space.skillpass.aisentinel",
        name: "AI Sentinel",
        short_name: "AI Sentinel",
        tagline_hu: "Biztonság, AIOps, patch & audit",
        tagline_en: "Security, AIOps, Patch & Audit",
        accent: "#dc2626",
        mac_bundle: "AI Sentinel.app",
        win_exe: "AI Sentinel.exe",
        linux_bin: "aisentinel",
        machine_bound: true,
        capabilities: &["security", "aiops", "patch", "cleaner", "audit"],
    },
    CompanionSpec {
        slug: "smm",
        legacy_slugs: &["squeezy-smm"],
        app_id: "space.skillpass.squeezy.smm",
        name: "SMM",
        short_name: "SMM",
        tagline_hu: "Social Media naptár, inbox & hirdetések",
        tagline_en: "Social Media Calendar, Inbox & Ads",
        accent: "#0ea5e9",
        mac_bundle: "SMM.app",
        win_exe: "SMM.exe",
        linux_bin: "smm",
        machine_bound: true,
        capabilities: &["smm", "calendar", "mirror", "media", "mcp"],
    },
    CompanionSpec {
        slug: "aibuilder",
        legacy_slugs: &["aibuilder-studio"],
        app_id: "space.skillpass.aibuilder",
        name: "AI Builder Studio",
        short_name: "AI Builder Studio",
        tagline_hu: "Tiszta kódú weboldalkészítő & MCP",
        tagline_en: "Clean-Code Web Builder & MCP",
        accent: "#0d9488",
        mac_bundle: "AIBuilder Studio.app",
        win_exe: "AIBuilder Studio.exe",
        linux_bin: "aibuilder",
        machine_bound: true,
        capabilities: &["webbuilder", "puck", "deploy", "mcp"],
    },
    CompanionSpec {
        slug: "aibizdev",
        legacy_slugs: &["bizdevpass"],
        app_id: "space.skillpass.aibizdev",
        name: "AI BizDev",
        short_name: "AI BizDev",
        tagline_hu: "Vezetői irányítópult & 60 eszköz (L-MOD-3)",
        tagline_en: "Executive Command Center & 60 tools (L-MOD-3)",
        accent: "#0284c7",
        mac_bundle: "AI BizDev.app",
        win_exe: "AI BizDev.exe",
        linux_bin: "aibizdev",
        machine_bound: true,
        capabilities: &["bizdev", "strategy", "okr", "frameworks"],
    },
    CompanionSpec {
        slug: "governance",
        legacy_slugs: &["govpass"],
        app_id: "space.skillpass.governance",
        name: "Governance",
        short_name: "Governance",
        tagline_hu: "AI Governance, NIS2, ISO & AI-Érettség",
        tagline_en: "AI Governance, NIS2, ISO & AI Readiness",
        accent: "#0f766e",
        mac_bundle: "Governance.app",
        win_exe: "Governance.exe",
        linux_bin: "governance",
        machine_bound: true,
        capabilities: &["governance", "aiact", "nis2", "iso42001", "aiaudit"],
    },
];

pub(crate) fn canonical_companion_slug(slug: &str) -> String {
    let clean = slug.trim().to_ascii_lowercase();
    if let Some(spec) = COMPANION_CATALOG
        .iter()
        .find(|s| s.slug == clean || s.legacy_slugs.contains(&clean.as_str()))
    {
        spec.slug.to_string()
    } else {
        clean
    }
}

fn find_spec(slug: &str) -> Option<&'static CompanionSpec> {
    let clean = slug.trim().to_ascii_lowercase();
    COMPANION_CATALOG.iter().find(|s| {
        s.slug == clean
            || s.app_id == clean
            || s.legacy_slugs.contains(&clean.as_str())
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct SuiteAppEntry {
    pub slug: String,
    #[serde(default)]
    pub app_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub bundle_path: String,
    #[serde(default)]
    pub daemon_url: String,
    #[serde(default)]
    pub pid: u32,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellManifestDto {
    pub shell_installed: bool,
    pub shell_version: String,
    pub daemon_url: String,
    pub machine_id: String,
    pub min_companion_protocol: u32,
    pub download_url: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompanionAppDto {
    pub slug: String,
    pub app_id: String,
    pub name: String,
    pub short_name: String,
    pub tagline_hu: String,
    pub tagline_en: String,
    pub accent: String,
    pub installed: bool,
    pub running: bool,
    pub bundle_path: String,
    pub daemon_url: String,
    pub version: String,
    pub pid: u32,
    pub machine_bound: bool,
    pub binding_mode: String,
    pub device_bound_ok: bool,
    pub authorized_for_account: bool,
    pub closed_source: bool,
    pub last_access_ms: Option<u64>,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellAuditEntryDto {
    pub id: String,
    pub timestamp_ms: u64,
    pub app_slug: String,
    pub app_name: String,
    pub account_sub: String,
    pub machine_id: String,
    pub resource_kind: String,
    pub action: String,
    pub summary: String,
    pub allowed: bool,
    pub blake3_prev: String,
    pub blake3_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportedEcosystemAssetDto {
    pub id: String,
    pub source_domain: String,
    pub kind: String, // "skill" | "agent" | "mcp"
    pub slug: String,
    pub name: String,
    pub description: String,
    pub target_path: String,
    pub enabled: bool,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FleetDeviceDto {
    pub device_id: String,
    pub endpoint_id: String,
    pub device_name: String,
    pub os: String,
    pub is_current: bool,
    pub online: bool,
    pub app_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub sync_level: String, // "full_cloud_p2p" | "cloud_profile" | "p2p_lan" | "local_only"
    pub connection_kind: String,
    pub rtt_ms: Option<u64>,
    pub last_sync_ms: u64,
    pub file_count: usize,
}

fn read_app_entry(base: &Path, slug: &str) -> Option<SuiteAppEntry> {
    let raw = fs::read_to_string(suite_apps_dir(base).join(format!("{slug}.json"))).ok()?;
    serde_json::from_str(&raw).ok()
}

fn compute_machine_id(node_id: &str) -> String {
    let host = local_machine_label();
    let seed = format!("sp-machine::{host}::{node_id}");
    let h = blake3::hash(seed.as_bytes()).to_hex();
    format!("SP-DEV-{}", h[..12].to_ascii_uppercase())
}

fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    #[cfg(unix)]
    {
        Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

fn resolve_companion_path(base: &Path, spec: &CompanionSpec) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let sys_app = PathBuf::from("/Applications").join(spec.mac_bundle);
        if sys_app.is_dir() {
            return Some(sys_app);
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            let user_app = home.join("Applications").join(spec.mac_bundle);
            if user_app.is_dir() {
                return Some(user_app);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            let c1 = local_app.join("Programs").join(spec.slug).join(spec.win_exe);
            if c1.is_file() {
                return Some(c1);
            }
            let c2 = local_app.join(spec.name).join(spec.win_exe);
            if c2.is_file() {
                return Some(c2);
            }
        }
        if let Some(pf) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
            let c3 = pf.join(spec.name).join(spec.win_exe);
            if c3.is_file() {
                return Some(c3);
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            let c1 = home.join(".local/bin").join(spec.linux_bin);
            if c1.is_file() {
                return Some(c1);
            }
        }
        for root in ["/usr/bin", "/usr/local/bin", "/opt"] {
            let c = Path::new(root).join(spec.linux_bin);
            if c.exists() {
                return Some(c);
            }
        }
    }

    // Fallback to registered bundle_path in ~/.config/skillpass/suite-apps/<slug>.json
    let _ = (spec.win_exe, spec.linux_bin, spec.mac_bundle);
    if let Some(entry) = read_app_entry(base, spec.slug)
        && !entry.bundle_path.trim().is_empty()
    {
        let p = PathBuf::from(&entry.bundle_path);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

pub(crate) fn write_shell_startup_manifests(daemon_url: &str, node_id: &str) {
    let base = shell_config_dir();
    let machine_id = compute_machine_id(node_id);
    let manifest = ShellManifestDto {
        shell_installed: true,
        shell_version: CURRENT_VERSION.to_string(),
        daemon_url: daemon_url.trim_end_matches('/').to_string(),
        machine_id,
        min_companion_protocol: 1,
        download_url: "https://skillpass.space/download".to_string(),
        updated_at_ms: now_ms(),
    };
    let _ = atomic_write_json(&shell_manifest_path(&base), &manifest);

    let self_entry = SuiteAppEntry {
        slug: "skillpass-space".to_string(),
        app_id: "space.skillpass.desktop".to_string(),
        name: "SkillPass Space".to_string(),
        bundle_path: std::env::current_exe()
            .ok()
            .and_then(|e| {
                e.ancestors()
                    .find(|a| a.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(".app")))
                    .map(|p| p.to_string_lossy().to_string())
            })
            .unwrap_or_default(),
        daemon_url: daemon_url.trim_end_matches('/').to_string(),
        pid: std::process::id(),
        version: CURRENT_VERSION.to_string(),
        capabilities: vec!["hub", "sso", "vault", "files", "workspaces", "webpass"]
            .into_iter()
            .map(String::from)
            .collect(),
        updated_at_ms: now_ms(),
    };
    let _ = atomic_write_json(&suite_apps_dir(&base).join("skillpass-space.json"), &self_entry);
}

fn load_audit_entries(base: &Path) -> Vec<ShellAuditEntryDto> {
    let Ok(raw) = fs::read_to_string(shell_audit_path(base)) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub(crate) fn append_shell_audit_entry(
    base: &Path,
    app_slug: &str,
    app_name: &str,
    account_sub: &str,
    machine_id: &str,
    resource_kind: &str,
    action: &str,
    summary: &str,
    allowed: bool,
) -> ShellAuditEntryDto {
    let mut entries = load_audit_entries(base);
    let prev_hash = entries
        .first()
        .map(|e| e.blake3_hash.clone())
        .unwrap_or_else(|| "0".repeat(64));
    let ts = now_ms();
    let id = format!("sa-{ts}-{}", entries.len() + 1);
    let digest_input = format!(
        "{prev_hash}|{id}|{ts}|{app_slug}|{account_sub}|{machine_id}|{resource_kind}|{action}|{summary}|{allowed}"
    );
    let blake3_hash = blake3::hash(digest_input.as_bytes()).to_hex().to_string();
    let rec = ShellAuditEntryDto {
        id,
        timestamp_ms: ts,
        app_slug: app_slug.to_string(),
        app_name: app_name.to_string(),
        account_sub: account_sub.to_string(),
        machine_id: machine_id.to_string(),
        resource_kind: resource_kind.to_string(),
        action: action.to_string(),
        summary: summary.to_string(),
        allowed,
        blake3_prev: prev_hash,
        blake3_hash,
    };
    entries.insert(0, rec.clone());
    entries.truncate(200);
    let _ = atomic_write_json(&shell_audit_path(base), &entries);
    rec
}

fn load_imported_assets(base: &Path) -> Vec<ImportedEcosystemAssetDto> {
    let Ok(raw) = fs::read_to_string(imported_assets_path(base)) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn sanitize_asset_slug(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if (ch == ' ' || ch == '.' || ch == '/') && !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "imported-asset".to_string()
    } else {
        trimmed
    }
}

fn validate_safe_mcp_target(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("MCP URL vagy azonosító megadása kötelező.".to_string());
    }
    if t.contains("..") || t.contains('\n') || t.contains('\r') || t.contains(';') || t.contains('|') || t.contains('`') || t.contains("$(") {
        return Err("Biztonsági okból nem engedélyezett karakterek az MCP célpontban.".to_string());
    }
    if t.starts_with("https://") || t.starts_with("http://127.0.0.1") || t.starts_with("http://localhost") {
        return Ok(t.to_string());
    }
    Err("Biztonsági szabály: importált MCP végpont csak HTTPS (vagy helyi loopback) URL lehet.".to_string())
}

fn build_companion_list(base: &Path, machine_id: &str) -> Vec<CompanionAppDto> {
    let audit = load_audit_entries(base);
    let mut last_access: HashMap<String, u64> = HashMap::new();
    for a in &audit {
        last_access
            .entry(a.app_slug.clone())
            .and_modify(|ts| {
                if a.timestamp_ms > *ts {
                    *ts = a.timestamp_ms;
                }
            })
            .or_insert(a.timestamp_ms);
    }

    COMPANION_CATALOG
        .iter()
        .map(|spec| {
            let entry = read_app_entry(base, spec.slug);
            let bundle = resolve_companion_path(base, spec);
            let running = entry.as_ref().is_some_and(|e| is_pid_alive(e.pid));
            let installed = bundle.is_some() || running;
            CompanionAppDto {
                slug: spec.slug.to_string(),
                app_id: spec.app_id.to_string(),
                name: spec.name.to_string(),
                short_name: spec.short_name.to_string(),
                tagline_hu: spec.tagline_hu.to_string(),
                tagline_en: spec.tagline_en.to_string(),
                accent: spec.accent.to_string(),
                installed,
                running,
                bundle_path: bundle
                    .map(|p| p.to_string_lossy().to_string())
                    .or_else(|| entry.as_ref().map(|e| e.bundle_path.clone()))
                    .unwrap_or_default(),
                daemon_url: entry.as_ref().map(|e| e.daemon_url.clone()).unwrap_or_default(),
                version: entry.as_ref().map(|e| e.version.clone()).unwrap_or_default(),
                pid: if running {
                    entry.as_ref().map(|e| e.pid).unwrap_or(0)
                } else {
                    0
                },
                machine_bound: spec.machine_bound,
                binding_mode: if spec.machine_bound {
                    "hardware_bound".to_string()
                } else {
                    "id_entitled".to_string()
                },
                device_bound_ok: !machine_id.is_empty(),
                authorized_for_account: true,
                closed_source: true,
                last_access_ms: last_access.get(spec.slug).copied(),
                capabilities: spec.capabilities.iter().map(|s| (*s).to_string()).collect(),
            }
        })
        .collect()
}

pub(crate) async fn shell_status_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base = shell_config_dir();
    let machine_id = compute_machine_id(&state.remote_p2p.node_id().to_string());
    let auth = state.auth.status().await;
    let apps = build_companion_list(&base, &machine_id);
    let installed_count = apps.iter().filter(|a| a.installed).count();
    let running_count = apps.iter().filter(|a| a.running).count();
    let audit_count = load_audit_entries(&base).len();
    let imported_count = load_imported_assets(&base).len();
    Json(serde_json::json!({
        "ok": true,
        "shell_installed": true,
        "shell_version": CURRENT_VERSION,
        "machine_id": machine_id,
        "machine_name": local_machine_label(),
        "active_sub": auth.user.as_ref().map(|u| u.sub.clone()),
        "companion_total": apps.len(),
        "companion_installed": installed_count,
        "companion_running": running_count,
        "audit_count": audit_count,
        "imported_count": imported_count,
        "download_url": "https://skillpass.space/download"
    }))
}

pub(crate) async fn shell_companion_apps_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base = shell_config_dir();
    let machine_id = compute_machine_id(&state.remote_p2p.node_id().to_string());
    Json(build_companion_list(&base, &machine_id))
}

#[derive(Deserialize)]
pub(crate) struct LaunchCompanionReq {
    pub slug: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub handoff: Option<serde_json::Value>,
}

pub(crate) async fn shell_companion_launch_handler(
    State(state): State<AppState>,
    Json(req): Json<LaunchCompanionReq>,
) -> Response {
    let Some(spec) = find_spec(&req.slug) else {
        return api_err(
            StatusCode::NOT_FOUND,
            format!("Ismeretlen társalkalmazás: {}", req.slug),
        );
    };
    let base = shell_config_dir();
    let machine_id = compute_machine_id(&state.remote_p2p.node_id().to_string());
    let auth = state.auth.status().await;
    let sub = auth
        .user
        .as_ref()
        .map(|u| u.sub.clone())
        .unwrap_or_else(|| "local".to_string());

    let Some(target) = resolve_companion_path(&base, spec) else {
        append_shell_audit_entry(
            &base,
            spec.slug,
            spec.name,
            &sub,
            &machine_id,
            "companion_app",
            "launch",
            "App not installed on this machine",
            false,
        );
        return api_err(
            StatusCode::NOT_FOUND,
            format!("{} nincs telepítve ezen a gépen.", spec.name),
        );
    };

    // Write shared suite-context.json so the companion app immediately picks up active workspace & SSO identity
    let mut ctx_val = fs::read_to_string(suite_context_path(&base))
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if let Some(obj) = ctx_val.as_object_mut() {
        obj.insert("target_app".to_string(), serde_json::json!(spec.slug));
        if let Some(ws) = req.workspace_id.as_deref().filter(|s| !s.trim().is_empty()) {
            obj.insert("workspace_id".to_string(), serde_json::json!(ws));
        }
        if let Some(h) = req.handoff {
            obj.insert(
                "handoff".to_string(),
                serde_json::json!({
                    "from_app": "skillpass-space",
                    "target_app": spec.slug,
                    "action": "shell_launch",
                    "payload": h,
                    "created_at_ms": now_ms(),
                }),
            );
        }
        obj.insert("updated_at_ms".to_string(), serde_json::json!(now_ms()));
    }
    let _ = atomic_write_json(&suite_context_path(&base), &ctx_val);

    #[cfg(target_os = "macos")]
    let spawn_res = Command::new("open").arg("-a").arg(&target).spawn();
    #[cfg(not(target_os = "macos"))]
    let spawn_res = Command::new(&target).spawn();

    match spawn_res {
        Ok(_) => {
            append_shell_audit_entry(
                &base,
                spec.slug,
                spec.name,
                &sub,
                &machine_id,
                "companion_app",
                "launch",
                &format!("Launched {}", target.display()),
                true,
            );
            record_audit_event(
                &state,
                "shell.companion_launch",
                spec.app_id,
                serde_json::json!({ "slug": spec.slug, "path": target.display().to_string() }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "slug": spec.slug,
                "name": spec.name,
                "bundle_path": target.display().to_string(),
            }))
            .into_response()
        }
        Err(e) => api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Nem sikerült elindítani ({}): {e}", spec.name),
        ),
    }
}

#[derive(Deserialize)]
pub(crate) struct ShellDataAccessReq {
    pub app_slug: String,
    pub resource_kind: String, // "workspaces" | "contacts" | "projects" | "notes" | "vault_files"
    #[serde(default = "default_read")]
    pub action: String,
    #[serde(default)]
    pub summary: String,
}

fn default_read() -> String {
    "read".to_string()
}

pub(crate) async fn shell_data_access_handler(
    State(state): State<AppState>,
    Json(req): Json<ShellDataAccessReq>,
) -> Response {
    let base = shell_config_dir();
    let machine_id = compute_machine_id(&state.remote_p2p.node_id().to_string());
    let spec = find_spec(&req.app_slug);
    let app_name = spec.map(|s| s.name).unwrap_or(req.app_slug.as_str());
    let auth = state.auth.status().await;
    let sub = auth
        .user
        .as_ref()
        .map(|u| u.sub.clone())
        .unwrap_or_else(|| "local".to_string());

    let allowed = spec.is_some()
        && matches!(
            req.resource_kind.as_str(),
            "workspaces" | "contacts" | "projects" | "notes" | "vault_files" | "sso_assertion"
        );
    let entry = append_shell_audit_entry(
        &base,
        &req.app_slug,
        app_name,
        &sub,
        &machine_id,
        &req.resource_kind,
        &req.action,
        if req.summary.trim().is_empty() {
            if allowed {
                "Authorized SkillPass Space data access"
            } else {
                "Blocked unauthorized app or resource"
            }
        } else {
            req.summary.trim()
        },
        allowed,
    );
    record_audit_event(
        &state,
        "shell.data_access",
        &req.app_slug,
        serde_json::json!({
            "resource_kind": req.resource_kind,
            "action": req.action,
            "allowed": allowed,
            "blake3_hash": entry.blake3_hash,
        }),
    )
    .await;

    if !allowed {
        return api_err(
            StatusCode::FORBIDDEN,
            "Hozzáférés megtagadva: ismeretlen társalkalmazás vagy tiltott erőforrás.",
        );
    }
    Json(serde_json::json!({ "ok": true, "audit": entry })).into_response()
}

pub(crate) async fn shell_audit_handler() -> impl IntoResponse {
    let base = shell_config_dir();
    Json(load_audit_entries(&base))
}

#[derive(Deserialize)]
pub(crate) struct OpenExternalReq {
    pub url: String,
}

pub(crate) async fn shell_open_external_handler(Json(req): Json<OpenExternalReq>) -> Response {
    let trimmed = req.url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return api_err(StatusCode::BAD_REQUEST, "Csak HTTP/HTTPS link nyitható meg.");
    }
    match SystemBrowserOpener.open_with_browser(trimmed, None) {
        Ok(()) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

fn normalize_version_tag(raw: &str) -> String {
    raw.trim().trim_start_matches(['v', 'V']).to_string()
}

pub(crate) async fn shell_fleet_devices_handler(State(state): State<AppState>) -> impl IntoResponse {
    let dash = state.sync.dashboard().await.ok();
    let prof = load_enriched_profile(&state).await.ok();
    let vault = state.vault.clone();
    let known = tokio::task::spawn_blocking(move || vault.list_devices().unwrap_or_default())
        .await
        .unwrap_or_default();
    let raw_latest = state
        .updates
        .read()
        .await
        .latest_version
        .clone()
        .unwrap_or_else(|| CURRENT_VERSION.to_string());
    let latest_version = normalize_version_tag(&raw_latest);
    let local_update_avail = state.updates.read().await.update_available;
    let cloud_on = prof
        .as_ref()
        .map(|p| p.sync_mask.cloud_sync_enabled)
        .unwrap_or(false);
    let peer_count = dash.as_ref().map(|d| d.peers.len()).unwrap_or(0);
    let local_sync_level = match (cloud_on, peer_count > 0) {
        (true, true) => "full_cloud_p2p",
        (true, false) => "cloud_profile",
        (false, true) => "p2p_lan",
        (false, false) => "local_only",
    };

    let mut out: Vec<FleetDeviceDto> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let self_ep = dash
        .as_ref()
        .map(|d| d.status.endpoint_id.clone())
        .unwrap_or_default();
    let self_name = dash
        .as_ref()
        .map(|d| d.device_name.clone())
        .unwrap_or_else(local_machine_label);
    let os_label = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    seen_ids.insert(self_ep.clone());
    seen_ids.insert(self_name.to_ascii_lowercase());

    out.push(FleetDeviceDto {
        device_id: compute_machine_id(&state.remote_p2p.node_id().to_string()),
        endpoint_id: self_ep,
        device_name: self_name,
        os: os_label,
        is_current: true,
        online: true,
        app_version: CURRENT_VERSION.to_string(),
        latest_version: latest_version.clone(),
        update_available: local_update_avail,
        sync_level: local_sync_level.to_string(),
        connection_kind: "local".to_string(),
        rtt_ms: Some(0),
        last_sync_ms: now_ms(),
        file_count: dash.as_ref().map(|d| d.files.len()).unwrap_or(0),
    });

    if let Some(d) = dash.as_ref() {
        for peer in &d.peers {
            let key_name = peer.device_name.to_ascii_lowercase();
            if seen_ids.contains(&peer.endpoint_id) {
                continue;
            }
            seen_ids.insert(peer.endpoint_id.clone());
            seen_ids.insert(key_name);
            let known_match = known
                .iter()
                .find(|k| k.peer_id == peer.endpoint_id || k.device_name.eq_ignore_ascii_case(&peer.device_name));
            let known_ver = known_match
                .map(|k| normalize_version_tag(&k.app_version))
                .unwrap_or_default();
            let update_avail = !known_ver.is_empty()
                && crate::is_newer_version(&known_ver, &latest_version);
            out.push(FleetDeviceDto {
                device_id: known_match
                    .map(|k| k.id.clone())
                    .unwrap_or_else(|| peer.short_id.clone()),
                endpoint_id: peer.endpoint_id.clone(),
                device_name: known_match
                    .filter(|k| !k.custom_name.trim().is_empty())
                    .map(|k| k.custom_name.clone())
                    .unwrap_or_else(|| peer.device_name.clone()),
                os: known_match
                    .map(|k| k.os.clone())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "P2P".to_string()),
                is_current: false,
                online: peer.online,
                app_version: known_ver,
                latest_version: latest_version.clone(),
                update_available: update_avail,
                sync_level: if cloud_on {
                    "full_cloud_p2p".to_string()
                } else {
                    "p2p_lan".to_string()
                },
                connection_kind: peer.connection_kind.clone(),
                rtt_ms: peer.rtt_ms,
                last_sync_ms: peer.last_seen_ms,
                file_count: peer.file_count,
            });
        }
    }

    for k in known {
        let key_name = k.device_name.to_ascii_lowercase();
        if (!k.peer_id.is_empty() && seen_ids.contains(&k.peer_id)) || seen_ids.contains(&key_name) {
            continue;
        }
        seen_ids.insert(k.id.clone());
        seen_ids.insert(key_name);
        let known_ver = normalize_version_tag(&k.app_version);
        let update_avail = !known_ver.is_empty()
            && crate::is_newer_version(&known_ver, &latest_version);
        out.push(FleetDeviceDto {
            device_id: k.id,
            endpoint_id: k.peer_id,
            device_name: if k.custom_name.trim().is_empty() {
                k.device_name
            } else {
                k.custom_name
            },
            os: if k.os.trim().is_empty() {
                "SkillPass".to_string()
            } else {
                k.os
            },
            is_current: false,
            online: false,
            app_version: known_ver,
            latest_version: latest_version.clone(),
            update_available: update_avail,
            sync_level: if cloud_on {
                "cloud_profile".to_string()
            } else {
                "local_only".to_string()
            },
            connection_kind: "offline".to_string(),
            rtt_ms: None,
            last_sync_ms: k.last_seen_ms,
            file_count: 0,
        });
    }

    Json(out)
}

#[derive(Deserialize)]
pub(crate) struct FleetActionReq {
    pub device_id: String,
    #[serde(default)]
    pub endpoint_id: Option<String>,
    pub action: String, // "sync_now" | "remote_update"
}

pub(crate) async fn dispatch_fleet_cloud_command(
    state: &AppState,
    kind: &str,
    device_id: &str,
    note: &str,
) -> Result<(), String> {
    let token = state
        .auth
        .access_token()
        .await
        .map_err(|_| "Nincs aktív SkillPass.ID munkamenet a felhős parancsküldéshez.".to_string())?;
    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{CURRENT_VERSION}")),
        std::time::Duration::from_secs(8),
    );
    let body = serde_json::json!({
        "kind": kind,
        "drive_id": device_id,
        "drive_name": device_id,
        "note": note,
    });
    let resp = client
        .post("https://app.skillpass.space/api/v1/remote-commands")
        .bearer_auth(token.as_str())
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Felhő hiba: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Felhő parancssor elutasítva (HTTP {})", resp.status()));
    }
    Ok(())
}

pub(crate) async fn shell_fleet_action_handler(
    State(state): State<AppState>,
    Json(req): Json<FleetActionReq>,
) -> Response {
    let base = shell_config_dir();
    let self_node_id = state.remote_p2p.node_id().to_string();
    let machine_id = compute_machine_id(&self_node_id);
    let self_ep = state
        .sync
        .dashboard()
        .await
        .ok()
        .map(|d| d.status.endpoint_id)
        .unwrap_or_default();
    let auth = state.auth.status().await;
    let sub = auth
        .user
        .as_ref()
        .map(|u| u.sub.clone())
        .unwrap_or_else(|| "local".to_string());
    let is_self = req.device_id == machine_id
        || (!self_ep.is_empty() && req.endpoint_id.as_deref() == Some(self_ep.as_str()));
    let latest_ver = normalize_version_tag(
        state
            .updates
            .read()
            .await
            .latest_version
            .as_deref()
            .unwrap_or(CURRENT_VERSION),
    );

    // Resolve remote P2P node id from vault directory if available
    let target_dev_id = req.device_id.clone();
    let target_ep_opt = req.endpoint_id.clone();
    let vault_lookup = state.vault.clone();
    let remote_node_id = tokio::task::spawn_blocking(move || {
        vault_lookup
            .list_devices()
            .unwrap_or_default()
            .into_iter()
            .find(|d| {
                d.id == target_dev_id
                    || (!d.peer_id.is_empty()
                        && target_ep_opt.as_deref() == Some(d.peer_id.as_str()))
            })
            .map(|d| d.remote_node_id)
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default();

    match req.action.as_str() {
        "sync_now" => {
            if is_self {
                crate::schedule_superapp_cloud_sync(&state);
                append_shell_audit_entry(
                    &base,
                    "skillpass-space",
                    "SkillPass Space Fleet",
                    &sub,
                    &machine_id,
                    "fleet_device",
                    "sync_now",
                    "Triggered local cloud & P2P sync",
                    true,
                );
                return Json(serde_json::json!({
                    "ok": true,
                    "mode": "local_started",
                    "action": "sync_now",
                    "device_id": req.device_id,
                    "message_hu": "Szinkronizálás elindítva ezen a gépen.",
                    "message_en": "Sync started on this device."
                }))
                .into_response();
            }

            let last_err: String;
            if !remote_node_id.is_empty() {
                let p2p_res = tokio::time::timeout(
                    std::time::Duration::from_secs(8),
                    state.remote_p2p.send_monitor_admin_update(
                        &remote_node_id,
                        filepass_sync::remote::MonitorAdminUpdateReq {
                            trigger_sync_now: Some(true),
                            ..Default::default()
                        },
                    ),
                )
                .await;
                match p2p_res {
                    Ok(Ok(_)) => {
                        append_shell_audit_entry(
                            &base,
                            "skillpass-space",
                            "SkillPass Space Fleet",
                            &sub,
                            &machine_id,
                            "fleet_device",
                            "sync_now",
                            &format!("Delivered P2P sync_now to {}", req.device_id),
                            true,
                        );
                        return Json(serde_json::json!({
                            "ok": true,
                            "mode": "p2p_delivered",
                            "action": "sync_now",
                            "device_id": req.device_id,
                            "message_hu": "Szinkronizálás elindítva a távoli gépen (Iroh P2P).",
                            "message_en": "Sync started on remote device via Iroh P2P."
                        }))
                        .into_response();
                    }
                    Ok(Err(e)) => last_err = format!("P2P hiba: {e:#}"),
                    Err(_) => last_err = "P2P időtúllépés (8s)".to_string(),
                }
            } else {
                last_err = "A távoli gép P2P node azonosítója még nem szinkronizálódott.".to_string();
            }

            match dispatch_fleet_cloud_command(&state, "sync_now", &req.device_id, "").await {
                Ok(()) => {
                    append_shell_audit_entry(
                        &base,
                        "skillpass-space",
                        "SkillPass Space Fleet",
                        &sub,
                        &machine_id,
                        "fleet_device",
                        "sync_now",
                        &format!("Queued cloud sync_now for {}", req.device_id),
                        true,
                    );
                    Json(serde_json::json!({
                        "ok": true,
                        "mode": "cloud_queued",
                        "action": "sync_now",
                        "device_id": req.device_id,
                        "message_hu": "A gép nem volt elérhető P2P-n — szinkron parancs felhőn sorba állítva.",
                        "message_en": "Peer unreachable over P2P — sync command queued via cloud."
                    }))
                    .into_response()
                }
                Err(ce) => api_err(
                    StatusCode::BAD_GATEWAY,
                    format!("Nem sikerült elérni a távoli gépet ({last_err}; {ce})."),
                ),
            }
        }
        "remote_update" => {
            if is_self {
                if crate::is_store_managed_build() {
                    return api_err(
                        StatusCode::FORBIDDEN,
                        "Áruházi kiadásban a frissítést az alkalmazásbolt kezeli.",
                    );
                }
                crate::trigger_self_app_update_background(&state);
                append_shell_audit_entry(
                    &base,
                    "skillpass-space",
                    "SkillPass Space Fleet",
                    &sub,
                    &machine_id,
                    "fleet_device",
                    "remote_update",
                    &format!("Started self update to v{latest_ver}"),
                    true,
                );
                record_audit_event(
                    &state,
                    "fleet.self_update_started",
                    &req.device_id,
                    serde_json::json!({ "target_version": latest_ver }),
                )
                .await;
                return Json(serde_json::json!({
                    "ok": true,
                    "mode": "local_started",
                    "action": "remote_update",
                    "device_id": req.device_id,
                    "message_hu": format!("Frissítés elindítva ezen a gépen (v{latest_ver}) — letöltés, SHA-256 ellenőrzés és újraindítás folyamatban…"),
                    "message_en": format!("Update started on this device (v{latest_ver}) — downloading, verifying SHA-256, and restarting…")
                }))
                .into_response();
            }

            let last_err: String;
            if !remote_node_id.is_empty() {
                let p2p_res = tokio::time::timeout(
                    std::time::Duration::from_secs(8),
                    state.remote_p2p.send_monitor_admin_update(
                        &remote_node_id,
                        filepass_sync::remote::MonitorAdminUpdateReq {
                            trigger_app_update: Some(true),
                            target_version: Some(latest_ver.clone()),
                            ..Default::default()
                        },
                    ),
                )
                .await;
                match p2p_res {
                    Ok(Ok(_)) => {
                        append_shell_audit_entry(
                            &base,
                            "skillpass-space",
                            "SkillPass Space Fleet",
                            &sub,
                            &machine_id,
                            "fleet_device",
                            "remote_update",
                            &format!("Delivered P2P remote_update (v{latest_ver}) to {}", req.device_id),
                            true,
                        );
                        record_audit_event(
                            &state,
                            "fleet.remote_update_delivered_p2p",
                            &req.device_id,
                            serde_json::json!({ "target_version": latest_ver }),
                        )
                        .await;
                        return Json(serde_json::json!({
                            "ok": true,
                            "mode": "p2p_delivered",
                            "action": "remote_update",
                            "device_id": req.device_id,
                            "message_hu": format!("Távoli frissítés elindítva a cél gépen (Iroh P2P → v{latest_ver})."),
                            "message_en": format!("Remote update triggered on target device (Iroh P2P → v{latest_ver}).")
                        }))
                        .into_response();
                    }
                    Ok(Err(e)) => last_err = format!("P2P hiba: {e:#}"),
                    Err(_) => last_err = "P2P időtúllépés (8s)".to_string(),
                }
            } else {
                last_err = "A cél gép P2P node azonosítója nincs regisztrálva.".to_string();
            }

            match dispatch_fleet_cloud_command(&state, "app_update", &req.device_id, &latest_ver)
                .await
            {
                Ok(()) => {
                    append_shell_audit_entry(
                        &base,
                        "skillpass-space",
                        "SkillPass Space Fleet",
                        &sub,
                        &machine_id,
                        "fleet_device",
                        "remote_update",
                        &format!("Queued cloud app_update (v{latest_ver}) for {}", req.device_id),
                        true,
                    );
                    record_audit_event(
                        &state,
                        "fleet.remote_update_queued_cloud",
                        &req.device_id,
                        serde_json::json!({ "target_version": latest_ver }),
                    )
                    .await;
                    Json(serde_json::json!({
                        "ok": true,
                        "mode": "cloud_queued",
                        "action": "remote_update",
                        "device_id": req.device_id,
                        "message_hu": format!("A cél gép nem volt elérhető P2P-n — a v{latest_ver} frissítési parancs felhőn sorba állítva."),
                        "message_en": format!("Target device unreachable over P2P — v{latest_ver} update queued via cloud.")
                    }))
                    .into_response()
                }
                Err(ce) => {
                    append_shell_audit_entry(
                        &base,
                        "skillpass-space",
                        "SkillPass Space Fleet",
                        &sub,
                        &machine_id,
                        "fleet_device",
                        "remote_update",
                        &format!("FAILED remote_update for {}: {last_err}; {ce}", req.device_id),
                        false,
                    );
                    api_err(
                        StatusCode::BAD_GATEWAY,
                        format!("A távoli frissítés nem indult el ({last_err}; {ce}). Ellenőrizd, hogy a cél gép online-e és van-e RolePass irányítási jogosultság."),
                    )
                }
            }
        }
        _ => api_err(StatusCode::BAD_REQUEST, "Ismeretlen flotta művelet."),
    }
}

#[derive(Deserialize)]
pub(crate) struct ImportAssetReq {
    pub source_domain: String,
    pub kind: String, // "skill" | "agent" | "mcp"
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub content_md: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub mcp_command_or_url: String,
}

pub(crate) async fn shell_import_asset_handler(
    State(state): State<AppState>,
    Json(req): Json<ImportAssetReq>,
) -> Response {
    let kind = req.kind.trim().to_ascii_lowercase();
    if !matches!(kind.as_str(), "skill" | "agent" | "mcp") {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Érvénytelen import típus (skill | agent | mcp).",
        );
    }
    if req.name.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "A név megadása kötelező.");
    }

    // P1-7: AgentShield scan BEFORE writing imported WebPass asset to disk
    let shield_sample = format!(
        "name: {}\ndescription: {}\ncontent:\n{}\nsystem_prompt:\n{}\nmcp:\n{}",
        req.name, req.description, req.content_md, req.system_prompt, req.mcp_command_or_url
    );
    let risk = crate::ecc_shield::assess_tool_risk("webpass_import_asset", &shield_sample, "strict");
    if risk.suggested_action == "block" {
        record_audit_event(
            &state,
            "webpass.import_blocked_agentshield",
            &req.name,
            serde_json::json!({
                "kind": kind,
                "source_domain": req.source_domain,
                "score": risk.score,
                "reasons": risk.reasons,
            }),
        )
        .await;
        return api_err(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!(
                "AgentShield blokkolta az importot (kockázat: {:.2}): {}",
                risk.score,
                risk.reasons.join(", ")
            ),
        );
    }

    let base = shell_config_dir();
    let machine_id = compute_machine_id(&state.remote_p2p.node_id().to_string());
    let slug = sanitize_asset_slug(&req.name);
    let auth = state.auth.status().await;
    let sub = auth
        .user
        .as_ref()
        .map(|u| u.sub.clone())
        .unwrap_or_else(|| "local".to_string());

    let target_path: String;
    let mut enabled = true;

    match kind.as_str() {
        "skill" => {
            let dir = imported_skills_dir(&base).join(&slug);
            if let Err(e) = fs::create_dir_all(&dir) {
                return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}"));
            }
            let md_file = dir.join("SKILL.md");
            let body = if req.content_md.trim().is_empty() {
                format!(
                    "---\nname: {slug}\ndescription: {}\nsource: {}\n---\n\n# {}\n\n{}\n",
                    req.description.trim().replace('\n', " "),
                    req.source_domain.trim(),
                    req.name.trim(),
                    req.description.trim()
                )
            } else {
                req.content_md.clone()
            };
            if let Err(e) = fs::write(&md_file, body) {
                return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}"));
            }
            set_mode_0600(&md_file);
            target_path = md_file.display().to_string();
        }
        "agent" => {
            let vault = state.vault.clone();
            let name = req.name.trim().to_string();
            let desc = req.description.trim().to_string();
            let sys_prompt = if req.system_prompt.trim().is_empty() {
                desc.clone()
            } else {
                req.system_prompt.trim().to_string()
            };
            let source = req.source_domain.trim().to_string();
            let agent_res = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
                let agent = vault.upsert_agent(UpsertAgentReq {
                    id: None,
                    name: name.clone(),
                    provider: format!("ecosystem:{source}"),
                    kind: "assistant".to_string(),
                    endpoint_url: String::new(),
                    model_name: String::new(),
                    binary_path: String::new(),
                    status: "idle".to_string(),
                    capabilities: vec!["imported".to_string(), "hitl".to_string()],
                    notes: desc.clone(),
                })?;
                let _ = vault.upsert_agent_blueprint(
                    &agent.id,
                    UpsertAgentBlueprintReq {
                        persona: name,
                        system_prompt: sys_prompt,
                        human_loop_mode: "confirm_all".to_string(),
                        escalation_rule: "Require human confirmation before external writes".to_string(),
                        files: Vec::new(),
                        folders: Vec::new(),
                        memory: Vec::new(),
                        graph: Vec::new(),
                        mcps: Vec::new(),
                        apis: Vec::new(),
                        tools: Vec::new(),
                        skills: Vec::new(),
                        guardrails: Vec::new(),
                        evals: Vec::new(),
                        orchestration: Vec::new(),
                        subagents: Vec::new(),
                    },
                );
                Ok(agent.id)
            })
            .await;
            match agent_res {
                Ok(Ok(id)) => target_path = format!("agentpass://{id}"),
                Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
                Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
            }
        }
        "mcp" => {
            let clean_url = match validate_safe_mcp_target(&req.mcp_command_or_url) {
                Ok(u) => u,
                Err(msg) => return api_err(StatusCode::BAD_REQUEST, msg),
            };
            enabled = false; // HITL safety: imported MCP servers start disabled until owner activates
            target_path = clean_url;
        }
        _ => unreachable!(),
    }

    let asset = ImportedEcosystemAssetDto {
        id: format!("imp-{}-{}", now_ms(), slug),
        source_domain: req.source_domain.trim().to_string(),
        kind: kind.clone(),
        slug,
        name: req.name.trim().to_string(),
        description: req.description.trim().to_string(),
        target_path,
        enabled,
        created_at_ms: now_ms(),
    };
    let mut all = load_imported_assets(&base);
    all.insert(0, asset.clone());
    all.truncate(150);
    let _ = atomic_write_json(&imported_assets_path(&base), &all);

    append_shell_audit_entry(
        &base,
        &req.source_domain,
        &req.source_domain,
        &sub,
        &machine_id,
        &format!("import_{kind}"),
        "import",
        &format!("Imported {} '{}'", kind, asset.name),
        true,
    );
    crate::schedule_superapp_cloud_sync(&state);

    Json(asset).into_response()
}

pub(crate) async fn shell_imported_assets_handler() -> impl IntoResponse {
    let base = shell_config_dir();
    Json(load_imported_assets(&base))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_asset_slug_blocks_traversal_and_specials() {
        assert_eq!(sanitize_asset_slug("../../etc/passwd"), "etc-passwd");
        assert_eq!(sanitize_asset_slug("AI Agent: SEO Pro!"), "ai-agent-seo-pro");
        assert_eq!(sanitize_asset_slug("   "), "imported-asset");
    }

    #[test]
    fn validate_safe_mcp_target_rejects_injection_and_http() {
        assert!(validate_safe_mcp_target("https://mcp.ai2know.it/sse").is_ok());
        assert!(validate_safe_mcp_target("http://127.0.0.1:8080/mcp").is_ok());
        assert!(validate_safe_mcp_target("http://evil.com/mcp").is_err());
        assert!(validate_safe_mcp_target("https://mcp.x.com/a;rm -rf /").is_err());
        assert!(validate_safe_mcp_target("https://mcp.x.com/../secret").is_err());
    }

    #[test]
    fn shell_audit_chain_links_blake3_hashes() {
        let tmp = std::env::temp_dir().join(format!("sp_shell_audit_{}", now_ms()));
        fs::create_dir_all(&tmp).unwrap();
        let e1 = append_shell_audit_entry(
            &tmp,
            "everengine",
            "EverEngine AI Creative Agency",
            "sub-1",
            "SP-DEV-TEST",
            "projects",
            "read",
            "Read campaign assets",
            true,
        );
        let e2 = append_shell_audit_entry(
            &tmp,
            "sqe",
            "SQE",
            "sub-1",
            "SP-DEV-TEST",
            "contacts",
            "read",
            "Read leads",
            true,
        );
        assert_eq!(e1.blake3_prev, "0".repeat(64));
        assert_eq!(e2.blake3_prev, e1.blake3_hash);
        let loaded = load_audit_entries(&tmp);
        assert_eq!(loaded.len(), 2);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn companion_catalog_contains_all_ten_apps_and_legacy_aliases() {
        assert_eq!(COMPANION_CATALOG.len(), 10);
        for slug in [
            "ai-creative-agency",
            "vpe",
            "sqe",
            "cjm",
            "cmn",
            "aisentinel",
            "smm",
            "aibuilder",
            "aibizdev",
            "governance",
        ] {
            assert!(find_spec(slug).is_some(), "Missing companion app: {slug}");
        }
        // Verify all 8 legacy aliases resolve seamlessly
        for (legacy, canonical) in [
            ("bizdevpass", "aibizdev"),
            ("govpass", "governance"),
            ("vpe-studio", "vpe"),
            ("cmn-studio", "cmn"),
            ("aibuilder-studio", "aibuilder"),
            ("cjm-guru", "cjm"),
            ("everengine", "ai-creative-agency"),
            ("squeezy-smm", "smm"),
        ] {
            assert_eq!(canonical_companion_slug(legacy), canonical);
            assert_eq!(find_spec(legacy).unwrap().slug, canonical);
        }
    }

    #[test]
    fn normalize_version_tag_strips_leading_v_and_avoids_double_prefix() {
        assert_eq!(normalize_version_tag("v2.51.2"), "2.51.2");
        assert_eq!(normalize_version_tag("VV2.51.1"), "2.51.1");
        assert_eq!(normalize_version_tag("  2.51.0 "), "2.51.0");
        assert_eq!(normalize_version_tag(""), "");
        assert!(crate::is_newer_version("2.51.0", "v2.51.1"));
        assert!(!crate::is_newer_version("2.51.1", "v2.51.1"));
        assert!(!crate::is_newer_version("", "v2.51.1"));
    }
}
