#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import esbuild from "../node_modules/esbuild/lib/main.js";
import { extractPlaceholders, isHungarianLeak, scanCodebaseI18n } from "./i18n-ast-extract.mjs";

const UI_ROOT = path.resolve(import.meta.dirname, "..");
const EXTRA_CODES = ["de", "es", "tr", "ro", "sk", "sr"];
const ALL_CODES = ["hu", "en", ...EXTRA_CODES];

let core;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-i18n-unit-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }));
  esbuild.buildSync({
    entryPoints: [path.join(UI_ROOT, "src/i18n/core.ts")],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    chunkNames: "chunk-[name]-[hash]",
    outdir: tmpDir,
  });
  core = await import(pathToFileURL(path.join(tmpDir, "core.js")).href);
  assert.equal(core.isExtraPhrasesLoaded("tr"), false, "Extra phrases should start unloaded before lazy import");
  assert.equal(await core.ensureExtraPhrasesLoaded("tr"), true, "ensureExtraPhrasesLoaded('tr') must succeed");
  assert.equal(core.isExtraPhrasesLoaded("tr"), true, "tr must be marked loaded after ensureExtraPhrasesLoaded");
  await core.preloadAllExtraPhrases();
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("SkillPass i18n Core & Built-in Locales", () => {
  test("all 8 built-in locales share exact key parity and non-empty strings", () => {
    const huKeys = Object.keys(core.BUILTIN_LOCALES.hu).sort();
    assert.ok(huKeys.length >= 300, `Expected >= 300 keys, got ${huKeys.length}`);

    for (const code of ALL_CODES) {
      assert.equal(core.isBuiltinLocale(code), true, `${code} must be built-in`);
      const dict = core.BUILTIN_LOCALES[code];
      const keys = Object.keys(dict).sort();
      assert.deepEqual(keys, huKeys, `Locale '${code}' key set mismatch`);
      for (const k of keys) {
        assert.equal(typeof dict[k], "string");
        assert.ok(dict[k].trim().length > 0, `Empty value for ${code}.${k}`);
        assert.equal(/[őűŐŰ]/.test(dict[k]) && code !== "hu", false, `HU char in ${code}.${k}`);
      }
    }
  });

  test("bcp47ForLang resolves expected locale tags", () => {
    assert.equal(core.bcp47ForLang("hu"), "hu-HU");
    assert.equal(core.bcp47ForLang("en"), "en-US");
    assert.equal(core.bcp47ForLang("tr"), "tr-TR");
    assert.equal(core.bcp47ForLang("de"), "de-DE");
    assert.equal(core.bcp47ForLang("es"), "es-ES");
    assert.equal(core.bcp47ForLang("ro"), "ro-RO");
    assert.equal(core.bcp47ForLang("sk"), "sk-SK");
    assert.equal(core.bcp47ForLang("sr"), "sr-RS");
  });

  test("translatePair resolves hu, en, custom overrides, and fallback", () => {
    assert.equal(core.translatePair("hu", "Aktívak", "Active"), "Aktívak");
    assert.equal(core.translatePair("en", "Aktívak", "Active"), "Active");
    assert.equal(core.translatePair("xx", "Aktívak", "Active"), "Active");
    assert.equal(
      core.translatePair("xx", "Aktívak", "Active", { Active: "Attivo" }),
      "Attivo"
    );
    assert.equal(
      core.translatePair("xx", "Aktívak", "Other", { "Aktívak": "CustomHU" }),
      "CustomHU"
    );
  });

  test("translateTemplate substitutes positional, named, reordered params & preserves literal $", () => {
    assert.equal(
      core.translateTemplate("en", "{0} fájl ({1})", "{0} files ({1})", [12, "4 MB"]),
      "12 files (4 MB)"
    );
    assert.equal(
      core.translateTemplate("hu", "{0} fájl ({1})", "{0} files ({1})", [12, "4 MB"]),
      "12 fájl (4 MB)"
    );
    assert.equal(
      core.translateTemplate("en", "{count} új elem a(z) {name} mappában", "{count} new items in {name}", {
        count: 5,
        name: "$& $$ $1 Work",
      }),
      "5 new items in $& $$ $1 Work"
    );
    // Custom locale can reorder {1} before {0}
    assert.equal(
      core.translateTemplate(
        "xx",
        "{0}: {1}",
        "{0}: {1}",
        ["Alpha", "Beta"],
        { "{0}: {1}": "{1} <- {0}" }
      ),
      "Beta <- Alpha"
    );
  });

  test("translateKey supports custom overrides and unknown locale fallback", () => {
    assert.equal(core.translateKey("tr", "topbar.settings"), "Ayarlar");
    assert.equal(
      core.translateKey("tr", "topbar.settings", { "topbar.settings": "Özel Ayarlar" }),
      "Özel Ayarlar"
    );
    assert.equal(core.translateKey("unknown-lang", "topbar.settings"), "Settings");
  });
});

