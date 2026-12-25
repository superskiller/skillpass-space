//! Quantum-Encrypted P2P Cross-Machine Filesystem (`SP-PQT1`), RolePass ACL Enforcement,
//! Machine & Drive Picker API (`GET /api/mesh/machines`), and Rsync-like Delta CopyPass Engine.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use axum::Json;
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use filepass_core::{
    ConflictPolicy, CreateTransferRequest, EntryBadges, FileEntry, ListDirResponse,
    TransferItem, TransferItemStatus, TransferJob, TransferJobStatus, TransferMode,
    TransferPreflightRequest, TransferPreflightResponse, VfsUri,
};
use filepass_sync::pq_tunnel::{
    NODE_CERT_TTL_MS, PQ_REKEY_BYTES, PQ_TUNNEL_ALG, PQ_TUNNEL_V2_ALG, PqTunnelPendingServer,
    PqTunnelSession, client_finish_handshake, compress_block_v2, compute_fastcdc_file_chunks,
    decompress_block_v2, open_tunnel_block, seal_tunnel_block, server_complete_handshake,
    server_init_handshake, sign_node_cert, verify_node_cert,
};
use filepass_sync::remote::{
    LocalChunkCopyOp, PeerBlockHashDto, PeerBlockManifestDto, PeerDriveDto, PeerFsCallerCtx,
    PeerFsEntryDto, PeerFsRpcOp, PeerFsRpcReq, PeerFsRpcResp, PeerFsStatDto,
    TransferCustodyReceiptDto,
};
use filepass_vault::path_is_within_root;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, RwLock, Semaphore};

use crate::{AppState, local_machine_label, now_unix_ms, record_audit_event, updater_base_dir};

fn new_rand_hex_id() -> String {
    let mut bytes = [0u8; 16];
    let _ = getrandom_bytes(&mut bytes);
    hex::encode(bytes)
}

fn getrandom_bytes(out: &mut [u8]) -> Result<()> {
    use rand::RngCore;
    rand::rng().fill_bytes(out);
    Ok(())
}

const DEFAULT_DELTA_BLOCK_SIZE: u32 = 256 * 1024; // 256 KiB
const LARGE_DELTA_BLOCK_SIZE: u32 = 1024 * 1024; // 1 MiB for files > 32 MiB
const LARGE_FILE_BLOCK_THRESHOLD: u64 = 32 * 1024 * 1024;
const FASTCDC_MIN_FILE_SIZE: u64 = 512 * 1024; // 512 KiB
const FASTCDC_AVG_CHUNK_SIZE: u32 = 64 * 1024; // 64 KiB
const PEER_TRANSFER_PARALLELISM: usize = 4;
const MESH_CACHE_TTL_MS: u64 = 15_000;
const RANSOMWARE_WINDOW_MS: u64 = 60_000;
const DEFAULT_RANSOMWARE_MAX_DELETES: usize = 25;
const DEFAULT_RANSOMWARE_MAX_OVERWRITES: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BreakerTripInfo {
    pub node_id: String,
    pub reason: String,
    pub tripped_at_ms: u64,
    pub count: usize,
}

#[derive(Default)]
struct PeerRansomwareGuard {
    deletes: HashMap<String, Vec<u64>>,
    overwrites: HashMap<String, Vec<u64>>,
    tripped: HashMap<String, BreakerTripInfo>,
}

impl PeerRansomwareGuard {
    fn max_deletes() -> usize {
        std::env::var("SKILLPASS_PEER_RANSOMWARE_MAX_DELETES")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_RANSOMWARE_MAX_DELETES)
    }

    fn record_op(
        &mut self,
        node_id: &str,
        is_delete: bool,
        now_ms: u64,
        delete_limit: usize,
        overwrite_limit: usize,
    ) -> Result<(), BreakerTripInfo> {
        if let Some(existing) = self.tripped.get(node_id) {
            return Err(existing.clone());
        }
        let cutoff = now_ms.saturating_sub(RANSOMWARE_WINDOW_MS);
        let (bucket, limit, kind) = if is_delete {
            (&mut self.deletes, delete_limit, "mass_delete")
        } else {
            (&mut self.overwrites, overwrite_limit, "mass_overwrite")
        };
        let list = bucket.entry(node_id.to_string()).or_default();
        list.retain(|&ts| ts >= cutoff);
        list.push(now_ms);
        if list.len() > limit {
            let info = BreakerTripInfo {
                node_id: node_id.to_string(),
                reason: format!("Anti-Ransomware circuit breaker tripped ({kind}: {} ops / 60s > {limit})", list.len()),
                tripped_at_ms: now_ms,
                count: list.len(),
            };
            self.tripped.insert(node_id.to_string(), info.clone());
            return Err(info);
        }
        Ok(())
    }

    fn reset(&mut self, node_id: Option<&str>) -> usize {
        if let Some(nid) = node_id.map(str::trim).filter(|s| !s.is_empty()) {
            self.deletes.remove(nid);
            self.overwrites.remove(nid);
            if self.tripped.remove(nid).is_some() { 1 } else { 0 }
        } else {
            let n = self.tripped.len();
            self.deletes.clear();
            self.overwrites.clear();
            self.tripped.clear();
            n
        }
    }
}

static RANSOMWARE_GUARD: std::sync::OnceLock<std::sync::Mutex<PeerRansomwareGuard>> =
    std::sync::OnceLock::new();

fn ransomware_guard() -> &'static std::sync::Mutex<PeerRansomwareGuard> {
    RANSOMWARE_GUARD.get_or_init(|| std::sync::Mutex::new(PeerRansomwareGuard::default()))
}

fn check_ransomware_guard(state: &AppState, caller_node_id: &str, is_delete: bool) -> Result<(), String> {
    let tripped = {
        let Ok(mut guard) = ransomware_guard().lock() else {
            return Ok(());
        };
        guard.record_op(
            caller_node_id,
            is_delete,
            now_unix_ms(),
            PeerRansomwareGuard::max_deletes(),
            DEFAULT_RANSOMWARE_MAX_OVERWRITES,
        )
    };
    if let Err(info) = tripped {
        audit_peer_event(
            state,
            caller_node_id,
            "peer_ransomware_tripped",
            &info.node_id,
            serde_json::json!({
                "reason": info.reason,
                "count": info.count,
                "tripped_at_ms": info.tripped_at_ms,
            }),
        );
        return Err(info.reason);
    }
    Ok(())
}

pub async fn mesh_security_handler() -> Response {
    let tripped: Vec<BreakerTripInfo> = ransomware_guard()
        .lock()
        .map(|g| g.tripped.values().cloned().collect())
        .unwrap_or_default();
    Json(serde_json::json!({
        "protocol": PQ_TUNNEL_V2_ALG,
        "node_cert_pinning": true,
        "ransomware_breaker_active": !tripped.is_empty(),
        "max_deletes_per_60s": PeerRansomwareGuard::max_deletes(),
        "max_overwrites_per_60s": DEFAULT_RANSOMWARE_MAX_OVERWRITES,
        "tripped_peers": tripped,
    }))
    .into_response()
}

#[derive(Debug, Deserialize, Default)]
pub struct ResetBreakerReq {
    #[serde(default)]
    pub node_id: Option<String>,
}

pub async fn mesh_security_reset_breaker_handler(
    body: Option<Json<ResetBreakerReq>>,
) -> Response {
    let nid = body.and_then(|Json(b)| b.node_id);
    let cleared = ransomware_guard()
        .lock()
        .map(|mut g| g.reset(nid.as_deref()))
        .unwrap_or(0);
    Json(serde_json::json!({ "ok": true, "cleared": cleared })).into_response()
}

static CUSTODY_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();

fn custody_chain_path(base_dir: &Path) -> PathBuf {
    base_dir.join("transfer-custody-chain.jsonl")
}

fn compute_custody_receipt_hash(r: &TransferCustodyReceiptDto) -> String {
    let mut h = blake3::Hasher::new();
    h.update(b"skillpass-custody/v1|");
    h.update(r.receipt_id.as_bytes());
    h.update(b"|");
    h.update(r.job_id.as_bytes());
    h.update(b"|");
    h.update(r.protocol.as_bytes());
    h.update(b"|");
    h.update(r.source_machine.as_bytes());
    h.update(b"|");
    h.update(r.dest_machine.as_bytes());
    h.update(b"|");
    h.update(r.path.as_bytes());
    h.update(b"|");
    h.update(&r.total_bytes.to_le_bytes());
    h.update(&r.delta_saved_bytes.to_le_bytes());
    h.update(&r.wire_bytes.to_le_bytes());
    h.update(r.file_blake3.as_bytes());
    h.update(b"|");
    h.update(r.merkle_root.as_bytes());
    h.update(b"|");
    h.update(r.prev_receipt_hash.as_bytes());
    h.update(&r.timestamp_ms.to_le_bytes());
    h.finalize().to_hex().to_string()
}

fn append_custody_receipt(
    base_dir: &Path,
    mut receipt: TransferCustodyReceiptDto,
) -> Result<TransferCustodyReceiptDto> {
    let lock = CUSTODY_LOCK.get_or_init(|| std::sync::Mutex::new(()));
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());
    let path = custody_chain_path(base_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let prev_hash = fs::read_to_string(&path)
        .ok()
        .and_then(|s| s.lines().rfind(|l| !l.trim().is_empty()).map(str::to_string))
        .and_then(|last| serde_json::from_str::<TransferCustodyReceiptDto>(&last).ok())
        .map(|r| r.receipt_hash)
        .unwrap_or_else(|| "genesis".to_string());
    if receipt.receipt_id.is_empty() {
        receipt.receipt_id = format!("rcpt_{}", &new_rand_hex_id()[..16]);
    }
    if receipt.timestamp_ms == 0 {
        receipt.timestamp_ms = now_unix_ms();
    }
    receipt.prev_receipt_hash = prev_hash;
    receipt.receipt_hash = compute_custody_receipt_hash(&receipt);
    let mut line = serde_json::to_string(&receipt)?;
    line.push('\n');
    let mut f = OpenOptions::new().create(true).append(true).open(&path)?;
    f.write_all(line.as_bytes())?;
    Ok(receipt)
}

fn read_and_verify_custody_chain(base_dir: &Path, limit: usize) -> (Vec<TransferCustodyReceiptDto>, bool, String) {
    let path = custody_chain_path(base_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return (Vec::new(), true, "genesis".to_string());
    };
    let mut items = Vec::new();
    let mut expected_prev = "genesis".to_string();
    let mut valid = true;
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(r) = serde_json::from_str::<TransferCustodyReceiptDto>(line) else {
            valid = false;
            break;
        };
        if r.prev_receipt_hash != expected_prev || compute_custody_receipt_hash(&r) != r.receipt_hash {
            valid = false;
        }
        expected_prev = r.receipt_hash.clone();
        items.push(r);
    }
    items.reverse();
    items.truncate(limit.clamp(1, 200));
    (items, valid, expected_prev)
}

pub async fn transfer_custody_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    let (items, chain_valid, latest_hash) =
        tokio::task::spawn_blocking(move || read_and_verify_custody_chain(&base_dir, 100))
            .await
            .unwrap_or_else(|_| (Vec::new(), false, "error".to_string()));
    Json(serde_json::json!({
        "total": items.len(),
        "chain_valid": chain_valid,
        "latest_hash": latest_hash,
        "items": items,
    }))
    .into_response()
}

/// Pure-Rust cross-platform symlink component guard (`O_NOFOLLOW`-style TOCTOU check).
fn verify_no_symlink_in_path(path: &Path, allowed_roots: &[String], all_drives: bool) -> Result<()> {
    let mut cur = path;
    while cur.as_os_str().len() > 1 {
        if let Ok(meta) = fs::symlink_metadata(cur)
            && meta.file_type().is_symlink()
        {
            bail!("Symlink component rejected by peer security policy: {}", cur.display());
        }
        if !all_drives {
            let cur_s = clean_host_path(&cur.to_string_lossy());
            if allowed_roots
                .iter()
                .any(|r| cur_s.eq_ignore_ascii_case(&clean_host_path(r)))
            {
                break;
            }
        }
        let Some(parent) = cur.parent() else {
            break;
        };
        if parent == cur {
            break;
        }
        cur = parent;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MeshMachineDriveDto {
    pub id: String,
    pub label: String,
    pub mount_path: String,
    pub uri: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    pub is_online: bool,
    pub is_removable: bool,
    pub is_folder_grant: bool,
    pub allowed_actions: Vec<String>,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MeshMachinePickerDto {
    pub key: String,
    pub node_id: String,
    pub name: String,
    pub hostname: String,
    pub os: String,
    pub is_self: bool,
    pub online: bool,
    pub connection_kind: String, // "local" | "lan" | "wan_p2p" | "relay" | "offline"
    pub rtt_ms: Option<u64>,
    pub access_kind: String, // "self" | "same_skillpass_id" | "rolepass_grant"
    pub pq_alg: String,
    pub drives: Vec<MeshMachineDriveDto>,
}

#[derive(Debug, Deserialize, Default)]
pub struct MeshMachinesQuery {
    #[serde(default)]
    pub refresh: bool,
}

#[derive(Clone, Default)]
struct CachedMeshMachines {
    fetched_at_ms: u64,
    items: Vec<MeshMachinePickerDto>,
}

static MESH_MACHINES_CACHE: std::sync::OnceLock<RwLock<CachedMeshMachines>> =
    std::sync::OnceLock::new();

fn mesh_cache() -> &'static RwLock<CachedMeshMachines> {
    MESH_MACHINES_CACHE.get_or_init(|| RwLock::new(CachedMeshMachines::default()))
}

pub fn is_peer_uri(raw: &str) -> bool {
    raw.trim().to_ascii_lowercase().starts_with("peer://")
}

/// Normalizes Windows verbatim prefixes (`\\?\`, `//?/`, `/?/`), backslashes,
/// `/C:/...` leading slashes, and bare `C:` drive letters into clean VFS paths.
pub fn clean_host_path(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    for prefix in ["//?/UNC/", "//?/unc/", "//?/", "/?/"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = if prefix.to_ascii_lowercase().contains("unc") {
                format!("//{rest}")
            } else {
                rest.to_string()
            };
            break;
        }
    }
    let b = s.as_bytes();
    if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        s = s[1..].to_string();
    }
    let b2 = s.as_bytes();
    if b2.len() == 2 && b2[0].is_ascii_alphabetic() && b2[1] == b':' {
        s.push('/');
    }
    s
}

fn is_windows_drive_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

fn is_valid_iroh_node_id(s: &str) -> bool {
    let t = s.trim();
    t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parses `peer://<node_id>/<path>` preserving both POSIX (`/`, `/Volumes/Work`),
/// Windows (`C:/`, `D:/Projects`), and explicit drive listing (`@drives`).
pub fn parse_peer_uri(raw: &str) -> Result<(String, String)> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("peer://")
        .or_else(|| trimmed.strip_prefix("PEER://"))
        .context("Invalid peer:// URI")?;
    let (node_id, path_opt) = match rest.split_once('/') {
        Some((n, p)) => (n.trim().to_string(), Some(p.trim())),
        None => (rest.trim().to_string(), None),
    };
    if node_id.is_empty() {
        bail!("Missing peer node_id in peer:// URI: {raw}");
    }
    let normalized = match path_opt {
        None => "@drives".to_string(),
        Some(p) if p.is_empty() => "/".to_string(),
        Some(p) if p == "@drives" || p == "/@drives" => "@drives".to_string(),
        Some(p) => {
            let cleaned = clean_host_path(p);
            if cleaned.is_empty() {
                "/".to_string()
            } else if cleaned == "@drives" || cleaned == "/@drives" {
                "@drives".to_string()
            } else if is_windows_drive_path(&cleaned) || cleaned.starts_with('/') {
                cleaned
            } else {
                format!("/{cleaned}")
            }
        }
    };
    Ok((node_id, normalized))
}

