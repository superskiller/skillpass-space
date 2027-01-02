import type {
  AgentApprovalRequestDto,
  AgentBlueprintDto,
  AgentBundleDto,
  AgentContactMetaDto,
  AgentControlSessionDto,
  AgentDto,
  AgentGovernanceResponseDto,
  AgentHarnessEvalDto,
  AgentMarketplaceItemDto,
  AgentProtocolDto,
  AgentScopePolicyDto,
  AgentSessionDto,
  AgentSessionLogDto,
  AgentShieldReportDto,
  AgentSquadDto,
  AgentWorkflowDto,
  BrainInstinctDto,
  BrainMemoryEntryDto,
  DriveTreemapResponseDto,
  FastSearchResponseDto,
  FileConvertResultDto,
  FileLockerDto,
  FileUndoEntryDto,
  ToolRiskAssessmentDto,
  ToolRiskEventDto,
  AndroidDeviceDiagnostics,
  AnonimCapabilitiesDto,
  AnonimEntityLinkDto,
  AnonimItemDto,
  AnonimJobDto,
  AnonimProcessReq,
  AnonimSaveRedactedImageReq,
  AnonimScanResultDto,
  MdPassBatchReq,
  MdPassBatchRes,
  MdPassConvertReq,
  MdPassConvertRes,
  MdPassFormatsDto,
  AssetSafetyReportDto,
  ComplianceReportDto,
  MeshPeerRecordDto,
  NetworkMeshStatusDto,
  StaticVpnPeerDto,
  VaultAuditChainResponseDto,
  AutomationActionStepDto,
  AutomationConditionDto,
  AutomationDto,
  AutomationRunDto,
  BrainComplianceReportDto,
  BrainDocDto,
  BrainIngestResultDto,
  BrainRehydrateResp,
  BrainStatsDto,
  BrainWatchRuleDto,
  BrowseEstimateDto,
  BrowseQuickPlacesDto,
  BrowseSaveFileReq,
  BrowseSaveFileRes,
  BrowseSearchHitDto,
  ConfidentialEnclaveDto,
  EnclaveAttestationVerifyDto,
  CatalogSearchHit,
  CatalogVolumeDto,
  CleanPassDiskStatusDto,
  CleanPassExecuteReq,
  CleanPassExecuteRes,
  CleanPassHistoryEntryDto,
  CleanPassTrashEmptyReq,
  CleanPassTrashEmptyRes,
  CleanPassTrashRestoreRes,
  CleanPassTrashStatusDto,
  CustodyChainResponseDto,
  PeerSecurityStatusDto,
  CleanPassScanReq,
  CleanPassScanResponseDto,
  ClientDiagnosticsSnapshot,
  ClientErrorEntry,
  CloudConnectionDto,
  CloudConnectionTestResultDto,
  CloudInventoryStatusDto,
  BulkUpdateContactsReq,
  CompanyDto,
  CompareMode,
  ConflictPolicy,
  ConnectChannelDto,
  ConnectMessageDto,
  ConnectProviderResultDto,
  ConnectSyncResponseDto,
  ContinueTransferRequest,
  CopyPassInboxPayload,
  CopyPassOsIntegrationStatus,
  CopyPassPlanResponse,
  CopyPassPreset,
  ContactActivityDto,
  ContactCustomFieldDefDto,
  ContactDto,
  ContactGroupCatalogDto,
  ContactInteractionDto,
  ContactsDirectoryDto,
  ConvertTalkResultDto,
  CreateContactInteractionReq,
  CustomLocale,
  DuplicateContactClusterDto,
  ImportContactsBatchReq,
  ImportContactsBatchRes,
  MeshMachinePickerDto,
  UpsertContactCustomFieldDefReq,
  UpsertContactGroupCatalogReq,
  DaemonConnection,
  DetectedBrowserDto,
  DeviceDirectoryDto,
  DiagnosticsPayload,
  NetworkEgressAuditDto,
  NetworkSovereigntyProfile,
  NetworkSovereigntyResponseDto,
  DirCompareResponse,
  DispatchAgentReq,
  DispatchAgentResultDto,
  DriveCloudFilesResponseDto,
  DriveCloudRestoreResultDto,
  DriveCloudSyncResultDto,
  DriveDetailDto,
  DriveFileEntryDto,
  DriveScanProgressDto,
  DriveScanResultDto,
  DriveSharePolicy,
  DriveSummaryDto,
  DuplicateScanResponse,
  FileDiffResponse,
  FileInspectResponse,
  GitCommitDto,
  MergedTransferAuditResponse,
  PassIntentPayload,
  GitStatusDto,
  HostHardwareProfileDto,
  HostCompatibilityDto,
  HybridPqPublicKeyDto,
  IngestAgentTasksResultDto,
  KanbanBoardDto,
  LanBridgeStatusDto,
  ListDirResponse,
  MachineAgentScanDto,
  McpConfigSnippetsDto,
  ModelCatalogViewDto,
  ModelSandboxPolicyDto,
  ModelSandboxStatusDto,
  MonitorAlertRuleConfig,
  MonitorProcessesResponseDto,
  MonitorSecuritySensorDto,
  MonitorSnapshotDto,
  RemoteMachineTelemetryDto,
  MonitorSpeedTestResultDto,
  MonitorTerminateProcessReq,
  MonitorTerminateProcessRes,
  MultiRenamePreview,
  MultiRenameRequest,
  NewsFeedResponseDto,
  OrganigramAssignDeviceReq,
  OrganigramSetManagerReq,
  OrganigramSnapshotDto,
  NoteChecklistItemDto,
  NoteDto,
  PartnerAccessMode,
  PartnerGrantDto,
  PartnerIncomingTunnelDto,
  PartnersListResponseDto,
  PersonDirectoryDto,
  PreviewPayload,
  ProfileHistoryEntryDto,
  ProfileRegistryDto,
  ProfileSyncMask,
  ProjectDto,
  ProjectFolderDto,
  ProjectTaskDto,
  PromoteNoteResultDto,
  ProtocolActionDto,
  QueueJobDto,
  QueueJobExecuteResponseDto,
  QueueWorkerDto,
  RemoteDevicesResponseDto,
  RemoteDisplayInfoDto,
  RemoteDisplaysResponseDto,
  RemoteHostDto,
  RoleAccessEvalResp,
  RoleAssignmentDto,
  RoleDefinitionDto,
  RoleHistoryEntryDto,
  RemoteJoinShareResultDto,
  RemoteShareSessionDto,
  RemoteWallResponseDto,
  RenameSnapshot,
  ScanSummaryDto,
  SecretMetaDto,
  SecurityScanDto,
  ShareLinkDto,
  SignPassAuthPolicy,
  SignPassBulkResultDto,
  SignPassBulkRow,
  SignPassDocMdpMode,
  SignPassEnvelopeDto,
  SignPassEnvelopeSummaryDto,
  SignPassFieldDto,
  SignPassLevel,
  SignPassLocalCertDto,
  SignPassProviderConfigDto,
  SignPassProviderKind,
  SignPassReminderConfigDto,
  SignPassSignerDto,
  SignPassStampDto,
  SignPassStateResponseDto,
  SignPassTemplateDto,
  SignPassVerifyReportDto,
  SkillPassAppManifest,
  SkillPassAuthConfig,
  SkillPassLoginStartResponse,
  SkillPassOrgRefDto,
  SpaceCreditSummaryDto,
  SpaceQuotaResponseDto,
  SpaceRemoteCommandDto,
  SpaceRemotePollResultDto,
  UpsertCompanyReq,
  UpsertPersonDirectoryReq,
  WorkflowStepDto,
  SkillPassSessionStatusDto,
  SpaceProfileConfig,
  SwitchProfileResponse,
  SyncActionItem,
  TelegramBotInfoDto,
  TelegramDiscoveredChatDto,
  TelegramProbeResponseDto,
  SyncDashboardDto,
  SyncExecuteResponse,
  TalkAttachmentDto,
  TalkChannelDto,
  TalkDirectoryDto,
  TalkIceServersResponseDto,
  TalkMessageDto,
  TalkNotificationPrefsDto,
  TalkOverlayCapabilitiesDto,
  TalkSyncResultDto,
  TalkUnreadSummaryDto,
  TermsAcceptanceRecord,
  TermsStatusDto,
  TaskAttachmentDto,
  UploadedTalkFileItem,
  WebPassProbeResult,
  TaskChecklistItemDto,
  TelemetryPrefsDto,
  TicketDto,
  TransferAuditCloudSyncResult,
  TransferAuditEntry,
  TransferEvent,
  TransferJob,
  TransferJobCloudSnapshot,
  TransferJobItemsPage,
  TransferMode,
  TransferOptions,
  TransferPreflightResponse,
  InstallUpdateResultDto,
  LocalRollbackVersionDto,
  UpdatePrefsDto,
  UpdateProgressDto,
  UpdateStatusDto,
  UpsertBrainWatchRuleReq,
  UpsertConfidentialEnclaveReq,
  UpsertConnectChannelReq,
  UpsertRoleAssignmentReq,
  UpsertRoleReq,
  VaultContainerMetaDto,
  VaultContainerOpenDto,
  VaultStatusDto,
  VolumeInfo,
  WorkspaceDto,
} from "../types/api";
import { readCachedSovereignty, resolveEffectiveEndpoints } from "../utils/sovereignty";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    SkillPassAndroid?: {
      openExternalUrl: (url: string) => boolean;
      openAuthBrowser?: (url: string) => boolean;
      requestStoragePermission?: () => boolean;
      getDeviceDiagnosticsJson?: () => string;
      refreshExternalVolumes?: () => string;
      setThemeMode?: (isDark: boolean) => void;
      isPlayStoreInstall?: () => boolean;
      consumePendingAuthCallback?: () => string;
      consumePendingCopyPass?: () => string;
      requestNotificationPermission?: () => boolean;
      getNotificationPermissionStatus?: () => string;
      openBubbleSettings?: () => boolean;
      registerDaemonForTalkPush?: (daemonUrl: string, token: string, bgEnabled: boolean) => boolean;
      showTalkNotification?: (payloadJson: string) => boolean;
      consumePendingTalkChannel?: () => string;
      getLastCrashLog?: () => string;
      clearLastCrashLog?: () => boolean;
    };
  }
}

export function openExternalBrowserUrl(url: string): boolean {
  if (!url) return false;
  if (typeof window !== "undefined" && window.SkillPassAndroid?.openExternalUrl) {
    try {
      if (window.SkillPassAndroid.openExternalUrl(url)) {
        return true;
      }
    } catch {
      // fall through
    }
  }
  try {
    const win = window.open(url, "_blank", "noopener,noreferrer");
    if (win) return true;
  } catch {
    // fall through
  }
  void api.shellOpenExternal(url).catch(() => {});
  return true;
}

export function openAuthBrowserUrl(url: string): boolean {
  if (!url) return false;
  if (typeof window !== "undefined" && window.SkillPassAndroid?.openAuthBrowser) {
    try {
      if (window.SkillPassAndroid.openAuthBrowser(url)) {
        return true;
      }
    } catch {
      // fall through
    }
  }
  return openExternalBrowserUrl(url);
}

export async function startSkillPassLogin(
  loginHint?: string,
  browserId?: string
): Promise<{
  start: SkillPassLoginStartResponse;
  status: SkillPassSessionStatusDto;
  opened: boolean;
}> {
  const start = await api.authStartLogin(loginHint, browserId);
  let opened = !start.browser_warning;
  if (
    browserId !== "copy_only" &&
    typeof window !== "undefined" &&
    (window.SkillPassAndroid || start.browser_warning)
  ) {
    opened = openAuthBrowserUrl(start.auth_url);
  }
  const status = await api.authStatus();
  return { start, status, opened };
}

export function requestAndroidStoragePermission(): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.requestStoragePermission) {
    try {
      return Boolean(window.SkillPassAndroid.requestStoragePermission());
    } catch {
      return false;
    }
  }
  return false;
}

export function syncAndroidTheme(isDark: boolean): void {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.setThemeMode) {
    try {
      window.SkillPassAndroid.setThemeMode(isDark);
    } catch {
      // ignore
    }
  }
}

let cachedDaemonStoreBuild = false;

export function setDaemonStoreBuildFlag(v: boolean): void {
  cachedDaemonStoreBuild = Boolean(v);
}

export function isStoreManagedBuild(): boolean {
  if (import.meta.env.VITE_STORE_BUILD === "1" || import.meta.env.VITE_STORE_BUILD === "true") {
    return true;
  }
  if (cachedDaemonStoreBuild) return true;
  return isMobileStoreBuild();
}

export function isMobileStoreBuild(): boolean {
  if (import.meta.env.VITE_STORE_MOBILE === "1") return true;
  if (typeof window === "undefined") return false;
  if (window.SkillPassAndroid) {
    if (typeof window.SkillPassAndroid.isPlayStoreInstall === "function") {
      try {
        return Boolean(window.SkillPassAndroid.isPlayStoreInstall());
      } catch {
        return false;
      }
    }
    return true;
  }
  if (Boolean(window.__TAURI_INTERNALS__) && typeof navigator !== "undefined") {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
  }
  return false;
}

export function consumeAndroidAuthCallback(): string | null {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.consumePendingAuthCallback) {
    try {
      const val = window.SkillPassAndroid.consumePendingAuthCallback();
      return val && val.trim().length > 0 ? val.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function consumeAndroidCopyPassPayload(): CopyPassInboxPayload | null {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.consumePendingCopyPass) {
    try {
      const raw = window.SkillPassAndroid.consumePendingCopyPass();
      if (!raw || !raw.trim()) return null;
      return JSON.parse(raw) as CopyPassInboxPayload;
    } catch {
      return null;
    }
  }
  return null;
}

export function getAndroidDeviceDiagnostics(): AndroidDeviceDiagnostics | null {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.getDeviceDiagnosticsJson) {
    try {
      const raw = window.SkillPassAndroid.getDeviceDiagnosticsJson();
      if (raw) {
        return JSON.parse(raw) as AndroidDeviceDiagnostics;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export interface AndroidNotificationStatus {
  supported: boolean;
  granted: boolean;
  bubbles_enabled: boolean;
  bg_service_active: boolean;
  sdk_int: number;
}

export function requestAndroidNotificationPermission(): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.requestNotificationPermission) {
    try {
      return Boolean(window.SkillPassAndroid.requestNotificationPermission());
    } catch {
      return false;
    }
  }
  return false;
}

export function getAndroidNotificationStatus(): AndroidNotificationStatus | null {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.getNotificationPermissionStatus) {
    try {
      const raw = window.SkillPassAndroid.getNotificationPermissionStatus();
      if (raw) {
        return JSON.parse(raw) as AndroidNotificationStatus;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function openAndroidBubbleSettings(): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.openBubbleSettings) {
    try {
      return Boolean(window.SkillPassAndroid.openBubbleSettings());
    } catch {
      return false;
    }
  }
  return false;
}

export function registerAndroidDaemonForTalkPush(
  daemonUrl: string,
  token: string,
  bgEnabled: boolean
): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.registerDaemonForTalkPush) {
    try {
      return Boolean(window.SkillPassAndroid.registerDaemonForTalkPush(daemonUrl, token, bgEnabled));
    } catch {
      return false;
    }
  }
  return false;
}

export function showAndroidTalkNotification(payload: {
  channelId: string;
  channelName: string;
  senderName: string;
  body: string;
  messageId?: string;
  bubbleEnabled?: boolean;
  soundEnabled?: boolean;
  isDirect?: boolean;
}): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.showTalkNotification) {
    try {
      return Boolean(window.SkillPassAndroid.showTalkNotification(JSON.stringify(payload)));
    } catch {
      return false;
    }
  }
  return false;
}

export function consumePendingAndroidTalkChannel(): string | null {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.consumePendingTalkChannel) {
    try {
      const val = window.SkillPassAndroid.consumePendingTalkChannel();
      return val && val.trim().length > 0 ? val.trim() : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function getAndroidCrashLog(): string {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.getLastCrashLog) {
    try {
      return window.SkillPassAndroid.getLastCrashLog() || "";
    } catch {
      return "";
    }
  }
  return "";
}

export function clearAndroidCrashLog(): boolean {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.clearLastCrashLog) {
    try {
      return Boolean(window.SkillPassAndroid.clearLastCrashLog());
    } catch {
      return false;
    }
  }
  return false;
}

export async function getAutostartEnabled(): Promise<boolean | null> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) {
    return null;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean | null>("get_autostart_enabled");
  } catch {
    return null;
  }
}

export async function setAutostartEnabled(enabled: boolean): Promise<boolean> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) {
    return enabled;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<boolean>("set_autostart_enabled", { enabled });
}

let cachedConn: DaemonConnection | null = null;

export async function getDaemonConnection(): Promise<DaemonConnection> {
  if (cachedConn) return cachedConn;

  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    const conn = await invoke<DaemonConnection>("get_daemon_connection");
    cachedConn = conn;
    return conn;
  }

  const params = new URLSearchParams(window.location.search);
  const queryToken = params.get("token");
  if (queryToken) {
    try {
      window.sessionStorage.setItem("fp2_token", queryToken);
    } catch {
      // ignore storage errors
    }
  }
  let storedToken = "";
  try {
    storedToken = window.sessionStorage.getItem("fp2_token") ?? "";
  } catch {
    // ignore storage errors
  }
  const token = queryToken ?? import.meta.env.VITE_FILEPASS_TOKEN ?? storedToken;
  const url =
    params.get("daemon") ??
    import.meta.env.VITE_FILEPASS_DAEMON ??
    window.location.origin;

  cachedConn = { url, token };
  return cachedConn;
}

let activeTransport: "fetch" | "tauri-ipc" = "fetch";
const recentClientErrors: ClientErrorEntry[] = [];

function recordClientError(endpoint: string, transport: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  recentClientErrors.push({
    time: new Date().toISOString(),
    endpoint,
    transport,
    error: msg,
  });
  if (recentClientErrors.length > 25) {
    recentClientErrors.shift();
  }
}

export function getClientDiagnosticsSnapshot(): ClientDiagnosticsSnapshot {
  return {
    transport: activeTransport,
    daemonUrl: cachedConn?.url ?? "(unresolved)",
    isTauri: typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__),
    origin: typeof window !== "undefined" ? window.location.origin : "",
    platform: typeof navigator !== "undefined" ? navigator.platform || "" : "",
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent || "" : "",
    viewport:
      typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "",
    androidDevice: getAndroidDeviceDiagnostics(),
    recentErrors: recentClientErrors.toReversed(),
  };
}

interface DaemonProxyResponse {
  status: number;
  body: string;
}

async function tauriProxyRequest(
  path: string,
  init?: RequestInit
): Promise<DaemonProxyResponse> {
  const { invoke } = await import("@tauri-apps/api/core");
  const method = (init?.method || "GET").toUpperCase();
  const body =
    typeof init?.body === "string"
      ? init.body
      : init?.body != null
        ? String(init.body)
        : null;
  return await invoke<DaemonProxyResponse>("daemon_api_proxy", {
    method,
    path,
    body,
  });
}

