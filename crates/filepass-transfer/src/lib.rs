use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Instant, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use filepass_core::{
    ConflictPolicy, ContinueTransferRequest, CopyPassPlanItem, CopyPassPlanRequest,
    CopyPassPlanResponse, CreateTransferRequest, TransferAuditEntry, TransferErrorGroup,
    TransferEvent, TransferItem, TransferItemStatus, TransferJob, TransferJobCloudSnapshot,
    TransferJobItemsPage, TransferJobStatus, TransferMode, TransferOptions,
    TransferPreflightRequest, TransferPreflightResponse, VfsUri,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sysinfo::Disks;
use tokio::sync::{Mutex, Notify, RwLock, Semaphore, broadcast, mpsc};
use tokio::task::JoinSet;
use uuid::Uuid;
use walkdir::WalkDir;

const SMALL_FILE_THRESHOLD: u64 = 4 * 1024 * 1024;
const CHECKPOINT_INTERVAL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CONCURRENT_WORKERS: usize = 4;
const MAX_VOLUME_CONCURRENCY: usize = 2;
const WIRE_MAX_ITEMS: usize = 200;
const WS_EMIT_MIN_INTERVAL_MS: u64 = 150;
const DB_PERSIST_INTERVAL_MS: u64 = 5000;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Adaptive FilePass SafeCopy buffer size based on file size.
pub fn adaptive_buffer_size(file_size: u64) -> usize {
    if file_size < 1024 * 1024 {
        64 * 1024
    } else if file_size < 64 * 1024 * 1024 {
        1024 * 1024
    } else {
        4 * 1024 * 1024
    }
}

struct JobControl {
    paused: AtomicBool,
    cancelled: AtomicBool,
    replaced: AtomicBool,
    notify: Notify,
}

impl JobControl {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            paused: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
            replaced: AtomicBool::new(false),
            notify: Notify::new(),
        })
    }

    async fn wait_if_paused(&self) -> bool {
        while self.paused.load(Ordering::SeqCst) {
            if self.cancelled.load(Ordering::SeqCst) || self.replaced.load(Ordering::SeqCst) {
                return false;
            }
            self.notify.notified().await;
        }
        !self.cancelled.load(Ordering::SeqCst) && !self.replaced.load(Ordering::SeqCst)
    }
}

pub fn normalize_error_group_key(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("no space left on device")
        || lower.contains("os error 28")
        || lower.contains("there is not enough space")
        || lower.contains("disk full")
        || lower.contains("cél meghajtó megtelt")
    {
        return "Nincs elég szabad hely a cél meghajtón (No space left on device, os error 28)"
            .to_string();
    }
    if lower.contains("permission denied") || lower.contains("os error 13") {
        return "Hozzáférés megtagadva (Permission denied, os error 13)".to_string();
    }
    if lower.contains("no such file or directory") || lower.contains("os error 2") {
        return "Forrás vagy cél nem található (No such file or directory)".to_string();
    }
    if lower.contains("read-only file system") || lower.contains("os error 30") {
        return "Csak olvasható fájlrendszer (Read-only file system)".to_string();
    }
    if lower.contains("blake3 verification mismatch") {
        return "BLAKE3 ellenőrzési eltérés (adatkorrupció másolás közben)".to_string();
    }
    if lower.contains("levált") || lower.contains("nem érhető el") {
        return "A cél meghajtó vagy útvonal nem érhető el".to_string();
    }
    let first_line = raw.lines().next().unwrap_or(raw).trim();
    if let Some(pos) = first_line.find("/.filepass-")
        && let Some(colon) = first_line[pos..].find(':')
    {
        let head = &first_line[..pos];
        let tail = first_line[pos + colon..].trim();
        let combined = format!("{head}<temp-part>{tail}");
        return combined.chars().take(140).collect();
    }
    first_line.chars().take(140).collect()
}

fn dest_volume_mount_root(dest_path: &Path) -> Option<PathBuf> {
    let s = dest_path.to_string_lossy();
    #[cfg(unix)]
    {
        if s.starts_with("/Volumes/") {
            let parts: Vec<&str> = s.split('/').collect();
            if parts.len() >= 3 && !parts[2].is_empty() {
                return Some(PathBuf::from(format!("/Volumes/{}", parts[2])));
            }
        }
        if s.starts_with("/media/") || s.starts_with("/mnt/") {
            let parts: Vec<&str> = s.split('/').collect();
            if parts.len() >= 4 && !parts[3].is_empty() {
                return Some(PathBuf::from(format!(
                    "/{}/{}/{}",
                    parts[1], parts[2], parts[3]
                )));
            }
        }
    }
    #[cfg(windows)]
    {
        if s.len() >= 2 && s.as_bytes()[1] == b':' {
            return Some(PathBuf::from(format!("{}\\", &s[..2])));
        }
    }
    None
}

pub fn detect_fatal_dest_error(err: &anyhow::Error, dest_path: &Path) -> Option<String> {
    let mut is_full = false;
    for cause in err.chain() {
        if let Some(io_err) = cause.downcast_ref::<std::io::Error>() {
            if matches!(io_err.raw_os_error(), Some(28) | Some(112)) {
                is_full = true;
                break;
            }
            if io_err.kind() == std::io::ErrorKind::StorageFull {
                is_full = true;
                break;
            }
        }
    }
    let full_text = format!("{err:#}").to_ascii_lowercase();
    if is_full
        || full_text.contains("no space left on device")
        || full_text.contains("os error 28")
        || full_text.contains("os error 112")
        || full_text.contains("there is not enough space on the disk")
        || full_text.contains("disk full")
    {
        let vol = volume_bucket(dest_path);
        return Some(format!(
            "A cél meghajtó ({vol}) megtelt — nincs elég szabad hely (ENOSPC / os error 28). Szabadíts fel helyet vagy válassz másik célmappát a Folytatáshoz!"
        ));
    }
    if let Some(mount_root) = dest_volume_mount_root(dest_path)
        && !mount_root.exists()
    {
        return Some(format!(
            "A cél meghajtó ({}) levált vagy nem elérhető. Csatlakoztasd újra és kattints a Folytatásra!",
            mount_root.display()
        ));
    }
    None
}

pub fn dest_volume_space(dest_dir: &Path) -> (u64, u64, String) {
    let mut probe = dest_dir.to_path_buf();
    while !probe.exists() {
        if let Some(parent) = probe.parent() {
            probe = parent.to_path_buf();
        } else {
            break;
        }
    }
    let canon = fs::canonicalize(&probe).unwrap_or(probe);
    let disks = Disks::new_with_refreshed_list();
    let best = disks
        .iter()
        .filter(|d| canon.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len());
    if let Some(d) = best {
        let name = d.name().to_string_lossy().to_string();
        let mp = d.mount_point().to_string_lossy().to_string();
        let label = if name.trim().is_empty() { mp } else { name };
        return (d.available_space(), d.total_space(), label);
    }
    (0, 0, volume_bucket(dest_dir))
}

pub fn compact_job_for_wire(job: &TransferJob, max_items: usize) -> TransferJob {
    let mut compact = job.clone();
    if compact.items.len() <= max_items {
        compact.items_truncated = false;
        return compact;
    }
    let total_len = compact.items.len();
    let mut picked: Vec<TransferItem> = Vec::with_capacity(max_items);
    for wanted in [
        TransferItemStatus::Running,
        TransferItemStatus::Verifying,
        TransferItemStatus::Failed,
        TransferItemStatus::Pending,
        TransferItemStatus::Done,
        TransferItemStatus::Skipped,
    ] {
        for it in &compact.items {
            if picked.len() >= max_items {
                break;
            }
            if it.status == wanted {
                picked.push(it.clone());
            }
        }
        if picked.len() >= max_items {
            break;
        }
    }
    compact.items = picked;
    compact.items_truncated = total_len > max_items;
    compact
}

struct JobPlanDirs {
    dirs_to_create: Vec<PathBuf>,
    move_dir_roots: Vec<PathBuf>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct JobMetaContext {
    actor_sub: String,
    device_name: String,
    source_summary: String,
    dest_summary: String,
    started_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ResumePartMeta {
    src_size: u64,
    src_mtime_ms: u64,
    bytes_written: u64,
    target_path: String,
}

struct JournalDb {
    conn: std::sync::Mutex<Connection>,
}

fn job_status_str(status: TransferJobStatus) -> &'static str {
    match status {
        TransferJobStatus::Queued => "queued",
        TransferJobStatus::Running => "running",
        TransferJobStatus::Paused => "paused",
        TransferJobStatus::Completed => "completed",
        TransferJobStatus::CompletedWithErrors => "completed_with_errors",
        TransferJobStatus::Cancelled => "cancelled",
    }
}

impl JournalDb {
    fn open(dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&dir)
            .with_context(|| format!("Failed to create transfer journal dir {}", dir.display()))?;
        let db_path = dir.join("transfers.db");
        let conn = Connection::open(&db_path)
            .with_context(|| format!("Failed to open transfer journal {}", db_path.display()))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            CREATE TABLE IF NOT EXISTS transfer_jobs (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                job_json TEXT NOT NULL,
                meta_json TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS transfer_audit_log (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                mode TEXT NOT NULL,
                label TEXT NOT NULL,
                actor_sub TEXT NOT NULL,
                device_name TEXT NOT NULL,
                source_summary TEXT NOT NULL,
                dest_summary TEXT NOT NULL,
                total_files INTEGER NOT NULL,
                completed_files INTEGER NOT NULL,
                failed_files INTEGER NOT NULL,
                total_bytes INTEGER NOT NULL,
                verified_blake3 INTEGER NOT NULL,
                status TEXT NOT NULL,
                started_at_ms INTEGER NOT NULL,
                finished_at_ms INTEGER NOT NULL,
                duration_ms INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_finished ON transfer_audit_log(finished_at_ms DESC);
            ",
        )?;
        for (col, defn) in [
            ("transfer_kind", "TEXT NOT NULL DEFAULT ''"),
            ("source_machine", "TEXT NOT NULL DEFAULT ''"),
            ("dest_machine", "TEXT NOT NULL DEFAULT ''"),
            ("encryption_alg", "TEXT NOT NULL DEFAULT ''"),
            ("transport_route", "TEXT NOT NULL DEFAULT ''"),
            ("delta_saved_bytes", "INTEGER NOT NULL DEFAULT 0"),
            ("wire_bytes", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let sql = format!("ALTER TABLE transfer_audit_log ADD COLUMN {col} {defn}");
            let _ = conn.execute(&sql, []);
        }
        Ok(Self {
            conn: std::sync::Mutex::new(conn),
        })
    }

    fn upsert_job(&self, job: &TransferJob, ctx: &JobMetaContext) {
        let Ok(job_json) = serde_json::to_string(job) else {
            return;
        };
        let Ok(meta_json) = serde_json::to_string(ctx) else {
            return;
        };
        let Ok(conn) = self.conn.lock() else {
            return;
        };
        let _ = conn.execute(
            "INSERT INTO transfer_jobs (id, status, job_json, meta_json, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               status = excluded.status,
               job_json = excluded.job_json,
               meta_json = excluded.meta_json,
               updated_at_ms = excluded.updated_at_ms",
            params![
                job.id,
                job_status_str(job.status),
                job_json,
                meta_json,
                now_ms() as i64
            ],
        );
    }

    fn load_unfinished_jobs(&self) -> Vec<(TransferJob, JobMetaContext)> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT job_json, meta_json FROM transfer_jobs
             WHERE status IN ('queued', 'running', 'paused', 'completed_with_errors')
             ORDER BY updated_at_ms DESC LIMIT 20",
        ) else {
            return Vec::new();
        };
        let rows = match stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };
        let mut out = Vec::new();
        for row in rows.flatten() {
            if let Ok(mut job) = serde_json::from_str::<TransferJob>(&row.0) {
                let ctx = serde_json::from_str::<JobMetaContext>(&row.1).unwrap_or_default();
                if job.dest_dir.is_none() && !ctx.dest_summary.is_empty() {
                    job.dest_dir = Some(ctx.dest_summary.clone());
                }
                if job.source_summary.is_none() && !ctx.source_summary.is_empty() {
                    job.source_summary = Some(ctx.source_summary.clone());
                }
                if job.status != TransferJobStatus::CompletedWithErrors {
                    job.status = TransferJobStatus::Paused;
                }
                job.resumable = true;
                job.current_file = None;
                for item in &mut job.items {
                    if matches!(
                        item.status,
                        TransferItemStatus::Running | TransferItemStatus::Verifying
                    ) {
                        item.status = TransferItemStatus::Pending;
                    }
                }
                recompute_job_aggregates(&mut job, 0, None);
                out.push((job, ctx));
            }
        }
        out
    }

    fn delete_job(&self, job_id: &str) {
        let Ok(conn) = self.conn.lock() else {
            return;
        };
        let _ = conn.execute("DELETE FROM transfer_jobs WHERE id = ?1", params![job_id]);
    }

    fn insert_audit(&self, entry: &TransferAuditEntry) {
        let Ok(conn) = self.conn.lock() else {
            return;
        };
        let _ = conn.execute(
            "INSERT OR REPLACE INTO transfer_audit_log
             (id, job_id, mode, label, actor_sub, device_name, source_summary, dest_summary,
              total_files, completed_files, failed_files, total_bytes, verified_blake3,
              status, started_at_ms, finished_at_ms, duration_ms,
              transfer_kind, source_machine, dest_machine, encryption_alg,
              transport_route, delta_saved_bytes, wire_bytes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                     ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
            params![
                entry.id,
                entry.job_id,
                entry.mode,
                entry.label,
                entry.actor_sub,
                entry.device_name,
                entry.source_summary,
                entry.dest_summary,
                entry.total_files as i64,
                entry.completed_files as i64,
                entry.failed_files as i64,
                entry.total_bytes as i64,
                if entry.verified_blake3 { 1i64 } else { 0i64 },
                entry.status,
                entry.started_at_ms as i64,
                entry.finished_at_ms as i64,
                entry.duration_ms as i64,
                entry.transfer_kind,
                entry.source_machine,
                entry.dest_machine,
                entry.encryption_alg,
                entry.transport_route,
                entry.delta_saved_bytes as i64,
                entry.wire_bytes as i64,
            ],
        );
    }

    fn list_audit(&self, limit: usize) -> Vec<TransferAuditEntry> {
        let Ok(conn) = self.conn.lock() else {
            return Vec::new();
        };
        let Ok(mut stmt) = conn.prepare(
            "SELECT id, job_id, mode, label, actor_sub, device_name, source_summary, dest_summary,
                    total_files, completed_files, failed_files, total_bytes, verified_blake3,
                    status, started_at_ms, finished_at_ms, duration_ms,
                    transfer_kind, source_machine, dest_machine, encryption_alg,
                    transport_route, delta_saved_bytes, wire_bytes
             FROM transfer_audit_log
             ORDER BY finished_at_ms DESC LIMIT ?1",
        ) else {
            return Vec::new();
        };
        let rows = match stmt.query_map(params![limit.clamp(1, 1000) as i64], |r| {
            Ok(TransferAuditEntry {
                id: r.get(0)?,
                job_id: r.get(1)?,
                mode: r.get(2)?,
                label: r.get(3)?,
                actor_sub: r.get(4)?,
                device_name: r.get(5)?,
                source_summary: r.get(6)?,
                dest_summary: r.get(7)?,
                total_files: r.get::<_, i64>(8)? as usize,
                completed_files: r.get::<_, i64>(9)? as usize,
                failed_files: r.get::<_, i64>(10)? as usize,
                total_bytes: r.get::<_, i64>(11)? as u64,
                verified_blake3: r.get::<_, i64>(12)? != 0,
                status: r.get(13)?,
                started_at_ms: r.get::<_, i64>(14)? as u64,
                finished_at_ms: r.get::<_, i64>(15)? as u64,
                duration_ms: r.get::<_, i64>(16)? as u64,
                transfer_kind: r.get::<_, String>(17).unwrap_or_default(),
                source_machine: r.get::<_, String>(18).unwrap_or_default(),
                dest_machine: r.get::<_, String>(19).unwrap_or_default(),
                encryption_alg: r.get::<_, String>(20).unwrap_or_default(),
                transport_route: r.get::<_, String>(21).unwrap_or_default(),
                delta_saved_bytes: r.get::<_, i64>(22).unwrap_or(0).max(0) as u64,
                wire_bytes: r.get::<_, i64>(23).unwrap_or(0).max(0) as u64,
            })
        }) {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        };
        rows.flatten().collect()
    }
}

