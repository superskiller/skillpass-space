use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, RwLock, mpsc, watch};
use walkdir::WalkDir;

use crate::config::{
    apply_new_sync_key, apply_sync_settings, ensure_or_auto_init, load_or_create_ui_token,
    permissions_file_path, state_file_path,
};
use crate::engine::{DashboardHandle, EngineCommand, EngineStatus, run_engine};
use crate::permissions::{FolderPermissions, FolderVisibility, normalize_folder_key};
use crate::protocol::TransferProgress;
use crate::state::{
    EntryState, PARTIAL_DIR_NAME, SyncState, TRASH_DIR_NAME, TrashItem, list_trash_items,
    restore_from_trash, safe_join,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPeerDto {
    pub endpoint_id: String,
    pub short_id: String,
    pub device_name: String,
    pub online: bool,
    pub connection_kind: String,
    #[serde(default)]
    pub remote_addr: Option<String>,
    #[serde(default)]
    pub rtt_ms: Option<u64>,
    pub last_seen_ms: u64,
    pub file_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncFileDto {
    pub path: String,
    pub size: u64,
    pub updated_at_ms: u64,
    pub local_only: bool,
    pub synced_peers: usize,
    pub total_peers: usize,
    pub missing_peers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncFolderDto {
    pub name: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub visibility: FolderVisibility,
    pub visible_on_peers: Vec<String>,
    pub only_local: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncDashboardDto {
    pub engine_mode: String,
    #[serde(default)]
    pub bridge_url: Option<String>,
    pub status: EngineStatus,
    pub key: String,
    pub role: String,
    pub device_name: String,
    pub sync_dir: String,
    pub sync_interval_secs: u64,
    pub active_transfer: Option<TransferProgress>,
    pub peers: Vec<SyncPeerDto>,
    pub folders: Vec<SyncFolderDto>,
    pub files: Vec<SyncFileDto>,
    pub trash: Vec<TrashItem>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BridgeDashboardDto {
    status: EngineStatus,
    key: String,
    device_name: String,
    sync_dir: String,
    #[serde(default)]
    active_transfer: Option<TransferProgress>,
    #[serde(default)]
    peers: Vec<SyncPeerDto>,
    #[serde(default)]
    folders: Vec<SyncFolderDto>,
    #[serde(default)]
    files: Vec<SyncFileDto>,
    #[serde(default)]
    trash: Vec<TrashItem>,
}

#[derive(Debug, Deserialize)]
struct BridgeKeySetResp {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    key: String,
    #[serde(default)]
    restarting: bool,
    #[serde(default)]
    error: Option<String>,
}

enum SyncRuntime {
    Disabled,
    BridgedV056 {
        base_url: String,
        token: String,
        cached_sync_dir: Option<PathBuf>,
    },
    Embedded {
        dash: Arc<DashboardHandle>,
        task: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
    },
    Failed {
        error: String,
    },
}

#[derive(Clone)]
pub struct SyncService {
    enable_sync: bool,
    daemon_bound_port: u16,
    runtime: Arc<RwLock<SyncRuntime>>,
}

impl SyncService {
    pub fn disabled() -> Self {
        Self {
            enable_sync: false,
            daemon_bound_port: 0,
            runtime: Arc::new(RwLock::new(SyncRuntime::Disabled)),
        }
    }

    pub async fn start(enable_sync: bool, daemon_bound_port: u16) -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        if !enable_sync {
            return Self::disabled();
        }

        let runtime = Self::init_runtime(daemon_bound_port).await;
        Self {
            enable_sync: true,
            daemon_bound_port,
            runtime: Arc::new(RwLock::new(runtime)),
        }
    }

    async fn init_runtime(daemon_bound_port: u16) -> SyncRuntime {
        if daemon_bound_port != 47831
            && let Some(bridged) = probe_v056_bridge("http://127.0.0.1:47831").await {
                return bridged;
            }

        match start_embedded_engine() {
            Ok((dash, task)) => SyncRuntime::Embedded {
                dash,
                task: Arc::new(Mutex::new(Some(task))),
            },
            Err(e) => {
                let msg = format!("{e:#}");
                tracing::error!("Failed to start embedded P2P sync engine: {msg}");
                SyncRuntime::Failed { error: msg }
            }
        }
    }

    pub async fn reload(&self) -> Result<()> {
        if !self.enable_sync {
            return Ok(());
        }

        let prev = {
            let mut guard = self.runtime.write().await;
            std::mem::replace(&mut *guard, SyncRuntime::Disabled)
        };

        if let SyncRuntime::Embedded { dash, task } = prev {
            let _ = dash.cmd_tx.send(EngineCommand::Shutdown).await;
            if let Some(handle) = task.lock().await.take() {
                let _ = tokio::time::timeout(Duration::from_secs(5), handle).await;
            }
        }

        let next = Self::init_runtime(self.daemon_bound_port).await;
        *self.runtime.write().await = next;
        Ok(())
    }

    pub async fn shutdown(&self) {
        let prev = {
            let mut guard = self.runtime.write().await;
            std::mem::replace(&mut *guard, SyncRuntime::Disabled)
        };
        if let SyncRuntime::Embedded { dash, task } = prev {
            let _ = dash.cmd_tx.send(EngineCommand::Shutdown).await;
            if let Some(handle) = task.lock().await.take() {
                let _ = tokio::time::timeout(Duration::from_secs(3), handle).await;
            }
        }
    }

    pub async fn sync_dir(&self) -> Option<PathBuf> {
        let guard = self.runtime.read().await;
        match &*guard {
            SyncRuntime::Embedded { dash, .. } => Some(dash.cfg.sync_dir.clone()),
            SyncRuntime::BridgedV056 {
                cached_sync_dir, ..
            } => cached_sync_dir.clone(),
            SyncRuntime::Disabled | SyncRuntime::Failed { .. } => None,
        }
    }

    pub async fn mode_label(&self) -> String {
        let guard = self.runtime.read().await;
        match &*guard {
            SyncRuntime::Disabled => "disabled",
            SyncRuntime::BridgedV056 { .. } => "bridged_v056",
            SyncRuntime::Embedded { .. } => "embedded",
            SyncRuntime::Failed { .. } => "failed",
        }
        .to_string()
    }

    pub async fn share_mode_for_local_path(&self, path: &Path) -> Option<String> {
        let dash = {
            let guard = self.runtime.read().await;
            match &*guard {
                SyncRuntime::Embedded { dash, .. } => Arc::clone(dash),
                _ => return None,
            }
        };
        let rel = path.strip_prefix(&dash.cfg.sync_dir).ok()?;
        let norm = normalize_folder_key(&rel.to_string_lossy());
        if norm.is_empty() {
            return None;
        }
        let perms = dash.permissions.read().await;
        let vis = perms.rule_for_path(&norm);
        Some(visibility_mode_str(&vis).to_string())
    }

    /// Batched share-mode enrichment for an entire directory listing.
    /// Acquires `runtime` and `permissions` read locks at most ONCE per directory instead of N times.
    pub async fn share_modes_for_dir(
        &self,
        dir_path: &Path,
        entry_paths: &[String],
    ) -> Vec<Option<String>> {
        if entry_paths.is_empty() {
            return Vec::new();
        }
        let dash = {
            let guard = self.runtime.read().await;
            match &*guard {
                SyncRuntime::Embedded { dash, .. } => Arc::clone(dash),
                _ => return vec![None; entry_paths.len()],
            }
        };
        let inside_sync = dir_path.strip_prefix(&dash.cfg.sync_dir).ok().is_some();
        let is_sync_parent = !inside_sync && dash.cfg.sync_dir.starts_with(dir_path);
        if !inside_sync && !is_sync_parent {
            return vec![None; entry_paths.len()];
        }
        let perms = dash.permissions.read().await;
        entry_paths
            .iter()
            .map(|p| {
                let rel = Path::new(p).strip_prefix(&dash.cfg.sync_dir).ok()?;
                let norm = normalize_folder_key(&rel.to_string_lossy());
                if norm.is_empty() {
                    return None;
                }
                let vis = perms.rule_for_path(&norm);
                Some(visibility_mode_str(&vis).to_string())
            })
            .collect()
    }

    pub async fn dashboard(&self) -> Result<SyncDashboardDto> {
        enum Target {
            Disabled,
            Failed(String),
            Bridged(String, String),
            Embedded(Arc<DashboardHandle>),
        }

        let target = {
            let guard = self.runtime.read().await;
            match &*guard {
                SyncRuntime::Disabled => Target::Disabled,
                SyncRuntime::Failed { error } => Target::Failed(error.clone()),
                SyncRuntime::BridgedV056 {
                    base_url, token, ..
                } => Target::Bridged(base_url.clone(), token.clone()),
                SyncRuntime::Embedded { dash, .. } => Target::Embedded(Arc::clone(dash)),
            }
        };

        match target {
            Target::Disabled => Ok(empty_dashboard("disabled", None, None)),
            Target::Failed(err) => Ok(empty_dashboard("failed", None, Some(err))),
            Target::Bridged(base_url, token) => match fetch_bridged_dashboard(&base_url, &token).await {
                Ok(dto) => Ok(dto),
                Err(err) => Ok(empty_dashboard(
                    "bridged_disconnected",
                    Some(base_url),
                    Some(format!("Bridge error: {err:#}")),
                )),
            },
            Target::Embedded(dash) => Ok(build_embedded_dashboard(&dash).await),
        }
    }

    pub async fn sync_now(&self) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let _ = dash.cmd_tx.try_send(EngineCommand::SyncNow);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                bridge_post_empty(&base, &tok, "/api/sync-now").await
            }
        }
    }

    pub async fn toggle_pause(&self) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let _ = dash.cmd_tx.try_send(EngineCommand::TogglePause);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                bridge_post_empty(&base, &tok, "/api/toggle-pause").await
            }
        }
    }

    pub async fn set_key(&self, raw_key: Option<&str>, generate: bool) -> Result<(String, bool)> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let effective = if generate {
                    None
                } else {
                    raw_key.map(str::trim).filter(|s| !s.is_empty())
                };
                let (next_cfg, changed) = apply_new_sync_key(&dash.cfg, effective)?;
                if changed {
                    self.reload().await?;
                }
                Ok((next_cfg.key, changed))
            }
            DashOrBridge::Bridge(base, tok) => {
                let body = serde_json::json!({
                    "key": raw_key.unwrap_or(""),
                    "generate": generate,
                });
                let resp: BridgeKeySetResp = bridge_post_json(&base, &tok, "/api/key/set", &body).await?;
                if !resp.ok {
                    bail!(resp.error.unwrap_or_else(|| "Failed to set sync key on legacy daemon".into()));
                }
                Ok((resp.key, resp.restarting))
            }
        }
    }

    pub async fn update_settings(
        &self,
        sync_dir: Option<String>,
        device_name: Option<String>,
        sync_interval_secs: Option<u64>,
    ) -> Result<SyncDashboardDto> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let (_, changed) = apply_sync_settings(
                    &dash.cfg,
                    sync_dir.map(PathBuf::from),
                    device_name,
                    sync_interval_secs,
                )?;
                if changed {
                    self.reload().await?;
                }
                self.dashboard().await
            }
            DashOrBridge::Bridge(_, _) => {
                bail!("A v0.5.6 híd módban a mappa és eszközbeállítások módosításához állítsd le a régi v0.5.6 folyamatot, majd válts beágyazott motorra.")
            }
        }
    }

    pub async fn set_folder_permission(
        &self,
        folder: &str,
        mode: &str,
        allowed_peers: Vec<String>,
        read_only_peers: Vec<String>,
    ) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let key = normalize_folder_key(folder);
                let vis = build_visibility(mode, allowed_peers, read_only_peers);
                let widened = !matches!(vis, FolderVisibility::LocalOnly);
                {
                    let mut perms = dash.permissions.write().await;
                    perms.set_rule(&key, vis);
                    if let Ok(path) = permissions_file_path() {
                        perms.save(&path)?;
                    }
                }
                if widened {
                    let mut st = state_file_path()
                        .ok()
                        .and_then(|p| SyncState::load(&p).ok())
                        .unwrap_or_else(|| {
                            dash.local_state
                                .try_read()
                                .map(|g| g.clone())
                                .unwrap_or_default()
                        });
                    if st.bump_folder_timestamps(&key) {
                        if let Ok(path) = state_file_path() {
                            let _ = st.save(&path);
                        }
                        *dash.local_state.write().await = st;
                    }
                }
                let _ = dash.cmd_tx.try_send(EngineCommand::SyncNow);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                let body = serde_json::json!({
                    "folder": folder,
                    "mode": mode,
                    "allowed_peers": allowed_peers,
                    "read_only_peers": read_only_peers,
                });
                let _: serde_json::Value =
                    bridge_post_json(&base, &tok, "/api/permissions/set", &body).await?;
                Ok(())
            }
        }
    }

    pub async fn create_folder(
        &self,
        name: &str,
        mode: &str,
        allowed_peers: Vec<String>,
    ) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let key = normalize_folder_key(name);
                if key.is_empty() {
                    bail!("Érvénytelen mappanév");
                }
                let target = safe_join(&dash.cfg.sync_dir, &key)?;
                std::fs::create_dir_all(&target)?;
                let vis = build_visibility(mode, allowed_peers, Vec::new());
                {
                    let mut perms = dash.permissions.write().await;
                    perms.set_rule(&key, vis);
                    if let Ok(path) = permissions_file_path() {
                        perms.save(&path)?;
                    }
                }
                let _ = dash.cmd_tx.try_send(EngineCommand::SyncNow);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                let body = serde_json::json!({
                    "name": name,
                    "mode": mode,
                    "allowed_peers": allowed_peers,
                });
                let _: serde_json::Value =
                    bridge_post_json(&base, &tok, "/api/folders/create", &body).await?;
                Ok(())
            }
        }
    }

    pub async fn rename_folder(&self, old_name: &str, new_name: &str) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                let mut perms = dash.permissions.write().await;
                rename_folder_sync(&dash.cfg.sync_dir, &mut perms, old_name, new_name)?;
                if let Ok(path) = permissions_file_path() {
                    perms.save(&path)?;
                }
                let _ = dash.cmd_tx.try_send(EngineCommand::SyncNow);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                let body = serde_json::json!({
                    "old_name": old_name,
                    "new_name": new_name,
                });
                let _: serde_json::Value =
                    bridge_post_json(&base, &tok, "/api/folders/rename", &body).await?;
                Ok(())
            }
        }
    }

    pub async fn restore_trash(&self, stamp: &str, rel_path: &str) -> Result<()> {
        match self.embedded_or_bridge().await? {
            DashOrBridge::Embedded(dash) => {
                restore_from_trash(&dash.cfg.sync_dir, stamp, rel_path)?;
                let _ = dash.cmd_tx.try_send(EngineCommand::SyncNow);
                Ok(())
            }
            DashOrBridge::Bridge(base, tok) => {
                let body = serde_json::json!({
                    "stamp": stamp,
                    "rel_path": rel_path,
                });
                let _: serde_json::Value =
                    bridge_post_json(&base, &tok, "/api/trash/restore", &body).await?;
                Ok(())
            }
        }
    }

    async fn embedded_or_bridge(&self) -> Result<DashOrBridge> {
        let guard = self.runtime.read().await;
        match &*guard {
            SyncRuntime::Embedded { dash, .. } => Ok(DashOrBridge::Embedded(Arc::clone(dash))),
            SyncRuntime::BridgedV056 {
                base_url, token, ..
            } => Ok(DashOrBridge::Bridge(base_url.clone(), token.clone())),
            SyncRuntime::Disabled => bail!("A P2P szinkronizáló modul jelenleg ki van kapcsolva"),
            SyncRuntime::Failed { error } => bail!("A P2P szinkronizáló motor hibával állt le: {error}"),
        }
    }
}

