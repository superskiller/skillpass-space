use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use iroh::{
    Endpoint, RelayMode, SecretKey,
    address_lookup::{DnsAddressLookup, PkarrPublisher, PkarrResolver},
    endpoint::presets,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::auth::{
    AuthMode, derive_host_endpoint_id, derive_host_secret_key, format_key, generate_sync_key,
    normalize_key,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Host,
    Peer,
}

impl Role {
    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Host => "host",
            Role::Peer => "peer",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "host" => Ok(Role::Host),
            "peer" => Ok(Role::Peer),
            other => bail!("Invalid FILEPASS_ROLE '{other}' (expected 'host' or 'peer')"),
        }
    }
}

pub const DEFAULT_UPDATE_REPO: &str = "superskiller/skillpass-space";
pub const EU_COSMOS_RELAY_URL: &str = "https://relay.skillpass.space";
pub const EU_COSMOS_PKARR_URL: &str = "https://pkarr.skillpass.space/pkarr";
pub const EU_COSMOS_DNS_ORIGIN: &str = "dns.skillpass.space";
pub const EU_COSMOS_ICE_API_URL: &str = "https://app.skillpass.space/api/v1/ice-servers";
pub const EU_COSMOS_STUN_URL: &str = "stun:turn.skillpass.space:3478";
pub const EU_COSMOS_SIGNAL_WS_URL: &str = "wss://signal.skillpass.space/call";
pub const EU_COSMOS_REGISTRY_URL: &str = "https://registry.skillpass.space/index.json";
pub const EU_COSMOS_UPDATES_URL: &str = "https://updates.skillpass.space/releases.json";
pub const EU_COSMOS_MODELS_BASE_URL: &str = "https://models.skillpass.space";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkSovereigntyMode {
    #[default]
    EuCosmos,
    CustomSelfHosted,
    LocalOnly,
    Standard,
}

impl NetworkSovereigntyMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            NetworkSovereigntyMode::Standard => "standard",
            NetworkSovereigntyMode::LocalOnly => "local_only",
            NetworkSovereigntyMode::EuCosmos => "eu_cosmos",
            NetworkSovereigntyMode::CustomSelfHosted => "custom_self_hosted",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "default" | "eu_cosmos" | "cosmos" | "eu" | "sovereign" => Ok(Self::EuCosmos),
            "standard" | "bigtech" | "open" | "n0" => Ok(Self::Standard),
            "local_only" | "local" | "lan_only" | "offline" => Ok(Self::LocalOnly),
            "custom_self_hosted" | "custom" | "self_hosted" | "byo" => Ok(Self::CustomSelfHosted),
            other => bail!(
                "Invalid network sovereignty mode '{other}' (expected 'eu_cosmos', 'custom_self_hosted', 'local_only', or 'standard')"
            ),
        }
    }

    pub fn from_env() -> Self {
        std::env::var("FILEPASS_NETWORK_MODE")
            .or_else(|_| std::env::var("SKILLPASS_NETWORK_MODE"))
            .ok()
            .and_then(|v| Self::parse(&v).ok())
            .unwrap_or_default()
    }
}

