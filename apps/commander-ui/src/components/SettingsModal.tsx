import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { SettingsPrivacySecurityCard } from "./SettingsPrivacySecurityCard";
import { clampMonotonicUpdateProgress } from "../utils/updateCheckPolicy";
import { localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Copy,
  Database,
  Disc3,
  Download,
  Edit3,
  ExternalLink,
  EyeOff,
  FolderKanban,
  Globe,
  HardDrive,
  HelpCircle,
  KeyRound,
  Laptop,
  Layers,
  LifeBuoy,
  LogIn,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  UserCheck,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  clearAndroidCrashLog,
  getAndroidCrashLog,
  getAutostartEnabled,
  getAndroidNotificationStatus,
  getClientDiagnosticsSnapshot,
  getDaemonConnection,
  getTalkOverlayCapabilities,
  hideTalkBubble,
  isStoreManagedBuild,
  openAndroidBubbleSettings,
  openExternalBrowserUrl,
  registerAndroidDaemonForTalkPush,
  requestAndroidNotificationPermission,
  requestAndroidStoragePermission,
  sendTalkNativeNotification,
  setAutostartEnabled,
  showTalkBubble,
  type AndroidNotificationStatus,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { BUILTIN_LANGUAGE_META } from "../i18n/core";
import { APP_VERSION_FALLBACK } from "../utils/appVersion";
import { AdvancedDisclosure, MinimalToggleSwitch } from "./AdvancedDisclosure";
import { KitCard, KitOptionToggleCard, KitWizardStepper } from "./DesignKit";
import {
  loadCustomWebApps,
  normalizeWebUrlInput,
  saveCustomWebApps,
  type EcosystemWebApp,
} from "../space-chrome";
import { saveAccountAutoDraft } from "../utils/historyAndDrafts";

const LanguageStudio = lazy(() =>
  import("./LanguageStudio").then((m) => ({ default: m.LanguageStudio }))
);
import type {
  AppSettingsBundle,
  ClientDiagnosticsSnapshot,
  CleanPassDiskStatusDto,
  CloudPushConflictDto,
  CloudSyncKeyStatusDto,
  CompanionAppDto,
  ConflictPolicy,
  DiagnosticsPayload,
  DriveFileEntryDto,
  DriveSummaryDto,
  HostCompatibilityDto,
  LanBridgeStatusDto,
  LocalRollbackVersionDto,
  NetworkEgressAuditDto,
  NetworkMeshStatusDto,
  NetworkSovereigntyMode,
  NetworkSovereigntyProfile,
  ProfileHistoryEntryDto,
  ProfileSyncMask,
  ShellAuditEntryDto,
  SpaceProfileConfig,
  TalkNotificationPrefsDto,
  TalkNotifyPreview,
  TalkNotifyScope,
  TalkOverlayCapabilitiesDto,
  TelemetryPrefsDto,
  UpdatePrefsDto,
  UpdateStatusDto,
  VaultAuditChainResponseDto,
  WorkspaceDataSourceDto,
  WorkspaceDto,
  WorkspaceMemberDto,
} from "../types/api";
import {
  EU_COSMOS_ENDPOINTS,
  readCachedSovereignty,
  resolveEffectiveEndpoints,
  writeCachedSovereignty,
} from "../utils/sovereignty";
import { HelpTip } from "./HelpTip";
import { LanguageSwitcher } from "./LanguageSwitcher";
import {
  DEFAULT_TALK_NOTIFICATION_PREFS,
  normalizeTalkNotificationPrefs,
} from "../utils/talkNotifications";

function formatReleaseDate(iso: string, bcp47: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(bcp47 || "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function renderInlineMd(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(text.slice(last, m.index));
    }
    const tok = m[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      nodes.push(<strong key={idx++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      nodes.push(<code key={idx++}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("[")) {
      const inner = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      if (inner) {
        nodes.push(
          <a key={idx++} href={inner[2]} target="_blank" rel="noreferrer">
            {inner[1]}
          </a>
        );
      } else {
        nodes.push(tok);
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function renderReleaseBody(body: string): React.ReactNode {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: React.ReactNode[] = [];
  let bullets: React.ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let skipInstallerIntro = false;
  let k = 0;

  const flushBullets = () => {
    if (bullets.length > 0) {
      out.push(<ul key={`ul-${k++}`}>{bullets}</ul>);
      bullets = [];
    }
  };

  for (const raw of lines) {
    const trimmed = raw.trim();

    if (trimmed.startsWith("```")) {
      flushBullets();
      if (inCode) {
        out.push(
          <pre key={`code-${k++}`} className="release-md-code">
            {codeLines.join("\n")}
          </pre>
        );
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }

    // Skip raw Markdown installer tables & redundant URL-heavy table intro (handled cleanly by OS download buttons)
    if (trimmed.startsWith("|")) {
      flushBullets();
      continue;
    }
    if (
      /egykattintásos telepítők|one-click installers/i.test(trimmed) ||
      /válaszd ki az eszközödnek megfelelő telepítőt/i.test(trimmed)
    ) {
      skipInstallerIntro = true;
      continue;
    }
    if (skipInstallerIntro && !trimmed) {
      skipInstallerIntro = false;
      continue;
    }
    skipInstallerIntro = false;

    if (!trimmed) {
      flushBullets();
      continue;
    }

    if (trimmed.startsWith("### ")) {
      flushBullets();
      out.push(
        <h5 key={`h5-${k++}`} className="release-md-subheading">
          {renderInlineMd(trimmed.slice(4))}
        </h5>
      );
      continue;
    }
    if (trimmed.startsWith("## ")) {
      flushBullets();
      out.push(
        <h4 key={`h4-${k++}`} className="release-md-heading">
          {renderInlineMd(trimmed.slice(3))}
        </h4>
      );
      continue;
    }
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      bullets.push(<li key={`li-${k++}`}>{renderInlineMd(trimmed.slice(2))}</li>);
      continue;
    }

    flushBullets();
    out.push(<p key={`p-${k++}`}>{renderInlineMd(trimmed)}</p>);
  }

  flushBullets();
  if (codeLines.length > 0) {
    out.push(
      <pre key={`code-${k++}`} className="release-md-code">
        {codeLines.join("\n")}
      </pre>
    );
  }
  return <div className="release-md">{out}</div>;
}

function guessOsAssetFallback(repo: string, tag: string, target?: string): { name: string; url: string } {
  const base = `https://github.com/${repo}/releases/download/${tag}`;
  const t = (target || "").toLowerCase();
  if (t.startsWith("windows")) {
    return {
      name: "SkillPass-Space-Windows-x64-Setup.exe",
      url: `${base}/SkillPass-Space-Windows-x64-Setup.exe`,
    };
  }
  if (t.startsWith("macos")) {
    const file = t.includes("aarch64")
      ? "SkillPass-Space-macOS-AppleSilicon.dmg"
      : "SkillPass-Space-macOS-Intel.dmg";
    return { name: file, url: `${base}/${file}` };
  }
  if (t.startsWith("android")) {
    return {
      name: "SkillPass-Space-Android-arm64.apk",
      url: `${base}/SkillPass-Space-Android-arm64.apk`,
    };
  }
  return {
    name: "SkillPass-Space-Linux-x64.AppImage",
    url: `${base}/SkillPass-Space-Linux-x64.AppImage`,
  };
}

export type SettingsTab =
  | "general"
  | "security"
  | "profile"
  | "apps"
  | "workspaces"
  | "i18n"
  | "updates"
  | "support";

const DEFAULT_SPACE_SYNC_URL = "https://app.skillpass.space/api/v1/space-sync";

function defaultAppSettings(): AppSettingsBundle {
  return {
    filepass: {
      dual_pane_default: true,
      show_hidden: false,
      verify_blake3: true,
      default_conflict_policy: "overwrite_newer",
    },
    editpass: {
      autosave: true,
      confirm_unsaved_close: true,
      csv_colorize: true,
      font_size: 13,
      editor_mode: "split",
      show_project_explorer: true,
    },
    projectpass: {
      default_view: "kanban",
      auto_record_agent_talk: true,
      auto_link_project_folders: true,
    },
    talkpass: {
      default_lang: "hu",
      auto_translate: false,
      record_agent_sessions: true,
      ...DEFAULT_TALK_NOTIFICATION_PREFS,
    },
    drivepass: {
      auto_scan_on_mount: false,
      verify_bitrot_blake3: true,
      include_in_cloud_inventory: false,
    },
    remotepass: {
      allow_unattended: false,
      default_kind: "desktop",
    },
    agentpass: {
      ollama_url: "http://127.0.0.1:11434",
      mlx_url: "http://127.0.0.1:8080",
      mcp_http_enabled: true,
      mcp_auto_log_talkpass: true,
    },
    vault: {
      auto_lock_minutes: 15,
      require_321_alerts: true,
    },
  };
}

interface SettingsModalProps {
  initialTab?: SettingsTab;
  theme: "dark" | "light";
  onChangeTheme: (t: "dark" | "light") => void;
  showHidden: boolean;
  onChangeShowHidden: (v: boolean) => void;
  defaultVerify: boolean;
  onChangeDefaultVerify: (v: boolean) => void;
  defaultConflict: ConflictPolicy;
  onChangeDefaultConflict: (c: ConflictPolicy) => void;
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string;
  onSelectWorkspace: (id: string) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  onUpdateActiveWorkspace: () => Promise<void>;
  onUpdateWorkspace: (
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
  ) => Promise<void>;
  onDeleteWorkspace: (id: string) => Promise<void>;
  updateStatus: UpdateStatusDto | null;
  onRefreshUpdates: () => Promise<void>;
  onOpenCleanPass?: () => void;
  onOpenHelpFaq: () => void;
  profileConfig: SpaceProfileConfig | null;
  authAuthenticated: boolean;
  authUserLabel?: string;
  accountSub?: string | null;
  onPushDraftEdit?: (edit: { key: string; label: string; prevValue: unknown; nextValue: unknown }) => void;
  onOpenSkillPassAuth: () => void;
  onSaveProfile: (cfg: SpaceProfileConfig) => Promise<SpaceProfileConfig>;
  onImportProfile: (cfg: SpaceProfileConfig, mask?: ProfileSyncMask) => Promise<SpaceProfileConfig>;
  onCloudPush: (cfg: SpaceProfileConfig, opts?: { force?: boolean }) => Promise<void>;
  onCloudPull: (cfg: SpaceProfileConfig) => Promise<void>;
  onRestoreProfileHistory?: (id: string) => Promise<SpaceProfileConfig>;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  initialTab = "general",
  theme,
  onChangeTheme,
  showHidden,
  onChangeShowHidden,
  defaultVerify,
  onChangeDefaultVerify,
  defaultConflict,
  onChangeDefaultConflict,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  onUpdateActiveWorkspace,
  onUpdateWorkspace,
  onDeleteWorkspace,
  updateStatus,
  onRefreshUpdates,
  onOpenCleanPass,
  onOpenHelpFaq,
  profileConfig,
  authAuthenticated,
  authUserLabel,
  accountSub,
  onPushDraftEdit,
  onOpenSkillPassAuth,
  onSaveProfile,
  onImportProfile,
  onCloudPush,
  onCloudPull,
  onRestoreProfileHistory,
  onClose,
}) => {
  const { lang, bcp47, setLang, t, tr, trf } = useI18n();
  const mobileStoreBuild = isStoreManagedBuild();
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // Unified Profile & Cloud Config Sync state
  const [profileDraft, setProfileDraft] = useState<SpaceProfileConfig | null>(profileConfig);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [profileHistory, setProfileHistory] = useState<ProfileHistoryEntryDto[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [pushConflict, setPushConflict] = useState<CloudPushConflictDto | null>(null);
  const importProfileRef = useRef<HTMLInputElement>(null);
  const lastSyncedUpdatedAtRef = useRef<number>(profileConfig?.updated_at_ms ?? -1);

  // Network Sovereignty & Zero Lock-In state
  const [sovDraft, setSovDraft] = useState<NetworkSovereigntyProfile>(() =>
    readCachedSovereignty()
  );
  const [sovBusy, setSovBusy] = useState(false);
  const [sovMsg, setSovMsg] = useState<string | null>(null);
  const [sovErr, setSovErr] = useState<string | null>(null);
  const [sovShowAdvanced, setSovShowAdvanced] = useState(false);
  const [egressAudit, setEgressAudit] = useState<NetworkEgressAuditDto | null>(null);
  const [cloudSyncKey, setCloudSyncKey] = useState<CloudSyncKeyStatusDto | null>(null);
  const [syncPassInput, setSyncPassInput] = useState("");
  const [syncPassOpen, setSyncPassOpen] = useState(false);
  const [syncPassBusy, setSyncPassBusy] = useState(false);
  const [syncPassMsg, setSyncPassMsg] = useState<string | null>(null);
  const [syncPassErr, setSyncPassErr] = useState<string | null>(null);
  const [meshStatus, setMeshStatus] = useState<NetworkMeshStatusDto | null>(null);
  const [meshUriInput, setMeshUriInput] = useState("");
  const [meshBusy, setMeshBusy] = useState(false);
  const [auditChain, setAuditChain] = useState<VaultAuditChainResponseDto | null>(null);
  const [shellAudit, setShellAudit] = useState<ShellAuditEntryDto[]>([]);
  const [shellAuditFilter, setShellAuditFilter] = useState("");
  const [shellCompanions, setShellCompanions] = useState<CompanionAppDto[]>([]);
  const [customWebDrafts, setCustomWebDrafts] = useState<EcosystemWebApp[]>(() => loadCustomWebApps());
  const [newPortalName, setNewPortalName] = useState("");
  const [newPortalUrl, setNewPortalUrl] = useState("");
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const didMountDraftRef = useRef(false);

  useEffect(() => {
    if (tab !== "security" && tab !== "apps") return;
    let active = true;
    void api
      .shellAudit()
      .then((rows) => {
        if (active && Array.isArray(rows)) setShellAudit(rows);
      })
      .catch(() => {});
    void api
      .shellCompanionApps()
      .then((rows) => {
        if (active && Array.isArray(rows)) setShellCompanions(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tab]);

  // Google-Drive-style per-account auto-draft persistence (even without hitting Save)
  useEffect(() => {
    if (!didMountDraftRef.current) {
      didMountDraftRef.current = true;
      return;
    }
    const { savedAtMs } = saveAccountAutoDraft(accountSub, "settings", {
      tab,
      theme,
      showHidden,
      defaultVerify,
      defaultConflict,
      sovMode: sovDraft.mode,
    });
    setDraftSavedAt(savedAtMs);
  }, [accountSub, tab, theme, showHidden, defaultVerify, defaultConflict, sovDraft.mode]);

  void onPushDraftEdit;

  // Opt-In Anonymous Developer Telemetry state (default OFF)
  const [telPrefs, setTelPrefs] = useState<TelemetryPrefsDto>({
    telemetry_opt_in: false,
    include_hardware_profile: true,
    include_network_speed_metrics: true,
    include_crash_error_counts: true,
    updated_at_ms: 0,
  });
  const [latestNotesExpanded, setLatestNotesExpanded] = useState(false);
  const updatesBodyRef = useRef<HTMLDivElement | null>(null);
  const [telPreview, setTelPreview] = useState<Record<string, unknown> | null>(null);
  const [telShowPreview, setTelShowPreview] = useState(false);
  const [telSaving, setTelSaving] = useState(false);

  // TalkPass Push Notifications & Floating Chat Heads state
  const [talkNotifyPrefs, setTalkNotifyPrefs] = useState<TalkNotificationPrefsDto>(
    DEFAULT_TALK_NOTIFICATION_PREFS
  );
  const [talkCaps, setTalkCaps] = useState<TalkOverlayCapabilitiesDto | null>(null);
  const [androidNotifStatus, setAndroidNotifStatus] = useState<AndroidNotificationStatus | null>(
    null
  );
  const [talkTestStatus, setTalkTestStatus] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== "apps") return;
    let active = true;
    api
      .talkNotificationPrefsGet()
      .then((p) => {
        if (active) setTalkNotifyPrefs(normalizeTalkNotificationPrefs(p));
      })
      .catch(() => {});
    getTalkOverlayCapabilities()
      .then((c) => {
        if (active) setTalkCaps(c);
      })
      .catch(() => {});
    setAndroidNotifStatus(getAndroidNotificationStatus());
    return () => {
      active = false;
    };
  }, [tab]);

  const updateTalkNotify = async (patch: Partial<TalkNotificationPrefsDto>) => {
    const next = normalizeTalkNotificationPrefs({ ...talkNotifyPrefs, ...patch });
    setTalkNotifyPrefs(next);
    updateAppSection("talkpass", next);
    try {
      const saved = await api.talkNotificationPrefsSet(next);
      setTalkNotifyPrefs(saved);
      if (!window.SkillPassAndroid) {
        if (patch.bubble_enabled !== undefined || patch.notify_dnd !== undefined) {
          if (saved.bubble_enabled && !saved.notify_dnd) {
            await showTalkBubble();
          } else {
            await hideTalkBubble();
          }
        }
      } else {
        const conn = await getDaemonConnection().catch(() => null);
        if (conn) {
          registerAndroidDaemonForTalkPush(
            conn.url,
            conn.token,
            Boolean(saved.notify_enabled && saved.android_bg_service && !saved.notify_dnd)
          );
        }
        setAndroidNotifStatus(getAndroidNotificationStatus());
      }
    } catch {
      // keep optimistic UI state
    }
  };

  const loadSovAndAudit = () => {
    api
      .getNetworkEgressAudit()
      .then((res) => setEgressAudit(res))
      .catch(() => {});
    api
      .getNetworkMesh()
      .then((res) => setMeshStatus(res))
      .catch(() => {});
    api
      .getVaultAuditChain(20)
      .then((res) => setAuditChain(res))
      .catch(() => {});
  };

  useEffect(() => {
    let active = true;
    api
      .getNetworkSovereignty()
      .then((res) => {
        if (!active || !res?.profile) return;
        setSovDraft(res.profile);
        writeCachedSovereignty(res.profile);
      })
      .catch(() => {});
    api
      .getNetworkEgressAudit()
      .then((res) => {
        if (active) setEgressAudit(res);
      })
      .catch(() => {});
    api
      .getCloudSyncKeyStatus()
      .then((res) => {
        if (active) setCloudSyncKey(res);
      })
      .catch(() => {});
    api
      .getNetworkMesh()
      .then((res) => {
        if (active) setMeshStatus(res);
      })
      .catch(() => {});
    api
      .getVaultAuditChain(20)
      .then((res) => {
        if (active) setAuditChain(res);
      })
      .catch(() => {});
    api
      .getTelemetryPrefs()
      .then((res) => {
        if (active) setTelPrefs(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleCopyInviteUri = async () => {
    const uri = meshStatus?.local_invite_uri || "";
    if (!uri) return;
    try {
      await navigator.clipboard.writeText(uri);
      setSovMsg(tr("Mesh meghívó URI kimásolva a vágólapra.", "Mesh invite URI copied to clipboard."));
    } catch {
      setSovErr(tr("Vágólap másolása sikertelen.", "Failed to copy to clipboard."));
    }
  };

  const handleAddMeshPeer = async () => {
    const uri = meshUriInput.trim();
    if (!uri) return;
    setMeshBusy(true);
    setSovErr(null);
    setSovMsg(null);
    try {
      const res = await api.addNetworkMeshPeer({ uri });
      setMeshUriInput("");
      setMeshStatus((prev) =>
        prev ? { ...prev, static_peers: res.static_peers } : prev
      );
      loadSovAndAudit();
      setSovMsg(
        trf("VPN / LAN mesh gép hozzáadva: {0}", "VPN / LAN mesh peer added: {0}", [
          res.peer?.label || res.peer?.node_id || "",
        ])
      );
    } catch (e) {
      setSovErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMeshBusy(false);
    }
  };

  const handleRemoveMeshPeer = async (nodeId: string) => {
    setMeshBusy(true);
    setSovErr(null);
    try {
      const res = await api.removeNetworkMeshPeer(nodeId);
      setMeshStatus((prev) =>
        prev ? { ...prev, static_peers: res.static_peers } : prev
      );
      loadSovAndAudit();
    } catch (e) {
      setSovErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMeshBusy(false);
    }
  };

  const handleMeshGossipSync = async () => {
    setMeshBusy(true);
    setSovErr(null);
    setSovMsg(null);
    try {
      const res = await api.triggerNetworkMeshGossip();
      setMeshStatus((prev) =>
        prev ? { ...prev, connected_peers: res.connected_peers } : prev
      );
      setSovMsg(
        trf(
          "Mesh szinkron kész: {0}/{1} gép elérve, {2} ismert csomópont.",
          "Mesh gossip complete: {0}/{1} peers reached, {2} known nodes.",
          [res.succeeded, res.attempted, res.connected_peers.length]
        )
      );
    } catch (e) {
      setSovErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMeshBusy(false);
    }
  };

  const handleDownloadComplianceReport = async (fmt: "md" | "json") => {
    setSovErr(null);
    try {
      const content =
        fmt === "md"
          ? await api.getComplianceReportMarkdown()
          : JSON.stringify(await api.getComplianceReportJson(), null, 2);
      const blob = new Blob([content], {
        type: fmt === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `skillpass-compliance-report.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSovMsg(
        tr("Zero-Cloud & GDPR megfelelőségi riport letöltve.", "Zero-Cloud & GDPR compliance report downloaded.")
      );
    } catch (e) {
      setSovErr(e instanceof Error ? e.message : String(e));
    }
  };

  const sovEffective = useMemo(
    () => resolveEffectiveEndpoints(sovDraft),
    [sovDraft]
  );

  const handleSaveSovereignty = async (nextProfile: NetworkSovereigntyProfile) => {
    setSovBusy(true);
    setSovMsg(null);
    setSovErr(null);
    try {
      const res = await api.saveNetworkSovereignty(nextProfile);
      const saved = res?.profile || nextProfile;
      setSovDraft(saved);
      writeCachedSovereignty(saved);
      loadSovAndAudit();
      setSovMsg(
        res?.restart_recommended
          ? tr(
              "Hálózati szuverenitás mentve. Új P2P kapcsolatokhoz ajánlott az újraindítás.",
              "Network sovereignty saved. App restart is recommended for new P2P connections."
            )
          : tr(
              "Hálózati szuverenitás és végpontok elmentve.",
              "Network sovereignty and endpoints saved."
            )
      );
    } catch (e) {
      setSovErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSovBusy(false);
    }
  };

  const loadProfileHistory = () => {
    api
      .profileHistoryList()
      .then((list) => setProfileHistory(list))
      .catch(() => {});
  };

  useEffect(() => {
    if (!profileConfig) return;
    setProfileDraft((prev) => {
      if (!prev || profileConfig.updated_at_ms !== lastSyncedUpdatedAtRef.current) {
        lastSyncedUpdatedAtRef.current = profileConfig.updated_at_ms;
        return profileConfig;
      }
      return prev;
    });
  }, [profileConfig]);

  // (Dictionary Editor moved to lazy-loaded LanguageStudio component)

  // Workspaces state
  const [newWsName, setNewWsName] = useState("");
  const [wsBusy, setWsBusy] = useState(false);
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const [editWsName, setEditWsName] = useState("");
  const [editWsDesc, setEditWsDesc] = useState("");
  const [editWsColor, setEditWsColor] = useState("#2563EB");
  const [editWsMembers, setEditWsMembers] = useState<WorkspaceMemberDto[]>([]);
  const [editWsDataSources, setEditWsDataSources] = useState<WorkspaceDataSourceDto[]>([]);
  const [newMemberLabel, setNewMemberLabel] = useState("");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<WorkspaceMemberDto["role"]>("restricted_app");
  const [newDsName, setNewDsName] = useState("");
  const [newDsKind, setNewDsKind] = useState<WorkspaceDataSourceDto["kind"]>("learning_db");
  const [newDsUri, setNewDsUri] = useState("");

  // DrivePass per-drive & per-file SkillPass.space sync state
  const [drives, setDrives] = useState<DriveSummaryDto[]>([]);
  const [expandedDriveId, setExpandedDriveId] = useState<string | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileEntryDto[]>([]);
  const [driveFileQuery, setDriveFileQuery] = useState("");
  const [driveBusyId, setDriveBusyId] = useState<string | null>(null);
  const [driveSyncMsg, setDriveSyncMsg] = useState<string | null>(null);

  useEffect(() => {
    if (tab === "profile") {
      api
        .drivesList()
        .then((list) => setDrives(list.filter((d) => !d.id.startsWith("remote::"))))
        .catch(() => {});
      loadProfileHistory();
    }
  }, [tab]);

  useEffect(() => {
    if (!expandedDriveId) {
      setDriveFiles([]);
      return;
    }
    api
      .driveFiles(expandedDriveId, driveFileQuery.trim() || undefined, 300)
      .then(setDriveFiles)
      .catch(() => setDriveFiles([]));
  }, [expandedDriveId, driveFileQuery]);

  // Updates state
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [installingTag, setInstallingTag] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState<{
    active: boolean;
    phase: string;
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
  } | null>(null);
  const [installStatusMsg, setInstallStatusMsg] = useState<string | null>(null);
  const [installErrorMsg, setInstallErrorMsg] = useState<string | null>(null);
  const [expandedReleases, setExpandedReleases] = useState<Record<string, boolean>>({});
  const [updatePrefs, setUpdatePrefs] = useState<UpdatePrefsDto>({
    mode: "notify",
    check_interval_hours: 6,
    check_interval_minutes: 10,
    keep_rollback_count: 3,
    auto_backup_before_update: true,
  });
  const [localRollbacks, setLocalRollbacks] = useState<LocalRollbackVersionDto[]>([]);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [cleaningUpdateCache, setCleaningUpdateCache] = useState(false);
  const [cacheCleanupNote, setCacheCleanupNote] = useState<string | null>(null);
  const [liveDiskStatus, setLiveDiskStatus] = useState<CleanPassDiskStatusDto | null>(null);
  const [checkingDiskSpace, setCheckingDiskSpace] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);

  const checkLiveDiskSpace = async () => {
    setCheckingDiskSpace(true);
    try {
      const ds = await api.getCleanPassDiskStatus();
      setLiveDiskStatus(ds);
      if (ds.available_bytes >= 350 * 1024 * 1024) {
        setUpdateProgress((prev) => {
          if (
            prev &&
            !prev.active &&
            prev.error &&
            /no space|os error 28|tárhely|insufficient storage|disk full|112/i.test(prev.error)
          ) {
            return null;
          }
          return prev;
        });
      }
    } catch {
      // ignore transient error
    } finally {
      setCheckingDiskSpace(false);
    }
  };

  const loadUpdaterMeta = async () => {
    try {
      const [prefs, rbs] = await Promise.all([
        api.getUpdatePrefs(),
        api.listLocalRollbacks(),
      ]);
      setUpdatePrefs(prefs);
      setLocalRollbacks(rbs);
    } catch {
      // ignore offline load failure
    }
  };

  useEffect(() => {
    if (tab === "updates" && !mobileStoreBuild) {
      setLatestNotesExpanded(false);
      if (updatesBodyRef.current) updatesBodyRef.current.scrollTop = 0;
      void loadUpdaterMeta();
      void checkLiveDiskSpace();
      void api
        .getUpdateProgress()
        .then((p) => {
          if (p.phase !== "idle") {
            setUpdateProgress((prev) => clampMonotonicUpdateProgress(prev, p));
          }
        })
        .catch(() => {});
      void api
        .getSystemCompatibility()
        .then(setCompatInfo)
        .catch(() => {});
    }
  }, [tab, mobileStoreBuild]);

  useEffect(() => {
    if (tab !== "updates" || mobileStoreBuild) return;
    if (installingTag === null && !updateProgress?.active) return;
    const timer = window.setInterval(() => {
      void api
        .getUpdateProgress()
        .then((p) => setUpdateProgress((prev) => clampMonotonicUpdateProgress(prev, p)))
        .catch(() => {});
    }, 300);
    return () => window.clearInterval(timer);
  }, [tab, mobileStoreBuild, installingTag, updateProgress?.active]);

  const newestRelease =
    updateStatus?.releases?.find((r) => r.is_newer) || updateStatus?.releases?.[0] || null;
  const newestFallback = newestRelease
    ? guessOsAssetFallback(
        updateStatus?.repo || "superskiller/skillpass-space",
        newestRelease.tag,
        updateStatus?.target || ""
      )
    : null;
  const newestDownloadUrl =
    newestRelease?.recommended_download_url || newestFallback?.url || "";
  const newestAssetName =
    newestRelease?.recommended_asset_name || newestFallback?.name || "";

  const handleInstallRelease = async (
    tag: string,
    downloadUrl: string,
    assetName?: string
  ) => {
    setInstallErrorMsg(null);
    setInstallStatusMsg(null);
    if (mobileStoreBuild) {
      setInstallStatusMsg(
        tr(
          "Mobil áruházi kiadásban a frissítéseket a Google Play / Apple App Store kezeli.",
          "In mobile store builds, updates are managed by Google Play / Apple App Store."
        )
      );
      return;
    }
    if (!downloadUrl) return;
    const isAndroid =
      typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
    if (isAndroid) {
      const targetApkUrl =
        downloadUrl.includes(".apk")
          ? downloadUrl
          : "https://updates.skillpass.space/latest/SkillPass-Space-Android-arm64.apk";
      openExternalBrowserUrl(targetApkUrl);
      setInstallStatusMsg(
        tr(
          "Hitelesített .apk telepítő letöltése megnyitva a böngészőben. Koppints a letöltött fájlra a frissítéshez!",
          "Opened verified .apk installer in system browser. Tap the downloaded file to update!"
        )
      );
      return;
    }
    setInstallingTag(tag);
    try {
      const res = await api.updatesInstall({
        download_url: downloadUrl,
        asset_name: assetName,
        tag,
        silent: true,
      });
      await loadUpdaterMeta();
      setInstallStatusMsg(
        res.detail ||
          (trf("Frissítés telepítve ({0}).", "Update installed ({0}).", [res.path]))
      );
    } catch (e) {
      setInstallErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setInstallingTag(null);
    }
  };

  const privacyLegalCard = (
    <div className="ws-subeditor-box" style={{ gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div>
          <strong>
            {tr("Adatvédelem, ÁSZF & Fióktörlés (GDPR / Store)", "Privacy, Terms & Account Deletion")}
          </strong>
          <div className="muted-sm">
            {tr(
              "A SkillPass.ID fiókod és felhős adataid bármikor áttekinthetők vagy véglegesen törölhetők.",
              "Inspect or permanently delete your SkillPass.ID account and synced cloud data at any time."
            )}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn-sm"
            onClick={() => openExternalBrowserUrl("https://superskiller.com/privacy")}
          >
            <ExternalLink size={12} /> {tr("Adatvédelem", "Privacy Policy")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => openExternalBrowserUrl("https://skillpass.space/aszf")}
          >
            <ExternalLink size={12} /> {tr("Early Alpha ÁSZF", "Alpha Terms")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => openExternalBrowserUrl("https://superskiller.com/terms")}
          >
            <ExternalLink size={12} /> {tr("ÁSZF", "Terms")}
          </button>
          <button
            type="button"
            className="btn-sm danger"
            onClick={() =>
              openExternalBrowserUrl("https://superskiller.com/privacy#account-deletion")
            }
          >
            <Trash2 size={12} /> {tr("Fiók és adatok törlése", "Delete Account & Data")}
          </button>
        </div>
      </div>
    </div>
  );

  // Diagnostics state
  const [diag, setDiag] = useState<DiagnosticsPayload | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagClient, setDiagClient] = useState<ClientDiagnosticsSnapshot>(() =>
    getClientDiagnosticsSnapshot()
  );
  const [diagLoading, setDiagLoading] = useState(false);
  const [ticketCopied, setTicketCopied] = useState(false);
  const [compatInfo, setCompatInfo] = useState<HostCompatibilityDto | null>(null);
  const [showCompatMatrix, setShowCompatMatrix] = useState(false);
  const [lanBridge, setLanBridge] = useState<LanBridgeStatusDto | null>(null);
  const [lanBridgeBusy, setLanBridgeBusy] = useState(false);
  const [lanBridgeErr, setLanBridgeErr] = useState<string | null>(null);
  const [crashLogText, setCrashLogText] = useState<string>("");

  const loadDiagnostics = async () => {
    setDiagLoading(true);
    setDiagError(null);
    setDiagClient(getClientDiagnosticsSnapshot());
    try {
      const [res, crashRes] = await Promise.all([
        api.diagnostics(),
        api.diagnosticsCrashLog().catch(() => ({ has_log: false, log: "" })),
      ]);
      setDiag(res);
      const androidCrash = getAndroidCrashLog().trim();
      const combinedCrash = [androidCrash ? `=== Android Crash Log ===\n${androidCrash}` : "", crashRes.log.trim()]
        .filter(Boolean)
        .join("\n\n");
      setCrashLogText(combinedCrash);
    } catch (e) {
      setDiag(null);
      setDiagError(e instanceof Error ? e.message : String(e));
      const androidCrash = getAndroidCrashLog().trim();
      if (androidCrash) setCrashLogText(`=== Android Crash Log ===\n${androidCrash}`);
    } finally {
      setDiagClient(getClientDiagnosticsSnapshot());
      setDiagLoading(false);
    }
    api
      .getSystemCompatibility()
      .then(setCompatInfo)
      .catch(() => {});
    api
      .getLanBridge()
      .then(setLanBridge)
      .catch(() => {});
  };

  // Desktop autostart state (null on mobile/web)
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);

  useEffect(() => {
    getAutostartEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(null));
  }, []);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (tab === "support") {
      void loadDiagnostics();
    }
  }, [tab]);

  const diagText = useMemo(() => {
    const aDev = diagClient.androidDevice;
    const lines: string[] = [
      `=== SkillPass Space Diagnostics Report ===`,
      `Generated: ${new Date().toISOString()}`,
      `App Version: v${diag?.version || updateStatus?.current_version || APP_VERSION_FALLBACK}`,
      "",
      `[APP & DEVICE]`,
      `OS / Arch: ${diag?.os || "?"} / ${diag?.arch || "?"}${diag?.hostname ? ` (${diag.hostname})` : ""}`,
      `Platform / Viewport: ${diagClient.platform || "?"} · ${diagClient.viewport || "?"}`,
      `WebView Origin: ${diagClient.origin}`,
      `Tauri Runtime: ${diagClient.isTauri ? "yes" : "no"}`,
      `User-Agent: ${diagClient.userAgent}`,
    ];
    if (aDev) {
      lines.push(
        `Android Device: ${aDev.manufacturer || ""} ${aDev.model || ""} (${aDev.device || ""}) · Android ${aDev.android_version || "?"} (API ${aDev.sdk_int ?? "?"}) · ABIs: ${aDev.abis || "?"}`,
        `Android Package: ${aDev.package_name || "?"} (${aDev.app_version || "?"})`
      );
    }
    lines.push(
      "",
      `[DAEMON & TRANSPORT]`,
      `Transport Mode: ${diagClient.transport}`,
      `Daemon URL: ${diagClient.daemonUrl}`,
      `Daemon Diagnostics Fetch: ${diagError ? `FAILED (${diagError})` : diag ? "OK" : diagLoading ? "loading" : "unavailable"}`
    );
    if (diag?.data_dirs) {
      lines.push(
        `Home Dir: ${diag.data_dirs.home_dir || "(unset)"}`,
        `Workspaces Dir: ${diag.data_dirs.workspaces_dir}`,
        `Locales Dir: ${diag.data_dirs.locales_dir}`,
        `Snapshots Dir: ${diag.data_dirs.snapshots_dir}`
      );
    }
    lines.push("", `[PERMISSIONS & STORAGE]`);
    if (aDev) {
      lines.push(
        `Android All-Files Permission (MANAGE_EXTERNAL_STORAGE): ${aDev.all_files_access ? "GRANTED" : "MISSING"}`,
        `Android /storage/emulated/0 Java CanRead: ${aDev.storage_root_readable} (entries: ${aDev.storage_root_entries ?? -1})`
      );
    }
    if (diag?.storage) {
      lines.push(
        `Rust Home Readable: ${diag.storage.home_readable}`,
        `Volumes Detected (${diag.storage.volumes_count}): ${diag.storage.volume_labels.join(", ") || "none"}`
      );
      if (diag.storage.android_storage_readable != null) {
        lines.push(
          `Android /storage/emulated/0 Rust ReadDir: ${diag.storage.android_storage_readable} (entries: ${diag.storage.android_storage_entries ?? "?"})`
        );
      }
    }
    lines.push("", `[AUTH & P2P SYNC]`);
    if (diag?.auth) {
      lines.push(
        `SkillPass.ID Auth: ${diag.auth.authenticated ? "authenticated" : "signed_out"} (${diag.auth.issuer_url})`,
        `Token Store Backend: ${diag.auth.token_store_backend}`,
        `Auth Last Error: ${diag.auth.last_error || "none"}`
      );
    } else {
      lines.push(`SkillPass.ID UI Auth State: ${authAuthenticated ? "authenticated" : "signed_out"}`);
    }
    if (diag?.sync) {
      lines.push(
        `P2P Sync: ${diag.sync.enabled ? (diag.sync.running ? "running" : "paused") : "disabled"} · Peers online: ${diag.sync.peers_online}/${diag.sync.peers_total}`,
        `Sync Dir: ${diag.sync.sync_dir || "(unset)"}`,
        `Sync Last Error: ${diag.sync.last_error || "none"}`
      );
    }
    lines.push(
      `Transfers: ${diag?.total_jobs ?? 0} total, ${diag?.active_jobs ?? 0} active`,
      "",
      `[RECENT CLIENT / API ERRORS (${diagClient.recentErrors.length})]`
    );
    if (diagClient.recentErrors.length === 0) {
      lines.push("none");
    } else {
      for (const err of diagClient.recentErrors) {
        lines.push(`- [${err.time}] (${err.transport}) ${err.endpoint}: ${err.error}`);
      }
    }
    lines.push("", `[RECENT TRANSFER ERRORS (${diag?.recent_errors?.length ?? 0})]`);
    if (!diag?.recent_errors?.length) {
      lines.push("none");
    } else {
      for (const e of diag.recent_errors) {
        lines.push(`- [${e.job_id}] ${e.source_path}: ${e.error || ""}`);
      }
    }
    return lines.join("\n");
  }, [authAuthenticated, diag, diagClient, diagError, diagLoading, updateStatus?.current_version]);

  const exportDiagTxt = () => {
    const blob = new Blob([diagText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `skillpass-diagnostics-v${diag?.version || updateStatus?.current_version || APP_VERSION_FALLBACK}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const mailtoHref = `mailto:support@skillpass.id?subject=${encodeURIComponent(
    `SkillPass Support (${diag?.version || ""})`
  )}&body=${encodeURIComponent(`\n\n---\n${diagText}`)}`;

  const issueHref = `https://github.com/superskiller/skillpass-space/issues/new?title=${encodeURIComponent(
    `SkillPass Issue`
  )}&body=${encodeURIComponent(diagText)}`;

  const ticketUrl = `https://skillpass.id/${tr("hu", "en")}/account/tickets/add`;

  const openSkillPassTicket = async () => {
    try {
      await navigator.clipboard?.writeText(diagText);
      setTicketCopied(true);
      window.setTimeout(() => setTicketCopied(false), 3200);
    } catch {
      // Ignore clipboard permission failure
    }
    openExternalBrowserUrl(ticketUrl);
  };

  const resolvedAppSettings = useMemo<AppSettingsBundle>(() => {
    const base = defaultAppSettings();
    const cur = profileDraft?.sections?.app_settings;
    if (!cur) return base;
    return {
      filepass: { ...base.filepass, ...cur.filepass },
      editpass: { ...base.editpass, ...cur.editpass },
      projectpass: { ...base.projectpass, ...cur.projectpass },
      talkpass: { ...base.talkpass, ...cur.talkpass },
      drivepass: { ...base.drivepass, ...cur.drivepass },
      remotepass: { ...base.remotepass, ...cur.remotepass },
      agentpass: { ...base.agentpass, ...cur.agentpass },
      vault: { ...base.vault, ...cur.vault },
    };
  }, [profileDraft?.sections?.app_settings]);

  const updateAppSection = <K extends keyof AppSettingsBundle>(
    section: K,
    patch: Partial<AppSettingsBundle[K]>
  ) => {
    if (!profileDraft) return;
    const nextBundle: AppSettingsBundle = {
      ...resolvedAppSettings,
      [section]: {
        ...resolvedAppSettings[section],
        ...patch,
      },
    };
    setProfileDraft({
      ...profileDraft,
      sections: {
        ...profileDraft.sections,
        app_settings: nextBundle,
      },
    });
  };

  const navItems: Array<{
    id: SettingsTab;
    icon: React.ReactNode;
    iconBg: string;
    iconColor: string;
    title: string;
    sub: string;
    badge?: string;
    badgeOk?: boolean;
    alertDot?: boolean;
  }> = [
    {
      id: "general",
      icon: <Sliders size={14} />,
      iconBg: "rgba(37, 99, 235, 0.12)",
      iconColor: "#2563eb",
      title: t("settings.nav.general"),
      sub: t("settings.nav.general_sub"),
    },
    {
      id: "security",
      icon: <ShieldCheck size={14} />,
      iconBg: "rgba(16, 185, 129, 0.12)",
      iconColor: "#059669",
      title: tr("Biztonság & Audit", "Security & Audit"),
      sub: tr("Adatvédelem, pajzs & napló", "Privacy, shield & audit log"),
    },
    {
      id: "profile",
      icon: <Cloud size={14} />,
      iconBg: "rgba(16, 185, 129, 0.12)",
      iconColor: "#059669",
      title: t("settings.nav.sync"),
      sub: t("settings.nav.sync_sub"),
      badge: profileDraft?.sync_mask.cloud_sync_enabled ? tr("BE", "ON") : tr("KI", "OFF"),
      badgeOk: Boolean(profileDraft?.sync_mask.cloud_sync_enabled),
    },
    {
      id: "apps",
      icon: <Sparkles size={14} />,
      iconBg: "rgba(124, 58, 237, 0.12)",
      iconColor: "#7c3aed",
      title: t("settings.nav.apps"),
      sub: t("settings.nav.apps_sub"),
    },
    {
      id: "workspaces",
      icon: <Layers size={14} />,
      iconBg: "rgba(8, 145, 178, 0.12)",
      iconColor: "#0891b2",
      title: t("settings.tab.workspaces"),
      sub: t("settings.nav.workspaces_sub"),
    },
    {
      id: "i18n",
      icon: <Globe size={14} />,
      iconBg: "rgba(217, 119, 6, 0.12)",
      iconColor: "#d97706",
      title: t("settings.tab.i18n"),
      sub: t("settings.nav.i18n_sub"),
    },
    {
      id: "updates",
      icon: <Download size={14} />,
      iconBg: updateStatus?.update_available ? "rgba(239, 68, 68, 0.12)" : "rgba(16, 185, 129, 0.12)",
      iconColor: updateStatus?.update_available ? "#dc2626" : "#059669",
      title: t("settings.tab.updates"),
      sub: updateStatus?.update_available
        ? trf("Új: {0}", "New: {0}", [updateStatus.latest_version || ""])
        : `v${updateStatus?.current_version || APP_VERSION_FALLBACK}`,
      alertDot: Boolean(!mobileStoreBuild && updateStatus?.update_available),
    },
    {
      id: "support",
      icon: <LifeBuoy size={14} />,
      iconBg: "rgba(100, 116, 139, 0.14)",
      iconColor: "#475569",
      title: t("settings.tab.support"),
      sub: t("settings.nav.support_sub"),
    },
  ];

  const wizardUpdateModeLabel =
    updatePrefs.mode === "auto"
      ? tr("Automatikus (Ajánlott)", "Automatic (Recommended)")
      : updatePrefs.mode === "notify"
      ? tr("1 kattintásos értesítés", "1-Click notify")
      : tr("Csak kézi", "Manual only");

  return (
    <div className="modal-backdrop">
      <div className="modal-box settings-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h3>{t("settings.title")}</h3>
              {draftSavedAt && (
                <span className="pill-badge ok" style={{ fontSize: 10 }}>
                  <Check size={10} /> {tr("Piszkozat mentve", "Draft auto-saved")}
                </span>
              )}
            </div>
            <span className="muted-sm">{t("settings.subtitle")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              className={`btn-sm ${wizardOpen ? "primary" : ""}`}
              data-testid="settings-wizard-toggle"
              onClick={() => {
                setWizardStep(1);
                setWizardOpen((v) => !v);
              }}
            >
              <Sparkles size={13} />
              <span>
                {wizardOpen
                  ? tr("Összes beállítás", "All settings")
                  : tr("Gyors varázsló", "Quick wizard")}
              </span>
            </button>
            <button className="icon-btn" data-testid="settings-close-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="settings-shell-2col">
          <aside className="settings-sidebar">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-btn ${!wizardOpen && tab === item.id ? "active" : ""}`}
                onClick={() => {
                  setWizardOpen(false);
                  setTab(item.id);
                }}
              >
                <span
                  className="sp-kit-icon-badge sm sp-settings-nav-ico"
                  style={{ background: item.iconBg, color: item.iconColor }}
                >
                  {item.icon}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="settings-nav-title">
                    <span className="truncate">{item.title}</span>
                    {item.alertDot && <span className="sp-settings-nav-dot" aria-hidden="true" />}
                    {item.badge && (
                      <span className={`pill-badge ${item.badgeOk ? "ok" : ""}`}>
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <div className="settings-nav-sub">{item.sub}</div>
                </div>
              </button>
            ))}
          </aside>

          <div className="settings-content">
        {wizardOpen && (
          <div className="settings-body" data-testid="settings-guided-wizard">
            <KitCard accentColor="#2563eb" padding="16px 18px">
              <div className="sp-upd-wizard-card">
                <div>
                  <strong style={{ fontSize: 15, color: "var(--text)" }}>
                    {tr("Egyszerű Beállítás Varázsló", "Easy Setup Wizard")}
                  </strong>
                  <div className="muted-sm" style={{ marginTop: 2 }}>
                    {tr(
                      "Állítsd be a legfontosabbakat 4 gyors lépésben — bármikor módosíthatod később.",
                      "Configure the essentials in 4 quick steps — you can change anything anytime."
                    )}
                  </div>
                </div>

                <KitWizardStepper
                  activeStep={wizardStep}
                  onSelectStep={setWizardStep}
                  steps={[
                    { id: 1, title: tr("Nyelv & Téma", "Language & Theme"), subtitle: tr("Megjelenés", "Appearance") },
                    { id: 2, title: tr("Adatvédelem", "Privacy"), subtitle: tr("EU / Offline", "EU / Offline") },
                    { id: 3, title: tr("Frissítések", "Updates"), subtitle: tr("Biztonságos csere", "Safe install") },
                    { id: 4, title: tr("Kész!", "Done!"), subtitle: tr("Összegzés", "Summary") },
                  ]}
                />

                {wizardStep === 1 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                    <LanguageSwitcher
                      variant="cards"
                      value={lang}
                      onChange={setLang}
                      onManageLanguages={() => {
                        setWizardOpen(false);
                        setTab("i18n");
                      }}
                    />
                    <div className="sp-theme-choice-grid">
                      <KitCard
                        interactive
                        accentColor={theme === "light" ? "#2563eb" : "#cbd5e1"}
                        padding="12px 14px"
                        onClick={() => onChangeTheme("light")}
                      >
                        <div className="sp-theme-choice-card">
                          <span
                            className="sp-kit-icon-badge"
                            style={{ background: "rgba(245, 158, 11, 0.14)", color: "#d97706" }}
                          >
                            <Sun size={16} />
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <strong style={{ fontSize: 13 }}>{tr("Világos mód", "Light mode")}</strong>
                            <div className="muted-sm">{tr("Tiszta fehér, minimalista megjelenés", "Clean minimalist white canvas")}</div>
                          </div>
                          {theme === "light" && <CheckCircle2 size={16} color="#2563eb" />}
                        </div>
                      </KitCard>
                      <KitCard
                        interactive
                        accentColor={theme === "dark" ? "#3b82f6" : "#cbd5e1"}
                        padding="12px 14px"
                        onClick={() => onChangeTheme("dark")}
                      >
                        <div className="sp-theme-choice-card">
                          <span
                            className="sp-kit-icon-badge"
                            style={{ background: "rgba(79, 70, 229, 0.14)", color: "#4f46e5" }}
                          >
                            <Moon size={16} />
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <strong style={{ fontSize: 13 }}>{tr("Sötét mód", "Dark mode")}</strong>
                            <div className="muted-sm">{tr("Kíméli a szemet félhomályban", "Easy on the eyes in low light")}</div>
                          </div>
                          {theme === "dark" && <CheckCircle2 size={16} color="#3b82f6" />}
                        </div>
                      </KitCard>
                    </div>
                  </div>
                )}

                {wizardStep === 2 && (
                  <div className="sp-theme-choice-grid">
                    <KitCard
                      interactive
                      accentColor={sovDraft.mode === "eu_cosmos" ? "#10b981" : "#cbd5e1"}
                      padding="14px 16px"
                      onClick={() => void handleSaveSovereignty({ mode: "eu_cosmos" })}
                    >
                      <div className="sp-upd-mode-card">
                        <div className="sp-upd-mode-head">
                          <span
                            className="sp-kit-icon-badge"
                            style={{ background: "rgba(16, 185, 129, 0.12)", color: "#059669" }}
                          >
                            <ShieldCheck size={16} />
                          </span>
                          {sovDraft.mode === "eu_cosmos" && (
                            <span className="pill-badge ok">{tr("Aktív", "Active")}</span>
                          )}
                        </div>
                        <div className="sp-upd-mode-title">
                          {tr("EU Szuverén (Ajánlott)", "EU Sovereign (Recommended)")}
                        </div>
                        <div className="muted-sm">
                          {tr(
                            "EU-s szerverek, 0 Big-Tech függés, végponttól végpontig titkosított szinkron és frissítés.",
                            "EU servers, zero Big-Tech lock-in, end-to-end encrypted sync and safe updates."
                          )}
                        </div>
                      </div>
                    </KitCard>

                    <KitCard
                      interactive
                      accentColor={sovDraft.mode === "local_only" ? "#f59e0b" : "#cbd5e1"}
                      padding="14px 16px"
                      onClick={() => void handleSaveSovereignty({ ...sovDraft, mode: "local_only" })}
                    >
                      <div className="sp-upd-mode-card">
                        <div className="sp-upd-mode-head">
                          <span
                            className="sp-kit-icon-badge"
                            style={{ background: "rgba(245, 158, 11, 0.14)", color: "#d97706" }}
                          >
                            <EyeOff size={16} />
                          </span>
                          {sovDraft.mode === "local_only" && (
                            <span className="pill-badge warn">{tr("Aktív", "Active")}</span>
                          )}
                        </div>
                        <div className="sp-upd-mode-title">
                          {tr("Teljes Offline (0 internet)", "Full Offline (0 internet)")}
                        </div>
                        <div className="muted-sm">
                          {tr(
                            "Semmilyen adat nem hagyja el a gépedet vagy a helyi hálózatot (Air-Gapped mód).",
                            "No data ever leaves your machine or local network (Air-Gapped mode)."
                          )}
                        </div>
                      </div>
                    </KitCard>
                  </div>
                )}

                {wizardStep === 3 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div className="sp-upd-mode-grid">
                      {(
                        [
                          {
                            id: "auto" as const,
                            color: "#10b981",
                            bg: "rgba(16, 185, 129, 0.12)",
                            icon: <Zap size={15} />,
                            title: tr("Automatikus (Ajánlott)", "Automatic (Recommended)"),
                            desc: tr(
                              "A háttérben biztonságosan letölti és felkészíti a legújabb verziót.",
                              "Automatically downloads and stages the latest release safely."
                            ),
                          },
                          {
                            id: "notify" as const,
                            color: "#2563eb",
                            bg: "rgba(37, 99, 235, 0.12)",
                            icon: <Bell size={15} />,
                            title: tr("1 kattintásos értesítés", "1-Click notify"),
                            desc: tr(
                              "Piros jelzéssel szól, és egy gombnyomással frissíthetsz, amikor jó.",
                              "Alerts you with a badge so you can update in 1 click when ready."
                            ),
                          },
                          {
                            id: "manual" as const,
                            color: "#64748b",
                            bg: "rgba(100, 116, 139, 0.14)",
                            icon: <Clock size={15} />,
                            title: tr("Csak kézi", "Manual only"),
                            desc: tr(
                              "A figyelő jelzi az új verziót, de csak te indítasz letöltést.",
                              "Watcher notifies you of new versions; nothing downloads until you click."
                            ),
                          },
                        ]
                      ).map((m) => {
                        const active = updatePrefs.mode === m.id;
                        return (
                          <KitCard
                            key={m.id}
                            interactive
                            accentColor={active ? m.color : "#cbd5e1"}
                            padding="12px 14px"
                            onClick={async () => {
                              const saved = await api.saveUpdatePrefs({ ...updatePrefs, mode: m.id });
                              setUpdatePrefs(saved);
                            }}
                          >
                            <div className="sp-upd-mode-card">
                              <div className="sp-upd-mode-head">
                                <span
                                  className="sp-kit-icon-badge sm"
                                  style={{ background: m.bg, color: m.color }}
                                >
                                  {m.icon}
                                </span>
                                {active && <CheckCircle2 size={15} color={m.color} />}
                              </div>
                              <div className="sp-upd-mode-title">{m.title}</div>
                              <div className="muted-sm">{m.desc}</div>
                            </div>
                          </KitCard>
                        );
                      })}
                    </div>

                    {!mobileStoreBuild && updateStatus?.update_available && newestDownloadUrl && (
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={installingTag !== null}
                        onClick={() => {
                          setWizardOpen(false);
                          setTab("updates");
                          void handleInstallRelease(
                            newestRelease?.tag || updateStatus.latest_version || "latest",
                            newestDownloadUrl,
                            newestAssetName
                          );
                        }}
                      >
                        <Download size={14} />
                        <span>
                          {trf("Új verzió telepítése most ({0})", "Install new version now ({0})", [
                            updateStatus.latest_version || "",
                          ])}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {wizardStep === 4 && (
                  <div className="sp-upd-summary-grid">
                    <div className="sp-upd-summary-item">
                      <Globe size={16} color="#2563eb" />
                      <div style={{ minWidth: 0 }}>
                        <div className="muted-sm">{tr("Nyelv", "Language")}</div>
                        <strong>{lang.toUpperCase()}</strong>
                      </div>
                    </div>
                    <div className="sp-upd-summary-item">
                      {theme === "dark" ? <Moon size={16} color="#4f46e5" /> : <Sun size={16} color="#d97706" />}
                      <div style={{ minWidth: 0 }}>
                        <div className="muted-sm">{tr("Téma", "Theme")}</div>
                        <strong>{theme === "dark" ? tr("Sötét mód", "Dark mode") : tr("Világos mód", "Light mode")}</strong>
                      </div>
                    </div>
                    <div className="sp-upd-summary-item">
                      <ShieldCheck size={16} color={sovDraft.mode === "local_only" ? "#d97706" : "#059669"} />
                      <div style={{ minWidth: 0 }}>
                        <div className="muted-sm">{tr("Hálózat", "Network")}</div>
                        <strong>
                          {sovDraft.mode === "local_only"
                            ? tr("Teljes Offline", "Full Offline")
                            : tr("EU Szuverén", "EU Sovereign")}
                        </strong>
                      </div>
                    </div>
                    <div className="sp-upd-summary-item">
                      <Download size={16} color="#2563eb" />
                      <div style={{ minWidth: 0 }}>
                        <div className="muted-sm">{tr("Frissítés", "Updates")}</div>
                        <strong>{wizardUpdateModeLabel}</strong>
                      </div>
                    </div>
                  </div>
                )}

                <div className="sp-settings-wizard-bar">
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={wizardStep <= 1}
                    onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
                  >
                    <ArrowLeft size={13} />
                    <span>{tr("Vissza", "Back")}</span>
                  </button>
                  {wizardStep < 4 ? (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => setWizardStep((s) => Math.min(4, s + 1))}
                    >
                      <span>{tr("Tovább", "Next")}</span>
                      <ArrowRight size={13} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => setWizardOpen(false)}
                    >
                      <Check size={13} />
                      <span>{tr("Befejezés", "Finish")}</span>
                    </button>
                  )}
                </div>
              </div>
            </KitCard>
          </div>
        )}

        {!wizardOpen && tab === "general" && (
          <div className="settings-body">
            <div className="settings-benefit-box">
              <Sparkles size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>{t("settings.benefit.title")}</strong>
                {t("settings.benefit.general")}
              </div>
            </div>
            <LanguageSwitcher
              variant="cards"
              value={lang}
              onChange={setLang}
              onManageLanguages={() => setTab("i18n")}
            />

            <div className="sp-theme-choice-grid">
              <KitCard
                interactive
                accentColor={theme === "light" ? "#2563eb" : "#cbd5e1"}
                padding="12px 14px"
                onClick={() => onChangeTheme("light")}
              >
                <div className="sp-theme-choice-card">
                  <span
                    className="sp-kit-icon-badge"
                    style={{ background: "rgba(245, 158, 11, 0.14)", color: "#d97706" }}
                  >
                    <Sun size={16} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ fontSize: 13 }}>{t("topbar.theme.light")}</strong>
                    <div className="muted-sm">{tr("Tiszta fehér, minimalista megjelenés", "Clean minimalist white canvas")}</div>
                  </div>
                  {theme === "light" && <CheckCircle2 size={16} color="#2563eb" />}
                </div>
              </KitCard>
              <KitCard
                interactive
                accentColor={theme === "dark" ? "#3b82f6" : "#cbd5e1"}
                padding="12px 14px"
                onClick={() => onChangeTheme("dark")}
              >
                <div className="sp-theme-choice-card">
                  <span
                    className="sp-kit-icon-badge"
                    style={{ background: "rgba(79, 70, 229, 0.14)", color: "#4f46e5" }}
                  >
                    <Moon size={16} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ fontSize: 13 }}>{t("topbar.theme.dark")}</strong>
                    <div className="muted-sm">{tr("Kíméli a szemet félhomályban", "Easy on the eyes in low light")}</div>
                  </div>
                  {theme === "dark" && <CheckCircle2 size={16} color="#3b82f6" />}
                </div>
              </KitCard>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <KitOptionToggleCard
                checked={showHidden}
                onChange={onChangeShowHidden}
                icon={<EyeOff size={15} />}
                iconBg="rgba(100, 116, 139, 0.14)"
                iconColor="#475569"
                title={t("settings.show_hidden")}
                description={t("help.show_hidden")}
              />
              <KitOptionToggleCard
                checked={defaultVerify}
                onChange={onChangeDefaultVerify}
                icon={<ShieldCheck size={15} />}
                iconBg="rgba(16, 185, 129, 0.12)"
                iconColor="#059669"
                title={t("settings.verify_default")}
                description={t("help.verify_blake3")}
              />
              {autostart !== null && (
                <KitOptionToggleCard
                  checked={autostart}
                  disabled={autostartBusy}
                  onChange={async (next) => {
                    setAutostartBusy(true);
                    try {
                      const applied = await setAutostartEnabled(next);
                      setAutostart(applied);
                    } finally {
                      setAutostartBusy(false);
                    }
                  }}
                  icon={<Zap size={15} />}
                  iconBg="rgba(37, 99, 235, 0.12)"
                  iconColor="#2563eb"
                  title={t("settings.general.autostart")}
                />
              )}
            </div>

            <label className="modal-field">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {t("settings.conflict_default")}
                <HelpTip text={t("help.conflict_policy")} />
              </span>
              <select
                value={defaultConflict}
                onChange={(e) =>
                  onChangeDefaultConflict(e.target.value as ConflictPolicy)
                }
              >
                <option value="overwrite_newer">{t("modal.conflict.overwrite_newer")}</option>
                <option value="overwrite">{t("modal.conflict.overwrite")}</option>
                <option value="skip">{t("modal.conflict.skip")}</option>
                <option value="rename">{t("modal.conflict.rename")}</option>
              </select>
            </label>

            <section className="settings-app-card sov-panel" data-testid="sovereignty-settings-panel">
              <div className="settings-app-card-head" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <ShieldCheck size={16} />
                  <span>{tr("Hálózati szuverenitás & Saját szerver (Zero Lock-In)", "Network Sovereignty & Own Server (Zero Lock-In)")}</span>
                </span>
                <span className="pill-badge ok">
                  {sovDraft.mode === "eu_cosmos"
                    ? tr("EU Cosmos · 0 Big-Tech", "EU Cosmos · Zero Big-Tech")
                    : sovDraft.mode === "custom_self_hosted"
                    ? tr("Saját szerver (BYO)", "Self-Hosted (BYO)")
                    : sovDraft.mode === "local_only"
                    ? tr("Csak helyi / Offline", "Local Only / Air-gapped")
                    : tr("Publikus átjárhatóság", "Public Interop (Opt-in)")}
                </span>
              </div>

              <div className="muted-sm">
                {tr(
                  "Alapértelmezésben EU adatközpontban futó, Big-Tech szolgáltatóktól függetlenített Cosmos infrastruktúra működik kliensoldali Zero-Knowledge AEAD titkosítással, de bármikor 100% offline módra, saját céges szerverre vagy nyílt hálózatra válthatsz kötöttség nélkül.",
                  "Runs on EU-datacenter Cosmos infrastructure independent of Big-Tech providers with client-side Zero-Knowledge AEAD encryption by default, with zero lock-in to switch anytime to 100% offline mode, self-hosted servers, or public interop."
                )}
              </div>

              <div className={`sov-offline-hero ${sovDraft.mode === "local_only" ? "active" : ""}`}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                    <strong style={{ fontSize: 13 }}>
                      {sovDraft.mode === "local_only"
                        ? tr("🔒 Teljes Offline / Air-Gapped mód AKTÍV (0 külső adat)", "🔒 Full Offline / Air-Gapped Mode ACTIVE (0 external data)")
                        : tr("1-Kattintásos Teljes Offline / Saját Hálózat Kapcsoló", "1-Click Full Offline / Local Network Switch")}
                    </strong>
                    <div className="muted-sm">
                      {tr(
                        "Kizárólag a saját gépeden, LAN-on vagy saját VPN-eden fut; a Rust tűzfal blokkol minden kimenő internetes kérést (HTTP 451).",
                        "Runs exclusively on your machine, LAN or private VPN; Rust egress firewall blocks all public internet requests (HTTP 451)."
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`btn-sm ${sovDraft.mode === "local_only" ? "primary" : ""}`}
                    disabled={sovBusy}
                    data-testid="sov-instant-offline-toggle"
                    onClick={() =>
                      void handleSaveSovereignty(
                        sovDraft.mode === "local_only"
                          ? { mode: "eu_cosmos" }
                          : { ...sovDraft, mode: "local_only" }
                      )
                    }
                  >
                    <ShieldCheck size={14} />
                    <span>
                      {sovDraft.mode === "local_only"
                        ? tr("Offline feloldása (EU Cosmos)", "Exit Offline (EU Cosmos)")
                        : tr("Offline mód bekapcsolása azonnal", "Enable Offline Mode Now")}
                    </span>
                  </button>
                </div>

                {egressAudit && (
                  <div className="sov-zk-badge">
                    <span>
                      {trf(
                        "Blokkolt külső hívások: {0} · Zero-Knowledge AEAD: {1} · Vault: {2}",
                        "Blocked outbound calls: {0} · Zero-Knowledge AEAD: {1} · Vault: {2}",
                        [
                          egressAudit.blocked_count,
                          egressAudit.zk_aead_enabled ? tr("Aktív (SPZK1)", "Active (SPZK1)") : tr("Ki", "Off"),
                          egressAudit.vault_unlocked ? tr("Feloldva", "Unlocked") : tr("Zárva", "Locked"),
                        ]
                      )}
                    </span>
                  </div>
                )}
              </div>

              <div className="sov-mode-grid" role="radiogroup" aria-label={tr("Hálózati szuverenitási mód", "Network sovereignty mode")}>
                {(
                  [
                    {
                      id: "eu_cosmos",
                      title: tr("EU Cosmos Felhő + P2P (Alapértelmezett)", "EU Cosmos Cloud + P2P (Default)"),
                      desc: tr("0 Big-Tech · Szinkron gépek és mobil között, titkosított EU szerverrel", "Zero Big-Tech · Sync across computers & mobile with encrypted EU server"),
                    },
                    {
                      id: "custom_self_hosted",
                      title: tr("Saját / Vállalati szerver (BYO)", "Own / Enterprise Server (BYO)"),
                      desc: tr("A céged saját szervere végzi a szinkront (saját relay, DNS, registry URL)", "Your organization's own server handles sync (custom relay, DNS, registry)"),
                    },
                    {
                      id: "local_only",
                      title: tr("Csak ezen a gépen / Helyi hálózat", "This Machine / Local Network Only"),
                      desc: tr("0 internet · Semmi nem hagyja el az irodát, csak helyi Wi-Fi / LAN P2P", "Zero internet · Nothing leaves your office, only local Wi-Fi / LAN P2P"),
                    },
                    {
                      id: "standard",
                      title: tr("Nyílt / Big-Tech átjárhatóság", "Open / Big-Tech Interop"),
                      desc: tr("Kifejezett választás: GitHub API, HuggingFace & publikus STUN", "Explicit opt-in: GitHub API, HuggingFace & public STUN"),
                    },
                  ] as Array<{ id: NetworkSovereigntyMode; title: string; desc: string }>
                ).map((opt) => {
                  const selected = sovDraft.mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`sov-mode-card ${selected ? "active" : ""}`}
                      onClick={() => {
                        setSovMsg(null);
                        setSovErr(null);
                        setSovDraft((prev) => ({ ...prev, mode: opt.id }));
                        if (opt.id === "custom_self_hosted") {
                          setSovShowAdvanced(true);
                        }
                      }}
                    >
                      <div className="sov-mode-title">
                        <span>{opt.title}</span>
                        {selected && <Check size={14} />}
                      </div>
                      <div className="muted-sm">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>

              {sovDraft.mode === "standard" && (
                <div
                  role="alert"
                  style={{
                    marginTop: 8,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid rgba(217,119,6,0.45)",
                    background: "rgba(245,158,11,0.08)",
                    fontSize: 12,
                  }}
                >
                  <strong>{tr("Külső szolgáltatói kockázati figyelmeztetés:", "Third-party provider notice:")}</strong>{" "}
                  {tr(
                    "A Nyílt (standard) módban a kiválasztott harmadik feles szolgáltatók (pl. GitHub, HuggingFace, publikus STUN) saját adatkezelési szabályzata és joghatósága irányadó; használat saját felelősségre.",
                    "In Open (standard) mode, third-party providers (e.g. GitHub, HuggingFace, public STUN) operate under their own privacy policies and jurisdictions; use at your own risk."
                  )}
                </div>
              )}

              <div className="sov-endpoints-summary">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 12 }}>
                    {tr("Aktív feloldott végpontok", "Active Resolved Endpoints")}
                  </strong>
                  <button
                    type="button"
                    className="btn-inline"
                    onClick={() => setSovShowAdvanced((v) => !v)}
                  >
                    {sovShowAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    <span>
                      {sovDraft.mode === "custom_self_hosted"
                        ? tr("Saját URL-ek szerkesztése", "Edit custom URLs")
                        : sovShowAdvanced
                        ? tr("Részletek elrejtése", "Hide details")
                        : tr("Részletek megtekintése", "Show details")}
                    </span>
                  </button>
                </div>

                {sovShowAdvanced && (
                  <div className="sov-endpoint-rows">
                    {(
                      [
                        ["Relay", sovEffective.relay_url],
                        ["Pkarr / DNS", sovEffective.pkarr_url || sovEffective.dns_origin],
                        ["STUN / ICE", sovEffective.stun_url || sovEffective.ice_api_url],
                        ["Signal WS", sovEffective.signal_ws_url],
                        [tr("Registry", "Registry"), sovEffective.registry_url],
                        [tr("Frissítések", "Updates"), sovEffective.updates_url],
                        [tr("Whisper AI", "Whisper AI"), sovEffective.models_base_url],
                      ] as Array<[string, string]>
                    ).map(([lbl, val]) => (
                      <div key={lbl}>
                        <span>{`${lbl}:`}</span>{" "}
                        <code>{val || tr("Kikapcsolva / Helyi", "Disabled / Local")}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {sovDraft.mode === "custom_self_hosted" && (
                <div className="sov-byo-grid">
                  <div className="muted-sm" style={{ gridColumn: "1 / -1" }}>
                    {tr(
                      "Hagyd üresen az EU Cosmos alapértelmezéshez, vagy írd be az \"off\" szót az adott szolgáltatás tiltásához.",
                      "Leave blank to fall back to EU Cosmos, or enter \"off\" to disable a specific service."
                    )}
                  </div>
                  {(
                    [
                      { key: "relay_url", label: tr("Iroh Relay URL", "Iroh Relay URL"), ph: EU_COSMOS_ENDPOINTS.relay_url },
                      { key: "pkarr_url", label: tr("Pkarr URL", "Pkarr URL"), ph: EU_COSMOS_ENDPOINTS.pkarr_url },
                      { key: "dns_origin", label: tr("DNS Origin", "DNS Origin"), ph: EU_COSMOS_ENDPOINTS.dns_origin },
                      { key: "ice_api_url", label: tr("ICE API URL", "ICE API URL"), ph: EU_COSMOS_ENDPOINTS.ice_api_url },
                      { key: "stun_url", label: tr("STUN URL", "STUN URL"), ph: EU_COSMOS_ENDPOINTS.stun_url },
                      { key: "turn_url", label: tr("TURN URL (opcionális)", "TURN URL (optional)"), ph: "turn:turn.company.example:3478" },
                      { key: "signal_ws_url", label: tr("TalkPass Signal WS", "TalkPass Signal WS"), ph: EU_COSMOS_ENDPOINTS.signal_ws_url },
                      { key: "registry_url", label: tr("Marketplace Registry URL", "Marketplace Registry URL"), ph: EU_COSMOS_ENDPOINTS.registry_url },
                      { key: "updates_url", label: tr("Frissítési jegyzék URL", "Updates Feed URL"), ph: EU_COSMOS_ENDPOINTS.updates_url },
                      { key: "models_base_url", label: tr("Whisper / Modell tükör URL", "Whisper / Model Mirror URL"), ph: EU_COSMOS_ENDPOINTS.models_base_url },
                    ] as Array<{ key: keyof NetworkSovereigntyProfile; label: string; ph: string }>
                  ).map((fld) => (
                    <label key={String(fld.key)} className="modal-field" style={{ gap: 4 }}>
                      <span style={{ fontSize: 11.5 }}>{fld.label}</span>
                      <input
                        type="text"
                        value={String(sovDraft[fld.key] ?? "")}
                        placeholder={fld.ph}
                        onChange={(e) =>
                          setSovDraft((prev) => ({
                            ...prev,
                            [fld.key]: e.target.value,
                          }))
                        }
                      />
                    </label>
                  ))}
                </div>
              )}

              {sovMsg && <div className="sov-feedback ok">{sovMsg}</div>}
              {sovErr && <div className="sov-feedback err">{sovErr}</div>}

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={sovBusy}
                  onClick={() => void handleSaveSovereignty(sovDraft)}
                >
                  <Save size={14} />
                  <span>
                    {sovBusy
                      ? tr("Mentés...", "Saving...")
                      : tr("Hálózati beállítások mentése", "Save network settings")}
                  </span>
                </button>
                {sovDraft.mode !== "eu_cosmos" && (
                  <button
                    type="button"
                    className="btn-inline"
                    disabled={sovBusy}
                    onClick={() =>
                      void handleSaveSovereignty({ mode: "eu_cosmos" })
                    }
                  >
                    <RotateCcw size={13} />
                    <span>{tr("Visszaállítás EU Cosmos alapra", "Reset to EU Cosmos")}</span>
                  </button>
                )}
              </div>

              {/* Advanced Network Mesh & Audit Tools */}
              <AdvancedDisclosure
                title={tr("Bővebben: LAN / VPN Mesh Hub & GDPR Auditlánc", "Advanced: LAN / VPN Mesh Hub & GDPR Audit Chain")}
              >
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {/* Self-Forming LAN / Own-VPN Mesh Hub */}
              <div className="sov-mesh-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div>
                    <strong style={{ fontSize: 13 }}>
                      {tr("Beépített LAN & Saját VPN Mesh Hub", "Built-in LAN & Own-VPN Mesh Hub")}
                    </strong>
                    <div className="muted-sm">
                      {tr(
                        "Külső szerver nélküli Iroh QUIC gép-gép kapcsolat WireGuard, Tailscale vagy LAN IP-ken keresztül.",
                        "Zero-server Iroh QUIC peer-to-peer mesh over WireGuard, Tailscale, or local LAN IPs."
                      )}
                    </div>
                  </div>
                  <label className="modal-check" style={{ margin: 0, fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(sovDraft.mesh_hub_enabled)}
                      onChange={(e) => {
                        const next = { ...sovDraft, mesh_hub_enabled: e.target.checked };
                        setSovDraft(next);
                        void handleSaveSovereignty(next);
                      }}
                    />
                    <span>{tr("Mesh Hub mód", "Mesh Hub Mode")}</span>
                  </label>
                </div>

                {meshStatus?.local_invite_uri && (
                  <div className="sov-uri-row">
                    <code className="sov-uri-code">{meshStatus.local_invite_uri}</code>
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => void handleCopyInviteUri()}
                    >
                      <Copy size={13} />
                      <span>{tr("Meghívó másolása", "Copy invite")}</span>
                    </button>
                  </div>
                )}

                <div className="sov-uri-row">
                  <input
                    type="text"
                    style={{ flex: "1 1 220px", minWidth: 0 }}
                    value={meshUriInput}
                    placeholder={tr("sp-peer://node_id@100.64.0.12:48201?label=Iroda", "sp-peer://node_id@100.64.0.12:48201?label=Office")}
                    onChange={(e) => setMeshUriInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-inline"
                    disabled={meshBusy || !meshUriInput.trim()}
                    onClick={() => void handleAddMeshPeer()}
                  >
                    <Plus size={13} />
                    <span>{tr("Gép hozzáadása", "Add peer")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-inline"
                    disabled={meshBusy || !(meshStatus?.static_peers?.length)}
                    onClick={() => void handleMeshGossipSync()}
                  >
                    <RefreshCw size={13} />
                    <span>{tr("Mesh szinkron", "Gossip sync")}</span>
                  </button>
                </div>

                {(meshStatus?.static_peers?.length ?? 0) > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {meshStatus?.static_peers.map((p) => (
                      <div key={p.node_id} className="sov-peer-row">
                        <div className="sov-peer-meta">
                          <strong style={{ fontSize: 12 }}>
                            {p.label} {p.is_hub ? "· Hub" : ""}
                          </strong>
                          <span className="muted-sm">{p.addrs.join(", ")}</span>
                        </div>
                        <button
                          type="button"
                          className="btn-sm danger"
                          disabled={meshBusy}
                          onClick={() => void handleRemoveMeshPeer(p.node_id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Tamper-Evident Audit Chain & Compliance Report */}
              <div className="sov-compliance-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <ShieldCheck size={16} color={auditChain?.verify?.valid !== false ? "#10b981" : "#ef4444"} />
                    <div>
                      <strong style={{ fontSize: 13 }}>
                        {tr("Manipuláció-védett Auditlánc & GDPR Riport", "Tamper-Evident Audit Chain & GDPR Report")}
                      </strong>
                      <div className="muted-sm">
                        {auditChain
                          ? trf(
                              "Állapot: {0} · Bejegyzések: {1} · BLAKE3 fej: {2}",
                              "Integrity: {0} · Entries: {1} · BLAKE3 head: {2}",
                              [
                                auditChain.verify.valid ? tr("Érvényes", "Valid") : tr("Sérült", "Tampered"),
                                auditChain.verify.total_entries,
                                (auditChain.verify.head_hash || "").slice(0, 12) || "-",
                              ]
                            )
                          : tr("BLAKE3 láncolt audit napló betöltése...", "Loading BLAKE3 audit chain...")}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => loadSovAndAudit()}
                    >
                      <RefreshCw size={13} />
                      <span>{tr("Ellenőrzés", "Verify")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => void handleDownloadComplianceReport("md")}
                    >
                      <Download size={13} />
                      <span>{tr("Riport (.md)", "Report (.md)")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-inline"
                      onClick={() => void handleDownloadComplianceReport("json")}
                    >
                      <Download size={13} />
                      <span>{tr("Riport (.json)", "Report (.json)")}</span>
                    </button>
                  </div>
                </div>
              </div>
              </div>
              </AdvancedDisclosure>
            </section>

            {/* Opt-In Anonymous Developer Telemetry */}
            <AdvancedDisclosure
              title={tr("Bővebben: Anonim fejlesztési telemetria (Opt-In)", "Advanced: Anonymous Developer Telemetry (Opt-In)")}
              badge={telPrefs.telemetry_opt_in ? tr("BE", "ON") : tr("KI", "OFF")}
            >
            <section className="settings-app-card" data-testid="telemetry-optin-panel" style={{ border: 0, padding: 0, background: "transparent", boxShadow: "none" }}>
              <div className="settings-app-card-head" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <Sparkles size={16} />
                  <span>{tr("Anonim fejlesztési telemetria (Opt-In)", "Anonymous Developer Telemetry (Opt-In)")}</span>
                </span>
                <MinimalToggleSwitch
                  checked={telPrefs.telemetry_opt_in}
                  disabled={telSaving}
                  label={
                    telPrefs.telemetry_opt_in
                      ? tr("Megosztás aktív", "Sharing Active")
                      : tr("Kikapcsolva (Alapértelmezett)", "Disabled (Default)")
                  }
                  onChange={async (checked) => {
                    const next = { ...telPrefs, telemetry_opt_in: checked };
                    setTelPrefs(next);
                    setTelSaving(true);
                    try {
                      const res = await api.saveTelemetryPrefs(next);
                      setTelPrefs(res.prefs);
                      if (telShowPreview) {
                        setTelPreview(await api.getTelemetryPreview());
                      }
                    } finally {
                      setTelSaving(false);
                    }
                  }}
                />
              </div>
              <p className="muted-sm" style={{ margin: "6px 0 10px" }}>
                {tr(
                  "Teljesen anonim, Zero-PII gép- és sebességstatisztika a szoftver fejlesztéséhez. Soha nem küldünk hostnevet, IP-címet, felhasználónevet vagy fájlnevet.",
                  "100% anonymous, Zero-PII hardware & speed statistics to help improve SkillPass Space. Hostname, IP addresses, usernames, and file paths are never collected."
                )}
              </p>
              <div style={{ display: "grid", gap: 6, marginBottom: 8 }}>
                {(
                  [
                    ["include_hardware_profile", tr("Hardver profil (OS, CPU magok, RAM méret)", "Hardware profile (OS, CPU cores, RAM tier)")],
                    ["include_network_speed_metrics", tr("Hálózati sebesség & szuverenitási mód", "Network speed tier & sovereignty mode")],
                    ["include_crash_error_counts", tr("Hibaszámlálók (összeomlás / hiba statisztika)", "Anonymous crash & error counts")],
                  ] as Array<["include_hardware_profile" | "include_network_speed_metrics" | "include_crash_error_counts", string]>
                ).map(([k, lbl]) => (
                  <label key={k} className="modal-check" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(telPrefs[k])}
                      disabled={telSaving}
                      onChange={async (e) => {
                        const next = { ...telPrefs, [k]: e.target.checked };
                        setTelPrefs(next);
                        setTelSaving(true);
                        try {
                          const res = await api.saveTelemetryPrefs(next);
                          setTelPrefs(res.prefs);
                          if (telShowPreview) {
                            setTelPreview(await api.getTelemetryPreview());
                          }
                        } finally {
                          setTelSaving(false);
                        }
                      }}
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-inline"
                  onClick={async () => {
                    const nextOpen = !telShowPreview;
                    setTelShowPreview(nextOpen);
                    if (nextOpen) {
                      try {
                        setTelPreview(await api.getTelemetryPreview());
                      } catch {
                        // ignore
                      }
                    }
                  }}
                >
                  {telShowPreview ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  <span>
                    {telShowPreview
                      ? tr("Minta elrejtése", "Hide JSON Preview")
                      : tr("Küldendő JSON minta megtekintése", "Preview Anonymized Payload")}
                  </span>
                </button>
              </div>
              {telShowPreview && telPreview && (
                <pre
                  className="sov-endpoint-rows"
                  style={{ marginTop: 8, fontSize: 11, maxHeight: 180, overflow: "auto", padding: 8 }}
                >
                  {JSON.stringify(telPreview, null, 2)}
                </pre>
              )}
            </section>
            </AdvancedDisclosure>
          </div>
        )}

        {!wizardOpen && tab === "profile" && profileDraft && (
          <div className="settings-body">
            <div className="settings-benefit-box">
              <Cloud size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>{t("settings.nav.sync")}</strong>
                {t("settings.benefit.sync")}
              </div>
            </div>

            <div className={`settings-sync-hero ${profileDraft.sync_mask.cloud_sync_enabled ? "enabled" : ""}`}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: 14 }}>
                    {profileDraft.sync_mask.cloud_sync_enabled
                      ? t("settings.sync.on")
                      : t("settings.sync.off")}
                  </strong>
                  <div className="muted-sm" style={{ marginTop: 2 }}>
                    {profileDraft.sync_mask.cloud_sync_enabled
                      ? t("settings.sync.on_desc")
                      : t("settings.sync.off_desc")}
                  </div>
                </div>
                <label className="modal-check" style={{ margin: 0, fontWeight: 700 }}>
                  <input
                    type="checkbox"
                    checked={profileDraft.sync_mask.cloud_sync_enabled}
                    onChange={(e) =>
                      setProfileDraft({
                        ...profileDraft,
                        cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                        sync_mask: {
                          ...profileDraft.sync_mask,
                          cloud_sync_enabled: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>{t("settings.sync.enable")}</span>
                </label>
              </div>

              <div className="sov-zk-badge" style={{ marginTop: 8, justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <ShieldCheck size={13} style={{ flexShrink: 0 }} />
                  <span>
                    {cloudSyncKey?.custom_passphrase_set
                      ? tr(
                          "Saját Zero-Knowledge Szinkron Jelmondat aktív (ChaCha20-Poly1305) — automatikus felhőszinkron minden gépen.",
                          "Custom Zero-Knowledge Sync Passphrase active (ChaCha20-Poly1305) — automatic cloud sync across devices."
                        )
                      : cloudSyncKey?.auto_e2e_ready || authAuthenticated
                        ? tr(
                            "Automatikus E2E titkosítás aktív (ChaCha20-Poly1305) — a jegyzetek, TalkPass és mentések a Vault külön nyitása nélkül is szinkronizálnak.",
                            "Automatic E2E encryption active (ChaCha20-Poly1305) — NotesPass, TalkPass & backups sync seamlessly without unlocking your local Vault."
                          )
                        : tr(
                            "Lépj be SkillPass.ID-vel (vagy adj meg egyedi Szinkron jelmondatot) az automatikus E2E felhőtitkosításhoz.",
                            "Sign in with SkillPass.ID (or set a custom Sync passphrase) for automatic E2E cloud encryption."
                          )}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    setSyncPassOpen((v) => !v);
                    setSyncPassMsg(null);
                    setSyncPassErr(null);
                  }}
                >
                  {syncPassOpen
                    ? tr("Bezárás", "Close")
                    : tr("Saját jelmondat (opcionális)", "Custom passphrase (optional)")}
                </button>
              </div>
              {syncPassOpen && (
                <div className="sp-zk-custom-box">
                  <div className="muted-sm">
                    {tr(
                      "Alapértelmezetten a SkillPass.ID fiókod automatikus E2E kulcsát használjuk. Ha teljes szervertől független Zero-Knowledge védelmet szeretnél, adj meg saját szinkron jelmondatot (minden gépeden ugyanazt):",
                      "By default your SkillPass.ID automatic E2E key is used. For zero-server-knowledge across devices, optionally set the same custom passphrase on each machine:"
                    )}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <input
                      type="password"
                      value={syncPassInput}
                      onChange={(e) => setSyncPassInput(e.target.value)}
                      placeholder={tr("Legalább 6 karakteres saját jelmondat…", "At least 6-character custom passphrase…")}
                      style={{ flex: 1, minWidth: 200 }}
                    />
                    <button
                      type="button"
                      className="btn-xs primary"
                      disabled={syncPassBusy || syncPassInput.trim().length < 6}
                      onClick={async () => {
                        setSyncPassBusy(true);
                        setSyncPassErr(null);
                        setSyncPassMsg(null);
                        try {
                          const st = await api.setCloudSyncPassphrase(syncPassInput.trim());
                          setCloudSyncKey(st);
                          setSyncPassInput("");
                          setSyncPassMsg(
                            tr("Saját Zero-Knowledge szinkron jelmondat aktiválva.", "Custom Zero-Knowledge sync passphrase activated.")
                          );
                        } catch (e) {
                          setSyncPassErr(e instanceof Error ? e.message : String(e));
                        } finally {
                          setSyncPassBusy(false);
                        }
                      }}
                    >
                      {tr("Aktiválás", "Enable")}
                    </button>
                    {cloudSyncKey?.custom_passphrase_set && (
                      <button
                        type="button"
                        className="btn-xs"
                        disabled={syncPassBusy}
                        onClick={async () => {
                          setSyncPassBusy(true);
                          setSyncPassErr(null);
                          setSyncPassMsg(null);
                          try {
                            const st = await api.setCloudSyncPassphrase("");
                            setCloudSyncKey(st);
                            setSyncPassMsg(
                              tr("Visszaállítva automatikus SkillPass.ID E2E kulcsra.", "Reset to automatic SkillPass.ID E2E key.")
                            );
                          } catch (e) {
                            setSyncPassErr(e instanceof Error ? e.message : String(e));
                          } finally {
                            setSyncPassBusy(false);
                          }
                        }}
                      >
                        {tr("Visszaállítás automatikusra", "Reset to Auto E2E")}
                      </button>
                    )}
                  </div>
                  {syncPassMsg && <div className="sov-feedback ok">{syncPassMsg}</div>}
                  {syncPassErr && <div className="sov-feedback err">{syncPassErr}</div>}
                </div>
              )}
              {sovDraft.mode === "local_only" && (
                <div className="sov-feedback err" style={{ marginTop: 6 }}>
                  {tr(
                    "Teljes Offline mód aktív: a felhőszinkron kéréseket a helyi tűzfal automatikusan blokkolja.",
                    "Full Offline mode is active: outbound cloud sync calls are automatically blocked by the local firewall."
                  )}
                </div>
              )}

              <div className="sp-auth-session-card" style={{ marginTop: 0 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {authAuthenticated ? <UserCheck size={16} /> : <ShieldCheck size={16} />}
                    <div>
                      <strong>
                        {authAuthenticated
                          ? `${tr("Belépve (SkillPass.ID):", "Signed in (SkillPass.ID):")} ${authUserLabel || profileDraft.account_sub || ""}`
                          : tr("Belépés szükséges a SkillPass.space feltöltéshez", "Sign in required for SkillPass.space sync")}
                      </strong>
                      <div className="muted-sm">
                        {tr("Cél tárhely: ", "Target storage: ")}
                        <code>{DEFAULT_SPACE_SYNC_URL}</code>
                      </div>
                    </div>
                  </div>
                  <button className="btn-sm" onClick={onOpenSkillPassAuth}>
                    {authAuthenticated
                      ? tr("Fiók megnyitása", "Open Account")
                      : tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}
                  </button>
                </div>
              </div>
            </div>

            <div className="faq-card">
              <strong style={{ fontSize: 13 }}>{t("settings.sync.section_prefs")}</strong>
              <div className="sp-auth-grid" style={{ marginTop: 8 }}>
                {(
                  [
                    ["general", tr("Általános, téma, nyelv és elrendezés", "General, theme & language")],
                    ["workspaces", tr("Munkaterületek, Store appok és widgetek", "Workspaces & widgets")],
                    ["hotlist", tr("Hotlist / Kedvenc mappák", "Hotlist / Starred folders")],
                    ["locales", tr("Egyéni nyelvek és szótárak", "Custom locales")],
                    ["sync_prefs", tr("P2P Sync beállítások (eszköznév, időzítés)", "P2P Sync preferences")],
                    ["editor_prefs", tr("EditPass IDE szerkesztő beállítások", "EditPass preferences")],
                    ["app_settings", tr("Minden app egyedi beállítás-csomagja", "All 8 per-app settings")],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="modal-check">
                    <input
                      type="checkbox"
                      checked={Boolean(profileDraft.sync_mask[key])}
                      onChange={(e) =>
                        setProfileDraft({
                          ...profileDraft,
                          sync_mask: { ...profileDraft.sync_mask, [key]: e.target.checked },
                        })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="faq-card">
              <strong style={{ fontSize: 13 }}>{t("settings.sync.section_data")}</strong>
              <div className="sp-auth-grid" style={{ marginTop: 8 }}>
                {(
                  [
                    ["projects", tr("ProjectPass (projektek, feladatok, mappák)", "ProjectPass (projects, tasks, folders)")],
                    ["notes", tr("NotesPass (jegyzetek, színek, címkék, feladatok)", "NotesPass (notes, colors, labels, tasks)")],
                    ["automations", tr("AutoPass (automatizálási szabályok)", "AutoPass (automation rules)")],
                    ["talkpass", tr("TalkPass (csatornák, jegyzetek, üzenetek)", "TalkPass (channels, notes, messages)")],
                    ["contacts", tr("ContactsPass (névjegyzék és partnerek)", "ContactsPass (contacts & partners)")],
                    ["drives", tr("DrivePass (meghajtók, struktúra és fájl mentések)", "DrivePass (drives, structure & file backups)")],
                    ["agents", tr("AgentPass & MCP (agentek és session naplók)", "AgentPass & MCP (agents & session logs)")],
                    ["remote_hosts", tr("RemotePass (mentett gépek és VPS végpontok)", "RemotePass (saved hosts & VPS endpoints)")],
                    ["shares_tickets", tr("SharePass & TicketsPass (megosztások és jegyek)", "SharePass & TicketsPass (shares & tickets)")],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="modal-check">
                    <input
                      type="checkbox"
                      checked={profileDraft.sync_mask[key] ?? true}
                      onChange={(e) =>
                        setProfileDraft({
                          ...profileDraft,
                          sync_mask: { ...profileDraft.sync_mask, [key]: e.target.checked },
                        })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* DrivePass per-drive & per-file SkillPass.space sync selector */}
            <div className="faq-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>
                  {tr(
                    "3. DrivePass Meghajtók & Fájl-szintű SkillPass.space Szinkron",
                    "3. DrivePass Drives & File-Level SkillPass.space Sync"
                  )}
                </strong>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    api
                      .drivesList()
                      .then((l) => setDrives(l.filter((d) => !d.id.startsWith("remote::"))))
                      .catch(() => {})
                  }
                >
                  <RefreshCw size={11} /> {tr("Frissítés", "Refresh")}
                </button>
              </div>
              <p className="muted-sm" style={{ margin: "4px 0 10px" }}>
                {tr(
                  "Állítsd be meghajtónként és akár egyedi fájlonként/mappánként is, hogy ne kerüljön fel, csak a könyvtár- és fájlstruktúra menjen fel, vagy teljes biztonsági mentés készüljön a SkillPass.space tárhelyedre.",
                  "Configure per drive and per file/folder whether to skip upload, sync folder & file structure only, or run a full backup to your SkillPass.space storage."
                )}
              </p>

              {drives.length === 0 ? (
                <div className="muted-sm">
                  {tr(
                    "Még nincs indexelt meghajtó a DrivePass-ban.",
                    "No indexed drives in DrivePass yet."
                  )}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {drives.map((d) => {
                    const mode =
                      d.share_policy.cloud_sync_mode && d.share_policy.cloud_sync_mode !== ""
                        ? d.share_policy.cloud_sync_mode
                        : d.cloud_sync_opt_in
                          ? "structure_only"
                          : "off";
                    const isExpanded = expandedDriveId === d.id;
                    const ruleCount = Object.keys(d.share_policy.file_rules || {}).length;
                    return (
                      <div
                        key={d.id}
                        style={{
                          padding: 10,
                          borderRadius: 8,
                          border: "1px solid var(--border)",
                          background: "var(--bg-surface)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <div>
                            <strong>{d.label}</strong>{" "}
                            <span className={`pill-badge ${d.is_online ? "ok" : ""}`}>
                              {d.is_online ? tr("Online", "Online") : tr("Offline", "Offline")}
                            </span>
                            <div className="muted-sm">
                              {d.file_count} {tr("fájl", "files")} · <code>{d.last_mount_path}</code>
                              {ruleCount > 0 && ` · ${ruleCount} ${tr("egyedi fájlszabály", "custom file rule(s)")}`}
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            <select
                              value={mode}
                              disabled={driveBusyId === d.id}
                              onChange={async (e) => {
                                const nextMode = e.target.value;
                                setDriveBusyId(d.id);
                                setDriveSyncMsg(null);
                                try {
                                  const saved = await api.driveUpdateSharing(d.id, {
                                    ...d.share_policy,
                                    cloud_sync_mode: nextMode,
                                    cloud_sync_opt_in: nextMode !== "off",
                                  });
                                  setDrives((prev) =>
                                    prev.map((x) =>
                                      x.id === d.id
                                        ? {
                                            ...x,
                                            cloud_sync_opt_in: saved.cloud_sync_opt_in,
                                            share_policy: saved,
                                          }
                                        : x
                                    )
                                  );
                                  setDriveSyncMsg(
                                    `${d.label}: ${
                                      nextMode === "backup"
                                        ? tr("Teljes biztonsági mentés", "Full backup")
                                        : nextMode === "structure_only"
                                          ? tr("Csak fájl struktúra", "Structure only")
                                          : tr("Kikapcsolva", "Disabled")
                                    }`
                                  );
                                } catch (err) {
                                  setProfileErr(String(err));
                                } finally {
                                  setDriveBusyId(null);
                                }
                              }}
                            >
                              <option value="off">
                                {tr("Nem kerül fel (Kikapcsolva)", "Do not upload (Disabled)")}
                              </option>
                              <option value="structure_only">
                                {tr("Csak a fájl struktúra", "File structure only")}
                              </option>
                              <option value="backup">
                                {tr("Biztonsági mentés (fájlokkal)", "Full backup (with files)")}
                              </option>
                            </select>

                            <button
                              type="button"
                              className={`btn-sm ${isExpanded ? "primary" : ""}`}
                              onClick={() =>
                                setExpandedDriveId((cur) => (cur === d.id ? null : d.id))
                              }
                            >
                              {tr("Fájlok szabályai", "File rules")} ({d.file_count})
                            </button>

                            <button
                              type="button"
                              className="btn-sm primary"
                              disabled={
                                driveBusyId === d.id ||
                                !authAuthenticated ||
                                !d.is_online ||
                                mode === "off"
                              }
                              onClick={async () => {
                                setDriveBusyId(d.id);
                                setDriveSyncMsg(null);
                                setProfileErr(null);
                                try {
                                  const res = await api.driveCloudSync(d.id);
                                  setDriveSyncMsg(
                                    `${res.drive_label}: ${res.structure_entries} ${tr("struktúra bejegyzés", "structure entries")}, ${res.uploaded_files} ${tr("fájl feltöltve", "files uploaded")} (${res.uploaded_bytes} B).`
                                  );
                                } catch (err) {
                                  setProfileErr(String(err));
                                } finally {
                                  setDriveBusyId(null);
                                }
                              }}
                            >
                              <Cloud size={12} /> {tr("Feltöltés most", "Upload now")}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                            <input
                              className="filter-input"
                              value={driveFileQuery}
                              onChange={(e) => setDriveFileQuery(e.target.value)}
                              placeholder={tr(
                                "Fájl vagy mappa szűrése (pl. dokumentumok/)…",
                                "Filter files or folders (e.g. documents/)…"
                              )}
                            />
                            <div style={{ maxHeight: 210, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 6 }}>
                              {driveFiles.length === 0 ? (
                                <div className="muted-sm" style={{ padding: 10 }}>
                                  {tr(
                                    "Nincs indexelt fájl (futtass Gyors szkennelést a DrivePass-ban).",
                                    "No indexed files (run a Quick Scan in DrivePass)."
                                  )}
                                </div>
                              ) : (
                                driveFiles.map((f) => (
                                  <div
                                    key={f.rel_path}
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      alignItems: "center",
                                      gap: 8,
                                      padding: "4px 8px",
                                      borderBottom: "1px solid color-mix(in srgb, var(--border) 45%, transparent)",
                                      fontSize: 12,
                                    }}
                                  >
                                    <span className="truncate" title={f.rel_path}>
                                      {f.is_dir ? "📁" : "📄"} <code>{f.rel_path}</code>
                                    </span>
                                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexShrink: 0 }}>
                                      <span className={`pill-badge ${f.effective_mode === "backup" ? "ok" : ""}`}>
                                        {f.effective_mode === "backup"
                                          ? tr("Mentés", "Backup")
                                          : f.effective_mode === "structure_only"
                                            ? tr("Struktúra", "Structure")
                                            : tr("Tiltva", "Excluded")}
                                      </span>
                                      <select
                                        value={f.explicit_rule || "inherit"}
                                        onChange={async (e) => {
                                          const rule = e.target.value;
                                          try {
                                            const pol = await api.driveSetFileRule(
                                              d.id,
                                              f.rel_path,
                                              rule
                                            );
                                            setDrives((prev) =>
                                              prev.map((x) =>
                                                x.id === d.id ? { ...x, share_policy: pol } : x
                                              )
                                            );
                                            const refreshed = await api.driveFiles(
                                              d.id,
                                              driveFileQuery.trim() || undefined,
                                              300
                                            );
                                            setDriveFiles(refreshed);
                                          } catch (err) {
                                            setProfileErr(String(err));
                                          }
                                        }}
                                      >
                                        <option value="inherit">{tr("Örökölt", "Inherited")} ({mode})</option>
                                        <option value="off">{tr("Nem kerül fel", "Exclude")}</option>
                                        <option value="structure_only">{tr("Csak struktúra", "Structure only")}</option>
                                        <option value="backup">{tr("Biztonsági mentés", "Full backup")}</option>
                                      </select>
                                    </div>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {driveSyncMsg && (
                <div className="dict-status" style={{ marginTop: 8 }}>
                  <Check size={13} /> {driveSyncMsg}
                </div>
              )}
            </div>

            {profileMsg && (
              <div className="dict-status">
                <Check size={13} /> {profileMsg}
              </div>
            )}
            {profileErr && <div className="sp-auth-err">{profileErr}</div>}

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                className="btn-sm primary"
                disabled={profileBusy}
                onClick={async () => {
                  setProfileBusy(true);
                  setProfileErr(null);
                  setProfileMsg(null);
                  try {
                    const saved = await onSaveProfile({
                      ...profileDraft,
                      cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                    });
                    setProfileDraft(saved);
                    setProfileMsg(tr("Beállítások elmentve helyben.", "Profile saved locally."));
                    loadProfileHistory();
                  } catch (err) {
                    setProfileErr(err instanceof Error ? err.message : String(err));
                  } finally {
                    setProfileBusy(false);
                  }
                }}
              >
                <Save size={13} /> {t("settings.sync.save_local")}
              </button>

              <button
                className="btn-sm primary"
                disabled={profileBusy || !authAuthenticated || !profileDraft.sync_mask.cloud_sync_enabled}
                title={
                  !profileDraft.sync_mask.cloud_sync_enabled
                    ? t("settings.sync.off_desc")
                    : undefined
                }
                onClick={async () => {
                  setProfileBusy(true);
                  setProfileErr(null);
                  setProfileMsg(null);
                  setPushConflict(null);
                  try {
                    await onCloudPush({
                      ...profileDraft,
                      cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                    });
                    setProfileMsg(t("settings.sync.push_all"));
                    loadProfileHistory();
                  } catch (err) {
                    const conflict = (
                      err as { payload?: { conflict?: CloudPushConflictDto } }
                    )?.payload?.conflict;
                    if (conflict) {
                      setPushConflict(conflict);
                      loadProfileHistory();
                    } else {
                      setProfileErr(err instanceof Error ? err.message : String(err));
                    }
                  } finally {
                    setProfileBusy(false);
                  }
                }}
              >
                <Cloud size={13} /> {t("settings.sync.push_all")}
              </button>

              <button
                className="btn-sm"
                disabled={profileBusy || !authAuthenticated || !profileDraft.sync_mask.cloud_sync_enabled}
                onClick={async () => {
                  setProfileBusy(true);
                  setProfileErr(null);
                  setProfileMsg(null);
                  setPushConflict(null);
                  try {
                    await onCloudPull({
                      ...profileDraft,
                      cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                    });
                    setProfileMsg(t("settings.sync.pull_all"));
                    loadProfileHistory();
                  } catch (err) {
                    setProfileErr(err instanceof Error ? err.message : String(err));
                  } finally {
                    setProfileBusy(false);
                  }
                }}
              >
                <RefreshCw size={13} /> {t("settings.sync.pull_all")}
              </button>

              <button
                className="btn-sm"
                disabled={profileBusy}
                onClick={async () => {
                  setProfileErr(null);
                  try {
                    await onSaveProfile(profileDraft);
                    const exported = await api.profileExport();
                    const blob = new Blob([JSON.stringify(exported, null, 2)], {
                      type: "application/json",
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "skillpass-space-snapshot.json";
                    a.click();
                    URL.revokeObjectURL(url);
                    setProfileMsg(t("settings.sync.export_json"));
                  } catch (err) {
                    setProfileErr(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                <Download size={13} /> {t("settings.sync.export_json")}
              </button>

              <button
                className="btn-sm"
                disabled={profileBusy}
                onClick={() => importProfileRef.current?.click()}
              >
                <Upload size={13} /> {t("settings.sync.import_json")}
              </button>
              <input
                ref={importProfileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setProfileBusy(true);
                  setProfileErr(null);
                  setProfileMsg(null);
                  try {
                    const parsed = JSON.parse(await f.text()) as SpaceProfileConfig;
                    const merged = await onImportProfile(parsed, profileDraft.sync_mask);
                    setProfileDraft(merged);
                    loadProfileHistory();
                    setProfileMsg(
                      tr("Snapshot importálva és alkalmazva!", "Snapshot imported & applied!")
                    );
                  } catch (err) {
                    setProfileErr(err instanceof Error ? err.message : String(err));
                  } finally {
                    setProfileBusy(false);
                  }
                }}
              />
            </div>

            {pushConflict && (
              <div
                className="faq-card"
                style={{
                  borderColor: "var(--warning, #d97706)",
                  background: "color-mix(in srgb, #f59e0b 10%, var(--bg-panel, #fff))",
                  marginTop: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ display: "grid", gap: 6 }}>
                    <strong style={{ fontSize: 13, color: "var(--warning, #b45309)" }}>
                      {tr("Felülírás elleni védelem: a feltöltés automatikusan megállítva", "Overwrite Protection: Upload blocked automatically")}
                    </strong>
                    <div style={{ fontSize: 12, lineHeight: 1.5 }}>{pushConflict.reason}</div>
                    <div className="muted-sm" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                      <span>
                        {tr("Helyi", "Local")}: <strong>{pushConflict.local_summary.total_items}</strong>{" "}
                        {tr("elem", "items")} ({pushConflict.local_summary.workspaces}{" "}
                        {tr("munkatér", "workspace")},{" "}
                        {pushConflict.local_summary.notes} {tr("jegyzet", "notes")},{" "}
                        {pushConflict.local_summary.projects} {tr("projekt", "projects")})
                      </span>
                      <span>
                        SkillPass.space: <strong>{pushConflict.remote_summary.total_items}</strong>{" "}
                        {tr("elem", "items")} ({pushConflict.remote_summary.workspaces}{" "}
                        {tr("munkatér", "workspace")},{" "}
                        {pushConflict.remote_summary.notes} {tr("jegyzet", "notes")},{" "}
                        {pushConflict.remote_summary.projects} {tr("projekt", "projects")})
                      </span>
                    </div>
                    {pushConflict.saved_cloud_backup_id && (
                      <div className="muted-sm">
                        {trf("A jelenlegi felhő állapotról helyi biztonsági másolat készült az Előzményekbe ({0}).", "Archived a local backup of the current cloud snapshot in History ({0}).", [pushConflict.saved_cloud_backup_id])}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                      <button
                        className="btn-sm primary"
                        disabled={profileBusy}
                        onClick={async () => {
                          setProfileBusy(true);
                          setProfileErr(null);
                          setProfileMsg(null);
                          try {
                            await onCloudPull({
                              ...profileDraft,
                              cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                            });
                            setPushConflict(null);
                            setProfileMsg(
                              tr("Felhő adatok sikeresen letöltve és egyesítve!", "Cloud snapshot pulled and merged safely!")
                            );
                            loadProfileHistory();
                          } catch (err) {
                            setProfileErr(err instanceof Error ? err.message : String(err));
                          } finally {
                            setProfileBusy(false);
                          }
                        }}
                      >
                        <Download size={13} />{" "}
                        {tr("Felhő letöltése és összefésülése (Ajánlott)", "Pull & Merge from Cloud (Recommended)")}
                      </button>
                      <button
                        className="btn-sm"
                        style={{ borderColor: "var(--warning, #d97706)", color: "var(--warning, #b45309)" }}
                        disabled={profileBusy}
                        onClick={async () => {
                          setProfileBusy(true);
                          setProfileErr(null);
                          setProfileMsg(null);
                          try {
                            await onCloudPush(
                              {
                                ...profileDraft,
                                cloud_endpoint_url: DEFAULT_SPACE_SYNC_URL,
                              },
                              { force: true }
                            );
                            setPushConflict(null);
                            setProfileMsg(
                              tr("Kényszerített feltöltés kész (a korábbi felhő állapot az Előzményekben megmaradt).", "Forced cloud push completed (previous cloud snapshot kept in History).")
                            );
                            loadProfileHistory();
                          } catch (err) {
                            setProfileErr(err instanceof Error ? err.message : String(err));
                          } finally {
                            setProfileBusy(false);
                          }
                        }}
                      >
                        <Upload size={13} />{" "}
                        {tr("Mégis felülírom a felhőt (kényszerített feltöltés)", "Force Overwrite Cloud Anyway")}
                      </button>
                    </div>
                  </div>
                  <button
                    className="btn-sm"
                    onClick={() => setPushConflict(null)}
                    title={tr("Bezárás", "Dismiss")}
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            )}

            <div className="faq-card" style={{ marginTop: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: 13 }}>
                    {tr("Beállítás- és Profil-előzmények (Verziótörténet)", "Profile & Settings Version History")}
                  </strong>
                  <div className="muted-sm">
                    {tr("Minden helyi mentés, felhő letöltés/feltöltés és felülírás előtti állapot automatikusan eltárolódik (max. 30 pont).", "Every local save, cloud pull/push, and pre-overwrite backup is stored locally (up to 30 restore points).")}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    className="btn-sm"
                    disabled={historyBusy}
                    onClick={async () => {
                      setHistoryBusy(true);
                      setProfileErr(null);
                      try {
                        await api.profileHistorySnapshot(
                          tr("Kézi mentési pont", "Manual checkpoint")
                        );
                        loadProfileHistory();
                        setProfileMsg(
                          tr("Új visszaállítási pont mentve!", "History checkpoint created!")
                        );
                      } catch (err) {
                        setProfileErr(err instanceof Error ? err.message : String(err));
                      } finally {
                        setHistoryBusy(false);
                      }
                    }}
                  >
                    <Plus size={13} />{" "}
                    {tr("Mentési pont készítése most", "Create Checkpoint Now")}
                  </button>
                  <button
                    className="btn-sm"
                    disabled={historyBusy}
                    onClick={loadProfileHistory}
                    title={tr("Frissítés", "Refresh")}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>
              </div>

              {profileHistory.length === 0 ? (
                <div className="muted-sm" style={{ marginTop: 8 }}>
                  {tr("Még nincs rögzített előzmény — az első mentés vagy szinkron után itt fognak megjelenni a visszaállítható verziók.", "No checkpoints recorded yet — versions will appear here after your first save or sync.")}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
                  {profileHistory.map((entry) => {
                    const sourceLabel = (() => {
                      switch (entry.source) {
                        case "manual-save":
                          return tr("Mentés", "Save");
                        case "manual-snapshot":
                          return tr("Manuális", "Manual");
                        case "pre-cloud-pull":
                          return tr("Letöltés előtti", "Pre-Pull");
                        case "pre-push-cloud-backup":
                          return tr("Felhő másolat", "Cloud Backup");
                        case "cloud-push":
                          return tr("Feltöltés", "Push");
                        case "pre-import":
                          return tr("Import előtti", "Pre-Import");
                        case "pre-restore":
                          return tr("Visszaállítás előtti", "Pre-Restore");
                        default:
                          return entry.source;
                      }
                    })();
                    return (
                      <div
                        key={entry.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                          padding: "8px 10px",
                          borderRadius: 8,
                          border: "1px solid var(--border-subtle, #e2e8f0)",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: "1 1 240px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="pill-badge">{sourceLabel}</span>
                            <strong style={{ fontSize: 12.5 }}>{entry.label}</strong>
                            <span className="muted-sm">
                              {new Date(entry.created_at_ms).toLocaleString(bcp47)}
                            </span>
                          </div>
                          <div className="muted-sm" style={{ marginTop: 2 }}>
                            {entry.summary.workspaces} {tr("munkatér", "workspace")} ·{" "}
                            {entry.summary.notes}{" "}
                            {tr("jegyzet", "notes")} · {entry.summary.projects}{" "}
                            {tr("projekt", "projects")} · {entry.summary.agents}{" "}
                            {tr("ügynök", "agents")} · {entry.summary.drives}{" "}
                            {tr("meghajtó", "drives")} ·{" "}
                            {Math.max(1, Math.round(entry.size_bytes / 1024))} KB
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          <button
                            className="btn-sm"
                            disabled={historyBusy || profileBusy}
                            onClick={async () => {
                              setHistoryBusy(true);
                              setProfileErr(null);
                              setProfileMsg(null);
                              try {
                                const restored = onRestoreProfileHistory
                                  ? await onRestoreProfileHistory(entry.id)
                                  : await api.profileHistoryRestore(entry.id);
                                setProfileDraft(restored);
                                loadProfileHistory();
                                setProfileMsg(
                                  trf("Visszaállítva erre az állapotra: {0}", "Restored checkpoint: {0}", [entry.label])
                                );
                              } catch (err) {
                                setProfileErr(err instanceof Error ? err.message : String(err));
                              } finally {
                                setHistoryBusy(false);
                              }
                            }}
                          >
                            <RotateCcw size={12} /> {tr("Visszaállítás", "Restore")}
                          </button>
                          <button
                            className="btn-sm"
                            disabled={historyBusy}
                            title={tr("Törlés", "Delete")}
                            onClick={async () => {
                              setHistoryBusy(true);
                              try {
                                await api.profileHistoryDelete(entry.id);
                                loadProfileHistory();
                              } catch (err) {
                                setProfileErr(err instanceof Error ? err.message : String(err));
                              } finally {
                                setHistoryBusy(false);
                              }
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <SettingsPrivacySecurityCard authAuthenticated={authAuthenticated} />
            {privacyLegalCard}
          </div>
        )}

        {!wizardOpen && tab === "security" && (
          <div className="settings-body" data-testid="settings-security-panel">
            <SettingsPrivacySecurityCard authAuthenticated={authAuthenticated} />

            <KitCard accentColor="#059669" padding="16px 18px">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <ShieldCheck size={16} color="#059669" />
                  <strong>{tr("Super App Adathozzáférési Napló (BLAKE3 Audit)", "Super App Data Access Audit Log (BLAKE3)")}</strong>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    className="filter-input"
                    style={{ minWidth: 160, fontSize: 12, padding: "4px 8px" }}
                    value={shellAuditFilter}
                    onChange={(e) => setShellAuditFilter(e.target.value)}
                    placeholder={tr("Szűrés app / művelet...", "Filter app / action...")}
                  />
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      void api.shellAudit().then((rows) => {
                        if (Array.isArray(rows)) setShellAudit(rows);
                      }).catch(() => {});
                    }}
                  >
                    <RefreshCw size={11} /> {tr("Frissítés", "Refresh")}
                  </button>
                </div>
              </div>
              <div className="sp-audit-table">
                {shellAudit
                  .filter((e) => {
                    const q = shellAuditFilter.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      e.app_name.toLowerCase().includes(q) ||
                      e.app_slug.toLowerCase().includes(q) ||
                      e.action.toLowerCase().includes(q) ||
                      e.summary.toLowerCase().includes(q)
                    );
                  })
                  .slice(0, 60)
                  .map((entry) => (
                    <div key={entry.id} className="sp-audit-row">
                      <span className="muted-sm">{new Date(entry.timestamp_ms).toLocaleTimeString(bcp47)}</span>
                      <strong className="truncate">{entry.app_name || entry.app_slug}</strong>
                      <span className="truncate">{entry.action}</span>
                      <span className="muted-sm truncate">{entry.summary}</span>
                      <span className={`pill-badge ${entry.allowed ? "ok" : "warn"}`}>
                        {entry.allowed ? tr("Engedélyezve", "Allow") : tr("Tiltva", "Deny")}
                      </span>
                    </div>
                  ))}
                {shellAudit.length === 0 && (
                  <div className="muted-sm" style={{ padding: "8px 0" }}>
                    {tr("Még nincs naplózott companion/SSO adathozzáférés.", "No companion or SSO data access events recorded yet.")}
                  </div>
                )}
              </div>
            </KitCard>

            {privacyLegalCard}
          </div>
        )}

        {!wizardOpen && tab === "apps" && profileDraft && (
          <div className="settings-body">
            <div className="settings-benefit-box">
              <Sparkles size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>{t("settings.nav.apps")}</strong>
                {t("settings.benefit.apps")}
              </div>
            </div>

            <KitCard accentColor="#2563eb" padding="14px 16px">
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Globe size={14} color="#2563eb" />
                    {tr("Super App Ökoszisztéma · WebPass Portálok & Companion Appok", "Super App Ecosystem · WebPass Portals & Companion Apps")}
                  </strong>
                  <span className="pill-badge">
                    {shellCompanions.filter((c) => c.installed).length}/{shellCompanions.length} {tr("telepítve", "installed")}
                  </span>
                </div>
                <form
                  style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const norm = normalizeWebUrlInput(newPortalUrl);
                    if (!norm || !newPortalName.trim()) return;
                    const item: EcosystemWebApp = {
                      id: `custom-${Date.now()}`,
                      name: newPortalName.trim(),
                      domain: new URL(norm).host,
                      url: norm,
                      tagHu: "Egyéni WebPass portál",
                      tagEn: "Custom WebPass portal",
                      category: "custom",
                      commerceKind: "none",
                      embedMode: "iframe",
                      chromeless: true,
                      isFirstParty: false,
                    };
                    const next = [item, ...customWebDrafts];
                    setCustomWebDrafts(next);
                    saveCustomWebApps(next);
                    setNewPortalName("");
                    setNewPortalUrl("");
                  }}
                >
                  <input
                    className="filter-input"
                    style={{ flex: "1 1 140px" }}
                    value={newPortalName}
                    onChange={(e) => setNewPortalName(e.target.value)}
                    placeholder={tr("Portál neve...", "Portal name...")}
                    required
                  />
                  <input
                    className="filter-input"
                    style={{ flex: "2 1 200px" }}
                    type="url"
                    value={newPortalUrl}
                    onChange={(e) => setNewPortalUrl(e.target.value)}
                    placeholder="https://..."
                    required
                  />
                  <button type="submit" className="btn-sm primary">
                    <Plus size={12} /> {tr("Hozzáadás", "Add Portal")}
                  </button>
                </form>
                {customWebDrafts.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {customWebDrafts.map((p) => (
                      <span key={p.id} className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {p.name} ({p.domain})
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => {
                            const next = customWebDrafts.filter((x) => x.id !== p.id);
                            setCustomWebDrafts(next);
                            saveCustomWebApps(next);
                          }}
                          aria-label={tr("Törlés", "Remove")}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </KitCard>

            <div className="settings-app-grid">
              {/* FilePass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <HardDrive size={15} /> {tr("FilePass Fájlkezelő", "FilePass File Manager")}
                </div>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.filepass.dual_pane_default}
                    onChange={(e) => updateAppSection("filepass", { dual_pane_default: e.target.checked })}
                  />
                  <span>{tr("Kétpaneles mód alapértelmezettként", "Dual-pane mode by default")}</span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={showHidden}
                    onChange={(e) => {
                      onChangeShowHidden(e.target.checked);
                      updateAppSection("filepass", { show_hidden: e.target.checked });
                    }}
                  />
                  <span>{tr("Rejtett (.) fájlok mutatása", "Show hidden (.) files")}</span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={defaultVerify}
                    onChange={(e) => {
                      onChangeDefaultVerify(e.target.checked);
                      updateAppSection("filepass", { verify_blake3: e.target.checked });
                    }}
                  />
                  <span>
                    {tr(
                      "BLAKE3 bitpontos ellenőrzés másolás után",
                      "BLAKE3 bit-exact verification after copy"
                    )}
                  </span>
                </label>
              </div>

              {/* EditPass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <Edit3 size={15} /> {tr("EditPass IDE & Dokumentumstúdió", "EditPass IDE & Document Studio")}
                </div>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.editpass.autosave}
                    onChange={(e) => updateAppSection("editpass", { autosave: e.target.checked })}
                  />
                  <span>
                    {tr(
                      "Automatikus piszkozat mentés gépelés közben",
                      "Auto-save drafts while typing"
                    )}
                  </span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.editpass.show_project_explorer}
                    onChange={(e) =>
                      updateAppSection("editpass", { show_project_explorer: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Bal oldali többmappás Projekt Fájlfa megjelenítése",
                      "Show multi-folder Project Explorer sidebar"
                    )}
                  </span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.editpass.csv_colorize}
                    onChange={(e) => updateAppSection("editpass", { csv_colorize: e.target.checked })}
                  />
                  <span>{tr("CSV táblázat oszlopszínezés", "CSV table column coloring")}</span>
                </label>
                <label className="modal-field" style={{ marginBottom: 0 }}>
                  <span>{tr("Kódszerkesztő betűméret (px)", "Code editor font size (px)")}</span>
                  <input
                    type="number"
                    min={10}
                    max={24}
                    className="path-input"
                    value={resolvedAppSettings.editpass.font_size}
                    onChange={(e) =>
                      updateAppSection("editpass", { font_size: Number(e.target.value) || 13 })
                    }
                  />
                </label>
              </div>

              {/* ProjectPass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <FolderKanban size={15} /> {tr("ProjectPass Projektek", "ProjectPass Projects")}
                </div>
                <label className="modal-field" style={{ marginBottom: 4 }}>
                  <span>{tr("Alapértelmezett feladat nézet", "Default task view")}</span>
                  <select
                    value={resolvedAppSettings.projectpass.default_view}
                    onChange={(e) =>
                      updateAppSection("projectpass", { default_view: e.target.value })
                    }
                  >
                    <option value="kanban">{tr("Kanban tábla", "Kanban board")}</option>
                    <option value="list">{tr("Lista nézet", "List view")}</option>
                    <option value="table">{tr("Táblázat", "Table")}</option>
                    <option value="timeline">{tr("Idővonal", "Timeline")}</option>
                  </select>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.projectpass.auto_record_agent_talk}
                    onChange={(e) =>
                      updateAppSection("projectpass", {
                        auto_record_agent_talk: e.target.checked,
                      })
                    }
                  />
                  <span>{tr("Agent feladatok naplózása a TalkPass-ban", "Log agent tasks in TalkPass")}</span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.projectpass.auto_link_project_folders}
                    onChange={(e) =>
                      updateAppSection("projectpass", {
                        auto_link_project_folders: e.target.checked,
                      })
                    }
                  />
                  <span>
                    {tr(
                      "Projekt mappák automatikus csatolása EditPass-hoz",
                      "Auto-link project folders to EditPass"
                    )}
                  </span>
                </label>
              </div>

              {/* TalkPass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <MessageSquare size={15} /> {tr("TalkPass Kommunikáció", "TalkPass Communication")}
                </div>
                <label className="modal-field" style={{ marginBottom: 4 }}>
                  <span>{tr("Alapértelmezett beszélgetési nyelv", "Default conversation language")}</span>
                  <select
                    value={resolvedAppSettings.talkpass.default_lang}
                    onChange={(e) => updateAppSection("talkpass", { default_lang: e.target.value })}
                  >
                    {BUILTIN_LANGUAGE_META.map((m) => (
                      <option key={m.code} value={m.code}>
                        {m.name} ({m.code.toUpperCase()})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.talkpass.auto_translate}
                    onChange={(e) =>
                      updateAppSection("talkpass", { auto_translate: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Üzenetek és átiratok élő fordítása",
                      "Live translation of messages & transcripts"
                    )}
                  </span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.talkpass.record_agent_sessions}
                    onChange={(e) =>
                      updateAppSection("talkpass", { record_agent_sessions: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Agent Sessionök rögzítése csatornába",
                      "Record agent sessions in channel"
                    )}
                  </span>
                </label>

                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: "1px solid var(--border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Bell size={13} />
                      {tr(
                        "Push értesítések & Lebegő Chat Buborék (Messenger mód)",
                        "Push Notifications & Floating Chat Bubble (Messenger Mode)"
                      )}
                    </strong>
                    {talkCaps && (
                      <span className="pill-badge" style={{ fontSize: 11 }}>
                        {talkCaps.platform === "android"
                          ? tr("Android Bubbles API (Play-kompatibilis)", "Android Bubbles API (Play Safe)")
                          : talkCaps.macos_floating_dock
                            ? tr("macOS Lebegő Dokk + Értesítési Központ", "macOS Floating Dock + Notification Center")
                            : talkCaps.wayland_limited
                              ? tr("Linux Wayland (Push + Tálca)", "Linux Wayland (Push + Tray)")
                              : talkCaps.platform === "windows"
                                ? tr("Windows Értesítés + Lebegő Chat Buborék", "Windows Toast + Floating Chat Head")
                                : tr("Asztali lebegő ablak + Push", "Desktop Overlay + Push")}
                      </span>
                    )}
                  </div>

                  <label className="modal-check">
                    <input
                      type="checkbox"
                      checked={talkNotifyPrefs.notify_enabled}
                      onChange={(e) => void updateTalkNotify({ notify_enabled: e.target.checked })}
                    />
                    <span>
                      {tr(
                        "Rendszer Push / legördülő értesítések engedélyezése",
                        "Enable OS Push / Toast notifications"
                      )}
                    </span>
                  </label>

                  <label className="modal-check">
                    <input
                      type="checkbox"
                      checked={talkNotifyPrefs.bubble_enabled}
                      onChange={(e) => void updateTalkNotify({ bubble_enabled: e.target.checked })}
                    />
                    <span>
                      {tr(
                        "Lebegő Chat Head buborék más appok fölött (kattintásra Mini-Chat)",
                        "Floating Chat Head bubble above all apps (click for Mini-Chat)"
                      )}
                    </span>
                  </label>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <label className="modal-field" style={{ marginBottom: 0 }}>
                      <span>{tr("Értesítési kör", "Notification scope")}</span>
                      <select
                        value={talkNotifyPrefs.notify_scope}
                        onChange={(e) =>
                          void updateTalkNotify({ notify_scope: e.target.value as TalkNotifyScope })
                        }
                      >
                        <option value="all">
                          {tr("Minden bejövő üzenet", "All incoming messages")}
                        </option>
                        <option value="direct_mentions">
                          {tr("Csak privát (DM) & @említések", "Direct (DM) & @mentions only")}
                        </option>
                        <option value="none">
                          {tr("Nincs felugró értesítés", "No popup notifications")}
                        </option>
                      </select>
                    </label>
                    <label className="modal-field" style={{ marginBottom: 0 }}>
                      <span>{tr("Zero-Knowledge előnézet", "Zero-Knowledge preview")}</span>
                      <select
                        value={talkNotifyPrefs.notify_preview}
                        onChange={(e) =>
                          void updateTalkNotify({
                            notify_preview: e.target.value as TalkNotifyPreview,
                          })
                        }
                      >
                        <option value="sender_and_body">
                          {tr("Feladó + üzenet szövege", "Sender + message text")}
                        </option>
                        <option value="sender_only">
                          {tr("Csak feladó és szoba", "Sender and room only")}
                        </option>
                        <option value="hidden">
                          {tr("Teljes titoktartás (szöveg elrejtve)", "Strict privacy (hide text)")}
                        </option>
                      </select>
                    </label>
                  </div>

                  <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                    <label className="modal-check">
                      <input
                        type="checkbox"
                        checked={talkNotifyPrefs.notify_sound}
                        onChange={(e) => void updateTalkNotify({ notify_sound: e.target.checked })}
                      />
                      <span>{tr("Hangjelzés", "Notification sound")}</span>
                    </label>
                    <label className="modal-check">
                      <input
                        type="checkbox"
                        checked={talkNotifyPrefs.notify_dnd}
                        onChange={(e) => void updateTalkNotify({ notify_dnd: e.target.checked })}
                      />
                      <span>{tr("Ne zavarj (DND)", "Do Not Disturb (DND)")}</span>
                    </label>
                  </div>

                  {(talkCaps?.platform === "android" || Boolean(window.SkillPassAndroid)) && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        padding: 8,
                        borderRadius: 8,
                        background: "var(--bg-elev)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      <label className="modal-check">
                        <input
                          type="checkbox"
                          checked={talkNotifyPrefs.android_bg_service}
                          onChange={(e) =>
                            void updateTalkNotify({ android_bg_service: e.target.checked })
                          }
                        />
                        <span>
                          {tr(
                            "EU adatközpontban (Iron Mountain AMS-1, Haarlem, Hollandia) futó, Big-Tech szolgáltatóktól függetlenített háttér-push (SSD Nodes / Strasmore, Inc., al-adatfeldolgozó: Hivelocity, LLC — GDPR DPA + EU SCC + kötelező kliensoldali SPZK1 titkosítás).",
                            "EU-datacenter background push (Iron Mountain AMS-1, Haarlem, Netherlands) independent of Big-Tech providers (SSD Nodes / Strasmore, Inc., subprocessor Hivelocity, LLC — GDPR DPA + EU SCCs + mandatory client-side SPZK1 encryption)."
                          )}
                        </span>
                      </label>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            requestAndroidNotificationPermission();
                            window.setTimeout(
                              () => setAndroidNotifStatus(getAndroidNotificationStatus()),
                              800
                            );
                          }}
                        >
                          {androidNotifStatus?.granted
                            ? tr("Értesítési engedély: OK", "Notification permission: Granted")
                            : tr("Android értesítések engedélyezése", "Grant Android notifications")}
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            openAndroidBubbleSettings();
                          }}
                        >
                          {tr("Android Buborék beállítások", "Android Bubble settings")}
                        </button>
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
                    <button
                      type="button"
                      className="btn-xs primary"
                      onClick={async () => {
                        setTalkTestStatus(null);
                        try {
                          if (!window.SkillPassAndroid && typeof Notification !== "undefined" && Notification.permission === "default") {
                            await Notification.requestPermission().catch(() => {});
                          }
                          await sendTalkNativeNotification({
                            title: "SkillPass TalkPass",
                            body: tr(
                              "Teszt értesítés: a Push & Chat Head rendszer aktív!",
                              "Test notification: Push & Chat Head system is active!"
                            ),
                            channelId: "chn_general",
                            sound: talkNotifyPrefs.notify_sound,
                          });
                          if (!window.SkillPassAndroid && talkNotifyPrefs.bubble_enabled) {
                            await showTalkBubble();
                          }
                          setTalkTestStatus(
                            tr(
                              "Teszt értesítés elküldve!",
                              "Test notification dispatched!"
                            )
                          );
                        } catch (err) {
                          setTalkTestStatus(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      <Bell size={12} /> {tr("Teszt értesítés & buborék", "Test Notification & Bubble")}
                    </button>
                    {talkTestStatus && <span className="muted-sm">{talkTestStatus}</span>}
                  </div>
                </div>
              </div>

              {/* AgentPass & MCP */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <Bot size={15} /> {tr("AgentPass & Beépített MCP", "AgentPass & Built-in MCP")}
                </div>
                <label className="modal-field" style={{ marginBottom: 4 }}>
                  <span>{tr("Ollama Lokális URL", "Ollama Local URL")}</span>
                  <input
                    className="path-input"
                    value={resolvedAppSettings.agentpass.ollama_url}
                    onChange={(e) => updateAppSection("agentpass", { ollama_url: e.target.value })}
                  />
                </label>
                <label className="modal-field" style={{ marginBottom: 4 }}>
                  <span>Apple MLX Server URL</span>
                  <input
                    className="path-input"
                    value={resolvedAppSettings.agentpass.mlx_url}
                    onChange={(e) => updateAppSection("agentpass", { mlx_url: e.target.value })}
                  />
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.agentpass.mcp_http_enabled}
                    onChange={(e) =>
                      updateAppSection("agentpass", { mcp_http_enabled: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "HTTP MCP végpont (`/mcp`) aktív",
                      "HTTP MCP endpoint (`/mcp`) enabled"
                    )}
                  </span>
                </label>
              </div>

              {/* DrivePass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <Disc3 size={15} /> {tr("DrivePass Meghajtó Leltár", "DrivePass Drive Inventory")}
                </div>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.drivepass.verify_bitrot_blake3}
                    onChange={(e) =>
                      updateAppSection("drivepass", { verify_bitrot_blake3: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "BLAKE3 bithiba (bit-rot) ellenőrzés bekapcsolása",
                      "Enable BLAKE3 bit-rot verification"
                    )}
                  </span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.drivepass.auto_scan_on_mount}
                    onChange={(e) =>
                      updateAppSection("drivepass", { auto_scan_on_mount: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Külső meghajtó csatlakozásakor gyors szkennelés",
                      "Quick scan when external drive mounts"
                    )}
                  </span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.drivepass.include_in_cloud_inventory}
                    onChange={(e) =>
                      updateAppSection("drivepass", {
                        include_in_cloud_inventory: e.target.checked,
                      })
                    }
                  />
                  <span>
                    {tr(
                      "Meghajtó leltár szinkronizálása SkillPass.space-re",
                      "Sync drive inventory to SkillPass.space"
                    )}
                  </span>
                </label>
              </div>

              {/* RemotePass */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <Monitor size={15} /> RemotePass & NodePass
                </div>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.remotepass.allow_unattended}
                    onChange={(e) =>
                      updateAppSection("remotepass", { allow_unattended: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Felügyelet nélküli (PIN) hozzáférés engedélyezése",
                      "Allow unattended (PIN) access"
                    )}
                  </span>
                </label>
                <label className="modal-field" style={{ marginBottom: 0 }}>
                  <span>{tr("Alapértelmezett gép típus", "Default machine type")}</span>
                  <select
                    value={resolvedAppSettings.remotepass.default_kind}
                    onChange={(e) =>
                      updateAppSection("remotepass", { default_kind: e.target.value })
                    }
                  >
                    <option value="desktop">{tr("Asztali / Laptop", "Desktop / Laptop")}</option>
                    <option value="vps">{tr("Felhő VPS", "Cloud VPS")}</option>
                    <option value="ssh">SSH Node</option>
                  </select>
                </label>
              </div>

              {/* Vault & 3-2-1 */}
              <div className="settings-app-card">
                <div className="settings-app-card-head">
                  <Database size={15} /> {tr("Vault & 3-2-1 Védelem", "Vault & 3-2-1 Protection")}
                </div>
                <label className="modal-field" style={{ marginBottom: 4 }}>
                  <span>{tr("Automatikus zárolás (perc)", "Auto-lock (minutes)")}</span>
                  <input
                    type="number"
                    min={1}
                    max={240}
                    className="path-input"
                    value={resolvedAppSettings.vault.auto_lock_minutes}
                    onChange={(e) =>
                      updateAppSection("vault", {
                        auto_lock_minutes: Number(e.target.value) || 15,
                      })
                    }
                  />
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={resolvedAppSettings.vault.require_321_alerts}
                    onChange={(e) =>
                      updateAppSection("vault", { require_321_alerts: e.target.checked })
                    }
                  />
                  <span>
                    {tr(
                      "Piros 3-2-1 mentési hiány figyelmeztetések",
                      "Red 3-2-1 backup gap alerts"
                    )}
                  </span>
                </label>
              </div>
            </div>

            {profileMsg && (
              <div className="dict-status">
                <Check size={13} /> {profileMsg}
              </div>
            )}
            {profileErr && <div className="sp-auth-err">{profileErr}</div>}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="btn-sm primary"
                disabled={profileBusy}
                onClick={async () => {
                  setProfileBusy(true);
                  setProfileErr(null);
                  setProfileMsg(null);
                  try {
                    const saved = await onSaveProfile({
                      ...profileDraft,
                      sections: {
                        ...profileDraft.sections,
                        app_settings: resolvedAppSettings,
                      },
                    });
                    setProfileDraft(saved);
                    setProfileMsg(t("settings.apps.saved_msg"));
                  } catch (err) {
                    setProfileErr(err instanceof Error ? err.message : String(err));
                  } finally {
                    setProfileBusy(false);
                  }
                }}
              >
                <Save size={13} /> {t("settings.apps.save_all")}
              </button>
            </div>
          </div>
        )}

        {!wizardOpen && tab === "workspaces" && (
          <div className="settings-body">
            <div className="settings-benefit-box">
              <Layers size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>{t("settings.tab.workspaces")}</strong>
                {t("settings.benefit.workspaces")}
              </div>
            </div>
            <p className="modal-sub">{t("settings.ws.intro")}</p>

            <div className="dict-add-row">
              <input
                className="filter-input"
                style={{ flex: 1 }}
                placeholder={t("settings.ws.new_ph")}
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
              />
              <button
                className="btn-sm primary"
                disabled={wsBusy || !newWsName.trim()}
                onClick={async () => {
                  setWsBusy(true);
                  try {
                    await onCreateWorkspace(newWsName.trim());
                    setNewWsName("");
                  } finally {
                    setWsBusy(false);
                  }
                }}
              >
                <Plus size={13} /> {t("settings.ws.save_current")}
              </button>
              <button
                className="btn-sm"
                disabled={wsBusy}
                onClick={async () => {
                  setWsBusy(true);
                  try {
                    await onUpdateActiveWorkspace();
                  } finally {
                    setWsBusy(false);
                  }
                }}
              >
                <Save size={13} /> {t("settings.ws.update_active")}
              </button>
            </div>

            <div className="dict-list">
              {workspaces.map((ws) => {
                const active = ws.id === activeWorkspaceId;
                const isEditing = editingWsId === ws.id;
                return (
                  <div key={ws.id} className="ws-card" style={{ flexWrap: "wrap", gap: 10 }}>
                    {isEditing ? (
                      <form
                        style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!editWsName.trim()) return;
                          setWsBusy(true);
                          try {
                            await onUpdateWorkspace(ws.id, {
                              name: editWsName.trim(),
                              description: editWsDesc.trim(),
                              color: editWsColor,
                              members: editWsMembers,
                              data_sources: editWsDataSources,
                            });
                            setEditingWsId(null);
                          } finally {
                            setWsBusy(false);
                          }
                        }}
                      >
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <input
                            className="filter-input"
                            style={{ flex: "1 1 180px" }}
                            value={editWsName}
                            onChange={(e) => setEditWsName(e.target.value)}
                            placeholder={tr("Munkatér neve…", "Workspace name…")}
                            autoFocus
                          />
                          <input
                            type="color"
                            value={editWsColor || "#2563EB"}
                            onChange={(e) => setEditWsColor(e.target.value.toUpperCase())}
                            title={tr("Munkatér színe", "Workspace color")}
                            style={{ width: 34, height: 30, padding: 2, borderRadius: 6, border: "1px solid var(--border)", background: "transparent", cursor: "pointer" }}
                          />
                        </div>
                        <input
                          className="filter-input"
                          value={editWsDesc}
                          onChange={(e) => setEditWsDesc(e.target.value)}
                          placeholder={tr("Rövid leírás (opcionális)…", "Short description (optional)…")}
                        />

                        {/* RBAC Members Editor */}
                        <div className="ws-subeditor-box">
                          <strong>{tr("Kollégák & Jogosultságok (RBAC)", "Members & Permissions (RBAC)")}</strong>
                          <div className="muted-sm">
                            {tr(
                              "Állítsd be, ki mely alkalmazásokat és widgeteket láthatja (pl. ",
                              "Configure which apps and widgets each member can access (e.g. "
                            )}
                            <code>restricted_app</code>
                            {tr(" szerepkörrel lebutított célnézet).", " for a focused restricted view).")}
                          </div>
                          {editWsMembers.map((m, idx) => (
                            <div key={m.id} className="ws-rbac-row">
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                                <strong style={{ fontSize: 12 }}>{m.label}</strong>
                                <span className="muted-sm">{m.email}</span>
                                <select
                                  className="filter-input"
                                  style={{ padding: "2px 6px", fontSize: 12 }}
                                  value={m.role}
                                  onChange={(e) => {
                                    const next = [...editWsMembers];
                                    next[idx] = { ...m, role: e.target.value };
                                    setEditWsMembers(next);
                                  }}
                                >
                                  <option value="owner">{tr("Tulajdonos", "Owner")}</option>
                                  <option value="admin">{tr("Adminisztrátor", "Admin")}</option>
                                  <option value="editor">{tr("Szerkesztő", "Editor")}</option>
                                  <option value="viewer">{tr("Olvasó", "Viewer")}</option>
                                  <option value="restricted_app">
                                    {tr("Csak engedélyezett appok", "Allowed apps only")}
                                  </option>
                                </select>
                                <label className="ws-check-chip">
                                  <input
                                    type="checkbox"
                                    checked={m.can_export}
                                    onChange={(e) => {
                                      const next = [...editWsMembers];
                                      next[idx] = { ...m, can_export: e.target.checked };
                                      setEditWsMembers(next);
                                    }}
                                  />
                                  {tr("Exportálás", "Export")}
                                </label>
                                <label className="ws-check-chip">
                                  <input
                                    type="checkbox"
                                    checked={m.can_share}
                                    onChange={(e) => {
                                      const next = [...editWsMembers];
                                      next[idx] = { ...m, can_share: e.target.checked };
                                      setEditWsMembers(next);
                                    }}
                                  />
                                  {tr("Megosztás", "Share")}
                                </label>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  onClick={() =>
                                    setEditWsMembers(editWsMembers.filter((_, i) => i !== idx))
                                  }
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                              {m.role === "restricted_app" && (
                                <div className="ws-allowed-apps">
                                  <span className="muted-sm">{tr("Látható appok:", "Visible apps:")}</span>
                                  {[
                                    "filepass",
                                    "screenpass",
                                    "clippass",
                                    "notespass",
                                    "projectpass",
                                    "editpass",
                                    "talkpass",
                                    "drivepass",
                                    "vault",
                                  ].map((appId) => {
                                    const has = m.allowed_apps.includes(appId);
                                    return (
                                      <label key={appId} className="ws-check-chip">
                                        <input
                                          type="checkbox"
                                          checked={has}
                                          onChange={(e) => {
                                            const next = [...editWsMembers];
                                            next[idx] = {
                                              ...m,
                                              allowed_apps: e.target.checked
                                                ? [...m.allowed_apps, appId]
                                                : m.allowed_apps.filter((x) => x !== appId),
                                            };
                                            setEditWsMembers(next);
                                          }}
                                        />
                                        {appId}
                                      </label>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          ))}
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                            <input
                              className="filter-input"
                              style={{ flex: "1 1 120px" }}
                              placeholder={tr("Név / szerep…", "Name / role…")}
                              value={newMemberLabel}
                              onChange={(e) => setNewMemberLabel(e.target.value)}
                            />
                            <input
                              className="filter-input"
                              style={{ flex: "1 1 150px" }}
                              placeholder={tr("E-mail / SkillPass.ID…", "Email / SkillPass.ID…")}
                              value={newMemberEmail}
                              onChange={(e) => setNewMemberEmail(e.target.value)}
                            />
                            <select
                              className="filter-input"
                              value={newMemberRole}
                              onChange={(e) => setNewMemberRole(e.target.value)}
                            >
                              <option value="restricted_app">
                                {tr("Csak kijelölt appok", "Selected apps only")}
                              </option>
                              <option value="viewer">{tr("Olvasó", "Viewer")}</option>
                              <option value="editor">{tr("Szerkesztő", "Editor")}</option>
                              <option value="admin">{tr("Adminisztrátor", "Admin")}</option>
                            </select>
                            <button
                              type="button"
                              className="btn-sm"
                              onClick={() => {
                                if (!newMemberLabel.trim()) return;
                                setEditWsMembers([
                                  ...editWsMembers,
                                  {
                                    id: `m-${Date.now()}`,
                                    label: newMemberLabel.trim(),
                                    email: newMemberEmail.trim(),
                                    role: newMemberRole,
                                    allowed_apps: ["notespass", "projectpass"],
                                    allowed_widgets: [],
                                    can_export: newMemberRole === "admin",
                                    can_share: newMemberRole === "admin",
                                    can_manage_data_sources: false,
                                  },
                                ]);
                                setNewMemberLabel("");
                                setNewMemberEmail("");
                              }}
                            >
                              <Plus size={12} /> {tr("Tag hozzáadása", "Add member")}
                            </button>
                          </div>
                        </div>

                        {/* Protected Data Sources & Learning DBs Editor */}
                        <div className="ws-subeditor-box">
                          <strong>
                            {tr(
                              "Védett Adatforrások & Tanuló Adatbázisok",
                              "Protected Data Sources & Learning DBs"
                            )}
                          </strong>
                          <div className="muted-sm">
                            {tr(
                              "Kapcsold be az adatszivárgás-védelmet, hogy a tanuló adatbázist csak AI inference kérdezhesse, de nyersen ne lehessen ellopni/exportálni.",
                              "Enable anti-exfiltration protection so learning DBs can only be queried via AI inference without raw export."
                            )}
                          </div>
                          {editWsDataSources.map((ds, idx) => (
                            <div key={ds.id} className="ws-rbac-row">
                              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                                <strong style={{ fontSize: 12 }}>{ds.name}</strong>
                                <code className="perm-pill">{ds.kind}</code>
                                <span className="muted-sm">{ds.uri_or_dsn}</span>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  onClick={() =>
                                    setEditWsDataSources(
                                      editWsDataSources.filter((_, i) => i !== idx)
                                    )
                                  }
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                              <div className="ws-allowed-apps">
                                {(
                                  [
                                    ["prevent_raw_export", tr("Nyers export tiltva", "Prevent raw export")],
                                    ["encrypted_at_rest", tr("Titkosítva tárolva", "Encrypted at rest")],
                                    ["ai_inference_only", tr("Csak AI inference", "AI inference only")],
                                    ["watermark_queries", tr("Vízjelezett válasz", "Watermarked queries")],
                                    ["audit_reads", tr("Olvasási audit", "Audit reads")],
                                  ] as const
                                ).map(([flag, lbl]) => (
                                  <label key={flag} className="ws-check-chip">
                                    <input
                                      type="checkbox"
                                      checked={ds.protection[flag]}
                                      onChange={(e) => {
                                        const next = [...editWsDataSources];
                                        next[idx] = {
                                          ...ds,
                                          protection: {
                                            ...ds.protection,
                                            [flag]: e.target.checked,
                                          },
                                        };
                                        setEditWsDataSources(next);
                                      }}
                                    />
                                    {lbl}
                                  </label>
                                ))}
                              </div>
                            </div>
                          ))}
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                            <input
                              className="filter-input"
                              style={{ flex: "1 1 140px" }}
                              placeholder={tr("Adatforrás neve…", "Data source name…")}
                              value={newDsName}
                              onChange={(e) => setNewDsName(e.target.value)}
                            />
                            <select
                              className="filter-input"
                              value={newDsKind}
                              onChange={(e) => setNewDsKind(e.target.value)}
                            >
                              <option value="learning_db">{tr("Tanuló Adatbázis", "Learning Database")}</option>
                              <option value="vector_kb">{tr("Vector Tudásbázis", "Vector Knowledge Base")}</option>
                              <option value="sqlite">{tr("Titkosított SQLite", "Encrypted SQLite")}</option>
                              <option value="postgres">PostgreSQL</option>
                              <option value="local_folder">{tr("Helyi mappa", "Local Folder")}</option>
                              <option value="api">{tr("Védett API", "Protected API")}</option>
                            </select>
                            <input
                              className="filter-input"
                              style={{ flex: "1 1 160px" }}
                              placeholder={tr("vault://... vagy útvonal…", "vault://... or path…")}
                              value={newDsUri}
                              onChange={(e) => setNewDsUri(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn-sm"
                              onClick={() => {
                                if (!newDsName.trim()) return;
                                setEditWsDataSources([
                                  ...editWsDataSources,
                                  {
                                    id: `ds-${Date.now()}`,
                                    name: newDsName.trim(),
                                    kind: newDsKind,
                                    uri_or_dsn: newDsUri.trim() || `vault://${newDsKind}`,
                                    description: tr(
                                      "Munkatérhez kötött védett adatforrás",
                                      "Workspace-bound protected data source"
                                    ),
                                    protection: {
                                      prevent_raw_export: true,
                                      encrypted_at_rest: true,
                                      watermark_queries: true,
                                      ai_inference_only: true,
                                      audit_reads: true,
                                    },
                                  },
                                ]);
                                setNewDsName("");
                                setNewDsUri("");
                              }}
                            >
                              <Plus size={12} /> {tr("Adatforrás csatolása", "Attach data source")}
                            </button>
                          </div>
                        </div>

                        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                          <button type="button" className="btn-sm" onClick={() => setEditingWsId(null)}>
                            {tr("Mégse", "Cancel")}
                          </button>
                          <button type="submit" className="btn-sm primary" disabled={wsBusy || !editWsName.trim()}>
                            <Check size={13} /> {tr("Mentés", "Save")}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: 4,
                                background: ws.color || "#2563EB",
                                flexShrink: 0,
                              }}
                            />
                            <Layers size={14} />
                            <strong>{localizeBuiltinWorkspaceName(ws.name, tr)}</strong>
                            {active && (
                              <span className="pill-badge ok">
                                <Check size={11} /> {tr("Aktív", "Active")}
                              </span>
                            )}
                            {(ws.members?.length || 0) > 0 && (
                              <span className="pill-badge muted">
                                {ws.members?.length} {tr("tag (RBAC)", "member(s) (RBAC)")}
                              </span>
                            )}
                            {(ws.data_sources?.length || 0) > 0 && (
                              <span className="pill-badge ok">
                                {ws.data_sources?.length} {tr("védett adatforrás", "protected data source(s)")}
                              </span>
                            )}
                          </div>
                          {ws.description && (
                            <div className="muted-sm" style={{ marginTop: 2 }}>
                              {ws.description}
                            </div>
                          )}
                          <div className="dict-ref" style={{ marginTop: 4 }}>
                            {ws.left_uri || "local:///"} ↔ {ws.right_uri || "local:///"} ·{" "}
                            {ws.language.toUpperCase()} · {ws.theme} ·{" "}
                            {ws.installed_apps.length} {tr("app", "app")} /{" "}
                            {ws.pinned_widgets.length} {tr("widget", "widget")}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            className="btn-sm"
                            onClick={() => {
                              setEditingWsId(ws.id);
                              setEditWsName(ws.name);
                              setEditWsDesc(ws.description || "");
                              setEditWsColor(ws.color || "#2563EB");
                              setEditWsMembers(ws.members || []);
                              setEditWsDataSources(ws.data_sources || []);
                            }}
                            title={tr("Munkatér átnevezése / szerkesztése", "Rename / edit workspace")}
                          >
                            <Edit3 size={13} /> {tr("Szerkesztés", "Edit")}
                          </button>
                          {!active && (
                            <button
                              className="btn-sm primary"
                              onClick={() => onSelectWorkspace(ws.id)}
                            >
                              {tr("Váltás", "Switch")}
                            </button>
                          )}
                          {workspaces.length > 1 && (
                            <button
                              className="btn-sm danger"
                              disabled={wsBusy}
                              onClick={() => onDeleteWorkspace(ws.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {!wizardOpen && tab === "i18n" && (
          <div className="settings-body">
            <div data-testid="settings-lang-cards" style={{ marginBottom: 14 }}>
              <LanguageSwitcher
                variant="cards"
                value={lang}
                onChange={setLang}
              />
            </div>
            <Suspense
              fallback={
                <div className="muted-sm" style={{ padding: 24, textAlign: "center" }}>
                  {tr("Nyelvi Stúdió betöltése…", "Loading Language Studio…")}
                </div>
              }
            >
              <LanguageStudio />
            </Suspense>
          </div>
        )}

        {!wizardOpen && tab === "updates" && (() => {
          const hasUpdate = Boolean(!mobileStoreBuild && updateStatus?.update_available && updateStatus?.latest_version);
          const isUpdating = installingTag !== null || Boolean(updateProgress && updateProgress.phase !== "idle");
          const prog = updateProgress;
          const phase = prog?.phase || "idle";
          const wizardActiveStep = !isUpdating
            ? 0
            : phase === "done"
            ? 4
            : phase === "downloading" || phase === "verifying"
            ? 1
            : phase === "backing_up"
            ? 2
            : phase === "installing"
            ? 3
            : 1;
          const latestRel = newestRelease || updateStatus?.releases?.[0] || null;
          const allReleases = updateStatus?.releases ?? [];

          return (
          <div ref={updatesBodyRef} className="settings-body" data-testid="settings-updates-panel">
            {/* Hero Status Card */}
            <KitCard accentColor={hasUpdate ? "#2563eb" : "#10b981"} padding="18px 20px">
              <div className="sp-upd-hero">
                <div className="sp-upd-hero-main">
                  <span
                    className="sp-kit-icon-badge lg"
                    style={{
                      background: hasUpdate ? "rgba(37, 99, 235, 0.12)" : "rgba(16, 185, 129, 0.12)",
                      color: hasUpdate ? "#2563eb" : "#059669",
                    }}
                  >
                    {hasUpdate ? <Download size={20} /> : <CheckCircle2 size={20} />}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 16, fontWeight: 800, color: "var(--text)", lineHeight: 1.25 }}>
                      {hasUpdate
                        ? trf("Új verzió elérhető: {0}", "New version available: {0}", [
                            updateStatus?.latest_version || "",
                          ])
                        : trf("A SkillPass Space naprakész (v{0})", "SkillPass Space is up to date (v{0})", [
                            updateStatus?.current_version || APP_VERSION_FALLBACK,
                          ])}
                    </div>
                    <div className="muted-sm" style={{ marginTop: 4, lineHeight: 1.45 }}>
                      {updateStatus?.last_error
                        ? `${tr("Hiba", "Error")}: ${updateStatus.last_error}`
                        : hasUpdate
                        ? tr(
                            "Minden adatod, fájlod és beállításod biztonságban megmarad a frissítés alatt.",
                            "All your data, files, and settings stay completely safe during the update."
                          )
                        : tr(
                            "A legfrissebb verziót használod. Az automata figyelő csendben szól, ha új kiadás jelenik meg.",
                            "You are running the latest release. The automatic watcher notifies you quietly when a new version arrives."
                          )}
                    </div>
                    {!mobileStoreBuild && (
                      <div className="muted-sm" style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 999,
                            background: updateStatus?.last_error ? "#f59e0b" : "#10b981",
                            flexShrink: 0,
                          }}
                        />
                        <span>
                          {updateStatus?.last_checked_ms
                            ? trf(
                                "Automata verziófigyelő aktív · Utoljára ellenőrizve: {0}",
                                "Automatic version watcher active · Last checked: {0}",
                                [new Date(updateStatus.last_checked_ms).toLocaleTimeString(bcp47)]
                              )
                            : tr("Automata verziófigyelő aktív", "Automatic version watcher active")}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="sp-upd-hero-actions">
                  {hasUpdate && newestDownloadUrl && (
                    <button
                      type="button"
                      className="btn-primary"
                      data-testid="updates-primary-cta"
                      disabled={installingTag !== null}
                      onClick={() =>
                        void handleInstallRelease(
                          newestRelease?.tag || updateStatus?.latest_version || "latest",
                          newestDownloadUrl,
                          newestAssetName
                        )
                      }
                    >
                      {installingTag ? (
                        <RefreshCw size={14} className="spin" />
                      ) : (
                        <Download size={14} />
                      )}
                      <span>
                        {installingTag
                          ? trf("Folyamatban ({0}%)…", "Updating ({0}%)…", [
                              Math.round(updateProgress?.percent ?? 0),
                            ])
                          : trf("Frissítés és újraindítás ({0})", "Update & Restart ({0})", [
                              updateStatus?.latest_version || "",
                            ])}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn-sm ${hasUpdate ? "" : "primary"}`}
                    disabled={checkingUpdates || installingTag !== null}
                    onClick={async () => {
                      setCheckingUpdates(true);
                      try {
                        await onRefreshUpdates();
                      } finally {
                        setCheckingUpdates(false);
                      }
                    }}
                  >
                    <RefreshCw size={13} className={checkingUpdates ? "spin" : ""} />
                    <span>
                      {checkingUpdates ? t("settings.updates.checking") : tr("Ellenőrzés most", "Check now")}
                    </span>
                  </button>
                </div>
              </div>
            </KitCard>

            {!mobileStoreBuild && (compatInfo?.other_active_os_users?.length ?? 0) > 0 && (
              <KitCard accentColor="#f59e0b" padding="12px 16px">
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  <AlertTriangle size={16} color="#d97706" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong style={{ fontSize: 12.5 }}>
                      {tr(
                        "Több aktív OS-felhasználó észlelve ezen a gépen",
                        "Multiple active OS user sessions detected on this machine"
                      )}
                    </strong>
                    <div className="muted-sm" style={{ marginTop: 3 }}>
                      {trf(
                        "Másik bejelentkezett felhasználónál is fut a SkillPass Space ({0}). Windowson az emelt jogú telepítő le tudja zárni, macOS/Linux alatt viszont zárd be a másik fiókban a Tálcáról (Kilépés), hogy ne sérüljön a csere.",
                        "SkillPass Space is also running under another OS account ({0}). Close it from the tray (Quit) in the other session before updating to avoid file lock conflicts.",
                        [(compatInfo?.other_active_os_users || []).join(", ")]
                      )}
                    </div>
                  </div>
                </div>
              </KitCard>
            )}

            {!mobileStoreBuild && (() => {
              const diskFreeBytes =
                liveDiskStatus?.available_bytes ?? updateStatus?.disk_free_bytes ?? 0;
              const updateCacheBytes =
                liveDiskStatus?.update_cache_bytes ?? updateStatus?.update_cache_bytes ?? 0;
              const isDiskSpaceErr = Boolean(
                prog?.error &&
                  /no space|os error 28|tárhely|insufficient storage|disk full|112/i.test(
                    prog.error
                  )
              );
              const showLowDiskBanner =
                isDiskSpaceErr ||
                (diskFreeBytes > 0 && diskFreeBytes < 350 * 1024 * 1024);
              const fmtSpace = (b: number) =>
                b >= 1024 * 1024 * 1024
                  ? `${(b / (1024 * 1024 * 1024)).toFixed(1)} GB`
                  : `${(b / (1024 * 1024)).toFixed(1)} MB`;
              const freeLabel = fmtSpace(diskFreeBytes);
              const cacheLabel = fmtSpace(updateCacheBytes);
              return (
                <>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                      padding: "8px 12px",
                      borderRadius: 8,
                      background: "var(--panel-alt)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                      <HardDrive size={14} color={diskFreeBytes >= 350 * 1024 * 1024 ? "#059669" : "#d97706"} />
                      <span>
                        {trf("Elérhető tárhely: {0}", "Available disk space: {0}", [freeLabel])}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-xs"
                        disabled={checkingDiskSpace}
                        onClick={() => void Promise.all([checkLiveDiskSpace(), onRefreshUpdates()])}
                      >
                        <RefreshCw size={11} className={checkingDiskSpace ? "spin" : ""} />
                        <span>{tr("Szabad hely ellenőrzése", "Check free space")}</span>
                      </button>
                      {onOpenCleanPass && (
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={onOpenCleanPass}
                        >
                          <Sparkles size={11} />
                          <span>{tr("CleanPass megnyitása", "Open CleanPass")}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  {(showLowDiskBanner || cacheCleanupNote) && (
                    <KitCard accentColor="#f59e0b" padding="12px 16px">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                          gap: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0, flex: "1 1 260px" }}>
                          <AlertTriangle size={16} color="#d97706" style={{ flexShrink: 0, marginTop: 2 }} />
                          <div>
                            <strong style={{ fontSize: 12.5 }}>
                              {tr(
                                "Kevés a szabad tárhely a frissítéshez",
                                "Low disk space for update"
                              )}
                            </strong>
                            <div className="muted-sm" style={{ marginTop: 3 }}>
                              {trf(
                                "Szabad tárhely: {0} · Tisztítható frissítési gyorsítótár: {1}. Szabadíts fel legalább ~250 MB helyet a biztonságos frissítéshez.",
                                "Free space: {0} · Reclaimable update cache: {1}. Free up at least ~250 MB for a safe update.",
                                [freeLabel, cacheLabel]
                              )}
                            </div>
                            {cacheCleanupNote && (
                              <div style={{ marginTop: 4, fontSize: 11.5, color: "#059669", fontWeight: 600 }}>
                                {cacheCleanupNote}
                              </div>
                            )}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn-sm"
                            disabled={cleaningUpdateCache || installingTag !== null}
                            onClick={async () => {
                              setCleaningUpdateCache(true);
                              try {
                                const res = await api.cleanupUpdateCache();
                                const freedMb = (res.freed_bytes / (1024 * 1024)).toFixed(1);
                                const afterLabel = fmtSpace(res.available_bytes_after);
                                setCacheCleanupNote(
                                  trf(
                                    "{0} MB felszabadítva (szabad hely: {1}).",
                                    "Freed {0} MB (free space: {1}).",
                                    [freedMb, afterLabel]
                                  )
                                );
                                if (isDiskSpaceErr) {
                                  setUpdateProgress(null);
                                }
                                await Promise.all([
                                  onRefreshUpdates(),
                                  loadUpdaterMeta(),
                                  checkLiveDiskSpace(),
                                ]);
                              } finally {
                                setCleaningUpdateCache(false);
                              }
                            }}
                          >
                            {cleaningUpdateCache && <RefreshCw size={12} className="spin" />}
                            <span>
                              {tr(
                                "Gyorsítótár és régi mentések törlése",
                                "Clean cache & old backups"
                              )}
                            </span>
                          </button>
                          {onOpenCleanPass && (
                            <button
                              type="button"
                              className="btn-sm primary"
                              onClick={onOpenCleanPass}
                            >
                              <Sparkles size={12} />
                              <span>{tr("CleanPass megnyitása", "Open CleanPass")}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </KitCard>
                  )}
                </>
              );
            })()}

            {/* Guided 3-Step Update Stepper + Live Progress */}
            {!mobileStoreBuild && (isUpdating || hasUpdate) && (() => {
              const pct =
                phase === "done"
                  ? 100
                  : phase === "downloading"
                  ? Math.round(prog?.percent ?? 0)
                  : phase === "verifying" || phase === "backing_up" || phase === "installing"
                  ? 100
                  : 0;
              const dlMb = ((prog?.downloaded_bytes ?? 0) / (1024 * 1024)).toFixed(1);
              const totMb = ((prog?.total_bytes ?? 0) / (1024 * 1024)).toFixed(1);
              const spdMb = ((prog?.speed_bps ?? 0) / (1024 * 1024)).toFixed(1);
              const etaStr =
                prog?.eta_secs != null && prog.eta_secs > 0
                  ? trf("~{0} mp hátra", "~{0}s left", [prog.eta_secs])
                  : tr("számítás…", "calculating…");

              return (
                <KitCard accentColor="#2563eb" padding="14px 16px">
                  <div className="sp-upd-wizard-card">
                    <KitWizardStepper
                      activeStep={wizardActiveStep}
                      steps={[
                        {
                          id: 1,
                          title: tr("Letöltés & ellenőrzés", "Download & verify"),
                          subtitle: tr("SHA-256 védelem", "SHA-256 safety"),
                        },
                        {
                          id: 2,
                          title: tr("Automatikus mentés", "Auto backup"),
                          subtitle: tr("Visszaállási pont", "Rollback point"),
                        },
                        {
                          id: 3,
                          title: tr("Csere & újraindítás", "Install & restart"),
                          subtitle: tr("Adatok megmaradnak", "Data preserved"),
                        },
                      ]}
                    />

                    {isUpdating && (
                      <div className={`sp-upd-progress-card phase-${phase}`} style={{ margin: 0 }}>
                        <div className="sp-upd-progress-head">
                          <div>
                            <strong>
                              {phase === "done"
                                ? tr("Frissítés készen áll / elindítva!", "Update Ready / Launching!")
                                : phase === "error"
                                ? tr("A frissítés megszakadt", "Update Interrupted")
                                : trf("Frissítés folyamatban ({0})", "Updating ({0})", [
                                    prog?.version || installingTag || "",
                                  ])}
                            </strong>
                            <div className="muted-sm">
                              {phase === "error"
                                ? prog?.error || tr("A frissítés során hiba történt.", "An error occurred during update.")
                                : phase === "downloading"
                                  ? tr("Telepítő letöltése…", "Downloading installer…")
                                  : phase === "verifying"
                                    ? tr("SHA-256 ellenőrzés…", "Verifying SHA-256 checksum…")
                                    : phase === "backing_up"
                                      ? tr("Helyi visszaállási pont mentése…", "Creating local rollback backup…")
                                      : phase === "installing"
                                        ? tr("Telepítés és újraindítás…", "Installing and restarting…")
                                        : phase === "done"
                                          ? tr("Kész! Az alkalmazás újraindul.", "Ready! The application is restarting.")
                                          : tr("Kapcsolódás…", "Connecting…")}
                            </div>
                          </div>
                          <span className="sp-upd-pct-pill">{`${pct}%`}</span>
                        </div>
                        <div className="sp-upd-bar-track" aria-label={tr("Letöltési állapot", "Download progress")}>
                          <div
                            className={`sp-upd-bar-fill ${
                              phase === "downloading" && (prog?.total_bytes ?? 0) === 0
                                ? "indeterminate"
                                : ""
                            }`}
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                        <div className="sp-upd-metrics-row">
                          <span>
                            {(prog?.total_bytes ?? 0) > 0
                              ? trf("{0} MB / {1} MB letöltve", "{0} MB / {1} MB downloaded", [
                                  dlMb,
                                  totMb,
                                ])
                              : trf("{0} MB letöltve", "{0} MB downloaded", [dlMb])}
                          </span>
                          {phase === "downloading" && (
                            <span>
                              {Number(spdMb) > 0 ? `${spdMb} MB/s · ` : ""}
                              {etaStr}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </KitCard>
              );
            })()}

            {installStatusMsg && <div className="dict-status">{installStatusMsg}</div>}
            {installErrorMsg && <div className="viewer-warn">{installErrorMsg}</div>}

            {mobileStoreBuild ? (
              <KitCard accentColor="#10b981" padding="14px 16px">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: "1 1 220px" }}>
                    <ShieldCheck size={16} color="#059669" style={{ flexShrink: 0 }} />
                    <span className="muted-sm">
                      {tr(
                        "Az alkalmazás frissítéseit a Google Play / Apple App Store kezeli automatikusan. A kiadási jegyzék alább továbbra is megtekinthető.",
                        "App updates are managed automatically via Google Play / Apple App Store. Release notes remain visible below."
                      )}
                    </span>
                  </div>
                  {typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent || "") && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() =>
                        openExternalBrowserUrl(
                          "https://play.google.com/store/apps/details?id=space.skillpass.desktop"
                        )
                      }
                    >
                      <ExternalLink size={12} />
                      <span>{tr("Megnyitás a Google Play Áruházban", "Open in Google Play")}</span>
                    </button>
                  )}
                </div>
              </KitCard>
            ) : (
              <>
                {/* 3 Visual Choice Cards for Update Mode */}
                <div className="sp-upd-mode-grid">
                  {(
                    [
                      {
                        id: "auto" as const,
                        color: "#10b981",
                        bg: "rgba(16, 185, 129, 0.12)",
                        icon: <Zap size={15} />,
                        title: tr("Automatikus (Ajánlott)", "Automatic (Recommended)"),
                        desc: tr(
                          "A háttérben biztonságosan letölti és felkészíti a legújabb verziót.",
                          "Automatically downloads and stages the latest release safely."
                        ),
                      },
                      {
                        id: "notify" as const,
                        color: "#2563eb",
                        bg: "rgba(37, 99, 235, 0.12)",
                        icon: <Bell size={15} />,
                        title: tr("1 kattintásos értesítés", "1-Click notify"),
                        desc: tr(
                          "Piros jelzéssel szól, és egy gombnyomással frissíthetsz, amikor jó.",
                          "Alerts you with a badge so you can update in 1 click when ready."
                        ),
                      },
                      {
                        id: "manual" as const,
                        color: "#64748b",
                        bg: "rgba(100, 116, 139, 0.14)",
                        icon: <Clock size={15} />,
                        title: tr("Csak kézi", "Manual only"),
                        desc: tr(
                          "A figyelő jelzi az új verziót, de csak te indítasz letöltést.",
                          "Watcher notifies you of new versions; nothing downloads until you click."
                        ),
                      },
                    ]
                  ).map((m) => {
                    const active = updatePrefs.mode === m.id;
                    return (
                      <KitCard
                        key={m.id}
                        interactive
                        accentColor={active ? m.color : "#cbd5e1"}
                        padding="12px 14px"
                        onClick={async () => {
                          const saved = await api.saveUpdatePrefs({ ...updatePrefs, mode: m.id });
                          setUpdatePrefs(saved);
                          setInstallStatusMsg(
                            trf("Frissítési mód mentve: {0}", "Update mode saved: {0}", [m.title])
                          );
                        }}
                      >
                        <div className="sp-upd-mode-card">
                          <div className="sp-upd-mode-head">
                            <span
                              className="sp-kit-icon-badge sm"
                              style={{ background: m.bg, color: m.color }}
                            >
                              {m.icon}
                            </span>
                            {active && <CheckCircle2 size={15} color={m.color} />}
                          </div>
                          <div className="sp-upd-mode-title">{m.title}</div>
                          <div className="muted-sm">{m.desc}</div>
                        </div>
                      </KitCard>
                    );
                  })}
                </div>
              </>
            )}

            {/* Latest Release Highlights Only */}
            {latestRel && (
              <KitCard accentColor={latestRel.is_newer ? "#2563eb" : "#cbd5e1"} padding="14px 16px">
                <div className="release-head">
                  <div className="release-title-group">
                    <strong>{tr("Mi újdonság?", "What's new?")}</strong>
                    <code>{latestRel.tag}</code>
                    <span className="pill-badge muted" style={{ fontSize: 10.5 }}>
                      {tr("Műszaki kiadási jegyzék (EN)", "Technical changelog (EN)")}
                    </span>
                    {formatReleaseDate(latestRel.published_at, bcp47) && (
                      <span className="release-date">
                        <Calendar size={11} /> {formatReleaseDate(latestRel.published_at, bcp47)}
                      </span>
                    )}
                    {latestRel.is_newer && (
                      <span className="pill-badge warn">{tr("Új kiadás", "New release")}</span>
                    )}
                    {latestRel.is_current && (
                      <span className="pill-badge ok">{tr("Jelenlegi", "Current")}</span>
                    )}
                  </div>
                  <div className="release-actions">
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => openExternalBrowserUrl(latestRel.html_url)}
                      title="GitHub"
                    >
                      <ExternalLink size={11} />
                      <span>{tr("Kiadási oldal", "Release page")}</span>
                    </button>
                  </div>
                </div>
                {latestRel.body && (
                  <div className="release-notes-wrap" style={{ marginTop: 8 }}>
                    <div className={`release-notes-clip${latestNotesExpanded ? " expanded" : ""}`}>
                      {renderReleaseBody(latestRel.body)}
                    </div>
                    <button
                      type="button"
                      className="btn-xs"
                      style={{ marginTop: 8 }}
                      onClick={() => setLatestNotesExpanded((v) => !v)}
                    >
                      {latestNotesExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      <span>
                        {latestNotesExpanded
                          ? tr("Összecsukás", "Collapse")
                          : tr("Teljes jegyzék megjelenítése", "Show full release notes")}
                      </span>
                    </button>
                  </div>
                )}
              </KitCard>
            )}

            {/* Advanced Disclosure: Rollback Archive, Check Interval & Full Release History */}
            <AdvancedDisclosure
              title={tr(
                "Bővebben: Visszaállási pontok, ellenőrzési gyakoriság & korábbi verziók",
                "More: Rollback backups, check interval & previous versions"
              )}
              badge={localRollbacks.length > 0 ? `${localRollbacks.length}` : undefined}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {!mobileStoreBuild && (
                  <>
                    <KitOptionToggleCard
                      checked={updatePrefs.auto_backup_before_update}
                      onChange={async (checked) => {
                        const saved = await api.saveUpdatePrefs({
                          ...updatePrefs,
                          auto_backup_before_update: checked,
                        });
                        setUpdatePrefs(saved);
                      }}
                      icon={<Save size={15} />}
                      iconBg="rgba(16, 185, 129, 0.12)"
                      iconColor="#059669"
                      title={tr("Automatikus helyi mentés frissítés előtt", "Auto-backup before updating")}
                      description={tr(
                        "Internet nélkül is 1 kattintással vissza tudsz állni az előző verzióra.",
                        "Restore your previous version in 1 click without internet."
                      )}
                    />

                    <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span className="muted-sm">{tr("Ellenőrzési gyakoriság:", "Check interval:")}</span>
                        <select
                          value={updatePrefs.check_interval_minutes || 10}
                          onChange={async (e) => {
                            const saved = await api.saveUpdatePrefs({
                              ...updatePrefs,
                              check_interval_minutes: Number(e.target.value),
                            });
                            setUpdatePrefs(saved);
                          }}
                        >
                          <option value={5}>{tr("5 perc", "5 min")}</option>
                          <option value={10}>{tr("10 perc (ajánlott)", "10 min (recommended)")}</option>
                          <option value={30}>{tr("30 perc", "30 min")}</option>
                          <option value={60}>{tr("1 óra", "1 hour")}</option>
                          <option value={360}>{tr("6 óra", "6 hours")}</option>
                        </select>
                      </label>

                      <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span className="muted-sm">{tr("Megőrzött helyi verziók:", "Keep local versions:")}</span>
                        <select
                          value={updatePrefs.keep_rollback_count}
                          onChange={async (e) => {
                            const saved = await api.saveUpdatePrefs({
                              ...updatePrefs,
                              keep_rollback_count: Number(e.target.value),
                            });
                            setUpdatePrefs(saved);
                            await loadUpdaterMeta();
                          }}
                        >
                          {[1, 2, 3, 5].map((n) => (
                            <option key={n} value={n}>
                              {n} {tr("db", "versions")}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="ws-subeditor-box" style={{ gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                        <div>
                          <strong>{tr("Helyi Visszaállási Pontok", "Local Rollback Archive")}</strong>
                          <div className="muted-sm">
                            {tr(
                              "A gépen megőrzött verziók — internet nélkül 1 kattintással visszaállíthatók.",
                              "Locally cached versions on disk — restore in 1 click without internet."
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={rollbackBusy}
                          onClick={async () => {
                            setRollbackBusy(true);
                            setInstallErrorMsg(null);
                            try {
                              const dto = await api.backupCurrentVersion();
                              await loadUpdaterMeta();
                              setInstallStatusMsg(
                                trf("Helyi mentés elkészült: {0} ({1} MB)", "Backup saved: {0} ({1} MB)", [
                                  dto.version,
                                  (dto.size_bytes / 1048576).toFixed(1),
                                ])
                              );
                            } catch (e) {
                              setInstallErrorMsg(e instanceof Error ? e.message : String(e));
                            } finally {
                              setRollbackBusy(false);
                            }
                          }}
                        >
                          <Save size={13} />
                          <span>{tr("Jelenlegi verzió mentése most", "Backup Current Version")}</span>
                        </button>
                      </div>

                      {localRollbacks.length === 0 ? (
                        <div className="muted-sm">
                          {tr(
                            "Még nincs helyi mentés. Kattints a fenti gombra vagy telepíts egy frissítést az automatikus mentéshez.",
                            "No local backups yet. Click Backup Current Version above or install an update."
                          )}
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {localRollbacks.map((rb) => (
                            <div
                              key={rb.version}
                              className="ws-rbac-row"
                              style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                <code>{rb.version}</code>
                                <span className="pill-badge muted">
                                  {rb.kind === "auto"
                                    ? tr("Automatikus", "Automatic")
                                    : rb.kind === "manual"
                                      ? tr("Kézi", "Manual")
                                      : rb.kind === "backup"
                                        ? tr("Mentés", "Backup")
                                        : rb.kind}
                                </span>
                                <span className="muted-sm">
                                  {(rb.size_bytes / 1048576).toFixed(1)} MB ·{" "}
                                  {new Date(rb.saved_at_ms).toLocaleString(bcp47)}
                                </span>
                              </div>
                              <div style={{ display: "flex", gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn-xs primary"
                                  disabled={rollbackBusy}
                                  onClick={async () => {
                                    setRollbackBusy(true);
                                    setInstallErrorMsg(null);
                                    try {
                                      const res = await api.rollbackToLocalVersion(rb.version);
                                      setInstallStatusMsg(
                                        res.detail ||
                                          trf("Visszaállás elindítva: {0}", "Rollback started: {0}", [rb.version])
                                      );
                                    } catch (e) {
                                      setInstallErrorMsg(e instanceof Error ? e.message : String(e));
                                    } finally {
                                      setRollbackBusy(false);
                                    }
                                  }}
                                >
                                  <RotateCcw size={12} />
                                  <span>{tr("Visszaállás (Offline)", "Rollback (Offline)")}</span>
                                </button>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title={tr("Mentés törlése", "Delete backup")}
                                  onClick={async () => {
                                    await api.deleteLocalRollback(rb.version);
                                    await loadUpdaterMeta();
                                  }}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}

                <div className="release-list">
                  {allReleases.length === 0 ? (
                    <div className="faq-card">
                      <strong>{tr("Még nincs lekérdezett kiadási lista", "No release history loaded yet")}</strong>
                      <p>
                        {tr(
                          "Kattints az „Ellenőrzés most” gombra a kiadási előzmények betöltéséhez.",
                          "Click 'Check now' to load release history."
                        )}
                      </p>
                    </div>
                  ) : (
                    allReleases.map((r) => {
                      const isExpanded = expandedReleases[r.tag] ?? false;
                      const dateLabel = formatReleaseDate(r.published_at, bcp47);
                      const fallback = guessOsAssetFallback(
                        updateStatus?.repo || "superskiller/skillpass-space",
                        r.tag,
                        updateStatus?.target || ""
                      );
                      const downloadUrl = r.recommended_download_url || fallback.url;
                      const assetName = r.recommended_asset_name || fallback.name;

                      return (
                        <div
                          key={r.tag}
                          className={`release-card ${r.is_current ? "current" : ""} ${r.is_newer ? "newer" : ""}`}
                        >
                          <div className="release-head">
                            <div className="release-title-group">
                              <strong>{r.name || r.tag}</strong>
                              <code>{r.tag}</code>
                              {dateLabel && (
                                <span className="release-date">
                                  <Calendar size={11} /> {dateLabel}
                                </span>
                              )}
                              {r.is_current && <span className="pill-badge ok">{tr("Jelenlegi", "Current")}</span>}
                              {r.is_newer && <span className="pill-badge warn">{tr("Új kiadás", "New release")}</span>}
                              {r.is_older && <span className="pill-badge muted">{tr("Korábbi verzió", "Previous")}</span>}
                            </div>

                            <div className="release-actions">
                              {!mobileStoreBuild && r.is_newer && (
                                <button
                                  type="button"
                                  className="btn-xs primary"
                                  disabled={installingTag !== null}
                                  onClick={() => void handleInstallRelease(r.tag, downloadUrl, assetName)}
                                  title={assetName}
                                >
                                  <Download size={12} />
                                  <span>{tr("Telepítés", "Install")}</span>
                                </button>
                              )}
                              {!mobileStoreBuild && r.is_older && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  disabled={installingTag !== null}
                                  onClick={() => void handleInstallRelease(r.tag, downloadUrl, assetName)}
                                  title={assetName}
                                >
                                  <RotateCcw size={12} />
                                  <span>{tr("Visszaállás", "Rollback")}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => openExternalBrowserUrl(r.html_url)}
                                title="GitHub"
                              >
                                <ExternalLink size={11} />
                                <span>{tr("Kiadási oldal", "Release page")}</span>
                              </button>
                              {r.body && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={() =>
                                    setExpandedReleases((prev) => ({
                                      ...prev,
                                      [r.tag]: !isExpanded,
                                    }))
                                  }
                                  title={tr("Részletek mutatása / elrejtése", "Show / hide notes")}
                                >
                                  {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                </button>
                              )}
                            </div>
                          </div>

                          {isExpanded && r.body && (
                            <div className="release-notes-wrap">{renderReleaseBody(r.body)}</div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </AdvancedDisclosure>
          </div>
          );
        })()}

        {!wizardOpen && tab === "support" && (
          <div className="settings-body">
            <div className="faq-first-box">
              <div>
                <strong>{t("settings.support.faq_first")}</strong>
              </div>
              <button className="btn-sm primary" onClick={onOpenHelpFaq}>
                <HelpCircle size={13} /> {t("settings.support.open_faq")}
              </button>
            </div>

            <SettingsPrivacySecurityCard authAuthenticated={authAuthenticated} />
            {privacyLegalCard}

            <div className="ws-card">
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong>
                  {authAuthenticated
                    ? trf("Bejelentkezve: {0}", "Signed in as {0}", [authUserLabel || "SkillPass.ID"])
                    : tr("Nincs aktív SkillPass.ID munkamenet", "Not signed in to SkillPass.ID")}
                </strong>
                <div className="dict-ref" style={{ marginTop: 3 }}>
                  {authAuthenticated
                    ? tr("Privát hibajegyet közvetlenül a SkillPass.ID fiókodban nyithatsz (a diagnosztikát automatikusan a vágólapra másoljuk).", "Open a support ticket directly inside your SkillPass.ID account (diagnostics are copied to clipboard automatically).")
                    : tr("Belépés nélkül nyilvános visszajelzést és hibabejelentést a GitHubon tudsz küldeni, vagy beléphetsz a SkillPass.ID fiókodba.", "Without signing in, send public feedback on GitHub Issues or sign in to open a SkillPass.ID ticket.")}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flexShrink: 0 }}>
                {authAuthenticated ? (
                  <button className="btn-sm primary" onClick={openSkillPassTicket}>
                    <LifeBuoy size={13} />{" "}
                    {tr("Hibajegy nyitása (SkillPass.ID)", "Open Ticket (SkillPass.ID)")}
                  </button>
                ) : (
                  <>
                    <button
                      className="btn-sm primary"
                      onClick={() => openExternalBrowserUrl(issueHref)}
                    >
                      <MessageSquarePlus size={13} />{" "}
                      {tr("Visszajelzés GitHubon", "Feedback on GitHub")}
                    </button>
                    <button
                      className="btn-sm"
                      onClick={() => {
                        onClose();
                        onOpenSkillPassAuth();
                      }}
                    >
                      <LogIn size={13} />{" "}
                      {tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}
                    </button>
                  </>
                )}
              </div>
            </div>

            {ticketCopied && (
              <div className="dict-status">
                {tr("Diagnosztikai adatok a vágólapra másolva — illeszd be a hibajegybe (⌘/Ctrl+V).", "Diagnostics copied to clipboard — paste into the ticket form.")}
              </div>
            )}

            <div className="diag-summary-grid">
              <div className="diag-chip-card">
                <span className="diag-chip-label">{tr("Verzió & Eszköz", "Version & Device")}</span>
                <strong>
                  v{diag?.version || updateStatus?.current_version || APP_VERSION_FALLBACK} ·{" "}
                  {diagClient.androidDevice
                    ? `${diagClient.androidDevice.manufacturer || ""} ${diagClient.androidDevice.model || ""}`.trim()
                    : `${diag?.os || diagClient.platform || "?"}`}
                </strong>
              </div>
              <div className="diag-chip-card">
                <span className="diag-chip-label">{tr("Daemon & Kapcsolat", "Daemon & Link")}</span>
                <strong style={{ color: diagError ? "#f87171" : "#22c55e" }}>
                  {diagError
                    ? tr("Kapcsolati hiba", "Link error")
                    : `OK (${diagClient.transport === "tauri-ipc" ? "Tauri IPC" : "HTTP"})`}
                </strong>
              </div>
              <div className="diag-chip-card">
                <span className="diag-chip-label">{tr("Tárhely-jogosultság", "Storage Permission")}</span>
                <strong>
                  {diagClient.androidDevice ? (
                    diagClient.androidDevice.all_files_access ? (
                      <span style={{ color: "#22c55e" }}>
                        {tr("Engedélyezve", "Granted")} ({diag?.storage?.volumes_count ?? 0}{" "}
                        {tr("kötet", "vol")})
                      </span>
                    ) : (
                      <span style={{ color: "#f59e0b" }}>
                        {tr("Hiányzik (Összes fájl)", "Missing (All Files)")}
                      </span>
                    )
                  ) : diag?.storage ? (
                    <span style={{ color: diag.storage.home_readable ? "#22c55e" : "#f87171" }}>
                      {diag.storage.home_readable
                        ? `${tr("Olvasható", "Readable")} (${diag.storage.volumes_count})`
                        : tr("Nem olvasható", "Unreadable")}
                    </span>
                  ) : (
                    "—"
                  )}
                </strong>
              </div>
              <div className="diag-chip-card">
                <span className="diag-chip-label">SkillPass.ID / P2P Sync</span>
                <strong>
                  {diag?.auth?.authenticated || authAuthenticated
                    ? tr("Belépve", "Signed in")
                    : tr("Nincs belépve", "Signed out")}{" "}
                  ·{" "}
                  {diag?.sync
                    ? `${diag.sync.running ? "Sync OK" : "Paused"} (${diag.sync.peers_online}/${diag.sync.peers_total})`
                    : "Sync —"}
                </strong>
              </div>
            </div>

            {diagClient.androidDevice && !diagClient.androidDevice.all_files_access && (
              <div className="ws-card">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong>{tr("Android fájlhozzáférés hiányzik", "Android All-Files Permission Missing")}</strong>
                  <div className="dict-ref">
                    {tr("Nyisd meg a rendszerbeállítást és engedélyezd a „Minden fájl kezelése” jogosultságot, majd frissítsd a diagnosztikát.", "Open Android Settings to allow 'All files access', then refresh diagnostics.")}
                  </div>
                </div>
                <button
                  className="btn-sm primary"
                  onClick={() => requestAndroidStoragePermission()}
                >
                  <ShieldCheck size={13} /> {tr("Jogosultság megnyitása", "Grant Access")}
                </button>
              </div>
            )}

            <div className="sp-surface-card" style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Laptop size={16} color="#2563eb" />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      {tr(
                        "Vállalati OS Kompatibilitás & Régi Gépek (Win 7 / régi Mac)",
                        "Enterprise OS Compatibility & Legacy Hosts (Win 7 / Legacy Mac)"
                      )}
                    </div>
                    <div className="muted-sm">
                      {compatInfo
                        ? `${compatInfo.host_os} ${compatInfo.os_version} (${compatInfo.host_arch}) · ${compatInfo.tier_label}`
                        : tr("Rendszer-kompatibilitás ellenőrzése…", "Checking host compatibility…")}
                    </div>
                  </div>
                </div>
                {compatInfo && (
                  <span className={`pill-badge ${compatInfo.webview_ok ? "ok" : ""}`}>
                    {compatInfo.webview_ok ? tr("WebView OK", "WebView OK") : tr("WebView szükséges", "WebView Needed")}
                  </span>
                )}
              </div>

              {compatInfo && compatInfo.warnings.length > 0 && (
                <div className="muted-sm" style={{ color: "#d97706" }}>
                  {compatInfo.warnings.join(" ")}
                </div>
              )}

              {/* Opt-in LAN Web-Bridge Thin Client Control */}
              <div
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: "10px 12px",
                  background: "var(--bg)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <Wifi size={15} color={lanBridge?.running ? "#16a34a" : "#64748b"} />
                    <div>
                      <strong style={{ fontSize: 12.5 }}>
                        {tr(
                          "LAN Web-Híd (Thin-Client régi Win 7 / macOS < 11 gépeknek)",
                          "LAN Web-Bridge (Thin Client for Win 7 / macOS < 11)"
                        )}
                      </strong>
                      <div className="muted-sm">
                        {tr(
                          "Alapértelmezetten KI. Ha bekapcsolod, régi böngészőből 6 jegyű PIN kóddal elérhető a TalkPass, BrowsePass és NotesPass.",
                          "OFF by default. When enabled, legacy PCs can connect over LAN browser via a 6-digit PIN."
                        )}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`btn-sm${lanBridge?.enabled ? " primary" : ""}`}
                    disabled={lanBridgeBusy}
                    onClick={async () => {
                      setLanBridgeBusy(true);
                      setLanBridgeErr(null);
                      try {
                        const upd = await api.updateLanBridge({
                          enabled: !lanBridge?.enabled,
                        });
                        setLanBridge(upd);
                      } catch (ex) {
                        setLanBridgeErr(ex instanceof Error ? ex.message : String(ex));
                      } finally {
                        setLanBridgeBusy(false);
                      }
                    }}
                  >
                    {lanBridge?.enabled ? tr("Aktív (Kikapcsolás)", "Active (Disable)") : tr("Bekapcsolás LAN-on", "Enable on LAN")}
                  </button>
                </div>

                {lanBridgeErr && (
                  <div style={{ color: "#dc2626", fontSize: 12 }}>{lanBridgeErr}</div>
                )}

                {lanBridge?.enabled && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    {lanBridge.urls.map((u) => (
                      <button
                        key={u}
                        type="button"
                        className="btn-xs"
                        onClick={() => navigator.clipboard?.writeText(u)}
                        title={tr("LAN URL másolása", "Copy LAN URL")}
                      >
                        <Copy size={11} /> <code>{u}</code>
                      </button>
                    ))}
                    <span className="pill-badge">
                      <KeyRound size={11} /> {"PIN:"} <strong>{lanBridge.pin}</strong>
                    </span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => navigator.clipboard?.writeText(lanBridge.pin)}
                    >
                      <Copy size={11} /> {tr("PIN másolása", "Copy PIN")}
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      disabled={lanBridgeBusy}
                      onClick={async () => {
                        setLanBridgeBusy(true);
                        try {
                          const upd = await api.updateLanBridge({ rotate_pin: true });
                          setLanBridge(upd);
                        } finally {
                          setLanBridgeBusy(false);
                        }
                      }}
                    >
                      <RefreshCw size={11} /> {tr("Új PIN", "New PIN")}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => setShowCompatMatrix((v) => !v)}
                >
                  {showCompatMatrix
                    ? tr("Kompatibilitási mátrix elrejtése", "Hide Compatibility Matrix")
                    : tr("Teljes vállalati OS kompatibilitási mátrix megnyitása", "Show Full Enterprise OS Compatibility Matrix")}
                </button>
              </div>

              {showCompatMatrix && compatInfo && (
                <div style={{ overflowX: "auto", width: "100%" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead>
                      <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                        <th style={{ padding: "6px 8px" }}>{tr("Platform", "Platform")}</th>
                        <th style={{ padding: "6px 8px" }}>{tr("Verziók", "Versions")}</th>
                        <th style={{ padding: "6px 8px" }}>{tr("Szint", "Tier")}</th>
                        <th style={{ padding: "6px 8px" }}>{tr("Csomag", "Package")}</th>
                        <th style={{ padding: "6px 8px" }}>{tr("Megjegyzés", "Notes")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {compatInfo.matrix.map((row) => (
                        <tr key={row.platform} style={{ borderBottom: "1px solid var(--border)" }}>
                          <td style={{ padding: "6px 8px", fontWeight: 600 }}>{row.platform}</td>
                          <td style={{ padding: "6px 8px" }}>{row.versions}</td>
                          <td style={{ padding: "6px 8px" }}>{row.support_label}</td>
                          <td style={{ padding: "6px 8px" }}>{row.delivery}</td>
                          <td style={{ padding: "6px 8px" }}>{row.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <p className="modal-sub">{t("settings.support.desc")}</p>
            <textarea className="diag-textarea" readOnly value={diagText} />

            <div className="sp-surface-card" style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>
                  {tr("Utolsó összeomlás napló (Android / Desktop Crash Log)", "Last Crash Log (Android / Desktop)")}
                </strong>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={!crashLogText}
                    onClick={() => crashLogText && navigator.clipboard?.writeText(crashLogText)}
                  >
                    {tr("Napló másolása", "Copy Crash Log")}
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={!crashLogText}
                    onClick={async () => {
                      clearAndroidCrashLog();
                      await api.clearDiagnosticsCrashLog().catch(() => {});
                      setCrashLogText("");
                    }}
                  >
                    {tr("Törlés", "Clear")}
                  </button>
                </div>
              </div>
              <textarea
                className="diag-textarea"
                style={{ minHeight: 88, marginTop: 6 }}
                readOnly
                value={
                  crashLogText ||
                  tr(
                    "Nincs rögzített összeomlás ezen az eszközön.",
                    "No crash log recorded on this device."
                  )
                }
              />
            </div>
            <div className="modal-actions" style={{ flexWrap: "wrap" }}>
              <button
                className="btn-sm"
                disabled={diagLoading}
                onClick={() => void loadDiagnostics()}
              >
                <RefreshCw size={12} className={diagLoading ? "spin" : ""} />{" "}
                {tr("Frissítés", "Refresh")}
              </button>
              <button
                className="btn-sm"
                onClick={() => navigator.clipboard?.writeText(diagText)}
              >
                {t("settings.support.copy")}
              </button>
              <button className="btn-sm" onClick={exportDiagTxt}>
                <Download size={12} /> {tr("Mentés .txt", "Save .txt")}
              </button>
              <a className="btn-sm" href={issueHref} target="_blank" rel="noreferrer">
                {t("settings.support.issue")}
              </a>
              <a className="btn-sm" href={mailtoHref}>
                {t("settings.support.email")}
              </a>
            </div>
          </div>
        )}
          </div>
        </div>
      </div>
    </div>
  );
};
