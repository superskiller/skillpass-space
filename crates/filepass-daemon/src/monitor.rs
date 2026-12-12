//! Canonical `MonitorPass` machine profiler, telemetry, alerting & pluggable security sensors.
//!
//! Acts as the single source of truth for host hardware detection (used by both
//! `MonitorPass` and `ModellPass`), disk/RAM/CPU/network speed telemetry, threshold
//! alerts recorded to the tamper-evident `audit_chain`, and passive OS / ESET /
//! ClamAV security status + installable plugin slots.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sysinfo::{Disks, Networks, System};

use filepass_vault::{CreateTalkMessageReq, DeviceDirectoryDto};

use crate::suite::HostHardwareProfileDto;
use crate::{AppState, api_err, local_machine_label, now_unix_ms, updater_base_dir};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MonitorAlertRuleConfig {
    pub alerts_enabled: bool,
    pub audit_on_trigger: bool,
    pub disk_free_pct_min: f64,
    pub ram_used_pct_max: f64,
    pub cpu_used_pct_max: f64,
    pub lan_rtt_ms_max: u64,
    pub internet_mbps_min: f64,
    #[serde(default = "default_true")]
    pub notify_in_app: bool,
    #[serde(default)]
    pub notify_talkpass: bool,
    #[serde(default = "default_true")]
    pub notify_os_badge: bool,
    #[serde(default)]
    pub alert_on_peer_offline: bool,
    #[serde(default = "default_true")]
    pub security_section_enabled: bool,
    #[serde(default)]
    pub enabled_security_plugins: HashMap<String, bool>,
}