pub fn format_peer_uri(node_id: &str, path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "@drives" || trimmed == "/@drives" {
        return format!("peer://{node_id}/@drives");
    }
    let cleaned = clean_host_path(trimmed);
    if cleaned == "/" {
        format!("peer://{node_id}/")
    } else if cleaned == "@drives" || cleaned == "/@drives" {
        format!("peer://{node_id}/@drives")
    } else {
        format!("peer://{node_id}/{}", cleaned.trim_start_matches('/'))
    }
}

pub fn join_remote_path(base: &str, child: &str) -> String {
    let b = clean_host_path(base);
    let b = b.trim_end_matches('/');
    let c = child.replace('\\', "/");
    let c = c.trim_start_matches('/');
    if b.is_empty() {
        format!("/{c}")
    } else if c.is_empty() {
        b.to_string()
    } else {
        format!("{b}/{c}")
    }
}

pub fn remote_basename(path: &str) -> String {
    let norm = clean_host_path(path);
    norm.trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("file")
        .to_string()
}

pub fn remote_parent(path: &str) -> Option<String> {
    let norm = clean_host_path(path);
    if norm.is_empty() || norm == "@drives" {
        return None;
    }
    if norm == "/" {
        return Some("@drives".to_string());
    }
    let trimmed = norm.trim_end_matches('/');
    if trimmed.is_empty() {
        return Some("@drives".to_string());
    }
    let tb = trimmed.as_bytes();
    if tb.len() == 2 && tb[0].is_ascii_alphabetic() && tb[1] == b':' {
        return Some("@drives".to_string());
    }
    let (parent, _) = trimmed.rsplit_once('/')?;
    if parent.is_empty() {
        Some("/".to_string())
    } else {
        let pb = parent.as_bytes();
        if pb.len() == 2 && pb[0].is_ascii_alphabetic() && pb[1] == b':' {
            Some(format!("{parent}/"))
        } else {
            Some(parent.to_string())
        }
    }
}

fn sanitize_part_id(raw: &str) -> Result<String> {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if clean.len() < 4 {
        bail!("Invalid part_id");
    }
    Ok(clean)
}

fn part_file_path_for(dest_path: &Path, part_id: &str) -> Result<PathBuf> {
    let pid = sanitize_part_id(part_id)?;
    let parent = dest_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    Ok(parent.join(format!(".filepass-pq-{pid}.sppart")))
}

fn hash_path_hex(path: &str) -> String {
    blake3::hash(path.as_bytes()).to_hex().to_string()
}

fn system_time_ms(st: Option<std::time::SystemTime>) -> u64 {
    st.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn choose_block_size(total_size: u64) -> u32 {
    if total_size >= LARGE_FILE_BLOCK_THRESHOLD {
        LARGE_DELTA_BLOCK_SIZE
    } else {
        DEFAULT_DELTA_BLOCK_SIZE
    }
}

fn clear_readonly_if_needed(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                perms.set_mode(perms.mode() | 0o200);
            }
            #[cfg(not(unix))]
            {
                perms.set_readonly(false);
            }
            let _ = fs::set_permissions(path, perms);
        }
    }
}

/// Computes block-level BLAKE3 hashes for an existing local file (or `.sppart` resume file).
#[cfg(test)]
pub fn compute_local_block_manifest(
    target_path: &Path,
    block_size: u32,
    part_id: &str,
) -> Result<PeerBlockManifestDto> {
    compute_local_block_manifest_ex(target_path, block_size, part_id, false)
}

/// Computes either fixed-block or FastCDC content-defined BLAKE3 manifests with Merkle root.
pub fn compute_local_block_manifest_ex(
    target_path: &Path,
    block_size: u32,
    part_id: &str,
    use_fastcdc: bool,
) -> Result<PeerBlockManifestDto> {
    let bs = block_size.clamp(64 * 1024, 4 * 1024 * 1024) as usize;
    let part_candidate = if !part_id.trim().is_empty() {
        part_file_path_for(target_path, part_id).ok().filter(|p| p.is_file())
    } else {
        None
    };
    let (scan_path, is_part) = if let Some(pp) = part_candidate {
        (pp, true)
    } else if target_path.is_file() {
        (target_path.to_path_buf(), false)
    } else {
        return Ok(PeerBlockManifestDto {
            exists: false,
            is_part: false,
            size: 0,
            modified_ms: 0,
            block_size: bs as u32,
            blocks: Vec::new(),
            full_blake3: String::new(),
            part_id: part_id.to_string(),
            chunking_mode: if use_fastcdc { "fastcdc".to_string() } else { "fixed".to_string() },
            merkle_root: String::new(),
        });
    };

    let meta = fs::metadata(&scan_path)?;
    let total_size = meta.len();
    let modified_ms = system_time_ms(meta.modified().ok());
    if use_fastcdc && total_size >= FASTCDC_MIN_FILE_SIZE {
        let (chunks, full_blake3, merkle_root) =
            compute_fastcdc_file_chunks(&scan_path, FASTCDC_AVG_CHUNK_SIZE)?;
        let blocks = chunks
            .into_iter()
            .map(|c| PeerBlockHashDto {
                index: c.index,
                offset: c.offset,
                len: c.len,
                blake3: c.blake3,
            })
            .collect();
        return Ok(PeerBlockManifestDto {
            exists: true,
            is_part,
            size: total_size,
            modified_ms,
            block_size: FASTCDC_AVG_CHUNK_SIZE,
            blocks,
            full_blake3,
            part_id: part_id.to_string(),
            chunking_mode: "fastcdc".to_string(),
            merkle_root,
        });
    }

    let mut f = File::open(&scan_path)?;
    let mut buf = vec![0u8; bs];
    let mut blocks = Vec::new();
    let mut full_hasher = blake3::Hasher::new();
    let mut offset = 0u64;
    let mut idx = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        full_hasher.update(&buf[..n]);
        let bh = blake3::hash(&buf[..n]).to_hex().to_string();
        blocks.push(PeerBlockHashDto {
            index: idx,
            offset,
            len: n as u32,
            blake3: bh,
        });
        offset += n as u64;
        idx += 1;
    }
    Ok(PeerBlockManifestDto {
        exists: true,
        is_part,
        size: total_size,
        modified_ms,
        block_size: bs as u32,
        blocks,
        full_blake3: full_hasher.finalize().to_hex().to_string(),
        part_id: part_id.to_string(),
        chunking_mode: "fixed".to_string(),
        merkle_root: String::new(),
    })
}

fn assemble_local_chunks_sync(
    dest_path: &Path,
    part_id: &str,
    total_size: u64,
    ops: &[LocalChunkCopyOp],
) -> Result<u64> {
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let part_path = part_file_path_for(dest_path, part_id)?;
    let src_path = if dest_path.is_file() {
        dest_path.to_path_buf()
    } else if part_path.is_file() {
        part_path.clone()
    } else {
        bail!("No existing local source file available for FastCDC chunk assembly");
    };
    let mut src_f = File::open(&src_path)?;
    let mut dst_f = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&part_path)?;
    dst_f.set_len(total_size)?;

    let mut assembled = 0u64;
    let mut buf = Vec::new();
    for op in ops {
        let len = (op.len as usize).min(4 * 1024 * 1024);
        buf.resize(len, 0);
        src_f.seek(SeekFrom::Start(op.src_offset))?;
        let n = src_f.read(&mut buf)?;
        if n != len {
            bail!("FastCDC local chunk short read at offset {}", op.src_offset);
        }
        let actual = blake3::hash(&buf[..n]).to_hex().to_string();
        if !op.expected_blake3.is_empty() && actual != op.expected_blake3 {
            bail!("FastCDC local chunk BLAKE3 mismatch at offset {}", op.src_offset);
        }
        dst_f.seek(SeekFrom::Start(op.dst_offset))?;
        dst_f.write_all(&buf[..n])?;
        assembled = assembled.saturating_add(n as u64);
    }
    Ok(assembled)
}

fn verify_canonical_within_roots(path: &Path, allowed_roots: &[String], all_drives: bool) -> Result<PathBuf> {
    let resolved = if path.exists() {
        fs::canonicalize(path).with_context(|| format!("Cannot resolve path: {}", path.display()))?
    } else {
        let mut cursor = path;
        let mut suffix: Vec<std::ffi::OsString> = Vec::new();
        while !cursor.exists() {
            if let Some(name) = cursor.file_name() {
                suffix.push(name.to_os_string());
            } else {
                break;
            }
            if let Some(p) = cursor.parent() {
                cursor = p;
            } else {
                break;
            }
        }
        let mut base = if cursor.exists() {
            fs::canonicalize(cursor).unwrap_or_else(|_| cursor.to_path_buf())
        } else {
            cursor.to_path_buf()
        };
        for seg in suffix.into_iter().rev() {
            base.push(seg);
        }
        base
    };
    if all_drives {
        return Ok(resolved);
    }
    let resolved_s = clean_host_path(&resolved.to_string_lossy());
    for r in allowed_roots {
        let r_path = Path::new(r.trim());
        let r_canon = fs::canonicalize(r_path)
            .map(|p| clean_host_path(&p.to_string_lossy()))
            .unwrap_or_else(|_| clean_host_path(r.trim()));
        if path_is_within_root(&resolved_s, &r_canon) || path_is_within_root(&resolved_s, &clean_host_path(r.trim())) {
            return Ok(resolved);
        }
    }
    bail!("Symlink or path escapes RolePass allowed directory")
}

#[derive(Default)]
struct PeerFsHostState {
    pq_pending: HashMap<String, PqTunnelPendingServer>,
    pq_sessions: HashMap<String, PqTunnelSession>,
}

fn deny_resp(status_code: u16, msg: impl Into<String>) -> PeerFsRpcResp {
    PeerFsRpcResp {
        ok: false,
        status_code,
        error: msg.into(),
        ..Default::default()
    }
}

fn audit_peer_event(state: &AppState, actor: &str, what: &str, target: &str, detail: serde_json::Value) {
    let vault = state.vault.clone();
    let who = actor.to_string();
    let what_s = what.to_string();
    let target_s = target.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = vault.append_audit_chain_entry(&who, &what_s, &target_s, detail);
    });
}

fn check_host_acl(
    state: &AppState,
    ctx: &PeerFsCallerCtx,
    target_path: Option<&str>,
    action: &str,
) -> Result<(bool, Vec<String>, Vec<String>, bool, u64), String> {
    if ctx.is_owner {
        return Ok((
            true,
            Vec::new(),
            vec![
                "list".into(),
                "read".into(),
                "write".into(),
                "mkdir".into(),
                "delete".into(),
                "delta_sync".into(),
            ],
            true,
            0,
        ));
    }
    let machine_id = state.remote_p2p.node_id();
    let dec = state
        .vault
        .evaluate_peer_fs_access(
            &ctx.actor_sub,
            &ctx.actor_email,
            machine_id,
            ctx.is_lan,
            target_path,
            action,
        )
        .map_err(|e| format!("{e:#}"))?;
    if !dec.allowed {
        audit_peer_event(
            state,
            &format!(
                "{}@{}",
                if !ctx.actor_email.is_empty() {
                    &ctx.actor_email
                } else {
                    &ctx.actor_sub
                },
                local_machine_label()
            ),
            "peer_acl_denied",
            target_path.unwrap_or("/"),
            serde_json::json!({
                "action": action,
                "caller_node_id": ctx.caller_node_id,
                "is_lan": ctx.is_lan,
                "reason": dec.reason,
            }),
        );
        return Err(dec.reason);
    }
    Ok((
        false,
        dec.allowed_roots,
        dec.allowed_actions,
        dec.all_drives,
        dec.expires_at_ms,
    ))
}

fn build_host_drives_list(
    all_drives: bool,
    allowed_roots: &[String],
    allowed_actions: &[String],
    expires_at_ms: u64,
) -> Vec<PeerDriveDto> {
    let vols = filepass_vfs::list_volumes();
    let mut out = Vec::new();
    if all_drives {
        for v in vols {
            out.push(PeerDriveDto {
                id: v.id,
                label: v.label,
                mount_path: v.mount_path,
                total_bytes: v.total_bytes,
                available_bytes: v.available_bytes,
                is_removable: v.is_removable,
                allowed_actions: allowed_actions.to_vec(),
                expires_at_ms,
                is_folder_grant: false,
            });
        }
        return out;
    }
    for (i, root) in allowed_roots.iter().enumerate() {
        let p = Path::new(root);
        let matched = vols
            .iter()
            .find(|v| path_is_within_root(root, &v.mount_path))
            .cloned();
        let label = p
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| root.clone());
        out.push(PeerDriveDto {
            id: format!("acl-{i}"),
            label,
            mount_path: root.clone(),
            total_bytes: matched.as_ref().map(|v| v.total_bytes).unwrap_or(0),
            available_bytes: matched.as_ref().map(|v| v.available_bytes).unwrap_or(0),
            is_removable: matched.as_ref().map(|v| v.is_removable).unwrap_or(false),
            allowed_actions: allowed_actions.to_vec(),
            expires_at_ms,
            is_folder_grant: true,
        });
    }
    out
}

