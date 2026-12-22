//! Native SQLCipher persistence for SkillPass ECC Suite (v2.43.0):
//! - `brain_memory_vault` (`ecc.memory.v1` immutable create-only memory with supersession & trust gate)
//! - `brain_instincts` (Continuous Learning v2.1 project-scoped instincts with confidence & promotion)
//! - `agent_control_sessions` & `agent_session_logs` (multi-session control-plane with monotonic cursor)
//! - `agent_harness_evals` (SHA-256 canonical config evaluation & promotion gate)

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{VaultManager, now_unix_ms};

pub const MEMORY_SCAN_BYTE_BUDGET: usize = 16 * 1024 * 1024; // 16 MiB bounded retrieval budget

pub fn init_ecc_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS brain_memory_vault (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'context',
            scope TEXT NOT NULL DEFAULT 'project',
            workspace_id TEXT NOT NULL DEFAULT '',
            trust TEXT NOT NULL DEFAULT 'unreviewed',
            status TEXT NOT NULL DEFAULT 'active',
            superseded_by TEXT NOT NULL DEFAULT '',
            source_harness TEXT NOT NULL DEFAULT 'skillpass',
            tags_json TEXT NOT NULL DEFAULT '[]',
            links_json TEXT NOT NULL DEFAULT '[]',
            provenance_json TEXT NOT NULL DEFAULT '{}',
            body_markdown TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bmv_scope_status
            ON brain_memory_vault(scope, status, workspace_id);
        CREATE INDEX IF NOT EXISTS idx_bmv_trust_updated
            ON brain_memory_vault(trust, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS brain_instincts (
            id TEXT PRIMARY KEY,
            trigger_pattern TEXT NOT NULL,
            action_guidance TEXT NOT NULL,
            domain TEXT NOT NULL DEFAULT 'workflow',
            scope TEXT NOT NULL DEFAULT 'project',
            project_id TEXT NOT NULL DEFAULT '',
            project_name TEXT NOT NULL DEFAULT '',
            confidence REAL NOT NULL DEFAULT 0.5,
            evidence_count INTEGER NOT NULL DEFAULT 1,
            seen_projects_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'active',
            promoted_to_skill_id TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'observation',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bi_scope_proj_status
            ON brain_instincts(scope, project_id, status);
        CREATE INDEX IF NOT EXISTS idx_bi_conf
            ON brain_instincts(confidence DESC);

        CREATE TABLE IF NOT EXISTS agent_control_sessions (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            agent_name TEXT NOT NULL,
            workspace_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            task_prompt TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'running',
            hook_profile TEXT NOT NULL DEFAULT 'standard',
            context_profile TEXT NOT NULL DEFAULT 'lean',
            worktree_path TEXT NOT NULL DEFAULT '',
            config_sha256 TEXT NOT NULL DEFAULT '',
            risk_peak REAL NOT NULL DEFAULT 0.0,
            token_estimate INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_acs_updated
            ON agent_control_sessions(updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS agent_session_logs (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            ts_ms INTEGER NOT NULL,
            kind TEXT NOT NULL DEFAULT 'stdout',
            content TEXT NOT NULL,
            risk_score REAL NOT NULL DEFAULT 0.0
        );
        CREATE INDEX IF NOT EXISTS idx_asl_session_seq
            ON agent_session_logs(session_id, seq);

        CREATE TABLE IF NOT EXISTS agent_harness_evals (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            config_sha256 TEXT NOT NULL,
            baseline_sha256 TEXT NOT NULL DEFAULT '',
            config_json TEXT NOT NULL,
            trace_ref TEXT NOT NULL DEFAULT '',
            evidence_ref TEXT NOT NULL DEFAULT '',
            score_candidate REAL NOT NULL DEFAULT 0.0,
            score_baseline REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'recorded',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ahe_agent_status
            ON agent_harness_evals(agent_id, status, created_at_ms DESC);
        ",
    )?;
    Ok(())
}

fn short_id(prefix: &str) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    format!("{prefix}_{}", &raw[..12])
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn contains_bidi_control_chars(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c,
            '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
        )
    })
}

fn sanitize_kind(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "context" | "decision" | "fact" | "handoff" | "lesson" | "note" | "preference"
        | "runbook" => raw.trim().to_ascii_lowercase(),
        _ => "context".to_string(),
    }
}

fn sanitize_scope(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "project" | "team" | "user" => raw.trim().to_ascii_lowercase(),
        _ => "project".to_string(),
    }
}

fn sanitize_instinct_domain(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "workflow" | "security" | "code-style" | "communication" | "files" | "compliance" => {
            raw.trim().to_ascii_lowercase()
        }
        _ => "workflow".to_string(),
    }
}

fn sanitize_hook_profile(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "minimal" | "standard" | "strict" => raw.trim().to_ascii_lowercase(),
        _ => "standard".to_string(),
    }
}

fn sanitize_context_profile(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "lean" | "full" => raw.trim().to_ascii_lowercase(),
        _ => "lean".to_string(),
    }
}

fn parse_string_vec(json: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(json).unwrap_or_default()
}

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for t in tags {
        let trimmed = t.trim().to_ascii_lowercase();
        if !trimmed.is_empty() && !out.contains(&trimmed) && out.len() < 32 {
            out.push(trimmed);
        }
    }
    out
}

