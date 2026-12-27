import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CheckCircle2,
  ExternalLink,
  FolderKanban,
  HelpCircle,
  ImagePlus,
  Keyboard,
  LifeBuoy,
  MessageSquarePlus,
  Monitor,
  PenLine,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api, openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CleanPassDiskStatusDto,
  MonitorSnapshotDto,
  ProjectDto,
  ProjectTaskDto,
  SyncDashboardDto,
  TicketDto,
  UpdateStatusDto,
  VolumeInfo,
} from "../types/api";
import { fmtShortcut } from "../utils/platform";
import {
  ensureSupportTicketSubproject,
  formatSupportDiagnosticsMarkdown,
  mapProjectTaskStatusToTicketStatus,
  SUPPORT_ROOT_PROJECT_NAME,
  SUPPORT_SUBPROJECT_NAME,
} from "../utils/supportTicketRouting";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import { KitOptionToggleCard } from "./DesignKit";

interface HelpFaqModalProps {
  authAuthenticated?: boolean;
  authUserLabel?: string;
  activeApp?: string;
  volumes?: VolumeInfo[];
  syncSummary?: SyncDashboardDto | null;
  updateStatus?: UpdateStatusDto | null;
  onOpenSupport: () => void;
  onOpenProjectPass?: (projectId: string, taskId?: string) => void;
  onOpenScreenPass?: () => void;
  onShowToast?: (msg: string) => void;
  onClose: () => void;
}

interface PendingAttachment {
  id: string;
  name: string;
  dataUrl: string;
  source: "screenpass" | "upload";
}

const SHORTCUTS = [
  { key: "F2", hu: "Fájl / mappa gyors átnevezése", en: "Rename selected file / folder" },
  { key: "F3", hu: "Fájl megtekintése (MD, PDF, kép, videó, kód)", en: "View file (MD, PDF, image, video, code)" },
  { key: "F4", hu: "DocPass Pro szerkesztő / IDE megnyitása", en: "Open DocPass Pro editor / IDE" },
  { key: "F5", hu: "Másolás az átellenes panelbe (átnevezéssel is)", en: "Copy to opposite pane (with optional rename)" },
  { key: "F6", hu: "Áthelyezés az átellenes panelbe (átnevezéssel is)", en: "Move to opposite pane (with optional rename)" },
  { key: "F7", hu: "Új mappa létrehozása az aktív panelben", en: "Create new folder in active pane" },
  { key: "F8", hu: "Kijelölt fájlok / mappák törlése", en: "Delete selected files / folders" },
  { key: "Alt+F5", hu: "Becsomagolás ZIP archívumba", en: "Pack selection into ZIP archive" },
  { key: "Alt+F9", hu: "ZIP / TAR.GZ archívum kicsomagolása", en: "Unpack ZIP / TAR.GZ archive" },
  { key: "Ctrl+S", hu: "Fájl mentése a szerkesztőben", en: "Save active document in editor" },
  { key: "Ctrl+F", hu: "Keresés a megnyitott dokumentumban", en: "Find inside open document" },
  { key: "Ctrl+D", hu: "Kedvenc mappák (Hotlist) megnyitása", en: "Open folder Hotlist" },
  { key: "Ctrl+M", hu: "Két mappa összehasonlítása & szinkron", en: "Compare & sync two folders" },
  { key: "Ctrl+Shift+D", hu: "DrivePass meghajtókezelő & leltár", en: "Open DrivePass drive manager" },
  { key: "Ctrl+R", hu: "Aktív panel frissítése", en: "Refresh active pane" },
  { key: "Tab", hu: "Váltás a bal és jobb panel között", en: "Switch between left and right pane" },
  { key: "Space", hu: "Fájl / mappa kijelölése és lépés lefelé", en: "Select / toggle item and advance cursor" },
  { key: "Enter", hu: "Belépés mappába/archívumba vagy megnyitás", en: "Open directory / archive or preview file" },
  { key: "Backspace", hu: "Visszalépés a szülő mappába", en: "Go to parent directory" },
  { key: "Esc", hu: "Aktív párbeszédablak / néző bezárása", en: "Close active modal or viewer" },
];

