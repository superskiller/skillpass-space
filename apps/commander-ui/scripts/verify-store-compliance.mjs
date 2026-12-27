#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");

let failed = false;

function pass(msg) {
  console.log(`PASS: ${msg}`);
}

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  failed = true;
}

function readRel(rel) {
  return fs.readFileSync(path.join(SRC_DIR, rel), "utf8");
}

// 1. Scan src/ for dangerous XSS / dynamic eval sinks
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) files.push(full);
  }
}
walk(SRC_DIR);

const dangerHits = [];
for (const f of files) {
  const rel = path.relative(ROOT, f);
  const lines = fs.readFileSync(f, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (/dangerouslySetInnerHTML|\beval\s*\(|document\.write\s*\(/.test(ln)) {
      dangerHits.push(`${rel}:${i + 1}: ${ln.trim().slice(0, 100)}`);
    }
  }
}
if (dangerHits.length > 0) {
  fail(`Dangerous DOM/eval sinks found:\n  ${dangerHits.join("\n  ")}`);
} else {
  pass("Zero dangerouslySetInnerHTML / eval() / document.write() patterns in src/");
}

// 2. Account deletion + Privacy Policy reachable in-app (Apple 5.1.1(v) + Google Play Data Safety)
const accountMenu = readRel("components/AccountMenu.tsx");
const settingsModal = readRel("components/SettingsModal.tsx");
if (
  accountMenu.includes("https://superskiller.com/privacy#account-deletion") &&
  accountMenu.includes("https://superskiller.com/privacy") &&
  settingsModal.includes("https://superskiller.com/privacy#account-deletion") &&
  settingsModal.includes("https://superskiller.com/privacy")
) {
  pass("In-app Privacy Policy and Account Deletion URLs verified in AccountMenu and SettingsModal");
} else {
  fail("Missing Privacy Policy or Account Deletion link in AccountMenu.tsx or SettingsModal.tsx");
}

// 3. Mobile & Desktop Store self-update guard (Google Play / Apple App Store / Microsoft Store compliance)
if (
  (settingsModal.includes("isStoreManagedBuild") || settingsModal.includes("isMobileStoreBuild")) &&
  settingsModal.includes("if (mobileStoreBuild)") &&
  settingsModal.includes("!mobileStoreBuild &&")
) {
  pass("Store-managed self-update guard verified in SettingsModal.tsx");
} else {
  fail("SettingsModal.tsx must guard in-app APK/binary updates with isStoreManagedBuild()");
}

// 4. Digital goods & restricted content guards in SpaceDeckDrawer & StoreModal
const deckDrawer = readRel("space-chrome/SpaceDeckDrawer.tsx");
const storeModal = readRel("components/StoreModal.tsx");
if (
  deckDrawer.includes("capabilities.storeMobileRestricted") &&
  deckDrawer.includes("digital_goods") &&
  storeModal.includes("storeMobileRestricted") &&
  storeModal.includes("digital_goods")
) {
  pass("Digital goods & Store compliance filtering verified in SpaceDeckDrawer and StoreModal");
} else {
  fail("Missing storeMobileRestricted/digital_goods filter in SpaceDeckDrawer or StoreModal");
}

// 5. Early Alpha Terms Gate & React ErrorBoundary wiring
const mainTsx = readRel("main.tsx");
const appTsx = readRel("App.tsx");
if (
  appTsx.includes("EarlyAlphaTermsGate") &&
  mainTsx.includes("<ErrorBoundary") &&
  appTsx.includes("<ErrorBoundary")
) {
  pass("EarlyAlphaTermsGate and ErrorBoundary crash isolation verified in main.tsx & App.tsx");
} else {
  fail("Missing EarlyAlphaTermsGate or ErrorBoundary in main.tsx / App.tsx");
}

// 6. Windows Microsoft Store package validation guards (perMachine HKLM ARP, silent /S, WiX UpgradeCode)
const tauriConf = JSON.parse(fs.readFileSync(path.join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
const nsisHooks = fs.readFileSync(path.join(ROOT, "src-tauri", "nsis-hooks.nsh"), "utf8");
const nsisCfg = tauriConf?.bundle?.windows?.nsis;
const wixCfg = tauriConf?.bundle?.windows?.wix;
const webviewMode = tauriConf?.bundle?.windows?.webviewInstallMode?.type;
const csp = tauriConf?.app?.security?.csp;
const postInstallBody = (nsisHooks.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/) || [])[1] || "";

const connectSrcMatch = typeof csp === "string" ? csp.match(/connect-src\s+([^;]+)/i) : null;
const connectSrc = connectSrcMatch ? connectSrcMatch[1] : "";
const cspHasNoWildcardConnect =
  Boolean(connectSrc) && !/(^|\s)(https:|wss:|\*)(\s|$)/.test(connectSrc);

if (
  typeof csp === "string" &&
  csp.includes("default-src") &&
  csp.includes("object-src 'none'") &&
  cspHasNoWildcardConnect
) {
  pass("Strict Tauri Content Security Policy (CSP) enabled without connect-src https:/wss: wildcards");
} else {
  fail(
    "tauri.conf.json app.security.csp must define a strict CSP (object-src 'none') and NO wildcard https:/wss: in connect-src"
  );
}

if (
  tauriConf?.bundle?.publisher === "SuperSkiller.com ZRt." &&
  nsisCfg?.installMode === "perMachine" &&
  Array.isArray(nsisCfg?.languages) &&
  nsisCfg.languages.length >= 8 &&
  typeof nsisCfg?.displayLanguageSelector === "boolean" &&
  webviewMode === "skip" &&
  Boolean(wixCfg?.upgradeCode) &&
  postInstallBody.includes("WriteRegStr HKLM") &&
  !/\bMessageBox\b|WriteRegStr\s+HKCU/.test(postInstallBody)
) {
  pass("Windows Store validation rules verified (perMachine HKLM ARP, 8-lang NSIS silent hooks, WiX upgradeCode)");
} else {
  fail(
    "Windows installer config fails Microsoft Store requirements (need perMachine, >=8 NSIS languages, displayLanguageSelector boolean, webviewInstallMode.type=skip, wix.upgradeCode, and HKLM-only silent NSIS_HOOK_POSTINSTALL)"
  );
}

const customNshMap = nsisCfg?.customLanguageFiles || {};
for (const reqLang of ["Hungarian", "Romanian", "Slovak", "SerbianLatin"]) {
  const relNsh = customNshMap[reqLang];
  const fullNsh = relNsh ? path.join(ROOT, "src-tauri", relNsh) : "";
  if (!fullNsh || !fs.existsSync(fullNsh)) {
    fail(`Missing NSIS customLanguageFiles entry for ${reqLang}: ${relNsh || "(unset)"}`);
    continue;
  }
  const buf = fs.readFileSync(fullNsh);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const txt = buf.toString("utf8");
  const missingKeys = ["createDesktop", "deleteAppData", "alreadyInstalled", "noPermissionToCloseApp"].filter(
    (k) => !txt.includes(`LangString ${k} `)
  );
  if (hasBom || missingKeys.length > 0) {
    fail(`NSIS ${reqLang}.nsh invalid (hasBom=${hasBom}, missing=${missingKeys.join(",")})`);
  }
}
pass("Custom UTF-8 (no-BOM) NSIS language files verified for Hungarian, Romanian, Slovak, SerbianLatin");

// 7. Sovereign EU Cosmos default & zero Big-Tech lock-in checks
const syncConfigRs = fs.readFileSync(
  path.resolve(ROOT, "..", "..", "crates", "filepass-sync", "src", "config.rs"),
  "utf8"
);
const daemonSuperappRs = fs.readFileSync(
  path.resolve(ROOT, "..", "..", "crates", "filepass-daemon", "src", "superapp.rs"),
  "utf8"
);
const whisperWorkerTs = readRel("workers/whisperWorker.ts");
const ecosystemCatalogTs = readRel("space-chrome/ecosystemCatalog.ts");
const webrtcCallTs = readRel("utils/webrtcCall.ts");

const webrtcGoogleStunOnlyInStandard =
  webrtcCallTs.includes("async function resolveIceConfig()") &&
  webrtcCallTs.includes('if (eff.mode === "standard")') &&
  (!webrtcCallTs.includes("stun.l.google.com") ||
    webrtcCallTs.indexOf("stun.l.google.com") > webrtcCallTs.indexOf('if (eff.mode === "standard")'));

if (
  syncConfigRs.includes("#[default]") &&
  /enum NetworkSovereigntyMode[\s\S]*#\[default\]\s*EuCosmos/.test(syncConfigRs) &&
  whisperWorkerTs.includes("https://models.skillpass.space/") &&
  ecosystemCatalogTs.includes("https://registry.skillpass.space/index.json") &&
  typeof csp === "string" &&
  csp.includes("wss://*.skillpass.space") &&
  !daemonSuperappRs.includes("stun.l.google.com") &&
  webrtcGoogleStunOnlyInStandard
) {
  pass("Sovereign EU Cosmos defaults (0 mandatory Big-Tech endpoints) verified across Rust + TS + CSP");
} else {
  fail(
    "Sovereign EU Cosmos default check failed: expected EuCosmos #[default], models/registry.skillpass.space defaults, wss://*.skillpass.space CSP, and zero unconditional Google STUN"
  );
}

if (failed) {
  process.exit(1);
}
console.log("All Store compliance & security checks passed.");
