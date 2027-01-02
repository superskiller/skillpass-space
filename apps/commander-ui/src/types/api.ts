export type VolumeKind =
  | "local_disk"
  | "removable_usb"
  | "network_mount"
  | "peer_drive"
  | "remote_server"
  | "cloud_drive"
  | "offline_catalog";

export interface VolumeInfo {
  id: string;
  label: string;
  mount_path: string;
  uri: string;
  kind: VolumeKind;
  fs_type: string;
  total_bytes: number;
  available_bytes: number;
  is_online: boolean;
  is_removable: boolean;
}

export type RedundancyLevel =
  | "unknown"
  | "red_one_copy"
  | "yellow_two_copies"
  | "green_three_plus";

export interface EntryBadges {
  redundancy: RedundancyLevel;
  copy_count: number;
  has_cloud: boolean;
  has_ai_md: boolean;
  has_par2: boolean;
  is_offline: boolean;
  share_mode?: string | null;
}

export interface FileEntry {
  name: string;
  uri: string;
  path: string;
  is_dir: boolean;
  is_archive: boolean;
  size: number;
  modified_ms: number;
  extension: string;
  readonly: boolean;
  blake3?: string | null;
  badges: EntryBadges;
}

export interface ListDirResponse {
  uri: string;
  parent_uri?: string | null;
  entries: FileEntry[];
  focus_name?: string | null;
}

export interface PreviewPayload {
  uri: string;
  name: string;
  size: number;
  mime_hint: string;
  is_text: boolean;
  text_preview?: string | null;
  truncated: boolean;
}

export type TransferMode = "copy" | "move";
export type ConflictPolicy = "overwrite_newer" | "overwrite" | "skip" | "rename";
export type TransferItemStatus = "pending" | "running" | "verifying" | "done" | "skipped" | "failed";
export type TransferJobStatus =
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "completed_with_errors"
  | "cancelled";

export interface TransferItem {
  id: string;
  source_path: string;
  dest_path: string;
  total_bytes: number;
  bytes_done: number;
  status: TransferItemStatus;
  source_blake3?: string | null;
  dest_blake3?: string | null;
  error?: string | null;
}

export interface TransferErrorGroup {
  message: string;
  count: number;
  sample_paths: string[];
}

export interface TransferOptions {
  concurrency?: number | null;
  max_retries: number;
  stop_on_error: boolean;
  preserve_timestamps: boolean;
  skip_hidden_system: boolean;
  exclude_patterns: string[];
  bandwidth_limit_mbps: number;
  sync_state_to_cloud: boolean;
  queue_mode?: "queued" | "parallel";
}

export interface TransferPreflightResponse {
  estimated_files: number;
  estimated_bytes: number;
  dest_free_bytes: number;
  dest_total_bytes: number;
  enough_space: boolean;
  scan_truncated: boolean;
  dest_volume_label: string;
  warning?: string | null;
}

export interface ContinueTransferRequest {
  new_dest_dir?: string | null;
  conflict_policy?: ConflictPolicy | null;
  include_failed?: boolean;
  include_pending?: boolean;
  verify_after_copy?: boolean | null;
}

export interface TransferJobItemsPage {
  job_id: string;
  total: number;
  offset: number;
  limit: number;
  items: TransferItem[];
  error_groups: TransferErrorGroup[];
}

export interface TransferJobCloudSnapshot {
  id: string;
  mode: TransferMode;
  label?: string | null;
  status: TransferJobStatus;
  source_summary: string;
  dest_dir: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  pending_files: number;
  skipped_files: number;
  total_bytes: number;
  bytes_done: number;
  verify_after_copy: boolean;
  conflict_policy: ConflictPolicy;
  pause_reason?: string | null;
  error_groups: TransferErrorGroup[];
  options: TransferOptions;
  updated_at_ms: number;
  remaining_items: TransferItem[];
  remaining_truncated: boolean;
}

export interface TransferJob {
  id: string;
  mode: TransferMode;
  verify_after_copy: boolean;
  conflict_policy: ConflictPolicy;
  status: TransferJobStatus;
  total_files: number;
  completed_files: number;
  failed_files: number;
  skipped_files: number;
  pending_files?: number;
  total_bytes: number;
  bytes_done: number;
  speed_bps: number;
  current_file?: string | null;
  created_at_ms: number;
  resumable?: boolean;
  label?: string | null;
  pause_reason?: string | null;
  dest_dir?: string | null;
  source_summary?: string | null;
  error_groups?: TransferErrorGroup[];
  options?: TransferOptions;
  items_truncated?: boolean;
  transfer_kind?: string;
  source_machine?: string;
  dest_machine?: string;
  encryption_alg?: string;
  transport_route?: string;
  delta_saved_bytes?: number;
  wire_bytes?: number;
  items: TransferItem[];
}

export interface TransferAuditEntry {
  id: string;
  job_id: string;
  mode: string;
  label: string;
  actor_sub: string;
  device_name: string;
  source_summary: string;
  dest_summary: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  total_bytes: number;
  verified_blake3: boolean;
  status: string;
  started_at_ms: number;
  finished_at_ms: number;
  duration_ms: number;
  transfer_kind?: string;
  source_machine?: string;
  dest_machine?: string;
  encryption_alg?: string;
  transport_route?: string;
  delta_saved_bytes?: number;
  wire_bytes?: number;
}

export interface MeshMachineDriveDto {
  id: string;
  label: string;
  mount_path: string;
  uri: string;
  total_bytes: number;
  free_bytes: number;
  is_online: boolean;
  is_removable: boolean;
  is_folder_grant: boolean;
  allowed_actions: string[];
  expires_at_ms: number;
}

export interface MeshMachinePickerDto {
  key: string;
  node_id: string;
  name: string;
  hostname: string;
  os: string;
  is_self: boolean;
  online: boolean;
  connection_kind: string;
  rtt_ms: number | null;
  access_kind: "self" | "same_skillpass_id" | "rolepass_grant" | string;
  pq_alg: string;
  drives: MeshMachineDriveDto[];
}

export type TransferEvent =
  | {
      type: "job_updated";
      job: TransferJob;
    }
  | {
      type: "job_deleted";
      job_id: string;
    };

export interface TransferAuditCloudSyncResult {
  ok: boolean;
  synced_to_cloud: boolean;
  count: number;
  snapshots_synced: number;
  note?: string | null;
}

export interface MergedTransferAuditResponse {
  entries: TransferAuditEntry[];
  local_count: number;
  cloud_count: number;
}

export interface CopyPassPlanItem {
  uri: string;
  path: string;
  name: string;
  is_dir: boolean;
  file_count: number;
  size_bytes: number;
  has_children: boolean;
  scan_truncated: boolean;
}

export interface CopyPassPlanResponse {
  items: CopyPassPlanItem[];
  total_files: number;
  total_bytes: number;
  dest_dir: string;
  dest_free_bytes: number;
  dest_total_bytes: number;
  dest_volume_label: string;
  enough_space: boolean;
  scan_truncated: boolean;
}

export interface CopyPassPreset {
  id: string;
  name: string;
  mode: TransferMode;
  dest_dir: string;
  verify_after_copy: boolean;
  conflict_policy: ConflictPolicy;
  options: TransferOptions;
  updated_at_ms: number;
}

export interface CopyPassInboxPayload {
  sources: string[];
  dest_dir?: string | null;
  mode?: TransferMode | null;
  received_at_ms: number;
}

export interface CopyPassOsIntegrationStatus {
  platform: string;
  installed: boolean;
  can_install: boolean;
  label: string;
  detail: string;
}

export interface DaemonConnection {
  url: string;
  token: string;
}

export interface DetectedBrowserDto {
  id: string;
  name: string;
  available: boolean;
  is_default: boolean;
}

export interface CustomLocale {
  code: string;
  name: string;
  strings: Record<string, string>;
}

export interface AndroidDeviceDiagnostics {
  manufacturer?: string;
  model?: string;
  device?: string;
  android_version?: string;
  sdk_int?: number;
  abis?: string;
  all_files_access?: boolean;
  storage_root_readable?: boolean;
  storage_root_entries?: number;
  package_name?: string;
  app_version?: string;
  error?: string;
}

export interface ClientErrorEntry {
  time: string;
  endpoint: string;
  transport: string;
  error: string;
}

export interface ClientDiagnosticsSnapshot {
  transport: "fetch" | "tauri-ipc";
  daemonUrl: string;
  isTauri: boolean;
  origin: string;
  platform: string;
  userAgent: string;
  viewport: string;
  androidDevice: AndroidDeviceDiagnostics | null;
  recentErrors: ClientErrorEntry[];
}

export interface DiagnosticsPayload {
  version: string;
  os: string;
  arch: string;
  hostname?: string;
  total_jobs: number;
  active_jobs: number;
  locales_dir: string;
  data_dirs?: {
    locales_dir: string;
    workspaces_dir: string;
    snapshots_dir: string;
    home_dir: string;
  };
  storage?: {
    volumes_count: number;
    volume_labels: string[];
    home_readable: boolean;
    android_storage_readable?: boolean | null;
    android_storage_entries?: number | null;
  };
  auth?: {
    authenticated: boolean;
    issuer_url: string;
    client_id: string;
    token_store_backend: string;
    last_error?: string | null;
  };
  sync?: {
    enabled: boolean;
    running: boolean;
    peers_total: number;
    peers_online: number;
    sync_dir: string;
    last_error?: string | null;
  };
  recent_errors: Array<{
    job_id: string;
    source_path: string;
    error?: string | null;
  }>;
}

export interface WorkspaceMemberDto {
  id: string;
  label: string;
  email: string;
  role: "owner" | "admin" | "editor" | "viewer" | "restricted_app" | string;
  allowed_apps: string[];
  allowed_widgets: string[];
  can_export: boolean;
  can_share: boolean;
  can_manage_data_sources: boolean;
}

export interface DataSourceProtectionDto {
  prevent_raw_export: boolean;
  encrypted_at_rest: boolean;
  watermark_queries: boolean;
  ai_inference_only: boolean;
  audit_reads: boolean;
}

export interface WorkspaceDataSourceDto {
  id: string;
  name: string;
  kind: "local_folder" | "sqlite" | "postgres" | "vector_kb" | "learning_db" | "api" | string;
  uri_or_dsn: string;
  description: string;
  protection: DataSourceProtectionDto;
}

export interface WorkspaceWebMenuItemDto {
  id: string;
  label_hu: string;
  label_en: string;
  url: string;
  icon?: string | null;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  description: string;
  left_uri: string;
  right_uri: string;
  show_hidden: boolean;
  theme: "dark" | "light";
  language: string;
  verify_after_copy: boolean;
  conflict_policy: ConflictPolicy;
  installed_apps: string[];
  pinned_widgets: string[];
  color?: string;
  members?: WorkspaceMemberDto[];
  data_sources?: WorkspaceDataSourceDto[];
  marketplace_items?: string[];
  published_to_marketplace?: boolean;
  default_app?: string | null;
  web_app_id?: string | null;
  web_app_url?: string | null;
  web_menus?: WorkspaceWebMenuItemDto[];
  updated_at_ms: number;
}

export interface ReleaseAssetDto {
  name: string;
  download_url: string;
  size: number;
}

export interface ReleaseEntryDto {
  tag: string;
  name: string;
  published_at: string;
  body: string;
  html_url: string;
  is_current: boolean;
  is_newer: boolean;
  is_older: boolean;
  assets?: ReleaseAssetDto[];
  recommended_download_url?: string | null;
  recommended_asset_name?: string | null;
}

export interface UpdateStatusDto {
  current_version: string;
  target: string;
  repo: string;
  latest_version?: string | null;
  update_available: boolean;
  staged_version?: string | null;
  staged_asset_name?: string | null;
  last_checked_ms: number;
  last_success_ms?: number;
  checking?: boolean;
  last_error?: string | null;
  releases: ReleaseEntryDto[];
  disk_free_bytes?: number;
  update_cache_bytes?: number;
  store_managed?: boolean;
}

export interface CleanupUpdateCacheRes {
  ok: boolean;
  freed_bytes: number;
  removed_items: number;
  available_bytes_after: number;
}

export interface UpdatePrefsDto {
  mode: "auto" | "notify" | "manual";
  check_interval_hours: number;
  check_interval_minutes?: number;
  keep_rollback_count: number;
  auto_backup_before_update: boolean;
}

export interface UpdateProgressDto {
  active: boolean;
  phase:
    | "idle"
    | "downloading"
    | "verifying"
    | "backing_up"
    | "ready"
    | "installing"
    | "done"
    | "error"
    | string;
  version: string;
  asset_name: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  speed_bps: number;
  eta_secs?: number | null;
  step_index: number;
  total_steps: number;
  message: string;
  error?: string | null;
  started_at_ms: number;
  updated_at_ms: number;
}

export interface LocalRollbackVersionDto {
  version: string;
  saved_at_ms: number;
  size_bytes: number;
  kind: string;
  path: string;
  asset_name: string;
}

export interface InstallUpdateResultDto {
  ok: boolean;
  path: string;
  launched: boolean;
  mode?: string;
  detail?: string;
}

export interface OidcEndpointsOverride {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  revocation_endpoint: string;
  end_session_endpoint: string;
}

export interface SkillPassAuthConfig {
  issuer_url: string;
  client_id: string;
  account_email: string;
  subject_id: string;
  connected: boolean;
  scopes?: string;
  org_id?: string;
  fixed_redirect_port?: number | null;
  custom_endpoints?: OidcEndpointsOverride | null;
  allow_insecure_http_issuer?: boolean;
}

export interface SkillPassUserProfile {
  sub: string;
  name?: string | null;
  email?: string | null;
  email_verified?: boolean | null;
  preferred_username?: string | null;
  picture?: string | null;
  membership_tier?: string | null;
  entitlements?: string[];
  is_superadmin?: boolean;
}

export interface SkillPassSessionStatusDto {
  authenticated: boolean;
  connected: boolean;
  needs_reauth: boolean;
  login_in_progress: boolean;
  pending_auth_url?: string | null;
  issuer_url: string;
  client_id: string;
  scopes: string;
  org_id: string;
  fixed_redirect_port?: number | null;
  allow_insecure_http_issuer: boolean;
  custom_endpoints?: OidcEndpointsOverride | null;
  user?: SkillPassUserProfile | null;
  has_refresh_token: boolean;
  access_token_expires_at_ms?: number | null;
  storage_backend: string;
  last_error?: string | null;
}

export interface SkillPassLoginStartResponse {
  started: boolean;
  auth_url: string;
  redirect_uri: string;
  browser_warning?: string | null;
}

export interface HybridPqPublicKeyDto {
  alg: string;
  key_id: string;
  mlkem768_ek_hex: string;
  x25519_pk_hex: string;
}

export interface VaultContainerMetaDto {
  id: string;
  label: string;
  original_name: string;
  original_path: string;
  original_size: number;
  original_blake3: string;
  container_path: string;
  container_size: number;
  pq_alg: string;
  pq_key_id: string;
  created_at_ms: number;
}

export interface VaultContainerOpenDto {
  id: string;
  dest_path: string;
  bytes_written: number;
  blake3_verified: boolean;
  blake3: string;
}

export interface VaultStatusDto {
  initialized: boolean;
  unlocked: boolean;
  vault_dir: string;
  secret_count: number;
  skillpass_auth: SkillPassAuthConfig;
  total_volumes: number;
  total_files: number;
  red_files: number;
  yellow_files: number;
  green_files: number;
  pq_algorithm?: string;
  pq_key_id?: string | null;
  auto_lock_minutes?: number;
  container_count?: number;
  recovery_words?: number;
}

export interface CloudSyncKeyStatusDto {
  mode: string;
  custom_passphrase_set: boolean;
  auto_e2e_ready: boolean;
  account_sub_present: boolean;
  vault_unlocked: boolean;
}

export interface SecretMetaDto {
  id: string;
  name: string;
  kind: string;
  preview: string;
  created_at_ms: number;
}

export interface CatalogVolumeDto {
  id: string;
  label: string;
  mount_path: string;
  fs_type: string;
  total_bytes: number;
  available_bytes: number;
  last_seen_ms: number;
  is_cloud: boolean;
  is_online: boolean;
  file_count: number;
}

