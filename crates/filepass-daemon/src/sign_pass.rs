use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use axum::{
    Json,
    extract::{Path as AxumPath, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use filepass_core::VfsUri;
use filepass_sign::{
    AuthPolicy, BulkSendResult, BulkSendRow, DocMdpMode, EnvelopeDto, EnvelopeStatus,
    EnvelopeSummaryDto, LegalCapacity, PreparedReviewSummary,
    ProviderConfigDto, ProviderKind, SignFieldRecord, SignPassStoreFile, SignTemplateDto,
    SignatureLevel, SignatureStampDto, SignerRecord, SignerRole, append_audit_chain,
    build_adobe_oauth_authorize_url, build_minimal_pdf, dispatch_envelope_via_provider,
    generate_audit_certificate_pdf, generate_local_digital_id, hash_signer_token_sha256,
    inspect_and_sanitize_pdf, install_public_cert_to_os_store, legal_level_meta,
    open_pdf_in_external_craft, probe_craft_ecosystem, probe_os_certificates,
    probe_pkcs11_modules, reconcile_after_signer_signed, sign_pdf_bytes_local,
    transition_envelope, validate_adobe_api_access_point, validate_envelope_ready_to_send,
    verify_audit_chain, verify_pdf_signatures,
};
use filepass_vault::{CreateContactInteractionReq, TaskAttachmentDto, UpdateProjectTaskReq};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{AppState, api_err, record_audit_event, resolve_active_profile_sub, updater_base_dir};

static SIGNPASS_STORE_LOCK: Mutex<()> = Mutex::new(());

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn signpass_store_path(state: &AppState) -> PathBuf {
    updater_base_dir(state).join("signpass-store.json")
}

async fn signpass_archive_dir(state: &AppState, envelope_id: &str) -> PathBuf {
    let clean_id: String = envelope_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let root = if let Some(sync_dir) = state.sync.sync_dir().await {
        sync_dir
    } else {
        updater_base_dir(state).join("SignPassSync")
    };
    let dir = root.join("SignPass").join(clean_id);
    let _ = tokio::fs::create_dir_all(&dir).await;
    dir
}

fn seed_default_providers(now: u64) -> Vec<ProviderConfigDto> {
    vec![
        ProviderConfigDto {
            id: "prov_skillpass_digital_id".to_string(),
            kind: ProviderKind::SkillpassDigitalId,
            display_name: "SkillPass Digital ID + Native (EU)".to_string(),
            enabled: true,
            is_default: true,
            priority_rank: 1,
            base_url: "https://sign.skillpass.space".to_string(),
            region_shard: "eu".to_string(),
            environment: "local".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: "0 Ft Beépített X.509 / PAdES".to_string(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: true,
            secret_storage_mode: "pq_vault".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_adobe_sign".to_string(),
            kind: ProviderKind::AdobeSign,
            display_name: "Adobe Acrobat Sign (Opcionális 1-Click OAuth)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 2,
            base_url: "https://api.eu1.adobesign.com/".to_string(),
            region_shard: "eu1".to_string(),
            environment: "sandbox".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: String::new(),
            gdpr_external_opt_in: false,
            gdpr_opt_in_at_ms: None,
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_local_os_store".to_string(),
            kind: ProviderKind::LocalOsStore,
            display_name: "Helyi OS Tanúsítványtár (macOS Keychain / Windows CNG)".to_string(),
            enabled: true,
            is_default: false,
            priority_rank: 3,
            base_url: String::new(),
            region_shard: "local".to_string(),
            environment: "local".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: "OS Keystore".to_string(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: true,
            secret_storage_mode: "os_store".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_pkcs11".to_string(),
            kind: ProviderKind::Pkcs11Token,
            display_name: "Magyar e-Személyi / USB Token (PKCS#11)".to_string(),
            enabled: true,
            is_default: false,
            priority_rank: 4,
            base_url: String::new(),
            region_shard: "hu".to_string(),
            environment: "local".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: "Hardware Token".to_string(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: "hardware_pin".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_dap_b2c".to_string(),
            kind: ProviderKind::DapB2c,
            display_name: "DÁP eAláírás (Kizárólag magánszemély B2C!)".to_string(),
            enabled: true,
            is_default: false,
            priority_rank: 5,
            base_url: "https://dap.gov.hu".to_string(),
            region_shard: "hu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: "Dáptv. B2C".to_string(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_netlock".to_string(),
            kind: ProviderKind::Netlock,
            display_name: "Netlock (NETLOCK Sign · NMHH QTSP · 15 ingyen kredit)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 6,
            base_url: "https://api.netlock.hu/sign/v1".to_string(),
            region_shard: "hu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: "https://tsa.netlock.hu".to_string(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_microsec".to_string(),
            kind: ProviderKind::Microsec,
            display_name: "Microsec e-Szignó (NMHH QTSP · ASiC-E / .es3)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 7,
            base_url: "https://api.e-szigno.hu/csc/v2".to_string(),
            region_shard: "hu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: "https://tsa.e-szigno.hu".to_string(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_flintsign".to_string(),
            kind: ProviderKind::Flintsign,
            display_name: "FlintSign (QES/QSeal · On-Prem & DÁP Hibrid)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 8,
            base_url: "https://api.flintsign.hu".to_string(),
            region_shard: "eu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_ittirdala".to_string(),
            kind: ProviderKind::Ittirdala,
            display_name: "ittírdalá.hu / GoodID (Magyar AdES)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 9,
            base_url: "https://api.ittirdala.hu/v1".to_string(),
            region_shard: "hu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_odoo_sign".to_string(),
            kind: ProviderKind::OdooSign,
            display_name: "Odoo Sign (JSON-RPC 2.0 + Webhook)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 10,
            base_url: String::new(),
            region_shard: "eu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
        ProviderConfigDto {
            id: "prov_csc_v2".to_string(),
            kind: ProviderKind::CscV2,
            display_name: "Egyéni CSC API v2.0 QTSP (Hash-Only EU)".to_string(),
            enabled: false,
            is_default: false,
            priority_rank: 11,
            base_url: String::new(),
            region_shard: "eu".to_string(),
            environment: "production".to_string(),
            oauth_client_id: String::new(),
            database_name: String::new(),
            account_label: String::new(),
            tsa_url: String::new(),
            gdpr_external_opt_in: true,
            gdpr_opt_in_at_ms: Some(now),
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        },
    ]
}

fn seed_default_templates(now: u64) -> Vec<SignTemplateDto> {
    vec![
        SignTemplateDto {
            id: "tpl_megbizasi_hu".to_string(),
            name: "Megbízási szerződés (Változós sablon)".to_string(),
            category: "Jogi & Üzleti".to_string(),
            description: "Teljes bizonyító erejű vállalkozói / megbízási szerződés dinamikus {{partner}} változókkal.".to_string(),
            provider_kind: ProviderKind::SkillpassDigitalId,
            requested_level: SignatureLevel::AdesQc,
            doc_mdp_mode: DocMdpMode::LockOnFinal,
            variables: vec![
                "ceg_nev".into(),
                "ceg_adoszam".into(),
                "ceg_cimek".into(),
                "alairo_nev".into(),
                "alairo_email".into(),
                "osszeg_huf".into(),
                "hatarido".into(),
            ],
            body_markdown: "MEGBIZASI SZERZODES\nMegbizo: {{ceg_nev}} (Adoszam: {{ceg_adoszam}}, Szekhely: {{ceg_cimek}})\nKepviseli: {{alairo_nev}} ({{alairo_email}})\nDijazas: {{osszeg_huf}} | Hatarido: {{hatarido}}".to_string(),
            source_pdf_path: String::new(),
            fields: Vec::new(),
            default_roles: vec!["Signer".into()],
            created_at_ms: now,
            updated_at_ms: now,
        },
        SignTemplateDto {
            id: "tpl_nda_hu".to_string(),
            name: "Titoktartási megállapodás (NDA)".to_string(),
            category: "Compliance & HR".to_string(),
            description: "Kétoldalú vagy egyoldalú NDA azonnal küldhető mezőkkel.".to_string(),
            provider_kind: ProviderKind::SkillpassDigitalId,
            requested_level: SignatureLevel::Ades,
            doc_mdp_mode: DocMdpMode::LockOnFinal,
            variables: vec!["partner_nev".into(), "partner_email".into(), "projekt_nev".into()],
            body_markdown: "TITOKTARTASI MEGALLAPODAS (NDA)\nSzerzodo fel: {{partner_nev}} ({{partner_email}})\nProjekt: {{projekt_nev}}\nA felek az atadott uzleti titkokat bizalmasan kezelik.".to_string(),
            source_pdf_path: String::new(),
            fields: Vec::new(),
            default_roles: vec!["Signer".into(), "Witness".into()],
            created_at_ms: now,
            updated_at_ms: now,
        },
        SignTemplateDto {
            id: "tpl_teljesites_hu".to_string(),
            name: "Teljesítésigazolás + Átadás-átvétel (Craft / IT)".to_string(),
            category: "Projekt & Teljesítés".to_string(),
            description: "ProjektPass feladathoz és kreatív/Craft leadáshoz optimalizált igazolás.".to_string(),
            provider_kind: ProviderKind::SkillpassDigitalId,
            requested_level: SignatureLevel::Ades,
            doc_mdp_mode: DocMdpMode::LockStrict,
            variables: vec!["projekt_nev".into(), "teljesito".into(), "atvevo".into(), "datum".into()],
            body_markdown: "TELJESITESIGAZOLAS ES ATADAS-ATVETELI JEGYZOKONYV\nProjekt: {{projekt_nev}}\nTeljesito: {{teljesito}} | Atvevo: {{atvevo}} | Datum: {{datum}}".to_string(),
            source_pdf_path: String::new(),
            fields: Vec::new(),
            default_roles: vec!["Approver".into(), "Signer".into()],
            created_at_ms: now,
            updated_at_ms: now,
        },
    ]
}

pub(crate) fn load_signpass_store(state: &AppState) -> SignPassStoreFile {
    let _g = SIGNPASS_STORE_LOCK.lock().unwrap();
    let path = signpass_store_path(state);
    let mut store: SignPassStoreFile = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let now = now_ms();
    if store.providers.is_empty() {
        store.providers = seed_default_providers(now);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&store) {
            let _ = std::fs::write(&path, json);
        }
    }
    if store.templates.is_empty() {
        store.templates = seed_default_templates(now);
        if let Ok(json) = serde_json::to_string_pretty(&store) {
            let _ = std::fs::write(&path, json);
        }
    }
    store
}

pub(crate) fn save_signpass_store(state: &AppState, store: &SignPassStoreFile) -> anyhow::Result<()> {
    let _g = SIGNPASS_STORE_LOCK.lock().unwrap();
    let path = signpass_store_path(state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(store)?;
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

pub(crate) fn emit_signpass_ws(state: &AppState, event_name: &str, envelope_id: &str, title: &str, status: &str) {
    let _ = state.signal_tx.send(
        serde_json::json!({
            "type": "signpass_updated",
            "event": event_name,
            "envelope_id": envelope_id,
            "title": title,
            "status": status,
            "at_ms": now_ms(),
        })
        .to_string(),
    );
}

fn map_status_to_board_column(
    env_status: &EnvelopeStatus,
    columns: &[filepass_vault::KanbanColumnDto],
) -> String {
    let target_slug = env_status.default_kanban_column();
    if let Some(c) = columns.iter().find(|c| c.id.eq_ignore_ascii_case(target_slug)) {
        return c.id.clone();
    }
    if *env_status == EnvelopeStatus::Completed {
        if let Some(done_col) = columns.iter().find(|c| c.is_done) {
            return done_col.id.clone();
        }
        return columns.last().map(|c| c.id.clone()).unwrap_or_else(|| "done".to_string());
    }
    if *env_status == EnvelopeStatus::Draft {
        return columns.first().map(|c| c.id.clone()).unwrap_or_else(|| "todo".to_string());
    }
    // Partial / sent / review -> match by semantic name or pick middle non-done column
    for c in columns {
        let lower = c.name.to_ascii_lowercase();
        match env_status {
            EnvelopeStatus::ReadyForReview => {
                if lower.contains("review") || lower.contains("jóváhagy") || lower.contains("ellenőrz") {
                    return c.id.clone();
                }
            }
            EnvelopeStatus::Sent | EnvelopeStatus::InProgress | EnvelopeStatus::PartiallySigned => {
                if !c.is_done && (lower.contains("progress") || lower.contains("folyamat") || lower.contains("sent") || lower.contains("kiküld")) {
                    return c.id.clone();
                }
            }
            _ => {}
        }
    }
    columns
        .iter()
        .find(|c| !c.is_done)
        .or_else(|| columns.first())
        .map(|c| c.id.clone())
        .unwrap_or_else(|| "in_progress".to_string())
}

/// M2 Automatic ProjectPass Kanban hook: moves linked tasks (`source_ref == "signpass:<id>"`)
/// to the matching column and attaches signed PDF + audit cert without duplicates.
pub(crate) async fn sync_envelope_to_projectpass(state: &AppState, env: &EnvelopeDto) {
    let source_ref = format!("signpass:{}", env.id);
    let vault = state.vault.clone();
    let env_clone = env.clone();
    let signed_uri = if !env.local_signed_pdf_path.trim().is_empty() {
        VfsUri::local(Path::new(&env.local_signed_pdf_path)).raw
    } else if !env.local_pdf_path.trim().is_empty() {
        VfsUri::local(Path::new(&env.local_pdf_path)).raw
    } else {
        String::new()
    };
    let audit_uri = if !env.local_audit_pdf_path.trim().is_empty() {
        VfsUri::local(Path::new(&env.local_audit_pdf_path)).raw
    } else {
        String::new()
    };

    let _ = tokio::task::spawn_blocking(move || {
        let mut tasks = vault
            .find_project_tasks_by_source_ref(&source_ref)
            .unwrap_or_default();
        if tasks.is_empty() && !env_clone.project_id.trim().is_empty() && !env_clone.project_task_id.trim().is_empty() {
            if let Ok(projects) = vault.list_projects() {
                if let Some(p) = projects.into_iter().find(|p| p.id == env_clone.project_id) {
                    if let Some(t) = p.tasks.into_iter().find(|t| t.id == env_clone.project_task_id) {
                        tasks.push(t);
                    }
                }
            }
        }
        let projects = vault.list_projects().unwrap_or_default();
        for task in tasks {
            let board_cols = projects
                .iter()
                .find(|p| p.id == task.project_id)
                .and_then(|p| {
                    p.boards
                        .iter()
                        .find(|b| b.id == task.board_id)
                        .or_else(|| p.boards.first())
                })
                .map(|b| b.columns.clone())
                .unwrap_or_default();
            let next_status = if board_cols.is_empty() {
                env_clone.status.default_kanban_column().to_string()
            } else {
                map_status_to_board_column(&env_clone.status, &board_cols)
            };
            let mut atts = task.attachments.clone();
            if !signed_uri.is_empty() && !atts.iter().any(|a| a.uri == signed_uri) {
                atts.push(TaskAttachmentDto {
                    name: format!(
                        "{}{}",
                        if env_clone.status == EnvelopeStatus::Completed {
                            "Signed_"
                        } else {
                            ""
                        },
                        if env_clone.source_file_name.trim().is_empty() {
                            "document.pdf"
                        } else {
                            &env_clone.source_file_name
                        }
                    ),
                    uri: signed_uri.clone(),
                    kind: "signpass_pdf".to_string(),
                });
            }
            if !audit_uri.is_empty() && !atts.iter().any(|a| a.uri == audit_uri) {
                atts.push(TaskAttachmentDto {
                    name: "SignPass-Audit-Certificate.pdf".to_string(),
                    uri: audit_uri.clone(),
                    kind: "signpass_audit".to_string(),
                });
            }
            let _ = vault.update_project_task(
                &task.project_id,
                &task.id,
                UpdateProjectTaskReq {
                    status: Some(next_status),
                    attachments: Some(atts),
                    source_ref: Some(source_ref.clone()),
                    ..Default::default()
                },
            );
        }
    })
    .await;
}

/// M2 Automatic ContactsPass CRM timeline logging (`kind: "contract"`).
pub(crate) async fn log_envelope_to_contactspass(state: &AppState, env: &EnvelopeDto, event_label: &str) {
    let vault = state.vault.clone();
    let env_c = env.clone();
    let ev_label = event_label.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        let mut logged_companies = std::collections::HashSet::new();
        let mut logged_contacts = std::collections::HashSet::new();
        let hash_info = if env_c.signed_sha256.is_empty() {
            &env_c.source_sha256
        } else {
            &env_c.signed_sha256
        };
        let body = format!(
            "SignPass boríték: signpass:{}\nÁllapot: {} | Szolgáltató: {}\nSHA-256: {}",
            env_c.id,
            env_c.status.as_str(),
            env_c.provider_kind.as_str(),
            hash_info
        );
        let subject = format!("[SignPass · {ev_label}] {}", env_c.title);
        for signer in &env_c.signers {
            if !signer.company_id.trim().is_empty() && logged_companies.insert(signer.company_id.clone()) {
                let _ = vault.add_contact_interaction(CreateContactInteractionReq {
                    entity_kind: "company".to_string(),
                    entity_id: signer.company_id.clone(),
                    kind: "contract".to_string(),
                    direction: "outbound".to_string(),
                    subject: subject.clone(),
                    body: body.clone(),
                    occurred_at_ms: now_ms(),
                    next_followup_ms: 0,
                    created_by: "SignPass".to_string(),
                });
            }
            if !signer.contact_id.trim().is_empty() && logged_contacts.insert(signer.contact_id.clone()) {
                let _ = vault.add_contact_interaction(CreateContactInteractionReq {
                    entity_kind: "person".to_string(),
                    entity_id: signer.contact_id.clone(),
                    kind: "contract".to_string(),
                    direction: "outbound".to_string(),
                    subject: subject.clone(),
                    body: body.clone(),
                    occurred_at_ms: now_ms(),
                    next_followup_ms: 0,
                    created_by: "SignPass".to_string(),
                });
            }
        }
    })
    .await;
}

/// Hybrid Local-First (`FilePass Sync/SignPass/{id}/`) + Cloud ZK S3 (`SignPass/{id}/`) archiving.
async fn archive_envelope_artifacts_hybrid(
    state: &AppState,
    env: &mut EnvelopeDto,
    signed_pdf_bytes: &[u8],
    audit_pdf_bytes: &[u8],
) -> Vec<String> {
    let mut notes = Vec::new();
    let dir = signpass_archive_dir(state, &env.id).await;
    let signed_name = if env.source_file_name.trim().is_empty() {
        format!("{}_signed.pdf", env.id)
    } else {
        let stem = env.source_file_name.trim_end_matches(".pdf").trim_end_matches(".PDF");
        format!("{stem}_signed.pdf")
    };
    let signed_path = dir.join(&signed_name);
    let audit_path = dir.join("audit-cert.pdf");
    let manifest_path = dir.join("manifest.sha256");

    if tokio::fs::write(&signed_path, signed_pdf_bytes).await.is_ok() {
        env.local_signed_pdf_path = signed_path.display().to_string();
    }
    if tokio::fs::write(&audit_path, audit_pdf_bytes).await.is_ok() {
        env.local_audit_pdf_path = audit_path.display().to_string();
    }
    let manifest = format!(
        "{}  {}\n{}  audit-cert.pdf\n",
        hex::encode(Sha256::digest(signed_pdf_bytes)),
        signed_name,
        hex::encode(Sha256::digest(audit_pdf_bytes))
    );
    let _ = tokio::fs::write(&manifest_path, manifest).await;

    if filepass_sync::load_network_sovereignty_profile(&updater_base_dir(state)).mode
        != filepass_sync::NetworkSovereigntyMode::LocalOnly
        && let Ok(token) = state.auth.access_token().await
    {
        let sub = resolve_active_profile_sub(state)
            .await
            .unwrap_or_else(|| "default".to_string());
        let client = filepass_auth::net::build_http_client(
            Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
            std::time::Duration::from_secs(45),
        );
        let remote_signed_key = format!("SignPass/{}/{}", env.id, signed_name);
        let remote_audit_key = format!("SignPass/{}/audit-cert.pdf", env.id);
        match crate::upload_space_blob_bytes(
            &state.vault,
            &sub,
            &client,
            token.as_str(),
            &remote_signed_key,
            signed_pdf_bytes.to_vec(),
            "cloud_2x",
        )
        .await
        {
            Ok(_) => {
                env.remote_s3_key = remote_signed_key;
                let _ = crate::upload_space_blob_bytes(
                    &state.vault,
                    &sub,
                    &client,
                    token.as_str(),
                    &remote_audit_key,
                    audit_pdf_bytes.to_vec(),
                    "cloud_2x",
                )
                .await;
            }
            Err(e) => {
                notes.push(format!("Felhő S3 szinkron későbbre halasztva (helyi fájl mentve): {e:#}"));
            }
        }
    }
    notes
}

// ---------- Request / Response DTOs & HTTP Handlers ----------

#[derive(Serialize)]
struct SignPassStateResponse {
    store: SignPassStoreFile,
    legal_levels: Vec<filepass_sign::LegalLevelMeta>,
    os_certificates: Vec<filepass_sign::OsCertificateProbeDto>,
    pkcs11_slots: Vec<filepass_sign::Pkcs11SlotDto>,
    craft_ecosystem: filepass_sign::CraftEcosystemProbeDto,
    audit_chain_valid: bool,
}

pub async fn signpass_state_handler(State(state): State<AppState>) -> Response {
    let store = load_signpass_store(&state);
    let audit_chain_valid = verify_audit_chain(&store.audit_chain);
    let legal_levels = vec![
        legal_level_meta(&SignatureLevel::Ses),
        legal_level_meta(&SignatureLevel::Ades),
        legal_level_meta(&SignatureLevel::AdesQc),
        legal_level_meta(&SignatureLevel::Qes),
        legal_level_meta(&SignatureLevel::Qseal),
    ];
    let os_certificates = tokio::task::spawn_blocking(probe_os_certificates)
        .await
        .unwrap_or_default();
    let pkcs11_slots = tokio::task::spawn_blocking(probe_pkcs11_modules)
        .await
        .unwrap_or_default();
    let craft_ecosystem = tokio::task::spawn_blocking(probe_craft_ecosystem)
        .await
        .unwrap_or(filepass_sign::CraftEcosystemProbeDto {
            pdfcraft_cli_available: false,
            pdfcraft_cli_path: String::new(),
            apps: Vec::new(),
        });
    Json(SignPassStateResponse {
        store,
        legal_levels,
        os_certificates,
        pkcs11_slots,
        craft_ecosystem,
        audit_chain_valid,
    })
    .into_response()
}

pub async fn signpass_summary_handler(State(state): State<AppState>) -> Response {
    let store = load_signpass_store(&state);
    let list: Vec<EnvelopeSummaryDto> = store
        .envelopes
        .iter()
        .map(|e| {
            let total = e
                .signers
                .iter()
                .filter(|s| !matches!(s.role, SignerRole::Preparer | SignerRole::Observer))
                .count();
            let signed = e
                .signers
                .iter()
                .filter(|s| s.status == "signed")
                .count();
            EnvelopeSummaryDto {
                id: e.id.clone(),
                title: e.title.clone(),
                status: e.status.clone(),
                provider_kind: e.provider_kind.clone(),
                requested_level: e.requested_level.clone(),
                doc_mdp_mode: e.doc_mdp_mode.clone(),
                signed_count: signed,
                total_signers: total,
                project_id: e.project_id.clone(),
                project_task_id: e.project_task_id.clone(),
                updated_at_ms: e.updated_at_ms,
            }
        })
        .collect();
    Json(list).into_response()
}

#[derive(Deserialize, Default)]
pub struct CreateEnvelopeReq {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_kind: ProviderKind,
    #[serde(default)]
    pub requested_level: SignatureLevel,
    #[serde(default)]
    pub doc_mdp_mode: DocMdpMode,
    #[serde(default)]
    pub auth_policy: AuthPolicy,
    #[serde(default = "default_true_flag")]
    pub sequential_order: bool,
    #[serde(default = "default_ret")]
    pub retention_days: u32,
    #[serde(default = "default_arch")]
    pub archive_years: u8,
    #[serde(default)]
    pub source_file_name: String,
    #[serde(default)]
    pub source_uri: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub project_task_id: String,
    #[serde(default)]
    pub template_id: String,
    #[serde(default)]
    pub template_vars: BTreeMap<String, String>,
    #[serde(default)]
    pub signers: Vec<SignerRecord>,
    #[serde(default)]
    pub fields: Vec<SignFieldRecord>,
    #[serde(default)]
    pub body_text: String,
}

fn default_true_flag() -> bool {
    true
}
fn default_ret() -> u32 {
    30
}
fn default_arch() -> u8 {
    5
}

pub async fn signpass_create_envelope_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateEnvelopeReq>,
) -> Response {
    let title = req.title.trim().to_string();
    if title.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "A boríték címe kötelező.");
    }
    let now = now_ms();
    let id = format!("env_{}", crate::generate_session_token());

    // Build or copy source PDF bytes cleanly
    let mut source_pdf_bytes = if !req.source_uri.trim().is_empty() {
        match filepass_vfs::VfsRouter::read_raw_bytes(
            &req.source_uri,
            Some(filepass_sign::DEFAULT_SIGNPASS_DATA_LIMIT_BYTES),
        )
        .await
        {
            Ok((b, _)) => Some(b),
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("Nem olvasható PDF forrás: {e:#}")),
        }
    } else {
        None
    };

    let store = load_signpass_store(&state);
    let mut body_text = req.body_text.clone();
    if body_text.trim().is_empty() && !req.template_id.trim().is_empty() {
        if let Some(tpl) = store.templates.iter().find(|t| t.id == req.template_id) {
            body_text = tpl.body_markdown.clone();
            for (k, v) in &req.template_vars {
                body_text = body_text.replace(&format!("{{{{{k}}}}}"), v);
            }
        }
    }
    if source_pdf_bytes.is_none() {
        let lines: Vec<String> = if body_text.trim().is_empty() {
            vec![
                format!("SignPass Document: {title}"),
                req.description.clone(),
            ]
        } else {
            body_text.lines().map(str::to_string).collect()
        };
        source_pdf_bytes = Some(build_minimal_pdf(&title, &lines));
    }

    let raw_bytes = source_pdf_bytes.unwrap();
    let (clean_pdf, sanitize_rep) = match inspect_and_sanitize_pdf(&raw_bytes) {
        Ok(x) => x,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };

    let arch_dir = signpass_archive_dir(&state, &id).await;
    let file_name = if req.source_file_name.trim().is_empty() {
        format!("{}.pdf", id)
    } else {
        req.source_file_name.trim().to_string()
    };
    let source_path = arch_dir.join("source.pdf");
    if let Err(e) = tokio::fs::write(&source_path, &clean_pdf).await {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("PDF mentési hiba: {e}"));
    }

    let mut signers = req.signers;
    for (idx, s) in signers.iter_mut().enumerate() {
        if s.id.trim().is_empty() {
            s.id = format!("sgn_{}", idx + 1);
        }
        if s.signing_order == 0 {
            s.signing_order = (idx + 1) as u32;
        }
        if s.token_hash_sha256.is_empty() {
            let raw_tok = format!("{}:{}", id, crate::generate_session_token());
            s.token_hash_sha256 = hash_signer_token_sha256(&raw_tok);
        }
    }

    let mut env = EnvelopeDto {
        id: id.clone(),
        title: title.clone(),
        description: req.description,
        status: EnvelopeStatus::Draft,
        provider_id: if req.provider_id.trim().is_empty() {
            "prov_skillpass_digital_id".to_string()
        } else {
            req.provider_id
        },
        provider_kind: req.provider_kind,
        requested_level: req.requested_level,
        doc_mdp_mode: req.doc_mdp_mode,
        auth_policy: req.auth_policy,
        sequential_order: req.sequential_order,
        retention_days: req.retention_days.clamp(7, 3650),
        archive_years: req.archive_years,
        source_file_name: file_name,
        source_sha256: sanitize_rep.post_sha256.clone(),
        signed_sha256: String::new(),
        local_pdf_path: source_path.display().to_string(),
        local_signed_pdf_path: String::new(),
        local_audit_pdf_path: String::new(),
        remote_s3_key: String::new(),
        project_id: req.project_id.clone(),
        project_task_id: req.project_task_id.clone(),
        template_id: req.template_id,
        template_vars: req.template_vars,
        signers,
        fields: req.fields,
        review_summary: None,
        sanitize_report: Some(sanitize_rep),
        external_agreement_id: String::new(),
        created_by: "local-operator".to_string(),
        created_at_ms: now,
        updated_at_ms: now,
        expires_at_ms: Some(now + (req.retention_days.max(7) as u64) * 86_400_000),
        completed_at_ms: None,
        last_reminded_at_ms: None,
        reminder_count: 0,
    };

    // If linked to a ProjectPass project without an existing task, create a linked Kanban card automatically!
    if !env.project_id.trim().is_empty() && env.project_task_id.trim().is_empty() {
        let vault = state.vault.clone();
        let pid = env.project_id.clone();
        let t_title = format!("SignPass: {}", env.title);
        let sref = format!("signpass:{}", env.id);
        let f_uri = VfsUri::local(&arch_dir).raw;
        if let Ok(Ok(created_task)) = tokio::task::spawn_blocking(move || {
            vault.create_project_task(
                &pid,
                filepass_vault::CreateProjectTaskReq {
                    title: t_title,
                    description: "SignPass által automatikusan létrehozott aláírási folyamat.".to_string(),
                    status: "draft".to_string(),
                    priority: "medium".to_string(),
                    folder_uri: f_uri,
                    source_ref: sref,
                    ..Default::default()
                },
            )
        })
        .await
        {
            env.project_task_id = created_task.id;
        }
    }

    let mut store_mut = load_signpass_store(&state);
    append_audit_chain(
        &mut store_mut.audit_chain,
        &env.id,
        &env.created_by,
        "envelope_created",
        &format!("title={}", env.title),
        &env.source_sha256,
        now,
    );
    store_mut.envelopes.insert(0, env.clone());
    if let Err(e) = save_signpass_store(&state, &store_mut) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }

    sync_envelope_to_projectpass(&state, &env).await;
    record_audit_event(
        &state,
        "signpass_envelope_created",
        &env.id,
        serde_json::json!({ "title": env.title, "sha256": env.source_sha256 }),
    )
    .await;
    emit_signpass_ws(&state, "created", &env.id, &env.title, env.status.as_str());

    Json(env).into_response()
}

