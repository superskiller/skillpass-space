use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

pub mod drives;
pub use drives::*;
pub mod migrations;
pub mod superapp;
pub use superapp::*;
pub mod pii;
pub mod brain;
pub use brain::*;
pub mod anonim;
pub use anonim::*;
pub mod pq;
pub mod sqlcipher;
pub use sqlcipher::DbEncryptionStatusDto;
pub mod suite;
pub use suite::*;
pub mod contacts_crm;
pub use contacts_crm::*;
pub mod ecc;
pub mod gov;
pub mod gov_ext;
pub mod harness;
pub mod swarm_s1;
pub mod recordpass;
pub use ecc::*;
pub use gov_ext::*;
pub use harness::*;
pub use swarm_s1::*;
pub use recordpass::*;

use anyhow::{Context, Result, bail};
use argon2::Argon2;
use bip39::Mnemonic;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use curve25519_dalek::{constants::X25519_BASEPOINT, montgomery::MontgomeryPoint};
use filepass_core::{EntryBadges, FileEntry, ListDirResponse, RedundancyLevel, VfsUri};
use rand::RngCore;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use walkdir::WalkDir;
use zeroize::Zeroizing;

pub const VOLUME_MARKER_FILE: &str = ".filepass-volume.json";
pub const ZK_CLOUD_BLOB_MAGIC: &[u8; 6] = b"SPZK1\0";
pub const ZK_CLOUD_BLOB_CONTEXT: &str = "skillpass-zk/v1/cloud-blob";
pub const ZK_CLOUD_JSON_CONTEXT: &str = "skillpass-zk/v1/cloud-json";
pub const QUEUE_SHARD_ENVELOPE_ALG: &str = "x25519_blake3_chacha20";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct X25519KeypairDto {
    pub public_key_hex: String,
    pub key_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QueueShardEnvelope {
    pub version: u8,
    pub alg: String,
    pub key_id: String,
    pub aad: String,
    pub epk_hex: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
    pub payload_commitment_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditChainEntryDto {
    pub seq: i64,
    pub id: String,
    pub ts_ms: u64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub detail_json: String,
    pub prev_hash: String,
    pub entry_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditChainVerifyDto {
    pub valid: bool,
    pub total_entries: usize,
    pub broken_at_seq: Option<i64>,
    pub head_hash: String,
    pub detail: String,
}

pub fn x25519_public_from_secret(sk: &[u8; 32]) -> [u8; 32] {
    X25519_BASEPOINT.mul_clamped(*sk).to_bytes()
}

pub fn x25519_key_id(pk: &[u8; 32]) -> String {
    let hex = blake3::hash(pk).to_hex();
    format!("x25519_{}", &hex[..16])
}

pub fn seal_x25519_shard_envelope(
    recipient_pk: &[u8; 32],
    aad: &str,
    plaintext: &[u8],
) -> Result<QueueShardEnvelope> {
    let mut esk = Zeroizing::new([0u8; 32]);
    rand::rng().fill_bytes(&mut *esk);
    let epk = X25519_BASEPOINT.mul_clamped(*esk).to_bytes();
    let shared = Zeroizing::new(MontgomeryPoint(*recipient_pk).mul_clamped(*esk).to_bytes());
    if *shared == [0u8; 32] {
        bail!("Invalid X25519 recipient public key (low-order point rejected)");
    }

    let mut ikm = Zeroizing::new(Vec::with_capacity(96));
    ikm.extend_from_slice(&*shared);
    ikm.extend_from_slice(&epk);
    ikm.extend_from_slice(recipient_pk);
    let sym_key = Zeroizing::new(blake3::derive_key("skillpass-zk/v1/x25519-shard-chacha20", &ikm));

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*sym_key));
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("Queue shard X25519 AEAD encryption failed"))?;
    let commitment = blake3::hash(&ciphertext).to_hex().to_string();

    Ok(QueueShardEnvelope {
        version: 1,
        alg: QUEUE_SHARD_ENVELOPE_ALG.to_string(),
        key_id: x25519_key_id(recipient_pk),
        aad: aad.to_string(),
        epk_hex: hex::encode(epk),
        nonce_hex: hex::encode(nonce_bytes),
        ciphertext_hex: hex::encode(&ciphertext),
        payload_commitment_hex: commitment,
    })
}

pub fn open_x25519_shard_envelope(
    recipient_sk: &[u8; 32],
    expected_aad: &str,
    env: &QueueShardEnvelope,
) -> Result<Vec<u8>> {
    if env.version != 1 {
        bail!("Unsupported queue shard envelope version: {}", env.version);
    }
    if env.aad != expected_aad {
        bail!("Queue shard envelope AAD mismatch");
    }
    let recipient_pk = x25519_public_from_secret(recipient_sk);
    let epk_vec = hex::decode(&env.epk_hex).context("Invalid epk_hex")?;
    let epk: [u8; 32] = epk_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("epk_hex must be 32 bytes"))?;
    let shared = Zeroizing::new(MontgomeryPoint(epk).mul_clamped(*recipient_sk).to_bytes());
    if *shared == [0u8; 32] {
        bail!("Invalid X25519 ephemeral public key (low-order point rejected)");
    }

    let mut ikm = Zeroizing::new(Vec::with_capacity(96));
    ikm.extend_from_slice(&*shared);
    ikm.extend_from_slice(&epk);
    ikm.extend_from_slice(&recipient_pk);
    let sym_key = Zeroizing::new(blake3::derive_key("skillpass-zk/v1/x25519-shard-chacha20", &ikm));

    let nonce_vec = hex::decode(&env.nonce_hex).context("Invalid nonce_hex")?;
    if nonce_vec.len() != 12 {
        bail!("nonce_hex must be 12 bytes");
    }
    let ct = hex::decode(&env.ciphertext_hex).context("Invalid ciphertext_hex")?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*sym_key));
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_vec),
            Payload {
                msg: ct.as_slice(),
                aad: expected_aad.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("X25519 queue shard AEAD verification failed"))
}