#[derive(Clone)]
pub struct TransferManager {
    jobs: Arc<RwLock<HashMap<String, TransferJob>>>,
    controls: Arc<RwLock<HashMap<String, Arc<JobControl>>>>,
    plan_dirs: Arc<Mutex<HashMap<String, JobPlanDirs>>>,
    job_meta: Arc<Mutex<HashMap<String, JobMetaContext>>>,
    mem_audit: Arc<Mutex<Vec<TransferAuditEntry>>>,
    journal: Option<Arc<JournalDb>>,
    volume_locks: Arc<Mutex<HashMap<String, Arc<Semaphore>>>>,
    queue_notify: Arc<Notify>,
    force_parallel_ids: Arc<RwLock<HashSet<String>>>,
    events_tx: broadcast::Sender<TransferEvent>,
}

impl Default for TransferManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TransferManager {
    pub fn new() -> Self {
        let (events_tx, _) = broadcast::channel(512);
        Self {
            jobs: Arc::new(RwLock::new(HashMap::new())),
            controls: Arc::new(RwLock::new(HashMap::new())),
            plan_dirs: Arc::new(Mutex::new(HashMap::new())),
            job_meta: Arc::new(Mutex::new(HashMap::new())),
            mem_audit: Arc::new(Mutex::new(Vec::new())),
            journal: None,
            volume_locks: Arc::new(Mutex::new(HashMap::new())),
            queue_notify: Arc::new(Notify::new()),
            force_parallel_ids: Arc::new(RwLock::new(HashSet::new())),
            events_tx,
        }
    }

    pub fn open(journal_dir: PathBuf) -> Result<Self> {
        let db = Arc::new(JournalDb::open(journal_dir)?);
        let unfinished = db.load_unfinished_jobs();
        let (events_tx, _) = broadcast::channel(512);
        let mut jobs_map = HashMap::new();
        let mut meta_map = HashMap::new();
        for (job, ctx) in unfinished {
            let jid = job.id.clone();
            jobs_map.insert(jid.clone(), job);
            meta_map.insert(jid, ctx);
        }
        Ok(Self {
            jobs: Arc::new(RwLock::new(jobs_map)),
            controls: Arc::new(RwLock::new(HashMap::new())),
            plan_dirs: Arc::new(Mutex::new(HashMap::new())),
            job_meta: Arc::new(Mutex::new(meta_map)),
            mem_audit: Arc::new(Mutex::new(Vec::new())),
            journal: Some(db),
            volume_locks: Arc::new(Mutex::new(HashMap::new())),
            queue_notify: Arc::new(Notify::new()),
            force_parallel_ids: Arc::new(RwLock::new(HashSet::new())),
            events_tx,
        })
    }

    async fn persist_job_snapshot(&self, job: &TransferJob) {
        if let Some(ref db) = self.journal {
            let ctx = self
                .job_meta
                .lock()
                .await
                .get(&job.id)
                .cloned()
                .unwrap_or_default();
            db.upsert_job(job, &ctx);
        }
    }

    pub async fn record_audit_event(
        &self,
        job: &TransferJob,
        status_override: Option<&str>,
    ) -> TransferAuditEntry {
        let ctx = self
            .job_meta
            .lock()
            .await
            .get(&job.id)
            .cloned()
            .unwrap_or_default();
        let finished_ms = now_ms();
        let started_ms = if ctx.started_at_ms > 0 {
            ctx.started_at_ms
        } else {
            job.created_at_ms
        };
        let status = status_override
            .map(str::to_string)
            .unwrap_or_else(|| job_status_str(job.status).to_string());
        let entry = TransferAuditEntry {
            id: Uuid::new_v4().to_string(),
            job_id: job.id.clone(),
            mode: match job.mode {
                TransferMode::Copy => "copy".to_string(),
                TransferMode::Move => "move".to_string(),
            },
            label: job.label.clone().unwrap_or_else(|| {
                if job.mode == TransferMode::Move {
                    "Áthelyezés".to_string()
                } else {
                    "Másolás".to_string()
                }
            }),
            actor_sub: ctx.actor_sub,
            device_name: ctx.device_name,
            source_summary: ctx.source_summary,
            dest_summary: ctx.dest_summary,
            total_files: job.total_files,
            completed_files: job.completed_files,
            failed_files: job.failed_files,
            total_bytes: job.bytes_done.max(job.total_bytes),
            verified_blake3: job.verify_after_copy,
            status,
            started_at_ms: started_ms,
            finished_at_ms: finished_ms,
            duration_ms: finished_ms.saturating_sub(started_ms),
            transfer_kind: job.transfer_kind.clone(),
            source_machine: job.source_machine.clone(),
            dest_machine: job.dest_machine.clone(),
            encryption_alg: job.encryption_alg.clone(),
            transport_route: job.transport_route.clone(),
            delta_saved_bytes: job.delta_saved_bytes,
            wire_bytes: job.wire_bytes,
        };
        if let Some(ref db) = self.journal {
            db.insert_audit(&entry);
        }
        let mut mem = self.mem_audit.lock().await;
        mem.insert(0, entry.clone());
        if mem.len() > 500 {
            mem.truncate(500);
        }
        entry
    }

    async fn record_audit(&self, job: &TransferJob) {
        let _ = self.record_audit_event(job, None).await;
    }

    pub async fn register_external_job(
        &self,
        job: TransferJob,
        actor_sub: Option<String>,
        device_name: Option<String>,
        source_summary: String,
        dest_summary: String,
    ) {
        let ctrl = JobControl::new();
        let ctx = JobMetaContext {
            actor_sub: actor_sub.unwrap_or_else(|| "local".to_string()),
            device_name: device_name.unwrap_or_else(|| "local-node".to_string()),
            source_summary,
            dest_summary,
            started_at_ms: job.created_at_ms,
        };
        self.job_meta
            .lock()
            .await
            .insert(job.id.clone(), ctx.clone());
        self.controls.write().await.insert(job.id.clone(), ctrl);
        self.jobs.write().await.insert(job.id.clone(), job.clone());
        if let Some(ref db) = self.journal {
            db.upsert_job(&job, &ctx);
        }
        let _ = self.events_tx.send(TransferEvent::JobUpdated {
            job: compact_job_for_wire(&job, WIRE_MAX_ITEMS),
        });
    }

    pub async fn update_external_job(&self, job: TransferJob, persist_db: bool) {
        self.jobs.write().await.insert(job.id.clone(), job.clone());
        if persist_db
            && let Some(ref db) = self.journal
        {
            let meta = self.job_meta.lock().await;
            if let Some(ctx) = meta.get(&job.id) {
                db.upsert_job(&job, ctx);
            }
        }
        let _ = self.events_tx.send(TransferEvent::JobUpdated {
            job: compact_job_for_wire(&job, WIRE_MAX_ITEMS),
        });
    }

    pub async fn complete_external_job(&self, job: TransferJob) {
        self.jobs.write().await.insert(job.id.clone(), job.clone());
        self.controls.write().await.remove(&job.id);
        if let Some(ref db) = self.journal {
            let meta = self.job_meta.lock().await;
            if let Some(ctx) = meta.get(&job.id) {
                db.upsert_job(&job, ctx);
            }
        }
        self.record_audit(&job).await;
        let _ = self.events_tx.send(TransferEvent::JobUpdated {
            job: compact_job_for_wire(&job, WIRE_MAX_ITEMS),
        });
        self.queue_notify.notify_waiters();
    }

    pub async fn check_external_control(&self, job_id: &str) -> bool {
        let ctrl = self.controls.read().await.get(job_id).cloned();
        match ctrl {
            Some(c) => c.wait_if_paused().await,
            None => true,
        }
    }

    pub async fn list_audit_log(&self, limit: usize) -> Vec<TransferAuditEntry> {
        if let Some(ref db) = self.journal {
            return db.list_audit(limit);
        }
        let mem = self.mem_audit.lock().await;
        mem.iter().take(limit.clamp(1, 500)).cloned().collect()
    }

    pub async fn export_audit_csv(&self, limit: usize) -> String {
        let rows = self.list_audit_log(limit).await;
        let mut out = String::from(
            "id,job_id,mode,label,actor_sub,device_name,source_summary,dest_summary,total_files,completed_files,failed_files,total_bytes,verified_blake3,status,started_at_ms,finished_at_ms,duration_ms\n",
        );
        let esc = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        for r in rows {
            out.push_str(&format!(
                "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}\n",
                esc(&r.id),
                esc(&r.job_id),
                esc(&r.mode),
                esc(&r.label),
                esc(&r.actor_sub),
                esc(&r.device_name),
                esc(&r.source_summary),
                esc(&r.dest_summary),
                r.total_files,
                r.completed_files,
                r.failed_files,
                r.total_bytes,
                r.verified_blake3,
                esc(&r.status),
                r.started_at_ms,
                r.finished_at_ms,
                r.duration_ms
            ));
        }
        out
    }

    pub fn subscribe(&self) -> broadcast::Receiver<TransferEvent> {
        self.events_tx.subscribe()
    }

    fn emit_job_updated(&self, job: &TransferJob) {
        let _ = self.events_tx.send(TransferEvent::JobUpdated {
            job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
        });
    }

    pub async fn list_jobs(&self) -> Vec<TransferJob> {
        let mut out: Vec<TransferJob> = self.jobs.read().await.values().cloned().collect();
        out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        out
    }

    pub async fn list_jobs_compact(&self) -> Vec<TransferJob> {
        let mut out: Vec<TransferJob> = self
            .jobs
            .read()
            .await
            .values()
            .map(|j| compact_job_for_wire(j, WIRE_MAX_ITEMS))
            .collect();
        out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        out
    }

    pub async fn get_job(&self, job_id: &str) -> Option<TransferJob> {
        self.jobs.read().await.get(job_id).cloned()
    }

