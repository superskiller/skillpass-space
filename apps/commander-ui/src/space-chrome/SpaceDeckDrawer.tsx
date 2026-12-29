import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  Cloud,
  Code2,
  Coins,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  HelpCircle,
  Layers,
  Lock,
  Package,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  api,
  type GovConnectorStatusDto,
  type ModuleEntitlementsRespDto,
} from "../api/client";
import { SkillPassLogo } from "../components/SkillPassLogo";
import { CORE_UNREMOVABLE_MODULES, isModuleInstalledOnMachine } from "../utils/historyAndDrafts";
import { STORE_CATALOG, type StoreItemKind } from "../components/StoreModal";
import type { SettingsTab } from "../components/SettingsModal";
import { localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import { useI18n } from "../i18n/I18nContext";
import {
  getLocalizedModuleName,
  isGovernanceCompanionApp,
  PASS_MODULE_REGISTRY,
} from "../pass-sdk";
import { APP_VERSION_FALLBACK } from "../utils/appVersion";
import { AppIconBadge } from "../utils/appIcons";
import type {
  CloudPushConflictDto,
  CompanionAppDto,
  ProfileHistoryEntryDto,
  SkillPassSessionStatusDto,
  SpaceAppId,
  SpaceProfileConfig,
  SpaceQuotaResponseDto,
  SyncDashboardDto,
  UpdateStatusDto,
  VolumeInfo,
  WorkspaceDto,
} from "../types/api";
import {
  ECOSYSTEM_WEB_APPS,
  ECOSYSTEM_WEBSHOPS,
  fetchLiveMarketplaceRegistryWithMeta,
  loadDevMarketplaceItems,
  normalizeWebUrlInput,
  resolveVerifiedUserTier,
  saveDevMarketplaceItems,
  type MarketplaceRegistryItem,
} from "./ecosystemCatalog";
import { SpaceRingGauge } from "./SpaceRingGauge";
import { SpaceSyncCenter } from "./SpaceSyncCenter";
import type {
  DevPluginManifestPreview,
  EcosystemWebApp,
  SpaceChromeCapabilities,
  SpaceDeckTab,
} from "./types";

interface SpaceDeckDrawerProps {
  isOpen: boolean;
  isMobile: boolean;
  activeTab: SpaceDeckTab;
  onChangeTab: (tab: SpaceDeckTab) => void;
  onClose: () => void;
  capabilities: SpaceChromeCapabilities;
  authStatus: SkillPassSessionStatusDto | null;
  activeApp: SpaceAppId;
  favoriteApps: SpaceAppId[];
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
  primaryFreeVolume: VolumeInfo | null;
  mountedVolumes: VolumeInfo[];
  syncSummary: SyncDashboardDto | null;
  spaceQuota: SpaceQuotaResponseDto | null;
  updateStatus: UpdateStatusDto | null;
  profileConfig: SpaceProfileConfig | null;
  profileHistory: ProfileHistoryEntryDto[];
  pendingConflict: CloudPushConflictDto | null;
  syncBusy: boolean;
  installedApps?: string[];
  pinnedWidgets?: string[];
  uninstalledModules?: string[];
  onToggleUninstallModule?: (moduleId: string) => void;
  onSaveWebWorkspace?: (app: EcosystemWebApp) => void;
  customWebApps: EcosystemWebApp[];
  onAddCustomWebApp: (item: EcosystemWebApp) => void;
  onRemoveCustomWebApp: (id: string) => void;
  onToggleInstalledApp?: (id: string) => void;
  onTogglePinnedWidget?: (id: string) => void;
  onInstallRegistryWorkspace?: (item: MarketplaceRegistryItem) => Promise<void>;
  onSelectApp: (app: SpaceAppId) => void;
  onSelectWorkspace: (ws: WorkspaceDto) => void;
  onCreateWorkspace?: (name: string) => Promise<void> | void;
  onToggleFavoriteApp: (app: SpaceAppId) => void;
  onApplyFavoritePreset?: (apps: SpaceAppId[], label: string) => void;
  onOpenWebApp: (app: EcosystemWebApp, mode?: "webpass" | "external") => void;
  onOpenStore: () => void;
  onOpenWizard: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenHelp: () => void;
  onStartLogin: () => void;
  onSaveProfile: (cfg: SpaceProfileConfig) => Promise<void>;
  onCloudPush: (cfg: SpaceProfileConfig, opts?: { force?: boolean }) => Promise<void>;
  onCloudPull: (cfg: SpaceProfileConfig) => Promise<void>;
  onCreateCheckpoint: (label: string) => Promise<void>;
  onRestoreCheckpoint: (id: string) => Promise<void>;
  onDeleteCheckpoint: (id: string) => Promise<void>;
  onRefreshHistory: () => void;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** idx;
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export const SpaceDeckDrawer: React.FC<SpaceDeckDrawerProps> = ({
  isOpen,
  isMobile,
  activeTab,
  onChangeTab,
  onClose,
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
  installedApps = [],
  pinnedWidgets = [],
  uninstalledModules = [],
  onToggleUninstallModule,
  onSaveWebWorkspace,
  customWebApps,
  onAddCustomWebApp,
  onRemoveCustomWebApp,
  onToggleInstalledApp,
  onTogglePinnedWidget,
  onInstallRegistryWorkspace,
  onSelectApp,
  onSelectWorkspace,
  onCreateWorkspace,
  onToggleFavoriteApp,
  onApplyFavoritePreset,
  onOpenWebApp,
  onOpenStore,
  onOpenWizard,
  onOpenSettings,
  onOpenHelp,
  onStartLogin,
  onSaveProfile,
  onCloudPush,
  onCloudPull,
  onCreateCheckpoint,
  onRestoreCheckpoint,
  onDeleteCheckpoint,
  onRefreshHistory,
}) => {
  const { bcp47, tr, trf } = useI18n();
  const [query, setQuery] = useState("");
  const [legoKind, setLegoKind] = useState<StoreItemKind | "webshop">("app");
  const [showAddWebForm, setShowAddWebForm] = useState(false);
  const [newWebName, setNewWebName] = useState("");
  const [newWebUrl, setNewWebUrl] = useState("");
  const [newWebCategory, setNewWebCategory] = useState<"custom" | "webshop">("custom");
  const [showDevManifest, setShowDevManifest] = useState(false);
  const [devManifestJson, setDevManifestJson] = useState("");
  const [devPreview, setDevPreview] = useState<DevPluginManifestPreview | null>(null);
  const [devItems, setDevItems] = useState<MarketplaceRegistryItem[]>(() =>
    loadDevMarketplaceItems()
  );
  const [liveRegistryItems, setLiveRegistryItems] = useState<MarketplaceRegistryItem[]>([]);
  const [liveRegistryLoaded, setLiveRegistryLoaded] = useState(false);
  const [liveRegistryLoading, setLiveRegistryLoading] = useState(false);
  const [liveRegistrySource, setLiveRegistrySource] = useState<"live" | "cache" | "error" | null>(
    null
  );
  const [companionApps, setCompanionApps] = useState<CompanionAppDto[]>([]);
  const [companionNotice, setCompanionNotice] = useState<string | null>(null);
  const [govConn, setGovConn] = useState<GovConnectorStatusDto | null>(null);
  const [entitlements, setEntitlements] = useState<ModuleEntitlementsRespDto | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    void api.getGovConnectorStatus().then(setGovConn).catch(() => {});
    void api.getModuleEntitlements().then(setEntitlements).catch(() => {});
  }, [isOpen]);
  const [wsBusyId, setWsBusyId] = useState<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [creatingMobileWs, setCreatingMobileWs] = useState(false);
  const [newMobileWsName, setNewMobileWsName] = useState("");
  const touchStartYRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Android physical/gesture Back closes Bottom Sheet instead of leaving app
  useEffect(() => {
    if (!isOpen || !isMobile) return;
    try {
      window.history.pushState({ spaceDeckOpen: true }, "");
    } catch {
      // ignore
    }
    const onPop = () => {
      onClose();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
    };
  }, [isOpen, isMobile, onClose]);

  useEffect(() => {
    if (isOpen && !isMobile) {
      const tmr = window.setTimeout(() => searchInputRef.current?.focus(), 60);
      return () => window.clearTimeout(tmr);
    }
    if (!isOpen) {
      setQuery("");
      setDragOffsetY(0);
    }
  }, [isOpen, isMobile]);

  const refreshRegistry = async (forceRefresh: boolean) => {
    setLiveRegistryLoading(true);
    const res = await fetchLiveMarketplaceRegistryWithMeta(5000, forceRefresh);
    if (res.items.length > 0) setLiveRegistryItems(res.items);
    setLiveRegistrySource(res.source);
    setLiveRegistryLoading(false);
  };

  useEffect(() => {
    if (isOpen && (activeTab === "marketplace" || activeTab === "apps") && !liveRegistryLoaded) {
      setLiveRegistryLoaded(true);
      void refreshRegistry(false);
    }
  }, [isOpen, activeTab, liveRegistryLoaded]);

  useEffect(() => {
    if (!isOpen || activeTab !== "apps") return;
    let cancelled = false;
    const fallbackCompanions: CompanionAppDto[] = [
      { slug: "ai-creative-agency", app_id: "space.skillpass.ai-creative-agency", name: "EverEngine AI Creative Agency", short_name: "EverEngine", tagline_hu: "Géphez kötött zárt AI ügynökség", tagline_en: "Machine-bound closed AI agency", accent: "#7C3AED", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "vpe", app_id: "space.skillpass.vpe", name: "VPE Studio", short_name: "VPE", tagline_hu: "Videó & Produkciós Stúdió", tagline_en: "Video & Production Studio", accent: "#0EA5E9", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "sqe", app_id: "space.skillpass.sqe", name: "SQE", short_name: "SQE", tagline_hu: "Squeezie Engine Automatizáció", tagline_en: "Squeezie Engine Automation", accent: "#10B981", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "cjm", app_id: "space.skillpass.cjm", name: "CJM.Guru", short_name: "CJM", tagline_hu: tr("Ügyfélút-tervező", "Customer Journey Planner"), tagline_en: "Customer Journey Planner", accent: "#F59E0B", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "cmn", app_id: "space.skillpass.cmn", name: "CMN Studio", short_name: "CMN", tagline_hu: "Kommunikáció & Márka Stúdió", tagline_en: "Communication & Brand Studio", accent: "#EC4899", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "aisentinel", app_id: "space.skillpass.aisentinel", name: "AI Sentinel", short_name: "Sentinel", tagline_hu: "AI Biztonság & Felügyelet", tagline_en: "AI Security & Monitoring", accent: "#EF4444", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "smm", app_id: "space.skillpass.smm", name: "SMM", short_name: "SMM", tagline_hu: "Social Media Management", tagline_en: "Social Media Management", accent: "#06B6D4", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "aibuilder", app_id: "space.skillpass.aibuilder", name: "AI Builder Studio", short_name: "AI Builder", tagline_hu: "No-Code AI Builder Stúdió", tagline_en: "No-Code AI Builder Studio", accent: "#6366F1", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "aibizdev", app_id: "space.skillpass.aibizdev", name: "AI BizDev", short_name: "BizDev", tagline_hu: "AI BizDev & 60 KPI", tagline_en: "Business Dev & 60 Mgmt Tools", accent: "#0EA5E9", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
      { slug: "governance", app_id: "space.skillpass.governance", name: "Governance Suite", short_name: "GovPass", tagline_hu: "AI Governance, ISO, NIS2 & Privacy", tagline_en: "AI Governance, ISO, NIS2 & Privacy", accent: "#475569", installed: false, running: false, bundle_path: "", daemon_url: "", version: "", pid: 0, machine_bound: true, binding_mode: "machine", device_bound_ok: true, authorized_for_account: true, closed_source: true, capabilities: [] },
    ];
    void api
      .shellCompanionApps()
      .then((rows) => {
        if (!cancelled) setCompanionApps(Array.isArray(rows) && rows.length > 0 ? rows : fallbackCompanions);
      })
      .catch(() => {
        if (!cancelled) setCompanionApps((prev) => (prev.length > 0 ? prev : fallbackCompanions));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab]);

  const allModules = useMemo(() => Object.values(PASS_MODULE_REGISTRY), []);
  const qLower = query.trim().toLowerCase();

  const filteredModules = useMemo(
    () =>
      allModules.filter((m) => {
        if (!isModuleInstalledOnMachine(m.id, uninstalledModules)) return false;
        if (isGovernanceCompanionApp(m.id) && !govConn?.govpass_connected) return false;
        if (!qLower) return true;
        const localizedName = getLocalizedModuleName(m, tr).toLowerCase();
        const localizedDesc = tr(m.descriptionHu, m.descriptionEn).toLowerCase();
        return (
          m.passName.toLowerCase().includes(qLower) ||
          localizedName.includes(qLower) ||
          localizedDesc.includes(qLower) ||
          m.descriptionHu.toLowerCase().includes(qLower) ||
          m.descriptionEn.toLowerCase().includes(qLower)
        );
      }),
    [allModules, uninstalledModules, govConn?.govpass_connected, qLower, tr]
  );

  const filteredCompanions = useMemo(
    () =>
      companionApps.filter((c) => {
        if (entitlements?.is_store_managed_build && !c.installed) return false;
        if (!qLower) return true;
        return (
          c.name.toLowerCase().includes(qLower) ||
          c.short_name.toLowerCase().includes(qLower) ||
          c.tagline_hu.toLowerCase().includes(qLower) ||
          c.tagline_en.toLowerCase().includes(qLower)
        );
      }),
    [companionApps, entitlements?.is_store_managed_build, qLower]
  );

  const installedRegistryWebApps = useMemo<EcosystemWebApp[]>(() => {
    const merged = capabilities.storeMobileRestricted
      ? liveRegistryItems
      : [...devItems, ...liveRegistryItems];
    const seen = new Set<string>();
    const out: EcosystemWebApp[] = [];
    for (const item of merged) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (!installedApps.includes(item.id) || !item.entryUrl) continue;
      if (
        item.accessTier === "superadmin_only" &&
        !resolveVerifiedUserTier(Boolean(authStatus?.authenticated), authStatus?.user).isSuperAdmin
      ) {
        continue;
      }
      if (capabilities.storeMobileRestricted && item.commerceKind === "digital_goods") continue;
      if (capabilities.storeMobileRestricted && item.mobileSupported === false) continue;
      try {
        out.push({
          id: `mkt-${item.id}`,
          name: item.name,
          domain: new URL(item.entryUrl).host,
          url: item.entryUrl,
          tagHu: item.descriptionHu || "Marketplace modul",
          tagEn: item.descriptionEn || "Marketplace module",
          category: item.kind === "webshop" ? "webshop" : "ecosystem",
          commerceKind: item.commerceKind,
          embedMode: item.runtimeMode === "external_browser" ? "external" : "iframe",
          isFirstParty: Boolean(item.firstParty),
        });
      } catch {
        // ignore invalid URL
      }
    }
    return out;
  }, [
    liveRegistryItems,
    devItems,
    installedApps,
    capabilities.storeMobileRestricted,
  ]);

  const visibleWebApps = useMemo(
    () =>
      [
        ...ECOSYSTEM_WEB_APPS,
        ...customWebApps.filter((c) => c.category !== "webshop"),
        ...installedRegistryWebApps.filter((r) => r.category !== "webshop"),
      ].filter(
        (w) =>
          !w.isCurrentHost &&
          (!qLower ||
            w.name.toLowerCase().includes(qLower) ||
            w.domain.toLowerCase().includes(qLower))
      ),
    [customWebApps, installedRegistryWebApps, qLower]
  );

  const visibleWebshops = useMemo(
    () =>
      [
        ...ECOSYSTEM_WEBSHOPS,
        ...customWebApps.filter((c) => c.category === "webshop"),
        ...installedRegistryWebApps.filter((r) => r.category === "webshop"),
      ].filter(
        (s) =>
          (!capabilities.storeMobileRestricted || s.commerceKind !== "digital_goods") &&
          (!qLower ||
            s.name.toLowerCase().includes(qLower) ||
            s.domain.toLowerCase().includes(qLower))
      ),
    [customWebApps, installedRegistryWebApps, capabilities.storeMobileRestricted, qLower]
  );

  const filteredCatalog = useMemo(
    () =>
      legoKind === "webshop"
        ? []
        : STORE_CATALOG.filter(
            (item) =>
              item.kind === legoKind &&
              (!qLower ||
                item.nameHu.toLowerCase().includes(qLower) ||
                item.nameEn.toLowerCase().includes(qLower) ||
                item.descHu.toLowerCase().includes(qLower))
          ),
    [legoKind, qLower]
  );

  const filteredRegistry = useMemo(() => {
    const merged = capabilities.storeMobileRestricted
      ? liveRegistryItems
      : [...devItems, ...liveRegistryItems];
    const seen = new Set<string>();
    return merged.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      if (item.kind !== legoKind) return false;
      if (capabilities.storeMobileRestricted && item.commerceKind === "digital_goods") return false;
      if (
        item.accessTier === "superadmin_only" &&
        !resolveVerifiedUserTier(Boolean(authStatus?.authenticated), authStatus?.user).isSuperAdmin
      ) {
        return false;
      }
      if (capabilities.storeMobileRestricted && item.mobileSupported === false) return false;
      if (
        qLower &&
        !item.name.toLowerCase().includes(qLower) &&
        !(item.descriptionHu || "").toLowerCase().includes(qLower) &&
        !(item.descriptionEn || "").toLowerCase().includes(qLower)
      ) {
        return false;
      }
      return true;
    });
  }, [liveRegistryItems, devItems, legoKind, capabilities.storeMobileRestricted, qLower]);

  if (!isOpen) return null;

  const totalBytes = primaryFreeVolume?.total_bytes ?? 0;
  const freeBytes = primaryFreeVolume?.available_bytes ?? 0;
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const localPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : null;

  const cloudQuota = spaceQuota?.connected ? spaceQuota.quota ?? null : null;
  const cloudTotalBytes = cloudQuota?.totalQuotaBytes ?? 100 * 1024 * 1024;
  const cloudUsedBytes = cloudQuota?.usedBytes ?? 0;
  const cloudHasUsed = typeof cloudQuota?.usedBytes === "number";
  const cloudPct =
    cloudHasUsed && cloudTotalBytes > 0
      ? Math.min(100, Math.round((cloudUsedBytes / cloudTotalBytes) * 100))
      : null;
  const cloudTokens = cloudTotalBytes > 0 ? Math.round(cloudTotalBytes / (1024 * 1024)) : 0;

  const handleAddCustomWeb = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeWebUrlInput(newWebUrl);
    if (!norm || !newWebName.trim()) return;
    const host = new URL(norm).host;
    onAddCustomWebApp({
      id: `custom-${Date.now()}`,
      name: newWebName.trim(),
      domain: host,
      url: norm,
      tagHu: newWebCategory === "webshop" ? "Külső Webshop (Fizikai)" : "Kitűzött Web App",
      tagEn: newWebCategory === "webshop" ? "External Webshop" : "Pinned Web App",
      category: newWebCategory,
      commerceKind: newWebCategory === "webshop" ? "physical_goods" : "none",
      embedMode: newWebCategory === "webshop" ? "external" : "iframe",
      isFirstParty: false,
    });
    setNewWebName("");
    setNewWebUrl("");
    setShowAddWebForm(false);
  };

  const handleParseDevManifest = () => {
    try {
      const parsed = JSON.parse(devManifestJson) as Partial<DevPluginManifestPreview>;
      if (!parsed.id || !parsed.name) {
        setDevPreview(null);
        return;
      }
      setDevPreview({
        id: String(parsed.id),
        kind: (parsed.kind as DevPluginManifestPreview["kind"]) || "widget",
        name: String(parsed.name),
        version: String(parsed.version || "0.1.0"),
        entryUrl: parsed.entryUrl ? String(parsed.entryUrl) : undefined,
        permissions: Array.isArray(parsed.permissions) ? parsed.permissions.map(String) : ["ui:read"],
        commerceKind: parsed.commerceKind || "none",
      });
    } catch {
      setDevPreview(null);
    }
  };

  const handleInstallDevPreview = () => {
    if (!devPreview || capabilities.storeMobileRestricted) return;
    const item: MarketplaceRegistryItem = {
      id: devPreview.id,
      kind: devPreview.kind,
      name: devPreview.name,
      version: devPreview.version,
      runtimeMode: devPreview.entryUrl ? "web_iframe" : "declarative_json",
      commerceKind: devPreview.commerceKind || "none",
      entryUrl: devPreview.entryUrl,
      permissions: devPreview.permissions,
      author: "Local Dev",
      descriptionHu: "Helyi fejlesztői manifest (teszt)",
      descriptionEn: "Local developer manifest (test)",
      mobileSupported: false,
      webSupported: true,
    };
    const next = [item, ...devItems.filter((x) => x.id !== item.id)];
    setDevItems(next);
    saveDevMarketplaceItems(next);
    if (item.kind === "widget") {
      if (!pinnedWidgets.includes(item.id)) onTogglePinnedWidget?.(item.id);
    } else if (!installedApps.includes(item.id)) {
      onToggleInstalledApp?.(item.id);
    }
    setDevManifestJson("");
    setDevPreview(null);
  };

  const handleRemoveDevItem = (id: string) => {
    const next = devItems.filter((x) => x.id !== id);
    setDevItems(next);
    saveDevMarketplaceItems(next);
  };

  const handleExportDevManifest = (mode: "download" | "pr") => {
    if (!devPreview || capabilities.storeMobileRestricted) return;
    const manifestObj = {
      id: devPreview.id,
      kind: devPreview.kind,
      name: devPreview.name,
      version: devPreview.version,
      runtimeMode: devPreview.entryUrl ? "web_iframe" : "declarative_json",
      commerceKind: devPreview.commerceKind || "none",
      ...(devPreview.entryUrl ? { entryUrl: devPreview.entryUrl } : {}),
      firstParty: false,
      mobileSupported: true,
      webSupported: true,
      permissions: devPreview.permissions,
    };
    const jsonText = JSON.stringify(manifestObj, null, 2) + "\n";
    if (mode === "download") {
      const blob = new Blob([jsonText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${devPreview.id}-manifest.json`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    const prUrl = `https://github.com/superskiller/marketplace-registry/new/main?filename=${encodeURIComponent(
      `manifests/${devPreview.id}/manifest.json`
    )}&value=${encodeURIComponent(jsonText)}`;
    onOpenWebApp(
      {
        id: `pr-${devPreview.id}`,
        name: "GitHub Marketplace PR",
        domain: "github.com",
        url: prUrl,
        tagHu: "Marketplace PR",
        tagEn: "Marketplace PR",
        category: "custom",
        commerceKind: "none",
        embedMode: "external",
        isFirstParty: false,
      },
      "external"
    );
  };

  const tabs: Array<{ id: SpaceDeckTab; label: string; badge?: number; alert?: boolean }> = [
    { id: "apps", label: tr("Appok & Web", "Apps & Web") },
    {
      id: "sync",
      label: tr("Szinkron & Verziók", "Sync & Versions"),
      alert: Boolean(pendingConflict),
    },
    { id: "storage", label: tr("Tárhely & Token", "Storage & Tokens") },
    { id: "marketplace", label: tr("Marketplace Lego", "Marketplace") },
  ];

  return (
    <div
      className={`sp-deck-backdrop ${isMobile ? "mobile" : ""}`}
      data-testid="space-deck-backdrop"
      role="presentation"
    >
      <div
        className={`sp-deck-panel ${isMobile ? "mobile-sheet" : "desktop-drawer"}`}
        data-testid="space-deck-panel"
        style={isMobile && dragOffsetY > 0 ? { transform: `translateY(${dragOffsetY}px)` } : undefined}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="SkillPass Space Control Deck"
      >
        {isMobile && (
          <div
            className="sp-deck-drag-handle"
            onPointerDown={(e) => {
              touchStartYRef.current = e.clientY;
            }}
            onPointerMove={(e) => {
              if (touchStartYRef.current === null) return;
              const dy = Math.max(0, e.clientY - touchStartYRef.current);
              setDragOffsetY(dy);
            }}
            onPointerUp={() => {
              if (dragOffsetY > 92) {
                onClose();
              } else {
                setDragOffsetY(0);
              }
              touchStartYRef.current = null;
            }}
          >
            <span />
          </div>
        )}

        {/* Search + Top Tabs (Desktop) */}
        <div className="sp-deck-top">
          <div className="sp-deck-search">
            <Search size={14} />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tr("Keresés appok, weboldalak, verziók, Marketplace modulok...", "Search apps, websites, versions, Marketplace...")
              }
            />
            {query && (
              <button type="button" className="icon-btn" onClick={() => setQuery("")}>
                <X size={13} />
              </button>
            )}
          </div>

          {!isMobile && (
            <div className="sp-deck-tabs" role="tablist">
              {tabs.map((tb) => (
                <button
                  key={tb.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tb.id}
                  className={`sp-deck-tab ${activeTab === tb.id ? "active" : ""}`}
                  onClick={() => onChangeTab(tb.id)}
                >
                  <span>{tb.label}</span>
                  {tb.alert && <span className="sp-deck-alert-dot" />}
                </button>
              ))}
            </div>
          )}

          {!isMobile && (
            <button
              type="button"
              className="btn-xs sp-deck-close-btn"
              data-testid="space-deck-close-btn"
              onClick={onClose}
              title={tr("Bezárás (Esc)", "Collapse (Esc)")}
            >
              <X size={14} />
              <span>{tr("Bezár", "Close")}</span>
            </button>
          )}
        </div>

        {/* Scrollable Deck Body */}
        <div className="sp-deck-body" data-testid="space-deck-body">
          {/* Mobile Workspace Switcher Strip (1-tap switch & create on Tab 1) */}
          {isMobile && activeTab === "apps" && (
            <div className="mobile-drawer-workspaces" data-mobile-workspace-strip style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <span className="muted-sm" style={{ fontWeight: 700 }}>
                  {tr("Munkatér (Workspace)", "Workspace")}
                </span>
                {onCreateWorkspace && !creatingMobileWs && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setCreatingMobileWs(true)}
                  >
                    <Plus size={12} /> {tr("Új munkatér", "New workspace")}
                  </button>
                )}
              </div>
              {creatingMobileWs && onCreateWorkspace && (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    className="input-sm"
                    style={{ flex: 1, minWidth: 0 }}
                    value={newMobileWsName}
                    onChange={(e) => setNewMobileWsName(e.target.value)}
                    placeholder={tr("Új munkatér neve...", "Workspace name...")}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && newMobileWsName.trim()) {
                        void onCreateWorkspace(newMobileWsName.trim());
                        setNewMobileWsName("");
                        setCreatingMobileWs(false);
                      } else if (e.key === "Escape") {
                        setCreatingMobileWs(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={() => {
                      if (newMobileWsName.trim()) {
                        void onCreateWorkspace(newMobileWsName.trim());
                        setNewMobileWsName("");
                      }
                      setCreatingMobileWs(false);
                    }}
                  >
                    {tr("Létrehoz", "Create")}
                  </button>
                </div>
              )}
              <div className="mobile-drawer-ws-row">
                {workspaces.map((ws, idx) => {
                  const isActiveWs = ws.id === activeWorkspaceId;
                  const dotColor = ws.color || ["#2563EB", "#059669", "#EA580C", "#7C3AED", "#0891B2"][idx % 5];
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      className={`mobile-drawer-ws-pill ${isActiveWs ? "active" : ""}`}
                      onClick={() => {
                        onSelectWorkspace(ws);
                        onClose();
                      }}
                    >
                      <span className="sp-mobile-ws-dot" style={{ background: dotColor }} />
                      <span>{localizeBuiltinWorkspaceName(ws.name, tr)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 1: APPS, WORKSPACES & WEB/WEBPASS */}
          {activeTab === "apps" && (
            <div className="sp-deck-apps-grid">
              <div className="sp-deck-col-main">
                <div className="sp-deck-sec-head" style={{ flexWrap: "wrap", gap: 6 }}>
                  <strong>
                    {tr("SkillPass Space Modulok (*Pass)", "SkillPass Space Modules")}
                  </strong>
                  <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                    {onApplyFavoritePreset && (
                      <>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() =>
                            onApplyFavoritePreset(
                              ["filepass", "drives", "sync", "vault", "projectpass"],
                              tr("Alap 5", "Core 5")
                            )
                          }
                        >
                          {tr("Alap 5", "Core 5")}
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() =>
                            onApplyFavoritePreset(
                              ["filepass", "projectpass", "talkpass", "notespass", "contactspass"],
                              tr("Csapat", "Team")
                            )
                          }
                        >
                          {tr("Csapat", "Team")}
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() =>
                            onApplyFavoritePreset(
                              ["filepass", "agentpass", "queuepass", "modelpass", "monitorpass"],
                              tr("AI & Mesh", "AI & Mesh")
                            )
                          }
                        >
                          {tr("AI & Mesh", "AI & Mesh")}
                        </button>
                      </>
                    )}
                    <span className="muted-sm">
                      {tr("★ Kitűzés az oldalsávra", "★ Pin to workspace sidebar")}
                    </span>
                  </div>
                </div>

                <div className="sp-deck-mod-grid">
                  {filteredModules.map((mod) => {
                    const isActive = activeApp === mod.id;
                    const isFav = favoriteApps.includes(mod.id);
                    const webBlocked =
                      capabilities.runtime === "web" && mod.webSupported === false;
                    return (
                      <div
                        key={mod.id}
                        className={`sp-deck-mod-card ${isActive ? "active" : ""} ${
                          webBlocked ? "web-disabled" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="sp-deck-mod-launch"
                          disabled={webBlocked}
                          onClick={() => {
                            onSelectApp(mod.id);
                            onClose();
                          }}
                          title={tr(mod.descriptionHu, mod.descriptionEn)}
                        >
                          <AppIconBadge appId={mod.id} size="md" active={isActive} />
                          <span className="sp-deck-mod-text">
                            <strong className="truncate">{getLocalizedModuleName(mod, tr)}</strong>
                            <span className="muted-sm truncate">
                              {webBlocked
                                ? tr("Desktop app szükséges", "Desktop app required")
                                : tr(mod.descriptionHu, mod.descriptionEn)}
                            </span>
                          </span>
                        </button>
                        {!webBlocked && (
                          <button
                            type="button"
                            className={`icon-btn sp-deck-star ${isFav ? "starred" : ""}`}
                            onClick={() => onToggleFavoriteApp(mod.id)}
                            title={tr("Kitűzés / levétel", "Pin / unpin")}
                          >
                            <Star size={12} fill={isFav ? "currentColor" : "none"} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Column 2: Machine-Bound Closed-Source Companion Desktop Apps */}
              <div className="sp-deck-col-companion" data-testid="space-deck-companion-col">
                <div className="sp-deck-sec-head">
                  <strong>
                    <Cpu size={13} /> {tr("Gépen lévő Alkalmazások", "Desktop Companion Suite")}
                  </strong>
                  <span className="pill-badge">
                    {filteredCompanions.filter((c) => c.installed).length}/{filteredCompanions.length}
                  </span>
                </div>
                {companionNotice && (
                  <div className="muted-sm" style={{ padding: "4px 6px", borderRadius: 6, background: "rgba(37,99,235,0.08)", marginBottom: 4 }}>
                    {companionNotice}
                  </div>
                )}
                {govConn && (
                  <div
                    className="muted-sm"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 6px",
                      borderRadius: 6,
                      background: govConn.govpass_connected
                        ? "rgba(16,185,129,0.10)"
                        : "rgba(245,158,11,0.10)",
                      marginBottom: 4,
                      fontSize: 10.5,
                    }}
                  >
                    <span>
                      {govConn.govpass_connected
                        ? tr("GovPass csatlakozva", "GovPass Connected")
                        : govConn.fail_mode === "strict_lock"
                          ? tr("Strict Lock (400 ms fail-closed)", "Strict Lock (400 ms fail-closed)")
                          : tr("Alap biztonsági szint aktív (L-MOD-2)", "Base Safety Floor active (L-MOD-2)")}
                    </span>
                  </div>
                )}
                <div className="sp-deck-companion-list">
                  {filteredCompanions.map((comp) => (
                    <div key={comp.slug} className="sp-deck-companion-card">
                      <span
                        className="sp-deck-companion-dot"
                        style={{ background: comp.accent || "#2563EB" }}
                      >
                        {comp.short_name.slice(0, 2).toUpperCase()}
                      </span>
                      <div className="sp-deck-web-meta">
                        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                          <strong className="truncate">{comp.name}</strong>
                          {comp.machine_bound && (
                            <span title={tr("Géphez kötött, zárt láncú alkalmazás", "Machine-bound closed-source app")}>
                              <Lock size={10} />
                            </span>
                          )}
                        </div>
                        <span className="muted-sm truncate">
                          {comp.running
                            ? tr("Élő Bridge aktív", "Live Bridge active")
                            : comp.installed
                              ? tr("Telepítve · Kész", "Installed · Ready")
                              : tr("Nincs a gépen · Shell kész", "Not installed · Shell ready")}
                        </span>
                      </div>
                      {comp.installed ? (
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() => {
                            void api
                              .shellLaunchCompanion({ slug: comp.slug, workspace_id: activeWorkspaceId })
                              .then(() => {
                                setCompanionNotice(trf("{0} indítva.", "Launched {0}.", [comp.name]));
                              })
                              .catch((err) => {
                                setCompanionNotice(err instanceof Error ? err.message : String(err));
                              });
                          }}
                          title={tr("Alkalmazás indítása", "Launch app")}
                        >
                          <Play size={10} />
                          <span>{tr("Indítás", "Launch")}</span>
                        </button>
                      ) : (
                        <span className="pill-badge muted">{tr("Zárt", "Closed")}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Column 3: Ecosystem & WebPass Portals (chromeless + Save as Workspace) */}
              <div className="sp-deck-col-side">
                <div className="sp-deck-sec-head">
                  <strong>
                    <Globe size={13} /> {tr("Ökoszisztéma & WebPass", "Ecosystem & WebPass")}
                  </strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setShowAddWebForm((v) => !v)}
                  >
                    <Plus size={12} /> {tr("Kitűzés", "Pin URL")}
                  </button>
                </div>

                {showAddWebForm && (
                  <form className="sp-deck-inline-form" onSubmit={handleAddCustomWeb}>
                    <input
                      required
                      value={newWebName}
                      onChange={(e) => setNewWebName(e.target.value)}
                      placeholder={tr("Oldal neve...", "Site name...")}
                    />
                    <input
                      required
                      type="url"
                      value={newWebUrl}
                      onChange={(e) => setNewWebUrl(e.target.value)}
                      placeholder="https://..."
                    />
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <select
                        value={newWebCategory}
                        onChange={(e) =>
                          setNewWebCategory(e.target.value as "custom" | "webshop")
                        }
                      >
                        <option value="custom">{tr("Webes App (WebPass)", "Web App (WebPass)")}</option>
                        <option value="webshop">{tr("Webshop (Fizikai áru)", "Webshop (Physical Goods)")}</option>
                      </select>
                      <button type="submit" className="btn-xs primary">
                        <Check size={12} /> {tr("Hozzáad", "Add")}
                      </button>
                    </div>
                  </form>
                )}

                <div className="sp-deck-web-list">
                  {visibleWebApps.map((app) => (
                    <div key={app.id} className="sp-deck-web-row">
                      <button
                        type="button"
                        className="sp-deck-web-open"
                        onClick={() => {
                          onOpenWebApp(app, "webpass");
                          onClose();
                        }}
                        title={
                          trf("Megnyitás beágyazott WebPass keretben ({0})", "Open inside WebPass ({0})", [app.url])
                        }
                      >
                        {app.isFirstParty ? (
                          <ShieldCheck size={13} color="#10b981" />
                        ) : (
                          <Globe size={13} color="#2563eb" />
                        )}
                        <div className="sp-deck-web-meta">
                          <strong className="truncate">
                            {app.nameHu && app.nameEn ? tr(app.nameHu, app.nameEn) : app.name}
                          </strong>
                          <span className="muted-sm truncate">
                            {app.domain} · {tr(app.tagHu, app.tagEn)}
                          </span>
                        </div>
                      </button>
                      <div style={{ display: "flex", gap: 2, alignItems: "center" }}>
                        {onSaveWebWorkspace && (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => {
                              onSaveWebWorkspace(app);
                              onClose();
                            }}
                            title={tr("Mentés bal oldali munkatérként (+ Munkatér)", "Save as left-rail Workspace")}
                          >
                            <BookmarkPlus size={12} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => onOpenWebApp(app, "external")}
                          title={tr("Külső böngészőben", "External browser")}
                        >
                          <ExternalLink size={12} />
                        </button>
                        {app.category === "custom" && (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => onRemoveCustomWebApp(app.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {!capabilities.storeMobileRestricted && visibleWebshops.length > 0 && (
                  <>
                    <div className="sp-deck-sec-head" style={{ marginTop: 10 }}>
                      <strong>
                        <ShoppingBag size={13} />{" "}
                        {tr("Ökoszisztéma Boltok", "Ecosystem Shops")}
                      </strong>
                    </div>
                    <div className="sp-deck-web-list">
                      {visibleWebshops.map((shop) => (
                        <div key={shop.id} className="sp-deck-web-row shop">
                          <button
                            type="button"
                            className="sp-deck-web-open"
                            onClick={() => {
                              onOpenWebApp(shop, "external");
                              onClose();
                            }}
                          >
                            <ShoppingBag size={13} color="#ea580c" />
                            <div className="sp-deck-web-meta">
                              <strong className="truncate">
                                {shop.nameHu && shop.nameEn ? tr(shop.nameHu, shop.nameEn) : shop.name}
                              </strong>
                              <span className="muted-sm truncate">
                                {tr(shop.tagHu, shop.tagEn)}
                              </span>
                            </div>
                          </button>
                          <div style={{ display: "flex", gap: 2, alignItems: "center" }}>
                            <ExternalLink size={12} className="muted-sm" />
                            {shop.id.startsWith("custom-") && (
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => onRemoveCustomWebApp(shop.id)}
                                title={tr("Bolt eltávolítása", "Remove shop")}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: CLOUD SYNC, SELECTIVE SETUP, GIT TIMELINE & CONFLICT RESOLVER */}
          {activeTab === "sync" && (
            <SpaceSyncCenter
              authStatus={authStatus}
              profileConfig={profileConfig}
              profileHistory={profileHistory}
              pendingConflict={pendingConflict}
              cloudTotalBytes={cloudTotalBytes}
              cloudUsedBytes={cloudUsedBytes}
              busy={syncBusy}
              isMobile={isMobile}
              isDesktop={capabilities.runtime === "desktop"}
              onStartLogin={() => {
                onClose();
                onStartLogin();
              }}
              onSaveProfile={onSaveProfile}
              onCloudPush={onCloudPush}
              onCloudPull={onCloudPull}
              onCreateCheckpoint={onCreateCheckpoint}
              onRestoreCheckpoint={onRestoreCheckpoint}
              onDeleteCheckpoint={onDeleteCheckpoint}
              onRefreshHistory={onRefreshHistory}
              onOpenSettingsSync={() => {
                onClose();
                onOpenSettings("profile");
              }}
            />
          )}

          {/* TAB 3: STORAGE RINGS EXPANDED, DRIVES, CLOUD QUOTA & TOKENS */}
          {activeTab === "storage" && (
            <div className="sp-deck-storage-grid">
              {capabilities.localDisk && (
                <div className="sp-deck-stat-card">
                  <div className="sp-deck-stat-hero">
                    <SpaceRingGauge
                      variant="local"
                      pct={localPct}
                      freeBytes={freeBytes}
                      size="hero"
                    />
                    <div>
                      <strong>{primaryFreeVolume?.label || (tr("Helyi tárhely", "Local Storage"))}</strong>
                      <div className="muted-sm">
                        {totalBytes > 0
                          ? `${fmtBytes(usedBytes)} ${tr("használt", "used")} · ${fmtBytes(freeBytes)} ${tr("szabad", "free")} (${fmtBytes(totalBytes)})`
                          : tr("Nincs felismert helyi kötet", "No local volume detected")}
                      </div>
                      <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() => {
                            onSelectApp("drives");
                            onClose();
                          }}
                        >
                          <HardDrive size={11} /> DrivePass
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            onSelectApp("copypass");
                            onClose();
                          }}
                        >
                          CopyPass
                        </button>
                      </div>
                    </div>
                  </div>
                  {mountedVolumes.length > 0 && (
                    <div className="sp-deck-vol-list">
                      {mountedVolumes.slice(0, 5).map((v) => {
                        const vp =
                          v.total_bytes > 0
                            ? Math.round(
                                (Math.max(0, v.total_bytes - v.available_bytes) / v.total_bytes) *
                                  100
                              )
                            : 0;
                        return (
                          <div key={v.id} className="sp-deck-vol-row">
                            <span className="truncate">{v.label || v.mount_path}</span>
                            <span className="muted-sm">
                              {fmtBytes(v.available_bytes)} {tr("szabad", "free")} ({vp}%)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="sp-deck-stat-card">
                <div className="sp-deck-stat-hero">
                  <SpaceRingGauge variant="cloud" pct={cloudPct} size="hero" />
                  <div>
                    <strong>
                      SkillPass.space {cloudQuota?.planLabel ? `(${cloudQuota.planLabel})` : "Cloud"}
                    </strong>
                    <div className="muted-sm">
                      {authStatus?.authenticated
                        ? `${fmtBytes(cloudUsedBytes)} / ${fmtBytes(cloudTotalBytes)}`
                        : tr("Lépj be SkillPass.ID-vel a felhőtárhely eléréséhez", "Sign in with SkillPass.ID to view cloud quota")}
                    </div>
                    <div className="sp-deck-token-line">
                      <Coins size={13} color="#059669" />
                      <strong>{cloudTokens.toLocaleString(bcp47)} {tr("Space Kredit", "Space Credits")}</strong>
                    </div>
                    <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                      {!capabilities.storeMobileRestricted && authStatus?.authenticated && (
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() => {
                            onOpenWebApp(ECOSYSTEM_WEBSHOPS[0], "external");
                            onClose();
                          }}
                        >
                          <ShoppingBag size={11} />{" "}
                          {tr("Tárhely & Kredit", "Storage & Credits")}
                        </button>
                      )}
                      {!authStatus?.authenticated && (
                        <button type="button" className="btn-xs primary" onClick={onStartLogin}>
                          {tr("SkillPass.ID Belépés", "Sign in with SkillPass.ID")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          onSelectApp("cloudpass");
                          onClose();
                        }}
                      >
                        <Cloud size={11} /> CloudPass
                      </button>
                    </div>
                  </div>
                </div>

                {capabilities.p2pSync && syncSummary && (
                  <div className="sp-deck-vol-list">
                    <div className="sp-deck-vol-row">
                      <strong>{tr("P2P Szinkron Háló", "P2P Sync Mesh")}</strong>
                      <span>
                        {syncSummary.peers.filter((p) => p.online).length}/{syncSummary.peers.length}{" "}
                        {tr("gép online", "devices online")}
                      </span>
                    </div>
                    {syncSummary.peers.slice(0, 4).map((p) => (
                      <div key={p.endpoint_id} className="sp-deck-vol-row">
                        <span className="truncate">{p.device_name}</span>
                        <span className={`pill-badge ${p.online ? "ok" : ""}`}>
                          {p.online ? tr("Online", "Online") : tr("Offline", "Offline")}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: MARKETPLACE LEGO (APPS / WIDGETS / WORKSPACES SEPARATED) + DEV MANIFEST */}
          {activeTab === "marketplace" && (
            <div className="sp-deck-mkt">
              <div className="sp-deck-mkt-bar">
                <div className="seg-group">
                  {(
                    [
                      ["app", tr("Appok", "Apps")],
                      ["widget", tr("Widgetek", "Widgets")],
                      ["workspace", tr("Munkaterek", "Workspaces")],
                      ["datasource", tr("Adatforrások", "Data Sources")],
                      ["webshop", tr("Webshopok", "Webshops")],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={`seg-btn ${legoKind === k ? "active" : ""}`}
                      onClick={() => setLegoKind(k)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {liveRegistrySource && (
                    <span className={`pill-badge ${liveRegistrySource === "error" ? "" : "ok"}`}>
                      {liveRegistrySource === "live"
                        ? tr("Registry: Élő", "Registry: Live")
                        : liveRegistrySource === "cache"
                          ? tr("Registry: Gyorsítótár", "Registry: Cache")
                          : tr("Registry: Offline", "Registry: Offline")}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={liveRegistryLoading}
                    onClick={() => void refreshRegistry(true)}
                    title={tr("Élő Registry újratöltése", "Refresh live registry")}
                  >
                    <RefreshCw size={12} className={liveRegistryLoading ? "spin" : ""} />{" "}
                    {tr("Frissítés", "Refresh")}
                  </button>
                  {!capabilities.storeMobileRestricted && (
                    <button
                      type="button"
                      className={`btn-xs ${showDevManifest ? "primary" : ""}`}
                      onClick={() => setShowDevManifest((v) => !v)}
                    >
                      <Code2 size={12} /> {tr("Fejlesztői Manifest", "Dev Manifest")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => {
                      onClose();
                      onOpenStore();
                    }}
                  >
                    <Package size={13} />{" "}
                    {tr("Teljes Marketplace megnyitása", "Open Full Marketplace")}
                  </button>
                </div>
              </div>

              {/* Active Workspaces Switcher Row */}
              <div className="sp-deck-ws-pills">
                <span className="muted-sm">
                  <Layers size={12} /> {tr("Munkaterek:", "Workspaces:")}
                </span>
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    className={`pill-badge clickable ${ws.id === activeWorkspaceId ? "ok" : ""}`}
                    onClick={() => onSelectWorkspace(ws)}
                  >
                    {localizeBuiltinWorkspaceName(ws.name, tr)}
                  </button>
                ))}
              </div>

              {showDevManifest && !capabilities.storeMobileRestricted && (
                <div className="sp-deck-dev-box">
                  <div className="muted-sm">
                    {tr("Illessz be egy helyi skillpass-plugin.json manifesztet a pass-sdk jogosultsági előnézethez és helyi telepítéshez:", "Paste local skillpass-plugin.json to preview pass-sdk permissions and install locally:")}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input
                      value={devManifestJson}
                      onChange={(e) => setDevManifestJson(e.target.value)}
                      placeholder='{"id":"my-widget","kind":"widget","name":"CRM Pulse","version":"0.1.0","entryUrl":"https://app.superskiller.com","permissions":["ui:read"]}'
                      style={{ flex: 1, minWidth: 200 }}
                    />
                    <button type="button" className="btn-xs primary" onClick={handleParseDevManifest}>
                      {tr("Ellenőrzés", "Validate")}
                    </button>
                  </div>
                  {devPreview && (
                    <div
                      className="muted-sm"
                      style={{
                        marginTop: 6,
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        <ShieldCheck size={12} /> <strong>{devPreview.name}</strong> ({devPreview.kind} v
                        {devPreview.version}) · {devPreview.permissions.join(", ")}
                      </span>
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={handleInstallDevPreview}
                      >
                        <Plus size={11} /> {tr("Telepítés helyi tesztre", "Install for Local Test")}
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => handleExportDevManifest("download")}
                      >
                        <Download size={11} /> manifest.json
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => handleExportDevManifest("pr")}
                      >
                        <ExternalLink size={11} />{" "}
                        {tr("PR beküldése (Registry)", "Submit PR (Registry)")}
                      </button>
                    </div>
                  )}
                  {devItems.length > 0 && (
                    <div
                      style={{
                        marginTop: 6,
                        display: "flex",
                        gap: 6,
                        flexWrap: "wrap",
                        alignItems: "center",
                      }}
                    >
                      <span className="muted-sm">
                        {tr("Helyi fejlesztői csomagok:", "Installed Dev Modules:")}
                      </span>
                      {devItems.map((di) => (
                        <span key={di.id} className="pill-badge ok" style={{ gap: 4 }}>
                          {di.name}
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => handleRemoveDevItem(di.id)}
                            title={tr("Törlés", "Remove")}
                          >
                            <X size={10} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="sp-deck-lego-grid">
                {filteredCatalog.map((item) => {
                  const targetApp = item.popoutAppId as SpaceAppId | undefined;
                  const nativeModId =
                    targetApp && targetApp in PASS_MODULE_REGISTRY
                      ? targetApp
                      : item.id in PASS_MODULE_REGISTRY
                        ? item.id
                        : undefined;
                  const pinned = targetApp ? favoriteApps.includes(targetApp) : false;
                  const isInstalled =
                    nativeModId
                      ? isModuleInstalledOnMachine(nativeModId, uninstalledModules)
                      : item.kind === "widget"
                        ? pinnedWidgets.includes(item.id)
                        : installedApps.includes(item.id);
                  const canUninstall = nativeModId
                    ? !CORE_UNREMOVABLE_MODULES.has(nativeModId) && Boolean(onToggleUninstallModule)
                    : true;
                  return (
                    <div key={item.id} className="sp-deck-lego-card">
                      <div className="sp-deck-lego-top">
                        <strong className="truncate">{tr(item.nameHu, item.nameEn)}</strong>
                        <span className={`pill-badge ${item.trustTier === "core_certified" ? "ok" : ""}`}>
                          {item.trustTier === "core_certified" ? "Core Certified" : "Verified"}
                        </span>
                      </div>
                      <div className="muted-sm sp-deck-lego-desc">
                        {tr(item.descHu, item.descEn)}
                      </div>
                      <div className="sp-deck-perm-row">
                        <Lock size={10} />
                        {item.permissions.slice(0, 3).map((perm) => (
                          <span key={perm} className="sp-deck-perm-chip">
                            {perm}
                          </span>
                        ))}
                      </div>
                      <div className="sp-deck-lego-actions">
                        {(item.kind === "app" || item.kind === "widget") && (
                          isInstalled ? (
                            <>
                              <span className="pill-badge ok" style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                                <Check size={11} /> {tr("✓ Telepítve", "✓ Installed")}
                              </span>
                              {canUninstall && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={() =>
                                    nativeModId && onToggleUninstallModule
                                      ? onToggleUninstallModule(nativeModId)
                                      : item.kind === "widget"
                                        ? onTogglePinnedWidget?.(item.id)
                                        : onToggleInstalledApp?.(item.id)
                                  }
                                >
                                  {tr("Törlés a gépről", "Uninstall")}
                                </button>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn-xs primary"
                              onClick={() =>
                                nativeModId && onToggleUninstallModule
                                  ? onToggleUninstallModule(nativeModId)
                                  : item.kind === "widget"
                                    ? onTogglePinnedWidget?.(item.id)
                                    : onToggleInstalledApp?.(item.id)
                              }
                            >
                              {tr("Telepítés", "Install")}
                            </button>
                          )
                        )}
                        {targetApp && (
                          <>
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => {
                                onSelectApp(targetApp);
                                onClose();
                              }}
                            >
                              {tr("Megnyitás", "Open")}
                            </button>
                            <button
                              type="button"
                              className={`btn-xs ${pinned ? "primary" : ""}`}
                              onClick={() => onToggleFavoriteApp(targetApp)}
                            >
                              {pinned ? tr("✓ Kitűzve", "✓ Pinned") : tr("+ Kitűzés", "+ Pin")}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                {filteredRegistry.map((reg) => {
                  const entryUrl = reg.entryUrl;
                  const isDev = devItems.some((d) => d.id === reg.id);
                  const regNativeId =
                    reg.nativeAppId && reg.nativeAppId in PASS_MODULE_REGISTRY
                      ? reg.nativeAppId
                      : reg.id in PASS_MODULE_REGISTRY
                        ? reg.id
                        : undefined;
                  const isInstalled = regNativeId
                    ? isModuleInstalledOnMachine(regNativeId, uninstalledModules)
                    : reg.kind === "widget"
                      ? pinnedWidgets.includes(reg.id)
                      : installedApps.includes(reg.id);
                  const canUninstallReg = regNativeId
                    ? !CORE_UNREMOVABLE_MODULES.has(regNativeId) && Boolean(onToggleUninstallModule)
                    : true;
                  const useExternal =
                    reg.runtimeMode === "external_browser" || reg.commerceKind === "digital_goods";
                  return (
                    <div key={`reg-${reg.id}`} className="sp-deck-lego-card">
                      <div className="sp-deck-lego-top">
                        <strong className="truncate">{reg.name}</strong>
                        <span className="pill-badge ok">
                          {isDev ? "Dev" : "Registry"} · v{reg.version}
                        </span>
                      </div>
                      <div className="muted-sm sp-deck-lego-desc">
                        {tr(reg.descriptionHu || "", reg.descriptionEn || "") ||
                          reg.descriptionEn ||
                          reg.descriptionHu ||
                          reg.id}
                      </div>
                      <div className="sp-deck-perm-row">
                        <Lock size={10} />
                        {reg.permissions.slice(0, 3).map((perm) => (
                          <span key={perm} className="sp-deck-perm-chip">
                            {perm}
                          </span>
                        ))}
                      </div>
                      <div className="sp-deck-lego-actions">
                        {reg.kind === "workspace" && onInstallRegistryWorkspace ? (
                          <button
                            type="button"
                            className="btn-xs primary"
                            disabled={wsBusyId === reg.id}
                            onClick={async () => {
                              setWsBusyId(reg.id);
                              try {
                                await onInstallRegistryWorkspace(reg);
                                onClose();
                              } finally {
                                setWsBusyId(null);
                              }
                            }}
                          >
                            <Layers size={11} />{" "}
                            {tr("Munkatér létrehozása", "Create Workspace")}
                          </button>
                        ) : isInstalled ? (
                          <>
                            <span className="pill-badge ok" style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                              <Check size={11} /> {tr("✓ Telepítve", "✓ Installed")}
                            </span>
                            {canUninstallReg && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() =>
                                  regNativeId && onToggleUninstallModule
                                    ? onToggleUninstallModule(regNativeId)
                                    : reg.kind === "widget"
                                      ? onTogglePinnedWidget?.(reg.id)
                                      : onToggleInstalledApp?.(reg.id)
                                }
                              >
                                {tr("Törlés a gépről", "Uninstall")}
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() =>
                              regNativeId && onToggleUninstallModule
                                ? onToggleUninstallModule(regNativeId)
                                : reg.kind === "widget"
                                  ? onTogglePinnedWidget?.(reg.id)
                                  : onToggleInstalledApp?.(reg.id)
                            }
                          >
                            {tr("Telepítés", "Install")}
                          </button>
                        )}
                        {reg.nativeAppId && (
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => {
                              onSelectApp(reg.nativeAppId as SpaceAppId);
                              onClose();
                            }}
                          >
                            {tr("Megnyitás", "Open")}
                          </button>
                        )}
                        {entryUrl && (
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => {
                              onOpenWebApp(
                                {
                                  id: reg.id,
                                  name: reg.name,
                                  domain: new URL(entryUrl).host,
                                  url: entryUrl,
                                  tagHu: reg.descriptionHu || reg.kind,
                                  tagEn: reg.descriptionEn || reg.kind,
                                  category: reg.kind === "webshop" ? "webshop" : "ecosystem",
                                  commerceKind: reg.commerceKind,
                                  embedMode: useExternal ? "external" : "iframe",
                                  isFirstParty: Boolean(reg.firstParty),
                                },
                                useExternal ? "external" : "webpass"
                              );
                              onClose();
                            }}
                          >
                            <Globe size={11} />{" "}
                            {useExternal
                              ? tr("Böngésző", "Open Shop")
                              : tr("WebPass", "Open")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer (Desktop) or Bottom Thumb Tabs (Mobile) */}
        {isMobile ? (
          <div className="sp-deck-mobile-footer">
            <div className="sp-deck-mobile-utils">
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenSettings("i18n");
                }}
              >
                <Globe size={12} /> {tr("Nyelvek", "Languages")}
              </button>
              <button
                type="button"
                className={`btn-xs ${!capabilities.storeMobileRestricted && updateStatus?.update_available ? "primary" : ""}`}
                onClick={() => {
                  onClose();
                  onOpenSettings("updates");
                }}
              >
                v{updateStatus?.current_version || APP_VERSION_FALLBACK}
                {!capabilities.storeMobileRestricted && updateStatus?.update_available
                  ? tr(" · Új frissítés", " · Update")
                  : tr(" · Frissítés", " · Updates")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenSettings("general");
                }}
              >
                <Settings size={12} /> {tr("Beállítások", "Settings")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenHelp();
                }}
              >
                <HelpCircle size={12} /> {tr("Súgó", "Help")}
              </button>
              <button type="button" className="btn-xs" onClick={onClose}>
                <X size={12} />
              </button>
            </div>
            <div className="sp-deck-thumb-tabs">
              {tabs.map((tb) => (
                <button
                  key={tb.id}
                  type="button"
                  className={`sp-deck-thumb-btn ${activeTab === tb.id ? "active" : ""}`}
                  onClick={() => onChangeTab(tb.id)}
                >
                  {tb.id === "apps" && <Globe size={15} />}
                  {tb.id === "sync" && <Cloud size={15} />}
                  {tb.id === "storage" && <HardDrive size={15} />}
                  {tb.id === "marketplace" && <Package size={15} />}
                  <span>{tb.label.split("&")[0].trim()}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="sp-deck-footer">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <SkillPassLogo size={16} />
              <button
                type="button"
                className={`btn-xs ${!capabilities.storeMobileRestricted && updateStatus?.update_available ? "primary" : ""}`}
                onClick={() => {
                  onClose();
                  onOpenSettings("updates");
                }}
                title={
                  capabilities.storeMobileRestricted
                    ? tr("Store verzió & Kiadási jegyzék", "Store Version & Release Notes")
                    : tr(
                        "Frissítések ellenőrzése & verzió-visszaállítás (Rollback)",
                        "Check Updates & Version Rollback"
                      )
                }
              >
                v{updateStatus?.current_version || APP_VERSION_FALLBACK}
                {!capabilities.storeMobileRestricted && updateStatus?.update_available
                  ? tr(" · Frissítés elérhető", " · Update available")
                  : capabilities.storeMobileRestricted
                    ? tr(" · Áruházi kiadás", " · Store edition")
                    : tr(" · Frissítés / Rollback", " · Updates")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenWizard();
                }}
              >
                <Sparkles size={11} /> {tr("Gyors bemutató", "Tour")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenSettings("general");
                }}
              >
                <Settings size={11} /> {tr("Összes beállítás", "Settings")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenHelp();
                }}
              >
                <Users size={11} /> {tr("Támogatás", "Support")}
              </button>
            </div>
            <span className="muted-sm">Esc · ⌘⇧Space</span>
          </div>
        )}
      </div>
    </div>
  );
};