async fn handle_peer_fs_rpc_inner(
    state: AppState,
    host_state: Arc<Mutex<PeerFsHostState>>,
    req: PeerFsRpcReq,
    bin_in: Vec<u8>,
    ctx: PeerFsCallerCtx,
) -> Result<(PeerFsRpcResp, Vec<u8>)> {
    let access_source = if ctx.is_owner { "owner" } else { "rolepass" }.to_string();
    let actor_label = if !ctx.actor_email.is_empty() {
        ctx.actor_email.clone()
    } else if !ctx.actor_sub.is_empty() {
        ctx.actor_sub.clone()
    } else {
        ctx.viewer_name.clone()
    };

    match req.op {
        PeerFsRpcOp::PqTunnelInit => {
            if !ctx.is_owner {
                if let Err(reason) = check_host_acl(&state, &ctx, None, "list_drives") {
                    return Ok((deny_resp(403, reason), Vec::new()));
                }
            }
            let session_id = format!("pqs_{}", new_rand_hex_id());
            let (pending, mut hello) =
                server_init_handshake(session_id.clone(), ctx.caller_node_id.clone())?;
            let acct_hash = state.remote_p2p.auth_context(None, None).await.account_hash;
            if !acct_hash.is_empty() {
                let exp_ms = now_unix_ms().saturating_add(NODE_CERT_TTL_MS);
                let dev_label = local_machine_label();
                let my_nid = state.remote_p2p.node_id().to_string();
                hello.node_cert_sig = sign_node_cert(&acct_hash, &my_nid, &dev_label, exp_ms);
                hello.node_cert_exp_ms = exp_ms;
                hello.node_cert_device = dev_label;
            }
            hello.alg = PQ_TUNNEL_V2_ALG.to_string();
            let mut hs = host_state.lock().await;
            let now = now_unix_ms();
            hs.pq_pending.retain(|_, v| now.saturating_sub(v.created_at_ms) < 120_000);
            hs.pq_sessions.retain(|_, v| !v.is_expired(now));
            hs.pq_pending.insert(session_id.clone(), pending);
            Ok((
                PeerFsRpcResp {
                    ok: true,
                    status_code: 200,
                    pq_hello: Some(hello),
                    pq_session_id: session_id,
                    pq_alg: PQ_TUNNEL_V2_ALG.to_string(),
                    access_source,
                    ..Default::default()
                },
                Vec::new(),
            ))
        }
        PeerFsRpcOp::PqTunnelFinish { finish } => {
            let pending = {
                let mut hs = host_state.lock().await;
                hs.pq_pending.remove(&finish.session_id)
            };
            let Some(pending) = pending else {
                return Ok((deny_resp(400, "PQ handshake session expired or missing"), Vec::new()));
            };
            if pending.caller_node_id != ctx.caller_node_id {
                return Ok((deny_resp(403, "PQ handshake node_id mismatch"), Vec::new()));
            }
            let target_id = state.remote_p2p.node_id().to_string();
            let sess = server_complete_handshake(pending, &finish, &target_id)?;
            let sid = sess.session_id.clone();
            host_state.lock().await.pq_sessions.insert(sid.clone(), sess);
            Ok((
                PeerFsRpcResp {
                    ok: true,
                    status_code: 200,
                    pq_session_id: sid,
                    pq_alg: PQ_TUNNEL_ALG.to_string(),
                    access_source,
                    ..Default::default()
                },
                Vec::new(),
            ))
        }
        PeerFsRpcOp::ListDrives => {
            let (_is_own, roots, actions, all_drives, expires_at_ms) =
                match check_host_acl(&state, &ctx, None, "list_drives") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let drives = tokio::task::spawn_blocking(move || {
                build_host_drives_list(all_drives, &roots, &actions, expires_at_ms)
            })
            .await?;
            Ok((
                PeerFsRpcResp {
                    ok: true,
                    status_code: 200,
                    drives,
                    pq_alg: PQ_TUNNEL_ALG.to_string(),
                    access_source,
                    ..Default::default()
                },
                Vec::new(),
            ))
        }
        PeerFsRpcOp::ListDir { path, show_hidden } => {
            let cleaned_req_path = clean_host_path(&path);
            #[cfg(target_os = "windows")]
            if cleaned_req_path.is_empty() || cleaned_req_path == "/" || cleaned_req_path == "@drives" {
                let (_is_own, roots, actions, all_drives, expires_at_ms) =
                    match check_host_acl(&state, &ctx, None, "list_drives") {
                        Ok(v) => v,
                        Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                    };
                let entries = tokio::task::spawn_blocking(move || -> Vec<PeerFsEntryDto> {
                    build_host_drives_list(all_drives, &roots, &actions, expires_at_ms)
                        .into_iter()
                        .map(|d| PeerFsEntryDto {
                            name: d.label,
                            path: clean_host_path(&d.mount_path),
                            is_dir: true,
                            size: d.available_bytes,
                            modified_ms: 0,
                            extension: String::new(),
                            is_symlink: false,
                        })
                        .collect()
                })
                .await?;
                return Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        resolved_path: "@drives".to_string(),
                        parent_path: None,
                        entries,
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                ));
            }
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&cleaned_req_path), "list") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<(String, Option<String>, Vec<PeerFsEntryDto>)> {
                let p = Path::new(&cleaned_req_path);
                let canon = verify_canonical_within_roots(p, &roots, all_drives)?;
                let mut entries = Vec::new();
                for ent in fs::read_dir(&canon)? {
                    let Ok(ent) = ent else { continue };
                    let name = ent.file_name().to_string_lossy().to_string();
                    if !show_hidden && name.starts_with('.') {
                        continue;
                    }
                    let meta = fs::metadata(ent.path()).ok().or_else(|| ent.metadata().ok());
                    let ft = ent.file_type().ok();
                    let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                    let is_symlink = ft.as_ref().map(|t| t.is_symlink()).unwrap_or(false);
                    let size = if is_dir { 0 } else { meta.as_ref().map(|m| m.len()).unwrap_or(0) };
                    let modified_ms = system_time_ms(meta.as_ref().and_then(|m| m.modified().ok()));
                    let extension = if is_dir {
                        String::new()
                    } else {
                        Path::new(&name)
                            .extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or("")
                            .to_ascii_lowercase()
                    };
                    entries.push(PeerFsEntryDto {
                        name,
                        path: clean_host_path(&ent.path().to_string_lossy()),
                        is_dir,
                        size,
                        modified_ms,
                        extension,
                        is_symlink,
                    });
                }
                entries.sort_by(|a, b| {
                    b.is_dir
                        .cmp(&a.is_dir)
                        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                });
                let resolved_str = clean_host_path(&canon.to_string_lossy());
                let parent_opt = remote_parent(&resolved_str);
                Ok((resolved_str, parent_opt, entries))
            })
            .await?;
            match res {
                Ok((resolved_path, parent_path, entries)) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        resolved_path,
                        parent_path,
                        entries,
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::Stat { path } => {
            let (_, roots, actions, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "stat") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<PeerFsStatDto> {
                let p = Path::new(&path);
                let canon = verify_canonical_within_roots(p, &roots, all_drives)?;
                let exists = canon.exists();
                let meta = fs::metadata(&canon).ok();
                let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let modified_ms = system_time_ms(meta.as_ref().and_then(|m| m.modified().ok()));
                let vols = filepass_vfs::list_volumes();
                let cs = clean_host_path(&canon.to_string_lossy());
                let vol = vols
                    .into_iter()
                    .filter(|v| path_is_within_root(&cs, &v.mount_path))
                    .max_by_key(|v| v.mount_path.len());
                Ok(PeerFsStatDto {
                    path: cs,
                    exists,
                    is_dir,
                    size,
                    modified_ms,
                    available_bytes: vol.as_ref().map(|v| v.available_bytes).unwrap_or(0),
                    total_bytes: vol.as_ref().map(|v| v.total_bytes).unwrap_or(0),
                    allowed_actions: actions,
                })
            })
            .await?;
            match res {
                Ok(stat) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        stat: Some(stat),
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::Mkdir { path } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "mkdir") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<String> {
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                fs::create_dir_all(&canon)?;
                Ok(clean_host_path(&canon.to_string_lossy()))
            })
            .await?;
            match res {
                Ok(resolved_path) => {
                    audit_peer_event(
                        &state,
                        &format!("{actor_label}@{}", local_machine_label()),
                        "peer_mkdir",
                        &resolved_path,
                        serde_json::json!({ "caller_node_id": ctx.caller_node_id }),
                    );
                    Ok((
                        PeerFsRpcResp {
                            ok: true,
                            status_code: 200,
                            resolved_path,
                            access_source,
                            ..Default::default()
                        },
                        Vec::new(),
                    ))
                }
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::Rename { from, to } => {
            let (_, roots_f, _, all_f, _) =
                match check_host_acl(&state, &ctx, Some(&from), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let (_, roots_t, _, all_t, _) =
                match check_host_acl(&state, &ctx, Some(&to), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<String> {
                let c_from = verify_canonical_within_roots(Path::new(&from), &roots_f, all_f)?;
                let c_to = verify_canonical_within_roots(Path::new(&to), &roots_t, all_t)?;
                if let Some(p) = c_to.parent() {
                    fs::create_dir_all(p)?;
                }
                clear_readonly_if_needed(&c_to);
                fs::rename(&c_from, &c_to)?;
                Ok(clean_host_path(&c_to.to_string_lossy()))
            })
            .await?;
            match res {
                Ok(resolved_path) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        resolved_path,
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::Delete { path, recursive } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "delete") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            if let Err(reason) = check_ransomware_guard(&state, &ctx.caller_node_id, true) {
                return Ok((deny_resp(429, reason), Vec::new()));
            }
            let trash_fallback = updater_base_dir(&state).join("peer-trash");
            let res = tokio::task::spawn_blocking(move || -> Result<String> {
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                if canon.exists() {
                    let uri = VfsUri::local(&canon).raw;
                    let rt = tokio::runtime::Handle::try_current();
                    let trashed = if let Ok(handle) = rt {
                        handle
                            .block_on(filepass_vfs::trash_undo::delete_with_mode(
                                vec![uri],
                                true,
                                Some(trash_fallback),
                            ))
                            .is_ok()
                    } else {
                        false
                    };
                    if !trashed {
                        if canon.is_dir() {
                            if recursive {
                                fs::remove_dir_all(&canon)?;
                            } else {
                                fs::remove_dir(&canon)?;
                            }
                        } else {
                            clear_readonly_if_needed(&canon);
                            fs::remove_file(&canon)?;
                        }
                    }
                }
                Ok(clean_host_path(&canon.to_string_lossy()))
            })
            .await?;
            match res {
                Ok(resolved_path) => {
                    audit_peer_event(
                        &state,
                        &format!("{actor_label}@{}", local_machine_label()),
                        "peer_delete",
                        &resolved_path,
                        serde_json::json!({ "caller_node_id": ctx.caller_node_id, "recursive": recursive }),
                    );
                    Ok((
                        PeerFsRpcResp {
                            ok: true,
                            status_code: 200,
                            resolved_path,
                            access_source,
                            ..Default::default()
                        },
                        Vec::new(),
                    ))
                }
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::BlockManifest {
            path,
            block_size,
            part_id,
            use_fastcdc,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "read") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<PeerBlockManifestDto> {
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                compute_local_block_manifest_ex(&canon, block_size, &part_id, use_fastcdc)
            })
            .await?;
            match res {
                Ok(manifest) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        manifest: Some(manifest),
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::ReadBlock {
            session_id,
            path,
            path_hash,
            offset,
            len,
            epoch,
            counter,
            accept_lz4,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "read") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let sess = {
                let mut hs = host_state.lock().await;
                hs.pq_sessions.get_mut(&session_id).map(|s| {
                    s.last_used_ms = now_unix_ms();
                    s.clone()
                })
            };
            let Some(sess) = sess else {
                return Ok((deny_resp(401, "Missing or expired SP-PQT2 session"), Vec::new()));
            };
            if sess.caller_node_id != ctx.caller_node_id {
                return Ok((deny_resp(403, "SP-PQT2 session node mismatch"), Vec::new()));
            }
            let clamped_len = (len as usize).clamp(1, 4 * 1024 * 1024);
            let res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool, &'static str, u32, String)> {
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                let mut f = File::open(&canon)?;
                f.seek(SeekFrom::Start(offset))?;
                let mut buf = vec![0u8; clamped_len];
                let n = f.read(&mut buf)?;
                buf.truncate(n);
                let bh = blake3::hash(&buf).to_hex().to_string();
                let (payload, compressed, codec) =
                    compress_block_v2(&canon.to_string_lossy(), &buf, accept_lz4);
                let sealed = seal_tunnel_block(
                    &sess,
                    &path_hash,
                    offset,
                    n as u32,
                    compressed,
                    epoch,
                    counter,
                    &payload,
                )?;
                Ok((sealed, compressed, codec, n as u32, bh))
            })
            .await?;
            match res {
                Ok((sealed, compressed, codec, uncompressed_len, block_blake3)) => {
                    if let Some(s) = host_state.lock().await.pq_sessions.get_mut(&session_id) {
                        s.bytes_transferred = s.bytes_transferred.saturating_add(uncompressed_len as u64);
                    }
                    Ok((
                        PeerFsRpcResp {
                            ok: true,
                            status_code: 200,
                            compressed,
                            codec: codec.to_string(),
                            uncompressed_len,
                            epoch,
                            counter,
                            block_blake3,
                            access_source,
                            ..Default::default()
                        },
                        sealed,
                    ))
                }
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::WriteBlock {
            session_id,
            path,
            path_hash,
            part_id,
            total_size,
            offset,
            uncompressed_len,
            compressed,
            block_blake3,
            epoch,
            counter,
            seed_from_dest,
            codec,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let sess = {
                let mut hs = host_state.lock().await;
                hs.pq_sessions.get_mut(&session_id).map(|s| {
                    s.last_used_ms = now_unix_ms();
                    s.clone()
                })
            };
            let Some(sess) = sess else {
                return Ok((deny_resp(401, "Missing or expired SP-PQT2 session"), Vec::new()));
            };
            if sess.caller_node_id != ctx.caller_node_id {
                return Ok((deny_resp(403, "SP-PQT2 session node mismatch"), Vec::new()));
            }
            let expected_bh = block_blake3.clone();
            let res = tokio::task::spawn_blocking(move || -> Result<()> {
                let opened = open_tunnel_block(
                    &sess,
                    &path_hash,
                    offset,
                    uncompressed_len,
                    compressed,
                    epoch,
                    counter,
                    &bin_in,
                )?;
                let raw = decompress_block_v2(&opened, compressed, &codec, uncompressed_len as usize)?;
                let actual_bh = blake3::hash(&raw).to_hex().to_string();
                if !expected_bh.is_empty() && actual_bh != expected_bh {
                    bail!("Block BLAKE3 mismatch at offset {offset}");
                }
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                if let Some(parent) = canon.parent() {
                    fs::create_dir_all(parent)?;
                }
                let part_path = part_file_path_for(&canon, &part_id)?;
                if seed_from_dest && !part_path.exists() && canon.is_file() {
                    let _ = fs::copy(&canon, &part_path);
                }
                let mut f = OpenOptions::new()
                    .create(true)
                    .read(true)
                    .write(true)
                    .open(&part_path)?;
                f.set_len(total_size)?;
                f.seek(SeekFrom::Start(offset))?;
                f.write_all(&raw)?;
                Ok(())
            })
            .await?;
            match res {
                Ok(()) => {
                    if let Some(s) = host_state.lock().await.pq_sessions.get_mut(&session_id) {
                        s.bytes_transferred = s.bytes_transferred.saturating_add(uncompressed_len as u64);
                    }
                    Ok((
                        PeerFsRpcResp {
                            ok: true,
                            status_code: 200,
                            block_blake3,
                            access_source,
                            ..Default::default()
                        },
                        Vec::new(),
                    ))
                }
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::AssembleFromLocalChunks {
            path,
            part_id,
            total_size,
            ops,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let res = tokio::task::spawn_blocking(move || -> Result<u64> {
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                assemble_local_chunks_sync(&canon, &part_id, total_size, &ops)
            })
            .await?;
            match res {
                Ok(assembled_bytes) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        assembled_bytes,
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::DelegatedPullFile {
            source_node_id,
            source_path,
            dest_path,
            conflict_policy,
            mode,
            job_id,
            source_machine,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&dest_path), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            let canon_dest = match verify_no_symlink_in_path(Path::new(&dest_path), &roots, all_drives)
                .and_then(|_| verify_canonical_within_roots(Path::new(&dest_path), &roots, all_drives))
            {
                Ok(p) => p,
                Err(e) => return Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            };
            let src_uri = format_peer_uri(&source_node_id, &source_path);
            let dst_uri = VfsUri::local(&canon_dest).raw;
            let cp = match conflict_policy.as_str() {
                "skip" => ConflictPolicy::Skip,
                "overwrite_newer" => ConflictPolicy::OverwriteNewer,
                "rename" => ConflictPolicy::Rename,
                _ => ConflictPolicy::Overwrite,
            };
            let tm = if mode == "move" {
                TransferMode::Move
            } else {
                TransferMode::Copy
            };
            let sess_map = Arc::new(Mutex::new(HashMap::new()));
            let ctr = Arc::new(AtomicU64::new(1));
            match transfer_single_file_pq_delta(
                &state,
                &job_id,
                &src_uri,
                &dst_uri,
                0,
                0,
                cp,
                tm,
                0,
                &sess_map,
                &ctr,
                &source_machine,
            )
            .await
            {
                Ok((delta_saved_bytes, wire_bytes, verified_blake3, route, skipped)) => Ok((
                    PeerFsRpcResp {
                        ok: true,
                        status_code: 200,
                        resolved_path: clean_host_path(&canon_dest.to_string_lossy()),
                        delta_saved_bytes,
                        wire_bytes,
                        verified_blake3,
                        route,
                        skipped,
                        access_source,
                        ..Default::default()
                    },
                    Vec::new(),
                )),
                Err(e) => Ok((deny_resp(502, format!("Delegated pull failed: {e:#}")), Vec::new())),
            }
        }
        PeerFsRpcOp::FinalizeFile {
            session_id: _,
            path,
            part_id,
            total_size,
            expected_blake3,
            modified_ms: _,
            source_machine,
            job_id,
            delta_saved_bytes,
            wire_bytes,
            merkle_root,
        } => {
            let (_, roots, _, all_drives, _) =
                match check_host_acl(&state, &ctx, Some(&path), "write") {
                    Ok(v) => v,
                    Err(reason) => return Ok((deny_resp(403, reason), Vec::new())),
                };
            if Path::new(&path).is_file()
                && let Err(reason) = check_ransomware_guard(&state, &ctx.caller_node_id, false)
            {
                return Ok((deny_resp(429, reason), Vec::new()));
            }
            let res = tokio::task::spawn_blocking(move || -> Result<(String, String)> {
                verify_no_symlink_in_path(Path::new(&path), &roots, all_drives)?;
                let canon = verify_canonical_within_roots(Path::new(&path), &roots, all_drives)?;
                if let Some(parent) = canon.parent() {
                    fs::create_dir_all(parent)?;
                }
                let part_path = part_file_path_for(&canon, &part_id)?;
                if !part_path.is_file() {
                    if total_size == 0 && canon.is_file() {
                        // Already identical zero-byte file
                    } else if total_size == 0 {
                        File::create(&canon)?;
                    } else {
                        bail!("Missing temp .sppart file for finalize");
                    }
                } else {
                    let mut f = File::open(&part_path)?;
                    let meta_len = f.metadata()?.len();
                    if meta_len != total_size {
                        bail!("Finalize size mismatch: got {meta_len}, expected {total_size}");
                    }
                    let mut hasher = blake3::Hasher::new();
                    let mut buf = vec![0u8; 256 * 1024];
                    loop {
                        let n = f.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        hasher.update(&buf[..n]);
                    }
                    let actual_hex = hasher.finalize().to_hex().to_string();
                    if !expected_blake3.is_empty() && actual_hex != expected_blake3 {
                        bail!("Finalize BLAKE3 mismatch: got {actual_hex}, expected {expected_blake3}");
                    }
                    drop(f);
                    clear_readonly_if_needed(&canon);
                    if canon.exists() {
                        let _ = fs::remove_file(&canon);
                    }
                    fs::rename(&part_path, &canon)?;
                    return Ok((canon.to_string_lossy().to_string(), actual_hex));
                }
                let empty_hex = blake3::hash(&[]).to_hex().to_string();
                Ok((canon.to_string_lossy().to_string(), empty_hex))
            })
            .await?;
            match res {
                Ok((resolved_path, verified_blake3)) => {
                    let receipt = append_custody_receipt(
                        &updater_base_dir(&state),
                        TransferCustodyReceiptDto {
                            receipt_id: String::new(),
                            job_id: job_id.clone(),
                            protocol: PQ_TUNNEL_V2_ALG.to_string(),
                            source_machine: source_machine.clone(),
                            dest_machine: local_machine_label(),
                            path: resolved_path.clone(),
                            total_bytes: total_size,
                            delta_saved_bytes,
                            wire_bytes,
                            file_blake3: verified_blake3.clone(),
                            merkle_root,
                            prev_receipt_hash: String::new(),
                            receipt_hash: String::new(),
                            timestamp_ms: now_unix_ms(),
                        },
                    )
                    .ok();
                    audit_peer_event(
                        &state,
                        &format!("{actor_label}@{}", local_machine_label()),
                        "peer_transfer_received",
                        &resolved_path,
                        serde_json::json!({
                            "job_id": job_id,
                            "source_machine": source_machine,
                            "caller_node_id": ctx.caller_node_id,
                            "alg": PQ_TUNNEL_V2_ALG,
                            "total_size": total_size,
                            "delta_saved_bytes": delta_saved_bytes,
                            "wire_bytes": wire_bytes,
                            "blake3": verified_blake3,
                        }),
                    );
                    Ok((
                        PeerFsRpcResp {
                            ok: true,
                            status_code: 200,
                            resolved_path,
                            verified_blake3,
                            receipt,
                            access_source,
                            ..Default::default()
                        },
                        Vec::new(),
                    ))
                }
                Err(e) => Ok((deny_resp(400, format!("{e:#}")), Vec::new())),
            }
        }
    }
}

pub async fn install_peer_fs_rpc_handler(state: &AppState) {
    let st = state.clone();
    let host_state = Arc::new(Mutex::new(PeerFsHostState::default()));
    state
        .remote_p2p
        .set_peer_fs_handler(Arc::new(move |req, bin_in, ctx| {
            let st_c = st.clone();
            let hs_c = host_state.clone();
            Box::pin(async move { handle_peer_fs_rpc_inner(st_c, hs_c, req, bin_in, ctx).await })
        }))
        .await;
}

// =========================================================================
// Client-side VFS Operations for `peer://` URIs
// =========================================================================

pub async fn peer_vfs_list(state: &AppState, raw_uri: &str, show_hidden: bool) -> Result<ListDirResponse> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    if path.is_empty() || path == "@drives" {
        let (resp, _, route) = state
            .remote_p2p
            .call_peer_fs(&node_id, PeerFsRpcReq { op: PeerFsRpcOp::ListDrives }, Vec::new())
            .await?;
        if !resp.ok {
            bail!("{}", resp.error);
        }
        let entries = resp
            .drives
            .into_iter()
            .map(|d| FileEntry {
                name: d.label,
                path: clean_host_path(&d.mount_path),
                uri: format_peer_uri(&node_id, &d.mount_path),
                is_dir: true,
                size: d.available_bytes,
                modified_ms: 0,
                extension: String::new(),
                is_archive: false,
                readonly: false,
                blake3: None,
                badges: EntryBadges {
                    share_mode: Some(format!("pq:{route}")),
                    ..Default::default()
                },
            })
            .collect();
        return Ok(ListDirResponse {
            uri: format_peer_uri(&node_id, "@drives"),
            parent_uri: None,
            focus_name: None,
            entries,
        });
    }

    let (resp, _, route) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::ListDir { path, show_hidden },
            },
            Vec::new(),
        )
        .await?;
    if !resp.ok {
        bail!("{}", resp.error);
    }
    let entries = resp
        .entries
        .into_iter()
        .map(|e| FileEntry {
            name: e.name,
            path: e.path.clone(),
            uri: format_peer_uri(&node_id, &e.path),
            is_dir: e.is_dir,
            size: e.size,
            modified_ms: e.modified_ms,
            extension: e.extension,
            is_archive: false,
            readonly: false,
            blake3: None,
            badges: EntryBadges {
                share_mode: Some(format!("pq:{route}")),
                ..Default::default()
            },
        })
        .collect();
    let parent_uri = resp.parent_path.map(|p| format_peer_uri(&node_id, &p));
    Ok(ListDirResponse {
        uri: format_peer_uri(&node_id, &resp.resolved_path),
        parent_uri,
        focus_name: None,
        entries,
    })
}

pub async fn peer_vfs_mkdir(state: &AppState, raw_uri: &str) -> Result<String> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    let (resp, _, _) = state
        .remote_p2p
        .call_peer_fs(&node_id, PeerFsRpcReq { op: PeerFsRpcOp::Mkdir { path } }, Vec::new())
        .await?;
    if !resp.ok {
        bail!("{}", resp.error);
    }
    Ok(format_peer_uri(&node_id, &resp.resolved_path))
}

