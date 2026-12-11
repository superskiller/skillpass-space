import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Save,
  Search,
  Usb,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { useI18n } from "../i18n/I18nContext";
import type {
  EditPassTabItem,
  FileEntry,
  ProjectDto,
  VolumeInfo,
} from "../types/api";

interface EditPassExplorerProps {
  workspaceUri: string;
  onChangeWorkspaceUri: (uri: string) => void;
  volumes: VolumeInfo[];
  activeLocalUri?: string;
  tabs: EditPassTabItem[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenFile: (uri: string, name: string) => void;
  onSaveAllDirty?: () => void;
  onShowToast: (msg: string) => void;
  refreshNonce?: number;
  selectedProject?: ProjectDto | null;
  onAddProjectFolder?: (uri: string, label?: string) => Promise<void>;
  onRemoveProjectFolder?: (folderId: string) => Promise<void>;
}

export function toLocalUri(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "local:///";
  if (/^[a-z]+:\/\//i.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, "/");
  return normalized.startsWith("/") ? `local://${normalized}` : `local:///${normalized}`;
}

export function joinUri(baseUri: string, name: string): string {
  const cleanBase = baseUri.replace(/\/+$/, "");
  const cleanName = name.replace(/^\/+/, "");
  return `${cleanBase}/${cleanName}`;
}

function sortEntriesForTree(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export const EditPassExplorer: React.FC<EditPassExplorerProps> = ({
  workspaceUri,
  onChangeWorkspaceUri,
  volumes,
  activeLocalUri,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onOpenFile,
  onSaveAllDirty,
  onShowToast,
  refreshNonce = 0,
  selectedProject,
  onAddProjectFolder,
  onRemoveProjectFolder,
}) => {
  const { lang, t, tr } = useI18n();
  const isHu = lang === "hu";

  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [openEditorsExpanded, setOpenEditorsExpanded] = useState(true);
  const [treeCache, setTreeCache] = useState<Record<string, FileEntry[]>>({});
  const [parentMap, setParentMap] = useState<Record<string, string | null>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingUri, setLoadingUri] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [pathDraft, setPathDraft] = useState(workspaceUri);
  const [creatingKind, setCreatingKind] = useState<"file" | "folder" | null>(null);
  const [creatingName, setCreatingName] = useState("");
  const [creatingParentUri, setCreatingParentUri] = useState<string>("");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  useEffect(() => {
    setPathDraft(workspaceUri);
  }, [workspaceUri]);

  useEffect(() => {
    api
      .listProjects()
      .then(setProjects)
      .catch(() => {});
  }, []);

  const loadFolder = useCallback(
    async (uri: string) => {
      setLoadingUri(uri);
      try {
        const res = await api.listDir(uri, showHidden);
        setTreeCache((prev) => ({ ...prev, [uri]: sortEntriesForTree(res.entries) }));
        setParentMap((prev) => ({ ...prev, [uri]: res.parent_uri ?? null }));
      } catch (e) {
        onShowToast(String(e));
      } finally {
        setLoadingUri((cur) => (cur === uri ? null : cur));
      }
    },
    [onShowToast, showHidden]
  );

  useEffect(() => {
    setTreeCache({});
    if (selectedProject && selectedProject.folders.length > 0) {
      for (const pf of selectedProject.folders) {
        void loadFolder(pf.uri);
      }
    } else {
      void loadFolder(workspaceUri);
    }
  }, [workspaceUri, showHidden, refreshNonce, loadFolder, selectedProject]);

  const reloadAllOpenDirs = useCallback(async () => {
    const dirsToLoad = new Set<string>(
      selectedProject && selectedProject.folders.length > 0
        ? selectedProject.folders.map((f) => f.uri)
        : [workspaceUri]
    );
    for (const [k, isOpen] of Object.entries(expandedDirs)) {
      if (isOpen) dirsToLoad.add(k);
    }
    await Promise.all(Array.from(dirsToLoad).map((d) => loadFolder(d)));
  }, [expandedDirs, loadFolder, selectedProject, workspaceUri]);

  const toggleExpandDir = async (dirUri: string) => {
    const nextOpen = !expandedDirs[dirUri];
    setExpandedDirs((prev) => ({ ...prev, [dirUri]: nextOpen }));
    if (nextOpen && !treeCache[dirUri]) {
      await loadFolder(dirUri);
    }
  };

  const handleCreateEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = creatingName.trim();
    const baseUri = creatingParentUri || selectedProject?.folders[0]?.uri || workspaceUri;
    if (!name || !creatingKind || !baseUri) return;
    try {
      if (creatingKind === "folder") {
        await api.mkdir(baseUri, name);
        onShowToast(isHu ? `Mappa létrehozva: ${name}` : `Folder created: ${name}`);
      } else {
        const targetUri = joinUri(baseUri, name);
        await api.writeText(targetUri, "");
        onOpenFile(targetUri, name);
      }
      setCreatingKind(null);
      setCreatingName("");
      await loadFolder(baseUri);
      await reloadAllOpenDirs();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const dirtyCount = tabs.filter((t) => t.dirty).length;
  const activeTabUri = tabs.find((t) => t.id === activeTabId)?.uri || "";

  const projectFolders = useMemo(() => {
    const out: Array<{ label: string; uri: string }> = [];
    for (const p of projects) {
      for (const f of p.folders || []) {
        out.push({ label: `${p.name} · ${f.label || f.uri.split("/").pop() || tr("Mappa", "Folder")}`, uri: f.uri });
      }
    }
    return out;
  }, [projects, tr]);

  const workspaceTitle = useMemo(() => {
    const raw = workspaceUri.replace(/^local:\/\//, "").replace(/\/+$/, "");
    if (!raw) return "/";
    return raw.split("/").pop() || raw;
  }, [workspaceUri]);

  const rootEntries = treeCache[workspaceUri] || [];
  const filterLower = filterText.trim().toLowerCase();

  const renderTree = (entries: FileEntry[], depth: number): React.ReactNode => {
    return entries.map((entry) => {
      if (!entry.is_dir && filterLower && !entry.name.toLowerCase().includes(filterLower)) {
        return null;
      }
      const isExp = Boolean(expandedDirs[entry.uri]);
      const children = treeCache[entry.uri] || [];
      const isActiveFile = !entry.is_dir && entry.uri === activeTabUri;

      return (
        <React.Fragment key={entry.uri}>
          <button
            type="button"
            className={`explorer-row ${isActiveFile ? "active" : ""}`}
            style={{ paddingLeft: 10 + depth * 13 }}
            onClick={() => {
              if (entry.is_dir) {
                void toggleExpandDir(entry.uri);
              } else {
                onOpenFile(entry.uri, entry.name);
              }
            }}
            title={entry.uri}
          >
            {entry.is_dir ? (
              <>
                {isExp ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {isExp ? (
                  <FolderOpen size={14} color="#2563eb" />
                ) : (
                  <Folder size={14} color="#2563eb" />
                )}
              </>
            ) : (
              <>
                <span style={{ width: 13, flexShrink: 0 }} />
                <FileCode2 size={14} />
              </>
            )}
            <span className="truncate">{entry.name}</span>
          </button>
          {entry.is_dir && isExp && (
            <div>
              {loadingUri === entry.uri && children.length === 0 ? (
                <div className="muted-sm" style={{ paddingLeft: 26 + depth * 13, paddingBlock: 4 }}>
                  {tr("Betöltés…", "Loading…")}
                </div>
              ) : children.length === 0 ? (
                <div className="muted-sm" style={{ paddingLeft: 26 + depth * 13, paddingBlock: 3 }}>
                  {tr("(üres)", "(empty)")}
                </div>
              ) : (
                renderTree(children, depth + 1)
              )}
            </div>
          )}
        </React.Fragment>
      );
    });
  };

  return (
    <aside className="editpass-explorer">
      <div className="explorer-head">
        <strong>{t("editpass.explorer_title")}</strong>
        <div style={{ display: "flex", gap: 3 }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setCreatingParentUri(selectedProject?.folders[0]?.uri || workspaceUri);
              setCreatingKind((k) => (k === "file" ? null : "file"));
              setCreatingName(tr("uj-jegyzet.md", "new-note.md"));
            }}
            title={isHu ? "Új fájl ebben a mappában" : "New File"}
          >
            <FilePlus2 size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setCreatingParentUri(selectedProject?.folders[0]?.uri || workspaceUri);
              setCreatingKind((k) => (k === "folder" ? null : "folder"));
              setCreatingName("");
            }}
            title={isHu ? "Új mappa" : "New Folder"}
          >
            <FolderPlus size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowHidden((s) => !s)}
            title={isHu ? "Rejtett fájlok ki/be" : "Toggle hidden files"}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void reloadAllOpenDirs()}
            title={isHu ? "Fájlfa frissítése" : "Refresh"}
          >
            <RefreshCw size={13} className={loadingUri ? "spin" : ""} />
          </button>
        </div>
      </div>

      {/* Workspace / Project Picker */}
      <div className="explorer-workspace-box">
        <select
          className="lang-select"
          value={
            projectFolders.some((pf) => pf.uri === workspaceUri) ||
            volumes.some((v) => v.uri === workspaceUri) ||
            activeLocalUri === workspaceUri
              ? workspaceUri
              : "__custom__"
          }
          onChange={(e) => {
            if (e.target.value !== "__custom__") {
              onChangeWorkspaceUri(e.target.value);
            }
          }}
          title={isHu ? "Projekt vagy meghajtó megnyitása" : "Open project or volume"}
        >
          {activeLocalUri && (
            <option value={activeLocalUri}>
              {tr("FilePass aktív:", "FilePass active:")} {activeLocalUri.split("/").pop() || "/"}
            </option>
          )}
          {projectFolders.length > 0 && (
            <optgroup label={tr("ProjectPass Projektek", "ProjectPass Projects")}>
              {projectFolders.map((pf, idx) => (
                <option key={`${pf.uri}-${idx}`} value={pf.uri}>
                  📁 {pf.label}
                </option>
              ))}
            </optgroup>
          )}
          {volumes.length > 0 && (
            <optgroup label={isHu ? "Meghajtók / Kötetek" : "Volumes"}>
              {volumes.map((v) => (
                <option key={v.id} value={v.uri}>
                  {v.is_removable ? "🔌" : "💾"} {v.label}
                </option>
              ))}
            </optgroup>
          )}
          <option value="__custom__">
            {isHu ? `Egyéni: ${workspaceTitle}` : `Custom: ${workspaceTitle}`}
          </option>
        </select>

        <form
          style={{ display: "flex", gap: 4 }}
          onSubmit={(e) => {
            e.preventDefault();
            onChangeWorkspaceUri(toLocalUri(pathDraft));
          }}
        >
          <button
            type="button"
            className="icon-btn"
            disabled={!parentMap[workspaceUri]}
            onClick={() => {
              const p = parentMap[workspaceUri];
              if (p) onChangeWorkspaceUri(p);
            }}
            title={isHu ? "Szülő mappa" : "Parent folder"}
          >
            <ArrowUp size={13} />
          </button>
          <input
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            placeholder={tr("/Users/... vagy local:///...", "/Users/... or local:///...")}
            style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
          />
          <button
            type="button"
            className="btn-xs"
            onClick={() => setFolderPickerOpen(true)}
            title={t("picker.browse")}
          >
            <FolderOpen size={12} />
          </button>
          <button type="submit" className="btn-xs" title={isHu ? "Mappa megnyitása" : "Open folder"}>
            <FolderKanban size={12} />
          </button>
        </form>

        <div className="explorer-vol-pills">
          {volumes.slice(0, 4).map((v) => (
            <button
              key={v.id}
              type="button"
              className={`btn-xs ${workspaceUri === v.uri ? "primary" : ""}`}
              onClick={() => onChangeWorkspaceUri(v.uri)}
              title={v.mount_path}
            >
              {v.is_removable ? <Usb size={10} /> : <HardDrive size={10} />}
              <span className="truncate" style={{ maxWidth: 68 }}>
                {v.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Inline New File / New Folder Input */}
      {creatingKind && (
        <form className="explorer-create-form" onSubmit={handleCreateEntry}>
          <input
            autoFocus
            value={creatingName}
            onChange={(e) => setCreatingName(e.target.value)}
            placeholder={creatingKind === "file" ? tr("fajlnev.md...", "filename.md...") : tr("uj_mappa...", "new_folder...")}
          />
          <button type="submit" className="btn-xs primary">
            OK
          </button>
          <button type="button" className="btn-xs" onClick={() => setCreatingKind(null)}>
            ✕
          </button>
        </form>
      )}

      {/* Open Editors Section */}
      <div className="explorer-section">
        <div className="explorer-section-head">
          <button
            type="button"
            className="explorer-section-toggle"
            onClick={() => setOpenEditorsExpanded((v) => !v)}
          >
            {openEditorsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>
              {t("editpass.open_editors")} ({tabs.length})
            </span>
          </button>
          {dirtyCount > 0 && onSaveAllDirty && (
            <button
              type="button"
              className="btn-xs primary"
              onClick={onSaveAllDirty}
              title={isHu ? "Összes módosított fájl mentése" : "Save all"}
            >
              <Save size={11} /> ({dirtyCount})
            </button>
          )}
        </div>
        {openEditorsExpanded && (
          <div className="explorer-open-list">
            {tabs.map((t) => (
              <div
                key={t.id}
                className={`explorer-row ${t.id === activeTabId ? "active" : ""}`}
                onClick={() => onSelectTab(t.id)}
              >
                <Edit3 size={12} />
                <span className="truncate" style={{ flex: 1 }}>
                  {t.name}
                </span>
                {t.dirty && <span className="editpass-dirty-dot" />}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(t.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Project File Tree */}
      <div className="explorer-section" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <div className="explorer-section-head">
          <span className="truncate" style={{ fontWeight: 700, fontSize: 11 }}>
            {selectedProject
              ? `📁 ${selectedProject.name} (${selectedProject.folders.length} ${tr("mappa", "folders")})`
              : `📁 ${workspaceTitle}`}
          </span>
          {selectedProject && activeLocalUri && onAddProjectFolder && (
            <button
              type="button"
              className="btn-xs"
              onClick={() => void onAddProjectFolder(activeLocalUri)}
              title={isHu ? "Aktív FilePass mappa hozzáadása ehhez a projekthez" : "Attach active folder"}
            >
              {tr("+ Aktív mappa", "+ Active folder")}
            </button>
          )}
        </div>
        <div className="explorer-filter-row">
          <Search size={12} />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t("editpass.filter_files")}
          />
        </div>
        <div className="explorer-tree">
          {selectedProject ? (
            selectedProject.folders.length === 0 ? (
              <div className="muted-sm" style={{ padding: 10 }}>
                {isHu
                  ? "Ehhez a projekthez még nincs mappa rendelve. Adj hozzá egy vagy több mappát a felső sávban!"
                  : "No folders attached to this project yet. Add one from the top project bar!"}
              </div>
            ) : (
              selectedProject.folders.map((pf) => {
                const isRootExpanded = expandedDirs[pf.uri] ?? true;
                const pfEntries = treeCache[pf.uri] || [];
                const folderShort =
                  pf.label || pf.uri.replace(/\/+$/, "").split("/").pop() || pf.uri;
                return (
                  <div key={pf.id} style={{ marginBottom: 4 }}>
                    <div
                      className="explorer-row"
                      style={{
                        fontWeight: 700,
                        background: "var(--bg-elevated)",
                        borderBottom: "1px solid var(--border)",
                        justifyContent: "space-between",
                      }}
                    >
                      <button
                        type="button"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          background: "transparent",
                          border: "none",
                          color: "inherit",
                          cursor: "pointer",
                          flex: 1,
                          minWidth: 0,
                          textAlign: "left",
                          padding: 0,
                        }}
                        onClick={() => {
                          if (!expandedDirs[pf.uri] && !treeCache[pf.uri]) {
                            void loadFolder(pf.uri);
                          }
                          setExpandedDirs((prev) => ({
                            ...prev,
                            [pf.uri]: !(prev[pf.uri] ?? true),
                          }));
                        }}
                        title={pf.uri}
                      >
                        {isRootExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <FolderOpen size={13} color={selectedProject.color || "#2563eb"} />
                        <span className="truncate">{folderShort}</span>
                      </button>
                      <div style={{ display: "flex", gap: 2 }}>
                        <button
                          type="button"
                          className="icon-btn"
                          title={isHu ? "Új fájl ebben a mappában" : "New File here"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCreatingParentUri(pf.uri);
                            setCreatingKind("file");
                            setCreatingName(tr("uj-jegyzet.md", "new-note.md"));
                          }}
                        >
                          <FilePlus2 size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title={isHu ? "Új mappa itt" : "New Subfolder here"}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCreatingParentUri(pf.uri);
                            setCreatingKind("folder");
                            setCreatingName("");
                          }}
                        >
                          <FolderPlus size={12} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title={isHu ? "Mappa frissítése" : "Refresh"}
                          onClick={(e) => {
                            e.stopPropagation();
                            void loadFolder(pf.uri);
                          }}
                        >
                          <RefreshCw size={11} />
                        </button>
                        {onRemoveProjectFolder && (
                          <button
                            type="button"
                            className="icon-btn"
                            title={isHu ? "Mappa eltávolítása a projektből" : "Detach folder"}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onRemoveProjectFolder(pf.id);
                            }}
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                    {isRootExpanded && (
                      <div>
                        {pfEntries.length === 0 ? (
                          <div className="muted-sm" style={{ padding: "4px 16px" }}>
                            {loadingUri === pf.uri
                              ? isHu
                                ? "Betöltés…"
                                : "Loading…"
                              : isHu
                                ? "(üres vagy kattints a frissítésre)"
                                : "(empty)"}
                          </div>
                        ) : (
                          renderTree(pfEntries, 1)
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )
          ) : rootEntries.length === 0 ? (
            <div className="muted-sm" style={{ padding: 10 }}>
              {loadingUri === workspaceUri
                ? isHu
                  ? "Mappa betöltése…"
                  : "Loading folder…"
                : isHu
                  ? "Üres mappa vagy nincs jogosultság."
                  : "Empty folder."}
            </div>
          ) : (
            renderTree(rootEntries, 0)
          )}
        </div>
      </div>
      {folderPickerOpen && (
        <FolderPickerModal
          initialUri={workspaceUri}
          onSelect={(uri) => onChangeWorkspaceUri(uri)}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}
    </aside>
  );
};
