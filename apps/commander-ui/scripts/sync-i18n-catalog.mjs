#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { scanCodebaseI18n } from "./i18n-ast-extract.mjs";

const UI_ROOT = path.resolve(import.meta.dirname, "..");
const CATALOG_PATH = path.join(UI_ROOT, "src", "i18n", "phrases", "catalog.json");

const scan = scanCodebaseI18n(UI_ROOT);
const sortedKeys = [...scan.phrases.keys()].sort((a, b) => a.localeCompare(b));
const out = {};
for (const enKey of sortedKeys) {
  const huVal = scan.phrases.get(enKey) || "";
  const group = scan.phraseGroups.get(enKey) || "Core UI";
  out[enKey] = [huVal, group];
}

fs.mkdirSync(path.dirname(CATALOG_PATH), { recursive: true });
fs.writeFileSync(CATALOG_PATH, JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(`Synced i18n phrase catalog (${sortedKeys.length} phrases) -> ${path.relative(UI_ROOT, CATALOG_PATH)}`);
