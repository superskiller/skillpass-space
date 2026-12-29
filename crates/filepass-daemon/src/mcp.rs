use anyhow::{Context, Result};
use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::{
    AddProjectFolderReq, CreateProjectReq, CreateProjectTaskReq, CreateTalkMessageReq,
    UpdateProjectTaskReq,
};
use filepass_vfs::VfsRouter;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

use crate::agents::{
    DispatchAgentReq, IngestAgentTasksReq, dispatch_agent_session_core, ingest_agent_tasks_core,
};
use crate::{AppState, CURRENT_VERSION, api_err, load_enriched_profile, now_unix_ms, updater_base_dir};

#[derive(Debug, Clone, Serialize)]
pub struct McpConfigSnippetsDto {
    pub http_url: String,
    pub stdio_command: String,
    pub stdio_args: Vec<String>,
    pub bearer_token: String,
    pub tool_count: usize,
    pub clients: Vec<McpClientSnippet>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpClientSnippet {
    pub id: String,
    pub name: String,
    pub description: String,
    pub config_json: String,
}

fn tool_defs() -> Vec<Value> {
    vec![
        json!({
            "name": "skillpass_list_files",
            "description": "List files and directories at a FilePass VFS URI (e.g. local:///Users/name).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string", "description": "VFS URI such as local:///path/to/dir" },
                    "show_hidden": { "type": "boolean" }
                },
                "required": ["uri"]
            }
        }),
        json!({
            "name": "skillpass_read_file",
            "description": "Read a UTF-8 text/Markdown/code file from EditPass/FilePass.",
            "inputSchema": {
                "type": "object",
                "properties": { "uri": { "type": "string" } },
                "required": ["uri"]
            }
        }),
        json!({
            "name": "skillpass_write_file",
            "description": "Write or update a text/Markdown/code file at a FilePass URI.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["uri", "content"]
            }
        }),
        json!({
            "name": "skillpass_list_projects",
            "description": "List all ProjectPass projects including attached folders and tasks.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_create_project",
            "description": "Create a new ProjectPass project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "client_name": { "type": "string" },
                    "priority": { "type": "string", "enum": ["low", "medium", "high", "urgent"] }
                },
                "required": ["name"]
            }
        }),
        json!({
            "name": "skillpass_add_project_folder",
            "description": "Attach a local or external drive folder to a ProjectPass project so it appears in EditPass.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string" },
                    "label": { "type": "string" },
                    "uri": { "type": "string" },
                    "kind": { "type": "string" }
                },
                "required": ["project_id", "label", "uri"]
            }
        }),
        json!({
            "name": "skillpass_list_tasks",
            "description": "List tasks in a ProjectPass project.",
            "inputSchema": {
                "type": "object",
                "properties": { "project_id": { "type": "string" } },
                "required": ["project_id"]
            }
        }),
        json!({
            "name": "skillpass_create_task",
            "description": "Create a new task inside a ProjectPass project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "priority": { "type": "string" },
                    "assignee": { "type": "string" },
                    "due_date": { "type": "string" },
                    "folder_uri": { "type": "string" }
                },
                "required": ["project_id", "title"]
            }
        }),
        json!({
            "name": "skillpass_update_task",
            "description": "Update task status, assignee, priority, title, or description in ProjectPass.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id": { "type": "string" },
                    "task_id": { "type": "string" },
                    "status": { "type": "string", "enum": ["todo", "in_progress", "review", "done"] },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "priority": { "type": "string" },
                    "assignee": { "type": "string" }
                },
                "required": ["project_id", "task_id"]
            }
        }),
        json!({
            "name": "skillpass_assign_task_to_agent",
            "description": "Dispatch a ProjectPass task/prompt to an AgentPass agent (Ollama/MLX/CLI/MCP) and log it in TalkPass.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agent_id": { "type": "string" },
                    "project_id": { "type": "string" },
                    "task_id": { "type": "string" },
                    "prompt": { "type": "string" },
                    "execute_live": { "type": "boolean" }
                },
                "required": ["agent_id", "project_id", "prompt"]
            }
        }),
        json!({
            "name": "skillpass_ingest_agent_tasks",
            "description": "Parse and ingest proposed tasks from an AgentPass session into ProjectPass and log in TalkPass.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session_id": { "type": "string" },
                    "raw_text": { "type": "string" }
                },
                "required": ["session_id"]
            }
        }),
        json!({
            "name": "skillpass_list_talk_channels",
            "description": "List all TalkPass channels.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_get_talk_messages",
            "description": "Fetch messages in a TalkPass channel.",
            "inputSchema": {
                "type": "object",
                "properties": { "channel_id": { "type": "string" } },
                "required": ["channel_id"]
            }
        }),
        json!({
            "name": "skillpass_post_talk_message",
            "description": "Post a message into a TalkPass channel.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "channel_id": { "type": "string" },
                    "sender": { "type": "string" },
                    "body": { "type": "string" }
                },
                "required": ["channel_id", "body"]
            }
        }),
        json!({
            "name": "skillpass_list_contacts",
            "description": "List ContactsPass entries.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_list_drives",
            "description": "List known internal & external DrivePass volumes.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_list_agents",
            "description": "List registered AgentPass CLI agents, local Ollama/MLX models, and MCP clients.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_space_sync_status",
            "description": "Show current single-source SkillPass.space cloud sync status and endpoint.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "skillpass_brain_search",
            "description": "Search the Corporate Vault Brain (anonymized Markdown index) with strict RolePass/AgentPass scope filtering.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "role_id": { "type": "string" },
                    "source_kind": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "skillpass_brain_read",
            "description": "Read a single anonymized Markdown document from BrainPass Vault Brain (never leaks raw secrets).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "doc_id": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "role_id": { "type": "string" }
                },
                "required": ["doc_id"]
            }
        }),
        json!({
            "name": "skillpass_mdpass_convert",
            "description": "Convert PDF, DOCX, XLSX/XLS/ODS, PPTX, ODT, EPUB, EML/MSG, HTML, RSS, IPYNB, RTF, CSV, images (EXIF/OCR), audio, or ZIP archives into clean Markdown via pure-Rust MDPass, with optional AnonimPass PII redaction.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "uri_or_path": { "type": "string", "description": "Local file path, file:///local:// URI, data: URI, or http(s) URL (when allow_network=true)." },
                    "enable_ocr": { "type": "boolean" },
                    "anonymize": { "type": "boolean", "description": "When true, redacts PII and secrets locally via AnonimPass before returning Markdown." },
                    "allow_network": { "type": "boolean" }
                },
                "required": ["uri_or_path"]
            }
        }),
        json!({
            "name": "skillpass_claim_task",
            "description": "Claim a ProjectPass task for execution, create/update its harness thread, and post the plan to the dedicated TalkPass task thread.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "project_id": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "plan_summary": { "type": "string" },
                    "estimated_steps": { "type": "integer" }
                },
                "required": ["task_id", "plan_summary"]
            }
        }),
        json!({
            "name": "skillpass_report_progress",
            "description": "Report live step progress for a claimed ProjectPass task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "step_index": { "type": "integer" },
                    "step_total": { "type": "integer" },
                    "status_text": { "type": "string" },
                    "touched_files": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["task_id", "step_index", "step_total", "status_text"]
            }
        }),
        json!({
            "name": "skillpass_escalate_question",
            "description": "MCP elicitation-style escalation to the deterministic RACI/GovPass/OrganigramPass human owner. Pauses execution when blocking=true and posts an Interactive Decision Card to ProjectPass and TalkPass.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "project_id": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "category": {
                        "type": "string",
                        "enum": [
                            "REQUIREMENT_AMBIGUITY",
                            "UX_PRODUCT_CHOICE",
                            "ARCHITECTURE_OR_DEPENDENCY",
                            "VERIFICATION_FAILED_3STRIKE",
                            "HIGH_RISK_ACTION_APPROVAL",
                            "PRIVACY_LEGAL_COMPLIANCE",
                            "BUDGET_QUOTA_OR_RUNTIME"
                        ]
                    },
                    "severity": { "type": "string", "enum": ["low", "normal", "high", "critical"] },
                    "question_title": { "type": "string" },
                    "context_summary": { "type": "string" },
                    "options": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "label": { "type": "string" },
                                "description": { "type": "string" },
                                "recommended": { "type": "boolean" }
                            },
                            "required": ["id", "label"]
                        }
                    },
                    "requested_schema": { "type": "string" },
                    "diff_preview_ref": { "type": "string" },
                    "blocking": { "type": "boolean" }
                },
                "required": ["task_id", "category", "question_title"]
            }
        }),
        json!({
            "name": "skillpass_complete_task",
            "description": "Submit evidence of completion for a ProjectPass task, record verification receipts, and move the card to review.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "project_id": { "type": "string" },
                    "summary": { "type": "string" },
                    "deliverables": { "type": "array", "items": { "type": "string" } },
                    "verification_commands_run": { "type": "array", "items": { "type": "string" } },
                    "commit_sha": { "type": "string" }
                },
                "required": ["task_id", "summary"]
            }
        }),
        json!({
            "name": "signpass_list_templates",
            "description": "List available SignPass dynamic variable contract templates.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "signpass_list_envelopes",
            "description": "List SignPass e-signature envelopes with status and signer summary.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "signpass_get_envelope",
            "description": "Inspect a single SignPass envelope, signers, fields, and audit report.",
            "inputSchema": {
                "type": "object",
                "properties": { "envelope_id": { "type": "string" } },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_create_draft_envelope",
            "description": "Create a SignPass DRAFT envelope for human review (cannot send or sign).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "template_id": { "type": "string" },
                    "project_id": { "type": "string" },
                    "body_text": { "type": "string" }
                },
                "required": ["title"]
            }
        }),
        json!({
            "name": "signpass_detect_and_place_fields",
            "description": "Place normalized signature/text fields on a SignPass draft envelope.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "signer_id": { "type": "string" },
                    "page_index": { "type": "integer" }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_prefill_fields",
            "description": "Prefill template variables on a SignPass draft envelope.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "vars": { "type": "object" }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_prepare_review_summary",
            "description": "Write Prepared-for-Me summary points on a draft and move it to ready_for_review.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "summary_points": { "type": "array", "items": { "type": "string" } },
                    "risk_flags": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_send_envelope",
            "description": "Send a prepared SignPass envelope for signature. STRICTLY requires approved human HITL approval in AgentPass -> Governance.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "agent_name": { "type": "string" }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_remind_signers",
            "description": "Send reminder notifications for a SignPass envelope. STRICTLY requires human HITL approval.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "agent_id": { "type": "string" }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "signpass_void_envelope",
            "description": "Void a SignPass envelope. STRICTLY requires human HITL approval.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "envelope_id": { "type": "string" },
                    "agent_id": { "type": "string" }
                },
                "required": ["envelope_id"]
            }
        }),
        json!({
            "name": "recordpass_search_scratchpad_notes",
            "description": "Search local RecordPass scratchpad notes directly from SQLCipher (zero network).",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" } }
            }
        }),
        json!({
            "name": "recordpass_get_scratchpad_note",
            "description": "Get a single RecordPass scratchpad note by ID.",
            "inputSchema": {
                "type": "object",
                "properties": { "note_id": { "type": "string" } },
                "required": ["note_id"]
            }
        }),
        json!({
            "name": "recordpass_create_scratchpad_note",
            "description": "Create a new RecordPass scratchpad note locally.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "pinned": { "type": "boolean" }
                },
                "required": ["content"]
            }
        }),
        json!({
            "name": "recordpass_update_scratchpad_note",
            "description": "Update an existing RecordPass scratchpad note (automatically creates a version snapshot).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "note_id": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "pinned": { "type": "boolean" },
                    "finalized": { "type": "boolean" }
                },
                "required": ["note_id"]
            }
        }),
        json!({
            "name": "recordpass_search_meetings",
            "description": "Search local RecordPass meetings and transcripts directly from SQLCipher.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" } }
            }
        }),
        json!({
            "name": "recordpass_get_meeting",
            "description": "Get a RecordPass meeting including notes, summary, action items, and transcripts.",
            "inputSchema": {
                "type": "object",
                "properties": { "meeting_id": { "type": "string" } },
                "required": ["meeting_id"]
            }
        }),
        json!({
            "name": "recordpass_search_history",
            "description": "Search RecordPass dictation history entries.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "recordpass_list_dictionary",
            "description": "List local RecordPass custom dictionary phrases and voice snippets.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" } }
            }
        }),
    ]
}