    pub async fn preflight(&self, req: TransferPreflightRequest) -> Result<TransferPreflightResponse> {
        let dest_uri = VfsUri::parse(&req.dest_dir)?;
        let dest_dir = dest_uri
            .as_local_path()
            .context("A cél csak helyi mappa lehet")?;
        let mut source_paths = Vec::with_capacity(req.sources.len());
        for s in &req.sources {
            let u = VfsUri::parse(s)?;
            if let Some(p) = u.as_local_path() {
                source_paths.push(p);
            }
        }
        let skip_hidden = req.skip_hidden_system;
        let exclude = req.exclude_patterns.clone();

        tokio::task::spawn_blocking(move || -> Result<TransferPreflightResponse> {
            let started = Instant::now();
            let mut estimated_files = 0usize;
            let mut estimated_bytes = 0u64;
            let mut scan_truncated = false;
            let opts = TransferOptions {
                skip_hidden_system: skip_hidden,
                exclude_patterns: exclude,
                ..Default::default()
            };

            'outer: for src in &source_paths {
                let Ok(meta) = fs::metadata(src) else {
                    continue;
                };
                if meta.is_file() {
                    if !should_skip_path(src, &opts) {
                        estimated_files += 1;
                        estimated_bytes = estimated_bytes.saturating_add(meta.len());
                    }
                    continue;
                }
                if meta.is_dir() {
                    for entry in WalkDir::new(src).into_iter().filter_map(Result::ok) {
                        if started.elapsed().as_millis() > 1500 || estimated_files >= 250_000 {
                            scan_truncated = true;
                            break 'outer;
                        }
                        if should_skip_path(entry.path(), &opts) {
                            continue;
                        }
                        if entry.file_type().is_file() {
                            estimated_files += 1;
                            if let Ok(m) = entry.metadata() {
                                estimated_bytes = estimated_bytes.saturating_add(m.len());
                            }
                        }
                    }
                }
            }

            let (dest_free_bytes, dest_total_bytes, dest_volume_label) =
                dest_volume_space(&dest_dir);
            let enough_space = dest_total_bytes == 0 || dest_free_bytes >= estimated_bytes;
            let warning = if !enough_space {
                let need_gb = estimated_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                let free_gb = dest_free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                Some(format!(
                    "Figyelem: a kiválasztott források mérete ({need_gb:.2} GB) meghaladja a cél meghajtó ({dest_volume_label}) szabad tárhelyét ({free_gb:.2} GB)!"
                ))
            } else {
                None
            };

            Ok(TransferPreflightResponse {
                estimated_files,
                estimated_bytes,
                dest_free_bytes,
                dest_total_bytes,
                enough_space,
                scan_truncated,
                dest_volume_label,
                warning,
            })
        })
        .await?
    }

    pub async fn plan_copypass(&self, req: CopyPassPlanRequest) -> Result<CopyPassPlanResponse> {
        let dest_trimmed = req.dest_dir.trim();
        let dest_dir = if dest_trimmed.is_empty() {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/"))
        } else if let Ok(u) = VfsUri::parse(dest_trimmed) {
            u.as_local_path()
                .context("A CopyPass cél csak helyi mappa lehet")?
        } else {
            PathBuf::from(dest_trimmed)
        };

        let mut source_paths = Vec::with_capacity(req.sources.len());
        for s in &req.sources {
            let t = s.trim();
            if t.is_empty() {
                continue;
            }
            if let Ok(u) = VfsUri::parse(t) {
                if let Some(p) = u.as_local_path() {
                    source_paths.push(p);
                }
            } else {
                source_paths.push(PathBuf::from(t));
            }
        }

        let opts = TransferOptions {
            skip_hidden_system: req.skip_hidden_system,
            exclude_patterns: req.exclude_patterns.clone(),
            ..Default::default()
        };
        let expand_single_dir = req.expand_single_dir;

        tokio::task::spawn_blocking(move || -> Result<CopyPassPlanResponse> {
            let candidates: Vec<PathBuf> = if expand_single_dir
                && source_paths.len() == 1
                && source_paths[0].is_dir()
            {
                let mut kids = Vec::new();
                if let Ok(rd) = fs::read_dir(&source_paths[0]) {
                    for ent in rd.flatten() {
                        let p = ent.path();
                        if !should_skip_path(&p, &opts) {
                            kids.push(p);
                        }
                    }
                }
                kids
            } else {
                source_paths
                    .into_iter()
                    .filter(|p| !should_skip_path(p, &opts))
                    .collect()
            };

            let deadline = Instant::now() + std::time::Duration::from_millis(2500);
            let mut items = Vec::with_capacity(candidates.len());
            let mut total_files = 0usize;
            let mut total_bytes = 0u64;
            let mut any_truncated = false;

            for p in candidates {
                let Ok(meta) = fs::metadata(&p) else {
                    continue;
                };
                let is_dir = meta.is_dir();
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| p.display().to_string());
                let (file_count, size_bytes, truncated) = if is_dir {
                    measure_entry_recursive(&p, &opts, deadline)
                } else {
                    (1, meta.len(), false)
                };
                let has_children = if is_dir {
                    fs::read_dir(&p)
                        .map(|mut rd| rd.next().is_some())
                        .unwrap_or(false)
                } else {
                    false
                };
                if truncated {
                    any_truncated = true;
                }
                total_files = total_files.saturating_add(file_count);
                total_bytes = total_bytes.saturating_add(size_bytes);
                items.push(CopyPassPlanItem {
                    uri: VfsUri::local(&p).raw,
                    path: p.to_string_lossy().to_string(),
                    name,
                    is_dir,
                    file_count,
                    size_bytes,
                    has_children,
                    scan_truncated: truncated,
                });
            }

            items.sort_by(|a, b| {
                b.is_dir
                    .cmp(&a.is_dir)
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });

            let (dest_free_bytes, dest_total_bytes, dest_volume_label) =
                dest_volume_space(&dest_dir);
            let enough_space = dest_total_bytes == 0 || dest_free_bytes >= total_bytes;

            Ok(CopyPassPlanResponse {
                items,
                total_files,
                total_bytes,
                dest_dir: VfsUri::local(&dest_dir).raw,
                dest_free_bytes,
                dest_total_bytes,
                dest_volume_label,
                enough_space,
                scan_truncated: any_truncated,
            })
        })
        .await?
    }

    pub async fn list_job_items(
        &self,
        job_id: &str,
        status_filter: Option<&str>,
        query: Option<&str>,
        offset: usize,
        limit: usize,
    ) -> Result<TransferJobItemsPage> {
        let jobs = self.jobs.read().await;
        let job = jobs.get(job_id).context("Transfer job not found")?;
        let status_norm = status_filter.unwrap_or("all").trim().to_ascii_lowercase();
        let q_norm = query.unwrap_or("").trim().to_ascii_lowercase();

        let filtered: Vec<&TransferItem> = job
            .items
            .iter()
            .filter(|it| {
                let st_ok = match status_norm.as_str() {
                    "" | "all" => true,
                    "failed" => it.status == TransferItemStatus::Failed,
                    "pending" => it.status == TransferItemStatus::Pending,
                    "running" => matches!(
                        it.status,
                        TransferItemStatus::Running | TransferItemStatus::Verifying
                    ),
                    "done" => it.status == TransferItemStatus::Done,
                    "skipped" => it.status == TransferItemStatus::Skipped,
                    _ => true,
                };
                if !st_ok {
                    return false;
                }
                if q_norm.is_empty() {
                    return true;
                }
                it.source_path.to_ascii_lowercase().contains(&q_norm)
                    || it.dest_path.to_ascii_lowercase().contains(&q_norm)
                    || it
                        .error
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&q_norm)
            })
            .collect();

        let total = filtered.len();
        let eff_limit = limit.clamp(1, 500);
        let items = filtered
            .into_iter()
            .skip(offset)
            .take(eff_limit)
            .cloned()
            .collect();

        Ok(TransferJobItemsPage {
            job_id: job.id.clone(),
            total,
            offset,
            limit: eff_limit,
            items,
            error_groups: job.error_groups.clone(),
        })
    }

    pub async fn export_job_errors_csv(&self, job_id: &str) -> Result<String> {
        let jobs = self.jobs.read().await;
        let job = jobs.get(job_id).context("Transfer job not found")?;
        let mut out = String::from("source_path,dest_path,total_bytes,error\n");
        let esc = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
        for it in &job.items {
            if it.status == TransferItemStatus::Failed {
                out.push_str(&format!(
                    "{},{},{},{}\n",
                    esc(&it.source_path),
                    esc(&it.dest_path),
                    it.total_bytes,
                    esc(it.error.as_deref().unwrap_or("I/O error"))
                ));
            }
        }
        Ok(out)
    }

    pub async fn export_cloud_snapshot(&self, job_id: &str) -> Result<TransferJobCloudSnapshot> {
        let jobs = self.jobs.read().await;
        let job = jobs.get(job_id).context("Transfer job not found")?;
        let remaining: Vec<TransferItem> = job
            .items
            .iter()
            .filter(|i| {
                matches!(
                    i.status,
                    TransferItemStatus::Pending
                        | TransferItemStatus::Failed
                        | TransferItemStatus::Running
                        | TransferItemStatus::Verifying
                )
            })
            .cloned()
            .collect();
        let remaining_truncated = remaining.len() > 1000;
        let capped_remaining: Vec<TransferItem> = remaining.into_iter().take(1000).collect();

        Ok(TransferJobCloudSnapshot {
            id: job.id.clone(),
            mode: job.mode,
            label: job.label.clone(),
            status: job.status,
            source_summary: job.source_summary.clone().unwrap_or_default(),
            dest_dir: job.dest_dir.clone().unwrap_or_default(),
            total_files: job.total_files,
            completed_files: job.completed_files,
            failed_files: job.failed_files,
            pending_files: job.pending_files,
            skipped_files: job.skipped_files,
            total_bytes: job.total_bytes,
            bytes_done: job.bytes_done,
            verify_after_copy: job.verify_after_copy,
            conflict_policy: job.conflict_policy,
            pause_reason: job.pause_reason.clone(),
            error_groups: job.error_groups.clone(),
            options: job.options.clone(),
            updated_at_ms: now_ms(),
            remaining_items: capped_remaining,
            remaining_truncated,
        })
    }

    pub async fn restore_cloud_snapshot(
        &self,
        snap: TransferJobCloudSnapshot,
    ) -> Result<TransferJob> {
        if let Some(existing) = self.get_job(&snap.id).await {
            return Ok(existing);
        }
        let mut items = snap.remaining_items;
        for it in &mut items {
            if matches!(
                it.status,
                TransferItemStatus::Running | TransferItemStatus::Verifying
            ) {
                it.status = TransferItemStatus::Pending;
            }
        }
        let mut job = TransferJob {
            id: snap.id.clone(),
            mode: snap.mode,
            verify_after_copy: snap.verify_after_copy,
            conflict_policy: snap.conflict_policy,
            status: TransferJobStatus::Paused,
            total_files: snap.total_files.max(items.len()),
            completed_files: snap.completed_files,
            failed_files: snap.failed_files,
            skipped_files: snap.skipped_files,
            pending_files: snap.pending_files,
            total_bytes: snap.total_bytes,
            bytes_done: snap.bytes_done,
            speed_bps: 0,
            current_file: None,
            created_at_ms: snap.updated_at_ms,
            resumable: true,
            label: snap.label,
            pause_reason: snap.pause_reason.or_else(|| {
                Some("Felhő mentésből visszaállítva — Folytatás gombbal indítható".to_string())
            }),
            dest_dir: if snap.dest_dir.is_empty() {
                None
            } else {
                Some(snap.dest_dir.clone())
            },
            source_summary: if snap.source_summary.is_empty() {
                None
            } else {
                Some(snap.source_summary.clone())
            },
            error_groups: snap.error_groups,
            options: snap.options,
            items_truncated: false,
            transfer_kind: String::new(),
            source_machine: String::new(),
            dest_machine: String::new(),
            encryption_alg: String::new(),
            transport_route: String::new(),
            delta_saved_bytes: 0,
            wire_bytes: 0,
            items,
        };
        recompute_job_aggregates(&mut job, 0, None);
        self.jobs.write().await.insert(job.id.clone(), job.clone());
        self.persist_job_snapshot(&job).await;
        self.emit_job_updated(&job);
        Ok(job)
    }

    pub async fn pause(&self, job_id: &str) -> Result<()> {
        if let Some(ctrl) = self.controls.read().await.get(job_id).cloned() {
            ctrl.paused.store(true, Ordering::SeqCst);
            ctrl.notify.notify_waiters();
        }
        let snapshot = {
            let mut jobs = self.jobs.write().await;
            if let Some(job) = jobs.get_mut(job_id)
                && (job.status == TransferJobStatus::Running
                    || job.status == TransferJobStatus::Queued)
            {
                job.status = TransferJobStatus::Paused;
                job.resumable = true;
                self.emit_job_updated(job);
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(j) = snapshot {
            self.persist_job_snapshot(&j).await;
            let _ = self.record_audit_event(&j, Some("paused")).await;
        }
        self.queue_notify.notify_waiters();
        Ok(())
    }

    /// Bypasses queue serialization for a waiting job so it starts immediately in parallel.
    pub async fn start_queued_now(&self, job_id: &str) -> Result<TransferJob> {
        let exists = self.jobs.read().await.contains_key(job_id);
        if !exists {
            bail!("Transfer job not found");
        }
        self.force_parallel_ids
            .write()
            .await
            .insert(job_id.to_string());
        self.queue_notify.notify_waiters();
        if let Some(ctrl) = self.controls.read().await.get(job_id).cloned() {
            ctrl.paused.store(false, Ordering::SeqCst);
            ctrl.notify.notify_waiters();
        }
        self.get_job(job_id).await.context("Transfer job not found")
    }

    pub async fn resume(&self, job_id: &str) -> Result<()> {
        if let Some(ctrl) = self.controls.read().await.get(job_id).cloned() {
            ctrl.paused.store(false, Ordering::SeqCst);
            ctrl.notify.notify_waiters();
            let snapshot = {
                let mut jobs = self.jobs.write().await;
                if let Some(job) = jobs.get_mut(job_id)
                    && job.status == TransferJobStatus::Paused
                {
                    job.status = TransferJobStatus::Running;
                    job.pause_reason = None;
                    self.emit_job_updated(job);
                    Some(job.clone())
                } else {
                    None
                }
            };
            if let Some(j) = snapshot {
                self.persist_job_snapshot(&j).await;
                let _ = self.record_audit_event(&j, Some("resumed")).await;
            }
            return Ok(());
        }

        // Restored persisted job from SQLite journal after app restart
        let snapshot = {
            let mut jobs = self.jobs.write().await;
            let job = jobs.get_mut(job_id).context("Transfer job not found")?;
            for item in &mut job.items {
                if matches!(
                    item.status,
                    TransferItemStatus::Running | TransferItemStatus::Verifying
                ) {
                    item.status = TransferItemStatus::Pending;
                }
            }
            job.status = TransferJobStatus::Queued;
            job.pause_reason = None;
            self.emit_job_updated(job);
            job.clone()
        };
        self.persist_job_snapshot(&snapshot).await;
        let _ = self.record_audit_event(&snapshot, Some("resumed")).await;

        let ctrl = JobControl::new();
        self.controls
            .write()
            .await
            .insert(job_id.to_string(), ctrl.clone());
        let mgr = self.clone();
        let jid = job_id.to_string();
        tokio::spawn(async move {
            mgr.run_job(jid, ctrl).await;
        });
        Ok(())
    }

    /// Stops any active runner for `job_id`, resets all items to Pending, logs a permanent
    /// `"restarted"` audit entry, and starts a fresh run from 0%.
    pub async fn restart_job(&self, job_id: &str) -> Result<TransferJob> {
        let new_ctrl = JobControl::new();
        if let Some(old_ctrl) = self
            .controls
            .write()
            .await
            .insert(job_id.to_string(), new_ctrl.clone())
        {
            old_ctrl.cancelled.store(true, Ordering::SeqCst);
            old_ctrl.paused.store(false, Ordering::SeqCst);
            old_ctrl.notify.notify_waiters();
        }

        let updated = {
            let mut jobs = self.jobs.write().await;
            let job = jobs.get_mut(job_id).context("Transfer job not found")?;
            for it in &mut job.items {
                cleanup_resume_artifacts(
                    &job.id,
                    Path::new(&it.source_path),
                    Path::new(&it.dest_path),
                );
                it.status = TransferItemStatus::Pending;
                it.bytes_done = 0;
                it.error = None;
                it.source_blake3 = None;
                it.dest_blake3 = None;
            }
            job.pause_reason = None;
            job.status = TransferJobStatus::Queued;
            job.resumable = true;
            recompute_job_aggregates(job, 0, None);
            job.clone()
        };

        if let Some(meta) = self.job_meta.lock().await.get_mut(job_id) {
            meta.started_at_ms = now_ms();
        }

        self.persist_job_snapshot(&updated).await;
        let _ = self.record_audit_event(&updated, Some("restarted")).await;
        self.emit_job_updated(&updated);

        let mgr = self.clone();
        let id_owned = job_id.to_string();
        tokio::spawn(async move {
            mgr.run_job(id_owned, new_ctrl).await;
        });

        Ok(updated)
    }

    /// Cancels if running, removes `job_id` from active jobs/journal, cleans up resume artifacts,
    /// and ALWAYS writes a permanent `"deleted"` entry into the audit log.
    pub async fn delete_job(&self, job_id: &str) -> Result<TransferAuditEntry> {
        if let Some(ctrl) = self.controls.write().await.remove(job_id) {
            ctrl.cancelled.store(true, Ordering::SeqCst);
            ctrl.paused.store(false, Ordering::SeqCst);
            ctrl.notify.notify_waiters();
        }

        let removed = {
            let mut jobs = self.jobs.write().await;
            jobs.remove(job_id).context("Transfer job not found")?
        };

        for it in &removed.items {
            if it.status != TransferItemStatus::Done {
                cleanup_resume_artifacts(
                    &removed.id,
                    Path::new(&it.source_path),
                    Path::new(&it.dest_path),
                );
            }
        }
        self.plan_dirs.lock().await.remove(job_id);
        if let Some(ref db) = self.journal {
            db.delete_job(job_id);
        }

        let audit_entry = self.record_audit_event(&removed, Some("deleted")).await;
        self.job_meta.lock().await.remove(job_id);
        let _ = self.events_tx.send(TransferEvent::JobDeleted {
            job_id: job_id.to_string(),
        });

        Ok(audit_entry)
    }

    pub async fn cancel(&self, job_id: &str) -> Result<()> {
        if let Some(ctrl) = self.controls.read().await.get(job_id).cloned() {
            ctrl.cancelled.store(true, Ordering::SeqCst);
            ctrl.paused.store(false, Ordering::SeqCst);
            ctrl.notify.notify_waiters();
            return Ok(());
        }
        // Restored paused job with no active task yet: mark Cancelled directly & clean up resume parts
        let snapshot = {
            let mut jobs = self.jobs.write().await;
            if let Some(job) = jobs.get_mut(job_id) {
                for it in &job.items {
                    if it.status != TransferItemStatus::Done {
                        cleanup_resume_artifacts(
                            &job.id,
                            Path::new(&it.source_path),
                            Path::new(&it.dest_path),
                        );
                    }
                }
                job.status = TransferJobStatus::Cancelled;
                job.resumable = false;
                job.current_file = None;
                self.emit_job_updated(job);
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(j) = snapshot {
            self.persist_job_snapshot(&j).await;
            self.record_audit(&j).await;
        }
        Ok(())
    }

    pub async fn start_job(&self, req: CreateTransferRequest) -> Result<TransferJob> {
        self.start_job_with_context(req, None, None, None).await
    }

    pub async fn start_job_with_context(
        &self,
        req: CreateTransferRequest,
        label: Option<String>,
        actor_sub: Option<String>,
        device_name: Option<String>,
    ) -> Result<TransferJob> {
        let dest_uri = VfsUri::parse(&req.dest_dir)?;
        let dest_dir = dest_uri
            .as_local_path()
            .context("Destination must currently be a local:// directory")?;

        let mut source_paths = Vec::with_capacity(req.sources.len());
        for s in &req.sources {
            let u = VfsUri::parse(s)?;
            let p = u
                .as_local_path()
                .context("Source must currently be a local:// path")?;
            source_paths.push(p);
        }
        let source_summary = source_paths
            .first()
            .map(|p| normalize_local_path(p).display().to_string())
            .unwrap_or_default();
        let dest_summary = normalize_local_path(&dest_dir).display().to_string();
        let target_name = req.target_name;
        let options = req.options;
        let opts_for_plan = options.clone();

        let (items, dirs_to_create, move_dir_roots) = tokio::task::spawn_blocking(move || {
            expand_transfer_plan(&source_paths, &dest_dir, target_name.as_deref(), &opts_for_plan)
        })
        .await??;

        self.launch_planned_job(
            items,
            dirs_to_create,
            move_dir_roots,
            req.mode,
            req.verify_after_copy,
            req.conflict_policy,
            label,
            actor_sub,
            device_name,
            source_summary,
            dest_summary,
            options,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_pair_job(
        &self,
        pairs: Vec<(PathBuf, PathBuf)>,
        mode: TransferMode,
        verify_after_copy: bool,
        conflict_policy: ConflictPolicy,
        label: Option<String>,
        actor_sub: Option<String>,
        device_name: Option<String>,
        source_summary: String,
        dest_summary: String,
    ) -> Result<TransferJob> {
        if pairs.is_empty() {
            bail!("No transfer pairs supplied");
        }
        let items = tokio::task::spawn_blocking(move || -> Result<Vec<TransferItem>> {
            let mut list = Vec::with_capacity(pairs.len());
            for (src, dst) in pairs {
                let meta = fs::metadata(&src).ok();
                if meta.as_ref().is_some_and(|m| m.is_dir()) {
                    let _ = fs::create_dir_all(&dst);
                    continue;
                }
                let size = meta.map(|m| m.len()).unwrap_or(0);
                list.push(TransferItem {
                    id: Uuid::new_v4().to_string(),
                    source_path: normalize_local_path(&src).to_string_lossy().to_string(),
                    dest_path: normalize_local_path(&dst).to_string_lossy().to_string(),
                    total_bytes: size,
                    bytes_done: 0,
                    status: TransferItemStatus::Pending,
                    source_blake3: None,
                    dest_blake3: None,
                    error: None,
                });
            }
            Ok(list)
        })
        .await??;

        self.launch_planned_job(
            items,
            Vec::new(),
            Vec::new(),
            mode,
            verify_after_copy,
            conflict_policy,
            label,
            actor_sub,
            device_name,
            source_summary,
            dest_summary,
            TransferOptions::default(),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn launch_planned_job(
        &self,
        items: Vec<TransferItem>,
        dirs_to_create: Vec<PathBuf>,
        move_dir_roots: Vec<PathBuf>,
        mode: TransferMode,
        verify_after_copy: bool,
        conflict_policy: ConflictPolicy,
        label: Option<String>,
        actor_sub: Option<String>,
        device_name: Option<String>,
        source_summary: String,
        dest_summary: String,
        options: TransferOptions,
    ) -> Result<TransferJob> {
        let total_bytes: u64 = items.iter().map(|i| i.total_bytes).sum();
        let job_id = Uuid::new_v4().to_string();
        let started_at_ms = now_ms();

        let job = TransferJob {
            id: job_id.clone(),
            mode,
            verify_after_copy,
            conflict_policy,
            status: TransferJobStatus::Queued,
            total_files: items.len(),
            completed_files: 0,
            failed_files: 0,
            skipped_files: 0,
            pending_files: items.len(),
            total_bytes,
            bytes_done: 0,
            speed_bps: 0,
            current_file: None,
            created_at_ms: started_at_ms,
            resumable: true,
            label,
            pause_reason: None,
            dest_dir: Some(dest_summary.clone()),
            source_summary: Some(source_summary.clone()),
            error_groups: Vec::new(),
            options,
            items_truncated: false,
            transfer_kind: "local".to_string(),
            source_machine: device_name.clone().unwrap_or_default(),
            dest_machine: device_name.clone().unwrap_or_default(),
            encryption_alg: String::new(),
            transport_route: "local".to_string(),
            delta_saved_bytes: 0,
            wire_bytes: total_bytes,
            items,
        };

        let ctx = JobMetaContext {
            actor_sub: actor_sub.unwrap_or_else(|| "local".to_string()),
            device_name: device_name.unwrap_or_else(|| "local-node".to_string()),
            source_summary,
            dest_summary,
            started_at_ms,
        };
        self.job_meta.lock().await.insert(job_id.clone(), ctx);

        let ctrl = JobControl::new();
        self.plan_dirs.lock().await.insert(
            job_id.clone(),
            JobPlanDirs {
                dirs_to_create,
                move_dir_roots,
            },
        );
        self.jobs.write().await.insert(job_id.clone(), job.clone());
        self.controls
            .write()
            .await
            .insert(job_id.clone(), ctrl.clone());
        self.persist_job_snapshot(&job).await;
        self.emit_job_updated(&job);

        let mgr = self.clone();
        tokio::spawn(async move {
            mgr.run_job(job_id, ctrl).await;
        });

        Ok(job)
    }

    pub async fn continue_job(
        &self,
        job_id: &str,
        req: ContinueTransferRequest,
    ) -> Result<TransferJob> {
        let new_dest_local = match req.new_dest_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => {
                let uri = VfsUri::parse(raw)?;
                Some(
                    uri.as_local_path()
                        .context("Az új cél útvonalnak helyi mappának kell lennie")?,
                )
            }
            None => None,
        };

        let existing_ctrl = self.controls.read().await.get(job_id).cloned();
        if existing_ctrl.is_some()
            && new_dest_local.is_none()
            && req.conflict_policy.is_none()
            && req.verify_after_copy.is_none()
            && !req.include_failed
        {
            let is_paused = self
                .jobs
                .read()
                .await
                .get(job_id)
                .is_some_and(|j| j.status == TransferJobStatus::Paused);
            if is_paused {
                self.resume(job_id).await?;
                return self.get_job(job_id).await.context("Transfer job not found");
            }
        }

        if let Some(old_ctrl) = self.controls.write().await.remove(job_id) {
            old_ctrl.replaced.store(true, Ordering::SeqCst);
            old_ctrl.paused.store(false, Ordering::SeqCst);
            old_ctrl.notify.notify_waiters();
        }

        let updated = {
            let mut jobs = self.jobs.write().await;
            let job = jobs.get_mut(job_id).context("Transfer job not found")?;
            if job.status == TransferJobStatus::Running {
                bail!("A művelet jelenleg is fut");
            }

            let old_dest_prefix = job.dest_dir.as_deref().map(PathBuf::from);
            let old_src_root_name = job
                .source_summary
                .as_deref()
                .and_then(|s| Path::new(s).file_name().map(|n| n.to_os_string()));
            if let Some(ref nd) = new_dest_local {
                let _ = fs::create_dir_all(nd);
            }

            let mut runnable_count = 0usize;
            for item in &mut job.items {
                if matches!(
                    item.status,
                    TransferItemStatus::Running | TransferItemStatus::Verifying
                ) {
                    item.status = TransferItemStatus::Pending;
                }
                if req.include_failed && item.status == TransferItemStatus::Failed {
                    item.status = TransferItemStatus::Pending;
                    item.bytes_done = 0;
                    item.error = None;
                } else if !req.include_pending && item.status == TransferItemStatus::Pending {
                    item.status = TransferItemStatus::Skipped;
                }

                if item.status == TransferItemStatus::Pending {
                    runnable_count += 1;
                    if let Some(ref nd) = new_dest_local {
                        let old_dst = Path::new(&item.dest_path);
                        let rel = if let Some(ref old_pref) = old_dest_prefix {
                            old_dst.strip_prefix(old_pref).ok().map(Path::to_path_buf)
                        } else {
                            None
                        };
                        let mapped = match rel {
                            Some(r) => nd.join(r),
                            None => {
                                let base = old_dst.file_name().unwrap_or_default();
                                if let Some(ref srn) = old_src_root_name {
                                    nd.join(srn).join(base)
                                } else {
                                    nd.join(base)
                                }
                            }
                        };
                        item.dest_path = mapped.to_string_lossy().to_string();
                    }
                }
            }

            if runnable_count == 0 {
                bail!("Nincs folytatható vagy újrapróbálható fájl ebben a feladatban");
            }

            if let Some(ref nd) = new_dest_local {
                let nd_str = nd.to_string_lossy().to_string();
                job.dest_dir = Some(nd_str.clone());
                if let Some(meta) = self.job_meta.lock().await.get_mut(job_id) {
                    meta.dest_summary = nd_str;
                }
                if let Some(dirs) = self.plan_dirs.lock().await.get_mut(job_id)
                    && let Some(ref old_pref) = old_dest_prefix
                {
                    for d in &mut dirs.dirs_to_create {
                        if let Ok(rel) = d.strip_prefix(old_pref) {
                            *d = nd.join(rel);
                        }
                    }
                }
            }

            if let Some(pol) = req.conflict_policy {
                job.conflict_policy = pol;
            }
            if let Some(v) = req.verify_after_copy {
                job.verify_after_copy = v;
            }
            job.pause_reason = None;
            job.status = TransferJobStatus::Queued;
            job.resumable = true;
            recompute_job_aggregates(job, 0, None);
            job.clone()
        };

        self.persist_job_snapshot(&updated).await;
        let ctrl = JobControl::new();
        self.controls
            .write()
            .await
            .insert(job_id.to_string(), ctrl.clone());
        self.emit_job_updated(&updated);

        let mgr = self.clone();
        let id_owned = job_id.to_string();
        tokio::spawn(async move {
            mgr.run_job(id_owned, ctrl).await;
        });

        Ok(updated)
    }

    /// Re-queues ONLY failed (plus any remaining pending) items in `job_id`.
    pub async fn retry_failed(&self, job_id: &str) -> Result<TransferJob> {
        self.continue_job(
            job_id,
            ContinueTransferRequest {
                include_failed: true,
                include_pending: true,
                ..Default::default()
            },
        )
        .await
    }

    async fn volume_semaphore(&self, dest_path: &Path) -> Arc<Semaphore> {
        let key = volume_bucket(dest_path);
        let mut locks = self.volume_locks.lock().await;
        locks
            .entry(key)
            .or_insert_with(|| Arc::new(Semaphore::new(MAX_VOLUME_CONCURRENCY)))
            .clone()
    }

    async fn large_volume_semaphore(&self, dest_path: &Path) -> Arc<Semaphore> {
        let key = format!("large:{}", volume_bucket(dest_path));
        let mut locks = self.volume_locks.lock().await;
        locks
            .entry(key)
            .or_insert_with(|| Arc::new(Semaphore::new(1)))
            .clone()
    }

    async fn run_job(&self, job_id: String, ctrl: Arc<JobControl>) {
        // Optional job-level queue serialization ("queued" waits until no other job is Running).
        loop {
            let should_wait = {
                let forced = self.force_parallel_ids.read().await.contains(&job_id);
                let jobs = self.jobs.read().await;
                let Some(me) = jobs.get(&job_id) else {
                    return;
                };
                if me.status == TransferJobStatus::Cancelled
                    || ctrl.cancelled.load(Ordering::SeqCst)
                    || ctrl.replaced.load(Ordering::SeqCst)
                {
                    return;
                }
                let is_queued_mode = me.options.queue_mode.as_deref() == Some("queued");
                if is_queued_mode && !forced {
                    jobs.values().any(|other| {
                        other.id != job_id
                            && other.status == TransferJobStatus::Running
                    })
                } else {
                    false
                }
            };
            if !should_wait {
                break;
            }
            tokio::select! {
                _ = self.queue_notify.notified() => {}
                _ = ctrl.notify.notified() => {}
                _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {}
            }
        }

        let (items_snapshot, mode, verify_after_copy, conflict_policy, options) = {
            let mut jobs = self.jobs.write().await;
            let Some(job) = jobs.get_mut(&job_id) else {
                return;
            };
            if job.status == TransferJobStatus::Cancelled
                || ctrl.cancelled.load(Ordering::SeqCst)
                || ctrl.replaced.load(Ordering::SeqCst)
            {
                return;
            }
            job.status = TransferJobStatus::Running;
            job.pause_reason = None;
            self.emit_job_updated(job);
            (
                job.items.clone(),
                job.mode,
                job.verify_after_copy,
                job.conflict_policy,
                job.options.clone(),
            )
        };

        let plan_dirs = self.plan_dirs.lock().await.get(&job_id).map(|d| d.dirs_to_create.clone());
        if let Some(dirs_to_create) = plan_dirs {
            let _ = tokio::task::spawn_blocking(move || {
                for d in dirs_to_create {
                    let _ = fs::create_dir_all(&d);
                }
            })
            .await;
        }

        let job_start = Instant::now();
        let session_bytes = Arc::new(AtomicU64::new(0));
        let last_emit_ms = Arc::new(AtomicU64::new(0));
        let last_persist_ms = Arc::new(AtomicU64::new(now_ms()));
        let concurrency = options.concurrency.unwrap_or(MAX_CONCURRENT_WORKERS).clamp(1, 8);
        let small_sem = Arc::new(Semaphore::new((concurrency * 2).clamp(2, 8)));
        let large_sem = Arc::new(Semaphore::new(concurrency.clamp(1, 2)));
        let mut join_set = JoinSet::new();

        // Yazi-inspired 3-lane async scheduler: partition pending items into a fast
        // small-file lane (folder-spread round-robin, higher parallelism) and a large-file
        // lane (capped at 1 sequential stream per physical volume to prevent seek thrashing),
        // then interleave both lanes so small files finish immediately without waiting behind
        // multi-GB copies.
        let (small_lane, large_lane) = partition_transfer_lanes(&items_snapshot);
        let mut scheduled_indices = Vec::with_capacity(small_lane.len() + large_lane.len());
        let (mut si, mut li) = (0usize, 0usize);
        while si < small_lane.len() || li < large_lane.len() {
            if li < large_lane.len() {
                scheduled_indices.push((large_lane[li], true));
                li += 1;
            }
            for _ in 0..3 {
                if si < small_lane.len() {
                    scheduled_indices.push((small_lane[si], false));
                    si += 1;
                }
            }
        }

        for (idx, is_large) in scheduled_indices {
            let item = items_snapshot[idx].clone();
            if item.status != TransferItemStatus::Pending {
                continue;
            }
            if !ctrl.wait_if_paused().await {
                if ctrl.replaced.load(Ordering::SeqCst) {
                    return;
                }
                let mut jobs = self.jobs.write().await;
                if let Some(job) = jobs.get_mut(&job_id) {
                    job.status = TransferJobStatus::Cancelled;
                    job.current_file = None;
                    self.emit_job_updated(job);
                }
                return;
            }

            let lane_sem = if is_large {
                Arc::clone(&large_sem)
            } else {
                Arc::clone(&small_sem)
            };
            let worker_permit = match lane_sem.acquire_owned().await {
                Ok(p) => p,
                Err(_) => break,
            };

            if !ctrl.wait_if_paused().await {
                drop(worker_permit);
                if ctrl.replaced.load(Ordering::SeqCst) {
                    return;
                }
                let mut jobs = self.jobs.write().await;
                if let Some(job) = jobs.get_mut(&job_id) {
                    job.status = TransferJobStatus::Cancelled;
                    job.current_file = None;
                    self.emit_job_updated(job);
                }
                return;
            }

            let src = PathBuf::from(&item.source_path);
            let dst = PathBuf::from(&item.dest_path);
            let vol_sem = if is_large {
                Some(self.large_volume_semaphore(&dst).await)
            } else {
                let _ = self.volume_semaphore(&dst);
                None
            };

            let jobs_arc = Arc::clone(&self.jobs);
            let events_tx = self.events_tx.clone();
            let jid = job_id.clone();
            let ctrl_c = Arc::clone(&ctrl);
            let sb = Arc::clone(&session_bytes);
            let emit_clock = Arc::clone(&last_emit_ms);
            let opts = options.clone();
            let mgr_for_persist = self.clone();
            let persist_clock = Arc::clone(&last_persist_ms);

            join_set.spawn(async move {
                let _wp = worker_permit;
                let _vp = match vol_sem {
                    Some(sem) => sem.acquire_owned().await.ok(),
                    None => None,
                };

                {
                    let mut jobs = jobs_arc.write().await;
                    if let Some(job) = jobs.get_mut(&jid) {
                        job.items[idx].status = TransferItemStatus::Running;
                        recompute_job_aggregates(job, job.speed_bps, Some(item.source_path.clone()));
                        let now = now_ms();
                        let prev = emit_clock.load(Ordering::Relaxed);
                        if now.saturating_sub(prev) >= WS_EMIT_MIN_INTERVAL_MS
                            && emit_clock
                                .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
                                .is_ok()
                        {
                            let _ = events_tx.send(TransferEvent::JobUpdated {
                                job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
                            });
                        }
                    }
                }

                let max_attempts = opts.max_retries.min(5) as usize + 1;
                let mut res: Result<ItemOutcome> = Err(anyhow::anyhow!("Unset"));
                for attempt in 0..max_attempts {
                    if ctrl_c.cancelled.load(Ordering::SeqCst) || ctrl_c.replaced.load(Ordering::SeqCst) {
                        break;
                    }
                    res = execute_single_item(
                        &jobs_arc,
                        &events_tx,
                        &jid,
                        idx,
                        &src,
                        &dst,
                        mode,
                        verify_after_copy,
                        conflict_policy,
                        &opts,
                        &ctrl_c,
                        job_start,
                        &sb,
                        &emit_clock,
                    )
                    .await;
                    match &res {
                        Ok(_) => break,
                        Err(err) => {
                            if detect_fatal_dest_error(err, &dst).is_some()
                                || ctrl_c.cancelled.load(Ordering::SeqCst)
                                || ctrl_c.replaced.load(Ordering::SeqCst)
                                || ctrl_c.paused.load(Ordering::SeqCst)
                                || attempt + 1 >= max_attempts
                            {
                                break;
                            }
                            tokio::time::sleep(std::time::Duration::from_millis(
                                300 * (attempt as u64 + 1),
                            ))
                            .await;
                        }
                    }
                }

                let done_total = sb.load(Ordering::Relaxed);
                let elapsed = job_start.elapsed().as_secs_f64().max(0.05);
                let speed = (done_total as f64 / elapsed) as u64;
                let mut fatal_pause_snapshot: Option<TransferJob> = None;

                {
                    let mut jobs = jobs_arc.write().await;
                    if let Some(job) = jobs.get_mut(&jid) {
                        match res {
                            Ok(ItemOutcome::Copied {
                                bytes,
                                source_hash,
                                dest_hash,
                            }) => {
                                job.items[idx].status = TransferItemStatus::Done;
                                job.items[idx].bytes_done = bytes;
                                job.items[idx].source_blake3 = Some(source_hash);
                                job.items[idx].dest_blake3 = dest_hash;
                                job.items[idx].error = None;
                            }
                            Ok(ItemOutcome::Skipped) => {
                                job.items[idx].status = TransferItemStatus::Skipped;
                                job.items[idx].bytes_done = job.items[idx].total_bytes;
                                job.items[idx].error = None;
                            }
                            Err(e) => {
                                if !ctrl_c.cancelled.load(Ordering::SeqCst)
                                    && !ctrl_c.replaced.load(Ordering::SeqCst)
                                {
                                    if let Some(reason) = detect_fatal_dest_error(&e, &dst) {
                                        ctrl_c.paused.store(true, Ordering::SeqCst);
                                        ctrl_c.notify.notify_waiters();
                                        job.items[idx].status = TransferItemStatus::Failed;
                                        job.items[idx].error = Some(reason.clone());
                                        job.status = TransferJobStatus::Paused;
                                        job.resumable = true;
                                        job.pause_reason = Some(reason);
                                        recompute_job_aggregates(job, speed, None);
                                        let _ = events_tx.send(TransferEvent::JobUpdated {
                                            job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
                                        });
                                        fatal_pause_snapshot = Some(job.clone());
                                    } else {
                                        let err_text = format!("{e:#}");
                                        job.items[idx].status = TransferItemStatus::Failed;
                                        job.items[idx].error = Some(err_text.clone());
                                        if opts.stop_on_error {
                                            ctrl_c.paused.store(true, Ordering::SeqCst);
                                            ctrl_c.notify.notify_waiters();
                                            job.status = TransferJobStatus::Paused;
                                            job.resumable = true;
                                            job.pause_reason = Some(format!(
                                                "Megállítva hiba miatt: {}",
                                                normalize_error_group_key(&err_text)
                                            ));
                                            recompute_job_aggregates(job, speed, None);
                                            let _ = events_tx.send(TransferEvent::JobUpdated {
                                                job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
                                            });
                                            fatal_pause_snapshot = Some(job.clone());
                                        }
                                    }
                                } else {
                                    job.items[idx].status = TransferItemStatus::Pending;
                                }
                            }
                        }
                        if fatal_pause_snapshot.is_none() {
                            recompute_job_aggregates(job, speed, None);
                            let now = now_ms();
                            let prev = emit_clock.load(Ordering::Relaxed);
                            if now.saturating_sub(prev) >= WS_EMIT_MIN_INTERVAL_MS
                                && emit_clock
                                    .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
                                    .is_ok()
                            {
                                let _ = events_tx.send(TransferEvent::JobUpdated {
                                    job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
                                });
                            }
                            let prev_db = persist_clock.load(Ordering::Relaxed);
                            if now.saturating_sub(prev_db) >= DB_PERSIST_INTERVAL_MS
                                && persist_clock
                                    .compare_exchange(prev_db, now, Ordering::SeqCst, Ordering::Relaxed)
                                    .is_ok()
                            {
                                fatal_pause_snapshot = Some(job.clone());
                            }
                        }
                    }
                }
                if let Some(snap) = fatal_pause_snapshot {
                    mgr_for_persist.persist_job_snapshot(&snap).await;
                }
            });
        }

        while join_set.join_next().await.is_some() {}

        if ctrl.replaced.load(Ordering::SeqCst) {
            return;
        }

        let (failed_files, pending_files, cancelled) = {
            let jobs = self.jobs.read().await;
            let (failed, pending) = jobs
                .get(&job_id)
                .map(|j| (j.failed_files, j.pending_files))
                .unwrap_or((0, 0));
            (failed, pending, ctrl.cancelled.load(Ordering::SeqCst))
        };

        if mode == TransferMode::Move
            && !cancelled
            && failed_files == 0
            && pending_files == 0
            && let Some(dirs) = self.plan_dirs.lock().await.remove(&job_id)
        {
            let roots = dirs.move_dir_roots;
            let _ = tokio::task::spawn_blocking(move || {
                for root in roots {
                    remove_empty_dirs_bottom_up(&root);
                }
            })
            .await;
        }

        let is_current_runner = self
            .controls
            .read()
            .await
            .get(&job_id)
            .is_some_and(|c| Arc::ptr_eq(c, &ctrl));

        if !is_current_runner {
            return;
        }

        let finished_snapshot = {
            let mut jobs = self.jobs.write().await;
            if let Some(job) = jobs.get_mut(&job_id) {
                job.status = if ctrl.cancelled.load(Ordering::SeqCst) {
                    job.resumable = false;
                    TransferJobStatus::Cancelled
                } else if job.failed_files > 0 {
                    job.resumable = true;
                    TransferJobStatus::CompletedWithErrors
                } else if job.pending_files > 0 {
                    job.resumable = true;
                    TransferJobStatus::Paused
                } else {
                    job.resumable = false;
                    TransferJobStatus::Completed
                };
                job.current_file = None;
                recompute_job_aggregates(job, job.speed_bps, None);
                self.emit_job_updated(job);
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(j) = finished_snapshot {
            {
                let mut ctrls = self.controls.write().await;
                if ctrls.get(&job_id).is_some_and(|c| Arc::ptr_eq(c, &ctrl)) {
                    ctrls.remove(&job_id);
                }
            }
            self.persist_job_snapshot(&j).await;
            self.record_audit(&j).await;
        }
        self.force_parallel_ids.write().await.remove(&job_id);
        self.queue_notify.notify_waiters();
    }
}

#[cfg(any(target_os = "windows", test))]
fn normalize_windows_separators(raw: &str) -> String {
    if raw.starts_with(r"\\") {
        format!(r"\\{}", raw[2..].replace('/', "\\"))
    } else {
        raw.replace('/', "\\")
    }
}

fn normalize_local_path(p: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        return PathBuf::from(normalize_windows_separators(&p.to_string_lossy()));
    }
    #[cfg(not(target_os = "windows"))]
    p.to_path_buf()
}

fn clear_readonly_attr(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

/// Safely replaces `dst` with `tmp` even when `dst` is read-only (e.g. Sony camera `SONYCARD.IND`
/// on USB exFAT) or momentarily held by AV/indexer, preventing Windows `os error 183`.
/// Interleaves small files (`<= SMALL_FILE_THRESHOLD`) round-robin across destination
/// parent directories so concurrent workers avoid contending on a single directory lock.
/// Large files keep their relative order afterwards.
/// Partitions transfer item indices into `(small_lane, large_lane)` using
/// `SMALL_FILE_THRESHOLD` (4 MiB). Small files are folder-spread round-robin;
/// large files preserve relative order for sequential volume execution.
pub fn partition_transfer_lanes(items: &[TransferItem]) -> (Vec<usize>, Vec<usize>) {
    let ordered = spread_small_file_indices(items);
    let mut small = Vec::new();
    let mut large = Vec::new();
    for idx in ordered {
        if items[idx].total_bytes > SMALL_FILE_THRESHOLD {
            large.push(idx);
        } else {
            small.push(idx);
        }
    }
    (small, large)
}

pub fn spread_small_file_indices(items: &[TransferItem]) -> Vec<usize> {
    use std::collections::VecDeque;
    let mut dir_buckets: std::collections::BTreeMap<String, VecDeque<usize>> =
        std::collections::BTreeMap::new();
    let mut large_indices = Vec::new();
    for (i, item) in items.iter().enumerate() {
        if item.total_bytes <= SMALL_FILE_THRESHOLD {
            let dir_key = Path::new(&item.dest_path)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            dir_buckets.entry(dir_key).or_default().push_back(i);
        } else {
            large_indices.push(i);
        }
    }
    let mut out = Vec::with_capacity(items.len());
    let mut queues: Vec<VecDeque<usize>> = dir_buckets.into_values().collect();
    loop {
        let mut progressed = false;
        for q in &mut queues {
            if let Some(idx) = q.pop_front() {
                out.push(idx);
                progressed = true;
            }
        }
        if !progressed {
            break;
        }
    }
    out.extend(large_indices);
    out
}

fn finalize_temp_to_dest(tmp: &Path, dst: &Path) -> Result<()> {
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..3 {
        if dst.exists() {
            clear_readonly_attr(dst);
            // Safe atomic-backup swap: move existing dst aside before renaming tmp into place,
            // so an interrupted overwrite never destroys the original destination file!
            let bak = dst.with_file_name(format!(
                ".filepass-bak-{}.tmp",
                &Uuid::new_v4().simple().to_string()[..12]
            ));
            if fs::rename(dst, &bak).is_ok() {
                match fs::rename(tmp, dst) {
                    Ok(()) => {
                        let _ = fs::remove_file(&bak);
                        return Ok(());
                    }
                    Err(e) => {
                        // Roll back original file immediately!
                        let _ = fs::rename(&bak, dst);
                        last_err = Some(e);
                        if attempt < 2 {
                            std::thread::sleep(std::time::Duration::from_millis(50));
                        }
                        continue;
                    }
                }
            }
        }
        match fs::rename(tmp, dst) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 2 {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
            }
        }
    }
    // Fallback: clear read-only on dst, copy contents directly, then clean up tmp.
    clear_readonly_attr(dst);
    match fs::copy(tmp, dst) {
        Ok(_) => {
            let _ = fs::remove_file(tmp);
            Ok(())
        }
        Err(copy_err) => {
            let _ = fs::remove_file(tmp);
            let rename_msg = last_err
                .map(|e| format!("{e}"))
                .unwrap_or_else(|| "unknown rename error".to_string());
            Err(copy_err).with_context(|| {
                format!(
                    "Failed to finalize destination {} (rename: {rename_msg})",
                    dst.display()
                )
            })
        }
    }
}

fn resume_part_paths(job_id: &str, src: &Path, raw_dst: &Path) -> (PathBuf, PathBuf) {
    let key = format!("{}|{}|{}", job_id, src.display(), raw_dst.display());
    let digest = blake3::hash(key.as_bytes()).to_hex().to_string();
    let short = &digest[..12];
    let parent = raw_dst.parent().unwrap_or_else(|| Path::new("."));
    let part = parent.join(format!(".filepass-resume-{short}.part"));
    let meta = parent.join(format!(".filepass-resume-{short}.part.meta"));
    (part, meta)
}

fn cleanup_resume_artifacts(job_id: &str, src: &Path, raw_dst: &Path) {
    let (part, meta) = resume_part_paths(job_id, src, raw_dst);
    let _ = fs::remove_file(part);
    let _ = fs::remove_file(meta);
}

enum ItemOutcome {
    Copied {
        bytes: u64,
        source_hash: String,
        dest_hash: Option<String>,
    },
    Skipped,
}

fn canonical_or_norm(p: &Path) -> PathBuf {
    if let Ok(c) = fs::canonicalize(p) {
        return c;
    }
    if let (Some(parent), Some(name)) = (p.parent(), p.file_name())
        && let Ok(cp) = fs::canonicalize(parent)
    {
        return cp.join(name);
    }
    p.to_path_buf()
}

fn remove_empty_dirs_bottom_up(root: &Path) {
    if !root.is_dir() {
        return;
    }
    let mut dirs: Vec<PathBuf> = WalkDir::new(root)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_dir())
        .map(|e| e.into_path())
        .collect();
    dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    for d in dirs {
        let _ = fs::remove_dir(&d);
    }
}

fn hash_file_sync(path: &Path) -> Result<String> {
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

#[allow(clippy::too_many_arguments)]
async fn execute_single_item(
    jobs: &Arc<RwLock<HashMap<String, TransferJob>>>,
    events_tx: &broadcast::Sender<TransferEvent>,
    job_id: &str,
    idx: usize,
    src: &Path,
    raw_dst: &Path,
    mode: TransferMode,
    verify_after_copy: bool,
    conflict_policy: ConflictPolicy,
    options: &TransferOptions,
    ctrl: &Arc<JobControl>,
    job_start: Instant,
    session_bytes: &Arc<AtomicU64>,
    emit_clock: &Arc<AtomicU64>,
) -> Result<ItemOutcome> {
    let src_meta = fs::metadata(src)
        .with_context(|| format!("Cannot read source file {}", src.display()))?;
    let total_bytes = src_meta.len();
    let src_mtime = src_meta.modified().ok();
    let preserve_timestamps = options.preserve_timestamps;
    let bw_mbps = options.bandwidth_limit_mbps;

    let (part_path, meta_path) = resume_part_paths(job_id, src, raw_dst);
    let src_mtime_ms = src_mtime
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    // Check deterministic checkpointed .part file before running conflict rename/skip on resumed transfers
    let mut resume_offset = 0u64;
    let mut resumed_target: Option<PathBuf> = None;
    if total_bytes > SMALL_FILE_THRESHOLD
        && part_path.is_file()
        && let Ok(meta_raw) = fs::read_to_string(&meta_path)
        && let Ok(rmeta) = serde_json::from_str::<ResumePartMeta>(&meta_raw)
        && rmeta.src_size == total_bytes
        && rmeta.src_mtime_ms == src_mtime_ms
        && let Ok(pmeta) = fs::metadata(&part_path)
    {
        let usable = rmeta.bytes_written.min(pmeta.len());
        if usable > 0 && usable < total_bytes {
            resume_offset = usable;
            resumed_target = Some(PathBuf::from(rmeta.target_path));
        }
    }

    let dst = if let Some(target) = resumed_target {
        target
    } else {
        match resolve_conflict(src, raw_dst, conflict_policy)? {
            ConflictResolution::Skip => return Ok(ItemOutcome::Skipped),
            ConflictResolution::WriteTo(target) => target,
        }
    };

    // Guard against copying/moving a file directly onto itself
    if canonical_or_norm(src) == canonical_or_norm(&dst) {
        return Ok(ItemOutcome::Skipped);
    }

    if let Some(parent) = dst.parent()
        && !parent.exists()
    {
        fs::create_dir_all(parent)?;
    }

    // Fast path: atomic same-filesystem rename on Move when destination does not exist yet
    if mode == TransferMode::Move
        && !verify_after_copy
        && !dst.exists()
        && resume_offset == 0
        && fs::rename(src, &dst).is_ok()
    {
        let hash = hash_file_blake3(src_or_dst(&dst)).await?;
        session_bytes.fetch_add(total_bytes, Ordering::Relaxed);
        return Ok(ItemOutcome::Copied {
            bytes: total_bytes,
            source_hash: hash.clone(),
            dest_hash: Some(hash),
        });
    }

    // Fast path: Copy-on-Write (CoW) zero-copy reflink on APFS / Btrfs / XFS / ReFS
    if mode == TransferMode::Copy
        && !verify_after_copy
        && resume_offset == 0
        && bw_mbps == 0
        && total_bytes > 0
    {
        let tmp_cow = dst
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(format!(".filepass-cow-{}.part", Uuid::new_v4().simple()));
        let src_p = src.to_path_buf();
        let dst_p = dst.clone();
        let tmp_p = tmp_cow.clone();
        let sb = Arc::clone(session_bytes);
        let cow_res = tokio::task::spawn_blocking(move || -> Result<Option<ItemOutcome>> {
            if reflink_copy::reflink(&src_p, &tmp_p).is_err() {
                let _ = fs::remove_file(&tmp_p);
                return Ok(None);
            }
            if let Err(e) = finalize_temp_to_dest(&tmp_p, &dst_p) {
                let _ = fs::remove_file(&tmp_p);
                return Err(e);
            }
            if preserve_timestamps && let Some(mtime) = src_mtime {
                if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst_p) {
                    let _ = f.set_modified(mtime);
                } else {
                    clear_readonly_attr(&dst_p);
                    if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst_p) {
                        let _ = f.set_modified(mtime);
                    }
                }
            }
            let source_hash = if total_bytes <= SMALL_FILE_THRESHOLD {
                hash_file_sync(&dst_p)?
            } else {
                "cow-reflink".to_string()
            };
            sb.fetch_add(total_bytes, Ordering::Relaxed);
            Ok(Some(ItemOutcome::Copied {
                bytes: total_bytes,
                source_hash,
                dest_hash: None,
            }))
        })
        .await??;
        if let Some(outcome) = cow_res {
            return Ok(outcome);
        }
    }

    let tmp_dst = if total_bytes > SMALL_FILE_THRESHOLD {
        part_path.clone()
    } else {
        let tmp_name = format!(".filepass-copy-{}.part", Uuid::new_v4().simple());
        dst.parent()
            .unwrap_or_else(|| Path::new("."))
            .join(tmp_name)
    };

    // Fast single-thread path for small files <= 4 MiB (zero channel/thread-pair overhead, reused 64 KiB buffer)
    if total_bytes <= SMALL_FILE_THRESHOLD {
        let src_p = src.to_path_buf();
        let tmp_p = tmp_dst.clone();
        let dst_p = dst.clone();
        let ctrl_c = Arc::clone(ctrl);
        let sb = Arc::clone(session_bytes);
        return tokio::task::spawn_blocking(move || -> Result<ItemOutcome> {
            let mut f_in = File::open(&src_p)
                .with_context(|| format!("Failed to open source {}", src_p.display()))?;
            let mut f_out = File::create(&tmp_p)
                .with_context(|| format!("Failed to create target {}", tmp_p.display()))?;
            let mut hasher = blake3::Hasher::new();
            let mut buf = vec![0u8; 64 * 1024];
            let mut copied = 0u64;

            loop {
                while ctrl_c.paused.load(Ordering::SeqCst) {
                    if ctrl_c.cancelled.load(Ordering::SeqCst) || ctrl_c.replaced.load(Ordering::SeqCst) {
                        drop(f_out);
                        let _ = fs::remove_file(&tmp_p);
                        bail!("Cancelled");
                    }
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                if ctrl_c.cancelled.load(Ordering::SeqCst) || ctrl_c.replaced.load(Ordering::SeqCst) {
                    drop(f_out);
                    let _ = fs::remove_file(&tmp_p);
                    bail!("Cancelled");
                }
                let n = match f_in.read(&mut buf) {
                    Ok(n) => n,
                    Err(e) => {
                        drop(f_out);
                        let _ = fs::remove_file(&tmp_p);
                        return Err(e.into());
                    }
                };
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
                if let Err(e) = f_out.write_all(&buf[..n]) {
                    drop(f_out);
                    let _ = fs::remove_file(&tmp_p);
                    return Err(e.into());
                }
                if bw_mbps > 0 {
                    let sleep_ms = (n as u64 * 1000) / (bw_mbps as u64 * 1024 * 1024).max(1);
                    if sleep_ms > 0 {
                        std::thread::sleep(std::time::Duration::from_millis(sleep_ms.min(250)));
                    }
                }
                copied += n as u64;
            }
            if let Err(e) = f_out.flush() {
                drop(f_out);
                let _ = fs::remove_file(&tmp_p);
                return Err(e.into());
            }
            drop(f_out);
            drop(f_in);

            let source_hash = hasher.finalize().to_hex().to_string();
            let dest_hash = if verify_after_copy {
                let verified = hash_file_sync(&tmp_p)?;
                if verified != source_hash {
                    let _ = fs::remove_file(&tmp_p);
                    bail!("BLAKE3 verification mismatch after copy ({verified} != {source_hash})");
                }
                Some(verified)
            } else {
                None
            };

            if let Err(e) = finalize_temp_to_dest(&tmp_p, &dst_p) {
                return Err(e);
            }
            if preserve_timestamps
                && let Some(mtime) = src_mtime
            {
                let open_res = fs::OpenOptions::new().write(true).open(&dst_p);
                if let Ok(f) = open_res {
                    let _ = f.set_modified(mtime);
                } else {
                    clear_readonly_attr(&dst_p);
                    if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst_p) {
                        let _ = f.set_modified(mtime);
                    }
                }
            }
            if mode == TransferMode::Move {
                fs::remove_file(&src_p).with_context(|| {
                    format!(
                        "Copied to {}, but failed to remove source {}",
                        dst_p.display(),
                        src_p.display()
                    )
                })?;
            }
            sb.fetch_add(copied, Ordering::Relaxed);
            Ok(ItemOutcome::Copied {
                bytes: copied,
                source_hash,
                dest_hash,
            })
        })
        .await?;
    }

    // Large file pipeline with 2 recycled ping-pong buffers & 4 MiB resumable checkpoints
    let buf_size = adaptive_buffer_size(total_bytes);
    let (free_tx, mut free_rx) = mpsc::channel::<Vec<u8>>(2);
    let _ = free_tx.try_send(vec![0u8; buf_size]);
    let _ = free_tx.try_send(vec![0u8; buf_size]);

    let (chunk_tx, mut chunk_rx) = mpsc::channel::<(Vec<u8>, usize)>(2);
    let (progress_tx, mut progress_rx) = mpsc::channel::<u64>(64);

    let src_read = src.to_path_buf();
    let ctrl_read = Arc::clone(ctrl);
    let read_handle = tokio::task::spawn_blocking(move || -> Result<Option<String>> {
        let mut f = File::open(&src_read)
            .with_context(|| format!("Failed to open source {}", src_read.display()))?;
        let mut hasher = if resume_offset == 0 {
            Some(blake3::Hasher::new())
        } else {
            f.seek(SeekFrom::Start(resume_offset))?;
            None
        };
        loop {
            if ctrl_read.cancelled.load(Ordering::SeqCst) {
                bail!("Cancelled");
            }
            let Some(mut buf) = free_rx.blocking_recv() else {
                bail!("Buffer pool closed prematurely");
            };
            let n = f.read(&mut buf)?;
            if n == 0 {
                break;
            }
            if let Some(ref mut h) = hasher {
                h.update(&buf[..n]);
            }
            if chunk_tx.blocking_send((buf, n)).is_err() {
                bail!("Writer closed prematurely");
            }
        }
        Ok(hasher.map(|h| h.finalize().to_hex().to_string()))
    });

    let tmp_write = tmp_dst.clone();
    let meta_write = meta_path.clone();
    let target_str = dst.to_string_lossy().to_string();
    let ctrl_write = Arc::clone(ctrl);
    let write_handle = tokio::task::spawn_blocking(move || -> Result<u64> {
        let mut out = if resume_offset > 0 {
            let mut existing = fs::OpenOptions::new()
                .write(true)
                .open(&tmp_write)
                .with_context(|| format!("Failed to reopen resume target {}", tmp_write.display()))?;
            existing.set_len(resume_offset)?;
            existing.seek(SeekFrom::Start(resume_offset))?;
            existing
        } else {
            File::create(&tmp_write)
                .with_context(|| format!("Failed to create target {}", tmp_write.display()))?
        };
        let mut written = resume_offset;
        let mut last_checkpoint = resume_offset;
        let save_meta = |bytes_written: u64| {
            let meta = ResumePartMeta {
                src_size: total_bytes,
                src_mtime_ms,
                bytes_written,
                target_path: target_str.clone(),
            };
            if let Ok(json) = serde_json::to_string(&meta) {
                let _ = fs::write(&meta_write, json);
            }
        };
        save_meta(written);

        while let Some((buf, n)) = chunk_rx.blocking_recv() {
            while ctrl_write.paused.load(Ordering::SeqCst) {
                out.flush()?;
                save_meta(written);
                if ctrl_write.cancelled.load(Ordering::SeqCst) || ctrl_write.replaced.load(Ordering::SeqCst) {
                    drop(out);
                    if ctrl_write.cancelled.load(Ordering::SeqCst) {
                        let _ = fs::remove_file(&tmp_write);
                        let _ = fs::remove_file(&meta_write);
                    }
                    bail!("Cancelled");
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            if ctrl_write.cancelled.load(Ordering::SeqCst) || ctrl_write.replaced.load(Ordering::SeqCst) {
                drop(out);
                if ctrl_write.cancelled.load(Ordering::SeqCst) {
                    let _ = fs::remove_file(&tmp_write);
                    let _ = fs::remove_file(&meta_write);
                }
                bail!("Cancelled");
            }
            out.write_all(&buf[..n])?;
            if bw_mbps > 0 {
                let sleep_ms = (n as u64 * 1000) / (bw_mbps as u64 * 1024 * 1024).max(1);
                if sleep_ms > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(sleep_ms.min(250)));
                }
            }
            written += n as u64;
            if written.saturating_sub(last_checkpoint) >= CHECKPOINT_INTERVAL_BYTES {
                out.flush()?;
                save_meta(written);
                last_checkpoint = written;
            }
            let _ = progress_tx.try_send(written);
            let _ = free_tx.blocking_send(buf);
        }
        out.flush()?;
        save_meta(written);
        Ok(written)
    });

    // Live progress listener
    let mut last_emit = Instant::now();
    let mut last_reported_item_bytes = resume_offset;
    while let Some(bytes_written) = progress_rx.recv().await {
        let delta = bytes_written.saturating_sub(last_reported_item_bytes);
        if delta > 0 {
            session_bytes.fetch_add(delta, Ordering::Relaxed);
            last_reported_item_bytes = bytes_written;
        }
        if last_emit.elapsed().as_millis() >= 150 {
            last_emit = Instant::now();
            let elapsed = job_start.elapsed().as_secs_f64().max(0.05);
            let speed = (session_bytes.load(Ordering::Relaxed) as f64 / elapsed) as u64;
            let mut guard = jobs.write().await;
            if let Some(job) = guard.get_mut(job_id) {
                job.items[idx].bytes_done = bytes_written;
                recompute_job_aggregates(job, speed, Some(src.display().to_string()));
                let now = now_ms();
                let prev = emit_clock.load(Ordering::Relaxed);
                if now.saturating_sub(prev) >= WS_EMIT_MIN_INTERVAL_MS
                    && emit_clock
                        .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
                        .is_ok()
                {
                    let _ = events_tx.send(TransferEvent::JobUpdated {
                        job: compact_job_for_wire(job, WIRE_MAX_ITEMS),
                    });
                }
            }
        }
    }

    let read_res = read_handle.await?;
    let write_res = write_handle.await?;

    let (maybe_source_hash, actual_written) = match (read_res, write_res) {
        (Ok(h), Ok(w)) => (h, w),
        (Ok(_), Err(we)) => {
            if ctrl.cancelled.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&tmp_dst);
                let _ = fs::remove_file(&meta_path);
            }
            return Err(we);
        }
        (Err(re), Ok(_)) => {
            if ctrl.cancelled.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&tmp_dst);
                let _ = fs::remove_file(&meta_path);
            }
            return Err(re);
        }
        (Err(re), Err(we)) => {
            if ctrl.cancelled.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&tmp_dst);
                let _ = fs::remove_file(&meta_path);
            }
            let re_str = format!("{re:#}");
            let chosen = if re_str.contains("Writer closed prematurely")
                || re_str.contains("Buffer pool closed prematurely")
            {
                we
            } else {
                re
            };
            return Err(chosen);
        }
    };
    let final_delta = actual_written.saturating_sub(last_reported_item_bytes);
    if final_delta > 0 {
        session_bytes.fetch_add(final_delta, Ordering::Relaxed);
    }

    let source_hash = match maybe_source_hash {
        Some(h) => h,
        None => hash_file_blake3(src.to_path_buf()).await?,
    };

    let dest_hash = if verify_after_copy || resume_offset > 0 {
        {
            let mut guard = jobs.write().await;
            if let Some(job) = guard.get_mut(job_id) {
                job.items[idx].status = TransferItemStatus::Verifying;
            }
        }
        let verified = hash_file_blake3(tmp_dst.clone()).await?;
        if verified != source_hash {
            let _ = fs::remove_file(&tmp_dst);
            let _ = fs::remove_file(&meta_path);
            bail!("BLAKE3 verification mismatch after copy ({verified} != {source_hash})");
        }
        Some(verified)
    } else {
        None
    };

    finalize_temp_to_dest(&tmp_dst, &dst)?;
    let _ = fs::remove_file(&meta_path);
    if preserve_timestamps
        && let Some(mtime) = src_mtime
    {
        if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst) {
            let _ = f.set_modified(mtime);
        } else {
            clear_readonly_attr(&dst);
            if let Ok(f) = fs::OpenOptions::new().write(true).open(&dst) {
                let _ = f.set_modified(mtime);
            }
        }
    }

    if mode == TransferMode::Move {
        fs::remove_file(src)
            .with_context(|| format!("Copied to {}, but failed to remove source {}", dst.display(), src.display()))?;
    }

    Ok(ItemOutcome::Copied {
        bytes: total_bytes,
        source_hash,
        dest_hash,
    })
}