impl Default for MonitorAlertRuleConfig {
    fn default() -> Self {
        Self {
            alerts_enabled: true,
            audit_on_trigger: true,
            disk_free_pct_min: 10.0,
            ram_used_pct_max: 88.0,
            cpu_used_pct_max: 92.0,
            lan_rtt_ms_max: 50,
            internet_mbps_min: 10.0,
            notify_in_app: true,
            notify_talkpass: false,
            notify_os_badge: true,
            alert_on_peer_offline: false,
            security_section_enabled: true,
            enabled_security_plugins: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorDiskDto {
    pub name: String,
    pub mount_point: String,
    pub fs_type: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_pct: f64,
    pub is_removable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorNetIfaceDto {
    pub name: String,
    pub rx_bytes_total: u64,
    pub tx_bytes_total: u64,
    pub rx_kbps: f64,
    pub tx_kbps: f64,
    #[serde(default)]
    pub ipv4_addrs: Vec<String>,
    #[serde(default)]
    pub ipv6_addrs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorSoftwareItemDto {
    pub name: String,
    pub version: String,
    pub publisher: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorPeerLinkDto {
    pub id: String,
    pub name: String,
    pub os: String,
    pub online: bool,
    pub connection_kind: String,
    pub remote_addr: Option<String>,
    pub rtt_ms: Option<u64>,
    pub is_self: bool,
    pub source: String,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub group_name: String,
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
    pub ownership_kind: String,
    #[serde(default)]
    pub reachability_kind: String,
    #[serde(default)]
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorAlertEventDto {
    pub id: String,
    pub severity: String,
    pub metric: String,
    pub message: String,
    pub current_value: f64,
    pub threshold_value: f64,
    pub ts_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorSecuritySensorDto {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: String,
    pub installable_plugin: bool,
    pub detail: String,
    pub version: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorSpeedTestResultDto {
    pub tested_at_ms: u64,
    pub sovereignty_mode: String,
    pub local_disk_mbps: f64,
    pub lan_peers_tested: usize,
    pub lan_best_rtt_ms: Option<u64>,
    pub internet_tested: bool,
    pub internet_latency_ms: Option<u64>,
    pub internet_download_mbps: Option<f64>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorSnapshotDto {
    pub collected_at_ms: u64,
    pub hostname: String,
    pub os_name: String,
    pub os_version: String,
    pub kernel_version: String,
    pub arch: String,
    pub uptime_secs: u64,
    pub cpu_brand: String,
    pub cpu_physical_cores: usize,
    pub cpu_logical_cores: usize,
    pub cpu_usage_pct: f64,
    pub load_avg: [f64; 3],
    pub ram_total_bytes: u64,
    pub ram_used_bytes: u64,
    pub ram_used_pct: f64,
    pub swap_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub apple_silicon: bool,
    pub metal_or_gpu: String,
    pub runtimes: Vec<String>,
    pub disks: Vec<MonitorDiskDto>,
    pub networks: Vec<MonitorNetIfaceDto>,
    pub local_ips: Vec<String>,
    pub primary_lan_ip: Option<String>,
    pub installed_software: Vec<MonitorSoftwareItemDto>,
    pub installed_software_count: usize,
    pub peers: Vec<MonitorPeerLinkDto>,
    pub active_alerts: Vec<MonitorAlertEventDto>,
    pub rules: MonitorAlertRuleConfig,
    pub security_sensors: Vec<MonitorSecuritySensorDto>,
    pub last_speed_test: Option<MonitorSpeedTestResultDto>,
}

static NET_PREV_SAMPLE: OnceLock<Mutex<(u64, HashMap<String, (u64, u64)>)>> = OnceLock::new();
static LAST_SPEED_RESULT: OnceLock<Mutex<Option<MonitorSpeedTestResultDto>>> = OnceLock::new();
static ALERT_AUDIT_COOLDOWN: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static SOFTWARE_CACHE: OnceLock<Mutex<(u64, Vec<MonitorSoftwareItemDto>)>> = OnceLock::new();

pub(crate) fn cmd_exists(bin: &str) -> bool {
    Command::new("which")
        .arg(bin)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub(crate) fn python_module_exists(module: &str) -> bool {
    for py in ["python3", "python"] {
        if let Ok(out) = Command::new(py)
            .args([
                "-c",
                &format!("import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('{module}') else 1)"),
            ])
            .output()
            && out.status.success()
        {
            return true;
        }
    }
    false
}

fn detect_runtimes() -> Vec<String> {
    let mut runtimes = Vec::new();
    for tool in ["ollama", "python3", "ffmpeg", "huggingface-cli", "git", "mlx_lm"] {
        if cmd_exists(tool) {
            runtimes.push(tool.to_string());
        }
    }
    if !runtimes.iter().any(|r| r == "mlx_lm") && python_module_exists("mlx_lm") {
        runtimes.push("mlx_lm".to_string());
    }
    runtimes
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Canonical host hardware profiler shared by `MonitorPass` and `ModellPass`.
pub fn collect_host_hardware_profile() -> HostHardwareProfileDto {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let mut sys = System::new();
    sys.refresh_cpu_list(sysinfo::CpuRefreshKind::everything());
    sys.refresh_memory();

    let cpu_cores = sys
        .physical_core_count()
        .unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4));
    let mut cpu_brand = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{os} {arch}"));

    #[cfg(target_os = "macos")]
    if let Ok(out) = Command::new("sysctl").args(["-n", "machdep.cpu.brand_string"]).output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            cpu_brand = s;
        }
    }

    let total_ram_bytes = sys.total_memory();
    let total_ram_gb = if total_ram_bytes > 0 {
        round1(total_ram_bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else {
        8.0
    };

    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"));
    let disks = Disks::new_with_refreshed_list();
    let mut free_disk_gb = 0.0_f64;
    let mut best_match_len = 0usize;
    for d in disks.list() {
        let mp = d.mount_point();
        if home.starts_with(mp) {
            let len = mp.as_os_str().len();
            if len >= best_match_len {
                best_match_len = len;
                free_disk_gb = round1(d.available_space() as f64 / (1024.0 * 1024.0 * 1024.0));
            }
        }
    }
    if best_match_len == 0
        && let Some(first) = disks.list().first()
    {
        free_disk_gb = round1(first.available_space() as f64 / (1024.0 * 1024.0 * 1024.0));
    }

    let apple_silicon = os == "macos" && arch == "aarch64";
    let metal_or_gpu = if apple_silicon {
        format!("Apple Silicon Unified Memory ({total_ram_gb:.0} GB Metal GPU)")
    } else if os == "macos" {
        "macOS x86_64 GPU".to_string()
    } else if cmd_exists("nvidia-smi") {
        "NVIDIA CUDA GPU".to_string()
    } else {
        "CPU / Integrated GPU".to_string()
    };

    HostHardwareProfileDto {
        os,
        arch,
        cpu_brand,
        cpu_cores,
        total_ram_gb,
        free_disk_gb,
        apple_silicon,
        metal_or_gpu,
        runtimes: detect_runtimes(),
    }
}

pub fn monitor_rules_path(base_dir: &std::path::Path) -> PathBuf {
    base_dir.join("monitor_rules.json")
}

pub fn load_monitor_rules(base_dir: &std::path::Path) -> MonitorAlertRuleConfig {
    let path = monitor_rules_path(base_dir);
    let Ok(raw) = fs::read_to_string(path) else {
        return MonitorAlertRuleConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_monitor_rules(
    base_dir: &std::path::Path,
    rules: &MonitorAlertRuleConfig,
) -> anyhow::Result<()> {
    fs::create_dir_all(base_dir)?;
    let path = monitor_rules_path(base_dir);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(rules)?)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn sensor_enabled_for(rules: &MonitorAlertRuleConfig, sensor_id: &str, default_val: bool) -> bool {
    if !rules.security_section_enabled {
        return false;
    }
    rules
        .enabled_security_plugins
        .get(sensor_id)
        .copied()
        .unwrap_or(default_val)
}

fn extract_plist_string(xml: &str, key: &str) -> Option<String> {
    let needle = format!("<key>{key}</key>");
    let pos = xml.find(&needle)?;
    let rest = &xml[pos + needle.len()..];
    let s_start = rest.find("<string>")?;
    let after_open = &rest[s_start + 8..];
    let s_end = after_open.find("</string>")?;
    let val = after_open[..s_end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

pub fn collect_installed_software(force_refresh: bool) -> Vec<MonitorSoftwareItemDto> {
    let now_ms = now_unix_ms();
    let cache = SOFTWARE_CACHE.get_or_init(|| Mutex::new((0, Vec::new())));
    if !force_refresh
        && let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 10 * 60_000
    {
        return guard.1.clone();
    }

    let mut by_name: BTreeMap<String, MonitorSoftwareItemDto> = BTreeMap::new();

    #[cfg(target_os = "macos")]
    {
        let mut scan_dirs = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            scan_dirs.push(PathBuf::from(home).join("Applications"));
        }
        for dir in scan_dirs {
            let Ok(rd) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("app") {
                    continue;
                }
                let fallback_name = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("App")
                    .to_string();
                let plist_path = p.join("Contents").join("Info.plist");
                let (version, publisher, category) = if let Ok(raw) = fs::read(&plist_path) {
                    let text = String::from_utf8_lossy(&raw);
                    let ver = extract_plist_string(&text, "CFBundleShortVersionString")
                        .or_else(|| extract_plist_string(&text, "CFBundleVersion"))
                        .unwrap_or_default();
                    let bid = extract_plist_string(&text, "CFBundleIdentifier").unwrap_or_default();
                    let cat = extract_plist_string(&text, "LSApplicationCategoryType")
                        .map(|c| c.strip_prefix("public.app-category.").unwrap_or(&c).to_string())
                        .unwrap_or_else(|| "application".into());
                    let pub_name = if bid.contains("superskiller") || bid.contains("skillpass") {
                        "SuperSkiller / SkillPass".into()
                    } else if let Some(seg) = bid.split('.').nth(1) {
                        seg.to_string()
                    } else {
                        String::new()
                    };
                    (ver, pub_name, cat)
                } else {
                    (String::new(), String::new(), "application".into())
                };
                by_name.entry(fallback_name.to_ascii_lowercase()).or_insert(MonitorSoftwareItemDto {
                    name: fallback_name,
                    version,
                    publisher,
                    category,
                });
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for env_key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Ok(root) = std::env::var(env_key)
                && let Ok(rd) = fs::read_dir(root)
            {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.is_dir()
                        && let Some(name) = p.file_name().and_then(|s| s.to_str())
                    {
                        by_name.entry(name.to_ascii_lowercase()).or_insert(MonitorSoftwareItemDto {
                            name: name.to_string(),
                            version: String::new(),
                            publisher: String::new(),
                            category: "application".into(),
                        });
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let mut dirs = vec![PathBuf::from("/usr/share/applications")];
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join(".local/share/applications"));
        }
        for dir in dirs {
            let Ok(rd) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("desktop") {
                    continue;
                }
                if let Ok(txt) = fs::read_to_string(&p) {
                    let mut name = String::new();
                    let mut cat = "application".to_string();
                    for line in txt.lines() {
                        if name.is_empty() && let Some(rest) = line.strip_prefix("Name=") {
                            name = rest.trim().to_string();
                        } else if let Some(rest) = line.strip_prefix("Categories=") {
                            if let Some(first) = rest.split(';').find(|s| !s.trim().is_empty()) {
                                cat = first.trim().to_string();
                            }
                        }
                    }
                    if !name.is_empty() {
                        by_name.entry(name.to_ascii_lowercase()).or_insert(MonitorSoftwareItemDto {
                            name,
                            version: String::new(),
                            publisher: String::new(),
                            category: cat,
                        });
                    }
                }
            }
        }
    }

    let mut list: Vec<MonitorSoftwareItemDto> = by_name.into_values().take(250).collect();
    list.sort_by(|a, b| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()));

    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, list.clone());
    }
    list
}

pub fn detect_security_sensors(state: &AppState) -> Vec<MonitorSecuritySensorDto> {
    let mut sensors = Vec::new();
    let vault_st = state.vault.status().ok();
    let base_dir = updater_base_dir(state);
    let sov = filepass_sync::load_network_sovereignty_profile(&base_dir);
    let rules = load_monitor_rules(&base_dir);

    let sec_vault_enabled = sensor_enabled_for(&rules, "skillpass_pq_vault", true);
    sensors.push(MonitorSecuritySensorDto {
        id: "skillpass_pq_vault".into(),
        name: "SkillPass Kvantum Vault (ML-KEM-768 + X25519)".into(),
        category: "skillpass_guard".into(),
        status: if !sec_vault_enabled {
            "disabled"
        } else {
            match vault_st.as_ref() {
                Some(v) if v.initialized && v.unlocked => "active",
                Some(v) if v.initialized => "warning",
                _ => "inactive",
            }
        }
        .into(),
        installable_plugin: false,
        detail: match vault_st.as_ref() {
            Some(v) if v.initialized && v.unlocked => format!(
                "Feloldva · {} titok · {} .spvault konténer",
                v.secret_count, v.container_count
            ),
            Some(v) if v.initialized => "Inicializálva, jelenleg zárolva".into(),
            _ => "Nincs még inicializálva".into(),
        },
        version: crate::CURRENT_VERSION.into(),
        enabled: sec_vault_enabled,
    });

    let sec_egress_enabled = sensor_enabled_for(&rules, "skillpass_egress_firewall", true);
    sensors.push(MonitorSecuritySensorDto {
        id: "skillpass_egress_firewall".into(),
        name: "SkillPass Kimenő Forgalmi Tűzfal".into(),
        category: "skillpass_guard".into(),
        status: if !sec_egress_enabled {
            "disabled"
        } else if sov.mode == filepass_sync::NetworkSovereigntyMode::LocalOnly {
            "active"
        } else {
            "warning"
        }
        .into(),
        installable_plugin: false,
        detail: format!("Aktív hálózati mód: {}", sov.mode.as_str()),
        version: crate::CURRENT_VERSION.into(),
        enabled: sec_egress_enabled,
    });

    #[cfg(target_os = "macos")]
    {
        let xp_enabled = sensor_enabled_for(&rules, "macos_xprotect", true);
        let xprotect_ok = PathBuf::from("/Library/Apple/System/Library/CoreServices/XProtect.bundle").exists();
        sensors.push(MonitorSecuritySensorDto {
            id: "macos_xprotect".into(),
            name: "macOS XProtect".into(),
            category: "os_security".into(),
            status: if !xp_enabled {
                "disabled"
            } else if xprotect_ok {
                "active"
            } else {
                "warning"
            }
            .into(),
            installable_plugin: false,
            detail: if xprotect_ok {
                "Rendszerszintű kártevő-védelem aktív".into()
            } else {
                "XProtect csomag nem található".into()
            },
            version: "macOS".into(),
            enabled: xp_enabled,
        });

        let fv_enabled = sensor_enabled_for(&rules, "macos_filevault", true);
        let fv_out = Command::new("fdesetup").arg("status").output();
        let fv_text = fv_out
            .as_ref()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let fv_on = fv_text.contains("FileVault is On");
        sensors.push(MonitorSecuritySensorDto {
            id: "macos_filevault".into(),
            name: "macOS FileVault Teljes Lemeztitkosítás".into(),
            category: "os_security".into(),
            status: if !fv_enabled {
                "disabled"
            } else if fv_on {
                "active"
            } else {
                "warning"
            }
            .into(),
            installable_plugin: false,
            detail: if fv_text.is_empty() {
                "Állapot nem kérdezhető le".into()
            } else {
                fv_text
            },
            version: "XTS-AES-256".into(),
            enabled: fv_enabled,
        });

        let fw_enabled = sensor_enabled_for(&rules, "macos_firewall", true);
        let fw_out = Command::new("/usr/libexec/ApplicationFirewall/socketfilterfw")
            .arg("--getglobalstate")
            .output();
        let fw_text = fw_out
            .as_ref()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        let fw_on = fw_text.contains("enabled") || fw_text.contains("State = 1");
        sensors.push(MonitorSecuritySensorDto {
            id: "macos_firewall".into(),
            name: "macOS Alkalmazás Tűzfal".into(),
            category: "os_security".into(),
            status: if !fw_enabled {
                "disabled"
            } else if fw_on {
                "active"
            } else {
                "warning"
            }
            .into(),
            installable_plugin: false,
            detail: if fw_text.is_empty() {
                "Állapot nem kérdezhető le".into()
            } else {
                fw_text
            },
            version: "socketfilterfw".into(),
            enabled: fw_enabled,
        });
    }

    // ESET Endpoint / Cyber Security passive detection + installable plugin slot
    let eset_installed = PathBuf::from("/Applications/ESET Endpoint Security.app").exists()
        || PathBuf::from("/Applications/ESET Cyber Security.app").exists()
        || PathBuf::from("/Library/Application Support/ESET").exists()
        || PathBuf::from(r"C:\Program Files\ESET\ESET Security").exists();
    let eset_enabled = sensor_enabled_for(&rules, "eset_endpoint_plugin", eset_installed);
    sensors.push(MonitorSecuritySensorDto {
        id: "eset_endpoint_plugin".into(),
        name: "ESET Endpoint / Vírusvédelem Plugin".into(),
        category: if eset_installed { "antivirus" } else { "plugin_slot" }.into(),
        status: if !eset_enabled {
            if eset_installed { "disabled" } else { "not_installed" }
        } else if eset_installed {
            "active"
        } else {
            "warning"
        }
        .into(),
        installable_plugin: true,
        detail: if eset_installed {
            "ESET telepítve észlelve ezen a gépen".into()
        } else {
            "Nincs telepítve — későbbi Marketplace / vállalati plugin hely előkészítve".into()
        },
        version: if eset_installed { "Detected" } else { "Plugin slot" }.into(),
        enabled: eset_enabled,
    });

    // ClamAV local AV engine passive detection + installable plugin slot
    let clam_ok = cmd_exists("clamscan") || cmd_exists("clamdscan");
    let clam_enabled = sensor_enabled_for(&rules, "clamav_local_plugin", clam_ok);
    sensors.push(MonitorSecuritySensorDto {
        id: "clamav_local_plugin".into(),
        name: "ClamAV Lokális Kártevő-kereső Plugin".into(),
        category: if clam_ok { "antivirus" } else { "plugin_slot" }.into(),
        status: if !clam_enabled {
            if clam_ok { "disabled" } else { "not_installed" }
        } else if clam_ok {
            "active"
        } else {
            "warning"
        }
        .into(),
        installable_plugin: true,
        detail: if clam_ok {
            "Helyi clamscan bináris aktív".into()
        } else {
            "Offline víruskereső plugin később telepíthető (Zero-Cloud)".into()
        },
        version: if clam_ok { "Installed" } else { "Plugin slot" }.into(),
        enabled: clam_enabled,
    });

    sensors
}

pub fn evaluate_monitor_alerts(
    rules: &MonitorAlertRuleConfig,
    cpu_usage_pct: f64,
    ram_used_pct: f64,
    disks: &[MonitorDiskDto],
    peers: &[MonitorPeerLinkDto],
    last_speed: Option<&MonitorSpeedTestResultDto>,
    now_ms: u64,
) -> Vec<MonitorAlertEventDto> {
    if !rules.alerts_enabled {
        return Vec::new();
    }
    let mut alerts = Vec::new();
    if cpu_usage_pct >= rules.cpu_used_pct_max {
        alerts.push(MonitorAlertEventDto {
            id: format!("alert_cpu_{now_ms}"),
            severity: if cpu_usage_pct >= 98.0 { "critical" } else { "warn" }.into(),
            metric: "cpu_usage_pct".into(),
            message: format!(
                "Magas CPU terhelés: {cpu_usage_pct:.1}% (küszöb: {:.1}%)",
                rules.cpu_used_pct_max
            ),
            current_value: round1(cpu_usage_pct),
            threshold_value: rules.cpu_used_pct_max,
            ts_ms: now_ms,
        });
    }
    if ram_used_pct >= rules.ram_used_pct_max {
        alerts.push(MonitorAlertEventDto {
            id: format!("alert_ram_{now_ms}"),
            severity: if ram_used_pct >= 95.0 { "critical" } else { "warn" }.into(),
            metric: "ram_used_pct".into(),
            message: format!(
                "Memória telítődés: {ram_used_pct:.1}% (küszöb: {:.1}%)",
                rules.ram_used_pct_max
            ),
            current_value: round1(ram_used_pct),
            threshold_value: rules.ram_used_pct_max,
            ts_ms: now_ms,
        });
    }
    for d in disks {
        let free_pct = (100.0 - d.used_pct).max(0.0);
        if d.total_bytes > 0 && free_pct <= rules.disk_free_pct_min {
            alerts.push(MonitorAlertEventDto {
                id: format!("alert_disk_{}_{now_ms}", d.mount_point),
                severity: if free_pct <= 4.0 { "critical" } else { "warn" }.into(),
                metric: format!("disk:{}", d.mount_point),
                message: format!(
                    "Kevés szabad tárhely ({}): {:.1}% maradt (min: {:.1}%)",
                    d.mount_point, free_pct, rules.disk_free_pct_min
                ),
                current_value: round1(free_pct),
                threshold_value: rules.disk_free_pct_min,
                ts_ms: now_ms,
            });
        }
    }
    for p in peers {
        if p.online
            && !p.is_self
            && let Some(rtt) = p.rtt_ms
            && rtt > rules.lan_rtt_ms_max
        {
            alerts.push(MonitorAlertEventDto {
                id: format!("alert_rtt_{}_{now_ms}", p.id),
                severity: "warn".into(),
                metric: format!("peer_rtt:{}", p.name),
                message: format!(
                    "Lassú gépközi kapcsolat ({}): {} ms (küszöb: {} ms)",
                    p.name, rtt, rules.lan_rtt_ms_max
                ),
                current_value: rtt as f64,
                threshold_value: rules.lan_rtt_ms_max as f64,
                ts_ms: now_ms,
            });
        }
    }
    if let Some(sp) = last_speed
        && sp.internet_tested
        && let Some(mbps) = sp.internet_download_mbps
        && mbps < rules.internet_mbps_min
    {
        alerts.push(MonitorAlertEventDto {
            id: format!("alert_inet_{now_ms}"),
            severity: "warn".into(),
            metric: "internet_mbps".into(),
            message: format!(
                "Lassú internet kapcsolat: {mbps:.1} Mbps (min: {:.1} Mbps)",
                rules.internet_mbps_min
            ),
            current_value: mbps,
            threshold_value: rules.internet_mbps_min,
            ts_ms: now_ms,
        });
    }
    if rules.alert_on_peer_offline {
        for p in peers {
            if !p.is_self && !p.online {
                alerts.push(MonitorAlertEventDto {
                    id: format!("alert_offline_{}_{now_ms}", p.id),
                    severity: "warn".into(),
                    metric: format!("peer_offline:{}", p.name),
                    message: format!("Gép nem elérhető (offline): {}", p.name),
                    current_value: 0.0,
                    threshold_value: 1.0,
                    ts_ms: now_ms,
                });
            }
        }
    }
    alerts
}

fn match_device_for_peer<'a>(
    devs: &'a [DeviceDirectoryDto],
    peer_id: &str,
    peer_name: &str,
) -> Option<&'a DeviceDirectoryDto> {
    if !peer_id.trim().is_empty()
        && let Some(d) = devs
            .iter()
            .find(|d| d.id == peer_id || (!d.peer_id.is_empty() && d.peer_id == peer_id))
    {
        return Some(d);
    }
    if !peer_name.trim().is_empty()
        && let Some(d) = devs
            .iter()
            .find(|d| d.device_name.eq_ignore_ascii_case(peer_name))
    {
        return Some(d);
    }
    None
}

fn classify_reachability(is_self: bool, online: bool, connection_kind: &str) -> String {
    if is_self {
        return "local".into();
    }
    if !online {
        return "offline".into();
    }
    match connection_kind {
        "local" | "lan" | "direct" | "vpn_mesh" => "lan".into(),
        _ => "internet".into(),
    }
}

async fn gather_network_peers(
    state: &AppState,
    host_os: &str,
    hostname: &str,
    primary_lan_ip: Option<&str>,
) -> Vec<MonitorPeerLinkDto> {
    let vault = state.vault.clone();
    let devs = tokio::task::spawn_blocking(move || vault.list_devices().unwrap_or_default())
        .await
        .unwrap_or_default();
    let base_dir = updater_base_dir(state);
    let partner_st = filepass_sync::load_partner_state(&base_dir);
    let partner_node_ids: HashSet<String> = partner_st
        .grants
        .iter()
        .filter_map(|g| g.partner_node_id.clone())
        .chain(
            partner_st
                .incoming
                .iter()
                .filter_map(|g| Some(g.host_node_id.clone()).filter(|s| !s.trim().is_empty())),
        )
        .collect();

    let self_label = local_machine_label();
    let self_node_id = state.remote_p2p.node_id().to_string();
    let self_dev = match_device_for_peer(&devs, &self_node_id, hostname)
        .or_else(|| match_device_for_peer(&devs, "", &self_label));

    let mut out = vec![MonitorPeerLinkDto {
        id: self_node_id.clone(),
        name: hostname.to_string(),
        os: host_os.to_string(),
        online: true,
        connection_kind: "local".into(),
        remote_addr: Some(primary_lan_ip.unwrap_or("127.0.0.1").to_string()),
        rtt_ms: Some(0),
        is_self: true,
        source: "self".into(),
        device_id: self_dev.map(|d| d.id.clone()),
        custom_name: self_dev.map(|d| d.custom_name.clone()).unwrap_or_default(),
        group_name: self_dev.map(|d| d.group_name.clone()).unwrap_or_default(),
        color: self_dev
            .map(|d| d.color.clone())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| "#1d6fe0".into()),
        owner_name: self_dev.map(|d| d.owner_name.clone()).unwrap_or_default(),
        owner_contact_id: self_dev.map(|d| d.owner_contact_id.clone()).unwrap_or_default(),
        owner_company_id: self_dev.map(|d| d.owner_company_id.clone()).unwrap_or_default(),
        allowed_contact_ids: self_dev
            .map(|d| d.allowed_contact_ids.clone())
            .unwrap_or_default(),
        ownership_kind: "self".into(),
        reachability_kind: "local".into(),
        last_seen_ms: now_unix_ms(),
    }];

    let mut seen_ids: HashSet<String> = HashSet::new();
    seen_ids.insert(self_node_id);

    if let Ok(dash) = state.sync.dashboard().await {
        for p in dash.peers {
            seen_ids.insert(p.endpoint_id.clone());
            let dev = match_device_for_peer(&devs, &p.endpoint_id, &p.device_name);
            let is_shared = partner_node_ids.contains(&p.endpoint_id);
            let reach = classify_reachability(false, p.online, &p.connection_kind);
            out.push(MonitorPeerLinkDto {
                id: p.endpoint_id,
                name: p.device_name,
                os: dev
                    .map(|d| d.os.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "FilePass Sync Peer".into()),
                online: p.online,
                connection_kind: p.connection_kind,
                remote_addr: p.remote_addr,
                rtt_ms: p.rtt_ms,
                is_self: false,
                source: "sync".into(),
                device_id: dev.map(|d| d.id.clone()),
                custom_name: dev.map(|d| d.custom_name.clone()).unwrap_or_default(),
                group_name: dev.map(|d| d.group_name.clone()).unwrap_or_default(),
                color: dev
                    .map(|d| d.color.clone())
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| "#10B981".into()),
                owner_name: dev.map(|d| d.owner_name.clone()).unwrap_or_default(),
                owner_contact_id: dev.map(|d| d.owner_contact_id.clone()).unwrap_or_default(),
                owner_company_id: dev.map(|d| d.owner_company_id.clone()).unwrap_or_default(),
                allowed_contact_ids: dev.map(|d| d.allowed_contact_ids.clone()).unwrap_or_default(),
                ownership_kind: if is_shared { "shared" } else { "own" }.into(),
                reachability_kind: reach,
                last_seen_ms: p.last_seen_ms,
            });
        }
    }

    let mesh_records = state.remote_p2p.snapshot_mesh_records().await;
    for r in mesh_records {
        if !seen_ids.contains(&r.node_id) {
            seen_ids.insert(r.node_id.clone());
            let dev = match_device_for_peer(&devs, &r.node_id, &r.label);
            let is_shared = partner_node_ids.contains(&r.node_id);
            out.push(MonitorPeerLinkDto {
                id: r.node_id,
                name: r.label,
                os: if r.is_hub { "Mesh Hub" } else { "Mesh Peer" }.into(),
                online: true,
                connection_kind: "vpn_mesh".into(),
                remote_addr: r.addrs.first().cloned(),
                rtt_ms: None,
                is_self: false,
                source: "mesh".into(),
                device_id: dev.map(|d| d.id.clone()),
                custom_name: dev.map(|d| d.custom_name.clone()).unwrap_or_default(),
                group_name: dev.map(|d| d.group_name.clone()).unwrap_or_default(),
                color: dev
                    .map(|d| d.color.clone())
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| "#0EA5E9".into()),
                owner_name: dev.map(|d| d.owner_name.clone()).unwrap_or_default(),
                owner_contact_id: dev.map(|d| d.owner_contact_id.clone()).unwrap_or_default(),
                owner_company_id: dev.map(|d| d.owner_company_id.clone()).unwrap_or_default(),
                allowed_contact_ids: dev.map(|d| d.allowed_contact_ids.clone()).unwrap_or_default(),
                ownership_kind: if is_shared { "shared" } else { "own" }.into(),
                reachability_kind: "lan".into(),
                last_seen_ms: now_unix_ms(),
            });
        }
    }

    let now_for_dev = now_unix_ms();
    for d in devs {
        let dev_seen = seen_ids.contains(&d.id)
            || (!d.peer_id.trim().is_empty() && seen_ids.contains(&d.peer_id))
            || d.device_name.eq_ignore_ascii_case(hostname);
        if !dev_seen {
            let recent = d.last_seen_ms > 0 && now_for_dev.saturating_sub(d.last_seen_ms) < 5 * 60_000;
            let pid = if d.peer_id.trim().is_empty() {
                d.id.clone()
            } else {
                d.peer_id.clone()
            };
            let is_shared = partner_node_ids.contains(&pid);
            let reach = if recent { "internet" } else { "offline" }.to_string();
            out.push(MonitorPeerLinkDto {
                id: pid,
                name: d.device_name,
                os: d.os,
                online: recent,
                connection_kind: if recent { "directory" } else { "offline" }.into(),
                remote_addr: None,
                rtt_ms: None,
                is_self: false,
                source: "device".into(),
                device_id: Some(d.id),
                custom_name: d.custom_name,
                group_name: d.group_name,
                color: if d.color.is_empty() {
                    "#64748B".into()
                } else {
                    d.color
                },
                owner_name: d.owner_name,
                owner_contact_id: d.owner_contact_id,
                owner_company_id: d.owner_company_id,
                allowed_contact_ids: d.allowed_contact_ids,
                ownership_kind: if is_shared { "shared" } else { "own" }.into(),
                reachability_kind: reach,
                last_seen_ms: d.last_seen_ms,
            });
        }
    }

    out
}

pub async fn build_monitor_snapshot(state: &AppState) -> MonitorSnapshotDto {
    let hw = tokio::task::spawn_blocking(collect_host_hardware_profile)
        .await
        .unwrap_or_else(|_| HostHardwareProfileDto {
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            cpu_brand: "unknown".into(),
            cpu_cores: 1,
            total_ram_gb: 0.0,
            free_disk_gb: 0.0,
            apple_silicon: false,
            metal_or_gpu: "unknown".into(),
            runtimes: Vec::new(),
        });
    let state_sec = state.clone();
    let (now_ms, sys_snapshot) = tokio::task::spawn_blocking(move || {
        let now_ms = now_unix_ms();
        let mut sys = System::new_all();
        std::thread::sleep(std::time::Duration::from_millis(120));
        sys.refresh_cpu_usage();
        sys.refresh_memory();

        let hostname = System::host_name().unwrap_or_else(local_machine_label);
        let os_name = System::name().unwrap_or_else(|| std::env::consts::OS.to_string());
        let os_version = System::os_version().unwrap_or_default();
        let kernel_version = System::kernel_version().unwrap_or_default();
        let uptime_secs = System::uptime();
        let la = System::load_average();
        let load_avg = [round2(la.one), round2(la.five), round2(la.fifteen)];
        let cpu_physical_cores = sys.physical_core_count().unwrap_or(hw.cpu_cores);
        let cpu_logical_cores = sys.cpus().len().max(hw.cpu_cores);
        let cpu_usage_pct = round1(sys.global_cpu_usage() as f64);

        let ram_total = sys.total_memory();
        let ram_used = sys.used_memory();
        let ram_used_pct = if ram_total > 0 {
            round1((ram_used as f64 / ram_total as f64) * 100.0)
        } else {
            0.0
        };
        let swap_total = sys.total_swap();
        let swap_used = sys.used_swap();

        let disks_raw = Disks::new_with_refreshed_list();
        let mut seen_mounts = HashSet::new();
        let mut disks = Vec::new();
        for d in disks_raw.list() {
            let mp = d.mount_point().display().to_string();
            if !seen_mounts.insert(mp.clone()) || d.total_space() == 0 {
                continue;
            }
            let total = d.total_space();
            let avail = d.available_space();
            let used_pct = round1(((total.saturating_sub(avail)) as f64 / total as f64) * 100.0);
            disks.push(MonitorDiskDto {
                name: d.name().to_string_lossy().to_string(),
                mount_point: mp,
                fs_type: d.file_system().to_string_lossy().to_string(),
                total_bytes: total,
                available_bytes: avail,
                used_pct,
                is_removable: d.is_removable(),
            });
        }

        let nets_raw = Networks::new_with_refreshed_list();
        let prev_guard = NET_PREV_SAMPLE.get_or_init(|| Mutex::new((0, HashMap::new())));
        let mut networks = Vec::new();
        let mut local_ips = Vec::new();
        let mut primary_lan_ip: Option<String> = None;
        if let Ok(mut prev) = prev_guard.lock() {
            let dt_secs = if prev.0 > 0 && now_ms > prev.0 {
                (now_ms - prev.0) as f64 / 1000.0
            } else {
                0.0
            };
            let mut next_map = HashMap::new();
            for (iface, data) in nets_raw.iter() {
                let rx = data.total_received();
                let tx = data.total_transmitted();
                let (rx_kbps, tx_kbps) = if dt_secs > 0.05
                    && let Some((p_rx, p_tx)) = prev.1.get(iface)
                {
                    (
                        round1((rx.saturating_sub(*p_rx) as f64) / 1024.0 / dt_secs),
                        round1((tx.saturating_sub(*p_tx) as f64) / 1024.0 / dt_secs),
                    )
                } else {
                    (0.0, 0.0)
                };
                let mut ipv4_addrs = Vec::new();
                let mut ipv6_addrs = Vec::new();
                for ip_net in data.ip_networks() {
                    match ip_net.addr {
                        IpAddr::V4(v4) => {
                            let s = v4.to_string();
                            if !v4.is_loopback() && !v4.is_link_local() {
                                local_ips.push(s.clone());
                                if primary_lan_ip.is_none()
                                    && (v4.is_private() || !iface.starts_with("lo"))
                                {
                                    primary_lan_ip = Some(s.clone());
                                }
                            }
                            ipv4_addrs.push(s);
                        }
                        IpAddr::V6(v6) => {
                            let s = v6.to_string();
                            if !v6.is_loopback() && !iface.starts_with("lo") {
                                ipv6_addrs.push(s);
                            }
                        }
                    }
                }
                next_map.insert(iface.clone(), (rx, tx));
                if rx > 0 || tx > 0 || !ipv4_addrs.is_empty() {
                    networks.push(MonitorNetIfaceDto {
                        name: iface.clone(),
                        rx_bytes_total: rx,
                        tx_bytes_total: tx,
                        rx_kbps,
                        tx_kbps,
                        ipv4_addrs,
                        ipv6_addrs,
                    });
                }
            }
            *prev = (now_ms, next_map);
        }
        networks.sort_by(|a, b| {
            let a_lan = !a.ipv4_addrs.is_empty() as u8;
            let b_lan = !b.ipv4_addrs.is_empty() as u8;
            b_lan
                .cmp(&a_lan)
                .then_with(|| b.rx_bytes_total.cmp(&a.rx_bytes_total))
        });

        let installed_software = collect_installed_software(false);
        let security_sensors = detect_security_sensors(&state_sec);
        (
            now_ms,
            (
                hostname,
                os_name,
                os_version,
                kernel_version,
                uptime_secs,
                load_avg,
                cpu_physical_cores,
                cpu_logical_cores,
                cpu_usage_pct,
                ram_total,
                ram_used,
                ram_used_pct,
                swap_total,
                swap_used,
                disks,
                networks,
                local_ips,
                primary_lan_ip,
                installed_software,
                security_sensors,
            ),
        )
    })
    .await
    .unwrap();

    let (
        hostname,
        os_name,
        os_version,
        kernel_version,
        uptime_secs,
        load_avg,
        cpu_physical_cores,
        cpu_logical_cores,
        cpu_usage_pct,
        ram_total_bytes,
        ram_used_bytes,
        ram_used_pct,
        swap_total_bytes,
        swap_used_bytes,
        disks,
        networks,
        local_ips,
        primary_lan_ip,
        installed_software,
        security_sensors,
    ) = sys_snapshot;

    let base_dir = updater_base_dir(state);
    let rules = load_monitor_rules(&base_dir);
    let peers = gather_network_peers(state, &os_name, &hostname, primary_lan_ip.as_deref()).await;
    let last_speed = LAST_SPEED_RESULT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let active_alerts = evaluate_monitor_alerts(
        &rules,
        cpu_usage_pct,
        ram_used_pct,
        &disks,
        &peers,
        last_speed.as_ref(),
        now_ms,
    );

    if (rules.audit_on_trigger || rules.notify_talkpass) && !active_alerts.is_empty() {
        let cd_map = ALERT_AUDIT_COOLDOWN.get_or_init(|| Mutex::new(HashMap::new()));
        let mut to_log = Vec::new();
        if let Ok(mut guard) = cd_map.lock() {
            for al in &active_alerts {
                let last_logged = guard.get(&al.metric).copied().unwrap_or(0);
                if now_ms.saturating_sub(last_logged) >= 300_000 {
                    guard.insert(al.metric.clone(), now_ms);
                    to_log.push(al.clone());
                }
            }
        }
        for al in to_log {
            if rules.audit_on_trigger {
                crate::record_audit_event(
                    state,
                    "monitor_alert_triggered",
                    &al.metric,
                    serde_json::json!({
                        "severity": al.severity,
                        "message": al.message,
                        "current_value": al.current_value,
                        "threshold_value": al.threshold_value,
                    }),
                )
                .await;
            }
            if rules.notify_talkpass {
                let vault = state.vault.clone();
                let msg_body = format!("[MonitorPass · {}] {}", hostname, al.message);
                let host_label = hostname.clone();
                let os_label = os_name.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    if let Ok(channels) = vault.list_talk_channels() {
                        let target_ch = channels
                            .iter()
                            .find(|c| c.id == "chn_general")
                            .or_else(|| channels.first());
                        if let Some(ch) = target_ch {
                            let _ = vault.add_talk_message(
                                &ch.id,
                                CreateTalkMessageReq {
                                    sender: "MonitorPass".into(),
                                    kind: "system".into(),
                                    body: msg_body,
                                    translated_body: String::new(),
                                    lang: "hu".into(),
                                    attachment_uri: String::new(),
                                    attachment_name: String::new(),
                                    sender_type: "system".into(),
                                    sender_skillpass_id: String::new(),
                                    sender_email: String::new(),
                                    sender_verified: true,
                                    sender_device_id: String::new(),
                                    sender_device_name: host_label,
                                    sender_device_os: os_label,
                                    sender_agent_id: String::new(),
                                    sender_agent_provider: String::new(),
                                    sender_agent_model: String::new(),
                                },
                            );
                        }
                    }
                })
                .await;
            }
        }
    }

    let installed_software_count = installed_software.len();
    MonitorSnapshotDto {
        collected_at_ms: now_ms,
        hostname,
        os_name,
        os_version,
        kernel_version,
        arch: hw.arch,
        uptime_secs,
        cpu_brand: hw.cpu_brand,
        cpu_physical_cores,
        cpu_logical_cores,
        cpu_usage_pct,
        load_avg,
        ram_total_bytes,
        ram_used_bytes,
        ram_used_pct,
        swap_total_bytes,
        swap_used_bytes,
        apple_silicon: hw.apple_silicon,
        metal_or_gpu: hw.metal_or_gpu,
        runtimes: hw.runtimes,
        disks,
        networks,
        local_ips,
        primary_lan_ip,
        installed_software,
        installed_software_count,
        peers,
        active_alerts,
        rules,
        security_sensors,
        last_speed_test: last_speed,
    }
}

pub async fn monitor_snapshot_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(build_monitor_snapshot(&state).await)
}

pub async fn monitor_rules_get_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base_dir = updater_base_dir(&state);
    Json(load_monitor_rules(&base_dir))
}

pub async fn monitor_rules_put_handler(
    State(state): State<AppState>,
    Json(rules): Json<MonitorAlertRuleConfig>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    if let Err(e) = save_monitor_rules(&base_dir, &rules) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "monitor_rules_updated",
        "monitor_rules.json",
        serde_json::to_value(&rules).unwrap_or_default(),
    )
    .await;
    Json(serde_json::json!({ "ok": true, "rules": rules })).into_response()
}

