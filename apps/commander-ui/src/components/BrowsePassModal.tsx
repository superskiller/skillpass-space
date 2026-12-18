import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckSquare,
  ChevronRight,
  Cloud,
  Columns3,
  Database,
  Download,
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
  Monitor,
  PanelRight,
  Pin,
  RefreshCw,
  Save,
  Search,
  Smartphone,
  Square,
  Star,
  Upload,
  Usb,
  X,
} from "lucide-react";
import { api, getBrowseThumbUrl, getRawFileUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  detectHostIsWindows,
  isForeignOsLocalUri,
  sanitizeSyncedLocalUriForHost,
} from "../utils/pathSanitize";
import type {
  BrowseEstimateDto,
  BrowseMachineDriveDto,
  BrowseMachineDto,
  BrowseQuickPlacesDto,
  BrowseSearchHitDto,
  FileEntry,
  UploadedTalkFileItem,
} from "../types/api";
import {
  type BrowseFavoriteFolder,
  folderLabelFromUri,
  formatBytesShort,
  formatEtaDuration,
  getParentLocalUri,
  loadBrowseFavorites,
  loadDefaultSaveDir,
  matchesAcceptExtensions,
  normalizeToLocalUri,
  saveBrowseFavorites,
  saveDefaultSaveDir,
  splitBreadcrumbs,
  toggleBrowseFavorite,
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
  mode?: "file" | "folder" | "both" | "save";
  multiple?: boolean;
  maxItems?: number;
  maxTotalBytes?: number;
  acceptExtensions?: string[];
  allowRemotePeers?: boolean;
  allowCreateFolder?: boolean;
  transferTarget?: "talkpass" | "copypass" | "cloud" | "local";
  returnFormat?: "uri" | "path";
  defaultFileName?: string;
  confirmLabel?: string;
  showInspectorDefault?: boolean;
  onSaveDestination?: (
    destDirUri: string,
    filename: string,
    overwrite: boolean
  ) => Promise<void> | void;
  onSelect: (value: string) => void;
  onSelectMultiple?: (values: string[]) => void;
  onSelectDetailed?: (items: BrowsePassSelectedItem[]) => void;
  onClose: () => void;
}

type BrowseViewMode = "list" | "grid" | "columns" | "search";
type SortColumn = "name" | "size" | "modified";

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

function quickFolderIcon(kind: string): React.ReactNode {
  switch (kind) {
    case "downloads":
      return <Download size={13} color="#0284c7" />;
    case "desktop":
      return <Monitor size={13} color="#2563eb" />;
    case "documents":
      return <FileText size={13} color="#0f766e" />;
    case "pictures":
      return <ImageIcon size={13} color="#7c3aed" />;
    case "sync":
      return <RefreshCw size={13} color="#16a34a" />;
    default:
      return <Home size={13} color="#2563eb" />;
  }
}

function machineOsIcon(os: string): React.ReactNode {
  const low = (os || "").toLowerCase();
  if (low.includes("android") || low.includes("ios") || low.includes("mobile")) {
    return <Smartphone size={13} />;
  }
  if (low.includes("win") || low.includes("linux")) {
    return <Monitor size={13} />;
  }
  return <Laptop size={13} />;
}

function isImageName(name: string): boolean {
  const ext = (name.split(".").pop() || "").toLowerCase();
  return ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"].includes(ext);
}

// Module-level L1 caches for instant BrowsePass opening & navigation (< 16 ms warm switch)
let bpQuickPlacesCache: { ts: number; data: BrowseQuickPlacesDto } | null = null;
const bpDirCache = new Map<string, { ts: number; uri: string; parent_uri: string | null; entries: FileEntry[] }>();
const BP_QP_TTL_MS = 30_000;
const BP_DIR_TTL_MS = 15_000;