fn src_or_dst(p: &Path) -> PathBuf {
    p.to_path_buf()
}

async fn hash_file_blake3(path: PathBuf) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let mut f = File::open(&path)?;
        let mut hasher = blake3::Hasher::new();
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = f.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(hasher.finalize().to_hex().to_string())
    })
    .await?
}

enum ConflictResolution {
    Skip,
    WriteTo(PathBuf),
}

fn resolve_conflict(src: &Path, dst: &Path, policy: ConflictPolicy) -> Result<ConflictResolution> {
    if !dst.exists() {
        return Ok(ConflictResolution::WriteTo(dst.to_path_buf()));
    }
    match policy {
        ConflictPolicy::Overwrite => Ok(ConflictResolution::WriteTo(dst.to_path_buf())),
        ConflictPolicy::Skip => Ok(ConflictResolution::Skip),
        ConflictPolicy::OverwriteNewer => {
            let s_mtime = fs::metadata(src)?.modified().ok();
            let d_mtime = fs::metadata(dst)?.modified().ok();
            let s_len = fs::metadata(src)?.len();
            let d_len = fs::metadata(dst)?.len();
            if let (Some(sm), Some(dm)) = (s_mtime, d_mtime)
                && (sm > dm || (sm == dm && s_len != d_len)) {
                    return Ok(ConflictResolution::WriteTo(dst.to_path_buf()));
                }
            Ok(ConflictResolution::Skip)
        }
        ConflictPolicy::Rename => {
            let parent = dst.parent().unwrap_or_else(|| Path::new("."));
            let stem = dst
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("file");
            let ext = dst.extension().and_then(|s| s.to_str());
            for n in 1..=9999 {
                let candidate_name = match ext {
                    Some(e) => format!("{stem} ({n}).{e}"),
                    None => format!("{stem} ({n})"),
                };
                let candidate = parent.join(candidate_name);
                if !candidate.exists() {
                    return Ok(ConflictResolution::WriteTo(candidate));
                }
            }
            bail!("Could not find unique renamed filename for {}", dst.display());
        }
    }
}