pub fn custom_relay_from_env() -> Option<String> {
    std::env::var("FILEPASS_CUSTOM_RELAY_URL")
        .or_else(|_| std::env::var("SKILLPASS_CUSTOM_RELAY_URL"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct NetworkSovereigntyProfile {
    #[serde(default)]
    pub mode: NetworkSovereigntyMode,
    #[serde(default)]
    pub relay_url: Option<String>,
    #[serde(default)]
    pub pkarr_url: Option<String>,
    #[serde(default)]
    pub dns_origin: Option<String>,
    #[serde(default)]
    pub ice_api_url: Option<String>,
    #[serde(default)]
    pub stun_url: Option<String>,
    #[serde(default)]
    pub turn_url: Option<String>,
    #[serde(default)]
    pub signal_ws_url: Option<String>,
    #[serde(default)]
    pub registry_url: Option<String>,
    #[serde(default)]
    pub updates_url: Option<String>,
    #[serde(default)]
    pub models_base_url: Option<String>,
    #[serde(default)]
    pub mesh_hub_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StaticVpnPeer {
    pub node_id: String,
    pub addrs: Vec<String>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub is_hub: bool,
    #[serde(default)]
    pub added_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EffectiveSovereigntyEndpoints {
    pub mode: NetworkSovereigntyMode,
    pub relay_url: String,
    pub pkarr_url: String,
    pub dns_origin: String,
    pub ice_api_url: String,
    pub stun_url: String,
    pub turn_url: Option<String>,
    pub signal_ws_url: String,
    pub registry_url: String,
    pub updates_url: String,
    pub models_base_url: String,
    pub zero_lock_in: bool,
}

fn pick_byo(override_val: &Option<String>, eu_default: &str) -> String {
    match override_val.as_deref().map(str::trim) {
        Some(v) if v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("none") => {
            String::new()
        }
        Some(v) if !v.is_empty() => v.trim_end_matches('/').to_string(),
        _ => eu_default.to_string(),
    }
}

impl NetworkSovereigntyProfile {
    pub fn effective_endpoints(&self) -> EffectiveSovereigntyEndpoints {
        match self.mode {
            NetworkSovereigntyMode::LocalOnly => EffectiveSovereigntyEndpoints {
                mode: self.mode,
                relay_url: String::new(),
                pkarr_url: String::new(),
                dns_origin: String::new(),
                ice_api_url: String::new(),
                stun_url: String::new(),
                turn_url: None,
                signal_ws_url: String::new(),
                registry_url: String::new(),
                updates_url: String::new(),
                models_base_url: String::new(),
                zero_lock_in: true,
            },
            NetworkSovereigntyMode::Standard => EffectiveSovereigntyEndpoints {
                mode: self.mode,
                relay_url: String::new(),
                pkarr_url: String::new(),
                dns_origin: String::new(),
                ice_api_url: String::new(),
                stun_url: "stun:stun.l.google.com:19302".to_string(),
                turn_url: None,
                signal_ws_url: EU_COSMOS_SIGNAL_WS_URL.to_string(),
                registry_url: "https://superskiller.github.io/marketplace-registry/index.json"
                    .to_string(),
                updates_url: format!(
                    "https://api.github.com/repos/{DEFAULT_UPDATE_REPO}/releases?per_page=20"
                ),
                models_base_url: "https://huggingface.co".to_string(),
                zero_lock_in: true,
            },
            NetworkSovereigntyMode::EuCosmos => EffectiveSovereigntyEndpoints {
                mode: self.mode,
                relay_url: EU_COSMOS_RELAY_URL.to_string(),
                pkarr_url: EU_COSMOS_PKARR_URL.to_string(),
                dns_origin: EU_COSMOS_DNS_ORIGIN.to_string(),
                ice_api_url: EU_COSMOS_ICE_API_URL.to_string(),
                stun_url: EU_COSMOS_STUN_URL.to_string(),
                turn_url: None,
                signal_ws_url: EU_COSMOS_SIGNAL_WS_URL.to_string(),
                registry_url: EU_COSMOS_REGISTRY_URL.to_string(),
                updates_url: EU_COSMOS_UPDATES_URL.to_string(),
                models_base_url: EU_COSMOS_MODELS_BASE_URL.to_string(),
                zero_lock_in: true,
            },
            NetworkSovereigntyMode::CustomSelfHosted => {
                let reg = match self.registry_url.as_deref().map(str::trim) {
                    Some(v) if v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("none") => {
                        String::new()
                    }
                    Some(v) if !v.is_empty() => v.to_string(),
                    _ => EU_COSMOS_REGISTRY_URL.to_string(),
                };
                let upd = match self.updates_url.as_deref().map(str::trim) {
                    Some(v) if v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("none") => {
                        String::new()
                    }
                    Some(v) if !v.is_empty() => v.to_string(),
                    _ => EU_COSMOS_UPDATES_URL.to_string(),
                };
                EffectiveSovereigntyEndpoints {
                    mode: self.mode,
                    relay_url: pick_byo(&self.relay_url, EU_COSMOS_RELAY_URL),
                    pkarr_url: pick_byo(&self.pkarr_url, EU_COSMOS_PKARR_URL),
                    dns_origin: pick_byo(&self.dns_origin, EU_COSMOS_DNS_ORIGIN),
                    ice_api_url: pick_byo(&self.ice_api_url, EU_COSMOS_ICE_API_URL),
                    stun_url: pick_byo(&self.stun_url, EU_COSMOS_STUN_URL),
                    turn_url: self
                        .turn_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("off"))
                        .map(ToString::to_string),
                    signal_ws_url: pick_byo(&self.signal_ws_url, EU_COSMOS_SIGNAL_WS_URL),
                    registry_url: reg,
                    updates_url: upd,
                    models_base_url: pick_byo(&self.models_base_url, EU_COSMOS_MODELS_BASE_URL),
                    zero_lock_in: true,
                }
            }
        }
    }
}

pub fn network_sovereignty_path_in_dir(dir: &Path) -> PathBuf {
    dir.join("network_sovereignty.json")
}

pub fn load_network_sovereignty_profile(dir: &Path) -> NetworkSovereigntyProfile {
    let p = network_sovereignty_path_in_dir(dir);
    let mut profile: NetworkSovereigntyProfile = fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if let Ok(env_mode) =
        std::env::var("FILEPASS_NETWORK_MODE").or_else(|_| std::env::var("SKILLPASS_NETWORK_MODE"))
        && let Ok(parsed) = NetworkSovereigntyMode::parse(&env_mode)
    {
        profile.mode = parsed;
    }
    if let Some(relay) = custom_relay_from_env() {
        profile.relay_url = Some(relay);
    }
    profile
}

pub fn save_network_sovereignty_profile(
    dir: &Path,
    profile: &NetworkSovereigntyProfile,
) -> Result<()> {
    fs::create_dir_all(dir)?;
    let p = network_sovereignty_path_in_dir(dir);
    fs::write(p, serde_json::to_string_pretty(profile)?)?;
    Ok(())
}

pub fn static_vpn_peers_path_in_dir(dir: &Path) -> PathBuf {
    dir.join("static_peers.json")
}

pub fn load_static_vpn_peers(dir: &Path) -> Vec<StaticVpnPeer> {
    let p = static_vpn_peers_path_in_dir(dir);
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<StaticVpnPeer>>(&s).ok())
        .unwrap_or_default()
}

pub fn save_static_vpn_peers(dir: &Path, peers: &[StaticVpnPeer]) -> Result<()> {
    fs::create_dir_all(dir)?;
    let p = static_vpn_peers_path_in_dir(dir);
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(peers)?)?;
    fs::rename(&tmp, &p)?;
    Ok(())
}

pub fn parse_sp_peer_uri(raw: &str) -> Result<StaticVpnPeer> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("sp-peer://")
        .context("Érvénytelen sp-peer:// formátum (sp-peer://<node_id>@<ip>:<port> szükséges)")?;
    let (main_part, query_part) = match rest.split_once('?') {
        Some((m, q)) => (m, Some(q)),
        None => (rest, None),
    };
    let (node_raw, addrs_raw) = main_part
        .split_once('@')
        .context("Hiányzó '@' elválasztó a peer azonosító és IP:port között")?;
    let node_id = node_raw.trim();
    node_id
        .parse::<iroh::EndpointId>()
        .with_context(|| format!("Érvénytelen Iroh node_id: '{node_id}'"))?;

    let mut addrs = Vec::new();
    for piece in addrs_raw.split(',') {
        let cand = piece.trim();
        if cand.is_empty() {
            continue;
        }
        let parsed: std::net::SocketAddr = cand
            .parse()
            .with_context(|| format!("Érvénytelen IP:port cím: '{cand}'"))?;
        addrs.push(parsed.to_string());
    }
    if addrs.is_empty() {
        anyhow::bail!("Legalább egy érvényes IP:port cím szükséges az sp-peer:// meghívóban");
    }

    let mut label = String::new();
    let mut is_hub = false;
    if let Some(q) = query_part {
        for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
            if k == "label" {
                label = v.trim().to_string();
            } else if k == "hub" {
                is_hub = matches!(v.trim(), "1" | "true" | "yes");
            }
        }
    }

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(StaticVpnPeer {
        node_id: node_id.to_string(),
        addrs,
        label,
        is_hub,
        added_at_ms: now_ms,
    })
}