function parseProxyError(res: DaemonProxyResponse): string {
  try {
    const parsed = JSON.parse(res.body) as { error?: string };
    if (parsed?.error) return parsed.error;
  } catch {
    // ignore
  }
  return res.body || `HTTP ${res.status}`;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const hasTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);

  if (activeTransport === "tauri-ipc" && hasTauri) {
    try {
      const proxied = await tauriProxyRequest(path, init);
      if (proxied.status < 200 || proxied.status >= 300) {
        const msg = parseProxyError(proxied);
        recordClientError(path, "tauri-ipc", msg);
        const err = new Error(msg) as Error & { status?: number; payload?: unknown };
        err.status = proxied.status;
        try {
          err.payload = JSON.parse(proxied.body);
        } catch {
          // ignore non-json error body
        }
        throw err;
      }
      return JSON.parse(proxied.body) as T;
    } catch (e) {
      recordClientError(path, "tauri-ipc", e);
      throw e;
    }
  }

  const conn = await getDaemonConnection();
  try {
    const res = await fetch(`${conn.url}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        "X-FilePass-Token": conn.token,
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      let msg = res.statusText;
      let parsedBody: unknown;
      try {
        parsedBody = await res.json();
        if (
          parsedBody &&
          typeof parsedBody === "object" &&
          "error" in parsedBody &&
          typeof (parsedBody as { error?: unknown }).error === "string"
        ) {
          msg = (parsedBody as { error: string }).error;
        }
      } catch {
        // ignore non-json error body
      }
      recordClientError(path, "fetch", `${res.status}: ${msg}`);
      const err = new Error(msg) as Error & { status?: number; payload?: unknown };
      err.status = res.status;
      err.payload = parsedBody;
      throw err;
    }
    return (await res.json()) as T;
  } catch (err) {
    if (hasTauri && err instanceof TypeError) {
      recordClientError(path, "fetch->ipc-fallback", err);
      activeTransport = "tauri-ipc";
      const proxied = await tauriProxyRequest(path, init);
      if (proxied.status < 200 || proxied.status >= 300) {
        const msg = parseProxyError(proxied);
        recordClientError(path, "tauri-ipc", msg);
        const e = new Error(msg) as Error & { status?: number; payload?: unknown };
        e.status = proxied.status;
        try {
          e.payload = JSON.parse(proxied.body);
        } catch {
          // ignore non-json error body
        }
        throw e;
      }
      return JSON.parse(proxied.body) as T;
    }
    recordClientError(path, "fetch", err);
    throw err;
  }
}

export async function getRawFileUrl(uri: string): Promise<string> {
  const conn = await getDaemonConnection();
  return `${conn.url}/api/vfs/raw?uri=${encodeURIComponent(uri)}&token=${encodeURIComponent(conn.token)}`;
}

export function getBrowseThumbUrl(uri: string): string {
  if (!cachedConn) return "";
  return `${cachedConn.url}/api/browse/thumb?uri=${encodeURIComponent(uri)}&token=${encodeURIComponent(cachedConn.token)}`;
}

export async function getTalkAttachmentUrl(attId: string, forceDownload = false): Promise<string> {
  const conn = await getDaemonConnection();
  const dl = forceDownload ? "&download=1" : "";
  return `${conn.url}/api/talk/attachments/${encodeURIComponent(attId)}?token=${encodeURIComponent(conn.token)}${dl}`;
}

export async function saveTalkAttachment(
  attId: string,
  destDir?: string,
  filename?: string,
  overwrite?: boolean
): Promise<{
  ok: boolean;
  saved_path: string;
  local_uri: string;
  parent_uri?: string;
  filename?: string;
  sha256: string;
}> {
  const payload: Record<string, unknown> = {};
  if (destDir && destDir.trim() && destDir.trim() !== "default") {
    payload.dest_dir = destDir.trim();
  }
  if (filename && filename.trim()) {
    payload.filename = filename.trim();
  }
  if (typeof overwrite === "boolean") {
    payload.overwrite = overwrite;
  }
  return apiFetch<{
    ok: boolean;
    saved_path: string;
    local_uri: string;
    parent_uri?: string;
    filename?: string;
    sha256: string;
  }>(`/api/talk/attachments/${encodeURIComponent(attId)}/save`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchRawText(uri: string): Promise<string> {
  const path = `/api/vfs/raw?uri=${encodeURIComponent(uri)}`;
  const hasTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);

  if (activeTransport === "tauri-ipc" && hasTauri) {
    const proxied = await tauriProxyRequest(path);
    if (proxied.status < 200 || proxied.status >= 300) {
      const msg = parseProxyError(proxied);
      recordClientError(path, "tauri-ipc", msg);
      throw new Error(msg);
    }
    return proxied.body;
  }

  const conn = await getDaemonConnection();
  try {
    const res = await fetch(`${conn.url}${path}`, {
      headers: {
        "X-FilePass-Token": conn.token,
      },
    });
    if (!res.ok) {
      let msg = res.statusText;
      try {
        const body = await res.json();
        if (body?.error) msg = body.error;
      } catch {
        // ignore
      }
      recordClientError(path, "fetch", `${res.status}: ${msg}`);
      throw new Error(msg);
    }
    return await res.text();
  } catch (err) {
    if (hasTauri && err instanceof TypeError) {
      recordClientError(path, "fetch->ipc-fallback", err);
      activeTransport = "tauri-ipc";
      const proxied = await tauriProxyRequest(path);
      if (proxied.status < 200 || proxied.status >= 300) {
        const msg = parseProxyError(proxied);
        recordClientError(path, "tauri-ipc", msg);
        throw new Error(msg);
      }
      return proxied.body;
    }
    throw err;
  }
}

function syncAndroidExternalVolumes() {
  if (typeof window !== "undefined" && window.SkillPassAndroid?.refreshExternalVolumes) {
    try {
      window.SkillPassAndroid.refreshExternalVolumes();
    } catch {
      // ignore
    }
  }
}

export const api = {
  listVolumes: () => {
    syncAndroidExternalVolumes();
    return apiFetch<VolumeInfo[]>("/api/volumes");
  },
  listDir: (uri: string, showHidden = false) =>
    apiFetch<ListDirResponse>(
      `/api/vfs/list?uri=${encodeURIComponent(uri)}&show_hidden=${showHidden ? "true" : "false"}`
    ),
  dirSig: (uri: string, showHidden = false) =>
    apiFetch<{ uri: string; signature: string; count: number }>(
      `/api/vfs/dir-sig?uri=${encodeURIComponent(uri)}&show_hidden=${showHidden ? "true" : "false"}`
    ),
  preview: (uri: string) =>
    apiFetch<PreviewPayload>(`/api/vfs/preview?uri=${encodeURIComponent(uri)}`),
  writeText: (uri: string, content: string) =>
    apiFetch<{ ok: boolean; bytes: number }>("/api/vfs/write", {
      method: "POST",
      body: JSON.stringify({ uri, content }),
    }),
  mkdir: (parent_uri: string, name: string) =>
    apiFetch<{ ok: boolean; uri: string }>("/api/vfs/mkdir", {
      method: "POST",
      body: JSON.stringify({ parent_uri, name }),
    }),
  rename: (uri: string, new_name: string) =>
    apiFetch<{ ok: boolean; uri: string }>("/api/vfs/rename", {
      method: "POST",
      body: JSON.stringify({ uri, new_name }),
    }),
  deleteUris: (uris: string[], useTrash = true) =>
    apiFetch<{
      ok: boolean;
      deleted: number;
      used_os_trash?: boolean;
      recoverable_undo?: boolean;
    }>("/api/vfs/delete", {
      method: "POST",
      body: JSON.stringify({ uris, use_trash: useTrash }),
    }),
  getVfsUndo: () =>
    apiFetch<{ items: FileUndoEntryDto[] }>("/api/vfs/undo"),
  runVfsUndo: (id = "") =>
    apiFetch<{ ok: boolean; undone: FileUndoEntryDto; summary: string; remaining: number }>(
      "/api/vfs/undo",
      {
        method: "POST",
        body: JSON.stringify({ id }),
      }
    ),
  checkFileLockers: (uri: string) =>
    apiFetch<{ supported: boolean; path: string; lockers: FileLockerDto[] }>(
      "/api/vfs/lockers",
      {
        method: "POST",
        body: JSON.stringify({ uri }),
      }
    ),
  fastSearchFiles: (q: string, kind: "all" | "files" | "dirs" = "all", limit = 80) =>
    apiFetch<FastSearchResponseDto>(
      `/api/vfs/fast-search?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}&limit=${limit}`
    ),
  refreshFileIndex: () =>
    apiFetch<{ ok: boolean; indexed_count: number; indexed_at_ms: number }>(
      "/api/vfs/index/refresh",
      { method: "POST" }
    ),
  convertFileOffline: (source_uri: string, target_format: string, overwrite = false) =>
    apiFetch<FileConvertResultDto>("/api/vfs/convert", {
      method: "POST",
      body: JSON.stringify({ source_uri, target_format, overwrite }),
    }),
  getDriveTreemap: (path: string, max_items = 36) =>
    apiFetch<DriveTreemapResponseDto>("/api/drives/treemap", {
      method: "POST",
      body: JSON.stringify({ path, max_items }),
    }),
  getCleanPassDiskStatus: () =>
    apiFetch<CleanPassDiskStatusDto>("/api/cleanpass/disk-status"),
  getTransferCustody: () =>
    apiFetch<CustodyChainResponseDto>("/api/transfers/custody"),
  getMeshSecurity: () =>
    apiFetch<PeerSecurityStatusDto>("/api/mesh/security"),
  resetMeshRansomwareBreaker: (node_id?: string) =>
    apiFetch<{ ok: boolean; cleared: number }>("/api/mesh/security/reset-breaker", {
      method: "POST",
      body: JSON.stringify({ node_id }),
    }),
  scanCleanPass: (req: CleanPassScanReq = {}) =>
    apiFetch<CleanPassScanResponseDto>("/api/cleanpass/scan", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  executeCleanPass: (req: CleanPassExecuteReq) =>
    apiFetch<CleanPassExecuteRes>("/api/cleanpass/execute", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  getCleanPassHistory: () =>
    apiFetch<CleanPassHistoryEntryDto[]>("/api/cleanpass/history"),
  getCleanPassTrash: () =>
    apiFetch<CleanPassTrashStatusDto>("/api/cleanpass/trash"),
  emptyCleanPassTrash: (req: CleanPassTrashEmptyReq) =>
    apiFetch<CleanPassTrashEmptyRes>("/api/cleanpass/trash/empty", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  restoreCleanPassTrashItem: (path: string) =>
    apiFetch<CleanPassTrashRestoreRes>("/api/cleanpass/trash/restore", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  // RecordPass — CPU-First Dictation, Polish, Dictionary, Scratchpad, Meetings & MCP
  getRecordPassStatus: () =>
    apiFetch<RecordPassCpuStatusDto>("/api/recordpass/status"),
  saveRecordPassSettings: (req: RecordPassSettingsDto) =>
    apiFetch<RecordPassSettingsDto>("/api/recordpass/settings", {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  listRecordPassHistory: (q = "", limit = 100) =>
    apiFetch<RecordPassHistoryDto[]>(
      `/api/recordpass/history?q=${encodeURIComponent(q)}&limit=${limit}`
    ),
  createRecordPassHistory: (req: Partial<RecordPassHistoryDto> & { asr_text: string; apply_formatting?: boolean }) =>
    apiFetch<RecordPassHistoryDto>("/api/recordpass/history", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassHistory: (id: string, req: Record<string, unknown>) =>
    apiFetch<RecordPassHistoryDto>(`/api/recordpass/history/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteRecordPassHistory: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/history/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  purgeRecordPassHistory: (older_than_days?: number) =>
    apiFetch<{ removed: number }>("/api/recordpass/history/purge", {
      method: "POST",
      body: JSON.stringify({ older_than_days }),
    }),
  formatRecordPassPreview: (req: { raw_text: string; style_preset?: string; app_name?: string }) =>
    apiFetch<RecordPassFormatResultDto>("/api/recordpass/format", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  listRecordPassPolish: (limit = 60) =>
    apiFetch<RecordPassPolishDto[]>(`/api/recordpass/polish?limit=${limit}`),
  createRecordPassPolish: (req: {
    initial_text: string;
    app_name?: string;
    instruction?: string;
    prompt_name?: string;
    shortcut_key?: string;
    use_ollama?: boolean;
    ollama_model?: string;
  }) =>
    apiFetch<RecordPassPolishDto>("/api/recordpass/polish", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassPolish: (id: string, req: { undone?: boolean; feedback?: string; status?: string }) =>
    apiFetch<{ updated: boolean }>(`/api/recordpass/polish/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  listRecordPassDictionary: (q = "") =>
    apiFetch<RecordPassDictionaryDto[]>(`/api/recordpass/dictionary?q=${encodeURIComponent(q)}`),
  upsertRecordPassDictionary: (req: {
    phrase: string;
    replacement: string;
    team_dictionary_id?: string;
    is_snippet?: boolean;
    starred?: boolean;
    source?: string;
  }) =>
    apiFetch<RecordPassDictionaryDto>("/api/recordpass/dictionary", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassDictionary: (id: string, req: Partial<RecordPassDictionaryDto>) =>
    apiFetch<{ updated: boolean }>(`/api/recordpass/dictionary/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteRecordPassDictionary: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/dictionary/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listRecordPassNotes: (q = "") =>
    apiFetch<RecordPassNoteDto[]>(`/api/recordpass/notes?q=${encodeURIComponent(q)}`),
  createRecordPassNote: (req: { title: string; content: string; pinned?: boolean }) =>
    apiFetch<RecordPassNoteDto>("/api/recordpass/notes", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassNote: (id: string, req: Partial<RecordPassNoteDto> & { change_reason?: string }) =>
    apiFetch<RecordPassNoteDto>(`/api/recordpass/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteRecordPassNote: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/notes/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listRecordPassNoteVersions: (id: string) =>
    apiFetch<RecordPassNoteVersionDto[]>(`/api/recordpass/notes/${encodeURIComponent(id)}/versions`),
  restoreRecordPassNoteVersion: (id: string, versionId: string) =>
    apiFetch<RecordPassNoteDto>(
      `/api/recordpass/notes/${encodeURIComponent(id)}/restore/${encodeURIComponent(versionId)}`,
      { method: "POST" }
    ),
  exportRecordPassNoteToNotesPass: (id: string) =>
    apiFetch<{ id: string; title: string }>(
      `/api/recordpass/notes/${encodeURIComponent(id)}/to-notespass`,
      { method: "POST" }
    ),
  listRecordPassMeetings: (q = "") =>
    apiFetch<RecordPassMeetingDto[]>(`/api/recordpass/meetings?q=${encodeURIComponent(q)}`),
  createRecordPassMeeting: (req: {
    title: string;
    content?: string;
    live_transcript?: string;
    calendar_event_id?: string;
    source_mode?: string;
    duration_ms?: number;
  }) =>
    apiFetch<RecordPassMeetingDto>("/api/recordpass/meetings", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassMeeting: (id: string, req: Partial<RecordPassMeetingDto>) =>
    apiFetch<RecordPassMeetingDto>(`/api/recordpass/meetings/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteRecordPassMeeting: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/meetings/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listRecordPassMeetingVersions: (id: string) =>
    apiFetch<RecordPassMeetingVersionDto[]>(
      `/api/recordpass/meetings/${encodeURIComponent(id)}/versions`
    ),
  extractRecordPassMeetingSummary: (id: string) =>
    apiFetch<RecordPassMeetingDto>(
      `/api/recordpass/meetings/${encodeURIComponent(id)}/extract-summary`,
      { method: "POST" }
    ),
  listRecordPassLinks: () =>
    apiFetch<RecordPassLinkDto[]>("/api/recordpass/links"),
  upsertRecordPassLink: (req: { url: string; title?: string; pinned?: boolean }) =>
    apiFetch<RecordPassLinkDto>("/api/recordpass/links", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateRecordPassLink: (id: string, req: { title?: string; pinned?: boolean }) =>
    apiFetch<{ updated: boolean }>(`/api/recordpass/links/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteRecordPassLink: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/links/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listRecordPassCalendar: () =>
    apiFetch<RecordPassCalendarEventDto[]>("/api/recordpass/calendar"),
  createRecordPassCalendarEvent: (req: Partial<RecordPassCalendarEventDto> & { title: string }) =>
    apiFetch<RecordPassCalendarEventDto>("/api/recordpass/calendar", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  importRecordPassIcs: (ics_text: string) =>
    apiFetch<{ imported: number; events: RecordPassCalendarEventDto[] }>(
      "/api/recordpass/calendar/import-ics",
      { method: "POST", body: JSON.stringify({ ics_text }) }
    ),
  deleteRecordPassCalendarEvent: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/recordpass/calendar/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  exportRecordPassAll: () =>
    apiFetch<Record<string, unknown>>("/api/recordpass/export"),
  transcribeRecordPassNative: (req: {
    wav_base64: string;
    language: string;
    model_file: string;
    context_hint?: string;
  }) =>
    apiFetch<NativeTranscribeResultDto>("/api/recordpass/transcribe-native", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  transcribeRecordPassCloud: (req: {
    wav_base64: string;
    language: string;
    provider?: string;
    model?: string;
    context_hint?: string;
  }) =>
    apiFetch<NativeTranscribeResultDto>("/api/recordpass/transcribe-cloud", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  downloadRecordPassNativeModel: (req: { model_file: string; allow_hf_fallback?: boolean }) =>
    apiFetch<{ ok: boolean; status: string; model_file: string }>(
      "/api/recordpass/native-model/download",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  getRecordPassNativeModelProgress: () =>
    apiFetch<{ downloads: NativeModelDownloadProgressDto[] }>(
      "/api/recordpass/native-model/progress"
    ),
  installRecordPassNativeEngine: () =>
    apiFetch<{ ok: boolean; started: boolean; detail: string; cli_path: string }>(
      "/api/recordpass/native-engine/install",
      { method: "POST" }
    ),
  getSyncCoordinatorStatus: () =>
    apiFetch<SyncCoordinatorStatusDto>("/api/sync/coordinator/status"),
  runSyncCoordinator: () =>
    apiFetch<SyncCoordinatorStatusDto>("/api/sync/coordinator/run", {
      method: "POST",
    }),
  listSyncTrash: (entityType?: string) =>
    apiFetch<{ items: SyncTombstoneDto[] }>(
      entityType
        ? `/api/sync/entity-trash?entity_type=${encodeURIComponent(entityType)}`
        : "/api/sync/entity-trash"
    ),
  restoreSyncTrashItem: (entity_type: string, entity_id: string) =>
    apiFetch<{ ok: boolean }>("/api/sync/entity-trash/restore", {
      method: "POST",
      body: JSON.stringify({ entity_type, entity_id }),
    }),
  purgeSyncTrashItem: (entity_type: string, entity_id: string) =>
    apiFetch<{ ok: boolean }>("/api/sync/entity-trash/purge", {
      method: "POST",
      body: JSON.stringify({ entity_type, entity_id }),
    }),
  emptySyncTrash: (entity_type?: string) =>
    apiFetch<{ ok: boolean; purged: number }>("/api/sync/entity-trash/empty", {
      method: "POST",
      body: JSON.stringify({ entity_type: entity_type || "" }),
    }),
  listLivePassRooms: () =>
    apiFetch<{ items: LivePassRoomDto[] }>("/api/livepass/rooms"),
  createLivePassRoom: (payload: {
    slug?: string;
    title: string;
    mode?: "meeting" | "webinar";
    host_name?: string;
    linked_talk_channel_id?: string;
    linked_project_id?: string;
    transport_mode?: "hybrid" | "sfu" | "p2p";
    sfu_url?: string;
    e2ee_enabled?: boolean;
    lobby_enabled?: boolean;
    scheduled_at_ms?: number;
  }) =>
    apiFetch<LivePassRoomDto>("/api/livepass/rooms", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateLivePassRoom: (
    id: string,
    payload: Partial<{
      title: string;
      mode: "meeting" | "webinar";
      host_name: string;
      linked_talk_channel_id: string;
      linked_project_id: string;
      transport_mode: "hybrid" | "sfu" | "p2p";
      sfu_url: string;
      e2ee_enabled: boolean;
      lobby_enabled: boolean;
      scheduled_at_ms: number;
      status: "scheduled" | "lobby" | "live" | "ended" | "archived";
    }>
  ) =>
    apiFetch<LivePassRoomDto>(`/api/livepass/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteLivePassRoom: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/livepass/rooms/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  createLivePassInviteToken: (id: string) =>
    apiFetch<{ guest_url: string; token_preview: string; expires_at_ms: number }>(
      `/api/livepass/rooms/${encodeURIComponent(id)}/invite-token`,
      { method: "POST" }
    ),
  revealPath: (uri: string) =>
    apiFetch<{ ok: boolean }>("/api/vfs/reveal", {
      method: "POST",
      body: JSON.stringify({ uri }),
    }),
  packZip: (sources: string[], dest_zip_uri: string) =>
    apiFetch<{ ok: boolean; packed_files: number }>("/api/archive/pack", {
      method: "POST",
      body: JSON.stringify({ sources, dest_zip_uri }),
    }),
  unpackArchive: (archive_uri: string, dest_dir_uri: string) =>
    apiFetch<{ ok: boolean; unpacked_files: number }>("/api/archive/unpack", {
      method: "POST",
      body: JSON.stringify({ archive_uri, dest_dir_uri }),
    }),
  listTransfers: () => apiFetch<TransferJob[]>("/api/transfers"),
  preflightTransfer: (payload: {
    sources: string[];
    dest_dir: string;
    skip_hidden_system?: boolean;
    exclude_patterns?: string[];
  }) =>
    apiFetch<TransferPreflightResponse>("/api/transfers/preflight", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  createTransfer: (payload: {
    sources: string[];
    dest_dir: string;
    mode: TransferMode;
    verify_after_copy: boolean;
    conflict_policy: ConflictPolicy;
    target_name?: string;
    options?: Partial<TransferOptions>;
  }) =>
    apiFetch<TransferJob>("/api/transfers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  pauseTransfer: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/transfers/${id}/pause`, { method: "POST" }),
  resumeTransfer: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/transfers/${id}/resume`, { method: "POST" }),
  startTransferNow: (id: string) =>
    apiFetch<TransferJob>(`/api/transfers/${id}/start-now`, { method: "POST" }),
  continueTransfer: (id: string, payload?: ContinueTransferRequest) =>
    apiFetch<TransferJob>(`/api/transfers/${id}/continue`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),
  cancelTransfer: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/transfers/${id}/cancel`, { method: "POST" }),
  restartTransfer: (id: string) =>
    apiFetch<TransferJob>(`/api/transfers/${encodeURIComponent(id)}/restart`, {
      method: "POST",
    }),
  deleteTransfer: (id: string) =>
    apiFetch<{ ok: boolean; audit_entry: TransferAuditEntry }>(
      `/api/transfers/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  retryFailed: (id: string) =>
    apiFetch<TransferJob>(`/api/transfers/${id}/retry-failed`, { method: "POST" }),
  transferItems: (
    id: string,
    params?: { status?: string; q?: string; offset?: number; limit?: number }
  ) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    if (params?.offset != null) qs.set("offset", String(params.offset));
    if (params?.limit != null) qs.set("limit", String(params.limit));
    return apiFetch<TransferJobItemsPage>(`/api/transfers/${id}/items?${qs.toString()}`);
  },
  transferErrorsCsvUrl: async (id: string) => {
    const conn = await getDaemonConnection();
    return `${conn.url}/api/transfers/${id}/items?format=csv&token=${encodeURIComponent(conn.token)}`;
  },
  backupTransferToCloud: (id: string) =>
    apiFetch<{
      ok: boolean;
      synced_to_cloud: boolean;
      snapshot: TransferJobCloudSnapshot;
      note?: string | null;
    }>(`/api/transfers/${id}/cloud-backup`, { method: "POST" }),
  listCloudTransferBackups: () =>
    apiFetch<TransferJobCloudSnapshot[]>("/api/transfers/cloud-backups"),
  restoreCloudTransferBackup: (id: string) =>
    apiFetch<TransferJob>(`/api/transfers/cloud-backups/${encodeURIComponent(id)}/restore`, {
      method: "POST",
    }),
  deleteCloudTransferBackup: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/transfers/cloud-backups/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listMergedTransferAudit: (limit = 250) =>
    apiFetch<MergedTransferAuditResponse>(`/api/transfers/audit/cloud?limit=${limit}`),
  syncTransferAuditToCloud: () =>
    apiFetch<TransferAuditCloudSyncResult>("/api/transfers/audit/cloud-sync", {
      method: "POST",
    }),
  planCopyPass: (payload: {
    sources: string[];
    dest_dir: string;
    expand_single_dir?: boolean;
    skip_hidden_system?: boolean;
    exclude_patterns?: string[];
  }) =>
    apiFetch<CopyPassPlanResponse>("/api/copypass/plan", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listCopyPassPresets: () => apiFetch<CopyPassPreset[]>("/api/copypass/presets"),
  saveCopyPassPreset: (preset: CopyPassPreset) =>
    apiFetch<CopyPassPreset>("/api/copypass/presets", {
      method: "POST",
      body: JSON.stringify(preset),
    }),
  deleteCopyPassPreset: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/copypass/presets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  consumeCopyPassInbox: (peek = false) =>
    apiFetch<{ payload?: CopyPassInboxPayload | null }>(
      `/api/copypass/inbox${peek ? "?peek=1" : ""}`
    ),
  pushCopyPassInbox: (payload: Partial<CopyPassInboxPayload>) =>
    apiFetch<{ ok: boolean; payload: CopyPassInboxPayload }>("/api/copypass/inbox", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  consumePassInbox: (appId: string, peek = false) =>
    apiFetch<{ payload?: PassIntentPayload | null }>(
      `/api/pass/inbox/${encodeURIComponent(appId)}${peek ? "?peek=1" : ""}`
    ),
  pushPassInbox: (appId: string, payload: Partial<PassIntentPayload>) =>
    apiFetch<{ ok: boolean; payload: PassIntentPayload }>(
      `/api/pass/inbox/${encodeURIComponent(appId)}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  getCopyPassOsIntegration: () =>
    apiFetch<CopyPassOsIntegrationStatus>("/api/copypass/os-integration"),
  installCopyPassOsIntegration: () =>
    apiFetch<{ ok: boolean; installed: boolean; detail: string }>(
      "/api/copypass/os-integration/install",
      { method: "POST" }
    ),
  diagnostics: () => apiFetch<DiagnosticsPayload>("/api/diagnostics"),
  diagnosticsCrashLog: () =>
    apiFetch<{ has_log: boolean; log: string }>("/api/diagnostics/crash-log"),
  clearDiagnosticsCrashLog: () =>
    apiFetch<{ ok: boolean }>("/api/diagnostics/crash-log", { method: "DELETE" }),
  listLocales: () => apiFetch<CustomLocale[]>("/api/i18n/locales"),
  upsertLocale: (code: string, payload: { name: string; strings: Record<string, string> }) =>
    apiFetch<CustomLocale>(`/api/i18n/locales/${encodeURIComponent(code)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteLocale: (code: string) =>
    apiFetch<{ ok: boolean }>(`/api/i18n/locales/${encodeURIComponent(code)}`, {
      method: "DELETE",
    }),
  listWorkspaces: () => apiFetch<WorkspaceDto[]>("/api/workspaces"),
  upsertWorkspace: (
    id: string,
    payload: Omit<WorkspaceDto, "id" | "updated_at_ms">
  ) =>
    apiFetch<WorkspaceDto>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteWorkspace: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  exportWorkspaceMarketplace: (id: string) =>
    apiFetch<Record<string, unknown>>(`/api/workspaces/${encodeURIComponent(id)}/export-marketplace`, {
      method: "POST",
    }),
  updatesStatus: () => apiFetch<UpdateStatusDto>("/api/updates/status"),
  getUpdateProgress: () => apiFetch<UpdateProgressDto>("/api/updates/progress"),
  checkUpdates: () =>
    apiFetch<UpdateStatusDto>("/api/updates/check", { method: "POST" }),
  updatesInstall: (payload: {
    download_url: string;
    asset_name?: string;
    tag?: string;
    silent?: boolean;
    stage_only?: boolean;
  }) =>
    apiFetch<InstallUpdateResultDto>("/api/updates/install", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  applyStagedUpdate: () =>
    apiFetch<InstallUpdateResultDto>("/api/updates/apply-staged", {
      method: "POST",
    }),
  getUpdatePrefs: () => apiFetch<UpdatePrefsDto>("/api/updates/prefs"),
  saveUpdatePrefs: (prefs: UpdatePrefsDto) =>
    apiFetch<UpdatePrefsDto>("/api/updates/prefs", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),
  listLocalRollbacks: () => apiFetch<LocalRollbackVersionDto[]>("/api/updates/rollbacks"),
  backupCurrentVersion: () =>
    apiFetch<LocalRollbackVersionDto>("/api/updates/backup-current", { method: "POST" }),
  rollbackToLocalVersion: (version: string) =>
    apiFetch<InstallUpdateResultDto>("/api/updates/rollback", {
      method: "POST",
      body: JSON.stringify({ version }),
    }),
  deleteLocalRollback: (version: string) =>
    apiFetch<{ ok: boolean }>(`/api/updates/rollbacks/${encodeURIComponent(version)}`, {
      method: "DELETE",
    }),
  cleanupUpdateCache: () =>
    apiFetch<import("../types/api").CleanupUpdateCacheRes>("/api/updates/cleanup-cache", {
      method: "POST",
    }),
  appsManifest: () => apiFetch<SkillPassAppManifest[]>("/api/apps/manifest"),
  vaultStatus: () => apiFetch<VaultStatusDto>("/api/vault/status"),
  getCloudSyncKeyStatus: () =>
    apiFetch<import("../types/api").CloudSyncKeyStatusDto>("/api/vault/cloud-sync-key"),
  setCloudSyncPassphrase: (passphrase: string) =>
    apiFetch<import("../types/api").CloudSyncKeyStatusDto>("/api/vault/cloud-sync-key", {
      method: "POST",
      body: JSON.stringify({ passphrase }),
    }),
  vaultPqIdentity: () => apiFetch<HybridPqPublicKeyDto>("/api/vault/pq-identity"),
  vaultSetAutoLock: (minutes: number) =>
    apiFetch<{ ok: boolean; auto_lock_minutes: number }>("/api/vault/auto-lock", {
      method: "PUT",
      body: JSON.stringify({ minutes }),
    }),
  vaultInit: (password: string) =>
    apiFetch<{ ok: boolean; recovery_phrase: string }>("/api/vault/init", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  vaultUnlock: (payload: { password?: string; recovery_phrase?: string }) =>
    apiFetch<{ ok: boolean }>("/api/vault/unlock", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  vaultLock: () =>
    apiFetch<{ ok: boolean }>("/api/vault/lock", { method: "POST" }),
  vaultListSecrets: () => apiFetch<SecretMetaDto[]>("/api/vault/secrets"),
  vaultPutSecret: (payload: { name: string; kind: string; value: string }) =>
    apiFetch<SecretMetaDto>("/api/vault/secrets", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  vaultRevealSecret: (id: string, password?: string) =>
    apiFetch<{ id: string; plaintext: string }>(
      `/api/vault/secrets/${encodeURIComponent(id)}/reveal`,
      {
        method: "POST",
        body: JSON.stringify(password ? { password } : {}),
      }
    ),
  vaultDeleteSecret: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/vault/secrets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  vaultListContainers: () => apiFetch<VaultContainerMetaDto[]>("/api/vault/containers"),
  vaultSealContainer: (payload: {
    source_path: string;
    label?: string;
    remove_source?: boolean;
  }) =>
    apiFetch<VaultContainerMetaDto>("/api/vault/containers/seal", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  vaultOpenContainer: (id: string, dest_path: string) =>
    apiFetch<VaultContainerOpenDto>(
      `/api/vault/containers/${encodeURIComponent(id)}/open`,
      {
        method: "POST",
        body: JSON.stringify({ dest_path }),
      }
    ),
  vaultDeleteContainer: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/vault/containers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getVaultAuditChainFiltered: (params?: { limit?: number; action?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.action) qs.set("action", params.action);
    if (params?.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiFetch<VaultAuditChainResponseDto>(`/api/vault/audit-chain${suffix}`);
  },
  exportVaultAuditChainCsv: async (params?: {
    limit?: number;
    action?: string;
    q?: string;
  }): Promise<string> => {
    const qs = new URLSearchParams();
    qs.set("format", "csv");
    qs.set("limit", String(params?.limit || 500));
    if (params?.action) qs.set("action", params.action);
    if (params?.q) qs.set("q", params.q);
    const path = `/api/vault/audit-chain?${qs.toString()}`;
    const hasTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
    if (activeTransport === "tauri-ipc" && hasTauri) {
      const proxied = await tauriProxyRequest(path, { method: "GET" });
      if (proxied.status < 200 || proxied.status >= 300) {
        throw new Error(parseProxyError(proxied));
      }
      return proxied.body;
    }
    const conn = await getDaemonConnection();
    const res = await fetch(`${conn.url}${path}`, {
      headers: { "X-FilePass-Token": conn.token },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  },
  vaultGetSkillPass: () => apiFetch<SkillPassAuthConfig>("/api/vault/skillpass"),
  vaultSetSkillPass: (cfg: SkillPassAuthConfig) =>
    apiFetch<SkillPassAuthConfig>("/api/vault/skillpass", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  authStatus: () => apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/status"),
  authUpdateConfig: (cfg: SkillPassAuthConfig) =>
    apiFetch<SkillPassAuthConfig>("/api/auth/skillpass/config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  authListBrowsers: () =>
    apiFetch<DetectedBrowserDto[]>("/api/auth/skillpass/browsers"),
  authOpenPendingInBrowser: (browserId?: string) =>
    apiFetch<{ ok: boolean; url: string }>("/api/auth/skillpass/open-browser", {
      method: "POST",
      body: JSON.stringify({ browser_id: browserId || null }),
    }),
  authStartLogin: (loginHint?: string, browserId?: string) =>
    apiFetch<SkillPassLoginStartResponse>("/api/auth/skillpass/login", {
      method: "POST",
      body: JSON.stringify({
        login_hint: loginHint || null,
        browser_id: browserId || null,
      }),
    }),
  authCancelLogin: () =>
    apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/login/cancel", {
      method: "POST",
    }),
  authCompleteCallback: (callback_url: string) =>
    apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/complete-callback", {
      method: "POST",
      body: JSON.stringify({ callback_url }),
    }),
  authRefresh: (force = false) =>
    apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/refresh", {
      method: "POST",
      body: JSON.stringify({ force }),
    }),
  authUserinfo: () =>
    apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/userinfo", {
      method: "POST",
    }),
  authLogout: (payload: { revoke?: boolean; browser_logout?: boolean; sub?: string } = {}) =>
    apiFetch<SkillPassSessionStatusDto>("/api/auth/skillpass/logout", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  profileGet: () => apiFetch<SpaceProfileConfig>("/api/profile/config"),
  profileSave: (cfg: SpaceProfileConfig) =>
    apiFetch<SpaceProfileConfig>("/api/profile/config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  profileExport: () =>
    apiFetch<SpaceProfileConfig>("/api/profile/export", { method: "POST" }),
  profileImport: (profile: SpaceProfileConfig, apply_mask?: ProfileSyncMask) =>
    apiFetch<SpaceProfileConfig>("/api/profile/import", {
      method: "POST",
      body: JSON.stringify({ profile, apply_mask }),
    }),
  profileCloudPush: (opts?: { force?: boolean; reason?: string }) =>
    apiFetch<SpaceProfileConfig>("/api/profile/cloud/push", {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),
  profileCloudPull: () =>
    apiFetch<SpaceProfileConfig>("/api/profile/cloud/pull", { method: "POST" }),
  profileCloudPullIfChanged: () =>
    apiFetch<{ changed: boolean; profile: SpaceProfileConfig }>(
      "/api/profile/cloud/pull?if_changed=true&wrap=true",
      { method: "POST" }
    ),
  meshMachines: (refresh = false) =>
    apiFetch<MeshMachinePickerDto[]>(
      refresh ? "/api/mesh/machines?refresh=true" : "/api/mesh/machines"
    ),
  profileHistoryList: () => apiFetch<ProfileHistoryEntryDto[]>("/api/profile/history"),
  profileHistorySnapshot: (label?: string) =>
    apiFetch<ProfileHistoryEntryDto>("/api/profile/history/snapshot", {
      method: "POST",
      body: JSON.stringify({ label }),
    }),
  profileHistoryRestore: (id: string) =>
    apiFetch<SpaceProfileConfig>(`/api/profile/history/${encodeURIComponent(id)}/restore`, {
      method: "POST",
    }),
  profileHistoryDelete: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/profile/history/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listProfiles: () => apiFetch<ProfileRegistryDto>("/api/profiles"),
  switchProfile: (sub: string | null) =>
    apiFetch<SwitchProfileResponse>("/api/profiles/switch", {
      method: "POST",
      body: JSON.stringify({ sub }),
    }),
  removeProfile: (sub: string) =>
    apiFetch<ProfileRegistryDto>("/api/profiles/remove", {
      method: "POST",
      body: JSON.stringify({ sub }),
    }),
  shellStatus: () => apiFetch<import("../types/api").ShellStatusDto>("/api/shell/status"),
  shellCompanionApps: () => apiFetch<import("../types/api").CompanionAppDto[]>("/api/shell/companion-apps"),
  shellLaunchCompanion: (payload: { slug: string; workspace_id?: string; handoff?: Record<string, unknown> }) =>
    apiFetch<{ ok: boolean; slug: string; name: string; bundle_path: string }>("/api/shell/companion-apps/launch", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  shellAudit: () => apiFetch<import("../types/api").ShellAuditEntryDto[]>("/api/shell/audit"),
  shellFleetDevices: () => apiFetch<import("../types/api").FleetDeviceDto[]>("/api/shell/fleet-devices"),
  shellFleetAction: (payload: { device_id: string; endpoint_id?: string; action: "sync_now" | "remote_update" }) =>
    apiFetch<{ ok: boolean; queued: boolean; action: string; device_id: string; message_hu?: string; message_en?: string }>("/api/shell/fleet-devices/action", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  shellImportAsset: (payload: {
    source_domain: string;
    kind: "skill" | "agent" | "mcp";
    name: string;
    description?: string;
    content_md?: string;
    system_prompt?: string;
    mcp_command_or_url?: string;
  }) =>
    apiFetch<import("../types/api").ImportedEcosystemAssetDto>("/api/shell/import-asset", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  shellImportedAssets: () =>
    apiFetch<import("../types/api").ImportedEcosystemAssetDto[]>("/api/shell/imported-assets"),
  shellOpenExternal: (url: string) =>
    apiFetch<{ ok: boolean }>("/api/shell/open-external", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  catalogVolumes: () => apiFetch<CatalogVolumeDto[]>("/api/catalog/volumes"),
  catalogScan: (payload: { uri: string; label?: string; is_cloud?: boolean }) =>
    apiFetch<ScanSummaryDto>("/api/catalog/scan", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  catalogSearch: (q: string, limit = 100) =>
    apiFetch<CatalogSearchHit[]>(
      `/api/catalog/search?q=${encodeURIComponent(q)}&limit=${limit}`
    ),
  syncDashboard: () => apiFetch<SyncDashboardDto>("/api/sync/dashboard"),
  syncNow: () => apiFetch<{ ok: boolean }>("/api/sync/now", { method: "POST" }),
  syncTogglePause: () =>
    apiFetch<{ ok: boolean }>("/api/sync/toggle-pause", { method: "POST" }),
  syncSetKey: (req: { key?: string; generate?: boolean }) =>
    apiFetch<{ ok: boolean; key: string; changed: boolean }>("/api/sync/key", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  syncUpdateSettings: (req: {
    sync_dir?: string;
    device_name?: string;
    sync_interval_secs?: number;
  }) =>
    apiFetch<SyncDashboardDto>("/api/sync/settings", {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  syncSetPermission: (req: {
    folder: string;
    mode: string;
    allowed_peers: string[];
    read_only_peers: string[];
  }) =>
    apiFetch<{ ok: boolean }>("/api/sync/permissions", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  syncCreateFolder: (req: {
    name: string;
    mode: string;
    allowed_peers: string[];
  }) =>
    apiFetch<{ ok: boolean }>("/api/sync/folders/create", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  syncRenameFolder: (old_name: string, new_name: string) =>
    apiFetch<{ ok: boolean }>("/api/sync/folders/rename", {
      method: "POST",
      body: JSON.stringify({ old_name, new_name }),
    }),
  syncRestoreTrash: (stamp: string, rel_path: string) =>
    apiFetch<{ ok: boolean }>("/api/sync/trash/restore", {
      method: "POST",
      body: JSON.stringify({ stamp, rel_path }),
    }),
  syncReload: () =>
    apiFetch<SyncDashboardDto>("/api/sync/reload", { method: "POST" }),
  opsRenamePreview: (req: MultiRenameRequest) =>
    apiFetch<MultiRenamePreview>("/api/ops/rename/preview", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsRenameApply: (req: MultiRenameRequest) =>
    apiFetch<RenameSnapshot>("/api/ops/rename/apply", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsRenameSnapshots: () =>
    apiFetch<RenameSnapshot[]>("/api/ops/rename/snapshots"),
  opsRenameUndo: (id: string) =>
    apiFetch<{ ok: boolean; reverted: number }>(
      `/api/ops/rename/undo/${encodeURIComponent(id)}`,
      { method: "POST" }
    ),
  opsCompareDirs: (req: {
    left_uri: string;
    right_uri: string;
    mode: CompareMode;
    recursive: boolean;
    show_hidden: boolean;
    pattern?: string;
    ignore_date?: boolean;
    selected_rel_paths?: string[];
  }) =>
    apiFetch<DirCompareResponse>("/api/ops/compare/dirs", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsSyncExecute: (req: {
    left_uri: string;
    right_uri: string;
    verify_after_copy: boolean;
    actions: SyncActionItem[];
  }) =>
    apiFetch<SyncExecuteResponse>("/api/ops/sync/execute", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  transferAuditLog: (limit = 100) =>
    apiFetch<{ entries: TransferAuditEntry[] }>(`/api/transfers/audit?limit=${limit}`),
  transferAuditCsvUrl: async (limit = 250) => {
    const conn = await getDaemonConnection();
    return `${conn.url}/api/transfers/audit?limit=${limit}&format=csv&token=${encodeURIComponent(conn.token)}`;
  },
  drivesList: () => {
    syncAndroidExternalVolumes();
    return apiFetch<DriveSummaryDto[]>("/api/drives");
  },
  drivesScan: (req: {
    drive_id?: string;
    mount_path?: string;
    label?: string;
    force_rehash?: boolean;
    write_marker?: boolean;
  }) =>
    apiFetch<DriveScanResultDto>("/api/drives/scan", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  drivesScans: () => apiFetch<DriveScanProgressDto[]>("/api/drives/scans"),
  driveDetails: (id: string) =>
    apiFetch<DriveDetailDto>(`/api/drives/${encodeURIComponent(id)}`),
  driveUpdateSharing: (id: string, share_policy: DriveSharePolicy) =>
    apiFetch<DriveSharePolicy>(`/api/drives/${encodeURIComponent(id)}/sharing`, {
      method: "PUT",
      body: JSON.stringify({ share_policy }),
    }),
  driveUpdateMetadata: (
    id: string,
    req: Partial<{
      custom_name: string;
      color: string;
      description: string;
      physical_location: string;
      group_name: string;
      owner_contact_id: string;
      owner_name: string;
    }>
  ) =>
    apiFetch<DriveSummaryDto>(`/api/drives/${encodeURIComponent(id)}/metadata`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  driveFiles: (id: string, q?: string, limit = 400) =>
    apiFetch<DriveFileEntryDto[]>(
      `/api/drives/${encodeURIComponent(id)}/files?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ""}`
    ),
  driveSetFileRule: (id: string, rel_path: string, mode: string) =>
    apiFetch<DriveSharePolicy>(`/api/drives/${encodeURIComponent(id)}/file-rule`, {
      method: "PUT",
      body: JSON.stringify({ rel_path, mode }),
    }),
  driveCloudSync: (id: string) =>
    apiFetch<DriveCloudSyncResultDto>(`/api/drives/${encodeURIComponent(id)}/cloud-sync`, {
      method: "POST",
    }),
  driveCloudFiles: (id: string) =>
    apiFetch<DriveCloudFilesResponseDto>(`/api/drives/${encodeURIComponent(id)}/cloud-files`),
  driveCloudRestore: (
    id: string,
    body: { rel_path?: string; target_dir?: string; overwrite?: boolean }
  ) =>
    apiFetch<DriveCloudRestoreResultDto>(`/api/drives/${encodeURIComponent(id)}/cloud-restore`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  cloudInventoryStatus: () =>
    apiFetch<CloudInventoryStatusDto>("/api/cloud/inventory/status"),
  cloudInventoryExport: (only_opted_in = true) =>
    apiFetch<CloudInventoryStatusDto>("/api/cloud/inventory/export", {
      method: "POST",
      body: JSON.stringify({ only_opted_in }),
    }),
  gitStatus: (uri: string) =>
    apiFetch<GitStatusDto>(`/api/git/status?uri=${encodeURIComponent(uri)}`),
  gitDiff: (uri: string) =>
    apiFetch<{ diff: string }>(`/api/git/diff?uri=${encodeURIComponent(uri)}`),
  gitInit: (uri: string) =>
    apiFetch<GitStatusDto>("/api/git/init", {
      method: "POST",
      body: JSON.stringify({ uri }),
    }),
  gitCommit: (req: { uri: string; message: string; stage_all?: boolean }) =>
    apiFetch<GitStatusDto>("/api/git/commit", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsCompareFiles: (req: {
    left_uri: string;
    right_uri: string;
    force_hex?: boolean;
  }) =>
    apiFetch<FileDiffResponse>("/api/ops/compare/files", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsCompareDuplicates: (req: {
    root_uri: string;
    min_size?: number;
    show_hidden?: boolean;
  }) =>
    apiFetch<DuplicateScanResponse>("/api/ops/compare/duplicates", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  opsInspect: (uri: string, hash = true) =>
    apiFetch<FileInspectResponse>(
      `/api/ops/inspect?uri=${encodeURIComponent(uri)}&hash=${hash ? "true" : "false"}`
    ),
  // EditPass Git History & Security Scan
  gitLog: (uri: string) =>
    apiFetch<GitCommitDto[]>(`/api/git/log?uri=${encodeURIComponent(uri)}`),
  gitShow: (uri: string, commit: string) =>
    apiFetch<{ content: string }>(
      `/api/git/show?uri=${encodeURIComponent(uri)}&commit=${encodeURIComponent(commit)}`
    ),
  gitRestore: (uri: string, commit: string) =>
    apiFetch<{ ok: boolean; bytes: number }>("/api/git/restore", {
      method: "POST",
      body: JSON.stringify({ uri, commit }),
    }),
  securityScan: (uri: string) =>
    apiFetch<SecurityScanDto>(`/api/security/scan?uri=${encodeURIComponent(uri)}`),
  // ProjectPass
  listProjects: () => apiFetch<ProjectDto[]>("/api/projects"),
  createProject: (req: {
    name: string;
    description?: string;
    status?: string;
    color?: string;
    tags?: string[];
    owner_email?: string;
    client_name?: string;
    owner_name?: string;
    start_date?: string;
    due_date?: string;
    budget?: string;
    priority?: string;
    repository_url?: string;
    members?: string[];
    parent_id?: string;
    department?: string;
    boards?: KanbanBoardDto[];
  }) =>
    apiFetch<ProjectDto>("/api/projects", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateProject: (
    id: string,
    req: Partial<{
      name: string;
      description: string;
      status: string;
      color: string;
      tags: string[];
      owner_email: string;
      client_name: string;
      owner_name: string;
      start_date: string;
      due_date: string;
      budget: string;
      priority: string;
      repository_url: string;
      members: string[];
      parent_id: string;
      department: string;
      boards: KanbanBoardDto[];
    }>
  ) =>
    apiFetch<ProjectDto>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteProject: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  addProjectFolder: (
    projectId: string,
    req: {
      label: string;
      uri: string;
      kind?: string;
      drive_id?: string;
      machine_name?: string;
    }
  ) =>
    apiFetch<ProjectFolderDto>(`/api/projects/${encodeURIComponent(projectId)}/folders`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteProjectFolder: (projectId: string, folderId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}`,
      { method: "DELETE" }
    ),
  createProjectTask: (
    projectId: string,
    req: {
      title: string;
      board_id?: string;
      parent_task_id?: string;
      description?: string;
      status?: string;
      priority?: string;
      assignee?: string;
      assignee_kind?: string;
      executor_agent_id?: string;
      fallback_agent_id?: string;
      active_session_id?: string;
      worktree_branch?: string;
      accountable_human_id?: string;
      reviewer_human_id?: string;
      reporter_human_id?: string;
      due_date?: string;
      folder_uri?: string;
      checklist?: TaskChecklistItemDto[];
      attachments?: TaskAttachmentDto[];
      source_ref?: string;
    }
  ) =>
    apiFetch<ProjectTaskDto>(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateProjectTask: (
    projectId: string,
    taskId: string,
    req: Partial<{
      title: string;
      board_id: string;
      parent_task_id: string;
      description: string;
      status: string;
      priority: string;
      assignee: string;
      due_date: string;
      folder_uri: string;
      checklist: TaskChecklistItemDto[];
      attachments: TaskAttachmentDto[];
      source_ref: string;
    }>
  ) =>
    apiFetch<ProjectTaskDto>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: "PUT",
        body: JSON.stringify(req),
      }
    ),
  deleteProjectTask: (projectId: string, taskId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
      { method: "DELETE" }
    ),
  // ProjectPass Multi-Harness M1 — Escalations & Scoped MCP Tokens
  listMyEscalations: (params?: {
    owner?: string;
    project_id?: string;
    task_id?: string;
    status?: string;
    include_all?: boolean;
  }) => {
    const sp = new URLSearchParams();
    if (params?.owner) sp.set("owner", params.owner);
    if (params?.project_id) sp.set("project_id", params.project_id);
    if (params?.task_id) sp.set("task_id", params.task_id);
    if (params?.status) sp.set("status", params.status);
    if (params?.include_all) sp.set("include_all", "true");
    const qs = sp.toString();
    return apiFetch<import("../types/api").ProjectTaskEscalationDto[]>(
      `/api/v1/escalations/mine${qs ? `?${qs}` : ""}`
    );
  },
  createEscalation: (req: {
    project_id: string;
    task_id: string;
    session_id?: string;
    agent_id?: string;
    category: string;
    severity?: string;
    question_title: string;
    context_summary?: string;
    options?: import("../types/api").EscalationOptionDto[];
    diff_preview_ref?: string;
    blocking?: boolean;
    dispatched_by_user_id?: string;
  }) =>
    apiFetch<import("../types/api").ProjectTaskEscalationDto>("/api/v1/escalations", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  resolveEscalation: (
    escalationId: string,
    req: {
      resolved_by_user_id?: string;
      option_id?: string;
      free_text?: string;
      resolved_channel?: string;
      maker_user_id?: string;
      expected_content_hash?: string;
    }
  ) =>
    apiFetch<import("../types/api").ProjectTaskEscalationDto>(
      `/api/v1/escalations/${encodeURIComponent(escalationId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  getTaskHarnessStatus: (projectId: string, taskId: string) =>
    apiFetch<import("../types/api").TaskHarnessStatusDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/harness-status`
    ),
  issueTaskScopedToken: (
    projectId: string,
    taskId: string,
    req?: { agent_id?: string; session_id?: string; ttl_ms?: number }
  ) =>
    apiFetch<{ token: string; scope: string; session_id: string; expires_at_ms: number }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/scoped-token`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  getHarnessDriversHealth: () =>
    apiFetch<import("../types/api").HarnessDriverHealthDto[]>("/api/v1/harness/drivers/health"),
  dispatchTaskHarness: (
    projectId: string,
    taskId: string,
    req: {
      agent_id: string;
      prompt?: string;
      driver_override?: string;
      dod_commands?: string[];
      dod_required_files?: string[];
      classification_tags?: string[];
      byo_cli_acknowledged?: boolean;
      max_runtime_secs?: number;
    }
  ) =>
    apiFetch<import("../types/api").DispatchHarnessResultDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/dispatch-harness`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  getTaskWorktreeDiff: (projectId: string, taskId: string) =>
    apiFetch<import("../types/api").WorktreeDiffDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/worktree/diff`
    ),
  mergeTaskWorktree: (
    projectId: string,
    taskId: string,
    req?: { commit_title?: string; human_editorial_override?: boolean }
  ) =>
    apiFetch<import("../types/api").WorktreeMergeReceiptDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/worktree/merge`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  discardTaskWorktree: (projectId: string, taskId: string) =>
    apiFetch<{ ok: boolean; discarded: boolean }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/worktree/discard`,
      {
        method: "POST",
      }
    ),
  verifyTaskDod: (
    projectId: string,
    taskId: string,
    profile: {
      code_commands?: string[];
      required_files?: string[];
      require_all_checklist_done?: boolean;
      run_ecc_shield?: boolean;
    }
  ) =>
    apiFetch<import("../types/api").DodRunOutcomeDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/verify-dod`,
      {
        method: "POST",
        body: JSON.stringify(profile),
      }
    ),
  requestTaskChanges: (projectId: string, taskId: string, feedback: string) =>
    apiFetch<{ ok: boolean; resumed: boolean }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/request-changes`,
      {
        method: "POST",
        body: JSON.stringify({ feedback }),
      }
    ),
  getSmartAgentMatches: (projectId: string, taskId: string) =>
    apiFetch<import("../types/api").AgentMatchRecommendationDto[]>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/smart-match`
    ),
  buildContextBriefPack: (
    projectId: string,
    taskId: string,
    req?: { dod_commands?: string[]; dod_required_files?: string[] }
  ) =>
    apiFetch<import("../types/api").ContextBriefPackDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/context-brief`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  dispatchRaceMode: (
    projectId: string,
    taskId: string,
    req: { agent_ids: string[]; classification_tags?: string[] }
  ) =>
    apiFetch<{ race_group_id: string; candidates: Array<{ agent_id: string; allowed: boolean; thread_id?: string | null; worktree_branch?: string | null; error?: string | null }> }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/dispatch-race`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  selectRaceWinner: (
    projectId: string,
    taskId: string,
    req: { winner_thread_id: string; discard_losers?: boolean }
  ) =>
    apiFetch<{ winner_thread: import("../types/api").AgentHarnessThreadDto; discarded_thread_ids: string[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/race/select-winner`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  dispatchPipelineHandoff: (
    projectId: string,
    taskId: string,
    req?: { stages?: Array<{ name: string; agent_id: string; role?: string }>; classification_tags?: string[] }
  ) =>
    apiFetch<{ thread: import("../types/api").AgentHarnessThreadDto; stages: Array<{ name: string; agent_id: string }> }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/dispatch-pipeline`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  savePostTaskBrainMemory: (
    projectId: string,
    taskId: string,
    req?: { title?: string; extra_notes?: string; extra_tags?: string[] }
  ) =>
    apiFetch<import("../types/api").BrainMemoryReceiptDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/brain-memory`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  exportHarnessRelayEnvelope: (projectId: string, taskId: string) =>
    apiFetch<import("../types/api").HarnessRelayEnvelopeDto>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/relay/export`,
      { method: "POST" }
    ),
  // TalkPass
  listTalkChannels: () => apiFetch<TalkChannelDto[]>("/api/talk/channels"),
  createTalkChannel: (req: {
    name: string;
    topic?: string;
    kind?: string;
    project_id?: string;
    linked_folder_uri?: string;
    participants?: string[];
    meeting_notes?: string;
    visibility?: "public" | "private";
    target_meta?: Record<string, unknown>;
  }) =>
    apiFetch<TalkChannelDto>("/api/talk/channels", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateTalkChannel: (
    id: string,
    req: Partial<{
      name: string;
      topic: string;
      kind: string;
      project_id: string;
      linked_folder_uri: string;
      participants: string[];
      meeting_notes: string;
      whiteboard_strokes: unknown[];
      visibility: "public" | "private";
      target_meta: Record<string, unknown>;
    }>
  ) =>
    apiFetch<TalkChannelDto>(`/api/talk/channels/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteTalkChannel: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/talk/channels/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listTalkMessages: (channelId: string) =>
    apiFetch<TalkMessageDto[]>(`/api/talk/channels/${encodeURIComponent(channelId)}/messages`),
  createTalkMessage: (
    channelId: string,
    req: {
      sender: string;
      kind?: string;
      body: string;
      translated_body?: string;
      lang?: string;
      attachment_uri?: string;
      attachment_name?: string;
      attachments?: TalkAttachmentDto[];
      sender_type?: string;
    }
  ) =>
    apiFetch<TalkMessageDto>(`/api/talk/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  uploadTalkAttachments: (
    channelId: string,
    req: { uris?: string[]; uploaded_files?: UploadedTalkFileItem[] }
  ) =>
    apiFetch<TalkAttachmentDto[]>(
      `/api/talk/channels/${encodeURIComponent(channelId)}/attachments`,
      {
        method: "POST",
        body: JSON.stringify({
          uris: req.uris || [],
          uploaded_files: req.uploaded_files || [],
        }),
      }
    ),
  browseQuickPlaces: () =>
    apiFetch<BrowseQuickPlacesDto>("/api/browse/quick-places"),
  browseEstimate: (req: {
    uris: string[];
    target?: string;
    peer_transport?: string;
  }) =>
    apiFetch<BrowseEstimateDto>("/api/browse/estimate", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  browseSearch: (params: {
    q: string;
    scope?: "folder" | "local" | "all";
    dir?: string;
    kind?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set("q", params.q || "");
    if (params.scope) qs.set("scope", params.scope);
    if (params.dir) qs.set("dir", params.dir);
    if (params.kind) qs.set("kind", params.kind);
    if (params.limit) qs.set("limit", String(params.limit));
    return apiFetch<BrowseSearchHitDto[]>(`/api/browse/search?${qs.toString()}`);
  },
  browseSaveFile: (req: BrowseSaveFileReq) =>
    apiFetch<BrowseSaveFileRes>("/api/browse/save-file", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  getSystemCompatibility: () =>
    apiFetch<HostCompatibilityDto>("/api/system/compatibility"),
  getLanBridge: () =>
    apiFetch<LanBridgeStatusDto>("/api/system/lan-bridge"),
  updateLanBridge: (req: {
    enabled?: boolean;
    port?: number;
    rotate_pin?: boolean;
  }) =>
    apiFetch<LanBridgeStatusDto>("/api/system/lan-bridge", {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  getTalkDirectory: () => apiFetch<TalkDirectoryDto>("/api/talk/directory"),
  openDirectTalk: (req: {
    target_type: "dm_device" | "dm_user" | "dm_agent";
    target_id: string;
    target_label?: string;
    topic?: string;
    target_meta?: Record<string, unknown>;
  }) =>
    apiFetch<TalkChannelDto>("/api/talk/direct", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  syncTalkNow: () =>
    apiFetch<TalkSyncResultDto>("/api/talk/sync", {
      method: "POST",
    }),
  sendTalkAgentReply: (
    channelId: string,
    req: { agent_id: string; prompt: string; execute_live?: boolean }
  ) =>
    apiFetch<DispatchAgentResultDto>(
      `/api/talk/channels/${encodeURIComponent(channelId)}/agent-reply`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  convertTalkChannel: (
    channelId: string,
    req: { target: "project" | "task"; title?: string; project_id?: string }
  ) =>
    apiFetch<ConvertTalkResultDto>(`/api/talk/channels/${encodeURIComponent(channelId)}/convert`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  talkNotificationPrefsGet: () =>
    apiFetch<TalkNotificationPrefsDto>("/api/talk/notification-prefs"),
  talkNotificationPrefsSet: (prefs: TalkNotificationPrefsDto) =>
    apiFetch<TalkNotificationPrefsDto>("/api/talk/notification-prefs", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),
  talkUnreadSummary: (sinceMs = 0) =>
    apiFetch<TalkUnreadSummaryDto>(`/api/talk/unread-summary?since_ms=${encodeURIComponent(String(sinceMs))}`),
  // RemotePass / NodePass
  listRemoteHosts: () => apiFetch<RemoteHostDto[]>("/api/remote/hosts"),
  upsertRemoteHost: (req: {
    id?: string;
    name: string;
    peer_id?: string;
    host_os?: string;
    endpoint_url?: string;
    access_pin?: string;
    unattended_enabled?: boolean;
    kind?: string;
    notes?: string;
  }) =>
    apiFetch<RemoteHostDto>("/api/remote/hosts", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteRemoteHost: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/remote/hosts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  rotateRemoteHostPin: (id: string) =>
    apiFetch<RemoteHostDto>(`/api/remote/hosts/${encodeURIComponent(id)}/rotate-pin`, {
      method: "POST",
    }),
  // SharePass
  listShareLinks: () => apiFetch<ShareLinkDto[]>("/api/shares"),
  createShareLink: (req: {
    target_uri: string;
    target_name?: string;
    permission?: string;
    password_hint?: string;
    expires_in_hours?: number;
    max_downloads?: number;
    publish_cloud?: boolean;
    require_skillpass_login?: boolean;
  }) =>
    apiFetch<ShareLinkDto>("/api/shares", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  revokeShareLink: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/shares/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  // ContactsPass
  listContacts: () => apiFetch<ContactDto[]>("/api/contacts"),
  upsertContact: (req: {
    id?: string;
    name: string;
    email?: string;
    phone?: string;
    company?: string;
    role_tag?: string;
    skillpass_id?: string;
    notes?: string;
  }) =>
    apiFetch<ContactDto>("/api/contacts", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteContact: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/contacts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  // TicketsPass
  listTickets: () => apiFetch<TicketDto[]>("/api/tickets"),
  createTicket: (req: {
    title: string;
    category?: string;
    priority?: string;
    body?: string;
    external_url?: string;
  }) =>
    apiFetch<TicketDto>("/api/tickets", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateTicket: (
    id: string,
    req: Partial<{
      title: string;
      category: string;
      priority: string;
      status: string;
      body: string;
      external_url: string;
    }>
  ) =>
    apiFetch<TicketDto>(`/api/tickets/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteTicket: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/tickets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  requestSkillPassWebSessionTicket: (returnTo: string) =>
    apiFetch<{ ok: boolean; ticket_url?: string | null }>(
      "/api/auth/skillpass/web-session-ticket",
      {
        method: "POST",
        body: JSON.stringify({ return_to: returnTo }),
      }
    ),
  // NewsPass
  fetchAiBootcampNews: () => apiFetch<NewsFeedResponseDto>("/api/news/aibootcamp"),
  // AgentPass & MCP
  listAgents: () => apiFetch<AgentDto[]>("/api/agents"),
  upsertAgent: (req: {
    id?: string;
    name: string;
    provider: string;
    kind: string;
    model_name?: string;
    endpoint_url?: string;
    binary_path?: string;
    status?: string;
    capabilities?: string[];
    notes?: string;
  }) =>
    apiFetch<AgentDto>("/api/agents", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  discoverAgents: (req: { ollama_url?: string; mlx_url?: string } = {}) =>
    apiFetch<AgentDto[]>("/api/agents/discover", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  scanMachineAgents: (
    req: {
      ollama_url?: string;
      mlx_url?: string;
      lmstudio_url?: string;
      scan_roots?: string[];
    } = {}
  ) =>
    apiFetch<MachineAgentScanDto>("/api/agents/scan-machine", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateAgent: (
    id: string,
    req: Partial<{
      name: string;
      provider: string;
      kind: string;
      model_name: string;
      endpoint_url: string;
      binary_path: string;
      status: string;
      capabilities: string[];
      notes: string;
    }>
  ) =>
    apiFetch<AgentDto>(`/api/agents/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteAgent: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/agents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listAgentSessions: (projectId?: string) =>
    apiFetch<AgentSessionDto[]>(
      `/api/agent-sessions${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ""}`
    ),
  dispatchAgentSession: (req: DispatchAgentReq) =>
    apiFetch<DispatchAgentResultDto>("/api/agent-sessions/dispatch", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  ingestAgentTasks: (
    sessionId: string,
    req: {
      tasks?: Array<{
        title: string;
        description?: string;
        priority?: string;
        assignee?: string;
      }>;
      raw_text?: string;
    }
  ) =>
    apiFetch<IngestAgentTasksResultDto>(
      `/api/agent-sessions/${encodeURIComponent(sessionId)}/ingest-tasks`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  mcpConfig: () => apiFetch<McpConfigSnippetsDto>("/api/mcp/config"),
  // NotesPass
  listNotes: () => apiFetch<NoteDto[]>("/api/notes"),
  createNote: (req: {
    title?: string;
    body?: string;
    color?: string;
    pinned?: boolean;
    labels?: string[];
    checklist?: NoteChecklistItemDto[];
    folder?: string;
    parent_note_id?: string;
    linked_project_id?: string;
    linked_task_id?: string;
    attachments?: import("../types/api").NoteAttachmentDto[];
    sync_scope?: string;
    share_scope?: string;
  }) =>
    apiFetch<NoteDto>("/api/notes", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateNote: (
    id: string,
    req: Partial<{
      title: string;
      body: string;
      color: string;
      pinned: boolean;
      archived: boolean;
      labels: string[];
      checklist: NoteChecklistItemDto[];
      folder: string;
      parent_note_id: string;
      linked_project_id: string;
      linked_task_id: string;
      attachments: import("../types/api").NoteAttachmentDto[];
      sync_scope: string;
      share_scope: string;
    }>
  ) =>
    apiFetch<NoteDto>(`/api/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteNote: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/notes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  promoteNoteToTask: (
    noteId: string,
    req: {
      project_id: string;
      board_id?: string;
      status?: string;
      priority?: string;
      promote_checklist_as_subtasks?: boolean;
    }
  ) =>
    apiFetch<PromoteNoteResultDto>(`/api/notes/${encodeURIComponent(noteId)}/to-task`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  // ClipPass
  listClipPassItems: () =>
    apiFetch<import("../types/api").ClipboardItemDto[]>("/api/clippass/items"),
  createClipPassItem: (req: {
    kind?: string;
    title?: string;
    content?: string;
    image_data?: string;
    source_app?: string;
    tags?: string[];
    pinned?: boolean;
    favorite?: boolean;
    workspace_id?: string;
    sync_scope?: string;
    share_scope?: string;
  }) =>
    apiFetch<import("../types/api").ClipboardItemDto>("/api/clippass/items", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateClipPassItem: (
    id: string,
    req: Partial<import("../types/api").ClipboardItemDto>
  ) =>
    apiFetch<import("../types/api").ClipboardItemDto>(
      `/api/clippass/items/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(req),
      }
    ),
  deleteClipPassItem: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/clippass/items/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  captureOsClipboard: () =>
    apiFetch<{
      captured: boolean;
      deduplicated?: boolean;
      item?: import("../types/api").ClipboardItemDto | null;
    }>("/api/clippass/capture-os", { method: "POST" }),
  copyToOsClipboard: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/clippass/copy/${encodeURIComponent(id)}`, {
      method: "POST",
    }),
  // ScreenPass
  screenPassDisplays: () =>
    apiFetch<import("../types/api").RemoteDisplayInfoDto[]>("/api/screenpass/displays"),
  screenPassCapture: (req: {
    mode: "display" | "all_displays" | "region" | "window";
    display_index?: number;
    delay_ms?: number;
  }) =>
    apiFetch<{
      ok: boolean;
      captures: import("../types/api").ScreenPassCaptureItemDto[];
    }>("/api/screenpass/capture", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  screenPassSave: (req: {
    filename: string;
    base64_data: string;
    folder_path?: string;
  }) =>
    apiFetch<import("../types/api").ScreenPassSaveResultDto>("/api/screenpass/save", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  screenPassLatest: () =>
    apiFetch<{
      ok: boolean;
      name: string;
      mime: string;
      data_url: string;
      saved_path: string;
      local_uri: string;
    }>("/api/screenpass/latest"),
  screenPassResolve: (name: string, uri?: string) => {
    const qs = new URLSearchParams();
    if (name) qs.set("name", name);
    if (uri) qs.set("uri", uri);
    return apiFetch<{ ok: boolean; source: string; local_uri: string }>(
      `/api/screenpass/resolve?${qs.toString()}`
    );
  },
  // AutoPass
  listAutomations: () => apiFetch<AutomationDto[]>("/api/automations"),
  upsertAutomation: (req: {
    id?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    trigger_kind?: string;
    schedule_kind?: string;
    schedule_expr?: string;
    interval_minutes?: number;
    event_type?: string;
    action_kind?: string;
    action_config?: Record<string, unknown>;
    watch_path?: string;
    threshold_mb?: number;
    threshold_count?: number;
    condition_logic?: string;
    conditions?: AutomationConditionDto[];
    actions?: AutomationActionStepDto[];
    cooldown_minutes?: number;
  }) =>
    apiFetch<AutomationDto>(
      req.id ? `/api/automations/${encodeURIComponent(req.id)}` : "/api/automations",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  updateAutomation: (
    id: string,
    req: {
      name: string;
      description?: string;
      enabled?: boolean;
      trigger_kind?: string;
      schedule_kind?: string;
      schedule_expr?: string;
      interval_minutes?: number;
      event_type?: string;
      action_kind?: string;
      action_config?: Record<string, unknown>;
      watch_path?: string;
      threshold_mb?: number;
      threshold_count?: number;
      condition_logic?: string;
      conditions?: AutomationConditionDto[];
      actions?: AutomationActionStepDto[];
      cooldown_minutes?: number;
    }
  ) =>
    apiFetch<AutomationDto>(`/api/automations/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  deleteAutomation: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/automations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  runAutomationNow: (id: string) =>
    apiFetch<AutomationRunDto>(`/api/automations/${encodeURIComponent(id)}/run`, {
      method: "POST",
    }),
  listAutomationRuns: (id: string) =>
    apiFetch<AutomationRunDto[]>(`/api/automations/${encodeURIComponent(id)}/runs`),
  // AgentPass Pro
  searchAgentMarketplace: (category?: string, q?: string) => {
    const p = new URLSearchParams();
    if (category) p.set("category", category);
    if (q) p.set("q", q);
    const qs = p.toString();
    return apiFetch<AgentMarketplaceItemDto[]>(`/api/agents/marketplace${qs ? `?${qs}` : ""}`);
  },
  connectAgentProvider: (req: {
    provider: string;
    model_name?: string;
    api_key?: string;
    sync_vault_to_space?: boolean;
  }) =>
    apiFetch<ConnectProviderResultDto>("/api/agents/providers/connect", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  getAgentBlueprint: (agentId: string) =>
    apiFetch<AgentBlueprintDto>(`/api/agents/${encodeURIComponent(agentId)}/blueprint`),
  saveAgentBlueprint: (agentId: string, req: Partial<AgentBlueprintDto>) =>
    apiFetch<AgentBlueprintDto>(`/api/agents/${encodeURIComponent(agentId)}/blueprint`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  listAgentSquads: () => apiFetch<AgentSquadDto[]>("/api/agents/squads"),
  upsertAgentSquad: (req: {
    id?: string;
    name: string;
    description?: string;
    leader_agent_id?: string;
    member_agent_ids?: string[];
    strategy?: string;
    shared_memory?: string;
    talk_channel_id?: string;
    status?: string;
  }) =>
    apiFetch<AgentSquadDto>("/api/agents/squads", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteAgentSquad: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/agents/squads/${encodeURIComponent(id)}`, { method: "DELETE" }),
  dispatchAgentSquad: (id: string, req: { prompt: string; project_id?: string }) =>
    apiFetch<DispatchAgentResultDto>(`/api/agents/squads/${encodeURIComponent(id)}/dispatch`, {
      method: "POST",
      body: JSON.stringify(req),
    }),
  listAgentWorkflows: () => apiFetch<AgentWorkflowDto[]>("/api/agents/workflows"),
  upsertAgentWorkflow: (req: {
    id?: string;
    name: string;
    description?: string;
    trigger_kind?: string;
    squad_id?: string;
    steps?: WorkflowStepDto[];
    enabled?: boolean;
  }) =>
    apiFetch<AgentWorkflowDto>("/api/agents/workflows", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteAgentWorkflow: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/agents/workflows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  runAgentWorkflow: (id: string) =>
    apiFetch<AgentWorkflowDto>(`/api/agents/workflows/${encodeURIComponent(id)}/run`, {
      method: "POST",
    }),
  listAgentProtocols: () => apiFetch<AgentProtocolDto[]>("/api/agents/protocols"),
  upsertAgentProtocol: (req: {
    id?: string;
    name: string;
    event_trigger?: string;
    severity?: string;
    condition_expr?: string;
    actions?: ProtocolActionDto[];
    enabled?: boolean;
  }) =>
    apiFetch<AgentProtocolDto>("/api/agents/protocols", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteAgentProtocol: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/agents/protocols/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  // CloudPass
  listCloudConnections: () => apiFetch<CloudConnectionDto[]>("/api/cloud/connections"),
  upsertCloudConnection: (req: {
    id?: string;
    name: string;
    provider: string;
    host?: string;
    port?: number;
    bucket?: string;
    region?: string;
    remote_path?: string;
    username?: string;
    vault_secret_id?: string;
    secret_plaintext?: string;
    sync_mode?: string;
    usage_mode?: string;
    mount_label?: string;
    mount_local_dir?: string;
    mounted?: boolean;
    backup_schedule?: string;
    backup_source_uri?: string;
  }) =>
    apiFetch<CloudConnectionDto>(
      req.id ? `/api/cloud/connections/${encodeURIComponent(req.id)}` : "/api/cloud/connections",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  updateCloudConnection: (
    id: string,
    req: {
      name: string;
      provider: string;
      host?: string;
      port?: number;
      bucket?: string;
      region?: string;
      remote_path?: string;
      username?: string;
      vault_secret_id?: string;
      secret_plaintext?: string;
      sync_mode?: string;
      usage_mode?: string;
      mount_label?: string;
      mount_local_dir?: string;
      mounted?: boolean;
      backup_schedule?: string;
      backup_source_uri?: string;
    }
  ) =>
    apiFetch<CloudConnectionDto>(`/api/cloud/connections/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  mountCloudConnection: (id: string) =>
    apiFetch<CloudConnectionDto>(`/api/cloud/connections/${encodeURIComponent(id)}/mount`, {
      method: "POST",
    }),
  unmountCloudConnection: (id: string) =>
    apiFetch<CloudConnectionDto>(`/api/cloud/connections/${encodeURIComponent(id)}/unmount`, {
      method: "POST",
    }),
  deleteCloudConnection: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/cloud/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  testCloudConnection: (id: string) =>
    apiFetch<CloudConnectionTestResultDto>(
      `/api/cloud/connections/${encodeURIComponent(id)}/test`,
      { method: "POST" }
    ),
  // RemotePass Enhanced Multi-Monitor & P2P
  listRemoteDevices: () => apiFetch<RemoteDevicesResponseDto>("/api/remote/devices"),
  requestRemotePermission: (
    kind: "screen_recording" | "accessibility",
    peer?: string,
    code?: string
  ) =>
    apiFetch<{
      ok: boolean;
      screen_recording: boolean;
      accessibility: boolean;
      opened_settings?: boolean;
      error?: string;
    }>("/api/remote/permissions/request", {
      method: "POST",
      body: JSON.stringify({ kind, peer, code }),
    }),
  wakeRemoteDisplay: (peer?: string, code?: string) =>
    apiFetch<{
      ok: boolean;
      error?: string;
      displays?: RemoteDisplayInfoDto[];
      host_permissions?: { screen_recording: boolean; accessibility: boolean } | null;
      active_display_count?: number | null;
      display_asleep?: boolean | null;
    }>("/api/remote/wake", {
      method: "POST",
      body: JSON.stringify({ peer, code }),
    }),
  listRemoteDisplays: (peer?: string, code?: string) => {
    const qs = new URLSearchParams();
    if (peer) qs.set("peer", peer);
    if (code) qs.set("code", code);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiFetch<RemoteDisplaysResponseDto>(`/api/remote/displays${suffix}`);
  },
  getRemoteScreenWall: (peer?: string, maxWidth = 540, code?: string) => {
    const qs = new URLSearchParams();
    if (peer) qs.set("peer", peer);
    qs.set("max_width", String(maxWidth));
    if (code) qs.set("code", code);
    return apiFetch<RemoteWallResponseDto>(`/api/remote/screen/wall?${qs.toString()}`);
  },
  createRemoteShareCode: (allowControl = true) =>
    apiFetch<RemoteShareSessionDto>("/api/remote/share-code/create", {
      method: "POST",
      body: JSON.stringify({ allow_control: allowControl }),
    }),
  joinRemoteShareCode: (code: string, viewerName?: string) =>
    apiFetch<RemoteJoinShareResultDto>("/api/remote/share-code/join", {
      method: "POST",
      body: JSON.stringify({ code, viewer_name: viewerName || "" }),
    }),
  listActiveRemoteShares: () =>
    apiFetch<RemoteShareSessionDto[]>("/api/remote/share-code/active"),
  approveRemoteShareCode: (code: string, approve: boolean, allowControl?: boolean) =>
    apiFetch<RemoteShareSessionDto>(
      `/api/remote/share-code/${encodeURIComponent(code)}/approve`,
      {
        method: "POST",
        body: JSON.stringify({ approve, allow_control: allowControl }),
      }
    ),
  endRemoteShareCode: (code: string) =>
    apiFetch<{ ok: boolean }>(`/api/remote/share-code/${encodeURIComponent(code)}/end`, {
      method: "POST",
    }),
  getRemoteScreenFrameUrl: async (
    peer?: string,
    display = 1,
    maxWidth = 1600,
    code?: string
  ) => {
    const conn = await getDaemonConnection();
    const qs = new URLSearchParams();
    qs.set("token", conn.token);
    qs.set("display", String(display));
    qs.set("max_width", String(maxWidth));
    qs.set("t", String(Date.now()));
    if (peer) qs.set("peer", peer);
    if (code) qs.set("code", code);
    return `${conn.url}/api/remote/screen/frame?${qs.toString()}`;
  },
  sendRemoteScreenInput: (req: {
    peer?: string;
    code?: string;
    display_index?: number;
    action: string;
    text?: string;
    key?: string;
    modifiers?: string[];
    delta_y?: number;
    x_pct?: number;
    y_pct?: number;
  }) =>
    apiFetch<{ ok: boolean; needs_accessibility?: boolean; detail?: string }>(
      "/api/remote/screen/input",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  pushRemoteClipboard: (peer: string | undefined, text: string, code?: string) =>
    apiFetch<{ ok: boolean; detail?: string }>("/api/remote/clipboard/push", {
      method: "POST",
      body: JSON.stringify({ peer, text, code }),
    }),
  // ContactsPass Standalone Directory & Companies
  getContactsDirectory: () => apiFetch<ContactsDirectoryDto>("/api/contacts/directory"),
  getContactActivity: (kind: string, id: string) =>
    apiFetch<ContactActivityDto>(
      `/api/contacts/activity?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`
    ),
  getOrganigram: () => apiFetch<OrganigramSnapshotDto>("/api/organigram"),
  organigramAssignDevice: (req: OrganigramAssignDeviceReq) =>
    apiFetch<{ ok: boolean; device: DeviceDirectoryDto }>("/api/organigram/assign-device", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  organigramSetManager: (req: OrganigramSetManagerReq) =>
    apiFetch<{ ok: boolean; person: PersonDirectoryDto }>("/api/organigram/set-manager", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  upsertPersonDirectory: (req: UpsertPersonDirectoryReq) =>
    apiFetch<PersonDirectoryDto>(
      req.id ? `/api/contacts/person/${encodeURIComponent(req.id)}` : "/api/contacts/person",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  saveAgentContactMeta: (
    agentId: string,
    req: {
      company_id?: string;
      organization_ids?: string[];
      tags?: string[];
      groups?: string[];
      notes?: string;
    }
  ) =>
    apiFetch<AgentContactMetaDto>(`/api/contacts/agent-meta/${encodeURIComponent(agentId)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  listCompanies: () => apiFetch<CompanyDto[]>("/api/companies"),
  upsertCompany: (req: UpsertCompanyReq) =>
    apiFetch<CompanyDto>(
      req.id ? `/api/companies/${encodeURIComponent(req.id)}` : "/api/companies",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  deleteCompany: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/companies/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listSkillPassOrgs: () => apiFetch<SkillPassOrgRefDto[]>("/api/companies/skillpass-orgs"),
  // ContactsPass Enterprise CRM (Custom Fields, Groups, Interactions, Merge, Duplicates, Bulk, Import)
  listCustomFieldDefs: () => apiFetch<ContactCustomFieldDefDto[]>("/api/contacts/custom-fields"),
  upsertCustomFieldDef: (req: UpsertContactCustomFieldDefReq) =>
    apiFetch<ContactCustomFieldDefDto>(
      req.id
        ? `/api/contacts/custom-fields/${encodeURIComponent(req.id)}`
        : "/api/contacts/custom-fields",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  deleteCustomFieldDef: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/contacts/custom-fields/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listContactGroups: () => apiFetch<ContactGroupCatalogDto[]>("/api/contacts/groups"),
  upsertContactGroup: (req: UpsertContactGroupCatalogReq) =>
    apiFetch<ContactGroupCatalogDto>(
      req.id ? `/api/contacts/groups/${encodeURIComponent(req.id)}` : "/api/contacts/groups",
      {
        method: req.id ? "PUT" : "POST",
        body: JSON.stringify(req),
      }
    ),
  deleteContactGroup: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/contacts/groups/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listContactInteractions: (kind: string, id: string) =>
    apiFetch<ContactInteractionDto[]>(
      `/api/contacts/interactions?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`
    ),
  createContactInteraction: (req: CreateContactInteractionReq) =>
    apiFetch<ContactInteractionDto>("/api/contacts/interactions", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteContactInteraction: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/contacts/interactions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  mergeContacts: (req: { entity_kind: "person" | "company"; target_id: string; source_ids: string[] }) =>
    apiFetch<PersonDirectoryDto | CompanyDto>("/api/contacts/merge", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  unmergeContact: (req: { entity_kind: "person" | "company"; child_id: string }) =>
    apiFetch<{ ok: boolean }>("/api/contacts/unmerge", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  detectContactDuplicates: (kind?: string) =>
    apiFetch<DuplicateContactClusterDto[]>(
      `/api/contacts/duplicates${kind ? `?kind=${encodeURIComponent(kind)}` : ""}`
    ),
  bulkUpdateContacts: (req: BulkUpdateContactsReq) =>
    apiFetch<{ updated: number }>("/api/contacts/bulk", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  importContactsBatch: (req: ImportContactsBatchReq) =>
    apiFetch<ImportContactsBatchRes>("/api/contacts/import", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  // SkillPass.ID Grouped Machines & SkillPass.space Parity (v2.8.0)
  listDevices: () => apiFetch<DeviceDirectoryDto[]>("/api/devices"),
  saveDevice: (req: {
    id?: string;
    device_name: string;
    custom_name: string;
    color: string;
    notes?: string;
    description?: string;
    physical_location?: string;
    group_name?: string;
    owner_contact_id?: string;
    owner_name?: string;
    owner_company_id?: string;
    allowed_contact_ids?: string[];
  }) =>
    apiFetch<DeviceDirectoryDto>("/api/devices", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  spaceQuota: () => apiFetch<SpaceQuotaResponseDto>("/api/space/quota"),
  getNetworkSovereignty: () => apiFetch<NetworkSovereigntyResponseDto>("/api/network/sovereignty"),
  saveNetworkSovereignty: (profile: NetworkSovereigntyProfile) =>
    apiFetch<NetworkSovereigntyResponseDto>("/api/network/sovereignty", {
      method: "PUT",
      body: JSON.stringify(profile),
    }),
  getNetworkEgressAudit: () =>
    apiFetch<NetworkEgressAuditDto>("/api/network/egress-audit"),
  getNetworkMesh: () => apiFetch<NetworkMeshStatusDto>("/api/network/mesh"),
  addNetworkMeshPeer: (req: {
    uri?: string;
    node_id?: string;
    label?: string;
    addrs?: string[];
    is_hub?: boolean;
  }) =>
    apiFetch<{ ok: boolean; peer: StaticVpnPeerDto; static_peers: StaticVpnPeerDto[] }>(
      "/api/network/mesh/peers",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  removeNetworkMeshPeer: (nodeId: string) =>
    apiFetch<{ ok: boolean; removed: boolean; static_peers: StaticVpnPeerDto[] }>(
      `/api/network/mesh/peers/${encodeURIComponent(nodeId)}`,
      { method: "DELETE" }
    ),
  triggerNetworkMeshGossip: () =>
    apiFetch<{
      ok: boolean;
      attempted: number;
      succeeded: number;
      discovered_count: number;
      connected_peers: MeshPeerRecordDto[];
    }>("/api/network/mesh/gossip", { method: "POST" }),
  getVaultAuditChain: (limit = 30) =>
    apiFetch<VaultAuditChainResponseDto>(`/api/vault/audit-chain?limit=${limit}`),
  getComplianceReportJson: () =>
    apiFetch<ComplianceReportDto>("/api/network/compliance-report?format=json"),
  getComplianceReportMarkdown: async (): Promise<string> => {
    const path = "/api/network/compliance-report?format=md";
    const hasTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
    if (activeTransport === "tauri-ipc" && hasTauri) {
      const proxied = await tauriProxyRequest(path, { method: "GET" });
      if (proxied.status < 200 || proxied.status >= 300) {
        throw new Error(parseProxyError(proxied));
      }
      return proxied.body;
    }
    const conn = await getDaemonConnection();
    const res = await fetch(`${conn.url}${path}`, {
      headers: { "X-FilePass-Token": conn.token },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
  },
  fetchSovereignRegistryProxy: () =>
    apiFetch<{ items?: unknown[]; generatedAt?: string }>("/api/network/proxy/registry"),
  getTalkIceServers: () => apiFetch<TalkIceServersResponseDto>("/api/talk/ice-servers"),
  spaceRemoteCommands: () =>
    apiFetch<{ connected: boolean; commands: SpaceRemoteCommandDto[] }>(
      "/api/space/remote-commands"
    ),
  pollSpaceRemoteCommands: () =>
    apiFetch<SpaceRemotePollResultDto>("/api/space/remote-commands/poll", {
      method: "POST",
    }),
  // QueuePass
  listQueueWorkers: () => apiFetch<QueueWorkerDto[]>("/api/queue/workers"),
  listQueueJobs: () => apiFetch<QueueJobDto[]>("/api/queue/jobs"),
  createQueueJob: (req: {
    title: string;
    job_type?: string;
    distribution_mode?: string;
    encryption_scheme?: string;
    zero_knowledge_blind?: boolean;
    source_folder_uri?: string;
    output_folder_uri?: string;
    model_id?: string;
    shard_count?: number;
    shard_inputs?: string[];
    reward_per_shard?: number;
  }) =>
    apiFetch<QueueJobDto>("/api/queue/jobs", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteQueueJob: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/queue/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  pauseQueueJob: (id: string) =>
    apiFetch<QueueJobDto>(`/api/queue/jobs/${encodeURIComponent(id)}/pause`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  resumeQueueJob: (id: string) =>
    apiFetch<QueueJobDto>(`/api/queue/jobs/${encodeURIComponent(id)}/resume`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  retryQueueJob: (id: string) =>
    apiFetch<QueueJobDto>(`/api/queue/jobs/${encodeURIComponent(id)}/retry`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  clearCompletedQueueJobs: () =>
    apiFetch<{ ok: boolean; removed: number }>("/api/queue/jobs/clear-completed", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  dispatchQueueJob: (id: string) =>
    apiFetch<QueueJobDto>(`/api/queue/jobs/${encodeURIComponent(id)}/dispatch`, {
      method: "POST",
    }),
  executeQueueJob: (id: string) =>
    apiFetch<QueueJobExecuteResponseDto>(`/api/queue/jobs/${encodeURIComponent(id)}/execute`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  getAssetSafety321: (filter = "red", limit = 80) =>
    apiFetch<AssetSafetyReportDto>(
      `/api/drives/safety-321?filter=${encodeURIComponent(filter)}&limit=${limit}`
    ),
  completeQueueShard: (
    jobId: string,
    shardId: string,
    req?: { result_summary?: string; worker_is_self?: boolean }
  ) =>
    apiFetch<QueueJobDto>(
      `/api/queue/jobs/${encodeURIComponent(jobId)}/shards/${encodeURIComponent(shardId)}/complete`,
      { method: "POST", body: JSON.stringify(req || {}) }
    ),
  getSpaceCredits: () => apiFetch<SpaceCreditSummaryDto>("/api/queue/credits"),
  // ModellPass
  getModelHardware: () => apiFetch<HostHardwareProfileDto>("/api/models/hardware"),
  getModelSandbox: () => apiFetch<ModelSandboxStatusDto>("/api/models/sandbox"),
  updateModelSandbox: (policy: ModelSandboxPolicyDto) =>
    apiFetch<ModelSandboxStatusDto>("/api/models/sandbox", {
      method: "PUT",
      body: JSON.stringify(policy),
    }),
  listModelCatalog: () => apiFetch<ModelCatalogViewDto[]>("/api/models/catalog"),
  upsertModelCatalogItem: (req: {
    id?: string;
    name: string;
    family?: string;
    category?: string;
    provider?: string;
    format?: string;
    quantization?: string;
    parameters_label?: string;
    min_ram_gb?: number;
    min_vram_gb?: number;
    disk_gb?: number;
    requires_apple_silicon?: boolean;
    os_support?: string[];
    dependencies?: string[];
    skillpass_space_path?: string;
    download_url?: string;
    description?: string;
  }) =>
    apiFetch<ModelCatalogViewDto>("/api/models/catalog", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteModelCatalogItem: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/models/catalog/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  pullModelCatalogItem: (id: string) =>
    apiFetch<ModelCatalogViewDto>(`/api/models/catalog/${encodeURIComponent(id)}/pull`, {
      method: "POST",
    }),
  // Early Alpha Terms & WebPass Probe
  getTermsStatus: () => apiFetch<TermsStatusDto>("/api/terms/status"),
  acceptTerms: (req: { terms_version?: string; locale?: string }) =>
    apiFetch<{ ok: boolean; accepted: boolean; record: TermsAcceptanceRecord }>(
      "/api/terms/accept",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  probeWebPassUrl: (url: string) =>
    apiFetch<WebPassProbeResult>("/api/webpass/probe", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  // MonitorPass Telemetry, Speed Test & Security Sensors
  getMonitorSnapshot: () => apiFetch<MonitorSnapshotDto>("/api/monitor/snapshot"),
  getMonitorPeerTelemetry: (deviceKey: string) =>
    apiFetch<RemoteMachineTelemetryDto>(
      `/api/monitor/peer-telemetry/${encodeURIComponent(deviceKey)}`
    ),
  getMonitorProcesses: () => apiFetch<MonitorProcessesResponseDto>("/api/monitor/processes"),
  terminateMonitorProcess: (req: MonitorTerminateProcessReq) =>
    apiFetch<MonitorTerminateProcessRes>("/api/monitor/processes/terminate", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  getMonitorAppIconUrl: (name: string) => {
    const conn = cachedConn ?? {
      url: typeof window !== "undefined" ? window.location.origin : "",
      token: "",
    };
    const qs = `name=${encodeURIComponent(name)}${conn.token ? `&token=${encodeURIComponent(conn.token)}` : ""}`;
    return `${conn.url}/api/monitor/app-icon?${qs}`;
  },
  getMonitorRules: () => apiFetch<MonitorAlertRuleConfig>("/api/monitor/rules"),
  saveMonitorRules: (rules: MonitorAlertRuleConfig) =>
    apiFetch<{ ok: boolean; rules: MonitorAlertRuleConfig }>("/api/monitor/rules", {
      method: "PUT",
      body: JSON.stringify(rules),
    }),
  runMonitorSpeedTest: () =>
    apiFetch<MonitorSpeedTestResultDto>("/api/monitor/speed-test", {
      method: "POST",
    }),
  getMonitorSecurity: () => apiFetch<MonitorSecuritySensorDto[]>("/api/monitor/security"),
  getTelemetryPrefs: () => apiFetch<TelemetryPrefsDto>("/api/telemetry/prefs"),
  saveTelemetryPrefs: (prefs: TelemetryPrefsDto) =>
    apiFetch<{ ok: boolean; prefs: TelemetryPrefsDto }>("/api/telemetry/prefs", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),
  getTelemetryPreview: () => apiFetch<Record<string, unknown>>("/api/telemetry/preview"),
  // Zero-Trust External Partner Tunnels
  listPartnerGrants: () => apiFetch<PartnersListResponseDto>("/api/partners/grants"),
  createPartnerGrant: (req: {
    partner_name: string;
    partner_org?: string;
    partner_email?: string;
    partner_node_id?: string;
    shared_folder: string;
    access_mode: PartnerAccessMode;
    ttl_days?: number;
  }) =>
    apiFetch<{
      ok: boolean;
      grant: PartnerGrantDto;
      invite_uri: string;
      grants: PartnerGrantDto[];
    }>("/api/partners/grants", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  revokePartnerGrant: (id: string) =>
    apiFetch<{ ok: boolean; grants: PartnerGrantDto[] }>(
      `/api/partners/grants/${encodeURIComponent(id)}/revoke`,
      { method: "POST" }
    ),
  deletePartnerGrant: (id: string) =>
    apiFetch<{
      ok: boolean;
      removed: boolean;
      grants: PartnerGrantDto[];
      incoming: PartnerIncomingTunnelDto[];
    }>(`/api/partners/grants/${encodeURIComponent(id)}`, { method: "DELETE" }),
  joinPartnerTunnel: (uri: string) =>
    apiFetch<{
      ok: boolean;
      tunnel: PartnerIncomingTunnelDto;
      incoming: PartnerIncomingTunnelDto[];
    }>("/api/partners/join", {
      method: "POST",
      body: JSON.stringify({ uri }),
    }),
  // Vault Brain Agent Governance & Human Approval Gate
  getAgentGovernance: () =>
    apiFetch<AgentGovernanceResponseDto>("/api/agents/governance"),
  upsertAgentPolicy: (req: {
    agent_id: string;
    agent_name?: string;
    allowed_roots: string[];
    allow_write: boolean;
    require_human_approval: boolean;
    pii_redaction_enforced: boolean;
    hook_profile?: string;
    context_profile?: string;
    max_context_skills?: number;
    role_id?: string;
  }) =>
    apiFetch<{ ok: boolean; policy: AgentScopePolicyDto; policies: AgentScopePolicyDto[] }>(
      "/api/agents/governance/policies",
      {
        method: "PUT",
        body: JSON.stringify(req),
      }
    ),
  deleteAgentPolicy: (agentId: string) =>
    apiFetch<{ ok: boolean; removed: boolean; policies: AgentScopePolicyDto[] }>(
      `/api/agents/governance/policies/${encodeURIComponent(agentId)}`,
      { method: "DELETE" }
    ),
  createAgentApproval: (req: {
    agent_id: string;
    agent_name?: string;
    tool?: string;
    target_uri: string;
    summary?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      approval: AgentApprovalRequestDto;
      approvals: AgentApprovalRequestDto[];
    }>("/api/agents/governance/approvals", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  decideAgentApproval: (id: string, decision: "approved" | "rejected") =>
    apiFetch<{
      ok: boolean;
      approval: AgentApprovalRequestDto;
      approvals: AgentApprovalRequestDto[];
    }>(`/api/agents/governance/approvals/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  // ECC AgentShield, Risk Scorer, Control-Plane, Harness Evals & Bundles
  runAgentShieldScan: (extra_roots: string[] = []) =>
    apiFetch<AgentShieldReportDto>("/api/agents/shield/scan", {
      method: "POST",
      body: JSON.stringify({ extra_roots }),
    }),
  getAgentShieldLast: () =>
    apiFetch<{ report: AgentShieldReportDto | null; recent_risk_events: ToolRiskEventDto[] }>(
      "/api/agents/shield/last"
    ),
  evaluateAgentToolRisk: (req: {
    agent_id?: string;
    tool_name: string;
    args_summary?: string;
    hook_profile?: string;
    record?: boolean;
  }) =>
    apiFetch<{ assessment: ToolRiskAssessmentDto; event?: ToolRiskEventDto | null }>(
      "/api/agents/risk/evaluate",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  listAgentControlSessions: () =>
    apiFetch<{ sessions: AgentControlSessionDto[] }>("/api/agents/control/sessions"),
  createAgentControlSession: (req: {
    agent_id: string;
    agent_name?: string;
    workspace_id?: string;
    title: string;
    task_prompt?: string;
    hook_profile?: string;
    context_profile?: string;
    worktree_path?: string;
    config_json?: string;
  }) =>
    apiFetch<{ ok: boolean; session: AgentControlSessionDto }>("/api/agents/control/sessions", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  controlSessionAction: (
    id: string,
    req: { action: string; log_content?: string; log_kind?: string; risk_score?: number }
  ) =>
    apiFetch<{ ok: boolean; session?: AgentControlSessionDto; log?: AgentSessionLogDto }>(
      `/api/agents/control/sessions/${encodeURIComponent(id)}/action`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  getAgentControlSessionLogs: (id: string, afterSeq = 0, limit = 100) =>
    apiFetch<{ logs: AgentSessionLogDto[]; next_cursor: number }>(
      `/api/agents/control/sessions/${encodeURIComponent(id)}/logs?after_seq=${afterSeq}&limit=${limit}`
    ),
  listAgentHarnessEvals: (agentId?: string) =>
    apiFetch<{ evals: AgentHarnessEvalDto[] }>(
      `/api/agents/harness-evals${agentId ? `?agent_id=${encodeURIComponent(agentId)}` : ""}`
    ),
  recordAgentHarnessEval: (req: {
    agent_id: string;
    config_json: string;
    baseline_sha256?: string;
    trace_ref?: string;
    evidence_ref?: string;
    score_candidate: number;
    score_baseline: number;
  }) =>
    apiFetch<{ ok: boolean; eval: AgentHarnessEvalDto }>("/api/agents/harness-evals", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  activateAgentHarnessEval: (id: string) =>
    apiFetch<{ ok: boolean; eval: AgentHarnessEvalDto }>(
      `/api/agents/harness-evals/${encodeURIComponent(id)}/activate`,
      { method: "POST" }
    ),
  exportAgentBundle: (req: {
    agent_id?: string;
    name?: string;
    description?: string;
    instructions?: string;
    hook_profile?: string;
    context_profile?: string;
  }) =>
    apiFetch<AgentBundleDto>("/api/agents/bundles/export", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  importAgentBundle: (req: {
    name?: string;
    skill_md: string;
    agent_yaml?: string;
    source?: string;
    author?: string;
    workspace_id?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      memory_entry: BrainMemoryEntryDto;
      shield_report: AgentShieldReportDto;
    }>("/api/agents/bundles/import", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  // BrainPass Memory Vault v2 & Continuous Learning v2.1 Instincts
  listBrainMemory: (params?: {
    q?: string;
    scope?: string;
    kind?: string;
    trust?: string;
    status?: string;
    workspace_id?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.scope && params.scope !== "all") qs.set("scope", params.scope);
    if (params?.kind && params.kind !== "all") qs.set("kind", params.kind);
    if (params?.trust && params.trust !== "all") qs.set("trust", params.trust);
    if (params?.status && params.status !== "all") qs.set("status", params.status);
    if (params?.workspace_id) qs.set("workspace_id", params.workspace_id);
    if (params?.limit) qs.set("limit", String(params.limit));
    const s = qs.toString();
    return apiFetch<{ items: BrainMemoryEntryDto[]; truncated_by_budget: boolean }>(
      `/api/brain/memory${s ? `?${s}` : ""}`
    );
  },
  createBrainMemory: (req: {
    title: string;
    kind?: string;
    scope?: string;
    workspace_id?: string;
    tags?: string[];
    body_markdown: string;
    source?: string;
    author?: string;
  }) =>
    apiFetch<{ ok: boolean; item: BrainMemoryEntryDto; injection_warnings: string[] }>(
      "/api/brain/memory",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  supersedeBrainMemory: (
    id: string,
    req: {
      title: string;
      kind?: string;
      scope?: string;
      workspace_id?: string;
      tags?: string[];
      body_markdown: string;
    }
  ) =>
    apiFetch<{ ok: boolean; superseded: BrainMemoryEntryDto; item: BrainMemoryEntryDto }>(
      `/api/brain/memory/${encodeURIComponent(id)}/supersede`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  reviewBrainMemory: (id: string, decision: "reviewed" | "rejected", reviewer?: string) =>
    apiFetch<{ ok: boolean; item: BrainMemoryEntryDto }>(
      `/api/brain/memory/${encodeURIComponent(id)}/review`,
      {
        method: "POST",
        body: JSON.stringify({ decision, reviewer: reviewer || "owner" }),
      }
    ),
  listBrainInstincts: (params?: {
    scope?: string;
    project_id?: string;
    domain?: string;
    status?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.scope && params.scope !== "all") qs.set("scope", params.scope);
    if (params?.project_id) qs.set("project_id", params.project_id);
    if (params?.domain && params.domain !== "all") qs.set("domain", params.domain);
    if (params?.status && params.status !== "all") qs.set("status", params.status);
    const s = qs.toString();
    return apiFetch<{ items: BrainInstinctDto[] }>(`/api/brain/instincts${s ? `?${s}` : ""}`);
  },
  createBrainInstinct: (req: {
    trigger_pattern: string;
    action_guidance: string;
    domain?: string;
    scope?: string;
    project_id?: string;
    project_name?: string;
    confidence?: number;
  }) =>
    apiFetch<{ ok: boolean; item: BrainInstinctDto }>("/api/brain/instincts", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  reinforceBrainInstinct: (id: string, positive: boolean, project_id?: string) =>
    apiFetch<{ ok: boolean; item: BrainInstinctDto }>(
      `/api/brain/instincts/${encodeURIComponent(id)}/reinforce`,
      {
        method: "POST",
        body: JSON.stringify({ positive, project_id: project_id || "" }),
      }
    ),
  promoteBrainInstinct: (id: string, target: "global" | "skill" = "global") =>
    apiFetch<{ ok: boolean; item: BrainInstinctDto }>(
      `/api/brain/instincts/${encodeURIComponent(id)}/promote`,
      {
        method: "POST",
        body: JSON.stringify({ target }),
      }
    ),
  deleteBrainInstinct: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/brain/instincts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  extractBrainInstincts: (project_id?: string, project_name?: string) =>
    apiFetch<{ ok: boolean; extracted: BrainInstinctDto[] }>("/api/brain/instincts/extract", {
      method: "POST",
      body: JSON.stringify({ project_id: project_id || "", project_name: project_name || "" }),
    }),
  // MonitorPass LAN Remote Edit + RolePass 4D Matrix + ConnectPass
  remoteUpdateMonitorPeer: (
    peerId: string,
    payload: {
      actor_subject_id?: string;
      role_id?: string;
      is_lan: boolean;
      device_id?: string;
      device_name: string;
      custom_name?: string;
      group_name?: string;
      physical_location?: string;
      color?: string;
      owner_name?: string;
      owner_contact_id?: string;
      owner_company_id?: string;
      allowed_contact_ids?: string[];
      notes?: string;
    }
  ) =>
    apiFetch<{ ok: boolean; delivered_p2p: boolean; note?: string }>(
      `/api/monitor/peers/${encodeURIComponent(peerId)}/remote-update`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  listRoles: () => apiFetch<RoleDefinitionDto[]>("/api/roles"),
  saveRole: (req: UpsertRoleReq, existingId?: string) =>
    apiFetch<{ ok: boolean; role: RoleDefinitionDto }>(
      existingId ? `/api/roles/${encodeURIComponent(existingId)}` : "/api/roles",
      { method: existingId ? "PUT" : "POST", body: JSON.stringify(req) }
    ),
  deleteRole: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/roles/${encodeURIComponent(id)}`, { method: "DELETE" }),
  listRoleAssignments: () => apiFetch<RoleAssignmentDto[]>("/api/roles/assignments"),
  saveRoleAssignment: (req: UpsertRoleAssignmentReq) =>
    apiFetch<{ ok: boolean; assignment: RoleAssignmentDto }>("/api/roles/assignments", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteRoleAssignment: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/roles/assignments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  evaluateRoleAccess: (req: {
    role_id?: string;
    subject_id?: string;
    machine_id?: string;
    is_lan?: boolean;
    action: string;
    requested_tokens?: number;
  }) =>
    apiFetch<RoleAccessEvalResp>("/api/roles/evaluate", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  getRoleHistory: (limit = 150, q?: string) =>
    apiFetch<RoleHistoryEntryDto[]>(
      `/api/roles/history?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ""}`
    ),
  listConnectChannels: () => apiFetch<ConnectChannelDto[]>("/api/connect/channels"),
  saveConnectChannel: (req: UpsertConnectChannelReq, existingId?: string) =>
    apiFetch<{
      ok: boolean;
      channel: ConnectChannelDto;
      secret_saved_to_vault?: boolean;
      secret_storage?: string;
      warning?: string;
    }>(
      existingId
        ? `/api/connect/channels/${encodeURIComponent(existingId)}`
        : "/api/connect/channels",
      { method: existingId ? "PUT" : "POST", body: JSON.stringify(req) }
    ),
  deleteConnectChannel: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/connect/channels/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  testConnectChannel: (id: string) =>
    apiFetch<{
      ok: boolean;
      status: string;
      detail: string;
      bot?: TelegramBotInfoDto;
      discovered_chats?: TelegramDiscoveredChatDto[];
      imported_messages?: number;
      channel?: ConnectChannelDto;
    }>(
      `/api/connect/channels/${encodeURIComponent(id)}/test`,
      { method: "POST" }
    ),
  probeTelegramBot: (req: {
    channel_id?: string;
    secret_value?: string;
    endpoint_url?: string;
  }) =>
    apiFetch<TelegramProbeResponseDto>("/api/connect/telegram/probe", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  syncConnectChannel: (channelId: string) =>
    apiFetch<ConnectSyncResponseDto>(
      `/api/connect/channels/${encodeURIComponent(channelId)}/sync`,
      { method: "POST" }
    ),
  listConnectMessages: (channelId: string, actorRoleId?: string) =>
    apiFetch<ConnectMessageDto[]>(
      `/api/connect/channels/${encodeURIComponent(channelId)}/messages?limit=120${
        actorRoleId ? `&actor_role_id=${encodeURIComponent(actorRoleId)}` : ""
      }`
    ),
  createConnectMessage: (
    channelId: string,
    req: {
      direction?: string;
      sender_kind?: string;
      sender_label?: string;
      subject?: string;
      body: string;
      status?: string;
      reply_to_id?: string;
      metadata_json?: string;
      actor_role_id?: string;
    }
  ) =>
    apiFetch<{ ok: boolean; message: ConnectMessageDto }>(
      `/api/connect/channels/${encodeURIComponent(channelId)}/messages`,
      { method: "POST", body: JSON.stringify(req) }
    ),
  updateConnectMessage: (
    messageId: string,
    req: {
      subject?: string;
      body?: string;
      status?: string;
      metadata_json?: string;
      actor_role_id?: string;
    }
  ) =>
    apiFetch<{ ok: boolean; message: ConnectMessageDto }>(
      `/api/connect/messages/${encodeURIComponent(messageId)}`,
      { method: "PUT", body: JSON.stringify(req) }
    ),
  deleteConnectMessage: (messageId: string, actorRoleId?: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/connect/messages/${encodeURIComponent(messageId)}${
        actorRoleId ? `?actor_role_id=${encodeURIComponent(actorRoleId)}` : ""
      }`,
      { method: "DELETE" }
    ),
  // BrainPass Corporate Vault Brain
  getBrainStats: () => apiFetch<BrainStatsDto>("/api/brain/stats"),
  listBrainDocs: (params?: {
    q?: string;
    source_kind?: string;
    sensitivity?: string;
    agent_id?: string;
    role_id?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.source_kind && params.source_kind !== "all") {
      qs.set("source_kind", params.source_kind);
    }
    if (params?.sensitivity && params.sensitivity !== "all") {
      qs.set("sensitivity", params.sensitivity);
    }
    if (params?.agent_id) qs.set("agent_id", params.agent_id);
    if (params?.role_id) qs.set("role_id", params.role_id);
    if (params?.limit) qs.set("limit", String(params.limit));
    const tail = qs.toString();
    return apiFetch<BrainDocDto[]>(`/api/brain/docs${tail ? `?${tail}` : ""}`);
  },
  getBrainDoc: (id: string) =>
    apiFetch<BrainDocDto>(`/api/brain/docs/${encodeURIComponent(id)}`),
  updateBrainDocAccess: (
    id: string,
    req: {
      sensitivity: string;
      allowed_role_ids: string[];
      allowed_agent_ids: string[];
      tags?: string[];
    }
  ) =>
    apiFetch<{ ok: boolean; doc: BrainDocDto }>(
      `/api/brain/docs/${encodeURIComponent(id)}/access`,
      { method: "PUT", body: JSON.stringify(req) }
    ),
  deleteBrainDoc: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/brain/docs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  rehydrateBrainDoc: (id: string, actorRoleId?: string) =>
    apiFetch<BrainRehydrateResp>(`/api/brain/docs/${encodeURIComponent(id)}/rehydrate`, {
      method: "POST",
      body: JSON.stringify(actorRoleId ? { actor_role_id: actorRoleId } : {}),
    }),
  ingestBrainManual: (req: {
    source_kind?: string;
    source_uri?: string;
    title: string;
    raw_markdown: string;
    sensitivity: string;
    allowed_role_ids?: string[];
    allowed_agent_ids?: string[];
    tags?: string[];
  }) =>
    apiFetch<{ ok: boolean; doc: BrainDocDto }>("/api/brain/ingest/manual", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  ingestBrainFolder: (req: {
    path: string;
    paths?: string[];
    sensitivity: string;
    allowed_role_ids?: string[];
    allowed_agent_ids?: string[];
    tags?: string[];
    max_files?: number;
    force_reindex?: boolean;
  }) =>
    apiFetch<BrainIngestResultDto>("/api/brain/ingest/folder", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  ingestBrainSources: (req: {
    include_connect: boolean;
    include_talk: boolean;
    include_notes: boolean;
    include_drives: boolean;
    include_cloud?: boolean;
    sensitivity: string;
  }) =>
    apiFetch<BrainIngestResultDto>("/api/brain/ingest/sources", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  ingestBrainQueue: (req: {
    path: string;
    paths?: string[];
    distribution_mode?: "own_machines" | "space_network";
    title?: string;
    sensitivity?: string;
    max_files?: number;
    execute_now?: boolean;
  }) =>
    apiFetch<{ ok: boolean; job: QueueJobDto; file_count?: number }>(
      "/api/brain/ingest/queue",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  enrichBrainDoc: (
    id: string,
    req?: { model?: string; actor_role_id?: string }
  ) =>
    apiFetch<{ ok: boolean; doc: BrainDocDto; summary: string; engine: string }>(
      `/api/brain/docs/${encodeURIComponent(id)}/enrich`,
      {
        method: "POST",
        body: JSON.stringify(req ?? {}),
      }
    ),
  listBrainWatchers: () => apiFetch<BrainWatchRuleDto[]>("/api/brain/watchers"),
  upsertBrainWatcher: (req: UpsertBrainWatchRuleReq) =>
    apiFetch<{ ok: boolean; rule: BrainWatchRuleDto }>("/api/brain/watchers", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  updateBrainWatcher: (id: string, req: UpsertBrainWatchRuleReq) =>
    apiFetch<{ ok: boolean; rule: BrainWatchRuleDto }>(
      `/api/brain/watchers/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(req),
      }
    ),
  deleteBrainWatcher: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/brain/watchers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  runBrainWatcher: (id: string) =>
    apiFetch<{ ok: boolean; ingested: number; status: string }>(
      `/api/brain/watchers/${encodeURIComponent(id)}/run`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  getBrainComplianceReport: () =>
    apiFetch<BrainComplianceReportDto>("/api/brain/compliance-report"),
  anonimCapabilities: () =>
    apiFetch<AnonimCapabilitiesDto>("/api/anonim/capabilities"),
  mdpassFormats: () =>
    apiFetch<MdPassFormatsDto>("/api/mdpass/formats"),
  mdpassConvert: (req: MdPassConvertReq) =>
    apiFetch<MdPassConvertRes>("/api/mdpass/convert", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  mdpassBatch: (req: MdPassBatchReq) =>
    apiFetch<MdPassBatchRes>("/api/mdpass/batch", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  anonimScan: (req: { path: string; paths?: string[]; include_subfolders?: boolean; max_files?: number }) =>
    apiFetch<AnonimScanResultDto>("/api/anonim/scan", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  anonimProcess: (req: AnonimProcessReq) =>
    apiFetch<{ ok: boolean; job?: AnonimJobDto | null; items: AnonimItemDto[] }>(
      "/api/anonim/process",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  listAnonimJobs: () => apiFetch<AnonimJobDto[]>("/api/anonim/jobs"),
  listAnonimItems: (params?: { q?: string; media_kind?: string; job_id?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.media_kind && params.media_kind !== "all") qs.set("media_kind", params.media_kind);
    if (params?.job_id) qs.set("job_id", params.job_id);
    if (params?.limit) qs.set("limit", String(params.limit));
    const qstr = qs.toString();
    return apiFetch<AnonimItemDto[]>(`/api/anonim/items${qstr ? `?${qstr}` : ""}`);
  },
  getAnonimItem: (id: string) =>
    apiFetch<AnonimItemDto>(`/api/anonim/items/${encodeURIComponent(id)}`),
  deleteAnonimItem: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/anonim/items/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  rehydrateAnonimItem: (id: string) =>
    apiFetch<{ ok: boolean; markdown_rehydrated: string }>(
      `/api/anonim/items/${encodeURIComponent(id)}/rehydrate`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  listAnonimEntityLinks: () => apiFetch<AnonimEntityLinkDto[]>("/api/anonim/entity-links"),
  saveAnonimRedactedImage: (req: AnonimSaveRedactedImageReq) =>
    apiFetch<{ ok: boolean; redacted_image_path: string; item?: AnonimItemDto | null }>(
      "/api/anonim/image/save-redacted",
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    ),
  anonimMediaPreviewUrl: async (path: string): Promise<string> => {
    const conn = await getDaemonConnection();
    return `${conn.url}/api/anonim/media-preview?path=${encodeURIComponent(path)}&token=${encodeURIComponent(conn.token)}`;
  },
  listQueueEnclaves: () => apiFetch<ConfidentialEnclaveDto[]>("/api/queue/enclaves"),
  upsertQueueEnclave: (req: UpsertConfidentialEnclaveReq) =>
    apiFetch<{ ok: boolean; enclave: ConfidentialEnclaveDto }>("/api/queue/enclaves", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  deleteQueueEnclave: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/queue/enclaves/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  verifyQueueEnclave: (id: string) =>
    apiFetch<EnclaveAttestationVerifyDto>(
      `/api/queue/enclaves/${encodeURIComponent(id)}/verify`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  // S1: QueuePass VRAM-aware Local Compute Scheduler (P0..P3 + L-MOD-6)
  localSchedulerState: () =>
    apiFetch<LocalSchedulerStateDto>("/api/queue/local-scheduler/state"),
  enqueueLocalSlot: (req: {
    job_id: string;
    thread_id?: string;
    node_id?: string;
    priority_tier?: number;
    model_id: string;
    num_ctx: number;
    model_weights_mb?: number;
    batch_size?: number;
    sensitivity_class?: string;
    target_trust_tier?: number;
  }) =>
    apiFetch<{ ok: boolean; slot: LocalComputeSlotDto }>(
      "/api/queue/local-scheduler/enqueue",
      { method: "POST", body: JSON.stringify(req) }
    ),
  boostLocalSlot: (id: string) =>
    apiFetch<{ ok: boolean; slot: LocalComputeSlotDto }>(
      `/api/queue/local-scheduler/${encodeURIComponent(id)}/boost`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  rerouteLocalSlot: (
    id: string,
    target_node_id: string,
    target_trust_tier = 0
  ) =>
    apiFetch<{ ok: boolean; slot: LocalComputeSlotDto }>(
      `/api/queue/local-scheduler/${encodeURIComponent(id)}/reroute`,
      {
        method: "POST",
        body: JSON.stringify({ target_node_id, target_trust_tier }),
      }
    ),
  releaseLocalSlotPause: (id: string) =>
    apiFetch<{ ok: boolean; state: string }>(
      `/api/queue/local-scheduler/${encodeURIComponent(id)}/release-pause`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  // S1: TalkPass <-> ProjectPass Swarm M5
  createTaskFromTalkMessage: (
    messageId: string,
    req: {
      project_id: string;
      title: string;
      body?: string;
      assignee_id?: string;
      assignee_name?: string;
      priority?: string;
    }
  ) =>
    apiFetch<{ ok: boolean; task: { id: string; project_id: string; title: string } }>(
      `/api/v1/talk/messages/${encodeURIComponent(messageId)}/create-task`,
      { method: "POST", body: JSON.stringify(req) }
    ),
  amendTaskFromTalkMessage: (
    messageId: string,
    taskId: string,
    req: { project_id: string; amendment_text: string }
  ) =>
    apiFetch<{ ok: boolean; task: { id: string; project_id: string; title: string } }>(
      `/api/v1/talk/messages/${encodeURIComponent(messageId)}/amend-task/${encodeURIComponent(taskId)}`,
      { method: "POST", body: JSON.stringify(req) }
    ),
  reassignEscalationHuman: (escalationId: string, routed_to_user_id: string) =>
    apiFetch<{ ok: boolean; escalation: import("../types/api").ProjectTaskEscalationDto }>(
      `/api/v1/escalations/${encodeURIComponent(escalationId)}/reassign-human`,
      { method: "POST", body: JSON.stringify({ routed_to_user_id }) }
    ),
  listAgentRatings: (taskCategory?: string) =>
    apiFetch<{ items: AgentCategoryRatingDto[]; ai_only_policy: string }>(
      `/api/v1/agents/ratings${taskCategory ? `?task_category=${encodeURIComponent(taskCategory)}` : ""}`
    ),
  runProjectImportWizard: (req: {
    local_path: string;
    project_name?: string;
    is_private?: boolean;
    dry_run?: boolean;
  }) =>
    apiFetch<ProjectImportWizardResultDto>("/api/v1/projects/import-wizard", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  // P3: Dynamic Module Manager (Ed25519 + 7d offline grace + SP_STORE_BUILD guard) & GovConnector (L-MOD-2)
  getModuleEntitlements: () =>
    apiFetch<ModuleEntitlementsRespDto>("/api/v1/modules/entitlements"),
  requestModuleDownloadTicket: (slug: string, req?: { os?: string; arch?: string; current_version?: string }) =>
    apiFetch<Record<string, unknown>>(
      `/api/v1/modules/${encodeURIComponent(slug)}/download-ticket`,
      { method: "POST", body: JSON.stringify(req ?? {}) }
    ),
  getGovConnectorStatus: () =>
    apiFetch<GovConnectorStatusDto>("/api/v1/gov-connector/status"),
  updateGovConnectorConfig: (cfg: { fail_mode: "base_floor" | "strict_lock"; companion_url: string }) =>
    apiFetch<{ ok: boolean }>("/api/v1/gov-connector/config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  aiVoiceConsentList: () =>
    apiFetch<{ consents: Array<{ voice_consent_id: string; subject_full_name: string; subject_email: string; allow_personal_internal: boolean; allow_commercial_public: boolean; allow_team_sharing: boolean; local_only: boolean; status: string; created_at_ms: number; revoked_at_ms?: number | null }> }>("/api/ai/voice-consent"),
  aiVoiceConsentCreate: (req: {
    subject_full_name: string;
    subject_email: string;
    controller_name?: string;
    allow_personal_internal: boolean;
    allow_commercial_public: boolean;
    commercial_scope_channels_and_territory?: string;
    valid_until_date?: string;
    allow_team_sharing: boolean;
    signed_by_subject: boolean;
  }) =>
    apiFetch<{ ok: boolean; consent: { voice_consent_id: string; status: string } }>("/api/ai/voice-consent", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  aiVoiceConsentRevoke: (id: string) =>
    apiFetch<{ ok: boolean; cascade_deleted_targets: string[] }>(`/api/ai/voice-consent/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  aiAnnexIiiRequestReview: (req: {
    agent_name: string;
    approval_id?: string;
    decision_summary?: string;
    requester_comment?: string;
    project_id?: string;
  }) =>
    apiFetch<{ ok: boolean; review_id: string; status: string; retention_years: number; projectpass_task_id?: string | null }>("/api/ai/annex-iii/review", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  aiProvenance: (req: {
    watermark: "AudioSeal" | "C2PA";
    model_id: string;
    commercial_ok?: boolean;
    voice_consent_id?: string | null;
  }) =>
    apiFetch<{ ai_generated: boolean; standard: string; watermark: string; model_id: string; commercial_ok: boolean; voice_consent_id: string | null; generated_at_utc: string }>("/api/ai/provenance", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  vaultDbEncryptionStatus: () =>
    apiFetch<{
      encrypted: boolean;
      mode: string;
      cipher: string;
      db_path: string;
      db_bytes: number;
      on_disk_header_is_plaintext: boolean;
      key_file_present: boolean;
      last_blake3?: string | null;
    }>("/api/vault/db-encryption"),
  vaultSetDbEncryption: (encrypted: boolean, confirmed_risk: boolean) =>
    apiFetch<{
      encrypted: boolean;
      mode: string;
      cipher: string;
      db_path: string;
      db_bytes: number;
      on_disk_header_is_plaintext: boolean;
      key_file_present: boolean;
      last_blake3?: string | null;
    }>("/api/vault/db-encryption", {
      method: "PUT",
      body: JSON.stringify({ encrypted, confirmed_risk }),
    }),
  authDeleteAccount: () =>
    apiFetch<{ ok: boolean; portal_url: string; local_session_cleared: boolean }>(
      "/api/auth/skillpass/delete-account",
      { method: "POST", body: JSON.stringify({}) }
    ),
  signpassState: () => apiFetch<SignPassStateResponseDto>("/api/signpass/state"),
  signpassSummary: () => apiFetch<SignPassEnvelopeSummaryDto[]>("/api/signpass/envelopes/summary"),
  signpassGetEnvelope: (id: string) =>
    apiFetch<SignPassEnvelopeDto>(`/api/signpass/envelopes/${encodeURIComponent(id)}`),
  signpassCreateEnvelope: (req: {
    title: string;
    description?: string;
    provider_id?: string;
    provider_kind?: SignPassProviderKind;
    requested_level?: SignPassLevel;
    doc_mdp_mode?: SignPassDocMdpMode;
    auth_policy?: SignPassAuthPolicy;
    sequential_order?: boolean;
    retention_days?: number;
    archive_years?: number;
    source_file_name?: string;
    source_uri?: string;
    project_id?: string;
    project_task_id?: string;
    template_id?: string;
    template_vars?: Record<string, string>;
    signers?: SignPassSignerDto[];
    fields?: SignPassFieldDto[];
    body_text?: string;
  }) =>
    apiFetch<SignPassEnvelopeDto>("/api/signpass/envelopes", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassUpdateEnvelope: (
    id: string,
    req: Partial<{
      title: string;
      description: string;
      provider_id: string;
      provider_kind: SignPassProviderKind;
      requested_level: SignPassLevel;
      doc_mdp_mode: SignPassDocMdpMode;
      auth_policy: SignPassAuthPolicy;
      sequential_order: boolean;
      project_id: string;
      project_task_id: string;
      signers: SignPassSignerDto[];
      fields: SignPassFieldDto[];
    }>
  ) =>
    apiFetch<SignPassEnvelopeDto>(`/api/signpass/envelopes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  signpassDeleteEnvelope: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/signpass/envelopes/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  signpassUploadPdf: (id: string, file_name: string, pdf_base64: string) =>
    apiFetch<SignPassEnvelopeDto>(`/api/signpass/envelopes/${encodeURIComponent(id)}/upload-pdf`, {
      method: "POST",
      body: JSON.stringify({ file_name, pdf_base64 }),
    }),
  signpassPdfUrl: async (id: string): Promise<string> => {
    const conn = await getDaemonConnection();
    return `${conn.url}/api/signpass/envelopes/${encodeURIComponent(id)}/pdf?token=${encodeURIComponent(conn.token)}`;
  },
  signpassPrepareReview: (
    id: string,
    req: { summary_points: string[]; risk_flags: string[]; anonim_checked: boolean }
  ) =>
    apiFetch<SignPassEnvelopeDto>(
      `/api/signpass/envelopes/${encodeURIComponent(id)}/prepare-review`,
      { method: "POST", body: JSON.stringify(req) }
    ),
  signpassSendEnvelope: (
    id: string,
    req?: {
      delivery_methods?: string[];
      talk_channel_id?: string;
      connect_channel_id?: string;
      custom_message?: string;
    }
  ) =>
    apiFetch<{
      ok: boolean;
      envelope: SignPassEnvelopeDto;
      dispatch: { external_agreement_id: string; message: string };
      delivery_results?: Array<{ method: string; target: string; ok: boolean; detail: string }>;
      mailto_url?: string | null;
      archive_pdf_uri?: string;
      archive_pdf_path?: string;
      sign_portal_url?: string;
    }>(
      `/api/signpass/envelopes/${encodeURIComponent(id)}/send`,
      { method: "POST", body: JSON.stringify(req || {}) }
    ),
  signpassUpdateReminderSettings: (req: SignPassReminderConfigDto) =>
    apiFetch<SignPassReminderConfigDto>("/api/signpass/reminder-settings", {
      method: "PUT",
      body: JSON.stringify(req),
    }),
  signpassSignLocal: (
    id: string,
    req: { signer_id?: string; cert_id?: string; signer_name?: string }
  ) =>
    apiFetch<{ ok: boolean; envelope: SignPassEnvelopeDto; notes: string[] }>(
      `/api/signpass/envelopes/${encodeURIComponent(id)}/sign-local`,
      { method: "POST", body: JSON.stringify(req) }
    ),
  signpassEnvelopeAction: (id: string, action: "void" | "remind") =>
    apiFetch<SignPassEnvelopeDto>(
      `/api/signpass/envelopes/${encodeURIComponent(id)}/action/${action}`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  signpassVerify: (req: { pdf_base64?: string; envelope_id?: string }) =>
    apiFetch<SignPassVerifyReportDto>("/api/signpass/verify", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassGenerateDigitalId: (req: {
    label?: string;
    common_name: string;
    organization?: string;
    email?: string;
    validity_days?: number;
    install_in_os_store?: boolean;
  }) =>
    apiFetch<{ ok: boolean; cert: SignPassLocalCertDto; os_note: string }>(
      "/api/signpass/digital-ids/generate",
      { method: "POST", body: JSON.stringify(req) }
    ),
  signpassInstallCertOs: (id: string) =>
    apiFetch<{ ok: boolean; message: string }>(
      `/api/signpass/digital-ids/${encodeURIComponent(id)}/install-os`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  signpassDeleteCert: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/signpass/digital-ids/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  signpassUpsertProvider: (req: {
    id?: string;
    kind: SignPassProviderKind;
    display_name: string;
    enabled: boolean;
    is_default: boolean;
    priority_rank: number;
    base_url?: string;
    region_shard?: string;
    environment?: string;
    oauth_client_id?: string;
    database_name?: string;
    account_label?: string;
    tsa_url?: string;
    gdpr_external_opt_in: boolean;
    api_secret_plaintext?: string;
  }) =>
    apiFetch<SignPassProviderConfigDto>("/api/signpass/providers", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassDeleteProvider: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/signpass/providers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  signpassTestProvider: (id: string) =>
    apiFetch<{ ok: boolean; provider: string; has_secret: boolean; gdpr_opt_in: boolean; message: string }>(
      `/api/signpass/providers/${encodeURIComponent(id)}/test`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  signpassAdobeOauthStart: (region_shard: string, client_id: string) =>
    apiFetch<{ ok: boolean; authorize_url: string; redirect_uri: string }>(
      "/api/signpass/providers/adobe/oauth-start",
      { method: "POST", body: JSON.stringify({ region_shard, client_id }) }
    ),
  signpassUpsertTemplate: (req: {
    id?: string;
    name: string;
    category?: string;
    description?: string;
    provider_kind?: SignPassProviderKind;
    requested_level?: SignPassLevel;
    doc_mdp_mode?: SignPassDocMdpMode;
    variables?: string[];
    body_markdown?: string;
  }) =>
    apiFetch<SignPassTemplateDto>("/api/signpass/templates", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassDeleteTemplate: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/signpass/templates/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  signpassBulkSend: (req: { template_id: string; rows: SignPassBulkRow[]; project_id?: string }) =>
    apiFetch<SignPassBulkResultDto>("/api/signpass/bulk-send", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassCreateStamp: (req: {
    label: string;
    kind?: string;
    svg_data?: string;
    png_data_url?: string;
    source_app?: string;
  }) =>
    apiFetch<SignPassStampDto>("/api/signpass/stamps", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  signpassDeleteStamp: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/signpass/stamps/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  signpassCraftOpenPdf: (envelope_id: string) =>
    apiFetch<{ ok: boolean; message: string }>("/api/signpass/craft/open-pdf", {
      method: "POST",
      body: JSON.stringify({ envelope_id }),
    }),
  signpassSyncEvents: (since?: number) =>
    apiFetch<{ ok: boolean; offline?: boolean; cursor?: number; events: unknown[] }>(
      `/api/signpass/sync-events${since !== undefined ? `?since=${since}` : ""}`,
      { method: "POST", body: JSON.stringify({}) }
    ),
};

export async function getLocalShareUrl(slug: string, inline = false): Promise<string> {
  const conn = await getDaemonConnection();
  return `${conn.url}/s/${encodeURIComponent(slug)}${inline ? "?inline=1" : ""}`;
}

export async function connectSignalSocket(
  room: string,
  peer: string,
  onMessage: (envelope: Record<string, unknown>) => void
): Promise<{
  send: (payload: Record<string, unknown>) => void;
  close: () => void;
}> {
  const conn = await getDaemonConnection();
  const wsBase = conn.url.replace(/^http/, "ws");
  let closed = false;
  let ws: WebSocket | null = null;
  let timer: number | undefined;
  const pendingQueue: string[] = [];

  const openSocket = () => {
    if (closed) return;
    ws = new WebSocket(
      `${wsBase}/ws/signal?room=${encodeURIComponent(room)}&peer=${encodeURIComponent(peer)}&token=${encodeURIComponent(conn.token)}`
    );
    ws.onopen = () => {
      while (pendingQueue.length > 0 && ws?.readyState === WebSocket.OPEN) {
        const next = pendingQueue.shift();
        if (next) ws.send(next);
      }
    };
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        onMessage(parsed);
      } catch {
        // ignore non-json frames
      }
    };
    ws.onclose = () => {
      if (!closed) {
        timer = window.setTimeout(openSocket, 1800);
      }
    };
  };

  openSocket();

  return {
    send: (payload: Record<string, unknown>) => {
      const encoded = JSON.stringify({ room, peer, ...payload });
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(encoded);
      } else {
        pendingQueue.push(encoded);
      }
    },
    close: () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      ws?.close();
    },
  };
}

export async function getPublicCallGuestUrl(room: string): Promise<string> {
  const conn = await getDaemonConnection();
  const base = conn.url.replace(/\/+$/, "");
  return `${base}/call/${encodeURIComponent(room)}`;
}

export async function getPublicCallFallbackWsUrl(room: string, peer: string): Promise<string> {
  const conn = await getDaemonConnection();
  const wsBase = conn.url.replace(/^http/, "ws").replace(/\/+$/, "");
  return `${wsBase}/ws/call?room=${encodeURIComponent(room)}&peer=${encodeURIComponent(peer)}`;
}

export async function getPublicCallWsUrl(room: string, peer: string): Promise<string> {
  const eff = resolveEffectiveEndpoints(readCachedSovereignty());
  if (eff.mode === "local_only" || !eff.signal_ws_url) {
    return getPublicCallFallbackWsUrl(room, peer);
  }
  let safeRoom = room.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  if (safeRoom.length < 4) {
    safeRoom = `${safeRoom}_room`.slice(0, 80);
  }
  const base = eff.signal_ws_url.replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(safeRoom)}?peer=${encodeURIComponent(peer)}`;
}

export async function openAppWindow(appId: string, title: string): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_app_window", { appId, title });
    return;
  }
  const conn = await getDaemonConnection();
  const url = new URL(window.location.href);
  url.searchParams.set("app", appId);
  if (conn.token && !url.searchParams.get("token")) {
    url.searchParams.set("token", conn.token);
  }
  window.open(url.toString(), `skillpass-${appId}`, "width=1120,height=740");
}

export async function openNoteWindow(noteId: string, title: string): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_note_window", { noteId, title });
    return;
  }
  const conn = await getDaemonConnection();
  const url = new URL(window.location.href);
  url.searchParams.set("app", "notespass");
  url.searchParams.set("note", noteId);
  if (conn.token && !url.searchParams.get("token")) {
    url.searchParams.set("token", conn.token);
  }
  window.open(url.toString(), `skillpass-note-${noteId}`, "width=680,height=640");
}

export async function openWebPassWindow(url: string, title: string): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__ && !isMobileStoreBuild()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_webpass_window", { url, title });
      return;
    } catch {
      // fall through to external browser
    }
  }
  await openExternalBrowserUrl(url);
}

export interface WebPassShellContextPayload {
  authenticated: boolean;
  sub: string;
  email: string;
  theme: string;
  lang: string;
}

export async function mountEmbeddedWebPass(opts: {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  context?: WebPassShellContextPayload;
}): Promise<boolean> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return false;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("mount_embedded_webpass", opts);
    return true;
  } catch {
    return false;
  }
}

export async function syncEmbeddedWebPassBounds(opts: {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("sync_embedded_webpass_bounds", opts);
  } catch {
    // ignore
  }
}

export async function syncEmbeddedWebPassContext(
  context: WebPassShellContextPayload
): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("sync_embedded_webpass_context", { context });
  } catch {
    // ignore
  }
}

export async function triggerEmbeddedWebPassSsoLogin(
  context?: WebPassShellContextPayload
): Promise<boolean> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return false;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return Boolean(await invoke("trigger_embedded_webpass_sso_login", { context }));
  } catch {
    return false;
  }
}

export async function reloadEmbeddedWebPass(): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("reload_embedded_webpass");
  } catch {
    // ignore
  }
}

export async function openSkillPassIdAuthWindow(
  url: string,
  title?: string
): Promise<boolean> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return false;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_skillpass_id_auth_window", { url, title });
    return true;
  } catch {
    return false;
  }
}

export async function closeWebPassAuthWindows(): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("close_webpass_auth_windows");
  } catch {
    // ignore
  }
}

export function notifyWebPassOverlay(id: string, open: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("skillpass:native-overlay", { detail: { id, open } })
  );
}

export async function hideEmbeddedWebPass(): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("hide_embedded_webpass");
  } catch {
    // ignore
  }
}

export async function openOrbitSpaceDeck(): Promise<void> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__ || isMobileStoreBuild()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_orbit_space_deck");
  } catch {
    // ignore
  }
}

export async function focusMainWindow(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("focus_main_window");
    } catch {
      // best effort
    }
  }
}

export async function getTalkOverlayCapabilities(): Promise<TalkOverlayCapabilitiesDto | null> {
  if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) {
    if (typeof window !== "undefined" && window.SkillPassAndroid) {
      return {
        platform: "android",
        supports_floating_bubble: true,
        supports_native_push: true,
        wayland_limited: false,
        macos_floating_dock: false,
      };
    }
    return {
      platform: "web",
      supports_floating_bubble: false,
      supports_native_push: typeof Notification !== "undefined",
      wayland_limited: false,
      macos_floating_dock: false,
    };
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<TalkOverlayCapabilitiesDto>("get_talk_overlay_capabilities");
  } catch {
    return null;
  }
}

export async function showTalkBubble(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("show_talk_bubble");
  }
}

export async function hideTalkBubble(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("hide_talk_bubble");
  }
}

export async function moveTalkBubbleBy(dx: number, dy: number): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("move_talk_bubble_by", { dx, dy });
  }
}

export async function snapTalkBubbleToEdge(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("snap_talk_bubble_to_edge");
  }
}

export async function setTalkBubbleExpanded(
  extraHeight: number,
  headCount = 0,
  menuOpen = false
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_talk_bubble_expanded", {
        extraHeight,
        headCount,
        menuOpen,
      });
    } catch {
      // ignore on older runtimes
    }
  }
}

export async function toggleTalkPopover(channelId?: string | null): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("toggle_talk_popover", { channelId: channelId ?? null });
  }
}

export async function toggleTalkQuickHub(
  tab?: "chat" | "rooms" | "clippass" | null
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("toggle_talk_quick_hub", { tab: tab ?? null });
  }
}

export async function openTalkQuickHub(
  tab?: "chat" | "rooms" | "clippass" | null
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_talk_quick_hub", { tab: tab ?? null });
  }
}

export interface TalkOverlayVisibilityDto {
  bubble_visible: boolean;
  popover_visible: boolean;
}

export async function getTalkOverlayState(): Promise<TalkOverlayVisibilityDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<TalkOverlayVisibilityDto>("get_talk_overlay_state");
    } catch {
      return { bubble_visible: false, popover_visible: false };
    }
  }
  return { bubble_visible: false, popover_visible: false };
}

export async function openPassAppInMain(
  appId: string,
  action?: string | null
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_pass_app_in_main", {
      appId,
      action: action ?? null,
    });
  }
}

export interface GlobalShortcutsDto {
  talk_hub: string;
  clippass: string;
  screenpass: string;
  recordpass_dictate: string;
  recordpass_polish: string;
}

export async function getGlobalShortcuts(): Promise<GlobalShortcutsDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<GlobalShortcutsDto>("get_global_shortcuts");
    } catch {
      // fall through to platform default hints
    }
  }
  const isMac =
    typeof navigator !== "undefined" && /mac|darwin/i.test(navigator.platform || navigator.userAgent);
  return isMac
    ? { talk_hub: "⌥⇧Space", clippass: "⌥⇧C", screenpass: "⌥⇧R", recordpass_dictate: "⌥⇧D", recordpass_polish: "⌥⇧P" }
    : { talk_hub: "Alt+Shift+Space", clippass: "Alt+Shift+C", screenpass: "Alt+Shift+R", recordpass_dictate: "Alt+Shift+D", recordpass_polish: "Alt+Shift+P" };
}

export interface PendingBubbleMsgDto {
  id: string;
  channel_id: string;
  channel_name: string;
  sender: string;
  body: string;
  created_at_ms: number;
}

export async function getPendingTalkBubbles(): Promise<PendingBubbleMsgDto[]> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<PendingBubbleMsgDto[]>("get_pending_talk_bubbles");
    } catch {
      return [];
    }
  }
  return [];
}

