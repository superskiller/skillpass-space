import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArrowUpRight,
  Ban,
  Bold,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Code,
  Columns2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderKanban,
  FolderPlus,
  Globe,
  Heading1,
  Heading2,
  Image,
  Italic,
  Link2,
  List,
  ListPlus,
  Loader2,
  Lock,
  LogIn,
  Palette,
  Paperclip,
  Pin,
  Pipette,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  StickyNote,
  Tag,
  Trash2,
  Users,
  Video,
  X,
} from "lucide-react";
import { api, openNoteWindow, type SyncTombstoneDto } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type {
  NoteAttachmentDto,
  NoteChecklistItemDto,
  NoteDto,
  ProjectDto,
  ProjectTaskDto,
  SkillPassSessionStatusDto,
  SpaceProfileConfig,
} from "../types/api";
import { SharedMarkdownPreview } from "../utils/markdown";

interface NotesPassViewProps {
  standaloneNoteId?: string;
  authStatus?: SkillPassSessionStatusDto | null;
  profileConfig?: SpaceProfileConfig | null;
  onSyncNotesNow?: () => Promise<{ ok: boolean; error?: string }>;
  onEnableNotesCloudSync?: () => Promise<{ ok: boolean; error?: string }>;
  onOpenSyncSettings?: () => void;
  onOpenAuth?: () => void;
  onOpenProjectPass: (projectId?: string) => void;
  onShowToast: (msg: string) => void;
}

const NOTE_COLOR_PRESETS: Array<{ id: string; labelHu: string; labelEn: string; hex: string }> = [
  { id: "amber", labelHu: "Méz", labelEn: "Amber", hex: "#F59E0B" },
  { id: "orange", labelHu: "Narancs", labelEn: "Orange", hex: "#EA580C" },
  { id: "rose", labelHu: "Korall", labelEn: "Coral", hex: "#F43F5E" },
  { id: "violet", labelHu: "Levendula", labelEn: "Violet", hex: "#8B5CF6" },
  { id: "blue", labelHu: "Kobalt", labelEn: "Blue", hex: "#2563EB" },
  { id: "sky", labelHu: "Égkék", labelEn: "Sky", hex: "#0EA5E9" },
  { id: "emerald", labelHu: "Menta", labelEn: "Emerald", hex: "#10B981" },
  { id: "teal", labelHu: "Türkiz", labelEn: "Teal", hex: "#14B8A6" },
];

const LEGACY_COLOR_HEX: Record<string, string> = NOTE_COLOR_PRESETS.reduce<Record<string, string>>(
  (acc, item) => {
    acc[item.id] = item.hex;
    return acc;
  },
  {}
);

function resolveNoteAccent(color?: string): string | null {
  const c = (color || "").trim();
  if (!c || c === "default") return null;
  const legacy = LEGACY_COLOR_HEX[c.toLowerCase()];
  if (legacy) return legacy;
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c)) {
    return c.toUpperCase();
  }
  return null;
}

function isCustomHexColor(color?: string): boolean {
  const resolved = resolveNoteAccent(color);
  if (!resolved) return false;
  return !NOTE_COLOR_PRESETS.some(
    (p) => p.hex.toUpperCase() === resolved.toUpperCase()
  );
}

const PRIORITY_META: Record<string, { labelHu: string; labelEn: string; hex: string }> = {
  urgent: { labelHu: "Sürgős", labelEn: "Urgent", hex: "#DC2626" },
  high: { labelHu: "Magas", labelEn: "High", hex: "#EA580C" },
  medium: { labelHu: "Közepes", labelEn: "Medium", hex: "#2563EB" },
  low: { labelHu: "Alacsony", labelEn: "Low", hex: "#64748B" },
};

