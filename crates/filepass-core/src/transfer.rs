use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferMode {
    Copy,
    Move,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    #[default]
    OverwriteNewer,
    Overwrite,
    Skip,
    Rename,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferItemStatus {
    Pending,
    Running,
    Verifying,
    Done,
    Skipped,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferJobStatus {
    Queued,
    Running,
    Paused,
    Completed,
    CompletedWithErrors,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferItem {
    pub id: String,
    pub source_path: String,
    pub dest_path: String,
    pub total_bytes: u64,
    pub bytes_done: u64,
    pub status: TransferItemStatus,
    pub source_blake3: Option<String>,
    pub dest_blake3: Option<String>,
    pub error: Option<String>,
}

fn default_max_retries() -> u8 {
    1
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TransferErrorGroup {
    pub message: String,
    pub count: usize,
    #[serde(default)]
    pub sample_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TransferOptions {
    #[serde(default)]
    pub concurrency: Option<usize>,
    #[serde(default = "default_max_retries")]
    pub max_retries: u8,
    #[serde(default)]
    pub stop_on_error: bool,
    #[serde(default = "default_true_flag")]
    pub preserve_timestamps: bool,
    #[serde(default)]
    pub skip_hidden_system: bool,
    #[serde(default)]
    pub exclude_patterns: Vec<String>,
    #[serde(default)]
    pub bandwidth_limit_mbps: u32,
    #[serde(default)]
    pub sync_state_to_cloud: bool,
    /// Optional scheduling policy across transfer jobs: `"queued"` (wait for running job) or `"parallel"`.
    #[serde(default)]
    pub queue_mode: Option<String>,
}

impl Default for TransferOptions {
    fn default() -> Self {
        Self {
            concurrency: None,
            max_retries: 1,
            stop_on_error: false,
            preserve_timestamps: true,
            skip_hidden_system: false,
            exclude_patterns: Vec::new(),
            bandwidth_limit_mbps: 0,
            sync_state_to_cloud: false,
            queue_mode: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferPreflightRequest {
    pub sources: Vec<String>,
    pub dest_dir: String,
    #[serde(default)]
    pub skip_hidden_system: bool,
    #[serde(default)]
    pub exclude_patterns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferPreflightResponse {
    pub estimated_files: usize,
    pub estimated_bytes: u64,
    pub dest_free_bytes: u64,
    pub dest_total_bytes: u64,
    pub enough_space: bool,
    pub scan_truncated: bool,
    pub dest_volume_label: String,
    #[serde(default)]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinueTransferRequest {
    #[serde(default)]
    pub new_dest_dir: Option<String>,
    #[serde(default)]
    pub conflict_policy: Option<ConflictPolicy>,
    #[serde(default = "default_true_flag")]
    pub include_failed: bool,
    #[serde(default = "default_true_flag")]
    pub include_pending: bool,
    #[serde(default)]
    pub verify_after_copy: Option<bool>,
}

impl Default for ContinueTransferRequest {
    fn default() -> Self {
        Self {
            new_dest_dir: None,
            conflict_policy: None,
            include_failed: true,
            include_pending: true,
            verify_after_copy: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferJobItemsPage {
    pub job_id: String,
    pub total: usize,
    pub offset: usize,
    pub limit: usize,
    pub items: Vec<TransferItem>,
    #[serde(default)]
    pub error_groups: Vec<TransferErrorGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferJobCloudSnapshot {
    pub id: String,
    pub mode: TransferMode,
    #[serde(default)]
    pub label: Option<String>,
    pub status: TransferJobStatus,
    #[serde(default)]
    pub source_summary: String,
    #[serde(default)]
    pub dest_dir: String,
    pub total_files: usize,
    pub completed_files: usize,
    pub failed_files: usize,
    pub pending_files: usize,
    pub skipped_files: usize,
    pub total_bytes: u64,
    pub bytes_done: u64,
    pub verify_after_copy: bool,
    pub conflict_policy: ConflictPolicy,
    #[serde(default)]
    pub pause_reason: Option<String>,
    #[serde(default)]
    pub error_groups: Vec<TransferErrorGroup>,
    #[serde(default)]
    pub options: TransferOptions,
    pub updated_at_ms: u64,
    #[serde(default)]
    pub remaining_items: Vec<TransferItem>,
    #[serde(default)]
    pub remaining_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferJob {
    pub id: String,
    pub mode: TransferMode,
    pub verify_after_copy: bool,
    pub conflict_policy: ConflictPolicy,
    pub status: TransferJobStatus,
    pub total_files: usize,
    pub completed_files: usize,
    pub failed_files: usize,
    pub skipped_files: usize,
    #[serde(default)]
    pub pending_files: usize,
    pub total_bytes: u64,
    pub bytes_done: u64,
    pub speed_bps: u64,
    pub current_file: Option<String>,
    pub created_at_ms: u64,
    #[serde(default)]
    pub resumable: bool,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub pause_reason: Option<String>,
    #[serde(default)]
    pub dest_dir: Option<String>,
    #[serde(default)]
    pub source_summary: Option<String>,
    #[serde(default)]
    pub error_groups: Vec<TransferErrorGroup>,
    #[serde(default)]
    pub options: TransferOptions,
    #[serde(default)]
    pub items_truncated: bool,
    #[serde(default)]
    pub transfer_kind: String,
    #[serde(default)]
    pub source_machine: String,
    #[serde(default)]
    pub dest_machine: String,
    #[serde(default)]
    pub encryption_alg: String,
    #[serde(default)]
    pub transport_route: String,
    #[serde(default)]
    pub delta_saved_bytes: u64,
    #[serde(default)]
    pub wire_bytes: u64,
    pub items: Vec<TransferItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferAuditEntry {
    pub id: String,
    pub job_id: String,
    pub mode: String,
    pub label: String,
    pub actor_sub: String,
    pub device_name: String,
    pub source_summary: String,
    pub dest_summary: String,
    pub total_files: usize,
    pub completed_files: usize,
    pub failed_files: usize,
    pub total_bytes: u64,
    pub verified_blake3: bool,
    pub status: String,
    pub started_at_ms: u64,
    pub finished_at_ms: u64,
    pub duration_ms: u64,
    #[serde(default)]
    pub transfer_kind: String,
    #[serde(default)]
    pub source_machine: String,
    #[serde(default)]
    pub dest_machine: String,
    #[serde(default)]
    pub encryption_alg: String,
    #[serde(default)]
    pub transport_route: String,
    #[serde(default)]
    pub delta_saved_bytes: u64,
    #[serde(default)]
    pub wire_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateTransferRequest {
    pub sources: Vec<String>,
    pub dest_dir: String,
    pub mode: TransferMode,
    #[serde(default)]
    pub verify_after_copy: bool,
    #[serde(default)]
    pub conflict_policy: ConflictPolicy,
    #[serde(default)]
    pub target_name: Option<String>,
    #[serde(default)]
    pub options: TransferOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TransferEvent {
    JobUpdated { job: TransferJob },
    JobDeleted { job_id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CopyPassPlanItem {
    pub uri: String,
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub file_count: usize,
    pub size_bytes: u64,
    pub has_children: bool,
    pub scan_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CopyPassPlanRequest {
    pub sources: Vec<String>,
    pub dest_dir: String,
    #[serde(default)]
    pub expand_single_dir: bool,
    #[serde(default)]
    pub skip_hidden_system: bool,
    #[serde(default)]
    pub exclude_patterns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CopyPassPlanResponse {
    pub items: Vec<CopyPassPlanItem>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub dest_dir: String,
    pub dest_free_bytes: u64,
    pub dest_total_bytes: u64,
    pub dest_volume_label: String,
    pub enough_space: bool,
    pub scan_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CopyPassPreset {
    pub id: String,
    pub name: String,
    pub mode: TransferMode,
    #[serde(default)]
    pub dest_dir: String,
    #[serde(default)]
    pub verify_after_copy: bool,
    #[serde(default)]
    pub conflict_policy: ConflictPolicy,
    #[serde(default)]
    pub options: TransferOptions,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CopyPassInboxPayload {
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub dest_dir: Option<String>,
    #[serde(default)]
    pub mode: Option<TransferMode>,
    #[serde(default)]
    pub received_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PassIntentPayload {
    pub app_id: String,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub dest_dir: Option<String>,
    #[serde(default)]
    pub extra_json: String,
    #[serde(default)]
    pub received_at_ms: u64,
}