fn validate_target_name(raw: Option<&str>, num_sources: usize) -> Result<Option<String>> {
    let Some(name) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if num_sources != 1 {
        bail!("Target rename is only supported when transferring a single file or folder");
    }
    if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        bail!("Invalid target name '{name}'");
    }
    Ok(Some(name.to_string()))
}

fn matches_glob_pattern(name: &str, pat: &str) -> bool {
    let p = pat.trim();
    if p.is_empty() {
        return false;
    }
    if p.starts_with('*') && p.ends_with('*') && p.len() >= 2 {
        return name.contains(&p[1..p.len() - 1]);
    }
    if let Some(suffix) = p.strip_prefix('*') {
        return name.ends_with(suffix);
    }
    if let Some(prefix) = p.strip_suffix('*') {
        return name.starts_with(prefix);
    }
    name == p
}

fn measure_entry_recursive(
    root: &Path,
    options: &TransferOptions,
    deadline: Instant,
) -> (usize, u64, bool) {
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut truncated = false;
    let it = WalkDir::new(root)
        .into_iter()
        .filter_entry(|e| e.path() == root || !should_skip_path(e.path(), options));
    for entry in it.filter_map(Result::ok) {
        if Instant::now() >= deadline || files >= 250_000 {
            truncated = true;
            break;
        }
        if entry.path() != root && should_skip_path(entry.path(), options) {
            continue;
        }
        if entry.file_type().is_file() {
            files += 1;
            if let Ok(m) = entry.metadata() {
                bytes = bytes.saturating_add(m.len());
            }
        }
    }
    (files, bytes, truncated)
}

