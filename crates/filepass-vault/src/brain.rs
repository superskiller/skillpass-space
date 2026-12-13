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
}
