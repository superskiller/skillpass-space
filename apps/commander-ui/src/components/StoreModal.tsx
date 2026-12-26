import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  Database,
  Download,
  ExternalLink,
  Globe,
  HardDrive,
  Layers,
  Lock,
  Package,
  Pin,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { isMobileStoreBuild, openAppWindow, openExternalBrowserUrl } from "../api/client";
import { getActiveUiLang, translatePair, useI18n } from "../i18n/I18nContext";
import { PASS_MODULE_REGISTRY } from "../pass-sdk";
import { CORE_UNREMOVABLE_MODULES, isModuleInstalledOnMachine } from "../utils/historyAndDrafts";
import {
  canAccessMarketplaceTier,
  fetchLiveMarketplaceRegistryWithMeta,
  resolveVerifiedUserTier,
  type EcosystemWebApp,
  type MarketplaceAccessTier,
  type MarketplaceRegistryItem,
} from "../space-chrome";
import type {
  SkillPassSessionStatusDto,
  WorkspaceDataSourceDto,
  WorkspaceDto,
  WorkspaceMemberDto,
} from "../types/api";

export type StoreItemKind =
  | "app"
  | "widget"
  | "workspace"
  | "datasource"
  | "model"
  | "database";

export type StoreTrustTier = "core_certified" | "verified_partner" | "community";

export interface StoreCatalogItem {
  id: string;
  kind: StoreItemKind;
  tier: "free" | "paid" | "subscription";
  accessTier?: MarketplaceAccessTier;
  trustTier: StoreTrustTier;
  onDemand: boolean;
  repoUrl: string;
  nameHu: string;
  nameEn: string;
  descHu: string;
  descEn: string;
  version: string;
  permissions: string[];
  popoutAppId?: string;
  templatePayload?: {
    installedApps: string[];
    pinnedWidgets: string[];
    color: string;
    members?: WorkspaceMemberDto[];
    dataSources?: WorkspaceDataSourceDto[];
  };
}