export interface ScanSummaryDto {
  volume_id: string;
  label: string;
  scanned_files: number;
  hashed_files: number;
  total_bytes: number;
}

export interface CatalogSearchHit {
  volume_id: string;
  volume_label: string;
  is_online: boolean;
  name: string;
  rel_path: string;
  catalog_uri: string;
  local_uri: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
  extension: string;
  blake3?: string | null;
  redundancy: RedundancyLevel;
  copy_count: number;
  has_cloud: boolean;
  copy_volumes: string[];
}

export interface SkillPassAppManifest {
  id: string;
  name: string;
  kind: string;
  tier: string;
  version: string;
  entry: string;
  permissions: string[];
  status: string;
}

export interface SyncEngineStatus {
  endpoint_id: string;
  connected_peers: number;
  known_peers: number;
  last_sync?: string | null;
  paused: boolean;
  state_label: string;
  available_update?: string | null;
}

export interface SyncTransferProgress {
  file_path: string;
  direction: string;
  peer_name: string;
  bytes_done: number;
  total_bytes: number;
  speed_bps: number;
  resumed_from_bytes: number;
}

export interface SyncPeerDto {
  endpoint_id: string;
  short_id: string;
  device_name: string;
  online: boolean;
  connection_kind: string;
  remote_addr?: string | null;
  rtt_ms?: number | null;
  last_seen_ms: number;
  file_count: number;
}

export type SyncFolderVisibility =
  | { mode: "shared_all" }
  | { mode: "local_only" }
  | { mode: "selected_peers"; allowed_peers: string[]; read_only_peers: string[] };

export interface SyncFolderDto {
  name: string;
  file_count: number;
  total_bytes: number;
  visibility: SyncFolderVisibility;
  visible_on_peers: string[];
  only_local: boolean;
}

export interface SyncFileDto {
  path: string;
  size: number;
  updated_at_ms: number;
  local_only: boolean;
  synced_peers: number;
  total_peers: number;
  missing_peers: string[];
}

export interface SyncTrashItem {
  id: string;
  stamp: string;
  rel_path: string;
  size: number;
}

export interface SyncDashboardDto {
  engine_mode: string;
  bridge_url?: string | null;
  status: SyncEngineStatus;
  key: string;
  role: string;
  device_name: string;
  sync_dir: string;
  sync_interval_secs: number;
  active_transfer?: SyncTransferProgress | null;
  peers: SyncPeerDto[];
  folders: SyncFolderDto[];
  files: SyncFileDto[];
  trash: SyncTrashItem[];
  last_error?: string | null;
}

export interface ExifMeta {
  date_taken?: string | null;
  camera_model?: string | null;
  camera_make?: string | null;
}

export type RenameCaseMode =
  | "unchanged"
  | "lower"
  | "upper"
  | "title"
  | "snake"
  | "kebab";

export interface MultiRenameRequest {
  uris: string[];
  mask: string;
  find: string;
  replace: string;
  case_sensitive: boolean;
  counter_start: number;
  counter_step: number;
  counter_pad: number;
  case_mode: RenameCaseMode;
  strip_accents: boolean;
}

export interface RenamePreviewItem {
  source_uri: string;
  source_path: string;
  old_name: string;
  new_name: string;
  dest_path: string;
  changed: boolean;
  conflict?: string | null;
  exif_date?: string | null;
  exif_model?: string | null;
}

export interface MultiRenamePreview {
  items: RenamePreviewItem[];
  changed_count: number;
  conflict_count: number;
}

export interface RenameSnapshotEntry {
  old_path: string;
  new_path: string;
}

export interface RenameSnapshot {
  id: string;
  created_at_ms: number;
  count: number;
  entries: RenameSnapshotEntry[];
}

export type CompareMode = "metadata" | "blake3" | "byte_exact";

export type CompareEntryStatus =
  | "only_left"
  | "only_right"
  | "newer_left"
  | "newer_right"
  | "different"
  | "equal";

export interface DirCompareItem {
  rel_path: string;
  is_dir: boolean;
  status: CompareEntryStatus;
  left_uri?: string | null;
  right_uri?: string | null;
  left_size?: number | null;
  right_size?: number | null;
  left_modified_ms?: number | null;
  right_modified_ms?: number | null;
}

export interface DirCompareResponse {
  left_uri: string;
  right_uri: string;
  mode: CompareMode;
  truncated: boolean;
  items: DirCompareItem[];
  summary: {
    only_left: number;
    only_right: number;
    different: number;
    equal: number;
  };
}

export interface FileDiffLine {
  kind: "same" | "add" | "del";
  left_line?: number | null;
  right_line?: number | null;
  text: string;
}

export interface HexDiffRow {
  offset: number;
  left_hex: string;
  right_hex: string;
  left_ascii: string;
  right_ascii: string;
  differs: boolean;
}

export interface FileDiffResponse {
  left_name: string;
  right_name: string;
  left_size: number;
  right_size: number;
  identical: boolean;
  is_binary: boolean;
  left_blake3: string;
  right_blake3: string;
  text_lines: FileDiffLine[];
  hex_rows: HexDiffRow[];
  truncated: boolean;
}

export interface DuplicateFileEntry {
  uri: string;
  path: string;
  name: string;
  modified_ms: number;
}

export interface DuplicateGroup {
  blake3: string;
  size: number;
  wasted_bytes: number;
  files: DuplicateFileEntry[];
}

export interface DuplicateScanResponse {
  root_uri: string;
  scanned_files: number;
  total_groups: number;
  total_wasted_bytes: number;
  groups: DuplicateGroup[];
}

export interface FileInspectResponse {
  uri: string;
  name: string;
  size: number;
  modified_ms: number;
  is_dir: boolean;
  blake3?: string | null;
  exif?: ExifMeta | null;
  line_count?: number | null;
}

export interface HotlistItem {
  uri: string;
  label: string;
}

export interface ProfileSyncMask {
  general: boolean;
  workspaces: boolean;
  hotlist: boolean;
  locales: boolean;
  sync_prefs: boolean;
  editor_prefs: boolean;
  app_settings: boolean;
  projects: boolean;
  talkpass: boolean;
  contacts: boolean;
  drives: boolean;
  agents: boolean;
  remote_hosts: boolean;
  shares_tickets: boolean;
  notes?: boolean;
  automations?: boolean;
  cloud_sync_enabled: boolean;
}

export interface FilePassAppSettings {
  dual_pane_default: boolean;
  show_hidden: boolean;
  verify_blake3: boolean;
  default_conflict_policy: string;
}

export interface EditPassAppSettings {
  autosave: boolean;
  confirm_unsaved_close: boolean;
  csv_colorize: boolean;
  font_size: number;
  editor_mode: string;
  show_project_explorer: boolean;
}

export interface ProjectPassAppSettings {
  default_view: string;
  auto_record_agent_talk: boolean;
  auto_link_project_folders: boolean;
}

export interface TalkPassAppSettings {
  default_lang: string;
  auto_translate: boolean;
  record_agent_sessions: boolean;
  notify_enabled?: boolean;
  bubble_enabled?: boolean;
  notify_scope?: TalkNotifyScope;
  notify_preview?: TalkNotifyPreview;
  notify_sound?: boolean;
  notify_dnd?: boolean;
  android_bg_service?: boolean;
}

export interface DrivePassAppSettings {
  auto_scan_on_mount: boolean;
  verify_bitrot_blake3: boolean;
  include_in_cloud_inventory: boolean;
}

export interface RemotePassAppSettings {
  allow_unattended: boolean;
  default_kind: string;
}

export interface AgentPassAppSettings {
  ollama_url: string;
  mlx_url: string;
  mcp_http_enabled: boolean;
  mcp_auto_log_talkpass: boolean;
}

export interface VaultAppSettings {
  auto_lock_minutes: number;
  require_321_alerts: boolean;
}

export interface AppSettingsBundle {
  filepass: FilePassAppSettings;
  editpass: EditPassAppSettings;
  projectpass: ProjectPassAppSettings;
  talkpass: TalkPassAppSettings;
  drivepass: DrivePassAppSettings;
  remotepass: RemotePassAppSettings;
  agentpass: AgentPassAppSettings;
  vault: VaultAppSettings;
}

export interface GeneralProfileSection {
  theme: string;
  language: string;
  show_hidden: boolean;
  verify_after_copy: boolean;
  conflict_policy: string;
  layout_mode: string;
  view_mode: string;
  sync_nav: boolean;
  active_workspace_id: string;
  installed_apps: string[];
  pinned_widgets: string[];
}

export interface SyncPrefsSection {
  device_name: string;
  sync_interval_secs: number;
}

export interface EditorPrefsSection {
  autosave: boolean;
  confirm_unsaved_close: boolean;
  csv_colorize: boolean;
  font_size: number;
  editor_mode: string;
}

export interface SpaceProfileSections {
  general: GeneralProfileSection;
  workspaces: WorkspaceDto[];
  hotlist: HotlistItem[];
  locales: CustomLocale[];
  sync_prefs: SyncPrefsSection;
  editor_prefs: EditorPrefsSection;
  app_settings?: AppSettingsBundle | null;
}

export interface TermsAcceptanceRecord {
  terms_version: string;
  accepted_at_ms: number;
  locale: string;
  app_version: string;
}

export interface TermsStatusDto {
  current_version: string;
  accepted: boolean;
  record?: TermsAcceptanceRecord | null;
}

export interface WebPassProbeResult {
  url: string;
  host: string;
  embeddable: boolean;
  reason: string;
  is_first_party: boolean;
  is_checkout_domain: boolean;
}

export interface SpaceProfileConfig {
  schema_version: number;
  app_id: string;
  updated_at_ms: number;
  account_sub?: string | null;
  cloud_endpoint_url: string;
  etag?: string | null;
  sync_mask: ProfileSyncMask;
  sections: SpaceProfileSections;
  terms_acceptance?: TermsAcceptanceRecord | null;
}

export interface ProfileContentSummaryDto {
  workspaces: number;
  installed_apps: number;
  hotlist: number;
  locales: number;
  projects: number;
  notes: number;
  agents: number;
  drives: number;
  contacts: number;
  talk_channels: number;
  talk_messages: number;
  automations: number;
  remote_hosts: number;
  clipboard_items: number;
  total_items: number;
}

export interface ProfileHistoryEntryDto {
  id: string;
  created_at_ms: number;
  source: string;
  label: string;
  size_bytes: number;
  etag?: string | null;
  has_superapp_snapshot: boolean;
  summary: ProfileContentSummaryDto;
}

export interface CloudPushConflictDto {
  code: string;
  reason: string;
  local_summary: ProfileContentSummaryDto;
  remote_summary: ProfileContentSummaryDto;
  remote_updated_at_ms: number;
  remote_etag?: string | null;
  saved_cloud_backup_id?: string | null;
}

export interface LocalProfileEntry {
  sub: string;
  name?: string | null;
  email?: string | null;
  preferred_username?: string | null;
  picture?: string | null;
  email_verified?: boolean | null;
  last_seen_ms: number;
  device_name: string;
  known_contact_note?: string | null;
  has_session?: boolean;
}

export interface DriveAccessLogEntry {
  timestamp_ms: number;
  user_sub: string;
  user_label: string;
  device_name: string;
  drive_label: string;
  mount_path: string;
  action: string;
}

export interface ProfileRegistryDto {
  active_sub?: string | null;
  profiles: LocalProfileEntry[];
  drive_access_log: DriveAccessLogEntry[];
}

export interface SwitchProfileResponse {
  registry: ProfileRegistryDto;
  profile: SpaceProfileConfig;
  auth_status?: SkillPassSessionStatusDto;
}

export interface CompanionAppDto {
  slug: string;
  app_id: string;
  name: string;
  short_name: string;
  tagline_hu: string;
  tagline_en: string;
  accent: string;
  installed: boolean;
  running: boolean;
  bundle_path: string;
  daemon_url: string;
  version: string;
  pid: number;
  machine_bound: boolean;
  binding_mode: string;
  device_bound_ok: boolean;
  authorized_for_account: boolean;
  closed_source: boolean;
  last_access_ms?: number | null;
  capabilities: string[];
}

export interface ShellAuditEntryDto {
  id: string;
  timestamp_ms: number;
  app_slug: string;
  app_name: string;
  account_sub: string;
  machine_id: string;
  resource_kind: string;
  action: string;
  summary: string;
  allowed: boolean;
  blake3_prev: string;
  blake3_hash: string;
}

export interface ImportedEcosystemAssetDto {
  id: string;
  source_domain: string;
  kind: "skill" | "agent" | "mcp";
  slug: string;
  name: string;
  description: string;
  target_path: string;
  enabled: boolean;
  created_at_ms: number;
}

export interface FleetDeviceDto {
  device_id: string;
  endpoint_id: string;
  device_name: string;
  os: string;
  is_current: boolean;
  online: boolean;
  app_version: string;
  latest_version: string;
  update_available: boolean;
  sync_level: "full_cloud_p2p" | "cloud_profile" | "p2p_lan" | "local_only";
  connection_kind: string;
  rtt_ms?: number | null;
  last_sync_ms: number;
  file_count: number;
}

export interface ShellStatusDto {
  ok: boolean;
  shell_installed: boolean;
  shell_version: string;
  machine_id: string;
  machine_name: string;
  active_sub?: string | null;
  companion_total: number;
  companion_installed: number;
  companion_running: number;
  audit_count: number;
  imported_count: number;
  download_url: string;
}

export type SyncActionDirection =
  | "left_to_right"
  | "right_to_left"
  | "delete_left"
  | "delete_right";

export interface SyncActionItem {
  rel_path: string;
  direction: SyncActionDirection;
}

export interface SyncExecuteResponse {
  ok: boolean;
  deleted_count: number;
  jobs: TransferJob[];
}

export interface DriveSharePolicy {
  own_devices: boolean;
  shared_device_ids: string[];
  shared_friend_subs: string[];
  shared_group_ids: string[];
  shared_org_ids: string[];
  shared_workspace_ids: string[];
  cloud_sync_opt_in: boolean;
  cloud_sync_mode?: "off" | "structure_only" | "backup" | "backup_3x" | string;
  file_rules?: Record<string, string>;
}

export interface DriveFileEntryDto {
  rel_path: string;
  name: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
  extension: string;
  blake3?: string | null;
  explicit_rule?: string | null;
  effective_mode: "off" | "structure_only" | "backup" | "backup_3x" | string;
}

export interface DriveCloudSyncResultDto {
  ok: boolean;
  drive_id: string;
  drive_label: string;
  mode: string;
  structure_entries: number;
  uploaded_files: number;
  uploaded_bytes: number;
  skipped_files: number;
  errors: string[];
}

export interface DriveCloudBackupFileDto {
  key: string;
  rel_path: string;
  name: string;
  size: number;
  last_modified: string;
  etag: string;
}

export interface DriveCloudFilesResponseDto {
  ok: boolean;
  drive_id: string;
  drive_label: string;
  cloud_folder: string;
  files: DriveCloudBackupFileDto[];
  total_bytes: number;
}

export interface DriveCloudRestoreResultDto {
  ok: boolean;
  drive_id: string;
  drive_label: string;
  target_dir: string;
  restored_files: number;
  restored_bytes: number;
  skipped_files: number;
  errors: string[];
}

export interface DriveSummaryDto {
  id: string;
  hardware_fingerprint: string;
  fingerprint_confidence: string;
  generic_bridge_warning: boolean;
  volume_uuid: string;
  manufacturer: string;
  model: string;
  serial_masked: string;
  bus_type: string;
  is_removable: boolean;
  label: string;
  last_mount_path: string;
  fs_type: string;
  total_bytes: number;
  available_bytes: number;
  used_bytes: number;
  folder_count: number;
  file_count: number;
  first_seen_ms: number;
  last_seen_ms: number;
  last_device_name: string;
  last_user_sub: string;
  last_user_label: string;
  is_online: boolean;
  cloud_sync_opt_in: boolean;
  share_policy: DriveSharePolicy;
  last_scan_ms: number;
  last_bitrot_count: number;
  wiped_alert_count: number;
  custom_name?: string;
  color?: string;
  description?: string;
  physical_location?: string;
  group_name?: string;
  owner_contact_id?: string;
  owner_name?: string;
}

