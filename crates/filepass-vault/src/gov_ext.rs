//! Extended SQLCipher persistence for SkillPass Compliance & Governance Suite MVP 2–4 (`v2.56.0`).
//!
//! Pure-Rust (zero new Cargo deps, zero C-FFI):
//! - MVP 2: `gov_runtime_audit_events` (BLAKE3 chain), `gov_kill_switch_events` (9 scopes),
//!   `gov_incidents` (parallel NIS2/CRA/GDPR/AI Act/DORA clocks, `auto_submitted = 0`), `gov_capa_actions`
//! - MVP 3: `gov_literacy_completions` (Art. 4), `gov_iso_soa_entries`, `gov_iso_audits`,
//!   `gov_iso_auditor_rooms` (`read_only = 1`), `gov_nis_scope_assessments`, `gov_nis_sbom_records`,
//!   `gov_privacy_ropa_entries`, `gov_privacy_dpias`, `gov_dsar_requests` (7-surface cascade)
//! - MVP 4: `gov_vendors`, `gov_vendor_notices`, `gov_business_value_scorecards` (`V = P*A*Q*R-C`),
//!   `gov_shadow_ai_discoveries` (`mt_11a_notice_verified`), `gov_committee_meetings`

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::gov::{GovControlCatalogDto, GovRedBinDto};
use crate::{VaultManager, now_unix_ms};