pub fn format_sp_peer_uri(
    node_id: &str,
    addrs: &[std::net::SocketAddr],
    label: Option<&str>,
    is_hub: bool,
) -> String {
    let addr_list: Vec<String> = addrs.iter().map(ToString::to_string).collect();
    let mut uri = format!("sp-peer://{}@{}", node_id.trim(), addr_list.join(","));
    let mut qp: Vec<(String, String)> = Vec::new();
    if let Some(lbl) = label.map(str::trim).filter(|s| !s.is_empty()) {
        qp.push(("label".to_string(), lbl.to_string()));
    }
    if is_hub {
        qp.push(("hub".to_string(), "1".to_string()));
    }
    if !qp.is_empty() {
        let encoded = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(qp)
            .finish();
        uri.push('?');
        uri.push_str(&encoded);
    }
    uri
}

pub fn load_active_network_sovereignty_profile() -> NetworkSovereigntyProfile {
    match config_dir() {
        Ok(dir) => load_network_sovereignty_profile(&dir),
        Err(_) => {
            let mut p = NetworkSovereigntyProfile::default();
            p.mode = NetworkSovereigntyMode::from_env();
            if let Some(relay) = custom_relay_from_env() {
                p.relay_url = Some(relay);
            }
            p
        }
    }
}

pub async fn bind_sovereign_endpoint_with_profile(
    secret_key: SecretKey,
    alpns: Vec<Vec<u8>>,
    profile: &NetworkSovereigntyProfile,
) -> Result<Endpoint> {
    let eff = profile.effective_endpoints();
    match eff.mode {
        NetworkSovereigntyMode::Standard => Endpoint::builder(presets::N0)
            .secret_key(secret_key)
            .alpns(alpns)
            .bind()
            .await
            .context("Failed to bind iroh P2P endpoint (standard mode)"),
        NetworkSovereigntyMode::LocalOnly => Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .secret_key(secret_key)
            .alpns(alpns)
            .bind()
            .await
            .context("Failed to bind iroh P2P endpoint (local_only mode)"),
        NetworkSovereigntyMode::EuCosmos | NetworkSovereigntyMode::CustomSelfHosted => {
            let mut builder = Endpoint::builder(presets::Minimal);
            if eff.relay_url.is_empty() {
                builder = builder.relay_mode(RelayMode::Disabled);
            } else {
                let relay_url: iroh::RelayUrl = eff
                    .relay_url
                    .parse()
                    .with_context(|| format!("Invalid sovereign relay URL '{}'", eff.relay_url))?;
                builder = builder.relay_mode(RelayMode::custom([relay_url]));
            }
            if !eff.pkarr_url.is_empty() {
                let pkarr_url = url::Url::parse(&eff.pkarr_url)
                    .with_context(|| format!("Invalid sovereign Pkarr URL '{}'", eff.pkarr_url))?;
                builder = builder
                    .address_lookup(PkarrPublisher::builder(pkarr_url.clone()))
                    .address_lookup(PkarrResolver::builder(pkarr_url));
            }
            if !eff.dns_origin.is_empty() {
                builder = builder.address_lookup(DnsAddressLookup::builder(eff.dns_origin));
            }
            builder
                .secret_key(secret_key)
                .alpns(alpns)
                .bind()
                .await
                .context("Failed to bind iroh P2P endpoint (sovereign mode)")
        }
    }
}

