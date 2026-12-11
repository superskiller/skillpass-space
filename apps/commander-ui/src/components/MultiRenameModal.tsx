import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, History, Play, RotateCcw, Sparkles, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  MultiRenamePreview,
  RenameCaseMode,
  RenameSnapshot,
} from "../types/api";

interface MultiRenameModalProps {
  uris: string[];
  onClose: () => void;
  onRenamed: () => void;
}

const MASK_PRESETS = [
  { label: "[N]", descHu: "Fájlnév", descEn: "Filename" },
  { label: "[E]", descHu: "Kiterjesztés", descEn: "Extension" },
  { label: "[C]", descHu: "Számláló", descEn: "Counter" },
  { label: "[YMD]", descHu: "Dátum", descEn: "Date" },
  { label: "[EXIF_DATE]", descHu: "EXIF dátum", descEn: "EXIF Date" },
  { label: "[EXIF_MODEL]", descHu: "Kamera", descEn: "Camera" },
  { label: "[P]", descHu: "Szülőmappa", descEn: "Parent folder" },
];

export const MultiRenameModal: React.FC<MultiRenameModalProps> = ({
  uris,
  onClose,
  onRenamed,
}) => {
  const { lang, tr, bcp47 } = useI18n();
  const isHu = lang === "hu";
  const [tab, setTab] = useState<"rename" | "snapshots">("rename");

  const [mask, setMask] = useState("[N].[E]");
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [counterStart, setCounterStart] = useState(1);
  const [counterStep, setCounterStep] = useState(1);
  const [counterPad, setCounterPad] = useState(3);
  const [caseMode, setCaseMode] = useState<RenameCaseMode>("unchanged");
  const [stripAccents, setStripAccents] = useState(false);

  const [preview, setPreview] = useState<MultiRenamePreview | null>(null);
  const [snapshots, setSnapshots] = useState<RenameSnapshot[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadPreview = useCallback(async () => {
    if (uris.length === 0) return;
    setErr(null);
    try {
      const res = await api.opsRenamePreview({
        uris,
        mask,
        find,
        replace,
        case_sensitive: caseSensitive,
        counter_start: counterStart,
        counter_step: counterStep,
        counter_pad: counterPad,
        case_mode: caseMode,
        strip_accents: stripAccents,
      });
      setPreview(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [
    uris,
    mask,
    find,
    replace,
    caseSensitive,
    counterStart,
    counterStep,
    counterPad,
    caseMode,
    stripAccents,
  ]);

  const loadSnapshots = useCallback(async () => {
    try {
      setSnapshots(await api.opsRenameSnapshots());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    loadSnapshots();
  }, [loadSnapshots]);

  const handleApply = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const snap = await api.opsRenameApply({
        uris,
        mask,
        find,
        replace,
        case_sensitive: caseSensitive,
        counter_start: counterStart,
        counter_step: counterStep,
        counter_pad: counterPad,
        case_mode: caseMode,
        strip_accents: stripAccents,
      });
      setMsg(
        isHu
          ? `Átnevezve: ${snap.count} fájl (Snapshot #${snap.id} mentve a Visszavonás fülön)`
          : `Renamed ${snap.count} files (Snapshot #${snap.id} saved for 1-click Undo)`
      );
      await loadSnapshots();
      onRenamed();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.opsRenameUndo(id);
      setMsg(
        isHu
          ? `Visszaállítva: ${res.reverted} fájl (Snapshot #${id})`
          : `Reverted ${res.reverted} files (Snapshot #${id})`
      );
      await loadSnapshots();
      onRenamed();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-box modal-xl" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} />
            <h3 style={{ margin: 0 }}>
              {isHu ? "Content-Aware Multi-Rename & Snapshot Undo" : "Content-Aware Multi-Rename"}
            </h3>
            <span className="pill-badge">{uris.length} {tr("elem", "items")}</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-tabs" style={{ marginTop: 10 }}>
          <button
            className={tab === "rename" ? "active" : ""}
            onClick={() => setTab("rename")}
          >
            {isHu ? "Átnevezési szabályok" : "Rename Rules"}
          </button>
          <button
            className={tab === "snapshots" ? "active" : ""}
            onClick={() => setTab("snapshots")}
          >
            <History size={13} />{" "}
            {isHu ? `Snapshot Visszavonás (${snapshots.length})` : `Undo Snapshots (${snapshots.length})`}
          </button>
        </div>

        {err && <div className="viewer-warn" style={{ marginBottom: 8 }}>{err}</div>}
        {msg && (
          <div className="dict-status" style={{ marginBottom: 8 }}>
            <Check size={13} /> {msg}
          </div>
        )}

        {tab === "rename" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minHeight: 0 }}>
            <div className="rename-grid">
              <label className="modal-field">
                <span>{isHu ? "Névmaszk" : "Name Mask"}</span>
                <input
                  className="path-input"
                  value={mask}
                  onChange={(e) => setMask(e.target.value)}
                />
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                  {MASK_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className="btn-sm"
                      title={tr(p.descHu, p.descEn)}
                      onClick={() => setMask((m) => (m === "[N].[E]" ? p.label + ".[E]" : m + p.label))}
                    >
                      {p.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setMask("[EXIF_DATE]_[N].[E]")}
                  >
                    {tr("EXIF Fotó minta", "EXIF Photo preset")}
                  </button>
                </div>
              </label>

              <div className="rename-subgrid">
                <label className="modal-field">
                  <span>{isHu ? "Keresés" : "Find"}</span>
                  <input
                    className="path-input"
                    value={find}
                    onChange={(e) => setFind(e.target.value)}
                  />
                </label>
                <label className="modal-field">
                  <span>{isHu ? "Csere erre" : "Replace with"}</span>
                  <input
                    className="path-input"
                    value={replace}
                    onChange={(e) => setReplace(e.target.value)}
                  />
                </label>
                <label className="modal-field">
                  <span>{isHu ? "Kis/nagybetű" : "Case"}</span>
                  <select
                    className="lang-select"
                    value={caseMode}
                    onChange={(e) => setCaseMode(e.target.value as RenameCaseMode)}
                  >
                    <option value="unchanged">{isHu ? "Változatlan" : "Unchanged"}</option>
                    <option value="lower">{tr("kisbetűs", "lowercase")}</option>
                    <option value="upper">{tr("NAGYBETŰS", "UPPERCASE")}</option>
                    <option value="title">{tr("Címsor (Title)", "Title Case")}</option>
                    <option value="snake">snake_case</option>
                    <option value="kebab">kebab-case</option>
                  </select>
                </label>
              </div>
            </div>

            <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
              <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
                <span>Start:</span>
                <input
                  type="number"
                  className="filter-input"
                  style={{ width: 65 }}
                  value={counterStart}
                  onChange={(e) => setCounterStart(Number(e.target.value) || 0)}
                />
              </label>
              <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
                <span>Step:</span>
                <input
                  type="number"
                  className="filter-input"
                  style={{ width: 65 }}
                  value={counterStep}
                  onChange={(e) => setCounterStep(Number(e.target.value) || 1)}
                />
              </label>
              <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12 }}>
                <span>Pad:</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  className="filter-input"
                  style={{ width: 55 }}
                  value={counterPad}
                  onChange={(e) => setCounterPad(Number(e.target.value) || 1)}
                />
              </label>
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={stripAccents}
                  onChange={(e) => setStripAccents(e.target.checked)}
                />
                <span>{isHu ? "Ékezetek eltávolítása (á→a)" : "Strip accents"}</span>
              </label>
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={caseSensitive}
                  onChange={(e) => setCaseSensitive(e.target.checked)}
                />
                <span>{isHu ? "Kis/nagybetű érzékeny" : "Case-sensitive"}</span>
              </label>
            </div>

            <div className="sync-table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
              <table className="sync-table">
                <thead>
                  <tr>
                    <th>{isHu ? "Eredeti név" : "Original Name"}</th>
                    <th>{isHu ? "Új név (Előnézet)" : "New Name (Preview)"}</th>
                    <th>EXIF</th>
                    <th>{isHu ? "Állapot" : "Status"}</th>
                  </tr>
                </thead>
                <tbody>
                  {(preview?.items ?? []).map((it) => (
                    <tr key={it.source_uri}>
                      <td><code>{it.old_name}</code></td>
                      <td>
                        <code style={{ color: it.conflict ? "#ef4444" : it.changed ? "#16a34a" : "inherit", fontWeight: it.changed ? 600 : 400 }}>
                          {it.new_name}
                        </code>
                      </td>
                      <td className="dict-ref">
                        {[it.exif_date, it.exif_model].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td>
                        {it.conflict ? (
                          <span className="pill-badge warn">
                            <AlertTriangle size={11} /> {it.conflict}
                          </span>
                        ) : it.changed ? (
                          <span className="pill-badge">{tr("Módosul", "Will change")}</span>
                        ) : (
                          <span className="pill-badge muted">{tr("Változatlan", "Unchanged")}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="modal-actions">
              <button className="btn-sm" onClick={onClose} disabled={busy}>
                {isHu ? "Bezárás" : "Close"}
              </button>
              <button
                className="btn-sm primary"
                disabled={
                  busy ||
                  !preview ||
                  preview.changed_count === 0 ||
                  preview.conflict_count > 0
                }
                onClick={handleApply}
              >
                <Play size={13} />
                <span>
                  {isHu
                    ? `Átnevezés indítása (${preview?.changed_count ?? 0} fájl)`
                    : `Apply Rename (${preview?.changed_count ?? 0})`}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="vault-list" style={{ maxHeight: 360, overflowY: "auto" }}>
            {snapshots.length === 0 ? (
              <div className="pane-empty">
                {isHu
                  ? "Még nincs mentett Multi-Rename Snapshot."
                  : "No saved Multi-Rename snapshots yet."}
              </div>
            ) : (
              snapshots.map((s) => (
                <div
                  key={s.id}
                  className="ws-card"
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
                >
                  <div>
                    <strong>Snapshot #{s.id}</strong>
                    <div className="dict-ref">
                      {new Date(s.created_at_ms).toLocaleString(bcp47)} · {s.count} {tr("fájl", "files")} (
                      {s.entries
                        .slice(0, 2)
                        .map((e) => e.old_path.split("/").pop())
                        .join(", ")}
                      {s.count > 2 ? "…" : ""})
                    </div>
                  </div>
                  <button
                    className="btn-sm primary"
                    disabled={busy}
                    onClick={() => handleUndo(s.id)}
                  >
                    <RotateCcw size={13} />
                    <span>{isHu ? "Művelet visszavonása (Undo)" : "Undo Operation"}</span>
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