pub async fn signpass_get_envelope_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let store = load_signpass_store(&state);
    match store.envelopes.into_iter().find(|e| e.id == id) {
        Some(e) => Json(e).into_response(),
        None => api_err(StatusCode::NOT_FOUND, "Boríték nem található"),
    }
}

#[derive(Deserialize, Default)]
pub struct UpdateEnvelopeReq {
    pub title: Option<String>,
    pub description: Option<String>,
    pub provider_id: Option<String>,
    pub provider_kind: Option<ProviderKind>,
    pub requested_level: Option<SignatureLevel>,
    pub doc_mdp_mode: Option<DocMdpMode>,
    pub auth_policy: Option<AuthPolicy>,
    pub sequential_order: Option<bool>,
    pub project_id: Option<String>,
    pub project_task_id: Option<String>,
    pub signers: Option<Vec<SignerRecord>>,
    pub fields: Option<Vec<SignFieldRecord>>,
}

pub async fn signpass_update_envelope_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateEnvelopeReq>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(idx) = store.envelopes.iter().position(|e| e.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let now = now_ms();
    let updated_env = {
        let env = &mut store.envelopes[idx];
        if let Some(t) = req.title {
            if !t.trim().is_empty() {
                env.title = t.trim().to_string();
            }
        }
        if let Some(d) = req.description {
            env.description = d;
        }
        if let Some(pid) = req.provider_id {
            env.provider_id = pid;
        }
        if let Some(pk) = req.provider_kind {
            env.provider_kind = pk;
        }
        if let Some(lvl) = req.requested_level {
            env.requested_level = lvl;
        }
        if let Some(mdp) = req.doc_mdp_mode {
            env.doc_mdp_mode = mdp;
        }
        if let Some(ap) = req.auth_policy {
            env.auth_policy = ap;
        }
        if let Some(seq) = req.sequential_order {
            env.sequential_order = seq;
        }
        if let Some(p) = req.project_id {
            env.project_id = p;
        }
        if let Some(pt) = req.project_task_id {
            env.project_task_id = pt;
        }
        if let Some(signers) = req.signers {
            env.signers = signers;
        }
        if let Some(fields) = req.fields {
            env.fields = fields;
        }
        env.updated_at_ms = now;
        env.clone()
    };
    append_audit_chain(
        &mut store.audit_chain,
        &updated_env.id,
        "local-operator",
        "envelope_updated",
        "fields/signers updated",
        &updated_env.source_sha256,
        now,
    );
    if let Err(e) = save_signpass_store(&state, &store) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    sync_envelope_to_projectpass(&state, &updated_env).await;
    emit_signpass_ws(
        &state,
        "updated",
        &updated_env.id,
        &updated_env.title,
        updated_env.status.as_str(),
    );
    Json(updated_env).into_response()
}