pub async fn peer_vfs_rename(state: &AppState, from_uri: &str, to_uri: &str) -> Result<String> {
    let (n1, p1) = parse_peer_uri(from_uri)?;
    let (n2, p2) = parse_peer_uri(to_uri)?;
    if n1 != n2 {
        bail!("Cannot rename directly across different peers; use CopyPass Move instead.");
    }
    let (resp, _, _) = state
        .remote_p2p
        .call_peer_fs(
            &n1,
            PeerFsRpcReq {
                op: PeerFsRpcOp::Rename { from: p1, to: p2 },
            },
            Vec::new(),
        )
        .await?;
    if !resp.ok {
        bail!("{}", resp.error);
    }
    Ok(format_peer_uri(&n1, &resp.resolved_path))
}

pub async fn peer_vfs_delete(state: &AppState, raw_uri: &str) -> Result<()> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    let (resp, _, _) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::Delete {
                    path,
                    recursive: true,
                },
            },
            Vec::new(),
        )
        .await?;
    if !resp.ok {
        bail!("{}", resp.error);
    }
    Ok(())
}

// =========================================================================
// `GET /api/mesh/machines` — Machine & Drive Picker API
// =========================================================================

pub async fn invalidate_mesh_cache() {
    let mut guard = mesh_cache().write().await;
    guard.fetched_at_ms = 0;
}

fn norm_host_key(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    s.strip_suffix(".local").unwrap_or(&s).to_string()
}

fn mime_hint_for_ext(name: &str) -> String {
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "json" => "application/json",
        "yaml" | "yml" => "application/yaml",
        "toml" => "application/toml",
        "csv" => "text/csv",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "application/javascript",
        "ts" | "tsx" => "text/typescript",
        "rs" => "text/x-rust",
        "py" => "text/x-python",
        "sh" | "zsh" => "text/x-shellscript",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub fn spawn_peer_mesh_warmer(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        loop {
            if *stop_rx.borrow() {
                break;
            }
            if state.auth.status().await.authenticated {
                let _ = mesh_machines_handler(
                    State(state.clone()),
                    Query(MeshMachinesQuery { refresh: false }),
                )
                .await;
            }
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            }
        }
    });
}

async fn walk_peer_dir_bounded(
    state: &AppState,
    node_id: &str,
    root_path: &str,
    skip_hidden: bool,
    max_entries: usize,
    deadline: Instant,
) -> Result<(usize, u64, bool)> {
    let mut stack = vec![root_path.to_string()];
    let mut file_count = 0usize;
    let mut total_bytes = 0u64;
    let mut visited = 0usize;
    let mut truncated = false;
    while let Some(cur) = stack.pop() {
        if Instant::now() >= deadline || visited >= max_entries {
            truncated = true;
            break;
        }
        let (lr, _, _) = state
            .remote_p2p
            .call_peer_fs(
                node_id,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::ListDir {
                        path: cur,
                        show_hidden: !skip_hidden,
                    },
                },
                Vec::new(),
            )
            .await?;
        if !lr.ok {
            bail!("{}", lr.error);
        }
        for ent in lr.entries {
            visited += 1;
            if ent.is_dir {
                stack.push(ent.path);
            } else {
                file_count += 1;
                total_bytes = total_bytes.saturating_add(ent.size);
            }
            if visited >= max_entries || Instant::now() >= deadline {
                truncated = true;
                break;
            }
        }
    }
    Ok((file_count, total_bytes, truncated))
}

fn walk_local_dir_bounded(
    root_path: &Path,
    skip_hidden: bool,
    max_entries: usize,
    deadline: Instant,
) -> (usize, u64, bool) {
    let mut stack = vec![root_path.to_path_buf()];
    let mut file_count = 0usize;
    let mut total_bytes = 0u64;
    let mut visited = 0usize;
    let mut truncated = false;
    while let Some(cur) = stack.pop() {
        if Instant::now() >= deadline || visited >= max_entries {
            truncated = true;
            break;
        }
        let Ok(rd) = fs::read_dir(&cur) else { continue };
        for ent in rd.flatten() {
            let fname = ent.file_name().to_string_lossy().to_string();
            if skip_hidden && fname.starts_with('.') {
                continue;
            }
            visited += 1;
            let Ok(meta) = fs::metadata(ent.path()) else { continue };
            if meta.is_dir() {
                stack.push(ent.path());
            } else {
                file_count += 1;
                total_bytes = total_bytes.saturating_add(meta.len());
            }
            if visited >= max_entries || Instant::now() >= deadline {
                truncated = true;
                break;
            }
        }
    }
    (file_count, total_bytes, truncated)
}

pub async fn plan_peer_copypass(
    state: &AppState,
    req: filepass_core::CopyPassPlanRequest,
) -> Result<filepass_core::CopyPassPlanResponse> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let dest_trimmed = req.dest_dir.trim().to_string();
    let (dest_free_bytes, dest_total_bytes, dest_volume_label) = if is_peer_uri(&dest_trimmed) {
        let (nid, path) = parse_peer_uri(&dest_trimmed)?;
        let stat_path = if path == "@drives" { "/".to_string() } else { path };
        let (sr, _, route) = state
            .remote_p2p
            .call_peer_fs(
                &nid,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::Stat { path: stat_path },
                },
                Vec::new(),
            )
            .await?;
        if !sr.ok {
            bail!("{}", sr.error);
        }
        let st = sr.stat.unwrap_or_default();
        (
            st.available_bytes,
            st.total_bytes,
            format!(
                "{} ({} · PQ)",
                peer_machine_display(&nid, state.remote_p2p.node_id(), &local_machine_label()),
                route.to_uppercase()
            ),
        )
    } else {
        let local_dest = VfsUri::parse(&dest_trimmed)
            .ok()
            .and_then(|u| u.as_local_path())
            .unwrap_or_else(|| PathBuf::from(&dest_trimmed));
        let ds = clean_host_path(&local_dest.to_string_lossy());
        let vol = tokio::task::spawn_blocking(filepass_vfs::list_volumes)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter(|v| path_is_within_root(&ds, &clean_host_path(&v.mount_path)))
            .max_by_key(|v| v.mount_path.len());
        (
            vol.as_ref().map(|v| v.available_bytes).unwrap_or(0),
            vol.as_ref().map(|v| v.total_bytes).unwrap_or(0),
            vol.map(|v| v.label).unwrap_or_else(local_machine_label),
        )
    };

    let mut effective_sources: Vec<String> = req
        .sources
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if req.expand_single_dir && effective_sources.len() == 1 {
        let s0 = effective_sources[0].clone();
        if is_peer_uri(&s0) {
            if let Ok((nid, path)) = parse_peer_uri(&s0)
                && let Ok((lr, _, _)) = state
                    .remote_p2p
                    .call_peer_fs(
                        &nid,
                        PeerFsRpcReq {
                            op: PeerFsRpcOp::ListDir {
                                path,
                                show_hidden: !req.skip_hidden_system,
                            },
                        },
                        Vec::new(),
                    )
                    .await
                && lr.ok
            {
                effective_sources = lr
                    .entries
                    .into_iter()
                    .map(|e| format_peer_uri(&nid, &e.path))
                    .collect();
            }
        } else if let Some(lp) = VfsUri::parse(&s0).ok().and_then(|u| u.as_local_path())
            && lp.is_dir()
            && let Ok(rd) = fs::read_dir(&lp)
        {
            effective_sources = rd
                .flatten()
                .filter_map(|e| {
                    let fname = e.file_name().to_string_lossy().to_string();
                    if req.skip_hidden_system && fname.starts_with('.') {
                        None
                    } else {
                        Some(VfsUri::local(&e.path()).raw)
                    }
                })
                .collect();
        }
    }

    let mut items = Vec::with_capacity(effective_sources.len());
    let mut total_files = 0usize;
    let mut total_bytes = 0u64;
    let mut scan_truncated = false;

    for src in effective_sources {
        if is_peer_uri(&src) {
            let (nid, path) = parse_peer_uri(&src)?;
            let (sr, _, _) = state
                .remote_p2p
                .call_peer_fs(
                    &nid,
                    PeerFsRpcReq {
                        op: PeerFsRpcOp::Stat { path: path.clone() },
                    },
                    Vec::new(),
                )
                .await?;
            if !sr.ok {
                continue;
            }
            let st = sr.stat.unwrap_or_default();
            let name = remote_basename(&path);
            let (fc, sz, trunc) = if st.is_dir {
                walk_peer_dir_bounded(state, &nid, &path, req.skip_hidden_system, 5_000, deadline)
                    .await
                    .unwrap_or((0, 0, true))
            } else {
                (1, st.size, false)
            };
            total_files += fc;
            total_bytes = total_bytes.saturating_add(sz);
            scan_truncated |= trunc;
            items.push(filepass_core::CopyPassPlanItem {
                uri: src,
                path,
                name,
                is_dir: st.is_dir,
                file_count: fc,
                size_bytes: sz,
                has_children: st.is_dir,
                scan_truncated: trunc,
            });
        } else {
            let lp = VfsUri::parse(&src)
                .ok()
                .and_then(|u| u.as_local_path())
                .unwrap_or_else(|| PathBuf::from(&src));
            let meta = match fs::metadata(&lp) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_dir = meta.is_dir();
            let name = lp
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            let (fc, sz, trunc) = if is_dir {
                walk_local_dir_bounded(&lp, req.skip_hidden_system, 50_000, deadline)
            } else {
                (1, meta.len(), false)
            };
            total_files += fc;
            total_bytes = total_bytes.saturating_add(sz);
            scan_truncated |= trunc;
            items.push(filepass_core::CopyPassPlanItem {
                uri: src,
                path: clean_host_path(&lp.to_string_lossy()),
                name,
                is_dir,
                file_count: fc,
                size_bytes: sz,
                has_children: is_dir,
                scan_truncated: trunc,
            });
        }
    }

    let enough_space = dest_free_bytes == 0 || dest_free_bytes >= total_bytes;
    Ok(filepass_core::CopyPassPlanResponse {
        items,
        total_files,
        total_bytes,
        dest_dir: dest_trimmed,
        dest_free_bytes,
        dest_total_bytes,
        dest_volume_label,
        enough_space,
        scan_truncated,
    })
}

