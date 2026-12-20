import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  ArrowUp,
  Check,
  ChevronRight,
  Cloud,
  Database,
  File as FileIcon,
  Folder,
  HardDrive,
  Laptop,
  LayoutGrid,
  List,
  MoreVertical,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Usb,
  X,
} from "lucide-react";
import { getRawFileUrl, requestAndroidStoragePermission } from "../api/client";
import type {
  CatalogVolumeDto,
  FileEntry,
  HotlistItem,
  RedundancyLevel,
  VolumeInfo,
} from "../types/api";
import { useI18n } from "../i18n/I18nContext";
import { fmtShortcut } from "../utils/platform";
import { applyPaneClickSelection } from "../utils/selectionHelpers";

export type FileViewMode = "list" | "compact" | "grid";

const IMAGE_THUMB_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);

const GridThumbPreview: React.FC<{ uri: string; name: string }> = ({ uri, name }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getRawFileUrl(uri)
      .then((u) => {
        if (alive) setUrl(u);
      })
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, [uri]);
  if (!url) return <FileIcon size={28} className="ico-file" />;
  return <img src={url} alt={name} className="pane-grid-thumb" loading="lazy" />;
};

export interface PaneTab {
  id: string;
  title: string;
  uri: string;
}

export interface FilePaneMeshDevice {
  key: string;
  name: string;
  isSelf: boolean;
  online: boolean;
  connectionKind: string;
  rttMs?: number | null;
  drives: {
    id: string;
    label: string;
    uri: string;
    freeBytes?: number;
    totalBytes?: number;
    isOnline: boolean;
  }[];
}

interface FilePaneProps {
  side: "left" | "right";
  active: boolean;
  onActivate: () => void;
  volumes: VolumeInfo[];
  catalogVolumes?: CatalogVolumeDto[];
  meshDevices?: FilePaneMeshDevice[];
  tabs: PaneTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onNewTab: () => void;
  onCloseTab: (tabId: string) => void;
  onCopyTabToOther?: (tab: PaneTab) => void;
  viewMode?: FileViewMode;
  onChangeViewMode?: (m: FileViewMode) => void;
  currentUri: string;
  parentUri?: string | null;
  entries: FileEntry[];
  loading: boolean;
  error?: string | null;
  cursorIndex: number;
  selectedUris: Set<string>;
  onCursorChange: (idx: number) => void;
  onToggleSelect: (uri: string) => void;
  onSelectionChange?: (next: Set<string>) => void;
  onNavigate: (uri: string) => void;
  onOpenFile?: (entry: FileEntry) => void;
  onRefresh: () => void;
  onRefreshVolumes?: () => void;
  refreshingVolumes?: boolean;
  onDropFromOtherPane: (sourceUris: string[], destDirUri: string) => void;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  hotlist?: HotlistItem[];
  isStarred?: boolean;
  onToggleStar?: () => void;
  onContextMenuEntry?: (e: React.MouseEvent, entry: FileEntry | null) => void;
  isMobile?: boolean;
  oppositeTitle?: string;
  onToggleSide?: () => void;
}