pub async fn bind_sovereign_endpoint(
    secret_key: SecretKey,
    alpns: Vec<Vec<u8>>,
    mode: NetworkSovereigntyMode,
    custom_relay_url: Option<&str>,
) -> Result<Endpoint> {
    let mut profile = load_active_network_sovereignty_profile();
    profile.mode = mode;
    if let Some(relay) = custom_relay_url.map(str::trim).filter(|s| !s.is_empty()) {
        profile.relay_url = Some(relay.to_string());
    }
    bind_sovereign_endpoint_with_profile(secret_key, alpns, &profile).await
}

#[derive(Debug, Clone)]
pub struct Config {
    pub key: String,
    pub normalized_key: String,
    pub role: Role,
    pub sync_dir: PathBuf,
    pub device_name: String,
    pub sync_interval_secs: u64,
    pub auth_mode: AuthMode,
    pub update_repo: String,
    pub network_mode: NetworkSovereigntyMode,
    pub custom_relay_url: Option<String>,
}

pub fn config_dir() -> Result<PathBuf> {
    if let Ok(override_dir) = std::env::var("FILEPASS_CONFIG_DIR")
        && !override_dir.trim().is_empty()
    {
        return Ok(PathBuf::from(override_dir));
    }
    if let Ok(mobile_home) = std::env::var("FILEPASS_MOBILE_HOME")
        && !mobile_home.trim().is_empty()
    {
        return Ok(PathBuf::from(mobile_home).join(".filepass-sync"));
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .context("Could not determine home directory")?;
    Ok(PathBuf::from(home).join(".config").join("filepass"))
}

pub fn default_sync_dir() -> Result<PathBuf> {
    if let Ok(mobile_home) = std::env::var("FILEPASS_MOBILE_HOME")
        && !mobile_home.trim().is_empty()
    {
        return Ok(PathBuf::from(mobile_home).join("FilePass"));
    }
    if let Ok(cfg_dir) = std::env::var("FILEPASS_CONFIG_DIR")
        && !cfg_dir.trim().is_empty()
        && let Some(parent) = PathBuf::from(cfg_dir).parent()
    {
        return Ok(parent.join("SkillPassFiles").join("FilePass"));
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .context("Could not determine home directory")?;
    Ok(PathBuf::from(home).join("FilePass"))
}

pub fn default_device_name() -> String {
    std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::env::var("COMPUTERNAME").ok())
        .or_else(|| {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                std::process::Command::new("hostname")
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                    .ok()
                    .and_then(|o| String::from_utf8(o.stdout).ok())
                    .map(|s| s.trim().to_string())
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new("hostname")
                    .arg("-s")
                    .output()
                    .ok()
                    .and_then(|o| String::from_utf8(o.stdout).ok())
                    .map(|s| s.trim().to_string())
            }
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "filepass-node".to_string())
}

pub fn env_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join(".env"))
}

pub fn state_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("state.json"))
}

pub fn peers_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("peers.json"))
}

pub fn peer_snapshots_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("peer_snapshots.json"))
}

pub fn dashboard_url_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("dashboard_url.txt"))
}

pub fn ui_token_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("ui_token"))
}

pub fn permissions_file_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("permissions.json"))
}

pub fn device_key_path() -> Result<PathBuf> {
    Ok(config_dir()?.join("device.key"))
}

pub fn log_file_path() -> Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return Ok(PathBuf::from(home).join("Library").join("Logs").join("filepass.log"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(base) = std::env::var("LOCALAPPDATA").or_else(|_| std::env::var("USERPROFILE")) {
            return Ok(PathBuf::from(base).join("FilePass").join("filepass.log"));
        }
    }
    Ok(config_dir()?.join("filepass.log"))
}

pub fn append_log_line(msg: &str) {
    use std::io::Write;
    if let Ok(path) = log_file_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
            let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
            let _ = writeln!(f, "[{ts}] {msg}");
        }
    }
}

fn expand_tilde(raw: &str) -> PathBuf {
    if raw == "~"
        && let Ok(home) = std::env::var("HOME")
    {
        return PathBuf::from(home);
    }
    if let Some(rest) = raw.strip_prefix("~/")
        && let Ok(home) = std::env::var("HOME")
    {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(raw)
}

fn parse_env_file(path: &Path) -> Result<HashMap<String, String>> {
    let mut vars = HashMap::new();
    let content = fs::read_to_string(path)
        .with_context(|| format!("Failed to read {}", path.display()))?;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
            vars.insert(k.trim().to_string(), val);
        }
    }
    Ok(vars)
}