enum DashOrBridge {
    Embedded(Arc<DashboardHandle>),
    Bridge(String, String),
}

fn visibility_mode_str(v: &FolderVisibility) -> &'static str {
    match v {
        FolderVisibility::SharedAll => "shared_all",
        FolderVisibility::LocalOnly => "local_only",
        FolderVisibility::SelectedPeers { .. } => "selected_peers",
    }
}

fn build_visibility(
    mode: &str,
    allowed_peers: Vec<String>,
    read_only_peers: Vec<String>,
) -> FolderVisibility {
    match mode {
        "local_only" => FolderVisibility::LocalOnly,
        "selected_peers" => FolderVisibility::SelectedPeers {
            allowed_peers,
            read_only_peers,
        },
        _ => FolderVisibility::SharedAll,
    }
}

pub fn rename_folder_sync(
    sync_dir: &Path,
    perms: &mut FolderPermissions,
    old_name: &str,
    new_name: &str,
) -> Result<()> {
    let old_key = normalize_folder_key(old_name);
    let new_key = normalize_folder_key(new_name);
    if old_key.is_empty() || new_key.is_empty() {
        bail!("Érvénytelen mappanév");
    }
    if old_key == new_key {
        return Ok(());
    }
    let old_disk = safe_join(sync_dir, &old_key)?;
    let new_disk = safe_join(sync_dir, &new_key)?;
    if !old_disk.is_dir() {
        bail!("A forrásmappa nem található: {old_key}");
    }
    if new_disk.exists() {
        bail!("Már létezik ilyen nevű mappa vagy fájl: {new_key}");
    }
    if let Some(parent) = new_disk.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::rename(&old_disk, &new_disk)
        .with_context(|| format!("Nem sikerült átnevezni: {old_key} -> {new_key}"))?;
    perms.rename_folder_rule(&old_key, &new_key);
    Ok(())
}