export async function clearPendingTalkBubble(channelId?: string | null): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("clear_pending_talk_bubble", { channelId: channelId ?? null });
    } catch {
      // ignore
    }
  }
}

export async function markTalkChannelRead(channelId: string): Promise<void> {
  const clean = String(channelId || "").trim();
  if (!clean) return;
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent("talk-channel-read", { detail: { channelId: clean } }));
    } catch {
      // ignore
    }
    if (window.__TAURI_INTERNALS__) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("mark_talk_channel_read", { channelId: clean });
      } catch {
        // ignore
      }
    }
  }
}

export async function setTalkActiveView(
  active: boolean,
  channelId?: string | null
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_talk_active_view", {
        active,
        channelId: channelId ?? null,
      });
    } catch {
      // ignore
    }
  }
}

export async function openTalkChannelInMain(channelId?: string | null): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_talk_channel_in_main", { channelId: channelId ?? null });
  }
}

export async function sendTalkNativeNotification(payload: {
  title: string;
  body: string;
  channelId?: string | null;
  sound?: boolean;
}): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    if (window.SkillPassAndroid) {
      showAndroidTalkNotification({
        channelId: payload.channelId || "chn_general",
        channelName: "TalkPass",
        senderName: payload.title,
        body: payload.body,
        soundEnabled: payload.sound ?? true,
        bubbleEnabled: true,
      });
      return;
    }
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("send_talk_native_notification", {
      title: payload.title,
      body: payload.body,
      channelId: payload.channelId ?? null,
      sound: payload.sound ?? true,
    });
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    new Notification(payload.title, { body: payload.body });
  }
}

