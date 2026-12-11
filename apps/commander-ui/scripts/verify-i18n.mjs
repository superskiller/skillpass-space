#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");

let failed = false;

function reportFail(msg) {
  console.error(`FAIL: ${msg}`);
  failed = true;
}

function reportPass(msg) {
  console.log(`PASS: ${msg}`);
}

// 1. Key parity across hu, en, and all extraLocales (de, es, tr, ro, sk, sr)
const localesText = fs.readFileSync(path.join(SRC_DIR, "i18n", "locales.ts"), "utf8");
const extraText = fs.readFileSync(path.join(SRC_DIR, "i18n", "extraLocales.ts"), "utf8");

function extractBlockKeys(text, headerRegex, endMarker) {
  const m = text.match(headerRegex);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = text.indexOf(endMarker, start);
  const block = end >= 0 ? text.slice(start, end) : text.slice(start);
  const keys = new Map();
  for (const line of block.split("\n")) {
    const km = line.match(/^\s*"([a-zA-Z0-9_.-]+)"\s*:\s*"(.*)"\s*,?\s*$/);
    if (km) keys.set(km[1], km[2]);
  }
  return keys;
}

const huKeys = extractBlockKeys(localesText, /\bhu:\s*\{/, "  },\n  en: {");
const enKeys = extractBlockKeys(localesText, /\ben:\s*\{/, "  },\n} as const");

if (!huKeys || !enKeys || huKeys.size === 0) {
  reportFail("Could not parse hu/en locale blocks in src/i18n/locales.ts");
} else {
  const huSet = new Set(huKeys.keys());
  const enSet = new Set(enKeys.keys());
  const diffHuEn = [...huSet].filter((k) => !enSet.has(k));
  const diffEnHu = [...enSet].filter((k) => !huSet.has(k));
  if (diffHuEn.length || diffEnHu.length) {
    reportFail(`hu/en key mismatch: missing in en=${diffHuEn.join(",")}, missing in hu=${diffEnHu.join(",")}`);
  } else {
    reportPass(`Base locales (hu, en) share 100% key parity (${huKeys.size} keys)`);
  }

  for (const code of ["de", "es", "tr", "ro", "sk", "sr"]) {
    const map = extractBlockKeys(extraText, new RegExp(`^\\s{2}${code}:\\s*\\{`, "m"), "\n  },");
    if (!map) {
      reportFail(`Missing '${code}' block in src/i18n/extraLocales.ts`);
      continue;
    }
    const missing = [...huSet].filter((k) => !map.has(k));
    const empty = [...map.entries()].filter(([, v]) => !v.trim()).map(([k]) => k);
    if (missing.length || empty.length) {
      reportFail(`Locale '${code}' missing=${missing.length}, empty=${empty.length}`);
    }
  }
  if (!failed) {
    reportPass("All 6 extra locales (de, es, tr, ro, sk, sr) have 100% key parity and non-empty values");
  }
}

// 2. Scan src/ outside src/i18n/ for hardcoded "hu-HU" and untranslated Hungarian diacritics
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "i18n") continue;
      walk(full);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
}
walk(SRC_DIR);

const HU_DIACRITICS = /[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]/;
const BILINGUAL_CONTEXT =
  /\b(?:tr|translatePair)\s*\(|\bisHu\b|lang\s*[!=]==\s*["']hu["']|isHungarian\b|[A-Za-z0-9]+Hu\s*:|\bhu\s*:/;
const NON_UI_ALLOWLIST =
  /Kerek István|1054 Budapest, Szabadság tér 7\.|\.includes\(\s*["']pillanatkép["']\s*\)|\/egykattintásos|\/válaszd ki/;

const huLocaleViolations = [];
const untranslatedViolations = [];

for (const file of files.sort()) {
  const rel = path.relative(ROOT, file);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
      continue;
    }

    if (/["']hu-HU["']/.test(line)) {
      huLocaleViolations.push(`${rel}:${i + 1}: ${trimmed.slice(0, 100)}`);
    }

    if (!HU_DIACRITICS.test(trimmed)) continue;
    if (NON_UI_ALLOWLIST.test(trimmed)) continue;

    // Look back up to 35 lines for multi-line `isHu ? [ ... ] : [ ... ]` arrays or `tr(...)`
    const windowStart = Math.max(0, i - 35);
    const windowEnd = Math.min(lines.length, i + 4);
    const windowText = lines.slice(windowStart, windowEnd).join("\n");
    if (!BILINGUAL_CONTEXT.test(windowText)) {
      untranslatedViolations.push(`${rel}:${i + 1}: ${trimmed.slice(0, 110)}`);
    }
  }
}

if (huLocaleViolations.length > 0) {
  reportFail(`Found ${huLocaleViolations.length} hardcoded 'hu-HU' locale call(s):`);
  for (const v of huLocaleViolations.slice(0, 30)) console.error(`  ${v}`);
} else {
  reportPass("Zero hardcoded 'hu-HU' date/number locale strings outside src/i18n/");
}

if (untranslatedViolations.length > 0) {
  reportFail(`Found ${untranslatedViolations.length} untranslated Hungarian line(s):`);
  for (const v of untranslatedViolations.slice(0, 60)) console.error(`  ${v}`);
  if (untranslatedViolations.length > 60) {
    console.error(`  ... and ${untranslatedViolations.length - 60} more`);
  }
} else {
  reportPass("Zero untranslated hardcoded Hungarian lines outside src/i18n/");
}

if (failed) {
  process.exit(1);
}
console.log("All i18n verification checks passed.");