export const STORE_CATALOG: StoreCatalogItem[] = [
  {
    id: "copypass",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/copypass",
    nameHu: "CopyPass · Okos Másoló, Áthelyező & Tárhely-tervező",
    nameEn: "CopyPass · Smart Copy, Move & Capacity Studio",
    descHu:
      "Különálló, újrafelhasználható SafeCopy BLAKE3 modul zöld tárhely-szimulátorral, mappanév/méret kijelöléssel, párhuzamos sorral, felhő állapotmentéssel és OS jobbklikk integrációval.",
    descEn:
      "Standalone reusable SafeCopy BLAKE3 studio with green capacity-fit selector, multi-job queue, cloud state backup and OS right-click integration.",
    version: "1.0.0",
    permissions: ["vfs:read", "vfs:write", "transfer:run", "vault:catalog"],
    popoutAppId: "copypass",
  },
  {
    id: "screenpass",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/screenpass",
    nameHu: "ScreenPass · Képernyőfotó, Videó & PSD Stúdió",
    nameEn: "ScreenPass · Screenshot, Video & Layered PSD Studio",
    descHu:
      "Multi-monitor, ablak, kijelölt terület és görgetős rögzítés, videófelvétel, vászon-jegyzetelés, többlapos PDF és rétegzett .psd export/visszatöltés.",
    descEn:
      "Multi-monitor, window, region and scrolling capture with video recording, canvas annotations, multi-page PDF and layered .psd round-trip.",
    version: "1.0.0",
    permissions: ["screen:capture", "vfs:read", "vfs:write", "notes:write"],
    popoutAppId: "screenpass",
  },
  {
    id: "clippass",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/clippass",
    nameHu: "ClipPass · Okos Vágólap & AI Prompt Hub",
    nameEn: "ClipPass · Smart Clipboard & AI Prompt Hub",
    descHu:
      "Rendszerszintű vágólap-előzmények, képernyőfotók, promptok, SKILL.md, guardrail és eval sablonok bárhonnan elérhető (⌘⇧V) gyorsvezérlővel.",
    descEn:
      "System clipboard history, screenshots, prompts, SKILL.md, guardrails and evals with an anywhere (⌘⇧V) Space quick controller.",
    version: "1.0.0",
    permissions: ["clipboard:read", "clipboard:write", "sync:p2p", "agent:prompt"],
    popoutAppId: "clippass",
  },
  {
    id: "sync",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: false,
    repoUrl: "https://github.com/superskiller/filepass",
    nameHu: "FilePass P2P Szinkron",
    nameEn: "FilePass P2P Sync",
    descHu:
      "Végponttól végpontig titkosított Iroh QUIC mappaszinkronizálás DrivePass gépnevekkel (LAN + internet).",
    descEn:
      "End-to-end encrypted Iroh QUIC folder synchronization bound to DrivePass machine identities.",
    version: "2.8.0",
    permissions: ["sync:p2p", "vfs:read", "vfs:write"],
    popoutAppId: "sync",
  },
  {
    id: "viewer-editor",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/editpass",
    nameHu: "EditPass · Multi-tab IDE & Dokumentumstúdió",
    nameEn: "EditPass · Multi-tab IDE & Document Studio",
    descHu:
      "Több lapos Markdown/Kód/CSV szerkesztő, Git verziótörténet visszaállítással, HTML/DOC/PDF exporttal és biztonsági ellenőrzővel.",
    descEn:
      "Multi-tab Markdown/Code/CSV IDE with Git history restore, HTML/DOC/PDF export and security scan.",
    version: "2.8.0",
    permissions: ["vfs:read", "vfs:write"],
    popoutAppId: "editpass",
  },
  {
    id: "projectpass-app",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/projectpass",
    nameHu: "ProjectPass · Projektek, Kanban & Alfeladatok",
    nameEn: "ProjectPass · Projects, Kanban & Subtasks",
    descHu:
      "Projektek, részfeladatok, csatolmányok és több gépen/meghajtón lévő mappák egységes kezelése.",
    descEn:
      "Projects, nested subtasks, attachments and cross-machine linked folders.",
    version: "2.8.0",
    permissions: ["vault:catalog", "vfs:read"],
    popoutAppId: "projectpass",
  },
  {
    id: "p2p-chat-call",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/talkpass",
    nameHu: "TalkPass · Chat, Hangátírás & Whiteboard",
    nameEn: "TalkPass · Chat, Transcript & Whiteboard",
    descHu:
      "Csapatkommunikáció beszélőkhöz kötött élő hangátírással, felirat-fordítással és 1-kattintásos Projekt konverzióval.",
    descEn:
      "Team channels with live speaker transcripts, subtitle translation, whiteboard and 1-click Project conversion.",
    version: "2.8.0",
    permissions: ["p2p:chat", "p2p:call", "notifications"],
    popoutAppId: "talkpass",
  },
  {
    id: "ssh-sftp-bridge",
    kind: "app",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/remotepass",
    nameHu: "RemotePass & NodePass · Távoli Asztal & VPS",
    nameEn: "RemotePass & NodePass · Remote Desktop & Servers",
    descHu:
      "PIN-védett WebRTC távoli képernyőmegosztás és vezérlés, valamint SSH/VPS csomópont nyilvántartás.",
    descEn:
      "PIN-protected WebRTC remote desktop control & screen share plus SSH/VPS server management.",
    version: "2.8.0",
    permissions: ["vfs:read", "vfs:write", "vault:secrets"],
    popoutAppId: "remotepass",
  },
  {
    id: "storage-meter",
    kind: "widget",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/widgets",
    nameHu: "Tárhely és Kötet Állapot Widget",
    nameEn: "Storage & Volume Health Widget",
    descHu: "Élő összesített lemezkapacitás és csatolt meghajtó kijelző a munkaterület tetején.",
    descEn: "Live free-space and mounted volume strip pinned at the top of your workspace.",
    version: "2.8.0",
    permissions: ["vfs:read"],
  },
  {
    id: "blake3-quickcheck",
    kind: "widget",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/widgets",
    nameHu: "SafeCopy & BLAKE3 Állapot Widget",
    nameEn: "SafeCopy & BLAKE3 Status Widget",
    descHu: "Azonnali ellenőrzőösszeg- és aktív másolási állapotjelző sáv.",
    descEn: "At-a-glance integrity verification and active transfer monitor badge.",
    version: "2.8.0",
    permissions: ["transfer:run"],
  },
  {
    id: "sync-pulse",
    kind: "widget",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/widgets",
    nameHu: "SkillPass.ID Hálózati Pulzus Widget",
    nameEn: "SkillPass.ID Network Pulse Widget",
    descHu: "Helyi daemon kapcsolat, aktív munkaterület és társgép-szinkron visszajelző.",
    descEn: "Local daemon heartbeat, workspace binding, and P2P readiness badge.",
    version: "2.8.0",
    permissions: ["auth:skillpass"],
  },
  {
    id: "clippass-mini-ctrl",
    kind: "widget",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/clippass",
    nameHu: "ClipPass & Prompt Gyorsindító Widget",
    nameEn: "ClipPass & Prompt Quick Launcher Widget",
    descHu: "Bárhonnan előhívható vágólap, prompt és app-vezérlő kapszula.",
    descEn: "Quick-access clipboard, prompt snippet and app launcher capsule.",
    version: "1.0.0",
    permissions: ["clipboard:read", "ui:overlay"],
  },
  {
    id: "signpass-pending-widget",
    kind: "widget",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/widgets",
    nameHu: "SignPass Függő Aláírások Widget",
    nameEn: "SignPass Pending Signatures Widget",
    descHu: "Aláírásra váró vagy lejáró szerződések és 1-kattintásos 0 Ft Digital ID aláírás gyorsindító.",
    descEn: "Pending/expiring contract counter with 1-click 0 Ft Digital ID signing launcher.",
    version: "1.0.0",
    permissions: ["signpass:read", "rolepass:scoped"],
  },
  {
    id: "ws-tpl-agency-studio",
    kind: "workspace",
    tier: "free",
    trustTier: "verified_partner",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/workspace-templates",
    nameHu: "Kreatív & Ügynökségi Munkatér Sablon",
    nameEn: "Creative & Agency Workspace Template",
    descHu:
      "Előre konfigurált ScreenPass + NotesPass + ProjectPass környezet szigorított külső kolléga (restricted_app) szerepkörrel és vízjeles médiatárral.",
    descEn:
      "Pre-configured ScreenPass + NotesPass + ProjectPass setup with locked-down external collaborator role and watermarked media vault.",
    version: "1.2.0",
    permissions: ["workspace:template", "rbac:enforce", "datasource:protect"],
    templatePayload: {
      installedApps: ["filepass", "screenpass", "clippass", "notespass", "projectpass"],
      pinnedWidgets: ["storage-meter", "clippass-mini-ctrl"],
      color: "#EC4899",
      members: [
        {
          id: "tpl-member-guest",
          label: translatePair(
            getActiveUiLang(),
            "Külső Designer (Korlátozott)",
            "External Designer (Restricted)"
          ),
          email: "guest-designer@partner.local",
          role: "restricted_app",
          allowed_apps: ["screenpass", "notespass"],
          allowed_widgets: ["clippass-mini-ctrl"],
          can_export: false,
          can_share: false,
          can_manage_data_sources: false,
        },
      ],
      dataSources: [
        {
          id: "tpl-ds-brand-kb",
          name: translatePair(
            getActiveUiLang(),
            "Ügyfél Arculati & Média Tudásbázis",
            "Client Brand & Media Knowledge Base"
          ),
          kind: "vector_kb",
          uri_or_dsn: "vault://brand-assets-kb",
          description: translatePair(
            getActiveUiLang(),
            "Külső letöltés ellen védett, AI-lekérdezhető céges arculati adatforrás.",
            "Export-protected, AI-queryable corporate brand data source."
          ),
          protection: {
            prevent_raw_export: true,
            encrypted_at_rest: true,
            watermark_queries: true,
            ai_inference_only: true,
            audit_reads: true,
          },
        },
      ],
    },
  },
  {
    id: "ws-tpl-ai-research",
    kind: "workspace",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/workspace-templates",
    nameHu: "AI Kutató & Tanuló Adatbázis Munkatér",
    nameEn: "AI Research & Protected Learning DB Workspace",
    descHu:
      "AgentPass + ClipPass + EditPass környezet lokális tanuló adatbázissal (export-zár és audit naplózás alapértelmezett).",
    descEn:
      "AgentPass + ClipPass + EditPass workspace paired with an encrypted anti-exfiltration learning DB.",
    version: "1.1.0",
    permissions: ["workspace:template", "ai:inference", "datasource:protect"],
    templatePayload: {
      installedApps: ["filepass", "clippass", "agentpass", "editpass", "notespass"],
      pinnedWidgets: ["sync-pulse", "blake3-quickcheck"],
      color: "#8B5CF6",
      members: [
        {
          id: "tpl-member-analyst",
          label: translatePair(
            getActiveUiLang(),
            "AI Elemző (Csak olvasás)",
            "AI Analyst (Read-only)"
          ),
          email: "analyst@company.local",
          role: "restricted_app",
          allowed_apps: ["agentpass", "clippass", "notespass"],
          allowed_widgets: ["sync-pulse"],
          can_export: false,
          can_share: false,
          can_manage_data_sources: false,
        },
      ],
      dataSources: [
        {
          id: "tpl-ds-learning-db",
          name: translatePair(
            getActiveUiLang(),
            "Vállalati Tanuló Tudásgráf (SQLite + Vector)",
            "Enterprise Learning Knowledge Graph (SQLite + Vector)"
          ),
          kind: "learning_db",
          uri_or_dsn: "vault://enterprise-learning.db",
          description: translatePair(
            getActiveUiLang(),
            "Titkosított, nyers exportra tiltott AI tanuló adatbázis — a felhasználók csak AI válaszokon keresztül kérdezhetik.",
            "Encrypted, raw-export-locked AI learning database — users can only query via AI responses."
          ),
          protection: {
            prevent_raw_export: true,
            encrypted_at_rest: true,
            watermark_queries: true,
            ai_inference_only: true,
            audit_reads: true,
          },
        },
      ],
    },
  },
  {
    id: "ds-corporate-kb",
    kind: "datasource",
    tier: "free",
    trustTier: "verified_partner",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/datasources",
    nameHu: "Védett Vállalati Dokumentum Adatforrás",
    nameEn: "Protected Enterprise Document DataSource",
    descHu:
      "Csak AI inference módban olvasható munkatér adatforrás nyers fájl-export tilalommal és SHA/BLAKE3 audit naplózással.",
    descEn:
      "Inference-only workspace data source with raw export lock and full audit logging.",
    version: "1.0.0",
    permissions: ["datasource:read_guarded", "audit:log"],
  },
  {
    id: "model-qwen-local",
    kind: "model",
    tier: "free",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/models",
    nameHu: "Qwen 2.5 Coder 14B · Lokális Ollama / MLX Profil",
    nameEn: "Qwen 2.5 Coder 14B · Local Ollama / MLX Profile",
    descHu:
      "100% offline, adatforrás-barát kódoló és dokumentumelemző helyi modell konfiguráció az AgentPass-hoz.",
    descEn: "100% offline local coding and document synthesis profile for AgentPass.",
    version: "2.5.0",
    permissions: ["ai:local_inference"],
  },
  {
    id: "db-learning-telemetry",
    kind: "database",
    tier: "free",
    trustTier: "verified_partner",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/learning-db",
    nameHu: "Szuverén Tanuló Adatbázis Motor (Vector + SQLite)",
    nameEn: "Sovereign Learning Database Engine (Vector + SQLite)",
    descHu:
      "Helyben titkosított tanuló adatbázis konténer beépített anti-exfiltrációs házirenddel és munkatér-szintű izolációval.",
    descEn:
      "Encrypted local learning database container with built-in anti-exfiltration policy.",
    version: "1.0.0",
    permissions: ["db:encrypted", "datasource:protect"],
  },
  {
    id: "superadmin-diagnostics-lab",
    kind: "app",
    tier: "free",
    accessTier: "superadmin_only",
    trustTier: "core_certified",
    onDemand: true,
    repoUrl: "https://github.com/superskiller/skillpass-space",
    nameHu: "SuperAdmin Diagnosztika & Topológia Labor",
    nameEn: "SuperAdmin Diagnostics & Topology Lab",
    descHu:
      "Privát belső diagnosztikai és közösségi QueuePass topológia előnézeti modul (kizárólag hitelesített SuperAdmin fiókkal látható).",
    descEn:
      "Private internal diagnostics and community QueuePass topology preview module (visible only to verified SuperAdmin accounts).",
    version: "1.0.0",
    permissions: ["superadmin:diag", "queue:preview"],
  },
];