fn compute_audit_entry_hash(
    seq: i64,
    id: &str,
    ts_ms: u64,
    actor: &str,
    action: &str,
    target: &str,
    detail_json: &str,
    prev_hash: &str,
) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"sp-audit-v1|");
    hasher.update(seq.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(id.as_bytes());
    hasher.update(b"|");
    hasher.update(ts_ms.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(actor.as_bytes());
    hasher.update(b"|");
    hasher.update(action.as_bytes());
    hasher.update(b"|");
    hasher.update(target.as_bytes());
    hasher.update(b"|");
    hasher.update(detail_json.as_bytes());
    hasher.update(b"|");
    hasher.update(prev_hash.as_bytes());
    hasher.finalize().to_hex().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ZkCloudEnvelope {
    pub version: u8,
    pub alg: String,
    pub aad: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
}

/// Returns true if `data` starts with the `SPZK1\0` client-side Zero-Knowledge AEAD header.
pub fn is_zk_cloud_blob(data: &[u8]) -> bool {
    data.starts_with(ZK_CLOUD_BLOB_MAGIC)
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_scopes() -> String {
    "openid profile email offline_access".to_string()
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OidcEndpointsOverride {
    #[serde(default)]
    pub authorization_endpoint: String,
    #[serde(default)]
    pub token_endpoint: String,
    #[serde(default)]
    pub userinfo_endpoint: String,
    #[serde(default)]
    pub jwks_uri: String,
    #[serde(default)]
    pub revocation_endpoint: String,
    #[serde(default)]
    pub end_session_endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillPassAuthConfig {
    pub issuer_url: String,
    pub client_id: String,
    #[serde(default)]
    pub account_email: String,
    #[serde(default)]
    pub account_name: String,
    #[serde(default)]
    pub preferred_username: String,
    #[serde(default)]
    pub picture_url: String,
    #[serde(default)]
    pub subject_id: String,
    #[serde(default)]
    pub connected: bool,
    #[serde(default = "default_scopes")]
    pub scopes: String,
    #[serde(default)]
    pub org_id: String,
    #[serde(default)]
    pub fixed_redirect_port: Option<u16>,
    #[serde(default)]
    pub custom_endpoints: Option<OidcEndpointsOverride>,
    #[serde(default)]
    pub allow_insecure_http_issuer: bool,
}

impl Default for SkillPassAuthConfig {
    fn default() -> Self {
        Self {
            issuer_url: "https://skillpass.id".to_string(),
            client_id: "skillpass-space".to_string(),
            account_email: String::new(),
            account_name: String::new(),
            preferred_username: String::new(),
            picture_url: String::new(),
            subject_id: String::new(),
            connected: false,
            scopes: default_scopes(),
            org_id: String::new(),
            fixed_redirect_port: None,
            custom_endpoints: None,
            allow_insecure_http_issuer: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VaultMetaFile {
    version: u32,
    pass_salt_hex: String,
    pass_nonce_hex: String,
    pass_wrapped_dek_hex: String,
    rec_salt_hex: String,
    rec_nonce_hex: String,
    rec_wrapped_dek_hex: String,
    created_at_ms: u64,
    #[serde(default = "default_recovery_words_legacy")]
    recovery_words: u8,
}

fn default_recovery_words_legacy() -> u8 {
    12
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct VaultPrefsFile {
    auto_lock_minutes: u32,
}

impl Default for VaultPrefsFile {
    fn default() -> Self {
        Self {
            auto_lock_minutes: 15,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct VolumeMarker {
    volume_id: String,
    label: String,
    created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultStatusDto {
    pub initialized: bool,
    pub unlocked: bool,
    pub vault_dir: String,
    pub secret_count: usize,
    pub skillpass_auth: SkillPassAuthConfig,
    pub total_volumes: usize,
    pub total_files: usize,
    pub red_files: usize,
    pub yellow_files: usize,
    pub green_files: usize,
    pub pq_algorithm: String,
    pub pq_key_id: Option<String>,
    pub auto_lock_minutes: u32,
    pub container_count: usize,
    pub recovery_words: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecretMetaDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub preview: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogVolumeDto {
    pub id: String,
    pub label: String,
    pub mount_path: String,
    pub fs_type: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub last_seen_ms: u64,
    pub is_cloud: bool,
    pub is_online: bool,
    pub file_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanSummaryDto {
    pub volume_id: String,
    pub label: String,
    pub scanned_files: usize,
    pub hashed_files: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogSearchHit {
    pub volume_id: String,
    pub volume_label: String,
    pub is_online: bool,
    pub name: String,
    pub rel_path: String,
    pub catalog_uri: String,
    pub local_uri: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub extension: String,
    pub blake3: Option<String>,
    pub redundancy: RedundancyLevel,
    pub copy_count: u32,
    pub has_cloud: bool,
    pub copy_volumes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetCopyLocationDto {
    pub volume_id: String,
    pub volume_label: String,
    pub mount_path: String,
    pub host_name: String,
    pub is_cloud: bool,
    pub is_removable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetSafetyItemDto {
    pub blake3_short: String,
    pub name: String,
    pub rel_path: String,
    pub size: u64,
    pub copy_count: u32,
    pub redundancy: String,
    pub has_offsite: bool,
    pub locations: Vec<AssetCopyLocationDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetSafetyReportDto {
    pub total_files: usize,
    pub total_hashed_files: usize,
    pub unhashed_files: usize,
    pub unique_content_hashes: usize,
    pub red_files: usize,
    pub yellow_files: usize,
    pub green_files: usize,
    pub red_bytes: u64,
    pub yellow_bytes: u64,
    pub green_bytes: u64,
    pub total_volumes: usize,
    pub distinct_media_count: usize,
    pub offsite_or_cloud_volumes: usize,
    pub distinct_hosts: usize,
    pub rule_3_copies_pct: f64,
    pub rule_2_media_ok: bool,
    pub rule_1_offsite_ok: bool,
    pub overall_score: u8,
    pub filter: String,
    pub items: Vec<AssetSafetyItemDto>,
}

#[derive(Clone)]
pub struct VaultManager {
    vault_dir: PathBuf,
    conn: Arc<Mutex<Connection>>,
    unlocked_dek: Arc<Mutex<Option<Zeroizing<[u8; 32]>>>>,
    last_activity_ms: Arc<Mutex<u64>>,
    auto_lock_minutes: Arc<Mutex<u32>>,
}

impl VaultManager {
    pub fn open(vault_dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&vault_dir)
            .with_context(|| format!("Failed to create vault dir {}", vault_dir.display()))?;
        let db_path = vault_dir.join("catalog.db");
        let (conn, _db_mode) = sqlcipher::open_catalog_connection(&vault_dir, &db_path)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS volumes (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                mount_path TEXT NOT NULL,
                fs_type TEXT NOT NULL,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                available_bytes INTEGER NOT NULL DEFAULT 0,
                last_seen_ms INTEGER NOT NULL DEFAULT 0,
                is_cloud INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS entries (
                volume_id TEXT NOT NULL,
                rel_path TEXT NOT NULL,
                name TEXT NOT NULL,
                size INTEGER NOT NULL DEFAULT 0,
                modified_ms INTEGER NOT NULL DEFAULT 0,
                blake3 TEXT,
                is_dir INTEGER NOT NULL DEFAULT 0,
                extension TEXT NOT NULL DEFAULT '',
                has_ai_md INTEGER NOT NULL DEFAULT 0,
                has_par2 INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (volume_id, rel_path)
            );
            CREATE INDEX IF NOT EXISTS idx_entries_blake3 ON entries(blake3);
            CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
                name,
                rel_path,
                volume_id UNINDEXED
            );
            CREATE TABLE IF NOT EXISTS vault_secrets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                nonce_hex TEXT NOT NULL,
                ciphertext_hex TEXT NOT NULL,
                preview TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS drives (
                id TEXT PRIMARY KEY,
                hardware_fingerprint TEXT NOT NULL UNIQUE,
                fingerprint_confidence TEXT NOT NULL,
                generic_bridge_warning INTEGER NOT NULL DEFAULT 0,
                volume_uuid TEXT NOT NULL DEFAULT '',
                manufacturer TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL DEFAULT '',
                serial_masked TEXT NOT NULL DEFAULT '',
                bus_type TEXT NOT NULL DEFAULT '',
                is_removable INTEGER NOT NULL DEFAULT 0,
                label TEXT NOT NULL,
                last_mount_path TEXT NOT NULL DEFAULT '',
                fs_type TEXT NOT NULL DEFAULT '',
                total_bytes INTEGER NOT NULL DEFAULT 0,
                available_bytes INTEGER NOT NULL DEFAULT 0,
                used_bytes INTEGER NOT NULL DEFAULT 0,
                folder_count INTEGER NOT NULL DEFAULT 0,
                file_count INTEGER NOT NULL DEFAULT 0,
                first_seen_ms INTEGER NOT NULL DEFAULT 0,
                last_seen_ms INTEGER NOT NULL DEFAULT 0,
                last_device_name TEXT NOT NULL DEFAULT '',
                last_user_sub TEXT NOT NULL DEFAULT '',
                last_user_label TEXT NOT NULL DEFAULT '',
                cloud_sync_opt_in INTEGER NOT NULL DEFAULT 0,
                share_policy_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE IF NOT EXISTS drive_sightings (
                id TEXT PRIMARY KEY,
                drive_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                os TEXT NOT NULL,
                user_sub TEXT NOT NULL,
                user_label TEXT NOT NULL,
                mount_path TEXT NOT NULL,
                seen_at_ms INTEGER NOT NULL,
                was_wiped_or_reformatted INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_drive_sightings ON drive_sightings(drive_id, seen_at_ms DESC);
            CREATE TABLE IF NOT EXISTS drive_snapshots (
                id TEXT PRIMARY KEY,
                drive_id TEXT NOT NULL,
                device_name TEXT NOT NULL,
                user_sub TEXT NOT NULL,
                scanned_at_ms INTEGER NOT NULL,
                file_count INTEGER NOT NULL DEFAULT 0,
                folder_count INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                added_count INTEGER NOT NULL DEFAULT 0,
                modified_count INTEGER NOT NULL DEFAULT 0,
                deleted_count INTEGER NOT NULL DEFAULT 0,
                renamed_count INTEGER NOT NULL DEFAULT 0,
                bitrot_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_drive_snapshots ON drive_snapshots(drive_id, scanned_at_ms DESC);
            CREATE TABLE IF NOT EXISTS drive_change_events (
                id TEXT PRIMARY KEY,
                snapshot_id TEXT NOT NULL,
                drive_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                rel_path TEXT NOT NULL,
                old_rel_path TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                old_blake3 TEXT NOT NULL DEFAULT '',
                new_blake3 TEXT NOT NULL DEFAULT '',
                detected_at_ms INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_drive_changes ON drive_change_events(drive_id, detected_at_ms DESC);

            CREATE TABLE IF NOT EXISTS audit_chain (
                seq INTEGER PRIMARY KEY,
                id TEXT NOT NULL UNIQUE,
                ts_ms INTEGER NOT NULL,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                target TEXT NOT NULL,
                detail_json TEXT NOT NULL DEFAULT '{}',
                prev_hash TEXT NOT NULL,
                entry_hash TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_chain_ts ON audit_chain(ts_ms DESC);

            CREATE TABLE IF NOT EXISTS pii_sessions (
                session_id TEXT PRIMARY KEY,
                token_envelope_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS vault_containers (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                original_name TEXT NOT NULL,
                original_path TEXT NOT NULL,
                original_size INTEGER NOT NULL DEFAULT 0,
                original_blake3 TEXT NOT NULL,
                container_path TEXT NOT NULL,
                container_size INTEGER NOT NULL DEFAULT 0,
                pq_alg TEXT NOT NULL,
                pq_key_id TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_vault_containers_created ON vault_containers(created_at_ms DESC);

            CREATE TABLE IF NOT EXISTS connect_device_secrets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                nonce_hex TEXT NOT NULL,
                ciphertext_hex TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            );
            ",
        )?;
        migrations::run_migrations(&conn, &db_path)?;
        init_superapp_schema(&conn)?;
        init_suite_schema(&conn)?;
        init_brain_schema(&conn)?;
        init_anonim_schema(&conn)?;
        init_ecc_schema(&conn)?;
        gov::init_gov_schema(&conn)?;
        init_recordpass_schema(&conn)?;

        let prefs_path = vault_dir.join("vault-prefs.json");
        let prefs: VaultPrefsFile = fs::read_to_string(&prefs_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        Ok(Self {
            vault_dir,
            conn: Arc::new(Mutex::new(conn)),
            unlocked_dek: Arc::new(Mutex::new(None)),
            last_activity_ms: Arc::new(Mutex::new(Self::current_unix_ms())),
            auto_lock_minutes: Arc::new(Mutex::new(prefs.auto_lock_minutes)),
        })
    }

    pub fn schema_version(&self) -> Result<u32> {
        let guard = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        migrations::get_schema_version(&guard)
    }

    fn meta_path(&self) -> PathBuf {
        self.vault_dir.join("vault-meta.json")
    }

    fn prefs_path(&self) -> PathBuf {
        self.vault_dir.join("vault-prefs.json")
    }

    fn containers_dir(&self) -> PathBuf {
        self.vault_dir.join("containers")
    }

    fn skillpass_path(&self) -> PathBuf {
        self.vault_dir.join("skillpass-auth.json")
    }

    pub fn is_initialized(&self) -> bool {
        self.meta_path().exists()
    }

    fn enforce_auto_lock_if_expired(&self) {
        let mins = self.auto_lock_minutes.lock().map(|g| *g).unwrap_or(15);
        if mins == 0 {
            return;
        }
        let timeout_ms = (mins as u64).saturating_mul(60_000);
        let now = Self::current_unix_ms();
        let last = self.last_activity_ms.lock().map(|g| *g).unwrap_or(now);
        if now.saturating_sub(last) >= timeout_ms
            && let Ok(mut guard) = self.unlocked_dek.lock()
            && guard.is_some()
        {
            *guard = None;
        }
    }

    fn touch_activity(&self) {
        if let Ok(mut g) = self.last_activity_ms.lock() {
            *g = Self::current_unix_ms();
        }
    }

    pub fn get_auto_lock_minutes(&self) -> u32 {
        self.auto_lock_minutes.lock().map(|g| *g).unwrap_or(15)
    }

    pub fn set_auto_lock_minutes(&self, minutes: u32) -> Result<u32> {
        let clamped = minutes.min(24 * 60);
        if let Ok(mut g) = self.auto_lock_minutes.lock() {
            *g = clamped;
        }
        fs::create_dir_all(&self.vault_dir)?;
        let path = self.prefs_path();
        let tmp = path.with_extension("json.tmp");
        let prefs = VaultPrefsFile {
            auto_lock_minutes: clamped,
        };
        fs::write(&tmp, serde_json::to_string_pretty(&prefs)?)?;
        fs::rename(&tmp, &path)?;
        self.touch_activity();
        Ok(clamped)
    }

    pub fn expire_idle_for_test(&self, idle_ms_ago: u64) {
        if let Ok(mut g) = self.last_activity_ms.lock() {
            *g = Self::current_unix_ms().saturating_sub(idle_ms_ago);
        }
    }

    pub fn is_unlocked(&self) -> bool {
        self.enforce_auto_lock_if_expired();
        self.unlocked_dek.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn get_skillpass_auth(&self) -> SkillPassAuthConfig {
        let p = self.skillpass_path();
        if let Ok(raw) = fs::read_to_string(&p)
            && let Ok(cfg) = serde_json::from_str::<SkillPassAuthConfig>(&raw)
        {
            return cfg;
        }
        SkillPassAuthConfig::default()
    }

    pub fn set_skillpass_auth(&self, cfg: SkillPassAuthConfig) -> Result<SkillPassAuthConfig> {
        fs::create_dir_all(&self.vault_dir)?;
        let path = self.skillpass_path();
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&cfg)?)?;
        fs::rename(&tmp, &path)?;
        Ok(cfg)
    }

    pub fn init(&self, password: &str) -> Result<String> {
        if self.is_initialized() {
            bail!("Vault is already initialized");
        }
        if password.trim().len() < 6 {
            bail!("Master password must be at least 6 characters long");
        }

        let mut dek = Zeroizing::new([0u8; 32]);
        rand::rng().fill_bytes(&mut *dek);

        let mut entropy = Zeroizing::new([0u8; 32]);
        rand::rng().fill_bytes(&mut *entropy);
        let mnemonic = Mnemonic::from_entropy(&*entropy)
            .context("Failed to generate 24-word BIP39 recovery phrase")?;
        let phrase = Zeroizing::new(mnemonic.to_string());

        let mut pass_salt = [0u8; 16];
        let mut rec_salt = [0u8; 16];
        rand::rng().fill_bytes(&mut pass_salt);
        rand::rng().fill_bytes(&mut rec_salt);

        let kek_pass = derive_kek(password, &pass_salt)?;
        let kek_rec = derive_kek(&phrase, &rec_salt)?;

        let (pass_nonce, pass_wrapped) = wrap_dek(&dek, &kek_pass)?;
        let (rec_nonce, rec_wrapped) = wrap_dek(&dek, &kek_rec)?;

        let meta = VaultMetaFile {
            version: 2,
            pass_salt_hex: hex::encode(pass_salt),
            pass_nonce_hex: hex::encode(pass_nonce),
            pass_wrapped_dek_hex: hex::encode(pass_wrapped),
            rec_salt_hex: hex::encode(rec_salt),
            rec_nonce_hex: hex::encode(rec_nonce),
            rec_wrapped_dek_hex: hex::encode(rec_wrapped),
            created_at_ms: now_unix_ms(),
            recovery_words: 24,
        };

        let meta_path = self.meta_path();
        let tmp = meta_path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&meta)?)?;
        fs::rename(&tmp, &meta_path)?;

        *self.unlocked_dek.lock().unwrap() = Some(dek);
        self.touch_activity();
        Ok((*phrase).clone())
    }

    pub fn verify_master_password(&self, password: &str) -> Result<()> {
        let meta = self.read_meta()?;
        let salt = hex::decode(&meta.pass_salt_hex).context("Corrupt pass salt")?;
        let nonce = hex::decode(&meta.pass_nonce_hex).context("Corrupt pass nonce")?;
        let wrapped = hex::decode(&meta.pass_wrapped_dek_hex).context("Corrupt wrapped DEK")?;
        let kek = derive_kek(password, &salt)?;
        let _dek = unwrap_dek(&wrapped, &nonce, &kek).context("Invalid master password")?;
        self.touch_activity();
        Ok(())
    }

    pub fn unlock_with_password(&self, password: &str) -> Result<()> {
        let meta = self.read_meta()?;
        let salt = hex::decode(&meta.pass_salt_hex).context("Corrupt pass salt")?;
        let nonce = hex::decode(&meta.pass_nonce_hex).context("Corrupt pass nonce")?;
        let wrapped = hex::decode(&meta.pass_wrapped_dek_hex).context("Corrupt wrapped DEK")?;
        let kek = derive_kek(password, &salt)?;
        let dek = unwrap_dek(&wrapped, &nonce, &kek).context("Invalid master password")?;
        *self.unlocked_dek.lock().unwrap() = Some(dek);
        self.touch_activity();
        Ok(())
    }

    pub fn unlock_with_recovery(&self, phrase: &str) -> Result<()> {
        let parsed = Mnemonic::parse_normalized(phrase.trim())
            .context("Invalid 12-word or 24-word BIP39 recovery phrase")?;
        let normalized = parsed.to_string();
        let meta = self.read_meta()?;
        let salt = hex::decode(&meta.rec_salt_hex).context("Corrupt recovery salt")?;
        let nonce = hex::decode(&meta.rec_nonce_hex).context("Corrupt recovery nonce")?;
        let wrapped =
            hex::decode(&meta.rec_wrapped_dek_hex).context("Corrupt recovery wrapped DEK")?;
        let kek = derive_kek(&normalized, &salt)?;
        let dek = unwrap_dek(&wrapped, &nonce, &kek)
            .context("Recovery phrase does not match this Vault")?;
        *self.unlocked_dek.lock().unwrap() = Some(dek);
        self.touch_activity();
        Ok(())
    }

    pub fn lock(&self) {
        if let Ok(mut guard) = self.unlocked_dek.lock() {
            *guard = None;
        }
    }

    fn read_meta(&self) -> Result<VaultMetaFile> {
        let raw = fs::read_to_string(self.meta_path())
            .context("Vault is not initialized yet")?;
        serde_json::from_str(&raw).context("Invalid vault-meta.json")
    }

    fn current_dek(&self) -> Result<Zeroizing<[u8; 32]>> {
        self.enforce_auto_lock_if_expired();
        let guard = self.unlocked_dek.lock().unwrap();
        let Some(ref dek) = *guard else {
            bail!("Vault is locked — unlock with master password or recovery phrase");
        };
        self.touch_activity();
        Ok(Zeroizing::new(**dek))
    }

    pub fn put_secret(&self, name: &str, kind: &str, plaintext: &str) -> Result<SecretMetaDto> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            bail!("Secret name cannot be empty");
        }
        let dek = self.current_dek()?;
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*dek));
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext.as_bytes())
            .map_err(|e| anyhow::anyhow!("Encryption failed: {e}"))?;

        let id = Uuid::new_v4().to_string();
        let preview = mask_secret_preview(plaintext);
        let created_at_ms = now_unix_ms();

        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO vault_secrets (id, name, kind, nonce_hex, ciphertext_hex, preview, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                clean_name,
                kind.trim(),
                hex::encode(nonce),
                hex::encode(ciphertext),
                preview,
                created_at_ms as i64
            ],
        )?;

        Ok(SecretMetaDto {
            id,
            name: clean_name.to_string(),
            kind: kind.trim().to_string(),
            preview,
            created_at_ms,
        })
    }

    pub fn list_secrets(&self) -> Result<Vec<SecretMetaDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, preview, created_at_ms FROM vault_secrets ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(SecretMetaDto {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                preview: r.get(3)?,
                created_at_ms: r.get::<_, i64>(4)? as u64,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_secret_plaintext(&self, id: &str) -> Result<String> {
        let dek = self.current_dek()?;
        let conn = self.conn.lock().unwrap();
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT nonce_hex, ciphertext_hex FROM vault_secrets WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((nonce_hex, ct_hex)) = row else {
            bail!("Secret not found");
        };
        let nonce_bytes = hex::decode(&nonce_hex)?;
        let ct_bytes = hex::decode(&ct_hex)?;
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*dek));
        let plain = cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), ct_bytes.as_slice())
            .map_err(|_| anyhow::anyhow!("Decryption failed — invalid Vault key"))?;
        String::from_utf8(plain).context("Secret is not valid UTF-8")
    }

    pub fn delete_secret(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let affected = conn.execute("DELETE FROM vault_secrets WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    fn device_seal_key(&self) -> Result<Zeroizing<[u8; 32]>> {
        let key_path = self.vault_dir.join("connect_seal.key");
        if key_path.exists() {
            let bytes = fs::read(&key_path)
                .with_context(|| format!("Failed to read device seal key {}", key_path.display()))?;
            if bytes.len() == 32 {
                let mut key = Zeroizing::new([0u8; 32]);
                key.copy_from_slice(&bytes);
                return Ok(key);
            }
        }
        let mut key = Zeroizing::new([0u8; 32]);
        rand::rng().fill_bytes(&mut *key);
        fs::write(&key_path, &*key)
            .with_context(|| format!("Failed to write device seal key {}", key_path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
        }
        Ok(key)
    }

    /// Stores a module credential/certificate key (`connect_credential`, `signpass_credential`,
    /// `signpass_cert`, etc.) in PQ Vault when unlocked; falls back to a local ChaCha20-Poly1305
    /// device-sealed key (`devseal:...`) when the Vault DEK is locked.
    pub fn put_module_secret(&self, kind: &str, name: &str, plaintext: &str) -> Result<(String, String)> {
        let clean_kind = kind.trim();
        if clean_kind.is_empty() {
            bail!("Secret kind cannot be empty");
        }
        if let Ok(meta) = self.put_secret(name, clean_kind, plaintext) {
            return Ok((meta.id, "pq_vault".to_string()));
        }
        let clean_name = name.trim();
        if clean_name.is_empty() {
            bail!("Secret name cannot be empty");
        }
        let seal_key = self.device_seal_key()?;
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*seal_key));
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext.as_bytes())
            .map_err(|e| anyhow::anyhow!("Device seal encryption failed: {e}"))?;

        let id = format!("devseal:{}", Uuid::new_v4());
        let created_at_ms = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO connect_device_secrets (id, name, nonce_hex, ciphertext_hex, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                format!("{clean_kind}:{clean_name}"),
                hex::encode(nonce),
                hex::encode(ciphertext),
                created_at_ms
            ],
        )?;
        Ok((id, "device_sealed".to_string()))
    }

    pub fn get_module_secret_plaintext(&self, secret_ref: &str) -> Result<String> {
        let trimmed = secret_ref.trim();
        if trimmed.is_empty() {
            bail!("Hiányzik a tárolt titkosított kulcs hivatkozás.");
        }
        if !trimmed.starts_with("devseal:") {
            return self.get_secret_plaintext(trimmed);
        }
        let seal_key = self.device_seal_key()?;
        let conn = self.conn.lock().unwrap();
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT nonce_hex, ciphertext_hex FROM connect_device_secrets WHERE id = ?1",
                params![trimmed],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((nonce_hex, ct_hex)) = row else {
            bail!("Module secret not found");
        };
        let nonce_bytes = hex::decode(&nonce_hex)?;
        let ct_bytes = hex::decode(&ct_hex)?;
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*seal_key));
        let plain = cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), ct_bytes.as_slice())
            .map_err(|_| anyhow::anyhow!("Device-sealed module secret decryption failed"))?;
        String::from_utf8(plain).context("Module secret is not valid UTF-8")
    }

    pub fn delete_module_secret(&self, secret_ref: &str) -> Result<bool> {
        let trimmed = secret_ref.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        if !trimmed.starts_with("devseal:") {
            return self.delete_secret(trimmed);
        }
        let conn = self.conn.lock().unwrap();
        let affected = conn.execute("DELETE FROM connect_device_secrets WHERE id = ?1", params![trimmed])?;
        Ok(affected > 0)
    }

    pub fn put_connect_secret(&self, name: &str, plaintext: &str) -> Result<(String, String)> {
        self.put_module_secret("connect_credential", name, plaintext)
    }

    pub fn get_connect_secret_plaintext(&self, secret_ref: &str) -> Result<String> {
        self.get_module_secret_plaintext(secret_ref)
    }

    pub fn delete_connect_secret(&self, secret_ref: &str) -> Result<bool> {
        self.delete_module_secret(secret_ref)
    }

    /// Encrypts an arbitrary binary cloud payload client-side using a BLAKE3 domain-separated
    /// subkey derived from the unlocked Vault DEK and bound via AAD to `aad_path`.
    /// Fails closed if the Vault is not initialized or is currently locked.
    pub fn seal_cloud_blob(&self, aad_path: &str, plaintext: &[u8]) -> Result<Vec<u8>> {
        let dek = self.current_dek()?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_BLOB_CONTEXT, &*dek));
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad: aad_path.as_bytes(),
                },
            )
            .map_err(|e| anyhow::anyhow!("Zero-Knowledge cloud blob encryption failed: {e}"))?;
        let mut out = Vec::with_capacity(ZK_CLOUD_BLOB_MAGIC.len() + nonce.len() + ct.len());
        out.extend_from_slice(ZK_CLOUD_BLOB_MAGIC);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    /// Decrypts a `SPZK1\0` client-side Zero-Knowledge AEAD cloud payload and verifies its AAD
    /// binding against `aad_path`. Fails closed if the Vault is locked or authentication fails.
    pub fn open_cloud_blob(&self, aad_path: &str, data: &[u8]) -> Result<Vec<u8>> {
        const MIN_LEN: usize = 6 + 12 + 16;
        if data.len() < MIN_LEN || !data.starts_with(ZK_CLOUD_BLOB_MAGIC) {
            bail!("Invalid Zero-Knowledge cloud blob header or truncated ciphertext");
        }
        let dek = self.current_dek()?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_BLOB_CONTEXT, &*dek));
        let nonce = &data[6..18];
        let ct = &data[18..];
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ct,
                    aad: aad_path.as_bytes(),
                },
            )
            .map_err(|_| {
                anyhow::anyhow!(
                    "Zero-Knowledge cloud blob decryption failed — wrong Vault key or tampered/mismatched path"
                )
            })
    }

    /// Serializes and encrypts a JSON structure client-side into a `ZkCloudEnvelope` bound to `aad`.
    pub fn seal_cloud_json<T: Serialize>(&self, aad: &str, value: &T) -> Result<ZkCloudEnvelope> {
        let dek = self.current_dek()?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_JSON_CONTEXT, &*dek));
        let raw = Zeroizing::new(serde_json::to_vec(value)?);
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: raw.as_slice(),
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|e| anyhow::anyhow!("Zero-Knowledge cloud JSON encryption failed: {e}"))?;
        Ok(ZkCloudEnvelope {
            version: 1,
            alg: "chacha20poly1305-blake3".to_string(),
            aad: aad.to_string(),
            nonce_hex: hex::encode(nonce),
            ciphertext_hex: hex::encode(ct),
        })
    }

    /// Decrypts and deserializes a `ZkCloudEnvelope`, verifying version and `expected_aad` binding.
    pub fn open_cloud_json<T: for<'de> Deserialize<'de>>(
        &self,
        expected_aad: &str,
        env: &ZkCloudEnvelope,
    ) -> Result<T> {
        if env.version != 1 {
            bail!("Unsupported Zero-Knowledge envelope version: {}", env.version);
        }
        if env.aad != expected_aad {
            bail!(
                "Zero-Knowledge envelope AAD mismatch (expected '{expected_aad}', got '{}')",
                env.aad
            );
        }
        let dek = self.current_dek()?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_JSON_CONTEXT, &*dek));
        let nonce_bytes = hex::decode(&env.nonce_hex).context("Corrupt ZK envelope nonce")?;
        if nonce_bytes.len() != 12 {
            bail!("Invalid ZK envelope nonce length");
        }
        let ct_bytes = hex::decode(&env.ciphertext_hex).context("Corrupt ZK envelope ciphertext")?;
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        let pt = Zeroizing::new(
            cipher
                .decrypt(
                    Nonce::from_slice(&nonce_bytes),
                    Payload {
                        msg: ct_bytes.as_slice(),
                        aad: expected_aad.as_bytes(),
                    },
                )
                .map_err(|_| {
                    anyhow::anyhow!(
                        "Zero-Knowledge cloud JSON decryption failed — wrong Vault key or tampered payload"
                    )
                })?,
        );
        serde_json::from_slice(&pt).context("Corrupt decrypted ZK JSON payload")
    }

    fn cloud_sync_key_path(&self) -> PathBuf {
        self.vault_dir.join("cloud_sync_key.bin")
    }

    /// Returns `"custom_zk_passphrase"` if a custom Zero-Knowledge sync passphrase key is configured,
    /// or `"auto_e2e"` when seamless multi-device E2E encryption is active.
    pub fn cloud_sync_key_mode(&self) -> &'static str {
        if let Ok(bytes) = fs::read(self.cloud_sync_key_path())
            && bytes.len() == 32
        {
            "custom_zk_passphrase"
        } else {
            "auto_e2e"
        }
    }

    fn read_custom_cloud_sync_key(&self) -> Option<Zeroizing<[u8; 32]>> {
        let bytes = fs::read(self.cloud_sync_key_path()).ok()?;
        if bytes.len() != 32 {
            return None;
        }
        let mut out = Zeroizing::new([0u8; 32]);
        out.copy_from_slice(&bytes);
        Some(out)
    }

    fn derive_auto_e2e_cloud_key(account_sub: &str) -> Zeroizing<[u8; 32]> {
        let norm = account_sub.trim().to_ascii_lowercase();
        let identity = if norm.is_empty() {
            "local-default".to_string()
        } else {
            norm
        };
        let key_material = blake3::hash(format!("skillpass-e2e-acct-v2:{identity}").as_bytes());
        Zeroizing::new(blake3::derive_key(
            "skillpass-space-auto-e2e-v2-2026",
            key_material.as_bytes(),
        ))
    }

    /// Configures or clears the optional custom Zero-Knowledge Sync Passphrase for cloud sync.
    /// Empty passphrase clears the custom key and restores automatic multi-device E2E mode.
    pub fn set_cloud_sync_passphrase(&self, account_sub: &str, passphrase: &str) -> Result<String> {
        let p_trim = passphrase.trim();
        let path = self.cloud_sync_key_path();
        if p_trim.is_empty() {
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
            return Ok("auto_e2e".to_string());
        }
        let norm = account_sub.trim().to_ascii_lowercase();
        let salt_hash = blake3::hash(format!("skillpass-zk-sync-v2:{norm}").as_bytes());
        let kek = derive_kek(p_trim, &salt_hash.as_bytes()[..16])?;
        let tmp = path.with_extension("bin.tmp");
        fs::write(&tmp, kek.as_slice())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, &path)?;
        Ok("custom_zk_passphrase".to_string())
    }

    fn primary_cloud_key_for_account(&self, account_sub: &str) -> Result<Zeroizing<[u8; 32]>> {
        if let Some(custom) = self.read_custom_cloud_sync_key() {
            return Ok(custom);
        }
        if !account_sub.trim().is_empty() {
            return Ok(Self::derive_auto_e2e_cloud_key(account_sub));
        }
        if let Ok(dek) = self.current_dek() {
            return Ok(dek);
        }
        bail!(
            "Zero-Knowledge kulcs nem elérhető: lépj be SkillPass.ID-vel, adj meg egyedi Szinkron jelmondatot, vagy oldd fel a Vaultot."
        )
    }

    fn candidate_cloud_keys_for_account(&self, account_sub: &str) -> Vec<Zeroizing<[u8; 32]>> {
        let mut keys = Vec::with_capacity(3);
        if let Some(custom) = self.read_custom_cloud_sync_key() {
            keys.push(custom);
        }
        if let Ok(dek) = self.current_dek() {
            keys.push(dek);
        }
        if !account_sub.trim().is_empty() {
            keys.push(Self::derive_auto_e2e_cloud_key(account_sub));
        }
        keys
    }

    /// Encrypts cloud payload bytes client-side (`SPZK1\0` ChaCha20-Poly1305) using custom ZK sync key
    /// if configured, or automatic account-scoped E2E encryption so locked local Vaults never block sync.
    pub fn seal_cloud_blob_for_account(
        &self,
        account_sub: &str,
        aad_path: &str,
        plaintext: &[u8],
    ) -> Result<Vec<u8>> {
        let key = self.primary_cloud_key_for_account(account_sub)?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_BLOB_CONTEXT, &*key));
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad: aad_path.as_bytes(),
                },
            )
            .map_err(|e| anyhow::anyhow!("Cloud E2E blob encryption failed: {e}"))?;
        let mut out = Vec::with_capacity(ZK_CLOUD_BLOB_MAGIC.len() + nonce.len() + ct.len());
        out.extend_from_slice(ZK_CLOUD_BLOB_MAGIC);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    /// Decrypts a `SPZK1\0` cloud blob using custom ZK sync key, unlocked Vault DEK, or auto E2E key.
    pub fn open_cloud_blob_for_account(
        &self,
        account_sub: &str,
        aad_path: &str,
        data: &[u8],
    ) -> Result<Vec<u8>> {
        const MIN_LEN: usize = 6 + 12 + 16;
        if data.len() < MIN_LEN || !data.starts_with(ZK_CLOUD_BLOB_MAGIC) {
            bail!("Invalid Zero-Knowledge cloud blob header or truncated ciphertext");
        }
        let nonce = &data[6..18];
        let ct = &data[18..];
        for key in self.candidate_cloud_keys_for_account(account_sub) {
            let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_BLOB_CONTEXT, &*key));
            let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
            if let Ok(pt) = cipher.decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ct,
                    aad: aad_path.as_bytes(),
                },
            ) {
                return Ok(pt);
            }
        }
        bail!(
            "Ezt a felhő fájlt egyedi Zero-Knowledge szinkron-jelszó védi. Add meg ugyanazt a szinkron-jelszót a Beállításokban!"
        )
    }

    /// Serializes & encrypts JSON into a `ZkCloudEnvelope` using account-scoped E2E or custom ZK key.
    pub fn seal_cloud_json_for_account<T: Serialize>(
        &self,
        account_sub: &str,
        aad: &str,
        value: &T,
    ) -> Result<ZkCloudEnvelope> {
        let key = self.primary_cloud_key_for_account(account_sub)?;
        let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_JSON_CONTEXT, &*key));
        let raw = Zeroizing::new(serde_json::to_vec(value)?);
        let mut nonce = [0u8; 12];
        rand::rng().fill_bytes(&mut nonce);
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: raw.as_slice(),
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|e| anyhow::anyhow!("Cloud E2E JSON encryption failed: {e}"))?;
        Ok(ZkCloudEnvelope {
            version: 1,
            alg: "chacha20poly1305-blake3".to_string(),
            aad: aad.to_string(),
            nonce_hex: hex::encode(nonce),
            ciphertext_hex: hex::encode(ct),
        })
    }

    /// Decrypts a `ZkCloudEnvelope` using custom ZK sync key, unlocked Vault DEK, or auto E2E key.
    pub fn open_cloud_json_for_account<T: for<'de> Deserialize<'de>>(
        &self,
        account_sub: &str,
        expected_aad: &str,
        env: &ZkCloudEnvelope,
    ) -> Result<T> {
        if env.version != 1 {
            bail!("Unsupported Zero-Knowledge envelope version: {}", env.version);
        }
        if env.aad != expected_aad {
            bail!(
                "Zero-Knowledge envelope AAD mismatch (expected '{expected_aad}', got '{}')",
                env.aad
            );
        }
        let nonce_bytes = hex::decode(&env.nonce_hex).context("Corrupt ZK envelope nonce")?;
        if nonce_bytes.len() != 12 {
            bail!("Invalid ZK envelope nonce length");
        }
        let ct_bytes = hex::decode(&env.ciphertext_hex).context("Corrupt ZK envelope ciphertext")?;
        for key in self.candidate_cloud_keys_for_account(account_sub) {
            let subkey = Zeroizing::new(blake3::derive_key(ZK_CLOUD_JSON_CONTEXT, &*key));
            let cipher = ChaCha20Poly1305::new(Key::from_slice(&*subkey));
            if let Ok(pt) = cipher.decrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: ct_bytes.as_slice(),
                    aad: expected_aad.as_bytes(),
                },
            ) {
                return serde_json::from_slice(&pt).context("Corrupt decrypted ZK JSON payload");
            }
        }
        bail!(
            "A felhő-pillanatkép egyedi Zero-Knowledge szinkron-jelszóval van védve. Add meg ugyanazt a szinkron-jelszót a Beállításokban!"
        )
    }

    pub fn device_x25519_keypair(&self) -> Result<(Zeroizing<[u8; 32]>, X25519KeypairDto)> {
        let dek = self.current_dek()?;
        let sk = Zeroizing::new(blake3::derive_key("skillpass-zk/v1/device-x25519-sk", &*dek));
        let pk = x25519_public_from_secret(&sk);
        Ok((
            sk,
            X25519KeypairDto {
                public_key_hex: hex::encode(pk),
                key_id: x25519_key_id(&pk),
            },
        ))
    }

    pub fn device_hybrid_pq_keypair(&self) -> Result<pq::HybridPqKeypair> {
        let dek = self.current_dek()?;
        Ok(pq::HybridPqKeypair::derive_from_seed(&dek))
    }

    pub fn device_hybrid_pq_public_key(&self) -> Result<pq::HybridPqPublicKeyDto> {
        Ok(self.device_hybrid_pq_keypair()?.public_dto())
    }

    pub fn seal_file_to_vault_container(
        &self,
        source_path: &Path,
        label_override: Option<&str>,
        remove_source: bool,
    ) -> Result<pq::VaultContainerMetaDto> {
        let kp = self.device_hybrid_pq_keypair()?;
        let meta = fs::metadata(source_path)
            .with_context(|| format!("Source file not found: {}", source_path.display()))?;
        if !meta.is_file() {
            bail!("Container source must be a regular file: {}", source_path.display());
        }
        const MAX_CONTAINER_BYTES: u64 = 128 * 1024 * 1024;
        if meta.len() > MAX_CONTAINER_BYTES {
            bail!("File exceeds 128 MiB container limit ({} bytes)", meta.len());
        }
        let raw_bytes = Zeroizing::new(fs::read(source_path)?);
        let original_blake3 = blake3::hash(&raw_bytes).to_hex().to_string();
        let original_name = source_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("asset.bin")
            .to_string();
        let label = label_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&original_name)
            .to_string();
        let id = format!("vc_{}", Uuid::new_v4().simple());
        let aad = format!("skillpass-pq/v1/container:{id}:{original_name}:{original_blake3}");
        let (blob, env) = pq::encode_vault_container_blob(&kp, &aad, &raw_bytes)?;

        let c_dir = self.containers_dir();
        fs::create_dir_all(&c_dir)?;
        let container_path = c_dir.join(format!("{id}.spvault"));
        let tmp = container_path.with_extension("spvault.tmp");
        fs::write(&tmp, &blob)?;
        fs::rename(&tmp, &container_path)?;

        let container_path_str = container_path.display().to_string();
        let container_size = blob.len() as u64;
        let original_path_str = source_path.display().to_string();
        let original_size = raw_bytes.len() as u64;
        let created_at_ms = Self::current_unix_ms();

        {
            let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.execute(
                "INSERT INTO vault_containers (
                    id, label, original_name, original_path, original_size, original_blake3,
                    container_path, container_size, pq_alg, pq_key_id, created_at_ms
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    &id,
                    &label,
                    &original_name,
                    &original_path_str,
                    original_size as i64,
                    &original_blake3,
                    &container_path_str,
                    container_size as i64,
                    &env.alg,
                    &env.key_id,
                    created_at_ms as i64,
                ],
            )?;
        }

        if remove_source {
            let _ = fs::remove_file(source_path);
        }

        Ok(pq::VaultContainerMetaDto {
            id,
            label,
            original_name,
            original_path: original_path_str,
            original_size,
            original_blake3,
            container_path: container_path_str,
            container_size,
            pq_alg: env.alg,
            pq_key_id: env.key_id,
            created_at_ms,
        })
    }

    pub fn list_vault_containers(&self) -> Result<Vec<pq::VaultContainerMetaDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, label, original_name, original_path, original_size, original_blake3,
                    container_path, container_size, pq_alg, pq_key_id, created_at_ms
             FROM vault_containers ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(pq::VaultContainerMetaDto {
                id: r.get(0)?,
                label: r.get(1)?,
                original_name: r.get(2)?,
                original_path: r.get(3)?,
                original_size: r.get::<_, i64>(4)? as u64,
                original_blake3: r.get(5)?,
                container_path: r.get(6)?,
                container_size: r.get::<_, i64>(7)? as u64,
                pq_alg: r.get(8)?,
                pq_key_id: r.get(9)?,
                created_at_ms: r.get::<_, i64>(10)? as u64,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn open_vault_container_to_path(
        &self,
        container_id: &str,
        dest_path: &Path,
    ) -> Result<pq::VaultContainerOpenDto> {
        let kp = self.device_hybrid_pq_keypair()?;
        let row: Option<(String, String, String)> = {
            let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.query_row(
                "SELECT original_name, original_blake3, container_path FROM vault_containers WHERE id = ?1",
                params![container_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
        };
        let Some((original_name, expected_b3, container_path)) = row else {
            bail!("Encrypted container not found: {container_id}");
        };
        let blob = fs::read(&container_path)
            .with_context(|| format!("Missing encrypted container file: {container_path}"))?;
        let aad = format!("skillpass-pq/v1/container:{container_id}:{original_name}:{expected_b3}");
        let plaintext = Zeroizing::new(pq::decode_vault_container_blob(&kp, &aad, &blob)?);
        let actual_b3 = blake3::hash(&plaintext).to_hex().to_string();
        if actual_b3 != expected_b3 {
            bail!("Vault container BLAKE3 integrity mismatch (expected {expected_b3}, got {actual_b3})");
        }
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = dest_path.with_extension("spopen.tmp");
        fs::write(&tmp, &*plaintext)?;
        fs::rename(&tmp, dest_path)?;

        Ok(pq::VaultContainerOpenDto {
            id: container_id.to_string(),
            dest_path: dest_path.display().to_string(),
            bytes_written: plaintext.len() as u64,
            blake3_verified: true,
            blake3: actual_b3,
        })
    }

    pub fn delete_vault_container(&self, container_id: &str) -> Result<bool> {
        let container_path: Option<String> = {
            let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            let path: Option<String> = conn
                .query_row(
                    "SELECT container_path FROM vault_containers WHERE id = ?1",
                    params![container_id],
                    |r| r.get(0),
                )
                .optional()?;
            conn.execute("DELETE FROM vault_containers WHERE id = ?1", params![container_id])?;
            path
        };
        if let Some(p) = container_path {
            let _ = fs::remove_file(p);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    pub(crate) fn pii_session_salt(&self) -> [u8; 32] {
        if let Ok(dek) = self.current_dek() {
            return blake3::derive_key("skillpass-pii/v1/vault-salt", &*dek);
        }
        blake3::derive_key(
            "skillpass-pii/v1/vault-dir-salt",
            self.vault_dir.to_string_lossy().as_bytes(),
        )
    }

    fn current_unix_ms() -> u64 {
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    pub fn redact_for_ai(
        &self,
        text: &str,
        policy: &pii::PiiRedactionPolicy,
        session_id: Option<&str>,
    ) -> Result<pii::PiiRedactionResult> {
        let salt = self.pii_session_salt();
        let mut res = pii::redact_text_locally(text, policy, &salt);
        if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty())
            && self.is_unlocked()
            && !res.token_map.is_empty()
        {
            let mut merged = self.load_pii_session_tokens(sid).unwrap_or_default();
            for entry in &res.token_map {
                if !merged.iter().any(|m| m.token == entry.token) {
                    merged.push(entry.clone());
                }
            }
            let aad = format!("skillpass-zk/v1/pii-session:{sid}");
            let env = self.seal_cloud_json(&aad, &merged)?;
            let env_json = serde_json::to_string(&env)?;
            let now = Self::current_unix_ms() as i64;
            let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.execute(
                "INSERT INTO pii_sessions (session_id, token_envelope_json, created_at_ms, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?3)
                 ON CONFLICT(session_id) DO UPDATE SET token_envelope_json = excluded.token_envelope_json, updated_at_ms = excluded.updated_at_ms",
                params![sid, env_json, now],
            )?;
            res.token_map = merged;
        }
        Ok(res)
    }

    pub fn save_pii_session_tokens(
        &self,
        session_id: &str,
        extra_entries: &[pii::PiiRedactionEntry],
    ) -> Result<()> {
        let sid = session_id.trim();
        if sid.is_empty() || extra_entries.is_empty() || !self.is_unlocked() {
            return Ok(());
        }
        let mut merged = self.load_pii_session_tokens(sid).unwrap_or_default();
        for entry in extra_entries {
            if !entry.token.trim().is_empty()
                && !entry.original.trim().is_empty()
                && !merged.iter().any(|m| m.token == entry.token)
            {
                merged.push(entry.clone());
            }
        }
        let aad = format!("skillpass-zk/v1/pii-session:{sid}");
        let env = self.seal_cloud_json(&aad, &merged)?;
        let env_json = serde_json::to_string(&env)?;
        let now = Self::current_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO pii_sessions (session_id, token_envelope_json, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(session_id) DO UPDATE SET token_envelope_json = excluded.token_envelope_json, updated_at_ms = excluded.updated_at_ms",
            params![sid, env_json, now],
        )?;
        Ok(())
    }

    pub fn load_pii_session_tokens(&self, session_id: &str) -> Result<Vec<pii::PiiRedactionEntry>> {
        let sid = session_id.trim();
        if sid.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let env_json: Option<String> = conn
            .query_row(
                "SELECT token_envelope_json FROM pii_sessions WHERE session_id = ?1",
                params![sid],
                |r| r.get(0),
            )
            .optional()?;
        drop(conn);
        let Some(raw) = env_json else {
            return Ok(Vec::new());
        };
        let env: ZkCloudEnvelope = serde_json::from_str(&raw)?;
        let aad = format!("skillpass-zk/v1/pii-session:{sid}");
        self.open_cloud_json(&aad, &env)
    }

    pub fn rehydrate_from_ai(
        &self,
        text: &str,
        explicit_tokens: Option<&[pii::PiiRedactionEntry]>,
        session_id: Option<&str>,
    ) -> Result<String> {
        let mut entries: Vec<pii::PiiRedactionEntry> = Vec::new();
        if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty())
            && self.is_unlocked()
            && let Ok(stored) = self.load_pii_session_tokens(sid)
        {
            entries.extend(stored);
        }
        if let Some(extra) = explicit_tokens {
            for e in extra {
                if !entries.iter().any(|x| x.token == e.token) {
                    entries.push(e.clone());
                }
            }
        }
        Ok(pii::rehydrate_text_locally(text, &entries))
    }

    pub fn append_audit_chain_entry(
        &self,
        actor: &str,
        action: &str,
        target: &str,
        detail: serde_json::Value,
    ) -> Result<AuditChainEntryDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let tx = conn.unchecked_transaction()?;
        let (last_seq, prev_hash): (i64, String) = tx
            .query_row(
                "SELECT seq, entry_hash FROM audit_chain ORDER BY seq DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .unwrap_or_else(|| (0, "0".repeat(64)));
        let seq = last_seq + 1;
        let id = format!("aud_{}", Uuid::new_v4().simple());
        let ts_ms = Self::current_unix_ms();
        let detail_json = serde_json::to_string(&detail)?;
        let actor_s = actor.trim();
        let action_s = action.trim();
        let target_s = target.trim();
        let entry_hash = compute_audit_entry_hash(
            seq,
            &id,
            ts_ms,
            actor_s,
            action_s,
            target_s,
            &detail_json,
            &prev_hash,
        );
        tx.execute(
            "INSERT INTO audit_chain (seq, id, ts_ms, actor, action, target, detail_json, prev_hash, entry_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                seq,
                &id,
                ts_ms as i64,
                actor_s,
                action_s,
                target_s,
                &detail_json,
                &prev_hash,
                &entry_hash,
            ],
        )?;
        tx.commit()?;
        Ok(AuditChainEntryDto {
            seq,
            id,
            ts_ms,
            actor: actor_s.to_string(),
            action: action_s.to_string(),
            target: target_s.to_string(),
            detail_json,
            prev_hash,
            entry_hash,
        })
    }

    pub fn list_audit_chain(&self, limit: usize) -> Result<Vec<AuditChainEntryDto>> {
        self.list_audit_chain_filtered(limit, None, None)
    }

    pub fn list_audit_chain_filtered(
        &self,
        limit: usize,
        action_filter: Option<&str>,
        query: Option<&str>,
    ) -> Result<Vec<AuditChainEntryDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let lim = limit.clamp(1, 2000) as i64;
        let act = action_filter
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let q = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let fetch_lim = if act.is_some() || q.is_some() { 2000 } else { lim };
        let mut stmt = conn.prepare(
            "SELECT seq, id, ts_ms, actor, action, target, detail_json, prev_hash, entry_hash
             FROM audit_chain ORDER BY seq DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![fetch_lim], |r| {
            Ok(AuditChainEntryDto {
                seq: r.get(0)?,
                id: r.get(1)?,
                ts_ms: r.get::<_, i64>(2)? as u64,
                actor: r.get(3)?,
                action: r.get(4)?,
                target: r.get(5)?,
                detail_json: r.get(6)?,
                prev_hash: r.get(7)?,
                entry_hash: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            let entry = row?;
            if let Some(ref a) = act
                && !entry.action.to_lowercase().contains(a)
            {
                continue;
            }
            if let Some(ref needle) = q {
                let hay = format!(
                    "{} {} {} {} {}",
                    entry.actor, entry.action, entry.target, entry.detail_json, entry.entry_hash
                )
                .to_lowercase();
                if !hay.contains(needle) {
                    continue;
                }
            }
            out.push(entry);
            if out.len() >= lim as usize {
                break;
            }
        }
        Ok(out)
    }

    pub fn verify_audit_chain(&self) -> Result<AuditChainVerifyDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT seq, id, ts_ms, actor, action, target, detail_json, prev_hash, entry_hash
             FROM audit_chain ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AuditChainEntryDto {
                seq: r.get(0)?,
                id: r.get(1)?,
                ts_ms: r.get::<_, i64>(2)? as u64,
                actor: r.get(3)?,
                action: r.get(4)?,
                target: r.get(5)?,
                detail_json: r.get(6)?,
                prev_hash: r.get(7)?,
                entry_hash: r.get(8)?,
            })
        })?;
        let mut expected_seq = 1i64;
        let mut expected_prev = "0".repeat(64);
        let mut total = 0usize;
        for row in rows {
            let e = row?;
            total += 1;
            if e.seq != expected_seq {
                return Ok(AuditChainVerifyDto {
                    valid: false,
                    total_entries: total,
                    broken_at_seq: Some(e.seq),
                    head_hash: expected_prev,
                    detail: format!(
                        "Audit sequence gap at seq={} (expected {})",
                        e.seq, expected_seq
                    ),
                });
            }
            if e.prev_hash != expected_prev {
                return Ok(AuditChainVerifyDto {
                    valid: false,
                    total_entries: total,
                    broken_at_seq: Some(e.seq),
                    head_hash: e.entry_hash,
                    detail: format!("Audit prev_hash mismatch at seq={}", e.seq),
                });
            }
            let recomputed = compute_audit_entry_hash(
                e.seq,
                &e.id,
                e.ts_ms,
                &e.actor,
                &e.action,
                &e.target,
                &e.detail_json,
                &e.prev_hash,
            );
            if recomputed != e.entry_hash {
                return Ok(AuditChainVerifyDto {
                    valid: false,
                    total_entries: total,
                    broken_at_seq: Some(e.seq),
                    head_hash: e.entry_hash,
                    detail: format!("Audit entry_hash tampered at seq={}", e.seq),
                });
            }
            expected_prev = e.entry_hash;
            expected_seq += 1;
        }
        Ok(AuditChainVerifyDto {
            valid: true,
            total_entries: total,
            broken_at_seq: None,
            head_hash: expected_prev,
            detail: if total == 0 {
                "Audit chain initialized (0 entries)".to_string()
            } else {
                format!("BLAKE3 audit chain verified across {total} entries")
            },
        })
    }

    pub fn db_encryption_status(&self) -> DbEncryptionStatusDto {
        let db_path = self.vault_dir.join("catalog.db");
        sqlcipher::build_status_dto(&self.vault_dir, &db_path, None)
    }

    pub fn set_db_encryption_mode(&self, encrypted: bool) -> Result<DbEncryptionStatusDto> {
        let db_path = self.vault_dir.join("catalog.db");
        let mut conn_guard = self.conn.lock().map_err(|_| anyhow::anyhow!("vault conn lock poisoned"))?;
        let key_hex = sqlcipher::load_or_create_db_key_hex(&self.vault_dir)?;

        // Replace active connection with an in-memory dummy briefly so OS file handles/WAL flush before swap.
        let temp_mem = Connection::open_in_memory()?;
        let old_conn = std::mem::replace(&mut *conn_guard, temp_mem);
        let _ = old_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(old_conn);

        let digest = if db_path.exists() && std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0) > 0 {
            let on_disk_plain = sqlcipher::is_plaintext_sqlite_header(&db_path);
            if encrypted && on_disk_plain {
                Some(sqlcipher::migrate_db_file(&db_path, true, &key_hex)?)
            } else if !encrypted && !on_disk_plain {
                Some(sqlcipher::migrate_db_file(&db_path, false, &key_hex)?)
            } else {
                None
            }
        } else {
            None
        };

        sqlcipher::save_db_encryption_mode(&self.vault_dir, encrypted)?;
        let (reopened, _mode) = sqlcipher::open_catalog_connection(&self.vault_dir, &db_path)?;
        *conn_guard = reopened;
        Ok(sqlcipher::build_status_dto(&self.vault_dir, &db_path, digest))
    }

    pub fn status(&self) -> Result<VaultStatusDto> {
        let unlocked = self.is_unlocked();
        let conn = self.conn.lock().unwrap();
        let secret_count: usize = conn
            .query_row("SELECT COUNT(*) FROM vault_secrets", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0) as usize;
        let container_count: usize = conn
            .query_row("SELECT COUNT(*) FROM vault_containers", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0) as usize;
        let total_volumes: usize = conn
            .query_row("SELECT COUNT(*) FROM volumes", [], |r| r.get::<_, i64>(0))
            .unwrap_or(0) as usize;
        let total_files: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE is_dir = 0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;

        let mut red_files = 0usize;
        let mut yellow_files = 0usize;
        let mut green_files = 0usize;

        let mut stmt = conn.prepare(
            "SELECT COUNT(DISTINCT volume_id), COUNT(*) FROM entries WHERE is_dir = 0 AND blake3 IS NOT NULL GROUP BY blake3",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
        for row in rows.flatten() {
            let (distinct_vols, file_rows) = row;
            let n = file_rows.max(0) as usize;
            if distinct_vols >= 3 {
                green_files += n;
            } else if distinct_vols == 2 {
                yellow_files += n;
            } else {
                red_files += n;
            }
        }
        drop(stmt);
        drop(conn);

        let pq_key_id = if unlocked {
            self.device_hybrid_pq_keypair().ok().map(|kp| kp.key_id)
        } else {
            None
        };
        let recovery_words = self.read_meta().map(|m| m.recovery_words).unwrap_or(24);

        Ok(VaultStatusDto {
            initialized: self.is_initialized(),
            unlocked,
            vault_dir: self.vault_dir.display().to_string(),
            secret_count,
            skillpass_auth: self.get_skillpass_auth(),
            total_volumes,
            total_files,
            red_files,
            yellow_files,
            green_files,
            pq_algorithm: pq::PQ_HYBRID_ALG.to_string(),
            pq_key_id,
            auto_lock_minutes: self.get_auto_lock_minutes(),
            container_count,
            recovery_words,
        })
    }

    pub fn scan_local_path(
        &self,
        root: &Path,
        label_override: Option<String>,
        is_cloud: bool,
    ) -> Result<ScanSummaryDto> {
        if !root.exists() || !root.is_dir() {
            bail!("Scan root does not exist or is not a directory: {}", root.display());
        }
        let canon = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let (volume_id, marker_label) = resolve_or_create_volume_id(&canon, label_override.as_deref());
        let label = label_override
            .filter(|s| !s.trim().is_empty())
            .or(marker_label)
            .unwrap_or_else(|| {
                canon
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Local Volume")
                    .to_string()
            });
        let mount_str = canon.to_string_lossy().to_string();
        let now = now_unix_ms();

        // Snapshot previously hashed (size, modified_ms, blake3) to avoid re-hashing unchanged files
        let prev_map: HashMap<String, (u64, u64, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn.prepare(
                "SELECT rel_path, size, modified_ms, blake3 FROM entries WHERE volume_id = ?1 AND blake3 IS NOT NULL",
            )?;
            let mut map = HashMap::new();
            let rows = stmt.query_map(params![volume_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, i64>(2)? as u64,
                    r.get::<_, String>(3)?,
                ))
            })?;
            for row in rows.flatten() {
                map.insert(row.0, (row.1, row.2, row.3));
            }
            map
        };

        struct ScannedRow {
            rel_path: String,
            name: String,
            size: u64,
            modified_ms: u64,
            blake3: Option<String>,
            is_dir: bool,
            extension: String,
        }

        let mut collected = Vec::new();
        let mut hashed_files = 0usize;
        let mut total_bytes = 0u64;

        for entry in WalkDir::new(&canon)
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                n != ".git"
                    && n != "node_modules"
                    && n != "target"
                    && n != VOLUME_MARKER_FILE
                    && n != ".DS_Store"
            })
            .filter_map(Result::ok)
        {
            let Ok(rel) = entry.path().strip_prefix(&canon) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if rel_str.is_empty() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let is_dir = meta.is_dir();
            let name = entry.file_name().to_string_lossy().to_string();
            let size = if is_dir { 0 } else { meta.len() };
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let extension = if is_dir {
                String::new()
            } else {
                Path::new(&name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
            };

            let blake3 = if is_dir {
                None
            } else {
                total_bytes += size;
                if let Some((ps, pm, ph)) = prev_map.get(&rel_str)
                    && *ps == size
                    && *pm == modified_ms
                {
                    Some(ph.clone())
                } else {
                    match hash_file_blake3(entry.path()) {
                        Ok(h) => {
                            hashed_files += 1;
                            Some(h)
                        }
                        Err(_) => None,
                    }
                }
            };

            collected.push(ScannedRow {
                rel_path: rel_str,
                name,
                size,
                modified_ms,
                blake3,
                is_dir,
                extension,
            });
        }

        let scanned_files = collected.iter().filter(|r| !r.is_dir).count();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        tx.execute(
            "INSERT INTO volumes (id, label, mount_path, fs_type, total_bytes, available_bytes, last_seen_ms, is_cloud)
             VALUES (?1, ?2, ?3, 'local', 0, 0, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               label = excluded.label,
               mount_path = excluded.mount_path,
               last_seen_ms = excluded.last_seen_ms,
               is_cloud = excluded.is_cloud",
            params![volume_id, label, mount_str, now as i64, if is_cloud { 1 } else { 0 }],
        )?;

        tx.execute("DELETE FROM entries WHERE volume_id = ?1", params![volume_id])?;
        tx.execute("DELETE FROM entries_fts WHERE volume_id = ?1", params![volume_id])?;

        {
            let mut ins_e = tx.prepare(
                "INSERT INTO entries (volume_id, rel_path, name, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 0)",
            )?;
            let mut ins_fts = tx.prepare(
                "INSERT INTO entries_fts (name, rel_path, volume_id) VALUES (?1, ?2, ?3)",
            )?;
            for row in &collected {
                ins_e.execute(params![
                    volume_id,
                    row.rel_path,
                    row.name,
                    row.size as i64,
                    row.modified_ms as i64,
                    row.blake3,
                    if row.is_dir { 1 } else { 0 },
                    row.extension
                ])?;
                ins_fts.execute(params![row.name, row.rel_path, volume_id])?;
            }
        }

        tx.commit()?;

        Ok(ScanSummaryDto {
            volume_id,
            label,
            scanned_files,
            hashed_files,
            total_bytes,
        })
    }

    pub fn list_volumes(&self) -> Result<Vec<CatalogVolumeDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT v.id, v.label, v.mount_path, v.fs_type, v.total_bytes, v.available_bytes, v.last_seen_ms, v.is_cloud,
                    (SELECT COUNT(*) FROM entries e WHERE e.volume_id = v.id AND e.is_dir = 0) AS file_count
             FROM volumes v ORDER BY v.last_seen_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let mount_path: String = r.get(2)?;
            let is_online = Path::new(&mount_path).exists();
            Ok(CatalogVolumeDto {
                id: r.get(0)?,
                label: r.get(1)?,
                mount_path,
                fs_type: r.get(3)?,
                total_bytes: r.get::<_, i64>(4)? as u64,
                available_bytes: r.get::<_, i64>(5)? as u64,
                last_seen_ms: r.get::<_, i64>(6)? as u64,
                is_cloud: r.get::<_, i64>(7)? != 0,
                is_online,
                file_count: r.get::<_, i64>(8)? as usize,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn asset_safety_report(
        &self,
        filter: Option<&str>,
        limit: usize,
    ) -> Result<AssetSafetyReportDto> {
        let filter_norm = match filter.unwrap_or("red").trim().to_ascii_lowercase().as_str() {
            "yellow" | "2" => "yellow",
            "green" | "3" | "safe" => "green",
            "all" => "all",
            _ => "red",
        };
        let cap = limit.clamp(1, 250);
        let conn = self.conn.lock().unwrap();

        #[derive(Clone)]
        struct VolInfo {
            label: String,
            mount_path: String,
            host_name: String,
            is_cloud: bool,
            is_removable: bool,
        }

        let mut vol_map: HashMap<String, VolInfo> = HashMap::new();
        if let Ok(mut stmt) = conn.prepare("SELECT id, label, mount_path, is_cloud FROM volumes")
            && let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            })
        {
            for row in rows.flatten() {
                vol_map.insert(
                    row.0,
                    VolInfo {
                        label: row.1,
                        mount_path: row.2,
                        host_name: String::new(),
                        is_cloud: row.3,
                        is_removable: false,
                    },
                );
            }
        }

        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, label, last_mount_path, last_device_name, is_removable, cloud_sync_opt_in FROM drives",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)? != 0,
                r.get::<_, i64>(5)? != 0,
            ))
        }) {
            for row in rows.flatten() {
                vol_map
                    .entry(row.0)
                    .and_modify(|v| {
                        if v.label.trim().is_empty() {
                            v.label = row.1.clone();
                        }
                        if v.mount_path.trim().is_empty() {
                            v.mount_path = row.2.clone();
                        }
                        if v.host_name.trim().is_empty() {
                            v.host_name = row.3.clone();
                        }
                        v.is_removable = row.4;
                        v.is_cloud = v.is_cloud || row.5;
                    })
                    .or_insert_with(|| VolInfo {
                        label: row.1,
                        mount_path: row.2,
                        host_name: row.3,
                        is_cloud: row.5,
                        is_removable: row.4,
                    });
            }
        }

        let total_files: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE is_dir = 0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as usize;
        let total_hashed_files: usize = conn
            .query_row(
                "SELECT COUNT(*) FROM entries WHERE is_dir = 0 AND blake3 IS NOT NULL",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            .max(0) as usize;
        let unhashed_files = total_files.saturating_sub(total_hashed_files);

        struct HashAgg {
            name: String,
            rel_path: String,
            size: u64,
            vol_ids: HashSet<String>,
            locations: Vec<AssetCopyLocationDto>,
        }

        let mut by_hash: HashMap<String, HashAgg> = HashMap::new();
        let mut active_vols: HashSet<String> = HashSet::new();

        let mut stmt = conn.prepare(
            "SELECT volume_id, rel_path, name, size, blake3
             FROM entries WHERE is_dir = 0 AND blake3 IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? as u64,
                r.get::<_, String>(4)?,
            ))
        })?;

        for row in rows.flatten() {
            let (volume_id, rel_path, name, size, blake3) = row;
            if blake3.trim().is_empty() {
                continue;
            }
            active_vols.insert(volume_id.clone());
            let info = vol_map.get(&volume_id).cloned().unwrap_or(VolInfo {
                label: volume_id.clone(),
                mount_path: String::new(),
                host_name: String::new(),
                is_cloud: false,
                is_removable: false,
            });
            let agg = by_hash.entry(blake3).or_insert_with(|| HashAgg {
                name: name.clone(),
                rel_path: rel_path.clone(),
                size,
                vol_ids: HashSet::new(),
                locations: Vec::new(),
            });
            if size > agg.size {
                agg.size = size;
            }
            if agg.vol_ids.insert(volume_id.clone()) {
                agg.locations.push(AssetCopyLocationDto {
                    volume_id,
                    volume_label: info.label,
                    mount_path: info.mount_path,
                    host_name: info.host_name,
                    is_cloud: info.is_cloud,
                    is_removable: info.is_removable,
                });
            }
        }

        let mut red_files = 0usize;
        let mut yellow_files = 0usize;
        let mut green_files = 0usize;
        let mut red_bytes = 0u64;
        let mut yellow_bytes = 0u64;
        let mut green_bytes = 0u64;
        let mut items: Vec<AssetSafetyItemDto> = Vec::new();

        for (hash, agg) in by_hash {
            let copy_count = agg.locations.len() as u32;
            let redundancy = if copy_count >= 3 {
                green_files += 1;
                green_bytes = green_bytes.saturating_add(agg.size);
                "green_3_plus"
            } else if copy_count == 2 {
                yellow_files += 1;
                yellow_bytes = yellow_bytes.saturating_add(agg.size);
                "yellow_2_copies"
            } else {
                red_files += 1;
                red_bytes = red_bytes.saturating_add(agg.size);
                "red_1_copy"
            };

            let include = match filter_norm {
                "red" => copy_count <= 1,
                "yellow" => copy_count == 2,
                "green" => copy_count >= 3,
                _ => true,
            };
            if include {
                let host_set: HashSet<&str> = agg
                    .locations
                    .iter()
                    .map(|l| l.host_name.trim())
                    .filter(|h| !h.is_empty())
                    .collect();
                let has_offsite =
                    agg.locations.iter().any(|l| l.is_cloud) || host_set.len() >= 2;
                let short = if hash.len() > 16 {
                    hash[..16].to_string()
                } else {
                    hash
                };
                items.push(AssetSafetyItemDto {
                    blake3_short: short,
                    name: agg.name,
                    rel_path: agg.rel_path,
                    size: agg.size,
                    copy_count,
                    redundancy: redundancy.to_string(),
                    has_offsite,
                    locations: agg.locations,
                });
            }
        }

        items.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
        items.truncate(cap);

        let unique_content_hashes = red_files + yellow_files + green_files;
        let total_volumes = vol_map.len().max(active_vols.len());
        let distinct_media_count = if active_vols.is_empty() {
            total_volumes
        } else {
            active_vols.len()
        };
        let offsite_or_cloud_volumes = vol_map.values().filter(|v| v.is_cloud).count();
        let distinct_hosts = vol_map
            .values()
            .map(|v| v.host_name.trim())
            .filter(|h| !h.is_empty())
            .collect::<HashSet<_>>()
            .len();

        let rule_3_copies_pct = if unique_content_hashes > 0 {
            ((green_files as f64 / unique_content_hashes as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };
        let rule_2_media_ok = distinct_media_count >= 2;
        let rule_1_offsite_ok = offsite_or_cloud_volumes >= 1 || distinct_hosts >= 2;

        let overall_score = if unique_content_hashes == 0 {
            0u8
        } else {
            let copy_pts = ((green_files as f64 + yellow_files as f64 * 0.5)
                / unique_content_hashes as f64)
                * 60.0;
            let media_pts = if rule_2_media_ok { 20.0 } else { 0.0 };
            let offsite_pts = if rule_1_offsite_ok { 20.0 } else { 0.0 };
            (copy_pts + media_pts + offsite_pts).round().clamp(0.0, 100.0) as u8
        };

        Ok(AssetSafetyReportDto {
            total_files,
            total_hashed_files,
            unhashed_files,
            unique_content_hashes,
            red_files,
            yellow_files,
            green_files,
            red_bytes,
            yellow_bytes,
            green_bytes,
            total_volumes,
            distinct_media_count,
            offsite_or_cloud_volumes,
            distinct_hosts,
            rule_3_copies_pct,
            rule_2_media_ok,
            rule_1_offsite_ok,
            overall_score,
            filter: filter_norm.to_string(),
            items,
        })
    }

    pub fn enrich_local_entries(&self, dir_path: &Path, entries: &mut [FileEntry]) {
        if entries.is_empty() {
            return;
        }
        // Fast non-blocking guard: NEVER stall FilePass folder browsing while a
        // DrivePass background scan holds the SQLCipher mutex.
        let Ok(conn) = self.conn.try_lock() else {
            return;
        };

        let dir_raw = dir_path.to_string_lossy().replace('\\', "/");
        let dir_norm = dir_raw.trim_end_matches('/');

        // Find matching indexed volume with the longest mount_path prefix containing dir_path
        // WITHOUT an extra fs::canonicalize() syscall unless needed.
        let mut stmt = match conn.prepare("SELECT id, mount_path FROM volumes") {
            Ok(s) => s,
            Err(_) => return,
        };
        let match_mounts = |candidate: &str, rows: &[(String, String)]| -> Option<(String, String)> {
            let mut found: Option<(String, String)> = None;
            for (vid, mpath) in rows {
                let mount_norm = mpath.replace('\\', "/");
                let mount_trim = mount_norm.trim_end_matches('/');
                let matches = candidate == mount_trim
                    || (mount_trim.is_empty() && candidate.starts_with('/'))
                    || candidate.starts_with(&format!("{mount_trim}/"));
                if matches && found.as_ref().is_none_or(|(_, b)| mount_trim.len() > b.len()) {
                    found = Some((vid.clone(), mount_trim.to_string()));
                }
            }
            found
        };
        let all_vols: Vec<(String, String)> = match stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            Ok(rows) => rows.flatten().collect(),
            Err(_) => return,
        };
        if all_vols.is_empty() {
            return;
        }
        let mut resolved_dir = dir_norm.to_string();
        let mut best = match_mounts(&resolved_dir, &all_vols);
        if best.is_none()
            && let Ok(canon) = fs::canonicalize(dir_path)
        {
            resolved_dir = canon
                .to_string_lossy()
                .replace('\\', "/")
                .trim_end_matches('/')
                .to_string();
            best = match_mounts(&resolved_dir, &all_vols);
        }
        let Some((volume_id, mount_trim)) = best else {
            return;
        };

        let base_prefix = if resolved_dir == mount_trim || resolved_dir.is_empty() {
            String::new()
        } else {
            resolved_dir
                .strip_prefix(&mount_trim)
                .unwrap_or(&resolved_dir)
                .trim_start_matches('/')
                .to_string()
        };

        // 1. Single B-tree prefix range query on PRIMARY KEY (volume_id, rel_path).
        // ASCII '0' == '/' + 1, so `rel_path >= "{base}/" AND rel_path < "{base}0"` strictly bounds
        // the scan to this directory subtree instead of scanning the entire volume!
        let mut dir_rows: HashMap<String, (Option<String>, bool, bool)> = HashMap::new();
        let mut dir_hashes_set: std::collections::HashSet<String> = std::collections::HashSet::new();
        let prefix_with_slash = if base_prefix.is_empty() {
            String::new()
        } else {
            format!("{base_prefix}/")
        };

        let collect_row = |rel_path: String,
                           hash_opt: Option<String>,
                           has_ai: bool,
                           has_par2: bool,
                           dir_rows: &mut HashMap<String, (Option<String>, bool, bool)>,
                           dir_hashes_set: &mut std::collections::HashSet<String>| {
            let rest = if prefix_with_slash.is_empty() {
                rel_path.as_str()
            } else if let Some(s) = rel_path.strip_prefix(&prefix_with_slash) {
                s
            } else {
                return;
            };
            // Keep ONLY direct children of this directory.
            if rest.is_empty() || rest.contains('/') {
                return;
            }
            if let Some(ref h) = hash_opt {
                dir_hashes_set.insert(h.clone());
            }
            dir_rows.insert(rest.to_string(), (hash_opt, has_ai, has_par2));
        };

        if base_prefix.is_empty() {
            if let Ok(mut estmt) = conn.prepare(
                "SELECT rel_path, blake3, has_ai_md, has_par2
                 FROM entries
                 WHERE volume_id = ?1 AND is_dir = 0 AND instr(rel_path, '/') = 0",
            ) && let Ok(rows) = estmt.query_map(params![volume_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)? != 0,
                    r.get::<_, i64>(3)? != 0,
                ))
            }) {
                for row in rows.flatten() {
                    collect_row(row.0, row.1, row.2, row.3, &mut dir_rows, &mut dir_hashes_set);
                }
            }
        } else {
            let range_end = format!("{base_prefix}0");
            if let Ok(mut estmt) = conn.prepare(
                "SELECT rel_path, blake3, has_ai_md, has_par2
                 FROM entries
                 WHERE volume_id = ?1 AND rel_path >= ?2 AND rel_path < ?3 AND is_dir = 0",
            ) && let Ok(rows) = estmt.query_map(params![volume_id, prefix_with_slash, range_end], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)? != 0,
                    r.get::<_, i64>(3)? != 0,
                ))
            }) {
                for row in rows.flatten() {
                    collect_row(row.0, row.1, row.2, row.3, &mut dir_rows, &mut dir_hashes_set);
                }
            }
        }

        if dir_rows.is_empty() {
            return;
        }

        // 2. Chunked lookup on idx_entries_blake3 ONLY for the distinct hashes in THIS directory.
        let mut hash_stats: HashMap<String, (u32, bool)> = HashMap::new();
        if !dir_hashes_set.is_empty() {
            let all_hashes: Vec<String> = dir_hashes_set.into_iter().collect();
            for chunk in all_hashes.chunks(200) {
                let placeholders = std::iter::repeat_n("?", chunk.len())
                    .collect::<Vec<_>>()
                    .join(",");
                let sql = format!(
                    "SELECT e2.blake3, COUNT(DISTINCT e2.volume_id), MAX(v2.is_cloud)
                     FROM entries e2
                     JOIN volumes v2 ON v2.id = e2.volume_id
                     WHERE e2.blake3 IN ({placeholders})
                     GROUP BY e2.blake3"
                );
                if let Ok(mut hstmt) = conn.prepare(&sql) {
                    let rusqlite_params: Vec<&dyn rusqlite::ToSql> =
                        chunk.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                    if let Ok(hrows) = hstmt.query_map(rusqlite_params.as_slice(), |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)? as u32,
                            r.get::<_, i64>(2)? != 0,
                        ))
                    }) {
                        for hr in hrows.flatten() {
                            hash_stats.insert(hr.0, (hr.1, hr.2));
                        }
                    }
                }
            }
        }

        // 3. O(N) in-memory badge attachment.
        for entry in entries.iter_mut() {
            if entry.is_dir {
                continue;
            }
            if let Some((hash_opt, has_ai, has_par2)) = dir_rows.get(&entry.name)
                && let Some(hash) = hash_opt
            {
                let (copy_count, has_cloud) = hash_stats.get(hash).copied().unwrap_or((1, false));
                entry.blake3 = Some(hash.clone());
                entry.badges = EntryBadges {
                    redundancy: redundancy_from_count(copy_count),
                    copy_count,
                    has_cloud,
                    has_ai_md: *has_ai,
                    has_par2: *has_par2,
                    is_offline: false,
                    share_mode: None,
                };
            }
        }
    }

    pub fn list_catalog_dir(&self, volume_id: &str, subpath: &str) -> Result<ListDirResponse> {
        let conn = self.conn.lock().unwrap();
        let mount_path: String = conn
            .query_row(
                "SELECT mount_path FROM volumes WHERE id = ?1",
                params![volume_id],
                |r| r.get(0),
            )
            .with_context(|| format!("Catalog volume '{volume_id}' not found"))?;

        let norm_sub = subpath.trim_matches('/').replace('\\', "/");
        let prefix = if norm_sub.is_empty() {
            String::new()
        } else {
            format!("{norm_sub}/")
        };

        let mut hash_stats: HashMap<String, (u32, bool)> = HashMap::new();
        {
            let mut hstmt = conn.prepare(
                "SELECT e2.blake3, COUNT(DISTINCT e2.volume_id), MAX(v2.is_cloud)
                 FROM entries e2
                 JOIN volumes v2 ON v2.id = e2.volume_id
                 WHERE e2.blake3 IS NOT NULL
                 GROUP BY e2.blake3",
            )?;
            let rows = hstmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, i64>(2)? != 0,
                ))
            })?;
            for row in rows.flatten() {
                hash_stats.insert(row.0, (row.1, row.2));
            }
        }

        let mut stmt = conn.prepare(
            "SELECT rel_path, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2
             FROM entries WHERE volume_id = ?1",
        )?;
        let rows = stmt.query_map(params![volume_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)? as u64,
                r.get::<_, i64>(2)? as u64,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)? != 0,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)? != 0,
                r.get::<_, i64>(7)? != 0,
            ))
        })?;

        let mut children: BTreeMap<String, FileEntry> = BTreeMap::new();
        let is_online = Path::new(&mount_path).exists();

        for row in rows.flatten() {
            let (rel_path, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2) = row;
            let rest = if prefix.is_empty() {
                rel_path.as_str()
            } else if let Some(r) = rel_path.strip_prefix(&prefix) {
                r
            } else {
                continue;
            };
            if rest.is_empty() {
                continue;
            }
            if let Some((dir_name, _)) = rest.split_once('/') {
                let full_rel = if norm_sub.is_empty() {
                    dir_name.to_string()
                } else {
                    format!("{norm_sub}/{dir_name}")
                };
                children.entry(dir_name.to_string()).or_insert_with(|| FileEntry {
                    name: dir_name.to_string(),
                    uri: format!("catalog://{volume_id}/{full_rel}"),
                    path: full_rel,
                    is_dir: true,
                    is_archive: false,
                    size: 0,
                    modified_ms,
                    extension: String::new(),
                    readonly: true,
                    blake3: None,
                    badges: EntryBadges {
                        is_offline: !is_online,
                        ..EntryBadges::default()
                    },
                });
            } else {
                let (copy_count, has_cloud) = blake3
                    .as_deref()
                    .and_then(|h| hash_stats.get(h).copied())
                    .unwrap_or((if is_dir { 0 } else { 1 }, false));
                children.insert(
                    rest.to_string(),
                    FileEntry {
                        name: rest.to_string(),
                        uri: format!("catalog://{volume_id}/{rel_path}"),
                        path: rel_path,
                        is_dir,
                        is_archive: false,
                        size,
                        modified_ms,
                        extension,
                        readonly: true,
                        blake3,
                        badges: EntryBadges {
                            redundancy: if is_dir {
                                RedundancyLevel::Unknown
                            } else {
                                redundancy_from_count(copy_count)
                            },
                            copy_count,
                            has_cloud,
                            has_ai_md,
                            has_par2,
                            is_offline: !is_online,
                            share_mode: None,
                        },
                    },
                );
            }
        }

        let mut entries: Vec<FileEntry> = children.into_values().collect();
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });

        let parent_uri = if norm_sub.is_empty() {
            None
        } else {
            let p = norm_sub.rsplit_once('/').map(|(a, _)| a).unwrap_or("");
            Some(if p.is_empty() {
                format!("catalog://{volume_id}/")
            } else {
                format!("catalog://{volume_id}/{p}")
            })
        };

        Ok(ListDirResponse {
            uri: if norm_sub.is_empty() {
                format!("catalog://{volume_id}/")
            } else {
                format!("catalog://{volume_id}/{norm_sub}")
            },
            parent_uri,
            entries,
            focus_name: None,
        })
    }

    pub fn global_search(&self, query: &str, limit: usize) -> Result<Vec<CatalogSearchHit>> {
        let clean = query.trim();
        if clean.is_empty() {
            return Ok(Vec::new());
        }
        let like_pat = format!("%{}%", clean.to_ascii_lowercase());
        let conn = self.conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT e.volume_id, v.label, v.mount_path, e.name, e.rel_path, e.is_dir, e.size, e.modified_ms, e.extension, e.blake3
             FROM entries e
             JOIN volumes v ON v.id = e.volume_id
             WHERE lower(e.name) LIKE ?1 OR lower(e.rel_path) LIKE ?1
             ORDER BY e.is_dir DESC, e.size DESC
             LIMIT ?2",
        )?;

        let mut vols_by_hash: HashMap<String, (Vec<String>, bool)> = HashMap::new();
        {
            let mut hstmt = conn.prepare(
                "SELECT e.blake3, v.label, v.is_cloud
                 FROM entries e
                 JOIN volumes v ON v.id = e.volume_id
                 WHERE e.blake3 IS NOT NULL",
            )?;
            let hrows = hstmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)? != 0,
                ))
            })?;
            for hr in hrows.flatten() {
                let entry = vols_by_hash.entry(hr.0).or_insert_with(|| (Vec::new(), false));
                if !entry.0.contains(&hr.1) {
                    entry.0.push(hr.1);
                }
                if hr.2 {
                    entry.1 = true;
                }
            }
        }

        let rows = stmt.query_map(params![like_pat, limit as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)? != 0,
                r.get::<_, i64>(6)? as u64,
                r.get::<_, i64>(7)? as u64,
                r.get::<_, String>(8)?,
                r.get::<_, Option<String>>(9)?,
            ))
        })?;

        let mut hits = Vec::new();
        for row in rows.flatten() {
            let (vol_id, vol_label, mount_path, name, rel_path, is_dir, size, modified_ms, extension, blake3) = row;
            let full_local = Path::new(&mount_path).join(&rel_path);
            let is_online = Path::new(&mount_path).exists();
            let (copy_volumes, has_cloud) = blake3
                .as_deref()
                .and_then(|h| vols_by_hash.get(h).cloned())
                .unwrap_or_else(|| (vec![vol_label.clone()], false));
            let copy_count = copy_volumes.len() as u32;
            hits.push(CatalogSearchHit {
                catalog_uri: format!("catalog://{vol_id}/{rel_path}"),
                local_uri: VfsUri::local(&full_local).raw,
                volume_id: vol_id,
                volume_label: vol_label,
                is_online,
                name,
                rel_path,
                is_dir,
                size,
                modified_ms,
                extension,
                blake3,
                redundancy: if is_dir {
                    RedundancyLevel::Unknown
                } else {
                    redundancy_from_count(copy_count)
                },
                copy_count,
                has_cloud,
                copy_volumes,
            });
        }
        Ok(hits)
    }
}

