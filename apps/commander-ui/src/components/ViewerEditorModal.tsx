import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Code2,
  Edit3,
  ExternalLink,
  Eye,
  GitBranch,
  GitCommit,
  Maximize2,
  Minimize2,
  Music,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Table,
  X,
} from "lucide-react";
import { api, fetchRawText, getRawFileUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { EditorPrefsSection, FileEntry, GitStatusDto } from "../types/api";
import { fmtShortcut } from "../utils/platform";

interface ViewerEditorModalProps {
  entry: FileEntry;
  initialMode: "view" | "edit";
  editorPrefs?: EditorPrefsSection;
  onUpdateEditorPrefs?: (prefs: EditorPrefsSection) => void;
  onSaved: () => void;
  onClose: () => void;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"]);
const PDF_EXTS = new Set(["pdf"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv", "mkv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);
const MD_EXTS = new Set(["md", "markdown"]);
const CSV_EXTS = new Set(["csv", "tsv"]);

const CSV_COL_COLORS = [
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#9333ea",
  "#db2777",
  "#0891b2",
  "#ea580c",
  "#4f46e5",
];

function renderInlineMarkdown(line: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(<em key={`${keyPrefix}-i-${idx++}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      parts.push(<del key={`${keyPrefix}-s-${idx++}`}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={`${keyPrefix}-c-${idx++}`} className="md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("[")) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (m) {
        parts.push(
          <a
            key={`${keyPrefix}-a-${idx++}`}
            href={m[2]}
            target="_blank"
            rel="noreferrer"
            className="md-link"
          >
            {m[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

const MarkdownPreview: React.FC<{ content: string }> = ({ content }) => {
  const blocks = useMemo(() => {
    const lines = content.split(/\r?\n/);
    const out: React.ReactNode[] = [];
    let i = 0;
    let blockKey = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim().startsWith("```")) {
        const lang = line.trim().slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        out.push(
          <pre key={`b-${blockKey++}`} className="md-code-block" data-lang={lang}>
            <code>{codeLines.join("\n")}</code>
          </pre>
        );
        i++;
        continue;
      }

      // GFM Table detection (header | row + --- separator row)
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[i + 1])
      ) {
        const headers = splitTableRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        out.push(
          <div key={`b-${blockKey++}`} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {headers.map((h, hi) => (
                    <th key={hi}>{renderInlineMarkdown(h, `th-${blockKey}-${hi}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    {headers.map((_, ci) => (
                      <td key={ci}>
                        {renderInlineMarkdown(r[ci] || "", `td-${blockKey}-${ri}-${ci}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      const hMatch = /^(#{1,4})\s+(.*)$/.exec(line);
      if (hMatch) {
        const level = hMatch[1].length;
        const inner = renderInlineMarkdown(hMatch[2], `h-${blockKey}`);
        const cls = `md-h md-h${level}`;
        if (level === 1) out.push(<h1 key={`b-${blockKey++}`} className={cls}>{inner}</h1>);
        else if (level === 2) out.push(<h2 key={`b-${blockKey++}`} className={cls}>{inner}</h2>);
        else if (level === 3) out.push(<h3 key={`b-${blockKey++}`} className={cls}>{inner}</h3>);
        else out.push(<h4 key={`b-${blockKey++}`} className={cls}>{inner}</h4>);
        i++;
        continue;
      }

      if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
        out.push(<hr key={`b-${blockKey++}`} className="md-hr" />);
        i++;
        continue;
      }

      if (line.trim().startsWith("> ")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith("> ")) {
          quoteLines.push(lines[i].trim().slice(2));
          i++;
        }
        out.push(
          <blockquote key={`b-${blockKey++}`} className="md-quote">
            {renderInlineMarkdown(quoteLines.join(" "), `q-${blockKey}`)}
          </blockquote>
        );
        continue;
      }

      if (/^[-*+]\s+/.test(line.trim())) {
        const items: React.ReactNode[] = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          const itemText = lines[i].trim().replace(/^[-*+]\s+/, "");
          const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(itemText);
          if (taskMatch) {
            const done = taskMatch[1].toLowerCase() === "x";
            items.push(
              <li key={`li-${blockKey}-${items.length}`} style={{ listStyle: "none", marginLeft: -14 }}>
                <input type="checkbox" checked={done} readOnly style={{ marginRight: 6 }} />
                {renderInlineMarkdown(taskMatch[2], `li-${blockKey}-${items.length}`)}
              </li>
            );
          } else {
            items.push(
              <li key={`li-${blockKey}-${items.length}`}>
                {renderInlineMarkdown(itemText, `li-${blockKey}-${items.length}`)}
              </li>
            );
          }
          i++;
        }
        out.push(
          <ul key={`b-${blockKey++}`} className="md-ul">
            {items}
          </ul>
        );
        continue;
      }

      if (line.trim() === "") {
        i++;
        continue;
      }

      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^(#{1,4}\s|```|[-*+]\s|>\s|---|\*\*\*)/.test(lines[i].trim())
      ) {
        pLines.push(lines[i]);
        i++;
      }
      out.push(
        <p key={`b-${blockKey++}`} className="md-p">
          {renderInlineMarkdown(pLines.join(" "), `p-${blockKey}`)}
        </p>
      );
    }

    return out;
  }, [content]);

  return <div className="md-rendered">{blocks}</div>;
};

const JsonPrettyView: React.FC<{ content: string }> = ({ content }) => {
  const { tr } = useI18n();
  const { formatted, error } = useMemo(() => {
    try {
      const parsed = JSON.parse(content);
      return { formatted: JSON.stringify(parsed, null, 2), error: null };
    } catch (e) {
      return {
        formatted: content,
        error: e instanceof Error ? e.message : "Invalid JSON",
      };
    }
  }, [content]);

  return (
    <div>
      {error && <div className="viewer-warn">{tr("JSON elemzési megjegyzés:", "JSON parse notice:")} {error}</div>}
      <pre className="viewer-pre json-pretty">{formatted}</pre>
    </div>
  );
};

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const CsvRainbowTable: React.FC<{
  content: string;
  colorize: boolean;
  delimiterPref: "auto" | "," | ";" | "\t";
  onChangeDelimiter: (d: "auto" | "," | ";" | "\t") => void;
}> = ({ content, colorize, delimiterPref, onChangeDelimiter }) => {
  const { tr } = useI18n();
  const delimiter = useMemo(() => {
    if (delimiterPref !== "auto") return delimiterPref;
    const firstLine = content.split(/\r?\n/, 1)[0] || "";
    const tabs = (firstLine.match(/\t/g) || []).length;
    const semis = (firstLine.match(/;/g) || []).length;
    const commas = (firstLine.match(/,/g) || []).length;
    if (tabs > semis && tabs > commas) return "\t";
    if (semis > commas) return ";";
    return ",";
  }, [content, delimiterPref]);

  const rows = useMemo(() => parseCsvRows(content, delimiter).slice(0, 600), [content, delimiter]);
  const headers = rows[0] || [];
  const body = rows.slice(1);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
        <span>{tr("Elválasztó:", "Delimiter:")}</span>
        <select
          className="lang-select"
          value={delimiterPref}
          onChange={(e) => onChangeDelimiter(e.target.value as "auto" | "," | ";" | "\t")}
        >
          <option value="auto">Auto ({delimiter === "\t" ? "Tab" : delimiter})</option>
          <option value=",">{tr("Vessző (,)", "Comma (,)")}</option>
          <option value=";">{tr("Pontosvessző (;)", "Semicolon (;)")}</option>
          <option value="\t">{tr("Tabulátor", "Tab")}</option>
        </select>
        <span className="muted">
          {rows.length} {tr("sor", "rows")} · {headers.length} {tr("oszlop", "cols")}
        </span>
      </div>
      <div className="sync-table-wrap" style={{ flex: 1, overflow: "auto" }}>
        <table className="sync-table csv-rainbow-table">
          <thead>
            <tr>
              <th style={{ width: 38, color: "var(--muted)" }}>#</th>
              {headers.map((h, ci) => (
                <th
                  key={ci}
                  style={
                    colorize
                      ? {
                          color: CSV_COL_COLORS[ci % CSV_COL_COLORS.length],
                          borderBottomColor: CSV_COL_COLORS[ci % CSV_COL_COLORS.length],
                        }
                      : undefined
                  }
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                <td className="mono-num muted">{ri + 1}</td>
                {headers.map((_, ci) => (
                  <td
                    key={ci}
                    style={
                      colorize
                        ? { color: CSV_COL_COLORS[ci % CSV_COL_COLORS.length] }
                        : undefined
                    }
                  >
                    {r[ci] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const MD_KB_ITEMS = [
  {
    labelHu: "Főcím (H1)",
    labelEn: "Heading 1 (H1)",
    syntaxHu: "# Címsor 1",
    syntaxEn: "# Heading 1",
    snippetHu: "# Új fejezet\n",
    snippetEn: "# New section\n",
  },
  {
    labelHu: "Alcím (H2)",
    labelEn: "Heading 2 (H2)",
    syntaxHu: "## Címsor 2",
    syntaxEn: "## Heading 2",
    snippetHu: "## Alfejezet\n",
    snippetEn: "## Subsection\n",
  },
  {
    labelHu: "Félkövér / Dőlt / Áthúzott",
    labelEn: "Bold / Italic / Strikethrough",
    syntaxHu: "**félkövér** *dőlt* ~~áthúzott~~",
    syntaxEn: "**bold** *italic* ~~strikethrough~~",
    snippetHu: "**kiemelt** és *dőlt*",
    snippetEn: "**bold** and *italic*",
  },
  {
    labelHu: "Teendőlista",
    labelEn: "Task list",
    syntaxHu: "- [ ] Nyitott\n- [x] Kész",
    syntaxEn: "- [ ] Open\n- [x] Done",
    snippetHu: "- [ ] Feladat 1\n- [x] Elkészült feladat\n",
    snippetEn: "- [ ] Task 1\n- [x] Completed task\n",
  },
  {
    labelHu: "Táblázat (GFM)",
    labelEn: "Table (GFM)",
    syntaxHu: "| Oszlop A | Oszlop B |\n| --- | --- |\n| Adat 1 | Adat 2 |",
    syntaxEn: "| Column A | Column B |\n| --- | --- |\n| Data 1 | Data 2 |",
    snippetHu: "\n| Név | Állapot |\n| --- | --- |\n| Elem 1 | Kész |\n",
    snippetEn: "\n| Name | Status |\n| --- | --- |\n| Item 1 | Done |\n",
  },
  {
    labelHu: "Kódblokk",
    labelEn: "Code block",
    syntaxHu: "```ts\nconsole.log('SkillPass');\n```",
    syntaxEn: "```ts\nconsole.log('SkillPass');\n```",
    snippetHu: "\n```txt\nIde írhatsz kódot vagy parancsot\n```\n",
    snippetEn: "\n```txt\nWrite code or command here\n```\n",
  },
  {
    labelHu: "Idézet & Elválasztó",
    labelEn: "Quote & Divider",
    syntaxHu: "> Megjegyzés\n\n---",
    syntaxEn: "> Note\n\n---",
    snippetHu: "\n> Fontos megjegyzés\n\n---\n",
    snippetEn: "\n> Important note\n\n---\n",
  },
  {
    labelHu: "Hivatkozás",
    labelEn: "Link",
    syntaxHu: "[SkillPass](https://skillpass.space)",
    syntaxEn: "[SkillPass](https://skillpass.space)",
    snippetHu: "[Szöveg](https://skillpass.space)",
    snippetEn: "[Text](https://skillpass.space)",
  },
];

export const ViewerEditorModal: React.FC<ViewerEditorModalProps> = ({
  entry,
  initialMode,
  editorPrefs,
  onUpdateEditorPrefs,
  onSaved,
  onClose,
}) => {
  const { t, tr, trf } = useI18n();
  const ext = entry.extension.toLowerCase();
  const isImage = IMAGE_EXTS.has(ext);
  const isPdf = PDF_EXTS.has(ext);
  const isVideo = VIDEO_EXTS.has(ext);
  const isAudio = AUDIO_EXTS.has(ext);
  const isMedia = isImage || isPdf || isVideo || isAudio;
  const isMarkdown = MD_EXTS.has(ext);
  const isCsv = CSV_EXTS.has(ext);
  const isJson = ext === "json";
  const isReadOnly = entry.readonly || entry.uri.startsWith("archive://");

  const [prefs, setPrefs] = useState<EditorPrefsSection>(() => ({
    autosave: editorPrefs?.autosave ?? true,
    confirm_unsaved_close: editorPrefs?.confirm_unsaved_close ?? true,
    csv_colorize: editorPrefs?.csv_colorize ?? true,
    font_size: editorPrefs?.font_size ?? 13,
    editor_mode: editorPrefs?.editor_mode ?? "standard",
  }));
  const [wordWrap, setWordWrap] = useState(true);
  const [csvDelim, setCsvDelim] = useState<"auto" | "," | ";" | "\t">("auto");
  const [csvTableMode, setCsvTableMode] = useState(isCsv && initialMode === "view");

  const [mode, setMode] = useState<"view" | "edit">(
    !isMedia && !isReadOnly && initialMode === "edit" ? "edit" : "view"
  );
  const [maximized, setMaximized] = useState(false);
  const [mdTab, setMdTab] = useState<"preview" | "split" | "raw">(
    initialMode === "edit" ? "split" : "preview"
  );
  const [jsonPretty, setJsonPretty] = useState(true);
  const [imageZoomFull, setImageZoomFull] = useState(false);

  const [sidePanel, setSidePanel] = useState<"none" | "kb" | "git">("none");
  const [settingsPopover, setSettingsPopover] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [unsavedPrompt, setUnsavedPrompt] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isBinary, setIsBinary] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [originalText, setOriginalText] = useState("");
  const [draft, setDraft] = useState("");
  const [restorableDraft, setRestorableDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const [gitStatus, setGitStatus] = useState<GitStatusDto | null>(null);
  const [gitDiff, setGitDiff] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [commitAll, setCommitAll] = useState(false);
  const [gitBusy, setGitBusy] = useState(false);
  const [gitErr, setGitErr] = useState<string | null>(null);

  const [cursorStats, setCursorStats] = useState({ line: 1, col: 1 });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  const dirty = draft !== originalText;
  const draftKey = `skillpass-draft:${entry.uri}`;

  const updatePref = <K extends keyof EditorPrefsSection>(
    k: K,
    v: EditorPrefsSection[K]
  ) => {
    setPrefs((prev) => {
      const next = { ...prev, [k]: v };
      onUpdateEditorPrefs?.(next);
      return next;
    });
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setIsBinary(false);
    setRestorableDraft(null);

    (async () => {
      try {
        if (isMedia) {
          const url = await getRawFileUrl(entry.uri);
          if (active) setMediaUrl(url);
        } else {
          const prev = await api.preview(entry.uri);
          if (!prev.is_text) {
            if (active) setIsBinary(true);
          } else {
            let fullText = prev.text_preview ?? "";
            if (prev.truncated && entry.uri.startsWith("local://")) {
              try {
                fullText = await fetchRawText(entry.uri);
              } catch {
                // keep preview text
              }
            }
            if (active) {
              setOriginalText(fullText);
              setDraft(fullText);
              try {
                const cached = window.localStorage.getItem(draftKey);
                if (cached !== null && cached !== fullText) {
                  setRestorableDraft(cached);
                }
              } catch {
                // ignore storage errors
              }
            }
          }
        }
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [draftKey, entry.uri, isMedia]);

  // Autosave draft to localStorage with 1.2s debounce
  useEffect(() => {
    if (!prefs.autosave || isReadOnly || isMedia || isBinary) return;
    if (!dirty) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(draftKey, draft);
      } catch {
        // ignore quota errors
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [dirty, draft, draftKey, isBinary, isMedia, isReadOnly, prefs.autosave]);

  const handleSave = useCallback(async () => {
    if (isReadOnly || !dirty) return true;
    setSaving(true);
    setSaveMsg(null);
    try {
      await api.writeText(entry.uri, draft);
      setOriginalText(draft);
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        // ignore
      }
      setSaveMsg(t("viewer.saved"));
      onSaved();
      window.setTimeout(() => setSaveMsg(null), 2000);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  }, [dirty, draft, draftKey, entry.uri, isReadOnly, onSaved, t]);

  const requestClose = useCallback(() => {
    if (dirty && prefs.confirm_unsaved_close && !isMedia && !isReadOnly) {
      setUnsavedPrompt(true);
      return;
    }
    onClose();
  }, [dirty, isMedia, isReadOnly, onClose, prefs.confirm_unsaved_close]);

  const loadGit = useCallback(async () => {
    if (!entry.uri.startsWith("local://")) return;
    setGitBusy(true);
    setGitErr(null);
    try {
      const [st, df] = await Promise.all([
        api.gitStatus(entry.uri),
        api.gitDiff(entry.uri).catch(() => ({ diff: "" })),
      ]);
      setGitStatus(st);
      setGitDiff(df.diff || "");
    } catch (e) {
      setGitErr(e instanceof Error ? e.message : String(e));
    } finally {
      setGitBusy(false);
    }
  }, [entry.uri]);

  useEffect(() => {
    if (sidePanel === "git") {
      loadGit();
    }
  }, [sidePanel, loadGit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (unsavedPrompt) {
          setUnsavedPrompt(false);
        } else if (findOpen) {
          setFindOpen(false);
        } else {
          requestClose();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && mode === "edit") {
        e.preventDefault();
        handleSave();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !isMedia && !isBinary) {
        e.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [findOpen, handleSave, isBinary, isMedia, mode, requestClose, unsavedPrompt]);

  const insertSnippet = (snippet: string) => {
    const ta = textareaRef.current;
    if (!ta) {
      setDraft((prev) => prev + snippet);
      if (mode !== "edit") setMode("edit");
      return;
    }
    const start = ta.selectionStart ?? draft.length;
    const end = ta.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + snippet + draft.slice(end);
    setDraft(next);
    if (mode !== "edit") setMode("edit");
    window.requestAnimationFrame(() => {
      ta.focus();
      const pos = start + snippet.length;
      ta.setSelectionRange(pos, pos);
    });
  };

  const updateCursor = (el: HTMLTextAreaElement) => {
    const upto = el.value.slice(0, el.selectionStart || 0);
    const parts = upto.split("\n");
    setCursorStats({
      line: parts.length,
      col: (parts[parts.length - 1]?.length ?? 0) + 1,
    });
  };

  const lineCount = useMemo(() => draft.split("\n").length, [draft]);
  const wordCount = useMemo(
    () => (draft.trim() ? draft.trim().split(/\s+/).length : 0),
    [draft]
  );
  const findCount = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return 0;
    return draft.toLowerCase().split(q).length - 1;
  }, [draft, findQuery]);

  const isIdeMode = prefs.editor_mode === "ide";

  return (
    <div className="modal-backdrop" onClick={requestClose}>
      <div
        className={`modal-box ${maximized ? "modal-fullscreen" : "modal-viewer"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="viewer-head">
          <div className="viewer-title-group">
            <strong>{entry.name}</strong>
            <span className="pill-badge muted">{ext ? `.${ext}` : "file"}</span>
            {dirty && <span className="pill-badge warn">{t("viewer.unsaved")}</span>}
            {dirty && prefs.autosave && (
              <span className="pill-badge" title={tr("Automatikus helyi piszkozat aktív", "Autosave draft enabled")}>
                {tr("Piszkozat", "Draft")}
              </span>
            )}
            {saveMsg && (
              <span className="pill-badge ok">
                <Check size={11} /> {saveMsg}
              </span>
            )}
          </div>

          <div className="viewer-toolbar">
            {!isMedia && !isBinary && (
              <>
                <button
                  className={`btn-sm ${mode === "view" && !csvTableMode ? "primary" : ""}`}
                  onClick={() => {
                    setCsvTableMode(false);
                    setMode("view");
                  }}
                >
                  <Eye size={13} /> {t("viewer.view_mode")}
                </button>
                <button
                  className={`btn-sm ${mode === "edit" ? "primary" : ""}`}
                  disabled={isReadOnly}
                  title={isReadOnly ? t("viewer.readonly") : undefined}
                  onClick={() => {
                    setCsvTableMode(false);
                    setMode("edit");
                  }}
                >
                  <Edit3 size={13} /> {t("viewer.edit_mode")}
                </button>
                <button
                  className={`btn-sm ${isIdeMode ? "primary" : ""}`}
                  onClick={() => updatePref("editor_mode", isIdeMode ? "standard" : "ide")}
                  title={tr("IDE mód (sorszámok, állapotsor, keresés)", "IDE Mode")}
                >
                  <Code2 size={13} /> IDE
                </button>
              </>
            )}

            {isCsv && !isBinary && (
              <button
                className={`btn-sm ${csvTableMode ? "primary" : ""}`}
                onClick={() => {
                  setMode("view");
                  setCsvTableMode((v) => !v);
                }}
              >
                <Table size={13} /> {tr("CSV Táblázat", "CSV Table")}
              </button>
            )}

            {isMarkdown && !isBinary && (
              <div className="viewer-seg">
                <button
                  className={`btn-sm ${mdTab === "preview" ? "primary" : ""}`}
                  onClick={() => setMdTab("preview")}
                >
                  {t("viewer.md_preview")}
                </button>
                {mode === "edit" && (
                  <button
                    className={`btn-sm ${mdTab === "split" ? "primary" : ""}`}
                    onClick={() => setMdTab("split")}
                  >
                    {t("viewer.md_split")}
                  </button>
                )}
                <button
                  className={`btn-sm ${mdTab === "raw" ? "primary" : ""}`}
                  onClick={() => setMdTab("raw")}
                >
                  {t("viewer.md_raw")}
                </button>
              </div>
            )}

            {isJson && mode === "view" && !isBinary && (
              <button className="btn-sm" onClick={() => setJsonPretty((p) => !p)}>
                {jsonPretty ? t("viewer.json_raw") : t("viewer.json_pretty")}
              </button>
            )}

            {!isMedia && !isBinary && (
              <>
                <button
                  className={`btn-sm ${findOpen ? "primary" : ""}`}
                  onClick={() => setFindOpen((o) => !o)}
                  title={`${tr("Keresés", "Find")} (${fmtShortcut("Ctrl+F")})`}
                >
                  <Search size={13} />
                </button>
                <button
                  className={`btn-sm ${sidePanel === "kb" ? "primary" : ""}`}
                  onClick={() => setSidePanel((p) => (p === "kb" ? "none" : "kb"))}
                >
                  <BookOpen size={13} /> {tr("Tudásbázis", "KB")}
                </button>
                {entry.uri.startsWith("local://") && (
                  <button
                    className={`btn-sm ${sidePanel === "git" ? "primary" : ""}`}
                    onClick={() => setSidePanel((p) => (p === "git" ? "none" : "git"))}
                  >
                    <GitBranch size={13} /> Git
                  </button>
                )}
                <div style={{ position: "relative" }}>
                  <button
                    className={`btn-sm ${settingsPopover ? "primary" : ""}`}
                    onClick={() => setSettingsPopover((s) => !s)}
                    title={tr("Szerkesztő beállítások", "Editor settings")}
                  >
                    <Settings2 size={13} />
                  </button>
                  {settingsPopover && (
                    <div className="editor-prefs-pop" onClick={(e) => e.stopPropagation()}>
                      <label className="modal-check">
                        <input
                          type="checkbox"
                          checked={prefs.autosave}
                          onChange={(e) => updatePref("autosave", e.target.checked)}
                        />
                        <span>{tr("Automatikus piszkozat", "Autosave draft")}</span>
                      </label>
                      <label className="modal-check">
                        <input
                          type="checkbox"
                          checked={prefs.confirm_unsaved_close}
                          onChange={(e) =>
                            updatePref("confirm_unsaved_close", e.target.checked)
                          }
                        />
                        <span>{tr("Kilépési jóváhagyás", "Confirm unsaved close")}</span>
                      </label>
                      <label className="modal-check">
                        <input
                          type="checkbox"
                          checked={prefs.csv_colorize}
                          onChange={(e) => updatePref("csv_colorize", e.target.checked)}
                        />
                        <span>{tr("CSV oszlopszínezés", "CSV column colors")}</span>
                      </label>
                      <label className="modal-check">
                        <input
                          type="checkbox"
                          checked={wordWrap}
                          onChange={(e) => setWordWrap(e.target.checked)}
                        />
                        <span>{tr("Sortörés (Word Wrap)", "Word wrap")}</span>
                      </label>
                      <label className="modal-field" style={{ marginTop: 4 }}>
                        <span>{trf("Betűméret ({0}px)", "Font size ({0}px)", [prefs.font_size])}</span>
                        <input
                          type="range"
                          min={11}
                          max={22}
                          value={prefs.font_size}
                          onChange={(e) => updatePref("font_size", Number(e.target.value))}
                        />
                      </label>
                    </div>
                  )}
                </div>
              </>
            )}

            {mode === "edit" && !isReadOnly && (
              <button
                className="btn-sm primary"
                disabled={!dirty || saving}
                onClick={handleSave}
                title={`${t("viewer.save")} (${fmtShortcut("Ctrl+S")})`}
              >
                <Save size={13} /> {t("viewer.save")}
              </button>
            )}

            <button
              className="btn-sm"
              onClick={() => setMaximized((m) => !m)}
              title={maximized ? t("viewer.restore") : t("viewer.maximize")}
            >
              {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>

            <button className="icon-btn" onClick={requestClose} title="Esc">
              <X size={16} />
            </button>
          </div>
        </div>

        {restorableDraft !== null && (
          <div className="viewer-warn" style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span style={{ flex: 1 }}>
              {tr("Mentetlen automatikus piszkozat található ehhez a fájlhoz.", "An unsaved autosave draft was found for this file.")}
            </span>
            <button
              className="btn-sm primary"
              onClick={() => {
                setDraft(restorableDraft);
                setRestorableDraft(null);
                setMode("edit");
              }}
            >
              {tr("Piszkozat betöltése", "Restore draft")}
            </button>
            <button
              className="btn-sm"
              onClick={() => {
                setRestorableDraft(null);
                try {
                  window.localStorage.removeItem(draftKey);
                } catch {
                  // ignore
                }
              }}
            >
              {tr("Elvetés", "Discard")}
            </button>
          </div>
        )}

        {findOpen && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
            <Search size={14} />
            <input
              autoFocus
              className="path-input"
              style={{ maxWidth: 280 }}
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              placeholder={tr("Keresés a szövegben…", "Find in file…")}
            />
            <span className="muted" style={{ fontSize: 12 }}>
              {findQuery.trim() ? `${findCount} ${tr("találat", "matches")}` : ""}
            </span>
            <button className="icon-btn" onClick={() => setFindOpen(false)}>
              <X size={13} />
            </button>
          </div>
        )}

        {isMarkdown && mode === "edit" && (
          <div className="md-edit-bar">
            <button type="button" className="btn-sm" onClick={() => insertSnippet("# ")}>H1</button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet("## ")}>H2</button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet(tr("**szöveg**", "**bold**"))}><strong>B</strong></button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet(tr("*szöveg*", "*italic*"))}><em>I</em></button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet("\n```txt\n\n```\n")}>{tr("Kód", "Code")}</button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet("\n- ")}>{tr("Lista", "List")}</button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet("\n- [ ] ")}>{tr("Teendő", "Task")}</button>
            <button
              type="button"
              className="btn-sm"
              onClick={() =>
                insertSnippet(
                  tr(
                    "\n| Oszlop 1 | Oszlop 2 |\n| --- | --- |\n| Érték 1 | Érték 2 |\n",
                    "\n| Column 1 | Column 2 |\n| --- | --- |\n| Value 1 | Value 2 |\n"
                  )
                )
              }
            >
              {tr("Táblázat", "Table")}
            </button>
            <button type="button" className="btn-sm" onClick={() => insertSnippet(tr("[leírás](https://)", "[label](https://)"))}>{tr("Link", "Link")}</button>
          </div>
        )}

        <div className={`viewer-workspace ${sidePanel !== "none" ? "with-side" : ""}`}>
          <div className="viewer-body">
            {loading ? (
              <div className="pane-empty">{t("quickview.loading")}</div>
            ) : error ? (
              <div className="pane-empty err">{error}</div>
            ) : isImage && mediaUrl ? (
              <div className="viewer-image-wrap" style={{ flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn-sm" onClick={() => setImageZoomFull((z) => !z)}>
                    {imageZoomFull
                      ? tr("Ablakhoz igazít", "Fit to window")
                      : tr("Eredeti méret (100%)", "Actual size (100%)")}
                  </button>
                  <button
                    className="btn-sm"
                    onClick={() => window.open(mediaUrl, "_blank", "noopener,noreferrer")}
                  >
                    <ExternalLink size={12} /> {tr("Megnyitás külön", "Open External")}
                  </button>
                </div>
                <img
                  src={mediaUrl}
                  alt={entry.name}
                  decoding="async"
                  loading="eager"
                  className={imageZoomFull ? "" : "viewer-image"}
                  style={
                    imageZoomFull
                      ? { maxWidth: "none" }
                      : { maxWidth: "100%", maxHeight: "75vh", objectFit: "contain" }
                  }
                />
              </div>
            ) : isPdf && mediaUrl ? (
              <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {tr("PDF Dokumentum Előnézet", "PDF Document Preview")}
                  </span>
                  <button
                    className="btn-sm"
                    onClick={() => window.open(mediaUrl, "_blank", "noopener,noreferrer")}
                  >
                    <ExternalLink size={12} /> {tr("Megnyitás böngészőben", "Open Externally")}
                  </button>
                </div>
                <iframe
                  title={entry.name}
                  src={mediaUrl}
                  style={{ width: "100%", flex: 1, minHeight: 420, border: "1px solid var(--border)", borderRadius: 8 }}
                />
              </div>
            ) : isVideo && mediaUrl ? (
              <div className="viewer-image-wrap" style={{ flexDirection: "column", gap: 8 }}>
                <video
                  controls
                  playsInline
                  preload="metadata"
                  src={mediaUrl}
                  style={{ maxWidth: "100%", maxHeight: "64vh", borderRadius: 10, background: "#000" }}
                />
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {tr("HTTP Byte-Range streaming aktív", "HTTP Byte-Range streaming active")} ({entry.name})
                </span>
              </div>
            ) : isAudio && mediaUrl ? (
              <div className="viewer-image-wrap" style={{ flexDirection: "column", gap: 14 }}>
                <Music size={44} className="muted" />
                <strong>{entry.name}</strong>
                <audio controls src={mediaUrl} style={{ width: "min(460px, 100%)" }} />
              </div>
            ) : isBinary ? (
              <div className="pane-empty">{t("viewer.binary")}</div>
            ) : csvTableMode ? (
              <CsvRainbowTable
                content={draft}
                colorize={prefs.csv_colorize}
                delimiterPref={csvDelim}
                onChangeDelimiter={setCsvDelim}
              />
            ) : mode === "edit" ? (
              isMarkdown && mdTab === "split" ? (
                <div className="viewer-split">
                  <textarea
                    ref={textareaRef}
                    className="viewer-textarea"
                    style={{
                      fontSize: prefs.font_size,
                      whiteSpace: wordWrap ? "pre-wrap" : "pre",
                    }}
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      updateCursor(e.target);
                    }}
                    onClick={(e) => updateCursor(e.currentTarget)}
                    onKeyUp={(e) => updateCursor(e.currentTarget)}
                    spellCheck={false}
                  />
                  <div className="viewer-split-preview">
                    <MarkdownPreview content={draft} />
                  </div>
                </div>
              ) : isMarkdown && mdTab === "preview" ? (
                <MarkdownPreview content={draft} />
              ) : (
                <div className={isIdeMode ? "ide-editor-shell" : ""} style={{ height: "100%", display: "flex" }}>
                  {isIdeMode && (
                    <div
                      ref={gutterRef}
                      className="ide-gutter"
                      style={{ fontSize: prefs.font_size }}
                    >
                      {Array.from({ length: Math.min(lineCount, 4000) }, (_, idx) => (
                        <div key={idx}>{idx + 1}</div>
                      ))}
                    </div>
                  )}
                  <textarea
                    ref={textareaRef}
                    className="viewer-textarea"
                    style={{
                      fontSize: prefs.font_size,
                      whiteSpace: wordWrap ? "pre-wrap" : "pre",
                    }}
                    value={draft}
                    onScroll={(e) => {
                      if (gutterRef.current) {
                        gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                      }
                    }}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      updateCursor(e.target);
                    }}
                    onClick={(e) => updateCursor(e.currentTarget)}
                    onKeyUp={(e) => updateCursor(e.currentTarget)}
                    spellCheck={false}
                  />
                </div>
              )
            ) : isMarkdown && mdTab !== "raw" ? (
              <MarkdownPreview content={draft} />
            ) : isJson && jsonPretty ? (
              <JsonPrettyView content={draft} />
            ) : (
              <pre
                className="viewer-pre"
                style={{
                  fontSize: prefs.font_size,
                  whiteSpace: wordWrap ? "pre-wrap" : "pre",
                }}
              >
                {draft}
              </pre>
            )}
          </div>

          {sidePanel === "kb" && (
            <aside className="viewer-side-panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{tr("Markdown & IDE Tudásbázis", "Markdown & IDE Guide")}</strong>
                <button className="icon-btn" onClick={() => setSidePanel("none")}>
                  <X size={13} />
                </button>
              </div>
              <p className="muted" style={{ fontSize: 11.5, margin: "4px 0 8px" }}>
                {tr("Kattints a „Beszúrás” gombra a szintaxis azonnali beillesztéséhez.", "Click Insert to add formatted Markdown blocks at the cursor.")}
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {MD_KB_ITEMS.map((item) => (
                  <div key={item.labelEn} className="ws-card" style={{ padding: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>{tr(item.labelHu, item.labelEn)}</strong>
                      {!isReadOnly && (
                        <button
                          className="btn-sm"
                          onClick={() => insertSnippet(tr(item.snippetHu, item.snippetEn))}
                        >
                          <Plus size={11} /> {tr("Beszúrás", "Insert")}
                        </button>
                      )}
                    </div>
                    <pre className="kb-snippet">{tr(item.syntaxHu, item.syntaxEn)}</pre>
                  </div>
                ))}
                <div className="ws-card" style={{ padding: 8, fontSize: 11.5 }}>
                  <strong>{tr("Gyorsbillentyűk", "Shortcuts")}</strong>
                  <div>{tr("Mentés:", "Save:")} <code>{fmtShortcut("Ctrl+S")}</code></div>
                  <div>{tr("Keresés:", "Find:")} <code>{fmtShortcut("Ctrl+F")}</code></div>
                  <div>{tr("Bezárás:", "Close:")} <code>Esc</code></div>
                </div>
              </div>
            </aside>
          )}

          {sidePanel === "git" && (
            <aside className="viewer-side-panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{tr("Git Verziókövetés", "Git Version Control")}</strong>
                <div style={{ display: "flex", gap: 4 }}>
                  <button className="icon-btn" onClick={loadGit} title={tr("Frissítés", "Refresh")}>
                    <RefreshCw size={12} className={gitBusy ? "spin" : ""} />
                  </button>
                  <button className="icon-btn" onClick={() => setSidePanel("none")}>
                    <X size={13} />
                  </button>
                </div>
              </div>
              {gitErr && <div className="viewer-warn" style={{ marginTop: 6 }}>{gitErr}</div>}

              {gitStatus && !gitStatus.is_repo ? (
                <div className="ws-card" style={{ marginTop: 8 }}>
                  <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
                    {tr("Ez a mappa még nem Git verziókövetett tároló.", "This folder is not a Git repository yet.")}
                  </p>
                  <button
                    className="btn-sm primary"
                    disabled={gitBusy}
                    onClick={async () => {
                      setGitBusy(true);
                      setGitErr(null);
                      try {
                        setGitStatus(await api.gitInit(entry.uri));
                      } catch (e) {
                        setGitErr(e instanceof Error ? e.message : String(e));
                      } finally {
                        setGitBusy(false);
                      }
                    }}
                  >
                    <GitBranch size={12} /> git init
                  </button>
                </div>
              ) : gitStatus ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                  <div style={{ fontSize: 12 }}>
                    {tr("Ág:", "Branch:")} <span className="pill-badge ok">{gitStatus.branch}</span>{" "}
                    {gitStatus.file_status && (
                      <span className="pill-badge warn">{tr("Fájl:", "File:")} {gitStatus.file_status}</span>
                    )}
                  </div>

                  <div className="ws-card" style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                    <input
                      className="path-input"
                      value={commitMsg}
                      onChange={(e) => setCommitMsg(e.target.value)}
                      placeholder={tr("Commit üzenet…", "Commit message…")}
                    />
                    <label className="modal-check" style={{ margin: 0, fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={commitAll}
                        onChange={(e) => setCommitAll(e.target.checked)}
                      />
                      <span>{tr("Összes módosított fájl (-A)", "Stage all changed files (-A)")}</span>
                    </label>
                    <button
                      className="btn-sm primary"
                      disabled={gitBusy || !commitMsg.trim()}
                      onClick={async () => {
                        setGitBusy(true);
                        setGitErr(null);
                        try {
                          const next = await api.gitCommit({
                            uri: entry.uri,
                            message: commitMsg.trim(),
                            stage_all: commitAll,
                          });
                          setGitStatus(next);
                          setCommitMsg("");
                          const df = await api.gitDiff(entry.uri).catch(() => ({ diff: "" }));
                          setGitDiff(df.diff || "");
                        } catch (e) {
                          setGitErr(e instanceof Error ? e.message : String(e));
                        } finally {
                          setGitBusy(false);
                        }
                      }}
                    >
                      <GitCommit size={12} /> {tr("Commit", "Commit")}
                    </button>
                  </div>

                  {gitDiff && (
                    <div>
                      <strong style={{ fontSize: 11.5 }}>{tr("Diff előnézet", "Diff preview")}</strong>
                      <pre className="kb-snippet" style={{ maxHeight: 160, overflow: "auto" }}>{gitDiff}</pre>
                    </div>
                  )}

                  {gitStatus.recent_commits.length > 0 && (
                    <div>
                      <strong style={{ fontSize: 11.5 }}>{tr("Legutóbbi commitok", "Recent commits")}</strong>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
                        {gitStatus.recent_commits.slice(0, 8).map((c) => (
                          <div key={c.hash} style={{ fontSize: 11.5, borderBottom: "1px solid var(--border)", paddingBottom: 3 }}>
                            <code>{c.short_hash}</code> <strong>{c.message}</strong>
                            <div className="muted" style={{ fontSize: 10.5 }}>{c.author} · {c.date}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </aside>
          )}
        </div>

        {!isMedia && !isBinary && (
          <div className="ide-statusbar">
            <span>
              {tr("Sor", "Ln")} {cursorStats.line}, {tr("Oszlop", "Col")} {cursorStats.col} · {lineCount}{" "}
              {tr("sor", "lines")} · {wordCount} {tr("szó", "words")} · {draft.length}{" "}
              {tr("karakter", "chars")}
            </span>
            <span>
              {fmtShortcut("Ctrl+S")} {tr("Mentés", "Save")} · {fmtShortcut("Ctrl+F")}{" "}
              {tr("Keresés", "Find")} ·{" "}
              {dirty ? tr("Módosítva", "Modified") : tr("Szinkronban", "Synced")}
            </span>
          </div>
        )}

        {unsavedPrompt && (
          <div className="modal-backdrop" onClick={() => setUnsavedPrompt(false)}>
            <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
              <h3 style={{ marginTop: 0 }}>
                {tr("Mentetlen módosítások", "Unsaved changes")}
              </h3>
              <p className="modal-sub">
                {trf("A(z) {0} fájl módosításai még nincsenek mentve lemezre.", "Changes to {0} have not been saved yet.", [entry.name])}
              </p>
              <div className="modal-actions">
                <button className="btn-sm" onClick={() => setUnsavedPrompt(false)}>
                  {tr("Maradás", "Stay")}
                </button>
                <button
                  className="btn-sm danger"
                  onClick={() => {
                    setUnsavedPrompt(false);
                    onClose();
                  }}
                >
                  {tr("Elvetés és bezárás", "Discard & Close")}
                </button>
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    const ok = await handleSave();
                    setUnsavedPrompt(false);
                    if (ok) onClose();
                  }}
                >
                  {tr("Mentés és bezárás", "Save & Close")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
