#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

const UI_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(UI_DIR, "..", "..");
const skipRust = process.argv.includes("--skip-rust");

const steps = [
  {
    pillar: "1. Nyelvesítés (8-Language i18n AST)",
    cmd: "npm",
    args: ["run", "verify:i18n"],
    cwd: UI_DIR,
  },
  {
    pillar: "1. Nyelvesítés (Unit Test Suite)",
    cmd: "npm",
    args: ["run", "test:i18n"],
    cwd: UI_DIR,
  },
  {
    pillar: "2. Biztonság & Store/Marketplace Megfelelés",
    cmd: "npm",
    args: ["run", "verify:store"],
    cwd: UI_DIR,
  },
  ...(skipRust
    ? []
    : [
        {
          pillar: "2. Rust Core & Auth/Sync Unit Tesztek",
          cmd: "cargo",
          args: ["test", "--workspace"],
          cwd: REPO_ROOT,
          env: { ...process.env, CARGO_NET_OFFLINE: "true" },
        },
      ]),
  {
    pillar: "3. Production Build (tsc + vite build)",
    cmd: "npm",
    args: ["run", "build"],
    cwd: UI_DIR,
  },
  {
    pillar: "3. Frontend Unit, CSP & Bundle Budget Tesztek",
    cmd: "npm",
    args: ["run", "test:unit"],
    cwd: UI_DIR,
  },
  {
    pillar: "4. Mobil UI Biztonsági Szabályok",
    cmd: "npm",
    args: ["run", "verify:ui"],
    cwd: UI_DIR,
  },
  {
    pillar: "4. Vizuális Layout & Átfedés-Geometria (4 felbontás × tr/hu)",
    cmd: "npm",
    args: ["run", "verify:layout"],
    cwd: UI_DIR,
  },
  {
    pillar: "4. Teljes Playwright E2E Füstteszt (hu/en/tr/de)",
    cmd: "npm",
    args: ["run", "verify:e2e"],
    cwd: UI_DIR,
  },
];

const results = [];
let failed = false;

for (const step of steps) {
  console.log(`\n============================================================`);
  console.log(`▶ ${step.pillar}`);
  console.log(`  $ ${step.cmd} ${step.args.join(" ")}`);
  console.log(`============================================================`);
  const t0 = Date.now();
  const res = spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    env: step.env || process.env,
    stdio: "inherit",
  });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const ok = res.status === 0;
  results.push({ pillar: step.pillar, ok, sec });
  if (!ok) {
    failed = true;
    break;
  }
}

console.log(`\n==================== RELEASE QA ÖSSZESÍTŐ ====================`);
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.sec}s]  ${r.pillar}`);
}
if (failed) {
  console.error("\nRELEASE QA BLOCKED: Fix the failed pillar above before tagging or releasing.");
  process.exit(1);
}
console.log("\nALL 4 RELEASE QA PILLARS PASSED.");
