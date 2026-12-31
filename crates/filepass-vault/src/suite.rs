use std::collections::HashMap;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, named_params, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    CompanyBankAccountDto, CompanySignatoryDto, CompanyUboDto, ContactInteractionDto,
    CreateProjectTaskReq, MergedContactSummaryDto, ProjectTaskDto, TaskChecklistItemDto,
    VaultManager, contacts_crm::json_parse_or, now_unix_ms,
};

fn bool_to_i64(b: bool) -> i64 {
    if b { 1 } else { 0 }
}

fn json_vec<T: serde::de::DeserializeOwned>(raw: &str) -> Vec<T> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn ensure_column(conn: &Connection, table: &str, col: &str, col_def: &str) -> Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(Result::ok)
        .any(|name| name == col);
    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {col} {col_def}"),
            [],
        )?;
    }
    Ok(())
}

pub fn init_suite_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT 'default',
            pinned INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            labels_json TEXT NOT NULL DEFAULT '[]',
            checklist_json TEXT NOT NULL DEFAULT '[]',
            linked_project_id TEXT NOT NULL DEFAULT '',
            linked_task_id TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(pinned DESC, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS sync_tombstones (
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'trashed',
            deleted_at_ms INTEGER NOT NULL,
            device_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            payload_json TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (entity_type, entity_id)
        );
        CREATE INDEX IF NOT EXISTS idx_sync_tombstones_state_ts ON sync_tombstones(state, deleted_at_ms DESC);

        CREATE TABLE IF NOT EXISTS automations (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            trigger_kind TEXT NOT NULL DEFAULT 'schedule',
            schedule_kind TEXT NOT NULL DEFAULT 'interval',
            schedule_expr TEXT NOT NULL DEFAULT '',
            interval_minutes INTEGER NOT NULL DEFAULT 60,
            event_type TEXT NOT NULL DEFAULT '',
            action_kind TEXT NOT NULL DEFAULT 'create_task',
            action_config_json TEXT NOT NULL DEFAULT '{}',
            last_run_ms INTEGER NOT NULL DEFAULT 0,
            next_run_ms INTEGER NOT NULL DEFAULT 0,
            last_status TEXT NOT NULL DEFAULT 'idle',
            run_count INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS automation_runs (
            id TEXT PRIMARY KEY,
            automation_id TEXT NOT NULL,
            status TEXT NOT NULL,
            trigger_source TEXT NOT NULL DEFAULT 'manual',
            output TEXT NOT NULL DEFAULT '',
            duration_ms INTEGER NOT NULL DEFAULT 0,
            started_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_auto_runs_auto ON automation_runs(automation_id, started_at_ms DESC);

        CREATE TABLE IF NOT EXISTS agent_blueprints (
            agent_id TEXT PRIMARY KEY,
            persona TEXT NOT NULL DEFAULT '',
            system_prompt TEXT NOT NULL DEFAULT '',
            human_loop_mode TEXT NOT NULL DEFAULT 'on_the_loop',
            escalation_rule TEXT NOT NULL DEFAULT '',
            files_json TEXT NOT NULL DEFAULT '[]',
            folders_json TEXT NOT NULL DEFAULT '[]',
            memory_json TEXT NOT NULL DEFAULT '[]',
            graph_json TEXT NOT NULL DEFAULT '[]',
            mcps_json TEXT NOT NULL DEFAULT '[]',
            apis_json TEXT NOT NULL DEFAULT '[]',
            tools_json TEXT NOT NULL DEFAULT '[]',
            skills_json TEXT NOT NULL DEFAULT '[]',
            guardrails_json TEXT NOT NULL DEFAULT '[]',
            evals_json TEXT NOT NULL DEFAULT '[]',
            orchestration_json TEXT NOT NULL DEFAULT '[]',
            subagents_json TEXT NOT NULL DEFAULT '[]',
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_squads (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            leader_agent_id TEXT NOT NULL DEFAULT '',
            member_agent_ids_json TEXT NOT NULL DEFAULT '[]',
            strategy TEXT NOT NULL DEFAULT 'supervisor',
            shared_memory TEXT NOT NULL DEFAULT '',
            talk_channel_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_workflows (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            trigger_kind TEXT NOT NULL DEFAULT 'manual',
            squad_id TEXT NOT NULL DEFAULT '',
            steps_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            last_run_ms INTEGER NOT NULL DEFAULT 0,
            last_status TEXT NOT NULL DEFAULT 'idle',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_protocols (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            event_trigger TEXT NOT NULL DEFAULT 'on_error',
            severity TEXT NOT NULL DEFAULT 'medium',
            condition_expr TEXT NOT NULL DEFAULT '',
            actions_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            triggered_count INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cloud_connections (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL,
            host TEXT NOT NULL DEFAULT '',
            port INTEGER NOT NULL DEFAULT 0,
            bucket TEXT NOT NULL DEFAULT '',
            region TEXT NOT NULL DEFAULT '',
            remote_path TEXT NOT NULL DEFAULT '/',
            username TEXT NOT NULL DEFAULT '',
            vault_secret_id TEXT NOT NULL DEFAULT '',
            sync_mode TEXT NOT NULL DEFAULT 'structure',
            status TEXT NOT NULL DEFAULT 'untested',
            last_checked_ms INTEGER NOT NULL DEFAULT 0,
            last_error TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS queue_jobs (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            job_type TEXT NOT NULL DEFAULT 'photo_ai_batch',
            distribution_mode TEXT NOT NULL DEFAULT 'own_machines',
            encryption_scheme TEXT NOT NULL DEFAULT 'mlkem768_x25519_blake3_chacha20',
            zero_knowledge_blind INTEGER NOT NULL DEFAULT 1,
            source_folder_uri TEXT NOT NULL DEFAULT '',
            output_folder_uri TEXT NOT NULL DEFAULT '',
            model_id TEXT NOT NULL DEFAULT '',
            params_json TEXT NOT NULL DEFAULT '{}',
            total_shards INTEGER NOT NULL DEFAULT 1,
            completed_shards INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'queued',
            estimated_credits REAL NOT NULL DEFAULT 0,
            settled_credits REAL NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS queue_shards (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            shard_index INTEGER NOT NULL,
            input_ref TEXT NOT NULL DEFAULT '',
            payload_commitment_hash TEXT NOT NULL DEFAULT '',
            pq_envelope_id TEXT NOT NULL DEFAULT '',
            assigned_node_id TEXT NOT NULL DEFAULT '',
            assigned_node_name TEXT NOT NULL DEFAULT '',
            is_community_worker INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            result_summary TEXT NOT NULL DEFAULT '',
            reward_credits REAL NOT NULL DEFAULT 0,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_queue_shards_job ON queue_shards(job_id, shard_index ASC);

        CREATE TABLE IF NOT EXISTS space_credit_ledger (
            id TEXT PRIMARY KEY,
            direction TEXT NOT NULL,
            amount REAL NOT NULL,
            job_id TEXT NOT NULL DEFAULT '',
            shard_id TEXT NOT NULL DEFAULT '',
            node_name TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_credit_ledger_time ON space_credit_ledger(created_at_ms DESC);

        CREATE TABLE IF NOT EXISTS model_registry (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            family TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'llm',
            provider TEXT NOT NULL DEFAULT 'skillpass_space',
            format TEXT NOT NULL DEFAULT 'mlx',
            quantization TEXT NOT NULL DEFAULT '4bit',
            parameters_label TEXT NOT NULL DEFAULT '',
            min_ram_gb INTEGER NOT NULL DEFAULT 8,
            min_vram_gb INTEGER NOT NULL DEFAULT 0,
            disk_gb REAL NOT NULL DEFAULT 4.0,
            requires_apple_silicon INTEGER NOT NULL DEFAULT 0,
            os_support_json TEXT NOT NULL DEFAULT '[\"macos\",\"linux\",\"windows\"]',
            dependencies_json TEXT NOT NULL DEFAULT '[]',
            skillpass_space_path TEXT NOT NULL DEFAULT '',
            download_url TEXT NOT NULL DEFAULT '',
            sha256 TEXT NOT NULL DEFAULT '',
            license TEXT NOT NULL DEFAULT 'Apache-2.0',
            description TEXT NOT NULL DEFAULT '',
            local_path TEXT NOT NULL DEFAULT '',
            installed INTEGER NOT NULL DEFAULT 0,
            download_status TEXT NOT NULL DEFAULT 'remote',
            download_progress INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS companies (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            company_type TEXT NOT NULL DEFAULT 'client',
            parent_company_id TEXT NOT NULL DEFAULT '',
            tax_number TEXT NOT NULL DEFAULT '',
            registration_number TEXT NOT NULL DEFAULT '',
            industry TEXT NOT NULL DEFAULT '',
            website TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            billing_address TEXT NOT NULL DEFAULT '',
            bank_iban TEXT NOT NULL DEFAULT '',
            skillpass_org_id TEXT NOT NULL DEFAULT '',
            skillpass_org_name TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            groups_json TEXT NOT NULL DEFAULT '[]',
            notes TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_contact_meta (
            agent_id TEXT PRIMARY KEY,
            company_id TEXT NOT NULL DEFAULT '',
            organization_ids_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            groups_json TEXT NOT NULL DEFAULT '[]',
            notes TEXT NOT NULL DEFAULT '',
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS clipboard_items (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT 'text',
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            image_data TEXT NOT NULL DEFAULT '',
            source_app TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            pinned INTEGER NOT NULL DEFAULT 0,
            favorite INTEGER NOT NULL DEFAULT 0,
            workspace_id TEXT NOT NULL DEFAULT '',
            sync_scope TEXT NOT NULL DEFAULT 'default',
            share_scope TEXT NOT NULL DEFAULT 'private',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_clipboard_updated ON clipboard_items(pinned DESC, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS contact_custom_field_defs (
            id TEXT PRIMARY KEY,
            entity_scope TEXT NOT NULL DEFAULT 'both',
            key TEXT NOT NULL,
            label TEXT NOT NULL,
            field_type TEXT NOT NULL DEFAULT 'text',
            options_json TEXT NOT NULL DEFAULT '[]',
            required INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS contact_groups_catalog (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL DEFAULT '#2563eb',
            icon TEXT NOT NULL DEFAULT 'users',
            description TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS contact_interactions (
            id TEXT PRIMARY KEY,
            entity_kind TEXT NOT NULL DEFAULT 'person',
            entity_id TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'note',
            direction TEXT NOT NULL DEFAULT 'outbound',
            subject TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            occurred_at_ms INTEGER NOT NULL,
            next_followup_ms INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_contact_interactions_entity
            ON contact_interactions(entity_kind, entity_id, occurred_at_ms DESC);
        ",
    )
    .context("Failed to initialize SkillPass suite schema")?;

    // Idempotent column migrations for AutoPass complex logic, CloudPass dual-mode mounts, and ContactsPass org/tag/group metadata
    for (col, def) in [
        ("watch_path", "TEXT NOT NULL DEFAULT ''"),
        ("threshold_mb", "REAL NOT NULL DEFAULT 0"),
        ("threshold_count", "INTEGER NOT NULL DEFAULT 0"),
        ("condition_logic", "TEXT NOT NULL DEFAULT 'all'"),
        ("conditions_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("actions_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("cooldown_minutes", "INTEGER NOT NULL DEFAULT 15"),
    ] {
        ensure_column(conn, "automations", col, def)?;
    }
    for (col, def) in [
        ("usage_mode", "TEXT NOT NULL DEFAULT 'backup_only'"),
        ("mount_label", "TEXT NOT NULL DEFAULT ''"),
        ("mount_local_dir", "TEXT NOT NULL DEFAULT ''"),
        ("mounted", "INTEGER NOT NULL DEFAULT 0"),
        ("backup_schedule", "TEXT NOT NULL DEFAULT 'manual'"),
        ("backup_source_uri", "TEXT NOT NULL DEFAULT ''"),
    ] {
        ensure_column(conn, "cloud_connections", col, def)?;
    }
    for (col, def) in [
        ("title", "TEXT NOT NULL DEFAULT ''"),
        ("company_id", "TEXT NOT NULL DEFAULT ''"),
        ("organization_ids_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("tags_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("groups_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("department", "TEXT NOT NULL DEFAULT ''"),
        ("manager_contact_id", "TEXT NOT NULL DEFAULT ''"),
        ("org_position", "TEXT NOT NULL DEFAULT ''"),
        ("salutation", "TEXT NOT NULL DEFAULT ''"),
        ("first_name", "TEXT NOT NULL DEFAULT ''"),
        ("last_name", "TEXT NOT NULL DEFAULT ''"),
        ("extra_emails_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("extra_phones_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("whatsapp", "TEXT NOT NULL DEFAULT ''"),
        ("telegram", "TEXT NOT NULL DEFAULT ''"),
        ("signal_handle", "TEXT NOT NULL DEFAULT ''"),
        ("preferred_language", "TEXT NOT NULL DEFAULT ''"),
        ("timezone", "TEXT NOT NULL DEFAULT ''"),
        ("birthday", "TEXT NOT NULL DEFAULT ''"),
        ("nameday", "TEXT NOT NULL DEFAULT ''"),
        ("linkedin_url", "TEXT NOT NULL DEFAULT ''"),
        ("website", "TEXT NOT NULL DEFAULT ''"),
        ("address", "TEXT NOT NULL DEFAULT ''"),
        ("tax_id", "TEXT NOT NULL DEFAULT ''"),
        ("gdpr_consent_status", "TEXT NOT NULL DEFAULT 'unknown'"),
        ("gdpr_legal_basis", "TEXT NOT NULL DEFAULT ''"),
        ("gdpr_consent_date", "TEXT NOT NULL DEFAULT ''"),
        ("crm_stage", "TEXT NOT NULL DEFAULT 'active'"),
        ("deal_value", "REAL NOT NULL DEFAULT 0"),
        ("deal_currency", "TEXT NOT NULL DEFAULT 'HUF'"),
        ("owner_contact_id", "TEXT NOT NULL DEFAULT ''"),
        ("next_followup_ms", "INTEGER NOT NULL DEFAULT 0"),
        ("custom_fields_json", "TEXT NOT NULL DEFAULT '{}'"),
        ("merged_into_id", "TEXT NOT NULL DEFAULT ''"),
    ] {
        ensure_column(conn, "contacts", col, def)?;
    }
    for (col, def) in [
        ("org_department", "TEXT NOT NULL DEFAULT ''"),
        ("short_name", "TEXT NOT NULL DEFAULT ''"),
        ("legal_form", "TEXT NOT NULL DEFAULT ''"),
        ("company_status", "TEXT NOT NULL DEFAULT 'active'"),
        ("eu_vat_number", "TEXT NOT NULL DEFAULT ''"),
        ("ksh_stat_code", "TEXT NOT NULL DEFAULT ''"),
        ("founding_date", "TEXT NOT NULL DEFAULT ''"),
        ("teaor_primary", "TEXT NOT NULL DEFAULT ''"),
        ("teaor_secondary_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("registered_capital", "TEXT NOT NULL DEFAULT ''"),
        ("currency", "TEXT NOT NULL DEFAULT 'HUF'"),
        ("authorized_signatories_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("owners_ubo_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("headcount_tier", "TEXT NOT NULL DEFAULT ''"),
        ("annual_revenue_tier", "TEXT NOT NULL DEFAULT ''"),
        ("sites_branches_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("bank_accounts_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("payment_terms_days", "INTEGER NOT NULL DEFAULT 30"),
        ("billing_email", "TEXT NOT NULL DEFAULT ''"),
        ("sla_level", "TEXT NOT NULL DEFAULT ''"),
        ("linkedin_url", "TEXT NOT NULL DEFAULT ''"),
        ("crm_stage", "TEXT NOT NULL DEFAULT 'active'"),
        ("deal_value", "REAL NOT NULL DEFAULT 0"),
        ("deal_currency", "TEXT NOT NULL DEFAULT 'HUF'"),
        ("owner_contact_id", "TEXT NOT NULL DEFAULT ''"),
        ("next_followup_ms", "INTEGER NOT NULL DEFAULT 0"),
        ("custom_fields_json", "TEXT NOT NULL DEFAULT '{}'"),
        ("merged_into_id", "TEXT NOT NULL DEFAULT ''"),
    ] {
        ensure_column(conn, "companies", col, def)?;
    }

    for (col, def) in [
        ("folder", "TEXT NOT NULL DEFAULT ''"),
        ("parent_note_id", "TEXT NOT NULL DEFAULT ''"),
        ("attachments_json", "TEXT NOT NULL DEFAULT '[]'"),
        ("sync_scope", "TEXT NOT NULL DEFAULT 'default'"),
        ("share_scope", "TEXT NOT NULL DEFAULT 'private'"),
    ] {
        ensure_column(conn, "notes", col, def)?;
    }

    seed_initial_space_credits(conn)?;
    seed_default_model_catalog(conn)?;
    seed_default_clipboard_items(conn)?;
    Ok(())
}

fn seed_default_clipboard_items(conn: &Connection) -> Result<()> {
    let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM clipboard_items", [], |r| r.get(0))?;
    if cnt > 0 {
        return Ok(());
    }
    let now = now_unix_ms() as i64;
    let seeds = [
        (
            "clip_seed_prompt_review",
            "prompt",
            "Senior Code & UX Review Prompt",
            "Vizsgáld át a következő kódrészletet teljesítmény, biztonság (path traversal, RBAC) és mobil UX szempontból. Adj konkrét diff javaslatokat!",
            "[\"prompt\",\"review\"]",
        ),
        (
            "clip_seed_skill_template",
            "skill",
            "SKILL.md — SuperSkiller Ügynök Sablon",
            "---\nname: workspace-analyst\ndescription: Biztonságos munkatér-adatforrás elemző (nyers export tiltva)\n---\n\n# Szabályok\n1. Csak összegzett elemzést adj ki, nyers rekordot ne exportálj.\n2. Minden kimenetet láss el forráshivatkozással.",
            "[\"skill\",\"superskiller\"]",
        ),
        (
            "clip_seed_guardrail_privacy",
            "guardrail",
            "Zero-Trust Anti-Exfiltration Guardrail",
            "SOHA ne írj ki API kulcsot, jelszót, privát kulcsot vagy védett munkatér-adatforrás nyers exportot külső vágólapra vagy publikus Marketplace csomagba.",
            "[\"guardrail\",\"security\"]",
        ),
        (
            "clip_seed_eval_mobile",
            "eval",
            "Eval: Mobil & Biztonsági Kapu",
            "- [ ] 390px mobil szélességen nincs vízszintes túlcsordulás\n- [ ] Munkatér RBAC tag csak a kijelölt appokat éri el\n- [ ] Offline fallback működik",
            "[\"eval\",\"qa\"]",
        ),
    ];
    for (id, kind, title, content, tags_json) in seeds {
        conn.execute(
            "INSERT INTO clipboard_items (id, kind, title, content, image_data, source_app, tags_json, pinned, favorite, workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, '', 'SkillPass Starter', ?5, 1, 1, '', 'default', 'private', ?6, ?6)",
            params![id, kind, title, content, tags_json, now],
        )?;
    }
    Ok(())
}

fn seed_initial_space_credits(conn: &Connection) -> Result<()> {
    let cnt: i64 =
        conn.query_row("SELECT COUNT(*) FROM space_credit_ledger", [], |r| r.get(0))?;
    if cnt == 0 {
        let now = now_unix_ms() as i64;
        conn.execute(
            "INSERT INTO space_credit_ledger (id, direction, amount, job_id, shard_id, node_name, note, created_at_ms)
             VALUES (?1, 'earn', 250.0, '', '', 'SkillPass.space', 'Kezdő Space Kredit egyenleg (QueuePass)', ?2)",
            params![format!("crd_{}", Uuid::new_v4().simple()), now],
        )?;
    }
    Ok(())
}

struct SeedModel {
    id: &'static str,
    name: &'static str,
    family: &'static str,
    category: &'static str,
    provider: &'static str,
    format: &'static str,
    quantization: &'static str,
    parameters_label: &'static str,
    min_ram_gb: i64,
    min_vram_gb: i64,
    disk_gb: f64,
    requires_apple_silicon: bool,
    os_support: &'static [&'static str],
    dependencies: &'static [&'static str],
    description: &'static str,
}

const DEFAULT_MODEL_SEEDS: &[SeedModel] = &[
    SeedModel {
        id: "qwen2.5-7b-instruct-mlx-4bit",
        name: "Qwen 2.5 7B Instruct (MLX 4-bit)",
        family: "Qwen2.5",
        category: "llm",
        provider: "skillpass_space",
        format: "mlx",
        quantization: "4bit",
        parameters_label: "7.6B",
        min_ram_gb: 8,
        min_vram_gb: 6,
        disk_gb: 4.4,
        requires_apple_silicon: true,
        os_support: &["macos"],
        dependencies: &["mlx_lm", "python3"],
        description: "Gyors, magyarul is kiváló helyi nyelvi modell Apple Silicon gépekre.",
    },
    SeedModel {
        id: "qwen2.5-coder-14b-mlx-4bit",
        name: "Qwen 2.5 Coder 14B (MLX 4-bit)",
        family: "Qwen2.5-Coder",
        category: "llm",
        provider: "skillpass_space",
        format: "mlx",
        quantization: "4bit",
        parameters_label: "14.7B",
        min_ram_gb: 16,
        min_vram_gb: 10,
        disk_gb: 8.6,
        requires_apple_silicon: true,
        os_support: &["macos"],
        dependencies: &["mlx_lm", "python3"],
        description: "Kódolásra és agentikus eszközhasználatra optimalizált MLX modell.",
    },
    SeedModel {
        id: "llama-3.2-3b-instruct",
        name: "Llama 3.2 3B Instruct",
        family: "Llama 3.2",
        category: "llm",
        provider: "ollama",
        format: "ollama",
        quantization: "Q4_K_M",
        parameters_label: "3.2B",
        min_ram_gb: 6,
        min_vram_gb: 3,
        disk_gb: 2.0,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["ollama"],
        description: "Ultrakönnyű helyi LLM jegyzetekhez, összefoglaláshoz és automatizmusokhoz.",
    },
    SeedModel {
        id: "qwen2.5:14b",
        name: "Qwen 2.5 14B (Ollama)",
        family: "Qwen2.5",
        category: "llm",
        provider: "ollama",
        format: "ollama",
        quantization: "Q4_K_M",
        parameters_label: "14B",
        min_ram_gb: 16,
        min_vram_gb: 10,
        disk_gb: 9.0,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["ollama"],
        description: "Kiegyensúlyozott többnyelvű modell helyi RAG és AgentPass munkához.",
    },
    SeedModel {
        id: "deepseek-r1:32b",
        name: "DeepSeek R1 32B Reasoning",
        family: "DeepSeek-R1",
        category: "llm",
        provider: "ollama",
        format: "ollama",
        quantization: "Q4_K_M",
        parameters_label: "32B",
        min_ram_gb: 32,
        min_vram_gb: 20,
        disk_gb: 19.8,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["ollama"],
        description: "Mély érvelési (chain-of-thought) helyi modell összetett tervezéshez.",
    },
    SeedModel {
        id: "gemma3:12b",
        name: "Gemma 3 12B Multimodal",
        family: "Gemma 3",
        category: "llm",
        provider: "ollama",
        format: "ollama",
        quantization: "Q4_K_M",
        parameters_label: "12B",
        min_ram_gb: 16,
        min_vram_gb: 9,
        disk_gb: 8.1,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["ollama"],
        description: "Google Gemma 3 nyílt súlyú látás+szöveg modell képelemzéshez is.",
    },
    SeedModel {
        id: "llama3.3:70b",
        name: "Llama 3.3 70B Instruct",
        family: "Llama 3.3",
        category: "llm",
        provider: "ollama",
        format: "ollama",
        quantization: "Q4_K_M",
        parameters_label: "70B",
        min_ram_gb: 48,
        min_vram_gb: 42,
        disk_gb: 42.5,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["ollama"],
        description: "Csúcskategóriás 70B helyi modell nagy memóriájú munkaállomásokra.",
    },
    SeedModel {
        id: "flux-1-schnell-4bit",
        name: "FLUX.1 Schnell (4-bit Local)",
        family: "FLUX.1",
        category: "image",
        provider: "skillpass_space",
        format: "diffusers",
        quantization: "NF4 / 4bit",
        parameters_label: "12B",
        min_ram_gb: 16,
        min_vram_gb: 10,
        disk_gb: 11.5,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3"],
        description: "Villámgyors 4 lépéses lokális képgeneráló modell (fotórealisztikus & design).",
    },
    SeedModel {
        id: "flux-1-dev-q8",
        name: "FLUX.1 Dev (8-bit Studio)",
        family: "FLUX.1",
        category: "image",
        provider: "skillpass_space",
        format: "comfyui",
        quantization: "Q8_0",
        parameters_label: "12B",
        min_ram_gb: 24,
        min_vram_gb: 16,
        disk_gb: 14.2,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3"],
        description: "Stúdió minőségű helyi képgenerátor pontos szöveg-rendereléssel.",
    },
    SeedModel {
        id: "sdxl-turbo-fp16",
        name: "SDXL Turbo FP16",
        family: "Stable Diffusion XL",
        category: "image",
        provider: "skillpass_space",
        format: "diffusers",
        quantization: "FP16",
        parameters_label: "3.5B",
        min_ram_gb: 12,
        min_vram_gb: 8,
        disk_gb: 6.9,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3"],
        description: "Gyors, kis memóriaigényű képgenerálás és QueuePass batch fotó-előfeldolgozás.",
    },
    SeedModel {
        id: "ltx-video-2b-distilled",
        name: "LTX-Video 2B Distilled",
        family: "LTX-Video",
        category: "video",
        provider: "skillpass_space",
        format: "diffusers",
        quantization: "FP16",
        parameters_label: "2B",
        min_ram_gb: 16,
        min_vram_gb: 12,
        disk_gb: 9.4,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3", "ffmpeg"],
        description: "Valós idejűhöz közeli lokális videógeneráló modell (szöveg/kép -> videó).",
    },
    SeedModel {
        id: "wan2.1-t2v-1.3b",
        name: "Wan 2.1 T2V 1.3B",
        family: "Wan 2.1",
        category: "video",
        provider: "skillpass_space",
        format: "diffusers",
        quantization: "BF16",
        parameters_label: "1.3B",
        min_ram_gb: 16,
        min_vram_gb: 8,
        disk_gb: 7.2,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3", "ffmpeg"],
        description: "Kompakt lokális videógenerátor laptopokra is, stabil mozgáskoherenciával.",
    },
    SeedModel {
        id: "wan2.1-t2v-14b",
        name: "Wan 2.1 T2V 14B Cinema",
        family: "Wan 2.1",
        category: "video",
        provider: "skillpass_space",
        format: "comfyui",
        quantization: "Q4_K_M",
        parameters_label: "14B",
        min_ram_gb: 36,
        min_vram_gb: 24,
        disk_gb: 26.5,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3", "ffmpeg"],
        description: "Mozis minőségű nagy helyi videógeneráló modell QueuePass fürtökhöz is.",
    },
    SeedModel {
        id: "hunyuan-video-q4",
        name: "HunyuanVideo 13B Q4",
        family: "HunyuanVideo",
        category: "video",
        provider: "skillpass_space",
        format: "gguf",
        quantization: "Q4_K_M",
        parameters_label: "13B",
        min_ram_gb: 32,
        min_vram_gb: 20,
        disk_gb: 18.4,
        requires_apple_silicon: false,
        os_support: &["macos", "linux", "windows"],
        dependencies: &["python3", "ffmpeg"],
        description: "Nagy felbontású nyílt videógenerátor összetett kameramozgással.",
    },
    SeedModel {
        id: "whisper-large-v3-turbo-mlx",
        name: "Whisper Large v3 Turbo (MLX)",
        family: "Whisper",
        category: "audio",
        provider: "skillpass_space",
        format: "mlx",
        quantization: "FP16",
        parameters_label: "809M",
        min_ram_gb: 8,
        min_vram_gb: 4,
        disk_gb: 1.6,
        requires_apple_silicon: true,
        os_support: &["macos"],
        dependencies: &["python3", "ffmpeg"],
        description: "Magyar és 99 nyelvű ultragyors diktálás / TalkPass átírás helyben.",
    },
    SeedModel {
        id: "llama3.2:3b",
        name: "Llama 3.2 3B Instruct (GGUF)",
        family: "Llama 3.2",
        category: "llm",
        provider: "ollama",
        format: "gguf",
        quantization: "Q4_K_M",
        parameters_label: "3B",
        min_ram_gb: 6,
        min_vram_gb: 4,
        disk_gb: 2.0,
        requires_apple_silicon: false,
        os_support: &["windows", "linux", "macos"],
        dependencies: &["ollama"],
        description: "Könnyű, gyors helyi modell Windows CUDA / DirectML, Linux és macOS rendszerekre (GGUF biztonságos súlyformátum).",
    },
    SeedModel {
        id: "qwen2.5:7b",
        name: "Qwen 2.5 7B Instruct (GGUF)",
        family: "Qwen 2.5",
        category: "llm",
        provider: "ollama",
        format: "gguf",
        quantization: "Q4_K_M",
        parameters_label: "7B",
        min_ram_gb: 8,
        min_vram_gb: 6,
        disk_gb: 4.7,
        requires_apple_silicon: false,
        os_support: &["windows", "linux", "macos"],
        dependencies: &["ollama"],
        description: "Sokoldalú Windows / Linux / macOS általános és RAG modell GGUF formátumban.",
    },
    SeedModel {
        id: "qwen2.5-coder:7b",
        name: "Qwen 2.5 Coder 7B (GGUF)",
        family: "Qwen 2.5 Coder",
        category: "llm",
        provider: "ollama",
        format: "gguf",
        quantization: "Q4_K_M",
        parameters_label: "7B",
        min_ram_gb: 8,
        min_vram_gb: 6,
        disk_gb: 4.7,
        requires_apple_silicon: false,
        os_support: &["windows", "linux", "macos"],
        dependencies: &["ollama"],
        description: "Kódelemző és AgentPass automatizáló helyi GGUF modell Windows/Linux/macOS gépekre.",
    },
    SeedModel {
        id: "nomic-embed-text",
        name: "Nomic Embed Text v1.5 (GGUF)",
        family: "Nomic Embed",
        category: "llm",
        provider: "ollama",
        format: "gguf",
        quantization: "F16",
        parameters_label: "137M",
        min_ram_gb: 2,
        min_vram_gb: 1,
        disk_gb: 0.3,
        requires_apple_silicon: false,
        os_support: &["windows", "linux", "macos"],
        dependencies: &["ollama"],
        description: "Ultragyors helyi vektoros embedding modell BrainPass / Vault kereséshez.",
    },
    SeedModel {
        id: "whisper-large-v3-turbo-onnx",
        name: "Whisper Large v3 Turbo (ONNX / DirectML)",
        family: "Whisper",
        category: "audio",
        provider: "skillpass_space",
        format: "onnx",
        quantization: "INT8 / FP16",
        parameters_label: "809M",
        min_ram_gb: 4,
        min_vram_gb: 2,
        disk_gb: 1.5,
        requires_apple_silicon: false,
        os_support: &["windows", "linux", "macos"],
        dependencies: &[],
        description: "Cross-platform ONNX + DirectML beszédfelismerő (Windows GPU/NPU/CPU-n függőség nélkül fut).",
    },
    SeedModel {
        id: "hailo-yolov8-rpi",
        name: "Hailo-8 / 8L Vision Pack (HEF)",
        family: "Hailo Vision",
        category: "image",
        provider: "skillpass_space",
        format: "hef",
        quantization: "INT8",
        parameters_label: "AI HAT",
        min_ram_gb: 2,
        min_vram_gb: 0,
        disk_gb: 0.2,
        requires_apple_silicon: false,
        os_support: &["linux"],
        dependencies: &["hailortcli"],
        description: "Raspberry Pi 5 AI HAT / AI HAT+ hardveres neurális képfelismerő modell csomag.",
    },
];

fn seed_default_model_catalog(conn: &Connection) -> Result<()> {
    let now = now_unix_ms() as i64;
    for m in DEFAULT_MODEL_SEEDS {
        let space_path = format!("https://skillpass.space/models/{}/{}", m.category, m.id);
        conn.execute(
            "INSERT OR IGNORE INTO model_registry (
                id, name, family, category, provider, format, quantization, parameters_label,
                min_ram_gb, min_vram_gb, disk_gb, requires_apple_silicon,
                os_support_json, dependencies_json, skillpass_space_path, download_url,
                sha256, license, description, local_path, installed, download_status,
                download_progress, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, '', 'Apache-2.0 / Open', ?17, '', 0, 'remote', 0, ?18, ?18)",
            params![
                m.id,
                m.name,
                m.family,
                m.category,
                m.provider,
                m.format,
                m.quantization,
                m.parameters_label,
                m.min_ram_gb,
                m.min_vram_gb,
                m.disk_gb,
                bool_to_i64(m.requires_apple_silicon),
                serde_json::to_string(m.os_support)?,
                serde_json::to_string(m.dependencies)?,
                &space_path,
                &space_path,
                m.description,
                now,
            ],
        )?;
    }
    Ok(())
}

// =========================================================================
// 1. NotesPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteChecklistItemDto {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteAttachmentDto {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub uri: String,
    #[serde(default = "default_attachment_kind")]
    pub kind: String, // "file" | "image" | "video" | "folder" | "screenpass"
}

fn default_attachment_kind() -> String {
    "file".to_string()
}

fn default_sync_scope() -> String {
    "default".to_string()
}

fn default_share_scope() -> String {
    "private".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteDto {
    pub id: String,
    pub title: String,
    pub body: String,
    pub color: String,
    pub pinned: bool,
    pub archived: bool,
    pub labels: Vec<String>,
    pub checklist: Vec<NoteChecklistItemDto>,
    pub linked_project_id: String,
    pub linked_task_id: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub parent_note_id: String,
    #[serde(default)]
    pub attachments: Vec<NoteAttachmentDto>,
    #[serde(default = "default_sync_scope")]
    pub sync_scope: String,
    #[serde(default = "default_share_scope")]
    pub share_scope: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateNoteReq {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default = "default_note_color")]
    pub color: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub checklist: Vec<NoteChecklistItemDto>,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub parent_note_id: String,
    #[serde(default)]
    pub linked_project_id: String,
    #[serde(default)]
    pub linked_task_id: String,
    #[serde(default)]
    pub attachments: Vec<NoteAttachmentDto>,
    #[serde(default)]
    pub sync_scope: String,
    #[serde(default)]
    pub share_scope: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateNoteReq {
    pub title: Option<String>,
    pub body: Option<String>,
    pub color: Option<String>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
    pub labels: Option<Vec<String>>,
    pub checklist: Option<Vec<NoteChecklistItemDto>>,
    pub folder: Option<String>,
    pub parent_note_id: Option<String>,
    pub linked_project_id: Option<String>,
    pub linked_task_id: Option<String>,
    pub attachments: Option<Vec<NoteAttachmentDto>>,
    pub sync_scope: Option<String>,
    pub share_scope: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PromoteNoteToTaskReq {
    pub project_id: String,
    #[serde(default)]
    pub board_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default = "default_med")]
    pub priority: String,
    #[serde(default)]
    pub promote_checklist_as_subtasks: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromoteNoteResultDto {
    pub note: NoteDto,
    pub task: ProjectTaskDto,
}

// =========================================================================
// 1B. ClipPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardItemDto {
    pub id: String,
    pub kind: String, // "text" | "code" | "image" | "prompt" | "skill" | "guardrail" | "eval" | "agent"
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub image_data: String,
    #[serde(default)]
    pub source_app: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default = "default_sync_scope")]
    pub sync_scope: String,
    #[serde(default = "default_share_scope")]
    pub share_scope: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateClipboardItemReq {
    #[serde(default = "default_clip_kind")]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub image_data: String,
    #[serde(default)]
    pub source_app: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default)]
    pub sync_scope: String,
    #[serde(default)]
    pub share_scope: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateClipboardItemReq {
    pub kind: Option<String>,
    pub title: Option<String>,
    pub content: Option<String>,
    pub image_data: Option<String>,
    pub source_app: Option<String>,
    pub tags: Option<Vec<String>>,
    pub pinned: Option<bool>,
    pub favorite: Option<bool>,
    pub workspace_id: Option<String>,
    pub sync_scope: Option<String>,
    pub share_scope: Option<String>,
}

fn default_clip_kind() -> String {
    "text".to_string()
}

fn default_note_color() -> String {
    "default".to_string()
}

fn default_med() -> String {
    "medium".to_string()
}

// =========================================================================
// 2. AutoPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AutomationConditionDto {
    #[serde(default)]
    pub kind: String, // "folder_size_exceeds" | "folder_file_count" | "disk_low_space" | "path_exists" | "transfer_completed" | "time_window"
    #[serde(default)]
    pub path: String,
    #[serde(default = "default_gt_op")]
    pub operator: String, // "gt" | "lt" | "eq" | "contains"
    #[serde(default)]
    pub value: String,
}

fn default_gt_op() -> String {
    "gt".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AutomationActionStepDto {
    #[serde(default)]
    pub kind: String, // "notify_in_app" | "talk_message" | "create_task" | "create_note" | "sync_now" | "queue_job" | "agent_prompt" | "cloud_probe"
    #[serde(default)]
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub trigger_kind: String,   // "schedule" | "event" | "watch" | "manual"
    pub schedule_kind: String,  // "interval" | "daily" | "cron"
    pub schedule_expr: String,
    pub interval_minutes: u64,
    pub event_type: String,
    pub action_kind: String,    // "create_task" | "talk_message" | "sync_now" | "queue_job" | "agent_prompt" | "notify_in_app"
    pub action_config: serde_json::Value,
    #[serde(default)]
    pub watch_path: String,
    #[serde(default)]
    pub threshold_mb: f64,
    #[serde(default)]
    pub threshold_count: u64,
    #[serde(default = "default_cond_logic")]
    pub condition_logic: String, // "all" | "any"
    #[serde(default)]
    pub conditions: Vec<AutomationConditionDto>,
    #[serde(default)]
    pub actions: Vec<AutomationActionStepDto>,
    #[serde(default = "default_cooldown_min")]
    pub cooldown_minutes: u64,
    pub last_run_ms: u64,
    pub next_run_ms: u64,
    pub last_status: String,
    pub run_count: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

fn default_cond_logic() -> String {
    "all".to_string()
}
fn default_cooldown_min() -> u64 {
    15
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAutomationReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_true_b")]
    pub enabled: bool,
    #[serde(default = "default_trigger")]
    pub trigger_kind: String,
    #[serde(default = "default_sched_kind")]
    pub schedule_kind: String,
    #[serde(default)]
    pub schedule_expr: String,
    #[serde(default = "default_interval")]
    pub interval_minutes: u64,
    #[serde(default)]
    pub event_type: String,
    #[serde(default = "default_action_kind")]
    pub action_kind: String,
    #[serde(default)]
    pub action_config: serde_json::Value,
    #[serde(default)]
    pub watch_path: String,
    #[serde(default)]
    pub threshold_mb: f64,
    #[serde(default)]
    pub threshold_count: u64,
    #[serde(default = "default_cond_logic")]
    pub condition_logic: String,
    #[serde(default)]
    pub conditions: Vec<AutomationConditionDto>,
    #[serde(default)]
    pub actions: Vec<AutomationActionStepDto>,
    #[serde(default = "default_cooldown_min")]
    pub cooldown_minutes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationRunDto {
    pub id: String,
    pub automation_id: String,
    pub status: String,
    pub trigger_source: String,
    pub output: String,
    pub duration_ms: u64,
    pub started_at_ms: u64,
}

fn default_true_b() -> bool {
    true
}
fn default_trigger() -> String {
    "schedule".to_string()
}
fn default_sched_kind() -> String {
    "interval".to_string()
}
fn default_interval() -> u64 {
    60
}
fn default_action_kind() -> String {
    "create_task".to_string()
}

// =========================================================================
// 3. AgentPass Pro DTOs (Blueprints, Squads, Workflows, Protocols)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentBlueprintDto {
    pub agent_id: String,
    #[serde(default)]
    pub persona: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default = "default_loop_mode")]
    pub human_loop_mode: String, // "in_the_loop" | "on_the_loop" | "autonomous"
    #[serde(default)]
    pub escalation_rule: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub folders: Vec<String>,
    #[serde(default)]
    pub memory: Vec<String>,
    #[serde(default)]
    pub graph: Vec<String>,
    #[serde(default)]
    pub mcps: Vec<String>,
    #[serde(default)]
    pub apis: Vec<String>,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub guardrails: Vec<String>,
    #[serde(default)]
    pub evals: Vec<String>,
    #[serde(default)]
    pub orchestration: Vec<String>,
    #[serde(default)]
    pub subagents: Vec<String>,
    pub updated_at_ms: u64,
}

fn default_loop_mode() -> String {
    "on_the_loop".to_string()
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertAgentBlueprintReq {
    #[serde(default)]
    pub persona: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default = "default_loop_mode")]
    pub human_loop_mode: String,
    #[serde(default)]
    pub escalation_rule: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub folders: Vec<String>,
    #[serde(default)]
    pub memory: Vec<String>,
    #[serde(default)]
    pub graph: Vec<String>,
    #[serde(default)]
    pub mcps: Vec<String>,
    #[serde(default)]
    pub apis: Vec<String>,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub guardrails: Vec<String>,
    #[serde(default)]
    pub evals: Vec<String>,
    #[serde(default)]
    pub orchestration: Vec<String>,
    #[serde(default)]
    pub subagents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSquadDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub leader_agent_id: String,
    pub member_agent_ids: Vec<String>,
    pub strategy: String, // "supervisor" | "sequential" | "parallel" | "debate"
    pub shared_memory: String,
    pub talk_channel_id: String,
    pub status: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAgentSquadReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub leader_agent_id: String,
    #[serde(default)]
    pub member_agent_ids: Vec<String>,
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default)]
    pub shared_memory: String,
    #[serde(default)]
    pub talk_channel_id: String,
    #[serde(default = "default_status_active")]
    pub status: String,
}

fn default_strategy() -> String {
    "supervisor".to_string()
}
fn default_status_active() -> String {
    "active".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowStepDto {
    pub id: String,
    pub name: String,
    pub kind: String, // "agent" | "tool" | "human_gate" | "parallel" | "condition"
    #[serde(default)]
    pub target_id: String,
    #[serde(default)]
    pub instruction: String,
    #[serde(default = "default_on_fail")]
    pub on_fail: String, // "escalate" | "retry" | "abort"
}

fn default_on_fail() -> String {
    "escalate".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentWorkflowDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub trigger_kind: String,
    pub squad_id: String,
    pub steps: Vec<WorkflowStepDto>,
    pub enabled: bool,
    pub last_run_ms: u64,
    pub last_status: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAgentWorkflowReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_manual")]
    pub trigger_kind: String,
    #[serde(default)]
    pub squad_id: String,
    #[serde(default)]
    pub steps: Vec<WorkflowStepDto>,
    #[serde(default = "default_true_b")]
    pub enabled: bool,
}

fn default_manual() -> String {
    "manual".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtocolActionDto {
    pub kind: String, // "pause_agent" | "escalate_human" | "notify_talkpass" | "fallback_model" | "create_ticket"
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub params: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProtocolDto {
    pub id: String,
    pub name: String,
    pub event_trigger: String, // "on_error" | "on_guardrail_trip" | "on_eval_fail" | "on_timeout" | "on_cost_limit"
    pub severity: String,      // "low" | "medium" | "high" | "critical"
    pub condition_expr: String,
    pub actions: Vec<ProtocolActionDto>,
    pub enabled: bool,
    pub triggered_count: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAgentProtocolReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_proto_trigger")]
    pub event_trigger: String,
    #[serde(default = "default_med")]
    pub severity: String,
    #[serde(default)]
    pub condition_expr: String,
    #[serde(default)]
    pub actions: Vec<ProtocolActionDto>,
    #[serde(default = "default_true_b")]
    pub enabled: bool,
}

fn default_proto_trigger() -> String {
    "on_error".to_string()
}

// =========================================================================
// 4. CloudPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudConnectionDto {
    pub id: String,
    pub name: String,
    pub provider: String, // "google_drive" | "onedrive" | "s3" | "r2" | "skillpass_space" | "ftp" | "ftps" | "sftp" | "webdav" | "dropbox"
    pub host: String,
    pub port: u16,
    pub bucket: String,
    pub region: String,
    pub remote_path: String,
    pub username: String,
    pub vault_secret_id: String,
    pub has_secret: bool,
    pub sync_mode: String, // "mount" | "backup" | "structure"
    #[serde(default = "default_usage_mode")]
    pub usage_mode: String, // "virtual_drive" | "backup_only" | "both"
    #[serde(default)]
    pub mount_label: String,
    #[serde(default)]
    pub mount_local_dir: String,
    #[serde(default)]
    pub mounted: bool,
    #[serde(default = "default_backup_sched")]
    pub backup_schedule: String, // "manual" | "hourly" | "daily"
    #[serde(default)]
    pub backup_source_uri: String,
    pub status: String,
    pub last_checked_ms: u64,
    pub last_error: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertCloudConnectionReq {
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub region: String,
    #[serde(default = "default_root_path")]
    pub remote_path: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub vault_secret_id: String,
    #[serde(default)]
    pub secret_plaintext: Option<String>,
    #[serde(default = "default_sync_mode")]
    pub sync_mode: String,
    #[serde(default = "default_usage_mode")]
    pub usage_mode: String,
    #[serde(default)]
    pub mount_label: String,
    #[serde(default)]
    pub mount_local_dir: String,
    #[serde(default)]
    pub mounted: bool,
    #[serde(default = "default_backup_sched")]
    pub backup_schedule: String,
    #[serde(default)]
    pub backup_source_uri: String,
}

fn default_usage_mode() -> String {
    "backup_only".to_string()
}
fn default_backup_sched() -> String {
    "manual".to_string()
}

// =========================================================================
// 4B. ContactsPass Standalone DTOs (Companies + People + Agent Meta)
// =========================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CompanyDto {
    pub id: String,
    pub name: String,
    pub company_type: String, // "client" | "supplier" | "group" | "partner" | "own"
    pub parent_company_id: String,
    pub tax_number: String,
    pub registration_number: String,
    pub industry: String,
    pub website: String,
    pub email: String,
    pub phone: String,
    pub address: String,
    pub billing_address: String,
    pub bank_iban: String,
    pub skillpass_org_id: String,
    pub skillpass_org_name: String,
    #[serde(default)]
    pub org_department: String,
    pub tags: Vec<String>,
    pub groups: Vec<String>,
    pub notes: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    // Enterprise e-Cégjegyzék & CRM extensions
    #[serde(default)]
    pub short_name: String,
    #[serde(default)]
    pub legal_form: String,
    #[serde(default)]
    pub company_status: String,
    #[serde(default)]
    pub eu_vat_number: String,
    #[serde(default)]
    pub ksh_stat_code: String,
    #[serde(default)]
    pub founding_date: String,
    #[serde(default)]
    pub teaor_primary: String,
    #[serde(default)]
    pub teaor_secondary: Vec<String>,
    #[serde(default)]
    pub registered_capital: String,
    #[serde(default)]
    pub currency: String,
    #[serde(default)]
    pub authorized_signatories: Vec<CompanySignatoryDto>,
    #[serde(default)]
    pub owners_ubo: Vec<CompanyUboDto>,
    #[serde(default)]
    pub headcount_tier: String,
    #[serde(default)]
    pub annual_revenue_tier: String,
    #[serde(default)]
    pub sites_branches: Vec<String>,
    #[serde(default)]
    pub bank_accounts: Vec<CompanyBankAccountDto>,
    #[serde(default)]
    pub payment_terms_days: i64,
    #[serde(default)]
    pub billing_email: String,
    #[serde(default)]
    pub sla_level: String,
    #[serde(default)]
    pub linkedin_url: String,
    #[serde(default)]
    pub crm_stage: String,
    #[serde(default)]
    pub deal_value: f64,
    #[serde(default)]
    pub deal_currency: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub next_followup_ms: u64,
    #[serde(default)]
    pub custom_fields: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub merged_into_id: String,
    #[serde(default)]
    pub merged_children: Vec<MergedContactSummaryDto>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertCompanyReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_company_type")]
    pub company_type: String,
    #[serde(default)]
    pub parent_company_id: String,
    #[serde(default)]
    pub tax_number: String,
    #[serde(default)]
    pub registration_number: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub billing_address: String,
    #[serde(default)]
    pub bank_iban: String,
    #[serde(default)]
    pub skillpass_org_id: String,
    #[serde(default)]
    pub skillpass_org_name: String,
    #[serde(default)]
    pub org_department: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub short_name: String,
    #[serde(default)]
    pub legal_form: String,
    #[serde(default)]
    pub company_status: String,
    #[serde(default)]
    pub eu_vat_number: String,
    #[serde(default)]
    pub ksh_stat_code: String,
    #[serde(default)]
    pub founding_date: String,
    #[serde(default)]
    pub teaor_primary: String,
    #[serde(default)]
    pub teaor_secondary: Vec<String>,
    #[serde(default)]
    pub registered_capital: String,
    #[serde(default)]
    pub currency: String,
    #[serde(default)]
    pub authorized_signatories: Vec<CompanySignatoryDto>,
    #[serde(default)]
    pub owners_ubo: Vec<CompanyUboDto>,
    #[serde(default)]
    pub headcount_tier: String,
    #[serde(default)]
    pub annual_revenue_tier: String,
    #[serde(default)]
    pub sites_branches: Vec<String>,
    #[serde(default)]
    pub bank_accounts: Vec<CompanyBankAccountDto>,
    #[serde(default)]
    pub payment_terms_days: i64,
    #[serde(default)]
    pub billing_email: String,
    #[serde(default)]
    pub sla_level: String,
    #[serde(default)]
    pub linkedin_url: String,
    #[serde(default)]
    pub crm_stage: String,
    #[serde(default)]
    pub deal_value: f64,
    #[serde(default)]
    pub deal_currency: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub next_followup_ms: u64,
    #[serde(default)]
    pub custom_fields: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub merged_into_id: String,
}

fn default_company_type() -> String {
    "client".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AgentContactMetaDto {
    pub agent_id: String,
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub organization_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertAgentContactMetaReq {
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub organization_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PersonDirectoryDto {
    pub id: String,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub company: String,
    pub role_tag: String,
    pub skillpass_id: String,
    pub source: String,
    pub notes: String,
    pub created_at_ms: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub organization_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub manager_contact_id: String,
    #[serde(default)]
    pub org_position: String,
    // Enterprise CRM & GDPR extensions
    #[serde(default)]
    pub salutation: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    #[serde(default)]
    pub extra_emails: Vec<String>,
    #[serde(default)]
    pub extra_phones: Vec<String>,
    #[serde(default)]
    pub whatsapp: String,
    #[serde(default)]
    pub telegram: String,
    #[serde(default)]
    pub signal_handle: String,
    #[serde(default)]
    pub preferred_language: String,
    #[serde(default)]
    pub timezone: String,
    #[serde(default)]
    pub birthday: String,
    #[serde(default)]
    pub nameday: String,
    #[serde(default)]
    pub linkedin_url: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub tax_id: String,
    #[serde(default)]
    pub gdpr_consent_status: String,
    #[serde(default)]
    pub gdpr_legal_basis: String,
    #[serde(default)]
    pub gdpr_consent_date: String,
    #[serde(default)]
    pub crm_stage: String,
    #[serde(default)]
    pub deal_value: f64,
    #[serde(default)]
    pub deal_currency: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub next_followup_ms: u64,
    #[serde(default)]
    pub custom_fields: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub merged_into_id: String,
    #[serde(default)]
    pub merged_children: Vec<MergedContactSummaryDto>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpsertPersonDirectoryReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub company: String,
    #[serde(default = "default_person_role")]
    pub role_tag: String,
    #[serde(default)]
    pub skillpass_id: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub organization_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub manager_contact_id: String,
    #[serde(default)]
    pub org_position: String,
    #[serde(default)]
    pub salutation: String,
    #[serde(default)]
    pub first_name: String,
    #[serde(default)]
    pub last_name: String,
    #[serde(default)]
    pub extra_emails: Vec<String>,
    #[serde(default)]
    pub extra_phones: Vec<String>,
    #[serde(default)]
    pub whatsapp: String,
    #[serde(default)]
    pub telegram: String,
    #[serde(default)]
    pub signal_handle: String,
    #[serde(default)]
    pub preferred_language: String,
    #[serde(default)]
    pub timezone: String,
    #[serde(default)]
    pub birthday: String,
    #[serde(default)]
    pub nameday: String,
    #[serde(default)]
    pub linkedin_url: String,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub tax_id: String,
    #[serde(default)]
    pub gdpr_consent_status: String,
    #[serde(default)]
    pub gdpr_legal_basis: String,
    #[serde(default)]
    pub gdpr_consent_date: String,
    #[serde(default)]
    pub crm_stage: String,
    #[serde(default)]
    pub deal_value: f64,
    #[serde(default)]
    pub deal_currency: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub next_followup_ms: u64,
    #[serde(default)]
    pub custom_fields: HashMap<String, serde_json::Value>,
    #[serde(default)]
    pub merged_into_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactRoleAssignmentSummaryDto {
    pub assignment_id: String,
    pub role_id: String,
    pub role_name: String,
    pub role_color: String,
    pub subject_type: String,
    pub machine_access_level: String,
    pub storage_scope_kind: String,
    pub storage_targets: Vec<String>,
    pub storage_actions: Vec<String>,
    pub ai_model_allowed: bool,
    pub ai_allowed_models: Vec<String>,
    pub ai_daily_token_limit: u64,
    pub ai_monthly_token_limit: u64,
    pub channel_perms: crate::RoleChannelPermsDto,
    pub allowed_modules: Vec<String>,
    pub machine_ids: Vec<String>,
    pub workspace_ids: Vec<String>,
    pub channel_ids: Vec<String>,
    pub notes: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactAnonimDocDto {
    pub item_id: String,
    pub file_name: String,
    pub source_path: String,
    pub output_md_path: String,
    pub media_kind: String,
    pub brain_doc_id: String,
    pub anon_tokens: Vec<String>,
    pub pii_tokens_count: u64,
    pub secrets_redacted_count: u64,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactBrainDocDto {
    pub id: String,
    pub title: String,
    pub source_kind: String,
    pub source_uri: String,
    pub sensitivity: String,
    pub pii_tokens_count: usize,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactConversationItemDto {
    pub source_app: String,
    pub channel_id: String,
    pub channel_name: String,
    pub provider: String,
    pub sender: String,
    pub preview: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactProjectItemDto {
    pub project_id: String,
    pub project_name: String,
    pub status: String,
    pub role_hint: String,
    pub task_id: String,
    pub task_title: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactNoteItemDto {
    pub id: String,
    pub title: String,
    pub preview: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactShareLinkItemDto {
    pub id: String,
    pub target_name: String,
    pub permission: String,
    pub download_count: u64,
    pub revoked: bool,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactAuditItemDto {
    pub seq: u64,
    pub ts_ms: u64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub detail_json: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactAppBadgeDto {
    pub app_id: String,
    pub label: String,
    pub count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ContactActivityDto {
    pub entity_kind: String,
    pub entity_id: String,
    pub display_name: String,
    pub devices: Vec<crate::DeviceDirectoryDto>,
    pub roles: Vec<ContactRoleAssignmentSummaryDto>,
    pub allowed_programs: Vec<String>,
    pub anonymized_docs: Vec<ContactAnonimDocDto>,
    pub brain_docs: Vec<ContactBrainDocDto>,
    pub conversations: Vec<ContactConversationItemDto>,
    pub projects: Vec<ContactProjectItemDto>,
    pub notes: Vec<ContactNoteItemDto>,
    pub share_links: Vec<ContactShareLinkItemDto>,
    pub audit_history: Vec<ContactAuditItemDto>,
    pub touched_apps: Vec<ContactAppBadgeDto>,
    #[serde(default)]
    pub interactions: Vec<ContactInteractionDto>,
    #[serde(default)]
    pub merged_children: Vec<MergedContactSummaryDto>,
}

fn default_person_role() -> String {
    "colleague".to_string()
}

fn default_root_path() -> String {
    "/".to_string()
}
fn default_sync_mode() -> String {
    "structure".to_string()
}

// =========================================================================
// 5. QueuePass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueShardDto {
    pub id: String,
    pub job_id: String,
    pub shard_index: u32,
    pub input_ref: String,
    pub payload_commitment_hash: String,
    pub pq_envelope_id: String,
    pub assigned_node_id: String,
    pub assigned_node_name: String,
    pub is_community_worker: bool,
    pub status: String, // "pending" | "dispatched" | "running" | "completed" | "failed"
    pub result_summary: String,
    pub reward_credits: f64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueueJobDto {
    pub id: String,
    pub title: String,
    pub job_type: String,          // "photo_ai_batch" | "video_transcode" | "audio_transcribe" | "llm_batch" | "embedding"
    pub distribution_mode: String, // "own_machines" | "space_network"
    pub encryption_scheme: String, // "none" | "mlkem768_x25519_blake3_chacha20"
    pub zero_knowledge_blind: bool,
    pub source_folder_uri: String,
    pub output_folder_uri: String,
    pub model_id: String,
    pub params_json: String,
    pub total_shards: u32,
    pub completed_shards: u32,
    pub status: String, // "queued" | "dispatched" | "running" | "completed"
    pub estimated_credits: f64,
    pub settled_credits: f64,
    pub shards: Vec<QueueShardDto>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateQueueJobReq {
    pub title: String,
    #[serde(default = "default_job_type")]
    pub job_type: String,
    #[serde(default = "default_dist_mode")]
    pub distribution_mode: String,
    #[serde(default = "default_pq_scheme")]
    pub encryption_scheme: String,
    #[serde(default = "default_true_b")]
    pub zero_knowledge_blind: bool,
    #[serde(default)]
    pub source_folder_uri: String,
    #[serde(default)]
    pub output_folder_uri: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default = "default_shard_count")]
    pub shard_count: u32,
    #[serde(default)]
    pub shard_inputs: Vec<String>,
    #[serde(default = "default_reward_per_shard")]
    pub reward_per_shard: f64,
}

fn default_job_type() -> String {
    "photo_ai_batch".to_string()
}
fn default_dist_mode() -> String {
    "own_machines".to_string()
}
fn default_pq_scheme() -> String {
    crate::pq::PQ_HYBRID_ALG.to_string()
}
fn default_shard_count() -> u32 {
    4
}
fn default_reward_per_shard() -> f64 {
    2.5
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceCreditEntryDto {
    pub id: String,
    pub direction: String, // "earn" | "spend" | "escrow_hold" | "escrow_release"
    pub amount: f64,
    pub job_id: String,
    pub shard_id: String,
    pub node_name: String,
    pub note: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceCreditSummaryDto {
    pub balance: f64,
    pub earned_total: f64,
    pub spent_total: f64,
    pub escrow_held: f64,
    pub entries: Vec<SpaceCreditEntryDto>,
}

// =========================================================================
// 6. ModellPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalModelCatalogItemDto {
    pub id: String,
    pub name: String,
    pub family: String,
    pub category: String, // "llm" | "image" | "video" | "audio"
    pub provider: String,
    pub format: String,
    pub quantization: String,
    pub parameters_label: String,
    pub min_ram_gb: u32,
    pub min_vram_gb: u32,
    pub disk_gb: f64,
    pub requires_apple_silicon: bool,
    pub os_support: Vec<String>,
    pub dependencies: Vec<String>,
    pub skillpass_space_path: String,
    pub download_url: String,
    pub sha256: String,
    pub license: String,
    pub description: String,
    pub local_path: String,
    pub installed: bool,
    pub download_status: String,
    pub download_progress: u32,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertModelCatalogReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub family: String,
    #[serde(default = "default_llm_cat")]
    pub category: String,
    #[serde(default = "default_space_prov")]
    pub provider: String,
    #[serde(default = "default_mlx_fmt")]
    pub format: String,
    #[serde(default)]
    pub quantization: String,
    #[serde(default)]
    pub parameters_label: String,
    #[serde(default = "default_min_ram")]
    pub min_ram_gb: u32,
    #[serde(default)]
    pub min_vram_gb: u32,
    #[serde(default = "default_disk")]
    pub disk_gb: f64,
    #[serde(default)]
    pub requires_apple_silicon: bool,
    #[serde(default)]
    pub os_support: Vec<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub skillpass_space_path: String,
    #[serde(default)]
    pub download_url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub description: String,
}

fn default_llm_cat() -> String {
    "llm".to_string()
}
fn default_space_prov() -> String {
    "skillpass_space".to_string()
}
fn default_mlx_fmt() -> String {
    "mlx".to_string()
}
fn default_min_ram() -> u32 {
    8
}
fn default_disk() -> f64 {
    4.0
}

// =========================================================================
// VaultManager Implementations
// =========================================================================

impl VaultManager {
    // ----------------- NotesPass -----------------

    fn row_to_note(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteDto> {
        let labels_raw: String = r.get(6)?;
        let chk_raw: String = r.get(7)?;
        let att_raw: String = r.get::<_, String>(14).unwrap_or_else(|_| "[]".to_string());
        let raw_sync: String = r.get::<_, String>(15).unwrap_or_default();
        let raw_share: String = r.get::<_, String>(16).unwrap_or_default();
        Ok(NoteDto {
            id: r.get(0)?,
            title: r.get(1)?,
            body: r.get(2)?,
            color: r.get(3)?,
            pinned: r.get::<_, i64>(4)? != 0,
            archived: r.get::<_, i64>(5)? != 0,
            labels: json_vec(&labels_raw),
            checklist: json_vec(&chk_raw),
            linked_project_id: r.get(8)?,
            linked_task_id: r.get(9)?,
            created_at_ms: r.get::<_, i64>(10)? as u64,
            updated_at_ms: r.get::<_, i64>(11)? as u64,
            folder: r.get::<_, String>(12).unwrap_or_default(),
            parent_note_id: r.get::<_, String>(13).unwrap_or_default(),
            attachments: json_vec(&att_raw),
            sync_scope: if raw_sync.trim().is_empty() {
                "default".to_string()
            } else {
                raw_sync
            },
            share_scope: if raw_share.trim().is_empty() {
                "private".to_string()
            } else {
                raw_share
            },
        })
    }

    fn read_note_by_id(&self, conn: &Connection, id: &str) -> Result<Option<NoteDto>> {
        conn.query_row(
            "SELECT id, title, body, color, pinned, archived, labels_json, checklist_json,
                    linked_project_id, linked_task_id, created_at_ms, updated_at_ms,
                    folder, parent_note_id, attachments_json, sync_scope, share_scope
             FROM notes WHERE id=?1",
            params![id],
            Self::row_to_note,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_notes(&self) -> Result<Vec<NoteDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, title, body, color, pinned, archived, labels_json, checklist_json,
                    linked_project_id, linked_task_id, created_at_ms, updated_at_ms,
                    folder, parent_note_id, attachments_json, sync_scope, share_scope
             FROM notes ORDER BY archived ASC, pinned DESC, updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], Self::row_to_note)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn create_note(&self, req: CreateNoteReq) -> Result<NoteDto> {
        if req.title.trim().is_empty()
            && req.body.trim().is_empty()
            && req.checklist.is_empty()
            && req.attachments.is_empty()
        {
            bail!("A jegyzet nem lehet teljesen üres.");
        }
        let id = format!("note_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let sync_scope = if req.sync_scope.trim().is_empty() {
            "default".to_string()
        } else {
            req.sync_scope.trim().to_string()
        };
        let share_scope = if req.share_scope.trim().is_empty() {
            "private".to_string()
        } else {
            req.share_scope.trim().to_string()
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO notes (id, title, body, color, pinned, archived, labels_json, checklist_json, linked_project_id, linked_task_id, folder, parent_note_id, attachments_json, sync_scope, share_scope, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
            params![
                &id,
                req.title.trim(),
                &req.body,
                &req.color,
                bool_to_i64(req.pinned),
                serde_json::to_string(&req.labels)?,
                serde_json::to_string(&req.checklist)?,
                req.linked_project_id.trim(),
                req.linked_task_id.trim(),
                req.folder.trim(),
                req.parent_note_id.trim(),
                serde_json::to_string(&req.attachments)?,
                sync_scope,
                share_scope,
                now as i64,
            ],
        )?;
        let _ = Self::clear_sync_tombstone_conn(&conn, "note", &id);
        self.read_note_by_id(&conn, &id)?
            .context("Created note missing")
    }

    pub fn update_note(&self, id: &str, req: UpdateNoteReq) -> Result<NoteDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let cur = self
            .read_note_by_id(&conn, id)?
            .with_context(|| format!("Note {id} not found"))?;
        let now = now_unix_ms();
        let title = req.title.unwrap_or(cur.title);
        let body = req.body.unwrap_or(cur.body);
        let color = req.color.unwrap_or(cur.color);
        let pinned = req.pinned.unwrap_or(cur.pinned);
        let archived = req.archived.unwrap_or(cur.archived);
        let labels = req.labels.unwrap_or(cur.labels);
        let checklist = req.checklist.unwrap_or(cur.checklist);
        let folder = req
            .folder
            .map(|s| s.trim().to_string())
            .unwrap_or(cur.folder);
        let parent_note_id = req
            .parent_note_id
            .map(|s| s.trim().to_string())
            .unwrap_or(cur.parent_note_id);
        let linked_project_id = req
            .linked_project_id
            .map(|s| s.trim().to_string())
            .unwrap_or(cur.linked_project_id);
        let linked_task_id = req
            .linked_task_id
            .map(|s| s.trim().to_string())
            .unwrap_or(cur.linked_task_id);
        let attachments = req.attachments.unwrap_or(cur.attachments);
        let sync_scope = req
            .sync_scope
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(cur.sync_scope);
        let share_scope = req
            .share_scope
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(cur.share_scope);
        conn.execute(
            "UPDATE notes SET title=?1, body=?2, color=?3, pinned=?4, archived=?5, labels_json=?6, checklist_json=?7, folder=?8, parent_note_id=?9, linked_project_id=?10, linked_task_id=?11, attachments_json=?12, sync_scope=?13, share_scope=?14, updated_at_ms=?15 WHERE id=?16",
            params![
                &title,
                &body,
                &color,
                bool_to_i64(pinned),
                bool_to_i64(archived),
                serde_json::to_string(&labels)?,
                serde_json::to_string(&checklist)?,
                &folder,
                &parent_note_id,
                &linked_project_id,
                &linked_task_id,
                serde_json::to_string(&attachments)?,
                &sync_scope,
                &share_scope,
                now as i64,
                id,
            ],
        )?;
        let _ = Self::clear_sync_tombstone_conn(&conn, "note", id);
        self.read_note_by_id(&conn, id)?
            .context("Updated note missing")
    }

    pub fn delete_note(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(note)) = self.read_note_by_id(&conn, id) {
            let title = if !note.title.trim().is_empty() {
                note.title.trim().to_string()
            } else {
                note.body.lines().next().unwrap_or("").chars().take(60).collect()
            };
            let payload = serde_json::to_string(&note).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(&conn, "note", id, "trashed", &title, &payload);
        }
        let rows = conn.execute("DELETE FROM notes WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn promote_note_to_task(
        &self,
        note_id: &str,
        req: PromoteNoteToTaskReq,
    ) -> Result<PromoteNoteResultDto> {
        let note = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            self.read_note_by_id(&conn, note_id)?
                .with_context(|| format!("Note {note_id} not found"))?
        };
        let title = if !note.title.trim().is_empty() {
            note.title.trim().to_string()
        } else if !note.body.trim().is_empty() {
            note.body.lines().next().unwrap_or("Jegyzet feladat").chars().take(80).collect()
        } else {
            note.checklist
                .first()
                .map(|c| c.text.clone())
                .unwrap_or_else(|| "Jegyzetből létrehozott feladat".to_string())
        };
        let checklist: Vec<TaskChecklistItemDto> = note
            .checklist
            .iter()
            .map(|c| TaskChecklistItemDto {
                id: c.id.clone(),
                text: c.text.clone(),
                done: c.done,
            })
            .collect();
        let status = if req.status.trim().is_empty() {
            "todo".to_string()
        } else {
            req.status.trim().to_string()
        };
        let board_id_copy = req.board_id.clone();
        let priority_copy = req.priority.clone();
        let task = self.create_project_task(
            &req.project_id,
            CreateProjectTaskReq {
                title,
                board_id: req.board_id,
                description: note.body.clone(),
                status,
                priority: req.priority,
                checklist,
                attachments: note
                    .attachments
                    .iter()
                    .map(|a| crate::TaskAttachmentDto {
                        name: a.name.clone(),
                        uri: a.uri.clone(),
                        kind: a.kind.clone(),
                    })
                    .collect(),
                source_ref: format!("notespass:{note_id}"),
                ..Default::default()
            },
        )?;
        if req.promote_checklist_as_subtasks {
            for item in &note.checklist {
                let item_title = item.text.trim();
                if item_title.is_empty() {
                    continue;
                }
                let _ = self.create_project_task(
                    &req.project_id,
                    CreateProjectTaskReq {
                        board_id: board_id_copy.clone(),
                        parent_task_id: task.id.clone(),
                        title: item_title.to_string(),
                        status: if item.done {
                            "done".to_string()
                        } else {
                            "todo".to_string()
                        },
                        priority: priority_copy.clone(),
                        source_ref: format!("notespass:{note_id}#{}", item.id),
                        ..Default::default()
                    },
                );
            }
        }
        let now = now_unix_ms();
        let updated_note = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.execute(
                "UPDATE notes SET linked_project_id=?1, linked_task_id=?2, updated_at_ms=?3 WHERE id=?4",
                params![&req.project_id, &task.id, now as i64, note_id],
            )?;
            self.read_note_by_id(&conn, note_id)?
                .context("Promoted note missing")?
        };
        Ok(PromoteNoteResultDto {
            note: updated_note,
            task,
        })
    }

    // ----------------- ClipPass -----------------

    fn row_to_clipboard_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<ClipboardItemDto> {
        let tags_raw: String = r.get(6)?;
        Ok(ClipboardItemDto {
            id: r.get(0)?,
            kind: r.get(1)?,
            title: r.get(2)?,
            content: r.get(3)?,
            image_data: r.get(4)?,
            source_app: r.get(5)?,
            tags: json_vec(&tags_raw),
            pinned: r.get::<_, i64>(7)? != 0,
            favorite: r.get::<_, i64>(8)? != 0,
            workspace_id: r.get(9)?,
            sync_scope: r.get(10)?,
            share_scope: r.get(11)?,
            created_at_ms: r.get::<_, i64>(12)? as u64,
            updated_at_ms: r.get::<_, i64>(13)? as u64,
        })
    }

    pub fn list_clipboard_items(&self) -> Result<Vec<ClipboardItemDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                    workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
             FROM clipboard_items ORDER BY pinned DESC, updated_at_ms DESC LIMIT 500",
        )?;
        let rows = stmt.query_map([], Self::row_to_clipboard_item)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn create_clipboard_item(&self, req: CreateClipboardItemReq) -> Result<ClipboardItemDto> {
        if req.content.trim().is_empty() && req.image_data.trim().is_empty() {
            bail!("A vágólap elem tartalma nem lehet üres.");
        }
        let id = format!("clip_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let kind = if req.kind.trim().is_empty() {
            "text".to_string()
        } else {
            req.kind.trim().to_string()
        };
        let title = if req.title.trim().is_empty() {
            req.content
                .lines()
                .next()
                .unwrap_or("Vágólap elem")
                .trim()
                .chars()
                .take(72)
                .collect()
        } else {
            req.title.trim().to_string()
        };
        let sync_scope = if req.sync_scope.trim().is_empty() {
            "default".to_string()
        } else {
            req.sync_scope.trim().to_string()
        };
        let share_scope = if req.share_scope.trim().is_empty() {
            "private".to_string()
        } else {
            req.share_scope.trim().to_string()
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO clipboard_items (id, kind, title, content, image_data, source_app, tags_json, pinned, favorite, workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
            params![
                &id,
                &kind,
                &title,
                &req.content,
                &req.image_data,
                req.source_app.trim(),
                serde_json::to_string(&req.tags)?,
                bool_to_i64(req.pinned),
                bool_to_i64(req.favorite),
                req.workspace_id.trim(),
                &sync_scope,
                &share_scope,
                now as i64,
            ],
        )?;
        conn.query_row(
            "SELECT id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                    workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
             FROM clipboard_items WHERE id=?1",
            params![&id],
            Self::row_to_clipboard_item,
        )
        .map_err(Into::into)
    }

    pub fn update_clipboard_item(
        &self,
        id: &str,
        req: UpdateClipboardItemReq,
    ) -> Result<ClipboardItemDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let cur = conn
            .query_row(
                "SELECT id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                        workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
                 FROM clipboard_items WHERE id=?1",
                params![id],
                Self::row_to_clipboard_item,
            )
            .optional()?
            .with_context(|| format!("Clipboard item {id} not found"))?;
        let now = now_unix_ms();
        let kind = req.kind.unwrap_or(cur.kind);
        let title = req.title.unwrap_or(cur.title);
        let content = req.content.unwrap_or(cur.content);
        let image_data = req.image_data.unwrap_or(cur.image_data);
        let source_app = req.source_app.unwrap_or(cur.source_app);
        let tags = req.tags.unwrap_or(cur.tags);
        let pinned = req.pinned.unwrap_or(cur.pinned);
        let favorite = req.favorite.unwrap_or(cur.favorite);
        let workspace_id = req.workspace_id.unwrap_or(cur.workspace_id);
        let sync_scope = req.sync_scope.unwrap_or(cur.sync_scope);
        let share_scope = req.share_scope.unwrap_or(cur.share_scope);
        conn.execute(
            "UPDATE clipboard_items SET kind=?1, title=?2, content=?3, image_data=?4, source_app=?5, tags_json=?6, pinned=?7, favorite=?8, workspace_id=?9, sync_scope=?10, share_scope=?11, updated_at_ms=?12 WHERE id=?13",
            params![
                &kind,
                &title,
                &content,
                &image_data,
                &source_app,
                serde_json::to_string(&tags)?,
                bool_to_i64(pinned),
                bool_to_i64(favorite),
                &workspace_id,
                &sync_scope,
                &share_scope,
                now as i64,
                id,
            ],
        )?;
        conn.query_row(
            "SELECT id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                    workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
             FROM clipboard_items WHERE id=?1",
            params![id],
            Self::row_to_clipboard_item,
        )
        .map_err(Into::into)
    }

    pub fn delete_clipboard_item(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(item)) = conn
            .query_row(
                "SELECT id, kind, title, content, image_data, source_app, tags_json, pinned, favorite, workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms FROM clipboard_items WHERE id=?1",
                params![id],
                Self::row_to_clipboard_item,
            )
            .optional()
        {
            let title = if !item.title.trim().is_empty() {
                item.title.trim().to_string()
            } else {
                item.content.lines().next().unwrap_or("").chars().take(60).collect()
            };
            let payload = serde_json::to_string(&item).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(
                &conn,
                "clipboard_item",
                id,
                "trashed",
                &title,
                &payload,
            );
        }
        let rows = conn.execute("DELETE FROM clipboard_items WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    // ----------------- AutoPass -----------------

    const AUTOMATION_COLS: &'static str = "id, name, description, enabled, trigger_kind, schedule_kind, schedule_expr,
                    interval_minutes, event_type, action_kind, action_config_json,
                    last_run_ms, next_run_ms, last_status, run_count, created_at_ms, updated_at_ms,
                    watch_path, threshold_mb, threshold_count, condition_logic, conditions_json, actions_json, cooldown_minutes";

    fn row_to_automation(r: &rusqlite::Row<'_>) -> rusqlite::Result<AutomationDto> {
        let cfg_raw: String = r.get(10)?;
        let cond_raw: String = r.get::<_, String>(21).unwrap_or_else(|_| "[]".to_string());
        let act_raw: String = r.get::<_, String>(22).unwrap_or_else(|_| "[]".to_string());
        Ok(AutomationDto {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            enabled: r.get::<_, i64>(3)? != 0,
            trigger_kind: r.get(4)?,
            schedule_kind: r.get(5)?,
            schedule_expr: r.get(6)?,
            interval_minutes: r.get::<_, i64>(7)?.max(1) as u64,
            event_type: r.get(8)?,
            action_kind: r.get(9)?,
            action_config: serde_json::from_str(&cfg_raw).unwrap_or(serde_json::json!({})),
            last_run_ms: r.get::<_, i64>(11)? as u64,
            next_run_ms: r.get::<_, i64>(12)? as u64,
            last_status: r.get(13)?,
            run_count: r.get::<_, i64>(14)? as u64,
            created_at_ms: r.get::<_, i64>(15)? as u64,
            updated_at_ms: r.get::<_, i64>(16)? as u64,
            watch_path: r.get::<_, String>(17).unwrap_or_default(),
            threshold_mb: r.get::<_, f64>(18).unwrap_or(0.0),
            threshold_count: r.get::<_, i64>(19).unwrap_or(0).max(0) as u64,
            condition_logic: r
                .get::<_, String>(20)
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "all".to_string()),
            conditions: json_vec(&cond_raw),
            actions: json_vec(&act_raw),
            cooldown_minutes: r.get::<_, i64>(23).unwrap_or(15).max(1) as u64,
        })
    }

    pub fn list_automations(&self) -> Result<Vec<AutomationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM automations ORDER BY updated_at_ms DESC",
            Self::AUTOMATION_COLS
        ))?;
        let rows = stmt.query_map([], Self::row_to_automation)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn get_automation(&self, id: &str) -> Result<Option<AutomationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            &format!("SELECT {} FROM automations WHERE id=?1", Self::AUTOMATION_COLS),
            params![id],
            Self::row_to_automation,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_automation(&self, req: UpsertAutomationReq) -> Result<AutomationDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Az automatizmus neve kötelező.");
        }
        let now = now_unix_ms();
        let interval = req.interval_minutes.max(1);
        let cooldown = req.cooldown_minutes.max(1);
        let cond_logic = if req.condition_logic == "any" { "any" } else { "all" }.to_string();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("auto_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing: Option<(u64, u64, u64, String)> = conn
            .query_row(
                "SELECT created_at_ms, last_run_ms, run_count, last_status FROM automations WHERE id=?1",
                params![&id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u64,
                        r.get::<_, i64>(1)? as u64,
                        r.get::<_, i64>(2)? as u64,
                        r.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()?;
        let (created_ms, last_run_ms, run_count, last_status) = existing.unwrap_or((now, 0, 0, "idle".to_string()));
        let next_run_ms = if req.enabled && req.trigger_kind == "schedule" {
            now + interval * 60_000
        } else {
            0
        };
        conn.execute(
            "INSERT OR REPLACE INTO automations (
                id, name, description, enabled, trigger_kind, schedule_kind, schedule_expr,
                interval_minutes, event_type, action_kind, action_config_json,
                last_run_ms, next_run_ms, last_status, run_count, created_at_ms, updated_at_ms,
                watch_path, threshold_mb, threshold_count, condition_logic, conditions_json, actions_json, cooldown_minutes
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
            params![
                &id,
                &name,
                req.description,
                bool_to_i64(req.enabled),
                req.trigger_kind,
                req.schedule_kind,
                req.schedule_expr,
                interval as i64,
                req.event_type,
                req.action_kind,
                serde_json::to_string(&req.action_config)?,
                last_run_ms as i64,
                next_run_ms as i64,
                last_status,
                run_count as i64,
                created_ms as i64,
                now as i64,
                req.watch_path.trim(),
                req.threshold_mb.max(0.0),
                req.threshold_count as i64,
                cond_logic,
                serde_json::to_string(&req.conditions)?,
                serde_json::to_string(&req.actions)?,
                cooldown as i64,
            ],
        )?;
        conn.query_row(
            &format!("SELECT {} FROM automations WHERE id=?1", Self::AUTOMATION_COLS),
            params![&id],
            Self::row_to_automation,
        )
        .map_err(Into::into)
    }

    pub fn delete_automation(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(rule)) = conn
            .query_row(
                &format!("SELECT {} FROM automations WHERE id=?1", Self::AUTOMATION_COLS),
                params![id],
                Self::row_to_automation,
            )
            .optional()
        {
            let payload = serde_json::to_string(&rule).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(
                &conn,
                "automation",
                id,
                "trashed",
                &rule.name,
                &payload,
            );
        }
        conn.execute("DELETE FROM automation_runs WHERE automation_id=?1", params![id])?;
        let rows = conn.execute("DELETE FROM automations WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn due_automations(&self, now_ms: u64) -> Result<Vec<AutomationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM automations WHERE enabled=1 AND trigger_kind='schedule' AND next_run_ms > 0 AND next_run_ms <= ?1",
            Self::AUTOMATION_COLS
        ))?;
        let rows = stmt.query_map(params![now_ms as i64], Self::row_to_automation)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn list_enabled_automations_by_trigger(&self, trigger_kind: &str) -> Result<Vec<AutomationDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM automations WHERE enabled=1 AND trigger_kind=?1 ORDER BY updated_at_ms DESC",
            Self::AUTOMATION_COLS
        ))?;
        let rows = stmt.query_map(params![trigger_kind], Self::row_to_automation)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn record_automation_run(
        &self,
        automation_id: &str,
        status: &str,
        trigger_source: &str,
        output: &str,
        duration_ms: u64,
    ) -> Result<AutomationRunDto> {
        let now = now_unix_ms();
        let run_id = format!("arun_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let interval_min: u64 = conn
            .query_row(
                "SELECT interval_minutes FROM automations WHERE id=?1",
                params![automation_id],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
            .unwrap_or(60)
            .max(1) as u64;
        let next_run = now + interval_min * 60_000;
        conn.execute(
            "INSERT INTO automation_runs (id, automation_id, status, trigger_source, output, duration_ms, started_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![&run_id, automation_id, status, trigger_source, output, duration_ms as i64, now as i64],
        )?;
        conn.execute(
            "UPDATE automations SET last_run_ms=?1, next_run_ms=?2, last_status=?3, run_count=run_count+1, updated_at_ms=?1 WHERE id=?4",
            params![now as i64, next_run as i64, status, automation_id],
        )?;
        Ok(AutomationRunDto {
            id: run_id,
            automation_id: automation_id.to_string(),
            status: status.to_string(),
            trigger_source: trigger_source.to_string(),
            output: output.to_string(),
            duration_ms,
            started_at_ms: now,
        })
    }

    pub fn list_automation_runs(&self, automation_id: Option<&str>) -> Result<Vec<AutomationRunDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Some(aid) = automation_id {
            let mut stmt = conn.prepare(
                "SELECT id, automation_id, status, trigger_source, output, duration_ms, started_at_ms
                 FROM automation_runs WHERE automation_id=?1 ORDER BY started_at_ms DESC LIMIT 40",
            )?;
            let rows = stmt.query_map(params![aid], |r| {
                Ok(AutomationRunDto {
                    id: r.get(0)?,
                    automation_id: r.get(1)?,
                    status: r.get(2)?,
                    trigger_source: r.get(3)?,
                    output: r.get(4)?,
                    duration_ms: r.get::<_, i64>(5)? as u64,
                    started_at_ms: r.get::<_, i64>(6)? as u64,
                })
            })?;
            return Ok(rows.filter_map(Result::ok).collect());
        }
        let mut stmt = conn.prepare(
            "SELECT id, automation_id, status, trigger_source, output, duration_ms, started_at_ms
             FROM automation_runs ORDER BY started_at_ms DESC LIMIT 60",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AutomationRunDto {
                id: r.get(0)?,
                automation_id: r.get(1)?,
                status: r.get(2)?,
                trigger_source: r.get(3)?,
                output: r.get(4)?,
                duration_ms: r.get::<_, i64>(5)? as u64,
                started_at_ms: r.get::<_, i64>(6)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    // ----------------- AgentPass Pro -----------------

    pub fn get_agent_blueprint(&self, agent_id: &str) -> Result<AgentBlueprintDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing = conn
            .query_row(
                "SELECT agent_id, persona, system_prompt, human_loop_mode, escalation_rule,
                        files_json, folders_json, memory_json, graph_json, mcps_json, apis_json,
                        tools_json, skills_json, guardrails_json, evals_json, orchestration_json,
                        subagents_json, updated_at_ms
                 FROM agent_blueprints WHERE agent_id=?1",
                params![agent_id],
                |r| {
                    Ok(AgentBlueprintDto {
                        agent_id: r.get(0)?,
                        persona: r.get(1)?,
                        system_prompt: r.get(2)?,
                        human_loop_mode: r.get(3)?,
                        escalation_rule: r.get(4)?,
                        files: json_vec(&r.get::<_, String>(5)?),
                        folders: json_vec(&r.get::<_, String>(6)?),
                        memory: json_vec(&r.get::<_, String>(7)?),
                        graph: json_vec(&r.get::<_, String>(8)?),
                        mcps: json_vec(&r.get::<_, String>(9)?),
                        apis: json_vec(&r.get::<_, String>(10)?),
                        tools: json_vec(&r.get::<_, String>(11)?),
                        skills: json_vec(&r.get::<_, String>(12)?),
                        guardrails: json_vec(&r.get::<_, String>(13)?),
                        evals: json_vec(&r.get::<_, String>(14)?),
                        orchestration: json_vec(&r.get::<_, String>(15)?),
                        subagents: json_vec(&r.get::<_, String>(16)?),
                        updated_at_ms: r.get::<_, i64>(17)? as u64,
                    })
                },
            )
            .optional()?;
        Ok(existing.unwrap_or_else(|| AgentBlueprintDto {
            agent_id: agent_id.to_string(),
            persona: String::new(),
            system_prompt: String::new(),
            human_loop_mode: default_loop_mode(),
            escalation_rule: "Bizonytalanság vagy destructív művelet esetén emberi jóváhagyás".to_string(),
            files: Vec::new(),
            folders: Vec::new(),
            memory: vec!["Session memória (episodic)".to_string()],
            graph: Vec::new(),
            mcps: vec!["SkillPass Space MCP".to_string()],
            apis: Vec::new(),
            tools: vec!["vfs_read".to_string(), "project_task_create".to_string()],
            skills: Vec::new(),
            guardrails: vec!["Nincs titkos kulcs kiszivárgás".to_string()],
            evals: Vec::new(),
            orchestration: vec!["Supervisor loop".to_string()],
            subagents: Vec::new(),
            updated_at_ms: 0,
        }))
    }

    pub fn upsert_agent_blueprint(
        &self,
        agent_id: &str,
        req: UpsertAgentBlueprintReq,
    ) -> Result<AgentBlueprintDto> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT OR REPLACE INTO agent_blueprints (
                agent_id, persona, system_prompt, human_loop_mode, escalation_rule,
                files_json, folders_json, memory_json, graph_json, mcps_json, apis_json,
                tools_json, skills_json, guardrails_json, evals_json, orchestration_json,
                subagents_json, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                agent_id,
                &req.persona,
                &req.system_prompt,
                &req.human_loop_mode,
                &req.escalation_rule,
                serde_json::to_string(&req.files)?,
                serde_json::to_string(&req.folders)?,
                serde_json::to_string(&req.memory)?,
                serde_json::to_string(&req.graph)?,
                serde_json::to_string(&req.mcps)?,
                serde_json::to_string(&req.apis)?,
                serde_json::to_string(&req.tools)?,
                serde_json::to_string(&req.skills)?,
                serde_json::to_string(&req.guardrails)?,
                serde_json::to_string(&req.evals)?,
                serde_json::to_string(&req.orchestration)?,
                serde_json::to_string(&req.subagents)?,
                now as i64,
            ],
        )?;
        Ok(AgentBlueprintDto {
            agent_id: agent_id.to_string(),
            persona: req.persona,
            system_prompt: req.system_prompt,
            human_loop_mode: req.human_loop_mode,
            escalation_rule: req.escalation_rule,
            files: req.files,
            folders: req.folders,
            memory: req.memory,
            graph: req.graph,
            mcps: req.mcps,
            apis: req.apis,
            tools: req.tools,
            skills: req.skills,
            guardrails: req.guardrails,
            evals: req.evals,
            orchestration: req.orchestration,
            subagents: req.subagents,
            updated_at_ms: now,
        })
    }

    pub fn list_agent_squads(&self) -> Result<Vec<AgentSquadDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, leader_agent_id, member_agent_ids_json, strategy,
                    shared_memory, talk_channel_id, status, created_at_ms, updated_at_ms
             FROM agent_squads ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AgentSquadDto {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                leader_agent_id: r.get(3)?,
                member_agent_ids: json_vec(&r.get::<_, String>(4)?),
                strategy: r.get(5)?,
                shared_memory: r.get(6)?,
                talk_channel_id: r.get(7)?,
                status: r.get(8)?,
                created_at_ms: r.get::<_, i64>(9)? as u64,
                updated_at_ms: r.get::<_, i64>(10)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_agent_squad(&self, req: UpsertAgentSquadReq) -> Result<AgentSquadDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Squad name cannot be empty");
        }
        let now = now_unix_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("sqd_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_ms: u64 = conn
            .query_row(
                "SELECT created_at_ms FROM agent_squads WHERE id=?1",
                params![&id],
                |r| r.get::<_, i64>(0).map(|v| v as u64),
            )
            .optional()?
            .unwrap_or(now);
        conn.execute(
            "INSERT OR REPLACE INTO agent_squads (id, name, description, leader_agent_id, member_agent_ids_json, strategy, shared_memory, talk_channel_id, status, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                &id,
                &name,
                &req.description,
                &req.leader_agent_id,
                serde_json::to_string(&req.member_agent_ids)?,
                &req.strategy,
                &req.shared_memory,
                &req.talk_channel_id,
                &req.status,
                created_ms as i64,
                now as i64,
            ],
        )?;
        Ok(AgentSquadDto {
            id,
            name,
            description: req.description,
            leader_agent_id: req.leader_agent_id,
            member_agent_ids: req.member_agent_ids,
            strategy: req.strategy,
            shared_memory: req.shared_memory,
            talk_channel_id: req.talk_channel_id,
            status: req.status,
            created_at_ms: created_ms,
            updated_at_ms: now,
        })
    }

    pub fn delete_agent_squad(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM agent_squads WHERE id=?1", params![id])? > 0)
    }

    pub fn list_agent_workflows(&self) -> Result<Vec<AgentWorkflowDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, trigger_kind, squad_id, steps_json, enabled,
                    last_run_ms, last_status, created_at_ms, updated_at_ms
             FROM agent_workflows ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AgentWorkflowDto {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                trigger_kind: r.get(3)?,
                squad_id: r.get(4)?,
                steps: json_vec(&r.get::<_, String>(5)?),
                enabled: r.get::<_, i64>(6)? != 0,
                last_run_ms: r.get::<_, i64>(7)? as u64,
                last_status: r.get(8)?,
                created_at_ms: r.get::<_, i64>(9)? as u64,
                updated_at_ms: r.get::<_, i64>(10)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_agent_workflow(&self, req: UpsertAgentWorkflowReq) -> Result<AgentWorkflowDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Workflow name cannot be empty");
        }
        let now = now_unix_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("wfl_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing: Option<(u64, u64, String)> = conn
            .query_row(
                "SELECT created_at_ms, last_run_ms, last_status FROM agent_workflows WHERE id=?1",
                params![&id],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64, r.get(2)?)),
            )
            .optional()?;
        let (created_ms, last_run_ms, last_status) = existing.unwrap_or((now, 0, "idle".to_string()));
        conn.execute(
            "INSERT OR REPLACE INTO agent_workflows (id, name, description, trigger_kind, squad_id, steps_json, enabled, last_run_ms, last_status, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                &id,
                &name,
                &req.description,
                &req.trigger_kind,
                &req.squad_id,
                serde_json::to_string(&req.steps)?,
                bool_to_i64(req.enabled),
                last_run_ms as i64,
                &last_status,
                created_ms as i64,
                now as i64,
            ],
        )?;
        Ok(AgentWorkflowDto {
            id,
            name,
            description: req.description,
            trigger_kind: req.trigger_kind,
            squad_id: req.squad_id,
            steps: req.steps,
            enabled: req.enabled,
            last_run_ms,
            last_status,
            created_at_ms: created_ms,
            updated_at_ms: now,
        })
    }

    pub fn mark_workflow_run(&self, id: &str, status: &str) -> Result<Option<AgentWorkflowDto>> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE agent_workflows SET last_run_ms=?1, last_status=?2, updated_at_ms=?1 WHERE id=?3",
            params![now as i64, status, id],
        )?;
        conn.query_row(
            "SELECT id, name, description, trigger_kind, squad_id, steps_json, enabled,
                    last_run_ms, last_status, created_at_ms, updated_at_ms
             FROM agent_workflows WHERE id=?1",
            params![id],
            |r| {
                Ok(AgentWorkflowDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    description: r.get(2)?,
                    trigger_kind: r.get(3)?,
                    squad_id: r.get(4)?,
                    steps: json_vec(&r.get::<_, String>(5)?),
                    enabled: r.get::<_, i64>(6)? != 0,
                    last_run_ms: r.get::<_, i64>(7)? as u64,
                    last_status: r.get(8)?,
                    created_at_ms: r.get::<_, i64>(9)? as u64,
                    updated_at_ms: r.get::<_, i64>(10)? as u64,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn delete_agent_workflow(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM agent_workflows WHERE id=?1", params![id])? > 0)
    }

    pub fn list_agent_protocols(&self) -> Result<Vec<AgentProtocolDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, event_trigger, severity, condition_expr, actions_json, enabled,
                    triggered_count, created_at_ms, updated_at_ms
             FROM agent_protocols ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AgentProtocolDto {
                id: r.get(0)?,
                name: r.get(1)?,
                event_trigger: r.get(2)?,
                severity: r.get(3)?,
                condition_expr: r.get(4)?,
                actions: json_vec(&r.get::<_, String>(5)?),
                enabled: r.get::<_, i64>(6)? != 0,
                triggered_count: r.get::<_, i64>(7)? as u64,
                created_at_ms: r.get::<_, i64>(8)? as u64,
                updated_at_ms: r.get::<_, i64>(9)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_agent_protocol(&self, req: UpsertAgentProtocolReq) -> Result<AgentProtocolDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Protocol name cannot be empty");
        }
        let now = now_unix_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("prt_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing: Option<(u64, u64)> = conn
            .query_row(
                "SELECT created_at_ms, triggered_count FROM agent_protocols WHERE id=?1",
                params![&id],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64)),
            )
            .optional()?;
        let (created_ms, triggered_count) = existing.unwrap_or((now, 0));
        conn.execute(
            "INSERT OR REPLACE INTO agent_protocols (id, name, event_trigger, severity, condition_expr, actions_json, enabled, triggered_count, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &id,
                &name,
                &req.event_trigger,
                &req.severity,
                &req.condition_expr,
                serde_json::to_string(&req.actions)?,
                bool_to_i64(req.enabled),
                triggered_count as i64,
                created_ms as i64,
                now as i64,
            ],
        )?;
        Ok(AgentProtocolDto {
            id,
            name,
            event_trigger: req.event_trigger,
            severity: req.severity,
            condition_expr: req.condition_expr,
            actions: req.actions,
            enabled: req.enabled,
            triggered_count,
            created_at_ms: created_ms,
            updated_at_ms: now,
        })
    }

    pub fn delete_agent_protocol(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM agent_protocols WHERE id=?1", params![id])? > 0)
    }

    // ----------------- CloudPass -----------------

    const CLOUD_CONN_COLS: &'static str = "id, name, provider, host, port, bucket, region, remote_path, username,
                    vault_secret_id, sync_mode, status, last_checked_ms, last_error, created_at_ms, updated_at_ms,
                    usage_mode, mount_label, mount_local_dir, mounted, backup_schedule, backup_source_uri";

    fn row_to_cloud_conn(r: &rusqlite::Row<'_>) -> rusqlite::Result<CloudConnectionDto> {
        let sid: String = r.get(9)?;
        Ok(CloudConnectionDto {
            id: r.get(0)?,
            name: r.get(1)?,
            provider: r.get(2)?,
            host: r.get(3)?,
            port: r.get::<_, i64>(4)? as u16,
            bucket: r.get(5)?,
            region: r.get(6)?,
            remote_path: r.get(7)?,
            username: r.get(8)?,
            has_secret: !sid.is_empty(),
            vault_secret_id: sid,
            sync_mode: r.get(10)?,
            status: r.get(11)?,
            last_checked_ms: r.get::<_, i64>(12)? as u64,
            last_error: r.get(13)?,
            created_at_ms: r.get::<_, i64>(14)? as u64,
            updated_at_ms: r.get::<_, i64>(15)? as u64,
            usage_mode: r
                .get::<_, String>(16)
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "backup_only".to_string()),
            mount_label: r.get::<_, String>(17).unwrap_or_default(),
            mount_local_dir: r.get::<_, String>(18).unwrap_or_default(),
            mounted: r.get::<_, i64>(19).unwrap_or(0) != 0,
            backup_schedule: r
                .get::<_, String>(20)
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "manual".to_string()),
            backup_source_uri: r.get::<_, String>(21).unwrap_or_default(),
        })
    }

    pub fn list_cloud_connections(&self) -> Result<Vec<CloudConnectionDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM cloud_connections ORDER BY updated_at_ms DESC",
            Self::CLOUD_CONN_COLS
        ))?;
        let rows = stmt.query_map([], Self::row_to_cloud_conn)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn get_cloud_connection(&self, id: &str) -> Result<Option<CloudConnectionDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            &format!("SELECT {} FROM cloud_connections WHERE id=?1", Self::CLOUD_CONN_COLS),
            params![id],
            Self::row_to_cloud_conn,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_cloud_connection(&self, req: UpsertCloudConnectionReq) -> Result<CloudConnectionDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Connection name cannot be empty");
        }
        let mut vault_secret_id = req.vault_secret_id.trim().to_string();
        if let Some(secret) = req.secret_plaintext.filter(|s| !s.trim().is_empty())
            && self.status().is_ok_and(|s| s.unlocked)
            && let Ok(saved) = self.put_secret(&format!("CloudPass: {name}"), &req.provider, &secret) {
                vault_secret_id = saved.id;
            }
        let default_port = match req.provider.as_str() {
            "ftp" => 21,
            "ftps" => 990,
            "sftp" => 22,
            _ => 443,
        };
        let port = if req.port == 0 { default_port } else { req.port };
        let usage_mode = match req.usage_mode.as_str() {
            "virtual_drive" | "backup_only" | "both" => req.usage_mode.clone(),
            _ => {
                if req.sync_mode == "mount" {
                    "virtual_drive".to_string()
                } else {
                    "backup_only".to_string()
                }
            }
        };
        let now = now_unix_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("cld_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing: Option<(u64, String, u64, String, String, bool)> = conn
            .query_row(
                "SELECT created_at_ms, status, last_checked_ms, last_error, vault_secret_id, mounted FROM cloud_connections WHERE id=?1",
                params![&id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u64,
                        r.get(1)?,
                        r.get::<_, i64>(2)? as u64,
                        r.get(3)?,
                        r.get(4)?,
                        r.get::<_, i64>(5).unwrap_or(0) != 0,
                    ))
                },
            )
            .optional()?;
        let (created_ms, status, last_checked_ms, last_error, prev_sid, prev_mounted) =
            existing.unwrap_or((now, "untested".to_string(), 0, String::new(), String::new(), false));
        if vault_secret_id.is_empty() {
            vault_secret_id = prev_sid;
        }
        let mounted = req.mounted || prev_mounted;
        let mount_label = if req.mount_label.trim().is_empty() {
            name.clone()
        } else {
            req.mount_label.trim().to_string()
        };
        let backup_schedule = if req.backup_schedule.trim().is_empty() {
            "manual".to_string()
        } else {
            req.backup_schedule.trim().to_string()
        };
        conn.execute(
            "INSERT OR REPLACE INTO cloud_connections (
                id, name, provider, host, port, bucket, region, remote_path, username,
                vault_secret_id, sync_mode, status, last_checked_ms, last_error, created_at_ms, updated_at_ms,
                usage_mode, mount_label, mount_local_dir, mounted, backup_schedule, backup_source_uri
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
            params![
                &id,
                &name,
                req.provider,
                req.host.trim(),
                port as i64,
                req.bucket.trim(),
                req.region.trim(),
                req.remote_path.trim(),
                req.username.trim(),
                &vault_secret_id,
                req.sync_mode,
                status,
                last_checked_ms as i64,
                last_error,
                created_ms as i64,
                now as i64,
                usage_mode,
                mount_label,
                req.mount_local_dir.trim(),
                bool_to_i64(mounted),
                backup_schedule,
                req.backup_source_uri.trim(),
            ],
        )?;
        conn.query_row(
            &format!("SELECT {} FROM cloud_connections WHERE id=?1", Self::CLOUD_CONN_COLS),
            params![&id],
            Self::row_to_cloud_conn,
        )
        .map_err(Into::into)
    }

    pub fn set_cloud_connection_mounted(
        &self,
        id: &str,
        mounted: bool,
        mount_local_dir: Option<&str>,
    ) -> Result<Option<CloudConnectionDto>> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Some(dir) = mount_local_dir {
            conn.execute(
                "UPDATE cloud_connections SET mounted=?1, mount_local_dir=?2, updated_at_ms=?3 WHERE id=?4",
                params![bool_to_i64(mounted), dir, now as i64, id],
            )?;
        } else {
            conn.execute(
                "UPDATE cloud_connections SET mounted=?1, updated_at_ms=?2 WHERE id=?3",
                params![bool_to_i64(mounted), now as i64, id],
            )?;
        }
        conn.query_row(
            &format!("SELECT {} FROM cloud_connections WHERE id=?1", Self::CLOUD_CONN_COLS),
            params![id],
            Self::row_to_cloud_conn,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_mounted_cloud_drives(&self) -> Result<Vec<CloudConnectionDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM cloud_connections WHERE mounted=1 AND usage_mode IN ('virtual_drive', 'both') ORDER BY name ASC",
            Self::CLOUD_CONN_COLS
        ))?;
        let rows = stmt.query_map([], Self::row_to_cloud_conn)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn update_cloud_connection_status(
        &self,
        id: &str,
        status: &str,
        last_error: &str,
    ) -> Result<Option<CloudConnectionDto>> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE cloud_connections SET status=?1, last_checked_ms=?2, last_error=?3, updated_at_ms=?2 WHERE id=?4",
            params![status, now as i64, last_error, id],
        )?;
        conn.query_row(
            &format!("SELECT {} FROM cloud_connections WHERE id=?1", Self::CLOUD_CONN_COLS),
            params![id],
            Self::row_to_cloud_conn,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn delete_cloud_connection(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM cloud_connections WHERE id=?1", params![id])? > 0)
    }

    // ----------------- ContactsPass Directory (Companies, People, Agent Meta) -----------------

    const COMPANY_SELECT_COLS: &'static str = "
        id, name, company_type, parent_company_id, tax_number, registration_number,
        industry, website, email, phone, address, billing_address, bank_iban,
        skillpass_org_id, skillpass_org_name, tags_json, groups_json, notes,
        created_at_ms, updated_at_ms, org_department,
        short_name, legal_form, company_status, eu_vat_number, ksh_stat_code,
        founding_date, teaor_primary, teaor_secondary_json, registered_capital, currency,
        authorized_signatories_json, owners_ubo_json, headcount_tier, annual_revenue_tier,
        sites_branches_json, bank_accounts_json, payment_terms_days, billing_email,
        sla_level, linkedin_url, crm_stage, deal_value, deal_currency,
        owner_contact_id, next_followup_ms, custom_fields_json, merged_into_id";

    fn row_to_company(r: &rusqlite::Row<'_>) -> rusqlite::Result<CompanyDto> {
        Ok(CompanyDto {
            id: r.get(0)?,
            name: r.get(1)?,
            company_type: r.get(2)?,
            parent_company_id: r.get(3)?,
            tax_number: r.get(4)?,
            registration_number: r.get(5)?,
            industry: r.get(6)?,
            website: r.get(7)?,
            email: r.get(8)?,
            phone: r.get(9)?,
            address: r.get(10)?,
            billing_address: r.get(11)?,
            bank_iban: r.get(12)?,
            skillpass_org_id: r.get(13)?,
            skillpass_org_name: r.get(14)?,
            tags: json_vec(&r.get::<_, String>(15)?),
            groups: json_vec(&r.get::<_, String>(16)?),
            notes: r.get(17)?,
            created_at_ms: r.get::<_, i64>(18)? as u64,
            updated_at_ms: r.get::<_, i64>(19)? as u64,
            org_department: r.get::<_, String>(20).unwrap_or_default(),
            short_name: r.get::<_, String>(21).unwrap_or_default(),
            legal_form: r.get::<_, String>(22).unwrap_or_default(),
            company_status: r.get::<_, String>(23).unwrap_or_else(|_| "active".into()),
            eu_vat_number: r.get::<_, String>(24).unwrap_or_default(),
            ksh_stat_code: r.get::<_, String>(25).unwrap_or_default(),
            founding_date: r.get::<_, String>(26).unwrap_or_default(),
            teaor_primary: r.get::<_, String>(27).unwrap_or_default(),
            teaor_secondary: json_parse_or(&r.get::<_, String>(28).unwrap_or_else(|_| "[]".into())),
            registered_capital: r.get::<_, String>(29).unwrap_or_default(),
            currency: r.get::<_, String>(30).unwrap_or_else(|_| "HUF".into()),
            authorized_signatories: json_parse_or(
                &r.get::<_, String>(31).unwrap_or_else(|_| "[]".into()),
            ),
            owners_ubo: json_parse_or(&r.get::<_, String>(32).unwrap_or_else(|_| "[]".into())),
            headcount_tier: r.get::<_, String>(33).unwrap_or_default(),
            annual_revenue_tier: r.get::<_, String>(34).unwrap_or_default(),
            sites_branches: json_parse_or(&r.get::<_, String>(35).unwrap_or_else(|_| "[]".into())),
            bank_accounts: json_parse_or(&r.get::<_, String>(36).unwrap_or_else(|_| "[]".into())),
            payment_terms_days: r.get::<_, i64>(37).unwrap_or(30),
            billing_email: r.get::<_, String>(38).unwrap_or_default(),
            sla_level: r.get::<_, String>(39).unwrap_or_default(),
            linkedin_url: r.get::<_, String>(40).unwrap_or_default(),
            crm_stage: r.get::<_, String>(41).unwrap_or_else(|_| "active".into()),
            deal_value: r.get::<_, f64>(42).unwrap_or(0.0),
            deal_currency: r.get::<_, String>(43).unwrap_or_else(|_| "HUF".into()),
            owner_contact_id: r.get::<_, String>(44).unwrap_or_default(),
            next_followup_ms: r.get::<_, i64>(45).unwrap_or(0).max(0) as u64,
            custom_fields: json_parse_or(&r.get::<_, String>(46).unwrap_or_else(|_| "{}".into())),
            merged_into_id: r.get::<_, String>(47).unwrap_or_default(),
            merged_children: Vec::new(),
        })
    }

    pub fn list_companies(&self) -> Result<Vec<CompanyDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM companies ORDER BY name ASC",
            Self::COMPANY_SELECT_COLS
        ))?;
        let mut all: Vec<CompanyDto> = stmt.query_map([], Self::row_to_company)?.filter_map(Result::ok).collect();
        let mut children_map: HashMap<String, Vec<MergedContactSummaryDto>> = HashMap::new();
        for c in &all {
            let parent = c.merged_into_id.trim();
            if !parent.is_empty() {
                children_map.entry(parent.to_string()).or_default().push(MergedContactSummaryDto {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    email: c.email.clone(),
                    phone: c.phone.clone(),
                    company: c.legal_form.clone(),
                    role_tag: c.company_type.clone(),
                    source: "company".to_string(),
                    merged_into_id: parent.to_string(),
                });
            }
        }
        for c in &mut all {
            if let Some(ch) = children_map.remove(&c.id) {
                c.merged_children = ch;
            }
        }
        Ok(all)
    }

    pub fn upsert_company(&self, req: UpsertCompanyReq) -> Result<CompanyDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("A cég neve kötelező.");
        }
        let now = now_unix_ms();
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("cmp_{}", Uuid::new_v4().simple()));
        let company_status = if req.company_status.trim().is_empty() {
            "active".to_string()
        } else {
            req.company_status.trim().to_string()
        };
        let currency = if req.currency.trim().is_empty() {
            "HUF".to_string()
        } else {
            req.currency.trim().to_string()
        };
        let crm_stage = if req.crm_stage.trim().is_empty() {
            "active".to_string()
        } else {
            req.crm_stage.trim().to_string()
        };
        let deal_currency = if req.deal_currency.trim().is_empty() {
            "HUF".to_string()
        } else {
            req.deal_currency.trim().to_string()
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_ms: u64 = conn
            .query_row("SELECT created_at_ms FROM companies WHERE id=?1", params![&id], |r| {
                r.get::<_, i64>(0).map(|v| v as u64)
            })
            .optional()?
            .unwrap_or(now);
        conn.execute(
            "INSERT OR REPLACE INTO companies (
                id, name, company_type, parent_company_id, tax_number, registration_number,
                industry, website, email, phone, address, billing_address, bank_iban,
                skillpass_org_id, skillpass_org_name, tags_json, groups_json, notes,
                created_at_ms, updated_at_ms, org_department,
                short_name, legal_form, company_status, eu_vat_number, ksh_stat_code,
                founding_date, teaor_primary, teaor_secondary_json, registered_capital, currency,
                authorized_signatories_json, owners_ubo_json, headcount_tier, annual_revenue_tier,
                sites_branches_json, bank_accounts_json, payment_terms_days, billing_email,
                sla_level, linkedin_url, crm_stage, deal_value, deal_currency,
                owner_contact_id, next_followup_ms, custom_fields_json, merged_into_id
             ) VALUES (
                :id, :name, :company_type, :parent_company_id, :tax_number, :registration_number,
                :industry, :website, :email, :phone, :address, :billing_address, :bank_iban,
                :skillpass_org_id, :skillpass_org_name, :tags_json, :groups_json, :notes,
                :created_at_ms, :updated_at_ms, :org_department,
                :short_name, :legal_form, :company_status, :eu_vat_number, :ksh_stat_code,
                :founding_date, :teaor_primary, :teaor_secondary_json, :registered_capital, :currency,
                :authorized_signatories_json, :owners_ubo_json, :headcount_tier, :annual_revenue_tier,
                :sites_branches_json, :bank_accounts_json, :payment_terms_days, :billing_email,
                :sla_level, :linkedin_url, :crm_stage, :deal_value, :deal_currency,
                :owner_contact_id, :next_followup_ms, :custom_fields_json, :merged_into_id
             )",
            named_params! {
                ":id": &id,
                ":name": &name,
                ":company_type": &req.company_type,
                ":parent_company_id": req.parent_company_id.trim(),
                ":tax_number": req.tax_number.trim(),
                ":registration_number": req.registration_number.trim(),
                ":industry": req.industry.trim(),
                ":website": req.website.trim(),
                ":email": req.email.trim(),
                ":phone": req.phone.trim(),
                ":address": req.address.trim(),
                ":billing_address": req.billing_address.trim(),
                ":bank_iban": req.bank_iban.trim(),
                ":skillpass_org_id": req.skillpass_org_id.trim(),
                ":skillpass_org_name": req.skillpass_org_name.trim(),
                ":tags_json": serde_json::to_string(&req.tags)?,
                ":groups_json": serde_json::to_string(&req.groups)?,
                ":notes": &req.notes,
                ":created_at_ms": created_ms as i64,
                ":updated_at_ms": now as i64,
                ":org_department": req.org_department.trim(),
                ":short_name": req.short_name.trim(),
                ":legal_form": req.legal_form.trim(),
                ":company_status": &company_status,
                ":eu_vat_number": req.eu_vat_number.trim(),
                ":ksh_stat_code": req.ksh_stat_code.trim(),
                ":founding_date": req.founding_date.trim(),
                ":teaor_primary": req.teaor_primary.trim(),
                ":teaor_secondary_json": serde_json::to_string(&req.teaor_secondary)?,
                ":registered_capital": req.registered_capital.trim(),
                ":currency": &currency,
                ":authorized_signatories_json": serde_json::to_string(&req.authorized_signatories)?,
                ":owners_ubo_json": serde_json::to_string(&req.owners_ubo)?,
                ":headcount_tier": req.headcount_tier.trim(),
                ":annual_revenue_tier": req.annual_revenue_tier.trim(),
                ":sites_branches_json": serde_json::to_string(&req.sites_branches)?,
                ":bank_accounts_json": serde_json::to_string(&req.bank_accounts)?,
                ":payment_terms_days": if req.payment_terms_days == 0 { 30 } else { req.payment_terms_days },
                ":billing_email": req.billing_email.trim(),
                ":sla_level": req.sla_level.trim(),
                ":linkedin_url": req.linkedin_url.trim(),
                ":crm_stage": &crm_stage,
                ":deal_value": req.deal_value,
                ":deal_currency": &deal_currency,
                ":owner_contact_id": req.owner_contact_id.trim(),
                ":next_followup_ms": req.next_followup_ms as i64,
                ":custom_fields_json": serde_json::to_string(&req.custom_fields)?,
                ":merged_into_id": req.merged_into_id.trim(),
            },
        )?;
        conn.query_row(
            &format!("SELECT {} FROM companies WHERE id=?1", Self::COMPANY_SELECT_COLS),
            params![&id],
            Self::row_to_company,
        )
        .map_err(Into::into)
    }

    pub fn delete_company(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM companies WHERE id=?1", params![id])? > 0)
    }

    pub fn list_agent_contact_meta(&self) -> Result<Vec<AgentContactMetaDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT agent_id, company_id, organization_ids_json, tags_json, groups_json, notes, updated_at_ms
             FROM agent_contact_meta",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AgentContactMetaDto {
                agent_id: r.get(0)?,
                company_id: r.get(1)?,
                organization_ids: json_vec(&r.get::<_, String>(2)?),
                tags: json_vec(&r.get::<_, String>(3)?),
                groups: json_vec(&r.get::<_, String>(4)?),
                notes: r.get(5)?,
                updated_at_ms: r.get::<_, i64>(6)? as u64,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_agent_contact_meta(
        &self,
        agent_id: &str,
        req: UpsertAgentContactMetaReq,
    ) -> Result<AgentContactMetaDto> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT OR REPLACE INTO agent_contact_meta (
                agent_id, company_id, organization_ids_json, tags_json, groups_json, notes, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                agent_id,
                req.company_id.trim(),
                serde_json::to_string(&req.organization_ids)?,
                serde_json::to_string(&req.tags)?,
                serde_json::to_string(&req.groups)?,
                req.notes,
                now as i64,
            ],
        )?;
        Ok(AgentContactMetaDto {
            agent_id: agent_id.to_string(),
            company_id: req.company_id.trim().to_string(),
            organization_ids: req.organization_ids,
            tags: req.tags,
            groups: req.groups,
            notes: req.notes,
            updated_at_ms: now,
        })
    }

    pub fn list_people_directory(&self) -> Result<Vec<PersonDirectoryDto>> {
        let base = self.list_contacts_with_options(true)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut meta_map: HashMap<String, PersonDirectoryDto> = HashMap::new();
        let mut stmt = conn.prepare(
            "SELECT id, title, company_id, organization_ids_json, tags_json, groups_json,
                    department, manager_contact_id, org_position,
                    salutation, first_name, last_name, extra_emails_json, extra_phones_json,
                    whatsapp, telegram, signal_handle, preferred_language, timezone,
                    birthday, nameday, linkedin_url, website, address, tax_id,
                    gdpr_consent_status, gdpr_legal_basis, gdpr_consent_date,
                    crm_stage, deal_value, deal_currency, owner_contact_id,
                    next_followup_ms, custom_fields_json, merged_into_id
             FROM contacts",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(PersonDirectoryDto {
                id: r.get(0)?,
                title: r.get::<_, String>(1).unwrap_or_default(),
                company_id: r.get::<_, String>(2).unwrap_or_default(),
                organization_ids: json_vec::<String>(
                    &r.get::<_, String>(3).unwrap_or_else(|_| "[]".to_string()),
                ),
                tags: json_vec::<String>(&r.get::<_, String>(4).unwrap_or_else(|_| "[]".to_string())),
                groups: json_vec::<String>(&r.get::<_, String>(5).unwrap_or_else(|_| "[]".to_string())),
                department: r.get::<_, String>(6).unwrap_or_default(),
                manager_contact_id: r.get::<_, String>(7).unwrap_or_default(),
                org_position: r.get::<_, String>(8).unwrap_or_default(),
                salutation: r.get::<_, String>(9).unwrap_or_default(),
                first_name: r.get::<_, String>(10).unwrap_or_default(),
                last_name: r.get::<_, String>(11).unwrap_or_default(),
                extra_emails: json_parse_or(&r.get::<_, String>(12).unwrap_or_else(|_| "[]".into())),
                extra_phones: json_parse_or(&r.get::<_, String>(13).unwrap_or_else(|_| "[]".into())),
                whatsapp: r.get::<_, String>(14).unwrap_or_default(),
                telegram: r.get::<_, String>(15).unwrap_or_default(),
                signal_handle: r.get::<_, String>(16).unwrap_or_default(),
                preferred_language: r.get::<_, String>(17).unwrap_or_default(),
                timezone: r.get::<_, String>(18).unwrap_or_default(),
                birthday: r.get::<_, String>(19).unwrap_or_default(),
                nameday: r.get::<_, String>(20).unwrap_or_default(),
                linkedin_url: r.get::<_, String>(21).unwrap_or_default(),
                website: r.get::<_, String>(22).unwrap_or_default(),
                address: r.get::<_, String>(23).unwrap_or_default(),
                tax_id: r.get::<_, String>(24).unwrap_or_default(),
                gdpr_consent_status: r.get::<_, String>(25).unwrap_or_else(|_| "unknown".into()),
                gdpr_legal_basis: r.get::<_, String>(26).unwrap_or_default(),
                gdpr_consent_date: r.get::<_, String>(27).unwrap_or_default(),
                crm_stage: r.get::<_, String>(28).unwrap_or_else(|_| "active".into()),
                deal_value: r.get::<_, f64>(29).unwrap_or(0.0),
                deal_currency: r.get::<_, String>(30).unwrap_or_else(|_| "HUF".into()),
                owner_contact_id: r.get::<_, String>(31).unwrap_or_default(),
                next_followup_ms: r.get::<_, i64>(32).unwrap_or(0).max(0) as u64,
                custom_fields: json_parse_or(&r.get::<_, String>(33).unwrap_or_else(|_| "{}".into())),
                merged_into_id: r.get::<_, String>(34).unwrap_or_default(),
                ..Default::default()
            })
        })?;
        for row in rows.flatten() {
            meta_map.insert(row.id.clone(), row);
        }
        let mut people: Vec<PersonDirectoryDto> = base
            .into_iter()
            .map(|c| {
                let mut m = meta_map.remove(&c.id).unwrap_or_default();
                m.id = c.id;
                m.name = c.name;
                m.email = c.email;
                m.phone = c.phone;
                m.company = c.company;
                m.role_tag = c.role_tag;
                m.skillpass_id = c.skillpass_id;
                m.source = c.source;
                m.notes = c.notes;
                m.created_at_ms = c.created_at_ms;
                if m.crm_stage.is_empty() {
                    m.crm_stage = "active".to_string();
                }
                if m.gdpr_consent_status.is_empty() {
                    m.gdpr_consent_status = "unknown".to_string();
                }
                if m.deal_currency.is_empty() {
                    m.deal_currency = "HUF".to_string();
                }
                m
            })
            .collect();

        let mut children_map: HashMap<String, Vec<MergedContactSummaryDto>> = HashMap::new();
        for p in &people {
            let parent = p.merged_into_id.trim();
            if !parent.is_empty() {
                children_map.entry(parent.to_string()).or_default().push(MergedContactSummaryDto {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    email: p.email.clone(),
                    phone: p.phone.clone(),
                    company: p.company.clone(),
                    role_tag: p.role_tag.clone(),
                    source: p.source.clone(),
                    merged_into_id: parent.to_string(),
                });
            }
        }
        for p in &mut people {
            if let Some(ch) = children_map.remove(&p.id) {
                p.merged_children = ch;
            }
        }
        Ok(people)
    }

    pub fn upsert_person_directory(&self, req: UpsertPersonDirectoryReq) -> Result<PersonDirectoryDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Contact name cannot be empty");
        }
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("cnt_{}", Uuid::new_v4().simple()));
        let manager_id = if req.manager_contact_id.trim() == id {
            String::new()
        } else {
            req.manager_contact_id.trim().to_string()
        };
        let gdpr_consent_status = if req.gdpr_consent_status.trim().is_empty() {
            "unknown".to_string()
        } else {
            req.gdpr_consent_status.trim().to_string()
        };
        let crm_stage = if req.crm_stage.trim().is_empty() {
            "active".to_string()
        } else {
            req.crm_stage.trim().to_string()
        };
        let deal_currency = if req.deal_currency.trim().is_empty() {
            "HUF".to_string()
        } else {
            req.deal_currency.trim().to_string()
        };
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing_created_and_source: Option<(i64, String)> = conn
            .query_row(
                "SELECT created_at_ms, source FROM contacts WHERE id=?1",
                params![&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let created_ms = existing_created_and_source
            .as_ref()
            .map(|x| x.0 as u64)
            .unwrap_or(now);
        let source_val = existing_created_and_source
            .map(|x| x.1)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "manual".to_string());

        conn.execute(
            "INSERT INTO contacts (
                id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms,
                title, company_id, organization_ids_json, tags_json, groups_json,
                department, manager_contact_id, org_position,
                salutation, first_name, last_name, extra_emails_json, extra_phones_json,
                whatsapp, telegram, signal_handle, preferred_language, timezone,
                birthday, nameday, linkedin_url, website, address, tax_id,
                gdpr_consent_status, gdpr_legal_basis, gdpr_consent_date,
                crm_stage, deal_value, deal_currency, owner_contact_id,
                next_followup_ms, custom_fields_json, merged_into_id
             ) VALUES (
                :id, :name, :email, :phone, :company, :role_tag, :skillpass_id, :source, :notes, :created_at_ms,
                :title, :company_id, :organization_ids_json, :tags_json, :groups_json,
                :department, :manager_contact_id, :org_position,
                :salutation, :first_name, :last_name, :extra_emails_json, :extra_phones_json,
                :whatsapp, :telegram, :signal_handle, :preferred_language, :timezone,
                :birthday, :nameday, :linkedin_url, :website, :address, :tax_id,
                :gdpr_consent_status, :gdpr_legal_basis, :gdpr_consent_date,
                :crm_stage, :deal_value, :deal_currency, :owner_contact_id,
                :next_followup_ms, :custom_fields_json, :merged_into_id
             )
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name,
               email=excluded.email,
               phone=excluded.phone,
               company=excluded.company,
               role_tag=excluded.role_tag,
               skillpass_id=excluded.skillpass_id,
               notes=excluded.notes,
               title=excluded.title,
               company_id=excluded.company_id,
               organization_ids_json=excluded.organization_ids_json,
               tags_json=excluded.tags_json,
               groups_json=excluded.groups_json,
               department=excluded.department,
               manager_contact_id=excluded.manager_contact_id,
               org_position=excluded.org_position,
               salutation=excluded.salutation,
               first_name=excluded.first_name,
               last_name=excluded.last_name,
               extra_emails_json=excluded.extra_emails_json,
               extra_phones_json=excluded.extra_phones_json,
               whatsapp=excluded.whatsapp,
               telegram=excluded.telegram,
               signal_handle=excluded.signal_handle,
               preferred_language=excluded.preferred_language,
               timezone=excluded.timezone,
               birthday=excluded.birthday,
               nameday=excluded.nameday,
               linkedin_url=excluded.linkedin_url,
               website=excluded.website,
               address=excluded.address,
               tax_id=excluded.tax_id,
               gdpr_consent_status=excluded.gdpr_consent_status,
               gdpr_legal_basis=excluded.gdpr_legal_basis,
               gdpr_consent_date=excluded.gdpr_consent_date,
               crm_stage=excluded.crm_stage,
               deal_value=excluded.deal_value,
               deal_currency=excluded.deal_currency,
               owner_contact_id=excluded.owner_contact_id,
               next_followup_ms=excluded.next_followup_ms,
               custom_fields_json=excluded.custom_fields_json,
               merged_into_id=excluded.merged_into_id",
            named_params! {
                ":id": &id,
                ":name": &name,
                ":email": req.email.trim(),
                ":phone": req.phone.trim(),
                ":company": req.company.trim(),
                ":role_tag": req.role_tag.trim(),
                ":skillpass_id": req.skillpass_id.trim(),
                ":source": &source_val,
                ":notes": &req.notes,
                ":created_at_ms": created_ms as i64,
                ":title": req.title.trim(),
                ":company_id": req.company_id.trim(),
                ":organization_ids_json": serde_json::to_string(&req.organization_ids)?,
                ":tags_json": serde_json::to_string(&req.tags)?,
                ":groups_json": serde_json::to_string(&req.groups)?,
                ":department": req.department.trim(),
                ":manager_contact_id": &manager_id,
                ":org_position": req.org_position.trim(),
                ":salutation": req.salutation.trim(),
                ":first_name": req.first_name.trim(),
                ":last_name": req.last_name.trim(),
                ":extra_emails_json": serde_json::to_string(&req.extra_emails)?,
                ":extra_phones_json": serde_json::to_string(&req.extra_phones)?,
                ":whatsapp": req.whatsapp.trim(),
                ":telegram": req.telegram.trim(),
                ":signal_handle": req.signal_handle.trim(),
                ":preferred_language": req.preferred_language.trim(),
                ":timezone": req.timezone.trim(),
                ":birthday": req.birthday.trim(),
                ":nameday": req.nameday.trim(),
                ":linkedin_url": req.linkedin_url.trim(),
                ":website": req.website.trim(),
                ":address": req.address.trim(),
                ":tax_id": req.tax_id.trim(),
                ":gdpr_consent_status": &gdpr_consent_status,
                ":gdpr_legal_basis": req.gdpr_legal_basis.trim(),
                ":gdpr_consent_date": req.gdpr_consent_date.trim(),
                ":crm_stage": &crm_stage,
                ":deal_value": req.deal_value,
                ":deal_currency": &deal_currency,
                ":owner_contact_id": req.owner_contact_id.trim(),
                ":next_followup_ms": req.next_followup_ms as i64,
                ":custom_fields_json": serde_json::to_string(&req.custom_fields)?,
                ":merged_into_id": req.merged_into_id.trim(),
            },
        )?;
        Ok(PersonDirectoryDto {
            id,
            name,
            email: req.email.trim().to_string(),
            phone: req.phone.trim().to_string(),
            company: req.company.trim().to_string(),
            role_tag: req.role_tag.trim().to_string(),
            skillpass_id: req.skillpass_id.trim().to_string(),
            source: source_val,
            notes: req.notes,
            created_at_ms: created_ms,
            title: req.title.trim().to_string(),
            company_id: req.company_id.trim().to_string(),
            organization_ids: req.organization_ids,
            tags: req.tags,
            groups: req.groups,
            department: req.department.trim().to_string(),
            manager_contact_id: manager_id,
            org_position: req.org_position.trim().to_string(),
            salutation: req.salutation.trim().to_string(),
            first_name: req.first_name.trim().to_string(),
            last_name: req.last_name.trim().to_string(),
            extra_emails: req.extra_emails,
            extra_phones: req.extra_phones,
            whatsapp: req.whatsapp.trim().to_string(),
            telegram: req.telegram.trim().to_string(),
            signal_handle: req.signal_handle.trim().to_string(),
            preferred_language: req.preferred_language.trim().to_string(),
            timezone: req.timezone.trim().to_string(),
            birthday: req.birthday.trim().to_string(),
            nameday: req.nameday.trim().to_string(),
            linkedin_url: req.linkedin_url.trim().to_string(),
            website: req.website.trim().to_string(),
            address: req.address.trim().to_string(),
            tax_id: req.tax_id.trim().to_string(),
            gdpr_consent_status,
            gdpr_legal_basis: req.gdpr_legal_basis.trim().to_string(),
            gdpr_consent_date: req.gdpr_consent_date.trim().to_string(),
            crm_stage,
            deal_value: req.deal_value,
            deal_currency,
            owner_contact_id: req.owner_contact_id.trim().to_string(),
            next_followup_ms: req.next_followup_ms,
            custom_fields: req.custom_fields,
            merged_into_id: req.merged_into_id.trim().to_string(),
            merged_children: Vec::new(),
        })
    }

    pub fn set_person_organigram_seat(
        &self,
        person_id: &str,
        manager_contact_id: &str,
        department: &str,
        org_position: &str,
        company_id: Option<&str>,
        role_tag: Option<&str>,
    ) -> Result<PersonDirectoryDto> {
        let people = self.list_people_directory()?;
        let mut person = people
            .into_iter()
            .find(|p| p.id == person_id)
            .ok_or_else(|| anyhow::anyhow!("Contact not found: {person_id}"))?;
        let mgr = if manager_contact_id.trim() == person_id {
            String::new()
        } else {
            manager_contact_id.trim().to_string()
        };
        let next_company_id = company_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| person.company_id.clone());
        let next_role_tag = role_tag
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| person.role_tag.clone());
        {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.execute(
                "UPDATE contacts SET manager_contact_id=?1, department=?2, org_position=?3, company_id=?4, role_tag=?5 WHERE id=?6",
                params![&mgr, department.trim(), org_position.trim(), &next_company_id, &next_role_tag, person_id],
            )?;
        }
        person.manager_contact_id = mgr;
        person.department = department.trim().to_string();
        person.org_position = org_position.trim().to_string();
        person.company_id = next_company_id;
        person.role_tag = next_role_tag;
        Ok(person)
    }

    pub fn get_contact_activity(&self, kind: &str, id: &str) -> Result<ContactActivityDto> {
        let norm_kind = kind.trim().to_ascii_lowercase();
        let target_id = id.trim().to_string();
        let companies = self.list_companies().unwrap_or_default();
        let people = self.list_people_directory().unwrap_or_default();
        let all_devices = self.list_devices().unwrap_or_default();
        let roles = self.list_roles().unwrap_or_default();
        let assignments = self.list_role_assignments().unwrap_or_default();
        let agents = self.list_agents().unwrap_or_default();

        let mut display_name = String::new();
        let mut match_tokens: Vec<String> = vec![target_id.clone()];
        let mut company_people_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut merged_children: Vec<MergedContactSummaryDto> = Vec::new();

        match norm_kind.as_str() {
            "company" => {
                let mut merged_co_ids: std::collections::HashSet<String> =
                    std::collections::HashSet::new();
                if let Some(co) = companies.iter().find(|c| c.id == target_id) {
                    display_name = co.name.clone();
                    merged_children = co.merged_children.clone();
                    for cand in [&co.name, &co.short_name, &co.email, &co.skillpass_org_id, &co.tax_number, &co.eu_vat_number] {
                        let t = cand.trim();
                        if !t.is_empty() {
                            match_tokens.push(t.to_string());
                        }
                    }
                    for ch in &co.merged_children {
                        merged_co_ids.insert(ch.id.clone());
                        company_people_ids.insert(ch.id.clone());
                        for cand in [&ch.id, &ch.name, &ch.email] {
                            let t = cand.trim();
                            if !t.is_empty() {
                                match_tokens.push(t.to_string());
                            }
                        }
                    }
                }
                for p in people.iter().filter(|p| p.company_id == target_id || merged_co_ids.contains(&p.company_id)) {
                    company_people_ids.insert(p.id.clone());
                    for cand in [&p.name, &p.email, &p.skillpass_id] {
                        let t = cand.trim();
                        if !t.is_empty() {
                            match_tokens.push(t.to_string());
                        }
                    }
                }
            }
            "agent" => {
                if let Some(ag) = agents.iter().find(|a| a.id == target_id) {
                    display_name = ag.name.clone();
                    for cand in [&ag.name, &ag.provider, &ag.model_name] {
                        let t = cand.trim();
                        if !t.is_empty() {
                            match_tokens.push(t.to_string());
                        }
                    }
                }
            }
            _ => {
                if let Some(p) = people.iter().find(|p| p.id == target_id) {
                    display_name = p.name.clone();
                    merged_children = p.merged_children.clone();
                    for cand in [&p.name, &p.email, &p.skillpass_id] {
                        let t = cand.trim();
                        if !t.is_empty() {
                            match_tokens.push(t.to_string());
                        }
                    }
                    for ee in &p.extra_emails {
                        let t = ee.trim();
                        if !t.is_empty() {
                            match_tokens.push(t.to_string());
                        }
                    }
                    for ch in &p.merged_children {
                        company_people_ids.insert(ch.id.clone());
                        for cand in [&ch.id, &ch.name, &ch.email] {
                            let t = cand.trim();
                            if !t.is_empty() {
                                match_tokens.push(t.to_string());
                            }
                        }
                    }
                }
            }
        }

        let lower_tokens: Vec<String> = match_tokens
            .iter()
            .map(|t| t.trim().to_ascii_lowercase())
            .filter(|t| t.len() >= 2)
            .collect();
        let exact_contains = |hay: &str| -> bool {
            let hl = hay.trim().to_ascii_lowercase();
            if hl.is_empty() {
                return false;
            }
            lower_tokens.iter().any(|tok| hl.contains(tok.as_str()))
        };
        let exact_eq = |val: &str| -> bool {
            let vl = val.trim().to_ascii_lowercase();
            !vl.is_empty() && lower_tokens.iter().any(|tok| vl == *tok)
        };

        // 1. Linked Devices
        let devices: Vec<crate::DeviceDirectoryDto> = all_devices
            .into_iter()
            .filter(|d| {
                d.owner_contact_id == target_id
                    || d.owner_company_id == target_id
                    || d.allowed_contact_ids.iter().any(|cid| cid == &target_id || company_people_ids.contains(cid))
                    || company_people_ids.contains(&d.owner_contact_id)
                    || exact_eq(&d.owner_email)
                    || exact_eq(&d.owner_sub)
                    || exact_eq(&d.owner_name)
                    || d.logged_in_users.iter().any(|u| exact_eq(&u.user_email) || exact_eq(&u.user_sub))
            })
            .collect();

        // 2. RolePass Assignments + Allowed Programs
        let role_map: std::collections::HashMap<String, crate::RoleDefinitionDto> =
            roles.into_iter().map(|r| (r.id.clone(), r)).collect();
        let mut matched_roles: Vec<ContactRoleAssignmentSummaryDto> = Vec::new();
        let mut allowed_programs_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        for a in assignments {
            let is_match = a.subject_id == target_id
                || company_people_ids.contains(&a.subject_id)
                || exact_eq(&a.subject_id)
                || exact_eq(&a.subject_label);
            if !is_match {
                continue;
            }
            if let Some(def) = role_map.get(&a.role_id) {
                for m in &def.allowed_modules {
                    if !m.trim().is_empty() {
                        allowed_programs_set.insert(m.clone());
                    }
                }
                matched_roles.push(ContactRoleAssignmentSummaryDto {
                    assignment_id: a.id,
                    role_id: def.id.clone(),
                    role_name: def.name.clone(),
                    role_color: def.color.clone(),
                    subject_type: a.subject_type,
                    machine_access_level: def.machine_access_level.clone(),
                    storage_scope_kind: def.storage_scope_kind.clone(),
                    storage_targets: def.storage_targets.clone(),
                    storage_actions: def.storage_actions.clone(),
                    ai_model_allowed: def.ai_model_allowed,
                    ai_allowed_models: def.ai_allowed_models.clone(),
                    ai_daily_token_limit: def.ai_daily_token_limit,
                    ai_monthly_token_limit: def.ai_monthly_token_limit,
                    channel_perms: def.channel_perms.clone(),
                    allowed_modules: def.allowed_modules.clone(),
                    machine_ids: a.machine_ids,
                    workspace_ids: a.workspace_ids,
                    channel_ids: a.channel_ids,
                    notes: a.notes,
                });
            }
        }
        let allowed_programs: Vec<String> = allowed_programs_set.into_iter().collect();

        // 3. Single SQLite lock for AnonimPass, BrainPass, TalkPass, ConnectPass, Projects, Notes, ShareLinks, AuditChain
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;

        // 3A. AnonimPass documents + tokens
        let mut anon_tokens_by_item: std::collections::HashMap<String, Vec<String>> =
            std::collections::HashMap::new();
        let mut linked_item_ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT source_item_id, anon_token, contact_id, company_id FROM anonim_entity_links",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        }) {
            for row in rows.flatten() {
                if row.2 == target_id
                    || row.3 == target_id
                    || company_people_ids.contains(&row.2)
                {
                    linked_item_ids.insert(row.0.clone());
                    let entry = anon_tokens_by_item.entry(row.0).or_default();
                    if !entry.contains(&row.1) {
                        entry.push(row.1);
                    }
                }
            }
        }

        let mut anonymized_docs: Vec<ContactAnonimDocDto> = Vec::new();
        let mut linked_brain_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, file_name, source_path, output_md_path, media_kind, brain_doc_id,
                    pii_tokens_count, secrets_redacted_count, linked_contact_ids_json, created_at_ms
             FROM anonim_items ORDER BY updated_at_ms DESC LIMIT 200",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6).unwrap_or(0) as u64,
                r.get::<_, i64>(7).unwrap_or(0) as u64,
                r.get::<_, String>(8).unwrap_or_else(|_| "[]".into()),
                r.get::<_, i64>(9).unwrap_or(0) as u64,
            ))
        }) {
            for r in rows.flatten() {
                let lc_ids = json_vec::<String>(&r.8);
                let in_lc = lc_ids.iter().any(|cid| cid == &target_id || company_people_ids.contains(cid));
                if linked_item_ids.contains(&r.0) || in_lc {
                    if !r.5.trim().is_empty() {
                        linked_brain_ids.insert(r.5.clone());
                    }
                    anonymized_docs.push(ContactAnonimDocDto {
                        item_id: r.0.clone(),
                        file_name: r.1,
                        source_path: r.2,
                        output_md_path: r.3,
                        media_kind: r.4,
                        brain_doc_id: r.5,
                        anon_tokens: anon_tokens_by_item.remove(&r.0).unwrap_or_default(),
                        pii_tokens_count: r.6,
                        secrets_redacted_count: r.7,
                        created_at_ms: r.9,
                    });
                }
            }
        }

        // 3B. BrainPass documents
        let mut brain_docs: Vec<ContactBrainDocDto> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, title, source_kind, source_uri, sensitivity, pii_tokens_count, updated_at_ms
             FROM brain_docs ORDER BY updated_at_ms DESC LIMIT 200",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok(ContactBrainDocDto {
                id: r.get(0)?,
                title: r.get(1)?,
                source_kind: r.get(2)?,
                source_uri: r.get(3)?,
                sensitivity: r.get(4)?,
                pii_tokens_count: r.get::<_, i64>(5).unwrap_or(0) as usize,
                updated_at_ms: r.get::<_, i64>(6).unwrap_or(0) as u64,
            })
        }) {
            for doc in rows.flatten() {
                if linked_brain_ids.contains(&doc.id)
                    || exact_contains(&doc.title)
                    || exact_contains(&doc.source_uri)
                {
                    brain_docs.push(doc);
                    if brain_docs.len() >= 25 {
                        break;
                    }
                }
            }
        }

        // 3C. TalkPass + ConnectPass Conversations
        let mut conversations: Vec<ContactConversationItemDto> = Vec::new();
        let mut matched_talk_channel_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut talk_channel_names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, name, target_id, target_label, participants_json FROM talk_channels",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2).unwrap_or_default(),
                r.get::<_, String>(3).unwrap_or_default(),
                r.get::<_, String>(4).unwrap_or_else(|_| "[]".into()),
            ))
        }) {
            for (cid, cname, tid, tlabel, parts_json) in rows.flatten() {
                talk_channel_names.insert(cid.clone(), cname.clone());
                if tid == target_id
                    || company_people_ids.contains(&tid)
                    || exact_contains(&cname)
                    || exact_contains(&tlabel)
                    || exact_contains(&parts_json)
                {
                    matched_talk_channel_ids.insert(cid);
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT channel_id, sender, body, sender_skillpass_id, sender_email, sender_agent_id, created_at_ms
             FROM talk_messages ORDER BY created_at_ms DESC LIMIT 250",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3).unwrap_or_default(),
                r.get::<_, String>(4).unwrap_or_default(),
                r.get::<_, String>(5).unwrap_or_default(),
                r.get::<_, i64>(6).unwrap_or(0) as u64,
            ))
        }) {
            for (cid, sender, body, sp_id, email, ag_id, ts) in rows.flatten() {
                if matched_talk_channel_ids.contains(&cid)
                    || ag_id == target_id
                    || exact_eq(&sender)
                    || exact_eq(&email)
                    || exact_eq(&sp_id)
                    || exact_contains(&body)
                {
                    conversations.push(ContactConversationItemDto {
                        source_app: "talkpass".to_string(),
                        channel_id: cid.clone(),
                        channel_name: talk_channel_names.get(&cid).cloned().unwrap_or_else(|| cid.clone()),
                        provider: "iroh_p2p".to_string(),
                        sender,
                        preview: body.chars().take(160).collect(),
                        created_at_ms: ts,
                    });
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT m.channel_id, COALESCE(c.name, m.channel_id), COALESCE(c.provider, 'webhook'),
                    m.sender_label, m.subject, m.body, m.created_at_ms
             FROM connect_messages m
             LEFT JOIN connect_channels c ON c.id = m.channel_id
             ORDER BY m.created_at_ms DESC LIMIT 200",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3).unwrap_or_default(),
                r.get::<_, String>(4).unwrap_or_default(),
                r.get::<_, String>(5).unwrap_or_default(),
                r.get::<_, i64>(6).unwrap_or(0) as u64,
            ))
        }) {
            for (cid, cname, provider, sender, subj, body, ts) in rows.flatten() {
                if exact_contains(&sender) || exact_contains(&subj) || exact_contains(&body) {
                    let combined = if subj.trim().is_empty() {
                        body
                    } else {
                        format!("{subj}: {body}")
                    };
                    conversations.push(ContactConversationItemDto {
                        source_app: "connectpass".to_string(),
                        channel_id: cid,
                        channel_name: cname,
                        provider,
                        sender,
                        preview: combined.chars().take(160).collect(),
                        created_at_ms: ts,
                    });
                }
            }
        }
        conversations.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        conversations.truncate(40);

        // 3D. ProjectPass projects + tasks
        let mut projects: Vec<ContactProjectItemDto> = Vec::new();
        let mut proj_names: std::collections::HashMap<String, (String, String)> =
            std::collections::HashMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, name, status, client_name, owner_name, owner_email, members_json, updated_at_ms
             FROM projects ORDER BY updated_at_ms DESC LIMIT 120",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3).unwrap_or_default(),
                r.get::<_, String>(4).unwrap_or_default(),
                r.get::<_, String>(5).unwrap_or_default(),
                r.get::<_, String>(6).unwrap_or_else(|_| "[]".into()),
                r.get::<_, i64>(7).unwrap_or(0) as u64,
            ))
        }) {
            for (pid, pname, status, client, owner_n, owner_e, members_json, ts) in rows.flatten() {
                proj_names.insert(pid.clone(), (pname.clone(), status.clone()));
                if exact_contains(&client)
                    || exact_contains(&owner_n)
                    || exact_eq(&owner_e)
                    || exact_contains(&members_json)
                {
                    let role_hint = if exact_contains(&owner_n) || exact_eq(&owner_e) {
                        "owner"
                    } else if exact_contains(&client) {
                        "client"
                    } else {
                        "member"
                    };
                    projects.push(ContactProjectItemDto {
                        project_id: pid,
                        project_name: pname,
                        status,
                        role_hint: role_hint.to_string(),
                        task_id: String::new(),
                        task_title: String::new(),
                        updated_at_ms: ts,
                    });
                }
            }
        }
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, project_id, title, status, assignee, updated_at_ms
             FROM project_tasks ORDER BY updated_at_ms DESC LIMIT 200",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4).unwrap_or_default(),
                r.get::<_, i64>(5).unwrap_or(0) as u64,
            ))
        }) {
            for (tid, pid, ttitle, tstatus, assignee, ts) in rows.flatten() {
                if exact_contains(&assignee) {
                    let (pname, _) = proj_names.get(&pid).cloned().unwrap_or_else(|| (pid.clone(), tstatus.clone()));
                    projects.push(ContactProjectItemDto {
                        project_id: pid,
                        project_name: pname,
                        status: tstatus,
                        role_hint: "assignee".to_string(),
                        task_id: tid,
                        task_title: ttitle,
                        updated_at_ms: ts,
                    });
                }
            }
        }
        projects.truncate(30);

        // 3E. NotesPass notes
        let mut notes: Vec<ContactNoteItemDto> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, title, body, updated_at_ms FROM notes WHERE archived=0 ORDER BY updated_at_ms DESC LIMIT 150",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3).unwrap_or(0) as u64,
            ))
        }) {
            for (nid, title, body, ts) in rows.flatten() {
                if exact_contains(&title) || exact_contains(&body) {
                    notes.push(ContactNoteItemDto {
                        id: nid,
                        title,
                        preview: body.chars().take(140).collect(),
                        updated_at_ms: ts,
                    });
                    if notes.len() >= 20 {
                        break;
                    }
                }
            }
        }

        // 3F. SharePass links
        let mut share_links: Vec<ContactShareLinkItemDto> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, target_name, permission, download_count, revoked, created_by, created_at_ms
             FROM share_links ORDER BY created_at_ms DESC LIMIT 100",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3).unwrap_or(0) as u64,
                r.get::<_, i64>(4).unwrap_or(0) != 0,
                r.get::<_, String>(5).unwrap_or_default(),
                r.get::<_, i64>(6).unwrap_or(0) as u64,
            ))
        }) {
            for (sid, tname, perm, cnt, rev, cby, ts) in rows.flatten() {
                if exact_contains(&cby) || exact_contains(&tname) {
                    share_links.push(ContactShareLinkItemDto {
                        id: sid,
                        target_name: tname,
                        permission: perm,
                        download_count: cnt,
                        revoked: rev,
                        created_at_ms: ts,
                    });
                    if share_links.len() >= 20 {
                        break;
                    }
                }
            }
        }

        // 3G. BLAKE3 Audit Trail
        let mut audit_history: Vec<ContactAuditItemDto> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT seq, ts_ms, actor, action, target, detail_json
             FROM audit_chain ORDER BY seq DESC LIMIT 250",
        ) && let Ok(rows) = stmt.query_map([], |r| {
            Ok(ContactAuditItemDto {
                seq: r.get::<_, i64>(0).unwrap_or(0) as u64,
                ts_ms: r.get::<_, i64>(1).unwrap_or(0) as u64,
                actor: r.get(2)?,
                action: r.get(3)?,
                target: r.get(4)?,
                detail_json: r.get(5)?,
            })
        }) {
            for item in rows.flatten() {
                if exact_contains(&item.target)
                    || exact_contains(&item.actor)
                    || exact_contains(&item.detail_json)
                {
                    audit_history.push(item);
                    if audit_history.len() >= 30 {
                        break;
                    }
                }
            }
        }

        let talk_cnt = conversations.iter().filter(|c| c.source_app == "talkpass").count();
        let conn_cnt = conversations.iter().filter(|c| c.source_app == "connectpass").count();
        let mut touched_apps: Vec<ContactAppBadgeDto> = Vec::new();
        let push_badge = |vec: &mut Vec<ContactAppBadgeDto>, app_id: &str, label: &str, count: usize| {
            if count > 0 {
                vec.push(ContactAppBadgeDto {
                    app_id: app_id.to_string(),
                    label: label.to_string(),
                    count,
                });
            }
        };
        push_badge(&mut touched_apps, "monitorpass", "MonitorPass", devices.len());
        push_badge(&mut touched_apps, "rolepass", "RolePass", matched_roles.len());
        push_badge(&mut touched_apps, "anonimpass", "AnonimPass", anonymized_docs.len());
        push_badge(&mut touched_apps, "brainpass", "BrainPass", brain_docs.len());
        push_badge(&mut touched_apps, "talkpass", "TalkPass", talk_cnt);
        push_badge(&mut touched_apps, "connectpass", "ConnectPass", conn_cnt);
        push_badge(&mut touched_apps, "projectpass", "ProjectPass", projects.len());
        push_badge(&mut touched_apps, "notespass", "NotesPass", notes.len());
        push_badge(&mut touched_apps, "hub", "SharePass Hub", share_links.len());
        if norm_kind == "agent" {
            push_badge(&mut touched_apps, "agentpass", "AgentPass", 1);
        }

        let norm_entity_kind = if norm_kind.is_empty() {
            "person".to_string()
        } else {
            norm_kind
        };
        drop(conn);
        let interactions = self
            .list_contact_interactions(&norm_entity_kind, &target_id)
            .unwrap_or_default();

        Ok(ContactActivityDto {
            entity_kind: norm_entity_kind,
            entity_id: target_id,
            display_name,
            devices,
            roles: matched_roles,
            allowed_programs,
            anonymized_docs,
            brain_docs,
            conversations,
            projects,
            notes,
            share_links,
            audit_history,
            touched_apps,
            interactions,
            merged_children,
        })
    }

    // ----------------- QueuePass -----------------

    fn read_queue_job_by_id(&self, conn: &Connection, id: &str) -> Result<Option<QueueJobDto>> {
        let row = conn
            .query_row(
                "SELECT id, title, job_type, distribution_mode, encryption_scheme, zero_knowledge_blind,
                        source_folder_uri, output_folder_uri, model_id, params_json, total_shards,
                        completed_shards, status, estimated_credits, settled_credits, created_at_ms, updated_at_ms
                 FROM queue_jobs WHERE id=?1",
                params![id],
                |r| {
                    Ok(QueueJobDto {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        job_type: r.get(2)?,
                        distribution_mode: r.get(3)?,
                        encryption_scheme: r.get(4)?,
                        zero_knowledge_blind: r.get::<_, i64>(5)? != 0,
                        source_folder_uri: r.get(6)?,
                        output_folder_uri: r.get(7)?,
                        model_id: r.get(8)?,
                        params_json: r.get(9)?,
                        total_shards: r.get::<_, i64>(10)? as u32,
                        completed_shards: r.get::<_, i64>(11)? as u32,
                        status: r.get(12)?,
                        estimated_credits: r.get(13)?,
                        settled_credits: r.get(14)?,
                        shards: Vec::new(),
                        created_at_ms: r.get::<_, i64>(15)? as u64,
                        updated_at_ms: r.get::<_, i64>(16)? as u64,
                    })
                },
            )
            .optional()?;
        let Some(mut job) = row else {
            return Ok(None);
        };
        let mut s_stmt = conn.prepare(
            "SELECT id, job_id, shard_index, input_ref, payload_commitment_hash, pq_envelope_id,
                    assigned_node_id, assigned_node_name, is_community_worker, status,
                    result_summary, reward_credits, updated_at_ms
             FROM queue_shards WHERE job_id=?1 ORDER BY shard_index ASC",
        )?;
        job.shards = s_stmt
            .query_map(params![id], |r| {
                Ok(QueueShardDto {
                    id: r.get(0)?,
                    job_id: r.get(1)?,
                    shard_index: r.get::<_, i64>(2)? as u32,
                    input_ref: r.get(3)?,
                    payload_commitment_hash: r.get(4)?,
                    pq_envelope_id: r.get(5)?,
                    assigned_node_id: r.get(6)?,
                    assigned_node_name: r.get(7)?,
                    is_community_worker: r.get::<_, i64>(8)? != 0,
                    status: r.get(9)?,
                    result_summary: r.get(10)?,
                    reward_credits: r.get(11)?,
                    updated_at_ms: r.get::<_, i64>(12)? as u64,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(Some(job))
    }

    pub fn list_queue_jobs(&self) -> Result<Vec<QueueJobDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare("SELECT id FROM queue_jobs ORDER BY updated_at_ms DESC")?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .filter_map(Result::ok)
            .collect();
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(j) = self.read_queue_job_by_id(&conn, &id)? {
                out.push(j);
            }
        }
        Ok(out)
    }

    pub fn create_queue_job(&self, req: CreateQueueJobReq) -> Result<QueueJobDto> {
        let title = req.title.trim().to_string();
        if title.is_empty() {
            bail!("A feladat címe kötelező.");
        }
        let inputs: Vec<String> = if req.shard_inputs.is_empty() {
            let count = req.shard_count.clamp(1, 32);
            (0..count)
                .map(|i| {
                    if req.source_folder_uri.trim().is_empty() {
                        format!("shard-batch-{:02}", i + 1)
                    } else {
                        format!("{}/batch_{:02}", req.source_folder_uri.trim_end_matches('/'), i + 1)
                    }
                })
                .collect()
        } else {
            req.shard_inputs
        };
        let total = inputs.len() as u32;
        let reward = if req.reward_per_shard > 0.0 {
            req.reward_per_shard
        } else {
            default_reward_per_shard()
        };
        let is_community = req.distribution_mode == "space_network";
        let estimated = if is_community {
            reward * total as f64
        } else {
            0.0
        };
        let job_id = format!("qjob_{}", Uuid::new_v4().simple());
        let scheme = if req.encryption_scheme.trim().eq_ignore_ascii_case("none") {
            "none".to_string()
        } else {
            crate::pq::PQ_HYBRID_ALG.to_string()
        };
        let recipient_pub = self
            .device_hybrid_pq_public_key()
            .unwrap_or_else(|_| {
                let fallback_seed =
                    blake3::derive_key("skillpass-pq/v1/fallback-worker-seed", job_id.as_bytes());
                crate::pq::HybridPqKeypair::derive_from_seed(&fallback_seed).public_dto()
            });
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO queue_jobs (
                id, title, job_type, distribution_mode, encryption_scheme, zero_knowledge_blind,
                source_folder_uri, output_folder_uri, model_id, params_json, total_shards,
                completed_shards, status, estimated_credits, settled_credits, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '{}', ?10, 0, 'queued', ?11, 0.0, ?12, ?12)",
            params![
                &job_id,
                &title,
                &req.job_type,
                &req.distribution_mode,
                &scheme,
                bool_to_i64(req.zero_knowledge_blind),
                req.source_folder_uri.trim(),
                req.output_folder_uri.trim(),
                req.model_id.trim(),
                total as i64,
                estimated,
                now as i64,
            ],
        )?;
        for (idx, inp) in inputs.iter().enumerate() {
            let sid = format!("qsh_{}", Uuid::new_v4().simple());
            let (hash, pq_env) = if scheme != "none" {
                let aad = format!("skillpass-pq/v1/shard:{job_id}:{idx}");
                let env = crate::pq::seal_hybrid_pq_envelope(&recipient_pub, &aad, inp.as_bytes())?;
                let id_tag = format!("sppq_mlkem768_{}", &env.payload_commitment_hex[..16]);
                (env.payload_commitment_hex, id_tag)
            } else {
                let plain_hash = blake3::hash(format!("{job_id}:{idx}:{inp}").as_bytes())
                    .to_hex()
                    .to_string();
                (plain_hash, String::new())
            };
            conn.execute(
                "INSERT INTO queue_shards (
                    id, job_id, shard_index, input_ref, payload_commitment_hash, pq_envelope_id,
                    assigned_node_id, assigned_node_name, is_community_worker, status,
                    result_summary, reward_credits, updated_at_ms
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', '', ?7, 'pending', '', ?8, ?9)",
                params![
                    &sid,
                    &job_id,
                    idx as i64,
                    inp,
                    &hash,
                    &pq_env,
                    bool_to_i64(is_community),
                    if is_community { reward } else { 0.0 },
                    now as i64,
                ],
            )?;
        }
        if is_community && estimated > 0.0 {
            conn.execute(
                "INSERT INTO space_credit_ledger (id, direction, amount, job_id, shard_id, node_name, note, created_at_ms)
                 VALUES (?1, 'escrow_hold', ?2, ?3, '', 'Space Network Escrow', ?4, ?5)",
                params![
                    format!("crd_{}", Uuid::new_v4().simple()),
                    estimated,
                    &job_id,
                    format!("Letétbe helyezett Space Kredit: {title} ({total} db vak-titkosított szelet)"),
                    now as i64,
                ],
            )?;
        }
        self.read_queue_job_by_id(&conn, &job_id)?
            .context("Created queue job missing")
    }

    pub fn assign_queue_shards(
        &self,
        job_id: &str,
        assignments: &[(String, String, String, bool)], // (shard_id, node_id, node_name, is_community)
    ) -> Result<QueueJobDto> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        for (sid, nid, nname, is_comm) in assignments {
            conn.execute(
                "UPDATE queue_shards SET assigned_node_id=?1, assigned_node_name=?2, is_community_worker=?3, status='dispatched', updated_at_ms=?4 WHERE id=?5 AND job_id=?6",
                params![nid, nname, bool_to_i64(*is_comm), now as i64, sid, job_id],
            )?;
        }
        conn.execute(
            "UPDATE queue_jobs SET status='dispatched', updated_at_ms=?1 WHERE id=?2 AND completed_shards < total_shards",
            params![now as i64, job_id],
        )?;
        self.read_queue_job_by_id(&conn, job_id)?
            .with_context(|| format!("Queue job {job_id} not found"))
    }

    pub fn complete_queue_shard(
        &self,
        job_id: &str,
        shard_id: &str,
        result_summary: &str,
        worker_is_self: bool,
    ) -> Result<QueueJobDto> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let shard_info: Option<(String, f64, String, bool)> = conn
            .query_row(
                "SELECT status, reward_credits, assigned_node_name, is_community_worker FROM queue_shards WHERE id=?1 AND job_id=?2",
                params![shard_id, job_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0)),
            )
            .optional()?;
        let Some((prev_status, reward, worker_name, is_comm)) = shard_info else {
            bail!("Shard {shard_id} not found");
        };
        conn.execute(
            "UPDATE queue_shards SET status='completed', result_summary=?1, updated_at_ms=?2 WHERE id=?3 AND job_id=?4",
            params![result_summary, now as i64, shard_id, job_id],
        )?;
        if prev_status != "completed" && reward > 0.0 {
            if worker_is_self {
                conn.execute(
                    "INSERT INTO space_credit_ledger (id, direction, amount, job_id, shard_id, node_name, note, created_at_ms)
                     VALUES (?1, 'earn', ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        format!("crd_{}", Uuid::new_v4().simple()),
                        reward,
                        job_id,
                        shard_id,
                        if worker_name.is_empty() { "Saját gép" } else { worker_name.as_str() },
                        "Vak-titkosított szelet feldolgozásért járó Space Kredit",
                        now as i64,
                    ],
                )?;
            } else if is_comm {
                conn.execute(
                    "INSERT INTO space_credit_ledger (id, direction, amount, job_id, shard_id, node_name, note, created_at_ms)
                     VALUES (?1, 'escrow_release', ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        format!("crd_{}", Uuid::new_v4().simple()),
                        reward,
                        job_id,
                        shard_id,
                        if worker_name.is_empty() { "Space Worker" } else { worker_name.as_str() },
                        "Space Kredit jóváírás külső munkás csomópontnak",
                        now as i64,
                    ],
                )?;
                conn.execute(
                    "UPDATE queue_jobs SET settled_credits = settled_credits + ?1 WHERE id=?2",
                    params![reward, job_id],
                )?;
            }
        }
        let completed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM queue_shards WHERE job_id=?1 AND status='completed'",
            params![job_id],
            |r| r.get(0),
        )?;
        let total: i64 = conn.query_row(
            "SELECT total_shards FROM queue_jobs WHERE id=?1",
            params![job_id],
            |r| r.get(0),
        )?;
        let next_status = if completed >= total { "completed" } else { "running" };
        conn.execute(
            "UPDATE queue_jobs SET completed_shards=?1, status=?2, updated_at_ms=?3 WHERE id=?4",
            params![completed, next_status, now as i64, job_id],
        )?;
        self.read_queue_job_by_id(&conn, job_id)?
            .context("Updated queue job missing")
    }

    pub fn delete_queue_job(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute("DELETE FROM queue_shards WHERE job_id=?1", params![id])?;
        Ok(conn.execute("DELETE FROM queue_jobs WHERE id=?1", params![id])? > 0)
    }

    pub fn set_queue_job_status(&self, job_id: &str, new_status: &str) -> Result<QueueJobDto> {
        let clean_status = match new_status.trim() {
            "paused" => "paused",
            "queued" => "queued",
            other => bail!("Nem támogatott feladat-sor állapot: {other}"),
        };
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: Option<String> = conn
            .query_row("SELECT status FROM queue_jobs WHERE id=?1", params![job_id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            bail!("Queue job not found");
        }
        conn.execute(
            "UPDATE queue_jobs SET status=?1, updated_at_ms=?2 WHERE id=?3",
            params![clean_status, now, job_id],
        )?;
        if clean_status == "paused" {
            conn.execute(
                "UPDATE queue_shards SET status='paused', updated_at_ms=?1
                 WHERE job_id=?2 AND status IN ('pending', 'dispatched', 'running')",
                params![now, job_id],
            )?;
        } else {
            conn.execute(
                "UPDATE queue_shards SET status='pending', updated_at_ms=?1
                 WHERE job_id=?2 AND status='paused'",
                params![now, job_id],
            )?;
        }
        self.read_queue_job_by_id(&conn, job_id)?
            .context("Updated queue job missing")
    }

    pub fn retry_queue_job(&self, job_id: &str) -> Result<QueueJobDto> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: Option<String> = conn
            .query_row("SELECT id FROM queue_jobs WHERE id=?1", params![job_id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            bail!("Queue job not found");
        }
        conn.execute(
            "UPDATE queue_shards SET status='pending', result_summary='', updated_at_ms=?1
             WHERE job_id=?2 AND status != 'completed'",
            params![now, job_id],
        )?;
        let completed: i64 = conn.query_row(
            "SELECT COUNT(*) FROM queue_shards WHERE job_id=?1 AND status='completed'",
            params![job_id],
            |r| r.get(0),
        )?;
        let total: i64 = conn.query_row(
            "SELECT total_shards FROM queue_jobs WHERE id=?1",
            params![job_id],
            |r| r.get(0),
        )?;
        let status = if completed >= total && total > 0 { "completed" } else { "queued" };
        conn.execute(
            "UPDATE queue_jobs SET completed_shards=?1, status=?2, updated_at_ms=?3 WHERE id=?4",
            params![completed, status, now, job_id],
        )?;
        self.read_queue_job_by_id(&conn, job_id)?
            .context("Retried queue job missing")
    }

    pub fn clear_completed_queue_jobs(&self) -> Result<usize> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id FROM queue_jobs WHERE status IN ('completed', 'cancelled') OR (total_shards > 0 AND completed_shards >= total_shards)",
        )?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .filter_map(Result::ok)
            .collect();
        drop(stmt);
        let mut removed = 0usize;
        for jid in ids {
            conn.execute("DELETE FROM queue_shards WHERE job_id=?1", params![&jid])?;
            removed += conn.execute("DELETE FROM queue_jobs WHERE id=?1", params![&jid])?;
        }
        Ok(removed)
    }

    pub fn get_space_credit_summary(&self) -> Result<SpaceCreditSummaryDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, direction, amount, job_id, shard_id, node_name, note, created_at_ms
             FROM space_credit_ledger ORDER BY created_at_ms DESC LIMIT 80",
        )?;
        let entries: Vec<SpaceCreditEntryDto> = stmt
            .query_map([], |r| {
                Ok(SpaceCreditEntryDto {
                    id: r.get(0)?,
                    direction: r.get(1)?,
                    amount: r.get(2)?,
                    job_id: r.get(3)?,
                    shard_id: r.get(4)?,
                    node_name: r.get(5)?,
                    note: r.get(6)?,
                    created_at_ms: r.get::<_, i64>(7)? as u64,
                })
            })?
            .filter_map(Result::ok)
            .collect();

        let earned_total: f64 = conn.query_row(
            "SELECT COALESCE(SUM(amount), 0) FROM space_credit_ledger WHERE direction='earn'",
            [],
            |r| r.get(0),
        )?;
        let direct_spend: f64 = conn.query_row(
            "SELECT COALESCE(SUM(amount), 0) FROM space_credit_ledger WHERE direction='spend'",
            [],
            |r| r.get(0),
        )?;
        let hold_total: f64 = conn.query_row(
            "SELECT COALESCE(SUM(amount), 0) FROM space_credit_ledger WHERE direction='escrow_hold'",
            [],
            |r| r.get(0),
        )?;
        let release_total: f64 = conn.query_row(
            "SELECT COALESCE(SUM(amount), 0) FROM space_credit_ledger WHERE direction='escrow_release'",
            [],
            |r| r.get(0),
        )?;
        let escrow_held = (hold_total - release_total).max(0.0);
        let spent_total = direct_spend + release_total;
        let balance = earned_total - direct_spend - hold_total;

        Ok(SpaceCreditSummaryDto {
            balance,
            earned_total,
            spent_total,
            escrow_held,
            entries,
        })
    }

    // ----------------- ModellPass -----------------

    fn row_to_model_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<LocalModelCatalogItemDto> {
        Ok(LocalModelCatalogItemDto {
            id: r.get(0)?,
            name: r.get(1)?,
            family: r.get(2)?,
            category: r.get(3)?,
            provider: r.get(4)?,
            format: r.get(5)?,
            quantization: r.get(6)?,
            parameters_label: r.get(7)?,
            min_ram_gb: r.get::<_, i64>(8)? as u32,
            min_vram_gb: r.get::<_, i64>(9)? as u32,
            disk_gb: r.get(10)?,
            requires_apple_silicon: r.get::<_, i64>(11)? != 0,
            os_support: json_vec(&r.get::<_, String>(12)?),
            dependencies: json_vec(&r.get::<_, String>(13)?),
            skillpass_space_path: r.get(14)?,
            download_url: r.get(15)?,
            sha256: r.get(16)?,
            license: r.get(17)?,
            description: r.get(18)?,
            local_path: r.get(19)?,
            installed: r.get::<_, i64>(20)? != 0,
            download_status: r.get(21)?,
            download_progress: r.get::<_, i64>(22)? as u32,
            created_at_ms: r.get::<_, i64>(23)? as u64,
            updated_at_ms: r.get::<_, i64>(24)? as u64,
        })
    }

    pub fn list_model_catalog(&self) -> Result<Vec<LocalModelCatalogItemDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, family, category, provider, format, quantization, parameters_label,
                    min_ram_gb, min_vram_gb, disk_gb, requires_apple_silicon, os_support_json,
                    dependencies_json, skillpass_space_path, download_url, sha256, license,
                    description, local_path, installed, download_status, download_progress,
                    created_at_ms, updated_at_ms
             FROM model_registry ORDER BY category ASC, min_ram_gb ASC, name ASC",
        )?;
        let rows = stmt.query_map([], Self::row_to_model_item)?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn get_model_catalog_item(&self, id: &str) -> Result<Option<LocalModelCatalogItemDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, name, family, category, provider, format, quantization, parameters_label,
                    min_ram_gb, min_vram_gb, disk_gb, requires_apple_silicon, os_support_json,
                    dependencies_json, skillpass_space_path, download_url, sha256, license,
                    description, local_path, installed, download_status, download_progress,
                    created_at_ms, updated_at_ms
             FROM model_registry WHERE id=?1",
            params![id],
            Self::row_to_model_item,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_model_catalog_item(
        &self,
        req: UpsertModelCatalogReq,
    ) -> Result<LocalModelCatalogItemDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Model name cannot be empty");
        }
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("mdl_{}", Uuid::new_v4().simple()));
        let os_support = if req.os_support.is_empty() {
            vec!["macos".to_string(), "linux".to_string(), "windows".to_string()]
        } else {
            req.os_support
        };
        let space_path = if req.skillpass_space_path.trim().is_empty() {
            format!("https://skillpass.space/models/{}/{}", req.category, id)
        } else {
            req.skillpass_space_path.trim().to_string()
        };
        let dl_url = if req.download_url.trim().is_empty() {
            space_path.clone()
        } else {
            req.download_url.trim().to_string()
        };
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing: Option<(u64, String, bool, String, u32)> = conn
            .query_row(
                "SELECT created_at_ms, local_path, installed, download_status, download_progress FROM model_registry WHERE id=?1",
                params![&id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)? as u64,
                        r.get(1)?,
                        r.get::<_, i64>(2)? != 0,
                        r.get(3)?,
                        r.get::<_, i64>(4)? as u32,
                    ))
                },
            )
            .optional()?;
        let (created_ms, local_path, installed, download_status, download_progress) =
            existing.unwrap_or((now, String::new(), false, "remote".to_string(), 0));
        conn.execute(
            "INSERT OR REPLACE INTO model_registry (
                id, name, family, category, provider, format, quantization, parameters_label,
                min_ram_gb, min_vram_gb, disk_gb, requires_apple_silicon, os_support_json,
                dependencies_json, skillpass_space_path, download_url, sha256, license,
                description, local_path, installed, download_status, download_progress,
                created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
            params![
                &id,
                &name,
                req.family,
                req.category,
                req.provider,
                req.format,
                req.quantization,
                req.parameters_label,
                req.min_ram_gb as i64,
                req.min_vram_gb as i64,
                req.disk_gb,
                bool_to_i64(req.requires_apple_silicon),
                serde_json::to_string(&os_support)?,
                serde_json::to_string(&req.dependencies)?,
                &space_path,
                &dl_url,
                req.sha256,
                if req.license.trim().is_empty() { "Open Weights" } else { req.license.trim() },
                req.description,
                local_path,
                bool_to_i64(installed),
                download_status,
                download_progress as i64,
                created_ms as i64,
                now as i64,
            ],
        )?;
        conn.query_row(
            "SELECT id, name, family, category, provider, format, quantization, parameters_label,
                    min_ram_gb, min_vram_gb, disk_gb, requires_apple_silicon, os_support_json,
                    dependencies_json, skillpass_space_path, download_url, sha256, license,
                    description, local_path, installed, download_status, download_progress,
                    created_at_ms, updated_at_ms
             FROM model_registry WHERE id=?1",
            params![&id],
            Self::row_to_model_item,
        )
        .map_err(Into::into)
    }

    pub fn update_model_download_state(
        &self,
        id: &str,
        installed: bool,
        download_status: &str,
        download_progress: u32,
        local_path: &str,
    ) -> Result<Option<LocalModelCatalogItemDto>> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE model_registry SET installed=?1, download_status=?2, download_progress=?3, local_path=?4, updated_at_ms=?5 WHERE id=?6",
            params![
                bool_to_i64(installed),
                download_status,
                download_progress as i64,
                local_path,
                now as i64,
                id,
            ],
        )?;
        drop(conn);
        self.get_model_catalog_item(id)
    }

    pub fn delete_model_catalog_item(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(conn.execute("DELETE FROM model_registry WHERE id=?1", params![id])? > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::CreateProjectReq;

    #[test]
    fn suite_modules_crud_and_logic_work() {
        let tmp = std::env::temp_dir().join(format!("skillpass_suite_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();

        // 1. NotesPass -> Project Task promotion
        let prj = vm
            .create_project(CreateProjectReq {
                name: "Q1 Kampány".into(),
                ..Default::default()
            })
            .unwrap();
        let note = vm
            .create_note(CreateNoteReq {
                title: "Landing oldal szöveg".into(),
                body: "Hero + Árazás + GYIK".into(),
                color: "amber".into(),
                pinned: true,
                labels: vec!["marketing".into()],
                folder: "Kampányok".into(),
                sync_scope: "cloud".into(),
                share_scope: "workspace".into(),
                checklist: vec![
                    NoteChecklistItemDto {
                        id: "c1".into(),
                        text: "CTA gomb kontraszt ellenőrzése".into(),
                        done: false,
                    },
                    NoteChecklistItemDto {
                        id: "c2".into(),
                        text: "Mobil nézet teszt".into(),
                        done: true,
                    },
                ],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(note.folder, "Kampányok");
        assert_eq!(note.sync_scope, "cloud");
        assert_eq!(note.share_scope, "workspace");

        let sub_note = vm
            .create_note(CreateNoteReq {
                title: "Aljegyzet vázlat".into(),
                body: "Részletek".into(),
                parent_note_id: note.id.clone(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(sub_note.parent_note_id, note.id);

        let promoted = vm
            .promote_note_to_task(
                &note.id,
                PromoteNoteToTaskReq {
                    project_id: prj.id.clone(),
                    board_id: "default".into(),
                    status: "todo".into(),
                    priority: "high".into(),
                    promote_checklist_as_subtasks: true,
                },
            )
            .unwrap();
        assert_eq!(promoted.note.linked_project_id, prj.id);
        assert_eq!(promoted.task.checklist.len(), 2);
        let prj_list = vm.list_projects().unwrap();
        let prj_after = prj_list.iter().find(|p| p.id == prj.id).unwrap();
        let subtasks: Vec<_> = prj_after
            .tasks
            .iter()
            .filter(|t| t.parent_task_id == promoted.task.id)
            .collect();
        assert_eq!(subtasks.len(), 2);

        // 2. AutoPass CRUD & Complex logic fields + Run log
        let auto = vm
            .upsert_automation(UpsertAutomationReq {
                id: None,
                name: "Óránkénti P2P ellenőrzés".into(),
                description: "Automatikus szinkron".into(),
                enabled: true,
                trigger_kind: "watch".into(),
                schedule_kind: "interval".into(),
                schedule_expr: String::new(),
                interval_minutes: 60,
                event_type: "folder_size_exceeds".into(),
                action_kind: "sync_now".into(),
                action_config: serde_json::json!({}),
                watch_path: "/tmp".into(),
                threshold_mb: 512.0,
                threshold_count: 100,
                condition_logic: "all".into(),
                conditions: vec![AutomationConditionDto {
                    kind: "folder_size_exceeds".into(),
                    path: "/tmp".into(),
                    operator: "gt".into(),
                    value: "512".into(),
                }],
                actions: vec![AutomationActionStepDto {
                    kind: "talk_message".into(),
                    config: serde_json::json!({"message": "Mappa méret túllépve: {{size_mb}} MB"}),
                }],
                cooldown_minutes: 10,
            })
            .unwrap();
        assert_eq!(auto.conditions.len(), 1);
        assert_eq!(auto.actions.len(), 1);
        let run = vm
            .record_automation_run(&auto.id, "ok", "manual", "Szinkron rendben", 42)
            .unwrap();
        assert_eq!(run.status, "ok");
        assert_eq!(vm.list_automation_runs(Some(&auto.id)).unwrap().len(), 1);

        // 3. AgentPass Pro: Blueprint, Squad, Workflow, Protocol
        let bp = vm
            .upsert_agent_blueprint(
                "agt_codex",
                UpsertAgentBlueprintReq {
                    persona: "Senior Rust Architect".into(),
                    human_loop_mode: "in_the_loop".into(),
                    skills: vec!["rust-audit".into()],
                    guardrails: vec!["no-secrets".into()],
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(bp.human_loop_mode, "in_the_loop");
        let sq = vm
            .upsert_agent_squad(UpsertAgentSquadReq {
                id: None,
                name: "Fullstack Squad".into(),
                description: "Codex + Claude".into(),
                leader_agent_id: "agt_codex".into(),
                member_agent_ids: vec!["agt_claude".into()],
                strategy: "supervisor".into(),
                shared_memory: "Shared context".into(),
                talk_channel_id: String::new(),
                status: "active".into(),
            })
            .unwrap();
        let wf = vm
            .upsert_agent_workflow(UpsertAgentWorkflowReq {
                id: None,
                name: "PR Audit".into(),
                description: "Code -> Eval -> Report".into(),
                trigger_kind: "manual".into(),
                squad_id: sq.id.clone(),
                steps: vec![WorkflowStepDto {
                    id: "st1".into(),
                    name: "Scan repo".into(),
                    kind: "agent".into(),
                    target_id: "agt_codex".into(),
                    instruction: "Check security".into(),
                    on_fail: "escalate".into(),
                }],
                enabled: true,
            })
            .unwrap();
        assert_eq!(wf.steps.len(), 1);
        let prt = vm
            .upsert_agent_protocol(UpsertAgentProtocolReq {
                id: None,
                name: "Guardrail Escalation".into(),
                event_trigger: "on_guardrail_trip".into(),
                severity: "high".into(),
                condition_expr: "secret_detected == true".into(),
                actions: vec![ProtocolActionDto {
                    kind: "escalate_human".into(),
                    target: "owner".into(),
                    params: "Immediate pause".into(),
                }],
                enabled: true,
            })
            .unwrap();
        assert_eq!(prt.severity, "high");

        // 4. CloudPass + Virtual Drive Mount
        let cld = vm
            .upsert_cloud_connection(UpsertCloudConnectionReq {
                id: None,
                name: "Backup FTP".into(),
                provider: "ftp".into(),
                host: "ftp.example.com".into(),
                port: 21,
                bucket: String::new(),
                region: String::new(),
                remote_path: "/backups".into(),
                username: "deploy".into(),
                vault_secret_id: String::new(),
                secret_plaintext: None,
                sync_mode: "mount".into(),
                usage_mode: "both".into(),
                mount_label: "Felhő Backup & Drive".into(),
                mount_local_dir: tmp.join("mount_ftp").to_string_lossy().to_string(),
                mounted: false,
                backup_schedule: "daily".into(),
                backup_source_uri: "/tmp".into(),
            })
            .unwrap();
        assert_eq!(cld.port, 21);
        assert_eq!(cld.usage_mode, "both");
        let mounted_cld = vm
            .set_cloud_connection_mounted(&cld.id, true, Some(&tmp.join("mount_ftp").to_string_lossy()))
            .unwrap()
            .unwrap();
        assert!(mounted_cld.mounted);
        assert_eq!(vm.list_mounted_cloud_drives().unwrap().len(), 1);

        // 4B. ContactsPass Companies + People + Agent Meta
        let hq = vm
            .upsert_company(UpsertCompanyReq {
                name: "SuperSkiller ZRt.".into(),
                company_type: "group".into(),
                skillpass_org_id: "org_superskiller".into(),
                skillpass_org_name: "SuperSkiller Org".into(),
                tags: vec!["holding".into()],
                groups: vec!["Vezetés".into()],
                ..Default::default()
            })
            .unwrap();
        let sub_co = vm
            .upsert_company(UpsertCompanyReq {
                name: "SkillPass Kft.".into(),
                company_type: "client".into(),
                parent_company_id: hq.id.clone(),
                tax_number: "12345678-2-41".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(sub_co.parent_company_id, hq.id);
        let person = vm
            .upsert_person_directory(UpsertPersonDirectoryReq {
                name: "Nagy Anna".into(),
                email: "anna@skillpass.id".into(),
                company: sub_co.name.clone(),
                company_id: sub_co.id.clone(),
                organization_ids: vec!["org_superskiller".into()],
                tags: vec!["VIP".into()],
                groups: vec!["Sales".into()],
                department: "Sales".into(),
                org_position: "Account Lead".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(person.company_id, sub_co.id);
        assert_eq!(person.department, "Sales");
        let seated = vm
            .set_person_organigram_seat(&person.id, &person.id, "IT & Sales", "VP Sales", None, Some("owner"))
            .unwrap();
        assert!(seated.manager_contact_id.is_empty());
        assert_eq!(seated.org_position, "VP Sales");
        assert_eq!(seated.role_tag, "owner");
        assert!(vm.list_people_directory().unwrap().iter().any(|p| p.id == person.id));
        let act = vm.get_contact_activity("person", &person.id).unwrap();
        assert_eq!(act.entity_id, person.id);
        assert_eq!(act.display_name, "Nagy Anna");
        let ag_meta = vm
            .upsert_agent_contact_meta(
                "agt_codex",
                UpsertAgentContactMetaReq {
                    company_id: hq.id.clone(),
                    organization_ids: vec!["org_superskiller".into()],
                    tags: vec!["rust".into(), "architect".into()],
                    groups: vec!["Dev Squad".into()],
                    notes: "Fő Rust agent".into(),
                },
            )
            .unwrap();
        assert_eq!(ag_meta.tags.len(), 2);

        // 4C. Enterprise CRM: e-Cégjegyzék, Custom Fields, Groups, Interactions, Duplicates & Canonical Merge
        let cf = vm
            .upsert_custom_field_def(crate::UpsertContactCustomFieldDefReq {
                entity_scope: "company".into(),
                key: "credit_limit_huf".into(),
                label: "Hitelkeret (Ft)".into(),
                field_type: "number".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(vm.list_custom_field_defs().unwrap().len(), 1);
        let grp = vm
            .upsert_contact_group(crate::UpsertContactGroupCatalogReq {
                name: "Kiemelt VIP Ügyfelek".into(),
                color: "#7c3aed".into(),
                description: "Top vállalati partnerek".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(grp.name, "Kiemelt VIP Ügyfelek");

        let rich_co = vm
            .upsert_company(UpsertCompanyReq {
                name: "Omega Mérnöki Korlátolt Felelősségű Társaság".into(),
                short_name: "Omega Kft.".into(),
                legal_form: "Kft.".into(),
                company_status: "active".into(),
                tax_number: "24891234-2-42".into(),
                eu_vat_number: "HU24891234".into(),
                registration_number: "01-09-334455".into(),
                ksh_stat_code: "24891234-6201-113-01".into(),
                teaor_primary: "6201".into(),
                teaor_secondary: vec!["6202".into(), "7112".into()],
                registered_capital: "3 000 000".into(),
                currency: "HUF".into(),
                authorized_signatories: vec![CompanySignatoryDto {
                    name: "Kovács Péter".into(),
                    role: "ügyvezető".into(),
                    signing_mode: "individual".into(),
                    email: "peter@omega.hu".into(),
                    phone: "+36301112233".into(),
                }],
                owners_ubo: vec![CompanyUboDto {
                    name: "Kovács Péter".into(),
                    ownership_pct: 100.0,
                    ..Default::default()
                }],
                bank_accounts: vec![CompanyBankAccountDto {
                    bank_name: "OTP Bank".into(),
                    iban: "HU42117730161111260000000000".into(),
                    swift_bic: "OTPVHUHB".into(),
                    currency: "HUF".into(),
                    is_primary: true,
                }],
                crm_stage: "vip".into(),
                deal_value: 15_000_000.0,
                custom_fields: HashMap::from([(cf.key.clone(), serde_json::json!(50_000_000))]),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(rich_co.short_name, "Omega Kft.");
        assert_eq!(rich_co.teaor_primary, "6201");
        assert_eq!(rich_co.authorized_signatories.len(), 1);
        assert_eq!(rich_co.bank_accounts.len(), 1);

        let p_dup1 = vm
            .upsert_person_directory(UpsertPersonDirectoryReq {
                name: "Kiss Béla".into(),
                email: "bela.kiss@omega.hu".into(),
                phone: "+36 20 999 8877".into(),
                tags: vec!["szerződés".into()],
                ..Default::default()
            })
            .unwrap();
        let p_dup2 = vm
            .upsert_person_directory(UpsertPersonDirectoryReq {
                name: "Kiss Béla (Mobil)".into(),
                email: "bela.kiss@omega.hu".into(),
                phone: "+36 30 555 4433".into(),
                tags: vec!["support".into()],
                ..Default::default()
            })
            .unwrap();
        let dups = vm.detect_contact_duplicates(Some("person")).unwrap();
        assert!(dups.iter().any(|cl| cl.match_reason == "email" && cl.items.len() >= 2));

        vm.add_contact_interaction(crate::CreateContactInteractionReq {
            entity_kind: "person".into(),
            entity_id: p_dup2.id.clone(),
            kind: "call".into(),
            subject: "Éves szerződés egyeztetés".into(),
            body: "Megbeszélve a megújítás.".into(),
            next_followup_ms: 1_900_000_000_000,
            ..Default::default()
        })
        .unwrap();

        let _merged_val = vm
            .merge_contacts(crate::MergeContactsReq {
                entity_kind: "person".into(),
                target_id: p_dup1.id.clone(),
                source_ids: vec![p_dup2.id.clone()],
            })
            .unwrap();
        // Canonical list_contacts() MUST exclude merged secondary profile p_dup2
        let canonical_list = vm.list_contacts().unwrap();
        assert!(canonical_list.iter().any(|c| c.id == p_dup1.id));
        assert!(!canonical_list.iter().any(|c| c.id == p_dup2.id));
        // Directory preserves merged_children + activity aggregates interactions of p_dup2 into p_dup1
        let act_merged = vm.get_contact_activity("person", &p_dup1.id).unwrap();
        assert_eq!(act_merged.merged_children.len(), 1);
        assert_eq!(act_merged.interactions.len(), 1);
        assert!(vm.unmerge_contact(crate::UnmergeContactReq {
            entity_kind: "person".into(),
            child_id: p_dup2.id.clone(),
        }).unwrap());
        assert!(vm.list_contacts().unwrap().iter().any(|c| c.id == p_dup2.id));
        assert_eq!(
            vm.bulk_update_contacts(crate::BulkUpdateContactsReq {
                entity_kind: "person".into(),
                ids: vec![p_dup1.id.clone(), p_dup2.id.clone()],
                add_groups: vec![grp.name.clone()],
                crm_stage: Some("vip".into()),
                ..Default::default()
            })
            .unwrap(),
            2
        );
        assert!(vm.delete_contact_group(&grp.id).unwrap());
        assert!(vm.delete_custom_field_def(&cf.id).unwrap());

        // 5. QueuePass + PQ Envelope + Space Credits
        let job = vm
            .create_queue_job(CreateQueueJobReq {
                title: "Fotó AI javítás (PQ vak)".into(),
                job_type: "photo_ai_batch".into(),
                distribution_mode: "space_network".into(),
                encryption_scheme: "mlkem768_x25519_blake3_chacha20".into(),
                zero_knowledge_blind: true,
                shard_count: 3,
                reward_per_shard: 5.0,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(job.shards.len(), 3);
        assert!(job.shards[0].pq_envelope_id.starts_with("sppq_mlkem768_"));
        let summary_hold = vm.get_space_credit_summary().unwrap();
        assert!((summary_hold.escrow_held - 15.0).abs() < 0.01);
        assert!((summary_hold.balance - 235.0).abs() < 0.01);
        let first_shard_id = job.shards[0].id.clone();
        let paused_job = vm.set_queue_job_status(&job.id, "paused").unwrap();
        assert_eq!(paused_job.status, "paused");
        let resumed_job = vm.set_queue_job_status(&job.id, "queued").unwrap();
        assert_eq!(resumed_job.status, "queued");
        let retried_job = vm.retry_queue_job(&job.id).unwrap();
        assert_eq!(retried_job.status, "queued");
        let done_job = vm
            .complete_queue_shard(&job.id, &first_shard_id, "Processed blind", false)
            .unwrap();
        assert_eq!(done_job.completed_shards, 1);
        for sh in done_job.shards.iter().skip(1) {
            let _ = vm.complete_queue_shard(&job.id, &sh.id, "Processed blind", false).unwrap();
        }
        assert_eq!(vm.clear_completed_queue_jobs().unwrap(), 1);

        // 6. ModellPass catalog
        let models = vm.list_model_catalog().unwrap();
        assert!(models.len() >= 10);
        assert!(models.iter().any(|m| m.category == "video"));
        assert!(models.iter().any(|m| m.category == "image"));
        assert!(models.iter().any(|m| m.category == "llm"));

        // 7. ClipPass CRUD
        let initial_clips = vm.list_clipboard_items().unwrap();
        assert!(initial_clips.len() >= 4);
        let clip = vm
            .create_clipboard_item(CreateClipboardItemReq {
                kind: "prompt".into(),
                title: "Teszt Guardrail Prompt".into(),
                content: "Soha ne szivárogtass ki nyers rekordot!".into(),
                tags: vec!["qa".into()],
                pinned: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(clip.kind, "prompt");
        let clip2 = vm
            .update_clipboard_item(
                &clip.id,
                UpdateClipboardItemReq {
                    favorite: Some(true),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(clip2.favorite);
        assert!(vm.delete_clipboard_item(&clip.id).unwrap());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