fn should_skip_path(path: &Path, options: &TransferOptions) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    if options.skip_hidden_system
        && (name == ".DS_Store"
            || name.starts_with("._")
            || name == "Thumbs.db"
            || name.eq_ignore_ascii_case("desktop.ini")
            || name == ".Spotlight-V100"
            || name == ".Trashes"
            || name == ".fseventsd"
            || name == ".TemporaryItems")
        {
            return true;
        }
    options
        .exclude_patterns
        .iter()
        .any(|pat| matches_glob_pattern(name, pat))
}

fn expand_transfer_plan(
    sources: &[PathBuf],
    dest_dir: &Path,
    target_name: Option<&str>,
    options: &TransferOptions,
) -> Result<(Vec<TransferItem>, Vec<PathBuf>, Vec<PathBuf>)> {
    let custom_name = validate_target_name(target_name, sources.len())?;
    let mut items = Vec::new();
    let mut dirs_to_create = Vec::new();
    let mut move_dir_roots = Vec::new();
    let dest_canon = canonical_or_norm(dest_dir);

    for src in sources {
        if should_skip_path(src, options) {
            continue;
        }
        let symlink_meta = fs::symlink_metadata(src);
        let Ok(smeta) = symlink_meta else {
            let fallback_name = custom_name
                .as_deref()
                .map(std::ffi::OsStr::new)
                .unwrap_or_else(|| src.file_name().unwrap_or_default());
            items.push(TransferItem {
                id: Uuid::new_v4().to_string(),
                source_path: normalize_local_path(src).to_string_lossy().to_string(),
                dest_path: normalize_local_path(&dest_dir.join(fallback_name))
                    .to_string_lossy()
                    .to_string(),
                total_bytes: 0,
                bytes_done: 0,
                status: TransferItemStatus::Pending,
                source_blake3: None,
                dest_blake3: None,
                error: None,
            });
            continue;
        };

        let target_meta = fs::metadata(src).unwrap_or(smeta);
        if target_meta.is_file() {
            let name = match custom_name.as_deref() {
                Some(n) => std::ffi::OsStr::new(n),
                None => src.file_name().context("Source has no file name")?,
            };
            items.push(TransferItem {
                id: Uuid::new_v4().to_string(),
                source_path: normalize_local_path(src).to_string_lossy().to_string(),
                dest_path: normalize_local_path(&dest_dir.join(name))
                    .to_string_lossy()
                    .to_string(),
                total_bytes: target_meta.len(),
                bytes_done: 0,
                status: TransferItemStatus::Pending,
                source_blake3: None,
                dest_blake3: None,
                error: None,
            });
        } else if target_meta.is_dir() {
            let src_canon = canonical_or_norm(src);
            if dest_canon == src_canon || dest_canon.starts_with(&src_canon) {
                bail!(
                    "Cannot copy/move directory '{}' into itself or a subdirectory",
                    src.display()
                );
            }
            move_dir_roots.push(src.to_path_buf());
            let root_name = custom_name
                .as_deref()
                .map(std::ffi::OsStr::new)
                .unwrap_or(src.file_name().context("Source dir has no name")?);
            let src_root = src.to_path_buf();
            let it = WalkDir::new(src)
                .into_iter()
                .filter_entry(|e| e.path() == src_root || !should_skip_path(e.path(), options));
            for entry in it.filter_map(Result::ok) {
                if entry.path() != src_root && should_skip_path(entry.path(), options) {
                    continue;
                }
                let inner_rel = entry.path().strip_prefix(&src_root).unwrap_or(Path::new(""));
                let rel = Path::new(root_name).join(inner_rel);
                let ft = entry.file_type();
                if ft.is_dir() {
                    dirs_to_create.push(dest_dir.join(&rel));
                } else if ft.is_file()
                    || (ft.is_symlink() && fs::metadata(entry.path()).is_ok_and(|m| m.is_file()))
                {
                    let size = fs::metadata(entry.path()).map(|m| m.len()).unwrap_or(0);
                    items.push(TransferItem {
                        id: Uuid::new_v4().to_string(),
                        source_path: normalize_local_path(entry.path())
                            .to_string_lossy()
                            .to_string(),
                        dest_path: normalize_local_path(&dest_dir.join(&rel))
                            .to_string_lossy()
                            .to_string(),
                        total_bytes: size,
                        bytes_done: 0,
                        status: TransferItemStatus::Pending,
                        source_blake3: None,
                        dest_blake3: None,
                        error: None,
                    });
                }
            }
        }
    }
    Ok((items, dirs_to_create, move_dir_roots))
}