fn rpc_ok(id: Option<Value>, result: Value) -> Option<Value> {
    Some(json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "result": result
    }))
}

fn rpc_err(id: Option<Value>, code: i64, message: impl std::fmt::Display) -> Option<Value> {
    Some(json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": {
            "code": code,
            "message": message.to_string()
        }
    }))
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args.get(key)
        .and_then(|v| v.as_str())
        .with_context(|| format!("Missing required string parameter '{key}'"))
}

fn arg_opt_str(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn resolve_local_target_path(uri: &str) -> Result<std::path::PathBuf> {
    let parsed = filepass_core::VfsUri::parse(uri)
        .with_context(|| format!("Invalid VFS URI for MCP access: '{uri}'"))?;
    if let Some(p) = parsed.as_local_path() {
        return Ok(p);
    }
    if let Ok((arch_path, _)) = parsed.parse_archive_parts() {
        return Ok(arch_path);
    }
    anyhow::bail!("MCP file sandbox only permits local:// paths (got '{uri}')")
}

fn is_sensitive_blocked_path(path: &std::path::Path) -> bool {
    let lower_full = path.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
    for seg in [
        "/.ssh/",
        "/.gnupg/",
        "/.aws/",
        "/library/keychains/",
        "/vault-containers/",
        "/device.key",
        "/master.key",
        "/ui_token",
        "/catalog.db",
        "/catalog.db-wal",
        "/catalog.db-shm",
        "/catalog_db.key",
        "/catalog_db.key.tmp",
        "/connect_seal.key",
    ] {
        if lower_full.contains(seg) || lower_full.ends_with(seg.trim_end_matches('/')) {
            return true;
        }
    }
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let lower_name = name.to_ascii_lowercase();
        if lower_name.ends_with(".spvault")
            || matches!(
                lower_name.as_str(),
                "device.key"
                    | "master.key"
                    | "ui_token"
                    | "catalog.db"
                    | "catalog.db-wal"
                    | "catalog.db-shm"
                    | "catalog_db.key"
                    | "catalog_db.key.tmp"
                    | "connect_seal.key"
            )
        {
            return true;
        }
    }
    false
}

fn canonicalize_target_for_access(path: &std::path::Path, write: bool) -> Result<std::path::PathBuf> {
    if path.exists() {
        return std::fs::canonicalize(path)
            .with_context(|| format!("Failed to resolve path '{}'", path.display()));
    }
    if write
        && let Some(parent) = path.parent()
        && let Some(file_name) = path.file_name()
    {
        if parent
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            anyhow::bail!("Parent-dir ('..') traversal is not allowed in MCP write path");
        }
        let canon_parent = std::fs::canonicalize(parent).with_context(|| {
            format!("Parent directory '{}' must exist for MCP write", parent.display())
        })?;
        return Ok(canon_parent.join(file_name));
    }
    anyhow::bail!("Target path '{}' does not exist", path.display())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentScopePolicyDto {
    pub agent_id: String,
    pub agent_name: String,
    #[serde(default)]
    pub allowed_roots: Vec<String>,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default = "default_true_gov")]
    pub require_human_approval: bool,
    #[serde(default = "default_true_gov")]
    pub pii_redaction_enforced: bool,
    #[serde(default = "default_hook_profile")]
    pub hook_profile: String,
    #[serde(default = "default_context_profile")]
    pub context_profile: String,
    #[serde(default = "default_max_context_skills")]
    pub max_context_skills: u32,
    #[serde(default)]
    pub role_id: String,
    #[serde(default)]
    pub updated_at_ms: u64,
}

fn default_true_gov() -> bool {
    true
}

fn default_hook_profile() -> String {
    "standard".to_string()
}

fn default_context_profile() -> String {
    "lean".to_string()
}