export interface DriveSightingDto {
  id: string;
  drive_id: string;
  device_name: string;
  os: string;
  user_sub: string;
  user_label: string;
  mount_path: string;
  seen_at_ms: number;
  was_wiped_or_reformatted: boolean;
}

export interface DriveSnapshotDto {
  id: string;
  drive_id: string;
  device_name: string;
  user_sub: string;
  scanned_at_ms: number;
  file_count: number;
  folder_count: number;
  total_bytes: number;
  added_count: number;
  modified_count: number;
  deleted_count: number;
  renamed_count: number;
  bitrot_count: number;
}

export interface DriveChangeEventDto {
  id: string;
  snapshot_id: string;
  drive_id: string;
  event_type: "added" | "modified" | "deleted" | "renamed" | "bitrot" | string;
  rel_path: string;
  old_rel_path: string;
  size: number;
  old_blake3: string;
  new_blake3: string;
  detected_at_ms: number;
}

export interface LargestFileDto {
  name: string;
  rel_path: string;
  size: number;
  modified_ms: number;
  extension: string;
  blake3?: string | null;
}

export interface LargestFolderDto {
  folder_path: string;
  file_count: number;
  total_bytes: number;
}

export interface FileTypeStatDto {
  category: string;
  file_count: number;
  total_bytes: number;
}

export interface DriveDetailDto {
  summary: DriveSummaryDto;
  largest_files: LargestFileDto[];
  largest_folders: LargestFolderDto[];
  type_breakdown: FileTypeStatDto[];
  sightings: DriveSightingDto[];
  snapshots: DriveSnapshotDto[];
  change_events: DriveChangeEventDto[];
}

export interface DriveScanResultDto {
  summary: DriveSummaryDto;
  snapshot: DriveSnapshotDto;
  hashed_files: number;
}

export interface DriveScanStageStatus {
  status: "pending" | "running" | "completed" | "failed" | string;
  detail: string;
  elapsed_ms: number;
  files_seen: number;
  folders_seen: number;
  bytes_seen: number;
  current_path: string;
  hashed_files: number;
  skipped_unchanged: number;
  bitrot_count: number;
}

export interface DriveScanProgressDto {
  scan_id: string;
  drive_id: string;
  label: string;
  mount_path: string;
  force_rehash: boolean;
  status: "running" | "completed" | "failed" | string;
  started_at_ms: number;
  finished_at_ms?: number | null;
  error?: string | null;
  stage_hardware: DriveScanStageStatus;
  stage_tree: DriveScanStageStatus;
  stage_hash: DriveScanStageStatus;
}

export interface PassIntentPayload {
  app_id: string;
  action: string;
  sources: string[];
  dest_dir?: string | null;
  extra_json?: string;
  received_at_ms: number;
}

export interface CloudInventoryStatusDto {
  free_quota_bytes: number;
  estimated_bundle_bytes: number;
  opted_in_drive_count: number;
  total_drive_count: number;
  exported_bundle_path: string;
  last_exported_ms: number;
  within_free_quota: boolean;
  credit_ledger_url: string;
  portal_url: string;
}

export interface GitChangedFileDto {
  path: string;
  status: string;
}

export interface GitCommitDto {
  hash: string;
  short_hash: string;
  author: string;
  date: string;
  message: string;
}

export interface GitStatusDto {
  is_repo: boolean;
  repo_root: string;
  branch: string;
  file_status: string;
  changed_files: GitChangedFileDto[];
  recent_commits: GitCommitDto[];
}

export type SpaceAppId =
  | "dashboard"
  | "filepass"
  | "copypass"
  | "editpass"
  | "signpass"
  | "projectpass"
  | "notespass"
  | "recordpass"
  | "screenpass"
  | "clippass"
  | "autopass"
  | "talkpass"
  | "livepass"
  | "remotepass"
  | "agentpass"
  | "contactspass"
  | "organigrampass"
  | "cloudpass"
  | "queuepass"
  | "modelpass"
  | "monitorpass"
  | "rolepass"
  | "connectpass"
  | "brainpass"
  | "anonimpass"
  | "mdpass"
  | "cleanpass"
  | "govpass"
  | "legalpass"
  | "isopass"
  | "nispass"
  | "privacypass"
  | "webpass"
  | "drives"
  | "sync"
  | "vault"
  | "hub";

export type HubTabId =
  | "sharepass"
  | "contactspass"
  | "ticketspass"
  | "newspass"
  | "cloud";

export interface ProjectFolderDto {
  id: string;
  project_id: string;
  label: string;
  uri: string;
  kind: "local" | "drive" | "p2p" | "cloud" | string;
  drive_id: string;
  machine_name: string;
  created_at_ms: number;
}

export interface TaskAttachmentDto {
  name: string;
  uri: string;
  kind?: string;
}

export interface TaskChecklistItemDto {
  id: string;
  text: string;
  done: boolean;
}

export interface KanbanColumnDto {
  id: string;
  name: string;
  color: string;
  is_done: boolean;
}

export interface KanbanBoardDto {
  id: string;
  name: string;
  description: string;
  color: string;
  columns: KanbanColumnDto[];
}

