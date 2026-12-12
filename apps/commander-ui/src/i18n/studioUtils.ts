export interface LanguagePreset {
  code: string;
  name: string;
  englishName: string;
  region: string;
  rtl?: boolean;
}

export const LANGUAGE_PRESETS: ReadonlyArray<LanguagePreset> = [
  { code: "fr", name: "Français", englishName: "French", region: "FR" },
  { code: "it", name: "Italiano", englishName: "Italian", region: "IT" },
  { code: "pl", name: "Polski", englishName: "Polish", region: "PL" },
  { code: "nl", name: "Nederlands", englishName: "Dutch", region: "NL" },
  { code: "pt", name: "Português", englishName: "Portuguese", region: "PT" },
  { code: "cs", name: "Čeština", englishName: "Czech", region: "CZ" },
  { code: "uk", name: "Українська", englishName: "Ukrainian", region: "UA" },
  { code: "hr", name: "Hrvatski", englishName: "Croatian", region: "HR" },
  { code: "sl", name: "Slovenščina", englishName: "Slovene", region: "SI" },
  { code: "bg", name: "Български", englishName: "Bulgarian", region: "BG" },
  { code: "el", name: "Ελληνικά", englishName: "Greek", region: "GR" },
  { code: "sv", name: "Svenska", englishName: "Swedish", region: "SE" },
  { code: "fi", name: "Suomi", englishName: "Finnish", region: "FI" },
  { code: "ja", name: "日本語", englishName: "Japanese", region: "JP" },
  { code: "zh", name: "中文", englishName: "Chinese", region: "CN" },
  { code: "ko", name: "한국어", englishName: "Korean", region: "KR" },
  { code: "ar", name: "العربية", englishName: "Arabic", region: "SA", rtl: true },
  { code: "he", name: "עברית", englishName: "Hebrew", region: "IL", rtl: true },
];

export interface StudioEntry {
  id: string;
  kind: "core" | "phrase";
  group: string;
  hu: string;
  en: string;
  placeholders: string[];
}

export type StudioValidationStatus =
  | "missing"
  | "placeholder_error"
  | "hu_leak"
  | "ok";

export interface StudioValidationResult {
  status: StudioValidationStatus;
  missingPlaceholders: string[];
  extraPlaceholders: string[];
  isUntranslatedCopy: boolean;
}

export interface StudioStats {
  total: number;
  coreTotal: number;
  phraseTotal: number;
  translated: number;
  missing: number;
  placeholderErrors: number;
  huLeaks: number;
  modified: number;
  pct: number;
}

const INTERNATIONAL_COGNATES = new Set([
  "Monitor #{0}",
  "Mikrofon:",
  "Mikrofon ({0})",
  "Kamera ({0})",
  "Lista (- )",
  "Kategória",
  "Kód (`kód`)",
  "E-mail / SkillPass.ID…",
  "Tabulátor",
  "1/3 Hardver",
]);

export function extractPlaceholders(str: string): string[] {
  if (!str) return [];
  const matches = str.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  return [...new Set([...matches].map((m) => m[1]))].sort();
}

export function validateStudioValue(
  entry: StudioEntry,
  rawValue: string | undefined,
  targetLang: string
): StudioValidationResult {
  const val = (rawValue || "").trim();
  if (!val) {
    return {
      status: "missing",
      missingPlaceholders: [...entry.placeholders],
      extraPlaceholders: [],
      isUntranslatedCopy: false,
    };
  }

  const found = extractPlaceholders(val);
  const foundSet = new Set(found);
  const expectedSet = new Set(entry.placeholders);
  const missingPlaceholders = entry.placeholders.filter((p) => !foundSet.has(p));
  const extraPlaceholders = found.filter((p) => !expectedSet.has(p));

  if (missingPlaceholders.length > 0 || extraPlaceholders.length > 0) {
    return {
      status: "placeholder_error",
      missingPlaceholders,
      extraPlaceholders,
      isUntranslatedCopy: targetLang !== "en" && val === entry.en && entry.en.length > 8,
    };
  }

  const normLang = (targetLang || "").trim().toLowerCase().split(/[-_]/)[0];
  const isHuLeaked =
    normLang !== "hu" &&
    !INTERNATIONAL_COGNATES.has(val) &&
    (/[őűŐŰ]/.test(val) ||
      (entry.hu !== entry.en && val === entry.hu && entry.hu.length > 8));

  if (isHuLeaked) {
    return {
      status: "hu_leak",
      missingPlaceholders: [],
      extraPlaceholders: [],
      isUntranslatedCopy: false,
    };
  }

  return {
    status: "ok",
    missingPlaceholders: [],
    extraPlaceholders: [],
    isUntranslatedCopy:
      normLang !== "en" && val === entry.en && entry.en.length > 8,
  };
}

