import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowUp,
  FileCode2,
  Folder,
  FolderPlus,
  HardDrive,
  Save,
  Usb,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FileEntry, VolumeInfo } from "../types/api";
import { joinUri, toLocalUri } from "./EditPassExplorer";

interface SaveAsModalProps {
  initialUri: string;
  initialName: string;
  content: string;
  volumes: VolumeInfo[];
  onSaved: (newUri: string, newName: string, openAsCopy: boolean) => Promise<void> | void;
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

export const SaveAsModal: React.FC<SaveAsModalProps> = ({
  initialUri,
  initialName,
  content,
  volumes,
  onSaved,
  onClose,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();

  const initialDir =
    initialUri.replace(/\/[^/]*$/, "") || volumes[0]?.uri || "local:///";

  const [currentDir, setCurrentDir] = useState(initialDir);
  const [parentUri, setParentUri] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [fileName, setFileName] = useState(initialName || "dokumentum.md");
  const [openAsCopy, setOpenAsCopy] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadDir = useCallback(async (dirUri: string) => {
    setErr(null);
    try {
      const res = await api.listDir(dirUri, false);
      const sorted = res.entries.toSorted((a, b) => {
        if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      setEntries(sorted);
      setParentUri(res.parent_uri ?? null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadDir(currentDir);
  }, [currentDir, loadDir]);

  const targetUri = joinUri(currentDir, fileName.trim() || "dokumentum.md");
  const existsCollision = entries.some(
    (e) => !e.is_dir && e.name.toLowerCase() === fileName.trim().toLowerCase()
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = fileName.trim();
    if (!cleanName) return;
    setBusy(true);
    setErr(null);
    try {
      const destUri = joinUri(currentDir, cleanName);
      await api.writeText(destUri, content);
      await onSaved(destUri, cleanName, openAsCopy);
      onShowToast(trf("Elmentve ide: {0}", "Saved to {0}", [destUri]));
      onClose();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-box" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Save size={18} color="#2563eb" />
            <h3>{tr("Mentés másként", "Save As")}</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSave} className="saveas-browser">
          {volumes.length > 0 && (
            <div className="explorer-vol-pills">
              {volumes.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`btn-xs ${currentDir === v.uri ? "primary" : ""}`}
                  onClick={() => setCurrentDir(v.uri)}
                >
                  {v.is_removable ? <Usb size={11} /> : <HardDrive size={11} />}
                  <span>{v.label}</span>
                </button>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button
              type="button"
              className="btn-sm"
              disabled={!parentUri}
              onClick={() => parentUri && setCurrentDir(parentUri)}
              title={tr("Szülő mappa", "Parent")}
            >
              <ArrowUp size={13} />
            </button>
            <input
              value={currentDir}
              onChange={(e) => setCurrentDir(e.target.value)}
              onBlur={() => setCurrentDir((d) => toLocalUri(d))}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn-sm"
              onClick={() => setNewFolderOpen((v) => !v)}
              title={tr("Új célmappa létrehozása", "New Folder")}
            >
              <FolderPlus size={14} />
            </button>
          </div>

          {newFolderOpen && (
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder={tr("Új mappa neve...", "Folder name...")}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn-sm primary"
                disabled={!newFolderName.trim()}
                onClick={async () => {
                  try {
                    const res = await api.mkdir(currentDir, newFolderName.trim());
                    setNewFolderOpen(false);
                    setNewFolderName("");
                    setCurrentDir(res.uri);
                  } catch (e3) {
                    setErr(e3 instanceof Error ? e3.message : String(e3));
                  }
                }}
              >
                {tr("Létrehozás", "Create")}
              </button>
            </div>
          )}

          <div className="saveas-dir-list">
            {entries.length === 0 ? (
              <div className="muted-sm" style={{ padding: 10 }}>
                {tr("Üres mappa.", "Empty folder.")}
              </div>
            ) : (
              entries.map((ent) =>
                ent.is_dir ? (
                  <button
                    key={ent.uri}
                    type="button"
                    className="saveas-entry dir"
                    onClick={() => setCurrentDir(ent.uri)}
                  >
                    <Folder size={14} color="#2563eb" />
                    <span>{ent.name}</span>
                  </button>
                ) : (
                  <button
                    key={ent.uri}
                    type="button"
                    className="saveas-entry file"
                    onClick={() => setFileName(ent.name)}
                    title={tr("Kattints a fájlnév átvételéhez", "Pick filename")}
                  >
                    <FileCode2 size={14} />
                    <span>{ent.name}</span>
                  </button>
                )
              )
            )}
          </div>

          <label className="modal-field">
            <span>{tr("Új fájlnév", "File name")}</span>
            <input
              required
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              placeholder="dokumentum.md"
            />
          </label>

          <div className="muted-sm">
            {tr("Cél útvonal:", "Target path:")} <code>{targetUri}</code>
            {existsCollision && (
              <span style={{ color: "#d97706", marginLeft: 8 }}>
                ⚠ {tr("Létező fájl felül lesz írva", "Existing file will be overwritten")}
              </span>
            )}
          </div>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={openAsCopy}
              onChange={(e) => setOpenAsCopy(e.target.checked)}
            />
            <span>
              {tr("Mentés másolatként új lapon (az eredeti lap nyitva marad)", "Save as copy in a new tab")}
            </span>
          </label>

          {err && <div className="pane-empty err">{err}</div>}

          <div className="modal-actions">
            <button type="button" className="btn-sm" disabled={busy} onClick={onClose}>
              {tr("Mégse", "Cancel")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy || !fileName.trim()}>
              <Save size={14} /> {busy ? tr("Mentés…", "Saving…") : tr("Mentés ide", "Save Here")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
