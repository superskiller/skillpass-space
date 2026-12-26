use std::collections::HashMap;
use std::future::Future;
use std::net::{SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::str::FromStr;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey, endpoint::Connection};
use iroh_mdns_address_lookup::MdnsAddressLookup;
use rand::RngCore;
use ring::hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{Mutex, RwLock, watch};

use crate::remote_host::{
    HostPermissionStatus, RemoteDisplayInfo, RemoteInputEvent, RemoteInputResult,
    active_display_count, any_display_asleep, capture_all_displays_parallel, capture_display_jpeg,
    host_permissions, list_local_displays, request_host_permission, send_local_input,
    wake_local_display,
};

static LAST_PUBLISHED_SYNC_DOC: OnceLock<StdMutex<HashMap<String, (String, u64)>>> =
    OnceLock::new();

pub const REMOTE_ALPN: &[u8] = b"skillpass/remote/1";
pub const LAN_BEACON_PORT: u16 = 47839;
const MAX_RPC_HEADER_BYTES: usize = 2 * 1024 * 1024;
const MAX_RPC_BIN_BYTES: usize = 16 * 1024 * 1024;

fn now_unix_ms_remote() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn detect_local_lan_ipv4s() -> Vec<String> {
    let mut out = Vec::new();
    for probe in ["8.8.8.8:80", "192.168.0.1:80", "10.0.0.1:80", "172.16.0.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0")
            && sock.connect(probe).is_ok()
            && let Ok(addr) = sock.local_addr()
            && let std::net::IpAddr::V4(v4) = addr.ip()
            && !v4.is_loopback()
            && !v4.is_unspecified()
        {
            let ip_s = v4.to_string();
            if !out.contains(&ip_s) {
                out.push(ip_s);
            }
        }
    }
    out
}

pub fn sha256_hex(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(raw.as_bytes());
    hex::encode(h.finalize())
}

pub fn lan_discovery_account_tag(account_hash: &str) -> String {
    if account_hash.trim().is_empty() {
        String::new()
    } else {
        sha256_hex(&format!("skillpass:lan-disc-acct:v2:{account_hash}"))
    }
}

pub fn lan_discovery_sync_tag(sync_key_hash: &str) -> String {
    if sync_key_hash.trim().is_empty() {
        String::new()
    } else {
        sha256_hex(&format!("skillpass:lan-disc-sync:v2:{sync_key_hash}"))
    }
}

pub fn share_code_discovery_hint(node_id: &str, digits: &str) -> String {
    sha256_hex(&format!("skillpass:share-hint:v2:{node_id}:{digits}"))
}

pub fn compute_rpc_auth_proof(
    secret_hash: &str,
    caller_node_id: &str,
    target_node_id: &str,
    bucket_min: u64,
) -> String {
    if secret_hash.is_empty() || caller_node_id.is_empty() || target_node_id.is_empty() {
        return String::new();
    }
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret_hash.as_bytes());
    let msg = format!("skillpass:rpc-auth:v2:{caller_node_id}:{target_node_id}:{bucket_min}");
    hex::encode(hmac::sign(&key, msg.as_bytes()).as_ref())
}

pub fn verify_rpc_auth_proof(
    secret_hash: &str,
    caller_node_id: &str,
    target_node_id: &str,
    proof_hex: &str,
    now_ms: u64,
) -> bool {
    if secret_hash.is_empty()
        || caller_node_id.is_empty()
        || target_node_id.is_empty()
        || proof_hex.trim().is_empty()
    {
        return false;
    }
    let Ok(tag) = hex::decode(proof_hex.trim()) else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret_hash.as_bytes());
    let now_min = now_ms / 60_000;
    let start = now_min.saturating_sub(2);
    let end = now_min.saturating_add(2);
    for bucket in start..=end {
        let msg = format!("skillpass:rpc-auth:v2:{caller_node_id}:{target_node_id}:{bucket}");
        if hmac::verify(&key, msg.as_bytes(), &tag).is_ok() {
            return true;
        }
    }
    false
}

pub fn peer_matches_identity(
    peer: &DiscoveredRemotePeer,
    my_account_hash: &str,
    my_sync_key_hash: &str,
) -> bool {
    let acct_tag = lan_discovery_account_tag(my_account_hash);
    let sync_tag = lan_discovery_sync_tag(my_sync_key_hash);
    let same_acct_tag = !acct_tag.is_empty() && peer.account_tag == acct_tag;
    let same_sync_tag = !sync_tag.is_empty() && peer.sync_key_tag == sync_tag;
    let same_acct_legacy = !my_account_hash.is_empty() && peer.account_hash == my_account_hash;
    let same_sync_legacy = !my_sync_key_hash.is_empty() && peer.sync_key_hash == my_sync_key_hash;
    same_acct_tag || same_sync_tag || same_acct_legacy || same_sync_legacy
}

pub fn normalize_share_code_digits(raw: &str) -> Option<String> {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() != 12 {
        return None;
    }
    Some(format!("{}-{}-{}", &digits[0..4], &digits[4..8], &digits[8..12]))
}

pub fn generate_ephemeral_node_id() -> String {
    SecretKey::generate().public().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ActiveShareGrant {
    pub code: String,
    pub code_hash: String,
    pub allow_control: bool,
    pub viewer_name: String,
    pub status: String,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Default)]