impl Config {
    pub fn load() -> Result<Self> {
        let env_path = env_file_path()?;
        let vars = if env_path.exists() {
            parse_env_file(&env_path)?
        } else if std::env::var("FILEPASS_KEY").is_err() {
            bail!(
                "Configuration not found at {}. Run `filepass init` first.",
                env_path.display()
            );
        } else {
            HashMap::new()
        };

        let get = |k: &str| -> Option<String> {
            std::env::var(k)
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| vars.get(k).cloned().filter(|v| !v.trim().is_empty()))
        };

        let raw_key = get("FILEPASS_KEY").context("Missing FILEPASS_KEY in .env")?;
        let normalized_key = normalize_key(&raw_key)?;
        let key = format_key(&normalized_key);

        let role = match get("FILEPASS_ROLE") {
            Some(r) => Role::parse(&r)?,
            None => Role::Peer,
        };

        let sync_dir = match get("FILEPASS_SYNC_DIR") {
            Some(p) => expand_tilde(&p),
            None => default_sync_dir()?,
        };

        let device_name = match get("FILEPASS_DEVICE_NAME") {
            Some(v) if !v.trim().eq_ignore_ascii_case("filepass-node") => v,
            _ => default_device_name(),
        };
        let sync_interval_secs = get("FILEPASS_SYNC_INTERVAL_SECS")
            .unwrap_or_else(|| "15".to_string())
            .parse::<u64>()
            .context("Invalid FILEPASS_SYNC_INTERVAL_SECS")?
            .max(3);

        let auth_mode = match get("FILEPASS_AUTH_MODE").as_deref() {
            Some("skillpass") => AuthMode::SkillPassOAuth {
                issuer: get("SKILLPASS_ISSUER")
                    .unwrap_or_else(|| "https://skillpass.id".to_string()),
                client_id: get("SKILLPASS_CLIENT_ID").unwrap_or_default(),
            },
            _ => AuthMode::PreSharedKey { key: key.clone() },
        };

        let update_repo = get("FILEPASS_UPDATE_REPO")
            .unwrap_or_else(|| DEFAULT_UPDATE_REPO.to_string());
        let active_sov = load_active_network_sovereignty_profile();
        let network_mode = get("FILEPASS_NETWORK_MODE")
            .or_else(|| get("SKILLPASS_NETWORK_MODE"))
            .and_then(|v| NetworkSovereigntyMode::parse(&v).ok())
            .unwrap_or(active_sov.mode);
        let custom_relay_url = get("FILEPASS_CUSTOM_RELAY_URL")
            .or_else(|| get("SKILLPASS_CUSTOM_RELAY_URL"))
            .or(active_sov.relay_url);

        Ok(Self {
            key,
            normalized_key,
            role,
            sync_dir,
            device_name,
            sync_interval_secs,
            auth_mode,
            update_repo,
            network_mode,
            custom_relay_url,
        })
    }

    pub fn save_env(&self) -> Result<PathBuf> {
        let dir = config_dir()?;
        self.save_env_to(&dir)
    }

    pub fn save_env_to(&self, dir: &Path) -> Result<PathBuf> {
        fs::create_dir_all(dir)?;
        let env_path = dir.join(".env");

        let content = format!(
            "# FilePass konfiguráció (P2P titkosított fájlszinkron)\n\
             # Másold át a FILEPASS_KEY értéket a többi gépre is!\n\
             FILEPASS_KEY={}\n\
             FILEPASS_ROLE={}\n\
             FILEPASS_SYNC_DIR={}\n\
             FILEPASS_DEVICE_NAME={}\n\
             FILEPASS_SYNC_INTERVAL_SECS={}\n\
             FILEPASS_AUTH_MODE=psk\n\
             FILEPASS_UPDATE_REPO={}\n\
             \n\
             # Jövőbeli SkillPass.ID OAuth belépéshez fenntartva:\n\
             # SKILLPASS_ISSUER=https://skillpass.id\n\
             # SKILLPASS_CLIENT_ID=\n",
            self.key,
            self.role.as_str(),
            self.sync_dir.display(),
            self.device_name,
            self.sync_interval_secs,
            self.update_repo
        );

        let tmp = env_path.with_extension("env.tmp");
        fs::write(&tmp, content)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, &env_path)?;
        Ok(env_path)
    }

    pub fn load_or_create_device_secret(&self) -> Result<SecretKey> {
        if self.role == Role::Host {
            return Ok(derive_host_secret_key(&self.normalized_key));
        }
        let path = device_key_path()?;
        if path.exists() {
            let hex_str = fs::read_to_string(&path)?.trim().to_string();
            let bytes = hex::decode(&hex_str).context("Invalid device.key hex")?;
            let arr: [u8; 32] = bytes
                .try_into()
                .map_err(|_| anyhow::anyhow!("device.key must be 32 bytes"))?;
            return Ok(SecretKey::from_bytes(&arr));
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut bytes);
        let tmp = path.with_extension("key.tmp");
        fs::write(&tmp, hex::encode(bytes))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, &path)?;
        Ok(SecretKey::from_bytes(&bytes))
    }
}

