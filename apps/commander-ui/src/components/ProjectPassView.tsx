import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localizeBuiltinProjectName } from "../i18n/builtinNames";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Brain,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Circle,
  Cloud,
  Columns3,
  Disc3,
  Edit3,
  ExternalLink,
  FilePlus2,
  FileSignature,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitBranch,
  LayoutGrid,
  LayoutList,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Table,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import {
  api,
  type ProjectImportWizardResultDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  AgentApprovalRequestDto,
  AgentDto,
  AgentSessionDto,
  ContactDto,
  DriveSummaryDto,
  KanbanBoardDto,
  NoteDto,
  ProjectDto,
  ProjectTaskDto,
  ProjectTaskEscalationDto,
  SignPassEnvelopeSummaryDto,
  VolumeInfo,
} from "../types/api";
import { SharedMarkdownPreview } from "../utils/markdown";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { InteractiveDecisionCard, notifyEscalationsChanged } from "./InteractiveDecisionCard";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { FolderPickerModal } from "./FolderPickerModal";
import {
  BOARD_TEMPLATES,
  DEPARTMENT_PRESETS,
  KanbanBoardEditorModal,
  departmentLabel,
  instantiateBoardFromTemplate,
  normalizeProjectBoards,
} from "./KanbanBoardEditorModal";
import { TaskDetailModal, type TaskDetailSavePayload } from "./TaskDetailModal";

export interface PendingProjectAttachment {
  name: string;
  uri: string;
  isDir?: boolean;
  contentPreview?: string;
}

interface ProjectPassViewProps {
  isMobile?: boolean;
  pendingAttachment?: PendingProjectAttachment | null;
  onClearPendingAttachment?: () => void;
  initialProjectId?: string | null;
  initialTaskId?: string | null;
  onConsumeInitialTask?: () => void;
  activeLocalUri?: string;
  onOpenUriInFilePass: (uri: string) => void;
  onOpenUriInEditPass?: (uri: string, name: string) => void;
  onOpenTalkPass?: () => void;
  onOpenBrainPass?: () => void;
  onOpenSignPassEnvelope?: (envelopeId: string) => void;
  onSyncProjectsNow?: () => Promise<{ ok: boolean; error?: string }>;
  onShowToast: (msg: string) => void;
}

const COLORS = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#db2777", "#0891b2"];

function getDoneColSet(prj: ProjectDto, lang: string): Set<string> {
  const boards = normalizeProjectBoards(prj.boards, lang);
  const doneIds = boards.flatMap((b) =>
    b.columns.filter((c) => c.is_done).map((c) => c.id)
  );
  return new Set(doneIds.length > 0 ? doneIds : ["done"]);
}

