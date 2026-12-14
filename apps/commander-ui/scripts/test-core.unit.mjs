#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import esbuild from "../node_modules/esbuild/lib/main.js";

const UI_ROOT = path.resolve(import.meta.dirname, "..");

let keyboard;
let paneHelpers;
let transferEta;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-core-unit-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }));
  esbuild.buildSync({
    entryPoints: [
      path.join(UI_ROOT, "src/utils/keyboard.ts"),
      path.join(UI_ROOT, "src/utils/paneHelpers.ts"),
      path.join(UI_ROOT, "src/utils/transferEta.ts"),
    ],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    outdir: tmpDir,
  });
  keyboard = await import(pathToFileURL(path.join(tmpDir, "keyboard.js")).href);
  paneHelpers = await import(pathToFileURL(path.join(tmpDir, "paneHelpers.js")).href);
  transferEta = await import(pathToFileURL(path.join(tmpDir, "transferEta.js")).href);
});

after(() => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("Keyboard IME Safety Helpers", () => {
  test("detects native isComposing and Safari WebKit keyCode 229", () => {
    assert.equal(keyboard.isImeComposing({ nativeEvent: { isComposing: true }, keyCode: 13 }), true);
    assert.equal(keyboard.isImeComposing({ nativeEvent: { isComposing: false }, keyCode: 229 }), true);
    assert.equal(keyboard.isImeComposing({ nativeEvent: { keyCode: 229 } }), true);
    assert.equal(keyboard.isImeComposing({ nativeEvent: { isComposing: false }, keyCode: 13 }), false);
  });

  test("isEnterSubmit blocks Shift+Enter, non-Enter, and IME compositions", () => {
    assert.equal(keyboard.isEnterSubmit({ key: "Enter", shiftKey: false, keyCode: 13, nativeEvent: { isComposing: false } }), true);
    assert.equal(keyboard.isEnterSubmit({ key: "Enter", shiftKey: true, keyCode: 13 }), false);
    assert.equal(keyboard.isEnterSubmit({ key: "Enter", shiftKey: true, keyCode: 13 }, true), true);
    assert.equal(keyboard.isEnterSubmit({ key: "Enter", nativeEvent: { isComposing: true } }), false);
    assert.equal(keyboard.isEnterSubmit({ key: "Enter", keyCode: 229 }), false);
    assert.equal(keyboard.isEnterSubmit({ key: "Escape", keyCode: 27 }), false);
  });
});

describe("Pane Helpers", () => {
  test("emptyPane initializes single active tab and history", () => {
    const p = paneHelpers.emptyPane("local:///work", "Work");
    assert.equal(p.activeTabId, "tab-1");
    assert.deepEqual(p.tabs, [{ id: "tab-1", title: "Work", uri: "local:///work" }]);
    assert.deepEqual(p.history, ["local:///work"]);
    assert.equal(p.historyIdx, 0);
  });

  test("tabTitleFromUri resolves volume label, localized Android storage, and truncation", () => {
    const vols = [{ id: "v1", label: "Work SSD", uri: "local:///Volumes/WorkSSD/" }];
    assert.equal(paneHelpers.tabTitleFromUri("local:///Volumes/WorkSSD", vols), "Work SSD");
    assert.equal(
      paneHelpers.tabTitleFromUri("local:///storage/emulated/0", [], "en"),
      "Internal Storage"
    );
    assert.equal(
      paneHelpers.tabTitleFromUri("local:///storage/emulated/0", [], "hu"),
      "Belső tárhely"
    );
    const truncated = paneHelpers.tabTitleFromUri("local:///very-long-folder-name-here");
    assert.equal(truncated.endsWith("…"), true);
    assert.equal(truncated.length, 18);
  });

  test("isArchiveUriOrName recognizes supported archive extensions", () => {
    assert.equal(paneHelpers.isArchiveUriOrName("local:///a/backup.ZIP"), true);
    assert.equal(paneHelpers.isArchiveUriOrName("local:///a/dist.tar.gz"), true);
    assert.equal(paneHelpers.isArchiveUriOrName("local:///a/notes.md"), false);
  });
});

describe("Transfer ETA Helpers", () => {
  const trEn = (_hu, en) => en;
  const trHu = (hu, _en) => hu;
  const fmtEn = (_hu, en, args) => en.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ""));
  const fmtHu = (hu, _en, args) => hu.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ""));

  test("returns null for finished, paused, or zero-throughput jobs", () => {
    assert.equal(
      transferEta.estimateTransferEtaSeconds({
        status: "completed",
        total_bytes: 1000,
        bytes_done: 1000,
        speed_bps: 500,
      }),
      null
    );
    assert.equal(
      transferEta.estimateTransferEtaSeconds({
        status: "paused",
        total_bytes: 1000,
        bytes_done: 200,
        speed_bps: 500,
      }),
      null
    );
    assert.equal(
      transferEta.estimateTransferEtaSeconds({
        status: "running",
        total_bytes: 1000,
        bytes_done: 0,
        speed_bps: 0,
      }),
      null
    );
  });

  test("blends instantaneous speed and elapsed average for running jobs", () => {
    const eta = transferEta.estimateTransferEtaSeconds(
      {
        status: "running",
        total_bytes: 123.5 * 1024 ** 3,
        bytes_done: 21.72 * 1024 ** 3,
        speed_bps: 641.2 * 1024 ** 2,
        created_at_ms: 1_000_000,
      },
      1_035_000
    );
    assert.ok(eta !== null && eta > 140 && eta < 180, `Expected ~160s ETA, got ${eta}`);
  });

  test("formats seconds, minutes+seconds, and hours across HU and EN", () => {
    assert.equal(transferEta.formatTransferEta(3, trHu, fmtHu), "< 5 mp");
    assert.equal(transferEta.formatTransferEta(3, trEn, fmtEn), "< 5s");
    assert.equal(transferEta.formatTransferEta(42, trHu, fmtHu), "~42 mp");
    assert.equal(transferEta.formatTransferEta(159, trHu, fmtHu), "~2 p 39 mp");
    assert.equal(transferEta.formatTransferEta(159, trEn, fmtEn), "~2m 39s");
    assert.equal(transferEta.formatTransferEta(720, trHu, fmtHu), "~12 perc");
    assert.equal(transferEta.formatTransferEta(3900, trHu, fmtHu), "~1 ó 5 p");
    assert.equal(transferEta.formatTransferEta(7200, trEn, fmtEn), "~2h");
  });
});