export async function subscribeTransferEvents(
  onEvent: (ev: TransferEvent) => void
): Promise<() => void> {
  const conn = await getDaemonConnection();
  const wsBase = conn.url.replace(/^http/, "ws");
  let closed = false;
  let ws: WebSocket | null = null;
  let timer: number | undefined;

  const connect = () => {
    if (closed) return;
    ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(conn.token)}`);
    ws.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as TransferEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      if (!closed) {
        timer = window.setTimeout(connect, 1500);
      }
    };
  };

  connect();
  return () => {
    closed = true;
    if (timer) window.clearTimeout(timer);
    ws?.close();
  };
}

export interface LocalComputeSlotDto {
  id: string;
  job_id: string;
  thread_id: string;
  node_id: string;
  priority_tier: number;
  model_id: string;
  num_ctx: number;
  est_vram_mb: number;
  state: string;
  skip_count: number;
  sensitivity_class: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface LocalSchedulerStateDto {
  ram_total_mb: number;
  ram_available_mb: number;
  safety_margin_mb: number;
  thermal_throttle_celsius: number;
  thermal_throttled: boolean;
  active_model_id: string;
  lmod6_policy: string;
  priority_tiers: Array<{ tier: number; code: string }>;
  slots: LocalComputeSlotDto[];
}

export interface AgentCategoryRatingDto {
  agent_id: string;
  model_id: string;
  task_category: string;
  first_pass_count: number;
  send_back_count: number;
  strike_3_count: number;
  ewma_score: number;
  updated_at_ms: number;
}

export interface ProjectImportWizardResultDto {
  ok: boolean;
  dry_run: boolean;
  project_name: string;
  is_private: boolean;
  files_scanned: number;
  stacks?: { rust: boolean; typescript: boolean; python: boolean };
  secret_warnings: string[];
  steps?: string[];
  project?: { id: string; name: string };
  epic?: { id: string; title: string };
}

export interface ModuleEntitlementItemDto {
  slug: string;
  app_id: string;
  name: string;
  tagline_hu: string;
  tagline_en: string;
  vendor: string;
  latest_version: string;
  min_shell_version: string;
  installed: boolean;
  entitled: boolean;
  status: string;
  revocation_epoch: number;
  local_files_preserved: boolean;
}

export interface ModuleEntitlementsRespDto {
  is_store_managed_build: boolean;
  source: string;
  offline_grace_days: number;
  anti_lock_in: boolean;
  items: ModuleEntitlementItemDto[];
}

export interface GovConnectorStatusDto {
  govpass_installed: boolean;
  govpass_connected: boolean;
  fail_mode: "base_floor" | "strict_lock";
  timeout_ms: number;
  base_safety_floor_active: boolean;
  is_store_managed_build: boolean;
}

// ── RecordPass DTOs & Native Helpers ──────────────────────────────────────────

export interface RecordPassAppStyleRule {
  app_pattern: string;
  style_preset: string;
}

export interface RecordPassSettingsDto {
  model_id: string;
  language: string;
  vad_enabled: boolean;
  vad_silence_threshold: number;
  idle_unload_sec: number;
  auto_paste: boolean;
  restore_clipboard: boolean;
  sound_cues: boolean;
  capture_app_context: boolean;
  capture_browser_url: boolean;
  default_style: string;
  app_style_rules: RecordPassAppStyleRule[];
  retention_days: number;
  local_only_formatting: boolean;
  ollama_model: string;
  hotkey_dictate: string;
  hotkey_polish: string;
  preferred_mic: string;
  wizard_completed: boolean;
  asr_engine?: string;
  native_whisper_model?: string;
  whisper_cli_path?: string;
  auto_qa_polish?: boolean;
  qa_ollama_model?: string;
  macos_speech_allow_server?: boolean;
  cloud_asr_provider?: string;
  cloud_asr_model?: string;
  cloud_asr_api_key?: string;
  use_native_mac_audio?: boolean;
  max_recording_minutes?: number;
  chunk_interval_sec?: number;
}

export interface SyncTombstoneDto {
  entity_type: string;
  entity_id: string;
  state: "trashed" | "purged" | string;
  deleted_at_ms: number;
  device_id?: string;
  title?: string;
  payload_json?: string;
}

export interface SyncCoordinatorStatusDto {
  phase: "idle" | "syncing" | "offline_queued" | "auth_required" | "zk_locked" | "disabled" | "error" | string;
  cloud_sync_enabled: boolean;
  authenticated: boolean;
  dirty: boolean;
  pending_changes: number;
  revision: number;
  last_sync_at_ms: number;
  last_pull_at_ms: number;
  last_push_at_ms: number;
  last_etag: string;
  last_error: string;
  consecutive_failures: number;
  trash_count: number;
  p2p_peers_synced: number;
}

export interface LivePassRoomDto {
  id: string;
  slug: string;
  title: string;
  mode: "meeting" | "webinar" | string;
  host_name: string;
  linked_talk_channel_id: string;
  linked_project_id: string;
  transport_mode: "hybrid" | "sfu" | "p2p" | string;
  sfu_url: string;
  e2ee_enabled: boolean;
  lobby_enabled: boolean;
  has_invite_token: boolean;
  scheduled_at_ms: number;
  status: "scheduled" | "lobby" | "live" | "ended" | "archived" | string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassMetricsDto {
  total_dictations: number;
  total_words: number;
  total_polish: number;
  total_dictionary_entries: number;
  total_notes: number;
  total_meetings: number;
  total_links: number;
  total_calendar_events: number;
  avg_asr_latency_ms: number;
  avg_paste_latency_ms: number;
}

export interface RecordPassCpuStatusDto {
  cpu_cores: number;
  total_ram_mb: number;
  available_ram_mb: number;
  recommended_model_id: string;
  has_whisper_cli: boolean;
  whisper_cli_path?: string;
  native_models_dir?: string;
  native_models_installed?: string[];
  has_ollama: boolean;
  ollama_running?: boolean;
  ollama_models?: string[];
  recommended_qa_model?: string;
  cloud_asr_configured?: boolean;
  cloud_asr_provider?: string;
  settings: RecordPassSettingsDto;
  metrics: RecordPassMetricsDto;
  mcp_http_url: string;
  mcp_tools: string[];
}

export interface RecordPassHistoryDto {
  id: string;
  asr_text: string;
  formatted_text: string;
  edited_text: string;
  tone_matched_text: string;
  pasted_text: string;
  app_name: string;
  bundle_id: string;
  window_title: string;
  url: string;
  language: string;
  detected_language: string;
  model_id: string;
  style_preset: string;
  mic_device: string;
  duration_ms: number;
  speech_duration_ms: number;
  asr_latency_ms: number;
  format_latency_ms: number;
  paste_latency_ms: number;
  word_count: number;
  words_corrected: number;
  dictionary_replacements: number;
  paste_status: string;
  status: string;
  undone: boolean;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassFormatResultDto {
  formatted_text: string;
  tone_matched_text: string;
  resolved_style: string;
  dictionary_replacements: number;
  matched_dictionary_ids: string[];
  word_count: number;
  format_latency_ms: number;
}

export interface RecordPassPolishDto {
  id: string;
  initial_text: string;
  polished_text: string;
  initial_word_count: number;
  polished_word_count: number;
  app_name: string;
  instruction: string;
  prompt_name: string;
  shortcut_key: string;
  model_version: string;
  used_provider: string;
  processing_ms: number;
  diff_count: number;
  status: string;
  undone: boolean;
  feedback: string;
  created_at_ms: number;
}

export interface RecordPassDictionaryDto {
  id: string;
  phrase: string;
  replacement: string;
  team_dictionary_id: string;
  is_snippet: boolean;
  manual_entry: boolean;
  source: string;
  frequency_used: number;
  last_used_ms: number;
  starred: boolean;
  is_deleted: boolean;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassNoteDto {
  id: string;
  title: string;
  content: string;
  content_preview: string;
  searchable_content: string;
  pinned: boolean;
  finalized: boolean;
  is_deleted: boolean;
  linked_notespass_id: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassNoteVersionDto {
  id: string;
  note_id: string;
  version_num: number;
  title: string;
  content: string;
  change_reason: string;
  created_at_ms: number;
}

export interface RecordPassActionItemDto {
  text: string;
  done: boolean;
}

export interface RecordPassMeetingDto {
  id: string;
  title: string;
  content: string;
  live_transcript: string;
  refined_transcript: string;
  summary: string;
  action_items: RecordPassActionItemDto[];
  calendar_event_id: string;
  source_mode: string;
  duration_ms: number;
  finalized: boolean;
  is_deleted: boolean;
  live_transcript_modified_at_ms: number;
  refined_transcript_modified_at_ms: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassMeetingVersionDto {
  id: string;
  meeting_id: string;
  version_num: number;
  title: string;
  content: string;
  summary: string;
  created_at_ms: number;
}

export interface RecordPassLinkDto {
  id: string;
  url: string;
  domain: string;
  title: string;
  copy_count: number;
  pinned: boolean;
  first_copied_at_ms: number;
  last_copied_at_ms: number;
}

export interface RecordPassCalendarEventDto {
  id: string;
  external_id: string;
  title: string;
  start_at_ms: number;
  end_at_ms: number;
  conference_url: string;
  status: string;
  summary: string;
  preread_title: string;
  preread_content: string;
  notified_at_ms: number;
  updated_at_ms: number;
}

export interface RecordPassPermissionsDto {
  platform: string;
  accessibility_granted: boolean;
  supports_global_hotkey: boolean;
  supports_auto_paste: boolean;
  supports_floating_overlay: boolean;
  wayland_limited: boolean;
  paste_tool_available: boolean;
  detail: string;
}

export interface FocusedAppContextDto {
  app_name: string;
  bundle_id: string;
  window_title: string;
  browser_url: string;
  has_focused_text_input?: boolean;
  focused_role?: string;
  is_skillpass_frontmost?: boolean;
  in_app_editable_active?: boolean;
  in_app_context_hint?: string;
  ax_role_unknown?: boolean;
}

export interface MacosSpeechStatusDto {
  supported_platform: boolean;
  available: boolean;
  on_device: boolean;
  locale: string;
}

export interface NativeTranscribeResultDto {
  ok: boolean;
  text: string;
  elapsed_ms: number;
  engine: string;
  model: string;
  error?: string | null;
}

export interface NativeModelDownloadProgressDto {
  model_file: string;
  status: string;
  bytes_downloaded: number;
  total_bytes: number;
  pct: number;
  source: string;
  error?: string | null;
}

export interface RecordPassPasteResultDto {
  pasted: boolean;
  method: string;
  accessibility_missing: boolean;
  latency_ms: number;
  error?: string | null;
}

export async function getRecordPassNativePermissions(): Promise<RecordPassPermissionsDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<RecordPassPermissionsDto>("get_recordpass_native_permissions");
    } catch {
      // fallback below
    }
  }
  return {
    platform: "web",
    accessibility_granted: false,
    supports_global_hotkey: false,
    supports_auto_paste: false,
    supports_floating_overlay: false,
    wayland_limited: false,
    paste_tool_available: false,
    detail: "Web mode — in-app dictation only",
  };
}

export async function openAccessibilitySettings(section?: "accessibility" | "microphone" | "screen"): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_accessibility_settings", { section: section || "accessibility" });
    } catch {
      // ignore
    }
  }
}

export async function captureFocusedAppContext(captureUrl = false): Promise<FocusedAppContextDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<FocusedAppContextDto>("capture_focused_app_context", { captureUrl });
    } catch {
      // ignore
    }
  }
  return { app_name: "", bundle_id: "", window_title: "", browser_url: "" };
}

export async function pasteTextAnywhere(
  text: string,
  targetApp?: string,
  restoreClipboard = true
): Promise<RecordPassPasteResultDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<RecordPassPasteResultDto>("paste_text_anywhere", {
        text,
        targetApp: targetApp || null,
        restoreClipboard,
      });
    } catch (e) {
      return {
        pasted: false,
        method: "error",
        accessibility_missing: false,
        latency_ms: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
  try {
    await navigator.clipboard?.writeText(text);
    return { pasted: false, method: "clipboard_only", accessibility_missing: false, latency_ms: 0 };
  } catch {
    return { pasted: false, method: "unsupported", accessibility_missing: false, latency_ms: 0 };
  }
}

export async function captureSelectedTextAnywhere(): Promise<string> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<string>("capture_selected_text_anywhere");
  }
  return "";
}

export async function toggleRecordOverlay(mode?: "dictate" | "polish"): Promise<boolean> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<boolean>("toggle_record_overlay", { mode: mode || null });
    } catch {
      return false;
    }
  }
  return false;
}

export async function takePendingRecordOverlayTrigger(): Promise<{
  mode: string;
  context: FocusedAppContextDto;
} | null> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<{ mode: string; context: FocusedAppContextDto } | null>(
        "take_pending_record_overlay_trigger"
      );
    } catch {
      return null;
    }
  }
  return null;
}

export async function hideRecordOverlay(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("hide_record_overlay");
    } catch {
      // ignore
    }
  }
}

export async function setRecordPassInAppEditable(
  active: boolean,
  contextHint = ""
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_recordpass_inapp_editable", { active, contextHint });
    } catch {
      // ignore
    }
  }
}

export async function insertTextInMainWindow(text: string): Promise<boolean> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<boolean>("insert_text_in_main_window", { text });
    } catch {
      return false;
    }
  }
  return false;
}

export async function ackRecordPassInAppInsert(
  requestId: string,
  inserted: boolean
): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("ack_recordpass_inapp_insert", { requestId, inserted });
    } catch {
      // ignore
    }
  }
}

export async function getMacosSpeechStatus(locale: string): Promise<MacosSpeechStatusDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<MacosSpeechStatusDto>("get_macos_speech_status", { locale });
    } catch {
      // fallback below
    }
  }
  return { supported_platform: false, available: false, on_device: false, locale };
}

export async function transcribeMacosSpeechWav(
  wavBase64: string,
  locale: string,
  hints: string[],
  allowServer = false
): Promise<NativeTranscribeResultDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<NativeTranscribeResultDto>("transcribe_macos_speech_wav", {
        wavBase64,
        locale,
        hints,
        allowServer,
      });
    } catch (e) {
      return {
        ok: false,
        text: "",
        elapsed_ms: 0,
        engine: "macos_speech",
        model: locale,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
  return {
    ok: false,
    text: "",
    elapsed_ms: 0,
    engine: "macos_speech",
    model: locale,
    error: "Web mode",
  };
}

export interface NativeMicRecordingDto {
  ok: boolean;
  wav_base64: string;
  peak_rms: number;
  duration_ms: number;
  error?: string | null;
}

export async function startNativeMicRecording(): Promise<boolean> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("start_native_mic_recording");
  }
  return false;
}

export async function getNativeMicLevel(): Promise<number> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<number>("get_native_mic_level");
    } catch {
      return 0;
    }
  }
  return 0;
}

export async function stopNativeMicRecording(): Promise<NativeMicRecordingDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<NativeMicRecordingDto>("stop_native_mic_recording");
    } catch (e) {
      return {
        ok: false,
        wav_base64: "",
        peak_rms: 0,
        duration_ms: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
  return { ok: false, wav_base64: "", peak_rms: 0, duration_ms: 0, error: "Not Tauri" };
}

export async function cancelNativeMicRecording(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("cancel_native_mic_recording");
    } catch {
      // ignore
    }
  }
}

export async function openDictationSettings(): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_dictation_settings");
    } catch {
      // ignore
    }
  }
}

export async function drainNativeMicChunk(): Promise<NativeMicRecordingDto> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<NativeMicRecordingDto>("drain_native_mic_chunk");
    } catch (e) {
      return {
        ok: false,
        wav_base64: "",
        peak_rms: 0,
        duration_ms: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
  return { ok: false, wav_base64: "", peak_rms: 0, duration_ms: 0, error: "Not Tauri" };
}

export async function setNativeMicPaused(paused: boolean): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_native_mic_paused", { paused });
    } catch {
      // ignore
    }
  }
}

export async function setRecordOverlayMinimized(minimized: boolean): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_record_overlay_minimized", { minimized });
    } catch {
      // ignore
    }
  }
}

export async function broadcastRecordBgStatus(payload: Record<string, unknown>): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("broadcast_record_bg_status", { payload });
    } catch {
      // ignore
    }
  }
}

export async function sendRecordBgCommand(command: string): Promise<void> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("send_record_bg_command", { command });
    } catch {
      // ignore
    }
  }
}
