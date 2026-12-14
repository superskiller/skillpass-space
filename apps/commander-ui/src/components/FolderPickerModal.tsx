import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  Check,
  CheckSquare,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Square,
  Usb,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FileEntry, VolumeInfo } from "../types/api";

export function normalizeToLocalUri(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "local:///";
  if (/^[a-zA-Z0-9+.-]+:\/\//.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/\\/g, "/");
  return normalized.startsWith("/") ? `local://${normalized}` : `local:///${normalized}`;
}

export function uriToOsPath(uri: string): string {
  const clean = (uri || "").trim();
  if (!clean.startsWith("local://")) return clean;
  const withoutScheme = clean.slice("local://".length);
  // Windows drive URI: local:///C:/foo -> C:/foo
  if (/^\/[A-Za-z]:\//.test(withoutScheme)) {
    return withoutScheme.slice(1);
  }
  return withoutScheme || "/";
}

function parentDirUri(uri: string): string {
  const clean = uri.replace(/\/+$/, "");
  const slashIdx = clean.lastIndexOf("/");
  if (slashIdx <= "local://".length) return "local:///";
  return clean.slice(0, slashIdx) || "local:///";
}

function fmtSizeShort(bytes?: number | null): string {
  if (bytes == null || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function entryIcon(entry: FileEntry): React.ReactNode {
  if (entry.is_dir) return <Folder size={15} color="#2563eb" />;
  const ext = (entry.extension || entry.name.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "heic", "gif", "bmp", "svg", "tiff"].includes(ext)) {
    return <ImageIcon size={15} color="#0284c7" />;
  }
  if (["mp4", "mov", "mkv", "webm", "avi", "m4v"].includes(ext)) {
    return <Film size={15} color="#7c3aed" />;
  }
  return <FileText size={15} color="#0f766e" />;
}

interface FolderPickerModalProps {
  title?: string;
  initialUri?: string;
  returnFormat?: "uri" | "path";
  multiple?: boolean;
  allowFiles?: boolean;
  onSelect: (value: string) => void;
  onSelectMultiple?: (values: string[]) => void;
  onClose: () => void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  title,
  initialUri,
  returnFormat = "uri",
  multiple = false,
  allowFiles = false,
  onSelect,
  onSelectMultiple,
  onClose,
}) => {
  const { t, tr, trf } = useI18n();

  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [currentDir, setCurrentDir] = useState<string>(() =>
    normalizeToLocalUri(initialUri || "local:///")
  );
  const [pathDraft, setPathDraft] = useState<string>(() =>
    normalizeToLocalUri(initialUri || "local:///")
  );
  const [parentUri, setParentUri] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [showFiles, setShowFiles] = useState<boolean>(allowFiles);
  const [filterText, setFilterText] = useState("");
  const [selectedEntryUri, setSelectedEntryUri] = useState<string | null>(null);
  const [checkedUris, setCheckedUris] = useState<Record<string, boolean>>({});
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  // Guaranteed Escape-key close without selecting anything
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (newFolderOpen) {
          setNewFolderOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [newFolderOpen, onClose]);

  useEffect(() => {
    api
      .listVolumes()
      .then((vols) => {
        setVolumes(vols);
        if ((!initialUri || initialUri.trim() === "" || initialUri === "local:///") && vols[0]?.uri) {
          setCurrentDir(vols[0].uri);
          setPathDraft(vols[0].uri);
        }
      })
      .catch(() => {});
  }, [initialUri]);

  const loadDir = useCallback(
    async (dirUri: string, canFallbackToParent = true) => {
      const target = normalizeToLocalUri(dirUri);
      setLoading(true);
      setErr(null);
      try {
        const res = await api.listDir(target, showHidden);
        const sorted = [...res.entries]
          .filter((e) => (showFiles ? true : e.is_dir))
          .sort((a, b) => {
            if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
            return a.name.localeCompare(b.name);
          });
        setEntries(sorted);
        setParentUri(res.parent_uri ?? null);
        setSelectedEntryUri(null);
      } catch (e) {
        // Auto-handle initialUri pointing directly to a file: open its parent folder & pre-select it
        const pUri = parentDirUri(target);
        if (canFallbackToParent && pUri !== target && target !== "local:///") {
          try {
            const pRes = await api.listDir(pUri, showHidden);
            const sorted = [...pRes.entries]
              .filter((item) => (showFiles ? true : item.is_dir))
              .sort((a, b) => {
                if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
                return a.name.localeCompare(b.name);
              });
            setCurrentDir(pUri);
            setPathDraft(pUri);
            setEntries(sorted);
            setParentUri(pRes.parent_uri ?? null);
            const matched = sorted.find((item) => item.uri === target);
            setSelectedEntryUri(matched ? matched.uri : null);
            if (matched && multiple) {
              setCheckedUris((prev) => ({ ...prev, [matched.uri]: true }));
            }
            setLoading(false);
            return;
          } catch {
            // fall through to display error
          }
        }
        setErr(e instanceof Error ? e.message : String(e));
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [multiple, showFiles, showHidden]
  );

  useEffect(() => {
    setPathDraft(currentDir);
    void loadDir(currentDir);
  }, [currentDir, loadDir]);

  const formatOutput = useCallback(
    (uri: string) => (returnFormat === "path" ? uriToOsPath(uri) : uri),
    [returnFormat]
  );

  const visibleEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, filterText]);

  const checkedList = useMemo(
    () => Object.entries(checkedUris).filter(([, v]) => v).map(([u]) => u),
    [checkedUris]
  );

  const breadcrumbs = useMemo(() => {
    const osPath = uriToOsPath(currentDir);
    const parts = osPath.split("/").filter(Boolean);
    const crumbs: Array<{ label: string; uri: string }> = [{ label: "/", uri: "local:///" }];
    let acc = "";
    for (const part of parts) {
      acc += `/${part}`;
      crumbs.push({ label: part, uri: `local://${acc}` });
    }
    return crumbs;
  }, [currentDir]);

  const targetUri = selectedEntryUri || currentDir;
  const modalTitle =
    title ||
    (multiple
      ? t("picker.title_multi")
      : allowFiles
        ? t("picker.title_file")
        : t("picker.title"));

  const handleConfirm = () => {
    if (multiple && onSelectMultiple) {
      const chosen = checkedList.length > 0 ? checkedList : [targetUri];
      onSelectMultiple(chosen.map(formatOutput));
      onClose();
      return;
    }
    onSelect(formatOutput(targetUri));
    onClose();
  };

  const toggleSelectAllVisible = () => {
    if (visibleEntries.length === 0) return;
    const allChecked = visibleEntries.every((e) => Boolean(checkedUris[e.uri]));
    setCheckedUris((prev) => {
      const next = { ...prev };
      for (const e of visibleEntries) {
        if (allChecked) {
          delete next[e.uri];
        } else {
          next[e.uri] = true;
        }
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setCheckedUris({});
    setSelectedEntryUri(null);
  };

  const handleCreateSubfolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    try {
      await api.mkdir(currentDir, clean);
      setNewFolderName("");
      setNewFolderOpen(false);
      await loadDir(currentDir, false);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    }
  };

  const confirmLabel =
    multiple && checkedList.length > 0
      ? `${t("picker.select_checked")} (${checkedList.length})`
      : selectedEntryUri
        ? tr("Kijelölt elem választása", "Select Highlighted")
        : t("picker.select_current");

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1200 }}
      onClick={onClose}
    >
      <div
        className="modal-box"
        style={{ width: "min(720px, 96vw)", maxHeight: "90dvh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <FolderOpen size={18} color="var(--accent)" />
            <h3 style={{ margin: 0 }} className="truncate">{modalTitle}</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t("modal.cancel")}
            title={t("modal.cancel")}
          >
            <X size={16} />
          </button>
        </div>

        {/* Volume quick pills */}
        {volumes.length > 0 && (
          <div className="explorer-vol-pills" style={{ marginBottom: 8 }}>
            {volumes.map((v) => (
              <button
                key={v.id}
                type="button"
                className={`btn-xs ${currentDir === v.uri ? "primary" : ""}`}
                onClick={() => setCurrentDir(v.uri)}
                title={v.mount_path}
              >
                {v.is_removable ? <Usb size={11} /> : <HardDrive size={11} />}
                <span>{v.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Clickable Breadcrumbs */}
        <div className="picker-breadcrumbs">
          {breadcrumbs.map((b, idx) => (
            <React.Fragment key={b.uri}>
              {idx > 0 && <ChevronRight size={12} style={{ opacity: 0.45, flexShrink: 0 }} />}
              <button
                type="button"
                className={`picker-crumb-btn ${b.uri === currentDir ? "active" : ""}`}
                onClick={() => setCurrentDir(b.uri)}
              >
                {b.label}
              </button>
            </React.Fragment>
          ))}
        </div>

        {/* Navigation toolbar */}
        <form
          style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "center", flexWrap: "wrap" }}
          onSubmit={(e) => {
            e.preventDefault();
            setCurrentDir(normalizeToLocalUri(pathDraft));
          }}
        >
          <button
            type="button"
            className="btn-sm"
            disabled={!parentUri}
            onClick={() => parentUri && setCurrentDir(parentUri)}
            title={t("pane.parent")}
          >
            <ArrowUp size={14} />
          </button>
          <input
            className="path-input"
            style={{ flex: "1 1 180px", minWidth: 0 }}
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            placeholder={tr("local:///Users/... vagy C:\\...", "local:///Users/... or C:\\...")}
          />
          {allowFiles && (
            <button
              type="button"
              className={`btn-sm ${showFiles ? "primary" : ""}`}
              onClick={() => setShowFiles((v) => !v)}
              title={tr("Fájlok mutatása / csak mappák", "Show files / folders only")}
            >
              <FileText size={13} />
              <span>{showFiles ? tr("Fájlok+Mappák", "Files+Folders") : tr("Csak mappák", "Folders")}</span>
            </button>
          )}
          <button
            type="button"
            className="btn-sm"
            onClick={() => setShowHidden((v) => !v)}
            title={t("settings.show_hidden")}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => setNewFolderOpen((v) => !v)}
            title={t("picker.new_folder")}
          >
            <FolderPlus size={14} />
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void loadDir(currentDir, false)}
            title={t("pane.refresh")}
          >
            <RefreshCw size={14} className={loading ? "spin" : ""} />
          </button>
        </form>

        {newFolderOpen && (
          <form
            style={{ display: "flex", gap: 6, marginBottom: 8 }}
            onSubmit={handleCreateSubfolder}
          >
            <input
              autoFocus
              className="path-input"
              style={{ flex: 1, minWidth: 0 }}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t("modal.mkdir_placeholder")}
            />
            <button type="submit" className="btn-sm primary">
              {t("modal.mkdir_create")}
            </button>
            <button type="button" className="btn-sm" onClick={() => setNewFolderOpen(false)}>
              <X size={13} />
            </button>
          </form>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
          <div className="explorer-filter-row" style={{ flex: "1 1 180px", minWidth: 0, marginBottom: 0 }}>
            <Search size={13} />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t("picker.filter")}
            />
          </div>
          {multiple && (
            <button
              type="button"
              className="btn-xs"
              onClick={toggleSelectAllVisible}
              disabled={visibleEntries.length === 0}
            >
              {visibleEntries.length > 0 && visibleEntries.every((e) => checkedUris[e.uri]) ? (
                <>
                  <Square size={12} /> <span>{tr("Mindet törli", "Deselect All")}</span>
                </>
              ) : (
                <>
                  <CheckSquare size={12} /> <span>{trf("Mind ({0})", "All ({0})", [visibleEntries.length])}</span>
                </>
              )}
            </button>
          )}
          {(checkedList.length > 0 || selectedEntryUri !== null) && (
            <button type="button" className="btn-xs" onClick={handleClearSelection}>
              <X size={12} /> <span>{tr("Kijelölés törlése", "Clear Selection")}</span>
            </button>
          )}
        </div>

        {err && (
          <div className="pane-empty err" style={{ marginBottom: 8 }}>
            {err}
          </div>
        )}

        {/* Directory & File list */}
        <div
          style={{
            flex: 1,
            minHeight: 210,
            maxHeight: 360,
            overflowY: "auto",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg-surface)",
          }}
        >
          {visibleEntries.length === 0 ? (
            <div className="muted-sm" style={{ padding: 18, textAlign: "center" }}>
              {loading ? t("pane.loading") : t("picker.empty")}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const isSelected = selectedEntryUri === entry.uri;
              const isChecked = Boolean(checkedUris[entry.uri]);
              const showCheckbox = multiple && (allowFiles || entry.is_dir);
              return (
                <div
                  key={entry.uri}
                  className={`explorer-row ${isSelected || isChecked ? "active" : ""}`}
                  style={{
                    justifyContent: "space-between",
                    padding: "7px 10px",
                    borderBottom: "1px solid color-mix(in srgb, var(--border) 50%, transparent)",
                  }}
                  onClick={() => {
                    if (showCheckbox) {
                      setCheckedUris((prev) => ({ ...prev, [entry.uri]: !prev[entry.uri] }));
                      setSelectedEntryUri(entry.uri);
                    } else {
                      setSelectedEntryUri((cur) => (cur === entry.uri ? null : entry.uri));
                    }
                  }}
                  onDoubleClick={() => {
                    if (entry.is_dir) {
                      setCurrentDir(entry.uri);
                    } else if (allowFiles) {
                      if (multiple && onSelectMultiple) {
                        onSelectMultiple([formatOutput(entry.uri)]);
                      } else {
                        onSelect(formatOutput(entry.uri));
                      }
                      onClose();
                    }
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                    {showCheckbox && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setCheckedUris((prev) => ({ ...prev, [entry.uri]: e.target.checked }))
                        }
                      />
                    )}
                    {entryIcon(entry)}
                    <span className="truncate">{entry.name}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {!entry.is_dir && entry.size != null && (
                      <span className="muted-sm">{fmtSizeShort(entry.size)}</span>
                    )}
                    {entry.is_dir && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCurrentDir(entry.uri);
                        }}
                        title={tr("Mappa megnyitása", "Open folder")}
                      >
                        <span>{tr("Belépés", "Open")}</span>
                        <ChevronRight size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginTop: 12,
          }}
        >
          <div className="muted-sm truncate" style={{ maxWidth: "min(360px, 100%)" }} title={formatOutput(targetUri)}>
            {t("picker.selected_path")} <code>{formatOutput(targetUri)}</code>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginLeft: "auto" }}>
            <button type="button" className="btn-sm" onClick={onClose}>
              <X size={13} /> <span>{t("modal.cancel")}</span>
            </button>
            <button type="button" className="btn-primary" onClick={handleConfirm}>
              <Check size={14} />
              <span>{confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