fn default_max_context_skills() -> u32 {
    8
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentApprovalRequestDto {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub tool: String,
    pub target_uri: String,
    #[serde(default)]
    pub summary: String,
    pub status: String, // "pending" | "approved" | "rejected"
    pub created_at_ms: u64,
    #[serde(default)]
    pub decided_at_ms: Option<u64>,
    #[serde(default)]
    pub decided_by: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AgentGovernanceFile {
    #[serde(default)]
    pub policies: Vec<AgentScopePolicyDto>,
    #[serde(default)]
    pub approvals: Vec<AgentApprovalRequestDto>,
}

fn governance_path(base_dir: &Path) -> PathBuf {
    base_dir.join("agent-governance.json")
}

pub fn load_agent_governance(base_dir: &Path) -> AgentGovernanceFile {
    let path = governance_path(base_dir);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return AgentGovernanceFile::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_agent_governance(base_dir: &Path, data: &AgentGovernanceFile) -> Result<()> {
    let path = governance_path(base_dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(data)?;
    std::fs::write(&tmp, json.as_bytes())?;
    std::fs::rename(&tmp, &path)?;
    Ok(())
}

async fn collect_base_sandbox_roots(state: &AppState) -> Vec<PathBuf> {
    let mut allowed_roots: Vec<PathBuf> = Vec::new();
    if let Ok(dash) = state.sync.dashboard().await
        && !dash.sync_dir.trim().is_empty()
    {
        allowed_roots.push(PathBuf::from(dash.sync_dir));
    } else if let Ok(default_dir) = filepass_sync::config::default_sync_dir()
        && default_dir.is_dir()
    {
        allowed_roots.push(default_dir);
    }

    let vault = state.vault.clone();
    if let Ok(Ok(list)) = tokio::task::spawn_blocking(move || vault.list_projects()).await {
        for proj in list {
            for folder in proj.folders {
                if let Ok(p) = resolve_local_target_path(&folder.uri) {
                    allowed_roots.push(p);
                }
            }
        }
    }

    if let Ok(extra) = std::env::var("SKILLPASS_MCP_ALLOWED_ROOTS") {
        for p in std::env::split_paths(&extra) {
            if !p.as_os_str().is_empty() {
                allowed_roots.push(p);
            }
        }
    }
    allowed_roots
}

pub async fn validate_mcp_file_access(
    state: &AppState,
    tool: &str,
    uri: &str,
    write: bool,
    agent_id: Option<&str>,
) -> Result<()> {
    let target_raw = resolve_local_target_path(uri)?;
    let target_canon = canonicalize_target_for_access(&target_raw, write)?;

    if is_sensitive_blocked_path(&target_canon) {
        tracing::warn!(
            target: "mcp_audit",
            tool = tool,
            uri = uri,
            allowed = false,
            reason = "sensitive_path_blocked"
        );
        crate::record_audit_event(
            state,
            "mcp_access_denied",
            uri,
            json!({ "tool": tool, "reason": "sensitive_path_blocked", "agent_id": agent_id }),
        )
        .await;
        anyhow::bail!(
            "MCP access denied for sensitive credential/vault path: {}",
            target_canon.display()
        );
    }

    let base_dir = updater_base_dir(state);
    let mut gov = load_agent_governance(&base_dir);
    let policy_opt = agent_id.and_then(|aid| {
        let clean = aid.trim();
        if clean.is_empty() {
            None
        } else {
            gov.policies
                .iter()
                .find(|p| p.agent_id == clean || p.agent_name.eq_ignore_ascii_case(clean))
                .cloned()
        }
    });

    if let Some(ref pol) = policy_opt
        && write
        && !pol.allow_write
    {
        crate::record_audit_event(
            state,
            "mcp_access_denied",
            uri,
            json!({ "tool": tool, "reason": "policy_read_only", "agent_id": pol.agent_id }),
        )
        .await;
        anyhow::bail!(
            "Agent '{}' csak olvasási jogosultsággal rendelkezik (allow_write = false).",
            pol.agent_name
        );
    }

    let allowed_roots: Vec<PathBuf> = if let Some(ref pol) = policy_opt
        && !pol.allowed_roots.is_empty()
    {
        pol.allowed_roots
            .iter()
            .filter_map(|r| resolve_local_target_path(r).ok().or_else(|| Some(PathBuf::from(r))))
            .collect()
    } else {
        collect_base_sandbox_roots(state).await
    };

    let mut matched = false;
    for root in allowed_roots {
        if let Ok(canon_root) = std::fs::canonicalize(&root)
            && target_canon.starts_with(&canon_root)
        {
            matched = true;
            break;
        }
    }

    if !matched {
        tracing::warn!(
            target: "mcp_audit",
            tool = tool,
            uri = uri,
            allowed = false,
            reason = "outside_allowed_roots"
        );
        crate::record_audit_event(
            state,
            "mcp_access_denied",
            uri,
            json!({ "tool": tool, "reason": "outside_allowed_roots", "agent_id": agent_id }),
        )
        .await;
        anyhow::bail!(
            "MCP access denied: '{}' is outside permitted project/agent folders and sync_dir.",
            target_canon.display()
        );
    }

    if let Some(ref pol) = policy_opt
        && write
        && pol.require_human_approval
    {
        let canon_uri = format!("local://{}", target_canon.display());
        let approved = gov.approvals.iter().any(|a| {
            a.status == "approved"
                && (a.agent_id == pol.agent_id || a.agent_name == pol.agent_name)
                && (a.target_uri == uri || a.target_uri == canon_uri)
        });
        if !approved {
            let already_pending = gov.approvals.iter().any(|a| {
                a.status == "pending"
                    && a.agent_id == pol.agent_id
                    && (a.target_uri == uri || a.target_uri == canon_uri)
            });
            if !already_pending {
                let req_item = AgentApprovalRequestDto {
                    id: format!("apv_{}", crate::generate_session_token()),
                    agent_id: pol.agent_id.clone(),
                    agent_name: pol.agent_name.clone(),
                    tool: tool.to_string(),
                    target_uri: canon_uri.clone(),
                    summary: format!("MCP írási kérelem: {tool} -> {}", target_canon.display()),
                    status: "pending".to_string(),
                    created_at_ms: now_unix_ms(),
                    decided_at_ms: None,
                    decided_by: String::new(),
                };
                gov.approvals.insert(0, req_item);
                let _ = save_agent_governance(&base_dir, &gov);
            }
            crate::record_audit_event(
                state,
                "agent_approval_requested",
                uri,
                json!({ "tool": tool, "agent_id": pol.agent_id }),
            )
            .await;
            anyhow::bail!(
                "Human approval required in AgentPass -> Governance before '{}' can write to '{}'.",
                pol.agent_name,
                uri
            );
        }
    }

    tracing::info!(
        target: "mcp_audit",
        tool = tool,
        uri = uri,
        allowed = true
    );
    Ok(())
}

async fn execute_tool(
    state: &AppState,
    name: &str,
    args: &Value,
    scoped: Option<&filepass_vault::harness::ScopedMcpTokenRecord>,
) -> Result<Value> {
    let vault = state.vault.clone();
    if let Some(sc) = scoped {
        if let Some(tid) = args.get("task_id").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
            if tid.trim() != sc.task_id {
                anyhow::bail!("Scoped MCP token is bound to task '{}', denied for '{}'", sc.task_id, tid);
            }
        }
        if let Some(pid) = args.get("project_id").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
            if pid.trim() != sc.project_id {
                anyhow::bail!("Scoped MCP token is bound to project '{}', denied for '{}'", sc.project_id, pid);
            }
        }
    }
    let agent_id_opt = args
        .get("agent_id")
        .and_then(|v| v.as_str())
        .or_else(|| scoped.map(|s| s.agent_id.as_str()));
    let base_dir = updater_base_dir(state);
    let hook_profile = {
        let gov = load_agent_governance(&base_dir);
        agent_id_opt
            .and_then(|aid| gov.policies.iter().find(|p| p.agent_id == aid))
            .map(|p| p.hook_profile.clone())
            .unwrap_or_else(|| "standard".to_string())
    };
    let args_str = serde_json::to_string(args).unwrap_or_default();
    let risk = crate::ecc_shield::assess_tool_risk(name, &args_str, &hook_profile);
    let _ = crate::ecc_shield::record_risk_event(
        &base_dir,
        agent_id_opt.unwrap_or("mcp-client"),
        &risk,
        &args_str,
    );
    if risk.suggested_action == "block" {
        crate::record_audit_event(
            state,
            "agent_tool_risk_blocked",
            name,
            json!({
                "agent_id": agent_id_opt.unwrap_or("mcp-client"),
                "hook_profile": risk.hook_profile,
                "score": risk.score,
                "reasons": risk.reasons,
            }),
        )
        .await;
        anyhow::bail!(
            "Blocked by AgentShield risk gate (profile={}, score={:.2}): {}",
            risk.hook_profile,
            risk.score,
            risk.reasons.join(", ")
        );
    }
    match name {
        "skillpass_list_files" => {
            let uri = arg_str(args, "uri")?;
            validate_mcp_file_access(state, name, uri, false, agent_id_opt).await?;
            let show_hidden = args
                .get("show_hidden")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let res = VfsRouter::list_dir(uri, show_hidden).await?;
            Ok(serde_json::to_value(res)?)
        }
        "skillpass_read_file" => {
            let uri = arg_str(args, "uri")?;
            validate_mcp_file_access(state, name, uri, false, agent_id_opt).await?;
            let (raw, _mime) = VfsRouter::read_raw_bytes(uri, Some(2 * 1024 * 1024)).await?;
            let text = String::from_utf8_lossy(&raw).to_string();
            Ok(json!({ "uri": uri, "content": text }))
        }
        "skillpass_write_file" => {
            let uri = arg_str(args, "uri")?;
            let content = arg_str(args, "content")?;
            validate_mcp_file_access(state, name, uri, true, agent_id_opt).await?;
            VfsRouter::write_text(uri, content.to_string()).await?;
            Ok(json!({ "ok": true, "uri": uri, "bytes": content.len() }))
        }
        "skillpass_list_projects" => {
            let items = tokio::task::spawn_blocking(move || vault.list_projects()).await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_create_project" => {
            let pname = arg_str(args, "name")?.to_string();
            let desc = arg_opt_str(args, "description");
            let client_name = arg_opt_str(args, "client_name");
            let priority = args
                .get("priority")
                .and_then(|v| v.as_str())
                .unwrap_or("medium")
                .to_string();
            let created = tokio::task::spawn_blocking(move || {
                vault.create_project(CreateProjectReq {
                    name: pname,
                    description: desc,
                    status: "active".into(),
                    color: "#2563eb".into(),
                    tags: Vec::new(),
                    owner_email: String::new(),
                    client_name,
                    owner_name: String::new(),
                    start_date: String::new(),
                    due_date: String::new(),
                    budget: String::new(),
                    priority,
                    repository_url: String::new(),
                    members: Vec::new(),
                    ..Default::default()
                })
            })
            .await??;
            Ok(serde_json::to_value(created)?)
        }
        "skillpass_add_project_folder" => {
            let project_id = arg_str(args, "project_id")?.to_string();
            let label = arg_str(args, "label")?.to_string();
            let uri = arg_str(args, "uri")?.to_string();
            let kind = args
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("local")
                .to_string();
            let folder = tokio::task::spawn_blocking(move || {
                vault.add_project_folder(
                    &project_id,
                    AddProjectFolderReq {
                        label,
                        uri,
                        kind,
                        drive_id: String::new(),
                        machine_name: String::new(),
                    },
                )
            })
            .await??;
            Ok(serde_json::to_value(folder)?)
        }
        "skillpass_list_tasks" => {
            let project_id = arg_str(args, "project_id")?.to_string();
            let items = tokio::task::spawn_blocking(move || vault.list_projects()).await??;
            let proj = items
                .into_iter()
                .find(|p| p.id == project_id)
                .with_context(|| format!("Project {project_id} not found"))?;
            Ok(serde_json::to_value(proj.tasks)?)
        }
        "skillpass_create_task" => {
            let project_id = arg_str(args, "project_id")?.to_string();
            let title = arg_str(args, "title")?.to_string();
            let description = arg_opt_str(args, "description");
            let priority = args
                .get("priority")
                .and_then(|v| v.as_str())
                .unwrap_or("medium")
                .to_string();
            let assignee = arg_opt_str(args, "assignee");
            let due_date = arg_opt_str(args, "due_date");
            let folder_uri = arg_opt_str(args, "folder_uri");
            let task = tokio::task::spawn_blocking(move || {
                vault.create_project_task(
                    &project_id,
                    CreateProjectTaskReq {
                        title,
                        description,
                        status: "todo".into(),
                        priority,
                        assignee,
                        due_date,
                        folder_uri,
                        checklist: Vec::new(),
                        attachments: Vec::new(),
                        source_ref: "mcp".into(),
                        ..Default::default()
                    },
                )
            })
            .await??;
            Ok(serde_json::to_value(task)?)
        }
        "skillpass_update_task" => {
            let project_id = arg_str(args, "project_id")?.to_string();
            let task_id = arg_str(args, "task_id")?.to_string();
            let req = UpdateProjectTaskReq {
                title: args.get("title").and_then(|v| v.as_str()).map(str::to_string),
                description: args
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                status: args.get("status").and_then(|v| v.as_str()).map(str::to_string),
                priority: args
                    .get("priority")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                assignee: args
                    .get("assignee")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                due_date: args
                    .get("due_date")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                folder_uri: None,
                checklist: None,
                attachments: None,
                source_ref: None,
                ..Default::default()
            };
            let upd = tokio::task::spawn_blocking(move || {
                vault.update_project_task(&project_id, &task_id, req)
            })
            .await??;
            Ok(serde_json::to_value(upd)?)
        }
        "skillpass_assign_task_to_agent" => {
            let req = DispatchAgentReq {
                agent_id: arg_str(args, "agent_id")?.to_string(),
                project_id: arg_str(args, "project_id")?.to_string(),
                task_id: arg_opt_str(args, "task_id"),
                talk_channel_id: String::new(),
                title: arg_opt_str(args, "title"),
                prompt: arg_str(args, "prompt")?.to_string(),
                execute_live: args
                    .get("execute_live")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true),
            };
            let res = dispatch_agent_session_core(state, req).await?;
            Ok(serde_json::to_value(res)?)
        }
        "skillpass_ingest_agent_tasks" => {
            let session_id = arg_str(args, "session_id")?.to_string();
            let raw_text = arg_opt_str(args, "raw_text");
            let res = ingest_agent_tasks_core(
                state,
                session_id,
                IngestAgentTasksReq {
                    tasks: Vec::new(),
                    raw_text,
                },
            )
            .await?;
            Ok(serde_json::to_value(res)?)
        }
        "skillpass_list_talk_channels" => {
            let items = tokio::task::spawn_blocking(move || vault.list_talk_channels()).await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_get_talk_messages" => {
            let ch_id = arg_str(args, "channel_id")?.to_string();
            let items =
                tokio::task::spawn_blocking(move || vault.list_talk_messages(&ch_id)).await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_post_talk_message" => {
            let ch_id = arg_str(args, "channel_id")?.to_string();
            let sender = args
                .get("sender")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("MCP Agent")
                .to_string();
            let model_name = args
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let body = arg_str(args, "body")?.to_string();
            let local_id = crate::talk_mesh::resolve_local_identity(state).await;
            let mut req = CreateTalkMessageReq {
                sender,
                kind: "agent_response".into(),
                body,
                translated_body: String::new(),
                lang: "hu".into(),
                attachment_uri: String::new(),
                attachment_name: String::new(),
                sender_type: "agent".into(),
                sender_agent_provider: "mcp".into(),
                sender_agent_model: model_name,
                ..Default::default()
            };
            crate::talk_mesh::stamp_outgoing_message_req(&mut req, &local_id);
            let msg = tokio::task::spawn_blocking(move || vault.add_talk_message(&ch_id, req))
                .await??;
            let sent = crate::talk_mesh::broadcast_talk_message(state.clone(), msg).await;
            Ok(serde_json::to_value(sent)?)
        }
        "skillpass_list_contacts" => {
            let items = tokio::task::spawn_blocking(move || vault.list_contacts()).await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_list_drives" => {
            let items =
                tokio::task::spawn_blocking(move || vault.list_drives("mcp-client", "", ""))
                    .await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_list_agents" => {
            let items = tokio::task::spawn_blocking(move || vault.list_agents()).await??;
            Ok(serde_json::to_value(items)?)
        }
        "skillpass_space_sync_status" => {
            let cfg = load_enriched_profile(state).await?;
            Ok(json!({
                "cloud_endpoint_url": cfg.cloud_endpoint_url,
                "cloud_sync_enabled": cfg.sync_mask.cloud_sync_enabled,
                "sync_mask": cfg.sync_mask,
                "updated_at_ms": cfg.updated_at_ms,
                "account_sub": cfg.account_sub,
            }))
        }
        "skillpass_brain_search" => {
            let q = arg_opt_str(&args, "query");
            let agent_id = arg_opt_str(&args, "agent_id");
            let role_id = arg_opt_str(&args, "role_id");
            let source_kind = arg_opt_str(&args, "source_kind");
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(25) as usize;
            let vault_c = vault.clone();
            let docs = tokio::task::spawn_blocking(move || {
                vault_c.search_brain_docs(
                    Some(&q),
                    Some(&source_kind),
                    None,
                    Some(&agent_id),
                    Some(&role_id),
                    limit,
                )
            })
            .await??;
            crate::record_audit_event(
                state,
                "mcp_brain_access",
                "brain_search",
                json!({ "hits": docs.len(), "how": "MCP" }),
            )
            .await;
            Ok(serde_json::to_value(docs)?)
        }
        "skillpass_brain_read" => {
            let doc_id = arg_str(&args, "doc_id")?.to_string();
            let agent_id = arg_opt_str(&args, "agent_id");
            let role_id = arg_opt_str(&args, "role_id");
            let vault_c = vault.clone();
            let did = doc_id.clone();
            let docs = tokio::task::spawn_blocking(move || {
                vault_c.search_brain_docs(
                    None,
                    None,
                    None,
                    Some(&agent_id),
                    Some(&role_id),
                    400,
                )
            })
            .await??;
            let found = docs.into_iter().find(|d| d.id == did);
            let Some(doc) = found else {
                anyhow::bail!("A kért BrainPass dokumentum nem létezik vagy nincs jogosultsága ehhez az agenthez/szerepkörhöz.");
            };
            crate::record_audit_event(
                state,
                "mcp_brain_access",
                &doc_id,
                json!({ "title": doc.title, "how": "MCP Read" }),
            )
            .await;
            Ok(serde_json::to_value(doc)?)
        }
        "skillpass_claim_task" => {
            let task_id = arg_str(args, "task_id")?.to_string();
            let plan_summary = arg_str(args, "plan_summary")?.to_string();
            let estimated_steps = args
                .get("estimated_steps")
                .and_then(|v| v.as_i64())
                .unwrap_or(1)
                .max(1);
            let vault_c = vault.clone();
            let tid_c = task_id.clone();
            let task = tokio::task::spawn_blocking(move || vault_c.get_project_task(&tid_c))
                .await??
                .ok_or_else(|| anyhow::anyhow!("Task {task_id} not found"))?;
            let agent_id = scoped
                .map(|s| s.agent_id.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| args.get("agent_id").and_then(|v| v.as_str()).map(str::to_string))
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| {
                    if !task.executor_agent_id.is_empty() {
                        task.executor_agent_id.clone()
                    } else {
                        "mcp-agent".to_string()
                    }
                });
            let session_id = scoped
                .map(|s| s.session_id.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("sess_{}", crate::generate_session_token()));

            let v_up = vault.clone();
            let pid_u = task.project_id.clone();
            let tid_u = task.id.clone();
            let sid_u = session_id.clone();
            let aid_u = agent_id.clone();
            let plan_u = plan_summary.clone();
            let thread = tokio::task::spawn_blocking(move || -> Result<_> {
                let th = v_up.upsert_harness_thread(filepass_vault::harness::UpsertHarnessThreadReq {
                    id: Some(sid_u.clone()),
                    task_id: tid_u.clone(),
                    project_id: pid_u.clone(),
                    agent_id: aid_u.clone(),
                    driver_kind: "mcp".to_string(),
                    run_state: "running".to_string(),
                    step_index: 0,
                    step_total: estimated_steps,
                    status_text: Some(plan_u),
                    ..Default::default()
                })?;
                v_up.update_project_task(
                    &pid_u,
                    &tid_u,
                    filepass_vault::superapp::UpdateProjectTaskReq {
                        status: Some("in_progress".to_string()),
                        active_session_id: Some(sid_u),
                        ..Default::default()
                    },
                )?;
                Ok(th)
            })
            .await??;

            let _ = crate::harness_api::post_task_thread_message(
                state,
                &task.project_id,
                &task.id,
                &agent_id,
                "agent",
                "agent_dispatch",
                format!("Task claimed ({estimated_steps} steps): {plan_summary}"),
                &agent_id,
            )
            .await;
            crate::record_audit_event(
                state,
                "harness.task_claimed",
                &task.id,
                json!({
                    "project_id": task.project_id,
                    "agent_id": agent_id,
                    "session_id": thread.id,
                    "estimated_steps": estimated_steps,
                }),
            )
            .await;
            crate::harness_api::emit_harness_signal(
                state,
                "harness_progress",
                serde_json::to_value(&thread)?,
            );
            Ok(serde_json::to_value(thread)?)
        }
        "skillpass_report_progress" => {
            let task_id = arg_str(args, "task_id")?.to_string();
            let step_index = args.get("step_index").and_then(|v| v.as_i64()).unwrap_or(0);
            let step_total = args.get("step_total").and_then(|v| v.as_i64()).unwrap_or(1);
            let status_text = arg_str(args, "status_text")?.to_string();
            let v_p = vault.clone();
            let tid_p = task_id.clone();
            let st_p = status_text.clone();
            let updated = tokio::task::spawn_blocking(move || {
                v_p.update_harness_thread_progress(&tid_p, step_index, step_total, &st_p, Some("running"))
            })
            .await??;
            if let Some(ref th) = updated {
                crate::harness_api::emit_harness_signal(
                    state,
                    "harness_progress",
                    serde_json::to_value(th)?,
                );
            }
            Ok(json!({ "ok": updated.is_some(), "thread": updated }))
        }
        "skillpass_escalate_question" => {
            let task_id = arg_str(args, "task_id")?.to_string();
            let category = arg_str(args, "category")?.to_string();
            let question_title = arg_str(args, "question_title")?.to_string();
            let severity = arg_opt_str(args, "severity");
            let context_summary = arg_opt_str(args, "context_summary");
            let blocking = args.get("blocking").and_then(|v| v.as_bool()).unwrap_or(true);
            let requested_schema = args
                .get("requested_schema")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let diff_preview_ref = args
                .get("diff_preview_ref")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let options: Vec<filepass_vault::harness::EscalationOptionDto> = args
                .get("options")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();

            let v_t = vault.clone();
            let tid_t = task_id.clone();
            let task = tokio::task::spawn_blocking(move || v_t.get_project_task(&tid_t))
                .await??
                .ok_or_else(|| anyhow::anyhow!("Task {task_id} not found"))?;
            let project_id = args
                .get("project_id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string)
                .unwrap_or(task.project_id.clone());
            let agent_id = scoped
                .map(|s| s.agent_id.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| args.get("agent_id").and_then(|v| v.as_str()).map(str::to_string))
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(task.executor_agent_id.clone());
            let session_id = scoped
                .map(|s| s.session_id.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or(task.active_session_id.clone());

            let esc = crate::harness_api::create_and_broadcast_escalation(
                state,
                filepass_vault::harness::CreateEscalationReq {
                    project_id,
                    task_id: task.id,
                    session_id,
                    agent_id,
                    category,
                    severity: if severity.is_empty() { "normal".to_string() } else { severity },
                    question_title,
                    context_summary,
                    options,
                    requested_schema,
                    diff_preview_ref,
                    blocking,
                    ..Default::default()
                },
            )
            .await?;
            Ok(serde_json::to_value(esc)?)
        }
        "skillpass_complete_task" => {
            let task_id = arg_str(args, "task_id")?.to_string();
            let summary = arg_str(args, "summary")?.to_string();
            let commit_sha = arg_opt_str(args, "commit_sha");
            let deliverables: Vec<String> = args
                .get("deliverables")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            let commands: Vec<String> = args
                .get("verification_commands_run")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();

            let v_t = vault.clone();
            let tid_t = task_id.clone();
            let task = tokio::task::spawn_blocking(move || v_t.get_project_task(&tid_t))
                .await??
                .ok_or_else(|| anyhow::anyhow!("Task {task_id} not found"))?;
            let thread_id = scoped
                .map(|s| s.session_id.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| task.active_session_id.clone());

            let v_wt = vault.clone();
            let tid_wt = task.id.clone();
            let existing_wt = tokio::task::spawn_blocking(move || {
                v_wt.get_latest_harness_thread(&tid_wt)
                    .ok()
                    .flatten()
                    .and_then(|th| th.worktree_path.filter(|s| !s.trim().is_empty()).map(|p| (th.id, p)))
            })
            .await?;

            // M2 DoD Verifier: when an isolated worktree exists, verify deterministically with 3-Strike breaker!
            if let Some((wt_thread_id, wt_path_str)) = existing_wt {
                let wt_path = std::path::PathBuf::from(&wt_path_str);
                if wt_path.exists() {
                    let outcome = crate::harness_runners::dod_verifier::run_dod_and_handle_strikes(
                        state,
                        &task.project_id,
                        &task.id,
                        &wt_thread_id,
                        &wt_path,
                        crate::harness_runners::dod_verifier::DodProfile {
                            code_commands: commands.clone(),
                            required_files: deliverables.clone(),
                            require_all_checklist_done: false,
                            run_ecc_shield: true,
                            require_human_test_approval: false,
                        },
                    )
                    .await?;
                    return Ok(serde_json::to_value(outcome)?);
                }
            }

            let v_c = vault.clone();
            let pid_c = task.project_id.clone();
            let tid_c = task.id.clone();
            let th_c = thread_id.clone();
            let sum_c = summary.clone();
            let cmd_list = commands.clone();
            let deliv_list = deliverables.clone();
            let sha_c = commit_sha.clone();
            let receipts = tokio::task::spawn_blocking(move || -> Result<_> {
                let mut recs = Vec::new();
                for cmd in &cmd_list {
                    recs.push(v_c.record_task_verification(
                        filepass_vault::harness::RecordVerificationReq {
                            task_id: tid_c.clone(),
                            thread_id: th_c.clone(),
                            profile_kind: "code_verifier".to_string(),
                            command_or_rule: cmd.clone(),
                            exit_code: Some(0),
                            passed: true,
                            summary_text: "Reported by MCP agent".to_string(),
                            ..Default::default()
                        },
                    )?);
                }
                if !deliv_list.is_empty() {
                    recs.push(v_c.record_task_verification(
                        filepass_vault::harness::RecordVerificationReq {
                            task_id: tid_c.clone(),
                            thread_id: th_c.clone(),
                            profile_kind: "file_verifier".to_string(),
                            command_or_rule: deliv_list.join(", "),
                            exit_code: None,
                            passed: true,
                            summary_text: format!("{} deliverable(s)", deliv_list.len()),
                            ..Default::default()
                        },
                    )?);
                }
                if recs.is_empty() {
                    recs.push(v_c.record_task_verification(
                        filepass_vault::harness::RecordVerificationReq {
                            task_id: tid_c.clone(),
                            thread_id: th_c.clone(),
                            profile_kind: "checklist_verifier".to_string(),
                            command_or_rule: if sha_c.is_empty() {
                                "summary".to_string()
                            } else {
                                format!("commit:{sha_c}")
                            },
                            exit_code: None,
                            passed: true,
                            summary_text: sum_c.clone(),
                            ..Default::default()
                        },
                    )?);
                }
                v_c.update_harness_thread_progress(&tid_c, 1, 1, "in_review", Some("in_review"))?;
                v_c.update_project_task(
                    &pid_c,
                    &tid_c,
                    filepass_vault::superapp::UpdateProjectTaskReq {
                        status: Some("review".to_string()),
                        ..Default::default()
                    },
                )?;
                Ok(recs)
            })
            .await??;

            let _ = crate::harness_api::post_task_thread_message(
                state,
                &task.project_id,
                &task.id,
                if task.executor_agent_id.is_empty() {
                    "AI Agent"
                } else {
                    &task.executor_agent_id
                },
                "agent",
                "agent_response",
                format!(
                    "Completion Receipt (in_review): {summary}{}",
                    if commit_sha.is_empty() {
                        String::new()
                    } else {
                        format!(" · commit {commit_sha}")
                    }
                ),
                &task.executor_agent_id,
            )
            .await;
            crate::record_audit_event(
                state,
                "harness.task_completed_for_review",
                &task.id,
                json!({
                    "project_id": task.project_id,
                    "commit_sha": commit_sha,
                    "receipts": receipts.len(),
                    "eu_ai_act_art50": true,
                }),
            )
            .await;
            crate::harness_api::emit_harness_signal(
                state,
                "harness_completed",
                json!({ "project_id": task.project_id, "task_id": task.id, "summary": summary }),
            );
            Ok(json!({ "ok": true, "status": "review", "receipts": receipts }))
        }
        "signpass_list_templates" => {
            let store = crate::sign_pass::load_signpass_store(state);
            Ok(serde_json::to_value(store.templates)?)
        }
        "signpass_list_envelopes" => {
            let store = crate::sign_pass::load_signpass_store(state);
            Ok(serde_json::to_value(store.envelopes)?)
        }
        "signpass_get_envelope" => {
            let eid = arg_str(args, "envelope_id")?;
            let store = crate::sign_pass::load_signpass_store(state);
            let env = store
                .envelopes
                .into_iter()
                .find(|e| e.id == eid)
                .with_context(|| format!("SignPass envelope not found: {eid}"))?;
            Ok(serde_json::to_value(env)?)
        }
        "signpass_create_draft_envelope" => {
            let title = arg_str(args, "title")?.trim().to_string();
            let template_id = arg_opt_str(args, "template_id");
            let project_id = arg_opt_str(args, "project_id");
            let body_text = arg_opt_str(args, "body_text");
            let mut store = crate::sign_pass::load_signpass_store(state);
            let eid = format!("env_{}", crate::generate_session_token());
            let now = now_unix_ms();
            let pdf_bytes = filepass_sign::build_minimal_pdf(&title, &body_text.lines().map(str::to_string).collect::<Vec<_>>());
            let arch_dir = updater_base_dir(state).join("SignPassSync").join("SignPass").join(&eid);
            let _ = std::fs::create_dir_all(&arch_dir);
            let pdf_path = arch_dir.join("source.pdf");
            let _ = std::fs::write(&pdf_path, &pdf_bytes);
            let sha = {
                use sha2::Digest;
                hex::encode(sha2::Sha256::digest(&pdf_bytes))
            };
            let env = filepass_sign::EnvelopeDto {
                id: eid.clone(),
                title,
                description: "MCP Agent által létrehozott piszkozat (áttekintésre vár).".to_string(),
                status: filepass_sign::EnvelopeStatus::Draft,
                provider_id: "prov_skillpass_digital_id".to_string(),
                provider_kind: filepass_sign::ProviderKind::SkillpassDigitalId,
                requested_level: filepass_sign::SignatureLevel::Ades,
                doc_mdp_mode: filepass_sign::DocMdpMode::LockOnFinal,
                auth_policy: filepass_sign::AuthPolicy::SkillpassPreferred,
                sequential_order: true,
                retention_days: 30,
                archive_years: 5,
                source_file_name: format!("{eid}.pdf"),
                source_sha256: sha,
                signed_sha256: String::new(),
                local_pdf_path: pdf_path.display().to_string(),
                local_signed_pdf_path: String::new(),
                local_audit_pdf_path: String::new(),
                remote_s3_key: String::new(),
                project_id,
                project_task_id: String::new(),
                template_id,
                template_vars: Default::default(),
                signers: Vec::new(),
                fields: Vec::new(),
                review_summary: None,
                sanitize_report: None,
                external_agreement_id: String::new(),
                created_by: arg_opt_str(args, "agent_id"),
                created_at_ms: now,
                updated_at_ms: now,
                expires_at_ms: None,
                completed_at_ms: None,
                last_reminded_at_ms: None,
                reminder_count: 0,
            };
            store.envelopes.insert(0, env.clone());
            crate::sign_pass::save_signpass_store(state, &store)?;
            Ok(serde_json::to_value(env)?)
        }
        "signpass_detect_and_place_fields" => {
            let eid = arg_str(args, "envelope_id")?;
            let signer_id = args.get("signer_id").and_then(|v| v.as_str()).unwrap_or("sgn_1").to_string();
            let page_index = args.get("page_index").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let mut store = crate::sign_pass::load_signpass_store(state);
            let env = store
                .envelopes
                .iter_mut()
                .find(|e| e.id == eid)
                .with_context(|| format!("Envelope not found: {eid}"))?;
            env.fields.push(filepass_sign::SignFieldRecord {
                id: format!("fld_{}", crate::generate_session_token()),
                signer_id,
                field_type: filepass_sign::FieldType::Signature,
                page_index,
                x_norm: 0.62,
                y_norm: 0.80,
                w_norm: 0.28,
                h_norm: 0.08,
                label: "Aláírás".to_string(),
                required: true,
                value: String::new(),
                regex_pattern: String::new(),
                options: Vec::new(),
                variable_key: String::new(),
                locked_by_sign: true,
            });
            let updated = env.clone();
            crate::sign_pass::save_signpass_store(state, &store)?;
            Ok(serde_json::to_value(updated)?)
        }
        "signpass_prefill_fields" => {
            let eid = arg_str(args, "envelope_id")?;
            let mut store = crate::sign_pass::load_signpass_store(state);
            let env = store
                .envelopes
                .iter_mut()
                .find(|e| e.id == eid)
                .with_context(|| format!("Envelope not found: {eid}"))?;
            if let Some(vars) = args.get("vars").and_then(|v| v.as_object()) {
                for (k, v) in vars {
                    if let Some(s) = v.as_str() {
                        env.template_vars.insert(k.clone(), s.to_string());
                    }
                }
            }
            let updated = env.clone();
            crate::sign_pass::save_signpass_store(state, &store)?;
            Ok(serde_json::to_value(updated)?)
        }
        "signpass_prepare_review_summary" => {
            let eid = arg_str(args, "envelope_id")?;
            let summary_points: Vec<String> = args
                .get("summary_points")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let risk_flags: Vec<String> = args
                .get("risk_flags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            let mut store = crate::sign_pass::load_signpass_store(state);
            let updated = {
                let env = store
                    .envelopes
                    .iter_mut()
                    .find(|e| e.id == eid)
                    .with_context(|| format!("Envelope not found: {eid}"))?;
                let now = now_unix_ms();
                filepass_sign::transition_envelope(env, filepass_sign::EnvelopeStatus::ReadyForReview, now)?;
                env.review_summary = Some(filepass_sign::PreparedReviewSummary {
                    summary_points,
                    risk_flags,
                    closing_mode: env.doc_mdp_mode.clone(),
                    retention_days: env.retention_days,
                    prepared_by: "MCP Prepared-for-Me".to_string(),
                    prepared_at_ms: now,
                    anonim_checked: true,
                });
                env.clone()
            };
            crate::sign_pass::save_signpass_store(state, &store)?;
            Ok(serde_json::to_value(updated)?)
        }
        "signpass_send_envelope" | "signpass_remind_signers" | "signpass_void_envelope" => {
            // M5 STRICT UNCONDITIONAL HITL RULE: External / legally binding SignPass actions
            // ALWAYS require explicit approved AgentApprovalRequestDto regardless of policy.
            let eid = arg_str(args, "envelope_id")?;
            let aid = args
                .get("agent_id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("mcp-agent");
            let aname = args
                .get("agent_name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(aid);
            let target_uri = format!("signpass:{eid}");
            let base_dir = updater_base_dir(state);
            let mut gov = load_agent_governance(&base_dir);
            let approved = gov.approvals.iter().any(|a| {
                a.status == "approved" && a.tool == name && a.target_uri == target_uri
            });
            if !approved {
                let already_pending = gov.approvals.iter().any(|a| {
                    a.status == "pending" && a.tool == name && a.target_uri == target_uri
                });
                if !already_pending {
                    let store = crate::sign_pass::load_signpass_store(state);
                    let title = store
                        .envelopes
                        .iter()
                        .find(|e| e.id == eid)
                        .map(|e| e.title.as_str())
                        .unwrap_or(eid);
                    gov.approvals.insert(
                        0,
                        AgentApprovalRequestDto {
                            id: format!("apv_{}", crate::generate_session_token()),
                            agent_id: aid.to_string(),
                            agent_name: aname.to_string(),
                            tool: name.to_string(),
                            target_uri: target_uri.clone(),
                            summary: format!(
                                "SignPass kötelező emberi jóváhagyás ({name}): '{title}' ({eid})"
                            ),
                            status: "pending".to_string(),
                            created_at_ms: now_unix_ms(),
                            decided_at_ms: None,
                            decided_by: String::new(),
                        },
                    );
                    let _ = save_agent_governance(&base_dir, &gov);
                }
                crate::record_audit_event(
                    state,
                    "agent_approval_requested",
                    &target_uri,
                    json!({ "tool": name, "agent_id": aid, "mandatory_hitl": true }),
                )
                .await;
                anyhow::bail!(
                    "Human approval required in AgentPass -> Governance before '{aname}' can execute '{name}' on '{target_uri}'."
                );
            }

            let mut store = crate::sign_pass::load_signpass_store(state);
            let now = now_unix_ms();
            let updated = {
                let env = store
                    .envelopes
                    .iter_mut()
                    .find(|e| e.id == eid)
                    .with_context(|| format!("Envelope not found: {eid}"))?;
                match name {
                    "signpass_send_envelope" => {
                        filepass_sign::validate_envelope_ready_to_send(env)?;
                        filepass_sign::transition_envelope(env, filepass_sign::EnvelopeStatus::Sent, now)?;
                    }
                    "signpass_void_envelope" => {
                        filepass_sign::transition_envelope(env, filepass_sign::EnvelopeStatus::Voided, now)?;
                    }
                    _ => {
                        env.updated_at_ms = now;
                    }
                }
                env.clone()
            };
            crate::sign_pass::save_signpass_store(state, &store)?;
            crate::sign_pass::sync_envelope_to_projectpass(state, &updated).await;
            Ok(serde_json::to_value(updated)?)
        }
        "signpass_sign_document" => {
            // HARD-BLOCKED for AI Agents: legal declarations can NEVER be signed by AI agents.
            crate::record_audit_event(
                state,
                "SIGNPASS_MCP_FORBIDDEN_SIGN_ATTEMPT",
                "signpass",
                json!({ "tool": name, "agent_id": agent_id_opt }),
            )
            .await;
            anyhow::bail!(
                "SIGNPASS_MCP_FORBIDDEN_SIGN_ATTEMPT: AI agentek számára a dokumentumok aláírása szigorúan tiltott!"
            );
        }
        "recordpass_search_scratchpad_notes" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault = state.vault.clone();
            let notes = tokio::task::spawn_blocking(move || vault.list_recordpass_notes(&query, false)).await??;
            Ok(serde_json::to_value(notes)?)
        }
        "recordpass_get_scratchpad_note" => {
            let nid = args.get("note_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault = state.vault.clone();
            let note = tokio::task::spawn_blocking(move || vault.get_recordpass_note(&nid)).await??
                .with_context(|| "RecordPass note not found")?;
            Ok(serde_json::to_value(note)?)
        }
        "recordpass_create_scratchpad_note" => {
            let title = args.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let pinned = args.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
            let vault = state.vault.clone();
            let note = tokio::task::spawn_blocking(move || {
                vault.create_recordpass_note(filepass_vault::CreateRecordPassNoteReq { title, content, pinned })
            })
            .await??;
            Ok(serde_json::to_value(note)?)
        }
        "recordpass_update_scratchpad_note" => {
            let nid = args.get("note_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let req = filepass_vault::UpdateRecordPassNoteReq {
                title: args.get("title").and_then(|v| v.as_str()).map(String::from),
                content: args.get("content").and_then(|v| v.as_str()).map(String::from),
                pinned: args.get("pinned").and_then(|v| v.as_bool()),
                finalized: args.get("finalized").and_then(|v| v.as_bool()),
                change_reason: Some("mcp_update".into()),
                ..Default::default()
            };
            let vault = state.vault.clone();
            let note = tokio::task::spawn_blocking(move || vault.update_recordpass_note(&nid, req)).await??;
            Ok(serde_json::to_value(note)?)
        }
        "recordpass_search_meetings" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault = state.vault.clone();
            let meetings = tokio::task::spawn_blocking(move || vault.list_recordpass_meetings(&query, false)).await??;
            Ok(serde_json::to_value(meetings)?)
        }
        "recordpass_get_meeting" => {
            let mid = args.get("meeting_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault = state.vault.clone();
            let m = tokio::task::spawn_blocking(move || vault.get_recordpass_meeting(&mid)).await??
                .with_context(|| "RecordPass meeting not found")?;
            Ok(serde_json::to_value(m)?)
        }
        "recordpass_search_history" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(50) as usize;
            let vault = state.vault.clone();
            let hist = tokio::task::spawn_blocking(move || vault.list_recordpass_history(&query, limit)).await??;
            Ok(serde_json::to_value(hist)?)
        }
        "recordpass_list_dictionary" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault = state.vault.clone();
            let dict = tokio::task::spawn_blocking(move || vault.list_recordpass_dictionary(&query, false)).await??;
            Ok(serde_json::to_value(dict)?)
        }
        "recordpass_start_recording" | "recordpass_paste_text" => {
            crate::record_audit_event(
                state,
                "RECORDPASS_MCP_FORBIDDEN_CAPTURE",
                "recordpass",
                json!({ "tool": name, "agent_id": agent_id_opt }),
            )
            .await;
            anyhow::bail!(
                "RECORDPASS_MCP_FORBIDDEN_CAPTURE: AI agentek számára a mikrofon-rögzítés vagy globális szövegbeillesztés indítása tiltott!"
            );
        }
        "skillpass_mdpass_convert" => {
            let target = args
                .get("uri_or_path")
                .or_else(|| args.get("uri"))
                .or_else(|| args.get("path"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if target.is_empty() {
                anyhow::bail!("uri_or_path is required");
            }
            let is_url = target.starts_with("http://") || target.starts_with("https://");
            let req = crate::mdpass_api::MdPassConvertReq {
                source_path: if !is_url && !target.contains("://") {
                    target.to_string()
                } else {
                    String::new()
                },
                source_uri: if !is_url && target.contains("://") {
                    target.to_string()
                } else {
                    String::new()
                },
                url: if is_url { target.to_string() } else { String::new() },
                enable_ocr: args.get("enable_ocr").and_then(|v| v.as_bool()).unwrap_or(false),
                anonymize: args.get("anonymize").and_then(|v| v.as_bool()).unwrap_or(false),
                allow_network: args.get("allow_network").and_then(|v| v.as_bool()).unwrap_or(false),
                ..Default::default()
            };
            let res = crate::mdpass_api::execute_single_convert(state, req).await?;
            let text_out = res.markdown_anonymized.clone().unwrap_or(res.markdown.clone());
            Ok(json!({
                "ok": true,
                "converter": res.converter,
                "title": res.title,
                "char_count": res.char_count,
                "token_estimate": res.token_estimate,
                "ocr_candidate": res.ocr_candidate,
                "anonymized": res.markdown_anonymized.is_some(),
                "pii_tokens_count": res.pii_tokens_count,
                "secrets_redacted_count": res.secrets_redacted_count,
                "markdown": text_out
            }))
        }
        _ => anyhow::bail!("Unknown MCP tool: {name}"),
    }
}

pub(crate) async fn handle_mcp_jsonrpc(
    state: &AppState,
    payload: Value,
) -> Option<Value> {
    handle_mcp_jsonrpc_scoped(state, payload, None).await
}

pub(crate) async fn handle_mcp_jsonrpc_scoped(
    state: &AppState,
    payload: Value,
    scoped: Option<&filepass_vault::harness::ScopedMcpTokenRecord>,
) -> Option<Value> {
    let id = payload.get("id").cloned();
    let method = payload
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let params = payload.get("params").cloned().unwrap_or(json!({}));

    if method == "notifications/initialized" || id.is_none() && method.starts_with("notifications/")
    {
        return None;
    }

    match method {
        "initialize" => rpc_ok(
            id,
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false }
                },
                "serverInfo": {
                    "name": "skillpass-space-mcp",
                    "version": CURRENT_VERSION
                }
            }),
        ),
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => rpc_ok(id, json!({ "tools": tool_defs() })),
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match execute_tool(state, name, &args, scoped).await {
                Ok(val) => {
                    let pretty =
                        serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string());
                    rpc_ok(
                        id,
                        json!({
                            "content": [{ "type": "text", "text": pretty }],
                            "isError": false
                        }),
                    )
                }
                Err(e) => rpc_ok(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": format!("Error: {e:#}") }],
                        "isError": true
                    }),
                ),
            }
        }
        "resources/list" => {
            let vault = state.vault.clone();
            let (rp_notes, rp_meetings) = tokio::task::spawn_blocking(move || {
                (
                    vault.list_recordpass_notes("", false).unwrap_or_default(),
                    vault.list_recordpass_meetings("", false).unwrap_or_default(),
                )
            })
            .await
            .unwrap_or_default();
            let mut resources = vec![
                json!({ "uri": "skillpass://projects", "name": "ProjectPass Projects", "mimeType": "application/json" }),
                json!({ "uri": "skillpass://talk/channels", "name": "TalkPass Channels", "mimeType": "application/json" }),
                json!({ "uri": "skillpass://agents", "name": "AgentPass Registry", "mimeType": "application/json" }),
                json!({ "uri": "skillpass://drives", "name": "DrivePass Volumes", "mimeType": "application/json" }),
                json!({ "uri": "skillpass://contacts", "name": "ContactsPass Directory", "mimeType": "application/json" }),
                json!({ "uri": "skillpass://sync/status", "name": "SkillPass.space Sync Status", "mimeType": "application/json" }),
            ];
            for n in rp_notes.into_iter().take(50) {
                resources.push(json!({
                    "uri": format!("recordpass://note/{}", n.id),
                    "name": format!("RecordPass Note: {}", n.title),
                    "mimeType": "application/json"
                }));
            }
            for m in rp_meetings.into_iter().take(50) {
                resources.push(json!({
                    "uri": format!("recordpass://meeting/{}", m.id),
                    "name": format!("RecordPass Meeting: {}", m.title),
                    "mimeType": "application/json"
                }));
            }
            rpc_ok(id, json!({ "resources": resources }))
        }
        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(note_id) = uri.strip_prefix("recordpass://note/") {
                match execute_tool(state, "recordpass_get_scratchpad_note", &json!({ "note_id": note_id }), scoped).await {
                    Ok(val) => {
                        let text = serde_json::to_string_pretty(&val).unwrap_or_default();
                        return rpc_ok(id, json!({ "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }] }));
                    }
                    Err(e) => return rpc_err(id, -32000, format!("{e:#}")),
                }
            }
            if let Some(meeting_id) = uri.strip_prefix("recordpass://meeting/") {
                match execute_tool(state, "recordpass_get_meeting", &json!({ "meeting_id": meeting_id }), scoped).await {
                    Ok(val) => {
                        let text = serde_json::to_string_pretty(&val).unwrap_or_default();
                        return rpc_ok(id, json!({ "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }] }));
                    }
                    Err(e) => return rpc_err(id, -32000, format!("{e:#}")),
                }
            }
            let tool = match uri {
                "skillpass://projects" => "skillpass_list_projects",
                "skillpass://talk/channels" => "skillpass_list_talk_channels",
                "skillpass://agents" => "skillpass_list_agents",
                "skillpass://drives" => "skillpass_list_drives",
                "skillpass://contacts" => "skillpass_list_contacts",
                "skillpass://sync/status" => "skillpass_space_sync_status",
                _ => return rpc_err(id, -32602, format!("Unknown resource URI: {uri}")),
            };
            match execute_tool(state, tool, &json!({}), scoped).await {
                Ok(val) => {
                    let text = serde_json::to_string_pretty(&val).unwrap_or_default();
                    rpc_ok(
                        id,
                        json!({
                            "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }]
                        }),
                    )
                }
                Err(e) => rpc_err(id, -32000, format!("{e:#}")),
            }
        }
        _ => rpc_err(id, -32601, format!("Method not found: {method}")),
    }
}

pub(crate) async fn mcp_info_handler() -> Response {
    Json(json!({
        "name": "skillpass-space-mcp",
        "version": CURRENT_VERSION,
        "protocolVersion": "2024-11-05",
        "transport": ["http-jsonrpc", "stdio (`skillpass mcp`)"],
        "tools": tool_defs().len(),
    }))
    .into_response()
}

pub(crate) async fn mcp_http_handler(
    State(state): State<AppState>,
    scoped_ext: Option<axum::Extension<crate::harness_api::McpScopedAuth>>,
    Json(payload): Json<Value>,
) -> Response {
    let scoped = scoped_ext.as_ref().map(|e| &e.0.0);
    match handle_mcp_jsonrpc_scoped(&state, payload, scoped).await {
        Some(resp) => Json(resp).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

pub(crate) async fn mcp_config_snippets_handler(State(state): State<AppState>) -> Response {
    let tok = state.token.as_str().to_string();
    let http_url = "http://127.0.0.1:47832/mcp".to_string();
    let exe_cmd = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("skillpass")))
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "skillpass".to_string());

    let stdio_json = |label: &str| -> String {
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                label: {
                    "command": exe_cmd,
                    "args": ["mcp", "--url", http_url, "--token", tok]
                }
            }
        }))
        .unwrap_or_default()
    };

    let http_json = |label: &str| -> String {
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                label: {
                    "url": http_url,
                    "headers": {
                        "Authorization": format!("Bearer {tok}")
                    }
                }
            }
        }))
        .unwrap_or_default()
    };

    let clients = vec![
        McpClientSnippet {
            id: "antigravity".into(),
            name: "Google Antigravity".into(),
            description: "Másold be a ~/.gemini/antigravity/mcp_config.json fájlba:".into(),
            config_json: http_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "claude".into(),
            name: "Claude Desktop / Claude Code".into(),
            description: "claude_desktop_config.json vagy `claude mcp add`:".into(),
            config_json: stdio_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "codex".into(),
            name: "OpenAI Codex CLI".into(),
            description: "~/.codex/config.toml vagy stdio MCP konfiguráció:".into(),
            config_json: stdio_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "gemini".into(),
            name: "Google Gemini CLI".into(),
            description: "~/.gemini/settings.json MCP bejegyzés:".into(),
            config_json: stdio_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "perplexity".into(),
            name: "Perplexity MCP".into(),
            description: "Perplexity Desktop -> Settings -> Connectors (HTTP/Stdio MCP):".into(),
            config_json: http_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "grok".into(),
            name: "xAI Grok MCP".into(),
            description: "Grok / OpenAI-kompatibilis MCP kliens URL + Bearer token:".into(),
            config_json: http_json("skillpass-space"),
        },
        McpClientSnippet {
            id: "ollama_mlx".into(),
            name: "Ollama & Apple MLX Tool Bridge".into(),
            description: "Helyi Ollama (:11434) és MLX LM (:8080) közvetlen SkillPass Tool/MCP hívás:".into(),
            config_json: serde_json::to_string_pretty(&json!({
                "skillpass_mcp_http": http_url,
                "authorization": format!("Bearer {tok}"),
                "ollama_endpoint": "http://127.0.0.1:11434",
                "mlx_endpoint": "http://127.0.0.1:8080",
                "stdio_bridge": format!("{exe_cmd} mcp --url {http_url}")
            }))
            .unwrap_or_default(),
        },
    ];

    Json(McpConfigSnippetsDto {
        http_url,
        stdio_command: exe_cmd,
        stdio_args: vec!["mcp".into()],
        bearer_token: tok,
        tool_count: tool_defs().len(),
        clients,
    })
    .into_response()
}

