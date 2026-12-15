import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  CheckSquare,
  ChevronRight,
  Cloud,
  Columns3,
  Eye,
  EyeOff,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Gauge,
  HardDrive,
  Home,
  Image as ImageIcon,
  Laptop,
  LayoutGrid,
  List,
  RefreshCw,
  Search,
  Square,
  Upload,
  Usb,
  X,
} from "lucide-react";
import { api, getRawFileUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  BrowseEstimateDto,
  BrowseQuickPlacesDto,
  BrowseSearchHitDto,
  FileEntry,
  UploadedTalkFileItem,
} from "../types/api";
import {
  formatBytesShort,
  formatEtaDuration,
  matchesAcceptExtensions,
  normalizeToLocalUri,
  splitBreadcrumbs,
  uriToOsPath,
} from "../utils/browseUtils";

export interface BrowsePassSelectedItem {
  uri: string;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  uploadedFile?: UploadedTalkFileItem;
}

export interface BrowsePassModalProps {
  title?: string;
  initialUri?: string;
  mode?: "file" | "folder" | "both";
  multiple?: boolean;
  maxItems?: number;
  maxTotalBytes?: number;
  acceptExtensions?: string[];
  allowRemotePeers?: boolean;
  allowCreateFolder?: boolean;
  transferTarget?: "talkpass" | "copypass" | "cloud" | "local";
  returnFormat?: "uri" | "path";
  onSelect: (value: string) => void;
  onSelectMultiple?: (values: string[]) => void;
  onSelectDetailed?: (items: BrowsePassSelectedItem[]) => void;
  onClose: () => void;
}

type BrowseViewMode = "list" | "grid" | "columns" | "search";

function entryKindIcon(name: string, isDir: boolean): React.ReactNode {
  if (isDir) return <Folder size={15} color="#2563eb" />;
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "heic", "gif", "bmp", "svg", "tiff"].includes(ext)) {
    return <ImageIcon size={15} color="#0284c7" />;
  }
  if (["mp4", "mov", "mkv", "webm", "avi", "m4v"].includes(ext)) {
    return <Film size={15} color="#7c3aed" />;
  }
  return <FileText size={15} color="#0f766e" />;
}

