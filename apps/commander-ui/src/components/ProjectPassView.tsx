import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Calendar,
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
  Table,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  AgentDto,
  AgentSessionDto,
  ContactDto,
  DriveSummaryDto,
  KanbanBoardDto,
  NoteDto,
  ProjectDto,
  ProjectTaskDto,
  VolumeInfo,
} from "../types/api";
import { SharedMarkdownPreview } from "../utils/markdown";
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
  pendingAttachment?: PendingProjectAttachment | null;
  onClearPendingAttachment?: () => void;
  initialProjectId?: string | null;
  activeLocalUri?: string;
  onOpenUriInFilePass: (uri: string) => void;
  onOpenUriInEditPass?: (uri: string, name: string) => void;
  onOpenTalkPass?: () => void;
  onShowToast: (msg: string) => void;
}

const COLORS = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#db2777", "#0891b2"];

function getDoneColSet(prj: ProjectDto, isHu: boolean): Set<string> {
  const boards = normalizeProjectBoards(prj.boards, isHu);
  const doneIds = boards.flatMap((b) =>
    b.columns.filter((c) => c.is_done).map((c) => c.id)
  );
  return new Set(doneIds.length > 0 ? doneIds : ["done"]);
}

export const ProjectPassView: React.FC<ProjectPassViewProps> = ({
  pendingAttachment,
  onClearPendingAttachment,
  initialProjectId,
  activeLocalUri,
  onOpenUriInFilePass,
  onOpenUriInEditPass,
  onOpenTalkPass,
  onShowToast,
}) => {
  const { lang, t, tr } = useI18n();
  const isHu = lang === "hu";

  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [projectNotes, setProjectNotes] = useState<NoteDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [drives, setDrives] = useState<DriveSummaryDto[]>([]);
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [agentSessions, setAgentSessions] = useState<AgentSessionDto[]>([]);
  const [agentSelectId, setAgentSelectId] = useState("");
  const [agentPrompt, setAgentPrompt] = useState("");
  const [agentTitle, setAgentTitle] = useState("");
  const [agentExecLive, setAgentExecLive] = useState(true);
  const [agentBusy, setAgentBusy] = useState(false);
  const [ingestDrafts, setIngestDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string>("");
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
    setLoading(true);
    try {
      const [prjs, nts, cnts, drvs, vols, ags, sess] = await Promise.all([
        api.listProjects(),
        api.listNotes().catch(() => []),
        api.listContacts().catch(() => []),
        api.drivesList().catch(() => []),
        api.listVolumes().catch(() => []),
        api.listAgents().catch(() => []),
        api.listAgentSessions().catch(() => []),
      ]);
      setProjects(prjs);
      setProjectNotes(nts);
      setContacts(cnts);
      setDrives(drvs);
      setVolumes(vols);
      setAgents(ags);
      setAgentSessions(sess);
      if (ags.length > 0 && !agentSelectId) {
        setAgentSelectId(ags[0].id);
      }
      if (initialProjectId && prjs.some((p) => p.id === initialProjectId)) {
        setSelectedId(initialProjectId);
      } else if (prjs.length > 0 && (!selectedId || !prjs.some((p) => p.id === selectedId))) {
        setSelectedId(prjs[0].id);
      }
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [agentSelectId, initialProjectId, onShowToast, selectedId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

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
    () => (activeProject ? normalizeProjectBoards(activeProject.boards, isHu) : []),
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
        departmentLabel(p.department, isHu).toLowerCase().includes(q) ||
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
        ? [instantiateBoardFromTemplate(tpl, isHu, "default")]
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
        isHu
          ? `${created.parent_id ? "Alprojekt" : "Projekt"} létrehozva: ${created.name}`
          : `Created: ${created.name}`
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
        boards: [instantiateBoardFromTemplate(tpl, isHu, "default")],
      });
      setProjects((prev) => [created, ...prev]);
      setCollapsedNodes((prev) => ({ ...prev, [activeProject.id]: false }));
      setSubName("");
      onShowToast(
        isHu
          ? `Alprojekt létrehozva: ${created.name}`
          : `Subproject created: ${created.name}`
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
    const currentBoards = normalizeProjectBoards(activeProject.boards, isHu);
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
      isHu
        ? `Kanban board elmentve: ${savedBoard.name}`
        : `Board saved: ${savedBoard.name}`
    );
  };

  const handleDeleteBoard = async (boardId: string) => {
    if (!activeProject) return;
    const currentBoards = normalizeProjectBoards(activeProject.boards, isHu);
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
    onShowToast(isHu ? "Kanban board törölve." : "Board deleted.");
  };

  const handleDeleteProject = async (prj: ProjectDto) => {
    if (
      !window.confirm(
        isHu
          ? `Biztosan törlöd a(z) "${prj.name}" projektet az összes feladatával együtt?`
          : `Delete project "${prj.name}" and all its tasks?`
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
      onShowToast(isHu ? "Projekt törölve." : "Project deleted.");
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
        assignee: taskAssignee,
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
      onShowToast(isHu ? "Feladat frissítve." : "Task updated.");
    } else {
      const created = await api.createProjectTask(activeProject.id, {
        ...payload,
        source_ref: "projectpass-modal",
      });
      setProjects((prev) =>
        prev.map((p) => (p.id === activeProject.id ? { ...p, tasks: [created, ...p.tasks] } : p))
      );
      onShowToast(isHu ? "Részletes feladat létrehozva." : "Task created.");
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
      onShowToast(isHu ? "Feladat törölve." : "Task deleted.");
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
      onShowToast(isHu ? "Mappa csatolva a projekthez." : "Folder linked to project.");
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
      onShowToast(isHu ? "Projekt adatlap elmentve." : "Project datasheet saved.");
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
        onShowToast(isHu ? "Mappa/útvonal csatolva." : "Linked to project folders.");
      } else if (action === "description") {
        const appended = `${activeProject.description ? `${activeProject.description}\n\n` : ""}### ${tr("Csatolt tartalom:", "Attached content:")} ${pendingAttachment.name}\n${tr("Útvonal:", "Path:")} \`${pendingAttachment.uri}\`\n${pendingAttachment.contentPreview ? `\n\`\`\`\n${pendingAttachment.contentPreview.slice(0, 1500)}\n\`\`\`\n` : ""}`;
        const updated = await api.updateProject(activeProject.id, { description: appended });
        setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updated : p)));
        setTab("overview");
        onShowToast(isHu ? "Tartalom hozzáadva a projektleíráshoz." : "Added to overview.");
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
        onShowToast(isHu ? "Új feladat létrehozva csatolmánnyal." : "Task created with attachment.");
      }
      onClearPendingAttachment?.();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const activeDoneColIds = activeProject
    ? getDoneColSet(activeProject, isHu)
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
    const doneSet = getDoneColSet(p, isHu);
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
          onClick={() => setSelectedId(p.id)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSelectedId(p.id);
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
                aria-label="Toggle subprojects"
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
              title={isHu ? "Alprojekt hozzáadása ehhez" : "Add subproject"}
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
                  {departmentLabel(p.department, isHu)}
                </span>
              )}
              {hasChildren && (
                <span className="muted-sm">
                  {children.length} {isHu ? "alprojekt" : "sub"}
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
    <div className="superapp-split">
      <aside className="superapp-sidebar">
        <div className="superapp-side-head">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <FolderKanban size={18} color="#2563eb" />
            <strong>ProjectPass</strong>
          </div>
          <div style={{ display: "flex", gap: 4 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => loadAll()}
              title={isHu ? "Frissítés" : "Refresh"}
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              className="btn-sm primary"
              onClick={() => {
                setNewParentId("");
                setNewDepartment("");
                setShowNewProject((v) => !v);
              }}
            >
              <Plus size={14} />
              <span>{isHu ? "Új" : "New"}</span>
            </button>
          </div>
        </div>

        <div className="superapp-search">
          <Search size={13} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isHu ? "Projekt vagy ügyfél keresése..." : "Search projects..."}
          />
        </div>

        {showNewProject && (
          <form className="superapp-inline-form" onSubmit={handleCreateProject}>
            {newParentId && (
              <div className="prj-subform-banner">
                <span>
                  <GitBranch size={12} />{" "}
                  {isHu ? "Alprojekt ide:" : "Subproject of:"}{" "}
                  <strong>{projectById.get(newParentId)?.name || newParentId}</strong>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setNewParentId("")}
                  title={isHu ? "Főprojektként létrehozás" : "Make root project"}
                >
                  <X size={12} />
                </button>
              </div>
            )}
            <select
              value={newParentId}
              onChange={(e) => setNewParentId(e.target.value)}
              title={isHu ? "Szülő projekt" : "Parent project"}
            >
              <option value="">{isHu ? "Főprojekt (legfelső szint)" : "Top-level Project"}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  ↳ {isHu ? "Alprojekt:" : "Under:"} {p.name}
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
                    setNewName(isHu ? preset.defaultNameHu : preset.defaultNameEn);
                  }
                }
              }}
            >
              <option value="">{isHu ? "Terület / Részleg (opcionális)" : "Department (optional)"}</option>
              {DEPARTMENT_PRESETS.map((d) => (
                <option key={d.id} value={d.id}>
                  {isHu ? d.labelHu : d.labelEn}
                </option>
              ))}
            </select>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={
                newParentId
                  ? isHu
                    ? "Alprojekt neve (pl. Pénzügy, Marketing)*"
                    : "Subproject name*"
                  : isHu
                    ? "Projekt neve*"
                    : "Project name*"
              }
            />
            <input
              value={newClient}
              onChange={(e) => setNewClient(e.target.value)}
              placeholder={isHu ? "Ügyfél / Megrendelő" : "Client"}
            />
            <input
              type="date"
              value={newDue}
              onChange={(e) => setNewDue(e.target.value)}
              title={isHu ? "Határidő" : "Due date"}
            />
            <textarea
              rows={2}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder={isHu ? "Rövid leírás (opcionális)" : "Description"}
            />
            <input
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder={isHu ? "Címkék (vesszővel)" : "Tags"}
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
                {isHu ? "Létrehozás" : "Create"}
              </button>
            </div>
          </form>
        )}

        <div className="superapp-list">
          {loading && projects.length === 0 ? (
            <div className="muted-sm" style={{ padding: 12 }}>
              {isHu ? "Betöltés..." : "Loading..."}
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="muted-sm" style={{ padding: 12 }}>
              {isHu
                ? "Még nincs projekt. Kattints az „+ Új” gombra!"
                : "No projects yet."}
            </div>
          ) : search.trim() ? (
            filteredProjects.map((p) => {
              const doneSet = getDoneColSet(p, isHu);
              const done = p.tasks.filter((t) => doneSet.has(t.status)).length;
              const pPct = p.tasks.length ? Math.round((done / p.tasks.length) * 100) : 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`superapp-list-item ${p.id === selectedId ? "active" : ""}`}
                  onClick={() => setSelectedId(p.id)}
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
                      {p.name}
                    </strong>
                    <span className="pill-badge">
                      {done}/{p.tasks.length}
                    </span>
                  </div>
                  {(p.department || p.client_name) && (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {p.department && (
                        <span className="prj-dept-badge">{departmentLabel(p.department, isHu)}</span>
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
        {pendingAttachment && (
          <div className="pending-attach-banner">
            <div>
              <strong>{isHu ? "Beérkező fájl/mappa küldés:" : "Incoming attachment:"}</strong>{" "}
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
                    <span>{isHu ? "Új feladatként csatol" : "Attach as Task"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => handleApplyPending("folder")}
                  >
                    <FolderPlus size={13} />
                    <span>{isHu ? "Projekt mappákhoz ad" : "Add to Folders"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => handleApplyPending("description")}
                  >
                    <Edit3 size={13} />
                    <span>{isHu ? "Leírásba másol" : "Append to Overview"}</span>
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
            <h3>{isHu ? "Üdvözlünk a ProjectPass-ban!" : "Welcome to ProjectPass"}</h3>
            <p>
              {isHu
                ? "Részletes projekt adatlapok, többféle feladatnézet (Kanban, Lista, Táblázat, Határidők), feladatonként csatolható mappák és TalkPass integráció."
                : "Detailed project datasheets, Kanban/List/Table/Timeline views and folder-linked tasks."}
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setShowNewProject(true)}
            >
              <Plus size={15} />
              <span>{isHu ? "Első projekt létrehozása" : "Create First Project"}</span>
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
                      {departmentLabel(activeProject.department, isHu)}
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
                    <option value="active">{isHu ? "Aktív" : "Active"}</option>
                    <option value="paused">{isHu ? "Szünetel" : "Paused"}</option>
                    <option value="archived">{isHu ? "Archivált" : "Archived"}</option>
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
                    {isHu ? "Alprojektek" : "Subprojects"} ({subprojectsOfActive.length})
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
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setTab("subprojects")}
                  title={isHu ? "Új alprojekt létrehozása (Pénzügy, Marketing, Sales, Gyártás, Logisztika...)" : "Add Subproject"}
                >
                  <GitBranch size={13} />
                  <span>+ {isHu ? "Alprojekt" : "Sub"}</span>
                </button>
                <button
                  type="button"
                  className="btn-sm danger"
                  onClick={() => handleDeleteProject(activeProject)}
                  title={isHu ? "Projekt törlése" : "Delete Project"}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {/* Project Datasheet KPI Summary Strip */}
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

            {tab === "tasks" && activeBoard && (
              <div className="prj-tasks-panel">
                {/* Multi-Board Switcher & Customize Bar */}
                <div className="prj-board-bar">
                  <div className="prj-board-tabs" role="tablist" aria-label={isHu ? "Kanban boardok" : "Kanban Boards"}>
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
                      title={isHu ? "Oszlopok, nevek és színek szerkesztése" : "Edit board columns & settings"}
                    >
                      <Pencil size={12} />
                      <span>{isHu ? "Board szerkesztése" : "Edit Board"}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => setBoardEditorState({ open: true, board: null })}
                    >
                      <Plus size={13} />
                      <span>{isHu ? "Új board" : "New Board"}</span>
                    </button>
                  </div>
                </div>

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

                  <input
                    value={taskSearch}
                    onChange={(e) => setTaskSearch(e.target.value)}
                    placeholder={isHu ? "Feladat szűrése..." : "Filter tasks..."}
                    style={{ width: 170 }}
                  />
                  <select
                    value={filterAssignee}
                    onChange={(e) => setFilterAssignee(e.target.value)}
                  >
                    <option value="all">{isHu ? "Minden felelős" : "All assignees"}</option>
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
                    <option value="all">{isHu ? "Minden prioritás" : "All priorities"}</option>
                    <option value="urgent">{tr("Sürgős", "Urgent")}</option>
                    <option value="high">{tr("Magas", "High")}</option>
                    <option value="medium">{tr("Közepes", "Medium")}</option>
                    <option value="low">{tr("Alacsony", "Low")}</option>
                  </select>
                  <div style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn-primary"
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
                      isHu
                        ? `+ Gyors feladat a(z) "${activeBoard.name}" táblára...`
                        : `+ Quick task on ${activeBoard.name}...`
                    }
                    style={{ flex: 2, minWidth: 180 }}
                  />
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
                    value={taskAssignee}
                    onChange={(e) => setTaskAssignee(e.target.value)}
                  >
                    <option value="">{tr("Felelős…", "Assignee…")}</option>
                    {contacts.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={taskDue}
                    onChange={(e) => setTaskDue(e.target.value)}
                  />
                  <button type="submit" className="btn-sm primary">
                    <Plus size={14} /> {tr("Gyors hozzáadás", "Quick Add")}
                  </button>
                </form>

                {taskLayout === "kanban" && (() => {
                  const colIds = new Set(activeBoard.columns.map((c) => c.id));
                  return (
                    <div className="kanban-board">
                      {activeBoard.columns.map((col, colIdx) => {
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
                                  title={isHu ? `Új feladat: ${col.name}` : `New task in ${col.name}`}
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
                                    {t.assignee && (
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
                                  </div>
                                  {t.attachments.length > 0 && (
                                    <div className="kanban-atts">
                                      {t.attachments.map((att, ai) => (
                                        <button
                                          key={ai}
                                          type="button"
                                          className="btn-xs"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onOpenUriInEditPass
                                              ? onOpenUriInEditPass(att.uri, att.name)
                                              : onOpenUriInFilePass(att.uri);
                                          }}
                                        >
                                          {att.name}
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
                    {[...filteredTasks]
                      .sort((a, b) =>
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
                        {isHu
                          ? `Alprojekt létrehozása a(z) "${activeProject.name}" projekten belül`
                          : `Create Subproject inside "${activeProject.name}"`}
                      </span>
                    </h4>
                    <span className="muted-sm">
                      {isHu
                        ? "Testreszabott alap Kanban táblával indul"
                        : "Starts with tailored Kanban board"}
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
                              isHu
                                ? `${activeProject.name} · ${preset.labelHu}`
                                : `${activeProject.name} · ${preset.labelEn}`
                            );
                          }}
                        >
                          <span className="prj-dot" style={{ background: preset.color }} />
                          <span>{isHu ? preset.labelHu : preset.labelEn}</span>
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
                        isHu
                          ? "Alprojekt neve (pl. Pénzügy, Marketing, Sales, Gyártás, Logisztika)*"
                          : "Subproject name*"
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
                      <option value="">{isHu ? "Egyéni részleg" : "Custom dept"}</option>
                      {DEPARTMENT_PRESETS.map((d) => (
                        <option key={d.id} value={d.id}>
                          {isHu ? d.labelHu : d.labelEn}
                        </option>
                      ))}
                    </select>
                    <select
                      value={subTplId}
                      onChange={(e) => setSubTplId(e.target.value)}
                      title={isHu ? "Kezdő Kanban board sablon" : "Starter Kanban board template"}
                    >
                      {BOARD_TEMPLATES.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {isHu ? `Tábla: ${tpl.labelHu}` : `Board: ${tpl.labelEn}`}
                        </option>
                      ))}
                    </select>
                    <button type="submit" className="btn-sm primary">
                      <Plus size={14} /> {isHu ? "Alprojekt felvétele" : "Add Subproject"}
                    </button>
                  </div>
                </form>

                {subprojectsOfActive.length === 0 ? (
                  <div className="superapp-empty" style={{ minHeight: 190 }}>
                    <GitBranch size={34} strokeWidth={1.4} />
                    <h3>{isHu ? "Még nincs alprojekt ennél a projektnél" : "No subprojects yet"}</h3>
                    <p>
                      {isHu
                        ? "Kattints felül egy részleg-sablonra (Pénzügy, Marketing, Sales, Gyártás, Logisztika…), és hozd létre külön Kanban táblákkal és felelősökkel."
                        : "Pick a department preset above to create subprojects with custom Kanban boards."}
                    </p>
                  </div>
                ) : (
                  <div className="prj-subprojects-grid">
                    {subprojectsOfActive.map((sub) => {
                      const subDoneSet = getDoneColSet(sub, isHu);
                      const subDone = sub.tasks.filter((t) => subDoneSet.has(t.status)).length;
                      const subPct = sub.tasks.length
                        ? Math.round((subDone / sub.tasks.length) * 100)
                        : 0;
                      const subChildren = (childrenByParent.get(sub.id) || []).length;
                      const subBoards = normalizeProjectBoards(sub.boards, isHu).length;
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
                                {departmentLabel(sub.department, isHu)}
                              </span>
                            )}
                          </div>
                          {sub.description && (
                            <div className="muted-sm truncate">{sub.description}</div>
                          )}
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <span className="pill-badge">
                              {subDone}/{sub.tasks.length} {isHu ? "feladat" : "tasks"}
                            </span>
                            <span className="pill-badge">
                              <Columns3 size={10} /> {subBoards} board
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
                              {isHu ? "Megnyitás" : "Open"} →
                            </button>
                            <button
                              type="button"
                              className="btn-sm danger"
                              onClick={() => handleDeleteProject(sub)}
                              title={isHu ? "Alprojekt törlése" : "Delete subproject"}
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
                    placeholder={isHu ? "Megjelenő név (pl. Grafika USB)" : "Label"}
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
                    placeholder={isHu ? "Gép neve (opcionális)" : "Machine name"}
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
                          {f.uri.startsWith("http") ? (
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
                      <label>{isHu ? "Szülő projekt (hierarchia)" : "Parent Project"}</label>
                      <select
                        value={dsParentId}
                        onChange={(e) => {
                          setDsParentId(e.target.value);
                          setDsDirty(true);
                        }}
                      >
                        <option value="">{isHu ? "Főprojekt (nincs szülő)" : "Top-level (None)"}</option>
                        {projects
                          .filter((p) => !descendantIdsOfActive.has(p.id))
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="task-modal-field">
                      <label>{isHu ? "Terület / Részleg" : "Department"}</label>
                      <select
                        value={dsDepartment}
                        onChange={(e) => {
                          setDsDepartment(e.target.value);
                          setDsDirty(true);
                        }}
                      >
                        <option value="">{isHu ? "Nincs megadva" : "None"}</option>
                        {DEPARTMENT_PRESETS.map((d) => (
                          <option key={d.id} value={d.id}>
                            {isHu ? d.labelHu : d.labelEn}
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
                      {isHu ? "Projekt leírás (Markdown)" : "Project Description (Markdown)"}
                    </strong>
                    <textarea
                      value={dsDesc}
                      onChange={(e) => {
                        setDsDesc(e.target.value);
                        setDsDirty(true);
                      }}
                      rows={13}
                      placeholder={
                        isHu
                          ? "Írd le a projekt céljait, mérföldköveit..."
                          : "Write project goals..."
                      }
                    />
                  </div>
                  <div className="prj-overview-preview">
                    <strong style={{ display: "block", marginBottom: 6 }}>
                      {isHu ? "Előnézet" : "Preview"}
                    </strong>
                    <SharedMarkdownPreview
                      content={
                        dsDesc || (isHu ? "_Még nincs projektleírás._" : "_No description yet._")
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
                        title: agentTitle.trim() || tr(`${activeProject.name} · Agent feladat`, `${activeProject.name} · Agent task`),
                        prompt: agentPrompt.trim(),
                        execute_live: agentExecLive,
                      });
                      setAgentSessions((prev) => [res.session, ...prev]);
                      setAgentTitle("");
                      setAgentPrompt("");
                      onShowToast(
                        isHu
                          ? "Agent Session elindítva és rögzítve a TalkPass-ban!"
                          : "Agent session dispatched & recorded in TalkPass!"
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
                      {isHu
                        ? "Kétirányú Agent kommunikáció — Feladat kiosztása + TalkPass naplózás"
                        : "Two-way Agent Dispatch & TalkPass Logging"}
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
                        placeholder={tr(
                          `pl. ${activeProject.name} backlog feldolgozás`,
                          `e.g. ${activeProject.name} backlog triage`
                        )}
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
                                isHu
                                  ? `${res.created_tasks.length} feladat bevéve és TalkPass-ban rögzítve!`
                                  : `Ingested ${res.created_tasks.length} tasks!`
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
            onShowToast(isHu ? `Alfeladat létrehozva: ${created.title}` : `Sub-task created: ${created.title}`);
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
            onShowToast(isHu ? "Aljegyzet hozzáadva a feladathoz." : "Sub-note added to task.");
            return created;
          }}
          onSave={handleSaveTaskDetail}
          onDelete={handleDeleteTask}
          onDispatchedToAgent={() => {
            void loadAll();
            setTab("agents");
            onShowToast(isHu ? "Feladat kiosztva Agentnek és rögzítve a TalkPass-ban!" : "Dispatched!");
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
            onShowToast(`${uris.length} ${isHu ? "mappa csatolva." : "folders attached."}`);
          }}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}
    </div>
  );
};