pub async fn run_mcp_stdio_loop(
    cfg: crate::DaemonConfig,
    target_url: String,
    token: String,
) -> Result<()> {
    use std::io::{BufRead, Write};

    let standalone = crate::StandaloneMcpServer::open(&cfg);
    let http_client = filepass_auth::net::build_http_client(
        Some("SkillPass-MCP-Stdio/2.8.1"),
        std::time::Duration::from_secs(30),
    );
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req_json) = serde_json::from_str::<Value>(trimmed) else {
            let err_line = json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": "Parse error" }
            });
            writeln!(stdout, "{err_line}")?;
            stdout.flush()?;
            continue;
        };

        let body_bytes = serde_json::to_vec(&req_json).unwrap_or_default();
        let resp_opt = match http_client
            .post(&target_url)
            .bearer_auth(&token)
            .header("Content-Type", "application/json")
            .body(body_bytes)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => resp
                .bytes()
                .await
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok()),
            Ok(resp) if resp.status() == reqwest::StatusCode::NO_CONTENT => None,
            _ => standalone.handle(req_json).await,
        };

        if let Some(resp_val) = resp_opt {
            writeln!(stdout, "{resp_val}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct UpsertAgentPolicyReq {
    pub agent_id: String,
    #[serde(default)]
    pub agent_name: String,
    #[serde(default)]
    pub allowed_roots: Vec<String>,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default = "default_true_gov")]
    pub require_human_approval: bool,
    #[serde(default = "default_true_gov")]
    pub pii_redaction_enforced: bool,
    #[serde(default = "default_hook_profile")]
    pub hook_profile: String,
    #[serde(default = "default_context_profile")]
    pub context_profile: String,
    #[serde(default = "default_max_context_skills")]
    pub max_context_skills: u32,
    #[serde(default)]
    pub role_id: String,
}

