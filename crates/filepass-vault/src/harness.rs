use anyhow::{Result, bail};
use rand::RngCore;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use crate::ecc::sha256_hex;
use uuid::Uuid;

use crate::VaultManager;

fn now_i64_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}



pub fn default_sla_ms_for_severity(severity: &str) -> i64 {
    match severity.trim().to_ascii_lowercase().as_str() {
        "critical" => 30 * 60_000,
        "high" => 2 * 3_600_000,
        "low" => 24 * 3_600_000,
        _ => 4 * 3_600_000,
    }
}

pub fn init_harness_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS project_task_escalations (
            id                  TEXT PRIMARY KEY,
            project_id          TEXT NOT NULL,
            task_id             TEXT NOT NULL,
            session_id          TEXT NOT NULL,
            agent_id            TEXT NOT NULL,
            category            TEXT NOT NULL,
            severity            TEXT NOT NULL,
            question_title      TEXT NOT NULL,
            context_summary     TEXT NOT NULL,
            options_json        TEXT NOT NULL DEFAULT '[]',
            requested_schema    TEXT,
            diff_preview_ref    TEXT,
            blocking            INTEGER NOT NULL DEFAULT 1,
            routed_to_user_id   TEXT NOT NULL,
            substitute_user_id  TEXT,
            dispatched_by_user_id TEXT NOT NULL DEFAULT '',
            content_hash_blake3 TEXT,
            status              TEXT NOT NULL DEFAULT 'pending',
            sla_due_at_ms       INTEGER NOT NULL,
            resolved_by_user_id TEXT,
            answer_json         TEXT,
            resolved_channel    TEXT,
            created_at_ms       INTEGER NOT NULL,
            resolved_at_ms      INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_esc_owner_status
            ON project_task_escalations(routed_to_user_id, status, sla_due_at_ms);
        CREATE INDEX IF NOT EXISTS idx_esc_task
            ON project_task_escalations(task_id, status);

        CREATE TABLE IF NOT EXISTS agent_harness_threads (
            id                  TEXT PRIMARY KEY,
            task_id             TEXT NOT NULL,
            project_id          TEXT NOT NULL,
            agent_id            TEXT NOT NULL,
            driver_kind         TEXT NOT NULL,
            external_thread_id  TEXT,
            worktree_path       TEXT,
            worktree_branch     TEXT,
            run_state           TEXT NOT NULL,
            step_index          INTEGER NOT NULL DEFAULT 0,
            step_total          INTEGER NOT NULL DEFAULT 0,
            status_text         TEXT,
            checkpoint_json     TEXT,
            input_tokens        INTEGER NOT NULL DEFAULT 0,
            output_tokens       INTEGER NOT NULL DEFAULT 0,
            cost_usd_cents      INTEGER NOT NULL DEFAULT 0,
            strike_count        INTEGER NOT NULL DEFAULT 0,
            updated_at_ms       INTEGER NOT NULL,
            created_at_ms       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_harness_task
            ON agent_harness_threads(task_id, run_state);

        CREATE TABLE IF NOT EXISTS project_task_verifications (
            id                  TEXT PRIMARY KEY,
            task_id             TEXT NOT NULL,
            thread_id           TEXT NOT NULL,
            profile_kind        TEXT NOT NULL,
            command_or_rule     TEXT NOT NULL,
            exit_code           INTEGER,
            passed              INTEGER NOT NULL,
            summary_text        TEXT NOT NULL,
            output_spill_ref    TEXT,
            executed_at_ms      INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_verif_task
            ON project_task_verifications(task_id, executed_at_ms);

        CREATE TABLE IF NOT EXISTS harness_scoped_mcp_tokens (
            token_hash_sha256   TEXT PRIMARY KEY,
            task_id             TEXT NOT NULL,
            project_id          TEXT NOT NULL,
            agent_id            TEXT NOT NULL,
            session_id          TEXT NOT NULL,
            scope               TEXT NOT NULL,
            expires_at_ms       INTEGER NOT NULL,
            revoked_at_ms       INTEGER,
            created_at_ms       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_scoped_tok_task
            ON harness_scoped_mcp_tokens(task_id, revoked_at_ms);
        ",
    )?;
    let _ = conn.execute(
        "ALTER TABLE project_task_escalations ADD COLUMN dispatched_by_user_id TEXT NOT NULL DEFAULT ''",
        [],
    );
    crate::swarm_s1::init_swarm_s1_schema(conn)?;
    Ok(())
}

// =========================================================================
// DTOs
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EscalationOptionDto {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectTaskEscalationDto {
    pub id: String,
    pub project_id: String,
    pub task_id: String,
    pub session_id: String,
    pub agent_id: String,
    pub category: String,
    pub severity: String,
    pub question_title: String,
    pub context_summary: String,
    #[serde(default)]
    pub options: Vec<EscalationOptionDto>,
    #[serde(default)]
    pub requested_schema: Option<String>,
    #[serde(default)]
    pub diff_preview_ref: Option<String>,
    #[serde(default = "default_true_bool")]
    pub blocking: bool,
    pub routed_to_user_id: String,
    #[serde(default)]
    pub substitute_user_id: Option<String>,
    #[serde(default)]
    pub dispatched_by_user_id: String,
    #[serde(default)]
    pub content_hash_blake3: Option<String>,
    pub status: String,
    pub sla_due_at_ms: i64,
    #[serde(default)]
    pub resolved_by_user_id: Option<String>,
    #[serde(default)]
    pub answer_json: Option<String>,
    #[serde(default)]
    pub resolved_channel: Option<String>,
    pub created_at_ms: i64,
    #[serde(default)]
    pub resolved_at_ms: Option<i64>,
}

fn default_true_bool() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EscalationRoutingResult {
    pub routed_to_user_id: String,
    pub substitute_user_id: Option<String>,
    pub reason: String,
    pub requires_maker_checker: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateEscalationReq {
    pub project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub agent_id: String,
    pub category: String,
    #[serde(default = "default_severity")]
    pub severity: String,
    pub question_title: String,
    #[serde(default)]
    pub context_summary: String,
    #[serde(default)]
    pub options: Vec<EscalationOptionDto>,
    #[serde(default)]
    pub requested_schema: Option<String>,
    #[serde(default)]
    pub diff_preview_ref: Option<String>,
    #[serde(default = "default_true_bool")]
    pub blocking: bool,
    #[serde(default)]
    pub routed_to_user_id: String,
    #[serde(default)]
    pub substitute_user_id: Option<String>,
    #[serde(default)]
    pub dispatched_by_user_id: String,
    #[serde(default)]
    pub content_hash_blake3: Option<String>,
    #[serde(default)]
    pub sla_due_at_ms: Option<i64>,
}

fn default_severity() -> String {
    "normal".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ResolveEscalationReq {
    #[serde(default)]
    pub resolved_by_user_id: String,
    #[serde(default)]
    pub option_id: Option<String>,
    #[serde(default)]
    pub free_text: Option<String>,
    #[serde(default)]
    pub answer_json: Option<String>,
    #[serde(default)]
    pub resolved_channel: String,
    #[serde(default)]
    pub maker_user_id: Option<String>,
    #[serde(default)]
    pub expected_content_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentHarnessThreadDto {
    pub id: String,
    pub task_id: String,
    pub project_id: String,
    pub agent_id: String,
    pub driver_kind: String,
    #[serde(default)]
    pub external_thread_id: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    pub run_state: String,
    pub step_index: i64,
    pub step_total: i64,
    #[serde(default)]
    pub status_text: Option<String>,
    #[serde(default)]
    pub checkpoint_json: Option<String>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_usd_cents: i64,
    pub strike_count: i64,
    pub updated_at_ms: i64,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertHarnessThreadReq {
    #[serde(default)]
    pub id: Option<String>,
    pub task_id: String,
    pub project_id: String,
    pub agent_id: String,
    #[serde(default = "default_driver_kind")]
    pub driver_kind: String,
    #[serde(default)]
    pub external_thread_id: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default = "default_run_state")]
    pub run_state: String,
    #[serde(default)]
    pub step_index: i64,
    #[serde(default)]
    pub step_total: i64,
    #[serde(default)]
    pub status_text: Option<String>,
    #[serde(default)]
    pub checkpoint_json: Option<String>,
    #[serde(default)]
    pub input_tokens: i64,
    #[serde(default)]
    pub output_tokens: i64,
    #[serde(default)]
    pub cost_usd_cents: i64,
    #[serde(default)]
    pub strike_count: i64,
}

fn default_driver_kind() -> String {
    "mcp".to_string()
}

fn default_run_state() -> String {
    "running".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectTaskVerificationDto {
    pub id: String,
    pub task_id: String,
    pub thread_id: String,
    pub profile_kind: String,
    pub command_or_rule: String,
    #[serde(default)]
    pub exit_code: Option<i64>,
    pub passed: bool,
    pub summary_text: String,
    #[serde(default)]
    pub output_spill_ref: Option<String>,
    pub executed_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RecordVerificationReq {
    pub task_id: String,
    pub thread_id: String,
    pub profile_kind: String,
    pub command_or_rule: String,
    #[serde(default)]
    pub exit_code: Option<i64>,
    pub passed: bool,
    #[serde(default)]
    pub summary_text: String,
    #[serde(default)]
    pub output_spill_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScopedMcpTokenRecord {
    pub token_hash_sha256: String,
    pub task_id: String,
    pub project_id: String,
    pub agent_id: String,
    pub session_id: String,
    pub scope: String,
    pub expires_at_ms: i64,
    #[serde(default)]
    pub revoked_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

fn map_escalation(r: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectTaskEscalationDto> {
    let opts_raw: String = r.get(9)?;
    Ok(ProjectTaskEscalationDto {
        id: r.get(0)?,
        project_id: r.get(1)?,
        task_id: r.get(2)?,
        session_id: r.get(3)?,
        agent_id: r.get(4)?,
        category: r.get(5)?,
        severity: r.get(6)?,
        question_title: r.get(7)?,
        context_summary: r.get(8)?,
        options: serde_json::from_str(&opts_raw).unwrap_or_default(),
        requested_schema: r.get(10)?,
        diff_preview_ref: r.get(11)?,
        blocking: r.get::<_, i64>(12)? != 0,
        routed_to_user_id: r.get(13)?,
        substitute_user_id: r.get(14)?,
        dispatched_by_user_id: r.get::<_, String>(15).unwrap_or_default(),
        content_hash_blake3: r.get(16)?,
        status: r.get(17)?,
        sla_due_at_ms: r.get(18)?,
        resolved_by_user_id: r.get(19)?,
        answer_json: r.get(20)?,
        resolved_channel: r.get(21)?,
        created_at_ms: r.get(22)?,
        resolved_at_ms: r.get(23)?,
    })
}

fn map_thread(r: &rusqlite::Row<'_>) -> rusqlite::Result<AgentHarnessThreadDto> {
    Ok(AgentHarnessThreadDto {
        id: r.get(0)?,
        task_id: r.get(1)?,
        project_id: r.get(2)?,
        agent_id: r.get(3)?,
        driver_kind: r.get(4)?,
        external_thread_id: r.get(5)?,
        worktree_path: r.get(6)?,
        worktree_branch: r.get(7)?,
        run_state: r.get(8)?,
        step_index: r.get(9)?,
        step_total: r.get(10)?,
        status_text: r.get(11)?,
        checkpoint_json: r.get(12)?,
        input_tokens: r.get(13)?,
        output_tokens: r.get(14)?,
        cost_usd_cents: r.get(15)?,
        strike_count: r.get(16)?,
        updated_at_ms: r.get(17)?,
        created_at_ms: r.get(18)?,
    })
}

fn first_non_empty<'a>(candidates: &[&'a str]) -> Option<String> {
    for c in candidates {
        let t = c.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    None
}

impl VaultManager {
    // =====================================================================
    // Scoped MCP Tokens (256-bit CSPRNG, SHA-256 hash stored only)
    // =====================================================================

    pub fn issue_scoped_mcp_token(
        &self,
        project_id: &str,
        task_id: &str,
        agent_id: &str,
        session_id: &str,
        ttl_ms: i64,
    ) -> Result<(String, ScopedMcpTokenRecord)> {
        let mut raw_bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut raw_bytes);
        let plaintext = format!("spmcp_{}", hex::encode(raw_bytes));
        let token_hash_sha256 = sha256_hex(&plaintext);
        let now = now_i64_ms();
        let eff_ttl = if ttl_ms <= 0 { 2 * 3_600_000 } else { ttl_ms };
        let expires_at_ms = now.saturating_add(eff_ttl);
        let scope = format!("project:{},task:{}", project_id.trim(), task_id.trim());
        let rec = ScopedMcpTokenRecord {
            token_hash_sha256: token_hash_sha256.clone(),
            task_id: task_id.trim().to_string(),
            project_id: project_id.trim().to_string(),
            agent_id: agent_id.trim().to_string(),
            session_id: session_id.trim().to_string(),
            scope,
            expires_at_ms,
            revoked_at_ms: None,
            created_at_ms: now,
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO harness_scoped_mcp_tokens (token_hash_sha256, task_id, project_id, agent_id, session_id, scope, expires_at_ms, revoked_at_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8)",
            params![
                &rec.token_hash_sha256,
                &rec.task_id,
                &rec.project_id,
                &rec.agent_id,
                &rec.session_id,
                &rec.scope,
                rec.expires_at_ms,
                rec.created_at_ms,
            ],
        )?;
        Ok((plaintext, rec))
    }

    pub fn verify_scoped_mcp_token(&self, raw_token: &str) -> Option<ScopedMcpTokenRecord> {
        let trimmed = raw_token.trim();
        if !trimmed.starts_with("spmcp_") || trimmed.len() < 40 {
            return None;
        }
        let hash = sha256_hex(trimmed);
        let now = now_i64_ms();
        let conn = self.conn.lock().ok()?;
        conn.query_row(
            "SELECT token_hash_sha256, task_id, project_id, agent_id, session_id, scope, expires_at_ms, revoked_at_ms, created_at_ms
             FROM harness_scoped_mcp_tokens
             WHERE token_hash_sha256 = ?1 AND revoked_at_ms IS NULL AND expires_at_ms > ?2",
            params![hash, now],
            |r| {
                Ok(ScopedMcpTokenRecord {
                    token_hash_sha256: r.get(0)?,
                    task_id: r.get(1)?,
                    project_id: r.get(2)?,
                    agent_id: r.get(3)?,
                    session_id: r.get(4)?,
                    scope: r.get(5)?,
                    expires_at_ms: r.get(6)?,
                    revoked_at_ms: r.get(7)?,
                    created_at_ms: r.get(8)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn revoke_scoped_mcp_tokens_for_session(&self, session_id: &str) -> Result<usize> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let n = conn.execute(
            "UPDATE harness_scoped_mcp_tokens SET revoked_at_ms = ?1 WHERE session_id = ?2 AND revoked_at_ms IS NULL",
            params![now, session_id.trim()],
        )?;
        Ok(n)
    }

    // =====================================================================
    // Deterministic RACI / GovPass / OrganigramPass Escalation Router
    // =====================================================================

    pub fn resolve_escalation_recipient(
        &self,
        project_id: &str,
        task_id: &str,
        category: &str,
        fallback_user: &str,
    ) -> Result<EscalationRoutingResult> {
        let task = self.get_project_task(task_id)?;
        let project = self.get_project(project_id)?;
        let cat = category.trim().to_ascii_uppercase();

        let (reporter, reviewer, accountable, executor_agent) = match &task {
            Some(t) => (
                t.reporter_human_id.as_str(),
                t.reviewer_human_id.as_str(),
                t.accountable_human_id.as_str(),
                t.executor_agent_id.as_str(),
            ),
            None => ("", "", "", ""),
        };
        let proj_owner = project
            .as_ref()
            .map(|p| p.owner_email.as_str())
            .unwrap_or("");
        let proj_dept = project
            .as_ref()
            .map(|p| p.department.as_str())
            .unwrap_or("");

        // Read Passport p1_human JSON (business_owner, technical_owner, data_owner)
        let (mut biz_owner, mut tech_owner, mut data_owner) =
            (String::new(), String::new(), String::new());
        let mut raci_accountable = String::new();
        let mut raci_dpo_legal = String::new();
        let mut raci_budget = String::new();
        let mut org_lead = String::new();
        let mut sub_by_user: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        let mut project_default_sub: Option<String> = None;

        {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;

            // Passport lookup (match system_id to executor_agent or project_id, prefer ACTIVE)
            let mut p_stmt = conn.prepare(
                "SELECT system_id, certification_status, p1_human_json
                 FROM gov_agent_passports
                 WHERE certification_status IN ('ACTIVE', 'CONDITIONAL', 'REVIEW', 'DRAFT')
                   AND (system_id = ?1 OR system_id = ?2)
                 ORDER BY CASE certification_status WHEN 'ACTIVE' THEN 0 WHEN 'CONDITIONAL' THEN 1 WHEN 'REVIEW' THEN 2 ELSE 3 END, updated_at_ms DESC",
            );
            if let Ok(stmt) = p_stmt.as_mut() {
                if let Ok(rows) = stmt.query_map(params![executor_agent, project_id], |r| {
                    Ok(r.get::<_, String>(2)?)
                }) {
                    for row in rows.flatten() {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&row) {
                            if biz_owner.is_empty() {
                                biz_owner = v
                                    .get("business_owner")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                            }
                            if tech_owner.is_empty() {
                                tech_owner = v
                                    .get("technical_owner")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                            }
                            if data_owner.is_empty() {
                                data_owner = v
                                    .get("data_owner")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                            }
                        }
                    }
                }
            }

            // RACI lookup (human actors only, active / non-revoked)
            let mut r_stmt = conn.prepare(
                "SELECT resource_id, activity_type, role_id, user_id, raci_type, substitute_user_id
                 FROM gov_raci_rapid_assignments
                 WHERE revoked_at_ms IS NULL AND actor_type = 'human'
                   AND (resource_id = ?1 OR resource_id = ?2)
                 ORDER BY CASE WHEN resource_id = ?1 THEN 0 ELSE 1 END, valid_from_ms DESC",
            );
            if let Ok(stmt) = r_stmt.as_mut() {
                if let Ok(rows) = stmt.query_map(params![task_id, project_id], |r| {
                    Ok((
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                }) {
                    for (activity, role_id, user_id, raci_type, sub_id) in rows.flatten() {
                        let uid = user_id.trim().to_string();
                        let sid = sub_id.trim().to_string();
                        if !uid.is_empty() && !sid.is_empty() {
                            sub_by_user.entry(uid.clone()).or_insert_with(|| sid.clone());
                            if project_default_sub.is_none() {
                                project_default_sub = Some(sid);
                            }
                        }
                        if raci_accountable.is_empty() && raci_type == "A" && !uid.is_empty() {
                            raci_accountable = uid.clone();
                        }
                        let role_l = role_id.to_ascii_lowercase();
                        let act_l = activity.to_ascii_lowercase();
                        if raci_dpo_legal.is_empty()
                            && !uid.is_empty()
                            && (role_l.contains("dpo")
                                || role_l.contains("privacy")
                                || role_l.contains("legal")
                                || act_l.contains("dpo")
                                || act_l.contains("privacy")
                                || act_l.contains("legal"))
                        {
                            raci_dpo_legal = uid.clone();
                        }
                        if raci_budget.is_empty()
                            && !uid.is_empty()
                            && (act_l.contains("budget")
                                || act_l.contains("quota")
                                || act_l.contains("org")
                                || role_l.contains("lead")
                                || role_l.contains("manager"))
                        {
                            raci_budget = uid;
                        }
                    }
                }
            }

            // OrganigramPass fallback via contacts table (matching project department)
            if !proj_dept.trim().is_empty() {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT email, name, role_tag FROM contacts WHERE LOWER(role_tag) LIKE ?1 OR LOWER(company) LIKE ?1 ORDER BY created_at_ms ASC LIMIT 10",
                ) {
                    let needle = format!("%{}%", proj_dept.trim().to_ascii_lowercase());
                    if let Ok(rows) = stmt.query_map(params![needle], |r| {
                        Ok((
                            r.get::<_, String>(0).unwrap_or_default(),
                            r.get::<_, String>(1).unwrap_or_default(),
                            r.get::<_, String>(2).unwrap_or_default(),
                        ))
                    }) {
                        let mut first_match = String::new();
                        for (email, name, role_tag) in rows.flatten() {
                            let id = first_non_empty(&[&email, &name]).unwrap_or_default();
                            if id.is_empty() {
                                continue;
                            }
                            if first_match.is_empty() {
                                first_match = id.clone();
                            }
                            let rl = role_tag.to_ascii_lowercase();
                            if rl.contains("lead")
                                || rl.contains("head")
                                || rl.contains("manager")
                                || rl.contains("vezető")
                                || rl.contains("igazgató")
                            {
                                org_lead = id;
                                break;
                            }
                        }
                        if org_lead.is_empty() {
                            org_lead = first_match;
                        }
                    }
                }
            }
        }

        let (routed_to_user_id, reason, requires_maker_checker) = match cat.as_str() {
            "REQUIREMENT_AMBIGUITY" | "UX_PRODUCT_CHOICE" => {
                let u = first_non_empty(&[
                    reporter,
                    &biz_owner,
                    accountable,
                    proj_owner,
                    fallback_user,
                    "owner",
                ])
                .unwrap();
                (u, "reporter/business_owner".to_string(), false)
            }
            "ARCHITECTURE_OR_DEPENDENCY" | "VERIFICATION_FAILED_3STRIKE" => {
                let u = first_non_empty(&[
                    reviewer,
                    &tech_owner,
                    accountable,
                    proj_owner,
                    fallback_user,
                    "owner",
                ])
                .unwrap();
                (u, "reviewer/technical_owner".to_string(), false)
            }
            "HIGH_RISK_ACTION_APPROVAL" => {
                let u = first_non_empty(&[
                    accountable,
                    &raci_accountable,
                    proj_owner,
                    fallback_user,
                    "owner",
                ])
                .unwrap();
                (u, "accountable_human/raci_A".to_string(), true)
            }
            "PRIVACY_LEGAL_COMPLIANCE" => {
                let u = first_non_empty(&[
                    &data_owner,
                    &raci_dpo_legal,
                    accountable,
                    proj_owner,
                    fallback_user,
                    "owner",
                ])
                .unwrap();
                (u, "data_owner/dpo_legal".to_string(), false)
            }
            "BUDGET_QUOTA_OR_RUNTIME" => {
                let u = first_non_empty(&[
                    &org_lead,
                    &raci_budget,
                    accountable,
                    proj_owner,
                    fallback_user,
                    "owner",
                ])
                .unwrap();
                (u, "org_unit_lead/budget_owner".to_string(), false)
            }
            _ => {
                let u = first_non_empty(&[accountable, &raci_accountable, proj_owner, fallback_user, "owner"])
                    .unwrap();
                (u, "accountable_human/default".to_string(), false)
            }
        };

        let substitute_user_id = sub_by_user
            .get(&routed_to_user_id)
            .cloned()
            .or(project_default_sub)
            .filter(|s| !s.is_empty() && s != &routed_to_user_id);

        Ok(EscalationRoutingResult {
            routed_to_user_id,
            substitute_user_id,
            reason,
            requires_maker_checker,
        })
    }

    // =====================================================================
    // Escalation CRUD, Atomic CAS Resolution & SLA Sweeper
    // =====================================================================

    pub fn create_escalation(&self, req: CreateEscalationReq) -> Result<ProjectTaskEscalationDto> {
        let cat = req.category.trim().to_ascii_uppercase();
        let sev = req.severity.trim().to_ascii_lowercase();
        if cat == "A5_HARD_STOP" || sev == "a5_hard_stop" {
            bail!("hard_stop: A5 actions are strictly forbidden and cannot be approved for AI agents");
        }
        let title = req.question_title.trim().to_string();
        if title.is_empty() {
            bail!("Escalation question_title cannot be empty");
        }
        let routed = req.routed_to_user_id.trim().to_string();
        if routed.is_empty() {
            bail!("Escalation routed_to_user_id cannot be empty");
        }
        let now = now_i64_ms();
        let sla_due_at_ms = req
            .sla_due_at_ms
            .unwrap_or_else(|| now.saturating_add(default_sla_ms_for_severity(&sev)));
        let id = format!("esc_{}", Uuid::new_v4().simple());
        let opts_json = serde_json::to_string(&req.options)?;

        let content_hash_blake3 = if req
            .content_hash_blake3
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            req.content_hash_blake3.map(|s| s.trim().to_string())
        } else if cat == "HIGH_RISK_ACTION_APPROVAL" {
            let material = format!(
                "{}|{}|{}|{}|{}",
                req.project_id,
                req.task_id,
                req.agent_id,
                title,
                req.diff_preview_ref.as_deref().unwrap_or("")
            );
            Some(blake3::hash(material.as_bytes()).to_hex().to_string())
        } else {
            None
        };

        let dto = ProjectTaskEscalationDto {
            id,
            project_id: req.project_id.trim().to_string(),
            task_id: req.task_id.trim().to_string(),
            session_id: req.session_id.trim().to_string(),
            agent_id: req.agent_id.trim().to_string(),
            category: cat,
            severity: if sev.is_empty() { "normal".to_string() } else { sev },
            question_title: title,
            context_summary: req.context_summary,
            options: req.options,
            requested_schema: req.requested_schema,
            diff_preview_ref: req.diff_preview_ref,
            blocking: req.blocking,
            routed_to_user_id: routed,
            substitute_user_id: req.substitute_user_id.filter(|s| !s.trim().is_empty()),
            dispatched_by_user_id: req.dispatched_by_user_id.trim().to_string(),
            content_hash_blake3,
            status: "pending".to_string(),
            sla_due_at_ms,
            resolved_by_user_id: None,
            answer_json: None,
            resolved_channel: None,
            created_at_ms: now,
            resolved_at_ms: None,
        };

        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO project_task_escalations (
                id, project_id, task_id, session_id, agent_id, category, severity, question_title,
                context_summary, options_json, requested_schema, diff_preview_ref, blocking,
                routed_to_user_id, substitute_user_id, dispatched_by_user_id, content_hash_blake3, status, sla_due_at_ms,
                resolved_by_user_id, answer_json, resolved_channel, created_at_ms, resolved_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, NULL, NULL, NULL, ?20, NULL)",
            params![
                &dto.id,
                &dto.project_id,
                &dto.task_id,
                &dto.session_id,
                &dto.agent_id,
                &dto.category,
                &dto.severity,
                &dto.question_title,
                &dto.context_summary,
                &opts_json,
                &dto.requested_schema,
                &dto.diff_preview_ref,
                if dto.blocking { 1i64 } else { 0i64 },
                &dto.routed_to_user_id,
                &dto.substitute_user_id,
                &dto.dispatched_by_user_id,
                &dto.content_hash_blake3,
                &dto.status,
                dto.sla_due_at_ms,
                dto.created_at_ms,
            ],
        )?;
        Ok(dto)
    }

    pub fn get_escalation(&self, id: &str) -> Result<Option<ProjectTaskEscalationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, project_id, task_id, session_id, agent_id, category, severity, question_title,
                    context_summary, options_json, requested_schema, diff_preview_ref, blocking,
                    routed_to_user_id, substitute_user_id, dispatched_by_user_id, content_hash_blake3, status, sla_due_at_ms,
                    resolved_by_user_id, answer_json, resolved_channel, created_at_ms, resolved_at_ms
             FROM project_task_escalations WHERE id = ?1",
            params![id.trim()],
            map_escalation,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_escalations(
        &self,
        owner_filter: Option<&str>,
        project_id: Option<&str>,
        task_id: Option<&str>,
        status_filter: Option<&str>,
    ) -> Result<Vec<ProjectTaskEscalationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<String> = Vec::new();

        if let Some(o) = owner_filter.map(str::trim).filter(|s| !s.is_empty()) {
            binds.push(o.to_string());
            clauses.push(format!("(LOWER(routed_to_user_id) = LOWER(?{}) OR LOWER(COALESCE(substitute_user_id,'')) = LOWER(?{}))", binds.len(), binds.len()));
        }
        if let Some(p) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
            binds.push(p.to_string());
            clauses.push(format!("project_id = ?{}", binds.len()));
        }
        if let Some(t) = task_id.map(str::trim).filter(|s| !s.is_empty()) {
            binds.push(t.to_string());
            clauses.push(format!("task_id = ?{}", binds.len()));
        }
        if let Some(st) = status_filter.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
            binds.push(st.to_string());
            clauses.push(format!("status = ?{}", binds.len()));
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT id, project_id, task_id, session_id, agent_id, category, severity, question_title,
                    context_summary, options_json, requested_schema, diff_preview_ref, blocking,
                    routed_to_user_id, substitute_user_id, dispatched_by_user_id, content_hash_blake3, status, sla_due_at_ms,
                    resolved_by_user_id, answer_json, resolved_channel, created_at_ms, resolved_at_ms
             FROM project_task_escalations {where_sql}
             ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, sla_due_at_ms ASC, created_at_ms DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(binds.iter()), map_escalation)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn resolve_escalation_cas(
        &self,
        id: &str,
        req: ResolveEscalationReq,
    ) -> Result<ProjectTaskEscalationDto> {
        let resolver = req.resolved_by_user_id.trim().to_string();
        if resolver.is_empty() {
            bail!("maker_checker_violation: resolved_by_user_id cannot be empty");
        }
        let existing = self
            .get_escalation(id)?
            .ok_or_else(|| anyhow::anyhow!("not_found: escalation {id} not found"))?;

        if existing.category == "A5_HARD_STOP" {
            bail!("hard_stop: A5 actions cannot be approved for AI agents");
        }

        if existing.category == "HIGH_RISK_ACTION_APPROVAL" {
            let resolver_l = resolver.to_ascii_lowercase();
            let agent_l = existing.agent_id.trim().to_ascii_lowercase();
            let sess_l = existing.session_id.trim().to_ascii_lowercase();
            if (!agent_l.is_empty() && resolver_l == agent_l)
                || (!sess_l.is_empty() && resolver_l == sess_l)
            {
                bail!("maker_checker_violation: approver must differ from executing agent/session");
            }
            if !existing.dispatched_by_user_id.trim().is_empty()
                && existing.dispatched_by_user_id.eq_ignore_ascii_case(&resolver)
            {
                bail!("maker_checker_violation: dispatcher cannot approve own high-risk action (four-eyes principle)");
            }
            if let Some(maker) = req.maker_user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if maker.eq_ignore_ascii_case(&resolver) {
                    bail!("maker_checker_violation: maker and approver must be different users");
                }
            }
            // Also check active RACI maker_user_id constraint
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let raci_conflict: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM gov_raci_rapid_assignments
                     WHERE revoked_at_ms IS NULL AND (resource_id = ?1 OR resource_id = ?2)
                       AND maker_user_id != '' AND LOWER(maker_user_id) = LOWER(?3)",
                    params![&existing.task_id, &existing.project_id, &resolver],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if raci_conflict > 0 {
                bail!("maker_checker_violation: RACI forbids maker from approving own high-risk action");
            }
            if let Some(expected) = req
                .expected_content_hash
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if existing.content_hash_blake3.as_deref() != Some(expected) {
                    bail!("content_hash_mismatch: approved content hash does not match pending escalation");
                }
            }
        }

        let answer_json = match req.answer_json.filter(|s| !s.trim().is_empty()) {
            Some(j) => j,
            None => serde_json::json!({
                "option_id": req.option_id,
                "free_text": req.free_text,
            })
            .to_string(),
        };
        let channel = if req.resolved_channel.trim().is_empty() {
            "projectpass".to_string()
        } else {
            req.resolved_channel.trim().to_string()
        };
        let now = now_i64_ms();

        let changed = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.execute(
                "UPDATE project_task_escalations
                 SET status = 'resolved', resolved_by_user_id = ?1, answer_json = ?2, resolved_channel = ?3, resolved_at_ms = ?4
                 WHERE id = ?5 AND status = 'pending'",
                params![&resolver, &answer_json, &channel, now, id.trim()],
            )?
        };
        if changed == 0 {
            bail!("cas_conflict: escalation already resolved or no longer pending");
        }
        self.get_escalation(id)?
            .ok_or_else(|| anyhow::anyhow!("not_found: escalation disappeared after resolve"))
    }

    /// Reassigns a pending escalation directly to another human (`[Átadás másik embernek]`).
    /// Strictly NEVER writes to `agent_category_ratings` (`L-MOD-4`).
    pub fn reassign_escalation_human(
        &self,
        escalation_id: &str,
        routed_to_user_id: &str,
    ) -> Result<ProjectTaskEscalationDto> {
        let target = routed_to_user_id.trim();
        if target.is_empty() {
            bail!("routed_to_user_id is required");
        }
        let changed = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.execute(
                "UPDATE project_task_escalations SET routed_to_user_id = ?1 WHERE id = ?2 AND status = 'pending'",
                params![target, escalation_id.trim()],
            )?
        };
        if changed == 0 {
            bail!("not_found_or_resolved: escalation not pending");
        }
        self.get_escalation(escalation_id)?
            .ok_or_else(|| anyhow::anyhow!("not_found: escalation disappeared after reassign"))
    }

    pub fn sweep_overdue_escalations(&self, now_ms: i64) -> Result<Vec<ProjectTaskEscalationDto>> {
        let overdue_ids: Vec<(String, String, String)> = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, substitute_user_id, severity
                 FROM project_task_escalations
                 WHERE status = 'pending'
                   AND sla_due_at_ms <= ?1
                   AND substitute_user_id IS NOT NULL
                   AND TRIM(substitute_user_id) != ''
                   AND LOWER(routed_to_user_id) != LOWER(substitute_user_id)",
            )?;
            let rows = stmt.query_map(params![now_ms], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            let mut list = Vec::new();
            for row in rows.flatten() {
                list.push(row);
            }
            list
        };

        let mut updated = Vec::new();
        for (id, sub_id, sev) in overdue_ids {
            let next_sla = now_ms.saturating_add(default_sla_ms_for_severity(&sev));
            let changed = {
                let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
                conn.execute(
                    "UPDATE project_task_escalations
                     SET routed_to_user_id = ?1, sla_due_at_ms = ?2
                     WHERE id = ?3 AND status = 'pending'",
                    params![&sub_id, next_sla, &id],
                )?
            };
            if changed > 0 {
                if let Some(dto) = self.get_escalation(&id)? {
                    updated.push(dto);
                }
            }
        }
        Ok(updated)
    }

    // =====================================================================
    // Harness Threads & Verifications
    // =====================================================================

    pub fn upsert_harness_thread(
        &self,
        req: UpsertHarnessThreadReq,
    ) -> Result<AgentHarnessThreadDto> {
        let now = now_i64_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("hth_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_at_ms: i64 = conn
            .query_row(
                "SELECT created_at_ms FROM agent_harness_threads WHERE id = ?1",
                params![&id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(now);

        let dto = AgentHarnessThreadDto {
            id,
            task_id: req.task_id.trim().to_string(),
            project_id: req.project_id.trim().to_string(),
            agent_id: req.agent_id.trim().to_string(),
            driver_kind: req.driver_kind.trim().to_string(),
            external_thread_id: req.external_thread_id,
            worktree_path: req.worktree_path,
            worktree_branch: req.worktree_branch,
            run_state: req.run_state.trim().to_string(),
            step_index: req.step_index,
            step_total: req.step_total,
            status_text: req.status_text,
            checkpoint_json: req.checkpoint_json,
            input_tokens: req.input_tokens,
            output_tokens: req.output_tokens,
            cost_usd_cents: req.cost_usd_cents,
            strike_count: req.strike_count,
            updated_at_ms: now,
            created_at_ms,
        };
        conn.execute(
            "INSERT OR REPLACE INTO agent_harness_threads (
                id, task_id, project_id, agent_id, driver_kind, external_thread_id,
                worktree_path, worktree_branch, run_state, step_index, step_total,
                status_text, checkpoint_json, input_tokens, output_tokens,
                cost_usd_cents, strike_count, updated_at_ms, created_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                &dto.id,
                &dto.task_id,
                &dto.project_id,
                &dto.agent_id,
                &dto.driver_kind,
                &dto.external_thread_id,
                &dto.worktree_path,
                &dto.worktree_branch,
                &dto.run_state,
                dto.step_index,
                dto.step_total,
                &dto.status_text,
                &dto.checkpoint_json,
                dto.input_tokens,
                dto.output_tokens,
                dto.cost_usd_cents,
                dto.strike_count,
                dto.updated_at_ms,
                dto.created_at_ms,
            ],
        )?;
        Ok(dto)
    }

    pub fn update_harness_thread_progress(
        &self,
        task_id: &str,
        step_index: i64,
        step_total: i64,
        status_text: &str,
        run_state: Option<&str>,
    ) -> Result<Option<AgentHarnessThreadDto>> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tid: Option<String> = conn
            .query_row(
                "SELECT id FROM agent_harness_threads WHERE task_id = ?1 ORDER BY updated_at_ms DESC LIMIT 1",
                params![task_id.trim()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(thread_id) = tid else {
            return Ok(None);
        };
        if let Some(st) = run_state {
            conn.execute(
                "UPDATE agent_harness_threads SET step_index = ?1, step_total = ?2, status_text = ?3, run_state = ?4, updated_at_ms = ?5 WHERE id = ?6",
                params![step_index, step_total, status_text, st, now, &thread_id],
            )?;
        } else {
            conn.execute(
                "UPDATE agent_harness_threads SET step_index = ?1, step_total = ?2, status_text = ?3, updated_at_ms = ?4 WHERE id = ?5",
                params![step_index, step_total, status_text, now, &thread_id],
            )?;
        }
        conn.query_row(
            "SELECT id, task_id, project_id, agent_id, driver_kind, external_thread_id,
                    worktree_path, worktree_branch, run_state, step_index, step_total,
                    status_text, checkpoint_json, input_tokens, output_tokens,
                    cost_usd_cents, strike_count, updated_at_ms, created_at_ms
             FROM agent_harness_threads WHERE id = ?1",
            params![&thread_id],
            map_thread,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn get_latest_harness_thread(&self, task_id: &str) -> Result<Option<AgentHarnessThreadDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, task_id, project_id, agent_id, driver_kind, external_thread_id,
                    worktree_path, worktree_branch, run_state, step_index, step_total,
                    status_text, checkpoint_json, input_tokens, output_tokens,
                    cost_usd_cents, strike_count, updated_at_ms, created_at_ms
             FROM agent_harness_threads WHERE task_id = ?1 ORDER BY updated_at_ms DESC LIMIT 1",
            params![task_id.trim()],
            map_thread,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn get_harness_thread_by_id(&self, thread_id: &str) -> Result<Option<AgentHarnessThreadDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, task_id, project_id, agent_id, driver_kind, external_thread_id,
                    worktree_path, worktree_branch, run_state, step_index, step_total,
                    status_text, checkpoint_json, input_tokens, output_tokens,
                    cost_usd_cents, strike_count, updated_at_ms, created_at_ms
             FROM agent_harness_threads WHERE id = ?1 LIMIT 1",
            params![thread_id.trim()],
            map_thread,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn update_harness_thread_external_id(
        &self,
        thread_id: &str,
        external_thread_id: &str,
    ) -> Result<()> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE agent_harness_threads SET external_thread_id = ?1, updated_at_ms = ?2 WHERE id = ?3",
            params![external_thread_id.trim(), now, thread_id.trim()],
        )?;
        Ok(())
    }

    pub fn update_harness_thread_checkpoint(
        &self,
        thread_id: &str,
        checkpoint_json: Option<&str>,
        run_state: Option<&str>,
    ) -> Result<()> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Some(st) = run_state {
            conn.execute(
                "UPDATE agent_harness_threads SET checkpoint_json = ?1, run_state = ?2, updated_at_ms = ?3 WHERE id = ?4",
                params![checkpoint_json, st, now, thread_id.trim()],
            )?;
        } else {
            conn.execute(
                "UPDATE agent_harness_threads SET checkpoint_json = ?1, updated_at_ms = ?2 WHERE id = ?3",
                params![checkpoint_json, now, thread_id.trim()],
            )?;
        }
        Ok(())
    }

    pub fn update_harness_thread_usage(
        &self,
        thread_id: &str,
        input_tokens: i64,
        output_tokens: i64,
        cost_usd_cents: i64,
    ) -> Result<()> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE agent_harness_threads
             SET input_tokens = input_tokens + ?1,
                 output_tokens = output_tokens + ?2,
                 cost_usd_cents = cost_usd_cents + ?3,
                 updated_at_ms = ?4
             WHERE id = ?5",
            params![input_tokens.max(0), output_tokens.max(0), cost_usd_cents.max(0), now, thread_id.trim()],
        )?;
        Ok(())
    }

    pub fn increment_harness_strike_count(&self, task_id: &str) -> Result<i64> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let tid: Option<String> = conn
            .query_row(
                "SELECT id FROM agent_harness_threads WHERE task_id = ?1 ORDER BY updated_at_ms DESC LIMIT 1",
                params![task_id.trim()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(thread_id) = tid else {
            return Ok(1);
        };
        conn.execute(
            "UPDATE agent_harness_threads SET strike_count = strike_count + 1, updated_at_ms = ?1 WHERE id = ?2",
            params![now, &thread_id],
        )?;
        let count: i64 = conn.query_row(
            "SELECT strike_count FROM agent_harness_threads WHERE id = ?1",
            params![&thread_id],
            |r| r.get(0),
        )?;
        Ok(count)
    }

    pub fn reset_harness_strike_count(&self, task_id: &str) -> Result<()> {
        let now = now_i64_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE agent_harness_threads SET strike_count = 0, updated_at_ms = ?1 WHERE task_id = ?2",
            params![now, task_id.trim()],
        )?;
        Ok(())
    }

    pub fn list_harness_threads_for_project(
        &self,
        project_id: &str,
    ) -> Result<Vec<AgentHarnessThreadDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, task_id, project_id, agent_id, driver_kind, external_thread_id,
                    worktree_path, worktree_branch, run_state, step_index, step_total,
                    status_text, checkpoint_json, input_tokens, output_tokens,
                    cost_usd_cents, strike_count, updated_at_ms, created_at_ms
             FROM agent_harness_threads WHERE project_id = ?1 ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map(params![project_id.trim()], map_thread)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn record_task_verification(
        &self,
        req: RecordVerificationReq,
    ) -> Result<ProjectTaskVerificationDto> {
        let now = now_i64_ms();
        let dto = ProjectTaskVerificationDto {
            id: format!("ver_{}", Uuid::new_v4().simple()),
            task_id: req.task_id.trim().to_string(),
            thread_id: req.thread_id.trim().to_string(),
            profile_kind: req.profile_kind.trim().to_string(),
            command_or_rule: req.command_or_rule,
            exit_code: req.exit_code,
            passed: req.passed,
            summary_text: req.summary_text,
            output_spill_ref: req.output_spill_ref,
            executed_at_ms: now,
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO project_task_verifications (
                id, task_id, thread_id, profile_kind, command_or_rule, exit_code,
                passed, summary_text, output_spill_ref, executed_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &dto.id,
                &dto.task_id,
                &dto.thread_id,
                &dto.profile_kind,
                &dto.command_or_rule,
                dto.exit_code,
                if dto.passed { 1i64 } else { 0i64 },
                &dto.summary_text,
                &dto.output_spill_ref,
                dto.executed_at_ms,
            ],
        )?;
        Ok(dto)
    }

    pub fn list_task_verifications(
        &self,
        task_id: &str,
    ) -> Result<Vec<ProjectTaskVerificationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, task_id, thread_id, profile_kind, command_or_rule, exit_code,
                    passed, summary_text, output_spill_ref, executed_at_ms
             FROM project_task_verifications WHERE task_id = ?1 ORDER BY executed_at_ms DESC",
        )?;
        let rows = stmt.query_map(params![task_id.trim()], |r| {
            Ok(ProjectTaskVerificationDto {
                id: r.get(0)?,
                task_id: r.get(1)?,
                thread_id: r.get(2)?,
                profile_kind: r.get(3)?,
                command_or_rule: r.get(4)?,
                exit_code: r.get(5)?,
                passed: r.get::<_, i64>(6)? != 0,
                summary_text: r.get(7)?,
                output_spill_ref: r.get(8)?,
                executed_at_ms: r.get(9)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::superapp::{CreateProjectReq, CreateProjectTaskReq};

    fn test_vault() -> VaultManager {
        let dir = std::env::temp_dir().join(format!("sp_harness_test_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        VaultManager::open(dir).unwrap()
    }

    #[test]
    fn raci_router_routes_every_category_to_expected_human_and_substitute() {
        let vm = test_vault();
        let prj = vm
            .create_project(CreateProjectReq {
                name: "Harness Core".into(),
                description: "Test".into(),
                status: "active".into(),
                color: "#2563eb".into(),
                tags: vec![],
                owner_email: "owner@skillpass.test".into(),
                client_name: "".into(),
                owner_name: "Owner".into(),
                start_date: "".into(),
                due_date: "".into(),
                budget: "".into(),
                priority: "high".into(),
                repository_url: "".into(),
                members: vec![],
                parent_id: "".into(),
                department: "Engineering".into(),
                boards: vec![],
            })
            .unwrap();
        let task = vm
            .create_project_task(
                &prj.id,
                CreateProjectTaskReq {
                    title: "Implement M1".into(),
                    assignee_kind: "agent".into(),
                    executor_agent_id: "agent_claude".into(),
                    accountable_human_id: "acc@skillpass.test".into(),
                    reviewer_human_id: "lead@skillpass.test".into(),
                    reporter_human_id: "pm@skillpass.test".into(),
                    ..Default::default()
                },
            )
            .unwrap();

        // Seed active passport with data_owner
        vm.create_gov_passport_draft(
            "agent_claude",
            "1.0",
            &serde_json::json!({
                "business_owner": "biz@skillpass.test",
                "technical_owner": "tech@skillpass.test",
                "data_owner": "dpo@skillpass.test"
            }),
            &serde_json::json!({}),
            &serde_json::json!({}),
            &serde_json::json!({}),
            &serde_json::json!({}),
            &serde_json::json!({}),
            &serde_json::json!({}),
        )
        .unwrap();
        // Seed org lead contact
        {
            let conn = vm.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO contacts (id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms)
                 VALUES ('ct_eng', 'Eng Lead', 'englead@skillpass.test', '', 'SkillPass', 'Engineering Lead', '', 'manual', '', 1)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO gov_raci_rapid_assignments (assignment_id, resource_type, resource_id, activity_type, user_id, role_id, actor_type, raci_type, rapid_role, risk_tier, maker_user_id, approver_user_id, substitute_user_id, valid_from_ms)
                 VALUES ('ra_1', 'project', ?1, 'release', 'acc@skillpass.test', 'accountable', 'human', 'A', 'A', 'R3', 'maker@skillpass.test', 'acc@skillpass.test', 'sub@skillpass.test', 1)",
                params![&prj.id],
            )
            .unwrap();
        }

        for (cat, expected) in [
            ("REQUIREMENT_AMBIGUITY", "pm@skillpass.test"),
            ("UX_PRODUCT_CHOICE", "pm@skillpass.test"),
            ("ARCHITECTURE_OR_DEPENDENCY", "lead@skillpass.test"),
            ("VERIFICATION_FAILED_3STRIKE", "lead@skillpass.test"),
            ("HIGH_RISK_ACTION_APPROVAL", "acc@skillpass.test"),
            ("PRIVACY_LEGAL_COMPLIANCE", "dpo@skillpass.test"),
            ("BUDGET_QUOTA_OR_RUNTIME", "englead@skillpass.test"),
        ] {
            let res = vm
                .resolve_escalation_recipient(&prj.id, &task.id, cat, "fallback@skillpass.test")
                .unwrap();
            assert_eq!(res.routed_to_user_id, expected, "Category {cat} mismatch");
            if cat == "HIGH_RISK_ACTION_APPROVAL" {
                assert!(res.requires_maker_checker);
                assert_eq!(res.substitute_user_id.as_deref(), Some("sub@skillpass.test"));
            }
        }
    }

    #[test]
    fn escalation_cas_maker_checker_and_a5_hard_stop() {
        let vm = test_vault();
        // A5 hard stop rejected at creation
        let err = vm
            .create_escalation(CreateEscalationReq {
                project_id: "p1".into(),
                task_id: "t1".into(),
                category: "A5_HARD_STOP".into(),
                question_title: "Bypass".into(),
                routed_to_user_id: "acc@test".into(),
                ..Default::default()
            })
            .unwrap_err();
        assert!(err.to_string().contains("hard_stop"));

        let esc = vm
            .create_escalation(CreateEscalationReq {
                project_id: "p1".into(),
                task_id: "t1".into(),
                session_id: "sess_1".into(),
                agent_id: "agent_codex".into(),
                category: "HIGH_RISK_ACTION_APPROVAL".into(),
                severity: "critical".into(),
                question_title: "Deploy prod?".into(),
                routed_to_user_id: "acc@test".into(),
                substitute_user_id: Some("sub@test".into()),
                ..Default::default()
            })
            .unwrap();
        assert!(esc.content_hash_blake3.is_some());

        // Maker == approver rejected
        let mc_err = vm
            .resolve_escalation_cas(
                &esc.id,
                ResolveEscalationReq {
                    resolved_by_user_id: "maker@test".into(),
                    maker_user_id: Some("maker@test".into()),
                    option_id: Some("approve".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(mc_err.to_string().contains("maker_checker_violation"));

        // Agent self-approval rejected
        let self_err = vm
            .resolve_escalation_cas(
                &esc.id,
                ResolveEscalationReq {
                    resolved_by_user_id: "agent_codex".into(),
                    option_id: Some("approve".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(self_err.to_string().contains("maker_checker_violation"));

        // Wrong content hash rejected
        let hash_err = vm
            .resolve_escalation_cas(
                &esc.id,
                ResolveEscalationReq {
                    resolved_by_user_id: "acc@test".into(),
                    expected_content_hash: Some("deadbeef".into()),
                    option_id: Some("approve".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(hash_err.to_string().contains("content_hash_mismatch"));

        // First valid resolve succeeds
        let resolved = vm
            .resolve_escalation_cas(
                &esc.id,
                ResolveEscalationReq {
                    resolved_by_user_id: "acc@test".into(),
                    expected_content_hash: esc.content_hash_blake3.clone(),
                    option_id: Some("approve".into()),
                    resolved_channel: "projectpass".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(resolved.status, "resolved");

        // Second CAS resolve fails with cas_conflict
        let dup_err = vm
            .resolve_escalation_cas(
                &esc.id,
                ResolveEscalationReq {
                    resolved_by_user_id: "other@test".into(),
                    option_id: Some("reject".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(dup_err.to_string().contains("cas_conflict"));
    }

    #[test]
    fn scoped_mcp_token_hashes_only_and_sla_sweeper_redirects() {
        let vm = test_vault();
        let (raw, rec) = vm
            .issue_scoped_mcp_token("prj_1", "tsk_1", "agent_claude", "sess_9", 60_000)
            .unwrap();
        assert!(raw.starts_with("spmcp_"));
        assert_ne!(rec.token_hash_sha256, raw);

        // Plaintext never stored in DB
        {
            let conn = vm.conn.lock().unwrap();
            let raw_hits: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM harness_scoped_mcp_tokens WHERE token_hash_sha256 = ?1",
                    params![&raw],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(raw_hits, 0);
        }

        assert!(vm.verify_scoped_mcp_token(&raw).is_some());
        assert!(vm.verify_scoped_mcp_token("spmcp_invalid_token_123456789012345678901234").is_none());
        assert_eq!(vm.revoke_scoped_mcp_tokens_for_session("sess_9").unwrap(), 1);
        assert!(vm.verify_scoped_mcp_token(&raw).is_none());

        // SLA sweeper redirects overdue escalation to substitute_user_id
        let past = now_i64_ms() - 5_000;
        let esc = vm
            .create_escalation(CreateEscalationReq {
                project_id: "prj_1".into(),
                task_id: "tsk_1".into(),
                category: "REQUIREMENT_AMBIGUITY".into(),
                severity: "critical".into(),
                question_title: "Overdue?".into(),
                routed_to_user_id: "primary@test".into(),
                substitute_user_id: Some("sub@test".into()),
                sla_due_at_ms: Some(past),
                ..Default::default()
            })
            .unwrap();
        let swept = vm.sweep_overdue_escalations(now_i64_ms()).unwrap();
        assert_eq!(swept.len(), 1);
        assert_eq!(swept[0].id, esc.id);
        assert_eq!(swept[0].routed_to_user_id, "sub@test");
        assert!(swept[0].sla_due_at_ms > now_i64_ms());
    }

    #[test]
    fn e2ee_xchacha20_relay_envelope_roundtrip_and_tamper_rejection() {
        let key = derive_harness_relay_key("daemon-secret-xyz", "prj_m4");
        let payload = serde_json::json!({
            "escalation_id": "esc_1",
            "option_id": "approve",
            "resolved_by_user_id": "lead@company.com"
        });
        let env = seal_harness_relay_envelope(&key, "prj_m4", "tsk_m4", "decision", &payload).unwrap();
        assert_eq!(env.schema, "SP_HARNESS_E2EE_V1");
        assert_eq!(env.alg, "xchacha20-poly1305");
        assert_eq!(env.relay_infra_notice, HONEST_AMS1_INFRA_NOTICE);

        let opened = open_harness_relay_envelope(&key, &env).unwrap();
        assert_eq!(opened, payload);

        // Wrong key rejected
        let wrong_key = derive_harness_relay_key("wrong-secret", "prj_m4");
        assert!(open_harness_relay_envelope(&wrong_key, &env).is_err());

        // Tampered ciphertext rejected
        let mut tampered = env.clone();
        tampered.ciphertext_hex = format!("ff{}", &tampered.ciphertext_hex[2..]);
        assert!(open_harness_relay_envelope(&key, &tampered).is_err());

        // Tampered AAD rejected
        let mut bad_aad = env;
        bad_aad.aad = "wrong-aad".to_string();
        assert!(open_harness_relay_envelope(&key, &bad_aad).is_err());
    }
}

// =========================================================================
// M4 E2EE XChaCha20-Poly1305 Relay Envelope (Pure Rust, AMS-1 Honest Notice)
// =========================================================================

pub const HONEST_AMS1_INFRA_NOTICE: &str =
    "EU adatközpontban (Amszterdam / AMS-1) futó, Big-Tech szolgáltatóktól függetlenített infrastruktúra";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarnessRelayEnvelopeDto {
    pub schema: String,
    pub alg: String,
    pub relay_infra_notice: String,
    pub project_id: String,
    pub task_id: String,
    pub envelope_kind: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
    pub aad: String,
    pub blake3_commitment: String,
    pub created_at_ms: i64,
}

pub fn derive_harness_relay_key(secret_material: &str, project_id: &str) -> [u8; 32] {
    let mut hasher = blake3::Hasher::new_derive_key("skillpass.harness.e2ee_relay.v1");
    hasher.update(secret_material.as_bytes());
    hasher.update(b"|");
    hasher.update(project_id.as_bytes());
    *hasher.finalize().as_bytes()
}

pub fn seal_harness_relay_envelope(
    key: &[u8; 32],
    project_id: &str,
    task_id: &str,
    envelope_kind: &str,
    payload: &serde_json::Value,
) -> Result<HarnessRelayEnvelopeDto> {
    use chacha20poly1305::aead::{Aead, KeyInit, Payload};
    use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};

    let aad = format!("SP_HARNESS_E2EE_V1|{project_id}|{task_id}|{envelope_kind}");
    let plaintext = serde_json::to_vec(payload)?;
    let mut nonce_bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut nonce_bytes);

    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|e| anyhow::anyhow!("XChaCha20-Poly1305 encrypt failed: {e}"))?;

    let mut ch = blake3::Hasher::new();
    ch.update(aad.as_bytes());
    ch.update(&nonce_bytes);
    ch.update(&ciphertext);
    let commitment = ch.finalize().to_hex().to_string();

    Ok(HarnessRelayEnvelopeDto {
        schema: "SP_HARNESS_E2EE_V1".to_string(),
        alg: "xchacha20-poly1305".to_string(),
        relay_infra_notice: HONEST_AMS1_INFRA_NOTICE.to_string(),
        project_id: project_id.to_string(),
        task_id: task_id.to_string(),
        envelope_kind: envelope_kind.to_string(),
        nonce_hex: hex::encode(nonce_bytes),
        ciphertext_hex: hex::encode(ciphertext),
        aad,
        blake3_commitment: commitment,
        created_at_ms: now_i64_ms(),
    })
}

pub fn open_harness_relay_envelope(
    key: &[u8; 32],
    env: &HarnessRelayEnvelopeDto,
) -> Result<serde_json::Value> {
    use chacha20poly1305::aead::{Aead, KeyInit, Payload};
    use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};

    if env.schema != "SP_HARNESS_E2EE_V1" || env.alg != "xchacha20-poly1305" {
        bail!("Unsupported relay envelope schema/alg");
    }
    let expected_aad = format!(
        "SP_HARNESS_E2EE_V1|{}|{}|{}",
        env.project_id, env.task_id, env.envelope_kind
    );
    if env.aad != expected_aad {
        bail!("Relay envelope AAD mismatch");
    }
    let nonce_bytes = hex::decode(&env.nonce_hex)?;
    if nonce_bytes.len() != 24 {
        bail!("Invalid XChaCha20 nonce length");
    }
    let ciphertext = hex::decode(&env.ciphertext_hex)?;

    let mut ch = blake3::Hasher::new();
    ch.update(env.aad.as_bytes());
    ch.update(&nonce_bytes);
    ch.update(&ciphertext);
    let actual_commitment = ch.finalize().to_hex().to_string();
    if actual_commitment != env.blake3_commitment {
        bail!("Relay envelope BLAKE3 commitment mismatch");
    }

    let cipher = XChaCha20Poly1305::new(Key::from_slice(key));
    let plaintext = cipher
        .decrypt(
            XNonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ciphertext,
                aad: env.aad.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("XChaCha20-Poly1305 decrypt/auth failed"))?;
    Ok(serde_json::from_slice(&plaintext)?)
}