const FAQ_ITEMS = [
  {
    qHu: "Mi az az „Utólagos BLAKE3 visszaolvasásos ellenőrzés” és miért lassabb vele a másolás?",
    aHu: "Normál (gyors) másoláskor a FilePass egy lépésben számolja a BLAKE3 ellenőrzőösszeget olvasás közben. Ha bekapcsolod a visszaolvasásos ellenőrzést, írás után újra beolvassa a célfájlt a teljes lemezfelületről — ez dupla I/O időbe telik, ezért csak külső USB/hálózati adathordozónál érdemes bekapcsolni.",
    qEn: "What is Post-Copy BLAKE3 Read-Back Verification?",
    aEn: "During normal fast copy, FilePass computes BLAKE3 hashes on-the-fly while reading. Enabling read-back re-reads the entire written file from the destination volume afterwards to verify byte-level storage integrity (2x disk I/O; recommended mainly for external USB drives).",
  },
  {
    qHu: "Hogyan tudok frissíteni vagy egy korábbi verzióra visszaállni (Rollback)?",
    aHu: "Nyisd meg a Beállítások → Frissítések fület. Minden kiadás szekvenciális verziószámmal marad elérhető. Az újabb kiadásnál kattints a „Frissítés letöltése”, egy korábbinál pedig a „Visszaállás erre a verzióra” gombra — a helyi beállításaid és adataid megmaradnak.",
    qEn: "How do I update or roll back to an earlier release?",
    aEn: "Open Settings → Updates. Every release remains available sequentially. Click 'Download Update' for newer releases or 'Roll back to this version' for any previous version — your local settings and files remain intact.",
  },
  {
    qHu: "Hogyan tudok becsomagolni vagy kicsomagolni egy ZIP fájlt?",
    aHu: "Jelöld ki a fájlokat (vagy állj rá a kurzorral), majd nyomd meg az Alt+F5 gombot ZIP létrehozásához. Kicsomagoláshoz válassz ki egy .zip / .tar.gz / .tgz fájlt és nyomd meg az Alt+F9 gombot!",
    qEn: "How do I pack or extract a ZIP archive?",
    aEn: "Select files/folders and press Alt+F5 to compress into the opposite pane. Select any .zip / .tar.gz / .tgz file and press Alt+F9 to extract safely.",
  },
  {
    qHu: "Hova kerülnek a beküldött hibajegyek és hogyan követhetem őket?",
    aHu: "Minden beküldött hibajegy automatikusan a ProjectPass → „Support Ticket Project” → „SkillPass Space app” alprojektjébe kerül a csatolt képernyőképekkel és (ha engedélyezted) a diagnosztikai adatokkal. A Hibajegyeim fülön élőben láthatod a státuszát.",
    qEn: "Where do submitted tickets go and how can I track them?",
    aEn: "Every ticket is automatically routed into ProjectPass → 'Support Ticket Project' → 'SkillPass Space app' with your screenshots and optional diagnostics. Track live status inside My Tickets.",
  },
  {
    qHu: "Mire jók a Munkaterek (Workspaces), a Store és a SkillPass.ID fiókszinkron?",
    aHu: "Minden feladathoz külön munkaterületet hozhatsz létre (saját nyitott mappákkal, témával, nyelvvel és Store appokkal). SkillPass.ID bejelentkezéssel egy gépen több profilt is kezelhetsz, és opcionálisan szinkronizálhatod a konfigurációt több eszközöd között.",
    qEn: "What are Workspaces, Store, and SkillPass.ID sync?",
    aEn: "Create dedicated workspaces with saved folders, theme, language, and pinned modules. Sign in with SkillPass.ID to manage multiple isolated accounts and optionally sync across devices.",
  },
];

const CATEGORIES = [
  { id: "bug", hu: "Hiba / Bug", en: "Bug" },
  { id: "sync", hu: "Szinkron", en: "Sync" },
  { id: "update", hu: "Frissítés", en: "Update" },
  { id: "ux", hu: "Felület / UX", en: "UI / UX" },
  { id: "idea", hu: "Javaslat", en: "Feature" },
];