fn recompute_job_aggregates(job: &mut TransferJob, speed_bps: u64, current_file: Option<String>) {
    let mut completed = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut pending = 0usize;
    let mut bytes = 0u64;
    let mut grouped: HashMap<String, (usize, Vec<String>)> = HashMap::new();

    for i in &job.items {
        bytes = bytes.saturating_add(i.bytes_done);
        match i.status {
            TransferItemStatus::Done => completed += 1,
            TransferItemStatus::Skipped => skipped += 1,
            TransferItemStatus::Failed => {
                failed += 1;
                let msg = normalize_error_group_key(i.error.as_deref().unwrap_or("I/O hiba"));
                let entry = grouped.entry(msg).or_insert_with(|| (0, Vec::new()));
                entry.0 += 1;
                if entry.1.len() < 3 {
                    entry.1.push(i.source_path.clone());
                }
            }
            TransferItemStatus::Pending
            | TransferItemStatus::Running
            | TransferItemStatus::Verifying => pending += 1,
        }
    }

    let mut err_groups: Vec<TransferErrorGroup> = grouped
        .into_iter()
        .map(|(message, (count, sample_paths))| TransferErrorGroup {
            message,
            count,
            sample_paths,
        })
        .collect();
    err_groups.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.message.cmp(&b.message)));
    err_groups.truncate(12);

    job.completed_files = completed;
    job.failed_files = failed;
    job.skipped_files = skipped;
    job.pending_files = pending;
    job.bytes_done = bytes;
    job.speed_bps = speed_bps;
    job.current_file = current_file;
    job.error_groups = err_groups;
}

