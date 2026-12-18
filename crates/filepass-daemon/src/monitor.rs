//! Canonical `MonitorPass` machine profiler, telemetry, alerting & pluggable security sensors.
//!
//! Acts as the single source of truth for host hardware detection (used by both
//! `MonitorPass` and `ModellPass`), disk/RAM/CPU/network speed telemetry, threshold
//! alerts recorded to the tamper-evident `audit_chain`, and passive OS / ESET /
//! ClamAV security status + installable plugin slots.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sysinfo::{Components, Disks, Networks, ProcessesToUpdate, System};

use filepass_vault::{CreateTalkMessageReq, DeviceDirectoryDto};

use crate::suite::{HostHardwareProfileDto, MonitorAcceleratorDto};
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
    #[serde(default)]
    pub watched_apps: Vec<String>,
    #[serde(default)]
    pub alert_channel_ids: Vec<String>,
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
            watched_apps: Vec::new(),
            alert_channel_ids: Vec::new(),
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
    #[serde(default)]
    pub read_mbps: Option<f64>,
    #[serde(default)]
    pub write_mbps: Option<f64>,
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
    #[serde(default)]
    pub is_running: bool,
    #[serde(default)]
    pub cpu_pct: f64,
    #[serde(default)]
    pub memory_bytes: u64,
    #[serde(default)]
    pub pid_count: usize,
    #[serde(default)]
    pub has_icon: bool,
    #[serde(default)]
    pub smart_watch: bool,
    #[serde(default)]
    pub anomaly_status: String,
    #[serde(default)]
    pub primary_pid: Option<u32>,
    #[serde(default)]
    pub pids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorProcessDto {
    pub pid: u32,
    pub name: String,
    pub cpu_pct: f64,
    pub memory_bytes: u64,
    pub disk_read_bytes: u64,
    pub disk_written_bytes: u64,
    pub is_app: bool,
    #[serde(default)]
    pub app_icon_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorNetConsumerDto {
    pub process_name: String,
    pub pid: u32,
    pub protocol: String,
    pub endpoint_count: usize,
    pub sample_remote: String,
    #[serde(default)]
    pub app_icon_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorProcessesResponseDto {
    pub collected_at_ms: u64,
    pub top_cpu: Vec<MonitorProcessDto>,
    pub top_ram: Vec<MonitorProcessDto>,
    pub network_consumers: Vec<MonitorNetConsumerDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetryPrefsDto {
    #[serde(default)]
    pub telemetry_opt_in: bool,
    #[serde(default = "default_true")]
    pub include_hardware_profile: bool,
    #[serde(default = "default_true")]
    pub include_network_speed_metrics: bool,
    #[serde(default = "default_true")]
    pub include_crash_error_counts: bool,
    #[serde(default)]
    pub updated_at_ms: u64,
}

impl Default for TelemetryPrefsDto {
    fn default() -> Self {
        Self {
            telemetry_opt_in: false,
            include_hardware_profile: true,
            include_network_speed_metrics: true,
            include_crash_error_counts: true,
            updated_at_ms: 0,
        }
    }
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
    #[serde(default)]
    pub local_disk_read_mbps: f64,
    #[serde(default)]
    pub local_disk_write_mbps: f64,
    pub lan_peers_tested: usize,
    pub lan_best_rtt_ms: Option<u64>,
    #[serde(default)]
    pub lan_speed_mbps: Option<f64>,
    pub internet_tested: bool,
    pub internet_latency_ms: Option<u64>,
    pub internet_download_mbps: Option<f64>,
    #[serde(default)]
    pub skillpass_space_latency_ms: Option<u64>,
    #[serde(default)]
    pub skillpass_space_mbps: Option<f64>,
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
    #[serde(default)]
    pub total_vram_gb: f64,
    #[serde(default)]
    pub accelerators: Vec<MonitorAcceleratorDto>,
    pub runtimes: Vec<String>,
    pub disks: Vec<MonitorDiskDto>,
    pub networks: Vec<MonitorNetIfaceDto>,
    pub local_ips: Vec<String>,
    pub primary_lan_ip: Option<String>,
    pub connection_medium: String,
    pub link_name: String,
    pub link_speed_mbps: Option<u64>,
    pub ssid_or_adapter: String,
    pub installed_software: Vec<MonitorSoftwareItemDto>,
    pub installed_software_count: usize,
    pub running_apps_count: usize,
    pub peers: Vec<MonitorPeerLinkDto>,
    pub active_alerts: Vec<MonitorAlertEventDto>,
    pub rules: MonitorAlertRuleConfig,
    pub security_sensors: Vec<MonitorSecuritySensorDto>,
    pub last_speed_test: Option<MonitorSpeedTestResultDto>,
    pub cache_age_ms: u64,
    #[serde(default)]
    pub thermal_celsius: Option<f32>,
    #[serde(default)]
    pub thermal_label: String,
    #[serde(default)]
    pub cpu_freq_ghz: Option<f64>,
    #[serde(default)]
    pub process_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDiskBriefDto {
    pub name: String,
    pub mount_path: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub used_pct: f64,
    pub is_removable: bool,
    pub is_online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteMachineTelemetryDto {
    pub device_id: String,
    pub hostname: String,
    pub os_name: String,
    pub os_version: String,
    pub arch: String,
    pub cpu_brand: String,
    pub cpu_usage_pct: f64,
    pub cpu_physical_cores: usize,
    pub cpu_logical_cores: usize,
    pub cpu_freq_ghz: Option<f64>,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub ram_used_pct: f64,
    pub swap_used_bytes: u64,
    pub swap_total_bytes: u64,
    pub metal_or_gpu: String,
    #[serde(default)]
    pub accelerators: Vec<MonitorAcceleratorDto>,
    pub cpu_temp_celsius: Option<f32>,
    pub gpu_temp_celsius: Option<f32>,
    pub uptime_secs: u64,
    pub primary_lan_ip: Option<String>,
    pub connection_medium: String,
    pub link_speed_mbps: Option<u64>,
    pub rx_kbps: f64,
    pub tx_kbps: f64,
    pub process_count: usize,
    #[serde(default)]
    pub disks: Vec<RemoteDiskBriefDto>,
    pub captured_at_ms: u64,
    #[serde(default)]
    pub live_telemetry: bool,
}

fn sanitize_telemetry_key(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "device".to_string()
    } else {
        trimmed.chars().take(96).collect()
    }
}

fn snapshot_to_remote_telemetry(snap: &MonitorSnapshotDto, device_id: &str) -> RemoteMachineTelemetryDto {
    let rx_kbps = snap.networks.iter().map(|n| n.rx_kbps).sum::<f64>();
    let tx_kbps = snap.networks.iter().map(|n| n.tx_kbps).sum::<f64>();
    let gpu_temp_celsius = snap
        .accelerators
        .iter()
        .find_map(|a| a.temp_celsius.map(|t| t as f32));
    let disks = snap
        .disks
        .iter()
        .map(|d| RemoteDiskBriefDto {
            name: d.name.clone(),
            mount_path: d.mount_point.clone(),
            total_bytes: d.total_bytes,
            used_bytes: d.total_bytes.saturating_sub(d.available_bytes),
            used_pct: d.used_pct,
            is_removable: d.is_removable,
            is_online: true,
        })
        .collect();
    RemoteMachineTelemetryDto {
        device_id: device_id.to_string(),
        hostname: snap.hostname.clone(),
        os_name: snap.os_name.clone(),
        os_version: snap.os_version.clone(),
        arch: snap.arch.clone(),
        cpu_brand: snap.cpu_brand.clone(),
        cpu_usage_pct: snap.cpu_usage_pct,
        cpu_physical_cores: snap.cpu_physical_cores,
        cpu_logical_cores: snap.cpu_logical_cores,
        cpu_freq_ghz: snap.cpu_freq_ghz,
        ram_used_bytes: snap.ram_used_bytes,
        ram_total_bytes: snap.ram_total_bytes,
        ram_used_pct: snap.ram_used_pct,
        swap_used_bytes: snap.swap_used_bytes,
        swap_total_bytes: snap.swap_total_bytes,
        metal_or_gpu: snap.metal_or_gpu.clone(),
        accelerators: snap.accelerators.clone(),
        cpu_temp_celsius: snap.thermal_celsius,
        gpu_temp_celsius,
        uptime_secs: snap.uptime_secs,
        primary_lan_ip: snap.primary_lan_ip.clone(),
        connection_medium: snap.connection_medium.clone(),
        link_speed_mbps: snap.link_speed_mbps,
        rx_kbps,
        tx_kbps,
        process_count: snap.process_count.max(snap.running_apps_count),
        disks,
        captured_at_ms: snap.collected_at_ms,
        live_telemetry: true,
    }
}

pub(crate) fn publish_local_telemetry_to_sync_dir(
    sync_dir: &Path,
    telemetry: &RemoteMachineTelemetryDto,
) -> std::io::Result<()> {
    if sync_dir.as_os_str().is_empty() || !sync_dir.exists() {
        return Ok(());
    }
    let dir = sync_dir.join(".skillpass-monitor");
    fs::create_dir_all(&dir)?;
    let file_name = format!("{}.json", sanitize_telemetry_key(&telemetry.device_id));
    let target = dir.join(file_name);
    let tmp = dir.join(format!(".{}.tmp", sanitize_telemetry_key(&telemetry.device_id)));
    let bytes = serde_json::to_vec(telemetry)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, &target)?;
    Ok(())
}

pub(crate) fn load_remote_peer_telemetry(
    sync_dir: &Path,
    device_key: &str,
) -> Option<RemoteMachineTelemetryDto> {
    if sync_dir.as_os_str().is_empty() {
        return None;
    }
    let dir = sync_dir.join(".skillpass-monitor");
    if !dir.is_dir() {
        return None;
    }
    let key_norm = device_key.trim().to_ascii_lowercase();
    let direct = dir.join(format!("{}.json", sanitize_telemetry_key(device_key)));
    if let Ok(raw) = fs::read(&direct)
        && let Ok(parsed) = serde_json::from_slice::<RemoteMachineTelemetryDto>(&raw)
    {
        return Some(parsed);
    }
    let entries = fs::read_dir(&dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read(&p)
            && let Ok(parsed) = serde_json::from_slice::<RemoteMachineTelemetryDto>(&raw)
        {
            if parsed.device_id.eq_ignore_ascii_case(&key_norm)
                || parsed.hostname.eq_ignore_ascii_case(&key_norm)
            {
                return Some(parsed);
            }
        }
    }
    None
}

#[derive(Debug, Clone, Default)]
struct LinkMediaInfo {
    medium: String,
    link_name: String,
    link_speed_mbps: Option<u64>,
    ssid_or_adapter: String,
}

static NET_PREV_SAMPLE: OnceLock<Mutex<(u64, HashMap<String, (u64, u64)>)>> = OnceLock::new();
static LAST_SPEED_RESULT: OnceLock<Mutex<Option<MonitorSpeedTestResultDto>>> = OnceLock::new();
static ALERT_AUDIT_COOLDOWN: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static SOFTWARE_CACHE: OnceLock<Mutex<(u64, Vec<(MonitorSoftwareItemDto, Option<PathBuf>)>)>> =
    OnceLock::new();
static HW_PROFILE_CACHE: OnceLock<Mutex<(u64, HostHardwareProfileDto)>> = OnceLock::new();
static SEC_SENSOR_CACHE: OnceLock<Mutex<(u64, Vec<MonitorSecuritySensorDto>)>> = OnceLock::new();
static LINK_MEDIA_CACHE: OnceLock<Mutex<(u64, LinkMediaInfo)>> = OnceLock::new();
static THERMAL_CACHE: OnceLock<Mutex<(u64, (Option<f32>, String))>> = OnceLock::new();
static ACCEL_CACHE: OnceLock<Mutex<(u64, Vec<MonitorAcceleratorDto>)>> = OnceLock::new();
#[derive(Debug, Clone, Default)]
struct ProcAggEntry {
    cpu: f64,
    mem: u64,
    count: usize,
    pids: Vec<u32>,
}
static PROC_CACHE: OnceLock<Mutex<(u64, MonitorProcessesResponseDto, HashMap<String, ProcAggEntry>)>> =
    OnceLock::new();
static PERSISTENT_SYS: OnceLock<Mutex<(u64, System)>> = OnceLock::new();

#[cfg(target_os = "windows")]
fn configure_hidden_command(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn configure_hidden_command(_cmd: &mut Command) {}

pub(crate) fn resolve_command_path(bin: &str) -> Option<PathBuf> {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return None;
    }
    let direct = PathBuf::from(trimmed);
    if direct.components().count() > 1 && direct.is_file() {
        return Some(direct);
    }

    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut candidate_names = vec![trimmed.to_string()];
    #[cfg(target_os = "windows")]
    {
        let lower = trimmed.to_ascii_lowercase();
        if !lower.ends_with(".exe") && !lower.ends_with(".cmd") && !lower.ends_with(".bat") {
            candidate_names.push(format!("{trimmed}.exe"));
            candidate_names.push(format!("{trimmed}.cmd"));
            candidate_names.push(format!("{trimmed}.bat"));
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in &candidate_names {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        for key in ["LOCALAPPDATA", "APPDATA", "ProgramFiles", "ProgramFiles(x86)", "SystemRoot", "USERPROFILE"] {
            if let Some(val) = std::env::var_os(key) {
                let base = PathBuf::from(val);
                match key {
                    "LOCALAPPDATA" => {
                        extra_dirs.push(base.join("Programs").join("Ollama"));
                        extra_dirs.push(base.join("Programs").join("LM Studio"));
                        extra_dirs.push(base.join("Programs").join("cursor"));
                        extra_dirs.push(base.join("Programs").join("Microsoft VS Code").join("bin"));
                        extra_dirs.push(base.join("Programs").join("Antigravity"));
                        extra_dirs.push(base.join("Programs").join("Windsurf"));
                        extra_dirs.push(base.join("Microsoft").join("WindowsApps"));
                        for minor in ["Python313", "Python312", "Python311", "Python310"] {
                            extra_dirs.push(base.join("Programs").join("Python").join(minor));
                        }
                    }
                    "APPDATA" => {
                        extra_dirs.push(base.join("npm"));
                    }
                    "ProgramFiles" => {
                        extra_dirs.push(base.join("Ollama"));
                        extra_dirs.push(base.join("NVIDIA Corporation").join("NVSMI"));
                        extra_dirs.push(base.join("Git").join("cmd"));
                        extra_dirs.push(base.join("Docker").join("Docker").join("resources").join("bin"));
                        extra_dirs.push(base.join("RedHat").join("Podman"));
                        extra_dirs.push(base.join("ffmpeg").join("bin"));
                    }
                    "SystemRoot" => {
                        extra_dirs.push(base.join("System32"));
                        extra_dirs.push(base.clone());
                    }
                    "USERPROFILE" => {
                        extra_dirs.push(base.join(".local").join("bin"));
                        extra_dirs.push(base.join(".cargo").join("bin"));
                        extra_dirs.push(base.join("scoop").join("shims"));
                    }
                    _ => {}
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        extra_dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/local/cuda/bin"),
        ]);
        if let Some(home) = std::env::var_os("HOME") {
            let h = PathBuf::from(home);
            extra_dirs.push(h.join(".local").join("bin"));
            extra_dirs.push(h.join(".cargo").join("bin"));
            extra_dirs.push(h.join(".nvm").join("versions").join("node"));
        }
    }

    for dir in extra_dirs {
        for name in &candidate_names {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("where.exe");
        cmd.arg(trimmed);
        configure_hidden_command(&mut cmd);
        if let Ok(out) = cmd.output()
            && out.status.success()
        {
            if let Some(first) = String::from_utf8_lossy(&out.stdout).lines().next() {
                let p = PathBuf::from(first.trim());
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    None
}

pub(crate) fn cmd_exists(bin: &str) -> bool {
    resolve_command_path(bin).is_some()
}

pub(crate) fn python_module_exists(module: &str) -> bool {
    for py in ["python3", "python", "py"] {
        let Some(py_path) = resolve_command_path(py) else {
            continue;
        };
        let mut cmd = Command::new(py_path);
        cmd.args([
            "-c",
            &format!("import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('{module}') else 1)"),
        ]);
        configure_hidden_command(&mut cmd);
        if let Ok(out) = cmd.output()
            && out.status.success()
        {
            return true;
        }
    }
    false
}

fn detect_runtimes() -> Vec<String> {
    let mut runtimes = Vec::new();
    for tool in [
        "ollama",
        "python3",
        "ffmpeg",
        "huggingface-cli",
        "git",
        "mlx_lm",
        "llama-server",
        "docker",
        "podman",
        "hailortcli",
        "nvidia-smi",
        "rocm-smi",
    ] {
        let found = if tool == "python3" {
            cmd_exists("python3") || cmd_exists("python") || cmd_exists("py")
        } else if tool == "llama-server" {
            cmd_exists("llama-server") || cmd_exists("llama-cli")
        } else {
            cmd_exists(tool)
        };
        if found {
            runtimes.push(tool.to_string());
        }
    }
    if !runtimes.iter().any(|r| r == "mlx_lm") && python_module_exists("mlx_lm") {
        runtimes.push("mlx_lm".to_string());
    }
    runtimes
}

fn parse_num_flexible(raw: Option<&&str>) -> Option<f64> {
    let s = raw?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("N/A") || s.contains("[N/A]") {
        return None;
    }
    s.replace(',', ".").parse::<f64>().ok()
}

#[allow(dead_code)]
pub(crate) fn parse_nvidia_smi_csv(raw: &str) -> Vec<MonitorAcceleratorDto> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols: Vec<&str> = trimmed.split(',').map(str::trim).collect();
        if cols.is_empty() || cols[0].is_empty() {
            continue;
        }
        let name = cols[0].to_string();
        let vram_total_mb = parse_num_flexible(cols.get(1)).map(|v| v.round() as u64);
        let vram_used_mb = parse_num_flexible(cols.get(2)).map(|v| v.round() as u64);
        let utilization_pct = parse_num_flexible(cols.get(3));

        // Support both legacy 6-col (name,tot,used,util,temp,drv) and full 9-col queries
        let (memory_util_pct, temp_celsius, clock_mhz, power_watts, driver_or_fw) = if cols.len() >= 9 {
            (
                parse_num_flexible(cols.get(4)),
                parse_num_flexible(cols.get(5)),
                parse_num_flexible(cols.get(6)).map(|v| v.round() as u32),
                parse_num_flexible(cols.get(7)).map(|v| v as f32),
                cols.get(8)
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("N/A")),
            )
        } else {
            (
                None,
                parse_num_flexible(cols.get(4)),
                None,
                None,
                cols.get(5)
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("N/A")),
            )
        };
        let vram_label = vram_total_mb
            .map(|mb| format!("{:.1} GB VRAM", mb as f64 / 1024.0))
            .unwrap_or_else(|| "CUDA".to_string());
        out.push(MonitorAcceleratorDto {
            name,
            vendor: "NVIDIA".to_string(),
            kind: "gpu".to_string(),
            backend: "CUDA".to_string(),
            vram_total_mb,
            vram_used_mb,
            utilization_pct,
            temp_celsius,
            driver_or_fw: driver_or_fw.clone(),
            clock_mhz,
            power_watts,
            memory_util_pct,
            engine_compute_pct: utilization_pct,
            engine_3d_pct: None,
            engine_copy_pct: None,
            engine_video_pct: None,
            detail: match driver_or_fw {
                Some(drv) => format!("NVIDIA CUDA · {vram_label} · Driver {drv}"),
                None => format!("NVIDIA CUDA · {vram_label}"),
            },
        });
    }
    out
}

#[allow(dead_code)]
pub(crate) fn parse_hailo_identify(raw: &str, temp_c: Option<f64>) -> Option<MonitorAcceleratorDto> {
    let mut arch: Option<String> = None;
    let mut fw: Option<String> = None;
    let mut board_name: Option<String> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if let Some((_, val)) = trimmed.split_once(':') {
            let v = val.trim();
            if lower.contains("device architecture") {
                arch = Some(v.to_string());
            } else if lower.contains("firmware version") {
                fw = Some(v.to_string());
            } else if lower.contains("board name") {
                board_name = Some(v.to_string());
            }
        }
    }
    let arch_str = arch.as_deref().unwrap_or("");
    if arch_str.is_empty() && !raw.to_ascii_lowercase().contains("hailo") {
        return None;
    }
    let is_8l = arch_str.to_ascii_uppercase().contains("8L");
    let tops = if is_8l { "13 TOPS" } else { "26 TOPS" };
    let model_name = if !arch_str.is_empty() {
        format!("Raspberry Pi AI HAT ({arch_str})")
    } else {
        board_name.unwrap_or_else(|| "Raspberry Pi Hailo AI HAT".to_string())
    };
    Some(MonitorAcceleratorDto {
        name: model_name,
        vendor: "Hailo".to_string(),
        kind: "ai_hat".to_string(),
        backend: "HailoRT".to_string(),
        vram_total_mb: None,
        vram_used_mb: None,
        utilization_pct: None,
        temp_celsius: temp_c,
        driver_or_fw: fw.clone(),
        detail: match fw {
            Some(f) => format!("Hailo-8 AI HAT · {tops} INT8 · FW {f}"),
            None => format!("Hailo AI HAT · {tops} INT8"),
        },
        ..Default::default()
    })
}

#[allow(dead_code)]
pub(crate) fn parse_win32_video_controllers_json(raw: &str) -> Vec<MonitorAcceleratorDto> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Vec::new();
    };
    let items: Vec<&serde_json::Value> = match &val {
        serde_json::Value::Array(arr) => arr.iter().collect(),
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => Vec::new(),
    };
    let mut out = Vec::new();
    for item in items {
        let name = item
            .get("Name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.contains("microsoft basic display") || lower.contains("parsec virtual") {
            continue;
        }
        let vendor = if lower.contains("nvidia") {
            "NVIDIA"
        } else if lower.contains("amd") || lower.contains("radeon") {
            "AMD"
        } else if lower.contains("intel") {
            "Intel"
        } else if lower.contains("qualcomm") || lower.contains("adreno") {
            "Qualcomm"
        } else {
            "Other"
        };
        let adapter_ram_bytes = item.get("AdapterRAM").and_then(|v| v.as_u64()).unwrap_or(0);
        let vram_total_mb = if adapter_ram_bytes >= 64 * 1024 * 1024 {
            Some(adapter_ram_bytes / (1024 * 1024))
        } else {
            None
        };
        let drv = item
            .get("DriverVersion")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let is_igpu = lower.contains("uhd")
            || lower.contains("iris")
            || (vendor == "AMD" && lower.contains("graphics") && vram_total_mb.unwrap_or(0) <= 2048);
        let backend = if vendor == "NVIDIA" {
            "CUDA / DirectML"
        } else {
            "DirectML / Vulkan"
        };
        out.push(MonitorAcceleratorDto {
            name: name.to_string(),
            vendor: vendor.to_string(),
            kind: if is_igpu { "igpu" } else { "gpu" }.to_string(),
            backend: backend.to_string(),
            vram_total_mb,
            vram_used_mb: None,
            utilization_pct: None,
            temp_celsius: None,
            driver_or_fw: drv.clone(),
            detail: match (vram_total_mb, drv) {
                (Some(mb), Some(d)) => format!("{backend} · {:.1} GB · Driver {d}", mb as f64 / 1024.0),
                (Some(mb), None) => format!("{backend} · {:.1} GB VRAM", mb as f64 / 1024.0),
                (None, Some(d)) => format!("{backend} · Driver {d}"),
                _ => backend.to_string(),
            },
            ..Default::default()
        });
    }
    out
}

#[allow(dead_code)]
pub(crate) fn parse_win32_npu_entities_json(raw: &str) -> Vec<MonitorAcceleratorDto> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Vec::new();
    };
    let items: Vec<&serde_json::Value> = match &val {
        serde_json::Value::Array(arr) => arr.iter().collect(),
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => Vec::new(),
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let name = item
            .get("Name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if name.is_empty() || !seen.insert(name.to_ascii_lowercase()) {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        // Reject HID / USB peripherals that caused false-positive DirectML NPU cards ("USB Input Device")
        if lower.contains("usb input")
            || lower.contains("hid")
            || lower.contains("keyboard")
            || lower.contains("mouse")
            || lower.contains("audio")
            || lower.contains("camera")
            || lower.contains("webcam")
            || lower.contains("bluetooth")
            || lower.contains("controller")
        {
            continue;
        }
        let has_npu_token = lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == "npu")
            || lower.contains("neural processing")
            || lower.contains("neural engine")
            || lower.contains("ai boost")
            || lower.contains("ryzen ai")
            || lower.contains("hexagon");
        if !has_npu_token {
            continue;
        }
        let vendor = if lower.contains("intel") {
            "Intel"
        } else if lower.contains("amd") || lower.contains("ryzen") {
            "AMD"
        } else if lower.contains("qualcomm") || lower.contains("hexagon") {
            "Qualcomm"
        } else {
            "Other"
        };
        out.push(MonitorAcceleratorDto {
            name: name.to_string(),
            vendor: vendor.to_string(),
            kind: "npu".to_string(),
            backend: "DirectML NPU".to_string(),
            detail: format!("{vendor} NPU · DirectML / ONNX Runtime"),
            ..Default::default()
        });
    }
    out
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn probe_nvidia_smi() -> Vec<MonitorAcceleratorDto> {
    let Some(smi_path) = resolve_command_path("nvidia-smi") else {
        return Vec::new();
    };
    let mut cmd = Command::new(smi_path);
    cmd.args([
        "--query-gpu=name,memory.total,memory.used,utilization.gpu,utilization.memory,temperature.gpu,clocks.gr,power.draw,driver_version",
        "--format=csv,noheader,nounits",
    ]);
    configure_hidden_command(&mut cmd);
    let Ok(out) = cmd.output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    parse_nvidia_smi_csv(&String::from_utf8_lossy(&out.stdout))
}

fn detect_accelerators_uncached(total_ram_gb: f64) -> Vec<MonitorAcceleratorDto> {
    let mut accels: Vec<MonitorAcceleratorDto> = Vec::new();

    #[cfg(target_os = "macos")]
    {
        let apple_silicon = std::env::consts::ARCH == "aarch64";
        let mut gpu_name = if apple_silicon {
            "Apple Silicon GPU".to_string()
        } else {
            "macOS GPU".to_string()
        };
        let mut metal_ver: Option<String> = None;
        let mut cores_label = String::new();
        if let Ok(out) = Command::new("system_profiler").args(["SPDisplaysDataType"]).output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            for line in txt.lines() {
                let t = line.trim();
                if let Some(v) = t.strip_prefix("Chipset Model:") {
                    let c = v.trim();
                    if !c.is_empty() {
                        gpu_name = c.to_string();
                    }
                } else if let Some(v) = t.strip_prefix("Total Number of Cores:") {
                    let c = v.trim();
                    if !c.is_empty() {
                        cores_label = format!("{c}-core ");
                    }
                } else if let Some(v) = t.strip_prefix("Metal Support:") {
                    let c = v.trim();
                    if !c.is_empty() {
                        metal_ver = Some(c.to_string());
                    }
                }
            }
        }
        let unified_vram_mb = if apple_silicon && total_ram_gb > 0.0 {
            Some(((total_ram_gb * 0.75) * 1024.0).round() as u64)
        } else {
            None
        };
        accels.push(MonitorAcceleratorDto {
            name: gpu_name.clone(),
            vendor: if apple_silicon { "Apple" } else { "Other" }.to_string(),
            kind: "gpu".to_string(),
            backend: "Metal".to_string(),
            vram_total_mb: unified_vram_mb,
            driver_or_fw: metal_ver.clone(),
            detail: format!(
                "{}{} · {:.0} GB Unified Memory",
                cores_label,
                metal_ver.as_deref().unwrap_or("Metal GPU"),
                total_ram_gb
            ),
            ..Default::default()
        });
        if apple_silicon {
            accels.push(MonitorAcceleratorDto {
                name: "Apple Neural Engine (ANE)".to_string(),
                vendor: "Apple".to_string(),
                kind: "npu".to_string(),
                backend: "ANE / MLX".to_string(),
                driver_or_fw: Some("CoreML / MLX".to_string()),
                detail: "Apple Neural Engine · CoreML & MLX accelerated inference".to_string(),
                ..Default::default()
            });
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = total_ram_gb;
        let mut has_nvidia = false;
        let nvidia = probe_nvidia_smi();
        if !nvidia.is_empty() {
            has_nvidia = true;
            accels.extend(nvidia);
        }

        if let Some(ps) = resolve_command_path("powershell") {
            let mut cmd = Command::new(&ps);
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress",
            ]);
            configure_hidden_command(&mut cmd);
            if let Ok(out) = cmd.output()
                && out.status.success()
            {
                let parsed = parse_win32_video_controllers_json(&String::from_utf8_lossy(&out.stdout));
                for gpu in parsed {
                    if has_nvidia && gpu.vendor == "NVIDIA" {
                        continue;
                    }
                    accels.push(gpu);
                }
            }

            let mut npu_cmd = Command::new(&ps);
            npu_cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '(\\bNPU\\b|Neural Processing|Neural Engine|AI Boost|Ryzen AI|Hexagon)' -and $_.Name -notmatch '(Input|Keyboard|Mouse|HID|Audio|Camera|Bluetooth)' } | Select-Object Name | ConvertTo-Json -Compress",
            ]);
            configure_hidden_command(&mut npu_cmd);
            if let Ok(out) = npu_cmd.output()
                && out.status.success()
            {
                accels.extend(parse_win32_npu_entities_json(&String::from_utf8_lossy(&out.stdout)));
            }

            // Populate Windows live Task Manager GPU engines (3D, Compute, Copy, VideoDecode) via CIM perf counters
            let mut perf_cmd = Command::new(&ps);
            perf_cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$e=@{e3d=0.0;comp=0.0;cpy=0.0;vid=0.0}; Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue | ForEach-Object { $n=$_.Name; $v=[double]$_.UtilizationPercentage; if($n -match 'engtype_3D'){$e.e3d+=$v} elseif($n -match 'engtype_Compute|Cuda'){$e.comp+=$v} elseif($n -match 'engtype_Copy'){$e.cpy+=$v} elseif($n -match 'engtype_Video'){$e.vid+=$v} }; $e | ConvertTo-Json -Compress",
            ]);
            configure_hidden_command(&mut perf_cmd);
            if let Ok(out) = perf_cmd.output()
                && out.status.success()
                && let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout)
            {
                let e3d = v.get("e3d").and_then(|x| x.as_f64()).map(|x| round1(x.min(100.0)));
                let comp = v.get("comp").and_then(|x| x.as_f64()).map(|x| round1(x.min(100.0)));
                let cpy = v.get("cpy").and_then(|x| x.as_f64()).map(|x| round1(x.min(100.0)));
                let vid = v.get("vid").and_then(|x| x.as_f64()).map(|x| round1(x.min(100.0)));
                if let Some(primary) = accels.iter_mut().find(|a| a.kind == "gpu") {
                    if primary.engine_3d_pct.is_none() {
                        primary.engine_3d_pct = e3d;
                    }
                    if primary.engine_compute_pct.is_none() {
                        primary.engine_compute_pct = comp;
                    }
                    if primary.engine_copy_pct.is_none() {
                        primary.engine_copy_pct = cpy;
                    }
                    if primary.engine_video_pct.is_none() {
                        primary.engine_video_pct = vid;
                    }
                    if primary.utilization_pct.is_none() {
                        let max_e = [e3d, comp, cpy, vid].into_iter().flatten().fold(0.0_f64, f64::max);
                        if max_e > 0.0 {
                            primary.utilization_pct = Some(max_e);
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let _ = total_ram_gb;
        let nvidia = probe_nvidia_smi();
        let has_nvidia = !nvidia.is_empty();
        accels.extend(nvidia);

        // AMD ROCm / Intel DRM sysfs inspection
        if let Ok(entries) = fs::read_dir("/sys/class/drm") {
            for ent in entries.flatten() {
                let fname = ent.file_name().to_string_lossy().to_string();
                if !fname.starts_with("card") || fname.contains('-') {
                    continue;
                }
                let dev_dir = ent.path().join("device");
                let vendor_hex = fs::read_to_string(dev_dir.join("vendor"))
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase();
                if vendor_hex == "0x10de" && has_nvidia {
                    continue;
                }
                let (vendor, backend, default_name) = match vendor_hex.as_str() {
                    "0x1002" => ("AMD", "ROCm / Vulkan", "AMD Radeon GPU"),
                    "0x8086" => ("Intel", "oneAPI / Vulkan", "Intel Graphics GPU"),
                    "0x10de" => ("NVIDIA", "CUDA", "NVIDIA GPU"),
                    _ => continue,
                };
                let vram_total_mb = fs::read_to_string(dev_dir.join("mem_info_vram_total"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .map(|b| b / (1024 * 1024));
                let vram_used_mb = fs::read_to_string(dev_dir.join("mem_info_vram_used"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .map(|b| b / (1024 * 1024));
                let util_pct = fs::read_to_string(dev_dir.join("gpu_busy_percent"))
                    .ok()
                    .and_then(|s| s.trim().parse::<f64>().ok());
                accels.push(MonitorAcceleratorDto {
                    name: default_name.to_string(),
                    vendor: vendor.to_string(),
                    kind: if vendor == "Intel" && vram_total_mb.is_none() { "igpu" } else { "gpu" }.to_string(),
                    backend: backend.to_string(),
                    vram_total_mb,
                    vram_used_mb,
                    utilization_pct: util_pct,
                    detail: match vram_total_mb {
                        Some(mb) => format!("{vendor} {backend} · {:.1} GB VRAM", mb as f64 / 1024.0),
                        None => format!("{vendor} {backend}"),
                    },
                    ..Default::default()
                });
            }
        }

        // Raspberry Pi Hailo AI HAT / AI HAT+ (/dev/hailo* + hailortcli + vcgencmd)
        let hailo_dev_present = std::path::Path::new("/dev/hailo0").exists();
        let mut hailo_temp = fs::read_to_string("/sys/class/hailo_chardev/hailo0/temp")
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())
            .map(|t| if t > 200.0 { round1(t / 1000.0) } else { round1(t) });
        if hailo_temp.is_none()
            && let Some(vc) = resolve_command_path("vcgencmd")
            && let Ok(out) = Command::new(vc).args(["measure_temp"]).output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            if let Some(num) = txt.trim().strip_prefix("temp=").and_then(|s| s.strip_suffix("'C")) {
                hailo_temp = num.trim().parse::<f64>().ok().map(round1);
            }
        }
        if let Some(hailo_cli) = resolve_command_path("hailortcli")
            && let Ok(out) = Command::new(hailo_cli).args(["fw-control", "identify"]).output()
            && out.status.success()
            && let Some(dto) = parse_hailo_identify(&String::from_utf8_lossy(&out.stdout), hailo_temp)
        {
            accels.push(dto);
        } else if hailo_dev_present {
            accels.push(MonitorAcceleratorDto {
                name: "Raspberry Pi Hailo AI HAT".to_string(),
                vendor: "Hailo".to_string(),
                kind: "ai_hat".to_string(),
                backend: "HailoRT".to_string(),
                temp_celsius: hailo_temp,
                detail: "Hailo AI HAT detected (/dev/hailo0)".to_string(),
                ..Default::default()
            });
        }

        if let Ok(dt_model) = fs::read_to_string("/proc/device-tree/model") {
            let model_clean = dt_model.trim_end_matches('\0').trim();
            if model_clean.contains("Raspberry Pi") {
                accels.push(MonitorAcceleratorDto {
                    name: format!("{model_clean} VideoCore GPU"),
                    vendor: "ARM".to_string(),
                    kind: "igpu".to_string(),
                    backend: "Vulkan / OpenGL ES".to_string(),
                    temp_celsius: hailo_temp,
                    detail: "Raspberry Pi SoC VideoCore GPU".to_string(),
                    ..Default::default()
                });
            }
        }
    }

    #[cfg(target_os = "android")]
    {
        let _ = total_ram_gb;
        let getprop = |key: &str| -> String {
            Command::new("getprop")
                .arg(key)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default()
        };
        let chip = getprop("ro.soc.model");
        let board = getprop("ro.board.platform");
        let egl = getprop("ro.hardware.egl");
        let hw = getprop("ro.hardware.chipname");
        let combined = format!("{chip} {board} {egl} {hw}").to_ascii_lowercase();
        let vendor = if combined.contains("adreno") || combined.contains("qcom") || combined.contains("qualcomm") {
            "Qualcomm"
        } else if combined.contains("tensor") || combined.contains("google") {
            "Google"
        } else if combined.contains("mali") || combined.contains("exynos") || combined.contains("mediatek") {
            "ARM"
        } else {
            "Other"
        };
        let soc_label = [chip, board, egl]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        let temp_c = std::fs::read_dir("/sys/class/thermal")
            .ok()
            .and_then(|rd| {
                rd.flatten()
                    .filter_map(|e| fs::read_to_string(e.path().join("temp")).ok())
                    .filter_map(|s| s.trim().parse::<f64>().ok())
                    .map(|raw| if raw > 200.0 { raw / 1000.0 } else { raw })
                    .find(|&t| t > 10.0 && t < 115.0)
                    .map(round1)
            });
        accels.push(MonitorAcceleratorDto {
            name: if soc_label.is_empty() {
                "Android Mobile GPU / NPU".to_string()
            } else {
                soc_label
            },
            vendor: vendor.to_string(),
            kind: "gpu".to_string(),
            backend: "Vulkan / NNAPI".to_string(),
            temp_celsius: temp_c,
            detail: "Android GPU & NNAPI NPU accelerator".to_string(),
            ..Default::default()
        });
    }

    accels
}

pub fn detect_accelerators_cached(total_ram_gb: f64) -> Vec<MonitorAcceleratorDto> {
    let now_ms = now_unix_ms();
    let cache = ACCEL_CACHE.get_or_init(|| Mutex::new((0, Vec::new())));
    if let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 2_500
    {
        return guard.1.clone();
    }
    let fresh = detect_accelerators_uncached(total_ram_gb);
    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, fresh.clone());
    }
    fresh
}

fn summarize_accelerators(
    os: &str,
    apple_silicon: bool,
    total_ram_gb: f64,
    accelerators: &[MonitorAcceleratorDto],
) -> (String, f64) {
    let total_vram_mb: u64 = accelerators
        .iter()
        .filter(|a| a.kind != "npu")
        .filter_map(|a| a.vram_total_mb)
        .sum();
    let total_vram_gb = if total_vram_mb > 0 {
        round1(total_vram_mb as f64 / 1024.0)
    } else {
        0.0
    };
    let summary = if !accelerators.is_empty() {
        let parts: Vec<String> = accelerators
            .iter()
            .take(2)
            .map(|a| match a.vram_total_mb {
                Some(mb) => format!("{} ({:.1} GB {})", a.name, mb as f64 / 1024.0, a.backend),
                None => format!("{} ({})", a.name, a.backend),
            })
            .collect();
        parts.join(" + ")
    } else if apple_silicon {
        format!("Apple Silicon Unified Memory ({total_ram_gb:.0} GB Metal GPU)")
    } else if os == "macos" {
        "macOS x86_64 GPU".to_string()
    } else if cmd_exists("nvidia-smi") {
        "NVIDIA CUDA GPU".to_string()
    } else {
        "CPU / Integrated GPU".to_string()
    };
    (summary, total_vram_gb)
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Canonical host hardware profiler shared by `MonitorPass` and `ModellPass` (cached 10 minutes).
pub fn collect_host_hardware_profile() -> HostHardwareProfileDto {
    let now_ms = now_unix_ms();
    let cache = HW_PROFILE_CACHE.get_or_init(|| Mutex::new((0, HostHardwareProfileDto {
        os: String::new(),
        arch: String::new(),
        cpu_brand: String::new(),
        cpu_cores: 1,
        total_ram_gb: 0.0,
        free_disk_gb: 0.0,
        apple_silicon: false,
        metal_or_gpu: String::new(),
        total_vram_gb: 0.0,
        accelerators: Vec::new(),
        runtimes: Vec::new(),
    })));
    if let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 10 * 60_000
        && !guard.1.os.is_empty()
    {
        return guard.1.clone();
    }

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
    let accelerators = detect_accelerators_cached(total_ram_gb);
    let (metal_or_gpu, total_vram_gb) =
        summarize_accelerators(&os, apple_silicon, total_ram_gb, &accelerators);

    let res = HostHardwareProfileDto {
        os,
        arch,
        cpu_brand,
        cpu_cores,
        total_ram_gb,
        free_disk_gb,
        apple_silicon,
        metal_or_gpu,
        total_vram_gb,
        accelerators,
        runtimes: detect_runtimes(),
    };
    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, res.clone());
    }
    res
}

fn detect_link_media_cached(primary_iface: Option<&str>) -> LinkMediaInfo {
    let now_ms = now_unix_ms();
    let cache = LINK_MEDIA_CACHE.get_or_init(|| Mutex::new((0, LinkMediaInfo::default())));
    if let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 60_000
        && !guard.1.medium.is_empty()
    {
        return guard.1.clone();
    }

    let mut info = LinkMediaInfo {
        medium: "lan".into(),
        link_name: primary_iface.unwrap_or("eth0").to_string(),
        link_speed_mbps: None,
        ssid_or_adapter: primary_iface.unwrap_or("Local Network").to_string(),
    };

    #[cfg(target_os = "macos")]
    {
        let iface = primary_iface.unwrap_or("en0");
        info.link_name = iface.to_string();
        if let Ok(out) = Command::new("networksetup").args(["-listallhardwareports"]).output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            let mut cur_port = String::new();
            for line in txt.lines() {
                if let Some(rest) = line.strip_prefix("Hardware Port:") {
                    cur_port = rest.trim().to_string();
                } else if let Some(dev) = line.strip_prefix("Device:")
                    && dev.trim() == iface
                {
                    let low = cur_port.to_ascii_lowercase();
                    if low.contains("wi-fi") || low.contains("airport") || low.contains("wifi") {
                        info.medium = "wifi".into();
                    } else if low.contains("ethernet") || low.contains("thunderbolt") || low.contains("lan") {
                        info.medium = "ethernet".into();
                    }
                    info.ssid_or_adapter = cur_port.clone();
                    break;
                }
            }
        }
        if let Ok(if_out) = Command::new("ifconfig").arg(iface).output()
            && if_out.status.success()
        {
            let txt = String::from_utf8_lossy(&if_out.stdout);
            for line in txt.lines() {
                let tr_l = line.trim();
                if tr_l.starts_with("media:") {
                    if let Some(mb_idx) = tr_l.find("1000base") {
                        let _ = mb_idx;
                        info.link_speed_mbps = Some(1000);
                    } else if tr_l.contains("2500Base") || tr_l.contains("2.5G") {
                        info.link_speed_mbps = Some(2500);
                    } else if tr_l.contains("10G") {
                        info.link_speed_mbps = Some(10_000);
                    } else if tr_l.contains("100base") {
                        info.link_speed_mbps = Some(100);
                    }
                }
            }
        }
        if info.medium == "wifi"
            && let Ok(ap_out) = Command::new("networksetup").args(["-getairportnetwork", iface]).output()
            && ap_out.status.success()
        {
            let s = String::from_utf8_lossy(&ap_out.stdout);
            if let Some(ssid) = s.trim().strip_prefix("Current Wi-Fi Network:") {
                let clean = ssid.trim();
                if !clean.is_empty() {
                    info.ssid_or_adapter = format!("Wi-Fi · {clean}");
                }
            }
        }
        if info.link_speed_mbps.is_none() && info.medium == "wifi" {
            info.link_speed_mbps = Some(866);
        }
    }

    if primary_iface.is_none() {
        info.medium = "offline".into();
    }

    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, info.clone());
    }
    info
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