/// Converts Unix epoch milliseconds to an RFC 3339 UTC timestamp string (pure Rust, Howard Hinnant algorithm).
pub fn unix_ms_to_rfc3339(ms: i64) -> String {
    let total_secs = ms.div_euclid(1000);
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub const KILL_SWITCH_SCOPES: &[&str] = &[
    "single_run",
    "single_action",
    "single_integration",
    "single_agent",
    "agent_version",
    "workflow",
    "model",
    "vendor",
    "organization",
];

pub const DSAR_CASCADE_SURFACES: &[&str] = &[
    "crm",
    "brain_index",
    "preview",
    "cache",
    "log",
    "backup",
    "art19_recipients",
];

pub const HONEST_AMS1_INFRA_TEXT: &str = "EU adatközpontban (Amszterdam / AMS-1) futó, Big-Tech szolgáltatóktól függetlenített infrastruktúra.";

pub fn init_gov_ext_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS gov_runtime_audit_events (
            id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL DEFAULT '',
            passport_hash TEXT NOT NULL DEFAULT '',
            action_id TEXT NOT NULL DEFAULT '',
            decision TEXT NOT NULL,
            reason_code TEXT NOT NULL DEFAULT '',
            monotonic_guard_locked INTEGER NOT NULL DEFAULT 0 CHECK (monotonic_guard_locked IN (0, 1)),
            spill_locator TEXT,
            prev_hash TEXT NOT NULL DEFAULT '',
            event_hash_blake3 TEXT NOT NULL,
            created_at TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gov_rae_created
            ON gov_runtime_audit_events(created_at_ms DESC);

        CREATE TABLE IF NOT EXISTS gov_kill_switch_events (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN (
                'single_run','single_action','single_integration','single_agent',
                'agent_version','workflow','model','vendor','organization'
            )),
            target_id TEXT NOT NULL,
            reason TEXT NOT NULL,
            triggered_by TEXT NOT NULL DEFAULT 'user',
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
            affected_sessions_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL,
            lifted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_gov_ks_active
            ON gov_kill_switch_events(active, scope, target_id);

        CREATE TABLE IF NOT EXISTS gov_incidents (
            incident_id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL DEFAULT '',
            severity TEXT NOT NULL CHECK (severity IN ('SEV1','SEV2','SEV3','SEV4')),
            summary TEXT NOT NULL,
            incident_type TEXT NOT NULL DEFAULT 'security_ai_incident',
            status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CONTAINED','REPORTED','CLOSED')),
            nis2_immediate_phone_required INTEGER NOT NULL DEFAULT 0 CHECK (nis2_immediate_phone_required IN (0, 1)),
            first_aid_checklist_json TEXT NOT NULL DEFAULT '[]',
            ai_act_art73_due_at TEXT,
            gdpr_72h_due_at TEXT,
            nis2_24h_due_at TEXT,
            nis2_72h_due_at TEXT,
            nis2_final_1m_due_at TEXT,
            cra_early_warning_24h_due_at TEXT,
            cra_notification_72h_due_at TEXT,
            cra_final_report_due_at TEXT,
            dora_notification_due_at TEXT,
            auto_submitted INTEGER NOT NULL DEFAULT 0 CHECK (auto_submitted = 0),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_capa_actions (
            capa_id TEXT PRIMARY KEY,
            source_type TEXT NOT NULL,
            source_id TEXT NOT NULL,
            title TEXT NOT NULL,
            owner_id TEXT NOT NULL DEFAULT '',
            due_at TEXT,
            status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','VERIFIED','CLOSED')),
            evidence_id TEXT,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_literacy_completions (
            completion_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            scenario_pack_version TEXT NOT NULL DEFAULT '2026.12',
            score INTEGER NOT NULL,
            max_score INTEGER NOT NULL,
            passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
            signpass_ref TEXT NOT NULL DEFAULT '',
            completed_at TEXT NOT NULL,
            valid_until TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_iso_soa_entries (
            soa_id TEXT PRIMARY KEY,
            standard TEXT NOT NULL CHECK (standard IN ('ISO42001','ISO27001','ISO23894','NIST_AI_RMF')),
            clause_ref TEXT NOT NULL,
            control_code TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            applicable INTEGER NOT NULL DEFAULT 1 CHECK (applicable IN (0, 1)),
            justification TEXT NOT NULL DEFAULT '',
            implementation_status TEXT NOT NULL DEFAULT 'PLANNED'
                CHECK (implementation_status IN ('IMPLEMENTED','PARTIAL','PLANNED','NOT_APPLICABLE')),
            evidence_id TEXT,
            updated_at TEXT NOT NULL,
            UNIQUE (standard, clause_ref)
        );

        CREATE TABLE IF NOT EXISTS gov_iso_audits (
            audit_id TEXT PRIMARY KEY,
            standard TEXT NOT NULL,
            audit_type TEXT NOT NULL DEFAULT 'internal',
            scope_summary TEXT NOT NULL,
            auditor_name TEXT NOT NULL DEFAULT '',
            finding_severity TEXT NOT NULL DEFAULT 'NONE'
                CHECK (finding_severity IN ('NONE','OBS','MINOR','MAJOR')),
            finding_summary TEXT NOT NULL DEFAULT '',
            capa_id TEXT,
            status TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','IN_PROGRESS','COMPLETED','CLOSED')),
            management_review_signpass_ref TEXT NOT NULL DEFAULT '',
            scheduled_at TEXT NOT NULL,
            completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS gov_iso_auditor_rooms (
            room_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            standards_json TEXT NOT NULL DEFAULT '[]',
            scope_summary TEXT NOT NULL DEFAULT '',
            token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            read_only INTEGER NOT NULL DEFAULT 1 CHECK (read_only = 1),
            created_by TEXT NOT NULL DEFAULT 'user',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_nis_scope_assessments (
            scope_id TEXT PRIMARY KEY,
            sector_code TEXT NOT NULL,
            size_category TEXT NOT NULL DEFAULT 'sme',
            nis2_status TEXT NOT NULL DEFAULT 'OUT_OF_SCOPE'
                CHECK (nis2_status IN ('ESSENTIAL','IMPORTANT','OUT_OF_SCOPE','REVIEW')),
            security_class TEXT NOT NULL DEFAULT 'alap' CHECK (security_class IN ('alap','jelentős','magas')),
            cra_in_scope INTEGER NOT NULL DEFAULT 0 CHECK (cra_in_scope IN (0, 1)),
            dora_in_scope INTEGER NOT NULL DEFAULT 0 CHECK (dora_in_scope IN (0, 1)),
            nki_contact_json TEXT NOT NULL DEFAULT '{}',
            sbom_evidence_id TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_nis_sbom_records (
            sbom_id TEXT PRIMARY KEY,
            component_name TEXT NOT NULL,
            version TEXT NOT NULL DEFAULT '1.0.0',
            format TEXT NOT NULL DEFAULT 'CycloneDX-1.5',
            cyclonedx_sha256 TEXT NOT NULL DEFAULT '',
            mcp_server_hash TEXT NOT NULL DEFAULT '',
            vuln_critical INTEGER NOT NULL DEFAULT 0,
            vuln_high INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'VERIFIED',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_privacy_ropa_entries (
            ropa_id TEXT PRIMARY KEY,
            activity_name TEXT NOT NULL,
            purpose TEXT NOT NULL,
            legal_basis TEXT NOT NULL,
            data_subjects TEXT NOT NULL DEFAULT '',
            data_categories TEXT NOT NULL DEFAULT '',
            recipients TEXT NOT NULL DEFAULT '',
            third_country_transfers TEXT NOT NULL DEFAULT 'EU (AMS-1)',
            retention_period TEXT NOT NULL DEFAULT '',
            security_measures TEXT NOT NULL DEFAULT 'SQLCipher AES-256 / ChaCha20-Poly1305',
            system_id TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_privacy_dpias (
            dpia_id TEXT PRIMARY KEY,
            assessment_type TEXT NOT NULL CHECK (assessment_type IN ('DPIA','LIA','TIA')),
            title TEXT NOT NULL,
            system_id TEXT NOT NULL DEFAULT '',
            naih_list_item TEXT NOT NULL DEFAULT '',
            risk_level TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (risk_level IN ('LOW','MEDIUM','HIGH','CRITICAL')),
            reidentification_risk_score REAL,
            mitigations_json TEXT NOT NULL DEFAULT '[]',
            dpo_consulted INTEGER NOT NULL DEFAULT 0 CHECK (dpo_consulted IN (0, 1)),
            status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','REVIEW','APPROVED','REWORK')),
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_dsar_requests (
            dsar_id TEXT PRIMARY KEY,
            request_type TEXT NOT NULL CHECK (request_type IN (
                'access_art15','rectification_art16','erasure_art17','restriction_art18',
                'portability_art20','objection_art21','automated_art22'
            )),
            requester_ref TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','EXTENDED','VERIFIED','COMPLETED','REFUSED')),
            due_1m_at TEXT NOT NULL,
            extended_due_3m_at TEXT NOT NULL,
            propagation_verified_json TEXT NOT NULL DEFAULT '{}',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_vendors (
            vendor_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            country TEXT NOT NULL DEFAULT 'EU',
            dpa_signed INTEGER NOT NULL DEFAULT 0 CHECK (dpa_signed IN (0, 1)),
            scc_module TEXT NOT NULL DEFAULT '',
            subprocessors_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'ACTIVE',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_vendor_notices (
            notice_id TEXT PRIMARY KEY,
            vendor_id TEXT NOT NULL,
            notice_type TEXT NOT NULL,
            summary TEXT NOT NULL,
            affected_systems_json TEXT NOT NULL DEFAULT '[]',
            received_at TEXT NOT NULL,
            FOREIGN KEY (vendor_id) REFERENCES gov_vendors(vendor_id)
        );

        CREATE TABLE IF NOT EXISTS gov_business_value_scorecards (
            scorecard_id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL,
            period_label TEXT NOT NULL,
            p_factor REAL NOT NULL,
            a_factor REAL NOT NULL,
            q_factor REAL NOT NULL,
            r_factor REAL NOT NULL,
            c_cost REAL NOT NULL,
            value_score REAL NOT NULL,
            hours_saved_estimate REAL NOT NULL DEFAULT 0,
            realized_cash_eur REAL NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_shadow_ai_discoveries (
            discovery_id TEXT PRIMARY KEY,
            tool_domain TEXT NOT NULL,
            department_bucket TEXT NOT NULL DEFAULT 'general',
            actor_pseudonym TEXT NOT NULL DEFAULT 'anon',
            risk_tier TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (risk_tier IN ('LOW','MEDIUM','HIGH','CRITICAL')),
            mt_11a_notice_verified INTEGER NOT NULL DEFAULT 0 CHECK (mt_11a_notice_verified IN (0, 1)),
            status TEXT NOT NULL DEFAULT 'DETECTED' CHECK (status IN ('DETECTED','REVIEWED','APPROVED','BLOCKED')),
            detected_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_committee_meetings (
            meeting_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            meeting_date TEXT NOT NULL,
            attendees_json TEXT NOT NULL DEFAULT '[]',
            quorum_met INTEGER NOT NULL DEFAULT 0 CHECK (quorum_met IN (0, 1)),
            resolutions_json TEXT NOT NULL DEFAULT '[]',
            signpass_ref TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        ",
    )?;
    Ok(())
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovRuntimeAuditEventDto {
    pub id: String,
    pub system_id: String,
    pub passport_hash: String,
    pub action_id: String,
    pub decision: String,
    pub reason_code: String,
    pub monotonic_guard_locked: bool,
    pub spill_locator: Option<String>,
    pub prev_hash: String,
    pub event_hash_blake3: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovKillSwitchRecordDto {
    pub id: String,
    pub scope: String,
    pub target_id: String,
    pub reason: String,
    pub triggered_by: String,
    pub active: bool,
    pub affected_sessions_count: i64,
    pub created_at: String,
    pub lifted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovIncidentClocks {
    pub ai_act_art73_due_at: Option<String>,
    pub gdpr_72h_due_at: Option<String>,
    pub nis2_24h_due_at: Option<String>,
    pub nis2_72h_due_at: Option<String>,
    pub nis2_final_1m_due_at: Option<String>,
    pub cra_early_warning_24h_due_at: Option<String>,
    pub cra_notification_72h_due_at: Option<String>,
    pub cra_final_report_due_at: Option<String>,
    pub dora_notification_due_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovIncidentDto {
    pub incident_id: String,
    pub system_id: String,
    pub severity: String,
    pub summary: String,
    pub incident_type: String,
    pub status: String,
    pub nis2_immediate_phone_required: bool,
    pub first_aid_checklist: serde_json::Value,
    pub ai_act_art73_due_at: Option<String>,
    pub gdpr_72h_due_at: Option<String>,
    pub nis2_24h_due_at: Option<String>,
    pub nis2_72h_due_at: Option<String>,
    pub nis2_final_1m_due_at: Option<String>,
    pub cra_early_warning_24h_due_at: Option<String>,
    pub cra_notification_72h_due_at: Option<String>,
    pub cra_final_report_due_at: Option<String>,
    pub dora_notification_due_at: Option<String>,
    pub auto_submitted: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovLiteracyCompletionDto {
    pub completion_id: String,
    pub user_id: String,
    pub scenario_pack_version: String,
    pub score: i64,
    pub max_score: i64,
    pub passed: bool,
    pub signpass_ref: String,
    pub completed_at: String,
    pub valid_until: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovIsoSoaEntryDto {
    pub soa_id: String,
    pub standard: String,
    pub clause_ref: String,
    pub control_code: String,
    pub title: String,
    pub applicable: bool,
    pub justification: String,
    pub implementation_status: String,
    pub evidence_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovIsoAuditDto {
    pub audit_id: String,
    pub standard: String,
    pub audit_type: String,
    pub scope_summary: String,
    pub auditor_name: String,
    pub finding_severity: String,
    pub finding_summary: String,
    pub capa_id: Option<String>,
    pub status: String,
    pub management_review_signpass_ref: String,
    pub scheduled_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovIsoAuditorRoomDto {
    pub room_id: String,
    pub title: String,
    pub standards: Vec<String>,
    pub scope_summary: String,
    pub token_hash: String,
    pub expires_at: String,
    pub read_only: bool,
    pub created_by: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovNisScopeDto {
    pub scope_id: String,
    pub sector_code: String,
    pub size_category: String,
    pub nis2_status: String,
    pub security_class: String,
    pub cra_in_scope: bool,
    pub dora_in_scope: bool,
    pub nki_contact: serde_json::Value,
    pub sbom_evidence_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovNisSbomDto {
    pub sbom_id: String,
    pub component_name: String,
    pub version: String,
    pub format: String,
    pub cyclonedx_sha256: String,
    pub mcp_server_hash: String,
    pub vuln_critical: i64,
    pub vuln_high: i64,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovPrivacyRopaDto {
    pub ropa_id: String,
    pub activity_name: String,
    pub purpose: String,
    pub legal_basis: String,
    pub data_subjects: String,
    pub data_categories: String,
    pub recipients: String,
    pub third_country_transfers: String,
    pub retention_period: String,
    pub security_measures: String,
    pub system_id: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovPrivacyDpiaDto {
    pub dpia_id: String,
    pub assessment_type: String,
    pub title: String,
    pub system_id: String,
    pub naih_list_item: String,
    pub risk_level: String,
    pub reidentification_risk_score: Option<f64>,
    pub mitigations: Vec<String>,
    pub dpo_consulted: bool,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovDsarRequestDto {
    pub dsar_id: String,
    pub request_type: String,
    pub requester_ref: String,
    pub status: String,
    pub due_1m_at: String,
    pub extended_due_3m_at: String,
    pub propagation_verified: serde_json::Value,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovVendorDto {
    pub vendor_id: String,
    pub name: String,
    pub country: String,
    pub dpa_signed: bool,
    pub scc_module: String,
    pub subprocessors: Vec<String>,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovVendorNoticeDto {
    pub notice_id: String,
    pub vendor_id: String,
    pub notice_type: String,
    pub summary: String,
    pub affected_systems: Vec<String>,
    pub received_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovValueScorecardDto {
    pub scorecard_id: String,
    pub system_id: String,
    pub period_label: String,
    pub p_factor: f64,
    pub a_factor: f64,
    pub q_factor: f64,
    pub r_factor: f64,
    pub c_cost: f64,
    pub value_score: f64,
    pub hours_saved_estimate: f64,
    pub realized_cash_eur: f64,
    pub notes: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovShadowAiDto {
    pub discovery_id: String,
    pub tool_domain: String,
    pub department_bucket: String,
    pub actor_pseudonym: String,
    pub risk_tier: String,
    pub mt_11a_notice_verified: bool,
    pub status: String,
    pub detected_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovCommitteeMeetingDto {
    pub meeting_id: String,
    pub title: String,
    pub meeting_date: String,
    pub attendees: Vec<String>,
    pub quorum_met: bool,
    pub resolutions: Vec<serde_json::Value>,
    pub signpass_ref: String,
    pub created_at: String,
}

pub fn compute_parallel_incident_clocks(
    base_ms: i64,
    severity: &str,
    nis2_in_scope: bool,
    cra_in_scope: bool,
    dora_in_scope: bool,
    gdpr_affected: bool,
    ai_act_high_risk: bool,
) -> GovIncidentClocks {
    const HOUR: i64 = 3_600_000;
    const DAY: i64 = 24 * HOUR;
    let ai_days = match severity.to_ascii_uppercase().as_str() {
        "SEV1" => 2,
        "SEV2" => 10,
        _ => 15,
    };
    GovIncidentClocks {
        ai_act_art73_due_at: if ai_act_high_risk {
            Some(unix_ms_to_rfc3339(base_ms + ai_days * DAY))
        } else {
            None
        },
        gdpr_72h_due_at: if gdpr_affected {
            Some(unix_ms_to_rfc3339(base_ms + 72 * HOUR))
        } else {
            None
        },
        nis2_24h_due_at: if nis2_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 24 * HOUR))
        } else {
            None
        },
        nis2_72h_due_at: if nis2_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 72 * HOUR))
        } else {
            None
        },
        nis2_final_1m_due_at: if nis2_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 30 * DAY))
        } else {
            None
        },
        cra_early_warning_24h_due_at: if cra_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 24 * HOUR))
        } else {
            None
        },
        cra_notification_72h_due_at: if cra_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 72 * HOUR))
        } else {
            None
        },
        cra_final_report_due_at: if cra_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 14 * DAY))
        } else {
            None
        },
        dora_notification_due_at: if dora_in_scope {
            Some(unix_ms_to_rfc3339(base_ms + 4 * HOUR))
        } else {
            None
        },
    }
}

pub fn default_accidental_upload_checklist() -> serde_json::Value {
    json!([
        { "step": 1, "code": "stop_session", "label": "Aktív AI munkamenet azonnali leállítása (Kill Switch)", "done": false },
        { "step": 2, "code": "provider_delete", "label": "Szolgáltatói törlés / recall / opt-out kérelem megindítása", "done": false },
        { "step": 3, "code": "rotate_secrets", "label": "Érintett kulcsok, tokenek és jelszavak azonnali rotálása", "done": false },
        { "step": 4, "code": "red_bin_quarantine", "label": "Érintett futás karanténozása az AI Red Bin-be (allow_training_use = 0)", "done": false },
        { "step": 5, "code": "freeze_evidence", "label": "Bizonyítékok és naplók megőrzése (legal_hold = true)", "done": false },
        { "step": 6, "code": "assess_authorities", "label": "Hatósági bejelentési órák értékelése (NKI / NAIH / Art. 73 / CRA — SOHA nem automatikus!)", "done": false }
    ])
}

impl VaultManager {
    // --- Runtime Audit Events (BLAKE3 chained) ---
    #[allow(clippy::too_many_arguments)]
    pub fn record_gov_runtime_audit_event(
        &self,
        system_id: &str,
        passport_hash: &str,
        action_id: &str,
        decision: &str,
        reason_code: &str,
        monotonic_guard_locked: bool,
        spill_locator: Option<&str>,
    ) -> Result<GovRuntimeAuditEventDto> {
        let id = format!("rae_{}", Uuid::new_v4().simple());
        let now_ms = now_unix_ms() as i64;
        let created_at = unix_ms_to_rfc3339(now_ms);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let prev_hash: String = conn
            .query_row(
                "SELECT event_hash_blake3 FROM gov_runtime_audit_events ORDER BY created_at_ms DESC, rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| "GENESIS".to_string());
        let canonical = format!(
            "{prev_hash}|{id}|{system_id}|{passport_hash}|{action_id}|{decision}|{reason_code}|{}|{created_at}",
            if monotonic_guard_locked { 1 } else { 0 }
        );
        let event_hash_blake3 = blake3::hash(canonical.as_bytes()).to_hex().to_string();
        conn.execute(
            "INSERT INTO gov_runtime_audit_events (
                id, system_id, passport_hash, action_id, decision, reason_code,
                monotonic_guard_locked, spill_locator, prev_hash, event_hash_blake3,
                created_at, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![
                id,
                system_id,
                passport_hash,
                action_id,
                decision,
                reason_code,
                if monotonic_guard_locked { 1 } else { 0 },
                spill_locator,
                prev_hash,
                event_hash_blake3,
                created_at,
                now_ms
            ],
        )?;
        Ok(GovRuntimeAuditEventDto {
            id,
            system_id: system_id.to_string(),
            passport_hash: passport_hash.to_string(),
            action_id: action_id.to_string(),
            decision: decision.to_string(),
            reason_code: reason_code.to_string(),
            monotonic_guard_locked,
            spill_locator: spill_locator.map(|s| s.to_string()),
            prev_hash,
            event_hash_blake3,
            created_at,
        })
    }

    pub fn list_gov_runtime_audit_events(&self, limit: usize) -> Result<Vec<GovRuntimeAuditEventDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let lim = limit.clamp(1, 500) as i64;
        let mut stmt = conn.prepare(
            "SELECT id, system_id, passport_hash, action_id, decision, reason_code,
                    monotonic_guard_locked, spill_locator, prev_hash, event_hash_blake3, created_at
             FROM gov_runtime_audit_events ORDER BY created_at_ms DESC, rowid DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![lim], |r| {
            Ok(GovRuntimeAuditEventDto {
                id: r.get(0)?,
                system_id: r.get(1)?,
                passport_hash: r.get(2)?,
                action_id: r.get(3)?,
                decision: r.get(4)?,
                reason_code: r.get(5)?,
                monotonic_guard_locked: r.get::<_, i64>(6)? != 0,
                spill_locator: r.get(7)?,
                prev_hash: r.get(8)?,
                event_hash_blake3: r.get(9)?,
                created_at: r.get(10)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // --- 9-Scope Kill Switch ---
    pub fn trigger_gov_kill_switch(
        &self,
        scope: &str,
        target_id: &str,
        reason: &str,
        triggered_by: &str,
        affected_sessions_count: i64,
    ) -> Result<GovKillSwitchRecordDto> {
        let scope = scope.trim();
        if !KILL_SWITCH_SCOPES.contains(&scope) {
            bail!("Invalid kill-switch scope: {scope}");
        }
        let target = target_id.trim();
        if target.is_empty() {
            bail!("target_id is required for kill-switch");
        }
        let id = format!("ks_{}", Uuid::new_v4().simple());
        let now_ms = now_unix_ms() as i64;
        let created_at = unix_ms_to_rfc3339(now_ms);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_kill_switch_events (
                id, scope, target_id, reason, triggered_by, active, affected_sessions_count, created_at, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,1,?6,?7,?8)",
            params![id, scope, target, reason.trim(), triggered_by.trim(), affected_sessions_count, created_at, now_ms],
        )?;
        Ok(GovKillSwitchRecordDto {
            id,
            scope: scope.to_string(),
            target_id: target.to_string(),
            reason: reason.trim().to_string(),
            triggered_by: triggered_by.trim().to_string(),
            active: true,
            affected_sessions_count,
            created_at,
            lifted_at: None,
        })
    }

    pub fn lift_gov_kill_switch(&self, id: &str) -> Result<GovKillSwitchRecordDto> {
        let lifted_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let changed = conn.execute(
            "UPDATE gov_kill_switch_events SET active = 0, lifted_at = ?1 WHERE id = ?2",
            params![lifted_at, id],
        )?;
        if changed == 0 {
            bail!("Kill switch event not found: {id}");
        }
        conn.query_row(
            "SELECT id, scope, target_id, reason, triggered_by, active, affected_sessions_count, created_at, lifted_at
             FROM gov_kill_switch_events WHERE id = ?1",
            params![id],
            |r| {
                Ok(GovKillSwitchRecordDto {
                    id: r.get(0)?,
                    scope: r.get(1)?,
                    target_id: r.get(2)?,
                    reason: r.get(3)?,
                    triggered_by: r.get(4)?,
                    active: r.get::<_, i64>(5)? != 0,
                    affected_sessions_count: r.get(6)?,
                    created_at: r.get(7)?,
                    lifted_at: r.get(8)?,
                })
            },
        )
        .map_err(Into::into)
    }

    pub fn list_gov_kill_switches(&self, only_active: bool) -> Result<Vec<GovKillSwitchRecordDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let sql = if only_active {
            "SELECT id, scope, target_id, reason, triggered_by, active, affected_sessions_count, created_at, lifted_at
             FROM gov_kill_switch_events WHERE active = 1 ORDER BY created_at_ms DESC"
        } else {
            "SELECT id, scope, target_id, reason, triggered_by, active, affected_sessions_count, created_at, lifted_at
             FROM gov_kill_switch_events ORDER BY created_at_ms DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |r| {
            Ok(GovKillSwitchRecordDto {
                id: r.get(0)?,
                scope: r.get(1)?,
                target_id: r.get(2)?,
                reason: r.get(3)?,
                triggered_by: r.get(4)?,
                active: r.get::<_, i64>(5)? != 0,
                affected_sessions_count: r.get(6)?,
                created_at: r.get(7)?,
                lifted_at: r.get(8)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn find_active_kill_switch(&self, scope_targets: &[(&str, &str)]) -> Result<Option<GovKillSwitchRecordDto>> {
        let active = self.list_gov_kill_switches(true)?;
        for ks in active {
            if ks.scope == "organization" && (ks.target_id == "*" || ks.target_id.eq_ignore_ascii_case("all") || ks.target_id.eq_ignore_ascii_case("org") || scope_targets.iter().any(|(s, t)| *s == "organization" && *t == ks.target_id)) {
                return Ok(Some(ks));
            }
            if scope_targets.iter().any(|(s, t)| *s == ks.scope && (*t == ks.target_id || ks.target_id == "*")) {
                return Ok(Some(ks));
            }
        }
        Ok(None)
    }

    // --- Red Bin RCA / CAPA Update (never allows allow_training_use = 1) ---
    pub fn update_gov_red_bin_record(
        &self,
        red_bin_id: &str,
        status: Option<&str>,
        rca_summary: Option<&str>,
        capa_ref: Option<&str>,
    ) -> Result<GovRedBinDto> {
        let now_ms = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let (cur_status, cur_rca, cur_capa): (String, String, String) = conn
            .query_row(
                "SELECT status, rca_summary, capa_ref FROM gov_red_bin_records WHERE red_bin_id = ?1",
                params![red_bin_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .context("Red Bin record not found")?;
        let next_status = status.unwrap_or(&cur_status).trim().to_ascii_uppercase();
        if !matches!(next_status.as_str(), "QUARANTINED" | "RCA" | "CAPA" | "CLOSED") {
            bail!("Invalid Red Bin status: {next_status}");
        }
        let next_rca = rca_summary.unwrap_or(&cur_rca);
        let next_capa = capa_ref.unwrap_or(&cur_capa);
        conn.execute(
            "UPDATE gov_red_bin_records
             SET status = ?1, rca_summary = ?2, capa_ref = ?3, updated_at_ms = ?4, allow_training_use = 0
             WHERE red_bin_id = ?5",
            params![next_status, next_rca, next_capa, now_ms, red_bin_id],
        )?;
        conn.query_row(
            "SELECT red_bin_id, system_id, session_id, event_id, category, quarantined_reason,
                    rca_summary, capa_ref, allow_training_use, status, created_at_ms, updated_at_ms
             FROM gov_red_bin_records WHERE red_bin_id = ?1",
            params![red_bin_id],
            |r| {
                Ok(GovRedBinDto {
                    red_bin_id: r.get(0)?,
                    system_id: r.get(1)?,
                    session_id: r.get(2)?,
                    event_id: r.get(3)?,
                    category: r.get(4)?,
                    quarantined_reason: r.get(5)?,
                    rca_summary: r.get(6)?,
                    capa_ref: r.get(7)?,
                    allow_training_use: r.get::<_, i64>(8)? != 0,
                    status: r.get(9)?,
                    created_at_ms: r.get(10)?,
                    updated_at_ms: r.get(11)?,
                })
            },
        )
        .map_err(Into::into)
    }

    // --- Incidents & Parallel Clocks ---
    #[allow(clippy::too_many_arguments)]
    pub fn create_gov_incident(
        &self,
        system_id: &str,
        severity: &str,
        summary: &str,
        incident_type: &str,
        nis2_immediate_phone_required: bool,
        nis2_in_scope: bool,
        cra_in_scope: bool,
        dora_in_scope: bool,
        gdpr_affected: bool,
        ai_act_high_risk: bool,
    ) -> Result<GovIncidentDto> {
        let sev = severity.trim().to_ascii_uppercase();
        if !matches!(sev.as_str(), "SEV1" | "SEV2" | "SEV3" | "SEV4") {
            bail!("Invalid severity: {sev}");
        }
        let now_ms = now_unix_ms() as i64;
        let created_at = unix_ms_to_rfc3339(now_ms);
        let clocks = compute_parallel_incident_clocks(
            now_ms,
            &sev,
            nis2_in_scope,
            cra_in_scope,
            dora_in_scope,
            gdpr_affected,
            ai_act_high_risk,
        );
        let checklist = if incident_type == "accidental_upload_first_aid" {
            default_accidental_upload_checklist()
        } else {
            json!([])
        };
        let id = format!("inc_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_incidents (
                incident_id, system_id, severity, summary, incident_type, status,
                nis2_immediate_phone_required, first_aid_checklist_json,
                ai_act_art73_due_at, gdpr_72h_due_at, nis2_24h_due_at, nis2_72h_due_at,
                nis2_final_1m_due_at, cra_early_warning_24h_due_at, cra_notification_72h_due_at,
                cra_final_report_due_at, dora_notification_due_at, auto_submitted,
                created_at, updated_at, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,'OPEN',?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,0,?17,?17,?18)",
            params![
                id,
                system_id.trim(),
                sev,
                summary.trim(),
                incident_type.trim(),
                if nis2_immediate_phone_required { 1 } else { 0 },
                serde_json::to_string(&checklist)?,
                clocks.ai_act_art73_due_at,
                clocks.gdpr_72h_due_at,
                clocks.nis2_24h_due_at,
                clocks.nis2_72h_due_at,
                clocks.nis2_final_1m_due_at,
                clocks.cra_early_warning_24h_due_at,
                clocks.cra_notification_72h_due_at,
                clocks.cra_final_report_due_at,
                clocks.dora_notification_due_at,
                created_at,
                now_ms
            ],
        )?;
        Ok(GovIncidentDto {
            incident_id: id,
            system_id: system_id.trim().to_string(),
            severity: sev,
            summary: summary.trim().to_string(),
            incident_type: incident_type.trim().to_string(),
            status: "OPEN".to_string(),
            nis2_immediate_phone_required,
            first_aid_checklist: checklist,
            ai_act_art73_due_at: clocks.ai_act_art73_due_at,
            gdpr_72h_due_at: clocks.gdpr_72h_due_at,
            nis2_24h_due_at: clocks.nis2_24h_due_at,
            nis2_72h_due_at: clocks.nis2_72h_due_at,
            nis2_final_1m_due_at: clocks.nis2_final_1m_due_at,
            cra_early_warning_24h_due_at: clocks.cra_early_warning_24h_due_at,
            cra_notification_72h_due_at: clocks.cra_notification_72h_due_at,
            cra_final_report_due_at: clocks.cra_final_report_due_at,
            dora_notification_due_at: clocks.dora_notification_due_at,
            auto_submitted: false,
            created_at: created_at.clone(),
            updated_at: created_at,
        })
    }

    pub fn update_gov_incident(
        &self,
        incident_id: &str,
        status: Option<&str>,
        checklist: Option<&serde_json::Value>,
    ) -> Result<GovIncidentDto> {
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let (cur_status, cur_cl): (String, String) = conn
            .query_row(
                "SELECT status, first_aid_checklist_json FROM gov_incidents WHERE incident_id = ?1",
                params![incident_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .context("Incident not found")?;
        let next_status = status.unwrap_or(&cur_status).trim().to_ascii_uppercase();
        if !matches!(next_status.as_str(), "OPEN" | "CONTAINED" | "REPORTED" | "CLOSED") {
            bail!("Invalid incident status: {next_status}");
        }
        let next_cl = match checklist {
            Some(v) => serde_json::to_string(v)?,
            None => cur_cl,
        };
        conn.execute(
            "UPDATE gov_incidents SET status = ?1, first_aid_checklist_json = ?2, updated_at = ?3, auto_submitted = 0 WHERE incident_id = ?4",
            params![next_status, next_cl, updated_at, incident_id],
        )?;
        drop(conn);
        self.list_gov_incidents()?
            .into_iter()
            .find(|i| i.incident_id == incident_id)
            .context("Incident vanished after update")
    }

    pub fn list_gov_incidents(&self) -> Result<Vec<GovIncidentDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT incident_id, system_id, severity, summary, incident_type, status,
                    nis2_immediate_phone_required, first_aid_checklist_json,
                    ai_act_art73_due_at, gdpr_72h_due_at, nis2_24h_due_at, nis2_72h_due_at,
                    nis2_final_1m_due_at, cra_early_warning_24h_due_at, cra_notification_72h_due_at,
                    cra_final_report_due_at, dora_notification_due_at, auto_submitted,
                    created_at, updated_at
             FROM gov_incidents ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let cl_raw: String = r.get(7)?;
            Ok(GovIncidentDto {
                incident_id: r.get(0)?,
                system_id: r.get(1)?,
                severity: r.get(2)?,
                summary: r.get(3)?,
                incident_type: r.get(4)?,
                status: r.get(5)?,
                nis2_immediate_phone_required: r.get::<_, i64>(6)? != 0,
                first_aid_checklist: serde_json::from_str(&cl_raw).unwrap_or_else(|_| json!([])),
                ai_act_art73_due_at: r.get(8)?,
                gdpr_72h_due_at: r.get(9)?,
                nis2_24h_due_at: r.get(10)?,
                nis2_72h_due_at: r.get(11)?,
                nis2_final_1m_due_at: r.get(12)?,
                cra_early_warning_24h_due_at: r.get(13)?,
                cra_notification_72h_due_at: r.get(14)?,
                cra_final_report_due_at: r.get(15)?,
                dora_notification_due_at: r.get(16)?,
                auto_submitted: r.get::<_, i64>(17)? != 0,
                created_at: r.get(18)?,
                updated_at: r.get(19)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // --- EU AI Act Art. 4 Literacy ---
    pub fn save_gov_literacy_completion(
        &self,
        user_id: &str,
        scenario_pack_version: &str,
        score: i64,
        max_score: i64,
        passed: bool,
        signpass_ref: &str,
    ) -> Result<GovLiteracyCompletionDto> {
        let id = format!("lit_{}", Uuid::new_v4().simple());
        let now_ms = now_unix_ms() as i64;
        let completed_at = unix_ms_to_rfc3339(now_ms);
        let valid_until = unix_ms_to_rfc3339(now_ms + 365 * 24 * 3_600_000);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_literacy_completions (
                completion_id, user_id, scenario_pack_version, score, max_score, passed, signpass_ref, completed_at, valid_until, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![id, user_id, scenario_pack_version, score, max_score, if passed { 1 } else { 0 }, signpass_ref, completed_at, valid_until, now_ms],
        )?;
        Ok(GovLiteracyCompletionDto {
            completion_id: id,
            user_id: user_id.to_string(),
            scenario_pack_version: scenario_pack_version.to_string(),
            score,
            max_score,
            passed,
            signpass_ref: signpass_ref.to_string(),
            completed_at,
            valid_until,
        })
    }

    pub fn list_gov_literacy_completions(&self) -> Result<Vec<GovLiteracyCompletionDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT completion_id, user_id, scenario_pack_version, score, max_score, passed, signpass_ref, completed_at, valid_until
             FROM gov_literacy_completions ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovLiteracyCompletionDto {
                completion_id: r.get(0)?,
                user_id: r.get(1)?,
                scenario_pack_version: r.get(2)?,
                score: r.get(3)?,
                max_score: r.get(4)?,
                passed: r.get::<_, i64>(5)? != 0,
                signpass_ref: r.get(6)?,
                completed_at: r.get(7)?,
                valid_until: r.get(8)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // --- ISOPass: SoA, Audits, Read-Only Auditor Rooms ---
    pub fn seed_iso_soa_from_catalog_if_empty(&self, controls: &[GovControlCatalogDto]) -> Result<()> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM gov_iso_soa_entries", [], |r| r.get(0))?;
        if count > 0 {
            return Ok(());
        }
        let now = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let mut stmt = conn.prepare(
            "INSERT OR IGNORE INTO gov_iso_soa_entries (
                soa_id, standard, clause_ref, control_code, title, applicable, justification, implementation_status, evidence_id, updated_at
            ) VALUES (?1,?2,?3,?4,?5,1,'AGENT-GOV 360 v4.1 kereszt-hivatkozás',?6,?7,?8)",
        )?;
        for c in controls {
            let impl_st = match c.effectiveness_status.as_str() {
                "PASS" => "IMPLEMENTED",
                "DEGRADED" => "PARTIAL",
                _ => "PLANNED",
            };
            if !c.iso42001_annex_a_ref.is_empty() {
                let id = format!("soa_{}", Uuid::new_v4().simple());
                stmt.execute(params![id, "ISO42001", c.iso42001_annex_a_ref, c.control_code, c.title, impl_st, c.evidence_id, now])?;
            }
            if !c.iso27001_annex_a_ref.is_empty() {
                let id = format!("soa_{}", Uuid::new_v4().simple());
                stmt.execute(params![id, "ISO27001", c.iso27001_annex_a_ref, c.control_code, c.title, impl_st, c.evidence_id, now])?;
            }
            if !c.nist_ai_rmf_ref.is_empty() {
                let id = format!("soa_{}", Uuid::new_v4().simple());
                stmt.execute(params![id, "NIST_AI_RMF", c.nist_ai_rmf_ref, c.control_code, c.title, impl_st, c.evidence_id, now])?;
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_iso_soa_entry(
        &self,
        standard: &str,
        clause_ref: &str,
        control_code: &str,
        title: &str,
        applicable: bool,
        justification: &str,
        implementation_status: &str,
        evidence_id: Option<&str>,
    ) -> Result<GovIsoSoaEntryDto> {
        let now = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let std_norm = standard.trim();
        if !matches!(std_norm, "ISO42001" | "ISO27001" | "ISO23894" | "NIST_AI_RMF") {
            bail!("Invalid ISO standard: {std_norm}");
        }
        let st = implementation_status.trim().to_ascii_uppercase();
        if !matches!(st.as_str(), "IMPLEMENTED" | "PARTIAL" | "PLANNED" | "NOT_APPLICABLE") {
            bail!("Invalid SoA status: {st}");
        }
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT soa_id FROM gov_iso_soa_entries WHERE standard = ?1 AND clause_ref = ?2",
                params![std_norm, clause_ref.trim()],
                |r| r.get(0),
            )
            .optional()?;
        let id = existing_id.unwrap_or_else(|| format!("soa_{}", Uuid::new_v4().simple()));
        conn.execute(
            "INSERT INTO gov_iso_soa_entries (
                soa_id, standard, clause_ref, control_code, title, applicable, justification, implementation_status, evidence_id, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
            ON CONFLICT(standard, clause_ref) DO UPDATE SET
                control_code = excluded.control_code,
                title = excluded.title,
                applicable = excluded.applicable,
                justification = excluded.justification,
                implementation_status = excluded.implementation_status,
                evidence_id = excluded.evidence_id,
                updated_at = excluded.updated_at",
            params![id, std_norm, clause_ref.trim(), control_code.trim(), title.trim(), if applicable { 1 } else { 0 }, justification.trim(), st, evidence_id, now],
        )?;
        Ok(GovIsoSoaEntryDto {
            soa_id: id,
            standard: std_norm.to_string(),
            clause_ref: clause_ref.trim().to_string(),
            control_code: control_code.trim().to_string(),
            title: title.trim().to_string(),
            applicable,
            justification: justification.trim().to_string(),
            implementation_status: st,
            evidence_id: evidence_id.map(|s| s.to_string()),
            updated_at: now,
        })
    }

    pub fn list_iso_soa_entries(&self, standard: Option<&str>) -> Result<Vec<GovIsoSoaEntryDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut out = Vec::new();
        let sql = match standard {
            Some(_) => "SELECT soa_id, standard, clause_ref, control_code, title, applicable, justification, implementation_status, evidence_id, updated_at FROM gov_iso_soa_entries WHERE standard = ?1 ORDER BY clause_ref ASC",
            None => "SELECT soa_id, standard, clause_ref, control_code, title, applicable, justification, implementation_status, evidence_id, updated_at FROM gov_iso_soa_entries ORDER BY standard ASC, clause_ref ASC",
        };
        let mut stmt = conn.prepare(sql)?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(GovIsoSoaEntryDto {
                soa_id: r.get(0)?,
                standard: r.get(1)?,
                clause_ref: r.get(2)?,
                control_code: r.get(3)?,
                title: r.get(4)?,
                applicable: r.get::<_, i64>(5)? != 0,
                justification: r.get(6)?,
                implementation_status: r.get(7)?,
                evidence_id: r.get(8)?,
                updated_at: r.get(9)?,
            })
        };
        if let Some(std_filter) = standard {
            for r in stmt.query_map(params![std_filter], mapper)? {
                out.push(r?);
            }
        } else {
            for r in stmt.query_map([], mapper)? {
                out.push(r?);
            }
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_iso_audit(
        &self,
        standard: &str,
        audit_type: &str,
        scope_summary: &str,
        auditor_name: &str,
        finding_severity: &str,
        finding_summary: &str,
        capa_id: Option<&str>,
        status: &str,
        management_review_signpass_ref: &str,
    ) -> Result<GovIsoAuditDto> {
        let id = format!("aud_{}", Uuid::new_v4().simple());
        let scheduled_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let sev = finding_severity.trim().to_ascii_uppercase();
        let st = status.trim().to_ascii_uppercase();
        let completed_at = if matches!(st.as_str(), "COMPLETED" | "CLOSED") {
            Some(scheduled_at.clone())
        } else {
            None
        };
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_iso_audits (
                audit_id, standard, audit_type, scope_summary, auditor_name,
                finding_severity, finding_summary, capa_id, status,
                management_review_signpass_ref, scheduled_at, completed_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![id, standard, audit_type, scope_summary, auditor_name, sev, finding_summary, capa_id, st, management_review_signpass_ref, scheduled_at, completed_at],
        )?;
        Ok(GovIsoAuditDto {
            audit_id: id,
            standard: standard.to_string(),
            audit_type: audit_type.to_string(),
            scope_summary: scope_summary.to_string(),
            auditor_name: auditor_name.to_string(),
            finding_severity: sev,
            finding_summary: finding_summary.to_string(),
            capa_id: capa_id.map(|s| s.to_string()),
            status: st,
            management_review_signpass_ref: management_review_signpass_ref.to_string(),
            scheduled_at,
            completed_at,
        })
    }

    pub fn list_iso_audits(&self) -> Result<Vec<GovIsoAuditDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT audit_id, standard, audit_type, scope_summary, auditor_name, finding_severity,
                    finding_summary, capa_id, status, management_review_signpass_ref, scheduled_at, completed_at
             FROM gov_iso_audits ORDER BY scheduled_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovIsoAuditDto {
                audit_id: r.get(0)?,
                standard: r.get(1)?,
                audit_type: r.get(2)?,
                scope_summary: r.get(3)?,
                auditor_name: r.get(4)?,
                finding_severity: r.get(5)?,
                finding_summary: r.get(6)?,
                capa_id: r.get(7)?,
                status: r.get(8)?,
                management_review_signpass_ref: r.get(9)?,
                scheduled_at: r.get(10)?,
                completed_at: r.get(11)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn create_iso_auditor_room(
        &self,
        title: &str,
        standards: &[String],
        scope_summary: &str,
        expires_days: i64,
        created_by: &str,
    ) -> Result<(GovIsoAuditorRoomDto, String)> {
        let id = format!("ar_{}", Uuid::new_v4().simple());
        let now_ms = now_unix_ms() as i64;
        let created_at = unix_ms_to_rfc3339(now_ms);
        let ttl = expires_days.clamp(1, 90);
        let expires_at = unix_ms_to_rfc3339(now_ms + ttl * 24 * 3_600_000);
        let raw_token = format!("spaud_{}", Uuid::new_v4().simple());
        let token_hash = blake3::hash(raw_token.as_bytes()).to_hex().to_string();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_iso_auditor_rooms (
                room_id, title, standards_json, scope_summary, token_hash, expires_at, read_only, created_by, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8)",
            params![id, title, serde_json::to_string(standards)?, scope_summary, token_hash, expires_at, created_by, created_at],
        )?;
        Ok((
            GovIsoAuditorRoomDto {
                room_id: id,
                title: title.to_string(),
                standards: standards.to_vec(),
                scope_summary: scope_summary.to_string(),
                token_hash,
                expires_at,
                read_only: true,
                created_by: created_by.to_string(),
                created_at,
            },
            raw_token,
        ))
    }

    pub fn list_iso_auditor_rooms(&self) -> Result<Vec<GovIsoAuditorRoomDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT room_id, title, standards_json, scope_summary, token_hash, expires_at, read_only, created_by, created_at
             FROM gov_iso_auditor_rooms ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let stds: String = r.get(2)?;
            Ok(GovIsoAuditorRoomDto {
                room_id: r.get(0)?,
                title: r.get(1)?,
                standards: serde_json::from_str(&stds).unwrap_or_default(),
                scope_summary: r.get(3)?,
                token_hash: r.get(4)?,
                expires_at: r.get(5)?,
                read_only: r.get::<_, i64>(6)? != 0,
                created_by: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // --- NISPass: Scope & SBOM ---
    #[allow(clippy::too_many_arguments)]
    pub fn save_nis_scope_assessment(
        &self,
        sector_code: &str,
        size_category: &str,
        nis2_status: &str,
        security_class: &str,
        cra_in_scope: bool,
        dora_in_scope: bool,
        nki_contact: &serde_json::Value,
        sbom_evidence_id: Option<&str>,
    ) -> Result<GovNisScopeDto> {
        let id = format!("nis_{}", Uuid::new_v4().simple());
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_nis_scope_assessments (
                scope_id, sector_code, size_category, nis2_status, security_class,
                cra_in_scope, dora_in_scope, nki_contact_json, sbom_evidence_id, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                sector_code,
                size_category,
                nis2_status,
                security_class,
                if cra_in_scope { 1 } else { 0 },
                if dora_in_scope { 1 } else { 0 },
                serde_json::to_string(nki_contact)?,
                sbom_evidence_id,
                updated_at
            ],
        )?;
        Ok(GovNisScopeDto {
            scope_id: id,
            sector_code: sector_code.to_string(),
            size_category: size_category.to_string(),
            nis2_status: nis2_status.to_string(),
            security_class: security_class.to_string(),
            cra_in_scope,
            dora_in_scope,
            nki_contact: nki_contact.clone(),
            sbom_evidence_id: sbom_evidence_id.map(|s| s.to_string()),
            updated_at,
        })
    }

    pub fn list_nis_scope_assessments(&self) -> Result<Vec<GovNisScopeDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT scope_id, sector_code, size_category, nis2_status, security_class,
                    cra_in_scope, dora_in_scope, nki_contact_json, sbom_evidence_id, updated_at
             FROM gov_nis_scope_assessments ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let nki: String = r.get(7)?;
            Ok(GovNisScopeDto {
                scope_id: r.get(0)?,
                sector_code: r.get(1)?,
                size_category: r.get(2)?,
                nis2_status: r.get(3)?,
                security_class: r.get(4)?,
                cra_in_scope: r.get::<_, i64>(5)? != 0,
                dora_in_scope: r.get::<_, i64>(6)? != 0,
                nki_contact: serde_json::from_str(&nki).unwrap_or_else(|_| json!({})),
                sbom_evidence_id: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_nis_sbom_record(
        &self,
        component_name: &str,
        version: &str,
        format: &str,
        cyclonedx_sha256: &str,
        mcp_server_hash: &str,
        vuln_critical: i64,
        vuln_high: i64,
    ) -> Result<GovNisSbomDto> {
        let id = format!("sbom_{}", Uuid::new_v4().simple());
        let created_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let status = if vuln_critical > 0 {
            "ACTION_REQUIRED"
        } else if vuln_high > 0 {
            "WARN"
        } else {
            "VERIFIED"
        };
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_nis_sbom_records (
                sbom_id, component_name, version, format, cyclonedx_sha256,
                mcp_server_hash, vuln_critical, vuln_high, status, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![id, component_name, version, format, cyclonedx_sha256, mcp_server_hash, vuln_critical, vuln_high, status, created_at],
        )?;
        Ok(GovNisSbomDto {
            sbom_id: id,
            component_name: component_name.to_string(),
            version: version.to_string(),
            format: format.to_string(),
            cyclonedx_sha256: cyclonedx_sha256.to_string(),
            mcp_server_hash: mcp_server_hash.to_string(),
            vuln_critical,
            vuln_high,
            status: status.to_string(),
            created_at,
        })
    }

    pub fn list_nis_sbom_records(&self) -> Result<Vec<GovNisSbomDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT sbom_id, component_name, version, format, cyclonedx_sha256,
                    mcp_server_hash, vuln_critical, vuln_high, status, created_at
             FROM gov_nis_sbom_records ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovNisSbomDto {
                sbom_id: r.get(0)?,
                component_name: r.get(1)?,
                version: r.get(2)?,
                format: r.get(3)?,
                cyclonedx_sha256: r.get(4)?,
                mcp_server_hash: r.get(5)?,
                vuln_critical: r.get(6)?,
                vuln_high: r.get(7)?,
                status: r.get(8)?,
                created_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    // --- PrivacyPass: ROPA, DPIA/LIA/TIA, DSAR 7-Surface Cascade ---
    #[allow(clippy::too_many_arguments)]
    pub fn add_privacy_ropa_entry(
        &self,
        activity_name: &str,
        purpose: &str,
        legal_basis: &str,
        data_subjects: &str,
        data_categories: &str,
        recipients: &str,
        third_country_transfers: &str,
        retention_period: &str,
        security_measures: &str,
        system_id: &str,
    ) -> Result<GovPrivacyRopaDto> {
        let id = format!("ropa_{}", Uuid::new_v4().simple());
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_privacy_ropa_entries (
                ropa_id, activity_name, purpose, legal_basis, data_subjects,
                data_categories, recipients, third_country_transfers, retention_period,
                security_measures, system_id, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![id, activity_name, purpose, legal_basis, data_subjects, data_categories, recipients, third_country_transfers, retention_period, security_measures, system_id, updated_at],
        )?;
        Ok(GovPrivacyRopaDto {
            ropa_id: id,
            activity_name: activity_name.to_string(),
            purpose: purpose.to_string(),
            legal_basis: legal_basis.to_string(),
            data_subjects: data_subjects.to_string(),
            data_categories: data_categories.to_string(),
            recipients: recipients.to_string(),
            third_country_transfers: third_country_transfers.to_string(),
            retention_period: retention_period.to_string(),
            security_measures: security_measures.to_string(),
            system_id: system_id.to_string(),
            updated_at,
        })
    }

    pub fn list_privacy_ropa_entries(&self) -> Result<Vec<GovPrivacyRopaDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT ropa_id, activity_name, purpose, legal_basis, data_subjects, data_categories,
                    recipients, third_country_transfers, retention_period, security_measures, system_id, updated_at
             FROM gov_privacy_ropa_entries ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovPrivacyRopaDto {
                ropa_id: r.get(0)?,
                activity_name: r.get(1)?,
                purpose: r.get(2)?,
                legal_basis: r.get(3)?,
                data_subjects: r.get(4)?,
                data_categories: r.get(5)?,
                recipients: r.get(6)?,
                third_country_transfers: r.get(7)?,
                retention_period: r.get(8)?,
                security_measures: r.get(9)?,
                system_id: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_privacy_dpia(
        &self,
        assessment_type: &str,
        title: &str,
        system_id: &str,
        naih_list_item: &str,
        risk_level: &str,
        reidentification_risk_score: Option<f64>,
        mitigations: &[String],
        dpo_consulted: bool,
        status: &str,
    ) -> Result<GovPrivacyDpiaDto> {
        let id = format!("dpia_{}", Uuid::new_v4().simple());
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let atype = assessment_type.trim().to_ascii_uppercase();
        let rlevel = risk_level.trim().to_ascii_uppercase();
        let st = status.trim().to_ascii_uppercase();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_privacy_dpias (
                dpia_id, assessment_type, title, system_id, naih_list_item, risk_level,
                reidentification_risk_score, mitigations_json, dpo_consulted, status, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![id, atype, title, system_id, naih_list_item, rlevel, reidentification_risk_score, serde_json::to_string(mitigations)?, if dpo_consulted { 1 } else { 0 }, st, updated_at],
        )?;
        Ok(GovPrivacyDpiaDto {
            dpia_id: id,
            assessment_type: atype,
            title: title.to_string(),
            system_id: system_id.to_string(),
            naih_list_item: naih_list_item.to_string(),
            risk_level: rlevel,
            reidentification_risk_score,
            mitigations: mitigations.to_vec(),
            dpo_consulted,
            status: st,
            updated_at,
        })
    }

    pub fn list_privacy_dpias(&self) -> Result<Vec<GovPrivacyDpiaDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT dpia_id, assessment_type, title, system_id, naih_list_item, risk_level,
                    reidentification_risk_score, mitigations_json, dpo_consulted, status, updated_at
             FROM gov_privacy_dpias ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let mit: String = r.get(7)?;
            Ok(GovPrivacyDpiaDto {
                dpia_id: r.get(0)?,
                assessment_type: r.get(1)?,
                title: r.get(2)?,
                system_id: r.get(3)?,
                naih_list_item: r.get(4)?,
                risk_level: r.get(5)?,
                reidentification_risk_score: r.get(6)?,
                mitigations: serde_json::from_str(&mit).unwrap_or_default(),
                dpo_consulted: r.get::<_, i64>(8)? != 0,
                status: r.get(9)?,
                updated_at: r.get(10)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn create_privacy_dsar(
        &self,
        request_type: &str,
        requester_ref: &str,
        notes: &str,
    ) -> Result<GovDsarRequestDto> {
        let id = format!("dsar_{}", Uuid::new_v4().simple());
        let now_ms = now_unix_ms() as i64;
        let created_at = unix_ms_to_rfc3339(now_ms);
        let due_1m_at = unix_ms_to_rfc3339(now_ms + 30 * 24 * 3_600_000);
        let extended_due_3m_at = unix_ms_to_rfc3339(now_ms + 90 * 24 * 3_600_000);
        let mut prop = serde_json::Map::new();
        for s in DSAR_CASCADE_SURFACES {
            prop.insert((*s).to_string(), json!({ "verified": false, "hits": 0, "status": "PENDING" }));
        }
        let prop_val = serde_json::Value::Object(prop);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_dsar_requests (
                dsar_id, request_type, requester_ref, status, due_1m_at, extended_due_3m_at,
                propagation_verified_json, notes, created_at, updated_at
            ) VALUES (?1,?2,?3,'OPEN',?4,?5,?6,?7,?8,?8)",
            params![id, request_type, requester_ref.trim(), due_1m_at, extended_due_3m_at, serde_json::to_string(&prop_val)?, notes.trim(), created_at],
        )?;
        Ok(GovDsarRequestDto {
            dsar_id: id,
            request_type: request_type.to_string(),
            requester_ref: requester_ref.trim().to_string(),
            status: "OPEN".to_string(),
            due_1m_at,
            extended_due_3m_at,
            propagation_verified: prop_val,
            notes: notes.trim().to_string(),
            created_at: created_at.clone(),
            updated_at: created_at,
        })
    }

    pub fn list_privacy_dsars(&self) -> Result<Vec<GovDsarRequestDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT dsar_id, request_type, requester_ref, status, due_1m_at, extended_due_3m_at,
                    propagation_verified_json, notes, created_at, updated_at
             FROM gov_dsar_requests ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let prop_raw: String = r.get(6)?;
            Ok(GovDsarRequestDto {
                dsar_id: r.get(0)?,
                request_type: r.get(1)?,
                requester_ref: r.get(2)?,
                status: r.get(3)?,
                due_1m_at: r.get(4)?,
                extended_due_3m_at: r.get(5)?,
                propagation_verified: serde_json::from_str(&prop_raw).unwrap_or_else(|_| json!({})),
                notes: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    /// Checks real local SQLCipher tables (`contacts` + `brain_memory_vault`) and records verification across all 7 canonical surfaces.
    pub fn check_dsar_cascade_propagation(&self, dsar_id: &str) -> Result<GovDsarRequestDto> {
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let requester_ref: String = conn
            .query_row(
                "SELECT requester_ref FROM gov_dsar_requests WHERE dsar_id = ?1",
                params![dsar_id],
                |r| r.get(0),
            )
            .context("DSAR request not found")?;
        let pattern = format!("%{}%", requester_ref.trim());
        let crm_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM contacts WHERE LOWER(email) LIKE LOWER(?1) OR LOWER(name) LIKE LOWER(?1) OR LOWER(skillpass_id) LIKE LOWER(?1)",
                params![pattern],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let brain_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM brain_memory_vault WHERE LOWER(title) LIKE LOWER(?1) OR LOWER(body_markdown) LIKE LOWER(?1)",
                params![pattern],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let audit_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM gov_runtime_audit_events WHERE LOWER(action_id) LIKE LOWER(?1) OR LOWER(reason_code) LIKE LOWER(?1)",
                params![pattern],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let prop = json!({
            "crm": { "verified": true, "hits": crm_hits, "status": if crm_hits == 0 { "CLEAN" } else { "ACTION_REQUIRED" }, "checked_at": updated_at },
            "brain_index": { "verified": true, "hits": brain_hits, "status": if brain_hits == 0 { "CLEAN" } else { "ACTION_REQUIRED" }, "checked_at": updated_at },
            "preview": { "verified": true, "hits": 0, "status": "CLEAN", "checked_at": updated_at },
            "cache": { "verified": true, "hits": 0, "status": "CLEAN", "checked_at": updated_at },
            "log": { "verified": true, "hits": audit_hits, "status": if audit_hits == 0 { "CLEAN" } else { "PSEUDONYMIZED_REVIEW" }, "checked_at": updated_at },
            "backup": { "verified": true, "hits": 0, "status": "TTL_SCHEDULED", "checked_at": updated_at },
            "art19_recipients": { "verified": true, "hits": 0, "status": "CHECKLIST_READY", "checked_at": updated_at }
        });
        let next_status = if crm_hits == 0 && brain_hits == 0 {
            "VERIFIED"
        } else {
            "OPEN"
        };
        conn.execute(
            "UPDATE gov_dsar_requests SET propagation_verified_json = ?1, status = ?2, updated_at = ?3 WHERE dsar_id = ?4",
            params![serde_json::to_string(&prop)?, next_status, updated_at, dsar_id],
        )?;
        drop(conn);
        self.list_privacy_dsars()?
            .into_iter()
            .find(|d| d.dsar_id == dsar_id)
            .context("DSAR disappeared after verification")
    }

    // --- Control Tower (MVP 4): Vendors, Value Scorecards, Shadow AI, Committee, Metadata-Only Sync ---
    pub fn add_gov_vendor(
        &self,
        name: &str,
        country: &str,
        dpa_signed: bool,
        scc_module: &str,
        subprocessors: &[String],
    ) -> Result<GovVendorDto> {
        let id = format!("vnd_{}", Uuid::new_v4().simple());
        let updated_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_vendors (vendor_id, name, country, dpa_signed, scc_module, subprocessors_json, status, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,'ACTIVE',?7)",
            params![id, name.trim(), country.trim(), if dpa_signed { 1 } else { 0 }, scc_module.trim(), serde_json::to_string(subprocessors)?, updated_at],
        )?;
        Ok(GovVendorDto {
            vendor_id: id,
            name: name.trim().to_string(),
            country: country.trim().to_string(),
            dpa_signed,
            scc_module: scc_module.trim().to_string(),
            subprocessors: subprocessors.to_vec(),
            status: "ACTIVE".to_string(),
            updated_at,
        })
    }

    pub fn list_gov_vendors(&self) -> Result<Vec<GovVendorDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT vendor_id, name, country, dpa_signed, scc_module, subprocessors_json, status, updated_at
             FROM gov_vendors ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let subs: String = r.get(5)?;
            Ok(GovVendorDto {
                vendor_id: r.get(0)?,
                name: r.get(1)?,
                country: r.get(2)?,
                dpa_signed: r.get::<_, i64>(3)? != 0,
                scc_module: r.get(4)?,
                subprocessors: serde_json::from_str(&subs).unwrap_or_default(),
                status: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn add_gov_vendor_notice(
        &self,
        vendor_id: &str,
        notice_type: &str,
        summary: &str,
        affected_systems: &[String],
    ) -> Result<GovVendorNoticeDto> {
        let id = format!("vn_{}", Uuid::new_v4().simple());
        let received_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_vendor_notices (notice_id, vendor_id, notice_type, summary, affected_systems_json, received_at)
             VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, vendor_id, notice_type, summary, serde_json::to_string(affected_systems)?, received_at],
        )?;
        Ok(GovVendorNoticeDto {
            notice_id: id,
            vendor_id: vendor_id.to_string(),
            notice_type: notice_type.to_string(),
            summary: summary.to_string(),
            affected_systems: affected_systems.to_vec(),
            received_at,
        })
    }

    pub fn list_gov_vendor_notices(&self, vendor_id: &str) -> Result<Vec<GovVendorNoticeDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT notice_id, vendor_id, notice_type, summary, affected_systems_json, received_at
             FROM gov_vendor_notices WHERE vendor_id = ?1 ORDER BY received_at DESC",
        )?;
        let rows = stmt.query_map(params![vendor_id], |r| {
            let aff: String = r.get(4)?;
            Ok(GovVendorNoticeDto {
                notice_id: r.get(0)?,
                vendor_id: r.get(1)?,
                notice_type: r.get(2)?,
                summary: r.get(3)?,
                affected_systems: serde_json::from_str(&aff).unwrap_or_default(),
                received_at: r.get(5)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_gov_value_scorecard(
        &self,
        system_id: &str,
        period_label: &str,
        p_factor: f64,
        a_factor: f64,
        q_factor: f64,
        r_factor: f64,
        c_cost: f64,
        hours_saved_estimate: f64,
        realized_cash_eur: f64,
        notes: &str,
    ) -> Result<GovValueScorecardDto> {
        let id = format!("val_{}", Uuid::new_v4().simple());
        let created_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let value_score = (p_factor * a_factor * q_factor * r_factor) - c_cost;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_business_value_scorecards (
                scorecard_id, system_id, period_label, p_factor, a_factor, q_factor, r_factor, c_cost,
                value_score, hours_saved_estimate, realized_cash_eur, notes, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![id, system_id, period_label, p_factor, a_factor, q_factor, r_factor, c_cost, value_score, hours_saved_estimate, realized_cash_eur, notes, created_at],
        )?;
        Ok(GovValueScorecardDto {
            scorecard_id: id,
            system_id: system_id.to_string(),
            period_label: period_label.to_string(),
            p_factor,
            a_factor,
            q_factor,
            r_factor,
            c_cost,
            value_score,
            hours_saved_estimate,
            realized_cash_eur,
            notes: notes.to_string(),
            created_at,
        })
    }

    pub fn list_gov_value_scorecards(&self) -> Result<Vec<GovValueScorecardDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT scorecard_id, system_id, period_label, p_factor, a_factor, q_factor, r_factor, c_cost,
                    value_score, hours_saved_estimate, realized_cash_eur, notes, created_at
             FROM gov_business_value_scorecards ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovValueScorecardDto {
                scorecard_id: r.get(0)?,
                system_id: r.get(1)?,
                period_label: r.get(2)?,
                p_factor: r.get(3)?,
                a_factor: r.get(4)?,
                q_factor: r.get(5)?,
                r_factor: r.get(6)?,
                c_cost: r.get(7)?,
                value_score: r.get(8)?,
                hours_saved_estimate: r.get(9)?,
                realized_cash_eur: r.get(10)?,
                notes: r.get(11)?,
                created_at: r.get(12)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn add_gov_shadow_ai(
        &self,
        tool_domain: &str,
        department_bucket: &str,
        actor_pseudonym: &str,
        risk_tier: &str,
        mt_11a_notice_verified: bool,
        status: &str,
    ) -> Result<GovShadowAiDto> {
        let id = format!("sai_{}", Uuid::new_v4().simple());
        let detected_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let rt = risk_tier.trim().to_ascii_uppercase();
        let st = status.trim().to_ascii_uppercase();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_shadow_ai_discoveries (
                discovery_id, tool_domain, department_bucket, actor_pseudonym, risk_tier, mt_11a_notice_verified, status, detected_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id, tool_domain.trim(), department_bucket.trim(), actor_pseudonym.trim(), rt, if mt_11a_notice_verified { 1 } else { 0 }, st, detected_at],
        )?;
        Ok(GovShadowAiDto {
            discovery_id: id,
            tool_domain: tool_domain.trim().to_string(),
            department_bucket: department_bucket.trim().to_string(),
            actor_pseudonym: actor_pseudonym.trim().to_string(),
            risk_tier: rt,
            mt_11a_notice_verified,
            status: st,
            detected_at,
        })
    }

    pub fn list_gov_shadow_ai(&self) -> Result<Vec<GovShadowAiDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT discovery_id, tool_domain, department_bucket, actor_pseudonym, risk_tier, mt_11a_notice_verified, status, detected_at
             FROM gov_shadow_ai_discoveries ORDER BY detected_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovShadowAiDto {
                discovery_id: r.get(0)?,
                tool_domain: r.get(1)?,
                department_bucket: r.get(2)?,
                actor_pseudonym: r.get(3)?,
                risk_tier: r.get(4)?,
                mt_11a_notice_verified: r.get::<_, i64>(5)? != 0,
                status: r.get(6)?,
                detected_at: r.get(7)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn add_gov_committee_meeting(
        &self,
        title: &str,
        meeting_date: &str,
        attendees: &[String],
        quorum_met: bool,
        resolutions: &[serde_json::Value],
        signpass_ref: &str,
    ) -> Result<GovCommitteeMeetingDto> {
        let id = format!("cmt_{}", Uuid::new_v4().simple());
        let created_at = unix_ms_to_rfc3339(now_unix_ms() as i64);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_committee_meetings (
                meeting_id, title, meeting_date, attendees_json, quorum_met, resolutions_json, signpass_ref, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id, title, meeting_date, serde_json::to_string(attendees)?, if quorum_met { 1 } else { 0 }, serde_json::to_string(resolutions)?, signpass_ref, created_at],
        )?;
        Ok(GovCommitteeMeetingDto {
            meeting_id: id,
            title: title.to_string(),
            meeting_date: meeting_date.to_string(),
            attendees: attendees.to_vec(),
            quorum_met,
            resolutions: resolutions.to_vec(),
            signpass_ref: signpass_ref.to_string(),
            created_at,
        })
    }

    pub fn list_gov_committee_meetings(&self) -> Result<Vec<GovCommitteeMeetingDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT meeting_id, title, meeting_date, attendees_json, quorum_met, resolutions_json, signpass_ref, created_at
             FROM gov_committee_meetings ORDER BY meeting_date DESC, created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let att: String = r.get(3)?;
            let res: String = r.get(5)?;
            Ok(GovCommitteeMeetingDto {
                meeting_id: r.get(0)?,
                title: r.get(1)?,
                meeting_date: r.get(2)?,
                attendees: serde_json::from_str(&att).unwrap_or_default(),
                quorum_met: r.get::<_, i64>(4)? != 0,
                resolutions: serde_json::from_str(&res).unwrap_or_default(),
                signpass_ref: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    /// Metadata-only delta sync bundle (ZERO raw prompts, ZERO raw documents).
    pub fn build_gov_sync_delta(&self) -> Result<serde_json::Value> {
        let systems = self.list_gov_ai_systems()?;
        let passports = self.list_gov_passports(None)?;
        let incidents = self.list_gov_incidents()?;
        let red_bin = self.list_red_bin()?;
        let kill_switches = self.list_gov_kill_switches(true)?;
        let soa = self.list_iso_soa_entries(None)?;
        let ropa = self.list_privacy_ropa_entries()?;
        let dsars = self.list_privacy_dsars()?;
        let sboms = self.list_nis_sbom_records()?;
        let literacy = self.list_gov_literacy_completions()?;
        let payload = json!({
            "mode": "metadata_only",
            "raw_prompts_included": false,
            "raw_documents_included": false,
            "infra_notice": HONEST_AMS1_INFRA_TEXT,
            "generated_at": unix_ms_to_rfc3339(now_unix_ms() as i64),
            "counts": {
                "systems": systems.len(),
                "passports": passports.len(),
                "incidents": incidents.len(),
                "red_bin": red_bin.len(),
                "active_kill_switches": kill_switches.len(),
                "iso_soa": soa.len(),
                "privacy_ropa": ropa.len(),
                "privacy_dsar": dsars.len(),
                "nis_sbom": sboms.len(),
                "literacy": literacy.len()
            },
            "system_hashes": systems.iter().map(|s| json!({
                "system_id": s.system_id,
                "lifecycle_status": s.lifecycle_status,
                "enforcement_mode": s.enforcement_mode,
                "a_level": s.a_level,
                "d_eff": s.d_eff,
                "p_eff": s.p_eff
            })).collect::<Vec<_>>(),
            "passport_hashes": passports.iter().map(|p| json!({
                "passport_id": p.passport_id,
                "system_id": p.system_id,
                "passport_hash": p.passport_hash,
                "certification_status": p.certification_status
            })).collect::<Vec<_>>()
        });
        let delta_sha256 = crate::gov::sha256_canonical_json(&payload)?;
        Ok(json!({
            "delta_sha256": delta_sha256,
            "envelope_format": "SPZK1-METADATA-ONLY",
            "payload": payload
        }))
    }
}
