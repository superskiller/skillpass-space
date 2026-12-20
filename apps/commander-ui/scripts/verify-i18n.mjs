#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { extractPlaceholders, isHungarianLeak, scanCodebaseI18n } from "./i18n-ast-extract.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const PHRASES_DIR = path.join(SRC_DIR, "i18n", "phrases");
const EXTRA_CODES = [
  "de", "es", "tr", "ro", "sk", "sr",
  "he", "ar", "fr", "ru", "uk", "pl", "cs", "el", "pt", "zh",
  "hi", "bn", "ja", "ko", "it", "vi", "nl", "da", "no", "sv", "bg", "hr",
];

const SCRIPT_PATTERNS = {
  he: /[\u0590-\u05FF]/,
  ar: /[\u0600-\u06FF]/,
  ru: /[\u0400-\u04FF]/,
  uk: /[\u0400-\u04FF]/,
  bg: /[\u0400-\u04FF]/,
  el: /[\u0370-\u03FF]/,
  zh: /[\u4E00-\u9FFF]/,
  ja: /[\u3040-\u30FF\u4E00-\u9FFF]/,
  ko: /[\uAC00-\uD7AF\u1100-\u11FF]/,
  hi: /[\u0900-\u097F]/,
  bn: /[\u0980-\u09FF]/,
};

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

  let extraLocalesOk = true;
  for (const code of EXTRA_CODES) {
    const map = extractBlockKeys(extraText, new RegExp(`^\\s{2}${code}:\\s*\\{`, "m"), "\n  },");
    if (!map) {
      reportFail(`Missing '${code}' block in src/i18n/extraLocales.ts`);
      extraLocalesOk = false;
      continue;
    }
    const missing = [...huSet].filter((k) => !map.has(k));
    const empty = [...map.entries()].filter(([, v]) => !v.trim()).map(([k]) => k);
    if (missing.length || empty.length) {
      reportFail(`extraLocales '${code}' missing=${missing.length}, empty=${empty.length}`);
      extraLocalesOk = false;
    }
  }
  if (extraLocalesOk) {
    reportPass(`All ${EXTRA_CODES.length} extra locales in extraLocales.ts have 100% key parity`);
  }
}

// 2. AST codebase audit (0 isHu ternaries, 0 dynamic tr(), 0 mismatched trf(), 0 hardcoded JSX/attrs, 0 hu-HU)
const scan = scanCodebaseI18n(ROOT);

if (scan.hardcodedHuHuCalls.length > 0) {
  reportFail(`Found ${scan.hardcodedHuHuCalls.length} hardcoded 'hu-HU' call(s):`);
  scan.hardcodedHuHuCalls.slice(0, 20).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero hardcoded 'hu-HU' date/number locale strings outside src/i18n/");
}

if (scan.isHuTernaries.length > 0) {
  reportFail(`Found ${scan.isHuTernaries.length} legacy isHu / lang === 'hu' ternary expression(s):`);
  scan.isHuTernaries.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass(`Zero legacy isHu / lang === 'hu' ternaries across all ${scan.filesCount} src/ files`);
}

if (scan.dynamicTrCalls.length > 0) {
  reportFail(`Found ${scan.dynamicTrCalls.length} unparameterized dynamic tr()/translatePair() call(s):`);
  scan.dynamicTrCalls.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero unparameterized dynamic tr()/translatePair() template calls (all use trf)");
}

if (scan.mismatchedTrfCalls.length > 0) {
  reportFail(`Found ${scan.mismatchedTrfCalls.length} trf()/translateTemplate() placeholder mismatch(es):`);
  scan.mismatchedTrfCalls.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("100% trf()/translateTemplate() placeholder parity between HU and EN");
}

if (scan.hardcodedJsxTexts.length > 0) {
  reportFail(`Found ${scan.hardcodedJsxTexts.length} hardcoded JSX text node(s):`);
  scan.hardcodedJsxTexts.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero unlocalized hardcoded JSX text nodes");
}

if (scan.hardcodedAttrs.length > 0) {
  reportFail(`Found ${scan.hardcodedAttrs.length} hardcoded UI attribute(s) (placeholder/title/aria-label/alt):`);
  scan.hardcodedAttrs.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero unlocalized UI attributes (placeholder/title/aria-label/alt)");
}

if (scan.missingLocaleArgCalls.length > 0) {
  reportFail(`Found ${scan.missingLocaleArgCalls.length} toLocale*String() call(s) missing bcp47 locale argument:`);
  scan.missingLocaleArgCalls.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero toLocale*String() calls missing explicit bcp47 locale");
}

if (scan.strayHungarianStrings.length > 0) {
  reportFail(`Found ${scan.strayHungarianStrings.length} stray Hungarian string literal(s) outside tr/trf/*Hu:`);
  scan.strayHungarianStrings.slice(0, 30).forEach((v) => console.error(`  ${v}`));
} else {
  reportPass("Zero stray Hungarian string literals outside tr()/trf()/*Hu");
}