fn sanitize_icon_key(name: &str) -> String {
    name.trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

fn collect_software_catalog_raw(force_refresh: bool) -> Vec<(MonitorSoftwareItemDto, Option<PathBuf>)> {
    let now_ms = now_unix_ms();
    let cache = SOFTWARE_CACHE.get_or_init(|| Mutex::new((0, Vec::new())));
    if !force_refresh
        && let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 10 * 60_000
    {
        return guard.1.clone();
    }

    let mut by_name: BTreeMap<String, (MonitorSoftwareItemDto, Option<PathBuf>)> = BTreeMap::new();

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
                let mut icon_icns: Option<PathBuf> = None;
                let (version, publisher, category) = if let Ok(raw) = fs::read(&plist_path) {
                    let text = String::from_utf8_lossy(&raw);
                    let ver = extract_plist_string(&text, "CFBundleShortVersionString")
                        .or_else(|| extract_plist_string(&text, "CFBundleVersion"))
                        .unwrap_or_default();
                    let bid = extract_plist_string(&text, "CFBundleIdentifier").unwrap_or_default();
                    let cat = extract_plist_string(&text, "LSApplicationCategoryType")
                        .map(|c| c.strip_prefix("public.app-category.").unwrap_or(&c).to_string())
                        .unwrap_or_else(|| "application".into());
                    let icon_file = extract_plist_string(&text, "CFBundleIconFile")
                        .or_else(|| extract_plist_string(&text, "CFBundleIconName"));
                    if let Some(icf) = icon_file {
                        let cand1 = p.join("Contents").join("Resources").join(&icf);
                        let cand2 = p.join("Contents").join("Resources").join(format!("{icf}.icns"));
                        if cand1.is_file() {
                            icon_icns = Some(cand1);
                        } else if cand2.is_file() {
                            icon_icns = Some(cand2);
                        }
                    }
                    if icon_icns.is_none()
                        && let Ok(res_rd) = fs::read_dir(p.join("Contents").join("Resources"))
                    {
                        for rf in res_rd.flatten() {
                            let rp = rf.path();
                            if rp.extension().and_then(|e| e.to_str()) == Some("icns") {
                                icon_icns = Some(rp);
                                break;
                            }
                        }
                    }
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
                let has_icon = icon_icns.is_some();
                by_name.entry(fallback_name.to_ascii_lowercase()).or_insert((
                    MonitorSoftwareItemDto {
                        name: fallback_name,
                        version,
                        publisher,
                        category,
                        is_running: false,
                        cpu_pct: 0.0,
                        memory_bytes: 0,
                        pid_count: 0,
                        has_icon,
                        smart_watch: false,
                        anomaly_status: "normal".into(),
                        primary_pid: None,
                        pids: Vec::new(),
                    },
                    icon_icns,
                ));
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
                        by_name.entry(name.to_ascii_lowercase()).or_insert((
                            MonitorSoftwareItemDto {
                                name: name.to_string(),
                                version: String::new(),
                                publisher: String::new(),
                                category: "application".into(),
                                is_running: false,
                                cpu_pct: 0.0,
                                memory_bytes: 0,
                                pid_count: 0,
                                has_icon: false,
                                smart_watch: false,
                                anomaly_status: "normal".into(),
                                primary_pid: None,
                                pids: Vec::new(),
                            },
                            None,
                        ));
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
                        by_name.entry(name.to_ascii_lowercase()).or_insert((
                            MonitorSoftwareItemDto {
                                name,
                                version: String::new(),
                                publisher: String::new(),
                                category: cat,
                                is_running: false,
                                cpu_pct: 0.0,
                                memory_bytes: 0,
                                pid_count: 0,
                                has_icon: false,
                                smart_watch: false,
                                anomaly_status: "normal".into(),
                                primary_pid: None,
                                pids: Vec::new(),
                            },
                            None,
                        ));
                    }
                }
            }
        }
    }

    let mut list: Vec<(MonitorSoftwareItemDto, Option<PathBuf>)> = by_name.into_values().take(250).collect();
    list.sort_by(|a, b| a.0.name.to_ascii_lowercase().cmp(&b.0.name.to_ascii_lowercase()));

    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, list.clone());
    }
    list
}

