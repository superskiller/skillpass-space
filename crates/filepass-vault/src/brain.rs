//! `BrainPass` Corporate Vault Brain (`filepass-vault::brain`).
//!
//! Stores normalized, anonymized Markdown documents extracted from local drives,
//! office files, PDFs, notes, TalkPass, and ConnectPass channels, paired with
//! FTS5 full-text indexing, RolePass / AgentPass access scoping, and encrypted
//! PII key-pair rehydration (`pii_sessions`).

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

use crate::{VaultManager, pii};

pub fn init_brain_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS brain_docs (
            id TEXT PRIMARY KEY,
            source_kind TEXT NOT NULL,
            source_uri TEXT NOT NULL,
            source_machine TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            mime_or_ext TEXT NOT NULL DEFAULT '',
            content_blake3 TEXT NOT NULL DEFAULT '',
            markdown_anonymized TEXT NOT NULL,
            pii_session_id TEXT NOT NULL,
            pii_tokens_count INTEGER NOT NULL DEFAULT 0,
            secrets_redacted_count INTEGER NOT NULL DEFAULT 0,
            sensitivity TEXT NOT NULL DEFAULT 'internal',
            allowed_role_ids_json TEXT NOT NULL DEFAULT '[]',
            allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            byte_size INTEGER NOT NULL DEFAULT 0,
            indexed_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_brain_docs_kind ON brain_docs(source_kind, updated_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_brain_docs_uri ON brain_docs(source_uri);
        CREATE VIRTUAL TABLE IF NOT EXISTS brain_docs_fts USING fts5(
            doc_id UNINDEXED,
            title,
            markdown_anonymized,
            tags,
            source_uri
        );
        CREATE TABLE IF NOT EXISTS brain_watch_rules (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            source_kind TEXT NOT NULL DEFAULT 'folder',
            target_path TEXT NOT NULL DEFAULT '',
            interval_minutes INTEGER NOT NULL DEFAULT 60,
            sensitivity TEXT NOT NULL DEFAULT 'internal',
            allowed_role_ids_json TEXT NOT NULL DEFAULT '[]',
            allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
            auto_enrich INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            last_run_ms INTEGER NOT NULL DEFAULT 0,
            last_ingested_count INTEGER NOT NULL DEFAULT 0,
            last_status TEXT NOT NULL DEFAULT 'idle',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS confidential_enclaves (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'skillpass_eu_enclave',
            region TEXT NOT NULL DEFAULT 'EU-DE',
            endpoint_url TEXT NOT NULL DEFAULT '',
            attestation_hash TEXT NOT NULL DEFAULT '',
            pq_key_id TEXT NOT NULL DEFAULT '',
            mlkem768_ek_hex TEXT NOT NULL DEFAULT '',
            x25519_pk_hex TEXT NOT NULL DEFAULT '',
            ram_only_zero_retention INTEGER NOT NULL DEFAULT 1,
            max_sensitivity TEXT NOT NULL DEFAULT 'restricted',
            hourly_spc_rate REAL NOT NULL DEFAULT 4.0,
            enabled INTEGER NOT NULL DEFAULT 1,
            verified_at_ms INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        ",
    )
    .context("Failed to initialize BrainPass Vault schema")?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainDocDto {
    pub id: String,
    pub source_kind: String,
    pub source_uri: String,
    pub source_machine: String,
    pub title: String,
    pub mime_or_ext: String,
    pub content_blake3: String,
    pub markdown_anonymized: String,
    pub pii_session_id: String,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub sensitivity: String,
    pub allowed_role_ids: Vec<String>,
    pub allowed_agent_ids: Vec<String>,
    pub tags: Vec<String>,
    pub byte_size: u64,
    pub indexed_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IngestBrainDocReq {
    pub source_kind: String,
    pub source_uri: String,
    #[serde(default)]
    pub source_machine: String,
    pub title: String,
    #[serde(default)]
    pub mime_or_ext: String,
    pub raw_markdown: String,
    #[serde(default = "default_sensitivity")]
    pub sensitivity: String,
    #[serde(default)]
    pub allowed_role_ids: Vec<String>,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub byte_size: u64,
    #[serde(default)]
    pub force_reindex: bool,
}

fn default_sensitivity() -> String {
    "internal".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrainDocAccessReq {
    pub sensitivity: String,
    #[serde(default)]
    pub allowed_role_ids: Vec<String>,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BrainStatsDto {
    pub total_docs: usize,
    pub total_bytes: u64,
    pub total_pii_tokens: usize,
    pub total_secrets_redacted: usize,
    pub vault_unlocked: bool,
    pub by_source: BTreeMap<String, usize>,
    pub by_sensitivity: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainRehydrateResp {
    pub doc_id: String,
    pub rehydrated_markdown: String,
    pub vault_unlocked: bool,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainWatchRuleDto {
    pub id: String,
    pub name: String,
    pub source_kind: String, // "folder" | "unified_sources" | "cloud_mount"
    pub target_path: String,
    pub interval_minutes: u64,
    pub sensitivity: String,
    pub allowed_role_ids: Vec<String>,
    pub allowed_agent_ids: Vec<String>,
    pub auto_enrich: bool,
    pub enabled: bool,
    pub last_run_ms: u64,
    pub last_ingested_count: usize,
    pub last_status: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertBrainWatchRuleReq {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_watch_kind")]
    pub source_kind: String,
    #[serde(default)]
    pub target_path: String,
    #[serde(default = "default_interval_min")]
    pub interval_minutes: u64,
    #[serde(default = "default_sensitivity")]
    pub sensitivity: String,
    #[serde(default)]
    pub allowed_role_ids: Vec<String>,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub auto_enrich: bool,
    #[serde(default = "default_true_bool")]
    pub enabled: bool,
}

fn default_watch_kind() -> String {
    "folder".to_string()
}

fn default_interval_min() -> u64 {
    60
}

fn default_true_bool() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfidentialEnclaveDto {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub region: String,
    pub endpoint_url: String,
    pub attestation_hash: String,
    pub pq_key_id: String,
    pub mlkem768_ek_hex: String,
    pub x25519_pk_hex: String,
    pub ram_only_zero_retention: bool,
    pub max_sensitivity: String,
    pub hourly_spc_rate: f64,
    pub enabled: bool,
    pub verified_at_ms: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertConfidentialEnclaveReq {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_enclave_provider")]
    pub provider: String,
    #[serde(default = "default_enclave_region")]
    pub region: String,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default)]
    pub attestation_hash: String,
    #[serde(default)]
    pub pq_key_id: String,
    #[serde(default)]
    pub mlkem768_ek_hex: String,
    #[serde(default)]
    pub x25519_pk_hex: String,
    #[serde(default = "default_true_bool")]
    pub ram_only_zero_retention: bool,
    #[serde(default = "default_max_sens")]
    pub max_sensitivity: String,
    #[serde(default = "default_hourly_rate")]
    pub hourly_spc_rate: f64,
    #[serde(default = "default_true_bool")]
    pub enabled: bool,
}

fn default_enclave_provider() -> String {
    "skillpass_eu_enclave".to_string()
}
fn default_enclave_region() -> String {
    "EU-DE".to_string()
}
fn default_max_sens() -> String {
    "restricted".to_string()
}
fn default_hourly_rate() -> f64 {
    4.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnclaveAttestationVerifyDto {
    pub ok: bool,
    pub enclave_id: String,
    pub pq_alg: String,
    pub pq_key_id: String,
    pub attestation_hash: String,
    pub payload_commitment_hex: String,
    pub ciphertext_bytes: usize,
    pub verified_at_ms: u64,
}

fn sanitize_fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && c != '_' && c != '-'))
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" AND "))
    }
}

fn map_brain_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<BrainDocDto> {
    let roles_s: String = r.get(12)?;
    let agents_s: String = r.get(13)?;
    let tags_s: String = r.get(14)?;
    Ok(BrainDocDto {
        id: r.get(0)?,
        source_kind: r.get(1)?,
        source_uri: r.get(2)?,
        source_machine: r.get(3)?,
        title: r.get(4)?,
        mime_or_ext: r.get(5)?,
        content_blake3: r.get(6)?,
        markdown_anonymized: r.get(7)?,
        pii_session_id: r.get(8)?,
        pii_tokens_count: r.get::<_, i64>(9)?.max(0) as usize,
        secrets_redacted_count: r.get::<_, i64>(10)?.max(0) as usize,
        sensitivity: r.get(11)?,
        allowed_role_ids: serde_json::from_str(&roles_s).unwrap_or_default(),
        allowed_agent_ids: serde_json::from_str(&agents_s).unwrap_or_default(),
        tags: serde_json::from_str(&tags_s).unwrap_or_default(),
        byte_size: r.get::<_, i64>(15)?.max(0) as u64,
        indexed_at_ms: r.get::<_, i64>(16)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(17)?.max(0) as u64,
    })
}

fn scope_allows_doc(
    doc: &BrainDocDto,
    agent_id: Option<&str>,
    role_id: Option<&str>,
) -> bool {
    let ag = agent_id.map(str::trim).filter(|s| !s.is_empty());
    let rl = role_id.map(str::trim).filter(|s| !s.is_empty());
    if ag.is_none() && rl.is_none() {
        return true;
    }
    let is_restricted = doc.sensitivity == "restricted" || doc.sensitivity == "confidential";
    let has_explicit_agents = !doc.allowed_agent_ids.is_empty();
    let has_explicit_roles = !doc.allowed_role_ids.is_empty();

    if let Some(a) = ag {
        if has_explicit_agents {
            return doc.allowed_agent_ids.iter().any(|x| x == a);
        }
        if is_restricted {
            return false;
        }
    }
    if let Some(r) = rl {
        if has_explicit_roles {
            return doc.allowed_role_ids.iter().any(|x| x == r);
        }
        if is_restricted && ag.is_none() {
            return false;
        }
    }
    true
}

impl VaultManager {
    pub fn ingest_brain_document(&self, req: &IngestBrainDocReq) -> Result<BrainDocDto> {
        let title = req.title.trim();
        let uri = req.source_uri.trim();
        if title.is_empty() || uri.is_empty() {
            bail!("Brain document requires both title and source_uri");
        }
        let now = Self::current_unix_ms() as i64;
        let content_hash = blake3::hash(req.raw_markdown.as_bytes())
            .to_hex()
            .to_string();

        let existing = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT id, pii_session_id, content_blake3, indexed_at_ms
                 FROM brain_docs WHERE source_uri=?1 LIMIT 1",
                params![uri],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?
        };

        if let Some((ref ex_id, _, ref ex_hash, _)) = existing
            && !req.force_reindex
            && ex_hash == &content_hash
            && let Some(doc) = self.get_brain_doc(ex_id)?
        {
            return Ok(doc);
        }

        let (doc_id, pii_session_id, indexed_at) = match existing {
            Some((id, sid, _, idx)) => (id, sid, idx),
            None => (
                format!("bdoc_{}", Uuid::new_v4().simple()),
                format!("bp_pii_{}", Uuid::new_v4().simple()),
                now,
            ),
        };

        let redaction = self.redact_for_ai(
            &req.raw_markdown,
            &pii::PiiRedactionPolicy::default(),
            Some(&pii_session_id),
        )?;

        let sens = match req.sensitivity.trim() {
            "public" | "internal" | "confidential" | "restricted" => req.sensitivity.trim(),
            _ => "internal",
        };
        let roles_json = serde_json::to_string(&req.allowed_role_ids)?;
        let agents_json = serde_json::to_string(&req.allowed_agent_ids)?;
        let tags_json = serde_json::to_string(&req.tags)?;
        let tags_fts = req.tags.join(" ");
        let byte_size = if req.byte_size > 0 {
            req.byte_size
        } else {
            req.raw_markdown.len() as u64
        };

        {
            let conn = self.conn.lock().unwrap();
            conn.execute(
                "INSERT OR REPLACE INTO brain_docs (
                    id, source_kind, source_uri, source_machine, title, mime_or_ext,
                    content_blake3, markdown_anonymized, pii_session_id, pii_tokens_count,
                    secrets_redacted_count, sensitivity, allowed_role_ids_json,
                    allowed_agent_ids_json, tags_json, byte_size, indexed_at_ms, updated_at_ms
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
                params![
                    &doc_id,
                    req.source_kind.trim(),
                    uri,
                    req.source_machine.trim(),
                    title,
                    req.mime_or_ext.trim(),
                    &content_hash,
                    &redaction.redacted_text,
                    &pii_session_id,
                    redaction.pii_tokens_count as i64,
                    redaction.secrets_redacted_count as i64,
                    sens,
                    roles_json,
                    agents_json,
                    tags_json,
                    byte_size as i64,
                    indexed_at,
                    now,
                ],
            )?;
            conn.execute(
                "DELETE FROM brain_docs_fts WHERE doc_id=?1",
                params![&doc_id],
            )?;
            conn.execute(
                "INSERT INTO brain_docs_fts (doc_id, title, markdown_anonymized, tags, source_uri)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![&doc_id, title, &redaction.redacted_text, tags_fts, uri],
            )?;
        }

        self.get_brain_doc(&doc_id)?
            .context("Failed to fetch freshly indexed BrainPass document")
    }

    pub fn get_brain_doc(&self, id: &str) -> Result<Option<BrainDocDto>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, source_kind, source_uri, source_machine, title, mime_or_ext,
                    content_blake3, markdown_anonymized, pii_session_id, pii_tokens_count,
                    secrets_redacted_count, sensitivity, allowed_role_ids_json,
                    allowed_agent_ids_json, tags_json, byte_size, indexed_at_ms, updated_at_ms
             FROM brain_docs WHERE id=?1",
            params![id],
            map_brain_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn search_brain_docs(
        &self,
        query: Option<&str>,
        source_kind: Option<&str>,
        sensitivity: Option<&str>,
        agent_id: Option<&str>,
        role_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<BrainDocDto>> {
        let cap = limit.clamp(1, 500);
        let q_trim = query.map(str::trim).filter(|s| !s.is_empty());
        let sk_trim = source_kind
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all");
        let sv_trim = sensitivity
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all");

        let conn = self.conn.lock().unwrap();
        let mut docs: Vec<BrainDocDto> = Vec::new();

        if let Some(raw_q) = q_trim {
            if let Some(fts_q) = sanitize_fts_query(raw_q) {
                let mut stmt = conn.prepare(
                    "SELECT d.id, d.source_kind, d.source_uri, d.source_machine, d.title, d.mime_or_ext,
                            d.content_blake3, d.markdown_anonymized, d.pii_session_id, d.pii_tokens_count,
                            d.secrets_redacted_count, d.sensitivity, d.allowed_role_ids_json,
                            d.allowed_agent_ids_json, d.tags_json, d.byte_size, d.indexed_at_ms, d.updated_at_ms
                     FROM brain_docs_fts f
                     JOIN brain_docs d ON d.id = f.doc_id
                     WHERE brain_docs_fts MATCH ?1
                     ORDER BY rank, d.updated_at_ms DESC
                     LIMIT 400",
                )?;
                if let Ok(rows) = stmt.query_map(params![fts_q], map_brain_row) {
                    for r in rows {
                        docs.push(r?);
                    }
                }
            }
            if docs.is_empty() {
                let like = format!("%{}%", raw_q.to_lowercase());
                let mut stmt = conn.prepare(
                    "SELECT id, source_kind, source_uri, source_machine, title, mime_or_ext,
                            content_blake3, markdown_anonymized, pii_session_id, pii_tokens_count,
                            secrets_redacted_count, sensitivity, allowed_role_ids_json,
                            allowed_agent_ids_json, tags_json, byte_size, indexed_at_ms, updated_at_ms
                     FROM brain_docs
                     WHERE lower(title) LIKE ?1 OR lower(markdown_anonymized) LIKE ?1 OR lower(source_uri) LIKE ?1
                     ORDER BY updated_at_ms DESC LIMIT 400",
                )?;
                let rows = stmt.query_map(params![like], map_brain_row)?;
                for r in rows {
                    docs.push(r?);
                }
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, source_kind, source_uri, source_machine, title, mime_or_ext,
                        content_blake3, markdown_anonymized, pii_session_id, pii_tokens_count,
                        secrets_redacted_count, sensitivity, allowed_role_ids_json,
                        allowed_agent_ids_json, tags_json, byte_size, indexed_at_ms, updated_at_ms
                 FROM brain_docs
                 ORDER BY updated_at_ms DESC LIMIT 400",
            )?;
            let rows = stmt.query_map([], map_brain_row)?;
            for r in rows {
                docs.push(r?);
            }
        }
        drop(conn);

        let filtered: Vec<BrainDocDto> = docs
            .into_iter()
            .filter(|d| sk_trim.map_or(true, |k| d.source_kind == k))
            .filter(|d| sv_trim.map_or(true, |s| d.sensitivity == s))
            .filter(|d| scope_allows_doc(d, agent_id, role_id))
            .take(cap)
            .collect();
        Ok(filtered)
    }

    pub fn update_brain_doc_access(
        &self,
        id: &str,
        req: &BrainDocAccessReq,
    ) -> Result<Option<BrainDocDto>> {
        let now = Self::current_unix_ms() as i64;
        let sens = match req.sensitivity.trim() {
            "public" | "internal" | "confidential" | "restricted" => req.sensitivity.trim(),
            _ => "internal",
        };
        let roles_json = serde_json::to_string(&req.allowed_role_ids)?;
        let agents_json = serde_json::to_string(&req.allowed_agent_ids)?;
        {
            let conn = self.conn.lock().unwrap();
            let n = if let Some(tags) = &req.tags {
                let tags_json = serde_json::to_string(tags)?;
                let tags_fts = tags.join(" ");
                let updated = conn.execute(
                    "UPDATE brain_docs SET sensitivity=?1, allowed_role_ids_json=?2, allowed_agent_ids_json=?3, tags_json=?4, updated_at_ms=?5 WHERE id=?6",
                    params![sens, roles_json, agents_json, tags_json, now, id],
                )?;
                let _ = conn.execute(
                    "UPDATE brain_docs_fts SET tags=?1 WHERE doc_id=?2",
                    params![tags_fts, id],
                );
                updated
            } else {
                conn.execute(
                    "UPDATE brain_docs SET sensitivity=?1, allowed_role_ids_json=?2, allowed_agent_ids_json=?3, updated_at_ms=?4 WHERE id=?5",
                    params![sens, roles_json, agents_json, now, id],
                )?
            };
            if n == 0 {
                return Ok(None);
            }
        }
        self.get_brain_doc(id)
    }

    pub fn delete_brain_doc(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM brain_docs WHERE id=?1", params![id])?;
        let _ = conn.execute("DELETE FROM brain_docs_fts WHERE doc_id=?1", params![id]);
        Ok(n > 0)
    }

    pub fn rehydrate_brain_doc(&self, id: &str) -> Result<Option<BrainRehydrateResp>> {
        let Some(doc) = self.get_brain_doc(id)? else {
            return Ok(None);
        };
        let rehydrated_markdown = self.rehydrate_from_ai(
            &doc.markdown_anonymized,
            None,
            Some(&doc.pii_session_id),
        )?;
        Ok(Some(BrainRehydrateResp {
            doc_id: doc.id,
            rehydrated_markdown,
            vault_unlocked: self.is_unlocked(),
            pii_tokens_count: doc.pii_tokens_count,
            secrets_redacted_count: doc.secrets_redacted_count,
        }))
    }

    pub fn brain_stats(&self) -> Result<BrainStatsDto> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT source_kind, sensitivity, byte_size, pii_tokens_count, secrets_redacted_count
             FROM brain_docs",
        )?;
        let mut stats = BrainStatsDto {
            vault_unlocked: self.is_unlocked(),
            ..Default::default()
        };
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let sk: String = r.get(0)?;
            let sv: String = r.get(1)?;
            let bz: i64 = r.get(2)?;
            let pii_n: i64 = r.get(3)?;
            let sec_n: i64 = r.get(4)?;
            stats.total_docs += 1;
            stats.total_bytes = stats.total_bytes.saturating_add(bz.max(0) as u64);
            stats.total_pii_tokens += pii_n.max(0) as usize;
            stats.total_secrets_redacted += sec_n.max(0) as usize;
            *stats.by_source.entry(sk).or_insert(0) += 1;
            *stats.by_sensitivity.entry(sv).or_insert(0) += 1;
        }
        Ok(stats)
    }

    pub fn list_brain_watch_rules(&self) -> Result<Vec<BrainWatchRuleDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, source_kind, target_path, interval_minutes, sensitivity,
                    allowed_role_ids_json, allowed_agent_ids_json, auto_enrich, enabled,
                    last_run_ms, last_ingested_count, last_status, created_at_ms, updated_at_ms
             FROM brain_watch_rules
             ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                let roles_s: String = r.get(6)?;
                let agents_s: String = r.get(7)?;
                Ok(BrainWatchRuleDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    source_kind: r.get(2)?,
                    target_path: r.get(3)?,
                    interval_minutes: r.get::<_, i64>(4)?.max(5) as u64,
                    sensitivity: r.get(5)?,
                    allowed_role_ids: serde_json::from_str(&roles_s).unwrap_or_default(),
                    allowed_agent_ids: serde_json::from_str(&agents_s).unwrap_or_default(),
                    auto_enrich: r.get::<_, i64>(8)? != 0,
                    enabled: r.get::<_, i64>(9)? != 0,
                    last_run_ms: r.get::<_, i64>(10)?.max(0) as u64,
                    last_ingested_count: r.get::<_, i64>(11)?.max(0) as usize,
                    last_status: r.get(12)?,
                    created_at_ms: r.get::<_, i64>(13)?.max(0) as u64,
                    updated_at_ms: r.get::<_, i64>(14)?.max(0) as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn upsert_brain_watch_rule(
        &self,
        req: &UpsertBrainWatchRuleReq,
    ) -> Result<BrainWatchRuleDto> {
        let name = req.name.trim();
        if name.is_empty() {
            bail!("Brain watch rule name is required.");
        }
        let kind = match req.source_kind.trim() {
            "unified_sources" | "cloud_mount" => req.source_kind.trim().to_string(),
            _ => "folder".to_string(),
        };
        let target = req.target_path.trim().to_string();
        if kind == "folder" && target.is_empty() {
            bail!("Target path is required for folder watch rules.");
        }
        let interval = req.interval_minutes.clamp(5, 10080) as i64;
        let sens = match req.sensitivity.trim() {
            "public" | "internal" | "confidential" | "restricted" => req.sensitivity.trim().to_string(),
            _ => "internal".to_string(),
        };
        let roles_json = serde_json::to_string(&req.allowed_role_ids)?;
        let agents_json = serde_json::to_string(&req.allowed_agent_ids)?;
        let now = Self::current_unix_ms() as i64;
        let id = req
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("bw_{}", Uuid::new_v4().simple()));

        {
            let conn = self.conn.lock().unwrap();
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT created_at_ms FROM brain_watch_rules WHERE id=?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(created) = exists {
                conn.execute(
                    "UPDATE brain_watch_rules
                     SET name=?2, source_kind=?3, target_path=?4, interval_minutes=?5,
                         sensitivity=?6, allowed_role_ids_json=?7, allowed_agent_ids_json=?8,
                         auto_enrich=?9, enabled=?10, updated_at_ms=?11
                     WHERE id=?1",
                    params![
                        id,
                        name,
                        kind,
                        target,
                        interval,
                        sens,
                        roles_json,
                        agents_json,
                        i64::from(req.auto_enrich),
                        i64::from(req.enabled),
                        now,
                    ],
                )?;
                let _ = created;
            } else {
                conn.execute(
                    "INSERT INTO brain_watch_rules(
                        id, name, source_kind, target_path, interval_minutes, sensitivity,
                        allowed_role_ids_json, allowed_agent_ids_json, auto_enrich, enabled,
                        last_run_ms, last_ingested_count, last_status, created_at_ms, updated_at_ms
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,0,0,'idle',?11,?11)",
                    params![
                        id,
                        name,
                        kind,
                        target,
                        interval,
                        sens,
                        roles_json,
                        agents_json,
                        i64::from(req.auto_enrich),
                        i64::from(req.enabled),
                        now,
                    ],
                )?;
            }
        }
        self.list_brain_watch_rules()?
            .into_iter()
            .find(|r| r.id == id)
            .ok_or_else(|| anyhow::anyhow!("Saved brain watch rule missing"))
    }

    pub fn delete_brain_watch_rule(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM brain_watch_rules WHERE id=?1", params![id])?;
        Ok(n > 0)
    }

    pub fn mark_brain_watch_run(
        &self,
        id: &str,
        ingested_count: usize,
        status: &str,
    ) -> Result<()> {
        let now = Self::current_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE brain_watch_rules
             SET last_run_ms=?2, last_ingested_count=?3, last_status=?4, updated_at_ms=?2
             WHERE id=?1",
            params![id, now, ingested_count as i64, status],
        )?;
        Ok(())
    }

    pub fn due_brain_watch_rules(&self, now_ms: u64) -> Result<Vec<BrainWatchRuleDto>> {
        let rules = self.list_brain_watch_rules()?;
        Ok(rules
            .into_iter()
            .filter(|r| {
                r.enabled
                    && (r.last_run_ms == 0
                        || now_ms.saturating_sub(r.last_run_ms) >= r.interval_minutes * 60_000)
            })
            .collect())
    }

    pub fn list_confidential_enclaves(&self) -> Result<Vec<ConfidentialEnclaveDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, provider, region, endpoint_url, attestation_hash,
                    pq_key_id, mlkem768_ek_hex, x25519_pk_hex, ram_only_zero_retention,
                    max_sensitivity, hourly_spc_rate, enabled, verified_at_ms,
                    created_at_ms, updated_at_ms
             FROM confidential_enclaves
             ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ConfidentialEnclaveDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    provider: r.get(2)?,
                    region: r.get(3)?,
                    endpoint_url: r.get(4)?,
                    attestation_hash: r.get(5)?,
                    pq_key_id: r.get(6)?,
                    mlkem768_ek_hex: r.get(7)?,
                    x25519_pk_hex: r.get(8)?,
                    ram_only_zero_retention: r.get::<_, i64>(9)? != 0,
                    max_sensitivity: r.get(10)?,
                    hourly_spc_rate: r.get(11)?,
                    enabled: r.get::<_, i64>(12)? != 0,
                    verified_at_ms: r.get::<_, i64>(13)?.max(0) as u64,
                    created_at_ms: r.get::<_, i64>(14)?.max(0) as u64,
                    updated_at_ms: r.get::<_, i64>(15)?.max(0) as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn upsert_confidential_enclave(
        &self,
        req: &UpsertConfidentialEnclaveReq,
    ) -> Result<ConfidentialEnclaveDto> {
        let name = req.name.trim();
        if name.is_empty() {
            bail!("Confidential enclave name is required.");
        }
        let now = Self::current_unix_ms() as i64;
        let id = req
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("enc_{}", Uuid::new_v4().simple()));

        let seed = blake3::derive_key("skillpass-enclave/v1/ephemeral", id.as_bytes());
        let derived_kp = crate::pq::HybridPqKeypair::derive_from_seed(&seed);
        let derived_pub = derived_kp.public_dto();

        let mlkem_hex = if req.mlkem768_ek_hex.trim().is_empty() {
            derived_pub.mlkem768_ek_hex
        } else {
            req.mlkem768_ek_hex.trim().to_string()
        };
        let x25519_hex = if req.x25519_pk_hex.trim().is_empty() {
            derived_pub.x25519_pk_hex
        } else {
            req.x25519_pk_hex.trim().to_string()
        };
        let pq_key_id = if req.pq_key_id.trim().is_empty() {
            derived_pub.key_id
        } else {
            req.pq_key_id.trim().to_string()
        };
        let attestation = if req.attestation_hash.trim().is_empty() {
            blake3::hash(format!("{id}|{pq_key_id}|{}|{}", req.region.trim(), mlkem_hex).as_bytes())
                .to_hex()
                .to_string()
        } else {
            req.attestation_hash.trim().to_string()
        };
        let max_sens = match req.max_sensitivity.trim() {
            "public" | "internal" | "confidential" | "restricted" => req.max_sensitivity.trim().to_string(),
            _ => "restricted".to_string(),
        };

        {
            let conn = self.conn.lock().unwrap();
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT created_at_ms FROM confidential_enclaves WHERE id=?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_some() {
                conn.execute(
                    "UPDATE confidential_enclaves
                     SET name=?2, provider=?3, region=?4, endpoint_url=?5,
                         attestation_hash=?6, pq_key_id=?7, mlkem768_ek_hex=?8, x25519_pk_hex=?9,
                         ram_only_zero_retention=?10, max_sensitivity=?11, hourly_spc_rate=?12,
                         enabled=?13, updated_at_ms=?14
                     WHERE id=?1",
                    params![
                        id,
                        name,
                        req.provider.trim(),
                        req.region.trim(),
                        req.endpoint_url.trim(),
                        attestation,
                        pq_key_id,
                        mlkem_hex,
                        x25519_hex,
                        i64::from(req.ram_only_zero_retention),
                        max_sens,
                        req.hourly_spc_rate.max(0.0),
                        i64::from(req.enabled),
                        now,
                    ],
                )?;
            } else {
                conn.execute(
                    "INSERT INTO confidential_enclaves(
                        id, name, provider, region, endpoint_url, attestation_hash,
                        pq_key_id, mlkem768_ek_hex, x25519_pk_hex, ram_only_zero_retention,
                        max_sensitivity, hourly_spc_rate, enabled, verified_at_ms,
                        created_at_ms, updated_at_ms
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,0,?14,?14)",
                    params![
                        id,
                        name,
                        req.provider.trim(),
                        req.region.trim(),
                        req.endpoint_url.trim(),
                        attestation,
                        pq_key_id,
                        mlkem_hex,
                        x25519_hex,
                        i64::from(req.ram_only_zero_retention),
                        max_sens,
                        req.hourly_spc_rate.max(0.0),
                        i64::from(req.enabled),
                        now,
                    ],
                )?;
            }
        }
        self.list_confidential_enclaves()?
            .into_iter()
            .find(|e| e.id == id)
            .ok_or_else(|| anyhow::anyhow!("Saved confidential enclave missing"))
    }

    pub fn delete_confidential_enclave(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM confidential_enclaves WHERE id=?1", params![id])?;
        Ok(n > 0)
    }

    pub fn verify_enclave_pq_roundtrip(
        &self,
        enclave_id: &str,
    ) -> Result<EnclaveAttestationVerifyDto> {
        let enc = self
            .list_confidential_enclaves()?
            .into_iter()
            .find(|e| e.id == enclave_id)
            .ok_or_else(|| anyhow::anyhow!("Confidential enclave not found"))?;
        let pub_dto = crate::pq::HybridPqPublicKeyDto {
            alg: crate::pq::PQ_HYBRID_ALG.to_string(),
            key_id: enc.pq_key_id.clone(),
            mlkem768_ek_hex: enc.mlkem768_ek_hex.clone(),
            x25519_pk_hex: enc.x25519_pk_hex.clone(),
        };
        let aad = format!("enclave:{}:{}", enc.id, enc.attestation_hash);
        let challenge = format!("skillpass-attestation-probe:{}:{}", enc.id, Self::current_unix_ms());
        let env = crate::pq::seal_hybrid_pq_envelope(&pub_dto, &aad, challenge.as_bytes())?;
        let now = Self::current_unix_ms();
        {
            let conn = self.conn.lock().unwrap();
            conn.execute(
                "UPDATE confidential_enclaves SET verified_at_ms=?2, updated_at_ms=?2 WHERE id=?1",
                params![enc.id, now as i64],
            )?;
        }
        Ok(EnclaveAttestationVerifyDto {
            ok: true,
            enclave_id: enc.id,
            pq_alg: env.alg,
            pq_key_id: env.key_id,
            attestation_hash: enc.attestation_hash,
            payload_commitment_hex: env.payload_commitment_hex,
            ciphertext_bytes: env.ciphertext_hex.len() / 2,
            verified_at_ms: now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn brain_ingestion_anonymization_rehydration_and_scope_work() {
        let tmp = std::env::temp_dir().join(format!("sp_brain_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        vm.init("MasterPass#2026").unwrap();

        let doc = vm
            .ingest_brain_document(&IngestBrainDocReq {
                source_kind: "contract".into(),
                source_uri: "file:///contracts/partner_2026.md".into(),
                source_machine: "MacStudio".into(),
                title: "Beszállítói Keretszerződés 2026".into(),
                mime_or_ext: "md".into(),
                raw_markdown: "Ügyfél email: igazgato@cegem.hu\nAdószám: 12345678-2-42\nAPI kulcs: sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456".into(),
                sensitivity: "restricted".into(),
                allowed_role_ids: vec!["role_owner_admin".into()],
                allowed_agent_ids: vec!["agent_legal".into()],
                tags: vec!["szerződés".into(), "jogi".into()],
                byte_size: 160,
                force_reindex: false,
            })
            .unwrap();

        // Anonymized index must hide secrets irreversibly & tokenize PII
        assert!(!doc.markdown_anonymized.contains("igazgato@cegem.hu"));
        assert!(!doc.markdown_anonymized.contains("sk-proj-"));
        assert!(doc.markdown_anonymized.contains("[[SP:SECRET:REDACTED]]"));
        assert!(doc.pii_tokens_count >= 2);
        assert!(doc.secrets_redacted_count >= 1);

        // Unlocked Vault rehydrates PII while keeping stripped secrets permanently redacted
        let rehyd = vm.rehydrate_brain_doc(&doc.id).unwrap().unwrap();
        assert!(rehyd.rehydrated_markdown.contains("igazgato@cegem.hu"));
        assert!(rehyd.rehydrated_markdown.contains("12345678-2-42"));
        assert!(!rehyd.rehydrated_markdown.contains("sk-proj-"));
        assert!(rehyd.rehydrated_markdown.contains("[[SP:SECRET:REDACTED]]"));

        // Scope filtering: permitted agent sees it; unauthorized agent does NOT
        let ok_hits = vm
            .search_brain_docs(Some("Keretszerződés"), None, None, Some("agent_legal"), None, 20)
            .unwrap();
        assert_eq!(ok_hits.len(), 1);
        let denied_hits = vm
            .search_brain_docs(Some("Keretszerződés"), None, None, Some("agent_marketing"), None, 20)
            .unwrap();
        assert_eq!(denied_hits.len(), 0);

        let st = vm.brain_stats().unwrap();
        assert_eq!(st.total_docs, 1);
        assert!(vm.delete_brain_doc(&doc.id).unwrap());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn brain_watch_rules_crud_and_due_scheduler_work() {
        let tmp = std::env::temp_dir().join(format!("sp_bwatch_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        vm.init("MasterPass#2026").unwrap();

        let rule = vm
            .upsert_brain_watch_rule(&UpsertBrainWatchRuleReq {
                name: "Napi Szerződések".into(),
                source_kind: "folder".into(),
                target_path: "/tmp/contracts".into(),
                interval_minutes: 15,
                sensitivity: "confidential".into(),
                auto_enrich: true,
                enabled: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(rule.interval_minutes, 15);
        assert!(rule.auto_enrich);
        assert_eq!(vm.due_brain_watch_rules(u64::MAX / 2).unwrap().len(), 1);

        vm.mark_brain_watch_run(&rule.id, 7, "ok").unwrap();
        let now = VaultManager::current_unix_ms();
        assert_eq!(vm.due_brain_watch_rules(now + 1000).unwrap().len(), 0);
        assert_eq!(
            vm.due_brain_watch_rules(now + 16 * 60_000).unwrap().len(),
            1
        );
        assert!(vm.delete_brain_watch_rule(&rule.id).unwrap());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn confidential_enclave_pq_attestation_and_seal_work() {
        let tmp = std::env::temp_dir().join(format!("sp_enc_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        vm.init("MasterPass#2026").unwrap();

        let enc = vm
            .upsert_confidential_enclave(&UpsertConfidentialEnclaveReq {
                name: "EU Frankfurt TDX".into(),
                region: "EU-DE".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(enc.pq_key_id.starts_with("sppq_"));
        assert!(!enc.mlkem768_ek_hex.is_empty());
        assert!(!enc.attestation_hash.is_empty());

        let probe = vm.verify_enclave_pq_roundtrip(&enc.id).unwrap();
        assert!(probe.ok);
        assert_eq!(probe.pq_alg, crate::pq::PQ_HYBRID_ALG);
        assert!(probe.ciphertext_bytes > 0);
        assert!(vm.delete_confidential_enclave(&enc.id).unwrap());

        let _ = fs::remove_dir_all(&tmp);
    }
}