// ============================================================================
// Memory Vault v2 (`ecc.memory.v1`)
// ============================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MemoryProvenanceDto {
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub created_at_ms: u64,
    #[serde(default)]
    pub reviewed_by: String,
    #[serde(default)]
    pub reviewed_at_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainMemoryEntryDto {
    pub schema: String,
    pub id: String,
    pub title: String,
    pub kind: String,
    pub scope: String,
    pub workspace_id: String,
    pub trust: String,
    pub status: String,
    pub superseded_by: String,
    pub source_harness: String,
    pub tags: Vec<String>,
    pub links: Vec<String>,
    pub provenance: MemoryProvenanceDto,
    pub body_markdown: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateMemoryEntryReq {
    pub title: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub source_harness: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub links: Vec<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub confidence: Option<f64>,
    pub body_markdown: String,
}

#[derive(Debug, Clone, Default)]
pub struct MemoryListFilter {
    pub query: Option<String>,
    pub scope: Option<String>,
    pub kind: Option<String>,
    pub trust: Option<String>,
    pub status: Option<String>,
    pub workspace_id: Option<String>,
    pub limit: usize,
}

fn row_to_memory(row: &rusqlite::Row<'_>) -> rusqlite::Result<BrainMemoryEntryDto> {
    let tags_json: String = row.get(9)?;
    let links_json: String = row.get(10)?;
    let prov_json: String = row.get(11)?;
    Ok(BrainMemoryEntryDto {
        schema: "ecc.memory.v1".to_string(),
        id: row.get(0)?,
        title: row.get(1)?,
        kind: row.get(2)?,
        scope: row.get(3)?,
        workspace_id: row.get(4)?,
        trust: row.get(5)?,
        status: row.get(6)?,
        superseded_by: row.get(7)?,
        source_harness: row.get(8)?,
        tags: parse_string_vec(&tags_json),
        links: parse_string_vec(&links_json),
        provenance: serde_json::from_str(&prov_json).unwrap_or_default(),
        body_markdown: row.get(12)?,
        created_at_ms: row.get::<_, i64>(13)?.max(0) as u64,
        updated_at_ms: row.get::<_, i64>(14)?.max(0) as u64,
    })
}

// ============================================================================
// Continuous Learning v2.1 — Project-Scoped Instincts
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainInstinctDto {
    pub id: String,
    pub trigger_pattern: String,
    pub action_guidance: String,
    pub domain: String,
    pub scope: String,
    pub project_id: String,
    pub project_name: String,
    pub confidence: f64,
    pub evidence_count: u32,
    pub seen_projects: Vec<String>,
    pub promotion_ready: bool,
    pub status: String,
    pub promoted_to_skill_id: String,
    pub source: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateInstinctReq {
    pub trigger_pattern: String,
    pub action_guidance: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default)]
    pub source: String,
}

fn row_to_instinct(row: &rusqlite::Row<'_>) -> rusqlite::Result<BrainInstinctDto> {
    let seen_json: String = row.get(9)?;
    let seen_projects = parse_string_vec(&seen_json);
    let scope: String = row.get(4)?;
    let status: String = row.get(10)?;
    let confidence: f64 = row.get(7)?;
    let promotion_ready =
        scope == "project" && status == "active" && (seen_projects.len() >= 2 || confidence >= 0.85);
    Ok(BrainInstinctDto {
        id: row.get(0)?,
        trigger_pattern: row.get(1)?,
        action_guidance: row.get(2)?,
        domain: row.get(3)?,
        scope,
        project_id: row.get(5)?,
        project_name: row.get(6)?,
        confidence,
        evidence_count: row.get::<_, i64>(8)?.max(1) as u32,
        seen_projects,
        promotion_ready,
        status,
        promoted_to_skill_id: row.get(11)?,
        source: row.get(12)?,
        created_at_ms: row.get::<_, i64>(13)?.max(0) as u64,
        updated_at_ms: row.get::<_, i64>(14)?.max(0) as u64,
    })
}