const NoteColorPicker: React.FC<{
  value: string;
  onChange: (nextColor: string) => void;
  compact?: boolean;
  isHu?: boolean;
}> = ({ value, onChange, compact }) => {
  const { tr } = useI18n();
  const resolved = resolveNoteAccent(value);
  const customActive = isCustomHexColor(value);

  return (
    <div
      className={`keep-color-picker ${compact ? "compact" : ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`keep-color-clear ${!resolved ? "active" : ""}`}
        onClick={() => onChange("default")}
        title={tr("Alap (szín nélkül)", "Default (no color)")}
      >
        <Ban size={12} />
      </button>

      {NOTE_COLOR_PRESETS.map((c) => {
        const isActive =
          resolved?.toUpperCase() === c.hex.toUpperCase() || value === c.id;
        return (
          <button
            key={c.id}
            type="button"
            className={`keep-color-swatch ${isActive ? "active" : ""}`}
            style={{ background: c.hex }}
            title={tr(c.labelHu, c.labelEn)}
            onClick={() => onChange(c.hex)}
          >
            {isActive && <Check size={11} color="#ffffff" strokeWidth={3} />}
          </button>
        );
      })}

      <label
        className={`keep-custom-color-btn ${customActive ? "active" : ""}`}
        title={tr("Egyedi szín kiválasztása", "Pick custom color")}
      >
        <input
          type="color"
          value={resolved || "#2563EB"}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          aria-label={tr("Egyedi szín", "Custom color")}
        />
        {customActive && resolved ? (
          <span
            className="keep-custom-color-preview"
            style={{ background: resolved }}
          />
        ) : (
          <Pipette size={12} />
        )}
        <span>{customActive && resolved ? resolved : tr("Egyedi", "Custom")}</span>
      </label>
    </div>
  );
};

const LabelChipsEditor: React.FC<{
  labels: string[];
  suggestions: string[];
  onChange: (next: string[]) => void;
  isHu?: boolean;
  compact?: boolean;
}> = ({ labels, suggestions, onChange, compact }) => {
  const { tr } = useI18n();
  const [draft, setDraft] = useState("");

  const commitTag = (raw: string) => {
    const clean = raw.trim().replace(/^#+/, "").replace(/,/g, "").trim();
    if (!clean) {
      setDraft("");
      return;
    }
    if (!labels.some((l) => l.toLowerCase() === clean.toLowerCase())) {
      onChange([...labels, clean]);
    }
    setDraft("");
  };

  const remainingSuggestions = suggestions
    .filter((s) => !labels.some((l) => l.toLowerCase() === s.toLowerCase()))
    .slice(0, compact ? 5 : 8);

  return (
    <div
      className={`keep-tag-studio ${compact ? "compact" : ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="keep-tag-editor">
        <Tag size={12} className="keep-tag-ico" />
        {labels.map((tag) => (
          <span key={tag} className="keep-tag-pill">
            <span>#{tag}</span>
            <button
              type="button"
              className="keep-tag-remove"
              onClick={() => onChange(labels.filter((x) => x !== tag))}
              title={tr("Címke eltávolítása", "Remove label")}
            >
              <X size={10} />
            </button>
          </span>
        ))}
        <input
          type="text"
          className="keep-tag-input"
          value={draft}
          onChange={(e) => {
            const val = e.target.value;
            if (val.includes(",")) {
              commitTag(val);
            } else {
              setDraft(val);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitTag(draft);
            } else if (e.key === "Backspace" && !draft && labels.length > 0) {
              onChange(labels.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (draft.trim()) commitTag(draft);
          }}
          placeholder={
            labels.length === 0
              ? tr("+ Címke hozzáadása (Enter)...", "+ Add label (Enter)...")
              : tr("+ Új címke...", "+ Tag...")
          }
        />
      </div>
      {remainingSuggestions.length > 0 && (
        <div className="keep-tag-suggestions">
          <span className="keep-tag-sug-label">
            {tr("Gyors címkék:", "Quick tags:")}
          </span>
          {remainingSuggestions.map((sug) => (
            <button
              key={sug}
              type="button"
              className="keep-tag-suggestion"
              onClick={() => onChange([...labels, sug])}
            >
              + #{sug}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const NotesPassView: React.FC<NotesPassViewProps> = ({
  standaloneNoteId,
  authStatus,
  profileConfig,
  onSyncNotesNow,
  onEnableNotesCloudSync,
  onOpenSyncSettings,
  onOpenAuth,
  onOpenProjectPass,
  onShowToast,
}) => {
  const { lang, tr, bcp47, trf } = useI18n();
  const isHu = lang === "hu";

  const initialCache = useMemo(
    () => readViewCache<{ notes: NoteDto[]; projects: ProjectDto[] }>("notespass_v1"),
    []
  );
  const [notes, setNotes] = useState<NoteDto[]>(() => initialCache?.notes ?? []);
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [loading, setLoading] = useState(!initialCache);
  const hasNotesCacheRef = useRef<boolean>(Boolean(initialCache));
  const [search, setSearch] = useState("");
  const [labelFilter, setLabelFilter] = useState("all");
  const [folderFilter, setFolderFilter] = useState<string>("all"); // "all" | "none" | folder name
  const [customFolders, setCustomFolders] = useState<string[]>([]);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "notes" | "tasks">("all");
  const [showArchived, setShowArchived] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [trashedNotes, setTrashedNotes] = useState<SyncTombstoneDto[]>([]);
  const [openColorCardId, setOpenColorCardId] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<number | null>(null);
  const cloudPushTimerRef = useRef<number | null>(null);
  const didInitialPullRef = useRef(false);

  const notesCloudSyncEnabled = Boolean(
    authStatus?.authenticated &&
      profileConfig?.sync_mask?.cloud_sync_enabled &&
      profileConfig?.sync_mask?.notes !== false
  );

  useEffect(() => {
    if (!openColorCardId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".keep-card-color-tray, .keep-color-trigger")) return;
      setOpenColorCardId(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenColorCardId(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openColorCardId]);

  // Keep-style centered expandable composer (with instant autosave)
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composerTitle, setComposerTitle] = useState("");
  const [composerBody, setComposerBody] = useState("");
  const [composerColor, setComposerColor] = useState("default");
  const [composerPinned, setComposerPinned] = useState(false);
  const [composerLabels, setComposerLabels] = useState<string[]>([]);
  const [composerFolder, setComposerFolder] = useState("");
  const [showComposerChecklist, setShowComposerChecklist] = useState(false);
  const [composerChecklist, setComposerChecklist] = useState<NoteChecklistItemDto[]>([]);
  const [newCheckLine, setNewCheckLine] = useState("");
  const [composerSaveState, setComposerSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const composerRef = useRef<HTMLFormElement | null>(null);
  const composerNoteIdRef = useRef<string | null>(null);
  const composerLastSnapRef = useRef<string>("");
  const composerTimerRef = useRef<number | null>(null);
  const composerInFlightRef = useRef<Promise<NoteDto | null> | null>(null);
  const composerPendingRef = useRef<boolean>(false);
  const composerDraftRef = useRef<{
    expanded: boolean;
    title: string;
    body: string;
    color: string;
    pinned: boolean;
    labels: string[];
    folder: string;
    checklist: NoteChecklistItemDto[];
    newCheck: string;
  }>({
    expanded: false,
    title: "",
    body: "",
    color: "default",
    pinned: false,
    labels: [],
    folder: "",
    checklist: [],
    newCheck: "",
  });

  // Inline retroactive checklist adder per card
  const [inlineAddNoteId, setInlineAddNoteId] = useState<string | null>(null);
  const [inlineTaskText, setInlineTaskText] = useState("");

  // Edit modal & Promote to ProjectPass modal
  const [editingNote, setEditingNote] = useState<NoteDto | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editColor, setEditColor] = useState("default");
  const [editPinned, setEditPinned] = useState(false);
  const [editLabels, setEditLabels] = useState<string[]>([]);
  const [editFolder, setEditFolder] = useState("");
  const [editLinkedProjectId, setEditLinkedProjectId] = useState("");
  const [editLinkedTaskId, setEditLinkedTaskId] = useState("");
  const [editAttachments, setEditAttachments] = useState<NoteAttachmentDto[]>([]);
  const [editSyncScope, setEditSyncScope] = useState("default");
  const [editShareScope, setEditShareScope] = useState("private");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [newSubNoteTitle, setNewSubNoteTitle] = useState("");
  const [newAttKind, setNewAttKind] = useState<NoteAttachmentDto["kind"]>("file");
  const [newAttName, setNewAttName] = useState("");
  const [newAttUri, setNewAttUri] = useState("");
  const [editChecklist, setEditChecklist] = useState<NoteChecklistItemDto[]>([]);
  const [editNewCheck, setEditNewCheck] = useState("");
  const [editViewMode, setEditViewMode] = useState<"edit" | "preview" | "split">("edit");
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle"
  );
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [backdropNudge, setBackdropNudge] = useState(false);
  const nudgeTimerRef = useRef<number | null>(null);
  const standaloneInitRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastSavedSnapRef = useRef<string>("");
  const autosaveTimerRef = useRef<number | null>(null);
  const editInFlightRef = useRef<Promise<NoteDto | null> | null>(null);
  const editPendingRef = useRef<boolean>(false);
  const latestDraftRef = useRef<{
    id: string;
    title: string;
    body: string;
    color: string;
    pinned: boolean;
    labels: string[];
    folder: string;
    linkedProjectId: string;
    linkedTaskId: string;
    attachments: NoteAttachmentDto[];
    syncScope: string;
    shareScope: string;
    checklist: NoteChecklistItemDto[];
    newCheck: string;
  } | null>(null);

  const [promoteNote, setPromoteNote] = useState<NoteDto | null>(null);
  const [promoteProjectId, setPromoteProjectId] = useState("");
  const [promoteBoardId, setPromoteBoardId] = useState("default");
  const [promoteStatus, setPromoteStatus] = useState("todo");
  const [promotePriority, setPromotePriority] = useState("medium");
  const [promoteSubtasks, setPromoteSubtasks] = useState(true);
  const promoteProjectIdRef = useRef(promoteProjectId);
  promoteProjectIdRef.current = promoteProjectId;

  const loadAll = useCallback(async () => {
    if (!hasNotesCacheRef.current) setLoading(true);
    try {
      const [nList, pList, tRes] = await Promise.all([
        api.listNotes(),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.listSyncTrash("note").catch(() => ({ items: [] as SyncTombstoneDto[] })),
      ]);
      const tList = tRes.items;
      setNotes(nList);
      setProjects(pList);
      setTrashedNotes(tList);
      hasNotesCacheRef.current = true;
      writeViewCache("notespass_v1", { notes: nList, projects: pList });
      if (pList.length > 0 && !promoteProjectIdRef.current) {
        setPromoteProjectId(pList[0].id);
        const firstBoard = pList[0].boards?.[0];
        if (firstBoard) {
          setPromoteBoardId(firstBoard.id);
          setPromoteStatus(firstBoard.columns?.[0]?.id || "todo");
        }
      }
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const notifyNotesChanged = useCallback(
    (noteId: string) => {
      try {
        const bc = new BroadcastChannel("skillpass-notes-sync");
        bc.postMessage({ type: "note-updated", noteId, ts: Date.now() });
        bc.close();
      } catch {
        // BroadcastChannel unavailable
      }
      try {
        window.localStorage.setItem(
          "skillpass_notes_sync_ping",
          `${noteId}:${Date.now()}`
        );
      } catch {
        // ignore storage quota errors
      }
      if (notesCloudSyncEnabled && noteId !== "*") {
        if (cloudPushTimerRef.current !== null) {
          window.clearTimeout(cloudPushTimerRef.current);
        }
        cloudPushTimerRef.current = window.setTimeout(() => {
          cloudPushTimerRef.current = null;
          api
            .runSyncCoordinator()
            .then(() => {
              setLastCloudSyncAt(Date.now());
              window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
            })
            .catch(() => {});
        }, 2500);
      }
    },
    [notesCloudSyncEnabled]
  );

  useEffect(() => {
    if (standaloneNoteId || !notesCloudSyncEnabled || !onSyncNotesNow || didInitialPullRef.current) {
      return;
    }
    didInitialPullRef.current = true;
    void (async () => {
      const res = await onSyncNotesNow();
      if (res.ok) {
        setLastCloudSyncAt(Date.now());
        const [nList, pList] = await Promise.all([
          api.listNotes().catch(() => null),
          api.listProjects().catch(() => null),
        ]);
        if (nList) setNotes(nList);
        if (pList) setProjects(pList);
      }
    })();
  }, [notesCloudSyncEnabled, onSyncNotesNow, standaloneNoteId]);

  useEffect(() => {
    return () => {
      if (cloudPushTimerRef.current !== null) {
        window.clearTimeout(cloudPushTimerRef.current);
      }
    };
  }, []);

  const handleManualNotesSync = async () => {
    if (!onSyncNotesNow || syncBusy) return;
    setSyncBusy(true);
    try {
      const res = await onSyncNotesNow();
      if (res.ok) {
        setLastCloudSyncAt(Date.now());
        await loadAll();
        onShowToast(
          tr("NotesPass felhő szinkron kész.", "NotesPass cloud sync complete.")
        );
      } else {
        onShowToast(res.error || (tr("Szinkron hiba", "Sync failed")));
      }
    } finally {
      setSyncBusy(false);
    }
  };

  const handleQuickEnableSync = async () => {
    if (!onEnableNotesCloudSync || syncBusy) return;
    setSyncBusy(true);
    try {
      const res = await onEnableNotesCloudSync();
      if (res.ok) {
        setLastCloudSyncAt(Date.now());
        await loadAll();
        onShowToast(
          tr("NotesPass felhő szinkron bekapcsolva és szinkronizálva!", "NotesPass cloud sync enabled & synced!")
        );
      } else {
        onShowToast(res.error || (tr("Bekapcsolási hiba", "Enable failed")));
      }
    } finally {
      setSyncBusy(false);
    }
  };

  useEffect(() => {
    if (standaloneNoteId) return;
    let disposed = false;
    const refreshSilently = () => {
      Promise.all([
        api.listNotes(),
        api.listProjects().catch(() => null),
        api.listSyncTrash("note").then((r) => r.items).catch(() => null),
      ])
        .then(([nList, pList, tList]) => {
          if (disposed) return;
          setNotes(nList);
          if (pList) setProjects(pList);
          if (tList) setTrashedNotes(tList);
        })
        .catch(() => {});
    };

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("skillpass-notes-sync");
      bc.onmessage = () => refreshSilently();
    } catch {
      // BroadcastChannel unavailable
    }

    const onStorage = (e: StorageEvent) => {
      if (e.key === "skillpass_notes_sync_ping") refreshSilently();
    };
    const onFocus = () => refreshSilently();
    const onSyncUpdated = () => refreshSilently();

    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener("skillpass-sync-updated", onSyncUpdated);
    return () => {
      disposed = true;
      try {
        bc?.close();
      } catch {
        // ignore
      }
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("skillpass-sync-updated", onSyncUpdated);
    };
  }, [standaloneNoteId]);

  const allLabels = useMemo(() => {
    const s = new Set<string>();
    for (const n of notes) {
      for (const l of n.labels) s.add(l);
    }
    return Array.from(s).sort();
  }, [notes]);

  const allFolders = useMemo(() => {
    const s = new Set<string>(customFolders);
    for (const n of notes) {
      const f = (n.folder || "").trim();
      if (f) s.add(f);
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [customFolders, notes]);

  const childNotesMap = useMemo(() => {
    const map = new Map<string, NoteDto[]>();
    for (const n of notes) {
      const pid = (n.parent_note_id || "").trim();
      if (!pid) continue;
      const arr = map.get(pid) || [];
      arr.push(n);
      map.set(pid, arr);
    }
    return map;
  }, [notes]);

  const taskNotesCount = useMemo(
    () =>
      notes.filter(
        (n) =>
          n.archived === showArchived &&
          !n.parent_note_id &&
          Boolean(n.linked_project_id)
      ).length,
    [notes, showArchived]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return notes.filter((n) => {
      if (n.archived !== showArchived) return false;
      // Show sub-notes nested inside their parent card/editor unless user searches
      if (!q && Boolean(n.parent_note_id)) return false;
      if (folderFilter === "none" && Boolean((n.folder || "").trim())) return false;
      if (folderFilter !== "all" && folderFilter !== "none" && (n.folder || "").trim() !== folderFilter) {
        return false;
      }
      if (typeFilter === "tasks" && !n.linked_project_id) return false;
      if (typeFilter === "notes" && Boolean(n.linked_project_id)) return false;
      if (labelFilter !== "all" && !n.labels.includes(labelFilter)) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        (n.folder || "").toLowerCase().includes(q) ||
        n.labels.some((l) => l.toLowerCase().includes(q)) ||
        n.checklist.some((c) => c.text.toLowerCase().includes(q))
      );
    });
  }, [notes, search, folderFilter, labelFilter, typeFilter, showArchived]);

  const pinnedNotes = useMemo(() => filtered.filter((n) => n.pinned), [filtered]);
  const otherNotes = useMemo(() => filtered.filter((n) => !n.pinned), [filtered]);

  const addComposerCheck = () => {
    const txt = newCheckLine.trim();
    if (!txt) return;
    setComposerChecklist((prev) => [
      ...prev,
      { id: `nc_${Date.now()}_${prev.length}`, text: txt, done: false },
    ]);
    setNewCheckLine("");
  };

  useEffect(() => {
    composerDraftRef.current = {
      expanded: composerExpanded,
      title: composerTitle,
      body: composerBody,
      color: composerColor,
      pinned: composerPinned,
      labels: composerLabels,
      folder: composerFolder,
      checklist: composerChecklist,
      newCheck: newCheckLine,
    };
  }, [
    composerExpanded,
    composerTitle,
    composerBody,
    composerColor,
    composerPinned,
    composerLabels,
    composerFolder,
    composerChecklist,
    newCheckLine,
  ]);

  const flushComposerAutosave = useCallback(
    async (includePendingCheck = false): Promise<NoteDto | null> => {
      if (composerInFlightRef.current) {
        composerPendingRef.current = true;
        await composerInFlightRef.current;
      }

      const draft = composerDraftRef.current;
      let pendingList = [...draft.checklist];
      if (includePendingCheck && draft.newCheck.trim()) {
        pendingList = [
          ...pendingList,
          { id: `nc_${Date.now()}`, text: draft.newCheck.trim(), done: false },
        ];
        setComposerChecklist(pendingList);
        setNewCheckLine("");
      }

      const hasContent = Boolean(
        draft.title.trim() || draft.body.trim() || pendingList.length > 0
      );
      const existingId = composerNoteIdRef.current;
      if (!hasContent && !existingId) {
        return null;
      }

      const labelsArr = draft.labels.map((s) => s.trim()).filter(Boolean);
      const resolvedFolder =
        draft.folder.trim() ||
        (folderFilter !== "all" && folderFilter !== "none" ? folderFilter : "");
      const snap = JSON.stringify({
        id: existingId || "",
        title: draft.title,
        body: draft.body,
        color: draft.color,
        pinned: draft.pinned,
        labels: labelsArr,
        folder: resolvedFolder,
        checklist: pendingList,
      });
      if (snap === composerLastSnapRef.current) {
        return null;
      }

      const run = (async (): Promise<NoteDto | null> => {
        setComposerSaveState("saving");
        try {
          let saved: NoteDto;
          if (!existingId) {
            saved = await api.createNote({
              title: draft.title.trim(),
              body: draft.body,
              color: draft.color,
              pinned: draft.pinned,
              labels: labelsArr,
              folder: resolvedFolder,
              checklist: pendingList,
            });
            composerNoteIdRef.current = saved.id;
            setNotes((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
          } else {
            saved = await api.updateNote(existingId, {
              title: draft.title.trim(),
              body: draft.body,
              color: draft.color,
              pinned: draft.pinned,
              labels: labelsArr,
              folder: resolvedFolder,
              checklist: pendingList,
            });
            setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
          }
          composerLastSnapRef.current = JSON.stringify({
            id: saved.id,
            title: draft.title,
            body: draft.body,
            color: draft.color,
            pinned: draft.pinned,
            labels: labelsArr,
            folder: resolvedFolder,
            checklist: pendingList,
          });
          setComposerSaveState("saved");
          notifyNotesChanged(saved.id);
          return saved;
        } catch (err) {
          setComposerSaveState("error");
          if (includePendingCheck) {
            onShowToast(String(err));
          }
          return null;
        } finally {
          composerInFlightRef.current = null;
        }
      })();

      composerInFlightRef.current = run;
      const result = await run;
      if (composerPendingRef.current) {
        composerPendingRef.current = false;
        await flushComposerAutosave(false);
      }
      return result;
    },
    [folderFilter, notifyNotesChanged, onShowToast]
  );

  // Instant 300ms debounced autosave for quick composer as soon as anything is typed
  useEffect(() => {
    if (!composerExpanded) return;
    const hasContent = Boolean(
      composerTitle.trim() || composerBody.trim() || composerChecklist.length > 0
    );
    if (!hasContent && !composerNoteIdRef.current) return;

    if (composerTimerRef.current !== null) {
      window.clearTimeout(composerTimerRef.current);
    }
    composerTimerRef.current = window.setTimeout(() => {
      composerTimerRef.current = null;
      void flushComposerAutosave(false);
    }, 300);

    return () => {
      if (composerTimerRef.current !== null) {
        window.clearTimeout(composerTimerRef.current);
        composerTimerRef.current = null;
      }
    };
  }, [
    composerExpanded,
    composerTitle,
    composerBody,
    composerColor,
    composerPinned,
    composerLabels,
    composerChecklist,
    flushComposerAutosave,
  ]);

  const closeComposer = useCallback(async () => {
    if (composerTimerRef.current !== null) {
      window.clearTimeout(composerTimerRef.current);
      composerTimerRef.current = null;
    }
    await flushComposerAutosave(true);
    composerNoteIdRef.current = null;
    composerLastSnapRef.current = "";
    composerPendingRef.current = false;
    setComposerTitle("");
    setComposerBody("");
    setComposerColor("default");
    setComposerPinned(false);
    setComposerLabels([]);
    setComposerFolder("");
    setShowComposerChecklist(false);
    setComposerChecklist([]);
    setNewCheckLine("");
    setComposerSaveState("idle");
    setComposerExpanded(false);
  }, [flushComposerAutosave]);

  // Save composer automatically when clicking outside (Google Keep style)
  useEffect(() => {
    if (!composerExpanded) return;
    const onMouseDown = (e: MouseEvent) => {
      const targetEl = e.target as Node | null;
      if (composerRef.current && targetEl && !composerRef.current.contains(targetEl)) {
        void closeComposer();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [composerExpanded, closeComposer]);

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    await closeComposer();
  };

  const toggleCheckItem = async (note: NoteDto, itemId: string) => {
    const updatedChecklist = note.checklist.map((c) =>
      c.id === itemId ? { ...c, done: !c.done } : c
    );
    try {
      const saved = await api.updateNote(note.id, { checklist: updatedChecklist });
      setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      notifyNotesChanged(saved.id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const appendTaskToNote = async (note: NoteDto, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const nextChecklist = [
      ...note.checklist,
      { id: `nc_${Date.now()}_${note.checklist.length}`, text: clean, done: false },
    ];
    try {
      const saved = await api.updateNote(note.id, { checklist: nextChecklist });
      setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      setInlineTaskText("");
      notifyNotesChanged(saved.id);
      onShowToast(tr("Feladat hozzáadva a jegyzethez.", "Task added to note."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const makeNoteSnap = (payload: {
    id: string;
    title: string;
    body: string;
    color: string;
    pinned: boolean;
    labels: string[];
    folder: string;
    linkedProjectId: string;
    linkedTaskId: string;
    attachments: NoteAttachmentDto[];
    syncScope: string;
    shareScope: string;
    checklist: NoteChecklistItemDto[];
  }) => JSON.stringify(payload);

  useEffect(() => {
    if (!editingNote) {
      latestDraftRef.current = null;
      return;
    }
    latestDraftRef.current = {
      id: editingNote.id,
      title: editTitle,
      body: editBody,
      color: editColor,
      pinned: editPinned,
      labels: editLabels,
      folder: editFolder,
      linkedProjectId: editLinkedProjectId,
      linkedTaskId: editLinkedTaskId,
      attachments: editAttachments,
      syncScope: editSyncScope,
      shareScope: editShareScope,
      checklist: editChecklist,
      newCheck: editNewCheck,
    };
  }, [
    editingNote,
    editTitle,
    editBody,
    editColor,
    editPinned,
    editLabels,
    editFolder,
    editLinkedProjectId,
    editLinkedTaskId,
    editAttachments,
    editSyncScope,
    editShareScope,
    editChecklist,
    editNewCheck,
  ]);

  const flushEditAutosave = useCallback(
    async (includePendingCheck = false): Promise<NoteDto | null> => {
      if (editInFlightRef.current) {
        editPendingRef.current = true;
        await editInFlightRef.current;
      }

      const draft = latestDraftRef.current;
      if (!draft) return null;

      let nextChecklist = draft.checklist;
      if (includePendingCheck && draft.newCheck.trim()) {
        nextChecklist = [
          ...draft.checklist,
          { id: `nc_${Date.now()}`, text: draft.newCheck.trim(), done: false },
        ];
        setEditChecklist(nextChecklist);
        setEditNewCheck("");
      }

      const labelsArr = draft.labels.map((s) => s.trim()).filter(Boolean);
      const snap = makeNoteSnap({
        id: draft.id,
        title: draft.title,
        body: draft.body,
        color: draft.color,
        pinned: draft.pinned,
        labels: labelsArr,
        folder: draft.folder,
        linkedProjectId: draft.linkedProjectId,
        linkedTaskId: draft.linkedTaskId,
        attachments: draft.attachments,
        syncScope: draft.syncScope,
        shareScope: draft.shareScope,
        checklist: nextChecklist,
      });

      if (snap === lastSavedSnapRef.current) {
        return null;
      }

      const run = (async (): Promise<NoteDto | null> => {
        setAutosaveStatus("saving");
        try {
          const saved = await api.updateNote(draft.id, {
            title: draft.title.trim(),
            body: draft.body,
            color: draft.color,
            pinned: draft.pinned,
            labels: labelsArr,
            folder: draft.folder.trim(),
            linked_project_id: draft.linkedProjectId.trim(),
            linked_task_id: draft.linkedTaskId.trim(),
            attachments: draft.attachments,
            sync_scope: draft.syncScope,
            share_scope: draft.shareScope,
            checklist: nextChecklist,
          });
          lastSavedSnapRef.current = snap;
          setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
          setEditingNote((prev) => (prev && prev.id === saved.id ? saved : prev));
          setAutosaveStatus("saved");
          setLastSavedAt(Date.now());
          notifyNotesChanged(saved.id);
          return saved;
        } catch (err) {
          setAutosaveStatus("error");
          if (includePendingCheck) {
            onShowToast(String(err));
          }
          return null;
        } finally {
          editInFlightRef.current = null;
        }
      })();

      editInFlightRef.current = run;
      const result = await run;
      if (editPendingRef.current) {
        editPendingRef.current = false;
        await flushEditAutosave(false);
      }
      return result;
    },
    [notifyNotesChanged, onShowToast]
  );

  // Instant 300ms debounced autosave while editing in the popup modal
  useEffect(() => {
    if (!editingNote) return;
    const snap = makeNoteSnap({
      id: editingNote.id,
      title: editTitle,
      body: editBody,
      color: editColor,
      pinned: editPinned,
      labels: editLabels,
      folder: editFolder,
      linkedProjectId: editLinkedProjectId,
      linkedTaskId: editLinkedTaskId,
      attachments: editAttachments,
      syncScope: editSyncScope,
      shareScope: editShareScope,
      checklist: editChecklist,
    });
    if (snap === lastSavedSnapRef.current) return;

    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void flushEditAutosave(false);
    }, 300);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [
    editingNote,
    editTitle,
    editBody,
    editColor,
    editPinned,
    editLabels,
    editFolder,
    editLinkedProjectId,
    editLinkedTaskId,
    editAttachments,
    editSyncScope,
    editShareScope,
    editChecklist,
    flushEditAutosave,
  ]);

  // Flush any pending unsaved composer/modal note when switching away from NotesPass
  useEffect(() => {
    return () => {
      if (composerTimerRef.current !== null) {
        window.clearTimeout(composerTimerRef.current);
      }
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
      }
      void flushComposerAutosave(true);
      void flushEditAutosave(true);
    };
  }, [flushComposerAutosave, flushEditAutosave]);

  const openEditModal = useCallback((note: NoteDto) => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setBackdropNudge(false);
    setEditingNote(note);
    setEditTitle(note.title);
    setEditBody(note.body);
    setEditColor(note.color || "default");
    setEditPinned(note.pinned);
    setEditLabels([...note.labels]);
    setEditFolder(note.folder || "");
    setEditLinkedProjectId(note.linked_project_id || "");
    setEditLinkedTaskId(note.linked_task_id || "");
    setEditAttachments((note.attachments || []).map((a) => ({ ...a })));
    setEditSyncScope(note.sync_scope || "default");
    setEditShareScope(note.share_scope || "private");
    setAdvancedOpen(false);
    setNewSubNoteTitle("");
    const clonedList = note.checklist.map((c) => ({ ...c }));
    setEditChecklist(clonedList);
    setEditNewCheck("");
    setEditViewMode("edit");
    setAutosaveStatus("idle");
    setLastSavedAt(note.updated_at_ms || null);
    lastSavedSnapRef.current = makeNoteSnap({
      id: note.id,
      title: note.title,
      body: note.body,
      color: note.color || "default",
      pinned: note.pinned,
      labels: note.labels,
      folder: note.folder || "",
      linkedProjectId: note.linked_project_id || "",
      linkedTaskId: note.linked_task_id || "",
      attachments: note.attachments || [],
      syncScope: note.sync_scope || "default",
      shareScope: note.share_scope || "private",
      checklist: clonedList,
    });
    window.setTimeout(() => textareaRef.current?.focus(), 40);
  }, []);

  useEffect(() => {
    if (!standaloneNoteId || standaloneInitRef.current) return;
    const found = notes.find((n) => n.id === standaloneNoteId);
    if (found) {
      standaloneInitRef.current = true;
      openEditModal(found);
    }
  }, [notes, openEditModal, standaloneNoteId]);

  useEffect(() => {
    if (!standaloneNoteId || !editingNote) return;
    const label = editTitle.trim() || (tr("Jegyzet", "Note"));
    document.title = `${label} — NotesPass`;
  }, [editTitle, editingNote, isHu, standaloneNoteId]);

  useEffect(() => {
    return () => {
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
      }
    };
  }, []);

  const triggerBackdropNudge = useCallback(() => {
    setBackdropNudge(true);
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
    }
    nudgeTimerRef.current = window.setTimeout(() => {
      setBackdropNudge(false);
      nudgeTimerRef.current = null;
    }, 450);
  }, []);

  const closeEditModal = useCallback(
    async (closeWindow = false) => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      await flushEditAutosave(true);
      if (closeWindow) {
        window.close();
        return;
      }
      setEditingNote(null);
    },
    [flushEditAutosave]
  );

  const handlePopOutNote = useCallback(
    async (note: NoteDto, closeModalFirst = false) => {
      try {
        let titleForWin = note.title;
        if (closeModalFirst) {
          if (autosaveTimerRef.current !== null) {
            window.clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = null;
          }
          const saved = await flushEditAutosave(true);
          titleForWin = (saved?.title ?? editTitle).trim();
          setEditingNote(null);
        }
        await openNoteWindow(
          note.id,
          titleForWin || (tr("Jegyzet", "Note"))
        );
      } catch (err) {
        onShowToast(String(err));
      }
    },
    [editTitle, flushEditAutosave, isHu, onShowToast]
  );

  const applyMarkdown = (prefix: string, suffix = "", placeholder = "") => {
    const el = textareaRef.current;
    if (!el) {
      setEditBody((prev) => `${prev}${prev && !prev.endsWith("\n") ? "\n" : ""}${prefix}${placeholder}${suffix}`);
      return;
    }
    const start = el.selectionStart ?? editBody.length;
    const end = el.selectionEnd ?? editBody.length;
    const selected = editBody.slice(start, end) || placeholder;
    const next = `${editBody.slice(0, start)}${prefix}${selected}${suffix}${editBody.slice(end)}`;
    setEditBody(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const selStart = start + prefix.length;
      const selEnd = selStart + selected.length;
      el.setSelectionRange(selStart, selEnd);
    });
  };

  const togglePin = async (note: NoteDto) => {
    try {
      const saved = await api.updateNote(note.id, { pinned: !note.pinned });
      setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      notifyNotesChanged(saved.id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const cycleColor = async (note: NoteDto, colorId: string) => {
    try {
      const saved = await api.updateNote(note.id, { color: colorId });
      setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      notifyNotesChanged(saved.id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const toggleArchive = async (note: NoteDto) => {
    try {
      const saved = await api.updateNote(note.id, { archived: !note.archived });
      setNotes((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
      notifyNotesChanged(saved.id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteNote(id);
      setNotes((prev) => prev.filter((x) => x.id !== id));
      onShowToast(
        tr(
          "A jegyzet a Kukába került (minden eszközön szinkronizálva).",
          "Note moved to Trash (synced across devices)."
        )
      );
      api
        .listSyncTrash("note")
        .then((r) => setTrashedNotes(r.items))
        .catch(() => {});
      notifyNotesChanged(id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleRestoreTrashed = async (entityId: string) => {
    try {
      await api.restoreSyncTrashItem("note", entityId);
      onShowToast(tr("Jegyzet visszaállítva a Kukából.", "Note restored from Trash."));
      await loadAll();
      notifyNotesChanged(entityId);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handlePurgeTrashed = async (entityId: string) => {
    try {
      await api.purgeSyncTrashItem("note", entityId);
      setTrashedNotes((prev) => prev.filter((x) => x.entity_id !== entityId));
      onShowToast(tr("Jegyzet véglegesen törölve.", "Note permanently deleted."));
      notifyNotesChanged(entityId);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleEmptyNotesTrash = async () => {
    try {
      await api.emptySyncTrash("note");
      setTrashedNotes([]);
      onShowToast(tr("Jegyzet Kuka ürítve.", "Notes Trash emptied."));
      notifyNotesChanged("*");
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openPromoteModal = (note: NoteDto) => {
    setPromoteNote(note);
    setPromoteSubtasks(note.checklist.length > 0);
    if (projects.length > 0) {
      const prj = projects.find((p) => p.id === promoteProjectId) || projects[0];
      setPromoteProjectId(prj.id);
      const b = prj.boards?.[0];
      setPromoteBoardId(b?.id || "default");
      setPromoteStatus(b?.columns?.[0]?.id || "todo");
    }
  };

  const buildNoteMarkdownPayload = useCallback(
    (note: NoteDto): { fileName: string; markdown: string } => {
      const children = childNotesMap.get(note.id) || [];
      const titleText = (note.title || tr("Jegyzet", "Note")).trim();
      const lines: string[] = [`# ${titleText}`];
      const meta: string[] = [];
      if (note.folder) meta.push(`${tr("Mappa:", "Folder:")} ${note.folder}`);
      if (note.labels.length > 0) meta.push(`${tr("Címkék:", "Labels:")} ${note.labels.map((l) => `#${l}`).join(", ")}`);
      const linkedProj = note.linked_project_id
        ? projects.find((p) => p.id === note.linked_project_id)?.name
        : "";
      if (linkedProj) meta.push(`${tr("Projekt:", "Project:")} ${linkedProj}`);
      if (note.share_scope && note.share_scope !== "private") meta.push(`${tr("Megosztás:", "Sharing:")} ${note.share_scope}`);
      if (meta.length > 0) lines.push("", `> ${meta.join(" · ")}`);
      if (note.body.trim()) {
        lines.push("", note.body.trim());
      }
      if (note.checklist.length > 0) {
        lines.push("", tr("## Teendők", "## Checklist"));
        for (const item of note.checklist) {
          lines.push(`- [${item.done ? "x" : " "}] ${item.text}`);
        }
      }
      if ((note.attachments || []).length > 0) {
        lines.push("", tr("## Csatolmányok", "## Attachments"));
        for (const att of note.attachments || []) {
          lines.push(`- [${att.kind}] ${att.name}: ${att.uri}`);
        }
      }
      if (children.length > 0) {
        lines.push("", tr("## Aljegyzetek", "## Sub-notes"));
        for (const ch of children) {
          lines.push("", `### ${ch.title || tr("Aljegyzet", "Sub-note")}`);
          if (ch.body.trim()) lines.push("", ch.body.trim());
        }
      }
      const md = lines.join("\n") + "\n";
      const slug =
        titleText
          .toLowerCase()
          .replace(/[^a-z0-9\u00e1\u00e9\u00ed\u00f3\u00f6\u0151\u00fa\u00fc\u0171_-]+/gi, "-")
          .replace(/^-+|-+$/g, "") || "note";
      return { fileName: `${slug}.md`, markdown: md };
    },
    [childNotesMap, projects, tr]
  );

  const exportNoteAsMarkdown = useCallback(
    (note: NoteDto) => {
      const { fileName, markdown: md } = buildNoteMarkdownPayload(note);
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onShowToast(trf("Markdown exportálva: {0}", "Exported: {0}", [fileName]));
    },
    [buildNoteMarkdownPayload, onShowToast, trf]
  );

  const handleCreateSubNote = useCallback(
    async (parent: NoteDto, subTitle: string) => {
      const clean = subTitle.trim();
      if (!clean) return;
      try {
        const created = await api.createNote({
          title: clean,
          body: "",
          folder: parent.folder || "",
          parent_note_id: parent.id,
          linked_project_id: parent.linked_project_id || "",
          linked_task_id: parent.linked_task_id || "",
          color: parent.color || "default",
        });
        setNotes((prev) => [created, ...prev]);
        setNewSubNoteTitle("");
        notifyNotesChanged(created.id);
        onShowToast(trf("Aljegyzet hozzáadva: {0}", "Sub-note added: {0}", [created.title]));
      } catch (err) {
        onShowToast(String(err));
      }
    },
    [isHu, notifyNotesChanged, onShowToast]
  );

  const handlePromoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoteNote || !promoteProjectId) return;
    try {
      const res = await api.promoteNoteToTask(promoteNote.id, {
        project_id: promoteProjectId,
        board_id: promoteBoardId,
        status: promoteStatus,
        priority: promotePriority,
        promote_checklist_as_subtasks: promoteSubtasks,
      });
      setNotes((prev) => prev.map((x) => (x.id === res.note.id ? res.note : x)));
      await loadAll();
      setEditingNote((prev) => (prev && prev.id === res.note.id ? res.note : prev));
      setPromoteNote(null);
      notifyNotesChanged(res.note.id);
      onShowToast(
        trf("Átadva a ProjectPass feladatlistába: {0}", "Promoted to task: {0}", [res.task.title])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const getLinkedProjectInfo = useCallback(
    (note: NoteDto) => {
      if (!note.linked_project_id) return null;
      const project =
        projects.find((p) => p.id === note.linked_project_id) || null;
      const task: ProjectTaskDto | null =
        project && note.linked_task_id
          ? (project.tasks || []).find((tk) => tk.id === note.linked_task_id) ||
            null
          : null;
      const board =
        project && task
          ? project.boards?.find((b) => b.id === task.board_id) ||
            project.boards?.[0] ||
            null
          : project?.boards?.[0] || null;
      const columns =
        board?.columns && board.columns.length > 0
          ? board.columns
          : [
              { id: "todo", name: tr("Teendő", "To Do"), color: "#64748B", is_done: false },
              {
                id: "in_progress",
                name: tr("Folyamatban", "In Progress"),
                color: "#2563EB",
                is_done: false,
              },
              { id: "done", name: tr("Kész", "Done"), color: "#10B981", is_done: true },
            ];
      const column = task
        ? columns.find((c) => c.id === task.status) || null
        : null;
      return { project, task, board, columns, column };
    },
    [isHu, projects]
  );

  const handleUpdateLinkedTaskStatus = useCallback(
    async (projectId: string, taskId: string, nextStatus: string, noteId?: string) => {
      try {
        const updated = await api.updateProjectTask(projectId, taskId, {
          status: nextStatus,
        });
        setProjects((prev) =>
          prev.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  tasks: (p.tasks || []).map((tk) =>
                    tk.id === updated.id ? updated : tk
                  ),
                }
              : p
          )
        );
        if (noteId) notifyNotesChanged(noteId);
        onShowToast(
          tr("Projektfeladat státusza frissítve.", "Linked task status updated.")
        );
      } catch (err) {
        onShowToast(String(err));
      }
    },
    [isHu, notifyNotesChanged, onShowToast]
  );

  const selectedPromoteProject = projects.find((p) => p.id === promoteProjectId);
  const selectedPromoteBoards = selectedPromoteProject?.boards || [];
  const selectedPromoteBoard =
    selectedPromoteBoards.find((b) => b.id === promoteBoardId) || selectedPromoteBoards[0];

  const renderCard = (n: NoteDto) => {
    const isAddingInline = inlineAddNoteId === n.id;
    const doneCount = n.checklist.filter((c) => c.done).length;
    const accent = resolveNoteAccent(n.color);
    const linked = getLinkedProjectInfo(n);
    const childNotes = childNotesMap.get(n.id) || [];
    const attCount = n.attachments?.length ?? 0;
    const prio = linked?.task
      ? PRIORITY_META[linked.task.priority] || PRIORITY_META.medium
      : null;
    const isColorTrayOpen = openColorCardId === n.id;
    const shareLabel =
      n.share_scope === "shared"
        ? tr("Megosztott", "Shared")
        : n.share_scope === "workspace"
          ? tr("Munkatér", "Workspace")
          : tr("Privát", "Private");

    return (
      <article
        key={n.id}
        className={`keep-card friendly ${accent ? "has-accent" : ""} ${
          linked ? "is-task-card" : ""
        }`}
        style={
          accent
            ? ({ "--note-accent": accent } as React.CSSProperties)
            : undefined
        }
      >
        {accent && <div className="keep-card-spine" aria-hidden="true" />}

        {linked && (
          <div className="keep-task-banner" onClick={(e) => e.stopPropagation()}>
            <div className="keep-task-banner-left">
              <span className="keep-task-type-pill">
                <CheckSquare size={10} /> {tr("FELADAT", "TASK")}
              </span>
              <button
                type="button"
                className="keep-task-project-pill"
                onClick={() => onOpenProjectPass(n.linked_project_id)}
                title={tr("Ugrás a projektre", "Open project")}
              >
                <span
                  className="keep-task-proj-dot"
                  style={{ background: linked.project?.color || "#2563EB" }}
                />
                <span>{linked.project?.name || (tr("Projekt", "Project"))}</span>
                <ArrowUpRight size={11} />
              </button>
            </div>

            <div className="keep-task-banner-right">
              {linked.task && linked.columns.length > 0 && (
                <select
                  className="keep-task-status-select"
                  value={linked.task.status}
                  onChange={(e) =>
                    void handleUpdateLinkedTaskStatus(
                      n.linked_project_id,
                      linked.task!.id,
                      e.target.value,
                      n.id
                    )
                  }
                  title={tr("Feladat státusza", "Task status")}
                >
                  {linked.columns.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.name}
                    </option>
                  ))}
                </select>
              )}
              {prio && (
                <span
                  className="keep-task-priority-pill"
                  style={{ borderColor: prio.hex, color: prio.hex }}
                >
                  {tr(prio.labelHu, prio.labelEn)}
                </span>
              )}
            </div>
          </div>
        )}

        <div
          className="keep-card-clickable"
          onClick={() => openEditModal(n)}
          title={tr("Kattints a szerkesztéshez", "Click to edit")}
        >
          <div className="keep-card-head">
            <strong>{n.title || (tr("Jegyzet", "Note"))}</strong>
            <button
              type="button"
              className={`icon-btn keep-pin-btn ${n.pinned ? "pinned" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                void togglePin(n);
              }}
              title={n.pinned ? tr("Kitűzés levétele", "Unpin") : tr("Kitűzés felülre", "Pin to top")}
            >
              <Pin size={14} />
            </button>
          </div>

          {n.body && (
            <div className="keep-card-body keep-card-body-md">
              <SharedMarkdownPreview content={n.body} />
            </div>
          )}

          {n.checklist.length > 0 && (
            <div className="keep-checklist" onClick={(e) => e.stopPropagation()}>
              <div className="keep-checklist-progress">
                <span>
                  {doneCount}/{n.checklist.length} {tr("kész", "done")}
                </span>
              </div>
              {n.checklist.map((item) => (
                <label
                  key={item.id}
                  className={`keep-check-item ${item.done ? "done" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => void toggleCheckItem(n, item.id)}
                  />
                  <span>{item.text}</span>
                </label>
              ))}
            </div>
          )}

          {(n.folder || childNotes.length > 0 || attCount > 0 || (n.share_scope && n.share_scope !== "private")) && (
            <div className="keep-card-meta-badges" onClick={(e) => e.stopPropagation()}>
              {n.folder && (
                <button
                  type="button"
                  className="keep-mini-pill folder"
                  onClick={() => setFolderFilter(n.folder || "all")}
                  title={tr("Mappa szűrése", "Filter folder")}
                >
                  <Folder size={10} /> {n.folder}
                </button>
              )}
              {childNotes.length > 0 && (
                <span className="keep-mini-pill">
                  <FileText size={10} /> {childNotes.length} {tr("aljegyzet", "sub-notes")}
                </span>
              )}
              {attCount > 0 && (
                <span className="keep-mini-pill">
                  <Paperclip size={10} /> {attCount}
                </span>
              )}
              {n.share_scope && n.share_scope !== "private" && (
                <span className="keep-mini-pill share">
                  {n.share_scope === "shared" ? <Globe size={10} /> : <Users size={10} />}
                  {shareLabel}
                </span>
              )}
            </div>
          )}

          {n.labels.length > 0 && (
            <div className="keep-labels" onClick={(e) => e.stopPropagation()}>
              {n.labels.map((l) => (
                <button
                  key={l}
                  type="button"
                  className={`keep-chip ${labelFilter === l ? "active" : ""}`}
                  onClick={() => setLabelFilter(labelFilter === l ? "all" : l)}
                  title={tr("Szűrés erre a címkére", "Filter by label")}
                >
                  #{l}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Retroactive inline task adder */}
        {isAddingInline && (
          <div
            className="keep-inline-add"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              autoFocus
              value={inlineTaskText}
              onChange={(e) => setInlineTaskText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void appendTaskToNote(n, inlineTaskText);
                } else if (e.key === "Escape") {
                  setInlineAddNoteId(null);
                  setInlineTaskText("");
                }
              }}
              placeholder={tr("Új feladat ehhez a jegyzethez...", "New task for this note...")}
            />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => void appendTaskToNote(n, inlineTaskText)}
            >
              <Plus size={12} />
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                setInlineAddNoteId(null);
                setInlineTaskText("");
              }}
            >
              <X size={12} />
            </button>
          </div>
        )}

        <div className="keep-card-actions" onClick={(e) => e.stopPropagation()}>
          <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className={`btn-xs ${isAddingInline ? "primary" : ""}`}
              onClick={() => {
                setInlineAddNoteId(isAddingInline ? null : n.id);
                setInlineTaskText("");
              }}
              title={tr("Feladat / pipa hozzáadása ehhez a jegyzethez", "Add task item")}
            >
              <ListPlus size={12} /> {tr("+ Feladat", "+ Task")}
            </button>
            {n.linked_project_id ? (
              <button
                type="button"
                className="btn-xs primary"
                onClick={() => onOpenProjectPass(n.linked_project_id)}
              >
                <FolderKanban size={12} /> ProjectPass ↗
              </button>
            ) : (
              <button
                type="button"
                className="btn-xs"
                onClick={() => openPromoteModal(n)}
                title={tr("Átadás projekt feladatba", "Send to ProjectPass")}
              >
                <FolderKanban size={12} /> {tr("Projektbe", "To Project")}
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <button
              type="button"
              className={`keep-color-trigger ${isColorTrayOpen ? "active" : ""}`}
              onClick={() =>
                setOpenColorCardId(isColorTrayOpen ? null : n.id)
              }
              title={tr("Szín és egyedi szín választása", "Choose color")}
            >
              <span
                className="keep-color-trigger-dot"
                style={{
                  background: accent || "transparent",
                }}
              />
              <Palette size={12} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => exportNoteAsMarkdown(n)}
              title={tr("Mentés Markdown (.md) fájlként", "Save as .md file")}
            >
              <Download size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void handlePopOutNote(n, false)}
              title={tr("Megnyitás külön ablakban", "Open in separate window")}
            >
              <ExternalLink size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void toggleArchive(n)}
              title={n.archived ? tr("Visszaállítás", "Unarchive") : tr("Archiválás", "Archive")}
            >
              <Archive size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void handleDelete(n.id)}
              title={tr("Törlés", "Delete")}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>

        {isColorTrayOpen && (
          <div className="keep-card-color-tray" onClick={(e) => e.stopPropagation()}>
            <NoteColorPicker
              value={n.color || "default"}
              compact
              isHu={isHu}
              onChange={(nextCol) => {
                void cycleColor(n, nextCol);
                setOpenColorCardId(null);
              }}
            />
          </div>
        )}
      </article>
    );
  };

  const composerAccent = resolveNoteAccent(composerColor);
  const editAccent = resolveNoteAccent(editColor);
  const editingLinked = useMemo(() => {
    if (!editingNote) return null;
    return getLinkedProjectInfo({
      ...editingNote,
      linked_project_id: editLinkedProjectId,
      linked_task_id: editLinkedTaskId,
    });
  }, [editLinkedProjectId, editLinkedTaskId, editingNote, getLinkedProjectInfo]);
  const editingPrio = editingLinked?.task
    ? PRIORITY_META[editingLinked.task.priority] || PRIORITY_META.medium
    : null;
  const editingSubNotes = useMemo(
    () => (editingNote ? childNotesMap.get(editingNote.id) || [] : []),
    [childNotesMap, editingNote]
  );
  const editingParentNote = useMemo(
    () =>
      editingNote?.parent_note_id
        ? notes.find((x) => x.id === editingNote.parent_note_id) || null
        : null,
    [editingNote?.parent_note_id, notes]
  );

  return (
    <div className={standaloneNoteId ? "keep-standalone-root" : "suite-page"}>
      {!standaloneNoteId && (
        <>
          <div className="suite-header">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div className="keep-brand-badge">
                <StickyNote size={20} color="#fff" />
              </div>
              <div>
                <h2 style={{ margin: 0 }}>NotesPass</h2>
                <div className="muted-sm">
                  {tr("Jegyzetek, címkestúdió és közvetlen ProjectPass feladat-kapcsolat", "Notes, tag studio & live ProjectPass task links")}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div className="superapp-search" style={{ minWidth: 220 }}>
                <Search size={14} />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={tr("Keresés a jegyzeteidben...", "Search notes...")}
                />
              </div>
              <button
                type="button"
                className={`btn-sm ${!showTrash && showArchived ? "primary" : ""}`}
                onClick={() => {
                  setShowTrash(false);
                  setShowArchived((v) => !v);
                }}
              >
                <Archive size={14} /> {showArchived && !showTrash ? tr("Archívum", "Archived") : tr("Aktívak", "Active")}
              </button>
              <button
                type="button"
                className={`btn-sm ${showTrash ? "primary" : ""}`}
                onClick={() => setShowTrash((v) => !v)}
                title={tr("Szinkronizált Kuka (törölt jegyzetek visszaállítása vagy végleges törlése)", "Synced Trash (restore or permanently delete notes)")}
              >
                <Trash2 size={14} /> {trf("Kuka ({0})", "Trash ({0})", [trashedNotes.length])}
              </button>
              <button type="button" className="icon-btn" onClick={loadAll}>
                <RefreshCw size={15} />
              </button>
            </div>
          </div>

          {/* Dedicated NotesPass Cloud Sync Setup & Status Bar */}
          {!authStatus?.authenticated ? (
            <div className="keep-sync-bar off">
              <div className="keep-sync-bar-info">
                <CloudOff size={15} style={{ flexShrink: 0, color: "var(--muted)" }} />
                <span>
                  {tr("Lépj be SkillPass.ID-val a jegyzeteid gépek és telefon közötti szinkronizálásához.", "Sign in with SkillPass.ID to sync notes across desktop and mobile.")}
                </span>
              </div>
              <div className="keep-sync-bar-actions">
                {onOpenAuth && (
                  <button type="button" className="btn-primary btn-xs" onClick={onOpenAuth}>
                    <LogIn size={12} /> {tr("Belépés SkillPass.ID-val", "Sign in")}
                  </button>
                )}
              </div>
            </div>
          ) : !notesCloudSyncEnabled ? (
            <div className="keep-sync-bar off">
              <div className="keep-sync-bar-info">
                <Cloud size={15} style={{ flexShrink: 0, color: "var(--brand)" }} />
                <span>
                  {tr("A NotesPass felhő szinkron jelenleg ki van kapcsolva — ezért nem látszanak még a gépeden lévő jegyzetek.", "NotesPass cloud sync is off — enable it to sync notes with your other devices.")}
                </span>
              </div>
              <div className="keep-sync-bar-actions">
                {onEnableNotesCloudSync && (
                  <button
                    type="button"
                    className="btn-primary btn-xs"
                    disabled={syncBusy}
                    onClick={() => void handleQuickEnableSync()}
                  >
                    {syncBusy ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <Cloud size={12} />
                    )}{" "}
                    {tr("Szinkron bekapcsolása és letöltés", "Enable & Sync")}
                  </button>
                )}
                {onOpenSyncSettings && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={onOpenSyncSettings}
                  >
                    <Settings size={12} /> {tr("Beállítások", "Settings")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="keep-sync-bar active">
              <div className="keep-sync-bar-info">
                <CheckCircle2 size={15} style={{ flexShrink: 0, color: "var(--sync-text, #10b981)" }} />
                <span>
                  <strong>{tr("NotesPass felhő szinkron aktív", "NotesPass Cloud Sync active")}</strong>
                  {(lastCloudSyncAt || profileConfig?.updated_at_ms) ? (
                    <span className="muted-sm" style={{ marginLeft: 6 }}>
                      · {new Date(lastCloudSyncAt || profileConfig!.updated_at_ms).toLocaleTimeString(bcp47, { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="keep-sync-bar-actions">
                {onSyncNotesNow && (
                  <button
                    type="button"
                    className="btn-xs primary"
                    disabled={syncBusy}
                    onClick={() => void handleManualNotesSync()}
                  >
                    {syncBusy ? (
                      <Loader2 size={12} className="spin" />
                    ) : (
                      <RefreshCw size={12} />
                    )}{" "}
                    {tr("Szinkronizálás most", "Sync now")}
                  </button>
                )}
                {onOpenSyncSettings && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={onOpenSyncSettings}
                    title={tr("Szinkron beállítások", "Sync settings")}
                  >
                    <Settings size={12} />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="keep-filter-strip">
            <div className="seg-group" role="tablist" aria-label={tr("Típus szűrő", "Type filter")}>
              <button
                type="button"
                className={`seg-btn ${typeFilter === "all" ? "active" : ""}`}
                onClick={() => setTypeFilter("all")}
              >
                {tr("Összes", "All")}
              </button>
              <button
                type="button"
                className={`seg-btn ${typeFilter === "notes" ? "active" : ""}`}
                onClick={() => setTypeFilter("notes")}
              >
                {tr("Jegyzetek", "Notes")}
              </button>
              <button
                type="button"
                className={`seg-btn ${typeFilter === "tasks" ? "active" : ""}`}
                onClick={() => setTypeFilter("tasks")}
              >
                {trf("Feladatok ({0})", "Tasks ({0})", [taskNotesCount])}
              </button>
            </div>

            {allLabels.length > 0 && (
              <div className="keep-filter-tags">
                <button
                  type="button"
                  className={`keep-chip ${labelFilter === "all" ? "active" : ""}`}
                  onClick={() => setLabelFilter("all")}
                >
                  {tr("Minden címke", "All labels")}
                </button>
                {allLabels.map((l) => (
                  <button
                    key={l}
                    type="button"
                    className={`keep-chip ${labelFilter === l ? "active" : ""}`}
                    onClick={() => setLabelFilter(labelFilter === l ? "all" : l)}
                  >
                    #{l}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Folderable Notes Strip */}
          <div className="keep-folder-strip">
            <span className="keep-folder-strip-label">
              <Folder size={13} /> {tr("Mappák:", "Folders:")}
            </span>
            <button
              type="button"
              className={`keep-folder-pill ${folderFilter === "all" ? "active" : ""}`}
              onClick={() => setFolderFilter("all")}
            >
              {tr("Összes", "All")}
            </button>
            <button
              type="button"
              className={`keep-folder-pill ${folderFilter === "none" ? "active" : ""}`}
              onClick={() => setFolderFilter("none")}
            >
              {tr("Mappa nélkül", "Unfiled")}
            </button>
            {allFolders.map((f) => (
              <button
                key={f}
                type="button"
                className={`keep-folder-pill ${folderFilter === f ? "active" : ""}`}
                onClick={() => setFolderFilter(folderFilter === f ? "all" : f)}
              >
                <Folder size={12} /> {f}
              </button>
            ))}
            {creatingFolder ? (
              <form
                style={{ display: "inline-flex", gap: 4, alignItems: "center" }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = newFolderName.trim();
                  if (!clean) return;
                  setCustomFolders((prev) => Array.from(new Set([...prev, clean])));
                  setFolderFilter(clean);
                  setNewFolderName("");
                  setCreatingFolder(false);
                }}
              >
                <input
                  className="filter-input"
                  style={{ width: 130, padding: "2px 8px", fontSize: 12 }}
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder={tr("Mappa neve...", "Folder name...")}
                />
                <button type="submit" className="btn-xs primary">
                  <Check size={11} />
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    setCreatingFolder(false);
                    setNewFolderName("");
                  }}
                >
                  <X size={11} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="keep-folder-add-btn"
                onClick={() => setCreatingFolder(true)}
              >
                <FolderPlus size={12} /> {tr("Új mappa", "New folder")}
              </button>
            )}
          </div>

          {/* Centered Quick Bar -> Expanded Composer */}
          {!composerExpanded ? (
            <div className="keep-composer-pill">
              <button
                type="button"
                className="keep-composer-pill-main"
                onClick={() => {
                  setComposerExpanded(true);
                  setShowComposerChecklist(false);
                }}
              >
                {tr("Jegyzet írása...", "Take a note...")}
              </button>
              <button
                type="button"
                className="icon-btn"
                title={tr("Új feladatlista", "New list")}
                onClick={() => {
                  setComposerExpanded(true);
                  setShowComposerChecklist(true);
                }}
              >
                <CheckSquare size={18} />
              </button>
            </div>
          ) : (
            <form
              ref={composerRef}
              className={`keep-composer keep-composer-centered ${
                composerAccent ? "has-accent" : ""
              }`}
              style={
                composerAccent
                  ? ({ "--note-accent": composerAccent } as React.CSSProperties)
                  : undefined
              }
              onSubmit={handleCreate}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  void closeComposer();
                }
              }}
            >
              {composerAccent && (
                <div className="keep-accent-topbar composer" aria-hidden="true" />
              )}
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              value={composerTitle}
              onChange={(e) => setComposerTitle(e.target.value)}
              placeholder={tr("Cím...", "Title...")}
              style={{ flex: 1, fontWeight: 700, fontSize: 15, border: "none", background: "transparent" }}
            />
            <button
              type="button"
              className={`icon-btn ${composerPinned ? "pinned" : ""}`}
              onClick={() => setComposerPinned((p) => !p)}
              title={tr("Kitűzés", "Pin")}
            >
              <Pin size={16} />
            </button>
          </div>

          <textarea
            rows={2}
            value={composerBody}
            onChange={(e) => setComposerBody(e.target.value)}
            placeholder={tr("Írj egy jegyzetet, ötletet vagy emlékeztetőt...", "Write a note...")}
            style={{ border: "none", background: "transparent", resize: "vertical" }}
          />

          {showComposerChecklist && (
            <div className="keep-checklist" style={{ padding: "4px 2px" }}>
              {composerChecklist.map((item) => (
                <div key={item.id} className="keep-check-item">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() =>
                      setComposerChecklist((prev) =>
                        prev.map((x) => (x.id === item.id ? { ...x, done: !x.done } : x))
                      )
                    }
                  />
                  <span style={{ flex: 1 }}>{item.text}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() =>
                      setComposerChecklist((prev) => prev.filter((x) => x.id !== item.id))
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                <input
                  value={newCheckLine}
                  onChange={(e) => setNewCheckLine(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addComposerCheck();
                    }
                  }}
                  placeholder={tr("+ Új teendő elem... (Enter)", "+ New checklist item... (Enter)")}
                  style={{ flex: 1 }}
                />
                <button type="button" className="btn-sm" onClick={addComposerCheck}>
                  <Plus size={13} />
                </button>
              </div>
            </div>
          )}

          <div className="keep-composer-meta-col">
            <LabelChipsEditor
              labels={composerLabels}
              suggestions={allLabels}
              onChange={setComposerLabels}
              isHu={isHu}
              compact
            />
          </div>

          <div className="keep-composer-footer">
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <NoteColorPicker
                value={composerColor}
                onChange={setComposerColor}
                compact
                isHu={isHu}
              />
              <button
                type="button"
                className={`btn-xs ${showComposerChecklist ? "primary" : ""}`}
                onClick={() => setShowComposerChecklist((v) => !v)}
              >
                <CheckSquare size={12} /> {tr("Lista / Feladatok", "Checklist")}
              </button>
            </div>

            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {composerSaveState === "saving" && (
                <span className="keep-autosave-pill">
                  <Loader2 size={11} className="spin" /> {tr("Mentés...", "Saving...")}
                </span>
              )}
              {composerSaveState === "saved" && (
                <span className="keep-autosave-pill saved">
                  <CheckCircle2 size={11} /> {tr("Mentve", "Saved")}
                </span>
              )}
              <button
                type="button"
                className="btn-sm"
                onClick={() => void closeComposer()}
              >
                {tr("Bezárás", "Close")}
              </button>
              <button type="submit" className="btn-primary">
                <Check size={14} /> {tr("Kész", "Done")}
              </button>
            </div>
          </div>
        </form>
      )}

      {showTrash ? (
        <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid var(--border)",
              background: "var(--surface)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <Trash2 size={15} style={{ flexShrink: 0, color: "var(--danger, #DC2626)" }} />
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                {tr(
                  "A törölt jegyzetek itt maradnak és minden szinkronizált eszközön a Kukába kerülnek — nem jönnek vissza a felhőből.",
                  "Deleted notes stay here and propagate to Trash across synced devices — they will not reappear from the cloud."
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn-xs"
                onClick={() => setShowTrash(false)}
              >
                {tr("Vissza a jegyzetekhez", "Back to notes")}
              </button>
              {trashedNotes.length > 0 && (
                <button
                  type="button"
                  className="btn-xs danger"
                  onClick={() => void handleEmptyNotesTrash()}
                >
                  <Trash2 size={12} /> {tr("Kuka ürítése", "Empty Trash")}
                </button>
              )}
            </div>
          </div>

          {trashedNotes.length === 0 ? (
            <div className="superapp-empty">
              {tr("A NotesPass Kuka üres.", "NotesPass Trash is empty.")}
            </div>
          ) : (
            <div className="keep-masonry">
              {trashedNotes.map((item) => {
                let parsedTitle = item.title || tr("Törölt jegyzet", "Deleted note");
                let parsedBody = "";
                try {
                  const snap = item.payload_json ? JSON.parse(item.payload_json) : null;
                  if (snap && typeof snap === "object") {
                    if (typeof snap.title === "string" && snap.title.trim()) {
                      parsedTitle = snap.title.trim();
                    }
                    if (typeof snap.body === "string") {
                      parsedBody = snap.body.trim();
                    }
                  }
                } catch {
                  // ignore malformed snapshot
                }
                return (
                  <article key={`${item.entity_type}:${item.entity_id}`} className="keep-card friendly" style={{ opacity: 0.88 }}>
                    <div className="keep-card-body">
                      <div className="keep-card-title">{parsedTitle}</div>
                      {parsedBody && (
                        <div className="keep-card-text" style={{ WebkitLineClamp: 4 }}>
                          {parsedBody}
                        </div>
                      )}
                      <div className="muted-sm" style={{ marginTop: 6, fontSize: 11 }}>
                        {new Date(item.deleted_at_ms).toLocaleString(bcp47)}
                      </div>
                    </div>
                    <div className="keep-card-footer" style={{ justifyContent: "space-between", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => void handleRestoreTrashed(item.entity_id)}
                      >
                        <RotateCcw size={12} /> {tr("Visszaállítás", "Restore")}
                      </button>
                      <button
                        type="button"
                        className="btn-xs danger"
                        onClick={() => void handlePurgeTrashed(item.entity_id)}
                      >
                        <Trash2 size={12} /> {tr("Végleges törlés", "Delete forever")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : loading && notes.length === 0 ? (
        <ModuleSkeleton variant="masonry" />
      ) : filtered.length === 0 ? (
        <div className="superapp-empty">
          {tr("Itt jelennek meg a NotesPass jegyzeteid. Kattints felülre az íráshoz!", "No notes yet.")}
        </div>
      ) : (
        <>
          {pinnedNotes.length > 0 && (
            <section>
              <div className="keep-section-label">{tr("KITŰZÖTT", "PINNED")}</div>
              <div className="keep-masonry">{pinnedNotes.map(renderCard)}</div>
            </section>
          )}
          {otherNotes.length > 0 && (
            <section>
              {pinnedNotes.length > 0 && (
                <div className="keep-section-label">{tr("EGYÉB JEGYZETEK", "OTHER NOTES")}</div>
              )}
              <div className="keep-masonry">{otherNotes.map(renderCard)}</div>
            </section>
          )}
        </>
      )}
        </>
      )}

      {standaloneNoteId && !editingNote && (
        <div className="keep-standalone-empty">
          {loading ? (
            <span className="muted-sm">
              <Loader2 size={14} className="spin" style={{ verticalAlign: "middle" }} />{" "}
              {tr("Jegyzet betöltése...", "Loading note...")}
            </span>
          ) : (
            <>
              <div className="muted-sm">
                {tr("Ez a jegyzet nem található vagy már törölve lett.", "This note was not found or has been deleted.")}
              </div>
              <button type="button" className="btn-sm" onClick={() => window.close()}>
                <X size={13} /> {tr("Ablak bezárása", "Close window")}
              </button>
            </>
          )}
        </div>
      )}

      {/* Keep Click-to-Edit Modal (backdrop-locked) OR Standalone Pop-Out Window */}
      {editingNote &&
        (() => {
          const isStandalone = Boolean(standaloneNoteId);
          const editorInner = (
            <>
            {editAccent && (
              <div
                className={`keep-accent-topbar ${isStandalone ? "standalone" : "modal"}`}
                aria-hidden="true"
              />
            )}
            <div className="keep-modal-topbar">
              <div className="keep-mode-switch" role="tablist" aria-label={tr("Nézet", "View")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editViewMode === "edit"}
                  className={`keep-mode-btn ${editViewMode === "edit" ? "active" : ""}`}
                  onClick={() => {
                    setEditViewMode("edit");
                    window.setTimeout(() => textareaRef.current?.focus(), 20);
                  }}
                >
                  <Edit3 size={13} /> {tr("Szerkesztés", "Edit")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editViewMode === "preview"}
                  className={`keep-mode-btn ${editViewMode === "preview" ? "active" : ""}`}
                  onClick={() => setEditViewMode("preview")}
                >
                  <Eye size={13} /> {tr("Megtekintés", "Preview")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editViewMode === "split"}
                  className={`keep-mode-btn ${editViewMode === "split" ? "active" : ""}`}
                  onClick={() => setEditViewMode("split")}
                >
                  <Columns2 size={13} /> {tr("Osztott", "Split")}
                </button>
              </div>

              <div className="keep-modal-top-actions">
                <span
                  className={`keep-autosave-pill ${autosaveStatus}`}
                  title={
                    lastSavedAt
                      ? new Date(lastSavedAt).toLocaleTimeString(bcp47)
                      : undefined
                  }
                >
                  {autosaveStatus === "saving" ? (
                    <>
                      <Loader2 size={12} className="spin" /> {tr("Mentés...", "Saving...")}
                    </>
                  ) : autosaveStatus === "error" ? (
                    <button
                      type="button"
                      className="keep-autosave-retry"
                      onClick={() => void flushEditAutosave(false)}
                    >
                      <AlertCircle size={12} /> {tr("Mentési hiba · Újra", "Save error · Retry")}
                    </button>
                  ) : (
                    <>
                      <CheckCircle2 size={12} />{" "}
                      {autosaveStatus === "saved"
                        ? tr("Automatikusan mentve", "Saved automatically")
                        : tr("Automatikus mentés aktív", "Autosave on")}
                    </>
                  )}
                </span>

                {editingNote && (
                  <SaveActionButton
                    fileName={buildNoteMarkdownPayload(editingNote).fileName}
                    label={tr("Mentés .md", "Save .md")}
                    size="xs"
                    defaultSubdir="SkillPass-Notes"
                    onSaveToDir={async (destDir, chosenName, overwrite) => {
                      const { markdown } = buildNoteMarkdownPayload(editingNote);
                      return saveContentToDisk({
                        destDir,
                        filename: chosenName,
                        contentText: markdown,
                        overwrite,
                        defaultSubdir: "SkillPass-Notes",
                        fallbackBlobMime: "text/markdown;charset=utf-8",
                      });
                    }}
                    onShowToast={onShowToast}
                    fallbackBrowserDownload={() => exportNoteAsMarkdown(editingNote)}
                  />
                )}
                {!isStandalone && editingNote && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void handlePopOutNote(editingNote, true)}
                    title={
                      tr("Külön ablakba szervezés", "Pop out to separate window")
                    }
                  >
                    <ExternalLink size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-btn ${editPinned ? "pinned" : ""}`}
                  onClick={() => setEditPinned((p) => !p)}
                  title={tr("Kitűzés", "Pin")}
                >
                  <Pin size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void closeEditModal(isStandalone)}
                  title={
                    isStandalone
                      ? tr("Ablak bezárása (automatikusan ment)", "Close window (autosaves)")
                      : tr("Bezárás (automatikusan ment)", "Close (autosaves)")
                  }
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {editingParentNote && (
              <div className="keep-modal-parent-bar">
                <button
                  type="button"
                  className="btn-xs"
                  onClick={async () => {
                    await flushEditAutosave(true);
                    openEditModal(editingParentNote);
                  }}
                >
                  ← {tr("Szülő jegyzet:", "Parent note:")} <strong>{editingParentNote.title || (tr("Jegyzet", "Note"))}</strong>
                </button>
              </div>
            )}

            <div className="keep-modal-visibility-row">
              <span className="keep-mini-pill">
                {editShareScope === "shared" ? (
                  <Globe size={11} />
                ) : editShareScope === "workspace" ? (
                  <Users size={11} />
                ) : (
                  <Lock size={11} />
                )}
                {editShareScope === "shared"
                  ? tr("Megosztott", "Shared")
                  : editShareScope === "workspace"
                    ? tr("Munkatér látja", "Workspace visible")
                    : tr("Privát (csak én)", "Private (only me)")}
              </span>
              <span className="keep-mini-pill">
                <Cloud size={11} />
                {editSyncScope === "local_only"
                  ? tr("Csak helyi gép", "Local only")
                  : editSyncScope === "p2p"
                    ? tr("P2P saját gépek", "P2P own devices")
                    : editSyncScope === "cloud"
                      ? tr("Felhő + gépek", "Cloud + devices")
                      : tr("Alapértelmezett szinkron", "Default sync")}
              </span>
              {editFolder.trim() && (
                <span className="keep-mini-pill folder">
                  <Folder size={11} /> {editFolder}
                </span>
              )}
            </div>

            {editingLinked && editingNote && (
              <div className="keep-modal-task-strip">
                <div className="keep-task-banner-left">
                  <span className="keep-task-type-pill">
                    <FolderKanban size={10} /> {tr("PROJEKT", "PROJECT")}
                  </span>
                  <span className="keep-task-project-pill static">
                    <span
                      className="keep-task-proj-dot"
                      style={{ background: editingLinked.project?.color || "#2563EB" }}
                    />
                    <strong>
                      {editingLinked.project?.name || (tr("Projekt", "Project"))}
                    </strong>
                  </span>
                  {editingLinked.task && editingLinked.columns.length > 0 && (
                    <select
                      className="keep-task-status-select"
                      value={editingLinked.task.status}
                      onChange={(e) =>
                        void handleUpdateLinkedTaskStatus(
                          editLinkedProjectId,
                          editingLinked.task!.id,
                          e.target.value,
                          editingNote.id
                        )
                      }
                    >
                      {editingLinked.columns.map((col) => (
                        <option key={col.id} value={col.id}>
                          {col.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {editingPrio && (
                    <span
                      className="keep-task-priority-pill"
                      style={{ borderColor: editingPrio.hex, color: editingPrio.hex }}
                    >
                      {tr(editingPrio.labelHu, editingPrio.labelEn)}
                    </span>
                  )}
                </div>
                {!isStandalone && (
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      await flushEditAutosave(true);
                      setEditingNote(null);
                      onOpenProjectPass(editLinkedProjectId);
                    }}
                  >
                    <FolderKanban size={12} /> {tr("Megnyitás projektben ↗", "Open in Project ↗")}
                  </button>
                )}
              </div>
            )}

            {editViewMode === "preview" ? (
              editTitle.trim() ? (
                <h2 className="keep-modal-title-preview">{editTitle}</h2>
              ) : null
            ) : (
              <input
                className="keep-modal-title-input"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder={tr("Jegyzet címe...", "Note title...")}
              />
            )}

            {editViewMode !== "preview" && (
              <div className="keep-md-toolbar">
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Főcím (#)", "Heading 1 (#)")}
                  onClick={() => applyMarkdown("# ", "", tr("Főcím", "Heading"))}
                >
                  <Heading1 size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Alcím (##)", "Heading 2 (##)")}
                  onClick={() => applyMarkdown("## ", "", tr("Alcím", "Subheading"))}
                >
                  <Heading2 size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Félkövér (**szöveg**)", "Bold (**text**)")}
                  onClick={() => applyMarkdown("**", "**", tr("kiemelt", "bold"))}
                >
                  <Bold size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Dőlt (*szöveg*)", "Italic (*text*)")}
                  onClick={() => applyMarkdown("*", "*", tr("dőlt", "italic"))}
                >
                  <Italic size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Lista (- )", "List (- )")}
                  onClick={() => applyMarkdown("- ", "", tr("Elem", "Item"))}
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Jelölőlista (- [ ] )", "Checklist (- [ ] )")}
                  onClick={() => applyMarkdown("- [ ] ", "", tr("Teendő", "Task"))}
                >
                  <CheckSquare size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Idézet (> )", "Quote (> )")}
                  onClick={() => applyMarkdown("> ", "", tr("Idézet", "Quote"))}
                >
                  <Quote size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Kód (`kód`)", "Code (`code`)")}
                  onClick={() => applyMarkdown("`", "`", "code")}
                >
                  <Code size={13} />
                </button>
                <button
                  type="button"
                  className="keep-md-btn"
                  title={tr("Link ([szöveg](url))", "Link ([text](url))")}
                  onClick={() => applyMarkdown("[", "](https://)", tr("link", "link"))}
                >
                  <Link2 size={13} />
                </button>
              </div>
            )}

            <div className="keep-modal-canvas">
              {editViewMode === "edit" && (
                <textarea
                  ref={textareaRef}
                  className="keep-modal-editor-textarea"
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Tab") {
                      e.preventDefault();
                      applyMarkdown("  ", "", "");
                    }
                  }}
                  placeholder={
                    tr("Írj szabadon Markdown-ban (# Címsor, **félkövér**, - lista, - [ ] pipa, `kód`)... A mentés automatikus.", "Write freely in Markdown... Autosaves automatically.")
                  }
                />
              )}

              {editViewMode === "preview" && (
                <div
                  className="keep-modal-md-preview"
                  onDoubleClick={() => {
                    setEditViewMode("edit");
                    window.setTimeout(() => textareaRef.current?.focus(), 20);
                  }}
                  title={tr("Dupla kattintás a szerkesztéshez", "Double click to edit")}
                >
                  <SharedMarkdownPreview
                    content={
                      editBody.trim()
                        ? editBody
                        : tr("*Még nincs leírt szöveg — válts Szerkesztés nézetre vagy kattints duplán az íráshoz.*", "*Empty note — switch to Edit or double-click to write.*")
                    }
                  />
                </div>
              )}

              {editViewMode === "split" && (
                <div className="keep-modal-split-grid">
                  <textarea
                    ref={textareaRef}
                    className="keep-modal-editor-textarea"
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Tab") {
                        e.preventDefault();
                        applyMarkdown("  ", "", "");
                      }
                    }}
                    placeholder={
                      tr("Markdown forrás (# Címsor, **kiemelt**, - lista)...", "Markdown source...")
                    }
                  />
                  <div className="keep-modal-md-preview keep-modal-split-preview">
                    <SharedMarkdownPreview
                      content={
                        editBody.trim()
                          ? editBody
                          : tr("*Élő Markdown előnézet...*", "*Live Markdown preview...*")
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="keep-modal-divider" />

            <div className="keep-edit-tasks-box subtle">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 12, color: "var(--muted)" }}>
                  <ListPlus size={12} style={{ verticalAlign: "middle" }} />{" "}
                  {tr("Jegyzethez tartozó teendők (Todo)", "Checklist / Todos")}
                </strong>
                <span className="muted-sm">
                  {editChecklist.filter((c) => c.done).length}/{editChecklist.length}{" "}
                  {tr("kész", "done")}
                </span>
              </div>
              {editChecklist.length > 0 && (
                <div className="keep-todo-progress-track">
                  <div
                    className="keep-todo-progress-fill"
                    style={{
                      width: `${Math.round(
                        (editChecklist.filter((c) => c.done).length / editChecklist.length) * 100
                      )}%`,
                    }}
                  />
                </div>
              )}
              {editChecklist.map((item) => (
                <div key={item.id} className="keep-check-item">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() =>
                      setEditChecklist((prev) =>
                        prev.map((x) => (x.id === item.id ? { ...x, done: !x.done } : x))
                      )
                    }
                  />
                  <input
                    className="keep-modal-inline-input"
                    value={item.text}
                    onChange={(e) =>
                      setEditChecklist((prev) =>
                        prev.map((x) =>
                          x.id === item.id ? { ...x, text: e.target.value } : x
                        )
                      )
                    }
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() =>
                      setEditChecklist((prev) => prev.filter((x) => x.id !== item.id))
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              <div style={{ display: "flex", gap: 6, marginTop: 2 }}>
                <input
                  className="keep-modal-inline-input"
                  value={editNewCheck}
                  onChange={(e) => setEditNewCheck(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && editNewCheck.trim()) {
                      e.preventDefault();
                      setEditChecklist((prev) => [
                        ...prev,
                        { id: `nc_${Date.now()}`, text: editNewCheck.trim(), done: false },
                      ]);
                      setEditNewCheck("");
                    }
                  }}
                  placeholder={tr("+ Új teendő hozzáadása... (Enter)", "+ Add task...")}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    if (!editNewCheck.trim()) return;
                    setEditChecklist((prev) => [
                      ...prev,
                      { id: `nc_${Date.now()}`, text: editNewCheck.trim(), done: false },
                    ]);
                    setEditNewCheck("");
                  }}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>

            {/* Sub-notes Section */}
            <div className="keep-edit-tasks-box subtle">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 12, color: "var(--muted)" }}>
                  <FileText size={12} style={{ verticalAlign: "middle" }} />{" "}
                  {tr("Aljegyzetek (Sub-notes)", "Sub-notes")}
                </strong>
                <span className="muted-sm">{editingSubNotes.length} {tr("db", "items")}</span>
              </div>
              {editingSubNotes.length > 0 && (
                <div className="keep-subnotes-list">
                  {editingSubNotes.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      className="keep-subnote-row"
                      onClick={async () => {
                        await flushEditAutosave(true);
                        openEditModal(sub);
                      }}
                    >
                      <FileText size={12} />
                      <span className="truncate" style={{ flex: 1, textAlign: "left" }}>
                        {sub.title || (tr("Névtelen aljegyzet", "Untitled sub-note"))}
                      </span>
                      <ArrowUpRight size={12} />
                    </button>
                  ))}
                </div>
              )}
              <div style={{ display: "flex", gap: 6, marginTop: 2 }}>
                <input
                  className="keep-modal-inline-input"
                  value={newSubNoteTitle}
                  onChange={(e) => setNewSubNoteTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" && newSubNoteTitle.trim() && editingNote) {
                      e.preventDefault();
                      void handleCreateSubNote(editingNote, newSubNoteTitle);
                    }
                  }}
                  placeholder={tr("+ Új aljegyzet hozzáadása... (Enter)", "+ Add sub-note...")}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!newSubNoteTitle.trim()}
                  onClick={() => editingNote && void handleCreateSubNote(editingNote, newSubNoteTitle)}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>

            {/* Collapsible Advanced settings Drawer */}
            <div className="keep-modal-meta-panel">
              <div className="keep-advanced-header">
                <button
                  type="button"
                  className={`btn-sm ${advancedOpen ? "primary" : ""}`}
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <SlidersHorizontal size={13} />
                  <span>{tr("Bővebb beállítások", "Advanced settings")}</span>
                  {advancedOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>

                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {!isStandalone && backdropNudge && (
                    <span className="keep-nudge-hint">
                      {tr("Véletlen bezárás védve · Használd a Kész / X gombot", "Click-out protected · Use Done / X")}
                    </span>
                  )}
                  {!isStandalone && !editLinkedProjectId && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={async () => {
                        const target = editingNote;
                        const saved = await flushEditAutosave(true);
                        setEditingNote(null);
                        openPromoteModal(saved || target);
                      }}
                    >
                      <FolderKanban size={13} /> {tr("Projektbe", "To Project")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn-primary btn-sm keep-modal-close-done ${
                      backdropNudge ? "pulse" : ""
                    }`}
                    onClick={() => void closeEditModal(isStandalone)}
                  >
                    <Check size={13} />{" "}
                    {isStandalone
                      ? tr("Ablak bezárása", "Close window")
                      : tr("Kész", "Done")}
                  </button>
                </div>
              </div>

              {advancedOpen && (
                <div className="keep-advanced-drawer">
                  <div className="keep-adv-grid">
                    <div className="keep-adv-block">
                      <label className="keep-adv-label">
                        <Palette size={12} /> {tr("Szín és egyedi szín", "Color")}
                      </label>
                      <NoteColorPicker
                        value={editColor}
                        onChange={setEditColor}
                        isHu={isHu}
                      />
                    </div>

                    <div className="keep-adv-block">
                      <label className="keep-adv-label">
                        <Tag size={12} /> {tr("Címkék", "Labels")}
                      </label>
                      <LabelChipsEditor
                        labels={editLabels}
                        suggestions={allLabels}
                        onChange={setEditLabels}
                        isHu={isHu}
                      />
                    </div>

                    <div className="keep-adv-row">
                      <label className="keep-adv-field">
                        <span>
                          <Folder size={12} /> {tr("Mappa", "Folder")}
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <input
                            list="notes-folders-datalist"
                            className="filter-input"
                            style={{ flex: 1 }}
                            value={editFolder}
                            onChange={(e) => setEditFolder(e.target.value)}
                            placeholder={tr("Pl. Munka, Ötletek, Telefon...", "Folder name...")}
                          />
                          <datalist id="notes-folders-datalist">
                            {allFolders.map((f) => (
                              <option key={f} value={f} />
                            ))}
                          </datalist>
                        </div>
                      </label>

                      <label className="keep-adv-field">
                        <span>
                          <FolderKanban size={12} /> {tr("Projekt kapcsolat / váltás", "Project link")}
                        </span>
                        <select
                          className="lang-select"
                          value={editLinkedProjectId}
                          onChange={(e) => {
                            const nextPid = e.target.value;
                            setEditLinkedProjectId(nextPid);
                            if (!nextPid) setEditLinkedTaskId("");
                          }}
                        >
                          <option value="">{tr("— Nincs projekthez kötve —", "— Unlinked —")}</option>
                          {projects.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="keep-adv-row">
                      <label className="keep-adv-field">
                        <span>
                          <Cloud size={12} /> {tr("Szinkron hatókör (Sync)", "Sync Scope")}
                        </span>
                        <select
                          className="lang-select"
                          value={editSyncScope}
                          onChange={(e) => setEditSyncScope(e.target.value)}
                        >
                          <option value="default">{tr("Alapértelmezett (profil szerint)", "Default (profile rule)")}</option>
                          <option value="local_only">{tr("Csak ezen a gépen (Privacy)", "Local only (Private)")}</option>
                          <option value="p2p">{tr("P2P hálózaton (saját gépek)", "P2P own devices")}</option>
                          <option value="cloud">{tr("SkillPass Felhő + minden gép", "Cloud + all devices")}</option>
                        </select>
                      </label>

                      <label className="keep-adv-field">
                        <span>
                          <Shield size={12} /> {tr("Megosztás / Láthatóság", "Sharing & Visibility")}
                        </span>
                        <select
                          className="lang-select"
                          value={editShareScope}
                          onChange={(e) => setEditShareScope(e.target.value)}
                        >
                          <option value="private">{tr("Privát (csak én látom)", "Private (only me)")}</option>
                          <option value="workspace">{tr("Aktív munkatér tagjai", "Workspace members")}</option>
                          <option value="shared">{tr("Megosztott (kollégák / link)", "Shared (team / link)")}</option>
                        </select>
                      </label>
                    </div>

                    <div className="keep-adv-block">
                      <label className="keep-adv-label">
                        <Paperclip size={12} />{" "}
                        {tr("Csatolmányok (képek, videók, fájlok, mappák, ScreenPass)", "Attachments (images, videos, files, folders, ScreenPass)")}
                      </label>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <select
                          className="lang-select"
                          value={newAttKind}
                          onChange={(e) => setNewAttKind(e.target.value)}
                        >
                          <option value="file">{tr("Fájl", "File")}</option>
                          <option value="image">{tr("Kép", "Image")}</option>
                          <option value="video">{tr("Videó", "Video")}</option>
                          <option value="folder">{tr("Mappa", "Folder")}</option>
                          <option value="screenpass">ScreenPass</option>
                        </select>
                        <input
                          className="filter-input"
                          style={{ width: 140 }}
                          value={newAttName}
                          onChange={(e) => setNewAttName(e.target.value)}
                          placeholder={tr("Megnevezés", "Name")}
                        />
                        <input
                          className="filter-input"
                          style={{ flex: 1, minWidth: 160 }}
                          value={newAttUri}
                          onChange={(e) => setNewAttUri(e.target.value)}
                          placeholder={tr("local:///... vagy https://...", "local:///... or https://...")}
                        />
                        <button
                          type="button"
                          className="btn-xs primary"
                          disabled={!newAttUri.trim()}
                          onClick={() => {
                            const uri = newAttUri.trim();
                            if (!uri) return;
                            const name =
                              newAttName.trim() || uri.replace(/\/+$/, "").split("/").pop() || uri;
                            setEditAttachments((prev) => [
                              ...prev,
                              { id: `att_${Date.now()}`, name, uri, kind: newAttKind },
                            ]);
                            setNewAttName("");
                            setNewAttUri("");
                          }}
                        >
                          <Plus size={12} /> {tr("Csatolás", "Attach")}
                        </button>
                      </div>
                      {editAttachments.length > 0 && (
                        <div className="keep-att-list">
                          {editAttachments.map((att) => (
                            <div key={att.id} className="keep-att-pill">
                              {att.kind === "image" || att.kind === "screenpass" ? (
                                <Image size={12} />
                              ) : att.kind === "video" ? (
                                <Video size={12} />
                              ) : att.kind === "folder" ? (
                                <Folder size={12} />
                              ) : (
                                <Paperclip size={12} />
                              )}
                              <span title={att.uri}>{att.name}</span>
                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() =>
                                  setEditAttachments((prev) =>
                                    prev.filter((x) => x.id !== att.id)
                                  )
                                }
                              >
                                <X size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
            </>
          );

          if (isStandalone) {
            return (
              <div
                className={`keep-standalone-shell ${editAccent ? "has-accent" : ""}`}
                style={
                  editAccent
                    ? ({ "--note-accent": editAccent } as React.CSSProperties)
                    : undefined
                }
              >
                {editorInner}
              </div>
            );
          }

          return (
            <div className="modal-backdrop" onClick={triggerBackdropNudge}>
              <div
                className={`modal-box keep-modal ${
                  editViewMode === "split" ? "keep-modal-split" : ""
                } ${backdropNudge ? "keep-modal-nudge" : ""} ${
                  editAccent ? "has-accent" : ""
                }`}
                style={
                  editAccent
                    ? ({ "--note-accent": editAccent } as React.CSSProperties)
                    : undefined
                }
                onClick={(e) => e.stopPropagation()}
              >
                {editorInner}
              </div>
            </div>
          );
        })()}

      {/* Redesigned Promote Note -> ProjectPass Task Modal */}
      {promoteNote && (
        <div className="modal-backdrop">
          <div
            className="modal-box keep-promote-modal"
            style={{ maxWidth: 560 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div className="keep-promote-badge">
                  <FolderKanban size={16} color="#fff" />
                </div>
                <div>
                  <h3 style={{ margin: 0 }}>{tr("Átadás ProjectPass feladatba", "Promote to ProjectPass Task")}</h3>
                  <div className="muted-sm">
                    {promoteNote.title || (tr("Névtelen jegyzet", "Untitled note"))} ·{" "}
                    {promoteNote.checklist.length} {tr("teendő", "todos")}
                  </div>
                </div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setPromoteNote(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handlePromoteSubmit} className="task-modal-form">
              <div className="task-modal-field">
                <span>{tr("Cél projekt kiválasztása", "Select Target Project")}</span>
                {projects.length === 0 ? (
                  <div className="muted-sm">
                    {tr("Még nincs projekt a ProjectPass-ban.", "No projects yet.")}
                  </div>
                ) : (
                  <div className="keep-promote-project-grid">
                    {projects.map((p) => {
                      const active = p.id === promoteProjectId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className={`keep-promote-project-card ${active ? "active" : ""}`}
                          style={{ "--prj-color": p.color || "#2563EB" } as React.CSSProperties}
                          onClick={() => {
                            setPromoteProjectId(p.id);
                            const b = p.boards?.[0];
                            setPromoteBoardId(b?.id || "default");
                            setPromoteStatus(b?.columns?.[0]?.id || "todo");
                          }}
                        >
                          <span className="keep-promote-proj-bar" />
                          <div style={{ minWidth: 0, textAlign: "left", flex: 1 }}>
                            <strong className="truncate" style={{ display: "block", fontSize: 13 }}>
                              {p.name}
                            </strong>
                            <span className="muted-sm">
                              {p.tasks?.length ?? 0} {tr("feladat", "tasks")}
                            </span>
                          </div>
                          {active && <Check size={14} color="var(--brand)" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedPromoteBoards.length > 0 && (
                <label className="task-modal-field">
                  <span>{tr("Kanban tábla", "Kanban Board")}</span>
                  <select
                    value={promoteBoardId}
                    onChange={(e) => {
                      const bid = e.target.value;
                      setPromoteBoardId(bid);
                      const b = selectedPromoteBoards.find((x) => x.id === bid);
                      if (b?.columns?.[0]) setPromoteStatus(b.columns[0].id);
                    }}
                  >
                    {selectedPromoteBoards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>{tr("Oszlop / Státusz", "Column / Status")}</span>
                  <select
                    value={promoteStatus}
                    onChange={(e) => setPromoteStatus(e.target.value)}
                  >
                    {(selectedPromoteBoard?.columns || [
                      { id: "todo", name: tr("Teendő", "To Do") },
                      { id: "in_progress", name: tr("Folyamatban", "In Progress") },
                      { id: "done", name: tr("Kész", "Done") },
                    ]).map((col) => (
                      <option key={col.id} value={col.id}>
                        {col.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="task-modal-field">
                  <span>{tr("Prioritás", "Priority")}</span>
                  <div className="keep-promote-prio-row">
                    {(["low", "medium", "high", "urgent"] as const).map((pr) => {
                      const pm = PRIORITY_META[pr];
                      return (
                        <button
                          key={pr}
                          type="button"
                          className={`keep-promote-prio-pill ${promotePriority === pr ? "active" : ""}`}
                          style={{ "--prio-hex": pm.hex } as React.CSSProperties}
                          onClick={() => setPromotePriority(pr)}
                        >
                          {tr(pm.labelHu, pm.labelEn)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {promoteNote.checklist.length > 0 && (
                <label className="modal-check" style={{ marginTop: 4 }}>
                  <input
                    type="checkbox"
                    checked={promoteSubtasks}
                    onChange={(e) => setPromoteSubtasks(e.target.checked)}
                  />
                  <span>
                    {trf("A jegyzet {0} teendőjéből önálló ProjectPass alfeladatok létrehozása (saját adatlappal)", "Convert {0} checklist items into linked ProjectPass sub-tasks", [promoteNote.checklist.length])}
                  </span>
                </label>
              )}

              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setPromoteNote(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary" disabled={!promoteProjectId}>
                  <FolderKanban size={14} /> {tr("Feladat létrehozása", "Create Task")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