export function fmtBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function fmtDate(ms: number, bcp47: string): string {
  if (!ms) return "—";
  const d = new Date(ms);
  return d.toLocaleString(bcp47 || "en-US", {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function redundancyDot(
  level: RedundancyLevel,
  copyCount: number,
  t: (k: any) => string
) {
  switch (level) {
    case "green_three_plus":
      return (
        <span className="rdot green" title={`${t("badge.green")} (${copyCount})`} />
      );
    case "yellow_two_copies":
      return (
        <span className="rdot yellow" title={`${t("badge.yellow")} (${copyCount})`} />
      );
    case "red_one_copy":
      return <span className="rdot red" title={t("badge.red")} />;
    default:
      return <span className="rdot unknown" title={t("badge.unknown")} />;
  }
}

function archiveUriFor(localPath: string): string {
  const norm = localPath.replace(/\\/g, "/");
  return `archive://${norm}!/`;
}

export const FilePane: React.FC<FilePaneProps> = ({
  side,
  active,
  onActivate,
  volumes,
  catalogVolumes = [],
  meshDevices,
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onCopyTabToOther,
  viewMode = "list",
  onChangeViewMode,
  currentUri,
  parentUri,
  entries,
  loading,
  error,
  cursorIndex,
  selectedUris,
  onCursorChange,
  onToggleSelect,
  onSelectionChange,
  onNavigate,
  onOpenFile,
  onRefresh,
  onRefreshVolumes,
  refreshingVolumes = false,
  onDropFromOtherPane,
  canBack = false,
  canForward = false,
  onBack,
  onForward,
  hotlist = [],
  isStarred = false,
  onToggleStar,
  onContextMenuEntry,
  isMobile = false,
  oppositeTitle,
  onToggleSide,
}) => {
  const { bcp47, t, tr, trf } = useI18n();
  const [filterText, setFilterText] = useState("");
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(currentUri);
  const [dragOver, setDragOver] = useState(false);
  const [hotlistOpen, setHotlistOpen] = useState(false);
  const [meshPickerOpen, setMeshPickerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const parentRef = useRef<HTMLDivElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number | null>(null);

  useEffect(() => {
    anchorRef.current = null;
  }, [currentUri]);

  const effectiveMeshDevices = useMemo<FilePaneMeshDevice[]>(() => {
    if (meshDevices && meshDevices.length > 0) return meshDevices;
    const localDrives = volumes.map((v) => ({
      id: v.id,
      label: v.label,
      uri: v.uri,
      freeBytes: v.available_bytes,
      totalBytes: v.total_bytes,
      isOnline: true,
    }));
    const catDrives = catalogVolumes.map((cv) => ({
      id: cv.id,
      label: cv.label,
      uri: `catalog://${cv.id}/`,
      freeBytes: cv.available_bytes,
      totalBytes: cv.total_bytes,
      isOnline: cv.is_online,
    }));
    return [
      {
        key: "self",
        name: tr("Ez a gép", "This Machine"),
        isSelf: true,
        online: true,
        connectionKind: "local",
        drives: [...localDrives, ...catDrives],
      },
    ];
  }, [meshDevices, volumes, catalogVolumes, tr]);

  const onlineMachinesCount = useMemo(
    () => effectiveMeshDevices.filter((m) => m.online).length,
    [effectiveMeshDevices]
  );

  const renderMachinePicker = () => (
    <div className="fp-mesh-picker-wrap">
      <button
        type="button"
        className={`drive-pill ${meshPickerOpen ? "active" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          setMeshPickerOpen((v) => !v);
        }}
        title={tr("Válassz gépet és meghajtót ebbe a panelbe", "Pick a machine and drive for this pane")}
      >
        <Laptop size={13} />
        <span>{trf("Gépek ({0})", "Machines ({0})", [onlineMachinesCount])}</span>
      </button>
      {meshPickerOpen && (
        <div
          className="fp-mesh-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 12.5 }}>
              {tr("Gépek és meghajtók", "Machines & Drives")}
            </strong>
            <button
              type="button"
              className="btn-xs"
              onClick={() => setMeshPickerOpen(false)}
              aria-label={tr("Bezárás", "Close")}
            >
              <X size={12} />
            </button>
          </div>
          {effectiveMeshDevices.map((m) => (
            <div key={m.key}>
              <div className="fp-mesh-machine-head">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <span className={`rdot ${m.online ? "green" : "red"}`} />
                  <span>{m.name}</span>
                  {m.isSelf && (
                    <span className="pill-badge ok" style={{ fontSize: 10 }}>
                      {tr("Helyi", "Local")}
                    </span>
                  )}
                </span>
                <span className="muted-sm">
                  {m.online
                    ? m.rttMs != null
                      ? `${m.connectionKind || "LAN"} · ${m.rttMs} ms`
                      : m.connectionKind || "Online"
                    : tr("Offline", "Offline")}
                </span>
              </div>
              {m.drives.length === 0 ? (
                <div className="muted-sm" style={{ padding: "2px 6px 6px" }}>
                  {tr("Nincs megosztott kötet", "No shared volumes")}
                </div>
              ) : (
                m.drives.map((d) => (
                  <button
                    key={`${m.key}-${d.id}`}
                    type="button"
                    className={`fp-mesh-drive-btn ${currentUri.startsWith(d.uri) ? "active" : ""}`}
                    onClick={() => {
                      setMeshPickerOpen(false);
                      onNavigate(d.uri);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      {d.uri.startsWith("catalog://") ? <Database size={12} /> : <HardDrive size={12} />}
                      <span className="truncate">{d.label}</span>
                    </span>
                    <span className="muted-sm">
                      {d.totalBytes && d.freeBytes != null
                        ? fmtBytes(d.freeBytes)
                        : d.isOnline
                          ? tr("Online", "Online")
                          : tr("Katalógus", "Catalog")}
                    </span>
                  </button>
                ))
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  useEffect(() => {
    if (crumbsRef.current) {
      crumbsRef.current.scrollLeft = crumbsRef.current.scrollWidth;
    }
  }, [currentUri]);

  const filtered = useMemo(() => {
    const raw = filterText.trim();
    if (!raw) return entries;
    if (raw.startsWith("/") && raw.length > 1) {
      const pattern = raw.endsWith("/") && raw.length > 2 ? raw.slice(1, -1) : raw.slice(1);
      try {
        const re = new RegExp(pattern, "i");
        return entries.filter((e) => re.test(e.name));
      } catch {
        // Fallback to plain substring match while typing incomplete regex
      }
    }
    const q = raw.toLowerCase();
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, filterText]);

  const breadcrumbs = useMemo(() => {
    if (!currentUri.startsWith("local://")) return null;
    const rawPath = currentUri.slice("local://".length);
    const matchedVol = volumes
      .filter((v) => v.mount_path && v.mount_path !== "/" && (rawPath === v.mount_path || rawPath.startsWith(`${v.mount_path}/`)))
      .sort((a, b) => b.mount_path.length - a.mount_path.length)[0];

    if (matchedVol) {
      const rest = rawPath.slice(matchedVol.mount_path.length).split("/").filter(Boolean);
      const out: { label: string; uri: string }[] = [
        { label: matchedVol.label, uri: matchedVol.uri },
      ];
      let acc = matchedVol.mount_path;
      for (const seg of rest) {
        acc = `${acc.replace(/\/+$/, "")}/${seg}`;
        out.push({ label: seg, uri: `local://${acc}` });
      }
      return out;
    }

    if (rawPath === "/storage/emulated/0" || rawPath.startsWith("/storage/emulated/0/")) {
      const rest = rawPath.slice("/storage/emulated/0".length).split("/").filter(Boolean);
      const out: { label: string; uri: string }[] = [
        { label: tr("Belső tárhely", "Internal Storage"), uri: "local:///storage/emulated/0" },
      ];
      let acc = "/storage/emulated/0";
      for (const seg of rest) {
        acc += `/${seg}`;
        out.push({ label: seg, uri: `local://${acc}` });
      }
      return out;
    }

    const parts = rawPath.split("/").filter(Boolean);
    const out: { label: string; uri: string }[] = [{ label: "/", uri: "local:///" }];
    let acc = "";
    for (const seg of parts) {
      acc += `/${seg}`;
      out.push({ label: seg, uri: `local://${acc}` });
    }
    return out;
  }, [currentUri, volumes]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => (isMobile ? 54 : viewMode === "compact" ? 24 : 31),
    overscan: 16,
  });

  const openEntry = (entry: FileEntry) => {
    if (entry.is_dir) {
      onNavigate(entry.uri);
    } else if (entry.is_archive) {
      onNavigate(archiveUriFor(entry.path));
    } else if (onOpenFile) {
      onOpenFile(entry);
    }
  };

  return (
    <section
      className={`pane ${active ? "pane-active" : ""} ${dragOver ? "pane-drop" : ""}`}
      onMouseDown={onActivate}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const raw = e.dataTransfer.getData("application/x-filepass-uris");
        const sourceSide = e.dataTransfer.getData("application/x-filepass-side");
        if (raw && sourceSide !== side) {
          try {
            const uris = JSON.parse(raw) as string[];
            if (uris.length > 0) {
              onDropFromOtherPane(uris, currentUri);
            }
          } catch {
            // ignore
          }
        }
      }}
    >
      {isMobile ? (
        <>
          <div className="mobile-file-nav">
            <button
              type="button"
              className="icon-btn"
              disabled={!parentUri}
              onClick={() => parentUri && onNavigate(parentUri)}
              title={t("pane.parent")}
              aria-label={t("pane.parent")}
            >
              <ArrowUp size={15} />
            </button>
            <div className="mobile-file-crumb" title={currentUri}>
              <button
                type="button"
                className="crumb-btn"
                onClick={() => {
                  setPathDraft(currentUri);
                  setEditingPath(true);
                  setMobileToolsOpen(true);
                }}
              >
                {breadcrumbs && breadcrumbs.length > 0
                  ? breadcrumbs[breadcrumbs.length - 1].label
                  : currentUri}
              </button>
            </div>
            {onToggleSide && (
              <button
                type="button"
                className="mobile-file-pane-btn"
                onClick={onToggleSide}
                title={trf("Panelváltás → {0}", "Switch panel → {0}", [oppositeTitle || ""])}
              >
                <span>{side === "left" ? "1" : "2"}</span>
                <ArrowRightLeft size={12} />
                <span>{side === "left" ? "2" : "1"}</span>
              </button>
            )}
            <button
              type="button"
              className={`icon-btn ${mobileSearchOpen || filterText ? "starred" : ""}`}
              onClick={() => setMobileSearchOpen((o) => !o)}
              title={t("pane.filter")}
              aria-label={t("pane.filter")}
            >
              <Search size={15} />
            </button>
            <button
              type="button"
              className={`icon-btn ${mobileToolsOpen ? "starred" : ""}`}
              onClick={() => setMobileToolsOpen((o) => !o)}
              title={tr("Bővebb eszközök (meghajtók, fülek, nézet)", "More tools (drives, tabs, view)")}
              aria-label={tr("Bővebb", "More")}
            >
              <SlidersHorizontal size={15} />
            </button>
          </div>

          {(mobileSearchOpen || Boolean(filterText)) && (
            <div className="mobile-file-search-row">
              <input
                type="search"
                className="filter-input"
                placeholder={t("pane.filter")}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                autoFocus={mobileSearchOpen && !filterText}
              />
              {filterText && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setFilterText("");
                    setMobileSearchOpen(false);
                  }}
                  aria-label="Clear"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}

          {mobileToolsOpen && (
            <div className="mobile-file-tools-drawer">
              <div className="drive-bar sp-scroll-fade-x">
                {renderMachinePicker()}
                {onRefreshVolumes && (
                  <button
                    type="button"
                    className="drive-pill drive-refresh-btn"
                    onClick={onRefreshVolumes}
                    disabled={refreshingVolumes}
                    title={tr("Külső meghajtók keresése / frissítése", "Refresh external drives")}
                  >
                    <RefreshCw size={13} className={refreshingVolumes ? "spin" : ""} />
                  </button>
                )}
                {volumes.map((v) => {
                  const isCurrent = currentUri.startsWith(v.uri);
                  return (
                    <button
                      key={v.id}
                      className={`drive-pill ${isCurrent ? "active" : ""}`}
                      onClick={() => onNavigate(v.uri)}
                    >
                      {v.kind === "peer_drive" ? (
                        <RefreshCw size={12} className="badge-share-ico" />
                      ) : v.is_removable ? (
                        <Usb size={13} />
                      ) : (
                        <HardDrive size={13} />
                      )}
                      <span>{v.label}</span>
                      {v.total_bytes > 0 && (
                        <span className="drive-free">{fmtBytes(v.available_bytes)}</span>
                      )}
                    </button>
                  );
                })}
                {catalogVolumes.map((cv) => {
                  const catUri = `catalog://${cv.id}/`;
                  const isCurrent = currentUri.startsWith(catUri);
                  return (
                    <button
                      key={`cat-${cv.id}`}
                      className={`drive-pill ${isCurrent ? "active" : ""}`}
                      onClick={() => onNavigate(catUri)}
                    >
                      <Database size={12} />
                      <span>{cv.label}</span>
                      {!cv.is_online && <span className="drive-free">{tr("offline", "offline")}</span>}
                    </button>
                  );
                })}
              </div>

              <div className="pane-tabs">
                {tabs.map((tItem) => (
                  <div
                    key={tItem.id}
                    className={`pane-tab ${tItem.id === activeTabId ? "active" : ""}`}
                    onClick={() => onSelectTab(tItem.id)}
                    title={tItem.uri}
                  >
                    <span className="pane-tab-title">{tItem.title}</span>
                    {tabs.length > 1 && (
                      <button
                        className="pane-tab-close"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(tItem.id);
                        }}
                        aria-label={t("pane.tab.close")}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                ))}
                <button className="pane-tab-add" onClick={onNewTab} title={t("pane.tab.new")}>
                  <Plus size={13} />
                </button>
                {onCopyTabToOther && (() => {
                  const activeTab = tabs.find((tb) => tb.id === activeTabId) || tabs[0];
                  return activeTab ? (
                    <button
                      className="pane-tab-add"
                      onClick={() => onCopyTabToOther(activeTab)}
                      title={tr("Aktuális fül másolása a másik panelre", "Copy tab to other pane")}
                    >
                      <ArrowRightLeft size={12} />
                    </button>
                  ) : null;
                })()}
              </div>

              <div className="path-bar">
                {onBack && (
                  <button className="icon-btn" disabled={!canBack} onClick={onBack} title="Back">
                    <ArrowLeft size={13} />
                  </button>
                )}
                {onForward && (
                  <button className="icon-btn" disabled={!canForward} onClick={onForward} title="Forward">
                    <ArrowRight size={13} />
                  </button>
                )}
                {editingPath ? (
                  <input
                    className="path-input"
                    value={pathDraft}
                    autoFocus
                    onChange={(e) => setPathDraft(e.target.value)}
                    onBlur={() => setEditingPath(false)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") {
                        setEditingPath(false);
                        if (pathDraft.trim()) onNavigate(pathDraft.trim());
                      } else if (e.key === "Escape") {
                        setEditingPath(false);
                      }
                    }}
                  />
                ) : (
                  <div
                    className="path-display"
                    onClick={() => {
                      setPathDraft(currentUri);
                      setEditingPath(true);
                    }}
                  >
                    <ChevronRight size={13} className="muted-ico" />
                    <span>{currentUri}</span>
                  </div>
                )}
                {onToggleStar && (
                  <button
                    className={`icon-btn ${isStarred ? "starred" : ""}`}
                    onClick={onToggleStar}
                    title="Hotlist"
                  >
                    <Star size={13} fill={isStarred ? "currentColor" : "none"} />
                  </button>
                )}
                {onChangeViewMode && (
                  <div className="view-mode-group">
                    <button
                      type="button"
                      className={`icon-btn ${viewMode === "list" ? "starred" : ""}`}
                      onClick={() => onChangeViewMode("list")}
                    >
                      <List size={13} />
                    </button>
                    <button
                      type="button"
                      className={`icon-btn ${viewMode === "compact" ? "starred" : ""}`}
                      onClick={() => onChangeViewMode("compact")}
                    >
                      <Rows3 size={13} />
                    </button>
                    <button
                      type="button"
                      className={`icon-btn ${viewMode === "grid" ? "starred" : ""}`}
                      onClick={() => onChangeViewMode("grid")}
                    >
                      <LayoutGrid size={13} />
                    </button>
                  </div>
                )}
                <button className="icon-btn path-bar-refresh" onClick={onRefresh} title={t("pane.refresh")}>
                  <RefreshCw size={14} className={loading ? "spin" : ""} />
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {/* Drive / Volume Switcher Bar */}
          <div className="drive-bar sp-scroll-fade-x">
        {renderMachinePicker()}
        {onRefreshVolumes && (
          <button
            type="button"
            className="drive-pill drive-refresh-btn"
            onClick={onRefreshVolumes}
            disabled={refreshingVolumes}
            title={
              tr("Külső meghajtók keresése / frissítése", "Refresh external drives")
            }
          >
            <RefreshCw size={13} className={refreshingVolumes ? "spin" : ""} />
          </button>
        )}
        {volumes.map((v) => {
          const isCurrent = currentUri.startsWith(v.uri);
          return (
            <button
              key={v.id}
              className={`drive-pill ${isCurrent ? "active" : ""}`}
              onClick={() => onNavigate(v.uri)}
              title={`${v.mount_path}${v.total_bytes ? ` · ${t("pane.drive.free")}: ${fmtBytes(v.available_bytes)} / ${fmtBytes(v.total_bytes)}` : ""}`}
            >
              {v.kind === "peer_drive" ? (
                <RefreshCw size={12} className="badge-share-ico" />
              ) : v.is_removable ? (
                <Usb size={13} />
              ) : (
                <HardDrive size={13} />
              )}
              <span>{v.label}</span>
              {v.total_bytes > 0 && (
                <span className="drive-free">{fmtBytes(v.available_bytes)}</span>
              )}
            </button>
          );
        })}
        {catalogVolumes.map((cv) => {
          const catUri = `catalog://${cv.id}/`;
          const isCurrent = currentUri.startsWith(catUri);
          return (
            <button
              key={`cat-${cv.id}`}
              className={`drive-pill ${isCurrent ? "active" : ""}`}
              onClick={() => onNavigate(catUri)}
              title={trf("{0} · {1} fájl ({2})", "{0} · {1} files ({2})", [
                cv.mount_path,
                cv.file_count,
                cv.is_online ? tr("Online", "Online") : tr("Offline katalógus", "Offline Catalog"),
              ])}
            >
              <Database size={12} />
              <span>{cv.label}</span>
              {!cv.is_online && <span className="drive-free">{tr("offline", "offline")}</span>}
            </button>
          );
        })}
      </div>

      {/* Multi-Tab Bar */}
      <div className="pane-tabs">
        {tabs.map((tItem) => (
          <div
            key={tItem.id}
            className={`pane-tab ${tItem.id === activeTabId ? "active" : ""}`}
            onClick={() => onSelectTab(tItem.id)}
            title={tItem.uri}
          >
            <span className="pane-tab-title">{tItem.title}</span>
            {tabs.length > 1 && (
              <button
                className="pane-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tItem.id);
                }}
                aria-label={t("pane.tab.close")}
              >
                <X size={11} />
              </button>
            )}
          </div>
        ))}
        <button className="pane-tab-add" onClick={onNewTab} title={t("pane.tab.new")}>
          <Plus size={13} />
        </button>
        {onCopyTabToOther && (() => {
          const activeTab = tabs.find((tb) => tb.id === activeTabId) || tabs[0];
          return activeTab ? (
            <button
              className="pane-tab-add"
              onClick={() => onCopyTabToOther(activeTab)}
              title={tr("Aktuális fül másolása a másik panelre", "Copy tab to other pane")}
            >
              <ArrowRightLeft size={12} />
            </button>
          ) : null;
        })()}
      </div>

      {/* Path & Quick Filter Bar */}
      <div className="path-bar">
        {onBack && (
          <button
            className="icon-btn"
            disabled={!canBack}
            onClick={onBack}
            title="Alt+←"
          >
            <ArrowLeft size={13} />
          </button>
        )}
        {onForward && (
          <button
            className="icon-btn"
            disabled={!canForward}
            onClick={onForward}
            title="Alt+→"
          >
            <ArrowRight size={13} />
          </button>
        )}
        <button
          className="icon-btn"
          disabled={!parentUri}
          onClick={() => parentUri && onNavigate(parentUri)}
          title={t("pane.parent")}
        >
          <ArrowUp size={14} />
        </button>

        {editingPath ? (
          <input
            className="path-input"
            value={pathDraft}
            autoFocus
            onChange={(e) => setPathDraft(e.target.value)}
            onBlur={() => setEditingPath(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                setEditingPath(false);
                if (pathDraft.trim()) onNavigate(pathDraft.trim());
              } else if (e.key === "Escape") {
                setEditingPath(false);
              }
            }}
          />
        ) : breadcrumbs ? (
          <div
            ref={crumbsRef}
            className="path-display breadcrumbs"
            onClick={() => {
              setPathDraft(currentUri);
              setEditingPath(true);
            }}
            title={t("pane.edit_path")}
          >
            {breadcrumbs.map((bc, idx) => (
              <React.Fragment key={bc.uri}>
                {idx > 0 && <ChevronRight size={11} className="muted-ico" />}
                <button
                  type="button"
                  className="crumb-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigate(bc.uri);
                  }}
                >
                  {bc.label}
                </button>
              </React.Fragment>
            ))}
          </div>
        ) : (
          <div
            className="path-display"
            onClick={() => {
              setPathDraft(currentUri);
              setEditingPath(true);
            }}
            title={t("pane.edit_path")}
          >
            <ChevronRight size={13} className="muted-ico" />
            <span>{currentUri}</span>
          </div>
        )}

        {onToggleStar && (
          <div className="path-bar-hotlist" style={{ position: "relative", display: "inline-flex", gap: 2 }}>
            <button
              className={`icon-btn ${isStarred ? "starred" : ""}`}
              onClick={onToggleStar}
              onContextMenu={(e) => {
                e.preventDefault();
                setHotlistOpen((o) => !o);
              }}
              title={`Hotlist (${fmtShortcut("Ctrl+D")}) · ${tr("Jobbklikk: lista", "Right-click: list")}`}
            >
              <Star size={13} fill={isStarred ? "currentColor" : "none"} />
            </button>
            {hotlist.length > 0 && (
              <button
                className="icon-btn"
                onClick={() => setHotlistOpen((o) => !o)}
                title="Hotlist"
              >
                ▾
              </button>
            )}
            {hotlistOpen && (
              <div className="hotlist-popover" onMouseLeave={() => setHotlistOpen(false)}>
                {hotlist.length === 0 ? (
                  <div className="dict-ref" style={{ padding: 6 }}>
                    {tr("Nincs mentett hely", "No saved locations")}
                  </div>
                ) : (
                  hotlist.map((h) => (
                    <button
                      key={h.uri}
                      className="hotlist-item"
                      onClick={() => {
                        setHotlistOpen(false);
                        onNavigate(h.uri);
                      }}
                    >
                      <Star size={11} />
                      <span>{h.label}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        <input
          type="search"
          className="filter-input"
          placeholder={t("pane.filter")}
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
        {onChangeViewMode && (
          <div className="view-mode-group" title={tr("Nézet mód", "View Mode")}>
            <button
              type="button"
              className={`icon-btn ${viewMode === "list" ? "starred" : ""}`}
              onClick={() => onChangeViewMode("list")}
              title={tr("Lista nézet", "List view")}
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className={`icon-btn ${viewMode === "compact" ? "starred" : ""}`}
              onClick={() => onChangeViewMode("compact")}
              title={tr("Kompakt lista", "Compact list")}
            >
              <Rows3 size={13} />
            </button>
            <button
              type="button"
              className={`icon-btn ${viewMode === "grid" ? "starred" : ""}`}
              onClick={() => onChangeViewMode("grid")}
              title={tr("Rács / Kép előnézet", "Grid & Thumbnails")}
            >
              <LayoutGrid size={13} />
            </button>
          </div>
        )}
        <button className="icon-btn path-bar-refresh" onClick={onRefresh} title={t("pane.refresh")}>
          <RefreshCw size={14} className={loading ? "spin" : ""} />
        </button>
      </div>
        </>
      )}

      {/* Table Header (desktop) */}
      {!isMobile && viewMode !== "grid" && (
        <div className="pane-thead">
          <div className="col-name">{t("pane.col.name")}</div>
          <div className="col-ext">{t("pane.col.ext")}</div>
          <div className="col-size">{t("pane.col.size")}</div>
          <div className="col-date">{t("pane.col.modified")}</div>
          <div className="col-badges">{t("pane.col.status")}</div>
        </div>
      )}

      {/* Virtualized File List */}
      <div
        ref={parentRef}
        className={`pane-body ${selectedUris.size > 0 ? "has-selection" : ""}`}
        onContextMenu={(e) => {
          e.preventDefault();
          onActivate();
          onContextMenuEntry?.(e, null);
        }}
      >
        {error ? (
          error.includes("Permission denied") || error.includes("os error 13") ? (
            <div className="pane-perm-card">
              <ShieldAlert size={28} className="warn-ico" />
              <strong>
                {tr("Tárhely-hozzáférés szükséges", "Storage Permission Required")}
              </strong>
              <p>
                {tr("A mappa olvasásához engedélyezd a telefon Beállításokban a „Minden fájl kezelése” jogosultságot a SkillPass Space számára, vagy nyisd meg fent a SkillPass Mappa kötetet.", "Please allow 'All files access' for SkillPass Space in Android Settings, or switch to the SkillPass Mappa drive above.")}
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                {typeof window !== "undefined" &&
                  Boolean(window.SkillPassAndroid?.requestStoragePermission) && (
                    <button
                      className="btn-sm primary"
                      onClick={() => requestAndroidStoragePermission()}
                    >
                      <ShieldCheck size={13} />
                      <span>{tr("Jogosultság megnyitása", "Grant Access")}</span>
                    </button>
                  )}
                <button className="btn-sm" onClick={onRefresh}>
                  <RefreshCw size={13} />
                  <span>{tr("Újrapróbálás", "Retry")}</span>
                </button>
                {volumes[0] && volumes[0].uri !== currentUri && (
                  <button className="btn-sm" onClick={() => onNavigate(volumes[0].uri)}>
                    <HardDrive size={13} />
                    <span>{volumes[0].label}</span>
                  </button>
                )}
              </div>
              <code className="perm-raw-err">{error}</code>
            </div>
          ) : (
            <div className="pane-empty err">{error}</div>
          )
        ) : filtered.length === 0 ? (
          <div className="pane-empty">
            {loading ? t("pane.loading") : t("pane.empty")}
          </div>
        ) : viewMode === "grid" ? (
          <div className="pane-grid">
            {filtered.slice(0, 500).map((entry, idx) => {
              const isCursor = idx === cursorIndex;
              const isSelected = selectedUris.has(entry.uri);
              const isImgThumb =
                !entry.is_dir &&
                entry.uri.startsWith("local://") &&
                IMAGE_THUMB_EXTS.has(entry.extension.toLowerCase());
              return (
                <div
                  key={entry.uri}
                  className={`pane-grid-card ${isCursor ? "cursor" : ""} ${
                    isSelected ? "selected" : ""
                  }`}
                  onClick={(e) => {
                    const orderedUris = filtered.map((x) => x.uri);
                    const ctrlOrMetaKey = e.metaKey || e.ctrlKey;
                    if (isMobile && !ctrlOrMetaKey && !e.shiftKey) {
                      onCursorChange(idx);
                      anchorRef.current = idx;
                      openEntry(entry);
                      return;
                    }
                    const nextSel = applyPaneClickSelection({
                      orderedUris,
                      currentSelected: selectedUris,
                      cursorIndex,
                      anchorIndex: anchorRef.current,
                      clickedIndex: idx,
                      shiftKey: e.shiftKey,
                      ctrlOrMetaKey,
                    });
                    anchorRef.current = nextSel.anchorIndex;
                    onCursorChange(nextSel.cursorIndex);
                    if (onSelectionChange) {
                      onSelectionChange(nextSel.selected);
                    } else if (ctrlOrMetaKey) {
                      onToggleSelect(entry.uri);
                    }
                  }}
                  onDoubleClick={() => openEntry(entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onActivate();
                    onCursorChange(idx);
                    onContextMenuEntry?.(e, entry);
                  }}
                >
                  {!isMobile && (
                    <button
                      type="button"
                      className={`pane-grid-check ${isSelected ? "is-checked" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        anchorRef.current = idx;
                        onCursorChange(idx);
                        onToggleSelect(entry.uri);
                      }}
                      aria-label={tr("Kijelölés", "Select")}
                      aria-pressed={isSelected}
                      tabIndex={-1}
                    >
                      {isSelected && <Check size={11} strokeWidth={3} />}
                    </button>
                  )}
                  <div className="pane-grid-preview">
                    {entry.is_dir ? (
                      <Folder size={30} className="ico-dir" />
                    ) : entry.is_archive ? (
                      <Archive size={28} className="ico-arc" />
                    ) : isImgThumb ? (
                      <GridThumbPreview uri={entry.uri} name={entry.name} />
                    ) : (
                      <FileIcon size={28} className="ico-file" />
                    )}
                  </div>
                  <div className="pane-grid-name" title={entry.name}>
                    {entry.name}
                  </div>
                  <div className="pane-grid-meta">
                    <span>{entry.is_dir ? t("pane.dir_tag") : fmtBytes(entry.size)}</span>
                    {!entry.is_dir &&
                      redundancyDot(entry.badges.redundancy, entry.badges.copy_count, t)}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const entry = filtered[vRow.index];
              const isCursor = vRow.index === cursorIndex;
              const isSelected = selectedUris.has(entry.uri);
              if (isMobile) {
                return (
                  <div
                    key={entry.uri}
                    className={`pane-row mobile-row ${isCursor ? "cursor" : ""} ${
                      isSelected ? "selected" : ""
                    }`}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    onClick={() => {
                      onCursorChange(vRow.index);
                      openEntry(entry);
                    }}
                  >
                    <button
                      type="button"
                      className={`mobile-row-select ${isSelected ? "selected" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCursorChange(vRow.index);
                        onToggleSelect(entry.uri);
                      }}
                      aria-label={tr("Kijelölés", "Select")}
                    >
                      {isSelected ? (
                        <Check size={16} />
                      ) : entry.is_dir ? (
                        <Folder size={18} className="ico-dir" />
                      ) : entry.is_archive ? (
                        <Archive size={18} className="ico-arc" />
                      ) : (
                        <FileIcon size={18} className="ico-file" />
                      )}
                    </button>

                    <div className="mobile-row-main">
                      <div className="mobile-row-title">{entry.name}</div>
                      <div className="mobile-row-meta">
                        <span>
                          {entry.is_dir ? t("pane.dir_tag") : fmtBytes(entry.size)}
                        </span>
                        <span>·</span>
                        <span>{fmtDate(entry.modified_ms, bcp47)}</span>
                        {!entry.is_dir &&
                          redundancyDot(entry.badges.redundancy, entry.badges.copy_count, t)}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="icon-btn mobile-row-more"
                      onClick={(e) => {
                        e.stopPropagation();
                        onActivate();
                        onCursorChange(vRow.index);
                        onContextMenuEntry?.(e, entry);
                      }}
                      aria-label="Menu"
                    >
                      <MoreVertical size={17} />
                    </button>
                  </div>
                );
              }
              return (
                <div
                  key={entry.uri}
                  className={`pane-row ${isCursor ? "cursor" : ""} ${
                    isSelected ? "selected" : ""
                  }`}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  draggable={!entry.uri.startsWith("archive://")}
                  onDragStart={(e) => {
                    const uris = selectedUris.has(entry.uri)
                      ? Array.from(selectedUris)
                      : [entry.uri];
                    e.dataTransfer.setData(
                      "application/x-filepass-uris",
                      JSON.stringify(uris)
                    );
                    e.dataTransfer.setData("application/x-filepass-side", side);
                  }}
                  onClick={(e) => {
                    const orderedUris = filtered.map((x) => x.uri);
                    const ctrlOrMetaKey = e.metaKey || e.ctrlKey;
                    const nextSel = applyPaneClickSelection({
                      orderedUris,
                      currentSelected: selectedUris,
                      cursorIndex,
                      anchorIndex: anchorRef.current,
                      clickedIndex: vRow.index,
                      shiftKey: e.shiftKey,
                      ctrlOrMetaKey,
                    });
                    anchorRef.current = nextSel.anchorIndex;
                    onCursorChange(nextSel.cursorIndex);
                    if (onSelectionChange) {
                      onSelectionChange(nextSel.selected);
                    } else if (ctrlOrMetaKey) {
                      onToggleSelect(entry.uri);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onActivate();
                    onCursorChange(vRow.index);
                    onContextMenuEntry?.(e, entry);
                  }}
                  onDoubleClick={() => openEntry(entry)}
                >
                  <div className="col-name">
                    <button
                      type="button"
                      className={`pane-row-check ${isSelected ? "is-checked" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        anchorRef.current = vRow.index;
                        onCursorChange(vRow.index);
                        onToggleSelect(entry.uri);
                      }}
                      aria-label={tr("Kijelölés", "Select")}
                      aria-pressed={isSelected}
                      tabIndex={-1}
                    >
                      {isSelected && <Check size={10} strokeWidth={3} />}
                    </button>
                    {entry.is_dir ? (
                      <Folder size={15} className="ico-dir" />
                    ) : entry.is_archive ? (
                      <Archive size={15} className="ico-arc" />
                    ) : (
                      <FileIcon size={15} className="ico-file" />
                    )}
                    <span className="entry-label" title={entry.name}>
                      {entry.name}
                    </span>
                  </div>
                  <div className="col-ext">{entry.is_dir ? t("pane.dir_tag") : entry.extension}</div>
                  <div className="col-size">
                    {entry.is_dir ? "—" : fmtBytes(entry.size)}
                  </div>
                  <div className="col-date">{fmtDate(entry.modified_ms, bcp47)}</div>
                  <div className="col-badges">
                    {!entry.is_dir &&
                      redundancyDot(entry.badges.redundancy, entry.badges.copy_count, t)}
                    {entry.badges.has_cloud && (
                      <span title={t("badge.cloud")}>
                        <Cloud size={12} className="badge-cloud" />
                      </span>
                    )}
                    {entry.badges.has_ai_md && (
                      <span title={t("badge.ai")}>
                        <Sparkles size={12} className="badge-ai" />
                      </span>
                    )}
                    {entry.badges.has_par2 && (
                      <span title={t("badge.par2")}>
                        <ShieldCheck size={12} className="badge-par2" />
                      </span>
                    )}
                    {entry.badges.share_mode && (
                      <span
                        className={`badge-share mode-${entry.badges.share_mode}`}
                        title={
                          entry.badges.share_mode === "local_only"
                            ? t("sync.vis.local_only")
                            : entry.badges.share_mode === "selected_peers"
                              ? t("sync.vis.selected_peers")
                              : t("sync.vis.shared_all")
                        }
                      >
                        {entry.badges.share_mode === "local_only"
                          ? "LOC"
                          : entry.badges.share_mode === "selected_peers"
                            ? "ACL"
                            : "P2P"}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pane Footer Status */}
      {!isMobile && (
        <div className="pane-footer">
          <span>
            {filtered.length} {t("pane.footer.items")} · {selectedUris.size}{" "}
            {t("pane.footer.selected")}
          </span>
          <span className="pane-side-tag">
            {side === "left" ? t("pane.left") : t("pane.right")}
          </span>
        </div>
      )}
    </section>
  );
};