pub async fn peer_ops_inspect(
    state: &AppState,
    raw_uri: &str,
    with_hash: bool,
) -> Result<filepass_ops::FileInspectResponse> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    let (sr, _, _) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::Stat { path: path.clone() },
            },
            Vec::new(),
        )
        .await?;
    if !sr.ok {
        bail!("{}", sr.error);
    }
    let st = sr.stat.context("Missing stat payload from peer")?;
    let name = remote_basename(&st.path);
    let size = if st.is_dir {
        let deadline = Instant::now() + Duration::from_secs(5);
        let (_, total_bytes, _) =
            walk_peer_dir_bounded(state, &node_id, &st.path, false, 5_000, deadline).await?;
        total_bytes
    } else {
        st.size
    };
    let blake3 = if !st.is_dir && with_hash && st.size <= 64 * 1024 * 1024 {
        let (mr, _, _) = state
            .remote_p2p
            .call_peer_fs(
                &node_id,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::BlockManifest {
                        path: st.path.clone(),
                        block_size: choose_block_size(st.size),
                        part_id: String::new(),
                        use_fastcdc: false,
                    },
                },
                Vec::new(),
            )
            .await?;
        if mr.ok {
            mr.manifest.map(|m| m.full_blake3).filter(|h| !h.is_empty())
        } else {
            None
        }
    } else {
        None
    };

    Ok(filepass_ops::FileInspectResponse {
        uri: raw_uri.to_string(),
        name,
        size,
        modified_ms: st.modified_ms,
        is_dir: st.is_dir,
        blake3,
        exif: None,
        line_count: None,
    })
}

pub async fn peer_vfs_read_raw(
    state: &AppState,
    raw_uri: &str,
    max_bytes: usize,
) -> Result<(Vec<u8>, String)> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    let (sr, _, _) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::Stat { path: path.clone() },
            },
            Vec::new(),
        )
        .await?;
    if !sr.ok {
        bail!("{}", sr.error);
    }
    let st = sr.stat.context("Missing stat payload from peer")?;
    if st.is_dir {
        bail!("A kijelölt elem mappa — nyisd meg dupla kattintással.");
    }
    let cap = max_bytes.min(16 * 1024 * 1024) as u64;
    if st.size > cap {
        bail!(
            "A távoli fájl túl nagy a közvetlen előnézethez ({} MB > {} MB).",
            st.size / (1024 * 1024),
            cap / (1024 * 1024)
        );
    }
    let name = remote_basename(&st.path);
    let mime = mime_hint_for_ext(&name);
    if st.size == 0 {
        return Ok((Vec::new(), mime));
    }

    let (sess, _) = establish_pq_session(state, &node_id).await?;
    let path_hash = hash_path_hex(&st.path);
    let chunk_cap: u64 = 2 * 1024 * 1024;
    let mut out = Vec::with_capacity(st.size as usize);
    let mut offset: u64 = 0;
    let mut counter: u64 = 0;

    while offset < st.size {
        let len = (st.size - offset).min(chunk_cap) as u32;
        let epoch = (offset / PQ_REKEY_BYTES) as u32;
        let (rr, bin_out, _) = state
            .remote_p2p
            .call_peer_fs(
                &node_id,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::ReadBlock {
                        session_id: sess.session_id.clone(),
                        path: st.path.clone(),
                        path_hash: path_hash.clone(),
                        offset,
                        len,
                        epoch,
                        counter,
                        accept_lz4: sess.negotiated_codec == "lz4",
                    },
                },
                Vec::new(),
            )
            .await?;
        if !rr.ok {
            bail!("{}", rr.error);
        }
        let opened = open_tunnel_block(
            &sess,
            &path_hash,
            offset,
            rr.uncompressed_len,
            rr.compressed,
            rr.epoch,
            rr.counter,
            &bin_out,
        )?;
        let raw = decompress_block_v2(&opened, rr.compressed, &rr.codec, rr.uncompressed_len as usize)?;
        if raw.is_empty() {
            break;
        }
        offset = offset.saturating_add(raw.len() as u64);
        out.extend_from_slice(&raw);
        counter = counter.saturating_add(1);
    }

    Ok((out, mime))
}

pub async fn peer_vfs_preview(
    state: &AppState,
    raw_uri: &str,
) -> Result<filepass_core::PreviewPayload> {
    let (node_id, path) = parse_peer_uri(raw_uri)?;
    let (sr, _, _) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::Stat { path: path.clone() },
            },
            Vec::new(),
        )
        .await?;
    if !sr.ok {
        bail!("{}", sr.error);
    }
    let st = sr.stat.context("Missing stat payload from peer")?;
    if st.is_dir {
        bail!("A kijelölt elem mappa — nyisd meg dupla kattintással.");
    }
    let name = remote_basename(&st.path);
    let mime_hint = mime_hint_for_ext(&name);
    let cap: u64 = 512 * 1024;
    let read_len = st.size.min(cap) as u32;
    if read_len == 0 {
        return Ok(filepass_core::PreviewPayload {
            uri: raw_uri.to_string(),
            name,
            size: 0,
            mime_hint,
            is_text: true,
            text_preview: Some(String::new()),
            truncated: false,
        });
    }
    let (sess, _) = establish_pq_session(state, &node_id).await?;
    let path_hash = hash_path_hex(&st.path);
    let (rr, bin_out, _) = state
        .remote_p2p
        .call_peer_fs(
            &node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::ReadBlock {
                    session_id: sess.session_id.clone(),
                    path: st.path.clone(),
                    path_hash: path_hash.clone(),
                    offset: 0,
                    len: read_len,
                    epoch: 0,
                    counter: 0,
                    accept_lz4: sess.negotiated_codec == "lz4",
                },
            },
            Vec::new(),
        )
        .await?;
    if !rr.ok {
        bail!("{}", rr.error);
    }
    let opened = open_tunnel_block(
        &sess,
        &path_hash,
        0,
        rr.uncompressed_len,
        rr.compressed,
        rr.epoch,
        rr.counter,
        &bin_out,
    )?;
    let raw = decompress_block_v2(&opened, rr.compressed, &rr.codec, rr.uncompressed_len as usize)?;
    let is_text = !raw.contains(&0) && std::str::from_utf8(&raw).is_ok();
    let text_preview = if is_text {
        String::from_utf8(raw).ok()
    } else {
        None
    };
    Ok(filepass_core::PreviewPayload {
        uri: raw_uri.to_string(),
        name,
        size: st.size,
        mime_hint,
        is_text,
        text_preview,
        truncated: st.size > cap,
    })
}

