import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Brain,
  Check,
  Copy,
  EyeOff,
  FileCode2,
  FolderOpen,
  Globe,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Edit3,
  AlertTriangle,
} from "lucide-react";
import { api } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { KitCard, KitOptionToggleCard, KitTruncate } from "./DesignKit";
import { AppIconBadge } from "../utils/appIcons";
import { useI18n } from "../i18n/I18nContext";
import type {
  MdPassBatchRes,
  MdPassConvertRes,
  MdPassFormatsDto,
} from "../types/api";

interface MDPassViewProps {
  isMobile?: boolean;
  defaultPath?: string | null;
  initialTargetPath?: string | null;
  onClearInitialTarget?: () => void;
  onShowToast: (msg: string) => void;
  onOpenAnonimPassWithPath?: (path: string) => void;
  onOpenBrainPass?: () => void;
  onOpenFileInEditPass?: (uri: string) => void;
}

type MdTab = "file" | "url" | "cli";
type OutputViewMode = "preview" | "raw";

/** Safe React-only Markdown line renderer (zero innerHTML / dangerouslySetInnerHTML). */
const SafeMarkdownPreview: React.FC<{ markdown: string }> = ({ markdown }) => {
  const blocks = useMemo(() => {
    const lines = markdown.split("\n");
    const out: Array<{ kind: string; content: string; lang?: string; level?: number }> = [];
    let inCode = false;
    let codeLang = "";
    let codeBuf: string[] = [];
    for (const line of lines) {
      if (line.startsWith("```")) {
        if (!inCode) {
          inCode = true;
          codeLang = line.slice(3).trim();
          codeBuf = [];
        } else {
          out.push({ kind: "code", content: codeBuf.join("\n"), lang: codeLang });
          inCode = false;
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(line);
        continue;
      }
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        out.push({ kind: "heading", level: h[1].length, content: h[2] });
      } else if (/^\s*[-*]\s+/.test(line)) {
        out.push({ kind: "bullet", content: line.replace(/^\s*[-*]\s+/, "") });
      } else if (line.startsWith("|")) {
        out.push({ kind: "table", content: line });
      } else if (line.trim() === "") {
        out.push({ kind: "spacer", content: "" });
      } else {
        out.push({ kind: "p", content: line });
      }
    }
    if (inCode && codeBuf.length > 0) {
      out.push({ kind: "code", content: codeBuf.join("\n"), lang: codeLang });
    }
    return out;
  }, [markdown]);

  return (
    <div style={{ display: "grid", gap: 6, fontSize: 13, lineHeight: 1.55, wordBreak: "break-word" }}>
      {blocks.slice(0, 600).map((b, i) => {
        if (b.kind === "spacer") return <div key={i} style={{ height: 4 }} />;
        if (b.kind === "heading") {
          const sz = Math.max(13, 21 - (b.level ?? 1) * 1.4);
          return (
            <div key={i} style={{ fontWeight: 700, fontSize: sz, marginTop: b.level === 1 ? 4 : 8 }}>
              {b.content}
            </div>
          );
        }
        if (b.kind === "bullet") {
          return (
            <div key={i} style={{ display: "flex", gap: 8, paddingLeft: 6 }}>
              <span style={{ opacity: 0.6 }}>•</span>
              <span>{b.content}</span>
            </div>
          );
        }
        if (b.kind === "code") {
          return (
            <pre
              key={i}
              style={{
                margin: "4px 0",
                padding: "10px 12px",
                borderRadius: 8,
                background: "var(--sp-bg-subtle, rgba(0,0,0,0.04))",
                border: "1px solid var(--sp-border, rgba(0,0,0,0.08))",
                fontFamily: "var(--sp-font-mono, monospace)",
                fontSize: 12,
                overflowX: "auto",
              }}
            >
              {b.content}
            </pre>
          );
        }
        if (b.kind === "table") {
          return (
            <div
              key={i}
              style={{
                fontFamily: "var(--sp-font-mono, monospace)",
                fontSize: 12,
                padding: "2px 6px",
                background: "var(--sp-bg-subtle, rgba(0,0,0,0.025))",
                borderRadius: 4,
                overflowX: "auto",
                whiteSpace: "pre",
              }}
            >
              {b.content}
            </div>
          );
        }
        return <div key={i}>{b.content}</div>;
      })}
      {blocks.length > 600 && (
        <div className="muted-sm">
          {`… (${blocks.length - 600} more lines — switch to Raw view to copy full output)`}
        </div>
      )}
    </div>
  );
};