fn start_embedded_engine() -> Result<(Arc<DashboardHandle>, tokio::task::JoinHandle<()>)> {
    let (cfg, _) = ensure_or_auto_init()?;
    let (cmd_tx, cmd_rx) = mpsc::channel::<EngineCommand>(32);
    let (status_tx, status_rx) = watch::channel(EngineStatus {
        endpoint_id: String::new(),
        connected_peers: 0,
        known_peers: 0,
        last_sync: None,
        paused: false,
        state_label: "Indítás…".to_string(),
        available_update: None,
    });
    let dash = Arc::new(DashboardHandle::new(cfg.clone(), status_rx, cmd_tx));
    let dash_for_task = Arc::clone(&dash);
    let task = tokio::spawn(async move {
        if let Err(e) = run_engine(cfg, cmd_rx, status_tx.clone(), Some(dash_for_task)).await {
            tracing::error!("FilePass P2P engine exited with error: {e:#}");
            status_tx.send_modify(|st| {
                st.state_label = format!("Hiba: {e}");
            });
        }
    });
    Ok((dash, task))
}

async fn probe_v056_bridge(base_url: &str) -> Option<SyncRuntime> {
    let token = load_or_create_ui_token();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(400))
        .build()
        .ok()?;
    let resp = client
        .get(format!("{base_url}/api/dashboard"))
        .header("x-filepass-token", &token)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    let parsed: BridgeDashboardDto = serde_json::from_str(&text).ok()?;
    Some(SyncRuntime::BridgedV056 {
        base_url: base_url.to_string(),
        token,
        cached_sync_dir: Some(PathBuf::from(parsed.sync_dir)),
    })
}