#[derive(Debug, Default)]
pub struct PeerStore {
    pub peers: BTreeSet<String>,
}

impl PeerStore {
    pub fn load_for_config(cfg: &Config, self_id: &str) -> Result<Self> {
        Self::load_from_path(&peers_file_path()?, cfg, self_id)
    }

    pub fn load_from_path(path: &Path, cfg: &Config, self_id: &str) -> Result<Self> {
        let mut peers = if path.exists() {
            let raw = fs::read_to_string(path)?;
            serde_json::from_str::<BTreeSet<String>>(&raw).unwrap_or_default()
        } else {
            BTreeSet::new()
        };
        let host_id = derive_host_endpoint_id(&cfg.normalized_key).to_string();
        peers.insert(host_id);
        peers.remove(self_id);
        Ok(Self { peers })
    }

    pub fn merge_and_save_to<'a>(
        &mut self,
        path: &Path,
        ids: impl IntoIterator<Item = &'a str>,
        self_id: &str,
    ) -> Result<bool> {
        let mut changed = false;
        for id in ids {
            if !id.is_empty() && id != self_id && self.peers.insert(id.to_string()) {
                changed = true;
            }
        }
        if changed {
            self.save_to_path(path)?;
        }
        Ok(changed)
    }

    pub fn save_to_path(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&self.peers)?)?;
        fs::rename(&tmp, path)?;
        Ok(())
    }
}

/// Applies a new sync key (or generates a fresh one when `raw_key` is `None` or blank),
/// persists `.env` into `dir`, and removes stale peer discovery caches when the key changed.
pub fn apply_new_sync_key_in_dir(
    cfg: &Config,
    raw_key: Option<&str>,
    dir: &Path,
) -> Result<(Config, bool)> {
    let mut next = cfg.clone();
    let trimmed = raw_key.map(str::trim).filter(|s| !s.is_empty());

    if let Some(raw) = trimmed {
        let norm = normalize_key(raw)?;
        next.key = format_key(&norm);
        next.normalized_key = norm;
        next.role = Role::Peer;
    } else {
        let fresh = generate_sync_key();
        let norm = normalize_key(&fresh)?;
        next.key = format_key(&norm);
        next.normalized_key = norm;
        next.role = Role::Host;
    }

    if next.normalized_key == cfg.normalized_key {
        return Ok((next, false));
    }

    if matches!(next.auth_mode, AuthMode::PreSharedKey { .. }) {
        next.auth_mode = AuthMode::PreSharedKey {
            key: next.key.clone(),
        };
    }

    next.save_env_to(dir)?;

    for stale in ["peers.json", "peer_snapshots.json"] {
        if let Err(e) = fs::remove_file(dir.join(stale))
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err(e).with_context(|| format!("Failed to remove stale {stale}"));
        }
    }

    Ok((next, true))
}

/// Applies a new sync key in the active configuration directory.
pub fn apply_new_sync_key(cfg: &Config, raw_key: Option<&str>) -> Result<(Config, bool)> {
    let dir = config_dir()?;
    apply_new_sync_key_in_dir(cfg, raw_key, &dir)
}

/// Loads or creates the persistent 128-bit hex UI auth token at `~/.config/filepass/ui_token`
/// (shared with legacy FilePass v0.5.x for seamless dashboard/bridge compatibility).
pub fn load_or_create_ui_token() -> String {
    if let Ok(path) = ui_token_file_path() {
        if let Ok(existing) = fs::read_to_string(&path) {
            let trimmed = existing.trim().to_string();
            if trimmed.len() >= 16 {
                return trimmed;
            }
        }
        let mut tok_bytes = [0u8; 16];
        rand::rng().fill_bytes(&mut tok_bytes);
        let token = hex::encode(tok_bytes);
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(&path, &token);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
        return token;
    }
    let mut tok_bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut tok_bytes);
    hex::encode(tok_bytes)
}

/// Loads `~/.config/filepass/.env` (or `FILEPASS_KEY`), or auto-initializes a fresh host config.
pub fn ensure_or_auto_init() -> Result<(Config, bool)> {
    let env_path = env_file_path()?;
    if env_path.exists() || std::env::var("FILEPASS_KEY").is_ok() {
        return Ok((Config::load()?, false));
    }

    let key = generate_sync_key();
    let normalized_key = normalize_key(&key)?;
        let active_sov = load_active_network_sovereignty_profile();
        let network_mode = if std::env::var("FILEPASS_NETWORK_MODE")
            .or_else(|_| std::env::var("SKILLPASS_NETWORK_MODE"))
            .is_ok()
        {
            NetworkSovereigntyMode::from_env()
        } else {
            active_sov.mode
        };
        let custom_relay_url = custom_relay_from_env().or(active_sov.relay_url);
        let cfg = Config {
            key,
            normalized_key,
            role: Role::Host,
            sync_dir: default_sync_dir()?,
            device_name: default_device_name(),
            sync_interval_secs: 15,
            auth_mode: AuthMode::PreSharedKey { key: String::new() },
            update_repo: DEFAULT_UPDATE_REPO.to_string(),
            network_mode,
            custom_relay_url,
        };
    cfg.save_env()?;
    fs::create_dir_all(&cfg.sync_dir)?;
    let loaded = Config::load()?;
    Ok((loaded, true))
}