function isImageName(name: string): boolean {
  const ext = (name.split(".").pop() || "").toLowerCase();
  return ["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export const BrowsePassModal: React.FC<BrowsePassModalProps> = ({
  title,
  initialUri,
  mode = "both",
  multiple = false,
  maxItems,
  maxTotalBytes,
  acceptExtensions,
  allowRemotePeers = true,
  allowCreateFolder = true,
  transferTarget = "talkpass",
  returnFormat = "uri",
  onSelect,
  onSelectMultiple,
  onSelectDetailed,
  onClose,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [quickPlaces, setQuickPlaces] = useState<BrowseQuickPlacesDto | null>(null);
  const [currentDir, setCurrentDir] = useState<string>(() =>
    normalizeToLocalUri(initialUri || "local:///")
  );
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState<string>(() =>
    normalizeToLocalUri(initialUri || "local:///")
  );
  const [parentUri, setParentUri] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [viewMode, setViewMode] = useState<BrowseViewMode>("list");

  // Search state
  const [filterQuery, setFilterQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"folder" | "local" | "all">("folder");
  const [searchKind, setSearchKind] = useState("all");
  const [searchHits, setSearchHits] = useState<BrowseSearchHitDto[]>([]);
  const [searching, setSearching] = useState(false);

  // Miller column view state
  const [columnDirs, setColumnDirs] = useState<Array<{ uri: string; entries: FileEntry[] }>>([]);

  // Selection & preview
  const [selectedMap, setSelectedMap] = useState<Record<string, BrowsePassSelectedItem>>({});
  const [focusedEntry, setFocusedEntry] = useState<FileEntry | null>(null);
  const [previewThumbUrl, setPreviewThumbUrl] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<BrowseEstimateDto | null>(null);
  const [estimating, setEstimating] = useState(false);

  // New folder / Drag&Drop / Upload state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const selectedItems = useMemo(() => Object.values(selectedMap), [selectedMap]);

  const loadDir = useCallback(
    async (uri: string, hiddenFlag: boolean) => {
      setLoading(true);
      setErr(null);
      try {
        const cleanUri = normalizeToLocalUri(uri);
        const res = await api.listDir(cleanUri, hiddenFlag);
        const resolved = res.uri || cleanUri;
        setCurrentDir(resolved);
        setPathDraft(resolved);
        setParentUri(res.parent_uri || null);
        setEntries(res.entries || []);
        setColumnDirs([{ uri: resolved, entries: res.entries || [] }]);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setErr(msg);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    let mounted = true;
    api
      .browseQuickPlaces()
      .then((qp) => {
        if (!mounted) return;
        setQuickPlaces(qp);
        if (!initialUri || initialUri.trim() === "local:///") {
          const best = qp.quick_folders[0]?.uri || qp.volumes[0]?.uri;
          if (best) void loadDir(best, showHidden);
        }
      })
      .catch(() => {
        // fallback to listVolumes directly
      });
    void loadDir(initialUri || "local:///", showHidden);
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!focusedEntry || focusedEntry.is_dir || !isImageName(focusedEntry.name)) {
      setPreviewThumbUrl(null);
      return;
    }
    let cancelled = false;
    getRawFileUrl(focusedEntry.uri)
      .then((u) => {
        if (!cancelled) setPreviewThumbUrl(u);
      })
      .catch(() => {
        if (!cancelled) setPreviewThumbUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [focusedEntry]);

  useEffect(() => {
    const targetUris = selectedItems.filter((s) => !s.uploadedFile).map((s) => s.uri);
    if (targetUris.length === 0) {
      if (selectedItems.length > 0) {
        const total = selectedItems.reduce((a, b) => a + b.sizeBytes, 0);
        const speedMbps = transferTarget === "local" ? 350 : transferTarget === "cloud" ? 12 : 24;
        setEstimate({
          file_count: selectedItems.length,
          folder_count: 0,
          total_bytes: total,
          truncated: false,
          estimated_mbps: speedMbps,
          eta_seconds: total > 0 ? Math.max(1, Math.ceil(total / (speedMbps * 1_000_000))) : 0,
          recommended_mode: total <= 25 * 1024 * 1024 ? "inline_file" : "p2p_package",
        });
      } else {
        setEstimate(null);
      }
      return;
    }
    let cancelled = false;
    setEstimating(true);
    api
      .browseEstimate({ uris: targetUris, target: transferTarget })
      .then((res) => {
        if (cancelled) return;
        const upBytes = selectedItems
          .filter((s) => s.uploadedFile)
          .reduce((a, b) => a + b.sizeBytes, 0);
        const total = res.total_bytes + upBytes;
        setEstimate({
          ...res,
          file_count: res.file_count + selectedItems.filter((s) => s.uploadedFile).length,
          total_bytes: total,
        });
      })
      .catch(() => {
        if (!cancelled) setEstimate(null);
      })
      .finally(() => {
        if (!cancelled) setEstimating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedItems, transferTarget]);

  const runGlobalSearch = async (queryVal: string, scopeVal: "folder" | "local" | "all", kindVal: string) => {
    setSearching(true);
    setViewMode("search");
    try {
      const hits = await api.browseSearch({
        q: queryVal.trim(),
        scope: scopeVal,
        dir: currentDir,
        kind: kindVal,
        limit: 100,
      });
      setSearchHits(hits);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSearching(false);
    }
  };

  const canSelectKind = (isDir: boolean, name: string): boolean => {
    if (mode === "folder" && !isDir) return false;
    if (mode === "file" && isDir) return false;
    return matchesAcceptExtensions(name, isDir, acceptExtensions);
  };

  const toggleItemSelection = (item: BrowsePassSelectedItem) => {
    if (!canSelectKind(item.isDir, item.name)) return;
    setErr(null);
    setSelectedMap((prev) => {
      const exists = Boolean(prev[item.uri]);
      if (!multiple) {
        return exists ? {} : { [item.uri]: item };
      }
      if (exists) {
        const copy = { ...prev };
        delete copy[item.uri];
        return copy;
      }
      const nextCount = Object.keys(prev).length + 1;
      if (maxItems && nextCount > maxItems) {
        setErr(
          trf("Legfeljebb {0} elem jelölhető ki.", "At most {0} item(s) may be selected.", [
            String(maxItems),
          ])
        );
        return prev;
      }
      const curBytes = Object.values(prev).reduce((a, b) => a + b.sizeBytes, 0);
      if (maxTotalBytes && curBytes + item.sizeBytes > maxTotalBytes) {
        setErr(
          trf("Túllépi a maximális méretet ({0}).", "Exceeds maximum total size ({0}).", [
            formatBytesShort(maxTotalBytes),
          ])
        );
        return prev;
      }
      return { ...prev, [item.uri]: item };
    });
  };

  const handleBrowserFilesPicked = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (mode === "folder") {
      setErr(tr("Csak mappa választható ki.", "Only folders can be selected."));
      return;
    }
    for (const f of Array.from(files)) {
      if (!matchesAcceptExtensions(f.name, false, acceptExtensions)) continue;
      if (f.size > 25 * 1024 * 1024) {
        setErr(
          trf(
            "{0} nagyobb 25 MB-nál; tallózd ki helyből a P2P csomaghoz.",
            "{0} exceeds 25 MB; pick it from local drives for P2P transfer.",
            [f.name]
          )
        );
        continue;
      }
      try {
        const b64 = await fileToBase64(f);
        const pseudoUri = `upload://${Date.now()}_${f.name}`;
        toggleItemSelection({
          uri: pseudoUri,
          name: f.name,
          isDir: false,
          sizeBytes: f.size,
          uploadedFile: {
            name: f.name,
            mime: f.type || undefined,
            data_base64: b64,
          },
        });
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const handleMillerColumnOpen = async (colIndex: number, entry: FileEntry) => {
    setFocusedEntry(entry);
    if (!entry.is_dir) {
      toggleItemSelection({
        uri: entry.uri,
        name: entry.name,
        isDir: false,
        sizeBytes: entry.size || 0,
      });
      return;
    }
    try {
      const res = await api.listDir(entry.uri, showHidden);
      setCurrentDir(res.uri || entry.uri);
      setPathDraft(res.uri || entry.uri);
      setParentUri(res.parent_uri || null);
      setEntries(res.entries || []);
      setColumnDirs((prev) => [
        ...prev.slice(0, colIndex + 1),
        { uri: res.uri || entry.uri, entries: res.entries || [] },
      ]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const visibleEntries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (q && viewMode !== "search" && !e.name.toLowerCase().includes(q)) return false;
      if (mode === "folder" && !e.is_dir) return false;
      if (!matchesAcceptExtensions(e.name, e.is_dir, acceptExtensions)) return false;
      return true;
    });
  }, [entries, filterQuery, mode, acceptExtensions, viewMode]);

  const handleConfirm = () => {
    let itemsToReturn = selectedItems;
    if (itemsToReturn.length === 0 && (mode === "folder" || mode === "both")) {
      const name = currentDir.split("/").filter(Boolean).pop() || currentDir;
      itemsToReturn = [
        {
          uri: currentDir,
          name,
          isDir: true,
          sizeBytes: 0,
        },
      ];
    }
    if (itemsToReturn.length === 0) return;
    if (onSelectDetailed) {
      onSelectDetailed(itemsToReturn);
    }
    const formatted = itemsToReturn.map((it) =>
      returnFormat === "path" && !it.uploadedFile ? uriToOsPath(it.uri) : it.uri
    );
    if (multiple && onSelectMultiple) {
      onSelectMultiple(formatted);
    } else {
      onSelect(formatted[0]);
    }
    onClose();
  };

  const breadcrumbs = useMemo(() => splitBreadcrumbs(currentDir), [currentDir]);

  const modalTitle =
    title ||
    (mode === "file"
      ? tr("BrowsePass — Fájl kiválasztása", "BrowsePass — Select File(s)")
      : mode === "folder"
        ? tr("BrowsePass — Mappa kiválasztása", "BrowsePass — Select Folder")
        : tr("BrowsePass — Fájlok & Mappák csatolása", "BrowsePass — Attach Files & Folders"));

  return (
    <div
      className="bp-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`bp-modal${dragOver ? " bp-dragover" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void handleBrowserFilesPicked(e.dataTransfer?.files || null);
        }}
      >
        {/* Header */}
        <div className="bp-header">
          <div className="bp-title-row">
            <span className="bp-badge-ico">
              <FolderOpen size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {modalTitle}
              </div>
              <div className="muted-sm" style={{ fontSize: 11.5 }}>
                {tr(
                  "Win / Mac / Linux / Android útvonalak · több nézet · sebesség & időbecslés",
                  "Win / Mac / Linux / Android paths · multi-view · speed & ETA estimate"
                )}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {mode !== "folder" && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple={multiple}
                  accept={acceptExtensions?.join(",")}
                  style={{ display: "none" }}
                  onChange={(e) => void handleBrowserFilesPicked(e.target.files)}
                />
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() => fileInputRef.current?.click()}
                  title={tr("Feltöltés vagy mobil galéria / rendszerválasztó", "Upload or mobile gallery / system file picker")}
                >
                  <Upload size={13} /> {tr("Rendszer / Galéria", "System / Gallery")}
                </button>
              </>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Bezárás", "Close")}>
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Navigation + Path Bar + View Modes */}
        <div className="bp-toolbar">
          <button
            type="button"
            className="icon-btn"
            disabled={!parentUri || loading}
            onClick={() => parentUri && void loadDir(parentUri, showHidden)}
            title={tr("Szülőmappa", "Parent Folder")}
          >
            <ArrowUp size={15} />
          </button>

          <div className="bp-pathbar">
            {editingPath ? (
              <form
                style={{ display: "flex", flex: 1, gap: 4 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  setEditingPath(false);
                  void loadDir(pathDraft, showHidden);
                }}
              >
                <input
                  className="bp-path-input"
                  value={pathDraft}
                  autoFocus
                  onChange={(e) => setPathDraft(e.target.value)}
                  onBlur={() => setEditingPath(false)}
                  placeholder={tr("C:\\Users\\..., /Users/..., /storage/emulated/0/...", "C:\\Users\\..., /Users/..., /storage/emulated/0/...")}
                />
                <button type="submit" className="btn-xs primary">
                  {tr("Ugrás", "Go")}
                </button>
              </form>
            ) : (
              <>
                <div className="bp-crumbs" onDoubleClick={() => setEditingPath(true)}>
                  {breadcrumbs.map((c, idx) => (
                    <React.Fragment key={c.uri}>
                      {idx > 0 && <ChevronRight size={12} style={{ opacity: 0.45, flexShrink: 0 }} />}
                      <button
                        type="button"
                        className="bp-crumb-btn"
                        onClick={() => void loadDir(c.uri, showHidden)}
                      >
                        {c.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    setPathDraft(uriToOsPath(currentDir));
                    setEditingPath(true);
                  }}
                  title={tr("Útvonal kézi megadása (Win / Mac / Android / P2P)", "Edit path manually (Win / Mac / Android / P2P)")}
                >
                  {tr("Útvonal", "Path")}
                </button>
              </>
            )}
          </div>

          <div className="view-seg" style={{ display: "inline-flex", gap: 2 }}>
            <button
              type="button"
              className={`btn-xs${viewMode === "list" ? " primary" : ""}`}
              onClick={() => setViewMode("list")}
              title={tr("Lista nézet", "List View")}
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className={`btn-xs${viewMode === "grid" ? " primary" : ""}`}
              onClick={() => setViewMode("grid")}
              title={tr("Rács / Ikon nézet", "Grid / Icon View")}
            >
              <LayoutGrid size={13} />
            </button>
            <button
              type="button"
              className={`btn-xs${viewMode === "columns" ? " primary" : ""}`}
              onClick={() => setViewMode("columns")}
              title={tr("Oszlopos Finder nézet", "Miller Columns View")}
            >
              <Columns3 size={13} />
            </button>
          </div>

          {allowCreateFolder && (
            <button
              type="button"
              className="btn-xs"
              onClick={() => setCreatingFolder((v) => !v)}
              title={tr("Új mappa létrehozása", "New Folder")}
            >
              <FolderPlus size={14} />
            </button>
          )}
          <button
            type="button"
            className="btn-xs"
            onClick={() => {
              const next = !showHidden;
              setShowHidden(next);
              void loadDir(currentDir, next);
            }}
            title={showHidden ? tr("Rejtett fájlok elrejtése", "Hide hidden files") : tr("Rejtett fájlok mutatása", "Show hidden files")}
          >
            {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
          </button>
          <button
            type="button"
            className="btn-xs"
            onClick={() => void loadDir(currentDir, showHidden)}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
          </button>
        </div>

        {/* Multi-machine Intelligent Search Bar */}
        <form
          className="bp-searchbar"
          onSubmit={(e) => {
            e.preventDefault();
            void runGlobalSearch(filterQuery, searchScope, searchKind);
          }}
        >
          <Search size={14} style={{ opacity: 0.65 }} />
          <input
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={tr("Keresés névre az aktív mappában vagy az online gépeken…", "Search by name in current folder or across online machines…")}
            style={{ flex: "1 1 180px", minWidth: 0, fontSize: 12, padding: "4px 8px" }}
          />
          <select
            aria-label={tr("Keresés hatóköre", "Search scope")}
            value={searchScope}
            onChange={(e) => setSearchScope(e.target.value as "folder" | "local" | "all")}
            style={{ fontSize: 12, padding: "4px 6px" }}
          >
            <option value="folder">{tr("Ez a mappa", "This Folder")}</option>
            <option value="local">{tr("Ez a gép & meghajtók", "This Machine & Drives")}</option>
            {allowRemotePeers && (
              <option value="all">{tr("Minden online gép & katalógus", "All Online Machines & Catalog")}</option>
            )}
          </select>
          <select
            aria-label={tr("Fájltípus szűrő", "File type filter")}
            value={searchKind}
            onChange={(e) => setSearchKind(e.target.value)}
            style={{ fontSize: 12, padding: "4px 6px" }}
          >
            <option value="all">{tr("Minden típus", "All Types")}</option>
            <option value="image">{tr("Képek", "Images")}</option>
            <option value="doc">{tr("Dokumentumok", "Documents")}</option>
            <option value="video">{tr("Videók", "Videos")}</option>
            <option value="archive">{tr("Archívumok", "Archives")}</option>
            <option value="dir">{tr("Csak mappák", "Folders Only")}</option>
          </select>
          <button type="submit" className="btn-xs primary" disabled={searching}>
            {searching ? tr("Keresés…", "Searching…") : tr("Keresés", "Search")}
          </button>
          {viewMode === "search" && (
            <button type="button" className="btn-xs" onClick={() => setViewMode("list")}>
              {tr("Vissza a mappához", "Back to Folder")}
            </button>
          )}
        </form>

        {creatingFolder && (
          <form
            style={{ display: "flex", gap: 6, padding: "8px 14px", borderBottom: "1px solid var(--border)" }}
            onSubmit={async (e) => {
              e.preventDefault();
              const clean = newFolderName.trim();
              if (!clean) return;
              try {
                await api.mkdir(currentDir, clean);
                setNewFolderName("");
                setCreatingFolder(false);
                await loadDir(currentDir, showHidden);
              } catch (ex) {
                setErr(ex instanceof Error ? ex.message : String(ex));
              }
            }}
          >
            <input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={tr("Új mappa neve…", "New folder name…")}
              autoFocus
              style={{ flex: 1, fontSize: 12 }}
            />
            <button type="submit" className="btn-xs primary">
              {tr("Létrehozás", "Create")}
            </button>
          </form>
        )}

        {err && (
          <div style={{ padding: "6px 14px", fontSize: 12, color: "#dc2626", background: "rgba(220,38,38,0.08)" }}>
            {err}
          </div>
        )}

        {/* Main 3-Column Browser Area */}
        <div className="bp-body">
          {/* Left Places & Network Sidebar */}
          <aside className="bp-sidebar">
            {quickPlaces && quickPlaces.quick_folders.length > 0 && (
              <div className="bp-side-group">
                <div className="bp-side-title">{tr("Gyorshelyek", "Quick Places")}</div>
                {quickPlaces.quick_folders.map((qf) => (
                  <button
                    key={qf.id}
                    type="button"
                    className={`bp-side-item${currentDir === qf.uri ? " active" : ""}`}
                    onClick={() => {
                      setViewMode("list");
                      void loadDir(qf.uri, showHidden);
                    }}
                  >
                    <Home size={13} />
                    <span className="bp-side-label">{qf.label}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="bp-side-group">
              <div className="bp-side-title">{tr("Meghajtók", "Drives & Cloud")}</div>
              {(quickPlaces?.volumes || []).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`bp-side-item${currentDir.startsWith(v.uri) ? " active" : ""}`}
                  onClick={() => {
                    setViewMode("list");
                    void loadDir(v.uri, showHidden);
                  }}
                >
                  {v.is_removable ? (
                    <Usb size={13} />
                  ) : v.kind === "cloud_drive" ? (
                    <Cloud size={13} />
                  ) : (
                    <HardDrive size={13} />
                  )}
                  <span className="bp-side-label">{v.label}</span>
                </button>
              ))}
            </div>

            {allowRemotePeers && quickPlaces && (
              <div className="bp-side-group">
                <div className="bp-side-title">{tr("Online gépek & P2P", "Online Machines & P2P")}</div>
                {quickPlaces.machines
                  .filter((m) => !m.is_self)
                  .slice(0, 6)
                  .map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="bp-side-item"
                      disabled={!m.online}
                      title={`${m.name} (${m.os}) · ${m.transport} (~${m.estimated_mbps} MB/s)`}
                      onClick={() => void runGlobalSearch("", "all", "all")}
                    >
                      <Laptop size={13} />
                      <span className="bp-side-label">{m.name}</span>
                      <span style={{ fontSize: 10, opacity: 0.72 }}>
                        {m.online ? `~${m.estimated_mbps}` : tr("Off", "Off")}
                      </span>
                    </button>
                  ))}
                {quickPlaces.catalog_volumes
                  .filter((cv) => !cv.is_online)
                  .slice(0, 4)
                  .map((cv) => (
                    <button
                      key={cv.id}
                      type="button"
                      className="bp-side-item"
                      onClick={() => {
                        setViewMode("list");
                        void loadDir(`catalog://${cv.id}/`, showHidden);
                      }}
                    >
                      <Cloud size={13} />
                      <span className="bp-side-label">{cv.label}</span>
                    </button>
                  ))}
              </div>
            )}
          </aside>

          {/* Center Entries */}
          <div className="bp-main">
            {viewMode === "search" ? (
              searchHits.length === 0 ? (
                <div className="muted-sm" style={{ padding: 24, textAlign: "center" }}>
                  {searching ? tr("Keresés folyamatban…", "Searching…") : tr("Nincs találat.", "No matching files found.")}
                </div>
              ) : (
                searchHits.map((hit) => {
                  const sel = Boolean(selectedMap[hit.uri]);
                  const ok = canSelectKind(hit.is_dir, hit.name);
                  return (
                    <div
                      key={hit.uri}
                      className={`bp-list-row${sel ? " selected" : ""}`}
                      onClick={() => {
                        setFocusedEntry({
                          name: hit.name,
                          path: hit.local_uri,
                          uri: hit.uri,
                          is_dir: hit.is_dir,
                          is_archive: false,
                          size: hit.size,
                          extension: hit.extension,
                          modified_ms: hit.modified_ms,
                          readonly: false,
                          badges: {
                            redundancy: "unknown",
                            copy_count: 1,
                            has_cloud: hit.transport === "cloud",
                            has_ai_md: false,
                            has_par2: false,
                            is_offline: !hit.is_online,
                          },
                        });
                        if (ok) {
                          toggleItemSelection({
                            uri: hit.uri,
                            name: hit.name,
                            isDir: hit.is_dir,
                            sizeBytes: hit.size,
                          });
                        }
                      }}
                      onDoubleClick={() => {
                        if (hit.is_dir) {
                          setViewMode("list");
                          void loadDir(hit.uri, showHidden);
                        }
                      }}
                    >
                      <span>{sel ? <CheckSquare size={15} color="#2563eb" /> : <Square size={15} style={{ opacity: 0.45 }} />}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                        {entryKindIcon(hit.name, hit.is_dir)}
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {hit.name} <span className="muted-sm">· {hit.source_label}</span>
                        </span>
                      </span>
                      <span className="muted-sm">{hit.is_dir ? tr("<MAPPA>", "<DIR>") : formatBytesShort(hit.size)}</span>
                      <span className="muted-sm bp-list-col-hide-mobile">{hit.transport}</span>
                    </div>
                  );
                })
              )
            ) : viewMode === "columns" ? (
              <div className="bp-columns-wrap">
                {columnDirs.map((col, idx) => (
                  <div key={`${col.uri}_${idx}`} className="bp-miller-col">
                    {col.entries.map((ent) => {
                      const sel = Boolean(selectedMap[ent.uri]);
                      return (
                        <button
                          key={ent.uri}
                          type="button"
                          className={`bp-side-item${sel ? " active" : ""}`}
                          onClick={() => void handleMillerColumnOpen(idx, ent)}
                        >
                          {entryKindIcon(ent.name, ent.is_dir)}
                          <span className="bp-side-label">{ent.name}</span>
                          {ent.is_dir && <ChevronRight size={12} style={{ opacity: 0.5 }} />}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : visibleEntries.length === 0 ? (
              <div className="muted-sm" style={{ padding: 24, textAlign: "center" }}>
                {loading ? tr("Betöltés…", "Loading…") : tr("Üres mappa", "Empty folder")}
              </div>
            ) : viewMode === "grid" ? (
              <div className="bp-grid-wrap">
                {visibleEntries.map((ent) => {
                  const sel = Boolean(selectedMap[ent.uri]);
                  const ok = canSelectKind(ent.is_dir, ent.name);
                  return (
                    <div
                      key={ent.uri}
                      className={`bp-grid-card${sel ? " selected" : ""}`}
                      onClick={() => {
                        setFocusedEntry(ent);
                        if (ok) {
                          toggleItemSelection({
                            uri: ent.uri,
                            name: ent.name,
                            isDir: ent.is_dir,
                            sizeBytes: ent.size || 0,
                          });
                        }
                      }}
                      onDoubleClick={() => {
                        if (ent.is_dir) void loadDir(ent.uri, showHidden);
                      }}
                    >
                      {entryKindIcon(ent.name, ent.is_dir)}
                      <div style={{ wordBreak: "break-word", fontSize: 11.5 }}>{ent.name}</div>
                      <div className="muted-sm" style={{ fontSize: 10.5 }}>
                        {ent.is_dir ? tr("Mappa", "Folder") : formatBytesShort(ent.size)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              visibleEntries.map((ent) => {
                const sel = Boolean(selectedMap[ent.uri]);
                const ok = canSelectKind(ent.is_dir, ent.name);
                return (
                  <div
                    key={ent.uri}
                    className={`bp-list-row${sel ? " selected" : ""}`}
                    onClick={() => {
                      setFocusedEntry(ent);
                      if (ok) {
                        toggleItemSelection({
                          uri: ent.uri,
                          name: ent.name,
                          isDir: ent.is_dir,
                          sizeBytes: ent.size || 0,
                        });
                      } else if (ent.is_dir) {
                        void loadDir(ent.uri, showHidden);
                      }
                    }}
                    onDoubleClick={() => {
                      if (ent.is_dir) void loadDir(ent.uri, showHidden);
                    }}
                  >
                    <span
                      onClick={(e) => {
                        if (ok) {
                          e.stopPropagation();
                          toggleItemSelection({
                            uri: ent.uri,
                            name: ent.name,
                            isDir: ent.is_dir,
                            sizeBytes: ent.size || 0,
                          });
                        }
                      }}
                    >
                      {ok ? (
                        sel ? (
                          <CheckSquare size={15} color="#2563eb" />
                        ) : (
                          <Square size={15} style={{ opacity: 0.45 }} />
                        )
                      ) : (
                        <span style={{ width: 15, display: "inline-block" }} />
                      )}
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      {entryKindIcon(ent.name, ent.is_dir)}
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {ent.name}
                      </span>
                    </span>
                    <span className="muted-sm">
                      {ent.is_dir ? tr("<MAPPA>", "<DIR>") : formatBytesShort(ent.size)}
                    </span>
                    <span className="muted-sm bp-list-col-hide-mobile">
                      {ent.modified_ms ? new Date(ent.modified_ms).toLocaleDateString(bcp47) : "—"}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Right Preview & Speed / ETA Panel */}
          <aside className="bp-preview">
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>
              {tr("Előnézet & Átvitel", "Preview & Transfer")}
            </div>

            {focusedEntry ? (
              <div className="bp-eta-card">
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                  {entryKindIcon(focusedEntry.name, focusedEntry.is_dir)}
                  <span style={{ wordBreak: "break-word" }}>{focusedEntry.name}</span>
                </div>
                {previewThumbUrl && (
                  <img
                    src={previewThumbUrl}
                    alt={focusedEntry.name}
                    style={{ maxHeight: 130, borderRadius: 8, objectFit: "contain", background: "var(--bg)" }}
                  />
                )}
                <div className="muted-sm">
                  {focusedEntry.is_dir ? tr("Mappa (dupla katt: megnyitás)", "Folder (double-click to open)") : formatBytesShort(focusedEntry.size)}
                </div>
              </div>
            ) : (
              <div className="muted-sm">
                {tr("Jelölj ki egy fájlt vagy húzz be elemet bárhonnan.", "Select file(s) or drag & drop from explorer/Finder.")}
              </div>
            )}

            <div className="bp-eta-card">
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
                <Gauge size={14} color="#2563eb" />
                <span>{tr("Sebesség & Időbecslés", "Speed & Upload ETA")}</span>
              </div>
              {estimating ? (
                <div className="muted-sm">{tr("Méret számítása…", "Calculating size…")}</div>
              ) : estimate ? (
                <>
                  <div>
                    {trf("{0} fájl · {1} mappa", "{0} file(s) · {1} folder(s)", [
                      String(estimate.file_count),
                      String(estimate.folder_count),
                    ])}
                  </div>
                  <div style={{ fontWeight: 700 }}>
                    {formatBytesShort(estimate.total_bytes)}
                    {estimate.truncated ? "+" : ""}
                  </div>
                  <div className="muted-sm">
                    {trf("Becsült sebesség: ~{0} MB/s", "Estimated speed: ~{0} MB/s", [
                      String(estimate.estimated_mbps),
                    ])}
                  </div>
                  <div style={{ color: "#2563eb", fontWeight: 600 }}>
                    {trf("Becsült idő: {0}", "Estimated time: {0}", [
                      formatEtaDuration(estimate.eta_seconds),
                    ])}
                  </div>
                  <div className="muted-sm">
                    {estimate.recommended_mode === "inline_file"
                      ? tr("Mód: Közvetlen titkosított csatolmány", "Mode: Direct encrypted attachment")
                      : tr("Mód: Folytatható CopyPass / P2P csomag", "Mode: Resumable CopyPass / P2P package")}
                  </div>
                </>
              ) : (
                <div className="muted-sm">
                  {tr("Válassz fájlt vagy mappát az ETA számításhoz.", "Select a file or folder to calculate ETA.")}
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Footer with Selected Chips & Actions */}
        <div className="bp-footer">
          <div className="bp-selected-chips">
            {selectedItems.length === 0 ? (
              <span className="muted-sm" style={{ fontSize: 12 }}>
                {mode === "folder" || mode === "both"
                  ? trf("Aktív mappa: {0}", "Active folder: {0}", [uriToOsPath(currentDir)])
                  : tr("Még nincs kiválasztott fájl", "No files selected yet")}
              </span>
            ) : (
              selectedItems.map((it) => (
                <span key={it.uri} className="bp-chip">
                  {entryKindIcon(it.name, it.isDir)}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {it.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleItemSelection(it)}
                    style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex" }}
                    aria-label={tr("Eltávolítás", "Remove")}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))
            )}
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button type="button" className="btn-sm" onClick={onClose}>
              {tr("Mégse", "Cancel")}
            </button>
            <button
              type="button"
              className="btn-sm primary"
              disabled={selectedItems.length === 0 && mode === "file"}
              onClick={handleConfirm}
            >
              <Check size={14} />{" "}
              {selectedItems.length > 0
                ? trf("Csatolás / Kiválasztás ({0})", "Attach / Select ({0})", [
                    String(selectedItems.length),
                  ])
                : tr("Aktív mappa kiválasztása", "Select Active Folder")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
