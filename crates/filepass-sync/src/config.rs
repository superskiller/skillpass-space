use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use iroh::{Endpoint, RelayMode, SecretKey, endpoint::presets};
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkSovereigntyMode {
    #[default]
    Standard,
    LocalOnly,
    EuCosmos,
    CustomSelfHosted,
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
            "" | "standard" | "default" => Ok(Self::Standard),
            "local_only" | "local" | "lan_only" | "offline" => Ok(Self::LocalOnly),
            "eu_cosmos" | "cosmos" | "eu" => Ok(Self::EuCosmos),
            "custom_self_hosted" | "custom" | "self_hosted" => Ok(Self::CustomSelfHosted),
            other => bail!(
                "Invalid network sovereignty mode '{other}' (expected 'standard', 'local_only', 'eu_cosmos', or 'custom_self_hosted')"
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

pub async fn bind_sovereign_endpoint(
    secret_key: SecretKey,
    alpns: Vec<Vec<u8>>,
    mode: NetworkSovereigntyMode,
    custom_relay_url: Option<&str>,
) -> Result<Endpoint> {
    match mode {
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
        NetworkSovereigntyMode::EuCosmos => {
            let relay_url: iroh::RelayUrl = EU_COSMOS_RELAY_URL
                .parse()
                .context("Invalid EU_COSMOS_RELAY_URL")?;
            Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::custom([relay_url]))
                .secret_key(secret_key)
                .alpns(alpns)
                .bind()
                .await
                .context("Failed to bind iroh P2P endpoint (eu_cosmos mode)")
        }
        NetworkSovereigntyMode::CustomSelfHosted => {
            let raw = custom_relay_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(EU_COSMOS_RELAY_URL);
            let relay_url: iroh::RelayUrl = raw
                .parse()
                .with_context(|| format!("Invalid custom relay URL '{raw}'"))?;
            Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::custom([relay_url]))
                .secret_key(secret_key)
                .alpns(alpns)
                .bind()
                .await
                .context("Failed to bind iroh P2P endpoint (custom_self_hosted mode)")
        }
    }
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
        let network_mode = get("FILEPASS_NETWORK_MODE")
            .or_else(|| get("SKILLPASS_NETWORK_MODE"))
            .and_then(|v| NetworkSovereigntyMode::parse(&v).ok())
            .unwrap_or_default();
        let custom_relay_url = get("FILEPASS_CUSTOM_RELAY_URL")
            .or_else(|| get("SKILLPASS_CUSTOM_RELAY_URL"));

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
        let cfg = Config {
            key,
            normalized_key,
            role: Role::Host,
            sync_dir: default_sync_dir()?,
            device_name: default_device_name(),
            sync_interval_secs: 15,
            auth_mode: AuthMode::PreSharedKey { key: String::new() },
            update_repo: DEFAULT_UPDATE_REPO.to_string(),
            network_mode: NetworkSovereigntyMode::from_env(),
            custom_relay_url: custom_relay_from_env(),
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
            network_mode: NetworkSovereigntyMode::Standard,
            custom_relay_url: None,
        }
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
        let ep = bind_sovereign_endpoint(
            sk,
            vec![b"skillpass/test/1".to_vec()],
            NetworkSovereigntyMode::LocalOnly,
            None,
        )
        .await
        .unwrap();
        ep.close().await;
    }
}