pub struct RemoteIdentityState {
    pub device_name: String,
    pub os: String,
    pub account_hash: String,
    pub sync_key_hash: String,
    pub display_count: u32,
    pub user_name: String,
    pub actor_sub: String,
    pub actor_email: String,
    pub skillpass_verified: bool,
    pub share_grants: HashMap<String, ActiveShareGrant>,
    pub clipboard_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredRemotePeer {
    pub node_id: String,
    pub short_id: String,
    pub device_name: String,
    pub os: String,
    pub display_count: u32,
    #[serde(default)]
    pub account_hash: String,
    #[serde(default)]
    pub sync_key_hash: String,
    #[serde(default)]
    pub account_tag: String,
    #[serde(default)]
    pub sync_key_tag: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub skillpass_verified: bool,
    #[serde(default)]
    pub share_code_hashes: Vec<String>,
    pub transport: String, // "lan" | "iroh_p2p"
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LanBeaconPacket {
    v: u8,
    node_id: String,
    device_name: String,
    os: String,
    display_count: u32,
    #[serde(default)]
    iroh_port: u16,
    #[serde(default)]
    lan_ips: Vec<String>,
    #[serde(default)]
    account_tag: String,
    #[serde(default)]
    sync_key_tag: String,
    #[serde(default)]
    user_name: String,
    #[serde(default)]
    skillpass_verified: bool,
    #[serde(default)]
    share_code_hashes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TalkP2pEnvelope {
    pub event_type: String, // "message" | "channel" | "signal" | "sync_pull" | "peer_info"
    #[serde(default)]
    pub room: String,
    #[serde(default)]
    pub sender_node_id: String,
    #[serde(default)]
    pub sender_device_name: String,
    #[serde(default)]
    pub sender_os: String,
    #[serde(default)]
    pub since_ms: u64,
    #[serde(default)]
    pub payload_json: String,
}

pub type TalkRpcFuture = Pin<Box<dyn Future<Output = Result<String>> + Send>>;
pub type TalkRpcHandler =
    Arc<dyn Fn(TalkP2pEnvelope, String, bool) -> TalkRpcFuture + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkAttachmentChunkMeta {
    pub attachment_id: String,
    pub name: String,
    pub mime: String,
    #[serde(default)]
    pub sha256: String,
    pub total_bytes: u64,
    pub offset: u64,
    pub eof: bool,
}

pub type TalkAttachmentRpcFuture =
    Pin<Box<dyn Future<Output = Result<(TalkAttachmentChunkMeta, Vec<u8>)>> + Send>>;
pub type TalkAttachmentRpcHandler =
    Arc<dyn Fn(String, u64, u32, String) -> TalkAttachmentRpcFuture + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueShardExecReq {
    pub job_id: String,
    pub shard_id: String,
    pub job_type: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub input_ref: String,
    #[serde(default)]
    pub pq_envelope_id: String,
    #[serde(default)]
    pub pq_ciphertext_hex: String,
    #[serde(default)]
    pub sample_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueShardExecResp {
    pub ok: bool,
    pub worker_node_id: String,
    pub worker_name: String,
    pub output_blake3: String,
    pub summary: String,
    #[serde(default)]
    pub pii_redacted_count: usize,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default)]
    pub executed_via: String,
}

pub type QueueRpcFuture = Pin<Box<dyn Future<Output = Result<QueueShardExecResp>> + Send>>;
pub type QueueRpcHandler =
    Arc<dyn Fn(QueueShardExecReq, String, bool) -> QueueRpcFuture + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MonitorAdminUpdateReq {
    #[serde(default)]
    pub custom_name: Option<String>,
    #[serde(default)]
    pub group_name: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub rules_json: Option<String>,
    #[serde(default)]
    pub trigger_app_update: Option<bool>,
    #[serde(default)]
    pub trigger_sync_now: Option<bool>,
    #[serde(default)]
    pub target_version: Option<String>,
}

pub type MonitorAdminRpcFuture = Pin<Box<dyn Future<Output = Result<String>> + Send>>;
pub type MonitorAdminRpcHandler =
    Arc<dyn Fn(MonitorAdminUpdateReq, String, bool) -> MonitorAdminRpcFuture + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerDriveDto {
    pub id: String,
    pub label: String,
    pub mount_path: String,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub available_bytes: u64,
    #[serde(default)]
    pub is_removable: bool,
    #[serde(default)]
    pub allowed_actions: Vec<String>,
    #[serde(default)]
    pub expires_at_ms: u64,
    #[serde(default)]
    pub is_folder_grant: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerFsEntryDto {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    #[serde(default)]
    pub extension: String,
    #[serde(default)]
    pub is_symlink: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerFsStatDto {
    pub path: String,
    pub exists: bool,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    #[serde(default)]
    pub available_bytes: u64,
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub allowed_actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerBlockHashDto {
    pub index: u64,
    pub offset: u64,
    pub len: u32,
    pub blake3: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocalChunkCopyOp {
    pub src_offset: u64,
    pub dst_offset: u64,
    pub len: u32,
    pub expected_blake3: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TransferCustodyReceiptDto {
    pub receipt_id: String,
    pub job_id: String,
    pub protocol: String,
    pub source_machine: String,
    pub dest_machine: String,
    pub path: String,
    pub total_bytes: u64,
    pub delta_saved_bytes: u64,
    pub wire_bytes: u64,
    pub file_blake3: String,
    pub merkle_root: String,
    pub prev_receipt_hash: String,
    pub receipt_hash: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerBlockManifestDto {
    pub exists: bool,
    pub is_part: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub block_size: u32,
    #[serde(default)]
    pub blocks: Vec<PeerBlockHashDto>,
    #[serde(default)]
    pub full_blake3: String,
    #[serde(default)]
    pub part_id: String,
    #[serde(default)]
    pub chunking_mode: String, // "fixed" | "fastcdc"
    #[serde(default)]
    pub merkle_root: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "fs_op", rename_all = "snake_case")]
pub enum PeerFsRpcOp {
    PqTunnelInit,
    PqTunnelFinish {
        finish: crate::pq_tunnel::PqTunnelClientFinish,
    },
    ListDrives,
    ListDir {
        path: String,
        #[serde(default)]
        show_hidden: bool,
    },
    Stat {
        path: String,
    },
    Mkdir {
        path: String,
    },
    Rename {
        from: String,
        to: String,
    },
    Delete {
        path: String,
        #[serde(default)]
        recursive: bool,
    },
    BlockManifest {
        path: String,
        block_size: u32,
        #[serde(default)]
        part_id: String,
        #[serde(default)]
        use_fastcdc: bool,
    },
    ReadBlock {
        session_id: String,
        path: String,
        path_hash: String,
        offset: u64,
        len: u32,
        epoch: u32,
        counter: u64,
        #[serde(default)]
        accept_lz4: bool,
    },
    WriteBlock {
        session_id: String,
        path: String,
        path_hash: String,
        part_id: String,
        total_size: u64,
        offset: u64,
        uncompressed_len: u32,
        compressed: bool,
        block_blake3: String,
        epoch: u32,
        counter: u64,
        #[serde(default)]
        seed_from_dest: bool,
        #[serde(default)]
        codec: String,
    },
    AssembleFromLocalChunks {
        path: String,
        part_id: String,
        total_size: u64,
        ops: Vec<LocalChunkCopyOp>,
    },
    DelegatedPullFile {
        source_node_id: String,
        source_path: String,
        dest_path: String,
        conflict_policy: String,
        mode: String,
        job_id: String,
        source_machine: String,
    },
    FinalizeFile {
        session_id: String,
        path: String,
        part_id: String,
        total_size: u64,
        expected_blake3: String,
        modified_ms: u64,
        #[serde(default)]
        source_machine: String,
        #[serde(default)]
        job_id: String,
        #[serde(default)]
        delta_saved_bytes: u64,
        #[serde(default)]
        wire_bytes: u64,
        #[serde(default)]
        merkle_root: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerFsRpcReq {
    pub op: PeerFsRpcOp,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerFsRpcResp {
    pub ok: bool,
    #[serde(default)]
    pub status_code: u16,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub pq_hello: Option<crate::pq_tunnel::PqTunnelServerHello>,
    #[serde(default)]
    pub pq_session_id: String,
    #[serde(default)]
    pub pq_alg: String,
    #[serde(default)]
    pub drives: Vec<PeerDriveDto>,
    #[serde(default)]
    pub entries: Vec<PeerFsEntryDto>,
    #[serde(default)]
    pub resolved_path: String,
    #[serde(default)]
    pub parent_path: Option<String>,
    #[serde(default)]
    pub stat: Option<PeerFsStatDto>,
    #[serde(default)]
    pub manifest: Option<PeerBlockManifestDto>,
    #[serde(default)]
    pub compressed: bool,
    #[serde(default)]
    pub uncompressed_len: u32,
    #[serde(default)]
    pub epoch: u32,
    #[serde(default)]
    pub counter: u64,
    #[serde(default)]
    pub block_blake3: String,
    #[serde(default)]
    pub verified_blake3: String,
    #[serde(default)]
    pub access_source: String, // "owner" | "rolepass"
    #[serde(default)]
    pub codec: String,
    #[serde(default)]
    pub assembled_bytes: u64,
    #[serde(default)]
    pub delta_saved_bytes: u64,
    #[serde(default)]
    pub wire_bytes: u64,
    #[serde(default)]
    pub route: String,
    #[serde(default)]
    pub skipped: bool,
    #[serde(default)]
    pub receipt: Option<TransferCustodyReceiptDto>,
}

#[derive(Debug, Clone)]
pub struct PeerFsCallerCtx {
    pub caller_node_id: String,
    pub actor_sub: String,
    pub actor_email: String,
    pub is_owner: bool,
    pub is_lan: bool,
    pub viewer_name: String,
}

pub type PeerFsRpcFuture =
    Pin<Box<dyn Future<Output = Result<(PeerFsRpcResp, Vec<u8>)>> + Send>>;
pub type PeerFsRpcHandler =
    Arc<dyn Fn(PeerFsRpcReq, Vec<u8>, PeerFsCallerCtx) -> PeerFsRpcFuture + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RemoteRpcAuth {
    #[serde(default)]
    pub account_hash: String,
    #[serde(default)]
    pub sync_key_hash: String,
    #[serde(default)]
    pub auth_proof_sync: String,
    #[serde(default)]
    pub auth_proof_account: String,
    #[serde(default)]
    pub auth_bucket_min: u64,
    #[serde(default)]
    pub share_code: String,
    #[serde(default)]
    pub viewer_name: String,
    #[serde(default)]
    pub actor_sub: String,
    #[serde(default)]
    pub actor_email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MeshPeerRecord {
    pub node_id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub addrs: Vec<String>,
    #[serde(default)]
    pub is_hub: bool,
    #[serde(default)]
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum RemoteRpcOp {
    Ping,
    ListDisplays,
    CaptureDisplay {
        display_index: u32,
        max_width: u32,
    },
    CaptureAllDisplays {
        max_width: u32,
    },
    SendInput {
        event: RemoteInputEvent,
    },
    ClipboardPush {
        text: String,
    },
    ClipboardPull,
    TalkExchange {
        envelope: TalkP2pEnvelope,
    },
    MeshGossipPeers {
        sender_label: String,
        sender_addrs: Vec<String>,
        sender_is_hub: bool,
        known_peers: Vec<MeshPeerRecord>,
    },
    QueueExecuteShard {
        req: QueueShardExecReq,
    },
    MonitorAdminUpdate {
        req: MonitorAdminUpdateReq,
    },
    FetchTalkAttachment {
        attachment_id: String,
        offset: u64,
        max_bytes: u32,
    },
    WakeDisplay,
    RequestPermission {
        kind: String,
    },
    PeerFs {
        req: PeerFsRpcReq,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteRpcReq {
    pub auth: RemoteRpcAuth,
    pub op: RemoteRpcOp,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteThumbMeta {
    pub display: RemoteDisplayInfo,
    pub byte_offset: usize,
    pub byte_len: usize,
    pub capture_ms: u64,
    #[serde(default)]
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteRpcResp {
    pub ok: bool,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub allow_control: bool,
    #[serde(default)]
    pub displays: Vec<RemoteDisplayInfo>,
    #[serde(default)]
    pub thumbs: Vec<RemoteThumbMeta>,
    #[serde(default)]
    pub input_result: Option<RemoteInputResult>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub mesh_peers: Vec<MeshPeerRecord>,
    #[serde(default)]
    pub queue_result: Option<QueueShardExecResp>,
    #[serde(default)]
    pub attachment_chunk: Option<TalkAttachmentChunkMeta>,
    #[serde(default)]
    pub host_permissions: Option<HostPermissionStatus>,
    #[serde(default)]
    pub active_display_count: Option<u32>,
    #[serde(default)]
    pub display_asleep: Option<bool>,
    #[serde(default)]
    pub peer_fs: Option<PeerFsRpcResp>,
}

impl RemoteRpcResp {
    fn ok_empty(device_name: String, os: String, allow_control: bool) -> Self {
        Self {
            ok: true,
            error: String::new(),
            device_name,
            os,
            allow_control,
            displays: Vec::new(),
            thumbs: Vec::new(),
            input_result: None,
            text: String::new(),
            mesh_peers: Vec::new(),
            queue_result: None,
            attachment_chunk: None,
            host_permissions: None,
            active_display_count: None,
            display_asleep: None,
            peer_fs: None,
        }
    }

    fn err(msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: msg.into(),
            device_name: String::new(),
            os: String::new(),
            allow_control: false,
            displays: Vec::new(),
            thumbs: Vec::new(),
            input_result: None,
            text: String::new(),
            mesh_peers: Vec::new(),
            queue_result: None,
            attachment_chunk: None,
            host_permissions: None,
            active_display_count: None,
            display_asleep: None,
            peer_fs: None,
        }
    }
}

pub trait RemoteHostBackend: Send + Sync {
    fn list_displays(&self) -> Vec<RemoteDisplayInfo>;
    fn capture_display(&self, display_index: u32, max_width: u32) -> Result<Vec<u8>>;
    fn capture_all_displays(
        &self,
        max_width: u32,
    ) -> Vec<(RemoteDisplayInfo, Result<Vec<u8>, String>, u64)>;
    fn send_input(&self, ev: &RemoteInputEvent) -> RemoteInputResult;
}

pub struct NativeRemoteHostBackend;

impl RemoteHostBackend for NativeRemoteHostBackend {
    fn list_displays(&self) -> Vec<RemoteDisplayInfo> {
        list_local_displays()
    }

    fn capture_display(&self, display_index: u32, max_width: u32) -> Result<Vec<u8>> {
        capture_display_jpeg(display_index, max_width).map(|(_, _, b)| b)
    }

    fn capture_all_displays(
        &self,
        max_width: u32,
    ) -> Vec<(RemoteDisplayInfo, Result<Vec<u8>, String>, u64)> {
        capture_all_displays_parallel(max_width)
    }

    fn send_input(&self, ev: &RemoteInputEvent) -> RemoteInputResult {
        send_local_input(ev)
    }
}

async fn write_rpc_frame(
    send: &mut iroh::endpoint::SendStream,
    header_json: &[u8],
    bin: &[u8],
) -> Result<()> {
    let h_len = u32::try_from(header_json.len())?;
    let b_len = u32::try_from(bin.len())?;
    let mut prefix = [0u8; 8];
    prefix[0..4].copy_from_slice(&h_len.to_be_bytes());
    prefix[4..8].copy_from_slice(&b_len.to_be_bytes());
    tokio::time::timeout(Duration::from_secs(15), async {
        send.write_all(&prefix).await?;
        send.write_all(header_json).await?;
        if !bin.is_empty() {
            send.write_all(bin).await?;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .map_err(|_| anyhow::anyhow!("RemotePass Iroh write timeout"))?
}

async fn read_rpc_frame(recv: &mut iroh::endpoint::RecvStream) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut prefix = [0u8; 8];
    tokio::time::timeout(Duration::from_secs(15), recv.read_exact(&mut prefix))
        .await
        .map_err(|_| anyhow::anyhow!("RemotePass Iroh read timeout"))??;
    let h_len = u32::from_be_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]) as usize;
    let b_len = u32::from_be_bytes([prefix[4], prefix[5], prefix[6], prefix[7]]) as usize;
    if h_len > MAX_RPC_HEADER_BYTES || b_len > MAX_RPC_BIN_BYTES {
        bail!("RemotePass RPC frame too large ({h_len} / {b_len})");
    }
    let mut hdr = vec![0u8; h_len];
    let mut bin = vec![0u8; b_len];
    tokio::time::timeout(Duration::from_secs(15), async {
        recv.read_exact(&mut hdr).await?;
        if b_len > 0 {
            recv.read_exact(&mut bin).await?;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .map_err(|_| anyhow::anyhow!("RemotePass Iroh payload read timeout"))??;
    Ok((hdr, bin))
}

fn load_or_create_remote_secret(key_path: Option<&Path>) -> SecretKey {
    if let Some(p) = key_path {
        if p.is_file()
            && let Ok(hex_str) = std::fs::read_to_string(p)
            && let Ok(bytes) = hex::decode(hex_str.trim())
            && let Ok(arr) = <[u8; 32]>::try_from(bytes)
        {
            return SecretKey::from_bytes(&arr);
        }
        let mut arr = [0u8; 32];
        rand::rng().fill_bytes(&mut arr);
        if let Some(parent) = p.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(p, hex::encode(arr));
        return SecretKey::from_bytes(&arr);
    }
    let mut arr = [0u8; 32];
    rand::rng().fill_bytes(&mut arr);
    SecretKey::from_bytes(&arr)
}

#[derive(Clone)]
pub struct RemoteP2pNode {
    enabled: bool,
    endpoint: Option<Endpoint>,
    node_id: String,
    identity: Arc<RwLock<RemoteIdentityState>>,
    lan_peers: Arc<RwLock<HashMap<String, DiscoveredRemotePeer>>>,
    static_addrs: Arc<RwLock<HashMap<String, EndpointAddr>>>,
    conn_pool: Arc<Mutex<HashMap<String, Connection>>>,
    talk_handler: Arc<RwLock<Option<TalkRpcHandler>>>,
    talk_attachment_handler: Arc<RwLock<Option<TalkAttachmentRpcHandler>>>,
    queue_handler: Arc<RwLock<Option<QueueRpcHandler>>>,
    monitor_admin_handler: Arc<RwLock<Option<MonitorAdminRpcHandler>>>,
    peer_fs_handler: Arc<RwLock<Option<PeerFsRpcHandler>>>,
    backend: Arc<dyn RemoteHostBackend>,
    stop_tx: Option<watch::Sender<bool>>,
}

impl RemoteP2pNode {
    pub fn disabled() -> Arc<Self> {
        Arc::new(Self {
            enabled: false,
            endpoint: None,
            node_id: String::new(),
            identity: Arc::new(RwLock::new(RemoteIdentityState::default())),
            lan_peers: Arc::new(RwLock::new(HashMap::new())),
            static_addrs: Arc::new(RwLock::new(HashMap::new())),
            conn_pool: Arc::new(Mutex::new(HashMap::new())),
            talk_handler: Arc::new(RwLock::new(None)),
            talk_attachment_handler: Arc::new(RwLock::new(None)),
            queue_handler: Arc::new(RwLock::new(None)),
            monitor_admin_handler: Arc::new(RwLock::new(None)),
            peer_fs_handler: Arc::new(RwLock::new(None)),
            backend: Arc::new(NativeRemoteHostBackend),
            stop_tx: None,
        })
    }

    pub async fn start(
        key_path: Option<PathBuf>,
        device_name: String,
        enable_lan_beacon: bool,
    ) -> Result<Arc<Self>> {
        Self::start_with_backend(
            key_path,
            device_name,
            enable_lan_beacon,
            Arc::new(NativeRemoteHostBackend),
        )
        .await
    }

    pub async fn start_with_backend(
        key_path: Option<PathBuf>,
        device_name: String,
        enable_lan_beacon: bool,
        backend: Arc<dyn RemoteHostBackend>,
    ) -> Result<Arc<Self>> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let secret_key = load_or_create_remote_secret(key_path.as_deref());
        let sov_profile = if let Ok(raw_mode) = std::env::var("FILEPASS_NETWORK_MODE")
            .or_else(|_| std::env::var("SKILLPASS_NETWORK_MODE"))
        {
            let mut p = crate::config::load_active_network_sovereignty_profile();
            if let Ok(m) = crate::config::NetworkSovereigntyMode::parse(&raw_mode) {
                p.mode = m;
            }
            if let Some(r) = crate::config::custom_relay_from_env() {
                p.relay_url = Some(r);
            }
            p
        } else {
            let mut p = crate::config::load_active_network_sovereignty_profile();
            if let Some(r) = crate::config::custom_relay_from_env() {
                p.relay_url = Some(r);
            }
            p
        };
        let endpoint = crate::config::bind_sovereign_endpoint_with_profile(
            secret_key,
            vec![REMOTE_ALPN.to_vec()],
            &sov_profile,
        )
        .await?;

        if let Ok(mdns) = MdnsAddressLookup::builder().build(endpoint.id())
            && let Ok(al) = endpoint.address_lookup()
        {
            al.add(mdns);
        }

        Ok(Self::from_endpoint(
            endpoint,
            device_name,
            enable_lan_beacon,
            backend,
        ))
    }

    /// Starts a loopback-only Iroh P2P node for offline unit/CI tests without external address lookup.
    #[cfg(test)]
    pub async fn start_local_for_test(
        device_name: String,
        backend: Arc<dyn RemoteHostBackend>,
    ) -> Result<Arc<Self>> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let secret_key = load_or_create_remote_secret(None);
        let endpoint = iroh::Endpoint::builder(iroh::endpoint::presets::Minimal)
            .secret_key(secret_key)
            .alpns(vec![REMOTE_ALPN.to_vec()])
            .bind()
            .await
            .context("Failed to bind minimal test RemotePass Iroh P2P endpoint")?;

        Ok(Self::from_endpoint(endpoint, device_name, false, backend))
    }

    fn from_endpoint(
        endpoint: Endpoint,
        device_name: String,
        enable_lan_beacon: bool,
        backend: Arc<dyn RemoteHostBackend>,
    ) -> Arc<Self> {
        let node_id = endpoint.id().to_string();
        let display_count = backend.list_displays().len().max(1) as u32;
        let identity = Arc::new(RwLock::new(RemoteIdentityState {
            device_name,
            os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
            account_hash: String::new(),
            sync_key_hash: String::new(),
            display_count,
            user_name: String::new(),
            actor_sub: String::new(),
            actor_email: String::new(),
            skillpass_verified: false,
            share_grants: HashMap::new(),
            clipboard_text: String::new(),
        }));
        let lan_peers = Arc::new(RwLock::new(HashMap::new()));
        let static_addrs = Arc::new(RwLock::new(HashMap::new()));
        let (stop_tx, stop_rx) = watch::channel(false);

        let node = Arc::new(Self {
            enabled: true,
            endpoint: Some(endpoint.clone()),
            node_id,
            identity,
            lan_peers,
            static_addrs,
            conn_pool: Arc::new(Mutex::new(HashMap::new())),
            talk_handler: Arc::new(RwLock::new(None)),
            talk_attachment_handler: Arc::new(RwLock::new(None)),
            queue_handler: Arc::new(RwLock::new(None)),
            monitor_admin_handler: Arc::new(RwLock::new(None)),
            peer_fs_handler: Arc::new(RwLock::new(None)),
            backend,
            stop_tx: Some(stop_tx),
        });

        let srv_node = Arc::clone(&node);
        let srv_stop = stop_rx.clone();
        tokio::spawn(async move {
            srv_node.accept_loop(endpoint, srv_stop).await;
        });

        if enable_lan_beacon {
            let b_node = Arc::clone(&node);
            let b_stop = stop_rx;
            tokio::spawn(async move {
                b_node.lan_discovery_loop(b_stop).await;
            });
        }

        node
    }

    pub fn node_id(&self) -> &str {
        &self.node_id
    }

    pub fn endpoint_addr(&self) -> Option<EndpointAddr> {
        self.endpoint.as_ref().map(|ep| {
            let mut addr = ep.addr();
            if addr.ip_addrs().next().is_none() {
                let fallback_ips: Vec<iroh::TransportAddr> = ep
                    .bound_sockets()
                    .into_iter()
                    .map(|sock| {
                        let ip = if sock.ip().is_unspecified() {
                            if sock.is_ipv6() {
                                std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)
                            } else {
                                std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
                            }
                        } else {
                            sock.ip()
                        };
                        iroh::TransportAddr::Ip(SocketAddr::new(ip, sock.port()))
                    })
                    .collect();
                if !fallback_ips.is_empty() {
                    addr = EndpointAddr::from_parts(ep.id(), fallback_ips);
                }
            }
            addr
        })
    }

    pub async fn register_peer_addr(&self, addr: EndpointAddr) {
        self.static_addrs
            .write()
            .await
            .insert(addr.id.to_string(), addr);
    }

    pub async fn register_static_vpn_peer(
        &self,
        peer: &crate::config::StaticVpnPeer,
    ) -> Result<()> {
        let ep_id = EndpointId::from_str(peer.node_id.trim())
            .with_context(|| format!("Invalid peer EndpointId '{}'", peer.node_id))?;
        let mut parsed_addrs = Vec::new();
        for a in &peer.addrs {
            if let Ok(sock) = a.trim().parse::<SocketAddr>() {
                parsed_addrs.push(iroh::TransportAddr::Ip(sock));
            }
        }
        if !parsed_addrs.is_empty() {
            let ep_addr = EndpointAddr::from_parts(ep_id, parsed_addrs);
            self.register_peer_addr(ep_addr).await;
        }
        let now = now_unix_ms_remote();
        let short_id = if peer.node_id.len() > 10 {
            format!("{}…", &peer.node_id[..10])
        } else {
            peer.node_id.clone()
        };
        let label = if peer.label.trim().is_empty() {
            short_id.clone()
        } else {
            peer.label.trim().to_string()
        };
        let id_snap = self.identity.read().await.clone();
        self.lan_peers.write().await.insert(
            peer.node_id.clone(),
            DiscoveredRemotePeer {
                node_id: peer.node_id.clone(),
                short_id,
                device_name: label,
                os: if peer.is_hub { "mesh-hub".to_string() } else { "vpn".to_string() },
                display_count: 1,
                account_hash: String::new(),
                sync_key_hash: String::new(),
                account_tag: lan_discovery_account_tag(&id_snap.account_hash),
                sync_key_tag: lan_discovery_sync_tag(&id_snap.sync_key_hash),
                user_name: String::new(),
                skillpass_verified: false,
                share_code_hashes: Vec::new(),
                transport: "vpn_static".to_string(),
                last_seen_ms: now,
            },
        );
        Ok(())
    }

    pub async fn remove_static_vpn_peer(&self, node_id: &str) {
        self.static_addrs.write().await.remove(node_id);
        self.lan_peers.write().await.remove(node_id);
    }

    pub async fn snapshot_mesh_records(&self) -> Vec<MeshPeerRecord> {
        let addrs_map = self.static_addrs.read().await;
        let disc_map = self.lan_peers.read().await;
        let mut out = Vec::new();
        for (nid, ep_addr) in addrs_map.iter() {
            let addrs: Vec<String> = ep_addr.ip_addrs().map(|s| s.to_string()).collect();
            if addrs.is_empty() {
                continue;
            }
            let disc = disc_map.get(nid);
            out.push(MeshPeerRecord {
                node_id: nid.clone(),
                label: disc.map(|d| d.device_name.clone()).unwrap_or_default(),
                addrs,
                is_hub: disc.is_some_and(|d| d.os == "mesh-hub"),
                last_seen_ms: disc.map(|d| d.last_seen_ms).unwrap_or_else(now_unix_ms_remote),
            });
        }
        out
    }

    pub async fn apply_mesh_peer_records(&self, records: &[MeshPeerRecord]) {
        for rec in records {
            if rec.node_id.trim().is_empty() || rec.node_id == self.node_id {
                continue;
            }
            let vpn_peer = crate::config::StaticVpnPeer {
                node_id: rec.node_id.clone(),
                addrs: rec.addrs.clone(),
                label: rec.label.clone(),
                is_hub: rec.is_hub,
                added_at_ms: rec.last_seen_ms,
            };
            let _ = self.register_static_vpn_peer(&vpn_peer).await;
        }
    }

    pub async fn gossip_with_peer(
        &self,
        target_node_id: &str,
        sender_is_hub: bool,
    ) -> Result<Vec<MeshPeerRecord>> {
        let id_snap = self.identity.read().await.clone();
        let sender_addrs: Vec<String> = self
            .endpoint_addr()
            .map(|a| a.ip_addrs().map(|s| s.to_string()).collect())
            .unwrap_or_default();
        let known_peers = self.snapshot_mesh_records().await;
        let (resp, _) = self
            .call_peer(
                target_node_id,
                None,
                RemoteRpcOp::MeshGossipPeers {
                    sender_label: id_snap.device_name,
                    sender_addrs,
                    sender_is_hub,
                    known_peers,
                },
            )
            .await?;
        self.apply_mesh_peer_records(&resp.mesh_peers).await;
        Ok(resp.mesh_peers)
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled && self.endpoint.is_some()
    }

    pub async fn wait_online(&self) {
        if let Some(ep) = &self.endpoint {
            let _ = tokio::time::timeout(Duration::from_secs(4), ep.online()).await;
        }
    }

    pub async fn shutdown(&self) {
        if let Some(tx) = &self.stop_tx {
            let _ = tx.send(true);
        }
        if let Some(ep) = &self.endpoint {
            ep.close().await;
        }
    }

    pub async fn update_identity(
        &self,
        device_name: Option<String>,
        account_identifier: Option<&str>,
        sync_key_raw: Option<&str>,
        display_count: Option<u32>,
    ) {
        let mut guard = self.identity.write().await;
        if let Some(name) = device_name
            && !name.trim().is_empty()
        {
            guard.device_name = name.trim().to_string();
        }
        if let Some(acct) = account_identifier {
            let clean = acct.trim().to_lowercase();
            guard.account_hash = if clean.is_empty() {
                String::new()
            } else {
                sha256_hex(&clean)
            };
        }
        if let Some(key) = sync_key_raw {
            let clean: String = key
                .chars()
                .filter(|c| !c.is_whitespace() && *c != '-')
                .collect::<String>()
                .to_lowercase();
            guard.sync_key_hash = if clean.is_empty() {
                String::new()
            } else {
                sha256_hex(&clean)
            };
        }
        if let Some(dc) = display_count {
            guard.display_count = dc.max(1);
        }
    }

    pub async fn update_identity_user(&self, user_name: Option<String>, skillpass_verified: bool) {
        let mut guard = self.identity.write().await;
        if let Some(name) = user_name {
            guard.user_name = name.trim().to_string();
        }
        guard.skillpass_verified = skillpass_verified;
    }

    pub async fn update_actor_identity(&self, actor_sub: Option<&str>, actor_email: Option<&str>) {
        let mut guard = self.identity.write().await;
        if let Some(s) = actor_sub {
            guard.actor_sub = s.trim().to_string();
        }
        if let Some(e) = actor_email {
            guard.actor_email = e.trim().to_lowercase();
        }
    }

    pub async fn set_talk_handler(&self, handler: TalkRpcHandler) {
        *self.talk_handler.write().await = Some(handler);
    }

    pub async fn set_talk_attachment_handler(&self, handler: TalkAttachmentRpcHandler) {
        *self.talk_attachment_handler.write().await = Some(handler);
    }

    pub async fn set_queue_handler(&self, handler: QueueRpcHandler) {
        *self.queue_handler.write().await = Some(handler);
    }

    pub async fn set_monitor_admin_handler(&self, handler: MonitorAdminRpcHandler) {
        *self.monitor_admin_handler.write().await = Some(handler);
    }

    pub async fn set_peer_fs_handler(&self, handler: PeerFsRpcHandler) {
        *self.peer_fs_handler.write().await = Some(handler);
    }

    pub async fn connection_transport_route(&self, target_node_id: &str) -> String {
        if let Some(peer) = self.lan_peers.read().await.get(target_node_id)
            && now_unix_ms_remote().saturating_sub(peer.last_seen_ms) < 25_000
        {
            return "lan".to_string();
        }
        if let Some(sa) = self.static_addrs.read().await.get(target_node_id) {
            for ip_addr in sa.ip_addrs() {
                if let std::net::IpAddr::V4(v4) = ip_addr.ip()
                    && (v4.is_private() || v4.is_loopback() || v4.is_link_local())
                {
                    return "lan".to_string();
                }
            }
            if sa.ip_addrs().next().is_some() {
                return "wan_p2p".to_string();
            }
        }
        "relay".to_string()
    }

    pub async fn call_peer_fs(
        &self,
        target_node_id: &str,
        req: PeerFsRpcReq,
        bin_in: Vec<u8>,
    ) -> Result<(PeerFsRpcResp, Vec<u8>, String)> {
        let auth = self.auth_context_for_target(target_node_id, None, None).await;
        let rpc = RemoteRpcReq {
            auth,
            op: RemoteRpcOp::PeerFs { req },
        };
        let hdr = serde_json::to_vec(&rpc)?;

        let conn = self.get_connection(target_node_id).await?;
        let bi_res = match conn.open_bi().await {
            Ok(pair) => pair,
            Err(_) => {
                self.conn_pool.lock().await.remove(target_node_id);
                let fresh = self.get_connection(target_node_id).await?;
                fresh.open_bi().await?
            }
        };
        let (mut send, mut recv) = bi_res;
        write_rpc_frame(&mut send, &hdr, &bin_in).await?;
        let _ = send.finish();

        let (resp_hdr, bin_out) = read_rpc_frame(&mut recv).await?;
        let resp: RemoteRpcResp = serde_json::from_slice(&resp_hdr)?;
        let route = self.connection_transport_route(target_node_id).await;
        if let Some(pfs) = resp.peer_fs {
            return Ok((pfs, bin_out, route));
        }
        if !resp.ok {
            return Ok((
                PeerFsRpcResp {
                    ok: false,
                    status_code: 403,
                    error: if resp.error.is_empty() {
                        "PeerFs RPC hiba".to_string()
                    } else {
                        resp.error
                    },
                    ..Default::default()
                },
                Vec::new(),
                route,
            ));
        }
        bail!("Remote peer returned no PeerFs response payload")
    }

    pub async fn send_monitor_admin_update(
        &self,
        target_node_id: &str,
        req: MonitorAdminUpdateReq,
    ) -> Result<String> {
        let (resp, _) = self
            .call_peer(target_node_id, None, RemoteRpcOp::MonitorAdminUpdate { req })
            .await?;
        if !resp.ok {
            bail!(
                "{}",
                if resp.error.is_empty() {
                    "MonitorAdminUpdate elutasítva".to_string()
                } else {
                    resp.error
                }
            );
        }
        Ok(resp.text)
    }

    pub async fn execute_remote_queue_shard(
        &self,
        target_node_id: &str,
        req: QueueShardExecReq,
    ) -> Result<QueueShardExecResp> {
        let (resp, _) = self
            .call_peer(target_node_id, None, RemoteRpcOp::QueueExecuteShard { req })
            .await?;
        resp.queue_result
            .context("Remote peer returned no QueueExecuteShard result payload")
    }

    pub async fn send_talk_exchange(
        &self,
        target_node_id: &str,
        envelope: TalkP2pEnvelope,
    ) -> Result<String> {
        let (resp, _) = self
            .call_peer(target_node_id, None, RemoteRpcOp::TalkExchange { envelope })
            .await?;
        Ok(resp.text)
    }

    pub async fn fetch_talk_attachment_chunk(
        &self,
        target_node_id: &str,
        attachment_id: &str,
        offset: u64,
        max_bytes: u32,
    ) -> Result<(TalkAttachmentChunkMeta, Vec<u8>)> {
        let (resp, bin) = self
            .call_peer(
                target_node_id,
                None,
                RemoteRpcOp::FetchTalkAttachment {
                    attachment_id: attachment_id.to_string(),
                    offset,
                    max_bytes,
                },
            )
            .await?;
        let meta = resp
            .attachment_chunk
            .context("Remote peer returned no FetchTalkAttachment chunk metadata")?;
        Ok((meta, bin))
    }

    pub async fn fetch_talk_attachment_full(
        &self,
        target_node_id: &str,
        attachment_id: &str,
        max_total_bytes: u64,
    ) -> Result<(TalkAttachmentChunkMeta, Vec<u8>)> {
        const CHUNK_SIZE: u32 = 512 * 1024;
        let mut offset: u64 = 0;
        let mut out = Vec::new();
        let mut last_meta: Option<TalkAttachmentChunkMeta> = None;
        for _ in 0..1024 {
            let (meta, bin) = self
                .fetch_talk_attachment_chunk(target_node_id, attachment_id, offset, CHUNK_SIZE)
                .await?;
            if meta.total_bytes > max_total_bytes {
                anyhow::bail!(
                    "Csatolmány ({} bytes) meghaladja a limitet ({} bytes).",
                    meta.total_bytes,
                    max_total_bytes
                );
            }
            if out.is_empty() && meta.total_bytes > 0 {
                out.reserve((meta.total_bytes.min(max_total_bytes)) as usize);
            }
            let chunk_len = bin.len() as u64;
            if out.len() as u64 + chunk_len > max_total_bytes {
                anyhow::bail!("Csatolmány mérete meghaladta a maximális P2P letöltési keretet.");
            }
            out.extend_from_slice(&bin);
            offset = offset.saturating_add(chunk_len);
            let done = meta.eof || chunk_len == 0 || (meta.total_bytes > 0 && offset >= meta.total_bytes);
            last_meta = Some(meta);
            if done {
                break;
            }
        }
        let meta = last_meta.context("Nem érkezett csatolmány-fejléc a peer gépről.")?;
        Ok((meta, out))
    }

    pub async fn register_share_grant(
        &self,
        code: &str,
        allow_control: bool,
        expires_at_ms: u64,
    ) {
        let norm = normalize_share_code_digits(code).unwrap_or_else(|| code.to_string());
        let digits: String = norm.chars().filter(|c| c.is_ascii_digit()).collect();
        let mut guard = self.identity.write().await;
        guard.share_grants.insert(
            digits.clone(),
            ActiveShareGrant {
                code: norm,
                code_hash: sha256_hex(&digits),
                allow_control,
                viewer_name: String::new(),
                status: "waiting".to_string(),
                expires_at_ms,
            },
        );
    }

    pub async fn update_share_grant(
        &self,
        code: &str,
        approve: bool,
        allow_control: Option<bool>,
    ) {
        let digits: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
        let mut guard = self.identity.write().await;
        if let Some(g) = guard.share_grants.get_mut(&digits) {
            g.status = if approve { "active" } else { "denied" }.to_string();
            if let Some(ctrl) = allow_control {
                g.allow_control = ctrl;
            }
        }
    }

    pub async fn remove_share_grant(&self, code: &str) {
        let digits: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
        self.identity.write().await.share_grants.remove(&digits);
    }

    pub async fn auth_context(&self, share_code: Option<&str>, viewer_name: Option<&str>) -> RemoteRpcAuth {
        let guard = self.identity.read().await;
        RemoteRpcAuth {
            account_hash: guard.account_hash.clone(),
            sync_key_hash: guard.sync_key_hash.clone(),
            auth_proof_sync: String::new(),
            auth_proof_account: String::new(),
            auth_bucket_min: 0,
            share_code: share_code.unwrap_or_default().to_string(),
            viewer_name: viewer_name
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| guard.device_name.clone()),
            actor_sub: guard.actor_sub.clone(),
            actor_email: guard.actor_email.clone(),
        }
    }

    pub async fn auth_context_for_target(
        &self,
        target_node_id: &str,
        share_code: Option<&str>,
        viewer_name: Option<&str>,
    ) -> RemoteRpcAuth {
        let guard = self.identity.read().await;
        let bucket_min = now_unix_ms_remote() / 60_000;
        RemoteRpcAuth {
            account_hash: String::new(),
            sync_key_hash: String::new(),
            auth_proof_sync: compute_rpc_auth_proof(
                &guard.sync_key_hash,
                &self.node_id,
                target_node_id,
                bucket_min,
            ),
            auth_proof_account: compute_rpc_auth_proof(
                &guard.account_hash,
                &self.node_id,
                target_node_id,
                bucket_min,
            ),
            auth_bucket_min: bucket_min,
            share_code: share_code.unwrap_or_default().to_string(),
            viewer_name: viewer_name
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| guard.device_name.clone()),
            actor_sub: guard.actor_sub.clone(),
            actor_email: guard.actor_email.clone(),
        }
    }

    pub async fn list_share_grants(&self) -> Vec<ActiveShareGrant> {
        let now = now_unix_ms_remote();
        let mut guard = self.identity.write().await;
        guard.share_grants.retain(|_, v| v.expires_at_ms > now && v.status != "denied");
        guard.share_grants.values().cloned().collect()
    }

    pub async fn publish_to_sync_dir(&self, sync_dir: &Path) {
        if !self.enabled || self.node_id.is_empty() || !sync_dir.is_dir() {
            return;
        }
        let dir = sync_dir.join(".skillpass-remote-nodes");
        if std::fs::create_dir_all(&dir).is_err() {
            return;
        }
        let id_guard = self.identity.read().await;
        let short_id: String = self.node_id.chars().take(12).collect();
        let now_ms = now_unix_ms_remote();
        let account_tag = lan_discovery_account_tag(&id_guard.account_hash);
        let sync_key_tag = lan_discovery_sync_tag(&id_guard.sync_key_hash);
        let mut share_code_hashes: Vec<String> = id_guard
            .share_grants
            .keys()
            .map(|digits| share_code_discovery_hint(&self.node_id, digits))
            .collect();
        share_code_hashes.sort();
        let peer_doc = DiscoveredRemotePeer {
            node_id: self.node_id.clone(),
            short_id: short_id.clone(),
            device_name: id_guard.device_name.clone(),
            os: id_guard.os.clone(),
            display_count: id_guard.display_count,
            account_hash: String::new(),
            sync_key_hash: String::new(),
            account_tag: account_tag.clone(),
            sync_key_tag: sync_key_tag.clone(),
            user_name: id_guard.user_name.clone(),
            skillpass_verified: id_guard.skillpass_verified,
            share_code_hashes: share_code_hashes.clone(),
            transport: "iroh_p2p".to_string(),
            last_seen_ms: now_ms,
        };
        drop(id_guard);

        // Best-effort cleanup of any legacy conflict copies inside `.skillpass-remote-nodes/`
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|s| s.to_str())
                    && name.contains(" (ütközés - ")
                {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }

        let dst = dir.join(format!("{short_id}.json"));
        let fingerprint = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}",
            peer_doc.device_name,
            peer_doc.os,
            peer_doc.display_count,
            peer_doc.account_tag,
            peer_doc.sync_key_tag,
            peer_doc.user_name,
            peer_doc.skillpass_verified,
            peer_doc.share_code_hashes.join(","),
        );
        let cache = LAST_PUBLISHED_SYNC_DOC.get_or_init(|| StdMutex::new(HashMap::new()));
        let skip_write = if dst.exists()
            && let Ok(guard) = cache.lock()
            && let Some((prev_fp, prev_ms)) = guard.get(&self.node_id)
        {
            prev_fp == &fingerprint && now_ms.saturating_sub(*prev_ms) < 90_000
        } else {
            false
        };
        if skip_write {
            return;
        }

        let tmp = dir.join(format!("{short_id}.json.tmp"));
        if let Ok(json) = serde_json::to_vec_pretty(&peer_doc)
            && std::fs::write(&tmp, json).is_ok()
            && std::fs::rename(&tmp, &dst).is_ok()
            && let Ok(mut guard) = cache.lock()
        {
            guard.insert(self.node_id.clone(), (fingerprint, now_ms));
        }
    }

    pub async fn discover_peers(&self, sync_dir: Option<&Path>) -> Vec<DiscoveredRemotePeer> {
        let now = now_unix_ms_remote();
        let mut map: HashMap<String, DiscoveredRemotePeer> = HashMap::new();

        if let Some(dir) = sync_dir {
            let folder = dir.join(".skillpass-remote-nodes");
            if let Ok(rd) = std::fs::read_dir(&folder) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if p.extension().and_then(|e| e.to_str()) != Some("json") {
                        continue;
                    }
                    if let Ok(raw) = std::fs::read(&p)
                        && let Ok(mut doc) = serde_json::from_slice::<DiscoveredRemotePeer>(&raw)
                        && doc.node_id != self.node_id
                        && !doc.node_id.is_empty()
                    {
                        doc.transport = "iroh_p2p".to_string();
                        map.insert(doc.node_id.clone(), doc);
                    }
                }
            }
        }

        let mut lan = self.lan_peers.write().await;
        lan.retain(|_, p| now.saturating_sub(p.last_seen_ms) < 25_000);
        for (nid, p) in lan.iter() {
            if nid != &self.node_id {
                map.insert(nid.clone(), p.clone());
            }
        }

        let mut out: Vec<DiscoveredRemotePeer> = map.into_values().collect();
        out.sort_by(|a, b| a.device_name.cmp(&b.device_name));
        out
    }

    async fn accept_loop(self: Arc<Self>, endpoint: Endpoint, mut stop_rx: watch::Receiver<bool>) {
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                incoming_opt = endpoint.accept() => {
                    let Some(incoming) = incoming_opt else { break; };
                    let node = Arc::clone(&self);
                    tokio::spawn(async move {
                        let Ok(conn) = incoming.await else { return; };
                        let caller_node_id = conn.remote_id().to_string();
                        loop {
                            let Ok((mut send, mut recv)) = conn.accept_bi().await else {
                                break;
                            };
                            let node_inner = Arc::clone(&node);
                            let caller_id = caller_node_id.clone();
                            tokio::spawn(async move {
                                let _ = node_inner.handle_stream(&mut send, &mut recv, &caller_id).await;
                            });
                        }
                    });
                }
            }
        }
    }

    async fn authorize_rpc(
        &self,
        auth: &RemoteRpcAuth,
        caller_node_id: &str,
    ) -> Result<(bool, bool, &'static str)> {
        let now = now_unix_ms_remote();
        let mut id = self.identity.write().await;
        if !id.account_hash.is_empty()
            && verify_rpc_auth_proof(
                &id.account_hash,
                caller_node_id,
                &self.node_id,
                &auth.auth_proof_account,
                now,
            )
        {
            return Ok((true, true, "account"));
        }
        if !id.sync_key_hash.is_empty()
            && verify_rpc_auth_proof(
                &id.sync_key_hash,
                caller_node_id,
                &self.node_id,
                &auth.auth_proof_sync,
                now,
            )
        {
            return Ok((true, true, "sync_key"));
        }
        let code_digits: String = auth.share_code.chars().filter(|c| c.is_ascii_digit()).collect();
        if code_digits.len() == 12
            && let Some(grant) = id.share_grants.get_mut(&code_digits)
            && grant.expires_at_ms > now
            && grant.status != "denied"
        {
            if !auth.viewer_name.trim().is_empty() {
                grant.viewer_name = auth.viewer_name.trim().to_string();
            }
            if grant.status == "waiting" {
                grant.status = "active".to_string();
            }
            return Ok((true, grant.allow_control, "share_code"));
        }
        Ok((false, false, "none"))
    }

    async fn handle_stream(
        &self,
        send: &mut iroh::endpoint::SendStream,
        recv: &mut iroh::endpoint::RecvStream,
        caller_node_id: &str,
    ) -> Result<()> {
        let (hdr, bin_in) = read_rpc_frame(recv).await?;
        let req: RemoteRpcReq = serde_json::from_slice(&hdr)?;
        let (authorized, allow_control, auth_method) =
            self.authorize_rpc(&req.auth, caller_node_id).await?;
        let is_peer_fs = matches!(&req.op, RemoteRpcOp::PeerFs { .. });
        let has_peer_fs_handler = self.peer_fs_handler.read().await.is_some();
        let has_actor_identity =
            !req.auth.actor_sub.trim().is_empty() || !req.auth.actor_email.trim().is_empty();
        // PeerFs strictly requires verified SkillPass.ID identity (account_hash proof)
        // for owner access, OR a signed-in SkillPass.ID actor for RolePass ACL evaluation.
        // Sync key / 12-digit share codes NEVER grant PeerFs owner access!
        let is_owner = if is_peer_fs {
            auth_method == "account"
        } else {
            authorized && allow_control
        };
        if is_peer_fs {
            if !is_owner && !(has_peer_fs_handler && has_actor_identity) {
                let resp = RemoteRpcResp::err(
                    "A gépközi fájlhozzáféréshez bejelentkezett SkillPass.ID szükséges.",
                );
                let json = serde_json::to_vec(&resp)?;
                write_rpc_frame(send, &json, &[]).await?;
                return Ok(());
            }
        } else if !authorized {
            let resp = RemoteRpcResp::err("Hitelesítés sikertelen (eltérő SkillPass.id / Sync kulcs vagy lejárt 12 számjegyű kód).");
            let json = serde_json::to_vec(&resp)?;
            write_rpc_frame(send, &json, &[]).await?;
            return Ok(());
        }
        let is_lan = self.connection_transport_route(caller_node_id).await == "lan";
        let caller_ctx = PeerFsCallerCtx {
            caller_node_id: caller_node_id.to_string(),
            actor_sub: req.auth.actor_sub.clone(),
            actor_email: req.auth.actor_email.clone(),
            is_owner,
            is_lan,
            viewer_name: req.auth.viewer_name.clone(),
        };

        let id_snap = self.identity.read().await.clone();
        let backend = Arc::clone(&self.backend);
        let mut bin_out = Vec::new();
        let resp = match req.op {
            RemoteRpcOp::Ping => {
                let displays = tokio::task::spawn_blocking(move || backend.list_displays())
                    .await
                    .unwrap_or_default();
                let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                r.displays = displays;
                r
            }
            RemoteRpcOp::ListDisplays => {
                let (displays, perms, active_cnt, asleep) = tokio::task::spawn_blocking(move || {
                    (
                        backend.list_displays(),
                        host_permissions(),
                        active_display_count(),
                        any_display_asleep(),
                    )
                })
                .await
                .unwrap_or_else(|_| (Vec::new(), HostPermissionStatus { screen_recording: false, accessibility: false }, 0, false));
                let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                r.displays = displays;
                r.host_permissions = Some(perms);
                r.active_display_count = Some(active_cnt);
                r.display_asleep = Some(asleep);
                r
            }
            RemoteRpcOp::CaptureDisplay {
                display_index,
                max_width,
            } => {
                let cap = tokio::task::spawn_blocking(move || {
                    let displays = backend.list_displays();
                    let bytes = backend.capture_display(display_index, max_width)?;
                    Ok::<_, anyhow::Error>((displays, bytes))
                })
                .await;
                match cap {
                    Ok(Ok((displays, bytes))) => {
                        bin_out = bytes;
                        let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                        r.displays = displays;
                        r
                    }
                    Ok(Err(e)) => RemoteRpcResp::err(format!("{e:#}")),
                    Err(e) => RemoteRpcResp::err(format!("{e}")),
                }
            }
            RemoteRpcOp::CaptureAllDisplays { max_width } => {
                let cap = tokio::task::spawn_blocking(move || backend.capture_all_displays(max_width))
                    .await;
                match cap {
                    Ok(items) => {
                        let mut thumbs = Vec::with_capacity(items.len());
                        let mut displays = Vec::with_capacity(items.len());
                        for (disp, res, cap_ms) in items {
                            displays.push(disp.clone());
                            match res {
                                Ok(bytes) => {
                                    let offset = bin_out.len();
                                    let len = bytes.len();
                                    bin_out.extend_from_slice(&bytes);
                                    thumbs.push(RemoteThumbMeta {
                                        display: disp,
                                        byte_offset: offset,
                                        byte_len: len,
                                        capture_ms: cap_ms,
                                        error: String::new(),
                                    });
                                }
                                Err(err) => {
                                    thumbs.push(RemoteThumbMeta {
                                        display: disp,
                                        byte_offset: 0,
                                        byte_len: 0,
                                        capture_ms: cap_ms,
                                        error: err,
                                    });
                                }
                            }
                        }
                        let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                        r.displays = displays;
                        r.thumbs = thumbs;
                        r
                    }
                    Err(e) => RemoteRpcResp::err(format!("{e}")),
                }
            }
            RemoteRpcOp::SendInput { event } => {
                if !allow_control {
                    RemoteRpcResp::err("Ez a megosztás csak megtekintési módban van (vezérlés tiltva).")
                } else {
                    let res = tokio::task::spawn_blocking(move || backend.send_input(&event))
                        .await
                        .unwrap_or_else(|e| RemoteInputResult {
                            ok: false,
                            needs_accessibility: false,
                            detail: e.to_string(),
                        });
                    let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                    r.ok = res.ok;
                    r.error = if res.ok { String::new() } else { res.detail.clone() };
                    r.input_result = Some(res);
                    r
                }
            }
            RemoteRpcOp::ClipboardPush { text } => {
                self.identity.write().await.clipboard_text = text.clone();
                let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                r.text = text;
                r
            }
            RemoteRpcOp::ClipboardPull => {
                let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                r.text = id_snap.clipboard_text;
                r
            }
            RemoteRpcOp::TalkExchange { mut envelope } => {
                if !caller_node_id.is_empty() {
                    envelope.sender_node_id = caller_node_id.to_string();
                }
                let handler_opt = self.talk_handler.read().await.clone();
                if let Some(handler) = handler_opt {
                    match (handler)(envelope, req.auth.viewer_name.clone(), allow_control).await {
                        Ok(resp_text) => {
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.text = resp_text;
                            r
                        }
                        Err(e) => RemoteRpcResp::err(format!("{e:#}")),
                    }
                } else {
                    RemoteRpcResp::err("TalkPass P2P fogadó nincs inicializálva.")
                }
            }
            RemoteRpcOp::MeshGossipPeers {
                sender_label,
                sender_addrs,
                sender_is_hub,
                known_peers,
            } => {
                let sender_record = MeshPeerRecord {
                    node_id: caller_node_id.to_string(),
                    label: sender_label,
                    addrs: sender_addrs,
                    is_hub: sender_is_hub,
                    last_seen_ms: now_unix_ms_remote(),
                };
                self.apply_mesh_peer_records(&[sender_record]).await;
                self.apply_mesh_peer_records(&known_peers).await;

                let mut response_peers = self.snapshot_mesh_records().await;
                let self_addrs: Vec<String> = self
                    .endpoint_addr()
                    .map(|a| a.ip_addrs().map(|s| s.to_string()).collect())
                    .unwrap_or_default();
                response_peers.push(MeshPeerRecord {
                    node_id: self.node_id.clone(),
                    label: id_snap.device_name.clone(),
                    addrs: self_addrs,
                    is_hub: true,
                    last_seen_ms: now_unix_ms_remote(),
                });
                let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                r.mesh_peers = response_peers;
                r
            }
            RemoteRpcOp::QueueExecuteShard { req: shard_req } => {
                let handler_opt = self.queue_handler.read().await.clone();
                if let Some(handler) = handler_opt {
                    match (handler)(shard_req, req.auth.viewer_name.clone(), allow_control).await {
                        Ok(res) => {
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.ok = res.ok;
                            r.queue_result = Some(res);
                            r
                        }
                        Err(e) => RemoteRpcResp::err(format!("{e:#}")),
                    }
                } else {
                    RemoteRpcResp::err("QueuePass P2P végrehajtó nincs inicializálva.")
                }
            }
            RemoteRpcOp::MonitorAdminUpdate { req: admin_req } => {
                let handler_opt = self.monitor_admin_handler.read().await.clone();
                if let Some(handler) = handler_opt {
                    match (handler)(admin_req, req.auth.viewer_name.clone(), allow_control).await {
                        Ok(txt) => {
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.text = txt;
                            r
                        }
                        Err(e) => RemoteRpcResp::err(format!("{e:#}")),
                    }
                } else {
                    RemoteRpcResp::err("Távoli gépkezelő (RolePass) nincs inicializálva.")
                }
            }
            RemoteRpcOp::FetchTalkAttachment {
                attachment_id,
                offset,
                max_bytes,
            } => {
                let handler_opt = self.talk_attachment_handler.read().await.clone();
                if let Some(handler) = handler_opt {
                    let clamped_max = max_bytes.clamp(4096, 4 * 1024 * 1024);
                    match (handler)(
                        attachment_id,
                        offset,
                        clamped_max,
                        caller_node_id.to_string(),
                    )
                    .await
                    {
                        Ok((chunk_meta, bytes)) => {
                            bin_out = bytes;
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.attachment_chunk = Some(chunk_meta);
                            r
                        }
                        Err(e) => RemoteRpcResp::err(format!("{e:#}")),
                    }
                } else {
                    RemoteRpcResp::err("TalkPass P2P fájlkiszolgáló nincs inicializálva.")
                }
            }
            RemoteRpcOp::PeerFs { req: pfs_req } => {
                let handler_opt = self.peer_fs_handler.read().await.clone();
                if let Some(handler) = handler_opt {
                    match (handler)(pfs_req, bin_in, caller_ctx).await {
                        Ok((pfs_resp, out_bytes)) => {
                            bin_out = out_bytes;
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.ok = pfs_resp.ok;
                            r.error = pfs_resp.error.clone();
                            r.peer_fs = Some(pfs_resp);
                            r
                        }
                        Err(e) => RemoteRpcResp::err(format!("{e:#}")),
                    }
                } else {
                    RemoteRpcResp::err("PeerFs P2P alagút nincs inicializálva.")
                }
            }
            RemoteRpcOp::WakeDisplay => {
                if !allow_control {
                    RemoteRpcResp::err("Ez a megosztás csak megtekintési módban van (vezérlés tiltva).")
                } else {
                    let (msg, displays, perms, active_cnt, asleep) =
                        tokio::task::spawn_blocking(move || {
                            let msg = wake_local_display().unwrap_or_else(|e| format!("{e:#}"));
                            (
                                msg,
                                backend.list_displays(),
                                host_permissions(),
                                active_display_count(),
                                any_display_asleep(),
                            )
                        })
                        .await
                        .unwrap_or_else(|e| {
                            (
                                e.to_string(),
                                Vec::new(),
                                HostPermissionStatus {
                                    screen_recording: false,
                                    accessibility: false,
                                },
                                0,
                                false,
                            )
                        });
                    let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                    r.text = msg;
                    r.displays = displays;
                    r.host_permissions = Some(perms);
                    r.active_display_count = Some(active_cnt);
                    r.display_asleep = Some(asleep);
                    r
                }
            }
            RemoteRpcOp::RequestPermission { kind } => {
                if !allow_control {
                    RemoteRpcResp::err("Ez a megosztás csak megtekintési módban van (vezérlés tiltva).")
                } else {
                    match tokio::task::spawn_blocking(move || request_host_permission(&kind)).await {
                        Ok(Ok(perms)) => {
                            let mut r = RemoteRpcResp::ok_empty(id_snap.device_name, id_snap.os, allow_control);
                            r.host_permissions = Some(perms);
                            r
                        }
                        Ok(Err(e)) => RemoteRpcResp::err(format!("{e:#}")),
                        Err(e) => RemoteRpcResp::err(format!("{e}")),
                    }
                }
            }
        };

        let json = serde_json::to_vec(&resp)?;
        write_rpc_frame(send, &json, &bin_out).await?;
        let _ = send.finish();
        Ok(())
    }

    async fn lan_discovery_loop(self: Arc<Self>, mut stop_rx: watch::Receiver<bool>) {
        // Spawn blocking UDP listener thread so broadcast beacons never block Tokio
        let listen_node = Arc::clone(&self);
        let listen_stop = stop_rx.clone();
        std::thread::spawn(move || {
            let bind_addr: SocketAddr = format!("0.0.0.0:{LAN_BEACON_PORT}")
                .parse()
                .unwrap();
            let Ok(raw_sock) = socket2::Socket::new(
                socket2::Domain::IPV4,
                socket2::Type::DGRAM,
                Some(socket2::Protocol::UDP),
            ) else {
                return;
            };
            let _ = raw_sock.set_reuse_address(true);
            #[cfg(unix)]
            let _ = raw_sock.set_reuse_port(true);
            if raw_sock.bind(&bind_addr.into()).is_err() {
                return;
            }
            let sock: UdpSocket = raw_sock.into();
            let _ = sock.set_read_timeout(Some(Duration::from_millis(800)));
            let _ = sock.set_broadcast(true);
            let mut buf = [0u8; 4096];
            loop {
                if *listen_stop.borrow() {
                    break;
                }
                if let Ok((len, src_addr)) = sock.recv_from(&mut buf)
                    && let Ok(pkt) = serde_json::from_slice::<LanBeaconPacket>(&buf[..len])
                    && pkt.node_id != listen_node.node_id
                    && !pkt.node_id.is_empty()
                {
                    if pkt.iroh_port > 0
                        && let Ok(remote_id) = EndpointId::from_str(pkt.node_id.trim())
                    {
                        let mut addrs: Vec<iroh::TransportAddr> = Vec::new();
                        if !src_addr.ip().is_unspecified() && !src_addr.ip().is_loopback() {
                            addrs.push(iroh::TransportAddr::Ip(SocketAddr::new(
                                src_addr.ip(),
                                pkt.iroh_port,
                            )));
                        }
                        for ip_str in &pkt.lan_ips {
                            if let Ok(ip) = ip_str.trim().parse::<std::net::IpAddr>()
                                && !ip.is_unspecified()
                                && !ip.is_loopback()
                            {
                                let candidate = iroh::TransportAddr::Ip(SocketAddr::new(
                                    ip,
                                    pkt.iroh_port,
                                ));
                                if !addrs.contains(&candidate) {
                                    addrs.push(candidate);
                                }
                            }
                        }
                        if !addrs.is_empty() {
                            let ep_addr = EndpointAddr::from_parts(remote_id, addrs);
                            if let Ok(mut sa_guard) = listen_node.static_addrs.try_write() {
                                sa_guard.insert(pkt.node_id.clone(), ep_addr);
                            }
                        }
                    }
                    let peer = DiscoveredRemotePeer {
                        short_id: pkt.node_id.chars().take(12).collect(),
                        node_id: pkt.node_id.clone(),
                        device_name: pkt.device_name,
                        os: pkt.os,
                        display_count: pkt.display_count.max(1),
                        account_hash: String::new(),
                        sync_key_hash: String::new(),
                        account_tag: pkt.account_tag,
                        sync_key_tag: pkt.sync_key_tag,
                        user_name: pkt.user_name,
                        skillpass_verified: pkt.skillpass_verified,
                        share_code_hashes: pkt.share_code_hashes,
                        transport: "lan".to_string(),
                        last_seen_ms: now_unix_ms_remote(),
                    };
                    if let Ok(mut guard) = listen_node.lan_peers.try_write() {
                        guard.insert(pkt.node_id, peer);
                    }
                }
            }
        });

        let send_sock = UdpSocket::bind("0.0.0.0:0").ok();
        if let Some(ref s) = send_sock {
            let _ = s.set_broadcast(true);
        }
        let bcast_target: SocketAddr = format!("255.255.255.255:{LAN_BEACON_PORT}")
            .parse()
            .unwrap();
        let mut ticker = tokio::time::interval(Duration::from_secs(3));
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    if let Some(ref s) = send_sock {
                        let iroh_port = self
                            .endpoint
                            .as_ref()
                            .and_then(|ep| {
                                ep.bound_sockets()
                                    .into_iter()
                                    .find(|sa| sa.is_ipv4())
                                    .or_else(|| ep.bound_sockets().into_iter().next())
                                    .map(|sa| sa.port())
                            })
                            .unwrap_or(0);
                        let mut lan_ips = detect_local_lan_ipv4s();
                        if let Some(ref ep) = self.endpoint {
                            for sa in ep.bound_sockets() {
                                if let std::net::IpAddr::V4(v4) = sa.ip()
                                    && !v4.is_unspecified()
                                    && !v4.is_loopback()
                                {
                                    let ip_s = v4.to_string();
                                    if !lan_ips.contains(&ip_s) {
                                        lan_ips.push(ip_s);
                                    }
                                }
                            }
                        }
                        let id = self.identity.read().await;
                        let now = now_unix_ms_remote();
                        let pkt = LanBeaconPacket {
                            v: 2,
                            node_id: self.node_id.clone(),
                            device_name: id.device_name.clone(),
                            os: id.os.clone(),
                            display_count: id.display_count,
                            iroh_port,
                            lan_ips: lan_ips.clone(),
                            account_tag: lan_discovery_account_tag(&id.account_hash),
                            sync_key_tag: lan_discovery_sync_tag(&id.sync_key_hash),
                            user_name: id.user_name.clone(),
                            skillpass_verified: id.skillpass_verified,
                            share_code_hashes: id
                                .share_grants
                                .iter()
                                .filter(|(_, g)| g.expires_at_ms > now && g.status != "denied")
                                .map(|(digits, _)| share_code_discovery_hint(&self.node_id, digits))
                                .collect(),
                        };
                        drop(id);
                        if let Ok(raw) = serde_json::to_vec(&pkt) {
                            let _ = s.send_to(&raw, bcast_target);
                            for ip_s in &lan_ips {
                                if let Ok(v4) = ip_s.parse::<std::net::Ipv4Addr>() {
                                    let octets = v4.octets();
                                    let subnet_bcast = SocketAddr::new(
                                        std::net::IpAddr::V4(std::net::Ipv4Addr::new(
                                            octets[0], octets[1], octets[2], 255,
                                        )),
                                        LAN_BEACON_PORT,
                                    );
                                    let _ = s.send_to(&raw, subnet_bcast);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    async fn get_connection(&self, target_node_id: &str) -> Result<Connection> {
        let Some(ref ep) = self.endpoint else {
            bail!("RemotePass P2P végpont nincs elindítva");
        };
        let remote_id = EndpointId::from_str(target_node_id.trim())
            .with_context(|| format!("Érvénytelen RemotePass Node ID: {target_node_id}"))?;

        {
            let mut pool = self.conn_pool.lock().await;
            if let Some(existing) = pool.get(target_node_id) {
                if existing.close_reason().is_none() {
                    return Ok(existing.clone());
                }
                pool.remove(target_node_id);
            }
        }

        let direct_addr = self
            .static_addrs
            .read()
            .await
            .get(target_node_id.trim())
            .cloned();

        let connect_fut = async {
            if let Some(addr) = direct_addr {
                match ep.connect(addr, REMOTE_ALPN).await {
                    Ok(conn) => Ok(conn),
                    Err(_) => ep.connect(remote_id, REMOTE_ALPN).await,
                }
            } else {
                ep.connect(remote_id, REMOTE_ALPN).await
            }
        };

        let conn = tokio::time::timeout(Duration::from_secs(10), connect_fut)
            .await
            .map_err(|_| {
                anyhow::anyhow!(
                    "RemotePass P2P csatlakozási időtúllépés (10 mp) — ellenőrizd, hogy a másik gép online van-e."
                )
            })??;

        self.conn_pool
            .lock()
            .await
            .insert(target_node_id.to_string(), conn.clone());
        Ok(conn)
    }

    pub async fn call_peer(
        &self,
        target_node_id: &str,
        share_code: Option<&str>,
        op: RemoteRpcOp,
    ) -> Result<(RemoteRpcResp, Vec<u8>)> {
        let auth = self.auth_context_for_target(target_node_id, share_code, None).await;
        let req = RemoteRpcReq { auth, op };
        let hdr = serde_json::to_vec(&req)?;

        let conn = self.get_connection(target_node_id).await?;
        let bi_res = match conn.open_bi().await {
            Ok(pair) => pair,
            Err(_) => {
                // Connection may have gone stale; evict and reconnect once
                self.conn_pool.lock().await.remove(target_node_id);
                let fresh = self.get_connection(target_node_id).await?;
                fresh.open_bi().await?
            }
        };
        let (mut send, mut recv) = bi_res;
        write_rpc_frame(&mut send, &hdr, &[]).await?;
        let _ = send.finish();

        let (resp_hdr, bin) = read_rpc_frame(&mut recv).await?;
        let resp: RemoteRpcResp = serde_json::from_slice(&resp_hdr)?;
        if !resp.ok {
            bail!("{}", if resp.error.is_empty() { "Távoli RPC hiba" } else { &resp.error });
        }
        Ok((resp, bin))
    }

    pub async fn resolve_and_join_share_code(
        &self,
        raw_input: &str,
        sync_dir: Option<&Path>,
    ) -> Result<(String, String, RemoteRpcResp)> {
        let trimmed = raw_input.trim();
        if let Some(rest) = trimmed.strip_prefix("sp-rem:") {
            let parts: Vec<&str> = rest.splitn(2, ':').collect();
            if parts.len() == 2 {
                let target_node = parts[0].trim().to_string();
                let code = normalize_share_code_digits(parts[1])
                    .unwrap_or_else(|| parts[1].trim().to_string());
                let (resp, _) = self
                    .call_peer(&target_node, Some(&code), RemoteRpcOp::Ping)
                    .await?;
                return Ok((target_node, code, resp));
            }
        }

        let Some(code) = normalize_share_code_digits(trimmed) else {
            bail!("Adj meg 12 számjegyű kódot (XXXX-XXXX-XXXX) vagy Internetes sp-rem:... meghívót!");
        };
        let digits: String = code.chars().filter(|c| c.is_ascii_digit()).collect();

        // 1. Check own share grants first (same machine test)
        if self.identity.read().await.share_grants.contains_key(&digits) {
            let displays = self.backend.list_displays();
            let id = self.identity.read().await.clone();
            return Ok((
                "self".to_string(),
                code,
                {
                    let mut r = RemoteRpcResp::ok_empty(id.device_name, id.os, true);
                    r.displays = displays;
                    r.host_permissions = Some(host_permissions());
                    r.active_display_count = Some(active_display_count());
                    r.display_asleep = Some(any_display_asleep());
                    r
                },
            ));
        }

        // 2. Check discovered LAN/Synced peers matching share_code hint
        let peers = self.discover_peers(sync_dir).await;
        for p in peers.iter().filter(|p| {
            let hint = share_code_discovery_hint(&p.node_id, &digits);
            p.share_code_hashes.contains(&hint)
        }) {
            if let Ok((resp, _)) = self
                .call_peer(&p.node_id, Some(&code), RemoteRpcOp::Ping)
                .await
            {
                return Ok((p.node_id.clone(), code, resp));
            }
        }

        // 3. Fallback: probe remaining discovered peers with Ping(code)
        for p in &peers {
            if let Ok((resp, _)) = self
                .call_peer(&p.node_id, Some(&code), RemoteRpcOp::Ping)
                .await
            {
                return Ok((p.node_id.clone(), code, resp));
            }
        }

        bail!(
            "Nem található aktív RemotePass gép ehhez a 12 számjegyű kódhoz a helyi hálózaton. Ha másik hálózatból (interneten át) csatlakozol, másold be az sp-rem:... internetes meghívót!"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockMultiDisplayBackend {
        count: u32,
        last_inputs: std::sync::Mutex<Vec<RemoteInputEvent>>,
    }

    impl RemoteHostBackend for MockMultiDisplayBackend {
        fn list_displays(&self) -> Vec<RemoteDisplayInfo> {
            (1..=self.count)
                .map(|i| RemoteDisplayInfo {
                    index: i,
                    display_id: 100 + i,
                    name: format!("Studio Display {i}"),
                    x: ((i - 1) % 3) as i32 * 2560,
                    y: ((i - 1) / 3) as i32 * 1440,
                    width: 2560,
                    height: 1440,
                    pixel_width: 5120,
                    pixel_height: 2880,
                    is_main: i == 1,
                })
                .collect()
        }

        fn capture_display(&self, display_index: u32, _max_width: u32) -> Result<Vec<u8>> {
            Ok(format!("JPEG_DISPLAY_{display_index}").into_bytes())
        }

        fn capture_all_displays(
            &self,
            _max_width: u32,
        ) -> Vec<(RemoteDisplayInfo, Result<Vec<u8>, String>, u64)> {
            self.list_displays()
                .into_iter()
                .map(|d| {
                    let bytes = format!("THUMB_{}", d.index).into_bytes();
                    (d, Ok(bytes), 12)
                })
                .collect()
        }

        fn send_input(&self, ev: &RemoteInputEvent) -> RemoteInputResult {
            self.last_inputs.lock().unwrap().push(ev.clone());
            RemoteInputResult {
                ok: true,
                needs_accessibility: false,
                detail: format!("mock ok M{}", ev.display_index),
            }
        }
    }

    #[tokio::test]
    async fn remote_p2p_two_nodes_auth_displays_and_capture_work() {
        let host_backend = Arc::new(MockMultiDisplayBackend {
            count: 6,
            last_inputs: std::sync::Mutex::new(Vec::new()),
        });
        let client_backend = Arc::new(MockMultiDisplayBackend {
            count: 1,
            last_inputs: std::sync::Mutex::new(Vec::new()),
        });

        let host = RemoteP2pNode::start_local_for_test(
            "MacStudio-6Mon".to_string(),
            host_backend.clone(),
        )
        .await
        .unwrap();
        let client = RemoteP2pNode::start_local_for_test(
            "MacBookPro".to_string(),
            client_backend,
        )
        .await
        .unwrap();
        client.register_peer_addr(host.endpoint_addr().unwrap()).await;

        host.update_identity(None, Some("owner@skillpass.id"), Some("sync-secret-123"), Some(6))
            .await;

        // 1. Mismatched identity must be rejected
        client
            .update_identity(None, Some("stranger@other.org"), Some("wrong-key"), Some(1))
            .await;
        let denied = client
            .call_peer(host.node_id(), None, RemoteRpcOp::ListDisplays)
            .await;
        assert!(denied.is_err());

        // 2. Matching SkillPass account / sync key accesses all 6 displays + captures + input
        client
            .update_identity(None, Some("owner@skillpass.id"), Some("sync-secret-123"), Some(1))
            .await;
        let (list_resp, _) = client
            .call_peer(host.node_id(), None, RemoteRpcOp::ListDisplays)
            .await
            .unwrap();
        assert_eq!(list_resp.displays.len(), 6);
        assert_eq!(list_resp.displays[5].name, "Studio Display 6");

        let (wall_resp, wall_bin) = client
            .call_peer(host.node_id(), None, RemoteRpcOp::CaptureAllDisplays { max_width: 420 })
            .await
            .unwrap();
        assert_eq!(wall_resp.thumbs.len(), 6);
        let t4 = &wall_resp.thumbs[3];
        assert_eq!(
            &wall_bin[t4.byte_offset..t4.byte_offset + t4.byte_len],
            b"THUMB_4"
        );

        let (cap6, bin6) = client
            .call_peer(
                host.node_id(),
                None,
                RemoteRpcOp::CaptureDisplay {
                    display_index: 6,
                    max_width: 1280,
                },
            )
            .await
            .unwrap();
        assert_eq!(cap6.displays.len(), 6);
        assert_eq!(bin6, b"JPEG_DISPLAY_6");

        let (list_resp, _) = client
            .call_peer(host.node_id(), None, RemoteRpcOp::ListDisplays)
            .await
            .unwrap();
        assert_eq!(list_resp.displays.len(), 6);
        assert!(list_resp.host_permissions.is_some());

        let (wake_resp, _) = client
            .call_peer(host.node_id(), None, RemoteRpcOp::WakeDisplay)
            .await
            .unwrap();
        assert!(wake_resp.ok);
        assert!(wake_resp.host_permissions.is_some());

        let (_, _) = client
            .call_peer(
                host.node_id(),
                None,
                RemoteRpcOp::SendInput {
                    event: RemoteInputEvent {
                        display_index: 5,
                        action: "click".to_string(),
                        x_pct: 42.5,
                        y_pct: 61.0,
                        ..Default::default()
                    },
                },
            )
            .await
            .unwrap();
        assert_eq!(host_backend.last_inputs.lock().unwrap()[0].display_index, 5);

        // 3. Guest with 12-digit share code succeeds via sp-rem:<node_id>:<code>
        client
            .update_identity(None, Some("guest@other.org"), Some(""), Some(1))
            .await;
        host.register_share_grant("1234-5678-9012", true, now_unix_ms_remote() + 60_000)
            .await;
        let invite = format!("sp-rem:{}:1234-5678-9012", host.node_id());
        let (resolved_id, code, ping_resp) = client
            .resolve_and_join_share_code(&invite, None)
            .await
            .unwrap();
        assert_eq!(resolved_id, host.node_id());
        assert_eq!(code, "1234-5678-9012");
        assert_eq!(ping_resp.displays.len(), 6);

        client.shutdown().await;
        host.shutdown().await;
    }

    #[tokio::test]
    async fn talk_p2p_exchange_between_two_nodes_works() {
        let win_backend = Arc::new(MockMultiDisplayBackend {
            count: 1,
            last_inputs: std::sync::Mutex::new(Vec::new()),
        });
        let mac_backend = Arc::new(MockMultiDisplayBackend {
            count: 1,
            last_inputs: std::sync::Mutex::new(Vec::new()),
        });

        let win_node = RemoteP2pNode::start_local_for_test("Windows-Laptop".to_string(), win_backend)
            .await
            .unwrap();
        let mac_node = RemoteP2pNode::start_local_for_test("Kerek-MacBook-Pro".to_string(), mac_backend)
            .await
            .unwrap();

        win_node
            .update_identity(None, Some("istvan@skillpass.id"), Some("shared-talk-key"), Some(1))
            .await;
        mac_node
            .update_identity(None, Some("istvan@skillpass.id"), Some("shared-talk-key"), Some(1))
            .await;
        mac_node
            .update_identity_user(Some("Istvan Kerek".to_string()), true)
            .await;

        mac_node
            .register_peer_addr(win_node.endpoint_addr().unwrap())
            .await;

        let received: Arc<std::sync::Mutex<Vec<(TalkP2pEnvelope, String)>>> =
            Arc::new(std::sync::Mutex::new(Vec::new()));
        let rec_clone = Arc::clone(&received);
        win_node
            .set_talk_handler(Arc::new(move |env, viewer, _ctrl| {
                let rec = Arc::clone(&rec_clone);
                Box::pin(async move {
                    let room = env.room.clone();
                    rec.lock().unwrap().push((env, viewer));
                    Ok(serde_json::json!({ "ok": true, "room": room }).to_string())
                })
            }))
            .await;

        let resp = mac_node
            .send_talk_exchange(
                win_node.node_id(),
                TalkP2pEnvelope {
                    event_type: "message".to_string(),
                    room: "talk:chn_general".to_string(),
                    sender_node_id: mac_node.node_id().to_string(),
                    sender_device_name: "Kerek-MacBook-Pro".to_string(),
                    sender_os: "macos aarch64".to_string(),
                    since_ms: 0,
                    payload_json: "{\"body\":\"Hello Windows!\"}".to_string(),
                },
            )
            .await
            .unwrap();
        assert!(resp.contains("chn_general"));
        {
            let items = received.lock().unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].0.sender_device_name, "Kerek-MacBook-Pro");
            assert_eq!(items[0].0.payload_json, "{\"body\":\"Hello Windows!\"}");
        }

        mac_node.shutdown().await;
        win_node.shutdown().await;
    }

    #[tokio::test]
    async fn lan_beacon_strips_raw_hashes_and_rejects_raw_or_replayed_rpc_auth() {
        let acct_hash = sha256_hex("owner@skillpass.id");
        let sync_hash = sha256_hex("syncsecret123");
        let pkt = LanBeaconPacket {
            v: 2,
            node_id: "node-a".to_string(),
            device_name: "Studio".to_string(),
            os: "macos".to_string(),
            display_count: 1,
            iroh_port: 49210,
            lan_ips: vec!["192.168.28.70".to_string()],
            account_tag: lan_discovery_account_tag(&acct_hash),
            sync_key_tag: lan_discovery_sync_tag(&sync_hash),
            user_name: "Istvan".to_string(),
            skillpass_verified: true,
            share_code_hashes: vec![],
        };
        let serialized = serde_json::to_string(&pkt).unwrap();
        assert!(serialized.contains("\"iroh_port\":49210"));
        assert!(serialized.contains("192.168.28.70"));
        assert!(!serialized.contains(&acct_hash));
        assert!(!serialized.contains(&sync_hash));
        assert!(!serialized.contains("account_hash"));
        assert!(!serialized.contains("sync_key_hash"));

        let host_backend = Arc::new(MockMultiDisplayBackend {
            count: 2,
            last_inputs: std::sync::Mutex::new(Vec::new()),
        });
        let host = RemoteP2pNode::start_local_for_test("Host".to_string(), host_backend)
            .await
            .unwrap();
        host.update_identity(None, Some("owner@skillpass.id"), Some("sync-secret-123"), Some(2))
            .await;

        let caller_id = "attacker-node-id";
        // Raw hash replay (old insecure wire attack) must be rejected
        let raw_replay = RemoteRpcAuth {
            account_hash: acct_hash.clone(),
            sync_key_hash: sync_hash.clone(),
            auth_proof_sync: String::new(),
            auth_proof_account: String::new(),
            auth_bucket_min: 0,
            share_code: String::new(),
            viewer_name: "Evil".to_string(),
            actor_sub: String::new(),
            actor_email: String::new(),
        };
        let (ok_raw, _, _) = host.authorize_rpc(&raw_replay, caller_id).await.unwrap();
        assert!(!ok_raw);

        // Beacon tag replay as proof must be rejected
        let tag_replay = RemoteRpcAuth {
            auth_proof_sync: lan_discovery_sync_tag(&sync_hash),
            auth_proof_account: lan_discovery_account_tag(&acct_hash),
            ..Default::default()
        };
        let (ok_tag, _, _) = host.authorize_rpc(&tag_replay, caller_id).await.unwrap();
        assert!(!ok_tag);

        // Proof bound to a DIFFERENT caller/target must fail even with right secret
        let now_min = now_unix_ms_remote() / 60_000;
        let host_sync_hash = host.identity.read().await.sync_key_hash.clone();
        let wrong_caller_proof = compute_rpc_auth_proof(
            &host_sync_hash,
            "some-other-caller",
            host.node_id(),
            now_min,
        );
        let (ok_wrong_caller, _, _) = host
            .authorize_rpc(
                &RemoteRpcAuth {
                    auth_proof_sync: wrong_caller_proof,
                    ..Default::default()
                },
                caller_id,
            )
            .await
            .unwrap();
        assert!(!ok_wrong_caller);

        // Proof bound to exact (caller_id, host.node_id()) succeeds with "sync_key" method
        // (must NOT be confused with "account" for PeerFs owner access!)
        let valid_proof =
            compute_rpc_auth_proof(&host_sync_hash, caller_id, host.node_id(), now_min);
        let (ok_valid, ctrl, method) = host
            .authorize_rpc(
                &RemoteRpcAuth {
                    auth_proof_sync: valid_proof,
                    ..Default::default()
                },
                caller_id,
            )
            .await
            .unwrap();
        assert!(ok_valid);
        assert!(ctrl);
        assert_eq!(method, "sync_key");

        // Account proof returns "account" method
        let host_acct_hash = host.identity.read().await.account_hash.clone();
        let valid_acct_proof =
            compute_rpc_auth_proof(&host_acct_hash, caller_id, host.node_id(), now_min);
        let (ok_acct, acct_ctrl, acct_method) = host
            .authorize_rpc(
                &RemoteRpcAuth {
                    auth_proof_account: valid_acct_proof,
                    ..Default::default()
                },
                caller_id,
            )
            .await
            .unwrap();
        assert!(ok_acct);
        assert!(acct_ctrl);
        assert_eq!(acct_method, "account");

        host.shutdown().await;
    }

    #[tokio::test]
    async fn mesh_hub_gossip_propagates_vpn_peer_addresses_over_iroh() {
        let hub = RemoteP2pNode::start_local_for_test(
            "OfficeHub".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();
        let client_a = RemoteP2pNode::start_local_for_test(
            "Laptop-A".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();
        let client_b = RemoteP2pNode::start_local_for_test(
            "Phone-B".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();

        for node in [&hub, &client_a, &client_b] {
            node.update_identity(None, Some("team@corp.local"), Some("mesh-vpn-secret"), Some(1))
                .await;
        }

        // Neither A nor B knows each other initially — both only know Hub's static address.
        let hub_addr = hub.endpoint_addr().unwrap();
        client_a.register_peer_addr(hub_addr.clone()).await;
        client_b.register_peer_addr(hub_addr).await;

        let shared_by_a = client_a.gossip_with_peer(hub.node_id(), false).await.unwrap();
        assert!(shared_by_a.iter().any(|p| p.node_id == hub.node_id()));

        let shared_by_b = client_b.gossip_with_peer(hub.node_id(), false).await.unwrap();
        assert!(
            shared_by_b.iter().any(|p| p.node_id == client_a.node_id()),
            "Expected Hub gossip to teach B about A's address without external servers"
        );

        let b_known_a = client_b.static_addrs.read().await.contains_key(client_a.node_id());
        assert!(b_known_a);

        client_a.shutdown().await;
        client_b.shutdown().await;
        hub.shutdown().await;
    }

    #[tokio::test]
    async fn queue_execute_shard_over_iroh_two_nodes_works() {
        let host = RemoteP2pNode::start_local_for_test(
            "MacStudio-Worker".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();
        let caller = RemoteP2pNode::start_local_for_test(
            "MacBook-Caller".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();

        host.update_identity(None, Some("team@corp.local"), Some("queue-key-secret"), Some(1))
            .await;
        caller
            .update_identity(None, Some("team@corp.local"), Some("queue-key-secret"), Some(1))
            .await;

        host.set_queue_handler(Arc::new(|qreq, _viewer, _ctrl| {
            Box::pin(async move {
                let hash = sha256_hex(&qreq.sample_text);
                Ok(QueueShardExecResp {
                    ok: true,
                    worker_node_id: "worker-studio".into(),
                    worker_name: "MacStudio-Worker".into(),
                    output_blake3: hash,
                    summary: format!("Processed {} via {}", qreq.shard_id, qreq.model_id),
                    pii_redacted_count: 1,
                    elapsed_ms: 4,
                    executed_via: "iroh_p2p".into(),
                })
            })
        }))
        .await;

        caller.register_peer_addr(host.endpoint_addr().unwrap()).await;
        let resp = caller
            .execute_remote_queue_shard(
                host.node_id(),
                QueueShardExecReq {
                    job_id: "job_1".into(),
                    shard_id: "sh_0".into(),
                    job_type: "markdown_pii_anonymize".into(),
                    model_id: "qwen2.5-7b".into(),
                    input_ref: "local:///tmp/doc.md".into(),
                    pq_envelope_id: "sppq_test".into(),
                    pq_ciphertext_hex: String::new(),
                    sample_text: "Confidential contract #123".into(),
                },
            )
            .await
            .unwrap();

        assert!(resp.ok);
        assert_eq!(resp.executed_via, "iroh_p2p");
        assert_eq!(resp.worker_name, "MacStudio-Worker");
        assert_eq!(resp.pii_redacted_count, 1);
        assert!(resp.summary.contains("sh_0"));
        assert_eq!(resp.output_blake3.len(), 64);

        caller.shutdown().await;
        host.shutdown().await;
    }

    #[tokio::test]
    async fn publish_to_sync_dir_cleans_conflicts_and_throttles_rewrites() {
        let tmp = std::env::temp_dir().join(format!("sp_remote_pub_{}", now_unix_ms_remote()));
        let nodes_dir = tmp.join(".skillpass-remote-nodes");
        std::fs::create_dir_all(&nodes_dir).unwrap();
        let legacy_conflict = nodes_dir.join("abc123456789 (ütközés - peer 20261212-120000).json");
        std::fs::write(&legacy_conflict, b"{}").unwrap();

        let node = RemoteP2pNode::start_local_for_test(
            "TestHost".into(),
            Arc::new(MockMultiDisplayBackend {
                count: 1,
                last_inputs: std::sync::Mutex::new(Vec::new()),
            }),
        )
        .await
        .unwrap();

        node.publish_to_sync_dir(&tmp).await;
        assert!(!legacy_conflict.exists(), "legacy conflict file should be cleaned up");
        let short_id: String = node.node_id().chars().take(12).collect();
        let main_file = nodes_dir.join(format!("{short_id}.json"));
        assert!(main_file.exists(), "canonical presence descriptor must exist");

        let m1 = std::fs::metadata(&main_file).unwrap().modified().unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        node.publish_to_sync_dir(&tmp).await;
        let m2 = std::fs::metadata(&main_file).unwrap().modified().unwrap();
        assert_eq!(m1, m2, "unchanged metadata within 90s window should skip disk rewrite");

        node.shutdown().await;
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