pub async fn mesh_machines_handler(
    State(state): State<AppState>,
    Query(q): Query<MeshMachinesQuery>,
) -> Response {
    let now = now_unix_ms();
    if !q.refresh {
        let guard = mesh_cache().read().await;
        if !guard.items.is_empty() && now.saturating_sub(guard.fetched_at_ms) < MESH_CACHE_TTL_MS {
            return Json(guard.items.clone()).into_response();
        }
    }

    let self_name = local_machine_label();
    let self_node_id = state.remote_p2p.node_id().to_string();
    let self_os = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    let local_vols = tokio::task::spawn_blocking(filepass_vfs::list_volumes)
        .await
        .unwrap_or_default();
    let self_drives: Vec<MeshMachineDriveDto> = local_vols
        .into_iter()
        .map(|v| MeshMachineDriveDto {
            id: v.id,
            label: v.label,
            mount_path: v.mount_path,
            uri: v.uri,
            total_bytes: v.total_bytes,
            free_bytes: v.available_bytes,
            is_online: true,
            is_removable: v.is_removable,
            is_folder_grant: false,
            allowed_actions: vec![
                "list".into(),
                "read".into(),
                "write".into(),
                "mkdir".into(),
                "delete".into(),
                "delta_sync".into(),
            ],
            expires_at_ms: 0,
        })
        .collect();

    let mut machines: Vec<MeshMachinePickerDto> = vec![MeshMachinePickerDto {
        key: "self".to_string(),
        node_id: self_node_id.clone(),
        name: self_name.clone(),
        hostname: self_name.clone(),
        os: self_os,
        is_self: true,
        online: true,
        connection_kind: "local".to_string(),
        rtt_ms: Some(0),
        access_kind: "self".to_string(),
        pq_alg: PQ_TUNNEL_ALG.to_string(),
        drives: self_drives,
    }];

    let live_auth = state.auth.status().await;
    if !live_auth.authenticated {
        let mut guard = mesh_cache().write().await;
        guard.fetched_at_ms = now;
        guard.items = machines.clone();
        return Json(machines).into_response();
    }

    if q.refresh {
        let _ = crate::pull_profile_cloud_if_stale(&state, 10_000).await;
    }

    if state
        .remote_p2p
        .auth_context(None, None)
        .await
        .account_hash
        .is_empty()
    {
        let _ = crate::suite::sync_remote_identity_once(&state).await;
    }

    let devices_dir = state.vault.list_devices().unwrap_or_default();
    let sync_dash = state.sync.dashboard().await.ok();
    let sync_root = sync_dash
        .as_ref()
        .and_then(|sd| {
            let p = PathBuf::from(&sd.sync_dir);
            if p.is_dir() { Some(p) } else { None }
        });
    let discovered = state.remote_p2p.discover_peers(sync_root.as_deref()).await;
    let mesh_records = state.remote_p2p.snapshot_mesh_records().await;
    let role_assignments = state.vault.list_role_assignments().unwrap_or_default();

    struct ProbeCandidate {
        node_id: String,
        name: String,
        hostname: String,
        os: String,
        hint_transport: String,
        rtt_ms: Option<u64>,
        hint_online: bool,
    }

    let mut candidates: std::collections::BTreeMap<String, ProbeCandidate> =
        std::collections::BTreeMap::new();
    let mut upsert_candidate = |c: ProbeCandidate| {
        if c.node_id.is_empty() || c.node_id == self_node_id || !is_valid_iroh_node_id(&c.node_id)
        {
            return;
        }
        candidates
            .entry(c.node_id.clone())
            .and_modify(|ex| {
                if !c.name.is_empty() && ex.name.is_empty() {
                    ex.name = c.name.clone();
                }
                if !c.hostname.is_empty() && ex.hostname.is_empty() {
                    ex.hostname = c.hostname.clone();
                }
                if !c.os.is_empty() && ex.os.is_empty() {
                    ex.os = c.os.clone();
                }
                if ex.rtt_ms.is_none() {
                    ex.rtt_ms = c.rtt_ms;
                }
                if c.hint_online {
                    ex.hint_online = true;
                }
                if c.hint_transport == "lan" {
                    ex.hint_transport = "lan".to_string();
                }
            })
            .or_insert(c);
    };

    // 1. LAN UDP + .skillpass-remote-nodes/*.json discovered peers
    for peer in discovered {
        let dev_meta = devices_dir.iter().find(|d| {
            (!d.remote_node_id.is_empty() && d.remote_node_id == peer.node_id)
                || (!d.peer_id.is_empty() && d.peer_id == peer.node_id)
                || d.device_name.eq_ignore_ascii_case(&peer.device_name)
        });
        let display_name = dev_meta
            .map(|d| d.custom_name.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&peer.device_name)
            .to_string();
        let rtt_ms = sync_dash.as_ref().and_then(|sd| {
            sd.peers
                .iter()
                .find(|sp| {
                    sp.endpoint_id == peer.node_id
                        || sp.device_name.eq_ignore_ascii_case(&peer.device_name)
                })
                .and_then(|sp| sp.rtt_ms)
        });
        upsert_candidate(ProbeCandidate {
            node_id: peer.node_id,
            name: display_name,
            hostname: peer.device_name,
            os: peer.os,
            hint_transport: peer.transport,
            rtt_ms,
            hint_online: now.saturating_sub(peer.last_seen_ms) < 45_000,
        });
    }

    // 2. Static / VPN mesh records
    for rec in mesh_records {
        let dev_meta = devices_dir.iter().find(|d| {
            (!d.remote_node_id.is_empty() && d.remote_node_id == rec.node_id)
                || (!d.peer_id.is_empty() && d.peer_id == rec.node_id)
                || (!rec.label.is_empty() && d.device_name.eq_ignore_ascii_case(&rec.label))
        });
        let display_name = dev_meta
            .map(|d| d.custom_name.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| (!rec.label.is_empty()).then_some(rec.label.as_str()))
            .unwrap_or("Mesh Peer")
            .to_string();
        let hostname = if !rec.label.is_empty() {
            rec.label
        } else {
            dev_meta
                .map(|d| d.device_name.clone())
                .unwrap_or_else(|| format!("mesh-{}", &rec.node_id[..8]))
        };
        upsert_candidate(ProbeCandidate {
            node_id: rec.node_id,
            name: display_name,
            hostname,
            os: dev_meta.map(|d| d.os.clone()).unwrap_or_default(),
            hint_transport: "lan".to_string(),
            rtt_ms: None,
            hint_online: true,
        });
    }

    // 3. SkillPass.space Cloud-synced devices with remote_node_id
    for d in &devices_dir {
        if d.device_name.eq_ignore_ascii_case(&self_name) {
            continue;
        }
        let nid = d.remote_node_id.trim();
        if !is_valid_iroh_node_id(nid) || nid == self_node_id {
            continue;
        }
        let display_name = if !d.custom_name.trim().is_empty() {
            d.custom_name.trim().to_string()
        } else {
            d.device_name.clone()
        };
        let rtt_ms = sync_dash.as_ref().and_then(|sd| {
            sd.peers
                .iter()
                .find(|sp| {
                    (!d.peer_id.is_empty() && sp.endpoint_id == d.peer_id)
                        || sp.device_name.eq_ignore_ascii_case(&d.device_name)
                })
                .and_then(|sp| sp.rtt_ms)
        });
        upsert_candidate(ProbeCandidate {
            node_id: nid.to_string(),
            name: display_name,
            hostname: d.device_name.clone(),
            os: d.os.clone(),
            hint_transport: "wan_p2p".to_string(),
            rtt_ms,
            hint_online: d.last_seen_ms > 0 && now.saturating_sub(d.last_seen_ms) < 5 * 60_000,
        });
    }

    // 4. RolePass assignments referencing explicit 64-hex Iroh EndpointIds
    for ra in &role_assignments {
        for mid in &ra.machine_ids {
            let trimmed = mid.trim();
            if is_valid_iroh_node_id(trimmed) && trimmed != self_node_id {
                upsert_candidate(ProbeCandidate {
                    node_id: trimmed.to_string(),
                    name: format!("RolePass ({})", &trimmed[..8]),
                    hostname: trimmed.to_string(),
                    os: String::new(),
                    hint_transport: "wan_p2p".to_string(),
                    rtt_ms: None,
                    hint_online: false,
                });
            }
        }
    }

    let mut seen_nodes: HashSet<String> = HashSet::new();
    let mut seen_peer_ids: HashSet<String> = HashSet::new();
    let mut seen_names: HashSet<String> = HashSet::new();
    if !self_node_id.is_empty() {
        seen_nodes.insert(self_node_id.clone());
    }
    if let Some(ref sd) = sync_dash {
        let self_ep = sd.status.endpoint_id.trim();
        if !self_ep.is_empty() {
            seen_peer_ids.insert(self_ep.to_string());
        }
        let sd_dev = norm_host_key(&sd.device_name);
        if !sd_dev.is_empty() {
            seen_names.insert(sd_dev);
        }
    }
    seen_names.insert(norm_host_key(&self_name));

    // Probe all candidate peers in parallel with 10s per-peer timeout for cold WAN/Relay handshakes
    let mut join_set = tokio::task::JoinSet::new();
    for (_k, cand) in candidates {
        if seen_names.contains(&norm_host_key(&cand.hostname)) {
            continue;
        }
        seen_nodes.insert(cand.node_id.clone());
        seen_names.insert(norm_host_key(&cand.hostname));
        if let Some(dm) = devices_dir.iter().find(|d| {
            (!d.remote_node_id.is_empty() && d.remote_node_id == cand.node_id)
                || d.device_name.eq_ignore_ascii_case(&cand.hostname)
        }) {
            if !dm.peer_id.trim().is_empty() {
                seen_peer_ids.insert(dm.peer_id.trim().to_string());
            }
            seen_names.insert(norm_host_key(&dm.device_name));
        }
        let p2p_c = state.remote_p2p.clone();
        join_set.spawn(async move {
            let nid = cand.node_id.clone();
            let probe = tokio::time::timeout(
                Duration::from_secs(10),
                p2p_c.call_peer_fs(
                    &nid,
                    PeerFsRpcReq {
                        op: PeerFsRpcOp::ListDrives,
                    },
                    Vec::new(),
                ),
            )
            .await;
            (cand, probe)
        });
    }

    while let Some(joined) = join_set.join_next().await {
        let Ok((cand, probe)) = joined else { continue };
        match probe {
            Ok(Ok((pfs_resp, _, route))) => {
                if pfs_resp.ok {
                    let access_kind = if pfs_resp.access_source == "rolepass" {
                        "rolepass_grant".to_string()
                    } else {
                        "same_skillpass_id".to_string()
                    };
                    let nid = cand.node_id.clone();
                    let drives = pfs_resp
                        .drives
                        .into_iter()
                        .map(|d| MeshMachineDriveDto {
                            id: d.id,
                            label: d.label,
                            mount_path: clean_host_path(&d.mount_path),
                            uri: format_peer_uri(&nid, &d.mount_path),
                            total_bytes: d.total_bytes,
                            free_bytes: d.available_bytes,
                            is_online: true,
                            is_removable: d.is_removable,
                            is_folder_grant: d.is_folder_grant,
                            allowed_actions: d.allowed_actions,
                            expires_at_ms: d.expires_at_ms,
                        })
                        .collect();
                    let conn_kind = if route.is_empty() {
                        cand.hint_transport
                    } else {
                        route
                    };
                    machines.push(MeshMachinePickerDto {
                        key: cand.node_id.clone(),
                        node_id: cand.node_id,
                        name: cand.name,
                        hostname: cand.hostname,
                        os: cand.os,
                        is_self: false,
                        online: true,
                        connection_kind: conn_kind,
                        rtt_ms: cand.rtt_ms,
                        access_kind,
                        pq_alg: PQ_TUNNEL_ALG.to_string(),
                        drives,
                    });
                } else if pfs_resp.status_code == 403 {
                    // Caller explicitly has no permission on this peer — omit it
                    continue;
                } else {
                    machines.push(MeshMachinePickerDto {
                        key: cand.node_id.clone(),
                        node_id: cand.node_id,
                        name: cand.name,
                        hostname: cand.hostname,
                        os: cand.os,
                        is_self: false,
                        online: false,
                        connection_kind: "offline".to_string(),
                        rtt_ms: cand.rtt_ms,
                        access_kind: "same_skillpass_id".to_string(),
                        pq_alg: PQ_TUNNEL_ALG.to_string(),
                        drives: Vec::new(),
                    });
                }
            }
            _ => {
                machines.push(MeshMachinePickerDto {
                    key: cand.node_id.clone(),
                    node_id: cand.node_id,
                    name: cand.name,
                    hostname: cand.hostname,
                    os: cand.os,
                    is_self: false,
                    online: false,
                    connection_kind: "offline".to_string(),
                    rtt_ms: cand.rtt_ms,
                    access_kind: "same_skillpass_id".to_string(),
                    pq_alg: PQ_TUNNEL_ALG.to_string(),
                    drives: Vec::new(),
                });
            }
        }
    }

    // 5. Remaining offline devices from Cloud directory (not yet publishing remote_node_id)
    for d in devices_dir {
        let norm_name = norm_host_key(&d.device_name);
        if seen_names.contains(&norm_name) {
            continue;
        }
        if !d.remote_node_id.trim().is_empty() && seen_nodes.contains(d.remote_node_id.trim()) {
            continue;
        }
        if !d.peer_id.trim().is_empty()
            && (seen_nodes.contains(d.peer_id.trim()) || seen_peer_ids.contains(d.peer_id.trim()))
        {
            continue;
        }
        seen_names.insert(norm_name);
        if !d.peer_id.trim().is_empty() {
            seen_peer_ids.insert(d.peer_id.trim().to_string());
        }
        machines.push(MeshMachinePickerDto {
            key: if !d.remote_node_id.is_empty() {
                d.remote_node_id.clone()
            } else if !d.peer_id.is_empty() {
                d.peer_id.clone()
            } else {
                d.device_name.clone()
            },
            node_id: d.remote_node_id,
            name: if !d.custom_name.trim().is_empty() {
                d.custom_name
            } else {
                d.device_name.clone()
            },
            hostname: d.device_name,
            os: d.os,
            is_self: false,
            online: false,
            connection_kind: "offline".to_string(),
            rtt_ms: None,
            access_kind: "same_skillpass_id".to_string(),
            pq_alg: PQ_TUNNEL_ALG.to_string(),
            drives: Vec::new(),
        });
    }

    machines.sort_by(|a, b| {
        b.is_self
            .cmp(&a.is_self)
            .then_with(|| b.online.cmp(&a.online))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    {
        let mut guard = mesh_cache().write().await;
        guard.fetched_at_ms = now;
        guard.items = machines.clone();
    }

    Json(machines).into_response()
}

// =========================================================================
// Cross-Machine PQ Delta Transfer Engine (CopyPass + TransferManager)
// =========================================================================

async fn establish_pq_session(state: &AppState, node_id: &str) -> Result<(PqTunnelSession, String)> {
    let (init_resp, _, route) = state
        .remote_p2p
        .call_peer_fs(
            node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::PqTunnelInit,
            },
            Vec::new(),
        )
        .await?;
    if !init_resp.ok {
        bail!("PQ tunnel init failed: {}", init_resp.error);
    }
    let hello = init_resp
        .pq_hello
        .context("Remote peer returned no ML-KEM-768 ServerHello")?;
    let my_acct_hash = state.remote_p2p.auth_context(None, None).await.account_hash;
    if !my_acct_hash.is_empty() && !hello.node_cert_sig.is_empty() {
        let valid_cert = verify_node_cert(
            &my_acct_hash,
            node_id,
            &hello.node_cert_device,
            hello.node_cert_exp_ms,
            &hello.node_cert_sig,
            now_unix_ms(),
        );
        if !valid_cert {
            bail!("Rejected peer {node_id}: invalid or expired SkillPass.ID Node-Cert signature");
        }
    }
    let caller_id = state.remote_p2p.node_id().to_string();
    let (session, finish) = client_finish_handshake(&hello, &caller_id, node_id)?;
    let (fin_resp, _, fin_route) = state
        .remote_p2p
        .call_peer_fs(
            node_id,
            PeerFsRpcReq {
                op: PeerFsRpcOp::PqTunnelFinish { finish },
            },
            Vec::new(),
        )
        .await?;
    if !fin_resp.ok {
        bail!("PQ tunnel finish failed: {}", fin_resp.error);
    }
    Ok((session, if !fin_route.is_empty() { fin_route } else { route }))
}

struct PlannedPeerFile {
    source_uri: String,
    dest_uri: String,
    size: u64,
    modified_ms: u64,
}

async fn expand_peer_or_local_source(
    state: &AppState,
    src_uri: &str,
    dest_dir_uri: &str,
    skip_hidden: bool,
    out: &mut Vec<PlannedPeerFile>,
) -> Result<()> {
    if is_peer_uri(src_uri) {
        let (node_id, path) = parse_peer_uri(src_uri)?;
        let (st_resp, _, _) = state
            .remote_p2p
            .call_peer_fs(
                &node_id,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::Stat { path: path.clone() },
                },
                Vec::new(),
            )
            .await?;
        if !st_resp.ok {
            bail!("{}", st_resp.error);
        }
        let stat = st_resp.stat.context("Missing stat")?;
        if !stat.exists {
            bail!("Remote source does not exist: {src_uri}");
        }
        let name = remote_basename(&path);
        if stat.is_dir {
            let mut stack: Vec<(String, String)> = vec![(path, join_dest_uri(dest_dir_uri, &name))];
            while let Some((cur_src, cur_dst)) = stack.pop() {
                let (lr, _, _) = state
                    .remote_p2p
                    .call_peer_fs(
                        &node_id,
                        PeerFsRpcReq {
                            op: PeerFsRpcOp::ListDir {
                                path: cur_src,
                                show_hidden: !skip_hidden,
                            },
                        },
                        Vec::new(),
                    )
                    .await?;
                if !lr.ok {
                    bail!("{}", lr.error);
                }
                for ent in lr.entries {
                    let child_dst = join_dest_uri(&cur_dst, &ent.name);
                    if ent.is_dir {
                        stack.push((ent.path, child_dst));
                    } else {
                        out.push(PlannedPeerFile {
                            source_uri: format_peer_uri(&node_id, &ent.path),
                            dest_uri: child_dst,
                            size: ent.size,
                            modified_ms: ent.modified_ms,
                        });
                    }
                }
            }
        } else {
            out.push(PlannedPeerFile {
                source_uri: format_peer_uri(&node_id, &path),
                dest_uri: join_dest_uri(dest_dir_uri, &name),
                size: stat.size,
                modified_ms: stat.modified_ms,
            });
        }
    } else {
        let local_path = VfsUri::parse(src_uri)
            .ok()
            .and_then(|u| u.as_local_path())
            .unwrap_or_else(|| PathBuf::from(src_uri));
        if !local_path.exists() {
            bail!("Local source does not exist: {}", local_path.display());
        }
        let name = local_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string();
        if local_path.is_dir() {
            let mut stack: Vec<(PathBuf, String)> =
                vec![(local_path, join_dest_uri(dest_dir_uri, &name))];
            while let Some((cur_dir, cur_dst)) = stack.pop() {
                for ent in fs::read_dir(&cur_dir)? {
                    let Ok(ent) = ent else { continue };
                    let fname = ent.file_name().to_string_lossy().to_string();
                    if skip_hidden && fname.starts_with('.') {
                        continue;
                    }
                    let meta = ent.metadata()?;
                    let child_dst = join_dest_uri(&cur_dst, &fname);
                    if meta.is_dir() {
                        stack.push((ent.path(), child_dst));
                    } else {
                        out.push(PlannedPeerFile {
                            source_uri: VfsUri::local(&ent.path()).raw,
                            dest_uri: child_dst,
                            size: meta.len(),
                            modified_ms: system_time_ms(meta.modified().ok()),
                        });
                    }
                }
            }
        } else {
            let meta = fs::metadata(&local_path)?;
            out.push(PlannedPeerFile {
                source_uri: VfsUri::local(&local_path).raw,
                dest_uri: join_dest_uri(dest_dir_uri, &name),
                size: meta.len(),
                modified_ms: system_time_ms(meta.modified().ok()),
            });
        }
    }
    Ok(())
}

fn join_dest_uri(base_uri: &str, name: &str) -> String {
    if is_peer_uri(base_uri) {
        if let Ok((nid, path)) = parse_peer_uri(base_uri) {
            return format_peer_uri(&nid, &join_remote_path(&path, name));
        }
    }
    let clean = base_uri.trim_end_matches('/');
    format!("{clean}/{name}")
}

fn peer_machine_display(node_id: &str, self_node_id: &str, self_name: &str) -> String {
    if node_id.is_empty() || node_id == self_node_id {
        self_name.to_string()
    } else {
        format!("peer:{}", &node_id.chars().take(8).collect::<String>())
    }
}

pub fn transfer_uses_peer(req: &CreateTransferRequest) -> bool {
    is_peer_uri(&req.dest_dir) || req.sources.iter().any(|s| is_peer_uri(s))
}

pub async fn preflight_peer_transfer(
    state: &AppState,
    req: &TransferPreflightRequest,
) -> Result<TransferPreflightResponse> {
    let mut planned = Vec::new();
    for src in &req.sources {
        expand_peer_or_local_source(state, src, &req.dest_dir, req.skip_hidden_system, &mut planned).await?;
    }
    let estimated_bytes: u64 = planned.iter().map(|p| p.size).sum();
    let (dest_free_bytes, dest_total_bytes, dest_volume_label) = if is_peer_uri(&req.dest_dir) {
        let (nid, path) = parse_peer_uri(&req.dest_dir)?;
        let (sr, _, route) = state
            .remote_p2p
            .call_peer_fs(&nid, PeerFsRpcReq { op: PeerFsRpcOp::Stat { path } }, Vec::new())
            .await?;
        let st = sr.stat.unwrap_or_default();
        (
            st.available_bytes,
            st.total_bytes,
            format!("{} ({} · PQ)", peer_machine_display(&nid, state.remote_p2p.node_id(), &local_machine_label()), route.to_uppercase()),
        )
    } else {
        (0, 0, local_machine_label())
    };
    let enough_space = dest_free_bytes == 0 || dest_free_bytes >= estimated_bytes;
    Ok(TransferPreflightResponse {
        estimated_files: planned.len(),
        estimated_bytes,
        dest_free_bytes,
        dest_total_bytes,
        enough_space,
        scan_truncated: false,
        dest_volume_label,
        warning: if enough_space {
            None
        } else {
            Some("Nincs elég szabad hely a távoli meghajtón.".to_string())
        },
    })
}