pub async fn signpass_delete_envelope_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let before = store.envelopes.len();
    store.envelopes.retain(|e| e.id != id);
    if store.envelopes.len() == before {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    }
    let _ = save_signpass_store(&state, &store);
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub struct UploadPdfReq {
    pub file_name: String,
    pub pdf_base64: String,
}

pub async fn signpass_upload_pdf_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UploadPdfReq>,
) -> Response {
    let raw_b64 = req
        .pdf_base64
        .split(",")
        .last()
        .unwrap_or(&req.pdf_base64)
        .trim();
    let bytes = match STANDARD.decode(raw_b64) {
        Ok(b) => b,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("Érvénytelen base64 PDF: {e}")),
    };
    let (clean_pdf, rep) = match inspect_and_sanitize_pdf(&bytes) {
        Ok(x) => x,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let mut store = load_signpass_store(&state);
    let Some(idx) = store.envelopes.iter().position(|e| e.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let arch_dir = signpass_archive_dir(&state, &id).await;
    let source_path = arch_dir.join("source.pdf");
    if let Err(e) = tokio::fs::write(&source_path, &clean_pdf).await {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("PDF mentési hiba: {e}"));
    }
    let now = now_ms();
    let updated_env = {
        let env = &mut store.envelopes[idx];
        if !req.file_name.trim().is_empty() {
            env.source_file_name = req.file_name.trim().to_string();
        }
        env.local_pdf_path = source_path.display().to_string();
        env.source_sha256 = rep.post_sha256.clone();
        env.sanitize_report = Some(rep);
        env.updated_at_ms = now;
        env.clone()
    };
    append_audit_chain(
        &mut store.audit_chain,
        &updated_env.id,
        "local-operator",
        "pdf_uploaded_sanitized",
        &updated_env.source_file_name,
        &updated_env.source_sha256,
        now,
    );
    let _ = save_signpass_store(&state, &store);
    Json(updated_env).into_response()
}

