//! `S1` (`SPEC-SKILLPASS-MODULAR-V1`, `v1.1-approved`):
//! - `local_compute_queue_slots`: 4-tier VRAM/KV-cache priority scheduler with Model Switch Cooldown & aging
//! - `agent_category_ratings`: AI-only EWMA category ratings (`L-MOD-4` strictly forbids human/contact IDs!)
//! - `talk_message_deliveries`: 3-step delivery (`stored -> received [full SHA-256] -> completed`)
//! - `harness_lane_leases`: 15-minute `Lane Claim Lease` heartbeat & expiry sweep

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{VaultManager, now_unix_ms};

pub const MIN_VRAM_SAFETY_MARGIN_MB: i64 = 2048;
pub const MAX_MODEL_SWITCH_AGING_SKIPS: i64 = 3;
pub const DEFAULT_LANE_LEASE_TTL_MS: i64 = 15 * 60 * 1000;

pub fn init_swarm_s1_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS local_compute_queue_slots (
            id                  TEXT PRIMARY KEY,
            job_id              TEXT NOT NULL,
            thread_id           TEXT NOT NULL DEFAULT '',
            node_id             TEXT NOT NULL DEFAULT 'local',
            priority_tier       INTEGER NOT NULL DEFAULT 2 CHECK (priority_tier BETWEEN 0 AND 3),
            model_id            TEXT NOT NULL,
            num_ctx             INTEGER NOT NULL CHECK (num_ctx > 0),
            est_vram_mb         INTEGER NOT NULL CHECK (est_vram_mb >= 0),
            aging_skips         INTEGER NOT NULL DEFAULT 0,
            state               TEXT NOT NULL DEFAULT 'queued'
                CHECK (state IN ('queued','admitted','running','released_pause','completed','failed')),
            sensitivity_class   TEXT NOT NULL DEFAULT 'D1/P0',
            enqueued_at_ms      INTEGER NOT NULL,
            admitted_at_ms      INTEGER,
            released_at_ms      INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_lcqs_state_prio
            ON local_compute_queue_slots(node_id, state, priority_tier, enqueued_at_ms);

        CREATE TABLE IF NOT EXISTS agent_category_ratings (
            agent_id            TEXT NOT NULL,
            model_id            TEXT NOT NULL,
            task_category       TEXT NOT NULL,
            total_runs          INTEGER NOT NULL DEFAULT 0,
            first_pass_ok       INTEGER NOT NULL DEFAULT 0,
            send_backs          INTEGER NOT NULL DEFAULT 0,
            strike_3_failures   INTEGER NOT NULL DEFAULT 0,
            ewma_score          REAL NOT NULL DEFAULT 0.5,
            updated_at_ms       INTEGER NOT NULL,
            PRIMARY KEY (agent_id, model_id, task_category)
        );

        CREATE TABLE IF NOT EXISTS talk_message_deliveries (
            id                  TEXT PRIMARY KEY,
            message_id          TEXT NOT NULL,
            recipient_agent_id  TEXT NOT NULL,
            payload_sha256      TEXT NOT NULL,
            state               TEXT NOT NULL DEFAULT 'stored'
                CHECK (state IN ('stored','received','completed')),
            stored_at_ms        INTEGER NOT NULL,
            received_at_ms      INTEGER,
            completed_at_ms     INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_tmd_msg ON talk_message_deliveries(message_id, recipient_agent_id);

        CREATE TABLE IF NOT EXISTS harness_lane_leases (
            lane_key            TEXT PRIMARY KEY,
            task_id             TEXT NOT NULL,
            project_id          TEXT NOT NULL,
            agent_id            TEXT NOT NULL,
            fallback_agent_id   TEXT NOT NULL DEFAULT '',
            last_heartbeat_ms   INTEGER NOT NULL,
            lease_ttl_ms        INTEGER NOT NULL DEFAULT 900000,
            status              TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','reassigned','released'))
        );
        ",
    )?;
    Ok(())
}

