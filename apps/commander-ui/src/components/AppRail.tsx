import React, { useEffect, useRef, useState } from "react";
import {
  StickyNote as SuiteStickyNoteIcon,
  Zap as SuiteZapIcon,
  Cloud as SuiteCloudIcon,
  Network as SuiteNetworkIcon,
  Box as SuiteBoxIcon,
} from "lucide-react";
import {
  Activity,
  ArrowLeft,
  BookmarkPlus,
  Bot,
  Brain,
  Camera,
  Clipboard,
  ClipboardCheck,
  Copy,
  Database,
  Disc3,
  Download,
  Edit3,
  ExternalLink,
  EyeOff,
  FileCode2,
  FileSignature,
  Fingerprint,
  FolderKanban,
  Globe,
  HardDrive,
  LayoutGrid,
  MessageSquare,
  Mic,
  Monitor,
  Package,
  Plug,
  RefreshCw,
  Scale,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  Video,
} from "lucide-react";
import { openAppWindow } from "../api/client";
import { localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { isGovernanceCompanionApp } from "../pass-sdk";
import { isModuleInstalledOnMachine } from "../utils/historyAndDrafts";
import type { SpaceAppId, SyncDashboardDto, WorkspaceDto } from "../types/api";

export interface ActiveWebRailMenu {
  id?: string;
  name: string;
  domain?: string;
  menus: Array<{ id: string; labelHu: string; labelEn: string; url: string; icon?: string }>;
}

interface AppRailProps {
  activeApp: SpaceAppId;
  favoriteApps: SpaceAppId[];
  uninstalledModules?: string[];
  govCompanionConnected?: boolean;
  onReorderFavoriteApps?: (fromApp: SpaceAppId, toApp: SpaceAppId) => void;
  workspaces?: WorkspaceDto[];
  activeWorkspaceId?: string;
  activeWorkspaceName?: string;
  onSelectWorkspace?: (ws: WorkspaceDto) => void;
  hasDirtyEditTabs: boolean;
  activeTransferCount?: number;
  authAuthenticated?: boolean;
  syncSummary: SyncDashboardDto | null;
  activeWebApp?: ActiveWebRailMenu | null;
  activeWebUrl?: string;
  onNavigateWebMenu?: (url: string, label: string) => void;
  onSaveCurrentWebWorkspace?: () => void;
  onExitWebMenu?: () => void;
  onSelectApp: (app: SpaceAppId) => void;
  onSelectVaultCatalog: () => void;
  onOpenStore: () => void;
}

export const AppRail: React.FC<AppRailProps> = ({
  activeApp,
  favoriteApps,
  uninstalledModules = [],
  govCompanionConnected = false,
  onReorderFavoriteApps,
  workspaces = [],
  activeWorkspaceId = "default",
  activeWorkspaceName = "Default",
  onSelectWorkspace,
  hasDirtyEditTabs,
  activeTransferCount = 0,
  authAuthenticated = false,
  syncSummary,
  activeWebApp = null,
  activeWebUrl = "",
  onNavigateWebMenu,
  onSaveCurrentWebWorkspace,
  onExitWebMenu,
  onSelectApp,
  onSelectVaultCatalog,
  onOpenStore,
}) => {
  const { t, tr, trf } = useI18n();
  const [dragGhost, setDragGhost] = useState<{
    app: SpaceAppId;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const dragRef = useRef<{
    app: SpaceAppId;
    label: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      document.body.style.userSelect = "";
    };
  }, []);

  const beginRailDrag = (
    e: React.PointerEvent,
    app: SpaceAppId,
    label: string
  ) => {
    if (!onReorderFavoriteApps || e.button !== 0) return;
    dragCleanupRef.current?.();
    dragRef.current = {
      app,
      label,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        if (Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) < 5) return;
        d.active = true;
        suppressClickRef.current = true;
        document.body.style.userSelect = "none";
      }
      setDragGhost({ app: d.app, label: d.label, x: ev.clientX, y: ev.clientY });
      const hit = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest<HTMLElement>("[data-rail-app]");
      const hitApp = hit?.dataset.railApp as SpaceAppId | undefined;
      if (hitApp && hitApp !== d.app) {
        onReorderFavoriteApps(d.app, hitApp);
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      document.body.style.userSelect = "";
      dragRef.current = null;
      setDragGhost(null);
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 45);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  };

  const popoutTitles: Record<SpaceAppId, string> = {
    dashboard: tr("SkillPass · Áttekintés", "SkillPass · Overview"),
    filepass: `SkillPass · ${t("shell.filepass")}`,
    copypass: "SkillPass · CopyPass",
    editpass: "SkillPass · EditPass IDE",
    signpass: "SkillPass · SignPass",
    projectpass: "SkillPass · ProjectPass",
    notespass: "SkillPass · NotesPass",
    recordpass: "SkillPass · RecordPass",
    screenpass: "SkillPass · ScreenPass",
    clippass: "SkillPass · ClipPass",
    autopass: "SkillPass · AutoPass",
    sync: `SkillPass · ${t("shell.sync")}`,
    vault: `SkillPass · ${t("shell.vault")}`,
    drives: "SkillPass · DrivePass",
    cloudpass: "SkillPass · CloudPass & FTP",
    talkpass: `SkillPass · ${t("shell.talkpass")}`,
    livepass: "SkillPass · LivePass",
    remotepass: "SkillPass · RemotePass & NodePass",
    agentpass: "SkillPass · AgentPass & MCP",
    contactspass: tr("SkillPass · ContactsPass & Cégek", "SkillPass · ContactsPass & Companies"),
    organigrampass: "SkillPass · OrganigramPass",
    queuepass: "SkillPass · QueuePass Mesh",
    modelpass: tr("SkillPass · ModellPass", "SkillPass · ModelPass"),
    monitorpass: "SkillPass · MonitorPass",
    rolepass: "SkillPass · RolePass",
    connectpass: "SkillPass · ConnectPass",
    brainpass: "SkillPass · BrainPass",
    anonimpass: "SkillPass · AnonimPass",
    mdpass: "SkillPass · MDPass",
    cleanpass: "SkillPass · CleanPass",
    govpass: "SkillPass · GovPass",
    legalpass: "SkillPass · LegalPass",
    isopass: "SkillPass · ISOPass",
    nispass: "SkillPass · NISPass",
    privacypass: "SkillPass · PrivacyPass",
    webpass: tr("SkillPass · WebPass Böngésző", "SkillPass · WebPass Browser"),
    hub: "SkillPass · Space Hub",
  };

  const registry: Record<
    SpaceAppId,
    {
      label: string;
      title: string;
      icon: React.ReactNode;
      badge?: React.ReactNode;
      onClick: () => void;
    }
  > = {
    dashboard: {
      label: tr("Áttekintés", "Overview"),
      title: tr("Áttekintés (Dashboard) — Projektek, feladatok & szinkron", "Overview (Dashboard) — Projects, tasks & sync"),
      icon: <LayoutGrid size={18} />,
      onClick: () => onSelectApp("dashboard"),
    },
    filepass: {
      label: "FilePass",
      title: tr("FilePass (Kétpaneles fájlkezelő)", "FilePass (Dual-pane file manager)"),
      icon: <HardDrive size={18} />,
      onClick: () => onSelectApp("filepass"),
    },
    copypass: {
      label: "CopyPass",
      title: tr(
        "CopyPass (Okos Másoló, Áthelyező & Tárhely-tervező)",
        "CopyPass (Smart Copy, Move & Capacity Planner)"
      ),
      icon: <Copy size={18} />,
      badge:
        activeTransferCount > 0 ? (
          <span className="rail-badge">{activeTransferCount}</span>
        ) : undefined,
      onClick: () => onSelectApp("copypass"),
    },
    editpass: {
      label: "EditPass",
      title: "EditPass IDE",
      icon: <Edit3 size={18} />,
      badge: hasDirtyEditTabs ? <span className="rail-badge">•</span> : undefined,
      onClick: () => onSelectApp("editpass"),
    },
    projectpass: {
      label: "ProjectPass",
      title: "ProjectPass",
      icon: <FolderKanban size={18} />,
      onClick: () => onSelectApp("projectpass"),
    },
    notespass: {
      label: "NotesPass",
      title: tr(
        "NotesPass (Keep jegyzetek és feladatlisták)",
        "NotesPass (Keep notes and checklists)"
      ),
      icon: <SuiteStickyNoteIcon size={18} />,
      onClick: () => onSelectApp("notespass"),
    },
    screenpass: {
      label: "ScreenPass",
      title: tr(
        "ScreenPass (Képernyőkép, videó, rajzolás, PSD & PDF)",
        "ScreenPass (Screenshot, video, annotation, PSD & PDF)"
      ),
      icon: <Camera size={18} />,
      onClick: () => onSelectApp("screenpass"),
    },
    clippass: {
      label: "ClipPass",
      title: tr(
        "ClipPass (Okos vágólap, promptok, SKILL.md & gyorsvezérlő)",
        "ClipPass (Smart clipboard, prompts, SKILL.md & quick launcher)"
      ),
      icon: <Clipboard size={18} />,
      onClick: () => onSelectApp("clippass"),
    },
    autopass: {
      label: "AutoPass",
      title: tr(
        "AutoPass (Automatizmusok és ütemezett feladatok)",
        "AutoPass (Automations and scheduled tasks)"
      ),
      icon: <SuiteZapIcon size={18} />,
      onClick: () => onSelectApp("autopass"),
    },
    sync: {
      label: "SyncPass",
      title: t("shell.sync"),
      icon: <RefreshCw size={18} />,
      badge:
        syncSummary && syncSummary.peers.length > 0 ? (
          <span className="rail-badge">
            {syncSummary.peers.filter((p) => p.online).length}
          </span>
        ) : undefined,
      onClick: () => onSelectApp("sync"),
    },
    vault: {
      label: "VaultPass",
      title: t("shell.vault"),
      icon: <Database size={18} />,
      onClick: onSelectVaultCatalog,
    },
    drives: {
      label: "DrivePass",
      title: t("shell.drives"),
      icon: <Disc3 size={18} />,
      onClick: () => onSelectApp("drives"),
    },
    cloudpass: {
      label: "CloudPass",
      title: "CloudPass (Google Drive, OneDrive, S3, R2, FTP/SFTP)",
      icon: <SuiteCloudIcon size={18} />,
      onClick: () => onSelectApp("cloudpass"),
    },
    talkpass: {
      label: "TalkPass",
      title: t("shell.talkpass"),
      icon: <MessageSquare size={18} />,
      onClick: () => onSelectApp("talkpass"),
    },
    remotepass: {
      label: "RemotePass",
      title: "RemotePass & NodePass",
      icon: <Monitor size={18} />,
      onClick: () => onSelectApp("remotepass"),
    },
    agentpass: {
      label: "AgentPass",
      title: "AgentPass & MCP",
      icon: <Bot size={18} />,
      onClick: () => onSelectApp("agentpass"),
    },
    contactspass: {
      label: "ContactsPass",
      title: tr(
        "ContactsPass (Cégek, Emberek, Agentek, Szervezetek)",
        "ContactsPass (Companies, People, Agents, Organizations)"
      ),
      icon: <Users size={18} />,
      onClick: () => onSelectApp("contactspass"),
    },
    organigrampass: {
      label: "OrganigramPass",
      title: tr(
        "OrganigramPass (Munkatársak, Beszállítók, Gépek & RolePass)",
        "OrganigramPass (Employees, Suppliers, Devices & RolePass)"
      ),
      icon: <SuiteNetworkIcon size={18} />,
      onClick: () => onSelectApp("organigrampass"),
    },
    queuepass: {
      label: "QueuePass",
      title: "QueuePass",
      icon: <SuiteNetworkIcon size={18} />,
      onClick: () => onSelectApp("queuepass"),
    },
    modelpass: {
      label: tr("ModellPass", "ModelPass"),
      title: tr("ModellPass", "ModelPass"),
      icon: <SuiteBoxIcon size={18} />,
      onClick: () => onSelectApp("modelpass"),
    },
    monitorpass: {
      label: "MonitorPass",
      title: "MonitorPass",
      icon: <Activity size={18} />,
      onClick: () => onSelectApp("monitorpass"),
    },
    rolepass: {
      label: "RolePass",
      title: tr("RolePass (Jogosultsági mátrix & Munkatér)", "RolePass (Permission Matrix & Workspace Builder)"),
      icon: <ShieldCheck size={18} />,
      onClick: () => onSelectApp("rolepass"),
    },
    connectpass: {
      label: "ConnectPass",
      title: tr("ConnectPass (Csatornák, MCP, API & Webhook)", "ConnectPass (Channels, MCP, API & Webhooks)"),
      icon: <Plug size={18} />,
      onClick: () => onSelectApp("connectpass"),
    },
    brainpass: {
      label: "BrainPass",
      title: tr("BrainPass (Vállalati Vault Agy & PII Tudásbázis)", "BrainPass (Vault Knowledge Brain)"),
      icon: <Brain size={18} />,
      onClick: () => onSelectApp("brainpass"),
    },
    anonimpass: {
      label: "AnonimPass",
      title: tr("AnonimPass (PII & Üzleti Titok Anonimizáló, Kép/Videó & Arc-kockázó)", "AnonimPass (PII Anonymizer, Media Index & Face Pixelator)"),
      icon: <EyeOff size={18} />,
      onClick: () => onSelectApp("anonimpass"),
    },
    mdpass: {
      label: "MDPass",
      title: tr("MDPass (Pure-Rust MarkItDown — PDF/DOCX/XLSX/PPTX/EPUB/EML/HTML/ZIP → Markdown)", "MDPass (Pure-Rust MarkItDown — Documents → Markdown)"),
      icon: <FileCode2 size={18} />,
      onClick: () => onSelectApp("mdpass"),
    },
    cleanpass: {
      label: "CleanPass",
      title: tr("CleanPass (Tárhelytisztító, Build Cache & Böngésző karbantartó)", "CleanPass (Disk Cleaner, Build Caches & Browser Maintenance)"),
      icon: <Sparkles size={18} />,
      onClick: () => onSelectApp("cleanpass"),
    },
    recordpass: {
      label: "RecordPass",
      title: tr("RecordPass (CPU Diktálás bárhol, Polish, Meeting & MCP)", "RecordPass (CPU Dictation Anywhere, Polish, Meetings & MCP)"),
      icon: <Mic size={18} />,
      onClick: () => onSelectApp("recordpass"),
    },
    livepass: {
      label: "LivePass",
      title: tr("LivePass (Előadás, Webinárium & Meeting — live.skillpass.space)", "LivePass (Presentations, Webinars & Meetings — live.skillpass.space)"),
      icon: <Video size={18} />,
      onClick: () => onSelectApp("livepass"),
    },
    govpass: {
      label: "GovPass",
      title: tr("GovPass (AGENT-GOV 360 v4.1, AI-leltár & 7-pilléres Passport)", "GovPass (AGENT-GOV 360 v4.1, AI Inventory & 7-pillar Passport)"),
      icon: <Shield size={18} />,
      onClick: () => onSelectApp("govpass"),
    },
    legalpass: {
      label: "LegalPass",
      title: tr("LegalPass (AI-jogi kisokos, Metadata Scrubber & Art. 50 Stúdió)", "LegalPass (AI Legal Guide, Metadata Scrubber & Art. 50 Studio)"),
      icon: <Scale size={18} />,
      onClick: () => onSelectApp("legalpass"),
    },
    isopass: {
      label: "ISOPass",
      title: tr("ISOPass (ISO/IEC 42001/27001/23894, SoA, Belső Audit & Auditori Szoba)", "ISOPass (ISO/IEC 42001/27001/23894, SoA, Audits & Auditor Room)"),
      icon: <ClipboardCheck size={18} />,
      onClick: () => onSelectApp("isopass"),
    },
    nispass: {
      label: "NISPass",
      title: tr("NISPass (NIS2 / CRA Art. 14 / DORA, Elsősegély & SBOM)", "NISPass (NIS2 / CRA Art. 14 / DORA, First Aid & SBOM)"),
      icon: <ShieldAlert size={18} />,
      onClick: () => onSelectApp("nispass"),
    },
    privacypass: {
      label: "PrivacyPass",
      title: tr("PrivacyPass (GDPR ROPA, DPIA, DSAR Kaszkád & k-anonimitás)", "PrivacyPass (GDPR ROPA, DPIA, DSAR Cascade & k-anonymity)"),
      icon: <Fingerprint size={18} />,
      onClick: () => onSelectApp("privacypass"),
    },
    signpass: {
      label: "SignPass",
      title: tr("SignPass (0 Ft Digital ID, Vizuális E-Aláírás, QTSP & Szerződések)", "SignPass (0 Ft Digital ID, Visual E-Sign, QTSP & Contracts)"),
      icon: <FileSignature size={18} />,
      onClick: () => onSelectApp("signpass"),
    },
    webpass: {
      label: "WebPass",
      title: tr(
        "WebPass (Beágyazott ökoszisztéma & web böngésző)",
        "WebPass (Embedded ecosystem & web browser)"
      ),
      icon: <Globe size={18} />,
      onClick: () => onSelectApp("webpass"),
    },
    hub: {
      label: "SharePass",
      title: tr("SharePass Hub (Megosztás, Hibajegyek, Hírek)", "SharePass Hub (Share, Tickets, News)"),
      icon: <LayoutGrid size={18} />,
      onClick: () => onSelectApp("hub"),
    },
  };

  const handleCycleWorkspace = () => {
    if (!workspaces.length || !onSelectWorkspace) return;
    const idx = workspaces.findIndex((w) => w.id === activeWorkspaceId);
    const next = workspaces[(idx + 1) % workspaces.length];
    if (next) onSelectWorkspace(next);
  };

  const visibleItems = favoriteApps
    .filter(
      (appId) =>
        appId !== "dashboard" &&
        isModuleInstalledOnMachine(appId, uninstalledModules) &&
        (govCompanionConnected || !isGovernanceCompanionApp(appId))
    )
    .map((appId) => ({ id: appId, item: registry[appId] }))
    .filter((entry) => Boolean(entry.item));

  const localizedWsName = localizeBuiltinWorkspaceName(activeWorkspaceName, tr);
  const showWebMenu =
    activeApp === "webpass" && Boolean(activeWebApp && activeWebApp.menus.length > 0);

  return (
    <aside className={`app-rail${showWebMenu ? " is-web-menu" : ""}`}>
      {/* Compact Workspace Favorites Switcher Pill */}
      {workspaces.length > 0 && onSelectWorkspace && (
        <button
          type="button"
          className="rail-ws-pill"
          onClick={handleCycleWorkspace}
          title={trf("Munkatér kedvencei: {0} (kattints a váltáshoz)", "Workspace favorites: {0} (click to switch)", [localizedWsName])}
        >
          <span className="rail-ws-dot">{localizedWsName.slice(0, 2).toUpperCase()}</span>
          <span className="rail-ws-label">{localizedWsName}</span>
        </button>
      )}

      {showWebMenu && activeWebApp ? (
        <div className="sp-rail-webmenu" data-testid="rail-webpass-menu">
          <button
            type="button"
            className="sp-rail-webmenu-back"
            onClick={() => (onExitWebMenu ? onExitWebMenu() : onSelectApp("dashboard"))}
            title={tr("Vissza az alkalmazásokhoz", "Back to apps")}
          >
            <ArrowLeft size={14} />
            <span>{tr("Appok", "Apps")}</span>
          </button>
          <div className="sp-rail-webmenu-head" title={activeWebApp.domain || activeWebApp.name}>
            <Globe size={13} />
            <strong className="truncate">{activeWebApp.name}</strong>
          </div>
          {activeWebApp.menus.map((m) => {
            const label = tr(m.labelHu, m.labelEn);
            const normalizeMenuPath = (raw: string) => {
              try {
                const u = new URL(raw);
                const stripped = u.pathname.replace(/^\/[a-z]{2}(?=\/|$)/i, "") || "/";
                return `${u.hostname.replace(/^www\./, "").toLowerCase()}${stripped.replace(/\/+$/, "") || "/"}`;
              } catch {
                return raw.replace(/\/+$/, "");
              }
            };
            const normCur = normalizeMenuPath(activeWebUrl);
            const normItem = normalizeMenuPath(m.url);
            const isActiveItem =
              Boolean(normCur) &&
              (normCur === normItem || (normItem.split("/").length > 1 && normCur.startsWith(`${normItem}/`)));
            return (
              <button
                key={m.id}
                type="button"
                className={`sp-rail-webmenu-item${isActiveItem ? " active" : ""}`}
                onClick={() => onNavigateWebMenu?.(m.url, label)}
                title={label}
              >
                <span className="truncate">{label}</span>
              </button>
            );
          })}
          {onSaveCurrentWebWorkspace && (
            <button
              type="button"
              className="sp-rail-webmenu-save"
              onClick={onSaveCurrentWebWorkspace}
              title={tr("Mentés önálló bal oldali munkatérként", "Save as a left-rail Workspace")}
            >
              <BookmarkPlus size={12} />
              <span>{tr("+ Munkatér", "+ Workspace")}</span>
            </button>
          )}
          <div className="sp-rail-webmenu-tools" data-testid="rail-webpass-actions">
            <button
              type="button"
              className={`sp-rail-webmenu-tool-btn${authAuthenticated ? " is-sso-ok" : ""}`}
              data-testid="rail-webpass-sso-btn"
              onClick={() => window.dispatchEvent(new CustomEvent("skillpass:webpass-sso-sync"))}
              title={
                authAuthenticated
                  ? tr("SkillPass.ID SSO aktív — kattints a munkamenet frissítéséhez", "SkillPass.ID SSO active — click to sync session")
                  : tr("SkillPass.ID bejelentkezés szinkronizálása", "Sync SkillPass.ID sign-in")
              }
            >
              <ShieldCheck size={12} />
              <span className="truncate">
                {authAuthenticated ? tr("SSO aktív", "SSO active") : tr("SkillPass.ID", "SkillPass.ID")}
              </span>
            </button>
            <button
              type="button"
              className="sp-rail-webmenu-tool-btn"
              data-testid="rail-webpass-import-btn"
              onClick={() => window.dispatchEvent(new CustomEvent("skillpass:webpass-open-import"))}
              title={tr("Skill, Agent vagy MCP importálása a helyi AgentPass-ba", "Import Skill, Agent, or MCP into local AgentPass")}
            >
              <Download size={12} />
              <span className="truncate">{tr("Skill / MCP Import", "Import Asset")}</span>
            </button>
            <div className="sp-rail-webmenu-iconrow">
              <button
                type="button"
                className="sp-rail-webmenu-iconbtn"
                onClick={() => window.dispatchEvent(new CustomEvent("skillpass:webpass-reload"))}
                title={tr("Újratöltés", "Reload")}
                aria-label={tr("Újratöltés", "Reload")}
              >
                <RefreshCw size={12} />
              </button>
              <button
                type="button"
                className="sp-rail-webmenu-iconbtn"
                onClick={() => window.dispatchEvent(new CustomEvent("skillpass:webpass-open-external"))}
                title={tr("Megnyitás rendszerböngészőben", "Open in system browser")}
                aria-label={tr("Megnyitás rendszerböngészőben", "Open in system browser")}
              >
                <ExternalLink size={12} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Fixed Home Dashboard button */}
          <button
            type="button"
            data-rail-app="dashboard"
            className={`rail-btn ${activeApp === "dashboard" ? "active" : ""}`}
            onClick={() => onSelectApp("dashboard")}
            title={registry.dashboard.title}
          >
            <AppIconBadge appId="dashboard" size="sm" active={activeApp === "dashboard"} />
            <span>{registry.dashboard.label}</span>
          </button>

          {visibleItems.length === 0 ? (
            <div
              className="rail-empty-hint"
              title={tr(
                "Kattints a bal felső SkillPass Space gombra appok csillagozásához!",
                "Open SkillPass Space menu above to star apps!"
              )}
            >
              <Star size={16} />
              <span>{tr("Nincs kedvenc", "No favorites")}</span>
            </div>
          ) : (
            visibleItems.map(({ id, item }) => (
              <button
                key={id}
                data-rail-app={id}
                className={`rail-btn ${activeApp === id ? "active" : ""} ${
                  dragGhost?.app === id ? "dragging" : ""
                }`}
                onPointerDown={(e) => beginRailDrag(e, id, item.label)}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  item.onClick();
                }}
                title={item.title}
              >
                <AppIconBadge appId={id} size="sm" active={activeApp === id} />
                <span>{item.label}</span>
                {item.badge}
              </button>
            ))
          )}
        </>
      )}

      <div style={{ flex: "1 0 4px" }} />

      <button className="rail-btn" onClick={onOpenStore} title={t("topbar.store")}>
        <span className="sp-rail-footer-ico">
          <Package size={15} />
        </span>
        <span>{t("topbar.store")}</span>
      </button>
      <button
        className="rail-btn"
        onClick={() => openAppWindow(activeApp, popoutTitles[activeApp])}
        title={t("shell.popout")}
      >
        <span className="sp-rail-footer-ico">
          <ExternalLink size={15} />
        </span>
        <span>{t("shell.popout")}</span>
      </button>
      {dragGhost && (
        <div
          className="eco-drag-ghost"
          style={{ left: dragGhost.x, top: dragGhost.y }}
        >
          ⇅ {dragGhost.label}
        </div>
      )}
    </aside>
  );
};