async fn fetch_bridged_dashboard(base_url: &str, token: &str) -> Result<SyncDashboardDto> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()?;
    let resp = client
        .get(format!("{base_url}/api/dashboard"))
        .header("x-filepass-token", token)
        .send()
        .await?
        .error_for_status()?;
    let text = resp.text().await?;
    let b: BridgeDashboardDto = serde_json::from_str(&text)?;
    Ok(SyncDashboardDto {
        engine_mode: "bridged_v056".to_string(),
        bridge_url: Some(base_url.to_string()),
        status: b.status,
        key: b.key,
        role: "v0.5.6".to_string(),
        device_name: b.device_name,
        sync_dir: b.sync_dir,
        sync_interval_secs: 15,
        active_transfer: b.active_transfer,
        peers: b.peers,
        folders: b.folders,
        files: b.files,
        trash: b.trash,
        last_error: None,
    })
}

async fn bridge_post_empty(base_url: &str, token: &str, path: &str) -> Result<()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()?;
    client
        .post(format!("{base_url}{path}"))
        .header("x-filepass-token", token)
        .send()
        .await?
        .error_for_status()?;
    Ok(())
}

async fn bridge_post_json<T: serde::de::DeserializeOwned>(
    base_url: &str,
    token: &str,
    path: &str,
    body: &serde_json::Value,
) -> Result<T> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()?;
    let resp = client
        .post(format!("{base_url}{path}"))
        .header("x-filepass-token", token)
        .header("content-type", "application/json")
        .body(serde_json::to_string(body)?)
        .send()
        .await?;
    let status = resp.status();
    let text = resp.text().await?;
    if !status.is_success() {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text)
            && let Some(err) = v.get("error").and_then(|e| e.as_str())
        {
            bail!("{err}");
        }
        bail!("Bridge HTTP {status}: {text}");
    }
    Ok(serde_json::from_str(&text)?)
}