pub fn collect_installed_software(force_refresh: bool) -> Vec<MonitorSoftwareItemDto> {
    collect_software_catalog_raw(force_refresh)
        .into_iter()
        .map(|(item, _)| item)
        .collect()
}

fn normalize_proc_for_icon_match(proc_name: &str) -> String {
    let mut s = proc_name.trim().to_ascii_lowercase();
    for suffix in [
        ".app",
        ".exe",
        " helper (renderer)",
        " helper (gpu)",
        " helper (plugin)",
        " helper",
        " renderer",
        " gpu",
    ] {
        if let Some(stripped) = s.strip_suffix(suffix) {
            s = stripped.trim().to_string();
        }
    }
    s
}

fn match_software_icon_name(
    proc_name: &str,
    catalog: &[(MonitorSoftwareItemDto, Option<PathBuf>)],
) -> Option<String> {
    let norm_proc = normalize_proc_for_icon_match(proc_name);
    if norm_proc.len() < 2 {
        return None;
    }
    if let Some((exact, _)) = catalog
        .iter()
        .find(|(item, _)| item.has_icon && item.name.trim().to_ascii_lowercase() == norm_proc)
    {
        return Some(exact.name.clone());
    }
    if norm_proc.len() >= 4
        && let Some((pref, _)) = catalog.iter().find(|(item, _)| {
            if !item.has_icon {
                return false;
            }
            let sw = item.name.trim().to_ascii_lowercase();
            sw.len() >= 4 && (norm_proc.starts_with(&sw) || sw.starts_with(&norm_proc))
        })
    {
        return Some(pref.name.clone());
    }
    None
}