const PRIORITIES = [
  { id: "normal", hu: "Normál", en: "Normal" },
  { id: "high", hu: "Magas", en: "High" },
  { id: "urgent", hu: "Sürgős", en: "Urgent" },
];

const GB = 1024 ** 3;

export const HelpFaqModal: React.FC<HelpFaqModalProps> = ({
  authAuthenticated,
  authUserLabel,
  activeApp,
  volumes = [],
  syncSummary = null,
  updateStatus = null,
  onOpenSupport,
  onOpenProjectPass,
  onOpenScreenPass,
  onShowToast,
  onClose,
}) => {
  const { bcp47, lang, t, tr, trf } = useI18n();
  const [activeTab, setActiveTab] = useState<"ticket" | "faq" | "shortcuts">("ticket");
  const [ticketSubTab, setTicketSubTab] = useState<"new" | "mine">("new");
  const [query, setQuery] = useState("");

  // Ticket composer state
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("bug");
  const [priority, setPriority] = useState("normal");
  const [description, setDescription] = useState("");
  const [shareDiagnostics, setShareDiagnostics] = useState(true);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitBanner, setSubmitBanner] = useState<{
    projectId: string;
    taskId?: string;
    title: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Live diagnostics & existing tickets
  const [monitorSnap, setMonitorSnap] = useState<MonitorSnapshotDto | null>(null);
  const [diskStatus, setDiskStatus] = useState<CleanPassDiskStatusDto | null>(null);
  const [tickets, setTickets] = useState<TicketDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [supportTasks, setSupportTasks] = useState<Record<string, ProjectTaskDto>>({});
  const [supportProjectId, setSupportProjectId] = useState<string | null>(null);

  const loadTicketData = useCallback(async () => {
    try {
      const [tList, pList] = await Promise.all([
        api.listTickets().catch(() => [] as TicketDto[]),
        api.listProjects().catch(() => [] as ProjectDto[]),
      ]);
      const safeTickets = Array.isArray(tList) ? tList : [];
      const safeProjects = Array.isArray(pList) ? pList : [];
      setTickets(safeTickets);
      setProjects(safeProjects);

      const root = safeProjects.find(
        (p) =>
          p.name.trim().toLowerCase() === SUPPORT_ROOT_PROJECT_NAME.toLowerCase() &&
          !(p.parent_id || "").trim()
      );
      const sub = root
        ? safeProjects.find(
            (p) =>
              p.name.trim().toLowerCase() === SUPPORT_SUBPROJECT_NAME.toLowerCase() &&
              (p.parent_id || "").trim() === root.id
          )
        : undefined;
      if (sub) {
        setSupportProjectId(sub.id);
        const tasks = Array.isArray(sub.tasks) ? sub.tasks : [];
        const map: Record<string, ProjectTaskDto> = {};
        if (Array.isArray(tasks)) {
          for (const tk of tasks) {
            if (tk.source_ref?.startsWith("support_ticket:")) {
              map[tk.source_ref.slice("support_ticket:".length)] = tk;
            }
          }
        }
        setSupportTasks(map);
      }
    } catch {
      // ignore offline load
    }
  }, []);

  useEffect(() => {
    void loadTicketData();
    void api.getMonitorSnapshot().then(setMonitorSnap).catch(() => null);
    void api.getCleanPassDiskStatus().then(setDiskStatus).catch(() => null);
  }, [loadTicketData]);

  const diagnosticsPayload = useMemo(() => {
    const volList =
      volumes.length > 0
        ? volumes.map((v) => ({
            name: v.label || v.uri,
            freeGb: Math.max(0, (v.available_bytes || 0) / GB),
            totalGb: Math.max(0, (v.total_bytes || 0) / GB),
          }))
        : diskStatus
          ? [
              {
                name: diskStatus.mount_path || "System",
                freeGb: Math.max(0, diskStatus.available_bytes / GB),
                totalGb: Math.max(0, diskStatus.total_bytes / GB),
              },
            ]
          : [];
    return {
      appVersion: updateStatus?.current_version || "2.52.1",
      activeModule: activeApp || "dashboard",
      osName: monitorSnap?.os_name,
      osVersion: monitorSnap?.os_version,
      arch: monitorSnap?.arch,
      cpuBrand: monitorSnap?.cpu_brand,
      cpuCores: monitorSnap?.cpu_physical_cores,
      cpuUsagePct: monitorSnap?.cpu_usage_pct,
      ramUsedGb: monitorSnap ? monitorSnap.ram_used_bytes / GB : undefined,
      ramTotalGb: monitorSnap ? monitorSnap.ram_total_bytes / GB : undefined,
      gpu: monitorSnap?.metal_or_gpu,
      thermalC: monitorSnap?.thermal_celsius,
      onlinePeers: syncSummary?.peers?.filter((p) => p.online).length,
      totalPeers: syncSummary?.peers?.length,
      updateLatestVersion: updateStatus?.latest_version,
      updateAvailable: updateStatus?.update_available,
      volumes: volList,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
    };
  }, [activeApp, diskStatus, monitorSnap, syncSummary, updateStatus, volumes]);

  const diagnosticsMarkdown = useMemo(
    () => formatSupportDiagnosticsMarkdown(diagnosticsPayload),
    [diagnosticsPayload]
  );

  const filteredFaq = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (it) =>
        it.qHu.toLowerCase().includes(q) ||
        it.aHu.toLowerCase().includes(q) ||
        it.qEn.toLowerCase().includes(q) ||
        it.aEn.toLowerCase().includes(q)
    );
  }, [query]);

  const filteredShortcuts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUTS;
    return SHORTCUTS.filter(
      (s) =>
        s.key.toLowerCase().includes(q) ||
        s.hu.toLowerCase().includes(q) ||
        s.en.toLowerCase().includes(q)
    );
  }, [query]);

  const handleCaptureScreen = async () => {
    setCapturing(true);
    setFormError(null);
    try {
      const res = await api.screenPassCapture({ mode: "display", display_index: 0 });
      const first = res.captures?.[0];
      if (!first?.data_url) {
        setFormError(
          tr("Nem sikerült képernyőképet készíteni.", "Could not capture a screenshot.")
        );
        return;
      }
      setAttachments((prev) => [
        ...prev.slice(0, 4),
        {
          id: `cap-${Date.now()}`,
          name: first.name || `screenshot-${Date.now()}.png`,
          dataUrl: first.data_url,
          source: "screenpass",
        },
      ]);
      onShowToast?.(tr("Képernyőkép csatolva a tickethez!", "Screenshot attached to ticket!"));
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : tr("ScreenPass képernyőkép hiba.", "ScreenPass capture failed.")
      );
    } finally {
      setCapturing(false);
    }
  };

  const handlePickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, 5 - attachments.length);
    Array.from(files)
      .slice(0, remaining)
      .forEach((file) => {
        if (!file.type.startsWith("image/") || file.size > 8 * 1024 * 1024) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            setAttachments((prev) => [
              ...prev.slice(0, 4),
              {
                id: `upl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                name: file.name || "attachment.png",
                dataUrl: reader.result as string,
                source: "upload",
              },
            ]);
          }
        };
        reader.readAsDataURL(file);
      });
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError(tr("Add meg a hibajegy rövid címét.", "Please enter a short ticket title."));
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const savedAttachments: Array<{ name: string; uri: string; kind: string }> = [];
      for (const att of attachments) {
        try {
          const saved = await api.screenPassSave({
            filename: att.name.endsWith(".png") || att.name.endsWith(".jpg") || att.name.endsWith(".webp")
              ? att.name
              : `${att.name}.png`,
            base64_data: att.dataUrl,
          });
          savedAttachments.push({
            name: att.name,
            uri: saved.local_uri,
            kind: att.source === "screenpass" ? "screenpass_ticket" : "image_attachment",
          });
        } catch {
          // keep submitting even if a single attachment cannot save locally
        }
      }

      const fullBodyParts = [
        description.trim(),
        savedAttachments.length > 0
          ? `${tr("Csatolt képek:", "Attached screenshots:")}\n${savedAttachments.map((a) => `- ${a.name}: ${a.uri}`).join("\n")}`
          : "",
        shareDiagnostics ? diagnosticsMarkdown : "",
      ].filter(Boolean);
      const fullBody = fullBodyParts.join("\n\n");

      const createdTicket = await api.createTicket({
        title: title.trim(),
        category,
        priority,
        body: fullBody,
      });

      const { subProject } = await ensureSupportTicketSubproject(projects, api.createProject);
      const reporterTag = authUserLabel ? ` (${authUserLabel})` : "";
      const createdTask = await api.createProjectTask(subProject.id, {
        title: `[${category.toUpperCase()}] ${title.trim()}`,
        description: `${fullBody}${reporterTag ? `\n\n**Beküldő:** ${reporterTag}` : ""}`,
        priority,
        attachments: savedAttachments,
        source_ref: `support_ticket:${createdTicket.id}`,
      });

      setSubmitBanner({
        projectId: subProject.id,
        taskId: createdTask.id,
        title: createdTicket.title,
      });
      setTitle("");
      setDescription("");
      setAttachments([]);
      setTicketSubTab("mine");
      await loadTicketData();
      onShowToast?.(
        tr(
          "Hibajegy rögzítve a ProjectPass → Support Ticket Project → SkillPass Space app mappába!",
          "Ticket created inside ProjectPass → Support Ticket Project → SkillPass Space app!"
        )
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const statusMeta = (st: "open" | "in_progress" | "resolved") => {
    if (st === "resolved") return { cls: "ok", label: tr("Megoldva", "Resolved") };
    if (st === "in_progress") return { cls: "warn", label: tr("Folyamatban", "In progress") };
    return { cls: "", label: tr("Beérkezett", "Open") };
  };

  return (
    <div className="modal-backdrop">
      <div
        className="modal-card sp-help-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("help.title")}
        data-testid="help-support-modal"
      >
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span className="sp-kit-icon-badge sm" style={{ background: "rgba(37,99,235,0.12)", color: "#2563eb" }}>
              <HelpCircle size={14} />
            </span>
            <h3 className="truncate" style={{ margin: 0 }}>
              {tr("Súgó & Hibajegy Központ", "Help & Support Ticket Center")}
            </h3>
          </div>
          <button
            className="icon-btn"
            data-testid="help-close-btn"
            onClick={onClose}
            aria-label={t("about.close")}
          >
            <X size={16} />
          </button>
        </div>

        <div className="sp-help-tabs">
          <button
            type="button"
            className={`btn-sm ${activeTab === "ticket" ? "primary" : ""}`}
            data-testid="help-tab-ticket"
            onClick={() => setActiveTab("ticket")}
          >
            <LifeBuoy size={13} />
            <span>{tr("Hibajegy & Támogatás", "Support Tickets")}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${activeTab === "faq" ? "primary" : ""}`}
            data-testid="help-tab-faq"
            onClick={() => setActiveTab("faq")}
          >
            <HelpCircle size={13} />
            <span>{trf("Gyakori kérdések ({0})", "FAQ ({0})", [filteredFaq.length])}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${activeTab === "shortcuts" ? "primary" : ""}`}
            data-testid="help-tab-shortcuts"
            onClick={() => setActiveTab("shortcuts")}
          >
            <Keyboard size={13} />
            <span>{trf("Gyorsbillentyűk ({0})", "Shortcuts ({0})", [filteredShortcuts.length])}</span>
          </button>
        </div>

        {activeTab === "ticket" ? (
          <div className="settings-body sp-help-ticket-body">
            <div className="sp-help-hero">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <FolderKanban size={15} color="#2563eb" />
                  <strong>
                    {tr(
                      "Közvetlen út: ProjectPass → Support Ticket Project → SkillPass Space app",
                      "Direct route: ProjectPass → Support Ticket Project → SkillPass Space app"
                    )}
                  </strong>
                </div>
                <p className="muted-sm" style={{ margin: "4px 0 0" }}>
                  {tr(
                    "Helyi hibajegy-napló (a saját ProjectPass mappádba mentve). Hivatalos ügyfélszolgálati bejelentéshez, fogyasztói panaszhoz (Fgytv. 17/A. §) vagy GDPR kérelemhez használd a közvetlen beküldést.",
                    "Local ticket log (saved to your own ProjectPass workspace). For official support tickets, consumer complaints, or GDPR requests, use direct submission below."
                  )}
                </p>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                  <a
                    className="btn-xs primary"
                    href={`https://skillpass.id/${lang}/account/tickets/add`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={11} />
                    <span>{tr("Közvetlen beküldés (skillpass.id)", "Submit directly (skillpass.id)")}</span>
                  </a>
                  <a className="btn-xs" href="mailto:support@skillpass.id">
                    <span>support@skillpass.id</span>
                  </a>
                </div>
              </div>
              <div className="seg-group" style={{ flexShrink: 0 }}>
                <button
                  type="button"
                  className={ticketSubTab === "new" ? "active" : ""}
                  data-testid="help-subtab-new"
                  onClick={() => setTicketSubTab("new")}
                >
                  {tr("Új hibajegy", "New ticket")}
                </button>
                <button
                  type="button"
                  className={ticketSubTab === "mine" ? "active" : ""}
                  data-testid="help-subtab-mine"
                  onClick={() => {
                    setTicketSubTab("mine");
                    void loadTicketData();
                  }}
                >
                  {trf("Hibajegyeim ({0})", "My tickets ({0})", [tickets.length])}
                </button>
              </div>
            </div>

            {submitBanner && (
              <div className="sp-help-success-banner" data-testid="help-ticket-success">
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <CheckCircle2 size={16} color="#059669" />
                  <span className="truncate">
                    {trf(
                      "Helyi naplóba mentve: „{0}” → Support Ticket Project / SkillPass Space app",
                      "Saved to local log: “{0}” → Support Ticket Project / SkillPass Space app",
                      [submitBanner.title]
                    )}
                  </span>
                </div>
                {onOpenProjectPass && (
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={() => onOpenProjectPass(submitBanner.projectId, submitBanner.taskId)}
                  >
                    <ExternalLink size={11} />
                    <span>{tr("Megnyitás ProjectPass-ban", "Open in ProjectPass")}</span>
                  </button>
                )}
              </div>
            )}

            {ticketSubTab === "new" ? (
              <form className="sp-help-form" onSubmit={handleSubmitTicket}>
                <div className="sp-help-row-wrap">
                  <div className="sp-help-chip-group">
                    <span className="sp-field-label" style={{ marginBottom: 0 }}>
                      {tr("Kategória", "Category")}
                    </span>
                    <div className="sp-help-chips">
                      {CATEGORIES.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className={`btn-xs ${category === c.id ? "primary" : ""}`}
                          onClick={() => setCategory(c.id)}
                        >
                          {tr(c.hu, c.en)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="sp-help-chip-group">
                    <span className="sp-field-label" style={{ marginBottom: 0 }}>
                      {tr("Prioritás", "Priority")}
                    </span>
                    <div className="sp-help-chips">
                      {PRIORITIES.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`btn-xs ${priority === p.id ? "primary" : ""}`}
                          onClick={() => setPriority(p.id)}
                        >
                          {tr(p.hu, p.en)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <label className="sp-help-field">
                  <span className="sp-field-label">{tr("Rövid cím", "Short title")}</span>
                  <input
                    type="text"
                    required
                    data-testid="help-ticket-title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={tr(
                      "Pl. Távoli frissítés nem indult el a Mac Studión",
                      "e.g. Remote update did not start on Mac Studio"
                    )}
                  />
                </label>

                <label className="sp-help-field">
                  <span className="sp-field-label">
                    {tr("Mi történt? (részletes leírás)", "What happened? (details)")}
                  </span>
                  <textarea
                    rows={3}
                    data-testid="help-ticket-desc"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={tr(
                      "Írd le a lépéseket, mit vártál és mit láttál helyette…",
                      "Describe the steps, what you expected, and what happened instead…"
                    )}
                  />
                </label>

                {/* ScreenPass & Image Attachments */}
                <div className="sp-help-attach-card">
                  <div className="sp-help-attach-head">
                    <strong style={{ fontSize: 12.5 }}>
                      {tr("Képernyőképek & mellékletek", "Screenshots & attachments")} ({attachments.length}/5)
                    </strong>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-xs primary"
                        disabled={capturing || attachments.length >= 5}
                        onClick={() => void handleCaptureScreen()}
                      >
                        <Camera size={12} />
                        <span>
                          {capturing
                            ? tr("Készítés…", "Capturing…")
                            : tr("Képernyőkép most (ScreenPass)", "Capture Screenshot")}
                        </span>
                      </button>
                      {onOpenScreenPass && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={onOpenScreenPass}
                        >
                          <PenLine size={12} />
                          <span>{tr("Szerkesztés ScreenPass-ben", "Annotate in ScreenPass")}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        disabled={attachments.length >= 5}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <ImagePlus size={12} />
                        <span>{tr("Kép csatolása", "Attach image")}</span>
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        style={{ display: "none" }}
                        onChange={(e) => {
                          handlePickFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </div>
                  </div>
                  {attachments.length > 0 && (
                    <div className="sp-help-thumbs">
                      {attachments.map((att) => (
                        <div key={att.id} className="sp-help-thumb">
                          <img src={att.dataUrl} alt={att.name} />
                          <button
                            type="button"
                            className="sp-help-thumb-del"
                            onClick={() =>
                              setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                            }
                            aria-label={tr("Törlés", "Remove")}
                          >
                            <Trash2 size={11} />
                          </button>
                          <span className="truncate">{att.name}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Opt-In Machine & Storage Diagnostics */}
                <div data-testid="help-diagnostics-card">
                  <KitOptionToggleCard
                    checked={shareDiagnostics}
                    onChange={setShareDiagnostics}
                    icon={<Monitor size={15} />}
                    iconBg="rgba(16,185,129,0.12)"
                    iconColor="#059669"
                    title={tr(
                      "Hozzájárulok a számítógépem technikai adatainak és tárhely-állapotának megosztásához",
                      "Share my computer diagnostics and storage capacity with support"
                    )}
                    description={tr(
                      "OS, verzió, CPU/RAM/GPU és szabad lemezterület — jelszavak és fájltartalmak nélkül.",
                      "OS, version, CPU/RAM/GPU, and free disk space — never passwords or file contents."
                    )}
                  />
                  {shareDiagnostics && (
                    <div style={{ marginTop: 8 }}>
                      <div className="sp-help-diag-badges">
                        <span className="pill-badge">
                          <ShieldCheck size={11} /> v{diagnosticsPayload.appVersion.replace(/^v+/i, "")}
                        </span>
                        {diagnosticsPayload.osName && (
                          <span className="pill-badge">
                            {diagnosticsPayload.osName} {diagnosticsPayload.arch || ""}
                          </span>
                        )}
                        {typeof diagnosticsPayload.ramTotalGb === "number" && diagnosticsPayload.ramTotalGb > 0 && (
                          <span className="pill-badge">
                            RAM {(diagnosticsPayload.ramUsedGb || 0).toFixed(1)}/{diagnosticsPayload.ramTotalGb.toFixed(0)} GB
                          </span>
                        )}
                        {diagnosticsPayload.volumes.slice(0, 2).map((v) => (
                          <span key={v.name} className="pill-badge">
                            {v.name}: {v.freeGb.toFixed(0)}/{v.totalGb.toFixed(0)} GB
                          </span>
                        ))}
                      </div>
                      <AdvancedDisclosure
                        title={tr("Elküldött adatok előnézete", "Preview diagnostics payload")}
                      >
                        <pre className="sp-help-diag-pre">{diagnosticsMarkdown}</pre>
                      </AdvancedDisclosure>
                    </div>
                  )}
                </div>

                {formError && (
                  <div className="sp-help-error">{formError}</div>
                )}

                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button
                    type="submit"
                    className="btn-primary"
                    data-testid="help-ticket-submit"
                    disabled={submitting || !title.trim()}
                  >
                    <Send size={13} />
                    <span>
                      {submitting
                        ? tr("Beküldés…", "Submitting…")
                        : tr("Hibajegy beküldése", "Submit Ticket")}
                    </span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="sp-help-ticket-list" data-testid="help-ticket-list">
                {tickets.length === 0 ? (
                  <div className="faq-card">
                    <strong>{tr("Még nincs beküldött hibajegyed", "No submitted tickets yet")}</strong>
                    <p>
                      {tr(
                        "Válts az „Új hibajegy” fülre, csatolj képernyőképet és küldd be közvetlenül a Support Ticket Project-be.",
                        "Switch to New ticket to attach screenshots and send directly to Support Ticket Project."
                      )}
                    </p>
                  </div>
                ) : (
                  tickets.map((tk) => {
                    const linked = supportTasks[tk.id];
                    const mappedStatus = mapProjectTaskStatusToTicketStatus(
                      linked?.status || tk.status
                    );
                    const meta = statusMeta(mappedStatus);
                    const attCount = linked?.attachments?.length || 0;
                    const hasDiag =
                      (tk.body || "").includes("Technical Diagnostics") ||
                      (tk.body || "").includes("Technikai diagnosztika");
                    return (
                      <div key={tk.id} className="sp-help-ticket-card">
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                          <strong style={{ minWidth: 0 }}>{tk.title}</strong>
                          <span className={`pill-badge ${meta.cls}`}>{meta.label}</span>
                        </div>
                        <div className="muted-sm" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                          <span>#{tk.category}</span>
                          <span>· {new Date(tk.created_at_ms).toLocaleString(bcp47)}</span>
                          {attCount > 0 && (
                            <span className="pill-badge">
                              <Camera size={10} /> {attCount} {tr("kép", "img")}
                            </span>
                          )}
                          {hasDiag && (
                            <span className="pill-badge ok">
                              <ShieldCheck size={10} /> {tr("Diagnosztika", "Diagnostics")}
                            </span>
                          )}
                        </div>
                        {onOpenProjectPass && supportProjectId && (
                          <div style={{ display: "flex", justifyContent: "flex-end" }}>
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => onOpenProjectPass(supportProjectId, linked?.id)}
                            >
                              <ExternalLink size={11} />
                              <span>{tr("Megnyitás ProjectPass-ban", "Open in ProjectPass")}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <div style={{ marginBottom: 10, flexShrink: 0 }}>
              <input
                type="search"
                className="filter-input"
                style={{ width: "100%" }}
                placeholder={t("help.search_ph")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="settings-body">
              {activeTab === "faq" ? (
                <div className="faq-list">
                  {filteredFaq.length === 0 ? (
                    <div className="faq-card">
                      <strong>{tr("Nincs találat a keresésre", "No matching FAQ entries")}</strong>
                      <p>
                        {tr("Próbálj más kulcsszót, vagy válts a Gyorsbillentyűk fülre.", "Try another keyword or switch to the Keyboard Shortcuts tab.")}
                      </p>
                    </div>
                  ) : (
                    filteredFaq.map((it, idx) => (
                      <div key={idx} className="faq-card">
                        <strong>{tr(it.qHu, it.qEn)}</strong>
                        <p>{tr(it.aHu, it.aEn)}</p>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div className="shortcut-grid-2col">
                  {filteredShortcuts.map((s) => (
                    <div key={s.key} className="shortcut-row">
                      <kbd>{fmtShortcut(s.key)}</kbd>
                      <span>{tr(s.hu, s.en)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        <div className="modal-footer">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button className="btn-sm" onClick={onOpenSupport}>
              <LifeBuoy size={13} /> {tr("Rendszer diagnosztika", "System diagnostics")}
            </button>
            <button
              className="btn-sm"
              onClick={() =>
                openExternalBrowserUrl(
                  authAuthenticated
                    ? `https://skillpass.id/${lang}/account/tickets/add`
                    : "https://github.com/superskiller/skillpass-space/issues/new"
                )
              }
            >
              <MessageSquarePlus size={13} />{" "}
              {authAuthenticated
                ? tr("Hibajegy (SkillPass.ID)", "Open Ticket (SkillPass.ID)")
                : tr("Visszajelzés (GitHub)", "Feedback (GitHub)")}
            </button>
          </div>
          <button className="btn-sm primary" onClick={onClose}>
            {t("about.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