pub async fn signpass_get_pdf_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let store = load_signpass_store(&state);
    let Some(env) = store.envelopes.into_iter().find(|e| e.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let path_str = if !env.local_signed_pdf_path.is_empty() && Path::new(&env.local_signed_pdf_path).exists() {
        env.local_signed_pdf_path
    } else {
        env.local_pdf_path
    };
    let bytes = match tokio::fs::read(&path_str).await {
        Ok(b) => b,
        Err(e) => return api_err(StatusCode::NOT_FOUND, format!("PDF nem található ({path_str}): {e}")),
    };
    let mut headers = HeaderMap::new();
    headers.insert("Content-Type", "application/pdf".parse().unwrap());
    headers.insert("Cache-Control", "no-store".parse().unwrap());
    (StatusCode::OK, headers, bytes).into_response()
}

#[derive(Deserialize)]
pub struct PrepareReviewReq {
    #[serde(default)]
    pub summary_points: Vec<String>,
    #[serde(default)]
    pub risk_flags: Vec<String>,
    #[serde(default)]
    pub anonim_checked: bool,
}

pub async fn signpass_prepare_review_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PrepareReviewReq>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(idx) = store.envelopes.iter().position(|e| e.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let now = now_ms();
    let updated = {
        let env = &mut store.envelopes[idx];
        if let Err(e) = transition_envelope(env, EnvelopeStatus::ReadyForReview, now) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
        env.review_summary = Some(PreparedReviewSummary {
            summary_points: req.summary_points,
            risk_flags: req.risk_flags,
            closing_mode: env.doc_mdp_mode.clone(),
            retention_days: env.retention_days,
            prepared_by: "Prepared-for-Me".to_string(),
            prepared_at_ms: now,
            anonim_checked: req.anonim_checked,
        });
        env.clone()
    };
    append_audit_chain(
        &mut store.audit_chain,
        &updated.id,
        "local-operator",
        "prepared_for_review",
        "ready_for_review",
        &updated.source_sha256,
        now,
    );
    let _ = save_signpass_store(&state, &store);
    sync_envelope_to_projectpass(&state, &updated).await;
    log_envelope_to_contactspass(&state, &updated, "Előkészítve áttekintésre").await;
    emit_signpass_ws(&state, "ready_for_review", &updated.id, &updated.title, updated.status.as_str());
    Json(updated).into_response()
}

fn signpass_pct_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for &b in input.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

#[derive(Deserialize, Default)]
pub struct SendEnvelopeReq {
    #[serde(default)]
    pub delivery_methods: Vec<String>,
    #[serde(default)]
    pub talk_channel_id: String,
    #[serde(default)]
    pub connect_channel_id: String,
    #[serde(default)]
    pub custom_message: String,
}

