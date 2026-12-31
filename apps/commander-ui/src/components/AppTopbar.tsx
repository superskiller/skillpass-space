import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Cloud,
  Columns2,
  Columns3,
  GitCompare,
  History,
  Info,
  Layers,
  LifeBuoy,
  Link2,
  MessageCircle,
  Monitor,
  Moon,
  Package,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  X,
} from "lucide-react";
import {
  api,
  getGlobalShortcuts,
  isStoreManagedBuild,
  notifyWebPassOverlay,
  openExternalBrowserUrl,
  setDaemonStoreBuildFlag,
  startSkillPassLogin,
  toggleTalkQuickHub,
  type SyncCoordinatorStatusDto,
} from "../api/client";
import type { BgRecordStatus } from "../utils/whisperDictation";
import { useI18n } from "../i18n/I18nContext";
import { localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import { getLocalizedModuleName, getMobileAppTitlesMap, PASS_MODULE_REGISTRY } from "../pass-sdk";
import {
  ECOSYSTEM_WEB_APPS,
  loadCustomWebApps,
  saveCustomWebApps,
  SpaceDeckDrawer,
  SpaceRingGauge,
  type EcosystemWebApp,
  type MarketplaceRegistryItem,
  type SpaceChromeCapabilities,
  type SpaceDeckTab,
} from "../space-chrome";
import type {
  AppNavHistoryEntry,
  DraftEditEntry,
  UnifiedHistoryState,
} from "../utils/historyAndDrafts";
import { canStepBack, canStepForward } from "../utils/historyAndDrafts";
import { WorldAtlasLogo } from "./WorldAtlasLogo";
import { AppIconBadge } from "../utils/appIcons";
import type {
  CloudPushConflictDto,
  HubTabId,
  NetworkEgressAuditDto,
  NetworkSovereigntyMode,
  ProfileHistoryEntryDto,
  ProfileRegistryDto,
  SkillPassSessionStatusDto,
  SpaceAppId,
  SpaceProfileConfig,
  SpaceQuotaResponseDto,
  SyncDashboardDto,
  UpdateStatusDto,
  VolumeInfo,
  WorkspaceDto,
} from "../types/api";
import { AccountMenu } from "./AccountMenu";
import { SkillPassLogo } from "./SkillPassLogo";
import type { SettingsTab } from "./SettingsModal";
import { APP_VERSION_FALLBACK } from "../utils/appVersion";
import { fmtShortcut } from "../utils/platform";
import { readCachedSovereignty } from "../utils/sovereignty";

const NineDotsIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 15,
  className = "",
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    className={`sp-nine-dot-icon${className ? ` ${className}` : ""}`}
    aria-hidden="true"
  >
    <circle cx="3" cy="3" r="1.45" />
    <circle cx="8" cy="3" r="1.45" />
    <circle cx="13" cy="3" r="1.45" />
    <circle cx="3" cy="8" r="1.45" />
    <circle cx="8" cy="8" r="1.45" />
    <circle cx="13" cy="8" r="1.45" />
    <circle cx="3" cy="13" r="1.45" />
    <circle cx="8" cy="13" r="1.45" />
    <circle cx="13" cy="13" r="1.45" />
  </svg>
);

interface AppTopbarProps {
  isMobile: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  activeApp: SpaceAppId;
  hubTab: HubTabId;
  layoutMode: "dual" | "triple" | "focus";
  syncNav: boolean;
  updateStatus: UpdateStatusDto | null;
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
  installedApps?: string[];
  pinnedWidgets?: string[];
  favoriteApps: SpaceAppId[];
  favoritesByWorkspace: Record<string, SpaceAppId[]>;
  primaryFreeVolume: VolumeInfo | null;
  mountedVolumes?: VolumeInfo[];
  syncSummary: SyncDashboardDto | null;
  profileConfig?: SpaceProfileConfig | null;
  profileHistory?: ProfileHistoryEntryDto[];
  pendingConflict?: CloudPushConflictDto | null;
  syncBusy?: boolean;
  syncCoordStatus?: SyncCoordinatorStatusDto | null;
  bgRecordStatus?: BgRecordStatus | null;
  onBgRecordPauseToggle?: () => void;
  onBgRecordStop?: () => void;
  onBgRecordOpen?: () => void;
  onRunUnifiedSync?: () => void;
  deckRequest?: { tab: SpaceDeckTab; nonce: number } | null;
  onToggleFavoriteApp: (app: SpaceAppId) => void;
  onApplyFavoritePreset?: (apps: SpaceAppId[], label: string) => void;
  onToggleInstalledApp?: (id: string) => void;
  onTogglePinnedWidget?: (id: string) => void;
  onInstallRegistryWorkspace?: (item: MarketplaceRegistryItem) => Promise<void>;
  onReorderFavoriteApps: (fromApp: SpaceAppId, toApp: SpaceAppId) => void;
  onCreateWorkspace: (name: string) => Promise<void> | void;
  onUpdateWorkspace: (
    wsId: string,
    patch: { name: string; description?: string; color?: string }
  ) => Promise<void> | void;
  authStatus: SkillPassSessionStatusDto | null;
  profileRegistry: ProfileRegistryDto | null;
  onSelectApp: (app: SpaceAppId, hubTab?: HubTabId) => void;
  onOpenWebApp?: (app: EcosystemWebApp, mode?: "webpass" | "external") => void;
  onOpenInWebPass?: (url: string, title: string, webAppId?: string) => void;
  onSaveWebWorkspace?: (app: EcosystemWebApp) => void;
  onDeckOpenChange?: (open: boolean) => void;
  uninstalledModules?: string[];
  onToggleUninstallModule?: (moduleId: string) => void;
  navHistory?: UnifiedHistoryState;
  onHistoryBack?: () => void;
  onHistoryForward?: () => void;
  onHistoryJump?: (entry: AppNavHistoryEntry) => void;
  onHistoryUndoDraft?: (edit: DraftEditEntry) => void;
  onChangeLayout: (mode: "dual" | "triple" | "focus") => void;
  onToggleSyncNav: () => void;
  onOpenMultiRename: () => void;
  onOpenCompare: () => void;
  onSelectWorkspace: (ws: WorkspaceDto) => void;
  onOpenPalette: () => void;
  onOpenQuickClipPass?: () => void;
  onOpenVaultSearch: () => void;
  onOpenVaultSkillPass: () => void;
  onOpenStore: () => void;
  onOpenWizard: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenAbout: () => void;
  onOpenHelp: () => void;
  onOpenMobileMenu: () => void;
  onQuickRestartUpdate?: () => void;
  quickUpdateBusy?: boolean;
  quickUpdatePercent?: number | null;
  onAuthChanged: (st: SkillPassSessionStatusDto) => void | Promise<void>;
  onRegistryChanged: (reg: ProfileRegistryDto) => void;
  onProfileLoaded: (cfg: SpaceProfileConfig) => Promise<void>;
  onSaveProfile?: (cfg: SpaceProfileConfig) => Promise<void>;
  onCloudPush?: (cfg: SpaceProfileConfig, opts?: { force?: boolean }) => Promise<void>;
  onCloudPull?: (cfg: SpaceProfileConfig) => Promise<void>;
  onCreateCheckpoint?: (label: string) => Promise<void>;
  onRestoreCheckpoint?: (id: string) => Promise<void>;
  onDeleteCheckpoint?: (id: string) => Promise<void>;
  onRefreshHistory?: () => void;
  onShowToast: (msg: string) => void;
}

