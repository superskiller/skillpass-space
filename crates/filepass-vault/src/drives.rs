use std::collections::{HashMap, HashSet};
use std::path::Path;
use serde::{Deserialize, Serialize};
use sysinfo::Disks;

pub const FREE_CLOUD_QUOTA_BYTES: u64 = 100 * 1024 * 1024; // 100 MiB free S3 tier per SkillPass.ID

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedHardwareDrive {
    pub hardware_fingerprint: String,
    pub fingerprint_confidence: String, // "hardware_serial" | "volume_uuid_fallback"
    pub generic_bridge_warning: bool,
    pub volume_uuid: String,
    pub manufacturer: String,
    pub model: String,
    pub serial_masked: String,
    pub bus_type: String,
    pub is_removable: bool,
    pub label: String,
    pub mount_path: String,
    pub fs_type: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DriveSharePolicy {
    #[serde(default)]
    pub own_devices: bool,
    #[serde(default)]
    pub shared_device_ids: Vec<String>,
    #[serde(default)]
    pub shared_friend_subs: Vec<String>,
    #[serde(default)]
    pub shared_group_ids: Vec<String>,
    #[serde(default)]
    pub shared_org_ids: Vec<String>,
    #[serde(default)]
    pub shared_workspace_ids: Vec<String>,
    #[serde(default)]
    pub cloud_sync_opt_in: bool,
    #[serde(default)]
    pub cloud_sync_mode: String, // "off" | "structure_only" | "backup" | "backup_3x"
    #[serde(default)]
    pub file_rules: HashMap<String, String>, // rel_path -> "off" | "structure_only" | "backup" | "backup_3x"
}

impl DriveSharePolicy {
    pub fn normalized_drive_mode(&self) -> &'static str {
        match self.cloud_sync_mode.trim() {
            "backup_3x" => "backup_3x",
            "backup" => "backup",
            "structure_only" => "structure_only",
            "off" => "off",
            _ if self.cloud_sync_opt_in => "structure_only",
            _ => "off",
        }
    }

    pub fn effective_mode_for_path(&self, rel_path: &str) -> &'static str {
        let clean = rel_path.trim().trim_start_matches('/');
        if let Some(exact) = self.file_rules.get(clean) {
            return normalize_rule_mode(exact);
        }
        // Check longest matching parent directory override
        let mut best_len = 0usize;
        let mut best_mode: Option<&'static str> = None;
        for (rule_path, mode) in &self.file_rules {
            let rp = rule_path.trim().trim_matches('/');
            if rp.is_empty() {
                continue;
            }
            if clean.starts_with(rp)
                && clean.as_bytes().get(rp.len()) == Some(&b'/')
                && rp.len() > best_len
            {
                best_len = rp.len();
                best_mode = Some(normalize_rule_mode(mode));
            }
        }
        best_mode.unwrap_or_else(|| self.normalized_drive_mode())
    }
}

