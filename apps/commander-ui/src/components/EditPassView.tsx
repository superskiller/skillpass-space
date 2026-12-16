import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  Code2,
  Copy,
  Edit3,
  Eye,
  FilePlus2,
  FolderKanban,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitCommit,
  History,
  Printer,
  RotateCcw,
  Save,
  SaveAll,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Table,
  X,
} from "lucide-react";
import { api, fetchRawText } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  EditPassTabItem,
  EditorPrefsSection,
  GitCommitDto,
  GitStatusDto,
  SecurityScanDto,
  VolumeInfo,
} from "../types/api";
import { markdownToCleanHtmlDocument, SharedMarkdownPreview } from "../utils/markdown";
import { EditPassExplorer } from "./EditPassExplorer";
import { FolderPickerModal } from "./FolderPickerModal";
import { SaveAsModal } from "./SaveAsModal";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";

interface EditPassViewProps {
  tabs: EditPassTabItem[];
  activeTabId: string;
  volumes?: VolumeInfo[];
  activeLocalUri?: string;
  onSelectTab: (id: string) => void;
  onUpdateTab: (id: string, patch: Partial<EditPassTabItem>) => void;
  onCloseTab: (id: string) => void;
  onOpenFile: (uri: string, name?: string) => Promise<void> | void;
  onOpenBlankNote: (dirUri?: string) => void;
  onSaveTab: (id: string) => Promise<void>;
  onSaveTabAs: (
    id: string,
    newUri: string,
    newName: string,
    openAsCopy: boolean
  ) => Promise<void> | void;
  onSaveAllTabs?: () => Promise<void>;
  onSendToProject: (tab: EditPassTabItem) => void;
  onSendToShare: (tab: EditPassTabItem) => void;
  onOpenInFilePass: (uri: string) => void;
  editorPrefs?: EditorPrefsSection;
  onUpdateEditorPrefs?: (prefs: EditorPrefsSection) => void;
  onShowToast: (msg: string) => void;
}

const CSV_PALETTE = [
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#9333ea",
  "#db2777",
  "#0891b2",
  "#ea580c",
  "#4f46e5",
];

function splitCsvLine(line: string, delim: string): string[] {
  const res: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      res.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  res.push(cur);
  return res;
}