fn empty_dashboard(
    mode: &str,
    bridge_url: Option<String>,
    last_error: Option<String>,
) -> SyncDashboardDto {
    SyncDashboardDto {
        engine_mode: mode.to_string(),
        bridge_url,
        status: EngineStatus {
            state_label: if mode == "disabled" {
                "Kikapcsolva".to_string()
            } else {
                "Nem elérhető".to_string()
            },
            ..EngineStatus::default()
        },
        key: String::new(),
        role: String::new(),
        device_name: String::new(),
        sync_dir: String::new(),
        sync_interval_secs: 15,
        active_transfer: None,
        peers: Vec::new(),
        folders: Vec::new(),
        files: Vec::new(),
        trash: Vec::new(),
        last_error,
    }
}

async fn build_embedded_dashboard(dash: &DashboardHandle) -> SyncDashboardDto {
    let status = dash.status.borrow().clone();
    let local = dash.local_state.read().await.clone();
    let snaps = dash.peer_snapshots.read().await.clone();
    let perms = dash.permissions.read().await.clone();
    let active_transfer = dash.active_transfer.read().await.clone();

    let peers: Vec<SyncPeerDto> = snaps
        .values()
        .map(|s| {
            let file_count = s
                .manifest
                .values()
                .filter(|e| matches!(e, EntryState::Present { .. }))
                .count();
            let short = &s.endpoint_id[..8.min(s.endpoint_id.len())];
            SyncPeerDto {
                endpoint_id: s.endpoint_id.clone(),
                short_id: format!("{short}…"),
                device_name: s.device_name.clone(),
                online: s.online,
                connection_kind: s.connection_kind.clone(),
                remote_addr: s.remote_addr.clone(),
                rtt_ms: s.rtt_ms,
                last_seen_ms: s.last_seen_ms,
                file_count,
            }
        })
        .collect();

    let mut folder_names: BTreeSet<String> = perms.rules.keys().cloned().collect();
    let sync_root = dash.cfg.sync_dir.clone();
    if let Ok(Ok(scanned)) = tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
        let mut found = Vec::new();
        if sync_root.exists() {
            for entry in WalkDir::new(&sync_root)
                .max_depth(3)
                .into_iter()
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    name != TRASH_DIR_NAME && name != PARTIAL_DIR_NAME && name != ".git"
                })
                .filter_map(Result::ok)
            {
                if entry.file_type().is_dir()
                    && let Ok(rel) = entry.path().strip_prefix(&sync_root)
                {
                    let norm = normalize_folder_key(&rel.to_string_lossy());
                    if !norm.is_empty() {
                        found.push(norm);
                    }
                }
            }
        }
        Ok(found)
    })
    .await
    {
        for norm in scanned {
            folder_names.insert(norm);
        }
    }

    let mut folder_stats: BTreeMap<String, (usize, u64)> = BTreeMap::new();
    let mut files = Vec::new();
    for (path, entry) in &local.entries {
        if let EntryState::Present {
            size,
            updated_at_ms,
            sha256,
            ..
        } = entry
        {
            if let Some((top, _)) = path.split_once('/') {
                folder_names.insert(top.to_string());
                let st = folder_stats.entry(top.to_string()).or_insert((0, 0));
                st.0 += 1;
                st.1 += *size;
            }
            for fname in &folder_names {
                if fname.contains('/') && path.starts_with(&format!("{fname}/")) {
                    let st = folder_stats.entry(fname.clone()).or_insert((0, 0));
                    st.0 += 1;
                    st.1 += *size;
                }
            }

            let local_only = perms.is_local_only(path);
            let mut synced_peers = 0usize;
            let mut total_peers = 0usize;
            let mut missing_peers = Vec::new();

            if !local_only {
                for peer in snaps.values() {
                    if !perms.can_peer_read(path, &peer.endpoint_id) {
                        continue;
                    }
                    total_peers += 1;
                    let has_match = matches!(
                        peer.manifest.get(path),
                        Some(EntryState::Present { sha256: p_hash, .. }) if p_hash == sha256
                    );
                    if has_match {
                        synced_peers += 1;
                    } else {
                        missing_peers.push(peer.device_name.clone());
                    }
                }
            }

            files.push(SyncFileDto {
                path: path.clone(),
                size: *size,
                updated_at_ms: *updated_at_ms,
                local_only,
                synced_peers,
                total_peers,
                missing_peers,
            });
        }
    }

    let folders: Vec<SyncFolderDto> = folder_names
        .into_iter()
        .map(|name| {
            let (file_count, total_bytes) = folder_stats.get(&name).copied().unwrap_or((0, 0));
            let visibility = perms.rule_for_path(&name);
            let only_local = matches!(visibility, FolderVisibility::LocalOnly);
            let sample_path = format!("{name}/_");
            let visible_on_peers = snaps
                .values()
                .filter(|p| perms.can_peer_read(&sample_path, &p.endpoint_id))
                .map(|p| p.device_name.clone())
                .collect();
            SyncFolderDto {
                name,
                file_count,
                total_bytes,
                visibility,
                visible_on_peers,
                only_local,
            }
        })
        .collect();

    let trash_dir = dash.cfg.sync_dir.clone();
    let trash = tokio::task::spawn_blocking(move || list_trash_items(&trash_dir).unwrap_or_default())
        .await
        .unwrap_or_default();

    SyncDashboardDto {
        engine_mode: "embedded".to_string(),
        bridge_url: None,
        status,
        key: dash.cfg.key.clone(),
        role: dash.cfg.role.as_str().to_string(),
        device_name: dash.cfg.device_name.clone(),
        sync_dir: dash.cfg.sync_dir.display().to_string(),
        sync_interval_secs: dash.cfg.sync_interval_secs,
        active_transfer,
        peers,
        folders,
        files,
        trash,
        last_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthMode, format_key, generate_sync_key, normalize_key};
    use crate::config::{Config, DEFAULT_UPDATE_REPO, Role, apply_sync_settings_in_dir};

    #[tokio::test]
    async fn disabled_sync_service_returns_clean_dashboard() {
        let svc = SyncService::disabled();
        let dto = svc.dashboard().await.unwrap();
        assert_eq!(dto.engine_mode, "disabled");
        assert!(svc.sync_dir().await.is_none());
    }

    #[test]
    fn rename_folder_sync_and_apply_settings_work_in_temp_dir() {
        let base = std::env::temp_dir().join(format!(
            "filepass2_sync_svc_test_{}",
            crate::state::now_unix_ms()
        ));
        let cfg_dir = base.join("cfg");
        let sync_dir = base.join("sync");
        let sync_dir2 = base.join("sync2");
        std::fs::create_dir_all(sync_dir.join("projekt/sub")).unwrap();

        let raw_key = generate_sync_key();
        let norm = normalize_key(&raw_key).unwrap();
        let formatted = format_key(&norm);
        let cfg = Config {
            key: formatted.clone(),
            normalized_key: norm,
            role: Role::Host,
            sync_dir: sync_dir.clone(),
            device_name: "node-a".to_string(),
            sync_interval_secs: 15,
            auth_mode: AuthMode::PreSharedKey { key: formatted },
            update_repo: DEFAULT_UPDATE_REPO.to_string(),
            network_mode: Default::default(),
            custom_relay_url: None,
        };

        let (next, changed) = apply_sync_settings_in_dir(
            &cfg,
            Some(sync_dir2.clone()),
            Some("node-b".to_string()),
            Some(25),
            &cfg_dir,
        )
        .unwrap();
        assert!(changed);
        assert_eq!(next.device_name, "node-b");
        assert_eq!(next.sync_interval_secs, 25);
        assert!(sync_dir2.is_dir());

        let mut perms = FolderPermissions::default();
        perms.set_rule("projekt", FolderVisibility::LocalOnly);
        rename_folder_sync(&sync_dir, &mut perms, "projekt", "archiv").unwrap();
        assert!(sync_dir.join("archiv/sub").is_dir());
        assert_eq!(perms.rule_for_path("archiv"), FolderVisibility::LocalOnly);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn share_modes_for_dir_outside_sync_is_noop() {
        let svc = SyncService::disabled();
        let paths = vec!["/tmp/doc.pdf".to_string(), "/tmp/other.png".to_string()];
        let modes = svc.share_modes_for_dir(Path::new("/tmp"), &paths).await;
        assert_eq!(modes, vec![None, None]);
    }
}