describe("6-Language Phrase Dictionaries & Screenshot Regression Coverage", () => {
  test("NotesPass, Topbar, Rail & Widget strings translate natively in Turkish (tr) and German (de)", () => {
    const scan = scanCodebaseI18n(UI_ROOT);
    const screenshotEnglishKeys = [
      "Notes, tag studio & live ProjectPass task links",
      "Search notes...",
      "Active",
      "Archived",
      "NotesPass Cloud Sync active",
      "Sync now",
      "Unfiled",
      "New folder",
      "Take a note...",
      "PINNED",
      "OTHER NOTES",
      "To Do",
      "+ Task",
      "To Project",
      "This workspace",
      "Everywhere",
      "New workspace",
      "volumes",
      "active transfers",
      "Contacts",
      "Fast On-the-Fly BLAKE3",
    ];

    for (const enKey of screenshotEnglishKeys) {
      const hu = scan.phrases.get(enKey);
      assert.ok(hu, `Expected "${enKey}" to exist in codebase AST scan`);
      const trVal = core.translatePair("tr", hu, enKey);
      const deVal = core.translatePair("de", hu, enKey);
      assert.notEqual(trVal, enKey, `Turkish must not fall back to English for "${enKey}"`);
      assert.notEqual(trVal, hu, `Turkish must not equal Hungarian for "${enKey}"`);
      assert.notEqual(deVal, enKey, `German must not fall back to English for "${enKey}"`);
      assert.notEqual(deVal, hu, `German must not equal Hungarian for "${enKey}"`);
    }
  });

  test("all 6 phrase JSONs cover 100% of AST phrases with matching placeholders & real localization", () => {
    const scan = scanCodebaseI18n(UI_ROOT);
    for (const code of EXTRA_CODES) {
      const dict = core.EXTRA_PHRASES[code];
      assert.ok(dict && typeof dict === "object", `Missing EXTRA_PHRASES.${code}`);

      let missing = 0;
      let mismatch = 0;
      let huLeak = 0;
      let multiWordTotal = 0;
      let multiWordTranslated = 0;

      for (const [enKey, huVal] of scan.phrases.entries()) {
        const val = dict[enKey];
        if (typeof val !== "string" || !val.trim()) {
          missing++;
          continue;
        }
        if (extractPlaceholders(enKey).join(",") !== extractPlaceholders(val).join(",")) {
          mismatch++;
        }
        if (isHungarianLeak(enKey, huVal, val)) {
          huLeak++;
        }
        if (enKey.includes(" ") && enKey.length > 12) {
          multiWordTotal++;
          if (val !== enKey) multiWordTranslated++;
        }
      }

      assert.equal(missing, 0, `${code}: ${missing} missing phrase(s)`);
      assert.equal(mismatch, 0, `${code}: ${mismatch} placeholder mismatch(es)`);
      assert.equal(huLeak, 0, `${code}: ${huLeak} Hungarian leak(s)`);
      const ratio = multiWordTranslated / Math.max(1, multiWordTotal);
      assert.ok(ratio >= 0.9, `${code}: expected >=90% localized multi-word phrases, got ${(ratio * 100).toFixed(1)}%`);
    }
  });
});