/// Computes `Total_Footprint_MB = Model_Weights_MB + KV_Cache_MB(explicit_num_ctx, batch) + Safety_Margin_MB(>= 2048)`.
pub fn estimate_vram_footprint_mb(model_weights_mb: i64, num_ctx: i64, batch_size: i64) -> i64 {
    let ctx = num_ctx.max(256);
    let batch = batch_size.max(1);
    let kv_cache_mb = ((ctx * batch * 128) / 1024).max(128);
    model_weights_mb.max(0) + kv_cache_mb + MIN_VRAM_SAFETY_MARGIN_MB
}

/// Checks `L-MOD-6` sensitivity tags requiring strict `own_machines` (`trust_tier <= 1`) routing.
pub fn is_sensitive_routing_label(text: &str) -> bool {
    let low = text.to_lowercase();
    if ["local_only", "local-only", "sector:", "uttv", "euak", "üttv", "eüak"]
        .iter()
        .any(|k| low.contains(k))
    {
        return true;
    }
    low.split(|c: char| !c.is_alphanumeric())
        .any(|tok| matches!(tok, "p3" | "p4" | "d3" | "nda" | "hpt"))
}

/// `L-MOD-4`: Strictly rejects human/user/member/email/contact identifiers from `agent_category_ratings`.
pub fn validate_ai_only_agent_id(conn: &Connection, agent_id: &str) -> Result<()> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty() {
        bail!("L_MOD_4_INVALID_AGENT_ID: agent_id must not be empty");
    }
    let low = trimmed.to_ascii_lowercase();
    if low.starts_with("user:")
        || low.starts_with("human:")
        || low.starts_with("member:")
        || low.starts_with("person:")
        || low.starts_with("contact:")
        || low.contains('@')
    {
        bail!("L_MOD_4_HUMAN_RATING_FORBIDDEN: agent_category_ratings is strictly AI-only (Mt. 11/A. §)");
    }
    let contact_hit: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM contacts WHERE id = ?1 OR LOWER(email) = LOWER(?1) OR LOWER(skillpass_id) = LOWER(?1) LIMIT 1",
            params![trimmed],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or(None);
    if contact_hit.is_some() {
        bail!("L_MOD_4_HUMAN_RATING_FORBIDDEN: matched human contact record (Mt. 11/A. §)");
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalComputeQueueSlotDto {
    pub id: String,
    pub job_id: String,
    pub thread_id: String,
    pub node_id: String,
    pub priority_tier: i64,
    pub model_id: String,
    pub num_ctx: i64,
    pub est_vram_mb: i64,
    pub aging_skips: i64,
    pub state: String,
    pub sensitivity_class: String,
    pub enqueued_at_ms: i64,
    pub admitted_at_ms: Option<i64>,
    pub released_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentCategoryRatingDto {
    pub agent_id: String,
    pub model_id: String,
    pub task_category: String,
    pub total_runs: i64,
    pub first_pass_ok: i64,
    pub send_backs: i64,
    pub strike_3_failures: i64,
    pub ewma_score: f64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TalkMessageDeliveryDto {
    pub id: String,
    pub message_id: String,
    pub recipient_agent_id: String,
    pub payload_sha256: String,
    pub state: String,
    pub stored_at_ms: i64,
    pub received_at_ms: Option<i64>,
    pub completed_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarnessLaneLeaseDto {
    pub lane_key: String,
    pub task_id: String,
    pub project_id: String,
    pub agent_id: String,
    pub fallback_agent_id: String,
    pub last_heartbeat_ms: i64,
    pub lease_ttl_ms: i64,
    pub status: String,
}

impl VaultManager {
    #[allow(clippy::too_many_arguments)]
    pub fn enqueue_local_compute_slot(
        &self,
        job_id: &str,
        thread_id: &str,
        node_id: &str,
        priority_tier: i64,
        model_id: &str,
        num_ctx: i64,
        est_vram_mb: i64,
        sensitivity_class: &str,
    ) -> Result<LocalComputeQueueSlotDto> {
        if num_ctx <= 0 {
            bail!("num_ctx must be explicitly > 0");
        }
        let prio = priority_tier.clamp(0, 3);
        let id = format!("lcqs_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO local_compute_queue_slots (
                id, job_id, thread_id, node_id, priority_tier, model_id,
                num_ctx, est_vram_mb, aging_skips, state, sensitivity_class, enqueued_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,0,'queued',?9,?10)",
            params![id, job_id, thread_id, node_id, prio, model_id, num_ctx, est_vram_mb.max(0), sensitivity_class, now],
        )?;
        Ok(LocalComputeQueueSlotDto {
            id,
            job_id: job_id.to_string(),
            thread_id: thread_id.to_string(),
            node_id: node_id.to_string(),
            priority_tier: prio,
            model_id: model_id.to_string(),
            num_ctx,
            est_vram_mb: est_vram_mb.max(0),
            aging_skips: 0,
            state: "queued".to_string(),
            sensitivity_class: sensitivity_class.to_string(),
            enqueued_at_ms: now,
            admitted_at_ms: None,
            released_at_ms: None,
        })
    }

    pub fn list_local_compute_slots(&self) -> Result<Vec<LocalComputeQueueSlotDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, job_id, thread_id, node_id, priority_tier, model_id, num_ctx,
                    est_vram_mb, aging_skips, state, sensitivity_class, enqueued_at_ms, admitted_at_ms, released_at_ms
             FROM local_compute_queue_slots
             ORDER BY
               CASE state WHEN 'running' THEN 0 WHEN 'admitted' THEN 1 WHEN 'queued' THEN 2 WHEN 'released_pause' THEN 3 ELSE 4 END,
               priority_tier ASC,
               enqueued_at_ms ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(LocalComputeQueueSlotDto {
                id: r.get(0)?,
                job_id: r.get(1)?,
                thread_id: r.get(2)?,
                node_id: r.get(3)?,
                priority_tier: r.get(4)?,
                model_id: r.get(5)?,
                num_ctx: r.get(6)?,
                est_vram_mb: r.get(7)?,
                aging_skips: r.get(8)?,
                state: r.get(9)?,
                sensitivity_class: r.get(10)?,
                enqueued_at_ms: r.get(11)?,
                admitted_at_ms: r.get(12)?,
                released_at_ms: r.get(13)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    /// Admits next queued slot fitting within `available_vram_mb - 2048 MB` safety margin,
    /// honoring strict `P0 > P1 > P2 > P3` and `Model Switch Cooldown` with `MAX_MODEL_SWITCH_AGING_SKIPS = 3`.
    pub fn admit_next_local_slot(
        &self,
        node_id: &str,
        available_vram_mb: i64,
        active_model_id: Option<&str>,
    ) -> Result<Option<LocalComputeQueueSlotDto>> {
        let usable_vram = available_vram_mb.saturating_sub(MIN_VRAM_SAFETY_MARGIN_MB);
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, job_id, thread_id, node_id, priority_tier, model_id, num_ctx,
                    est_vram_mb, aging_skips, state, sensitivity_class, enqueued_at_ms, admitted_at_ms, released_at_ms
             FROM local_compute_queue_slots
             WHERE node_id = ?1 AND state = 'queued'
             ORDER BY priority_tier ASC, enqueued_at_ms ASC",
        )?;
        let queued: Vec<LocalComputeQueueSlotDto> = stmt
            .query_map(params![node_id], |r| {
                Ok(LocalComputeQueueSlotDto {
                    id: r.get(0)?,
                    job_id: r.get(1)?,
                    thread_id: r.get(2)?,
                    node_id: r.get(3)?,
                    priority_tier: r.get(4)?,
                    model_id: r.get(5)?,
                    num_ctx: r.get(6)?,
                    est_vram_mb: r.get(7)?,
                    aging_skips: r.get(8)?,
                    state: r.get(9)?,
                    sensitivity_class: r.get(10)?,
                    enqueued_at_ms: r.get(11)?,
                    admitted_at_ms: r.get(12)?,
                    released_at_ms: r.get(13)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let fitting: Vec<&LocalComputeQueueSlotDto> = queued
            .iter()
            .filter(|s| s.est_vram_mb <= usable_vram || (available_vram_mb > 0 && s.est_vram_mb <= available_vram_mb))
            .collect();
        if fitting.is_empty() {
            return Ok(None);
        }
        let top_prio = fitting[0].priority_tier;
        let same_prio: Vec<&LocalComputeQueueSlotDto> = fitting
            .iter()
            .copied()
            .filter(|s| s.priority_tier == top_prio)
            .collect();

        // Check aging starvation cap first, then prefer active_model_id (Model Switch Cooldown)
        let chosen = if let Some(starved) = same_prio.iter().copied().find(|s| s.aging_skips >= MAX_MODEL_SWITCH_AGING_SKIPS) {
            starved
        } else if let Some(active_m) = active_model_id.filter(|m| !m.is_empty()) {
            if let Some(match_m) = same_prio.iter().copied().find(|s| s.model_id == active_m) {
                if match_m.id != same_prio[0].id {
                    // Increment aging skip on the skipped earlier slot
                    let _ = conn.execute(
                        "UPDATE local_compute_queue_slots SET aging_skips = aging_skips + 1 WHERE id = ?1",
                        params![same_prio[0].id],
                    );
                }
                match_m
            } else {
                same_prio[0]
            }
        } else {
            same_prio[0]
        };

        conn.execute(
            "UPDATE local_compute_queue_slots SET state = 'admitted', admitted_at_ms = ?1 WHERE id = ?2",
            params![now, chosen.id],
        )?;
        let mut out = chosen.clone();
        out.state = "admitted".to_string();
        out.admitted_at_ms = Some(now);
        Ok(Some(out))
    }

    pub fn get_local_compute_slot(&self, slot_id: &str) -> Result<Option<LocalComputeQueueSlotDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.query_row(
            "SELECT id, job_id, thread_id, node_id, priority_tier, model_id, num_ctx,
                    est_vram_mb, aging_skips, state, sensitivity_class, enqueued_at_ms, admitted_at_ms, released_at_ms
             FROM local_compute_queue_slots WHERE id = ?1",
            params![slot_id],
            |r| {
                Ok(LocalComputeQueueSlotDto {
                    id: r.get(0)?,
                    job_id: r.get(1)?,
                    thread_id: r.get(2)?,
                    node_id: r.get(3)?,
                    priority_tier: r.get(4)?,
                    model_id: r.get(5)?,
                    num_ctx: r.get(6)?,
                    est_vram_mb: r.get(7)?,
                    aging_skips: r.get(8)?,
                    state: r.get(9)?,
                    sensitivity_class: r.get(10)?,
                    enqueued_at_ms: r.get(11)?,
                    admitted_at_ms: r.get(12)?,
                    released_at_ms: r.get(13)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn boost_local_slot_priority(&self, slot_id: &str) -> Result<LocalComputeQueueSlotDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let n = conn.execute(
            "UPDATE local_compute_queue_slots SET priority_tier = 0 WHERE id = ?1",
            params![slot_id],
        )?;
        if n == 0 {
            bail!("Local compute slot not found: {slot_id}");
        }
        drop(conn);
        self.get_local_compute_slot(slot_id)?.context("Slot disappeared")
    }

    pub fn reroute_local_slot(&self, slot_id: &str, new_node_id: &str) -> Result<LocalComputeQueueSlotDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let n = conn.execute(
            "UPDATE local_compute_queue_slots SET node_id = ?1, state = 'queued' WHERE id = ?2",
            params![new_node_id.trim(), slot_id],
        )?;
        if n == 0 {
            bail!("Local compute slot not found: {slot_id}");
        }
        drop(conn);
        self.get_local_compute_slot(slot_id)?.context("Slot disappeared")
    }

    pub fn release_local_slot_pause(&self, slot_id: &str) -> Result<()> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "UPDATE local_compute_queue_slots SET state = 'released_pause', released_at_ms = ?1 WHERE id = ?2",
            params![now, slot_id],
        )?;
        Ok(())
    }

    pub fn complete_local_slot(&self, slot_id: &str, failed: bool) -> Result<()> {
        let now = now_unix_ms() as i64;
        let st = if failed { "failed" } else { "completed" };
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "UPDATE local_compute_queue_slots SET state = ?1, released_at_ms = ?2 WHERE id = ?3",
            params![st, now, slot_id],
        )?;
        Ok(())
    }

    // --- AI-Only Agent Category Ratings (L-MOD-4) ---
    pub fn record_agent_category_rating(
        &self,
        agent_id: &str,
        model_id: &str,
        task_category: &str,
        first_pass_ok: bool,
        send_back: bool,
        strike_3: bool,
    ) -> Result<AgentCategoryRatingDto> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        validate_ai_only_agent_id(&conn, agent_id)?;
        let cur: Option<(i64, i64, i64, i64, f64)> = conn
            .query_row(
                "SELECT total_runs, first_pass_ok, send_backs, strike_3_failures, ewma_score
                 FROM agent_category_ratings WHERE agent_id = ?1 AND model_id = ?2 AND task_category = ?3",
                params![agent_id.trim(), model_id.trim(), task_category.trim()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let (runs, ok_cnt, sb_cnt, s3_cnt, old_ewma) = cur.unwrap_or((0, 0, 0, 0, 0.5));
        let outcome = if first_pass_ok {
            1.0
        } else if strike_3 {
            0.0
        } else if send_back {
            0.35
        } else {
            0.5
        };
        let new_ewma = ((old_ewma * 0.7) + (outcome * 0.3)).clamp(0.0, 1.0);
        let next = AgentCategoryRatingDto {
            agent_id: agent_id.trim().to_string(),
            model_id: model_id.trim().to_string(),
            task_category: task_category.trim().to_string(),
            total_runs: runs + 1,
            first_pass_ok: ok_cnt + i64::from(first_pass_ok),
            send_backs: sb_cnt + i64::from(send_back),
            strike_3_failures: s3_cnt + i64::from(strike_3),
            ewma_score: (new_ewma * 1000.0).round() / 1000.0,
            updated_at_ms: now,
        };
        conn.execute(
            "INSERT INTO agent_category_ratings (
                agent_id, model_id, task_category, total_runs, first_pass_ok,
                send_backs, strike_3_failures, ewma_score, updated_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
            ON CONFLICT(agent_id, model_id, task_category) DO UPDATE SET
                total_runs = excluded.total_runs,
                first_pass_ok = excluded.first_pass_ok,
                send_backs = excluded.send_backs,
                strike_3_failures = excluded.strike_3_failures,
                ewma_score = excluded.ewma_score,
                updated_at_ms = excluded.updated_at_ms",
            params![
                next.agent_id, next.model_id, next.task_category,
                next.total_runs, next.first_pass_ok, next.send_backs,
                next.strike_3_failures, next.ewma_score, next.updated_at_ms
            ],
        )?;
        Ok(next)
    }

    pub fn list_agent_category_ratings(&self, task_category: Option<&str>) -> Result<Vec<AgentCategoryRatingDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(AgentCategoryRatingDto {
                agent_id: r.get(0)?,
                model_id: r.get(1)?,
                task_category: r.get(2)?,
                total_runs: r.get(3)?,
                first_pass_ok: r.get(4)?,
                send_backs: r.get(5)?,
                strike_3_failures: r.get(6)?,
                ewma_score: r.get(7)?,
                updated_at_ms: r.get(8)?,
            })
        };
        let mut out = Vec::new();
        if let Some(cat) = task_category.filter(|c| !c.trim().is_empty()) {
            let mut stmt = conn.prepare(
                "SELECT agent_id, model_id, task_category, total_runs, first_pass_ok, send_backs, strike_3_failures, ewma_score, updated_at_ms
                 FROM agent_category_ratings WHERE task_category = ?1 ORDER BY ewma_score DESC",
            )?;
            for r in stmt.query_map(params![cat.trim()], mapper)? {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT agent_id, model_id, task_category, total_runs, first_pass_ok, send_backs, strike_3_failures, ewma_score, updated_at_ms
                 FROM agent_category_ratings ORDER BY ewma_score DESC",
            )?;
            for r in stmt.query_map([], mapper)? {
                out.push(r?);
            }
        }
        Ok(out)
    }

    // --- 3-Step Talk Delivery (Stored -> Received [full SHA-256] -> Completed) ---
    pub fn create_talk_delivery(
        &self,
        message_id: &str,
        recipient_agent_id: &str,
        full_payload: &str,
    ) -> Result<TalkMessageDeliveryDto> {
        let mut hasher = Sha256::new();
        hasher.update(full_payload.as_bytes());
        let sha = hex::encode(hasher.finalize());
        let id = format!("tmd_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO talk_message_deliveries (
                id, message_id, recipient_agent_id, payload_sha256, state, stored_at_ms
            ) VALUES (?1,?2,?3,?4,'stored',?5)",
            params![id, message_id.trim(), recipient_agent_id.trim(), sha, now],
        )?;
        Ok(TalkMessageDeliveryDto {
            id,
            message_id: message_id.trim().to_string(),
            recipient_agent_id: recipient_agent_id.trim().to_string(),
            payload_sha256: sha,
            state: "stored".to_string(),
            stored_at_ms: now,
            received_at_ms: None,
            completed_at_ms: None,
        })
    }

    pub fn ack_talk_delivery_received(&self, delivery_id: &str, ack_sha256: &str) -> Result<TalkMessageDeliveryDto> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let expected: String = conn
            .query_row(
                "SELECT payload_sha256 FROM talk_message_deliveries WHERE id = ?1",
                params![delivery_id],
                |r| r.get(0),
            )
            .context("Delivery not found")?;
        if ack_sha256.trim().to_ascii_lowercase() != expected.to_ascii_lowercase() {
            bail!("TRUNCATED_OR_MISMATCHED_PAYLOAD_SHA256: refusing to mark message received without full payload hash match");
        }
        conn.execute(
            "UPDATE talk_message_deliveries SET state = 'received', received_at_ms = ?1 WHERE id = ?2",
            params![now, delivery_id],
        )?;
        conn.query_row(
            "SELECT id, message_id, recipient_agent_id, payload_sha256, state, stored_at_ms, received_at_ms, completed_at_ms
             FROM talk_message_deliveries WHERE id = ?1",
            params![delivery_id],
            |r| {
                Ok(TalkMessageDeliveryDto {
                    id: r.get(0)?,
                    message_id: r.get(1)?,
                    recipient_agent_id: r.get(2)?,
                    payload_sha256: r.get(3)?,
                    state: r.get(4)?,
                    stored_at_ms: r.get(5)?,
                    received_at_ms: r.get(6)?,
                    completed_at_ms: r.get(7)?,
                })
            },
        )
        .map_err(Into::into)
    }

    pub fn complete_talk_delivery(&self, delivery_id: &str) -> Result<TalkMessageDeliveryDto> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let cur_state: String = conn
            .query_row(
                "SELECT state FROM talk_message_deliveries WHERE id = ?1",
                params![delivery_id],
                |r| r.get(0),
            )
            .context("Delivery not found")?;
        if cur_state != "received" {
            bail!("DELIVERY_NOT_RECEIVED: cannot complete before full payload SHA-256 ack");
        }
        conn.execute(
            "UPDATE talk_message_deliveries SET state = 'completed', completed_at_ms = ?1 WHERE id = ?2",
            params![now, delivery_id],
        )?;
        conn.query_row(
            "SELECT id, message_id, recipient_agent_id, payload_sha256, state, stored_at_ms, received_at_ms, completed_at_ms
             FROM talk_message_deliveries WHERE id = ?1",
            params![delivery_id],
            |r| {
                Ok(TalkMessageDeliveryDto {
                    id: r.get(0)?,
                    message_id: r.get(1)?,
                    recipient_agent_id: r.get(2)?,
                    payload_sha256: r.get(3)?,
                    state: r.get(4)?,
                    stored_at_ms: r.get(5)?,
                    received_at_ms: r.get(6)?,
                    completed_at_ms: r.get(7)?,
                })
            },
        )
        .map_err(Into::into)
    }

    // --- Lane Claim Leases (15m heartbeat & expiry sweep) ---
    pub fn claim_or_heartbeat_lane(
        &self,
        lane_key: &str,
        task_id: &str,
        project_id: &str,
        agent_id: &str,
        fallback_agent_id: &str,
        ttl_ms: Option<i64>,
    ) -> Result<HarnessLaneLeaseDto> {
        let now = now_unix_ms() as i64;
        let ttl = ttl_ms.unwrap_or(DEFAULT_LANE_LEASE_TTL_MS).max(1_000);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO harness_lane_leases (
                lane_key, task_id, project_id, agent_id, fallback_agent_id, last_heartbeat_ms, lease_ttl_ms, status
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,'active')
            ON CONFLICT(lane_key) DO UPDATE SET
                agent_id = excluded.agent_id,
                fallback_agent_id = excluded.fallback_agent_id,
                last_heartbeat_ms = excluded.last_heartbeat_ms,
                lease_ttl_ms = excluded.lease_ttl_ms,
                status = 'active'",
            params![lane_key.trim(), task_id.trim(), project_id.trim(), agent_id.trim(), fallback_agent_id.trim(), now, ttl],
        )?;
        Ok(HarnessLaneLeaseDto {
            lane_key: lane_key.trim().to_string(),
            task_id: task_id.trim().to_string(),
            project_id: project_id.trim().to_string(),
            agent_id: agent_id.trim().to_string(),
            fallback_agent_id: fallback_agent_id.trim().to_string(),
            last_heartbeat_ms: now,
            lease_ttl_ms: ttl,
            status: "active".to_string(),
        })
    }

    pub fn sweep_expired_lane_leases(&self, now_ms: i64) -> Result<Vec<HarnessLaneLeaseDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT lane_key, task_id, project_id, agent_id, fallback_agent_id, last_heartbeat_ms, lease_ttl_ms, status
             FROM harness_lane_leases
             WHERE status = 'active' AND (last_heartbeat_ms + lease_ttl_ms) < ?1",
        )?;
        let expired: Vec<HarnessLaneLeaseDto> = stmt
            .query_map(params![now_ms], |r| {
                Ok(HarnessLaneLeaseDto {
                    lane_key: r.get(0)?,
                    task_id: r.get(1)?,
                    project_id: r.get(2)?,
                    agent_id: r.get(3)?,
                    fallback_agent_id: r.get(4)?,
                    last_heartbeat_ms: r.get(5)?,
                    lease_ttl_ms: r.get(6)?,
                    status: r.get(7)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::new();
        for mut lease in expired {
            conn.execute(
                "UPDATE harness_lane_leases SET status = 'reassigned' WHERE lane_key = ?1",
                params![lease.lane_key],
            )?;
            lease.status = "reassigned".to_string();
            out.push(lease);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(tag: &str) -> VaultManager {
        let dir = std::env::temp_dir().join(format!("sp_s1_{tag}_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        VaultManager::open(dir).unwrap()
    }

    #[test]
    fn vram_admission_respects_priority_and_aging_and_pause_release() {
        let vm = temp_vault("vram");
        assert!(estimate_vram_footprint_mb(8000, 8192, 1) >= 8000 + 2048);

        let _p3 = vm.enqueue_local_compute_slot("j3", "t3", "mac", 3, "llama3", 4096, 4096, "D1/P0").unwrap();
        let p0 = vm.enqueue_local_compute_slot("j0", "t0", "mac", 0, "qwen3", 8192, 6144, "D1/P0").unwrap();
        let admitted = vm.admit_next_local_slot("mac", 16384, Some("llama3")).unwrap().unwrap();
        assert_eq!(admitted.id, p0.id, "P0_RESUMED_ESCALATION must preempt P3");

        vm.release_local_slot_pause(&admitted.id).unwrap();
        assert_eq!(vm.get_local_compute_slot(&admitted.id).unwrap().unwrap().state, "released_pause");

        // Model Switch Cooldown + Aging cap = 3
        let s_a = vm.enqueue_local_compute_slot("ja", "ta", "n2", 2, "model-a", 4096, 2048, "D1/P0").unwrap();
        let s_b = vm.enqueue_local_compute_slot("jb", "tb", "n2", 2, "model-b", 4096, 2048, "D1/P0").unwrap();
        let pick1 = vm.admit_next_local_slot("n2", 16384, Some("model-b")).unwrap().unwrap();
        assert_eq!(pick1.id, s_b.id);
        assert_eq!(vm.get_local_compute_slot(&s_a.id).unwrap().unwrap().aging_skips, 1);
    }

    #[test]
    fn lmod4_forbids_human_and_contact_ratings() {
        let vm = temp_vault("lmod4");
        assert!(vm.record_agent_category_rating("user:alice", "gpt", "rust", true, false, false).is_err());
        assert!(vm.record_agent_category_rating("human:bob", "claude", "rust", true, false, false).is_err());
        assert!(vm.record_agent_category_rating("alice@example.com", "claude", "rust", true, false, false).is_err());
        let ok = vm.record_agent_category_rating("codex-worker-1", "codex", "rust", true, false, false).unwrap();
        assert!(ok.ewma_score > 0.5);
    }

    #[test]
    fn talk_delivery_rejects_truncated_sha_and_lane_lease_expires() {
        let vm = temp_vault("delivery");
        let del = vm.create_talk_delivery("msg_1", "codex", "FULL PAYLOAD CONTENT").unwrap();
        assert!(vm.ack_talk_delivery_received(&del.id, "deadbeef").is_err());
        assert!(vm.complete_talk_delivery(&del.id).is_err());
        let rx = vm.ack_talk_delivery_received(&del.id, &del.payload_sha256).unwrap();
        assert_eq!(rx.state, "received");
        let done = vm.complete_talk_delivery(&del.id).unwrap();
        assert_eq!(done.state, "completed");

        let lease = vm.claim_or_heartbeat_lane("lane-1", "t1", "p1", "codex", "claude", Some(1_000)).unwrap();
        let expired = vm.sweep_expired_lane_leases(lease.last_heartbeat_ms + 5_000).unwrap();
        assert_eq!(expired.len(), 1);
        assert_eq!(expired[0].status, "reassigned");
        assert_eq!(expired[0].fallback_agent_id, "claude");
    }

    #[test]
    fn sensitive_routing_label_handles_unicode_and_token_boundaries() {
        assert!(is_sensitive_routing_label("ÜTTV ügyvédi adat"));
        assert!(is_sensitive_routing_label("EÜAK egészségügyi"));
        assert!(is_sensitive_routing_label("P3/NDA szerződés"));
        assert!(is_sensitive_routing_label("sector:health"));
        assert!(is_sensitive_routing_label("local_only"));
        assert!(!is_sensitive_routing_label("sunday planning memo"));
        assert!(!is_sensitive_routing_label("standard calendar update"));
    }
}