const BrowseGridThumb: React.FC<{ uri: string; name: string; isDir: boolean }> = ({
  uri,
  name,
  isDir,
}) => {
  const [failed, setFailed] = useState(false);
  const canThumb = !isDir && isImageName(name) && uri.startsWith("local://");
  const thumbUrl = canThumb ? getBrowseThumbUrl(uri) : "";

  if (canThumb && thumbUrl && !failed) {
    return (
      <div className="bp-grid-thumb-box">
        <img
          src={thumbUrl}
          alt={name}
          className="bp-grid-thumb"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }
  return <div className="bp-grid-icon-box">{entryKindIcon(name, isDir)}</div>;
};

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
  defaultFileName,
  confirmLabel,
  showInspectorDefault,
  onSaveDestination,
  onSelect,
  onSelectMultiple,
  onSelectDetailed,
  onClose,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveInputRef = useRef<HTMLInputElement | null>(null);

  const [quickPlaces, setQuickPlaces] = useState<BrowseQuickPlacesDto | null>(() =>
    bpQuickPlacesCache && Date.now() - bpQuickPlacesCache.ts < BP_QP_TTL_MS
      ? bpQuickPlacesCache.data
      : null
  );
  const [selectedMachineId, setSelectedMachineId] = useState<string>("self");
  const [favorites, setFavorites] = useState<BrowseFavoriteFolder[]>(() => loadBrowseFavorites());
  const [pinnedSaveUri, setPinnedSaveUri] = useState<string | null>(() => loadDefaultSaveDir());

  const [currentDir, setCurrentDir] = useState<string>(() =>
    normalizeToLocalUri(initialUri || "local:///")
  );
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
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
  const [sortCol, setSortCol] = useState<SortColumn>("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [showInspector, setShowInspector] = useState<boolean>(
    showInspectorDefault ?? (mode !== "save" && mode !== "folder")
  );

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

  // Save mode state
  const [saveFileName, setSaveFileName] = useState<string>(defaultFileName || "dokumentum.md");
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [savingBusy, setSavingBusy] = useState(false);

  // New folder / Drag&Drop state
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [dragOver, setDragOver] = useState(false);

  const selectedItems = useMemo(() => Object.values(selectedMap), [selectedMap]);

  const loadDir = useCallback(
    async (uri: string, hiddenFlag: boolean, recordHistory = true) => {
      const cleanUri = normalizeToLocalUri(uri);
      const cacheKey = `${cleanUri}|${hiddenFlag ? "1" : "0"}`;
      const hit = bpDirCache.get(cacheKey);
      const hasFresh = Boolean(hit && Date.now() - hit.ts < BP_DIR_TTL_MS);
      if (hit) {
        setCurrentDir(hit.uri);
        setPathDraft(hit.uri);
        setParentUri(hit.parent_uri);
        setEntries(hit.entries);
        setColumnDirs([{ uri: hit.uri, entries: hit.entries }]);
        if (recordHistory) {
          setHistory((prev) => {
            const next = [...prev.slice(0, historyIdx + 1)];
            if (next[next.length - 1] !== hit.uri) next.push(hit.uri);
            const trimmed = next.slice(-30);
            setHistoryIdx(trimmed.length - 1);
            return trimmed;
          });
        }
        if (hasFresh) {
          setLoading(false);
          return;
        }
      } else {
        setLoading(true);
      }
      setErr(null);
      try {
        const res = await api.listDir(cleanUri, hiddenFlag);
        const resolved = res.uri || cleanUri;
        const nextParent = res.parent_uri || getParentLocalUri(resolved);
        const nextEntries = res.entries || [];
        bpDirCache.set(cacheKey, {
          ts: Date.now(),
          uri: resolved,
          parent_uri: nextParent,
          entries: nextEntries,
        });
        bpDirCache.set(`${resolved}|${hiddenFlag ? "1" : "0"}`, {
          ts: Date.now(),
          uri: resolved,
          parent_uri: nextParent,
          entries: nextEntries,
        });
        setCurrentDir(resolved);
        setPathDraft(resolved);
        setParentUri(nextParent);
        setEntries(nextEntries);
        setColumnDirs([{ uri: resolved, entries: nextEntries }]);
        if (recordHistory && !hit) {
          setHistory((prev) => {
            const next = [...prev.slice(0, historyIdx + 1)];
            if (next[next.length - 1] !== resolved) {
              next.push(resolved);
            }
            const trimmed = next.slice(-30);
            setHistoryIdx(trimmed.length - 1);
            return trimmed;
          });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setErr(msg);
      } finally {
        setLoading(false);
      }
    },
    [historyIdx]
  );

  useEffect(() => {
    let mounted = true;
    const hostWinGuess = detectHostIsWindows(bpQuickPlacesCache?.data.volumes || []);
    let initialLoadedUri = "";
    const loadQuickPlaces = (qp: BrowseQuickPlacesDto) => {
      if (!mounted) return;
      bpQuickPlacesCache = { ts: Date.now(), data: qp };
      setQuickPlaces(qp);
      const selfMachine = qp.machines.find((m) => m.is_self);
      if (selfMachine) setSelectedMachineId(selfMachine.id || "self");
      const hostIsWin = detectHostIsWindows(qp.volumes || []);
      const fallbackUri =
        (mode === "save" ? pinnedSaveUri || qp.default_save_uri : null) ||
        qp.quick_folders[0]?.uri ||
        qp.volumes[0]?.uri ||
        "local:///";
      const sanitizedInit = sanitizeSyncedLocalUriForHost(
        initialUri || fallbackUri,
        qp.quick_folders[0]?.uri || qp.volumes[0]?.uri || "local:///",
        qp.default_save_uri || qp.quick_folders[0]?.uri || "local:///",
        hostIsWin
      );
      if (sanitizedInit && normalizeToLocalUri(sanitizedInit) !== initialLoadedUri) {
        initialLoadedUri = normalizeToLocalUri(sanitizedInit);
        void loadDir(sanitizedInit, showHidden);
      }
    };

    if (bpQuickPlacesCache && Date.now() - bpQuickPlacesCache.ts < BP_QP_TTL_MS) {
      loadQuickPlaces(bpQuickPlacesCache.data);
    } else {
      const startUri = isForeignOsLocalUri(initialUri, hostWinGuess)
        ? pinnedSaveUri || "local:///"
        : initialUri || pinnedSaveUri || "local:///";
      initialLoadedUri = normalizeToLocalUri(startUri);
      void loadDir(startUri, showHidden);
      api
        .browseQuickPlaces()
        .then(loadQuickPlaces)
        .catch(() => {
          // ignore quick places failure
        });
    }
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (mode !== "save") return;
    const timer = window.setTimeout(() => {
      const el = saveInputRef.current;
      if (!el) return;
      el.focus();
      const val = el.value;
      const dot = val.lastIndexOf(".");
      if (dot > 0) {
        el.setSelectionRange(0, dot);
      } else {
        el.select();
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [mode]);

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
    if (mode === "save") {
      setEstimate(null);
      setEstimating(false);
      return;
    }
    const targetUris = selectedItems.filter((s) => !s.uploadedFile).map((s) => s.uri);
    const allFilesWithKnownSize =
      selectedItems.length > 0 && selectedItems.every((s) => !s.isDir);
    if (targetUris.length === 0 || allFilesWithKnownSize) {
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
      setEstimating(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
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
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, selectedItems, transferTarget]);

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
    if (mode === "save") return false;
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
    if (!files || files.length === 0 || mode === "save") return;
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
      if (mode === "save") {
        setSaveFileName(entry.name);
      } else {
        toggleItemSelection({
          uri: entry.uri,
          name: entry.name,
          isDir: false,
          sizeBytes: entry.size || 0,
        });
      }
      return;
    }
    try {
      const res = await api.listDir(entry.uri, showHidden);
      setCurrentDir(res.uri || entry.uri);
      setPathDraft(res.uri || entry.uri);
      setParentUri(res.parent_uri || getParentLocalUri(res.uri || entry.uri));
      setEntries(res.entries || []);
      setColumnDirs((prev) => [
        ...prev.slice(0, colIndex + 1),
        { uri: res.uri || entry.uri, entries: res.entries || [] },
      ]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const machinesList = useMemo<BrowseMachineDto[]>(() => {
    if (quickPlaces?.machines && quickPlaces.machines.length > 0) {
      return quickPlaces.machines;
    }
    const fallbackDrives: BrowseMachineDriveDto[] = (quickPlaces?.volumes || []).map((v) => ({
      id: v.id,
      label: v.label,
      uri: v.uri,
      kind: v.is_removable ? "removable" : "local",
      total_bytes: v.total_bytes,
      available_bytes: v.available_bytes,
      is_online: v.is_online,
      is_removable: v.is_removable,
    }));
    return [
      {
        id: "self",
        node_id: "self",
        name: tr("Ez a gép", "This Machine"),
        os: quickPlaces?.host_os || "local",
        online: true,
        is_self: true,
        transport: "local",
        estimated_mbps: 350,
        browse_uri: "local:///",
        drives: fallbackDrives,
      },
    ];
  }, [quickPlaces, tr]);

  const activeMachine = useMemo(
    () => machinesList.find((m) => m.id === selectedMachineId) || machinesList.find((m) => m.is_self) || machinesList[0],
    [machinesList, selectedMachineId]
  );

  const activeMachineDrives = useMemo<BrowseMachineDriveDto[]>(() => {
    if (activeMachine?.drives && activeMachine.drives.length > 0) {
      return activeMachine.drives;
    }
    if (activeMachine?.is_self) {
      return (quickPlaces?.volumes || []).map((v) => ({
        id: v.id,
        label: v.label,
        uri: v.uri,
        kind: v.is_removable ? "removable" : v.kind === "cloud_drive" ? "cloud" : "local",
        total_bytes: v.total_bytes,
        available_bytes: v.available_bytes,
        is_online: v.is_online,
        is_removable: v.is_removable,
      }));
    }
    return (quickPlaces?.catalog_volumes || []).map((cv) => ({
      id: cv.id,
      label: cv.label,
      uri: `catalog://${cv.id}/`,
      kind: cv.is_cloud ? "cloud" : "catalog",
      total_bytes: cv.total_bytes,
      available_bytes: cv.available_bytes,
      is_online: cv.is_online,
      is_removable: false,
    }));
  }, [activeMachine, quickPlaces]);

  const handleSelectMachine = (m: BrowseMachineDto) => {
    setSelectedMachineId(m.id);
    setViewMode("list");
    setErr(null);
    if (m.is_self) {
      const target =
        (!currentDir.startsWith("catalog://") && currentDir) ||
        quickPlaces?.quick_folders[0]?.uri ||
        m.drives?.[0]?.uri ||
        "local:///";
      void loadDir(target, showHidden);
      return;
    }
    const firstDrive = m.drives && m.drives[0];
    if (firstDrive) {
      void loadDir(firstDrive.uri, showHidden);
    } else {
      setErr(
        trf(
          "{0} géphez még nincs szinkronizált meghajtó-katalógus; indíts rajta DrivePass szkennelést.",
          "No synced drive catalog found for {0} yet; run a DrivePass scan on that machine.",
          [m.name]
        )
      );
    }
  };

  const visibleEntries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    const filtered = entries.filter((e) => {
      if (q && viewMode !== "search" && !e.name.toLowerCase().includes(q)) return false;
      if (mode === "folder" && !e.is_dir) return false;
      if (mode !== "save" && !matchesAcceptExtensions(e.name, e.is_dir, acceptExtensions)) return false;
      return true;
    });
    return filtered.sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      let cmp = 0;
      if (sortCol === "size") {
        cmp = (a.size || 0) - (b.size || 0);
      } else if (sortCol === "modified") {
        cmp = (a.modified_ms || 0) - (b.modified_ms || 0);
      } else {
        cmp = a.name.localeCompare(b.name, bcp47, { numeric: true, sensitivity: "base" });
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [entries, filterQuery, mode, acceptExtensions, viewMode, sortCol, sortAsc, bcp47]);

  const normalizedCurrent = useMemo(() => normalizeToLocalUri(currentDir), [currentDir]);
  const isCurrentFavorited = useMemo(
    () => favorites.some((f) => f.uri === normalizedCurrent),
    [favorites, normalizedCurrent]
  );

  const handleToggleSort = (col: SortColumn) => {
    if (sortCol === col) {
      setSortAsc((v) => !v);
    } else {
      setSortCol(col);
      setSortAsc(col === "name");
    }
  };

  const saveCollision = useMemo(() => {
    if (mode !== "save") return false;
    const clean = saveFileName.trim().toLowerCase();
    if (!clean) return false;
    return entries.some((e) => !e.is_dir && e.name.toLowerCase() === clean);
  }, [mode, saveFileName, entries]);

  const isCatalogReadOnly = currentDir.startsWith("catalog://");

  const handleConfirm = async () => {
    if (mode === "save") {
      if (isCatalogReadOnly) {
        setErr(
          tr(
            "A távoli katalógus csak böngészhető; válassz egy helyi vagy P2P Sync mappát a mentéshez.",
            "Remote catalog is read-only; pick a local or P2P Sync folder to save into."
          )
        );
        return;
      }
      const cleanName = saveFileName.trim();
      if (!cleanName) {
        setErr(tr("Adj meg egy fájlnevet a mentéshez.", "Enter a filename to save."));
        return;
      }
      if (onSaveDestination) {
        setSavingBusy(true);
        setErr(null);
        try {
          await onSaveDestination(currentDir, cleanName, overwriteExisting);
          onClose();
        } catch (ex) {
          setErr(ex instanceof Error ? ex.message : String(ex));
        } finally {
          setSavingBusy(false);
        }
        return;
      }
      onSelect(returnFormat === "path" ? uriToOsPath(currentDir) : currentDir);
      onClose();
      return;
    }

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
    (mode === "save"
      ? tr("BrowsePass — Mentés másként", "BrowsePass — Save As")
      : mode === "file"
        ? tr("BrowsePass — Fájl kiválasztása", "BrowsePass — Select File(s)")
        : mode === "folder"
          ? tr("BrowsePass — Mappa kiválasztása", "BrowsePass — Select Folder")
          : tr("BrowsePass — Fájlok & Mappák csatolása", "BrowsePass — Attach Files & Folders"));

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx >= 0 && historyIdx < history.length - 1;

  return (
    <div
      className="bp-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !savingBusy) onClose();
      }}
    >
      <div
        className={`bp-modal${dragOver ? " bp-dragover" : ""}`}
        onDragOver={(e) => {
          if (mode === "save") return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (mode === "save") return;
          e.preventDefault();
          setDragOver(false);
          void handleBrowserFilesPicked(e.dataTransfer?.files || null);
        }}
      >
        {/* Header */}
        <div className="bp-header">
          <div className="bp-title-row">
            <span className="bp-badge-ico">
              {mode === "save" ? <Save size={17} /> : <FolderOpen size={17} />}
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {modalTitle}
              </div>
              <div className="muted-sm" style={{ fontSize: 11.5 }}>
                {mode === "save"
                  ? tr(
                      "Válaszd ki a célmappát · Kedvencek & alapértelmezett mappa · Win / Mac / Android",
                      "Choose destination folder · Favorites & default folder · Win / Mac / Android"
                    )
                  : tr(
                      "Gépek közötti váltás · Kedvenc mappák · Több nézet · Sebesség & ETA",
                      "Machine switcher · Favorite folders · Multi-view · Speed & ETA"
                    )}
              </div>
            </div>
          </div>

          <div className="bp-header-actions">
            <form
              className="bp-inline-search"
              onSubmit={(e) => {
                e.preventDefault();
                void runGlobalSearch(filterQuery, searchScope, searchKind);
              }}
            >
              <Search size={13} style={{ opacity: 0.6, flexShrink: 0 }} />
              <input
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={tr("Szűrés vagy Enter: keresés…", "Filter or Enter: search…")}
                aria-label={tr("Keresés", "Search")}
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterQuery("");
                    if (viewMode === "search") setViewMode("list");
                  }}
                  style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex", opacity: 0.65 }}
                  aria-label={tr("Törlés", "Clear")}
                >
                  <X size={12} />
                </button>
              )}
            </form>

            {mode !== "folder" && mode !== "save" && (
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

            <button
              type="button"
              className={`btn-xs${showInspector ? " primary" : ""}`}
              onClick={() => setShowInspector((v) => !v)}
              title={tr("Előnézet & sebesség panel ki/be", "Toggle Preview & Speed Inspector")}
            >
              <PanelRight size={13} />
            </button>

            <button
              type="button"
              className="icon-btn"
              disabled={savingBusy}
              onClick={onClose}
              aria-label={tr("Bezárás", "Close")}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Dedicated Machine Switcher Strip */}
        {(allowRemotePeers || machinesList.length > 1) && (
          <div className="bp-machine-strip" role="tablist" aria-label={tr("Gépek váltása", "Switch Machine")}>
            <span className="bp-machine-strip-label">{tr("Gépek:", "Machines:")}</span>
            {machinesList.map((m) => {
              const isAct = activeMachine?.id === m.id;
              const driveCount = m.drives?.length ?? 0;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={isAct}
                  className={`bp-machine-pill${isAct ? " active" : ""}`}
                  onClick={() => handleSelectMachine(m)}
                  title={`${m.name} (${m.os}) · ${m.online ? m.transport : "offline"}`}
                >
                  <span className={`bp-dot ${m.online ? "online" : "offline"}`} />
                  {machineOsIcon(m.os)}
                  <span>{m.name}</span>
                  <span className="bp-machine-badge">
                    {m.is_self
                      ? tr("Helyi", "Local")
                      : m.online
                        ? `~${m.estimated_mbps} MB/s`
                        : tr("Offline", "Offline")}
                    {driveCount > 0 ? ` · ${driveCount}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Navigation + Path Bar + View Modes */}
        <div className="bp-toolbar">
          <button
            type="button"
            className="icon-btn"
            disabled={!canGoBack || loading}
            onClick={() => {
              if (!canGoBack) return;
              const targetIdx = historyIdx - 1;
              setHistoryIdx(targetIdx);
              void loadDir(history[targetIdx], showHidden, false);
            }}
            title={tr("Vissza", "Back")}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!canGoForward || loading}
            onClick={() => {
              if (!canGoForward) return;
              const targetIdx = historyIdx + 1;
              setHistoryIdx(targetIdx);
              void loadDir(history[targetIdx], showHidden, false);
            }}
            title={tr("Előre", "Forward")}
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!parentUri || loading}
            onClick={() => parentUri && void loadDir(parentUri, showHidden)}
            title={tr("Szülőmappa", "Parent Folder")}
          >
            <ArrowUp size={14} />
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
                    <React.Fragment key={`${c.uri}_${idx}`}>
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
                {!isCatalogReadOnly && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      const res = toggleBrowseFavorite(
                        currentDir,
                        folderLabelFromUri(currentDir),
                        activeMachine?.id
                      );
                      setFavorites(res.items);
                    }}
                    title={
                      isCurrentFavorited
                        ? tr("Eltávolítás a kedvenc mappákból", "Remove from favorite folders")
                        : tr("Aktuális mappa hozzáadása a kedvencekhez", "Add current folder to favorites")
                    }
                    style={{
                      color: isCurrentFavorited ? "#d97706" : undefined,
                    }}
                  >
                    <Star size={13} fill={isCurrentFavorited ? "#f59e0b" : "none"} />
                  </button>
                )}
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

          {allowCreateFolder && !isCatalogReadOnly && (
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
              void loadDir(currentDir, next, false);
            }}
            title={showHidden ? tr("Rejtett fájlok elrejtése", "Hide hidden files") : tr("Rejtett fájlok mutatása", "Show hidden files")}
          >
            {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
          </button>
          <button
            type="button"
            className="btn-xs"
            onClick={() => void loadDir(currentDir, showHidden, false)}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
          </button>
        </div>

        {/* Collapsible Search Options Bar when filtering/searching */}
        {(filterQuery.trim().length > 0 || viewMode === "search") && (
          <form
            className="bp-searchbar"
            onSubmit={(e) => {
              e.preventDefault();
              void runGlobalSearch(filterQuery, searchScope, searchKind);
            }}
          >
            <span className="muted-sm" style={{ fontSize: 11.5, fontWeight: 600 }}>
              {tr("Keresés hatóköre:", "Search scope:")}
            </span>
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
              {searching ? tr("Keresés…", "Searching…") : tr("Mélykeresés", "Deep Search")}
            </button>
            {viewMode === "search" && (
              <button type="button" className="btn-xs" onClick={() => setViewMode("list")}>
                {tr("Vissza a mappához", "Back to Folder")}
              </button>
            )}
          </form>
        )}

        {/* Remote Machine Status Banner */}
        {activeMachine && !activeMachine.is_self && (
          <div className="bp-remote-banner">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className={`bp-dot ${activeMachine.online ? "online" : "offline"}`} />
              <strong>{activeMachine.name}</strong>
              <span className="muted-sm">
                ({activeMachine.os}) · {activeMachine.online ? `${activeMachine.transport} ~${activeMachine.estimated_mbps} MB/s` : tr("Offline katalógus", "Offline catalog")}
              </span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn-xs"
                onClick={() => void runGlobalSearch(filterQuery, "all", "all")}
              >
                <Search size={12} /> {tr("Keresés minden gépen", "Search All Machines")}
              </button>
              <button
                type="button"
                className="btn-xs primary"
                onClick={() => {
                  const selfM = machinesList.find((m) => m.is_self);
                  if (selfM) handleSelectMachine(selfM);
                }}
              >
                <Home size={12} /> {tr("Vissza erre a gépre", "Back to This Machine")}
              </button>
            </div>
          </div>
        )}

        {creatingFolder && (
          <form
            style={{ display: "flex", gap: 6, padding: "8px 14px", borderBottom: "1px solid var(--border)" }}
            onSubmit={async (e) => {
              e.preventDefault();
              const clean = newFolderName.trim();
              if (!clean) return;
              try {
                const created = await api.mkdir(currentDir, clean);
                setNewFolderName("");
                setCreatingFolder(false);
                await loadDir(created?.uri || currentDir, showHidden);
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

        {/* Main Browser Body */}
        <div className={`bp-body${!showInspector ? " bp-no-preview" : ""}`}>
          {/* Left Favorites, Quick Places & Machine Drives Sidebar */}
          <aside className="bp-sidebar">
            {/* Favorite Folders */}
            <div className="bp-side-group">
              <div className="bp-side-head">
                <span className="bp-side-title">{tr("Kedvenc mappák", "Favorite Folders")}</span>
                {!isCatalogReadOnly && !isCurrentFavorited && (
                  <button
                    type="button"
                    className="bp-fav-mini-btn"
                    title={tr("Aktuális mappa hozzáadása", "Pin current folder")}
                    onClick={() => {
                      const res = toggleBrowseFavorite(
                        currentDir,
                        folderLabelFromUri(currentDir),
                        activeMachine?.id
                      );
                      setFavorites(res.items);
                    }}
                  >
                    <Star size={12} />
                  </button>
                )}
              </div>
              {favorites.length === 0 ? (
                <div className="muted-sm" style={{ padding: "2px 8px", fontSize: 11 }}>
                  {tr("Kattints a ★ ikonra mappák kitűzéséhez.", "Click ★ in the path bar to pin folders.")}
                </div>
              ) : (
                favorites.map((fav) => {
                  const isAct = normalizedCurrent === fav.uri;
                  const isPinnedDefault = pinnedSaveUri === fav.uri;
                  return (
                    <div key={fav.uri} className="bp-fav-row">
                      <button
                        type="button"
                        className={`bp-side-item${isAct ? " active" : ""}`}
                        onClick={() => {
                          setViewMode("list");
                          const selfM = machinesList.find((m) => m.is_self);
                          if (selfM && !fav.uri.startsWith("catalog://")) {
                            setSelectedMachineId(selfM.id);
                          }
                          void loadDir(fav.uri, showHidden);
                        }}
                        title={uriToOsPath(fav.uri)}
                      >
                        <Star size={12} color="#d97706" fill="#f59e0b" />
                        <span className="bp-side-label">{fav.label}</span>
                        {isPinnedDefault && (
                          <span style={{ fontSize: 9.5, color: "#2563eb", fontWeight: 700 }}>
                            {tr("Saját", "Default")}
                          </span>
                        )}
                      </button>
                      <div className="bp-fav-actions">
                        <button
                          type="button"
                          className={`bp-fav-mini-btn${isPinnedDefault ? " pinned" : ""}`}
                          title={
                            isPinnedDefault
                              ? tr("Alapértelmezett mentési mappa törlése", "Clear default save folder")
                              : tr("Beállítás saját mentési mappának", "Set as my default save folder")
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = isPinnedDefault ? null : fav.uri;
                            saveDefaultSaveDir(next);
                            setPinnedSaveUri(next);
                          }}
                        >
                          <Pin size={11} />
                        </button>
                        <button
                          type="button"
                          className="bp-fav-mini-btn"
                          title={tr("Eltávolítás a kedvencekből", "Remove favorite")}
                          onClick={(e) => {
                            e.stopPropagation();
                            const next = favorites.filter((x) => x.uri !== fav.uri);
                            saveBrowseFavorites(next);
                            setFavorites(next);
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Quick Places (Self Machine) */}
            {(!activeMachine || activeMachine.is_self) && quickPlaces && quickPlaces.quick_folders.length > 0 && (
              <div className="bp-side-group">
                <div className="bp-side-head">
                  <span className="bp-side-title">{tr("Gyorshelyek", "Quick Places")}</span>
                </div>
                {quickPlaces.quick_folders.map((qf) => {
                  const locLabel =
                    qf.kind === "home" || qf.label === "Home"
                      ? tr("Saját mappa", "Home")
                      : qf.kind === "desktop" || qf.label === "Desktop"
                        ? tr("Asztal", "Desktop")
                        : qf.kind === "downloads" || qf.label === "Downloads"
                          ? tr("Letöltések", "Downloads")
                          : qf.kind === "documents" || qf.label === "Documents"
                            ? tr("Dokumentumok", "Documents")
                            : qf.kind === "pictures" || qf.label === "Pictures"
                              ? tr("Képek", "Pictures")
                              : qf.label;
                  return (
                  <button
                    key={`${qf.id}_${qf.uri}`}
                    type="button"
                    className={`bp-side-item${normalizedCurrent === normalizeToLocalUri(qf.uri) ? " active" : ""}`}
                    onClick={() => {
                      setViewMode("list");
                      void loadDir(qf.uri, showHidden);
                    }}
                  >
                    {quickFolderIcon(qf.kind)}
                    <span className="bp-side-label">{locLabel}</span>
                  </button>
                  );
                })}
              </div>
            )}

            {/* Machine-Scoped Drives */}
            <div className="bp-side-group">
              <div className="bp-side-head">
                <span className="bp-side-title">
                  {activeMachine && !activeMachine.is_self
                    ? trf("{0} meghajtói", "{0} Drives", [activeMachine.name])
                    : tr("Meghajtók & Felhő", "Drives & Cloud")}
                </span>
              </div>
              {activeMachineDrives.length === 0 ? (
                <div className="muted-sm" style={{ padding: "2px 8px", fontSize: 11 }}>
                  {tr("Nincs elérhető kötet ezen a gépen.", "No volumes indexed on this machine.")}
                </div>
              ) : (
                activeMachineDrives.map((v) => {
                  const usedPct =
                    v.total_bytes > 0
                      ? Math.min(100, Math.max(2, Math.round(((v.total_bytes - v.available_bytes) / v.total_bytes) * 100)))
                      : 0;
                  return (
                    <button
                      key={`${v.id}_${v.uri}`}
                      type="button"
                      className={`bp-side-item${currentDir.startsWith(v.uri) ? " active" : ""}`}
                      onClick={() => {
                        setViewMode("list");
                        void loadDir(v.uri, showHidden);
                      }}
                    >
                      {v.is_removable ? (
                        <Usb size={13} color="#ea580c" />
                      ) : v.kind === "cloud" ? (
                        <Cloud size={13} color="#0284c7" />
                      ) : v.uri.startsWith("catalog://") ? (
                        <Database size={13} color="#7c3aed" />
                      ) : (
                        <HardDrive size={13} color="#2563eb" />
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                          <span className="bp-side-label">{v.label}</span>
                          {v.available_bytes > 0 && (
                            <span style={{ fontSize: 10, opacity: 0.72, flexShrink: 0 }}>
                              {formatBytesShort(v.available_bytes)}
                            </span>
                          )}
                        </div>
                        {v.total_bytes > 0 && (
                          <div className="bp-drive-bar">
                            <div className="bp-drive-bar-fill" style={{ width: `${usedPct}%` }} />
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Center Entries */}
          <div className="bp-main">
            {viewMode === "search" ? (
              searchHits.length === 0 ? (
                <div className="muted-sm" style={{ padding: 28, textAlign: "center" }}>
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
                        if (mode === "save") {
                          if (hit.is_dir && !hit.uri.startsWith("catalog://")) {
                            setViewMode("list");
                            void loadDir(hit.uri, showHidden);
                          } else if (!hit.is_dir) {
                            setSaveFileName(hit.name);
                          }
                        } else if (ok) {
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
                      <span>{ok ? (sel ? <CheckSquare size={15} color="#2563eb" /> : <Square size={15} style={{ opacity: 0.45 }} />) : null}</span>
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
              <div className="muted-sm" style={{ padding: 28, textAlign: "center" }}>
                {loading
                  ? tr("Betöltés…", "Loading…")
                  : mode === "save"
                    ? tr("Ebben a mappában még nincs almappa vagy fájl.", "No subfolders or files here yet.")
                    : tr("Üres mappa", "Empty folder")}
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
                        if (mode === "save") {
                          if (ent.is_dir) void loadDir(ent.uri, showHidden);
                          else setSaveFileName(ent.name);
                        } else if (ok) {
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
                      <BrowseGridThumb uri={ent.uri} name={ent.name} isDir={ent.is_dir} />
                      <div style={{ wordBreak: "break-word", fontSize: 11.5 }}>{ent.name}</div>
                      <div className="muted-sm" style={{ fontSize: 10.5 }}>
                        {ent.is_dir ? tr("Mappa", "Folder") : formatBytesShort(ent.size)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="bp-list-header">
                  <span />
                  <button
                    type="button"
                    className={`bp-sort-btn${sortCol === "name" ? " active" : ""}`}
                    onClick={() => handleToggleSort("name")}
                  >
                    <span>{tr("Név", "Name")}</span>
                    {sortCol === "name" && (sortAsc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                  <button
                    type="button"
                    className={`bp-sort-btn${sortCol === "size" ? " active" : ""}`}
                    onClick={() => handleToggleSort("size")}
                  >
                    <span>{tr("Méret", "Size")}</span>
                    {sortCol === "size" && (sortAsc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                  <button
                    type="button"
                    className={`bp-sort-btn bp-list-col-hide-mobile${sortCol === "modified" ? " active" : ""}`}
                    onClick={() => handleToggleSort("modified")}
                  >
                    <span>{tr("Módosítva", "Modified")}</span>
                    {sortCol === "modified" && (sortAsc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                </div>
                {visibleEntries.map((ent) => {
                  const sel = Boolean(selectedMap[ent.uri]);
                  const ok = canSelectKind(ent.is_dir, ent.name);
                  return (
                    <div
                      key={ent.uri}
                      className={`bp-list-row${sel ? " selected" : ""}`}
                      onClick={() => {
                        setFocusedEntry(ent);
                        if (mode === "save") {
                          if (ent.is_dir) {
                            void loadDir(ent.uri, showHidden);
                          } else {
                            setSaveFileName(ent.name);
                          }
                          return;
                        }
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
                })}
              </>
            )}
          </div>

          {/* Right Collapsible Preview & Speed / ETA Panel */}
          {showInspector && (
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
                    {focusedEntry.is_dir
                      ? tr("Mappa (dupla katt: megnyitás)", "Folder (double-click to open)")
                      : formatBytesShort(focusedEntry.size)}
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
          )}
        </div>

        {/* Footer: Save As Bar or Picker Chips */}
        <div className="bp-footer">
          {mode === "save" ? (
            <>
              <div className="bp-save-bar">
                <div className="bp-save-input-row">
                  <label htmlFor="bp-save-filename-input" style={{ fontSize: 12, fontWeight: 600 }}>
                    {tr("Fájlnév:", "Filename:")}
                  </label>
                  <input
                    id="bp-save-filename-input"
                    ref={saveInputRef}
                    className="bp-save-filename"
                    value={saveFileName}
                    onChange={(e) => setSaveFileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !savingBusy) {
                        e.preventDefault();
                        void handleConfirm();
                      }
                    }}
                  />
                  {saveCollision && (
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "#d97706", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={overwriteExisting}
                        onChange={(e) => setOverwriteExisting(e.target.checked)}
                      />
                      {tr("Már létezik — felülírás", "Exists — overwrite")}
                    </label>
                  )}
                </div>
                <div className="muted-sm" style={{ fontSize: 11, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {isCatalogReadOnly
                    ? tr(
                        "Figyelem: távoli katalógus csak olvasásra — válassz helyi vagy P2P Sync mappát.",
                        "Note: remote catalog is read-only — select a local or P2P Sync folder."
                      )
                    : trf("Célmappa: {0}", "Target folder: {0}", [uriToOsPath(currentDir)])}
                </div>
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button type="button" className="btn-sm" disabled={savingBusy} onClick={onClose}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={savingBusy || !saveFileName.trim() || isCatalogReadOnly}
                  onClick={() => void handleConfirm()}
                >
                  <Save size={14} />{" "}
                  {savingBusy
                    ? tr("Mentés…", "Saving…")
                    : confirmLabel || tr("Mentés ide", "Save Here")}
                </button>
              </div>
            </>
          ) : (
            <>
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

              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {!showInspector && estimate && (
                  <span className="muted-sm" style={{ fontSize: 11.5 }}>
                    {formatBytesShort(estimate.total_bytes)} · {formatEtaDuration(estimate.eta_seconds)}
                  </span>
                )}
                <button type="button" className="btn-sm" onClick={onClose}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={selectedItems.length === 0 && mode === "file"}
                  onClick={() => void handleConfirm()}
                >
                  <Check size={14} />{" "}
                  {selectedItems.length > 0
                    ? trf("Csatolás / Kiválasztás ({0})", "Attach / Select ({0})", [
                        String(selectedItems.length),
                      ])
                    : confirmLabel || tr("Aktív mappa kiválasztása", "Select Active Folder")}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