pub fn normalize_rule_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "backup_3x" => "backup_3x",
        "backup" => "backup",
        "structure_only" => "structure_only",
        _ => "off",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveFileEntryDto {
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub extension: String,
    pub blake3: Option<String>,
    pub explicit_rule: Option<String>,
    pub effective_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveStructureEntryDto {
    pub rel_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub blake3: Option<String>,
    pub sync_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveSummaryDto {
    pub id: String,
    pub hardware_fingerprint: String,
    pub fingerprint_confidence: String,
    pub generic_bridge_warning: bool,
    pub volume_uuid: String,
    pub manufacturer: String,
    pub model: String,
    pub serial_masked: String,
    pub bus_type: String,
    pub is_removable: bool,
    pub label: String,
    pub last_mount_path: String,
    pub fs_type: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub folder_count: usize,
    pub file_count: usize,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub last_device_name: String,
    pub last_user_sub: String,
    pub last_user_label: String,
    pub is_online: bool,
    pub cloud_sync_opt_in: bool,
    pub share_policy: DriveSharePolicy,
    pub last_scan_ms: u64,
    pub last_bitrot_count: usize,
    pub wiped_alert_count: usize,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub physical_location: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateDriveMetadataRequest {
    pub custom_name: Option<String>,
    pub color: Option<String>,
    pub description: Option<String>,
    pub physical_location: Option<String>,
    pub group_name: Option<String>,
    pub owner_contact_id: Option<String>,
    pub owner_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveSightingDto {
    pub id: String,
    pub drive_id: String,
    pub device_name: String,
    pub os: String,
    pub user_sub: String,
    pub user_label: String,
    pub mount_path: String,
    pub seen_at_ms: u64,
    pub was_wiped_or_reformatted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveSnapshotDto {
    pub id: String,
    pub drive_id: String,
    pub device_name: String,
    pub user_sub: String,
    pub scanned_at_ms: u64,
    pub file_count: usize,
    pub folder_count: usize,
    pub total_bytes: u64,
    pub added_count: usize,
    pub modified_count: usize,
    pub deleted_count: usize,
    pub renamed_count: usize,
    pub bitrot_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveChangeEventDto {
    pub id: String,
    pub snapshot_id: String,
    pub drive_id: String,
    pub event_type: String, // "added" | "modified" | "deleted" | "renamed" | "bitrot"
    pub rel_path: String,
    pub old_rel_path: String,
    pub size: u64,
    pub old_blake3: String,
    pub new_blake3: String,
    pub detected_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargestFileDto {
    pub name: String,
    pub rel_path: String,
    pub size: u64,
    pub modified_ms: u64,
    pub extension: String,
    pub blake3: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargestFolderDto {
    pub folder_path: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileTypeStatDto {
    pub category: String,
    pub file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveDetailDto {
    pub summary: DriveSummaryDto,
    pub largest_files: Vec<LargestFileDto>,
    pub largest_folders: Vec<LargestFolderDto>,
    pub type_breakdown: Vec<FileTypeStatDto>,
    pub sightings: Vec<DriveSightingDto>,
    pub snapshots: Vec<DriveSnapshotDto>,
    pub change_events: Vec<DriveChangeEventDto>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DriveScanRequest {
    pub drive_id: Option<String>,
    pub mount_path: Option<String>,
    pub label: Option<String>,
    #[serde(default)]
    pub force_rehash: bool,
    #[serde(default)]
    pub write_marker: bool,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub user_sub: String,
    #[serde(default)]
    pub user_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveScanResultDto {
    pub summary: DriveSummaryDto,
    pub snapshot: DriveSnapshotDto,
    pub hashed_files: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DriveScanStageStatus {
    pub status: String, // "pending" | "running" | "completed" | "failed"
    pub detail: String,
    pub elapsed_ms: u64,
    #[serde(default)]
    pub files_seen: usize,
    #[serde(default)]
    pub folders_seen: usize,
    #[serde(default)]
    pub bytes_seen: u64,
    #[serde(default)]
    pub current_path: String,
    #[serde(default)]
    pub hashed_files: usize,
    #[serde(default)]
    pub skipped_unchanged: usize,
    #[serde(default)]
    pub bitrot_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveScanProgressDto {
    pub scan_id: String,
    pub drive_id: String,
    pub label: String,
    pub mount_path: String,
    pub force_rehash: bool,
    pub status: String, // "running" | "completed" | "failed"
    pub started_at_ms: u64,
    pub finished_at_ms: Option<u64>,
    pub error: Option<String>,
    pub stage_hardware: DriveScanStageStatus,
    pub stage_tree: DriveScanStageStatus,
    pub stage_hash: DriveScanStageStatus,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateDriveSharingRequest {
    pub share_policy: DriveSharePolicy,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudInventoryStatusDto {
    pub free_quota_bytes: u64,
    pub estimated_bundle_bytes: u64,
    pub opted_in_drive_count: usize,
    pub total_drive_count: usize,
    pub exported_bundle_path: String,
    pub last_exported_ms: u64,
    pub within_free_quota: bool,
    pub credit_ledger_url: String,
    pub portal_url: String,
}

pub fn mask_serial(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return "—".to_string();
    }
    let chars: Vec<char> = t.chars().collect();
    if chars.len() <= 4 {
        return "••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••{tail}")
}

fn is_generic_serial(s: &str) -> bool {
    let low = s.trim().to_ascii_lowercase();
    if low.len() < 4 {
        return true;
    }
    let uniq: HashSet<char> = low.chars().collect();
    if uniq.len() <= 2 && low.chars().all(|c| c == '0' || c == 'f' || c == '1' || c == '-') {
        return true;
    }
    matches!(
        low.as_str(),
        "000000000000"
            | "1234567890"
            | "none"
            | "n/a"
            | "default_string"
            | "to be filled by o.e.m."
            | "generic"
            | "unknown"
    )
}

pub fn compute_hardware_fingerprint(
    manufacturer: &str,
    model: &str,
    serial_or_wwn: &str,
    volume_uuid: &str,
    total_bytes: u64,
    label: &str,
) -> (String, String, bool) {
    let serial_clean = serial_or_wwn.trim();
    if !serial_clean.is_empty() && !is_generic_serial(serial_clean) {
        let input = format!(
            "sp-hw-v1|{}|{}|{}|{}",
            manufacturer.trim().to_ascii_lowercase(),
            model.trim().to_ascii_lowercase(),
            serial_clean.to_ascii_lowercase(),
            total_bytes
        );
        let digest = blake3::hash(input.as_bytes()).to_hex().to_string();
        return (digest, "hardware_serial".to_string(), false);
    }

    let uuid_clean = if !volume_uuid.trim().is_empty() {
        volume_uuid.trim().to_ascii_lowercase()
    } else {
        label.trim().to_ascii_lowercase()
    };
    let fallback_input = format!("sp-vol-v1|{}|{}", uuid_clean, total_bytes);
    let digest = blake3::hash(fallback_input.as_bytes()).to_hex().to_string();
    (digest, "volume_uuid_fallback".to_string(), true)
}

#[derive(Default, Clone)]
struct HardwareProbeMeta {
    manufacturer: String,
    model: String,
    serial_raw: String,
    volume_uuid: String,
    bus_type: String,
    physical_size: u64,
}

#[cfg(target_os = "macos")]
fn probe_macos_drive(mount_path: &str) -> HardwareProbeMeta {
    use std::process::Command;
    let mut meta = HardwareProbeMeta::default();
    let Ok(out) = Command::new("diskutil")
        .args(["info", "-plist", mount_path])
        .output()
    else {
        return meta;
    };
    if !out.status.success() {
        return meta;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let plist_str = |key: &str| -> String {
        let needle = format!("<key>{key}</key>");
        let Some(idx) = text.find(&needle) else {
            return String::new();
        };
        let rest = &text[idx + needle.len()..];
        if let Some(s) = rest.find("<string>")
            && let Some(e) = rest[s + 8..].find("</string>")
        {
            return rest[s + 8..s + 8 + e].trim().to_string();
        }
        String::new()
    };
    let plist_int = |key: &str| -> u64 {
        let needle = format!("<key>{key}</key>");
        let Some(idx) = text.find(&needle) else {
            return 0;
        };
        let rest = &text[idx + needle.len()..];
        if let Some(s) = rest.find("<integer>")
            && let Some(e) = rest[s + 9..].find("</integer>")
        {
            return rest[s + 9..s + 9 + e].trim().parse::<u64>().unwrap_or(0);
        }
        0
    };

    meta.model = plist_str("MediaName");
    meta.bus_type = plist_str("BusProtocol");
    meta.volume_uuid = plist_str("VolumeUUID");
    let disk_uuid = plist_str("DiskUUID");
    let vendor = plist_str("DeviceVendor");
    meta.manufacturer = if !vendor.is_empty() {
        vendor
    } else if meta.model.to_ascii_uppercase().contains("APPLE") {
        "Apple".to_string()
    } else {
        meta.bus_type.clone()
    };
    meta.physical_size = plist_int("TotalSize");

    // Try system_profiler SPNVMeDataType / SPUSBDataType or DiskUUID as physical hardware anchor
    let bsd_node = plist_str("ParentWholeDisk");
    if !bsd_node.is_empty()
        && let Ok(io_out) = Command::new("ioreg")
            .args(["-r", "-c", "IOBlockStorageDevice", "-l"])
            .output()
        && io_out.status.success()
    {
        let io_txt = String::from_utf8_lossy(&io_out.stdout);
        for line in io_txt.lines() {
            if (line.contains("\"Serial Number\"") || line.contains("\"UUID\""))
                && let Some((_, rhs)) = line.split_once('=')
            {
                let cleaned = rhs.trim().trim_matches('"').trim().to_string();
                if !cleaned.is_empty() && !is_generic_serial(&cleaned) && meta.serial_raw.is_empty()
                {
                    meta.serial_raw = cleaned;
                }
            }
        }
    }
    if meta.serial_raw.is_empty() && !disk_uuid.is_empty() {
        meta.serial_raw = disk_uuid;
    }
    meta
}

#[cfg(target_os = "windows")]
fn probe_windows_drives_map() -> std::collections::HashMap<String, HardwareProbeMeta> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    type ProbeCache = Mutex<Option<(Instant, std::collections::HashMap<String, HardwareProbeMeta>)>>;
    static WIN_DRIVE_CACHE: OnceLock<ProbeCache> = OnceLock::new();
    let cache = WIN_DRIVE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock()
        && let Some((ts, cached)) = guard.as_ref()
        && ts.elapsed() < Duration::from_secs(60)
    {
        return cached.clone();
    }

    let mut map = std::collections::HashMap::new();
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$parts = Get-Partition | Where-Object { $_.DriveLetter }
$pd = Get-PhysicalDisk
$rows = foreach ($p in $parts) {
  $disk = Get-Disk -Number $p.DiskNumber
  $phys = $pd | Where-Object { $_.DeviceId -eq "$($p.DiskNumber)" -or ($disk.UniqueId -and $_.UniqueId -eq $disk.UniqueId) } | Select-Object -First 1
  [PSCustomObject]@{
    letter = "$($p.DriveLetter):"
    manufacturer = if ($phys.Manufacturer) { $phys.Manufacturer } elseif ($disk.Manufacturer) { $disk.Manufacturer } else { "" }
    model = if ($phys.Model) { $phys.Model } elseif ($disk.Model) { $disk.Model } else { $phys.FriendlyName }
    serial = if ($phys.SerialNumber) { $phys.SerialNumber } else { $disk.SerialNumber }
    unique_id = if ($phys.UniqueId) { $phys.UniqueId } else { $disk.UniqueId }
    bus_type = "$($disk.BusType)"
    size = [uint64]$disk.Size
  }
}
$rows | ConvertTo-Json -Compress
"#;
    let Ok(out) = Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            script,
        ])
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return map;
    };
    if !out.status.success() {
        return map;
    }
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw.is_empty() {
        return map;
    }
    let val: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return map,
    };
    let arr = match val {
        serde_json::Value::Array(a) => a,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => Vec::new(),
    };
    for item in arr {
        let letter = item
            .get("letter")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_uppercase();
        if letter.is_empty() {
            continue;
        }
        let serial = item
            .get("serial")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let uid = item
            .get("unique_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        map.insert(
            letter,
            HardwareProbeMeta {
                manufacturer: item
                    .get("manufacturer")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                model: item
                    .get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                serial_raw: if !serial.is_empty() { serial } else { uid },
                volume_uuid: String::new(),
                bus_type: item
                    .get("bus_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                physical_size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
            },
        );
    }
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), map.clone()));
    }
    map
}

#[cfg(target_os = "linux")]
fn probe_linux_drives_map() -> std::collections::HashMap<String, HardwareProbeMeta> {
    use std::process::Command;
    let mut map = std::collections::HashMap::new();
    let Ok(out) = Command::new("lsblk")
        .args([
            "-J",
            "-b",
            "-o",
            "NAME,MOUNTPOINT,MODEL,VENDOR,SERIAL,WWN,UUID,SIZE,TRAN",
        ])
        .output()
    else {
        return map;
    };
    if !out.status.success() {
        return map;
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return map;
    };
    fn collect_nodes(
        nodes: &[serde_json::Value],
        parent_meta: &HardwareProbeMeta,
        map: &mut std::collections::HashMap<String, HardwareProbeMeta>,
    ) {
        for n in nodes {
            let vendor = n.get("vendor").and_then(|v| v.as_str()).unwrap_or("").trim();
            let model = n.get("model").and_then(|v| v.as_str()).unwrap_or("").trim();
            let serial = n.get("serial").and_then(|v| v.as_str()).unwrap_or("").trim();
            let wwn = n.get("wwn").and_then(|v| v.as_str()).unwrap_or("").trim();
            let uuid = n.get("uuid").and_then(|v| v.as_str()).unwrap_or("").trim();
            let tran = n.get("tran").and_then(|v| v.as_str()).unwrap_or("").trim();
            let size = n.get("size").and_then(|v| v.as_u64()).unwrap_or(0);

            let mut cur = parent_meta.clone();
            if !vendor.is_empty() {
                cur.manufacturer = vendor.to_string();
            }
            if !model.is_empty() {
                cur.model = model.to_string();
            }
            if !serial.is_empty() {
                cur.serial_raw = serial.to_string();
            } else if !wwn.is_empty() && cur.serial_raw.is_empty() {
                cur.serial_raw = wwn.to_string();
            }
            if !uuid.is_empty() {
                cur.volume_uuid = uuid.to_string();
            }
            if !tran.is_empty() {
                cur.bus_type = tran.to_ascii_uppercase();
            }
            if size > 0 {
                cur.physical_size = size;
            }
            if let Some(mp) = n.get("mountpoint").and_then(|v| v.as_str())
                && !mp.is_empty()
            {
                map.insert(mp.to_string(), cur.clone());
            }
            if let Some(children) = n.get("children").and_then(|v| v.as_array()) {
                collect_nodes(children, &cur, map);
            }
        }
    }
    if let Some(arr) = val.get("blockdevices").and_then(|v| v.as_array()) {
        collect_nodes(arr, &HardwareProbeMeta::default(), &mut map);
    }
    map
}

pub fn detect_hardware_drives() -> Vec<DetectedHardwareDrive> {
    let disks = Disks::new_with_refreshed_list();
    let mut out = Vec::new();

    #[cfg(target_os = "android")]
    {
        let (storage_total, storage_avail) = disks
            .iter()
            .find(|d| {
                let mp = d.mount_point().to_string_lossy();
                mp == "/storage/emulated/0" || mp == "/storage/emulated" || mp == "/data"
            })
            .or_else(|| disks.iter().max_by_key(|d| d.total_space()))
            .map(|d| (d.total_space(), d.available_space()))
            .unwrap_or((0, 0));

        let internal_mount = if std::path::Path::new("/storage/emulated/0").exists() {
            "/storage/emulated/0".to_string()
        } else {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("FILEPASS_MOBILE_HOME"))
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "/storage/emulated/0".to_string())
        };
        let (hw_fp, conf, warn) = compute_hardware_fingerprint(
            "Android",
            "Belső tárhely",
            "",
            &internal_mount,
            storage_total,
            "Belső tárhely",
        );
        out.push(DetectedHardwareDrive {
            hardware_fingerprint: hw_fp,
            fingerprint_confidence: conf,
            generic_bridge_warning: warn,
            volume_uuid: "android-internal".to_string(),
            manufacturer: "Android".to_string(),
            model: "Belső tárhely".to_string(),
            serial_masked: "—".to_string(),
            bus_type: "UFS/eMMC".to_string(),
            is_removable: false,
            label: "Belső tárhely".to_string(),
            mount_path: internal_mount,
            fs_type: "f2fs".to_string(),
            total_bytes: storage_total,
            available_bytes: storage_avail,
        });

        for ev in filepass_core::discover_android_external_volumes() {
            let matching_disk = disks
                .iter()
                .find(|d| d.mount_point() == std::path::Path::new(&ev.mount_path));
            let total_bytes = if ev.total_bytes > 0 {
                ev.total_bytes
            } else {
                matching_disk.map(|d| d.total_space()).unwrap_or(0)
            };
            let available_bytes = if ev.available_bytes > 0 {
                ev.available_bytes
            } else {
                matching_disk.map(|d| d.available_space()).unwrap_or(0)
            };
            let (fp, c, w) = compute_hardware_fingerprint(
                "USB / OTG",
                &ev.label,
                &ev.uuid,
                &ev.uuid,
                total_bytes,
                &ev.label,
            );
            out.push(DetectedHardwareDrive {
                hardware_fingerprint: fp,
                fingerprint_confidence: c,
                generic_bridge_warning: w,
                volume_uuid: ev.uuid.clone(),
                manufacturer: "Külső tárhely".to_string(),
                model: ev.label.clone(),
                serial_masked: mask_serial(&ev.uuid),
                bus_type: "USB / SD".to_string(),
                is_removable: true,
                label: ev.label,
                mount_path: ev.mount_path,
                fs_type: "exfat/vfat".to_string(),
                total_bytes,
                available_bytes,
            });
        }
        return out;
    }

    #[cfg(not(target_os = "android"))]
    {
        let mut seen_mounts = HashSet::new();

        #[cfg(target_os = "windows")]
        let win_map = probe_windows_drives_map();
        #[cfg(target_os = "linux")]
        let lin_map = probe_linux_drives_map();

        for disk in disks.iter() {
            let mount = disk.mount_point().to_string_lossy().to_string();
            if mount.is_empty() || !seen_mounts.insert(mount.clone()) {
                continue;
            }
            #[cfg(target_os = "macos")]
            if mount.starts_with("/System/Volumes/") {
                continue;
            }
            #[cfg(target_os = "linux")]
            if mount.starts_with("/snap/")
                || mount.starts_with("/var/snap")
                || mount.starts_with("/sys")
                || mount.starts_with("/proc")
                || mount.starts_with("/boot")
                || mount.starts_with("/run/credentials")
            {
                continue;
            }

            let disk_name = disk.name().to_string_lossy().trim().to_string();
            let fs_type = disk.file_system().to_string_lossy().trim().to_string();
            let total_bytes = disk.total_space();
            let available_bytes = disk.available_space();

            #[cfg(target_os = "macos")]
            let probe = probe_macos_drive(&mount);
            #[cfg(target_os = "windows")]
            let probe = {
                let key = mount.chars().take(2).collect::<String>().to_ascii_uppercase();
                win_map.get(&key).cloned().unwrap_or_default()
            };
            #[cfg(target_os = "linux")]
            let probe = lin_map.get(&mount).cloned().unwrap_or_default();
            #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
            let probe = HardwareProbeMeta::default();

            let bus_upper = probe.bus_type.to_ascii_uppercase();
            let is_removable = disk.is_removable()
                || mount.starts_with("/Volumes/")
                || mount.starts_with("/media/")
                || mount.starts_with("/run/media/")
                || matches!(bus_upper.as_str(), "USB" | "SD" | "MMC");

            let label = if !disk_name.is_empty() {
                disk_name.clone()
            } else if mount == "/" {
                "Rendszerlemez (/)".to_string()
            } else {
                Path::new(&mount)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&mount)
                    .to_string()
            };

            let manufacturer = if !probe.manufacturer.is_empty() {
                probe.manufacturer
            } else {
                "Ismeretlen gyártó".to_string()
            };
            let model = if !probe.model.is_empty() {
                probe.model
            } else {
                label.clone()
            };
            let bus_type = if !probe.bus_type.is_empty() {
                probe.bus_type
            } else if is_removable {
                "USB".to_string()
            } else {
                "Internal".to_string()
            };
            let phys_size = if probe.physical_size > 0 {
                probe.physical_size
            } else {
                total_bytes
            };
            let (hw_fp, confidence, bridge_warn) = compute_hardware_fingerprint(
                &manufacturer,
                &model,
                &probe.serial_raw,
                &probe.volume_uuid,
                phys_size,
                &label,
            );

            out.push(DetectedHardwareDrive {
                hardware_fingerprint: hw_fp,
                fingerprint_confidence: confidence,
                generic_bridge_warning: bridge_warn,
                volume_uuid: probe.volume_uuid,
                manufacturer,
                model,
                serial_masked: mask_serial(&probe.serial_raw),
                bus_type,
                is_removable,
                label,
                mount_path: mount,
                fs_type,
                total_bytes,
                available_bytes,
            });
        }

        // macOS fallback for external volumes under /Volumes missed by sysinfo
        #[cfg(target_os = "macos")]
        if let Ok(rd) = std::fs::read_dir("/Volumes") {
            for entry in rd.flatten() {
                let p = entry.path();
                let mount = p.to_string_lossy().to_string();
                if seen_mounts.contains(&mount) {
                    continue;
                }
                if std::fs::read_link(&p).is_ok_and(|t| t == Path::new("/")) {
                    continue;
                }
                if !entry.file_type().is_ok_and(|ft| ft.is_dir()) {
                    continue;
                }
                seen_mounts.insert(mount.clone());
                let label = entry.file_name().to_string_lossy().to_string();
                let probe = probe_macos_drive(&mount);
                let phys_size = probe.physical_size;
                let manufacturer = if !probe.manufacturer.is_empty() {
                    probe.manufacturer
                } else {
                    "Külső gyártó".to_string()
                };
                let model = if !probe.model.is_empty() {
                    probe.model
                } else {
                    label.clone()
                };
                let bus_type = if !probe.bus_type.is_empty() {
                    probe.bus_type
                } else {
                    "USB".to_string()
                };
                let (hw_fp, confidence, bridge_warn) = compute_hardware_fingerprint(
                    &manufacturer,
                    &model,
                    &probe.serial_raw,
                    &probe.volume_uuid,
                    phys_size,
                    &label,
                );
                out.push(DetectedHardwareDrive {
                    hardware_fingerprint: hw_fp,
                    fingerprint_confidence: confidence,
                    generic_bridge_warning: bridge_warn,
                    volume_uuid: probe.volume_uuid,
                    manufacturer,
                    model,
                    serial_masked: mask_serial(&probe.serial_raw),
                    bus_type,
                    is_removable: true,
                    label,
                    mount_path: mount,
                    fs_type: "external".to_string(),
                    total_bytes: phys_size,
                    available_bytes: 0,
                });
            }
        }

        out
    }
}

pub fn categorize_extension(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "raw" | "cr2" | "cr3" | "nef"
        | "arw" | "dng" | "svg" | "tiff" | "bmp" => "Képek / Fotók",
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" | "prores" | "mxf" => "Videók",
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "aiff" => "Hang / Zene",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "md" | "txt" | "csv"
        | "rtf" | "pages" | "numbers" => "Dokumentumok",
        "zip" | "tar" | "gz" | "7z" | "rar" | "dmg" | "iso" | "apk" | "exe" | "deb" => {
            "Archívumok & Telepítők"
        }
        "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "kt" | "c" | "cpp"
        | "json" | "yaml" | "yml" | "toml" | "sql" | "html" | "css" | "sh" => "Kód & Adat",
        _ => "Egyéb",
    }
}