pub(crate) fn detect_thermal_cached(force: bool) -> (Option<f32>, String) {
    let now_ms = now_unix_ms();
    let cache = THERMAL_CACHE.get_or_init(|| Mutex::new((0, (None, String::new()))));
    if !force
        && let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 5_000
    {
        return guard.1.clone();
    }

    let components = Components::new_with_refreshed_list();
    let mut best_temp: Option<f32> = None;
    let mut best_label = String::new();
    for c in &components {
        if let Some(temp) = c.temperature()
            && (10.0..=120.0).contains(&temp)
        {
            let lbl_low = c.label().to_ascii_lowercase();
            let is_priority = lbl_low.contains("cpu")
                || lbl_low.contains("soc")
                || lbl_low.contains("die")
                || lbl_low.contains("package")
                || lbl_low.contains("core")
                || lbl_low.contains("tctl");
            if best_temp.is_none()
                || (is_priority && !best_label.to_ascii_lowercase().contains("cpu"))
                || temp > best_temp.unwrap_or(0.0)
            {
                best_temp = Some((temp * 10.0).round() / 10.0);
                best_label = c.label().trim().to_string();
            }
        }
    }

    #[cfg(target_os = "macos")]
    if best_temp.is_none() {
        if let Ok(out) = Command::new("sysctl")
            .args(["-n", "machdep.xcpm.cpu_thermal_level"])
            .output()
            && out.status.success()
        {
            let lvl = String::from_utf8_lossy(&out.stdout)
                .trim()
                .parse::<u32>()
                .unwrap_or(0);
            best_label = if lvl == 0 {
                "Normál · 0".into()
            } else if lvl < 50 {
                format!("Meleg · {lvl}")
            } else {
                format!("Magas · {lvl}")
            };
        } else {
            best_label = "Normál (Apple Silicon)".into();
        }
    }

    #[cfg(not(target_os = "macos"))]
    if best_temp.is_none() && best_label.is_empty() {
        best_label = "Normál".into();
    }

    let res = (best_temp, best_label);
    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, res.clone());
    }
    res
}