fn redundancy_from_count(copy_count: u32) -> RedundancyLevel {
    if copy_count >= 3 {
        RedundancyLevel::GreenThreePlus
    } else if copy_count == 2 {
        RedundancyLevel::YellowTwoCopies
    } else if copy_count == 1 {
        RedundancyLevel::RedOneCopy
    } else {
        RedundancyLevel::Unknown
    }
}

fn derive_kek(secret: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let mut out = Zeroizing::new([0u8; 32]);
    Argon2::default()
        .hash_password_into(secret.as_bytes(), salt, &mut *out)
        .map_err(|e| anyhow::anyhow!("Argon2id key derivation failed: {e}"))?;
    Ok(out)
}

fn wrap_dek(dek: &[u8; 32], kek: &[u8; 32]) -> Result<([u8; 12], Vec<u8>)> {
    let mut nonce = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce);
    let cipher = ChaCha20Poly1305::new(Key::from_slice(kek));
    let wrapped = cipher
        .encrypt(Nonce::from_slice(&nonce), dek.as_slice())
        .map_err(|e| anyhow::anyhow!("DEK wrap failed: {e}"))?;
    Ok((nonce, wrapped))
}

fn unwrap_dek(wrapped: &[u8], nonce: &[u8], kek: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>> {
    let cipher = ChaCha20Poly1305::new(Key::from_slice(kek));
    let plain = Zeroizing::new(
        cipher
            .decrypt(Nonce::from_slice(nonce), wrapped)
            .map_err(|_| anyhow::anyhow!("Failed to unwrap DEK"))?,
    );
    if plain.len() != 32 {
        bail!("Corrupt unwrapped DEK length");
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&plain);
    Ok(out)
}

fn mask_secret_preview(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() <= 6 {
        "••••".to_string()
    } else {
        format!("{}•••• ({} chars)", &trimmed[..3], trimmed.len())
    }
}

fn hash_file_blake3(path: &Path) -> Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 512 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn resolve_or_create_volume_id(root: &Path, label_override: Option<&str>) -> (String, Option<String>) {
    let marker_path = root.join(VOLUME_MARKER_FILE);
    if let Ok(raw) = fs::read_to_string(&marker_path)
        && let Ok(marker) = serde_json::from_str::<VolumeMarker>(&raw)
        && !marker.volume_id.trim().is_empty()
    {
        return (marker.volume_id, Some(marker.label));
    }

    let vol_id = format!("FP-VOL-{}", Uuid::new_v4().simple().to_string()[..12].to_uppercase());
    let label = label_override
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            root.file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Local Volume")
                .to_string()
        });
    let marker = VolumeMarker {
        volume_id: vol_id.clone(),
        label: label.clone(),
        created_at_ms: now_unix_ms(),
    };
    if let Ok(json) = serde_json::to_string_pretty(&marker)
        && fs::write(&marker_path, json).is_ok()
    {
        return (vol_id, Some(label));
    }

    // Read-only fallback: deterministic ID from canonical path
    let hash = blake3::hash(root.to_string_lossy().as_bytes()).to_hex();
    (format!("FP-VOL-{}", hash[..12].to_ascii_uppercase()), Some(label))
}