describe("Security, Build & Bundle Budgets", () => {
  test("Tauri configuration enforces non-null strict CSP", () => {
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(UI_ROOT, "src-tauri/tauri.conf.json"), "utf8")
    );
    const csp = tauriConf?.app?.security?.csp;
    assert.equal(typeof csp, "string");
    assert.ok(csp.includes("default-src 'self'"), "CSP must anchor default-src 'self'");
    assert.ok(csp.includes("object-src 'none'"), "CSP must disallow object/plugin embeds");
    assert.ok(!csp.includes("'unsafe-eval'"), "CSP must not allow arbitrary JS unsafe-eval");
    const connectSrc = (csp.match(/connect-src\s+([^;]+)/i) || [])[1] || "";
    assert.ok(
      !/(^|\s)(https:|wss:|\*)(\s|$)/.test(connectSrc),
      `CSP connect-src must not contain wildcard https:, wss:, or *; got: ${connectSrc}`
    );
  });

  test("tsconfig.json targets ES2023 or newer for native toSorted/toReversed", () => {
    const tsconfig = JSON.parse(fs.readFileSync(path.join(UI_ROOT, "tsconfig.json"), "utf8"));
    const target = String(tsconfig?.compilerOptions?.target || "");
    assert.match(target, /^ES202[3-9]|ESNext$/);
  });

  test("production dist/ keeps main index chunk under 1.2 MB and splits 6 lazy phrase chunks", () => {
    const assetsDir = path.join(UI_ROOT, "dist/assets");
    if (!fs.existsSync(assetsDir)) return;
    const files = fs.readdirSync(assetsDir);
    const indexJs = files.find((f) => /^index-.*\.js$/.test(f));
    assert.ok(indexJs, "Expected built dist/assets/index-*.js");
    const sizeBytes = fs.statSync(path.join(assetsDir, indexJs)).size;
    assert.ok(
      sizeBytes < 1_200_000,
      `Initial bundle ${indexJs} is ${(sizeBytes / 1024).toFixed(1)} KB; expected < 1200 KB (i18n must stay lazy-loaded)`
    );
    for (const locale of ["de", "es", "ro", "sk", "sr", "tr", "catalog"]) {
      const chunk = files.find((f) => new RegExp(`^${locale}-.*\\.js$`).test(f));
      assert.ok(chunk, `Expected lazy i18n chunk ${locale}-*.js in dist/assets/`);
    }
    for (const lazyModal of ["SettingsModal", "LanguageStudio"]) {
      const chunk = files.find((f) => new RegExp(`^${lazyModal}-.*\\.js$`).test(f));
      assert.ok(chunk, `Expected lazy-split UI chunk ${lazyModal}-*.js in dist/assets/`);
    }
    const oversizedWasm = files.filter((f) => {
      if (!f.endsWith(".wasm")) return false;
      return fs.statSync(path.join(assetsDir, f)).size > 5 * 1024 * 1024;
    });
    assert.deepEqual(
      oversizedWasm,
      [],
      `Expected no >5 MB bundled WASM assets (ort-wasm loads on-demand), found: ${oversizedWasm.join(", ")}`
    );
  });
});