export const MDPassView: React.FC<MDPassViewProps> = ({
  isMobile = false,
  defaultPath,
  initialTargetPath,
  onClearInitialTarget,
  onShowToast,
  onOpenAnonimPassWithPath,
  onOpenBrainPass,
  onOpenFileInEditPass,
}) => {
  const { tr, trf } = useI18n();
  const [tab, setTab] = useState<MdTab>("file");
  const [formats, setFormats] = useState<MdPassFormatsDto | null>(null);
  const [loadingFmts, setLoadingFmts] = useState(false);

  const [sourcePath, setSourcePath] = useState(
    () => initialTargetPath || defaultPath?.replace(/^local:\/\//, "") || ""
  );
  const [outputDir, setOutputDir] = useState("");
  const [batchMode, setBatchMode] = useState(false);
  const [recursive, setRecursive] = useState(true);
  const [pickerFor, setPickerFor] = useState<"source" | "output" | null>(null);

  const [urlInput, setUrlInput] = useState("");
  const [rawInput, setRawInput] = useState("");
  const [rawExt, setRawExt] = useState("html");

  const [enableOcr, setEnableOcr] = useState(false);
  const [visionModel, setVisionModel] = useState("");
  const [recurseZip, setRecurseZip] = useState(true);
  const [saveMd, setSaveMd] = useState(false);
  const [anonymize, setAnonymize] = useState(false);
  const [indexInBrain, setIndexInBrain] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MdPassConvertRes | null>(null);
  const [batchResult, setBatchResult] = useState<MdPassBatchRes | null>(null);
  const [viewMode, setViewMode] = useState<OutputViewMode>("preview");
  const [showAnonOutput, setShowAnonOutput] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadFormats = useCallback(async () => {
    setLoadingFmts(true);
    try {
      const dto = await api.mdpassFormats();
      setFormats(dto);
    } catch {
      // Keep UI functional even if daemon is starting.
    } finally {
      setLoadingFmts(false);
    }
  }, []);

  useEffect(() => {
    void loadFormats();
  }, [loadFormats]);

  useEffect(() => {
    if (initialTargetPath) {
      setSourcePath(initialTargetPath.replace(/^local:\/\//, ""));
      setTab("file");
      setBatchMode(false);
      onClearInitialTarget?.();
    }
  }, [initialTargetPath, onClearInitialTarget]);

  const copyText = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onShowToast(tr("Vágólapra másolva", "Copied to clipboard"));
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      onShowToast(tr("Másolás sikertelen", "Copy failed"));
    }
  };

  const handleConvertFileOrBatch = async () => {
    if (!sourcePath.trim()) {
      setError(tr("Adj meg egy fájl- vagy mappaútvonalat.", "Please choose a file or folder path."));
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    setBatchResult(null);
    try {
      if (batchMode) {
        const res = await api.mdpassBatch({
          dir: sourcePath.trim(),
          recursive,
          output_dir: outputDir.trim(),
          enable_ocr: enableOcr,
          vision_model: visionModel.trim(),
          anonymize,
          index_in_brain: indexInBrain,
        });
        setBatchResult(res);
        onShowToast(
          trf("MDPass köteg kész: {0}/{1} fájl", "MDPass batch complete: {0}/{1} files", [
            res.converted,
            res.total,
          ])
        );
      } else {
        const res = await api.mdpassConvert({
          source_path: sourcePath.trim(),
          enable_ocr: enableOcr,
          vision_model: visionModel.trim(),
          recurse_zip: recurseZip,
          save_md: saveMd,
          output_dir: outputDir.trim(),
          anonymize,
          index_in_brain: indexInBrain,
        });
        setResult(res);
        setShowAnonOutput(Boolean(res.markdown_anonymized));
        onShowToast(
          trf("Átalakítva ({0}) · {1} ms", "Converted ({0}) · {1} ms", [
            res.converter,
            res.elapsed_ms,
          ])
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleConvertUrlOrPaste = async () => {
    if (!urlInput.trim() && !rawInput.trim()) {
      setError(tr("Adj meg egy URL-t vagy illessz be tartalmat.", "Enter a URL or paste content."));
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.mdpassConvert(
        urlInput.trim()
          ? {
              url: urlInput.trim(),
              allow_network: true,
              enable_ocr: enableOcr,
              vision_model: visionModel.trim(),
              save_md: saveMd,
              output_dir: outputDir.trim(),
              anonymize,
              index_in_brain: indexInBrain,
            }
          : {
              raw_content: rawInput,
              ext_hint: rawExt,
              filename_hint: `pasted.${rawExt}`,
              save_md: saveMd,
              output_dir: outputDir.trim(),
              anonymize,
              index_in_brain: indexInBrain,
            }
      );
      setResult(res);
      setShowAnonOutput(Boolean(res.markdown_anonymized));
      onShowToast(
        trf("Átalakítva ({0}) · ~{1} token", "Converted ({0}) · ~{1} tokens", [
          res.converter,
          res.token_estimate,
        ])
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const activeMarkdown = result
    ? showAnonOutput && result.markdown_anonymized
      ? result.markdown_anonymized
      : result.markdown
    : "";

  const cliSnippets = [
    {
      id: "single",
      title: tr("Egyetlen fájl → Markdown", "Single file → Markdown"),
      cmd: "mdpass szerzodes.pdf -o szerzodes.md",
    },
    {
      id: "pipe",
      title: tr("Stdin pipe (HTML / CSV / JSON)", "Stdin pipe (HTML / CSV / JSON)"),
      cmd: "cat data.csv | mdpass - --ext csv",
    },
    {
      id: "batch",
      title: tr("Teljes mappa kötegelt átírása", "Batch convert directory"),
      cmd: "mdpass batch ./docs -o ./md_out --recursive --ocr",
    },
    {
      id: "mcp",
      title: tr("Önálló MCP szerver (stdio)", "Standalone MCP server (stdio)"),
      cmd: "mdpass mcp --transport stdio",
    },
  ];

  return (
    <div className="suite-page" style={{ gap: 14 }}>
      {/* Header */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="mdpass" size="lg" />
          <div style={{ minWidth: 0 }}>
            <h2>{"MDPass"}</h2>
            <div className="muted-sm">
              {tr(
                "Tiszta Rust MarkItDown motor — PDF, Office, EPUB, EML/MSG, HTML, ZIP, kép/hang → Markdown (önálló + AnonimPass híd)",
                "Pure-Rust MarkItDown engine — PDF, Office, EPUB, EML/MSG, HTML, ZIP, media → Markdown (standalone + AnonimPass bridge)"
              )}
            </div>
          </div>
        </div>
        <div className="sp-mod-actions">
          {formats && (
            <span
              className="sp-chip"
              style={{
                background: "rgba(5, 150, 105, 0.12)",
                color: "#059669",
                fontWeight: 600,
              }}
            >
              {`${formats.extensions_count} ${tr("formátum", "formats")}`}
            </span>
          )}
          {onOpenAnonimPassWithPath && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => onOpenAnonimPassWithPath(sourcePath.trim())}
            >
              <EyeOff size={14} /> <span>{"AnonimPass"}</span>
            </button>
          )}
          {onOpenBrainPass && (
            <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
              <Brain size={14} /> <span>{"BrainPass"}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadFormats()}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={15} className={loadingFmts ? "spin" : ""} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "file"}
          className={`sp-pill-tab ${tab === "file" ? "active" : ""}`}
          onClick={() => setTab("file")}
        >
          <FileCode2 size={14} />
          <span>{tr("Fájl / Mappa", "File / Folder")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "url"}
          className={`sp-pill-tab ${tab === "url" ? "active" : ""}`}
          onClick={() => setTab("url")}
        >
          <Globe size={14} />
          <span>{tr("URL / Beillesztés", "URL / Paste")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "cli"}
          className={`sp-pill-tab ${tab === "cli" ? "active" : ""}`}
          onClick={() => setTab("cli")}
        >
          <Terminal size={14} />
          <span>{tr("CLI & MCP", "CLI & MCP")}</span>
        </button>
      </div>

      {tab === "file" && (
        <KitCard>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="sp-input"
                style={{ flex: 1, minWidth: isMobile ? 160 : 280 }}
                value={sourcePath}
                onChange={(e) => setSourcePath(e.target.value)}
                placeholder={tr(
                  "Válassz fájlt vagy mappát (pl. szerzodes.pdf, jelentes.docx, tabla.xlsx)…",
                  "Choose a file or folder (e.g. contract.pdf, report.docx, sheet.xlsx)…"
                )}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => setPickerFor("source")}
              >
                <FolderOpen size={14} /> <span>{tr("Tallózás", "Browse")}</span>
              </button>
              <button
                type="button"
                className="btn-sm primary"
                disabled={busy}
                onClick={() => void handleConvertFileOrBatch()}
              >
                {busy ? <Loader2 size={14} className="spin" /> : <FileCode2 size={14} />}
                <span>
                  {busy
                    ? tr("Feldolgozás…", "Converting…")
                    : batchMode
                      ? tr("Köteg konvertálása", "Convert Folder")
                      : tr("Konvertálás Markdownba", "Convert to Markdown")}
                </span>
              </button>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: isMobile ? "1fr" : "repeat(3, minmax(0, 1fr))",
                gap: 8,
              }}
            >
              <KitOptionToggleCard
                checked={anonymize}
                onChange={setAnonymize}
                icon={<EyeOff size={15} />}
                title={tr("Anonimizálás (AnonimPass)", "Anonymize (AnonimPass)")}
                description={tr("PII és üzleti titkok lokális maszkolása", "Local PII & trade-secret masking")}
              />
              <KitOptionToggleCard
                checked={indexInBrain}
                onChange={setIndexInBrain}
                icon={<Brain size={15} />}
                title={tr("BrainPass indexelés", "Index in BrainPass")}
                description={tr("Kereshető FTS5 tudásbázis mentés", "Save to FTS5 knowledge brain")}
              />
              <KitOptionToggleCard
                checked={saveMd}
                onChange={setSaveMd}
                icon={<ShieldCheck size={15} />}
                title={tr("Mentés .md fájlba", "Export .md file")}
                description={tr("Kimenet fájlként is elmentve", "Write .md / .anon.md to disk")}
              />
              <KitOptionToggleCard
                checked={batchMode}
                onChange={setBatchMode}
                icon={<FolderOpen size={15} />}
                title={tr("Kötegelt mappa mód", "Batch folder mode")}
                description={tr("Teljes mappa feldolgozása", "Convert every supported file")}
              />
              <KitOptionToggleCard
                checked={enableOcr}
                onChange={setEnableOcr}
                icon={<FileCode2 size={15} />}
                title={tr("Lokális OCR / Vision", "Local OCR / Vision")}
                description={tr("Tesseract vagy helyi Ollama", "Tesseract or local Ollama")}
              />
              <KitOptionToggleCard
                checked={recurseZip}
                onChange={setRecurseZip}
                icon={<ShieldCheck size={15} />}
                title={tr("ZIP rekurzív kibontás", "Recursive ZIP conversion")}
                description={tr("Bomba- és traversal-védelemmel", "With bomb & traversal limits")}
              />
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {(saveMd || batchMode) && (
                <>
                  <input
                    className="sp-input"
                    style={{ flex: 1, minWidth: 200 }}
                    value={outputDir}
                    onChange={(e) => setOutputDir(e.target.value)}
                    placeholder={tr(
                      "Kimeneti mappa (üresen: forrás mellett)",
                      "Output folder (optional — defaults next to source)"
                    )}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setPickerFor("output")}
                  >
                    <FolderOpen size={14} />
                  </button>
                </>
              )}
              {batchMode && (
                <label className="muted-sm" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={recursive}
                    onChange={(e) => setRecursive(e.target.checked)}
                  />
                  {tr("Almappák is", "Include subfolders")}
                </label>
              )}
              {enableOcr && (
                <input
                  className="sp-input"
                  style={{ width: isMobile ? "100%" : 220 }}
                  value={visionModel}
                  onChange={(e) => setVisionModel(e.target.value)}
                  placeholder={tr("Vision modell (pl. qwen2.5vl:7b)", "Vision model (e.g. qwen2.5vl:7b)")}
                />
              )}
            </div>
          </div>
        </KitCard>
      )}

      {tab === "url" && (
        <KitCard>
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="sp-input"
                style={{ flex: 1, minWidth: 220 }}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={tr(
                  "https://... (SSRF-védett letöltés, Wikipedia / YouTube / HTML támogatás)",
                  "https://... (SSRF-checked fetch, Wikipedia / YouTube / HTML)"
                )}
              />
              <button
                type="button"
                className="btn-sm primary"
                disabled={busy}
                onClick={() => void handleConvertUrlOrPaste()}
              >
                {busy ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}
                <span>{tr("Konvertálás", "Convert")}</span>
              </button>
            </div>
            <div className="muted-sm">{tr("Vagy illessz be nyers szöveget / HTML / CSV / JSON tartalmat:", "Or paste raw HTML / CSV / JSON / XML text:")}</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <select
                className="sp-input"
                style={{ width: 140 }}
                value={rawExt}
                onChange={(e) => setRawExt(e.target.value)}
              >
                <option value="html">HTML</option>
                <option value="csv">CSV</option>
                <option value="tsv">TSV</option>
                <option value="json">JSON</option>
                <option value="rss">RSS / Atom</option>
                <option value="rtf">RTF</option>
                <option value="eml">EML</option>
                <option value="txt">TXT</option>
              </select>
              <label className="muted-sm" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={anonymize}
                  onChange={(e) => setAnonymize(e.target.checked)}
                />
                {tr("Anonimizálás (AnonimPass)", "Anonymize (AnonimPass)")}
              </label>
            </div>
            <textarea
              className="sp-input"
              rows={6}
              style={{ fontFamily: "var(--sp-font-mono, monospace)", fontSize: 12, padding: 10 }}
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              placeholder={tr("Illessz be tartalmat ide…", "Paste content here…")}
            />
          </div>
        </KitCard>
      )}

      {tab === "cli" && (
        <div style={{ display: "grid", gap: 10 }}>
          <KitCard>
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {tr("Önálló MDPass CLI & MCP szerver (0 SkillPass függőség)", "Standalone MDPass CLI & MCP Server (zero SkillPass deps)")}
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile ? "1fr" : "repeat(2, minmax(0, 1fr))",
                  gap: 8,
                }}
              >
                {cliSnippets.map((s) => (
                  <div
                    key={s.id}
                    className="sp-surface-card"
                    style={{ padding: 10, gap: 6 }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>{s.title}</strong>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void copyText(s.cmd, s.id)}
                        title={tr("Másolás", "Copy")}
                      >
                        {copiedId === s.id ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                      </button>
                    </div>
                    <code style={{ fontSize: 12, wordBreak: "break-all" }}>{s.cmd}</code>
                  </div>
                ))}
              </div>
            </div>
          </KitCard>

          {formats && (
            <KitCard>
              <div style={{ display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <strong style={{ fontSize: 14 }}>
                    {tr("Támogatott konverterek", "Supported Converters")} ({formats.formats.length})
                  </strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", fontSize: 11 }}>
                    <span className="sp-chip">{`tesseract: ${formats.local_backends.has_tesseract ? "OK" : "—"}`}</span>
                    <span className="sp-chip">{`ffmpeg: ${formats.local_backends.has_ffmpeg ? "OK" : "—"}`}</span>
                    <span className="sp-chip">{`whisper: ${formats.local_backends.has_whisper ? "OK" : "—"}`}</span>
                    <span className="sp-chip">{`pdftoppm: ${formats.local_backends.has_pdftoppm ? "OK" : "—"}`}</span>
                  </div>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: isMobile ? "1fr" : "repeat(2, minmax(0, 1fr))",
                    gap: 6,
                  }}
                >
                  {formats.formats.map((f) => (
                    <div
                      key={f.converter}
                      style={{
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "1px solid var(--sp-border, rgba(0,0,0,0.08))",
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                        <strong>{f.converter}</strong>
                        <span className="muted-sm">{f.extensions.map((x) => `.${x}`).join(" ")}</span>
                      </div>
                      <div className="muted-sm" style={{ marginTop: 2 }}>
                        {f.notes}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </KitCard>
          )}
        </div>
      )}

      {error && (
        <KitCard>
          <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#DC2626", fontSize: 13 }}>
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        </KitCard>
      )}

      {/* Batch result */}
      {batchResult && (
        <KitCard>
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <strong>
                {trf("Kötegelt eredmény: {0} sikeres, {1} hibás / {2} összesen", "Batch result: {0} converted, {1} failed / {2} total", [
                  batchResult.converted,
                  batchResult.failed,
                  batchResult.total,
                ])}
              </strong>
            </div>
            <div style={{ display: "grid", gap: 4, maxHeight: 320, overflowY: "auto" }}>
              {batchResult.items.map((it) => (
                <div
                  key={it.source_path}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 8px",
                    borderRadius: 6,
                    border: "1px solid var(--sp-border, rgba(0,0,0,0.08))",
                    fontSize: 12,
                  }}
                >
                  <KitTruncate text={it.source_path.split(/[/\\]/).pop() || it.source_path} />
                  <span className="muted-sm" style={{ whiteSpace: "nowrap" }}>
                    {it.ok
                      ? `${it.converter} · ~${it.token_estimate} tok${it.pii_tokens_count ? ` · ${it.pii_tokens_count} PII` : ""}`
                      : `ERR: ${it.error}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </KitCard>
      )}

      {/* Single conversion result */}
      {result && (
        <KitCard>
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span className="sp-chip" style={{ fontWeight: 600 }}>{result.converter}</span>
                <span className="sp-chip">{`${result.char_count} chars`}</span>
                <span className="sp-chip">{`~${result.token_estimate} tokens`}</span>
                <span className="sp-chip">{`${result.elapsed_ms} ms`}</span>
                {result.ocr_candidate && (
                  <span className="sp-chip" style={{ color: "#D97706" }}>
                    {tr("OCR javasolt", "OCR candidate")}
                  </span>
                )}
                {result.markdown_anonymized && (
                  <span className="sp-chip" style={{ color: "#DB2777" }}>
                    {`${result.pii_tokens_count} PII · ${result.secrets_redacted_count} secret`}
                  </span>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {result.markdown_anonymized && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setShowAnonOutput((v) => !v)}
                  >
                    <EyeOff size={13} />
                    <span>{showAnonOutput ? tr("Anonim nézet", "Anonymized") : tr("Eredeti MD", "Original MD")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setViewMode((m) => (m === "preview" ? "raw" : "preview"))}
                >
                  {viewMode === "preview" ? tr("Nyers MD", "Raw MD") : tr("Előnézet", "Preview")}
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => void copyText(activeMarkdown, "output")}
                >
                  {copiedId === "output" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{tr("Másolás", "Copy")}</span>
                </button>
                {onOpenAnonimPassWithPath && sourcePath.trim() && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => onOpenAnonimPassWithPath(sourcePath.trim())}
                  >
                    <EyeOff size={13} /> <span>{"AnonimPass"}</span>
                  </button>
                )}
                {onOpenFileInEditPass && result.output_md_path && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => onOpenFileInEditPass(`local://${result.output_md_path}`)}
                  >
                    <Edit3 size={13} /> <span>{"EditPass"}</span>
                  </button>
                )}
              </div>
            </div>

            {result.output_md_path && (
              <div className="muted-sm">
                {`${tr("Mentve", "Saved")}: ${result.output_md_path}`}
              </div>
            )}
            {result.warnings.length > 0 && (
              <div className="muted-sm" style={{ color: "#D97706" }}>
                {result.warnings.join(" · ")}
              </div>
            )}

            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--sp-border, rgba(0,0,0,0.08))",
                background: "var(--sp-bg-card, #fff)",
                maxHeight: 520,
                overflowY: "auto",
              }}
            >
              {viewMode === "preview" ? (
                <SafeMarkdownPreview markdown={activeMarkdown} />
              ) : (
                <pre
                  style={{
                    margin: 0,
                    fontFamily: "var(--sp-font-mono, monospace)",
                    fontSize: 12,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {activeMarkdown}
                </pre>
              )}
            </div>
          </div>
        </KitCard>
      )}

      {pickerFor && (
        <FolderPickerModal
          title={
            pickerFor === "source"
              ? tr("Forrás fájl vagy mappa kiválasztása", "Select source file or folder")
              : tr("Kimeneti mappa kiválasztása", "Select output folder")
          }
          allowFiles={pickerFor === "source"}
          initialUri={pickerFor === "source" ? sourcePath : outputDir}
          returnFormat="path"
          onClose={() => setPickerFor(null)}
          onSelect={(picked) => {
            const clean = picked.replace(/^local:\/\//, "");
            if (pickerFor === "source") {
              setSourcePath(clean);
            } else {
              setOutputDir(clean);
            }
            setPickerFor(null);
          }}
        />
      )}
    </div>
  );
};
