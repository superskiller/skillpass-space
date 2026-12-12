import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Search,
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
  const { t, tr } = useI18n();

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
  const [filterText, setFilterText] = useState("");
  const [selectedEntryUri, setSelectedEntryUri] = useState<string | null>(null);
  const [checkedUris, setCheckedUris] = useState<Record<string, boolean>>({});
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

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
    async (dirUri: string) => {
      const target = normalizeToLocalUri(dirUri);
      setLoading(true);
      setErr(null);
      try {
        const res = await api.listDir(target, showHidden);
        const sorted = [...res.entries]
          .filter((e) => (allowFiles ? true : e.is_dir))
          .sort((a, b) => {
            if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
            return a.name.localeCompare(b.name);
          });
        setEntries(sorted);
        setParentUri(res.parent_uri ?? null);
        setSelectedEntryUri(null);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [allowFiles, showHidden]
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

  const handleCreateSubfolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    try {
      await api.mkdir(currentDir, clean);
      setNewFolderName("");
      setNewFolderOpen(false);
      await loadDir(currentDir);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    }
  };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1200 }}
      onClick={onClose}
    >
      <div
        className="modal-box"
        style={{ width: "min(680px, 94vw)", maxHeight: "86dvh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FolderOpen size={18} color="var(--accent)" />
            <h3 style={{ margin: 0 }}>{modalTitle}</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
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

        {/* Navigation toolbar */}
        <form
          style={{ display: "flex", gap: 6, marginBottom: 8, alignItems: "center" }}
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
            style={{ flex: 1, minWidth: 0 }}
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            placeholder={tr("local:///Users/... vagy C:\\...", "local:///Users/... or C:\\...")}
          />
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
            onClick={() => void loadDir(currentDir)}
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
              style={{ flex: 1 }}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t("modal.mkdir_placeholder")}
            />
            <button type="submit" className="btn-sm primary">
              {t("modal.mkdir_create")}
            </button>
            <button type="button" className="btn-sm" onClick={() => setNewFolderOpen(false)}>
              ✕
            </button>
          </form>
        )}

        <div className="explorer-filter-row" style={{ marginBottom: 8 }}>
          <Search size={13} />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={t("picker.filter")}
          />
        </div>

        {err && (
          <div className="pane-empty err" style={{ marginBottom: 8 }}>
            {err}
          </div>
        )}

        {/* Directory list */}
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
              return (
                <div
                  key={entry.uri}
                  className={`explorer-row ${isSelected ? "active" : ""}`}
                  style={{
                    justifyContent: "space-between",
                    padding: "6px 10px",
                    borderBottom: "1px solid color-mix(in srgb, var(--border) 50%, transparent)",
                  }}
                  onClick={() => {
                    if (multiple && entry.is_dir) {
                      setCheckedUris((prev) => ({ ...prev, [entry.uri]: !prev[entry.uri] }));
                    } else {
                      setSelectedEntryUri((cur) => (cur === entry.uri ? null : entry.uri));
                    }
                  }}
                  onDoubleClick={() => {
                    if (entry.is_dir) {
                      setCurrentDir(entry.uri);
                    } else if (allowFiles) {
                      onSelect(formatOutput(entry.uri));
                      onClose();
                    }
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                    {multiple && entry.is_dir && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setCheckedUris((prev) => ({ ...prev, [entry.uri]: e.target.checked }))
                        }
                      />
                    )}
                    {entry.is_dir ? (
                      <Folder size={15} color="#2563eb" />
                    ) : (
                      <FileText size={15} />
                    )}
                    <span className="truncate">{entry.name}</span>
                  </div>
                  {entry.is_dir && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCurrentDir(entry.uri);
                      }}
                      title={entry.uri}
                    >
                      <ChevronRight size={13} />
                    </button>
                  )}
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
          <div className="muted-sm truncate" style={{ maxWidth: 360 }} title={formatOutput(targetUri)}>
            {t("picker.selected_path")} <code>{formatOutput(targetUri)}</code>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn-sm" onClick={onClose}>
              {t("modal.cancel")}
            </button>
            <button type="button" className="btn-primary" onClick={handleConfirm}>
              <Check size={14} />
              <span>
                {multiple && checkedList.length > 0
                  ? `${t("picker.select_checked")} (${checkedList.length})`
                  : t("picker.select_current")}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