pub async fn monitor_security_handler(State(state): State<AppState>) -> impl IntoResponse {
    let st = state.clone();
    let sensors = tokio::task::spawn_blocking(move || detect_security_sensors(&st))
        .await
        .unwrap_or_default();
    Json(sensors)
}

fn pick_speedtest_binary_url(releases_json: &serde_json::Value, fallback_url: &str) -> String {
    let base_host = url::Url::parse(fallback_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string));
    if let Some(arr) = releases_json.as_array()
        && let Some(first) = arr.first()
        && let Some(assets) = first["assets"].as_array()
    {
        for a in assets {
            if let Some(dl) = a["browser_download_url"].as_str()
                && (dl.ends_with(".dmg")
                    || dl.ends_with(".exe")
                    || dl.ends_with(".AppImage")
                    || dl.ends_with(".apk"))
            {
                let same_host = match (&base_host, url::Url::parse(dl).ok()) {
                    (Some(bh), Some(du)) => du.host_str() == Some(bh.as_str()),
                    _ => true,
                };
                if same_host {
                    return dl.to_string();
                }
            }
        }
    }
    fallback_url.to_string()
}

pub async fn monitor_speed_test_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base_dir = updater_base_dir(&state);
    let profile = filepass_sync::load_network_sovereignty_profile(&base_dir);
    let eff = profile.effective_endpoints();

    // 1. Local disk sequential write/read benchmark (4 MiB temp buffer)
    let local_disk_mbps = tokio::task::spawn_blocking(|| {
        let payload = vec![0xA5u8; 4 * 1024 * 1024];
        let p = std::env::temp_dir().join(format!("sp_bench_{}.tmp", std::process::id()));
        let t0 = Instant::now();
        let ok = fs::write(&p, &payload).is_ok() && fs::read(&p).is_ok();
        let elapsed = t0.elapsed().as_secs_f64().max(0.001);
        let _ = fs::remove_file(&p);
        if ok { round1(8.0 / elapsed) } else { 0.0 }
    })
    .await
    .unwrap_or(0.0);

    // 2. LAN / Mesh RTT probes
    let mut lan_peers_tested = 0usize;
    let mut best_rtt: Option<u64> = None;
    if let Ok(dash) = state.sync.dashboard().await {
        for p in dash.peers {
            if p.online
                && let Some(r) = p.rtt_ms
            {
                lan_peers_tested += 1;
                best_rtt = Some(best_rtt.map_or(r, |cur| cur.min(r)));
            }
        }
    }
    for r in state.remote_p2p.snapshot_mesh_records().await {
        if let Some(addr_str) = r.addrs.first()
            && let Ok(sock) = addr_str.parse::<SocketAddr>()
        {
            let t0 = Instant::now();
            if tokio::time::timeout(
                std::time::Duration::from_millis(800),
                tokio::net::TcpStream::connect(sock),
            )
            .await
            .is_ok()
            {
                let ms = t0.elapsed().as_millis() as u64;
                lan_peers_tested += 1;
                best_rtt = Some(best_rtt.map_or(ms, |cur| cur.min(ms)));
            }
        }
    }

    // 3. Sovereign Internet probe (TTFB separated from 4 MB Range throughput measurement)
    let mut internet_tested = false;
    let mut internet_latency_ms = None;
    let mut internet_download_mbps = None;
    let mut note = String::new();

    if eff.mode == filepass_sync::NetworkSovereigntyMode::LocalOnly || eff.updates_url.trim().is_empty() {
        note = "Air-Gapped / Local-Only mód aktív: kizárólag lokális lemez és LAN/VPN mérés futott.".into();
    } else if crate::enforce_outbound_egress(&state, "monitor_speed_test", &eff.updates_url).is_ok() {
        internet_tested = true;
        let client = filepass_auth::net::build_http_client(
            Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
            std::time::Duration::from_secs(12),
        );
        let t_ttfb = Instant::now();
        match client.get(&eff.updates_url).send().await {
            Ok(resp) => {
                let ttfb_ms = t_ttfb.elapsed().as_millis() as u64;
                internet_latency_ms = Some(ttfb_ms);
                let t_manifest_body = Instant::now();
                let manifest_bytes = resp.bytes().await.unwrap_or_default();
                let parsed_rel: Option<serde_json::Value> =
                    serde_json::from_slice(&manifest_bytes).ok();
                let bin_url = parsed_rel
                    .as_ref()
                    .map(|j| pick_speedtest_binary_url(j, &eff.updates_url))
                    .unwrap_or_else(|| eff.updates_url.clone());

                let mut measured = false;
                if bin_url != eff.updates_url
                    && crate::enforce_outbound_egress(&state, "monitor_speed_test_bin", &bin_url).is_ok()
                    && let Ok(bin_resp) = client
                        .get(&bin_url)
                        .header("Range", "bytes=0-4194303")
                        .send()
                        .await
                {
                    let t_dl = Instant::now();
                    if let Ok(chunk) = bin_resp.bytes().await
                        && !chunk.is_empty()
                    {
                        let secs = t_dl.elapsed().as_secs_f64().max(0.005);
                        let mbits = (chunk.len() as f64 * 8.0) / 1_000_000.0;
                        internet_download_mbps = Some(round2(mbits / secs));
                        note = format!(
                            "Szuverén tükör mérve ({:.1} MB Range): {}",
                            chunk.len() as f64 / (1024.0 * 1024.0),
                            bin_url
                        );
                        measured = true;
                    }
                }
                if !measured && !manifest_bytes.is_empty() {
                    let secs = t_manifest_body.elapsed().as_secs_f64().max(0.005);
                    let mbits = (manifest_bytes.len() as f64 * 8.0) / 1_000_000.0;
                    internet_download_mbps = Some(round2(mbits / secs));
                    note = format!("Szuverén végpont mérve: {}", eff.updates_url);
                }
            }
            Err(e) => {
                note = format!("Külső mérés nem elérhető: {e}");
            }
        }
    }

    let result = MonitorSpeedTestResultDto {
        tested_at_ms: now_unix_ms(),
        sovereignty_mode: eff.mode.as_str().to_string(),
        local_disk_mbps,
        lan_peers_tested,
        lan_best_rtt_ms: best_rtt,
        internet_tested,
        internet_latency_ms,
        internet_download_mbps,
        note,
    };

    if let Ok(mut g) = LAST_SPEED_RESULT.get_or_init(|| Mutex::new(None)).lock() {
        *g = Some(result.clone());
    }
    Json(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_profiler_and_threshold_alerts_work() {
        let hw = collect_host_hardware_profile();
        assert!(!hw.os.is_empty());
        assert!(hw.cpu_cores >= 1);
        assert!(hw.total_ram_gb >= 0.0);

        let mut plugin_overrides = HashMap::new();
        plugin_overrides.insert("eset_endpoint_plugin".to_string(), false);
        let rules = MonitorAlertRuleConfig {
            alerts_enabled: true,
            audit_on_trigger: false,
            disk_free_pct_min: 15.0,
            ram_used_pct_max: 80.0,
            cpu_used_pct_max: 90.0,
            lan_rtt_ms_max: 40,
            internet_mbps_min: 20.0,
            notify_in_app: true,
            notify_talkpass: true,
            notify_os_badge: true,
            alert_on_peer_offline: true,
            security_section_enabled: true,
            enabled_security_plugins: plugin_overrides,
        };
        assert!(!sensor_enabled_for(&rules, "eset_endpoint_plugin", true));
        assert!(sensor_enabled_for(&rules, "skillpass_pq_vault", true));

        let disks = vec![MonitorDiskDto {
            name: "Macintosh HD".into(),
            mount_point: "/".into(),
            fs_type: "apfs".into(),
            total_bytes: 1_000_000,
            available_bytes: 50_000,
            used_pct: 95.0,
            is_removable: false,
        }];
        let peers = vec![
            MonitorPeerLinkDto {
                id: "peer1".into(),
                name: "Mac Studio".into(),
                os: "macOS".into(),
                online: true,
                connection_kind: "lan".into(),
                remote_addr: Some("192.168.1.3:48201".into()),
                rtt_ms: Some(120),
                is_self: false,
                source: "sync".into(),
                device_id: None,
                custom_name: String::new(),
                group_name: String::new(),
                color: String::new(),
                owner_name: String::new(),
                owner_contact_id: String::new(),
                owner_company_id: String::new(),
                allowed_contact_ids: Vec::new(),
                ownership_kind: "own".into(),
                reachability_kind: "lan".into(),
                last_seen_ms: 123456,
            },
            MonitorPeerLinkDto {
                id: "peer2".into(),
                name: "Windows Node".into(),
                os: "Windows".into(),
                online: false,
                connection_kind: "offline".into(),
                remote_addr: None,
                rtt_ms: None,
                is_self: false,
                source: "sync".into(),
                device_id: None,
                custom_name: String::new(),
                group_name: String::new(),
                color: String::new(),
                owner_name: String::new(),
                owner_contact_id: String::new(),
                owner_company_id: String::new(),
                allowed_contact_ids: Vec::new(),
                ownership_kind: "own".into(),
                reachability_kind: "offline".into(),
                last_seen_ms: 0,
            },
        ];
        let alerts = evaluate_monitor_alerts(&rules, 94.0, 85.0, &disks, &peers, None, 123456);
        assert!(alerts.iter().any(|a| a.metric == "cpu_usage_pct"));
        assert!(alerts.iter().any(|a| a.metric == "ram_used_pct"));
        assert!(alerts.iter().any(|a| a.metric.starts_with("disk:")));
        assert!(alerts.iter().any(|a| a.metric.starts_with("peer_rtt:")));
        assert!(alerts.iter().any(|a| a.metric.starts_with("peer_offline:")));
    }

    #[test]
    fn installed_software_and_speedtest_url_picker_work() {
        let sw = collect_installed_software(true);
        // Should execute cleanly without panicking and respect cap
        assert!(sw.len() <= 250);

        let manifest = serde_json::json!([
            {
                "assets": [
                    { "browser_download_url": "https://updates.skillpass.space/latest/checksums.txt" },
                    { "browser_download_url": "https://updates.skillpass.space/latest/SkillPass-Space-macOS-AppleSilicon.dmg" }
                ]
            }
        ]);
        let picked = pick_speedtest_binary_url(&manifest, "https://updates.skillpass.space/releases.json");
        assert!(picked.ends_with(".dmg"));
    }
}