/// Updates editable sync settings in `.env` inside `dir` cleanly.
pub fn apply_sync_settings_in_dir(
    cfg: &Config,
    sync_dir: Option<PathBuf>,
    device_name: Option<String>,
    sync_interval_secs: Option<u64>,
    dir: &Path,
) -> Result<(Config, bool)> {
    let mut next = cfg.clone();
    let mut changed = false;

    if let Some(raw_dir) = sync_dir {
        let raw_str = raw_dir.to_string_lossy();
        let expanded = expand_tilde(raw_str.trim());
        if !expanded.as_os_str().is_empty() && expanded != next.sync_dir {
            fs::create_dir_all(&expanded)
                .with_context(|| format!("Failed to create sync dir {}", expanded.display()))?;
            next.sync_dir = expanded;
            changed = true;
        }
    }

    if let Some(name) = device_name {
        let trimmed = name.trim().to_string();
        if !trimmed.is_empty() && trimmed != next.device_name {
            next.device_name = trimmed;
            changed = true;
        }
    }

    if let Some(secs) = sync_interval_secs {
        let clamped = secs.max(3);
        if clamped != next.sync_interval_secs {
            next.sync_interval_secs = clamped;
            changed = true;
        }
    }

    if changed {
        next.save_env_to(dir)?;
    }

    Ok((next, changed))
}