async fn transfer_single_file_pq_delta(
    state: &AppState,
    job_id: &str,
    src_uri: &str,
    dst_uri: &str,
    size: u64,
    modified_ms: u64,
    conflict_policy: ConflictPolicy,
    mode: TransferMode,
    bandwidth_limit_mbps: u32,
    sessions: &Arc<Mutex<HashMap<String, (PqTunnelSession, String)>>>,
    counter_seq: &Arc<AtomicU64>,
    source_machine: &str,
) -> Result<(u64, u64, String, String, bool)> {
    // Returns (delta_saved_bytes, wire_bytes, verified_blake3, route, skipped)
    let block_size = choose_block_size(size);
    let part_id = hash_path_hex(&format!("{src_uri}->{dst_uri}"))[..24].to_string();
    let dst_is_peer = is_peer_uri(dst_uri);
    let src_is_peer = is_peer_uri(src_uri);
    let mut route = "local".to_string();

    let ensure_session = |node_id: String| {
        let st = state.clone();
        let sess_map = sessions.clone();
        async move {
            if let Some(existing) = sess_map.lock().await.get(&node_id).cloned() {
                return Ok::<_, anyhow::Error>(existing);
            }
            let fresh = establish_pq_session(&st, &node_id).await?;
            sess_map.lock().await.insert(node_id, fresh.clone());
            Ok(fresh)
        }
    };

    // 0. Direct peer:// -> peer:// delegation (Machine C pulls directly from Machine B over SP-PQT2)
    if src_is_peer && dst_is_peer {
        if let (Ok((src_node, src_path)), Ok((dst_node, dst_path))) =
            (parse_peer_uri(src_uri), parse_peer_uri(dst_uri))
            && src_node != dst_node
        {
            let cp_str = match conflict_policy {
                ConflictPolicy::Skip => "skip",
                ConflictPolicy::OverwriteNewer => "overwrite_newer",
                ConflictPolicy::Rename => "rename",
                ConflictPolicy::Overwrite => "overwrite",
            };
            let mode_str = if matches!(mode, TransferMode::Move) { "move" } else { "copy" };
            if let Ok((dr, _, _)) = state
                .remote_p2p
                .call_peer_fs(
                    &dst_node,
                    PeerFsRpcReq {
                        op: PeerFsRpcOp::DelegatedPullFile {
                            source_node_id: src_node,
                            source_path: src_path,
                            dest_path: dst_path,
                            conflict_policy: cp_str.to_string(),
                            mode: mode_str.to_string(),
                            job_id: job_id.to_string(),
                            source_machine: source_machine.to_string(),
                        },
                    },
                    Vec::new(),
                )
                .await
                && dr.ok
            {
                return Ok((
                    dr.delta_saved_bytes,
                    dr.wire_bytes,
                    dr.verified_blake3,
                    format!("direct_delegated:{}", dr.route),
                    dr.skipped,
                ));
            }
        }
    }

    // 1. Fetch destination manifest (`.sppart` for resume, else existing dest file for FastCDC/Rsync delta)
    let want_fastcdc = size >= FASTCDC_MIN_FILE_SIZE || size == 0;
    let dest_manifest = if dst_is_peer {
        let (dst_node, dst_path) = parse_peer_uri(dst_uri)?;
        let (_, r) = ensure_session(dst_node.clone()).await?;
        route = r;
        let (mr, _, _) = state
            .remote_p2p
            .call_peer_fs(
                &dst_node,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::BlockManifest {
                        path: dst_path,
                        block_size,
                        part_id: part_id.clone(),
                        use_fastcdc: want_fastcdc,
                    },
                },
                Vec::new(),
            )
            .await?;
        if !mr.ok {
            bail!("{}", mr.error);
        }
        mr.manifest.unwrap_or_default()
    } else {
        let dst_path = VfsUri::parse(dst_uri)
            .ok()
            .and_then(|u| u.as_local_path())
            .unwrap_or_else(|| PathBuf::from(dst_uri));
        tokio::task::spawn_blocking({
            let pid = part_id.clone();
            move || compute_local_block_manifest_ex(&dst_path, block_size, &pid, want_fastcdc)
        })
        .await??
    };

    if dest_manifest.exists
        && !dest_manifest.is_part
        && matches!(conflict_policy, ConflictPolicy::Skip)
    {
        return Ok((size, 0, dest_manifest.full_blake3, route, true));
    }
    if dest_manifest.exists
        && !dest_manifest.is_part
        && matches!(conflict_policy, ConflictPolicy::OverwriteNewer)
        && dest_manifest.modified_ms > modified_ms
        && modified_ms > 0
    {
        return Ok((size, 0, dest_manifest.full_blake3, route, true));
    }

    let src_manifest = if src_is_peer {
        let (src_node, src_path) = parse_peer_uri(src_uri)?;
        let (_, r) = ensure_session(src_node.clone()).await?;
        if route == "local" {
            route = r;
        }
        let (mr, _, _) = state
            .remote_p2p
            .call_peer_fs(
                &src_node,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::BlockManifest {
                        path: src_path,
                        block_size,
                        part_id: String::new(),
                        use_fastcdc: want_fastcdc,
                    },
                },
                Vec::new(),
            )
            .await?;
        if !mr.ok {
            bail!("{}", mr.error);
        }
        mr.manifest.unwrap_or_default()
    } else {
        let src_path = VfsUri::parse(src_uri)
            .ok()
            .and_then(|u| u.as_local_path())
            .unwrap_or_else(|| PathBuf::from(src_uri));
        tokio::task::spawn_blocking(move || compute_local_block_manifest_ex(&src_path, block_size, "", want_fastcdc))
            .await??
    };

    let total_size = src_manifest.size;
    let expected_blake3 = src_manifest.full_blake3.clone();
    let expected_merkle_root = src_manifest.merkle_root.clone();

    let both_fastcdc =
        src_manifest.chunking_mode == "fastcdc" && dest_manifest.chunking_mode == "fastcdc";
    let mut delta_saved_bytes = 0u64;
    let mut missing_blocks = Vec::new();
    let mut assemble_ops = Vec::new();

    if both_fastcdc && dest_manifest.exists {
        let dest_by_hash: HashMap<&str, &PeerBlockHashDto> = dest_manifest
            .blocks
            .iter()
            .map(|b| (b.blake3.as_str(), b))
            .collect();
        for b in &src_manifest.blocks {
            if let Some(db) = dest_by_hash.get(b.blake3.as_str())
                && db.len == b.len
            {
                delta_saved_bytes += b.len as u64;
                assemble_ops.push(LocalChunkCopyOp {
                    src_offset: db.offset,
                    dst_offset: b.offset,
                    len: b.len,
                    expected_blake3: b.blake3.clone(),
                });
            } else {
                missing_blocks.push(b.clone());
            }
        }
    } else {
        let dest_block_map: HashMap<u64, String> = dest_manifest
            .blocks
            .iter()
            .map(|b| (b.offset, b.blake3.clone()))
            .collect();
        for b in &src_manifest.blocks {
            if let Some(dh) = dest_block_map.get(&b.offset)
                && *dh == b.blake3
            {
                delta_saved_bytes += b.len as u64;
            } else {
                missing_blocks.push(b.clone());
            }
        }
    }

    // Apply FastCDC local chunk assembly on receiver before sending missing blocks
    if both_fastcdc && !assemble_ops.is_empty() && !missing_blocks.is_empty() {
        if dst_is_peer {
            let (dst_node, dst_path) = parse_peer_uri(dst_uri)?;
            let _ = state
                .remote_p2p
                .call_peer_fs(
                    &dst_node,
                    PeerFsRpcReq {
                        op: PeerFsRpcOp::AssembleFromLocalChunks {
                            path: dst_path,
                            part_id: part_id.clone(),
                            total_size,
                            ops: assemble_ops.clone(),
                        },
                    },
                    Vec::new(),
                )
                .await;
        } else {
            let dst_path = VfsUri::parse(dst_uri)
                .ok()
                .and_then(|u| u.as_local_path())
                .unwrap_or_else(|| PathBuf::from(dst_uri));
            let pid = part_id.clone();
            let ops_c = assemble_ops.clone();
            let _ = tokio::task::spawn_blocking(move || {
                assemble_local_chunks_sync(&dst_path, &pid, total_size, &ops_c)
            })
            .await;
        }
    } else if both_fastcdc && missing_blocks.is_empty() && dest_manifest.exists && !dest_manifest.is_part {
        // Destination already matches source byte-for-byte via FastCDC content hash
        return Ok((delta_saved_bytes, 0, expected_blake3, route, true));
    }

    let seeded_flag = Arc::new(AtomicBool::new(false));
    let wire_bytes_acc = Arc::new(AtomicU64::new(0));
    let sem = Arc::new(Semaphore::new(PEER_TRANSFER_PARALLELISM));
    let path_hash_src = hash_path_hex(src_uri);
    let path_hash_dst = hash_path_hex(dst_uri);

    // Prepare local `.sppart` if destination is local
    let local_part_path_opt = if !dst_is_peer {
        let dst_path = VfsUri::parse(dst_uri)
            .ok()
            .and_then(|u| u.as_local_path())
            .unwrap_or_else(|| PathBuf::from(dst_uri));
        if let Some(p) = dst_path.parent() {
            fs::create_dir_all(p)?;
        }
        let lp = part_file_path_for(&dst_path, &part_id)?;
        if !lp.exists() && dst_path.is_file() && dest_manifest.exists && !dest_manifest.is_part {
            let _ = fs::copy(&dst_path, &lp);
        }
        let f = OpenOptions::new().create(true).read(true).write(true).open(&lp)?;
        f.set_len(total_size)?;
        Some((dst_path, lp))
    } else {
        None
    };

    // 2. Transfer only missing/changed blocks concurrently (up to 4 parallel streams)
    let mut tasks = tokio::task::JoinSet::new();
    for blk in missing_blocks {
        let permit = sem.clone().acquire_owned().await?;
        let st_c = state.clone();
        let src_u = src_uri.to_string();
        let dst_u = dst_uri.to_string();
        let pid = part_id.clone();
        let ph_src = path_hash_src.clone();
        let ph_dst = path_hash_dst.clone();
        let sess_map = sessions.clone();
        let ctr = counter_seq.clone();
        let wire_acc = wire_bytes_acc.clone();
        let seed_flag = seeded_flag.clone();
        let seed_needed = dest_manifest.exists && !dest_manifest.is_part;

        tasks.spawn(async move {
            let _permit = permit;
            let seq = ctr.fetch_add(1, Ordering::Relaxed);
            let t_start = Instant::now();

            // Read block plaintext (from peer PQ tunnel or local disk)
            let raw = if is_peer_uri(&src_u) {
                let (src_node, src_path) = parse_peer_uri(&src_u)?;
                let (sess, _) = {
                    let g = sess_map.lock().await;
                    g.get(&src_node).cloned().context("Missing source PQ session")?
                };
                let epoch = (seq / ((PQ_REKEY_BYTES / (blk.len.max(1) as u64)).max(1))) as u32;
                let (rr, sealed, _) = st_c
                    .remote_p2p
                    .call_peer_fs(
                        &src_node,
                        PeerFsRpcReq {
                            op: PeerFsRpcOp::ReadBlock {
                                session_id: sess.session_id.clone(),
                                path: src_path,
                                path_hash: ph_src,
                                offset: blk.offset,
                                len: blk.len,
                                epoch,
                                counter: seq,
                                accept_lz4: sess.negotiated_codec == "lz4",
                            },
                        },
                        Vec::new(),
                    )
                    .await?;
                if !rr.ok {
                    bail!("{}", rr.error);
                }
                wire_acc.fetch_add(sealed.len() as u64, Ordering::Relaxed);
                let opened = open_tunnel_block(
                    &sess,
                    &hash_path_hex(&src_u),
                    blk.offset,
                    rr.uncompressed_len,
                    rr.compressed,
                    rr.epoch,
                    rr.counter,
                    &sealed,
                )?;
                decompress_block_v2(&opened, rr.compressed, &rr.codec, rr.uncompressed_len as usize)?
            } else {
                let lp = VfsUri::parse(&src_u)
                    .ok()
                    .and_then(|u| u.as_local_path())
                    .unwrap_or_else(|| PathBuf::from(&src_u));
                tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
                    let mut f = File::open(&lp)?;
                    f.seek(SeekFrom::Start(blk.offset))?;
                    let mut buf = vec![0u8; blk.len as usize];
                    let n = f.read(&mut buf)?;
                    buf.truncate(n);
                    Ok(buf)
                })
                .await??
            };

            let bh = blake3::hash(&raw).to_hex().to_string();

            // Write block (to peer PQ tunnel or local `.sppart`)
            if is_peer_uri(&dst_u) {
                let (dst_node, dst_path) = parse_peer_uri(&dst_u)?;
                let (sess, _) = {
                    let g = sess_map.lock().await;
                    g.get(&dst_node).cloned().context("Missing dest PQ session")?
                };
                let epoch = (seq / ((PQ_REKEY_BYTES / (blk.len.max(1) as u64)).max(1))) as u32;
                let prefer_lz4 = sess.negotiated_codec == "lz4";
                let (payload, compressed, codec) = compress_block_v2(&dst_path, &raw, prefer_lz4);
                let sealed = seal_tunnel_block(
                    &sess,
                    &ph_dst,
                    blk.offset,
                    raw.len() as u32,
                    compressed,
                    epoch,
                    seq,
                    &payload,
                )?;
                let sealed_len = sealed.len() as u64;
                let do_seed = seed_needed && !both_fastcdc && !seed_flag.swap(true, Ordering::SeqCst);
                let (wr, _, _) = st_c
                    .remote_p2p
                    .call_peer_fs(
                        &dst_node,
                        PeerFsRpcReq {
                            op: PeerFsRpcOp::WriteBlock {
                                session_id: sess.session_id.clone(),
                                path: dst_path,
                                path_hash: ph_dst,
                                part_id: pid,
                                total_size,
                                offset: blk.offset,
                                uncompressed_len: raw.len() as u32,
                                compressed,
                                block_blake3: bh,
                                epoch,
                                counter: seq,
                                seed_from_dest: do_seed,
                                codec: codec.to_string(),
                            },
                        },
                        sealed,
                    )
                    .await?;
                if !wr.ok {
                    bail!("{}", wr.error);
                }
                wire_acc.fetch_add(sealed_len, Ordering::Relaxed);
            } else {
                let dst_path = VfsUri::parse(&dst_u)
                    .ok()
                    .and_then(|u| u.as_local_path())
                    .unwrap_or_else(|| PathBuf::from(&dst_u));
                let lp = part_file_path_for(&dst_path, &pid)?;
                tokio::task::spawn_blocking(move || -> Result<()> {
                    let mut f = OpenOptions::new().read(true).write(true).open(&lp)?;
                    f.seek(SeekFrom::Start(blk.offset))?;
                    f.write_all(&raw)?;
                    Ok(())
                })
                .await??;
            }

            // Optional bandwidth pacing
            if bandwidth_limit_mbps > 0 {
                let target_ms = (blk.len as u64 * 8) / (bandwidth_limit_mbps as u64 * 1000).max(1);
                let elapsed_ms = t_start.elapsed().as_millis() as u64;
                if target_ms > elapsed_ms {
                    tokio::time::sleep(Duration::from_millis((target_ms - elapsed_ms).min(2000))).await;
                }
            }
            Ok::<(), anyhow::Error>(())
        });
    }

    while let Some(res) = tasks.join_next().await {
        res??;
    }

    let wire_bytes = wire_bytes_acc.load(Ordering::Relaxed);

    // 3. Atomic Finalize + Full-File BLAKE3 verification
    let verified_blake3 = if dst_is_peer {
        let (dst_node, dst_path) = parse_peer_uri(dst_uri)?;
        let (sess, _) = ensure_session(dst_node.clone()).await?;
        let (fr, _, _) = state
            .remote_p2p
            .call_peer_fs(
                &dst_node,
                PeerFsRpcReq {
                    op: PeerFsRpcOp::FinalizeFile {
                        session_id: sess.session_id,
                        path: dst_path,
                        part_id,
                        total_size,
                        expected_blake3: expected_blake3.clone(),
                        modified_ms,
                        source_machine: source_machine.to_string(),
                        job_id: job_id.to_string(),
                        delta_saved_bytes,
                        wire_bytes,
                        merkle_root: expected_merkle_root.clone(),
                    },
                },
                Vec::new(),
            )
            .await?;
        if !fr.ok {
            bail!("{}", fr.error);
        }
        fr.verified_blake3
    } else {
        let (dst_path, lp) = local_part_path_opt.context("Missing local part path")?;
        tokio::task::spawn_blocking(move || -> Result<String> {
            let mut f = File::open(&lp)?;
            let mut h = blake3::Hasher::new();
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                let n = f.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
            }
            let actual = h.finalize().to_hex().to_string();
            if !expected_blake3.is_empty() && actual != expected_blake3 {
                bail!("Local finalize BLAKE3 mismatch");
            }
            drop(f);
            clear_readonly_if_needed(&dst_path);
            if dst_path.exists() {
                let _ = fs::remove_file(&dst_path);
            }
            fs::rename(&lp, &dst_path)?;
            Ok(actual)
        })
        .await??
    };

    // 4. Move semantics: delete source only AFTER verified finalize!
    if matches!(mode, TransferMode::Move) {
        if src_is_peer {
            let _ = peer_vfs_delete(state, src_uri).await;
        } else if let Some(lp) = VfsUri::parse(src_uri).ok().and_then(|u| u.as_local_path()) {
            clear_readonly_if_needed(&lp);
            let _ = fs::remove_file(&lp);
        }
    }

    Ok((delta_saved_bytes, wire_bytes, verified_blake3, route, false))
}