impl VaultManager {
    pub fn list_drives(
        &self,
        device_name: &str,
        user_sub: &str,
        user_label: &str,
    ) -> Result<Vec<DriveSummaryDto>> {
        let detected = detect_hardware_drives();
        let now = now_unix_ms();
        let os_name = std::env::consts::OS.to_string();
        let dev_clean = if device_name.trim().is_empty() {
            "local-node"
        } else {
            device_name.trim()
        };
        let sub_clean = if user_sub.trim().is_empty() {
            "local"
        } else {
            user_sub.trim()
        };
        let label_clean = if user_label.trim().is_empty() {
            sub_clean
        } else {
            user_label.trim()
        };

        let mut online_ids = HashSet::new();
        {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction()?;

            for d in &detected {
                let existing: Option<(String, String, usize)> = tx
                    .query_row(
                        "SELECT id, volume_uuid, file_count FROM drives WHERE hardware_fingerprint = ?1",
                        params![d.hardware_fingerprint],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as usize)),
                    )
                    .optional()?;

                let (drive_id, was_wiped) = if let Some((id, prev_uuid, prev_files)) = existing {
                    // On macOS, calling fs::read_dir() on /Volumes/* or removable volumes
                    // triggers the TCC "Removable Volumes" modal during passive list_drives().
                    // Rely on volume_uuid changes passively; contents are read only on explicit open/scan.
                    let root_empty = if cfg!(target_os = "macos")
                        && (d.is_removable || d.mount_path.starts_with("/Volumes/"))
                    {
                        false
                    } else {
                        fs::read_dir(&d.mount_path)
                            .map(|mut it| it.next().is_none())
                            .unwrap_or(false)
                    };
                    let uuid_changed = !prev_uuid.is_empty()
                        && !d.volume_uuid.is_empty()
                        && prev_uuid != d.volume_uuid;
                    let wiped = prev_files > 0 && (uuid_changed || root_empty);

                    tx.execute(
                        "UPDATE drives SET
                            fingerprint_confidence = ?2,
                            generic_bridge_warning = ?3,
                            volume_uuid = CASE WHEN ?4 <> '' THEN ?4 ELSE volume_uuid END,
                            manufacturer = ?5,
                            model = ?6,
                            serial_masked = CASE WHEN ?7 <> '—' THEN ?7 ELSE serial_masked END,
                            bus_type = ?8,
                            is_removable = ?9,
                            label = ?10,
                            last_mount_path = ?11,
                            fs_type = ?12,
                            total_bytes = CASE WHEN ?13 > 0 THEN ?13 ELSE total_bytes END,
                            available_bytes = ?14,
                            last_seen_ms = ?15,
                            last_device_name = ?16,
                            last_user_sub = ?17,
                            last_user_label = ?18
                         WHERE id = ?1",
                        params![
                            id,
                            d.fingerprint_confidence,
                            if d.generic_bridge_warning { 1i64 } else { 0i64 },
                            d.volume_uuid,
                            d.manufacturer,
                            d.model,
                            d.serial_masked,
                            d.bus_type,
                            if d.is_removable { 1i64 } else { 0i64 },
                            d.label,
                            d.mount_path,
                            d.fs_type,
                            d.total_bytes as i64,
                            d.available_bytes as i64,
                            now as i64,
                            dev_clean,
                            sub_clean,
                            label_clean,
                        ],
                    )?;
                    (id, wiped)
                } else {
                    let id = format!("DRV-{}", d.hardware_fingerprint[..12].to_ascii_uppercase());
                    let policy_json = serde_json::to_string(&DriveSharePolicy::default())?;
                    tx.execute(
                        "INSERT INTO drives (
                            id, hardware_fingerprint, fingerprint_confidence, generic_bridge_warning,
                            volume_uuid, manufacturer, model, serial_masked, bus_type, is_removable,
                            label, last_mount_path, fs_type, total_bytes, available_bytes, used_bytes,
                            folder_count, file_count, first_seen_ms, last_seen_ms,
                            last_device_name, last_user_sub, last_user_label, cloud_sync_opt_in, share_policy_json
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 0, 0, 0, ?16, ?16, ?17, ?18, ?19, 0, ?20)",
                        params![
                            id,
                            d.hardware_fingerprint,
                            d.fingerprint_confidence,
                            if d.generic_bridge_warning { 1i64 } else { 0i64 },
                            d.volume_uuid,
                            d.manufacturer,
                            d.model,
                            d.serial_masked,
                            d.bus_type,
                            if d.is_removable { 1i64 } else { 0i64 },
                            d.label,
                            d.mount_path,
                            d.fs_type,
                            d.total_bytes as i64,
                            d.available_bytes as i64,
                            now as i64,
                            dev_clean,
                            sub_clean,
                            label_clean,
                            policy_json,
                        ],
                    )?;
                    (id, false)
                };

