//! Native SQLCipher persistence for SkillPass Compliance & Governance Suite (`gov_core`, v2.49.0).
//!
//! Coexists additively beside `ecc.rs` on the single `VaultManager` SQLCipher connection.
//! Enforces canonical AGENT-GOV 360 v4.1 invariants at the database layer:
//! - `R0` = Elhanyagolható (never "prohibited")
//! - `A5` and `ai_act_category = 'prohibited'` dual HARD STOP CHECK constraints
//! - `RACI` partial unique index (exactly 1 human `A`, AI prohibited, `maker != approver` on R3/R4/C3/C4)
//! - Immutable `gov_agent_passports` (`BEFORE UPDATE` / `BEFORE DELETE` triggers when non-DRAFT)
//! - `gov_red_bin_records` `CHECK (allow_training_use = 0)`
//! - `gov_tags` upward propagation (`rdpa:D*`, `rdpa:P*`, `ip:*`, `sector:*` ONLY) + cycle check
//! - `gov_decision_logs` immutable once locked after gate decision (clone to create new version)
//! - `C-250/25` (*Like Company v. Google*) strictly `PENDING_RULING` (never `JOG`)

use std::collections::{BTreeMap, HashSet};

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{VaultManager, now_unix_ms};

const SEED_CONTROLS_JSON: &str = include_str!("gov_seed/seed-controls-72.json");
const SEED_TAGS_JSON: &str = include_str!("gov_seed/seed-gov-tags.json");

pub fn sha256_canonical_json(value: &serde_json::Value) -> Result<String> {
    let canonical = canonicalize_json_value(value);
    let encoded = serde_json::to_vec(&canonical).context("Failed to serialize canonical JSON")?;
    let mut hasher = Sha256::new();
    hasher.update(&encoded);
    Ok(hex::encode(hasher.finalize()))
}