export const EditPassView: React.FC<EditPassViewProps> = ({
  tabs,
  activeTabId,
  volumes = [],
  activeLocalUri,
  onSelectTab,
  onUpdateTab,
  onCloseTab,
  onOpenFile,
  onOpenBlankNote,
  onSaveTab,
  onSaveTabAs,
  onSaveAllTabs,
  onSendToProject,
  onSendToShare,
  onOpenInFilePass,
  editorPrefs,
  onUpdateEditorPrefs,
  onShowToast,
}) => {
  const { t, tr, bcp47, trf } = useI18n();

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0] || null,
    [tabs, activeTabId]
  );

  const [explorerOpen, setExplorerOpen] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth > 860 : true
  );
  const [workspaceUri, setWorkspaceUri] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem("editpass-workspace-uri");
      if (saved) return saved;
    } catch {
      // ignore
    }
    const firstParent = tabs[0]?.uri.replace(/\/[^/]*$/, "");
    return firstParent || activeLocalUri || volumes[0]?.uri || "local:///";
  });
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [browsePickerOpen, setBrowsePickerOpen] = useState(false);
  const [explorerRefreshNonce, setExplorerRefreshNonce] = useState(0);
  const [projects, setProjects] = useState<import("../types/api").ProjectDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => {
    try {
      return window.localStorage.getItem("editpass-selected-project-id") || "";
    } catch {
      return "";
    }
  });
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [newFolderInput, setNewFolderInput] = useState("");
  const [newFolderLabel, setNewFolderLabel] = useState("");
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [browseUri, setBrowseUri] = useState("");
  const [browseDirs, setBrowseDirs] = useState<import("../types/api").FileEntry[]>([]);
  const [checkedBrowseUris, setCheckedBrowseUris] = useState<Record<string, boolean>>({});

  const loadProjectsList = React.useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
      setSelectedProjectId((cur) => {
        if (cur === "__single__") return "__single__";
        if (cur && list.some((p) => p.id === cur)) return cur;
        return list[0]?.id || "__single__";
      });
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void loadProjectsList();
  }, [loadProjectsList]);

  const selectedProject = useMemo(
    () =>
      selectedProjectId && selectedProjectId !== "__single__"
        ? projects.find((p) => p.id === selectedProjectId) ?? null
        : null,
    [projects, selectedProjectId]
  );

  const handleSelectProject = (id: string) => {
    setSelectedProjectId(id);
    try {
      window.localStorage.setItem("editpass-selected-project-id", id);
    } catch {
      // ignore
    }
  };

  const handleAddFolderToSelectedProject = async (uriRaw: string, labelRaw?: string) => {
    if (!selectedProject) return;
    const clean = uriRaw.trim();
    if (!clean) return;
    const uri = clean.includes("://")
      ? clean
      : `local://${clean.startsWith("/") ? "" : "/"}${clean}`;
    const label = labelRaw?.trim() || uri.replace(/\/+$/, "").split("/").pop() || tr("Mappa", "Folder");
    try {
      const folder = await api.addProjectFolder(selectedProject.id, {
        uri,
        label,
        kind: "local",
      });
      setProjects((prev) =>
        prev.map((p) =>
          p.id === selectedProject.id
            ? { ...p, folders: [...p.folders.filter((f) => f.id !== folder.id), folder] }
            : p
        )
      );
      setExplorerRefreshNonce((n) => n + 1);
      onShowToast(trf("Mappa hozzáadva a projekthez: {0}", "Added folder: {0}", [label]));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleRemoveFolderFromSelectedProject = async (folderId: string) => {
    if (!selectedProject) return;
    try {
      await api.deleteProjectFolder(selectedProject.id, folderId);
      setProjects((prev) =>
        prev.map((p) =>
          p.id === selectedProject.id
            ? { ...p, folders: p.folders.filter((f) => f.id !== folderId) }
            : p
        )
      );
      setExplorerRefreshNonce((n) => n + 1);
      onShowToast(tr("Mappa eltávolítva a projektből.", "Removed folder from project."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const loadBrowseSubdirs = async (targetUri: string) => {
    setBrowseUri(targetUri);
    try {
      const res = await api.listDir(targetUri, false);
      setBrowseDirs(res.entries.filter((e) => e.is_dir));
    } catch {
      setBrowseDirs([]);
    }
  };

  const [subMode, setSubMode] = useState<"split" | "code" | "preview" | "csv">("split");
  const [drawer, setDrawer] = useState<
    "none" | "git" | "security" | "kb" | "settings" | "ai"
  >("none");
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [gitStatus, setGitStatus] = useState<GitStatusDto | null>(null);
  const [gitLog, setGitLog] = useState<GitCommitDto[]>([]);
  const [gitPreviewHash, setGitPreviewHash] = useState<string>("");
  const [gitPreviewText, setGitPreviewText] = useState<string>("");
  const [commitMsg, setCommitMsg] = useState("");
  const [secScan, setSecScan] = useState<SecurityScanDto | null>(null);
  const [aiNotes, setAiNotes] = useState<string[]>([]);

  const ext = (activeTab?.name.split(".").pop() || "md").toLowerCase();
  const isCsv = ext === "csv" || ext === "tsv";
  const fontSize = editorPrefs?.font_size ?? 14;
  const csvColoring = editorPrefs?.csv_colorize ?? true;
  const confirmUnsaved = editorPrefs?.confirm_unsaved_close ?? true;
  const autosaveOn = editorPrefs?.autosave ?? true;
  const [wordWrap, setWordWrap] = useState(true);

  useEffect(() => {
    if (!activeTab) return;
    if (isCsv) setSubMode("csv");
    else if (["ts", "tsx", "js", "rs", "py", "json", "toml", "css"].includes(ext))
      setSubMode("code");
    else setSubMode("split");
  }, [activeTab?.id]);

  useEffect(() => {
    if ((!workspaceUri || workspaceUri === "local:///") && (activeLocalUri || volumes[0]?.uri)) {
      setWorkspaceUri(activeLocalUri || volumes[0]!.uri);
    }
  }, [activeLocalUri, volumes, workspaceUri]);

  const handleChangeWorkspace = (nextUri: string) => {
    setWorkspaceUri(nextUri);
    try {
      window.localStorage.setItem("editpass-workspace-uri", nextUri);
    } catch {
      // ignore
    }
  };

  // Ctrl/Cmd+S -> Save, Ctrl/Cmd+Shift+S -> Save As
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (!activeTab) return;
        e.preventDefault();
        if (e.shiftKey) {
          setSaveAsOpen(true);
        } else {
          void onSaveTab(activeTab.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab, onSaveTab]);

  // Autosave draft to localStorage when dirty
  useEffect(() => {
    if (!autosaveOn || !activeTab?.dirty || !activeTab.uri) return;
    const t = window.setTimeout(() => {
      try {
        window.localStorage.setItem(`editpass-draft:${activeTab.uri}`, activeTab.content);
      } catch {
        // ignore quota errors
      }
    }, 600);
    return () => window.clearTimeout(t);
  }, [activeTab?.uri, activeTab?.content, activeTab?.dirty]);

  const loadGit = async (uri: string) => {
    try {
      const [st, logs] = await Promise.all([
        api.gitStatus(uri),
        api.gitLog(uri).catch(() => []),
      ]);
      setGitStatus(st);
      setGitLog(logs);
    } catch {
      setGitStatus(null);
      setGitLog([]);
    }
  };

  const loadSecurity = async (uri: string) => {
    try {
      const s = await api.securityScan(uri);
      setSecScan(s);
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const copyPath = (folderOnly: boolean) => {
    if (!activeTab) return;
    const raw = activeTab.uri.replace(/^local:\/\//, "");
    const out = folderOnly ? raw.replace(/\/[^/]+$/, "") || "/" : raw;
    navigator.clipboard?.writeText(out);
    onShowToast(
      folderOnly
        ? trf("Mappa útvonal másolva: {0}", "Folder copied: {0}", [out])
        : trf("Fájl útvonal másolva: {0}", "Path copied: {0}", [out])
    );
  };

  const handleExport = (kind: "html" | "doc" | "print") => {
    if (!activeTab) return;
    if (kind === "print") {
      window.print();
      return;
    }
    const html = markdownToCleanHtmlDocument(activeTab.name, activeTab.content);
    const blob = new Blob([html], {
      type: kind === "doc" ? "application/msword" : "text/html;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeTab.name.replace(/\.[^.]+$/, "")}.${kind}`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(
      kind === "doc"
        ? tr("Word (.doc) exportálva.", "Word (.doc) exported.")
        : tr("HTML dokumentum exportálva.", "HTML document exported.")
    );
  };

  const runAiCoPartner = () => {
    if (!activeTab) return;
    const lines = activeTab.content.split(/\r?\n/);
    const words = activeTab.content.trim().split(/\s+/).filter(Boolean).length;
    const headings = lines.filter((l) => /^#{1,3}\s+/.test(l));
    const todos = lines.filter((l) => /\[ \]/.test(l)).length;
    const done = lines.filter((l) => /\[x\]/i.test(l)).length;
    const headingsText = headings.map((h) => h.replace(/^#+\s*/, "")).join(" · ");
    setAiNotes([
      trf("Dokumentum elemzés ({0}): {1} szó, {2} sor.", "Document analysis ({0}): {1} words, {2} lines.", [new Date().toLocaleTimeString(bcp47), words, lines.length]),
      trf("Fejezetek ({0}): {1}", "Headings ({0}): {1}", [
        headings.length,
        headingsText || tr("Nincs Markdown címsor", "No Markdown headings"),
      ]),
      trf("Nyitott teendők: {0} db · Lezárt: {1} db", "Open tasks: {0} · Completed: {1}", [todos, done]),
      todos === 0
        ? tr(
            "Javaslat: adj hozzá „- [ ] Következő lépés” jelölőket, vagy küldd át ProjectPass feladatként!",
            'Suggestion: add "- [ ] Next step" checkboxes, or send to ProjectPass as a task!'
          )
        : tr(
            "Tipp: 1 kattintással átküldheted a fájlt ProjectPass feladatnak a fejlécből.",
            "Tip: send this file to ProjectPass as a task in 1 click from the header."
          ),
    ]);
    setDrawer("ai");
  };

  const confirmAndCloseTab = (t: EditPassTabItem) => {
    if (
      confirmUnsaved &&
      t.dirty &&
      !window.confirm(
        trf("A(z) \"{0}\" módosításai még nincsenek mentve. Bezárod így is?", "Unsaved changes in \"{0}\". Close without saving?", [t.name])
      )
    ) {
      return;
    }
    onCloseTab(t.id);
  };

  const csvRows = useMemo(() => {
    if (!activeTab || subMode !== "csv") return [];
    const delim = ext === "tsv" ? "\t" : ",";
    return activeTab.content
      .split(/\r?\n/)
      .filter((r) => r.trim() !== "")
      .slice(0, 300)
      .map((line) => splitCsvLine(line, delim));
  }, [activeTab, ext, subMode]);

  const dirtyCount = tabs.filter((t) => t.dirty).length;

  return (
    <div className="editpass-shell">
      {/* Top Project Switcher & Multi-Folder Bar */}
      <div
        className="editpass-project-bar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "7px 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-elevated)",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <FolderKanban size={15} color={selectedProject?.color || "var(--accent)"} />
          <strong style={{ fontSize: 12.5 }}>{t("editpass.project")}</strong>
          <select
            className="lang-select"
            value={selectedProjectId || "__single__"}
            onChange={(e) => handleSelectProject(e.target.value)}
            style={{ minWidth: "min(100%, 190px)" }}
          >
            <option value="__single__">
              {t("editpass.single_folder")}
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.folders.length})
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          className="btn-xs"
          onClick={() => setNewProjectOpen((v) => !v)}
          title={t("editpass.new_project")}
        >
          {t("editpass.new_project")}
        </button>

        {selectedProject && (
          <>
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => setBrowsePickerOpen(true)}
              title={t("picker.title_multi")}
            >
              <FolderOpen size={12} /> {t("picker.browse")}
            </button>
            <button
              type="button"
              className={`btn-xs ${folderPickerOpen ? "primary" : ""}`}
              onClick={() => {
                const next = !folderPickerOpen;
                setFolderPickerOpen(next);
                if (next) {
                  void loadBrowseSubdirs(activeLocalUri || workspaceUri || volumes[0]?.uri || "local:///");
                }
              }}
            >
              <FolderOpen size={12} /> {t("editpass.attach_folders")} ({selectedProject.folders.length})
            </button>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", flex: 1 }}>
              {selectedProject.folders.map((pf) => (
                <span
                  key={pf.id}
                  className="pill-badge"
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                  title={pf.uri}
                >
                  📁 {pf.label || pf.uri.split("/").pop()}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void handleRemoveFolderFromSelectedProject(pf.id)}
                    title={tr("Eltávolítás a projektből", "Remove")}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {newProjectOpen && (
        <form
          style={{
            display: "flex",
            gap: 8,
            padding: "8px 12px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-surface)",
            alignItems: "center",
            flexWrap: "wrap",
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newProjectTitle.trim()) return;
            try {
              const created = await api.createProject({ name: newProjectTitle.trim() });
              if (activeLocalUri) {
                await api.addProjectFolder(created.id, {
                  uri: activeLocalUri,
                  label: activeLocalUri.split("/").pop() || tr("Munka", "Work"),
                  kind: "local",
                });
              }
              await loadProjectsList();
              handleSelectProject(created.id);
              setNewProjectTitle("");
              setNewProjectOpen(false);
              onShowToast(trf("Projekt létrehozva: {0}", "Created: {0}", [created.name]));
            } catch (err) {
              onShowToast(String(err));
            }
          }}
        >
          <input
            value={newProjectTitle}
            onChange={(e) => setNewProjectTitle(e.target.value)}
            placeholder={tr("Új projekt neve...", "Project name...")}
            style={{ flex: "1 1 180px", minWidth: 0 }}
            required
          />
          <button type="submit" className="btn-xs primary">
            {tr("Létrehozás", "Create")}
          </button>
          <button type="button" className="btn-xs" onClick={() => setNewProjectOpen(false)}>
            {tr("Mégse", "Cancel")}
          </button>
        </form>
      )}

      {selectedProject && folderPickerOpen && (
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-surface)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 12.5 }}>
              {trf("Mappák kijelölése a(z) \"{0}\" projekthez (több mappa is látható lesz bal oldalt):", "Select multiple folders for \"{0}\":", [selectedProject.name])}
            </strong>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {volumes.slice(0, 4).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className="btn-xs"
                  onClick={() => void loadBrowseSubdirs(v.uri)}
                >
                  💾 {v.label}
                </button>
              ))}
              {activeLocalUri && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void handleAddFolderToSelectedProject(activeLocalUri)}
                >
                  {tr("+ Aktív FilePass mappa", "+ Active FilePass folder")} ({activeLocalUri.split("/").pop() || "/"})
                </button>
              )}
              <button type="button" className="btn-xs" onClick={() => setFolderPickerOpen(false)}>
                {tr("Bezárás", "Close")}
              </button>
            </div>
          </div>

          {/* Manual Path Add */}
          <form
            style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newFolderInput.trim()) return;
              await handleAddFolderToSelectedProject(newFolderInput, newFolderLabel);
              setNewFolderInput("");
              setNewFolderLabel("");
            }}
          >
            <input
              value={newFolderInput}
              onChange={(e) => setNewFolderInput(e.target.value)}
              placeholder={tr("/Users/.../repo vagy local:///...", "/Users/.../repo or local:///...")}
              style={{ flex: "2 1 240px" }}
            />
            <input
              value={newFolderLabel}
              onChange={(e) => setNewFolderLabel(e.target.value)}
              placeholder={tr("Címke (pl. Frontend / Backend)", "Label (e.g. Frontend / Backend)")}
              style={{ flex: "1 1 140px" }}
            />
            <button
              type="button"
              className="btn-xs"
              onClick={() => setBrowsePickerOpen(true)}
            >
              <FolderOpen size={12} /> {t("picker.browse")}
            </button>
            <button type="submit" className="btn-xs primary">
              {tr("+ Útvonal hozzáadása", "+ Add Path")}
            </button>
          </form>

          {/* Multi-select subfolder checklist */}
          {browseUri && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="muted-sm" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span>{tr("Böngészett mappa:", "Browsed folder:")} <code>{browseUri}</code></span>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void handleAddFolderToSelectedProject(browseUri)}
                >
                  {tr("+ Magát ezt a mappát hozzáadom", "+ Add this folder itself")}
                </button>
              </div>
              {browseDirs.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", maxHeight: 110, overflowY: "auto" }}>
                  {browseDirs.map((d) => {
                    const already = selectedProject.folders.some((f) => f.uri === d.uri);
                    const checked = Boolean(checkedBrowseUris[d.uri]);
                    return (
                      <label
                        key={d.uri}
                        className="pill-badge"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          cursor: "pointer",
                          border: checked ? "1px solid var(--accent)" : undefined,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked || already}
                          disabled={already}
                          onChange={(e) =>
                            setCheckedBrowseUris((prev) => ({
                              ...prev,
                              [d.uri]: e.target.checked,
                            }))
                          }
                        />
                        <span>📁 {d.name}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          title={tr("Belépés a mappába", "Open folder")}
                          onClick={(ev) => {
                            ev.preventDefault();
                            void loadBrowseSubdirs(d.uri);
                          }}
                        >
                          →
                        </button>
                      </label>
                    );
                  })}
                </div>
              )}
              {Object.values(checkedBrowseUris).some(Boolean) && (
                <div>
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      const picked = browseDirs.filter((d) => checkedBrowseUris[d.uri]);
                      for (const d of picked) {
                        await handleAddFolderToSelectedProject(d.uri, d.name);
                      }
                      setCheckedBrowseUris({});
                    }}
                  >
                    {trf("Kijelölt mappák ({0}) hozzáadása", "Add selected folders ({0})", [browseDirs.filter((d) => checkedBrowseUris[d.uri]).length])}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="editpass-body-split">
        {explorerOpen && (
          <EditPassExplorer
            workspaceUri={workspaceUri}
            onChangeWorkspaceUri={handleChangeWorkspace}
            volumes={volumes}
            activeLocalUri={activeLocalUri}
            tabs={tabs}
            activeTabId={activeTab?.id || ""}
            onSelectTab={onSelectTab}
            onCloseTab={(id) => {
              const t = tabs.find((x) => x.id === id);
              if (t) confirmAndCloseTab(t);
            }}
            onOpenFile={(uri, name) => void onOpenFile(uri, name)}
            onSaveAllDirty={onSaveAllTabs ? () => void onSaveAllTabs() : undefined}
            onShowToast={onShowToast}
            refreshNonce={explorerRefreshNonce}
            selectedProject={selectedProject}
            onAddProjectFolder={handleAddFolderToSelectedProject}
            onRemoveProjectFolder={handleRemoveFolderFromSelectedProject}
          />
        )}

        <div className="editpass-editor-col">
          <div className="editpass-tabs-bar">
            <button
              type="button"
              className={`btn-sm ${explorerOpen ? "primary" : ""}`}
              onClick={() => setExplorerOpen((v) => !v)}
              title={tr("Projekt & Fájlfa oldalsáv ki/be", "Toggle Explorer")}
            >
              <FolderTree size={14} />
            </button>
            {tabs.map((t) => (
              <div
                key={t.id}
                className={`editpass-tab ${t.id === activeTab?.id ? "active" : ""}`}
                onClick={() => onSelectTab(t.id)}
              >
                <Edit3 size={12} />
                <span className="truncate" style={{ maxWidth: 150 }}>
                  {t.name}
                </span>
                {t.dirty && <span className="editpass-dirty-dot" title={tr("Nincs mentve", "Unsaved")} />}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    confirmAndCloseTab(t);
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn-sm"
              onClick={() => onOpenBlankNote(workspaceUri)}
            >
              <FilePlus2 size={13} />
              <span>{t("editpass.new_doc")}</span>
            </button>
            {dirtyCount > 1 && onSaveAllTabs && (
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => void onSaveAllTabs()}
                title={t("editpass.save_all")}
              >
                <SaveAll size={13} />
                <span>{t("editpass.save_all")} ({dirtyCount})</span>
              </button>
            )}
          </div>

          {!activeTab ? (
            <div className="superapp-empty">
              <Edit3 size={42} strokeWidth={1.3} />
              <h3>{tr("EditPass IDE & Dokumentumstúdió", "EditPass IDE & Document Studio")}</h3>
              <p>
                {tr("Válassz egy fájlt a bal oldali Projekt Fájlfából, nyiss meg mappát/projektet, vagy hozz létre új dokumentumot!", "Pick any file from the left Project Explorer, open a folder/project, or create a blank document.")}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => onOpenBlankNote(workspaceUri)}
                >
                  <FilePlus2 size={15} />
                  <span>{tr("Új Markdown jegyzet indítása", "Create Blank Note")}</span>
                </button>
                {!explorerOpen && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setExplorerOpen(true)}
                  >
                    <FolderTree size={14} /> {tr("Projekt Fájlfa megnyitása", "Show Explorer")}
                  </button>
                )}
              </div>
            </div>
          ) : (
        <>
          <div className="editpass-toolbar">
            <div className="seg-group">
              <button
                type="button"
                className={`seg-btn ${subMode === "split" ? "active" : ""}`}
                onClick={() => setSubMode("split")}
              >
                {tr("Osztott", "Split")}
              </button>
              <button
                type="button"
                className={`seg-btn ${subMode === "code" ? "active" : ""}`}
                onClick={() => setSubMode("code")}
              >
                <Code2 size={13} /> {tr("Kód/IDE", "Code/IDE")}
              </button>
              <button
                type="button"
                className={`seg-btn ${subMode === "preview" ? "active" : ""}`}
                onClick={() => setSubMode("preview")}
              >
                <Eye size={13} /> {tr("Néző", "Preview")}
              </button>
              <button
                type="button"
                className={`seg-btn ${subMode === "csv" ? "active" : ""}`}
                onClick={() => setSubMode("csv")}
              >
                <Table size={13} /> CSV
              </button>
            </div>

            <button
              type="button"
              className="btn-sm primary"
              disabled={!activeTab.dirty}
              onClick={() => onSaveTab(activeTab.id)}
              title="Ctrl/Cmd+S"
            >
              <Save size={13} />
              <span>{activeTab.dirty ? t("editpass.save") : t("editpass.saved")}</span>
            </button>

            <button
              type="button"
              className="btn-sm"
              onClick={() => setSaveAsOpen(true)}
              title="Ctrl/Cmd+Shift+S"
            >
              <SaveAll size={13} />
              <span>{t("editpass.save_as")}</span>
            </button>

            <button type="button" className="btn-sm" onClick={() => copyPath(false)} title={tr("Fájl útvonal másolása", "Copy file path")}>
              <Copy size={13} /> {tr("Útvonal", "Path")}
            </button>
            <button type="button" className="btn-sm" onClick={() => copyPath(true)} title={tr("Mappa útvonal másolása", "Copy folder path")}>
              <FolderOpen size={13} /> {tr("Mappa", "Folder")}
            </button>

            <button
              type="button"
              className="btn-sm"
              onClick={() => onSendToProject(activeTab)}
              title={tr("Küldés ProjectPass projektbe vagy feladatba", "Send to ProjectPass project or task")}
            >
              <FolderKanban size={13} /> ProjectPass
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => onSendToShare(activeTab)}
              title={tr("Külső megosztás (SharePass)", "External share (SharePass)")}
            >
              {tr("Megosztás", "Share")}
            </button>

            <div className="seg-group" style={{ alignItems: "center" }}>
              <SaveActionButton
                fileName={`${activeTab.name.replace(/\.[^.]+$/, "")}.html`}
                label="HTML"
                size="xs"
                defaultSubdir="SkillPass-Documents"
                onSaveToDir={(destDir, chosenName, overwrite) =>
                  saveContentToDisk({
                    destDir,
                    filename: chosenName,
                    contentText: markdownToCleanHtmlDocument(activeTab.name, activeTab.content),
                    overwrite,
                    defaultSubdir: "SkillPass-Documents",
                    fallbackBlobMime: "text/html;charset=utf-8",
                  })
                }
                onShowToast={onShowToast}
                fallbackBrowserDownload={() => handleExport("html")}
              />
              <button type="button" className="seg-btn" onClick={() => handleExport("doc")} title={tr("Word exportálás", "Word export")}>
                DOC
              </button>
              <button type="button" className="seg-btn" onClick={() => handleExport("print")} title={tr("Nyomtatás / PDF", "Print / PDF")}>
                <Printer size={12} /> PDF
              </button>
            </div>

            <button
              type="button"
              className={`btn-sm ${drawer === "git" ? "primary" : ""}`}
              onClick={() => {
                if (drawer === "git") setDrawer("none");
                else {
                  setDrawer("git");
                  loadGit(activeTab.uri);
                }
              }}
            >
              <GitBranch size={13} /> {tr("Git & Verziók", "Git & Versions")}
            </button>

            <button
              type="button"
              className={`btn-sm ${drawer === "security" ? "primary" : ""}`}
              onClick={() => {
                if (drawer === "security") setDrawer("none");
                else {
                  setDrawer("security");
                  loadSecurity(activeTab.uri);
                }
              }}
            >
              <ShieldCheck size={13} /> {tr("Biztonság", "Security")}
            </button>

            <button
              type="button"
              className={`btn-sm ${drawer === "ai" ? "primary" : ""}`}
              onClick={runAiCoPartner}
            >
              <Bot size={13} /> {tr("AI Partner", "AI Partner")}
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={() => setFindOpen((f) => !f)}
              title={tr("Keresés", "Find")}
            >
              <Search size={14} />
            </button>
            <button
              type="button"
              className={`icon-btn ${drawer === "kb" ? "active" : ""}`}
              onClick={() => setDrawer((d) => (d === "kb" ? "none" : "kb"))}
              title={tr("Markdown Tudásbázis", "Markdown Guide")}
            >
              <BookOpen size={14} />
            </button>
            <button
              type="button"
              className={`icon-btn ${drawer === "settings" ? "active" : ""}`}
              onClick={() => setDrawer((d) => (d === "settings" ? "none" : "settings"))}
              title={tr("Szerkesztő beállítások", "Editor settings")}
            >
              <Settings2 size={14} />
            </button>
          </div>

          {findOpen && (
            <div className="editpass-findbar">
              <Search size={13} />
              <input
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                placeholder={tr("Keresés a dokumentumban...", "Find in document...")}
              />
              {findQuery && (
                <span className="muted-sm">
                  {activeTab.content.toLowerCase().split(findQuery.toLowerCase()).length - 1}{" "}
                  {tr("találat", "matches")}
                </span>
              )}
            </div>
          )}

          <div className="editpass-workspace">
            <div className={`editpass-main mode-${subMode}`}>
              {(subMode === "code" || subMode === "split") && (
                <div className="editpass-code-wrap">
                  <div className="editpass-gutter">
                    {activeTab.content
                      .split(/\r?\n/)
                      .slice(0, 600)
                      .map((_, i) => (
                        <div key={i}>{i + 1}</div>
                      ))}
                  </div>
                  <textarea
                    className="editpass-textarea"
                    style={{
                      fontSize,
                      whiteSpace: wordWrap ? "pre-wrap" : "pre",
                    }}
                    value={activeTab.content}
                    onChange={(e) =>
                      onUpdateTab(activeTab.id, {
                        content: e.target.value,
                        dirty: e.target.value !== activeTab.savedContent,
                      })
                    }
                  />
                </div>
              )}

              {(subMode === "preview" || subMode === "split") && (
                <div className="editpass-preview-wrap">
                  <SharedMarkdownPreview content={activeTab.content} />
                </div>
              )}

              {subMode === "csv" && (
                <div className="editpass-csv-wrap">
                  <table className="md-table">
                    <tbody>
                      {csvRows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td
                              key={ci}
                              style={
                                csvColoring
                                  ? {
                                      color: ri === 0 ? "#ffffff" : CSV_PALETTE[ci % CSV_PALETTE.length],
                                      background: ri === 0 ? CSV_PALETTE[ci % CSV_PALETTE.length] : undefined,
                                      fontWeight: ri === 0 ? 700 : 500,
                                    }
                                  : undefined
                              }
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {drawer !== "none" && (
              <aside className="editpass-drawer">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <strong>
                    {drawer === "git"
                      ? tr("Git Verziókövetés & Történet", "Git Version Control & History")
                      : drawer === "security"
                        ? tr("Biztonság & Katalógus", "Security & Catalog")
                        : drawer === "ai"
                          ? "AI Co-Partner"
                          : drawer === "kb"
                            ? tr("Markdown Tudásbázis", "Markdown Guide")
                            : tr("Szerkesztő Beállítások", "Editor Settings")}
                  </strong>
                  <button type="button" className="icon-btn" onClick={() => setDrawer("none")}>
                    <X size={14} />
                  </button>
                </div>

                {drawer === "git" && (
                  <div className="drawer-stack">
                    {!gitStatus?.is_repo ? (
                      <div>
                        <p className="muted-sm">
                          {tr("Ez a mappa még nem Git repository.", "This folder is not a Git repository yet.")}
                        </p>
                        <button
                          type="button"
                          className="btn-sm primary"
                          onClick={async () => {
                            await api.gitInit(activeTab.uri);
                            loadGit(activeTab.uri);
                            onShowToast(tr("Git repo inicializálva.", "Git repo initialized."));
                          }}
                        >
                          {tr("Git Init indítása", "Run Git Init")}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="pill-badge">{tr("Ág:", "Branch:")} {gitStatus.branch}</div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <input
                            value={commitMsg}
                            onChange={(e) => setCommitMsg(e.target.value)}
                            placeholder={tr("Commit üzenet...", "Commit message...")}
                            style={{ flex: 1 }}
                          />
                          <button
                            type="button"
                            className="btn-sm primary"
                            onClick={async () => {
                              if (!commitMsg.trim()) return;
                              await api.gitCommit({ uri: activeTab.uri, message: commitMsg.trim() });
                              setCommitMsg("");
                              loadGit(activeTab.uri);
                              onShowToast(tr("Commit elmentve.", "Commit saved."));
                            }}
                          >
                            <GitCommit size={13} /> {tr("Commit", "Commit")}
                          </button>
                        </div>
                        <strong>
                          <History size={13} /> {tr("Verziótörténet", "Version History")} ({gitLog.length})
                        </strong>
                        <div className="drawer-list">
                          {gitLog.map((c) => (
                            <div key={c.hash} className="git-log-row">
                              <div>
                                <code>{c.short_hash}</code> <strong>{c.message}</strong>
                                <div className="muted-sm">
                                  {c.author} · {c.date}
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 4 }}>
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={async () => {
                                    const res = await api.gitShow(activeTab.uri, c.hash);
                                    setGitPreviewHash(c.short_hash);
                                    setGitPreviewText(res.content);
                                  }}
                                >
                                  {tr("Nézet", "View")}
                                </button>
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={async () => {
                                    if (
                                      !window.confirm(
                                        trf("Visszaállítod a(z) {0} verziót?", "Restore version {0}?", [c.short_hash])
                                      )
                                    )
                                      return;
                                    await api.gitRestore(activeTab.uri, c.hash);
                                    const fresh = await fetchRawText(activeTab.uri);
                                    onUpdateTab(activeTab.id, {
                                      content: fresh,
                                      savedContent: fresh,
                                      dirty: false,
                                    });
                                    onShowToast(trf("Visszaállítva: {0}", "Restored: {0}", [c.short_hash]));
                                  }}
                                >
                                  <RotateCcw size={11} /> {tr("Visszaállít", "Restore")}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                        {gitPreviewHash && (
                          <div>
                            <div className="muted-sm">{tr("Előnézet", "Preview")} ({gitPreviewHash}):</div>
                            <pre className="md-code-block" style={{ maxHeight: 160, overflow: "auto" }}>
                              {gitPreviewText}
                            </pre>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {drawer === "security" && (
                  <div className="drawer-stack">
                    {!secScan ? (
                      <div className="muted-sm">{tr("Ellenőrzés folyamatban...", "Scanning...")}</div>
                    ) : (
                      <>
                        <div className={`sec-badge ${secScan.status}`}>
                          {secScan.status === "clean" ? (
                            <Check size={15} />
                          ) : secScan.status === "warning" ? (
                            <AlertTriangle size={15} />
                          ) : (
                            <ShieldAlert size={15} />
                          )}
                          <span>
                            {tr("Állapot:", "Status:")} {secScan.status.toUpperCase()} · {secScan.copy_count}{" "}
                            {tr("példány", "copies")}
                          </span>
                        </div>
                        <div className="muted-sm">
                          BLAKE3: <code>{secScan.blake3.slice(0, 20)}...</code>
                        </div>
                        {secScan.checks.map((ch) => (
                          <div key={ch.key} className="prj-list-row">
                            <div>
                              <strong>{ch.label}</strong>
                              <div className="muted-sm">{ch.detail}</div>
                            </div>
                            <span className="pill-badge">{ch.status}</span>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => onOpenInFilePass(activeTab.uri)}
                        >
                          {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {drawer === "ai" && (
                  <div className="drawer-stack">
                    {aiNotes.map((n, i) => (
                      <div key={i} className="talk-msg system">
                        {n}
                      </div>
                    ))}
                  </div>
                )}

                {drawer === "kb" && (
                  <div className="drawer-stack muted-sm">
                    <strong>{tr("Markdown Gyorsreferencia", "Markdown Quick Reference")}</strong>
                    <code>{tr("# Címsor 1 / ## Címsor 2", "# Heading 1 / ## Heading 2")}</code>
                    <code>{tr("**félkövér** · *dőlt* · `kód`", "**bold** · *italic* · `code`")}</code>
                    <code>{tr("- [ ] Nyitott feladat · - [x] Kész", "- [ ] Open task · - [x] Done")}</code>
                    <code>{tr("| Oszlop 1 | Oszlop 2 |", "| Column 1 | Column 2 |")}</code>
                    <code>{tr("[Link szöveg](https://...)", "[Link text](https://...)")}</code>
                  </div>
                )}

                {drawer === "settings" && editorPrefs && onUpdateEditorPrefs && (
                  <div className="drawer-stack">
                    <label>
                      {tr("Betűméret", "Font size")} ({fontSize}px)
                      <input
                        type="range"
                        min={11}
                        max={22}
                        value={fontSize}
                        onChange={(e) =>
                          onUpdateEditorPrefs({
                            ...editorPrefs,
                            font_size: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={wordWrap}
                        onChange={(e) => setWordWrap(e.target.checked)}
                      />
                      <span>{tr("Sortörés (Word Wrap)", "Word Wrap")}</span>
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={csvColoring}
                        onChange={(e) =>
                          onUpdateEditorPrefs({ ...editorPrefs, csv_colorize: e.target.checked })
                        }
                      />
                      <span>{tr("CSV oszlopszerinti színezés", "CSV column coloring")}</span>
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={autosaveOn}
                        onChange={(e) =>
                          onUpdateEditorPrefs({ ...editorPrefs, autosave: e.target.checked })
                        }
                      />
                      <span>{tr("Automatikus piszkozat mentés (Autosave)", "Autosave draft")}</span>
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={confirmUnsaved}
                        onChange={(e) =>
                          onUpdateEditorPrefs({
                            ...editorPrefs,
                            confirm_unsaved_close: e.target.checked,
                          })
                        }
                      />
                      <span>{tr("Megerősítés mentetlen bezáráskor", "Confirm on unsaved close")}</span>
                    </label>
                  </div>
                )}
              </aside>
            )}
          </div>
        </>
      )}
        </div>
      </div>

      {saveAsOpen && activeTab && (
        <SaveAsModal
          initialUri={activeTab.uri}
          initialName={activeTab.name}
          content={activeTab.content}
          volumes={volumes}
          onSaved={async (newUri, newName, openAsCopy) => {
            await onSaveTabAs(activeTab.id, newUri, newName, openAsCopy);
            setExplorerRefreshNonce((n) => n + 1);
          }}
          onClose={() => setSaveAsOpen(false)}
          onShowToast={onShowToast}
        />
      )}
      {browsePickerOpen && selectedProject && (
        <FolderPickerModal
          multiple
          initialUri={activeLocalUri || workspaceUri || "local:///"}
          onSelect={(uri) => void handleAddFolderToSelectedProject(uri)}
          onSelectMultiple={async (uris) => {
            for (const u of uris) {
              await handleAddFolderToSelectedProject(u);
            }
          }}
          onClose={() => setBrowsePickerOpen(false)}
        />
      )}
    </div>
  );
};