export interface ProjectTaskDto {
  id: string;
  project_id: string;
  board_id: string;
  parent_task_id?: string;
  title: string;
  description: string;
  status: string;
  priority: "low" | "medium" | "high" | "urgent" | string;
  assignee: string;
  assignee_kind?: "human" | "agent" | "squad" | string;
  executor_agent_id?: string;
  fallback_agent_id?: string;
  active_session_id?: string;
  worktree_branch?: string;
  accountable_human_id?: string;
  reviewer_human_id?: string;
  reporter_human_id?: string;
  due_date: string;
  folder_uri: string;
  checklist: TaskChecklistItemDto[];
  attachments: TaskAttachmentDto[];
  source_ref: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ProjectDto {
  id: string;
  name: string;
  description: string;
  status: "active" | "paused" | "archived" | string;
  color: string;
  tags: string[];
  owner_email: string;
  client_name: string;
  owner_name: string;
  start_date: string;
  due_date: string;
  budget: string;
  priority: "low" | "medium" | "high" | "urgent" | string;
  repository_url: string;
  members: string[];
  parent_id: string;
  department: string;
  boards: KanbanBoardDto[];
  created_at_ms: number;
  updated_at_ms: number;
  folders: ProjectFolderDto[];
  tasks: ProjectTaskDto[];
}

export interface TalkWhiteboardStroke {
  id: string;
  tool: "pen" | "line" | "rect";
  color: string;
  size: number;
  points: Array<{ x: number; y: number }>;
  author?: string;
}

export interface TalkChannelDto {
  id: string;
  name: string;
  topic: string;
  kind: "channel" | "meeting" | "direct" | "project" | string;
  project_id: string;
  linked_folder_uri: string;
  participants: string[];
  meeting_notes: string;
  whiteboard_strokes: TalkWhiteboardStroke[];
  target_type?: "room" | "dm_device" | "dm_user" | "dm_agent" | string;
  target_id?: string;
  target_label?: string;
  target_meta?: Record<string, unknown>;
  visibility?: "public" | "private" | string;
  created_by_device?: string;
  created_by_sub?: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface TalkAttachmentDto {
  id: string;
  name: string;
  size_bytes: number;
  mime: string;
  sha256: string;
  is_dir: boolean;
  file_count: number;
  kind: "inline_file" | "p2p_package" | "link" | string;
  source_uri: string;
  download_url: string;
  origin_device_id?: string;
  origin_node_id?: string;
  inline_preview_b64?: string;
}

export interface TalkMessageDto {
  id: string;
  channel_id: string;
  sender: string;
  kind: "text" | "transcript" | "file" | "system" | "agent_dispatch" | "agent_response" | "agent_tasks_ingested" | string;
  body: string;
  translated_body: string;
  lang: string;
  attachment_uri: string;
  attachment_name: string;
  attachments?: TalkAttachmentDto[];
  sender_type?: "user" | "device" | "agent" | "system" | string;
  sender_skillpass_id?: string;
  sender_avatar_url?: string;
  sender_email?: string;
  sender_verified?: boolean;
  sender_device_id?: string;
  sender_device_name?: string;
  sender_device_os?: string;
  sender_agent_id?: string;
  sender_agent_provider?: string;
  sender_agent_model?: string;
  delivery_status?: "local" | "mesh_synced" | "p2p_delivered" | "received_p2p" | string;
  delivered_peers?: string[];
  created_at_ms: number;
}

export interface LocalTalkIdentityDto {
  display_name: string;
  skillpass_id: string;
  email: string;
  verified: boolean;
  device_id: string;
  device_name: string;
  device_os: string;
}

export interface TalkMachineEntryDto {
  id: string;
  node_id: string;
  name: string;
  os: string;
  is_self: boolean;
  online: boolean;
  authorized: boolean;
  transport: string;
  logged_in_user_name: string;
  logged_in_email: string;
  logged_in_skillpass_id: string;
  logged_in_verified: boolean;
  last_seen_ms: number;
}

export interface TalkUserEntryDto {
  id: string;
  display_name: string;
  email: string;
  skillpass_id: string;
  avatar_url?: string;
  verified: boolean;
  is_self: boolean;
  online: boolean;
  source: string;
  role_tag: string;
  active_devices: string[];
}

export interface TalkAgentEntryDto {
  id: string;
  name: string;
  provider: string;
  kind: string;
  model_name: string;
  status: string;
  machine_name: string;
}

export interface TalkSyncStatusDto {
  p2p_active: boolean;
  online_peers: number;
  authorized_peers: number;
  sync_folder_active: boolean;
  sync_dir: string;
  lan_ip: string;
  last_checked_ms: number;
  cloud_sync_enabled?: boolean;
  cloud_synced?: boolean;
}

export interface TalkDirectoryDto {
  self_identity: LocalTalkIdentityDto;
  machines: TalkMachineEntryDto[];
  users: TalkUserEntryDto[];
  agents: TalkAgentEntryDto[];
  sync_status: TalkSyncStatusDto;
}

export interface TalkSyncResultDto {
  ok: boolean;
  pulled_channels: number;
  pulled_messages: number;
  pushed_channels: number;
  peers_contacted: number;
  sync_dir_active: boolean;
  cloud_synced?: boolean;
}

export type TalkNotifyScope = "all" | "direct_mentions" | "none";
export type TalkNotifyPreview = "sender_and_body" | "sender_only" | "hidden";

export interface TalkNotificationPrefsDto {
  notify_enabled: boolean;
  bubble_enabled: boolean;
  notify_scope: TalkNotifyScope;
  notify_preview: TalkNotifyPreview;
  notify_sound: boolean;
  notify_dnd: boolean;
  android_bg_service: boolean;
}

export interface TalkOverlayCapabilitiesDto {
  platform: string;
  supports_floating_bubble: boolean;
  supports_native_push: boolean;
  wayland_limited: boolean;
  macos_floating_dock: boolean;
}

export interface TalkUnreadSummaryDto {
  local_node_id: string;
  self_display_name: string;
  prefs: TalkNotificationPrefsDto;
  server_time_ms: number;
  channels: TalkChannelDto[];
  recent_messages: TalkMessageDto[];
}

export interface ConvertTalkResultDto {
  target: "project" | "task" | string;
  project?: ProjectDto | null;
  task?: ProjectTaskDto | null;
}

export interface RemoteHostDto {
  id: string;
  name: string;
  peer_id: string;
  host_os: string;
  endpoint_url: string;
  access_pin: string;
  unattended_enabled: boolean;
  kind: "desktop" | "vps" | "ssh" | string;
  notes: string;
  last_seen_ms: number;
  created_at_ms: number;
}

export interface ShareLinkDto {
  id: string;
  slug: string;
  target_uri: string;
  target_name: string;
  permission: "download" | "view" | "edit" | string;
  password_hint: string;
  expires_at_ms: number;
  download_count: number;
  max_downloads: number;
  public_url: string;
  created_by: string;
  revoked: boolean;
  created_at_ms: number;
  cloud_published?: boolean;
  cloud_token?: string;
  cloud_error?: string;
  require_skillpass_login?: boolean;
}

export interface ContactDto {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  role_tag: "colleague" | "client" | "supplier" | "friend" | "device_peer" | string;
  skillpass_id: string;
  source: string;
  notes: string;
  created_at_ms: number;
}

export interface TicketDto {
  id: string;
  title: string;
  category: string;
  priority: "low" | "medium" | "high" | string;
  status: "open" | "in_progress" | "resolved" | string;
  body: string;
  external_url: string;
  created_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NewsArticleDto {
  title: string;
  url: string;
  slug: string;
  excerpt: string;
  source: string;
}

export interface NewsFeedResponseDto {
  source_url: string;
  fetched_at_ms: number;
  cached: boolean;
  online: boolean;
  note: string;
  articles: NewsArticleDto[];
}

export interface SecurityCheckItem {
  key: string;
  label: string;
  status: "ok" | "warn" | "alert" | string;
  detail: string;
}

export interface SecurityScanDto {
  uri: string;
  name: string;
  size: number;
  blake3: string;
  copy_count: number;
  redundancy: string;
  has_cloud: boolean;
  status: "clean" | "warning" | "alert" | string;
  checks: SecurityCheckItem[];
  scanned_at_ms: number;
}

export interface EditPassTabItem {
  id: string;
  uri: string;
  name: string;
  content: string;
  savedContent: string;
  dirty: boolean;
  loading?: boolean;
  mode?: "auto" | "markdown" | "code" | "csv";
}

export interface AgentDto {
  id: string;
  name: string;
  provider: "codex" | "claude" | "antigravity" | "gemini" | "ollama" | "mlx" | "perplexity" | "grok" | string;
  kind: "cli" | "local_llm" | "mcp_client" | string;
  endpoint_url: string;
  model_name: string;
  binary_path: string;
  status: "online" | "detected" | "cached" | "installed" | "available" | "busy" | "offline" | "mcp_ready" | string;
  capabilities: string[];
  notes: string;
  created_at_ms: number;
  updated_at_ms: number;
  // Legacy optional aliases
  model?: string;
  command?: string;
  project_id?: string;
  last_seen_ms?: number;
}

export interface AgentSessionDto {
  id: string;
  agent_id: string;
  agent_name: string;
  provider: string;
  project_id: string;
  task_id: string;
  talk_channel_id: string;
  title: string;
  status: "queued" | "queued_mcp" | "dispatched" | "running" | "completed" | "ingested" | "error" | "failed" | string;
  prompt: string;
  response_text: string;
  ingested_tasks: string[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface LiveServerStatusDto {
  id: string;
  name: string;
  url: string;
  online: boolean;
  model_count: number;
}

export interface ScannedDesktopAppDto {
  name: string;
  provider: string;
  path: string;
  category: string;
}

export interface ScannedLocalModelDto {
  id: string;
  name: string;
  runtime: "mlx" | "ollama" | "lmstudio" | "huggingface" | string;
  category: "llm" | "vision" | "audio" | "image_video" | string;
  path: string;
  size_bytes: number;
  is_running: boolean;
  endpoint_url: string;
}

export interface ScannedAgentHomeDto {
  name: string;
  provider: string;
  path: string;
  entry_count: number;
  skills_count: number;
  sessions_count: number;
  mcp_servers: string[];
  config_files: string[];
}

export interface ScannedAgentFileDto {
  name: string;
  kind: "instructions" | "skill" | "mcp_config" | "agent_dir" | string;
  provider: string;
  path: string;
  parent_project: string;
  size_bytes: number;
  modified_ms: number;
}

export interface MachineAgentScanDto {
  scanned_at_ms: number;
  host_os: string;
  home_dir: string;
  scan_roots: string[];
  live_servers: LiveServerStatusDto[];
  agents: AgentDto[];
  installed_apps: ScannedDesktopAppDto[];
  local_models: ScannedLocalModelDto[];
  agent_homes: ScannedAgentHomeDto[];
  workspace_files: ScannedAgentFileDto[];
}

export interface DispatchAgentReq {
  agent_id: string;
  project_id?: string;
  task_id?: string;
  talk_channel_id?: string;
  title?: string;
  prompt: string;
  execute_live?: boolean;
}

export interface DispatchAgentResultDto {
  session: AgentSessionDto;
  talk_channel_id: string;
}

export interface IngestAgentTasksResultDto {
  session: AgentSessionDto;
  created_tasks: ProjectTaskDto[];
  talk_channel_id: string;
}

export interface McpClientSnippetDto {
  id: string;
  name: string;
  description: string;
  config_json: string;
}

export interface McpConfigSnippetsDto {
  http_url: string;
  stdio_command: string;
  stdio_args: string[];
  bearer_token: string;
  tool_count: number;
  clients: McpClientSnippetDto[];
}

// NotesPass
export interface NoteChecklistItemDto {
  id: string;
  text: string;
  done: boolean;
}

export interface NoteAttachmentDto {
  id: string;
  name: string;
  uri: string;
  kind: "file" | "image" | "video" | "folder" | "screenpass" | string;
}

export interface NoteDto {
  id: string;
  title: string;
  body: string;
  color: string;
  pinned: boolean;
  archived: boolean;
  labels: string[];
  checklist: NoteChecklistItemDto[];
  linked_project_id: string;
  linked_task_id: string;
  folder?: string;
  parent_note_id?: string;
  attachments?: NoteAttachmentDto[];
  sync_scope?: "default" | "local_only" | "p2p" | "cloud" | string;
  share_scope?: "private" | "workspace" | "shared" | string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface PromoteNoteResultDto {
  note: NoteDto;
  task: ProjectTaskDto;
}

// ClipPass
export interface ClipboardItemDto {
  id: string;
  kind: "text" | "code" | "image" | "prompt" | "skill" | "guardrail" | "eval" | "agent" | string;
  title: string;
  content: string;
  image_data: string;
  source_app: string;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
  workspace_id: string;
  sync_scope: "default" | "local_only" | "p2p" | "cloud" | string;
  share_scope: "private" | "workspace" | "shared" | string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ScreenPassCaptureItemDto {
  id: string;
  name: string;
  mime: string;
  data_url: string;
  saved_path: string;
  local_uri: string;
}

export interface ScreenPassSaveResultDto {
  ok: boolean;
  saved_path: string;
  local_uri: string;
  size_bytes: number;
}

// AutoPass
export interface AutomationConditionDto {
  kind: string;
  path: string;
  operator: string;
  value: string;
}

export interface AutomationActionStepDto {
  kind: string;
  config: Record<string, unknown>;
}

export interface AutomationDto {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger_kind: "schedule" | "event" | "watch" | "manual" | string;
  schedule_kind: "interval" | "daily" | "cron" | string;
  schedule_expr: string;
  interval_minutes: number;
  event_type: string;
  action_kind: "create_task" | "talk_message" | "sync_now" | "queue_job" | "agent_prompt" | "notify_in_app" | "create_note" | string;
  action_config: Record<string, unknown>;
  watch_path?: string;
  threshold_mb?: number;
  threshold_count?: number;
  condition_logic?: "all" | "any" | string;
  conditions?: AutomationConditionDto[];
  actions?: AutomationActionStepDto[];
  cooldown_minutes?: number;
  last_run_ms: number;
  next_run_ms: number;
  last_status: string;
  run_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface AutomationRunDto {
  id: string;
  automation_id: string;
  status: string;
  trigger_source: string;
  output: string;
  duration_ms: number;
  started_at_ms: number;
}

// AgentPass Pro
export interface AgentMarketplaceItemDto {
  id: string;
  category: string;
  name: string;
  description: string;
  spec_value: string;
  badge: string;
  source: string;
}

export interface AgentBlueprintDto {
  agent_id: string;
  persona: string;
  system_prompt: string;
  human_loop_mode: "in_the_loop" | "on_the_loop" | "autonomous" | string;
  escalation_rule: string;
  files: string[];
  folders: string[];
  memory: string[];
  graph: string[];
  mcps: string[];
  apis: string[];
  tools: string[];
  skills: string[];
  guardrails: string[];
  evals: string[];
  orchestration: string[];
  subagents: string[];
  updated_at_ms: number;
}

export interface AgentSquadDto {
  id: string;
  name: string;
  description: string;
  leader_agent_id: string;
  member_agent_ids: string[];
  strategy: "supervisor" | "sequential" | "parallel" | "debate" | string;
  shared_memory: string;
  talk_channel_id: string;
  status: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface WorkflowStepDto {
  id: string;
  name: string;
  kind: "agent" | "tool" | "human_gate" | "parallel" | "condition" | string;
  target_id: string;
  instruction: string;
  on_fail: "escalate" | "retry" | "abort" | string;
}

export interface AgentWorkflowDto {
  id: string;
  name: string;
  description: string;
  trigger_kind: string;
  squad_id: string;
  steps: WorkflowStepDto[];
  enabled: boolean;
  last_run_ms: number;
  last_status: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ProtocolActionDto {
  kind: "pause_agent" | "escalate_human" | "notify_talkpass" | "fallback_model" | "create_ticket" | string;
  target: string;
  params: string;
}

export interface AgentProtocolDto {
  id: string;
  name: string;
  event_trigger: string;
  severity: "low" | "medium" | "high" | "critical" | string;
  condition_expr: string;
  actions: ProtocolActionDto[];
  enabled: boolean;
  triggered_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ConnectProviderResultDto {
  agent: AgentDto;
  vault_saved: boolean;
  vault_note: string;
  available_models: string[];
  skillpass_space_sync_ready: boolean;
}

// CloudPass
export interface CloudConnectionDto {
  id: string;
  name: string;
  provider: string;
  host: string;
  port: number;
  bucket: string;
  region: string;
  remote_path: string;
  username: string;
  vault_secret_id: string;
  has_secret: boolean;
  sync_mode: string;
  usage_mode?: "virtual_drive" | "backup_only" | "both" | string;
  mount_label?: string;
  mount_local_dir?: string;
  mounted?: boolean;
  backup_schedule?: "manual" | "hourly" | "daily" | string;
  backup_source_uri?: string;
  status: string;
  last_checked_ms: number;
  last_error: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface CloudConnectionTestResultDto {
  connection: CloudConnectionDto | null;
  status: string;
  detail: string;
  latency_ms: number;
}

// QueuePass
export interface QueueWorkerDto {
  id: string;
  name: string;
  kind: "local" | "own_mesh" | "space_community" | string;
  online: boolean;
  hardware_label: string;
  pq_ready: boolean;
  privacy_guarantee: string;
  trust_tier?: number;
  risk_label?: string;
  rtt_ms?: number | null;
  remote_addr?: string | null;
  cpu_cores?: number | null;
  ram_gb?: number | null;
  runtimes?: string[];
}

export interface QueueShardExecRespDto {
  ok: boolean;
  worker_node_id: string;
  worker_name: string;
  output_blake3: string;
  summary: string;
  pii_redacted_count: number;
  elapsed_ms: number;
  executed_via: string;
}

export interface QueueJobExecuteResponseDto {
  ok: boolean;
  job: QueueJobDto;
  executions: QueueShardExecRespDto[];
}

export interface AssetCopyLocationDto {
  volume_id: string;
  volume_label: string;
  mount_path: string;
  host_name: string;
  is_cloud: boolean;
  is_removable: boolean;
}

export interface AssetSafetyItemDto {
  blake3_short: string;
  name: string;
  rel_path: string;
  size: number;
  copy_count: number;
  redundancy: string;
  has_offsite: boolean;
  locations: AssetCopyLocationDto[];
}

export interface AssetSafetyReportDto {
  total_files: number;
  total_hashed_files: number;
  unhashed_files: number;
  unique_content_hashes: number;
  red_files: number;
  yellow_files: number;
  green_files: number;
  red_bytes: number;
  yellow_bytes: number;
  green_bytes: number;
  total_volumes: number;
  distinct_media_count: number;
  offsite_or_cloud_volumes: number;
  distinct_hosts: number;
  rule_3_copies_pct: number;
  rule_2_media_ok: boolean;
  rule_1_offsite_ok: boolean;
  overall_score: number;
  filter: string;
  items: AssetSafetyItemDto[];
}

export interface QueueShardDto {
  id: string;
  job_id: string;
  shard_index: number;
  input_ref: string;
  payload_commitment_hash: string;
  pq_envelope_id: string;
  assigned_node_id: string;
  assigned_node_name: string;
  is_community_worker: boolean;
  status: string;
  result_summary: string;
  reward_credits: number;
  updated_at_ms: number;
}

export interface QueueJobDto {
  id: string;
  title: string;
  job_type: string;
  distribution_mode: "own_machines" | "space_network" | string;
  encryption_scheme: "none" | "mlkem768_x25519_blake3_chacha20" | string;
  zero_knowledge_blind: boolean;
  source_folder_uri: string;
  output_folder_uri: string;
  model_id: string;
  params_json: string;
  total_shards: number;
  completed_shards: number;
  status: string;
  estimated_credits: number;
  settled_credits: number;
  shards: QueueShardDto[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SpaceCreditEntryDto {
  id: string;
  direction: "earn" | "spend" | "escrow_hold" | "escrow_release" | string;
  amount: number;
  job_id: string;
  shard_id: string;
  node_name: string;
  note: string;
  created_at_ms: number;
}

export interface SpaceCreditSummaryDto {
  balance: number;
  earned_total: number;
  spent_total: number;
  escrow_held: number;
  entries: SpaceCreditEntryDto[];
}

// ModellPass
export interface MonitorAcceleratorDto {
  name: string;
  vendor: string;
  kind: "gpu" | "npu" | "ai_hat" | "igpu" | string;
  backend: string;
  vram_total_mb?: number | null;
  vram_used_mb?: number | null;
  utilization_pct?: number | null;
  temp_celsius?: number | null;
  driver_or_fw?: string | null;
  detail: string;
  clock_mhz?: number | null;
  power_watts?: number | null;
  memory_util_pct?: number | null;
  engine_3d_pct?: number | null;
  engine_compute_pct?: number | null;
  engine_copy_pct?: number | null;
  engine_video_pct?: number | null;
}

export interface HostHardwareProfileDto {
  os: string;
  arch: string;
  cpu_brand: string;
  cpu_cores: number;
  total_ram_gb: number;
  free_disk_gb: number;
  apple_silicon: boolean;
  metal_or_gpu: string;
  total_vram_gb?: number;
  accelerators?: MonitorAcceleratorDto[];
  runtimes: string[];
}

export interface ModelSandboxPolicyDto {
  tier: "os_sandbox" | "container" | "direct" | string;
  block_unsafe_pickle_weights: boolean;
  allow_network_egress: boolean;
  max_ram_pct: number;
  max_vram_pct: number;
}

export interface ModelSandboxStatusDto {
  policy: ModelSandboxPolicyDto;
  os_sandbox_available: boolean;
  os_sandbox_mechanism: string;
  podman_available: boolean;
  docker_available: boolean;
  wsl2_detected: boolean;
  recommended_tier: string;
  safe_formats: string[];
  blocked_extensions: string[];
  container_command_preview: string;
}

export interface ModelCatalogViewDto {
  id: string;
  name: string;
  family: string;
  category: "llm" | "image" | "video" | "audio" | string;
  provider: string;
  format: string;
  quantization: string;
  parameters_label: string;
  min_ram_gb: number;
  min_vram_gb: number;
  disk_gb: number;
  requires_apple_silicon: boolean;
  os_support: string[];
  dependencies: string[];
  skillpass_space_path: string;
  download_url: string;
  sha256: string;
  license: string;
  description: string;
  local_path: string;
  installed: boolean;
  download_status: string;
  download_progress: number;
  created_at_ms: number;
  updated_at_ms: number;
  verdict: "optimal" | "tight" | "incompatible" | string;
  verdict_reason: string;
  missing_dependencies: string[];
  sandbox_verdict?: "safe_tier1" | "container_required" | "blocked_pickle" | string;
}

// RemotePass Enhanced (1-Click P2P Devices, Multi-Monitor & 12-Digit Share Codes)
export interface RemoteDisplayInfoDto {
  index: number;
  display_id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pixel_width: number;
  pixel_height: number;
  is_main: boolean;
}

export interface RemoteWallFrameDto {
  display: RemoteDisplayInfoDto;
  data_url: string;
  capture_ms: number;
  error: string;
}

export interface RemoteWallResponseDto {
  peer: string;
  total_ms: number;
  frames: RemoteWallFrameDto[];
}

export interface RemoteDisplaysResponseDto {
  peer: string;
  device_name?: string;
  os?: string;
  allow_control?: boolean;
  displays: RemoteDisplayInfoDto[];
  host_permissions?: {
    screen_recording: boolean;
    accessibility: boolean;
  } | null;
  active_display_count?: number | null;
  display_asleep?: boolean | null;
}

export interface RemoteDeviceDto {
  id: string;
  node_id?: string;
  name: string;
  os: string;
  kind: "self" | "lan_peer" | "p2p_peer" | "saved_host" | string;
  online: boolean;
  account_label: string;
  room_id: string;
  endpoint: string;
  transport?: string;
  display_count?: number;
  same_account_or_key?: boolean;
  can_one_click: boolean;
}

export interface RemoteDevicesResponseDto {
  self_device: RemoteDeviceDto;
  own_devices: RemoteDeviceDto[];
  saved_hosts: RemoteHostDto[];
  self_node_id?: string;
  self_display_count?: number;
  local_displays?: RemoteDisplayInfoDto[];
  has_screen_permission?: boolean;
  has_accessibility_permission?: boolean;
}

export interface RemoteShareSessionDto {
  code: string;
  invite_token?: string;
  node_id?: string;
  display_count?: number;
  host_name: string;
  host_os: string;
  owner_account: string;
  viewer_name: string;
  allow_control: boolean;
  status: "waiting" | "pending_approval" | "active" | "connecting" | "denied" | "ended" | string;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface RemoteJoinShareResultDto {
  mode: string;
  peer_node_id?: string;
  room_id: string;
  displays?: RemoteDisplayInfoDto[];
  session: RemoteShareSessionDto;
}

export interface CompanySignatoryDto {
  name: string;
  role: string;
  signing_mode: string;
  email: string;
  phone: string;
}

export interface CompanyUboDto {
  name: string;
  ownership_pct: number;
  tax_or_id: string;
  role_note: string;
}

export interface CompanyBankAccountDto {
  bank_name: string;
  iban: string;
  swift_bic: string;
  currency: string;
  is_primary: boolean;
}

export interface MergedContactSummaryDto {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  role_tag: string;
  source: string;
  merged_into_id: string;
}

export interface ContactCustomFieldDefDto {
  id: string;
  entity_scope: "person" | "company" | "both" | string;
  key: string;
  label: string;
  field_type: "text" | "number" | "date" | "select" | "checkbox" | "url" | "email" | "secret" | string;
  options: string[];
  required: boolean;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertContactCustomFieldDefReq {
  id?: string;
  entity_scope?: string;
  key?: string;
  label: string;
  field_type?: string;
  options?: string[];
  required?: boolean;
  sort_order?: number;
}

export interface ContactGroupCatalogDto {
  id: string;
  name: string;
  color: string;
  icon: string;
  description: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertContactGroupCatalogReq {
  id?: string;
  name: string;
  color?: string;
  icon?: string;
  description?: string;
}

export interface ContactInteractionDto {
  id: string;
  entity_kind: "person" | "company" | string;
  entity_id: string;
  kind: "call" | "meeting" | "email" | "note" | "task" | "contract" | string;
  direction: "inbound" | "outbound" | "internal" | string;
  subject: string;
  body: string;
  occurred_at_ms: number;
  next_followup_ms: number;
  created_by: string;
  created_at_ms: number;
}

export interface CreateContactInteractionReq {
  entity_kind?: string;
  entity_id: string;
  kind?: string;
  direction?: string;
  subject?: string;
  body?: string;
  occurred_at_ms?: number;
  next_followup_ms?: number;
  created_by?: string;
}

export interface DuplicateContactClusterDto {
  entity_kind: "person" | "company" | string;
  match_reason: string;
  match_value: string;
  items: MergedContactSummaryDto[];
}

export interface BulkUpdateContactsReq {
  entity_kind?: "person" | "company" | string;
  ids: string[];
  add_tags?: string[];
  remove_tags?: string[];
  add_groups?: string[];
  remove_groups?: string[];
  company_id?: string;
  crm_stage?: string;
  owner_contact_id?: string;
}

export interface ImportContactsBatchReq {
  people?: UpsertPersonDirectoryReq[];
  companies?: UpsertCompanyReq[];
  deduplicate?: boolean;
}

export interface ImportContactsBatchRes {
  people_created: number;
  people_updated: number;
  companies_created: number;
  companies_updated: number;
  skipped: number;
}

// ContactsPass Standalone (Companies, People, Agents, Tags, Groups, Orgs)
export interface CompanyDto {
  id: string;
  name: string;
  company_type: "client" | "supplier" | "group" | "partner" | "own" | string;
  parent_company_id: string;
  tax_number: string;
  registration_number: string;
  industry: string;
  website: string;
  email: string;
  phone: string;
  address: string;
  billing_address: string;
  bank_iban: string;
  skillpass_org_id: string;
  skillpass_org_name: string;
  org_department?: string;
  tags: string[];
  groups: string[];
  notes: string;
  created_at_ms: number;
  updated_at_ms: number;
  short_name?: string;
  legal_form?: string;
  company_status?: string;
  eu_vat_number?: string;
  ksh_stat_code?: string;
  founding_date?: string;
  teaor_primary?: string;
  teaor_secondary?: string[];
  registered_capital?: string;
  currency?: string;
  authorized_signatories?: CompanySignatoryDto[];
  owners_ubo?: CompanyUboDto[];
  headcount_tier?: string;
  annual_revenue_tier?: string;
  sites_branches?: string[];
  bank_accounts?: CompanyBankAccountDto[];
  payment_terms_days?: number;
  billing_email?: string;
  sla_level?: string;
  linkedin_url?: string;
  crm_stage?: string;
  deal_value?: number;
  deal_currency?: string;
  owner_contact_id?: string;
  next_followup_ms?: number;
  custom_fields?: Record<string, unknown>;
  merged_into_id?: string;
  merged_children?: MergedContactSummaryDto[];
}

export interface UpsertCompanyReq {
  id?: string;
  name: string;
  company_type?: string;
  parent_company_id?: string;
  tax_number?: string;
  registration_number?: string;
  industry?: string;
  website?: string;
  email?: string;
  phone?: string;
  address?: string;
  billing_address?: string;
  bank_iban?: string;
  skillpass_org_id?: string;
  skillpass_org_name?: string;
  org_department?: string;
  tags?: string[];
  groups?: string[];
  notes?: string;
  short_name?: string;
  legal_form?: string;
  company_status?: string;
  eu_vat_number?: string;
  ksh_stat_code?: string;
  founding_date?: string;
  teaor_primary?: string;
  teaor_secondary?: string[];
  registered_capital?: string;
  currency?: string;
  authorized_signatories?: CompanySignatoryDto[];
  owners_ubo?: CompanyUboDto[];
  headcount_tier?: string;
  annual_revenue_tier?: string;
  sites_branches?: string[];
  bank_accounts?: CompanyBankAccountDto[];
  payment_terms_days?: number;
  billing_email?: string;
  sla_level?: string;
  linkedin_url?: string;
  crm_stage?: string;
  deal_value?: number;
  deal_currency?: string;
  owner_contact_id?: string;
  next_followup_ms?: number;
  custom_fields?: Record<string, unknown>;
  merged_into_id?: string;
}

export interface PersonDirectoryDto {
  id: string;
  name: string;
  email: string;
  phone: string;
  company: string;
  role_tag: string;
  skillpass_id: string;
  source: string;
  notes: string;
  created_at_ms: number;
  title: string;
  company_id: string;
  organization_ids: string[];
  tags: string[];
  groups: string[];
  department?: string;
  manager_contact_id?: string;
  org_position?: string;
  salutation?: string;
  first_name?: string;
  last_name?: string;
  extra_emails?: string[];
  extra_phones?: string[];
  whatsapp?: string;
  telegram?: string;
  signal_handle?: string;
  preferred_language?: string;
  timezone?: string;
  birthday?: string;
  nameday?: string;
  linkedin_url?: string;
  website?: string;
  address?: string;
  tax_id?: string;
  gdpr_consent_status?: string;
  gdpr_legal_basis?: string;
  gdpr_consent_date?: string;
  crm_stage?: string;
  deal_value?: number;
  deal_currency?: string;
  owner_contact_id?: string;
  next_followup_ms?: number;
  custom_fields?: Record<string, unknown>;
  merged_into_id?: string;
  merged_children?: MergedContactSummaryDto[];
}

export interface UpsertPersonDirectoryReq {
  id?: string;
  name: string;
  email?: string;
  phone?: string;
  company?: string;
  role_tag?: string;
  skillpass_id?: string;
  notes?: string;
  title?: string;
  company_id?: string;
  organization_ids?: string[];
  tags?: string[];
  groups?: string[];
  department?: string;
  manager_contact_id?: string;
  org_position?: string;
  salutation?: string;
  first_name?: string;
  last_name?: string;
  extra_emails?: string[];
  extra_phones?: string[];
  whatsapp?: string;
  telegram?: string;
  signal_handle?: string;
  preferred_language?: string;
  timezone?: string;
  birthday?: string;
  nameday?: string;
  linkedin_url?: string;
  website?: string;
  address?: string;
  tax_id?: string;
  gdpr_consent_status?: string;
  gdpr_legal_basis?: string;
  gdpr_consent_date?: string;
  crm_stage?: string;
  deal_value?: number;
  deal_currency?: string;
  owner_contact_id?: string;
  next_followup_ms?: number;
  custom_fields?: Record<string, unknown>;
  merged_into_id?: string;
}

export interface AgentDirectoryEntryDto {
  id: string;
  name: string;
  provider: string;
  kind: string;
  model_name: string;
  status: string;
  capabilities: string[];
  company_id: string;
  organization_ids: string[];
  tags: string[];
  groups: string[];
  notes: string;
}

export interface AgentContactMetaDto {
  agent_id: string;
  company_id: string;
  organization_ids: string[];
  tags: string[];
  groups: string[];
  notes: string;
  updated_at_ms: number;
}

export interface ContactsDirectoryDto {
  companies: CompanyDto[];
  people: PersonDirectoryDto[];
  agents: AgentDirectoryEntryDto[];
  all_tags: string[];
  all_groups: string[];
  custom_field_defs?: ContactCustomFieldDefDto[];
  group_catalog?: ContactGroupCatalogDto[];
  duplicates_count?: number;
}

export interface ContactRoleAssignmentSummaryDto {
  assignment_id: string;
  role_id: string;
  role_name: string;
  role_color: string;
  subject_type: string;
  machine_access_level: string;
  storage_scope_kind: string;
  storage_targets: string[];
  storage_actions: string[];
  ai_model_allowed: boolean;
  ai_allowed_models: string[];
  ai_daily_token_limit: number;
  ai_monthly_token_limit: number;
  channel_perms: RoleChannelPermsDto;
  allowed_modules: string[];
  machine_ids: string[];
  workspace_ids: string[];
  channel_ids: string[];
  notes: string;
}

export interface ContactAnonimDocDto {
  item_id: string;
  file_name: string;
  source_path: string;
  output_md_path: string;
  media_kind: string;
  brain_doc_id: string;
  anon_tokens: string[];
  pii_tokens_count: number;
  secrets_redacted_count: number;
  created_at_ms: number;
}

export interface ContactBrainDocDto {
  id: string;
  title: string;
  source_kind: string;
  source_uri: string;
  sensitivity: string;
  pii_tokens_count: number;
  updated_at_ms: number;
}

export interface ContactConversationItemDto {
  source_app: "talkpass" | "connectpass" | string;
  channel_id: string;
  channel_name: string;
  provider: string;
  sender: string;
  preview: string;
  created_at_ms: number;
}

export interface ContactProjectItemDto {
  project_id: string;
  project_name: string;
  status: string;
  role_hint: string;
  task_id: string;
  task_title: string;
  updated_at_ms: number;
}

export interface ContactNoteItemDto {
  id: string;
  title: string;
  preview: string;
  updated_at_ms: number;
}

export interface ContactShareLinkItemDto {
  id: string;
  target_name: string;
  permission: string;
  download_count: number;
  revoked: boolean;
  created_at_ms: number;
}

export interface ContactAuditItemDto {
  seq: number;
  ts_ms: number;
  actor: string;
  action: string;
  target: string;
  detail_json: string;
}

export interface ContactAppBadgeDto {
  app_id: string;
  label: string;
  count: number;
}

export interface ContactActivityDto {
  entity_kind: "company" | "person" | "agent" | string;
  entity_id: string;
  display_name: string;
  devices: DeviceDirectoryDto[];
  roles: ContactRoleAssignmentSummaryDto[];
  allowed_programs: string[];
  anonymized_docs: ContactAnonimDocDto[];
  brain_docs: ContactBrainDocDto[];
  conversations: ContactConversationItemDto[];
  projects: ContactProjectItemDto[];
  notes: ContactNoteItemDto[];
  share_links: ContactShareLinkItemDto[];
  audit_history: ContactAuditItemDto[];
  touched_apps: ContactAppBadgeDto[];
  interactions?: ContactInteractionDto[];
  merged_children?: MergedContactSummaryDto[];
}

export interface OrganigramSnapshotDto {
  companies: CompanyDto[];
  people: PersonDirectoryDto[];
  devices: DeviceDirectoryDto[];
  roles: RoleDefinitionDto[];
  assignments: RoleAssignmentDto[];
  departments: string[];
  unassigned_devices_count: number;
}

export interface OrganigramAssignDeviceReq {
  id?: string;
  device_name?: string;
  owner_contact_id: string;
  owner_company_id: string;
  owner_name?: string;
  allowed_contact_ids?: string[];
  group_name?: string;
  physical_location?: string;
}

export interface OrganigramSetManagerReq {
  person_id: string;
  manager_contact_id: string;
  department: string;
  org_position: string;
  company_id?: string;
  role_tag?: string;
}

export interface SkillPassOrgRefDto {
  org_id: string;
  org_name: string;
  source: string;
  manage_url: string;
}

export interface DeviceLoginRecordDto {
  user_sub: string;
  user_name: string;
  user_email: string;
  last_seen_ms: number;
  is_owner?: boolean | null;
}

export interface DeviceDirectoryDto {
  id: string;
  device_name: string;
  custom_name: string;
  color: string;
  os: string;
  peer_id: string;
  owner_sub: string;
  owner_name: string;
  owner_email: string;
  logged_in_users: DeviceLoginRecordDto[];
  last_seen_ms: number;
  notes: string;
  description?: string;
  physical_location?: string;
  group_name?: string;
  owner_contact_id?: string;
  owner_company_id?: string;
  allowed_contact_ids?: string[];
  updated_at_ms: number;
}

export interface SpaceQuotaSummaryDto {
  sub?: string;
  planId?: string;
  planLabel?: string;
  baseQuotaBytes: number;
  extraQuotaBytes: number;
  totalQuotaBytes: number;
  usedBytes?: number;
  updatedAt?: string;
}

export interface SpaceQuotaResponseDto {
  connected: boolean;
  quota?: SpaceQuotaSummaryDto | null;
  storageBackend?: string;
  bucket?: string;
  accountPrefix?: string;
  isAdmin?: boolean;
  error?: string;
}

export interface SpaceRemoteCommandDto {
  id: string;
  kind: string;
  driveId: string;
  driveName?: string;
  relPath?: string;
  targetTier?: string;
  status: string;
  requestedAt?: string;
  requestedBy?: string;
  note?: string;
}

export interface SpaceRemotePollResultDto {
  ok: boolean;
  processed: number;
  completed: number;
  failed: number;
  commands: SpaceRemoteCommandDto[];
}

export type NetworkSovereigntyMode =
  | "eu_cosmos"
  | "custom_self_hosted"
  | "local_only"
  | "standard";

export interface NetworkSovereigntyProfile {
  mode: NetworkSovereigntyMode;
  mesh_hub_enabled?: boolean;
  relay_url?: string | null;
  pkarr_url?: string | null;
  dns_origin?: string | null;
  ice_api_url?: string | null;
  stun_url?: string | null;
  turn_url?: string | null;
  signal_ws_url?: string | null;
  registry_url?: string | null;
  updates_url?: string | null;
  models_base_url?: string | null;
}

export interface EffectiveSovereigntyEndpoints {
  mode: NetworkSovereigntyMode;
  relay_url: string;
  pkarr_url: string;
  dns_origin: string;
  ice_api_url: string;
  stun_url: string;
  turn_url?: string | null;
  signal_ws_url: string;
  registry_url: string;
  updates_url: string;
  models_base_url: string;
  zero_lock_in: boolean;
}

export interface NetworkSovereigntyResponseDto {
  ok?: boolean;
  profile: NetworkSovereigntyProfile;
  effective: EffectiveSovereigntyEndpoints;
  restart_recommended?: boolean;
}

export interface TalkIceServersResponseDto {
  iceServers: RTCIceServer[];
  mode: NetworkSovereigntyMode;
  source: string;
  ttlSeconds?: number;
  expiresAt?: string;
}

export interface EgressBlockedEventDto {
  timestamp_ms: number;
  service: string;
  target: string;
  reason: string;
}

export interface NetworkEgressAuditDto {
  mode: NetworkSovereigntyMode;
  offline_locked: boolean;
  zero_internet_enforced: boolean;
  blocked_count: number;
  recent_blocked: EgressBlockedEventDto[];
  zk_aead_enabled: boolean;
  vault_unlocked: boolean;
}

export interface StaticVpnPeerDto {
  node_id: string;
  addrs: string[];
  label: string;
  is_hub: boolean;
  added_at_ms: number;
}

export interface MeshPeerRecordDto {
  node_id: string;
  addrs: string[];
  label: string;
  is_hub: boolean;
  last_seen_ms: number;
}

export interface NetworkMeshStatusDto {
  local_node_id: string;
  local_invite_uri: string;
  direct_addrs: string[];
  mesh_hub_enabled: boolean;
  sovereignty_mode: NetworkSovereigntyMode;
  static_peers: StaticVpnPeerDto[];
  connected_peers: MeshPeerRecordDto[];
  device_x25519_key_id?: string | null;
}

export interface AuditChainEntryDto {
  seq: number;
  id: string;
  ts_ms: number;
  actor: string;
  action: string;
  target: string;
  detail_json: string;
  prev_hash: string;
  entry_hash: string;
}

export interface AuditChainVerifyDto {
  valid: boolean;
  total_entries: number;
  broken_at_seq?: number | null;
  head_hash: string;
  detail: string;
}

export interface VaultAuditChainResponseDto {
  verify: AuditChainVerifyDto;
  entries: AuditChainEntryDto[];
}

export interface ComplianceReportDto {
  version: string;
  generated_at_ms: number;
  sovereignty_mode: NetworkSovereigntyMode;
  zero_internet_enforced: boolean;
  mesh_hub_enabled: boolean;
  static_vpn_peers_count: number;
  blocked_egress_count: number;
  zk_cloud_aead: string;
  queue_shard_crypto: string;
  vault_unlocked: boolean;
  audit_chain_valid: boolean;
  audit_chain_entries: number;
  audit_chain_head_hash: string;
}

export interface MonitorAlertRuleConfig {
  alerts_enabled: boolean;
  audit_on_trigger: boolean;
  disk_free_pct_min: number;
  ram_used_pct_max: number;
  cpu_used_pct_max: number;
  lan_rtt_ms_max: number;
  internet_mbps_min: number;
  notify_in_app?: boolean;
  notify_talkpass?: boolean;
  notify_os_badge?: boolean;
  alert_on_peer_offline?: boolean;
  security_section_enabled?: boolean;
  enabled_security_plugins?: Record<string, boolean>;
  watched_apps?: string[];
  alert_channel_ids?: string[];
}

export interface MonitorDiskDto {
  name: string;
  mount_point: string;
  fs_type: string;
  total_bytes: number;
  available_bytes: number;
  used_pct: number;
  is_removable: boolean;
  read_mbps?: number | null;
  write_mbps?: number | null;
}

export interface MonitorNetIfaceDto {
  name: string;
  rx_bytes_total: number;
  tx_bytes_total: number;
  rx_kbps: number;
  tx_kbps: number;
  ipv4_addrs?: string[];
  ipv6_addrs?: string[];
}

export interface MonitorSoftwareItemDto {
  name: string;
  version: string;
  publisher: string;
  category: string;
  is_running?: boolean;
  cpu_pct?: number;
  memory_bytes?: number;
  pid_count?: number;
  has_icon?: boolean;
  smart_watch?: boolean;
  anomaly_status?: string;
  primary_pid?: number | null;
  pids?: number[];
}

export interface MonitorProcessDto {
  pid: number;
  name: string;
  cpu_pct: number;
  memory_bytes: number;
  disk_read_bytes: number;
  disk_written_bytes: number;
  is_app: boolean;
  app_icon_name?: string | null;
}

export interface MonitorNetConsumerDto {
  process_name: string;
  pid: number;
  protocol: string;
  endpoint_count: number;
  sample_remote: string;
  app_icon_name?: string | null;
}

export interface MonitorTerminateProcessReq {
  pid?: number;
  pids?: number[];
  app_name?: string;
  mode: "graceful" | "force";
  actor_role_id?: string | null;
}

export interface MonitorTerminateProcessRes {
  ok: boolean;
  mode: string;
  terminated_pids: number[];
  failed_pids: number[];
  message: string;
}

export interface MonitorProcessesResponseDto {
  collected_at_ms: number;
  top_cpu: MonitorProcessDto[];
  top_ram: MonitorProcessDto[];
  network_consumers: MonitorNetConsumerDto[];
}

export interface TelemetryPrefsDto {
  telemetry_opt_in: boolean;
  include_hardware_profile: boolean;
  include_network_speed_metrics: boolean;
  include_crash_error_counts: boolean;
  updated_at_ms: number;
}

export interface MonitorPeerLinkDto {
  id: string;
  name: string;
  os: string;
  online: boolean;
  connection_kind: string;
  remote_addr?: string | null;
  rtt_ms?: number | null;
  is_self: boolean;
  source: string;
  device_id?: string | null;
  custom_name?: string;
  group_name?: string;
  color?: string;
  owner_name?: string;
  owner_contact_id?: string;
  owner_company_id?: string;
  allowed_contact_ids?: string[];
  ownership_kind?: string;
  reachability_kind?: string;
  last_seen_ms?: number;
}

export interface MonitorAlertEventDto {
  id: string;
  severity: string;
  metric: string;
  message: string;
  current_value: number;
  threshold_value: number;
  ts_ms: number;
}

export interface MonitorSecuritySensorDto {
  id: string;
  name: string;
  category: string;
  status: string;
  installable_plugin: boolean;
  detail: string;
  version: string;
  enabled?: boolean;
}

export interface MonitorSpeedTestResultDto {
  tested_at_ms: number;
  sovereignty_mode: string;
  local_disk_mbps: number;
  local_disk_read_mbps?: number;
  local_disk_write_mbps?: number;
  lan_peers_tested: number;
  lan_best_rtt_ms?: number | null;
  lan_speed_mbps?: number | null;
  internet_tested: boolean;
  internet_latency_ms?: number | null;
  internet_download_mbps?: number | null;
  skillpass_space_latency_ms?: number | null;
  skillpass_space_mbps?: number | null;
  note: string;
}

export interface MonitorSnapshotDto {
  collected_at_ms: number;
  hostname: string;
  os_name: string;
  os_version: string;
  kernel_version: string;
  arch: string;
  uptime_secs: number;
  cpu_brand: string;
  cpu_physical_cores: number;
  cpu_logical_cores: number;
  cpu_usage_pct: number;
  load_avg: [number, number, number];
  ram_total_bytes: number;
  ram_used_bytes: number;
  ram_used_pct: number;
  swap_total_bytes: number;
  swap_used_bytes: number;
  apple_silicon: boolean;
  metal_or_gpu: string;
  total_vram_gb?: number;
  accelerators?: MonitorAcceleratorDto[];
  runtimes: string[];
  disks: MonitorDiskDto[];
  networks: MonitorNetIfaceDto[];
  local_ips?: string[];
  primary_lan_ip?: string | null;
  connection_medium?: string;
  link_name?: string;
  link_speed_mbps?: number | null;
  ssid_or_adapter?: string;
  installed_software?: MonitorSoftwareItemDto[];
  installed_software_count?: number;
  running_apps_count?: number;
  peers: MonitorPeerLinkDto[];
  active_alerts: MonitorAlertEventDto[];
  rules: MonitorAlertRuleConfig;
  security_sensors: MonitorSecuritySensorDto[];
  last_speed_test?: MonitorSpeedTestResultDto | null;
  cache_age_ms?: number;
  thermal_celsius?: number | null;
  thermal_label?: string;
  cpu_freq_ghz?: number | null;
  process_count?: number;
}

export interface RemoteDiskBriefDto {
  name: string;
  mount_path: string;
  total_bytes: number;
  used_bytes: number;
  used_pct: number;
  is_removable: boolean;
  is_online: boolean;
}

export interface RemoteMachineTelemetryDto {
  device_id: string;
  hostname: string;
  os_name: string;
  os_version: string;
  arch: string;
  cpu_brand: string;
  cpu_usage_pct: number;
  cpu_physical_cores: number;
  cpu_logical_cores: number;
  cpu_freq_ghz?: number | null;
  ram_used_bytes: number;
  ram_total_bytes: number;
  ram_used_pct: number;
  swap_used_bytes: number;
  swap_total_bytes: number;
  metal_or_gpu: string;
  accelerators: MonitorAcceleratorDto[];
  cpu_temp_celsius?: number | null;
  gpu_temp_celsius?: number | null;
  uptime_secs: number;
  primary_lan_ip?: string | null;
  connection_medium: string;
  link_speed_mbps?: number | null;
  rx_kbps: number;
  tx_kbps: number;
  process_count: number;
  disks: RemoteDiskBriefDto[];
  captured_at_ms: number;
  live_telemetry: boolean;
}

export type PartnerAccessMode = "read_only" | "drop_box" | "read_write";

export interface PartnerGrantDto {
  id: string;
  partner_name: string;
  partner_org: string;
  partner_email: string;
  partner_node_id?: string | null;
  partner_pq_key_id?: string | null;
  shared_folder: string;
  access_mode: PartnerAccessMode;
  token_hash: string;
  talk_channel_id: string;
  expires_at_ms: number;
  revoked: boolean;
  created_at_ms: number;
  last_access_ms?: number | null;
}

export interface PartnerIncomingTunnelDto {
  id: string;
  grant_id: string;
  host_node_id: string;
  host_label: string;
  addrs: string[];
  shared_folder: string;
  access_mode: PartnerAccessMode;
  token: string;
  expires_at_ms: number;
  joined_at_ms: number;
}

export interface PartnersListResponseDto {
  local_node_id: string;
  grants: PartnerGrantDto[];
  incoming: PartnerIncomingTunnelDto[];
}

export interface AgentScopePolicyDto {
  agent_id: string;
  agent_name: string;
  allowed_roots: string[];
  allow_write: boolean;
  require_human_approval: boolean;
  pii_redaction_enforced: boolean;
  hook_profile?: "minimal" | "standard" | "strict" | string;
  context_profile?: "lean" | "full" | string;
  max_context_skills?: number;
  role_id?: string;
  updated_at_ms: number;
}

export interface ToolRiskAssessmentDto {
  tool_name: string;
  hook_profile: "minimal" | "standard" | "strict" | string;
  score: number;
  suggested_action: "allow" | "review" | "require_confirmation" | "block" | string;
  reasons: string[];
}

export interface ToolRiskEventDto {
  id: string;
  ts_ms: number;
  agent_id: string;
  tool_name: string;
  hook_profile: string;
  score: number;
  suggested_action: string;
  args_preview: string;
  reasons: string[];
}

export interface AgentShieldFindingDto {
  id: string;
  severity: "critical" | "high" | "medium" | "low" | string;
  category: string;
  source_path: string;
  summary: string;
  redacted_preview: string;
  remediation: string;
}

export interface McpHealthStatusDto {
  name: string;
  transport: string;
  endpoint: string;
  healthy: boolean;
  detail: string;
}

export interface AgentShieldReportDto {
  scanned_at_ms: number;
  score: number;
  grade: string;
  files_scanned: number;
  bytes_scanned: number;
  symlinks_skipped: number;
  truncated_by_budget: boolean;
  critical_count: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  scanned_roots: string[];
  findings: AgentShieldFindingDto[];
  mcp_health: McpHealthStatusDto[];
}

export interface AgentControlSessionDto {
  id: string;
  agent_id: string;
  agent_name: string;
  workspace_id: string;
  title: string;
  task_prompt: string;
  status: "running" | "paused" | "completed" | "stopped" | "failed" | string;
  hook_profile: string;
  context_profile: string;
  worktree_path: string;
  config_sha256: string;
  risk_peak: number;
  token_estimate: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface AgentSessionLogDto {
  seq: number;
  session_id: string;
  ts_ms: number;
  kind: string;
  content: string;
  risk_score: number;
}

export interface AgentHarnessEvalDto {
  id: string;
  agent_id: string;
  config_sha256: string;
  baseline_sha256: string;
  config_json: string;
  trace_ref: string;
  evidence_ref: string;
  score_candidate: number;
  score_baseline: number;
  status: "recorded" | "active" | "rejected" | string;
  created_at_ms: number;
}

export interface AgentBundleDto {
  bundle_id: string;
  name: string;
  sha256: string;
  skill_md: string;
  agent_yaml: string;
  provenance_json: string;
}

export interface MemoryProvenanceDto {
  source: string;
  author: string;
  confidence: number;
  sha256: string;
  created_at_ms: number;
  reviewed_by: string;
  reviewed_at_ms?: number | null;
}

export interface BrainMemoryEntryDto {
  schema: string;
  id: string;
  title: string;
  kind: string;
  scope: "project" | "team" | "user" | string;
  workspace_id: string;
  trust: "unreviewed" | "reviewed" | "rejected" | string;
  status: "active" | "superseded" | "rejected" | string;
  superseded_by: string;
  source_harness: string;
  tags: string[];
  links: string[];
  provenance: MemoryProvenanceDto;
  body_markdown: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BrainInstinctDto {
  id: string;
  trigger_pattern: string;
  action_guidance: string;
  domain: string;
  scope: "project" | "global" | string;
  project_id: string;
  project_name: string;
  confidence: number;
  evidence_count: number;
  seen_projects: string[];
  promotion_ready: boolean;
  status: string;
  promoted_to_skill_id: string;
  source: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface FileUndoEntryDto {
  id: string;
  ts_ms: number;
  kind: "rename" | "mkdir" | "trash_restore" | string;
  from_path: string;
  to_path: string;
  detail: string;
}

export interface FileLockerDto {
  pid: number;
  command: string;
  detail: string;
}

export interface FastSearchHitDto {
  name: string;
  path: string;
  uri: string;
  is_dir: boolean;
  size_bytes: number;
}

export interface FastSearchResponseDto {
  hits: FastSearchHitDto[];
  indexed_count: number;
  indexed_at_ms: number;
  building: boolean;
  live_watcher_active?: boolean;
  live_updates_count?: number;
}

export interface TreemapRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DriveTreemapItemDto {
  name: string;
  path: string;
  uri: string;
  bytes: number;
  pct: number;
  is_dir: boolean;
  file_count: number;
  rect: TreemapRect;
}

export interface DriveTreemapResponseDto {
  root_path: string;
  root_uri: string;
  total_bytes: number;
  scanned_files: number;
  truncated: boolean;
  items: DriveTreemapItemDto[];
}

export interface FileConvertResultDto {
  ok: boolean;
  output_path: string;
  output_uri: string;
  target_format: string;
  bytes: number;
}

export interface ShelfItemDto {
  uri: string;
  name: string;
  is_dir: boolean;
  size_bytes?: number;
}

export interface AgentApprovalRequestDto {
  id: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  target_uri: string;
  summary: string;
  status: "pending" | "approved" | "rejected" | string;
  created_at_ms: number;
  decided_at_ms?: number | null;
  decided_by: string;
}

export interface AgentGovernanceResponseDto {
  policies: AgentScopePolicyDto[];
  approvals: AgentApprovalRequestDto[];
  effective_sandbox_roots: string[];
  blocked_patterns: string[];
}

export interface RoleChannelPermsDto {
  read: boolean;
  draft: boolean;
  reply: boolean;
  edit: boolean;
  delete: boolean;
}

export type RoleSubjectType =
  | "owner_company"
  | "owner_user"
  | "user"
  | "workspace"
  | "employee"
  | "supplier"
  | "client"
  | "ai_agent";

export type MachineAccessLevel =
  | "full_remote"
  | "full_lan_only"
  | "read_all"
  | "presence_only"
  | "hidden";

export type StorageScopeKind =
  | "all_drives"
  | "specific_drives"
  | "single_folder"
  | "multi_folder"
  | "single_file"
  | "multi_file"
  | "none";

export interface RoleDefinitionDto {
  id: string;
  name: string;
  description: string;
  color: string;
  subject_type: RoleSubjectType | string;
  machine_access_level: MachineAccessLevel | string;
  storage_scope_kind: StorageScopeKind | string;
  storage_targets: string[];
  storage_actions: string[];
  ai_model_allowed: boolean;
  ai_allowed_models: string[];
  ai_daily_token_limit: number;
  ai_monthly_token_limit: number;
  channel_perms: RoleChannelPermsDto;
  allowed_modules: string[];
  allowed_widgets: string[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertRoleReq {
  name: string;
  description?: string;
  color?: string;
  subject_type: string;
  machine_access_level: string;
  storage_scope_kind: string;
  storage_targets: string[];
  storage_actions: string[];
  ai_model_allowed: boolean;
  ai_allowed_models: string[];
  ai_daily_token_limit: number;
  ai_monthly_token_limit: number;
  channel_perms: RoleChannelPermsDto;
  allowed_modules: string[];
  allowed_widgets: string[];
}

export interface RoleAssignmentDto {
  id: string;
  role_id: string;
  subject_type: string;
  subject_id: string;
  subject_label: string;
  machine_ids: string[];
  workspace_ids: string[];
  channel_ids: string[];
  granted_by: string;
  notes: string;
  created_at_ms: number;
  updated_at_ms: number;
  expires_at_ms?: number;
  drive_paths?: string[];
  actions_override?: string[];
}

export interface UpsertRoleAssignmentReq {
  id?: string;
  role_id: string;
  subject_type: string;
  subject_id: string;
  subject_label: string;
  machine_ids: string[];
  workspace_ids: string[];
  channel_ids: string[];
  granted_by?: string;
  notes?: string;
  expires_at_ms?: number;
  drive_paths?: string[];
  actions_override?: string[];
}

export interface RoleAccessEvalResp {
  allowed: boolean;
  reason: string;
  role_id?: string | null;
  role_name?: string | null;
  machine_access_level: string;
  ai_model_allowed: boolean;
  ai_daily_token_limit: number;
}

export interface RoleHistoryEntryDto {
  seq: number;
  ts_ms: number;
  who: string;
  what: string;
  where_host: string;
  how: string;
  target: string;
  detail_json: string;
}

export type ConnectProviderKind =
  | "slack"
  | "telegram"
  | "teams"
  | "email"
  | "whatsapp"
  | "sms"
  | "call"
  | "messenger"
  | "mobile_push"
  | "talkpass"
  | "mcp"
  | "api"
  | "webhook";

export interface ConnectChannelDto {
  id: string;
  name: string;
  provider: ConnectProviderKind | string;
  auth_mode: string;
  vault_secret_key: string;
  has_secret: boolean;
  endpoint_url: string;
  sync_scope: "local_only" | "skillpass_space" | string;
  enabled: boolean;
  status: string;
  default_role_perms: RoleChannelPermsDto;
  allowed_agent_ids: string[];
  config_json: string;
  last_activity_ms: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertConnectChannelReq {
  name: string;
  provider: string;
  auth_mode?: string;
  secret_value?: string;
  endpoint_url?: string;
  sync_scope: "local_only" | "skillpass_space";
  enabled: boolean;
  default_role_perms: RoleChannelPermsDto;
  allowed_agent_ids: string[];
  config_json?: string;
}

export interface TelegramDiscoveredChatDto {
  chat_id: string;
  title: string;
  chat_type: string;
  username?: string;
  last_seen_ms?: number;
}

export interface TelegramBotInfoDto {
  id: number;
  first_name: string;
  username?: string;
}

export interface TelegramProbeResponseDto {
  ok: boolean;
  bot: TelegramBotInfoDto;
  discovered_chats: TelegramDiscoveredChatDto[];
}

export interface ConnectSyncResponseDto {
  ok: boolean;
  bot?: TelegramBotInfoDto;
  imported_count: number;
  total_updates_seen: number;
  discovered_chats: TelegramDiscoveredChatDto[];
  channel?: ConnectChannelDto;
  new_messages?: ConnectMessageDto[];
}

export interface ConnectMessageDto {
  id: string;
  channel_id: string;
  direction: string;
  sender_kind: string;
  sender_label: string;
  subject: string;
  body: string;
  status: "received" | "draft" | "sent" | "edited" | "deleted" | "failed" | string;
  reply_to_id: string;
  metadata_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BrainDocDto {
  id: string;
  source_kind: string;
  source_uri: string;
  source_machine: string;
  title: string;
  mime_or_ext: string;
  content_blake3: string;
  markdown_anonymized: string;
  pii_session_id: string;
  pii_tokens_count: number;
  secrets_redacted_count: number;
  sensitivity: "public" | "internal" | "confidential" | "restricted" | string;
  allowed_role_ids: string[];
  allowed_agent_ids: string[];
  tags: string[];
  byte_size: number;
  indexed_at_ms: number;
  updated_at_ms: number;
}

export interface BrainStatsDto {
  total_docs: number;
  total_bytes: number;
  total_pii_tokens: number;
  total_secrets_redacted: number;
  vault_unlocked: boolean;
  by_source: Record<string, number>;
  by_sensitivity: Record<string, number>;
}

export interface BrainRehydrateResp {
  doc_id: string;
  rehydrated_markdown: string;
  vault_unlocked: boolean;
  pii_tokens_count: number;
  secrets_redacted_count: number;
}

export interface BrainIngestResultDto {
  ok: boolean;
  ingested: number;
  skipped: number;
  pii_tokens: number;
  secrets_redacted: number;
  errors?: string[];
}

export interface BrainWatchRuleDto {
  id: string;
  name: string;
  source_kind: "folder" | "unified_sources" | "cloud_mount" | string;
  target_path: string;
  interval_minutes: number;
  sensitivity: string;
  allowed_role_ids: string[];
  allowed_agent_ids: string[];
  auto_enrich: boolean;
  enabled: boolean;
  last_run_ms: number;
  last_ingested_count: number;
  last_status: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertBrainWatchRuleReq {
  id?: string;
  name: string;
  source_kind: "folder" | "unified_sources" | "cloud_mount";
  target_path: string;
  interval_minutes: number;
  sensitivity: string;
  allowed_role_ids?: string[];
  allowed_agent_ids?: string[];
  auto_enrich?: boolean;
  enabled: boolean;
}

export interface ConfidentialEnclaveDto {
  id: string;
  name: string;
  provider: string;
  region: string;
  endpoint_url: string;
  attestation_hash: string;
  pq_key_id: string;
  mlkem768_ek_hex: string;
  x25519_pk_hex: string;
  ram_only_zero_retention: boolean;
  max_sensitivity: string;
  hourly_spc_rate: number;
  enabled: boolean;
  verified_at_ms: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface UpsertConfidentialEnclaveReq {
  id?: string;
  name: string;
  provider: string;
  region: string;
  endpoint_url?: string;
  max_sensitivity?: string;
  hourly_spc_rate?: number;
  ram_only_zero_retention?: boolean;
  enabled: boolean;
}

export interface EnclaveAttestationVerifyDto {
  ok: boolean;
  enclave_id: string;
  pq_alg: string;
  pq_key_id: string;
  attestation_hash: string;
  payload_commitment_hex: string;
  ciphertext_bytes: number;
  verified_at_ms: number;
}

export interface BrainComplianceReportDto {
  generated_at_ms: number;
  machine: string;
  network_mode: string;
  vault_unlocked: boolean;
  audit_chain_valid: boolean;
  audit_total_entries: number;
  audit_head_hash: string;
  total_docs: number;
  total_bytes: number;
  total_pii_tokens: number;
  total_secrets_redacted: number;
  watchers_count: number;
  enclaves_count: number;
  roles_count: number;
  channels_count: number;
  safety_total_files: number;
  safety_red_files: number;
  safety_yellow_files: number;
  safety_green_files: number;
  report_blake3: string;
  markdown_report: string;
}

export interface AnonimCapabilityWarningDto {
  code: string;
  severity: "info" | "warn" | "error" | string;
  title_hu: string;
  title_en: string;
  detail_hu: string;
  detail_en: string;
}

export interface AnonimCapabilitiesDto {
  os: string;
  arch: string;
  is_mobile: boolean;
  total_ram_gb: number;
  available_ram_gb: number;
  cpu_cores: number;
  ollama_online: boolean;
  ollama_url: string;
  text_models: string[];
  vision_models: string[];
  has_tesseract: boolean;
  has_ffmpeg: boolean;
  has_ffprobe: boolean;
  has_whisper_cli: boolean;
  has_textutil: boolean;
  local_llm_supported: boolean;
  mdpass_engine?: string;
  mdpass_formats_count?: number;
  warnings: AnonimCapabilityWarningDto[];
}

export interface AnonimScanFileDto {
  path: string;
  rel_path: string;
  file_name: string;
  ext: string;
  media_kind: "document" | "image" | "video" | "other" | string;
  byte_size: number;
  supported: boolean;
}

export interface AnonimScanResultDto {
  root_path: string;
  is_single_file: boolean;
  include_subfolders: boolean;
  total_files: number;
  docs_count: number;
  images_count: number;
  videos_count: number;
  other_count: number;
  total_bytes: number;
  truncated: boolean;
  files: AnonimScanFileDto[];
}

export interface AnonimProcessReq {
  path: string;
  paths?: string[];
  include_subfolders: boolean;
  max_files?: number;
  output_dir?: string;
  write_md_files?: boolean;
  index_in_brain?: boolean;
  sync_to_contacts?: boolean;
  use_local_llm?: boolean;
  text_model?: string;
  vision_model?: string;
  redact_names?: boolean;
  redact_titles?: boolean;
  redact_phones?: boolean;
  redact_emails?: boolean;
  redact_addresses?: boolean;
  redact_websites?: boolean;
  redact_companies?: boolean;
  redact_ibans?: boolean;
  redact_tax_ids?: boolean;
  redact_cards?: boolean;
  redact_secrets?: boolean;
  redact_business_secrets?: boolean;
  custom_secret_terms?: string[];
  sensitivity?: string;
}

export interface AnonimEntityMappingDto {
  token: string;
  anon_id: string;
  entity_kind: string;
  field_kind: string;
  contact_id: string;
  company_id: string;
  masked_preview: string;
}

export interface AnonimJobDto {
  id: string;
  root_path: string;
  include_subfolders: boolean;
  status: string;
  total_files: number;
  processed_files: number;
  docs_count: number;
  images_count: number;
  videos_count: number;
  contacts_created: number;
  pii_tokens_count: number;
  secrets_redacted_count: number;
  output_dir: string;
  local_model: string;
  warnings: string[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface AnonimItemDto {
  id: string;
  job_id: string;
  source_path: string;
  file_name: string;
  media_kind: "document" | "image" | "video" | "other" | string;
  ext: string;
  byte_size: number;
  markdown_anonymized: string;
  output_md_path: string;
  brain_doc_id: string;
  pii_session_id: string;
  ocr_text: string;
  visual_description: string;
  transcript_text: string;
  tags: string[];
  redacted_image_path: string;
  face_count: number;
  faces_redacted_count: number;
  face_mode: string;
  pii_tokens_count: number;
  secrets_redacted_count: number;
  linked_contact_ids: string[];
  entity_mappings: AnonimEntityMappingDto[];
  engine_used: string;
  warnings: string[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface AnonimEntityLinkDto {
  id: string;
  anon_token: string;
  entity_kind: string;
  contact_id: string;
  company_id: string;
  display_label: string;
  source_item_id: string;
  created_at_ms: number;
}

export interface AnonimSaveRedactedImageReq {
  item_id?: string;
  source_path: string;
  output_dir?: string;
  image_base64_png: string;
  face_count: number;
  faces_redacted_count: number;
  face_mode: "all_faces" | "target_person" | "manual" | string;
}

export interface BrowseQuickFolderDto {
  id: string;
  label: string;
  uri: string;
  os_path: string;
  kind: string;
}

export interface BrowseMachineDriveDto {
  id: string;
  label: string;
  uri: string;
  kind: string;
  total_bytes: number;
  available_bytes: number;
  is_online: boolean;
  is_removable: boolean;
}

export interface BrowseMachineDto {
  id: string;
  node_id: string;
  name: string;
  os: string;
  online: boolean;
  is_self: boolean;
  transport: string;
  estimated_mbps: number;
  browse_uri: string;
  drives?: BrowseMachineDriveDto[];
}

export interface BrowseQuickPlacesDto {
  quick_folders: BrowseQuickFolderDto[];
  volumes: VolumeInfo[];
  machines: BrowseMachineDto[];
  catalog_volumes: CatalogVolumeDto[];
  host_os: string;
  host_is_windows: boolean;
  default_save_uri?: string;
  default_save_path?: string;
}

export interface BrowseSaveFileReq {
  dest_dir?: string;
  filename: string;
  content_text?: string;
  content_base64?: string;
  overwrite?: boolean;
  default_subdir?: string;
}

export interface BrowseSaveFileRes {
  ok: boolean;
  saved_path: string;
  local_uri: string;
  parent_uri: string;
  filename: string;
  bytes: number;
}

export interface BrowseEstimateDto {
  file_count: number;
  folder_count: number;
  total_bytes: number;
  truncated: boolean;
  estimated_mbps: number;
  eta_seconds: number;
  recommended_mode: "inline_file" | "p2p_package" | string;
}

export interface BrowseSearchHitDto {
  name: string;
  uri: string;
  local_uri: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
  extension: string;
  source_label: string;
  volume_id: string;
  is_online: boolean;
  transport: string;
}

export interface UploadedTalkFileItem {
  name: string;
  mime?: string;
  data_base64: string;
}

export interface CompatibilityMatrixRowDto {
  platform: string;
  versions: string;
  tier: string;
  support_label: string;
  delivery: string;
  notes: string;
}

export interface HostCompatibilityDto {
  host_os: string;
  os_version: string;
  host_arch: string;
  tier: string;
  tier_label: string;
  webview_ok: boolean;
  webview_note: string;
  features: string[];
  warnings: string[];
  other_active_os_users?: string[];
  matrix: CompatibilityMatrixRowDto[];
}

export interface LanBridgeStatusDto {
  enabled: boolean;
  running: boolean;
  port: number;
  pin: string;
  urls: string[];
  note: string;
}

// =========================================================================
// SignPass e-Signature, Digital ID, Providers & Verify DTOs
// =========================================================================

export type SignPassEnvelopeStatus =
  | "draft"
  | "ready_for_review"
  | "sent"
  | "in_progress"
  | "partially_signed"
  | "completed"
  | "declined"
  | "voided"
  | "expired"
  | "failed";

export type SignPassLevel = "ses" | "ades" | "ades_qc" | "qes" | "qseal";
export type SignPassDocMdpMode = "lock_strict" | "lock_on_final" | "unlocked";
export type SignPassAuthPolicy = "guest_email_otp" | "skillpass_required" | "skillpass_preferred";
export type SignPassRole = "preparer" | "approver" | "signer" | "witness" | "observer";
export type SignPassLegalCapacity = "personal" | "company";
export type SignPassProviderKind =
  | "skillpass_digital_id"
  | "local_os_store"
  | "pkcs11_token"
  | "adobe_sign"
  | "dap_b2c"
  | "netlock"
  | "microsec"
  | "flintsign"
  | "ittirdala"
  | "odoo_sign"
  | "csc_v2";

export type SignPassFieldType =
  | "signature"
  | "initials"
  | "date_signed"
  | "text"
  | "checkbox"
  | "radio"
  | "dropdown"
  | "company_stamp"
  | "attachment_request"
  | "variable_token";

export interface SignPassLegalLevelMeta {
  level: SignPassLevel;
  badge_hu: string;
  badge_en: string;
  tooltip_hu: string;
  tooltip_en: string;
  full_probative_hu: boolean;
}

export interface SignPassSignerDto {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: SignPassRole;
  legal_capacity: SignPassLegalCapacity;
  signing_order: number;
  company_id: string;
  company_name: string;
  contact_id: string;
  skillpass_sub: string;
  signing_mode: string;
  status: string;
  signed_at_ms?: number | null;
  token_hash_sha256: string;
  signature_level_applied?: SignPassLevel | null;
  provider_used?: string | null;
}

export interface SignPassFieldDto {
  id: string;
  signer_id: string;
  field_type: SignPassFieldType;
  page_index: number;
  x_norm: number;
  y_norm: number;
  w_norm: number;
  h_norm: number;
  label: string;
  required: boolean;
  value: string;
  regex_pattern: string;
  options: string[];
  variable_key: string;
  locked_by_sign: boolean;
}

export interface SignPassPreparedSummaryDto {
  summary_points: string[];
  risk_flags: string[];
  closing_mode: SignPassDocMdpMode;
  retention_days: number;
  prepared_by: string;
  prepared_at_ms: number;
  anonim_checked: boolean;
}

export interface SignPassSanitizeReportDto {
  is_clean: boolean;
  has_javascript: boolean;
  has_open_action: boolean;
  has_aa: boolean;
  has_launch: boolean;
  has_xfa: boolean;
  has_rich_media: boolean;
  has_ocg_layers: boolean;
  has_embedded_files: boolean;
  missing_ap_widgets: number;
  revision_count: number;
  stripped_tokens: string[];
  shadow_risks: string[];
  pre_sha256: string;
  post_sha256: string;
}

export interface SignPassEnvelopeDto {
  id: string;
  title: string;
  description: string;
  status: SignPassEnvelopeStatus;
  provider_id: string;
  provider_kind: SignPassProviderKind;
  requested_level: SignPassLevel;
  doc_mdp_mode: SignPassDocMdpMode;
  auth_policy: SignPassAuthPolicy;
  sequential_order: boolean;
  retention_days: number;
  archive_years: number;
  source_file_name: string;
  source_sha256: string;
  signed_sha256: string;
  local_pdf_path: string;
  local_signed_pdf_path: string;
  local_audit_pdf_path: string;
  remote_s3_key: string;
  project_id: string;
  project_task_id: string;
  template_id: string;
  template_vars: Record<string, string>;
  signers: SignPassSignerDto[];
  fields: SignPassFieldDto[];
  review_summary?: SignPassPreparedSummaryDto | null;
  sanitize_report?: SignPassSanitizeReportDto | null;
  external_agreement_id: string;
  created_by: string;
  created_at_ms: number;
  updated_at_ms: number;
  expires_at_ms?: number | null;
  completed_at_ms?: number | null;
  last_reminded_at_ms?: number | null;
  reminder_count?: number;
}

export interface SignPassEnvelopeSummaryDto {
  id: string;
  title: string;
  status: SignPassEnvelopeStatus;
  provider_kind: SignPassProviderKind;
  requested_level: SignPassLevel;
  doc_mdp_mode: SignPassDocMdpMode;
  signed_count: number;
  total_signers: number;
  project_id: string;
  project_task_id: string;
  updated_at_ms: number;
}

export interface SignPassTemplateDto {
  id: string;
  name: string;
  category: string;
  description: string;
  provider_kind: SignPassProviderKind;
  requested_level: SignPassLevel;
  doc_mdp_mode: SignPassDocMdpMode;
  variables: string[];
  body_markdown: string;
  source_pdf_path: string;
  fields: SignPassFieldDto[];
  default_roles: string[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SignPassProviderConfigDto {
  id: string;
  kind: SignPassProviderKind;
  display_name: string;
  enabled: boolean;
  is_default: boolean;
  priority_rank: number;
  base_url: string;
  region_shard: string;
  environment: string;
  oauth_client_id: string;
  database_name: string;
  account_label: string;
  tsa_url: string;
  gdpr_external_opt_in: boolean;
  gdpr_opt_in_at_ms?: number | null;
  vault_secret_ref: string;
  has_secret: boolean;
  secret_storage_mode: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SignPassLocalCertDto {
  id: string;
  label: string;
  common_name: string;
  organization: string;
  email: string;
  algorithm: string;
  serial_hex: string;
  sha256_fingerprint: string;
  valid_from_iso: string;
  valid_to_iso: string;
  is_self_signed: boolean;
  aatl_eutl_trusted: boolean;
  cert_pem: string;
  vault_key_ref: string;
  storage_mode: string;
  installed_in_os_store: boolean;
  created_at_ms: number;
}

export interface SignPassStampDto {
  id: string;
  label: string;
  kind: string;
  svg_data: string;
  png_data_url: string;
  source_app: string;
  created_at_ms: number;
}

export interface SignPassAuditEntryDto {
  id: string;
  envelope_id: string;
  actor: string;
  action: string;
  details: string;
  doc_sha256: string;
  prev_hash: string;
  entry_hash: string;
  created_at_ms: number;
}

export interface SignPassOsCertProbeDto {
  os_name: string;
  store_name: string;
  subject: string;
  issuer: string;
  is_hardware_token: boolean;
  is_qualified_hint: boolean;
}

export interface SignPassPkcs11SlotDto {
  module_path: string;
  label: string;
  kind: string;
  available: boolean;
}

export interface SignPassCraftAppStatusDto {
  id: string;
  name: string;
  installed: boolean;
  app_path: string;
  has_mcp: boolean;
  signpass_role: string;
}

export interface SignPassCraftProbeDto {
  pdfcraft_cli_available: boolean;
  pdfcraft_cli_path: string;
  apps: SignPassCraftAppStatusDto[];
}

export interface SignPassReminderConfigDto {
  enabled: boolean;
  remind_after_hours: number;
  max_reminders: number;
  connect_channel_id: string;
  custom_message: string;
}

export interface SignPassStoreFileDto {
  envelopes: SignPassEnvelopeDto[];
  templates: SignPassTemplateDto[];
  providers: SignPassProviderConfigDto[];
  local_certs: SignPassLocalCertDto[];
  stamps: SignPassStampDto[];
  audit_chain: SignPassAuditEntryDto[];
  last_event_cursor: number;
  reminder_config?: SignPassReminderConfigDto;
}

export interface SignPassStateResponseDto {
  store: SignPassStoreFileDto;
  legal_levels: SignPassLegalLevelMeta[];
  os_certificates: SignPassOsCertProbeDto[];
  pkcs11_slots: SignPassPkcs11SlotDto[];
  craft_ecosystem: SignPassCraftProbeDto;
  audit_chain_valid: boolean;
}

export interface SignPassVerifyReportDto {
  valid_all: boolean;
  signature_count: number;
  document_sha256: string;
  post_signature_bytes: number;
  sanitize_report: SignPassSanitizeReportDto;
  signatures: Array<{
    field_name: string;
    signer_cn: string;
    cert_fingerprint_sha256: string;
    byte_range: [number, number, number, number];
    byte_range_covers_eof: boolean;
    digest_matches: boolean;
    signature_valid: boolean;
    has_timestamp_token: boolean;
    doc_mdp_permission?: number | null;
    self_signed_hint: boolean;
    notes: string[];
  }>;
}

export interface SignPassBulkRow {
  name: string;
  email: string;
  legal_capacity: SignPassLegalCapacity;
  company_name: string;
  variables: Record<string, string>;
}

export interface SignPassBulkResultDto {
  created_count: number;
  failed_rows: string[];
  envelope_ids: string[];
}

export type CleanPassRiskLevel = "safe" | "dev" | "medium" | "high";

export interface CleanPassDiskStatusDto {
  mount_path: string;
  total_bytes: number;
  available_bytes: number;
  used_bytes: number;
  used_percent: number;
  update_cache_bytes: number;
  measured_at_ms: number;
}

export interface CleanPassTrashItemDto {
  id: string;
  name: string;
  path: string;
  uri: string;
  size_bytes: number;
  modified_ms: number;
  is_dir: boolean;
  source: "os_trash" | "skillpass_trash" | string;
  original_path?: string | null;
  locked_by?: string | null;
}

export interface CleanPassTrashStatusDto {
  total_bytes: number;
  item_count: number;
  os_trash_path: string;
  skillpass_trash_path: string;
  permission_hint?: string | null;
  items: CleanPassTrashItemDto[];
}

export interface CleanPassTrashEmptyReq {
  item_paths?: string[];
  dry_run?: boolean;
  legal_accepted?: boolean;
  legal_version?: string;
}

export interface CleanPassTrashBlockedDto {
  path: string;
  name: string;
  reason: string;
}

export interface CleanPassTrashEmptyRes {
  ok: boolean;
  dry_run: boolean;
  freed_bytes: number;
  removed_count: number;
  blocked_items: CleanPassTrashBlockedDto[];
  disk_before_bytes: number;
  disk_after_bytes: number;
  trash_status: CleanPassTrashStatusDto;
}

export interface CleanPassTrashRestoreRes {
  ok: boolean;
  restored_to: string;
}

export interface CleanPassSkippedItemDto {
  id: string;
  path: string;
  reason: string;
}

export interface CleanPassItemDto {
  id: string;
  category: string;
  risk_level: CleanPassRiskLevel | string;
  title: string;
  description: string;
  consequence: string;
  path: string;
  uri: string;
  size_bytes: number;
  file_count: number;
  default_selected: boolean;
  locked_warning?: string | null;
  recoverable: boolean;
  clean_scope?: "contents_only" | "whole_path" | string;
  min_age_secs?: number;
  active_process_warning?: string | null;
}

export interface CleanPassRiskSummaryDto {
  count: number;
  bytes: number;
}

export interface CleanPassScanReq {
  project_roots?: string[];
  include_duplicates?: boolean;
  include_large_files?: boolean;
}

export interface CleanPassScanResponseDto {
  scan_id: string;
  measured_at_ms: number;
  scan_duration_ms: number;
  disk_status: CleanPassDiskStatusDto;
  items: CleanPassItemDto[];
  summary_by_risk: Record<string, CleanPassRiskSummaryDto>;
  total_reclaimable_bytes: number;
  running_browsers: string[];
  running_dev_tools?: string[];
  trash_status?: CleanPassTrashStatusDto;
  legal_version: string;
}

export interface CleanPassExecuteReq {
  scan_id: string;
  item_ids: string[];
  delete_mode: "trash" | "permanent";
  dry_run?: boolean;
  legal_accepted: boolean;
  legal_version: string;
}

export interface CleanPassFailedItemDto {
  id: string;
  path: string;
  error: string;
}

export interface CleanPassExecuteRes {
  ok: boolean;
  scan_id: string;
  delete_mode: string;
  dry_run?: boolean;
  reclaimed_bytes: number;
  moved_to_trash_bytes?: number;
  freed_immediately_bytes?: number;
  deleted_count: number;
  processed_children_count?: number;
  skipped_count: number;
  preserved_containers?: string[];
  skipped_items?: CleanPassSkippedItemDto[];
  failed_items: CleanPassFailedItemDto[];
  disk_before_bytes: number;
  disk_after_bytes: number;
  trash_status?: CleanPassTrashStatusDto;
  audit_recorded: boolean;
}

export interface CleanPassHistoryEntryDto {
  id: string;
  timestamp_ms: number;
  delete_mode: string;
  legal_version: string;
  reclaimed_bytes: number;
  deleted_count: number;
  skipped_count: number;
  categories: string[];
}

export interface TransferCustodyReceiptDto {
  receipt_id: string;
  job_id: string;
  protocol: string;
  source_machine: string;
  dest_machine: string;
  path: string;
  total_bytes: number;
  delta_saved_bytes: number;
  wire_bytes: number;
  file_blake3: string;
  merkle_root: string;
  prev_receipt_hash: string;
  receipt_hash: string;
  timestamp_ms: number;
}

export interface CustodyChainResponseDto {
  total: number;
  chain_valid: boolean;
  latest_hash: string;
  items: TransferCustodyReceiptDto[];
}

export interface PeerSecurityBreakerInfoDto {
  node_id: string;
  reason: string;
  tripped_at_ms: number;
  count: number;
}

export interface PeerSecurityStatusDto {
  protocol: string;
  node_cert_pinning: boolean;
  ransomware_breaker_active: boolean;
  max_deletes_per_60s: number;
  max_overwrites_per_60s: number;
  tripped_peers: PeerSecurityBreakerInfoDto[];
}

// ---------- ProjectPass Multi-Harness M1 DTOs ----------
export interface EscalationOptionDto {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface ProjectTaskEscalationDto {
  id: string;
  project_id: string;
  task_id: string;
  session_id: string;
  agent_id: string;
  category: string;
  severity: "low" | "normal" | "high" | "critical" | string;
  question_title: string;
  context_summary: string;
  options: EscalationOptionDto[];
  requested_schema?: string | null;
  diff_preview_ref?: string | null;
  blocking: boolean;
  routed_to_user_id: string;
  substitute_user_id?: string | null;
  dispatched_by_user_id?: string;
  content_hash_blake3?: string | null;
  status: "pending" | "resolved" | "expired" | "escalated_to_sub" | "cancelled" | string;
  sla_due_at_ms: number;
  resolved_by_user_id?: string | null;
  answer_json?: string | null;
  resolved_channel?: string | null;
  created_at_ms: number;
  resolved_at_ms?: number | null;
  project_name?: string;
  task_title?: string;
  executor_agent_id?: string;
}

export interface AgentHarnessThreadDto {
  id: string;
  task_id: string;
  project_id: string;
  agent_id: string;
  driver_kind: string;
  external_thread_id?: string | null;
  worktree_path?: string | null;
  worktree_branch?: string | null;
  run_state: string;
  step_index: number;
  step_total: number;
  status_text?: string | null;
  checkpoint_json?: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd_cents: number;
  strike_count: number;
  updated_at_ms: number;
  created_at_ms: number;
}

export interface ProjectTaskVerificationDto {
  id: string;
  task_id: string;
  thread_id: string;
  profile_kind: string;
  command_or_rule: string;
  exit_code?: number | null;
  passed: boolean;
  summary_text: string;
  output_spill_ref?: string | null;
  executed_at_ms: number;
}

export interface TaskHarnessStatusDto {
  thread: AgentHarnessThreadDto | null;
  escalations: ProjectTaskEscalationDto[];
  verifications: ProjectTaskVerificationDto[];
}

export interface HarnessDriverHealthDto {
  kind: "codex" | "claude_code" | "antigravity" | "local_loop" | "acp" | string;
  available: boolean;
  mode: string;
  binary_or_endpoint: string;
  version_hint: string;
  store_restricted: boolean;
  note: string;
}

export interface WorktreeSanitizeReportDto {
  removed_paths: string[];
  redacted_files: string[];
  secrets_redacted_count: number;
  pii_tokens_count: number;
  prompt_pii_tokens?: number;
  prompt_secrets_redacted?: number;
}

export interface DispatchHarnessResultDto {
  thread: AgentHarnessThreadDto;
  driver_kind: string;
  mode: string;
  worktree_path: string;
  worktree_branch?: string | null;
  is_git_worktree: boolean;
  sanitize_report: WorktreeSanitizeReportDto;
  byo_provider_notice: string;
  eu_ai_act_art50: boolean;
}

export interface WorktreeDiffFileDto {
  path: string;
  status: string;
  insertions: number;
  deletions: number;
}

export interface WorktreeDiffDto {
  worktree_path: string;
  branch?: string | null;
  is_git_worktree: boolean;
  files_changed: number;
  insertions: number;
  deletions: number;
  files: WorktreeDiffFileDto[];
  unified_diff: string;
  spill_ref?: string | null;
}

export interface WorktreeMergeReceiptDto {
  merged: boolean;
  commit_sha?: string | null;
  branch?: string | null;
  target_branch?: string | null;
  ai_generated_by_trailer?: string | null;
  provenance_file?: string | null;
  blake3_hash: string;
  preserved_ai_provenance: boolean;
}

export interface DodRunOutcomeDto {
  outcome: "all_passed" | "retry_with_feedback" | "escalated_three_strike" | string;
  strike_count?: number;
  feedback_summary?: string;
  escalation_id?: string;
  verifications: ProjectTaskVerificationDto[];
}

export interface AgentMatchRecommendationDto {
  agent_id: string;
  agent_name: string;
  provider: string;
  driver_kind: string;
  allowed: boolean;
  score: number;
  recommended: boolean;
  cost_label: string;
  privacy_badge: string;
  reason: string;
}

export interface ContextBriefPackDto {
  project_id: string;
  task_id: string;
  markdown: string;
  brain_docs_included: number;
  notes_included: number;
  attachments_included: number;
  gov_passport_scope: string;
  eu_ai_act_art50: boolean;
}

export interface BrainMemoryReceiptDto {
  doc_id: string;
  inherited_gov_tags: string[];
  pii_tokens_count: number;
  secrets_redacted_count: number;
  eu_ai_act_art50: boolean;
}

export interface HarnessRelayEnvelopeDto {
  schema: string;
  alg: string;
  relay_infra_notice: string;
  project_id: string;
  task_id: string;
  envelope_kind: string;
  nonce_hex: string;
  ciphertext_hex: string;
  aad: string;
  blake3_commitment: string;
  created_at_ms: number;
}

export interface MdPassFormatDescriptorDto {
  converter: string;
  extensions: string[];
  category: string;
  pure_rust: boolean;
  notes: string;
}

export interface MdPassLocalBackendsDto {
  has_tesseract: boolean;
  has_ffmpeg: boolean;
  has_whisper: boolean;
  has_pdftoppm: boolean;
  has_textutil: boolean;
}

export interface MdPassFormatsDto {
  engine: string;
  version: string;
  extensions_count: number;
  extensions: string[];
  formats: MdPassFormatDescriptorDto[];
  local_backends: MdPassLocalBackendsDto;
}

export interface MdPassConvertReq {
  source_path?: string;
  source_uri?: string;
  url?: string;
  raw_content?: string;
  ext_hint?: string;
  filename_hint?: string;
  enable_ocr?: boolean;
  vision_model?: string;
  ollama_url?: string;
  enable_audio_transcription?: boolean;
  allow_network?: boolean;
  recurse_zip?: boolean;
  max_table_rows?: number;
  save_md?: boolean;
  output_dir?: string;
  anonymize?: boolean;
  index_in_brain?: boolean;
  sensitivity?: string;
}

export interface MdPassConvertRes {
  ok: boolean;
  converter: string;
  title?: string | null;
  markdown: string;
  markdown_anonymized?: string | null;
  output_md_path?: string | null;
  brain_doc_id?: string | null;
  pii_session_id?: string | null;
  pii_tokens_count: number;
  secrets_redacted_count: number;
  metadata: Record<string, string>;
  tags: string[];
  ocr_candidate: boolean;
  warnings: string[];
  elapsed_ms: number;
  char_count: number;
  token_estimate: number;
}

export interface MdPassBatchReq {
  dir?: string;
  paths?: string[];
  recursive?: boolean;
  max_files?: number;
  output_dir?: string;
  enable_ocr?: boolean;
  vision_model?: string;
  anonymize?: boolean;
  index_in_brain?: boolean;
  sensitivity?: string;
}

export interface MdPassBatchItemRes {
  source_path: string;
  ok: boolean;
  converter: string;
  output_md_path?: string | null;
  brain_doc_id?: string | null;
  pii_tokens_count: number;
  secrets_redacted_count: number;
  char_count: number;
  token_estimate: number;
  ocr_candidate: boolean;
  error?: string | null;
}

export interface MdPassBatchRes {
  ok: boolean;
  total: number;
  converted: number;
  failed: number;
  items: MdPassBatchItemRes[];
}
