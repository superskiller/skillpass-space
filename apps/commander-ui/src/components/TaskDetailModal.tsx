import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Calendar,
  CheckSquare,
  Disc3,
  Edit3,
  Eye,
  FileText,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Paperclip,
  Plus,
  Save,
  Send,
  Trash2,
  User,
  X,
} from "lucide-react";
import { api, isStoreManagedBuild } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { FolderPickerModal } from "./FolderPickerModal";
import { normalizeProjectBoards } from "./KanbanBoardEditorModal";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import { CompletionReceiptCard } from "./CompletionReceiptCard";
import { InteractiveDecisionCard, notifyEscalationsChanged } from "./InteractiveDecisionCard";
import type {
  AgentDto,
  ContactDto,
  DriveSummaryDto,
  NoteDto,
  ProjectDto,
  ProjectTaskDto,
  TaskAttachmentDto,
  TaskChecklistItemDto,
  TaskHarnessStatusDto,
  VolumeInfo,
} from "../types/api";
import { SharedMarkdownPreview } from "../utils/markdown";

export interface TaskDetailSavePayload {
  board_id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee: string;
  assignee_kind?: string;
  executor_agent_id?: string;
  fallback_agent_id?: string;
  worktree_branch?: string;
  accountable_human_id?: string;
  reviewer_human_id?: string;
  reporter_human_id?: string;
  due_date: string;
  folder_uri: string;
  checklist: TaskChecklistItemDto[];
  attachments: TaskAttachmentDto[];
}

interface TaskDetailModalProps {
  project: ProjectDto;
  task: ProjectTaskDto | null;
  notes?: NoteDto[];
  activeBoardId?: string;
  defaultStatus?: string;
  contacts: ContactDto[];
  volumes: VolumeInfo[];
  drives: DriveSummaryDto[];
  activeLocalUri?: string;
  onOpenUriInFilePass: (uri: string) => void;
  onOpenUriInEditPass?: (uri: string, name: string) => void;
  onSelectTask?: (task: ProjectTaskDto) => void;
  onCreateSubtask?: (parentTaskId: string, title: string) => Promise<ProjectTaskDto | null>;
  onToggleSubtaskStatus?: (task: ProjectTaskDto) => Promise<void>;
  onCreateTaskSubnote?: (
    taskId: string,
    projectId: string,
    title: string,
    body: string
  ) => Promise<NoteDto | null>;
  onSave: (payload: TaskDetailSavePayload, existingTaskId?: string) => Promise<void>;
  onDelete?: (taskId: string) => Promise<void>;
  onDispatchedToAgent?: () => void;
  onClose: () => void;
}