const MOBILE_APP_TITLES: Record<SpaceAppId, string> = getMobileAppTitlesMap();

const WS_BADGE_COLORS = [
  "#2563EB",
  "#059669",
  "#EA580C",
  "#7C3AED",
  "#0891B2",
  "#DB2777",
];

function fmtCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** idx;
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function fmtRecClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, "0");
  const rr = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
}

export const AppTopbar: React.FC<AppTopbarProps> = ({
  isMobile,
  theme,
  onToggleTheme,
  activeApp,
  hubTab: _hubTab,
  layoutMode,
  syncNav,
  updateStatus,
  workspaces,
  activeWorkspaceId,
  installedApps = [],
  pinnedWidgets = [],
  favoriteApps,
  favoritesByWorkspace,
  primaryFreeVolume,
  mountedVolumes = [],
  syncSummary,
  profileConfig = null,
  profileHistory = [],
  pendingConflict = null,
  syncBusy = false,
  syncCoordStatus = null,
  bgRecordStatus = null,
  onBgRecordPauseToggle: _onBgRecordPauseToggle,
  onBgRecordStop,
  onBgRecordOpen,
  onRunUnifiedSync: _onRunUnifiedSync,
  deckRequest,
  onToggleFavoriteApp,
  onApplyFavoritePreset,
  onToggleInstalledApp,
  onTogglePinnedWidget,
  onInstallRegistryWorkspace,
  onReorderFavoriteApps: _onReorderFavoriteApps,
  onCreateWorkspace,
  onUpdateWorkspace,
  authStatus,
  profileRegistry,
  onSelectApp,
  onOpenWebApp,
  onOpenInWebPass,
  onSaveWebWorkspace,
  onDeckOpenChange,
  uninstalledModules = [],
  onToggleUninstallModule,
  navHistory,
  onHistoryBack,
  onHistoryForward,
  onHistoryJump,
  onHistoryUndoDraft,
  onChangeLayout,
  onToggleSyncNav,
  onOpenMultiRename,
  onOpenCompare,
  onSelectWorkspace,
  onOpenPalette,
  onOpenQuickClipPass,
  onOpenVaultSearch,
  onOpenVaultSkillPass,
  onOpenStore,
  onOpenWizard,
  onOpenSettings,
  onOpenAbout,
  onOpenHelp,
  onOpenMobileMenu,
  onQuickRestartUpdate,
  quickUpdateBusy = false,
  quickUpdatePercent = null,
  onAuthChanged,
  onRegistryChanged,
  onProfileLoaded,
  onSaveProfile,
  onCloudPush,
  onCloudPull,
  onCreateCheckpoint,
  onRestoreCheckpoint,
  onDeleteCheckpoint,
  onRefreshHistory,
  onShowToast,
}) => {
  const { t, tr, trf } = useI18n();

  const [deckOpen, setDeckOpen] = useState(false);
  const [deckTab, setDeckTab] = useState<SpaceDeckTab>("apps");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [zenStripHidden, setZenStripHidden] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("skillpass-zen-strip") === "true";
    } catch {
      return false;
    }
  });
  const [customWebApps, setCustomWebApps] = useState<EcosystemWebApp[]>(() => loadCustomWebApps());

  const [searchScope, setSearchScope] = useState<"workspace" | "everywhere">("workspace");
  const [creatingWs, setCreatingWs] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [editWsName, setEditWsName] = useState("");
  const [editWsDesc, setEditWsDesc] = useState("");
  const [editWsColor, setEditWsColor] = useState("#2563EB");
  const [spaceQuota, setSpaceQuota] = useState<SpaceQuotaResponseDto | null>(null);
  const [sovMode, setSovMode] = useState<NetworkSovereigntyMode>(
    () => readCachedSovereignty().mode
  );
  const [egressAudit, setEgressAudit] = useState<NetworkEgressAuditDto | null>(null);
  const [talkShortcutHint, setTalkShortcutHint] = useState<string>("Alt+Shift+Space");
  const topbarRef = useRef<HTMLElement | null>(null);
  const spectrumBarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateTopbarBottom = () => {
      const anchor = spectrumBarRef.current ?? topbarRef.current;
      if (!anchor) return;
      const bottom = Math.max(0, Math.round(anchor.getBoundingClientRect().bottom));
      document.documentElement.style.setProperty("--sp-topbar-bottom", `${bottom}px`);
    };
    updateTopbarBottom();
    const rafId = window.requestAnimationFrame(updateTopbarBottom);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(updateTopbarBottom);
      if (topbarRef.current) ro.observe(topbarRef.current);
      if (spectrumBarRef.current) ro.observe(spectrumBarRef.current);
    }
    window.addEventListener("resize", updateTopbarBottom);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", updateTopbarBottom);
    };
  }, [deckOpen, isMobile, zenStripHidden]);

  useEffect(() => {
    void getGlobalShortcuts()
      .then((sc) => setTalkShortcutHint(sc.talk_hub))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const syncSov = () => {
      setSovMode(readCachedSovereignty().mode);
      api
        .getNetworkEgressAudit()
        .then((res) => setEgressAudit(res))
        .catch(() => {});
    };
    syncSov();
    window.addEventListener("skillpass-sovereignty-changed", syncSov);
    return () => window.removeEventListener("skillpass-sovereignty-changed", syncSov);
  }, []);

  useEffect(() => {
    if (!deckRequest) return;
    setDeckTab(deckRequest.tab);
    setDeckOpen((prev) => (prev && deckTab === deckRequest.tab ? false : true));
  }, [deckRequest?.nonce]);

  useEffect(() => {
    onDeckOpenChange?.(deckOpen);
  }, [deckOpen, onDeckOpenChange]);

  useEffect(() => {
    notifyWebPassOverlay("topbar-history", historyOpen);
    return () => {
      notifyWebPassOverlay("topbar-history", false);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (!deckOpen && !historyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDeckOpen(false);
        setHistoryOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deckOpen, historyOpen]);

  useEffect(() => {
    let active = true;
    const loadQuota = async () => {
      if (!authStatus?.authenticated) {
        if (active) setSpaceQuota(null);
        return;
      }
      try {
        const res = await api.spaceQuota();
        if (active) setSpaceQuota(res);
      } catch {
        // Non-blocking header metric
      }
    };
    void loadQuota();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadQuota();
    }, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authStatus?.authenticated, authStatus?.user?.sub]);

  const isTauri = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
  if (typeof updateStatus?.store_managed === "boolean") {
    setDaemonStoreBuildFlag(updateStatus.store_managed);
  }
  const storeMobileRestricted = isStoreManagedBuild();
  const isUpdateStaged = Boolean(
    updateStatus?.update_available &&
      updateStatus?.staged_version &&
      updateStatus?.latest_version &&
      updateStatus.staged_version === updateStatus.latest_version
  );
  const capabilities: SpaceChromeCapabilities = {
    runtime: !isTauri ? "web" : isMobile ? "mobile" : "desktop",
    localDisk: Boolean(isTauri && primaryFreeVolume),
    p2pSync: Boolean(isTauri),
    osClipboard: Boolean(isTauri && !isMobile),
    nativeWebviewPopout: Boolean(isTauri && !isMobile),
    appUpdates: Boolean(isTauri && !storeMobileRestricted),
    storeMobileRestricted,
  };

  const toggleDeckAt = (target: SpaceDeckTab) => {
    if (deckOpen && deckTab === target) {
      setDeckOpen(false);
    } else {
      setDeckTab(target);
      setDeckOpen(true);
    }
  };

  const togglePrimaryDeck = () => {
    if (deckOpen) {
      setDeckOpen(false);
    } else {
      setDeckTab("apps");
      setDeckOpen(true);
    }
  };

  const openWorldAtlas = () => {
    const wa = ECOSYSTEM_WEB_APPS.find((a) => a.id === "eco-worldatlas");
    setDeckOpen(false);
    if (wa && onOpenWebApp) {
      onOpenWebApp(wa, "webpass");
    } else if (onOpenInWebPass) {
      onOpenInWebPass("https://worldatlasofai.com", "WorldAtlasOfAI", "eco-worldatlas");
    } else {
      void openExternalBrowserUrl("https://worldatlasofai.com");
    }
  };

  const handleOpenWebApp = (app: EcosystemWebApp, mode: "webpass" | "external" = "webpass") => {
    if (onOpenWebApp) {
      onOpenWebApp(app, mode);
    } else if (mode === "external") {
      void openExternalBrowserUrl(app.url);
    } else {
      onSelectApp("webpass");
    }
  };

  const cloudQuota = spaceQuota?.connected ? spaceQuota.quota ?? null : null;
  const cloudTotalBytes = cloudQuota?.totalQuotaBytes ?? 0;
  const cloudHasUsed = typeof cloudQuota?.usedBytes === "number";
  const cloudUsedBytes = cloudQuota?.usedBytes ?? 0;
  const cloudUsedPct =
    cloudHasUsed && cloudTotalBytes > 0
      ? Math.min(100, Math.round((cloudUsedBytes / cloudTotalBytes) * 100))
      : null;
  const cloudTokens = cloudTotalBytes > 0 ? Math.round(cloudTotalBytes / (1024 * 1024)) : 0;

  const totalBytes = primaryFreeVolume?.total_bytes ?? 0;
  const freeBytes = primaryFreeVolume?.available_bytes ?? 0;
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const usedPct =
    totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : null;

  const onlinePeers = syncSummary ? syncSummary.peers.filter((p) => p.online).length : 0;
  const totalPeers = syncSummary?.peers.length ?? 0;
  const isCloudSyncOn = Boolean(profileConfig?.sync_mask?.cloud_sync_enabled);
  const spectrumState = pendingConflict
    ? "conflict"
    : syncBusy
      ? "syncing"
      : !authStatus?.authenticated && !isCloudSyncOn
        ? "local"
        : "ready";

  const handleSubmitNewWorkspace = async () => {
    const trimmed = newWsName.trim();
    if (!trimmed) {
      setCreatingWs(false);
      return;
    }
    setCreatingWs(false);
    setNewWsName("");
    await onCreateWorkspace(trimmed);
  };

  const noopAsync = async () => {};
  const fallbackSaveProfile = async (cfg: SpaceProfileConfig) => {
    await api.profileSave(cfg);
    await onProfileLoaded(cfg);
  };

  const activeWorkspaceObj =
    workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0] || null;

  const deckProps = {
    isOpen: deckOpen,
    isMobile,
    activeTab: deckTab,
    onChangeTab: setDeckTab,
    onClose: () => setDeckOpen(false),
    capabilities,
    authStatus,
    activeApp,
    favoriteApps,
    workspaces,
    activeWorkspaceId,
    primaryFreeVolume,
    mountedVolumes,
    syncSummary,
    spaceQuota,
    updateStatus,
    profileConfig,
    profileHistory,
    pendingConflict,
    syncBusy,
    installedApps,
    pinnedWidgets,
    uninstalledModules,
    onToggleUninstallModule,
    onSaveWebWorkspace,
    customWebApps,
    onAddCustomWebApp: (item: EcosystemWebApp) => {
      const next = [item, ...customWebApps];
      setCustomWebApps(next);
      saveCustomWebApps(next);
      onShowToast(trf("{0} — kitűzve", "{0} — pinned", [item.name]));
    },
    onRemoveCustomWebApp: (id: string) => {
      const next = customWebApps.filter((x) => x.id !== id);
      setCustomWebApps(next);
      saveCustomWebApps(next);
    },
    onToggleInstalledApp,
    onTogglePinnedWidget,
    onInstallRegistryWorkspace,
    onSelectApp: (app: SpaceAppId) => onSelectApp(app),
    onSelectWorkspace,
    onCreateWorkspace,
    onToggleFavoriteApp,
    onApplyFavoritePreset,
    onOpenWebApp: handleOpenWebApp,
    onOpenStore,
    onOpenWizard,
    onOpenSettings,
    onOpenHelp,
    onStartLogin: () => {
      void startSkillPassLogin()
        .then(async ({ start, status, opened }) => {
          await onAuthChanged(status);
          if (!opened && start.browser_warning) {
            onShowToast(start.browser_warning);
          } else {
            onShowToast(tr("SkillPass.ID belépés megnyitva...", "Opening login..."));
          }
        })
        .catch((e) => onShowToast(String(e)));
    },
    onSaveProfile: onSaveProfile || fallbackSaveProfile,
    onCloudPush: onCloudPush || noopAsync,
    onCloudPull: onCloudPull || noopAsync,
    onCreateCheckpoint: onCreateCheckpoint || noopAsync,
    onRestoreCheckpoint: onRestoreCheckpoint || noopAsync,
    onDeleteCheckpoint: onDeleteCheckpoint || noopAsync,
    onRefreshHistory: onRefreshHistory || (() => {}),
  };

  const currentVerStr = `v${updateStatus?.current_version || APP_VERSION_FALLBACK}`;
  const hasNewUpdate = Boolean(
    !capabilities.storeMobileRestricted && updateStatus?.update_available
  );
  const activeAppLabel = getLocalizedModuleName(PASS_MODULE_REGISTRY[activeApp], tr);
  const activeMobileAppLabel =
    activeApp === "dashboard"
      ? tr("Áttekintés", "Overview")
      : activeApp === "modelpass"
        ? tr("ModellPass", "ModelPass")
        : MOBILE_APP_TITLES[activeApp] || "SharePass";

  if (isMobile) {
    return (
      <div className="sp-chrome-header" data-sync-state={spectrumState}>
        <header ref={topbarRef} className="app-topbar app-topbar-mobile">
          <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0, flex: 1, overflow: "hidden" }}>
            <div className="sp-brand-logo-col mobile">
              <button
                type="button"
                className={`sp-brand-logo-only${activeApp === "dashboard" ? " is-active" : ""}`}
                data-testid="topbar-logo-home"
                onClick={() => {
                  setDeckOpen(false);
                  onSelectApp("dashboard");
                }}
                title={tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview")}
              >
                <SkillPassLogo size={18} />
              </button>
              <button
                type="button"
                className={`sp-brand-ver-btn ${hasNewUpdate ? "has-update" : ""}`}
                data-testid="topbar-update-badge"
                data-has-update={hasNewUpdate ? "true" : "false"}
                onClick={() => onOpenSettings("updates")}
                title={
                  hasNewUpdate
                    ? trf("Új verzió elérhető: {0} — Kattints a frissítéshez!", "New version available: {0} — Click to update!", [
                        updateStatus?.latest_version || "",
                      ])
                    : tr("Verzió és frissítések megnyitása", "Open version & update manager")
                }
              >
                <span>{currentVerStr}</span>
                {hasNewUpdate && <span className="sp-brand-ver-alert">{"!"}</span>}
              </button>
            </div>
            <button
              type="button"
              className="eco-brand-trigger mobile"
              data-testid="topbar-app-switcher"
              onClick={togglePrimaryDeck}
              title={deckOpen ? tr("Menü bezárása", "Close menu") : tr("Alkalmazásváltó megnyitása", "Open app switcher")}
            >
              <NineDotsIcon size={13} />
              <strong>{activeMobileAppLabel}</strong>
              {authStatus?.authenticated && (
                <span
                  className="auth-pill-dot online"
                  title={authStatus.user?.email || "SkillPass.ID"}
                />
              )}
              <ChevronDown size={14} className={`eco-brand-chev ${deckOpen ? "open" : ""}`} />
            </button>
            {activeWorkspaceObj && (
              <button
                type="button"
                className="sp-mobile-ws-pill"
                data-mobile-workspace-switcher
                onClick={() => toggleDeckAt("apps")}
                title={trf("Munkatér: {0}", "Workspace: {0}", [activeWorkspaceObj.name])}
                style={{ minWidth: 0 }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    background: activeWorkspaceObj.color || "#2563EB",
                    flexShrink: 0,
                  }}
                />
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {activeWorkspaceObj.name}
                </span>
                <ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.75 }} />
              </button>
            )}
          </div>

          <div className="mobile-topbar-btns">
            <button
              type="button"
              className={`icon-btn sp-mobile-ring-btn ${sovMode === "local_only" ? "is-offline-locked" : ""}`}
              onClick={() => toggleDeckAt(pendingConflict ? "sync" : "storage")}
              title={
                sovMode === "local_only"
                  ? tr("Offline Pajzs aktív (0 külső internet) · Space Deck", "Offline Shield Active (0 internet) · Space Deck")
                  : tr("Tárhely, Szinkron & Space Deck", "Storage, Sync & Deck")
              }
              aria-label="Space Deck"
            >
              <SpaceRingGauge
                variant={authStatus?.authenticated ? "cloud" : "local"}
                pct={authStatus?.authenticated ? cloudUsedPct : usedPct}
                freeBytes={freeBytes}
                size="mini"
              />
            </button>
            <button
              className="icon-btn"
              onClick={onOpenVaultSearch}
              aria-label={t("shell.search")}
              title={t("shell.search")}
            >
              <Search size={18} />
            </button>
            <button
              type="button"
              className="icon-btn sp-worldatlas-btn mobile"
              data-testid="topbar-worldatlas-btn"
              onClick={openWorldAtlas}
              title={tr("WorldAtlasOfAI megnyitása (WebPass)", "Open WorldAtlasOfAI (WebPass)")}
              aria-label="WorldAtlasOfAI"
            >
              <WorldAtlasLogo size={18} />
            </button>
            <AccountMenu
              isMobile
              authStatus={authStatus}
              profileRegistry={profileRegistry}
              onAuthChanged={async (st) => {
                await onAuthChanged(st);
                const reg = await api.listProfiles().catch(() => null);
                if (reg) onRegistryChanged(reg);
              }}
              onRegistryChanged={onRegistryChanged}
              onProfileLoaded={onProfileLoaded}
              onOpenHelp={onOpenMobileMenu}
              onOpenProjectPass={() => onSelectApp("projectpass")}
              onOpenAccountSettings={() => onOpenSettings("profile")}
              onOpenFullAuthView={onOpenVaultSkillPass}
              onOpenInWebPass={onOpenInWebPass}
              onShowToast={onShowToast}
            />
          </div>
        </header>
        <div
          ref={spectrumBarRef}
          className="sp-spectrum-bar"
          data-testid="topbar-spectrum-bar"
          data-state={spectrumState}
          aria-hidden="true"
        />
        <SpaceDeckDrawer {...deckProps} />
      </div>
    );
  }

  return (
    <div className="sp-chrome-header" data-sync-state={spectrumState}>
      {/* Row 1: Unified Space Header (Empty background stays OS window drag zone) */}
      <header ref={topbarRef} className="app-topbar" data-tauri-drag-region>
        <div className="app-brand">
          <div className="sp-brand-logo-col">
            <button
              type="button"
              className={`sp-brand-logo-only${activeApp === "dashboard" ? " is-active" : ""}`}
              data-testid="topbar-logo-home"
              onClick={() => {
                setDeckOpen(false);
                onSelectApp("dashboard");
              }}
              title={tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview")}
            >
              <SkillPassLogo size={20} />
            </button>
            <button
              type="button"
              className={`sp-brand-ver-btn ${hasNewUpdate ? "has-update" : ""}`}
              data-testid="topbar-update-badge"
              data-has-update={hasNewUpdate ? "true" : "false"}
              onClick={() => onOpenSettings("updates")}
              title={
                hasNewUpdate
                  ? trf("Új verzió elérhető: {0} — Kattints a frissítéshez!", "New version available: {0} — Click to update!", [
                      updateStatus?.latest_version || "",
                    ])
                  : tr("Telepített verzió és frissítések kezelése", "Open version & update manager")
              }
            >
              <span>{currentVerStr}</span>
              {hasNewUpdate && <span className="sp-brand-ver-alert">{"!"}</span>}
            </button>
          </div>
          <button
            type="button"
            className={`eco-brand-trigger ${deckOpen ? "active" : ""}`}
            data-testid="topbar-app-switcher"
            onClick={togglePrimaryDeck}
            aria-expanded={deckOpen}
            title={
              deckOpen
                ? tr("Felső legördülő sáv bezárása", "Close top Space Deck")
                : tr("Ökoszisztéma, Appok & WebPass (Space Deck)", "Ecosystem, Apps & WebPass (Space Deck)")
            }
          >
            <NineDotsIcon size={15} />
            <span className="eco-brand-title">{t("app.title")}</span>
            <span className="sp-header-app-chip">{activeAppLabel}</span>
            <ChevronDown size={13} className={`eco-brand-chev ${deckOpen ? "open" : ""}`} />
          </button>

          {navHistory && (
            <div className="sp-history-nav-wrap" style={{ position: "relative" }}>
              <div className="sp-history-nav-group">
                <button
                  type="button"
                  className="sp-history-btn"
                  data-testid="topbar-history-back"
                  disabled={!canStepBack(navHistory)}
                  onClick={() => onHistoryBack?.()}
                  title={
                    navHistory.undoDrafts.length > 0
                      ? trf("Visszavonás: {0}", "Undo: {0}", [
                          navHistory.undoDrafts[navHistory.undoDrafts.length - 1].label,
                        ])
                      : tr("Vissza az előző alkalmazáshoz", "Back to previous app")
                  }
                  aria-label={tr("Vissza / Visszavonás", "Back / Undo")}
                >
                  <ArrowLeft size={14} />
                </button>
                <button
                  type="button"
                  className="sp-history-btn"
                  data-testid="topbar-history-forward"
                  disabled={!canStepForward(navHistory)}
                  onClick={() => onHistoryForward?.()}
                  title={
                    navHistory.redoDrafts.length > 0
                      ? trf("Újra: {0}", "Redo: {0}", [
                          navHistory.redoDrafts[navHistory.redoDrafts.length - 1].label,
                        ])
                      : tr("Előre a következő alkalmazáshoz", "Forward to next app")
                  }
                  aria-label={tr("Előre / Újra", "Forward / Redo")}
                >
                  <ArrowRight size={14} />
                </button>
                <button
                  type="button"
                  className={`sp-history-btn sp-history-chev${historyOpen ? " active" : ""}`}
                  data-testid="topbar-history-dropdown"
                  onClick={() => setHistoryOpen((o) => !o)}
                  title={tr("Előzmények & piszkozatok", "History & auto-drafts")}
                  aria-label={tr("Előzmények", "History")}
                  aria-expanded={historyOpen}
                >
                  <ChevronDown size={11} />
                </button>
              </div>
              {historyOpen && (
                <div className="sp-popup sp-history-popover" role="dialog">
                  <div className="sp-popup-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <History size={14} />
                      <strong>{tr("Előzmények & Piszkozatok", "History & Drafts")}</strong>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setHistoryOpen(false)}
                      aria-label={tr("Bezárás", "Close")}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="sp-history-draft-banner">
                    <Check size={12} color="#059669" />
                    <span>
                      {tr(
                        "Automatikus piszkozatmentés aktív",
                        "Auto-draft saving active"
                      )}
                    </span>
                  </div>
                  {navHistory.undoDrafts.length > 0 && (
                    <div className="sp-history-sec">
                      <div className="sp-history-sec-lbl">
                        {tr("Visszavonható módosítások", "Undoable edits")}
                      </div>
                      {navHistory.undoDrafts
                        .slice(-4)
                        .reverse()
                        .map((ed) => (
                          <button
                            key={ed.id}
                            type="button"
                            className="sp-history-row"
                            onClick={() => {
                              onHistoryUndoDraft?.(ed);
                              setHistoryOpen(false);
                            }}
                          >
                            <RefreshCw size={12} />
                            <span className="truncate">{ed.label}</span>
                          </button>
                        ))}
                    </div>
                  )}
                  <div className="sp-history-sec">
                    <div className="sp-history-sec-lbl">
                      {tr("Megnyitott appok", "Opened apps")}
                    </div>
                    {navHistory.navEntries.length === 0 ? (
                      <div className="muted-sm" style={{ padding: "6px 8px" }}>
                        {tr("Még nincs előzmény.", "No history yet.")}
                      </div>
                    ) : (
                      [...navHistory.navEntries]
                        .map((ent, origIdx) => ({ ent, origIdx }))
                        .reverse()
                        .slice(0, 10)
                        .map(({ ent, origIdx }) => {
                          const isCur = origIdx === navHistory.navIndex;
                          return (
                            <button
                              key={ent.id}
                              type="button"
                              className={`sp-history-row${isCur ? " current" : ""}`}
                              onClick={() => {
                                onHistoryJump?.(ent);
                                setHistoryOpen(false);
                              }}
                            >
                              <AppIconBadge appId={ent.appId as SpaceAppId} size="xs" />
                              <span className="truncate">{ent.label}</span>
                              {isCur && <Check size={12} className="sp-history-cur-ico" />}
                            </button>
                          );
                        })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {hasNewUpdate && !storeMobileRestricted && onQuickRestartUpdate && (
            <button
              type="button"
              className={`sp-restart-update-pill${isUpdateStaged ? " ready" : ""}`}
              disabled={quickUpdateBusy}
              onClick={onQuickRestartUpdate}
              title={
                isUpdateStaged
                  ? trf(
                      "Az új verzió ({0}) előkészítve és SHA-256 ellenőrizve. Kattints az azonnali frissítéshez és újraindításhoz!",
                      "Update ({0}) is staged & SHA-256 verified. Click for 1-click update & restart!",
                      [updateStatus?.latest_version || ""]
                    )
                  : trf(
                      "1 kattintásos frissítés és újraindítás ({0})",
                      "1-click update & restart ({0})",
                      [updateStatus?.latest_version || ""]
                    )
              }
            >
              {quickUpdateBusy ? (
                <>
                  <RefreshCw size={12} className="spin" />
                  <span>
                    {typeof quickUpdatePercent === "number" && quickUpdatePercent > 0
                      ? `${Math.round(quickUpdatePercent)}%`
                      : tr("Frissítés…", "Updating…")}
                  </span>
                </>
              ) : isUpdateStaged ? (
                <>
                  <span className="sp-restart-label-full">
                    {tr("Újraindítás a frissítéshez →", "Restart to Update →")}
                  </span>
                  <span className="sp-restart-label-short">
                    {tr("Újraindítás →", "Update →")}
                  </span>
                </>
              ) : (
                <>
                  <span className="sp-restart-label-full">
                    {trf("Frissítés ({0}) →", "Update ({0}) →", [
                      updateStatus?.latest_version || "",
                    ])}
                  </span>
                  <span className="sp-restart-label-short">{tr("Frissítés →", "Update →")}</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Center Unified Search Bar */}
        <div className="sp-search-pill">
          <button
            type="button"
            className="sp-search-trigger"
            onClick={() => (searchScope === "everywhere" ? onOpenVaultSearch() : onOpenPalette())}
            title={
              searchScope === "everywhere"
                ? tr("Keresés mindenhol (Vault)", "Search everywhere (Vault)")
                : trf("Gyors parancs & munkatér keresés ({0})", "Command & workspace search ({0})", [fmtShortcut("Ctrl+K")])
            }
          >
            <Search size={14} />
            <span>{trf("Keresés ({0})", "Search ({0})", [fmtShortcut("Ctrl+K")])}</span>
          </button>

          <div className="sp-search-scope">
            <button
              type="button"
              className={`sp-search-scope-btn ${searchScope === "workspace" ? "active" : ""}`}
              onClick={() => {
                setSearchScope("workspace");
                onOpenPalette();
              }}
            >
              {tr("Ez a munkatér", "This workspace")}
            </button>
            <button
              type="button"
              className={`sp-search-scope-btn ${searchScope === "everywhere" ? "active" : ""}`}
              onClick={() => {
                setSearchScope("everywhere");
                onOpenVaultSearch();
              }}
            >
              {tr("Mindenhol", "Everywhere")}
            </button>
          </div>

          <kbd className="sp-search-kbd">{fmtShortcut("Ctrl+K")}</kbd>
        </div>

        {/* Right Compact Ring Gauges + Activation Sync Pill + Utilities */}
        <div className="sp-topbar-right">
          {bgRecordStatus?.active && (
            <div
              className="sp-topbar-rec-pill"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 6px",
                borderRadius: 999,
                border: "1px solid rgba(220, 38, 38, 0.35)",
                background: bgRecordStatus.paused
                  ? "rgba(245, 158, 11, 0.14)"
                  : "rgba(220, 38, 38, 0.12)",
                color: bgRecordStatus.paused ? "#B45309" : "#DC2626",
                fontSize: 11,
                fontWeight: 700,
                lineHeight: 1.2,
                flexShrink: 0,
                whiteSpace: "nowrap",
              }}
              data-testid="topbar-rec-pill"
            >
              <button
                type="button"
                onClick={() => onBgRecordOpen?.()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  border: "none",
                  background: "transparent",
                  color: "inherit",
                  padding: 0,
                  cursor: "pointer",
                  font: "inherit",
                }}
                title={trf(
                  "Háttérben futó felvétel ({0} szakasz) — kattints a megnyitáshoz",
                  "Background recording ({0} chunks) — click to open",
                  [bgRecordStatus.chunkCount || 1]
                )}
              >
                <Radio size={11} className={bgRecordStatus.paused ? "" : "spin"} />
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {bgRecordStatus.paused ? "II" : "REC"} {fmtRecClock(bgRecordStatus.elapsedSec)}
                </span>
              </button>
              {onBgRecordStop && (
                <button
                  type="button"
                  onClick={() => onBgRecordStop()}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    border: "none",
                    background: "rgba(220, 38, 38, 0.16)",
                    color: "#DC2626",
                    borderRadius: 999,
                    width: 16,
                    height: 16,
                    padding: 0,
                    cursor: "pointer",
                  }}
                  title={tr("Felvétel leállítása", "Stop recording")}
                  aria-label={tr("Felvétel leállítása", "Stop recording")}
                >
                  <Square size={8} fill="currentColor" />
                </button>
              )}
            </div>
          )}

          {/* Compact Dual SVG Ring Capsule */}
          <button
            type="button"
            className={`sp-rings-capsule ${deckOpen && deckTab === "storage" ? "active" : ""}`}
            onClick={() => toggleDeckAt("storage")}
            aria-expanded={deckOpen && deckTab === "storage"}
            title={trf(
              "{0}Felhő: {1} — Kattints a részletekért",
              "{0}Cloud: {1} — Click for details",
              [
                primaryFreeVolume
                  ? trf(
                      "{0}: {1} / {2} ({3}% használt) · ",
                      "{0}: {1} / {2} ({3}% used) · ",
                      [
                        primaryFreeVolume.label,
                        fmtCompactBytes(usedBytes),
                        fmtCompactBytes(totalBytes),
                        usedPct ?? 0,
                      ]
                    )
                  : "",
                cloudHasUsed
                  ? `${fmtCompactBytes(cloudUsedBytes)} / ${fmtCompactBytes(cloudTotalBytes)}`
                  : trf("{0} Token", "{0} Tokens", [cloudTokens]),
              ]
            )}
          >
            {capabilities.localDisk && totalBytes > 0 && (
              <SpaceRingGauge
                variant="local"
                pct={usedPct}
                freeBytes={freeBytes}
                size="compact"
              />
            )}
            <SpaceRingGauge
              variant="cloud"
              pct={cloudUsedPct}
              size="compact"
            />
          </button>

          {/* Stateful Sync & Offline Shield Pill */}
          {sovMode === "local_only" ? (
            <button
              type="button"
              className="sp-sync-pill offline-shield"
              data-testid="topbar-offline-shield"
              onClick={() => onOpenSettings("general")}
              title={trf(
                "Teljes Offline / Air-Gapped mód aktív (0 külső internet · blokkolt hívások: {0}). Kattints a hálózati beállításokhoz.",
                "Offline / Air-Gapped mode active (0 internet traffic · blocked: {0}). Click for network settings.",
                [egressAudit?.blocked_count ?? 0]
              )}
            >
              <ShieldCheck size={13} />
              <span className="sp-sync-label">
                {tr("Offline · 0 B", "Offline · 0 B")}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className={`sp-sync-pill ${
                pendingConflict || syncCoordStatus?.phase === "error" || syncCoordStatus?.phase === "zk_locked"
                  ? "conflict"
                  : !authStatus?.authenticated
                    ? "nudge sp-cta-glow"
                    : !isCloudSyncOn
                      ? "setup"
                      : "online"
              }`}
              onClick={() => toggleDeckAt("sync")}
              aria-expanded={deckOpen && deckTab === "sync"}
              title={
                syncCoordStatus?.phase === "error" && syncCoordStatus.last_error
                  ? trf("Szinkron hiba: {0}", "Sync error: {0}", [syncCoordStatus.last_error])
                  : syncCoordStatus?.phase === "zk_locked"
                    ? tr("A Zero-Knowledge trezor zárolva van a szinkronhoz.", "Zero-Knowledge vault is locked for sync.")
                    : syncCoordStatus?.phase === "offline_queued"
                      ? trf("Offline sorban áll: {0} módosítás", "Offline queued: {0} changes", [syncCoordStatus.pending_changes])
                      : tr("SkillPass Space Szinkron, Beállítások & Git Verzióelőzmények", "SkillPass Space Sync & Version History")
              }
            >
              {syncCoordStatus?.phase === "syncing" || syncBusy ? (
                <RefreshCw size={13} className="spin" />
              ) : pendingConflict || syncCoordStatus?.phase === "error" || syncCoordStatus?.phase === "zk_locked" ? (
                <AlertTriangle size={13} />
              ) : authStatus?.authenticated && isCloudSyncOn ? (
                <Monitor size={13} />
              ) : (
                <Cloud size={13} />
              )}
              <span className="sp-sync-label">
                {pendingConflict
                  ? tr("Ütközés!", "Conflict")
                  : syncCoordStatus?.phase === "zk_locked"
                    ? tr("ZK zárolva", "ZK locked")
                    : syncCoordStatus?.phase === "error"
                      ? tr("Szinkron hiba", "Sync error")
                      : syncCoordStatus?.phase === "offline_queued"
                        ? trf("Sorban: {0}", "Queued: {0}", [syncCoordStatus.pending_changes])
                        : !authStatus?.authenticated
                          ? "SkillPass.ID"
                          : !isCloudSyncOn
                            ? tr("Szinkron", "Setup Sync")
                            : totalPeers > 0
                              ? trf("Gépek: {0} online ({1})", "Devices: {0} online ({1})", [
                                  onlinePeers,
                                  totalPeers,
                                ])
                              : tr("1 gép · Szinkron", "1 device · Synced")}
              </span>
              {Boolean(syncCoordStatus && syncCoordStatus.pending_changes > 0 && syncCoordStatus.phase !== "offline_queued") && (
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    background: "#F59E0B",
                    flexShrink: 0,
                  }}
                  title={trf("{0} függő módosítás", "{0} pending changes", [syncCoordStatus?.pending_changes ?? 0])}
                />
              )}
            </button>
          )}

          {capabilities.runtime === "desktop" && (
            <button
              type="button"
              className="icon-btn sp-header-icon-btn"
              onClick={() => void toggleTalkQuickHub("chat")}
              title={trf(
                "TalkPass Lebegő Space Dock & Mini-Chat ({0})",
                "TalkPass Floating Space Dock & Mini-Chat ({0})",
                [talkShortcutHint]
              )}
              aria-label={tr("TalkPass Lebegő Space Dock", "TalkPass Floating Space Dock")}
            >
              <MessageCircle size={15} />
            </button>
          )}

          {capabilities.osClipboard && onOpenQuickClipPass && (
            <button
              type="button"
              className="icon-btn sp-header-icon-btn"
              onClick={onOpenQuickClipPass}
              title={trf("ClipPass Gyorsvezérlő ({0})", "ClipPass Quick Controller ({0})", [fmtShortcut("Ctrl+Shift+V")])}
              aria-label="ClipPass"
            >
              <Clipboard size={15} />
            </button>
          )}

          <button
            type="button"
            className="icon-btn sp-header-icon-btn sp-theme-btn"
            onClick={onToggleTheme}
            aria-label={tr("Téma váltás", "Toggle theme")}
            title={
              theme === "dark"
                ? tr("Világos mód", "Light Mode")
                : tr("Sötét mód", "Dark Mode")
            }
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            type="button"
            className={`icon-btn sp-header-icon-btn ${sovMode === "local_only" ? "active" : ""}`}
            data-testid="topbar-security-btn"
            onClick={() => onOpenSettings("security")}
            title={
              sovMode === "local_only"
                ? tr("Hálózati Pajzs: Teljes Offline (LAN/VPN)", "Network Shield: Full Offline (LAN/VPN)")
                : sovMode === "custom_self_hosted"
                ? tr("Hálózati Pajzs: Saját szerver (BYO)", "Network Shield: Self-Hosted (BYO)")
                : sovMode === "standard"
                ? tr("Hálózati Pajzs: Nyílt / Big-Tech átjárhatóság", "Network Shield: Public Interop")
                : tr("Hálózati Pajzs & Adatvédelem megnyitása", "Open Network Shield & Privacy")
            }
            aria-label={tr("Hálózati szuverenitás és offline pajzs", "Network sovereignty and offline shield")}
          >
            <ShieldCheck size={15} />
          </button>

          <button
            type="button"
            className="icon-btn sp-header-icon-btn"
            data-testid="topbar-settings-btn"
            onClick={() => onOpenSettings("general")}
            title={t("topbar.settings")}
            aria-label={t("topbar.settings")}
          >
            <Settings size={15} />
          </button>

          <button
            type="button"
            className="icon-btn sp-worldatlas-btn"
            data-testid="topbar-worldatlas-btn"
            onClick={openWorldAtlas}
            title={tr("WorldAtlasOfAI megnyitása (WebPass)", "Open WorldAtlasOfAI (WebPass)")}
            aria-label="WorldAtlasOfAI"
          >
            <WorldAtlasLogo size={20} />
          </button>

          <AccountMenu
            authStatus={authStatus}
            profileRegistry={profileRegistry}
            updateStatus={updateStatus}
            onOpenUpdates={() => onOpenSettings("updates")}
            onAuthChanged={async (st) => {
              await onAuthChanged(st);
              const reg = await api.listProfiles().catch(() => null);
              if (reg) onRegistryChanged(reg);
            }}
            onRegistryChanged={onRegistryChanged}
            onProfileLoaded={onProfileLoaded}
            onOpenHelp={onOpenHelp}
            onOpenProjectPass={() => onSelectApp("projectpass")}
            onOpenAccountSettings={() => onOpenSettings("profile")}
            onOpenFullAuthView={onOpenVaultSkillPass}
            onOpenInWebPass={onOpenInWebPass}
            onShowToast={onShowToast}
          />
        </div>
      </header>

      {/* Always-visible Spectrum Ribbon + Expandable Space Control Deck underneath */}
      <div
        ref={spectrumBarRef}
        className="sp-spectrum-bar"
        data-testid="topbar-spectrum-bar"
        data-state={spectrumState}
        aria-hidden="true"
      />
      <SpaceDeckDrawer {...deckProps} />

      {/* Row 2: Slim Workspace Strip & Contextual Actions (Collapsible via Zen toggle) */}
      {!zenStripHidden && (
        <div className="sp-workspace-bar" style={{ position: "relative" }}>
          <div className="sp-ws-strip">
            {workspaces.map((ws, idx) => {
              const isActive = ws.id === activeWorkspaceId;
              const badgeColor = ws.color || WS_BADGE_COLORS[idx % WS_BADGE_COLORS.length];
              const favCount = favoritesByWorkspace[ws.id]?.length ?? 6;
              const localizedWs = localizeBuiltinWorkspaceName(ws.name, tr);
              const initial = (localizedWs.trim()[0] || "W").toUpperCase();
              const openWsEdit = () => {
                setEditingWsId(ws.id);
                setEditWsName(ws.name);
                setEditWsDesc(ws.description || "");
                setEditWsColor(ws.color || WS_BADGE_COLORS[idx % WS_BADGE_COLORS.length]);
              };
              return (
                <div key={ws.id} className={`sp-ws-tab-wrap ${isActive ? "active" : ""}`}>
                  <button
                    type="button"
                    className={`sp-ws-tab ${isActive ? "active" : ""}`}
                    onClick={() => onSelectWorkspace(ws)}
                    onDoubleClick={openWsEdit}
                    title={
                      ws.description
                        ? `${ws.description} (${tr("Dupla katt: szerkesztés", "Double-click to edit")})`
                        : `${localizeBuiltinWorkspaceName(ws.name, tr)} (${tr("Dupla katt: szerkesztés", "Double-click to edit")})`
                    }
                  >
                    <span className="sp-ws-badge" style={{ background: badgeColor }}>
                      {idx === 0 || ws.id === "default" ? <Layers size={11} /> : initial}
                    </span>
                    <span className="sp-ws-name">{localizeBuiltinWorkspaceName(ws.name, tr)}</span>
                    <span className="sp-ws-app-tag">
                      {favCount} {tr("app", "apps")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sp-ws-edit-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (editingWsId === ws.id) {
                        setEditingWsId(null);
                      } else {
                        openWsEdit();
                      }
                    }}
                    title={tr("Munkatér szerkesztése", "Edit workspace")}
                  >
                    <Pencil size={11} />
                  </button>
                </div>
              );
            })}

          </div>

          <div className="sp-ws-pinned-actions">
            {creatingWs ? (
              <form
                className="sp-ws-inline-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSubmitNewWorkspace();
                }}
              >
                <input
                  type="text"
                  className="sp-ws-inline-input"
                  autoFocus
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setCreatingWs(false);
                      setNewWsName("");
                    }
                  }}
                  placeholder={tr("Munkatér neve...", "Workspace name...")}
                />
                <button type="submit" className="icon-btn" title={tr("Létrehozás", "Create")}>
                  <Check size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setCreatingWs(false);
                    setNewWsName("");
                  }}
                >
                  <X size={13} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="sp-ws-add-btn"
                onClick={() => setCreatingWs(true)}
              >
                <Plus size={12} />
                <span>{tr("Új munkatér", "New workspace")}</span>
              </button>
            )}

            <button
              type="button"
              className="sp-ws-manage-btn"
              onClick={() => toggleDeckAt("marketplace")}
              title={tr("Marketplace & Munkaterek", "Marketplace & Workspaces")}
            >
              <SlidersHorizontal size={12} />
              <span>{tr("Modulok", "Modules")}</span>
            </button>
          </div>

          <div className="sp-ws-right">
            {activeApp === "filepass" && (
              <>
                <div className="seg-group" title={tr("Elrendezés", "Layout")}>
                  <button
                    className={`seg-btn ${layoutMode === "dual" ? "active" : ""}`}
                    onClick={() => onChangeLayout("dual")}
                    title={t("layout.dual")}
                  >
                    <Columns2 size={13} />
                  </button>
                  <button
                    className={`seg-btn ${layoutMode === "triple" ? "active" : ""}`}
                    onClick={() => onChangeLayout("triple")}
                    title={t("layout.triple")}
                  >
                    <Columns3 size={13} />
                  </button>
                  <button
                    className={`seg-btn ${layoutMode === "focus" ? "active" : ""}`}
                    onClick={() => onChangeLayout("focus")}
                    title={t("layout.focus")}
                  >
                    <Square size={12} />
                  </button>
                </div>

                <button
                  className={`btn-sm ${syncNav ? "primary" : ""}`}
                  onClick={onToggleSyncNav}
                  title={t("nav.sync_nav")}
                >
                  <Link2 size={13} />
                </button>

                <button className="btn-sm" onClick={onOpenMultiRename} title={t("ops.rename")}>
                  <Sparkles size={13} />
                  <span className="topbar-compact-label">{t("ops.rename")}</span>
                </button>

                <button
                  className="btn-sm"
                  onClick={onOpenCompare}
                  title={`${t("ops.compare")} (Ctrl+Shift+D)`}
                >
                  <GitCompare size={13} />
                  <span className="topbar-compact-label">{tr("Összehasonlítás", "Diff")}</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="icon-btn"
              onClick={() => toggleDeckAt("marketplace")}
              title={t("topbar.store")}
            >
              <Package size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenWizard}
              title={t("topbar.wizard")}
            >
              <Sparkles size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void openExternalBrowserUrl("https://app.skillpass.space/tamogatas/")}
              title={tr("SkillPass Támogatás", "SkillPass Support")}
            >
              <LifeBuoy size={14} />
            </button>
            <button type="button" className="icon-btn" onClick={onOpenAbout} title={t("topbar.about")}>
              <Info size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setZenStripHidden(true);
                try {
                  window.localStorage.setItem("skillpass-zen-strip", "true");
                } catch {
                  // ignore
                }
              }}
              title={tr("Munkatér sáv elrejtése (Zen mód)", "Hide workspace bar (Zen)")}
            >
              <ChevronUp size={13} />
            </button>
          </div>

          {editingWsId && (
            <form
              className="sp-ws-edit-popover"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editWsName.trim()) return;
                const targetId = editingWsId;
                setEditingWsId(null);
                await onUpdateWorkspace(targetId, {
                  name: editWsName.trim(),
                  description: editWsDesc.trim(),
                  color: editWsColor,
                });
              }}
            >
              <span className="sp-ws-edit-title">
                {tr("Munkatér szerkesztése:", "Edit Workspace:")}
              </span>
              <input
                type="text"
                className="filter-input"
                style={{ minWidth: 160 }}
                value={editWsName}
                onChange={(e) => setEditWsName(e.target.value)}
                placeholder={tr("Munkatér neve...", "Workspace name...")}
                autoFocus
              />
              <input
                type="text"
                className="filter-input"
                style={{ minWidth: 180, flex: "1 1 180px" }}
                value={editWsDesc}
                onChange={(e) => setEditWsDesc(e.target.value)}
                placeholder={tr("Rövid leírás...", "Short description...")}
              />
              <div className="sp-ws-color-row">
                {WS_BADGE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`sp-ws-color-dot ${editWsColor.toUpperCase() === c ? "active" : ""}`}
                    style={{ background: c }}
                    onClick={() => setEditWsColor(c)}
                    title={c}
                  />
                ))}
              </div>
              <button type="submit" className="btn-sm primary" disabled={!editWsName.trim()}>
                <Check size={12} /> {tr("Mentés", "Save")}
              </button>
              <button type="button" className="btn-sm" onClick={() => setEditingWsId(null)}>
                <X size={12} />
              </button>
            </form>
          )}
        </div>
      )}

      {zenStripHidden && (
        <button
          type="button"
          className="sp-zen-restore-pill"
          onClick={() => {
            setZenStripHidden(false);
            try {
              window.localStorage.setItem("skillpass-zen-strip", "false");
            } catch {
              // ignore
            }
          }}
          title={tr("Munkatér sáv visszakapcsolása", "Show workspace bar")}
        >
          <ChevronDown size={11} />
          <span>
            {(() => {
              const activeWs = workspaces.find((w) => w.id === activeWorkspaceId);
              return activeWs ? localizeBuiltinWorkspaceName(activeWs.name, tr) : tr("Munkatér", "Workspace");
            })()}
          </span>
        </button>
      )}
    </div>
  );
};