#[derive(Deserialize)]
pub struct CreateAgentApprovalReq {
    pub agent_id: String,
    #[serde(default)]
    pub agent_name: String,
    #[serde(default = "default_write_tool")]
    pub tool: String,
    pub target_uri: String,
    #[serde(default)]
    pub summary: String,
}

fn default_write_tool() -> String {
    "skillpass_write_file".to_string()
}

#[derive(Deserialize)]
pub struct DecideAgentApprovalReq {
    pub decision: String,
    #[serde(default)]
    pub decided_by: String,
}

pub async fn agent_governance_get_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    let gov = load_agent_governance(&base_dir);
    let mut effective_roots: Vec<String> = collect_base_sandbox_roots(&state)
        .await
        .into_iter()
        .map(|p| p.display().to_string())
        .collect();
    for pol in &gov.policies {
        for r in &pol.allowed_roots {
            if !r.trim().is_empty() && !effective_roots.contains(r) {
                effective_roots.push(r.clone());
            }
        }
    }
    Json(json!({
        "policies": gov.policies,
        "approvals": gov.approvals,
        "effective_sandbox_roots": effective_roots,
        "blocked_patterns": [
            ".ssh",
            ".gnupg",
            ".aws",
            "master.key",
            "device.key",
            "ui_token",
            "catalog.db",
            "catalog_db.key",
            "catalog_db.key.tmp",
            "connect_seal.key",
            "*.spvault"
        ],
    }))
    .into_response()
}