export const TaskDetailModal: React.FC<TaskDetailModalProps> = ({
  project,
  task,
  notes = [],
  activeBoardId,
  defaultStatus,
  contacts,
  volumes,
  drives,
  activeLocalUri,
  onOpenUriInFilePass,
  onOpenUriInEditPass,
  onSelectTask,
  onCreateSubtask,
  onToggleSubtaskStatus,
  onCreateTaskSubnote,
  onSave,
  onDelete,
  onDispatchedToAgent,
  onClose,
}) => {
  const { lang, t, tr, trf } = useI18n();

  const boards = React.useMemo(
    () => normalizeProjectBoards(project.boards, lang),
    [project.boards, lang]
  );
  const initialBoardId = React.useMemo(() => {
    const candidate = task?.board_id || activeBoardId || boards[0].id;
    return boards.some((b) => b.id === candidate) ? candidate : boards[0].id;
  }, [task?.board_id, activeBoardId, boards]);

  const [boardId, setBoardId] = useState(initialBoardId);
  const selectedBoard = React.useMemo(
    () => boards.find((b) => b.id === boardId) || boards[0],
    [boards, boardId]
  );

  const [title, setTitle] = useState(task?.title || "");
  const [status, setStatus] = useState(
    task?.status || defaultStatus || selectedBoard.columns[0]?.id || "todo"
  );
  const [priority, setPriority] = useState(task?.priority || "medium");
  const [assignee, setAssignee] = useState(task?.assignee || "");
  const [assigneeKind, setAssigneeKind] = useState<"human" | "agent" | "squad">(
    task?.assignee_kind === "agent"
      ? "agent"
      : task?.assignee_kind === "squad"
        ? "squad"
        : "human"
  );
  const [executorAgentId, setExecutorAgentId] = useState(task?.executor_agent_id || "");
  const [fallbackAgentId, setFallbackAgentId] = useState(task?.fallback_agent_id || "");
  const [worktreeBranch, setWorktreeBranch] = useState(task?.worktree_branch || "");
  const [accountableHumanId, setAccountableHumanId] = useState(
    task?.accountable_human_id || ""
  );
  const [reviewerHumanId, setReviewerHumanId] = useState(task?.reviewer_human_id || "");
  const [reporterHumanId, setReporterHumanId] = useState(task?.reporter_human_id || "");
  const [harnessStatus, setHarnessStatus] = useState<TaskHarnessStatusDto | null>(null);
  const [smartMatches, setSmartMatches] = useState<import("../types/api").AgentMatchRecommendationDto[]>([]);
  const [briefPreview, setBriefPreview] = useState<string>("");
  const [m4Status, setM4Status] = useState<string>("");
  const [dueDate, setDueDate] = useState(task?.due_date || "");
  const [description, setDescription] = useState(task?.description || "");
  const [descMode, setDescMode] = useState<"edit" | "preview">("edit");
  const [folderUri, setFolderUri] = useState(task?.folder_uri || "");
  const [checklist, setChecklist] = useState<TaskChecklistItemDto[]>(task?.checklist || []);
  const [newCheckText, setNewCheckText] = useState("");
  const [attachments, setAttachments] = useState<TaskAttachmentDto[]>(task?.attachments || []);
  const [newAttName, setNewAttName] = useState("");
  const [newAttUri, setNewAttUri] = useState("");
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [dispatchingAgent, setDispatchingAgent] = useState(false);
  const [dispatchError, setDispatchError] = useState("");
  const [dodCommandsText, setDodCommandsText] = useState("");
  const [classTagsText, setClassTagsText] = useState("");
  const [byoAck, setByoAck] = useState<boolean>(() => {
    try {
      return localStorage.getItem("skillpass.byo_cli_ack.v1") === "1";
    } catch {
      return false;
    }
  });
  const [showByoConfirm, setShowByoConfirm] = useState(false);
  const storeManaged = isStoreManagedBuild();
  const [pickerTarget, setPickerTarget] = useState<"folder" | "attachment" | null>(null);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [subtaskBusy, setSubtaskBusy] = useState(false);
  const [newSubnoteTitle, setNewSubnoteTitle] = useState("");
  const [newSubnoteBody, setNewSubnoteBody] = useState("");
  const [subnoteBusy, setSubnoteBusy] = useState(false);

  const parentTask = task?.parent_task_id
    ? project.tasks.find((t) => t.id === task.parent_task_id) || null
    : null;
  const subtasks = task
    ? project.tasks.filter((t) => t.parent_task_id === task.id)
    : [];
  const linkedNotes = task
    ? notes.filter((n) => n.linked_task_id === task.id)
    : [];

  useEffect(() => {
    api
      .listAgents()
      .then((ags) => {
        setAgents(ags);
        if (ags.length > 0) setSelectedAgentId(ags[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pickerTarget && !showByoConfirm) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pickerTarget, showByoConfirm]);

  useEffect(() => {
    if (!task?.id) {
      setHarnessStatus(null);
      return;
    }
    let active = true;
    const loadHarness = () => {
      void api
        .getTaskHarnessStatus(project.id, task.id)
        .then((st) => {
          if (active) setHarnessStatus(st);
        })
        .catch(() => {
          // ignore offline
        });
      void api
        .getSmartAgentMatches(project.id, task.id)
        .then((recs) => {
          if (active) setSmartMatches(recs);
        })
        .catch(() => {
          // ignore offline
        });
    };
    loadHarness();
    window.addEventListener("skillpass:escalations-changed", loadHarness);
    return () => {
      active = false;
      window.removeEventListener("skillpass:escalations-changed", loadHarness);
    };
  }, [project.id, task?.id]);

  const assigneeChoices = Array.from(
    new Set([
      ...project.members,
      ...contacts.map((c) => c.name),
      ...(assignee ? [assignee] : []),
    ].filter(Boolean))
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await onSave(
        {
          board_id: selectedBoard.id,
          title: title.trim(),
          description,
          status,
          priority,
          assignee:
            assigneeKind === "agent"
              ? agents.find((a) => a.id === executorAgentId)?.name || executorAgentId || assignee.trim()
              : assignee.trim(),
          assignee_kind: assigneeKind,
          executor_agent_id: assigneeKind === "agent" ? executorAgentId.trim() : "",
          fallback_agent_id: fallbackAgentId.trim(),
          worktree_branch: worktreeBranch.trim(),
          accountable_human_id: accountableHumanId.trim(),
          reviewer_human_id: reviewerHumanId.trim(),
          reporter_human_id: reporterHumanId.trim(),
          due_date: dueDate,
          folder_uri: folderUri.trim(),
          checklist,
          attachments,
        },
        task?.id
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const doneChecklist = checklist.filter((c) => c.done).length;

  return (
    <div className="modal-backdrop">
      <div className="modal-box task-detail-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: project.color,
              }}
            />
            <h3>
              {task
                ? task.parent_task_id
                  ? tr("Alfeladat adatlapja", "Sub-task Details")
                  : tr("Feladat részletes adatlapja", "Task Details")
                : tr("Új részletes feladat", "New Detailed Task")}
            </h3>
            <span className="pill-badge">{project.name}</span>
            {parentTask && onSelectTask && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => onSelectTask(parentTask)}
                title={tr("Vissza a szülő feladathoz", "Back to parent task")}
              >
                <ArrowLeft size={12} /> {parentTask.title}
              </button>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form className="task-modal-form" onSubmit={handleSubmit}>
          <div className="task-modal-field">
            <label>{tr("Feladat címe*", "Task Title*")}</label>
            <input
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr("Pl. Árajánlat véglegesítése...", "Task title...")}
            />
          </div>

          <div className="task-meta-grid">
            {boards.length > 0 && (
              <div className="task-modal-field">
                <label>{tr("Kanban board", "Kanban Board")}</label>
                <select
                  value={selectedBoard.id}
                  onChange={(e) => {
                    const nextBoardId = e.target.value;
                    setBoardId(nextBoardId);
                    const nextBoard = boards.find((b) => b.id === nextBoardId);
                    if (
                      nextBoard &&
                      !nextBoard.columns.some((c) => c.id === status)
                    ) {
                      setStatus(nextBoard.columns[0]?.id || "todo");
                    }
                  }}
                >
                  {boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="task-modal-field">
              <label>{tr("Oszlop / Állapot", "Column / Status")}</label>
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {selectedBoard.columns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {!selectedBoard.columns.some((c) => c.id === status) && (
                  <option value={status}>{status}</option>
                )}
              </select>
            </div>
            <div className="task-modal-field">
              <label>{tr("Prioritás", "Priority")}</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value)}>
                <option value="low">{tr("Alacsony", "Low")}</option>
                <option value="medium">{tr("Közepes", "Medium")}</option>
                <option value="high">{tr("Magas", "High")}</option>
                <option value="urgent">{tr("Sürgős", "Urgent")}</option>
              </select>
            </div>
            <div className="task-modal-field">
              <label>
                {assigneeKind === "agent" ? <Bot size={12} /> : <User size={12} />}{" "}
                {tr("Kiosztás", "Assignment")}
              </label>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
                <select
                  value={assigneeKind}
                  onChange={(e) => {
                    const k = e.target.value as "human" | "agent" | "squad";
                    setAssigneeKind(k);
                    if (k === "agent" && !executorAgentId && agents[0]) {
                      setExecutorAgentId(agents[0].id);
                    }
                  }}
                  style={{ flex: "0 0 110px", minWidth: 0 }}
                >
                  <option value="human">{tr("Ember", "Human")}</option>
                  <option value="agent">{tr("AI Agent", "AI Agent")}</option>
                  <option value="squad">{tr("Csapat", "Squad")}</option>
                </select>
                {assigneeKind === "agent" ? (
                  <select
                    value={executorAgentId}
                    onChange={(e) => setExecutorAgentId(e.target.value)}
                    style={{ flex: "1 1 140px", minWidth: 0 }}
                  >
                    <option value="">{tr("Válassz agentet…", "Pick agent…")}</option>
                    {agents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <select
                    value={assigneeChoices.includes(assignee) ? assignee : ""}
                    onChange={(e) => {
                      if (e.target.value) setAssignee(e.target.value);
                    }}
                    style={{ flex: "1 1 110px", minWidth: 0 }}
                  >
                    <option value="">{tr("Válassz…", "Pick…")}</option>
                    {assigneeChoices.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>
            <div className="task-modal-field">
              <label>
                <User size={12} /> {tr("Felelős (A)", "Accountable (A)")}
              </label>
              <input
                value={accountableHumanId}
                onChange={(e) => setAccountableHumanId(e.target.value)}
                placeholder={tr("owner@ceg.hu / név", "owner@company.com")}
              />
            </div>
            <div className="task-modal-field">
              <label>
                <Calendar size={12} /> {tr("Határidő", "Due Date")}
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </div>
          </div>

          <AdvancedDisclosure
            title={tr(
              "Haladó beállítások (RACI & Worktree)",
              "Advanced settings (RACI & Worktree)"
            )}
          >
            <div className="task-modal-grid">
              <div className="task-modal-field">
                <label>{tr("Szakmai ellenőr (Tech Lead)", "Reviewer (Tech Lead)")}</label>
                <input
                  value={reviewerHumanId}
                  onChange={(e) => setReviewerHumanId(e.target.value)}
                  placeholder={tr("lead@ceg.hu", "lead@company.com")}
                />
              </div>
              <div className="task-modal-field">
                <label>{tr("Kiíró / Üzleti felelős", "Reporter / Business Owner")}</label>
                <input
                  value={reporterHumanId}
                  onChange={(e) => setReporterHumanId(e.target.value)}
                  placeholder={tr("pm@ceg.hu", "pm@company.com")}
                />
              </div>
              <div className="task-modal-field">
                <label>{tr("Tartalék agent", "Fallback agent")}</label>
                <input
                  value={fallbackAgentId}
                  onChange={(e) => setFallbackAgentId(e.target.value)}
                  placeholder="agent_codex"
                />
              </div>
              <div className="task-modal-field">
                <label>
                  <GitBranch size={12} /> {tr("Worktree branch", "Worktree branch")}
                </label>
                <input
                  value={worktreeBranch}
                  onChange={(e) => setWorktreeBranch(e.target.value)}
                  placeholder="sp/task-agent"
                />
              </div>
              <div className="task-modal-field">
                <label>{tr("DoD ellenőrző parancsok (soronként)", "DoD verification commands (per line)")}</label>
                <input
                  value={dodCommandsText}
                  onChange={(e) => setDodCommandsText(e.target.value)}
                  placeholder={tr("pl. cargo test, npm run build", "e.g. cargo test, npm run build")}
                />
              </div>
              <div className="task-modal-field">
                <label>{tr("Adatbesorolási címkék (L-3)", "Data classification tags (L-3)")}</label>
                <input
                  value={classTagsText}
                  onChange={(e) => setClassTagsText(e.target.value)}
                  placeholder={tr("pl. D1, P0, local_only, NDA, sector:uttv", "e.g. D1, P0, local_only, NDA, sector:uttv")}
                />
              </div>
              {task && (
                <div className="task-modal-field" style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={async () => {
                        setM4Status("");
                        try {
                          const pack = await api.buildContextBriefPack(project.id, task.id);
                          setBriefPreview(pack.markdown);
                        } catch (e) {
                          setM4Status(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      {tr("Context Brief Pack", "Context Brief Pack")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={agents.length < 2}
                      onClick={async () => {
                        setM4Status("");
                        try {
                          const ids = agents.slice(0, Math.min(3, agents.length)).map((a) => a.id);
                          const res = await api.dispatchRaceMode(project.id, task.id, { agent_ids: ids });
                          setM4Status(`${tr("Race mód elindítva", "Race mode started")} (${res.candidates.length})`);
                          onDispatchedToAgent?.();
                        } catch (e) {
                          setM4Status(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      {tr("Race & Consensus (2–3 worktree)", "Race & Consensus (2–3 worktrees)")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={async () => {
                        setM4Status("");
                        try {
                          const res = await api.dispatchPipelineHandoff(project.id, task.id, {});
                          setM4Status(`${tr("Pipeline elindítva", "Pipeline started")} (${res.stages.length})`);
                          onDispatchedToAgent?.();
                        } catch (e) {
                          setM4Status(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    >
                      {tr("Agent Pipeline Handoff", "Agent Pipeline Handoff")}
                    </button>
                  </div>
                  {m4Status && <span style={{ fontSize: 11, opacity: 0.85 }}>{m4Status}</span>}
                  {briefPreview && (
                    <pre style={{ margin: 0, maxHeight: 160, overflow: "auto", fontSize: 11, padding: 8, borderRadius: 8, background: "var(--surface-muted, rgba(148,163,184,0.12))", whiteSpace: "pre-wrap" }}>
                      {briefPreview}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </AdvancedDisclosure>

          {harnessStatus?.thread && task && (
            <CompletionReceiptCard
              projectId={project.id}
              taskId={task.id}
              thread={harnessStatus.thread}
              verifications={harnessStatus.verifications}
              onChanged={() => {
                notifyEscalationsChanged();
                void api
                  .getTaskHarnessStatus(project.id, task.id)
                  .then(setHarnessStatus)
                  .catch(() => {});
              }}
            />
          )}

          {dispatchError && (
            <div style={{ fontSize: 12, color: "var(--danger, #dc2626)", padding: "6px 10px", borderRadius: 8, background: "rgba(220,38,38,0.08)" }}>
              {dispatchError}
            </div>
          )}

          {showByoConfirm && (
            <div
              className="sp-surface-card"
              style={{
                padding: 12,
                border: "1px solid rgba(217,119,6,0.45)",
                borderRadius: 10,
                background: "rgba(217,119,6,0.08)",
                fontSize: 12,
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <strong>{tr("BYO CLI Fiókhigiénia nyilatkozat", "BYO CLI Account Hygiene Notice")}</strong>
              <span>
                {tr(
                  "Az OpenAI (Codex), Anthropic (Claude Code) és Google (Antigravity/Gemini CLI) a saját fiókoddal használt külső szolgáltatók — NEM a SuperSkiller.com ZRt. adatfeldolgozói (GDPR 28. cikk). Személyes fiók: automatikus D0–D1 / P0 korlát; P3/P4, local_only és sector:* hard-tiltva.",
                  "OpenAI (Codex), Anthropic (Claude Code), and Google (Antigravity/Gemini CLI) run under your own account as external providers — NOT SuperSkiller.com ZRt. data processors (GDPR Art. 28). Personal accounts are limited to D0–D1 / P0; P3/P4, local_only, and sector:* are hard-blocked."
                )}
              </span>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn-sm" onClick={() => setShowByoConfirm(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm btn-primary"
                  onClick={() => {
                    try {
                      localStorage.setItem("skillpass.byo_cli_ack.v1", "1");
                    } catch {
                      /* ignore */
                    }
                    setByoAck(true);
                    setShowByoConfirm(false);
                  }}
                >
                  {tr("Megértettem, folytatás", "Understood, continue")}
                </button>
              </div>
            </div>
          )}

          {harnessStatus &&
            (harnessStatus.escalations.length > 0 ||
              harnessStatus.verifications.length > 0) && (
              <div className="task-modal-field" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {harnessStatus.escalations.map((esc) => (
                  <InteractiveDecisionCard
                    key={esc.id}
                    escalation={esc}
                    resolvedChannel="projectpass"
                    compact
                    onResolved={() => {
                      notifyEscalationsChanged();
                      if (task?.id) {
                        void api
                          .getTaskHarnessStatus(project.id, task.id)
                          .then(setHarnessStatus)
                          .catch(() => {});
                      }
                    }}
                  />
                ))}
                {harnessStatus.verifications.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {harnessStatus.verifications.slice(0, 6).map((v) => (
                      <span key={v.id} className={`pill-badge ${v.passed ? "ok" : "danger"}`}>
                        {v.profile_kind}: {v.command_or_rule}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

          <div className="task-modal-field">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 }}>
              <label>{tr("Részletes leírás (Markdown)", "Detailed Description (Markdown)")}</label>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${descMode === "edit" ? "active" : ""}`}
                  onClick={() => setDescMode("edit")}
                >
                  <Edit3 size={12} /> {tr("Szerkesztés", "Edit")}
                </button>
                <button
                  type="button"
                  className={`seg-btn ${descMode === "preview" ? "active" : ""}`}
                  onClick={() => setDescMode("preview")}
                >
                  <Eye size={12} /> {tr("Előnézet", "Preview")}
                </button>
              </div>
            </div>
            {descMode === "edit" ? (
              <textarea
                rows={5}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={
                  tr("Részletes feladatleírás, elfogadási feltételek, hivatkozások...", "Detailed notes, acceptance criteria...")
                }
              />
            ) : (
              <div className="task-desc-preview">
                <SharedMarkdownPreview
                  content={description || (tr("_Nincs leírás._", "_No description._"))}
                />
              </div>
            )}
          </div>

          <div className="task-modal-field">
            <label>
              <FolderPlus size={12} /> {tr("Feladathoz kapcsolt mappa / meghajtó", "Linked Folder / Drive")}
            </label>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
              <input
                value={folderUri}
                onChange={(e) => setFolderUri(e.target.value)}
                placeholder="local:///..., /Volumes/..., https://..."
                style={{ flex: "1 1 180px", minWidth: 0 }}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => setPickerTarget("folder")}
              >
                <FolderOpen size={13} /> {t("picker.browse")}
              </button>
              {folderUri && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    onOpenUriInFilePass(folderUri);
                    onClose();
                  }}
                >
                  <FolderOpen size={13} /> {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                </button>
              )}
            </div>
            <div className="quick-pick-row">
              {project.folders.map((pf) => (
                <button
                  key={pf.id}
                  type="button"
                  className="btn-xs"
                  onClick={() => setFolderUri(pf.uri)}
                >
                  <FolderOpen size={11} /> {pf.label}
                </button>
              ))}
              {activeLocalUri && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => setFolderUri(activeLocalUri)}
                >
                  {tr("+ Aktív FilePass panel", "+ Active FilePass pane")}
                </button>
              )}
              {volumes.slice(0, 3).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="btn-xs"
                  onClick={() => setFolderUri(v.uri)}
                >
                  + {v.label}
                </button>
              ))}
              {drives.slice(0, 2).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="btn-xs"
                  onClick={() =>
                    setFolderUri(
                      d.last_mount_path
                        ? `local://${d.last_mount_path.replace(/\\/g, "/")}`
                        : d.id
                    )
                  }
                >
                  <Disc3 size={11} /> {d.label}
                </button>
              ))}
            </div>
          </div>

          <div className="task-modal-field">
            <label>
              <CheckSquare size={12} /> {tr("Ellenőrzőlista / Részlépések", "Checklist")} (
              {doneChecklist}/{checklist.length})
            </label>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={newCheckText}
                onChange={(e) => setNewCheckText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && newCheckText.trim()) {
                    e.preventDefault();
                    setChecklist((prev) => [
                      ...prev,
                      { id: `chk_${Date.now()}`, text: newCheckText.trim(), done: false },
                    ]);
                    setNewCheckText("");
                  }
                }}
                placeholder={tr("+ Új alfeladat hozzáadása...", "+ Add checklist item...")}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  if (!newCheckText.trim()) return;
                  setChecklist((prev) => [
                    ...prev,
                    { id: `chk_${Date.now()}`, text: newCheckText.trim(), done: false },
                  ]);
                  setNewCheckText("");
                }}
              >
                <Plus size={13} />
              </button>
            </div>
            {checklist.length > 0 && (
              <div className="task-checklist-list">
                {checklist.map((item) => (
                  <div key={item.id} className="task-check-row">
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={(e) =>
                        setChecklist((prev) =>
                          prev.map((x) =>
                            x.id === item.id ? { ...x, done: e.target.checked } : x
                          )
                        )
                      }
                    />
                    <span
                      style={{
                        flex: 1,
                        textDecoration: item.done ? "line-through" : undefined,
                      }}
                    >
                      {item.text}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() =>
                        setChecklist((prev) => prev.filter((x) => x.id !== item.id))
                      }
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="task-modal-field">
            <label>
              <Paperclip size={12} /> {tr("Csatolt fájlok", "Attachments")} ({attachments.length})
            </label>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
              <input
                value={newAttName}
                onChange={(e) => setNewAttName(e.target.value)}
                placeholder={tr("Fájlnév", "File name")}
                style={{ flex: "1 1 120px", minWidth: 0 }}
              />
              <input
                value={newAttUri}
                onChange={(e) => setNewAttUri(e.target.value)}
                placeholder="local:///..."
                style={{ flex: "1 1 140px", minWidth: 0 }}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => setPickerTarget("attachment")}
              >
                <FolderOpen size={13} /> {t("picker.browse")}
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  if (!newAttUri.trim()) return;
                  setAttachments((prev) => [
                    ...prev,
                    {
                      name: newAttName.trim() || newAttUri.split("/").pop() || tr("fájl", "file"),
                      uri: newAttUri.trim(),
                      kind: "filepass",
                    },
                  ]);
                  setNewAttName("");
                  setNewAttUri("");
                }}
              >
                <Plus size={13} /> {tr("Csatolás", "Attach")}
              </button>
            </div>
            {attachments.length > 0 && (
              <div className="kanban-atts" style={{ marginTop: 4 }}>
                {attachments.map((att, idx) => (
                  <div key={idx} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center", maxWidth: "100%" }}>
                    <span
                      className="att-label"
                      title={att.name}
                      style={{ cursor: "pointer", textDecoration: "underline" }}
                      onClick={() => {
                        if (onOpenUriInEditPass) onOpenUriInEditPass(att.uri, att.name);
                        else onOpenUriInFilePass(att.uri);
                        onClose();
                      }}
                    >
                      {att.name}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sub-tasks with their own Task Detail pages */}
          {task && (
            <div className="task-modal-field task-sub-section">
              <label>
                <GitBranch size={12} />{" "}
                {trf("Alfeladatok ({0}/{1})", "Sub-tasks ({0}/{1})", [
                  subtasks.filter((s) => s.status === "done").length,
                  subtasks.length,
                ])}
              </label>
              {subtasks.length > 0 && (
                <div className="task-subtasks-list">
                  {subtasks.map((st) => (
                    <div key={st.id} className="task-subtask-row">
                      <input
                        type="checkbox"
                        checked={st.status === "done"}
                        onChange={() => onToggleSubtaskStatus && void onToggleSubtaskStatus(st)}
                      />
                      <button
                        type="button"
                        className="task-subtask-link"
                        onClick={() => onSelectTask && onSelectTask(st)}
                        title={tr("Alfeladat adatlap megnyitása", "Open sub-task page")}
                      >
                        <span
                          style={{
                            textDecoration: st.status === "done" ? "line-through" : undefined,
                            opacity: st.status === "done" ? 0.7 : 1,
                          }}
                        >
                          {st.title}
                        </span>
                        <span className="pill-badge muted">{st.status}</span>
                        <ArrowUpRight size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {onCreateSubtask && (
                <div style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap", minWidth: 0 }}>
                  <input
                    value={newSubtaskTitle}
                    onChange={(e) => setNewSubtaskTitle(e.target.value)}
                    onKeyDown={async (e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && newSubtaskTitle.trim() && !subtaskBusy) {
                        e.preventDefault();
                        setSubtaskBusy(true);
                        try {
                          await onCreateSubtask(task.id, newSubtaskTitle.trim());
                          setNewSubtaskTitle("");
                        } finally {
                          setSubtaskBusy(false);
                        }
                      }
                    }}
                    placeholder={tr("+ Új alfeladat (saját adatlappal)...", "+ Add sub-task...")}
                    style={{ flex: "1 1 160px", minWidth: 0 }}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={subtaskBusy || !newSubtaskTitle.trim()}
                    onClick={async () => {
                      if (!newSubtaskTitle.trim()) return;
                      setSubtaskBusy(true);
                      try {
                        await onCreateSubtask(task.id, newSubtaskTitle.trim());
                        setNewSubtaskTitle("");
                      } finally {
                        setSubtaskBusy(false);
                      }
                    }}
                  >
                    <Plus size={13} /> {tr("Alfeladat", "Sub-task")}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Task-linked Sub-notes */}
          {task && (
            <div className="task-modal-field task-sub-section">
              <label>
                <FileText size={12} />{" "}
                {trf("Feladathoz kapcsolódó aljegyzetek ({0})", "Task Sub-notes ({0})", [linkedNotes.length])}
              </label>
              {linkedNotes.length > 0 && (
                <div className="task-subnotes-list">
                  {linkedNotes.map((ln) => (
                    <div key={ln.id} className="task-subnote-card">
                      <strong>{ln.title || (tr("Jegyzet", "Note"))}</strong>
                      {ln.body && (
                        <div className="muted-sm" style={{ marginTop: 2, whiteSpace: "pre-wrap" }}>
                          {ln.body.slice(0, 180)}
                          {ln.body.length > 180 ? "…" : ""}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {onCreateTaskSubnote && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4, minWidth: 0 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                    <input
                      value={newSubnoteTitle}
                      onChange={(e) => setNewSubnoteTitle(e.target.value)}
                      placeholder={tr("Aljegyzet címe...", "Sub-note title...")}
                      style={{ flex: "1 1 150px", minWidth: 0 }}
                    />
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={subnoteBusy || (!newSubnoteTitle.trim() && !newSubnoteBody.trim())}
                      onClick={async () => {
                        setSubnoteBusy(true);
                        try {
                          await onCreateTaskSubnote(
                            task.id,
                            project.id,
                            newSubnoteTitle.trim() || trf("{0} — aljegyzet", "{0} — sub-note", [task.title]),
                            newSubnoteBody
                          );
                          setNewSubnoteTitle("");
                          setNewSubnoteBody("");
                        } finally {
                          setSubnoteBusy(false);
                        }
                      }}
                    >
                      <Plus size={13} /> {tr("Aljegyzet", "Add Note")}
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={newSubnoteBody}
                    onChange={(e) => setNewSubnoteBody(e.target.value)}
                    placeholder={tr("Gyors jegyzet / ötlet ehhez a feladathoz...", "Quick sub-note content...")}
                  />
                </div>
              )}
            </div>
          )}

          <div className="modal-actions wizard-foot">
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {task && agents.length > 0 && (
                <>
                  <select
                    value={selectedAgentId}
                    onChange={(e) => setSelectedAgentId(e.target.value)}
                    style={{ maxWidth: 165 }}
                    title={tr("Agent kiválasztása", "Select AI Agent")}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.provider})
                      </option>
                    ))}
                  </select>
                  {smartMatches.find((m) => m.recommended) && (
                    <span className="pill-badge primary" style={{ fontSize: 11 }}>
                      {tr("Ajánlott:", "Recommended:")} {smartMatches.find((m) => m.recommended)?.agent_name}
                    </span>
                  )}
                  {(() => {
                    const picked = agents.find((a) => a.id === selectedAgentId);
                    if (!picked) return null;
                    const prov = (picked.provider || "").toLowerCase();
                    const aid = (picked.id || "").toLowerCase();
                    const isLocalAi =
                      ["ollama", "mlx", "lmstudio", "llamacpp", "local", "genesis"].some((k) =>
                        prov.includes(k) || aid.includes(k)
                      );
                    return isLocalAi ? (
                      <span className="pill-badge ok" style={{ fontSize: 11 }}>
                        {tr("100% Lokális · 0 $ · P3/P4 OK", "100% Local · $0 · P3/P4 OK")}
                      </span>
                    ) : (
                      <span className="pill-badge" style={{ fontSize: 11 }}>
                        {tr("BYO CLI · AnonimPass + L-3", "BYO CLI · AnonimPass + L-3")}
                      </span>
                    );
                  })()}
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={dispatchingAgent || !selectedAgentId}
                    onClick={async () => {
                      if (!selectedAgentId) return;
                      const picked = agents.find((a) => a.id === selectedAgentId);
                      const prov = (picked?.provider || "").toLowerCase();
                      const aid = (picked?.id || "").toLowerCase();
                      const isLocalAi =
                        ["ollama", "mlx", "lmstudio", "llamacpp", "local", "genesis"].some((k) =>
                          prov.includes(k) || aid.includes(k)
                        );
                      const isExternalCli = !isLocalAi;
                      if (isExternalCli && storeManaged) {
                        setDispatchError(
                          tr(
                            "A külső host CLI indítás áruházi (Store) kiadásban nem érhető el.",
                            "External host CLI execution is disabled in Store-managed builds."
                          )
                        );
                        return;
                      }
                      if (isExternalCli && !byoAck) {
                        setShowByoConfirm(true);
                        return;
                      }
                      setDispatchingAgent(true);
                      setDispatchError("");
                      try {
                        const dodCommands = dodCommandsText
                          .split(/[,\n]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        const classificationTags = classTagsText
                          .split(/[,\n]+/)
                          .map((s) => s.trim())
                          .filter(Boolean);
                        await api.dispatchTaskHarness(project.id, task.id, {
                          agent_id: selectedAgentId,
                          prompt: `${title}\n\n${description}`.trim(),
                          dod_commands: dodCommands,
                          classification_tags: classificationTags,
                          byo_cli_acknowledged: isExternalCli,
                        });
                        onDispatchedToAgent?.();
                        onClose();
                      } catch (e) {
                        setDispatchError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setDispatchingAgent(false);
                      }
                    }}
                  >
                    <Bot size={13} />
                    <Send size={12} />
                    <span>
                      {dispatchingAgent
                        ? "..."
                        : t("projectpass.send_to_agent")}
                    </span>
                  </button>
                </>
              )}
              {task && onDelete && (
                <button
                  type="button"
                  className="btn-sm danger"
                  disabled={busy}
                  onClick={async () => {
                    if (!window.confirm(tr("Biztosan törlöd ezt a feladatot?", "Delete this task?"))) {
                      return;
                    }
                    setBusy(true);
                    try {
                      await onDelete(task.id);
                      onClose();
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Trash2 size={14} /> {tr("Feladat törlése", "Delete Task")}
                </button>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn-sm" onClick={onClose}>
                {tr("Mégse", "Cancel")}
              </button>
              <button type="submit" className="btn-primary" disabled={busy || !title.trim()}>
                <Save size={14} />
                <span>{task ? (tr("Változások mentése", "Save Changes")) : (tr("Feladat létrehozása", "Create Task"))}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
      {pickerTarget && (
        <FolderPickerModal
          allowFiles={pickerTarget === "attachment"}
          initialUri={
            (pickerTarget === "folder" ? folderUri : newAttUri) || activeLocalUri || "local:///"
          }
          onSelect={(uri) => {
            if (pickerTarget === "folder") {
              setFolderUri(uri);
            } else {
              setNewAttUri(uri);
              if (!newAttName.trim()) {
                setNewAttName(uri.replace(/\/+$/, "").split("/").pop() || tr("fájl", "file"));
              }
            }
          }}
          onClose={() => setPickerTarget(null)}
        />
      )}
    </div>
  );
};
