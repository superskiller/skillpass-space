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
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-core-unit-"));
  const outFile = path.join(tmpDir, "keyboard.mjs");
  esbuild.buildSync({
    entryPoints: [path.join(UI_ROOT, "src/utils/keyboard.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2023",
    outfile: outFile,
  });
  keyboard = await import(pathToFileURL(outFile).href);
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
    for (const locale of ["de", "es", "ro", "sk", "sr", "tr"]) {
      const chunk = files.find((f) => new RegExp(`^${locale}-.*\\.js$`).test(f));
      assert.ok(chunk, `Expected lazy phrase chunk ${locale}-*.js in dist/assets/`);
    }
  });
});