pub async fn signpass_send_envelope_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    req_opt: Option<Json<SendEnvelopeReq>>,
) -> Response {
    let req = req_opt.map(|j| j.0).unwrap_or_default();
    let mut store = load_signpass_store(&state);
    let Some(env) = store.envelopes.iter().find(|e| e.id == id).cloned() else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let Some(provider) = store
        .providers
        .iter()
        .find(|p| p.id == env.provider_id || p.kind == env.provider_kind)
        .cloned()
    else {
        return api_err(StatusCode::BAD_REQUEST, "Nincs konfigurált aláírási szolgáltató.");
    };

    if let Err(e) = validate_envelope_ready_to_send(&env) {
        return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
    }

    let secret_opt = if !provider.vault_secret_ref.trim().is_empty() {
        let vault = state.vault.clone();
        let sref = provider.vault_secret_ref.clone();
        tokio::task::spawn_blocking(move || vault.get_module_secret_plaintext(&sref).ok())
            .await
            .ok()
            .flatten()
    } else {
        None
    };

    let want_qtsp = req.delivery_methods.iter().any(|m| m == "qtsp")
        || provider.kind != ProviderKind::SkillpassDigitalId;

    let dispatch_res = if want_qtsp {
        match dispatch_envelope_via_provider(&provider, &env, secret_opt.as_deref()).await {
            Ok(r) => r,
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        }
    } else {
        filepass_sign::AdapterDispatchResult {
            external_agreement_id: format!("local:{}", env.id),
            message: "SignPass kézbesítés elindítva.".to_string(),
            provider_status: "sent".to_string(),
        }
    };

    let active_pdf_path = if !env.local_signed_pdf_path.trim().is_empty()
        && Path::new(&env.local_signed_pdf_path).exists()
    {
        env.local_signed_pdf_path.clone()
    } else {
        env.local_pdf_path.clone()
    };
    let archive_pdf_uri = if !active_pdf_path.trim().is_empty() {
        VfsUri::local(Path::new(&active_pdf_path)).raw
    } else {
        String::new()
    };

    let signers_summary = env
        .signers
        .iter()
        .map(|s| format!("{} <{}>", s.name, s.email))
        .collect::<Vec<_>>()
        .join(", ");
    let digest_preview = if !env.signed_sha256.is_empty() {
        &env.signed_sha256[..env.signed_sha256.len().min(16)]
    } else {
        &env.source_sha256[..env.source_sha256.len().min(16)]
    };
    let sign_portal_url = format!(
        "https://sign.skillpass.space/s/{}?mode={}",
        env.id,
        env.auth_policy.as_str()
    );
    let access_rule_desc = match env.auth_policy {
        AuthPolicy::SkillpassRequired => {
            "Hozzáférés: Csak SkillPass.ID bejelentkezéssel (kulcs mentése a fiókhoz)"
        }
        AuthPolicy::GuestEmailOtp => {
            "Hozzáférés: E-mail link + egyszeri aláírási kulcs (OTP)"
        }
        AuthPolicy::SkillpassPreferred => {
            "Hozzáférés: SkillPass.ID ajánlott vagy e-mail alapú egyszeri aláírási kulcs"
        }
    };
    let subject = format!("SignPass aláírási kérés: {}", env.title);
    let mut message_lines = vec![
        format!("Dokumentum: {} ({})", env.title, env.source_file_name),
        format!("Aláírók: {signers_summary}"),
        format!("Aláírási portál: {sign_portal_url}"),
        access_rule_desc.to_string(),
        format!("SHA-256: {digest_preview}..."),
    ];
    if !req.custom_message.trim().is_empty() {
        message_lines.push(format!("\nÜzenet:\n{}", req.custom_message.trim()));
    }
    let body_text = message_lines.join("\n");

    let mut delivery_results: Vec<serde_json::Value> = Vec::new();
    let mut mailto_url = String::new();
    let methods: Vec<String> = if req.delivery_methods.is_empty() {
        vec!["link_file".to_string()]
    } else {
        req.delivery_methods.clone()
    };

    for method in &methods {
        match method.as_str() {
            "talkpass" => {
                let ch_id = req.talk_channel_id.trim().to_string();
                if ch_id.is_empty() {
                    delivery_results.push(serde_json::json!({
                        "method": "talkpass",
                        "target": "",
                        "ok": false,
                        "detail": "Nincs kiválasztott TalkPass szoba.",
                    }));
                    continue;
                }
                let local_id = crate::talk_mesh::resolve_local_identity(&state).await;
                let sender_name = if local_id.display_name.trim().is_empty() {
                    "SignPass".to_string()
                } else {
                    local_id.display_name.clone()
                };
                let mut msg_req = filepass_vault::CreateTalkMessageReq {
                    sender: sender_name,
                    kind: if archive_pdf_uri.is_empty() {
                        "text".to_string()
                    } else {
                        "file".to_string()
                    },
                    body: format!("SignPass dokumentum megosztva: {}\n{}", env.title, body_text),
                    attachment_uri: archive_pdf_uri.clone(),
                    attachment_name: env.source_file_name.clone(),
                    sender_type: "user".to_string(),
                    ..Default::default()
                };
                crate::talk_mesh::stamp_outgoing_message_req(&mut msg_req, &local_id);
                let vault = state.vault.clone();
                let cid_clone = ch_id.clone();
                let talk_res = tokio::task::spawn_blocking(move || {
                    let ch_name = vault
                        .list_talk_channels()
                        .ok()
                        .and_then(|list| list.into_iter().find(|c| c.id == cid_clone).map(|c| c.name))
                        .unwrap_or_else(|| cid_clone.clone());
                    let msg = vault.add_talk_message(&cid_clone, msg_req)?;
                    Ok::<_, anyhow::Error>((ch_name, msg))
                })
                .await;
                match talk_res {
                    Ok(Ok((ch_name, msg))) => {
                        let _ = crate::talk_mesh::broadcast_talk_message(state.clone(), msg).await;
                        delivery_results.push(serde_json::json!({
                            "method": "talkpass",
                            "target": ch_name,
                            "ok": true,
                            "detail": format!("TalkPass szobába elküldve: {ch_name}"),
                        }));
                    }
                    Ok(Err(e)) => {
                        delivery_results.push(serde_json::json!({
                            "method": "talkpass",
                            "target": ch_id,
                            "ok": false,
                            "detail": format!("TalkPass hiba: {e:#}"),
                        }));
                    }
                    Err(e) => {
                        delivery_results.push(serde_json::json!({
                            "method": "talkpass",
                            "target": ch_id,
                            "ok": false,
                            "detail": format!("TalkPass hiba: {e}"),
                        }));
                    }
                }
            }
            "connectpass" => {
                let cid = req.connect_channel_id.trim().to_string();
                if cid.is_empty() {
                    delivery_results.push(serde_json::json!({
                        "method": "connectpass",
                        "target": "",
                        "ok": false,
                        "detail": "Nincs kiválasztott ConnectPass csatorna.",
                    }));
                    continue;
                }
                let vault = state.vault.clone();
                let cid_find = cid.clone();
                let ch_opt = tokio::task::spawn_blocking(move || {
                    vault
                        .list_connect_channels()
                        .ok()
                        .and_then(|chs| chs.into_iter().find(|c| c.id == cid_find))
                })
                .await
                .ok()
                .flatten();
                let Some(ch) = ch_opt else {
                    delivery_results.push(serde_json::json!({
                        "method": "connectpass",
                        "target": cid,
                        "ok": false,
                        "detail": "A kiválasztott ConnectPass csatorna nem található.",
                    }));
                    continue;
                };
                let attach = if !active_pdf_path.trim().is_empty() && Path::new(&active_pdf_path).exists() {
                    Some(active_pdf_path.as_str())
                } else {
                    None
                };
                let mut res = dispatch_connect_emails_for_envelope(
                    &state,
                    &ch,
                    &env,
                    &subject,
                    &body_text,
                    attach,
                )
                .await;
                delivery_results.append(&mut res);
            }
            "email_client" => {
                let recipients = env
                    .signers
                    .iter()
                    .map(|s| s.email.trim())
                    .filter(|e| !e.is_empty())
                    .collect::<Vec<_>>()
                    .join(",");
                mailto_url = format!(
                    "mailto:{}?subject={}&body={}",
                    recipients,
                    signpass_pct_encode(&subject),
                    signpass_pct_encode(&body_text)
                );
                delivery_results.push(serde_json::json!({
                    "method": "email_client",
                    "target": recipients,
                    "ok": true,
                    "detail": format!("E-mail meghívó előkészítve ({recipients})"),
                }));
            }
            "link_file" => {
                delivery_results.push(serde_json::json!({
                    "method": "link_file",
                    "target": active_pdf_path,
                    "ok": true,
                    "detail": format!("Megosztható PDF mentve a FilePass Sync mappába: {active_pdf_path}"),
                }));
            }
            "qtsp" => {
                delivery_results.push(serde_json::json!({
                    "method": "qtsp",
                    "target": provider.display_name,
                    "ok": true,
                    "detail": dispatch_res.message.clone(),
                }));
            }
            other => {
                delivery_results.push(serde_json::json!({
                    "method": other,
                    "target": "",
                    "ok": true,
                    "detail": dispatch_res.message.clone(),
                }));
            }
        }
    }

    let now = now_ms();
    let updated = {
        let Some(e_mut) = store.envelopes.iter_mut().find(|e| e.id == id) else {
            return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
        };
        if e_mut.status != EnvelopeStatus::Completed && e_mut.status != EnvelopeStatus::PartiallySigned {
            if let Err(e) = transition_envelope(e_mut, EnvelopeStatus::Sent, now) {
                return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
            }
        } else {
            e_mut.updated_at_ms = now;
        }
        e_mut.external_agreement_id = dispatch_res.external_agreement_id.clone();
        e_mut.clone()
    };

    let audit_action = if updated.status == EnvelopeStatus::Completed {
        "envelope_shared"
    } else {
        "envelope_sent"
    };
    append_audit_chain(
        &mut store.audit_chain,
        &updated.id,
        "local-operator",
        audit_action,
        &format!("methods={}", methods.join(",")),
        &updated.source_sha256,
        now,
    );
    let _ = save_signpass_store(&state, &store);

    sync_envelope_to_projectpass(&state, &updated).await;
    log_envelope_to_contactspass(&state, &updated, "Aláírásra / megosztásra elküldve").await;
    record_audit_event(
        &state,
        "signpass_envelope_sent",
        &updated.id,
        serde_json::json!({
            "provider": provider.kind.as_str(),
            "ext_id": dispatch_res.external_agreement_id,
            "methods": methods,
        }),
    )
    .await;
    emit_signpass_ws(&state, "sent", &updated.id, &updated.title, updated.status.as_str());

    Json(serde_json::json!({
        "ok": true,
        "envelope": updated,
        "dispatch": dispatch_res,
        "delivery_results": delivery_results,
        "mailto_url": if mailto_url.is_empty() { serde_json::Value::Null } else { serde_json::Value::String(mailto_url) },
        "archive_pdf_uri": archive_pdf_uri,
        "archive_pdf_path": active_pdf_path,
        "sign_portal_url": sign_portal_url,
    }))
    .into_response()
}

#[derive(Deserialize, Default)]
pub struct SignLocalReq {
    pub signer_id: Option<String>,
    pub cert_id: Option<String>,
    pub signer_name: Option<String>,
}

pub async fn signpass_sign_local_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<SignLocalReq>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(env_snapshot) = store.envelopes.iter().find(|e| e.id == id).cloned() else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };

    // Resolve or auto-provision 0 Ft SkillPass Digital ID if none exists yet!
    let cert_dto = if let Some(ref cid) = req.cert_id {
        store.local_certs.iter().find(|c| c.id == *cid).cloned()
    } else {
        store.local_certs.first().cloned()
    };

    let cert = match cert_dto {
        Some(c) => c,
        None => {
            let generated = match generate_local_digital_id(
                "SkillPass Alapértelmezett Digital ID",
                req.signer_name.as_deref().unwrap_or("SkillPass User"),
                "SkillPass Space Local",
                "",
                1095,
            ) {
                Ok(g) => g,
                Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
            };
            let vault = state.vault.clone();
            let pkcs8_b64 = STANDARD.encode(&*generated.pkcs8_der);
            let cname = format!("signpass:digital_id:{}", generated.dto.id);
            let saved_ref = match tokio::task::spawn_blocking(move || {
                vault.put_module_secret("signpass_cert", &cname, &pkcs8_b64)
            })
            .await
            {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
                Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
            };
            let mut dto = generated.dto;
            dto.vault_key_ref = saved_ref.0;
            dto.storage_mode = saved_ref.1;
            store.local_certs.insert(0, dto.clone());
            dto
        }
    };

    let vault = state.vault.clone();
    let vref = cert.vault_key_ref.clone();
    let pkcs8_b64 = match tokio::task::spawn_blocking(move || vault.get_module_secret_plaintext(&vref)).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return api_err(StatusCode::BAD_REQUEST, format!("Nem érhető el a tanúsítvány privát kulcsa a PQ Vaultból: {e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let pkcs8_der = match STANDARD.decode(pkcs8_b64.trim()) {
        Ok(b) => b,
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("Hibás PKCS#8 kódolás: {e}")),
    };

    let current_pdf_path = if !env_snapshot.local_signed_pdf_path.is_empty()
        && Path::new(&env_snapshot.local_signed_pdf_path).exists()
    {
        &env_snapshot.local_signed_pdf_path
    } else {
        &env_snapshot.local_pdf_path
    };
    let raw_pdf = match tokio::fs::read(current_pdf_path).await {
        Ok(b) => b,
        Err(_) => build_minimal_pdf(&env_snapshot.title, &[env_snapshot.description.clone()]),
    };

    let signer_id = req
        .signer_id
        .clone()
        .or_else(|| {
            env_snapshot
                .signers
                .iter()
                .find(|s| s.status != "signed" && !matches!(s.role, SignerRole::Observer | SignerRole::Preparer))
                .map(|s| s.id.clone())
        })
        .unwrap_or_else(|| "self".to_string());

    let signer_display = req
        .signer_name
        .clone()
        .or_else(|| {
            env_snapshot
                .signers
                .iter()
                .find(|s| s.id == signer_id)
                .map(|s| s.name.clone())
        })
        .unwrap_or_else(|| cert.common_name.clone());

    let remaining_pending = env_snapshot
        .signers
        .iter()
        .filter(|s| {
            s.id != signer_id
                && s.status != "signed"
                && !matches!(s.role, SignerRole::Observer | SignerRole::Preparer)
        })
        .count();
    let is_final = remaining_pending == 0;

    let level_badge = legal_level_meta(&env_snapshot.requested_level).badge_en;
    let signed_pdf = match sign_pdf_bytes_local(
        &raw_pdf,
        &pkcs8_der,
        &cert.cert_pem,
        &signer_display,
        level_badge,
        &env_snapshot.doc_mdp_mode,
        is_final,
    ) {
        Ok(b) => b,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("Helyi PAdES aláírási hiba: {e:#}")),
    };

    let signed_sha256 = hex::encode(Sha256::digest(&signed_pdf));
    let now = now_ms();

    let mut updated_env = {
        let env = store.envelopes.iter_mut().find(|e| e.id == id).unwrap();
        if env.signers.is_empty() {
            env.signers.push(SignerRecord {
                id: signer_id.clone(),
                name: signer_display.clone(),
                email: cert.email.clone(),
                phone: String::new(),
                role: SignerRole::Signer,
                legal_capacity: LegalCapacity::Personal,
                signing_order: 1,
                company_id: String::new(),
                company_name: String::new(),
                contact_id: String::new(),
                skillpass_sub: String::new(),
                signing_mode: "sole".to_string(),
                status: "pending".to_string(),
                signed_at_ms: None,
                token_hash_sha256: String::new(),
                signature_level_applied: None,
                provider_used: None,
            });
        }
        if let Err(e) = reconcile_after_signer_signed(
            env,
            &signer_id,
            SignatureLevel::Ades,
            &cert.label,
            now,
        ) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
        env.signed_sha256 = signed_sha256.clone();
        env.clone()
    };

    append_audit_chain(
        &mut store.audit_chain,
        &updated_env.id,
        &signer_display,
        "signed_local_pades",
        &format!("cert_fp={}", &cert.sha256_fingerprint[..cert.sha256_fingerprint.len().min(12)]),
        &signed_sha256,
        now,
    );

    let audit_pdf = generate_audit_certificate_pdf(&updated_env, &store.audit_chain);
    let archive_notes = archive_envelope_artifacts_hybrid(&state, &mut updated_env, &signed_pdf, &audit_pdf).await;

    if let Some(e_mut) = store.envelopes.iter_mut().find(|e| e.id == id) {
        *e_mut = updated_env.clone();
    }
    let _ = save_signpass_store(&state, &store);

    sync_envelope_to_projectpass(&state, &updated_env).await;
    log_envelope_to_contactspass(&state, &updated_env, "Aláírva (Helyi PAdES)").await;
    record_audit_event(
        &state,
        "signpass_signed_local",
        &updated_env.id,
        serde_json::json!({
            "signer": signer_display,
            "signed_sha256": signed_sha256,
            "status": updated_env.status.as_str(),
        }),
    )
    .await;
    emit_signpass_ws(
        &state,
        "signed",
        &updated_env.id,
        &updated_env.title,
        updated_env.status.as_str(),
    );

    Json(serde_json::json!({
        "ok": true,
        "envelope": updated_env,
        "notes": archive_notes,
    }))
    .into_response()
}

