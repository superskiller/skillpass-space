//! Zero-Trust External Partner Grants (`filepass-sync::partners`).
//!
//! Allows sharing a strictly scoped folder with an external accountant, vendor,
//! or subcontractor via `sp-partner://` URI WITHOUT ever exposing the internal
//! organization `sync_key`. Supports Read-Only, Drop-Box (upload-only), and
//! Read-Write scopes, expiration timestamps, instant revocation, path-traversal
//! protection, and constant-time token hash verification.

use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::permissions::normalize_folder_key;
use crate::state::now_unix_ms;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PartnerAccessMode {
    #[default]
    ReadOnly,
    DropBox,
    ReadWrite,
}

impl PartnerAccessMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::DropBox => "drop_box",
            Self::ReadWrite => "read_write",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "read_only" | "ro" | "readonly" => Ok(Self::ReadOnly),
            "drop_box" | "dropbox" | "upload" | "write_only" => Ok(Self::DropBox),
            "read_write" | "rw" | "readwrite" => Ok(Self::ReadWrite),
            other => bail!("Érvénytelen partner jogosultsági mód: '{other}'"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PartnerGrant {
    pub id: String,
    pub partner_name: String,
    #[serde(default)]
    pub partner_org: String,
    #[serde(default)]
    pub partner_email: String,
    #[serde(default)]
    pub partner_node_id: Option<String>,
    #[serde(default)]
    pub partner_pq_key_id: Option<String>,
    pub shared_folder: String,
    pub access_mode: PartnerAccessMode,
    pub token_hash: String,
    #[serde(default)]
    pub talk_channel_id: String,
    #[serde(default)]
    pub expires_at_ms: u64,
    #[serde(default)]
    pub revoked: bool,
    pub created_at_ms: u64,
    #[serde(default)]
    pub last_access_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PartnerIncomingTunnel {
    pub id: String,
    pub grant_id: String,
    pub host_node_id: String,
    pub host_label: String,
    #[serde(default)]
    pub addrs: Vec<String>,
    pub shared_folder: String,
    pub access_mode: PartnerAccessMode,
    pub token: String,
    #[serde(default)]
    pub expires_at_ms: u64,
    pub joined_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PartnerStateFile {
    #[serde(default)]
    pub grants: Vec<PartnerGrant>,
    #[serde(default)]
    pub incoming: Vec<PartnerIncomingTunnel>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PartnerInviteParsed {
    pub host_node_id: String,
    pub addrs: Vec<String>,
    pub grant_id: String,
    pub token: String,
    pub shared_folder: String,
    pub access_mode: PartnerAccessMode,
    pub host_label: String,
    pub expires_at_ms: u64,
}

pub fn partner_state_path(base_dir: &Path) -> PathBuf {
    base_dir.join("partners.json")
}

pub fn load_partner_state(base_dir: &Path) -> PartnerStateFile {
    let path = partner_state_path(base_dir);
    let Ok(raw) = fs::read_to_string(path) else {
        return PartnerStateFile::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_partner_state(base_dir: &Path, st: &PartnerStateFile) -> Result<()> {
    fs::create_dir_all(base_dir)?;
    let path = partner_state_path(base_dir);
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(st)?)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn hash_partner_token(raw_token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"skillpass-partner/v1/token|");
    hasher.update(raw_token.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn verify_token_constant_time(expected_hash_hex: &str, raw_token: &str) -> bool {
    let actual_hex = hash_partner_token(raw_token);
    let Ok(exp_bytes) = hex::decode(expected_hash_hex.trim()) else {
        return false;
    };
    let Ok(act_bytes) = hex::decode(&actual_hex) else {
        return false;
    };
    if exp_bytes.len() != act_bytes.len() || exp_bytes.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in exp_bytes.iter().zip(act_bytes.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

#[allow(clippy::too_many_arguments)]
pub fn create_partner_grant(
    partner_name: &str,
    partner_org: &str,
    partner_email: &str,
    partner_node_id: Option<String>,
    partner_pq_key_id: Option<String>,
    shared_folder: &str,
    access_mode: PartnerAccessMode,
    ttl_days: u64,
    talk_channel_id: String,
) -> Result<(PartnerGrant, String)> {
    let clean_name = partner_name.trim();
    if clean_name.is_empty() {
        bail!("Partner neve kötelező.");
    }
    let clean_folder = normalize_folder_key(shared_folder);
    if clean_folder.is_empty() || clean_folder.contains("..") {
        bail!("Érvényes megosztott mappa megadása kötelező.");
    }
    if let Some(ref nid) = partner_node_id
        && !nid.trim().is_empty()
    {
        nid.trim()
            .parse::<iroh::EndpointId>()
            .map_err(|e| anyhow::anyhow!("Érvénytelen partner Node ID: {e}"))?;
    }

    let mut id_bytes = [0u8; 8];
    let mut tok_bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut id_bytes);
    rand::rng().fill_bytes(&mut tok_bytes);
    let id = format!("prt_{}", hex::encode(id_bytes));
    let raw_token = format!("spt_{}", hex::encode(tok_bytes));
    let token_hash = hash_partner_token(&raw_token);
    let now = now_unix_ms();
    let expires_at_ms = if ttl_days == 0 {
        0
    } else {
        now.saturating_add(ttl_days.saturating_mul(86_400_000))
    };

    Ok((
        PartnerGrant {
            id,
            partner_name: clean_name.to_string(),
            partner_org: partner_org.trim().to_string(),
            partner_email: partner_email.trim().to_string(),
            partner_node_id: partner_node_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            partner_pq_key_id: partner_pq_key_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            shared_folder: clean_folder,
            access_mode,
            token_hash,
            talk_channel_id,
            expires_at_ms,
            revoked: false,
            created_at_ms: now,
            last_access_ms: None,
        },
        raw_token,
    ))
}

/// Formats a zero-trust `sp-partner://` URI containing NO internal `sync_key`.
pub fn format_sp_partner_uri(
    host_node_id: &str,
    addrs: &[SocketAddr],
    grant: &PartnerGrant,
    raw_token: &str,
    host_label: &str,
) -> String {
    let addr_list: Vec<String> = addrs.iter().map(ToString::to_string).collect();
    let qp = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("gid", &grant.id)
        .append_pair("tok", raw_token)
        .append_pair("dir", &grant.shared_folder)
        .append_pair("mode", grant.access_mode.as_str())
        .append_pair("label", host_label.trim())
        .append_pair("exp", &grant.expires_at_ms.to_string())
        .finish();
    format!("sp-partner://{}@{}?{qp}", host_node_id.trim(), addr_list.join(","))
}

pub fn parse_sp_partner_uri(raw: &str) -> Result<PartnerInviteParsed> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("sp-partner://")
        .context("Partner meghívó URI-nak `sp-partner://` előtaggal kell kezdődnie")?;
    let (auth_part, query_part) = rest.split_once('?').unwrap_or((rest, ""));
    let (node_part, addrs_part) = auth_part.split_once('@').unwrap_or((auth_part, ""));
    let host_node_id = node_part.trim().to_string();
    if host_node_id.is_empty() {
        bail!("Hiányzó host node_id az sp-partner:// URI-ból");
    }
    host_node_id
        .parse::<iroh::EndpointId>()
        .map_err(|e| anyhow::anyhow!("Érvénytelen Iroh host node_id: {e}"))?;

    let mut addrs = Vec::new();
    for item in addrs_part.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(sock) = item.parse::<SocketAddr>() {
            addrs.push(sock.to_string());
        } else {
            bail!("Érvénytelen partner végpont cím '{item}'");
        }
    }

    let mut grant_id = String::new();
    let mut token = String::new();
    let mut shared_folder = String::new();
    let mut mode = PartnerAccessMode::ReadOnly;
    let mut host_label = String::new();
    let mut expires_at_ms = 0u64;

    for (k, v) in url::form_urlencoded::parse(query_part.as_bytes()) {
        match k.as_ref() {
            "gid" => grant_id = v.into_owned(),
            "tok" => token = v.into_owned(),
            "dir" => shared_folder = normalize_folder_key(&v),
            "mode" => mode = PartnerAccessMode::parse(&v)?,
            "label" => host_label = v.into_owned(),
            "exp" => expires_at_ms = v.parse::<u64>().unwrap_or(0),
            _ => {}
        }
    }
    if grant_id.is_empty() || token.is_empty() || shared_folder.is_empty() {
        bail!("Hiányos partner meghívó paraméterek (gid/tok/dir szükséges)");
    }
    if shared_folder.contains("..") {
        bail!("Érvénytelen mappa-útvonal az sp-partner:// URI-ban");
    }
    if host_label.trim().is_empty() {
        let short: String = host_node_id.chars().take(8).collect();
        host_label = format!("Partner Host {short}");
    }

    Ok(PartnerInviteParsed {
        host_node_id,
        addrs,
        grant_id,
        token,
        shared_folder,
        access_mode: mode,
        host_label,
        expires_at_ms,
    })
}

pub fn verify_partner_access(
    grant: &PartnerGrant,
    raw_token: &str,
    rel_path: &str,
    is_write: bool,
    now_ms: u64,
) -> Result<()> {
    if grant.revoked {
        bail!("Partner hozzáférés visszavonva ({})", grant.id);
    }
    if grant.expires_at_ms > 0 && now_ms > grant.expires_at_ms {
        bail!("Partner meghívó lejárt ({})", grant.id);
    }
    if !verify_token_constant_time(&grant.token_hash, raw_token) {
        bail!("Érvénytelen partner hozzáférési token");
    }
    if rel_path.contains("..") || rel_path.trim_start().starts_with('/') {
        bail!("Útvonal-átlépés tiltva partner hozzáférésnél");
    }
    let norm_path = normalize_folder_key(rel_path);
    let prefix = normalize_folder_key(&grant.shared_folder);
    let inside_scope = norm_path == prefix || norm_path.starts_with(&format!("{prefix}/"));
    if !inside_scope {
        bail!("A kért fájl kívül esik a partner megosztott mappáján ({prefix})");
    }
    match (grant.access_mode, is_write) {
        (PartnerAccessMode::ReadOnly, true) => {
            bail!("Csak olvasási jogosultság: írás nem engedélyezett")
        }
        (PartnerAccessMode::DropBox, false) => {
            bail!("Beadó-doboz (Drop-Box): listázás/olvasás nem engedélyezett külső partnernek")
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partner_grant_uri_roundtrip_scope_and_revocation() {
        let host_id = crate::remote::generate_ephemeral_node_id();
        let sock: SocketAddr = "192.168.1.3:48201".parse().unwrap();
        let (mut grant, raw_tok) = create_partner_grant(
            "Dr. Kovács Könyvelés",
            "Kovács Adótanácsadó Kft.",
            "iroda@kovacskonyveles.hu",
            None,
            None,
            "Penzugy/2026_Q4",
            PartnerAccessMode::DropBox,
            30,
            "ch_partner_1".into(),
        )
        .unwrap();

        let uri = format_sp_partner_uri(&host_id, &[sock], &grant, &raw_tok, "Céges Mac Studio");
        assert!(uri.starts_with("sp-partner://"));
        assert!(!uri.contains("FILEPASS_KEY"));

        let parsed = parse_sp_partner_uri(&uri).unwrap();
        assert_eq!(parsed.host_node_id, host_id);
        assert_eq!(parsed.shared_folder, "Penzugy/2026_Q4");
        assert_eq!(parsed.access_mode, PartnerAccessMode::DropBox);

        let now = grant.created_at_ms + 1000;
        // Drop-Box allows upload inside scope
        assert!(verify_partner_access(&grant, &raw_tok, "Penzugy/2026_Q4/szamla.pdf", true, now).is_ok());
        // Drop-Box blocks reading
        assert!(verify_partner_access(&grant, &raw_tok, "Penzugy/2026_Q4/szamla.pdf", false, now).is_err());
        // Outside folder blocked
        assert!(verify_partner_access(&grant, &raw_tok, "HR/bérlista.xlsx", true, now).is_err());
        // Path traversal blocked
        assert!(verify_partner_access(&grant, &raw_tok, "Penzugy/2026_Q4/../../secret.txt", true, now).is_err());
        // Bad token blocked
        assert!(verify_partner_access(&grant, "wrong-token", "Penzugy/2026_Q4/szamla.pdf", true, now).is_err());
        // Revocation blocks immediately
        grant.revoked = true;
        assert!(verify_partner_access(&grant, &raw_tok, "Penzugy/2026_Q4/szamla.pdf", true, now).is_err());
    }
}