pub async fn agent_policy_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAgentPolicyReq>,
) -> Response {
    let aid = req.agent_id.trim().to_string();
    if aid.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "agent_id is required");
    }
    let aname = if req.agent_name.trim().is_empty() {
        aid.clone()
    } else {
        req.agent_name.trim().to_string()
    };
    let roots: Vec<String> = req
        .allowed_roots
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let policy = AgentScopePolicyDto {
        agent_id: aid.clone(),
        agent_name: aname,
        allowed_roots: roots,
        allow_write: req.allow_write,
        require_human_approval: req.require_human_approval,
        pii_redaction_enforced: req.pii_redaction_enforced,
        hook_profile: crate::ecc_shield::normalize_hook_profile(&req.hook_profile).to_string(),
        context_profile: if req.context_profile.trim().eq_ignore_ascii_case("full") {
            "full".to_string()
        } else {
            "lean".to_string()
        },
        max_context_skills: req.max_context_skills.clamp(1, 64),
        role_id: req.role_id.trim().to_string(),
        updated_at_ms: now_unix_ms(),
    };
    let base_dir = updater_base_dir(&state);
    let mut gov = load_agent_governance(&base_dir);
    gov.policies.retain(|p| p.agent_id != aid);
    gov.policies.insert(0, policy.clone());
    if let Err(e) = save_agent_governance(&base_dir, &gov) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "agent_policy_updated",
        &aid,
        json!({
            "allow_write": policy.allow_write,
            "require_human_approval": policy.require_human_approval,
            "roots_count": policy.allowed_roots.len(),
        }),
    )
    .await;
    Json(json!({ "ok": true, "policy": policy, "policies": gov.policies })).into_response()
}