pub async fn dispatch_connect_emails_for_envelope(
    state: &AppState,
    ch: &filepass_vault::ConnectChannelDto,
    env: &EnvelopeDto,
    subject: &str,
    body_text: &str,
    attachment_path: Option<&str>,
) -> Vec<serde_json::Value> {
    let mut results = Vec::new();
    let pending_emails: Vec<String> = if ch.provider == "email" {
        env.signers
            .iter()
            .filter(|s| s.status != "signed" && !s.email.trim().is_empty())
            .map(|s| s.email.trim().to_string())
            .collect()
    } else {
        Vec::new()
    };
    let targets: Vec<Option<String>> = if pending_emails.is_empty() {
        vec![None]
    } else {
        pending_emails.into_iter().map(Some).collect()
    };

    for to_opt in targets {
        let mut meta = serde_json::Map::new();
        if let Some(ref to_email) = to_opt {
            meta.insert("to_email".into(), serde_json::Value::String(to_email.clone()));
        }
        if let Some(path) = attachment_path
            && !path.trim().is_empty()
            && Path::new(path).exists()
        {
            meta.insert("attachment_path".into(), serde_json::Value::String(path.to_string()));
        }
        let target_disp = to_opt.clone().unwrap_or_else(|| ch.name.clone());
        match crate::connect::dispatch_connect_outbound(state, ch, subject, body_text, &mut meta, None).await {
            Ok(out) => results.push(serde_json::json!({
                "method": "connectpass",
                "target": target_disp,
                "ok": out.delivered,
                "detail": format!("ConnectPass ({}) kézbesítve -> {}", ch.provider, out.target_label),
            })),
            Err(e) => results.push(serde_json::json!({
                "method": "connectpass",
                "target": target_disp,
                "ok": false,
                "detail": format!("ConnectPass küldési hiba: {e:#}"),
            })),
        }
    }
    results
}

async fn dispatch_reminder_emails_for_envelope(
    state: &AppState,
    env: &EnvelopeDto,
    cfg: &filepass_sign::SignPassReminderConfig,
) -> Vec<serde_json::Value> {
    let cid = cfg.connect_channel_id.trim().to_string();
    if cid.is_empty() {
        return Vec::new();
    }
    let vault = state.vault.clone();
    let ch_opt = tokio::task::spawn_blocking(move || {
        vault
            .list_connect_channels()
            .ok()
            .and_then(|chs| chs.into_iter().find(|c| c.id == cid))
    })
    .await
    .ok()
    .flatten();
    let Some(ch) = ch_opt else {
        return Vec::new();
    };
    let portal_url = format!(
        "https://sign.skillpass.space/s/{}?mode={}",
        env.id,
        env.auth_policy.as_str()
    );
    let subject = format!("SignPass emlékeztető: {} — aláírásra vár", env.title);
    let mut lines = vec![
        format!("Emlékeztető a következő dokumentum aláírására: {} ({})", env.title, env.source_file_name),
        format!("Aláírási portál: {portal_url}"),
    ];
    if !cfg.custom_message.trim().is_empty() {
        lines.push(format!("\nÜzenet:\n{}", cfg.custom_message.trim()));
    }
    let body = lines.join("\n");
    let attach = if !env.local_signed_pdf_path.trim().is_empty() && Path::new(&env.local_signed_pdf_path).exists() {
        Some(env.local_signed_pdf_path.as_str())
    } else if !env.local_pdf_path.trim().is_empty() && Path::new(&env.local_pdf_path).exists() {
        Some(env.local_pdf_path.as_str())
    } else {
        None
    };
    dispatch_connect_emails_for_envelope(state, &ch, env, &subject, &body, attach).await
}