/// Updates editable sync settings in the active configuration directory.
pub fn apply_sync_settings(
    cfg: &Config,
    sync_dir: Option<PathBuf>,
    device_name: Option<String>,
    sync_interval_secs: Option<u64>,
) -> Result<(Config, bool)> {
    let dir = config_dir()?;
    apply_sync_settings_in_dir(cfg, sync_dir, device_name, sync_interval_secs, &dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_cfg(dir: &Path, key: &str) -> Config {
        let norm = normalize_key(key).unwrap();
        let formatted = format_key(&norm);
        Config {
            key: formatted.clone(),
            normalized_key: norm,
            role: Role::Host,
            sync_dir: dir.join("sync"),
            device_name: "test-device".to_string(),
            sync_interval_secs: 15,
            auth_mode: AuthMode::PreSharedKey { key: formatted },
            update_repo: DEFAULT_UPDATE_REPO.to_string(),
            network_mode: NetworkSovereigntyMode::EuCosmos,
            custom_relay_url: None,
        }
    }

    #[test]
    fn sovereign_profile_defaults_to_eu_cosmos_with_byo_and_standard_opt_in() {
        let def = NetworkSovereigntyProfile::default();
        assert_eq!(def.mode, NetworkSovereigntyMode::EuCosmos);
        let eff = def.effective_endpoints();
        assert_eq!(eff.relay_url, EU_COSMOS_RELAY_URL);
        assert_eq!(eff.pkarr_url, EU_COSMOS_PKARR_URL);
        assert_eq!(eff.dns_origin, EU_COSMOS_DNS_ORIGIN);
        assert_eq!(eff.updates_url, EU_COSMOS_UPDATES_URL);
        assert_eq!(eff.registry_url, EU_COSMOS_REGISTRY_URL);
        assert!(eff.zero_lock_in);

        let byo = NetworkSovereigntyProfile {
            mode: NetworkSovereigntyMode::CustomSelfHosted,
            relay_url: Some("https://relay.corp.internal/".to_string()),
            pkarr_url: Some("https://pkarr.corp.internal/pkarr".to_string()),
            dns_origin: Some("off".to_string()),
            registry_url: Some("https://reg.corp.internal/index.json".to_string()),
            ..Default::default()
        };
        let byo_eff = byo.effective_endpoints();
        assert_eq!(byo_eff.relay_url, "https://relay.corp.internal");
        assert_eq!(byo_eff.pkarr_url, "https://pkarr.corp.internal/pkarr");
        assert_eq!(byo_eff.dns_origin, "");
        assert_eq!(byo_eff.registry_url, "https://reg.corp.internal/index.json");
        assert_eq!(byo_eff.updates_url, EU_COSMOS_UPDATES_URL);

        let dir = std::env::temp_dir().join(format!(
            "filepass_sov_profile_test_{}",
            crate::state::now_unix_ms()
        ));
        save_network_sovereignty_profile(&dir, &byo).unwrap();
        let loaded = load_network_sovereignty_profile(&dir);
        assert_eq!(loaded.mode, NetworkSovereigntyMode::CustomSelfHosted);
        assert_eq!(
            loaded.relay_url.as_deref(),
            Some("https://relay.corp.internal/")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_new_sync_key_writes_env_and_cleans_stale_peers() {
        let dir = std::env::temp_dir().join(format!(
            "filepass_cfg_key_test_{}",
            crate::state::now_unix_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let cfg = test_cfg(&dir, "FP-AAAA-BBBB-CCCC-DDDD-2222");
        cfg.save_env_to(&dir).unwrap();
        fs::write(dir.join("peers.json"), "[\"old_peer\"]").unwrap();
        fs::write(dir.join("peer_snapshots.json"), "{}").unwrap();

        let (next, changed) =
            apply_new_sync_key_in_dir(&cfg, Some("fp-eeee-ffff-gggg-hhhh-3333"), &dir).unwrap();
        assert!(changed);
        assert_eq!(next.key, "FP-EEEE-FFFF-GGGG-HHHH-3333");
        assert_eq!(next.role, Role::Peer);
        assert!(!dir.join("peers.json").exists());
        assert!(!dir.join("peer_snapshots.json").exists());

        let env_text = fs::read_to_string(dir.join(".env")).unwrap();
        assert!(env_text.contains("FILEPASS_KEY=FP-EEEE-FFFF-GGGG-HHHH-3333"));
        assert!(env_text.contains("FILEPASS_ROLE=peer"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_new_sync_key_noop_when_same_key_and_rejects_invalid() {
        let dir = std::env::temp_dir().join(format!(
            "filepass_cfg_noop_test_{}",
            crate::state::now_unix_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let cfg = test_cfg(&dir, "FP-AAAA-BBBB-CCCC-DDDD-2222");
        cfg.save_env_to(&dir).unwrap();
        fs::write(dir.join("peers.json"), "[\"keep_peer\"]").unwrap();

        let (_, changed) =
            apply_new_sync_key_in_dir(&cfg, Some("fp aaaa bbbb cccc dddd 2222"), &dir).unwrap();
        assert!(!changed);
        assert!(dir.join("peers.json").exists());

        assert!(apply_new_sync_key_in_dir(&cfg, Some("INVALID-KEY"), &dir).is_err());

        let (generated, gen_changed) = apply_new_sync_key_in_dir(&cfg, None, &dir).unwrap();
        assert!(gen_changed);
        assert_eq!(generated.role, Role::Host);
        assert!(generated.key.starts_with("FP-"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_device_name_replaces_legacy_filepass_node() {
        let fallback = default_device_name();
        assert!(!fallback.trim().is_empty());
        let chosen = match Some("filepass-node".to_string()) {
            Some(v) if !v.trim().eq_ignore_ascii_case("filepass-node") => v,
            _ => default_device_name(),
        };
        assert_eq!(chosen, fallback);
    }

    #[tokio::test]
    async fn network_sovereignty_mode_parse_and_local_only_bind_work() {
        assert_eq!(
            NetworkSovereigntyMode::parse("").unwrap(),
            NetworkSovereigntyMode::EuCosmos
        );
        assert_eq!(
            NetworkSovereigntyMode::parse("standard").unwrap(),
            NetworkSovereigntyMode::Standard
        );
        assert_eq!(
            NetworkSovereigntyMode::parse("local_only").unwrap(),
            NetworkSovereigntyMode::LocalOnly
        );
        assert_eq!(
            NetworkSovereigntyMode::parse("eu_cosmos").unwrap(),
            NetworkSovereigntyMode::EuCosmos
        );
        assert_eq!(
            NetworkSovereigntyMode::parse("custom_self_hosted").unwrap(),
            NetworkSovereigntyMode::CustomSelfHosted
        );
        assert!(NetworkSovereigntyMode::parse("invalid_mode").is_err());

        let _ = rustls::crypto::ring::default_provider().install_default();
        let sk = SecretKey::from_bytes(&[7u8; 32]);
        let ep = bind_sovereign_endpoint_with_profile(
            sk.clone(),
            vec![b"skillpass/test/1".to_vec()],
            &NetworkSovereigntyProfile {
                mode: NetworkSovereigntyMode::LocalOnly,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        ep.close().await;

        let ep_eu = bind_sovereign_endpoint_with_profile(
            sk,
            vec![b"skillpass/test/1".to_vec()],
            &NetworkSovereigntyProfile::default(),
        )
        .await
        .unwrap();
        ep_eu.close().await;
    }

    #[test]
    fn sp_peer_uri_roundtrip_and_static_peers_persistence() {
        let sk = SecretKey::from_bytes(&[9u8; 32]);
        let node_id = sk.public().to_string();
        let addrs: Vec<std::net::SocketAddr> = vec![
            "10.8.0.12:41920".parse().unwrap(),
            "192.168.1.44:41920".parse().unwrap(),
        ];
        let uri = format_sp_peer_uri(&node_id, &addrs, Some("Iroda Mac Mini"), true);
        assert!(uri.starts_with(&format!("sp-peer://{node_id}@10.8.0.12:41920,192.168.1.44:41920")));
        let parsed = parse_sp_peer_uri(&uri).unwrap();
        assert_eq!(parsed.node_id, node_id);
        assert_eq!(parsed.addrs, vec!["10.8.0.12:41920", "192.168.1.44:41920"]);
        assert_eq!(parsed.label, "Iroda Mac Mini");
        assert!(parsed.is_hub);

        let tmp = std::env::temp_dir().join(format!("sp_static_peers_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        save_static_vpn_peers(&tmp, &[parsed.clone()]).unwrap();
        let loaded = load_static_vpn_peers(&tmp);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].node_id, node_id);
        let _ = fs::remove_dir_all(&tmp);
    }
}