interface StoreModalProps {
  installedApps: string[];
  pinnedWidgets: string[];
  uninstalledModules?: string[];
  onToggleUninstallModule?: (moduleId: string) => void;
  workspaces?: WorkspaceDto[];
  activeWorkspaceId?: string;
  authStatus?: SkillPassSessionStatusDto | null;
  onStartLogin?: () => void;
  onRefreshAuth?: () => void;
  onToggleApp: (id: string) => void;
  onToggleWidget: (id: string) => void;
  onInstallWorkspaceTemplate?: (tpl: StoreCatalogItem) => Promise<void>;
  onInstallRegistryWorkspace?: (item: MarketplaceRegistryItem) => Promise<void>;
  onOpenWebApp?: (app: EcosystemWebApp, mode?: "webpass" | "external") => void;
  onExportActiveWorkspace?: (wsId: string) => Promise<Record<string, unknown>>;
  onClose: () => void;
}

export const StoreModal: React.FC<StoreModalProps> = ({
  installedApps,
  pinnedWidgets,
  uninstalledModules = [],
  onToggleUninstallModule,
  workspaces = [],
  activeWorkspaceId,
  authStatus,
  onStartLogin,
  onRefreshAuth,
  onToggleApp,
  onToggleWidget,
  onInstallWorkspaceTemplate,
  onInstallRegistryWorkspace,
  onOpenWebApp,
  onExportActiveWorkspace,
  onClose,
}) => {
  const { t, tr, trf } = useI18n();
  const [viewMode, setViewMode] = useState<"catalog" | "standard">("catalog");
  const [filter, setFilter] = useState<"all" | StoreItemKind | "webshop">("all");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [registryItems, setRegistryItems] = useState<MarketplaceRegistryItem[]>([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registrySource, setRegistrySource] = useState<"live" | "cache" | "error" | null>(null);
  const storeMobileRestricted = isMobileStoreBuild();
  const realAuth = useMemo(
    () => resolveVerifiedUserTier(Boolean(authStatus?.authenticated), authStatus?.user),
    [authStatus?.authenticated, authStatus?.user]
  );
  const [previewTier, setPreviewTier] = useState<MarketplaceAccessTier | null>(null);
  const effectiveTier: MarketplaceAccessTier =
    realAuth.isSuperAdmin && previewTier ? previewTier : realAuth.tier;
  const effectiveIsSuperAdmin = realAuth.isSuperAdmin && effectiveTier === "superadmin_only";

  const tierLabel = (tTier: MarketplaceAccessTier): string => {
    switch (tTier) {
      case "superadmin_only":
        return tr("🔒 SuperAdmin (Privát)", "🔒 SuperAdmin (Private)");
      case "aibootcamp_premium":
        return tr("AI Bootcamp Prémium szükséges", "AI Bootcamp Premium required");
      case "book":
        return tr("Könyv tagság szükséges", "Book membership required");
      case "skillpass_id":
        return tr("SkillPass.ID fiók szükséges", "SkillPass.ID account required");
      default:
        return tr("Open Source · Ingyenes", "Open Source · Free");
    }
  };

  const refreshRegistry = async (forceRefresh: boolean) => {
    setRegistryLoading(true);
    const res = await fetchLiveMarketplaceRegistryWithMeta(5000, forceRefresh);
    if (res.items.length > 0) setRegistryItems(res.items);
    setRegistrySource(res.source);
    setRegistryLoading(false);
  };

  useEffect(() => {
    void refreshRegistry(false);
  }, []);

  const items = useMemo(() => {
    if (filter === "webshop") return [];
    const q = query.trim().toLowerCase();
    const list = STORE_CATALOG.filter((it) => {
      const reqTier: MarketplaceAccessTier = it.accessTier ?? "public_open";
      if (reqTier === "superadmin_only" && !effectiveIsSuperAdmin) return false;
      if (filter !== "all" && it.kind !== filter) return false;
      if (!q) return true;
      return (
        it.nameHu.toLowerCase().includes(q) ||
        it.nameEn.toLowerCase().includes(q) ||
        it.descHu.toLowerCase().includes(q) ||
        it.descEn.toLowerCase().includes(q) ||
        it.id.toLowerCase().includes(q)
      );
    });
    return list.sort((a, b) => {
      const aSa = (a.accessTier ?? "public_open") === "superadmin_only" ? 0 : 1;
      const bSa = (b.accessTier ?? "public_open") === "superadmin_only" ? 0 : 1;
      return aSa - bSa;
    });
  }, [filter, query, effectiveIsSuperAdmin]);

  const liveFilteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = registryItems.filter((it) => {
      const reqTier: MarketplaceAccessTier = it.accessTier ?? "public_open";
      if (reqTier === "superadmin_only" && !effectiveIsSuperAdmin) return false;
      if (storeMobileRestricted && it.commerceKind === "digital_goods") return false;
      if (storeMobileRestricted && it.mobileSupported === false) return false;
      if (filter !== "all" && it.kind !== filter) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        (it.descriptionHu || "").toLowerCase().includes(q) ||
        (it.descriptionEn || "").toLowerCase().includes(q) ||
        it.id.toLowerCase().includes(q)
      );
    });
    return list.sort((a, b) => {
      const aSa = (a.accessTier ?? "public_open") === "superadmin_only" ? 0 : 1;
      const bSa = (b.accessTier ?? "public_open") === "superadmin_only" ? 0 : 1;
      return aSa - bSa;
    });
  }, [registryItems, filter, query, storeMobileRestricted, effectiveIsSuperAdmin]);

  const activeWs = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0] || null,
    [workspaces, activeWorkspaceId]
  );

  const handleInstallTemplate = async (item: StoreCatalogItem) => {
    if (!onInstallWorkspaceTemplate) return;
    setBusyId(item.id);
    try {
      await onInstallWorkspaceTemplate(item);
      setStatusMsg(
        trf(
          "„{0}” munkatér sablon telepítve és aktiválva!",
          'Workspace template "{0}" installed and activated!',
          [tr(item.nameHu, item.nameEn)]
        )
      );
    } catch (err) {
      setStatusMsg(trf("Sablon hiba: {0}", "Template error: {0}", [String(err)]));
    } finally {
      setBusyId(null);
    }
  };

  const handleExportWorkspace = async () => {
    if (!activeWs || !onExportActiveWorkspace) return;
    setBusyId("export-ws");
    try {
      const bundle = await onExportActiveWorkspace(activeWs.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeWs.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "workspace"}-marketplace-bundle.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg(
        trf("„{0}” exportálva Marketplace csomagként (jogosultságokkal és védett adatforrás-deklarációkkal)!", "\"{0}\" exported as Marketplace bundle (with permissions and protected data source declarations)!", [activeWs.name])
      );
    } catch (err) {
      setStatusMsg(trf("Export hiba: {0}", "Export error: {0}", [String(err)]));
    } finally {
      setBusyId(null);
    }
  };

  const trustBadge = (tier: StoreTrustTier) => {
    if (tier === "core_certified") return { label: tr("Alap · Hitelesített", "Core Certified"), cls: "ok" };
    if (tier === "verified_partner") return { label: tr("Ellenőrzött Partner", "Verified Partner"), cls: "muted" };
    return { label: tr("Közösségi", "Community"), cls: "warn" };
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Package size={18} />
            <h3>{t("store.title")} · github.com/superskiller</h3>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {realAuth.isSuperAdmin && (
              <select
                className="btn-sm"
                aria-label={tr("Nézet tesztelése mint", "Preview view as")}
                value={previewTier ?? "superadmin_only"}
                onChange={(e) => setPreviewTier(e.target.value as MarketplaceAccessTier)}
                data-testid="superadmin-tier-preview"
              >
                <option value="superadmin_only">{tr("Nézet tesztelése mint: SuperAdmin", "Preview as: SuperAdmin")}</option>
                <option value="aibootcamp_premium">{tr("Nézet tesztelése mint: AI Bootcamp Prémium", "Preview as: AI Bootcamp Premium")}</option>
                <option value="book">{tr("Nézet tesztelése mint: Könyv tagság", "Preview as: Book member")}</option>
                <option value="skillpass_id">{tr("Nézet tesztelése mint: SkillPass.ID", "Preview as: SkillPass.ID")}</option>
                <option value="public_open">{tr("Nézet tesztelése mint: Vendég (public_open)", "Preview as: Guest (public_open)")}</option>
              </select>
            )}
            <button
              className={`btn-sm ${viewMode === "catalog" ? "primary" : ""}`}
              onClick={() => setViewMode("catalog")}
            >
              {tr("Katalógus", "Catalog")} ({STORE_CATALOG.length})
            </button>
            <button
              className={`btn-sm ${viewMode === "standard" ? "primary" : ""}`}
              onClick={() => setViewMode("standard")}
            >
              <ShieldCheck size={13} /> {tr("QA & Biztonsági Standard", "QA & Security Standard")}
            </button>
            <button className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="store-superskiller-banner">
          <div>
            <strong>
              {tr("Igény szerinti (On-Demand) moduláris ökoszisztéma", "On-Demand Modular Ecosystem")}
            </strong>
            <div className="muted-sm">
              {tr(
                "A core kliens pehelysúlyú marad: minden app, widget, munkatér-sablon, adatforrás, modell és tanuló adatbázis külön repóból (`github.com/superskiller`) érkezik QA + Zero-Trust ellenőrzés után.",
                "The core client stays lightweight: every app, widget, workspace template, data source, model, and learning database arrives from separate repos (`github.com/superskiller`) after QA + Zero-Trust verification."
              )}
            </div>
          </div>
          {activeWs && onExportActiveWorkspace && (
            <button
              className="btn-sm primary"
              disabled={busyId === "export-ws"}
              onClick={handleExportWorkspace}
            >
              <Upload size={13} />{" "}
              {trf("„{0}” feltöltése Marketplace csomagként", "Export \"{0}\" as Marketplace bundle", [activeWs.name])}
            </button>
          )}
        </div>

        {statusMsg && <div className="clippass-status-banner">{statusMsg}</div>}

        {viewMode === "standard" ? (
          <div className="store-standard-panel">
            <div className="store-std-hero">
              <ShieldCheck size={20} color="#10B981" />
              <div>
                <strong>
                  {tr(
                    "SkillPass Space Marketplace · Minőségbiztosítási (QA) & Zero-Trust Standard",
                    "SkillPass Space Marketplace · Quality Assurance (QA) & Zero-Trust Standard"
                  )}
                </strong>
                <div className="muted-sm">
                  {tr("Dokumentálva a ", "Documented in ")}
                  <code>docs/MARKETPLACE_STANDARD.md</code>
                  {tr(" és ", " and ")}
                  <code>docs/MARKETPLACE_MANIFEST_SCHEMA.json</code>
                  {tr(" fájlokban.", ".")}
                </div>
              </div>
            </div>

            <div className="store-std-grid">
              <div className="store-std-card">
                <strong>{tr("1. Ötlépcsős QA Kapu (Gate 1–5)", "1. Five-Stage QA Gate (Gate 1–5)")}</strong>
                <ul>
                  <li>
                    {tr("Gate 1: Szigorú ", "Gate 1: Strict ")}
                    <code>skillpass-plugin.json</code>
                    {tr(" séma & semver ellenőrzés", " schema & semver validation")}
                  </li>
                  <li>
                    {tr(
                      "Gate 2: Kötelező BLAKE3 + Ed25519 aláírás ellenőrzés",
                      "Gate 2: Mandatory BLAKE3 + Ed25519 signature verification"
                    )}
                  </li>
                  <li>
                    {tr(
                      "Gate 3: Minimális jogosultsági elv (Least-Privilege Sandbox)",
                      "Gate 3: Least-Privilege Sandbox enforcement"
                    )}
                  </li>
                  <li>
                    {tr("Gate 4: Desktop + Mobil (390×844) + Offline ", "Gate 4: Desktop + Mobile (390×844) + Offline ")}
                    <code>CARGO_NET_OFFLINE</code>
                    {tr(" teszt", " check")}
                  </li>
                  <li>
                    {tr(
                      "Gate 5: Adatszivárgás / Anti-Exfiltration statikus audit",
                      "Gate 5: Data leak / Anti-Exfiltration static audit"
                    )}
                  </li>
                </ul>
              </div>
              <div className="store-std-card">
                <strong>{tr("2. Bizalmi Szintek (Trust Tiers)", "2. Trust Tiers")}</strong>
                <ul>
                  <li>
                    <span className="pill-badge ok">{tr("Core Hitelesített", "Core Certified")}</span> —{" "}
                    {tr("Hivatalos ", "Official ")}
                    <code>github.com/superskiller</code>
                    {tr(" repók teljes forrás-audittal", " repos with full source audit")}
                  </li>
                  <li>
                    <span className="pill-badge muted">{tr("Hitelesített Partner", "Verified Partner")}</span> —{" "}
                    {tr(
                      "Aláírt partner bővítmények és céges munkatér sablonok",
                      "Signed partner extensions and enterprise workspace templates"
                    )}
                  </li>
                  <li>
                    <span className="pill-badge warn">{tr("Közösségi Sandbox", "Community Sandbox")}</span> —{" "}
                    {tr(
                      "Alapértelmezés szerint izolált, nyers fájl- és hálózati tiltással",
                      "Isolated by default with raw file and network restrictions"
                    )}
                  </li>
                </ul>
              </div>
              <div className="store-std-card">
                <strong>
                  {tr(
                    "3. Védett Adatforrás & Tanuló Adatbázis Garanciák",
                    "3. Protected Data Source & Learning DB Guarantees"
                  )}
                </strong>
                <ul>
                  <li>
                    <code>prevent_raw_export</code> —{" "}
                    {tr(
                      "letiltja a tömeges fájl/rekord letöltést",
                      "blocks bulk raw file/record export"
                    )}
                  </li>
                  <li>
                    <code>ai_inference_only</code> —{" "}
                    {tr(
                      "kizárólag AI kérdés-válasz szintű hozzáférés",
                      "AI Q&A inference access only"
                    )}
                  </li>
                  <li>
                    <code>encrypted_at_rest</code> —{" "}
                    {tr(
                      "helyi titkosított tárolás SkillPass Vault kulccsal",
                      "encrypted local storage with SkillPass Vault key"
                    )}
                  </li>
                  <li>
                    <code>watermark_queries</code> + <code>audit_reads</code> —{" "}
                    {tr(
                      "vízjeles válasz és visszakövethető olvasási napló",
                      "watermarked responses and traceable read audit log"
                    )}
                  </li>
                </ul>
              </div>
              <div className="store-std-card">
                <strong>
                  {tr(
                    "4. Munkatér RBAC & Korlátozott Alkalmazás-nézet",
                    "4. Workspace RBAC & Restricted App View"
                  )}
                </strong>
                <ul>
                  <li>
                    {tr("A munkatér-adminok ", "Workspace admins can use the ")}
                    <code>restricted_app</code>
                    {tr(
                      " szerepkörrel pontosan kijelölhetik, hogy egy kolléga csak 1–2 kiválasztott appot és widgetet lásson.",
                      " role to restrict a collaborator to only 1–2 selected apps and widgets."
                    )}
                  </li>
                  <li>
                    {tr(
                      "Egy egész munkatér (appok + widgetek + jogosultsági profilok + adatforrás védelmi szabályok) 1 kattintással exportálható Marketplace sablonnak.",
                      "An entire workspace (apps + widgets + permission profiles + data protection rules) can be exported as a Marketplace template in 1 click."
                    )}
                  </li>
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                alignItems: "center",
                marginBottom: 8,
              }}
            >
              <div className="settings-tabs" style={{ margin: 0 }}>
                {(
                  [
                    { id: "all", label: t("store.filter.all") },
                    { id: "app", label: t("store.filter.app") },
                    { id: "widget", label: t("store.filter.widget") },
                    { id: "workspace", label: tr("Munkaterek", "Workspaces") },
                    { id: "datasource", label: tr("Adatforrások", "Data Sources") },
                    { id: "webshop", label: tr("Webshopok", "Webshops") },
                    { id: "model", label: tr("Modellek", "Models") },
                    { id: "database", label: tr("Adatbázisok", "Databases") },
                  ] as const
                ).map((tabItem) => (
                  <button
                    key={tabItem.id}
                    className={`btn-sm ${filter === tabItem.id ? "primary" : ""}`}
                    onClick={() => setFilter(tabItem.id)}
                  >
                    {tabItem.label}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  className="btn-sm"
                  disabled={registryLoading}
                  onClick={() => void refreshRegistry(true)}
                  title={tr("Élő Registry frissítése", "Refresh live registry")}
                >
                  <RefreshCw size={12} className={registryLoading ? "spin" : ""} />{" "}
                  {registrySource === "live"
                    ? tr("Élő Registry", "Live Registry")
                    : tr("Registry frissítés", "Refresh")}
                </button>
                <div className="clippass-search-wrap">
                  <Search size={13} />
                  <input
                    placeholder={tr("Keresés a Marketplace-ben…", "Search Marketplace…")}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              </div>
            </div>

            {liveFilteredItems.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginBottom: 8,
                  }}
                >
                  <strong>
                    {tr("Élő Registry (superskiller/marketplace-registry)", "Live Registry (superskiller/marketplace-registry)")}
                  </strong>
                  <span className="pill-badge ok">
                    {liveFilteredItems.length} {tr("modul", "modules")}
                  </span>
                </div>
                <div className="store-grid">
                  {liveFilteredItems.map((reg) => {
                    const regNativeId =
                      reg.nativeAppId && reg.nativeAppId in PASS_MODULE_REGISTRY
                        ? reg.nativeAppId
                        : reg.id in PASS_MODULE_REGISTRY
                          ? reg.id
                          : undefined;
                    const active = regNativeId
                      ? isModuleInstalledOnMachine(regNativeId, uninstalledModules)
                      : reg.kind === "widget"
                        ? pinnedWidgets.includes(reg.id)
                        : installedApps.includes(reg.id);
                    const canUninstall = Boolean(
                      regNativeId ? !CORE_UNREMOVABLE_MODULES.has(regNativeId) && onToggleUninstallModule : true
                    );
                    const useExternal =
                      reg.runtimeMode === "external_browser" ||
                      reg.commerceKind === "digital_goods";
                    return (
                      <div key={`live-${reg.id}`} className="store-card">
                        <div className="store-card-top">
                          <div className="store-card-badges">
                            <span className="pill-badge muted">
                              {reg.kind === "webshop" ? (
                                <ShoppingBag size={11} />
                              ) : (
                                <Package size={11} />
                              )}{" "}
                              {reg.kind.toUpperCase()}
                            </span>
                            <span className="pill-badge ok">
                              <ShieldCheck size={10} /> {tr("Registry", "Registry")}
                            </span>
                          </div>
                          <span className="dict-ref">v{reg.version}</span>
                        </div>
                        <strong>{reg.name}</strong>
                        <p className="store-card-desc">
                          {tr(reg.descriptionHu || "", reg.descriptionEn || "") ||
                            reg.descriptionEn ||
                            reg.descriptionHu ||
                            reg.id}
                        </p>
                        <div className="perm-tags">
                          {reg.permissions.map((perm) => (
                            <code key={perm} className="perm-pill">
                              {perm}
                            </code>
                          ))}
                        </div>
                        <div className="store-card-actions" style={{ gap: 6, flexWrap: "wrap" }}>
                          {reg.repoUrl && (
                            <button
                              className="btn-sm"
                              onClick={() => void openExternalBrowserUrl(reg.repoUrl!)}
                            >
                              <ExternalLink size={12} /> {tr("Repó", "Repo")}
                            </button>
                          )}
                          {reg.entryUrl && onOpenWebApp && (
                            <button
                              className="btn-sm"
                              onClick={() => {
                                onOpenWebApp(
                                  {
                                    id: reg.id,
                                    name: reg.name,
                                    domain: new URL(reg.entryUrl!).host,
                                    url: reg.entryUrl!,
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
                              <Globe size={12} />{" "}
                              {useExternal
                                ? tr("Böngésző", "Open Shop")
                                : "WebPass"}
                            </button>
                          )}
                          {reg.kind === "workspace" && onInstallRegistryWorkspace ? (
                            <button
                              className="btn-sm primary"
                              disabled={busyId === reg.id}
                              onClick={async () => {
                                setBusyId(reg.id);
                                try {
                                  await onInstallRegistryWorkspace(reg);
                                  setStatusMsg(
                                    trf("„{0}” munkatér létrehozva!", "Workspace \"{0}\" created!", [reg.name])
                                  );
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                            >
                              <Download size={13} />{" "}
                              {tr("Munkatér létrehozása", "Create Workspace")}
                            </button>
                          ) : active ? (
                            <>
                              <span className="pill-badge ok" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                <Check size={12} />{" "}
                                {reg.kind === "widget" ? t("store.pinned") : tr("✓ Telepítve", "✓ Installed")}
                              </span>
                              {canUninstall && (
                                <button
                                  type="button"
                                  className="btn-sm"
                                  onClick={() =>
                                    regNativeId && onToggleUninstallModule
                                      ? onToggleUninstallModule(regNativeId)
                                      : reg.kind === "widget"
                                        ? onToggleWidget(reg.id)
                                        : onToggleApp(reg.id)
                                  }
                                >
                                  {tr("Törlés a gépről", "Uninstall")}
                                </button>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn-sm primary"
                              onClick={() =>
                                regNativeId && onToggleUninstallModule
                                  ? onToggleUninstallModule(regNativeId)
                                  : reg.kind === "widget"
                                    ? onToggleWidget(reg.id)
                                    : onToggleApp(reg.id)
                              }
                            >
                              {reg.kind === "widget" && <Pin size={13} />}
                              {reg.kind === "widget" ? t("store.pin") : t("store.install")}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="store-grid">
              {items.map((item) => {
                const nativeModId =
                  item.popoutAppId && item.popoutAppId in PASS_MODULE_REGISTRY
                    ? item.popoutAppId
                    : item.id in PASS_MODULE_REGISTRY
                      ? item.id
                      : undefined;
                const active =
                  item.kind === "app"
                    ? nativeModId
                      ? isModuleInstalledOnMachine(nativeModId, uninstalledModules)
                      : installedApps.includes(item.id)
                    : item.kind === "widget"
                    ? pinnedWidgets.includes(item.id)
                    : activeWs?.marketplace_items?.includes(item.id) || false;
                const canUninstallItem = nativeModId
                  ? !CORE_UNREMOVABLE_MODULES.has(nativeModId) && Boolean(onToggleUninstallModule)
                  : true;
                const trust = trustBadge(item.trustTier);
                const reqTier: MarketplaceAccessTier = item.accessTier ?? "public_open";
                const locked = !canAccessMarketplaceTier(reqTier, effectiveTier);

                return (
                  <div key={item.id} className="store-card">
                    <div className="store-card-top">
                      <div className="store-card-badges">
                        <span className="pill-badge muted">
                          {item.kind === "app" ? (
                            <Layers size={11} />
                          ) : item.kind === "widget" ? (
                            <Sparkles size={11} />
                          ) : item.kind === "workspace" ? (
                            <Package size={11} />
                          ) : item.kind === "datasource" ? (
                            <HardDrive size={11} />
                          ) : item.kind === "database" ? (
                            <Database size={11} />
                          ) : (
                            <Server size={11} />
                          )}{" "}
                          {item.kind.toUpperCase()}
                        </span>
                        <span className={`pill-badge ${trust.cls}`}>
                          <ShieldCheck size={10} /> {trust.label}
                        </span>
                        <span className={`pill-badge ${reqTier === "public_open" ? "ok" : reqTier === "superadmin_only" ? "warn" : "muted"}`}>
                          {locked && <Lock size={10} />} {tierLabel(reqTier)}
                        </span>
                        {item.onDemand && (
                          <span
                            className="pill-badge muted"
                            title={tr("Igény szerint töltődik be", "Loaded on demand")}
                          >
                            {tr("Igény szerinti", "On-Demand")}
                          </span>
                        )}
                      </div>
                      <span className="dict-ref">v{item.version}</span>
                    </div>

                    <strong>{tr(item.nameHu, item.nameEn)}</strong>
                    <p className="store-card-desc">{tr(item.descHu, item.descEn)}</p>

                    <div className="perm-tags">
                      {item.permissions.map((perm) => (
                        <code key={perm} className="perm-pill">
                          {perm}
                        </code>
                      ))}
                    </div>

                    <div className="store-card-actions" style={{ gap: 6, flexWrap: "wrap" }}>
                      {locked ? (
                        <div style={{ display: "grid", gap: 6, width: "100%" }}>
                          <div className="muted-sm" style={{ fontSize: 11.5 }}>
                            {tr(
                              "Ez a funkció a megjelölt SkillPass.ID tagsági szinttel érhető el. A tagsági szintek kezelése az alkalmazáson kívül történik.",
                              "This feature is available with the indicated SkillPass.ID membership tier. Membership tiers are managed outside this app."
                            )}
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {!authStatus?.authenticated ? (
                              <button type="button" className="btn-sm primary" onClick={onStartLogin}>
                                <Lock size={12} /> {tr("Bejelentkezés SkillPass.ID-val", "Sign in with SkillPass.ID")}
                              </button>
                            ) : (
                              <button type="button" className="btn-sm" onClick={onRefreshAuth}>
                                <RefreshCw size={12} /> {tr("Jogosultság frissítése", "Refresh access")}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <>
                          <button
                            className="btn-sm"
                            title={item.repoUrl}
                            onClick={() => {
                              void openExternalBrowserUrl(item.repoUrl);
                            }}
                          >
                            <ExternalLink size={12} /> {tr("Repó", "Repo")}
                          </button>

                          {active && item.popoutAppId && (
                            <button
                              className="btn-sm store-popout-btn"
                              onClick={() =>
                                openAppWindow(
                                  item.popoutAppId!,
                                  tr(item.nameHu, item.nameEn)
                                )
                              }
                            >
                              <ExternalLink size={12} /> {t("shell.popout")}
                            </button>
                          )}

                          {item.kind === "workspace" && item.templatePayload ? (
                            <button
                              className="btn-sm primary"
                              disabled={busyId === item.id}
                              onClick={() => handleInstallTemplate(item)}
                            >
                              <Download size={13} /> {tr("Sablon létrehozása", "Create from Template")}
                            </button>
                          ) : item.kind === "app" || item.kind === "widget" ? (
                            active ? (
                              <>
                                <span className="pill-badge ok" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                  <Check size={12} />{" "}
                                  {item.kind === "app" ? tr("✓ Telepítve", "✓ Installed") : t("store.pinned")}
                                </span>
                                {canUninstallItem && (
                                  <button
                                    type="button"
                                    className="btn-sm"
                                    onClick={() =>
                                      nativeModId && onToggleUninstallModule
                                        ? onToggleUninstallModule(nativeModId)
                                        : item.kind === "app"
                                          ? onToggleApp(item.id)
                                          : onToggleWidget(item.id)
                                    }
                                  >
                                    {tr("Törlés a gépről", "Uninstall")}
                                  </button>
                                )}
                              </>
                            ) : (
                              <button
                                type="button"
                                className="btn-sm primary"
                                onClick={() =>
                                  nativeModId && onToggleUninstallModule
                                    ? onToggleUninstallModule(nativeModId)
                                    : item.kind === "app"
                                      ? onToggleApp(item.id)
                                      : onToggleWidget(item.id)
                                }
                              >
                                {item.kind === "widget" && <Pin size={13} />}
                                {item.kind === "app" ? t("store.install") : t("store.pin")}
                              </button>
                            )
                          ) : (
                            <button
                              className="btn-sm"
                              onClick={() =>
                                setStatusMsg(
                                  trf(
                                    "„{0}” hozzáadható a Beállítások → Munkaterek → Védett Adatforrások fülön.",
                                    '"{0}" can be attached under Settings → Workspaces → Protected Data Sources.',
                                    [tr(item.nameHu, item.nameEn)]
                                  )
                                )
                              }
                            >
                              <Lock size={12} /> {tr("Munkatérbe köthető", "Attach to Workspace")}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