pub async fn signpass_void_or_remind_handler(
    State(state): State<AppState>,
    AxumPath((id, action)): AxumPath<(String, String)>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(idx) = store.envelopes.iter().position(|e| e.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let now = now_ms();
    let reminder_cfg = store.reminder_config.clone();
    let updated = {
        let env = &mut store.envelopes[idx];
        match action.as_str() {
            "void" => {
                if let Err(e) = transition_envelope(env, EnvelopeStatus::Voided, now) {
                    return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
                }
            }
            "remind" => {
                env.updated_at_ms = now;
                env.last_reminded_at_ms = Some(now);
                env.reminder_count = env.reminder_count.saturating_add(1);
            }
            _ => return api_err(StatusCode::BAD_REQUEST, "Ismeretlen SignPass művelet"),
        }
        env.clone()
    };
    append_audit_chain(
        &mut store.audit_chain,
        &updated.id,
        "local-operator",
        &format!("envelope_{action}"),
        &format!("status={}", updated.status.as_str()),
        &updated.source_sha256,
        now,
    );
    let _ = save_signpass_store(&state, &store);
    if action == "remind" && !reminder_cfg.connect_channel_id.trim().is_empty() {
        let _ = dispatch_reminder_emails_for_envelope(&state, &updated, &reminder_cfg).await;
    }
    sync_envelope_to_projectpass(&state, &updated).await;
    if action == "void" {
        log_envelope_to_contactspass(&state, &updated, "Visszavonva").await;
    }
    emit_signpass_ws(&state, &action, &updated.id, &updated.title, updated.status.as_str());
    Json(updated).into_response()
}

pub async fn signpass_update_reminder_settings_handler(
    State(state): State<AppState>,
    Json(mut req): Json<filepass_sign::SignPassReminderConfig>,
) -> Response {
    req.remind_after_hours = req.remind_after_hours.clamp(1, 720);
    req.max_reminders = req.max_reminders.clamp(1, 20);
    let mut store = load_signpass_store(&state);
    store.reminder_config = req.clone();
    if let Err(e) = save_signpass_store(&state, &store) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    Json(req).into_response()
}

pub(crate) async fn run_overdue_signpass_reminders(state: &AppState) {
    static LAST_REMINDER_SWEEP_MS: std::sync::atomic::AtomicU64 =
        std::sync::atomic::AtomicU64::new(0);
    let now = now_ms();
    let prev = LAST_REMINDER_SWEEP_MS.load(std::sync::atomic::Ordering::Relaxed);
    if now.saturating_sub(prev) < 300_000 {
        return;
    }
    LAST_REMINDER_SWEEP_MS.store(now, std::sync::atomic::Ordering::Relaxed);

    let store = load_signpass_store(state);
    let cfg = store.reminder_config.clone();
    if !cfg.enabled || cfg.connect_channel_id.trim().is_empty() {
        return;
    }
    let cutoff_ms = (cfg.remind_after_hours.max(1) as u64) * 3_600_000;
    let max_rem = cfg.max_reminders.max(1);
    let candidates: Vec<EnvelopeDto> = store
        .envelopes
        .iter()
        .filter(|e| {
            matches!(
                e.status,
                EnvelopeStatus::Sent | EnvelopeStatus::InProgress | EnvelopeStatus::PartiallySigned
            ) && e.reminder_count < max_rem
                && now.saturating_sub(e.last_reminded_at_ms.unwrap_or(e.updated_at_ms)) >= cutoff_ms
                && e.signers.iter().any(|s| s.status != "signed" && !s.email.trim().is_empty())
        })
        .cloned()
        .collect();
    if candidates.is_empty() {
        return;
    }

    let mut reminded_ids = Vec::new();
    for env in &candidates {
        let res = dispatch_reminder_emails_for_envelope(state, env, &cfg).await;
        if res.iter().any(|r| r.get("ok").and_then(|v| v.as_bool()) == Some(true)) {
            reminded_ids.push(env.id.clone());
        }
    }
    if reminded_ids.is_empty() {
        return;
    }

    let mut updated_store = load_signpass_store(state);
    for eid in &reminded_ids {
        if let Some(env) = updated_store.envelopes.iter_mut().find(|e| e.id == *eid) {
            env.last_reminded_at_ms = Some(now);
            env.reminder_count = env.reminder_count.saturating_add(1);
            env.updated_at_ms = now;
            let sha = env.source_sha256.clone();
            let title = env.title.clone();
            let status_s = env.status.as_str().to_string();
            append_audit_chain(
                &mut updated_store.audit_chain,
                eid,
                "autopass-scheduler",
                "auto_reminder_sent",
                &format!("reminder_count={}", env.reminder_count),
                &sha,
                now,
            );
            emit_signpass_ws(state, "reminded", eid, &title, &status_s);
        }
    }
    let _ = save_signpass_store(state, &updated_store);
}

#[derive(Deserialize)]
pub struct VerifyPdfReq {
    pub pdf_base64: Option<String>,
    pub envelope_id: Option<String>,
}

pub async fn signpass_verify_handler(
    State(state): State<AppState>,
    Json(req): Json<VerifyPdfReq>,
) -> Response {
    let bytes = if let Some(ref b64) = req.pdf_base64 {
        let raw = b64.split(',').last().unwrap_or(b64).trim();
        match STANDARD.decode(raw) {
            Ok(b) => b,
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("Érvénytelen base64 PDF: {e}")),
        }
    } else if let Some(ref eid) = req.envelope_id {
        let store = load_signpass_store(&state);
        let Some(env) = store.envelopes.into_iter().find(|e| e.id == *eid) else {
            return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
        };
        let path = if !env.local_signed_pdf_path.is_empty() && Path::new(&env.local_signed_pdf_path).exists() {
            env.local_signed_pdf_path
        } else {
            env.local_pdf_path
        };
        match tokio::fs::read(&path).await {
            Ok(b) => b,
            Err(e) => return api_err(StatusCode::NOT_FOUND, format!("PDF nem olvasható: {e}")),
        }
    } else {
        return api_err(StatusCode::BAD_REQUEST, "pdf_base64 vagy envelope_id szükséges");
    };

    match verify_pdf_signatures(&bytes) {
        Ok(rep) => Json(rep).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

#[derive(Deserialize)]
pub struct GenerateDigitalIdReq {
    #[serde(default)]
    pub label: String,
    pub common_name: String,
    #[serde(default)]
    pub organization: String,
    #[serde(default)]
    pub email: String,
    #[serde(default = "default_validity_days")]
    pub validity_days: i64,
    #[serde(default)]
    pub install_in_os_store: bool,
}

fn default_validity_days() -> i64 {
    1095
}

pub async fn signpass_generate_digital_id_handler(
    State(state): State<AppState>,
    Json(req): Json<GenerateDigitalIdReq>,
) -> Response {
    let generated = match generate_local_digital_id(
        &req.label,
        &req.common_name,
        &req.organization,
        &req.email,
        req.validity_days,
    ) {
        Ok(g) => g,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let vault = state.vault.clone();
    let pkcs8_b64 = STANDARD.encode(&*generated.pkcs8_der);
    let key_name = format!("signpass:digital_id:{}", generated.dto.id);
    let saved_ref = match tokio::task::spawn_blocking(move || {
        vault.put_module_secret("signpass_cert", &key_name, &pkcs8_b64)
    })
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let mut dto = generated.dto;
    dto.vault_key_ref = saved_ref.0;
    dto.storage_mode = saved_ref.1;
    let mut os_note = String::new();
    if req.install_in_os_store {
        let pem = dto.cert_pem.clone();
        let lbl = dto.label.clone();
        match tokio::task::spawn_blocking(move || install_public_cert_to_os_store(&pem, &lbl)).await {
            Ok(Ok(msg)) => {
                dto.installed_in_os_store = true;
                os_note = msg;
            }
            Ok(Err(e)) => os_note = format!("PQ Vaultba mentve; OS Keychain figyelmeztetés: {e}"),
            Err(e) => os_note = format!("{e}"),
        }
    }

    let mut store = load_signpass_store(&state);
    store.local_certs.insert(0, dto.clone());
    append_audit_chain(
        &mut store.audit_chain,
        &dto.id,
        &dto.common_name,
        "digital_id_generated",
        &dto.label,
        &dto.sha256_fingerprint,
        now_ms(),
    );
    let _ = save_signpass_store(&state, &store);
    record_audit_event(
        &state,
        "signpass_digital_id_generated",
        &dto.id,
        serde_json::json!({ "fp": dto.sha256_fingerprint, "storage_mode": dto.storage_mode }),
    )
    .await;

    Json(serde_json::json!({ "ok": true, "cert": dto, "os_note": os_note })).into_response()
}

pub async fn signpass_install_cert_os_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(cert) = store.local_certs.iter().find(|c| c.id == id).cloned() else {
        return api_err(StatusCode::NOT_FOUND, "Tanúsítvány nem található");
    };
    let pem = cert.cert_pem.clone();
    let lbl = cert.label.clone();
    match tokio::task::spawn_blocking(move || install_public_cert_to_os_store(&pem, &lbl)).await {
        Ok(Ok(msg)) => {
            if let Some(c) = store.local_certs.iter_mut().find(|c| c.id == id) {
                c.installed_in_os_store = true;
            }
            let _ = save_signpass_store(&state, &store);
            Json(serde_json::json!({ "ok": true, "message": msg })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn signpass_delete_cert_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(pos) = store.local_certs.iter().position(|c| c.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Tanúsítvány nem található");
    };
    let removed = store.local_certs.remove(pos);
    let _ = save_signpass_store(&state, &store);
    if !removed.vault_key_ref.trim().is_empty() {
        let vault = state.vault.clone();
        let vref = removed.vault_key_ref;
        let _ = tokio::task::spawn_blocking(move || vault.delete_module_secret(&vref)).await;
    }
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub struct UpsertProviderReq {
    pub id: Option<String>,
    pub kind: ProviderKind,
    pub display_name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default = "default_rank")]
    pub priority_rank: u32,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub region_shard: String,
    #[serde(default)]
    pub environment: String,
    #[serde(default)]
    pub oauth_client_id: String,
    #[serde(default)]
    pub database_name: String,
    #[serde(default)]
    pub account_label: String,
    #[serde(default)]
    pub tsa_url: String,
    #[serde(default)]
    pub gdpr_external_opt_in: bool,
    #[serde(default)]
    pub api_secret_plaintext: Option<String>,
}

fn default_rank() -> u32 {
    20
}

pub async fn signpass_upsert_provider_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertProviderReq>,
) -> Response {
    if req.kind == ProviderKind::AdobeSign && req.enabled && !req.gdpr_external_opt_in {
        return api_err(
            StatusCode::BAD_REQUEST,
            "GDPR 25(2): az Adobe Acrobat Sign aktiválásához be kell pipálni az adatkezelési opt-in nyilatkozatot.",
        );
    }
    if req.kind == ProviderKind::AdobeSign && !req.base_url.trim().is_empty() {
        if let Err(e) = validate_adobe_api_access_point(&req.base_url) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
    }

    let mut store = load_signpass_store(&state);
    let now = now_ms();
    let pid = req
        .id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("prov_{}", crate::generate_session_token()));

    let mut existing = store.providers.iter().find(|p| p.id == pid).cloned();
    if let Some(ref secret_raw) = req.api_secret_plaintext.as_ref().filter(|s| !s.trim().is_empty()) {
        let vault = state.vault.clone();
        let key_name = format!("signpass:{}:{}", req.kind.as_str(), pid);
        let secret_owned = (*secret_raw).clone();
        let old_ref = existing
            .as_ref()
            .map(|e| e.vault_secret_ref.clone())
            .unwrap_or_default();
        match tokio::task::spawn_blocking(move || -> anyhow::Result<(String, String)> {
            if !old_ref.is_empty() {
                let _ = vault.delete_module_secret(&old_ref);
            }
            vault.put_module_secret("signpass_credential", &key_name, &secret_owned)
        })
        .await
        {
            Ok(Ok((vref, mode))) => {
                if let Some(ref mut ex) = existing {
                    ex.vault_secret_ref = vref;
                    ex.has_secret = true;
                    ex.secret_storage_mode = mode;
                } else {
                    existing = Some(ProviderConfigDto {
                        id: pid.clone(),
                        kind: req.kind.clone(),
                        display_name: req.display_name.clone(),
                        enabled: req.enabled,
                        is_default: req.is_default,
                        priority_rank: req.priority_rank,
                        base_url: req.base_url.clone(),
                        region_shard: req.region_shard.clone(),
                        environment: req.environment.clone(),
                        oauth_client_id: req.oauth_client_id.clone(),
                        database_name: req.database_name.clone(),
                        account_label: req.account_label.clone(),
                        tsa_url: req.tsa_url.clone(),
                        gdpr_external_opt_in: req.gdpr_external_opt_in,
                        gdpr_opt_in_at_ms: if req.gdpr_external_opt_in { Some(now) } else { None },
                        vault_secret_ref: vref,
                        has_secret: true,
                        secret_storage_mode: mode,
                        created_at_ms: now,
                        updated_at_ms: now,
                    });
                }
            }
            Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
            Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        }
    }

    let final_dto = if let Some(mut ex) = existing {
        ex.kind = req.kind;
        ex.display_name = req.display_name;
        ex.enabled = req.enabled;
        ex.is_default = req.is_default;
        ex.priority_rank = req.priority_rank;
        ex.base_url = req.base_url;
        ex.region_shard = req.region_shard;
        ex.environment = req.environment;
        ex.oauth_client_id = req.oauth_client_id;
        ex.database_name = req.database_name;
        ex.account_label = req.account_label;
        ex.tsa_url = req.tsa_url;
        ex.gdpr_external_opt_in = req.gdpr_external_opt_in;
        if req.gdpr_external_opt_in && ex.gdpr_opt_in_at_ms.is_none() {
            ex.gdpr_opt_in_at_ms = Some(now);
        }
        ex.updated_at_ms = now;
        ex
    } else {
        ProviderConfigDto {
            id: pid.clone(),
            kind: req.kind,
            display_name: req.display_name,
            enabled: req.enabled,
            is_default: req.is_default,
            priority_rank: req.priority_rank,
            base_url: req.base_url,
            region_shard: req.region_shard,
            environment: req.environment,
            oauth_client_id: req.oauth_client_id,
            database_name: req.database_name,
            account_label: req.account_label,
            tsa_url: req.tsa_url,
            gdpr_external_opt_in: req.gdpr_external_opt_in,
            gdpr_opt_in_at_ms: if req.gdpr_external_opt_in { Some(now) } else { None },
            vault_secret_ref: String::new(),
            has_secret: false,
            secret_storage_mode: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        }
    };

    if final_dto.is_default {
        for p in &mut store.providers {
            p.is_default = p.id == final_dto.id;
        }
    }
    if let Some(pos) = store.providers.iter().position(|p| p.id == final_dto.id) {
        store.providers[pos] = final_dto.clone();
    } else {
        store.providers.push(final_dto.clone());
    }
    store.providers.sort_by_key(|p| p.priority_rank);
    let _ = save_signpass_store(&state, &store);
    Json(final_dto).into_response()
}

pub async fn signpass_delete_provider_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(pos) = store.providers.iter().position(|p| p.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Szolgáltató nem található");
    };
    let rem = store.providers.remove(pos);
    let _ = save_signpass_store(&state, &store);
    if !rem.vault_secret_ref.is_empty() {
        let vault = state.vault.clone();
        let vref = rem.vault_secret_ref;
        let _ = tokio::task::spawn_blocking(move || vault.delete_module_secret(&vref)).await;
    }
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub struct AdobeOauthStartReq {
    pub region_shard: String,
    pub client_id: String,
}

pub async fn signpass_adobe_oauth_start_handler(
    Json(req): Json<AdobeOauthStartReq>,
) -> Response {
    let state_tok = format!("sp_adobe_{}", crate::generate_session_token());
    let redirect_uri = "https://app.skillpass.space/api/v1/signpass/oauth/adobe_sign/callback";
    match build_adobe_oauth_authorize_url(&req.region_shard, &req.client_id, redirect_uri, &state_tok) {
        Ok(url) => Json(serde_json::json!({ "ok": true, "authorize_url": url, "redirect_uri": redirect_uri })).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub async fn signpass_test_provider_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let store = load_signpass_store(&state);
    let Some(prov) = store.providers.into_iter().find(|p| p.id == id) else {
        return api_err(StatusCode::NOT_FOUND, "Szolgáltató nem található");
    };
    if prov.kind == ProviderKind::AdobeSign && !prov.base_url.trim().is_empty() {
        if let Err(e) = validate_adobe_api_access_point(&prov.base_url) {
            return api_err(StatusCode::BAD_REQUEST, format!("{e:#}"));
        }
    }
    Json(serde_json::json!({
        "ok": true,
        "provider": prov.display_name,
        "has_secret": prov.has_secret,
        "gdpr_opt_in": prov.gdpr_external_opt_in,
        "message": format!("{} konfiguráció ellenőrizve.", prov.display_name),
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct UpsertTemplateReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub provider_kind: ProviderKind,
    #[serde(default)]
    pub requested_level: SignatureLevel,
    #[serde(default)]
    pub doc_mdp_mode: DocMdpMode,
    #[serde(default)]
    pub variables: Vec<String>,
    #[serde(default)]
    pub body_markdown: String,
}

pub async fn signpass_upsert_template_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertTemplateReq>,
) -> Response {
    if req.name.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "A sablon neve kötelező.");
    }
    let mut store = load_signpass_store(&state);
    let now = now_ms();
    let tid = req
        .id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("tpl_{}", crate::generate_session_token()));
    let dto = SignTemplateDto {
        id: tid.clone(),
        name: req.name.trim().to_string(),
        category: req.category,
        description: req.description,
        provider_kind: req.provider_kind,
        requested_level: req.requested_level,
        doc_mdp_mode: req.doc_mdp_mode,
        variables: req.variables,
        body_markdown: req.body_markdown,
        source_pdf_path: String::new(),
        fields: Vec::new(),
        default_roles: vec!["Signer".to_string()],
        created_at_ms: now,
        updated_at_ms: now,
    };
    if let Some(pos) = store.templates.iter().position(|t| t.id == tid) {
        store.templates[pos] = dto.clone();
    } else {
        store.templates.insert(0, dto.clone());
    }
    let _ = save_signpass_store(&state, &store);
    Json(dto).into_response()
}

pub async fn signpass_delete_template_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let before = store.templates.len();
    store.templates.retain(|t| t.id != id);
    if store.templates.len() == before {
        return api_err(StatusCode::NOT_FOUND, "Sablon nem található");
    }
    let _ = save_signpass_store(&state, &store);
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub struct BulkSendReq {
    pub template_id: String,
    pub rows: Vec<BulkSendRow>,
    #[serde(default)]
    pub project_id: String,
}

pub async fn signpass_bulk_send_handler(
    State(state): State<AppState>,
    Json(req): Json<BulkSendReq>,
) -> Response {
    let mut store = load_signpass_store(&state);
    let Some(tpl) = store.templates.iter().find(|t| t.id == req.template_id).cloned() else {
        return api_err(StatusCode::NOT_FOUND, "Sablon nem található");
    };
    let mut created_ids = Vec::new();
    let mut failed_rows = Vec::new();
    let now = now_ms();

    for (idx, row) in req.rows.into_iter().enumerate() {
        if row.name.trim().is_empty() || row.email.trim().is_empty() {
            failed_rows.push(format!("#{}: hiányzó név vagy e-mail", idx + 1));
            continue;
        }
        let eid = format!("env_{}", crate::generate_session_token());
        let mut body = tpl.body_markdown.clone();
        body = body.replace("{{alairo_nev}}", &row.name).replace("{{alairo_email}}", &row.email);
        for (k, v) in &row.variables {
            body = body.replace(&format!("{{{{{k}}}}}"), v);
        }
        let lines: Vec<String> = body.lines().map(str::to_string).collect();
        let pdf_bytes = build_minimal_pdf(&format!("{} - {}", tpl.name, row.name), &lines);
        let arch_dir = signpass_archive_dir(&state, &eid).await;
        let pdf_path = arch_dir.join("source.pdf");
        let _ = tokio::fs::write(&pdf_path, &pdf_bytes).await;
        let sha = hex::encode(Sha256::digest(&pdf_bytes));

        let env = EnvelopeDto {
            id: eid.clone(),
            title: format!("{} — {}", tpl.name, row.name),
            description: format!("Tömeges küldés ({})", tpl.name),
            status: EnvelopeStatus::Draft,
            provider_id: "prov_skillpass_digital_id".to_string(),
            provider_kind: tpl.provider_kind.clone(),
            requested_level: tpl.requested_level.clone(),
            doc_mdp_mode: tpl.doc_mdp_mode.clone(),
            auth_policy: AuthPolicy::SkillpassPreferred,
            sequential_order: false,
            retention_days: 30,
            archive_years: 5,
            source_file_name: format!("{eid}.pdf"),
            source_sha256: sha.clone(),
            signed_sha256: String::new(),
            local_pdf_path: pdf_path.display().to_string(),
            local_signed_pdf_path: String::new(),
            local_audit_pdf_path: String::new(),
            remote_s3_key: String::new(),
            project_id: req.project_id.clone(),
            project_task_id: String::new(),
            template_id: tpl.id.clone(),
            template_vars: row.variables,
            signers: vec![SignerRecord {
                id: "sgn_1".to_string(),
                name: row.name,
                email: row.email,
                phone: String::new(),
                role: SignerRole::Signer,
                legal_capacity: row.legal_capacity,
                signing_order: 1,
                company_id: String::new(),
                company_name: row.company_name,
                contact_id: String::new(),
                skillpass_sub: String::new(),
                signing_mode: "sole".to_string(),
                status: "pending".to_string(),
                signed_at_ms: None,
                token_hash_sha256: hash_signer_token_sha256(&eid),
                signature_level_applied: None,
                provider_used: None,
            }],
            fields: tpl.fields.clone(),
            review_summary: None,
            sanitize_report: None,
            external_agreement_id: String::new(),
            created_by: "bulk-send".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
            expires_at_ms: None,
            completed_at_ms: None,
            last_reminded_at_ms: None,
            reminder_count: 0,
        };
        store.envelopes.insert(0, env);
        created_ids.push(eid);
    }

    let _ = save_signpass_store(&state, &store);
    Json(BulkSendResult {
        created_count: created_ids.len(),
        failed_rows,
        envelope_ids: created_ids,
    })
    .into_response()
}

#[derive(Deserialize)]
pub struct CreateStampReq {
    pub label: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub svg_data: String,
    #[serde(default)]
    pub png_data_url: String,
    #[serde(default)]
    pub source_app: String,
}

pub async fn signpass_create_stamp_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateStampReq>,
) -> Response {
    if req.label.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Az aláírás/pecsét neve kötelező.");
    }
    let mut store = load_signpass_store(&state);
    let stamp = SignatureStampDto {
        id: format!("stmp_{}", crate::generate_session_token()),
        label: req.label.trim().to_string(),
        kind: if req.kind.trim().is_empty() {
            "handwritten_svg".to_string()
        } else {
            req.kind
        },
        svg_data: req.svg_data,
        png_data_url: req.png_data_url,
        source_app: req.source_app,
        created_at_ms: now_ms(),
    };
    store.stamps.insert(0, stamp.clone());
    let _ = save_signpass_store(&state, &store);
    Json(stamp).into_response()
}

