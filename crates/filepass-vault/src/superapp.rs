use anyhow::{Context, Result, bail};
use filepass_core::RedundancyLevel;
use rand::Rng;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{DriveSharePolicy, VaultManager, now_unix_ms};

fn ensure_column(conn: &Connection, table: &str, col: &str, col_def: &str) -> Result<()> {
    let pragma = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&pragma)?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(std::result::Result::ok)
        .any(|name| name == col);
    if !exists {
        let alter = format!("ALTER TABLE {table} ADD COLUMN {col} {col_def}");
        conn.execute(&alter, [])?;
    }
    Ok(())
}

pub fn init_superapp_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            color TEXT NOT NULL DEFAULT '#2563eb',
            tags_json TEXT NOT NULL DEFAULT '[]',
            owner_email TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS project_folders (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            label TEXT NOT NULL,
            uri TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'local',
            drive_id TEXT NOT NULL DEFAULT '',
            machine_name TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_project_folders_project ON project_folders(project_id);
        CREATE TABLE IF NOT EXISTS project_tasks (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'todo',
            priority TEXT NOT NULL DEFAULT 'medium',
            assignee TEXT NOT NULL DEFAULT '',
            due_date TEXT NOT NULL DEFAULT '',
            attachments_json TEXT NOT NULL DEFAULT '[]',
            source_ref TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_project_tasks_project ON project_tasks(project_id);
        CREATE INDEX IF NOT EXISTS idx_project_tasks_source_ref ON project_tasks(source_ref);
        CREATE TABLE IF NOT EXISTS talk_channels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            topic TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'channel',
            project_id TEXT NOT NULL DEFAULT '',
            linked_folder_uri TEXT NOT NULL DEFAULT '',
            participants_json TEXT NOT NULL DEFAULT '[]',
            meeting_notes TEXT NOT NULL DEFAULT '',
            whiteboard_json TEXT NOT NULL DEFAULT '[]',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS talk_messages (
            id TEXT PRIMARY KEY,
            channel_id TEXT NOT NULL,
            sender TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'text',
            body TEXT NOT NULL,
            translated_body TEXT NOT NULL DEFAULT '',
            lang TEXT NOT NULL DEFAULT 'hu',
            attachment_uri TEXT NOT NULL DEFAULT '',
            attachment_name TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_talk_messages_channel ON talk_messages(channel_id, created_at_ms ASC);
        CREATE TABLE IF NOT EXISTS remote_hosts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            peer_id TEXT NOT NULL DEFAULT '',
            host_os TEXT NOT NULL DEFAULT '',
            endpoint_url TEXT NOT NULL DEFAULT '',
            access_pin TEXT NOT NULL DEFAULT '',
            unattended_enabled INTEGER NOT NULL DEFAULT 0,
            kind TEXT NOT NULL DEFAULT 'desktop',
            notes TEXT NOT NULL DEFAULT '',
            last_seen_ms INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS share_links (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            target_uri TEXT NOT NULL,
            target_name TEXT NOT NULL,
            permission TEXT NOT NULL DEFAULT 'download',
            password_hint TEXT NOT NULL DEFAULT '',
            expires_at_ms INTEGER NOT NULL DEFAULT 0,
            download_count INTEGER NOT NULL DEFAULT 0,
            max_downloads INTEGER NOT NULL DEFAULT 0,
            public_url TEXT NOT NULL,
            created_by TEXT NOT NULL DEFAULT '',
            revoked INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            cloud_published INTEGER NOT NULL DEFAULT 0,
            cloud_token TEXT NOT NULL DEFAULT '',
            cloud_error TEXT NOT NULL DEFAULT '',
            require_skillpass_login INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_share_links_slug ON share_links(slug);
        CREATE TABLE IF NOT EXISTS contacts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            company TEXT NOT NULL DEFAULT '',
            role_tag TEXT NOT NULL DEFAULT 'colleague',
            skillpass_id TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'manual',
            notes TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tickets (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'support',
            priority TEXT NOT NULL DEFAULT 'medium',
            status TEXT NOT NULL DEFAULT 'open',
            body TEXT NOT NULL DEFAULT '',
            external_url TEXT NOT NULL DEFAULT '',
            created_by TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agents (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'cli',
            endpoint_url TEXT NOT NULL DEFAULT '',
            model_name TEXT NOT NULL DEFAULT '',
            binary_path TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'configured',
            capabilities_json TEXT NOT NULL DEFAULT '[]',
            notes TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_sessions (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            agent_name TEXT NOT NULL,
            provider TEXT NOT NULL,
            project_id TEXT NOT NULL DEFAULT '',
            task_id TEXT NOT NULL DEFAULT '',
            talk_channel_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            prompt TEXT NOT NULL DEFAULT '',
            response_text TEXT NOT NULL DEFAULT '',
            ingested_tasks_json TEXT NOT NULL DEFAULT '[]',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_id, updated_at_ms DESC);
        CREATE TABLE IF NOT EXISTS devices (
            id TEXT PRIMARY KEY,
            device_name TEXT NOT NULL,
            custom_name TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '#1d6fe0',
            os TEXT NOT NULL DEFAULT '',
            peer_id TEXT NOT NULL DEFAULT '',
            owner_sub TEXT NOT NULL DEFAULT '',
            owner_name TEXT NOT NULL DEFAULT '',
            owner_email TEXT NOT NULL DEFAULT '',
            logged_in_users_json TEXT NOT NULL DEFAULT '[]',
            last_seen_ms INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            updated_at_ms INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS role_definitions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '#2563eb',
            subject_type TEXT NOT NULL DEFAULT 'employee',
            machine_access_level TEXT NOT NULL DEFAULT 'read_all',
            storage_scope_kind TEXT NOT NULL DEFAULT 'specific_drives',
            storage_targets_json TEXT NOT NULL DEFAULT '[]',
            storage_actions_json TEXT NOT NULL DEFAULT '[\"read\"]',
            ai_model_allowed INTEGER NOT NULL DEFAULT 1,
            ai_allowed_models_json TEXT NOT NULL DEFAULT '[]',
            ai_daily_token_limit INTEGER NOT NULL DEFAULT 50000,
            ai_monthly_token_limit INTEGER NOT NULL DEFAULT 1000000,
            channel_perms_json TEXT NOT NULL DEFAULT '{\"read\":true,\"draft\":true,\"reply\":false,\"edit\":false,\"delete\":false}',
            allowed_modules_json TEXT NOT NULL DEFAULT '[\"filepass\",\"notespass\",\"projectpass\",\"talkpass\",\"drives\"]',
            allowed_widgets_json TEXT NOT NULL DEFAULT '[\"storage-meter\",\"sync-pulse\"]',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS role_assignments (
            id TEXT PRIMARY KEY,
            role_id TEXT NOT NULL,
            subject_type TEXT NOT NULL DEFAULT 'employee',
            subject_id TEXT NOT NULL,
            subject_label TEXT NOT NULL DEFAULT '',
            machine_ids_json TEXT NOT NULL DEFAULT '[]',
            workspace_ids_json TEXT NOT NULL DEFAULT '[]',
            channel_ids_json TEXT NOT NULL DEFAULT '[]',
            granted_by TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_role_assignments_role ON role_assignments(role_id, updated_at_ms DESC);
        CREATE TABLE IF NOT EXISTS connect_channels (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            provider TEXT NOT NULL,
            auth_mode TEXT NOT NULL DEFAULT 'api_key',
            vault_secret_key TEXT NOT NULL DEFAULT '',
            endpoint_url TEXT NOT NULL DEFAULT '',
            sync_scope TEXT NOT NULL DEFAULT 'local_only',
            enabled INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'local_ready',
            default_role_perms_json TEXT NOT NULL DEFAULT '{\"read\":true,\"draft\":true,\"reply\":false,\"edit\":false,\"delete\":false}',
            allowed_agent_ids_json TEXT NOT NULL DEFAULT '[]',
            config_json TEXT NOT NULL DEFAULT '{}',
            last_activity_ms INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS connect_messages (
            id TEXT PRIMARY KEY,
            channel_id TEXT NOT NULL,
            direction TEXT NOT NULL DEFAULT 'inbound',
            sender_kind TEXT NOT NULL DEFAULT 'human',
            sender_label TEXT NOT NULL DEFAULT '',
            subject TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'received',
            reply_to_id TEXT NOT NULL DEFAULT '',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_connect_messages_channel ON connect_messages(channel_id, created_at_ms DESC);
        CREATE TABLE IF NOT EXISTS livepass_rooms (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'meeting',
            host_name TEXT NOT NULL DEFAULT '',
            linked_talk_channel_id TEXT NOT NULL DEFAULT '',
            linked_project_id TEXT NOT NULL DEFAULT '',
            transport_mode TEXT NOT NULL DEFAULT 'hybrid',
            sfu_url TEXT NOT NULL DEFAULT 'wss://live.skillpass.space/rtc',
            e2ee_enabled INTEGER NOT NULL DEFAULT 1,
            lobby_enabled INTEGER NOT NULL DEFAULT 1,
            invite_token_hash TEXT NOT NULL DEFAULT '',
            scheduled_at_ms INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'scheduled',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_livepass_rooms_status ON livepass_rooms(status, updated_at_ms DESC);
        ",
    )
    .context("Failed to initialize Super App schema")?;

    ensure_column(conn, "projects", "client_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "owner_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "start_date", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "due_date", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "budget", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "priority", "TEXT NOT NULL DEFAULT 'medium'")?;
    ensure_column(conn, "projects", "repository_url", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "members_json", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(conn, "projects", "parent_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "department", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "projects", "boards_json", "TEXT NOT NULL DEFAULT '[]'")?;

    ensure_column(conn, "project_tasks", "folder_uri", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "checklist_json", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(conn, "project_tasks", "board_id", "TEXT NOT NULL DEFAULT 'default'")?;
    ensure_column(conn, "project_tasks", "parent_task_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "assignee_kind", "TEXT NOT NULL DEFAULT 'human'")?;
    ensure_column(conn, "project_tasks", "executor_agent_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "fallback_agent_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "active_session_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "worktree_branch", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "accountable_human_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "reviewer_human_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "project_tasks", "reporter_human_id", "TEXT NOT NULL DEFAULT ''")?;

    ensure_column(conn, "devices", "description", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "physical_location", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "group_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "owner_contact_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "owner_company_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "allowed_contact_ids_json", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(conn, "devices", "remote_node_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "devices", "app_version", "TEXT NOT NULL DEFAULT ''")?;

    ensure_column(conn, "talk_channels", "target_type", "TEXT NOT NULL DEFAULT 'room'")?;
    ensure_column(conn, "talk_channels", "target_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_channels", "target_label", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_channels", "target_meta_json", "TEXT NOT NULL DEFAULT '{}'")?;
    ensure_column(conn, "talk_channels", "created_by_device", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_channels", "created_by_sub", "TEXT NOT NULL DEFAULT ''")?;

    ensure_column(conn, "talk_messages", "sender_type", "TEXT NOT NULL DEFAULT 'user'")?;
    ensure_column(conn, "talk_messages", "sender_skillpass_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_email", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_verified", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "talk_messages", "sender_device_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_device_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_device_os", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_agent_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_agent_provider", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "sender_agent_model", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "talk_messages", "delivery_status", "TEXT NOT NULL DEFAULT 'local'")?;
    ensure_column(conn, "talk_messages", "delivered_peers_json", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(conn, "talk_messages", "attachments_json", "TEXT NOT NULL DEFAULT '[]'")?;
    ensure_column(conn, "talk_messages", "sender_avatar_url", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "share_links", "cloud_published", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "share_links", "cloud_token", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "share_links", "cloud_error", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column(conn, "share_links", "require_skillpass_login", "INTEGER NOT NULL DEFAULT 0")?;

    let _ = ensure_column(conn, "role_assignments", "expires_at_ms", "INTEGER NOT NULL DEFAULT 0");
    let _ = ensure_column(conn, "role_assignments", "drive_paths_json", "TEXT NOT NULL DEFAULT '[]'");
    let _ = ensure_column(conn, "role_assignments", "actions_override_json", "TEXT NOT NULL DEFAULT '[]'");
    crate::harness::init_harness_schema(conn)?;
    Ok(())
}

// =========================================================================
// ProjectPass DTOs & Requests
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectFolderDto {
    pub id: String,
    pub project_id: String,
    pub label: String,
    pub uri: String,
    pub kind: String,
    pub drive_id: String,
    pub machine_name: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskAttachmentDto {
    pub name: String,
    pub uri: String,
    #[serde(default)]
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskChecklistItemDto {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KanbanColumnDto {
    pub id: String,
    pub name: String,
    #[serde(default = "default_col_color")]
    pub color: String,
    #[serde(default)]
    pub is_done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KanbanBoardDto {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_project_color")]
    pub color: String,
    #[serde(default)]
    pub columns: Vec<KanbanColumnDto>,
}

fn default_col_color() -> String {
    "#64748b".to_string()
}

fn default_board_id() -> String {
    "default".to_string()
}

pub fn default_kanban_boards() -> Vec<KanbanBoardDto> {
    vec![KanbanBoardDto {
        id: "default".to_string(),
        name: "Fő tábla".to_string(),
        description: String::new(),
        color: "#2563eb".to_string(),
        columns: vec![
            KanbanColumnDto {
                id: "todo".to_string(),
                name: "Teendő".to_string(),
                color: "#64748b".to_string(),
                is_done: false,
            },
            KanbanColumnDto {
                id: "in_progress".to_string(),
                name: "Folyamatban".to_string(),
                color: "#2563eb".to_string(),
                is_done: false,
            },
            KanbanColumnDto {
                id: "review".to_string(),
                name: "Ellenőrzés".to_string(),
                color: "#d97706".to_string(),
                is_done: false,
            },
            KanbanColumnDto {
                id: "done".to_string(),
                name: "Kész".to_string(),
                color: "#16a34a".to_string(),
                is_done: true,
            },
        ],
    }]
}

fn default_assignee_kind() -> String {
    "human".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectTaskDto {
    pub id: String,
    pub project_id: String,
    #[serde(default = "default_board_id")]
    pub board_id: String,
    #[serde(default)]
    pub parent_task_id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub assignee: String,
    #[serde(default = "default_assignee_kind")]
    pub assignee_kind: String,
    #[serde(default)]
    pub executor_agent_id: String,
    #[serde(default)]
    pub fallback_agent_id: String,
    #[serde(default)]
    pub active_session_id: String,
    #[serde(default)]
    pub worktree_branch: String,
    #[serde(default)]
    pub accountable_human_id: String,
    #[serde(default)]
    pub reviewer_human_id: String,
    #[serde(default)]
    pub reporter_human_id: String,
    pub due_date: String,
    #[serde(default)]
    pub folder_uri: String,
    #[serde(default)]
    pub checklist: Vec<TaskChecklistItemDto>,
    pub attachments: Vec<TaskAttachmentDto>,
    pub source_ref: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub status: String,
    pub color: String,
    pub tags: Vec<String>,
    pub owner_email: String,
    #[serde(default)]
    pub client_name: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub start_date: String,
    #[serde(default)]
    pub due_date: String,
    #[serde(default)]
    pub budget: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    #[serde(default)]
    pub repository_url: String,
    #[serde(default)]
    pub members: Vec<String>,
    #[serde(default)]
    pub parent_id: String,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub boards: Vec<KanbanBoardDto>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub folders: Vec<ProjectFolderDto>,
    pub tasks: Vec<ProjectTaskDto>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateProjectReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_active")]
    pub status: String,
    #[serde(default = "default_project_color")]
    pub color: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub owner_email: String,
    #[serde(default)]
    pub client_name: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub start_date: String,
    #[serde(default)]
    pub due_date: String,
    #[serde(default)]
    pub budget: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    #[serde(default)]
    pub repository_url: String,
    #[serde(default)]
    pub members: Vec<String>,
    #[serde(default)]
    pub parent_id: String,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub boards: Vec<KanbanBoardDto>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateProjectReq {
    pub name: Option<String>,
    pub description: Option<String>,
    pub status: Option<String>,
    pub color: Option<String>,
    pub tags: Option<Vec<String>>,
    pub owner_email: Option<String>,
    #[serde(default)]
    pub client_name: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub start_date: Option<String>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub budget: Option<String>,
    #[serde(default)]
    pub priority: Option<String>,
    #[serde(default)]
    pub repository_url: Option<String>,
    #[serde(default)]
    pub members: Option<Vec<String>>,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub department: Option<String>,
    #[serde(default)]
    pub boards: Option<Vec<KanbanBoardDto>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddProjectFolderReq {
    pub label: String,
    pub uri: String,
    #[serde(default = "default_folder_kind")]
    pub kind: String,
    #[serde(default)]
    pub drive_id: String,
    #[serde(default)]
    pub machine_name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateProjectTaskReq {
    pub title: String,
    #[serde(default)]
    pub board_id: String,
    #[serde(default)]
    pub parent_task_id: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_task_status")]
    pub status: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    #[serde(default)]
    pub assignee: String,
    #[serde(default)]
    pub assignee_kind: String,
    #[serde(default)]
    pub executor_agent_id: String,
    #[serde(default)]
    pub fallback_agent_id: String,
    #[serde(default)]
    pub active_session_id: String,
    #[serde(default)]
    pub worktree_branch: String,
    #[serde(default)]
    pub accountable_human_id: String,
    #[serde(default)]
    pub reviewer_human_id: String,
    #[serde(default)]
    pub reporter_human_id: String,
    #[serde(default)]
    pub due_date: String,
    #[serde(default)]
    pub folder_uri: String,
    #[serde(default)]
    pub checklist: Vec<TaskChecklistItemDto>,
    #[serde(default)]
    pub attachments: Vec<TaskAttachmentDto>,
    #[serde(default)]
    pub source_ref: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateProjectTaskReq {
    pub title: Option<String>,
    #[serde(default)]
    pub board_id: Option<String>,
    #[serde(default)]
    pub parent_task_id: Option<String>,
    pub description: Option<String>,
    pub status: Option<String>,
    pub priority: Option<String>,
    pub assignee: Option<String>,
    #[serde(default)]
    pub assignee_kind: Option<String>,
    #[serde(default)]
    pub executor_agent_id: Option<String>,
    #[serde(default)]
    pub fallback_agent_id: Option<String>,
    #[serde(default)]
    pub active_session_id: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub accountable_human_id: Option<String>,
    #[serde(default)]
    pub reviewer_human_id: Option<String>,
    #[serde(default)]
    pub reporter_human_id: Option<String>,
    pub due_date: Option<String>,
    #[serde(default)]
    pub folder_uri: Option<String>,
    #[serde(default)]
    pub checklist: Option<Vec<TaskChecklistItemDto>>,
    pub attachments: Option<Vec<TaskAttachmentDto>>,
    pub source_ref: Option<String>,
}

fn default_active() -> String {
    "active".to_string()
}
fn default_project_color() -> String {
    "#2563eb".to_string()
}
fn default_folder_kind() -> String {
    "local".to_string()
}
fn default_task_status() -> String {
    "todo".to_string()
}
fn default_priority() -> String {
    "medium".to_string()
}

// =========================================================================
// TalkPass DTOs & Requests
// =========================================================================

fn default_target_type_room() -> String {
    "room".to_string()
}
fn default_sender_type_user() -> String {
    "user".to_string()
}
fn default_delivery_status() -> String {
    "local".to_string()
}

pub fn compute_direct_channel_id(target_type: &str, self_key: &str, target_key: &str) -> String {
    let a = self_key.trim().to_lowercase();
    let b = target_key.trim().to_lowercase();
    match target_type {
        "dm_device" => {
            let mut pair = [a, b];
            pair.sort();
            let digest = blake3::hash(format!("dm_device:{}:{}", pair[0], pair[1]).as_bytes());
            format!("chn_dm_dev_{}", &digest.to_hex()[..16])
        }
        "dm_user" => {
            let mut pair = [a, b];
            pair.sort();
            let digest = blake3::hash(format!("dm_user:{}:{}", pair[0], pair[1]).as_bytes());
            format!("chn_dm_usr_{}", &digest.to_hex()[..16])
        }
        _ => {
            let digest = blake3::hash(format!("dm_agent:{b}").as_bytes());
            format!("chn_dm_agt_{}", &digest.to_hex()[..16])
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TalkChannelDto {
    pub id: String,
    pub name: String,
    pub topic: String,
    pub kind: String,
    pub project_id: String,
    pub linked_folder_uri: String,
    pub participants: Vec<String>,
    pub meeting_notes: String,
    pub whiteboard_strokes: Vec<serde_json::Value>,
    #[serde(default = "default_target_type_room")]
    pub target_type: String,
    #[serde(default)]
    pub target_id: String,
    #[serde(default)]
    pub target_label: String,
    #[serde(default)]
    pub target_meta: serde_json::Value,
    #[serde(default = "default_talk_visibility")]
    pub visibility: String,
    #[serde(default)]
    pub created_by_device: String,
    #[serde(default)]
    pub created_by_sub: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TalkAttachmentDto {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub is_dir: bool,
    #[serde(default)]
    pub file_count: usize,
    /// "inline_file" | "p2p_package" | "link"
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub source_uri: String,
    #[serde(default)]
    pub download_url: String,
    #[serde(default)]
    pub origin_device_id: String,
    #[serde(default)]
    pub origin_node_id: String,
    #[serde(default)]
    pub inline_preview_b64: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TalkMessageDto {
    pub id: String,
    pub channel_id: String,
    pub sender: String,
    pub kind: String,
    pub body: String,
    pub translated_body: String,
    pub lang: String,
    pub attachment_uri: String,
    pub attachment_name: String,
    #[serde(default)]
    pub attachments: Vec<TalkAttachmentDto>,
    #[serde(default = "default_sender_type_user")]
    pub sender_type: String,
    #[serde(default)]
    pub sender_skillpass_id: String,
    #[serde(default)]
    pub sender_avatar_url: String,
    #[serde(default)]
    pub sender_email: String,
    #[serde(default)]
    pub sender_verified: bool,
    #[serde(default)]
    pub sender_device_id: String,
    #[serde(default)]
    pub sender_device_name: String,
    #[serde(default)]
    pub sender_device_os: String,
    #[serde(default)]
    pub sender_agent_id: String,
    #[serde(default)]
    pub sender_agent_provider: String,
    #[serde(default)]
    pub sender_agent_model: String,
    #[serde(default = "default_delivery_status")]
    pub delivery_status: String,
    #[serde(default)]
    pub delivered_peers: Vec<String>,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateTalkChannelReq {
    pub name: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default = "default_channel_kind")]
    pub kind: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub linked_folder_uri: String,
    #[serde(default)]
    pub participants: Vec<String>,
    #[serde(default)]
    pub meeting_notes: String,
    #[serde(default = "default_target_type_room")]
    pub target_type: String,
    #[serde(default)]
    pub target_id: String,
    #[serde(default)]
    pub target_label: String,
    #[serde(default)]
    pub target_meta: serde_json::Value,
    #[serde(default)]
    pub visibility: Option<String>,
    #[serde(default)]
    pub created_by_device: String,
    #[serde(default)]
    pub created_by_sub: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateTalkChannelReq {
    pub name: Option<String>,
    pub topic: Option<String>,
    pub kind: Option<String>,
    pub project_id: Option<String>,
    pub linked_folder_uri: Option<String>,
    pub participants: Option<Vec<String>>,
    pub meeting_notes: Option<String>,
    pub whiteboard_strokes: Option<Vec<serde_json::Value>>,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub target_label: Option<String>,
    pub target_meta: Option<serde_json::Value>,
    pub visibility: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateTalkMessageReq {
    pub sender: String,
    #[serde(default = "default_msg_kind")]
    pub kind: String,
    pub body: String,
    #[serde(default)]
    pub translated_body: String,
    #[serde(default = "default_lang_hu")]
    pub lang: String,
    #[serde(default)]
    pub attachment_uri: String,
    #[serde(default)]
    pub attachment_name: String,
    #[serde(default = "default_sender_type_user")]
    pub sender_type: String,
    #[serde(default)]
    pub sender_skillpass_id: String,
    #[serde(default)]
    pub sender_avatar_url: String,
    #[serde(default)]
    pub sender_email: String,
    #[serde(default)]
    pub sender_verified: bool,
    #[serde(default)]
    pub sender_device_id: String,
    #[serde(default)]
    pub sender_device_name: String,
    #[serde(default)]
    pub sender_device_os: String,
    #[serde(default)]
    pub sender_agent_id: String,
    #[serde(default)]
    pub sender_agent_provider: String,
    #[serde(default)]
    pub sender_agent_model: String,
    #[serde(default)]
    pub attachments: Vec<TalkAttachmentDto>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ConvertTalkReq {
    pub target: String, // "project" | "task"
    pub title: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertTalkResultDto {
    pub target: String,
    pub project: Option<ProjectDto>,
    pub task: Option<ProjectTaskDto>,
}

fn default_channel_kind() -> String {
    "channel".to_string()
}
fn default_msg_kind() -> String {
    "text".to_string()
}
fn default_lang_hu() -> String {
    "hu".to_string()
}

// =========================================================================
// RemotePass / NodePass, SharePass, ContactsPass, TicketsPass DTOs
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteHostDto {
    pub id: String,
    pub name: String,
    pub peer_id: String,
    pub host_os: String,
    pub endpoint_url: String,
    pub access_pin: String,
    pub unattended_enabled: bool,
    pub kind: String,
    pub notes: String,
    pub last_seen_ms: u64,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertRemoteHostReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub peer_id: String,
    #[serde(default)]
    pub host_os: String,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default)]
    pub access_pin: String,
    #[serde(default)]
    pub unattended_enabled: bool,
    #[serde(default = "default_remote_kind")]
    pub kind: String,
    #[serde(default)]
    pub notes: String,
}

fn default_remote_kind() -> String {
    "desktop".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareLinkDto {
    pub id: String,
    pub slug: String,
    pub target_uri: String,
    pub target_name: String,
    pub permission: String,
    pub password_hint: String,
    pub expires_at_ms: u64,
    pub download_count: u64,
    pub max_downloads: u64,
    pub public_url: String,
    pub created_by: String,
    pub revoked: bool,
    pub created_at_ms: u64,
    #[serde(default)]
    pub cloud_published: bool,
    #[serde(default)]
    pub cloud_token: String,
    #[serde(default)]
    pub cloud_error: String,
    #[serde(default)]
    pub require_skillpass_login: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateShareLinkReq {
    pub target_uri: String,
    #[serde(default)]
    pub target_name: String,
    #[serde(default = "default_share_perm")]
    pub permission: String,
    #[serde(default)]
    pub password_hint: String,
    #[serde(default)]
    pub expires_in_hours: u64,
    #[serde(default)]
    pub max_downloads: u64,
    #[serde(default = "default_share_publish_cloud")]
    pub publish_cloud: bool,
    #[serde(default)]
    pub require_skillpass_login: bool,
}

fn default_share_publish_cloud() -> bool {
    true
}

fn default_share_perm() -> String {
    "download".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactDto {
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
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertContactReq {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub company: String,
    #[serde(default = "default_role_tag")]
    pub role_tag: String,
    #[serde(default)]
    pub skillpass_id: String,
    #[serde(default)]
    pub notes: String,
}

fn default_role_tag() -> String {
    "colleague".to_string()
}

pub fn default_device_color() -> String {
    "#1d6fe0".to_string()
}

pub fn sanitize_device_color(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        trimmed.to_string()
    } else {
        default_device_color()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceLoginRecordDto {
    pub user_sub: String,
    #[serde(default)]
    pub user_name: String,
    #[serde(default)]
    pub user_email: String,
    #[serde(default)]
    pub last_seen_ms: u64,
    #[serde(default)]
    pub is_owner: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DeviceDirectoryDto {
    pub id: String,
    pub device_name: String,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default = "default_device_color")]
    pub color: String,
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub peer_id: String,
    #[serde(default)]
    pub remote_node_id: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub owner_sub: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub owner_email: String,
    #[serde(default)]
    pub logged_in_users: Vec<DeviceLoginRecordDto>,
    #[serde(default)]
    pub last_seen_ms: u64,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub physical_location: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_company_id: String,
    #[serde(default)]
    pub allowed_contact_ids: Vec<String>,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DeviceCustomizationReq {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub physical_location: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub owner_company_id: String,
    #[serde(default)]
    pub allowed_contact_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TicketDto {
    pub id: String,
    pub title: String,
    pub category: String,
    pub priority: String,
    pub status: String,
    pub body: String,
    pub external_url: String,
    pub created_by: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTicketReq {
    pub title: String,
    #[serde(default = "default_ticket_cat")]
    pub category: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub external_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateTicketReq {
    pub title: Option<String>,
    pub category: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
    pub body: Option<String>,
    pub external_url: Option<String>,
}

// =========================================================================
// AgentPass & SkillPass.space Full Cloud Snapshot DTOs
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDto {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub kind: String,
    pub endpoint_url: String,
    pub model_name: String,
    pub binary_path: String,
    pub status: String,
    pub capabilities: Vec<String>,
    pub notes: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAgentReq {
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    #[serde(default = "default_agent_kind")]
    pub kind: String,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default, alias = "model")]
    pub model_name: String,
    #[serde(default, alias = "command")]
    pub binary_path: String,
    #[serde(default = "default_agent_status")]
    pub status: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentSessionDto {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub provider: String,
    pub project_id: String,
    pub task_id: String,
    pub talk_channel_id: String,
    pub title: String,
    pub status: String,
    pub prompt: String,
    pub response_text: String,
    pub ingested_tasks: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateAgentSessionReq {
    pub agent_id: String,
    pub agent_name: String,
    pub provider: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub talk_channel_id: String,
    pub title: String,
    #[serde(default = "default_active")]
    pub status: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub response_text: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateAgentSessionReq {
    pub status: Option<String>,
    pub response_text: Option<String>,
    pub talk_channel_id: Option<String>,
    pub ingested_tasks: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DriveCloudMetaDto {
    pub id: String,
    pub hardware_fingerprint: String,
    pub fingerprint_confidence: String,
    pub generic_bridge_warning: bool,
    pub volume_uuid: String,
    pub manufacturer: String,
    pub model: String,
    pub serial_masked: String,
    pub bus_type: String,
    pub is_removable: bool,
    pub label: String,
    pub last_mount_path: String,
    pub fs_type: String,
    pub total_bytes: u64,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub last_device_name: String,
    pub last_user_sub: String,
    pub last_user_label: String,
    pub cloud_sync_opt_in: bool,
    pub share_policy: DriveSharePolicy,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub physical_location: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub structure_entries: Vec<crate::DriveStructureEntryDto>,
}

fn default_true_snap() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotExportMask {
    pub projects: bool,
    pub talkpass: bool,
    pub contacts: bool,
    pub drives: bool,
    pub agents: bool,
    pub remote_hosts: bool,
    pub shares_tickets: bool,
    #[serde(default = "default_true_snap")]
    pub notes: bool,
    #[serde(default = "default_true_snap")]
    pub automations: bool,
    #[serde(default = "default_true_snap")]
    pub clipboard_items: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncTombstoneDto {
    pub entity_type: String,
    pub entity_id: String,
    pub state: String, // "trashed" | "purged"
    pub deleted_at_ms: u64,
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub payload_json: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SuperAppSnapshotDto {
    #[serde(default)]
    pub projects: Option<Vec<ProjectDto>>,
    #[serde(default)]
    pub talk_channels: Option<Vec<TalkChannelDto>>,
    #[serde(default)]
    pub talk_messages: Option<Vec<TalkMessageDto>>,
    #[serde(default)]
    pub contacts: Option<Vec<ContactDto>>,
    #[serde(default)]
    pub drives: Option<Vec<DriveCloudMetaDto>>,
    #[serde(default)]
    pub agents: Option<Vec<AgentDto>>,
    #[serde(default)]
    pub agent_sessions: Option<Vec<AgentSessionDto>>,
    #[serde(default)]
    pub remote_hosts: Option<Vec<RemoteHostDto>>,
    #[serde(default)]
    pub share_links: Option<Vec<ShareLinkDto>>,
    #[serde(default)]
    pub tickets: Option<Vec<TicketDto>>,
    #[serde(default)]
    pub devices: Option<Vec<DeviceDirectoryDto>>,
    #[serde(default)]
    pub notes: Option<Vec<crate::NoteDto>>,
    #[serde(default)]
    pub automations: Option<Vec<crate::AutomationDto>>,
    #[serde(default)]
    pub clipboard_items: Option<Vec<crate::ClipboardItemDto>>,
    #[serde(default)]
    pub tombstones: Option<Vec<SyncTombstoneDto>>,
    #[serde(default)]
    pub recordpass_notes: Option<Vec<crate::RecordPassNoteDto>>,
    #[serde(default)]
    pub recordpass_meetings: Option<Vec<crate::RecordPassMeetingDto>>,
    #[serde(default)]
    pub recordpass_dictionary: Option<Vec<crate::RecordPassDictionaryDto>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SnapshotImportStats {
    pub projects_imported: usize,
    pub talk_channels_imported: usize,
    pub talk_messages_imported: usize,
    pub contacts_imported: usize,
    pub drives_imported: usize,
    pub agents_imported: usize,
    pub agent_sessions_imported: usize,
    pub remote_hosts_imported: usize,
    pub share_links_imported: usize,
    pub tickets_imported: usize,
    #[serde(default)]
    pub devices_imported: usize,
    #[serde(default)]
    pub notes_imported: usize,
    #[serde(default)]
    pub automations_imported: usize,
    #[serde(default)]
    pub clipboard_items_imported: usize,
    #[serde(default)]
    pub tombstones_applied: usize,
    #[serde(default)]
    pub recordpass_imported: usize,
}

fn default_agent_kind() -> String {
    "cli".to_string()
}

fn default_talk_visibility() -> String {
    "public".to_string()
}

fn normalize_talk_visibility(raw: Option<&str>, target_type: &str, meta: &serde_json::Value) -> String {
    if target_type != "room" && !target_type.is_empty() {
        return "private".to_string();
    }
    if let Some(v) = raw.map(|s| s.trim().to_ascii_lowercase()) {
        if v == "private" {
            return "private".to_string();
        }
        if v == "public" {
            return "public".to_string();
        }
    }
    if meta
        .get("visibility")
        .and_then(|v| v.as_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("private"))
    {
        return "private".to_string();
    }
    "public".to_string()
}

fn default_agent_status() -> String {
    "configured".to_string()
}

fn default_ticket_cat() -> String {
    "support".to_string()
}

fn generate_pin() -> String {
    let mut rng = rand::rng();
    let num: u32 = rng.random_range(100_000..1_000_000);
    num.to_string()
}

fn generate_slug() -> String {
    const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let mut rng = rand::rng();
    let mut out = String::with_capacity(8);
    for _ in 0..8 {
        let idx = rng.random_range(0..ALPHABET.len());
        out.push(ALPHABET[idx] as char);
    }
    out
}

fn sanitize_slug_name(raw: &str) -> String {
    let s: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if s.is_empty() {
        generate_slug()
    } else {
        s
    }
}

fn validate_project_parent(
    conn: &Connection,
    project_id: Option<&str>,
    parent_id: &str,
) -> Result<()> {
    let pid = parent_id.trim();
    if pid.is_empty() {
        return Ok(());
    }
    if let Some(self_id) = project_id
        && pid == self_id
    {
        bail!("A projekt nem lehet saját maga alprojektje.");
    }
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM projects WHERE id=?1",
        params![pid],
        |r| r.get(0),
    )?;
    if exists == 0 {
        bail!("Parent project {pid} not found");
    }
    if let Some(self_id) = project_id {
        let mut cursor = pid.to_string();
        let mut hops = 0usize;
        while !cursor.is_empty() && hops < 64 {
            hops += 1;
            let next: Option<String> = conn
                .query_row(
                    "SELECT parent_id FROM projects WHERE id=?1",
                    params![&cursor],
                    |r| r.get(0),
                )
                .optional()?;
            let next_id = next.unwrap_or_default();
            if next_id.is_empty() {
                break;
            }
            if next_id == self_id {
                bail!("Ciklikus alprojekt hierarchia nem engedélyezett.");
            }
            cursor = next_id;
        }
    }
    Ok(())
}

fn sanitize_boards_or_default(boards: Vec<KanbanBoardDto>) -> Vec<KanbanBoardDto> {
    let cleaned: Vec<KanbanBoardDto> = boards
        .into_iter()
        .filter(|b| !b.name.trim().is_empty() && !b.columns.is_empty())
        .collect();
    if cleaned.is_empty() {
        default_kanban_boards()
    } else {
        cleaned
    }
}

impl VaultManager {
    // =====================================================================
    // ProjectPass CRUD
    // =====================================================================

    fn read_project_by_id(&self, conn: &Connection, id: &str) -> Result<Option<ProjectDto>> {
        let row = conn
            .query_row(
                "SELECT id, name, description, status, color, tags_json, owner_email,
                        client_name, owner_name, start_date, due_date, budget, priority, repository_url, members_json,
                        parent_id, department, boards_json,
                        created_at_ms, updated_at_ms
                 FROM projects WHERE id = ?1",
                params![id],
                |r| {
                    let tags_raw: String = r.get(5)?;
                    let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
                    let members_raw: String = r.get(14)?;
                    let members: Vec<String> = serde_json::from_str(&members_raw).unwrap_or_default();
                    let parent_id: String = r.get(15)?;
                    let department: String = r.get(16)?;
                    let boards_raw: String = r.get(17)?;
                    let boards: Vec<KanbanBoardDto> =
                        serde_json::from_str(&boards_raw).unwrap_or_default();
                    Ok((
                        (
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            tags,
                            r.get::<_, String>(6)?,
                        ),
                        (
                            r.get::<_, String>(7)?,
                            r.get::<_, String>(8)?,
                            r.get::<_, String>(9)?,
                            r.get::<_, String>(10)?,
                            r.get::<_, String>(11)?,
                            r.get::<_, String>(12)?,
                            r.get::<_, String>(13)?,
                            members,
                        ),
                        (parent_id, department, boards),
                        r.get::<_, i64>(18)? as u64,
                        r.get::<_, i64>(19)? as u64,
                    ))
                },
            )
            .optional()?;

        let Some((
            (id, name, description, status, color, tags, owner_email),
            (client_name, owner_name, start_date, due_date, budget, priority, repository_url, members),
            (parent_id, department, raw_boards),
            created_at_ms,
            updated_at_ms,
        )) = row
        else {
            return Ok(None);
        };

        let boards = sanitize_boards_or_default(raw_boards);
        let fallback_board_id = boards
            .first()
            .map(|b| b.id.clone())
            .unwrap_or_else(default_board_id);

        let mut f_stmt = conn.prepare(
            "SELECT id, project_id, label, uri, kind, drive_id, machine_name, created_at_ms
             FROM project_folders WHERE project_id = ?1 ORDER BY created_at_ms ASC",
        )?;
        let folders = f_stmt
            .query_map(params![&id], |r| {
                Ok(ProjectFolderDto {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    label: r.get(2)?,
                    uri: r.get(3)?,
                    kind: r.get(4)?,
                    drive_id: r.get(5)?,
                    machine_name: r.get(6)?,
                    created_at_ms: r.get::<_, i64>(7)? as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut t_stmt = conn.prepare(
            "SELECT id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms,
                    assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id
             FROM project_tasks WHERE project_id = ?1 ORDER BY updated_at_ms DESC",
        )?;
        let tasks = t_stmt
            .query_map(params![&id], |r| {
                let raw_bid: String = r.get(2)?;
                let board_id = if raw_bid.trim().is_empty() {
                    fallback_board_id.clone()
                } else {
                    raw_bid
                };
                let chk_raw: String = r.get(11)?;
                let checklist: Vec<TaskChecklistItemDto> =
                    serde_json::from_str(&chk_raw).unwrap_or_default();
                let att_raw: String = r.get(12)?;
                let attachments: Vec<TaskAttachmentDto> =
                    serde_json::from_str(&att_raw).unwrap_or_default();
                let raw_ak: String = r.get::<_, String>(16).unwrap_or_default();
                Ok(ProjectTaskDto {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    board_id,
                    parent_task_id: r.get::<_, String>(3).unwrap_or_default(),
                    title: r.get(4)?,
                    description: r.get(5)?,
                    status: r.get(6)?,
                    priority: r.get(7)?,
                    assignee: r.get(8)?,
                    assignee_kind: if raw_ak.trim().is_empty() { "human".to_string() } else { raw_ak },
                    executor_agent_id: r.get::<_, String>(17).unwrap_or_default(),
                    fallback_agent_id: r.get::<_, String>(18).unwrap_or_default(),
                    active_session_id: r.get::<_, String>(19).unwrap_or_default(),
                    worktree_branch: r.get::<_, String>(20).unwrap_or_default(),
                    accountable_human_id: r.get::<_, String>(21).unwrap_or_default(),
                    reviewer_human_id: r.get::<_, String>(22).unwrap_or_default(),
                    reporter_human_id: r.get::<_, String>(23).unwrap_or_default(),
                    due_date: r.get(9)?,
                    folder_uri: r.get(10)?,
                    checklist,
                    attachments,
                    source_ref: r.get(13)?,
                    created_at_ms: r.get::<_, i64>(14)? as u64,
                    updated_at_ms: r.get::<_, i64>(15)? as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(Some(ProjectDto {
            id,
            name,
            description,
            status,
            color,
            tags,
            owner_email,
            client_name,
            owner_name,
            start_date,
            due_date,
            budget,
            priority,
            repository_url,
            members,
            parent_id,
            department,
            boards,
            created_at_ms,
            updated_at_ms,
            folders,
            tasks,
        }))
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare("SELECT id FROM projects ORDER BY updated_at_ms DESC")?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(p) = self.read_project_by_id(&conn, &id)? {
                out.push(p);
            }
        }
        Ok(out)
    }

    pub fn create_project(&self, req: CreateProjectReq) -> Result<ProjectDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Project name cannot be empty");
        }
        let id = format!("prj_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let owner = if req.owner_email.trim().is_empty() {
            self.get_skillpass_auth().account_email
        } else {
            req.owner_email.trim().to_string()
        };
        let parent_id = req.parent_id.trim().to_string();
        let department = req.department.trim().to_string();
        let boards = sanitize_boards_or_default(req.boards);
        let tags_json = serde_json::to_string(&req.tags)?;
        let members_json = serde_json::to_string(&req.members)?;
        let boards_json = serde_json::to_string(&boards)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        validate_project_parent(&conn, None, &parent_id)?;
        conn.execute(
            "INSERT INTO projects (id, name, description, status, color, tags_json, owner_email, client_name, owner_name, start_date, due_date, budget, priority, repository_url, members_json, parent_id, department, boards_json, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
            params![
                &id,
                &name,
                req.description,
                req.status,
                req.color,
                &tags_json,
                &owner,
                req.client_name,
                req.owner_name,
                req.start_date,
                req.due_date,
                req.budget,
                req.priority,
                req.repository_url,
                &members_json,
                &parent_id,
                &department,
                &boards_json,
                now as i64,
                now as i64,
            ],
        )?;
        self.read_project_by_id(&conn, &id)?
            .context("Created project missing")
    }

    pub fn update_project(&self, id: &str, req: UpdateProjectReq) -> Result<ProjectDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let existing = self
            .read_project_by_id(&conn, id)?
            .with_context(|| format!("Project {id} not found"))?;
        let name = req
            .name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(existing.name);
        let description = req.description.unwrap_or(existing.description);
        let status = req.status.unwrap_or(existing.status);
        let color = req.color.unwrap_or(existing.color);
        let tags = req.tags.unwrap_or(existing.tags);
        let owner_email = req.owner_email.unwrap_or(existing.owner_email);
        let client_name = req.client_name.unwrap_or(existing.client_name);
        let owner_name = req.owner_name.unwrap_or(existing.owner_name);
        let start_date = req.start_date.unwrap_or(existing.start_date);
        let due_date = req.due_date.unwrap_or(existing.due_date);
        let budget = req.budget.unwrap_or(existing.budget);
        let priority = req.priority.unwrap_or(existing.priority);
        let repository_url = req.repository_url.unwrap_or(existing.repository_url);
        let members = req.members.unwrap_or(existing.members);
        let parent_id = match req.parent_id {
            Some(p) => {
                let clean = p.trim().to_string();
                validate_project_parent(&conn, Some(id), &clean)?;
                clean
            }
            None => existing.parent_id,
        };
        let department = req
            .department
            .map(|d| d.trim().to_string())
            .unwrap_or(existing.department);
        let boards = match req.boards {
            Some(b) => {
                let valid: Vec<KanbanBoardDto> = b
                    .into_iter()
                    .filter(|brd| !brd.name.trim().is_empty() && !brd.columns.is_empty())
                    .collect();
                if valid.is_empty() {
                    bail!("At least one Kanban board with one column is required");
                }
                valid
            }
            None => existing.boards,
        };
        let now = now_unix_ms();
        conn.execute(
            "UPDATE projects SET name=?1, description=?2, status=?3, color=?4, tags_json=?5, owner_email=?6, client_name=?7, owner_name=?8, start_date=?9, due_date=?10, budget=?11, priority=?12, repository_url=?13, members_json=?14, parent_id=?15, department=?16, boards_json=?17, updated_at_ms=?18 WHERE id=?19",
            params![
                name,
                description,
                status,
                color,
                serde_json::to_string(&tags)?,
                owner_email,
                client_name,
                owner_name,
                start_date,
                due_date,
                budget,
                priority,
                repository_url,
                serde_json::to_string(&members)?,
                parent_id,
                department,
                serde_json::to_string(&boards)?,
                now as i64,
                id,
            ],
        )?;
        self.read_project_by_id(&conn, id)?
            .context("Updated project missing")
    }

    pub fn delete_project(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(proj)) = self.read_project_by_id(&conn, id) {
            let payload = serde_json::to_string(&proj).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(&conn, "project", id, "trashed", &proj.name, &payload);
        }
        let deleted_parent: String = conn
            .query_row(
                "SELECT parent_id FROM projects WHERE id=?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();
        conn.execute(
            "UPDATE projects SET parent_id=?1 WHERE parent_id=?2",
            params![deleted_parent, id],
        )?;
        conn.execute("DELETE FROM project_folders WHERE project_id=?1", params![id])?;
        conn.execute("DELETE FROM project_tasks WHERE project_id=?1", params![id])?;
        let rows = conn.execute("DELETE FROM projects WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn add_project_folder(
        &self,
        project_id: &str,
        req: AddProjectFolderReq,
    ) -> Result<ProjectFolderDto> {
        let uri = req.uri.trim().to_string();
        if uri.is_empty() {
            bail!("Folder URI cannot be empty");
        }
        let label = if req.label.trim().is_empty() {
            uri.clone()
        } else {
            req.label.trim().to_string()
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM projects WHERE id=?1",
            params![project_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            bail!("Project {project_id} not found");
        }
        let id = format!("pf_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        conn.execute(
            "INSERT INTO project_folders (id, project_id, label, uri, kind, drive_id, machine_name, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                &id,
                project_id,
                &label,
                &uri,
                req.kind,
                req.drive_id,
                req.machine_name,
                now as i64
            ],
        )?;
        conn.execute(
            "UPDATE projects SET updated_at_ms=?1 WHERE id=?2",
            params![now as i64, project_id],
        )?;
        Ok(ProjectFolderDto {
            id,
            project_id: project_id.to_string(),
            label,
            uri,
            kind: req.kind,
            drive_id: req.drive_id,
            machine_name: req.machine_name,
            created_at_ms: now,
        })
    }

    pub fn delete_project_folder(&self, project_id: &str, folder_id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let rows = conn.execute(
            "DELETE FROM project_folders WHERE project_id=?1 AND id=?2",
            params![project_id, folder_id],
        )?;
        Ok(rows > 0)
    }

    pub fn create_project_task(
        &self,
        project_id: &str,
        req: CreateProjectTaskReq,
    ) -> Result<ProjectTaskDto> {
        let title = req.title.trim().to_string();
        if title.is_empty() {
            bail!("Task title cannot be empty");
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM projects WHERE id=?1",
            params![project_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            bail!("Project {project_id} not found");
        }
        let id = format!("tsk_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let board_id = if req.board_id.trim().is_empty() {
            let boards_raw: String = conn
                .query_row(
                    "SELECT boards_json FROM projects WHERE id=?1",
                    params![project_id],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            let boards: Vec<KanbanBoardDto> = serde_json::from_str(&boards_raw).unwrap_or_default();
            boards
                .first()
                .map(|b| b.id.clone())
                .unwrap_or_else(default_board_id)
        } else {
            req.board_id.trim().to_string()
        };
        let chk_json = serde_json::to_string(&req.checklist)?;
        let att_json = serde_json::to_string(&req.attachments)?;
        let parent_task_id = req.parent_task_id.trim().to_string();
        let assignee_kind = match req.assignee_kind.trim().to_ascii_lowercase().as_str() {
            "agent" => "agent".to_string(),
            "squad" => "squad".to_string(),
            _ => "human".to_string(),
        };
        let executor_agent_id = req.executor_agent_id.trim().to_string();
        let fallback_agent_id = req.fallback_agent_id.trim().to_string();
        let active_session_id = req.active_session_id.trim().to_string();
        let worktree_branch = req.worktree_branch.trim().to_string();
        let accountable_human_id = req.accountable_human_id.trim().to_string();
        let reviewer_human_id = req.reviewer_human_id.trim().to_string();
        let reporter_human_id = req.reporter_human_id.trim().to_string();
        conn.execute(
            "INSERT INTO project_tasks (id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms, assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
            params![
                &id,
                project_id,
                &board_id,
                &parent_task_id,
                &title,
                req.description,
                req.status,
                req.priority,
                req.assignee,
                req.due_date,
                req.folder_uri,
                &chk_json,
                &att_json,
                req.source_ref,
                now as i64,
                now as i64,
                &assignee_kind,
                &executor_agent_id,
                &fallback_agent_id,
                &active_session_id,
                &worktree_branch,
                &accountable_human_id,
                &reviewer_human_id,
                &reporter_human_id,
            ],
        )?;
        conn.execute(
            "UPDATE projects SET updated_at_ms=?1 WHERE id=?2",
            params![now as i64, project_id],
        )?;
        Ok(ProjectTaskDto {
            id,
            project_id: project_id.to_string(),
            board_id,
            parent_task_id,
            title,
            description: req.description,
            status: req.status,
            priority: req.priority,
            assignee: req.assignee,
            assignee_kind,
            executor_agent_id,
            fallback_agent_id,
            active_session_id,
            worktree_branch,
            accountable_human_id,
            reviewer_human_id,
            reporter_human_id,
            due_date: req.due_date,
            folder_uri: req.folder_uri,
            checklist: req.checklist,
            attachments: req.attachments,
            source_ref: req.source_ref,
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_project_task(
        &self,
        project_id: &str,
        task_id: &str,
        req: UpdateProjectTaskReq,
    ) -> Result<ProjectTaskDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let cur = conn
            .query_row(
                "SELECT id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms,
                        assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id
                 FROM project_tasks WHERE project_id=?1 AND id=?2",
                params![project_id, task_id],
                |r| {
                    let chk_raw: String = r.get(11)?;
                    let att_raw: String = r.get(12)?;
                    let raw_ak: String = r.get::<_, String>(16).unwrap_or_default();
                    Ok(ProjectTaskDto {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        board_id: r.get(2)?,
                        parent_task_id: r.get::<_, String>(3).unwrap_or_default(),
                        title: r.get(4)?,
                        description: r.get(5)?,
                        status: r.get(6)?,
                        priority: r.get(7)?,
                        assignee: r.get(8)?,
                        assignee_kind: if raw_ak.trim().is_empty() { "human".to_string() } else { raw_ak },
                        executor_agent_id: r.get::<_, String>(17).unwrap_or_default(),
                        fallback_agent_id: r.get::<_, String>(18).unwrap_or_default(),
                        active_session_id: r.get::<_, String>(19).unwrap_or_default(),
                        worktree_branch: r.get::<_, String>(20).unwrap_or_default(),
                        accountable_human_id: r.get::<_, String>(21).unwrap_or_default(),
                        reviewer_human_id: r.get::<_, String>(22).unwrap_or_default(),
                        reporter_human_id: r.get::<_, String>(23).unwrap_or_default(),
                        due_date: r.get(9)?,
                        folder_uri: r.get(10)?,
                        checklist: serde_json::from_str(&chk_raw).unwrap_or_default(),
                        attachments: serde_json::from_str(&att_raw).unwrap_or_default(),
                        source_ref: r.get(13)?,
                        created_at_ms: r.get::<_, i64>(14)? as u64,
                        updated_at_ms: r.get::<_, i64>(15)? as u64,
                    })
                },
            )
            .optional()?
            .with_context(|| format!("Task {task_id} not found in project {project_id}"))?;

        let now = now_unix_ms();
        let next_assignee_kind = match req.assignee_kind.as_deref() {
            Some(v) => match v.trim().to_ascii_lowercase().as_str() {
                "agent" => "agent".to_string(),
                "squad" => "squad".to_string(),
                _ => "human".to_string(),
            },
            None => cur.assignee_kind,
        };
        let updated = ProjectTaskDto {
            id: cur.id,
            project_id: cur.project_id,
            board_id: req
                .board_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(cur.board_id),
            parent_task_id: req
                .parent_task_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.parent_task_id),
            title: req
                .title
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(cur.title),
            description: req.description.unwrap_or(cur.description),
            status: req.status.unwrap_or(cur.status),
            priority: req.priority.unwrap_or(cur.priority),
            assignee: req.assignee.unwrap_or(cur.assignee),
            assignee_kind: next_assignee_kind,
            executor_agent_id: req
                .executor_agent_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.executor_agent_id),
            fallback_agent_id: req
                .fallback_agent_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.fallback_agent_id),
            active_session_id: req
                .active_session_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.active_session_id),
            worktree_branch: req
                .worktree_branch
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.worktree_branch),
            accountable_human_id: req
                .accountable_human_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.accountable_human_id),
            reviewer_human_id: req
                .reviewer_human_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.reviewer_human_id),
            reporter_human_id: req
                .reporter_human_id
                .map(|s| s.trim().to_string())
                .unwrap_or(cur.reporter_human_id),
            due_date: req.due_date.unwrap_or(cur.due_date),
            folder_uri: req.folder_uri.unwrap_or(cur.folder_uri),
            checklist: req.checklist.unwrap_or(cur.checklist),
            attachments: req.attachments.unwrap_or(cur.attachments),
            source_ref: req.source_ref.unwrap_or(cur.source_ref),
            created_at_ms: cur.created_at_ms,
            updated_at_ms: now,
        };
        conn.execute(
            "UPDATE project_tasks SET board_id=?1, parent_task_id=?2, title=?3, description=?4, status=?5, priority=?6, assignee=?7, due_date=?8, folder_uri=?9, checklist_json=?10, attachments_json=?11, source_ref=?12, updated_at_ms=?13, assignee_kind=?14, executor_agent_id=?15, fallback_agent_id=?16, active_session_id=?17, worktree_branch=?18, accountable_human_id=?19, reviewer_human_id=?20, reporter_human_id=?21 WHERE project_id=?22 AND id=?23",
            params![
                &updated.board_id,
                &updated.parent_task_id,
                &updated.title,
                &updated.description,
                &updated.status,
                &updated.priority,
                &updated.assignee,
                &updated.due_date,
                &updated.folder_uri,
                serde_json::to_string(&updated.checklist)?,
                serde_json::to_string(&updated.attachments)?,
                &updated.source_ref,
                now as i64,
                &updated.assignee_kind,
                &updated.executor_agent_id,
                &updated.fallback_agent_id,
                &updated.active_session_id,
                &updated.worktree_branch,
                &updated.accountable_human_id,
                &updated.reviewer_human_id,
                &updated.reporter_human_id,
                project_id,
                task_id,
            ],
        )?;
        conn.execute(
            "UPDATE projects SET updated_at_ms=?1 WHERE id=?2",
            params![now as i64, project_id],
        )?;
        Ok(updated)
    }

    pub fn get_project(&self, project_id: &str) -> Result<Option<ProjectDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        self.read_project_by_id(&conn, project_id)
    }

    pub fn get_project_task(&self, task_id: &str) -> Result<Option<ProjectTaskDto>> {
        let needle = task_id.trim();
        if needle.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms,
                    assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id
             FROM project_tasks WHERE id=?1",
            params![needle],
            |r| {
                let chk_json: String = r.get(11)?;
                let att_json: String = r.get(12)?;
                let raw_ak: String = r.get::<_, String>(16).unwrap_or_default();
                Ok(ProjectTaskDto {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    board_id: r.get(2)?,
                    parent_task_id: r.get(3)?,
                    title: r.get(4)?,
                    description: r.get(5)?,
                    status: r.get(6)?,
                    priority: r.get(7)?,
                    assignee: r.get(8)?,
                    assignee_kind: if raw_ak.trim().is_empty() { "human".to_string() } else { raw_ak },
                    executor_agent_id: r.get::<_, String>(17).unwrap_or_default(),
                    fallback_agent_id: r.get::<_, String>(18).unwrap_or_default(),
                    active_session_id: r.get::<_, String>(19).unwrap_or_default(),
                    worktree_branch: r.get::<_, String>(20).unwrap_or_default(),
                    accountable_human_id: r.get::<_, String>(21).unwrap_or_default(),
                    reviewer_human_id: r.get::<_, String>(22).unwrap_or_default(),
                    reporter_human_id: r.get::<_, String>(23).unwrap_or_default(),
                    due_date: r.get(9)?,
                    folder_uri: r.get(10)?,
                    checklist: serde_json::from_str(&chk_json).unwrap_or_default(),
                    attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                    source_ref: r.get(13)?,
                    created_at_ms: r.get::<_, i64>(14)? as u64,
                    updated_at_ms: r.get::<_, i64>(15)? as u64,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn delete_project_task(&self, project_id: &str, task_id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(task)) = conn
            .query_row(
                "SELECT id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms,
                        assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id
                 FROM project_tasks WHERE project_id=?1 AND id=?2",
                params![project_id, task_id],
                |r| {
                    let chk_json: String = r.get(11)?;
                    let att_json: String = r.get(12)?;
                    let raw_ak: String = r.get::<_, String>(16).unwrap_or_default();
                    Ok(ProjectTaskDto {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        board_id: r.get(2)?,
                        parent_task_id: r.get(3)?,
                        title: r.get(4)?,
                        description: r.get(5)?,
                        status: r.get(6)?,
                        priority: r.get(7)?,
                        assignee: r.get(8)?,
                        assignee_kind: if raw_ak.trim().is_empty() { "human".to_string() } else { raw_ak },
                        executor_agent_id: r.get::<_, String>(17).unwrap_or_default(),
                        fallback_agent_id: r.get::<_, String>(18).unwrap_or_default(),
                        active_session_id: r.get::<_, String>(19).unwrap_or_default(),
                        worktree_branch: r.get::<_, String>(20).unwrap_or_default(),
                        accountable_human_id: r.get::<_, String>(21).unwrap_or_default(),
                        reviewer_human_id: r.get::<_, String>(22).unwrap_or_default(),
                        reporter_human_id: r.get::<_, String>(23).unwrap_or_default(),
                        due_date: r.get(9)?,
                        folder_uri: r.get(10)?,
                        checklist: serde_json::from_str(&chk_json).unwrap_or_default(),
                        attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                        source_ref: r.get(13)?,
                        created_at_ms: r.get::<_, i64>(14)? as u64,
                        updated_at_ms: r.get::<_, i64>(15)? as u64,
                    })
                },
            )
            .optional()
        {
            let payload = serde_json::to_string(&task).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(
                &conn,
                "project_task",
                task_id,
                "trashed",
                &task.title,
                &payload,
            );
        }
        let rows = conn.execute(
            "DELETE FROM project_tasks WHERE project_id=?1 AND id=?2",
            params![project_id, task_id],
        )?;
        Ok(rows > 0)
    }

    pub fn find_project_tasks_by_source_ref(&self, source_ref: &str) -> Result<Vec<ProjectTaskDto>> {
        let needle = source_ref.trim();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms,
                    assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id
             FROM project_tasks WHERE source_ref=?1 ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map(params![needle], |r| {
            let chk_json: String = r.get(11)?;
            let att_json: String = r.get(12)?;
            let raw_ak: String = r.get::<_, String>(16).unwrap_or_default();
            Ok(ProjectTaskDto {
                id: r.get(0)?,
                project_id: r.get(1)?,
                board_id: r.get(2)?,
                parent_task_id: r.get(3)?,
                title: r.get(4)?,
                description: r.get(5)?,
                status: r.get(6)?,
                priority: r.get(7)?,
                assignee: r.get(8)?,
                assignee_kind: if raw_ak.trim().is_empty() { "human".to_string() } else { raw_ak },
                executor_agent_id: r.get::<_, String>(17).unwrap_or_default(),
                fallback_agent_id: r.get::<_, String>(18).unwrap_or_default(),
                active_session_id: r.get::<_, String>(19).unwrap_or_default(),
                worktree_branch: r.get::<_, String>(20).unwrap_or_default(),
                accountable_human_id: r.get::<_, String>(21).unwrap_or_default(),
                reviewer_human_id: r.get::<_, String>(22).unwrap_or_default(),
                reporter_human_id: r.get::<_, String>(23).unwrap_or_default(),
                due_date: r.get(9)?,
                folder_uri: r.get(10)?,
                checklist: serde_json::from_str(&chk_json).unwrap_or_default(),
                attachments: serde_json::from_str(&att_json).unwrap_or_default(),
                source_ref: r.get(13)?,
                created_at_ms: r.get::<_, i64>(14)? as u64,
                updated_at_ms: r.get::<_, i64>(15)? as u64,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // =====================================================================
    // TalkPass CRUD, Cross-Machine Sync & Conversion
    // =====================================================================

    fn map_talk_channel(r: &rusqlite::Row<'_>) -> rusqlite::Result<TalkChannelDto> {
        let p_raw: String = r.get(6)?;
        let wb_raw: String = r.get(8)?;
        let meta_raw: String = r.get::<_, String>(14).unwrap_or_else(|_| "{}".to_string());
        let tt: String = r.get::<_, String>(11).unwrap_or_else(|_| "room".to_string());
        let effective_tt = if tt.is_empty() { "room".to_string() } else { tt };
        let meta_val: serde_json::Value =
            serde_json::from_str(&meta_raw).unwrap_or_else(|_| serde_json::json!({}));
        let vis = normalize_talk_visibility(None, &effective_tt, &meta_val);
        Ok(TalkChannelDto {
            id: r.get(0)?,
            name: r.get(1)?,
            topic: r.get(2)?,
            kind: r.get(3)?,
            project_id: r.get(4)?,
            linked_folder_uri: r.get(5)?,
            participants: serde_json::from_str(&p_raw).unwrap_or_default(),
            meeting_notes: r.get(7)?,
            whiteboard_strokes: serde_json::from_str(&wb_raw).unwrap_or_default(),
            created_at_ms: r.get::<_, i64>(9)? as u64,
            updated_at_ms: r.get::<_, i64>(10)? as u64,
            target_type: effective_tt,
            target_id: r.get::<_, String>(12).unwrap_or_default(),
            target_label: r.get::<_, String>(13).unwrap_or_default(),
            target_meta: meta_val,
            visibility: vis,
            created_by_device: r.get::<_, String>(15).unwrap_or_default(),
            created_by_sub: r.get::<_, String>(16).unwrap_or_default(),
        })
    }

    fn map_talk_message(r: &rusqlite::Row<'_>) -> rusqlite::Result<TalkMessageDto> {
        let st: String = r.get::<_, String>(10).unwrap_or_else(|_| "user".to_string());
        let ds: String = r.get::<_, String>(19).unwrap_or_else(|_| "local".to_string());
        let dp_raw: String = r.get::<_, String>(20).unwrap_or_else(|_| "[]".to_string());
        let att_raw: String = r.get::<_, String>(22).unwrap_or_else(|_| "[]".to_string());
        Ok(TalkMessageDto {
            id: r.get(0)?,
            channel_id: r.get(1)?,
            sender: r.get(2)?,
            kind: r.get(3)?,
            body: r.get(4)?,
            translated_body: r.get(5)?,
            lang: r.get(6)?,
            attachment_uri: r.get(7)?,
            attachment_name: r.get(8)?,
            attachments: serde_json::from_str(&att_raw).unwrap_or_default(),
            created_at_ms: r.get::<_, i64>(9)? as u64,
            sender_type: if st.is_empty() { "user".to_string() } else { st },
            sender_skillpass_id: r.get::<_, String>(11).unwrap_or_default(),
            sender_avatar_url: r.get::<_, String>(23).unwrap_or_default(),
            sender_email: r.get::<_, String>(12).unwrap_or_default(),
            sender_verified: r.get::<_, i64>(13).unwrap_or(0) != 0,
            sender_device_id: r.get::<_, String>(14).unwrap_or_default(),
            sender_device_name: r.get::<_, String>(15).unwrap_or_default(),
            sender_device_os: r.get::<_, String>(16).unwrap_or_default(),
            sender_agent_id: r.get::<_, String>(17).unwrap_or_default(),
            sender_agent_provider: r.get::<_, String>(18).unwrap_or_default(),
            sender_agent_model: r.get::<_, String>(21).unwrap_or_default(),
            delivery_status: if ds.is_empty() { "local".to_string() } else { ds },
            delivered_peers: serde_json::from_str(&dp_raw).unwrap_or_default(),
        })
    }

    pub fn list_talk_channels(&self) -> Result<Vec<TalkChannelDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM talk_channels", [], |r| r.get(0))?;
        if count == 0 {
            let now = now_unix_ms();
            let id = "chn_general".to_string();
            conn.execute(
                "INSERT INTO talk_channels (id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms, target_type)
                 VALUES (?1, ?2, ?3, 'channel', '', '', ?4, ?5, '[]', ?6, ?7, 'room')",
                params![
                    &id,
                    "Általános · SkillPass Space",
                    "Csapatkommunikáció, élő hangátírás, fájlmegosztás és whiteboard",
                    serde_json::to_string(&vec!["SkillPass Space"])?,
                    "# Megbeszélés jegyzet\n\n- Kattints a diktálás / hangátírás ikonra a beszélőkhöz kötött jegyzeteléshez.\n- A beszélgetést 1 kattintással ProjectPass projektté vagy feladattá alakíthatod.",
                    now as i64,
                    now as i64,
                ],
            )?;
        }
        let mut stmt = conn.prepare(
            "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                    target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
             FROM talk_channels ORDER BY updated_at_ms DESC",
        )?;
        let out = stmt
            .query_map([], Self::map_talk_channel)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn get_talk_channel(&self, id: &str) -> Result<Option<TalkChannelDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.query_row(
            "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                    target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
             FROM talk_channels WHERE id=?1",
            params![id],
            Self::map_talk_channel,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn create_talk_channel(&self, req: CreateTalkChannelReq) -> Result<TalkChannelDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Channel name cannot be empty");
        }
        let id = format!("chn_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let target_type = if req.target_type.trim().is_empty() {
            "room".to_string()
        } else {
            req.target_type.trim().to_string()
        };
        let mut meta_val = if req.target_meta.is_null() {
            serde_json::json!({})
        } else {
            req.target_meta.clone()
        };
        let vis = normalize_talk_visibility(req.visibility.as_deref(), &target_type, &meta_val);
        if let Some(obj) = meta_val.as_object_mut() {
            obj.insert("visibility".to_string(), serde_json::json!(vis));
        }
        let target_meta_json = serde_json::to_string(&meta_val)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO talk_channels (id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms, target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '[]', ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                &id,
                &name,
                req.topic,
                req.kind,
                req.project_id,
                req.linked_folder_uri,
                serde_json::to_string(&req.participants)?,
                req.meeting_notes,
                now as i64,
                now as i64,
                &target_type,
                req.target_id,
                req.target_label,
                &target_meta_json,
                req.created_by_device,
                req.created_by_sub,
            ],
        )?;
        conn.query_row(
            "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                    target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
             FROM talk_channels WHERE id=?1",
            params![&id],
            Self::map_talk_channel,
        )
        .map_err(Into::into)
    }

    pub fn ensure_direct_talk_channel(
        &self,
        target_type: &str,
        self_key: &str,
        target_key: &str,
        title: &str,
        topic: &str,
        target_label: &str,
        target_meta: serde_json::Value,
        participants: Vec<String>,
        created_by_device: &str,
        created_by_sub: &str,
    ) -> Result<TalkChannelDto> {
        let id = compute_direct_channel_id(target_type, self_key, target_key);
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Some(existing) = conn
            .query_row(
                "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                        target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
                 FROM talk_channels WHERE id=?1",
                params![&id],
                Self::map_talk_channel,
            )
            .optional()?
        {
            return Ok(existing);
        }
        let now = now_unix_ms();
        let meta_json = if target_meta.is_null() {
            "{}".to_string()
        } else {
            serde_json::to_string(&target_meta)?
        };
        let clean_name = if title.trim().is_empty() {
            target_label.to_string()
        } else {
            title.trim().to_string()
        };
        conn.execute(
            "INSERT INTO talk_channels (id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms, target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub)
             VALUES (?1, ?2, ?3, 'direct', '', '', ?4, '', '[]', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                &id,
                &clean_name,
                topic,
                serde_json::to_string(&participants)?,
                now as i64,
                now as i64,
                target_type,
                target_key,
                target_label,
                &meta_json,
                created_by_device,
                created_by_sub,
            ],
        )?;
        conn.query_row(
            "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                    target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
             FROM talk_channels WHERE id=?1",
            params![&id],
            Self::map_talk_channel,
        )
        .map_err(Into::into)
    }

    pub fn update_talk_channel(&self, id: &str, req: UpdateTalkChannelReq) -> Result<TalkChannelDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let cur = conn
            .query_row(
                "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                        target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
                 FROM talk_channels WHERE id=?1",
                params![id],
                Self::map_talk_channel,
            )
            .optional()?
            .with_context(|| format!("Talk channel {id} not found"))?;
        let now = now_unix_ms();
        let next_target_type = req.target_type.unwrap_or(cur.target_type);
        let mut next_meta = req.target_meta.unwrap_or(cur.target_meta);
        if !next_meta.is_object() {
            next_meta = serde_json::json!({});
        }
        let next_vis = normalize_talk_visibility(
            req.visibility.as_deref().or(Some(cur.visibility.as_str())),
            &next_target_type,
            &next_meta,
        );
        if let Some(obj) = next_meta.as_object_mut() {
            obj.insert("visibility".to_string(), serde_json::json!(next_vis));
        }
        let updated = TalkChannelDto {
            id: cur.id,
            name: req
                .name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(cur.name),
            topic: req.topic.unwrap_or(cur.topic),
            kind: req.kind.unwrap_or(cur.kind),
            project_id: req.project_id.unwrap_or(cur.project_id),
            linked_folder_uri: req.linked_folder_uri.unwrap_or(cur.linked_folder_uri),
            participants: req.participants.unwrap_or(cur.participants),
            meeting_notes: req.meeting_notes.unwrap_or(cur.meeting_notes),
            whiteboard_strokes: req.whiteboard_strokes.unwrap_or(cur.whiteboard_strokes),
            target_type: next_target_type,
            target_id: req.target_id.unwrap_or(cur.target_id),
            target_label: req.target_label.unwrap_or(cur.target_label),
            target_meta: next_meta,
            visibility: next_vis,
            created_by_device: cur.created_by_device,
            created_by_sub: cur.created_by_sub,
            created_at_ms: cur.created_at_ms,
            updated_at_ms: now,
        };
        let meta_json = serde_json::to_string(&updated.target_meta)?;
        conn.execute(
            "UPDATE talk_channels SET name=?1, topic=?2, kind=?3, project_id=?4, linked_folder_uri=?5, participants_json=?6, meeting_notes=?7, whiteboard_json=?8, target_type=?9, target_id=?10, target_label=?11, target_meta_json=?12, updated_at_ms=?13 WHERE id=?14",
            params![
                &updated.name,
                &updated.topic,
                &updated.kind,
                &updated.project_id,
                &updated.linked_folder_uri,
                serde_json::to_string(&updated.participants)?,
                &updated.meeting_notes,
                serde_json::to_string(&updated.whiteboard_strokes)?,
                &updated.target_type,
                &updated.target_id,
                &updated.target_label,
                &meta_json,
                now as i64,
                id,
            ],
        )?;
        Ok(updated)
    }

    pub fn delete_talk_channel(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(name)) = conn
            .query_row("SELECT name FROM talk_channels WHERE id=?1", params![id], |r| r.get::<_, String>(0))
            .optional()
        {
            let _ = Self::record_sync_tombstone_conn(&conn, "talk_channel", id, "purged", &name, "");
        }
        conn.execute("DELETE FROM talk_messages WHERE channel_id=?1", params![id])?;
        let rows = conn.execute("DELETE FROM talk_channels WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn list_talk_messages(&self, channel_id: &str) -> Result<Vec<TalkMessageDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                    sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                    sender_agent_id, sender_agent_provider, delivery_status, delivered_peers_json, sender_agent_model, attachments_json, sender_avatar_url
             FROM talk_messages WHERE channel_id=?1 ORDER BY created_at_ms ASC LIMIT 400",
        )?;
        let out = stmt
            .query_map(params![channel_id], Self::map_talk_message)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn list_talk_messages_since(&self, since_ms: u64, limit: usize) -> Result<Vec<TalkMessageDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                    sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                    sender_agent_id, sender_agent_provider, delivery_status, delivered_peers_json, sender_agent_model, attachments_json, sender_avatar_url
             FROM talk_messages WHERE created_at_ms >= ?1 ORDER BY created_at_ms ASC LIMIT ?2",
        )?;
        let out = stmt
            .query_map(params![since_ms as i64, limit.max(1) as i64], Self::map_talk_message)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn add_talk_message(
        &self,
        channel_id: &str,
        req: CreateTalkMessageReq,
    ) -> Result<TalkMessageDto> {
        if req.body.trim().is_empty() && req.attachment_uri.trim().is_empty() {
            bail!("Message body and attachment cannot both be empty");
        }
        let sender = if req.sender.trim().is_empty() {
            "Felhasználó".to_string()
        } else {
            req.sender.trim().to_string()
        };
        let sender_type = if req.sender_type.trim().is_empty() {
            "user".to_string()
        } else {
            req.sender_type.trim().to_string()
        };
        let id = format!("msg_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM talk_channels WHERE id=?1",
            params![channel_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            bail!("Talk channel {channel_id} not found");
        }
        let attachments_json = serde_json::to_string(&req.attachments).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO talk_messages (
                id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                sender_agent_id, sender_agent_provider, sender_agent_model, delivery_status, delivered_peers_json, attachments_json, sender_avatar_url
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, 'local', '[]', ?21, ?22)",
            params![
                &id,
                channel_id,
                &sender,
                &req.kind,
                &req.body,
                &req.translated_body,
                &req.lang,
                &req.attachment_uri,
                &req.attachment_name,
                now as i64,
                &sender_type,
                &req.sender_skillpass_id,
                &req.sender_email,
                if req.sender_verified { 1i64 } else { 0i64 },
                &req.sender_device_id,
                &req.sender_device_name,
                &req.sender_device_os,
                &req.sender_agent_id,
                &req.sender_agent_provider,
                &req.sender_agent_model,
                &attachments_json,
                &req.sender_avatar_url,
            ],
        )?;
        conn.execute(
            "UPDATE talk_channels SET updated_at_ms=?1 WHERE id=?2",
            params![now as i64, channel_id],
        )?;
        Ok(TalkMessageDto {
            id,
            channel_id: channel_id.to_string(),
            sender,
            kind: req.kind,
            body: req.body,
            translated_body: req.translated_body,
            lang: req.lang,
            attachment_uri: req.attachment_uri,
            attachment_name: req.attachment_name,
            attachments: req.attachments,
            sender_type,
            sender_skillpass_id: req.sender_skillpass_id,
            sender_avatar_url: req.sender_avatar_url,
            sender_email: req.sender_email,
            sender_verified: req.sender_verified,
            sender_device_id: req.sender_device_id,
            sender_device_name: req.sender_device_name,
            sender_device_os: req.sender_device_os,
            sender_agent_id: req.sender_agent_id,
            sender_agent_provider: req.sender_agent_provider,
            sender_agent_model: req.sender_agent_model,
            delivery_status: "local".to_string(),
            delivered_peers: Vec::new(),
            created_at_ms: now,
        })
    }

    pub fn update_talk_message_delivery(
        &self,
        msg_id: &str,
        status: &str,
        delivered_peers: &[String],
    ) -> Result<()> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let peers_json = serde_json::to_string(delivered_peers)?;
        conn.execute(
            "UPDATE talk_messages SET delivery_status=?1, delivered_peers_json=?2 WHERE id=?3",
            params![status, &peers_json, msg_id],
        )?;
        Ok(())
    }

    fn upsert_talk_channel_synced_conn(conn: &Connection, ch: &TalkChannelDto) -> Result<bool> {
        let existing = conn
            .query_row(
                "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms,
                        target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub
                 FROM talk_channels WHERE id=?1",
                params![&ch.id],
                Self::map_talk_channel,
            )
            .optional()?;
        if let Some(cur) = existing {
            let is_placeholder = cur.topic == "__sync_placeholder__";
            if !is_placeholder && ch.updated_at_ms <= cur.updated_at_ms {
                return Ok(false);
            }
            let effective_updated = ch.updated_at_ms.max(cur.updated_at_ms);
            let mut merged_parts = cur.participants;
            for p in &ch.participants {
                if !p.trim().is_empty() && !merged_parts.contains(p) {
                    merged_parts.push(p.clone());
                }
            }
            let effective_tt = if ch.target_type.trim().is_empty() {
                &cur.target_type
            } else {
                &ch.target_type
            };
            let mut sync_meta = if ch.target_meta.is_null() {
                cur.target_meta.clone()
            } else {
                ch.target_meta.clone()
            };
            if !sync_meta.is_object() {
                sync_meta = serde_json::json!({});
            }
            let vis = normalize_talk_visibility(Some(ch.visibility.as_str()), effective_tt, &sync_meta);
            if let Some(obj) = sync_meta.as_object_mut() {
                obj.insert("visibility".to_string(), serde_json::json!(vis));
            }
            let meta_json = serde_json::to_string(&sync_meta)?;
            conn.execute(
                "UPDATE talk_channels SET name=?1, topic=?2, kind=?3, project_id=?4, linked_folder_uri=?5, participants_json=?6, meeting_notes=?7, whiteboard_json=?8, updated_at_ms=?9, target_type=?10, target_id=?11, target_label=?12, target_meta_json=?13 WHERE id=?14",
                params![
                    &ch.name,
                    &ch.topic,
                    &ch.kind,
                    &ch.project_id,
                    &ch.linked_folder_uri,
                    serde_json::to_string(&merged_parts)?,
                    if ch.meeting_notes.trim().is_empty() {
                        &cur.meeting_notes
                    } else {
                        &ch.meeting_notes
                    },
                    if ch.whiteboard_strokes.is_empty() {
                        serde_json::to_string(&cur.whiteboard_strokes)?
                    } else {
                        serde_json::to_string(&ch.whiteboard_strokes)?
                    },
                    effective_updated as i64,
                    if ch.target_type.trim().is_empty() { &cur.target_type } else { &ch.target_type },
                    if ch.target_id.trim().is_empty() { &cur.target_id } else { &ch.target_id },
                    if ch.target_label.trim().is_empty() { &cur.target_label } else { &ch.target_label },
                    &meta_json,
                    &ch.id,
                ],
            )?;
            return Ok(true);
        }

        let parts_json = serde_json::to_string(&ch.participants)?;
        let wb_json = serde_json::to_string(&ch.whiteboard_strokes)?;
        let mut ins_meta = if ch.target_meta.is_null() {
            serde_json::json!({})
        } else {
            ch.target_meta.clone()
        };
        if !ins_meta.is_object() {
            ins_meta = serde_json::json!({});
        }
        let vis_ins = normalize_talk_visibility(
            Some(ch.visibility.as_str()),
            if ch.target_type.trim().is_empty() { "room" } else { ch.target_type.as_str() },
            &ins_meta,
        );
        if let Some(obj) = ins_meta.as_object_mut() {
            obj.insert("visibility".to_string(), serde_json::json!(vis_ins));
        }
        let meta_json = serde_json::to_string(&ins_meta)?;
        let tt = if ch.target_type.trim().is_empty() {
            "room"
        } else {
            ch.target_type.as_str()
        };
        conn.execute(
            "INSERT INTO talk_channels (id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms, target_type, target_id, target_label, target_meta_json, created_by_device, created_by_sub)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                &ch.id,
                &ch.name,
                &ch.topic,
                &ch.kind,
                &ch.project_id,
                &ch.linked_folder_uri,
                &parts_json,
                &ch.meeting_notes,
                &wb_json,
                ch.created_at_ms as i64,
                ch.updated_at_ms as i64,
                tt,
                &ch.target_id,
                &ch.target_label,
                &meta_json,
                &ch.created_by_device,
                &ch.created_by_sub,
            ],
        )?;
        Ok(true)
    }

    pub fn upsert_talk_channel_synced(&self, ch: &TalkChannelDto) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Self::upsert_talk_channel_synced_conn(&conn, ch)
    }

    fn upsert_talk_message_synced_conn(conn: &Connection, m: &TalkMessageDto) -> Result<bool> {
        let ch_exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM talk_channels WHERE id=?1",
            params![&m.channel_id],
            |r| r.get(0),
        )?;
        if ch_exists == 0 {
            let fallback_name = if !m.sender_device_name.trim().is_empty()
                && m.channel_id.starts_with("chn_dm_")
            {
                m.sender_device_name.clone()
            } else {
                "Szinkronizált szoba".to_string()
            };
            conn.execute(
                "INSERT OR IGNORE INTO talk_channels (id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms, target_type)
                 VALUES (?1, ?2, '__sync_placeholder__', 'channel', '', '', '[]', '', '[]', ?3, ?3, 'room')",
                params![&m.channel_id, &fallback_name, m.created_at_ms as i64],
            )?;
        }

        let peers_json = serde_json::to_string(&m.delivered_peers)?;
        let sender_type = if m.sender_type.trim().is_empty() {
            "user"
        } else {
            m.sender_type.as_str()
        };
        let delivery = if m.delivery_status.trim().is_empty() {
            "received_p2p"
        } else {
            m.delivery_status.as_str()
        };
        let attachments_json = serde_json::to_string(&m.attachments).unwrap_or_else(|_| "[]".to_string());
        let rows = conn.execute(
            "INSERT OR IGNORE INTO talk_messages (
                id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                sender_agent_id, sender_agent_provider, sender_agent_model, delivery_status, delivered_peers_json, attachments_json, sender_avatar_url
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
            params![
                &m.id,
                &m.channel_id,
                &m.sender,
                &m.kind,
                &m.body,
                &m.translated_body,
                &m.lang,
                &m.attachment_uri,
                &m.attachment_name,
                m.created_at_ms as i64,
                sender_type,
                &m.sender_skillpass_id,
                &m.sender_email,
                if m.sender_verified { 1i64 } else { 0i64 },
                &m.sender_device_id,
                &m.sender_device_name,
                &m.sender_device_os,
                &m.sender_agent_id,
                &m.sender_agent_provider,
                &m.sender_agent_model,
                delivery,
                &peers_json,
                &attachments_json,
                &m.sender_avatar_url,
            ],
        )?;
        if rows > 0 {
            conn.execute(
                "UPDATE talk_channels SET updated_at_ms = MAX(updated_at_ms, ?1) WHERE id=?2",
                params![m.created_at_ms as i64, &m.channel_id],
            )?;
        }
        Ok(rows > 0)
    }

    pub fn upsert_talk_message_synced(&self, msg: &TalkMessageDto) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Self::upsert_talk_message_synced_conn(&conn, msg)
    }

    pub fn find_talk_attachment_by_id(
        &self,
        att_id: &str,
    ) -> Result<Option<(TalkMessageDto, TalkAttachmentDto)>> {
        let clean = att_id.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        let pattern = format!("%\"{clean}\"%");
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                    sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                    sender_agent_id, sender_agent_provider, delivery_status, delivered_peers_json, sender_agent_model, attachments_json, sender_avatar_url
             FROM talk_messages
             WHERE attachments_json LIKE ?1
             ORDER BY created_at_ms DESC
             LIMIT 32",
        )?;
        let rows = stmt
            .query_map(params![&pattern], Self::map_talk_message)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for msg in rows {
            if let Some(att) = msg.attachments.iter().find(|a| a.id == clean).cloned() {
                return Ok(Some((msg, att)));
            }
        }
        Ok(None)
    }

    pub fn convert_talk_channel(
        &self,
        channel_id: &str,
        req: ConvertTalkReq,
    ) -> Result<ConvertTalkResultDto> {
        let chn = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.query_row(
                "SELECT id, name, topic, kind, project_id, linked_folder_uri, participants_json, meeting_notes, whiteboard_json, created_at_ms, updated_at_ms
                 FROM talk_channels WHERE id=?1",
                params![channel_id],
                Self::map_talk_channel,
            )
            .optional()?
            .with_context(|| format!("Talk channel {channel_id} not found"))?
        };
        let msgs = self.list_talk_messages(channel_id)?;

        let mut md = String::new();
        if !chn.topic.trim().is_empty() {
            md.push_str(&format!("## Téma\n{}\n\n", chn.topic));
        }
        if !chn.meeting_notes.trim().is_empty() {
            md.push_str(&format!("## Jegyzetek\n{}\n\n", chn.meeting_notes));
        }
        if !msgs.is_empty() {
            md.push_str("## Beszélgetés & Hangátirat kivonat\n");
            for m in msgs.iter().rev().take(25).collect::<Vec<_>>().into_iter().rev() {
                md.push_str(&format!("- **{}** ({}): {}\n", m.sender, m.kind, m.body));
            }
        }
        let attachments: Vec<TaskAttachmentDto> = msgs
            .iter()
            .filter(|m| !m.attachment_uri.trim().is_empty())
            .map(|m| TaskAttachmentDto {
                name: if m.attachment_name.is_empty() {
                    m.attachment_uri.clone()
                } else {
                    m.attachment_name.clone()
                },
                uri: m.attachment_uri.clone(),
                kind: "talkpass".to_string(),
            })
            .collect();

        let title = req
            .title
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| chn.name.clone());

        if req.target == "task" {
            let target_pid = if let Some(pid) = req.project_id.filter(|s| !s.trim().is_empty()) {
                pid
            } else if !chn.project_id.is_empty() {
                chn.project_id.clone()
            } else {
                let created = self.create_project(CreateProjectReq {
                    name: format!("TalkPass · {}", chn.name),
                    description: chn.topic.clone(),
                    status: "active".to_string(),
                    color: "#7c3aed".to_string(),
                    tags: vec!["talkpass".to_string()],
                    owner_email: String::new(),
                    client_name: String::new(),
                    owner_name: String::new(),
                    start_date: String::new(),
                    due_date: String::new(),
                    budget: String::new(),
                    priority: "medium".to_string(),
                    repository_url: String::new(),
                    members: chn.participants.clone(),
                    ..Default::default()
                })?;
                created.id
            };

            let task = self.create_project_task(
                &target_pid,
                CreateProjectTaskReq {
                    title,
                    description: md,
                    status: "todo".to_string(),
                    priority: "medium".to_string(),
                    assignee: chn.participants.first().cloned().unwrap_or_default(),
                    due_date: String::new(),
                    folder_uri: chn.linked_folder_uri.clone(),
                    checklist: Vec::new(),
                    attachments,
                    source_ref: format!("talkpass:{channel_id}"),
                    ..Default::default()
                },
            )?;
            return Ok(ConvertTalkResultDto {
                target: "task".to_string(),
                project: None,
                task: Some(task),
            });
        }

        let created_project = self.create_project(CreateProjectReq {
            name: title,
            description: md,
            status: "active".to_string(),
            color: "#2563eb".to_string(),
            tags: vec!["talkpass".to_string()],
            owner_email: String::new(),
            client_name: String::new(),
            owner_name: String::new(),
            start_date: String::new(),
            due_date: String::new(),
            budget: String::new(),
            priority: "medium".to_string(),
            repository_url: String::new(),
            members: chn.participants.clone(),
            ..Default::default()
        })?;

        if !chn.linked_folder_uri.trim().is_empty() {
            let _ = self.add_project_folder(
                &created_project.id,
                AddProjectFolderReq {
                    label: "TalkPass mappa".to_string(),
                    uri: chn.linked_folder_uri.clone(),
                    kind: "local".to_string(),
                    drive_id: String::new(),
                    machine_name: String::new(),
                },
            );
        }
        if !attachments.is_empty() {
            let _ = self.create_project_task(
                &created_project.id,
                CreateProjectTaskReq {
                    title: "Megosztott fájlok a megbeszélésből".to_string(),
                    description: "A TalkPass szobából automatikusan csatolt fájlok.".to_string(),
                    status: "todo".to_string(),
                    priority: "medium".to_string(),
                    assignee: String::new(),
                    due_date: String::new(),
                    folder_uri: chn.linked_folder_uri.clone(),
                    checklist: Vec::new(),
                    attachments,
                    source_ref: format!("talkpass:{channel_id}"),
                    ..Default::default()
                },
            );
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE talk_channels SET project_id=?1 WHERE id=?2",
            params![&created_project.id, channel_id],
        )?;
        let full = self.read_project_by_id(&conn, &created_project.id)?;
        Ok(ConvertTalkResultDto {
            target: "project".to_string(),
            project: full,
            task: None,
        })
    }

    // =====================================================================
    // RemotePass / NodePass CRUD
    // =====================================================================

    pub fn list_remote_hosts(&self) -> Result<Vec<RemoteHostDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, peer_id, host_os, endpoint_url, access_pin, unattended_enabled, kind, notes, last_seen_ms, created_at_ms
             FROM remote_hosts ORDER BY created_at_ms DESC",
        )?;
        let out = stmt
            .query_map([], |r| {
                Ok(RemoteHostDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    peer_id: r.get(2)?,
                    host_os: r.get(3)?,
                    endpoint_url: r.get(4)?,
                    access_pin: r.get(5)?,
                    unattended_enabled: r.get::<_, i64>(6)? != 0,
                    kind: r.get(7)?,
                    notes: r.get(8)?,
                    last_seen_ms: r.get::<_, i64>(9)? as u64,
                    created_at_ms: r.get::<_, i64>(10)? as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn upsert_remote_host(&self, req: UpsertRemoteHostReq) -> Result<RemoteHostDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Host name cannot be empty");
        }
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("rmt_{}", Uuid::new_v4().simple()));
        let pin = if req.access_pin.trim().is_empty() {
            generate_pin()
        } else {
            req.access_pin.trim().to_string()
        };
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO remote_hosts (id, name, peer_id, host_os, endpoint_url, access_pin, unattended_enabled, kind, notes, last_seen_ms, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name,
               peer_id=excluded.peer_id,
               host_os=excluded.host_os,
               endpoint_url=excluded.endpoint_url,
               access_pin=excluded.access_pin,
               unattended_enabled=excluded.unattended_enabled,
               kind=excluded.kind,
               notes=excluded.notes,
               last_seen_ms=excluded.last_seen_ms",
            params![
                &id,
                &name,
                req.peer_id,
                req.host_os,
                req.endpoint_url,
                &pin,
                if req.unattended_enabled { 1i64 } else { 0i64 },
                req.kind,
                req.notes,
                now as i64,
                now as i64,
            ],
        )?;
        Ok(RemoteHostDto {
            id,
            name,
            peer_id: req.peer_id,
            host_os: req.host_os,
            endpoint_url: req.endpoint_url,
            access_pin: pin,
            unattended_enabled: req.unattended_enabled,
            kind: req.kind,
            notes: req.notes,
            last_seen_ms: now,
            created_at_ms: now,
        })
    }

    pub fn delete_remote_host(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(name)) = conn
            .query_row("SELECT name FROM remote_hosts WHERE id=?1", params![id], |r| r.get::<_, String>(0))
            .optional()
        {
            let _ = Self::record_sync_tombstone_conn(&conn, "remote_host", id, "purged", &name, "");
        }
        let rows = conn.execute("DELETE FROM remote_hosts WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn rotate_remote_host_pin(&self, id: &str) -> Result<RemoteHostDto> {
        let pin = generate_pin();
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let rows = conn.execute(
            "UPDATE remote_hosts SET access_pin=?1, last_seen_ms=?2 WHERE id=?3",
            params![&pin, now as i64, id],
        )?;
        if rows == 0 {
            bail!("Remote host {id} not found");
        }
        conn.query_row(
            "SELECT id, name, peer_id, host_os, endpoint_url, access_pin, unattended_enabled, kind, notes, last_seen_ms, created_at_ms
             FROM remote_hosts WHERE id=?1",
            params![id],
            |r| {
                Ok(RemoteHostDto {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    peer_id: r.get(2)?,
                    host_os: r.get(3)?,
                    endpoint_url: r.get(4)?,
                    access_pin: r.get(5)?,
                    unattended_enabled: r.get::<_, i64>(6)? != 0,
                    kind: r.get(7)?,
                    notes: r.get(8)?,
                    last_seen_ms: r.get::<_, i64>(9)? as u64,
                    created_at_ms: r.get::<_, i64>(10)? as u64,
                })
            },
        )
        .map_err(Into::into)
    }

    // =====================================================================
    // SharePass CRUD (shr.skillpass.space + local /s/{slug})
    // =====================================================================

    pub fn list_share_links(&self) -> Result<Vec<ShareLinkDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, slug, target_uri, target_name, permission, password_hint, expires_at_ms, download_count, max_downloads, public_url, created_by, revoked, created_at_ms,
                    COALESCE(cloud_published, 0), COALESCE(cloud_token, ''), COALESCE(cloud_error, ''), COALESCE(require_skillpass_login, 0)
             FROM share_links ORDER BY created_at_ms DESC",
        )?;
        let out = stmt
            .query_map([], |r| {
                Ok(ShareLinkDto {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    target_uri: r.get(2)?,
                    target_name: r.get(3)?,
                    permission: r.get(4)?,
                    password_hint: r.get(5)?,
                    expires_at_ms: r.get::<_, i64>(6)? as u64,
                    download_count: r.get::<_, i64>(7)? as u64,
                    max_downloads: r.get::<_, i64>(8)? as u64,
                    public_url: r.get(9)?,
                    created_by: r.get(10)?,
                    revoked: r.get::<_, i64>(11)? != 0,
                    created_at_ms: r.get::<_, i64>(12)? as u64,
                    cloud_published: r.get::<_, i64>(13)? != 0,
                    cloud_token: r.get(14)?,
                    cloud_error: r.get(15)?,
                    require_skillpass_login: r.get::<_, i64>(16)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn get_share_link_by_id(&self, id: &str) -> Result<Option<ShareLinkDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let item = conn
            .query_row(
                "SELECT id, slug, target_uri, target_name, permission, password_hint, expires_at_ms, download_count, max_downloads, public_url, created_by, revoked, created_at_ms,
                        COALESCE(cloud_published, 0), COALESCE(cloud_token, ''), COALESCE(cloud_error, ''), COALESCE(require_skillpass_login, 0)
                 FROM share_links WHERE id=?1",
                params![id],
                |r| {
                    Ok(ShareLinkDto {
                        id: r.get(0)?,
                        slug: r.get(1)?,
                        target_uri: r.get(2)?,
                        target_name: r.get(3)?,
                        permission: r.get(4)?,
                        password_hint: r.get(5)?,
                        expires_at_ms: r.get::<_, i64>(6)? as u64,
                        download_count: r.get::<_, i64>(7)? as u64,
                        max_downloads: r.get::<_, i64>(8)? as u64,
                        public_url: r.get(9)?,
                        created_by: r.get(10)?,
                        revoked: r.get::<_, i64>(11)? != 0,
                        created_at_ms: r.get::<_, i64>(12)? as u64,
                        cloud_published: r.get::<_, i64>(13)? != 0,
                        cloud_token: r.get(14)?,
                        cloud_error: r.get(15)?,
                        require_skillpass_login: r.get::<_, i64>(16)? != 0,
                    })
                },
            )
            .optional()?;
        Ok(item)
    }

    pub fn create_share_link(&self, req: CreateShareLinkReq) -> Result<ShareLinkDto> {
        let uri = req.target_uri.trim().to_string();
        if uri.is_empty() {
            bail!("Target URI cannot be empty");
        }
        let target_name = if req.target_name.trim().is_empty() {
            uri.rsplit(['/', '\\'])
                .next()
                .unwrap_or("file")
                .to_string()
        } else {
            req.target_name.trim().to_string()
        };
        let slug = sanitize_slug_name(&generate_slug());
        let id = format!("shr_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let expires_at_ms = if req.expires_in_hours > 0 {
            now.saturating_add(req.expires_in_hours * 3_600_000)
        } else {
            0
        };
        let public_url = format!("https://shr.skillpass.space/{slug}");
        let created_by = self.get_skillpass_auth().account_email;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO share_links (id, slug, target_uri, target_name, permission, password_hint, expires_at_ms, download_count, max_downloads, public_url, created_by, revoked, created_at_ms, cloud_published, cloud_token, cloud_error, require_skillpass_login)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, 0, ?11, 0, '', '', ?12)",
            params![
                &id,
                &slug,
                &uri,
                &target_name,
                req.permission,
                req.password_hint,
                expires_at_ms as i64,
                req.max_downloads as i64,
                &public_url,
                &created_by,
                now as i64,
                if req.require_skillpass_login { 1i64 } else { 0i64 },
            ],
        )?;
        Ok(ShareLinkDto {
            id,
            slug,
            target_uri: uri,
            target_name,
            permission: req.permission,
            password_hint: req.password_hint,
            expires_at_ms,
            download_count: 0,
            max_downloads: req.max_downloads,
            public_url,
            created_by,
            revoked: false,
            created_at_ms: now,
            cloud_published: false,
            cloud_token: String::new(),
            cloud_error: String::new(),
            require_skillpass_login: req.require_skillpass_login,
        })
    }

    pub fn update_share_cloud_state(
        &self,
        id: &str,
        cloud_published: bool,
        cloud_token: &str,
        public_url: &str,
        cloud_error: &str,
    ) -> Result<Option<ShareLinkDto>> {
        {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            conn.execute(
                "UPDATE share_links SET cloud_published=?1, cloud_token=?2, public_url=?3, cloud_error=?4 WHERE id=?5",
                params![
                    if cloud_published { 1i64 } else { 0i64 },
                    cloud_token,
                    public_url,
                    cloud_error,
                    id,
                ],
            )?;
        }
        self.get_share_link_by_id(id)
    }

    pub fn revoke_share_link(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let rows = conn.execute(
            "UPDATE share_links SET revoked=1 WHERE id=?1",
            params![id],
        )?;
        Ok(rows > 0)
    }

    pub fn resolve_and_increment_share_slug(&self, slug: &str) -> Result<Option<ShareLinkDto>> {
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let item = conn
            .query_row(
                "SELECT id, slug, target_uri, target_name, permission, password_hint, expires_at_ms, download_count, max_downloads, public_url, created_by, revoked, created_at_ms,
                        COALESCE(cloud_published, 0), COALESCE(cloud_token, ''), COALESCE(cloud_error, ''), COALESCE(require_skillpass_login, 0)
                 FROM share_links WHERE slug=?1",
                params![slug],
                |r| {
                    Ok(ShareLinkDto {
                        id: r.get(0)?,
                        slug: r.get(1)?,
                        target_uri: r.get(2)?,
                        target_name: r.get(3)?,
                        permission: r.get(4)?,
                        password_hint: r.get(5)?,
                        expires_at_ms: r.get::<_, i64>(6)? as u64,
                        download_count: r.get::<_, i64>(7)? as u64,
                        max_downloads: r.get::<_, i64>(8)? as u64,
                        public_url: r.get(9)?,
                        created_by: r.get(10)?,
                        revoked: r.get::<_, i64>(11)? != 0,
                        created_at_ms: r.get::<_, i64>(12)? as u64,
                        cloud_published: r.get::<_, i64>(13)? != 0,
                        cloud_token: r.get(14)?,
                        cloud_error: r.get(15)?,
                        require_skillpass_login: r.get::<_, i64>(16)? != 0,
                    })
                },
            )
            .optional()?;

        let Some(mut link) = item else {
            return Ok(None);
        };
        if link.revoked {
            return Ok(None);
        }
        if link.expires_at_ms > 0 && now > link.expires_at_ms {
            return Ok(None);
        }
        if link.max_downloads > 0 && link.download_count >= link.max_downloads {
            return Ok(None);
        }

        conn.execute(
            "UPDATE share_links SET download_count = download_count + 1 WHERE id=?1",
            params![&link.id],
        )?;
        link.download_count += 1;
        Ok(Some(link))
    }

    // =====================================================================
    // ContactsPass CRUD (+ DriveSightings & SkillPass.ID auto-merge)
    // =====================================================================

    pub fn list_contacts(&self) -> Result<Vec<ContactDto>> {
        self.list_contacts_with_options(false)
    }

    pub fn list_contacts_with_options(&self, include_merged: bool) -> Result<Vec<ContactDto>> {
        let auth = self.get_skillpass_auth();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms,
                    COALESCE(merged_into_id, '')
             FROM contacts ORDER BY name ASC",
        )?;
        let rows_all = stmt
            .query_map([], |r| {
                Ok((
                    ContactDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        email: r.get(2)?,
                        phone: r.get(3)?,
                        company: r.get(4)?,
                        role_tag: r.get(5)?,
                        skillpass_id: r.get(6)?,
                        source: r.get(7)?,
                        notes: r.get(8)?,
                        created_at_ms: r.get::<_, i64>(9)? as u64,
                    },
                    r.get::<_, String>(10).unwrap_or_default(),
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        // Include BOTH canonical and merged rows in dedup set so merged synthetic identities
        // (sp_*, drv_*) never reappear as duplicate unmerged rows.
        let mut seen_keys: std::collections::HashSet<String> = rows_all
            .iter()
            .flat_map(|(c, _)| {
                [c.id.to_lowercase(), c.email.to_lowercase(), c.skillpass_id.to_lowercase()]
                    .into_iter()
                    .filter(|s| !s.is_empty())
            })
            .collect();

        let mut out: Vec<ContactDto> = rows_all
            .into_iter()
            .filter(|(_, merged_into)| include_merged || merged_into.trim().is_empty())
            .map(|(c, _)| c)
            .collect();

        if auth.connected && !auth.account_email.trim().is_empty() {
            let key = auth.account_email.to_lowercase();
            let sp_id = format!("sp_{}", auth.subject_id).to_lowercase();
            if !seen_keys.contains(&key) && !seen_keys.contains(&sp_id) {
                seen_keys.insert(key);
                out.push(ContactDto {
                    id: format!("sp_{}", auth.subject_id),
                    name: auth.account_email.split('@').next().unwrap_or(&auth.account_email).to_string(),
                    email: auth.account_email.clone(),
                    phone: String::new(),
                    company: auth.org_id.clone(),
                    role_tag: "colleague".to_string(),
                    skillpass_id: auth.subject_id.clone(),
                    source: "skillpass.id".to_string(),
                    notes: "Saját aktív SkillPass.ID fiók".to_string(),
                    created_at_ms: 0,
                });
            }
        }

        let mut ds_stmt = conn.prepare(
            "SELECT DISTINCT user_sub, user_label, device_name, MAX(seen_at_ms)
             FROM drive_sightings
             WHERE TRIM(user_sub) != '' OR TRIM(user_label) != ''
             GROUP BY user_sub, user_label, device_name
             LIMIT 100",
        )?;
        let sightings = ds_stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? as u64,
            ))
        })?;
        for row in sightings.flatten() {
            let (sub, label, device, seen_ms) = row;
            let k = if !sub.trim().is_empty() {
                sub.trim().to_lowercase()
            } else {
                label.trim().to_lowercase()
            };
            if k.is_empty() || seen_keys.contains(&k) {
                continue;
            }
            seen_keys.insert(k.clone());
            out.push(ContactDto {
                id: format!("drv_{}", k.chars().take(16).collect::<String>()),
                name: if label.trim().is_empty() { sub.clone() } else { label.clone() },
                email: if label.contains('@') { label } else { String::new() },
                phone: String::new(),
                company: device.clone(),
                role_tag: "colleague".to_string(),
                skillpass_id: sub,
                source: "drivepass".to_string(),
                notes: format!("Észlelve meghajtón / gépen: {device}"),
                created_at_ms: seen_ms,
            });
        }

        Ok(out)
    }

    pub fn upsert_contact(&self, req: UpsertContactReq) -> Result<ContactDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Contact name cannot be empty");
        }
        let id = req
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("cnt_{}", Uuid::new_v4().simple()));
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO contacts (id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'manual', ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name,
               email=excluded.email,
               phone=excluded.phone,
               company=excluded.company,
               role_tag=excluded.role_tag,
               skillpass_id=excluded.skillpass_id,
               notes=excluded.notes",
            params![
                &id,
                &name,
                req.email,
                req.phone,
                req.company,
                req.role_tag,
                req.skillpass_id,
                req.notes,
                now as i64,
            ],
        )?;
        Ok(ContactDto {
            id,
            name,
            email: req.email,
            phone: req.phone,
            company: req.company,
            role_tag: req.role_tag,
            skillpass_id: req.skillpass_id,
            source: "manual".to_string(),
            notes: req.notes,
            created_at_ms: now,
        })
    }

    pub fn delete_contact(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(ct)) = conn
            .query_row(
                "SELECT id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms FROM contacts WHERE id=?1",
                params![id],
                |r| {
                    Ok(ContactDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        email: r.get(2)?,
                        phone: r.get(3)?,
                        company: r.get(4)?,
                        role_tag: r.get(5)?,
                        skillpass_id: r.get(6)?,
                        source: r.get(7)?,
                        notes: r.get(8)?,
                        created_at_ms: r.get::<_, i64>(9)? as u64,
                    })
                },
            )
            .optional()
        {
            let payload = serde_json::to_string(&ct).unwrap_or_default();
            let _ = Self::record_sync_tombstone_conn(&conn, "contact", id, "trashed", &ct.name, &payload);
        }
        let rows = conn.execute("DELETE FROM contacts WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    // =====================================================================
    // Devices Directory (ContactsPass SkillPass.ID Grouped Machines)
    // =====================================================================

    fn map_device_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<DeviceDirectoryDto> {
        let users_json: String = r.get(9)?;
        let raw_color: String = r.get(3)?;
        let allowed_json: String = r.get::<_, String>(18).unwrap_or_else(|_| "[]".into());
        Ok(DeviceDirectoryDto {
            id: r.get(0)?,
            device_name: r.get(1)?,
            custom_name: r.get(2)?,
            color: sanitize_device_color(&raw_color),
            os: r.get(4)?,
            peer_id: r.get(5)?,
            owner_sub: r.get(6)?,
            owner_name: r.get(7)?,
            owner_email: r.get(8)?,
            logged_in_users: serde_json::from_str(&users_json).unwrap_or_default(),
            last_seen_ms: r.get::<_, i64>(10)? as u64,
            notes: r.get(11)?,
            updated_at_ms: r.get::<_, i64>(12)? as u64,
            description: r.get::<_, String>(13).unwrap_or_default(),
            physical_location: r.get::<_, String>(14).unwrap_or_default(),
            group_name: r.get::<_, String>(15).unwrap_or_default(),
            owner_contact_id: r.get::<_, String>(16).unwrap_or_default(),
            owner_company_id: r.get::<_, String>(17).unwrap_or_default(),
            allowed_contact_ids: serde_json::from_str(&allowed_json).unwrap_or_default(),
            remote_node_id: r.get::<_, String>(19).unwrap_or_default(),
            app_version: r.get::<_, String>(20).unwrap_or_default(),
        })
    }

    fn merge_device_logins(
        existing: Vec<DeviceLoginRecordDto>,
        incoming: Vec<DeviceLoginRecordDto>,
    ) -> Vec<DeviceLoginRecordDto> {
        let mut by_sub: std::collections::BTreeMap<String, DeviceLoginRecordDto> =
            std::collections::BTreeMap::new();
        for rec in existing.into_iter().chain(incoming) {
            let key = rec.user_sub.trim().to_string();
            if key.is_empty() {
                continue;
            }
            match by_sub.get_mut(&key) {
                Some(prev) => {
                    if rec.last_seen_ms >= prev.last_seen_ms {
                        prev.last_seen_ms = rec.last_seen_ms;
                        if !rec.user_name.trim().is_empty() {
                            prev.user_name = rec.user_name;
                        }
                        if !rec.user_email.trim().is_empty() {
                            prev.user_email = rec.user_email;
                        }
                    }
                    if prev.is_owner.is_none() {
                        prev.is_owner = rec.is_owner;
                    }
                }
                None => {
                    by_sub.insert(
                        key.clone(),
                        DeviceLoginRecordDto {
                            user_sub: key,
                            ..rec
                        },
                    );
                }
            }
        }
        let mut out: Vec<DeviceLoginRecordDto> = by_sub.into_values().collect();
        out.sort_by(|a, b| b.last_seen_ms.cmp(&a.last_seen_ms));
        out
    }

    fn upsert_device_conn(
        conn: &rusqlite::Connection,
        dev: &DeviceDirectoryDto,
        overwrite_customization: bool,
    ) -> Result<DeviceDirectoryDto> {
        let clean_name = dev.device_name.trim().to_string();
        if clean_name.is_empty() && dev.id.trim().is_empty() {
            bail!("Device id or device_name is required");
        }

        let existing: Option<DeviceDirectoryDto> = conn
            .query_row(
                "SELECT id, device_name, custom_name, color, os, peer_id, owner_sub, owner_name, owner_email, logged_in_users_json, last_seen_ms, notes, updated_at_ms, description, physical_location, group_name, owner_contact_id, owner_company_id, allowed_contact_ids_json, remote_node_id, app_version
                 FROM devices WHERE id = ?1 OR (TRIM(?2) != '' AND LOWER(device_name) = LOWER(?2))
                 ORDER BY updated_at_ms DESC LIMIT 1",
                params![dev.id.trim(), &clean_name],
                Self::map_device_row,
            )
            .optional()?;

        let resolved_id = existing
            .as_ref()
            .map(|e| e.id.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                let s = dev.id.trim();
                if s.is_empty() { None } else { Some(s.to_string()) }
            })
            .unwrap_or_else(|| format!("dev_{}", Uuid::new_v4().simple()));

        let now = now_unix_ms();
        let incoming_ts = if dev.updated_at_ms > 0 { dev.updated_at_ms } else { now };
        let use_incoming_custom = match &existing {
            None => true,
            Some(ex) => overwrite_customization || dev.updated_at_ms > ex.updated_at_ms,
        };

        let merged = match existing {
            None => DeviceDirectoryDto {
                id: resolved_id,
                device_name: if clean_name.is_empty() {
                    dev.id.trim().to_string()
                } else {
                    clean_name
                },
                custom_name: dev.custom_name.trim().to_string(),
                color: sanitize_device_color(&dev.color),
                os: dev.os.trim().to_string(),
                peer_id: dev.peer_id.trim().to_string(),
                remote_node_id: dev.remote_node_id.trim().to_string(),
                app_version: dev.app_version.trim().to_string(),
                owner_sub: dev.owner_sub.trim().to_string(),
                owner_name: dev.owner_name.trim().to_string(),
                owner_email: dev.owner_email.trim().to_string(),
                logged_in_users: Self::merge_device_logins(Vec::new(), dev.logged_in_users.clone()),
                last_seen_ms: dev.last_seen_ms.max(now),
                notes: dev.notes.trim().to_string(),
                description: dev.description.trim().to_string(),
                physical_location: dev.physical_location.trim().to_string(),
                group_name: dev.group_name.trim().to_string(),
                owner_contact_id: dev.owner_contact_id.trim().to_string(),
                owner_company_id: dev.owner_company_id.trim().to_string(),
                allowed_contact_ids: dev.allowed_contact_ids.clone(),
                updated_at_ms: incoming_ts,
            },
            Some(ex) => DeviceDirectoryDto {
                id: ex.id.clone(),
                device_name: if clean_name.is_empty() {
                    ex.device_name.clone()
                } else {
                    clean_name
                },
                custom_name: if use_incoming_custom && (!dev.custom_name.trim().is_empty() || overwrite_customization) {
                    dev.custom_name.trim().to_string()
                } else {
                    ex.custom_name.clone()
                },
                color: if use_incoming_custom {
                    sanitize_device_color(&dev.color)
                } else {
                    sanitize_device_color(&ex.color)
                },
                os: if dev.os.trim().is_empty() {
                    ex.os.clone()
                } else {
                    dev.os.trim().to_string()
                },
                peer_id: if dev.peer_id.trim().is_empty() {
                    ex.peer_id.clone()
                } else {
                    dev.peer_id.trim().to_string()
                },
                remote_node_id: if dev.remote_node_id.trim().is_empty() {
                    ex.remote_node_id.clone()
                } else {
                    dev.remote_node_id.trim().to_string()
                },
                app_version: if dev.app_version.trim().is_empty() {
                    ex.app_version.clone()
                } else {
                    dev.app_version.trim().to_string()
                },
                owner_sub: if ex.owner_sub.trim().is_empty() {
                    dev.owner_sub.trim().to_string()
                } else {
                    ex.owner_sub.clone()
                },
                owner_name: if use_incoming_custom && (!dev.owner_name.trim().is_empty() || overwrite_customization) {
                    dev.owner_name.trim().to_string()
                } else if ex.owner_name.trim().is_empty() {
                    dev.owner_name.trim().to_string()
                } else {
                    ex.owner_name.clone()
                },
                owner_email: if ex.owner_email.trim().is_empty() {
                    dev.owner_email.trim().to_string()
                } else {
                    ex.owner_email.clone()
                },
                logged_in_users: Self::merge_device_logins(
                    ex.logged_in_users,
                    dev.logged_in_users.clone(),
                ),
                last_seen_ms: ex.last_seen_ms.max(dev.last_seen_ms),
                notes: if use_incoming_custom && (!dev.notes.trim().is_empty() || overwrite_customization) {
                    dev.notes.trim().to_string()
                } else {
                    ex.notes
                },
                description: if use_incoming_custom && (!dev.description.trim().is_empty() || overwrite_customization) {
                    dev.description.trim().to_string()
                } else {
                    ex.description
                },
                physical_location: if use_incoming_custom && (!dev.physical_location.trim().is_empty() || overwrite_customization) {
                    dev.physical_location.trim().to_string()
                } else {
                    ex.physical_location
                },
                group_name: if use_incoming_custom && (!dev.group_name.trim().is_empty() || overwrite_customization) {
                    dev.group_name.trim().to_string()
                } else {
                    ex.group_name
                },
                owner_contact_id: if use_incoming_custom && (!dev.owner_contact_id.trim().is_empty() || overwrite_customization) {
                    dev.owner_contact_id.trim().to_string()
                } else {
                    ex.owner_contact_id
                },
                owner_company_id: if use_incoming_custom && (!dev.owner_company_id.trim().is_empty() || overwrite_customization) {
                    dev.owner_company_id.trim().to_string()
                } else {
                    ex.owner_company_id
                },
                allowed_contact_ids: if use_incoming_custom && (!dev.allowed_contact_ids.is_empty() || overwrite_customization) {
                    dev.allowed_contact_ids.clone()
                } else {
                    ex.allowed_contact_ids
                },
                updated_at_ms: ex.updated_at_ms.max(incoming_ts),
            },
        };

        let users_json = serde_json::to_string(&merged.logged_in_users)?;
        let allowed_json = serde_json::to_string(&merged.allowed_contact_ids)?;
        conn.execute(
            "INSERT OR REPLACE INTO devices (id, device_name, custom_name, color, os, peer_id, owner_sub, owner_name, owner_email, logged_in_users_json, last_seen_ms, notes, updated_at_ms, description, physical_location, group_name, owner_contact_id, owner_company_id, allowed_contact_ids_json, remote_node_id, app_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
            params![
                &merged.id,
                &merged.device_name,
                &merged.custom_name,
                &merged.color,
                &merged.os,
                &merged.peer_id,
                &merged.owner_sub,
                &merged.owner_name,
                &merged.owner_email,
                &users_json,
                merged.last_seen_ms as i64,
                &merged.notes,
                merged.updated_at_ms as i64,
                &merged.description,
                &merged.physical_location,
                &merged.group_name,
                &merged.owner_contact_id,
                &merged.owner_company_id,
                &allowed_json,
                &merged.remote_node_id,
                &merged.app_version,
            ],
        )?;
        Ok(merged)
    }

    pub fn list_devices(&self) -> Result<Vec<DeviceDirectoryDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, device_name, custom_name, color, os, peer_id, owner_sub, owner_name, owner_email, logged_in_users_json, last_seen_ms, notes, updated_at_ms, description, physical_location, group_name, owner_contact_id, owner_company_id, allowed_contact_ids_json, remote_node_id, app_version
             FROM devices ORDER BY last_seen_ms DESC, device_name ASC",
        )?;
        let rows = stmt.query_map([], Self::map_device_row)?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }

    pub fn upsert_device(&self, dev: &DeviceDirectoryDto) -> Result<DeviceDirectoryDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Self::upsert_device_conn(&conn, dev, false)
    }

    pub fn update_device_details(&self, req: &DeviceCustomizationReq) -> Result<DeviceDirectoryDto> {
        let now = now_unix_ms();
        let dto = DeviceDirectoryDto {
            id: req.id.trim().to_string(),
            device_name: req.device_name.trim().to_string(),
            custom_name: req.custom_name.trim().to_string(),
            color: sanitize_device_color(&req.color),
            os: String::new(),
            peer_id: String::new(),
            remote_node_id: String::new(),
            app_version: String::new(),
            owner_sub: String::new(),
            owner_name: req.owner_name.trim().to_string(),
            owner_email: String::new(),
            logged_in_users: Vec::new(),
            last_seen_ms: now,
            notes: req.notes.trim().to_string(),
            description: req.description.trim().to_string(),
            physical_location: req.physical_location.trim().to_string(),
            group_name: req.group_name.trim().to_string(),
            owner_contact_id: req.owner_contact_id.trim().to_string(),
            owner_company_id: req.owner_company_id.trim().to_string(),
            allowed_contact_ids: req.allowed_contact_ids.clone(),
            updated_at_ms: now,
        };
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Self::upsert_device_conn(&conn, &dto, true)
    }

    pub fn update_device_customization(
        &self,
        id: &str,
        device_name: &str,
        custom_name: &str,
        color: &str,
        notes: &str,
    ) -> Result<DeviceDirectoryDto> {
        self.update_device_details(&DeviceCustomizationReq {
            id: id.to_string(),
            device_name: device_name.to_string(),
            custom_name: custom_name.to_string(),
            color: color.to_string(),
            notes: notes.to_string(),
            ..Default::default()
        })
    }

    // =====================================================================
    // TicketsPass CRUD
    // =====================================================================

    pub fn list_tickets(&self) -> Result<Vec<TicketDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, title, category, priority, status, body, external_url, created_by, created_at_ms, updated_at_ms
             FROM tickets ORDER BY updated_at_ms DESC",
        )?;
        let out = stmt
            .query_map([], |r| {
                Ok(TicketDto {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    category: r.get(2)?,
                    priority: r.get(3)?,
                    status: r.get(4)?,
                    body: r.get(5)?,
                    external_url: r.get(6)?,
                    created_by: r.get(7)?,
                    created_at_ms: r.get::<_, i64>(8)? as u64,
                    updated_at_ms: r.get::<_, i64>(9)? as u64,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(out)
    }

    pub fn create_ticket(&self, req: CreateTicketReq) -> Result<TicketDto> {
        let title = req.title.trim().to_string();
        if title.is_empty() {
            bail!("Ticket title cannot be empty");
        }
        let id = format!("tkt_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let auth = self.get_skillpass_auth();
        let ext_url = if !req.external_url.trim().is_empty() {
            req.external_url
        } else if auth.connected {
            "https://skillpass.id/hu/account/tickets/add".to_string()
        } else {
            "https://github.com/superskiller/skillpass-space/issues/new".to_string()
        };
        let created_by = auth.account_email;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO tickets (id, title, category, priority, status, body, external_url, created_by, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6, ?7, ?8, ?9)",
            params![
                &id,
                &title,
                req.category,
                req.priority,
                req.body,
                &ext_url,
                &created_by,
                now as i64,
                now as i64,
            ],
        )?;
        Ok(TicketDto {
            id,
            title,
            category: req.category,
            priority: req.priority,
            status: "open".to_string(),
            body: req.body,
            external_url: ext_url,
            created_by,
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_ticket(&self, id: &str, req: UpdateTicketReq) -> Result<TicketDto> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let cur = conn
            .query_row(
                "SELECT id, title, category, priority, status, body, external_url, created_by, created_at_ms, updated_at_ms
                 FROM tickets WHERE id=?1",
                params![id],
                |r| {
                    Ok(TicketDto {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        category: r.get(2)?,
                        priority: r.get(3)?,
                        status: r.get(4)?,
                        body: r.get(5)?,
                        external_url: r.get(6)?,
                        created_by: r.get(7)?,
                        created_at_ms: r.get::<_, i64>(8)? as u64,
                        updated_at_ms: r.get::<_, i64>(9)? as u64,
                    })
                },
            )
            .optional()?
            .with_context(|| format!("Ticket {id} not found"))?;
        let now = now_unix_ms();
        let updated = TicketDto {
            id: cur.id,
            title: req
                .title
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(cur.title),
            category: req.category.unwrap_or(cur.category),
            priority: req.priority.unwrap_or(cur.priority),
            status: req.status.unwrap_or(cur.status),
            body: req.body.unwrap_or(cur.body),
            external_url: req.external_url.unwrap_or(cur.external_url),
            created_by: cur.created_by,
            created_at_ms: cur.created_at_ms,
            updated_at_ms: now,
        };
        conn.execute(
            "UPDATE tickets SET title=?1, category=?2, priority=?3, status=?4, body=?5, external_url=?6, updated_at_ms=?7 WHERE id=?8",
            params![
                &updated.title,
                &updated.category,
                &updated.priority,
                &updated.status,
                &updated.body,
                &updated.external_url,
                now as i64,
                id,
            ],
        )?;
        Ok(updated)
    }

    pub fn delete_ticket(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(title)) = conn
            .query_row("SELECT title FROM tickets WHERE id=?1", params![id], |r| r.get::<_, String>(0))
            .optional()
        {
            let _ = Self::record_sync_tombstone_conn(&conn, "ticket", id, "purged", &title, "");
        }
        let rows = conn.execute("DELETE FROM tickets WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    // =====================================================================
    // Catalog Helper for File Security & Redundancy Inspection
    // =====================================================================

    pub fn catalog_copy_summary(&self, blake3_hex: &str) -> Result<(u32, RedundancyLevel, bool)> {
        if blake3_hex.trim().is_empty() {
            return Ok((0, RedundancyLevel::Unknown, false));
        }
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT v.id, v.is_cloud
             FROM entries e
             JOIN volumes v ON v.id = e.volume_id
             WHERE e.blake3 = ?1",
        )?;
        let mut vols = 0u32;
        let mut has_cloud = false;
        let rows = stmt.query_map(params![blake3_hex], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0))
        })?;
        for row in rows.flatten() {
            vols += 1;
            if row.1 {
                has_cloud = true;
            }
        }
        let level = if vols >= 3 && has_cloud {
            RedundancyLevel::GreenThreePlus
        } else if vols >= 2 || has_cloud {
            RedundancyLevel::YellowTwoCopies
        } else if vols == 1 {
            RedundancyLevel::RedOneCopy
        } else {
            RedundancyLevel::Unknown
        };
        Ok((vols, level, has_cloud))
    }

    // =====================================================================
    // AgentPass CRUD (CLI Agents, Local Ollama / MLX, External MCP)
    // =====================================================================

    pub fn list_agents(&self) -> Result<Vec<AgentDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, provider, kind, endpoint_url, model_name, binary_path, status, capabilities_json, notes, created_at_ms, updated_at_ms
             FROM agents ORDER BY updated_at_ms DESC, name ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let caps_json: String = r.get(8)?;
            Ok(AgentDto {
                id: r.get(0)?,
                name: r.get(1)?,
                provider: r.get(2)?,
                kind: r.get(3)?,
                endpoint_url: r.get(4)?,
                model_name: r.get(5)?,
                binary_path: r.get(6)?,
                status: r.get(7)?,
                capabilities: serde_json::from_str(&caps_json).unwrap_or_default(),
                notes: r.get(9)?,
                created_at_ms: r.get::<_, i64>(10)? as u64,
                updated_at_ms: r.get::<_, i64>(11)? as u64,
            })
        })?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }

    pub fn get_agent(&self, id: &str) -> Result<Option<AgentDto>> {
        let items = self.list_agents()?;
        Ok(items.into_iter().find(|a| a.id == id))
    }

    pub fn upsert_agent(&self, req: UpsertAgentReq) -> Result<AgentDto> {
        let name = req.name.trim().to_string();
        if name.is_empty() {
            bail!("Az agent neve kötelező.");
        }
        let id = req
            .id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("agt_{}", Uuid::new_v4().simple()));
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let created_existing: Option<i64> = conn
            .query_row(
                "SELECT created_at_ms FROM agents WHERE id=?1",
                params![&id],
                |r| r.get(0),
            )
            .optional()?;
        let created_at = created_existing.map(|v| v as u64).unwrap_or(now);
        let caps_json = serde_json::to_string(&req.capabilities)?;
        conn.execute(
            "INSERT OR REPLACE INTO agents (id, name, provider, kind, endpoint_url, model_name, binary_path, status, capabilities_json, notes, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                &id,
                &name,
                &req.provider,
                &req.kind,
                &req.endpoint_url,
                &req.model_name,
                &req.binary_path,
                &req.status,
                &caps_json,
                &req.notes,
                created_at as i64,
                now as i64,
            ],
        )?;
        Ok(AgentDto {
            id,
            name,
            provider: req.provider,
            kind: req.kind,
            endpoint_url: req.endpoint_url,
            model_name: req.model_name,
            binary_path: req.binary_path,
            status: req.status,
            capabilities: req.capabilities,
            notes: req.notes,
            created_at_ms: created_at,
            updated_at_ms: now,
        })
    }

    pub fn delete_agent(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Ok(Some(name)) = conn
            .query_row("SELECT name FROM agents WHERE id=?1", params![id], |r| r.get::<_, String>(0))
            .optional()
        {
            let _ = Self::record_sync_tombstone_conn(&conn, "agent", id, "purged", &name, "");
        }
        let rows = conn.execute("DELETE FROM agents WHERE id=?1", params![id])?;
        Ok(rows > 0)
    }

    pub fn list_agent_sessions(&self, project_id: Option<&str>) -> Result<Vec<AgentSessionDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let sql = if project_id.is_some() {
            "SELECT id, agent_id, agent_name, provider, project_id, task_id, talk_channel_id, title, status, prompt, response_text, ingested_tasks_json, created_at_ms, updated_at_ms
             FROM agent_sessions WHERE project_id=?1 ORDER BY updated_at_ms DESC"
        } else {
            "SELECT id, agent_id, agent_name, provider, project_id, task_id, talk_channel_id, title, status, prompt, response_text, ingested_tasks_json, created_at_ms, updated_at_ms
             FROM agent_sessions ORDER BY updated_at_ms DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row| -> rusqlite::Result<AgentSessionDto> {
            let ing_json: String = r.get(11)?;
            Ok(AgentSessionDto {
                id: r.get(0)?,
                agent_id: r.get(1)?,
                agent_name: r.get(2)?,
                provider: r.get(3)?,
                project_id: r.get(4)?,
                task_id: r.get(5)?,
                talk_channel_id: r.get(6)?,
                title: r.get(7)?,
                status: r.get(8)?,
                prompt: r.get(9)?,
                response_text: r.get(10)?,
                ingested_tasks: serde_json::from_str(&ing_json).unwrap_or_default(),
                created_at_ms: r.get::<_, i64>(12)? as u64,
                updated_at_ms: r.get::<_, i64>(13)? as u64,
            })
        };
        let rows = if let Some(pid) = project_id {
            stmt.query_map(params![pid], map_row)?
                .filter_map(std::result::Result::ok)
                .collect()
        } else {
            stmt.query_map([], map_row)?
                .filter_map(std::result::Result::ok)
                .collect()
        };
        Ok(rows)
    }

    pub fn get_agent_session(&self, id: &str) -> Result<Option<AgentSessionDto>> {
        let items = self.list_agent_sessions(None)?;
        Ok(items.into_iter().find(|s| s.id == id))
    }

    pub fn create_agent_session(&self, req: CreateAgentSessionReq) -> Result<AgentSessionDto> {
        let id = format!("ags_{}", Uuid::new_v4().simple());
        let now = now_unix_ms();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "INSERT INTO agent_sessions (id, agent_id, agent_name, provider, project_id, task_id, talk_channel_id, title, status, prompt, response_text, ingested_tasks_json, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, '[]', ?12, ?13)",
            params![
                &id,
                &req.agent_id,
                &req.agent_name,
                &req.provider,
                &req.project_id,
                &req.task_id,
                &req.talk_channel_id,
                &req.title,
                &req.status,
                &req.prompt,
                &req.response_text,
                now as i64,
                now as i64,
            ],
        )?;
        Ok(AgentSessionDto {
            id,
            agent_id: req.agent_id,
            agent_name: req.agent_name,
            provider: req.provider,
            project_id: req.project_id,
            task_id: req.task_id,
            talk_channel_id: req.talk_channel_id,
            title: req.title,
            status: req.status,
            prompt: req.prompt,
            response_text: req.response_text,
            ingested_tasks: Vec::new(),
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_agent_session(&self, id: &str, req: UpdateAgentSessionReq) -> Result<AgentSessionDto> {
        let cur = self
            .get_agent_session(id)?
            .with_context(|| format!("Agent session {id} not found"))?;
        let now = now_unix_ms();
        let updated = AgentSessionDto {
            id: cur.id,
            agent_id: cur.agent_id,
            agent_name: cur.agent_name,
            provider: cur.provider,
            project_id: cur.project_id,
            task_id: cur.task_id,
            talk_channel_id: req.talk_channel_id.unwrap_or(cur.talk_channel_id),
            title: cur.title,
            status: req.status.unwrap_or(cur.status),
            prompt: cur.prompt,
            response_text: req.response_text.unwrap_or(cur.response_text),
            ingested_tasks: req.ingested_tasks.unwrap_or(cur.ingested_tasks),
            created_at_ms: cur.created_at_ms,
            updated_at_ms: now,
        };
        let ing_json = serde_json::to_string(&updated.ingested_tasks)?;
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        conn.execute(
            "UPDATE agent_sessions SET status=?1, response_text=?2, talk_channel_id=?3, ingested_tasks_json=?4, updated_at_ms=?5 WHERE id=?6",
            params![
                &updated.status,
                &updated.response_text,
                &updated.talk_channel_id,
                &ing_json,
                now as i64,
                id,
            ],
        )?;
        Ok(updated)
    }

    // =====================================================================
    // Single-Source-of-Truth Cloud Snapshot Export / Import (skillpass.space)
    // =====================================================================

    pub fn export_superapp_snapshot(&self, mask: &SnapshotExportMask) -> Result<SuperAppSnapshotDto> {
        let projects = if mask.projects {
            Some(self.list_projects()?)
        } else {
            None
        };
        let (talk_channels, talk_messages) = if mask.talkpass {
            let channels = self.list_talk_channels()?;
            let mut all_msgs = Vec::new();
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, channel_id, sender, kind, body, translated_body, lang, attachment_uri, attachment_name, created_at_ms,
                        sender_type, sender_skillpass_id, sender_email, sender_verified, sender_device_id, sender_device_name, sender_device_os,
                        sender_agent_id, sender_agent_provider, delivery_status, delivered_peers_json, sender_agent_model, attachments_json, sender_avatar_url
                 FROM talk_messages ORDER BY created_at_ms ASC",
            )?;
            let rows = stmt.query_map([], Self::map_talk_message)?;
            for row in rows.flatten() {
                all_msgs.push(row);
            }
            (Some(channels), Some(all_msgs))
        } else {
            (None, None)
        };
        let contacts = if mask.contacts {
            Some(self.list_contacts()?)
        } else {
            None
        };
        let drives = if mask.drives {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let mut stmt = conn.prepare(
                "SELECT id, hardware_fingerprint, fingerprint_confidence, generic_bridge_warning, volume_uuid, manufacturer, model, serial_masked, bus_type, is_removable, label, last_mount_path, fs_type, total_bytes, first_seen_ms, last_seen_ms, last_device_name, last_user_sub, last_user_label, cloud_sync_opt_in, share_policy_json, custom_name, color, description, physical_location, group_name, owner_contact_id, owner_name
                 FROM drives ORDER BY last_seen_ms DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                let id: String = r.get(0)?;
                let pol_json: String = r.get(20)?;
                Ok((id, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)? != 0, r.get::<_, String>(4)?, r.get::<_, String>(5)?, r.get::<_, String>(6)?, r.get::<_, String>(7)?, r.get::<_, String>(8)?, r.get::<_, i64>(9)? != 0, r.get::<_, String>(10)?, r.get::<_, String>(11)?, r.get::<_, String>(12)?, r.get::<_, i64>(13)? as u64, r.get::<_, i64>(14)? as u64, r.get::<_, i64>(15)? as u64, r.get::<_, String>(16)?, r.get::<_, String>(17)?, r.get::<_, String>(18)?, r.get::<_, i64>(19)? != 0, pol_json, r.get::<_, String>(21).unwrap_or_default(), r.get::<_, String>(22).unwrap_or_default(), r.get::<_, String>(23).unwrap_or_default(), r.get::<_, String>(24).unwrap_or_default(), r.get::<_, String>(25).unwrap_or_default(), r.get::<_, String>(26).unwrap_or_default(), r.get::<_, String>(27).unwrap_or_default()))
            })?;
            let raw_rows: Vec<_> = rows.filter_map(std::result::Result::ok).collect();
            drop(stmt);
            drop(conn);
            let mut out_drives = Vec::with_capacity(raw_rows.len());
            for (
                id,
                hardware_fingerprint,
                fingerprint_confidence,
                generic_bridge_warning,
                volume_uuid,
                manufacturer,
                model,
                serial_masked,
                bus_type,
                is_removable,
                label,
                last_mount_path,
                fs_type,
                total_bytes,
                first_seen_ms,
                last_seen_ms,
                last_device_name,
                last_user_sub,
                last_user_label,
                cloud_sync_opt_in,
                pol_json,
                custom_name,
                color,
                description,
                physical_location,
                group_name,
                owner_contact_id,
                owner_name,
            ) in raw_rows
            {
                let share_policy: DriveSharePolicy =
                    serde_json::from_str(&pol_json).unwrap_or_default();
                let structure_entries =
                    if cloud_sync_opt_in || share_policy.normalized_drive_mode() != "off" {
                        self.list_drive_structure_entries(&id, 5000)
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    };
                out_drives.push(DriveCloudMetaDto {
                    id,
                    hardware_fingerprint,
                    fingerprint_confidence,
                    generic_bridge_warning,
                    volume_uuid,
                    manufacturer,
                    model,
                    serial_masked,
                    bus_type,
                    is_removable,
                    label,
                    last_mount_path,
                    fs_type,
                    total_bytes,
                    first_seen_ms,
                    last_seen_ms,
                    last_device_name,
                    last_user_sub,
                    last_user_label,
                    cloud_sync_opt_in,
                    share_policy,
                    custom_name,
                    color,
                    description,
                    physical_location,
                    group_name,
                    owner_contact_id,
                    owner_name,
                    structure_entries,
                });
            }
            Some(out_drives)
        } else {
            None
        };
        let (agents, agent_sessions) = if mask.agents {
            (
                Some(self.list_agents()?),
                Some(self.list_agent_sessions(None)?),
            )
        } else {
            (None, None)
        };
        let remote_hosts = if mask.remote_hosts {
            Some(self.list_remote_hosts()?)
        } else {
            None
        };
        let (share_links, tickets) = if mask.shares_tickets {
            (Some(self.list_share_links()?), Some(self.list_tickets()?))
        } else {
            (None, None)
        };
        let devices = if mask.contacts || mask.drives {
            Some(self.list_devices()?)
        } else {
            None
        };
        let notes = if mask.notes {
            Some(self.list_notes()?)
        } else {
            None
        };
        let automations = if mask.automations {
            Some(self.list_automations()?)
        } else {
            None
        };
        let clipboard_items = if mask.clipboard_items {
            Some(sanitize_clipboard_items_for_cloud(
                self.list_clipboard_items()?,
            ))
        } else {
            None
        };
        let tombstones = {
            let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            let cutoff = now_unix_ms().saturating_sub(90 * 24 * 60 * 60 * 1000) as i64;
            let _ = conn.execute(
                "DELETE FROM sync_tombstones WHERE state = 'purged' AND deleted_at_ms < ?1",
                params![cutoff],
            );
            let mut stmt = conn.prepare(
                "SELECT entity_type, entity_id, state, deleted_at_ms, device_id, title, payload_json
                 FROM sync_tombstones
                 WHERE state = 'trashed' OR deleted_at_ms >= ?1
                 ORDER BY deleted_at_ms DESC LIMIT 2000",
            )?;
            let rows = stmt.query_map(params![cutoff], |r| {
                Ok(SyncTombstoneDto {
                    entity_type: r.get(0)?,
                    entity_id: r.get(1)?,
                    state: r.get(2)?,
                    deleted_at_ms: r.get::<_, i64>(3)? as u64,
                    device_id: r.get(4)?,
                    title: r.get(5)?,
                    payload_json: r.get(6)?,
                })
            })?;
            Some(rows.filter_map(Result::ok).collect::<Vec<_>>())
        };
        let (recordpass_notes, recordpass_meetings, recordpass_dictionary) = if mask.notes {
            (
                self.list_recordpass_notes("", false).ok(),
                self.list_recordpass_meetings("", false).ok(),
                self.list_recordpass_dictionary("", true).ok(),
            )
        } else {
            (None, None, None)
        };

        Ok(SuperAppSnapshotDto {
            projects,
            talk_channels,
            talk_messages,
            contacts,
            drives,
            agents,
            agent_sessions,
            remote_hosts,
            share_links,
            tickets,
            devices,
            notes,
            automations,
            clipboard_items,
            tombstones,
            recordpass_notes,
            recordpass_meetings,
            recordpass_dictionary,
        })
    }

    pub fn import_superapp_snapshot(&self, snap: &SuperAppSnapshotDto) -> Result<SnapshotImportStats> {
        let mut stats = SnapshotImportStats::default();
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;

        // PHASE 1: Merge incoming tombstones FIRST and purge superseded active rows!
        if let Some(tombstones) = &snap.tombstones {
            for tb in tombstones {
                let existing: Option<(i64, String)> = conn
                    .query_row(
                        "SELECT deleted_at_ms, state FROM sync_tombstones WHERE entity_type=?1 AND entity_id=?2",
                        params![&tb.entity_type, &tb.entity_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let win_incoming = match existing {
                    None => true,
                    Some((local_ts, ref local_state)) => {
                        (tb.deleted_at_ms as i64) > local_ts
                            || ((tb.deleted_at_ms as i64) == local_ts
                                && tb.state == "purged"
                                && local_state != "purged")
                    }
                };
                if win_incoming {
                    conn.execute(
                        "INSERT INTO sync_tombstones (entity_type, entity_id, state, deleted_at_ms, device_id, title, payload_json)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                         ON CONFLICT(entity_type, entity_id) DO UPDATE SET
                           state=excluded.state,
                           deleted_at_ms=excluded.deleted_at_ms,
                           device_id=excluded.device_id,
                           title=excluded.title,
                           payload_json=excluded.payload_json",
                        params![
                            &tb.entity_type,
                            &tb.entity_id,
                            &tb.state,
                            tb.deleted_at_ms as i64,
                            &tb.device_id,
                            &tb.title,
                            if tb.state == "purged" { "" } else { tb.payload_json.as_str() },
                        ],
                    )?;
                }
                let effective_ts = existing
                    .as_ref()
                    .map(|(lt, _)| (*lt).max(tb.deleted_at_ms as i64))
                    .unwrap_or(tb.deleted_at_ms as i64);
                if Self::apply_tombstone_delete_conn(&conn, &tb.entity_type, &tb.entity_id, effective_ts) {
                    stats.tombstones_applied += 1;
                }
            }
        }

        if let Some(projects) = &snap.projects {
            for p in projects {
                if Self::is_superseded_by_tombstone_conn(&conn, "project", &p.id, p.updated_at_ms as i64) {
                    continue;
                }
                // LWW merge: only overwrite project row if incoming updated_at_ms >= local updated_at_ms
                let existing_proj_ts: Option<i64> = conn
                    .query_row(
                        "SELECT updated_at_ms FROM projects WHERE id = ?1",
                        params![&p.id],
                        |r| r.get(0),
                    )
                    .ok();
                let should_update_proj = existing_proj_ts
                    .map(|ts| (p.updated_at_ms as i64) >= ts)
                    .unwrap_or(true);
                if should_update_proj {
                    let tags_json = serde_json::to_string(&p.tags)?;
                    let members_json = serde_json::to_string(&p.members)?;
                    let boards_json = serde_json::to_string(&sanitize_boards_or_default(p.boards.clone()))?;
                    conn.execute(
                        "INSERT OR REPLACE INTO projects (id, name, description, status, color, tags_json, owner_email, client_name, owner_name, start_date, due_date, budget, priority, repository_url, members_json, parent_id, department, boards_json, created_at_ms, updated_at_ms)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
                        params![
                            &p.id, &p.name, &p.description, &p.status, &p.color, &tags_json, &p.owner_email,
                            &p.client_name, &p.owner_name, &p.start_date, &p.due_date, &p.budget, &p.priority,
                            &p.repository_url, &members_json, &p.parent_id, &p.department, &boards_json,
                            p.created_at_ms as i64, p.updated_at_ms as i64
                        ],
                    )?;
                    stats.projects_imported += 1;
                }
                for f in &p.folders {
                    conn.execute(
                        "INSERT OR IGNORE INTO project_folders (id, project_id, label, uri, kind, drive_id, machine_name, created_at_ms)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            &f.id, &p.id, &f.label, &f.uri, &f.kind, &f.drive_id, &f.machine_name,
                            f.created_at_ms as i64
                        ],
                    )?;
                }
                for t in &p.tasks {
                    if Self::is_superseded_by_tombstone_conn(&conn, "project_task", &t.id, t.updated_at_ms as i64) {
                        continue;
                    }
                    // LWW merge per task so Win + Mac task edits union cleanly without losing newer updates
                    let existing_task_ts: Option<i64> = conn
                        .query_row(
                            "SELECT updated_at_ms FROM project_tasks WHERE id = ?1",
                            params![&t.id],
                            |r| r.get(0),
                        )
                        .ok();
                    if existing_task_ts.is_some_and(|ts| (t.updated_at_ms as i64) < ts) {
                        continue;
                    }
                    let chk_json = serde_json::to_string(&t.checklist)?;
                    let att_json = serde_json::to_string(&t.attachments)?;
                    let bid = if t.board_id.trim().is_empty() {
                        "default".to_string()
                    } else {
                        t.board_id.clone()
                    };
                    let ak = if t.assignee_kind.trim().is_empty() {
                        "human"
                    } else {
                        t.assignee_kind.trim()
                    };
                    conn.execute(
                        "INSERT OR REPLACE INTO project_tasks (id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms, assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                        params![
                            &t.id, &p.id, &bid, &t.parent_task_id, &t.title, &t.description, &t.status, &t.priority, &t.assignee,
                            &t.due_date, &t.folder_uri, &chk_json, &att_json, &t.source_ref,
                            t.created_at_ms as i64, t.updated_at_ms as i64,
                            ak, &t.executor_agent_id, &t.fallback_agent_id, &t.active_session_id,
                            &t.worktree_branch, &t.accountable_human_id, &t.reviewer_human_id, &t.reporter_human_id
                        ],
                    )?;
                }
            }
        }

        if let Some(channels) = &snap.talk_channels {
            for c in channels {
                if Self::is_superseded_by_tombstone_conn(&conn, "talk_channel", &c.id, c.created_at_ms as i64) {
                    continue;
                }
                if Self::upsert_talk_channel_synced_conn(&conn, c)? {
                    stats.talk_channels_imported += 1;
                }
            }
        }

        if let Some(messages) = &snap.talk_messages {
            for m in messages {
                if Self::upsert_talk_message_synced_conn(&conn, m)? {
                    stats.talk_messages_imported += 1;
                }
            }
        }

        if let Some(contacts) = &snap.contacts {
            for ct in contacts {
                if Self::is_superseded_by_tombstone_conn(&conn, "contact", &ct.id, ct.created_at_ms as i64) {
                    continue;
                }
                conn.execute(
                    "INSERT OR REPLACE INTO contacts (id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        &ct.id, &ct.name, &ct.email, &ct.phone, &ct.company, &ct.role_tag,
                        &ct.skillpass_id, &ct.source, &ct.notes, ct.created_at_ms as i64
                    ],
                )?;
                stats.contacts_imported += 1;
            }
        }

        if let Some(drives) = &snap.drives {
            for d in drives {
                let pol_json = serde_json::to_string(&d.share_policy)?;
                conn.execute(
                    "INSERT INTO drives (id, hardware_fingerprint, fingerprint_confidence, generic_bridge_warning, volume_uuid, manufacturer, model, serial_masked, bus_type, is_removable, label, last_mount_path, fs_type, total_bytes, first_seen_ms, last_seen_ms, last_device_name, last_user_sub, last_user_label, cloud_sync_opt_in, share_policy_json, custom_name, color, description, physical_location, group_name, owner_contact_id, owner_name)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28)
                     ON CONFLICT(hardware_fingerprint) DO UPDATE SET
                       cloud_sync_opt_in=excluded.cloud_sync_opt_in,
                       share_policy_json=excluded.share_policy_json,
                       custom_name=CASE WHEN TRIM(excluded.custom_name) != '' THEN excluded.custom_name ELSE drives.custom_name END,
                       color=CASE WHEN TRIM(excluded.color) != '' THEN excluded.color ELSE drives.color END,
                       description=CASE WHEN TRIM(excluded.description) != '' THEN excluded.description ELSE drives.description END,
                       physical_location=CASE WHEN TRIM(excluded.physical_location) != '' THEN excluded.physical_location ELSE drives.physical_location END,
                       group_name=CASE WHEN TRIM(excluded.group_name) != '' THEN excluded.group_name ELSE drives.group_name END,
                       owner_contact_id=CASE WHEN TRIM(excluded.owner_contact_id) != '' THEN excluded.owner_contact_id ELSE drives.owner_contact_id END,
                       owner_name=CASE WHEN TRIM(excluded.owner_name) != '' THEN excluded.owner_name ELSE drives.owner_name END",
                    params![
                        &d.id, &d.hardware_fingerprint, &d.fingerprint_confidence,
                        if d.generic_bridge_warning { 1 } else { 0 },
                        &d.volume_uuid, &d.manufacturer, &d.model, &d.serial_masked, &d.bus_type,
                        if d.is_removable { 1 } else { 0 },
                        &d.label, &d.last_mount_path, &d.fs_type, d.total_bytes as i64,
                        d.first_seen_ms as i64, d.last_seen_ms as i64,
                        &d.last_device_name, &d.last_user_sub, &d.last_user_label,
                        if d.cloud_sync_opt_in { 1 } else { 0 },
                        &pol_json,
                        &d.custom_name, &d.color, &d.description, &d.physical_location,
                        &d.group_name, &d.owner_contact_id, &d.owner_name
                    ],
                )?;
                stats.drives_imported += 1;
            }
        }

        if let Some(agents) = &snap.agents {
            for a in agents {
                if Self::is_superseded_by_tombstone_conn(&conn, "agent", &a.id, a.updated_at_ms as i64) {
                    continue;
                }
                let caps_json = serde_json::to_string(&a.capabilities)?;
                conn.execute(
                    "INSERT OR REPLACE INTO agents (id, name, provider, kind, endpoint_url, model_name, binary_path, status, capabilities_json, notes, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        &a.id, &a.name, &a.provider, &a.kind, &a.endpoint_url, &a.model_name,
                        &a.binary_path, &a.status, &caps_json, &a.notes,
                        a.created_at_ms as i64, a.updated_at_ms as i64
                    ],
                )?;
                stats.agents_imported += 1;
            }
        }

        if let Some(sessions) = &snap.agent_sessions {
            for s in sessions {
                let ing_json = serde_json::to_string(&s.ingested_tasks)?;
                conn.execute(
                    "INSERT OR REPLACE INTO agent_sessions (id, agent_id, agent_name, provider, project_id, task_id, talk_channel_id, title, status, prompt, response_text, ingested_tasks_json, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        &s.id, &s.agent_id, &s.agent_name, &s.provider, &s.project_id, &s.task_id,
                        &s.talk_channel_id, &s.title, &s.status, &s.prompt, &s.response_text,
                        &ing_json, s.created_at_ms as i64, s.updated_at_ms as i64
                    ],
                )?;
                stats.agent_sessions_imported += 1;
            }
        }

        if let Some(hosts) = &snap.remote_hosts {
            for h in hosts {
                if Self::is_superseded_by_tombstone_conn(&conn, "remote_host", &h.id, h.last_seen_ms as i64) {
                    continue;
                }
                conn.execute(
                    "INSERT OR REPLACE INTO remote_hosts (id, name, peer_id, host_os, endpoint_url, access_pin, unattended_enabled, kind, notes, last_seen_ms, created_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        &h.id, &h.name, &h.peer_id, &h.host_os, &h.endpoint_url, &h.access_pin,
                        if h.unattended_enabled { 1 } else { 0 },
                        &h.kind, &h.notes, h.last_seen_ms as i64, h.created_at_ms as i64
                    ],
                )?;
                stats.remote_hosts_imported += 1;
            }
        }

        if let Some(links) = &snap.share_links {
            for l in links {
                conn.execute(
                    "INSERT OR REPLACE INTO share_links (id, slug, target_uri, target_name, permission, password_hint, expires_at_ms, download_count, max_downloads, public_url, created_by, revoked, created_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        &l.id, &l.slug, &l.target_uri, &l.target_name, &l.permission, &l.password_hint,
                        l.expires_at_ms as i64, l.download_count as i64, l.max_downloads as i64,
                        &l.public_url, &l.created_by, if l.revoked { 1 } else { 0 }, l.created_at_ms as i64
                    ],
                )?;
                stats.share_links_imported += 1;
            }
        }

        if let Some(tickets) = &snap.tickets {
            for tk in tickets {
                if Self::is_superseded_by_tombstone_conn(&conn, "ticket", &tk.id, tk.updated_at_ms as i64) {
                    continue;
                }
                conn.execute(
                    "INSERT OR REPLACE INTO tickets (id, title, category, priority, status, body, external_url, created_by, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        &tk.id, &tk.title, &tk.category, &tk.priority, &tk.status, &tk.body,
                        &tk.external_url, &tk.created_by, tk.created_at_ms as i64, tk.updated_at_ms as i64
                    ],
                )?;
                stats.tickets_imported += 1;
            }
        }

        if let Some(devices) = &snap.devices {
            for dev in devices {
                if Self::upsert_device_conn(&conn, dev, false).is_ok() {
                    stats.devices_imported += 1;
                }
            }
        }

        if let Some(notes) = &snap.notes {
            for n in notes {
                if Self::is_superseded_by_tombstone_conn(&conn, "note", &n.id, n.updated_at_ms as i64) {
                    continue;
                }
                let existing_updated: Option<i64> = conn
                    .query_row(
                        "SELECT updated_at_ms FROM notes WHERE id=?1",
                        params![&n.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(local_ts) = existing_updated
                    && local_ts > n.updated_at_ms as i64
                {
                    continue;
                }
                let labels_json = serde_json::to_string(&n.labels)?;
                let checklist_json = serde_json::to_string(&n.checklist)?;
                let attachments_json = serde_json::to_string(&n.attachments)?;
                conn.execute(
                    "INSERT OR REPLACE INTO notes (
                        id, title, body, color, pinned, archived, labels_json, checklist_json,
                        linked_project_id, linked_task_id, folder, parent_note_id, attachments_json, sync_scope, share_scope, created_at_ms, updated_at_ms
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                    params![
                        &n.id,
                        &n.title,
                        &n.body,
                        &n.color,
                        if n.pinned { 1 } else { 0 },
                        if n.archived { 1 } else { 0 },
                        &labels_json,
                        &checklist_json,
                        &n.linked_project_id,
                        &n.linked_task_id,
                        &n.folder,
                        &n.parent_note_id,
                        &attachments_json,
                        &n.sync_scope,
                        &n.share_scope,
                        n.created_at_ms as i64,
                        n.updated_at_ms as i64,
                    ],
                )?;
                stats.notes_imported += 1;
            }
        }

        if let Some(rules) = &snap.automations {
            for a in rules {
                if Self::is_superseded_by_tombstone_conn(&conn, "automation", &a.id, a.updated_at_ms as i64) {
                    continue;
                }
                let existing_updated: Option<i64> = conn
                    .query_row(
                        "SELECT updated_at_ms FROM automations WHERE id=?1",
                        params![&a.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(local_ts) = existing_updated
                    && local_ts > a.updated_at_ms as i64
                {
                    continue;
                }
                let cfg_json = serde_json::to_string(&a.action_config)?;
                let cond_json = serde_json::to_string(&a.conditions)?;
                let act_json = serde_json::to_string(&a.actions)?;
                conn.execute(
                    "INSERT OR REPLACE INTO automations (
                        id, name, description, enabled, trigger_kind, schedule_kind, schedule_expr,
                        interval_minutes, event_type, action_kind, action_config_json,
                        last_run_ms, next_run_ms, last_status, run_count, created_at_ms, updated_at_ms,
                        watch_path, threshold_mb, threshold_count, condition_logic, conditions_json, actions_json, cooldown_minutes
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                    params![
                        &a.id,
                        &a.name,
                        &a.description,
                        if a.enabled { 1 } else { 0 },
                        &a.trigger_kind,
                        &a.schedule_kind,
                        &a.schedule_expr,
                        a.interval_minutes.max(1) as i64,
                        &a.event_type,
                        &a.action_kind,
                        &cfg_json,
                        a.last_run_ms as i64,
                        a.next_run_ms as i64,
                        &a.last_status,
                        a.run_count as i64,
                        a.created_at_ms as i64,
                        a.updated_at_ms as i64,
                        &a.watch_path,
                        a.threshold_mb,
                        a.threshold_count as i64,
                        if a.condition_logic.is_empty() { "all" } else { &a.condition_logic },
                        &cond_json,
                        &act_json,
                        a.cooldown_minutes.max(1) as i64,
                    ],
                )?;
                stats.automations_imported += 1;
            }
        }

        if let Some(clips) = &snap.clipboard_items {
            for c in clips {
                if Self::is_superseded_by_tombstone_conn(&conn, "clipboard_item", &c.id, c.updated_at_ms as i64) {
                    continue;
                }
                let existing_updated: Option<i64> = conn
                    .query_row(
                        "SELECT updated_at_ms FROM clipboard_items WHERE id=?1",
                        params![&c.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(local_ts) = existing_updated
                    && local_ts > c.updated_at_ms as i64
                {
                    continue;
                }
                let tags_json = serde_json::to_string(&c.tags)?;
                conn.execute(
                    "INSERT OR REPLACE INTO clipboard_items (
                        id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                        workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
                     ) VALUES (
                        ?1, ?2, ?3, ?4,
                        COALESCE(NULLIF(?5, ''), (SELECT image_data FROM clipboard_items WHERE id=?1), ''),
                        ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
                     )",
                    params![
                        &c.id,
                        &c.kind,
                        &c.title,
                        &c.content,
                        &c.image_data,
                        &c.source_app,
                        &tags_json,
                        if c.pinned { 1 } else { 0 },
                        if c.favorite { 1 } else { 0 },
                        &c.workspace_id,
                        &c.sync_scope,
                        &c.share_scope,
                        c.created_at_ms as i64,
                        c.updated_at_ms as i64,
                    ],
                )?;
                stats.clipboard_items_imported += 1;
            }
        }

        if let Some(rp_notes) = &snap.recordpass_notes {
            for n in rp_notes {
                if Self::is_superseded_by_tombstone_conn(&conn, "recordpass_note", &n.id, n.updated_at_ms) {
                    continue;
                }
                let existing_ts: Option<i64> = conn
                    .query_row("SELECT updated_at_ms FROM recordpass_notes WHERE id=?1", params![&n.id], |r| r.get(0))
                    .optional()?;
                if existing_ts.is_some_and(|ts| ts > n.updated_at_ms) {
                    continue;
                }
                conn.execute(
                    "INSERT OR REPLACE INTO recordpass_notes (id, title, content, content_preview, searchable_content, pinned, finalized, is_deleted, synced, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10)",
                    params![
                        &n.id, &n.title, &n.content, &n.content_preview, &n.searchable_content,
                        if n.pinned { 1 } else { 0 },
                        if n.finalized { 1 } else { 0 },
                        if n.is_deleted { 1 } else { 0 },
                        n.created_at_ms, n.updated_at_ms
                    ],
                )?;
                stats.recordpass_imported += 1;
            }
        }

        if let Some(rp_meetings) = &snap.recordpass_meetings {
            for m in rp_meetings {
                if Self::is_superseded_by_tombstone_conn(&conn, "recordpass_meeting", &m.id, m.updated_at_ms) {
                    continue;
                }
                let existing_ts: Option<i64> = conn
                    .query_row("SELECT updated_at_ms FROM recordpass_meetings WHERE id=?1", params![&m.id], |r| r.get(0))
                    .optional()?;
                if existing_ts.is_some_and(|ts| ts > m.updated_at_ms) {
                    continue;
                }
                let items_json = serde_json::to_string(&m.action_items).unwrap_or_else(|_| "[]".into());
                conn.execute(
                    "INSERT OR REPLACE INTO recordpass_meetings (id, title, content, live_transcript, refined_transcript, summary, action_items_json, duration_ms, source_mode, finalized, is_deleted, synced, live_transcript_modified_at_ms, refined_transcript_modified_at_ms, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12, ?13, ?14, ?15)",
                    params![
                        &m.id, &m.title, &m.content, &m.live_transcript, &m.refined_transcript,
                        &m.summary, &items_json, m.duration_ms, &m.source_mode,
                        if m.finalized { 1 } else { 0 },
                        if m.is_deleted { 1 } else { 0 },
                        m.live_transcript_modified_at_ms, m.refined_transcript_modified_at_ms,
                        m.created_at_ms, m.updated_at_ms
                    ],
                )?;
                stats.recordpass_imported += 1;
            }
        }

        if let Some(rp_dict) = &snap.recordpass_dictionary {
            for d in rp_dict {
                if Self::is_superseded_by_tombstone_conn(&conn, "recordpass_dictionary", &d.id, d.updated_at_ms) {
                    continue;
                }
                let existing_ts: Option<i64> = conn
                    .query_row("SELECT updated_at_ms FROM recordpass_dictionary WHERE id=?1", params![&d.id], |r| r.get(0))
                    .optional()?;
                if existing_ts.is_some_and(|ts| ts > d.updated_at_ms) {
                    continue;
                }
                conn.execute(
                    "INSERT OR REPLACE INTO recordpass_dictionary (id, phrase, replacement, team_dictionary_id, is_snippet, starred, frequency_used, last_used_ms, manual_entry, source, is_deleted, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        &d.id, &d.phrase, &d.replacement, &d.team_dictionary_id,
                        if d.is_snippet { 1 } else { 0 },
                        if d.starred { 1 } else { 0 },
                        d.frequency_used, d.last_used_ms,
                        if d.manual_entry { 1 } else { 0 },
                        &d.source,
                        if d.is_deleted { 1 } else { 0 },
                        d.created_at_ms, d.updated_at_ms
                    ],
                )?;
                stats.recordpass_imported += 1;
            }
        }

        Ok(stats)
    }

    // =====================================================================
    // Unified Sync Tombstones & Trash (`Kuka`)
    // =====================================================================

    pub(crate) fn record_sync_tombstone_conn(
        conn: &Connection,
        entity_type: &str,
        entity_id: &str,
        state: &str,
        title: &str,
        payload_json: &str,
    ) -> Result<()> {
        let now = now_unix_ms() as i64;
        let stored_payload = if state == "purged" { "" } else { payload_json };
        conn.execute(
            "INSERT INTO sync_tombstones (entity_type, entity_id, state, deleted_at_ms, device_id, title, payload_json)
             VALUES (?1, ?2, ?3, ?4, '', ?5, ?6)
             ON CONFLICT(entity_type, entity_id) DO UPDATE SET
               state=excluded.state,
               deleted_at_ms=excluded.deleted_at_ms,
               title=CASE WHEN TRIM(excluded.title) != '' THEN excluded.title ELSE sync_tombstones.title END,
               payload_json=excluded.payload_json",
            params![entity_type, entity_id, state, now, title, stored_payload],
        )?;
        Ok(())
    }

    pub(crate) fn clear_sync_tombstone_conn(
        conn: &Connection,
        entity_type: &str,
        entity_id: &str,
    ) -> Result<()> {
        conn.execute(
            "DELETE FROM sync_tombstones WHERE entity_type=?1 AND entity_id=?2",
            params![entity_type, entity_id],
        )?;
        Ok(())
    }

    pub(crate) fn is_superseded_by_tombstone_conn(
        conn: &Connection,
        entity_type: &str,
        entity_id: &str,
        incoming_updated_ms: i64,
    ) -> bool {
        let row: Option<i64> = conn
            .query_row(
                "SELECT deleted_at_ms FROM sync_tombstones WHERE entity_type=?1 AND entity_id=?2",
                params![entity_type, entity_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);
        match row {
            None => false,
            Some(del_ts) if incoming_updated_ms > del_ts => {
                // Restored or recreated more recently on another device — clear stale tombstone
                let _ = Self::clear_sync_tombstone_conn(conn, entity_type, entity_id);
                false
            }
            Some(_) => true,
        }
    }

    fn apply_tombstone_delete_conn(
        conn: &Connection,
        entity_type: &str,
        entity_id: &str,
        deleted_at_ms: i64,
    ) -> bool {
        let rows = match entity_type {
            "note" => conn.execute(
                "DELETE FROM notes WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "project" => {
                let ts: Option<i64> = conn
                    .query_row("SELECT updated_at_ms FROM projects WHERE id=?1", params![entity_id], |r| r.get(0))
                    .optional()
                    .unwrap_or(None);
                if ts.is_some_and(|t| t <= deleted_at_ms) {
                    let _ = conn.execute("DELETE FROM project_folders WHERE project_id=?1", params![entity_id]);
                    let _ = conn.execute("DELETE FROM project_tasks WHERE project_id=?1", params![entity_id]);
                    conn.execute("DELETE FROM projects WHERE id=?1", params![entity_id])
                } else {
                    Ok(0)
                }
            }
            "project_task" => conn.execute(
                "DELETE FROM project_tasks WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "contact" => conn.execute(
                "DELETE FROM contacts WHERE id=?1 AND created_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "automation" => conn.execute(
                "DELETE FROM automations WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "clipboard_item" => conn.execute(
                "DELETE FROM clipboard_items WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "agent" => conn.execute(
                "DELETE FROM agents WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "remote_host" => conn.execute(
                "DELETE FROM remote_hosts WHERE id=?1 AND last_seen_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "ticket" => conn.execute(
                "DELETE FROM tickets WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "talk_channel" => {
                let ts: Option<i64> = conn
                    .query_row("SELECT created_at_ms FROM talk_channels WHERE id=?1", params![entity_id], |r| r.get(0))
                    .optional()
                    .unwrap_or(None);
                if ts.is_some_and(|t| t <= deleted_at_ms) {
                    let _ = conn.execute("DELETE FROM talk_messages WHERE channel_id=?1", params![entity_id]);
                    conn.execute("DELETE FROM talk_channels WHERE id=?1", params![entity_id])
                } else {
                    Ok(0)
                }
            }
            "recordpass_note" => conn.execute(
                "DELETE FROM recordpass_notes WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "recordpass_meeting" => conn.execute(
                "DELETE FROM recordpass_meetings WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            "recordpass_dictionary" => conn.execute(
                "DELETE FROM recordpass_dictionary WHERE id=?1 AND updated_at_ms <= ?2",
                params![entity_id, deleted_at_ms],
            ),
            _ => Ok(0),
        };
        rows.unwrap_or(0) > 0
    }

    pub fn list_sync_tombstones(
        &self,
        include_purged: bool,
        entity_type_filter: Option<&str>,
    ) -> Result<Vec<SyncTombstoneDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut sql = String::from(
            "SELECT entity_type, entity_id, state, deleted_at_ms, device_id, title, payload_json
             FROM sync_tombstones WHERE 1=1",
        );
        let mut p_vec: Vec<String> = Vec::new();
        if !include_purged {
            sql.push_str(" AND state = 'trashed'");
        }
        if let Some(et) = entity_type_filter.map(str::trim).filter(|s| !s.is_empty()) {
            sql.push_str(" AND entity_type = ?1");
            p_vec.push(et.to_string());
        }
        sql.push_str(" ORDER BY deleted_at_ms DESC LIMIT 500");
        let mut stmt = conn.prepare(&sql)?;
        let map_row = |r: &rusqlite::Row<'_>| {
            Ok(SyncTombstoneDto {
                entity_type: r.get(0)?,
                entity_id: r.get(1)?,
                state: r.get(2)?,
                deleted_at_ms: r.get::<_, i64>(3)? as u64,
                device_id: r.get(4)?,
                title: r.get(5)?,
                payload_json: r.get(6)?,
            })
        };
        let out = if let Some(et) = p_vec.first() {
            stmt.query_map(params![et], map_row)?
                .filter_map(Result::ok)
                .collect()
        } else {
            stmt.query_map([], map_row)?
                .filter_map(Result::ok)
                .collect()
        };
        Ok(out)
    }

    pub fn purge_sync_trash_item(&self, entity_type: &str, entity_id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let now = now_unix_ms() as i64;
        let rows = conn.execute(
            "INSERT INTO sync_tombstones (entity_type, entity_id, state, deleted_at_ms, device_id, title, payload_json)
             VALUES (?1, ?2, 'purged', ?3, '', '', '')
             ON CONFLICT(entity_type, entity_id) DO UPDATE SET
               state='purged', deleted_at_ms=?3, payload_json=''",
            params![entity_type, entity_id, now],
        )?;
        Self::apply_tombstone_delete_conn(&conn, entity_type, entity_id, now);
        Ok(rows > 0)
    }

    pub fn empty_sync_trash(&self, entity_type_filter: Option<&str>) -> Result<usize> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let now = now_unix_ms() as i64;
        let count = if let Some(et) = entity_type_filter.map(str::trim).filter(|s| !s.is_empty()) {
            conn.execute(
                "UPDATE sync_tombstones SET state='purged', deleted_at_ms=?1, payload_json=''
                 WHERE state='trashed' AND entity_type=?2",
                params![now, et],
            )?
        } else {
            conn.execute(
                "UPDATE sync_tombstones SET state='purged', deleted_at_ms=?1, payload_json=''
                 WHERE state='trashed'",
                params![now],
            )?
        };
        Ok(count)
    }

    pub fn restore_sync_trash_item(&self, entity_type: &str, entity_id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let row: Option<(String, String, i64)> = conn
            .query_row(
                "SELECT state, payload_json, deleted_at_ms FROM sync_tombstones WHERE entity_type=?1 AND entity_id=?2",
                params![entity_type, entity_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((state, payload_json, deleted_at_ms)) = row else {
            return Ok(false);
        };
        if state != "trashed" || payload_json.trim().is_empty() {
            return Ok(false);
        }
        // Strictly newer than deletion tombstone so other devices accept the restore
        let now = (now_unix_ms() as i64).max(deleted_at_ms + 1);
        match entity_type {
            "note" => {
                let n: crate::NoteDto = serde_json::from_str(&payload_json)?;
                conn.execute(
                    "INSERT OR REPLACE INTO notes (
                        id, title, body, color, pinned, archived, labels_json, checklist_json,
                        linked_project_id, linked_task_id, folder, parent_note_id, attachments_json, sync_scope, share_scope, created_at_ms, updated_at_ms
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                    params![
                        &n.id, &n.title, &n.body, &n.color,
                        if n.pinned { 1 } else { 0 },
                        if n.archived { 1 } else { 0 },
                        serde_json::to_string(&n.labels)?,
                        serde_json::to_string(&n.checklist)?,
                        &n.linked_project_id, &n.linked_task_id, &n.folder, &n.parent_note_id,
                        serde_json::to_string(&n.attachments)?,
                        &n.sync_scope, &n.share_scope,
                        n.created_at_ms as i64, now,
                    ],
                )?;
            }
            "project" => {
                let p: ProjectDto = serde_json::from_str(&payload_json)?;
                let tags_json = serde_json::to_string(&p.tags)?;
                let members_json = serde_json::to_string(&p.members)?;
                let boards_json = serde_json::to_string(&sanitize_boards_or_default(p.boards))?;
                conn.execute(
                    "INSERT OR REPLACE INTO projects (id, name, description, status, color, tags_json, owner_email, client_name, owner_name, start_date, due_date, budget, priority, repository_url, members_json, parent_id, department, boards_json, created_at_ms, updated_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
                    params![
                        &p.id, &p.name, &p.description, &p.status, &p.color, &tags_json, &p.owner_email,
                        &p.client_name, &p.owner_name, &p.start_date, &p.due_date, &p.budget, &p.priority,
                        &p.repository_url, &members_json, &p.parent_id, &p.department, &boards_json,
                        p.created_at_ms as i64, now,
                    ],
                )?;
            }
            "project_task" => {
                let t: ProjectTaskDto = serde_json::from_str(&payload_json)?;
                conn.execute(
                    "INSERT OR REPLACE INTO project_tasks (id, project_id, board_id, parent_task_id, title, description, status, priority, assignee, due_date, folder_uri, checklist_json, attachments_json, source_ref, created_at_ms, updated_at_ms, assignee_kind, executor_agent_id, fallback_agent_id, active_session_id, worktree_branch, accountable_human_id, reviewer_human_id, reporter_human_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                    params![
                        &t.id, &t.project_id,
                        if t.board_id.trim().is_empty() { "default" } else { t.board_id.as_str() },
                        &t.parent_task_id, &t.title, &t.description, &t.status, &t.priority, &t.assignee,
                        &t.due_date, &t.folder_uri,
                        serde_json::to_string(&t.checklist)?,
                        serde_json::to_string(&t.attachments)?,
                        &t.source_ref, t.created_at_ms as i64, now,
                        if t.assignee_kind.trim().is_empty() { "human" } else { t.assignee_kind.as_str() },
                        &t.executor_agent_id, &t.fallback_agent_id, &t.active_session_id,
                        &t.worktree_branch, &t.accountable_human_id, &t.reviewer_human_id, &t.reporter_human_id
                    ],
                )?;
            }
            "contact" => {
                let ct: ContactDto = serde_json::from_str(&payload_json)?;
                conn.execute(
                    "INSERT OR REPLACE INTO contacts (id, name, email, phone, company, role_tag, skillpass_id, source, notes, created_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        &ct.id, &ct.name, &ct.email, &ct.phone, &ct.company, &ct.role_tag,
                        &ct.skillpass_id, &ct.source, &ct.notes, now,
                    ],
                )?;
            }
            "automation" => {
                let a: crate::AutomationDto = serde_json::from_str(&payload_json)?;
                conn.execute(
                    "INSERT OR REPLACE INTO automations (
                        id, name, description, enabled, trigger_kind, schedule_kind, schedule_expr,
                        interval_minutes, event_type, action_kind, action_config_json,
                        last_run_ms, next_run_ms, last_status, run_count, created_at_ms, updated_at_ms,
                        watch_path, threshold_mb, threshold_count, condition_logic, conditions_json, actions_json, cooldown_minutes
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                    params![
                        &a.id, &a.name, &a.description, if a.enabled { 1 } else { 0 },
                        &a.trigger_kind, &a.schedule_kind, &a.schedule_expr, a.interval_minutes.max(1) as i64,
                        &a.event_type, &a.action_kind, serde_json::to_string(&a.action_config)?,
                        a.last_run_ms as i64, a.next_run_ms as i64, &a.last_status, a.run_count as i64,
                        a.created_at_ms as i64, now, &a.watch_path, a.threshold_mb, a.threshold_count as i64,
                        if a.condition_logic.is_empty() { "all" } else { a.condition_logic.as_str() },
                        serde_json::to_string(&a.conditions)?,
                        serde_json::to_string(&a.actions)?,
                        a.cooldown_minutes.max(1) as i64,
                    ],
                )?;
            }
            "clipboard_item" => {
                let c: crate::ClipboardItemDto = serde_json::from_str(&payload_json)?;
                conn.execute(
                    "INSERT OR REPLACE INTO clipboard_items (
                        id, kind, title, content, image_data, source_app, tags_json, pinned, favorite,
                        workspace_id, sync_scope, share_scope, created_at_ms, updated_at_ms
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        &c.id, &c.kind, &c.title, &c.content, &c.image_data, &c.source_app,
                        serde_json::to_string(&c.tags)?,
                        if c.pinned { 1 } else { 0 },
                        if c.favorite { 1 } else { 0 },
                        &c.workspace_id, &c.sync_scope, &c.share_scope,
                        c.created_at_ms as i64, now,
                    ],
                )?;
            }
            _ => return Ok(false),
        }
        Self::clear_sync_tombstone_conn(&conn, entity_type, entity_id)?;
        Ok(true)
    }

    // =====================================================================
    // RolePass (4D Permission Matrix + Custom Workspace Blueprints)
    // =====================================================================

    pub fn ensure_default_roles_seeded(&self) -> Result<()> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM role_definitions", [], |r| r.get(0))?;
        if count > 0 {
            return Ok(());
        }
        let defaults = vec![
            (
                "role_owner_admin",
                "Tulajdonos / Admin",
                "Teljes körű hozzáférés minden géphez, meghajtóhoz, AI modellhez és csatornához.",
                "#2563EB",
                "owner_company",
                "full_remote",
                "all_drives",
                "[\"read\",\"write\",\"delete\",\"admin\"]",
                1i64,
                0i64,
                0i64,
                "{\"read\":true,\"draft\":true,\"reply\":true,\"edit\":true,\"delete\":true}",
                "[\"filepass\",\"projectpass\",\"notespass\",\"talkpass\",\"monitorpass\",\"drives\",\"copypass\",\"rolepass\",\"connectpass\",\"brainpass\",\"queuepass\",\"cloudpass\",\"agentpass\",\"modelpass\"]",
                "[\"storage-meter\",\"sync-pulse\",\"blake3-quickcheck\"]",
            ),
            (
                "role_employee_std",
                "Munkavállaló (Alap munkatér)",
                "Zavarmentes munkatér, helyi LAN gép-olvasás, napi token keret és piszkozatkészítés.",
                "#059669",
                "employee",
                "read_all",
                "multi_folder",
                "[\"read\",\"write\"]",
                1,
                100_000,
                2_000_000,
                "{\"read\":true,\"draft\":true,\"reply\":true,\"edit\":false,\"delete\":false}",
                "[\"filepass\",\"projectpass\",\"notespass\",\"talkpass\",\"brainpass\"]",
                "[\"storage-meter\"]",
            ),
            (
                "role_supplier_ext",
                "Beszállító / Külső partner",
                "Csak egy kijelölt megosztási mappához és kiválasztott csatornához fér hozzá.",
                "#D97706",
                "supplier",
                "presence_only",
                "single_folder",
                "[\"read\"]",
                0,
                0,
                0,
                "{\"read\":true,\"draft\":true,\"reply\":false,\"edit\":false,\"delete\":false}",
                "[\"filepass\",\"talkpass\",\"connectpass\"]",
                "[]",
            ),
            (
                "role_client_view",
                "Ügyfél (Csak betekintés)",
                "Kijelölt projekt dokumentumok olvasása AI és rendszerbeállítások nélkül.",
                "#0284C7",
                "client",
                "hidden",
                "multi_file",
                "[\"read\"]",
                0,
                0,
                0,
                "{\"read\":true,\"draft\":false,\"reply\":false,\"edit\":false,\"delete\":false}",
                "[\"filepass\",\"projectpass\"]",
                "[]",
            ),
            (
                "role_ai_agent",
                "AI Agent (Szabályozott Vault)",
                "Kvantum Vaultból feloldott fájlok, szigorú napi token korlát és emberi jóváhagyásos piszkozat.",
                "#7C3AED",
                "ai_agent",
                "full_lan_only",
                "multi_folder",
                "[\"read\"]",
                1,
                250_000,
                5_000_000,
                "{\"read\":true,\"draft\":true,\"reply\":false,\"edit\":false,\"delete\":false}",
                "[\"agentpass\",\"modelpass\",\"brainpass\",\"notespass\",\"connectpass\"]",
                "[]",
            ),
        ];
        for (id, name, desc, color, subj, mach, skind, sact, ai_on, dlim, mlim, chp, mods, wids) in defaults {
            conn.execute(
                "INSERT INTO role_definitions (
                    id, name, description, color, subject_type, machine_access_level,
                    storage_scope_kind, storage_targets_json, storage_actions_json,
                    ai_model_allowed, ai_allowed_models_json, ai_daily_token_limit, ai_monthly_token_limit,
                    channel_perms_json, allowed_modules_json, allowed_widgets_json, created_at_ms, updated_at_ms
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,'[]',?8,?9,'[]',?10,?11,?12,?13,?14,?15,?15)",
                params![id, name, desc, color, subj, mach, skind, sact, ai_on, dlim, mlim, chp, mods, wids, now],
            )?;
        }
        Ok(())
    }

    pub fn list_roles(&self) -> Result<Vec<RoleDefinitionDto>> {
        self.ensure_default_roles_seeded()?;
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, description, color, subject_type, machine_access_level,
                    storage_scope_kind, storage_targets_json, storage_actions_json,
                    ai_model_allowed, ai_allowed_models_json, ai_daily_token_limit, ai_monthly_token_limit,
                    channel_perms_json, allowed_modules_json, allowed_widgets_json, created_at_ms, updated_at_ms
             FROM role_definitions ORDER BY created_at_ms ASC, name ASC",
        )?;
        let rows = stmt.query_map([], map_role_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_role(&self, id: &str) -> Result<Option<RoleDefinitionDto>> {
        self.ensure_default_roles_seeded()?;
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, name, description, color, subject_type, machine_access_level,
                    storage_scope_kind, storage_targets_json, storage_actions_json,
                    ai_model_allowed, ai_allowed_models_json, ai_daily_token_limit, ai_monthly_token_limit,
                    channel_perms_json, allowed_modules_json, allowed_widgets_json, created_at_ms, updated_at_ms
             FROM role_definitions WHERE id=?1",
            params![id],
            map_role_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_role(&self, id: Option<&str>, req: &UpsertRoleReq) -> Result<RoleDefinitionDto> {
        self.ensure_default_roles_seeded()?;
        let name = req.name.trim();
        if name.is_empty() {
            bail!("Role name cannot be empty");
        }
        let now = now_unix_ms() as i64;
        let rid = id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("role_{}", Uuid::new_v4().simple()));
        let conn = self.conn.lock().unwrap();
        let created_at: i64 = conn
            .query_row(
                "SELECT created_at_ms FROM role_definitions WHERE id=?1",
                params![&rid],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(now);
        let targets_json = serde_json::to_string(&req.storage_targets)?;
        let actions_json = serde_json::to_string(&req.storage_actions)?;
        let models_json = serde_json::to_string(&req.ai_allowed_models)?;
        let ch_json = serde_json::to_string(&req.channel_perms)?;
        let mods_json = serde_json::to_string(&req.allowed_modules)?;
        let wids_json = serde_json::to_string(&req.allowed_widgets)?;
        conn.execute(
            "INSERT OR REPLACE INTO role_definitions (
                id, name, description, color, subject_type, machine_access_level,
                storage_scope_kind, storage_targets_json, storage_actions_json,
                ai_model_allowed, ai_allowed_models_json, ai_daily_token_limit, ai_monthly_token_limit,
                channel_perms_json, allowed_modules_json, allowed_widgets_json, created_at_ms, updated_at_ms
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
            params![
                &rid,
                name,
                req.description.trim(),
                if req.color.trim().is_empty() { "#2563EB" } else { req.color.trim() },
                if req.subject_type.trim().is_empty() { "employee" } else { req.subject_type.trim() },
                if req.machine_access_level.trim().is_empty() { "read_all" } else { req.machine_access_level.trim() },
                if req.storage_scope_kind.trim().is_empty() { "specific_drives" } else { req.storage_scope_kind.trim() },
                targets_json,
                actions_json,
                if req.ai_model_allowed { 1 } else { 0 },
                models_json,
                req.ai_daily_token_limit as i64,
                req.ai_monthly_token_limit as i64,
                ch_json,
                mods_json,
                wids_json,
                created_at,
                now,
            ],
        )?;
        drop(conn);
        self.get_role(&rid)?
            .context("Failed to read upserted role")
    }

    pub fn delete_role(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM role_definitions WHERE id=?1", params![id])?;
        conn.execute("DELETE FROM role_assignments WHERE role_id=?1", params![id])?;
        Ok(n > 0)
    }

    pub fn list_role_assignments(&self) -> Result<Vec<RoleAssignmentDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, role_id, subject_type, subject_id, subject_label,
                    machine_ids_json, workspace_ids_json, channel_ids_json,
                    granted_by, notes, created_at_ms, updated_at_ms,
                    expires_at_ms, drive_paths_json, actions_override_json
             FROM role_assignments ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], map_assignment_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_role_assignment(&self, req: &UpsertRoleAssignmentReq) -> Result<RoleAssignmentDto> {
        let aid = req
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("asgn_{}", Uuid::new_v4().simple()));
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        let created_at: i64 = conn
            .query_row(
                "SELECT created_at_ms FROM role_assignments WHERE id=?1",
                params![&aid],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(now);
        let clean_drive_paths: Vec<String> = req
            .drive_paths
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let clean_actions: Vec<String> = req
            .actions_override
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        conn.execute(
            "INSERT OR REPLACE INTO role_assignments (
                id, role_id, subject_type, subject_id, subject_label,
                machine_ids_json, workspace_ids_json, channel_ids_json,
                granted_by, notes, created_at_ms, updated_at_ms,
                expires_at_ms, drive_paths_json, actions_override_json
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
            params![
                &aid,
                req.role_id.trim(),
                req.subject_type.trim(),
                req.subject_id.trim(),
                req.subject_label.trim(),
                serde_json::to_string(&req.machine_ids)?,
                serde_json::to_string(&req.workspace_ids)?,
                serde_json::to_string(&req.channel_ids)?,
                req.granted_by.trim(),
                req.notes.trim(),
                created_at,
                now,
                req.expires_at_ms as i64,
                serde_json::to_string(&clean_drive_paths)?,
                serde_json::to_string(&clean_actions)?,
            ],
        )?;
        let row = conn.query_row(
            "SELECT id, role_id, subject_type, subject_id, subject_label,
                    machine_ids_json, workspace_ids_json, channel_ids_json,
                    granted_by, notes, created_at_ms, updated_at_ms,
                    expires_at_ms, drive_paths_json, actions_override_json
             FROM role_assignments WHERE id=?1",
            params![&aid],
            map_assignment_row,
        )?;
        Ok(row)
    }

    pub fn evaluate_peer_fs_access(
        &self,
        subject_id: &str,
        subject_email: &str,
        machine_id: &str,
        is_lan: bool,
        target_path: Option<&str>,
        action: &str,
    ) -> Result<PeerFsAclDecision> {
        let now_ms = now_unix_ms();
        let roles = self.list_roles()?;
        let assignments = self.list_role_assignments()?;
        let sid_l = subject_id.trim().to_ascii_lowercase();
        let email_l = subject_email.trim().to_ascii_lowercase();
        let mach_l = machine_id.trim().to_ascii_lowercase();
        let act_l = action.trim().to_ascii_lowercase();

        if sid_l.is_empty() && email_l.is_empty() {
            return Ok(PeerFsAclDecision {
                allowed: false,
                reason: "Hiányzó SkillPass.ID azonosító a gépközi hozzáféréshez.".into(),
                role_id: None,
                role_name: None,
                allowed_roots: Vec::new(),
                allowed_actions: Vec::new(),
                all_drives: false,
                expires_at_ms: 0,
            });
        }

        if let Some(tp) = target_path
            && path_contains_parent_traversal(tp)
        {
            return Ok(PeerFsAclDecision {
                allowed: false,
                reason: "Útvonal-bejárási kísérlet ('..') elutasítva.".into(),
                role_id: None,
                role_name: None,
                allowed_roots: Vec::new(),
                allowed_actions: Vec::new(),
                all_drives: false,
                expires_at_ms: 0,
            });
        }

        let mut matched_roots: Vec<String> = Vec::new();
        let mut matched_actions: Vec<String> = Vec::new();
        let mut any_all_drives = false;
        let mut first_role: Option<RoleDefinitionDto> = None;
        let mut best_expires: u64 = 0;
        let mut saw_expired = false;
        let mut saw_lan_blocked = false;
        let mut matched_any_grant = false;

        for a in assignments {
            let a_sid = a.subject_id.trim().to_ascii_lowercase();
            let a_lbl = a.subject_label.trim().to_ascii_lowercase();
            let subject_match = (!sid_l.is_empty() && a_sid == sid_l)
                || (!email_l.is_empty() && (a_sid == email_l || a_lbl == email_l));
            if !subject_match {
                continue;
            }
            let machine_match = a.machine_ids.is_empty()
                || mach_l.is_empty()
                || a.machine_ids.iter().any(|m| {
                    let ml = m.trim().to_ascii_lowercase();
                    ml == "*" || ml == mach_l
                });
            if !machine_match {
                continue;
            }
            if a.expires_at_ms > 0 && a.expires_at_ms <= now_ms {
                saw_expired = true;
                continue;
            }
            let Some(role) = roles.iter().find(|r| r.id == a.role_id) else {
                continue;
            };
            let lvl = role.machine_access_level.trim();
            if lvl == "hidden" || lvl == "presence_only" {
                continue;
            }
            if lvl == "full_lan_only" && !is_lan {
                saw_lan_blocked = true;
                continue;
            }
            matched_any_grant = true;
            if first_role.is_none() {
                first_role = Some(role.clone());
            }
            if a.expires_at_ms > best_expires {
                best_expires = a.expires_at_ms;
            }

            let mut eff_actions: Vec<String> = if !a.actions_override.is_empty() {
                a.actions_override
                    .iter()
                    .map(|s| s.trim().to_ascii_lowercase())
                    .collect()
            } else if !role.storage_actions.is_empty() {
                role.storage_actions
                    .iter()
                    .map(|s| s.trim().to_ascii_lowercase())
                    .collect()
            } else {
                vec!["list".into(), "read".into()]
            };
            // Role access level caps mutating actions
            if lvl == "read_all" || lvl == "read" {
                eff_actions.retain(|x| matches!(x.as_str(), "list" | "read" | "delta_sync"));
            }
            for x in &eff_actions {
                if !matched_actions.contains(x) {
                    matched_actions.push(x.clone());
                }
            }

            let grant_all_drives = a.drive_paths.is_empty()
                && role.storage_scope_kind.trim() == "all_drives";
            let grant_roots: Vec<String> = if !a.drive_paths.is_empty() {
                a.drive_paths.clone()
            } else {
                role.storage_targets.clone()
            };

            let action_ok = act_l == "list_drives"
                || eff_actions.iter().any(|x| x == "*" || x == &act_l)
                || (act_l == "stat" && eff_actions.iter().any(|x| x == "list" || x == "read"))
                || (act_l == "delta_sync" && eff_actions.iter().any(|x| x == "read" || x == "write"));

            if !action_ok {
                continue;
            }
            if grant_all_drives {
                any_all_drives = true;
            }
            for root in grant_roots {
                let clean = root.trim();
                if !clean.is_empty() && !matched_roots.iter().any(|r| r == clean) {
                    matched_roots.push(clean.to_string());
                }
            }
        }

        if !matched_any_grant {
            let reason = if saw_expired {
                "A megosztott RolePass mappa-hozzáférés lejárt (TTL).".to_string()
            } else if saw_lan_blocked {
                "Ez a RolePass jogosultság csak helyi hálózaton (LAN) érvényes.".to_string()
            } else {
                "Nincs aktív RolePass meghajtó/mappa jogosultság ehhez a SkillPass.ID-hez.".to_string()
            };
            return Ok(PeerFsAclDecision {
                allowed: false,
                reason,
                role_id: None,
                role_name: None,
                allowed_roots: Vec::new(),
                allowed_actions: Vec::new(),
                all_drives: false,
                expires_at_ms: 0,
            });
        }

        let role_id = first_role.as_ref().map(|r| r.id.clone());
        let role_name = first_role.as_ref().map(|r| r.name.clone());

        if act_l == "list_drives" {
            return Ok(PeerFsAclDecision {
                allowed: any_all_drives || !matched_roots.is_empty(),
                reason: "RolePass engedélyezve".into(),
                role_id,
                role_name,
                allowed_roots: matched_roots,
                allowed_actions: matched_actions,
                all_drives: any_all_drives,
                expires_at_ms: best_expires,
            });
        }

        let action_allowed = matched_actions.iter().any(|x| x == "*" || x == &act_l)
            || (act_l == "stat" && matched_actions.iter().any(|x| x == "list" || x == "read"))
            || (act_l == "delta_sync" && matched_actions.iter().any(|x| x == "read" || x == "write"));
        if !action_allowed {
            return Ok(PeerFsAclDecision {
                allowed: false,
                reason: format!("A(z) '{act_l}' művelet nincs engedélyezve a RolePass szerepkörben."),
                role_id,
                role_name,
                allowed_roots: matched_roots,
                allowed_actions: matched_actions,
                all_drives: any_all_drives,
                expires_at_ms: best_expires,
            });
        }

        let path_ok = match target_path {
            None => true,
            Some(tp) => {
                any_all_drives
                    || matched_roots
                        .iter()
                        .any(|root| path_is_within_root(tp, root))
            }
        };
        if !path_ok {
            return Ok(PeerFsAclDecision {
                allowed: false,
                reason: "A kért meghajtó vagy mappa nincs a RolePass engedélyezett útvonalai között.".into(),
                role_id,
                role_name,
                allowed_roots: matched_roots,
                allowed_actions: matched_actions,
                all_drives: any_all_drives,
                expires_at_ms: best_expires,
            });
        }

        Ok(PeerFsAclDecision {
            allowed: true,
            reason: "RolePass engedélyezve".into(),
            role_id,
            role_name,
            allowed_roots: matched_roots,
            allowed_actions: matched_actions,
            all_drives: any_all_drives,
            expires_at_ms: best_expires,
        })
    }

    pub fn delete_role_assignment(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM role_assignments WHERE id=?1", params![id])?;
        Ok(n > 0)
    }

    pub fn evaluate_role_access(&self, req: &RoleAccessEvalReq) -> Result<RoleAccessEvalResp> {
        let roles = self.list_roles()?;
        let assignments = self.list_role_assignments()?;
        let matched_role = if let Some(rid) = req.role_id.as_deref().filter(|s| !s.trim().is_empty()) {
            roles.into_iter().find(|r| r.id == rid)
        } else {
            let asgn = assignments.into_iter().find(|a| {
                a.subject_id.eq_ignore_ascii_case(req.subject_id.trim())
                    && (req.machine_id.trim().is_empty()
                        || a.machine_ids.is_empty()
                        || a.machine_ids.iter().any(|m| m == &req.machine_id))
            });
            asgn.and_then(|a| roles.into_iter().find(|r| r.id == a.role_id))
        };

        let Some(role) = matched_role else {
            return Ok(RoleAccessEvalResp {
                allowed: false,
                reason: "Nincs hozzárendelt szerepkör ehhez az alanyhoz / géphez.".into(),
                role_id: None,
                role_name: None,
                machine_access_level: "hidden".into(),
                ai_model_allowed: false,
                ai_daily_token_limit: 0,
            });
        };

        let lvl = role.machine_access_level.as_str();
        let act = req.action.trim();
        let allowed = match act {
            "remote_admin_write" | "machine_edit" => match lvl {
                "full_remote" => true,
                "full_lan_only" => req.is_lan,
                _ => false,
            },
            "machine_read" => lvl != "hidden" && lvl != "presence_only",
            "ai_infer" => {
                role.ai_model_allowed
                    && (role.ai_daily_token_limit == 0 || req.requested_tokens <= role.ai_daily_token_limit)
            }
            "channel_read" => role.channel_perms.read,
            "channel_draft" => role.channel_perms.draft,
            "channel_reply" => role.channel_perms.reply,
            "channel_edit" => role.channel_perms.edit,
            "channel_delete" => role.channel_perms.delete,
            _ => lvl != "hidden",
        };
        let reason = if allowed {
            format!("Engedélyezve ({} · {})", role.name, lvl)
        } else if act == "remote_admin_write" && lvl == "full_lan_only" && !req.is_lan {
            "A szerepkör csak helyi LAN hálózaton engedélyezi a gép távoli szerkesztését.".into()
        } else if act == "ai_infer" && !role.ai_model_allowed {
            "Ez a szerepkör nem használhat AI modellt.".into()
        } else if act == "ai_infer" {
            format!("Token keret túllépve (max {}/nap).", role.ai_daily_token_limit)
        } else {
            format!("A(z) '{}' művelet nincs engedélyezve a(z) '{}' szerepkörben.", act, role.name)
        };
        Ok(RoleAccessEvalResp {
            allowed,
            reason,
            role_id: Some(role.id),
            role_name: Some(role.name),
            machine_access_level: role.machine_access_level,
            ai_model_allowed: role.ai_model_allowed,
            ai_daily_token_limit: role.ai_daily_token_limit,
        })
    }

    // =====================================================================
    // ConnectPass (Channels, MCP, APIs, Webhooks & Interactive Inbox)
    // =====================================================================

    pub fn list_connect_channels(&self) -> Result<Vec<ConnectChannelDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, provider, auth_mode, vault_secret_key, endpoint_url,
                    sync_scope, enabled, status, default_role_perms_json,
                    allowed_agent_ids_json, config_json, last_activity_ms, created_at_ms, updated_at_ms
             FROM connect_channels ORDER BY updated_at_ms DESC, name ASC",
        )?;
        let rows = stmt.query_map([], map_connect_channel_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_connect_channel(&self, id: &str) -> Result<Option<ConnectChannelDto>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, name, provider, auth_mode, vault_secret_key, endpoint_url,
                    sync_scope, enabled, status, default_role_perms_json,
                    allowed_agent_ids_json, config_json, last_activity_ms, created_at_ms, updated_at_ms
             FROM connect_channels WHERE id=?1",
            params![id],
            map_connect_channel_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_connect_channel(
        &self,
        id: Option<&str>,
        req: &UpsertConnectChannelReq,
        vault_secret_key_override: Option<&str>,
    ) -> Result<ConnectChannelDto> {
        let name = req.name.trim();
        if name.is_empty() {
            bail!("Channel name cannot be empty");
        }
        let now = now_unix_ms() as i64;
        let cid = id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("conn_{}", Uuid::new_v4().simple()));
        let existing = self.get_connect_channel(&cid)?;
        let created_at = existing.as_ref().map(|c| c.created_at_ms as i64).unwrap_or(now);
        let secret_key = vault_secret_key_override
            .map(str::to_string)
            .or_else(|| existing.as_ref().map(|c| c.vault_secret_key.clone()))
            .unwrap_or_default();
        let status = if !req.enabled {
            "disabled".to_string()
        } else if !secret_key.is_empty() || !req.endpoint_url.trim().is_empty() {
            "configured".to_string()
        } else {
            "local_ready".to_string()
        };
        let sync_scope = if req.sync_scope.trim() == "skillpass_space" {
            "skillpass_space"
        } else {
            "local_only"
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO connect_channels (
                id, name, provider, auth_mode, vault_secret_key, endpoint_url,
                sync_scope, enabled, status, default_role_perms_json,
                allowed_agent_ids_json, config_json, last_activity_ms, created_at_ms, updated_at_ms
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
            params![
                &cid,
                name,
                req.provider.trim(),
                req.auth_mode.trim(),
                secret_key,
                req.endpoint_url.trim(),
                sync_scope,
                if req.enabled { 1 } else { 0 },
                status,
                serde_json::to_string(&req.default_role_perms)?,
                serde_json::to_string(&req.allowed_agent_ids)?,
                req.config_json.trim(),
                now,
                created_at,
                now,
            ],
        )?;
        drop(conn);
        self.get_connect_channel(&cid)?
            .context("Failed to read upserted connect channel")
    }

    pub fn set_connect_channel_status(&self, id: &str, status: &str) -> Result<bool> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        let n = conn.execute(
            "UPDATE connect_channels SET status=?1, last_activity_ms=?2, updated_at_ms=?2 WHERE id=?3",
            params![status, now, id],
        )?;
        Ok(n > 0)
    }

    pub fn update_connect_channel_runtime(
        &self,
        id: &str,
        config_json: Option<&str>,
        status: Option<&str>,
    ) -> Result<Option<ConnectChannelDto>> {
        let now = now_unix_ms() as i64;
        {
            let conn = self.conn.lock().unwrap();
            let n = conn.execute(
                "UPDATE connect_channels
                 SET config_json = COALESCE(?1, config_json),
                     status = COALESCE(?2, status),
                     last_activity_ms = ?3,
                     updated_at_ms = ?3
                 WHERE id = ?4",
                params![config_json.map(str::trim), status.map(str::trim), now, id],
            )?;
            if n == 0 {
                return Ok(None);
            }
        }
        self.get_connect_channel(id)
    }

    pub fn has_connect_message_metadata_token(&self, channel_id: &str, needle: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let hit: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM connect_messages WHERE channel_id=?1 AND instr(metadata_json, ?2) > 0 LIMIT 1",
                params![channel_id, needle],
                |r| r.get(0),
            )
            .optional()?;
        Ok(hit.is_some())
    }

    pub fn get_connect_message(&self, message_id: &str) -> Result<Option<ConnectMessageDto>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, channel_id, direction, sender_kind, sender_label, subject, body,
                    status, reply_to_id, metadata_json, created_at_ms, updated_at_ms
             FROM connect_messages WHERE id=?1",
            params![message_id],
            map_connect_message_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn delete_connect_channel(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let n = conn.execute("DELETE FROM connect_channels WHERE id=?1", params![id])?;
        conn.execute("DELETE FROM connect_messages WHERE channel_id=?1", params![id])?;
        Ok(n > 0)
    }

    pub fn list_connect_messages(&self, channel_id: &str, limit: usize) -> Result<Vec<ConnectMessageDto>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, channel_id, direction, sender_kind, sender_label, subject, body,
                    status, reply_to_id, metadata_json, created_at_ms, updated_at_ms
             FROM connect_messages
             WHERE channel_id=?1 AND status != 'deleted'
             ORDER BY created_at_ms DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![channel_id, limit as i64], map_connect_message_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn create_connect_message(
        &self,
        channel_id: &str,
        req: &CreateConnectMessageReq,
    ) -> Result<ConnectMessageDto> {
        let now = now_unix_ms() as i64;
        let mid = format!("cmsg_{}", Uuid::new_v4().simple());
        let status = match req.status.trim() {
            "draft" | "sent" | "received" | "failed" | "edited" => req.status.trim(),
            _ => {
                if req.direction.trim() == "draft" {
                    "draft"
                } else {
                    "sent"
                }
            }
        };
        let direction = if req.direction.trim().is_empty() {
            if status == "draft" { "draft" } else { "outbound" }
        } else {
            req.direction.trim()
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO connect_messages (
                id, channel_id, direction, sender_kind, sender_label, subject, body,
                status, reply_to_id, metadata_json, created_at_ms, updated_at_ms
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)",
            params![
                &mid,
                channel_id.trim(),
                direction,
                if req.sender_kind.trim().is_empty() { "human" } else { req.sender_kind.trim() },
                req.sender_label.trim(),
                req.subject.trim(),
                req.body.trim(),
                status,
                req.reply_to_id.trim(),
                if req.metadata_json.trim().is_empty() { "{}" } else { req.metadata_json.trim() },
                now,
            ],
        )?;
        let _ = conn.execute(
            "UPDATE connect_channels SET last_activity_ms=?1 WHERE id=?2",
            params![now, channel_id.trim()],
        );
        conn.query_row(
            "SELECT id, channel_id, direction, sender_kind, sender_label, subject, body,
                    status, reply_to_id, metadata_json, created_at_ms, updated_at_ms
             FROM connect_messages WHERE id=?1",
            params![&mid],
            map_connect_message_row,
        )
        .map_err(Into::into)
    }

    pub fn update_connect_message(
        &self,
        message_id: &str,
        req: &UpdateConnectMessageReq,
    ) -> Result<Option<ConnectMessageDto>> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        let next_status = req
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("edited");
        let n = conn.execute(
            "UPDATE connect_messages SET subject=COALESCE(?1, subject), body=COALESCE(?2, body),
             status=?3, metadata_json=COALESCE(?4, metadata_json), updated_at_ms=?5 WHERE id=?6",
            params![req.subject, req.body, next_status, req.metadata_json.as_deref(), now, message_id],
        )?;
        if n == 0 {
            return Ok(None);
        }
        conn.query_row(
            "SELECT id, channel_id, direction, sender_kind, sender_label, subject, body,
                    status, reply_to_id, metadata_json, created_at_ms, updated_at_ms
             FROM connect_messages WHERE id=?1",
            params![message_id],
            map_connect_message_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn soft_delete_connect_message(&self, message_id: &str) -> Result<bool> {
        let now = now_unix_ms() as i64;
        let conn = self.conn.lock().unwrap();
        let n = conn.execute(
            "UPDATE connect_messages SET status='deleted', updated_at_ms=?1 WHERE id=?2",
            params![now, message_id],
        )?;
        Ok(n > 0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RoleChannelPermsDto {
    #[serde(default = "role_bool_true")]
    pub read: bool,
    #[serde(default = "role_bool_true")]
    pub draft: bool,
    #[serde(default)]
    pub reply: bool,
    #[serde(default)]
    pub edit: bool,
    #[serde(default)]
    pub delete: bool,
}

fn role_bool_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleDefinitionDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub subject_type: String,
    pub machine_access_level: String,
    pub storage_scope_kind: String,
    pub storage_targets: Vec<String>,
    pub storage_actions: Vec<String>,
    pub ai_model_allowed: bool,
    pub ai_allowed_models: Vec<String>,
    pub ai_daily_token_limit: u64,
    pub ai_monthly_token_limit: u64,
    pub channel_perms: RoleChannelPermsDto,
    pub allowed_modules: Vec<String>,
    pub allowed_widgets: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertRoleReq {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub subject_type: String,
    #[serde(default)]
    pub machine_access_level: String,
    #[serde(default)]
    pub storage_scope_kind: String,
    #[serde(default)]
    pub storage_targets: Vec<String>,
    #[serde(default)]
    pub storage_actions: Vec<String>,
    #[serde(default = "role_bool_true")]
    pub ai_model_allowed: bool,
    #[serde(default)]
    pub ai_allowed_models: Vec<String>,
    #[serde(default)]
    pub ai_daily_token_limit: u64,
    #[serde(default)]
    pub ai_monthly_token_limit: u64,
    #[serde(default)]
    pub channel_perms: RoleChannelPermsDto,
    #[serde(default)]
    pub allowed_modules: Vec<String>,
    #[serde(default)]
    pub allowed_widgets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleAssignmentDto {
    pub id: String,
    pub role_id: String,
    pub subject_type: String,
    pub subject_id: String,
    pub subject_label: String,
    pub machine_ids: Vec<String>,
    pub workspace_ids: Vec<String>,
    pub channel_ids: Vec<String>,
    pub granted_by: String,
    pub notes: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default)]
    pub expires_at_ms: u64,
    #[serde(default)]
    pub drive_paths: Vec<String>,
    #[serde(default)]
    pub actions_override: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertRoleAssignmentReq {
    #[serde(default)]
    pub id: Option<String>,
    pub role_id: String,
    #[serde(default)]
    pub subject_type: String,
    pub subject_id: String,
    #[serde(default)]
    pub subject_label: String,
    #[serde(default)]
    pub machine_ids: Vec<String>,
    #[serde(default)]
    pub workspace_ids: Vec<String>,
    #[serde(default)]
    pub channel_ids: Vec<String>,
    #[serde(default)]
    pub granted_by: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub expires_at_ms: u64,
    #[serde(default)]
    pub drive_paths: Vec<String>,
    #[serde(default)]
    pub actions_override: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PeerFsAclDecision {
    pub allowed: bool,
    pub reason: String,
    pub role_id: Option<String>,
    pub role_name: Option<String>,
    pub allowed_roots: Vec<String>,
    pub allowed_actions: Vec<String>,
    pub all_drives: bool,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RoleAccessEvalReq {
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub subject_id: String,
    #[serde(default)]
    pub machine_id: String,
    #[serde(default)]
    pub is_lan: bool,
    pub action: String,
    #[serde(default)]
    pub requested_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleAccessEvalResp {
    pub allowed: bool,
    pub reason: String,
    pub role_id: Option<String>,
    pub role_name: Option<String>,
    pub machine_access_level: String,
    pub ai_model_allowed: bool,
    pub ai_daily_token_limit: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectChannelDto {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub auth_mode: String,
    pub vault_secret_key: String,
    pub has_secret: bool,
    pub endpoint_url: String,
    pub sync_scope: String,
    pub enabled: bool,
    pub status: String,
    pub default_role_perms: RoleChannelPermsDto,
    pub allowed_agent_ids: Vec<String>,
    pub config_json: String,
    pub last_activity_ms: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertConnectChannelReq {
    pub name: String,
    pub provider: String,
    #[serde(default)]
    pub auth_mode: String,
    #[serde(default)]
    pub secret_value: Option<String>,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default)]
    pub sync_scope: String,
    #[serde(default = "role_bool_true")]
    pub enabled: bool,
    #[serde(default)]
    pub default_role_perms: RoleChannelPermsDto,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectMessageDto {
    pub id: String,
    pub channel_id: String,
    pub direction: String,
    pub sender_kind: String,
    pub sender_label: String,
    pub subject: String,
    pub body: String,
    pub status: String,
    pub reply_to_id: String,
    pub metadata_json: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateConnectMessageReq {
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub sender_kind: String,
    #[serde(default)]
    pub sender_label: String,
    #[serde(default)]
    pub subject: String,
    pub body: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub reply_to_id: String,
    #[serde(default)]
    pub metadata_json: String,
    #[serde(default)]
    pub actor_role_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateConnectMessageReq {
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub metadata_json: Option<String>,
    #[serde(default)]
    pub actor_role_id: Option<String>,
}

fn map_role_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<RoleDefinitionDto> {
    let targets_s: String = r.get(7)?;
    let actions_s: String = r.get(8)?;
    let models_s: String = r.get(10)?;
    let ch_s: String = r.get(13)?;
    let mods_s: String = r.get(14)?;
    let wids_s: String = r.get(15)?;
    Ok(RoleDefinitionDto {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        color: r.get(3)?,
        subject_type: r.get(4)?,
        machine_access_level: r.get(5)?,
        storage_scope_kind: r.get(6)?,
        storage_targets: serde_json::from_str(&targets_s).unwrap_or_default(),
        storage_actions: serde_json::from_str(&actions_s).unwrap_or_default(),
        ai_model_allowed: r.get::<_, i64>(9)? != 0,
        ai_allowed_models: serde_json::from_str(&models_s).unwrap_or_default(),
        ai_daily_token_limit: r.get::<_, i64>(11)?.max(0) as u64,
        ai_monthly_token_limit: r.get::<_, i64>(12)?.max(0) as u64,
        channel_perms: serde_json::from_str(&ch_s).unwrap_or_default(),
        allowed_modules: serde_json::from_str(&mods_s).unwrap_or_default(),
        allowed_widgets: serde_json::from_str(&wids_s).unwrap_or_default(),
        created_at_ms: r.get::<_, i64>(16)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(17)?.max(0) as u64,
    })
}

fn normalize_acl_path_str(raw: &str) -> String {
    let mut s = raw.trim().replace('\\', "/");
    while s.contains("//") {
        s = s.replace("//", "/");
    }
    if s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    // Windows drive-letter paths compare case-insensitively
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

pub fn path_contains_parent_traversal(raw: &str) -> bool {
    let norm = raw.replace('\\', "/");
    norm.split('/').any(|seg| seg == "..")
}

pub fn path_is_within_root(target: &str, root: &str) -> bool {
    if path_contains_parent_traversal(target) || root.trim().is_empty() {
        return false;
    }
    let t = normalize_acl_path_str(target);
    let r = normalize_acl_path_str(root);
    if r == "/" {
        return t.starts_with('/');
    }
    if t == r {
        return true;
    }
    t.starts_with(&format!("{r}/"))
}

fn map_assignment_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<RoleAssignmentDto> {
    let m_s: String = r.get(5)?;
    let w_s: String = r.get(6)?;
    let c_s: String = r.get(7)?;
    let dp_s: String = r.get::<_, String>(13).unwrap_or_else(|_| "[]".into());
    let ao_s: String = r.get::<_, String>(14).unwrap_or_else(|_| "[]".into());
    Ok(RoleAssignmentDto {
        id: r.get(0)?,
        role_id: r.get(1)?,
        subject_type: r.get(2)?,
        subject_id: r.get(3)?,
        subject_label: r.get(4)?,
        machine_ids: serde_json::from_str(&m_s).unwrap_or_default(),
        workspace_ids: serde_json::from_str(&w_s).unwrap_or_default(),
        channel_ids: serde_json::from_str(&c_s).unwrap_or_default(),
        granted_by: r.get(8)?,
        notes: r.get(9)?,
        created_at_ms: r.get::<_, i64>(10)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(11)?.max(0) as u64,
        expires_at_ms: r.get::<_, i64>(12).unwrap_or(0).max(0) as u64,
        drive_paths: serde_json::from_str(&dp_s).unwrap_or_default(),
        actions_override: serde_json::from_str(&ao_s).unwrap_or_default(),
    })
}

fn map_connect_channel_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectChannelDto> {
    let vkey: String = r.get(4)?;
    let ch_s: String = r.get(9)?;
    let ag_s: String = r.get(10)?;
    Ok(ConnectChannelDto {
        id: r.get(0)?,
        name: r.get(1)?,
        provider: r.get(2)?,
        auth_mode: r.get(3)?,
        has_secret: !vkey.trim().is_empty(),
        vault_secret_key: vkey,
        endpoint_url: r.get(5)?,
        sync_scope: r.get(6)?,
        enabled: r.get::<_, i64>(7)? != 0,
        status: r.get(8)?,
        default_role_perms: serde_json::from_str(&ch_s).unwrap_or_default(),
        allowed_agent_ids: serde_json::from_str(&ag_s).unwrap_or_default(),
        config_json: r.get(11)?,
        last_activity_ms: r.get::<_, i64>(12)?.max(0) as u64,
        created_at_ms: r.get::<_, i64>(13)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(14)?.max(0) as u64,
    })
}

fn map_connect_message_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectMessageDto> {
    Ok(ConnectMessageDto {
        id: r.get(0)?,
        channel_id: r.get(1)?,
        direction: r.get(2)?,
        sender_kind: r.get(3)?,
        sender_label: r.get(4)?,
        subject: r.get(5)?,
        body: r.get(6)?,
        status: r.get(7)?,
        reply_to_id: r.get(8)?,
        metadata_json: r.get(9)?,
        created_at_ms: r.get::<_, i64>(10)?.max(0) as u64,
        updated_at_ms: r.get::<_, i64>(11)?.max(0) as u64,
    })
}

const MAX_CLOUD_CLIP_IMAGE_BYTES: usize = 24 * 1024;
const MAX_CLOUD_CLIP_CONTENT_BYTES: usize = 64 * 1024;
const MAX_CLOUD_CLIP_TOTAL_BYTES: usize = 512 * 1024;
const MAX_CLOUD_CLIP_ITEMS: usize = 80;

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

/// Prevents multi-megabyte inline Base64 screenshots stored in ClipPass from bloating
/// the JSON cloud sync snapshot past the server's 20 MB limit (HTTP 413).
/// Full screenshot binaries stay local on each device and are preserved during import.
fn sanitize_clipboard_items_for_cloud(
    mut items: Vec<crate::ClipboardItemDto>,
) -> Vec<crate::ClipboardItemDto> {
    items.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.updated_at_ms.cmp(&a.updated_at_ms))
    });

    let mut out = Vec::new();
    let mut total_bytes: usize = 0;

    for mut item in items {
        if out.len() >= MAX_CLOUD_CLIP_ITEMS {
            break;
        }
        if item.image_data.len() > MAX_CLOUD_CLIP_IMAGE_BYTES {
            item.image_data.clear();
        }
        if item.content.starts_with("data:") && item.content.len() > MAX_CLOUD_CLIP_IMAGE_BYTES {
            item.content.clear();
        }
        if item.content.len() > MAX_CLOUD_CLIP_CONTENT_BYTES {
            item.content = truncate_utf8_bytes(&item.content, MAX_CLOUD_CLIP_CONTENT_BYTES);
        }
        // Skip pure-screenshot entries that have no text/content payload after stripping image_data.
        if item.kind == "image" && item.image_data.is_empty() && item.content.trim().is_empty() {
            continue;
        }
        let item_bytes = item.title.len() + item.content.len() + item.image_data.len() + 256;
        if total_bytes + item_bytes > MAX_CLOUD_CLIP_TOTAL_BYTES {
            continue;
        }
        total_bytes += item_bytes;
        out.push(item);
    }

    out
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LivePassRoomDto {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub mode: String,
    pub host_name: String,
    pub linked_talk_channel_id: String,
    pub linked_project_id: String,
    pub transport_mode: String,
    pub sfu_url: String,
    pub e2ee_enabled: bool,
    pub lobby_enabled: bool,
    pub has_invite_token: bool,
    pub scheduled_at_ms: i64,
    pub status: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateLivePassRoomInput {
    pub slug: Option<String>,
    pub title: String,
    pub mode: Option<String>,
    pub host_name: Option<String>,
    pub linked_talk_channel_id: Option<String>,
    pub linked_project_id: Option<String>,
    pub transport_mode: Option<String>,
    pub sfu_url: Option<String>,
    pub e2ee_enabled: Option<bool>,
    pub lobby_enabled: Option<bool>,
    pub scheduled_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateLivePassRoomInput {
    pub title: Option<String>,
    pub mode: Option<String>,
    pub host_name: Option<String>,
    pub linked_talk_channel_id: Option<String>,
    pub linked_project_id: Option<String>,
    pub transport_mode: Option<String>,
    pub sfu_url: Option<String>,
    pub e2ee_enabled: Option<bool>,
    pub lobby_enabled: Option<bool>,
    pub scheduled_at_ms: Option<i64>,
    pub status: Option<String>,
}

fn sanitize_livepass_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_lowercase().chars() {
        let mapped = match ch {
            'á' | 'à' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'ő' => 'o',
            'ú' | 'ù' | 'û' | 'ü' | 'ű' => 'u',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        };
        if mapped == '-' {
            if !prev_dash && !out.is_empty() {
                out.push('-');
            }
            prev_dash = true;
        } else {
            out.push(mapped);
            prev_dash = false;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let clean = out.trim_matches('-').to_string();
    if clean.is_empty() {
        format!("live-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        clean
    }
}

fn row_to_livepass_room(row: &rusqlite::Row<'_>) -> rusqlite::Result<LivePassRoomDto> {
    let token_hash: String = row.get(11)?;
    Ok(LivePassRoomDto {
        id: row.get(0)?,
        slug: row.get(1)?,
        title: row.get(2)?,
        mode: row.get(3)?,
        host_name: row.get(4)?,
        linked_talk_channel_id: row.get(5)?,
        linked_project_id: row.get(6)?,
        transport_mode: row.get(7)?,
        sfu_url: row.get(8)?,
        e2ee_enabled: row.get::<_, i64>(9)? != 0,
        lobby_enabled: row.get::<_, i64>(10)? != 0,
        has_invite_token: !token_hash.trim().is_empty(),
        scheduled_at_ms: row.get(12)?,
        status: row.get(13)?,
        created_at_ms: row.get(14)?,
        updated_at_ms: row.get(15)?,
    })
}

impl VaultManager {
    pub fn list_livepass_rooms(&self) -> Result<Vec<LivePassRoomDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, slug, title, mode, host_name, linked_talk_channel_id, linked_project_id,
                    transport_mode, sfu_url, e2ee_enabled, lobby_enabled, invite_token_hash,
                    scheduled_at_ms, status, created_at_ms, updated_at_ms
             FROM livepass_rooms
             ORDER BY updated_at_ms DESC",
        )?;
        let rows = stmt.query_map([], row_to_livepass_room)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_livepass_room(&self, id: &str) -> Result<Option<LivePassRoomDto>> {
        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, slug, title, mode, host_name, linked_talk_channel_id, linked_project_id,
                    transport_mode, sfu_url, e2ee_enabled, lobby_enabled, invite_token_hash,
                    scheduled_at_ms, status, created_at_ms, updated_at_ms
             FROM livepass_rooms WHERE id = ?1",
        )?;
        let mut rows = stmt.query([id])?;
        if let Some(r) = rows.next()? {
            Ok(Some(row_to_livepass_room(r)?))
        } else {
            Ok(None)
        }
    }

    pub fn create_livepass_room(&self, req: CreateLivePassRoomInput) -> Result<LivePassRoomDto> {
        let title = req.title.trim();
        if title.is_empty() {
            anyhow::bail!("LivePass room title is required");
        }
        let id = format!("lvp_{}", Uuid::new_v4().simple());
        let base_slug = sanitize_livepass_slug(req.slug.as_deref().unwrap_or(title));
        let now = now_unix_ms() as i64;
        let mode = match req.mode.as_deref() {
            Some("webinar") => "webinar",
            _ => "meeting",
        };
        let transport_mode = match req.transport_mode.as_deref() {
            Some("sfu") => "sfu",
            Some("p2p") => "p2p",
            _ => "hybrid",
        };
        let sfu_url = req
            .sfu_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("wss://live.skillpass.space/rtc")
            .to_string();
        let e2ee = req.e2ee_enabled.unwrap_or(true);
        let lobby = req.lobby_enabled.unwrap_or(true);

        let conn = self.conn.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut final_slug = base_slug.clone();
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM livepass_rooms WHERE slug = ?1",
                [&final_slug],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if exists > 0 {
            final_slug = format!("{base_slug}-{}", &id[4..8]);
        }

        let host_name = req.host_name.unwrap_or_default().trim().to_string();
        let linked_talk_channel_id = req.linked_talk_channel_id.unwrap_or_default().trim().to_string();
        let linked_project_id = req.linked_project_id.unwrap_or_default().trim().to_string();

        conn.execute(
            "INSERT INTO livepass_rooms (
                id, slug, title, mode, host_name, linked_talk_channel_id, linked_project_id,
                transport_mode, sfu_url, e2ee_enabled, lobby_enabled, invite_token_hash,
                scheduled_at_ms, status, created_at_ms, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, '', ?12, 'scheduled', ?13, ?13)",
            params![
                id,
                final_slug,
                title,
                mode,
                host_name,
                linked_talk_channel_id,
                linked_project_id,
                transport_mode,
                sfu_url,
                if e2ee { 1i64 } else { 0i64 },
                if lobby { 1i64 } else { 0i64 },
                req.scheduled_at_ms.unwrap_or(0),
                now
            ],
        )?;

        Ok(LivePassRoomDto {
            id,
            slug: final_slug,
            title: title.to_string(),
            mode: mode.to_string(),
            host_name,
            linked_talk_channel_id,
            linked_project_id,
            transport_mode: transport_mode.to_string(),
            sfu_url,
            e2ee_enabled: e2ee,
            lobby_enabled: lobby,
            has_invite_token: false,
            scheduled_at_ms: req.scheduled_at_ms.unwrap_or(0),
            status: "scheduled".to_string(),
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_livepass_room(
        &self,
        id: &str,
        req: UpdateLivePassRoomInput,
    ) -> Result<Option<LivePassRoomDto>> {
        let Some(mut cur) = self.get_livepass_room(id)? else {
            return Ok(None);
        };
        if let Some(v) = req.title {
            let t = v.trim();
            if !t.is_empty() {
                cur.title = t.to_string();
            }
        }
        if let Some(v) = req.mode {
            cur.mode = if v == "webinar" { "webinar".into() } else { "meeting".into() };
        }
        if let Some(v) = req.host_name {
            cur.host_name = v.trim().to_string();
        }
        if let Some(v) = req.linked_talk_channel_id {
            cur.linked_talk_channel_id = v.trim().to_string();
        }
        if let Some(v) = req.linked_project_id {
            cur.linked_project_id = v.trim().to_string();
        }
        if let Some(v) = req.transport_mode {
            cur.transport_mode = match v.as_str() {
                "sfu" => "sfu".into(),
                "p2p" => "p2p".into(),
                _ => "hybrid".into(),
            };
        }
        if let Some(v) = req.sfu_url {
            let s = v.trim();
            if !s.is_empty() {
                cur.sfu_url = s.to_string();
            }
        }
        if let Some(v) = req.e2ee_enabled {
            cur.e2ee_enabled = v;
        }
        if let Some(v) = req.lobby_enabled {
            cur.lobby_enabled = v;
        }
        if let Some(v) = req.scheduled_at_ms {
            cur.scheduled_at_ms = v;
        }
        if let Some(v) = req.status {
            cur.status = match v.as_str() {
                "lobby" | "live" | "ended" | "archived" => v,
                _ => "scheduled".into(),
            };
        }
        cur.updated_at_ms = now_unix_ms() as i64;
        self.conn
            .lock()
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .execute(
            "UPDATE livepass_rooms SET
                title = ?2, mode = ?3, host_name = ?4, linked_talk_channel_id = ?5,
                linked_project_id = ?6, transport_mode = ?7, sfu_url = ?8,
                e2ee_enabled = ?9, lobby_enabled = ?10, scheduled_at_ms = ?11,
                status = ?12, updated_at_ms = ?13
             WHERE id = ?1",
            params![
                cur.id,
                cur.title,
                cur.mode,
                cur.host_name,
                cur.linked_talk_channel_id,
                cur.linked_project_id,
                cur.transport_mode,
                cur.sfu_url,
                if cur.e2ee_enabled { 1i64 } else { 0i64 },
                if cur.lobby_enabled { 1i64 } else { 0i64 },
                cur.scheduled_at_ms,
                cur.status,
                cur.updated_at_ms
            ],
        )?;
        Ok(Some(cur))
    }

    pub fn delete_livepass_room(&self, id: &str) -> Result<bool> {
        let changed = self
            .conn
            .lock()
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .execute("DELETE FROM livepass_rooms WHERE id = ?1", [id])?;
        Ok(changed > 0)
    }

    pub fn rotate_livepass_invite_hash(&self, id: &str, sha256_hash: &str) -> Result<bool> {
        let now = now_unix_ms() as i64;
        let changed = self
            .conn
            .lock()
            .map_err(|e| anyhow::anyhow!("{e}"))?
            .execute(
                "UPDATE livepass_rooms SET invite_token_hash = ?2, updated_at_ms = ?3 WHERE id = ?1",
                params![id, sha256_hash, now],
            )?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn superapp_crud_and_conversions_work() {
        let tmp = std::env::temp_dir().join(format!("skillpass_superapp_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();

        // 1. ProjectPass CRUD (with datasheet, folder_uri & checklist)
        let prj = vm
            .create_project(CreateProjectReq {
                name: "AI Asszisztens Bevezetés".into(),
                description: "Ügyfél projekt".into(),
                status: "active".into(),
                color: "#2563eb".into(),
                tags: vec!["ai".into(), "enterprise".into()],
                owner_email: "istvan@skillpass.id".into(),
                client_name: "Példa Zrt.".into(),
                owner_name: "István".into(),
                start_date: "2026-12-01".into(),
                due_date: "2026-12-31".into(),
                budget: "1.5M Ft".into(),
                priority: "high".into(),
                repository_url: "https://github.com/superskiller/skillpass-space".into(),
                members: vec!["István".into(), "Anna".into()],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(prj.tags.len(), 2);
        assert_eq!(prj.client_name, "Példa Zrt.");
        assert_eq!(prj.members.len(), 2);

        vm.add_project_folder(
            &prj.id,
            AddProjectFolderReq {
                label: "Docs USB".into(),
                uri: "local:///Volumes/Work/Docs".into(),
                kind: "drive".into(),
                drive_id: "drv_1".into(),
                machine_name: "mac-studio".into(),
            },
        )
        .unwrap();
        let tsk = vm
            .create_project_task(
                &prj.id,
                CreateProjectTaskReq {
                    title: "Specifikáció véglegesítése".into(),
                    description: "MD áttekintés".into(),
                    status: "todo".into(),
                    priority: "high".into(),
                    assignee: "Anna".into(),
                    due_date: "2026-12-10".into(),
                    folder_uri: "local:///Volumes/Work/Docs".into(),
                    checklist: vec![TaskChecklistItemDto {
                        id: "c1".into(),
                        text: "Tartalom ellenőrzése".into(),
                        done: true,
                    }],
                    attachments: vec![TaskAttachmentDto {
                        name: "spec.md".into(),
                        uri: "local:///tmp/spec.md".into(),
                        kind: "editpass".into(),
                    }],
                    source_ref: "editpass".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(tsk.folder_uri, "local:///Volumes/Work/Docs");
        assert_eq!(tsk.checklist.len(), 1);
        let upd_tsk = vm
            .update_project_task(
                &prj.id,
                &tsk.id,
                UpdateProjectTaskReq {
                    status: Some("done".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(upd_tsk.status, "done");
        assert_eq!(vm.list_projects().unwrap().len(), 1);
        // Verify reopening VaultManager runs idempotent ensure_column cleanly
        drop(vm);
        let vm = VaultManager::open(tmp.clone()).unwrap();
        assert_eq!(vm.list_projects().unwrap()[0].client_name, "Példa Zrt.");

        // 2. TalkPass + Convert to Task & Project
        let channels = vm.list_talk_channels().unwrap();
        assert!(!channels.is_empty());
        let chn = &channels[0];
        let msg = vm
            .add_talk_message(
                &chn.id,
                CreateTalkMessageReq {
                    sender: "István".into(),
                    kind: "transcript".into(),
                    body: "Holnap indítjuk a tesztfázist".into(),
                    translated_body: "Tomorrow we start the test phase".into(),
                    lang: "hu".into(),
                    attachment_uri: "local:///tmp/notes.md".into(),
                    attachment_name: "notes.md".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(msg.kind, "transcript");
        let conv_task = vm
            .convert_talk_channel(
                &chn.id,
                ConvertTalkReq {
                    target: "task".into(),
                    title: Some("Tesztfázis indítása".into()),
                    project_id: Some(prj.id.clone()),
                },
            )
            .unwrap();
        assert!(conv_task.task.is_some());

        let conv_prj = vm
            .convert_talk_channel(
                &chn.id,
                ConvertTalkReq {
                    target: "project".into(),
                    title: Some("Meetingből létrejött projekt".into()),
                    project_id: None,
                },
            )
            .unwrap();
        assert!(conv_prj.project.is_some());

        // 3. SharePass download counter & revoke
        let shr = vm
            .create_share_link(CreateShareLinkReq {
                target_uri: "local:///tmp/report.pdf".into(),
                target_name: "report.pdf".into(),
                permission: "download".into(),
                password_hint: String::new(),
                expires_in_hours: 24,
                max_downloads: 1,
                publish_cloud: true,
                require_skillpass_login: true,
            })
            .unwrap();
        assert!(shr.public_url.starts_with("https://shr.skillpass.space/"));
        assert!(shr.require_skillpass_login);
        let upd = vm
            .update_share_cloud_state(
                &shr.id,
                true,
                "tok_abc123",
                "https://shr.skillpass.space/tok_abc123",
                "",
            )
            .unwrap()
            .unwrap();
        assert!(upd.cloud_published);
        assert_eq!(upd.cloud_token, "tok_abc123");
        assert_eq!(upd.public_url, "https://shr.skillpass.space/tok_abc123");
        let listed = vm.list_share_links().unwrap();
        assert_eq!(listed[0].cloud_token, "tok_abc123");
        let hit1 = vm.resolve_and_increment_share_slug(&shr.slug).unwrap();
        assert_eq!(hit1.unwrap().download_count, 1);
        // max_downloads=1 exceeded now:
        assert!(vm.resolve_and_increment_share_slug(&shr.slug).unwrap().is_none());

        // 4. RemotePass hosts + PIN rotate
        let rmt = vm
            .upsert_remote_host(UpsertRemoteHostReq {
                id: None,
                name: "Iroda Windows PC".into(),
                peer_id: "peer_win11".into(),
                host_os: "Windows 11".into(),
                endpoint_url: "192.168.1.44".into(),
                access_pin: String::new(),
                unattended_enabled: true,
                kind: "desktop".into(),
                notes: "Fő munkaállomás".into(),
            })
            .unwrap();
        assert_eq!(rmt.access_pin.len(), 6);
        let rot = vm.rotate_remote_host_pin(&rmt.id).unwrap();
        assert_eq!(rot.access_pin.len(), 6);

        // 5. Contacts & Tickets
        let cnt = vm
            .upsert_contact(UpsertContactReq {
                id: None,
                name: "Nagy Eszter".into(),
                email: "eszter@partner.hu".into(),
                phone: "+36301112233".into(),
                company: "Partner Kft.".into(),
                role_tag: "client".into(),
                skillpass_id: "sp_eszter".into(),
                notes: "Projektvezető".into(),
            })
            .unwrap();
        assert!(vm.list_contacts().unwrap().iter().any(|c| c.id == cnt.id));

        let tkt = vm
            .create_ticket(CreateTicketReq {
                title: "S3 kulcs frissítés".into(),
                category: "cloud".into(),
                priority: "low".into(),
                body: "Részletek".into(),
                external_url: String::new(),
            })
            .unwrap();
        assert_eq!(vm.list_tickets().unwrap().len(), 1);
        vm.update_ticket(
            &tkt.id,
            UpdateTicketReq {
                title: None,
                category: None,
                priority: None,
                status: Some("resolved".into()),
                body: None,
                external_url: None,
            },
        )
        .unwrap();

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn agentpass_and_cloud_snapshot_roundtrip_work() {
        let tmp_src = std::env::temp_dir().join(format!("skillpass_snap_src_{}", Uuid::new_v4().simple()));
        let vm_src = VaultManager::open(tmp_src.clone()).unwrap();

        let prj = vm_src
            .create_project(CreateProjectReq {
                name: "MCP Snapshot Project".into(),
                description: "Sync test".into(),
                status: "active".into(),
                color: "#2563eb".into(),
                tags: vec!["mcp".into()],
                owner_email: "".into(),
                client_name: "".into(),
                owner_name: "".into(),
                start_date: "".into(),
                due_date: "".into(),
                budget: "".into(),
                priority: "high".into(),
                repository_url: "".into(),
                members: vec![],
                boards: vec![
                    KanbanBoardDto {
                        id: "brd_main".into(),
                        name: "Fejlesztés".into(),
                        description: "Fő tábla".into(),
                        color: "#2563eb".into(),
                        columns: vec![
                            KanbanColumnDto {
                                id: "backlog".into(),
                                name: "Backlog".into(),
                                color: "#64748b".into(),
                                is_done: false,
                            },
                            KanbanColumnDto {
                                id: "shipped".into(),
                                name: "Kiszállítva".into(),
                                color: "#16a34a".into(),
                                is_done: true,
                            },
                        ],
                    },
                    KanbanBoardDto {
                        id: "brd_qa".into(),
                        name: "QA".into(),
                        description: String::new(),
                        color: "#059669".into(),
                        columns: vec![KanbanColumnDto {
                            id: "verify".into(),
                            name: "Ellenőrzés".into(),
                            color: "#059669".into(),
                            is_done: false,
                        }],
                    },
                ],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(prj.boards.len(), 2);

        let sub_fin = vm_src
            .create_project(CreateProjectReq {
                name: "Pénzügyi alprojekt".into(),
                parent_id: prj.id.clone(),
                department: "finance".into(),
                color: "#059669".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(sub_fin.parent_id, prj.id);
        assert_eq!(sub_fin.department, "finance");

        // Cycle prevention: parent cannot become child of its own subproject
        assert!(
            vm_src
                .update_project(
                    &prj.id,
                    UpdateProjectReq {
                        parent_id: Some(sub_fin.id.clone()),
                        ..Default::default()
                    },
                )
                .is_err()
        );

        let tsk_qa = vm_src
            .create_project_task(
                &prj.id,
                CreateProjectTaskReq {
                    title: "QA ellenőrzés".into(),
                    board_id: "brd_qa".into(),
                    status: "verify".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(tsk_qa.board_id, "brd_qa");

        let agent = vm_src
            .upsert_agent(UpsertAgentReq {
                id: Some("agt_mlx_qwen".into()),
                name: "MLX Qwen 2.5".into(),
                provider: "mlx".into(),
                kind: "local_llm".into(),
                endpoint_url: "http://127.0.0.1:8080".into(),
                model_name: "Qwen2.5-7B-4bit".into(),
                binary_path: "".into(),
                status: "online".into(),
                capabilities: vec!["local".into()],
                notes: "Local MLX".into(),
            })
            .unwrap();

        let sess = vm_src
            .create_agent_session(CreateAgentSessionReq {
                agent_id: agent.id.clone(),
                agent_name: agent.name.clone(),
                provider: agent.provider.clone(),
                project_id: prj.id.clone(),
                task_id: String::new(),
                talk_channel_id: "chn_general".into(),
                title: "Analyze repo".into(),
                status: "completed".into(),
                prompt: "Create checklist".into(),
                response_text: "- Build MCP\n- Sync to space".into(),
            })
            .unwrap();
        assert_eq!(vm_src.list_agent_sessions(Some(&prj.id)).unwrap().len(), 1);
        assert_eq!(sess.status, "completed");

        vm_src
            .upsert_contact(UpsertContactReq {
                id: None,
                name: "Kovács Béla".into(),
                email: "bela@example.com".into(),
                phone: "".into(),
                company: "SuperSkiller".into(),
                role_tag: "colleague".into(),
                skillpass_id: "sp_bela".into(),
                notes: "".into(),
            })
            .unwrap();

        let snap = vm_src
            .export_superapp_snapshot(&SnapshotExportMask {
                projects: true,
                talkpass: true,
                contacts: true,
                drives: true,
                agents: true,
                remote_hosts: true,
                shares_tickets: true,
                notes: true,
                automations: true,
                clipboard_items: true,
            })
            .unwrap();

        let tmp_dst = std::env::temp_dir().join(format!("skillpass_snap_dst_{}", Uuid::new_v4().simple()));
        let vm_dst = VaultManager::open(tmp_dst.clone()).unwrap();
        let stats = vm_dst.import_superapp_snapshot(&snap).unwrap();
        assert_eq!(stats.projects_imported, 2);
        assert_eq!(stats.agents_imported, 1);
        assert_eq!(stats.agent_sessions_imported, 1);
        assert_eq!(stats.contacts_imported, 1);
        let dst_prj = vm_dst
            .list_projects()
            .unwrap()
            .into_iter()
            .find(|p| p.id == prj.id)
            .unwrap();
        assert_eq!(dst_prj.boards.len(), 2);
        assert_eq!(dst_prj.tasks[0].board_id, "brd_qa");
        let dst_sub = vm_dst
            .list_projects()
            .unwrap()
            .into_iter()
            .find(|p| p.id == sub_fin.id)
            .unwrap();
        assert_eq!(dst_sub.parent_id, prj.id);
        assert_eq!(dst_sub.department, "finance");
        // Deleting parent re-parents subproject cleanly to root
        assert!(vm_dst.delete_project(&prj.id).unwrap());
        let reparented = vm_dst
            .list_projects()
            .unwrap()
            .into_iter()
            .find(|p| p.id == sub_fin.id)
            .unwrap();
        assert_eq!(reparented.parent_id, "");
        assert_eq!(vm_dst.list_agents().unwrap()[0].provider, "mlx");

        let _ = fs::remove_dir_all(&tmp_src);
        let _ = fs::remove_dir_all(&tmp_dst);
    }

    #[test]
    fn devices_directory_and_snapshot_sync_work() {
        let tmp_src =
            std::env::temp_dir().join(format!("skillpass_dev_src_{}", Uuid::new_v4().simple()));
        let vm_src = VaultManager::open(tmp_src.clone()).unwrap();

        let initial = vm_src
            .upsert_device(&DeviceDirectoryDto {
                id: "dev-mac-studio".into(),
                device_name: "MacStudio-M4".into(),
                custom_name: "".into(),
                color: "#1d6fe0".into(),
                os: "macos aarch64".into(),
                peer_id: "12D3KooWTest".into(),
                remote_node_id: "a".repeat(64),
                app_version: "2.51.2".into(),
                owner_sub: "usr_owner".into(),
                owner_name: "Kerek István".into(),
                owner_email: "istvan@example.com".into(),
                logged_in_users: vec![
                    DeviceLoginRecordDto {
                        user_sub: "usr_owner".into(),
                        user_name: "Kerek István".into(),
                        user_email: "istvan@example.com".into(),
                        last_seen_ms: 1_700_000_001_000,
                        is_owner: Some(true),
                    },
                    DeviceLoginRecordDto {
                        user_sub: "usr_other".into(),
                        user_name: "Kolléga".into(),
                        user_email: "kollega@example.com".into(),
                        last_seen_ms: 1_700_000_002_000,
                        is_owner: Some(false),
                    },
                ],
                last_seen_ms: 1_700_000_002_000,
                notes: "".into(),
                updated_at_ms: 1_700_000_002_000,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(initial.logged_in_users.len(), 2);

        let customized = vm_src
            .update_device_customization(
                &initial.id,
                &initial.device_name,
                "Fő Stúdió Gép",
                "#0d9488",
                "6 monitoros host",
            )
            .unwrap();
        assert_eq!(customized.custom_name, "Fő Stúdió Gép");
        assert_eq!(customized.color, "#0d9488");

        // Heartbeat with older updated_at_ms preserves web/manual custom_name & color
        let after_heartbeat = vm_src
            .upsert_device(&DeviceDirectoryDto {
                id: "dev-mac-studio".into(),
                device_name: "MacStudio-M4".into(),
                custom_name: "".into(),
                color: "#1d6fe0".into(),
                os: "macos aarch64".into(),
                peer_id: "12D3KooWTest".into(),
                remote_node_id: String::new(),
                app_version: String::new(),
                owner_sub: "usr_owner".into(),
                owner_name: "Kerek István".into(),
                owner_email: "istvan@example.com".into(),
                logged_in_users: vec![],
                last_seen_ms: customized.last_seen_ms + 5000,
                notes: "".into(),
                updated_at_ms: 1000,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(after_heartbeat.custom_name, "Fő Stúdió Gép");
        assert_eq!(after_heartbeat.color, "#0d9488");
        assert_eq!(after_heartbeat.remote_node_id, "a".repeat(64));

        let snap = vm_src
            .export_superapp_snapshot(&SnapshotExportMask {
                contacts: true,
                ..Default::default()
            })
            .unwrap();
        let tmp_dst =
            std::env::temp_dir().join(format!("skillpass_dev_dst_{}", Uuid::new_v4().simple()));
        let vm_dst = VaultManager::open(tmp_dst.clone()).unwrap();
        let stats = vm_dst.import_superapp_snapshot(&snap).unwrap();
        assert_eq!(stats.devices_imported, 1);
        let dst_devs = vm_dst.list_devices().unwrap();
        assert_eq!(dst_devs.len(), 1);
        assert_eq!(dst_devs[0].custom_name, "Fő Stúdió Gép");
        assert_eq!(dst_devs[0].logged_in_users.len(), 2);
        assert_eq!(dst_devs[0].remote_node_id, "a".repeat(64));

        let _ = fs::remove_dir_all(&tmp_src);
        let _ = fs::remove_dir_all(&tmp_dst);
    }

    #[test]
    fn superapp_snapshot_roundtrips_notes_with_lww_merge() {
        let tmp_src =
            std::env::temp_dir().join(format!("skillpass_notes_src_{}", Uuid::new_v4().simple()));
        let tmp_dst =
            std::env::temp_dir().join(format!("skillpass_notes_dst_{}", Uuid::new_v4().simple()));
        let vm_src = VaultManager::open(tmp_src.clone()).unwrap();
        let vm_dst = VaultManager::open(tmp_dst.clone()).unwrap();

        let created = vm_src
            .create_note(crate::CreateNoteReq {
                title: "S25 Ultra szinkron jegyzet".into(),
                body: "# Feladat\nMarkdown tartalom".into(),
                color: "#2563EB".into(),
                pinned: true,
                labels: vec!["s25".into(), "fontos".into()],
                folder: "Telefon".into(),
                sync_scope: "cloud".into(),
                share_scope: "workspace".into(),
                checklist: vec![crate::NoteChecklistItemDto {
                    id: "c1".into(),
                    text: "Teszt pipa".into(),
                    done: true,
                }],
                ..Default::default()
            })
            .unwrap();

        let snap = vm_src
            .export_superapp_snapshot(&SnapshotExportMask {
                notes: true,
                ..Default::default()
            })
            .unwrap();
        let stats = vm_dst.import_superapp_snapshot(&snap).unwrap();
        assert_eq!(stats.notes_imported, 1);

        let dst_notes = vm_dst.list_notes().unwrap();
        assert_eq!(dst_notes.len(), 1);
        assert_eq!(dst_notes[0].color, "#2563EB");
        assert_eq!(dst_notes[0].labels, vec!["s25", "fontos"]);
        assert_eq!(dst_notes[0].checklist.len(), 1);

        // Local newer edit on destination should NOT be overwritten by older incoming note
        vm_dst
            .update_note(
                &created.id,
                crate::UpdateNoteReq {
                    title: Some("Helyi újabb cím".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        let mut stale_snap = snap;
        if let Some(ref mut vec) = stale_snap.notes {
            vec[0].updated_at_ms = created.updated_at_ms.saturating_sub(5_000);
            vec[0].title = "Régi felülíró cím".into();
        }
        let stats_stale = vm_dst.import_superapp_snapshot(&stale_snap).unwrap();
        assert_eq!(stats_stale.notes_imported, 0);
        assert_eq!(vm_dst.list_notes().unwrap()[0].title, "Helyi újabb cím");

        let _ = fs::remove_dir_all(&tmp_src);
        let _ = fs::remove_dir_all(&tmp_dst);
    }

    #[test]
    fn talk_identity_fields_and_synced_merge_work() {
        let tmp_mac =
            std::env::temp_dir().join(format!("skillpass_talk_mac_{}", Uuid::new_v4().simple()));
        let tmp_win =
            std::env::temp_dir().join(format!("skillpass_talk_win_{}", Uuid::new_v4().simple()));
        let vm_mac = VaultManager::open(tmp_mac.clone()).unwrap();
        let vm_win = VaultManager::open(tmp_win.clone()).unwrap();

        let dm = vm_mac
            .ensure_direct_talk_channel(
                "dm_device",
                "node-mac",
                "node-win",
                "Windows-Laptop",
                "Közvetlen gép-gép kapcsolat",
                "Windows-Laptop",
                serde_json::json!({ "os": "windows x86_64" }),
                vec!["Kerek-MacBook-Pro".into(), "Windows-Laptop".into()],
                "Kerek-MacBook-Pro",
                "sub_istvan",
            )
            .unwrap();
        assert_eq!(dm.target_type, "dm_device");

        let user_msg = vm_mac
            .add_talk_message(
                &dm.id,
                CreateTalkMessageReq {
                    sender: "István".into(),
                    kind: "text".into(),
                    body: "Szia Windows!".into(),
                    sender_type: "user".into(),
                    sender_skillpass_id: "sub_istvan".into(),
                    sender_email: "istvan@skillpass.id".into(),
                    sender_verified: true,
                    sender_device_id: "node-mac".into(),
                    sender_device_name: "Kerek-MacBook-Pro".into(),
                    sender_device_os: "macos aarch64".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let agent_msg = vm_mac
            .add_talk_message(
                &dm.id,
                CreateTalkMessageReq {
                    sender: "Claude Code".into(),
                    kind: "agent_response".into(),
                    body: "Kész a build!".into(),
                    sender_type: "agent".into(),
                    sender_agent_id: "agt_1".into(),
                    sender_agent_provider: "claude".into(),
                    sender_agent_model: "claude-sonnet".into(),
                    sender_device_id: "node-mac".into(),
                    sender_device_name: "Kerek-MacBook-Pro".into(),
                    sender_device_os: "macos aarch64".into(),
                    ..Default::default()
                },
            )
            .unwrap();

        // Sync message ahead of channel metadata to Windows vault (must auto-create + remain idempotent)
        assert!(vm_win.upsert_talk_message_synced(&user_msg).unwrap());
        assert!(!vm_win.upsert_talk_message_synced(&user_msg).unwrap());
        assert!(vm_win.upsert_talk_channel_synced(&dm).unwrap());
        assert!(vm_win.upsert_talk_message_synced(&agent_msg).unwrap());

        let win_msgs = vm_win.list_talk_messages(&dm.id).unwrap();
        assert_eq!(win_msgs.len(), 2);
        assert!(win_msgs[0].sender_verified);
        assert_eq!(win_msgs[0].sender_skillpass_id, "sub_istvan");
        assert_eq!(win_msgs[0].sender_device_name, "Kerek-MacBook-Pro");
        assert_eq!(win_msgs[1].sender_type, "agent");
        assert_eq!(win_msgs[1].sender_agent_provider, "claude");

        let _ = fs::remove_dir_all(&tmp_mac);
        let _ = fs::remove_dir_all(&tmp_win);
    }

    #[test]
    fn talk_direct_channel_id_is_symmetric_across_machines() {
        let a_to_b = compute_direct_channel_id("dm_device", "NODE_MAC", "NODE_WIN");
        let b_to_a = compute_direct_channel_id("dm_device", "node_win", "node_mac");
        assert_eq!(a_to_b, b_to_a);
        assert!(a_to_b.starts_with("chn_dm_dev_"));

        let u1 = compute_direct_channel_id("dm_user", "Sub_A", "Sub_B");
        let u2 = compute_direct_channel_id("dm_user", "sub_b", "sub_a");
        assert_eq!(u1, u2);
        assert!(u1.starts_with("chn_dm_usr_"));
    }

    #[test]
    fn rolepass_and_connectpass_crud_work() {
        let tmp = std::env::temp_dir().join(format!("sp_roles_conn_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        let roles = vm.list_roles().unwrap();
        assert!(roles.len() >= 5);

        let custom = vm
            .upsert_role(
                None,
                &UpsertRoleReq {
                    name: "Teszt Partner".into(),
                    subject_type: "supplier".into(),
                    machine_access_level: "full_lan_only".into(),
                    storage_scope_kind: "single_folder".into(),
                    storage_targets: vec!["/Users/shared/drops".into()],
                    storage_actions: vec!["read".into()],
                    ai_model_allowed: true,
                    ai_daily_token_limit: 5000,
                    ..Default::default()
                },
            )
            .unwrap();
        let eval_wan = vm
            .evaluate_role_access(&RoleAccessEvalReq {
                role_id: Some(custom.id.clone()),
                is_lan: false,
                action: "remote_admin_write".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(!eval_wan.allowed);
        let eval_lan = vm
            .evaluate_role_access(&RoleAccessEvalReq {
                role_id: Some(custom.id.clone()),
                is_lan: true,
                action: "remote_admin_write".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(eval_lan.allowed);

        let ch = vm
            .upsert_connect_channel(
                None,
                &UpsertConnectChannelReq {
                    name: "Dev Telegram".into(),
                    provider: "telegram".into(),
                    auth_mode: "api_key".into(),
                    sync_scope: "local_only".into(),
                    enabled: true,
                    ..Default::default()
                },
                Some("sec_123"),
            )
            .unwrap();
        assert!(ch.has_secret);
        let msg = vm
            .create_connect_message(
                &ch.id,
                &CreateConnectMessageReq {
                    sender_kind: "agent".into(),
                    sender_label: "OpsBot".into(),
                    body: "Riasztás vázlat".into(),
                    status: "draft".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(msg.status, "draft");
        let edited = vm
            .update_connect_message(
                &msg.id,
                &UpdateConnectMessageReq {
                    body: Some("Elküldött üzenet".into()),
                    status: Some("sent".into()),
                    ..Default::default()
                },
            )
            .unwrap()
            .unwrap();
        assert_eq!(edited.status, "sent");
        assert!(
            vm.has_connect_message_metadata_token(&ch.id, "\"telegram_update_id\":42")
                .unwrap()
                == false
        );
        let in_msg = vm
            .create_connect_message(
                &ch.id,
                &CreateConnectMessageReq {
                    direction: "inbound".into(),
                    sender_kind: "external".into(),
                    sender_label: "@kerek".into(),
                    body: "/start".into(),
                    status: "received".into(),
                    metadata_json: r#"{"telegram_update_id":42,"chat_id":"1001"}"#.into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(
            vm.has_connect_message_metadata_token(&ch.id, "\"telegram_update_id\":42")
                .unwrap()
        );
        assert!(vm.get_connect_message(&in_msg.id).unwrap().is_some());
        assert!(vm.soft_delete_connect_message(&msg.id).unwrap());
        assert!(vm.soft_delete_connect_message(&in_msg.id).unwrap());
        assert_eq!(vm.list_connect_messages(&ch.id, 10).unwrap().len(), 0);

        // ProjectTask source_ref lookup for SignPass Kanban sync
        let p = vm.create_project(CreateProjectReq {
            name: "Szerződések".into(),
            ..Default::default()
        }).unwrap();
        let t = vm.create_project_task(&p.id, CreateProjectTaskReq {
            title: "NDA aláírás".into(),
            source_ref: "signpass:env_abc123".into(),
            ..Default::default()
        }).unwrap();
        let found = vm.find_project_tasks_by_source_ref("signpass:env_abc123").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, t.id);

        // LWW merge test for Win + Mac ProjectPass sync
        let mac_local = vm
            .create_project_task(
                &p.id,
                CreateProjectTaskReq {
                    title: "Mac task".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let mut stale_copy = mac_local.clone();
        stale_copy.title = "Old stale title".into();
        stale_copy.updated_at_ms = mac_local.updated_at_ms.saturating_sub(10_000);
        let mut win_only = mac_local.clone();
        win_only.id = "win_task_001".into();
        win_only.title = "Windows task".into();
        win_only.updated_at_ms = mac_local.updated_at_ms + 1_000;
        let mut incoming_proj = vm.list_projects().unwrap().into_iter().find(|x| x.id == p.id).unwrap();
        incoming_proj.tasks = vec![stale_copy, win_only];
        vm.import_superapp_snapshot(&SuperAppSnapshotDto {
            projects: Some(vec![incoming_proj]),
            ..Default::default()
        })
        .unwrap();
        let merged_proj = vm.list_projects().unwrap().into_iter().find(|x| x.id == p.id).unwrap();
        assert_eq!(
            merged_proj.tasks.iter().find(|x| x.id == mac_local.id).unwrap().title,
            "Mac task",
            "stale incoming task must NOT overwrite newer local task"
        );
        assert!(
            merged_proj.tasks.iter().any(|x| x.id == "win_task_001" && x.title == "Windows task"),
            "union merge must add Windows-only task"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_export_superapp_snapshot_strips_large_clipboard_images_and_preserves_local_on_import() {
        let tmp = std::env::temp_dir().join(format!("sp_clip_sync_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        let big_img = format!("data:image/png;base64,{}", "A".repeat(1_500_000));
        let mut created_ids = Vec::new();
        for i in 0..12 {
            let item = vm
                .create_clipboard_item(crate::CreateClipboardItemReq {
                    kind: if i == 0 { "text".into() } else { "image".into() },
                    title: format!("Screenshot {i}"),
                    content: if i == 0 {
                        "Important caption kept in cloud".into()
                    } else {
                        String::new()
                    },
                    image_data: big_img.clone(),
                    source_app: "ScreenPass".into(),
                    tags: vec!["capture".into()],
                    pinned: i == 0,
                    ..Default::default()
                })
                .unwrap();
            created_ids.push(item.id);
        }
        vm.create_clipboard_item(crate::CreateClipboardItemReq {
            kind: "text".into(),
            title: "Snippet".into(),
            content: "Hello cross-device sync".into(),
            source_app: "ClipPass".into(),
            ..Default::default()
        })
        .unwrap();
        let p = vm
            .create_project(CreateProjectReq {
                name: "Sync Verify Project".into(),
                description: "Must stay intact".into(),
                ..Default::default()
            })
            .unwrap();

        let snap = vm
            .export_superapp_snapshot(&SnapshotExportMask {
                projects: true,
                clipboard_items: true,
                ..Default::default()
            })
            .unwrap();
        let serialized = serde_json::to_vec(&snap).unwrap();
        assert!(
            serialized.len() < 100 * 1024,
            "cloud snapshot must stay compact (<100KB), got {} bytes",
            serialized.len()
        );
        let exported_clips = snap.clipboard_items.clone().unwrap();
        assert!(
            exported_clips
                .iter()
                .any(|c| c.content == "Hello cross-device sync"),
            "text clipboard item must be exported"
        );
        assert!(
            exported_clips
                .iter()
                .any(|c| c.id == created_ids[0] && c.image_data.is_empty() && c.content == "Important caption kept in cloud"),
            "annotated image item must keep text while stripping oversized image_data"
        );
        assert!(
            !exported_clips
                .iter()
                .any(|c| c.kind == "image" && c.image_data.is_empty() && c.content.trim().is_empty()),
            "pure screenshot items stripped of image_data must be omitted from JSON cloud snapshot"
        );
        assert_eq!(snap.projects.as_ref().unwrap().len(), 1);
        assert_eq!(snap.projects.as_ref().unwrap()[0].id, p.id);

        // Re-importing the stripped cloud snapshot with a newer timestamp must NOT wipe local image_data.
        let mut incoming_clip = exported_clips
            .into_iter()
            .find(|c| c.id == created_ids[0])
            .unwrap();
        incoming_clip.updated_at_ms += 5_000;
        incoming_clip.title = "Updated on Windows".into();
        vm.import_superapp_snapshot(&SuperAppSnapshotDto {
            clipboard_items: Some(vec![incoming_clip]),
            ..Default::default()
        })
        .unwrap();
        let reloaded = vm
            .list_clipboard_items()
            .unwrap()
            .into_iter()
            .find(|c| c.id == created_ids[0])
            .unwrap();
        assert_eq!(reloaded.title, "Updated on Windows");
        assert_eq!(
            reloaded.image_data.len(),
            big_img.len(),
            "local image_data must be preserved when importing stripped cloud entry"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_peer_fs_acl_drive_folder_ttl_and_traversal() {
        let tmp = std::env::temp_dir().join(format!("sp_peer_acl_{}", Uuid::new_v4().simple()));
        let vm = VaultManager::open(tmp.clone()).unwrap();
        let role_lan = vm
            .upsert_role(
                None,
                &UpsertRoleReq {
                    name: "LAN Writer".into(),
                    machine_access_level: "full_lan_only".into(),
                    storage_scope_kind: "specific_folders".into(),
                    storage_targets: vec!["/Volumes/Work".into()],
                    storage_actions: vec!["list".into(), "read".into(), "write".into(), "mkdir".into()],
                    ..Default::default()
                },
            )
            .unwrap();
        vm.upsert_role_assignment(&UpsertRoleAssignmentReq {
            role_id: role_lan.id.clone(),
            subject_type: "employee".into(),
            subject_id: "sub_alice".into(),
            subject_label: "alice@example.com".into(),
            machine_ids: vec!["node_mac".into()],
            drive_paths: vec!["/Volumes/Work".into()],
            actions_override: vec!["list".into(), "read".into(), "write".into()],
            expires_at_ms: now_unix_ms() + 3_600_000,
            ..Default::default()
        })
        .unwrap();

        // Allowed inside folder over LAN
        assert!(
            vm.evaluate_peer_fs_access("sub_alice", "alice@example.com", "node_mac", true, Some("/Volumes/Work/sub/a.txt"), "write")
                .unwrap()
                .allowed
        );
        // Denied sibling prefix attack (/Volumes/Work2)
        assert!(
            !vm.evaluate_peer_fs_access("sub_alice", "alice@example.com", "node_mac", true, Some("/Volumes/Work2/a.txt"), "read")
                .unwrap()
                .allowed
        );
        // Denied traversal
        assert!(
            !vm.evaluate_peer_fs_access("sub_alice", "alice@example.com", "node_mac", true, Some("/Volumes/Work/../secret"), "read")
                .unwrap()
                .allowed
        );
        // Denied over WAN (full_lan_only)
        assert!(
            !vm.evaluate_peer_fs_access("sub_alice", "alice@example.com", "node_mac", false, Some("/Volumes/Work/a.txt"), "read")
                .unwrap()
                .allowed
        );
        // Denied delete (not in actions_override)
        assert!(
            !vm.evaluate_peer_fs_access("sub_alice", "alice@example.com", "node_mac", true, Some("/Volumes/Work/a.txt"), "delete")
                .unwrap()
                .allowed
        );

        // Expired TTL assignment must be denied
        vm.upsert_role_assignment(&UpsertRoleAssignmentReq {
            role_id: role_lan.id,
            subject_type: "vendor".into(),
            subject_id: "sub_bob".into(),
            subject_label: "bob@example.com".into(),
            machine_ids: vec!["node_mac".into()],
            drive_paths: vec!["/Volumes/Work".into()],
            expires_at_ms: now_unix_ms().saturating_sub(1_000),
            ..Default::default()
        })
        .unwrap();
        let dec_bob = vm
            .evaluate_peer_fs_access("sub_bob", "bob@example.com", "node_mac", true, Some("/Volumes/Work/a.txt"), "read")
            .unwrap();
        assert!(!dec_bob.allowed);
        assert!(dec_bob.reason.contains("lejárt"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sync_tombstone_prevents_note_resurrection_and_supports_trash_restore_and_purge() {
        let dir_a = std::env::temp_dir().join(format!("rp_tb_a_{}", uuid::Uuid::new_v4().simple()));
        let dir_b = std::env::temp_dir().join(format!("rp_tb_b_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        let va = VaultManager::open(dir_a.clone()).unwrap();
        let vb = VaultManager::open(dir_b.clone()).unwrap();
        let mask = SnapshotExportMask {
            notes: true,
            projects: true,
            contacts: true,
            ..Default::default()
        };

        // 1. Create note on Vault A and sync to Vault B
        let note = va
            .create_note(crate::CreateNoteReq {
                title: "Fontos jegyzet".into(),
                body: "Ne vesszen el!".into(),
                ..Default::default()
            })
            .unwrap();
        let s1 = va.export_superapp_snapshot(&mask).unwrap();
        vb.import_superapp_snapshot(&s1).unwrap();
        assert_eq!(vb.list_notes().unwrap().len(), 1);

        // 2. Delete note on Vault A -> enters trash tombstone; stale S1 MUST NOT resurrect it!
        assert!(va.delete_note(&note.id).unwrap());
        assert!(va.list_notes().unwrap().is_empty());
        assert_eq!(va.list_sync_tombstones(false, Some("note")).unwrap().len(), 1);
        va.import_superapp_snapshot(&s1).unwrap();
        assert!(va.list_notes().unwrap().is_empty(), "stale snapshot must not resurrect deleted note");

        // 3. Export S2 (with tombstone) from A -> import into B -> B deletes note and puts it in B's trash!
        let s2 = va.export_superapp_snapshot(&mask).unwrap();
        let stats_b = vb.import_superapp_snapshot(&s2).unwrap();
        assert!(stats_b.tombstones_applied >= 1);
        assert!(vb.list_notes().unwrap().is_empty());
        assert_eq!(vb.list_sync_tombstones(false, Some("note")).unwrap().len(), 1);

        // 4. Restore note on Vault B -> export S3 -> import into A -> A restores note!
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(vb.restore_sync_trash_item("note", &note.id).unwrap());
        assert_eq!(vb.list_notes().unwrap().len(), 1);
        assert!(vb.list_sync_tombstones(false, Some("note")).unwrap().is_empty());
        let s3 = vb.export_superapp_snapshot(&mask).unwrap();
        va.import_superapp_snapshot(&s3).unwrap();
        assert_eq!(va.list_notes().unwrap().len(), 1, "cross-device restore must propagate");

        // 5. Delete + Purge on Vault A -> export S4 -> import into B -> purged and cannot be resurrected by S3!
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(va.delete_note(&note.id).unwrap());
        assert!(va.purge_sync_trash_item("note", &note.id).unwrap());
        assert!(va.list_sync_tombstones(false, Some("note")).unwrap().is_empty());
        let s4 = va.export_superapp_snapshot(&mask).unwrap();
        vb.import_superapp_snapshot(&s4).unwrap();
        assert!(vb.list_notes().unwrap().is_empty());
        assert!(vb.list_sync_tombstones(false, Some("note")).unwrap().is_empty());
        vb.import_superapp_snapshot(&s3).unwrap();
        assert!(vb.list_notes().unwrap().is_empty(), "purged tombstone must block stale restore snapshot");

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }

    #[test]
    fn livepass_rooms_crud_and_invite_hash_work() {
        let tmp = std::env::temp_dir().join(format!(
            "skillpass_livepass_{}",
            Uuid::new_v4().simple()
        ));
        let vm = VaultManager::open(tmp.clone()).unwrap();

        let created = vm
            .create_livepass_room(CreateLivePassRoomInput {
                slug: Some("demo-webinar".into()),
                title: "Q1 Product Webinar".into(),
                mode: Some("webinar".into()),
                host_name: Some("Istvan".into()),
                linked_talk_channel_id: Some("chn_1".into()),
                linked_project_id: Some("prj_1".into()),
                transport_mode: Some("hybrid".into()),
                sfu_url: None,
                e2ee_enabled: Some(true),
                lobby_enabled: Some(true),
                scheduled_at_ms: Some(1_800_000_000_000),
            })
            .unwrap();
        assert_eq!(created.slug, "demo-webinar");
        assert_eq!(created.mode, "webinar");
        assert!(created.e2ee_enabled);
        assert!(created.lobby_enabled);
        assert!(!created.has_invite_token);

        let rooms = vm.list_livepass_rooms().unwrap();
        assert_eq!(rooms.len(), 1);

        let updated = vm
            .update_livepass_room(
                &created.id,
                UpdateLivePassRoomInput {
                    title: Some("Q1 Live Keynote".into()),
                    status: Some("live".into()),
                    ..Default::default()
                },
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated.title, "Q1 Live Keynote");
        assert_eq!(updated.status, "live");

        assert!(
            vm.rotate_livepass_invite_hash(&created.id, "sha256_hash_demo_only")
                .unwrap()
        );
        let after_hash = vm.list_livepass_rooms().unwrap();
        assert!(after_hash[0].has_invite_token);

        assert!(vm.delete_livepass_room(&created.id).unwrap());
        assert!(vm.list_livepass_rooms().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
