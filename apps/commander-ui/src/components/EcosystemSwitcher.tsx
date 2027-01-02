import React, { useEffect, useMemo, useRef, useState } from "react";
import { localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import {
  StickyNote as SuiteStickyNoteIcon,
  Zap as SuiteZapIcon,
  Cloud as SuiteCloudIcon,
  Network as SuiteNetworkIcon,
  Box as SuiteBoxIcon,
} from "lucide-react";
import {
  Activity,
  Bot,
  Brain,
  Camera,
  ChevronDown,
  Clipboard,
  ClipboardCheck,
  Database,
  Disc3,
  Edit3,
  ExternalLink,
  EyeOff,
  FileCode2,
  Fingerprint,
  FolderKanban,
  Globe,
  GripVertical,
  HardDrive,
  Layers,
  LayoutGrid,
  LifeBuoy,
  MessageSquare,
  Mic,
  Monitor,
  Newspaper,
  Plug,
  RefreshCw,
  Scale,
  Search,
  Share2,
  Shield,
  ShieldAlert,
  Sparkles,
  ShieldCheck,
  Star,
  Users,
  Video,
  X,
} from "lucide-react";
import { openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { isGovernanceCompanionApp } from "../pass-sdk";
import { SkillPassLogo } from "./SkillPassLogo";
import type { HubTabId, SpaceAppId, WorkspaceDto } from "../types/api";

interface EcosystemSwitcherProps {
  activeApp: SpaceAppId;
  hubTab?: HubTabId;
  favoriteApps: SpaceAppId[];
  onToggleFavoriteApp: (app: SpaceAppId) => void;
  onApplyFavoritePreset?: (apps: SpaceAppId[], label: string) => void;
  onReorderFavoriteApps: (fromApp: SpaceAppId, toApp: SpaceAppId) => void;
  workspaces?: WorkspaceDto[];
  activeWorkspaceId?: string;
  onSelectWorkspace?: (ws: WorkspaceDto) => void;
  onSelectApp: (app: SpaceAppId, hubTab?: HubTabId) => void;
  govCompanionConnected?: boolean;
  variant?: "brand" | "button";
  brandTitle?: string;
  versionLabel?: string;
  hasUpdate?: boolean;
  onOpenUpdates?: () => void;
}

const ECOSYSTEM_APPS = [
  {
    name: "SkillPass Space",
    domain: "app.skillpass.space",
    url: "https://app.skillpass.space",
    tagHu: "Szuperapp",
    tagEn: "Super App",
    current: true,
  },
  {
    name: "SkillPass.ID",
    domain: "app.skillpass.id",
    url: "https://app.skillpass.id",
    tagHu: "Fiók & Jogosultság",
    tagEn: "Identity",
  },
  {
    name: "SuperSkiller",
    domain: "app.superskiller.com",
    url: "https://app.superskiller.com",
    tagHu: "AI Készségek",
    tagEn: "AI Skills",
  },
  {
    name: "AIBOS Club",
    domain: "app.aibos.club",
    url: "https://app.aibos.club",
    tagHu: "Vezetői Rendszer",
    tagEn: "Business OS",
  },
  {
    name: "AI2Know",
    domain: "app.ai2know.it",
    url: "https://app.ai2know.it",
    tagHu: "Tudásbázis",
    tagEn: "Knowledge",
  },
  {
    name: "AI Agentek a Gyakorlatban",
    nameHu: "AI Agentek a Gyakorlatban",
    nameEn: "AI Agents in Practice",
    domain: "app.aiagentekagyakorlatban.hu",
    url: "https://app.aiagentekagyakorlatban.hu",
    tagHu: "Gyakorlat",
    tagEn: "Practice",
  },
  {
    name: "AI Audit Club",
    domain: "app.aiaudit.club",
    url: "https://app.aiaudit.club",
    tagHu: "Compliance & Eval",
    tagEn: "AI Audit",
  },
  {
    name: "Monitor.CAT",
    domain: "app.monitor.cat",
    url: "https://app.monitor.cat",
    tagHu: "Felügyelet",
    tagEn: "Monitoring",
  },
  {
    name: "AIBootcamp",
    domain: "app.aibootcamp.hu",
    url: "https://app.aibootcamp.hu",
    tagHu: "Képzés & Cikkek",
    tagEn: "Bootcamp",
  },
];

export const EcosystemSwitcher: React.FC<EcosystemSwitcherProps> = ({
  activeApp,
  hubTab,
  favoriteApps,
  onToggleFavoriteApp,
  onApplyFavoritePreset,
  onReorderFavoriteApps,
  workspaces = [],
  activeWorkspaceId = "default",
  onSelectWorkspace,
  onSelectApp,
  govCompanionConnected = false,
  variant = "brand",
  brandTitle = "SkillPass Space",
  versionLabel,
  hasUpdate,
  onOpenUpdates,
}) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [dragGhost, setDragGhost] = useState<{
    app: SpaceAppId;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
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

  const beginPointerDrag = (
    e: React.PointerEvent,
    app: SpaceAppId,
    label: string
  ) => {
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest(".eco-fav-order-remove, .eco-tile-star")) return;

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
        ?.closest<HTMLElement>("[data-eco-order-app]");
      const hitApp = hit?.dataset.ecoOrderApp as SpaceAppId | undefined;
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

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    window.setTimeout(() => searchInputRef.current?.focus(), 20);
    const onDocClick = (e: MouseEvent) => {
      if (dragRef.current?.active || suppressClickRef.current) return;
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDocClick, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDocClick, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const spaceModules: Array<{
    app: SpaceAppId;
    hub?: HubTabId;
    label: string;
    keywords: string;
    icon: React.ReactNode;
  }> = useMemo(
    () => [
      {
        app: "filepass",
        label: "FilePass",
        keywords: tr("fájl fájlkezelő commander panelek mappák safecopy", "file manager commander dual pane folders safecopy"),
        icon: <HardDrive size={16} />,
      },
      {
        app: "editpass",
        label: "EditPass IDE",
        keywords: tr("kód szerkesztő ide git markdown preview", "code editor ide git markdown preview"),
        icon: <Edit3 size={16} />,
      },
      {
        app: "projectpass",
        label: "ProjectPass",
        keywords: tr("projekt kanban board feladat task alprojekt", "project kanban board task subproject"),
        icon: <FolderKanban size={16} />,
      },
      {
        app: "notespass",
        label: "NotesPass",
        keywords: tr("jegyzet keep lista markdown feladat", "notes keep checklist markdown task"),
        icon: <SuiteStickyNoteIcon size={16} />,
      },
      {
        app: "screenpass",
        label: "ScreenPass",
        keywords: tr("képernyőkép screenshot videó felvétel psd pdf rajzolás", "screenshot capture video recording psd pdf annotate"),
        icon: <Camera size={16} />,
      },
      {
        app: "clippass",
        label: "ClipPass",
        keywords: tr("vágólap clipboard prompt skill guardrail eval agent", "clipboard history prompt skill guardrail eval agent"),
        icon: <Clipboard size={16} />,
      },
      {
        app: "autopass",
        label: "AutoPass",
        keywords: tr("automatizmus szabály ütemezés figyelő trigger", "automation rule schedule watcher trigger"),
        icon: <SuiteZapIcon size={16} />,
      },
      {
        app: "talkpass",
        label: "TalkPass",
        keywords: tr("chat üzenet csatorna diktálás csapat", "chat message channel dictation team voice video"),
        icon: <MessageSquare size={16} />,
      },
      {
        app: "remotepass",
        label: "RemotePass",
        keywords: tr("távoli elérés asztal monitor p2p képernyő", "remote desktop screen share monitor p2p control"),
        icon: <Monitor size={16} />,
      },
      {
        app: "agentpass",
        label: "AgentPass & MCP",
        keywords: tr("ai agent squad workflow mcp modell codex claude gemini", "ai agent squad workflow mcp model codex claude gemini"),
        icon: <Bot size={16} />,
      },
      {
        app: "contactspass",
        label: "ContactsPass",
        keywords: tr("kapcsolat crm cég ügyfél beszállító szervezet", "contacts crm company client vendor organization"),
        icon: <Users size={16} />,
      },
      {
        app: "organigrampass",
        label: "OrganigramPass",
        keywords: tr("organigram szervezet munkatárs beszállító gép tulajdonos rolepass", "organigram org chart employee supplier device owner rolepass"),
        icon: <SuiteNetworkIcon size={16} />,
      },
      {
        app: "queuepass",
        label: "QueuePass",
        keywords: tr("sor elosztott gépközi kredit kvantum feldolgozás", "queue distributed jobs credits compute"),
        icon: <SuiteNetworkIcon size={16} />,
      },
      {
        app: "modelpass",
        label: tr("ModellPass", "ModelPass"),
        keywords: tr("lokális modell llm kép videó mlx ollama ram", "local model llm image video mlx ollama ram"),
        icon: <SuiteBoxIcon size={16} />,
      },
      {
        app: "monitorpass",
        label: "MonitorPass",
        keywords: tr("monitor gép teljesítmény cpu ram hálózat sebesség riasztás vírus eset", "monitor cpu ram disk network speed test alerts security av eset"),
        icon: <Activity size={16} />,
      },
      {
        app: "rolepass",
        label: "RolePass",
        keywords: tr("szerepkör jogosultság mátrix munkatér audit ai token limit", "role permission matrix workspace audit ai token quota"),
        icon: <ShieldCheck size={16} />,
      },
      {
        app: "connectpass",
        label: "ConnectPass",
        keywords: tr("csatorna slack telegram email whatsapp sms mcp api webhook", "channel slack telegram email whatsapp sms mcp api webhook"),
        icon: <Plug size={16} />,
      },
      {
        app: "brainpass",
        label: "BrainPass",
        keywords: tr("agy tudásbázis markdown pii anonimizált szerződés fts kereső vault", "brain knowledge markdown pii anonymize contract fts vault"),
        icon: <Brain size={16} />,
      },
      {
        app: "anonimpass",
        label: "AnonimPass",
        keywords: tr("anonim pii titok md docx xlsx ocr kép videó arc kockázó contactspass", "anonymize pii trade secret md docx xlsx ocr image video face blur contactspass"),
        icon: <EyeOff size={16} />,
      },
      {
        app: "mdpass",
        label: "MDPass",
        keywords: tr("mdpass markdown markitdown rust pdf docx xlsx pptx epub eml msg html ipynb zip ocr konvertálás", "mdpass markdown markitdown rust pdf docx xlsx pptx epub eml msg html ipynb zip ocr convert"),
        icon: <FileCode2 size={16} />,
      },
      {
        app: "cleanpass",
        label: "CleanPass",
        keywords: tr("cleanpass tárhely tisztító cache böngésző előzmény rust target node_modules duplikátum", "cleanpass disk cleaner cache browser history rust target node_modules duplicates"),
        icon: <Sparkles size={16} />,
      },
      {
        app: "recordpass",
        label: "RecordPass",
        keywords: tr("recordpass diktálás hang átírás whisper cpu meeting polish szótár snippet mcp", "recordpass dictation voice transcription whisper cpu meeting polish dictionary snippet mcp"),
        icon: <Mic size={16} />,
      },
      {
        app: "livepass",
        label: "LivePass",
        keywords: tr("livepass előadás webinárium zoom meet teams képernyőmegosztás konferencia live.skillpass.space e2ee", "livepass webinar presentation zoom meet teams screen share conference live.skillpass.space e2ee"),
        icon: <Video size={16} />,
      },
      {
        app: "govpass",
        label: "GovPass",
        keywords: tr("govpass irányítás megfelelőség agent passport u27 eu ai act rdpa", "govpass governance compliance agent passport u27 eu ai act rdpa"),
        icon: <Shield size={16} />,
      },
      {
        app: "legalpass",
        label: "LegalPass",
        keywords: tr("legalpass jog kisokos metadata scrubber c2pa audioseal art50 rag", "legalpass legal guide metadata scrubber c2pa audioseal art50 rag"),
        icon: <Scale size={16} />,
      },
      {
        app: "isopass",
        label: "ISOPass",
        keywords: tr("isopass iso42001 iso27001 nist soa audit auditori szoba", "isopass iso42001 iso27001 nist soa audit auditor room"),
        icon: <ClipboardCheck size={16} />,
      },
      {
        app: "nispass",
        label: "NISPass",
        keywords: tr("nispass nis2 cra dora incidens elsosegely sbom nki", "nispass nis2 cra dora incident first aid sbom"),
        icon: <ShieldAlert size={16} />,
      },
      {
        app: "privacypass",
        label: "PrivacyPass",
        keywords: tr("privacypass gdpr ropa dpia lia tia dsar kaszkad edpb", "privacypass gdpr ropa dpia lia tia dsar cascade edpb"),
        icon: <Fingerprint size={16} />,
      },
      {
        app: "drives",
        label: "DrivePass",
        keywords: tr("meghajtó drive lemez backup mentés", "drive disk volume usb backup scan"),
        icon: <Disc3 size={16} />,
      },
      {
        app: "cloudpass",
        label: "CloudPass",
        keywords: tr("felhő google drive onedrive s3 ftp webdav", "cloud google drive onedrive s3 ftp webdav"),
        icon: <SuiteCloudIcon size={16} />,
      },
      {
        app: "sync",
        label: "P2P Sync",
        keywords: tr("szinkron peer hálózat mappaszinkron", "sync peer p2p mesh folder sync"),
        icon: <RefreshCw size={16} />,
      },
      {
        app: "vault",
        label: "Vault & 3-2-1",
        keywords: tr("széf jelszó titkosítás kulcs 3-2-1 keresés", "vault password encryption key 3-2-1 search"),
        icon: <Database size={16} />,
      },
      {
        app: "hub",
        label: "Space Hub",
        keywords: tr("hub központ megosztás hírek jegyek", "hub center share news tickets"),
        icon: <LayoutGrid size={16} />,
      },
      {
        app: "hub",
        hub: "sharepass",
        label: "SharePass",
        keywords: tr("megosztás link fájl küldés", "share link send file portal"),
        icon: <Share2 size={16} />,
      },
      {
        app: "hub",
        hub: "ticketspass",
        label: "TicketsPass",
        keywords: tr("jegy támogatás support ticket", "ticket support issue helpdesk"),
        icon: <LifeBuoy size={16} />,
      },
      {
        app: "hub",
        hub: "newspass",
        label: "NewsPass",
        keywords: tr("hírek újdonságok feed", "news updates changelog feed"),
        icon: <Newspaper size={16} />,
      },
    ],
    [tr]
  );

  const qLower = query.trim().toLowerCase();

  const filteredModules = useMemo(() => {
    return spaceModules.filter((m) => {
      if (!govCompanionConnected && isGovernanceCompanionApp(m.app)) return false;
      if (onlyFavorites && !favoriteApps.includes(m.app)) return false;
      if (!qLower) return true;
      return (
        m.label.toLowerCase().includes(qLower) ||
        m.app.toLowerCase().includes(qLower) ||
        m.keywords.toLowerCase().includes(qLower)
      );
    });
  }, [spaceModules, govCompanionConnected, onlyFavorites, favoriteApps, qLower]);

  const filteredEcosystem = useMemo(() => {
    if (onlyFavorites) return [];
    if (!qLower) return ECOSYSTEM_APPS;
    return ECOSYSTEM_APPS.filter(
      (s) =>
        s.name.toLowerCase().includes(qLower) ||
        s.domain.toLowerCase().includes(qLower) ||
        s.tagHu.toLowerCase().includes(qLower) ||
        s.tagEn.toLowerCase().includes(qLower)
    );
  }, [onlyFavorites, qLower]);

  return (
    <div className="eco-switcher-wrap" ref={wrapRef}>
      {variant === "brand" ? (
        <button
          type="button"
          className={`eco-brand-trigger ${open ? "open" : ""}`}
          onClick={() => setOpen((o) => !o)}
          title={
            tr("SkillPass Space — App kereső, Kedvencek & Munkaterek", "SkillPass Space — App search, Favorites & Workspaces")
          }
        >
          <SkillPassLogo size={20} />
          <strong>{brandTitle}</strong>
          {hasUpdate && <span className="eco-brand-dot" />}
          <ChevronDown size={15} className={`eco-brand-chev ${open ? "open" : ""}`} />
        </button>
      ) : (
        <button
          type="button"
          className={`btn-sm ${open ? "primary" : ""}`}
          onClick={() => setOpen((o) => !o)}
          title={tr("SkillPass Ökoszisztéma & App Váltó", "SkillPass Ecosystem & App Switcher")}
        >
          <LayoutGrid size={14} />
          <span>{tr("Appok", "Apps")}</span>
          <ChevronDown size={13} />
        </button>
      )}

      {open && (
        <div className="eco-switcher-popover">
          {/* App Search Bar */}
          <div className="eco-search-row">
            <Search size={14} style={{ color: "var(--muted)", flexShrink: 0 }} />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter" && filteredModules.length > 0) {
                  e.preventDefault();
                  const first = filteredModules[0];
                  onSelectApp(first.app, first.hub);
                  setOpen(false);
                }
              }}
              placeholder={
                tr("App keresése (pl. RemotePass, Jegyzet, Agent, Felhő)...", "Search apps...")
              }
            />
            {query && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setQuery("")}
                title={tr("Keresés törlése", "Clear search")}
              >
                <X size={12} />
              </button>
            )}
          </div>

          {/* Per-Workspace Favorites Switcher */}
          {workspaces.length > 0 && onSelectWorkspace && (
            <div className="eco-ws-strip">
              <span className="eco-ws-caption">
                <Layers size={11} /> {tr("Munkatér kedvencek:", "Workspace:")}
              </span>
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  className={`eco-ws-pill ${ws.id === activeWorkspaceId ? "active" : ""}`}
                  onClick={() => onSelectWorkspace(ws)}
                >
                  {localizeBuiltinWorkspaceName(ws.name, tr)}
                </button>
              ))}
            </div>
          )}

          {/* Live Drag-and-Drop Order Strip for Left Sidebar */}
          {favoriteApps.length > 0 && !query.trim() && (
            <div className="eco-fav-order-box">
              <div className="eco-fav-order-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <span>
                  {tr("Bal oldali sáv sorrendje (húzd át a rendezéshez):", "Left sidebar order (drag to reorder):")}
                </span>
                {onApplyFavoritePreset && (
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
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
                  </div>
                )}
              </div>
              <div className="eco-fav-order-list">
                {favoriteApps.map((favId) => {
                  const mod = spaceModules.find((m) => m.app === favId && !m.hub);
                  if (!mod) return null;
                  const isDragging = dragGhost?.app === favId;
                  return (
                    <div
                      key={`ord-${favId}`}
                      data-eco-order-app={favId}
                      className={`eco-fav-order-chip ${isDragging ? "dragging" : ""}`}
                      onPointerDown={(e) => beginPointerDrag(e, favId, mod.label)}
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        onSelectApp(favId);
                        setOpen(false);
                      }}
                      title={
                        tr("Húzd a kívánt helyre — a bal oldali sáv élőben követi", "Drag to reorder live")
                      }
                    >
                      <GripVertical size={11} style={{ opacity: 0.55, flexShrink: 0 }} />
                      <span className="eco-fav-order-ico">{mod.icon}</span>
                      <span>{mod.label}</span>
                      <button
                        type="button"
                        className="eco-fav-order-remove"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavoriteApp(favId);
                        }}
                        title={tr("Levétel", "Remove")}
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="eco-section-head">
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="eco-section-title">
                {tr("SkillPass Space Modulok", "SkillPass Space Modules")}
              </span>
              <button
                type="button"
                className={`eco-fav-filter ${onlyFavorites ? "active" : ""}`}
                onClick={() => setOnlyFavorites((v) => !v)}
                title={
                  tr("Csak az aktív munkatér kedvenc appjainak mutatása", "Filter to workspace favorites")
                }
              >
                <Star size={11} fill={onlyFavorites ? "#f59e0b" : "none"} />
                <span>★ {favoriteApps.length}</span>
              </button>
            </div>
            {versionLabel && (
              <button
                type="button"
                className={`pill-badge btn-pill ${hasUpdate ? "warn" : ""}`}
                onClick={() => {
                  setOpen(false);
                  onOpenUpdates?.();
                }}
              >
                v{versionLabel}
                {hasUpdate ? (tr(" · Frissítés!", " · Update!")) : ""}
              </button>
            )}
          </div>

          {filteredModules.length === 0 ? (
            <div className="muted-sm" style={{ padding: "12px 4px", textAlign: "center" }}>
              {tr("Nincs találat erre az appra vagy még nincs csillagozott kedvenc ebben a munkatérben.", "No matching apps.")}
            </div>
          ) : (
            <div className="eco-grid-modules">
              {filteredModules.map((m) => {
                const isSelected = m.hub
                  ? activeApp === "hub" && hubTab === m.hub
                  : activeApp === m.app;
                const isFav = favoriteApps.includes(m.app);
                return (
                  <div
                    key={`${m.app}-${m.hub || "root"}`}
                    data-eco-order-app={isFav && !m.hub ? m.app : undefined}
                    className={`eco-tile-wrap ${dragGhost?.app === m.app && isFav ? "dragging" : ""}`}
                    onPointerDown={(e) => {
                      if (isFav && !m.hub) beginPointerDrag(e, m.app, m.label);
                    }}
                  >
                    <button
                      type="button"
                      className={`eco-tile ${isSelected ? "active" : ""}`}
                      onClick={() => {
                        if (suppressClickRef.current) return;
                        onSelectApp(m.app, m.hub);
                        setOpen(false);
                      }}
                    >
                      <span className="eco-tile-icon">{m.icon}</span>
                      <span className="eco-tile-label">{m.label}</span>
                    </button>
                    <button
                      type="button"
                      className={`eco-tile-star ${isFav ? "starred" : ""}`}
                      title={
                        isFav
                          ? tr("Eltávolítás a bal oldali sáv kedvenceiből", "Remove from sidebar favorites")
                          : tr("Kedvencelés a bal oldali sávba", "Pin to sidebar favorites")
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavoriteApp(m.app);
                      }}
                    >
                      <Star size={12} fill={isFav ? "#f59e0b" : "none"} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {filteredEcosystem.length > 0 && (
            <>
              <div className="eco-sep" />
              <div className="eco-section-title">
                {tr("SkillPass Ökoszisztéma Munkaterek", "SkillPass Ecosystem Workspaces")}
              </div>
              <div className="eco-list-sites">
                {filteredEcosystem.map((site) => (
                  <button
                    key={site.domain}
                    type="button"
                    className={`eco-site-row ${site.current ? "current" : ""}`}
                    onClick={() => {
                      openExternalBrowserUrl(site.url);
                      setOpen(false);
                    }}
                  >
                    <Globe size={14} />
                    <div className="eco-site-meta">
                      <strong>
                        {"nameHu" in site && "nameEn" in site && site.nameHu && site.nameEn
                          ? tr(site.nameHu, site.nameEn)
                          : site.name}
                      </strong>
                      <span>{site.domain}</span>
                    </div>
                    <span className="pill-badge">
                      {site.current
                        ? tr("Aktív", "Active")
                        : tr(site.tagHu, site.tagEn)}
                    </span>
                    <ExternalLink size={12} style={{ opacity: 0.65 }} />
                  </button>
                ))}
              </div>
            </>
          )}
          {dragGhost && (
            <div
              className="eco-drag-ghost"
              style={{ left: dragGhost.x, top: dragGhost.y }}
            >
              ⇅ {dragGhost.label}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