                online_ids.insert(drive_id.clone());

                // Record sighting if device/user/mount/wipe changed OR > 1 hour since last sighting
                let last_sighting: Option<(String, String, String, u64)> = tx
                    .query_row(
                        "SELECT device_name, user_sub, mount_path, seen_at_ms FROM drive_sightings
                         WHERE drive_id = ?1 ORDER BY seen_at_ms DESC LIMIT 1",
                        params![drive_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? as u64)),
                    )
                    .optional()?;
                let should_log = match last_sighting {
                    None => true,
                    Some((pd, pu, pm, ts)) => {
                        was_wiped
                            || pd != dev_clean
                            || pu != sub_clean
                            || pm != d.mount_path
                            || now.saturating_sub(ts) > 3_600_000
                    }
                };
                if should_log {
                    tx.execute(
                        "INSERT INTO drive_sightings (id, drive_id, device_name, os, user_sub, user_label, mount_path, seen_at_ms, was_wiped_or_reformatted)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            Uuid::new_v4().to_string(),
                            drive_id,
                            dev_clean,
                            os_name,
                            sub_clean,
                            label_clean,
                            d.mount_path,
                            now as i64,
                            if was_wiped { 1i64 } else { 0i64 },
                        ],
                    )?;
                }
            }
            #[cfg(target_os = "macos")]
            {
                let has_root: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM drives WHERE last_mount_path = '/')",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if has_root {
                    let _ = tx.execute(
                        "DELETE FROM drives WHERE last_mount_path = '/System/Volumes/Data' AND file_count = 0",
                        [],
                    );
                }
            }
            tx.commit()?;
        }

        self.load_all_drive_summaries(&online_ids, dev_clean)
    }

    fn load_all_drive_summaries(
        &self,
        online_ids: &HashSet<String>,
        current_device_name: &str,
    ) -> Result<Vec<DriveSummaryDto>> {
        let cur_dev_trimmed = current_device_name.trim();
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT d.id, d.hardware_fingerprint, d.fingerprint_confidence, d.generic_bridge_warning,
                    d.volume_uuid, d.manufacturer, d.model, d.serial_masked, d.bus_type, d.is_removable,
                    d.label, d.last_mount_path, d.fs_type, d.total_bytes, d.available_bytes, d.used_bytes,
                    d.folder_count, d.file_count, d.first_seen_ms, d.last_seen_ms,
                    d.last_device_name, d.last_user_sub, d.last_user_label, d.cloud_sync_opt_in, d.share_policy_json,
                    COALESCE((SELECT MAX(s.scanned_at_ms) FROM drive_snapshots s WHERE s.drive_id = d.id), 0),
                    COALESCE((SELECT s.bitrot_count FROM drive_snapshots s WHERE s.drive_id = d.id ORDER BY s.scanned_at_ms DESC LIMIT 1), 0),
                    (SELECT COUNT(*) FROM drive_sightings sg WHERE sg.drive_id = d.id AND sg.was_wiped_or_reformatted = 1),
                    d.custom_name, d.color, d.description, d.physical_location, d.group_name,
                    d.owner_contact_id, d.owner_name
             FROM drives d
             ORDER BY d.last_seen_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            let mount_path: String = r.get(11)?;
            let last_dev_str: String = r.get(20)?;
            let policy_str: String = r.get(24)?;
            let policy: DriveSharePolicy = serde_json::from_str(&policy_str).unwrap_or_default();
            let cloud_opt_in = r.get::<_, i64>(23)? != 0 || policy.cloud_sync_opt_in;
            let belongs_to_this_host = last_dev_str.trim().is_empty()
                || (!cur_dev_trimmed.is_empty()
                    && last_dev_str.trim().eq_ignore_ascii_case(cur_dev_trimmed));
            let is_online = online_ids.contains(&id)
                || (belongs_to_this_host
                    && !mount_path.is_empty()
                    && Path::new(&mount_path).exists());
            Ok(DriveSummaryDto {
                id,
                hardware_fingerprint: r.get(1)?,
                fingerprint_confidence: r.get(2)?,
                generic_bridge_warning: r.get::<_, i64>(3)? != 0,
                volume_uuid: r.get(4)?,
                manufacturer: r.get(5)?,
                model: r.get(6)?,
                serial_masked: r.get(7)?,
                bus_type: r.get(8)?,
                is_removable: r.get::<_, i64>(9)? != 0,
                label: r.get(10)?,
                last_mount_path: mount_path,
                fs_type: r.get(12)?,
                total_bytes: r.get::<_, i64>(13)? as u64,
                available_bytes: r.get::<_, i64>(14)? as u64,
                used_bytes: r.get::<_, i64>(15)? as u64,
                folder_count: r.get::<_, i64>(16)? as usize,
                file_count: r.get::<_, i64>(17)? as usize,
                first_seen_ms: r.get::<_, i64>(18)? as u64,
                last_seen_ms: r.get::<_, i64>(19)? as u64,
                last_device_name: last_dev_str,
                last_user_sub: r.get(21)?,
                last_user_label: r.get(22)?,
                is_online,
                cloud_sync_opt_in: cloud_opt_in,
                share_policy: policy,
                last_scan_ms: r.get::<_, i64>(25)? as u64,
                last_bitrot_count: r.get::<_, i64>(26)? as usize,
                wiped_alert_count: r.get::<_, i64>(27)? as usize,
                custom_name: r.get::<_, String>(28).unwrap_or_default(),
                color: r.get::<_, String>(29).unwrap_or_default(),
                description: r.get::<_, String>(30).unwrap_or_default(),
                physical_location: r.get::<_, String>(31).unwrap_or_default(),
                group_name: r.get::<_, String>(32).unwrap_or_default(),
                owner_contact_id: r.get::<_, String>(33).unwrap_or_default(),
                owner_name: r.get::<_, String>(34).unwrap_or_default(),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn register_or_find_drive_for_path(
        &self,
        root: &Path,
        label_override: Option<&str>,
        device_name: &str,
        user_sub: &str,
        user_label: &str,
    ) -> Result<String> {
        let canon = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let mount_str = canon.to_string_lossy().to_string();
        let detected = detect_hardware_drives();
        let matched = detected
            .iter()
            .filter(|d| {
                mount_str == d.mount_path
                    || mount_str.starts_with(&format!("{}/", d.mount_path.trim_end_matches('/')))
            })
            .max_by_key(|d| d.mount_path.len());

        let (hw_fp, conf, warn, vol_uuid, mfg, model, serial_m, bus, rem, label_def, fs_t, tot, avail) =
            if let Some(d) = matched
                && canon == Path::new(&d.mount_path)
            {
                (
                    d.hardware_fingerprint.clone(),
                    d.fingerprint_confidence.clone(),
                    d.generic_bridge_warning,
                    d.volume_uuid.clone(),
                    d.manufacturer.clone(),
                    d.model.clone(),
                    d.serial_masked.clone(),
                    d.bus_type.clone(),
                    d.is_removable,
                    d.label.clone(),
                    d.fs_type.clone(),
                    d.total_bytes,
                    d.available_bytes,
                )
            } else {
                let lbl = label_override
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        canon
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or("Kiválasztott tároló")
                            .to_string()
                    });
                let (fp, c, w) = compute_hardware_fingerprint(
                    "Local",
                    &lbl,
                    "",
                    &mount_str,
                    0,
                    &lbl,
                );
                (
                    fp,
                    c,
                    w,
                    mount_str.clone(),
                    "Lokális mappa".to_string(),
                    lbl.clone(),
                    "—".to_string(),
                    "Folder".to_string(),
                    false,
                    lbl,
                    "local".to_string(),
                    0,
                    0,
                )
            };

        let now = now_unix_ms();
        let final_label = label_override
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or(label_def);
        let dev_clean = if device_name.trim().is_empty() { "local-node" } else { device_name.trim() };
        let sub_clean = if user_sub.trim().is_empty() { "local" } else { user_sub.trim() };
        let u_lbl = if user_label.trim().is_empty() { sub_clean } else { user_label.trim() };

        let conn = self.conn.lock().unwrap();
        if let Some(id) = conn
            .query_row(
                "SELECT id FROM drives WHERE hardware_fingerprint = ?1",
                params![hw_fp],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(id);
        }
        let id = format!("DRV-{}", hw_fp[..12].to_ascii_uppercase());
        let policy_json = serde_json::to_string(&DriveSharePolicy::default())?;
        conn.execute(
            "INSERT INTO drives (
                id, hardware_fingerprint, fingerprint_confidence, generic_bridge_warning,
                volume_uuid, manufacturer, model, serial_masked, bus_type, is_removable,
                label, last_mount_path, fs_type, total_bytes, available_bytes, used_bytes,
                folder_count, file_count, first_seen_ms, last_seen_ms,
                last_device_name, last_user_sub, last_user_label, cloud_sync_opt_in, share_policy_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 0, 0, 0, ?16, ?16, ?17, ?18, ?19, 0, ?20)",
            params![
                id,
                hw_fp,
                conf,
                if warn { 1i64 } else { 0i64 },
                vol_uuid,
                mfg,
                model,
                serial_m,
                bus,
                if rem { 1i64 } else { 0i64 },
                final_label,
                mount_str,
                fs_t,
                tot as i64,
                avail as i64,
                now as i64,
                dev_clean,
                sub_clean,
                u_lbl,
                policy_json,
            ],
        )?;
        Ok(id)
    }

    pub fn scan_drive(&self, req: &DriveScanRequest) -> Result<DriveScanResultDto> {
        self.scan_drive_with_progress(req, |_| {})
    }

    pub fn scan_drive_with_progress<F>(
        &self,
        req: &DriveScanRequest,
        mut on_progress: F,
    ) -> Result<DriveScanResultDto>
    where
        F: FnMut(&DriveScanProgressDto),
    {
        let scan_id = Uuid::new_v4().to_string();
        let scan_started = now_unix_ms();

        let drive_id = if let Some(ref did) = req.drive_id
            && !did.trim().is_empty()
        {
            did.trim().to_string()
        } else if let Some(ref mp) = req.mount_path {
            self.register_or_find_drive_for_path(
                Path::new(mp),
                req.label.as_deref(),
                &req.device_name,
                &req.user_sub,
                &req.user_label,
            )?
        } else {
            bail!("drive_id or mount_path is required");
        };

        let (db_mount, db_label): (String, String) = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT last_mount_path, CASE WHEN TRIM(custom_name) != '' THEN custom_name ELSE label END FROM drives WHERE id = ?1",
                params![drive_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .context("Drive not found in catalog")?
        };
        let mount_path_str = if let Some(ref ov) = req.mount_path
            && !ov.trim().is_empty()
        {
            ov.clone()
        } else {
            db_mount
        };

        let mut progress = DriveScanProgressDto {
            scan_id,
            drive_id: drive_id.clone(),
            label: if db_label.trim().is_empty() {
                mount_path_str.clone()
            } else {
                db_label
            },
            mount_path: mount_path_str.clone(),
            force_rehash: req.force_rehash,
            status: "running".to_string(),
            started_at_ms: scan_started,
            finished_at_ms: None,
            error: None,
            stage_hardware: DriveScanStageStatus {
                status: "running".to_string(),
                detail: format!("Kötet ellenőrzése: {mount_path_str}"),
                ..Default::default()
            },
            stage_tree: DriveScanStageStatus {
                status: "pending".to_string(),
                detail: "Várakozik a fájlfa beolvasására…".to_string(),
                ..Default::default()
            },
            stage_hash: DriveScanStageStatus {
                status: "pending".to_string(),
                detail: if req.force_rehash {
                    "Várakozik a teljes BLAKE3 bit-rot ellenőrzésre…".to_string()
                } else {
                    "Várakozik a BLAKE3 katalógus-indexelésre…".to_string()
                },
                ..Default::default()
            },
        };
        on_progress(&progress);

        let root = PathBuf::from(&mount_path_str);
        if !root.exists() || !root.is_dir() {
            let msg = format!(
                "A meghajtó útvonala jelenleg nem elérhető: {}",
                root.display()
            );
            progress.status = "failed".to_string();
            progress.finished_at_ms = Some(now_unix_ms());
            progress.error = Some(msg.clone());
            progress.stage_hardware.status = "failed".to_string();
            progress.stage_hardware.detail = msg.clone();
            progress.stage_hardware.elapsed_ms = now_unix_ms().saturating_sub(scan_started);
            on_progress(&progress);
            bail!(msg);
        }
        let canon = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        let now = now_unix_ms();

        // Optional hidden marker file on writable drives to reinforce wipe/reformat correlation
        if req.write_marker {
            let _ = fs::write(
                canon.join(".skillpass-drive.json"),
                serde_json::json!({
                    "drive_id": drive_id,
                    "updated_at_ms": now,
                })
                .to_string(),
            );
        }

        // Snapshot previous indexed files for change/rename/bit-rot tracking
        let prev_map: HashMap<String, (u64, u64, String, bool)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn.prepare(
                "SELECT rel_path, size, modified_ms, COALESCE(blake3, ''), is_dir
                 FROM entries WHERE volume_id = ?1",
            )?;
            let mut map = HashMap::new();
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (
                        r.get::<_, i64>(1)? as u64,
                        r.get::<_, i64>(2)? as u64,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)? != 0,
                    ),
                ))
            })?;
            for row in rows.flatten() {
                map.insert(row.0, row.1);
            }
            map
        };

        progress.stage_hardware.status = "completed".to_string();
        progress.stage_hardware.elapsed_ms = now_unix_ms().saturating_sub(scan_started);
        progress.stage_hardware.detail = format!(
            "Elérhető kötet ({}) · {} előző fájl",
            canon.display(),
            prev_map.len()
        );

        let stage2_start = now_unix_ms();
        progress.stage_tree.status = "running".to_string();
        progress.stage_tree.detail = "Könyvtárfa beolvasása folyamatban…".to_string();
        on_progress(&progress);

        struct WalkedEntry {
            abs_path: PathBuf,
            rel_path: String,
            name: String,
            size: u64,
            modified_ms: u64,
            is_dir: bool,
            extension: String,
        }

        struct RowData {
            rel_path: String,
            name: String,
            size: u64,
            modified_ms: u64,
            blake3: Option<String>,
            is_dir: bool,
            extension: String,
        }

        const MAX_DRIVE_SCAN_ENTRIES: usize = 250_000;
        const MAX_AUTO_HASH_BYTES: u64 = 256 * 1024 * 1024;
        let home_library = std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(|h| PathBuf::from(h).join("Library"));

        let mut walked: Vec<WalkedEntry> = Vec::new();
        let mut used_bytes = 0u64;
        let mut folder_count = 0usize;
        let mut file_count = 0usize;
        let mut last_emit_ms = stage2_start;

        for entry in WalkDir::new(&canon)
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                if matches!(
                    n.as_ref(),
                    ".git"
                        | "node_modules"
                        | "target"
                        | ".Trash"
                        | "$RECYCLE.BIN"
                        | "System Volume Information"
                        | ".DS_Store"
                        | ".skillpass-drive.json"
                        | ".cache"
                        | "Caches"
                        | "DerivedData"
                        | ".venv"
                        | "__pycache__"
                ) || n == VOLUME_MARKER_FILE
                {
                    return false;
                }
                if e.depth() > 0 && e.file_type().is_dir() {
                    let p = e.path();
                    if matches!(
                        p.to_str(),
                        Some(
                            "/System"
                                | "/Library"
                                | "/Volumes"
                                | "/Applications"
                                | "/private"
                                | "/dev"
                                | "/proc"
                                | "/sys"
                                | "/cores"
                                | "/storage/emulated/0/Android/data"
                                | "/storage/emulated/0/Android/obb"
                        )
                    ) || home_library.as_deref() == Some(p)
                    {
                        return false;
                    }
                }
                true
            })
            .filter_map(Result::ok)
        {
            if walked.len() >= MAX_DRIVE_SCAN_ENTRIES {
                break;
            }
            let Ok(rel) = entry.path().strip_prefix(&canon) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if rel_str.is_empty() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let is_dir = meta.is_dir();
            let name = entry.file_name().to_string_lossy().to_string();
            let size = if is_dir { 0 } else { meta.len() };
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let extension = if is_dir {
                folder_count += 1;
                String::new()
            } else {
                file_count += 1;
                used_bytes += size;
                Path::new(&name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
            };

            walked.push(WalkedEntry {
                abs_path: entry.path().to_path_buf(),
                rel_path: rel_str.clone(),
                name,
                size,
                modified_ms,
                is_dir,
                extension,
            });

            let now_tick = now_unix_ms();
            if walked.len().is_multiple_of(250) || now_tick.saturating_sub(last_emit_ms) >= 150 {
                last_emit_ms = now_tick;
                progress.stage_tree.files_seen = file_count;
                progress.stage_tree.folders_seen = folder_count;
                progress.stage_tree.bytes_seen = used_bytes;
                progress.stage_tree.current_path = rel_str;
                progress.stage_tree.elapsed_ms = now_tick.saturating_sub(stage2_start);
                progress.stage_tree.detail = format!("{file_count} fájl · {folder_count} mappa");
                on_progress(&progress);
            }
        }

        let stage2_end = now_unix_ms();
        progress.stage_tree.status = "completed".to_string();
        progress.stage_tree.elapsed_ms = stage2_end.saturating_sub(stage2_start);
        progress.stage_tree.files_seen = file_count;
        progress.stage_tree.folders_seen = folder_count;
        progress.stage_tree.bytes_seen = used_bytes;
        progress.stage_tree.current_path.clear();
        progress.stage_tree.detail = format!("{file_count} fájl · {folder_count} mappa beolvasva");

        let stage3_start = stage2_end;
        progress.stage_hash.status = "running".to_string();
        progress.stage_hash.detail = if req.force_rehash {
            "BLAKE3 teljes fájl-ellenőrzés folyamatban…".to_string()
        } else {
            "BLAKE3 katalógus-ellenőrzés folyamatban…".to_string()
        };
        on_progress(&progress);

        let mut collected = Vec::with_capacity(walked.len());
        let mut hashed_files = 0usize;
        let mut skipped_unchanged = 0usize;
        let mut last_hash_emit = stage3_start;

        for (idx, w) in walked.into_iter().enumerate() {
            let blake3 = if w.is_dir {
                None
            } else if !req.force_rehash
                && let Some((ps, pm, ph, pdir)) = prev_map.get(&w.rel_path)
                && !pdir
                && *ps == w.size
                && *pm == w.modified_ms
                && !ph.is_empty()
            {
                skipped_unchanged += 1;
                Some(ph.clone())
            } else if !req.force_rehash && w.size > MAX_AUTO_HASH_BYTES {
                skipped_unchanged += 1;
                None
            } else {
                match hash_file_blake3(&w.abs_path) {
                    Ok(h) => {
                        hashed_files += 1;
                        Some(h)
                    }
                    Err(_) => None,
                }
            };

            let now_tick = now_unix_ms();
            if idx % 100 == 0 || now_tick.saturating_sub(last_hash_emit) >= 150 {
                last_hash_emit = now_tick;
                progress.stage_hash.hashed_files = hashed_files;
                progress.stage_hash.skipped_unchanged = skipped_unchanged;
                progress.stage_hash.current_path = w.rel_path.clone();
                progress.stage_hash.elapsed_ms = now_tick.saturating_sub(stage3_start);
                progress.stage_hash.detail = format!(
                    "{hashed_files} BLAKE3 hash · {skipped_unchanged} változatlan"
                );
                on_progress(&progress);
            }

            collected.push(RowData {
                rel_path: w.rel_path,
                name: w.name,
                size: w.size,
                modified_ms: w.modified_ms,
                blake3,
                is_dir: w.is_dir,
                extension: w.extension,
            });
        }

        // Diff previous snapshot vs current scan (added / modified / deleted / renamed / bitrot)
        let snapshot_id = Uuid::new_v4().to_string();
        let mut added_list: Vec<(String, u64, String)> = Vec::new();
        let mut deleted_map: HashMap<String, (String, u64)> = HashMap::new(); // rel_path -> (hash, size)
        let mut change_events: Vec<DriveChangeEventDto> = Vec::new();
        let mut modified_count = 0usize;
        let mut bitrot_count = 0usize;

        let mut cur_file_paths = HashSet::new();
        for r in &collected {
            if r.is_dir {
                continue;
            }
            cur_file_paths.insert(r.rel_path.clone());
            let new_h = r.blake3.clone().unwrap_or_default();
            match prev_map.get(&r.rel_path) {
                None => {
                    added_list.push((r.rel_path.clone(), r.size, new_h));
                }
                Some((ps, pm, old_h, pdir)) if !pdir => {
                    if *ps == r.size && *pm == r.modified_ms {
                        if req.force_rehash && !old_h.is_empty() && !new_h.is_empty() && old_h != &new_h {
                            bitrot_count += 1;
                            change_events.push(DriveChangeEventDto {
                                id: Uuid::new_v4().to_string(),
                                snapshot_id: snapshot_id.clone(),
                                drive_id: drive_id.clone(),
                                event_type: "bitrot".to_string(),
                                rel_path: r.rel_path.clone(),
                                old_rel_path: String::new(),
                                size: r.size,
                                old_blake3: old_h.clone(),
                                new_blake3: new_h,
                                detected_at_ms: now,
                            });
                        }
                    } else if old_h != &new_h || *ps != r.size {
                        modified_count += 1;
                        change_events.push(DriveChangeEventDto {
                            id: Uuid::new_v4().to_string(),
                            snapshot_id: snapshot_id.clone(),
                            drive_id: drive_id.clone(),
                            event_type: "modified".to_string(),
                            rel_path: r.rel_path.clone(),
                            old_rel_path: String::new(),
                            size: r.size,
                            old_blake3: old_h.clone(),
                            new_blake3: new_h,
                            detected_at_ms: now,
                        });
                    }
                }
                _ => {}
            }
        }

        for (old_rel, (ps, _pm, old_h, pdir)) in &prev_map {
            if !pdir && !cur_file_paths.contains(old_rel) {
                deleted_map.insert(old_rel.clone(), (old_h.clone(), *ps));
            }
        }

        // Correlate renames by identical BLAKE3 hash across deleted and added files
        let mut renamed_count = 0usize;
        let mut added_count = 0usize;
        let mut deleted_by_hash: HashMap<String, Vec<String>> = HashMap::new();
        for (rel, (h, _)) in &deleted_map {
            if !h.is_empty() {
                deleted_by_hash.entry(h.clone()).or_default().push(rel.clone());
            }
        }

        for (rel, size, new_h) in added_list {
            if !new_h.is_empty()
                && let Some(cands) = deleted_by_hash.get_mut(&new_h)
                && let Some(old_rel) = cands.pop()
            {
                deleted_map.remove(&old_rel);
                renamed_count += 1;
                change_events.push(DriveChangeEventDto {
                    id: Uuid::new_v4().to_string(),
                    snapshot_id: snapshot_id.clone(),
                    drive_id: drive_id.clone(),
                    event_type: "renamed".to_string(),
                    rel_path: rel,
                    old_rel_path: old_rel,
                    size,
                    old_blake3: new_h.clone(),
                    new_blake3: new_h,
                    detected_at_ms: now,
                });
                continue;
            }
            added_count += 1;
            change_events.push(DriveChangeEventDto {
                id: Uuid::new_v4().to_string(),
                snapshot_id: snapshot_id.clone(),
                drive_id: drive_id.clone(),
                event_type: "added".to_string(),
                rel_path: rel,
                old_rel_path: String::new(),
                size,
                old_blake3: String::new(),
                new_blake3: new_h,
                detected_at_ms: now,
            });
        }

        let deleted_count = deleted_map.len();
        for (old_rel, (old_h, old_sz)) in deleted_map {
            change_events.push(DriveChangeEventDto {
                id: Uuid::new_v4().to_string(),
                snapshot_id: snapshot_id.clone(),
                drive_id: drive_id.clone(),
                event_type: "deleted".to_string(),
                rel_path: old_rel,
                old_rel_path: String::new(),
                size: old_sz,
                old_blake3: old_h,
                new_blake3: String::new(),
                detected_at_ms: now,
            });
        }

        let dev_clean = if req.device_name.trim().is_empty() {
            "local-node"
        } else {
            req.device_name.trim()
        };
        let sub_clean = if req.user_sub.trim().is_empty() {
            "local"
        } else {
            req.user_sub.trim()
        };

        let drive_label: String = {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction()?;
            let lbl: String = tx.query_row(
                "SELECT label FROM drives WHERE id = ?1",
                params![drive_id],
                |r| r.get(0),
            )?;

            tx.execute(
                "INSERT INTO volumes (id, label, mount_path, fs_type, total_bytes, available_bytes, last_seen_ms, is_cloud)
                 VALUES (?1, ?2, ?3, 'drive', 0, 0, ?4, 0)
                 ON CONFLICT(id) DO UPDATE SET
                   label = excluded.label,
                   mount_path = excluded.mount_path,
                   last_seen_ms = excluded.last_seen_ms",
                params![drive_id, lbl, canon.to_string_lossy().to_string(), now as i64],
            )?;

            tx.execute(
                "UPDATE drives SET
                    used_bytes = ?2,
                    folder_count = ?3,
                    file_count = ?4,
                    last_seen_ms = ?5,
                    last_device_name = ?6,
                    last_user_sub = ?7,
                    last_mount_path = ?8
                 WHERE id = ?1",
                params![
                    drive_id,
                    used_bytes as i64,
                    folder_count as i64,
                    file_count as i64,
                    now as i64,
                    dev_clean,
                    sub_clean,
                    canon.to_string_lossy().to_string(),
                ],
            )?;

            tx.execute("DELETE FROM entries WHERE volume_id = ?1", params![drive_id])?;
            tx.execute("DELETE FROM entries_fts WHERE volume_id = ?1", params![drive_id])?;

            {
                let mut ins_e = tx.prepare(
                    "INSERT INTO entries (volume_id, rel_path, name, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 0)",
                )?;
                let mut ins_fts = tx.prepare(
                    "INSERT INTO entries_fts (name, rel_path, volume_id) VALUES (?1, ?2, ?3)",
                )?;
                for row in &collected {
                    ins_e.execute(params![
                        drive_id,
                        row.rel_path,
                        row.name,
                        row.size as i64,
                        row.modified_ms as i64,
                        row.blake3,
                        if row.is_dir { 1 } else { 0 },
                        row.extension
                    ])?;
                    ins_fts.execute(params![row.name, row.rel_path, drive_id])?;
                }
            }

            tx.execute(
                "INSERT INTO drive_snapshots (id, drive_id, device_name, user_sub, scanned_at_ms, file_count, folder_count, total_bytes, added_count, modified_count, deleted_count, renamed_count, bitrot_count)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    snapshot_id,
                    drive_id,
                    dev_clean,
                    sub_clean,
                    now as i64,
                    file_count as i64,
                    folder_count as i64,
                    used_bytes as i64,
                    added_count as i64,
                    modified_count as i64,
                    deleted_count as i64,
                    renamed_count as i64,
                    bitrot_count as i64,
                ],
            )?;

            {
                let mut ins_ev = tx.prepare(
                    "INSERT INTO drive_change_events (id, snapshot_id, drive_id, event_type, rel_path, old_rel_path, size, old_blake3, new_blake3, detected_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                )?;
                for ev in change_events.iter().take(2000) {
                    ins_ev.execute(params![
                        ev.id,
                        ev.snapshot_id,
                        ev.drive_id,
                        ev.event_type,
                        ev.rel_path,
                        ev.old_rel_path,
                        ev.size as i64,
                        ev.old_blake3,
                        ev.new_blake3,
                        ev.detected_at_ms as i64,
                    ])?;
                }
            }

            tx.commit()?;
            lbl
        };

        let _ = drive_label;
        let online = HashSet::from([drive_id.clone()]);
        let summary = self
            .load_all_drive_summaries(&online, dev_clean)?
            .into_iter()
            .find(|d| d.id == drive_id)
            .context("Drive vanished after scan")?;

        let finish_ms = now_unix_ms();
        progress.status = "completed".to_string();
        progress.finished_at_ms = Some(finish_ms);
        progress.stage_hash.status = "completed".to_string();
        progress.stage_hash.elapsed_ms = finish_ms.saturating_sub(stage3_start);
        progress.stage_hash.hashed_files = hashed_files;
        progress.stage_hash.skipped_unchanged = skipped_unchanged;
        progress.stage_hash.bitrot_count = bitrot_count;
        progress.stage_hash.current_path.clear();
        progress.stage_hash.detail = format!(
            "{hashed_files} hash · {skipped_unchanged} gyorsítótárazva · bit-rot: {bitrot_count}"
        );
        on_progress(&progress);

        Ok(DriveScanResultDto {
            summary,
            snapshot: DriveSnapshotDto {
                id: snapshot_id,
                drive_id,
                device_name: dev_clean.to_string(),
                user_sub: sub_clean.to_string(),
                scanned_at_ms: now,
                file_count,
                folder_count,
                total_bytes: used_bytes,
                added_count,
                modified_count,
                deleted_count,
                renamed_count,
                bitrot_count,
            },
            hashed_files,
        })
    }

    pub fn get_drive_details(&self, drive_id: &str) -> Result<DriveDetailDto> {
        self.get_drive_details_for_host(drive_id, "")
    }

    pub fn get_drive_details_for_host(
        &self,
        drive_id: &str,
        current_device_name: &str,
    ) -> Result<DriveDetailDto> {
        let detected = detect_hardware_drives();
        let mut online_ids = HashSet::new();
        {
            let conn = self.conn.lock().unwrap();
            for d in &detected {
                if let Ok(Some(id)) = conn
                    .query_row(
                        "SELECT id FROM drives WHERE hardware_fingerprint = ?1 OR last_mount_path = ?2 LIMIT 1",
                        params![d.hardware_fingerprint, d.mount_path],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                {
                    online_ids.insert(id);
                }
            }
        }
        let summaries = self.load_all_drive_summaries(&online_ids, current_device_name)?;
        let summary = summaries
            .into_iter()
            .find(|d| d.id == drive_id)
            .context("Drive not found")?;

        let conn = self.conn.lock().unwrap();

        let largest_files: Vec<LargestFileDto> = {
            let mut stmt = conn.prepare(
                "SELECT name, rel_path, size, modified_ms, extension, blake3
                 FROM entries WHERE volume_id = ?1 AND is_dir = 0
                 ORDER BY size DESC LIMIT 50",
            )?;
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok(LargestFileDto {
                    name: r.get(0)?,
                    rel_path: r.get(1)?,
                    size: r.get::<_, i64>(2)? as u64,
                    modified_ms: r.get::<_, i64>(3)? as u64,
                    extension: r.get(4)?,
                    blake3: r.get(5)?,
                })
            })?;
            rows.flatten().collect()
        };

        // Top 25 largest immediate folders & type breakdown aggregated cleanly in Rust
        let mut folder_stats: HashMap<String, (usize, u64)> = HashMap::new();
        let mut type_stats: HashMap<&'static str, (usize, u64)> = HashMap::new();
        {
            let mut stmt = conn.prepare(
                "SELECT rel_path, size, extension FROM entries WHERE volume_id = ?1 AND is_dir = 0",
            )?;
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, String>(2)?,
                ))
            })?;
            for (rel_path, size, ext) in rows.flatten() {
                let top_folder = rel_path
                    .split('/')
                    .next()
                    .filter(|_| rel_path.contains('/'))
                    .unwrap_or("/")
                    .to_string();
                let fentry = folder_stats.entry(top_folder).or_insert((0, 0));
                fentry.0 += 1;
                fentry.1 += size;

                let cat = categorize_extension(&ext);
                let tentry = type_stats.entry(cat).or_insert((0, 0));
                tentry.0 += 1;
                tentry.1 += size;
            }
        }
        let mut largest_folders: Vec<LargestFolderDto> = folder_stats
            .into_iter()
            .map(|(folder_path, (file_count, total_bytes))| LargestFolderDto {
                folder_path,
                file_count,
                total_bytes,
            })
            .collect();
        largest_folders.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));
        largest_folders.truncate(25);

        let mut type_breakdown: Vec<FileTypeStatDto> = type_stats
            .into_iter()
            .map(|(cat, (file_count, total_bytes))| FileTypeStatDto {
                category: cat.to_string(),
                file_count,
                total_bytes,
            })
            .collect();
        type_breakdown.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));

        let sightings: Vec<DriveSightingDto> = {
            let mut stmt = conn.prepare(
                "SELECT id, drive_id, device_name, os, user_sub, user_label, mount_path, seen_at_ms, was_wiped_or_reformatted
                 FROM drive_sightings WHERE drive_id = ?1 ORDER BY seen_at_ms DESC LIMIT 50",
            )?;
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok(DriveSightingDto {
                    id: r.get(0)?,
                    drive_id: r.get(1)?,
                    device_name: r.get(2)?,
                    os: r.get(3)?,
                    user_sub: r.get(4)?,
                    user_label: r.get(5)?,
                    mount_path: r.get(6)?,
                    seen_at_ms: r.get::<_, i64>(7)? as u64,
                    was_wiped_or_reformatted: r.get::<_, i64>(8)? != 0,
                })
            })?;
            rows.flatten().collect()
        };

        let snapshots: Vec<DriveSnapshotDto> = {
            let mut stmt = conn.prepare(
                "SELECT id, drive_id, device_name, user_sub, scanned_at_ms, file_count, folder_count, total_bytes, added_count, modified_count, deleted_count, renamed_count, bitrot_count
                 FROM drive_snapshots WHERE drive_id = ?1 ORDER BY scanned_at_ms DESC LIMIT 30",
            )?;
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok(DriveSnapshotDto {
                    id: r.get(0)?,
                    drive_id: r.get(1)?,
                    device_name: r.get(2)?,
                    user_sub: r.get(3)?,
                    scanned_at_ms: r.get::<_, i64>(4)? as u64,
                    file_count: r.get::<_, i64>(5)? as usize,
                    folder_count: r.get::<_, i64>(6)? as usize,
                    total_bytes: r.get::<_, i64>(7)? as u64,
                    added_count: r.get::<_, i64>(8)? as usize,
                    modified_count: r.get::<_, i64>(9)? as usize,
                    deleted_count: r.get::<_, i64>(10)? as usize,
                    renamed_count: r.get::<_, i64>(11)? as usize,
                    bitrot_count: r.get::<_, i64>(12)? as usize,
                })
            })?;
            rows.flatten().collect()
        };

        let change_events: Vec<DriveChangeEventDto> = {
            let mut stmt = conn.prepare(
                "SELECT id, snapshot_id, drive_id, event_type, rel_path, old_rel_path, size, old_blake3, new_blake3, detected_at_ms
                 FROM drive_change_events WHERE drive_id = ?1 ORDER BY detected_at_ms DESC LIMIT 200",
            )?;
            let rows = stmt.query_map(params![drive_id], |r| {
                Ok(DriveChangeEventDto {
                    id: r.get(0)?,
                    snapshot_id: r.get(1)?,
                    drive_id: r.get(2)?,
                    event_type: r.get(3)?,
                    rel_path: r.get(4)?,
                    old_rel_path: r.get(5)?,
                    size: r.get::<_, i64>(6)? as u64,
                    old_blake3: r.get(7)?,
                    new_blake3: r.get(8)?,
                    detected_at_ms: r.get::<_, i64>(9)? as u64,
                })
            })?;
            rows.flatten().collect()
        };

        Ok(DriveDetailDto {
            summary,
            largest_files,
            largest_folders,
            type_breakdown,
            sightings,
            snapshots,
            change_events,
        })
    }

    pub fn update_drive_sharing(
        &self,
        drive_id: &str,
        policy: &DriveSharePolicy,
    ) -> Result<DriveSharePolicy> {
        let mut normalized = policy.clone();
        let mode = normalized.normalized_drive_mode();
        normalized.cloud_sync_mode = mode.to_string();
        normalized.cloud_sync_opt_in = mode != "off";

        let json = serde_json::to_string(&normalized)?;
        let conn = self.conn.lock().unwrap();
        let updated = conn.execute(
            "UPDATE drives SET cloud_sync_opt_in = ?2, share_policy_json = ?3 WHERE id = ?1",
            params![
                drive_id,
                if normalized.cloud_sync_opt_in {
                    1i64
                } else {
                    0i64
                },
                json
            ],
        )?;
        if updated == 0 {
            bail!("Drive not found");
        }
        Ok(normalized)
    }

    pub fn update_drive_metadata(
        &self,
        drive_id: &str,
        req: &UpdateDriveMetadataRequest,
    ) -> Result<DriveSummaryDto> {
        {
            let conn = self.conn.lock().unwrap();
            let cur: Option<(String, String, String, String, String, String, String)> = conn
                .query_row(
                    "SELECT custom_name, color, description, physical_location, group_name, owner_contact_id, owner_name FROM drives WHERE id = ?1",
                    params![drive_id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0).unwrap_or_default(),
                            r.get::<_, String>(1).unwrap_or_default(),
                            r.get::<_, String>(2).unwrap_or_default(),
                            r.get::<_, String>(3).unwrap_or_default(),
                            r.get::<_, String>(4).unwrap_or_default(),
                            r.get::<_, String>(5).unwrap_or_default(),
                            r.get::<_, String>(6).unwrap_or_default(),
                        ))
                    },
                )
                .optional()?;
            let Some((cur_name, cur_color, cur_desc, cur_loc, cur_grp, cur_cid, cur_oname)) = cur
            else {
                bail!("Drive not found");
            };
            let custom_name = req
                .custom_name
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_name);
            let color = req
                .color
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_color);
            let description = req
                .description
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_desc);
            let physical_location = req
                .physical_location
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_loc);
            let group_name = req
                .group_name
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_grp);
            let owner_contact_id = req
                .owner_contact_id
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_cid);
            let owner_name = req
                .owner_name
                .as_ref()
                .map(|s| s.trim().to_string())
                .unwrap_or(cur_oname);

            conn.execute(
                "UPDATE drives SET custom_name=?2, color=?3, description=?4, physical_location=?5, group_name=?6, owner_contact_id=?7, owner_name=?8 WHERE id=?1",
                params![
                    drive_id,
                    custom_name,
                    color,
                    description,
                    physical_location,
                    group_name,
                    owner_contact_id,
                    owner_name,
                ],
            )?;
        }
        let summaries = self.load_all_drive_summaries(&HashSet::new(), "")?;
        summaries
            .into_iter()
            .find(|d| d.id == drive_id)
            .context("Drive not found after metadata update")
    }

    pub fn list_drive_files(
        &self,
        drive_id: &str,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<DriveFileEntryDto>> {
        let summaries = self.load_all_drive_summaries(&HashSet::new(), "")?;
        let drive = summaries
            .into_iter()
            .find(|d| d.id == drive_id)
            .context("Drive not found")?;
        let policy = &drive.share_policy;

        let conn = self.conn.lock().unwrap();
        let q_trim = query.unwrap_or("").trim().to_lowercase();
        let capped = limit.clamp(1, 20000);
        let mut out = Vec::new();
        if q_trim.is_empty() {
            let mut stmt = conn.prepare(
                "SELECT rel_path, name, is_dir, size, modified_ms, extension, blake3
                 FROM entries
                 WHERE volume_id = ?1
                 ORDER BY is_dir DESC, rel_path ASC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![drive_id, capped as i64], |r| {
                let rel_path: String = r.get(0)?;
                let explicit_rule = policy.file_rules.get(&rel_path).cloned();
                let effective_mode = policy.effective_mode_for_path(&rel_path).to_string();
                Ok(DriveFileEntryDto {
                    rel_path,
                    name: r.get(1)?,
                    is_dir: r.get::<_, i64>(2)? != 0,
                    size: r.get::<_, i64>(3)? as u64,
                    modified_ms: r.get::<_, i64>(4)? as u64,
                    extension: r.get(5)?,
                    blake3: r.get(6)?,
                    explicit_rule,
                    effective_mode,
                })
            })?;
            out.extend(rows.flatten());
        } else {
            let like_pat = format!("%{q_trim}%");
            let mut stmt = conn.prepare(
                "SELECT rel_path, name, is_dir, size, modified_ms, extension, blake3
                 FROM entries
                 WHERE volume_id = ?1 AND lower(rel_path) LIKE ?2
                 ORDER BY is_dir DESC, rel_path ASC
                 LIMIT ?3",
            )?;
            let rows = stmt.query_map(params![drive_id, like_pat, capped as i64], |r| {
                let rel_path: String = r.get(0)?;
                let explicit_rule = policy.file_rules.get(&rel_path).cloned();
                let effective_mode = policy.effective_mode_for_path(&rel_path).to_string();
                Ok(DriveFileEntryDto {
                    rel_path,
                    name: r.get(1)?,
                    is_dir: r.get::<_, i64>(2)? != 0,
                    size: r.get::<_, i64>(3)? as u64,
                    modified_ms: r.get::<_, i64>(4)? as u64,
                    extension: r.get(5)?,
                    blake3: r.get(6)?,
                    explicit_rule,
                    effective_mode,
                })
            })?;
            out.extend(rows.flatten());
        }
        Ok(out)
    }

    pub fn set_drive_file_rule(
        &self,
        drive_id: &str,
        rel_path: &str,
        mode: &str,
    ) -> Result<DriveSharePolicy> {
        let clean_rel = rel_path.trim().trim_start_matches('/').to_string();
        if clean_rel.is_empty() {
            bail!("rel_path cannot be empty");
        }
        let m = mode.trim();
        if !matches!(m, "inherit" | "off" | "structure_only" | "backup" | "backup_3x") {
            bail!(
                "Invalid file rule mode '{m}': expected inherit|off|structure_only|backup|backup_3x"
            );
        }
        let summaries = self.load_all_drive_summaries(&HashSet::new(), "")?;
        let drive = summaries
            .into_iter()
            .find(|d| d.id == drive_id)
            .context("Drive not found")?;
        let mut policy = drive.share_policy;
        if m == "inherit" {
            policy.file_rules.remove(&clean_rel);
        } else {
            policy.file_rules.insert(clean_rel, m.to_string());
        }
        self.update_drive_sharing(drive_id, &policy)
    }

    pub fn list_drive_structure_entries(
        &self,
        drive_id: &str,
        max_entries: usize,
    ) -> Result<Vec<DriveStructureEntryDto>> {
        let entries = self.list_drive_files(drive_id, None, max_entries)?;
        Ok(entries
            .into_iter()
            .filter(|e| e.effective_mode != "off")
            .map(|e| DriveStructureEntryDto {
                rel_path: e.rel_path,
                is_dir: e.is_dir,
                size: e.size,
                modified_ms: e.modified_ms,
                blake3: e.blake3,
                sync_mode: e.effective_mode,
            })
            .collect())
    }

    fn bundle_path(&self) -> PathBuf {
        self.vault_dir.join("cloud-inventory-bundle.json.gz")
    }

    pub fn cloud_inventory_status(&self) -> Result<CloudInventoryStatusDto> {
        let drives = self.load_all_drive_summaries(&HashSet::new(), "")?;
        let total_drive_count = drives.len();
        let opted_in_drive_count = drives.iter().filter(|d| d.cloud_sync_opt_in).count();
        let bp = self.bundle_path();
        let (estimated_bundle_bytes, last_exported_ms) = if let Ok(meta) = fs::metadata(&bp) {
            let m = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            (meta.len(), m)
        } else {
            (0, 0)
        };
        Ok(CloudInventoryStatusDto {
            free_quota_bytes: FREE_CLOUD_QUOTA_BYTES,
            estimated_bundle_bytes,
            opted_in_drive_count,
            total_drive_count,
            exported_bundle_path: bp.display().to_string(),
            last_exported_ms,
            within_free_quota: estimated_bundle_bytes <= FREE_CLOUD_QUOTA_BYTES,
            credit_ledger_url: "https://skillpass.id/hu/account/credits".to_string(),
            portal_url: "https://app.skillpass.space".to_string(),
        })
    }

    pub fn export_cloud_inventory_bundle(&self, only_opted_in: bool) -> Result<CloudInventoryStatusDto> {
        let all = self.load_all_drive_summaries(&HashSet::new(), "")?;
        let selected: Vec<DriveDetailDto> = all
            .into_iter()
            .filter(|d| !only_opted_in || d.cloud_sync_opt_in)
            .filter_map(|d| self.get_drive_details(&d.id).ok())
            .collect();

        let payload = serde_json::json!({
            "schema": "skillpass-drive-inventory.v1",
            "exported_at_ms": now_unix_ms(),
            "free_quota_bytes": FREE_CLOUD_QUOTA_BYTES,
            "drives": selected,
        });
        let raw_json = serde_json::to_vec(&payload)?;
        let bp = self.bundle_path();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&raw_json)?;
        let compressed = gz.finish()?;
        fs::write(&bp, &compressed)?;

        self.cloud_inventory_status()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_encryption_password_recovery_and_secrets_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("filepass2_vault_env_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vm = VaultManager::open(tmp.clone()).unwrap();
        assert!(!vm.is_initialized());
        assert!(!vm.is_unlocked());

        let phrase = vm.init("super-secret-pass").unwrap();
        assert_eq!(phrase.split_whitespace().count(), 24);
        assert!(vm.verify_master_password("super-secret-pass").is_ok());
        assert!(vm.verify_master_password("wrong-pass").is_err());
        assert!(vm.is_initialized());
        assert!(vm.is_unlocked());

        let meta = vm.put_secret("OpenAI Key", "ai_api", "sk-test-123456789").unwrap();
        assert!(!meta.preview.contains("123456789"));
        assert_eq!(vm.list_secrets().unwrap().len(), 1);
        assert_eq!(vm.get_secret_plaintext(&meta.id).unwrap(), "sk-test-123456789");

        vm.lock();
        assert!(!vm.is_unlocked());
        assert!(vm.get_secret_plaintext(&meta.id).is_err());
        assert!(vm.unlock_with_password("wrong-pass").is_err());

        vm.unlock_with_recovery(&phrase).unwrap();
        assert!(vm.is_unlocked());
        assert_eq!(vm.get_secret_plaintext(&meta.id).unwrap(), "sk-test-123456789");

        vm.lock();
        vm.unlock_with_password("super-secret-pass").unwrap();
        assert_eq!(vm.get_secret_plaintext(&meta.id).unwrap(), "sk-test-123456789");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn catalog_scan_redundancy_321_offline_browse_and_fts_search() {
        let tmp = std::env::temp_dir().join(format!("filepass2_vault_321_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vault_dir = tmp.join("vault");
        let vol1 = tmp.join("vol_laptop");
        let vol2 = tmp.join("vol_usb");
        let vol3 = tmp.join("vol_cloud");
        fs::create_dir_all(vol1.join("docs")).unwrap();
        fs::create_dir_all(vol2.join("backup")).unwrap();
        fs::create_dir_all(vol3.join("mirror")).unwrap();

        let payload = b"Important SkillPass asset payload!";
        fs::write(vol1.join("docs/contract.txt"), payload).unwrap();

        let vm = VaultManager::open(vault_dir).unwrap();
        let s1 = vm.scan_local_path(&vol1, Some("Laptop".into()), false).unwrap();
        assert_eq!(s1.scanned_files, 1);

        let mut list1 = vec![FileEntry {
            name: "contract.txt".into(),
            uri: VfsUri::local(&vol1.join("docs/contract.txt")).raw,
            path: vol1.join("docs/contract.txt").to_string_lossy().to_string(),
            is_dir: false,
            is_archive: false,
            size: payload.len() as u64,
            modified_ms: 0,
            extension: "txt".into(),
            readonly: false,
            blake3: None,
            badges: EntryBadges::default(),
        }];
        vm.enrich_local_entries(&vol1.join("docs"), &mut list1);
        assert_eq!(list1[0].badges.redundancy, RedundancyLevel::RedOneCopy);
        assert_eq!(list1[0].badges.copy_count, 1);

        // Second physical copy -> Yellow
        fs::write(vol2.join("backup/contract.txt"), payload).unwrap();
        vm.scan_local_path(&vol2, Some("Red USB".into()), false).unwrap();
        vm.enrich_local_entries(&vol1.join("docs"), &mut list1);
        assert_eq!(list1[0].badges.redundancy, RedundancyLevel::YellowTwoCopies);
        assert_eq!(list1[0].badges.copy_count, 2);

        // Third cloud copy -> Green + has_cloud
        fs::write(vol3.join("mirror/contract.txt"), payload).unwrap();
        vm.scan_local_path(&vol3, Some("SkillPass Cloud".into()), true).unwrap();
        vm.enrich_local_entries(&vol1.join("docs"), &mut list1);
        assert_eq!(list1[0].badges.redundancy, RedundancyLevel::GreenThreePlus);
        assert_eq!(list1[0].badges.copy_count, 3);
        assert!(list1[0].badges.has_cloud);

        // Offline catalog:// browse & search
        let cat_docs = vm.list_catalog_dir(&s1.volume_id, "docs").unwrap();
        assert_eq!(cat_docs.entries.len(), 1);
        assert_eq!(cat_docs.entries[0].badges.redundancy, RedundancyLevel::GreenThreePlus);

        let hits = vm.global_search("contract", 20).unwrap();
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].redundancy, RedundancyLevel::GreenThreePlus);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn drive_inventory_change_tracking_bitrot_sharing_and_cloud_quota_work() {
        let tmp = std::env::temp_dir().join(format!("filepass2_drivepass_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vault_dir = tmp.join("vault");
        let drive_root = tmp.join("ext_ssd");
        fs::create_dir_all(drive_root.join("photos")).unwrap();
        fs::create_dir_all(drive_root.join("videos")).unwrap();

        fs::write(drive_root.join("photos/a.jpg"), vec![0x11; 4096]).unwrap();
        fs::write(drive_root.join("videos/clip.mp4"), vec![0x22; 16384]).unwrap();

        let vm = VaultManager::open(vault_dir).unwrap();
        let scan1 = vm
            .scan_drive(&DriveScanRequest {
                drive_id: None,
                mount_path: Some(drive_root.to_string_lossy().to_string()),
                label: Some("T7 SSD".to_string()),
                force_rehash: false,
                write_marker: true,
                device_name: "mac-studio".to_string(),
                user_sub: "user_abc".to_string(),
                user_label: "István".to_string(),
            })
            .unwrap();
        assert_eq!(scan1.snapshot.added_count, 2);
        assert_eq!(scan1.summary.file_count, 2);
        assert_eq!(scan1.summary.used_bytes, 4096 + 16384);

        // 1) Rename a.jpg -> a_renamed.jpg, 2) corrupt clip.mp4 preserving exact mtime & size (bit-rot)
        fs::rename(
            drive_root.join("photos/a.jpg"),
            drive_root.join("photos/a_renamed.jpg"),
        )
        .unwrap();
        let clip_path = drive_root.join("videos/clip.mp4");
        let orig_mtime = fs::metadata(&clip_path).unwrap().modified().unwrap();
        fs::write(&clip_path, vec![0x99; 16384]).unwrap();
        let f = fs::OpenOptions::new().write(true).open(&clip_path).unwrap();
        f.set_modified(orig_mtime).unwrap();
        drop(f);

        let scan2 = vm
            .scan_drive(&DriveScanRequest {
                drive_id: Some(scan1.summary.id.clone()),
                mount_path: Some(drive_root.to_string_lossy().to_string()),
                label: None,
                force_rehash: true,
                write_marker: false,
                device_name: "win-laptop".to_string(),
                user_sub: "user_abc".to_string(),
                user_label: "István".to_string(),
            })
            .unwrap();
        assert_eq!(scan2.snapshot.renamed_count, 1);
        assert_eq!(scan2.snapshot.bitrot_count, 1);

        let details = vm.get_drive_details(&scan1.summary.id).unwrap();
        assert_eq!(details.largest_files[0].rel_path, "videos/clip.mp4");
        assert!(details
            .change_events
            .iter()
            .any(|e| e.event_type == "bitrot" && e.rel_path == "videos/clip.mp4"));
        assert!(details
            .change_events
            .iter()
            .any(|e| e.event_type == "renamed" && e.rel_path == "photos/a_renamed.jpg"));

        // Sharing & strict opt-in 100 MB S3 bundle export + per-file sync modes
        let policy = DriveSharePolicy {
            own_devices: true,
            shared_device_ids: vec!["win-laptop".to_string()],
            shared_friend_subs: vec!["friend_1".to_string()],
            shared_group_ids: vec![],
            shared_org_ids: vec!["superskiller".to_string()],
            shared_workspace_ids: vec!["default".to_string()],
            cloud_sync_opt_in: true,
            cloud_sync_mode: "structure_only".to_string(),
            file_rules: HashMap::new(),
        };
        let saved_pol = vm.update_drive_sharing(&scan1.summary.id, &policy).unwrap();
        assert_eq!(saved_pol.normalized_drive_mode(), "structure_only");

        vm.set_drive_file_rule(&scan1.summary.id, "videos/clip.mp4", "backup_3x")
            .unwrap();
        vm.set_drive_file_rule(&scan1.summary.id, "photos", "off")
            .unwrap();
        let drive_files = vm.list_drive_files(&scan1.summary.id, None, 200).unwrap();
        let clip = drive_files
            .iter()
            .find(|f| f.rel_path == "videos/clip.mp4")
            .unwrap();
        assert_eq!(clip.effective_mode, "backup_3x");
        let renamed_photo = drive_files
            .iter()
            .find(|f| f.rel_path == "photos/a_renamed.jpg")
            .unwrap();
        assert_eq!(renamed_photo.effective_mode, "off");

        let struct_entries = vm
            .list_drive_structure_entries(&scan1.summary.id, 1000)
            .unwrap();
        assert!(struct_entries.iter().any(|e| e.rel_path == "videos/clip.mp4" && e.sync_mode == "backup_3x"));
        assert!(!struct_entries.iter().any(|e| e.rel_path == "photos/a_renamed.jpg"));

        // Revert back to backup as well to ensure both 2x and 3x are accepted
        vm.set_drive_file_rule(&scan1.summary.id, "videos/clip.mp4", "backup")
            .unwrap();
        assert_eq!(
            vm.list_drive_files(&scan1.summary.id, None, 200)
                .unwrap()
                .into_iter()
                .find(|f| f.rel_path == "videos/clip.mp4")
                .unwrap()
                .effective_mode,
            "backup"
        );

        let cloud = vm.export_cloud_inventory_bundle(true).unwrap();
        assert_eq!(cloud.free_quota_bytes, FREE_CLOUD_QUOTA_BYTES);
        assert_eq!(cloud.opted_in_drive_count, 1);
        assert!(cloud.estimated_bundle_bytes > 0);
        assert!(cloud.within_free_quota);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cross_host_drives_stay_offline_and_scan_emits_three_stages() {
        let tmp = std::env::temp_dir().join(format!(
            "filepass2_drive_crosshost_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let vault_dir = tmp.join("vault");
        let drive_root = tmp.join("stage_drive");
        fs::create_dir_all(drive_root.join("docs")).unwrap();
        fs::write(drive_root.join("docs/hello.txt"), b"hello world").unwrap();

        let vm = VaultManager::open(vault_dir).unwrap();
        let mut stages_seen: Vec<(String, String, String, String)> = Vec::new();
        let res = vm
            .scan_drive_with_progress(
                &DriveScanRequest {
                    drive_id: None,
                    mount_path: Some(drive_root.to_string_lossy().to_string()),
                    label: Some("Win Drive".to_string()),
                    force_rehash: false,
                    write_marker: false,
                    device_name: "DESKTOP-6JCC79P".to_string(),
                    user_sub: "u1".to_string(),
                    user_label: "User".to_string(),
                },
                |p| {
                    stages_seen.push((
                        p.status.clone(),
                        p.stage_hardware.status.clone(),
                        p.stage_tree.status.clone(),
                        p.stage_hash.status.clone(),
                    ));
                },
            )
            .unwrap();
        assert_eq!(res.summary.last_device_name, "DESKTOP-6JCC79P");
        assert!(stages_seen.iter().any(|(_, h, _, _)| h == "running"));
        assert!(stages_seen.iter().any(|(_, h, t, _)| h == "completed" && t == "running"));
        assert!(stages_seen.iter().any(|(s, h, t, ha)| s == "completed" && h == "completed" && t == "completed" && ha == "completed"));

        let list_on_mac = vm.list_drives("Kerek-MacBook-Pro", "u1", "User").unwrap();
        let win_drv = list_on_mac.iter().find(|d| d.id == res.summary.id).unwrap();
        assert_eq!(win_drv.last_device_name, "DESKTOP-6JCC79P");
        assert!(!win_drv.is_online);

        // On the host that owns the drive (and mount_path still exists), detail lookup must report is_online=true
        let win_detail = vm
            .get_drive_details_for_host(&res.summary.id, "DESKTOP-6JCC79P")
            .unwrap();
        assert!(win_detail.summary.is_online);

        // Even with empty current_device_name, a physically detected local drive stays online via mount/fingerprint
        let detected_list = vm.list_drives("TestLocal", "u1", "User").unwrap();
        if let Some(first_online) = detected_list.iter().find(|d| d.is_online) {
            let det = vm.get_drive_details(&first_online.id).unwrap();
            assert!(det.summary.is_online, "expected detected drive {} to stay online in details", first_online.id);
        }

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn zk_cloud_blob_roundtrip_and_aad_binding() {
        let tmp = std::env::temp_dir().join(format!("skillpass_zk_blob_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vm = VaultManager::open(tmp.clone()).unwrap();

        // Fail closed while uninitialized / locked
        assert!(vm.seal_cloud_blob("DrivePass/USB/secret.txt", b"top-secret").is_err());

        vm.init("super-strong-pass").unwrap();
        let pt = b"Confidential Hungarian client contract data: Taj 123-456-789";
        let path = "DrivePass/WorkUSB/contract.pdf";
        let sealed = vm.seal_cloud_blob(path, pt).unwrap();
        assert!(is_zk_cloud_blob(&sealed));
        assert!(!sealed.windows(pt.len()).any(|w| w == pt));

        let opened = vm.open_cloud_blob(path, &sealed).unwrap();
        assert_eq!(opened, pt);

        // Wrong AAD path must fail authentication
        assert!(vm.open_cloud_blob("DrivePass/WorkUSB/other.pdf", &sealed).is_err());

        // Tampered ciphertext must fail authentication
        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xFF;
        assert!(vm.open_cloud_blob(path, &tampered).is_err());

        // Locked vault must fail closed
        vm.lock();
        assert!(vm.seal_cloud_blob(path, pt).is_err());
        assert!(vm.open_cloud_blob(path, &sealed).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn zk_cloud_json_roundtrip_and_tamper_rejection() {
        let tmp = std::env::temp_dir().join(format!("skillpass_zk_json_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vm = VaultManager::open(tmp.clone()).unwrap();
        vm.init("vault-json-pass").unwrap();

        #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
        struct SecretPayload {
            contact: String,
            notes: String,
        }

        let input = SecretPayload {
            contact: "Kovács Anna <anna@example.hu>".to_string(),
            notes: "Ügyvédi megbízás".to_string(),
        };
        let env = vm.seal_cloud_json("skillpass-zk/v1/profile-sections", &input).unwrap();
        assert_eq!(env.version, 1);
        assert!(!env.ciphertext_hex.contains("Kov"));

        let decoded: SecretPayload = vm
            .open_cloud_json("skillpass-zk/v1/profile-sections", &env)
            .unwrap();
        assert_eq!(decoded, input);

        // Wrong expected AAD must fail
        assert!(
            vm.open_cloud_json::<SecretPayload>("skillpass-zk/v1/wrong-aad", &env)
                .is_err()
        );

        // Locked vault must fail closed
        vm.lock();
        assert!(
            vm.seal_cloud_json("skillpass-zk/v1/profile-sections", &input)
                .is_err()
        );
        assert!(
            vm.open_cloud_json::<SecretPayload>("skillpass-zk/v1/profile-sections", &env)
                .is_err()
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn account_cloud_sync_works_across_two_locked_vaults_and_custom_passphrase() {
        let base = std::env::temp_dir().join(format!("skillpass_acct_e2e_{}", Uuid::new_v4()));
        let vm_mac1 = VaultManager::open(base.join("mac1")).unwrap();
        let vm_mac2 = VaultManager::open(base.join("mac2")).unwrap();
        let sub = "sub_istvan_123";

        // Both Vaults are locked/uninitialized, yet Auto-E2E encrypts & decrypts seamlessly
        assert_eq!(vm_mac1.cloud_sync_key_mode(), "auto_e2e");
        let pt = b"DrivePass backup payload across machines";
        let sealed = vm_mac1
            .seal_cloud_blob_for_account(sub, "DrivePass/USB/file.txt", pt)
            .unwrap();
        assert!(is_zk_cloud_blob(&sealed));
        assert!(!sealed.windows(pt.len()).any(|w| w == pt));
        let opened = vm_mac2
            .open_cloud_blob_for_account(sub, "DrivePass/USB/file.txt", &sealed)
            .unwrap();
        assert_eq!(opened, pt);

        // Wrong account fails closed
        assert!(
            vm_mac2
                .open_cloud_blob_for_account("sub_other_user", "DrivePass/USB/file.txt", &sealed)
                .is_err()
        );

        // Custom Zero-Knowledge Sync Passphrase isolates payloads until entered on Mac 2
        assert_eq!(
            vm_mac1.set_cloud_sync_passphrase(sub, "Titanium-2026!").unwrap(),
            "custom_zk_passphrase"
        );
        let zk_env = vm_mac1
            .seal_cloud_json_for_account(sub, "skillpass-zk/v1/profile-sections", &"Titkos jegyzet")
            .unwrap();
        assert!(
            vm_mac2
                .open_cloud_json_for_account::<String>(sub, "skillpass-zk/v1/profile-sections", &zk_env)
                .is_err()
        );
        vm_mac2.set_cloud_sync_passphrase(sub, "Titanium-2026!").unwrap();
        let dec: String = vm_mac2
            .open_cloud_json_for_account(sub, "skillpass-zk/v1/profile-sections", &zk_env)
            .unwrap();
        assert_eq!(dec, "Titkos jegyzet");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn x25519_shard_envelope_and_tamper_evident_audit_chain() {
        let tmp = std::env::temp_dir().join(format!("fp_x25519_audit_{}", Uuid::new_v4()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        vm.init("audit-passphrase-123").unwrap();

        let (sk, kp) = vm.device_x25519_keypair().unwrap();
        assert!(kp.key_id.starts_with("x25519_"));
        let mut pk_bytes = [0u8; 32];
        pk_bytes.copy_from_slice(&hex::decode(&kp.public_key_hex).unwrap());

        let aad = "skillpass-zk/v1/shard:job1:0";
        let env = seal_x25519_shard_envelope(&pk_bytes, aad, b"confidential-shard-data").unwrap();
        assert_eq!(env.alg, QUEUE_SHARD_ENVELOPE_ALG);
        let decrypted = open_x25519_shard_envelope(&sk, aad, &env).unwrap();
        assert_eq!(decrypted, b"confidential-shard-data");
        assert!(open_x25519_shard_envelope(&sk, "wrong-aad", &env).is_err());

        // Vault-backed PII session redaction + rehydration
        let pii_res = vm
            .redact_for_ai(
                "Kapcsolat: anna@ceg.hu, IBAN: HU42 1177 3016 1111 1018 0000 0000, kulcs: sk-proj-secret1234567890abcd",
                &pii::PiiRedactionPolicy::default(),
                Some("agent-sess-1"),
            )
            .unwrap();
        assert!(!pii_res.redacted_text.contains("anna@ceg.hu"));
        assert!(!pii_res.redacted_text.contains("sk-proj-secret"));
        let restored = vm
            .rehydrate_from_ai(&pii_res.redacted_text, None, Some("agent-sess-1"))
            .unwrap();
        assert!(restored.contains("anna@ceg.hu"));
        assert!(restored.contains("HU42 1177 3016 1111 1018 0000 0000"));
        assert!(!restored.contains("sk-proj-secret"));

        // Audit chain append + verification + tamper detection
        vm.append_audit_chain_entry(
            "system",
            "sovereignty_switch",
            "local_only",
            serde_json::json!({"prev": "eu_cosmos"}),
        )
        .unwrap();
        let e2 = vm
            .append_audit_chain_entry(
                "daemon",
                "egress_blocked",
                "https://api.openai.com/v1",
                serde_json::json!({"mode": "local_only"}),
            )
            .unwrap();
        let ok = vm.verify_audit_chain().unwrap();
        assert!(ok.valid);
        assert_eq!(ok.total_entries, 2);

        {
            let conn = vm.conn.lock().unwrap();
            conn.execute(
                "UPDATE audit_chain SET action = 'tampered' WHERE seq = ?1",
                params![e2.seq],
            )
            .unwrap();
        }
        let tampered = vm.verify_audit_chain().unwrap();
        assert!(!tampered.valid);
        assert_eq!(tampered.broken_at_seq, Some(e2.seq));

        // Filtered audit chain query
        let only_blocks = vm
            .list_audit_chain_filtered(20, Some("tampered"), None)
            .unwrap();
        assert_eq!(only_blocks.len(), 1);
        let search_openai = vm
            .list_audit_chain_filtered(20, None, Some("openai.com"))
            .unwrap();
        assert_eq!(search_openai.len(), 1);

        // Post-quantum encrypted file container seal + open + delete + auto-lock
        let src_doc = tmp.join("bizalmas.txt");
        fs::write(&src_doc, b"NDA contract & financial ledger 2026").unwrap();
        let meta = vm
            .seal_file_to_vault_container(&src_doc, Some("Titkos NDA"), true)
            .unwrap();
        assert!(!src_doc.exists());
        assert_eq!(meta.pq_alg, pq::PQ_HYBRID_ALG);
        assert_eq!(vm.list_vault_containers().unwrap().len(), 1);

        let restored_doc = tmp.join("restored_bizalmas.txt");
        let opened = vm
            .open_vault_container_to_path(&meta.id, &restored_doc)
            .unwrap();
        assert!(opened.blake3_verified);
        assert_eq!(
            fs::read(&restored_doc).unwrap(),
            b"NDA contract & financial ledger 2026"
        );

        assert!(vm.delete_vault_container(&meta.id).unwrap());
        assert!(vm.list_vault_containers().unwrap().is_empty());

        // Auto-lock expiration test
        vm.set_auto_lock_minutes(1).unwrap();
        assert!(vm.is_unlocked());
        vm.expire_idle_for_test(90_000);
        assert!(!vm.is_unlocked());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn asset_safety_321_report_computes_scores_and_locations() {
        let tmp = std::env::temp_dir().join(format!("filepass2_safety_321_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let vault_dir = tmp.join("vault");
        let v1 = tmp.join("v1");
        let v2 = tmp.join("v2");
        let v3 = tmp.join("v3_cloud");
        fs::create_dir_all(&v1).unwrap();
        fs::create_dir_all(&v2).unwrap();
        fs::create_dir_all(&v3).unwrap();

        fs::write(v1.join("only_once.bin"), b"unique single copy data").unwrap();
        fs::write(v1.join("two_copies.bin"), b"dual copy data").unwrap();
        fs::write(v2.join("two_copies.bin"), b"dual copy data").unwrap();
        fs::write(v1.join("safe_three.bin"), b"safely replicated everywhere 321").unwrap();
        fs::write(v2.join("safe_three.bin"), b"safely replicated everywhere 321").unwrap();
        fs::write(v3.join("safe_three.bin"), b"safely replicated everywhere 321").unwrap();

        let vm = VaultManager::open(vault_dir).unwrap();
        vm.scan_local_path(&v1, Some("Primary".into()), false).unwrap();
        vm.scan_local_path(&v2, Some("Backup SSD".into()), false).unwrap();
        vm.scan_local_path(&v3, Some("SkillPass Cloud".into()), true).unwrap();

        let red_report = vm.asset_safety_report(Some("red"), 50).unwrap();
        assert_eq!(red_report.red_files, 1);
        assert_eq!(red_report.yellow_files, 1);
        assert_eq!(red_report.green_files, 1);
        assert_eq!(red_report.unique_content_hashes, 3);
        assert!(red_report.rule_2_media_ok);
        assert!(red_report.rule_1_offsite_ok);
        assert!(red_report.overall_score >= 60);
        assert_eq!(red_report.items.len(), 1);
        assert_eq!(red_report.items[0].name, "only_once.bin");
        assert_eq!(red_report.items[0].redundancy, "red_1_copy");

        let green_report = vm.asset_safety_report(Some("green"), 50).unwrap();
        assert_eq!(green_report.items.len(), 1);
        assert_eq!(green_report.items[0].name, "safe_three.bin");
        assert!(green_report.items[0].has_offsite);
        assert_eq!(green_report.items[0].locations.len(), 3);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn connect_secret_works_locked_and_unlocked() {
        let tmp = std::env::temp_dir().join(format!("filepass2_conn_sec_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();

        // Vault locked/uninitialized -> uses device_sealed fallback seamlessly
        assert!(!vm.is_unlocked());
        let (dev_id, dev_mode) = vm.put_connect_secret("connect:telegram:t1", "123456:ABC-DEF").unwrap();
        assert_eq!(dev_mode, "device_sealed");
        assert!(dev_id.starts_with("devseal:"));
        assert_eq!(vm.get_connect_secret_plaintext(&dev_id).unwrap(), "123456:ABC-DEF");
        assert!(vm.delete_connect_secret(&dev_id).unwrap());

        // Vault unlocked -> uses pq_vault
        vm.init("StrongMasterPassphrase!2026").unwrap();
        let (pq_id, pq_mode) = vm.put_connect_secret("connect:telegram:t2", "999999:XYZ-PQ").unwrap();
        assert_eq!(pq_mode, "pq_vault");
        assert!(!pq_id.starts_with("devseal:"));
        assert_eq!(vm.get_connect_secret_plaintext(&pq_id).unwrap(), "999999:XYZ-PQ");
        assert!(vm.delete_connect_secret(&pq_id).unwrap());

        // SignPass credentials & certificate keys work via put_module_secret
        let (sp_id, sp_mode) = vm.put_module_secret("signpass_credential", "signpass:adobe:p1", "oauth_token_abc").unwrap();
        assert_eq!(sp_mode, "pq_vault");
        assert_eq!(vm.get_module_secret_plaintext(&sp_id).unwrap(), "oauth_token_abc");
        let (cert_id, _) = vm.put_module_secret("signpass_cert", "signpass:digital_id:c1", "pkcs8_b64").unwrap();
        assert_eq!(vm.get_module_secret_plaintext(&cert_id).unwrap(), "pkcs8_b64");
        assert!(vm.delete_module_secret(&sp_id).unwrap());
        assert!(vm.delete_module_secret(&cert_id).unwrap());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn enrich_local_entries_prefix_query_and_try_lock() {
        let tmp = std::env::temp_dir().join(format!("fp_enrich_fast_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&tmp).unwrap();
        let vm = VaultManager::open(tmp.join("vault")).unwrap();
        let mount = tmp.join("vol");
        let sub = mount.join("docs");
        fs::create_dir_all(&sub).unwrap();
        {
            let conn = vm.conn.lock().unwrap();
            let mp = mount.to_string_lossy().to_string();
            conn.execute(
                "INSERT INTO volumes (id, label, mount_path, fs_type, total_bytes, available_bytes, last_seen_ms, is_cloud) VALUES ('v1', 'Main', ?1, 'apfs', 1000, 500, 1, 0)",
                params![mp],
            ).unwrap();
            conn.execute(
                "INSERT INTO volumes (id, label, mount_path, fs_type, total_bytes, available_bytes, last_seen_ms, is_cloud) VALUES ('v2', 'Cloud', 'cloud://c1', 'cloud', 1000, 500, 1, 1)",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO entries (volume_id, rel_path, name, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2) VALUES ('v1', 'docs/a.pdf', 'a.pdf', 100, 1, 'hash_shared', 0, 'pdf', 1, 1)",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO entries (volume_id, rel_path, name, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2) VALUES ('v1', 'docs/sub/nested.pdf', 'nested.pdf', 100, 1, 'hash_nested', 0, 'pdf', 0, 0)",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO entries (volume_id, rel_path, name, size, modified_ms, blake3, is_dir, extension, has_ai_md, has_par2) VALUES ('v2', 'backup/a.pdf', 'a.pdf', 100, 1, 'hash_shared', 0, 'pdf', 0, 0)",
                [],
            ).unwrap();
        }
        let mut entries = vec![FileEntry {
            name: "a.pdf".to_string(),
            uri: "local:///a.pdf".to_string(),
            path: sub.join("a.pdf").to_string_lossy().to_string(),
            is_dir: false,
            is_archive: false,
            size: 100,
            modified_ms: 1,
            extension: "pdf".to_string(),
            readonly: false,
            blake3: None,
            badges: EntryBadges::default(),
        }];
        vm.enrich_local_entries(&sub, &mut entries);
        assert_eq!(entries[0].blake3.as_deref(), Some("hash_shared"));
        assert_eq!(entries[0].badges.copy_count, 2);
        assert!(entries[0].badges.has_cloud);
        assert!(entries[0].badges.has_ai_md);
        assert!(entries[0].badges.has_par2);

        // Non-blocking try_lock: while conn mutex is held by a background scan, enrich returns cleanly.
        let _held = vm.conn.lock().unwrap();
        let mut entries2 = vec![entries[0].clone()];
        entries2[0].blake3 = None;
        entries2[0].badges = EntryBadges::default();
        vm.enrich_local_entries(&sub, &mut entries2);
        assert!(entries2[0].blake3.is_none());
        drop(_held);

        let _ = fs::remove_dir_all(&tmp);
    }
}
