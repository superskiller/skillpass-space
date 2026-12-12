#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const stylesCss = fs.readFileSync(path.join(rootDir, "src/styles.css"), "utf8");
const stylesDir = path.join(rootDir, "src/styles");
const superappCss = fs
  .readdirSync(stylesDir)
  .filter((f) => f.endsWith(".css"))
  .sort()
  .map((f) => fs.readFileSync(path.join(stylesDir, f), "utf8"))
  .join("\n");
const appTopbarTsx = fs.readFileSync(
  path.join(rootDir, "src/components/AppTopbar.tsx"),
  "utf8"
);

const checks = [
  {
    name: "Mobile topbar forbids wrapping (.app-topbar-mobile flex-wrap: nowrap)",
    ok:
      /\.app-topbar-mobile\s*\{[\s\S]*?flex-wrap:\s*nowrap/m.test(stylesCss) &&
      /\.sp-chrome-header\s+\.app-topbar\.app-topbar-mobile\s*\{[\s\S]*?flex-wrap:\s*nowrap/m.test(
        superappCss
      ),
  },
  {
    name: "Mobile topbar does not hard-clip to height: 48px without auto",
    ok: /\.app-topbar-mobile\s*\{[\s\S]*?height:\s*auto\s*!important;/m.test(
      stylesCss
    ),
  },
  {
    name: "1200px breakpoint excludes .app-topbar-mobile from wrapping",
    ok: /\.app-topbar:not\(\.app-topbar-mobile\)/.test(stylesCss),
  },
  {
    name: "Mobile shell blocks horizontal page overflow",
    ok: /\.app-shell\.is-mobile[\s\S]*?overflow-x:\s*hidden/m.test(superappCss),
  },
  {
    name: "NotesPass masonry collapses to 1 column <=767px",
    ok: /@media\s*\(max-width:\s*767px\)[\s\S]*?\.keep-masonry\s*\{[\s\S]*?column-count:\s*1/m.test(
      superappCss
    ),
  },
  {
    name: "AppTopbar mobile branch stays single-row (no LanguageSwitcher or storage pill)",
    ok: (() => {
      const m = appTopbarTsx.match(
        /if\s*\(isMobile\)\s*\{([\s\S]*?)return\s*\(([\s\S]*?)\n\s*\);\s*\}/
      );
      if (!m) return false;
      const mobileBlock = m[2];
      return (
        !mobileBlock.includes("<LanguageSwitcher") &&
        !mobileBlock.includes("sp-storage-pill")
      );
    })(),
  },
];

let failed = 0;
for (const c of checks) {
  if (c.ok) {
    console.log(`PASS: ${c.name}`);
  } else {
    console.error(`FAIL: ${c.name}`);
    failed += 1;
  }
}

if (failed > 0) {
  process.exit(1);
}
console.log(`All ${checks.length} mobile UI layout safety checks passed.`);