export const ProjectPassView: React.FC<ProjectPassViewProps> = ({
  isMobile = false,
  pendingAttachment,
  onClearPendingAttachment,
  initialProjectId,
  initialTaskId,
  onConsumeInitialTask,
  activeLocalUri,
  onOpenUriInFilePass,
  onOpenUriInEditPass,
  onOpenTalkPass,
  onOpenBrainPass,
  onOpenSignPassEnvelope,
  onSyncProjectsNow,
  onShowToast,
}) => {
  const { lang, t, tr, trf } = useI18n();
  const isHu = lang === "hu";

  const initialCache = useMemo(
    () =>
      readViewCache<{
        projects: ProjectDto[];
        projectNotes: NoteDto[];
        contacts: ContactDto[];
        drives: DriveSummaryDto[];
        volumes: VolumeInfo[];
        agents: AgentDto[];
        agentSessions: AgentSessionDto[];
        pendingApprovals: AgentApprovalRequestDto[];
      }>("projectpass_v1"),
    []
  );
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [projectNotes, setProjectNotes] = useState<NoteDto[]>(() => initialCache?.projectNotes ?? []);
  const [contacts, setContacts] = useState<ContactDto[]>(() => initialCache?.contacts ?? []);
  const [drives, setDrives] = useState<DriveSummaryDto[]>(() => initialCache?.drives ?? []);
  const [volumes, setVolumes] = useState<VolumeInfo[]>(() => initialCache?.volumes ?? []);
  const [agents, setAgents] = useState<AgentDto[]>(() => initialCache?.agents ?? []);
  const [agentSessions, setAgentSessions] = useState<AgentSessionDto[]>(
    () => initialCache?.agentSessions ?? []
  );
  const [pendingApprovals, setPendingApprovals] = useState<AgentApprovalRequestDto[]>(
    () => initialCache?.pendingApprovals ?? []
  );
  const [escalations, setEscalations] = useState<ProjectTaskEscalationDto[]>([]);
  const [taskAssigneeKind, setTaskAssigneeKind] = useState<"human" | "agent">("human");
  const [taskExecutorAgentId, setTaskExecutorAgentId] = useState("");
  const [signpassSummaries, setSignpassSummaries] = useState<Record<string, SignPassEnvelopeSummaryDto>>({});
  const [agentSelectId, setAgentSelectId] = useState(() => initialCache?.agents?.[0]?.id ?? "");
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentTitle, setAgentTitle] = useState("");
  const [agentExecLive, setAgentExecLive] = useState(true);
  const [agentBusy, setAgentBusy] = useState(false);
  const [ingestDrafts, setIngestDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(!initialCache);
  const [syncingProjects, setSyncingProjects] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(
    () => initialProjectId || initialCache?.projects?.[0]?.id || ""
  );
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const selectedIdRef = useRef<string>(selectedId);
  selectedIdRef.current = selectedId;
  const agentSelectIdRef = useRef<string>(agentSelectId);
  agentSelectIdRef.current = agentSelectId;
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"tasks" | "subprojects" | "overview" | "folders" | "agents">("tasks");
  const [taskLayout, setTaskLayout] = useState<"kanban" | "list" | "table" | "timeline">("kanban");

  // Multi-board & Kanban customization state
  const [activeBoardByProject, setActiveBoardByProject] = useState<Record<string, string>>({});
  const [boardEditorState, setBoardEditorState] = useState<{
    open: boolean;
    board: KanbanBoardDto | null;
  }>({ open: false, board: null });
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);

  // Sidebar hierarchy expand/collapse + Subproject composer
  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});
  const [subName, setSubName] = useState("");
  const [subDept, setSubDept] = useState("finance");
  const [subColor, setSubColor] = useState("#059669");
  const [subTplId, setSubTplId] = useState("finance");

  // Task filters & Popup modal
  const [taskSearch, setTaskSearch] = useState("");
  const [filterAssignee, setFilterAssignee] = useState("all");
  const [filterPrio, setFilterPrio] = useState("all");
  const [taskModalState, setTaskModalState] = useState<{
    open: boolean;
    task: ProjectTaskDto | null;
    defaultStatus?: string;
  }>({ open: false, task: null });

  // Quick-add task bar
  const [taskTitle, setTaskTitle] = useState("");
  const [taskPriority, setTaskPriority] = useState<"low" | "medium" | "high" | "urgent">("medium");
  const [taskAssignee, setTaskAssignee] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(
    initialProjectId ? "detail" : "list"
  );
  const [mobileShowExtras, setMobileShowExtras] = useState(false);
  const [mobileDueOpen, setMobileDueOpen] = useState(false);

  // New project / subproject sidebar form
  const [showNewProject, setShowNewProject] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newClient, setNewClient] = useState("");
  const [newDue, setNewDue] = useState("");
  const [newColor, setNewColor] = useState(COLORS[0]);
  const [newTags, setNewTags] = useState("");
  const [newParentId, setNewParentId] = useState("");
  const [newDepartment, setNewDepartment] = useState("");

  // S1: 6-step Zero-to-Kanban Project Import Wizard
  const [showImportWizard, setShowImportWizard] = useState(false);
  const [importPath, setImportPath] = useState("");
  const [importName, setImportName] = useState("");
  const [importPrivate, setImportPrivate] = useState(true);
  const [importPreview, setImportPreview] = useState<ProjectImportWizardResultDto | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");

  // Editable project datasheet & description
  const [dsDirty, setDsDirty] = useState(false);
  const [dsDesc, setDsDesc] = useState("");
  const [dsClient, setDsClient] = useState("");
  const [dsOwner, setDsOwner] = useState("");
  const [dsPriority, setDsPriority] = useState("medium");
  const [dsStart, setDsStart] = useState("");
  const [dsDue, setDsDue] = useState("");
  const [dsBudget, setDsBudget] = useState("");
  const [dsRepoUrl, setDsRepoUrl] = useState("");
  const [dsTagsText, setDsTagsText] = useState("");
  const [dsMembers, setDsMembers] = useState<string[]>([]);
  const [dsParentId, setDsParentId] = useState("");
  const [dsDepartment, setDsDepartment] = useState("");
  const [newMemberInput, setNewMemberInput] = useState("");

  // Add folder form
  const [folderLabel, setFolderLabel] = useState("");
  const [folderUri, setFolderUri] = useState("");
  const [folderKind, setFolderKind] = useState<"local" | "drive" | "p2p" | "cloud">("local");
  const [folderMachine, setFolderMachine] = useState("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [prjs, nts, cnts, drvs, vols, ags, sess, gov, sigSums, escRows] = await Promise.all([
        api.listProjects(),
        api.listNotes().catch(() => [] as NoteDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
        api.drivesList().catch(() => [] as DriveSummaryDto[]),
        api.listVolumes().catch(() => [] as VolumeInfo[]),
        api.listAgents().catch(() => [] as AgentDto[]),
        api.listAgentSessions().catch(() => [] as AgentSessionDto[]),
        api.getAgentGovernance().catch(() => null),
        api.signpassSummary().catch(() => [] as SignPassEnvelopeSummaryDto[]),
        api.listMyEscalations({ status: "pending", include_all: true }).catch(() => [] as ProjectTaskEscalationDto[]),
      ]);
      const sumMap: Record<string, SignPassEnvelopeSummaryDto> = {};
      for (const s of sigSums) {
        sumMap[s.id] = s;
      }
      setSignpassSummaries(sumMap);
      const approvals = (gov?.approvals ?? []).filter((a) => a.status === "pending");
      setProjects(prjs);
      setProjectNotes(nts);
      setContacts(cnts);
      setDrives(drvs);
      setVolumes(vols);
      setAgents(ags);
      setAgentSessions(sess);
      setPendingApprovals(approvals);
      setEscalations(Array.isArray(escRows) ? escRows : []);
      hasCacheRef.current = true;
      writeViewCache("projectpass_v1", {
        projects: prjs,
        projectNotes: nts,
        contacts: cnts,
        drives: drvs,
        volumes: vols,
        agents: ags,
        agentSessions: sess,
        pendingApprovals: approvals,
      });
      if (ags.length > 0 && !agentSelectIdRef.current) {
        setAgentSelectId(ags[0].id);
      }
      if (initialProjectId && prjs.some((p) => p.id === initialProjectId)) {
        setSelectedId(initialProjectId);
      } else if (prjs.length > 0 && (!selectedIdRef.current || !prjs.some((p) => p.id === selectedIdRef.current))) {
        setSelectedId(prjs[0].id);
      }
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [initialProjectId, onShowToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onEsc = () => {
      void loadAll();
    };
    window.addEventListener("skillpass:escalations-changed", onEsc);
    return () => {
      window.removeEventListener("skillpass:escalations-changed", onEsc);
    };
  }, [loadAll]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("skillpass-projects-sync");
      bc.onmessage = () => {
        void loadAll();
      };
    } catch {
      // ignore unsupported BroadcastChannel
    }
    return () => {
      bc?.close();
    };
  }, [loadAll]);

  const handleManualSyncProjects = useCallback(async () => {
    if (syncingProjects) return;
    setSyncingProjects(true);
    try {
      if (onSyncProjectsNow) {
        const res = await onSyncProjectsNow();
        if (!res.ok) {
          onShowToast(
            res.error || tr("Projekt szinkronizálás sikertelen", "Project sync failed")
          );
        } else {
          onShowToast(tr("Projektek szinkronizálva", "Projects synced"));
        }
      }
      await loadAll();
    } finally {
      setSyncingProjects(false);
    }
  }, [loadAll, onShowToast, onSyncProjectsNow, syncingProjects, tr]);

  const consumedInitialTaskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialTaskId) {
      consumedInitialTaskRef.current = null;
      return;
    }
    if (consumedInitialTaskRef.current === initialTaskId || projects.length === 0) return;
    for (const prj of projects) {
      const foundTask = (prj.tasks ?? []).find((t) => t.id === initialTaskId);
      if (foundTask) {
        consumedInitialTaskRef.current = initialTaskId;
        setSelectedId(prj.id);
        setMobilePane("detail");
        setTaskModalState({ open: true, task: foundTask });
        onConsumeInitialTask?.();
        return;
      }
    }
  }, [initialTaskId, projects, onConsumeInitialTask]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedId) || null,
    [projects, selectedId]
  );

  useEffect(() => {
    if (activeProject) {
      setDsDesc(activeProject.description || "");
      setDsClient(activeProject.client_name || "");
      setDsOwner(activeProject.owner_name || "");
      setDsPriority(activeProject.priority || "medium");
      setDsStart(activeProject.start_date || "");
      setDsDue(activeProject.due_date || "");
      setDsBudget(activeProject.budget || "");
      setDsRepoUrl(activeProject.repository_url || "");
      setDsTagsText((activeProject.tags || []).join(", "));
      setDsMembers(activeProject.members || []);
      setDsParentId(activeProject.parent_id || "");
      setDsDepartment(activeProject.department || "");
      setDsDirty(false);
    }
  }, [activeProject]);

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects]
  );

  const childrenByParent = useMemo(() => {
    const map = new Map<string, ProjectDto[]>();
    for (const p of projects) {
      const pid = p.parent_id && projectById.has(p.parent_id) && p.parent_id !== p.id ? p.parent_id : "";
      const list = map.get(pid) || [];
      list.push(p);
      map.set(pid, list);
    }
    return map;
  }, [projects, projectById]);

  const breadcrumbChain = useMemo(() => {
    const chain: ProjectDto[] = [];
    const seen = new Set<string>();
    let cur: ProjectDto | undefined = activeProject || undefined;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent_id ? projectById.get(cur.parent_id) : undefined;
    }
    return chain;
  }, [activeProject, projectById]);

  const subprojectsOfActive = useMemo(
    () => (activeProject ? childrenByParent.get(activeProject.id) || [] : []),
    [activeProject, childrenByParent]
  );

  const descendantIdsOfActive = useMemo(() => {
    const ids = new Set<string>();
    if (!activeProject) return ids;
    const stack = [activeProject.id];
    while (stack.length > 0) {
      const cid = stack.pop()!;
      if (ids.has(cid)) continue;
      ids.add(cid);
      for (const ch of childrenByParent.get(cid) || []) {
        stack.push(ch.id);
      }
    }
    return ids;
  }, [activeProject, childrenByParent]);

  const boardsForActive = useMemo(
    () => (activeProject ? normalizeProjectBoards(activeProject.boards, lang) : []),
    [activeProject, isHu]
  );

  const activeBoard = useMemo(() => {
    if (!activeProject || boardsForActive.length === 0) return null;
    const savedId = activeBoardByProject[activeProject.id];
    return boardsForActive.find((b) => b.id === savedId) || boardsForActive[0];
  }, [activeProject, boardsForActive, activeBoardByProject]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.client_name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.department.toLowerCase().includes(q) ||
        departmentLabel(p.department, lang).toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [projects, search, isHu]);

  const boardTasks = useMemo(() => {
    if (!activeProject || !activeBoard) return [];
    const boardIds = new Set(boardsForActive.map((b) => b.id));
    const firstId = boardsForActive[0]?.id;
    return activeProject.tasks.filter((t) => {
      if (t.board_id === activeBoard.id) return true;
      if (activeBoard.id === firstId && (!t.board_id || !boardIds.has(t.board_id))) {
        return true;
      }
      return false;
    });
  }, [activeProject, activeBoard, boardsForActive]);

  const filteredTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return boardTasks.filter((t) => {
      if (filterAssignee !== "all" && t.assignee !== filterAssignee) return false;
      if (filterPrio !== "all" && t.priority !== filterPrio) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.assignee.toLowerCase().includes(q)
      );
    });
  }, [boardTasks, taskSearch, filterAssignee, filterPrio]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const deptPreset = DEPARTMENT_PRESETS.find((d) => d.id === newDepartment);
      const tpl = deptPreset
        ? BOARD_TEMPLATES.find((b) => b.id === deptPreset.templateId)
        : undefined;
      const boards = tpl
        ? [instantiateBoardFromTemplate(tpl, lang, "default")]
        : undefined;
      const created = await api.createProject({
        name: newName.trim(),
        description: newDesc,
        client_name: newClient.trim(),
        due_date: newDue,
        color: newColor,
        parent_id: newParentId,
        department: newDepartment,
        boards,
        tags: newTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setProjects((prev) => [created, ...prev]);
      if (newParentId) {
        setCollapsedNodes((prev) => ({ ...prev, [newParentId]: false }));
      }
      setSelectedId(created.id);
      setNewName("");
      setNewDesc("");
      setNewClient("");
      setNewDue("");
      setNewTags("");
      setNewParentId("");
      setNewDepartment("");
      setShowNewProject(false);
      onShowToast(
        trf("{0} létrehozva: {1}", "{0} created: {1}", [
          created.parent_id ? tr("Alprojekt", "Subproject") : tr("Projekt", "Project"),
          created.name,
        ])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleCreateSubprojectInTab = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !subName.trim()) return;
    try {
      const tpl =
        BOARD_TEMPLATES.find((b) => b.id === subTplId) || BOARD_TEMPLATES[0];
      const created = await api.createProject({
        name: subName.trim(),
        client_name: activeProject.client_name,
        owner_name: activeProject.owner_name,
        parent_id: activeProject.id,
        department: subDept,
        color: subColor,
        boards: [instantiateBoardFromTemplate(tpl, lang, "default")],
      });
      setProjects((prev) => [created, ...prev]);
      setCollapsedNodes((prev) => ({ ...prev, [activeProject.id]: false }));
      setSubName("");
      onShowToast(
        trf("Alprojekt létrehozva: {0}", "Subproject created: {0}", [created.name])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleSaveBoard = async (
    savedBoard: KanbanBoardDto,
    deletedColumnIds: string[]
  ) => {
    if (!activeProject) return;
    const currentBoards = normalizeProjectBoards(activeProject.boards, lang);
    const exists = currentBoards.some((b) => b.id === savedBoard.id);
    const nextBoards = exists
      ? currentBoards.map((b) => (b.id === savedBoard.id ? savedBoard : b))
      : [...currentBoards, savedBoard];

    const fallbackStatus = savedBoard.columns[0]?.id || "todo";
    const firstBoardId = currentBoards[0]?.id;
    let updatedTasks = activeProject.tasks;

    if (deletedColumnIds.length > 0 && savedBoard.columns.length > 0) {
      const delSet = new Set(deletedColumnIds);
      const validSet = new Set(savedBoard.columns.map((c) => c.id));
      const toMigrate = activeProject.tasks.filter((t) => {
        const onThisBoard =
          t.board_id === savedBoard.id ||
          (savedBoard.id === firstBoardId && !t.board_id);
        return onThisBoard && (delSet.has(t.status) || !validSet.has(t.status));
      });
      for (const task of toMigrate) {
        const res = await api.updateProjectTask(activeProject.id, task.id, {
          status: fallbackStatus,
        });
        updatedTasks = updatedTasks.map((x) => (x.id === task.id ? res : x));
      }
    }

    const updatedProject = await api.updateProject(activeProject.id, {
      boards: nextBoards,
    });
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id
          ? { ...updatedProject, tasks: updatedTasks.length ? updatedTasks : updatedProject.tasks }
          : p
      )
    );
    setActiveBoardByProject((prev) => ({
      ...prev,
      [activeProject.id]: savedBoard.id,
    }));
    onShowToast(
      trf("Kanban board elmentve: {0}", "Board saved: {0}", [savedBoard.name])
    );
  };

  const handleDeleteBoard = async (boardId: string) => {
    if (!activeProject) return;
    const currentBoards = normalizeProjectBoards(activeProject.boards, lang);
    if (currentBoards.length <= 1) return;
    const remaining = currentBoards.filter((b) => b.id !== boardId);
    const fallbackBoard = remaining[0];
    const fallbackStatus = fallbackBoard.columns[0]?.id || "todo";
    const validCols = new Set(fallbackBoard.columns.map((c) => c.id));

    for (const task of activeProject.tasks) {
      if (task.board_id === boardId) {
        await api.updateProjectTask(activeProject.id, task.id, {
          board_id: fallbackBoard.id,
          status: validCols.has(task.status) ? task.status : fallbackStatus,
        });
      }
    }

    const updatedProject = await api.updateProject(activeProject.id, {
      boards: remaining,
    });
    setProjects((prev) =>
      prev.map((p) => (p.id === activeProject.id ? updatedProject : p))
    );
    setActiveBoardByProject((prev) => ({
      ...prev,
      [activeProject.id]: fallbackBoard.id,
    }));
    onShowToast(tr("Kanban board törölve.", "Board deleted."));
  };

  const handleDeleteProject = async (prj: ProjectDto) => {
    if (
      !window.confirm(
        trf("Biztosan törlöd a(z) \"{0}\" projektet az összes feladatával együtt?", "Delete project \"{0}\" and all its tasks?", [prj.name])
      )
    ) {
      return;
    }
    try {
      await api.deleteProject(prj.id);
      const refreshed = await api.listProjects();
      setProjects(refreshed);
      if (selectedId === prj.id) {
        setSelectedId(prj.parent_id || refreshed[0]?.id || "");
      }
      onShowToast(tr("Projekt törölve.", "Project deleted."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleQuickCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !taskTitle.trim()) return;
    try {
      const targetBoard = activeBoard || boardsForActive[0];
      const t = await api.createProjectTask(activeProject.id, {
        title: taskTitle.trim(),
        board_id: targetBoard?.id || "default",
        status: targetBoard?.columns[0]?.id || "todo",
        priority: taskPriority,
        assignee:
          taskAssigneeKind === "agent"
            ? agents.find((a) => a.id === taskExecutorAgentId)?.name || taskExecutorAgentId
            : taskAssignee,
        assignee_kind: taskAssigneeKind,
        executor_agent_id: taskAssigneeKind === "agent" ? taskExecutorAgentId : "",
        accountable_human_id: taskAssignee || activeProject.owner_email || "owner",
        due_date: taskDue,
      });
      setProjects((prev) =>
        prev.map((p) => (p.id === activeProject.id ? { ...p, tasks: [t, ...p.tasks] } : p))
      );
      setTaskTitle("");
      setTaskDue("");
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleSaveTaskDetail = async (payload: TaskDetailSavePayload, existingId?: string) => {
    if (!activeProject) return;
    if (existingId) {
      const updated = await api.updateProjectTask(activeProject.id, existingId, payload);
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id
            ? { ...p, tasks: p.tasks.map((x) => (x.id === existingId ? updated : x)) }
            : p
        )
      );
      onShowToast(tr("Feladat frissítve.", "Task updated."));
    } else {
      const created = await api.createProjectTask(activeProject.id, {
        ...payload,
        source_ref: "projectpass-modal",
      });
      setProjects((prev) =>
        prev.map((p) => (p.id === activeProject.id ? { ...p, tasks: [created, ...p.tasks] } : p))
      );
      onShowToast(tr("Részletes feladat létrehozva.", "Task created."));
    }
  };

  const handleTaskStatus = async (task: ProjectTaskDto, nextStatus: string) => {
    if (!activeProject) return;
    try {
      const updated = await api.updateProjectTask(activeProject.id, task.id, {
        status: nextStatus,
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id
            ? { ...p, tasks: p.tasks.map((x) => (x.id === task.id ? updated : x)) }
            : p
        )
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (!activeProject) return;
    try {
      await api.deleteProjectTask(activeProject.id, taskId);
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id
            ? { ...p, tasks: p.tasks.filter((x) => x.id !== taskId) }
            : p
        )
      );
      onShowToast(tr("Feladat törölve.", "Task deleted."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleAddFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !folderUri.trim()) return;
    try {
      const created = await api.addProjectFolder(activeProject.id, {
        label: folderLabel.trim() || folderUri.trim(),
        uri: folderUri.trim(),
        kind: folderKind,
        machine_name: folderMachine.trim(),
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id ? { ...p, folders: [...p.folders, created] } : p
        )
      );
      setFolderLabel("");
      setFolderUri("");
      setFolderMachine("");
      onShowToast(tr("Mappa csatolva a projekthez.", "Folder linked to project."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    if (!activeProject) return;
    try {
      await api.deleteProjectFolder(activeProject.id, folderId);
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeProject.id
            ? { ...p, folders: p.folders.filter((f) => f.id !== folderId) }
            : p
        )
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleSaveDatasheet = async () => {
    if (!activeProject) return;
    try {
      const updated = await api.updateProject(activeProject.id, {
        description: dsDesc,
        client_name: dsClient.trim(),
        owner_name: dsOwner.trim(),
        priority: dsPriority,
        start_date: dsStart,
        due_date: dsDue,
        budget: dsBudget.trim(),
        repository_url: dsRepoUrl.trim(),
        parent_id: dsParentId,
        department: dsDepartment,
        tags: dsTagsText
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        members: dsMembers,
      });
      setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updated : p)));
      setDsDirty(false);
      onShowToast(tr("Projekt adatlap elmentve.", "Project datasheet saved."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleApplyPending = async (action: "task" | "folder" | "description") => {
    if (!pendingAttachment || !activeProject) return;
    try {
      if (action === "folder") {
        const created = await api.addProjectFolder(activeProject.id, {
          label: pendingAttachment.name,
          uri: pendingAttachment.uri,
          kind: "local",
        });
        setProjects((prev) =>
          prev.map((p) =>
            p.id === activeProject.id ? { ...p, folders: [...p.folders, created] } : p
          )
        );
        setTab("folders");
        onShowToast(tr("Mappa/útvonal csatolva.", "Linked to project folders."));
      } else if (action === "description") {
        const appended = `${activeProject.description ? `${activeProject.description}\n\n` : ""}### ${tr("Csatolt tartalom:", "Attached content:")} ${pendingAttachment.name}\n${tr("Útvonal:", "Path:")} \`${pendingAttachment.uri}\`\n${pendingAttachment.contentPreview ? `\n\`\`\`\n${pendingAttachment.contentPreview.slice(0, 1500)}\n\`\`\`\n` : ""}`;
        const updated = await api.updateProject(activeProject.id, { description: appended });
        setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updated : p)));
        setTab("overview");
        onShowToast(tr("Tartalom hozzáadva a projektleíráshoz.", "Added to overview."));
      } else {
        const targetBoard = activeBoard || boardsForActive[0];
        const t = await api.createProjectTask(activeProject.id, {
          title: pendingAttachment.name,
          board_id: targetBoard?.id || "default",
          status: targetBoard?.columns[0]?.id || "todo",
          description: pendingAttachment.contentPreview
            ? pendingAttachment.contentPreview.slice(0, 1000)
            : `${tr("Forrás:", "Source:")} ${pendingAttachment.uri}`,
          folder_uri: pendingAttachment.isDir ? pendingAttachment.uri : "",
          attachments: [
            { name: pendingAttachment.name, uri: pendingAttachment.uri, kind: "filepass" },
          ],
          source_ref: "filepass",
        });
        setProjects((prev) =>
          prev.map((p) => (p.id === activeProject.id ? { ...p, tasks: [t, ...p.tasks] } : p))
        );
        setTab("tasks");
        onShowToast(tr("Új feladat létrehozva csatolmánnyal.", "Task created with attachment."));
      }
      onClearPendingAttachment?.();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const activeDoneColIds = activeProject
    ? getDoneColSet(activeProject, lang)
    : new Set<string>(["done"]);
  const doneCount = activeProject
    ? activeProject.tasks.filter((t) => activeDoneColIds.has(t.status)).length
    : 0;
  const totalTasks = activeProject ? activeProject.tasks.length : 0;
  const pct = totalTasks ? Math.round((doneCount / totalTasks) * 100) : 0;

  const startNewSubprojectFromSidebar = (parent: ProjectDto) => {
    setShowNewProject(true);
    setNewParentId(parent.id);
    setNewClient(parent.client_name || "");
    setNewDepartment("finance");
    setNewColor("#059669");
  };

  const renderProjectTreeNode = (p: ProjectDto, depth: number, visited: Set<string>): React.ReactNode => {
    if (visited.has(p.id)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(p.id);
    const doneSet = getDoneColSet(p, lang);
    const done = p.tasks.filter((t) => doneSet.has(t.status)).length;
    const pPct = p.tasks.length ? Math.round((done / p.tasks.length) * 100) : 0;
    const children = childrenByParent.get(p.id) || [];
    const hasChildren = children.length > 0;
    const isCollapsed = !!collapsedNodes[p.id];

    return (
      <div key={p.id} className="prj-tree-group">
        <div
          className={`superapp-list-item prj-tree-row ${p.id === selectedId ? "active" : ""}`}
          style={{ paddingLeft: 10 + depth * 14 }}
          onClick={() => {
            setSelectedId(p.id);
            if (isMobile) setMobilePane("detail");
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSelectedId(p.id);
              if (isMobile) setMobilePane("detail");
            }
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
            {hasChildren ? (
              <button
                type="button"
                className="icon-btn prj-tree-chevron"
                onClick={(e) => {
                  e.stopPropagation();
                  setCollapsedNodes((prev) => ({ ...prev, [p.id]: !isCollapsed }));
                }}
                aria-label={tr("Alprojektek nyitása / zárása", "Toggle subprojects")}
              >
                {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
            ) : depth > 0 ? (
              <GitBranch size={12} className="muted-sm" style={{ flexShrink: 0 }} />
            ) : (
              <span style={{ width: 12, flexShrink: 0 }} />
            )}
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: p.color,
                flexShrink: 0,
              }}
            />
            <strong className="truncate" style={{ flex: 1, textAlign: "left" }}>
              {p.name}
            </strong>
            <button
              type="button"
              className="icon-btn prj-tree-add-sub"
              title={tr("Alprojekt hozzáadása ehhez", "Add subproject")}
              onClick={(e) => {
                e.stopPropagation();
                startNewSubprojectFromSidebar(p);
              }}
            >
              <Plus size={12} />
            </button>
            <span className="pill-badge">
              {done}/{p.tasks.length}
            </span>
          </div>
          {(p.department || p.client_name || hasChildren) && (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", paddingLeft: 18 }}>
              {p.department && (
                <span className="prj-dept-badge" style={{ borderColor: p.color }}>
                  {departmentLabel(p.department, lang)}
                </span>
              )}
              {hasChildren && (
                <span className="muted-sm">
                  {children.length} {tr("alprojekt", "sub")}
                </span>
              )}
              {p.client_name && (
                <span className="muted-sm truncate">{p.client_name}</span>
              )}
            </div>
          )}
          <div className="prj-progress-track">
            <div className="prj-progress-fill" style={{ width: `${pPct}%`, background: p.color }} />
          </div>
        </div>
        {hasChildren && !isCollapsed && (
          <div className="prj-tree-children">
            {children.map((ch) => renderProjectTreeNode(ch, depth + 1, nextVisited))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={`superapp-split ${isMobile ? `is-mobile prj-mobile-${mobilePane}` : ""}`}
    >
      <aside className="superapp-sidebar">
        <div className="superapp-side-head" style={{ flexWrap: "wrap", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <FolderKanban size={18} color="#2563eb" style={{ flexShrink: 0 }} />
            <strong>ProjectPass</strong>
          </div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
            <button
              type="button"
              className="btn-xs"
              onClick={() => void handleManualSyncProjects()}
              disabled={syncingProjects}
              title={tr(
                "Projektek szinkronizálása (Win / Mac / Felhő)",
                "Sync projects (Win / Mac / Cloud)"
              )}
              aria-label={tr("Szinkronizálás", "Sync")}
            >
              <RefreshCw size={12} className={syncingProjects ? "spin" : ""} />
              <span>{tr("Szinkron", "Sync")}</span>
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                setImportError("");
                setImportPreview(null);
                setShowImportWizard(true);
              }}
              title={tr("Projekt Import (Zero-to-Kanban)", "Project Import (Zero-to-Kanban)")}
            >
              <FolderPlus size={12} />
              <span>{tr("Import", "Import")}</span>
            </button>
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => {
                setNewParentId("");
                setNewDepartment("");
                setShowNewProject((v) => !v);
              }}
            >
              <Plus size={13} />
              <span>{tr("Új", "New")}</span>
            </button>
          </div>
        </div>

        <div className="superapp-search">
          <Search size={13} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr("Projekt vagy ügyfél keresése...", "Search projects...")}
          />
        </div>

        {showNewProject && (
          <form className="superapp-inline-form" onSubmit={handleCreateProject}>
            {newParentId && (
              <div className="prj-subform-banner">
                <span>
                  <GitBranch size={12} />{" "}
                  {tr("Alprojekt ide:", "Subproject of:")}{" "}
                  <strong>{projectById.get(newParentId)?.name || newParentId}</strong>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setNewParentId("")}
                  title={tr("Főprojektként létrehozás", "Make root project")}
                >
                  <X size={12} />
                </button>
              </div>
            )}
            <select
              value={newParentId}
              onChange={(e) => setNewParentId(e.target.value)}
              title={tr("Szülő projekt", "Parent project")}
            >
              <option value="">{tr("Főprojekt (legfelső szint)", "Top-level Project")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  ↳ {tr("Alprojekt:", "Under:")} {localizeBuiltinProjectName(p.name, tr)}
                </option>
              ))}
            </select>
            <select
              value={newDepartment}
              onChange={(e) => {
                const v = e.target.value;
                setNewDepartment(v);
                const preset = DEPARTMENT_PRESETS.find((d) => d.id === v);
                if (preset) {
                  setNewColor(preset.color);
                  if (!newName.trim()) {
                    setNewName(tr(preset.defaultNameHu, preset.defaultNameEn));
                  }
                }
              }}
            >
              <option value="">{tr("Terület / Részleg (opcionális)", "Department (optional)")}</option>
              {DEPARTMENT_PRESETS.map((d) => (
                <option key={d.id} value={d.id}>
                  {tr(d.labelHu, d.labelEn)}
                </option>
              ))}
            </select>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={
                newParentId
                  ? tr("Alprojekt neve (pl. Pénzügy, Marketing)*", "Subproject name*")
                  : tr("Projekt neve*", "Project name*")
              }
            />
            <input
              value={newClient}
              onChange={(e) => setNewClient(e.target.value)}
              placeholder={tr("Ügyfél / Megrendelő", "Client")}
            />
            <input
              type="date"
              value={newDue}
              onChange={(e) => setNewDue(e.target.value)}
              title={tr("Határidő", "Due date")}
            />
            <textarea
              rows={2}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder={tr("Rövid leírás (opcionális)", "Description")}
            />
            <input
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder={tr("Címkék (vesszővel)", "Tags")}
            />
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setNewColor(c)}
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: "50%",
                    background: c,
                    border: newColor === c ? "2px solid var(--text)" : "none",
                    cursor: "pointer",
                  }}
                />
              ))}
              <div style={{ flex: 1 }} />
              <button type="submit" className="btn-sm primary">
                {tr("Létrehozás", "Create")}
              </button>
            </div>
          </form>
        )}

        <div className="superapp-list">
          {loading && projects.length === 0 ? (
            <ModuleSkeleton variant="list" />
          ) : filteredProjects.length === 0 ? (
            <div className="muted-sm" style={{ padding: 12 }}>
              {tr("Még nincs projekt. Kattints az „+ Új” gombra!", "No projects yet.")}
            </div>
          ) : search.trim() ? (
            filteredProjects.map((p) => {
              const doneSet = getDoneColSet(p, lang);
              const done = p.tasks.filter((t) => doneSet.has(t.status)).length;
              const pPct = p.tasks.length ? Math.round((done / p.tasks.length) * 100) : 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`superapp-list-item ${p.id === selectedId ? "active" : ""}`}
                  onClick={() => {
                    setSelectedId(p.id);
                    if (isMobile) setMobilePane("detail");
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: p.color,
                        flexShrink: 0,
                      }}
                    />
                    <strong className="truncate" style={{ flex: 1, textAlign: "left" }}>
                      {localizeBuiltinProjectName(p.name, tr)}
                    </strong>
                    <span className="pill-badge">
                      {done}/{p.tasks.length}
                    </span>
                  </div>
                  {(p.department || p.client_name) && (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {p.department && (
                        <span className="prj-dept-badge">{departmentLabel(p.department, lang)}</span>
                      )}
                      {p.client_name && (
                        <span className="muted-sm truncate">{p.client_name}</span>
                      )}
                    </div>
                  )}
                  <div className="prj-progress-track">
                    <div className="prj-progress-fill" style={{ width: `${pPct}%`, background: p.color }} />
                  </div>
                </button>
              );
            })
          ) : (
            (childrenByParent.get("") || []).map((root) =>
              renderProjectTreeNode(root, 0, new Set<string>())
            )
          )}
        </div>
      </aside>

      <section className="superapp-main">
        {isMobile && mobilePane === "detail" && activeProject && (
          <div className="prj-mobile-back-bar">
            <button
              type="button"
              className="btn-sm"
              data-mobile-back
              onClick={() => setMobilePane("list")}
            >
              <ArrowLeft size={14} />
              <span>{tr("Projektek", "Projects")}</span>
            </button>
            <span className="truncate" style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>
              {activeProject.name}
            </span>
            <button
              type="button"
              className={`btn-sm ${mobileShowExtras ? "primary" : ""}`}
              onClick={() => setMobileShowExtras((v) => !v)}
            >
              <SlidersHorizontal size={13} />
              <span>{tr("Bővebb", "More")}</span>
            </button>
          </div>
        )}
        {pendingAttachment && (
          <div className="pending-attach-banner">
            <div>
              <strong>{tr("Beérkező fájl/mappa küldés:", "Incoming attachment:")}</strong>{" "}
              <code>{pendingAttachment.name}</code>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {activeProject ? (
                <>
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => handleApplyPending("task")}
                  >
                    <FilePlus2 size={13} />
                    <span>{tr("Új feladatként csatol", "Attach as Task")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => handleApplyPending("folder")}
                  >
                    <FolderPlus size={13} />
                    <span>{tr("Projekt mappákhoz ad", "Add to Folders")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => handleApplyPending("description")}
                  >
                    <Edit3 size={13} />
                    <span>{tr("Leírásba másol", "Append to Overview")}</span>
                  </button>
                </>
              ) : (
                <span className="muted-sm">{tr("Előbb hozz létre egy projektet!", "Create a project first!")}</span>
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={() => onClearPendingAttachment?.()}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {!activeProject ? (
          <div className="superapp-empty">
            <FolderKanban size={40} strokeWidth={1.4} />
            <h3>{tr("Üdvözlünk a ProjectPass-ban!", "Welcome to ProjectPass")}</h3>
            <p>
              {tr("Részletes projekt adatlapok, többféle feladatnézet (Kanban, Lista, Táblázat, Határidők), feladatonként csatolható mappák és TalkPass integráció.", "Detailed project datasheets, Kanban/List/Table/Timeline views and folder-linked tasks.")}
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setShowNewProject(true)}
            >
              <Plus size={15} />
              <span>{tr("Első projekt létrehozása", "Create First Project")}</span>
            </button>
          </div>
        ) : (
          <>
            <div className="superapp-header">
              <div>
                {breadcrumbChain.length > 1 && (
                  <div className="prj-breadcrumb">
                    {breadcrumbChain.map((node, idx) => (
                      <React.Fragment key={node.id}>
                        {idx > 0 && <span className="muted-sm">›</span>}
                        {idx === breadcrumbChain.length - 1 ? (
                          <span className="prj-breadcrumb-cur">{node.name}</span>
                        ) : (
                          <button
                            type="button"
                            className="prj-breadcrumb-btn"
                            onClick={() => setSelectedId(node.id)}
                          >
                            <span
                              className="prj-dot"
                              style={{ background: node.color }}
                            />
                            <span>{node.name}</span>
                          </button>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: "50%",
                      background: activeProject.color,
                    }}
                  />
                  <h2>{activeProject.name}</h2>
                  {activeProject.department && (
                    <span
                      className="prj-dept-badge"
                      style={{ borderColor: activeProject.color }}
                    >
                      {departmentLabel(activeProject.department, lang)}
                    </span>
                  )}
                  <select
                    className="lang-select"
                    value={activeProject.status}
                    onChange={async (e) => {
                      const upd = await api.updateProject(activeProject.id, {
                        status: e.target.value,
                      });
                      setProjects((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                    }}
                  >
                    <option value="active">{tr("Aktív", "Active")}</option>
                    <option value="paused">{tr("Szünetel", "Paused")}</option>
                    <option value="archived">{tr("Archivált", "Archived")}</option>
                  </select>
                  <span className="pill-badge">{pct}% {tr("kész", "done")}</span>
                </div>
                {activeProject.tags.length > 0 && (
                  <div style={{ display: "flex", gap: 4, marginTop: 4, flexWrap: "wrap" }}>
                    {activeProject.tags.map((t) => (
                      <span key={t} className="pill-badge">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => void handleManualSyncProjects()}
                  disabled={syncingProjects}
                  title={tr(
                    "Projektek szinkronizálása (Win / Mac / Felhő)",
                    "Sync projects (Win / Mac / Cloud)"
                  )}
                >
                  <Cloud size={13} />
                  <RefreshCw size={12} className={syncingProjects ? "spin" : ""} />
                  <span>{tr("Szinkronizálás", "Sync")}</span>
                </button>
                <div className="seg-group">
                  <button
                    type="button"
                    className={`seg-btn ${tab === "tasks" ? "active" : ""}`}
                    onClick={() => setTab("tasks")}
                  >
                    {t("projectpass.tab_tasks")} ({totalTasks})
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${tab === "subprojects" ? "active" : ""}`}
                    onClick={() => setTab("subprojects")}
                  >
                    {tr("Alprojektek", "Subprojects")} ({subprojectsOfActive.length})
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${tab === "overview" ? "active" : ""}`}
                    onClick={() => setTab("overview")}
                  >
                    {t("projectpass.tab_overview")}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${tab === "folders" ? "active" : ""}`}
                    onClick={() => setTab("folders")}
                  >
                    {t("projectpass.tab_folders")} ({activeProject.folders.length})
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${tab === "agents" ? "active" : ""}`}
                    onClick={() => setTab("agents")}
                  >
                    {t("projectpass.tab_agents")} ({agentSessions.filter((s) => s.project_id === activeProject.id).length})
                  </button>
                </div>
                {onOpenBrainPass && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={onOpenBrainPass}
                    title={tr("Vállalati Vault Agy megnyitása", "Open BrainPass")}
                  >
                    <Brain size={13} />
                    <span>{"BrainPass"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setTab("subprojects")}
                  title={tr("Új alprojekt létrehozása (Pénzügy, Marketing, Sales, Gyártás, Logisztika...)", "Add Subproject")}
                >
                  <GitBranch size={13} />
                  <span>+ {tr("Alprojekt", "Sub")}</span>
                </button>
                <button
                  type="button"
                  className="btn-sm danger"
                  onClick={() => handleDeleteProject(activeProject)}
                  title={tr("Projekt törlése", "Delete Project")}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {/* Project Datasheet KPI Summary Strip */}
            {(!isMobile || mobileShowExtras) && (
              <div className="prj-kpi-strip">
                <div className="prj-kpi-chip">
                  <span className="muted-sm">{tr("Ügyfél", "Client")}</span>
                  <strong>{activeProject.client_name || "—"}</strong>
                </div>
                <div className="prj-kpi-chip">
                  <span className="muted-sm">{tr("Projektvezető", "Owner")}</span>
                  <strong>{activeProject.owner_name || activeProject.owner_email || "—"}</strong>
                </div>
                <div className="prj-kpi-chip">
                  <span className="muted-sm">{tr("Határidő", "Due Date")}</span>
                  <strong>{activeProject.due_date || tr("Nincs megadva", "Not set")}</strong>
                </div>
                <div className="prj-kpi-chip">
                  <span className="muted-sm">{tr("Prioritás", "Priority")}</span>
                  <strong>{activeProject.priority}</strong>
                </div>
                <div className="prj-kpi-chip">
                  <span className="muted-sm">{tr("Csapat", "Team")}</span>
                  <strong>{activeProject.members.length} {tr("fő", "members")}</strong>
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => setTab("overview")}
                >
                  {tr("Adatlap szerkesztése →", "Edit Datasheet →")}
                </button>
              </div>
            )}

            {pendingApprovals.length > 0 && (
              <div
                className="sp-surface-card"
                style={{ borderLeft: "4px solid #D97706", marginBottom: 10, gap: 6 }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <ShieldCheck size={15} color="#D97706" />
                    <strong>
                      {trf(
                        "Emberi jóváhagyásra váró AI Agent műveletek ({0})",
                        "Agent Actions Awaiting Human Approval ({0})",
                        [pendingApprovals.length]
                      )}
                    </strong>
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {pendingApprovals.slice(0, 4).map((ap) => (
                    <div
                      key={ap.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <span className="pill-badge primary">{ap.agent_name}</span>{" "}
                        <code>{ap.tool}</code>{" "}
                        <span className="muted-sm">{ap.summary || ap.target_uri}</span>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={async () => {
                            try {
                              const res = await api.decideAgentApproval(ap.id, "approved");
                              setPendingApprovals(res.approvals.filter((a) => a.status === "pending"));
                              onShowToast(tr("Agent kérelem jóváhagyva.", "Agent request approved."));
                            } catch (err) {
                              onShowToast(String(err));
                            }
                          }}
                        >
                          <Check size={12} /> <span>{tr("Jóváhagyás", "Approve")}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-xs danger"
                          onClick={async () => {
                            try {
                              const res = await api.decideAgentApproval(ap.id, "rejected");
                              setPendingApprovals(res.approvals.filter((a) => a.status === "pending"));
                              onShowToast(tr("Agent kérelem elutasítva.", "Agent request rejected."));
                            } catch (err) {
                              onShowToast(String(err));
                            }
                          }}
                        >
                          <X size={12} /> <span>{tr("Elutasítás", "Reject")}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "tasks" && activeBoard && (
              <div className="prj-tasks-panel">
                {/* Multi-Board Switcher & Customize Bar */}
                {(!isMobile || mobileShowExtras) && (
                  <div className="prj-board-bar">
                    <div className="prj-board-tabs" role="tablist" aria-label={tr("Kanban boardok", "Kanban Boards")}>
                      {boardsForActive.map((brd, idx) => {
                        const isFirst = idx === 0;
                        const boardIdSet = new Set(boardsForActive.map((b) => b.id));
                        const count = activeProject.tasks.filter(
                          (t) =>
                            t.board_id === brd.id ||
                            (isFirst && (!t.board_id || !boardIdSet.has(t.board_id)))
                        ).length;
                        const active = brd.id === activeBoard.id;
                        return (
                          <button
                            key={brd.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            className={`prj-board-tab ${active ? "active" : ""}`}
                            onClick={() =>
                              setActiveBoardByProject((prev) => ({
                                ...prev,
                                [activeProject.id]: brd.id,
                              }))
                            }
                            title={brd.description || brd.name}
                          >
                            <span className="prj-dot" style={{ background: brd.color }} />
                            <span>{brd.name}</span>
                            <span className="pill-badge">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="prj-board-actions">
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={() => setBoardEditorState({ open: true, board: activeBoard })}
                        title={tr("Oszlopok, nevek és színek szerkesztése", "Edit board columns & settings")}
                      >
                        <Pencil size={12} />
                        <span>{tr("Board szerkesztése", "Edit Board")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-sm primary"
                        onClick={() => setBoardEditorState({ open: true, board: null })}
                      >
                        <Plus size={13} />
                        <span>{tr("Új board", "New Board")}</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="prj-view-toolbar">
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${taskLayout === "kanban" ? "active" : ""}`}
                      onClick={() => setTaskLayout("kanban")}
                    >
                      <LayoutGrid size={13} /> Kanban
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${taskLayout === "list" ? "active" : ""}`}
                      onClick={() => setTaskLayout("list")}
                    >
                      <LayoutList size={13} /> {tr("Lista", "List")}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${taskLayout === "table" ? "active" : ""}`}
                      onClick={() => setTaskLayout("table")}
                    >
                      <Table size={13} /> {tr("Táblázat", "Table")}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${taskLayout === "timeline" ? "active" : ""}`}
                      onClick={() => setTaskLayout("timeline")}
                    >
                      <Calendar size={13} /> {tr("Határidők", "Timeline")}
                    </button>
                  </div>

                  {(!isMobile || mobileShowExtras) && (
                    <>
                      <input
                        value={taskSearch}
                        onChange={(e) => setTaskSearch(e.target.value)}
                        placeholder={tr("Feladat szűrése...", "Filter tasks...")}
                        style={{ width: isMobile ? "100%" : 170 }}
                      />
                      <select
                        value={filterAssignee}
                        onChange={(e) => setFilterAssignee(e.target.value)}
                      >
                        <option value="all">{tr("Minden felelős", "All assignees")}</option>
                        {Array.from(new Set(boardTasks.map((t) => t.assignee).filter(Boolean))).map(
                          (a) => (
                            <option key={a} value={a}>
                              @{a}
                            </option>
                          )
                        )}
                      </select>
                      <select
                        value={filterPrio}
                        onChange={(e) => setFilterPrio(e.target.value)}
                      >
                        <option value="all">{tr("Minden prioritás", "All priorities")}</option>
                        <option value="urgent">{tr("Sürgős", "Urgent")}</option>
                        <option value="high">{tr("Magas", "High")}</option>
                        <option value="medium">{tr("Közepes", "Medium")}</option>
                        <option value="low">{tr("Alacsony", "Low")}</option>
                      </select>
                    </>
                  )}
                  <div style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn-primary"
                    data-testid="prj-new-task-btn"
                    onClick={() => setTaskModalState({ open: true, task: null })}
                  >
                    <Plus size={14} /> {tr("Részletes feladat", "Detailed Task")}
                  </button>
                </div>

                <form className="prj-task-composer" onSubmit={handleQuickCreateTask}>
                  <input
                    required
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder={
                      trf("+ Gyors feladat a(z) \"{0}\" táblára...", "+ Quick task on {0}...", [activeBoard.name])
                    }
                    style={{ flex: 2, minWidth: isMobile ? 0 : 180 }}
                  />
                  {(!isMobile || mobileShowExtras) && (
                    <>
                      <select
                        value={taskPriority}
                        onChange={(e) =>
                          setTaskPriority(e.target.value as "low" | "medium" | "high" | "urgent")
                        }
                      >
                        <option value="low">{tr("Alacsony", "Low")}</option>
                        <option value="medium">{tr("Közepes", "Medium")}</option>
                        <option value="high">{tr("Magas", "High")}</option>
                        <option value="urgent">{tr("Sürgős", "Urgent")}</option>
                      </select>
                      <select
                        value={taskAssigneeKind === "agent" ? `agent:${taskExecutorAgentId}` : taskAssignee}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v.startsWith("agent:")) {
                            setTaskAssigneeKind("agent");
                            setTaskExecutorAgentId(v.slice("agent:".length));
                          } else {
                            setTaskAssigneeKind("human");
                            setTaskExecutorAgentId("");
                            setTaskAssignee(v);
                          }
                        }}
                      >
                        <option value="">{tr("Kiosztás (ember / agent)…", "Assign (human / agent)…")}</option>
                        {contacts.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                        {agents.map((ag) => (
                          <option key={ag.id} value={`agent:${ag.id}`}>
                            {ag.name} ({tr("AI Agent", "AI Agent")})
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  {isMobile ? (
                    mobileDueOpen || taskDue ? (
                      <input
                        type="date"
                        value={taskDue}
                        onChange={(e) => setTaskDue(e.target.value)}
                        aria-label={tr("Határidő", "Due Date")}
                        style={{ minWidth: 0 }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="btn-sm prj-mobile-due-chip"
                        onClick={() => setMobileDueOpen(true)}
                        title={tr("Határidő megadása", "Set due date")}
                      >
                        <Calendar size={13} />
                        <span>{tr("Határidő", "Due")}</span>
                      </button>
                    )
                  ) : (
                    <input
                      type="date"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                    />
                  )}
                  <button type="submit" className="btn-sm primary">
                    <Plus size={14} /> {tr("Gyors hozzáadás", "Quick Add")}
                  </button>
                </form>

                {escalations.length > 0 && (
                  <div className="sp-esc-strip" data-testid="projectpass-my-escalations">
                    <div className="sp-esc-strip-head">
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        <AlertTriangle size={14} color="#d97706" />
                        <strong>{tr("Saját Döntéseim", "My Escalations")}</strong>
                        <span className="pill-badge warn">{escalations.length}</span>
                      </div>
                      <span className="muted-sm">
                        {tr(
                          "A válaszod atomikusan zárolódik és azonnal folytatja az agent munkamenetét.",
                          "Your decision locks atomically and immediately resumes the agent session."
                        )}
                      </span>
                    </div>
                    <div className="sp-esc-strip-grid">
                      {escalations.map((esc) => (
                        <InteractiveDecisionCard
                          key={esc.id}
                          escalation={esc}
                          resolvedChannel="projectpass"
                          compact
                          onResolved={() => {
                            notifyEscalationsChanged();
                            void loadAll();
                          }}
                          onError={onShowToast}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {taskLayout === "kanban" && (() => {
                  const hasAwaiting = filteredTasks.some(
                    (t) =>
                      t.status === "awaiting_human_decision" ||
                      escalations.some((e) => e.task_id === t.id && e.status === "pending")
                  );
                  const displayColumns =
                    hasAwaiting &&
                    !activeBoard.columns.some((c) => c.id === "awaiting_human_decision")
                      ? [
                          ...activeBoard.columns.slice(0, Math.min(2, activeBoard.columns.length)),
                          {
                            id: "awaiting_human_decision",
                            name: tr("Emberi Döntésre Vár", "Awaiting Human Decision"),
                            color: "#d97706",
                            is_done: false,
                          },
                          ...activeBoard.columns.slice(Math.min(2, activeBoard.columns.length)),
                        ]
                      : activeBoard.columns;
                  const colIds = new Set(displayColumns.map((c) => c.id));
                  return (
                    <div className="kanban-board">
                      {displayColumns.map((col, colIdx) => {
                        const colTasks = filteredTasks.filter(
                          (t) =>
                            t.status === col.id ||
                            (colIdx === 0 && !colIds.has(t.status))
                        );
                        return (
                          <div
                            key={col.id}
                            className={`kanban-col ${dragOverColId === col.id ? "drag-over" : ""}`}
                            style={{ borderTop: `3px solid ${col.color || "#64748b"}` }}
                            onDragOver={(e) => {
                              e.preventDefault();
                              if (dragOverColId !== col.id) setDragOverColId(col.id);
                            }}
                            onDragLeave={() => {
                              if (dragOverColId === col.id) setDragOverColId(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              setDragOverColId(null);
                              const droppedId = e.dataTransfer.getData("text/plain") || dragTaskId;
                              setDragTaskId(null);
                              if (!droppedId) return;
                              const draggedTask = activeProject.tasks.find((x) => x.id === droppedId);
                              if (draggedTask && draggedTask.status !== col.id) {
                                void handleTaskStatus(draggedTask, col.id);
                              }
                            }}
                          >
                            <div className="kanban-col-head">
                              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                                <span className="prj-dot" style={{ background: col.color || "#64748b" }} />
                                <strong className="truncate">{col.name}</strong>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                <span className="pill-badge">{colTasks.length}</span>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title={trf("Új feladat: {0}", "New task in {0}", [col.name])}
                                  onClick={() =>
                                    setTaskModalState({
                                      open: true,
                                      task: null,
                                      defaultStatus: col.id,
                                    })
                                  }
                                >
                                  <Plus size={13} />
                                </button>
                              </div>
                            </div>
                            <div className="kanban-cards">
                              {colTasks.map((t) => (
                                <div
                                  key={t.id}
                                  draggable
                                  onDragStart={(e) => {
                                    setDragTaskId(t.id);
                                    e.dataTransfer.setData("text/plain", t.id);
                                    e.dataTransfer.effectAllowed = "move";
                                  }}
                                  onDragEnd={() => {
                                    setDragTaskId(null);
                                    setDragOverColId(null);
                                  }}
                                  className={`kanban-card prio-${t.priority} ${dragTaskId === t.id ? "dragging" : ""}`}
                                  style={{ cursor: "pointer" }}
                                  onClick={() => setTaskModalState({ open: true, task: t })}
                                >
                                  <div className="kanban-card-top">
                                    <strong>{t.title}</strong>
                                    <button
                                      type="button"
                                      className="icon-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDeleteTask(t.id);
                                      }}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </div>
                                  {t.description && (
                                    <div className="kanban-card-desc">{t.description}</div>
                                  )}
                                  <div className="kanban-card-meta">
                                    <span className="pill-badge">{t.priority}</span>
                                    {t.assignee_kind === "agent" && (
                                      <>
                                        <span className="pill-badge sp-esc-ai-badge" title={tr("EU AI Act 50. cikk szerinti jelölés", "EU AI Act Art. 50")}>
                                          <Bot size={10} /> {t.executor_agent_id || tr("AI Agent", "AI Agent")}
                                        </span>
                                        <span className="pill-badge muted">
                                          {tr("AI-által generált", "AI-generated")}
                                        </span>
                                        {t.worktree_branch && (
                                          <span className="pill-badge" title={t.worktree_branch}>
                                            <GitBranch size={10} /> {t.worktree_branch}
                                          </span>
                                        )}
                                      </>
                                    )}
                                    {t.accountable_human_id && (
                                      <span className="pill-badge" title={tr("Elszámoltatható emberi felelős (A)", "Accountable human owner (A)")}>
                                        A: {t.accountable_human_id}
                                      </span>
                                    )}
                                    {t.assignee && t.assignee_kind !== "agent" && (
                                      <span className="pill-badge">
                                        <User size={10} /> {t.assignee}
                                      </span>
                                    )}
                                    {t.due_date && (
                                      <span className="pill-badge">
                                        <Calendar size={10} /> {t.due_date}
                                      </span>
                                    )}
                                    {t.checklist.length > 0 && (
                                      <span className="pill-badge">
                                        <CheckSquare size={10} />{" "}
                                        {t.checklist.filter((c) => c.done).length}/{t.checklist.length}
                                      </span>
                                    )}
                                    {(() => {
                                      const subs = activeProject.tasks.filter(
                                        (st) => st.parent_task_id === t.id
                                      );
                                      if (subs.length > 0) {
                                        return (
                                          <span className="pill-badge ok">
                                            ↳ {subs.filter((s) => s.status === "done").length}/{subs.length} {tr("alfeladat", "sub-tasks")}
                                          </span>
                                        );
                                      }
                                      if (t.parent_task_id) {
                                        return (
                                          <span className="pill-badge muted">
                                            ↑ {tr("Alfeladat", "Sub-task")}
                                          </span>
                                        );
                                      }
                                      return null;
                                    })()}
                                    {t.folder_uri && (
                                      <button
                                        type="button"
                                        className="btn-xs"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onOpenUriInFilePass(t.folder_uri);
                                        }}
                                      >
                                        <FolderOpen size={10} /> {tr("Mappa", "Folder")}
                                      </button>
                                    )}
                                    {t.source_ref?.startsWith("signpass:") && (() => {
                                      const envId = t.source_ref.slice("signpass:".length).trim();
                                      const meta = signpassSummaries[envId];
                                      return (
                                        <button
                                          type="button"
                                          className="btn-xs signpass-kanban-pill"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onOpenSignPassEnvelope?.(envId);
                                          }}
                                          title={tr("Megnyitás SignPass-ban", "Open in SignPass")}
                                        >
                                          <FileSignature size={10} />{" "}
                                          {meta
                                            ? `${meta.status} (${meta.signed_count}/${meta.total_signers})`
                                            : tr("SignPass aláírás", "SignPass")}
                                        </button>
                                      );
                                    })()}
                                  </div>
                                  {t.attachments.length > 0 && (
                                    <div className="kanban-atts">
                                      {t.attachments.map((att, ai) => (
                                        <button
                                          key={ai}
                                          type="button"
                                          className="btn-xs"
                                          title={att.name}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onOpenUriInEditPass
                                              ? onOpenUriInEditPass(att.uri, att.name)
                                              : onOpenUriInFilePass(att.uri);
                                          }}
                                        >
                                          <span className="att-label">{att.name}</span>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                  <div className="kanban-move-row" onClick={(e) => e.stopPropagation()}>
                                    <select
                                      className="lang-select"
                                      value={colIds.has(t.status) ? t.status : col.id}
                                      onChange={(e) => handleTaskStatus(t, e.target.value)}
                                    >
                                      {activeBoard.columns.map((c) => (
                                        <option key={c.id} value={c.id}>
                                          {c.name}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {taskLayout === "list" && (() => {
                  const firstCol = activeBoard.columns[0]?.id || "todo";
                  const doneCol = activeBoard.columns.find((c) => c.is_done)?.id || activeBoard.columns[activeBoard.columns.length - 1]?.id || "done";
                  return (
                    <div className="prj-list-table">
                      {filteredTasks.map((t) => {
                        const isDone = activeDoneColIds.has(t.status);
                        return (
                          <div
                            key={t.id}
                            className="prj-list-row"
                            style={{ cursor: "pointer" }}
                            onClick={() => setTaskModalState({ open: true, task: t })}
                          >
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTaskStatus(t, isDone ? firstCol : doneCol);
                              }}
                            >
                              {isDone ? (
                                <CheckCircle2 size={16} color="#16a34a" />
                              ) : (
                                <Circle size={16} />
                              )}
                            </button>
                            <div style={{ flex: 1, minWidth: 160 }}>
                              <strong
                                style={{
                                  textDecoration: isDone ? "line-through" : undefined,
                                }}
                              >
                                {t.title}
                              </strong>
                              {t.description && (
                                <div className="muted-sm truncate">{t.description}</div>
                              )}
                            </div>
                            {t.folder_uri && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenUriInFilePass(t.folder_uri);
                                }}
                              >
                                <FolderOpen size={11} /> {tr("Mappa", "Folder")}
                              </button>
                            )}
                            <span className="pill-badge">{t.priority}</span>
                            {t.assignee && <span className="pill-badge">@{t.assignee}</span>}
                            {t.due_date && <span className="pill-badge">{t.due_date}</span>}
                            <select
                              className="lang-select"
                              value={t.status}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => handleTaskStatus(t, e.target.value)}
                            >
                              {activeBoard.columns.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                              {!activeBoard.columns.some((c) => c.id === t.status) && (
                                <option value={t.status}>{t.status}</option>
                              )}
                            </select>
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteTask(t.id);
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {taskLayout === "table" && (
                  <div className="prj-table-wrap">
                    <table className="prj-data-table">
                      <thead>
                        <tr>
                          <th>{tr("Feladat", "Task")}</th>
                          <th>{tr("Állapot", "Status")}</th>
                          <th>{tr("Prioritás", "Priority")}</th>
                          <th>{tr("Felelős", "Assignee")}</th>
                          <th>{tr("Határidő", "Due Date")}</th>
                          <th>{tr("Mappa / Checklist", "Folder / Checklist")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredTasks.map((t) => (
                          <tr
                            key={t.id}
                            onClick={() => setTaskModalState({ open: true, task: t })}
                          >
                            <td>
                              <strong>{t.title}</strong>
                            </td>
                            <td onClick={(e) => e.stopPropagation()}>
                              <select
                                className="lang-select"
                                value={t.status}
                                onChange={(e) => handleTaskStatus(t, e.target.value)}
                              >
                                {activeBoard.columns.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                                {!activeBoard.columns.some((c) => c.id === t.status) && (
                                  <option value={t.status}>{t.status}</option>
                                )}
                              </select>
                            </td>
                            <td>
                              <span className="pill-badge">{t.priority}</span>
                            </td>
                            <td>{t.assignee || "—"}</td>
                            <td>{t.due_date || "—"}</td>
                            <td>
                              <div style={{ display: "flex", gap: 4 }}>
                                {t.folder_uri && (
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenUriInFilePass(t.folder_uri);
                                    }}
                                  >
                                    {tr("Mappa", "Folder")}
                                  </button>
                                )}
                                {t.checklist.length > 0 && (
                                  <span className="pill-badge">
                                    {t.checklist.filter((c) => c.done).length}/{t.checklist.length}
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {taskLayout === "timeline" && (
                  <div className="prj-timeline-list">
                    {filteredTasks
                      .toSorted((a, b) =>
                        (a.due_date || "9999-99-99").localeCompare(b.due_date || "9999-99-99")
                      )
                      .map((t) => {
                        const colLabel =
                          activeBoard.columns.find((c) => c.id === t.status)?.name || t.status;
                        return (
                          <div
                            key={t.id}
                            className="prj-timeline-row"
                            onClick={() => setTaskModalState({ open: true, task: t })}
                          >
                            <div className="prj-timeline-date">
                              <Calendar size={13} />
                              <strong>{t.due_date || tr("Határidő nélkül", "No due date")}</strong>
                            </div>
                            <div className="prj-timeline-card">
                              <strong>{t.title}</strong>
                              <div className="muted-sm">
                                {colLabel} · {t.priority}
                                {t.assignee ? ` · @${t.assignee}` : ""}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            )}

            {tab === "subprojects" && (
              <div className="prj-subprojects-panel">
                <form className="drive-detail-card" onSubmit={handleCreateSubprojectInTab}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                    <h4 style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
                      <GitBranch size={16} color={activeProject.color} />
                      <span>
                        {trf("Alprojekt létrehozása a(z) \"{0}\" projekten belül", "Create Subproject inside \"{0}\"", [activeProject.name])}
                      </span>
                    </h4>
                    <span className="muted-sm">
                      {tr("Testreszabott alap Kanban táblával indul", "Starts with tailored Kanban board")}
                    </span>
                  </div>

                  <div className="prj-preset-chips" style={{ marginBottom: 10 }}>
                    {DEPARTMENT_PRESETS.map((preset) => {
                      const active = subDept === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`prj-preset-chip ${active ? "active" : ""}`}
                          onClick={() => {
                            setSubDept(preset.id);
                            setSubColor(preset.color);
                            setSubTplId(preset.templateId);
                            setSubName(
                              trf("{0} · {1}", "{0} · {1}", [
                                activeProject.name,
                                tr(preset.labelHu, preset.labelEn),
                              ])
                            );
                          }}
                        >
                          <span className="prj-dot" style={{ background: preset.color }} />
                          <span>{tr(preset.labelHu, preset.labelEn)}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="prj-task-composer">
                    <input
                      required
                      value={subName}
                      onChange={(e) => setSubName(e.target.value)}
                      placeholder={
                        tr("Alprojekt neve (pl. Pénzügy, Marketing, Sales, Gyártás, Logisztika)*", "Subproject name*")
                      }
                      style={{ flex: 2, minWidth: 220 }}
                    />
                    <select
                      value={subDept}
                      onChange={(e) => {
                        const v = e.target.value;
                        setSubDept(v);
                        const preset = DEPARTMENT_PRESETS.find((d) => d.id === v);
                        if (preset) {
                          setSubColor(preset.color);
                          setSubTplId(preset.templateId);
                        }
                      }}
                    >
                      <option value="">{tr("Egyéni részleg", "Custom dept")}</option>
                      {DEPARTMENT_PRESETS.map((d) => (
                        <option key={d.id} value={d.id}>
                          {tr(d.labelHu, d.labelEn)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={subTplId}
                      onChange={(e) => setSubTplId(e.target.value)}
                      title={tr("Kezdő Kanban board sablon", "Starter Kanban board template")}
                    >
                      {BOARD_TEMPLATES.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {trf("Tábla: {0}", "Board: {0}", [tr(tpl.labelHu, tpl.labelEn)])}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className="btn-sm primary">
                      <Plus size={14} /> {tr("Alprojekt felvétele", "Add Subproject")}
                    </button>
                  </div>
                </form>

                {subprojectsOfActive.length === 0 ? (
                  <div className="superapp-empty" style={{ minHeight: 190 }}>
                    <GitBranch size={34} strokeWidth={1.4} />
                    <h3>{tr("Még nincs alprojekt ennél a projektnél", "No subprojects yet")}</h3>
                    <p>
                      {tr("Kattints felül egy részleg-sablonra (Pénzügy, Marketing, Sales, Gyártás, Logisztika…), és hozd létre külön Kanban táblákkal és felelősökkel.", "Pick a department preset above to create subprojects with custom Kanban boards.")}
                    </p>
                  </div>
                ) : (
                  <div className="prj-subprojects-grid">
                    {subprojectsOfActive.map((sub) => {
                      const subDoneSet = getDoneColSet(sub, lang);
                      const subDone = sub.tasks.filter((t) => subDoneSet.has(t.status)).length;
                      const subPct = sub.tasks.length
                        ? Math.round((subDone / sub.tasks.length) * 100)
                        : 0;
                      const subChildren = (childrenByParent.get(sub.id) || []).length;
                      const subBoards = normalizeProjectBoards(sub.boards, lang).length;
                      return (
                        <div
                          key={sub.id}
                          className="prj-subproject-card"
                          style={{ borderTop: `3px solid ${sub.color}` }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                              <span className="prj-dot" style={{ background: sub.color }} />
                              <strong className="truncate">{sub.name}</strong>
                            </div>
                            {sub.department && (
                              <span className="prj-dept-badge" style={{ borderColor: sub.color }}>
                                {departmentLabel(sub.department, lang)}
                              </span>
                            )}
                          </div>
                          {sub.description && (
                            <div className="muted-sm truncate">{sub.description}</div>
                          )}
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <span className="pill-badge">
                              {subDone}/{sub.tasks.length} {tr("feladat", "tasks")}
                            </span>
                            <span className="pill-badge">
                              <Columns3 size={10} /> {subBoards} {tr("tábla", "board")}
                            </span>
                            {subChildren > 0 && (
                              <span className="pill-badge">
                                <GitBranch size={10} /> {subChildren}
                              </span>
                            )}
                          </div>
                          <div className="prj-progress-track">
                            <div
                              className="prj-progress-fill"
                              style={{ width: `${subPct}%`, background: sub.color }}
                            />
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 6, marginTop: 4 }}>
                            <button
                              type="button"
                              className="btn-sm primary"
                              onClick={() => {
                                setSelectedId(sub.id);
                                setTab("tasks");
                              }}
                            >
                              {tr("Megnyitás", "Open")} →
                            </button>
                            <button
                              type="button"
                              className="btn-sm danger"
                              onClick={() => handleDeleteProject(sub)}
                              title={tr("Alprojekt törlése", "Delete subproject")}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {tab === "folders" && (
              <div className="prj-folders-panel">
                <form className="prj-folder-form" onSubmit={handleAddFolder}>
                  <input
                    value={folderLabel}
                    onChange={(e) => setFolderLabel(e.target.value)}
                    placeholder={tr("Megjelenő név (pl. Grafika USB)", "Label")}
                  />
                  <input
                    required
                    value={folderUri}
                    onChange={(e) => setFolderUri(e.target.value)}
                    placeholder="local:///..., /Volumes/..., https://drive.google.com/..."
                    style={{ flex: 2 }}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setFolderPickerOpen(true)}
                  >
                    <FolderOpen size={13} /> {t("picker.browse")}
                  </button>
                  <select
                    value={folderKind}
                    onChange={(e) =>
                      setFolderKind(e.target.value as "local" | "drive" | "p2p" | "cloud")
                    }
                  >
                    <option value="local">{tr("Helyi mappa", "Local Folder")}</option>
                    <option value="drive">{tr("Külső meghajtó / Pendrive", "External Drive / USB")}</option>
                    <option value="p2p">P2P Sync</option>
                    <option value="cloud">{tr("Google Drive / Felhő / S3", "Google Drive / Cloud / S3")}</option>
                  </select>
                  <input
                    value={folderMachine}
                    onChange={(e) => setFolderMachine(e.target.value)}
                    placeholder={tr("Gép neve (opcionális)", "Machine name")}
                  />
                  <button type="submit" className="btn-sm primary">
                    <FolderPlus size={14} /> {tr("Csatolás", "Attach")}
                  </button>
                </form>

                <div className="quick-pick-row">
                  <span className="muted-sm">{tr("Gyors csatolás:", "Quick attach:")}</span>
                  {activeLocalUri && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        setFolderUri(activeLocalUri);
                        setFolderLabel(tr("Aktív FilePass mappa", "Active FilePass folder"));
                        setFolderKind("local");
                      }}
                    >
                      {tr("+ Aktív FilePass panel", "+ Active FilePass pane")}
                    </button>
                  )}
                  {volumes.slice(0, 4).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        setFolderUri(v.uri);
                        setFolderLabel(v.label);
                        setFolderKind(v.is_removable ? "drive" : "local");
                      }}
                    >
                      + {v.label}
                    </button>
                  ))}
                  {drives.slice(0, 3).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        setFolderUri(
                          d.last_mount_path
                            ? `local://${d.last_mount_path.replace(/\\/g, "/")}`
                            : d.id
                        );
                        setFolderLabel(`${d.label} (${d.last_device_name})`);
                        setFolderKind("drive");
                        setFolderMachine(d.last_device_name);
                      }}
                    >
                      <Disc3 size={11} /> {d.label}
                    </button>
                  ))}
                </div>

                <div className="prj-folder-grid">
                  {activeProject.folders.length === 0 ? (
                    <div className="muted-sm">
                      {tr("Nincs még csatolt mappa ehhez a projekthez.", "No folders attached to this project yet.")}
                    </div>
                  ) : (
                    activeProject.folders.map((f) => (
                      <div key={f.id} className="prj-folder-card">
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {f.kind === "cloud" ? (
                            <Cloud size={18} color="#2563eb" />
                          ) : f.kind === "drive" ? (
                            <Disc3 size={18} color="#059669" />
                          ) : (
                            <FolderOpen size={18} color="#d97706" />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <strong className="truncate">{f.label}</strong>
                            <div className="muted-sm truncate">{f.uri}</div>
                          </div>
                          <span className="pill-badge">{f.kind}</span>
                        </div>
                        {f.machine_name && (
                          <div className="muted-sm">
                            {tr("Gép:", "Machine:")} {f.machine_name}
                          </div>
                        )}
                        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                          {(f.uri || "").startsWith("http") ? (
                            <a
                              href={f.uri}
                              target="_blank"
                              rel="noreferrer"
                              className="btn-sm"
                            >
                              <ExternalLink size={13} /> {tr("Megnyitás", "Open")}
                            </a>
                          ) : (
                            <button
                              type="button"
                              className="btn-sm primary"
                              onClick={() => onOpenUriInFilePass(f.uri)}
                            >
                              <FolderOpen size={13} /> {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-sm danger"
                            onClick={() => handleDeleteFolder(f.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {tab === "overview" && (
              <div className="prj-datasheet-container">
                <div className="drive-detail-card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                    <h4>{tr("Projekt Adatlap", "Project Datasheet")}</h4>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!dsDirty}
                      onClick={handleSaveDatasheet}
                    >
                      <Save size={14} /> {tr("Adatlap mentése", "Save Datasheet")}
                    </button>
                  </div>
                  <div className="prj-datasheet-grid">
                    <div className="task-modal-field">
                      <label>{tr("Ügyfél / Megrendelő", "Client")}</label>
                      <input
                        value={dsClient}
                        onChange={(e) => {
                          setDsClient(e.target.value);
                          setDsDirty(true);
                        }}
                        placeholder={tr("Cégnév vagy partner", "Company or client name")}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Projektvezető / Felelős", "Project Owner / Lead")}</label>
                      <input
                        value={dsOwner}
                        onChange={(e) => {
                          setDsOwner(e.target.value);
                          setDsDirty(true);
                        }}
                        placeholder={tr("Projektvezető neve", "Owner name")}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Prioritás", "Priority")}</label>
                      <select
                        value={dsPriority}
                        onChange={(e) => {
                          setDsPriority(e.target.value);
                          setDsDirty(true);
                        }}
                      >
                        <option value="low">{tr("Alacsony", "Low")}</option>
                        <option value="medium">{tr("Közepes", "Medium")}</option>
                        <option value="high">{tr("Magas", "High")}</option>
                        <option value="urgent">{tr("Sürgős", "Urgent")}</option>
                      </select>
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Kezdés dátuma", "Start Date")}</label>
                      <input
                        type="date"
                        value={dsStart}
                        onChange={(e) => {
                          setDsStart(e.target.value);
                          setDsDirty(true);
                        }}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Határidő", "Due Date")}</label>
                      <input
                        type="date"
                        value={dsDue}
                        onChange={(e) => {
                          setDsDue(e.target.value);
                          setDsDirty(true);
                        }}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Költségkeret / Órakeret", "Budget / Hours")}</label>
                      <input
                        value={dsBudget}
                        onChange={(e) => {
                          setDsBudget(e.target.value);
                          setDsDirty(true);
                        }}
                        placeholder={tr("pl. 40 óra / 1.2M Ft", "e.g. 40h / $3,000")}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Git / Munkatér URL", "Git / Workspace URL")}</label>
                      <input
                        value={dsRepoUrl}
                        onChange={(e) => {
                          setDsRepoUrl(e.target.value);
                          setDsDirty(true);
                        }}
                        placeholder="https://github.com/..."
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Címkék (vesszővel)", "Tags (comma-separated)")}</label>
                      <input
                        value={dsTagsText}
                        onChange={(e) => {
                          setDsTagsText(e.target.value);
                          setDsDirty(true);
                        }}
                        placeholder={tr("ai, ügyfél, Q4", "ai, client, Q4")}
                      />
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Szülő projekt (hierarchia)", "Parent Project")}</label>
                      <select
                        value={dsParentId}
                        onChange={(e) => {
                          setDsParentId(e.target.value);
                          setDsDirty(true);
                        }}
                      >
                        <option value="">{tr("Főprojekt (nincs szülő)", "Top-level (None)")}</option>
                        {projects
                          .filter((p) => !descendantIdsOfActive.has(p.id))
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {localizeBuiltinProjectName(p.name, tr)}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Terület / Részleg", "Department")}</label>
                      <select
                        value={dsDepartment}
                        onChange={(e) => {
                          setDsDepartment(e.target.value);
                          setDsDirty(true);
                        }}
                      >
                        <option value="">{tr("Nincs megadva", "None")}</option>
                        {DEPARTMENT_PRESETS.map((d) => (
                          <option key={d.id} value={d.id}>
                            {tr(d.labelHu, d.labelEn)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="task-modal-field" style={{ marginTop: 10 }}>
                    <label>
                      <Users size={12} /> {tr("Csapattagok", "Team Members")} ({dsMembers.length})
                    </label>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      {dsMembers.map((m) => (
                        <span key={m} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                          @{m}
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => {
                              setDsMembers((prev) => prev.filter((x) => x !== m));
                              setDsDirty(true);
                            }}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                      <select
                        value=""
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v && !dsMembers.includes(v)) {
                            setDsMembers((prev) => [...prev, v]);
                            setDsDirty(true);
                          }
                        }}
                      >
                        <option value="">{tr("+ Névjegyekből…", "+ From Contacts…")}</option>
                        {contacts.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <input
                        value={newMemberInput}
                        onChange={(e) => setNewMemberInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === "Enter" && newMemberInput.trim()) {
                            e.preventDefault();
                            if (!dsMembers.includes(newMemberInput.trim())) {
                              setDsMembers((prev) => [...prev, newMemberInput.trim()]);
                              setDsDirty(true);
                            }
                            setNewMemberInput("");
                          }
                        }}
                        placeholder={tr("Tag hozzáadása + Enter", "Add member + Enter")}
                        style={{ width: 160 }}
                      />
                    </div>
                  </div>
                </div>

                <div className="prj-overview-split">
                  <div className="prj-overview-editor">
                    <strong style={{ display: "block", marginBottom: 6 }}>
                      {tr("Projekt leírás (Markdown)", "Project Description (Markdown)")}
                    </strong>
                    <textarea
                      value={dsDesc}
                      onChange={(e) => {
                        setDsDesc(e.target.value);
                        setDsDirty(true);
                      }}
                      rows={13}
                      placeholder={
                        tr("Írd le a projekt céljait, mérföldköveit...", "Write project goals...")
                      }
                    />
                  </div>
                  <div className="prj-overview-preview">
                    <strong style={{ display: "block", marginBottom: 6 }}>
                      {tr("Előnézet", "Preview")}
                    </strong>
                    <SharedMarkdownPreview
                      content={
                        dsDesc || (tr("_Még nincs projektleírás._", "_No description yet._"))
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            {tab === "agents" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <form
                  className="prj-overview-card"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!agentSelectId || !agentPrompt.trim()) return;
                    setAgentBusy(true);
                    try {
                      const res = await api.dispatchAgentSession({
                        agent_id: agentSelectId,
                        project_id: activeProject.id,
                        title: agentTitle.trim() || trf("{0} · Agent feladat", "{0} · Agent task", [activeProject.name]),
                        prompt: agentPrompt.trim(),
                        execute_live: agentExecLive,
                      });
                      setAgentSessions((prev) => [res.session, ...prev]);
                      setAgentTitle("");
                      setAgentPrompt("");
                      onShowToast(
                        tr("Agent Session elindítva és rögzítve a TalkPass-ban!", "Agent session dispatched & recorded in TalkPass!")
                      );
                    } catch (err) {
                      onShowToast(String(err));
                    } finally {
                      setAgentBusy(false);
                    }
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <Bot size={16} />
                    <strong>
                      {tr("Kétirányú Agent kommunikáció — Feladat kiosztása + TalkPass naplózás", "Two-way Agent Dispatch & TalkPass Logging")}
                    </strong>
                  </div>
                  <div className="prj-datasheet-grid">
                    <div className="task-modal-field">
                      <label>{tr("Agent / Lokális modell", "Agent / Local Model")}</label>
                      <select
                        value={agentSelectId}
                        onChange={(e) => setAgentSelectId(e.target.value)}
                        required
                      >
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.provider} · {a.status})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="task-modal-field">
                      <label>{tr("Session címe", "Session Title")}</label>
                      <input
                        value={agentTitle}
                        onChange={(e) => setAgentTitle(e.target.value)}
                        placeholder={trf("pl. {0} backlog feldolgozás", "e.g. {0} backlog triage", [activeProject.name])}
                      />
                    </div>
                  </div>
                  <div className="task-modal-field" style={{ marginTop: 8 }}>
                    <label>{tr("Utasítás / Prompt az Agentnek", "Prompt for Agent")}</label>
                    <textarea
                      rows={3}
                      value={agentPrompt}
                      onChange={(e) => setAgentPrompt(e.target.value)}
                      placeholder={tr(
                        "- [ ] Készíts unit tesztet... vagy kérj elemzést a projekthez",
                        "- [ ] Write unit tests... or analyze this project"
                      )}
                      required
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, gap: 10, flexWrap: "wrap" }}>
                    <label className="checkbox-inline" style={{ margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={agentExecLive}
                        onChange={(e) => setAgentExecLive(e.target.checked)}
                      />
                      <span>
                        {tr(
                          "Élő futtatás (Ollama / MLX esetén; egyébként MCP várólista)",
                          "Run live (Ollama / MLX; otherwise MCP queue)"
                        )}
                      </span>
                    </label>
                    <button type="submit" className="btn-primary" disabled={agentBusy || !agentSelectId}>
                      <Send size={14} />
                      <span>
                        {agentBusy
                          ? tr("Küldés...", "Sending...")
                          : tr("Kiosztás Agentnek (+ TalkPass)", "Dispatch to Agent (+ TalkPass)")}
                      </span>
                    </button>
                  </div>
                </form>

                {agentSessions
                  .filter((s) => s.project_id === activeProject.id)
                  .map((sess) => {
                    const draft = ingestDrafts[sess.id] ?? (sess.response_text || "");
                    return (
                      <div key={sess.id} className="prj-overview-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <div>
                            <strong>{sess.title}</strong>
                            <div className="muted-sm" style={{ display: "flex", gap: 6, marginTop: 3 }}>
                              <span className="pill-badge">{sess.agent_name}</span>
                              <span className="pill-badge">{sess.status}</span>
                              {(sess.ingested_tasks?.length ?? 0) > 0 && (
                                <span className="pill-badge">
                                  {sess.ingested_tasks.length} {tr("bevett feladat", "ingested tasks")}
                                </span>
                              )}
                            </div>
                          </div>
                          {onOpenTalkPass && (
                            <button type="button" className="btn-sm" onClick={onOpenTalkPass}>
                              <MessageSquare size={13} /> TalkPass Session
                            </button>
                          )}
                        </div>
                        <pre
                          style={{
                            margin: "8px 0",
                            padding: 8,
                            borderRadius: 8,
                            background: "var(--bg-elevated)",
                            whiteSpace: "pre-wrap",
                            fontSize: 12,
                          }}
                        >
                          {sess.prompt}
                        </pre>
                        <textarea
                          rows={3}
                          style={{ width: "100%" }}
                          value={draft}
                          onChange={(e) =>
                            setIngestDrafts((prev) => ({ ...prev, [sess.id]: e.target.value }))
                          }
                          placeholder={tr(
                            "- [ ] Agent javasolt feladat bevétele...",
                            "- [ ] Ingest agent-suggested task..."
                          )}
                        />
                        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}>
                          <button
                            type="button"
                            className="btn-sm primary"
                            onClick={async () => {
                              if (!draft.trim()) return;
                              const res = await api.ingestAgentTasks(sess.id, { raw_text: draft });
                              setAgentSessions((prev) =>
                                prev.map((x) => (x.id === sess.id ? res.session : x))
                              );
                              setProjects((prev) =>
                                prev.map((p) =>
                                  p.id === activeProject.id
                                    ? { ...p, tasks: [...res.created_tasks, ...p.tasks] }
                                    : p
                                )
                              );
                              onShowToast(
                                trf("{0} feladat bevéve és TalkPass-ban rögzítve!", "Ingested {0} tasks!", [res.created_tasks.length])
                              );
                            }}
                          >
                            <CheckSquare size={13} />
                            <span>
                              {tr(
                                "Feladatok bevétele ebbe a projektbe (+ TalkPass)",
                                "Ingest tasks into project (+ TalkPass)"
                              )}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </>
        )}
      </section>

      {boardEditorState.open && activeProject && (
        <KanbanBoardEditorModal
          board={boardEditorState.board}
          canDelete={boardsForActive.length > 1}
          onSave={handleSaveBoard}
          onDelete={handleDeleteBoard}
          onClose={() => setBoardEditorState({ open: false, board: null })}
        />
      )}

      {taskModalState.open && activeProject && (
        <TaskDetailModal
          key={taskModalState.task?.id || "new"}
          project={activeProject}
          task={taskModalState.task}
          notes={projectNotes}
          activeBoardId={activeBoard?.id}
          defaultStatus={taskModalState.defaultStatus}
          contacts={contacts}
          volumes={volumes}
          drives={drives}
          activeLocalUri={activeLocalUri}
          onOpenUriInFilePass={onOpenUriInFilePass}
          onOpenUriInEditPass={onOpenUriInEditPass}
          onSelectTask={(nextTask) =>
            setTaskModalState({ open: true, task: nextTask })
          }
          onCreateSubtask={async (parentTaskId, subTitle) => {
            const targetBoard = activeBoard || boardsForActive[0];
            const created = await api.createProjectTask(activeProject.id, {
              title: subTitle,
              board_id: taskModalState.task?.board_id || targetBoard?.id || "default",
              parent_task_id: parentTaskId,
              status: targetBoard?.columns?.[0]?.id || "todo",
              priority: taskModalState.task?.priority || "medium",
              source_ref: `subtask:${parentTaskId}`,
            });
            setProjects((prev) =>
              prev.map((p) =>
                p.id === activeProject.id ? { ...p, tasks: [created, ...p.tasks] } : p
              )
            );
            onShowToast(trf("Alfeladat létrehozva: {0}", "Sub-task created: {0}", [created.title]));
            return created;
          }}
          onToggleSubtaskStatus={async (sub) => {
            const nextStatus = sub.status === "done" ? "todo" : "done";
            const updated = await api.updateProjectTask(activeProject.id, sub.id, {
              status: nextStatus,
            });
            setProjects((prev) =>
              prev.map((p) =>
                p.id === activeProject.id
                  ? { ...p, tasks: p.tasks.map((x) => (x.id === updated.id ? updated : x)) }
                  : p
              )
            );
          }}
          onCreateTaskSubnote={async (taskId, projectId, noteTitle, noteBody) => {
            const created = await api.createNote({
              title: noteTitle,
              body: noteBody,
              linked_project_id: projectId,
              linked_task_id: taskId,
            });
            setProjectNotes((prev) => [created, ...prev]);
            onShowToast(tr("Aljegyzet hozzáadva a feladathoz.", "Sub-note added to task."));
            return created;
          }}
          onSave={handleSaveTaskDetail}
          onDelete={handleDeleteTask}
          onDispatchedToAgent={() => {
            void loadAll();
            setTab("agents");
            onShowToast(tr("Feladat kiosztva Agentnek és rögzítve a TalkPass-ban!", "Dispatched!"));
          }}
          onClose={() => setTaskModalState({ open: false, task: null })}
        />
      )}
      {folderPickerOpen && activeProject && (
        <FolderPickerModal
          multiple
          initialUri={folderUri || activeLocalUri || "local:///"}
          onSelect={(uri) => {
            setFolderUri(uri);
            if (!folderLabel.trim()) {
              setFolderLabel(uri.replace(/\/+$/, "").split("/").pop() || tr("Mappa", "Folder"));
            }
          }}
          onSelectMultiple={async (uris) => {
            if (uris.length === 1) {
              setFolderUri(uris[0]);
              if (!folderLabel.trim()) {
                setFolderLabel(uris[0].replace(/\/+$/, "").split("/").pop() || tr("Mappa", "Folder"));
              }
              return;
            }
            for (const uri of uris) {
              const label = uri.replace(/\/+$/, "").split("/").pop() || uri;
              const added = await api.addProjectFolder(activeProject.id, {
                label,
                uri,
                kind: "local",
              });
              setProjects((prev) =>
                prev.map((p) =>
                  p.id === activeProject.id ? { ...p, folders: [...p.folders, added] } : p
                )
              );
            }
            onShowToast(`${uris.length} ${tr("mappa csatolva.", "folders attached.")}`);
          }}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}

      {showImportWizard && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 540, width: "92%" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong style={{ fontSize: 15 }}>
                {tr("Projekt Import (Zero-to-Kanban)", "Project Import (Zero-to-Kanban)")}
              </strong>
              <button
                type="button"
                className="icon-btn"
                aria-label={tr("Bezárás", "Close")}
                onClick={() => setShowImportWizard(false)}
              >
                <X size={15} />
              </button>
            </div>
            <p className="muted-sm" style={{ marginTop: 4 }}>
              {tr(
                "6 lépéses varázsló: mappa szkennelés, ecc_shield titok-ellenőrzés, privát alapértelmezés és kezdő [Epic] kártya.",
                "6-step wizard: folder scan, ecc_shield secret check, private-by-default gate, and starter [Epic] card."
              )}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>{tr("Helyi projekt mappa útvonala", "Local project folder path")}</span>
                <input
                  value={importPath}
                  onChange={(e) => {
                    setImportPath(e.target.value);
                    setImportPreview(null);
                  }}
                  placeholder="/Users/…/my-project"
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>{tr("Projekt neve (opcionális)", "Project name (optional)")}</span>
                <input
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder={tr("Üresen a mappa neve lesz", "Defaults to folder name")}
                />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={importPrivate}
                  onChange={(e) => setImportPrivate(e.target.checked)}
                />
                {tr("Privát alapértelmezés (L-MOD biztonsági kapu)", "Private by default (safety gate)")}
              </label>
              {importError && (
                <div style={{ fontSize: 12, color: "var(--danger, #dc2626)" }}>{importError}</div>
              )}
              {importPreview && (
                <div
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 10,
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong>{importPreview.project_name}</strong> ·{" "}
                    {trf("{0} fájl vizsgálva", "{0} files scanned", [importPreview.files_scanned])}
                  </div>
                  {importPreview.stacks && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {importPreview.stacks.rust && <span className="pill-badge primary">{"Rust"}</span>}
                      {importPreview.stacks.typescript && <span className="pill-badge primary">{"TypeScript"}</span>}
                      {importPreview.stacks.python && <span className="pill-badge primary">{"Python"}</span>}
                    </div>
                  )}
                  {importPreview.secret_warnings.length > 0 ? (
                    <div style={{ color: "#b45309" }}>
                      {trf("{0} titok-figyelmeztetés (ecc_shield):", "{0} secret warnings (ecc_shield):", [
                        importPreview.secret_warnings.length,
                      ])}
                      <ul style={{ margin: "4px 0 0 18px" }}>
                        {importPreview.secret_warnings.slice(0, 5).map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div style={{ color: "#15803d" }}>
                      {tr("Nem található nyílt titok (ecc_shield OK).", "No exposed secrets found (ecc_shield OK).")}
                    </div>
                  )}
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={importBusy || !importPath.trim()}
                  onClick={async () => {
                    setImportBusy(true);
                    setImportError("");
                    try {
                      const prev = await api.runProjectImportWizard({
                        local_path: importPath.trim(),
                        project_name: importName.trim(),
                        is_private: importPrivate,
                        dry_run: true,
                      });
                      setImportPreview(prev);
                    } catch (e) {
                      setImportError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setImportBusy(false);
                    }
                  }}
                >
                  {tr("Előnézet & vizsgálat", "Preview & Scan")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={importBusy || !importPath.trim() || !importPreview}
                  onClick={async () => {
                    setImportBusy(true);
                    setImportError("");
                    try {
                      const res = await api.runProjectImportWizard({
                        local_path: importPath.trim(),
                        project_name: importName.trim(),
                        is_private: importPrivate,
                        dry_run: false,
                      });
                      setShowImportWizard(false);
                      setImportPreview(null);
                      setImportPath("");
                      setImportName("");
                      await loadAll();
                      onShowToast(
                        trf("Projekt importálva: {0}", "Project imported: {0}", [
                          res.project?.name || res.project_name,
                        ])
                      );
                    } catch (e) {
                      setImportError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setImportBusy(false);
                    }
                  }}
                >
                  {tr("Projekt létrehozása", "Create Project")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