fn collect_processes_and_network_cached(
    force_refresh: bool,
) -> (MonitorProcessesResponseDto, HashMap<String, ProcAggEntry>) {
    let now_ms = now_unix_ms();
    let cache = PROC_CACHE.get_or_init(|| {
        Mutex::new((
            0,
            MonitorProcessesResponseDto {
                collected_at_ms: 0,
                top_cpu: Vec::new(),
                top_ram: Vec::new(),
                network_consumers: Vec::new(),
            },
            HashMap::new(),
        ))
    });
    if !force_refresh
        && let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 4_000
    {
        return (guard.1.clone(), guard.2.clone());
    }

    let sw_catalog = collect_software_catalog_raw(false);
    let sys_cell = PERSISTENT_SYS.get_or_init(|| {
        let mut s = System::new();
        s.refresh_cpu_usage();
        s.refresh_memory();
        s.refresh_processes(ProcessesToUpdate::All, true);
        Mutex::new((0, s))
    });

    let mut procs_list: Vec<MonitorProcessDto> = Vec::new();
    let mut app_agg: HashMap<String, ProcAggEntry> = HashMap::new();
    if let Ok(mut sys_guard) = sys_cell.lock() {
        sys_guard.1.refresh_processes(ProcessesToUpdate::All, true);
        for (pid, p) in sys_guard.1.processes() {
            let pid_u32 = pid.as_u32();
            let name = p.name().to_string_lossy().to_string();
            let cpu = round1(p.cpu_usage() as f64);
            let mem = p.memory();
            let du = p.disk_usage();
            let key = name.trim_end_matches(".app").to_ascii_lowercase();
            let entry = app_agg.entry(key).or_default();
            entry.cpu = round1(entry.cpu + cpu);
            entry.mem = entry.mem.saturating_add(mem);
            entry.count += 1;
            if entry.pids.len() < 24 {
                entry.pids.push(pid_u32);
            }
            let app_icon_name = match_software_icon_name(&name, &sw_catalog);
            procs_list.push(MonitorProcessDto {
                pid: pid_u32,
                name,
                cpu_pct: cpu,
                memory_bytes: mem,
                disk_read_bytes: du.read_bytes,
                disk_written_bytes: du.written_bytes,
                is_app: cpu > 0.0 || mem > 32 * 1024 * 1024,
                app_icon_name,
            });
        }
    }

    let mut top_cpu = procs_list.clone();
    top_cpu.sort_by(|a, b| b.cpu_pct.total_cmp(&a.cpu_pct).then_with(|| b.memory_bytes.cmp(&a.memory_bytes)));
    top_cpu.truncate(25);

    let mut top_ram = procs_list;
    top_ram.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));
    top_ram.truncate(25);

    // Lightweight active network socket consumers (cached inside 4s PROC_CACHE)
    let mut net_map: BTreeMap<String, MonitorNetConsumerDto> = BTreeMap::new();
    #[cfg(unix)]
    if let Ok(out) = Command::new("lsof").args(["-i", "-n", "-P", "-Fpcn"]).output()
        && out.status.success()
    {
        let txt = String::from_utf8_lossy(&out.stdout);
        let mut cur_pid = 0u32;
        let mut cur_cmd = String::new();
        for line in txt.lines() {
            if let Some(p_str) = line.strip_prefix('p') {
                cur_pid = p_str.trim().parse::<u32>().unwrap_or(0);
            } else if let Some(c_str) = line.strip_prefix('c') {
                cur_cmd = c_str.trim().to_string();
            } else if let Some(n_str) = line.strip_prefix('n')
                && !cur_cmd.is_empty()
            {
                let key = cur_cmd.to_ascii_lowercase();
                let icon_match = match_software_icon_name(&cur_cmd, &sw_catalog);
                let entry = net_map.entry(key).or_insert_with(|| MonitorNetConsumerDto {
                    process_name: cur_cmd.clone(),
                    pid: cur_pid,
                    protocol: if n_str.contains("->") { "TCP/Active" } else { "Listen/UDP" }.into(),
                    endpoint_count: 0,
                    sample_remote: n_str.trim().to_string(),
                    app_icon_name: icon_match,
                });
                entry.endpoint_count += 1;
                if n_str.contains("->") {
                    entry.protocol = "TCP/Active".into();
                    entry.sample_remote = n_str.trim().to_string();
                }
            }
        }
    }
    let mut network_consumers: Vec<MonitorNetConsumerDto> = net_map.into_values().collect();
    network_consumers.sort_by(|a, b| b.endpoint_count.cmp(&a.endpoint_count));
    network_consumers.truncate(25);

    let resp = MonitorProcessesResponseDto {
        collected_at_ms: now_ms,
        top_cpu,
        top_ram,
        network_consumers,
    };
    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, resp.clone(), app_agg.clone());
    }
    (resp, app_agg)
}

pub fn detect_security_sensors_cached(state: &AppState, force: bool) -> Vec<MonitorSecuritySensorDto> {
    let now_ms = now_unix_ms();
    let cache = SEC_SENSOR_CACHE.get_or_init(|| Mutex::new((0, Vec::new())));
    if !force
        && let Ok(guard) = cache.lock()
        && guard.0 > 0
        && now_ms.saturating_sub(guard.0) < 60_000
    {
        return guard.1.clone();
    }
    let sensors = detect_security_sensors(state);
    if let Ok(mut guard) = cache.lock() {
        *guard = (now_ms, sensors.clone());
    }
    sensors
}