pub async fn agent_policy_delete_handler(
    State(state): State<AppState>,
    AxumPath(agent_id): AxumPath<String>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    let mut gov = load_agent_governance(&base_dir);
    let before = gov.policies.len();
    gov.policies.retain(|p| p.agent_id != agent_id);
    let removed = gov.policies.len() < before;
    if let Err(e) = save_agent_governance(&base_dir, &gov) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    if removed {
        crate::record_audit_event(&state, "agent_policy_deleted", &agent_id, json!({})).await;
    }
    Json(json!({ "ok": true, "removed": removed, "policies": gov.policies })).into_response()
}

pub async fn agent_approval_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateAgentApprovalReq>,
) -> Response {
    let aid = req.agent_id.trim().to_string();
    let uri = req.target_uri.trim().to_string();
    if aid.is_empty() || uri.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "agent_id and target_uri are required");
    }
    let aname = if req.agent_name.trim().is_empty() {
        aid.clone()
    } else {
        req.agent_name.trim().to_string()
    };
    let approval = AgentApprovalRequestDto {
        id: format!("apv_{}", crate::generate_session_token()),
        agent_id: aid.clone(),
        agent_name: aname,
        tool: req.tool.trim().to_string(),
        target_uri: uri.clone(),
        summary: req.summary.trim().to_string(),
        status: "pending".to_string(),
        created_at_ms: now_unix_ms(),
        decided_at_ms: None,
        decided_by: String::new(),
    };
    let base_dir = updater_base_dir(&state);
    let mut gov = load_agent_governance(&base_dir);
    gov.approvals.insert(0, approval.clone());
    gov.approvals.truncate(200);
    if let Err(e) = save_agent_governance(&base_dir, &gov) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "agent_approval_requested",
        &uri,
        json!({ "approval_id": approval.id, "agent_id": aid, "tool": approval.tool }),
    )
    .await;
    Json(json!({ "ok": true, "approval": approval, "approvals": gov.approvals })).into_response()
}

