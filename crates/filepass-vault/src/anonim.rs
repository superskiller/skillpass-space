//! `AnonimPass` Corporate PII/Trade-Secret Anonymizer & Media Index (`filepass-vault::anonim`).
//!
//! Stores scanning jobs, anonymized Markdown conversions (DOCX/XLSX/TXT/PDF/Images/Videos),
//! FTS5 searchable descriptions/OCR/transcripts, face-redaction metadata, and deterministic
//! ContactsPass identity links (`SP-CID-*` / `SP-ORG-*`).

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{UpsertCompanyReq, UpsertPersonDirectoryReq, VaultManager, pii};

pub fn init_anonim_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS anonim_jobs (
            id TEXT PRIMARY KEY,
            root_path TEXT NOT NULL,
            include_subfolders INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'completed',
            total_files INTEGER NOT NULL DEFAULT 0,
            processed_files INTEGER NOT NULL DEFAULT 0,
            docs_count INTEGER NOT NULL DEFAULT 0,
            images_count INTEGER NOT NULL DEFAULT 0,
            videos_count INTEGER NOT NULL DEFAULT 0,
            contacts_created INTEGER NOT NULL DEFAULT 0,
            pii_tokens_count INTEGER NOT NULL DEFAULT 0,
            secrets_redacted_count INTEGER NOT NULL DEFAULT 0,
            output_dir TEXT NOT NULL DEFAULT '',
            local_model TEXT NOT NULL DEFAULT '',
            warnings_json TEXT NOT NULL DEFAULT '[]',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_anonim_jobs_created ON anonim_jobs(created_at_ms DESC);

        CREATE TABLE IF NOT EXISTS anonim_items (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL DEFAULT '',
            source_path TEXT NOT NULL,
            file_name TEXT NOT NULL,
            media_kind TEXT NOT NULL DEFAULT 'document',
            ext TEXT NOT NULL DEFAULT '',
            byte_size INTEGER NOT NULL DEFAULT 0,
            markdown_anonymized TEXT NOT NULL DEFAULT '',
            output_md_path TEXT NOT NULL DEFAULT '',
            brain_doc_id TEXT NOT NULL DEFAULT '',
            pii_session_id TEXT NOT NULL DEFAULT '',
            ocr_text TEXT NOT NULL DEFAULT '',
            visual_description TEXT NOT NULL DEFAULT '',
            transcript_text TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            redacted_image_path TEXT NOT NULL DEFAULT '',
            face_count INTEGER NOT NULL DEFAULT 0,
            faces_redacted_count INTEGER NOT NULL DEFAULT 0,
            face_mode TEXT NOT NULL DEFAULT 'none',
            pii_tokens_count INTEGER NOT NULL DEFAULT 0,
            secrets_redacted_count INTEGER NOT NULL DEFAULT 0,
            linked_contact_ids_json TEXT NOT NULL DEFAULT '[]',
            entity_mappings_json TEXT NOT NULL DEFAULT '[]',
            engine_used TEXT NOT NULL DEFAULT 'rust_deterministic',
            warnings_json TEXT NOT NULL DEFAULT '[]',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_anonim_items_updated ON anonim_items(updated_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_anonim_items_source ON anonim_items(source_path);
        CREATE VIRTUAL TABLE IF NOT EXISTS anonim_items_fts USING fts5(
            item_id UNINDEXED,
            file_name,
            markdown_anonymized,
            ocr_text,
            visual_description,
            transcript_text,
            tags
        );

        CREATE TABLE IF NOT EXISTS anonim_entity_links (
            id TEXT PRIMARY KEY,
            anon_token TEXT NOT NULL,
            entity_kind TEXT NOT NULL DEFAULT 'person',
            contact_id TEXT NOT NULL DEFAULT '',
            company_id TEXT NOT NULL DEFAULT '',
            display_label TEXT NOT NULL DEFAULT '',
            source_item_id TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_anonim_links_created ON anonim_entity_links(created_at_ms DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_anonim_links_uniq ON anonim_entity_links(anon_token, source_item_id);
        ",
    )
    .context("Failed to initialize AnonimPass Vault schema")?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AnonimEntityMapping {
    pub token: String,
    pub anon_id: String,
    pub entity_kind: String, // "person" | "company" | "contact_field"
    pub field_kind: String,  // "PERSON" | "COMPANY" | "TITLE" | "EMAIL" | "PHONE" | "ADDRESS" | "WEBSITE"
    #[serde(default)]
    pub contact_id: String,
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub masked_preview: String,
    /// Only used in memory during processing / encrypted `pii_sessions`, omitted from plaintext SQLite columns.
    #[serde(skip_serializing_if = "String::is_empty", default)]
    pub original: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonimJobDto {
    pub id: String,
    pub root_path: String,
    pub include_subfolders: bool,
    pub status: String,
    pub total_files: usize,
    pub processed_files: usize,
    pub docs_count: usize,
    pub images_count: usize,
    pub videos_count: usize,
    pub contacts_created: usize,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub output_dir: String,
    pub local_model: String,
    pub warnings: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertAnonimJobReq {
    pub id: Option<String>,
    pub root_path: String,
    pub include_subfolders: bool,
    pub status: String,
    pub total_files: usize,
    pub processed_files: usize,
    pub docs_count: usize,
    pub images_count: usize,
    pub videos_count: usize,
    pub contacts_created: usize,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub output_dir: String,
    pub local_model: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonimItemDto {
    pub id: String,
    pub job_id: String,
    pub source_path: String,
    pub file_name: String,
    pub media_kind: String,
    pub ext: String,
    pub byte_size: u64,
    pub markdown_anonymized: String,
    pub output_md_path: String,
    pub brain_doc_id: String,
    pub pii_session_id: String,
    pub ocr_text: String,
    pub visual_description: String,
    pub transcript_text: String,
    pub tags: Vec<String>,
    pub redacted_image_path: String,
    pub face_count: usize,
    pub faces_redacted_count: usize,
    pub face_mode: String,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub linked_contact_ids: Vec<String>,
    pub entity_mappings: Vec<AnonimEntityMapping>,
    pub engine_used: String,
    pub warnings: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertAnonimItemReq {
    pub id: Option<String>,
    pub job_id: String,
    pub source_path: String,
    pub file_name: String,
    pub media_kind: String,
    pub ext: String,
    pub byte_size: u64,
    pub markdown_anonymized: String,
    pub output_md_path: String,
    pub brain_doc_id: String,
    pub pii_session_id: String,
    pub ocr_text: String,
    pub visual_description: String,
    pub transcript_text: String,
    pub tags: Vec<String>,
    pub redacted_image_path: String,
    pub face_count: usize,
    pub faces_redacted_count: usize,
    pub face_mode: String,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub linked_contact_ids: Vec<String>,
    pub entity_mappings: Vec<AnonimEntityMapping>,
    pub engine_used: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonimEntityLinkDto {
    pub id: String,
    pub anon_token: String,
    pub entity_kind: String,
    pub contact_id: String,
    pub company_id: String,
    pub display_label: String,
    pub source_item_id: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ExtractedEntityInput {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub company: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub website: String,
}

fn sanitize_anonim_fts(raw: &str) -> Option<String> {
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

fn mask_preview(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 4 {
        "***".to_string()
    } else {
        let head: String = chars.iter().take(2).collect();
        let tail: String = chars.iter().rev().take(2).collect::<Vec<_>>().into_iter().rev().collect();
        format!("{head}***{tail}")
    }
}

fn stable_anon_code(prefix: &str, canonical: &str, salt: &[u8; 32]) -> String {
    let mut hasher = blake3::Hasher::new_keyed(salt);
    hasher.update(b"skillpass-anonim-id-v1|");
    hasher.update(prefix.as_bytes());
    hasher.update(b"|");
    hasher.update(canonical.to_lowercase().as_bytes());
    let hex = hasher.finalize().to_hex();
    format!("{prefix}-{}", &hex[..8].to_ascii_uppercase())
}

fn map_anonim_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<AnonimJobDto> {
    let w_json: String = r.get(14)?;
    Ok(AnonimJobDto {
        id: r.get(0)?,
        root_path: r.get(1)?,
        include_subfolders: r.get::<_, i64>(2)? != 0,
        status: r.get(3)?,
        total_files: r.get::<_, i64>(4)?.max(0) as usize,
        processed_files: r.get::<_, i64>(5)?.max(0) as usize,
        docs_count: r.get::<_, i64>(6)?.max(0) as usize,
        images_count: r.get::<_, i64>(7)?.max(0) as usize,
        videos_count: r.get::<_, i64>(8)?.max(0) as usize,
        contacts_created: r.get::<_, i64>(9)?.max(0) as usize,
        pii_tokens_count: r.get::<_, i64>(10)?.max(0) as usize,
        secrets_redacted_count: r.get::<_, i64>(11)?.max(0) as usize,
        output_dir: r.get(12)?,
        local_model: r.get(13)?,
        warnings: serde_json::from_str(&w_json).unwrap_or_default(),
        created_at_ms: r.get::<_, i64>(15)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(16)?.max(0) as u64,
    })
}

fn map_anonim_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<AnonimItemDto> {
    let tags_json: String = r.get(14)?;
    let contacts_json: String = r.get(21)?;
    let mappings_json: String = r.get(22)?;
    let warnings_json: String = r.get(24)?;
    Ok(AnonimItemDto {
        id: r.get(0)?,
        job_id: r.get(1)?,
        source_path: r.get(2)?,
        file_name: r.get(3)?,
        media_kind: r.get(4)?,
        ext: r.get(5)?,
        byte_size: r.get::<_, i64>(6)?.max(0) as u64,
        markdown_anonymized: r.get(7)?,
        output_md_path: r.get(8)?,
        brain_doc_id: r.get(9)?,
        pii_session_id: r.get(10)?,
        ocr_text: r.get(11)?,
        visual_description: r.get(12)?,
        transcript_text: r.get(13)?,
        tags: serde_json::from_str(&tags_json).unwrap_or_default(),
        redacted_image_path: r.get(15)?,
        face_count: r.get::<_, i64>(16)?.max(0) as usize,
        faces_redacted_count: r.get::<_, i64>(17)?.max(0) as usize,
        face_mode: r.get(18)?,
        pii_tokens_count: r.get::<_, i64>(19)?.max(0) as usize,
        secrets_redacted_count: r.get::<_, i64>(20)?.max(0) as usize,
        linked_contact_ids: serde_json::from_str(&contacts_json).unwrap_or_default(),
        entity_mappings: serde_json::from_str(&mappings_json).unwrap_or_default(),
        engine_used: r.get(23)?,
        warnings: serde_json::from_str(&warnings_json).unwrap_or_default(),
        created_at_ms: r.get::<_, i64>(25)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(26)?.max(0) as u64,
    })
}

const ITEM_COLS: &str = "id, job_id, source_path, file_name, media_kind, ext, byte_size, markdown_anonymized, output_md_path, brain_doc_id, pii_session_id, ocr_text, visual_description, transcript_text, tags_json, redacted_image_path, face_count, faces_redacted_count, face_mode, pii_tokens_count, secrets_redacted_count, linked_contact_ids_json, entity_mappings_json, engine_used, warnings_json, created_at_ms, updated_at_ms";

impl VaultManager {
    pub fn upsert_anonim_job(&self, req: &UpsertAnonimJobReq) -> Result<AnonimJobDto> {
        let now = Self::current_unix_ms() as i64;
        let id = req
            .id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("ajob_{}", Uuid::new_v4().simple()));
        let warnings_json = serde_json::to_string(&req.warnings)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_at: i64 = conn
            .query_row(
                "SELECT created_at_ms FROM anonim_jobs WHERE id=?1",
                params![&id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(now);

        conn.execute(
            "INSERT INTO anonim_jobs (
                id, root_path, include_subfolders, status, total_files, processed_files,
                docs_count, images_count, videos_count, contacts_created, pii_tokens_count,
                secrets_redacted_count, output_dir, local_model, warnings_json, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
             ON CONFLICT(id) DO UPDATE SET
                status=excluded.status,
                total_files=excluded.total_files,
                processed_files=excluded.processed_files,
                docs_count=excluded.docs_count,
                images_count=excluded.images_count,
                videos_count=excluded.videos_count,
                contacts_created=excluded.contacts_created,
                pii_tokens_count=excluded.pii_tokens_count,
                secrets_redacted_count=excluded.secrets_redacted_count,
                output_dir=excluded.output_dir,
                local_model=excluded.local_model,
                warnings_json=excluded.warnings_json,
                updated_at_ms=excluded.updated_at_ms",
            params![
                &id,
                req.root_path.trim(),
                if req.include_subfolders { 1 } else { 0 },
                req.status.trim(),
                req.total_files as i64,
                req.processed_files as i64,
                req.docs_count as i64,
                req.images_count as i64,
                req.videos_count as i64,
                req.contacts_created as i64,
                req.pii_tokens_count as i64,
                req.secrets_redacted_count as i64,
                req.output_dir.trim(),
                req.local_model.trim(),
                warnings_json,
                created_at,
                now,
            ],
        )?;
        Ok(AnonimJobDto {
            id,
            root_path: req.root_path.trim().to_string(),
            include_subfolders: req.include_subfolders,
            status: req.status.trim().to_string(),
            total_files: req.total_files,
            processed_files: req.processed_files,
            docs_count: req.docs_count,
            images_count: req.images_count,
            videos_count: req.videos_count,
            contacts_created: req.contacts_created,
            pii_tokens_count: req.pii_tokens_count,
            secrets_redacted_count: req.secrets_redacted_count,
            output_dir: req.output_dir.trim().to_string(),
            local_model: req.local_model.trim().to_string(),
            warnings: req.warnings.clone(),
            created_at_ms: created_at.max(0) as u64,
            updated_at_ms: now.max(0) as u64,
        })
    }

    pub fn list_anonim_jobs(&self, limit: usize) -> Result<Vec<AnonimJobDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, root_path, include_subfolders, status, total_files, processed_files,
                    docs_count, images_count, videos_count, contacts_created, pii_tokens_count,
                    secrets_redacted_count, output_dir, local_model, warnings_json, created_at_ms, updated_at_ms
             FROM anonim_jobs ORDER BY updated_at_ms DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 200) as i64], map_anonim_job)?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_anonim_item(&self, req: &UpsertAnonimItemReq) -> Result<AnonimItemDto> {
        let src = req.source_path.trim();
        let fname = req.file_name.trim();
        if src.is_empty() || fname.is_empty() {
            bail!("AnonimPass item requires source_path and file_name");
        }
        let now = Self::current_unix_ms() as i64;
        let sanitized_mappings: Vec<AnonimEntityMapping> = req
            .entity_mappings
            .iter()
            .map(|m| AnonimEntityMapping {
                token: m.token.clone(),
                anon_id: m.anon_id.clone(),
                entity_kind: m.entity_kind.clone(),
                field_kind: m.field_kind.clone(),
                contact_id: m.contact_id.clone(),
                company_id: m.company_id.clone(),
                masked_preview: m.masked_preview.clone(),
                original: String::new(), // NEVER store plaintext PII in SQLite columns
            })
            .collect();

        let existing = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.query_row(
                "SELECT id, created_at_ms FROM anonim_items WHERE source_path=?1 LIMIT 1",
                params![src],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?
        };

        let (item_id, created_at) = match req.id.clone().filter(|s| !s.trim().is_empty()) {
            Some(explicit) => (explicit, existing.map(|x| x.1).unwrap_or(now)),
            None => existing.unwrap_or_else(|| (format!("aitm_{}", Uuid::new_v4().simple()), now)),
        };

        let tags_json = serde_json::to_string(&req.tags)?;
        let contacts_json = serde_json::to_string(&req.linked_contact_ids)?;
        let mappings_json = serde_json::to_string(&sanitized_mappings)?;
        let warnings_json = serde_json::to_string(&req.warnings)?;
        let tags_fts = req.tags.join(" ");

        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO anonim_items (
                id, job_id, source_path, file_name, media_kind, ext, byte_size,
                markdown_anonymized, output_md_path, brain_doc_id, pii_session_id,
                ocr_text, visual_description, transcript_text, tags_json,
                redacted_image_path, face_count, faces_redacted_count, face_mode,
                pii_tokens_count, secrets_redacted_count, linked_contact_ids_json,
                entity_mappings_json, engine_used, warnings_json, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27)
             ON CONFLICT(id) DO UPDATE SET
                job_id=excluded.job_id,
                file_name=excluded.file_name,
                media_kind=excluded.media_kind,
                ext=excluded.ext,
                byte_size=excluded.byte_size,
                markdown_anonymized=excluded.markdown_anonymized,
                output_md_path=excluded.output_md_path,
                brain_doc_id=excluded.brain_doc_id,
                pii_session_id=excluded.pii_session_id,
                ocr_text=excluded.ocr_text,
                visual_description=excluded.visual_description,
                transcript_text=excluded.transcript_text,
                tags_json=excluded.tags_json,
                redacted_image_path=CASE WHEN excluded.redacted_image_path != '' THEN excluded.redacted_image_path ELSE anonim_items.redacted_image_path END,
                face_count=CASE WHEN excluded.face_count > 0 THEN excluded.face_count ELSE anonim_items.face_count END,
                faces_redacted_count=CASE WHEN excluded.faces_redacted_count > 0 THEN excluded.faces_redacted_count ELSE anonim_items.faces_redacted_count END,
                face_mode=CASE WHEN excluded.face_mode != 'none' AND excluded.face_mode != '' THEN excluded.face_mode ELSE anonim_items.face_mode END,
                pii_tokens_count=excluded.pii_tokens_count,
                secrets_redacted_count=excluded.secrets_redacted_count,
                linked_contact_ids_json=excluded.linked_contact_ids_json,
                entity_mappings_json=excluded.entity_mappings_json,
                engine_used=excluded.engine_used,
                warnings_json=excluded.warnings_json,
                updated_at_ms=excluded.updated_at_ms",
            params![
                &item_id,
                req.job_id.trim(),
                src,
                fname,
                req.media_kind.trim(),
                req.ext.trim(),
                req.byte_size as i64,
                &req.markdown_anonymized,
                req.output_md_path.trim(),
                req.brain_doc_id.trim(),
                req.pii_session_id.trim(),
                &req.ocr_text,
                &req.visual_description,
                &req.transcript_text,
                tags_json,
                req.redacted_image_path.trim(),
                req.face_count as i64,
                req.faces_redacted_count as i64,
                if req.face_mode.trim().is_empty() { "none" } else { req.face_mode.trim() },
                req.pii_tokens_count as i64,
                req.secrets_redacted_count as i64,
                contacts_json,
                mappings_json,
                req.engine_used.trim(),
                warnings_json,
                created_at,
                now,
            ],
        )?;

        conn.execute("DELETE FROM anonim_items_fts WHERE item_id=?1", params![&item_id])?;
        conn.execute(
            "INSERT INTO anonim_items_fts (item_id, file_name, markdown_anonymized, ocr_text, visual_description, transcript_text, tags)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                &item_id,
                fname,
                &req.markdown_anonymized,
                &req.ocr_text,
                &req.visual_description,
                &req.transcript_text,
                &tags_fts,
            ],
        )?;

        for m in &sanitized_mappings {
            if m.anon_id.is_empty() {
                continue;
            }
            let lid = format!("alink_{}", Uuid::new_v4().simple());
            let _ = conn.execute(
                "INSERT OR REPLACE INTO anonim_entity_links (id, anon_token, entity_kind, contact_id, company_id, display_label, source_item_id, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    &lid,
                    &m.anon_id,
                    &m.entity_kind,
                    &m.contact_id,
                    &m.company_id,
                    format!("{} ({})", m.anon_id, m.masked_preview),
                    &item_id,
                    now,
                ],
            );
        }
        drop(conn);
        self.get_anonim_item(&item_id)?
            .ok_or_else(|| anyhow::anyhow!("Failed to read inserted anonim item"))
    }

    pub fn get_anonim_item(&self, id: &str) -> Result<Option<AnonimItemDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let sql = format!("SELECT {ITEM_COLS} FROM anonim_items WHERE id=?1 LIMIT 1");
        let item = conn.query_row(&sql, params![id.trim()], map_anonim_item).optional()?;
        Ok(item)
    }

    pub fn update_anonim_item_face_redaction(
        &self,
        id: &str,
        redacted_image_path: &str,
        face_count: usize,
        faces_redacted_count: usize,
        face_mode: &str,
    ) -> Result<Option<AnonimItemDto>> {
        let now = Self::current_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let updated = conn.execute(
            "UPDATE anonim_items
             SET redacted_image_path=?2, face_count=?3, faces_redacted_count=?4, face_mode=?5, updated_at_ms=?6
             WHERE id=?1",
            params![
                id.trim(),
                redacted_image_path.trim(),
                face_count as i64,
                faces_redacted_count as i64,
                face_mode.trim(),
                now,
            ],
        )?;
        drop(conn);
        if updated == 0 {
            return Ok(None);
        }
        self.get_anonim_item(id)
    }

    pub fn delete_anonim_item(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let _ = conn.execute("DELETE FROM anonim_items_fts WHERE item_id=?1", params![id.trim()]);
        let _ = conn.execute(
            "DELETE FROM anonim_entity_links WHERE source_item_id=?1",
            params![id.trim()],
        );
        let rows = conn.execute("DELETE FROM anonim_items WHERE id=?1", params![id.trim()])?;
        Ok(rows > 0)
    }

    pub fn search_anonim_items(
        &self,
        q: Option<&str>,
        media_kind: Option<&str>,
        job_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<AnonimItemDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let lim = limit.clamp(1, 300) as i64;
        let fts_q = q.and_then(sanitize_anonim_fts);

        let mut all: Vec<AnonimItemDto> = if let Some(ref query) = fts_q {
            let sql = format!(
                "SELECT a.id, a.job_id, a.source_path, a.file_name, a.media_kind, a.ext, a.byte_size,
                        a.markdown_anonymized, a.output_md_path, a.brain_doc_id, a.pii_session_id,
                        a.ocr_text, a.visual_description, a.transcript_text, a.tags_json,
                        a.redacted_image_path, a.face_count, a.faces_redacted_count, a.face_mode,
                        a.pii_tokens_count, a.secrets_redacted_count, a.linked_contact_ids_json,
                        a.entity_mappings_json, a.engine_used, a.warnings_json, a.created_at_ms, a.updated_at_ms
                 FROM anonim_items a
                 JOIN anonim_items_fts f ON a.id = f.item_id
                 WHERE anonim_items_fts MATCH ?1
                 ORDER BY a.updated_at_ms DESC LIMIT ?2"
            );
            let mut stmt = conn.prepare(&sql)?;
            let mapped = stmt.query_map(params![query, lim], map_anonim_item)?;
            mapped.filter_map(|r| r.ok()).collect()
        } else {
            let sql = format!("SELECT {ITEM_COLS} FROM anonim_items ORDER BY updated_at_ms DESC LIMIT ?1");
            let mut stmt = conn.prepare(&sql)?;
            let mapped = stmt.query_map(params![lim], map_anonim_item)?;
            mapped.filter_map(|r| r.ok()).collect()
        };

        if let Some(mk) = media_kind.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
            all.retain(|i| i.media_kind == mk);
        }
        if let Some(jid) = job_id.map(str::trim).filter(|s| !s.is_empty()) {
            all.retain(|i| i.job_id == jid);
        }
        Ok(all)
    }

    pub fn list_anonim_entity_links(&self, limit: usize) -> Result<Vec<AnonimEntityLinkDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, anon_token, entity_kind, contact_id, company_id, display_label, source_item_id, created_at_ms
             FROM anonim_entity_links ORDER BY created_at_ms DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 500) as i64], |r| {
            Ok(AnonimEntityLinkDto {
                id: r.get(0)?,
                anon_token: r.get(1)?,
                entity_kind: r.get(2)?,
                contact_id: r.get(3)?,
                company_id: r.get(4)?,
                display_label: r.get(5)?,
                source_item_id: r.get(6)?,
                created_at_ms: r.get::<_, i64>(7)?.max(0) as u64,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn rehydrate_anonim_item(&self, id: &str) -> Result<Option<String>> {
        let Some(item) = self.get_anonim_item(id)? else {
            return Ok(None);
        };
        let rehydrated =
            self.rehydrate_from_ai(&item.markdown_anonymized, None, Some(&item.pii_session_id))?;
        Ok(Some(rehydrated))
    }

    /// Synchronizes extracted personal/corporate entities into ContactsPass (`contacts` & `companies`),
    /// returning deterministic `SP-CID-*` / `SP-ORG-*` replacement mappings (`token`, `anon_id`, `original`).
    pub fn sync_anonymized_entities_to_contacts(
        &self,
        entities: &[ExtractedEntityInput],
    ) -> Result<(Vec<AnonimEntityMapping>, usize)> {
        let salt = self.pii_session_salt();
        let existing_people = self.list_people_directory().unwrap_or_default();
        let existing_companies = self.list_companies().unwrap_or_default();

        let mut mappings = Vec::new();
        let mut created_count = 0usize;

        for ent in entities {
            let clean_name = ent.name.trim();
            let clean_company = ent.company.trim();
            let clean_email = ent.email.trim();
            let clean_phone = ent.phone.trim();
            let clean_title = ent.title.trim();
            let clean_addr = ent.address.trim();
            let clean_web = ent.website.trim();

            if clean_name.is_empty()
                && clean_company.is_empty()
                && clean_email.is_empty()
                && clean_phone.is_empty()
            {
                continue;
            }

            // 1. Resolve or upsert company if present
            let mut company_id = String::new();
            if !clean_company.is_empty() {
                let org_anon_id = stable_anon_code("SP-ORG", clean_company, &salt);
                if let Some(found_co) = existing_companies
                    .iter()
                    .find(|c| c.name.eq_ignore_ascii_case(clean_company))
                {
                    company_id = found_co.id.clone();
                } else {
                    let mut tags = vec!["anonimpass".to_string(), org_anon_id.clone()];
                    tags.dedup();
                    if let Ok(saved_co) = self.upsert_company(UpsertCompanyReq {
                        name: clean_company.to_string(),
                        company_type: "partner".to_string(),
                        website: clean_web.to_string(),
                        email: if clean_name.is_empty() { clean_email.to_string() } else { String::new() },
                        phone: if clean_name.is_empty() { clean_phone.to_string() } else { String::new() },
                        address: clean_addr.to_string(),
                        tags,
                        notes: format!("AnonimPass Auto-ID: {org_anon_id}"),
                        ..Default::default()
                    }) {
                        company_id = saved_co.id;
                        created_count += 1;
                    }
                }
                let tok = format!("[[SP:ORG:{org_anon_id}]]");
                mappings.push(AnonimEntityMapping {
                    token: tok,
                    anon_id: org_anon_id.clone(),
                    entity_kind: "company".to_string(),
                    field_kind: "COMPANY".to_string(),
                    contact_id: String::new(),
                    company_id: company_id.clone(),
                    masked_preview: mask_preview(clean_company),
                    original: clean_company.to_string(),
                });
            }

            // 2. Resolve or upsert person if any personal identifier exists
            let person_key = if !clean_email.is_empty() {
                clean_email.to_lowercase()
            } else if !clean_phone.is_empty() {
                clean_phone.chars().filter(|c| c.is_ascii_digit()).collect()
            } else {
                clean_name.to_lowercase()
            };
            if person_key.is_empty() {
                continue;
            }
            let display_name = if !clean_name.is_empty() {
                clean_name.to_string()
            } else if !clean_email.is_empty() {
                clean_email.split('@').next().unwrap_or("Anon Contact").to_string()
            } else {
                clean_phone.to_string()
            };

            let cid_anon = stable_anon_code("SP-CID", &person_key, &salt);
            let existing_match = existing_people.iter().find(|p| {
                p.merged_into_id.trim().is_empty()
                    && ((!clean_email.is_empty() && p.email.eq_ignore_ascii_case(clean_email))
                        || (!clean_phone.is_empty()
                            && !p.phone.is_empty()
                            && p.phone == clean_phone)
                        || (!clean_name.is_empty() && p.name.eq_ignore_ascii_case(clean_name)))
            });

            let contact_id = if let Some(found) = existing_match {
                let mut updated_notes = found.notes.clone();
                if !updated_notes.contains(&cid_anon) {
                    if !updated_notes.is_empty() {
                        updated_notes.push('\n');
                    }
                    updated_notes.push_str(&format!("AnonimPass ID: {cid_anon}"));
                }
                if !clean_addr.is_empty() && !updated_notes.contains(clean_addr) {
                    updated_notes.push_str(&format!("\nLakcím / Cím: {clean_addr}"));
                }
                if !clean_web.is_empty() && !updated_notes.contains(clean_web) {
                    updated_notes.push_str(&format!("\nWeb: {clean_web}"));
                }
                let mut merged_tags = found.tags.clone();
                if !merged_tags.iter().any(|t| t == "anonimpass") {
                    merged_tags.push("anonimpass".into());
                }
                if !merged_tags.iter().any(|t| t == &cid_anon) {
                    merged_tags.push(cid_anon.clone());
                }
                let _ = self.upsert_person_directory(UpsertPersonDirectoryReq {
                    id: Some(found.id.clone()),
                    name: if !clean_name.is_empty() { clean_name.to_string() } else { found.name.clone() },
                    email: if !clean_email.is_empty() { clean_email.to_string() } else { found.email.clone() },
                    phone: if !clean_phone.is_empty() { clean_phone.to_string() } else { found.phone.clone() },
                    company: if !clean_company.is_empty() { clean_company.to_string() } else { found.company.clone() },
                    role_tag: found.role_tag.clone(),
                    skillpass_id: found.skillpass_id.clone(),
                    notes: updated_notes,
                    title: if !clean_title.is_empty() { clean_title.to_string() } else { found.title.clone() },
                    company_id: if !company_id.is_empty() { company_id.clone() } else { found.company_id.clone() },
                    organization_ids: found.organization_ids.clone(),
                    tags: merged_tags,
                    groups: found.groups.clone(),
                    department: found.department.clone(),
                    manager_contact_id: found.manager_contact_id.clone(),
                    org_position: if !found.org_position.is_empty() { found.org_position.clone() } else { clean_title.to_string() },
                    salutation: found.salutation.clone(),
                    first_name: found.first_name.clone(),
                    last_name: found.last_name.clone(),
                    extra_emails: found.extra_emails.clone(),
                    extra_phones: found.extra_phones.clone(),
                    whatsapp: found.whatsapp.clone(),
                    telegram: found.telegram.clone(),
                    signal_handle: found.signal_handle.clone(),
                    preferred_language: found.preferred_language.clone(),
                    timezone: found.timezone.clone(),
                    birthday: found.birthday.clone(),
                    nameday: found.nameday.clone(),
                    linkedin_url: found.linkedin_url.clone(),
                    website: if !found.website.is_empty() { found.website.clone() } else { clean_web.to_string() },
                    address: if !found.address.is_empty() { found.address.clone() } else { clean_addr.to_string() },
                    tax_id: found.tax_id.clone(),
                    gdpr_consent_status: found.gdpr_consent_status.clone(),
                    gdpr_legal_basis: found.gdpr_legal_basis.clone(),
                    gdpr_consent_date: found.gdpr_consent_date.clone(),
                    crm_stage: found.crm_stage.clone(),
                    deal_value: found.deal_value,
                    deal_currency: found.deal_currency.clone(),
                    owner_contact_id: found.owner_contact_id.clone(),
                    next_followup_ms: found.next_followup_ms,
                    custom_fields: found.custom_fields.clone(),
                    merged_into_id: found.merged_into_id.clone(),
                });
                found.id.clone()
            } else {
                let mut extra_notes = vec![format!("AnonimPass ID: {cid_anon}")];
                if !clean_addr.is_empty() {
                    extra_notes.push(format!("Lakcím / Cím: {clean_addr}"));
                }
                if !clean_web.is_empty() {
                    extra_notes.push(format!("Web: {clean_web}"));
                }
                let saved = self.upsert_person_directory(UpsertPersonDirectoryReq {
                    id: None,
                    name: display_name.clone(),
                    email: clean_email.to_string(),
                    phone: clean_phone.to_string(),
                    company: clean_company.to_string(),
                    role_tag: clean_title.to_string(),
                    skillpass_id: String::new(),
                    notes: extra_notes.join("\n"),
                    title: clean_title.to_string(),
                    company_id: company_id.clone(),
                    organization_ids: Vec::new(),
                    tags: vec!["anonimpass".into(), cid_anon.clone()],
                    groups: vec!["AnonimPass Vault".into()],
                    org_position: clean_title.to_string(),
                    ..Default::default()
                })?;
                created_count += 1;
                saved.id
            };

            let fields: &[(&str, &str)] = &[
                ("PERSON", clean_name),
                ("TITLE", clean_title),
                ("EMAIL", clean_email),
                ("PHONE", clean_phone),
                ("ADDRESS", clean_addr),
                ("WEBSITE", clean_web),
            ];
            for &(fkind, val) in fields {
                if !val.trim().is_empty() {
                    mappings.push(AnonimEntityMapping {
                        token: pii::make_entity_token(fkind, &format!("{cid_anon}:{val}"), &salt),
                        anon_id: cid_anon.clone(),
                        entity_kind: "person".to_string(),
                        field_kind: fkind.to_string(),
                        contact_id: contact_id.clone(),
                        company_id: company_id.clone(),
                        masked_preview: mask_preview(val),
                        original: val.to_string(),
                    });
                }
            }
        }

        Ok((mappings, created_count))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sync_entities_creates_contacts_and_searches_anonim_items_fts() {
        let dir = std::env::temp_dir().join(format!("sp_anonim_test_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let vm = VaultManager::open(dir.clone()).unwrap();
        let mut policy = pii::PiiRedactionPolicy::full_anonim();
        policy.redact_secrets = false;

        let entities = vec![ExtractedEntityInput {
            name: "Dr. Kovács Béla".into(),
            title: "ügyvezető igazgató".into(),
            company: "Példa Innováció Kft.".into(),
            email: "kovacs.bela@pelda-innovacio.hu".into(),
            phone: "+36 30 987 6543".into(),
            address: "1051 Budapest, Alkotmány utca 10.".into(),
            website: "https://pelda-innovacio.hu".into(),
        }];

        let (maps, created) = vm.sync_anonymized_entities_to_contacts(&entities).unwrap();
        assert_eq!(created, 2); // 1 company + 1 person
        assert!(maps.iter().any(|m| m.anon_id.starts_with("SP-CID-")));
        assert!(maps.iter().any(|m| m.anon_id.starts_with("SP-ORG-")));
        assert!(vm.list_people_directory().unwrap().iter().any(|p| p.name.contains("Kovács Béla")));

        let job = vm
            .upsert_anonim_job(&UpsertAnonimJobReq {
                root_path: "/tmp/contracts".into(),
                include_subfolders: true,
                status: "completed".into(),
                total_files: 2,
                processed_files: 2,
                docs_count: 1,
                images_count: 1,
                contacts_created: created,
                ..Default::default()
            })
            .unwrap();

        let item = vm
            .upsert_anonim_item(&UpsertAnonimItemReq {
                job_id: job.id.clone(),
                source_path: "/tmp/contracts/photo.png".into(),
                file_name: "photo.png".into(),
                media_kind: "image".into(),
                ext: "png".into(),
                byte_size: 4096,
                markdown_anonymized: "# photo.png\nKét aláíró irodai tárgyalóasztalnál.".into(),
                visual_description: "Két aláíró irodai tárgyalóasztalnál.".into(),
                tags: vec!["iroda".into(), "szerződés".into()],
                linked_contact_ids: maps
                    .iter()
                    .filter(|m| !m.contact_id.is_empty())
                    .map(|m| m.contact_id.clone())
                    .collect(),
                entity_mappings: maps,
                engine_used: "rust_deterministic".into(),
                ..Default::default()
            })
            .unwrap();

        let hits = vm.search_anonim_items(Some("tárgyalóasztal"), Some("image"), None, 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, item.id);
        // Plaintext PII original is stripped before SQLite persistence
        assert!(hits[0].entity_mappings.iter().all(|m| m.original.is_empty()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