export function computeStudioStats(
  entries: ReadonlyArray<StudioEntry>,
  draft: Record<string, string>,
  baseline: Record<string, string>,
  targetLang: string
): StudioStats {
  let coreTotal = 0;
  let phraseTotal = 0;
  let translated = 0;
  let missing = 0;
  let placeholderErrors = 0;
  let huLeaks = 0;
  let modified = 0;

  for (const entry of entries) {
    if (entry.kind === "core") coreTotal++;
    else phraseTotal++;

    const cur = draft[entry.id] ?? "";
    const base = baseline[entry.id] ?? "";
    if (cur.trim() !== base.trim()) {
      modified++;
    }

    const v = validateStudioValue(entry, cur, targetLang);
    if (v.status === "missing") {
      missing++;
    } else {
      translated++;
      if (v.status === "placeholder_error") placeholderErrors++;
      else if (v.status === "hu_leak") huLeaks++;
    }
  }

  const total = entries.length;
  const pct = total > 0 ? Math.round((translated / total) * 1000) / 10 : 0;
  return {
    total,
    coreTotal,
    phraseTotal,
    translated,
    missing,
    placeholderErrors,
    huLeaks,
    modified,
    pct,
  };
}

export function compactLocaleStrings(draft: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(draft)) {
    const v = (draft[k] ?? "").trim();
    if (v) out[k] = v;
  }
  return out;
}

export function exportLocalePackJson(
  code: string,
  name: string,
  draft: Record<string, string>
): string {
  const payload = {
    code,
    name: name || code.toUpperCase(),
    schema: "skillpass-locale-v2",
    strings: compactLocaleStrings(draft),
  };
  return JSON.stringify(payload, null, 2) + "\n";
}

export function exportMissingOnlyJson(
  entries: ReadonlyArray<StudioEntry>,
  draft: Record<string, string>,
  targetLang: string
): string {
  const missingMap: Record<string, string> = {};
  for (const entry of entries) {
    const res = validateStudioValue(entry, draft[entry.id], targetLang);
    if (res.status === "missing" || res.isUntranslatedCopy || res.status === "hu_leak") {
      missingMap[entry.id] = "";
    }
  }
  return JSON.stringify(missingMap, null, 2) + "\n";
}

function escapeCsvCell(value: string): string {
  const s = String(value ?? "");
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportLocaleCsv(
  entries: ReadonlyArray<StudioEntry>,
  draft: Record<string, string>
): string {
  const rows: string[] = ["key,kind,group,hu,en,translation"];
  for (const e of entries) {
    rows.push(
      [
        escapeCsvCell(e.id),
        escapeCsvCell(e.kind),
        escapeCsvCell(e.group),
        escapeCsvCell(e.hu),
        escapeCsvCell(e.en),
        escapeCsvCell(draft[e.id] ?? ""),
      ].join(",")
    );
  }
  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}

export function parseCsvRows(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") {
      rows.push(row);
    }
  }
  return rows;
}

export interface ParsedLocaleImport {
  code?: string;
  name?: string;
  strings: Record<string, string>;
  format: "skillpass-json" | "flat-json" | "csv";
}