pub async fn signpass_delete_stamp_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let mut store = load_signpass_store(&state);
    store.stamps.retain(|s| s.id != id);
    let _ = save_signpass_store(&state, &store);
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub struct CraftOpenReq {
    pub envelope_id: String,
}

pub async fn signpass_craft_open_handler(
    State(state): State<AppState>,
    Json(req): Json<CraftOpenReq>,
) -> Response {
    let store = load_signpass_store(&state);
    let Some(env) = store.envelopes.into_iter().find(|e| e.id == req.envelope_id) else {
        return api_err(StatusCode::NOT_FOUND, "Boríték nem található");
    };
    let path_str = if !env.local_signed_pdf_path.is_empty() && Path::new(&env.local_signed_pdf_path).exists() {
        env.local_signed_pdf_path
    } else {
        env.local_pdf_path
    };
    match tokio::task::spawn_blocking(move || open_pdf_in_external_craft(Path::new(&path_str))).await {
        Ok(Ok(msg)) => Json(serde_json::json!({ "ok": true, "message": msg })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, e),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize, Default)]
pub struct SyncEventsQuery {
    pub since: Option<u64>,
}

pub async fn signpass_sync_events_handler(
    State(state): State<AppState>,
    Query(q): Query<SyncEventsQuery>,
) -> Response {
    let store = load_signpass_store(&state);
    let cursor = q.since.unwrap_or(store.last_event_cursor);
    if filepass_sync::load_network_sovereignty_profile(&updater_base_dir(&state)).mode
        == filepass_sync::NetworkSovereigntyMode::LocalOnly
    {
        return Json(serde_json::json!({ "ok": true, "offline": true, "cursor": cursor, "events": [] })).into_response();
    }
    let Ok(token) = state.auth.access_token().await else {
        return Json(serde_json::json!({ "ok": true, "offline": true, "cursor": cursor, "events": [] })).into_response();
    };
    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
        std::time::Duration::from_secs(12),
    );
    let url = format!("https://app.skillpass.space/api/v1/signpass/events?since={cursor}");
    match client.get(&url).bearer_auth(token.as_str()).send().await {
        Ok(resp) if resp.status().is_success() => {
            let raw = resp.bytes().await.unwrap_or_default();
            let val: serde_json::Value = serde_json::from_slice(&raw).unwrap_or_else(|_| serde_json::json!({ "events": [] }));
            Json(val).into_response()
        }
        Ok(resp) => Json(serde_json::json!({ "ok": false, "status": resp.status().as_u16(), "cursor": cursor, "events": [] })).into_response(),
        Err(e) => Json(serde_json::json!({ "ok": false, "error": format!("{e:#}"), "cursor": cursor, "events": [] })).into_response(),
    }
}
