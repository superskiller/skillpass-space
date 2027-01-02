import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  StickyNote as SuiteStickyNoteIcon,
  Zap as SuiteZapIcon,
  Cloud as SuiteCloudIcon,
  Network as SuiteNetworkIcon,
  Box as SuiteBoxIcon,
} from "lucide-react";
import {
  Activity,
  Archive,
  Bot,
  Brain,
  Camera,
  CheckSquare,
  Clipboard,
  ClipboardCheck,
  Copy,
  Database,
  Disc3,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  FileSignature,
  FileText,
  Fingerprint,
  FolderKanban,
  FolderPlus,
  GitCompare,
  Globe,
  HardDrive,
  HelpCircle,
  Info,
  LayoutGrid,
  MessageSquare,
  Mic,
  Monitor,
  MoveRight,
  Package,
  Pause,
  Play,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Scale,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users as SuiteUsersIcon,
  Video,
  X,
} from "lucide-react";
import {
  api,
  closeWebPassAuthWindows,
  consumeAndroidAuthCallback,
  consumeAndroidCopyPassPayload,
  consumePendingAndroidTalkChannel,
  fetchRawText,
  focusMainWindow,
  getDaemonConnection,
  hideEmbeddedWebPass,
  isMobileStoreBuild,
  markTalkChannelRead,
  openExternalBrowserUrl,
  openWebPassWindow,
  registerAndroidDaemonForTalkPush,
  sendRecordBgCommand,
  setRecordOverlayMinimized,
  showAndroidTalkNotification,
  startSkillPassLogin,
  subscribeTransferEvents,
  syncAndroidTheme,
  toggleTalkQuickHub,
  toggleRecordOverlay,
  type SyncCoordinatorStatusDto,
} from "./api/client";
import {
  dispatchBgRecordAction,
  getBgRecordStatus,
  subscribeBgRecordStatus,
  type BgRecordStatus,
} from "./utils/whisperDictation";
import {
  avatarColorForKey,
  formatTalkNotificationContent,
  initialsForLabel,
  normalizeTalkNotificationPrefs,
  shouldNotifyIncomingTalkMessage,
} from "./utils/talkNotifications";
import { AppRail } from "./components/AppRail";
import { AppTopbar } from "./components/AppTopbar";
import { CommandPalette, type PaletteCommand } from "./components/CommandPalette";
import { FileContextMenu } from "./components/FileContextMenu";
import { FileConvertModal } from "./components/FileConvertModal";
import { FileInfoModal } from "./components/FileInfoModal";
import { FileShelfBar } from "./components/FileShelfBar";
import { FolderPickerModal } from "./components/FolderPickerModal";
import { normalizeToLocalUri } from "./utils/browseUtils";
import { resolveDropPaneFromPosition } from "./utils/filePaneHelpers";
import { installRecordPassInAppTargetTracker } from "./utils/recordpassInsert";
import {
  FilePane,
  type FilePaneMeshDevice,
  type FileViewMode,
  fmtBytes,
  type PaneTab,
} from "./components/FilePane";
import { fmtShortcut } from "./utils/platform";
import {
  applyInsertSpaceToggle,
  applyShiftArrowSelection,
} from "./utils/selectionHelpers";
import {
  detectHostIsWindows,
  isForeignOsLocalUri,
  sanitizeSyncedLocalUriForHost,
} from "./utils/pathSanitize";
import { writeCachedSovereignty } from "./utils/sovereignty";
import { APP_VERSION_FALLBACK } from "./utils/appVersion";
import { useUpdateWatcher } from "./utils/updateWatcher";
import { clampMonotonicTransferBytes } from "./utils/updateCheckPolicy";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { InspectorPane } from "./components/InspectorPane";
import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { NewFileModal } from "./components/NewFileModal";
import type { PendingProjectAttachment } from "./components/ProjectPassView";
import type { SettingsTab } from "./components/SettingsModal";
import { SkillPassLogo } from "./components/SkillPassLogo";
import { SkillPassOrb } from "./components/SkillPassOrb";
import { TransferBar } from "./components/TransferBar";

