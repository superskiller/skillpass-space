import React, { useMemo, useState } from "react";
import { FilePlus2, FileText, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";

interface NewFileModalProps {
  mode: "md" | "custom";
  dirUri: string;
  existingNames: Set<string>;
  onClose: () => void;
  onCreated: (createdUri: string, openInEditor: boolean) => void;
}

interface FileTemplateSpec {
  ext: string;
  label: string;
  template: (title: string) => string;
}

const FILE_TYPES: FileTemplateSpec[] = [
  { ext: "md", label: ".md", template: (t) => `# ${t}\n\n` },
  { ext: "txt", label: ".txt", template: () => "" },
  { ext: "json", label: ".json", template: () => "{\n  \n}\n" },
  { ext: "csv", label: ".csv", template: () => "id,name,value\n" },
  {
    ext: "html",
    label: ".html",
    template: (t) =>
      `<!doctype html>\n<html lang="hu">\n<head>\n  <meta charset="utf-8" />\n  <title>${t}</title>\n</head>\n<body>\n  \n</body>\n</html>\n`,
  },
  { ext: "ts", label: ".ts", template: () => "export {};\n" },
  { ext: "rs", label: ".rs", template: () => "fn main() {\n    \n}\n" },
  { ext: "py", label: ".py", template: () => "#!/usr/bin/env python3\n\ndef main() -> None:\n    pass\n\nif __name__ == \"__main__\":\n    main()\n" },
  { ext: "sh", label: ".sh", template: () => "#!/usr/bin/env bash\nset -euo pipefail\n\n" },
  { ext: "yaml", label: ".yaml", template: () => "---\n" },
];

function joinChildUri(dirUri: string, name: string): string {
  const cleanDir = dirUri.endsWith("/") ? dirUri : `${dirUri}/`;
  return `${cleanDir}${name}`;
}

function replaceExtension(filename: string, newExt: string): string {
  const extClean = newExt.replace(/^\.+/, "");
  if (!extClean) return filename;
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf(".");
  if (dotIdx > 0) {
    return `${trimmed.slice(0, dotIdx)}.${extClean}`;
  }
  return `${trimmed}.${extClean}`;
}

export const NewFileModal: React.FC<NewFileModalProps> = ({
  mode,
  dirUri,
  existingNames,
  onClose,
  onCreated,
}) => {
  const { tr } = useI18n();

  const [filename, setFilename] = useState<string>(() => {
    if (mode === "md") {
      return tr("jegyzet.md", "note.md");
    }
    return tr("uj-fajl.txt", "new-file.txt");
  });
  const [selectedExt, setSelectedExt] = useState<string>(mode === "md" ? "md" : "txt");
  const [customExt, setCustomExt] = useState("");
  const [useTemplate, setUseTemplate] = useState(true);
  const [openInEditor, setOpenInEditor] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = filename.trim();
  const alreadyExists = useMemo(
    () => trimmedName.length > 0 && existingNames.has(trimmedName.toLowerCase()),
    [existingNames, trimmedName]
  );

  const handleSelectChip = (ext: string) => {
    setSelectedExt(ext);
    setFilename((prev) => replaceExtension(prev || "fajl", ext));
  };

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    if (!trimmedName || trimmedName === "." || trimmedName === "..") {
      setError(tr("Adj meg érvényes fájlnevet.", "Please enter a valid file name."));
      return;
    }
    if (trimmedName.includes("/") || trimmedName.includes("\\")) {
      setError(
        tr("A fájlnév nem tartalmazhat / vagy \\ karaktert.", "File name cannot contain / or \\ characters.")
      );
      return;
    }

    const dotIdx = trimmedName.lastIndexOf(".");
    const baseTitle = dotIdx > 0 ? trimmedName.slice(0, dotIdx) : trimmedName;
    const extLower =
      dotIdx > 0 ? trimmedName.slice(dotIdx + 1).toLowerCase() : selectedExt.toLowerCase();
    const spec = FILE_TYPES.find((f) => f.ext === extLower);
    const content = useTemplate ? (spec ? spec.template(baseTitle) : "") : "";

    setBusy(true);
    try {
      const targetUri = joinChildUri(dirUri, trimmedName);
      await api.writeText(targetUri, content);
      onCreated(targetUri, openInEditor);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-md" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            {mode === "md" ? <FileText size={16} /> : <FilePlus2 size={16} />}
            {mode === "md"
              ? tr("Új Markdown fájl (.md) — F1", "New Markdown File (.md) — F1")
              : tr("Új fájl létrehozása — F2", "Create New File — F2")}
          </strong>
          <button className="icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <form className="modal-body" onSubmit={handleCreate}>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            {tr("Célmappa:", "Target folder:")} <code>{dirUri}</code>
          </div>

          {mode === "custom" && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                {tr("Fájltípus / sablon választása", "File type / template")}
              </div>
              <div className="type-chip-row">
                {FILE_TYPES.map((ft) => (
                  <button
                    type="button"
                    key={ft.ext}
                    className={`type-chip ${selectedExt === ft.ext ? "active" : ""}`}
                    onClick={() => handleSelectChip(ft.ext)}
                  >
                    {ft.label}
                  </button>
                ))}
                <input
                  className="path-input"
                  style={{ width: 92, padding: "4px 8px", fontSize: 12 }}
                  placeholder={tr(".egyéb", ".other")}
                  value={customExt}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomExt(val);
                    const cleaned = val.trim().replace(/^\.+/, "");
                    if (cleaned) {
                      setSelectedExt(cleaned);
                      setFilename((prev) => replaceExtension(prev || "fajl", cleaned));
                    }
                  }}
                />
              </div>
            </div>
          )}

          <label className="modal-field">
            <span>{tr("Fájlnév", "File name")}</span>
            <input
              className="path-input"
              autoFocus
              value={filename}
              onFocus={(e) => {
                const dot = e.currentTarget.value.lastIndexOf(".");
                if (dot > 0) e.currentTarget.setSelectionRange(0, dot);
              }}
              onChange={(e) => setFilename(e.target.value)}
            />
          </label>

          {alreadyExists && (
            <div className="sp-auth-warn">
              {tr("Ilyen nevű fájl már létezik ebben a mappában — mentéskor felül lesz írva.", "A file with this name already exists here — creating will overwrite it.")}
            </div>
          )}

          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12.5 }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={useTemplate}
                onChange={(e) => setUseTemplate(e.target.checked)}
              />
              <span>{tr("Kezdő sablon beszúrása", "Insert starter template")}</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <input
                type="checkbox"
                checked={openInEditor}
                onChange={(e) => setOpenInEditor(e.target.checked)}
              />
              <span>{tr("Megnyitás szerkesztőben (F4)", "Open in editor right away (F4)")}</span>
            </label>
          </div>

          {error && <div className="sp-auth-err">{error}</div>}

          <div className="modal-actions">
            <button type="button" className="btn-sm" onClick={onClose}>
              {tr("Mégse", "Cancel")}
            </button>
            <button type="submit" className="btn-sm primary" disabled={busy}>
              {busy
                ? tr("Létrehozás…", "Creating…")
                : tr("Fájl létrehozása", "Create File")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