fn invalidate_security_sensor_cache() {
    if let Some(c) = SEC_SENSOR_CACHE.get()
        && let Ok(mut g) = c.lock()
    {
        g.0 = 0;
    }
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

fn normalize_host_cmp(raw: &str) -> String {
    let low = raw.trim().to_ascii_lowercase();
    low.strip_suffix(".local")
        .or_else(|| low.strip_suffix(".lan"))
        .unwrap_or(&low)
        .to_string()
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
    let norm_peer = normalize_host_cmp(peer_name);
    if !norm_peer.is_empty()
        && let Some(d) = devs
            .iter()
            .find(|d| normalize_host_cmp(&d.device_name) == norm_peer)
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
    let norm_host = normalize_host_cmp(hostname);
    let norm_label = normalize_host_cmp(&self_label);
    for d in devs {
        let norm_dev = normalize_host_cmp(&d.device_name);
        let dev_seen = seen_ids.contains(&d.id)
            || (!d.peer_id.trim().is_empty() && seen_ids.contains(&d.peer_id))
            || (!norm_dev.is_empty() && (norm_dev == norm_host || norm_dev == norm_label));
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
            total_vram_gb: 0.0,
            accelerators: Vec::new(),
            runtimes: Vec::new(),
        });
    let state_sec = state.clone();
    let base_dir_bg = updater_base_dir(state);
    let (now_ms, sys_snapshot) = tokio::task::spawn_blocking(move || {
        let now_ms = now_unix_ms();
        let sys_cell = PERSISTENT_SYS.get_or_init(|| {
            let mut s = System::new();
            s.refresh_cpu_usage();
            s.refresh_memory();
            s.refresh_processes(ProcessesToUpdate::All, true);
            Mutex::new((0, s))
        });

        let (
            cpu_physical_cores,
            cpu_logical_cores,
            cpu_usage_pct,
            cpu_freq_ghz,
            process_count,
            ram_total,
            ram_used,
            ram_used_pct,
            swap_total,
            swap_used,
            live_io_rw_mbps,
        ) = if let Ok(mut guard) = sys_cell.lock() {
            let is_first = guard.0 == 0;
            if is_first {
                std::thread::sleep(std::time::Duration::from_millis(45));
            }
            let prev_ts = guard.0;
            let mut prev_r = 0u64;
            let mut prev_w = 0u64;
            for p in guard.1.processes().values() {
                let du = p.disk_usage();
                prev_r = prev_r.saturating_add(du.total_read_bytes);
                prev_w = prev_w.saturating_add(du.total_written_bytes);
            }
            guard.1.refresh_cpu_usage();
            guard.1.refresh_memory();
            guard.1.refresh_processes(ProcessesToUpdate::All, true);

            let mut cur_r = 0u64;
            let mut cur_w = 0u64;
            for p in guard.1.processes().values() {
                let du = p.disk_usage();
                cur_r = cur_r.saturating_add(du.total_read_bytes);
                cur_w = cur_w.saturating_add(du.total_written_bytes);
            }
            guard.0 = now_ms;
            let dt = if prev_ts > 0 && now_ms > prev_ts {
                (now_ms - prev_ts) as f64 / 1000.0
            } else {
                0.0
            };
            let io_rw = if dt > 0.1 {
                (
                    Some(round2(cur_r.saturating_sub(prev_r) as f64 / (1024.0 * 1024.0) / dt)),
                    Some(round2(cur_w.saturating_sub(prev_w) as f64 / (1024.0 * 1024.0) / dt)),
                )
            } else {
                (None, None)
            };

            let phys = guard.1.physical_core_count().unwrap_or(hw.cpu_cores);
            #[cfg(target_os = "windows")]
            let win_logical = {
                #[link(name = "kernel32")]
                unsafe extern "system" {
                    fn GetActiveProcessorCount(group_number: u16) -> u32;
                }
                let cnt = unsafe { GetActiveProcessorCount(0xFFFF) };
                if cnt > 0 { Some(cnt as usize) } else { None }
            };
            #[cfg(not(target_os = "windows"))]
            let win_logical: Option<usize> = None;
            let logi = win_logical.unwrap_or_else(|| guard.1.cpus().len()).max(hw.cpu_cores);
            let cpu_pct = round1(guard.1.global_cpu_usage() as f64);
            let freq_sum_mhz: u64 = guard.1.cpus().iter().map(|c| c.frequency()).sum();
            let freq_cnt = guard.1.cpus().iter().filter(|c| c.frequency() > 0).count();
            let cpu_freq_ghz = if freq_cnt > 0 {
                Some(round2((freq_sum_mhz as f64 / freq_cnt as f64) / 1000.0))
            } else {
                None
            };
            let proc_count = guard.1.processes().len();
            let rt = guard.1.total_memory();
            let ru = guard.1.used_memory();
            let rp = if rt > 0 { round1((ru as f64 / rt as f64) * 100.0) } else { 0.0 };
            let st = guard.1.total_swap();
            let su = guard.1.used_swap();
            (phys, logi, cpu_pct, cpu_freq_ghz, proc_count, rt, ru, rp, st, su, io_rw)
        } else {
            (hw.cpu_cores, hw.cpu_cores, 0.0, None, 0, 0, 0, 0.0, 0, 0, (None, None))
        };

        let hostname = System::host_name().unwrap_or_else(local_machine_label);
        let os_name = System::name().unwrap_or_else(|| std::env::consts::OS.to_string());
        let os_version = System::os_version().unwrap_or_default();
        let kernel_version = System::kernel_version().unwrap_or_default();
        let uptime_secs = System::uptime();
        let la = System::load_average();
        let load_avg = [round2(la.one), round2(la.five), round2(la.fifteen)];

        let last_sp_rw = LAST_SPEED_RESULT
            .get_or_init(|| Mutex::new(None))
            .lock()
            .ok()
            .and_then(|g| g.clone());

        let disks_raw = Disks::new_with_refreshed_list();
        let mut seen_mounts = HashSet::new();
        let mut disks = Vec::new();
        for d in disks_raw.list() {
            let mp = d.mount_point().display().to_string();
            if mp.starts_with("/System/Volumes/") {
                continue;
            }
            if !seen_mounts.insert(mp.clone()) || d.total_space() == 0 {
                continue;
            }
            let total = d.total_space();
            let avail = d.available_space();
            let used_pct = round1(((total.saturating_sub(avail)) as f64 / total as f64) * 100.0);
            let is_primary_root = mp == "/" || mp == "C:\\" || mp == "C:";
            let read_mbps = if is_primary_root {
                live_io_rw_mbps.0.filter(|v| *v > 0.05).or_else(|| {
                    last_sp_rw.as_ref().map(|s| s.local_disk_read_mbps)
                })
            } else {
                None
            };
            let write_mbps = if is_primary_root {
                live_io_rw_mbps.1.filter(|v| *v > 0.05).or_else(|| {
                    last_sp_rw.as_ref().map(|s| s.local_disk_write_mbps)
                })
            } else {
                None
            };
            disks.push(MonitorDiskDto {
                name: d.name().to_string_lossy().to_string(),
                mount_point: mp,
                fs_type: d.file_system().to_string_lossy().to_string(),
                total_bytes: total,
                available_bytes: avail,
                used_pct,
                is_removable: d.is_removable(),
                read_mbps,
                write_mbps,
            });
        }

        let nets_raw = Networks::new_with_refreshed_list();
        let prev_guard = NET_PREV_SAMPLE.get_or_init(|| Mutex::new((0, HashMap::new())));
        let mut networks = Vec::new();
        let mut local_ips = Vec::new();
        let mut primary_lan_ip: Option<String> = None;
        let mut primary_iface_name: Option<String> = None;
        if let Ok(mut prev) = prev_guard.lock() {
            let dt_secs = if prev.0 > 0 && now_ms > prev.0 {
                (now_ms - prev.0) as f64 / 1000.0
            } else {
                0.0
            };
            let mut next_map = HashMap::new();
            for (iface, data) in nets_raw.iter() {
                if iface == "lo"
                    || iface == "lo0"
                    || iface.starts_with("gif")
                    || iface.starts_with("stf")
                {
                    continue;
                }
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
                                if primary_lan_ip.is_none() && v4.is_private() {
                                    primary_lan_ip = Some(s.clone());
                                    primary_iface_name = Some(iface.clone());
                                }
                            }
                            ipv4_addrs.push(s);
                        }
                        IpAddr::V6(v6) => {
                            let s = v6.to_string();
                            if !v6.is_loopback() {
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
        if primary_iface_name.is_none() {
            primary_iface_name = networks.first().map(|n| n.name.clone());
        }
        let link_media = detect_link_media_cached(primary_iface_name.as_deref());

        let rules_local = load_monitor_rules(&base_dir_bg);
        let (_, proc_agg) = collect_processes_and_network_cached(false);
        let mut installed_software = collect_installed_software(false);
        let mut running_apps_count = 0usize;
        for sw in &mut installed_software {
            let key = sw.name.trim_end_matches(".app").to_ascii_lowercase();
            let stats = proc_agg.get(&key).or_else(|| {
                proc_agg
                    .iter()
                    .find(|(pk, _)| pk.starts_with(&key) || key.starts_with(pk.as_str()))
                    .map(|(_, v)| v)
            });
            if let Some(entry) = stats {
                sw.is_running = entry.count > 0;
                sw.cpu_pct = entry.cpu;
                sw.memory_bytes = entry.mem;
                sw.pid_count = entry.count;
                sw.primary_pid = entry.pids.first().copied();
                sw.pids = entry.pids.clone();
                if sw.is_running {
                    running_apps_count += 1;
                }
            }
            sw.smart_watch = rules_local
                .watched_apps
                .iter()
                .any(|w| w.eq_ignore_ascii_case(&sw.name));
            sw.anomaly_status = if sw.cpu_pct >= 80.0 {
                "high_cpu".into()
            } else if sw.memory_bytes >= 3 * 1024 * 1024 * 1024 {
                "high_ram".into()
            } else if sw.smart_watch && sw.cpu_pct >= 45.0 {
                "unusual_activity".into()
            } else {
                "normal".into()
            };
        }

        let security_sensors = detect_security_sensors_cached(&state_sec, false);
        let (thermal_celsius, thermal_label) = detect_thermal_cached(false);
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
                cpu_freq_ghz,
                process_count,
                ram_total,
                ram_used,
                ram_used_pct,
                swap_total,
                swap_used,
                disks,
                networks,
                local_ips,
                primary_lan_ip,
                link_media,
                installed_software,
                running_apps_count,
                security_sensors,
                thermal_celsius,
                thermal_label,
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
        cpu_freq_ghz,
        process_count,
        ram_total_bytes,
        ram_used_bytes,
        ram_used_pct,
        swap_total_bytes,
        swap_used_bytes,
        disks,
        networks,
        local_ips,
        primary_lan_ip,
        link_media,
        installed_software,
        running_apps_count,
        security_sensors,
        thermal_celsius,
        thermal_label,
    ) = sys_snapshot;

    let base_dir = updater_base_dir(state);
    let rules = load_monitor_rules(&base_dir);
    let peers = gather_network_peers(state, &os_name, &hostname, primary_lan_ip.as_deref()).await;
    let last_speed = LAST_SPEED_RESULT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let mut active_alerts = evaluate_monitor_alerts(
        &rules,
        cpu_usage_pct,
        ram_used_pct,
        &disks,
        &peers,
        last_speed.as_ref(),
        now_ms,
    );
    for sw in &installed_software {
        if sw.smart_watch && sw.anomaly_status != "normal" {
            active_alerts.push(MonitorAlertEventDto {
                id: format!("alert_sw_{}_{now_ms}", sanitize_icon_key(&sw.name)),
                severity: "warn".into(),
                metric: format!("software_anomaly:{}", sw.name),
                message: format!(
                    "Szokatlan erőforrás-használat ({}): CPU {:.1}%, RAM {:.0} MB",
                    sw.name,
                    sw.cpu_pct,
                    sw.memory_bytes as f64 / (1024.0 * 1024.0)
                ),
                current_value: sw.cpu_pct,
                threshold_value: 45.0,
                ts_ms: now_ms,
            });
        }
    }

    if (rules.audit_on_trigger || rules.notify_talkpass || !rules.alert_channel_ids.is_empty())
        && !active_alerts.is_empty()
    {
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
                                    attachments: Vec::new(),
                                    sender_avatar_url: String::new(),
                                },
                            );
                        }
                    }
                })
                .await;
            }
            if !rules.alert_channel_ids.is_empty() {
                crate::connect::dispatch_monitor_alert_to_channels(
                    state,
                    &rules.alert_channel_ids,
                    &hostname,
                    &al,
                )
                .await;
            }
        }
    }

    let installed_software_count = installed_software.len();
    let cache_age_ms = now_unix_ms().saturating_sub(now_ms);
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
        total_vram_gb: hw.total_vram_gb,
        accelerators: detect_accelerators_cached(hw.total_ram_gb),
        runtimes: hw.runtimes,
        disks,
        networks,
        local_ips,
        primary_lan_ip,
        connection_medium: link_media.medium,
        link_name: link_media.link_name,
        link_speed_mbps: link_media.link_speed_mbps,
        ssid_or_adapter: link_media.ssid_or_adapter,
        installed_software,
        installed_software_count,
        running_apps_count,
        peers,
        active_alerts,
        rules,
        security_sensors,
        last_speed_test: last_speed,
        cache_age_ms,
        thermal_celsius,
        thermal_label,
        cpu_freq_ghz,
        process_count,
    }
}

pub async fn monitor_snapshot_handler(State(state): State<AppState>) -> impl IntoResponse {
    static LAST_PUBLISH_MS: AtomicU64 = AtomicU64::new(0);
    let snap = build_monitor_snapshot(&state).await;
    let now = now_unix_ms();
    let prev = LAST_PUBLISH_MS.load(Ordering::Relaxed);
    if now.saturating_sub(prev) >= 5_000 {
        LAST_PUBLISH_MS.store(now, Ordering::Relaxed);
        let sync_dir_opt = state.sync.sync_dir().await;
        if let Some(sync_dir) = sync_dir_opt {
            let dev_id = snap
                .peers
                .iter()
                .find(|p| p.is_self)
                .and_then(|p| p.device_id.clone())
                .unwrap_or_else(|| snap.hostname.clone());
            let dto = snapshot_to_remote_telemetry(&snap, &dev_id);
            tokio::task::spawn_blocking(move || {
                let _ = publish_local_telemetry_to_sync_dir(&sync_dir, &dto);
            });
        }
    }
    Json(snap)
}

