import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Cloud,
  Download,
  FileSignature,
  FolderKanban,
  FolderOpen,
  HardDrive,
  Laptop,
  Plus,
  RefreshCw,
  ShieldCheck,
  StickyNote,
} from "lucide-react";
import { api, isMobileStoreBuild } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { localizeBuiltinProjectName, localizeBuiltinWorkspaceName } from "../i18n/builtinNames";
import { AppIconBadge } from "../utils/appIcons";
import { readCachedSovereignty } from "../utils/sovereignty";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { KitCard, KitCategoryFilterBar, KitTruncate } from "./DesignKit";
import { normalizeProjectBoards } from "./KanbanBoardEditorModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import type { SettingsTab } from "./SettingsModal";
import type {
  DriveSummaryDto,
  NoteDto,
  ProjectDto,
  ProjectTaskDto,
  SignPassEnvelopeSummaryDto,
  SkillPassSessionStatusDto,
  SpaceAppId,
  SyncDashboardDto,
  UpdateStatusDto,
  VolumeInfo,
  WorkspaceDto,
} from "../types/api";

interface DashboardViewProps {
  isMobile?: boolean;
  activeWorkspace: WorkspaceDto | null;
  workspaces: WorkspaceDto[];
  authStatus: SkillPassSessionStatusDto | null;
  syncSummary: SyncDashboardDto | null;
  volumes: VolumeInfo[];
  updateStatus: UpdateStatusDto | null;
  quickUpdateBusy?: boolean;
  quickUpdatePercent?: number | null;
  onQuickRestartUpdate?: () => void;
  onSelectApp: (app: SpaceAppId) => void;
  onOpenProject: (projectId?: string, taskId?: string) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenSignPassEnvelope?: (envelopeId: string) => void;
  onShowToast?: (msg: string) => void;
}

interface DashboardCache {
  projects: ProjectDto[];
  notes: NoteDto[];
  drives: DriveSummaryDto[];
  signpass: SignPassEnvelopeSummaryDto[];
  channelCount: number;
  loadedAtMs: number;
}

interface ProjectMetrics {
  project: ProjectDto;
  totalTasks: number;
  doneTasks: number;
  inProgressTasks: number;
  todoTasks: number;
  overdueTasks: number;
  urgentTasks: number;
  completionPct: number;
  isProjectOverdue: boolean;
  needsAttention: boolean;
}

interface AttentionItem {
  id: string;
  kind: "overdue_task" | "overdue_project" | "urgent_task" | "pending_sign";
  title: string;
  subtitle: string;
  badgeLabel: string;
  badgeTone: "danger" | "warn";
  dueDate?: string;
  onOpen: () => void;
}

interface OpenTaskRow {
  task: ProjectTaskDto;
  projectName: string;
  projectColor: string;
  isOverdue: boolean;
  isUrgent: boolean;
  statusKind: "todo" | "in_progress" | "review";
}

function fmtCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** idx;
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function parseDueDayMs(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed.length === 10 ? `${trimmed}T23:59:59` : trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function classifyTaskColumn(
  status: string,
  doneSet: Set<string>,
  inProgSet: Set<string>,
  reviewSet: Set<string>
): "done" | "in_progress" | "review" | "todo" {
  const s = (status || "").toLowerCase();
  if (doneSet.has(s) || s === "done" || s === "completed" || s === "closed") return "done";
  if (reviewSet.has(s) || s.includes("review")) return "review";
  if (inProgSet.has(s) || s.includes("progress") || s === "doing" || s === "active") {
    return "in_progress";
  }
  return "todo";
}

const CACHE_KEY = "dashboard_v1";

export const DashboardView: React.FC<DashboardViewProps> = ({
  isMobile = false,
  activeWorkspace,
  workspaces,
  authStatus,
  syncSummary,
  volumes,
  updateStatus,
  quickUpdateBusy = false,
  quickUpdatePercent = null,
  onQuickRestartUpdate,
  onSelectApp,
  onOpenProject,
  onOpenSettings,
  onOpenSignPassEnvelope,
  onShowToast,
}) => {
  const { lang, tr, trf } = useI18n();
  const initialCache = useMemo(() => readViewCache<DashboardCache>(CACHE_KEY), []);

  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [notes, setNotes] = useState<NoteDto[]>(() => initialCache?.notes ?? []);
  const [drives, setDrives] = useState<DriveSummaryDto[]>(() => initialCache?.drives ?? []);
  const [signpass, setSignpass] = useState<SignPassEnvelopeSummaryDto[]>(
    () => initialCache?.signpass ?? []
  );
  const [channelCount, setChannelCount] = useState<number>(
    () => initialCache?.channelCount ?? 0
  );
  const [loadedAtMs, setLoadedAtMs] = useState<number>(() => initialCache?.loadedAtMs ?? 0);
  const [loading, setLoading] = useState<boolean>(!initialCache);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [projectFilter, setProjectFilter] = useState<"all" | "active" | "attention">("all");
  const [showAllProjects, setShowAllProjects] = useState<boolean>(false);
  const [showAllAttention, setShowAllAttention] = useState<boolean>(false);
  const [highlightAttention, setHighlightAttention] = useState<boolean>(false);

  const attentionSectionRef = useRef<HTMLDivElement | null>(null);
  const projectsSectionRef = useRef<HTMLElement | null>(null);
  const openTasksSectionRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const sovMode = readCachedSovereignty().mode;
  const storeMobileRestricted = isMobileStoreBuild();

  const loadAll = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      else if (!hasCacheRef.current) setLoading(true);
      try {
        const [prjs, nts, drvs, chs, sigs] = await Promise.all([
          api.listProjects().catch(() => [] as ProjectDto[]),
          api.listNotes().catch(() => [] as NoteDto[]),
          api.drivesList().catch(() => [] as DriveSummaryDto[]),
          api.listTalkChannels().catch(() => []),
          api.signpassSummary().catch(() => [] as SignPassEnvelopeSummaryDto[]),
        ]);
        const now = Date.now();
        setProjects(prjs);
        setNotes(nts);
        setDrives(drvs);
        setChannelCount(chs.length);
        setSignpass(sigs);
        setLoadedAtMs(now);
        hasCacheRef.current = true;
        writeViewCache<DashboardCache>(CACHE_KEY, {
          projects: prjs,
          notes: nts,
          drives: drvs,
          signpass: sigs,
          channelCount: chs.length,
          loadedAtMs: now,
        });
        if (manual && onShowToast) {
          onShowToast(tr("Áttekintés frissítve", "Dashboard refreshed"));
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onShowToast, tr]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channels: BroadcastChannel[] = [];
    for (const name of [
      "skillpass-dashboard-sync",
      "skillpass-projects-sync",
      "skillpass-notes-sync",
    ]) {
      try {
        const bc = new BroadcastChannel(name);
        bc.onmessage = () => {
          void loadAll(false);
        };
        channels.push(bc);
      } catch {
        // BroadcastChannel unavailable
      }
    }
    return () => {
      for (const bc of channels) bc.close();
    };
  }, [loadAll]);

  const nowMs = Date.now();

  const projectMetrics = useMemo<ProjectMetrics[]>(() => {
    return projects.map((prj) => {
      const boards = normalizeProjectBoards(prj.boards, lang);
      const doneSet = new Set<string>(["done"]);
      const inProgSet = new Set<string>(["in_progress"]);
      const reviewSet = new Set<string>(["review"]);
      for (const b of boards) {
        for (const c of b.columns) {
          const cid = (c.id || "").toLowerCase();
          if (c.is_done) doneSet.add(cid);
          else if (cid.includes("review")) reviewSet.add(cid);
          else if (cid.includes("progress") || cid === "doing") inProgSet.add(cid);
        }
      }
      const tasks = prj.tasks ?? [];
      let doneTasks = 0;
      let inProgressTasks = 0;
      let todoTasks = 0;
      let overdueTasks = 0;
      let urgentTasks = 0;
      for (const tk of tasks) {
        const kind = classifyTaskColumn(tk.status, doneSet, inProgSet, reviewSet);
        if (kind === "done") {
          doneTasks++;
          continue;
        }
        if (kind === "in_progress" || kind === "review") inProgressTasks++;
        else todoTasks++;
        const dueMs = parseDueDayMs(tk.due_date);
        if (dueMs !== null && dueMs < nowMs) overdueTasks++;
        const pr = (tk.priority || "").toLowerCase();
        if (pr === "urgent" || pr === "high") urgentTasks++;
      }
      const totalTasks = tasks.length;
      const completionPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
      const prjDueMs = parseDueDayMs(prj.due_date);
      const isProjectOverdue =
        prj.status !== "archived" &&
        prjDueMs !== null &&
        prjDueMs < nowMs &&
        (totalTasks === 0 || doneTasks < totalTasks);
      const needsAttention =
        prj.status !== "archived" && (isProjectOverdue || overdueTasks > 0 || urgentTasks > 0);
      return {
        project: prj,
        totalTasks,
        doneTasks,
        inProgressTasks,
        todoTasks,
        overdueTasks,
        urgentTasks,
        completionPct,
        isProjectOverdue,
        needsAttention,
      };
    });
  }, [projects, lang, nowMs]);

  const attentionItems = useMemo<AttentionItem[]>(() => {
    const items: AttentionItem[] = [];
    for (const m of projectMetrics) {
      if (m.project.status === "archived") continue;
      if (m.isProjectOverdue) {
        items.push({
          id: `prj:${m.project.id}`,
          kind: "overdue_project",
          title: localizeBuiltinProjectName(m.project.name, tr),
          subtitle: [m.project.client_name, m.project.owner_name].filter(Boolean).join(" · ") || tr("Projekt", "Project"),
          badgeLabel: tr("Lejárt projekt", "Overdue project"),
          badgeTone: "danger",
          dueDate: m.project.due_date || undefined,
          onOpen: () => onOpenProject(m.project.id),
        });
      }
      const boards = normalizeProjectBoards(m.project.boards, lang);
      const doneSet = new Set<string>(["done"]);
      const inProgSet = new Set<string>(["in_progress"]);
      const reviewSet = new Set<string>(["review"]);
      for (const b of boards) {
        for (const c of b.columns) {
          const cid = (c.id || "").toLowerCase();
          if (c.is_done) doneSet.add(cid);
          else if (cid.includes("review")) reviewSet.add(cid);
          else if (cid.includes("progress") || cid === "doing") inProgSet.add(cid);
        }
      }
      for (const tk of m.project.tasks ?? []) {
        const kind = classifyTaskColumn(tk.status, doneSet, inProgSet, reviewSet);
        if (kind === "done") continue;
        const dueMs = parseDueDayMs(tk.due_date);
        const isOverdue = dueMs !== null && dueMs < nowMs;
        const pr = (tk.priority || "").toLowerCase();
        const isUrgent = pr === "urgent" || pr === "high";
        if (!isOverdue && !isUrgent) continue;
        items.push({
          id: `task:${tk.id}`,
          kind: isOverdue ? "overdue_task" : "urgent_task",
          title: tk.title,
          subtitle: tk.assignee
            ? `${localizeBuiltinProjectName(m.project.name, tr)} · ${tk.assignee}`
            : localizeBuiltinProjectName(m.project.name, tr),
          badgeLabel: isOverdue
            ? tr("Lejárt feladat", "Overdue task")
            : pr === "urgent"
              ? tr("Sürgős", "Urgent")
              : tr("Magas prioritás", "High priority"),
          badgeTone: isOverdue ? "danger" : "warn",
          dueDate: tk.due_date || undefined,
          onOpen: () => onOpenProject(m.project.id, tk.id),
        });
      }
    }
    const pendingSign = signpass.filter((s) =>
      ["sent", "in_progress", "partially_signed", "ready_for_review"].includes(s.status)
    );
    for (const env of pendingSign) {
      items.push({
        id: `sign:${env.id}`,
        kind: "pending_sign",
        title: env.title,
        subtitle: trf("{0}/{1} aláírva", "{0}/{1} signed", [env.signed_count, env.total_signers]),
        badgeLabel: tr("Aláírásra vár", "Pending sign"),
        badgeTone: "warn",
        onOpen: () =>
          onOpenSignPassEnvelope ? onOpenSignPassEnvelope(env.id) : onSelectApp("signpass"),
      });
    }
    const rank = (k: AttentionItem["kind"]) => {
      switch (k) {
        case "overdue_task":
          return 0;
        case "overdue_project":
          return 1;
        case "urgent_task":
          return 2;
        case "pending_sign":
          return 3;
      }
    };
    items.sort((a, b) => rank(a.kind) - rank(b.kind));
    return items;
  }, [projectMetrics, signpass, lang, nowMs, tr, trf, onOpenProject, onOpenSignPassEnvelope, onSelectApp]);

  const displayedAttention = showAllAttention ? attentionItems : attentionItems.slice(0, 5);

  const kpis = useMemo(() => {
    const active = projectMetrics.filter((m) => m.project.status !== "archived");
    const totalTasks = active.reduce((s, m) => s + m.totalTasks, 0);
    const doneTasks = active.reduce((s, m) => s + m.doneTasks, 0);
    const inProgressTasks = active.reduce((s, m) => s + m.inProgressTasks, 0);
    const openTasks = Math.max(0, totalTasks - doneTasks);
    const overdueCount = attentionItems.filter(
      (i) => i.kind === "overdue_task" || i.kind === "overdue_project"
    ).length;
    const urgentCount = attentionItems.filter((i) => i.kind === "urgent_task").length;
    const pendingSignCount = attentionItems.filter((i) => i.kind === "pending_sign").length;
    const completionPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
    const avgProgress =
      active.length > 0
        ? Math.round(active.reduce((s, m) => s + m.completionPct, 0) / active.length)
        : 0;
    const pendingSign = signpass.filter((s) =>
      ["sent", "in_progress", "partially_signed", "ready_for_review"].includes(s.status)
    );
    return {
      activeProjects: active.length,
      totalProjects: projectMetrics.length,
      totalTasks,
      doneTasks,
      inProgressTasks,
      openTasks,
      overdueCount,
      urgentCount,
      completionPct,
      avgProgress,
      pendingSignCount,
      pendingSignItems: pendingSign.slice(0, 2),
      attentionCount: attentionItems.length,
    };
  }, [projectMetrics, signpass, attentionItems]);

  const jumpToProjects = (filter: "all" | "active" | "attention") => {
    setProjectFilter(filter);
    projectsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const jumpToAttention = () => {
    if (attentionItems.length === 0) {
      jumpToProjects("all");
      return;
    }
    setProjectFilter("attention");
    attentionSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setHighlightAttention(true);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightAttention(false);
    }, 1800);
  };

  const jumpToOpenTasks = () => {
    if (kpis.openTasks === 0) {
      onOpenProject(undefined);
      return;
    }
    openTasksSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const filteredProjects = useMemo(() => {
    const base =
      projectFilter === "active"
        ? projectMetrics.filter((m) => m.project.status === "active")
        : projectFilter === "attention"
          ? projectMetrics.filter((m) => m.needsAttention)
          : projectMetrics;
    return [...base].sort((a, b) => {
      if (a.needsAttention !== b.needsAttention) return a.needsAttention ? -1 : 1;
      if (a.project.status === "archived" && b.project.status !== "archived") return 1;
      if (b.project.status === "archived" && a.project.status !== "archived") return -1;
      return (b.project.updated_at_ms || 0) - (a.project.updated_at_ms || 0);
    });
  }, [projectMetrics, projectFilter]);

  const displayedProjects = showAllProjects ? filteredProjects : filteredProjects.slice(0, 6);

  const openTaskRows = useMemo<OpenTaskRow[]>(() => {
    const rows: OpenTaskRow[] = [];
    for (const m of projectMetrics) {
      if (m.project.status === "archived") continue;
      const boards = normalizeProjectBoards(m.project.boards, lang);
      const doneSet = new Set<string>(["done"]);
      const inProgSet = new Set<string>(["in_progress"]);
      const reviewSet = new Set<string>(["review"]);
      for (const b of boards) {
        for (const c of b.columns) {
          const cid = (c.id || "").toLowerCase();
          if (c.is_done) doneSet.add(cid);
          else if (cid.includes("review")) reviewSet.add(cid);
          else if (cid.includes("progress") || cid === "doing") inProgSet.add(cid);
        }
      }
      for (const tk of m.project.tasks ?? []) {
        const kind = classifyTaskColumn(tk.status, doneSet, inProgSet, reviewSet);
        if (kind === "done") continue;
        const dueMs = parseDueDayMs(tk.due_date);
        const isOverdue = dueMs !== null && dueMs < nowMs;
        const pr = (tk.priority || "").toLowerCase();
        const isUrgent = pr === "urgent" || pr === "high";
        rows.push({
          task: tk,
          projectName: localizeBuiltinProjectName(m.project.name, tr),
          projectColor: m.project.color || "#2563eb",
          isOverdue,
          isUrgent,
          statusKind: kind,
        });
      }
    }
    rows.sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
      if (a.isUrgent !== b.isUrgent) return a.isUrgent ? -1 : 1;
      const rank = (k: OpenTaskRow["statusKind"]) => (k === "review" ? 0 : k === "in_progress" ? 1 : 2);
      if (rank(a.statusKind) !== rank(b.statusKind)) return rank(a.statusKind) - rank(b.statusKind);
      return (b.task.updated_at_ms || 0) - (a.task.updated_at_ms || 0);
    });
    return rows.slice(0, 8);
  }, [projectMetrics, lang, nowMs]);

  const recentNotes = useMemo(() => {
    return [...notes]
      .filter((n) => !n.archived)
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.updated_at_ms || b.created_at_ms || 0) - (a.updated_at_ms || a.created_at_ms || 0);
      })
      .slice(0, 4);
  }, [notes]);

  const primaryVol = volumes[0] ?? null;
  const volTotal = primaryVol?.total_bytes ?? 0;
  const volFree = primaryVol?.available_bytes ?? 0;
  const volUsed = Math.max(0, volTotal - volFree);
  const volUsedPct = volTotal > 0 ? Math.min(100, Math.round((volUsed / volTotal) * 100)) : 0;

  const onlinePeers = syncSummary ? syncSummary.peers.filter((p) => p.online).length : 0;
  const totalPeers = syncSummary?.peers.length ?? 0;
  const hasNewUpdate = Boolean(!storeMobileRestricted && updateStatus?.update_available);
  const activeNotesCount = notes.filter((n) => !n.archived).length;
  const userName = authStatus?.user?.name?.split(" ")[0] || "";

  const quickApps: Array<{ id: SpaceAppId; name: string; desc: string }> = [
    {
      id: "filepass",
      name: "FilePass",
      desc: tr("Kétpaneles helyi, felhős és P2P fájlkezelő.", "Dual-pane local, cloud & P2P file commander."),
    },
    {
      id: "projectpass",
      name: "ProjectPass",
      desc: tr("Projektek, Kanban feladatok és mappák.", "Projects, Kanban tasks and linked folders."),
    },
    {
      id: "notespass",
      name: "NotesPass",
      desc: tr("Gyors jegyzetek, checklistek és mappák.", "Quick notes, checklists and folders."),
    },
    {
      id: "drives",
      name: "DrivePass",
      desc: tr("Fizikai meghajtók és 3-2-1 mentés.", "Physical drives and 3-2-1 backup status."),
    },
    {
      id: "talkpass",
      name: "TalkPass",
      desc: tr("Csapatcsevegés, szobák és hívások.", "Team chat, rooms and P2P calls."),
    },
    {
      id: "editpass",
      name: "EditPass",
      desc: tr("Markdown, JSON és kódstúdió.", "Markdown, JSON and code editor studio."),
    },
    {
      id: "signpass",
      name: "SignPass",
      desc: tr("Digitális aláírás és szerződések.", "Digital signing and contract workflows."),
    },
    {
      id: "monitorpass",
      name: "MonitorPass",
      desc: tr("Gépek, CPU/RAM/GPU és sebesség.", "Machines, CPU/RAM/GPU and network speed."),
    },
  ];

  const statusLabel = (s: string) => {
    switch (s) {
      case "active":
        return tr("Aktív", "Active");
      case "paused":
        return tr("Szüneteltetve", "Paused");
      case "archived":
        return tr("Archiválva", "Archived");
      default:
        return s;
    }
  };

  if (loading && !hasCacheRef.current) {
    return (
      <div className="dash-view">
        <div className="dash-scroll">
          <ModuleSkeleton variant="dashboard" />
        </div>
      </div>
    );
  }

  return (
    <div className="dash-view" data-testid="dashboard-view">
      <div className="dash-scroll">
        {/* Header */}
        <div className="dash-header">
          <div className="dash-header-left">
            <span className="dash-eyebrow">
              {activeWorkspace?.name ? localizeBuiltinWorkspaceName(activeWorkspace.name, tr) : "SkillPass Space"}
              {loadedAtMs > 0
                ? ` · ${tr("Frissítve:", "Updated:")} ${new Date(loadedAtMs).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : ""}
            </span>
            <h1 className="dash-title">
              {userName
                ? trf("Üdvözlünk, {0}", "Welcome, {0}", [userName])
                : tr("Áttekintés", "Dashboard Overview")}
            </h1>
            <p className="dash-subtitle">
              {tr(
                "Projektek állapota, nyitott feladatok, meghajtók és szinkron — egy helyen.",
                "Live project progress, open tasks, drives and sync health — all in one view."
              )}
            </p>
          </div>
          <div className="dash-header-actions">
            <button
              type="button"
              className="btn-sm"
              disabled={refreshing}
              onClick={() => void loadAll(true)}
            >
              <RefreshCw size={13} className={refreshing ? "spin" : ""} />
              <span>{tr("Frissítés", "Refresh")}</span>
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => onSelectApp("notespass")}
            >
              <StickyNote size={13} />
              <span>{tr("Jegyzet", "New Note")}</span>
            </button>
            <button
              type="button"
              className="btn-sm primary"
              onClick={() => onOpenProject(undefined)}
            >
              <Plus size={13} />
              <span>{tr("ProjectPass", "ProjectPass")}</span>
            </button>
          </div>
        </div>

        {/* New Update Alert Banner */}
        {hasNewUpdate && updateStatus?.latest_version && (
          <KitCard accentColor="#ef4444" padding="12px 16px">
            <div className="dash-update-banner">
              <div className="dash-update-main">
                <span
                  className="sp-kit-icon-badge"
                  style={{ background: "rgba(239, 68, 68, 0.12)", color: "#dc2626" }}
                >
                  <Download size={16} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
                    {trf("Új SkillPass Space verzió érhető el: {0}", "New SkillPass Space version available: {0}", [
                      updateStatus.latest_version,
                    ])}
                  </div>
                  <div className="muted-sm">
                    {updateStatus.staged_version === updateStatus.latest_version
                      ? tr(
                          "A frissítőcsomag letöltve és SHA-256 ellenőrizve — 1 kattintással újraindítható.",
                          "Update package is downloaded & SHA-256 verified — ready for 1-click restart."
                        )
                      : trf(
                          "Jelenlegi verzió: v{0}. Kattints a frissítés indításához.",
                          "Current version: v{0}. Click to install the update.",
                          [updateStatus.current_version]
                        )}
                  </div>
                </div>
              </div>
              <div className="dash-update-actions">
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => onOpenSettings("updates")}
                >
                  {tr("Változások", "Details")}
                </button>
                {onQuickRestartUpdate && (
                  <button
                    type="button"
                    className="btn-sm primary"
                    disabled={quickUpdateBusy}
                    onClick={onQuickRestartUpdate}
                  >
                    {quickUpdateBusy ? (
                      <>
                        <RefreshCw size={13} className="spin" />
                        <span>
                          {typeof quickUpdatePercent === "number" && quickUpdatePercent > 0
                            ? `${Math.round(quickUpdatePercent)}%`
                            : tr("Frissítés…", "Updating…")}
                        </span>
                      </>
                    ) : (
                      <>
                        <Download size={13} />
                        <span>{tr("Frissítés most", "Update now")}</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </KitCard>
        )}

        {/* Sync & Workspace Status Strip */}
        <KitCard accentColor={sovMode === "local_only" ? "#64748b" : "#10b981"} padding="14px 16px">
          <div className="dash-sync-strip">
            <div className="dash-sync-main">
              <span
                className="sp-kit-icon-badge"
                style={{
                  background:
                    sovMode === "local_only"
                      ? "rgba(100, 116, 139, 0.14)"
                      : "rgba(16, 185, 129, 0.12)",
                  color: sovMode === "local_only" ? "#475569" : "#059669",
                }}
              >
                {sovMode === "local_only" ? <ShieldCheck size={17} /> : <CheckCircle2 size={17} />}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="dash-sync-title-row">
                  <strong style={{ fontSize: 13.5 }}>
                    {sovMode === "local_only"
                      ? tr("Offline / Air-Gapped mód aktív", "Offline / Air-Gapped mode active")
                      : authStatus?.authenticated
                        ? tr("SkillPass Space csatlakoztatva", "SkillPass Space connected")
                        : tr("Helyi szuverén munkatér aktív", "Local sovereign workspace active")}
                  </strong>
                  <span className={`dash-badge ${sovMode === "local_only" ? "warn" : "ok"}`}>
                    {sovMode === "local_only"
                      ? tr("0 külső forgalom", "0 external traffic")
                      : totalPeers > 0
                        ? `${onlinePeers}/${totalPeers} ${tr("gép online", "peers online")}`
                        : tr("EU szuverén", "EU sovereign")}
                  </span>
                </div>
                <div className="muted-sm" style={{ marginTop: 2 }}>
                  {trf(
                    "{0} munkatér · {1} projekt ({2} feladat) · {3} meghajtó · {4} TalkPass szoba · {5} jegyzet",
                    "{0} workspaces · {1} projects ({2} tasks) · {3} drives · {4} TalkPass rooms · {5} notes",
                    [
                      workspaces.length || 1,
                      kpis.totalProjects,
                      kpis.totalTasks,
                      drives.length,
                      channelCount,
                      activeNotesCount,
                    ]
                  )}
                </div>
              </div>
            </div>
            <div className="dash-sync-actions">
              <button
                type="button"
                className="btn-sm"
                onClick={() => onSelectApp("sync")}
              >
                <Cloud size={13} />
                <span>{tr("Szinkron", "Sync")}</span>
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => onSelectApp("filepass")}
              >
                <HardDrive size={13} />
                <span>{"FilePass"}</span>
              </button>
            </div>
          </div>
        </KitCard>

        {/* Project Health KPIs */}
        <div className="dash-kpi-grid">
          <KitCard
            interactive
            accentColor="#4f46e5"
            padding="14px 16px"
            role="button"
            tabIndex={0}
            onClick={() => jumpToProjects("active")}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                jumpToProjects("active");
              }
            }}
          >
            <div className="dash-kpi-card">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">{tr("Aktív projektek", "Active projects")}</span>
                <FolderKanban size={15} color="#4f46e5" />
              </div>
              <div className="dash-kpi-value">{kpis.activeProjects}</div>
              <div className="dash-progress-track">
                <div
                  className="dash-progress-fill"
                  style={{ width: `${kpis.avgProgress}%`, background: "#4f46e5" }}
                />
              </div>
              <div className="dash-kpi-sub">
                {trf("Átlagos haladás: {0}%", "Avg progress: {0}%", [kpis.avgProgress])}
              </div>
            </div>
          </KitCard>

          <KitCard
            interactive
            accentColor="#2563eb"
            padding="14px 16px"
            role="button"
            tabIndex={0}
            onClick={jumpToOpenTasks}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                jumpToOpenTasks();
              }
            }}
          >
            <div className="dash-kpi-card">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">{tr("Folyamatban", "In progress")}</span>
                <Activity size={15} color="#2563eb" />
              </div>
              <div className="dash-kpi-value">{kpis.inProgressTasks}</div>
              <div className="dash-kpi-sub">
                {trf("Összes nyitott feladat: {0}", "Total open tasks: {0}", [kpis.openTasks])}
              </div>
            </div>
          </KitCard>

          <KitCard
            interactive
            accentColor="#10b981"
            padding="14px 16px"
            role="button"
            tabIndex={0}
            onClick={() => onOpenProject(undefined)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenProject(undefined);
              }
            }}
          >
            <div className="dash-kpi-card">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">{tr("Elkészült", "Completed")}</span>
                <CheckCircle2 size={15} color="#10b981" />
              </div>
              <div className="dash-kpi-value">{kpis.doneTasks}</div>
              <div className="dash-progress-track">
                <div
                  className="dash-progress-fill"
                  style={{ width: `${kpis.completionPct}%`, background: "#10b981" }}
                />
              </div>
              <div className="dash-kpi-sub">
                {trf("{0}% kész ({1} / {2})", "{0}% done ({1} / {2})", [
                  kpis.completionPct,
                  kpis.doneTasks,
                  kpis.totalTasks,
                ])}
              </div>
            </div>
          </KitCard>

          <KitCard
            interactive
            accentColor={kpis.overdueCount > 0 ? "#ef4444" : kpis.attentionCount > 0 ? "#f59e0b" : "#10b981"}
            padding="14px 16px"
            role="button"
            tabIndex={0}
            data-testid="dashboard-attention-kpi"
            onClick={jumpToAttention}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                jumpToAttention();
              }
            }}
          >
            <div className="dash-kpi-card">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">{tr("Figyelmet kér", "Needs attention")}</span>
                <AlertTriangle
                  size={15}
                  color={kpis.overdueCount > 0 ? "#ef4444" : kpis.attentionCount > 0 ? "#f59e0b" : "#10b981"}
                />
              </div>
              <div className="dash-kpi-value">{kpis.attentionCount}</div>
              <div className="dash-kpi-sub">
                {trf("{0} lejárt · {1} sürgős · {2} aláírás", "{0} overdue · {1} urgent · {2} to sign", [
                  kpis.overdueCount,
                  kpis.urgentCount,
                  kpis.pendingSignCount,
                ])}
              </div>
              {kpis.attentionCount > 0 && (
                <div
                  className="dash-kpi-action"
                  style={{ color: kpis.overdueCount > 0 ? "#dc2626" : "#b45309" }}
                >
                  <span>{tr("Megtekintés", "View items")}</span>
                  <ArrowRight size={12} />
                </div>
              )}
            </div>
          </KitCard>
        </div>

        {/* Clickable Needs Attention Breakdown Panel */}
        {attentionItems.length > 0 && (
          <div ref={attentionSectionRef} data-testid="dashboard-attention-panel">
            <KitCard
              accentColor={kpis.overdueCount > 0 ? "#ef4444" : "#f59e0b"}
              padding="14px 16px"
              className={highlightAttention ? "dash-attention-highlight" : undefined}
            >
              <div className="dash-panel-card">
                <div className="dash-panel-head">
                  <div className="dash-panel-title">
                    <AlertTriangle
                      size={15}
                      color={kpis.overdueCount > 0 ? "#ef4444" : "#f59e0b"}
                    />
                    <span>{tr("Figyelmet kér", "Needs attention")}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className={`dash-badge ${kpis.overdueCount > 0 ? "danger" : "warn"}`}>
                      {attentionItems.length}
                    </span>
                    {kpis.overdueCount > 0 || kpis.urgentCount > 0 ? (
                      <button
                        type="button"
                        className="dash-link-btn"
                        onClick={() => onOpenProject(undefined)}
                      >
                        <span>{"ProjectPass"}</span>
                        <ArrowRight size={12} />
                      </button>
                    ) : null}
                    {kpis.pendingSignCount > 0 ? (
                      <button
                        type="button"
                        className="dash-link-btn"
                        onClick={() => onSelectApp("signpass")}
                      >
                        <span>{"SignPass"}</span>
                        <ArrowRight size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="dash-row-list">
                  {displayedAttention.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="dash-list-row"
                      onClick={item.onOpen}
                    >
                      <div className="dash-list-row-left">
                        {item.kind === "pending_sign" ? (
                          <FileSignature size={14} color="#7c3aed" style={{ flexShrink: 0 }} />
                        ) : item.badgeTone === "danger" ? (
                          <Clock size={14} color="#dc2626" style={{ flexShrink: 0 }} />
                        ) : (
                          <AlertTriangle size={14} color="#d97706" style={{ flexShrink: 0 }} />
                        )}
                        <div className="dash-list-row-text">
                          <div className="dash-list-row-title">
                            <KitTruncate text={item.title} />
                          </div>
                          <div className="dash-list-row-sub">
                            <KitTruncate text={item.subtitle} />
                          </div>
                        </div>
                      </div>
                      <div className="dash-list-row-right">
                        {item.dueDate && !isMobile ? (
                          <span className="muted-sm">{item.dueDate}</span>
                        ) : null}
                        <span className={`dash-badge ${item.badgeTone}`}>
                          {item.badgeLabel}
                        </span>
                        <ArrowRight size={13} color="var(--muted)" style={{ flexShrink: 0 }} />
                      </div>
                    </button>
                  ))}
                </div>

                {attentionItems.length > 5 && (
                  <div className="dash-panel-foot" style={{ justifyContent: "center" }}>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setShowAllAttention((v) => !v)}
                    >
                      {showAllAttention
                        ? tr("Kevesebb mutatása", "Show fewer")
                        : trf("Összes mutatása ({0})", "Show all ({0})", [attentionItems.length])}
                    </button>
                  </div>
                )}
              </div>
            </KitCard>
          </div>
        )}

        {/* Projects Status Grid */}
        <section ref={projectsSectionRef} className="dash-section">
          <div className="dash-section-head">
            <div className="dash-section-title-group">
              <h2 className="dash-section-title">{tr("Projektek állapota", "Project status")}</h2>
              <KitCategoryFilterBar
                value={projectFilter}
                onChange={setProjectFilter}
                options={[
                  { id: "all", label: tr("Összes", "All"), count: projectMetrics.length },
                  {
                    id: "active",
                    label: tr("Aktív", "Active"),
                    count: projectMetrics.filter((m) => m.project.status === "active").length,
                  },
                  {
                    id: "attention",
                    label: tr("Figyelmet kér", "Attention"),
                    count: projectMetrics.filter((m) => m.needsAttention).length,
                  },
                ]}
              />
            </div>
            <button
              type="button"
              className="dash-link-btn"
              onClick={() => onOpenProject(undefined)}
            >
              <span>{tr("ProjectPass megnyitása", "Open ProjectPass")}</span>
              <ArrowRight size={13} />
            </button>
          </div>

          {displayedProjects.length === 0 ? (
            <KitCard accentColor="#cbd5e1" padding="20px 16px">
              <div className="dash-empty">
                <FolderKanban size={24} />
                <div>
                  {projectFilter === "attention"
                    ? tr("Nincs figyelmet igénylő projekt — minden rendben halad.", "No projects need attention right now — everything is on track.")
                    : tr("Még nincs létrehozott projekt ebben a munkatérben.", "No projects created yet in this workspace.")}
                </div>
                {projectFilter === "all" && (
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => onOpenProject(undefined)}
                  >
                    <Plus size={13} />
                    <span>{tr("Első projekt létrehozása", "Create first project")}</span>
                  </button>
                )}
              </div>
            </KitCard>
          ) : (
            <>
              <div className="dash-projects-grid">
                {displayedProjects.map((m) => {
                  const accent = m.project.color || "#2563eb";
                  const metaLine = [m.project.client_name, m.project.owner_name]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <KitCard
                      key={m.project.id}
                      interactive
                      accentColor={accent}
                      padding="14px 16px"
                      onClick={() => onOpenProject(m.project.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onOpenProject(m.project.id);
                        }
                      }}
                    >
                      <div className="dash-project-card">
                        <div className="dash-project-head">
                          <div className="dash-project-name">
                            <KitTruncate text={localizeBuiltinProjectName(m.project.name, tr)} />
                          </div>
                          <div className="dash-project-badges">
                            {m.overdueTasks > 0 || m.isProjectOverdue ? (
                              <span className="dash-badge danger">
                                {tr("Lejárt", "Overdue")}
                              </span>
                            ) : m.urgentTasks > 0 ? (
                              <span className="dash-badge warn">
                                {tr("Sürgős", "Urgent")}
                              </span>
                            ) : null}
                            <span
                              className={`dash-badge ${
                                m.project.status === "active"
                                  ? "ok"
                                  : m.project.status === "paused"
                                    ? "warn"
                                    : ""
                              }`}
                            >
                              {statusLabel(m.project.status)}
                            </span>
                          </div>
                        </div>

                        <div>
                          <div className="dash-project-progress-row">
                            <span>
                              {trf("{0} / {1} feladat kész", "{0} / {1} tasks done", [
                                m.doneTasks,
                                m.totalTasks,
                              ])}
                            </span>
                            <strong style={{ color: "var(--text)" }}>
                              {m.completionPct}%
                            </strong>
                          </div>
                          <div className="dash-progress-track" style={{ marginTop: 5 }}>
                            <div
                              className="dash-progress-fill"
                              style={{ width: `${m.completionPct}%`, background: accent }}
                            />
                          </div>
                        </div>

                        <div className="dash-project-stats">
                          <span className="dash-project-stat">
                            <span className="dash-project-stat-dot" style={{ background: "#94a3b8" }} />
                            <span>
                              {m.todoTasks} {tr("teendő", "todo")}
                            </span>
                          </span>
                          <span className="dash-project-stat">
                            <span className="dash-project-stat-dot" style={{ background: "#2563eb" }} />
                            <span>
                              {m.inProgressTasks} {tr("folyamatban", "active")}
                            </span>
                          </span>
                          <span className="dash-project-stat">
                            <span className="dash-project-stat-dot" style={{ background: "#10b981" }} />
                            <span>
                              {m.doneTasks} {tr("kész", "done")}
                            </span>
                          </span>
                        </div>

                        <div className="dash-project-foot">
                          <span className="dash-project-meta-item" style={{ flex: 1 }}>
                            <KitTruncate text={metaLine || tr("Nincs kijelölt felelős", "No owner assigned")} />
                          </span>
                          {m.project.due_date ? (
                            <span
                              className="dash-project-meta-item"
                              style={{
                                flexShrink: 0,
                                color: m.isProjectOverdue ? "#dc2626" : "var(--muted)",
                                fontWeight: m.isProjectOverdue ? 700 : 500,
                              }}
                            >
                              <Calendar size={11} />
                              <span>{m.project.due_date}</span>
                            </span>
                          ) : (m.project.folders?.length ?? 0) > 0 ? (
                            <span className="dash-project-meta-item" style={{ flexShrink: 0 }}>
                              <FolderOpen size={11} />
                              <span>{m.project.folders.length}</span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </KitCard>
                  );
                })}
              </div>

              {filteredProjects.length > 6 && (
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setShowAllProjects((v) => !v)}
                  >
                    {showAllProjects
                      ? tr("Kevesebb projekt mutatása", "Show fewer projects")
                      : trf("Összes projekt mutatása ({0})", "Show all projects ({0})", [
                          filteredProjects.length,
                        ])}
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {/* Two-Column Live Snapshot */}
        <div className="dash-two-col">
          {/* Open Tasks */}
          <div ref={openTasksSectionRef} style={{ minWidth: 0 }}>
          <KitCard accentColor="#2563eb" padding="14px 16px">
            <div className="dash-panel-card">
              <div className="dash-panel-head">
                <div className="dash-panel-title">
                  <FolderKanban size={15} color="#2563eb" />
                  <span>{tr("Nyitott ProjectPass feladatok", "Open ProjectPass tasks")}</span>
                </div>
                <span className="dash-badge info">
                  {trf("{0} nyitott · {1} kész", "{0} open · {1} done", [
                    kpis.openTasks,
                    kpis.doneTasks,
                  ])}
                </span>
              </div>

              {openTaskRows.length === 0 ? (
                <div className="dash-empty">
                  <CheckCircle2 size={20} color="#10b981" />
                  <span>{tr("Nincs nyitott feladat.", "No open tasks.")}</span>
                </div>
              ) : (
                <div className="dash-row-list">
                  {openTaskRows.map((row) => (
                    <button
                      key={row.task.id}
                      type="button"
                      className="dash-list-row"
                      onClick={() => onOpenProject(row.task.project_id, row.task.id)}
                    >
                      <div className="dash-list-row-left">
                        <span
                          className="dash-project-stat-dot"
                          style={{ background: row.projectColor, width: 8, height: 8 }}
                        />
                        <div className="dash-list-row-text">
                          <div className="dash-list-row-title">
                            <KitTruncate text={row.task.title} />
                          </div>
                          <div className="dash-list-row-sub">
                            <KitTruncate
                              text={
                                row.task.assignee
                                  ? `${row.projectName} · ${row.task.assignee}`
                                  : row.projectName
                              }
                            />
                          </div>
                        </div>
                      </div>
                      <div className="dash-list-row-right">
                        {row.isOverdue ? (
                          <span className="dash-badge danger">
                            <Clock size={10} />
                            <span>{row.task.due_date}</span>
                          </span>
                        ) : row.task.due_date && !isMobile ? (
                          <span className="muted-sm">{row.task.due_date}</span>
                        ) : null}
                        <span
                          className={`dash-badge ${
                            row.statusKind === "review"
                              ? "warn"
                              : row.statusKind === "in_progress"
                                ? "info"
                                : ""
                          }`}
                        >
                          {row.statusKind === "review"
                            ? tr("Ellenőrzés", "Review")
                            : row.statusKind === "in_progress"
                              ? tr("Folyamatban", "In progress")
                              : tr("Teendő", "Todo")}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <div className="dash-panel-foot">
                <button
                  type="button"
                  className="dash-link-btn"
                  onClick={() => onOpenProject(undefined)}
                >
                  <span>{tr("Kanban tábla megnyitása", "Open Kanban board")}</span>
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>
          </KitCard>
          </div>

          {/* Right Stacked Cards */}
          <div className="dash-col-stack">
            {/* Drives & Machines */}
            <KitCard accentColor="#0891b2" padding="14px 16px">
              <div className="dash-panel-card">
                <div className="dash-panel-head">
                  <div className="dash-panel-title">
                    <Laptop size={15} color="#0891b2" />
                    <span>{tr("Gépek & Meghajtók", "Machines & Drives")}</span>
                  </div>
                  <span className="dash-badge">
                    {trf("{0} meghajtó", "{0} drives", [drives.length])}
                  </span>
                </div>

                {primaryVol && volTotal > 0 ? (
                  <div>
                    <div className="dash-storage-stat">
                      <span className="dash-storage-big">
                        {fmtCompactBytes(volFree)} {tr("szabad", "free")}
                      </span>
                      <span className="muted-sm">
                        {fmtCompactBytes(volUsed)} / {fmtCompactBytes(volTotal)} ({volUsedPct}%)
                      </span>
                    </div>
                    <div className="dash-progress-track" style={{ marginTop: 6 }}>
                      <div
                        className="dash-progress-fill"
                        style={{
                          width: `${volUsedPct}%`,
                          background: volUsedPct > 90 ? "#ef4444" : volUsedPct > 75 ? "#f59e0b" : "#0891b2",
                        }}
                      />
                    </div>
                    <div className="muted-sm" style={{ marginTop: 4 }}>
                      <KitTruncate text={primaryVol.label} />
                    </div>
                  </div>
                ) : (
                  <div className="muted-sm">
                    {tr("Nincs csatolt helyi kötet információ.", "No local volume details available.")}
                  </div>
                )}

                {syncSummary && syncSummary.peers.length > 0 && (
                  <div className="dash-peer-chips">
                    {syncSummary.peers.slice(0, 5).map((peer) => (
                      <span key={peer.endpoint_id} className="dash-peer-chip">
                        <span
                          className="dash-peer-dot"
                          style={{ background: peer.online ? "#10b981" : "#94a3b8" }}
                        />
                        <KitTruncate text={peer.device_name || peer.short_id} />
                      </span>
                    ))}
                  </div>
                )}

                <div className="dash-panel-foot">
                  <button
                    type="button"
                    className="dash-link-btn"
                    onClick={() => onSelectApp("drives")}
                  >
                    <span>{"DrivePass"}</span>
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="dash-link-btn"
                    onClick={() => onSelectApp("monitorpass")}
                  >
                    <span>{"MonitorPass"}</span>
                    <ArrowRight size={13} />
                  </button>
                </div>
              </div>
            </KitCard>

            {/* Notes & SignPass */}
            <KitCard accentColor="#d97706" padding="14px 16px">
              <div className="dash-panel-card">
                <div className="dash-panel-head">
                  <div className="dash-panel-title">
                    <StickyNote size={15} color="#d97706" />
                    <span>{tr("Jegyzetek & Aláírások", "Notes & Signatures")}</span>
                  </div>
                  {kpis.pendingSignCount > 0 && (
                    <span className="dash-badge warn">
                      <FileSignature size={10} />
                      <span>
                        {kpis.pendingSignCount} {tr("aláírásra vár", "pending sign")}
                      </span>
                    </span>
                  )}
                </div>

                {recentNotes.length === 0 && kpis.pendingSignItems.length === 0 ? (
                  <div className="muted-sm">
                    {tr("Még nincs rögzített jegyzet vagy folyamatban lévő aláírás.", "No recent notes or pending signatures yet.")}
                  </div>
                ) : (
                  <div className="dash-row-list">
                    {kpis.pendingSignItems.map((env) => (
                      <button
                        key={env.id}
                        type="button"
                        className="dash-list-row"
                        onClick={() =>
                          onOpenSignPassEnvelope
                            ? onOpenSignPassEnvelope(env.id)
                            : onSelectApp("signpass")
                        }
                      >
                        <div className="dash-list-row-left">
                          <FileSignature size={13} color="#7c3aed" style={{ flexShrink: 0 }} />
                          <div className="dash-list-row-text">
                            <div className="dash-list-row-title">
                              <KitTruncate text={env.title} />
                            </div>
                            <div className="dash-list-row-sub">
                              {trf("{0}/{1} aláírva", "{0}/{1} signed", [
                                env.signed_count,
                                env.total_signers,
                              ])}
                            </div>
                          </div>
                        </div>
                        <span className="dash-badge warn">{"SignPass"}</span>
                      </button>
                    ))}
                    {recentNotes.map((note) => (
                      <button
                        key={note.id}
                        type="button"
                        className="dash-list-row"
                        onClick={() => onSelectApp("notespass")}
                      >
                        <div className="dash-list-row-left">
                          <StickyNote size={13} color="#d97706" style={{ flexShrink: 0 }} />
                          <div className="dash-list-row-text">
                            <div className="dash-list-row-title">
                              <KitTruncate text={note.title || tr("Névtelen jegyzet", "Untitled note")} />
                            </div>
                            {note.body && (
                              <div className="dash-list-row-sub">
                                <KitTruncate text={note.body.replace(/\s+/g, " ").trim()} />
                              </div>
                            )}
                          </div>
                        </div>
                        {note.pinned && (
                          <span className="dash-badge warn">{tr("Kitűzve", "Pinned")}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <div className="dash-panel-foot">
                  <button
                    type="button"
                    className="dash-link-btn"
                    onClick={() => onSelectApp("notespass")}
                  >
                    <span>{"NotesPass"}</span>
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="dash-link-btn"
                    onClick={() => onSelectApp("signpass")}
                  >
                    <span>{"SignPass"}</span>
                    <ArrowRight size={13} />
                  </button>
                </div>
              </div>
            </KitCard>
          </div>
        </div>

        {/* Quick Access Grid */}
        <section className="dash-section">
          <div className="dash-section-head">
            <h2 className="dash-section-title">{tr("Gyors elérés", "Quick access")}</h2>
          </div>
          <div className="dash-quick-grid">
            {quickApps.map((item) => (
              <KitCard
                key={item.id}
                interactive
                padding="12px 14px"
                onClick={() => onSelectApp(item.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectApp(item.id);
                  }
                }}
              >
                <div className="dash-quick-card">
                  <AppIconBadge appId={item.id} size="md" />
                  <div className="dash-quick-text">
                    <div className="dash-quick-name">{item.name}</div>
                    <div className="dash-quick-desc">{item.desc}</div>
                  </div>
                </div>
              </KitCard>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