fn volume_bucket(path: &Path) -> String {
    let s = path.to_string_lossy();
    #[cfg(windows)]
    {
        if s.len() >= 2 && s.as_bytes()[1] == b':' {
            return s[..2].to_ascii_uppercase();
        }
    }
    #[cfg(unix)]
    {
        if s.starts_with("/Volumes/") {
            let parts: Vec<&str> = s.split('/').collect();
            if parts.len() >= 3 {
                return format!("/Volumes/{}", parts[2]);
            }
        }
        if s.starts_with("/media/") || s.starts_with("/mnt/") {
            let parts: Vec<&str> = s.split('/').collect();
            if parts.len() >= 4 {
                return format!("/{}/{}/{}", parts[1], parts[2], parts[3]);
            }
        }
    }
    "default-volume".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn wait_job_finished(mgr: &TransferManager, job_id: &str) -> TransferJob {
        for _ in 0..100 {
            let job = mgr.get_job(job_id).await.unwrap();
            if matches!(
                job.status,
                TransferJobStatus::Completed
                    | TransferJobStatus::CompletedWithErrors
                    | TransferJobStatus::Cancelled
            ) {
                return job;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("Transfer job timed out");
    }

    #[tokio::test]
    async fn safecopy_pipeline_verifies_blake3_and_retries_only_failed() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let ok_file = src_dir.join("ok.bin");
        let missing_then_fixed = src_dir.join("recover.txt");
        fs::write(&ok_file, vec![0xAB; 256 * 1024]).unwrap();

        let mgr = TransferManager::new();
        let job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![
                    VfsUri::local(&ok_file).raw,
                    VfsUri::local(&missing_then_fixed).raw,
                ],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: Default::default(),
            })
            .await
            .unwrap();

        let done = wait_job_finished(&mgr, &job.id).await;
        assert_eq!(done.status, TransferJobStatus::CompletedWithErrors);
        assert_eq!(done.completed_files, 1);
        assert_eq!(done.failed_files, 1);
        assert_eq!(
            done.items[0].source_blake3,
            done.items[0].dest_blake3
        );
        assert!(done.items[0].source_blake3.is_some());

        // Fix the missing file and retry ONLY failed items
        fs::write(&missing_then_fixed, b"Recovered content!").unwrap();
        mgr.retry_failed(&job.id).await.unwrap();
        let retried = wait_job_finished(&mgr, &job.id).await;
        assert_eq!(retried.status, TransferJobStatus::Completed);
        assert_eq!(retried.completed_files, 2);
        assert_eq!(retried.failed_files, 0);
        assert_eq!(
            fs::read_to_string(dst_dir.join("recover.txt")).unwrap(),
            "Recovered content!"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn conflict_rename_and_move_work() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_mv_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let src_file = src_dir.join("note.txt");
        fs::write(&src_file, b"new version").unwrap();
        fs::write(dst_dir.join("note.txt"), b"existing").unwrap();

        let mgr = TransferManager::new();
        let job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src_file).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Move,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Rename,
                target_name: None,
                options: Default::default(),
            })
            .await
            .unwrap();

        let done = wait_job_finished(&mgr, &job.id).await;
        assert_eq!(done.status, TransferJobStatus::Completed);
        assert!(!src_file.exists());
        assert_eq!(fs::read_to_string(dst_dir.join("note.txt")).unwrap(), "existing");
        assert_eq!(
            fs::read_to_string(dst_dir.join("note (1).txt")).unwrap(),
            "new version"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn fast_small_files_empty_dirs_and_self_copy_guard_work() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_fast_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let empty_sub = src_dir.join("empty_folder");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&empty_sub).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let mut sources = vec![VfsUri::local(&src_dir).raw];
        for i in 0..8 {
            let p = src_dir.join(format!("tiny_{i}.bin"));
            fs::write(&p, vec![0x42; 8 * 1024]).unwrap();
        }

        let mgr = TransferManager::new();
        let job = mgr
            .start_job(CreateTransferRequest {
                sources: std::mem::take(&mut sources),
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: false,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: Default::default(),
            })
            .await
            .unwrap();

        let done = wait_job_finished(&mgr, &job.id).await;
        assert_eq!(done.status, TransferJobStatus::Completed);
        assert_eq!(done.completed_files, 8);
        assert!(dst_dir.join("src/empty_folder").is_dir());
        assert_eq!(fs::read(dst_dir.join("src/tiny_0.bin")).unwrap().len(), 8 * 1024);

        // Copying directory into itself must be rejected
        let self_dir_res = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src_dir).raw],
                dest_dir: VfsUri::local(&empty_sub).raw,
                mode: TransferMode::Copy,
                verify_after_copy: false,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: Default::default(),
            })
            .await;
        assert!(self_dir_res.is_err());

        // Copying a file onto its own directory skips safely without data loss
        let single_file = src_dir.join("tiny_0.bin");
        let self_file_job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&single_file).raw],
                dest_dir: VfsUri::local(&src_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: false,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: Default::default(),
            })
            .await
            .unwrap();
        let self_done = wait_job_finished(&mgr, &self_file_job.id).await;
        assert_eq!(self_done.skipped_files, 1);
        assert_eq!(fs::read(&single_file).unwrap().len(), 8 * 1024);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn resumable_journal_part_checkpoint_and_audit_log_work() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_resume_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let jdir = root.join("journal");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        // 5.5 MiB deterministic payload (> SMALL_FILE_THRESHOLD)
        let big_file = src_dir.join("archive.bin");
        let payload: Vec<u8> = (0..(5 * 1024 * 1024 + 512 * 1024))
            .map(|i| (i % 251) as u8)
            .collect();
        fs::write(&big_file, &payload).unwrap();
        let src_mtime_ms = fs::metadata(&big_file)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;

        let target_file = dst_dir.join("archive.bin");
        let job_id = Uuid::new_v4().to_string();
        let (part_path, meta_path) = resume_part_paths(&job_id, &big_file, &target_file);
        // Simulate pre-existing 4 MiB checkpoint left after interruption
        let split = 4 * 1024 * 1024usize;
        fs::write(&part_path, &payload[..split]).unwrap();
        fs::write(
            &meta_path,
            serde_json::to_string(&ResumePartMeta {
                src_size: payload.len() as u64,
                src_mtime_ms,
                bytes_written: split as u64,
                target_path: target_file.to_string_lossy().to_string(),
            })
            .unwrap(),
        )
        .unwrap();

        let interrupted_job = TransferJob {
            id: job_id.clone(),
            mode: TransferMode::Copy,
            verify_after_copy: true,
            conflict_policy: ConflictPolicy::Overwrite,
            status: TransferJobStatus::Paused,
            total_files: 1,
            completed_files: 0,
            failed_files: 0,
            skipped_files: 0,
            pending_files: 1,
            total_bytes: payload.len() as u64,
            bytes_done: split as u64,
            speed_bps: 0,
            current_file: None,
            created_at_ms: now_ms(),
            resumable: true,
            label: Some("Interrupted backup".to_string()),
            pause_reason: None,
            dest_dir: Some(dst_dir.to_string_lossy().to_string()),
            source_summary: Some(src_dir.to_string_lossy().to_string()),
            error_groups: Vec::new(),
            options: TransferOptions::default(),
            items_truncated: false,
            transfer_kind: String::new(),
            source_machine: String::new(),
            dest_machine: String::new(),
            encryption_alg: String::new(),
            transport_route: String::new(),
            delta_saved_bytes: 0,
            wire_bytes: 0,
            items: vec![TransferItem {
                id: Uuid::new_v4().to_string(),
                source_path: big_file.to_string_lossy().to_string(),
                dest_path: target_file.to_string_lossy().to_string(),
                total_bytes: payload.len() as u64,
                bytes_done: split as u64,
                status: TransferItemStatus::Running,
                source_blake3: None,
                dest_blake3: None,
                error: None,
            }],
        };

        let db = JournalDb::open(jdir.clone()).unwrap();
        db.upsert_job(
            &interrupted_job,
            &JobMetaContext {
                actor_sub: "user_1".to_string(),
                device_name: "mac-studio".to_string(),
                source_summary: src_dir.display().to_string(),
                dest_summary: dst_dir.display().to_string(),
                started_at_ms: now_ms(),
            },
        );
        drop(db);

        // Simulate app restart opening journal & resuming unfinished job
        let mgr = TransferManager::open(jdir).unwrap();
        let loaded = mgr.get_job(&job_id).await.unwrap();
        assert_eq!(loaded.status, TransferJobStatus::Paused);
        assert!(loaded.resumable);
        assert_eq!(loaded.items[0].status, TransferItemStatus::Pending);

        mgr.resume(&job_id).await.unwrap();
        let done = wait_job_finished(&mgr, &job_id).await;
        assert_eq!(done.status, TransferJobStatus::Completed);
        assert_eq!(done.items[0].source_blake3, done.items[0].dest_blake3);
        assert_eq!(fs::read(&target_file).unwrap(), payload);
        assert!(!part_path.exists());
        assert!(!meta_path.exists());

        let audit = mgr.list_audit_log(10).await;
        assert!(audit.iter().any(|a| a.status == "resumed"));
        let completed_entry = audit.iter().find(|a| a.status == "completed").unwrap();
        assert_eq!(completed_entry.actor_sub, "user_1");
        assert_eq!(completed_entry.device_name, "mac-studio");
        assert!(completed_entry.verified_blake3);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn copy_and_move_with_target_name_rename_work() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_tname_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let src_file = src_dir.join("draft.md");
        fs::write(&src_file, b"# Renamed Copy").unwrap();

        let mgr = TransferManager::new();
        let copy_job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src_file).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: Some("published.md".to_string()),
                options: Default::default(),
            })
            .await
            .unwrap();
        let done_copy = wait_job_finished(&mgr, &copy_job.id).await;
        assert_eq!(done_copy.status, TransferJobStatus::Completed);
        assert_eq!(fs::read_to_string(dst_dir.join("published.md")).unwrap(), "# Renamed Copy");
        assert!(src_file.exists());

        let move_job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src_file).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Move,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: Some("final.md".to_string()),
                options: Default::default(),
            })
            .await
            .unwrap();
        let done_move = wait_job_finished(&mgr, &move_job.id).await;
        assert_eq!(done_move.status, TransferJobStatus::Completed);
        assert!(!src_file.exists());
        assert_eq!(fs::read_to_string(dst_dir.join("final.md")).unwrap(), "# Renamed Copy");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn writer_error_not_masked_and_fatal_enospc_detected() {
        let io_full = std::io::Error::from_raw_os_error(28);
        let err = anyhow::Error::new(io_full).context("Failed to write target");
        let reason = detect_fatal_dest_error(&err, Path::new("/Volumes/EE264TB11D/S22/img.jpg"));
        assert!(reason.is_some());
        assert!(reason.unwrap().contains("os error 28"));

        let perm_err = anyhow::Error::new(std::io::Error::from_raw_os_error(13));
        assert!(detect_fatal_dest_error(&perm_err, Path::new("/tmp/x")).is_none());

        assert_eq!(
            normalize_error_group_key("Failed to create target /Volumes/A/.filepass-copy-123.part: No space left on device (os error 28)"),
            "Nincs elég szabad hely a cél meghajtón (No space left on device, os error 28)"
        );
    }

    #[tokio::test]
    async fn continue_job_handles_pending_failed_and_retarget_dest() {
        let root = std::env::temp_dir().join(format!("filepass2_tr_cont_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let dst1 = root.join("dst1");
        let dst2 = root.join("dst2");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst1).unwrap();
        fs::create_dir_all(&dst2).unwrap();

        let f1 = src_dir.join("a.txt");
        let f2 = src_dir.join("b.txt");
        fs::write(&f1, b"alpha").unwrap();
        fs::write(&f2, b"beta").unwrap();

        let mgr = TransferManager::new();
        let jid = Uuid::new_v4().to_string();
        let paused_job = TransferJob {
            id: jid.clone(),
            mode: TransferMode::Copy,
            verify_after_copy: true,
            conflict_policy: ConflictPolicy::Overwrite,
            status: TransferJobStatus::Paused,
            total_files: 2,
            completed_files: 0,
            failed_files: 1,
            skipped_files: 0,
            pending_files: 1,
            total_bytes: 9,
            bytes_done: 0,
            speed_bps: 0,
            current_file: None,
            created_at_ms: now_ms(),
            resumable: true,
            label: None,
            pause_reason: Some("Disk full".to_string()),
            dest_dir: Some(dst1.to_string_lossy().to_string()),
            source_summary: Some(src_dir.to_string_lossy().to_string()),
            error_groups: Vec::new(),
            options: TransferOptions::default(),
            items_truncated: false,
            transfer_kind: String::new(),
            source_machine: String::new(),
            dest_machine: String::new(),
            encryption_alg: String::new(),
            transport_route: String::new(),
            delta_saved_bytes: 0,
            wire_bytes: 0,
            items: vec![
                TransferItem {
                    id: "1".to_string(),
                    source_path: f1.to_string_lossy().to_string(),
                    dest_path: dst1.join("src/a.txt").to_string_lossy().to_string(),
                    total_bytes: 5,
                    bytes_done: 0,
                    status: TransferItemStatus::Failed,
                    source_blake3: None,
                    dest_blake3: None,
                    error: Some("No space left on device (os error 28)".to_string()),
                },
                TransferItem {
                    id: "2".to_string(),
                    source_path: f2.to_string_lossy().to_string(),
                    dest_path: dst1.join("src/b.txt").to_string_lossy().to_string(),
                    total_bytes: 4,
                    bytes_done: 0,
                    status: TransferItemStatus::Pending,
                    source_blake3: None,
                    dest_blake3: None,
                    error: None,
                },
            ],
        };
        mgr.jobs.write().await.insert(jid.clone(), paused_job);

        // Continue & retarget to dst2
        mgr.continue_job(
            &jid,
            ContinueTransferRequest {
                new_dest_dir: Some(VfsUri::local(&dst2).raw),
                include_failed: true,
                include_pending: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();

        let done = wait_job_finished(&mgr, &jid).await;
        assert_eq!(done.status, TransferJobStatus::Completed);
        assert_eq!(done.completed_files, 2);
        assert_eq!(fs::read_to_string(dst2.join("src/a.txt")).unwrap(), "alpha");
        assert_eq!(fs::read_to_string(dst2.join("src/b.txt")).unwrap(), "beta");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn filter_hidden_system_and_exclude_patterns_work() {
        let opts = TransferOptions {
            skip_hidden_system: true,
            exclude_patterns: vec!["*.tmp".to_string(), "node_modules".to_string()],
            ..Default::default()
        };
        assert!(should_skip_path(Path::new("/a/.DS_Store"), &opts));
        assert!(should_skip_path(Path::new("/a/._photo.jpg"), &opts));
        assert!(should_skip_path(Path::new("/a/cache.tmp"), &opts));
        assert!(should_skip_path(Path::new("/a/node_modules"), &opts));
        assert!(!should_skip_path(Path::new("/a/photo.jpg"), &opts));
    }

    #[test]
    fn compact_job_and_error_groups_summarize_accurately() {
        let mut items = Vec::with_capacity(500);
        for i in 0..500 {
            items.push(TransferItem {
                id: format!("{i}"),
                source_path: format!("/src/{i}.jpg"),
                dest_path: format!("/dst/{i}.jpg"),
                total_bytes: 100,
                bytes_done: 0,
                status: if i < 150 {
                    TransferItemStatus::Done
                } else if i < 400 {
                    TransferItemStatus::Failed
                } else {
                    TransferItemStatus::Pending
                },
                source_blake3: None,
                dest_blake3: None,
                error: if (150..400).contains(&i) {
                    Some(format!(
                        "Failed to create target /Volumes/X/.filepass-copy-{i}.part: No space left on device (os error 28)"
                    ))
                } else {
                    None
                },
            });
        }
        let mut job = TransferJob {
            id: "j1".to_string(),
            mode: TransferMode::Copy,
            verify_after_copy: false,
            conflict_policy: ConflictPolicy::OverwriteNewer,
            status: TransferJobStatus::Paused,
            total_files: 500,
            completed_files: 0,
            failed_files: 0,
            skipped_files: 0,
            pending_files: 0,
            total_bytes: 50_000,
            bytes_done: 0,
            speed_bps: 0,
            current_file: None,
            created_at_ms: 1,
            resumable: true,
            label: None,
            pause_reason: None,
            dest_dir: None,
            source_summary: None,
            error_groups: Vec::new(),
            options: TransferOptions::default(),
            items_truncated: false,
            transfer_kind: String::new(),
            source_machine: String::new(),
            dest_machine: String::new(),
            encryption_alg: String::new(),
            transport_route: String::new(),
            delta_saved_bytes: 0,
            wire_bytes: 0,
            items,
        };
        recompute_job_aggregates(&mut job, 0, None);
        assert_eq!(job.completed_files, 150);
        assert_eq!(job.failed_files, 250);
        assert_eq!(job.pending_files, 100);
        assert_eq!(job.error_groups.len(), 1);
        assert_eq!(job.error_groups[0].count, 250);

        let compact = compact_job_for_wire(&job, 200);
        assert!(compact.items_truncated);
        assert_eq!(compact.items.len(), 200);
        assert_eq!(compact.failed_files, 250);
        assert_eq!(compact.pending_files, 100);
        assert_eq!(compact.error_groups[0].count, 250);
    }

    #[tokio::test]
    async fn copypass_plan_calculates_per_entry_sizes_and_children() {
        let root = std::env::temp_dir().join(format!("copypass_plan_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let sub_a = src_dir.join("AlbumA");
        let sub_b = src_dir.join("AlbumB");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&sub_a).unwrap();
        fs::create_dir_all(&sub_b).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        fs::write(sub_a.join("p1.bin"), vec![1u8; 4000]).unwrap();
        fs::write(sub_a.join(".DS_Store"), vec![2u8; 500]).unwrap();
        fs::write(sub_b.join("p2.bin"), vec![3u8; 2500]).unwrap();
        fs::write(src_dir.join("readme.txt"), b"hello").unwrap();

        let mgr = TransferManager::new();
        let expanded = mgr
            .plan_copypass(CopyPassPlanRequest {
                sources: vec![VfsUri::local(&src_dir).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                expand_single_dir: true,
                skip_hidden_system: true,
                exclude_patterns: Vec::new(),
            })
            .await
            .unwrap();

        assert_eq!(expanded.items.len(), 3);
        assert_eq!(expanded.total_files, 3);
        assert_eq!(expanded.total_bytes, 4000 + 2500 + 5);
        assert_eq!(expanded.items[0].name, "AlbumA");
        assert!(expanded.items[0].is_dir);
        assert_eq!(expanded.items[0].size_bytes, 4000);
        assert!(expanded.items[0].has_children);
        assert_eq!(expanded.items[2].name, "readme.txt");
        assert!(!expanded.items[2].is_dir);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn restart_and_logged_delete_preserve_full_audit_trail() {
        let root = std::env::temp_dir().join(format!("copypass_restart_del_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let journal_dir = root.join("journal");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();
        fs::write(src_dir.join("doc.txt"), b"important data").unwrap();

        let mgr = TransferManager::open(journal_dir.clone()).unwrap();
        let mut rx = mgr.subscribe();
        let job = mgr
            .start_job_with_context(
                CreateTransferRequest {
                    sources: vec![VfsUri::local(&src_dir.join("doc.txt")).raw],
                    dest_dir: VfsUri::local(&dst_dir).raw,
                    mode: TransferMode::Copy,
                    verify_after_copy: true,
                    conflict_policy: ConflictPolicy::Overwrite,
                    target_name: None,
                    options: TransferOptions::default(),
                },
                Some("Test Job".into()),
                Some("user_x".into()),
                Some("mac".into()),
            )
            .await
            .unwrap();

        while let Ok(ev) = rx.recv().await {
            if let TransferEvent::JobUpdated { job: upd } = ev
                && upd.id == job.id
                && upd.status == TransferJobStatus::Completed
            {
                break;
            }
        }
        assert!(dst_dir.join("doc.txt").is_file());

        // Remove copied file, then restart the same job and ensure it re-copies and logs "restarted"
        fs::remove_file(dst_dir.join("doc.txt")).unwrap();
        mgr.restart_job(&job.id).await.unwrap();
        while let Ok(ev) = rx.recv().await {
            if let TransferEvent::JobUpdated { job: upd } = ev
                && upd.id == job.id
                && upd.status == TransferJobStatus::Completed
            {
                break;
            }
        }
        assert!(dst_dir.join("doc.txt").is_file());

        // Delete job and verify JobDeleted event + permanent audit log retention
        let del_audit = mgr.delete_job(&job.id).await.unwrap();
        assert_eq!(del_audit.status, "deleted");
        assert!(mgr.get_job(&job.id).await.is_none());

        let mgr_reopened = TransferManager::open(journal_dir).unwrap();
        assert!(mgr_reopened.list_jobs().await.is_empty());
        let audit = mgr_reopened.list_audit_log(20).await;
        assert!(audit.iter().any(|a| a.job_id == job.id && a.status == "restarted"));
        assert!(audit.iter().any(|a| a.job_id == job.id && a.status == "completed"));
        assert!(audit.iter().any(|a| a.job_id == job.id && a.status == "deleted"));

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn overwrite_replaces_readonly_destination_without_error_183() {
        let root = std::env::temp_dir().join(format!("fp_ro_overwrite_{}", Uuid::new_v4()));
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let src_file = src_dir.join("SONYCARD.IND");
        let dst_file = dst_dir.join("SONYCARD.IND");
        fs::write(&src_file, b"NEW_SONY_INDEX_DATA").unwrap();
        fs::write(&dst_file, b"OLD_RO_INDEX").unwrap();
        let mut perms = fs::metadata(&dst_file).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&dst_file, perms).unwrap();

        let mgr = TransferManager::new();
        let mut rx = mgr.subscribe();
        let job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src_file).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: TransferOptions::default(),
            })
            .await
            .unwrap();

        let mut final_status = None;
        let mut failed_files = 0;
        while let Ok(ev) = rx.recv().await {
            if let TransferEvent::JobUpdated { job: upd } = ev
                && upd.id == job.id
                && matches!(
                    upd.status,
                    TransferJobStatus::Completed | TransferJobStatus::CompletedWithErrors
                )
            {
                final_status = Some(upd.status);
                failed_files = upd.failed_files;
                break;
            }
        }
        assert_eq!(final_status, Some(TransferJobStatus::Completed));
        assert_eq!(failed_files, 0);
        assert_eq!(fs::read(&dst_file).unwrap(), b"NEW_SONY_INDEX_DATA");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn normalize_windows_separators_cleans_mixed_slashes() {
        assert_eq!(
            normalize_windows_separators(r"F:/AI_SUMMIT26_NYERS\20260908/SONYCARD.IND"),
            r"F:\AI_SUMMIT26_NYERS\20260908\SONYCARD.IND"
        );
        assert_eq!(
            normalize_windows_separators(r"\\server/share/folder\file.txt"),
            r"\\server\share\folder\file.txt"
        );
    }

    #[tokio::test]
    async fn queued_mode_waits_for_running_job_and_start_now_bypasses() {
        let root = std::env::temp_dir().join(format!("fp_queue_mode_{}", Uuid::new_v4()));
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let f1 = src_dir.join("a.bin");
        let f2 = src_dir.join("b.bin");
        fs::write(&f1, vec![1u8; 4096]).unwrap();
        fs::write(&f2, vec![2u8; 4096]).unwrap();

        let mgr = TransferManager::new();
        let mut rx = mgr.subscribe();
        let j1 = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&f1).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: TransferOptions {
                    queue_mode: Some("queued".into()),
                    ..TransferOptions::default()
                },
            })
            .await
            .unwrap();
        let j2 = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&f2).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: true,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: TransferOptions {
                    queue_mode: Some("queued".into()),
                    ..TransferOptions::default()
                },
            })
            .await
            .unwrap();
        let _ = mgr.start_queued_now(&j2.id).await.unwrap();

        let mut done_ids = HashSet::new();
        while let Ok(ev) = rx.recv().await {
            if let TransferEvent::JobUpdated { job: upd } = ev
                && upd.status == TransferJobStatus::Completed
            {
                done_ids.insert(upd.id);
                if done_ids.contains(&j1.id) && done_ids.contains(&j2.id) {
                    break;
                }
            }
        }
        assert!(done_ids.contains(&j1.id) && done_ids.contains(&j2.id));
        assert!(dst_dir.join("a.bin").is_file() && dst_dir.join("b.bin").is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn folder_spread_interleaves_small_files_and_atomic_swap_preserves_target() {
        let mk = |dst: &str, bytes: u64| TransferItem {
            id: uuid::Uuid::new_v4().to_string(),
            source_path: format!("/src/{dst}"),
            dest_path: format!("/dst/{dst}"),
            total_bytes: bytes,
            bytes_done: 0,
            status: TransferItemStatus::Pending,
            source_blake3: None,
            dest_blake3: None,
            error: None,
        };
        let items = vec![
            mk("a/1.txt", 100),
            mk("a/2.txt", 100),
            mk("b/1.txt", 100),
            mk("big/movie.mp4", SMALL_FILE_THRESHOLD + 10),
            mk("b/2.txt", 100),
        ];
        let order = spread_small_file_indices(&items);
        // Round-robin: a/1, b/1, a/2, b/2, then big/movie.mp4
        assert_eq!(order, vec![0, 2, 1, 4, 3]);

        // Atomic backup swap overwrites cleanly without leaving .bak behind
        let dir = std::env::temp_dir().join(format!("sp_atomic_swap_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let dst = dir.join("target.txt");
        let tmp = dir.join("target.part");
        fs::write(&dst, b"old-content").unwrap();
        fs::write(&tmp, b"new-content").unwrap();
        finalize_temp_to_dest(&tmp, &dst).unwrap();
        assert_eq!(fs::read_to_string(&dst).unwrap(), "new-content");
        assert!(!tmp.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cow_reflink_or_fallback_copy_preserves_content() {
        let dir = std::env::temp_dir().join(format!("sp_cow_copy_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("source.bin");
        let dst_dir = dir.join("out");
        fs::create_dir_all(&dst_dir).unwrap();
        let payload = vec![0x5Au8; 256 * 1024];
        fs::write(&src, &payload).unwrap();

        let mgr = TransferManager::new();
        let job = mgr
            .start_job(CreateTransferRequest {
                sources: vec![VfsUri::local(&src).raw],
                dest_dir: VfsUri::local(&dst_dir).raw,
                mode: TransferMode::Copy,
                verify_after_copy: false,
                conflict_policy: ConflictPolicy::Overwrite,
                target_name: None,
                options: Default::default(),
            })
            .await
            .unwrap();
        let done = wait_job_finished(&mgr, &job.id).await;
        assert_eq!(done.status, TransferJobStatus::Completed);
        let dst = dst_dir.join("source.bin");
        assert_eq!(fs::read(&dst).unwrap(), payload);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn three_lane_scheduler_partitions_small_and_large_items_cleanly() {
        let mk = |dst: &str, bytes: u64| TransferItem {
            id: uuid::Uuid::new_v4().to_string(),
            source_path: format!("/src/{dst}"),
            dest_path: format!("/dst/{dst}"),
            total_bytes: bytes,
            bytes_done: 0,
            status: TransferItemStatus::Pending,
            source_blake3: None,
            dest_blake3: None,
            error: None,
        };
        let items = vec![
            mk("a/big1.iso", 10 * 1024 * 1024),
            mk("a/small1.txt", 1024),
            mk("b/small2.txt", 2048),
            mk("b/big2.mkv", 25 * 1024 * 1024),
            mk("a/small3.txt", 512),
        ];
        let (small, large) = partition_transfer_lanes(&items);
        assert_eq!(small.len(), 3);
        assert_eq!(large, vec![0, 3]);
        assert_eq!(small[0], 1);
        assert_eq!(small[1], 2);
        assert_eq!(small[2], 4);
    }
}