// 3. 100% phrase dictionary completeness + placeholder parity + anti-leakage across all 6 JSONs
for (const code of EXTRA_CODES) {
  const jsonPath = path.join(PHRASES_DIR, `${code}.json`);
  if (!fs.existsSync(jsonPath)) {
    reportFail(`Missing phrase dictionary file: ${jsonPath}`);
    continue;
  }
  let dict;
  try {
    dict = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  } catch (e) {
    reportFail(`Invalid JSON in ${jsonPath}: ${e.message}`);
    continue;
  }

  const missing = [];
  const empty = [];
  const phMismatches = [];
  const huLeaks = [];
  let multiWordTotal = 0;
  let multiWordTranslated = 0;
  let scriptTotal = 0;
  let scriptMatched = 0;
  const scriptRx = SCRIPT_PATTERNS[code];

  for (const [enKey, huVal] of scan.phrases.entries()) {
    if (!Object.prototype.hasOwnProperty.call(dict, enKey)) {
      missing.push(enKey);
      continue;
    }
    const val = dict[enKey];
    if (typeof val !== "string" || !val.trim()) {
      empty.push(enKey);
      continue;
    }
    const pEn = extractPlaceholders(enKey).join(",");
    const pVal = extractPlaceholders(val).join(",");
    if (pEn !== pVal) {
      phMismatches.push(`"${enKey}" ({${pEn}}) => "${val}" ({${pVal}})`);
    }
    if (isHungarianLeak(enKey, huVal, val)) {
      huLeaks.push(`"${enKey}" => "${val}"`);
    }
    if (enKey.includes(" ") && enKey.length > 12) {
      multiWordTotal++;
      if (val !== enKey) multiWordTranslated++;
      if (scriptRx && enKey.length > 18 && !/https?:\/\/|local:\/\/\/|@|\.json|\.md|\.exe|\.dmg|CARGO_|meta-llama\//.test(enKey)) {
        const alphaWords = enKey.match(/[A-Za-z]{4,}/g) || [];
        if (alphaWords.length >= 2) {
          scriptTotal++;
          if (scriptRx.test(val)) scriptMatched++;
        }
      }
    }
  }

  if (missing.length || empty.length || phMismatches.length || huLeaks.length) {
    reportFail(
      `phrases/${code}.json failed: missing=${missing.length}, empty=${empty.length}, phMismatch=${phMismatches.length}, huLeak=${huLeaks.length}`
    );
    missing.slice(0, 10).forEach((k) => console.error(`  MISSING [${code}]: ${k}`));
    empty.slice(0, 10).forEach((k) => console.error(`  EMPTY [${code}]: ${k}`));
    phMismatches.slice(0, 10).forEach((m) => console.error(`  PH_MISMATCH [${code}]: ${m}`));
    huLeaks.slice(0, 10).forEach((l) => console.error(`  HU_LEAK [${code}]: ${l}`));
  } else {
    const pct = ((multiWordTranslated / Math.max(1, multiWordTotal)) * 100).toFixed(1);
    const scriptPct = scriptRx && scriptTotal > 0 ? (scriptMatched / scriptTotal) * 100 : 100;
    if (Number(pct) < 90) {
      reportFail(`phrases/${code}.json multi-word localization too low: ${pct}% (expected >= 90%)`);
    } else if (scriptPct < 85) {
      reportFail(`phrases/${code}.json native script coverage too low: ${scriptPct.toFixed(1)}% (expected >= 85%)`);
    } else {
      const scriptInfo = scriptRx && scriptTotal > 0 ? `, ${scriptPct.toFixed(1)}% native script` : "";
      reportPass(
        `phrases/${code}.json: 100% coverage (${scan.phrases.size} keys), 0 HU leaks, ${pct}% localized multi-word phrases${scriptInfo}`
      );
    }
  }
}

const catalogPath = path.join(PHRASES_DIR, "catalog.json");
if (!fs.existsSync(catalogPath)) {
  reportFail("Missing src/i18n/phrases/catalog.json (run `npm run sync:i18n-catalog`)");
} else {
  const catalogObj = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const missingCat = [...scan.phrases.keys()].filter((k) => !(k in catalogObj));
  const extraCat = Object.keys(catalogObj).filter((k) => !scan.phrases.has(k));
  if (missingCat.length > 0 || extraCat.length > 0) {
    reportFail(
      `phrases/catalog.json out of sync: missing=${missingCat.length}, stale=${extraCat.length} (run \`npm run sync:i18n-catalog\`)`
    );
  } else {
    reportPass(`phrases/catalog.json is 100% synced (${scan.phrases.size} AST phrases with module groups)`);
  }
}

if (failed) {
  process.exit(1);
}
console.log(`All AST & ${EXTRA_CODES.length + 2}-language i18n verification checks passed.`);
