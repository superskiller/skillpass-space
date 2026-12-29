import React, { useEffect, useState } from "react";
import { Lock, RefreshCw, Sparkles, Unlock, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FileEntry, FileLockerDto } from "../types/api";
import { fmtBytes } from "./FilePane";

interface FileConvertModalProps {
  mode: "convert" | "lockers";
  entry: FileEntry;
  onClose: () => void;
  onConverted?: (outputPath: string) => void;
  onShowToast?: (msg: string) => void;
}

const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "ico", "tiff"];
const TEXT_EXTS = ["csv", "json", "md", "txt"];
const MDPASS_DOC_EXTS = [
  "pdf", "docx", "doc", "xlsx", "xls", "xlsb", "ods", "pptx", "odt", "odp",
  "rtf", "html", "htm", "xhtml", "mhtml", "epub", "ipynb", "msg", "eml",
  "xml", "rss", "atom", "zip", "tsv", "yaml", "yml", "toml", "sql", "log",
];

export const FileConvertModal: React.FC<FileConvertModalProps> = ({
  mode,
  entry,
  onClose,
  onConverted,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const ext = (entry.extension || entry.name.split(".").pop() || "").toLowerCase();
  const isImage = IMAGE_EXTS.includes(ext);
  const isMdPassDoc = MDPASS_DOC_EXTS.includes(ext);
  const candidates = isImage
    ? [...IMAGE_EXTS.filter((x) => x !== ext), "md"]
    : isMdPassDoc
      ? ["md"]
      : TEXT_EXTS.filter((x) => x !== ext);

  const [targetFmt, setTargetFmt] = useState(candidates[0] || "md");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const [lockers, setLockers] = useState<FileLockerDto[]>([]);
  const [lockersSupported, setLockersSupported] = useState(true);

  useEffect(() => {
    if (mode !== "lockers") return;
    let cancelled = false;
    setBusy(true);
    setErr(null);
    api
      .checkFileLockers(entry.uri)
      .then((res) => {
        if (!cancelled) {
          setLockersSupported(res.supported);
          setLockers(res.lockers ?? []);
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, entry.uri]);

  const handleConvert = async () => {
    setBusy(true);
    setErr(null);
    setDoneMsg(null);
    try {
      const res = await api.convertFileOffline(entry.uri, targetFmt, false);
      const msg = trf("Átalakítva: {0} ({1})", "Converted: {0} ({1})", [
        res.output_path.split(/[/\\]/).pop() || res.output_path,
        fmtBytes(res.bytes),
      ]);
      setDoneMsg(msg);
      onShowToast?.(msg);
      onConverted?.(res.output_path);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {mode === "convert" ? <Sparkles size={18} /> : <Lock size={18} />}
            <h3 style={{ margin: 0 }}>
              {mode === "convert"
                ? tr("Offline fájlátalakítás", "Offline File Converter")
                : tr("Ki zárolja ezt a fájlt?", "Processes Holding This File")}
            </h3>
          </div>
          <button type="button" className="icon-btn" aria-label={tr("Bezárás", "Close")} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="muted-sm" style={{ marginBottom: 10, wordBreak: "break-all" }}>
          {entry.name}
        </div>

        {mode === "convert" ? (
          <div style={{ display: "grid", gap: 10 }}>
            <label style={{ display: "grid", gap: 6, fontSize: 13 }}>
              <span>{tr("Célformátum (100% helyi, felhő nélkül)", "Target format (100% local, offline)")}</span>
              <select
                className="sp-input"
                style={{ height: 36 }}
                value={targetFmt}
                onChange={(e) => setTargetFmt(e.target.value)}
              >
                {candidates.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            {doneMsg && (
              <div className="muted-sm" style={{ color: "#059669" }}>
                {doneMsg}
              </div>
            )}
            {err && <div className="pane-empty err">{err}</div>}
            <div className="modal-actions">
              <button type="button" className="btn-sm" onClick={onClose}>
                {tr("Bezárás", "Close")}
              </button>
              <button type="button" className="btn-sm primary" disabled={busy} onClick={handleConvert}>
                <Sparkles size={13} />{" "}
                {busy ? tr("Átalakítás…", "Converting…") : tr("Átalakítás indítása", "Convert Now")}
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {busy ? (
              <div className="muted-sm">
                <RefreshCw size={13} className="spin" /> {tr("Folyamatok ellenőrzése…", "Checking open handles…")}
              </div>
            ) : !lockersSupported ? (
              <div className="muted-sm">
                {tr(
                  "A zároló folyamat vizsgálat ezen a platformon nem elérhető.",
                  "File-locker inspection is not supported on this platform."
                )}
              </div>
            ) : err ? (
              <div className="pane-empty err">{err}</div>
            ) : lockers.length === 0 ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#059669", fontSize: 13 }}>
                <Unlock size={16} />{" "}
                <span>{tr("Egyetlen folyamat sem zárolja a fájlt.", "No process is holding this file open.")}</span>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 6 }}>
                {lockers.map((l) => (
                  <div
                    key={`${l.pid}-${l.command}`}
                    className="sp-surface-card"
                    style={{ padding: "8px 10px", gap: 2, borderLeft: "3px solid #D97706" }}
                  >
                    <strong style={{ fontSize: 13 }}>{l.command}</strong>
                    <span className="muted-sm">{`PID ${l.pid} · ${l.detail}`}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn-sm primary" onClick={onClose}>
                {tr("Bezárás", "Close")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