// ============================================================================
// ECC2 Control-Plane Sessions, Logs & Harness Evaluations
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentControlSessionDto {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub workspace_id: String,
    pub title: String,
    pub task_prompt: String,
    pub status: String,
    pub hook_profile: String,
    pub context_profile: String,
    pub worktree_path: String,
    pub config_sha256: String,
    pub risk_peak: f64,
    pub token_estimate: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateAgentControlSessionReq {
    pub agent_id: String,
    #[serde(default)]
    pub agent_name: String,
    #[serde(default)]
    pub workspace_id: String,
    pub title: String,
    #[serde(default)]
    pub task_prompt: String,
    #[serde(default)]
    pub hook_profile: String,
    #[serde(default)]
    pub context_profile: String,
    #[serde(default)]
    pub worktree_path: String,
    #[serde(default)]
    pub config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSessionLogDto {
    pub seq: i64,
    pub session_id: String,
    pub ts_ms: u64,
    pub kind: String,
    pub content: String,
    pub risk_score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentHarnessEvalDto {
    pub id: String,
    pub agent_id: String,
    pub config_sha256: String,
    pub baseline_sha256: String,
    pub config_json: String,
    pub trace_ref: String,
    pub evidence_ref: String,
    pub score_candidate: f64,
    pub score_baseline: f64,
    pub status: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RecordHarnessEvalReq {
    pub agent_id: String,
    pub config_json: String,
    #[serde(default)]
    pub baseline_sha256: String,
    #[serde(default)]
    pub trace_ref: String,
    #[serde(default)]
    pub evidence_ref: String,
    #[serde(default)]
    pub score_candidate: f64,
    #[serde(default)]
    pub score_baseline: f64,
}

fn row_to_control_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentControlSessionDto> {
    Ok(AgentControlSessionDto {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        agent_name: row.get(2)?,
        workspace_id: row.get(3)?,
        title: row.get(4)?,
        task_prompt: row.get(5)?,
        status: row.get(6)?,
        hook_profile: row.get(7)?,
        context_profile: row.get(8)?,
        worktree_path: row.get(9)?,
        config_sha256: row.get(10)?,
        risk_peak: row.get(11)?,
        token_estimate: row.get::<_, i64>(12)?.max(0) as u64,
        created_at_ms: row.get::<_, i64>(13)?.max(0) as u64,
        updated_at_ms: row.get::<_, i64>(14)?.max(0) as u64,
    })
}

fn row_to_eval(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentHarnessEvalDto> {
    Ok(AgentHarnessEvalDto {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        config_sha256: row.get(2)?,
        baseline_sha256: row.get(3)?,
        config_json: row.get(4)?,
        trace_ref: row.get(5)?,
        evidence_ref: row.get(6)?,
        score_candidate: row.get(7)?,
        score_baseline: row.get(8)?,
        status: row.get(9)?,
        created_at_ms: row.get::<_, i64>(10)?.max(0) as u64,
    })
}

impl VaultManager {
    // ------------------------------------------------------------------------
    // Memory Vault v2 (`ecc.memory.v1`)
    // ------------------------------------------------------------------------

    pub fn create_memory_entry(&self, req: &CreateMemoryEntryReq) -> Result<BrainMemoryEntryDto> {
        let title = req.title.trim();
        let body = req.body_markdown.trim();
        if title.is_empty() || title.chars().count() > 200 {
            bail!("Memory title must be 1..=200 characters");
        }
        if body.is_empty() {
            bail!("Memory body_markdown must not be empty");
        }
        if contains_bidi_control_chars(title) || contains_bidi_control_chars(body) {
            bail!("Rejected hidden Unicode bidirectional control characters");
        }

        let now = now_unix_ms();
        let id = short_id("mem");
        let kind = sanitize_kind(&req.kind);
        let scope = sanitize_scope(&req.scope);
        let workspace_id = req.workspace_id.trim().to_string();
        let source_harness = if req.source_harness.trim().is_empty() {
            "skillpass".to_string()
        } else {
            req.source_harness.trim().to_ascii_lowercase()
        };
        let tags = normalize_tags(&req.tags);
        let links: Vec<String> = req
            .links
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(64)
            .collect();
        let digest = sha256_hex(&format!("{title}\n{kind}\n{scope}\n{body}"));
        let provenance = MemoryProvenanceDto {
            source: if req.source.trim().is_empty() {
                "manual".to_string()
            } else {
                req.source.trim().to_string()
            },
            author: if req.author.trim().is_empty() {
                "local-user".to_string()
            } else {
                req.author.trim().to_string()
            },
            confidence: req.confidence.unwrap_or(0.75).clamp(0.0, 1.0),
            sha256: digest,
            created_at_ms: now,
            reviewed_by: String::new(),
            reviewed_at_ms: None,
        };

        let tags_json = serde_json::to_string(&tags)?;
        let links_json = serde_json::to_string(&links)?;
        let prov_json = serde_json::to_string(&provenance)?;

        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        // Create-only: NEVER overwrites an existing memory ID.
        // Every new memory entry ALWAYS starts as trust = 'unreviewed'.
        conn.execute(
            "INSERT INTO brain_memory_vault (
                id, title, kind, scope, workspace_id, trust, status, superseded_by,
                source_harness, tags_json, links_json, provenance_json, body_markdown,
                created_at_ms, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, 'unreviewed', 'active', '', ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            params![
                id,
                title,
                kind,
                scope,
                workspace_id,
                source_harness,
                tags_json,
                links_json,
                prov_json,
                body,
                now as i64
            ],
        )?;

        Ok(BrainMemoryEntryDto {
            schema: "ecc.memory.v1".to_string(),
            id,
            title: title.to_string(),
            kind,
            scope,
            workspace_id,
            trust: "unreviewed".to_string(),
            status: "active".to_string(),
            superseded_by: String::new(),
            source_harness,
            tags,
            links,
            provenance,
            body_markdown: body.to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn get_memory_entry(&self, id: &str) -> Result<Option<BrainMemoryEntryDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.query_row(
            "SELECT id, title, kind, scope, workspace_id, trust, status, superseded_by,
                    source_harness, tags_json, links_json, provenance_json, body_markdown,
                    created_at_ms, updated_at_ms
             FROM brain_memory_vault WHERE id = ?1",
            params![id],
            row_to_memory,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_memory_entries(
        &self,
        filter: &MemoryListFilter,
    ) -> Result<(Vec<BrainMemoryEntryDto>, bool)> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let limit = filter.limit.clamp(1, 500) as i64;
        let mut stmt = conn.prepare(
            "SELECT id, title, kind, scope, workspace_id, trust, status, superseded_by,
                    source_harness, tags_json, links_json, provenance_json, body_markdown,
                    created_at_ms, updated_at_ms
             FROM brain_memory_vault
             ORDER BY updated_at_ms DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.max(200)], row_to_memory)?;
        let q = filter
            .query
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        let mut out = Vec::new();
        let mut bytes_used = 0usize;
        let mut truncated = false;

        for r in rows {
            let item = r?;
            if let Some(ref sc) = filter.scope
                && !sc.is_empty()
                && sc != "all"
                && !item.scope.eq_ignore_ascii_case(sc)
            {
                continue;
            }
            if let Some(ref k) = filter.kind
                && !k.is_empty()
                && k != "all"
                && !item.kind.eq_ignore_ascii_case(k)
            {
                continue;
            }
            if let Some(ref t) = filter.trust
                && !t.is_empty()
                && t != "all"
                && !item.trust.eq_ignore_ascii_case(t)
            {
                continue;
            }
            if let Some(ref st) = filter.status
                && !st.is_empty()
                && st != "all"
                && !item.status.eq_ignore_ascii_case(st)
            {
                continue;
            }
            if let Some(ref ws) = filter.workspace_id
                && !ws.is_empty()
                && item.scope == "project"
                && !item.workspace_id.is_empty()
                && item.workspace_id != *ws
            {
                continue;
            }
            if let Some(ref needle) = q {
                let hay = format!(
                    "{} {} {} {}",
                    item.title,
                    item.body_markdown,
                    item.tags.join(" "),
                    item.source_harness
                )
                .to_ascii_lowercase();
                if !hay.contains(needle) {
                    continue;
                }
            }

            let entry_bytes = item.body_markdown.len() + item.title.len();
            if bytes_used.saturating_add(entry_bytes) > MEMORY_SCAN_BYTE_BUDGET {
                truncated = true;
                break;
            }
            bytes_used += entry_bytes;
            out.push(item);
            if out.len() >= filter.limit.clamp(1, 500) {
                break;
            }
        }
        Ok((out, truncated))
    }

    pub fn supersede_memory_entry(
        &self,
        old_id: &str,
        req: &CreateMemoryEntryReq,
    ) -> Result<(BrainMemoryEntryDto, BrainMemoryEntryDto)> {
        let mut old = self
            .get_memory_entry(old_id)?
            .with_context(|| format!("Memory entry '{old_id}' not found"))?;
        let mut linked_req = req.clone();
        if !linked_req.links.iter().any(|l| l == old_id) {
            linked_req.links.push(old_id.to_string());
        }
        if linked_req.kind.trim().is_empty() {
            linked_req.kind = old.kind.clone();
        }
        if linked_req.scope.trim().is_empty() {
            linked_req.scope = old.scope.clone();
        }
        if linked_req.workspace_id.trim().is_empty() {
            linked_req.workspace_id = old.workspace_id.clone();
        }
        let created = self.create_memory_entry(&linked_req)?;
        let now = now_unix_ms();
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "UPDATE brain_memory_vault
             SET status = 'superseded', superseded_by = ?1, updated_at_ms = ?2
             WHERE id = ?3",
            params![created.id, now as i64, old_id],
        )?;
        old.status = "superseded".to_string();
        old.superseded_by = created.id.clone();
        old.updated_at_ms = now;
        Ok((old, created))
    }

    pub fn review_memory_entry(
        &self,
        id: &str,
        decision: &str,
        reviewer: &str,
    ) -> Result<Option<BrainMemoryEntryDto>> {
        let trust = match decision.trim().to_ascii_lowercase().as_str() {
            "reviewed" | "approve" | "approved" => "reviewed",
            "rejected" | "reject" => "rejected",
            other => bail!("Invalid review decision '{other}' (expected reviewed|rejected)"),
        };
        let Some(mut item) = self.get_memory_entry(id)? else {
            return Ok(None);
        };
        let now = now_unix_ms();
        item.trust = trust.to_string();
        if trust == "rejected" {
            item.status = "rejected".to_string();
        }
        item.provenance.reviewed_by = if reviewer.trim().is_empty() {
            "owner".to_string()
        } else {
            reviewer.trim().to_string()
        };
        item.provenance.reviewed_at_ms = Some(now);
        item.updated_at_ms = now;
        let prov_json = serde_json::to_string(&item.provenance)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "UPDATE brain_memory_vault
             SET trust = ?1, status = ?2, provenance_json = ?3, updated_at_ms = ?4
             WHERE id = ?5",
            params![item.trust, item.status, prov_json, now as i64, id],
        )?;
        Ok(Some(item))
    }

    // ------------------------------------------------------------------------
    // Continuous Learning v2.1 — Project-Scoped Instincts
    // ------------------------------------------------------------------------

    pub fn create_or_merge_instinct(&self, req: &CreateInstinctReq) -> Result<BrainInstinctDto> {
        let trigger = req.trigger_pattern.trim();
        let action = req.action_guidance.trim();
        if trigger.is_empty() || action.is_empty() {
            bail!("trigger_pattern and action_guidance are required");
        }
        if contains_bidi_control_chars(trigger) || contains_bidi_control_chars(action) {
            bail!("Rejected hidden Unicode bidirectional control characters");
        }
        let domain = sanitize_instinct_domain(&req.domain);
        let scope = if req.scope.trim().eq_ignore_ascii_case("global") {
            "global".to_string()
        } else {
            "project".to_string()
        };
        let project_id = req.project_id.trim().to_string();
        let project_name = if req.project_name.trim().is_empty() {
            project_id.clone()
        } else {
            req.project_name.trim().to_string()
        };
        let now = now_unix_ms();

        // Check for existing instinct with same normalized trigger + scope + project_id
        let existing = {
            let conn = self
                .conn
                .lock()
                .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.query_row(
                "SELECT id, trigger_pattern, action_guidance, domain, scope, project_id,
                        project_name, confidence, evidence_count, seen_projects_json,
                        status, promoted_to_skill_id, source, created_at_ms, updated_at_ms
                 FROM brain_instincts
                 WHERE LOWER(trigger_pattern) = LOWER(?1)
                   AND scope = ?2
                   AND project_id = ?3
                 LIMIT 1",
                params![trigger, scope, project_id],
                row_to_instinct,
            )
            .optional()?
        };

        if let Some(mut inst) = existing {
            inst.evidence_count += 1;
            inst.confidence = (inst.confidence + 0.06).clamp(0.1, 0.95);
            if !project_id.is_empty() && !inst.seen_projects.contains(&project_id) {
                inst.seen_projects.push(project_id);
            }
            inst.updated_at_ms = now;
            inst.promotion_ready = inst.scope == "project"
                && inst.status == "active"
                && (inst.seen_projects.len() >= 2 || inst.confidence >= 0.85);
            let seen_json = serde_json::to_string(&inst.seen_projects)?;
            let conn = self
                .conn
                .lock()
                .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.execute(
                "UPDATE brain_instincts
                 SET action_guidance = ?1, confidence = ?2, evidence_count = ?3,
                     seen_projects_json = ?4, updated_at_ms = ?5
                 WHERE id = ?6",
                params![
                    action,
                    inst.confidence,
                    inst.evidence_count as i64,
                    seen_json,
                    now as i64,
                    inst.id
                ],
            )?;
            inst.action_guidance = action.to_string();
            return Ok(inst);
        }

        let id = short_id("inst");
        let confidence = req.confidence.unwrap_or(0.55).clamp(0.3, 0.95);
        let seen_projects = if project_id.is_empty() {
            Vec::new()
        } else {
            vec![project_id.clone()]
        };
        let seen_json = serde_json::to_string(&seen_projects)?;
        let source = if req.source.trim().is_empty() {
            "observation".to_string()
        } else {
            req.source.trim().to_string()
        };
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO brain_instincts (
                id, trigger_pattern, action_guidance, domain, scope, project_id, project_name,
                confidence, evidence_count, seen_projects_json, status, promoted_to_skill_id,
                source, created_at_ms, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, 'active', '', ?10, ?11, ?11)",
            params![
                id,
                trigger,
                action,
                domain,
                scope,
                project_id,
                project_name,
                confidence,
                seen_json,
                source,
                now as i64
            ],
        )?;
        Ok(BrainInstinctDto {
            id,
            trigger_pattern: trigger.to_string(),
            action_guidance: action.to_string(),
            domain,
            scope: scope.clone(),
            project_id,
            project_name,
            confidence,
            evidence_count: 1,
            seen_projects,
            promotion_ready: scope == "project" && confidence >= 0.85,
            status: "active".to_string(),
            promoted_to_skill_id: String::new(),
            source,
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn list_instincts(
        &self,
        scope: Option<&str>,
        project_id: Option<&str>,
        domain: Option<&str>,
        status: Option<&str>,
    ) -> Result<Vec<BrainInstinctDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, trigger_pattern, action_guidance, domain, scope, project_id,
                    project_name, confidence, evidence_count, seen_projects_json,
                    status, promoted_to_skill_id, source, created_at_ms, updated_at_ms
             FROM brain_instincts
             ORDER BY confidence DESC, updated_at_ms DESC
             LIMIT 300",
        )?;
        let rows = stmt.query_map([], row_to_instinct)?;
        let mut out = Vec::new();
        for r in rows {
            let item = r?;
            if let Some(sc) = scope
                && !sc.is_empty()
                && sc != "all"
                && !item.scope.eq_ignore_ascii_case(sc)
            {
                continue;
            }
            if let Some(pid) = project_id
                && !pid.is_empty()
                && item.scope == "project"
                && item.project_id != pid
            {
                continue;
            }
            if let Some(dom) = domain
                && !dom.is_empty()
                && dom != "all"
                && !item.domain.eq_ignore_ascii_case(dom)
            {
                continue;
            }
            if let Some(st) = status
                && !st.is_empty()
                && st != "all"
                && !item.status.eq_ignore_ascii_case(st)
            {
                continue;
            }
            out.push(item);
        }
        Ok(out)
    }

    pub fn reinforce_instinct(
        &self,
        id: &str,
        positive: bool,
        project_id: Option<&str>,
    ) -> Result<Option<BrainInstinctDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let Some(mut inst) = conn
            .query_row(
                "SELECT id, trigger_pattern, action_guidance, domain, scope, project_id,
                        project_name, confidence, evidence_count, seen_projects_json,
                        status, promoted_to_skill_id, source, created_at_ms, updated_at_ms
                 FROM brain_instincts WHERE id = ?1",
                params![id],
                row_to_instinct,
            )
            .optional()?
        else {
            return Ok(None);
        };
        let delta = if positive { 0.08 } else { -0.12 };
        inst.confidence = (inst.confidence + delta).clamp(0.1, 0.98);
        inst.evidence_count = inst.evidence_count.saturating_add(1);
        if let Some(pid) = project_id {
            let clean = pid.trim();
            if !clean.is_empty() && !inst.seen_projects.iter().any(|p| p == clean) {
                inst.seen_projects.push(clean.to_string());
            }
        }
        let now = now_unix_ms();
        inst.updated_at_ms = now;
        inst.promotion_ready = inst.scope == "project"
            && inst.status == "active"
            && (inst.seen_projects.len() >= 2 || inst.confidence >= 0.85);
        let seen_json = serde_json::to_string(&inst.seen_projects)?;
        conn.execute(
            "UPDATE brain_instincts
             SET confidence = ?1, evidence_count = ?2, seen_projects_json = ?3, updated_at_ms = ?4
             WHERE id = ?5",
            params![
                inst.confidence,
                inst.evidence_count as i64,
                seen_json,
                now as i64,
                id
            ],
        )?;
        Ok(Some(inst))
    }

    pub fn promote_instinct(
        &self,
        id: &str,
        target: &str,
        skill_id: Option<&str>,
    ) -> Result<Option<BrainInstinctDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let Some(mut inst) = conn
            .query_row(
                "SELECT id, trigger_pattern, action_guidance, domain, scope, project_id,
                        project_name, confidence, evidence_count, seen_projects_json,
                        status, promoted_to_skill_id, source, created_at_ms, updated_at_ms
                 FROM brain_instincts WHERE id = ?1",
                params![id],
                row_to_instinct,
            )
            .optional()?
        else {
            return Ok(None);
        };
        let now = now_unix_ms();
        match target.trim().to_ascii_lowercase().as_str() {
            "skill" => {
                inst.status = "promoted".to_string();
                inst.scope = "global".to_string();
                inst.promoted_to_skill_id = skill_id.unwrap_or("").to_string();
            }
            _ => {
                inst.scope = "global".to_string();
                inst.status = "active".to_string();
            }
        }
        inst.promotion_ready = false;
        inst.updated_at_ms = now;
        conn.execute(
            "UPDATE brain_instincts
             SET scope = ?1, status = ?2, promoted_to_skill_id = ?3, updated_at_ms = ?4
             WHERE id = ?5",
            params![
                inst.scope,
                inst.status,
                inst.promoted_to_skill_id,
                now as i64,
                id
            ],
        )?;
        Ok(Some(inst))
    }

    pub fn delete_instinct(&self, id: &str) -> Result<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let affected = conn.execute("DELETE FROM brain_instincts WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    // ------------------------------------------------------------------------
    // ECC2 Control-Plane Sessions & Monotonic Cursor Log Stream
    // ------------------------------------------------------------------------

    pub fn create_agent_control_session(
        &self,
        req: &CreateAgentControlSessionReq,
    ) -> Result<AgentControlSessionDto> {
        let agent_id = req.agent_id.trim();
        let title = req.title.trim();
        if agent_id.is_empty() || title.is_empty() {
            bail!("agent_id and title are required");
        }
        let now = now_unix_ms();
        let id = short_id("sess");
        let agent_name = if req.agent_name.trim().is_empty() {
            agent_id.to_string()
        } else {
            req.agent_name.trim().to_string()
        };
        let hook_profile = sanitize_hook_profile(&req.hook_profile);
        let context_profile = sanitize_context_profile(&req.context_profile);
        let config_sha256 = sha256_hex(if req.config_json.trim().is_empty() {
            "{}"
        } else {
            req.config_json.trim()
        });
        let token_estimate = (req.task_prompt.len() / 4) as u64;
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO agent_control_sessions (
                id, agent_id, agent_name, workspace_id, title, task_prompt, status,
                hook_profile, context_profile, worktree_path, config_sha256,
                risk_peak, token_estimate, created_at_ms, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'running', ?7, ?8, ?9, ?10, 0.0, ?11, ?12, ?12)",
            params![
                id,
                agent_id,
                agent_name,
                req.workspace_id.trim(),
                title,
                req.task_prompt.trim(),
                hook_profile,
                context_profile,
                req.worktree_path.trim(),
                config_sha256,
                token_estimate as i64,
                now as i64
            ],
        )?;
        Ok(AgentControlSessionDto {
            id,
            agent_id: agent_id.to_string(),
            agent_name,
            workspace_id: req.workspace_id.trim().to_string(),
            title: title.to_string(),
            task_prompt: req.task_prompt.trim().to_string(),
            status: "running".to_string(),
            hook_profile,
            context_profile,
            worktree_path: req.worktree_path.trim().to_string(),
            config_sha256,
            risk_peak: 0.0,
            token_estimate,
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn get_agent_control_session(&self, id: &str) -> Result<Option<AgentControlSessionDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.query_row(
            "SELECT id, agent_id, agent_name, workspace_id, title, task_prompt, status,
                    hook_profile, context_profile, worktree_path, config_sha256,
                    risk_peak, token_estimate, created_at_ms, updated_at_ms
             FROM agent_control_sessions WHERE id = ?1",
            params![id],
            row_to_control_session,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_agent_control_sessions(&self, limit: usize) -> Result<Vec<AgentControlSessionDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, agent_name, workspace_id, title, task_prompt, status,
                    hook_profile, context_profile, worktree_path, config_sha256,
                    risk_peak, token_estimate, created_at_ms, updated_at_ms
             FROM agent_control_sessions
             ORDER BY updated_at_ms DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 200) as i64], row_to_control_session)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn update_agent_control_session_status(
        &self,
        id: &str,
        status: &str,
    ) -> Result<Option<AgentControlSessionDto>> {
        let norm = match status.trim().to_ascii_lowercase().as_str() {
            "running" | "resume" | "start" => "running",
            "paused" | "pause" => "paused",
            "completed" | "complete" => "completed",
            "stopped" | "stop" => "stopped",
            "failed" | "fail" => "failed",
            other => bail!("Invalid session status '{other}'"),
        };
        let now = now_unix_ms();
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let affected = conn.execute(
            "UPDATE agent_control_sessions SET status = ?1, updated_at_ms = ?2 WHERE id = ?3",
            params![norm, now as i64, id],
        )?;
        drop(conn);
        if affected == 0 {
            return Ok(None);
        }
        self.get_agent_control_session(id)
    }

    pub fn append_agent_session_log(
        &self,
        session_id: &str,
        kind: &str,
        content: &str,
        risk_score: f64,
    ) -> Result<AgentSessionLogDto> {
        let now = now_unix_ms();
        let k = match kind.trim().to_ascii_lowercase().as_str() {
            "stdout" | "tool_call" | "risk" | "system" => kind.trim().to_ascii_lowercase(),
            _ => "stdout".to_string(),
        };
        let score = risk_score.clamp(0.0, 1.0);
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO agent_session_logs (session_id, ts_ms, kind, content, risk_score)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![session_id, now as i64, k, content, score],
        )?;
        let seq = conn.last_insert_rowid();
        let est_tokens = (content.len() / 4) as i64;
        conn.execute(
            "UPDATE agent_control_sessions
             SET risk_peak = MAX(risk_peak, ?1),
                 token_estimate = token_estimate + ?2,
                 updated_at_ms = ?3
             WHERE id = ?4",
            params![score, est_tokens, now as i64, session_id],
        )?;
        Ok(AgentSessionLogDto {
            seq,
            session_id: session_id.to_string(),
            ts_ms: now,
            kind: k,
            content: content.to_string(),
            risk_score: score,
        })
    }

    pub fn read_agent_session_logs_after(
        &self,
        session_id: &str,
        after_seq: i64,
        limit: usize,
    ) -> Result<Vec<AgentSessionLogDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT seq, session_id, ts_ms, kind, content, risk_score
             FROM agent_session_logs
             WHERE session_id = ?1 AND seq > ?2
             ORDER BY seq ASC
             LIMIT ?3",
        )?;
        let rows = stmt.query_map(
            params![session_id, after_seq, limit.clamp(1, 500) as i64],
            |row| {
                Ok(AgentSessionLogDto {
                    seq: row.get(0)?,
                    session_id: row.get(1)?,
                    ts_ms: row.get::<_, i64>(2)?.max(0) as u64,
                    kind: row.get(3)?,
                    content: row.get(4)?,
                    risk_score: row.get(5)?,
                })
            },
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // ------------------------------------------------------------------------
    // Deterministic Harness Eval & Promotion Gate
    // ------------------------------------------------------------------------

    pub fn record_agent_harness_eval(
        &self,
        req: &RecordHarnessEvalReq,
    ) -> Result<AgentHarnessEvalDto> {
        let agent_id = req.agent_id.trim();
        if agent_id.is_empty() {
            bail!("agent_id is required");
        }
        let raw_cfg = if req.config_json.trim().is_empty() {
            "{}"
        } else {
            req.config_json.trim()
        };
        let canonical = match serde_json::from_str::<serde_json::Value>(raw_cfg) {
            Ok(v) => serde_json::to_string(&v)?,
            Err(_) => raw_cfg.to_string(),
        };
        let config_sha256 = sha256_hex(&canonical);
        let id = short_id("eval");
        let now = now_unix_ms();
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO agent_harness_evals (
                id, agent_id, config_sha256, baseline_sha256, config_json,
                trace_ref, evidence_ref, score_candidate, score_baseline, status, created_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'recorded', ?10)",
            params![
                id,
                agent_id,
                config_sha256,
                req.baseline_sha256.trim(),
                canonical,
                req.trace_ref.trim(),
                req.evidence_ref.trim(),
                req.score_candidate.clamp(0.0, 100.0),
                req.score_baseline.clamp(0.0, 100.0),
                now as i64
            ],
        )?;
        Ok(AgentHarnessEvalDto {
            id,
            agent_id: agent_id.to_string(),
            config_sha256,
            baseline_sha256: req.baseline_sha256.trim().to_string(),
            config_json: canonical,
            trace_ref: req.trace_ref.trim().to_string(),
            evidence_ref: req.evidence_ref.trim().to_string(),
            score_candidate: req.score_candidate.clamp(0.0, 100.0),
            score_baseline: req.score_baseline.clamp(0.0, 100.0),
            status: "recorded".to_string(),
            created_at_ms: now,
        })
    }

    pub fn activate_agent_harness_eval(&self, id: &str) -> Result<Option<AgentHarnessEvalDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let Some(mut target) = conn
            .query_row(
                "SELECT id, agent_id, config_sha256, baseline_sha256, config_json,
                        trace_ref, evidence_ref, score_candidate, score_baseline, status, created_at_ms
                 FROM agent_harness_evals WHERE id = ?1",
                params![id],
                row_to_eval,
            )
            .optional()?
        else {
            return Ok(None);
        };
        conn.execute(
            "UPDATE agent_harness_evals SET status = 'recorded' WHERE agent_id = ?1 AND status = 'active'",
            params![target.agent_id],
        )?;
        conn.execute(
            "UPDATE agent_harness_evals SET status = 'active' WHERE id = ?1",
            params![id],
        )?;
        target.status = "active".to_string();
        Ok(Some(target))
    }

    pub fn list_agent_harness_evals(
        &self,
        agent_id: Option<&str>,
    ) -> Result<Vec<AgentHarnessEvalDto>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, config_sha256, baseline_sha256, config_json,
                    trace_ref, evidence_ref, score_candidate, score_baseline, status, created_at_ms
             FROM agent_harness_evals
             ORDER BY created_at_ms DESC
             LIMIT 100",
        )?;
        let rows = stmt.query_map([], row_to_eval)?;
        let mut out = Vec::new();
        for r in rows {
            let item = r?;
            if let Some(aid) = agent_id
                && !aid.is_empty()
                && item.agent_id != aid
            {
                continue;
            }
            out.push(item);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault() -> VaultManager {
        let dir = std::env::temp_dir().join(format!("sp_ecc_vault_test_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        VaultManager::open(dir).unwrap()
    }

    #[test]
    fn memory_vault_is_create_only_unreviewed_and_supersedes_cleanly() {
        let vault = temp_vault();
        let m1 = vault
            .create_memory_entry(&CreateMemoryEntryReq {
                title: "Billing export path".into(),
                kind: "decision".into(),
                scope: "project".into(),
                workspace_id: "ws-1".into(),
                body_markdown: "Always export invoices to /Finance/2026".into(),
                tags: vec!["Finance".into(), "finance".into()],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(m1.trust, "unreviewed");
        assert_eq!(m1.status, "active");
        assert_eq!(m1.tags, vec!["finance".to_string()]);
        assert_eq!(m1.provenance.sha256.len(), 64);

        let (old, m2) = vault
            .supersede_memory_entry(
                &m1.id,
                &CreateMemoryEntryReq {
                    title: "Billing export path v2".into(),
                    body_markdown: "Export invoices to /Finance/2026/EU".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(old.status, "superseded");
        assert_eq!(old.superseded_by, m2.id);
        assert_eq!(m2.trust, "unreviewed");
        assert!(m2.links.contains(&m1.id));

        let reviewed = vault
            .review_memory_entry(&m2.id, "reviewed", "istvan")
            .unwrap()
            .unwrap();
        assert_eq!(reviewed.trust, "reviewed");
        assert_eq!(reviewed.provenance.reviewed_by, "istvan");

        let bidi_err = vault.create_memory_entry(&CreateMemoryEntryReq {
            title: "Safe title".into(),
            body_markdown: format!("bad {} text", '\u{202E}'),
            ..Default::default()
        });
        assert!(bidi_err.is_err());
    }

    #[test]
    fn instincts_reinforce_track_projects_and_promote() {
        let vault = temp_vault();
        let inst = vault
            .create_or_merge_instinct(&CreateInstinctReq {
                trigger_pattern: "when committing invoice changes".into(),
                action_guidance: "run privacy scan first".into(),
                domain: "security".into(),
                scope: "project".into(),
                project_id: "proj-a".into(),
                project_name: "Alpha".into(),
                confidence: Some(0.55),
                ..Default::default()
            })
            .unwrap();
        assert!(!inst.promotion_ready);

        let r1 = vault
            .reinforce_instinct(&inst.id, true, Some("proj-b"))
            .unwrap()
            .unwrap();
        assert_eq!(r1.seen_projects.len(), 2);
        assert!(r1.promotion_ready);
        assert!(r1.confidence > inst.confidence);

        let promoted = vault
            .promote_instinct(&inst.id, "global", None)
            .unwrap()
            .unwrap();
        assert_eq!(promoted.scope, "global");
    }

    #[test]
    fn control_sessions_monotonic_cursor_and_harness_eval() {
        let vault = temp_vault();
        let sess = vault
            .create_agent_control_session(&CreateAgentControlSessionReq {
                agent_id: "agent-local".into(),
                title: "Refactor audit".into(),
                hook_profile: "strict".into(),
                context_profile: "lean".into(),
                ..Default::default()
            })
            .unwrap();
        let l1 = vault
            .append_agent_session_log(&sess.id, "system", "started", 0.1)
            .unwrap();
        let l2 = vault
            .append_agent_session_log(&sess.id, "risk", "checked config", 0.42)
            .unwrap();
        assert!(l2.seq > l1.seq);

        let after_first = vault.read_agent_session_logs_after(&sess.id, l1.seq, 50).unwrap();
        assert_eq!(after_first.len(), 1);
        assert_eq!(after_first[0].seq, l2.seq);

        let paused = vault
            .update_agent_control_session_status(&sess.id, "pause")
            .unwrap()
            .unwrap();
        assert_eq!(paused.status, "paused");
        assert!((paused.risk_peak - 0.42).abs() < 1e-6);

        let ev = vault
            .record_agent_harness_eval(&RecordHarnessEvalReq {
                agent_id: "agent-local".into(),
                config_json: r#"{"b":2,"a":1}"#.into(),
                score_candidate: 91.0,
                score_baseline: 84.0,
                ..Default::default()
            })
            .unwrap();
        let act = vault.activate_agent_harness_eval(&ev.id).unwrap().unwrap();
        assert_eq!(act.status, "active");
    }
}
