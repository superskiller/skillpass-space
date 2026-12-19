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
const EXTRA_CODES = [
  "de", "es", "tr", "ro", "sk", "sr",
  "he", "ar", "fr", "ru", "uk", "pl", "cs", "el", "pt", "zh",
  "hi", "bn", "ja", "ko", "it", "vi", "nl", "da", "no", "sv", "bg", "hr",
];
const ALL_CODES = ["hu", "en", ...EXTRA_CODES];

let core;
let studio;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-i18n-unit-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }));
  esbuild.buildSync({
    entryPoints: [
      path.join(UI_ROOT, "src/i18n/core.ts"),
      path.join(UI_ROOT, "src/i18n/studioUtils.ts"),
    ],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    chunkNames: "chunk-[name]-[hash]",
    outdir: tmpDir,
  });
  core = await import(pathToFileURL(path.join(tmpDir, "core.js")).href);
  studio = await import(pathToFileURL(path.join(tmpDir, "studioUtils.js")).href);
  assert.equal(core.isExtraPhrasesLoaded("tr"), false, "Extra phrases should start unloaded before lazy import");
  assert.equal(await core.ensureExtraPhrasesLoaded("tr"), true, "ensureExtraPhrasesLoaded('tr') must succeed");
  assert.equal(core.isExtraPhrasesLoaded("tr"), true, "tr must be marked loaded after ensureExtraPhrasesLoaded");
  await core.preloadAllExtraPhrases();
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("SkillPass i18n Core & Built-in Locales", () => {
  test("all 30 built-in locales share exact key parity and non-empty strings", () => {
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
    assert.equal(core.bcp47ForLang("he"), "he-IL");
    assert.equal(core.bcp47ForLang("ar"), "ar-SA");
    assert.equal(core.bcp47ForLang("fr"), "fr-FR");
    assert.equal(core.bcp47ForLang("ru"), "ru-RU");
    assert.equal(core.bcp47ForLang("uk"), "uk-UA");
    assert.equal(core.bcp47ForLang("pl"), "pl-PL");
    assert.equal(core.bcp47ForLang("cs"), "cs-CZ");
    assert.equal(core.bcp47ForLang("el"), "el-GR");
    assert.equal(core.bcp47ForLang("pt"), "pt-PT");
    assert.equal(core.bcp47ForLang("zh"), "zh-CN");
    assert.equal(core.bcp47ForLang("hi"), "hi-IN");
    assert.equal(core.bcp47ForLang("bn"), "bn-BD");
    assert.equal(core.bcp47ForLang("ja"), "ja-JP");
    assert.equal(core.bcp47ForLang("ko"), "ko-KR");
    assert.equal(core.bcp47ForLang("it"), "it-IT");
    assert.equal(core.bcp47ForLang("vi"), "vi-VN");
    assert.equal(core.bcp47ForLang("nl"), "nl-NL");
    assert.equal(core.bcp47ForLang("da"), "da-DK");
    assert.equal(core.bcp47ForLang("no"), "nb-NO");
    assert.equal(core.bcp47ForLang("sv"), "sv-SE");
    assert.equal(core.bcp47ForLang("bg"), "bg-BG");
    assert.equal(core.bcp47ForLang("hr"), "hr-HR");
    assert.equal(core.isRtlLocale("ar"), true);
    assert.equal(core.isRtlLocale("he"), true);
    assert.equal(core.isRtlLocale("he-IL"), true);
    assert.equal(core.isRtlLocale("fr"), false);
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
    assert.equal(
      core.translatePair("hu", "Aktívak", "Active", { Active: "Saját felülírás" }),
      "Saját felülírás"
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

describe("28-Extra-Language Phrase Dictionaries & Screenshot Regression Coverage", () => {
  test("NotesPass, Topbar, Rail & Widget strings translate natively across core and new languages", () => {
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
      for (const sampleLang of ["tr", "de", "he", "ar", "fr", "ja", "zh", "uk", "hi", "hr"]) {
        const val = core.translatePair(sampleLang, hu, enKey);
        const isExactCognate =
          sampleLang === "fr" && (enKey === "volumes" || enKey === "Contacts");
        if (!isExactCognate) {
          assert.notEqual(val, enKey, `${sampleLang} must not fall back to English for "${enKey}"`);
        }
        assert.notEqual(val, hu, `${sampleLang} must not equal Hungarian for "${enKey}"`);
      }
    }
  });

  test("all 28 phrase JSONs cover 100% of AST phrases with matching placeholders & real localization", () => {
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

describe("Language Studio Engine (studioUtils.ts)", () => {
  const sampleEntries = [
    {
      id: "topbar.settings",
      kind: "core",
      group: "Core UI",
      hu: "Beállítások",
      en: "Settings",
      placeholders: [],
    },
    {
      id: "Saved {0} items in {1}.",
      kind: "phrase",
      group: "CopyPass",
      hu: "{0} elem elmentve ide: {1}.",
      en: "Saved {0} items in {1}.",
      placeholders: ["0", "1"],
    },
    {
      id: "Longer Hungarian sentence check",
      kind: "phrase",
      group: "NotesPass",
      hu: "Hosszabb magyar nyelvű ellenőrző mondat",
      en: "Longer Hungarian sentence check",
      placeholders: [],
    },
  ];

  test("validates missing entries, placeholder parity, and Hungarian leaks", () => {
    assert.equal(studio.validateStudioValue(sampleEntries[0], "", "fr").status, "missing");
    assert.equal(studio.validateStudioValue(sampleEntries[0], "Paramètres", "fr").status, "ok");

    const phErr = studio.validateStudioValue(sampleEntries[1], "{0} éléments enregistrés.", "fr");
    assert.equal(phErr.status, "placeholder_error");
    assert.deepEqual(phErr.missingPlaceholders, ["1"]);

    const huLeak = studio.validateStudioValue(
      sampleEntries[2],
      "Hosszabb magyar nyelvű ellenőrző mondat",
      "fr"
    );
    assert.equal(huLeak.status, "hu_leak");
    assert.equal(
      studio.validateStudioValue(sampleEntries[2], "Hosszabb magyar nyelvű ellenőrző mondat", "hu").status,
      "ok"
    );
  });

  test("computes accurate stats, compact JSON/Missing exports, and RFC-4180 CSV roundtrip", () => {
    const draft = {
      "topbar.settings": 'Paramètres, "général"',
      "Saved {0} items in {1}.": "",
    };
    const stats = studio.computeStudioStats(sampleEntries, draft, {}, "fr");
    assert.equal(stats.total, 3);
    assert.equal(stats.translated, 1);
    assert.equal(stats.missing, 2);
    assert.equal(stats.modified, 1);

    const csv = studio.exportLocaleCsv(sampleEntries, draft);
    const parsedCsv = studio.parseImportedLocaleFile(csv, "skillpass-fr.csv");
    assert.equal(parsedCsv.format, "csv");
    assert.equal(parsedCsv.code, "fr");
    assert.equal(parsedCsv.strings["topbar.settings"], 'Paramètres, "général"');

    const missingOnly = JSON.parse(studio.exportMissingOnlyJson(sampleEntries, draft, "fr"));
    assert.deepEqual(Object.keys(missingOnly).sort(), [
      "Longer Hungarian sentence check",
      "Saved {0} items in {1}.",
    ]);
  });

  test("supports AI JSON code-fence parsing, merge vs overwrite, and batch prompt building", () => {
    const batch = studio.buildAiTranslationPrompt(sampleEntries, { "topbar.settings": "Paramètres" }, "fr", "Français", 10);
    assert.equal(batch.batchCount, 2);
    assert.ok(batch.promptText.includes("Français"));
    assert.ok(batch.promptText.includes("Saved {0} items in {1}."));

    const fenced = "```json\n" + JSON.stringify({
      "topbar.settings": "ShouldNotOverwriteInMerge",
      "Saved {0} items in {1}.": "{0} éléments dans {1}.",
      "unknown.extra.key": "ignored",
    }) + "\n```";
    const parsed = studio.parseImportedLocaleFile(fenced, "fr.json");
    const valid = new Set(sampleEntries.map((e) => e.id));

    const merged = studio.mergeImportedStrings({ "topbar.settings": "Paramètres" }, parsed.strings, valid, "merge");
    assert.equal(merged.nextDraft["topbar.settings"], "Paramètres");
    assert.equal(merged.nextDraft["Saved {0} items in {1}."], "{0} éléments dans {1}.");
    assert.equal(merged.appliedCount, 1);
    assert.equal(merged.unknownKeysCount, 1);

    const overwritten = studio.mergeImportedStrings({ "topbar.settings": "Paramètres" }, parsed.strings, valid, "overwrite");
    assert.equal(overwritten.nextDraft["topbar.settings"], "ShouldNotOverwriteInMerge");
    assert.equal(overwritten.appliedCount, 2);
  });
});