const AboutModal = lazy(() =>
  import("./components/AboutModal").then((m) => ({ default: m.AboutModal }))
);
const CompareModal = lazy(() =>
  import("./components/CompareModal").then((m) => ({ default: m.CompareModal }))
);
const HelpFaqModal = lazy(() =>
  import("./components/HelpFaqModal").then((m) => ({ default: m.HelpFaqModal }))
);
const MultiRenameModal = lazy(() =>
  import("./components/MultiRenameModal").then((m) => ({ default: m.MultiRenameModal }))
);
const OnboardingWizardModal = lazy(() =>
  import("./components/OnboardingWizardModal").then((m) => ({ default: m.OnboardingWizardModal }))
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const StoreModal = lazy(() =>
  import("./components/StoreModal").then((m) => ({ default: m.StoreModal }))
);
const ViewerEditorModal = lazy(() =>
  import("./components/ViewerEditorModal").then((m) => ({ default: m.ViewerEditorModal }))
);
import { resolvePopoutSpaceAppId } from "./pass-sdk";
import { ModuleSkeleton, skeletonVariantForApp } from "./components/ModuleSkeleton";

const DashboardView = lazy(() =>
  import("./components/DashboardView").then((m) => ({ default: m.DashboardView }))
);
const CopyPassView = lazy(() =>
  import("./components/CopyPassView").then((m) => ({ default: m.CopyPassView }))
);

const AgentPassView = lazy(() =>
  import("./components/AgentPassView").then((m) => ({ default: m.AgentPassView }))
);
const DrivesView = lazy(() =>
  import("./components/DrivesView").then((m) => ({ default: m.DrivesView }))
);
const EditPassView = lazy(() =>
  import("./components/EditPassView").then((m) => ({ default: m.EditPassView }))
);
const ProjectPassView = lazy(() =>
  import("./components/ProjectPassView").then((m) => ({ default: m.ProjectPassView }))
);
const NotesPassView = lazy(() =>
  import("./components/NotesPassView").then((m) => ({ default: m.NotesPassView }))
);
const ScreenPassView = lazy(() =>
  import("./components/ScreenPassView").then((m) => ({ default: m.ScreenPassView }))
);
const ClipPassView = lazy(() =>
  import("./components/ClipPassView").then((m) => ({ default: m.ClipPassView }))
);
const AutoPassView = lazy(() =>
  import("./components/AutoPassView").then((m) => ({ default: m.AutoPassView }))
);
const CloudPassView = lazy(() =>
  import("./components/CloudPassView").then((m) => ({ default: m.CloudPassView }))
);
const QueuePassView = lazy(() =>
  import("./components/QueuePassView").then((m) => ({ default: m.QueuePassView }))
);
const ModelPassView = lazy(() =>
  import("./components/ModelPassView").then((m) => ({ default: m.ModelPassView }))
);
const MonitorPassView = lazy(() =>
  import("./components/MonitorPassView").then((m) => ({ default: m.MonitorPassView }))
);
const RolePassView = lazy(() =>
  import("./components/RolePassView").then((m) => ({ default: m.RolePassView }))
);
const ConnectPassView = lazy(() =>
  import("./components/ConnectPassView").then((m) => ({ default: m.ConnectPassView }))
);
const BrainPassView = lazy(() =>
  import("./components/BrainPassView").then((m) => ({ default: m.BrainPassView }))
);
const AnonimPassView = lazy(() =>
  import("./components/AnonimPassView").then((m) => ({ default: m.AnonimPassView }))
);
const MDPassView = lazy(() =>
  import("./components/MDPassView").then((m) => ({ default: m.MDPassView }))
);
const CleanPassView = lazy(() =>
  import("./components/CleanPassView").then((m) => ({ default: m.CleanPassView }))
);
const RecordPassView = lazy(() =>
  import("./components/RecordPassView").then((m) => ({ default: m.RecordPassView }))
);
const LivePassView = lazy(() =>
  import("./components/LivePassView").then((m) => ({ default: m.LivePassView }))
);
const RecordOverlayPill = lazy(() =>
  import("./components/RecordOverlayPill").then((m) => ({ default: m.RecordOverlayPill }))
);
const GovPassView = lazy(() =>
  import("./components/GovPassView").then((m) => ({ default: m.GovPassView }))
);
const LegalPassView = lazy(() =>
  import("./components/LegalPassView").then((m) => ({ default: m.LegalPassView }))
);
const ISOPassView = lazy(() =>
  import("./components/ISOPassView").then((m) => ({ default: m.ISOPassView }))
);
const NISPassView = lazy(() =>
  import("./components/NISPassView").then((m) => ({ default: m.NISPassView }))
);
const PrivacyPassView = lazy(() =>
  import("./components/PrivacyPassView").then((m) => ({ default: m.PrivacyPassView }))
);
const SignPassView = lazy(() =>
  import("./components/SignPassView").then((m) => ({ default: m.SignPassView }))
);
const ContactsPassView = lazy(() =>
  import("./components/ContactsPassView").then((m) => ({ default: m.ContactsPassView }))
);
const OrganigramPassView = lazy(() =>
  import("./components/OrganigramPassView").then((m) => ({ default: m.OrganigramPassView }))
);
const RemotePassView = lazy(() =>
  import("./components/RemotePassView").then((m) => ({ default: m.RemotePassView }))
);
const SpaceHubView = lazy(() =>
  import("./components/SpaceHubView").then((m) => ({ default: m.SpaceHubView }))
);
const SyncView = lazy(() =>
  import("./components/SyncView").then((m) => ({ default: m.SyncView }))
);
const TalkPassView = lazy(() =>
  import("./components/TalkPassView").then((m) => ({ default: m.TalkPassView }))
);
const TalkBubbleOverlay = lazy(() =>
  import("./components/TalkBubbleOverlay").then((m) => ({ default: m.TalkBubbleOverlay }))
);
const TalkMiniPopover = lazy(() =>
  import("./components/TalkMiniPopover").then((m) => ({ default: m.TalkMiniPopover }))
);
const VaultView = lazy(() =>
  import("./components/VaultView").then((m) => ({ default: m.VaultView }))
);
import { useI18n } from "./i18n/I18nContext";
import {
  emptyPane,
  isArchiveUriOrName,
  tabTitleFromUri,
  type PaneState,
} from "./utils/paneHelpers";
import {
  CURRENT_ALPHA_TERMS_VERSION,
  EarlyAlphaTermsGate,
  TERMS_LOCAL_STORAGE_KEY,
  WebPassView,
  findEcosystemWebAppByIdOrUrl,
  loadCustomWebApps,
  normalizeWebUrlInput,
  type EcosystemWebApp,
  type MarketplaceRegistryItem,
  type SpaceChromeCapabilities,
  type SpaceDeckTab,
  type WebPassTab,
} from "./space-chrome";
import {
  CORE_UNREMOVABLE_MODULES,
  createInitialHistory,
  pushNavHistory,
  stepHistoryBack,
  stepHistoryForward,
  type AppNavHistoryEntry,
  type DraftEditEntry,
  type UnifiedHistoryState,
} from "./utils/historyAndDrafts";
import type {
  CatalogVolumeDto,
  ClipboardItemDto,
  CloudPushConflictDto,
  ConflictPolicy,
  ListDirResponse,
  DeviceDirectoryDto,
  DriveSummaryDto,
  EditPassTabItem,
  EditorPrefsSection,
  FileEntry,
  FileUndoEntryDto,
  HotlistItem,
  HubTabId,
  ProfileHistoryEntryDto,
  ProfileRegistryDto,
  ShelfItemDto,
  SkillPassSessionStatusDto,
  SpaceAppId,
  SpaceProfileConfig,
  SyncDashboardDto,
  TalkChannelDto,
  TalkMessageDto,
  TalkNotificationPrefsDto,
  TransferJob,
  TransferMode,
  UpdateStatusDto,
  VolumeInfo,
  WorkspaceDataSourceDto,
  WorkspaceDto,
  WorkspaceMemberDto,
} from "./types/api";

const MainSpaceApp: React.FC = () => {
  const { lang, setLang, t, tr, reloadCustomLocales, trf } = useI18n();
  const [focusTalkChannelId, setFocusTalkChannelId] = useState<string | null>(() =>
    consumePendingAndroidTalkChannel()
  );
  const activeTalkChannelRef = useRef<string | null>(null);
  const [talkHeadToast, setTalkHeadToast] = useState<{
    channelId: string;
    title: string;
    snippet: string;
    initials: string;
    color: string;
    avatarUrl?: string;
  } | null>(null);
  const [mobileOrbHidden, setMobileOrbHidden] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("sp_mobile_orb_hidden") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const onVis = (e: Event) => {
      const det = (e as CustomEvent<{ visible?: boolean }>).detail;
      if (typeof det?.visible === "boolean") {
        setMobileOrbHidden(!det.visible);
      }
    };
    window.addEventListener("sp-mobile-orb-visibility", onVis);
    return () => window.removeEventListener("sp-mobile-orb-visibility", onVis);
  }, []);
  const [mobileQuickHubOpen, setMobileQuickHubOpen] = useState<string | null>(null);
  const [mobileQuickHubTab, setMobileQuickHubTab] = useState<"chat" | "rooms" | "clippass">("chat");
  const [mobileUnreadHeads, setMobileUnreadHeads] = useState<
    Record<
      string,
      {
        channelId: string;
        senderName: string;
        initials: string;
        avatarUrl?: string;
        color: string;
        count: number;
      }
    >
  >({});
  useEffect(() => {
    const onRead = (e: Event) => {
      const ch = (e as CustomEvent<{ channelId?: string }>).detail?.channelId;
      if (!ch) return;
      setMobileUnreadHeads((prev) => {
        if (!prev[ch]) return prev;
        const copy = { ...prev };
        delete copy[ch];
        return copy;
      });
    };
    window.addEventListener("talk-channel-read", onRead);
    return () => window.removeEventListener("talk-channel-read", onRead);
  }, []);
  const [mobileOrbUnread, setMobileOrbUnread] = useState<{
    count: number;
    channelId?: string;
    senderName?: string;
    initials?: string;
    avatarUrl?: string;
    color?: string;
    verified?: boolean;
  }>({ count: 0 });
  const [mobileOrbOffset, setMobileOrbOffset] = useState<{ side: "left" | "right"; yRatio: number }>({
    side: "right",
    yRatio: 0.78,
  });
  const mobileOrbDragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    moved: boolean;
    curX: number;
    curY: number;
  }>({ active: false, startX: 0, startY: 0, moved: false, curX: 0, curY: 0 });
  const [mobileOrbDragPos, setMobileOrbDragPos] = useState<{ left: number; top: number } | null>(null);
  const talkHeadToastTimerRef = useRef<number | undefined>(undefined);
  const popoutApp = useMemo<SpaceAppId | null>(() => {
    return resolvePopoutSpaceAppId(new URLSearchParams(window.location.search).get("app"));
  }, []);
  const popoutNoteId = useMemo<string | null>(() => {
    const raw = new URLSearchParams(window.location.search).get("note");
    return raw && raw.trim() ? raw.trim() : null;
  }, []);
  const [activeApp, setActiveApp] = useState<SpaceAppId>(() => popoutApp ?? "dashboard");
  useEffect(() => installRecordPassInAppTargetTracker(), []);
  const [hubTab, setHubTab] = useState<HubTabId>(() => {
    const raw = new URLSearchParams(window.location.search).get("app");
    if (
      raw === "sharepass" ||
      raw === "contactspass" ||
      raw === "ticketspass" ||
      raw === "newspass" ||
      raw === "cloud"
    ) {
      return raw;
    }
    return "sharepass";
  });
  const [editTabs, setEditTabs] = useState<EditPassTabItem[]>([]);
  const [activeEditTabId, setActiveEditTabId] = useState<string>("");
  const [pendingProjectAtt, setPendingProjectAtt] = useState<PendingProjectAttachment | null>(null);
  const [pendingAnonimPath, setPendingAnonimPath] = useState<string | null>(null);
  const [pendingMdPassPath, setPendingMdPassPath] = useState<string | null>(null);
  const [pendingSignPassEnvelopeId, setPendingSignPassEnvelopeId] = useState<string | null>(null);
  const [pendingSignPassFileUri, setPendingSignPassFileUri] = useState<string | null>(null);
  const [targetProjectId, setTargetProjectId] = useState<string | null>(null);
  const [targetTaskId, setTargetTaskId] = useState<string | null>(null);
  const [focusDriveDeviceKey, setFocusDriveDeviceKey] = useState<string | null>(null);
  const [focusDriveMountPath, setFocusDriveMountPath] = useState<string | null>(null);
  const [focusMonitorDeviceKey, setFocusMonitorDeviceKey] = useState<string | null>(null);
  const [focusContactTarget, setFocusContactTarget] = useState<{
    kind: "company" | "person" | "agent";
    id: string;
  } | null>(null);
  const [meshDrivesList, setMeshDrivesList] = useState<DriveSummaryDto[]>([]);
  const [meshDevicesDirectory, setMeshDevicesDirectory] = useState<DeviceDirectoryDto[]>([]);
  const [liveMeshMachines, setLiveMeshMachines] = useState<
    import("./types/api").MeshMachinePickerDto[]
  >([]);
  const [meshRefreshing, setMeshRefreshing] = useState(false);
  const [dirSizes, setDirSizes] = useState<
    Record<string, { bytes: number; loading?: boolean }>
  >({});
  const measureFolderSize = useCallback(async (uri: string) => {
    setDirSizes((prev) => ({ ...prev, [uri]: { bytes: prev[uri]?.bytes ?? 0, loading: true } }));
    try {
      const info = await api.opsInspect(uri, false);
      setDirSizes((prev) => ({ ...prev, [uri]: { bytes: info.size, loading: false } }));
    } catch {
      setDirSizes((prev) => {
        const next = { ...prev };
        delete next[uri];
        return next;
      });
    }
  }, []);
  const refreshLiveMeshMachines = useCallback(async (force = false) => {
    setMeshRefreshing(true);
    try {
      const items = await api.meshMachines(force);
      if (Array.isArray(items)) setLiveMeshMachines(items);
    } catch {
      // keep fallback meshDevices
    } finally {
      setMeshRefreshing(false);
    }
  }, []);
  useEffect(() => {
    void refreshLiveMeshMachines(false);
    const timer = window.setInterval(() => {
      void refreshLiveMeshMachines(false);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshLiveMeshMachines]);
  const [pendingShareUri, setPendingShareUri] = useState<string | null>(null);
  const [screenQuickAction, setScreenQuickAction] = useState<{
    action: string;
    nonce: number;
  } | null>(null);
  const [copyPassCtx, setCopyPassCtx] = useState<{
    mode: TransferMode;
    tab?: "copy" | "move" | "queue" | "history";
    sources: string[];
    destDir: string;
  } | null>(null);
  const [wizardOpen, setWizardOpen] = useState<boolean>(false);
  const [termsAccepted, setTermsAccepted] = useState<boolean>(() => {
    try {
      const raw = window.localStorage.getItem(TERMS_LOCAL_STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { accepted?: boolean; terms_version?: string };
      return Boolean(parsed?.accepted && parsed?.terms_version === CURRENT_ALPHA_TERMS_VERSION);
    } catch {
      return false;
    }
  });
  const [termsChecking, setTermsChecking] = useState<boolean>(false);
  const [profileHistory, setProfileHistory] = useState<ProfileHistoryEntryDto[]>([]);
  const [pendingConflict, setPendingConflict] = useState<CloudPushConflictDto | null>(null);
  const [syncBusy, setSyncBusy] = useState<boolean>(false);
  const [syncCoordStatus, setSyncCoordStatus] = useState<SyncCoordinatorStatusDto | null>(null);
  const lastSyncRevisionRef = useRef<number>(-1);
  const [bgRecordStatus, setBgRecordStatus] = useState<BgRecordStatus>(() => getBgRecordStatus());
  const [deckRequest, setDeckRequest] = useState<{ tab: SpaceDeckTab; nonce: number } | null>(null);
  const [deckOpen, setDeckOpen] = useState<boolean>(false);
  const [navHistory, setNavHistory] = useState<UnifiedHistoryState>(() =>
    createInitialHistory({
      id: "nav-init",
      appId: "dashboard",
      label: "Overview",
      ts: Date.now(),
    })
  );
  const skipHistoryPushRef = useRef(false);
  const [uninstalledModules, setUninstalledModules] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem("skillpass_uninstalled_modules_v1_local");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const [govCompanionConnected, setGovCompanionConnected] = useState<boolean>(false);
  useEffect(() => {
    void api
      .getGovConnectorStatus()
      .then((s) => setGovCompanionConnected(Boolean(s?.govpass_connected)))
      .catch(() => {});
  }, []);
  const [webPassTabs, setWebPassTabs] = useState<WebPassTab[]>([]);
  const [activeWebPassTabId, setActiveWebPassTabId] = useState<string>("");
  const [promoDismissed, setPromoDismissed] = useState(false);
  const [syncSummary, setSyncSummary] = useState<SyncDashboardDto | null>(null);
  const [authStatus, setAuthStatus] = useState<SkillPassSessionStatusDto | null>(null);
  const [profileConfig, setProfileConfig] = useState<SpaceProfileConfig | null>(null);
  const [profileRegistry, setProfileRegistry] = useState<ProfileRegistryDto | null>(null);
  const [vaultTab, setVaultTab] = useState<
    "catalog" | "search" | "secrets" | "skillpass"
  >("catalog");
  const [catalogVolumes, setCatalogVolumes] = useState<CatalogVolumeDto[]>([]);
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [showHidden, setShowHidden] = useState(false);
  const [defaultVerify, setDefaultVerify] = useState(false);
  const [defaultConflict, setDefaultConflict] =
    useState<ConflictPolicy>("overwrite_newer");

  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [refreshingVolumes, setRefreshingVolumes] = useState(false);
  const volumesSigRef = useRef<string>("");
  const prevRemovableRef = useRef<Map<string, string> | null>(null);
  const showToastRef = useRef<(msg: string) => void>(() => {});
  const [activeSide, setActiveSide] = useState<"left" | "right">("left");
  const [left, setLeft] = useState<PaneState>(() =>
    emptyPane("local:///", t("pane.tab.initial"))
  );
  const [right, setRight] = useState<PaneState>(() =>
    emptyPane("local:///", t("pane.tab.initial"))
  );
  const selectionAnchorRef = useRef<{ left: number | null; right: number | null }>({
    left: null,
    right: null,
  });
  const [jobs, setJobs] = useState<TransferJob[]>([]);

  // Workspaces & Store & Updates state
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>("default");
  const [favoritesByWorkspace, setFavoritesByWorkspace] = useState<Record<string, SpaceAppId[]>>(
    () => {
      try {
        const raw = window.localStorage.getItem("skillpass_ws_favorite_apps_v1");
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }
  );
  const [installedApps, setInstalledApps] = useState<string[]>([
    "viewer-editor",
    "archive-manager",
  ]);
  const [pinnedWidgets, setPinnedWidgets] = useState<string[]>(["storage-meter"]);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusDto | null>(null);
  const [quickUpdateBusy, setQuickUpdateBusy] = useState(false);
  const [quickUpdatePercent, setQuickUpdatePercent] = useState<number | null>(null);

  // Modals, Phase A Operations & Viewer
  const [layoutMode, setLayoutMode] = useState<"dual" | "triple" | "focus">("dual");
  const [viewMode, setViewMode] = useState<FileViewMode>("list");
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [mobileWsInputOpen, setMobileWsInputOpen] = useState(false);
  const [mobileWsName, setMobileWsName] = useState("");
  const [editorPrefs, setEditorPrefs] = useState<EditorPrefsSection>({
    autosave: true,
    confirm_unsaved_close: true,
    csv_colorize: true,
    font_size: 13,
    editor_mode: "standard",
  });
  const [syncNav, setSyncNav] = useState(false);
  const [hotlist, setHotlist] = useState<HotlistItem[]>(() => {
    try {
      const raw = window.localStorage.getItem("skillpass-hotlist");
      return raw ? (JSON.parse(raw) as HotlistItem[]) : [];
    } catch {
      return [];
    }
  });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [renameUris, setRenameUris] = useState<string[] | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [newFileModal, setNewFileModal] = useState<{
    mode: "md" | "custom";
    side: "left" | "right";
    dirUri: string;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    side: "left" | "right";
    entry: FileEntry | null;
  } | null>(null);
  const [fileInfoEntry, setFileInfoEntry] = useState<FileEntry | null>(null);
  const [singleRenameModal, setSingleRenameModal] = useState<{
    entry: FileEntry;
    name: string;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const [fileClipboard, setFileClipboard] = useState<{
    mode: "copy" | "cut";
    uris: string[];
  } | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [viewerState, setViewerState] = useState<{
    entry: FileEntry;
    mode: "view" | "edit";
  } | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [storeOpen, setStoreOpen] = useState(false);
  const [quickClipOpen, setQuickClipOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [deviceClass, setDeviceClass] = useState<"phone" | "tablet" | "desktop">(() => {
    if (typeof window === "undefined") return "desktop";
    if (window.innerWidth < 768) return "phone";
    if (window.innerWidth < 1100) return "tablet";
    return "desktop";
  });
  const isMobile = deviceClass === "phone";
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileNewMenuOpen, setMobileNewMenuOpen] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setDeviceClass(w < 768 ? "phone" : w < 1100 ? "tablet" : "desktop");
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const [mkdirModal, setMkdirModal] = useState<{
    name: string;
    busy: boolean;
    error?: string | null;
  } | null>(null);

  const [deleteModal, setDeleteModal] = useState<{
    uris: string[];
    busy: boolean;
    permanent?: boolean;
    error?: string | null;
  } | null>(null);

  const [shelfItems, setShelfItems] = useState<ShelfItemDto[]>(() => {
    try {
      const raw = sessionStorage.getItem("skillpass.fileShelf.v1");
      return raw ? (JSON.parse(raw) as ShelfItemDto[]) : [];
    } catch {
      return [];
    }
  });
  const [latestUndo, setLatestUndo] = useState<FileUndoEntryDto | null>(null);
  const [fileToolModal, setFileToolModal] = useState<{
    mode: "convert" | "lockers";
    entry: FileEntry;
  } | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem("skillpass.fileShelf.v1", JSON.stringify(shelfItems));
    } catch {
      // ignore storage quota errors
    }
  }, [shelfItems]);

  const refreshVfsUndo = useCallback(async () => {
    try {
      const res = await api.getVfsUndo();
      setLatestUndo(res.items?.[0] ?? null);
    } catch {
      // ignore
    }
  }, []);

  const [archiveModal, setArchiveModal] = useState<{
    mode: "pack" | "unpack";
    sources: string[];
    destValue: string;
    busy: boolean;
    error?: string | null;
  } | null>(null);
  const [archivePickerOpen, setArchivePickerOpen] = useState(false);

  const [transferModal, setTransferModal] = useState<{
    mode: TransferMode;
    sources: string[];
    destDir: string;
    targetName: string;
    origName: string;
    verify: boolean;
    conflict: ConflictPolicy;
    error?: string | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem("fp_theme", theme);
    } catch {
      // ignore storage errors
    }
    syncAndroidTheme(theme === "dark");
  }, [theme]);

  const leftDirSigRef = useRef<string>("");
  const rightDirSigRef = useRef<string>("");
  const dirCacheRef = useRef<Map<string, { res: ListDirResponse; ts: number }>>(new Map());
  const loadNonceRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });
  const [externalDropSide, setExternalDropSide] = useState<"left" | "right" | null>(null);
  const lastExternalDropSideRef = useRef<"left" | "right" | null>(null);
  const [internalDragSide, setInternalDragSide] = useState<"left" | "right" | null>(null);
  const activePollSideRef = useRef<{ leftUri: string; rightUri: string }>({
    leftUri: "",
    rightUri: "",
  });

  const loadDir = useCallback(
    async (
      side: "left" | "right",
      uri: string,
      hiddenOverride?: boolean,
      recordHistory = true,
      silent = false
    ) => {
      const setter = side === "left" ? setLeft : setRight;
      const effectiveHidden = hiddenOverride ?? showHidden;
      const cacheKey = `${uri}|${effectiveHidden ? 1 : 0}`;
      const nonce = ++loadNonceRef.current[side];
      const cached = !silent ? dirCacheRef.current.get(cacheKey) : undefined;

      const applyDirResponse = (res: ListDirResponse, isSilentUpdate: boolean) => {
        if (loadNonceRef.current[side] !== nonce) return;
        setter((prev) => {
          let nextHistory = prev.history;
          let nextIdx = prev.historyIdx;
          if (recordHistory) {
            const head = prev.history.slice(0, prev.historyIdx + 1);
            if (head[head.length - 1] !== res.uri) {
              nextHistory = [...head, res.uri].slice(-40);
              nextIdx = nextHistory.length - 1;
            }
          }
          const prevUriMap = new Set(res.entries.map((e) => e.uri));
          const preservedSelected = new Set(
            Array.from(prev.selected).filter((u) => prevUriMap.has(u))
          );
          const cursorIdx = (() => {
            if (isSilentUpdate) {
              const curUri = prev.entries[prev.cursor]?.uri;
              if (curUri) {
                const kept = res.entries.findIndex((e) => e.uri === curUri);
                if (kept >= 0) return kept;
              }
              return Math.min(prev.cursor, Math.max(0, res.entries.length - 1));
            }
            if (!res.focus_name) return 0;
            const idx = res.entries.findIndex((e) => e.name === res.focus_name);
            return idx >= 0 ? idx : 0;
          })();
          return {
            ...prev,
            entries: res.entries,
            parentUri: res.parent_uri,
            loading: false,
            error: null,
            cursor: cursorIdx,
            selected: isSilentUpdate
              ? preservedSelected
              : (() => {
                  if (!res.focus_name) return new Set();
                  const hit = res.entries.find((e) => e.name === res.focus_name);
                  return hit ? new Set([hit.uri]) : new Set();
                })(),
            history: nextHistory,
            historyIdx: nextIdx,
            tabs: prev.tabs.map((tb) =>
              tb.id === prev.activeTabId
                ? { ...tb, uri: res.uri, title: tabTitleFromUri(res.uri) }
                : tb
            ),
          };
        });
      };

      // Stale-while-revalidate: render cached directory instantly (0 ms!) while refreshing in background.
      if (cached) {
        applyDirResponse(cached.res, false);
        silent = true;
      } else if (!silent) {
        setter((prev) => ({
          ...prev,
          loading: true,
          error: null,
          tabs: prev.tabs.map((tb) =>
            tb.id === prev.activeTabId
              ? { ...tb, uri, title: tabTitleFromUri(uri) }
              : tb
          ),
        }));
      }

      try {
        const res = await api.listDir(uri, effectiveHidden);
        if (dirCacheRef.current.size >= 80) {
          const oldest = dirCacheRef.current.keys().next().value;
          if (oldest) dirCacheRef.current.delete(oldest);
        }
        dirCacheRef.current.set(cacheKey, { res, ts: Date.now() });
        dirCacheRef.current.set(`${res.uri}|${effectiveHidden ? 1 : 0}`, { res, ts: Date.now() });
        applyDirResponse(res, silent);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!silent && /does not exist|not a directory/i.test(msg)) {
          const curVols = await api.listVolumes().catch(() => [] as VolumeInfo[]);
          const hostIsWin = detectHostIsWindows(curVols);
          const fbHome = curVols[0]?.uri || "local:///";
          const fbSync = curVols[1]?.uri || fbHome;
          if (isForeignOsLocalUri(uri, hostIsWin) || (fbHome !== "local:///" && uri !== fbHome)) {
            const safeTarget = sanitizeSyncedLocalUriForHost(uri, fbHome, fbSync, hostIsWin);
            const fallbackUri = safeTarget !== uri ? safeTarget : fbHome;
            if (fallbackUri && fallbackUri !== uri) {
              try {
                const res = await api.listDir(fallbackUri, effectiveHidden);
                setter((prev) => ({
                  ...prev,
                  entries: res.entries,
                  parentUri: res.parent_uri,
                  loading: false,
                  error: null,
                  cursor: 0,
                  selected: new Set(),
                  history: [res.uri],
                  historyIdx: 0,
                  tabs: prev.tabs.map((tb) =>
                    tb.id === prev.activeTabId
                      ? { ...tb, uri: res.uri, title: tabTitleFromUri(res.uri) }
                      : tb
                  ),
                }));
                return;
              } catch {
                // fall through to standard error state
              }
            }
          }
        }
        if (!silent) {
          setter((prev) => ({
            ...prev,
            loading: false,
            error: msg,
          }));
        }
      }
    },
    [showHidden]
  );

  const openUriInFilePass = useCallback(
    (uri: string) => {
      const clean = normalizeToLocalUri(uri);
      void loadDir(activeSide, clean);
      setActiveApp("filepass");
    },
    [activeSide, loadDir]
  );

  const navigateWithSync = useCallback(
    (side: "left" | "right", uri: string) => {
      if (syncNav) {
        const srcState = side === "left" ? left : right;
        const dstState = side === "left" ? right : left;
        const dstSide: "left" | "right" = side === "left" ? "right" : "left";
        const matchEntry = srcState.entries.find((e) => e.uri === uri && e.is_dir);
        if (matchEntry) {
          const twin = dstState.entries.find(
            (e) => e.is_dir && e.name === matchEntry.name
          );
          if (twin) loadDir(dstSide, twin.uri);
        } else if (srcState.parentUri === uri && dstState.parentUri) {
          loadDir(dstSide, dstState.parentUri);
        }
      }
      loadDir(side, uri);
    },
    [left, loadDir, right, syncNav]
  );

  const goBack = useCallback(
    (side: "left" | "right") => {
      const st = side === "left" ? left : right;
      const setter = side === "left" ? setLeft : setRight;
      if (st.historyIdx <= 0) return;
      const targetIdx = st.historyIdx - 1;
      const targetUri = st.history[targetIdx];
      setter((p) => ({ ...p, historyIdx: targetIdx }));
      loadDir(side, targetUri, undefined, false);
    },
    [left, loadDir, right]
  );

  const goForward = useCallback(
    (side: "left" | "right") => {
      const st = side === "left" ? left : right;
      const setter = side === "left" ? setLeft : setRight;
      if (st.historyIdx >= st.history.length - 1) return;
      const targetIdx = st.historyIdx + 1;
      const targetUri = st.history[targetIdx];
      setter((p) => ({ ...p, historyIdx: targetIdx }));
      loadDir(side, targetUri, undefined, false);
    },
    [left, loadDir, right]
  );

  const toggleHotlistUri = useCallback((uri: string) => {
    setHotlist((prev) => {
      const exists = prev.some((h) => h.uri === uri);
      const next = exists
        ? prev.filter((h) => h.uri !== uri)
        : [{ uri, label: tabTitleFromUri(uri) }, ...prev].slice(0, 20);
      try {
        window.localStorage.setItem("skillpass-hotlist", JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const activePane = activeSide === "left" ? left : right;
  const leftUri =
    left.tabs.find((tb) => tb.id === left.activeTabId)?.uri || "local:///";
  const rightUri =
    right.tabs.find((tb) => tb.id === right.activeTabId)?.uri || "local:///";
  const activeUri = activeSide === "left" ? leftUri : rightUri;
  const oppositeUri = activeSide === "left" ? rightUri : leftUri;
  activePollSideRef.current = { leftUri, rightUri };

  const persistWorkspace = useCallback(
    async (
      id: string,
      overrides?: Partial<Omit<WorkspaceDto, "id" | "updated_at_ms">>
    ) => {
      const cur = workspaces.find((w) => w.id === id);
      if (!cur) return;
      try {
        const saved = await api.upsertWorkspace(id, {
          name: overrides?.name ?? cur.name,
          description: overrides?.description ?? cur.description,
          left_uri: overrides?.left_uri ?? leftUri,
          right_uri: overrides?.right_uri ?? rightUri,
          show_hidden: overrides?.show_hidden ?? showHidden,
          theme: overrides?.theme ?? theme,
          language: overrides?.language ?? lang,
          verify_after_copy: overrides?.verify_after_copy ?? defaultVerify,
          conflict_policy: overrides?.conflict_policy ?? defaultConflict,
          installed_apps: overrides?.installed_apps ?? installedApps,
          pinned_widgets: overrides?.pinned_widgets ?? pinnedWidgets,
          color: overrides?.color ?? cur.color ?? "",
          members: overrides?.members ?? cur.members ?? [],
          data_sources: overrides?.data_sources ?? cur.data_sources ?? [],
          marketplace_items: overrides?.marketplace_items ?? cur.marketplace_items ?? [],
          published_to_marketplace:
            overrides?.published_to_marketplace ?? cur.published_to_marketplace ?? false,
        });
        setWorkspaces((prev) => {
          const idx = prev.findIndex((w) => w.id === saved.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = saved;
            return copy;
          }
          return [...prev, saved];
        });
      } catch (e) {
        console.error("Failed to persist workspace:", e);
      }
    },
    [
      defaultConflict,
      defaultVerify,
      installedApps,
      lang,
      leftUri,
      pinnedWidgets,
      rightUri,
      showHidden,
      theme,
      workspaces,
    ]
  );

  const applyWorkspace = useCallback(
    async (
      ws: WorkspaceDto,
      fallbackLeft: string,
      fallbackRight: string,
      hostWinOverride?: boolean
    ) => {
      setActiveWorkspaceId(ws.id);
      setTheme(ws.theme === "dark" ? "dark" : "light");
      // UI language is a global user preference (persisted via I18nContext / localStorage);
      // switching workspaces must NOT reset the user's selected language back to Hungarian.
      setShowHidden(Boolean(ws.show_hidden));
      setDefaultVerify(Boolean(ws.verify_after_copy));
      setDefaultConflict(ws.conflict_policy || "overwrite_newer");
      setInstalledApps(ws.installed_apps ?? ["viewer-editor", "archive-manager"]);
      setPinnedWidgets(ws.pinned_widgets ?? ["storage-meter"]);

      if (ws.default_app === "webpass" && ws.web_app_url) {
        const norm = normalizeWebUrlInput(ws.web_app_url);
        if (norm) {
          let host = norm;
          try { host = new URL(norm).hostname; } catch { /* ignore */ }
          setWebPassTabs((prev) => {
            const existing = prev.find((tb) => tb.url === norm);
            if (existing) {
              setActiveWebPassTabId(existing.id);
              return prev;
            }
            const nextId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            setActiveWebPassTabId(nextId);
            return [
              ...prev,
              {
                id: nextId,
                title: ws.name,
                url: norm,
                history: [norm],
                historyIndex: 0,
                status: "probing",
                isFirstParty:
                  host.endsWith(".skillpass.space") ||
                  host.endsWith(".skillpass.id") ||
                  host === "worldatlasofai.com" ||
                  host.endsWith(".worldatlasofai.com"),
                webAppId: ws.web_app_id || undefined,
                chromeless: true,
              },
            ];
          });
          setActiveApp("webpass");
        }
      }

      const hostIsWin =
        typeof hostWinOverride === "boolean"
          ? hostWinOverride
          : detectHostIsWindows(volumes);
      const safeFallbackL = sanitizeSyncedLocalUriForHost(
        fallbackLeft,
        volumes[0]?.uri || "local:///",
        volumes[1]?.uri || volumes[0]?.uri || "local:///",
        hostIsWin
      );
      const safeFallbackR = sanitizeSyncedLocalUriForHost(
        fallbackRight,
        volumes[0]?.uri || "local:///",
        volumes[1]?.uri || volumes[0]?.uri || "local:///",
        hostIsWin
      );
      const targetL = sanitizeSyncedLocalUriForHost(
        ws.left_uri || safeFallbackL,
        safeFallbackL,
        safeFallbackR,
        hostIsWin
      );
      const targetR = sanitizeSyncedLocalUriForHost(
        ws.right_uri || safeFallbackR,
        safeFallbackL,
        safeFallbackR,
        hostIsWin
      );
      await Promise.all([
        loadDir("left", targetL, Boolean(ws.show_hidden)),
        loadDir("right", targetR, Boolean(ws.show_hidden)),
      ]);
    },
    [loadDir, setLang, volumes]
  );

  const refreshVolumes = useCallback(
    async (manual = false) => {
      if (manual) setRefreshingVolumes(true);
      try {
        const vols = await api.listVolumes();
        const sig = vols
          .map((v) => `${v.id}|${v.uri}|${v.label}|${v.available_bytes}`)
          .join(";");
        if (sig !== volumesSigRef.current) {
          volumesSigRef.current = sig;
          setVolumes(vols);
        }

        const nextRem = new Map<string, string>();
        for (const v of vols) {
          if (v.is_removable) nextRem.set(v.id, v.label);
        }
        if (prevRemovableRef.current !== null) {
          const added: string[] = [];
          for (const [id, lbl] of nextRem.entries()) {
            if (!prevRemovableRef.current.has(id)) added.push(lbl);
          }
          const removed: string[] = [];
          for (const [id, lbl] of prevRemovableRef.current.entries()) {
            if (!nextRem.has(id)) removed.push(lbl);
          }
          if (added.length > 0) {
            showToastRef.current(
              trf("Új külső meghajtó csatlakoztatva: {0}", "External drive connected: {0}", [added.join(", ")])
            );
          } else if (removed.length > 0) {
            showToastRef.current(
              trf("Külső meghajtó eltávolítva: {0}", "External drive removed: {0}", [removed.join(", ")])
            );
          }
        }
        prevRemovableRef.current = nextRem;

        if (manual) {
          showToastRef.current(
            trf("Meghajtók frissítve ({0} db)", "Drives refreshed ({0})", [vols.length])
          );
        }
      } catch {
        // ignore transient error
      } finally {
        if (manual) setRefreshingVolumes(false);
      }
    },
    [lang]
  );

  useEffect(() => {
    const pollPanesOnce = async () => {
      if (document.visibilityState === "hidden" || activeApp !== "filepass") return;
      const { leftUri: lUri, rightUri: rUri } = activePollSideRef.current;
      const checkSide = async (
        side: "left" | "right",
        uri: string,
        sigRef: React.MutableRefObject<string>
      ) => {
        if (!uri || !uri.startsWith("local://")) return;
        try {
          const res = await api.dirSig(uri, showHidden);
          const scopedSig = `${uri}|${res.signature}`;
          if (sigRef.current.startsWith(`${uri}|`) && sigRef.current !== scopedSig) {
            sigRef.current = scopedSig;
            void loadDir(side, uri, undefined, false, true);
          } else {
            sigRef.current = scopedSig;
          }
        } catch {
          // ignore transient dir-sig poll errors
        }
      };
      await Promise.all([
        checkSide("left", lUri, leftDirSigRef),
        checkSide("right", rUri, rightDirSigRef),
      ]);
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      void refreshVolumes(false);
      if (activeApp === "filepass") {
        void pollPanesOnce();
      }
    };
    const onNativeVolumesChanged = () => {
      void refreshVolumes(false);
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    window.addEventListener("skillpass:volumes-changed", onNativeVolumesChanged);

    const pollTimer = window.setInterval(() => {
      if (
        document.visibilityState !== "hidden" &&
        (activeApp === "filepass" || activeApp === "drives")
      ) {
        void refreshVolumes(false);
      }
    }, 4000);

    const dirWatchTimer = window.setInterval(() => {
      void pollPanesOnce();
    }, 2500);

    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      window.removeEventListener("skillpass:volumes-changed", onNativeVolumesChanged);
      window.clearInterval(pollTimer);
      window.clearInterval(dirWatchTimer);
    };
  }, [activeApp, loadDir, refreshVolumes, showHidden]);

  const refreshCatalogVolumes = useCallback(async () => {
    try {
      const cvols = await api.catalogVolumes();
      setCatalogVolumes(cvols);
    } catch {
      // Ignore transient daemon error during startup
    }
  }, []);

  useEffect(() => {
    let cleanupWs: (() => void) | undefined;
    (async () => {
      try {
        const [vols, wsList, upd, cvols] = await Promise.all([
          api.listVolumes().catch(() => [] as VolumeInfo[]),
          api.listWorkspaces().catch(() => [] as WorkspaceDto[]),
          api.updatesStatus().catch(() => null),
          api.catalogVolumes().catch(() => [] as CatalogVolumeDto[]),
        ]);
        setVolumes(vols);
        volumesSigRef.current = vols
          .map((v) => `${v.id}|${v.uri}|${v.label}|${v.available_bytes}`)
          .join(";");
        prevRemovableRef.current = new Map(
          vols.filter((v) => v.is_removable).map((v) => [v.id, v.label])
        );
        setCatalogVolumes(cvols);
        if (upd) setUpdateStatus(upd);
        const startUri = vols[0]?.uri || "local:///";
        const secondUri = vols[1]?.uri || startUri;

        if (wsList.length > 0) {
          setWorkspaces(wsList);
          const initialWs =
            wsList.find((w) => w.id === "default") || wsList[0];
          await applyWorkspace(
            initialWs,
            startUri,
            secondUri,
            detectHostIsWindows(vols)
          );
        } else {
          await Promise.all([
            loadDir("left", startUri),
            loadDir("right", secondUri),
          ]);
        }

        const existingJobs = await api.listTransfers();
        setJobs(existingJobs);
        const androidCp = consumeAndroidCopyPassPayload();
        if (androidCp && androidCp.sources.length > 0) {
          setCopyPassCtx({
            mode: androidCp.mode === "move" ? "move" : "copy",
            sources: androidCp.sources,
            destDir: androidCp.dest_dir || "",
          });
          setActiveApp("copypass");
        } else if (popoutApp !== "copypass") {
          api
            .consumeCopyPassInbox(false)
            .then((res) => {
              if (res?.payload?.sources?.length) {
                setCopyPassCtx({
                  mode: res.payload.mode === "move" ? "move" : "copy",
                  sources: res.payload.sources,
                  destDir: res.payload.dest_dir || "",
                });
                setActiveApp("copypass");
              }
            })
            .catch(() => null);
        }
        api.authStatus().then((st) => setAuthStatus(st)).catch(() => null);
        api
          .getNetworkSovereignty()
          .then((res) => {
            if (res?.profile) writeCachedSovereignty(res.profile);
          })
          .catch(() => null);
        api
          .profileGet()
          .then((cfg) => {
            setProfileConfig(cfg);
            if (cfg?.terms_acceptance?.terms_version === CURRENT_ALPHA_TERMS_VERSION) {
              setTermsAccepted(true);
            }
          })
          .catch(() => null);
        api.profileHistoryList().then((hist) => setProfileHistory(hist)).catch(() => null);
        api
          .getTermsStatus()
          .then((st) => {
            if (st.accepted && st.record?.terms_version === CURRENT_ALPHA_TERMS_VERSION) {
              setTermsAccepted(true);
              try {
                window.localStorage.setItem(
                  TERMS_LOCAL_STORAGE_KEY,
                  JSON.stringify({ accepted: true, ...st.record })
                );
              } catch {
                // ignore
              }
            }
          })
          .catch(() => null)
          .finally(() => setTermsChecking(false));
        api.listProfiles().then((reg) => setProfileRegistry(reg)).catch(() => null);
        let lastLivePaneRefreshMs = 0;
        cleanupWs = await subscribeTransferEvents((ev) => {
          if (ev.type === "job_updated") {
            setJobs((prev) => {
              const idx = prev.findIndex((j) => j.id === ev.job.id);
              if (idx >= 0) {
                const next = [...prev];
                const existing = next[idx];
                if (existing.status === "running" && ev.job.status === "running") {
                  const clamped = clampMonotonicTransferBytes(existing, ev.job);
                  next[idx] = { ...ev.job, bytes_done: clamped.bytes_done };
                } else {
                  next[idx] = ev.job;
                }
                return next;
              }
              return [ev.job, ...prev];
            });
            const isTerminal =
              ev.job.status === "completed" ||
              ev.job.status === "completed_with_errors" ||
              ev.job.status === "cancelled";
            const nowMs = Date.now();
            if (isTerminal || (ev.job.status === "running" && nowMs - lastLivePaneRefreshMs > 2000)) {
              lastLivePaneRefreshMs = nowMs;
              setLeft((l) => {
                const u = l.tabs.find((tb) => tb.id === l.activeTabId)?.uri;
                if (u) void loadDir("left", u, undefined, false, true);
                return l;
              });
              setRight((r) => {
                const u = r.tabs.find((tb) => tb.id === r.activeTabId)?.uri;
                if (u) void loadDir("right", u, undefined, false, true);
                return r;
              });
            }
          } else if (ev.type === "job_deleted") {
            setJobs((prev) => prev.filter((j) => j.id !== ev.job_id));
          }
        });
      } catch (e) {
        console.error("Bootstrap error:", e);
      }
    })();

    return () => {
      cleanupWs?.();
    };
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    const pollSync = async () => {
      try {
        const [dto, drvs, devs] = await Promise.all([
          api.syncDashboard(),
          api.drivesList().catch(() => [] as DriveSummaryDto[]),
          api.listDevices().catch(() => [] as DeviceDirectoryDto[]),
        ]);
        if (alive) {
          setSyncSummary(dto);
          setMeshDrivesList(drvs);
          setMeshDevicesDirectory(devs);
        }
      } catch {
        // Ignore if sync polling unavailable
      }
    };
    pollSync();
    const timer = window.setInterval(pollSync, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const meshDevices = useMemo<FilePaneMeshDevice[]>(() => {
    const selfHost = syncSummary?.device_name?.trim() || "Ez a gép";
    const localDrives = volumes.map((v) => ({
      id: v.id,
      label: v.label,
      uri: v.uri,
      freeBytes: v.available_bytes,
      totalBytes: v.total_bytes,
      isOnline: true,
    }));
    const list: FilePaneMeshDevice[] = [
      {
        key: "self",
        name:
          meshDevicesDirectory.find(
            (d) => d.device_name.toLowerCase() === selfHost.toLowerCase()
          )?.custom_name || selfHost,
        isSelf: true,
        online: true,
        connectionKind: "local",
        rttMs: 0,
        drives: localDrives,
      },
    ];
    const byKey = new Map<string, FilePaneMeshDevice>();
    for (const p of syncSummary?.peers ?? []) {
      const dev = meshDevicesDirectory.find(
        (d) =>
          (d.peer_id && d.peer_id === p.endpoint_id) ||
          d.device_name.toLowerCase() === p.device_name.toLowerCase()
      );
      const disp = dev?.custom_name?.trim() || p.device_name;
      byKey.set(p.device_name.toLowerCase(), {
        key: p.endpoint_id,
        name: disp,
        isSelf: false,
        online: p.online,
        connectionKind: p.connection_kind || (p.online ? "lan" : "offline"),
        rttMs: p.rtt_ms ?? null,
        drives: [],
      });
    }
    for (const d of meshDrivesList) {
      const host = d.last_device_name || "";
      if (host.toLowerCase() === selfHost.toLowerCase()) continue;
      const hk = (host || "remote").toLowerCase();
      let entry = byKey.get(hk);
      if (!entry) {
        entry = {
          key: host || d.id,
          name: host || "Mesh Node",
          isSelf: false,
          online: d.is_online,
          connectionKind: d.is_online ? "lan" : "offline",
          drives: [],
        };
        byKey.set(hk, entry);
      }
      entry.drives.push({
        id: d.id,
        label: d.custom_name || d.label,
        uri: `catalog://${d.id}/`,
        freeBytes: d.available_bytes,
        totalBytes: d.total_bytes,
        isOnline: d.is_online,
      });
    }
    if (liveMeshMachines.length > 0) {
      return liveMeshMachines.map((m) => ({
        key: m.key,
        nodeId: m.node_id,
        name: m.name,
        hostname: m.hostname,
        os: m.os,
        isSelf: m.is_self,
        online: m.online,
        connectionKind: m.connection_kind,
        accessKind: m.access_kind,
        pqAlg: m.pq_alg,
        rttMs: m.rtt_ms,
        drives: m.drives.map((d) => ({
          id: d.id,
          label: d.label,
          uri: d.uri,
          freeBytes: d.free_bytes,
          totalBytes: d.total_bytes,
          isOnline: d.is_online,
          isRemovable: d.is_removable,
          isFolderGrant: d.is_folder_grant,
          allowedActions: d.allowed_actions,
          expiresAtMs: d.expires_at_ms,
        })),
      }));
    }
    return [...list, ...Array.from(byKey.values())];
  }, [volumes, syncSummary, meshDrivesList, meshDevicesDirectory, liveMeshMachines]);

  // Listen for native OS system tray navigation events inside the desktop shell
  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || popoutApp) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const fn = await listen<{
          app?: SpaceAppId | "nodepass" | null;
          vaultTab?: "catalog" | "search" | "secrets" | "skillpass" | null;
          settingsTab?: SettingsTab | null;
          channelId?: string | null;
        }>("tray-navigate", (ev) => {
          const p = ev.payload || {};
          if (p.app) {
            setActiveApp(p.app === "nodepass" ? "remotepass" : p.app);
            if (!p.settingsTab) setSettingsTab(null);
          }
          if (p.vaultTab) setVaultTab(p.vaultTab);
          if (p.settingsTab) setSettingsTab(p.settingsTab);
          if (p.channelId) {
            setActiveApp("talkpass");
            setFocusTalkChannelId(p.channelId);
          }
        });
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch {
        // Ignore when running outside Tauri webview
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [popoutApp]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__ || popoutApp) return;
    let cancelled = false;
    let unlistenScreen: (() => void) | null = null;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const fn = await listen<{ action?: string }>("screenpass-quick-action", (ev) => {
          const action = ev.payload?.action || "record";
          setActiveApp("screenpass");
          setScreenQuickAction({ action, nonce: Date.now() });
        });
        if (cancelled) {
          fn();
        } else {
          unlistenScreen = fn;
        }
      } catch {
        // ignore outside Tauri
      }
    })();
    return () => {
      cancelled = true;
      unlistenScreen?.();
    };
  }, [popoutApp]);

  useEffect(() => {
    if (popoutApp) return;
    const onGlobalKey = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (window.__TAURI_INTERNALS__) {
          void toggleTalkQuickHub("chat");
        } else {
          setActiveApp("talkpass");
        }
      } else if (e.code === "KeyC") {
        e.preventDefault();
        if (window.__TAURI_INTERNALS__) {
          void toggleTalkQuickHub("clippass");
        } else {
          setActiveApp("clippass");
        }
      } else if (e.code === "KeyR") {
        e.preventDefault();
        setActiveApp("screenpass");
        setScreenQuickAction({ action: "record", nonce: Date.now() });
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [popoutApp]);

  const handleToggleHidden = async (next: boolean) => {
    setShowHidden(next);
    await Promise.all([
      loadDir("left", leftUri, next),
      loadDir("right", rightUri, next),
    ]);
    await persistWorkspace(activeWorkspaceId, { show_hidden: next });
  };

  const handleChangeTheme = (next: "dark" | "light") => {
    setTheme(next);
    persistWorkspace(activeWorkspaceId, { theme: next });
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(({ emit }) => emit("theme-changed", { theme: next }))
        .catch(() => {});
    }
  };

  const buildLiveProfile = useCallback(
    (base?: SpaceProfileConfig | null): SpaceProfileConfig => {
      const ref = base ?? profileConfig;
      const rawUrl = (ref?.cloud_endpoint_url || "").trim();
      const lowerUrl = rawUrl.toLowerCase();
      const cloudUrl =
        !rawUrl || lowerUrl.includes("sios.ws") || lowerUrl.includes("skillpass.id")
          ? "https://app.skillpass.space/api/v1/space-sync"
          : rawUrl;
      const existingMask = ref?.sync_mask;
      const existingApp = ref?.sections?.app_settings;
      return {
        schema_version: 1,
        app_id: "skillpass-space",
        updated_at_ms: ref?.updated_at_ms ?? 0,
        account_sub: authStatus?.user?.sub ?? ref?.account_sub ?? null,
        cloud_endpoint_url: cloudUrl,
        etag: ref?.etag ?? null,
        sync_mask: {
          general: existingMask?.general ?? true,
          workspaces: existingMask?.workspaces ?? true,
          hotlist: existingMask?.hotlist ?? true,
          locales: existingMask?.locales ?? true,
          sync_prefs: existingMask?.sync_prefs ?? true,
          editor_prefs: existingMask?.editor_prefs ?? true,
          app_settings: existingMask?.app_settings ?? true,
          projects: existingMask?.projects ?? true,
          talkpass: existingMask?.talkpass ?? true,
          contacts: existingMask?.contacts ?? true,
          drives: existingMask?.drives ?? true,
          agents: existingMask?.agents ?? true,
          remote_hosts: existingMask?.remote_hosts ?? true,
          shares_tickets: existingMask?.shares_tickets ?? true,
          notes: existingMask?.notes ?? true,
          automations: existingMask?.automations ?? true,
          cloud_sync_enabled: existingMask?.cloud_sync_enabled ?? false,
        },
        sections: {
          general: {
            theme,
            language: lang,
            show_hidden: showHidden,
            verify_after_copy: defaultVerify,
            conflict_policy: defaultConflict,
            layout_mode: layoutMode,
            view_mode: viewMode,
            sync_nav: syncNav,
            active_workspace_id: activeWorkspaceId,
            installed_apps: installedApps,
            pinned_widgets: pinnedWidgets,
          },
          workspaces,
          hotlist,
          locales: ref?.sections?.locales ?? [],
          sync_prefs: {
            device_name: syncSummary?.device_name || ref?.sections?.sync_prefs?.device_name || "",
            sync_interval_secs:
              syncSummary?.sync_interval_secs ||
              ref?.sections?.sync_prefs?.sync_interval_secs ||
              30,
          },
          editor_prefs: editorPrefs,
          app_settings: {
            filepass: {
              dual_pane_default: existingApp?.filepass?.dual_pane_default ?? true,
              show_hidden: existingApp?.filepass?.show_hidden ?? showHidden,
              verify_blake3: existingApp?.filepass?.verify_blake3 ?? defaultVerify,
              default_conflict_policy:
                existingApp?.filepass?.default_conflict_policy || defaultConflict,
            },
            editpass: {
              autosave: existingApp?.editpass?.autosave ?? editorPrefs.autosave,
              confirm_unsaved_close:
                existingApp?.editpass?.confirm_unsaved_close ?? editorPrefs.confirm_unsaved_close,
              csv_colorize: existingApp?.editpass?.csv_colorize ?? editorPrefs.csv_colorize,
              font_size: existingApp?.editpass?.font_size ?? editorPrefs.font_size,
              editor_mode: existingApp?.editpass?.editor_mode || editorPrefs.editor_mode,
              show_project_explorer: existingApp?.editpass?.show_project_explorer ?? true,
            },
            projectpass: {
              default_view: existingApp?.projectpass?.default_view || "kanban",
              auto_record_agent_talk: existingApp?.projectpass?.auto_record_agent_talk ?? true,
              auto_link_project_folders: existingApp?.projectpass?.auto_link_project_folders ?? true,
            },
            talkpass: {
              default_lang: existingApp?.talkpass?.default_lang || lang,
              auto_translate: existingApp?.talkpass?.auto_translate ?? false,
              record_agent_sessions: existingApp?.talkpass?.record_agent_sessions ?? true,
            },
            drivepass: {
              auto_scan_on_mount: existingApp?.drivepass?.auto_scan_on_mount ?? false,
              verify_bitrot_blake3: existingApp?.drivepass?.verify_bitrot_blake3 ?? true,
              include_in_cloud_inventory:
                existingApp?.drivepass?.include_in_cloud_inventory ?? false,
            },
            remotepass: {
              allow_unattended: existingApp?.remotepass?.allow_unattended ?? false,
              default_kind: existingApp?.remotepass?.default_kind || "desktop",
            },
            agentpass: {
              ollama_url: existingApp?.agentpass?.ollama_url || "http://127.0.0.1:11434",
              mlx_url: existingApp?.agentpass?.mlx_url || "http://127.0.0.1:8080",
              mcp_http_enabled: existingApp?.agentpass?.mcp_http_enabled ?? true,
              mcp_auto_log_talkpass: existingApp?.agentpass?.mcp_auto_log_talkpass ?? true,
            },
            vault: {
              auto_lock_minutes: existingApp?.vault?.auto_lock_minutes ?? 15,
              require_321_alerts: existingApp?.vault?.require_321_alerts ?? true,
            },
          },
        },
      };
    },
    [
      activeWorkspaceId,
      authStatus?.user?.sub,
      defaultConflict,
      defaultVerify,
      editorPrefs,
      hotlist,
      installedApps,
      lang,
      layoutMode,
      pinnedWidgets,
      profileConfig,
      showHidden,
      syncNav,
      syncSummary?.device_name,
      syncSummary?.sync_interval_secs,
      theme,
      viewMode,
      workspaces,
    ]
  );

  const liveProfileConfig = useMemo(
    () => buildLiveProfile(profileConfig),
    [buildLiveProfile, profileConfig]
  );

  const applyImportedProfile = useCallback(
    async (cfg: SpaceProfileConfig) => {
      setProfileConfig(cfg);
      const mask = cfg.sync_mask;
      if (mask.general) {
        const g = cfg.sections.general;
        if (g.theme === "dark" || g.theme === "light") setTheme(g.theme);
        if (g.language) setLang(g.language);
        setShowHidden(Boolean(g.show_hidden));
        setDefaultVerify(Boolean(g.verify_after_copy));
        if (
          g.conflict_policy === "overwrite" ||
          g.conflict_policy === "overwrite_newer" ||
          g.conflict_policy === "skip" ||
          g.conflict_policy === "rename"
        ) {
          setDefaultConflict(g.conflict_policy);
        }
        if (g.layout_mode === "dual" || g.layout_mode === "triple" || g.layout_mode === "focus") {
          setLayoutMode(g.layout_mode);
        }
        if (g.view_mode === "list" || g.view_mode === "compact" || g.view_mode === "grid") {
          setViewMode(g.view_mode);
        }
        setSyncNav(Boolean(g.sync_nav));
        if (Array.isArray(g.installed_apps)) setInstalledApps(g.installed_apps);
        if (Array.isArray(g.pinned_widgets)) setPinnedWidgets(g.pinned_widgets);
        if (g.active_workspace_id) setActiveWorkspaceId(g.active_workspace_id);
      }
      if (mask.editor_prefs && cfg.sections.editor_prefs) {
        setEditorPrefs(cfg.sections.editor_prefs);
      }
      if (mask.app_settings && cfg.sections.app_settings) {
        const fp = cfg.sections.app_settings.filepass;
        if (fp) {
          setShowHidden(Boolean(fp.show_hidden));
          setDefaultVerify(Boolean(fp.verify_blake3));
          if (
            fp.default_conflict_policy === "overwrite" ||
            fp.default_conflict_policy === "overwrite_newer" ||
            fp.default_conflict_policy === "skip" ||
            fp.default_conflict_policy === "rename"
          ) {
            setDefaultConflict(fp.default_conflict_policy);
          }
        }
        const ep = cfg.sections.app_settings.editpass;
        if (ep) {
          setEditorPrefs({
            autosave: Boolean(ep.autosave),
            confirm_unsaved_close: Boolean(ep.confirm_unsaved_close),
            csv_colorize: Boolean(ep.csv_colorize),
            font_size: Number(ep.font_size) || 13,
            editor_mode: ep.editor_mode || "split",
          });
        }
      }
      if (mask.hotlist && Array.isArray(cfg.sections.hotlist)) {
        setHotlist(cfg.sections.hotlist);
        try {
          window.localStorage.setItem("skillpass-hotlist", JSON.stringify(cfg.sections.hotlist));
        } catch {
          // Ignore storage quota errors
        }
      }
      if (mask.workspaces) {
        const list = await api.listWorkspaces().catch(() => []);
        if (list.length > 0) setWorkspaces(list);
      }
      if (mask.locales) {
        await reloadCustomLocales();
      }
    },
    [reloadCustomLocales, setLang]
  );

  const refreshProfileHistory = useCallback(() => {
    api
      .profileHistoryList()
      .then((hist) => setProfileHistory(hist))
      .catch(() => null);
  }, []);

  const spaceChromeCapabilities = useMemo<SpaceChromeCapabilities>(() => {
    const isTauri =
      typeof window !== "undefined" &&
      Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    const storeRestricted = isMobileStoreBuild();
    return {
      runtime: isMobile ? "mobile" : isTauri ? "desktop" : "web",
      localDisk: isTauri,
      p2pSync: isTauri,
      osClipboard: isTauri && !isMobile,
      nativeWebviewPopout: isTauri && !isMobile,
      appUpdates: isTauri && !isMobile && !storeRestricted,
      storeMobileRestricted: storeRestricted,
    };
  }, [isMobile]);

  const handleOpenWebUrlInTab = useCallback(
    (
      rawUrl: string,
      titleOverride?: string,
      opts?: { webAppId?: string; chromeless?: boolean }
    ) => {
      const norm = normalizeWebUrlInput(rawUrl);
      if (!norm) return;
      let host = norm;
      try {
        host = new URL(norm).hostname;
      } catch {
        // keep raw
      }
      const tabTitle = titleOverride?.trim() || host;
      const isFirstParty =
        host.endsWith(".skillpass.space") ||
        host === "skillpass.space" ||
        host === "skillpass.id" ||
        host.endsWith(".skillpass.id") ||
        host === "worldatlasofai.com" ||
        host.endsWith(".worldatlasofai.com") ||
        host.endsWith(".superskiller.com") ||
        host.endsWith(".ai2know.it") ||
        host.endsWith(".aiagentekagyakorlatban.hu") ||
        host.endsWith(".aiaudit.club") ||
        host.endsWith(".monitor.cat") ||
        host.endsWith(".aibootcamp.hu") ||
        host.endsWith(".aibos.club");
      setWebPassTabs((prev) => {
        const existing = prev.find((tb) => tb.url === norm);
        if (existing) {
          setActiveWebPassTabId(existing.id);
          return prev.map((tb) =>
            tb.id === existing.id
              ? {
                  ...tb,
                  webAppId: opts?.webAppId ?? tb.webAppId,
                  chromeless: opts?.chromeless ?? tb.chromeless ?? true,
                  isFirstParty: tb.isFirstParty || isFirstParty,
                }
              : tb
          );
        }
        const nextId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const nextTab: WebPassTab = {
          id: nextId,
          title: tabTitle,
          url: norm,
          history: [norm],
          historyIndex: 0,
          status: "probing",
          isFirstParty,
          webAppId: opts?.webAppId,
          chromeless: opts?.chromeless ?? true,
        };
        setActiveWebPassTabId(nextId);
        return [...prev, nextTab];
      });
      setActiveApp("webpass");
    },
    []
  );

  const handleOpenInWebPass = useCallback(
    (url: string, title: string, webAppId?: string) => {
      handleOpenWebUrlInTab(url, title, { webAppId, chromeless: true });
    },
    [handleOpenWebUrlInTab]
  );

  const handleOpenWebApp = useCallback(
    (app: EcosystemWebApp, mode?: "webpass" | "external") => {
      if (
        mode === "external" ||
        app.embedMode === "external" ||
        app.commerceKind === "physical_goods" ||
        (app.commerceKind === "digital_goods" && spaceChromeCapabilities.storeMobileRestricted)
      ) {
        openExternalBrowserUrl(app.url);
        return;
      }
      if (app.embedMode === "native_window" && spaceChromeCapabilities.nativeWebviewPopout) {
        openWebPassWindow(app.url, app.name);
        return;
      }
      handleOpenWebUrlInTab(app.url, app.name, {
        webAppId: app.id,
        chromeless: app.chromeless !== false,
      });
    },
    [handleOpenWebUrlInTab, spaceChromeCapabilities.nativeWebviewPopout, spaceChromeCapabilities.storeMobileRestricted]
  );

  const handleSaveWebWorkspace = useCallback(
    async (source: EcosystemWebApp | WebPassTab) => {
      const targetUrl = source.url;
      const webAppId = "webAppId" in source ? source.webAppId : source.id;
      const matched = findEcosystemWebAppByIdOrUrl(webAppId, targetUrl, loadCustomWebApps(), lang);
      const wsName =
        ("name" in source ? source.name : source.title) || matched?.name || "WebPass";
      const wsMenus = (matched?.menus && matched.menus.length > 0
        ? matched.menus
        : [{ id: "home", labelHu: wsName, labelEn: wsName, url: targetUrl }]
      ).map((m) => ({
        id: m.id,
        label_hu: m.labelHu,
        label_en: m.labelEn,
        url: m.url,
        icon: m.icon || "",
      }));
      const wsId = `web-${(matched?.id || wsName)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 28)}-${Date.now().toString(36).slice(-4)}`;
      const payload = {
        name: wsName,
        description: `WebPass · ${targetUrl}`,
        left_uri: leftUri,
        right_uri: rightUri,
        show_hidden: showHidden,
        theme,
        language: lang,
        verify_after_copy: defaultVerify,
        conflict_policy: defaultConflict,
        installed_apps: installedApps,
        pinned_widgets: pinnedWidgets,
        color: "#2563EB",
        default_app: "webpass",
        web_app_id: matched?.id || webAppId || "",
        web_app_url: targetUrl,
        web_menus: wsMenus,
      };
      try {
        const saved = await api.upsertWorkspace(wsId, payload);
        setWorkspaces((prev) => [...prev, saved]);
        setActiveWorkspaceId(saved.id);
      } catch {
        const localWs: WorkspaceDto = {
          id: wsId,
          ...payload,
          members: [],
          data_sources: [],
          marketplace_items: [],
          published_to_marketplace: false,
          updated_at_ms: Date.now(),
        };
        setWorkspaces((prev) => [...prev, localWs]);
        setActiveWorkspaceId(localWs.id);
      }
      handleOpenWebUrlInTab(targetUrl, wsName, { webAppId: matched?.id || webAppId, chromeless: true });
      showToastRef.current?.(
        trf("Munkatér mentve: „{0}”", "Workspace saved: \"{0}\"", [wsName])
      );
    },
    [leftUri, rightUri, showHidden, theme, lang, defaultVerify, defaultConflict, installedApps, pinnedWidgets, handleOpenWebUrlInTab]
  );

  // Sync per-account uninstalled modules
  const activeAccountSub = authStatus?.user?.sub || "local";
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`skillpass_uninstalled_modules_v1_${activeAccountSub}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setUninstalledModules(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
    } catch {
      setUninstalledModules([]);
    }
  }, [activeAccountSub]);

  const handleToggleUninstallModule = useCallback(
    (moduleId: string) => {
      if (CORE_UNREMOVABLE_MODULES.has(moduleId)) return;
      setUninstalledModules((prev) => {
        const exists = prev.includes(moduleId);
        const next = exists ? prev.filter((x) => x !== moduleId) : [...prev, moduleId];
        try {
          window.localStorage.setItem(
            `skillpass_uninstalled_modules_v1_${activeAccountSub}`,
            JSON.stringify(next)
          );
        } catch {
          // ignore
        }
        if (!exists && activeApp === moduleId) {
          setActiveApp("dashboard");
        }
        showToastRef.current?.(
          exists
            ? trf("Modul telepítve: {0}", "Module installed: {0}", [moduleId])
            : trf("Modul törölve a gépről: {0}", "Module uninstalled: {0}", [moduleId])
        );
        return next;
      });
    },
    [activeAccountSub, activeApp]
  );

  // Track opened apps & WebPass URLs for Topbar Undo/Redo History
  const activeWebPassTab = useMemo(
    () => webPassTabs.find((t) => t.id === activeWebPassTabId) || webPassTabs[0] || null,
    [webPassTabs, activeWebPassTabId]
  );
  useEffect(() => {
    if (skipHistoryPushRef.current) {
      skipHistoryPushRef.current = false;
      return;
    }
    const label =
      activeApp === "webpass" && activeWebPassTab
        ? activeWebPassTab.title || "WebPass"
        : activeApp;
    setNavHistory((prev) =>
      pushNavHistory(prev, {
        appId: activeApp,
        label,
        webUrl: activeApp === "webpass" ? activeWebPassTab?.url : undefined,
        webAppId: activeApp === "webpass" ? activeWebPassTab?.webAppId : undefined,
      })
    );
  }, [activeApp, activeWebPassTab?.url, activeWebPassTab?.title, activeWebPassTab?.webAppId]);

  const handleHistoryBack = useCallback(() => {
    setNavHistory((prev) => {
      const res = stepHistoryBack(prev);
      if (res.kind === "nav") {
        skipHistoryPushRef.current = true;
        if (res.entry.appId === "webpass" && res.entry.webUrl) {
          handleOpenWebUrlInTab(res.entry.webUrl, res.entry.label, {
            webAppId: res.entry.webAppId,
            chromeless: true,
          });
        } else {
          setActiveApp(res.entry.appId as SpaceAppId);
        }
      } else if (res.kind === "draft") {
        showToastRef.current?.(trf("Visszavonva: {0}", "Undone: {0}", [res.edit.label]));
      }
      return res.state;
    });
  }, [handleOpenWebUrlInTab]);

  const handleHistoryForward = useCallback(() => {
    setNavHistory((prev) => {
      const res = stepHistoryForward(prev);
      if (res.kind === "nav") {
        skipHistoryPushRef.current = true;
        if (res.entry.appId === "webpass" && res.entry.webUrl) {
          handleOpenWebUrlInTab(res.entry.webUrl, res.entry.label, {
            webAppId: res.entry.webAppId,
            chromeless: true,
          });
        } else {
          setActiveApp(res.entry.appId as SpaceAppId);
        }
      } else if (res.kind === "draft") {
        showToastRef.current?.(trf("Újra alkalmazva: {0}", "Redone: {0}", [res.edit.label]));
      }
      return res.state;
    });
  }, [handleOpenWebUrlInTab]);

  const handleHistoryJump = useCallback(
    (entry: AppNavHistoryEntry) => {
      skipHistoryPushRef.current = true;
      if (entry.appId === "webpass" && entry.webUrl) {
        handleOpenWebUrlInTab(entry.webUrl, entry.label, {
          webAppId: entry.webAppId,
          chromeless: true,
        });
      } else {
        setActiveApp(entry.appId as SpaceAppId);
      }
      setNavHistory((prev) => {
        const idx = prev.navEntries.findIndex((e) => e.id === entry.id);
        return idx >= 0 ? { ...prev, navIndex: idx } : prev;
      });
    },
    [handleOpenWebUrlInTab]
  );

  const handleHistoryUndoDraft = useCallback((edit: DraftEditEntry) => {
    showToastRef.current?.(trf("Visszavonva: {0}", "Undone: {0}", [edit.label]));
  }, []);

  // Listen for floating Orb Space Deck moon button ("talk-overlay:open-space-deck")
  useEffect(() => {
    if (typeof window === "undefined" || !window.__TAURI_INTERNALS__) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen("talk-overlay:open-space-deck", () => {
          setDeckRequest({ tab: "apps", nonce: Date.now() });
        })
      )
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (activeApp !== "webpass") {
      void hideEmbeddedWebPass();
    }
  }, [activeApp]);

  const handleDeckSaveProfile = useCallback(async (cfg: SpaceProfileConfig) => {
    setSyncBusy(true);
    try {
      const full = buildLiveProfile(cfg);
      const saved = await api.profileSave(full);
      setProfileConfig(saved);
      refreshProfileHistory();
    } finally {
      setSyncBusy(false);
    }
  }, [buildLiveProfile, refreshProfileHistory]);

  const handleDeckCloudPush = useCallback(
    async (cfg: SpaceProfileConfig, opts?: { force?: boolean }) => {
      setSyncBusy(true);
      setPendingConflict(null);
      try {
        const full = buildLiveProfile(cfg);
        await api.profileSave(full);
        const pushed = await api.profileCloudPush(opts);
        setProfileConfig(pushed);
        setPendingConflict(null);
        refreshProfileHistory();
        showToastRef.current?.(
          tr("SkillPass Space felhőbe szinkronizálva!", "Synced to SkillPass Space cloud!")
        );
      } catch (err) {
        const conflict = (err as { payload?: { conflict?: CloudPushConflictDto } })?.payload
          ?.conflict;
        if (conflict) {
          setPendingConflict(conflict);
          refreshProfileHistory();
          showToastRef.current?.(
            tr("Verzióütközés — válassz megoldást a Szinkron fülön!", "Sync conflict — resolve in the Sync tab!")
          );
        } else {
          showToastRef.current?.(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSyncBusy(false);
      }
    },
    [buildLiveProfile, lang, refreshProfileHistory]
  );

  const handleDeckCloudPull = useCallback(
    async (cfg: SpaceProfileConfig) => {
      setSyncBusy(true);
      try {
        await api.profileSave(buildLiveProfile(cfg));
        const pulled = await api.profileCloudPull();
        await applyImportedProfile(pulled);
        setPendingConflict(null);
        refreshProfileHistory();
        showToastRef.current?.(
          tr("Beállítások letöltve a SkillPass Space-ből!", "Settings pulled from SkillPass Space!")
        );
      } catch (err) {
        showToastRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncBusy(false);
      }
    },
    [applyImportedProfile, buildLiveProfile, lang, refreshProfileHistory]
  );

  const handleCreateCheckpoint = useCallback(
    async (label: string) => {
      setSyncBusy(true);
      try {
        await api.profileHistorySnapshot(label);
        refreshProfileHistory();
        showToastRef.current?.(tr("Visszaállítási pont létrehozva.", "Restore checkpoint created."));
      } catch (err) {
        showToastRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncBusy(false);
      }
    },
    [lang, refreshProfileHistory]
  );

  const handleRestoreCheckpoint = useCallback(
    async (id: string) => {
      setSyncBusy(true);
      try {
        const restored = await api.profileHistoryRestore(id);
        await applyImportedProfile(restored);
        setPendingConflict(null);
        refreshProfileHistory();
        showToastRef.current?.(tr("Korábbi verzió visszaállítva!", "Previous version restored!"));
      } catch (err) {
        showToastRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncBusy(false);
      }
    },
    [applyImportedProfile, lang, refreshProfileHistory]
  );

  const handleDeleteCheckpoint = useCallback(
    async (id: string) => {
      try {
        await api.profileHistoryDelete(id);
        refreshProfileHistory();
      } catch (err) {
        showToastRef.current?.(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshProfileHistory]
  );

  useEffect(() => {
    const syncAuthNow = async (callbackUrl?: string) => {
      try {
        const st = callbackUrl
          ? await api.authCompleteCallback(callbackUrl)
          : await api.authStatus();
        setAuthStatus(st);
        if (!st.login_in_progress) {
          const [reg, cfg] = await Promise.all([
            api.listProfiles().catch(() => null),
            api.profileGet().catch(() => null),
          ]);
          if (reg) setProfileRegistry(reg);
          if (cfg) await applyImportedProfile(cfg);
          if (st.authenticated && (cfg?.sync_mask?.cloud_sync_enabled || !cfg?.etag)) {
            api
              .profileCloudPull()
              .then(async (pulled) => {
                const finalCfg =
                  !cfg?.sync_mask?.cloud_sync_enabled
                    ? await api
                        .profileSave({
                          ...pulled,
                          sync_mask: {
                            ...pulled.sync_mask,
                            cloud_sync_enabled: true,
                          },
                        })
                        .catch(() => pulled)
                    : pulled;
                await applyImportedProfile(finalCfg);
                if (!cfg?.etag) {
                  showToastRef.current?.(
                    tr("SkillPass.space fiókadatok és beállítások letöltve!", "SkillPass.space profile & data restored!")
                  );
                }
                try {
                  const ts = Date.now();
                  for (const ch of [
                    "skillpass-projects-sync",
                    "skillpass-notes-sync",
                    "skillpass-contacts-sync",
                    "skillpass-dashboard-sync",
                  ]) {
                    const bc = new BroadcastChannel(ch);
                    bc.postMessage({ type: ch === "skillpass-notes-sync" ? "note-updated" : "db-synced", noteId: "*", ts });
                    bc.close();
                  }
                } catch {
                  // ignore
                }
              })
              .catch(() => {});
          }
          if (st.authenticated && callbackUrl) {
            showToastRef.current?.(tr("SkillPass.ID belépés sikeres", "SkillPass.ID signed in"));
          }
        }
      } catch (err) {
        if (callbackUrl) {
          showToastRef.current?.(err instanceof Error ? err.message : String(err));
        }
      }
    };

    const initialCb = consumeAndroidAuthCallback();
    if (initialCb) {
      void syncAuthNow(initialCb);
    }

    const resumeTimers: number[] = [];
    const onCallback = (ev: Event) => {
      const custom = ev as CustomEvent<{ url?: string }>;
      if (custom.detail?.url) {
        void syncAuthNow(custom.detail.url);
      }
    };
    const onOpenTalkChannel = (e: Event) => {
      const chId = (e as CustomEvent<{ channelId?: string }>).detail?.channelId;
      if (chId && chId.trim()) {
        setFocusTalkChannelId(chId.trim());
        setActiveApp("talkpass");
      }
    };
    window.addEventListener("skillpass:open-talk-channel", onOpenTalkChannel);
    const pendingTalk = consumePendingAndroidTalkChannel();
    if (pendingTalk) {
      setFocusTalkChannelId(pendingTalk);
      setActiveApp("talkpass");
    }

    const onResumed = () => {
      const pendingTalkResume = consumePendingAndroidTalkChannel();
      if (pendingTalkResume) {
        setFocusTalkChannelId(pendingTalkResume);
        setActiveApp("talkpass");
      }
      const pending = consumeAndroidAuthCallback();
      if (pending) {
        void syncAuthNow(pending);
      } else if (!authStatus?.authenticated || authStatus?.login_in_progress) {
        void syncAuthNow();
        if (authStatus?.login_in_progress) {
          resumeTimers.push(window.setTimeout(() => void syncAuthNow(), 600));
          resumeTimers.push(window.setTimeout(() => void syncAuthNow(), 1600));
        }
      }
    };
    const onVis = () => {
      if (!document.hidden) {
        onResumed();
      }
    };

    const onCopyPassIncoming = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode?: string; sources?: string[]; dest_dir?: string }>)
        .detail;
      if (detail?.sources?.length) {
        setCopyPassCtx({
          mode: detail.mode === "move" ? "move" : "copy",
          sources: detail.sources,
          destDir: detail.dest_dir || "",
        });
        setActiveApp("copypass");
      }
    };

    window.addEventListener("skillpass:auth-callback", onCallback);
    window.addEventListener("skillpass:auth-resumed", onResumed);
    window.addEventListener("skillpass:copypass-incoming", onCopyPassIncoming);
    window.addEventListener("focus", onResumed);
    document.addEventListener("visibilitychange", onVis);

    let unlistenCopyPass: (() => void) | null = null;
    let unlistenPassIntent: (() => void) | null = null;
    let unlistenAuthResumed: (() => void) | null = null;
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenAuthResumed = await listen("auth-resumed", () => {
            onResumed();
          });
          unlistenCopyPass = await listen<{
            mode?: string;
            sources?: string[];
            dest_dir?: string;
          }>("copypass-incoming", (ev) => {
            if (ev.payload?.sources?.length) {
              setCopyPassCtx({
                mode: ev.payload.mode === "move" ? "move" : "copy",
                sources: ev.payload.sources,
                destDir: ev.payload.dest_dir || "",
              });
              setActiveApp("copypass");
            }
          });
          unlistenPassIntent = await listen<{
            app_id?: string;
            action?: string;
            sources?: string[];
            dest_dir?: string;
          }>("pass-intent", (ev) => {
            const resolved = resolvePopoutSpaceAppId(ev.payload?.app_id);
            if (!resolved) return;
            if (resolved === "copypass" && ev.payload?.sources?.length) {
              setCopyPassCtx({
                mode: ev.payload.action === "move" ? "move" : "copy",
                sources: ev.payload.sources,
                destDir: ev.payload.dest_dir || "",
              });
            }
            setActiveApp(resolved);
          });
        })
        .catch(() => {});
    }

    return () => {
      for (const tid of resumeTimers) {
        window.clearTimeout(tid);
      }
      window.removeEventListener("skillpass:auth-callback", onCallback);
      window.removeEventListener("skillpass:auth-resumed", onResumed);
      window.removeEventListener("skillpass:copypass-incoming", onCopyPassIncoming);
      window.removeEventListener("skillpass:open-talk-channel", onOpenTalkChannel);
      window.removeEventListener("focus", onResumed);
      document.removeEventListener("visibilitychange", onVis);
      unlistenAuthResumed?.();
      unlistenCopyPass?.();
      unlistenPassIntent?.();
    };
  }, [applyImportedProfile, authStatus?.authenticated, authStatus?.login_in_progress, lang]);

  // Global TalkPass push & Android Bubbles bridge (active regardless of which module is focused)
  useEffect(() => {
    if (authStatus?.authenticated) {
      void closeWebPassAuthWindows();
    }
  }, [authStatus?.authenticated]);

  const activeAppRef = useRef<SpaceAppId>(activeApp);
  activeAppRef.current = activeApp;
  const focusTalkChRef = useRef<string | null>(focusTalkChannelId);
  focusTalkChRef.current = focusTalkChannelId;
  useEffect(() => {
    if (popoutApp) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;
    let prefsState: TalkNotificationPrefsDto = normalizeTalkNotificationPrefs(null);
    let localNodeId = "";
    let selfDisplayName = "";
    const channelsById = new Map<string, TalkChannelDto>();
    const seenIds = new Set<string>();
    let daemonConnUrl = "";
    let daemonConnToken = "";

    const syncAndroidPush = () => {
      if (window.SkillPassAndroid && daemonConnUrl && daemonConnToken) {
        registerAndroidDaemonForTalkPush(
          daemonConnUrl,
          daemonConnToken,
          Boolean(prefsState.notify_enabled && prefsState.android_bg_service && !prefsState.notify_dnd)
        );
      }
    };

    const connectPushBus = async () => {
      try {
        const [conn, summary] = await Promise.all([
          getDaemonConnection(),
          api.talkUnreadSummary(0).catch(() => null),
        ]);
        if (closed) return;
        daemonConnUrl = conn.url;
        daemonConnToken = conn.token;
        if (summary) {
          localNodeId = summary.local_node_id || "";
          selfDisplayName = summary.self_display_name || "";
          prefsState = normalizeTalkNotificationPrefs(summary.prefs);
          for (const ch of summary.channels || []) {
            channelsById.set(ch.id, ch);
          }
          for (const m of summary.recent_messages || []) {
            seenIds.add(m.id);
          }
        }
        syncAndroidPush();

        const wsBase = conn.url.replace(/^http/, "ws");
        ws = new WebSocket(`${wsBase}/ws/call?room=${encodeURIComponent("talk:__all__")}`);
        ws.onmessage = (evt) => {
          try {
            const parsed = JSON.parse(evt.data) as {
              type?: string;
              incoming?: boolean;
              channel_name?: string;
              payload?: TalkMessageDto & TalkNotificationPrefsDto & TalkChannelDto;
            };
            if (parsed.type === "talk_notification_prefs_updated" && parsed.payload) {
              prefsState = normalizeTalkNotificationPrefs(parsed.payload);
              syncAndroidPush();
              return;
            }
            if (parsed.type === "talk_channel_updated" && parsed.payload?.id) {
              channelsById.set(parsed.payload.id, parsed.payload);
              return;
            }
            if (parsed.type === "talk_message" && parsed.payload?.id && parsed.incoming) {
              const msg = parsed.payload as TalkMessageDto;
              const viewedChannelId =
                activeAppRef.current === "talkpass"
                  ? activeTalkChannelRef.current || focusTalkChRef.current || undefined
                  : undefined;
              const shouldPush = shouldNotifyIncomingTalkMessage(msg, prefsState, {
                localDeviceId: localNodeId,
                selfIdentityName: selfDisplayName,
                seenMessageIds: seenIds,
                mainWindowFocused: document.hasFocus(),
                activeApp: activeAppRef.current,
                activeChannelId: viewedChannelId,
                channelsById,
              });
              seenIds.add(msg.id);
              if (seenIds.size > 2000) seenIds.clear();
              if (!shouldPush) return;

              const ch = channelsById.get(msg.channel_id);
              const chName = parsed.channel_name || ch?.name || "TalkPass";
              const formatted = formatTalkNotificationContent(
                msg,
                chName,
                prefsState.notify_preview,
                tr
              );
              const isDirect =
                ch?.target_type === "dm_user" ||
                ch?.target_type === "dm_device" ||
                ch?.target_type === "dm_agent" ||
                ch?.kind === "direct";

              // Show interactive Messenger-style Chat Head card inside the main window if on another room/app
              if (
                document.hasFocus() &&
                (activeAppRef.current !== "talkpass" || viewedChannelId !== msg.channel_id)
              ) {
                const avatarLabel = isDirect ? msg.sender || chName : chName;
                const avUrl = (msg.sender_avatar_url || "").trim() || undefined;
                setMobileUnreadHeads((prev) => ({
                  ...prev,
                  [msg.channel_id]: {
                    channelId: msg.channel_id,
                    senderName: avatarLabel,
                    initials: initialsForLabel(avatarLabel),
                    avatarUrl: avUrl,
                    color: avatarColorForKey(msg.channel_id || avatarLabel),
                    count: (prev[msg.channel_id]?.count || 0) + 1,
                  },
                }));
                setMobileOrbUnread((prev) => ({
                  count: prev.count + 1,
                  channelId: msg.channel_id,
                  senderName: avatarLabel,
                  initials: initialsForLabel(avatarLabel),
                  avatarUrl: avUrl,
                  color: avatarColorForKey(msg.channel_id || avatarLabel),
                  verified: Boolean(msg.sender_verified),
                }));
                setTalkHeadToast({
                  channelId: msg.channel_id,
                  title: formatted.title,
                  snippet: formatted.body,
                  initials: initialsForLabel(avatarLabel),
                  color: avatarColorForKey(msg.channel_id || avatarLabel),
                  avatarUrl: avUrl,
                });
                if (talkHeadToastTimerRef.current) {
                  window.clearTimeout(talkHeadToastTimerRef.current);
                }
                talkHeadToastTimerRef.current = window.setTimeout(() => {
                  setTalkHeadToast(null);
                }, 9000);
              }

              if (window.SkillPassAndroid) {
                showAndroidTalkNotification({
                  channelId: msg.channel_id,
                  channelName: chName,
                  senderName:
                    prefsState.notify_preview === "hidden" ? "SkillPass TalkPass" : formatted.title,
                  body: formatted.body,
                  messageId: msg.id,
                  bubbleEnabled: prefsState.bubble_enabled,
                  soundEnabled: prefsState.notify_sound,
                  isDirect,
                });
              } else if (
                !window.__TAURI_INTERNALS__ &&
                typeof Notification !== "undefined" &&
                Notification.permission === "granted" &&
                !document.hasFocus()
              ) {
                const n = new Notification(formatted.title, {
                  body: formatted.body,
                  tag: `talkpass-${msg.channel_id}`,
                });
                n.onclick = () => {
                  window.focus();
                  setFocusTalkChannelId(msg.channel_id);
                  setActiveApp("talkpass");
                };
              }
            }
          } catch {
            // ignore non-json frames
          }
        };
        ws.onclose = () => {
          if (!closed) {
            retryTimer = window.setTimeout(() => void connectPushBus(), 2500);
          }
        };
      } catch {
        if (!closed) {
          retryTimer = window.setTimeout(() => void connectPushBus(), 3000);
        }
      }
    };
    void connectPushBus();

    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (talkHeadToastTimerRef.current) window.clearTimeout(talkHeadToastTimerRef.current);
      ws?.close();
    };
  }, [popoutApp, tr]);

  useEffect(() => {
    if (!authStatus?.login_in_progress) return;
    const timer = window.setInterval(async () => {
      try {
        const st = await api.authStatus();
        setAuthStatus(st);
        if (!st.login_in_progress) {
          void focusMainWindow();
          const [reg, cfg] = await Promise.all([
            api.listProfiles().catch(() => null),
            api.profileGet().catch(() => null),
          ]);
          if (reg) setProfileRegistry(reg);
          if (cfg) await applyImportedProfile(cfg);
          if (st.authenticated && (cfg?.sync_mask?.cloud_sync_enabled || !cfg?.etag)) {
            api
              .profileCloudPull()
              .then(async (pulled) => {
                const finalCfg =
                  !cfg?.sync_mask?.cloud_sync_enabled
                    ? await api
                        .profileSave({
                          ...pulled,
                          sync_mask: {
                            ...pulled.sync_mask,
                            cloud_sync_enabled: true,
                          },
                        })
                        .catch(() => pulled)
                    : pulled;
                await applyImportedProfile(finalCfg);
                if (!cfg?.etag) {
                  showToastRef.current?.(
                    tr("SkillPass.space fiókadatok és beállítások letöltve!", "SkillPass.space profile & data restored!")
                  );
                }
                try {
                  const ts = Date.now();
                  for (const ch of [
                    "skillpass-projects-sync",
                    "skillpass-notes-sync",
                    "skillpass-contacts-sync",
                    "skillpass-dashboard-sync",
                  ]) {
                    const bc = new BroadcastChannel(ch);
                    bc.postMessage({ type: ch === "skillpass-notes-sync" ? "note-updated" : "db-synced", noteId: "*", ts });
                    bc.close();
                  }
                } catch {
                  // ignore
                }
              })
              .catch(() => {});
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 700);
    return () => window.clearInterval(timer);
  }, [applyImportedProfile, authStatus?.login_in_progress]);

  const selectedOrCursorUris = useCallback((): string[] => {
    if (activePane.selected.size > 0) {
      return Array.from(activePane.selected);
    }
    const item = activePane.entries[activePane.cursor];
    return item ? [item.uri] : [];
  }, [activePane]);

  const openUriInViewer = useCallback(
    async (uri: string, name?: string) => {
      const fileName =
        name || uri.replace(/\\/g, "/").split("/").pop() || "attachment";
      const ext = fileName.includes(".")
        ? fileName.split(".").pop()?.toLowerCase() || ""
        : "";
      let resolvedUri = uri;
      const looksLikeScreenPass =
        fileName.toLowerCase().startsWith("screenpass_") ||
        uri.toLowerCase().includes("screenpass");
      const foreignOs =
        uri.startsWith("local://") &&
        isForeignOsLocalUri(uri, detectHostIsWindows(volumes));
      if (looksLikeScreenPass || foreignOs) {
        try {
          const res = await api.screenPassResolve(fileName, uri);
          if (res?.ok && res.local_uri) {
            resolvedUri = res.local_uri;
          }
        } catch {
          // keep original uri; viewer will display clean error if unreachable
        }
      }
      const normPath = resolvedUri.startsWith("local://")
        ? resolvedUri.slice("local://".length)
        : resolvedUri;
      setViewerState({
        entry: {
          name: fileName,
          uri: resolvedUri,
          path: normPath,
          is_dir: false,
          is_archive: false,
          size: 0,
          modified_ms: Date.now(),
          extension: ext,
          readonly: true,
          badges: {
            redundancy: "unknown",
            copy_count: 1,
            has_cloud: looksLikeScreenPass,
            has_ai_md: false,
            has_par2: false,
            is_offline: false,
          },
        },
        mode: "view",
      });
    },
    [volumes]
  );

  const openUriInEditPass = useCallback(
    async (uri: string, name?: string) => {
      const fileName =
        name || uri.replace(/\\/g, "/").split("/").pop() || "document.md";
      const ext = fileName.includes(".")
        ? fileName.split(".").pop()?.toLowerCase() || ""
        : "";
      const binaryOrMediaExts = new Set([
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "bmp",
        "ico",
        "tif",
        "tiff",
        "heic",
        "avif",
        "pdf",
        "mp4",
        "mov",
        "webm",
        "mkv",
        "avi",
        "mp3",
        "wav",
        "ogg",
        "m4a",
        "flac",
        "aac",
        "zip",
        "tar",
        "gz",
        "7z",
        "rar",
        "exe",
        "msi",
        "dmg",
        "pkg",
        "apk",
        "bin",
        "dll",
        "so",
        "dylib",
        "woff",
        "woff2",
        "ttf",
        "otf",
      ]);
      if (binaryOrMediaExts.has(ext)) {
        await openUriInViewer(uri, fileName);
        return;
      }
      const existing = editTabs.find((x) => x.uri === uri);
      if (existing) {
        setActiveEditTabId(existing.id);
        setActiveApp("editpass");
        return;
      }
      const id = `ed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let content = "";
      let savedContent = "";
      try {
        savedContent = await fetchRawText(uri);
        if (savedContent.length > 2_000_000 || savedContent.includes("\u0000")) {
          showToastRef.current(
            tr(
              "Ez a fájl bináris vagy túl nagy a szövegszerkesztőhöz — megnyitás előnézetben.",
              "This file is binary or too large for the text editor — opening in preview."
            )
          );
          await openUriInViewer(uri, fileName);
          return;
        }
        content = savedContent;
      } catch {
        savedContent = "";
        content = `# ${fileName}\n\n`;
      }
      try {
        const draft = window.localStorage.getItem(`editpass-draft:${uri}`);
        if (draft !== null && draft !== savedContent) {
          content = draft;
        }
      } catch {
        // ignore storage errors
      }
      const tabItem: EditPassTabItem = {
        id,
        uri,
        name: fileName,
        content,
        savedContent,
        dirty: content !== savedContent,
      };
      setEditTabs((prev) => [...prev, tabItem]);
      setActiveEditTabId(id);
      setActiveApp("editpass");
    },
    [editTabs, openUriInViewer, tr]
  );

  const handleOpenViewer = useCallback(
    (mode: "view" | "edit", overrideEntry?: FileEntry) => {
      const item = overrideEntry ?? activePane.entries[activePane.cursor];
      if (!item || item.is_dir) return;
      if (mode === "edit") {
        void openUriInEditPass(item.uri, item.name);
        return;
      }
      const ext = item.extension.toLowerCase();
      if (ext === "md" || ext === "markdown") {
        void openUriInEditPass(item.uri, item.name);
        return;
      }
      setViewerState({ entry: item, mode });
    },
    [activePane, openUriInEditPass]
  );

  const handleOpenTransfer = useCallback(
    (mode: TransferMode) => {
      const uris = selectedOrCursorUris();
      if (uris.length === 0) return;
      const singleBase =
        uris.length === 1
          ? uris[0].replace(/\/+$/, "").split("/").pop() || ""
          : "";
      setTransferModal({
        mode,
        sources: uris,
        destDir: oppositeUri,
        targetName: singleBase,
        origName: singleBase,
        verify: defaultVerify,
        conflict: defaultConflict,
        error: null,
      });
    },
    [defaultConflict, defaultVerify, oppositeUri, selectedOrCursorUris]
  );

  const handleOpenMkdir = useCallback(() => {
    if (activeUri.startsWith("archive://")) return;
    setMkdirModal({ name: "", busy: false, error: null });
  }, [activeUri]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);
  showToastRef.current = showToast;

  const handleQuickRestartUpdate = useCallback(async () => {
    if (quickUpdateBusy) return;
    setQuickUpdateBusy(true);
    setQuickUpdatePercent(null);
    let active = true;
    const pollId = window.setInterval(() => {
      if (!active) return;
      api
        .getUpdateProgress()
        .then((p) => {
          if (p.phase === "downloading" || p.phase === "verifying") {
            const nextPct = typeof p.percent === "number" ? Math.min(100, Math.max(0, p.percent)) : null;
            if (nextPct !== null) {
              setQuickUpdatePercent((prev) => (prev === null ? nextPct : Math.max(prev, nextPct)));
            }
          }
        })
        .catch(() => {});
    }, 350);
    try {
      const res = await api.applyStagedUpdate();
      if (res.detail) showToast(res.detail);
      const fresh = await api.updatesStatus().catch(() => null);
      if (fresh) setUpdateStatus(fresh);
    } catch (e) {
      showToast(
        trf("Frissítési hiba: {0}", "Update failed: {0}", [
          e instanceof Error ? e.message : String(e),
        ])
      );
    } finally {
      active = false;
      window.clearInterval(pollId);
      setQuickUpdateBusy(false);
      setQuickUpdatePercent(null);
    }
  }, [quickUpdateBusy, showToast, trf]);

  // Continuous reactive update watcher (mount + 4s stale check + 5m poll + focus/online/sovereignty)
  useUpdateWatcher({
    enabled: !popoutApp && !isMobileStoreBuild(),
    onStatus: (st) => setUpdateStatus(st),
    onNewVersionFound: (latest) => {
      showToast(
        trf("Új SkillPass Space verzió érhető el: {0}", "New SkillPass Space version available: {0}", [
          latest,
        ])
      );
    },
  });

  // Periodically refresh staged update status while a newer desktop version is being staged in background
  useEffect(() => {
    if (popoutApp || isMobile || !updateStatus?.update_available) return;
    if (
      updateStatus.staged_version &&
      updateStatus.latest_version &&
      updateStatus.staged_version === updateStatus.latest_version
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      api
        .updatesStatus()
        .then((st) => {
          setUpdateStatus(st);
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [
    popoutApp,
    isMobile,
    updateStatus?.update_available,
    updateStatus?.staged_version,
    updateStatus?.latest_version,
  ]);

  const handleUpdateWorkspace = useCallback(
    async (
      wsId: string,
      patch: {
        name: string;
        description?: string;
        color?: string;
        members?: WorkspaceMemberDto[];
        data_sources?: WorkspaceDataSourceDto[];
        marketplace_items?: string[];
        published_to_marketplace?: boolean;
      }
    ) => {
      const cleanName = patch.name.trim();
      if (!cleanName) return;
      const cur = workspaces.find((w) => w.id === wsId);
      if (!cur) return;
      try {
        const saved = await api.upsertWorkspace(wsId, {
          name: cleanName,
          description: patch.description !== undefined ? patch.description : cur.description,
          color: patch.color !== undefined ? patch.color : cur.color || "",
          left_uri: wsId === activeWorkspaceId ? leftUri : cur.left_uri,
          right_uri: wsId === activeWorkspaceId ? rightUri : cur.right_uri,
          show_hidden: wsId === activeWorkspaceId ? showHidden : cur.show_hidden,
          theme: wsId === activeWorkspaceId ? theme : cur.theme,
          language: wsId === activeWorkspaceId ? lang : cur.language,
          verify_after_copy: wsId === activeWorkspaceId ? defaultVerify : cur.verify_after_copy,
          conflict_policy: wsId === activeWorkspaceId ? defaultConflict : cur.conflict_policy,
          installed_apps: wsId === activeWorkspaceId ? installedApps : cur.installed_apps,
          pinned_widgets: wsId === activeWorkspaceId ? pinnedWidgets : cur.pinned_widgets,
          members: patch.members !== undefined ? patch.members : cur.members ?? [],
          data_sources:
            patch.data_sources !== undefined ? patch.data_sources : cur.data_sources ?? [],
          marketplace_items:
            patch.marketplace_items !== undefined
              ? patch.marketplace_items
              : cur.marketplace_items ?? [],
          published_to_marketplace:
            patch.published_to_marketplace !== undefined
              ? patch.published_to_marketplace
              : cur.published_to_marketplace ?? false,
        });
        setWorkspaces((prev) => prev.map((w) => (w.id === saved.id ? saved : w)));
        showToast(
          trf("Munkatér frissítve: „{0}”", "Workspace updated: \"{0}\"", [saved.name])
        );
      } catch (e) {
        console.error("Failed to update workspace:", e);
        showToast(
          tr("Nem sikerült menteni a munkatér módosításait.", "Failed to update workspace.")
        );
      }
    },
    [
      activeWorkspaceId,
      defaultConflict,
      defaultVerify,
      installedApps,
      lang,
      leftUri,
      pinnedWidgets,
      rightUri,
      showHidden,
      showToast,
      theme,
      workspaces,
    ]
  );

  const handleQuickCreateWorkspace = useCallback(
    async (rawName: string) => {
      const cleanName = rawName.trim();
      if (!cleanName) return;
      const id = `ws-${Date.now().toString(36)}`;
      try {
        const saved = await api.upsertWorkspace(id, {
          name: cleanName,
          description: "",
          left_uri: leftUri,
          right_uri: rightUri,
          show_hidden: showHidden,
          theme,
          language: lang,
          verify_after_copy: defaultVerify,
          conflict_policy: defaultConflict,
          installed_apps: installedApps,
          pinned_widgets: pinnedWidgets,
        });
        setWorkspaces((prev) => [...prev, saved]);
        await applyWorkspace(saved, leftUri, rightUri);
        showToast(
          trf("Munkatér létrehozva: „{0}”", "Workspace created: \"{0}\"", [saved.name])
        );
      } catch (e) {
        console.error("Failed to create workspace:", e);
        showToast(
          tr("Nem sikerült létrehozni a munkateret.", "Failed to create workspace.")
        );
      }
    },
    [
      applyWorkspace,
      defaultConflict,
      defaultVerify,
      installedApps,
      lang,
      leftUri,
      pinnedWidgets,
      rightUri,
      showHidden,
      showToast,
      theme,
    ]
  );

  const handleToggleInstalledApp = useCallback(
    (id: string) => {
      const next = installedApps.includes(id)
        ? installedApps.filter((x) => x !== id)
        : [...installedApps, id];
      setInstalledApps(next);
      persistWorkspace(activeWorkspaceId, { installed_apps: next });
    },
    [activeWorkspaceId, installedApps, persistWorkspace]
  );

  const handleTogglePinnedWidget = useCallback(
    (id: string) => {
      const next = pinnedWidgets.includes(id)
        ? pinnedWidgets.filter((x) => x !== id)
        : [...pinnedWidgets, id];
      setPinnedWidgets(next);
      persistWorkspace(activeWorkspaceId, { pinned_widgets: next });
    },
    [activeWorkspaceId, persistWorkspace, pinnedWidgets]
  );

  const handleInstallRegistryWorkspace = useCallback(
    async (reg: MarketplaceRegistryItem) => {
      const wsId = `${reg.id}-${Date.now()}`;
      const preset = reg.workspacePreset;
      const saved = await api.upsertWorkspace(wsId, {
        name: reg.name,
        description:
          tr(reg.descriptionHu || "", reg.descriptionEn || "") ||
          reg.descriptionEn ||
          reg.descriptionHu ||
          reg.id,
        left_uri: leftUri,
        right_uri: rightUri,
        show_hidden: showHidden,
        theme,
        language: lang,
        verify_after_copy: defaultVerify,
        conflict_policy: defaultConflict,
        installed_apps: preset?.installedApps ?? ["copypass", "drives", "webpass"],
        pinned_widgets: preset?.pinnedWidgets ?? ["storage-rings"],
        color: preset?.color || "#2563eb",
        members: [],
        data_sources: [],
        marketplace_items: [reg.id],
        published_to_marketplace: false,
      });
      setWorkspaces((prev) => [...prev, saved]);
      await applyWorkspace(saved, leftUri, rightUri);
      showToast(
        trf("Munkatér létrehozva: „{0}”", "Workspace created: \"{0}\"", [saved.name])
      );
    },
    [
      applyWorkspace,
      defaultConflict,
      defaultVerify,
      lang,
      leftUri,
      rightUri,
      showHidden,
      showToast,
      theme,
    ]
  );

  const broadcastDatabaseSync = useCallback((ts = Date.now()) => {
    for (const ch of [
      "skillpass-projects-sync",
      "skillpass-notes-sync",
      "skillpass-contacts-sync",
      "skillpass-dashboard-sync",
    ]) {
      try {
        const bc = new BroadcastChannel(ch);
        bc.postMessage({
          type:
            ch === "skillpass-notes-sync"
              ? "note-updated"
              : ch === "skillpass-projects-sync"
                ? "projects-synced"
                : ch === "skillpass-contacts-sync"
                  ? "contacts-synced"
                  : "db-synced",
          noteId: "*",
          ts,
        });
        bc.close();
      } catch {
        // ignore unsupported BroadcastChannel
      }
    }
  }, []);

  const bgPullInFlightRef = useRef(false);
  const lastBgPullAtRef = useRef(0);

  useEffect(() => {
    if (!authStatus?.authenticated || !profileConfig?.sync_mask?.cloud_sync_enabled) {
      return;
    }
    const runBgPull = async (forceCheck = false) => {
      if (bgPullInFlightRef.current) return;
      const now = Date.now();
      if (!forceCheck && now - lastBgPullAtRef.current < 15_000) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      bgPullInFlightRef.current = true;
      lastBgPullAtRef.current = now;
      try {
        const res = await api.profileCloudPullIfChanged();
        if (res.changed) {
          setProfileConfig(res.profile);
          broadcastDatabaseSync(Date.now());
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("404") && !msg.includes("pillanatkép")) {
          console.warn("[SkillPass] Background cloud sync pull failed:", msg);
        }
      } finally {
        bgPullInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void runBgPull(false);
    }, 45_000);
    const onFocus = () => {
      void runBgPull(false);
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void runBgPull(false);
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authStatus?.authenticated, profileConfig?.sync_mask?.cloud_sync_enabled, broadcastDatabaseSync]);

  // Unified Sync Coordinator status poller (30 s + focus)
  useEffect(() => {
    let disposed = false;
    const pollCoord = async () => {
      try {
        const st = await api.getSyncCoordinatorStatus();
        if (disposed || !st) return;
        setSyncCoordStatus(st);
        if (lastSyncRevisionRef.current >= 0 && st.revision > lastSyncRevisionRef.current) {
          window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
          broadcastDatabaseSync(Date.now());
        }
        lastSyncRevisionRef.current = st.revision;
      } catch {
        // daemon unavailable
      }
    };
    void pollCoord();
    const timer = window.setInterval(() => {
      void pollCoord();
    }, 30_000);
    const onFocus = () => {
      void pollCoord();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [broadcastDatabaseSync]);

  // Persistent Background RecordPass status (in-app singleton + Tauri overlay events)
  useEffect(() => {
    const unsubLocal = subscribeBgRecordStatus((st) => {
      setBgRecordStatus(st);
    });
    let disposed = false;
    let unlistenTauri: (() => void) | null = null;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<BgRecordStatus>("recordpass-bg-status", (ev) => {
            if (!disposed && ev.payload) {
              setBgRecordStatus(ev.payload);
            }
          })
        )
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenTauri = fn;
          }
        })
        .catch(() => {});
    }
    return () => {
      disposed = true;
      unsubLocal();
      try {
        unlistenTauri?.();
      } catch {
        // ignore
      }
    };
  }, []);

  const handleBgRecordPauseToggle = useCallback(() => {
    const cmd = bgRecordStatus.paused ? "resume" : "pause";
    if (bgRecordStatus.source === "overlay") {
      void sendRecordBgCommand(cmd);
    } else {
      dispatchBgRecordAction(cmd);
    }
  }, [bgRecordStatus.paused, bgRecordStatus.source]);

  const handleBgRecordStop = useCallback(() => {
    if (bgRecordStatus.source === "overlay") {
      void sendRecordBgCommand("stop");
    } else {
      dispatchBgRecordAction("stop");
    }
  }, [bgRecordStatus.source]);

  const handleBgRecordOpen = useCallback(() => {
    if (bgRecordStatus.source === "overlay") {
      void setRecordOverlayMinimized(false);
      void sendRecordBgCommand("show");
    } else {
      dispatchBgRecordAction("show");
      setActiveApp("recordpass");
    }
  }, [bgRecordStatus.source]);

  const handleRunUnifiedSync = useCallback(() => {
    setSyncBusy(true);
    api
      .runSyncCoordinator()
      .then((st) => {
        setSyncCoordStatus(st);
        lastSyncRevisionRef.current = st.revision;
        window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
        broadcastDatabaseSync(Date.now());
      })
      .catch((err) => {
        showToastRef.current?.(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setSyncBusy(false));
  }, [broadcastDatabaseSync]);

  const handleSyncNotesNow = useCallback(async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    try {
      let latestCfg: SpaceProfileConfig | null = null;
      try {
        latestCfg = await api.profileCloudPull();
      } catch (pullErr) {
        const msg = pullErr instanceof Error ? pullErr.message : String(pullErr);
        // 404 is expected on the very first sync before any snapshot exists
        if (!msg.includes("404") && !msg.includes("pillanatkép")) {
          throw pullErr;
        }
      }
      const pushed = await api.profileCloudPush();
      setProfileConfig(pushed ?? latestCfg);
      broadcastDatabaseSync(Date.now());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [broadcastDatabaseSync]);

  const handleSyncProjectsNow = useCallback(async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    try {
      let latestCfg: SpaceProfileConfig | null = null;
      try {
        latestCfg = await api.profileCloudPull();
      } catch (pullErr) {
        const msg = pullErr instanceof Error ? pullErr.message : String(pullErr);
        if (!msg.includes("404") && !msg.includes("pillanatkép")) {
          throw pullErr;
        }
      }
      const pushed = await api.profileCloudPush();
      setProfileConfig(pushed ?? latestCfg);
      broadcastDatabaseSync(Date.now());
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [broadcastDatabaseSync]);

  const handleEnableNotesCloudSync = useCallback(async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    try {
      const nextCfg: SpaceProfileConfig = {
        ...liveProfileConfig,
        cloud_endpoint_url:
          liveProfileConfig.cloud_endpoint_url ||
          "https://app.skillpass.space/api/v1/space-sync",
        sync_mask: {
          ...liveProfileConfig.sync_mask,
          cloud_sync_enabled: true,
          notes: true,
        },
      };
      const saved = await api.profileSave(nextCfg);
      setProfileConfig(saved);
      return await handleSyncNotesNow();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [handleSyncNotesNow, liveProfileConfig]);

  const handleOpenNewFile = useCallback(
    (mode: "md" | "custom", sideOverride?: "left" | "right") => {
      const targetSide = sideOverride ?? activeSide;
      const targetUri = targetSide === "left" ? leftUri : rightUri;
      if (targetUri.startsWith("archive://")) {
        showToast(tr("Archívumon belül nem hozható létre fájl.", "Cannot create files inside an archive."));
        return;
      }
      setNewFileModal({ mode, side: targetSide, dirUri: targetUri });
    },
    [activeSide, lang, leftUri, rightUri, showToast]
  );

  const handleClipboardPaste = useCallback(
    async (destDirOverride?: string, sideOverride?: "left" | "right") => {
      if (!fileClipboard || fileClipboard.uris.length === 0) return;
      const destDir = destDirOverride ?? activeUri;
      const side = sideOverride ?? activeSide;
      if (destDir.startsWith("archive://")) return;
      try {
        let savedQueueMode: "queued" | "parallel" = "queued";
        try {
          if (window.localStorage.getItem("skillpass_transfer_queue_mode") === "parallel") {
            savedQueueMode = "parallel";
          }
        } catch {
          // default to queued
        }
        const job = await api.createTransfer({
          sources: fileClipboard.uris,
          dest_dir: destDir,
          mode: fileClipboard.mode === "cut" ? "move" : "copy",
          verify_after_copy: defaultVerify,
          conflict_policy: defaultConflict,
          options: { queue_mode: savedQueueMode },
        });
        setJobs((prev) => [job, ...prev]);
        if (fileClipboard.mode === "cut") setFileClipboard(null);
        showToast(
          trf("{0} elem beillesztése elindítva", "Pasting {0} item(s)", [fileClipboard.uris.length])
        );
        window.setTimeout(() => loadDir(side, destDir, undefined, false), 400);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSide, activeUri, defaultConflict, defaultVerify, fileClipboard, lang, loadDir, showToast]
  );

  const handleSendToSync = useCallback(
    async (uris: string[]) => {
      if (!syncSummary?.sync_dir || uris.length === 0) return;
      const norm = syncSummary.sync_dir.replace(/\\/g, "/");
      const destUri = norm.startsWith("/") ? `local://${norm}` : `local:///${norm}`;
      try {
        const job = await api.createTransfer({
          sources: uris,
          dest_dir: destUri,
          mode: "copy",
          verify_after_copy: defaultVerify,
          conflict_policy: defaultConflict,
        });
        setJobs((prev) => [job, ...prev]);
        showToast(
          trf("Elküldve a FilePass Sync mappába ({0} elem)", "Sent to FilePass Sync ({0} item(s))", [uris.length])
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [defaultConflict, defaultVerify, lang, showToast, syncSummary?.sync_dir]
  );

  const handleDirectDropCopy = useCallback(
    async (side: "left" | "right", sourceUris: string[], destDirUri: string) => {
      const destClean = destDirUri.replace(/\/+$/, "");
      const filteredSources = sourceUris
        .map((u) => normalizeToLocalUri(u))
        .filter((u) => {
          const clean = u.replace(/\/+$/, "");
          if (!clean || clean === destClean) return false;
          const parent = clean.slice(0, Math.max(0, clean.lastIndexOf("/")));
          return parent !== destClean;
        });
      if (filteredSources.length === 0) return;

      const rawQueueMode =
        typeof window !== "undefined"
          ? window.localStorage.getItem("skillpass.copypass.queueMode")
          : null;
      const savedQueueMode: "queued" | "parallel" =
        rawQueueMode === "queued" ? "queued" : "parallel";
      try {
        const job = await api.createTransfer({
          sources: filteredSources,
          dest_dir: destDirUri,
          mode: "copy",
          verify_after_copy: defaultVerify,
          conflict_policy: defaultConflict,
          options: { queue_mode: savedQueueMode },
        });
        setJobs((prev) => [job, ...prev]);
        dirCacheRef.current.delete(`${destDirUri}|0`);
        dirCacheRef.current.delete(`${destDirUri}|1`);
        showToast(
          trf(
            "{0} elem másolása elindítva → {1}",
            "Copying {0} item(s) → {1}",
            [filteredSources.length, tabTitleFromUri(destDirUri, volumes)]
          )
        );
        window.setTimeout(() => void loadDir(side, destDirUri, undefined, false, true), 450);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [defaultConflict, defaultVerify, lang, loadDir, showToast, volumes]
  );

  // Guarantee internal drag state resets if the user cancels with Esc or drops outside the window.
  useEffect(() => {
    if (internalDragSide === null) return;
    const clear = () => setInternalDragSide(null);
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [internalDragSide]);

  // Tauri v2 Native OS Drag-and-Drop -> directly copy dropped host files into hovered FilePass pane.
  useEffect(() => {
    if (activeApp !== "filepass") {
      lastExternalDropSideRef.current = null;
      setExternalDropSide(null);
      return;
    }
    const hasTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
    if (!hasTauri) return;

    let disposed = false;
    let unlisten: (() => void) | null = null;
    const isWindows =
      typeof navigator !== "undefined" &&
      /win/i.test(navigator.platform || navigator.userAgent);

    const hitTestPane = (pos: { x: number; y: number } | undefined): "left" | "right" | null => {
      const leftEl = document.querySelector('[data-filepass-pane="left"]');
      const rightEl = document.querySelector('[data-filepass-pane="right"]');
      return resolveDropPaneFromPosition({
        position: pos,
        panes: {
          left: leftEl ? leftEl.getBoundingClientRect() : null,
          right: rightEl ? rightEl.getBoundingClientRect() : null,
        },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        dpr: window.devicePixelRatio || 1,
        isWindows,
      });
    };

    void (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        const fn = await getCurrentWebview().onDragDropEvent((event) => {
          if (disposed) return;
          const p = event.payload;
          if (p.type === "enter" || p.type === "over") {
            const sideHit = hitTestPane(p.position);
            lastExternalDropSideRef.current = sideHit;
            setExternalDropSide(sideHit);
          } else if (p.type === "leave") {
            lastExternalDropSideRef.current = null;
            setExternalDropSide(null);
          } else if (p.type === "drop") {
            const sideHit = p.position ? hitTestPane(p.position) : lastExternalDropSideRef.current;
            lastExternalDropSideRef.current = null;
            setExternalDropSide(null);
            if (sideHit && Array.isArray(p.paths) && p.paths.length > 0) {
              const targetUri =
                sideHit === "left"
                  ? activePollSideRef.current.leftUri
                  : activePollSideRef.current.rightUri;
              const sourceUris = p.paths.map((fp) => normalizeToLocalUri(fp));
              void handleDirectDropCopy(sideHit, sourceUris, targetUri);
            }
          }
        });
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch {
        // non-Tauri or unsupported platform
      }
    })();

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [activeApp, handleDirectDropCopy]);

  const handleRevealUri = useCallback(
    async (uri: string) => {
      try {
        await api.revealPath(uri);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [showToast]
  );

  const handleRunVfsUndo = useCallback(async () => {
    try {
      const res = await api.runVfsUndo();
      showToast(trf("Visszavonva: {0}", "Undone: {0}", [res.summary]));
      await refreshVfsUndo();
      await loadDir(activeSide, activeUri);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e));
    }
  }, [activeSide, activeUri, refreshVfsUndo, showToast, trf]);

  const handleOpenDelete = useCallback(
    (permanent = false) => {
      const uris = selectedOrCursorUris();
      if (uris.length === 0) return;
      setDeleteModal({ uris, busy: false, permanent, error: null });
    },
    [selectedOrCursorUris]
  );

  const toggleSelectAllActive = useCallback(() => {
    const setter = activeSide === "left" ? setLeft : setRight;
    setter((prev) => {
      if (prev.selected.size >= prev.entries.length && prev.entries.length > 0) {
        return { ...prev, selected: new Set() };
      }
      return { ...prev, selected: new Set(prev.entries.map((e) => e.uri)) };
    });
  }, [activeSide]);

  const handleOpenArchiveModal = useCallback(
    (mode: "pack" | "unpack") => {
      const uris = selectedOrCursorUris();
      const first = uris[0] ?? "";
      if (mode === "unpack") {
        const archiveSource = isArchiveUriOrName(first)
          ? first
          : activePane.entries.find((e) => e.is_archive)?.uri || first;
        if (!archiveSource) return;
        setArchiveModal({
          mode: "unpack",
          sources: [archiveSource],
          destValue: oppositeUri,
          busy: false,
          error: null,
        });
      } else {
        if (uris.length === 0) return;
        const defaultName = `archive-${new Date().toISOString().slice(0, 10)}.zip`;
        setArchiveModal({
          mode: "pack",
          sources: uris,
          destValue: defaultName,
          busy: false,
          error: null,
        });
      }
    },
    [activePane.entries, oppositeUri, selectedOrCursorUris]
  );

  const handleOpenMultiRename = useCallback(
    (explicitEntry?: FileEntry) => {
      const uris = explicitEntry
        ? [explicitEntry.uri]
        : activePane.selected.size > 0
          ? Array.from(activePane.selected)
          : activePane.entries
              .filter((e) => e.uri.startsWith("local://"))
              .map((e) => e.uri);
      if (uris.length > 0) {
        setRenameUris(uris);
      }
    },
    [activePane.entries, activePane.selected]
  );

  const anyModalOpen = Boolean(
    paletteOpen ||
      quickClipOpen ||
      renameUris ||
      compareOpen ||
      newFileModal ||
      fileInfoEntry ||
      singleRenameModal ||
      viewerState ||
      settingsTab ||
      storeOpen ||
      helpOpen ||
      aboutOpen ||
      mkdirModal ||
      deleteModal ||
      archiveModal ||
      transferModal
  );

  useEffect(() => {
    const onGlobalQuickClip = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        setQuickClipOpen((prev) => !prev);
      } else if (e.key === "Escape" && quickClipOpen) {
        setQuickClipOpen(false);
      }
    };
    window.addEventListener("keydown", onGlobalQuickClip);
    return () => window.removeEventListener("keydown", onGlobalQuickClip);
  }, [quickClipOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (anyModalOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "Space") {
        e.preventDefault();
        setDeckRequest((prev) => ({ tab: "apps", nonce: (prev?.nonce ?? 0) + 1 }));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (activeApp === "webpass") return;
        e.preventDefault();
        setVaultTab("search");
        setActiveApp("vault");
        return;
      }
      if (activeApp !== "filepass") return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setCompareOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m") {
        e.preventDefault();
        handleOpenMultiRename();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        toggleHotlistUri(activeUri);
        return;
      }
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack(activeSide);
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward(activeSide);
        return;
      }

      if (e.key === "Tab") {
        e.preventDefault();
        setActiveSide((s) => (s === "left" ? "right" : "left"));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => ({
          ...p,
          selected: new Set(p.entries.map((item) => item.uri)),
        }));
      } else if (e.key === "Escape") {
        if (activePane.selected.size > 0) {
          e.preventDefault();
          const setter = activeSide === "left" ? setLeft : setRight;
          setter((p) => ({ ...p, selected: new Set() }));
        }
      } else if (e.key === "ArrowDown" && e.shiftKey) {
        e.preventDefault();
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => {
          const orderedUris = p.entries.map((item) => item.uri);
          const nextSel = applyShiftArrowSelection({
            orderedUris,
            cursorIndex: p.cursor,
            anchorIndex: selectionAnchorRef.current[activeSide],
            delta: 1,
          });
          selectionAnchorRef.current[activeSide] = nextSel.anchorIndex;
          return { ...p, selected: nextSel.selected, cursor: nextSel.cursorIndex };
        });
      } else if (e.key === "ArrowUp" && e.shiftKey) {
        e.preventDefault();
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => {
          const orderedUris = p.entries.map((item) => item.uri);
          const nextSel = applyShiftArrowSelection({
            orderedUris,
            cursorIndex: p.cursor,
            anchorIndex: selectionAnchorRef.current[activeSide],
            delta: -1,
          });
          selectionAnchorRef.current[activeSide] = nextSel.anchorIndex;
          return { ...p, selected: nextSel.selected, cursor: nextSel.cursorIndex };
        });
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => {
          const nextCursor = Math.min(Math.max(0, p.entries.length - 1), p.cursor + 1);
          selectionAnchorRef.current[activeSide] = nextCursor;
          return { ...p, cursor: nextCursor };
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => {
          const nextCursor = Math.max(0, p.cursor - 1);
          selectionAnchorRef.current[activeSide] = nextCursor;
          return { ...p, cursor: nextCursor };
        });
      } else if (e.key === " " || e.key === "Insert") {
        e.preventDefault();
        const curEntry = activePane.entries[activePane.cursor];
        const setter = activeSide === "left" ? setLeft : setRight;
        setter((p) => {
          const orderedUris = p.entries.map((item) => item.uri);
          if (orderedUris.length === 0) return p;
          const nextSel = applyInsertSpaceToggle({
            orderedUris,
            currentSelected: p.selected,
            cursorIndex: p.cursor,
          });
          selectionAnchorRef.current[activeSide] = nextSel.anchorIndex;
          return { ...p, selected: nextSel.selected, cursor: nextSel.cursorIndex };
        });
        if (e.key === " " && curEntry?.is_dir) {
          void measureFolderSize(curEntry.uri);
        }
      } else if (e.key === "Enter") {
        const entry = activePane.entries[activePane.cursor];
        if (!entry) return;
        if (entry.is_dir) {
          loadDir(activeSide, entry.uri);
        } else if (entry.is_archive) {
          const norm = entry.path.replace(/\\/g, "/");
          loadDir(activeSide, `archive://${norm}!/`);
        } else {
          handleOpenViewer("view", entry);
        }
      } else if (e.key === "Backspace") {
        if (activePane.parentUri) {
          e.preventDefault();
          loadDir(activeSide, activePane.parentUri);
        }
      } else if (e.key === "F1") {
        e.preventDefault();
        handleOpenNewFile("md");
      } else if (e.key === "F2") {
        e.preventDefault();
        handleOpenNewFile("custom");
      } else if (
        e.key === "F3" ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "q")
      ) {
        e.preventDefault();
        handleOpenViewer("view");
      } else if (e.key === "F4") {
        e.preventDefault();
        handleOpenViewer("edit");
      } else if (e.key === "F5" && e.altKey) {
        e.preventDefault();
        handleOpenArchiveModal("pack");
      } else if (e.key === "F9" && e.altKey) {
        e.preventDefault();
        handleOpenArchiveModal("unpack");
      } else if (e.key === "F5") {
        e.preventDefault();
        handleOpenTransfer("copy");
      } else if (e.key === "F6" && e.shiftKey) {
        const cur = activePane.entries[activePane.cursor];
        if (cur && !cur.uri.startsWith("archive://")) {
          e.preventDefault();
          setSingleRenameModal({ entry: cur, name: cur.name, busy: false, error: null });
        }
      } else if (e.key === "F6") {
        e.preventDefault();
        handleOpenTransfer("move");
      } else if (e.key === "F7") {
        e.preventDefault();
        handleOpenMkdir();
      } else if (e.key === "F8") {
        e.preventDefault();
        handleOpenDelete(e.shiftKey);
      } else if (e.key === "Delete" && e.shiftKey) {
        e.preventDefault();
        handleOpenDelete(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (latestUndo) {
          e.preventDefault();
          void handleRunVfsUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        if (!window.getSelection()?.toString()) {
          const uris = selectedOrCursorUris();
          if (uris.length > 0) {
            e.preventDefault();
            setFileClipboard({ mode: "copy", uris });
            showToast(trf("{0} elem másolva", "Copied {0} item(s)", [uris.length]));
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x") {
        if (!window.getSelection()?.toString()) {
          const uris = selectedOrCursorUris().filter((u) => !u.startsWith("archive://"));
          if (uris.length > 0) {
            e.preventDefault();
            setFileClipboard({ mode: "cut", uris });
            showToast(trf("{0} elem kivágva", "Cut {0} item(s)", [uris.length]));
          }
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        if (fileClipboard && fileClipboard.uris.length > 0) {
          e.preventDefault();
          handleClipboardPaste();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        loadDir(activeSide, activeUri);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeApp,
    activePane,
    activeSide,
    activeUri,
    anyModalOpen,
    fileClipboard,
    goBack,
    goForward,
    handleClipboardPaste,
    handleOpenArchiveModal,
    handleOpenDelete,
    handleOpenMkdir,
    handleOpenMultiRename,
    handleOpenNewFile,
    handleOpenTransfer,
    handleOpenViewer,
    lang,
    loadDir,
    selectedOrCursorUris,
    showToast,
    toggleHotlistUri,
  ]);

  const makeTabHandlers = (side: "left" | "right", state: PaneState) => {
    const setter = side === "left" ? setLeft : setRight;
    return {
      onSelectTab: (tabId: string) => {
        const found = state.tabs.find((tb) => tb.id === tabId);
        setter((p) => ({ ...p, activeTabId: tabId }));
        if (found) loadDir(side, found.uri);
      },
      onNewTab: () => {
        const cur =
          state.tabs.find((tb) => tb.id === state.activeTabId)?.uri || "local:///";
        const id = `tab-${Date.now()}`;
        setter((p) => ({
          ...p,
          tabs: [...p.tabs, { id, title: tabTitleFromUri(cur), uri: cur }],
          activeTabId: id,
        }));
      },
      onCloseTab: (tabId: string) => {
        setter((p) => {
          const remaining = p.tabs.filter((tb) => tb.id !== tabId);
          const nextActive =
            p.activeTabId === tabId ? remaining[0]?.id || "tab-1" : p.activeTabId;
          const nextUri = remaining.find((tb) => tb.id === nextActive)?.uri;
          if (nextUri) loadDir(side, nextUri);
          return { ...p, tabs: remaining, activeTabId: nextActive };
        });
      },
      onCursorChange: (idx: number) => setter((p) => ({ ...p, cursor: idx })),
      onSelectionChange: (next: Set<string>) =>
        setter((p) => ({ ...p, selected: new Set(next) })),
      onToggleSelect: (uri: string) =>
        setter((p) => {
          const next = new Set(p.selected);
          if (next.has(uri)) next.delete(uri);
          else next.add(uri);
          return { ...p, selected: next };
        }),
    };
  };

  const leftHandlers = makeTabHandlers("left", left);
  const rightHandlers = makeTabHandlers("right", right);

  const copyTabToOther = useCallback(
    (fromSide: "left" | "right", tab: PaneTab) => {
      const toSide = fromSide === "left" ? "right" : "left";
      const toSetter = toSide === "left" ? setLeft : setRight;
      const newTabId = `tab-${Date.now()}`;
      toSetter((prev) => ({
        ...prev,
        tabs: [
          ...prev.tabs,
          { id: newTabId, title: tabTitleFromUri(tab.uri), uri: tab.uri },
        ],
        activeTabId: newTabId,
      }));
      loadDir(toSide, tab.uri);
      showToast(
        trf("Fül átmásolva a {0} panelre", "Tab copied to {0} pane", [
          toSide === "right" ? tr("jobb", "right") : tr("bal", "left"),
        ])
      );
    },
    [lang, loadDir, showToast]
  );

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [activeWorkspaceId, workspaces]
  );

  const activeWorkspaceKey = activeWorkspaceId || "default";
  const DEFAULT_FAV_APPS: SpaceAppId[] = [
    "filepass",
    "projectpass",
    "notespass",
    "talkpass",
    "agentpass",
    "drives",
  ];
  const favoriteApps = useMemo<SpaceAppId[]>(
    () => favoritesByWorkspace[activeWorkspaceKey] ?? DEFAULT_FAV_APPS,
    [favoritesByWorkspace, activeWorkspaceKey]
  );

  const toggleFavoriteApp = useCallback(
    (app: SpaceAppId) => {
      setFavoritesByWorkspace((prev) => {
        const cur = prev[activeWorkspaceKey] ?? DEFAULT_FAV_APPS;
        const exists = cur.includes(app);
        const nextList = exists ? cur.filter((x) => x !== app) : [...cur, app];
        const nextMap = { ...prev, [activeWorkspaceKey]: nextList };
        try {
          window.localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify(nextMap));
        } catch {
          // ignore storage quota errors
        }
        const wsLabel = activeWorkspace?.name || "Default";
        showToast(
          exists
            ? trf("Eltávolítva a(z) „{0}” kedvenceiből.", 'Removed from "{0}" favorites.', [wsLabel])
            : trf("Hozzáadva a(z) „{0}” bal oldali sávjához.", 'Added to "{0}" sidebar favorites.', [wsLabel])
        );
        return nextMap;
      });
    },
    [activeWorkspaceKey, activeWorkspace, lang, showToast]
  );

  const reorderFavoriteApps = useCallback(
    (fromApp: SpaceAppId, toApp: SpaceAppId) => {
      if (fromApp === toApp) return;
      setFavoritesByWorkspace((prev) => {
        const cur = [...(prev[activeWorkspaceKey] ?? DEFAULT_FAV_APPS)];
        const fromIdx = cur.indexOf(fromApp);
        const toIdx = cur.indexOf(toApp);
        if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
        const [moved] = cur.splice(fromIdx, 1);
        cur.splice(toIdx, 0, moved);
        const nextMap = { ...prev, [activeWorkspaceKey]: cur };
        try {
          window.localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify(nextMap));
        } catch {
          // ignore storage quota errors
        }
        return nextMap;
      });
    },
    [activeWorkspaceKey]
  );

  const applyFavoriteAppsPreset = useCallback(
    (apps: SpaceAppId[], label: string) => {
      setFavoritesByWorkspace((prev) => {
        const nextMap = { ...prev, [activeWorkspaceKey]: apps };
        try {
          window.localStorage.setItem("skillpass_ws_favorite_apps_v1", JSON.stringify(nextMap));
        } catch {
          // ignore storage quota errors
        }
        return nextMap;
      });
      const wsLabel = activeWorkspace?.name || "Default";
      showToast(
        trf("„{0}” nézet aktiválva ({1}).", 'Activated "{0}" focus preset ({1}).', [
          label,
          wsLabel,
        ])
      );
    },
    [activeWorkspace?.name, activeWorkspaceKey, showToast, trf]
  );

  const primaryFreeVolume = useMemo(
    () => volumes.find((v) => v.total_bytes > 0) ?? null,
    [volumes]
  );

  const activeJobCount = useMemo(
    () =>
      jobs.filter((j) =>
        j.status === "running" || j.status === "queued" || j.status === "paused"
      ).length,
    [jobs]
  );

  const activeEntry = activePane.entries[activePane.cursor] ?? null;

  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: "cmd-new-md",
        title: `${t("fkey.new_md")} (.md)`,
        category: "FilePass",
        shortcut: "F1",
        run: () => {
          setActiveApp("filepass");
          handleOpenNewFile("md");
        },
      },
      {
        id: "cmd-new-file",
        title: `${t("fkey.new_file")}…`,
        category: "FilePass",
        shortcut: "F2",
        run: () => {
          setActiveApp("filepass");
          handleOpenNewFile("custom");
        },
      },
      {
        id: "cmd-rename",
        title: t("ops.rename"),
        category: "FilePass",
        shortcut: fmtShortcut("Ctrl+M"),
        run: () => handleOpenMultiRename(),
      },
      {
        id: "cmd-compare",
        title: t("ops.compare"),
        category: "FilePass",
        shortcut: fmtShortcut("Ctrl+Shift+D"),
        run: () => {
          setActiveApp("filepass");
          setCompareOpen(true);
        },
      },
      {
        id: "cmd-layout-2p",
        title: `${t("layout.dual")} Layout`,
        category: "View",
        run: () => {
          setActiveApp("filepass");
          setLayoutMode("dual");
        },
      },
      {
        id: "cmd-layout-3p",
        title: `${t("layout.triple")} Layout`,
        category: "View",
        run: () => {
          setActiveApp("filepass");
          setLayoutMode("triple");
        },
      },
      {
        id: "cmd-layout-1p",
        title: `${t("layout.focus")} Layout`,
        category: "View",
        run: () => {
          setActiveApp("filepass");
          setLayoutMode("focus");
        },
      },
      {
        id: "cmd-sync-nav",
        title: `${t("nav.sync_nav")} (${syncNav ? "ON" : "OFF"})`,
        category: "View",
        run: () => setSyncNav((s) => !s),
      },
      {
        id: "cmd-hotlist-star",
        title: tr("Hotlist / Kedvenc mappa hozzáadása", "Add Hotlist / Favorite Folder"),
        category: "Nav",
        shortcut: "Ctrl+D",
        run: () => toggleHotlistUri(activeUri),
      },
      {
        id: "cmd-app-dashboard",
        title: tr("Áttekintés (Dashboard)", "Dashboard Overview"),
        category: "App",
        run: () => setActiveApp("dashboard"),
      },
      {
        id: "cmd-app-filepass",
        title: t("shell.filepass"),
        category: "App",
        run: () => setActiveApp("filepass"),
      },
      {
        id: "cmd-app-copypass",
        title: tr("CopyPass — Okos Másolás, Áthelyezés & Kapacitás-tervező", "CopyPass — Smart Copy, Move & Capacity Planner"),
        category: "App",
        run: () => setActiveApp("copypass"),
      },
      {
        id: "cmd-app-sync",
        title: t("shell.sync"),
        category: "App",
        run: () => setActiveApp("sync"),
      },
      {
        id: "cmd-app-vault",
        title: t("shell.vault"),
        category: "App",
        shortcut: "Ctrl+K",
        run: () => {
          setVaultTab("search");
          setActiveApp("vault");
        },
      },
      {
        id: "cmd-app-editpass",
        title: tr("EditPass IDE & Dokumentumstúdió", "EditPass IDE & Document Studio"),
        category: "App",
        run: () => setActiveApp("editpass"),
      },
      {
        id: "cmd-app-projectpass",
        title: tr("ProjectPass — Projektek & Feladatok", "ProjectPass — Projects & Tasks"),
        category: "App",
        run: () => setActiveApp("projectpass"),
      },
      {
        id: "cmd-app-drives",
        title: tr("DrivePass — Meghajtókezelő & Adatleltár", "DrivePass — Drives & Inventory"),
        category: "App",
        run: () => setActiveApp("drives"),
      },
      {
        id: "cmd-fast-index-refresh",
        title: tr("Gyors fájlnév-index frissítése", "Refresh Fast Filename Index"),
        category: "FilePass",
        run: () => {
          void api
            .refreshFileIndex()
            .then((res) =>
              showToast(
                trf("Gyors index frissítve: {0} elem", "Fast index refreshed: {0} items", [
                  res.indexed_count ?? 0,
                ])
              )
            )
            .catch(() => undefined);
        },
      },
      {
        id: "cmd-drives-treemap",
        title: tr("Lemezterület Treemap (DrivePass)", "Disk Usage Treemap (DrivePass)"),
        category: "App",
        run: () => setActiveApp("drives"),
      },
      {
        id: "cmd-app-talkpass",
        title: t("shell.talkpass"),
        category: "App",
        run: () => setActiveApp("talkpass"),
      },
      {
        id: "cmd-app-remotepass",
        title: tr("RemotePass & NodePass — Távoli Vezérlés & VPS", "RemotePass & NodePass — Remote Control & VPS"),
        category: "App",
        run: () => setActiveApp("remotepass"),
      },
      {
        id: "cmd-app-agentpass",
        title: tr(
          "AgentPass & MCP — AI Agentek (Codex, Claude, Antigravity, Gemini, Ollama, MLX)",
          "AgentPass & MCP — AI Agents (Codex, Claude, Antigravity, Gemini, Ollama, MLX)"
        ),
        category: "App",
        run: () => setActiveApp("agentpass"),
      },
      {
        id: "cmd-app-contactspass",
        title: tr(
          "ContactsPass — Cégek, Emberek, Agentek, Cégcsoport & SkillPass.id Szervezetek",
          "ContactsPass — Companies, People, Agents & SkillPass.id Organizations"
        ),
        category: "App",
        run: () => setActiveApp("contactspass"),
      },
      {
        id: "cmd-app-organigrampass",
        title: tr(
          "OrganigramPass — Szervezeti ábra, munkatársak, külső beszállítók, gépek & RolePass",
          "OrganigramPass — Org chart, employees, external suppliers, devices & RolePass"
        ),
        category: "App",
        run: () => setActiveApp("organigrampass"),
      },
      {
        id: "cmd-app-notespass",
        title: tr(
          "NotesPass — Google Keep jegyzetek, checklistek és ProjectPass átadás",
          "NotesPass — Keep notes, checklists & ProjectPass handoff"
        ),
        category: "App",
        run: () => setActiveApp("notespass"),
      },
      {
        id: "cmd-app-screenpass",
        title: tr(
          "ScreenPass — Képernyőkép, görgető rögzítés, videó, rajzolás, PSD & PDF",
          "ScreenPass — Screenshot, scrolling capture, video, drawing, PSD & PDF"
        ),
        category: "App",
        run: () => setActiveApp("screenpass"),
      },
      {
        id: "cmd-app-clippass",
        title: trf(
          "ClipPass — Okos vágólap, promptok, SKILL.md, guardrail & gyorsvezérlő ({0})",
          "ClipPass — Smart clipboard, prompts, SKILL.md, guardrails & quick launcher ({0})",
          [fmtShortcut("Ctrl+Shift+V")]
        ),
        category: "App",
        run: () => setActiveApp("clippass"),
      },
      {
        id: "cmd-app-autopass",
        title: tr(
          "AutoPass — Automatizmusok és ütemezett háttérfeladatok",
          "AutoPass — Automations & scheduled background tasks"
        ),
        category: "App",
        run: () => setActiveApp("autopass"),
      },
      {
        id: "cmd-app-cloudpass",
        title: tr(
          "CloudPass — Google Drive, OneDrive, S3, R2 & FTP/SFTP",
          "CloudPass — Google Drive, OneDrive, S3, R2 & FTP/SFTP"
        ),
        category: "App",
        run: () => setActiveApp("cloudpass"),
      },
      {
        id: "cmd-app-queuepass",
        title: tr(
          "QueuePass — Gépközi elosztott + poszt-kvantum AI sorok & Space Kredit",
          "QueuePass — Distributed cross-machine & post-quantum AI queues & Space Credits"
        ),
        category: "App",
        run: () => setActiveApp("queuepass"),
      },
      {
        id: "cmd-app-modelpass",
        title: tr(
          "ModellPass — Lokális LLM, Kép, Videó & Audio modellek (SkillPass.space)",
          "ModelPass — Local LLM, Image, Video & Audio models (SkillPass.space)"
        ),
        category: "App",
        run: () => setActiveApp("modelpass"),
      },
      {
        id: "cmd-app-monitorpass",
        title: tr(
          "MonitorPass — Gépállapot, hálózati sebességteszt, riasztások & AV szenzorok",
          "MonitorPass — Machine telemetry, speed test, alerts & AV security sensors"
        ),
        category: "App",
        run: () => setActiveApp("monitorpass"),
      },
      {
        id: "cmd-app-rolepass",
        title: tr(
          "RolePass — Szerepkör mátrix, egyedi munkaterek & teljes audit napló",
          "RolePass — Role permission matrix, custom workspaces & audit log"
        ),
        category: "App",
        run: () => setActiveApp("rolepass"),
      },
      {
        id: "cmd-app-connectpass",
        title: tr(
          "ConnectPass — Slack, Telegram, E-mail, MCP, API & Webhook csatornák",
          "ConnectPass — Slack, Telegram, Email, MCP, API & Webhook channels"
        ),
        category: "App",
        run: () => setActiveApp("connectpass"),
      },
      {
        id: "cmd-app-brainpass",
        title: tr(
          "BrainPass — Vállalati Vault Agy, Markdown/PII index & Agent kereső",
          "BrainPass — Corporate Vault Brain, Anonymized Markdown & Agent Search"
        ),
        category: "App",
        run: () => setActiveApp("brainpass"),
      },
      {
        id: "cmd-app-anonimpass",
        title: tr(
          "AnonimPass — PII/üzleti titok anonimizáló (.md + ContactsPass ID) & Fotó arc-kockázó",
          "AnonimPass — PII/Secret Anonymizer (.md + ContactsPass IDs) & Face Pixelator"
        ),
        category: "App",
        run: () => setActiveApp("anonimpass"),
      },
      {
        id: "cmd-app-mdpass",
        title: tr(
          "MDPass — Pure-Rust MarkItDown (PDF/DOCX/XLSX/PPTX/EPUB/EML/HTML/ZIP → Markdown)",
          "MDPass — Pure-Rust MarkItDown (Documents → Markdown)"
        ),
        category: "App",
        run: () => setActiveApp("mdpass"),
      },
      {
        id: "cmd-app-cleanpass",
        title: tr(
          "CleanPass — Tárhelytisztító, Build Cache & Böngésző karbantartó",
          "CleanPass — Disk Cleaner, Build Caches & Browser Maintenance"
        ),
        category: "App",
        run: () => setActiveApp("cleanpass"),
      },
      {
        id: "cmd-app-recordpass",
        title: tr(
          "RecordPass — CPU diktálás bárhol, Polish, Meeting & lokális MCP",
          "RecordPass — CPU Dictation Anywhere, Polish, Meetings & Local MCP"
        ),
        category: "App",
        run: () => setActiveApp("recordpass"),
      },
      {
        id: "cmd-app-livepass",
        title: tr(
          "LivePass — Előadás, webinárium & videómeeting (live.skillpass.space)",
          "LivePass — Presentations, Webinars & Video Meetings (live.skillpass.space)"
        ),
        category: "App",
        run: () => setActiveApp("livepass"),
      },
      ...(govCompanionConnected
        ? [
            {
              id: "cmd-app-govpass",
              title: tr(
                "GovPass — AGENT-GOV 360 v4.1, AI-leltár & 7-pilléres Passport",
                "GovPass — AGENT-GOV 360 v4.1, AI Inventory & 7-pillar Passport"
              ),
              category: "App",
              run: () => setActiveApp("govpass"),
            },
            {
              id: "cmd-app-legalpass",
              title: tr(
                "LegalPass — AI-jogi kisokos, Metadata Scrubber & Art. 50 Stúdió",
                "LegalPass — AI Legal Guide, Metadata Scrubber & Art. 50 Studio"
              ),
              category: "App",
              run: () => setActiveApp("legalpass"),
            },
            {
              id: "cmd-app-isopass",
              title: tr(
                "ISOPass — ISO/IEC 42001/27001/23894, SoA, Belső Audit & Auditori Szoba",
                "ISOPass — ISO/IEC 42001/27001/23894, SoA, Audits & Auditor Room"
              ),
              category: "App",
              run: () => setActiveApp("isopass"),
            },
            {
              id: "cmd-app-nispass",
              title: tr(
                "NISPass — NIS2 / CRA Art. 14 / DORA, Elsősegély & SBOM",
                "NISPass — NIS2 / CRA Art. 14 / DORA, First Aid & SBOM"
              ),
              category: "App",
              run: () => setActiveApp("nispass"),
            },
            {
              id: "cmd-app-privacypass",
              title: tr(
                "PrivacyPass — GDPR ROPA, DPIA, DSAR Kaszkád & k-anonimitás",
                "PrivacyPass — GDPR ROPA, DPIA, DSAR Cascade & k-anonymity"
              ),
              category: "App",
              run: () => setActiveApp("privacypass"),
            },
          ]
        : []),
      {
        id: "cmd-app-signpass",
        title: tr(
          "SignPass — E-Aláírás (0 Ft Digital ID, Adobe Sign, DÁP/QTSP, ProjectPass Kanban)",
          "SignPass — E-Signature (0 Ft Digital ID, Adobe Sign, QTSP, ProjectPass Kanban)"
        ),
        category: "App",
        run: () => setActiveApp("signpass"),
      },
      {
        id: "cmd-app-hub",
        title: tr(
          "Space Hub (Megosztás, Kapcsolatok, Hibajegyek, Hírek)",
          "Space Hub (SharePass, Contacts, Tickets, News)"
        ),
        category: "App",
        run: () => setActiveApp("hub"),
      },
      {
        id: "cmd-wizard",
        title: tr("SkillPass Space Varázsló (Útmutató)", "SkillPass Space Wizard"),
        category: "System",
        run: () => setWizardOpen(true),
      },
      {
        id: "cmd-settings",
        title: t("topbar.settings"),
        category: "System",
        run: () => setSettingsTab("general"),
      },
      {
        id: "cmd-store",
        title: t("topbar.store"),
        category: "System",
        run: () => setStoreOpen(true),
      },
      {
        id: "cmd-theme",
        title: `Theme: ${theme === "dark" ? "Light" : "Dark"}`,
        category: "System",
        run: () => handleChangeTheme(theme === "dark" ? "light" : "dark"),
      },
    ],
    [activeUri, govCompanionConnected, handleChangeTheme, handleOpenMultiRename, lang, syncNav, t, theme, toggleHotlistUri, tr]
  );

  return (
    <div
      className={`app-shell is-${deviceClass}${isMobile ? " is-mobile" : ""}${
        popoutNoteId ? " is-note-popout" : ""
      }`}
      data-device={deviceClass}
    >
      {popoutNoteId ? (
        <div className="sp-spectrum-bar" aria-hidden="true" />
      ) : (
        <AppTopbar
        isMobile={isMobile}
        theme={theme}
        onToggleTheme={() => handleChangeTheme(theme === "dark" ? "light" : "dark")}
        activeApp={activeApp}
        hubTab={hubTab}
        layoutMode={layoutMode}
        syncNav={syncNav}
        updateStatus={updateStatus}
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspaceId}
        installedApps={installedApps}
        pinnedWidgets={pinnedWidgets}
        favoriteApps={favoriteApps}
        favoritesByWorkspace={favoritesByWorkspace}
        primaryFreeVolume={primaryFreeVolume}
        mountedVolumes={volumes}
        syncSummary={syncSummary}
        profileConfig={liveProfileConfig}
        profileHistory={profileHistory}
        pendingConflict={pendingConflict}
        syncBusy={syncBusy}
        syncCoordStatus={syncCoordStatus}
        bgRecordStatus={bgRecordStatus}
        onBgRecordPauseToggle={handleBgRecordPauseToggle}
        onBgRecordStop={handleBgRecordStop}
        onBgRecordOpen={handleBgRecordOpen}
        onRunUnifiedSync={handleRunUnifiedSync}
        deckRequest={deckRequest}
        onToggleFavoriteApp={toggleFavoriteApp}
        onToggleInstalledApp={handleToggleInstalledApp}
        onTogglePinnedWidget={handleTogglePinnedWidget}
        onInstallRegistryWorkspace={handleInstallRegistryWorkspace}
        onReorderFavoriteApps={reorderFavoriteApps}
        onApplyFavoritePreset={applyFavoriteAppsPreset}
        onCreateWorkspace={handleQuickCreateWorkspace}
        onUpdateWorkspace={handleUpdateWorkspace}
        authStatus={authStatus}
        profileRegistry={profileRegistry}
        onSelectApp={(app, nextHubTab) => {
          setActiveApp(app);
          if (nextHubTab) setHubTab(nextHubTab);
        }}
        onOpenWebApp={handleOpenWebApp}
        onOpenInWebPass={handleOpenInWebPass}
        onSaveWebWorkspace={(app) => void handleSaveWebWorkspace(app)}
        onDeckOpenChange={setDeckOpen}
        uninstalledModules={uninstalledModules}
        onToggleUninstallModule={handleToggleUninstallModule}
        navHistory={navHistory}
        onHistoryBack={handleHistoryBack}
        onHistoryForward={handleHistoryForward}
        onHistoryJump={handleHistoryJump}
        onHistoryUndoDraft={handleHistoryUndoDraft}
        onChangeLayout={setLayoutMode}
        onToggleSyncNav={() => setSyncNav((s) => !s)}
        onOpenMultiRename={() => handleOpenMultiRename()}
        onOpenCompare={() => setCompareOpen(true)}
        onSelectWorkspace={(ws) =>
          applyWorkspace(ws, volumes[0]?.uri || leftUri, volumes[1]?.uri || rightUri)
        }
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenQuickClipPass={() => setQuickClipOpen(true)}
        onOpenVaultSearch={() => {
          setVaultTab("search");
          setActiveApp("vault");
        }}
        onOpenVaultSkillPass={() => {
          setVaultTab("skillpass");
          setActiveApp("vault");
        }}
        onOpenStore={() => setStoreOpen(true)}
        onOpenWizard={() => setWizardOpen(true)}
        onOpenSettings={setSettingsTab}
        onOpenAbout={() => setAboutOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenMobileMenu={() => setMobileMenuOpen(true)}
        onQuickRestartUpdate={handleQuickRestartUpdate}
        quickUpdateBusy={quickUpdateBusy}
        quickUpdatePercent={quickUpdatePercent}
        onAuthChanged={(st) => setAuthStatus(st)}
        onRegistryChanged={(reg) => setProfileRegistry(reg)}
        onProfileLoaded={applyImportedProfile}
        onSaveProfile={handleDeckSaveProfile}
        onCloudPush={handleDeckCloudPush}
        onCloudPull={handleDeckCloudPull}
        onCreateCheckpoint={handleCreateCheckpoint}
        onRestoreCheckpoint={handleRestoreCheckpoint}
        onDeleteCheckpoint={handleDeleteCheckpoint}
        onRefreshHistory={refreshProfileHistory}
        onShowToast={showToast}
      />
      )}

      {/* Optional Pinned Widgets Strip */}
      {!popoutNoteId && !isMobile && pinnedWidgets.length > 0 && (
        <div className="widget-strip">
          {pinnedWidgets.includes("storage-meter") && (
            <div className="widget-chip">
              <HardDrive size={13} />
              <span>
                {volumes.length} {tr("kötet", "volumes")}
                {primaryFreeVolume
                  ? ` · ${fmtBytes(primaryFreeVolume.available_bytes)} ${t("pane.drive.free").toLowerCase()}`
                  : ""}
              </span>
            </div>
          )}
          {pinnedWidgets.includes("blake3-quickcheck") && (
            <div className="widget-chip">
              <ShieldCheck size={13} />
              <span>
                SafeCopy:{" "}
                {defaultVerify
                  ? tr("BLAKE3 Visszaolvasás BE", "BLAKE3 Read-Back ON")
                  : tr("Gyors On-the-Fly BLAKE3", "Fast On-the-Fly BLAKE3")}{" "}
                · {activeJobCount} {tr("aktív átvitel", "active transfers")}
              </span>
            </div>
          )}
          {pinnedWidgets.includes("sync-pulse") && (
            <div
              className="widget-chip"
              style={{ cursor: "pointer" }}
              onClick={() => setActiveApp("sync")}
              title={t("sync.title")}
            >
              <span className="pulse-dot" />
              <span>
                {activeWorkspace?.name || tr("Alapértelmezett", "Default")} · P2P:{" "}
                {syncSummary
                  ? `${syncSummary.peers.filter((p) => p.online).length}/${syncSummary.peers.length} ${tr("online", "online")}`
                  : tr("Háttérszolgáltatás online", "Daemon Online")}
              </span>
            </div>
          )}
        </div>
      )}

      {/* SkillPass Desktop Shell Body (Rail + Active Mini-App Stage) */}
      <div className="shell-body">
        {!popoutApp && !isMobile && (
          <AppRail
            activeApp={activeApp}
            favoriteApps={favoriteApps}
            uninstalledModules={uninstalledModules}
            govCompanionConnected={govCompanionConnected}
            onReorderFavoriteApps={reorderFavoriteApps}
            activeWebApp={(() => {
              if (activeWorkspace?.default_app === "webpass" && activeWorkspace.web_menus && activeWorkspace.web_menus.length > 0) {
                return {
                  id: activeWorkspace.web_app_id || activeWorkspace.id,
                  name: activeWorkspace.name,
                  menus: activeWorkspace.web_menus.map((m) => ({
                    id: m.id,
                    labelHu: m.label_hu,
                    labelEn: m.label_en,
                    url: m.url,
                    icon: m.icon || undefined,
                  })),
                };
              }
              const matched = findEcosystemWebAppByIdOrUrl(
                activeWebPassTab?.webAppId,
                activeWebPassTab?.url,
                loadCustomWebApps(),
                lang
              );
              return matched && matched.menus && matched.menus.length > 0
                ? {
                    id: matched.id,
                    name: matched.name,
                    domain: matched.domain,
                    menus: matched.menus,
                  }
                : null;
            })()}
            activeWebUrl={activeWebPassTab?.url || ""}
            onNavigateWebMenu={(url, lbl) => {
              if (activeWebPassTab) {
                const norm = normalizeWebUrlInput(url);
                if (!norm) return;
                setWebPassTabs((prev) =>
                  prev.map((tb) =>
                    tb.id === activeWebPassTab.id
                      ? {
                          ...tb,
                          url: norm,
                          title: tb.title || lbl,
                          history: [...tb.history.slice(0, tb.historyIndex + 1), norm],
                          historyIndex: tb.historyIndex + 1,
                          status: "probing",
                          blockReason: undefined,
                        }
                      : tb
                  )
                );
                setActiveApp("webpass");
              } else {
                handleOpenInWebPass(url, lbl);
              }
            }}
            onSaveCurrentWebWorkspace={
              activeWebPassTab ? () => void handleSaveWebWorkspace(activeWebPassTab) : undefined
            }
            onExitWebMenu={() => setActiveApp("dashboard")}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            activeWorkspaceName={activeWorkspace?.name || tr("Alapértelmezett", "Default")}
            onSelectWorkspace={(ws) =>
              applyWorkspace(ws, volumes[0]?.uri || leftUri, volumes[1]?.uri || rightUri)
            }
            hasDirtyEditTabs={editTabs.some((x) => x.dirty)}
            authAuthenticated={Boolean(authStatus?.authenticated)}
            activeTransferCount={
              jobs.filter(
                (j) =>
                  j.status === "running" ||
                  j.status === "paused" ||
                  j.status === "queued"
              ).length
            }
            syncSummary={syncSummary}
            onSelectApp={setActiveApp}
            onSelectVaultCatalog={() => {
              setVaultTab("catalog");
              setActiveApp("vault");
            }}
            onOpenStore={() => setStoreOpen(true)}
          />
        )}

        <div className="shell-stage">
          {!authStatus?.authenticated && !promoDismissed && !popoutApp && (
            <div className="skillpass-connect-strip">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <ShieldCheck size={15} color="#2563eb" />
                <span>
                  {tr("Kösd össze a SkillPass.ID fiókodat a közös szerkesztéshez, ticketekhez, szinkronhoz és a Space felhőhöz!", "Connect your SkillPass.ID to unlock collaborative editing, synced settings, tickets and cloud access!")}
                </span>
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={async () => {
                    try {
                      const { start, status, opened } = await startSkillPassLogin();
                      setAuthStatus(status);
                      if (!opened && start.browser_warning) {
                        showToast(start.browser_warning);
                      }
                    } catch (e) {
                      showToast(String(e));
                    }
                  }}
                >
                  {tr("Belépés SkillPass.ID-vel", "Connect SkillPass.ID")}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setPromoDismissed(true)}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
          {activeApp === "filepass" && (
            <>
              <FileShelfBar
                items={shelfItems}
                latestUndo={latestUndo}
                onRemoveItem={(uri) =>
                  setShelfItems((prev) => prev.filter((it) => it.uri !== uri))
                }
                onClear={() => setShelfItems([])}
                onCopyHere={() => {
                  setTransferModal({
                    mode: "copy",
                    sources: shelfItems.map((s) => s.uri),
                    destDir: activeUri,
                    targetName: "",
                    origName: "",
                    verify: false,
                    conflict: "overwrite_newer",
                    error: null,
                  });
                }}
                onMoveHere={() => {
                  setTransferModal({
                    mode: "move",
                    sources: shelfItems.map((s) => s.uri),
                    destDir: activeUri,
                    targetName: "",
                    origName: "",
                    verify: false,
                    conflict: "overwrite_newer",
                    error: null,
                  });
                }}
                onTrashAll={() => {
                  setDeleteModal({
                    uris: shelfItems.map((s) => s.uri),
                    busy: false,
                    permanent: false,
                    error: null,
                  });
                  setShelfItems([]);
                }}
                onUndo={() => void handleRunVfsUndo()}
              />
              {/* Dual / Triple / Focus Commander Workspace */}
              <main
                className="commander-main"
                onTouchStart={(e) => {
                  if (!isMobile || e.touches.length !== 1) return;
                  touchStartRef.current = {
                    x: e.touches[0].clientX,
                    y: e.touches[0].clientY,
                  };
                }}
                onTouchEnd={(e) => {
                  if (!isMobile || !touchStartRef.current || e.changedTouches.length !== 1) {
                    touchStartRef.current = null;
                    return;
                  }
                  const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
                  const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
                  touchStartRef.current = null;
                  if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                    setActiveSide(dx < 0 ? "right" : "left");
                  }
                }}
              >
                {(isMobile
                  ? activeSide === "left"
                  : layoutMode !== "focus" || activeSide === "left") && (
                  <FilePane
                    side="left"
                    active={activeSide === "left"}
                    isMobile={isMobile}
                    oppositeTitle={tabTitleFromUri(rightUri, volumes)}
                    onToggleSide={() => setActiveSide("right")}
                    onActivate={() => setActiveSide("left")}
                    volumes={volumes}
                    catalogVolumes={catalogVolumes}
                    meshDevices={meshDevices}
                    refreshingMeshDevices={meshRefreshing}
                    onRefreshMeshDevices={() => void refreshLiveMeshMachines(true)}
                    onOpenRolePass={() => setActiveApp("rolepass")}
                    onOpenMonitorPass={() => setActiveApp("monitorpass")}
                    tabs={left.tabs}
                    activeTabId={left.activeTabId}
                    currentUri={leftUri}
                    parentUri={left.parentUri}
                    entries={left.entries}
                    loading={left.loading}
                    error={left.error}
                    cursorIndex={left.cursor}
                    selectedUris={left.selected}
                    dirSizes={dirSizes}
                    onNavigate={(u) => navigateWithSync("left", u)}
                    onOpenFile={(entry) => handleOpenViewer("view", entry)}
                    onRefresh={() => {
                      setDirSizes((prev) => {
                        const next = { ...prev };
                        for (const ent of left.entries) delete next[ent.uri];
                        return next;
                      });
                      void refreshVolumes(false);
                      void loadDir("left", leftUri, undefined, false);
                    }}
                    onRefreshVolumes={() => void refreshVolumes(true)}
                    refreshingVolumes={refreshingVolumes}
                    canBack={left.historyIdx > 0}
                    canForward={left.historyIdx < left.history.length - 1}
                    onBack={() => goBack("left")}
                    onForward={() => goForward("left")}
                    hotlist={hotlist}
                    isStarred={hotlist.some((h) => h.uri === leftUri)}
                    onToggleStar={() => toggleHotlistUri(leftUri)}
                    onContextMenuEntry={(ev, entry) =>
                      setContextMenu({ x: ev.clientX, y: ev.clientY, side: "left", entry })
                    }
                    externalDropActive={externalDropSide === "left"}
                    internalDragSourceSide={internalDragSide}
                    onInternalDragSideChange={setInternalDragSide}
                    onDropExternalUris={(sources, destDir) =>
                      void handleDirectDropCopy("left", sources, destDir)
                    }
                    onDropFromOtherPane={(sources, destDir) =>
                      void handleDirectDropCopy("left", sources, destDir)
                    }
                    viewMode={viewMode}
                    onChangeViewMode={setViewMode}
                    onCopyTabToOther={(tab) => copyTabToOther("left", tab)}
                    {...leftHandlers}
                  />
                )}

                {(isMobile
                  ? activeSide === "right"
                  : layoutMode !== "focus" || activeSide === "right") && (
                  <FilePane
                    side="right"
                    active={activeSide === "right"}
                    isMobile={isMobile}
                    oppositeTitle={tabTitleFromUri(leftUri, volumes)}
                    onToggleSide={() => setActiveSide("left")}
                    onActivate={() => setActiveSide("right")}
                    volumes={volumes}
                    catalogVolumes={catalogVolumes}
                    meshDevices={meshDevices}
                    refreshingMeshDevices={meshRefreshing}
                    onRefreshMeshDevices={() => void refreshLiveMeshMachines(true)}
                    onOpenRolePass={() => setActiveApp("rolepass")}
                    onOpenMonitorPass={() => setActiveApp("monitorpass")}
                    tabs={right.tabs}
                    activeTabId={right.activeTabId}
                    currentUri={rightUri}
                    parentUri={right.parentUri}
                    entries={right.entries}
                    loading={right.loading}
                    error={right.error}
                    cursorIndex={right.cursor}
                    selectedUris={right.selected}
                    dirSizes={dirSizes}
                    onNavigate={(u) => navigateWithSync("right", u)}
                    onOpenFile={(entry) => handleOpenViewer("view", entry)}
                    onRefresh={() => {
                      setDirSizes((prev) => {
                        const next = { ...prev };
                        for (const ent of right.entries) delete next[ent.uri];
                        return next;
                      });
                      void refreshVolumes(false);
                      void loadDir("right", rightUri, undefined, false);
                    }}
                    onRefreshVolumes={() => void refreshVolumes(true)}
                    refreshingVolumes={refreshingVolumes}
                    canBack={right.historyIdx > 0}
                    canForward={right.historyIdx < right.history.length - 1}
                    onBack={() => goBack("right")}
                    onForward={() => goForward("right")}
                    hotlist={hotlist}
                    isStarred={hotlist.some((h) => h.uri === rightUri)}
                    onToggleStar={() => toggleHotlistUri(rightUri)}
                    onContextMenuEntry={(ev, entry) =>
                      setContextMenu({ x: ev.clientX, y: ev.clientY, side: "right", entry })
                    }
                    externalDropActive={externalDropSide === "right"}
                    internalDragSourceSide={internalDragSide}
                    onInternalDragSideChange={setInternalDragSide}
                    onDropExternalUris={(sources, destDir) =>
                      void handleDirectDropCopy("right", sources, destDir)
                    }
                    onDropFromOtherPane={(sources, destDir) =>
                      void handleDirectDropCopy("right", sources, destDir)
                    }
                    viewMode={viewMode}
                    onChangeViewMode={setViewMode}
                    onCopyTabToOther={(tab) => copyTabToOther("right", tab)}
                    {...rightHandlers}
                  />
                )}

                {!isMobile && (layoutMode === "triple" || layoutMode === "focus") && (
                  <InspectorPane
                    entry={activeEntry}
                    onView={(entry) => handleOpenViewer("view", entry)}
                    onEdit={(entry) => handleOpenViewer("edit", entry)}
                    onMultiRename={(entry) => handleOpenMultiRename(entry)}
                  />
                )}
              </main>

              {/* SafeCopy Verified Transfer Bar */}
              <TransferBar
                jobs={jobs}
                volumes={volumes}
                onPause={(id) => api.pauseTransfer(id)}
                onResume={(id) => api.resumeTransfer(id)}
                onCancel={(id) => api.cancelTransfer(id)}
                onRestart={(id) => {
                  void api
                    .restartTransfer(id)
                    .then((upd) => {
                      setJobs((prev) => {
                        const idx = prev.findIndex((j) => j.id === upd.id);
                        if (idx >= 0) {
                          const next = [...prev];
                          next[idx] = upd;
                          return next;
                        }
                        return [upd, ...prev];
                      });
                      showToast(
                        tr("Másolás teljes újraindítása elindítva (naplózva).", "Transfer restarted from 0% (logged).")
                      );
                    })
                    .catch((err) => showToast(String(err)));
                }}
                onDelete={(id) => {
                  void api
                    .deleteTransfer(id)
                    .then(() => {
                      setJobs((prev) => prev.filter((j) => j.id !== id));
                      showToast(
                        tr("Feladat törölve a sávról — minden előzmény megmaradt az Audit Naplóban.", "Transfer removed — permanent entry written to Audit Log.")
                      );
                    })
                    .catch((err) => showToast(String(err)));
                }}
                onRetryFailed={(id) => api.retryFailed(id)}
                onOpenCopyPass={() => {
                  setCopyPassCtx((prev) =>
                    prev
                      ? { ...prev, tab: "queue" }
                      : { mode: "copy", tab: "queue", sources: [], destDir: rightUri || oppositeUri }
                  );
                  setActiveApp("copypass");
                }}
                onOpenHistory={() => {
                  setCopyPassCtx((prev) =>
                    prev
                      ? { ...prev, tab: "history" }
                      : { mode: "copy", tab: "history", sources: [], destDir: rightUri || oppositeUri }
                  );
                  setActiveApp("copypass");
                }}
                onJobUpdated={(upd) =>
                  setJobs((prev) => {
                    const idx = prev.findIndex((j) => j.id === upd.id);
                    if (idx >= 0) {
                      const next = [...prev];
                      next[idx] = upd;
                      return next;
                    }
                    return [upd, ...prev];
                  })
                }
              />

              {/* Bottom Action / F-Key Bar */}
              {isMobile ? (
                activePane.selected.size === 0 && !mobileSelectMode ? (
                  <div className="mobile-action-bar is-idle">
                    <button onClick={() => setMobileNewMenuOpen(true)}>
                      <FilePlus2 size={15} />
                      <span>{tr("Új +", "New +")}</span>
                    </button>
                    <button onClick={() => setMobileSelectMode(true)}>
                      <CheckSquare size={15} />
                      <span>{tr("Kijelöl", "Select")}</span>
                    </button>
                  </div>
                ) : (
                  <div className="mobile-action-bar">
                    <button
                      onClick={() => handleOpenTransfer("copy")}
                      title={`${t("fkey.copy")} → ${tabTitleFromUri(oppositeUri, volumes)}`}
                    >
                      <Copy size={16} />
                      <span>
                        {t("fkey.copy")}
                        {activePane.selected.size > 0 ? ` (${activePane.selected.size})` : ""}
                      </span>
                    </button>
                    <button
                      onClick={() => handleOpenTransfer("move")}
                      title={`${t("fkey.move")} → ${tabTitleFromUri(oppositeUri, volumes)}`}
                    >
                      <MoveRight size={16} />
                      <span>{tr("Áthelyez", "Move")}</span>
                    </button>
                    <button onClick={() => setMobileNewMenuOpen(true)}>
                      <FilePlus2 size={16} />
                      <span>{tr("Új +", "New +")}</span>
                    </button>
                    <button onClick={() => handleOpenViewer("view")}>
                      <Eye size={16} />
                      <span>{t("fkey.view")}</span>
                    </button>
                    <button onClick={() => handleOpenDelete(false)}>
                      <Trash2 size={16} />
                      <span>{t("fkey.delete")}</span>
                    </button>
                    <button
                      onClick={() => {
                        if (activePane.selected.size > 0) {
                          toggleSelectAllActive();
                        } else {
                          setMobileSelectMode(false);
                        }
                      }}
                    >
                      <CheckSquare size={16} />
                      <span>
                        {activePane.selected.size > 0
                          ? tr("Mind", "All")
                          : tr("Kész", "Done")}
                      </span>
                    </button>
                  </div>
                )
              ) : (
                <footer className="fkey-bar fkey-bar-10">
                  <button onClick={() => handleOpenNewFile("md")}>
                    <kbd>F1</kbd> {t("fkey.new_md")}
                  </button>
                  <button onClick={() => handleOpenNewFile("custom")}>
                    <kbd>F2</kbd> {t("fkey.new_file")}
                  </button>
                  <button onClick={() => handleOpenViewer("view")}>
                    <kbd>F3</kbd> {t("fkey.view")}
                  </button>
                  <button onClick={() => handleOpenViewer("edit")}>
                    <kbd>F4</kbd> {t("fkey.edit")}
                  </button>
                  <button onClick={() => handleOpenTransfer("copy")}>
                    <kbd>F5</kbd> {t("fkey.copy")}
                  </button>
                  <button onClick={() => handleOpenTransfer("move")}>
                    <kbd>F6</kbd> {t("fkey.move")}
                  </button>
                  <button onClick={handleOpenMkdir}>
                    <kbd>F7</kbd> {t("fkey.mkdir")}
                  </button>
                  <button onClick={() => handleOpenDelete(false)}>
                    <kbd>F8</kbd> {t("fkey.delete")}
                  </button>
                  <button onClick={() => handleOpenArchiveModal("pack")}>
                    <kbd>Alt+F5</kbd> {t("fkey.zip")}
                  </button>
                  <button onClick={() => handleOpenArchiveModal("unpack")}>
                    <kbd>Alt+F9</kbd> {t("fkey.unzip")}
                  </button>
                </footer>
              )}
            </>
          )}

          {activeApp !== "filepass" && (
            <ErrorBoundary
              key={activeApp}
              scope="module"
              moduleName={activeApp}
              onReturnHome={() => setActiveApp("dashboard")}
            >
              <Suspense
                fallback={<ModuleSkeleton variant={skeletonVariantForApp(activeApp)} />}
              >
              {activeApp === "dashboard" && (
                <DashboardView
                  isMobile={isMobile}
                  activeWorkspace={activeWorkspace}
                  workspaces={workspaces}
                  authStatus={authStatus}
                  syncSummary={syncSummary}
                  volumes={volumes}
                  updateStatus={updateStatus}
                  quickUpdateBusy={quickUpdateBusy}
                  quickUpdatePercent={quickUpdatePercent}
                  onQuickRestartUpdate={handleQuickRestartUpdate}
                  onSelectApp={(app) => setActiveApp(app)}
                  onOpenProject={(pid, tid) => {
                    setTargetProjectId(pid ?? null);
                    setTargetTaskId(tid ?? null);
                    setActiveApp("projectpass");
                  }}
                  onOpenSettings={setSettingsTab}
                  onOpenSignPassEnvelope={(eid) => {
                    setPendingSignPassEnvelopeId(eid);
                    setActiveApp("signpass");
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "sync" && (
                <SyncView
                  onOpenInCommander={(uri) => {
                    loadDir(activeSide, uri);
                    setActiveApp("filepass");
                  }}
                  onOpenDrivePass={(deviceKey) => {
                    setFocusDriveDeviceKey(deviceKey ?? null);
                    setActiveApp("drives");
                  }}
                  isPopout={Boolean(popoutApp)}
                />
              )}

              {activeApp === "vault" && (
                <VaultView
                  activeLocalUri={
                    activeUri.startsWith("local://")
                      ? activeUri
                      : leftUri.startsWith("local://")
                        ? leftUri
                        : rightUri.startsWith("local://")
                          ? rightUri
                          : "local:///"
                  }
                  initialTab={vaultTab}
                  onOpenCatalogUri={(uri) => {
                    loadDir(activeSide, uri);
                    setActiveApp("filepass");
                  }}
                  onAuthChanged={(st) => setAuthStatus(st)}
                  onVolumesChanged={() => {
                    refreshCatalogVolumes();
                    loadDir("left", leftUri);
                    loadDir("right", rightUri);
                  }}
                />
              )}

              {activeApp === "drives" && (
                <DrivesView
                  isMobile={isMobile}
                  focusDeviceKey={focusDriveDeviceKey}
                  focusMountPath={focusDriveMountPath}
                  onOpenMonitorPass={(deviceKey) => {
                    setFocusMonitorDeviceKey(deviceKey || null);
                    setActiveApp("monitorpass");
                  }}
                  onOpenLocalPath={(mp) => {
                    loadDir(activeSide, `local://${mp.replace(/\\/g, "/")}`);
                    setActiveApp("filepass");
                  }}
                  onOpenCopyPassWithPath={(mp, destPath) => {
                    setCopyPassCtx({
                      mode: "copy",
                      sources: [`local://${mp.replace(/\\/g, "/")}`],
                      destDir: destPath ? `local://${destPath.replace(/\\/g, "/")}` : oppositeUri,
                    });
                    setActiveApp("copypass");
                  }}
                />
              )}

              {activeApp === "editpass" && (
                <EditPassView
                  tabs={editTabs}
                  activeTabId={activeEditTabId}
                  volumes={volumes}
                  activeLocalUri={activeUri.startsWith("local://") ? activeUri : undefined}
                  onSelectTab={setActiveEditTabId}
                  onUpdateTab={(id, patch) =>
                    setEditTabs((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)))
                  }
                  onCloseTab={(id) => {
                    setEditTabs((prev) => {
                      const next = prev.filter((x) => x.id !== id);
                      if (activeEditTabId === id) {
                        setActiveEditTabId(next[0]?.id || "");
                      }
                      return next;
                    });
                  }}
                  onOpenFile={(uri, name) => void openUriInEditPass(uri, name)}
                  onOpenBlankNote={(dirUri) => {
                    const baseDir =
                      dirUri && dirUri.startsWith("local://")
                        ? dirUri
                        : activeUri.startsWith("local://")
                          ? activeUri
                          : "local:///";
                    const sep = baseDir.endsWith("/") ? "" : "/";
                    const notePrefix = tr("jegyzet", "note");
                    const newUri = `${baseDir}${sep}${notePrefix}-${Date.now()}.md`;
                    void openUriInEditPass(
                      newUri,
                      `${notePrefix}-${new Date().toISOString().slice(11, 16).replace(":", "")}.md`
                    );
                  }}
                  onSaveTab={async (id) => {
                    const target = editTabs.find((x) => x.id === id);
                    if (!target) return;
                    try {
                      await api.writeText(target.uri, target.content);
                      try {
                        window.localStorage.removeItem(`editpass-draft:${target.uri}`);
                      } catch {
                        // ignore
                      }
                      setEditTabs((prev) =>
                        prev.map((x) =>
                          x.id === id
                            ? { ...x, savedContent: target.content, dirty: false }
                            : x
                        )
                      );
                      showToast(trf("Mentve: {0}", "Saved: {0}", [target.name]));
                    } catch (e) {
                      showToast(String(e));
                    }
                  }}
                  onSaveTabAs={async (id, newUri, newName, openAsCopy) => {
                    const target = editTabs.find((x) => x.id === id);
                    if (!target) return;
                    if (openAsCopy) {
                      const existingTarget = editTabs.find((x) => x.uri === newUri);
                      if (existingTarget) {
                        setEditTabs((prev) =>
                          prev.map((x) =>
                            x.id === existingTarget.id
                              ? { ...x, content: target.content, savedContent: target.content, dirty: false }
                              : x
                          )
                        );
                        setActiveEditTabId(existingTarget.id);
                      } else {
                        const copyId = `ed_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                        setEditTabs((prev) => [
                          ...prev,
                          {
                            id: copyId,
                            uri: newUri,
                            name: newName,
                            content: target.content,
                            savedContent: target.content,
                            dirty: false,
                          },
                        ]);
                        setActiveEditTabId(copyId);
                      }
                    } else {
                      try {
                        window.localStorage.removeItem(`editpass-draft:${target.uri}`);
                      } catch {
                        // ignore
                      }
                      setEditTabs((prev) =>
                        prev.map((x) =>
                          x.id === id
                            ? {
                                ...x,
                                uri: newUri,
                                name: newName,
                                savedContent: x.content,
                                dirty: false,
                              }
                            : x
                        )
                      );
                    }
                    const destParent = newUri.replace(/\/[^/]*$/, "") || "local:///";
                    if (leftUri === destParent) void loadDir("left", leftUri, undefined, false);
                    if (rightUri === destParent) void loadDir("right", rightUri, undefined, false);
                  }}
                  onSaveAllTabs={async () => {
                    const dirtyTabs = editTabs.filter((x) => x.dirty);
                    if (dirtyTabs.length === 0) return;
                    let savedCount = 0;
                    for (const tItem of dirtyTabs) {
                      try {
                        await api.writeText(tItem.uri, tItem.content);
                        try {
                          window.localStorage.removeItem(`editpass-draft:${tItem.uri}`);
                        } catch {
                          // ignore
                        }
                        savedCount++;
                      } catch (e) {
                        showToast(String(e));
                      }
                    }
                    if (savedCount > 0) {
                      setEditTabs((prev) =>
                        prev.map((x) =>
                          x.dirty ? { ...x, savedContent: x.content, dirty: false } : x
                        )
                      );
                      showToast(
                        trf("{0} dokumentum elmentve.", "Saved {0} documents.", [savedCount])
                      );
                    }
                  }}
                  onSendToProject={(tabItem) => {
                    setPendingProjectAtt({
                      name: tabItem.name,
                      uri: tabItem.uri,
                      contentPreview: tabItem.content,
                    });
                    setActiveApp("projectpass");
                  }}
                  onSendToShare={(tabItem) => {
                    setPendingShareUri(tabItem.uri);
                    setHubTab("sharepass");
                    setActiveApp("hub");
                  }}
                  onOpenInFilePass={openUriInFilePass}
                  editorPrefs={editorPrefs}
                  onUpdateEditorPrefs={setEditorPrefs}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "projectpass" && (
                <ProjectPassView
                  isMobile={isMobile}
                  pendingAttachment={pendingProjectAtt}
                  onClearPendingAttachment={() => setPendingProjectAtt(null)}
                  initialProjectId={targetProjectId}
                  initialTaskId={targetTaskId}
                  onConsumeInitialTask={() => setTargetTaskId(null)}
                  activeLocalUri={activeUri.startsWith("local://") ? activeUri : undefined}
                  onOpenUriInFilePass={openUriInFilePass}
                  onOpenUriInEditPass={(uri, name) => void openUriInEditPass(uri, name)}
                  onOpenTalkPass={() => setActiveApp("talkpass")}
                  onOpenBrainPass={() => setActiveApp("brainpass")}
                  onOpenSignPassEnvelope={(eid) => {
                    setPendingSignPassEnvelopeId(eid);
                    setActiveApp("signpass");
                  }}
                  onSyncProjectsNow={handleSyncProjectsNow}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "talkpass" && (
                <TalkPassView
                  isMobile={isMobile}
                  initialChannelId={focusTalkChannelId}
                  onConsumeInitialChannel={() => setFocusTalkChannelId(null)}
                  onActiveChannelChange={(cid) => {
                    activeTalkChannelRef.current = cid;
                  }}
                  currentUserLabel={
                    authStatus?.user?.name ||
                    authStatus?.user?.email ||
                    tr("Felhasználó", "User")
                  }
                  activeLocalUri={activeUri.startsWith("local://") ? activeUri : undefined}
                  onOpenProjectPass={(pid) => {
                    setTargetProjectId(pid || null);
                    setActiveApp("projectpass");
                  }}
                  onOpenContactsPass={() => setActiveApp("contactspass")}
                  onOpenLivePass={() => setActiveApp("livepass")}
                  onOpenUriInFilePass={openUriInFilePass}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "remotepass" && (
                <RemotePassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                  currentUserLabel={
                    authStatus?.user?.name ||
                    authStatus?.user?.email ||
                    tr("Operátor", "Operator")
                  }
                />
              )}

              {activeApp === "agentpass" && (
                <AgentPassView
                  onOpenProjectPass={(pid) => {
                    if (pid) setTargetProjectId(pid);
                    setActiveApp("projectpass");
                  }}
                  onOpenTalkPass={() => setActiveApp("talkpass")}
                  onOpenUriInFilePass={openUriInFilePass}
                  onOpenUriInEditPass={(uri, name) => void openUriInEditPass(uri, name)}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "notespass" && (
                <NotesPassView
                  standaloneNoteId={popoutNoteId || undefined}
                  authStatus={authStatus}
                  profileConfig={liveProfileConfig}
                  onSyncNotesNow={handleSyncNotesNow}
                  onEnableNotesCloudSync={handleEnableNotesCloudSync}
                  onOpenSyncSettings={() => setSettingsTab("profile")}
                  onOpenAuth={() => {
                    setVaultTab("skillpass");
                    setActiveApp("vault");
                  }}
                  onOpenProjectPass={(pid) => {
                    if (pid) setTargetProjectId(pid);
                    setActiveApp("projectpass");
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "copypass" && (
                <CopyPassView
                  presentation={popoutApp === "copypass" ? "popout" : "app"}
                  initialMode={copyPassCtx?.mode ?? "copy"}
                  initialTab={copyPassCtx?.tab}
                  initialSources={
                    copyPassCtx?.sources ??
                    (selectedOrCursorUris().length > 0 ? selectedOrCursorUris() : [])
                  }
                  initialDestDir={copyPassCtx?.destDir || rightUri || oppositeUri}
                  initialVerify={defaultVerify}
                  initialConflict={defaultConflict}
                  volumes={volumes}
                  jobs={jobs}
                  authAuthenticated={Boolean(authStatus?.authenticated)}
                  cloudSyncEnabled={Boolean(liveProfileConfig.sync_mask.cloud_sync_enabled)}
                  onJobCreated={(job) => setJobs((prev) => [job, ...prev])}
                  onJobUpdated={(upd) =>
                    setJobs((prev) => {
                      const idx = prev.findIndex((j) => j.id === upd.id);
                      if (idx >= 0) {
                        const next = [...prev];
                        next[idx] = upd;
                        return next;
                      }
                      return [upd, ...prev];
                    })
                  }
                  onPauseJob={(id) => api.pauseTransfer(id)}
                  onResumeJob={(id) => api.resumeTransfer(id)}
                  onCancelJob={(id) => api.cancelTransfer(id)}
                  onRestartJob={(id) => {
                    void api.restartTransfer(id).then((upd) => {
                      setJobs((prev) => prev.map((j) => (j.id === upd.id ? upd : j)));
                      showToast(tr("Másolás újraindítva (naplózva).", "Restarted (logged)."));
                    });
                  }}
                  onDeleteJob={(id) => {
                    void api.deleteTransfer(id).then(() => {
                      setJobs((prev) => prev.filter((j) => j.id !== id));
                      showToast(
                        tr("Eltávolítva a sorból (naplózva az Előzményekben).", "Deleted (recorded in History).")
                      );
                    });
                  }}
                  onRetryFailedJob={(id) => api.retryFailed(id)}
                  onDockToBottom={() => {
                    if (popoutApp !== "copypass") {
                      setActiveApp("filepass");
                    }
                  }}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "screenpass" && (
                <ScreenPassView
                  isMobile={isMobile}
                  quickAction={screenQuickAction}
                  onOpenProjectPass={(pid) => {
                    if (pid) setTargetProjectId(pid);
                    setActiveApp("projectpass");
                  }}
                  onOpenNotesPass={() => setActiveApp("notespass")}
                  onOpenClipPass={() => setActiveApp("clippass")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "signpass" && (
                <SignPassView
                  authStatus={authStatus}
                  onNotify={showToast}
                  initialEnvelopeId={pendingSignPassEnvelopeId}
                  initialSourceUri={pendingSignPassFileUri}
                  onConsumeInitialContext={() => {
                    setPendingSignPassEnvelopeId(null);
                    setPendingSignPassFileUri(null);
                  }}
                  onOpenUriInFilePass={(uri) => openUriInFilePass(uri)}
                  onOpenProjectTask={(pid) => {
                    if (pid) setTargetProjectId(pid);
                    setActiveApp("projectpass");
                  }}
                  onOpenContactsPass={() => setActiveApp("contactspass")}
                  onOpenRolePass={() => setActiveApp("rolepass")}
                  onOpenExternalUrl={(url) => openExternalBrowserUrl(url)}
                />
              )}

              {activeApp === "clippass" && (
                <ClipPassView
                  activeWorkspace={activeWorkspace}
                  pinnedWidgets={pinnedWidgets}
                  installedApps={installedApps}
                  onLaunchApp={(app) => setActiveApp(app)}
                  onCreateNoteFromClip={async (clip: ClipboardItemDto) => {
                    await api.createNote({
                      title: clip.title || tr("ClipPass jegyzet", "ClipPass Note"),
                      body: clip.content,
                      labels: clip.tags,
                      sync_scope: clip.sync_scope,
                      share_scope: clip.share_scope,
                      attachments: clip.image_data
                        ? [
                            {
                              id: `att-${Date.now()}`,
                              kind: "image",
                              name: `${clip.title || "screenshot"}.png`,
                              uri: clip.image_data,
                            },
                          ]
                        : [],
                    });
                    showToast(
                      tr(
                        "ClipPass elem hozzáadva a NotesPass jegyzetekhez!",
                        "ClipPass item added to NotesPass notes!"
                      )
                    );
                    setActiveApp("notespass");
                  }}
                  onCreateTaskFromClip={async (clip: ClipboardItemDto) => {
                    setPendingProjectAtt({
                      name: clip.title || tr("ClipPass feladat", "ClipPass Task"),
                      uri: clip.image_data || "clippass://snippet",
                      contentPreview: clip.content,
                    });
                    setActiveApp("projectpass");
                    showToast(
                      tr("Átadva a ProjectPass-nak feladatként!", "Sent to ProjectPass as a task!")
                    );
                  }}
                  onSendToAgent={() => {
                    setActiveApp("agentpass");
                    showToast(
                      tr(
                        "Prompt megnyitva az AgentPass nézetben!",
                        "Prompt opened in AgentPass view!"
                      )
                    );
                  }}
                  onOpenStore={() => setStoreOpen(true)}
                />
              )}

              {activeApp === "autopass" && (
                <AutoPassView isMobile={isMobile} onShowToast={showToast} />
              )}

              {activeApp === "cloudpass" && (
                <CloudPassView
                  onOpenUriInFilePass={openUriInFilePass}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "contactspass" && (
                <ContactsPassView
                  isMobile={isMobile}
                  focusTarget={focusContactTarget}
                  onOpenTalkPass={() => setActiveApp("talkpass")}
                  onOpenAgentPass={() => setActiveApp("agentpass")}
                  onOpenRolePass={() => setActiveApp("rolepass")}
                  onOpenOrganigramPass={() => setActiveApp("organigrampass")}
                  onOpenMonitorPass={(devKey) => {
                    setFocusMonitorDeviceKey(devKey || null);
                    setActiveApp("monitorpass");
                  }}
                  onOpenAnonimPass={() => setActiveApp("anonimpass")}
                  onOpenBrainPass={() => setActiveApp("brainpass")}
                  onOpenConnectPass={() => setActiveApp("connectpass")}
                  onOpenProjectPass={() => setActiveApp("projectpass")}
                  onOpenNotesPass={() => setActiveApp("notespass")}
                  onOpenAutoPass={() => setActiveApp("autopass")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "organigrampass" && (
                <OrganigramPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                  onOpenContactsPass={(target) => {
                    setFocusContactTarget(target ?? null);
                    setActiveApp("contactspass");
                  }}
                  onOpenRolePass={() => setActiveApp("rolepass")}
                  onOpenMonitorPass={(devKey) => {
                    setFocusMonitorDeviceKey(devKey || null);
                    setActiveApp("monitorpass");
                  }}
                />
              )}

              {activeApp === "queuepass" && (
                <QueuePassView
                  isMobile={isMobile}
                  activeLocalUri={leftUri}
                  onShowToast={showToast}
                  onOpenBrainPass={() => setActiveApp("brainpass")}
                  onOpenAnonimPass={() => setActiveApp("anonimpass")}
                />
              )}

              {activeApp === "modelpass" && (
                <ModelPassView onShowToast={showToast} />
              )}

              {activeApp === "monitorpass" && (
                <MonitorPassView
                  isMobile={isMobile}
                  focusDeviceKey={focusMonitorDeviceKey}
                  onShowToast={showToast}
                  onOpenSync={() => setActiveApp("sync")}
                  onOpenStore={() => setStoreOpen(true)}
                  onOpenConnectPass={() => setActiveApp("connectpass")}
                  onOpenAutoPass={() => setActiveApp("autopass")}
                  onOpenDrivePass={(deviceKey, mountPath) => {
                    setFocusDriveDeviceKey(deviceKey || null);
                    setFocusDriveMountPath(mountPath ?? null);
                    setActiveApp("drives");
                  }}
                  onOpenRemotePass={() => {
                    setActiveApp("remotepass");
                  }}
                />
              )}

              {activeApp === "rolepass" && (
                <RolePassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                  onCreateRoleWorkspace={async (name, mods, wids) => {
                    const LEGACY_MAP: Record<string, SpaceAppId> = {
                      files: "filepass",
                      notes: "notespass",
                      project: "projectpass",
                      talk: "talkpass",
                      drive: "drives",
                      monitor: "monitorpass",
                      agents: "agentpass",
                      models: "modelpass",
                    };
                    const canonicalMods = Array.from(
                      new Set(
                        mods
                          .map((m) => (LEGACY_MAP[m] || m) as SpaceAppId)
                          .filter(Boolean)
                      )
                    );
                    if (canonicalMods.length === 0) {
                      canonicalMods.push("filepass");
                    }
                    const id = `ws-role-${Date.now().toString(36)}`;
                    const saved = await api.upsertWorkspace(id, {
                      name,
                      description: tr("Szerepkör alapján fókuszált munkatér", "Role-focused workspace"),
                      left_uri: leftUri,
                      right_uri: rightUri,
                      show_hidden: showHidden,
                      theme,
                      language: lang,
                      verify_after_copy: defaultVerify,
                      conflict_policy: defaultConflict,
                      installed_apps: canonicalMods,
                      pinned_widgets: wids,
                    });
                    setWorkspaces((prev) => [...prev, saved]);
                    setFavoritesByWorkspace((prev) => {
                      const nextMap = { ...prev, [saved.id]: canonicalMods };
                      try {
                        window.localStorage.setItem(
                          "skillpass_ws_favorite_apps_v1",
                          JSON.stringify(nextMap)
                        );
                      } catch {
                        // ignore quota
                      }
                      return nextMap;
                    });
                    await applyWorkspace(saved, leftUri, rightUri);
                    showToast(trf("Fókuszált munkatér aktiválva: {0}", "Activated workspace: {0}", [name]));
                  }}
                />
              )}

              {activeApp === "connectpass" && (
                <ConnectPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                  onOpenRolePass={() => setActiveApp("rolepass")}
                  onOpenAutoPass={() => setActiveApp("autopass")}
                />
              )}

              {activeApp === "brainpass" && (
                <BrainPassView
                  isMobile={isMobile}
                  defaultFolderPath={leftUri}
                  onShowToast={showToast}
                  onOpenSourceUri={(uri) => {
                    loadDir("left", uri);
                    setActiveApp("filepass");
                  }}
                  onSendToQueuePass={() => setActiveApp("queuepass")}
                  onCreateProjectTask={(doc) => {
                    setPendingProjectAtt({
                      name: doc.title,
                      uri: doc.source_uri,
                      isDir: false,
                      contentPreview: doc.markdown_anonymized.slice(0, 1200),
                    });
                    setActiveApp("projectpass");
                  }}
                />
              )}

              {activeApp === "cleanpass" && (
                <CleanPassView
                  isMobile={isMobile}
                  onOpenInFilePass={(uri) => {
                    setActiveApp("filepass");
                    void loadDir(activeSide, uri);
                  }}
                  onOpenUpdates={() => setSettingsTab("updates")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "recordpass" && (
                <RecordPassView
                  isMobile={isMobile}
                  onOpenNotesPass={() => setActiveApp("notespass")}
                  onOpenProjectPass={() => setActiveApp("projectpass")}
                  onOpenTalkPass={() => setActiveApp("talkpass")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "livepass" && (
                <LivePassView
                  isMobile={isMobile}
                  onOpenTalkPass={() => setActiveApp("talkpass")}
                  onOpenNotesPass={() => setActiveApp("notespass")}
                  onOpenProjectPass={() => setActiveApp("projectpass")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "govpass" && (
                <GovPassView
                  isMobile={isMobile}
                  onOpenLegalPass={() => setActiveApp("legalpass")}
                  onOpenIsoPass={() => setActiveApp("isopass")}
                  onOpenNisPass={() => setActiveApp("nispass")}
                  onOpenPrivacyPass={() => setActiveApp("privacypass")}
                  onOpenControlTower={() => setActiveApp("monitorpass")}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "legalpass" && (
                <LegalPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "isopass" && (
                <ISOPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "nispass" && (
                <NISPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "privacypass" && (
                <PrivacyPassView
                  isMobile={isMobile}
                  onShowToast={showToast}
                />
              )}

              {activeApp === "anonimpass" && (
                <AnonimPassView
                  isMobile={isMobile}
                  defaultPath={leftUri}
                  initialTargetPath={pendingAnonimPath}
                  onClearInitialTarget={() => setPendingAnonimPath(null)}
                  onShowToast={showToast}
                  onOpenContactsPass={() => setActiveApp("contactspass")}
                  onOpenBrainPass={() => setActiveApp("brainpass")}
                  onOpenMdPassWithPath={(p) => {
                    if (p) setPendingMdPassPath(p);
                    setActiveApp("mdpass");
                  }}
                />
              )}

              {activeApp === "mdpass" && (
                <MDPassView
                  isMobile={isMobile}
                  defaultPath={leftUri}
                  initialTargetPath={pendingMdPassPath}
                  onClearInitialTarget={() => setPendingMdPassPath(null)}
                  onShowToast={showToast}
                  onOpenAnonimPassWithPath={(p) => {
                    if (p) setPendingAnonimPath(p);
                    setActiveApp("anonimpass");
                  }}
                  onOpenBrainPass={() => setActiveApp("brainpass")}
                />
              )}

              {activeApp === "hub" && (
                <SpaceHubView
                  activeTab={hubTab}
                  onChangeTab={setHubTab}
                  isAuthenticated={Boolean(authStatus?.authenticated)}
                  onStartLogin={() => {
                    setVaultTab("skillpass");
                    setActiveApp("vault");
                  }}
                  pendingShareUri={pendingShareUri}
                  activeLocalUri={activeUri.startsWith("local://") ? activeUri : undefined}
                  onSendArticleToProject={(title, url) => {
                    setPendingProjectAtt({
                      name: title,
                      uri: url,
                      contentPreview: `AIBootcamp cikk: ${url}`,
                    });
                    setActiveApp("projectpass");
                  }}
                  onStartTalkWithContact={() => setActiveApp("talkpass")}
                  onOpenContactsPass={() => setActiveApp("contactspass")}
                  onShowToast={showToast}
                />
              )}
              </Suspense>
            </ErrorBoundary>
          )}
          {(webPassTabs.length > 0 || activeApp === "webpass") && (
            <div
              style={{
                display: activeApp === "webpass" ? "flex" : "none",
                flex: 1,
                minHeight: 0,
                width: "100%",
              }}
            >
              <WebPassView
                capabilities={spaceChromeCapabilities}
                tabs={webPassTabs}
                activeTabId={activeWebPassTabId}
                authContext={{
                  authenticated: Boolean(authStatus?.authenticated),
                  sub: authStatus?.user?.sub || "",
                  email: authStatus?.user?.email || "",
                  theme,
                  lang,
                }}
                overlayBlocked={Boolean(
                  deckOpen ||
                    storeOpen ||
                    wizardOpen ||
                    helpOpen ||
                    aboutOpen ||
                    settingsTab ||
                    paletteOpen ||
                    compareOpen ||
                    renameUris ||
                    quickClipOpen ||
                    mkdirModal ||
                    deleteModal ||
                    archiveModal ||
                    singleRenameModal ||
                    mobileNewMenuOpen
                )}
                onSaveAsWorkspace={(tab) => void handleSaveWebWorkspace(tab)}
                onToast={showToast}
                onSelectTab={(id) => {
                  setActiveWebPassTabId(id);
                  setActiveApp("webpass");
                }}
                onCloseTab={(id) => {
                  setWebPassTabs((prev) => {
                    const next = prev.filter((tb) => tb.id !== id);
                    if (activeWebPassTabId === id) {
                      setActiveWebPassTabId(next[next.length - 1]?.id ?? "");
                      if (next.length === 0 && activeApp === "webpass") {
                        setActiveApp("filepass");
                      }
                    }
                    return next;
                  });
                }}
                onOpenUrl={handleOpenWebUrlInTab}
                onNavigateTab={(tabId, nextUrl) => {
                  const norm = normalizeWebUrlInput(nextUrl);
                  if (!norm) return;
                  setWebPassTabs((prev) =>
                    prev.map((tb) => {
                      if (tb.id !== tabId) return tb;
                      const sliced = tb.history.slice(0, tb.historyIndex + 1);
                      const nextHistory = [...sliced, norm];
                      return {
                        ...tb,
                        url: norm,
                        history: nextHistory,
                        historyIndex: nextHistory.length - 1,
                        status: "probing",
                        blockReason: undefined,
                      };
                    })
                  );
                }}
                onReloadTab={(tabId) => {
                  setWebPassTabs((prev) =>
                    prev.map((tb) =>
                      tb.id === tabId ? { ...tb, status: "loading", blockReason: undefined } : tb
                    )
                  );
                }}
                onGoBackTab={(tabId) => {
                  setWebPassTabs((prev) =>
                    prev.map((tb) => {
                      if (tb.id !== tabId || tb.historyIndex <= 0) return tb;
                      const nextIdx = tb.historyIndex - 1;
                      return {
                        ...tb,
                        historyIndex: nextIdx,
                        url: tb.history[nextIdx],
                        status: "probing",
                        blockReason: undefined,
                      };
                    })
                  );
                }}
                onGoForwardTab={(tabId) => {
                  setWebPassTabs((prev) =>
                    prev.map((tb) => {
                      if (tb.id !== tabId || tb.historyIndex >= tb.history.length - 1) return tb;
                      const nextIdx = tb.historyIndex + 1;
                      return {
                        ...tb,
                        historyIndex: nextIdx,
                        url: tb.history[nextIdx],
                        status: "probing",
                        blockReason: undefined,
                      };
                    })
                  );
                }}
                onUpdateTabStatus={(tabId, patch) => {
                  setWebPassTabs((prev) =>
                    prev.map((tb) => (tb.id === tabId ? { ...tb, ...patch } : tb))
                  );
                }}
                onProbeUrl={(url) => api.probeWebPassUrl(url)}
                onOpenNativeWindow={(url, title) => {
                  openWebPassWindow(url, title);
                }}
                onOpenExternalUrl={(url) => openExternalBrowserUrl(url)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Mobile Bottom Navigation */}
      {isMobile && !popoutApp && (() => {
        const pinnedBottomApps = [
          ...favoriteApps,
          ...DEFAULT_FAV_APPS.filter((id) => !favoriteApps.includes(id)),
        ].slice(0, 4);
        const navMeta: Record<SpaceAppId, { label: string; icon: React.ReactNode }> = {
          dashboard: { label: tr("Áttekintés", "Overview"), icon: <LayoutGrid size={18} /> },
          filepass: { label: t("shell.filepass"), icon: <HardDrive size={18} /> },
          copypass: { label: "CopyPass", icon: <Copy size={18} /> },
          editpass: { label: "EditPass", icon: <Edit3 size={18} /> },
          signpass: { label: "SignPass", icon: <FileSignature size={18} /> },
          projectpass: { label: "ProjectPass", icon: <FolderKanban size={18} /> },
          notespass: { label: "NotesPass", icon: <SuiteStickyNoteIcon size={18} /> },
          screenpass: { label: "ScreenPass", icon: <Camera size={18} /> },
          clippass: { label: "ClipPass", icon: <Clipboard size={18} /> },
          autopass: { label: "AutoPass", icon: <SuiteZapIcon size={18} /> },
          talkpass: { label: t("shell.talkpass"), icon: <MessageSquare size={18} /> },
          livepass: { label: "LivePass", icon: <Video size={18} /> },
          remotepass: { label: "RemotePass", icon: <Monitor size={18} /> },
          agentpass: { label: "AgentPass", icon: <Bot size={18} /> },
          contactspass: { label: tr("Kapcsolatok", "Contacts"), icon: <SuiteUsersIcon size={18} /> },
          organigrampass: { label: tr("Szervezet", "Organigram"), icon: <SuiteNetworkIcon size={18} /> },
          cloudpass: { label: "CloudPass", icon: <SuiteCloudIcon size={18} /> },
          queuepass: { label: "QueuePass", icon: <SuiteNetworkIcon size={18} /> },
          modelpass: { label: "ModelPass", icon: <SuiteBoxIcon size={18} /> },
          monitorpass: { label: "MonitorPass", icon: <Activity size={18} /> },
          rolepass: { label: "RolePass", icon: <ShieldCheck size={18} /> },
          connectpass: { label: "ConnectPass", icon: <Plug size={18} /> },
          brainpass: { label: "BrainPass", icon: <Brain size={18} /> },
          anonimpass: { label: "AnonimPass", icon: <EyeOff size={18} /> },
          mdpass: { label: "MDPass", icon: <FileCode2 size={18} /> },
          cleanpass: { label: "CleanPass", icon: <Sparkles size={18} /> },
          recordpass: { label: "RecordPass", icon: <Mic size={18} /> },
          govpass: { label: "GovPass", icon: <Shield size={18} /> },
          legalpass: { label: "LegalPass", icon: <Scale size={18} /> },
          isopass: { label: "ISOPass", icon: <ClipboardCheck size={18} /> },
          nispass: { label: "NISPass", icon: <ShieldAlert size={18} /> },
          privacypass: { label: "PrivacyPass", icon: <Fingerprint size={18} /> },
          webpass: { label: "WebPass", icon: <Globe size={18} /> },
          drives: { label: "DrivePass", icon: <Disc3 size={18} /> },
          sync: { label: t("shell.sync"), icon: <RefreshCw size={18} /> },
          vault: { label: t("shell.vault"), icon: <Database size={18} /> },
          hub: { label: "Space Hub", icon: <LayoutGrid size={18} /> },
        };
        const isMoreActive =
          mobileMenuOpen || !pinnedBottomApps.includes(activeApp) || Boolean(settingsTab);
        return (
          <nav
            className="mobile-bottom-nav"
            aria-label={tr("Fő navigáció", "Main navigation")}
            style={{ borderTop: `2px solid ${activeWorkspace?.color || "#2563EB"}` }}
          >
            {pinnedBottomApps.map((appId) => {
              const meta = navMeta[appId];
              return (
                <button
                  key={appId}
                  type="button"
                  data-mobile-app={appId}
                  className={activeApp === appId && !settingsTab ? "active" : ""}
                  onClick={() => {
                    setSettingsTab(null);
                    setActiveApp(appId);
                  }}
                >
                  {meta.icon}
                  <span>{meta.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              data-mobile-app="more"
              className={isMoreActive ? "active" : ""}
              onClick={() => setMobileMenuOpen(true)}
            >
              <LayoutGrid size={18} />
              <span>{tr("Több", "More")}</span>
            </button>
          </nav>
        );
      })()}

      {/* Mobile Navigation Drawer */}
      {isMobile && mobileMenuOpen && (
        <div className="mobile-drawer-backdrop" onClick={() => setMobileMenuOpen(false)}>
          <div className="mobile-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-drawer-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <SkillPassLogo size={20} />
                <strong>{t("app.title")}</strong>
              </div>
              <button className="icon-btn" onClick={() => setMobileMenuOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="mobile-drawer-workspaces" data-mobile-workspace-strip>
              <div className="mobile-drawer-lang-label">{tr("Munkaterek", "Workspaces")}</div>
              <div className="mobile-drawer-ws-pills">
                {workspaces.map((ws) => {
                  const activeWs = ws.id === activeWorkspaceId;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      className={`mobile-drawer-ws-pill ${activeWs ? "active" : ""}`}
                      onClick={() => {
                        void applyWorkspace(ws, volumes[0]?.uri || leftUri, volumes[1]?.uri || rightUri);
                        setMobileMenuOpen(false);
                      }}
                    >
                      <span
                        className="mobile-drawer-ws-dot"
                        style={{ background: ws.color || "#2563EB" }}
                      />
                      <span>{ws.name}</span>
                    </button>
                  );
                })}
                {mobileWsInputOpen ? (
                  <form
                    className="mobile-drawer-ws-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = mobileWsName.trim();
                      if (clean) {
                        void handleQuickCreateWorkspace(clean);
                      }
                      setMobileWsName("");
                      setMobileWsInputOpen(false);
                    }}
                  >
                    <input
                      value={mobileWsName}
                      onChange={(e) => setMobileWsName(e.target.value)}
                      placeholder={tr("Munkatér neve...", "Workspace name...")}
                      autoFocus
                    />
                    <button type="submit" className="btn-primary btn-xs">
                      OK
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="mobile-drawer-ws-pill add"
                    onClick={() => setMobileWsInputOpen(true)}
                  >
                    <Plus size={12} />
                    <span>{tr("Új munkatér", "New")}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="mobile-drawer-lang">
              <div className="mobile-drawer-lang-label">{t("settings.lang_label")}</div>
              <LanguageSwitcher
                variant="pills"
                onChange={(code) => {
                  setLang(code);
                  setMobileMenuOpen(false);
                }}
              />
            </div>

            <div className="mobile-drawer-list">
              <button
                data-mobile-app="vault-skillpass"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setVaultTab("skillpass");
                  setActiveApp("vault");
                }}
              >
                <ShieldCheck size={16} />
                <span>
                  {authStatus?.authenticated
                    ? authStatus.user?.name ||
                      authStatus.user?.preferred_username ||
                      authStatus.user?.email ||
                      "SkillPass.ID"
                    : t("auth.topbar_signin")}
                </span>
              </button>
              <button
                data-mobile-app="editpass"
                className={activeApp === "editpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("editpass");
                }}
              >
                <Edit3 size={16} />
                <span>EditPass IDE</span>
              </button>
              <button
                data-mobile-app="projectpass"
                className={activeApp === "projectpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("projectpass");
                }}
              >
                <FolderKanban size={16} />
                <span>ProjectPass</span>
              </button>
              <button
                data-mobile-app="sync"
                className={activeApp === "sync" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("sync");
                }}
              >
                <RefreshCw size={16} />
                <span>
                  {t("shell.sync")}
                  {syncSummary && syncSummary.peers.length > 0
                    ? ` (${syncSummary.peers.filter((p) => p.online).length})`
                    : ""}
                </span>
              </button>
              <button
                data-mobile-app="vault"
                className={activeApp === "vault" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setVaultTab("catalog");
                  setActiveApp("vault");
                }}
              >
                <Database size={16} />
                <span>{t("shell.vault")}</span>
              </button>
              <button
                data-mobile-app="drives"
                className={activeApp === "drives" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("drives");
                }}
              >
                <Disc3 size={16} />
                <span>{tr("DrivePass — Meghajtók", "Drives")}</span>
              </button>
              <button
                data-mobile-app="talkpass"
                className={activeApp === "talkpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("talkpass");
                }}
              >
                <MessageSquare size={16} />
                <span>{t("shell.talkpass")}</span>
              </button>
              <button
                data-mobile-app="remotepass"
                className={activeApp === "remotepass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("remotepass");
                }}
              >
                <Monitor size={16} />
                <span>RemotePass & NodePass</span>
              </button>
              <button
                data-mobile-app="agentpass"
                className={activeApp === "agentpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("agentpass");
                }}
              >
                <Bot size={16} />
                <span>AgentPass & MCP</span>
              </button>
              <button
                data-mobile-app="contactspass"
                className={activeApp === "contactspass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("contactspass");
                }}
              >
                <SuiteUsersIcon size={16} />
                <span>{tr("ContactsPass (Cégek & Agentek)", "ContactsPass (Companies & Agents)")}</span>
              </button>
              <button
                data-mobile-app="organigrampass"
                className={activeApp === "organigrampass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("organigrampass");
                }}
              >
                <SuiteNetworkIcon size={16} />
                <span>OrganigramPass</span>
              </button>
              <button
                data-mobile-app="copypass"
                className={activeApp === "copypass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("copypass");
                }}
              >
                <Copy size={16} />
                <span>CopyPass</span>
              </button>
              <button
                data-mobile-app="notespass"
                className={activeApp === "notespass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("notespass");
                }}
              >
                <SuiteStickyNoteIcon size={16} />
                <span>NotesPass</span>
              </button>
              <button
                data-mobile-app="screenpass"
                className={activeApp === "screenpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("screenpass");
                }}
              >
                <Camera size={16} />
                <span>ScreenPass</span>
              </button>
              <button
                data-mobile-app="clippass"
                className={activeApp === "clippass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("clippass");
                }}
              >
                <Clipboard size={16} />
                <span>ClipPass</span>
              </button>
              <button
                data-mobile-app="autopass"
                className={activeApp === "autopass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("autopass");
                }}
              >
                <SuiteZapIcon size={16} />
                <span>AutoPass</span>
              </button>
              <button
                data-mobile-app="cloudpass"
                className={activeApp === "cloudpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("cloudpass");
                }}
              >
                <SuiteCloudIcon size={16} />
                <span>CloudPass & FTP</span>
              </button>
              <button
                data-mobile-app="queuepass"
                className={activeApp === "queuepass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("queuepass");
                }}
              >
                <SuiteNetworkIcon size={16} />
                <span>QueuePass Mesh</span>
              </button>
              <button
                data-mobile-app="modelpass"
                className={activeApp === "modelpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("modelpass");
                }}
              >
                <SuiteBoxIcon size={16} />
                <span>{tr("ModellPass", "ModelPass")}</span>
              </button>
              <button
                data-mobile-app="monitorpass"
                className={activeApp === "monitorpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("monitorpass");
                }}
              >
                <Activity size={16} />
                <span>{"MonitorPass"}</span>
              </button>
              <button
                data-mobile-app="rolepass"
                className={activeApp === "rolepass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("rolepass");
                }}
              >
                <ShieldCheck size={16} />
                <span>{"RolePass"}</span>
              </button>
              <button
                data-mobile-app="connectpass"
                className={activeApp === "connectpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("connectpass");
                }}
              >
                <Plug size={16} />
                <span>{"ConnectPass"}</span>
              </button>
              <button
                data-mobile-app="brainpass"
                className={activeApp === "brainpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("brainpass");
                }}
              >
                <Brain size={16} />
                <span>{"BrainPass"}</span>
              </button>
              <button
                data-mobile-app="anonimpass"
                className={activeApp === "anonimpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("anonimpass");
                }}
              >
                <EyeOff size={16} />
                <span>{"AnonimPass"}</span>
              </button>
              <button
                data-mobile-app="mdpass"
                className={activeApp === "mdpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("mdpass");
                }}
              >
                <FileCode2 size={16} />
                <span>{"MDPass"}</span>
              </button>
              <button
                data-mobile-app="cleanpass"
                className={activeApp === "cleanpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("cleanpass");
                }}
              >
                <Sparkles size={16} />
                <span>{"CleanPass"}</span>
              </button>
              <button
                data-mobile-app="recordpass"
                className={activeApp === "recordpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("recordpass");
                }}
              >
                <Mic size={16} />
                <span>{"RecordPass"}</span>
              </button>
              <button
                data-mobile-app="livepass"
                className={activeApp === "livepass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("livepass");
                }}
              >
                <Video size={16} />
                <span>{"LivePass"}</span>
              </button>
              {govCompanionConnected && (
                <>
                  <button
                    data-mobile-app="govpass"
                    className={activeApp === "govpass" ? "active" : ""}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setActiveApp("govpass");
                    }}
                  >
                    <Shield size={16} />
                    <span>{"GovPass"}</span>
                  </button>
                  <button
                    data-mobile-app="legalpass"
                    className={activeApp === "legalpass" ? "active" : ""}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setActiveApp("legalpass");
                    }}
                  >
                    <Scale size={16} />
                    <span>{"LegalPass"}</span>
                  </button>
                  <button
                    data-mobile-app="isopass"
                    className={activeApp === "isopass" ? "active" : ""}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setActiveApp("isopass");
                    }}
                  >
                    <ClipboardCheck size={16} />
                    <span>{"ISOPass"}</span>
                  </button>
                  <button
                    data-mobile-app="nispass"
                    className={activeApp === "nispass" ? "active" : ""}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setActiveApp("nispass");
                    }}
                  >
                    <ShieldAlert size={16} />
                    <span>{"NISPass"}</span>
                  </button>
                  <button
                    data-mobile-app="privacypass"
                    className={activeApp === "privacypass" ? "active" : ""}
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setActiveApp("privacypass");
                    }}
                  >
                    <Fingerprint size={16} />
                    <span>{"PrivacyPass"}</span>
                  </button>
                </>
              )}
              <button
                data-mobile-app="signpass"
                className={activeApp === "signpass" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("signpass");
                }}
              >
                <FileSignature size={16} />
                <span>{"SignPass"}</span>
              </button>
              <button
                data-mobile-app="hub"
                className={activeApp === "hub" ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setActiveApp("hub");
                }}
              >
                <LayoutGrid size={16} />
                <span>
                  {tr(
                    "Space Hub (Megosztás · Kapcsolat · Ticketek · Hírek)",
                    "Space Hub (Share · Contacts · Tickets · News)"
                  )}
                </span>
              </button>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleOpenMultiRename();
                }}
              >
                <Sparkles size={16} />
                <span>{t("ops.rename")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setCompareOpen(true);
                }}
              >
                <GitCompare size={16} />
                <span>{tr("Összehasonlítás", "Diff")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setStoreOpen(true);
                }}
              >
                <Package size={16} />
                <span>{t("topbar.store")}</span>
              </button>
              <button
                className={settingsTab ? "active" : ""}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setSettingsTab("general");
                }}
              >
                <Settings size={16} />
                <span>{t("topbar.settings")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setHelpOpen(true);
                }}
              >
                <HelpCircle size={16} />
                <span>{t("topbar.help")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  setAboutOpen(true);
                }}
              >
                <Info size={16} />
                <span>{t("topbar.about")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Quick Create Action Sheet */}
      {isMobile && mobileNewMenuOpen && (
        <div className="modal-backdrop">
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr("Létrehozás / Műveletek", "Create / Actions")}</h3>
              <button className="icon-btn" onClick={() => setMobileNewMenuOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="mobile-drawer-list">
              <button
                onClick={() => {
                  setMobileNewMenuOpen(false);
                  handleOpenNewFile("md");
                }}
              >
                <FileText size={16} />
                <span>{t("fkey.new_md")} (.md)</span>
              </button>
              <button
                onClick={() => {
                  setMobileNewMenuOpen(false);
                  handleOpenNewFile("custom");
                }}
              >
                <FilePlus2 size={16} />
                <span>{t("fkey.new_file")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileNewMenuOpen(false);
                  handleOpenMkdir();
                }}
              >
                <FolderPlus size={16} />
                <span>{t("fkey.mkdir")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileNewMenuOpen(false);
                  handleOpenViewer("edit");
                }}
              >
                <Sparkles size={16} />
                <span>{t("fkey.edit")}</span>
              </button>
              <button
                onClick={() => {
                  setMobileNewMenuOpen(false);
                  handleOpenArchiveModal("pack");
                }}
              >
                <Archive size={16} />
                <span>ZIP ({t("fkey.zip")})</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* F7 New Folder In-App Modal */}
      {mkdirModal && (
        <div className="modal-backdrop">
          <form
            className="modal-box"
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!mkdirModal.name.trim() || mkdirModal.busy) return;
              setMkdirModal({ ...mkdirModal, busy: true, error: null });
              try {
                await api.mkdir(activeUri, mkdirModal.name.trim());
                setMkdirModal(null);
                await loadDir(activeSide, activeUri);
              } catch (err) {
                setMkdirModal({
                  ...mkdirModal,
                  busy: false,
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <FolderPlus size={18} />
              <h3 style={{ margin: 0 }}>{t("modal.mkdir_title")}</h3>
            </div>
            <p className="modal-sub">
              <code>{activeUri}</code>
            </p>
            <label className="modal-field">
              <span>{t("prompt.mkdir")}</span>
              <input
                autoFocus
                className="path-input"
                placeholder={t("modal.mkdir_placeholder")}
                value={mkdirModal.name}
                onChange={(e) => setMkdirModal({ ...mkdirModal, name: e.target.value })}
              />
            </label>
            {mkdirModal.error && <div className="pane-empty err">{mkdirModal.error}</div>}
            <div className="modal-actions">
              <button
                type="button"
                className="btn-sm"
                disabled={mkdirModal.busy}
                onClick={() => setMkdirModal(null)}
              >
                {t("modal.cancel")}
              </button>
              <button
                type="submit"
                className="btn-sm primary"
                disabled={mkdirModal.busy || !mkdirModal.name.trim()}
              >
                {t("modal.mkdir_create")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* F8 Delete Confirmation In-App Modal */}
      {deleteModal && (
        <div className="modal-backdrop">
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <Trash2 size={18} className="warn-ico" />
              <h3 style={{ margin: 0 }}>
                {deleteModal.permanent
                  ? tr("Végleges törlés", "Permanent Delete")
                  : tr("Lomtárba helyezés", "Move to Trash")}
              </h3>
            </div>
            <p className="modal-sub">
              {deleteModal.permanent
                ? trf(
                    "Figyelem: {0} elem véglegesen törlődik (nem állítható vissza).",
                    "Warning: {0} item(s) will be permanently deleted.",
                    [deleteModal.uris.length]
                  )
                : trf(
                    "{0} elem a Lomtárba kerül (Shift+Delete = végleges törlés).",
                    "{0} item(s) will be moved to Trash (Shift+Delete = permanent).",
                    [deleteModal.uris.length]
                  )}
            </p>
            <div className="delete-preview-list">
              {deleteModal.uris.slice(0, 6).map((u) => (
                <div key={u}>
                  <code>{u}</code>
                </div>
              ))}
              {deleteModal.uris.length > 6 && (
                <div className="dict-ref">+{deleteModal.uris.length - 6}…</div>
              )}
            </div>
            {deleteModal.error && <div className="pane-empty err">{deleteModal.error}</div>}
            <div className="modal-actions">
              <button
                className="btn-sm"
                disabled={deleteModal.busy}
                onClick={() => setDeleteModal(null)}
              >
                {t("modal.cancel")}
              </button>
              <button
                className="btn-sm danger"
                disabled={deleteModal.busy}
                onClick={async () => {
                  setDeleteModal({ ...deleteModal, busy: true, error: null });
                  try {
                    const useTrash = !deleteModal.permanent;
                    const res = await api.deleteUris(deleteModal.uris, useTrash);
                    setDeleteModal(null);
                    if (res.recoverable_undo) {
                      void refreshVfsUndo();
                    }
                    showToast(
                      useTrash
                        ? trf("{0} elem lomtárba helyezve", "Moved {0} item(s) to Trash", [res.deleted])
                        : trf("{0} elem véglegesen törölve", "Permanently deleted {0} item(s)", [res.deleted])
                    );
                    await loadDir(activeSide, activeUri);
                  } catch (err) {
                    setDeleteModal({
                      ...deleteModal,
                      busy: false,
                      error: err instanceof Error ? err.message : String(err),
                    });
                  }
                }}
              >
                {t("modal.delete_confirm")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Alt+F5 / Alt+F9 Pack & Unpack Archive In-App Modal */}
      {archiveModal && (
        <div className="modal-backdrop">
          <div className="modal-box modal-wide" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Archive size={18} />
                <h3>{t("modal.archive_title")}</h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={archiveModal.busy}
                onClick={() => !archiveModal.busy && setArchiveModal(null)}
                aria-label={tr("Bezárás", "Close")}
              >
                <X size={16} />
              </button>
            </div>

            <div className="settings-tabs">
              <button
                className={`btn-sm ${archiveModal.mode === "pack" ? "primary" : ""}`}
                onClick={() =>
                  setArchiveModal({
                    ...archiveModal,
                    mode: "pack",
                    destValue: `archive-${new Date().toISOString().slice(0, 10)}.zip`,
                    error: null,
                  })
                }
              >
                {t("modal.archive_pack_tab")}
              </button>
              <button
                className={`btn-sm ${archiveModal.mode === "unpack" ? "primary" : ""}`}
                onClick={() =>
                  setArchiveModal({
                    ...archiveModal,
                    mode: "unpack",
                    destValue: oppositeUri,
                    error: null,
                  })
                }
              >
                {t("modal.archive_unpack_tab")}
              </button>
            </div>

            <p className="modal-sub">
              {archiveModal.sources.length} {t("modal.selected_sources")}:{" "}
              <code>{archiveModal.sources[0]}</code>
            </p>

            <label className="modal-field">
              <span>
                {archiveModal.mode === "pack"
                  ? t("modal.archive_zip_name")
                  : t("modal.archive_unpack_dest")}
              </span>
              {archiveModal.mode === "pack" && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                  {([".zip", ".tar.gz", ".tar.zst", ".7z"] as const).map((ext) => {
                    const lowerVal = archiveModal.destValue.trim().toLowerCase();
                    const active = lowerVal.endsWith(ext);
                    return (
                      <button
                        key={ext}
                        type="button"
                        className={`btn-sm ${active ? "primary" : ""}`}
                        onClick={() => {
                          const base = archiveModal.destValue
                            .trim()
                            .replace(/\.(zip|tar\.gz|tgz|tar\.zst|tzst|7z)$/i, "");
                          setArchiveModal({
                            ...archiveModal,
                            destValue: `${base || "archive"}${ext}`,
                          });
                        }}
                      >
                        {ext}
                      </button>
                    );
                  })}
                </div>
              )}
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  autoFocus
                  className="path-input"
                  style={{ flex: 1 }}
                  value={archiveModal.destValue}
                  onChange={(e) =>
                    setArchiveModal({ ...archiveModal, destValue: e.target.value })
                  }
                />
                {archiveModal.mode === "unpack" && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setArchivePickerOpen(true)}
                  >
                    <FolderPlus size={13} /> {t("picker.browse")}
                  </button>
                )}
              </div>
            </label>
            {archivePickerOpen && archiveModal.mode === "unpack" && (
              <FolderPickerModal
                initialUri={archiveModal.destValue || oppositeUri || "local:///"}
                onSelect={(uri) => setArchiveModal({ ...archiveModal, destValue: uri })}
                onClose={() => setArchivePickerOpen(false)}
              />
            )}

            {archiveModal.error && <div className="pane-empty err">{archiveModal.error}</div>}

            <div className="modal-actions">
              <button
                className="btn-sm"
                disabled={archiveModal.busy}
                onClick={() => setArchiveModal(null)}
              >
                {t("modal.cancel")}
              </button>
              <button
                className="btn-sm primary"
                disabled={archiveModal.busy || !archiveModal.destValue.trim()}
                onClick={async () => {
                  setArchiveModal({ ...archiveModal, busy: true, error: null });
                  try {
                    const oppositeSide = activeSide === "left" ? "right" : "left";
                    if (archiveModal.mode === "pack") {
                      let rawDest = archiveModal.destValue.trim();
                      if (!/\.(zip|tar\.gz|tgz|tar\.zst|tzst|7z)$/i.test(rawDest)) {
                        rawDest += ".zip";
                      }
                      const destZipUri = rawDest.startsWith("local://")
                        ? rawDest
                        : oppositeUri.replace(/\/+$/, "") + "/" + rawDest;
                      await api.packZip(archiveModal.sources, destZipUri);
                      setArchiveModal(null);
                      await loadDir(oppositeSide, oppositeUri);
                    } else {
                      await api.unpackArchive(
                        archiveModal.sources[0],
                        archiveModal.destValue.trim()
                      );
                      setArchiveModal(null);
                      await loadDir(oppositeSide, archiveModal.destValue.trim());
                    }
                  } catch (err) {
                    setArchiveModal({
                      ...archiveModal,
                      busy: false,
                      error: err instanceof Error ? err.message : String(err),
                    });
                  }
                }}
              >
                {archiveModal.mode === "pack"
                  ? t("modal.archive_pack_btn")
                  : t("modal.archive_unpack_btn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CopyPass Interactive Copy/Move Modal */}
      {transferModal && (
        <CopyPassView
          presentation="modal"
          initialMode={transferModal.mode}
          initialSources={transferModal.sources}
          initialDestDir={transferModal.destDir}
          initialVerify={transferModal.verify}
          initialConflict={transferModal.conflict}
          volumes={volumes}
          jobs={jobs}
          authAuthenticated={Boolean(authStatus?.authenticated)}
          cloudSyncEnabled={Boolean(liveProfileConfig.sync_mask.cloud_sync_enabled)}
          onClose={() => setTransferModal(null)}
          onDockToBottom={() => setTransferModal(null)}
          onJobCreated={(job) => setJobs((prev) => [job, ...prev])}
          onJobUpdated={(upd) =>
            setJobs((prev) => {
              const idx = prev.findIndex((j) => j.id === upd.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = upd;
                return next;
              }
              return [upd, ...prev];
            })
          }
          onPauseJob={(id) => api.pauseTransfer(id)}
          onResumeJob={(id) => api.resumeTransfer(id)}
          onCancelJob={(id) => api.cancelTransfer(id)}
          onRestartJob={(id) => {
            void api.restartTransfer(id).then((upd) => {
              setJobs((prev) => prev.map((j) => (j.id === upd.id ? upd : j)));
              showToast(tr("Másolás újraindítva (naplózva).", "Restarted (logged)."));
            });
          }}
          onDeleteJob={(id) => {
            void api.deleteTransfer(id).then(() => {
              setJobs((prev) => prev.filter((j) => j.id !== id));
              showToast(
                tr("Eltávolítva a sorból (naplózva az Előzményekben).", "Deleted (recorded in History).")
              );
            });
          }}
          onRetryFailedJob={(id) => api.retryFailed(id)}
          onShowToast={showToast}
        />
      )}

      {/* F3 / F4 Viewer & Editor Modal */}
      {viewerState && (
        <Suspense fallback={null}>
          <ViewerEditorModal
            entry={viewerState.entry}
            initialMode={viewerState.mode}
            editorPrefs={editorPrefs}
            onUpdateEditorPrefs={(nextPrefs) => {
              setEditorPrefs(nextPrefs);
              const updatedCfg = buildLiveProfile({
                ...liveProfileConfig,
                sections: {
                  ...liveProfileConfig.sections,
                  editor_prefs: nextPrefs,
                },
              });
              setProfileConfig(updatedCfg);
              api.profileSave(updatedCfg).catch(() => null);
            }}
            onSaved={() => loadDir(activeSide, activeUri)}
            onClose={() => setViewerState(null)}
          />
        </Suspense>
      )}

      {/* Quick ClipPass Controller Modal (⌘⇧V / Ctrl+Shift+V) */}
      {quickClipOpen && (
        <div className="modal-backdrop">
          <div
            className="modal-box modal-wide quick-clippass-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 4 }}>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setQuickClipOpen(false)}
                aria-label={tr("Bezárás", "Close")}
              >
                <X size={16} />
              </button>
            </div>
            <Suspense
              fallback={
                <div className="muted-sm" style={{ padding: 24 }}>
                  {tr("Betöltés…", "Loading…")}
                </div>
              }
            >
              <ClipPassView
                compact
                activeWorkspace={activeWorkspace}
                pinnedWidgets={pinnedWidgets}
                installedApps={installedApps}
                onLaunchApp={(app) => setActiveApp(app)}
                onCreateNoteFromClip={async (clip: ClipboardItemDto) => {
                  await api.createNote({
                    title: clip.title || tr("ClipPass jegyzet", "ClipPass Note"),
                    body: clip.content,
                    labels: clip.tags,
                    sync_scope: clip.sync_scope,
                    share_scope: clip.share_scope,
                  });
                  showToast(
                    tr(
                      "ClipPass elem hozzáadva a NotesPass jegyzetekhez!",
                      "ClipPass item added to NotesPass notes!"
                    )
                  );
                  setQuickClipOpen(false);
                  setActiveApp("notespass");
                }}
                onCreateTaskFromClip={async (clip: ClipboardItemDto) => {
                  setPendingProjectAtt({
                    name: clip.title || tr("ClipPass feladat", "ClipPass Task"),
                    uri: clip.image_data || "clippass://snippet",
                    contentPreview: clip.content,
                  });
                  setQuickClipOpen(false);
                  setActiveApp("projectpass");
                }}
                onSendToAgent={() => {
                  setQuickClipOpen(false);
                  setActiveApp("agentpass");
                }}
                onOpenStore={() => {
                  setQuickClipOpen(false);
                  setStoreOpen(true);
                }}
                onClose={() => setQuickClipOpen(false)}
              />
            </Suspense>
          </div>
        </div>
      )}

      {/* Store Modal */}
      {storeOpen && (
        <Suspense fallback={null}>
          <StoreModal
          installedApps={installedApps}
          pinnedWidgets={pinnedWidgets}
          uninstalledModules={uninstalledModules}
          onToggleUninstallModule={handleToggleUninstallModule}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          authStatus={authStatus}
          onRefreshAuth={() => void api.authUserinfo().then((st) => setAuthStatus(st)).catch(() => {})}
          onToggleApp={handleToggleInstalledApp}
          onToggleWidget={handleTogglePinnedWidget}
          onInstallWorkspaceTemplate={async (tpl) => {
            if (!tpl.templatePayload) return;
            const wsId = `${tpl.id}-${Date.now()}`;
            const saved = await api.upsertWorkspace(wsId, {
              name: tr(tpl.nameHu, tpl.nameEn),
              description: tr(tpl.descHu, tpl.descEn),
              left_uri: leftUri,
              right_uri: rightUri,
              show_hidden: showHidden,
              theme,
              language: lang,
              verify_after_copy: defaultVerify,
              conflict_policy: defaultConflict,
              installed_apps: tpl.templatePayload.installedApps,
              pinned_widgets: tpl.templatePayload.pinnedWidgets,
              color: tpl.templatePayload.color,
              members: tpl.templatePayload.members ?? [],
              data_sources: tpl.templatePayload.dataSources ?? [],
              marketplace_items: [tpl.id],
              published_to_marketplace: false,
            });
            setWorkspaces((prev) => [...prev, saved]);
            await applyWorkspace(saved, leftUri, rightUri);
            showToast(
              trf("Munkatér sablon telepítve: „{0}”", "Workspace template installed: \"{0}\"", [saved.name])
            );
          }}
          onInstallRegistryWorkspace={handleInstallRegistryWorkspace}
          onOpenWebApp={handleOpenWebApp}
          onExportActiveWorkspace={(wsId) => api.exportWorkspaceMarketplace(wsId)}
          onClose={() => setStoreOpen(false)}
        />
        </Suspense>
      )}

      {wizardOpen && (
        <Suspense fallback={null}>
          <OnboardingWizardModal
            isAuthenticated={Boolean(authStatus?.authenticated)}
            onClose={() => setWizardOpen(false)}
            onStartLogin={() => {
              setVaultTab("skillpass");
              setActiveApp("vault");
            }}
            onNavigateApp={(app) => setActiveApp(app)}
          />
        </Suspense>
      )}

      {/* Help / FAQ Modal */}
      {helpOpen && (
        <Suspense fallback={null}>
          <HelpFaqModal
            authAuthenticated={!!authStatus?.authenticated}
            authUserLabel={
              authStatus?.user?.name ||
              authStatus?.user?.preferred_username ||
              authStatus?.user?.email ||
              undefined
            }
            activeApp={activeApp}
            volumes={volumes}
            syncSummary={syncSummary}
            updateStatus={updateStatus}
            onOpenSupport={() => {
              setHelpOpen(false);
              setSettingsTab("support");
            }}
            onOpenProjectPass={(pid, tid) => {
              setHelpOpen(false);
              setTargetProjectId(pid);
              setTargetTaskId(tid ?? null);
              setActiveApp("projectpass");
            }}
            onOpenScreenPass={() => {
              setHelpOpen(false);
              setActiveApp("screenpass");
            }}
            onShowToast={showToast}
            onClose={() => setHelpOpen(false)}
          />
        </Suspense>
      )}

      {/* Settings Modal */}
      {settingsTab && (
        <Suspense fallback={null}>
          <SettingsModal
          initialTab={settingsTab}
          accountSub={authStatus?.user?.sub || null}
          theme={theme}
          onChangeTheme={handleChangeTheme}
          showHidden={showHidden}
          onChangeShowHidden={handleToggleHidden}
          defaultVerify={defaultVerify}
          onChangeDefaultVerify={(v) => {
            setDefaultVerify(v);
            persistWorkspace(activeWorkspaceId, { verify_after_copy: v });
          }}
          defaultConflict={defaultConflict}
          onChangeDefaultConflict={(c) => {
            setDefaultConflict(c);
            persistWorkspace(activeWorkspaceId, { conflict_policy: c });
          }}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={(id) => {
            const found = workspaces.find((w) => w.id === id);
            if (found) {
              applyWorkspace(found, leftUri, rightUri);
            }
          }}
          onCreateWorkspace={async (name) => {
            const id =
              name
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, "-")
                .replace(/^-+|-+$/g, "") || `ws-${Date.now()}`;
            const saved = await api.upsertWorkspace(id, {
              name,
              description: "Workspace (skillpass.space)",
              left_uri: leftUri,
              right_uri: rightUri,
              show_hidden: showHidden,
              theme,
              language: lang,
              verify_after_copy: defaultVerify,
              conflict_policy: defaultConflict,
              installed_apps: installedApps,
              pinned_widgets: pinnedWidgets,
            });
            setWorkspaces((prev) => [...prev.filter((w) => w.id !== saved.id), saved]);
            setActiveWorkspaceId(saved.id);
          }}
          onUpdateActiveWorkspace={() => persistWorkspace(activeWorkspaceId)}
          onUpdateWorkspace={handleUpdateWorkspace}
          onDeleteWorkspace={async (id) => {
            await api.deleteWorkspace(id);
            const remaining = workspaces.filter((w) => w.id !== id);
            setWorkspaces(remaining);
            if (activeWorkspaceId === id && remaining[0]) {
              await applyWorkspace(remaining[0], leftUri, rightUri);
            }
          }}
          updateStatus={updateStatus}
          onRefreshUpdates={async () => {
            const res = await api.checkUpdates();
            setUpdateStatus(res);
          }}
          onOpenHelpFaq={() => {
            setSettingsTab(null);
            setHelpOpen(true);
          }}
          profileConfig={liveProfileConfig}
          authAuthenticated={Boolean(authStatus?.authenticated)}
          authUserLabel={
            authStatus?.user?.name ||
            authStatus?.user?.preferred_username ||
            authStatus?.user?.email ||
            undefined
          }
          onOpenSkillPassAuth={() => {
            setSettingsTab(null);
            setVaultTab("skillpass");
            setActiveApp("vault");
          }}
          onSaveProfile={async (draft) => {
            const full = buildLiveProfile(draft);
            const saved = await api.profileSave(full);
            setProfileConfig(saved);
            refreshProfileHistory();
            return saved;
          }}
          onImportProfile={async (incoming, mask) => {
            const merged = await api.profileImport(incoming, mask);
            await applyImportedProfile(merged);
            refreshProfileHistory();
            return merged;
          }}
          onCloudPush={async (draft, opts) => {
            const full = buildLiveProfile(draft);
            await api.profileSave(full);
            try {
              const pushed = await api.profileCloudPush(opts);
              setProfileConfig(pushed);
              setPendingConflict(null);
              refreshProfileHistory();
            } catch (err) {
              const conflict = (err as { payload?: { conflict?: CloudPushConflictDto } })?.payload
                ?.conflict;
              if (conflict) {
                setPendingConflict(conflict);
                refreshProfileHistory();
              }
              throw err;
            }
          }}
          onCloudPull={async (draft) => {
            await api.profileSave(buildLiveProfile(draft));
            const pulled = await api.profileCloudPull();
            await applyImportedProfile(pulled);
            setPendingConflict(null);
            refreshProfileHistory();
          }}
          onRestoreProfileHistory={async (id) => {
            const restored = await api.profileHistoryRestore(id);
            await applyImportedProfile(restored);
            setPendingConflict(null);
            refreshProfileHistory();
            return restored;
          }}
          onClose={() => setSettingsTab(null)}
          onOpenCleanPass={() => {
            setSettingsTab(null);
            setActiveApp("cleanpass");
          }}
        />
        </Suspense>
      )}

      {aboutOpen && (
        <Suspense fallback={null}>
          <AboutModal onClose={() => setAboutOpen(false)} />
        </Suspense>
      )}

      {paletteOpen && (
        <CommandPalette
          commands={paletteCommands}
          onClose={() => setPaletteOpen(false)}
          onOpenFastSearchHit={(hit) => {
            setActiveApp("filepass");
            void loadDir(activeSide, hit.uri);
          }}
        />
      )}

      {renameUris && (
        <Suspense fallback={null}>
          <MultiRenameModal
            uris={renameUris}
            onRenamed={() => loadDir(activeSide, activeUri, undefined, false)}
            onClose={() => setRenameUris(null)}
          />
        </Suspense>
      )}

      {compareOpen && (
        <Suspense fallback={null}>
          <CompareModal
            leftUri={leftUri}
            rightUri={rightUri}
            leftSelected={Array.from(left.selected)}
            rightSelected={Array.from(right.selected)}
            showHidden={showHidden}
            onRefreshBoth={() => {
              loadDir("left", leftUri, undefined, false);
              loadDir("right", rightUri, undefined, false);
            }}
            onClose={() => setCompareOpen(false)}
          />
        </Suspense>
      )}

      {contextMenu && (() => {
        const ctxPane = contextMenu.side === "left" ? left : right;
        const ctxDirUri = contextMenu.side === "left" ? leftUri : rightUri;
        const ctxOtherUri = contextMenu.side === "left" ? rightUri : leftUri;
        const targetUris =
          ctxPane.selected.size > 0
            ? Array.from(ctxPane.selected)
            : contextMenu.entry
              ? [contextMenu.entry.uri]
              : [];
        return (
          <FileContextMenu
            isMobile={isMobile}
            x={contextMenu.x}
            y={contextMenu.y}
            entry={contextMenu.entry}
            selectedCount={targetUris.length}
            hasClipboard={Boolean(fileClipboard && fileClipboard.uris.length > 0)}
            clipboardMode={fileClipboard?.mode ?? null}
            canSendToSync={Boolean(syncSummary?.sync_dir)}
            isStarred={hotlist.some((h) => h.uri === ctxDirUri)}
            onClose={() => setContextMenu(null)}
            onNewMd={() => handleOpenNewFile("md", contextMenu.side)}
            onNewFile={() => handleOpenNewFile("custom", contextMenu.side)}
            onNewFolder={() => {
              setActiveSide(contextMenu.side);
              if (!ctxDirUri.startsWith("archive://")) {
                setMkdirModal({ name: "", busy: false, error: null });
              }
            }}
            onOpen={(entry) => {
              if (entry.is_dir) {
                navigateWithSync(contextMenu.side, entry.uri);
              } else if (entry.is_archive) {
                const norm = entry.path.replace(/\\/g, "/");
                loadDir(contextMenu.side, `archive://${norm}!/`);
              } else {
                handleOpenViewer("view", entry);
              }
            }}
            onEdit={(entry) => handleOpenViewer("edit", entry)}
            onRename={(entry) =>
              setSingleRenameModal({ entry, name: entry.name, busy: false, error: null })
            }
            onMultiRename={(entry) => {
              if (ctxPane.selected.size > 1) {
                setRenameUris(Array.from(ctxPane.selected));
              } else {
                setRenameUris([entry.uri]);
              }
            }}
            onClipboardCopy={() => {
              if (targetUris.length > 0) {
                setFileClipboard({ mode: "copy", uris: targetUris });
                showToast(
                  trf("{0} elem másolva vágólapra", "Copied {0} item(s)", [targetUris.length])
                );
              }
            }}
            onClipboardCut={() => {
              const cuttable = targetUris.filter((u) => !u.startsWith("archive://"));
              if (cuttable.length > 0) {
                setFileClipboard({ mode: "cut", uris: cuttable });
                showToast(
                  trf("{0} elem kivágva", "Cut {0} item(s)", [cuttable.length])
                );
              }
            }}
            onClipboardPaste={() => handleClipboardPaste(ctxDirUri, contextMenu.side)}
            onCopyToOther={() => {
              if (targetUris.length > 0) {
                const singleBase =
                  targetUris.length === 1
                    ? targetUris[0].replace(/\/+$/, "").split("/").pop() || ""
                    : "";
                setTransferModal({
                  mode: "copy",
                  sources: targetUris,
                  destDir: ctxOtherUri,
                  targetName: singleBase,
                  origName: singleBase,
                  verify: defaultVerify,
                  conflict: defaultConflict,
                  error: null,
                });
              }
            }}
            onMoveToOther={() => {
              if (targetUris.length > 0) {
                const singleBase =
                  targetUris.length === 1
                    ? targetUris[0].replace(/\/+$/, "").split("/").pop() || ""
                    : "";
                setTransferModal({
                  mode: "move",
                  sources: targetUris,
                  destDir: ctxOtherUri,
                  targetName: singleBase,
                  origName: singleBase,
                  verify: defaultVerify,
                  conflict: defaultConflict,
                  error: null,
                });
              }
            }}
            onSendToCopyPass={() => {
              if (targetUris.length > 0) {
                setCopyPassCtx({
                  mode: "copy",
                  sources: targetUris,
                  destDir: ctxOtherUri,
                });
                setActiveApp("copypass");
              }
            }}
            onSendToSync={() => handleSendToSync(targetUris)}
            onSendToProject={(entry) => {
              setPendingProjectAtt({
                name: entry.name,
                uri: entry.uri,
                isDir: entry.is_dir,
              });
              setActiveApp("projectpass");
            }}
            onSendToAnonimPass={(entry) => {
              setPendingAnonimPath(entry.path || entry.uri);
              setActiveApp("anonimpass");
            }}
            onSendToSignPass={(entry) => {
              setPendingSignPassFileUri(entry.uri);
              setActiveApp("signpass");
            }}
            onShareExternal={(entry) => {
              setPendingShareUri(entry.uri);
              setHubTab("sharepass");
              setActiveApp("hub");
            }}
            onReveal={(entry) => handleRevealUri(entry.uri)}
            onCopyPath={async (entry) => {
              const selectedEntries = ctxPane.entries.filter((it) => targetUris.includes(it.uri));
              const txt =
                selectedEntries.length > 1
                  ? selectedEntries.map((it) => it.path).join("\n")
                  : entry.path;
              await navigator.clipboard.writeText(txt).catch(() => null);
              showToast(tr("Útvonal vágólapra másolva", "Path copied"));
            }}
            onCopyName={async (entry) => {
              const selectedEntries = ctxPane.entries.filter((it) => targetUris.includes(it.uri));
              const txt =
                selectedEntries.length > 1
                  ? selectedEntries.map((it) => it.name).join("\n")
                  : entry.name;
              await navigator.clipboard.writeText(txt).catch(() => null);
              showToast(tr("Fájlnév vágólapra másolva", "File name copied"));
            }}
            onCopyNameAndSize={async (entry) => {
              const selectedEntries = ctxPane.entries.filter((it) => targetUris.includes(it.uri));
              const list = selectedEntries.length > 0 ? selectedEntries : [entry];
              const txt = list
                .map((it) => `${it.name}\t${it.is_dir ? tr("<MAPPA>", "<DIR>") : fmtBytes(it.size)}`)
                .join("\n");
              await navigator.clipboard.writeText(txt).catch(() => null);
              showToast(
                tr("Fájlnév és méret vágólapra másolva", "File name & size copied")
              );
            }}
            onPackZip={() => {
              if (targetUris.length > 0) {
                const defaultName = `archive-${new Date().toISOString().slice(0, 10)}.zip`;
                setArchiveModal({
                  mode: "pack",
                  sources: targetUris,
                  destValue: defaultName,
                  busy: false,
                  error: null,
                });
              }
            }}
            onUnpack={(entry) =>
              setArchiveModal({
                mode: "unpack",
                sources: [entry.uri],
                destValue: ctxOtherUri,
                busy: false,
                error: null,
              })
            }
            onInspect={(entry) => setFileInfoEntry(entry)}
            onAddToShelf={() => {
              const itemsToAdd: ShelfItemDto[] = targetUris.map((uri) => {
                const match = ctxPane.entries.find((x) => x.uri === uri);
                return {
                  uri,
                  name: match?.name || uri.split(/[/\\]/).pop() || uri,
                  is_dir: Boolean(match?.is_dir),
                  size_bytes: match?.size,
                };
              });
              setShelfItems((prev) => {
                const seen = new Set(prev.map((p) => p.uri));
                return [...prev, ...itemsToAdd.filter((x) => !seen.has(x.uri))];
              });
              showToast(
                trf("{0} elem a Gyűjtőpolcra helyezve", "Added {0} item(s) to Shelf", [itemsToAdd.length])
              );
            }}
            onConvertFile={(entry) => setFileToolModal({ mode: "convert", entry })}
            onCheckLockers={(entry) => setFileToolModal({ mode: "lockers", entry })}
            onCompare={() => setCompareOpen(true)}
            onToggleStar={() => toggleHotlistUri(ctxDirUri)}
            onDelete={() => {
              if (targetUris.length > 0) {
                setDeleteModal({ uris: targetUris, busy: false, permanent: false, error: null });
              }
            }}
          />
        );
      })()}

      {fileToolModal && (
        <FileConvertModal
          mode={fileToolModal.mode}
          entry={fileToolModal.entry}
          onClose={() => setFileToolModal(null)}
          onConverted={() => void loadDir(activeSide, activeUri)}
          onShowToast={showToast}
        />
      )}

      {newFileModal && (() => {
        const targetEntries =
          newFileModal.side === "left" ? left.entries : right.entries;
        const existingNames = new Set(targetEntries.map((e) => e.name.toLowerCase()));
        return (
          <NewFileModal
            mode={newFileModal.mode}
            dirUri={newFileModal.dirUri}
            existingNames={existingNames}
            onClose={() => setNewFileModal(null)}
            onCreated={async (createdUri, openInEditor) => {
              const targetSide = newFileModal.side;
              const targetDir = newFileModal.dirUri;
              setNewFileModal(null);
              await loadDir(targetSide, targetDir, undefined, false);
              showToast(tr("Fájl létrehozva!", "File created!"));
              if (openInEditor) {
                const name = createdUri.split("/").pop() || "file";
                void openUriInEditPass(createdUri, name);
              }
            }}
          />
        );
      })()}

      {fileInfoEntry && (
        <FileInfoModal
          entry={fileInfoEntry}
          onClose={() => setFileInfoEntry(null)}
          onReveal={(uri) => handleRevealUri(uri)}
          onEdit={(entry) => handleOpenViewer("edit", entry)}
          onMultiRename={(entry) => handleOpenMultiRename(entry)}
        />
      )}

      {singleRenameModal && (
        <div className="modal-backdrop">
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <h3>{tr("Fájl / Mappa átnevezése", "Rename Item")}</h3>
            <label className="modal-field">
              <span>{tr("Új név", "New name")}</span>
              <input
                className="path-input"
                autoFocus
                value={singleRenameModal.name}
                onChange={(e) =>
                  setSingleRenameModal({ ...singleRenameModal, name: e.target.value })
                }
                onKeyDown={async (e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && singleRenameModal.name.trim()) {
                    try {
                      setSingleRenameModal({ ...singleRenameModal, busy: true, error: null });
                      await api.rename(singleRenameModal.entry.uri, singleRenameModal.name.trim());
                      setSingleRenameModal(null);
                      await loadDir(activeSide, activeUri, undefined, false);
                    } catch (err) {
                      setSingleRenameModal({
                        ...singleRenameModal,
                        busy: false,
                        error: err instanceof Error ? err.message : String(err),
                      });
                    }
                  }
                }}
              />
            </label>
            {singleRenameModal.error && (
              <div className="pane-empty err">{singleRenameModal.error}</div>
            )}
            <div className="modal-actions">
              <button className="btn-sm" onClick={() => setSingleRenameModal(null)}>
                {t("modal.cancel")}
              </button>
              <button
                className="btn-sm primary"
                disabled={singleRenameModal.busy || !singleRenameModal.name.trim()}
                onClick={async () => {
                  try {
                    setSingleRenameModal({ ...singleRenameModal, busy: true, error: null });
                    await api.rename(singleRenameModal.entry.uri, singleRenameModal.name.trim());
                    setSingleRenameModal(null);
                    await loadDir(activeSide, activeUri, undefined, false);
                  } catch (err) {
                    setSingleRenameModal({
                      ...singleRenameModal,
                      busy: false,
                      error: err instanceof Error ? err.message : String(err),
                    });
                  }
                }}
              >
                {tr("Átnevezés", "Rename")}
              </button>
            </div>
          </div>
        </div>
      )}

      {!popoutApp && !popoutNoteId && !termsChecking && !termsAccepted && (
        <EarlyAlphaTermsGate
          lang={lang}
          onAccept={async (opts) => {
            if (opts?.startOffline) {
              await api.saveNetworkSovereignty({ mode: "local_only" }).catch(() => null);
              writeCachedSovereignty({ mode: "local_only" });
            }
            const res = await api
              .acceptTerms({
                terms_version: CURRENT_ALPHA_TERMS_VERSION,
                locale: lang,
              })
              .catch(() => null);
            const rec = res?.record ?? {
              terms_version: CURRENT_ALPHA_TERMS_VERSION,
              accepted_at_ms: Date.now(),
              locale: lang,
              app_version: updateStatus?.current_version || APP_VERSION_FALLBACK,
            };
            try {
              window.localStorage.setItem(
                TERMS_LOCAL_STORAGE_KEY,
                JSON.stringify({ accepted: true, ...rec })
              );
            } catch {
              // ignore storage quota errors
            }
            setProfileConfig((prev) =>
              prev ? { ...prev, terms_acceptance: rec } : prev
            );
            setTermsAccepted(true);
            showToast(
              tr("Early Alpha ÁSZF elfogadva. Üdv a SkillPass Space-ben!", "Early Alpha Terms accepted. Welcome to SkillPass Space!")
            );
          }}
          onOpenExternalUrl={(url) => openExternalBrowserUrl(url)}
        />
      )}

      {talkHeadToast && (
        <div
          className="talk-inapp-head-toast"
          role="button"
          tabIndex={0}
          onClick={() => {
            const targetCid = talkHeadToast.channelId;
            setTalkHeadToast(null);
            setFocusTalkChannelId(targetCid);
            setActiveApp("talkpass");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              const targetCid = talkHeadToast.channelId;
              setTalkHeadToast(null);
              setFocusTalkChannelId(targetCid);
              setActiveApp("talkpass");
            }
          }}
        >
          <div
            className="talk-inapp-head-avatar"
            style={{
              background: talkHeadToast.avatarUrl ? "transparent" : talkHeadToast.color,
              border: talkHeadToast.avatarUrl ? "2px solid var(--brand)" : undefined,
              overflow: "hidden",
            }}
          >
            {talkHeadToast.avatarUrl ? (
              <img
                src={talkHeadToast.avatarUrl}
                alt={talkHeadToast.title}
                style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }}
              />
            ) : (
              <span>{talkHeadToast.initials}</span>
            )}
          </div>
          <div className="talk-inapp-head-body">
            <div className="talk-inapp-head-title">{talkHeadToast.title}</div>
            <div className="talk-inapp-head-snippet">{talkHeadToast.snippet}</div>
          </div>
          <button
            type="button"
            className="talk-inapp-head-close"
            aria-label={tr("Bezárás", "Close")}
            onClick={(e) => {
              e.stopPropagation();
              setTalkHeadToast(null);
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {(isMobile || Boolean(window.SkillPassAndroid) || !window.__TAURI_INTERNALS__) && !mobileOrbHidden && !popoutApp && (
        <div
          className="sp-mobile-orb-anchor"
          style={
            mobileOrbDragPos
              ? {
                  left: mobileOrbDragPos.left,
                  top: mobileOrbDragPos.top,
                  right: "auto",
                  bottom: "auto",
                }
              : {
                  left: mobileOrbOffset.side === "left" ? 8 : "auto",
                  right: mobileOrbOffset.side === "right" ? 8 : "auto",
                  top: `${Math.round(mobileOrbOffset.yRatio * 100)}vh`,
                  bottom: "auto",
                  transform: "translateY(-50%)",
                }
          }
        >
          {Object.keys(mobileUnreadHeads).length > 0 && (
            <div className="sp-mobile-orb-stack" aria-label={tr("Olvasatlan üzenetek", "Unread messages")}>
              {Object.values(mobileUnreadHeads)
                .slice(0, 5)
                .map((mh) => (
                  <div key={mh.channelId} className="sp-orb-stack-item">
                    <button
                      type="button"
                      className="sp-orb-stack-head"
                      title={mh.senderName}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void markTalkChannelRead(mh.channelId);
                        setMobileOrbUnread({ count: 0 });
                        setMobileQuickHubTab("chat");
                        setMobileQuickHubOpen(mh.channelId);
                      }}
                    >
                      <span className="sp-orb-stack-ring" aria-hidden="true" />
                      <span
                        className="sp-orb-stack-core"
                        style={
                          !mh.avatarUrl
                            ? { background: `radial-gradient(circle at 30% 25%, ${mh.color}, #0f172a 130%)` }
                            : undefined
                        }
                      >
                        {mh.avatarUrl ? (
                          <img src={mh.avatarUrl} alt={mh.senderName} className="sp-orb-stack-photo" />
                        ) : (
                          <span className="sp-orb-stack-initials">{mh.initials}</span>
                        )}
                      </span>
                      <span className="sp-orb-stack-count">{mh.count > 99 ? "99+" : mh.count}</span>
                    </button>
                    <button
                      type="button"
                      className="sp-orb-stack-dismiss"
                      title={tr("Fej bezárása", "Dismiss head")}
                      aria-label={tr("Fej bezárása", "Dismiss head")}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        void markTalkChannelRead(mh.channelId);
                      }}
                    >
                      <X size={9} strokeWidth={2.8} />
                    </button>
                  </div>
                ))}
            </div>
          )}

          <SkillPassOrb
            mode={Object.keys(mobileUnreadHeads).length > 0 || mobileOrbUnread.count > 0 ? "unread" : "idle"}
            senderVerified={Boolean(authStatus?.authenticated)}
            unreadCount={
              Object.values(mobileUnreadHeads).reduce((s, x) => s + x.count, 0) ||
              mobileOrbUnread.count
            }
            headsVisible={Object.keys(mobileUnreadHeads).length > 0}
            online={Boolean(syncSummary?.peers?.some((p) => p.online) || authStatus?.authenticated)}
            tooltip={tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview")}
            closeTooltip={tr("Lebegő buborék elrejtése", "Hide floating orb")}
            openAppTooltip={tr("TalkPass megnyitása", "Open TalkPass")}
            screenshotTooltip={tr("Képernyőkép & Ticket (ScreenPass)", "Screenshot & Ticket (ScreenPass)")}
            clipPassTooltip={tr("ClipPass megnyitása", "Open ClipPass")}
            onPointerDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              mobileOrbDragRef.current = {
                active: true,
                startX: e.clientX,
                startY: e.clientY,
                moved: false,
                curX: rect.left,
                curY: rect.top,
              };
            }}
            onPointerMove={(e) => {
              const st = mobileOrbDragRef.current;
              if (!st.active) return;
              const dx = e.clientX - st.startX;
              const dy = e.clientY - st.startY;
              if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
                st.moved = true;
                const nextL = Math.max(4, Math.min(window.innerWidth - 120, st.curX + dx));
                const nextT = Math.max(56, Math.min(window.innerHeight - 178, st.curY + dy));
                setMobileOrbDragPos({ left: nextL, top: nextT });
              }
            }}
            onPointerUp={(e) => {
              const st = mobileOrbDragRef.current;
              if (!st.active) return;
              const moved = st.moved;
              st.active = false;
              if (moved) {
                const side: "left" | "right" = e.clientX < window.innerWidth * 0.5 ? "left" : "right";
                const clampedY = Math.max(0.16, Math.min(0.82, e.clientY / Math.max(400, window.innerHeight)));
                setMobileOrbOffset({ side, yRatio: clampedY });
                setMobileOrbDragPos(null);
              }
            }}
            onOpen={() => {
              if (mobileOrbDragRef.current.moved) {
                mobileOrbDragRef.current.moved = false;
                return;
              }
              setMobileQuickHubOpen(null);
              setActiveApp("dashboard");
            }}
            onClose={() => {
              setMobileOrbHidden(true);
              try {
                window.localStorage.setItem("sp_mobile_orb_hidden", "1");
              } catch {
                // ignore
              }
            }}
            onOpenApp={() => setActiveApp("talkpass")}
            onScreenshotClick={() => setActiveApp("screenpass")}
            onDictateClick={() => {
              if (isMobile || !window.__TAURI_INTERNALS__) {
                setActiveApp("recordpass");
              } else {
                void toggleRecordOverlay("dictate");
              }
            }}
            onClipPassClick={() => {
              setMobileQuickHubTab("clippass");
              setMobileQuickHubOpen(focusTalkChannelId || "chn_general");
            }}
            onOpenSpaceDeck={() => {
              setMobileQuickHubOpen(null);
              setDeckRequest({ tab: "apps", nonce: Date.now() });
            }}
          />
        </div>
      )}

      {mobileQuickHubOpen !== null && (
        <div
          className="sp-mobile-sheet-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileQuickHubOpen(null);
          }}
        >
          <div className="sp-mobile-quick-sheet">
            <Suspense fallback={null}>
              <TalkMiniPopover
                embeddedMobile
                initialChannelId={mobileQuickHubOpen}
                initialTab={mobileQuickHubTab}
                onCloseEmbedded={() => setMobileQuickHubOpen(null)}
                onOpenMainChannel={(cid) => {
                  setMobileQuickHubOpen(null);
                  if (cid) setFocusTalkChannelId(cid);
                  setActiveApp("talkpass");
                }}
                onOpenMainApp={(appId) => {
                  setMobileQuickHubOpen(null);
                  setActiveApp(appId as SpaceAppId);
                }}
              />
            </Suspense>
          </div>
        </div>
      )}

      {bgRecordStatus?.active && !popoutNoteId && (
        <div
          className="sp-bg-rec-bar"
          data-testid="bottom-rec-bar"
          style={{
            position: "fixed",
            left: "50%",
            transform: "translateX(-50%)",
            bottom: isMobile ? 64 : 12,
            zIndex: 920,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            maxWidth: "calc(100vw - 24px)",
            padding: "6px 10px",
            borderRadius: 999,
            border: "1px solid rgba(220, 38, 38, 0.35)",
            background: "var(--surface)",
            boxShadow: "0 8px 24px rgba(15, 23, 42, 0.14)",
            fontSize: 12,
            whiteSpace: "nowrap",
          }}
        >
          <Radio
            size={13}
            className={bgRecordStatus.paused ? "" : "spin"}
            style={{ color: bgRecordStatus.paused ? "#D97706" : "#DC2626", flexShrink: 0 }}
          />
          <button
            type="button"
            onClick={handleBgRecordOpen}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--text)",
              padding: 0,
              cursor: "pointer",
              font: "inherit",
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
            }}
            title={tr("Felvétel megnyitása", "Open recording")}
          >
            <span>
              {bgRecordStatus.paused ? tr("Szünet", "Paused") : "REC"}{" "}
              {(() => {
                const s = Math.max(0, Math.floor(bgRecordStatus.elapsedSec));
                const h = Math.floor(s / 3600);
                const m = Math.floor((s % 3600) / 60);
                const r = s % 60;
                return h > 0
                  ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
                  : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
              })()}
            </span>
            <span className="muted-sm" style={{ fontWeight: 500 }}>
              #{bgRecordStatus.chunkCount || 1}
            </span>
          </button>
          <button
            type="button"
            className="btn-xs"
            onClick={handleBgRecordPauseToggle}
            style={{ padding: "2px 6px", minHeight: 22 }}
            title={bgRecordStatus.paused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}
          >
            {bgRecordStatus.paused ? <Play size={11} /> : <Pause size={11} />}
          </button>
          <button
            type="button"
            className="btn-xs danger"
            onClick={handleBgRecordStop}
            style={{ padding: "2px 6px", minHeight: 22 }}
            title={tr("Leállítás", "Stop")}
          >
            <Square size={10} fill="currentColor" />
          </button>
        </div>
      )}

      {toastMsg && <div className="toast-pill">{toastMsg}</div>}
    </div>
  );
};

export const App: React.FC = () => {
  const overlayMode = useMemo(() => {
    const m = new URLSearchParams(window.location.search).get("mode");
    return m === "talk-bubble" || m === "talk-popover" || m === "record-overlay" ? m : null;
  }, []);

  if (overlayMode === "talk-bubble") {
    return (
      <Suspense fallback={null}>
        <TalkBubbleOverlay />
      </Suspense>
    );
  }
  if (overlayMode === "talk-popover") {
    return (
      <Suspense fallback={null}>
        <TalkMiniPopover />
      </Suspense>
    );
  }
  if (overlayMode === "record-overlay") {
    return (
      <Suspense fallback={null}>
        <RecordOverlayPill />
      </Suspense>
    );
  }
  return <MainSpaceApp />;
};
