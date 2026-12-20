import React, { useEffect, useState } from "react";
import {
  Camera,
  Check,
  Copy,
  Edit3,
  Eye,
  FileCode2,
  FileText,
  Folder,
  Hash,
  Sparkles,
} from "lucide-react";
import { api, getRawFileUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FileEntry, FileInspectResponse, PreviewPayload } from "../types/api";
import { fmtBytes } from "./FilePane";

interface InspectorPaneProps {
  entry: FileEntry | null;
  onView: (entry: FileEntry) => void;
  onEdit: (entry: FileEntry) => void;
  onMultiRename: (entry: FileEntry) => void;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  entry,
  onView,
  onEdit,
  onMultiRename,
}) => {
  const { t, tr } = useI18n();
  const [inspect, setInspect] = useState<FileInspectResponse | null>(null);
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [rawUrl, setRawUrl] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  const isImg = entry ? IMAGE_EXTS.has(entry.extension.toLowerCase()) : false;

  useEffect(() => {
    let alive = true;
    setInspect(null);
    setPreview(null);
    setRawUrl(null);
    if (!entry) return;

    (async () => {
      if (entry.uri.startsWith("local://")) {
        api
          .opsInspect(entry.uri, entry.size <= 32 * 1024 * 1024)
          .then((res) => {
            if (alive) setInspect(res);
          })
          .catch(() => {});
      }
      if (!entry.is_dir) {
        if (isImg) {
          getRawFileUrl(entry.uri)
            .then((u) => {
              if (alive) setRawUrl(u);
            })
            .catch(() => {});
        } else {
          api
            .preview(entry.uri)
            .then((p) => {
              if (alive) setPreview(p);
            })
            .catch(() => {});
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [entry, isImg]);

  return (
    <aside className="inspector-pane">
      <div className="inspector-head">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Sparkles size={13} />
          <strong>{t("inspector.title")}</strong>
        </span>
        {entry && (
          <div style={{ display: "flex", gap: 4 }}>
            <button
              className="btn-sm"
              onClick={() => onView(entry)}
              title="F3"
            >
              <Eye size={12} />
            </button>
            {!entry.is_dir && (
              <button
                className="btn-sm"
                onClick={() => onEdit(entry)}
                title="F4"
              >
                <Edit3 size={12} />
              </button>
            )}
          </div>
        )}
      </div>

      {!entry ? (
        <div className="pane-empty">{t("inspector.empty")}</div>
      ) : (
        <div className="inspector-body">
          <div className="inspector-preview-box">
            {entry.is_dir ? (
              <div className="inspector-dir-hero">
                <Folder size={34} className="ico-dir" />
                <span>{entry.name}</span>
              </div>
            ) : isImg && rawUrl ? (
              <img src={rawUrl} alt={entry.name} className="inspector-img" />
            ) : typeof preview?.text_preview === "string" ? (
              <pre className="inspector-text-snippet">
                {preview.text_preview.slice(0, 1400)}
              </pre>
            ) : (
              <div className="inspector-dir-hero">
                {preview?.mime_hint?.includes("json") ? (
                  <FileCode2 size={28} />
                ) : (
                  <FileText size={28} />
                )}
                <span>{entry.extension.toUpperCase() || tr("FÁJL", "FILE")}</span>
              </div>
            )}
          </div>

          <div className="inspector-meta-list">
            <div className="inspector-meta-row">
              <span>{t("pane.col.name")}</span>
              <strong title={entry.path}>{entry.name}</strong>
            </div>
            <div className="inspector-meta-row">
              <span>{t("pane.col.size")}</span>
              <span className="mono-num">
                {entry.is_dir ? "—" : fmtBytes(entry.size)}
              </span>
            </div>
            {inspect?.line_count !== null && inspect?.line_count !== undefined && (
              <div className="inspector-meta-row">
                <span>{tr("Sorok", "Lines")}</span>
                <span className="mono-num">{inspect.line_count}</span>
              </div>
            )}
            <div className="inspector-meta-row">
              <span>3-2-1</span>
              <span>
                {entry.badges.redundancy === "green_three_plus"
                  ? tr("🟢 3+ másolat", "🟢 3+ copies")
                  : entry.badges.redundancy === "yellow_two_copies"
                    ? tr("🟡 2 másolat", "🟡 2 copies")
                    : entry.badges.redundancy === "red_one_copy"
                      ? tr("🔴 1 másolat", "🔴 1 copy")
                      : tr("⚪ Helyi", "⚪ Local")}
              </span>
            </div>
            {entry.badges.share_mode && (
              <div className="inspector-meta-row">
                <span>{t("shell.sync")}</span>
                <code>{entry.badges.share_mode}</code>
              </div>
            )}
          </div>

          {inspect?.exif && (
            <div className="inspector-card">
              <div className="inspector-card-title">
                <Camera size={12} />
                <span>{t("inspector.exif")}</span>
              </div>
              {inspect.exif.date_taken && (
                <div className="dict-ref">📅 {inspect.exif.date_taken}</div>
              )}
              {(inspect.exif.camera_make || inspect.exif.camera_model) && (
                <div className="dict-ref">
                  📷 {[inspect.exif.camera_make, inspect.exif.camera_model].filter(Boolean).join(" ")}
                </div>
              )}
            </div>
          )}

          {!entry.is_dir && (
            <div className="inspector-card">
              <div className="inspector-card-title">
                <Hash size={12} />
                <span>{t("inspector.hash")}</span>
              </div>
              {inspect?.blake3 ? (
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <code className="hash-code" title={inspect.blake3}>
                    {inspect.blake3.slice(0, 18)}…{inspect.blake3.slice(-8)}
                  </code>
                  <button
                    className="icon-btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(inspect.blake3!);
                      setCopiedHash(true);
                      window.setTimeout(() => setCopiedHash(false), 1500);
                    }}
                    title={tr("BLAKE3 másolása", "Copy BLAKE3")}
                  >
                    {copiedHash ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              ) : (
                <button
                  className="btn-sm"
                  onClick={() =>
                    api.opsInspect(entry.uri, true).then(setInspect).catch(() => {})
                  }
                >
                  {tr("BLAKE3 számítása", "Compute BLAKE3")}
                </button>
              )}
            </div>
          )}

          {entry.uri.startsWith("local://") && (
            <button
              className="btn-sm"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={() => onMultiRename(entry)}
            >
              <span>{t("ops.rename")}</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );
};