fn canonicalize_json_value(v: &serde_json::Value) -> serde_json::Value {
    match v {
        serde_json::Value::Object(map) => {
            let mut sorted: BTreeMap<String, serde_json::Value> = BTreeMap::new();
            for (k, val) in map {
                sorted.insert(k.clone(), canonicalize_json_value(val));
            }
            let mut out = serde_json::Map::new();
            for (k, val) in sorted {
                out.insert(k, val);
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(arr) => {
            serde_json::Value::Array(arr.iter().map(canonicalize_json_value).collect())
        }
        other => other.clone(),
    }
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for r in rows {
        if r? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn add_column_if_missing(conn: &Connection, table: &str, column: &str, ddl: &str) -> Result<()> {
    if !has_column(conn, table, column)? {
        conn.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {ddl};"))?;
    }
    Ok(())
}

pub fn init_gov_schema(conn: &Connection) -> Result<()> {
    // 1. Additive ECC table extensions (zero breaking changes).
    add_column_if_missing(
        conn,
        "brain_memory_vault",
        "d_eff",
        "d_eff TEXT NOT NULL DEFAULT 'D0'",
    )?;
    add_column_if_missing(
        conn,
        "brain_memory_vault",
        "p_eff",
        "p_eff TEXT NOT NULL DEFAULT 'P0'",
    )?;
    add_column_if_missing(
        conn,
        "brain_memory_vault",
        "downgrade_evidence_id",
        "downgrade_evidence_id TEXT",
    )?;
    add_column_if_missing(
        conn,
        "agent_control_sessions",
        "passport_id",
        "passport_id TEXT",
    )?;
    add_column_if_missing(
        conn,
        "agent_control_sessions",
        "passport_version",
        "passport_version TEXT",
    )?;
    add_column_if_missing(
        conn,
        "agent_control_sessions",
        "passport_hash",
        "passport_hash TEXT",
    )?;

    // 2. Canonical gov_* tables, CHECK constraints, partial unique indexes & immutability triggers.
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS gov_tags (
            tag_id TEXT PRIMARY KEY,
            namespace TEXT NOT NULL,
            code TEXT NOT NULL,
            label_hu TEXT NOT NULL,
            label_en TEXT NOT NULL,
            source_status TEXT NOT NULL DEFAULT 'GUIDE',
            propagates_upward INTEGER NOT NULL DEFAULT 0 CHECK (propagates_upward IN (0, 1)),
            copy_on_export INTEGER NOT NULL DEFAULT 0 CHECK (copy_on_export IN (0, 1)),
            blocks_ingestion TEXT NOT NULL DEFAULT 'NONE'
                CHECK (blocks_ingestion IN ('NONE', 'WARN_APPROVAL', 'HARD_BLOCK_INDEX')),
            source_ref TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS gov_resource_tags (
            assignment_id TEXT PRIMARY KEY,
            resource_type TEXT NOT NULL,
            resource_id TEXT NOT NULL,
            tag_id TEXT NOT NULL,
            applied_by TEXT NOT NULL,
            inherited_from_id TEXT,
            downgrade_evidence_id TEXT,
            signpass_ref TEXT,
            created_at_ms INTEGER NOT NULL,
            FOREIGN KEY (tag_id) REFERENCES gov_tags(tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_gov_rt_resource
            ON gov_resource_tags(resource_type, resource_id);
        CREATE INDEX IF NOT EXISTS idx_gov_rt_inherited
            ON gov_resource_tags(inherited_from_id);

        CREATE TABLE IF NOT EXISTS gov_raci_rapid_assignments (
            assignment_id TEXT PRIMARY KEY,
            resource_type TEXT NOT NULL,
            resource_id TEXT NOT NULL,
            activity_type TEXT NOT NULL,
            user_id TEXT NOT NULL,
            role_id TEXT NOT NULL DEFAULT '',
            actor_type TEXT NOT NULL DEFAULT 'human' CHECK (actor_type IN ('human', 'ai')),
            raci_type TEXT NOT NULL CHECK (raci_type IN ('R', 'A', 'C', 'I')),
            rapid_role TEXT NOT NULL DEFAULT 'P' CHECK (rapid_role IN ('R', 'A', 'P', 'I', 'D')),
            risk_tier TEXT NOT NULL DEFAULT 'R1' CHECK (risk_tier IN ('R0', 'R1', 'R2', 'R3', 'R4', 'C0', 'C1', 'C2', 'C3', 'C4')),
            maker_user_id TEXT NOT NULL DEFAULT '',
            approver_user_id TEXT NOT NULL DEFAULT '',
            substitute_user_id TEXT NOT NULL DEFAULT '',
            valid_from_ms INTEGER NOT NULL,
            valid_until_ms INTEGER,
            revoked_at_ms INTEGER,
            CHECK (NOT (raci_type = 'A' AND actor_type = 'ai'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_gov_raci_one_accountable
            ON gov_raci_rapid_assignments(resource_type, resource_id, activity_type)
            WHERE raci_type = 'A' AND revoked_at_ms IS NULL;

        CREATE TRIGGER IF NOT EXISTS trg_gov_raci_maker_checker_insert
        BEFORE INSERT ON gov_raci_rapid_assignments
        WHEN NEW.risk_tier IN ('R3', 'R4', 'C3', 'C4')
             AND NEW.maker_user_id != ''
             AND NEW.approver_user_id != ''
             AND NEW.maker_user_id = NEW.approver_user_id
        BEGIN
            SELECT RAISE(ABORT, 'maker_user_id must differ from approver_user_id for R3/R4/C3/C4');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_gov_raci_maker_checker_update
        BEFORE UPDATE ON gov_raci_rapid_assignments
        WHEN NEW.risk_tier IN ('R3', 'R4', 'C3', 'C4')
             AND NEW.maker_user_id != ''
             AND NEW.approver_user_id != ''
             AND NEW.maker_user_id = NEW.approver_user_id
        BEGIN
            SELECT RAISE(ABORT, 'maker_user_id must differ from approver_user_id for R3/R4/C3/C4');
        END;

        CREATE TABLE IF NOT EXISTS gov_ai_systems (
            system_id TEXT PRIMARY KEY,
            system_code TEXT NOT NULL,
            system_name TEXT NOT NULL,
            system_type TEXT NOT NULL DEFAULT 'ai_agent',
            intended_purpose TEXT NOT NULL DEFAULT '',
            prohibited_uses TEXT NOT NULL DEFAULT '',
            business_owner_id TEXT NOT NULL DEFAULT '',
            technical_owner_id TEXT NOT NULL DEFAULT '',
            risk_owner_id TEXT NOT NULL DEFAULT '',
            vendor_name TEXT NOT NULL DEFAULT '',
            hosting_type TEXT NOT NULL DEFAULT 'local',
            deployment_regions TEXT NOT NULL DEFAULT 'EU',
            enforcement_mode TEXT NOT NULL DEFAULT 'OBSERVE_ONLY'
                CHECK (enforcement_mode IN ('ENFORCED', 'HYBRID', 'OBSERVE_ONLY')),
            lifecycle_status TEXT NOT NULL DEFAULT 'SANDBOX_READONLY'
                CHECK (lifecycle_status IN ('DRAFT', 'SANDBOX_READONLY', 'REVIEW', 'ACTIVE', 'SUSPENDED', 'RETIRED', 'LEGACY_MIGRATION')),
            legacy_migration INTEGER NOT NULL DEFAULT 0 CHECK (legacy_migration IN (0, 1)),
            ai_act_role TEXT NOT NULL DEFAULT 'deployer',
            ai_act_category TEXT NOT NULL DEFAULT 'other_ai'
                CHECK (ai_act_category IN ('prohibited', 'high_risk_annex_i', 'high_risk_annex_iii', 'transparency_art50', 'other_ai')),
            legal_band_json TEXT NOT NULL DEFAULT '{}',
            r_level TEXT NOT NULL DEFAULT 'R0' CHECK (r_level IN ('R0', 'R1', 'R2', 'R3', 'R4')),
            d_eff TEXT NOT NULL DEFAULT 'D0' CHECK (d_eff IN ('D0', 'D1', 'D2', 'D3', 'D4')),
            p_eff TEXT NOT NULL DEFAULT 'P0' CHECK (p_eff IN ('P0', 'P1', 'P2', 'P3', 'P4')),
            a_level TEXT NOT NULL DEFAULT 'A0' CHECK (a_level IN ('A0', 'A1', 'A2', 'A3', 'A4', 'A5')),
            reversibility_max TEXT NOT NULL DEFAULT 'Rev0' CHECK (reversibility_max IN ('Rev0', 'Rev1', 'Rev2', 'Rev3', 'Rev4')),
            ap_profile TEXT NOT NULL DEFAULT 'AP-1' CHECK (ap_profile IN ('AP-1', 'AP-2', 'AP-3', 'AP-4')),
            active_modules_json TEXT NOT NULL DEFAULT '[]',
            active_passport_id TEXT,
            has_email_mailbox INTEGER NOT NULL DEFAULT 0 CHECK (has_email_mailbox IN (0, 1)),
            last_review_at_ms INTEGER,
            next_review_at_ms INTEGER,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            CHECK (NOT (a_level = 'A5' AND lifecycle_status = 'ACTIVE')),
            CHECK (NOT (ai_act_category = 'prohibited' AND lifecycle_status = 'ACTIVE'))
        );

        CREATE TABLE IF NOT EXISTS gov_agent_passports (
            passport_id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL,
            passport_version TEXT NOT NULL,
            certification_status TEXT NOT NULL DEFAULT 'DRAFT'
                CHECK (certification_status IN ('DRAFT', 'REVIEW', 'ACTIVE', 'CONDITIONAL', 'SUSPENDED', 'EXPIRED', 'RETIRED')),
            p1_human_json TEXT NOT NULL DEFAULT '{}',
            p2_prompt_goal_json TEXT NOT NULL DEFAULT '{}',
            p3_context_data_memory_json TEXT NOT NULL DEFAULT '{}',
            p4_skills_json TEXT NOT NULL DEFAULT '{}',
            p5_tools_mcp_json TEXT NOT NULL DEFAULT '{}',
            p6_orchestration_json TEXT NOT NULL DEFAULT '{}',
            p7_governance_json TEXT NOT NULL DEFAULT '{}',
            passport_hash TEXT NOT NULL DEFAULT '',
            signpass_signature_ref TEXT NOT NULL DEFAULT '',
            audit_chain_hash TEXT NOT NULL DEFAULT '',
            approved_at_ms INTEGER,
            valid_until_ms INTEGER,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gov_passports_system
            ON gov_agent_passports(system_id, updated_at_ms DESC);

        CREATE TRIGGER IF NOT EXISTS trg_gov_passports_no_update_published
        BEFORE UPDATE ON gov_agent_passports
        WHEN OLD.certification_status != 'DRAFT'
        BEGIN
            SELECT RAISE(ABORT, 'gov_agent_passports snapshot is immutable');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_gov_passports_no_delete_published
        BEFORE DELETE ON gov_agent_passports
        WHEN OLD.certification_status != 'DRAFT'
        BEGIN
            SELECT RAISE(ABORT, 'gov_agent_passports snapshot is immutable');
        END;

        CREATE TABLE IF NOT EXISTS gov_control_catalog (
            control_code TEXT PRIMARY KEY,
            family TEXT NOT NULL,
            title TEXT NOT NULL,
            objective TEXT NOT NULL,
            is_u27 INTEGER NOT NULL DEFAULT 0 CHECK (is_u27 IN (0, 1)),
            u27_pack INTEGER,
            conditional_module TEXT,
            default_evidence_level TEXT NOT NULL DEFAULT 'E1',
            iso42001_annex_a_ref TEXT NOT NULL DEFAULT '',
            iso27001_annex_a_ref TEXT NOT NULL DEFAULT '',
            nist_ai_rmf_ref TEXT NOT NULL DEFAULT '',
            owasp_asi_refs_json TEXT NOT NULL DEFAULT '[]',
            nis2_ref TEXT NOT NULL DEFAULT '',
            cra_ref TEXT NOT NULL DEFAULT '',
            dora_ref TEXT NOT NULL DEFAULT '',
            gdpr_ref TEXT NOT NULL DEFAULT '',
            kisokos_page_ref TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS gov_control_implementations (
            implementation_id TEXT PRIMARY KEY,
            control_code TEXT NOT NULL,
            system_id TEXT NOT NULL DEFAULT 'global',
            profile TEXT NOT NULL DEFAULT 'AP-1' CHECK (profile IN ('AP-1', 'AP-2', 'AP-3', 'AP-4')),
            status TEXT NOT NULL DEFAULT 'K' CHECK (status IN ('K', 'Ö', 'NA', 'E', 'I', 'T')),
            enforcement_mode TEXT NOT NULL DEFAULT 'OBSERVE_ONLY'
                CHECK (enforcement_mode IN ('ENFORCED', 'HYBRID', 'OBSERVE_ONLY')),
            evidence_level_achieved TEXT NOT NULL DEFAULT 'NONE'
                CHECK (evidence_level_achieved IN ('NONE', 'E1', 'E2', 'E3', 'E4')),
            effectiveness_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
                CHECK (effectiveness_status IN ('PASS', 'DEGRADED', 'FAIL', 'UNVERIFIED', 'NO_DATA')),
            evidence_id TEXT,
            exception_owner_id TEXT,
            exception_expires_at_ms INTEGER,
            exception_reason TEXT,
            last_test_at_ms INTEGER,
            next_test_at_ms INTEGER,
            updated_at_ms INTEGER NOT NULL,
            UNIQUE (control_code, system_id),
            FOREIGN KEY (control_code) REFERENCES gov_control_catalog(control_code)
        );

        CREATE TABLE IF NOT EXISTS gov_stage_gate_decisions (
            decision_id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL,
            gate TEXT NOT NULL CHECK (gate IN ('G0', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7')),
            book_gate_ref TEXT NOT NULL DEFAULT '',
            outcome TEXT NOT NULL CHECK (outcome IN ('GO', 'CONDITIONAL_GO', 'REWORK', 'STOP')),
            conditions_json TEXT NOT NULL DEFAULT '[]',
            condition_owner_id TEXT NOT NULL DEFAULT '',
            condition_due_at_ms INTEGER,
            compensating_control_code TEXT NOT NULL DEFAULT '',
            approver_id TEXT NOT NULL,
            signpass_ref TEXT NOT NULL DEFAULT '',
            rationale TEXT NOT NULL DEFAULT '',
            decided_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_evidence_vault (
            evidence_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            control_code TEXT NOT NULL DEFAULT '',
            system_id TEXT NOT NULL DEFAULT 'global',
            assurance_level TEXT NOT NULL CHECK (assurance_level IN ('E1', 'E2', 'E3', 'E4')),
            content_hash TEXT NOT NULL,
            storage_ref TEXT NOT NULL DEFAULT '',
            validity_start_ms INTEGER NOT NULL,
            validity_end_ms INTEGER,
            legal_hold INTEGER NOT NULL DEFAULT 0 CHECK (legal_hold IN (0, 1)),
            status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'REVOKED')),
            created_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_red_bin_records (
            red_bin_id TEXT PRIMARY KEY,
            system_id TEXT NOT NULL DEFAULT '',
            session_id TEXT NOT NULL DEFAULT '',
            event_id TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'safety_anomaly',
            quarantined_reason TEXT NOT NULL,
            rca_summary TEXT NOT NULL DEFAULT '',
            capa_ref TEXT NOT NULL DEFAULT '',
            allow_training_use INTEGER NOT NULL DEFAULT 0 CHECK (allow_training_use = 0),
            status TEXT NOT NULL DEFAULT 'QUARANTINED' CHECK (status IN ('QUARANTINED', 'RCA', 'CAPA', 'CLOSED')),
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gov_rb_session ON gov_red_bin_records(session_id);
        CREATE INDEX IF NOT EXISTS idx_gov_rb_event ON gov_red_bin_records(event_id);

        CREATE TABLE IF NOT EXISTS gov_decision_logs (
            log_id TEXT PRIMARY KEY,
            parent_log_id TEXT,
            version INTEGER NOT NULL DEFAULT 1,
            title TEXT NOT NULL,
            gate_tag TEXT NOT NULL DEFAULT 'gate:yellow_consult'
                CHECK (gate_tag IN ('gate:green_try', 'gate:yellow_consult', 'gate:red_stop')),
            legal_band_json TEXT NOT NULL DEFAULT '{}',
            b1_purpose TEXT NOT NULL DEFAULT '',
            b2_data_fields TEXT NOT NULL DEFAULT '',
            b3_legal_basis_ip TEXT NOT NULL DEFAULT '',
            b4_tool_region_deletion TEXT NOT NULL DEFAULT '',
            b5_harm_reversibility TEXT NOT NULL DEFAULT '',
            b6_human_control TEXT NOT NULL DEFAULT '',
            b7_decision_evidence TEXT NOT NULL DEFAULT '',
            b8_owner_review TEXT NOT NULL DEFAULT '',
            locked_after_gate INTEGER NOT NULL DEFAULT 0 CHECK (locked_after_gate IN (0, 1)),
            created_by TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );

        CREATE TRIGGER IF NOT EXISTS trg_gov_decision_logs_immutable_update
        BEFORE UPDATE ON gov_decision_logs
        WHEN OLD.locked_after_gate = 1
        BEGIN
            SELECT RAISE(ABORT, 'gov_decision_logs row is locked after gate decision; clone to revise');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_gov_decision_logs_immutable_delete
        BEFORE DELETE ON gov_decision_logs
        WHEN OLD.locked_after_gate = 1
        BEGIN
            SELECT RAISE(ABORT, 'gov_decision_logs row is locked after gate decision; clone to revise');
        END;

        CREATE TABLE IF NOT EXISTS gov_rag_source_rights (
            source_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            source_ref TEXT NOT NULL,
            version TEXT NOT NULL DEFAULT '1.0',
            owner_id TEXT NOT NULL DEFAULT '',
            license_or_exception TEXT NOT NULL DEFAULT 'Szjt. 35/A.',
            ip_tag TEXT NOT NULL DEFAULT 'ip:own_cleared',
            machine_opt_out_status TEXT NOT NULL DEFAULT 'CHECKED',
            allowed_ops TEXT NOT NULL DEFAULT 'read,rag_summary',
            role_acl_json TEXT NOT NULL DEFAULT '[]',
            verbatim_output_cap INTEGER NOT NULL DEFAULT 300,
            hr_excluded INTEGER NOT NULL DEFAULT 0 CHECK (hr_excluded IN (0, 1)),
            last_deletion_test_at_ms INTEGER,
            next_review_at_ms INTEGER,
            created_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_provider_accounts (
            account_id TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            account_label TEXT NOT NULL DEFAULT '',
            account_tier TEXT NOT NULL DEFAULT 'business'
                CHECK (account_tier IN ('personal', 'business', 'enterprise', 'api')),
            credential_ref TEXT NOT NULL DEFAULT '',
            training_opt_out_verified INTEGER NOT NULL DEFAULT 0 CHECK (training_opt_out_verified IN (0, 1)),
            retention_days INTEGER NOT NULL DEFAULT 30,
            access_scope TEXT NOT NULL DEFAULT 'workspace',
            transfer_countries TEXT NOT NULL DEFAULT 'EU',
            contract_snapshot_evidence_id TEXT NOT NULL DEFAULT '',
            verified_at_ms INTEGER,
            created_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gov_compliance_requirements (
            req_id TEXT PRIMARY KEY,
            framework TEXT NOT NULL,
            article_ref TEXT NOT NULL,
            title TEXT NOT NULL,
            fine_summary TEXT NOT NULL DEFAULT '',
            source_status TEXT NOT NULL
                CHECK (source_status IN ('JOG', 'STD', 'TR', 'FDIS', 'GUIDE', 'RESEARCH-A', 'PREPRINT', 'PENDING_RULING')),
            effective_from TEXT NOT NULL,
            is_live INTEGER NOT NULL DEFAULT 1 CHECK (is_live IN (0, 1)),
            official_source_url TEXT NOT NULL DEFAULT '',
            last_verified_at TEXT NOT NULL
        );
        ",
    )?;

    seed_gov_tags(conn)?;
    seed_gov_controls(conn)?;
    seed_compliance_requirements(conn)?;
    crate::gov_ext::init_gov_ext_schema(conn)?;
    Ok(())
}

#[derive(Debug, Deserialize)]
struct SeedTagFile {
    tags: Vec<SeedTagItem>,
}

#[derive(Debug, Deserialize)]
struct SeedTagItem {
    tag_id: String,
    namespace: String,
    code: String,
    label_hu: String,
    label_en: String,
    source_status: String,
    propagates_upward: bool,
    #[serde(default)]
    copy_on_export: bool,
    blocks_ingestion: String,
    #[serde(default)]
    source_ref: String,
}

fn seed_gov_tags(conn: &Connection) -> Result<()> {
    let parsed: SeedTagFile =
        serde_json::from_str(SEED_TAGS_JSON).context("Invalid seed-gov-tags.json")?;
    let mut stmt = conn.prepare(
        "INSERT OR IGNORE INTO gov_tags (
            tag_id, namespace, code, label_hu, label_en, source_status,
            propagates_upward, copy_on_export, blocks_ingestion, source_ref
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )?;
    for t in parsed.tags {
        stmt.execute(params![
            t.tag_id,
            t.namespace,
            t.code,
            t.label_hu,
            t.label_en,
            t.source_status,
            if t.propagates_upward { 1 } else { 0 },
            if t.copy_on_export { 1 } else { 0 },
            t.blocks_ingestion,
            t.source_ref,
        ])?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct SeedControlFile {
    controls: Vec<SeedControlItem>,
}

#[derive(Debug, Deserialize)]
struct SeedControlItem {
    control_code: String,
    family: String,
    title: String,
    objective: String,
    is_u27: bool,
    u27_pack: Option<i64>,
    conditional_module: Option<String>,
    default_evidence_level: String,
    #[serde(default)]
    iso42001_annex_a_ref: Option<String>,
    #[serde(default)]
    iso27001_annex_a_ref: Option<String>,
    #[serde(default)]
    nist_ai_rmf_ref: Option<String>,
    #[serde(default)]
    owasp_asi_refs: Vec<String>,
    #[serde(default)]
    nis2_ref: Option<String>,
    #[serde(default)]
    cra_ref: Option<String>,
    #[serde(default)]
    dora_ref: Option<String>,
    #[serde(default)]
    gdpr_ref: Option<String>,
    #[serde(default)]
    kisokos_page_ref: Option<String>,
}

fn seed_gov_controls(conn: &Connection) -> Result<()> {
    let parsed: SeedControlFile =
        serde_json::from_str(SEED_CONTROLS_JSON).context("Invalid seed-controls-72.json")?;
    let mut stmt = conn.prepare(
        "INSERT OR IGNORE INTO gov_control_catalog (
            control_code, family, title, objective, is_u27, u27_pack, conditional_module,
            default_evidence_level, iso42001_annex_a_ref, iso27001_annex_a_ref,
            nist_ai_rmf_ref, owasp_asi_refs_json, nis2_ref, cra_ref, dora_ref, gdpr_ref, kisokos_page_ref
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
    )?;
    for c in parsed.controls {
        stmt.execute(params![
            c.control_code,
            c.family,
            c.title,
            c.objective,
            if c.is_u27 { 1 } else { 0 },
            c.u27_pack,
            c.conditional_module,
            c.default_evidence_level,
            c.iso42001_annex_a_ref.unwrap_or_default(),
            c.iso27001_annex_a_ref.unwrap_or_default(),
            c.nist_ai_rmf_ref.unwrap_or_default(),
            serde_json::to_string(&c.owasp_asi_refs).unwrap_or_else(|_| "[]".to_string()),
            c.nis2_ref.unwrap_or_default(),
            c.cra_ref.unwrap_or_default(),
            c.dora_ref.unwrap_or_default(),
            c.gdpr_ref.unwrap_or_default(),
            c.kisokos_page_ref.unwrap_or_default(),
        ])?;
    }
    Ok(())
}

fn seed_compliance_requirements(conn: &Connection) -> Result<()> {
    let rows: &[(&str, &str, &str, &str, &str, &str, &str, i64, &str)] = &[
        (
            "req_ai_act_art5",
            "EU AI Act (EU) 2024/1689",
            "Art. 5 + Art. 99(3)",
            "Tiltott AI-gyakorlatok (HARD STOP)",
            "Max. 35 000 000 EUR vagy 7% éves globális forgalom (KKV: az alacsonyabb, Art. 99(6))",
            "JOG",
            "2025-02-02",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
        (
            "req_ai_act_art4",
            "EU AI Act (EU) 2024/1689",
            "Art. 4",
            "AI-jártasság (AI literacy) és belső tudatosság",
            "Art. 99(4) — legfeljebb 15 000 000 EUR vagy 3% (KKV: alacsonyabb, Art. 99(6))",
            "JOG",
            "2025-02-02",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
        (
            "req_ai_act_gpai",
            "EU AI Act + (EU) 2026/1755",
            "V. fejezet + Art. 101",
            "GPAI modellszolgáltatói szabályok és szerzői jogi politika",
            "Art. 101 — legfeljebb 15 000 000 EUR vagy 3%",
            "JOG",
            "2025-08-02",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
        (
            "req_ai_act_art50_omnibus",
            "Digital Omnibus (EU) 2026/1744",
            "Art. 50 + Art. 5 ba–bb",
            "Kötelező Art. 50 transzparencia-jelölés (átmeneti mentesség vége) & intim/CSAM tiltás",
            "Art. 99(4) max. 15M EUR / 3% (Art. 5: Art. 99(3) max. 35M EUR / 7%; Art. 99(6) KKV)",
            "JOG",
            "2026-12-02",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
        (
            "req_ai_act_art99_5",
            "EU AI Act (EU) 2024/1689",
            "Art. 99(5)",
            "Téves, hiányos vagy félrevezető hatósági tájékoztatás",
            "Max. 7 500 000 EUR vagy 1% (KKV: alacsonyabb, Art. 99(6))",
            "JOG",
            "2025-08-02",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
        (
            "req_cra_art14",
            "EU CRA (EU) 2024/2847",
            "Art. 14",
            "Sebezhetőség- és incidensbejelentés (24h / 72h / 14n–1hó)",
            "Nemzeti piacfelügyeleti bírságkeret",
            "JOG",
            "2026-09-11",
            1,
            "https://eur-lex.europa.eu/eli/reg/2024/2847/oj",
        ),
        (
            "req_eu_c250_25",
            "EUB folyamatban lévő ügy",
            "C-250/25",
            "Like Company kontra Google (sajtótartalom valós idejű RAG — főtanácsnoki indítvány, nem köti a Bíróságot!)",
            "Nincs jogerős ítélet — figyelendő ügy",
            "PENDING_RULING",
            "2026-11-03",
            0,
            "https://curia.europa.eu",
        ),
        (
            "req_annex_iii_2027",
            "EU AI Act + (EU) 2026/1744",
            "Annex III",
            "Önálló magas kockázatú AI-rendszerek teljes megfelelése",
            "Art. 99(4) max. 15 000 000 EUR vagy 3%",
            "JOG",
            "2027-12-02",
            0,
            "https://eur-lex.europa.eu/eli/reg/2024/1689/oj",
        ),
    ];
    let mut stmt = conn.prepare(
        "INSERT OR IGNORE INTO gov_compliance_requirements (
            req_id, framework, article_ref, title, fine_summary,
            source_status, effective_from, is_live, official_source_url, last_verified_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '2026-12-26')",
    )?;
    for r in rows {
        stmt.execute(params![r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// DTOs & Rank Helpers
// ---------------------------------------------------------------------------

pub fn d_rank(level: &str) -> u8 {
    match level.trim().to_ascii_uppercase().as_str() {
        "D4" => 4,
        "D3" => 3,
        "D2" => 2,
        "D1" => 1,
        _ => 0,
    }
}

pub fn p_rank(level: &str) -> u8 {
    match level.trim().to_ascii_uppercase().as_str() {
        "P4" | "P4-CAPABLE" => 4,
        "P3" => 3,
        "P2" => 2,
        "P1" => 1,
        _ => 0,
    }
}

pub fn ip_tag_rank(tag_id: &str) -> u8 {
    match tag_id.trim() {
        "ip:subscription_read_only_blocked" => 5,
        "ip:hr_excluded" => 4,
        "ip:tdm_checked" => 3,
        "ip:licensed_rag" => 2,
        "ip:own_cleared" => 1,
        _ => 0,
    }
}

pub fn strictest_ip_tag<'a>(tags: &'a [String]) -> Option<&'a str> {
    tags.iter()
        .filter(|t| t.starts_with("ip:"))
        .max_by_key(|t| ip_tag_rank(t))
        .map(|s| s.as_str())
}

pub fn max_exception_days_for_profile(profile: &str) -> i64 {
    match profile.trim().to_ascii_uppercase().as_str() {
        "AP-4" => 14,
        "AP-3" => 30,
        "AP-2" => 60,
        _ => 90,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovTagDto {
    pub tag_id: String,
    pub namespace: String,
    pub code: String,
    pub label_hu: String,
    pub label_en: String,
    pub source_status: String,
    pub propagates_upward: bool,
    pub copy_on_export: bool,
    pub blocks_ingestion: String,
    pub source_ref: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovResourceTagDto {
    pub assignment_id: String,
    pub resource_type: String,
    pub resource_id: String,
    pub tag_id: String,
    pub applied_by: String,
    pub inherited_from_id: Option<String>,
    pub downgrade_evidence_id: Option<String>,
    pub signpass_ref: Option<String>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovControlCatalogDto {
    pub control_code: String,
    pub family: String,
    pub title: String,
    pub objective: String,
    pub is_u27: bool,
    pub u27_pack: Option<i64>,
    pub conditional_module: Option<String>,
    pub default_evidence_level: String,
    pub iso42001_annex_a_ref: String,
    pub iso27001_annex_a_ref: String,
    pub nist_ai_rmf_ref: String,
    pub owasp_asi_refs: Vec<String>,
    pub nis2_ref: String,
    pub cra_ref: String,
    pub dora_ref: String,
    pub gdpr_ref: String,
    pub kisokos_page_ref: String,
    pub status: String,
    pub enforcement_mode: String,
    pub evidence_level_achieved: String,
    pub effectiveness_status: String,
    pub evidence_id: Option<String>,
    pub exception_expires_at_ms: Option<i64>,
    pub exception_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovComplianceReqDto {
    pub req_id: String,
    pub framework: String,
    pub article_ref: String,
    pub title: String,
    pub fine_summary: String,
    pub source_status: String,
    pub effective_from: String,
    pub is_live: bool,
    pub official_source_url: String,
    pub last_verified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovAiSystemDto {
    pub system_id: String,
    pub system_code: String,
    pub system_name: String,
    pub system_type: String,
    pub intended_purpose: String,
    pub prohibited_uses: String,
    pub business_owner_id: String,
    pub technical_owner_id: String,
    pub risk_owner_id: String,
    pub vendor_name: String,
    pub hosting_type: String,
    pub deployment_regions: String,
    pub enforcement_mode: String,
    pub lifecycle_status: String,
    pub legacy_migration: bool,
    pub ai_act_role: String,
    pub ai_act_category: String,
    pub legal_band: serde_json::Value,
    pub r_level: String,
    pub d_eff: String,
    pub p_eff: String,
    pub a_level: String,
    pub reversibility_max: String,
    pub ap_profile: String,
    pub active_modules: Vec<String>,
    pub active_passport_id: Option<String>,
    pub has_email_mailbox: bool,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateGovAiSystemReq {
    pub system_code: String,
    pub system_name: String,
    #[serde(default = "default_system_type")]
    pub system_type: String,
    #[serde(default)]
    pub intended_purpose: String,
    #[serde(default)]
    pub prohibited_uses: String,
    #[serde(default)]
    pub business_owner_id: String,
    #[serde(default)]
    pub technical_owner_id: String,
    #[serde(default)]
    pub risk_owner_id: String,
    #[serde(default)]
    pub vendor_name: String,
    #[serde(default = "default_hosting_local")]
    pub hosting_type: String,
    #[serde(default = "default_region_eu")]
    pub deployment_regions: String,
    #[serde(default = "default_observe_only")]
    pub enforcement_mode: String,
    #[serde(default = "default_sandbox_readonly")]
    pub lifecycle_status: String,
    #[serde(default)]
    pub legacy_migration: bool,
    #[serde(default = "default_deployer")]
    pub ai_act_role: String,
    #[serde(default = "default_other_ai")]
    pub ai_act_category: String,
    #[serde(default = "default_json_obj")]
    pub legal_band: serde_json::Value,
    #[serde(default = "default_r0")]
    pub r_level: String,
    #[serde(default = "default_d0")]
    pub d_eff: String,
    #[serde(default = "default_p0")]
    pub p_eff: String,
    #[serde(default = "default_a0")]
    pub a_level: String,
    #[serde(default = "default_rev0")]
    pub reversibility_max: String,
    #[serde(default = "default_ap1")]
    pub ap_profile: String,
    #[serde(default)]
    pub active_modules: Vec<String>,
    #[serde(default)]
    pub has_email_mailbox: bool,
}

fn default_system_type() -> String { "ai_agent".to_string() }
fn default_hosting_local() -> String { "local".to_string() }
fn default_region_eu() -> String { "EU".to_string() }
fn default_observe_only() -> String { "OBSERVE_ONLY".to_string() }
fn default_sandbox_readonly() -> String { "SANDBOX_READONLY".to_string() }
fn default_deployer() -> String { "deployer".to_string() }
fn default_other_ai() -> String { "other_ai".to_string() }
fn default_json_obj() -> serde_json::Value { serde_json::json!({}) }
fn default_r0() -> String { "R0".to_string() }
fn default_d0() -> String { "D0".to_string() }
fn default_p0() -> String { "P0".to_string() }
fn default_a0() -> String { "A0".to_string() }
fn default_rev0() -> String { "Rev0".to_string() }
fn default_ap1() -> String { "AP-1".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovAgentPassportDto {
    pub passport_id: String,
    pub system_id: String,
    pub passport_version: String,
    pub certification_status: String,
    pub p1_human: serde_json::Value,
    pub p2_prompt_goal: serde_json::Value,
    pub p3_context_data_memory: serde_json::Value,
    pub p4_skills: serde_json::Value,
    pub p5_tools_mcp: serde_json::Value,
    pub p6_orchestration: serde_json::Value,
    pub p7_governance: serde_json::Value,
    pub passport_hash: String,
    pub signpass_signature_ref: String,
    pub audit_chain_hash: String,
    pub approved_at_ms: Option<i64>,
    pub valid_until_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovRaciDto {
    pub assignment_id: String,
    pub resource_type: String,
    pub resource_id: String,
    pub activity_type: String,
    pub user_id: String,
    pub role_id: String,
    pub actor_type: String,
    pub raci_type: String,
    pub rapid_role: String,
    pub risk_tier: String,
    pub maker_user_id: String,
    pub approver_user_id: String,
    pub substitute_user_id: String,
    pub valid_from_ms: i64,
    pub revoked_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovStageGateDto {
    pub decision_id: String,
    pub system_id: String,
    pub gate: String,
    pub book_gate_ref: String,
    pub outcome: String,
    pub conditions: Vec<String>,
    pub approver_id: String,
    pub signpass_ref: String,
    pub rationale: String,
    pub decided_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovEvidenceDto {
    pub evidence_id: String,
    pub title: String,
    pub control_code: String,
    pub system_id: String,
    pub assurance_level: String,
    pub content_hash: String,
    pub storage_ref: String,
    pub validity_start_ms: i64,
    pub validity_end_ms: Option<i64>,
    pub legal_hold: bool,
    pub status: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovRedBinDto {
    pub red_bin_id: String,
    pub system_id: String,
    pub session_id: String,
    pub event_id: String,
    pub category: String,
    pub quarantined_reason: String,
    pub rca_summary: String,
    pub capa_ref: String,
    pub allow_training_use: bool,
    pub status: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovDecisionLogDto {
    pub log_id: String,
    pub parent_log_id: Option<String>,
    pub version: i64,
    pub title: String,
    pub gate_tag: String,
    pub legal_band: serde_json::Value,
    pub b1_purpose: String,
    pub b2_data_fields: String,
    pub b3_legal_basis_ip: String,
    pub b4_tool_region_deletion: String,
    pub b5_harm_reversibility: String,
    pub b6_human_control: String,
    pub b7_decision_evidence: String,
    pub b8_owner_review: String,
    pub locked_after_gate: bool,
    pub created_by: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovRagSourceRightDto {
    pub source_id: String,
    pub title: String,
    pub source_ref: String,
    pub version: String,
    pub owner_id: String,
    pub license_or_exception: String,
    pub ip_tag: String,
    pub machine_opt_out_status: String,
    pub allowed_ops: String,
    pub role_acl: Vec<String>,
    pub verbatim_output_cap: i64,
    pub hr_excluded: bool,
    pub last_deletion_test_at_ms: Option<i64>,
    pub next_review_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovProviderAccountDto {
    pub account_id: String,
    pub provider: String,
    pub account_label: String,
    pub account_tier: String,
    pub credential_ref: String,
    pub training_opt_out_verified: bool,
    pub retention_days: i64,
    pub access_scope: String,
    pub transfer_countries: String,
    pub contract_snapshot_evidence_id: String,
    pub verified_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

// ---------------------------------------------------------------------------
// VaultManager Gov Methods
// ---------------------------------------------------------------------------

impl VaultManager {
    pub fn list_gov_tags(&self) -> Result<Vec<GovTagDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT tag_id, namespace, code, label_hu, label_en, source_status,
                    propagates_upward, copy_on_export, blocks_ingestion, source_ref
             FROM gov_tags ORDER BY namespace ASC, code ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovTagDto {
                tag_id: r.get(0)?,
                namespace: r.get(1)?,
                code: r.get(2)?,
                label_hu: r.get(3)?,
                label_en: r.get(4)?,
                source_status: r.get(5)?,
                propagates_upward: r.get::<_, i64>(6)? != 0,
                copy_on_export: r.get::<_, i64>(7)? != 0,
                blocks_ingestion: r.get(8)?,
                source_ref: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn assign_gov_tag(
        &self,
        resource_type: &str,
        resource_id: &str,
        tag_id: &str,
        applied_by: &str,
        inherited_from_id: Option<&str>,
        downgrade_evidence_id: Option<&str>,
        signpass_ref: Option<&str>,
    ) -> Result<GovResourceTagDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let tag_exists: Option<(i64, String)> = conn
            .query_row(
                "SELECT propagates_upward, blocks_ingestion FROM gov_tags WHERE tag_id = ?1",
                params![tag_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if tag_exists.is_none() {
            bail!("Unknown gov_tag: {tag_id}");
        }

        // Cycle check on inherited_from_id chain.
        if let Some(start_parent) = inherited_from_id.filter(|s| !s.trim().is_empty()) {
            let mut visited = HashSet::new();
            let mut cur = Some(start_parent.to_string());
            while let Some(node) = cur {
                if !visited.insert(node.clone()) || node == resource_id {
                    bail!("GOV_TAG_CYCLE_DETECTED: cyclic inherited_from_id chain");
                }
                cur = conn
                    .query_row(
                        "SELECT inherited_from_id FROM gov_resource_tags WHERE assignment_id = ?1",
                        params![node],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten();
            }
        }

        // Enforce downgrade protection on D*, P*, and ip:* tags.
        let existing_tags: Vec<String> = {
            let mut stmt = conn.prepare(
                "SELECT tag_id FROM gov_resource_tags WHERE resource_type = ?1 AND resource_id = ?2",
            )?;
            let mapped = stmt.query_map(params![resource_type, resource_id], |r| r.get::<_, String>(0))?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };

        let is_downgrade = if tag_id.starts_with("rdpa:D") {
            let new_r = d_rank(tag_id.trim_start_matches("rdpa:"));
            existing_tags
                .iter()
                .filter(|t| t.starts_with("rdpa:D"))
                .any(|t| d_rank(t.trim_start_matches("rdpa:")) > new_r)
        } else if tag_id.starts_with("rdpa:P") {
            let new_r = p_rank(tag_id.trim_start_matches("rdpa:"));
            existing_tags
                .iter()
                .filter(|t| t.starts_with("rdpa:P"))
                .any(|t| p_rank(t.trim_start_matches("rdpa:")) > new_r)
        } else if tag_id.starts_with("ip:") {
            let new_r = ip_tag_rank(tag_id);
            existing_tags
                .iter()
                .filter(|t| t.starts_with("ip:"))
                .any(|t| ip_tag_rank(t) > new_r)
        } else {
            false
        };

        if is_downgrade {
            let valid_ev = match (
                downgrade_evidence_id.filter(|s| !s.trim().is_empty()),
                signpass_ref.filter(|s| !s.trim().is_empty()),
            ) {
                (Some(ev_id), Some(_)) => conn
                    .query_row(
                        "SELECT assurance_level, status FROM gov_evidence_vault WHERE evidence_id = ?1",
                        params![ev_id],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                    )
                    .optional()?
                    .map(|(lvl, st)| (lvl == "E3" || lvl == "E4") && st == "ACTIVE")
                    .unwrap_or(false),
                _ => false,
            };
            if !valid_ev {
                bail!("GOV_DOWNGRADE_FORBIDDEN: E3/E4 ACTIVE evidence and SignPass ref required to downgrade {tag_id}");
            }
        }

        let assignment_id = format!("grt_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        conn.execute(
            "INSERT INTO gov_resource_tags (
                assignment_id, resource_type, resource_id, tag_id, applied_by,
                inherited_from_id, downgrade_evidence_id, signpass_ref, created_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                assignment_id,
                resource_type,
                resource_id,
                tag_id,
                applied_by,
                inherited_from_id,
                downgrade_evidence_id,
                signpass_ref,
                now
            ],
        )?;

        // Materialize (d_eff, p_eff) on target rows for <5 ms PDP lookups.
        if resource_type == "ai_system" {
            if tag_id.starts_with("rdpa:D") {
                let code = tag_id.trim_start_matches("rdpa:");
                let cur: Option<String> = conn
                    .query_row("SELECT d_eff FROM gov_ai_systems WHERE system_id = ?1", params![resource_id], |r| r.get(0))
                    .optional()?;
                if let Some(c) = cur {
                    if d_rank(code) > d_rank(&c) || is_downgrade {
                        conn.execute(
                            "UPDATE gov_ai_systems SET d_eff = ?1, updated_at_ms = ?2 WHERE system_id = ?3",
                            params![code, now, resource_id],
                        )?;
                    }
                }
            } else if tag_id.starts_with("rdpa:P") {
                let code = if tag_id == "rdpa:P4-capable" { "P4" } else { tag_id.trim_start_matches("rdpa:") };
                let cur: Option<String> = conn
                    .query_row("SELECT p_eff FROM gov_ai_systems WHERE system_id = ?1", params![resource_id], |r| r.get(0))
                    .optional()?;
                if let Some(c) = cur {
                    if p_rank(code) > p_rank(&c) || is_downgrade {
                        conn.execute(
                            "UPDATE gov_ai_systems SET p_eff = ?1, updated_at_ms = ?2 WHERE system_id = ?3",
                            params![code, now, resource_id],
                        )?;
                    }
                }
            }
        } else if resource_type == "memory" {
            if tag_id.starts_with("rdpa:D") {
                let code = tag_id.trim_start_matches("rdpa:");
                let cur: Option<String> = conn
                    .query_row("SELECT d_eff FROM brain_memory_vault WHERE id = ?1", params![resource_id], |r| r.get(0))
                    .optional()?;
                if let Some(c) = cur {
                    if d_rank(code) > d_rank(&c) || is_downgrade {
                        conn.execute(
                            "UPDATE brain_memory_vault SET d_eff = ?1, downgrade_evidence_id = COALESCE(?2, downgrade_evidence_id) WHERE id = ?3",
                            params![code, downgrade_evidence_id, resource_id],
                        )?;
                    }
                }
            } else if tag_id.starts_with("rdpa:P") {
                let code = if tag_id == "rdpa:P4-capable" { "P4" } else { tag_id.trim_start_matches("rdpa:") };
                let cur: Option<String> = conn
                    .query_row("SELECT p_eff FROM brain_memory_vault WHERE id = ?1", params![resource_id], |r| r.get(0))
                    .optional()?;
                if let Some(c) = cur {
                    if p_rank(code) > p_rank(&c) || is_downgrade {
                        conn.execute(
                            "UPDATE brain_memory_vault SET p_eff = ?1, downgrade_evidence_id = COALESCE(?2, downgrade_evidence_id) WHERE id = ?3",
                            params![code, downgrade_evidence_id, resource_id],
                        )?;
                    }
                }
            }
        }

        Ok(GovResourceTagDto {
            assignment_id,
            resource_type: resource_type.to_string(),
            resource_id: resource_id.to_string(),
            tag_id: tag_id.to_string(),
            applied_by: applied_by.to_string(),
            inherited_from_id: inherited_from_id.map(str::to_string),
            downgrade_evidence_id: downgrade_evidence_id.map(str::to_string),
            signpass_ref: signpass_ref.map(str::to_string),
            created_at_ms: now,
        })
    }

    pub fn list_gov_resource_tags(&self, resource_type: &str, resource_id: &str) -> Result<Vec<GovResourceTagDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT assignment_id, resource_type, resource_id, tag_id, applied_by,
                    inherited_from_id, downgrade_evidence_id, signpass_ref, created_at_ms
             FROM gov_resource_tags WHERE resource_type = ?1 AND resource_id = ?2 ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map(params![resource_type, resource_id], |r| {
            Ok(GovResourceTagDto {
                assignment_id: r.get(0)?,
                resource_type: r.get(1)?,
                resource_id: r.get(2)?,
                tag_id: r.get(3)?,
                applied_by: r.get(4)?,
                inherited_from_id: r.get(5)?,
                downgrade_evidence_id: r.get(6)?,
                signpass_ref: r.get(7)?,
                created_at_ms: r.get(8)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn list_gov_controls(&self, system_id: Option<&str>, sqlcipher_opted_out: bool) -> Result<Vec<GovControlCatalogDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let sid = system_id.unwrap_or("global");
        let mut stmt = conn.prepare(
            "SELECT c.control_code, c.family, c.title, c.objective, c.is_u27, c.u27_pack,
                    c.conditional_module, c.default_evidence_level, c.iso42001_annex_a_ref,
                    c.iso27001_annex_a_ref, c.nist_ai_rmf_ref, c.owasp_asi_refs_json,
                    c.nis2_ref, c.cra_ref, c.dora_ref, c.gdpr_ref, c.kisokos_page_ref,
                    COALESCE(i.status, 'K'), COALESCE(i.enforcement_mode, 'OBSERVE_ONLY'),
                    COALESCE(i.evidence_level_achieved, 'NONE'),
                    COALESCE(i.effectiveness_status, 'UNVERIFIED'),
                    i.evidence_id, i.exception_expires_at_ms, i.exception_reason
             FROM gov_control_catalog c
             LEFT JOIN gov_control_implementations i
               ON i.control_code = c.control_code AND i.system_id = ?1
             ORDER BY c.control_code ASC",
        )?;
        let rows = stmt.query_map(params![sid], |r| {
            let owasp_str: String = r.get(11)?;
            let mut eff_status: String = r.get(20)?;
            let code: String = r.get(0)?;
            if sqlcipher_opted_out && (code == "SEC-01" || code == "DAT-05") {
                eff_status = "DEGRADED".to_string();
            }
            Ok(GovControlCatalogDto {
                control_code: code,
                family: r.get(1)?,
                title: r.get(2)?,
                objective: r.get(3)?,
                is_u27: r.get::<_, i64>(4)? != 0,
                u27_pack: r.get(5)?,
                conditional_module: r.get(6)?,
                default_evidence_level: r.get(7)?,
                iso42001_annex_a_ref: r.get(8)?,
                iso27001_annex_a_ref: r.get(9)?,
                nist_ai_rmf_ref: r.get(10)?,
                owasp_asi_refs: serde_json::from_str(&owasp_str).unwrap_or_default(),
                nis2_ref: r.get(12)?,
                cra_ref: r.get(13)?,
                dora_ref: r.get(14)?,
                gdpr_ref: r.get(15)?,
                kisokos_page_ref: r.get(16)?,
                status: r.get(17)?,
                enforcement_mode: r.get(18)?,
                evidence_level_achieved: r.get(19)?,
                effectiveness_status: eff_status,
                evidence_id: r.get(21)?,
                exception_expires_at_ms: r.get(22)?,
                exception_reason: r.get(23)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn upsert_gov_control_implementation(
        &self,
        control_code: &str,
        system_id: &str,
        profile: &str,
        status: &str,
        enforcement_mode: &str,
        evidence_level_achieved: &str,
        effectiveness_status: &str,
        evidence_id: Option<&str>,
        exception_owner_id: Option<&str>,
        exception_days: Option<i64>,
        exception_reason: Option<&str>,
    ) -> Result<()> {
        if status == "I" {
            let max_days = max_exception_days_for_profile(profile);
            let req_days = exception_days.unwrap_or(0);
            if req_days <= 0 || req_days > max_days {
                bail!(
                    "GOV_EXCEPTION_TTL_EXCEEDED: profile {profile} allows exception duration 1..={max_days} days (requested {req_days})"
                );
            }
        }
        let now = now_unix_ms() as i64;
        let exp_ms = if status == "I" {
            exception_days.map(|d| now + d * 86_400_000)
        } else {
            None
        };
        let impl_id = format!("gci_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_control_implementations (
                implementation_id, control_code, system_id, profile, status, enforcement_mode,
                evidence_level_achieved, effectiveness_status, evidence_id,
                exception_owner_id, exception_expires_at_ms, exception_reason, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(control_code, system_id) DO UPDATE SET
                profile = excluded.profile,
                status = excluded.status,
                enforcement_mode = excluded.enforcement_mode,
                evidence_level_achieved = excluded.evidence_level_achieved,
                effectiveness_status = excluded.effectiveness_status,
                evidence_id = excluded.evidence_id,
                exception_owner_id = excluded.exception_owner_id,
                exception_expires_at_ms = excluded.exception_expires_at_ms,
                exception_reason = excluded.exception_reason,
                updated_at_ms = excluded.updated_at_ms",
            params![
                impl_id,
                control_code,
                system_id,
                profile,
                status,
                enforcement_mode,
                evidence_level_achieved,
                effectiveness_status,
                evidence_id,
                exception_owner_id,
                exp_ms,
                exception_reason,
                now
            ],
        )?;
        Ok(())
    }

    pub fn list_gov_compliance_requirements(&self) -> Result<Vec<GovComplianceReqDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT req_id, framework, article_ref, title, fine_summary,
                    source_status, effective_from, is_live, official_source_url, last_verified_at
             FROM gov_compliance_requirements ORDER BY effective_from ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovComplianceReqDto {
                req_id: r.get(0)?,
                framework: r.get(1)?,
                article_ref: r.get(2)?,
                title: r.get(3)?,
                fine_summary: r.get(4)?,
                source_status: r.get(5)?,
                effective_from: r.get(6)?,
                is_live: r.get::<_, i64>(7)? != 0,
                official_source_url: r.get(8)?,
                last_verified_at: r.get(9)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn create_gov_ai_system(&self, req: &CreateGovAiSystemReq) -> Result<GovAiSystemDto> {
        if req.a_level == "A5" && req.lifecycle_status == "ACTIVE" {
            bail!("GOV_HARD_STOP_A5: A5 unsupervised critical autonomy cannot be activated");
        }
        if req.ai_act_category == "prohibited" && req.lifecycle_status == "ACTIVE" {
            bail!("GOV_HARD_STOP_PROHIBITED: EU AI Act Art. 5 prohibited system cannot be activated");
        }
        // New systems require published Passport before A3/A4 or ACTIVE.
        let p_eff = if req.has_email_mailbox { "P4" } else { req.p_eff.as_str() };
        if !req.legacy_migration
            && (req.lifecycle_status == "ACTIVE" || req.a_level == "A3" || req.a_level == "A4")
        {
            bail!("GOV_SANDBOX_READONLY: new systems start in SANDBOX_READONLY; publish a 7-pillar Passport before A3/A4/ACTIVE");
        }

        let sid = format!("sys_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let legal_json = serde_json::to_string(&req.legal_band).unwrap_or_else(|_| "{}".to_string());
        let mods_json = serde_json::to_string(&req.active_modules).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO gov_ai_systems (
                system_id, system_code, system_name, system_type, intended_purpose, prohibited_uses,
                business_owner_id, technical_owner_id, risk_owner_id, vendor_name, hosting_type,
                deployment_regions, enforcement_mode, lifecycle_status, legacy_migration,
                ai_act_role, ai_act_category, legal_band_json, r_level, d_eff, p_eff, a_level,
                reversibility_max, ap_profile, active_modules_json, has_email_mailbox,
                created_at_ms, updated_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28)",
            params![
                sid, req.system_code, req.system_name, req.system_type, req.intended_purpose,
                req.prohibited_uses, req.business_owner_id, req.technical_owner_id, req.risk_owner_id,
                req.vendor_name, req.hosting_type, req.deployment_regions, req.enforcement_mode,
                req.lifecycle_status, if req.legacy_migration { 1 } else { 0 }, req.ai_act_role,
                req.ai_act_category, legal_json, req.r_level, req.d_eff, p_eff, req.a_level,
                req.reversibility_max, req.ap_profile, mods_json, if req.has_email_mailbox { 1 } else { 0 },
                now, now
            ],
        )?;
        drop(conn);
        self.get_gov_ai_system(&sid)?.context("Inserted gov_ai_system missing")
    }

    pub fn get_gov_ai_system(&self, system_id: &str) -> Result<Option<GovAiSystemDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.query_row(
            "SELECT system_id, system_code, system_name, system_type, intended_purpose, prohibited_uses,
                    business_owner_id, technical_owner_id, risk_owner_id, vendor_name, hosting_type,
                    deployment_regions, enforcement_mode, lifecycle_status, legacy_migration,
                    ai_act_role, ai_act_category, legal_band_json, r_level, d_eff, p_eff, a_level,
                    reversibility_max, ap_profile, active_modules_json, active_passport_id,
                    has_email_mailbox, updated_at_ms
             FROM gov_ai_systems WHERE system_id = ?1",
            params![system_id],
            Self::map_ai_system_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_gov_ai_systems(&self) -> Result<Vec<GovAiSystemDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT system_id, system_code, system_name, system_type, intended_purpose, prohibited_uses,
                    business_owner_id, technical_owner_id, risk_owner_id, vendor_name, hosting_type,
                    deployment_regions, enforcement_mode, lifecycle_status, legacy_migration,
                    ai_act_role, ai_act_category, legal_band_json, r_level, d_eff, p_eff, a_level,
                    reversibility_max, ap_profile, active_modules_json, active_passport_id,
                    has_email_mailbox, updated_at_ms
             FROM gov_ai_systems ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], Self::map_ai_system_row)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    fn map_ai_system_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<GovAiSystemDto> {
        let lb: String = r.get(17)?;
        let am: String = r.get(24)?;
        Ok(GovAiSystemDto {
            system_id: r.get(0)?,
            system_code: r.get(1)?,
            system_name: r.get(2)?,
            system_type: r.get(3)?,
            intended_purpose: r.get(4)?,
            prohibited_uses: r.get(5)?,
            business_owner_id: r.get(6)?,
            technical_owner_id: r.get(7)?,
            risk_owner_id: r.get(8)?,
            vendor_name: r.get(9)?,
            hosting_type: r.get(10)?,
            deployment_regions: r.get(11)?,
            enforcement_mode: r.get(12)?,
            lifecycle_status: r.get(13)?,
            legacy_migration: r.get::<_, i64>(14)? != 0,
            ai_act_role: r.get(15)?,
            ai_act_category: r.get(16)?,
            legal_band: serde_json::from_str(&lb).unwrap_or_else(|_| serde_json::json!({})),
            r_level: r.get(18)?,
            d_eff: r.get(19)?,
            p_eff: r.get(20)?,
            a_level: r.get(21)?,
            reversibility_max: r.get(22)?,
            ap_profile: r.get(23)?,
            active_modules: serde_json::from_str(&am).unwrap_or_default(),
            active_passport_id: r.get(25)?,
            has_email_mailbox: r.get::<_, i64>(26)? != 0,
            updated_at_ms: r.get(27)?,
        })
    }

    pub fn update_gov_ai_system_status(
        &self,
        system_id: &str,
        lifecycle_status: &str,
        a_level: Option<&str>,
        enforcement_mode: Option<&str>,
    ) -> Result<GovAiSystemDto> {
        let existing = self
            .get_gov_ai_system(system_id)?
            .context("gov_ai_system not found")?;
        let new_a = a_level.unwrap_or(&existing.a_level);
        if new_a == "A5" && lifecycle_status == "ACTIVE" {
            bail!("GOV_HARD_STOP_A5: A5 unsupervised critical autonomy cannot be activated");
        }
        if existing.ai_act_category == "prohibited" && lifecycle_status == "ACTIVE" {
            bail!("GOV_HARD_STOP_PROHIBITED: EU AI Act Art. 5 prohibited system cannot be activated");
        }
        if (lifecycle_status == "ACTIVE" || new_a == "A3" || new_a == "A4")
            && existing.active_passport_id.is_none()
        {
            bail!("GOV_SANDBOX_READONLY: publish a 7-pillar Passport before elevating to A3/A4 or ACTIVE");
        }
        let new_enf = enforcement_mode.unwrap_or(&existing.enforcement_mode);
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "UPDATE gov_ai_systems SET lifecycle_status = ?1, a_level = ?2, enforcement_mode = ?3, updated_at_ms = ?4 WHERE system_id = ?5",
            params![lifecycle_status, new_a, new_enf, now, system_id],
        )?;
        drop(conn);
        self.get_gov_ai_system(system_id)?.context("Updated gov_ai_system missing")
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_gov_passport_draft(
        &self,
        system_id: &str,
        passport_version: &str,
        p1: &serde_json::Value,
        p2: &serde_json::Value,
        p3: &serde_json::Value,
        p4: &serde_json::Value,
        p5: &serde_json::Value,
        p6: &serde_json::Value,
        p7: &serde_json::Value,
    ) -> Result<GovAgentPassportDto> {
        let pid = format!("pass_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_agent_passports (
                passport_id, system_id, passport_version, certification_status,
                p1_human_json, p2_prompt_goal_json, p3_context_data_memory_json,
                p4_skills_json, p5_tools_mcp_json, p6_orchestration_json, p7_governance_json,
                created_at_ms, updated_at_ms
            ) VALUES (?1,?2,?3,'DRAFT',?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![
                pid,
                system_id,
                passport_version,
                serde_json::to_string(p1)?,
                serde_json::to_string(p2)?,
                serde_json::to_string(p3)?,
                serde_json::to_string(p4)?,
                serde_json::to_string(p5)?,
                serde_json::to_string(p6)?,
                serde_json::to_string(p7)?,
                now,
                now
            ],
        )?;
        drop(conn);
        self.get_gov_passport(&pid)?.context("Inserted passport missing")
    }

    pub fn publish_gov_passport_snapshot(
        &self,
        passport_id: &str,
        signpass_signature_ref: &str,
        audit_chain_hash: &str,
        valid_days: i64,
    ) -> Result<GovAgentPassportDto> {
        let p = self
            .get_gov_passport(passport_id)?
            .context("Passport not found")?;
        if p.certification_status != "DRAFT" {
            bail!("gov_agent_passports snapshot is immutable (already {})", p.certification_status);
        }
        let sys = self.get_gov_ai_system(&p.system_id)?;
        if let Some(ref s) = sys {
            if s.a_level == "A5" {
                bail!("GOV_HARD_STOP_A5: cannot publish ACTIVE passport for A5 system");
            }
            if s.ai_act_category == "prohibited" {
                bail!("GOV_HARD_STOP_PROHIBITED: cannot publish ACTIVE passport for prohibited AI system");
            }
        }
        let hash = compute_passport_hash(&p)?;
        let now = now_unix_ms() as i64;
        let valid_until = now + valid_days.max(1) * 86_400_000;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "UPDATE gov_agent_passports
             SET certification_status = 'ACTIVE',
                 passport_hash = ?1,
                 signpass_signature_ref = ?2,
                 audit_chain_hash = ?3,
                 approved_at_ms = ?4,
                 valid_until_ms = ?5,
                 updated_at_ms = ?4
             WHERE passport_id = ?6",
            params![hash, signpass_signature_ref, audit_chain_hash, now, valid_until, passport_id],
        )?;
        conn.execute(
            "UPDATE gov_ai_systems SET active_passport_id = ?1, legacy_migration = 0, updated_at_ms = ?2 WHERE system_id = ?3",
            params![passport_id, now, p.system_id],
        )?;
        drop(conn);
        self.get_gov_passport(passport_id)?.context("Published passport missing")
    }

    pub fn get_gov_passport(&self, passport_id: &str) -> Result<Option<GovAgentPassportDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.query_row(
            "SELECT passport_id, system_id, passport_version, certification_status,
                    p1_human_json, p2_prompt_goal_json, p3_context_data_memory_json,
                    p4_skills_json, p5_tools_mcp_json, p6_orchestration_json, p7_governance_json,
                    passport_hash, signpass_signature_ref, audit_chain_hash,
                    approved_at_ms, valid_until_ms, created_at_ms, updated_at_ms
             FROM gov_agent_passports WHERE passport_id = ?1",
            params![passport_id],
            Self::map_passport_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_gov_passports(&self, system_id: Option<&str>) -> Result<Vec<GovAgentPassportDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut items = Vec::new();
        if let Some(sid) = system_id.filter(|s| !s.trim().is_empty()) {
            let mut stmt = conn.prepare(
                "SELECT passport_id, system_id, passport_version, certification_status,
                        p1_human_json, p2_prompt_goal_json, p3_context_data_memory_json,
                        p4_skills_json, p5_tools_mcp_json, p6_orchestration_json, p7_governance_json,
                        passport_hash, signpass_signature_ref, audit_chain_hash,
                        approved_at_ms, valid_until_ms, created_at_ms, updated_at_ms
                 FROM gov_agent_passports WHERE system_id = ?1 ORDER BY updated_at_ms DESC",
            )?;
            for r in stmt.query_map(params![sid], Self::map_passport_row)? {
                items.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT passport_id, system_id, passport_version, certification_status,
                        p1_human_json, p2_prompt_goal_json, p3_context_data_memory_json,
                        p4_skills_json, p5_tools_mcp_json, p6_orchestration_json, p7_governance_json,
                        passport_hash, signpass_signature_ref, audit_chain_hash,
                        approved_at_ms, valid_until_ms, created_at_ms, updated_at_ms
                 FROM gov_agent_passports ORDER BY updated_at_ms DESC",
            )?;
            for r in stmt.query_map([], Self::map_passport_row)? {
                items.push(r?);
            }
        }
        Ok(items)
    }

    fn map_passport_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<GovAgentPassportDto> {
        let j = |s: String| serde_json::from_str(&s).unwrap_or_else(|_| serde_json::json!({}));
        Ok(GovAgentPassportDto {
            passport_id: r.get(0)?,
            system_id: r.get(1)?,
            passport_version: r.get(2)?,
            certification_status: r.get(3)?,
            p1_human: j(r.get(4)?),
            p2_prompt_goal: j(r.get(5)?),
            p3_context_data_memory: j(r.get(6)?),
            p4_skills: j(r.get(7)?),
            p5_tools_mcp: j(r.get(8)?),
            p6_orchestration: j(r.get(9)?),
            p7_governance: j(r.get(10)?),
            passport_hash: r.get(11)?,
            signpass_signature_ref: r.get(12)?,
            audit_chain_hash: r.get(13)?,
            approved_at_ms: r.get(14)?,
            valid_until_ms: r.get(15)?,
            created_at_ms: r.get(16)?,
            updated_at_ms: r.get(17)?,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn assign_raci(
        &self,
        resource_type: &str,
        resource_id: &str,
        activity_type: &str,
        user_id: &str,
        role_id: &str,
        actor_type: &str,
        raci_type: &str,
        rapid_role: &str,
        risk_tier: &str,
        maker_user_id: &str,
        approver_user_id: &str,
        substitute_user_id: &str,
    ) -> Result<GovRaciDto> {
        let id = format!("raci_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_raci_rapid_assignments (
                assignment_id, resource_type, resource_id, activity_type, user_id, role_id,
                actor_type, raci_type, rapid_role, risk_tier, maker_user_id, approver_user_id,
                substitute_user_id, valid_from_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![
                id, resource_type, resource_id, activity_type, user_id, role_id,
                actor_type, raci_type, rapid_role, risk_tier, maker_user_id, approver_user_id,
                substitute_user_id, now
            ],
        )?;
        Ok(GovRaciDto {
            assignment_id: id,
            resource_type: resource_type.to_string(),
            resource_id: resource_id.to_string(),
            activity_type: activity_type.to_string(),
            user_id: user_id.to_string(),
            role_id: role_id.to_string(),
            actor_type: actor_type.to_string(),
            raci_type: raci_type.to_string(),
            rapid_role: rapid_role.to_string(),
            risk_tier: risk_tier.to_string(),
            maker_user_id: maker_user_id.to_string(),
            approver_user_id: approver_user_id.to_string(),
            substitute_user_id: substitute_user_id.to_string(),
            valid_from_ms: now,
            revoked_at_ms: None,
        })
    }

    pub fn list_raci(&self, resource_id: Option<&str>) -> Result<Vec<GovRaciDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut out = Vec::new();
        let sql = if resource_id.is_some() {
            "SELECT assignment_id, resource_type, resource_id, activity_type, user_id, role_id,
                    actor_type, raci_type, rapid_role, risk_tier, maker_user_id, approver_user_id,
                    substitute_user_id, valid_from_ms, revoked_at_ms
             FROM gov_raci_rapid_assignments WHERE resource_id = ?1 ORDER BY valid_from_ms DESC"
        } else {
            "SELECT assignment_id, resource_type, resource_id, activity_type, user_id, role_id,
                    actor_type, raci_type, rapid_role, risk_tier, maker_user_id, approver_user_id,
                    substitute_user_id, valid_from_ms, revoked_at_ms
             FROM gov_raci_rapid_assignments ORDER BY valid_from_ms DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row<'_>| {
            Ok(GovRaciDto {
                assignment_id: r.get(0)?,
                resource_type: r.get(1)?,
                resource_id: r.get(2)?,
                activity_type: r.get(3)?,
                user_id: r.get(4)?,
                role_id: r.get(5)?,
                actor_type: r.get(6)?,
                raci_type: r.get(7)?,
                rapid_role: r.get(8)?,
                risk_tier: r.get(9)?,
                maker_user_id: r.get(10)?,
                approver_user_id: r.get(11)?,
                substitute_user_id: r.get(12)?,
                valid_from_ms: r.get(13)?,
                revoked_at_ms: r.get(14)?,
            })
        };
        if let Some(rid) = resource_id {
            for r in stmt.query_map(params![rid], map_row)? { out.push(r?); }
        } else {
            for r in stmt.query_map([], map_row)? { out.push(r?); }
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_stage_gate(
        &self,
        system_id: &str,
        gate: &str,
        book_gate_ref: &str,
        outcome: &str,
        conditions: &[String],
        approver_id: &str,
        signpass_ref: &str,
        rationale: &str,
    ) -> Result<GovStageGateDto> {
        if let Some(sys) = self.get_gov_ai_system(system_id)? {
            if (outcome == "GO" || outcome == "CONDITIONAL_GO")
                && (sys.ai_act_category == "prohibited" || sys.a_level == "A5")
            {
                bail!("GOV_HARD_STOP: neither GO nor CONDITIONAL_GO may approve prohibited or A5 systems");
            }
        }
        let id = format!("gate_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_stage_gate_decisions (
                decision_id, system_id, gate, book_gate_ref, outcome,
                conditions_json, approver_id, signpass_ref, rationale, decided_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                system_id,
                gate,
                book_gate_ref,
                outcome,
                serde_json::to_string(conditions)?,
                approver_id,
                signpass_ref,
                rationale,
                now
            ],
        )?;
        Ok(GovStageGateDto {
            decision_id: id,
            system_id: system_id.to_string(),
            gate: gate.to_string(),
            book_gate_ref: book_gate_ref.to_string(),
            outcome: outcome.to_string(),
            conditions: conditions.to_vec(),
            approver_id: approver_id.to_string(),
            signpass_ref: signpass_ref.to_string(),
            rationale: rationale.to_string(),
            decided_at_ms: now,
        })
    }

    pub fn list_stage_gates(&self, system_id: Option<&str>) -> Result<Vec<GovStageGateDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let sql = if system_id.is_some() {
            "SELECT decision_id, system_id, gate, book_gate_ref, outcome, conditions_json,
                    approver_id, signpass_ref, rationale, decided_at_ms
             FROM gov_stage_gate_decisions WHERE system_id = ?1 ORDER BY decided_at_ms DESC"
        } else {
            "SELECT decision_id, system_id, gate, book_gate_ref, outcome, conditions_json,
                    approver_id, signpass_ref, rationale, decided_at_ms
             FROM gov_stage_gate_decisions ORDER BY decided_at_ms DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row<'_>| {
            let cj: String = r.get(5)?;
            Ok(GovStageGateDto {
                decision_id: r.get(0)?,
                system_id: r.get(1)?,
                gate: r.get(2)?,
                book_gate_ref: r.get(3)?,
                outcome: r.get(4)?,
                conditions: serde_json::from_str(&cj).unwrap_or_default(),
                approver_id: r.get(6)?,
                signpass_ref: r.get(7)?,
                rationale: r.get(8)?,
                decided_at_ms: r.get(9)?,
            })
        };
        let mut out = Vec::new();
        if let Some(sid) = system_id {
            for r in stmt.query_map(params![sid], map_row)? { out.push(r?); }
        } else {
            for r in stmt.query_map([], map_row)? { out.push(r?); }
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_gov_evidence(
        &self,
        title: &str,
        control_code: &str,
        system_id: &str,
        assurance_level: &str,
        content_hash: &str,
        storage_ref: &str,
        validity_days: Option<i64>,
        legal_hold: bool,
    ) -> Result<GovEvidenceDto> {
        let id = format!("ev_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let end_ms = validity_days.map(|d| now + d * 86_400_000);
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_evidence_vault (
                evidence_id, title, control_code, system_id, assurance_level, content_hash,
                storage_ref, validity_start_ms, validity_end_ms, legal_hold, status, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'ACTIVE',?8)",
            params![
                id, title, control_code, system_id, assurance_level, content_hash,
                storage_ref, now, end_ms, if legal_hold { 1 } else { 0 }
            ],
        )?;
        Ok(GovEvidenceDto {
            evidence_id: id,
            title: title.to_string(),
            control_code: control_code.to_string(),
            system_id: system_id.to_string(),
            assurance_level: assurance_level.to_string(),
            content_hash: content_hash.to_string(),
            storage_ref: storage_ref.to_string(),
            validity_start_ms: now,
            validity_end_ms: end_ms,
            legal_hold,
            status: "ACTIVE".to_string(),
            created_at_ms: now,
        })
    }

    pub fn list_gov_evidence(&self) -> Result<Vec<GovEvidenceDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT evidence_id, title, control_code, system_id, assurance_level, content_hash,
                    storage_ref, validity_start_ms, validity_end_ms, legal_hold, status, created_at_ms
             FROM gov_evidence_vault ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovEvidenceDto {
                evidence_id: r.get(0)?,
                title: r.get(1)?,
                control_code: r.get(2)?,
                system_id: r.get(3)?,
                assurance_level: r.get(4)?,
                content_hash: r.get(5)?,
                storage_ref: r.get(6)?,
                validity_start_ms: r.get(7)?,
                validity_end_ms: r.get(8)?,
                legal_hold: r.get::<_, i64>(9)? != 0,
                status: r.get(10)?,
                created_at_ms: r.get(11)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn quarantine_red_bin(
        &self,
        system_id: &str,
        session_id: &str,
        event_id: &str,
        category: &str,
        reason: &str,
    ) -> Result<GovRedBinDto> {
        let id = format!("rb_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_red_bin_records (
                red_bin_id, system_id, session_id, event_id, category,
                quarantined_reason, allow_training_use, status, created_at_ms, updated_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,0,'QUARANTINED',?7,?7)",
            params![id, system_id, session_id, event_id, category, reason, now],
        )?;
        Ok(GovRedBinDto {
            red_bin_id: id,
            system_id: system_id.to_string(),
            session_id: session_id.to_string(),
            event_id: event_id.to_string(),
            category: category.to_string(),
            quarantined_reason: reason.to_string(),
            rca_summary: String::new(),
            capa_ref: String::new(),
            allow_training_use: false,
            status: "QUARANTINED".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn list_red_bin(&self) -> Result<Vec<GovRedBinDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT red_bin_id, system_id, session_id, event_id, category, quarantined_reason,
                    rca_summary, capa_ref, allow_training_use, status, created_at_ms, updated_at_ms
             FROM gov_red_bin_records ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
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
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    pub fn is_red_bin_quarantined(&self, id_or_ref: &str) -> bool {
        let trimmed = id_or_ref.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM gov_red_bin_records
             WHERE (session_id = ?1 OR event_id = ?1 OR red_bin_id = ?1)
               AND status != 'CLOSED'
             LIMIT 1",
            params![trimmed],
            |_| Ok(true),
        )
        .unwrap_or(false)
    }

    pub fn has_any_open_red_bin_for_system(&self, project_or_system_id: &str) -> bool {
        let trimmed = project_or_system_id.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM gov_red_bin_records
             WHERE system_id = ?1 AND status != 'CLOSED'
             LIMIT 1",
            params![trimmed],
            |_| Ok(true),
        )
        .unwrap_or(false)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_decision_log(
        &self,
        title: &str,
        gate_tag: &str,
        legal_band: &serde_json::Value,
        b1_purpose: &str,
        b2_data_fields: &str,
        b3_legal_basis_ip: &str,
        b4_tool_region_deletion: &str,
        b5_harm_reversibility: &str,
        b6_human_control: &str,
        b7_decision_evidence: &str,
        b8_owner_review: &str,
        locked_after_gate: bool,
        created_by: &str,
    ) -> Result<GovDecisionLogDto> {
        let id = format!("dl_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_decision_logs (
                log_id, parent_log_id, version, title, gate_tag, legal_band_json,
                b1_purpose, b2_data_fields, b3_legal_basis_ip, b4_tool_region_deletion,
                b5_harm_reversibility, b6_human_control, b7_decision_evidence, b8_owner_review,
                locked_after_gate, created_by, created_at_ms
            ) VALUES (?1,NULL,1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
            params![
                id, title, gate_tag, serde_json::to_string(legal_band)?,
                b1_purpose, b2_data_fields, b3_legal_basis_ip, b4_tool_region_deletion,
                b5_harm_reversibility, b6_human_control, b7_decision_evidence, b8_owner_review,
                if locked_after_gate { 1 } else { 0 }, created_by, now
            ],
        )?;
        Ok(GovDecisionLogDto {
            log_id: id,
            parent_log_id: None,
            version: 1,
            title: title.to_string(),
            gate_tag: gate_tag.to_string(),
            legal_band: legal_band.clone(),
            b1_purpose: b1_purpose.to_string(),
            b2_data_fields: b2_data_fields.to_string(),
            b3_legal_basis_ip: b3_legal_basis_ip.to_string(),
            b4_tool_region_deletion: b4_tool_region_deletion.to_string(),
            b5_harm_reversibility: b5_harm_reversibility.to_string(),
            b6_human_control: b6_human_control.to_string(),
            b7_decision_evidence: b7_decision_evidence.to_string(),
            b8_owner_review: b8_owner_review.to_string(),
            locked_after_gate,
            created_by: created_by.to_string(),
            created_at_ms: now,
        })
    }

    pub fn clone_decision_log(&self, parent_log_id: &str, created_by: &str) -> Result<GovDecisionLogDto> {
        let logs = self.list_decision_logs()?;
        let parent = logs
            .into_iter()
            .find(|l| l.log_id == parent_log_id)
            .context("Parent decision log not found")?;
        let new_id = format!("dl_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let next_ver = parent.version + 1;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_decision_logs (
                log_id, parent_log_id, version, title, gate_tag, legal_band_json,
                b1_purpose, b2_data_fields, b3_legal_basis_ip, b4_tool_region_deletion,
                b5_harm_reversibility, b6_human_control, b7_decision_evidence, b8_owner_review,
                locked_after_gate, created_by, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,0,?15,?16)",
            params![
                new_id, parent.log_id, next_ver, parent.title, parent.gate_tag,
                serde_json::to_string(&parent.legal_band)?,
                parent.b1_purpose, parent.b2_data_fields, parent.b3_legal_basis_ip,
                parent.b4_tool_region_deletion, parent.b5_harm_reversibility,
                parent.b6_human_control, parent.b7_decision_evidence, parent.b8_owner_review,
                created_by, now
            ],
        )?;
        Ok(GovDecisionLogDto {
            log_id: new_id,
            parent_log_id: Some(parent.log_id),
            version: next_ver,
            locked_after_gate: false,
            created_by: created_by.to_string(),
            created_at_ms: now,
            ..parent
        })
    }

    pub fn list_decision_logs(&self) -> Result<Vec<GovDecisionLogDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT log_id, parent_log_id, version, title, gate_tag, legal_band_json,
                    b1_purpose, b2_data_fields, b3_legal_basis_ip, b4_tool_region_deletion,
                    b5_harm_reversibility, b6_human_control, b7_decision_evidence, b8_owner_review,
                    locked_after_gate, created_by, created_at_ms
             FROM gov_decision_logs ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let lb: String = r.get(5)?;
            Ok(GovDecisionLogDto {
                log_id: r.get(0)?,
                parent_log_id: r.get(1)?,
                version: r.get(2)?,
                title: r.get(3)?,
                gate_tag: r.get(4)?,
                legal_band: serde_json::from_str(&lb).unwrap_or_else(|_| serde_json::json!({})),
                b1_purpose: r.get(6)?,
                b2_data_fields: r.get(7)?,
                b3_legal_basis_ip: r.get(8)?,
                b4_tool_region_deletion: r.get(9)?,
                b5_harm_reversibility: r.get(10)?,
                b6_human_control: r.get(11)?,
                b7_decision_evidence: r.get(12)?,
                b8_owner_review: r.get(13)?,
                locked_after_gate: r.get::<_, i64>(14)? != 0,
                created_by: r.get(15)?,
                created_at_ms: r.get(16)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_rag_source_right(
        &self,
        title: &str,
        source_ref: &str,
        version: &str,
        owner_id: &str,
        license_or_exception: &str,
        ip_tag: &str,
        machine_opt_out_status: &str,
        allowed_ops: &str,
        role_acl: &[String],
        verbatim_output_cap: i64,
        hr_excluded: bool,
    ) -> Result<GovRagSourceRightDto> {
        let id = format!("rag_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_rag_source_rights (
                source_id, title, source_ref, version, owner_id, license_or_exception,
                ip_tag, machine_opt_out_status, allowed_ops, role_acl_json,
                verbatim_output_cap, hr_excluded, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![
                id, title, source_ref, version, owner_id, license_or_exception,
                ip_tag, machine_opt_out_status, allowed_ops, serde_json::to_string(role_acl)?,
                verbatim_output_cap, if hr_excluded { 1 } else { 0 }, now
            ],
        )?;
        Ok(GovRagSourceRightDto {
            source_id: id,
            title: title.to_string(),
            source_ref: source_ref.to_string(),
            version: version.to_string(),
            owner_id: owner_id.to_string(),
            license_or_exception: license_or_exception.to_string(),
            ip_tag: ip_tag.to_string(),
            machine_opt_out_status: machine_opt_out_status.to_string(),
            allowed_ops: allowed_ops.to_string(),
            role_acl: role_acl.to_vec(),
            verbatim_output_cap,
            hr_excluded,
            last_deletion_test_at_ms: None,
            next_review_at_ms: None,
            created_at_ms: now,
        })
    }

    /// Anti-oracle listing: hides `hr_excluded` and `ip:subscription_read_only_blocked` titles completely.
    pub fn list_rag_source_rights_safe(&self, include_blocked_meta_count: bool) -> Result<(Vec<GovRagSourceRightDto>, usize)> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT source_id, title, source_ref, version, owner_id, license_or_exception,
                    ip_tag, machine_opt_out_status, allowed_ops, role_acl_json,
                    verbatim_output_cap, hr_excluded, last_deletion_test_at_ms, next_review_at_ms, created_at_ms
             FROM gov_rag_source_rights ORDER BY created_at_ms DESC",
        )?;
        let mut visible = Vec::new();
        let mut blocked = 0usize;
        for row in stmt.query_map([], |r| {
            let acl: String = r.get(9)?;
            Ok(GovRagSourceRightDto {
                source_id: r.get(0)?,
                title: r.get(1)?,
                source_ref: r.get(2)?,
                version: r.get(3)?,
                owner_id: r.get(4)?,
                license_or_exception: r.get(5)?,
                ip_tag: r.get(6)?,
                machine_opt_out_status: r.get(7)?,
                allowed_ops: r.get(8)?,
                role_acl: serde_json::from_str(&acl).unwrap_or_default(),
                verbatim_output_cap: r.get(10)?,
                hr_excluded: r.get::<_, i64>(11)? != 0,
                last_deletion_test_at_ms: r.get(12)?,
                next_review_at_ms: r.get(13)?,
                created_at_ms: r.get(14)?,
            })
        })? {
            let item = row?;
            if item.hr_excluded || item.ip_tag == "ip:subscription_read_only_blocked" || item.ip_tag == "ip:hr_excluded" {
                blocked += 1;
            } else {
                visible.push(item);
            }
        }
        Ok((visible, if include_blocked_meta_count { blocked } else { 0 }))
    }

    pub fn is_rag_source_blocked(&self, source_ref_or_id: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT 1 FROM gov_rag_source_rights
             WHERE (source_id = ?1 OR source_ref = ?1)
               AND (hr_excluded = 1 OR ip_tag IN ('ip:subscription_read_only_blocked', 'ip:hr_excluded'))
             LIMIT 1",
            params![source_ref_or_id],
            |_| Ok(true),
        )
        .unwrap_or(false)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_provider_account(
        &self,
        provider: &str,
        account_label: &str,
        account_tier: &str,
        credential_ref: &str,
        training_opt_out_verified: bool,
        retention_days: i64,
        access_scope: &str,
        transfer_countries: &str,
        contract_snapshot_evidence_id: &str,
    ) -> Result<GovProviderAccountDto> {
        let id = format!("pa_{}", Uuid::new_v4().simple());
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        conn.execute(
            "INSERT INTO gov_provider_accounts (
                account_id, provider, account_label, account_tier, credential_ref,
                training_opt_out_verified, retention_days, access_scope, transfer_countries,
                contract_snapshot_evidence_id, verified_at_ms, created_at_ms
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![
                id, provider, account_label, account_tier, credential_ref,
                if training_opt_out_verified { 1 } else { 0 }, retention_days,
                access_scope, transfer_countries, contract_snapshot_evidence_id,
                if training_opt_out_verified { Some(now) } else { None },
                now
            ],
        )?;
        Ok(GovProviderAccountDto {
            account_id: id,
            provider: provider.to_string(),
            account_label: account_label.to_string(),
            account_tier: account_tier.to_string(),
            credential_ref: credential_ref.to_string(),
            training_opt_out_verified,
            retention_days,
            access_scope: access_scope.to_string(),
            transfer_countries: transfer_countries.to_string(),
            contract_snapshot_evidence_id: contract_snapshot_evidence_id.to_string(),
            verified_at_ms: if training_opt_out_verified { Some(now) } else { None },
            created_at_ms: now,
        })
    }

    pub fn list_provider_accounts(&self) -> Result<Vec<GovProviderAccountDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("vault mutex poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT account_id, provider, account_label, account_tier, credential_ref,
                    training_opt_out_verified, retention_days, access_scope, transfer_countries,
                    contract_snapshot_evidence_id, verified_at_ms, created_at_ms
             FROM gov_provider_accounts ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(GovProviderAccountDto {
                account_id: r.get(0)?,
                provider: r.get(1)?,
                account_label: r.get(2)?,
                account_tier: r.get(3)?,
                credential_ref: r.get(4)?,
                training_opt_out_verified: r.get::<_, i64>(5)? != 0,
                retention_days: r.get(6)?,
                access_scope: r.get(7)?,
                transfer_countries: r.get(8)?,
                contract_snapshot_evidence_id: r.get(9)?,
                verified_at_ms: r.get(10)?,
                created_at_ms: r.get(11)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }
}

pub fn compute_passport_hash(p: &GovAgentPassportDto) -> Result<String> {
    let doc = serde_json::json!({
        "passport_id": p.passport_id,
        "system_id": p.system_id,
        "passport_version": p.passport_version,
        "p1_human": p.p1_human,
        "p2_prompt_goal": p.p2_prompt_goal,
        "p3_context_data_memory": p.p3_context_data_memory,
        "p4_skills": p.p4_skills,
        "p5_tools_mcp": p.p5_tools_mcp,
        "p6_orchestration": p.p6_orchestration,
        "p7_governance": p.p7_governance,
    });
    sha256_canonical_json(&doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(name: &str) -> VaultManager {
        let dir = std::env::temp_dir().join(format!("skillpass_gov_{name}_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        VaultManager::open(dir).unwrap()
    }

    #[test]
    fn seeds_72_controls_27_u27_79_tags_and_c250_pending_ruling() {
        let vm = temp_vault("seeds");
        let controls = vm.list_gov_controls(None, false).unwrap();
        assert_eq!(controls.len(), 72);
        assert_eq!(controls.iter().filter(|c| c.is_u27).count(), 27);
        assert!(controls.iter().all(|c| c.effectiveness_status == "UNVERIFIED"));

        let degraded = vm.list_gov_controls(None, true).unwrap();
        assert_eq!(degraded.iter().find(|c| c.control_code == "SEC-01").unwrap().effectiveness_status, "DEGRADED");
        assert_eq!(degraded.iter().find(|c| c.control_code == "DAT-05").unwrap().effectiveness_status, "DEGRADED");

        let tags = vm.list_gov_tags().unwrap();
        assert_eq!(tags.len(), 79);
        for t in &tags {
            let expected_prop = t.tag_id.starts_with("rdpa:D")
                || t.tag_id.starts_with("rdpa:P")
                || t.tag_id.starts_with("ip:")
                || (t.tag_id.starts_with("sector:") && t.tag_id != "sector:none");
            assert_eq!(t.propagates_upward, expected_prop, "unexpected propagates_upward for {}", t.tag_id);
        }

        let reqs = vm.list_gov_compliance_requirements().unwrap();
        let c250 = reqs.iter().find(|r| r.req_id == "req_eu_c250_25").unwrap();
        assert_eq!(c250.source_status, "PENDING_RULING");
        assert_ne!(c250.source_status, "JOG");
    }

    #[test]
    fn enforces_a5_prohibited_and_sandbox_readonly() {
        let vm = temp_vault("hard_stop");
        let mut req = CreateGovAiSystemReq {
            system_code: "SYS-A5".into(),
            system_name: "Unsafe A5".into(),
            system_type: "ai_agent".into(),
            intended_purpose: "test".into(),
            prohibited_uses: "".into(),
            business_owner_id: "u1".into(),
            technical_owner_id: "u2".into(),
            risk_owner_id: "u3".into(),
            vendor_name: "local".into(),
            hosting_type: "local".into(),
            deployment_regions: "EU".into(),
            enforcement_mode: "OBSERVE_ONLY".into(),
            lifecycle_status: "ACTIVE".into(),
            legacy_migration: false,
            ai_act_role: "deployer".into(),
            ai_act_category: "other_ai".into(),
            legal_band: serde_json::json!({}),
            r_level: "R0".into(),
            d_eff: "D0".into(),
            p_eff: "P0".into(),
            a_level: "A5".into(),
            reversibility_max: "Rev0".into(),
            ap_profile: "AP-1".into(),
            active_modules: vec![],
            has_email_mailbox: false,
        };
        assert!(vm.create_gov_ai_system(&req).unwrap_err().to_string().contains("GOV_HARD_STOP_A5"));

        req.a_level = "A1".into();
        req.ai_act_category = "prohibited".into();
        assert!(vm.create_gov_ai_system(&req).unwrap_err().to_string().contains("GOV_HARD_STOP_PROHIBITED"));

        req.ai_act_category = "other_ai".into();
        req.a_level = "A3".into();
        req.lifecycle_status = "SANDBOX_READONLY".into();
        assert!(vm.create_gov_ai_system(&req).unwrap_err().to_string().contains("GOV_SANDBOX_READONLY"));

        req.a_level = "A1".into();
        req.has_email_mailbox = true;
        let ok = vm.create_gov_ai_system(&req).unwrap();
        assert_eq!(ok.p_eff, "P4", "mailbox must force P4-capable");
    }

    #[test]
    fn enforces_raci_one_human_accountable_and_maker_checker() {
        let vm = temp_vault("raci");
        assert!(vm.assign_raci("system", "s1", "deploy", "ai-bot", "bot", "ai", "A", "D", "R1", "", "", "").is_err());
        vm.assign_raci("system", "s1", "deploy", "alice", "owner", "human", "A", "D", "R2", "alice", "bob", "carol").unwrap();
        assert!(vm.assign_raci("system", "s1", "deploy", "bob", "mgr", "human", "A", "D", "R2", "bob", "alice", "carol").is_err(), "second active A must fail");
        assert!(vm.assign_raci("system", "s1", "approve", "eve", "ops", "human", "R", "P", "R3", "eve", "eve", "bob").is_err(), "maker==approver on R3 must fail");
    }

    #[test]
    fn enforces_immutable_passport_and_tamper_hash() {
        let vm = temp_vault("passport");
        let sys = vm.create_gov_ai_system(&CreateGovAiSystemReq {
            system_code: "AG-1".into(),
            system_name: "Support Draft".into(),
            system_type: "ai_agent".into(),
            intended_purpose: "Draft replies".into(),
            prohibited_uses: "Auto-send".into(),
            business_owner_id: "u1".into(),
            technical_owner_id: "u2".into(),
            risk_owner_id: "u3".into(),
            vendor_name: "local".into(),
            hosting_type: "local".into(),
            deployment_regions: "EU".into(),
            enforcement_mode: "OBSERVE_ONLY".into(),
            lifecycle_status: "SANDBOX_READONLY".into(),
            legacy_migration: false,
            ai_act_role: "deployer".into(),
            ai_act_category: "transparency_art50".into(),
            legal_band: serde_json::json!({}),
            r_level: "R0".into(),
            d_eff: "D1".into(),
            p_eff: "P1".into(),
            a_level: "A2".into(),
            reversibility_max: "Rev1".into(),
            ap_profile: "AP-1".into(),
            active_modules: vec!["M-P".into()],
            has_email_mailbox: false,
        }).unwrap();
        let draft = vm.create_gov_passport_draft(
            &sys.system_id,
            "1.0.0",
            &serde_json::json!({ "b": 2, "a": 1 }),
            &serde_json::json!({ "goal": "draft" }),
            &serde_json::json!({ "d_eff": "D1", "p_eff": "P1" }),
            &serde_json::json!({}),
            &serde_json::json!({}),
            &serde_json::json!({ "max_iterations": 5 }),
            &serde_json::json!({ "ap_profile": "AP-1" }),
        ).unwrap();
        let pub_p = vm.publish_gov_passport_snapshot(&draft.passport_id, "sign_ref_1", "blake3_abc", 90).unwrap();
        assert_eq!(pub_p.certification_status, "ACTIVE");
        assert_eq!(pub_p.passport_hash.len(), 64);

        // Published row must be immutable via UPDATE and DELETE triggers.
        let conn = vm.conn.lock().unwrap();
        assert!(conn.execute("UPDATE gov_agent_passports SET passport_version = '9.9.9' WHERE passport_id = ?1", params![pub_p.passport_id]).is_err());
        assert!(conn.execute("DELETE FROM gov_agent_passports WHERE passport_id = ?1", params![pub_p.passport_id]).is_err());
    }

    #[test]
    fn enforces_downgrade_block_red_bin_check_and_ttl() {
        let vm = temp_vault("guards");
        vm.assign_gov_tag("ai_system", "s_downgrade", "rdpa:D3", "alice", None, None, None).unwrap();
        let err = vm.assign_gov_tag("ai_system", "s_downgrade", "rdpa:D1", "alice", None, None, None).unwrap_err();
        assert!(err.to_string().contains("GOV_DOWNGRADE_FORBIDDEN"));

        let ev = vm.add_gov_evidence("Anon proof", "DAT-06", "s_downgrade", "E3", "deadbeef", "local://ev", Some(90), false).unwrap();
        vm.assign_gov_tag("ai_system", "s_downgrade", "rdpa:D1", "alice", None, Some(&ev.evidence_id), Some("sign_1")).unwrap();

        // Red Bin CHECK(allow_training_use = 0)
        let rb = vm.quarantine_red_bin("s1", "sess_99", "evt_1", "hallucination", "bad output").unwrap();
        assert!(vm.is_red_bin_quarantined("sess_99"));
        let conn = vm.conn.lock().unwrap();
        assert!(conn.execute("UPDATE gov_red_bin_records SET allow_training_use = 1 WHERE red_bin_id = ?1", params![rb.red_bin_id]).is_err());
        drop(conn);

        // Exception TTL caps per profile AP-1..AP-4.
        assert!(vm.upsert_gov_control_implementation("GOV-01", "global", "AP-4", "I", "OBSERVE_ONLY", "NONE", "UNVERIFIED", None, Some("alice"), Some(15), Some("too long")).is_err());
        vm.upsert_gov_control_implementation("GOV-01", "global", "AP-4", "I", "OBSERVE_ONLY", "NONE", "UNVERIFIED", None, Some("alice"), Some(14), Some("ok")).unwrap();

        // Locked decision log immutability + clone.
        let dl = vm.create_decision_log("Test DL", "gate:yellow_consult", &serde_json::json!({}), "p", "d", "l", "t", "h", "c", "e", "o", true, "alice").unwrap();
        let conn = vm.conn.lock().unwrap();
        assert!(conn.execute("UPDATE gov_decision_logs SET title = 'hacked' WHERE log_id = ?1", params![dl.log_id]).is_err());
        drop(conn);
        let cloned = vm.clone_decision_log(&dl.log_id, "bob").unwrap();
        assert_eq!(cloned.version, 2);
        assert!(!cloned.locked_after_gate);
    }

    #[test]
    fn enforces_rag_anti_oracle_filtering() {
        let vm = temp_vault("rag");
        vm.upsert_rag_source_right("Public Guide", "doc://public", "1.0", "u1", "own", "ip:own_cleared", "CHECKED", "read", &[], 300, false).unwrap();
        vm.upsert_rag_source_right("Secret Salary Sheet", "doc://hr", "1.0", "u1", "none", "ip:hr_excluded", "BLOCKED", "none", &[], 0, true).unwrap();
        let (visible, blocked_cnt) = vm.list_rag_source_rights_safe(false).unwrap();
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].title, "Public Guide");
        assert_eq!(blocked_cnt, 0);
        assert!(vm.is_rag_source_blocked("doc://hr"));
    }
}