pub async fn agent_approval_decide_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<DecideAgentApprovalReq>,
) -> Response {
    let decision = match req.decision.trim().to_ascii_lowercase().as_str() {
        "approved" | "approve" => "approved",
        "rejected" | "reject" | "denied" => "rejected",
        other => {
            return api_err(
                StatusCode::BAD_REQUEST,
                format!("Invalid decision '{other}'; expected 'approved' or 'rejected'"),
            );
        }
    };
    let base_dir = updater_base_dir(&state);
    let mut gov = load_agent_governance(&base_dir);
    let mut updated: Option<AgentApprovalRequestDto> = None;
    let decider = if req.decided_by.trim().is_empty() {
        crate::local_machine_label()
    } else {
        req.decided_by.trim().to_string()
    };
    for ap in &mut gov.approvals {
        if ap.id == id {
            ap.status = decision.to_string();
            ap.decided_at_ms = Some(now_unix_ms());
            ap.decided_by = decider.clone();
            updated = Some(ap.clone());
            break;
        }
    }
    let Some(approval) = updated else {
        return api_err(StatusCode::NOT_FOUND, "Approval request not found");
    };
    if let Err(e) = save_agent_governance(&base_dir, &gov) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}"));
    }
    crate::record_audit_event(
        &state,
        "agent_approval_decided",
        &approval.id,
        json!({ "decision": decision, "agent_id": approval.agent_id, "target_uri": approval.target_uri }),
    )
    .await;
    Json(json!({ "ok": true, "approval": approval, "approvals": gov.approvals })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DaemonConfig, StandaloneMcpServer};

    #[tokio::test]
    async fn mcp_file_sandbox_allows_project_folder_and_blocks_outside_or_sensitive_paths() {
        let base = std::env::temp_dir().join(format!(
            "skillpass_mcp_sandbox_{}",
            crate::generate_session_token()
        ));
        let allowed_dir = base.join("allowed_project");
        let outside_dir = base.join("outside_secret");
        let ssh_inside = allowed_dir.join(".ssh");
        std::fs::create_dir_all(&ssh_inside).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let allowed_file = allowed_dir.join("notes.txt");
        let outside_file = outside_dir.join("leak.txt");
        let ssh_key_file = ssh_inside.join("id_rsa");
        std::fs::write(&allowed_file, "ok-content").unwrap();
        std::fs::write(&outside_file, "secret-content").unwrap();
        std::fs::write(&ssh_key_file, "PRIVATE").unwrap();

        let cfg = DaemonConfig {
            token: "mcp-test-tok".to_string(),
            locales_dir: base.join("locales"),
            workspaces_dir: base.join("workspaces"),
            vault_dir: base.join("vault"),
            snapshots_dir: base.join("snapshots"),
            use_memory_token_store: true,
            ..DaemonConfig::default()
        };
        let srv = StandaloneMcpServer::open(&cfg);
        let proj = srv
            .state
            .vault
            .create_project(CreateProjectReq {
                name: "MCP Sandbox Test".into(),
                ..Default::default()
            })
            .unwrap();
        let allowed_uri = filepass_core::VfsUri::parse(&allowed_dir.to_string_lossy())
            .unwrap()
            .raw;
        srv.state
            .vault
            .add_project_folder(
                &proj.id,
                AddProjectFolderReq {
                    label: "Allowed".into(),
                    uri: allowed_uri,
                    kind: "local".into(),
                    drive_id: String::new(),
                    machine_name: String::new(),
                },
            )
            .unwrap();

        // 1. Inside project folder -> succeeds
        let ok_res = execute_tool(
            &srv.state,
            "skillpass_read_file",
            &json!({ "uri": allowed_file.to_string_lossy() }),
            None,
        )
        .await;
        assert!(ok_res.is_ok(), "expected allowed read to succeed: {ok_res:?}");

        // 2. Write new file inside project folder -> succeeds
        let write_ok = execute_tool(
            &srv.state,
            "skillpass_write_file",
            &json!({
                "uri": allowed_dir.join("created.txt").to_string_lossy(),
                "content": "hello sandbox"
            }),
            None,
        )
        .await;
        assert!(write_ok.is_ok(), "expected allowed write to succeed: {write_ok:?}");

        // 3. Outside allowed roots -> denied
        let outside_res = execute_tool(
            &srv.state,
            "skillpass_read_file",
            &json!({ "uri": outside_file.to_string_lossy() }),
            None,
        )
        .await;
        assert!(outside_res.is_err());

        // 4. Sensitive .ssh path even inside allowed root -> denied
        let ssh_res = execute_tool(
            &srv.state,
            "skillpass_read_file",
            &json!({ "uri": ssh_key_file.to_string_lossy() }),
            None,
        )
        .await;
        assert!(ssh_res.is_err());

        // 5. Vault catalog.db & SQLCipher/ConnectSeal keyfiles -> denied
        for blocked_name in ["catalog.db", "catalog_db.key", "catalog_db.key.tmp", "connect_seal.key"] {
            let blocked_res = execute_tool(
                &srv.state,
                "skillpass_read_file",
                &json!({ "uri": base.join("vault").join(blocked_name).to_string_lossy() }),
                None,
            )
            .await;
            assert!(
                blocked_res.is_err(),
                "expected vault sensitive file '{blocked_name}' to be denied"
            );
        }
        assert!(is_sensitive_blocked_path(&allowed_dir.join("catalog_db.key")));
        assert!(is_sensitive_blocked_path(&allowed_dir.join("catalog_db.key.tmp")));
        assert!(is_sensitive_blocked_path(&allowed_dir.join("connect_seal.key")));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn signpass_mcp_enforces_unconditional_hitl_and_hard_blocks_signing() {
        let base = std::env::temp_dir().join(format!(
            "fp_signpass_mcp_{}",
            crate::generate_session_token()
        ));
        let cfg = DaemonConfig {
            token: "mcp-test-tok".to_string(),
            locales_dir: base.join("locales"),
            workspaces_dir: base.join("workspaces"),
            vault_dir: base.join("vault"),
            snapshots_dir: base.join("snapshots"),
            use_memory_token_store: true,
            ..DaemonConfig::default()
        };
        let srv = StandaloneMcpServer::open(&cfg);

        // 1. Draft creation works without HITL
        let draft = execute_tool(
            &srv.state,
            "signpass_create_draft_envelope",
            &json!({ "title": "AI Draft NDA", "body_text": "Confidential terms" }),
            None,
        )
        .await
        .expect("draft creation");
        let eid = draft["id"].as_str().unwrap().to_string();

        // 2. Signing attempt by AI agent is HARD-BLOCKED
        let sign_attempt = execute_tool(
            &srv.state,
            "signpass_sign_document",
            &json!({ "envelope_id": eid }),
            None,
        )
        .await;
        assert!(sign_attempt.is_err());
        assert!(sign_attempt.unwrap_err().to_string().contains("SIGNPASS_MCP_FORBIDDEN_SIGN_ATTEMPT"));

        // 3. Send without HITL creates a pending AgentApprovalRequestDto and denies execution
        let send_blocked = execute_tool(
            &srv.state,
            "signpass_send_envelope",
            &json!({ "envelope_id": eid, "agent_id": "legal-bot" }),
            None,
        )
        .await;
        assert!(send_blocked.is_err());
        let gov = load_agent_governance(&base);
        assert!(gov.approvals.iter().any(|a| a.tool == "signpass_send_envelope" && a.status == "pending"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn recordpass_mcp_tools_resources_and_capture_hard_block() {
        let base = std::env::temp_dir().join(format!(
            "fp_recordpass_mcp_{}",
            crate::generate_session_token()
        ));
        let cfg = DaemonConfig {
            token: "mcp-rp-tok".to_string(),
            locales_dir: base.join("locales"),
            workspaces_dir: base.join("workspaces"),
            vault_dir: base.join("vault"),
            snapshots_dir: base.join("snapshots"),
            use_memory_token_store: true,
            ..DaemonConfig::default()
        };
        let srv = StandaloneMcpServer::open(&cfg);

        let created = execute_tool(
            &srv.state,
            "recordpass_create_scratchpad_note",
            &json!({ "title": "Voice Note", "content": "CPU Whisper teszt", "pinned": true }),
            None,
        )
        .await
        .expect("create scratchpad note");
        let nid = created["id"].as_str().unwrap().to_string();

        let searched = execute_tool(
            &srv.state,
            "recordpass_search_scratchpad_notes",
            &json!({ "query": "whisper" }),
            None,
        )
        .await
        .expect("search scratchpad");
        assert_eq!(searched.as_array().unwrap().len(), 1);

        let uri = format!("recordpass://note/{nid}");
        let read_res = handle_mcp_jsonrpc(
            &srv.state,
            json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/read", "params": { "uri": uri } }),
        )
        .await
        .unwrap();
        assert!(read_res["result"]["contents"][0]["text"].as_str().unwrap().contains("Voice Note"));

        let block = execute_tool(&srv.state, "recordpass_start_recording", &json!({}), None).await;
        assert!(block.is_err());
        assert!(block.unwrap_err().to_string().contains("RECORDPASS_MCP_FORBIDDEN_CAPTURE"));

        let block2 = execute_tool(&srv.state, "recordpass_paste_text", &json!({ "text": "x" }), None).await;
        assert!(block2.is_err());
        assert!(block2.unwrap_err().to_string().contains("RECORDPASS_MCP_FORBIDDEN_CAPTURE"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
