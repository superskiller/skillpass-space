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
const appTsx = fs.readFileSync(path.join(rootDir, "src/App.tsx"), "utf8");
const projectPassTsx = fs.readFileSync(
  path.join(rootDir, "src/components/ProjectPassView.tsx"),
  "utf8"
);
const talkPassTsx = fs.readFileSync(
  path.join(rootDir, "src/components/TalkPassView.tsx"),
  "utf8"
);
const drivesTsx = fs.readFileSync(
  path.join(rootDir, "src/components/DrivesView.tsx"),
  "utf8"
);
const contactsPassTsx = fs.readFileSync(
  path.join(rootDir, "src/components/ContactsPassView.tsx"),
  "utf8"
);
const screenPassTsx = fs.readFileSync(
  path.join(rootDir, "src/components/ScreenPassView.tsx"),
  "utf8"
);
const releaseYml = fs.readFileSync(
  path.resolve(rootDir, "../../.github/workflows/release.yml"),
  "utf8"
);
const vaultRs = fs.readFileSync(
  path.resolve(rootDir, "../../crates/filepass-vault/src/lib.rs"),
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
  {
    name: "Mobile .app-shell.is-mobile zeroes padding-bottom so nav sits flush without gap",
    ok: /\.app-shell\.is-mobile\s*\{[\s\S]*?padding-bottom:\s*0;/m.test(stylesCss),
  },
  {
    name: "Mobile .toast-pill anchors at top above bottom nav / action bar",
    ok: /@media\s*\(max-width:\s*767px\)[\s\S]*?\.toast-pill\s*\{[\s\S]*?top:\s*calc\(56px/m.test(
      stylesCss
    ),
  },
  {
    name: "App.tsx passes isMobile to DashboardView, DrivesView, ProjectPassView, TalkPassView, RemotePassView, ScreenPassView, AutoPassView, AnonimPassView, QueuePassView, ContactsPassView & OrganigramPassView",
    ok:
      /<DashboardView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<DrivesView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<ProjectPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<TalkPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<RemotePassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<ScreenPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<AutoPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<AnonimPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<QueuePassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<ContactsPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx) &&
      /<OrganigramPassView[\s\S]*?isMobile=\{isMobile\}/.test(appTsx),
  },
  {
    name: "Mobile Workspace switcher present in Topbar & Drawer",
    ok:
      appTopbarTsx.includes("data-mobile-workspace-switcher") &&
      appTsx.includes("data-mobile-workspace-strip"),
  },
  {
    name: "ProjectPass, TalkPass, DrivePass & ContactsPass implement data-mobile-back Master->Detail",
    ok:
      projectPassTsx.includes("data-mobile-back") &&
      talkPassTsx.includes("data-mobile-back") &&
      drivesTsx.includes("data-mobile-back") &&
      contactsPassTsx.includes("data-mobile-back"),
  },
  {
    name: "ScreenPass mobile uses gallery/camera/blank-canvas instead of desktop screen capture",
    ok:
      screenPassTsx.includes('capture="environment"') &&
      screenPassTsx.includes("handleStartBlankCanvas"),
  },
  {
    name: "Android OIDC workflow includes external Chrome intent, queries & WindowInsetsCompat",
    ok:
      releaseYml.includes("openInExternalChrome") &&
      releaseYml.includes("com.android.chrome") &&
      releaseYml.includes("WindowInsetsCompat"),
  },
  {
    name: "DrivePass Rust vault implements host-aware online resolution for Android drives",
    ok: vaultRs.includes("pub fn get_drive_details_for_host"),
  },
  {
    name: "Design Kit enforces primary button hover contrast (no unguarded .btn-sm:hover override)",
    ok: (() => {
      const hasPrimaryHover =
        /\.btn-sm\.primary:hover:not\(:disabled\)[\s\S]*?var\(--sp-btn-primary-hover\)/.test(
          superappCss
        );
      const rawSuperapp = fs.readFileSync(
        path.join(rootDir, "src/styles/superapp.css"),
        "utf8"
      );
      const hasUnguardedSmHover = /^\.btn-sm:hover(?::not\(:disabled\))?\s*\{/m.test(
        rawSuperapp
      );
      return hasPrimaryHover && !hasUnguardedSmHover;
    })(),
  },
  {
    name: "Space Control Deck anchors dynamically to --sp-topbar-bottom with overflow: hidden (no hardcoded top: 48px)",
    ok: (() => {
      const deckCss = fs.readFileSync(
        path.join(rootDir, "src/styles/space-deck.css"),
        "utf8"
      );
      const m = deckCss.match(/\.sp-deck-backdrop\s*\{([\s\S]*?)\}/);
      if (!m) return false;
      return (
        m[1].includes("var(--sp-topbar-bottom") &&
        m[1].includes("overflow: hidden") &&
        !m[1].includes("top: 48px")
      );
    })(),
  },
  {
    name: "Floating Orb accepts first mouse, avoids pointer capture blocking click, routes center to Dashboard, and AppRail ws pill sets flex-shrink: 0",
    ok: (() => {
      const talkOverlayRs = fs.readFileSync(
        path.join(rootDir, "src-tauri/src/talk_overlay.rs"),
        "utf8"
      );
      const bubbleTsx = fs.readFileSync(
        path.join(rootDir, "src/components/TalkBubbleOverlay.tsx"),
        "utf8"
      );
      const firstMouseMatches = (talkOverlayRs.match(/\.accept_first_mouse\(true\)/g) || []).length;
      const hasWsPillNoShrink = /\.rail-ws-pill\s*\{[\s\S]*?flex-shrink:\s*0/.test(superappCss);
      const noPointerCaptureInOrb = !bubbleTsx.includes("setPointerCapture");
      const routesToDashboard = /const handleOpenOrb[\s\S]*?openPassAppInMain\("dashboard"\)/.test(bubbleTsx);
      return firstMouseMatches >= 2 && hasWsPillNoShrink && noPointerCaptureInOrb && routesToDashboard;
    })(),
  },
  {
    name: "Design Kit cards prevent vertical flex squish and Dashboard renders clickable Attention panel with task deep-links",
    ok: (() => {
      const dkCss = fs.readFileSync(path.join(rootDir, "src/styles/design-kit.css"), "utf8");
      const dashCss = fs.readFileSync(path.join(rootDir, "src/styles/dashboard.css"), "utf8");
      const dashTsx = fs.readFileSync(path.join(rootDir, "src/components/DashboardView.tsx"), "utf8");
      const accentNoShrink = /\.sp-card-accent\s*\{[\s\S]*?flex-shrink:\s*0/.test(dkCss);
      const dashChildNoShrink = /\.dash-scroll\s*>\s*\*\s*\{[\s\S]*?flex-shrink:\s*0/.test(dashCss);
      const hasAttentionPanel = dashTsx.includes('data-testid="dashboard-attention-panel"');
      const hasTaskDeepLink = dashTsx.includes("onOpenProject(m.project.id, tk.id)");
      return accentNoShrink && dashChildNoShrink && hasAttentionPanel && hasTaskDeepLink;
    })(),
  },
  {
    name: "Passive list_drives() avoids fs::read_dir() on macOS removable /Volumes paths (prevents TCC popup loop)",
    ok: (() => {
      const hasGuard =
        vaultRs.includes('cfg!(target_os = "macos")') &&
        vaultRs.includes('d.mount_path.starts_with("/Volumes/")') &&
        /let root_empty = if cfg!\(target_os = "macos"\)[\s\S]{0,200}fs::read_dir\(&d\.mount_path\)/.test(
          vaultRs
        );
      return hasGuard;
    })(),
  },
  {
    name: "AppRail .rail-btn > span excludes .sp-app-icon-badge so icons stay dead-center",
    ok: /\.rail-btn\s*>\s*span:not\(\.rail-badge\):not\(\.sp-app-icon-badge\)/.test(
      stylesCss
    ),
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