pub async fn start_peer_transfer_job(
    state: AppState,
    req: CreateTransferRequest,
    actor_sub: Option<String>,
    device_name: Option<String>,
) -> Result<TransferJob> {
    let mut planned = Vec::new();
    for src in &req.sources {
        expand_peer_or_local_source(&state, src, &req.dest_dir, req.options.skip_hidden_system, &mut planned).await?;
    }
    if planned.is_empty() {
        bail!("Nincs átvihető fájl a kijelölt forrás(ok)ban.");
    }

    let self_nid = state.remote_p2p.node_id().to_string();
    let self_name = device_name.clone().unwrap_or_else(local_machine_label);
    let src_machine = req
        .sources
        .first()
        .and_then(|s| parse_peer_uri(s).ok().map(|(n, _)| peer_machine_display(&n, &self_nid, &self_name)))
        .unwrap_or_else(|| self_name.clone());
    let dst_machine = parse_peer_uri(&req.dest_dir)
        .ok()
        .map(|(n, _)| peer_machine_display(&n, &self_nid, &self_name))
        .unwrap_or_else(|| self_name.clone());

    let total_bytes: u64 = planned.iter().map(|p| p.size).sum();
    let items: Vec<TransferItem> = planned
        .iter()
        .map(|p| TransferItem {
            id: new_rand_hex_id(),
            source_path: p.source_uri.clone(),
            dest_path: p.dest_uri.clone(),
            total_bytes: p.size,
            bytes_done: 0,
            status: TransferItemStatus::Pending,
            source_blake3: None,
            dest_blake3: None,
            error: None,
        })
        .collect();

    let job_id = new_rand_hex_id();
    let src_summary = req.sources.first().cloned().unwrap_or_default();
    let dst_summary = req.dest_dir.clone();
    let job = TransferJob {
        id: job_id.clone(),
        mode: req.mode,
        verify_after_copy: true,
        conflict_policy: req.conflict_policy,
        status: TransferJobStatus::Running,
        total_files: items.len(),
        completed_files: 0,
        failed_files: 0,
        skipped_files: 0,
        pending_files: items.len(),
        total_bytes,
        bytes_done: 0,
        speed_bps: 0,
        current_file: None,
        created_at_ms: now_unix_ms(),
        resumable: true,
        label: Some(format!("PQ {src_machine} → {dst_machine}")),
        pause_reason: None,
        dest_dir: Some(dst_summary.clone()),
        source_summary: Some(src_summary.clone()),
        error_groups: Vec::new(),
        options: req.options.clone(),
        items_truncated: false,
        transfer_kind: "cross_machine_pq".to_string(),
        source_machine: src_machine.clone(),
        dest_machine: dst_machine.clone(),
        encryption_alg: PQ_TUNNEL_ALG.to_string(),
        transport_route: "wan_p2p".to_string(),
        delta_saved_bytes: 0,
        wire_bytes: 0,
        items,
    };

    state
        .transfers
        .register_external_job(job.clone(), actor_sub.clone(), device_name, src_summary.clone(), dst_summary.clone())
        .await;

    record_audit_event(
        &state,
        "peer_transfer_started",
        &dst_summary,
        serde_json::json!({
            "job_id": job_id,
            "alg": PQ_TUNNEL_ALG,
            "source_machine": src_machine,
            "dest_machine": dst_machine,
            "files": job.total_files,
            "total_bytes": total_bytes,
        }),
    )
    .await;

    let initial_return = job.clone();
    let st_bg = state.clone();
    tokio::spawn(async move {
        let mut live_job = job;
        let sessions = Arc::new(Mutex::new(HashMap::new()));
        let counter_seq = Arc::new(AtomicU64::new(1));
        let started = Instant::now();
        let mut last_emit = Instant::now();

        for idx in 0..planned.len() {
            if !st_bg.transfers.check_external_control(&live_job.id).await {
                live_job.status = TransferJobStatus::Cancelled;
                break;
            }
            let p = &planned[idx];
            live_job.current_file = Some(remote_basename(&p.source_uri));
            live_job.items[idx].status = TransferItemStatus::Running;
            if last_emit.elapsed() >= Duration::from_millis(120) {
                st_bg.transfers.update_external_job(live_job.clone(), false).await;
            }

            match transfer_single_file_pq_delta(
                &st_bg,
                &live_job.id,
                &p.source_uri,
                &p.dest_uri,
                p.size,
                p.modified_ms,
                req.conflict_policy,
                req.mode,
                req.options.bandwidth_limit_mbps,
                &sessions,
                &counter_seq,
                &src_machine,
            )
            .await
            {
                Ok((saved, wire, blake3_hex, route, skipped)) => {
                    live_job.delta_saved_bytes = live_job.delta_saved_bytes.saturating_add(saved);
                    live_job.wire_bytes = live_job.wire_bytes.saturating_add(wire);
                    if route != "local" {
                        live_job.transport_route = route;
                    }
                    live_job.items[idx].bytes_done = p.size;
                    live_job.items[idx].source_blake3 = Some(blake3_hex.clone());
                    live_job.items[idx].dest_blake3 = Some(blake3_hex);
                    live_job.bytes_done = live_job.bytes_done.saturating_add(p.size);
                    live_job.pending_files = live_job.pending_files.saturating_sub(1);
                    if skipped {
                        live_job.items[idx].status = TransferItemStatus::Skipped;
                        live_job.skipped_files += 1;
                    } else {
                        live_job.items[idx].status = TransferItemStatus::Done;
                        live_job.completed_files += 1;
                    }
                }
                Err(e) => {
                    live_job.items[idx].status = TransferItemStatus::Failed;
                    live_job.items[idx].error = Some(format!("{e:#}"));
                    live_job.failed_files += 1;
                    live_job.pending_files = live_job.pending_files.saturating_sub(1);
                }
            }
            let elapsed_s = started.elapsed().as_secs_f64().max(0.05);
            live_job.speed_bps = (live_job.wire_bytes as f64 / elapsed_s) as u64;
            st_bg.transfers.update_external_job(live_job.clone(), false).await;
            last_emit = Instant::now();
        }

        if live_job.status != TransferJobStatus::Cancelled {
            live_job.status = if live_job.failed_files > 0 {
                TransferJobStatus::CompletedWithErrors
            } else {
                TransferJobStatus::Completed
            };
        }
        live_job.current_file = None;
        let final_status = format!("{:?}", live_job.status);
        let final_saved = live_job.delta_saved_bytes;
        let final_wire = live_job.wire_bytes;
        let final_route = live_job.transport_route.clone();
        st_bg.transfers.complete_external_job(live_job).await;
        audit_peer_event(
            &st_bg,
            &format!("{}@{}", actor_sub.as_deref().unwrap_or("local"), self_name),
            "peer_transfer_completed",
            &dst_summary,
            serde_json::json!({
                "job_id": job_id,
                "status": final_status,
                "alg": PQ_TUNNEL_ALG,
                "route": final_route,
                "source_machine": src_machine,
                "dest_machine": dst_machine,
                "delta_saved_bytes": final_saved,
                "wire_bytes": final_wire,
            }),
        );
    });

    Ok(initial_return)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_peer_uri_posix_and_windows() {
        let (n1, p1) = parse_peer_uri("peer://abc123/Volumes/EVERAI2601/Projektek").unwrap();
        assert_eq!(n1, "abc123");
        assert_eq!(p1, "/Volumes/EVERAI2601/Projektek");

        let (n2, p2) = parse_peer_uri("peer://winnode/D:/Projects/Demo").unwrap();
        assert_eq!(n2, "winnode");
        assert_eq!(p2, "D:/Projects/Demo");

        let (n3, p3) = parse_peer_uri("peer://winnode/D:\\Projects\\Demo").unwrap();
        assert_eq!(n3, "winnode");
        assert_eq!(p3, "D:/Projects/Demo");

        let (n4, p4) = parse_peer_uri("peer://macnode/").unwrap();
        assert_eq!(n4, "macnode");
        assert_eq!(p4, "/");

        let (n5, p5) = parse_peer_uri("peer://macnode/@drives").unwrap();
        assert_eq!(n5, "macnode");
        assert_eq!(p5, "@drives");

        let (n6, p6) = parse_peer_uri("peer://macnode").unwrap();
        assert_eq!(n6, "macnode");
        assert_eq!(p6, "@drives");
    }

    #[test]
    fn test_clean_host_path_windows_verbatim_and_bare_drive() {
        assert_eq!(
            clean_host_path(r"\\?\C:\Users\IstvánKerek"),
            "C:/Users/IstvánKerek"
        );
        assert_eq!(clean_host_path("C:"), "C:/");
        assert_eq!(clean_host_path("/D:/Work"), "D:/Work");
        assert_eq!(clean_host_path(r"/?/E:\Media"), "E:/Media");
    }

    #[test]
    fn test_peer_uri_root_vs_drives_and_parent() {
        assert_eq!(
            (
                parse_peer_uri("peer://abc/").unwrap().1,
                remote_parent("/"),
            ),
            ("/".to_string(), Some("@drives".to_string()))
        );
        assert_eq!(
            (
                parse_peer_uri("peer://abc/@drives").unwrap().1,
                remote_parent("@drives"),
            ),
            ("@drives".to_string(), None)
        );
        assert_eq!(
            (
                parse_peer_uri("peer://abc").unwrap().1,
                remote_parent(""),
            ),
            ("@drives".to_string(), None)
        );
        assert_eq!(
            (
                parse_peer_uri("peer://abc/C:/").unwrap().1,
                remote_parent("C:/"),
            ),
            ("C:/".to_string(), Some("@drives".to_string()))
        );
        assert_eq!(
            (
                parse_peer_uri("peer://abc/C:/Users").unwrap().1,
                remote_parent("C:/Users"),
            ),
            ("C:/Users".to_string(), Some("C:/".to_string()))
        );
        assert_eq!(format_peer_uri("abc", "/"), "peer://abc/");
        assert_eq!(format_peer_uri("abc", ""), "peer://abc/@drives");
        assert_eq!(format_peer_uri("abc", "@drives"), "peer://abc/@drives");
        assert_eq!(
            format_peer_uri("abc", r"\\?\C:\Users\Test"),
            "peer://abc/C:/Users/Test"
        );
    }

    #[test]
    fn test_delta_block_manifest_skips_unchanged_blocks_and_verifies_blake3() {
        let tmp = std::env::temp_dir().join(format!("sp_pq_delta_{}", new_rand_hex_id()));
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("big.bin");
        let dst = tmp.join("dest.bin");

        // Create 2 MiB deterministic file (8 x 256 KiB blocks)
        let mut data = vec![0u8; 2 * 1024 * 1024];
        for (i, b) in data.iter_mut().enumerate() {
            *b = ((i * 31 + 7) & 0xFF) as u8;
        }
        fs::write(&src, &data).unwrap();
        fs::write(&dst, &data).unwrap();

        // Modify only block #3
        let mut data_mod = data.clone();
        data_mod[3 * 256 * 1024 + 12] ^= 0xAA;
        fs::write(&src, &data_mod).unwrap();

        let src_m = compute_local_block_manifest(&src, DEFAULT_DELTA_BLOCK_SIZE, "").unwrap();
        let dst_m = compute_local_block_manifest(&dst, DEFAULT_DELTA_BLOCK_SIZE, "").unwrap();
        assert_eq!(src_m.blocks.len(), 8);
        assert_eq!(dst_m.blocks.len(), 8);

        let mut saved = 0u64;
        let mut changed = 0usize;
        for (sb, db) in src_m.blocks.iter().zip(dst_m.blocks.iter()) {
            if sb.blake3 == db.blake3 {
                saved += sb.len as u64;
            } else {
                changed += 1;
            }
        }
        assert_eq!(changed, 1);
        assert_eq!(saved, 7 * 256 * 1024);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn os_csprng_hex_id_is_32_unique_hex_chars() {
        let a = new_rand_hex_id();
        let b = new_rand_hex_id();
        assert_eq!(a.len(), 32);
        assert_eq!(b.len(), 32);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(b.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn fastcdc_local_chunk_assembly_reuses_over_90_percent_after_1_byte_insert() {
        let tmp = std::env::temp_dir().join(format!("sp_fcdc_asm_{}", new_rand_hex_id()));
        fs::create_dir_all(&tmp).unwrap();
        let old_file = tmp.join("doc.bin");
        let new_file = tmp.join("doc_new.bin");

        let size = 2 * 1024 * 1024;
        let mut s: u64 = 0xD1B5_4A32_D192_ED03;
        let mut base = Vec::with_capacity(size);
        for _ in 0..size {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            base.push((s & 0xFF) as u8);
        }
        let mut shifted = Vec::with_capacity(size + 1);
        shifted.push(0x42);
        shifted.extend_from_slice(&base);
        fs::write(&old_file, &base).unwrap();
        fs::write(&new_file, &shifted).unwrap();

        let src_m = compute_local_block_manifest_ex(&new_file, 64 * 1024, "", true).unwrap();
        let dst_m = compute_local_block_manifest_ex(&old_file, 64 * 1024, "", true).unwrap();
        assert_eq!(src_m.chunking_mode, "fastcdc");
        assert_eq!(dst_m.chunking_mode, "fastcdc");

        let dst_by_hash: HashMap<&str, &PeerBlockHashDto> =
            dst_m.blocks.iter().map(|b| (b.blake3.as_str(), b)).collect();
        let mut ops = Vec::new();
        let mut reused = 0u64;
        for b in &src_m.blocks {
            if let Some(db) = dst_by_hash.get(b.blake3.as_str())
                && db.len == b.len
            {
                reused += b.len as u64;
                ops.push(LocalChunkCopyOp {
                    src_offset: db.offset,
                    dst_offset: b.offset,
                    len: b.len,
                    expected_blake3: b.blake3.clone(),
                });
            }
        }
        assert!(reused as f64 / shifted.len() as f64 > 0.90);
        let assembled = assemble_local_chunks_sync(&old_file, "pidtest123", shifted.len() as u64, &ops).unwrap();
        assert_eq!(assembled, reused);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn anti_ransomware_circuit_breaker_trips_and_blocks_mass_deletes() {
        let mut g = PeerRansomwareGuard::default();
        let now = 1_000_000u64;
        for i in 0..3 {
            assert!(g.record_op("rogue_peer", true, now + i * 100, 3, 10).is_ok());
        }
        assert!(g.record_op("rogue_peer", true, now + 400, 3, 10).is_err());
        // Subsequent ops stay blocked until explicit reset
        assert!(g.record_op("rogue_peer", false, now + 500, 3, 10).is_err());
        assert_eq!(g.reset(Some("rogue_peer")), 1);
        assert!(g.record_op("rogue_peer", true, now + 600, 3, 10).is_ok());
    }

    #[test]
    fn custody_receipt_chain_verifies_and_detects_tampering() {
        let tmp = std::env::temp_dir().join(format!("sp_custody_{}", new_rand_hex_id()));
        fs::create_dir_all(&tmp).unwrap();
        let r1 = append_custody_receipt(
            &tmp,
            TransferCustodyReceiptDto {
                job_id: "j1".into(),
                protocol: PQ_TUNNEL_V2_ALG.into(),
                source_machine: "MacA".into(),
                dest_machine: "MacB".into(),
                path: "/tmp/a.bin".into(),
                total_bytes: 1024,
                file_blake3: "abc".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let _r2 = append_custody_receipt(
            &tmp,
            TransferCustodyReceiptDto {
                job_id: "j2".into(),
                protocol: PQ_TUNNEL_V2_ALG.into(),
                source_machine: "MacA".into(),
                dest_machine: "MacB".into(),
                path: "/tmp/b.bin".into(),
                total_bytes: 2048,
                file_blake3: "def".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(r1.prev_receipt_hash, "genesis");
        let (items, valid, _) = read_and_verify_custody_chain(&tmp, 10);
        assert_eq!(items.len(), 2);
        assert!(valid);

        // Tamper with the log file and confirm detection
        let path = custody_chain_path(&tmp);
        let tampered = fs::read_to_string(&path).unwrap().replace("1024", "9999");
        fs::write(&path, tampered).unwrap();
        let (_, valid_after, _) = read_and_verify_custody_chain(&tmp, 10);
        assert!(!valid_after);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_component_guard_rejects_symlink_escape() {
        let tmp = std::env::temp_dir().join(format!("sp_sym_{}", new_rand_hex_id()));
        let root = tmp.join("allowed");
        let outside = tmp.join("outside.txt");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, b"secret").unwrap();
        let link = root.join("escape.txt");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        let roots = vec![root.to_string_lossy().to_string()];
        assert!(verify_no_symlink_in_path(&link, &roots, false).is_err());
        let _ = fs::remove_dir_all(&tmp);
    }
}