export function parseImportedLocaleFile(
  rawText: string,
  filename = ""
): ParsedLocaleImport {
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  const isCsv =
    /\.csv$/i.test(filename) ||
    (!trimmed.startsWith("{") && /^"?key"?\s*,/i.test(trimmed));

  if (isCsv) {
    const rows = parseCsvRows(trimmed);
    if (rows.length < 2) {
      throw new Error("Empty CSV locale file.");
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const keyIdx = headers.indexOf("key");
    let valIdx = headers.indexOf("translation");
    if (valIdx < 0) valIdx = headers.length - 1;
    if (keyIdx < 0) {
      throw new Error("CSV header must contain 'key' column.");
    }
    const strings: Record<string, string> = {};
    for (let i = 1; i < rows.length; i++) {
      const k = rows[i][keyIdx];
      const v = rows[i][valIdx];
      if (typeof k === "string" && k.trim() && typeof v === "string" && v.trim()) {
        strings[k.trim()] = v;
      }
    }
    const codeHint = filename
      .replace(/^skillpass-/i, "")
      .replace(/\.(json|csv)$/i, "")
      .trim()
      .toLowerCase();
    return {
      code: codeHint && codeHint.length >= 2 && codeHint.length <= 16 ? codeHint : undefined,
      strings,
      format: "csv",
    };
  }

  // Strip optional markdown JSON code fence if pasted from an LLM response
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "")
    .trim();
  const parsed = JSON.parse(unfenced) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.strings && typeof obj.strings === "object" && !Array.isArray(obj.strings)) {
    const strings: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.strings as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        strings[k] = v;
      }
    }
    return {
      code: typeof obj.code === "string" ? obj.code.trim().toLowerCase() : undefined,
      name: typeof obj.name === "string" ? obj.name.trim() : undefined,
      strings,
      format: "skillpass-json",
    };
  }

  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string" && v.trim()) {
      strings[k] = v;
    }
  }
  const codeHint = filename
    .replace(/^skillpass-/i, "")
    .replace(/\.(json|csv)$/i, "")
    .trim()
    .toLowerCase();
  return {
    code: codeHint && codeHint.length >= 2 && codeHint.length <= 16 ? codeHint : undefined,
    strings,
    format: "flat-json",
  };
}

export interface MergeImportResult {
  nextDraft: Record<string, string>;
  appliedCount: number;
  skippedCount: number;
  unknownKeysCount: number;
}

export function mergeImportedStrings(
  currentDraft: Record<string, string>,
  incoming: Record<string, string>,
  validKeys: ReadonlySet<string>,
  mode: "merge" | "overwrite"
): MergeImportResult {
  const nextDraft = { ...currentDraft };
  let appliedCount = 0;
  let skippedCount = 0;
  let unknownKeysCount = 0;

  for (const [k, rawVal] of Object.entries(incoming)) {
    if (!validKeys.has(k)) {
      unknownKeysCount++;
      continue;
    }
    const val = (rawVal || "").trim();
    if (!val) {
      skippedCount++;
      continue;
    }
    if (mode === "merge" && (nextDraft[k] || "").trim()) {
      skippedCount++;
      continue;
    }
    nextDraft[k] = val;
    appliedCount++;
  }

  return { nextDraft, appliedCount, skippedCount, unknownKeysCount };
}

export interface AiPromptBatch {
  promptText: string;
  batchCount: number;
  keys: string[];
}

export function buildAiTranslationPrompt(
  entries: ReadonlyArray<StudioEntry>,
  draft: Record<string, string>,
  targetCode: string,
  targetName: string,
  batchSize = 50
): AiPromptBatch {
  const candidates: StudioEntry[] = [];
  for (const entry of entries) {
    const check = validateStudioValue(entry, draft[entry.id], targetCode);
    if (
      check.status === "missing" ||
      check.status === "hu_leak" ||
      check.isUntranslatedCopy
    ) {
      candidates.push(entry);
      if (candidates.length >= batchSize) break;
    }
  }

  const payload: Record<string, { en: string; hu: string }> = {};
  for (const item of candidates) {
    payload[item.id] = { en: item.en, hu: item.hu };
  }

  const promptText = [
    `Translate the following SkillPass Space UI strings into ${targetName} (locale code: "${targetCode}").`,
    `Strict rules:`,
    `1. Return ONLY a valid flat JSON object mapping each exact key -> translated string (no markdown explanation).`,
    `2. Preserve ALL placeholders like {0}, {1}, {name} verbatim.`,
    `3. Keep brand names (SkillPass Space, FilePass, CopyPass, ProjectPass, TalkPass, DrivePass, NotePass, AgentPass, EditPass, BLAKE3) unchanged.`,
    `4. Keep UI button/tab labels concise.`,
    ``,
    JSON.stringify(payload, null, 2),
  ].join("\n");

  return {
    promptText,
    batchCount: candidates.length,
    keys: candidates.map((c) => c.id),
  };
}