pub async fn monitor_peer_telemetry_handler(
    State(state): State<AppState>,
    AxumPath(device_key): AxumPath<String>,
) -> Response {
    let key = device_key.trim().to_string();
    if key.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Missing device key");
    }
    let self_label = local_machine_label();
    let snap = build_monitor_snapshot(&state).await;
    let self_peer = snap.peers.iter().find(|p| p.is_self);
    let matches_self = key.eq_ignore_ascii_case("self")
        || key.eq_ignore_ascii_case("localhost")
        || key.eq_ignore_ascii_case(&snap.hostname)
        || key.eq_ignore_ascii_case(&self_label)
        || self_peer
            .and_then(|p| p.device_id.as_deref())
            .map(|d| d.eq_ignore_ascii_case(&key))
            .unwrap_or(false)
        || self_peer
            .map(|p| p.id.eq_ignore_ascii_case(&key))
            .unwrap_or(false);

    if matches_self {
        let dev_id = self_peer
            .and_then(|p| p.device_id.clone())
            .unwrap_or_else(|| snap.hostname.clone());
        return Json(snapshot_to_remote_telemetry(&snap, &dev_id)).into_response();
    }

    let sync_dir_opt = state.sync.sync_dir().await;
    let peer_match = snap.peers.iter().find(|p| {
        p.id.eq_ignore_ascii_case(&key)
            || p.name.eq_ignore_ascii_case(&key)
            || p.device_id
                .as_deref()
                .map(|d| d.eq_ignore_ascii_case(&key))
                .unwrap_or(false)
            || p.custom_name.eq_ignore_ascii_case(&key)
    });

    if let Some(sync_dir) = sync_dir_opt.clone() {
        let search_keys: Vec<String> = {
            let mut ks = vec![key.clone()];
            if let Some(pm) = peer_match {
                if let Some(ref did) = pm.device_id {
                    ks.push(did.clone());
                }
                ks.push(pm.name.clone());
                ks.push(pm.id.clone());
            }
            ks
        };
        let found = tokio::task::spawn_blocking(move || {
            for k in search_keys {
                if let Some(dto) = load_remote_peer_telemetry(&sync_dir, &k) {
                    return Some(dto);
                }
            }
            None
        })
        .await
        .ok()
        .flatten();

        if let Some(mut dto) = found {
            let age_ms = now_unix_ms().saturating_sub(dto.captured_at_ms);
            dto.live_telemetry = age_ms <= 120_000;
            return Json(dto).into_response();
        }
    }

    // Graceful fallback: peer metadata + mesh drives if remote host hasn't published telemetry yet
    let (self_dev, self_sub, _self_lbl, mesh_dir, online_names) =
        crate::resolve_drive_identity(&state).await;
    let peer_name_match = peer_match
        .map(|p| p.name.clone())
        .unwrap_or_else(|| key.clone());
    let disks: Vec<RemoteDiskBriefDto> = tokio::task::spawn_blocking(move || {
        crate::load_remote_mesh_drives(&mesh_dir, &self_dev, &self_sub, &online_names)
            .into_iter()
            .filter(|(_, d)| {
                d.last_device_name.eq_ignore_ascii_case(&peer_name_match)
                    || d.id.eq_ignore_ascii_case(&peer_name_match)
            })
            .map(|(_, d)| {
                let used = d.total_bytes.saturating_sub(d.available_bytes);
                let pct = if d.total_bytes > 0 {
                    (used as f64 / d.total_bytes as f64) * 100.0
                } else {
                    0.0
                };
                RemoteDiskBriefDto {
                    name: if d.custom_name.trim().is_empty() {
                        d.label
                    } else {
                        d.custom_name
                    },
                    mount_path: d.last_mount_path,
                    total_bytes: d.total_bytes,
                    used_bytes: used,
                    used_pct: pct,
                    is_removable: d.is_removable,
                    is_online: d.is_online,
                }
            })
            .collect()
    })
    .await
    .unwrap_or_default();

    let fallback = RemoteMachineTelemetryDto {
        device_id: peer_match
            .and_then(|p| p.device_id.clone())
            .unwrap_or_else(|| key.clone()),
        hostname: peer_match
            .map(|p| {
                if !p.custom_name.trim().is_empty() {
                    p.custom_name.clone()
                } else {
                    p.name.clone()
                }
            })
            .unwrap_or(key),
        os_name: peer_match.map(|p| p.os.clone()).unwrap_or_default(),
        os_version: String::new(),
        arch: String::new(),
        cpu_brand: String::new(),
        cpu_usage_pct: 0.0,
        cpu_physical_cores: 0,
        cpu_logical_cores: 0,
        cpu_freq_ghz: None,
        ram_used_bytes: 0,
        ram_total_bytes: 0,
        ram_used_pct: 0.0,
        swap_used_bytes: 0,
        swap_total_bytes: 0,
        metal_or_gpu: String::new(),
        accelerators: Vec::new(),
        cpu_temp_celsius: None,
        gpu_temp_celsius: None,
        uptime_secs: 0,
        primary_lan_ip: peer_match.and_then(|p| p.remote_addr.clone()),
        connection_medium: peer_match
            .map(|p| p.connection_kind.clone())
            .unwrap_or_else(|| "offline".to_string()),
        link_speed_mbps: None,
        rx_kbps: 0.0,
        tx_kbps: 0.0,
        process_count: 0,
        disks,
        captured_at_ms: now_unix_ms(),
        live_telemetry: false,
    };
    Json(fallback).into_response()
}

pub async fn monitor_processes_handler() -> impl IntoResponse {
    let res = tokio::task::spawn_blocking(|| collect_processes_and_network_cached(true).0)
        .await
        .unwrap_or_else(|_| MonitorProcessesResponseDto {
            collected_at_ms: now_unix_ms(),
            top_cpu: Vec::new(),
            top_ram: Vec::new(),
            network_consumers: Vec::new(),
        });
    Json(res)
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct MonitorTerminateProcessReq {
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub pids: Vec<u32>,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub mode: String, // "graceful" | "force"
    #[serde(default)]
    pub actor_role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorTerminateProcessRes {
    pub ok: bool,
    pub mode: String,
    pub terminated_pids: Vec<u32>,
    pub failed_pids: Vec<u32>,
    pub message: String,
}

pub(crate) fn is_protected_system_process(pid: u32, name: &str) -> bool {
    if pid <= 1 || pid == std::process::id() {
        return true;
    }
    let low = name.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "kernel_task"
            | "launchd"
            | "windowserver"
            | "loginwindow"
            | "systemd"
            | "init"
            | "csrss.exe"
            | "wininit.exe"
            | "lsass.exe"
            | "smss.exe"
            | "services.exe"
            | "winlogon.exe"
            | "skillpass-space"
            | "filepass-daemon"
    )
}

pub(crate) fn terminate_pids_sync(pids: &[u32], force: bool) -> (Vec<u32>, Vec<u32>) {
    let mut killed = Vec::new();
    let mut failed = Vec::new();
    for &pid in pids {
        if pid <= 1 || pid == std::process::id() {
            failed.push(pid);
            continue;
        }
        #[cfg(unix)]
        let ok = Command::new("kill")
            .args([if force { "-KILL" } else { "-TERM" }, &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        #[cfg(windows)]
        let ok = {
            let pid_str = pid.to_string();
            let mut cmd = Command::new("taskkill");
            if force {
                cmd.args(["/F", "/PID", &pid_str]);
            } else {
                cmd.args(["/PID", &pid_str]);
            }
            cmd.status().map(|s| s.success()).unwrap_or(false)
        };
        #[cfg(not(any(unix, windows)))]
        let ok = false;
        if ok {
            killed.push(pid);
        } else {
            failed.push(pid);
        }
    }
    if let Some(c) = PROC_CACHE.get()
        && let Ok(mut g) = c.lock()
    {
        g.0 = 0;
    }
    (killed, failed)
}

pub async fn monitor_terminate_process_handler(
    State(state): State<AppState>,
    Json(req): Json<MonitorTerminateProcessReq>,
) -> Response {
    let mode = if req.mode.eq_ignore_ascii_case("force") || req.mode.eq_ignore_ascii_case("kill") {
        "force".to_string()
    } else {
        "graceful".to_string()
    };

    // RolePass Owner / Admin machine control gate
    if let Some(ref rid) = req.actor_role_id
        && !rid.trim().is_empty()
    {
        let rid_c = rid.clone();
        let vault = state.vault.clone();
        let allowed = tokio::task::spawn_blocking(move || match vault.get_role(&rid_c) {
            Ok(Some(role)) => {
                matches!(role.subject_type.as_str(), "owner_company" | "owner_user")
                    || matches!(
                        role.machine_access_level.as_str(),
                        "full_remote" | "full_lan_only"
                    )
            }
            Ok(None) => false,
            Err(_) => false,
        })
        .await
        .unwrap_or(false);
        if !allowed {
            return api_err(
                StatusCode::FORBIDDEN,
                "Csak Tulajdonosi (RolePass owner/full control) jogosultsággal állítható le alkalmazás."
                    .to_string(),
            );
        }
    }

    let mut targets: Vec<u32> = Vec::new();
    if let Some(p) = req.pid {
        targets.push(p);
    }
    for p in &req.pids {
        if !targets.contains(p) {
            targets.push(*p);
        }
    }
    if targets.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Hiányzó cél PID.".to_string());
    }

    let app_label = req.app_name.clone().unwrap_or_default();
    for &p in &targets {
        if is_protected_system_process(p, &app_label) {
            return api_err(
                StatusCode::BAD_REQUEST,
                format!("Védett rendszerfolyamat vagy a SkillPass saját folyamata nem állítható le (PID {p})."),
            );
        }
    }

    // Verify actual OS process names so a protected daemon cannot be killed even without app_name
    let targets_chk = targets.clone();
    let protected_hit = tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        for &p in &targets_chk {
            if let Some(proc_ref) = sys.process(sysinfo::Pid::from_u32(p)) {
                let pname = proc_ref.name().to_string_lossy().to_string();
                if is_protected_system_process(p, &pname) {
                    return Some((p, pname));
                }
            }
        }
        None
    })
    .await
    .ok()
    .flatten();
    if let Some((p, pname)) = protected_hit {
        return api_err(
            StatusCode::BAD_REQUEST,
            format!("Védett rendszerfolyamat nem állítható le: {pname} (PID {p})."),
        );
    }

    let force = mode == "force";
    let targets_exec = targets.clone();
    let (killed, failed) = tokio::task::spawn_blocking(move || terminate_pids_sync(&targets_exec, force))
        .await
        .unwrap_or((Vec::new(), targets));

    crate::record_audit_event(
        &state,
        "monitor_process_terminated",
        if app_label.is_empty() {
            "process"
        } else {
            &app_label
        },
        serde_json::json!({
            "mode": mode,
            "terminated_pids": killed,
            "failed_pids": failed,
            "actor_role_id": req.actor_role_id,
        }),
    )
    .await;

    let ok = !killed.is_empty();
    let msg = if ok {
        format!(
            "{} folyamat leállítva ({}).",
            killed.len(),
            if force { "HARD SIGKILL" } else { "Normál SIGTERM" }
        )
    } else {
        "A kiválasztott folyamatok leállítása nem sikerült vagy már nem futnak.".into()
    };
    Json(MonitorTerminateProcessRes {
        ok,
        mode,
        terminated_pids: killed,
        failed_pids: failed,
        message: msg,
    })
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct AppIconQuery {
    pub name: String,
}

pub async fn monitor_app_icon_handler(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<AppIconQuery>,
) -> Response {
    let target = q.name.trim().to_string();
    if target.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let cache_dir = updater_base_dir(&state).join("icon_cache");
    let key = sanitize_icon_key(&target);
    let png_path = cache_dir.join(format!("{key}.png"));

    let bytes_res = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        if let Ok(existing) = fs::read(&png_path)
            && !existing.is_empty()
        {
            return Some(existing);
        }
        let catalog = collect_software_catalog_raw(false);
        let found_icns = catalog
            .into_iter()
            .find(|(item, _)| item.name.eq_ignore_ascii_case(&target))
            .and_then(|(_, path)| path)?;
        let _ = fs::create_dir_all(&cache_dir);
        #[cfg(target_os = "macos")]
        {
            let status = Command::new("sips")
                .args([
                    "-s",
                    "format",
                    "png",
                    "-z",
                    "64",
                    "64",
                    &found_icns.display().to_string(),
                    "--out",
                    &png_path.display().to_string(),
                ])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            if status.map(|s| s.success()).unwrap_or(false)
                && let Ok(b) = fs::read(&png_path)
                && !b.is_empty()
            {
                return Some(b);
            }
        }
        let _ = found_icns;
        None
    })
    .await
    .ok()
    .flatten();

    match bytes_res {
        Some(bytes) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, "image/png"),
                (axum::http::header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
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
    invalidate_security_sensor_cache();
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
    let sensors = tokio::task::spawn_blocking(move || detect_security_sensors_cached(&st, true))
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

    // 1. Local disk sequential write + read benchmark (4 MiB temp buffer)
    let (local_disk_write_mbps, local_disk_read_mbps) = tokio::task::spawn_blocking(|| {
        let payload = vec![0xA5u8; 4 * 1024 * 1024];
        let p = std::env::temp_dir().join(format!("sp_bench_{}.tmp", std::process::id()));
        let tw = Instant::now();
        let w_ok = fs::write(&p, &payload).is_ok();
        let w_elapsed = tw.elapsed().as_secs_f64().max(0.001);
        let tr = Instant::now();
        let r_ok = w_ok && fs::read(&p).is_ok();
        let r_elapsed = tr.elapsed().as_secs_f64().max(0.001);
        let _ = fs::remove_file(&p);
        let w_mbps = if w_ok { round1(4.0 / w_elapsed) } else { 0.0 };
        let r_mbps = if r_ok { round1(4.0 / r_elapsed) } else { 0.0 };
        (w_mbps, r_mbps)
    })
    .await
    .unwrap_or((0.0, 0.0));
    let local_disk_mbps = round1((local_disk_write_mbps + local_disk_read_mbps) / 2.0);

    // 2. LAN / Mesh RTT & estimated LAN throughput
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
    let link_media = detect_link_media_cached(None);
    let lan_speed_mbps = link_media.link_speed_mbps.map(|v| v as f64).or_else(|| {
        best_rtt.map(|rtt| {
            if rtt <= 2 {
                940.0
            } else if rtt <= 10 {
                450.0
            } else if rtt <= 30 {
                180.0
            } else {
                75.0
            }
        })
    });

    // 3. Sovereign SkillPass.space & Internet probes (TTFB + throughput)
    let mut internet_tested = false;
    let mut internet_latency_ms = None;
    let mut internet_download_mbps = None;
    let mut skillpass_space_latency_ms = None;
    let mut skillpass_space_mbps = None;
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
                skillpass_space_latency_ms = Some(ttfb_ms);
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
                        let mbps = round2(mbits / secs);
                        internet_download_mbps = Some(mbps);
                        skillpass_space_mbps = Some(mbps);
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
                    let mbps = round2(mbits / secs);
                    internet_download_mbps = Some(mbps);
                    skillpass_space_mbps = Some(mbps);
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
        local_disk_read_mbps,
        local_disk_write_mbps,
        lan_peers_tested,
        lan_best_rtt_ms: best_rtt,
        lan_speed_mbps,
        internet_tested,
        internet_latency_ms,
        internet_download_mbps,
        skillpass_space_latency_ms,
        skillpass_space_mbps,
        note,
    };

    if let Ok(mut g) = LAST_SPEED_RESULT.get_or_init(|| Mutex::new(None)).lock() {
        *g = Some(result.clone());
    }
    Json(result)
}

pub fn telemetry_prefs_path(base_dir: &std::path::Path) -> PathBuf {
    base_dir.join("telemetry_prefs.json")
}

pub fn load_telemetry_prefs(base_dir: &std::path::Path) -> TelemetryPrefsDto {
    let p = telemetry_prefs_path(base_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return TelemetryPrefsDto::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_telemetry_prefs(
    base_dir: &std::path::Path,
    prefs: &TelemetryPrefsDto,
) -> anyhow::Result<()> {
    fs::create_dir_all(base_dir)?;
    let path = telemetry_prefs_path(base_dir);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(prefs)?)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub async fn telemetry_prefs_get_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base_dir = updater_base_dir(&state);
    Json(load_telemetry_prefs(&base_dir))
}

pub async fn telemetry_prefs_put_handler(
    State(state): State<AppState>,
    Json(mut prefs): Json<TelemetryPrefsDto>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    prefs.updated_at_ms = now_unix_ms();
    if let Err(e) = save_telemetry_prefs(&base_dir, &prefs) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "telemetry_prefs_updated",
        "telemetry_prefs.json",
        serde_json::json!({
            "telemetry_opt_in": prefs.telemetry_opt_in,
            "include_hardware_profile": prefs.include_hardware_profile,
            "include_network_speed_metrics": prefs.include_network_speed_metrics,
            "include_crash_error_counts": prefs.include_crash_error_counts,
        }),
    )
    .await;
    Json(serde_json::json!({ "ok": true, "prefs": prefs })).into_response()
}

pub async fn telemetry_preview_handler(State(state): State<AppState>) -> impl IntoResponse {
    let base_dir = updater_base_dir(&state);
    let prefs = load_telemetry_prefs(&base_dir);
    let hw = tokio::task::spawn_blocking(collect_host_hardware_profile)
        .await
        .ok();
    let last_sp = LAST_SPEED_RESULT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .ok()
        .and_then(|g| g.clone());
    // Zero-PII anonymous sample: no hostname, no IP, no username, no file path, no peer name
    let sample = serde_json::json!({
        "schema": "skillpass.telemetry.anonymous.v1",
        "app_version": crate::CURRENT_VERSION,
        "telemetry_opt_in": prefs.telemetry_opt_in,
        "os": hw.as_ref().map(|h| h.os.as_str()).unwrap_or(std::env::consts::OS),
        "arch": hw.as_ref().map(|h| h.arch.as_str()).unwrap_or(std::env::consts::ARCH),
        "hardware": if prefs.include_hardware_profile {
            serde_json::json!({
                "cpu_cores": hw.as_ref().map(|h| h.cpu_cores).unwrap_or(0),
                "total_ram_gb": hw.as_ref().map(|h| h.total_ram_gb).unwrap_or(0.0),
                "apple_silicon": hw.as_ref().map(|h| h.apple_silicon).unwrap_or(false),
            })
        } else { serde_json::Value::Null },
        "network_speed_tier": if prefs.include_network_speed_metrics {
            serde_json::json!({
                "sovereignty_mode": last_sp.as_ref().map(|s| s.sovereignty_mode.as_str()).unwrap_or("unmeasured"),
                "lan_best_rtt_ms": last_sp.as_ref().and_then(|s| s.lan_best_rtt_ms),
                "skillpass_space_mbps": last_sp.as_ref().and_then(|s| s.skillpass_space_mbps),
            })
        } else { serde_json::Value::Null },
        "crash_error_counts": if prefs.include_crash_error_counts {
            serde_json::json!({ "daemon_panics_24h": 0 })
        } else { serde_json::Value::Null },
        "pii_excluded": ["hostname", "ip_addresses", "usernames", "file_paths", "peer_names"],
    });
    Json(sample)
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
        assert_eq!(normalize_host_cmp("Kerek-MacBook-Pro.local"), "kerek-macbook-pro");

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
            watched_apps: vec!["Docker".into()],
            alert_channel_ids: Vec::new(),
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
            read_mbps: Some(1200.0),
            write_mbps: Some(900.0),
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

    #[test]
    fn protected_process_guard_and_thermal_probe_work() {
        assert!(is_protected_system_process(0, "idle"));
        assert!(is_protected_system_process(1, "launchd"));
        assert!(is_protected_system_process(std::process::id(), "test"));
        assert!(is_protected_system_process(42, "WindowServer"));
        assert!(is_protected_system_process(99, "filepass-daemon"));
        assert!(!is_protected_system_process(99999, "Google Chrome"));

        let (_temp, label) = detect_thermal_cached(true);
        assert!(!label.is_empty());
    }

    #[test]
    fn accelerator_parsers_handle_nvidia_hailo_and_win32() {
        let nvidia_csv = "NVIDIA GeForce RTX 4070, 12282, 1450, 12, 46, 560.94\n";
        let gpus = parse_nvidia_smi_csv(nvidia_csv);
        assert_eq!(gpus.len(), 1);
        assert_eq!(gpus[0].vendor, "NVIDIA");
        assert_eq!(gpus[0].backend, "CUDA");
        assert_eq!(gpus[0].vram_total_mb, Some(12282));
        assert_eq!(gpus[0].vram_used_mb, Some(1450));
        assert_eq!(gpus[0].temp_celsius, Some(46.0));
        assert_eq!(gpus[0].driver_or_fw.as_deref(), Some("560.94"));

        let nvidia_full = "NVIDIA RTX A6000, 49140, 3174, 22, 14, 63, 1800, 142,5, 560.94\n";
        let gpus_full = parse_nvidia_smi_csv(nvidia_full);
        assert_eq!(gpus_full.len(), 1);
        assert_eq!(gpus_full[0].clock_mhz, Some(1800));
        assert_eq!(gpus_full[0].memory_util_pct, Some(14.0));
        assert!(gpus_full[0].power_watts.is_some());

        let hailo_out = "Executing on device: 0000:01:00.0\nIdentifying board\nBoard Name: Hailo-8\nFirmware Version: 4.18.0 (release,app)\nDevice Architecture: HAILO8L\n";
        let hat = parse_hailo_identify(hailo_out, Some(48.5)).expect("should parse hailo");
        assert_eq!(hat.kind, "ai_hat");
        assert_eq!(hat.vendor, "Hailo");
        assert!(hat.detail.contains("13 TOPS"));
        assert_eq!(hat.temp_celsius, Some(48.5));

        let win_gpu_json = r#"[{"Name":"AMD Radeon RX 7800 XT","AdapterRAM":4293918720,"DriverVersion":"31.0.24002.92"},{"Name":"Intel(R) UHD Graphics 770","AdapterRAM":1073741824,"DriverVersion":"31.0.101.5186"}]"#;
        let win_gpus = parse_win32_video_controllers_json(win_gpu_json);
        assert_eq!(win_gpus.len(), 2);
        assert_eq!(win_gpus[0].vendor, "AMD");
        assert_eq!(win_gpus[1].kind, "igpu");

        let win_npu_json = r#"[{"Name":"Intel(R) AI Boost"},{"Name":"USB Input Device"},{"Name":"Logitech USB Input Device"}]"#;
        let win_npus = parse_win32_npu_entities_json(win_npu_json);
        assert_eq!(win_npus.len(), 1);
        assert_eq!(win_npus[0].kind, "npu");
        assert_eq!(win_npus[0].vendor, "Intel");

        assert!(!cmd_exists("definitely_missing_binary_xyz_12345"));
    }

    #[test]
    fn monitor_peer_telemetry_publish_and_load_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("sp_mon_tel_{}", now_unix_ms()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let dto = RemoteMachineTelemetryDto {
            device_id: "mac-studio-01".into(),
            hostname: "Kerek-Mac-Studio".into(),
            os_name: "macOS".into(),
            os_version: "15.4".into(),
            arch: "aarch64".into(),
            cpu_brand: "Apple M2 Max".into(),
            cpu_usage_pct: 23.5,
            cpu_physical_cores: 12,
            cpu_logical_cores: 12,
            cpu_freq_ghz: Some(3.5),
            ram_used_bytes: 18_000_000_000,
            ram_total_bytes: 64_000_000_000,
            ram_used_pct: 28.1,
            swap_used_bytes: 0,
            swap_total_bytes: 0,
            metal_or_gpu: "Apple M2 Max (30-core)".into(),
            accelerators: Vec::new(),
            cpu_temp_celsius: Some(46.0),
            gpu_temp_celsius: Some(43.0),
            uptime_secs: 86400,
            primary_lan_ip: Some("192.168.1.42".into()),
            connection_medium: "ethernet".into(),
            link_speed_mbps: Some(1000),
            rx_kbps: 120.0,
            tx_kbps: 45.0,
            process_count: 320,
            disks: vec![RemoteDiskBriefDto {
                name: "Macintosh HD".into(),
                mount_path: "/".into(),
                total_bytes: 1_000_000_000_000,
                used_bytes: 400_000_000_000,
                used_pct: 40.0,
                is_removable: false,
                is_online: true,
            }],
            captured_at_ms: now_unix_ms(),
            live_telemetry: true,
        };
        publish_local_telemetry_to_sync_dir(&tmp, &dto).unwrap();
        let loaded = load_remote_peer_telemetry(&tmp, "Kerek-Mac-Studio").expect("loaded by hostname");
        assert_eq!(loaded.device_id, "mac-studio-01");
        assert_eq!(loaded.cpu_brand, "Apple M2 Max");
        assert_eq!(loaded.disks.len(), 1);
        let _ = fs::remove_dir_all(&tmp);
    }
}
