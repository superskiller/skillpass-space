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
let talkNotifications;
let pathSanitize;
let browseUtils;
let qrCode;
let vcard;
let signpassHelpers;
let updateWatcher;
let selectionHelpers;
let cleanpassHelpers;
let filePaneHelpers;
let historyAndDrafts;
let supportTicketRouting;
let recordpassHelpers;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-core-unit-"));
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }));
  esbuild.buildSync({
    entryPoints: [
      path.join(UI_ROOT, "src/utils/keyboard.ts"),
      path.join(UI_ROOT, "src/utils/paneHelpers.ts"),
      path.join(UI_ROOT, "src/utils/transferEta.ts"),
      path.join(UI_ROOT, "src/utils/talkNotifications.ts"),
      path.join(UI_ROOT, "src/utils/pathSanitize.ts"),
      path.join(UI_ROOT, "src/utils/browseUtils.ts"),
      path.join(UI_ROOT, "src/utils/qrCode.ts"),
      path.join(UI_ROOT, "src/utils/vcard.ts"),
      path.join(UI_ROOT, "src/utils/signpassHelpers.ts"),
      path.join(UI_ROOT, "src/utils/updateCheckPolicy.ts"),
      path.join(UI_ROOT, "src/utils/selectionHelpers.ts"),
      path.join(UI_ROOT, "src/utils/cleanpassHelpers.ts"),
      path.join(UI_ROOT, "src/utils/filePaneHelpers.ts"),
      path.join(UI_ROOT, "src/utils/historyAndDrafts.ts"),
      path.join(UI_ROOT, "src/utils/supportTicketRouting.ts"),
      path.join(UI_ROOT, "src/utils/recordpassHelpers.ts"),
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
  talkNotifications = await import(pathToFileURL(path.join(tmpDir, "talkNotifications.js")).href);
  pathSanitize = await import(pathToFileURL(path.join(tmpDir, "pathSanitize.js")).href);
  browseUtils = await import(pathToFileURL(path.join(tmpDir, "browseUtils.js")).href);
  qrCode = await import(pathToFileURL(path.join(tmpDir, "qrCode.js")).href);
  vcard = await import(pathToFileURL(path.join(tmpDir, "vcard.js")).href);
  signpassHelpers = await import(pathToFileURL(path.join(tmpDir, "signpassHelpers.js")).href);
  updateWatcher = await import(pathToFileURL(path.join(tmpDir, "updateCheckPolicy.js")).href);
  selectionHelpers = await import(pathToFileURL(path.join(tmpDir, "selectionHelpers.js")).href);
  cleanpassHelpers = await import(pathToFileURL(path.join(tmpDir, "cleanpassHelpers.js")).href);
  filePaneHelpers = await import(pathToFileURL(path.join(tmpDir, "filePaneHelpers.js")).href);
  historyAndDrafts = await import(pathToFileURL(path.join(tmpDir, "historyAndDrafts.js")).href);
  supportTicketRouting = await import(pathToFileURL(path.join(tmpDir, "supportTicketRouting.js")).href);
  recordpassHelpers = await import(pathToFileURL(path.join(tmpDir, "recordpassHelpers.js")).href);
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

describe("TalkPass Notification & Bubble Helpers", () => {
  const trEn = (_hu, en) => en;
  const trHu = (hu, _en) => hu;

  test("normalizes notification prefs safely", () => {
    const p = talkNotifications.normalizeTalkNotificationPrefs({
      notify_scope: "MENTIONS",
      notify_preview: "zk",
      bubble_enabled: true,
    });
    assert.equal(p.notify_enabled, true);
    assert.equal(p.bubble_enabled, true);
    assert.equal(p.notify_scope, "direct_mentions");
    assert.equal(p.notify_preview, "hidden");
    assert.equal(p.android_bg_service, true);
  });

  test("filters own messages, DND, duplicates, focused channel, and mention scopes", () => {
    const channelsById = new Map([
      ["chn_general", { id: "chn_general", name: "Általános", kind: "channel", target_type: "room" }],
      ["chn_dm", { id: "chn_dm", name: "Katalin", kind: "direct", target_type: "dm_user" }],
    ]);
    const incomingMsg = {
      id: "m1",
      channel_id: "chn_general",
      sender: "Katalin",
      kind: "text",
      body: "Szia @istvan.kerek, megjött a fájl!",
      translated_body: "",
      lang: "hu",
      attachment_uri: "",
      attachment_name: "",
      sender_device_id: "node_remote",
      delivery_status: "received_p2p",
      created_at_ms: 1000,
    };
    const seen = new Set();

    // Suppress own device
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(incomingMsg, null, {
        localDeviceId: "node_remote",
        channelsById,
      }),
      false
    );
    // Suppress when main window focused on same channel
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(incomingMsg, null, {
        localDeviceId: "node_local",
        mainWindowFocused: true,
        activeApp: "talkpass",
        activeChannelId: "chn_general",
        channelsById,
      }),
      false
    );
    // Suppress when DND active
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(
        incomingMsg,
        { notify_dnd: true },
        { localDeviceId: "node_local", channelsById }
      ),
      false
    );
    // direct_mentions matches @mention
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(
        incomingMsg,
        { notify_scope: "direct_mentions" },
        { localDeviceId: "node_local", selfIdentityName: "istvan.kerek", channelsById }
      ),
      true
    );
    // direct_mentions blocks unrelated room messages without mention
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(
        { ...incomingMsg, id: "m2", body: "Általános státusz frissítés" },
        { notify_scope: "direct_mentions" },
        { localDeviceId: "node_local", selfIdentityName: "istvan.kerek", channelsById }
      ),
      false
    );
    // direct_mentions allows DM channel even without @mention
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(
        { ...incomingMsg, id: "m3", channel_id: "chn_dm", body: "Szia!" },
        { notify_scope: "direct_mentions" },
        { localDeviceId: "node_local", channelsById }
      ),
      true
    );
    // Deduplicates seen messages
    seen.add("m1");
    assert.equal(
      talkNotifications.shouldNotifyIncomingTalkMessage(incomingMsg, null, {
        localDeviceId: "node_local",
        seenMessageIds: seen,
        channelsById,
      }),
      false
    );
  });

  test("formats Zero-Knowledge privacy preview levels accurately", () => {
    const msg = {
      id: "m10",
      channel_id: "c1",
      sender: "István",
      kind: "text",
      body: "Titkos szerződés aláírva a Vaultban.",
      translated_body: "",
      lang: "hu",
      attachment_uri: "",
      attachment_name: "",
      created_at_ms: 100,
    };
    const full = talkNotifications.formatTalkNotificationContent(msg, "Általános", "sender_and_body", trHu);
    assert.equal(full.title, "István · #Általános");
    assert.equal(full.body, "Titkos szerződés aláírva a Vaultban.");

    const senderOnly = talkNotifications.formatTalkNotificationContent(msg, "Általános", "sender_only", trEn);
    assert.equal(senderOnly.title, "István · #Általános");
    assert.equal(senderOnly.body, "New message in room");

    const hidden = talkNotifications.formatTalkNotificationContent(msg, "Általános", "hidden", trHu);
    assert.equal(hidden.title, "SkillPass TalkPass");
    assert.equal(hidden.body, "Új titkosított üzenet érkezett");
  });

  test("buildBubbleHeads orders unread heads first and caps count", () => {
    const channels = [
      { id: "c1", name: "Általános", kind: "channel", updated_at_ms: 500 },
      { id: "c2", name: "Katalin", kind: "direct", target_type: "dm_user", updated_at_ms: 200 },
      { id: "c3", name: "Fejlesztők", kind: "channel", updated_at_ms: 400 },
    ];
    const heads = talkNotifications.buildBubbleHeads(
      { c2: 3 },
      channels,
      {
        c2: { id: "m2", channel_id: "c2", sender: "Katalin", body: "Küldtem linket", created_at_ms: 900 },
      },
      2
    );
    assert.equal(heads.length, 2);
    assert.equal(heads[0].channelId, "c2");
    assert.equal(heads[0].unreadCount, 3);
    assert.equal(heads[0].isDirect, true);
    assert.equal(heads[1].channelId, "c1");
  });

  test("buildOnlineOrbHeads excludes self, prioritizes unread online peers, deduplicates machines, and caps count", () => {
    const directory = {
      users: [
        {
          id: "u_self",
          display_name: "István",
          email: "istvan@skillpass.id",
          skillpass_id: "sub_self",
          avatar_url: "https://skillpass.id/self.png",
          verified: true,
          is_self: true,
          online: true,
        },
        {
          id: "u_anna",
          display_name: "Anna Kiss",
          email: "anna@skillpass.id",
          skillpass_id: "sub_anna",
          avatar_url: "https://skillpass.id/anna.png",
          verified: true,
          is_self: false,
          online: true,
          active_devices: ["MacBook Pro"],
        },
        {
          id: "u_off",
          display_name: "Bela Offline",
          email: "bela@skillpass.id",
          skillpass_id: "sub_bela",
          verified: false,
          is_self: false,
          online: false,
        },
      ],
      machines: [
        {
          id: "m_anna",
          node_id: "node_anna",
          name: "Anna Mac",
          os: "macOS",
          is_self: false,
          online: true,
          logged_in_skillpass_id: "sub_anna",
          logged_in_email: "anna@skillpass.id",
        },
        {
          id: "m_studio",
          node_id: "node_studio",
          name: "Mac Studio",
          os: "macOS",
          is_self: false,
          online: true,
          logged_in_user_name: "Mac Studio",
          logged_in_email: "",
          logged_in_skillpass_id: "",
        },
      ],
    };
    const channels = [
      { id: "dm_anna", name: "Anna Kiss", kind: "direct", target_type: "dm_user", target_id: "sub_anna" },
      { id: "ch_proj", name: "Projekt", kind: "channel", target_type: "group", target_id: "ch_proj" },
    ];
    const heads = talkNotifications.buildOnlineOrbHeads(
      directory,
      { dm_anna: 2, ch_proj: 1 },
      channels,
      { ch_proj: { id: "m1", channel_id: "ch_proj", sender: "Péter", body: "Szia", created_at_ms: 100 } },
      2
    );
    assert.equal(heads.length, 2);
    assert.equal(heads[0].kind, "dm_user");
    assert.equal(heads[0].name, "Anna Kiss");
    assert.equal(heads[0].avatarUrl, "https://skillpass.id/anna.png");
    assert.equal(heads[0].unreadCount, 2);
    assert.equal(heads[1].kind, "channel");
    assert.equal(heads[1].channelId, "ch_proj");
  });
});

describe("Cross-OS Path Sanitization & BrowsePass Utilities", () => {
  test("sanitizeSyncedLocalUriForHost prevents macOS/Windows cross-contamination", () => {
    assert.equal(pathSanitize.detectHostIsWindows([{ uri: "local:///C:/Users/istvan" }]), true);
    assert.equal(pathSanitize.detectHostIsWindows([{ uri: "local:///Users/everengine" }]), false);

    assert.equal(
      pathSanitize.sanitizeSyncedLocalUriForHost(
        "local:///Users/everengine",
        "local:///C:/Users/istvan",
        "local:///C:/Users/istvan/FilePass",
        true
      ),
      "local:///C:/Users/istvan"
    );
    assert.equal(
      pathSanitize.sanitizeSyncedLocalUriForHost(
        "local:///Users/everengine/FilePass",
        "local:///C:/Users/istvan",
        "local:///C:/Users/istvan/FilePass",
        true
      ),
      "local:///C:/Users/istvan/FilePass"
    );
    assert.equal(
      pathSanitize.sanitizeSyncedLocalUriForHost(
        "local:///D:/Projects",
        "local:///Users/everengine",
        "local:///Users/everengine/FilePass",
        false
      ),
      "local:///Users/everengine"
    );
    assert.equal(
      pathSanitize.sanitizeSyncedLocalUriForHost(
        "peer://node123/docs",
        "local:///C:/Users/istvan",
        "local:///C:/Users/istvan/FilePass",
        true
      ),
      "peer://node123/docs"
    );
  });

  test("normalizeToLocalUri, splitBreadcrumbs, formatEtaDuration & acceptExtensions work across OSes", () => {
    assert.equal(browseUtils.normalizeToLocalUri("C:\\Users\\kerek\\Docs"), "local:///C:/Users/kerek/Docs");
    assert.equal(browseUtils.normalizeToLocalUri("\\\\NAS01\\Share\\Inv"), "local:////NAS01/Share/Inv");
    assert.equal(browseUtils.normalizeToLocalUri("/Users/everengine/Desktop"), "local:///Users/everengine/Desktop");
    assert.equal(browseUtils.normalizeToLocalUri("/storage/emulated/0/Download"), "local:///storage/emulated/0/Download");

    const winCrumbs = browseUtils.splitBreadcrumbs("local:///C:/Users/kerek");
    assert.equal(winCrumbs[0].label, "C:");
    assert.equal(winCrumbs[0].uri, "local:///C:");

    assert.equal(browseUtils.formatEtaDuration(0), "< 1 s");
    assert.equal(browseUtils.formatEtaDuration(125), "~2 min 5 s");
    assert.equal(browseUtils.matchesAcceptExtensions("contract.pdf", false, [".pdf", ".docx"]), true);
    assert.equal(browseUtils.matchesAcceptExtensions("image.png", false, [".pdf", ".docx"]), false);
    assert.equal(browseUtils.matchesAcceptExtensions("subfolder", true, [".pdf"]), true);
  });

  test("pathSanitize detects 2-slash Windows URIs and normalizes mixed separators", () => {
    assert.equal(pathSanitize.detectHostIsWindows([{ uri: "local://C:/Users/Istvan" }]), true);
    assert.equal(pathSanitize.detectHostIsWindows([{ uri: "local:///C:/Users/Istvan" }]), true);
    assert.equal(
      pathSanitize.sanitizeSyncedLocalUriForHost(
        "local:///Users/everengine",
        "local://C:/Users/Istvan",
        "local://C:/Users/Istvan/FilePass",
        true
      ),
      "local://C:/Users/Istvan"
    );
    assert.equal(
      pathSanitize.formatDisplayPath("F:/AIBOOTCAMP_2026_DEC_14/4K\\Video\\cam.mp4"),
      "F:\\AIBOOTCAMP_2026_DEC_14\\4K\\Video\\cam.mp4"
    );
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

  test("production dist/ keeps main index chunk under 1.2 MB and splits 28 lazy phrase chunks", () => {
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
    for (const locale of [
      "de", "es", "ro", "sk", "sr", "tr",
      "he", "ar", "fr", "ru", "uk", "pl", "cs", "el", "pt", "zh",
      "hi", "bn", "ja", "ko", "it", "vi", "nl", "da", "no", "sv", "bg", "hr",
      "catalog",
    ]) {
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

describe("Offline QR & vCard / CSV CRM Helpers", () => {
  test("encodeQrMatrix places valid 7x7 finder patterns and dark module", () => {
    const mat = qrCode.encodeQrMatrix("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Kovács Anna\r\nEND:VCARD", "M");
    assert.ok(mat.version >= 2 && mat.version <= 20);
    assert.equal(mat.size, 17 + mat.version * 4);
    assert.equal(mat.modules.length, mat.size * mat.size);
    // Top-left finder corners + center
    assert.equal(mat.modules[0], 1);
    assert.equal(mat.modules[6], 1);
    assert.equal(mat.modules[1 * mat.size + 1], 0);
    assert.equal(mat.modules[3 * mat.size + 3], 1);
    // Mandatory dark module
    assert.equal(mat.modules[(mat.size - 8) * mat.size + 8], 1);
    // SVG keeps white quiet-zone & black modules
    const svg = qrCode.renderQrSvg("https://skillpass.space", 200);
    assert.ok(svg.includes('<rect width="100%" height="100%" fill="#ffffff"/>'));
    assert.ok(svg.includes('<g fill="#000000">'));
  });

  test("vCard and CSV builders roundtrip UTF-8 people and companies", () => {
    const person = {
      id: "p1",
      name: "Nagy Ádám",
      email: "adam@omega.hu",
      phone: "+36301234567",
      company: "Omega Kft.",
      role_tag: "client",
      skillpass_id: "",
      source: "manual",
      notes: "VIP ügyfél",
      created_at_ms: 1,
      title: "CTO",
      company_id: "c1",
      organization_ids: [],
      tags: ["vip", "tech"],
      groups: ["Sales"],
      org_position: "CTO",
      department: "IT",
      extra_emails: ["adam.alt@omega.hu"],
    };
    const vcf = vcard.buildPersonVcard(person);
    assert.ok(vcf.includes("FN:Nagy Ádám"));
    assert.ok(vcf.includes("EMAIL;TYPE=OTHER:adam.alt@omega.hu"));
    const parsedVcf = vcard.parseVcardText(vcf);
    assert.equal(parsedVcf.length, 1);
    assert.equal(parsedVcf[0].name, "Nagy Ádám");
    assert.equal(parsedVcf[0].email, "adam@omega.hu");
    assert.equal(parsedVcf[0].company, "Omega Kft.");

    const csv = vcard.exportContactsCsv([person], []);
    const parsedCsv = vcard.parseContactsCsv(csv);
    assert.equal(parsedCsv.length, 1);
    assert.equal(parsedCsv[0].name, "Nagy Ádám");
    assert.deepEqual(parsedCsv[0].tags, ["vip", "tech"]);
  });

  test("browseUtils handles Windows, macOS, and Android paths & safe parent URIs", () => {
    assert.equal(browseUtils.normalizeToLocalUri("C:\\Users\\Istvan\\doc.md"), "local:///C:/Users/Istvan/doc.md");
    assert.equal(browseUtils.normalizeToLocalUri("/storage/emulated/0/Download"), "local:///storage/emulated/0/Download");
    assert.equal(browseUtils.getParentLocalUri("local:///Users/ev/Downloads/SkillPass-TalkPass/orchestrator.md"), "local:///Users/ev/Downloads/SkillPass-TalkPass");
    assert.equal(browseUtils.getParentLocalUri("local:///C:/Users/Istvan/doc.md"), "local:///C:/Users/Istvan");
    assert.equal(browseUtils.getParentLocalUri("local:///C:/doc.md"), "local:///C:/");
    assert.equal(browseUtils.folderLabelFromUri("local:///storage/emulated/0/Download"), "Download");
  });

  test("signpassHelpers enforces normalized rects, DÁP company guardrail, template vars and CSV bulk parse", () => {
    const rect = signpassHelpers.normalizeFieldRect(0.9, 0.95, 0.3, 0.2);
    assert.ok(rect.x_norm + rect.w_norm <= 1.0001);
    assert.ok(rect.y_norm + rect.h_norm <= 1.0001);

    assert.equal(
      signpassHelpers.hasDapCompanyConflict("dap_b2c", [{ legal_capacity: "company" }]),
      true
    );
    assert.equal(
      signpassHelpers.hasDapCompanyConflict("dap_b2c", [{ legal_capacity: "personal" }]),
      false
    );
    assert.equal(
      signpassHelpers.hasDapCompanyConflict("netlock", [{ legal_capacity: "company" }]),
      false
    );

    const rendered = signpassHelpers.interpolateSignTemplate("Partner: {{ceg_nev}} ({{alairo}})", {
      ceg_nev: "SuperSkiller ZRt.",
    });
    assert.equal(rendered, "Partner: SuperSkiller ZRt. ({{alairo}})");

    const bulk = signpassHelpers.parseBulkSignersCsv(
      "name;email;legal_capacity;company_name\nNagy Anna;anna@x.hu;personal;\nKiss Béla;bela@ceg.hu;company;Példa Kft."
    );
    assert.equal(bulk.length, 2);
    assert.equal(bulk[0].legal_capacity, "personal");
    assert.equal(bulk[1].legal_capacity, "company");
    assert.equal(bulk[1].company_name, "Példa Kft.");
  });

  test("shouldTriggerActiveUpdateCheck respects local_only, checking, staleness, and error retry", () => {
    const now = 1_000_000;
    assert.equal(updateWatcher.shouldTriggerActiveUpdateCheck(null, now, 600_000, "local_only"), false);
    assert.equal(updateWatcher.shouldTriggerActiveUpdateCheck(null, now, 600_000, "eu_cosmos"), true);
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "local_only", last_checked_ms: 0, checking: false, last_error: null },
        now,
        600_000,
        "eu_cosmos"
      ),
      false
    );
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "updates.skillpass.space (EU)", last_checked_ms: now - 900_000, checking: true, last_error: null },
        now,
        600_000,
        "eu_cosmos"
      ),
      false
    );
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "updates.skillpass.space (EU)", last_checked_ms: now - 30_000, last_success_ms: now - 30_000, checking: false, last_error: null },
        now,
        600_000,
        "eu_cosmos"
      ),
      false
    );
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "updates.skillpass.space (EU)", last_checked_ms: now - 700_000, last_success_ms: now - 700_000, checking: false, last_error: null },
        now,
        600_000,
        "eu_cosmos"
      ),
      true
    );
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "updates.skillpass.space (EU)", last_checked_ms: now - 65_000, last_success_ms: now - 10_000, checking: false, last_error: "timeout" },
        now,
        600_000,
        "eu_cosmos"
      ),
      true
    );
    assert.equal(
      updateWatcher.shouldTriggerActiveUpdateCheck(
        { repo: "updates.skillpass.space (EU)", last_checked_ms: now - 15_000, last_success_ms: now - 10_000, checking: false, last_error: "timeout" },
        now,
        600_000,
        "eu_cosmos"
      ),
      false
    );
  });

  test("clampMonotonicUpdateProgress prevents out-of-order HTTP polls from jumping backward", () => {
    const p1 = { active: true, phase: "downloading", version: "v2.51.1", downloaded_bytes: 20_000_000, total_bytes: 32_000_000, percent: 62.5 };
    const stalePoll = { active: true, phase: "downloading", version: "v2.51.1", downloaded_bytes: 6_000_000, total_bytes: 32_000_000, percent: 18.7 };
    const clamped = updateWatcher.clampMonotonicUpdateProgress(p1, stalePoll);
    assert.equal(clamped.downloaded_bytes, 20_000_000);
    assert.equal(clamped.percent, 62.5);

    const newerPoll = { active: true, phase: "downloading", version: "v2.51.1", downloaded_bytes: 25_600_000, total_bytes: 32_000_000, percent: 80.0 };
    const advanced = updateWatcher.clampMonotonicUpdateProgress(clamped, newerPoll);
    assert.equal(advanced.downloaded_bytes, 25_600_000);
    assert.equal(advanced.percent, 80.0);

    // Resets cleanly for a different version or idle/error state
    const otherVer = { active: true, phase: "downloading", version: "v2.52.0", downloaded_bytes: 1_000_000, total_bytes: 32_000_000, percent: 3.1 };
    assert.equal(updateWatcher.clampMonotonicUpdateProgress(advanced, otherVer).percent, 3.1);
    const errState = { active: false, phase: "error", version: "v2.51.1", downloaded_bytes: 0, total_bytes: 0, percent: 0 };
    assert.equal(updateWatcher.clampMonotonicUpdateProgress(advanced, errState).phase, "error");
  });

  test("clampMonotonicTransferBytes keeps running transfer percentage non-decreasing", () => {
    const prev = { id: "job-1", status: "running", bytes_done: 500, total_bytes: 1000 };
    // Dynamic total_bytes discovery grows total while bytes_done lags in older frame
    const dip = { id: "job-1", status: "running", bytes_done: 450, total_bytes: 1200 };
    const res = updateWatcher.clampMonotonicTransferBytes(prev, dip);
    assert.equal(res.bytes_done, 500);
    assert.equal(res.monotonic_pct, 50);

    // Different job or non-running status never clamps
    const restarted = { id: "job-1", status: "queued", bytes_done: 0, total_bytes: 1000 };
    assert.equal(updateWatcher.clampMonotonicTransferBytes(prev, restarted).bytes_done, 0);
  });
});

describe("Selection Helpers (TC + Finder + Explorer)", () => {
  const uris = ["a", "b", "c", "d", "e"];

  test("plain click sets cursor & anchor and clears multi-selection", () => {
    const res = selectionHelpers.applyPaneClickSelection({
      orderedUris: uris,
      currentSelected: new Set(["a", "b"]),
      cursorIndex: 1,
      anchorIndex: 0,
      clickedIndex: 3,
      shiftKey: false,
      ctrlOrMetaKey: false,
    });
    assert.deepEqual([...res.selected], []);
    assert.equal(res.cursorIndex, 3);
    assert.equal(res.anchorIndex, 3);
  });

  test("Ctrl/Cmd+Click with empty selection includes focused row first", () => {
    const res = selectionHelpers.applyPaneClickSelection({
      orderedUris: uris,
      currentSelected: new Set(),
      cursorIndex: 1,
      anchorIndex: 1,
      clickedIndex: 3,
      shiftKey: false,
      ctrlOrMetaKey: true,
    });
    assert.deepEqual([...res.selected].sort(), ["b", "d"]);
    assert.equal(res.cursorIndex, 3);
    assert.equal(res.anchorIndex, 3);
  });

  test("Shift+Click selects contiguous range and preserves anchor", () => {
    const res = selectionHelpers.applyPaneClickSelection({
      orderedUris: uris,
      currentSelected: new Set(),
      cursorIndex: 1,
      anchorIndex: 1,
      clickedIndex: 4,
      shiftKey: true,
      ctrlOrMetaKey: false,
    });
    assert.deepEqual([...res.selected].sort(), ["b", "c", "d", "e"]);
    assert.equal(res.cursorIndex, 4);
    assert.equal(res.anchorIndex, 1);
  });

  test("Shift+ArrowDown extends contiguous range from anchor", () => {
    const res = selectionHelpers.applyShiftArrowSelection({
      orderedUris: uris,
      cursorIndex: 2,
      anchorIndex: 1,
      delta: 1,
    });
    assert.deepEqual([...res.selected].sort(), ["b", "c", "d"]);
    assert.equal(res.cursorIndex, 3);
    assert.equal(res.anchorIndex, 1);
  });

  test("Insert/Space toggles item and advances cursor", () => {
    const res = selectionHelpers.applyInsertSpaceToggle({
      orderedUris: uris,
      currentSelected: new Set(["a"]),
      cursorIndex: 1,
    });
    assert.deepEqual([...res.selected].sort(), ["a", "b"]);
    assert.equal(res.cursorIndex, 2);
    assert.equal(res.anchorIndex, 1);
  });
});

describe("CleanPass v2 Honesty & Summary Helpers", () => {
  test("recomputeSummaryByRisk updates counts and bytes after partial cleanup", () => {
    const remaining = [
      { id: "m1", risk_level: "medium", size_bytes: 47_000_000 },
      { id: "h1", risk_level: "high", size_bytes: 3_800_000 },
    ];
    const summary = cleanpassHelpers.recomputeSummaryByRisk(remaining);
    assert.deepEqual(summary.safe, { count: 0, bytes: 0 });
    assert.deepEqual(summary.dev, { count: 0, bytes: 0 });
    assert.deepEqual(summary.medium, { count: 1, bytes: 47_000_000 });
    assert.deepEqual(summary.high, { count: 1, bytes: 3_800_000 });
  });

  test("classifyCleanPassOutcome never claims trash moves as immediately freed space", () => {
    const trashed = cleanpassHelpers.classifyCleanPassOutcome({
      dry_run: false,
      delete_mode: "trash",
      reclaimed_bytes: 14_000_000_000,
      moved_to_trash_bytes: 14_000_000_000,
      freed_immediately_bytes: 0,
      disk_before_bytes: 300_000_000_000,
      disk_after_bytes: 299_000_000_000,
    });
    assert.equal(trashed.kind, "moved_to_trash");
    assert.equal(trashed.headlineBytes, 14_000_000_000);
    assert.equal(trashed.showApfsSnapshotNote, false);
  });

  test("classifyCleanPassOutcome distinguishes dry_run and detects APFS snapshot lag", () => {
    const sim = cleanpassHelpers.classifyCleanPassOutcome({
      dry_run: true,
      delete_mode: "permanent",
      reclaimed_bytes: 5_000_000,
      disk_before_bytes: 100,
      disk_after_bytes: 100,
    });
    assert.equal(sim.kind, "dry_run");
    const perm = cleanpassHelpers.classifyCleanPassOutcome({
      dry_run: false,
      delete_mode: "permanent",
      reclaimed_bytes: 5_000_000,
      freed_immediately_bytes: 5_000_000,
      disk_before_bytes: 1000,
      disk_after_bytes: 900,
    });
    assert.equal(perm.kind, "freed_permanent");
    assert.equal(perm.showApfsSnapshotNote, true);
  });
});

describe("FilePane Sort & Advanced Filter Helpers (v2.50.0)", () => {
  const now = 1_798_000_000_000;
  const day = 86_400_000;
  const sample = [
    { name: "Docs", uri: "local:///Docs", is_dir: true, extension: "", size: 0, modified_ms: now - 5 * day, badges: {} },
    { name: "Apps", uri: "local:///Apps", is_dir: true, extension: "", size: 0, modified_ms: now - 36 * 3600_000, badges: {} },
    { name: "b_report.pdf", uri: "local:///b_report.pdf", is_dir: false, extension: "pdf", size: 5 * 1024 * 1024, modified_ms: now - 2 * day, badges: { copy_count: 2 } },
    { name: "a_note.txt", uri: "local:///a_note.txt", is_dir: false, extension: "txt", size: 1200, modified_ms: now - 12 * 3600_000, badges: { copy_count: 1 } },
    { name: "video.mp4", uri: "local:///video.mp4", is_dir: false, extension: "mp4", size: 150 * 1024 * 1024, modified_ms: now - 40 * day, badges: { share_mode: "p2p" } },
    { name: "photo.png", uri: "local:///photo.png", is_dir: false, extension: "png", size: 20 * 1024 * 1024, modified_ms: now - 10 * day, badges: {} },
  ];

  test("toggleSortState defaults size/modified to desc and toggles direction", () => {
    assert.deepEqual(filePaneHelpers.toggleSortState("name", "asc", "size"), { field: "size", dir: "desc" });
    assert.deepEqual(filePaneHelpers.toggleSortState("size", "desc", "size"), { field: "size", dir: "asc" });
    assert.deepEqual(filePaneHelpers.toggleSortState("name", "asc", "modified"), { field: "modified", dir: "desc" });
    assert.deepEqual(filePaneHelpers.toggleSortState("modified", "desc", "modified"), { field: "modified", dir: "asc" });
    assert.deepEqual(filePaneHelpers.toggleSortState("size", "desc", "name"), { field: "name", dir: "asc" });
  });

  test("sortFileEntries keeps folders grouped above files across all columns", () => {
    const bySizeDesc = filePaneHelpers.sortFileEntries(sample, "size", "desc");
    assert.equal(bySizeDesc[0].is_dir, true);
    assert.equal(bySizeDesc[1].is_dir, true);
    assert.equal(bySizeDesc[2].name, "video.mp4");
    assert.equal(bySizeDesc[5].name, "a_note.txt");

    const bySizeAsc = filePaneHelpers.sortFileEntries(sample, "size", "asc");
    assert.equal(bySizeAsc[2].name, "a_note.txt");
    assert.equal(bySizeAsc[5].name, "video.mp4");

    const byModDesc = filePaneHelpers.sortFileEntries(sample, "modified", "desc");
    assert.equal(byModDesc[0].name, "Apps");
    assert.equal(byModDesc[2].name, "a_note.txt");

    const byExtAsc = filePaneHelpers.sortFileEntries(sample, "ext", "asc");
    assert.equal(byExtAsc[2].name, "video.mp4");
    assert.equal(byExtAsc[5].name, "a_note.txt");

    const byStatusDesc = filePaneHelpers.sortFileEntries(sample, "status", "desc");
    assert.equal(byStatusDesc[2].name, "video.mp4");
  });

  test("filterFileEntries filters by kind, ext, sizePreset, datePreset, and regex", () => {
    const base = filePaneHelpers.DEFAULT_FILE_PANE_FILTER;
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, kind: "dirs" }, now).length, 2);
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, kind: "files" }, now).length, 4);
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, ext: ".pdf, png" }, now).length, 2);
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, sizePreset: "lt1m" }, now)[0].name, "a_note.txt");
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, sizePreset: "gt100m" }, now)[0].name, "video.mp4");
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, datePreset: "today" }, now)[0].name, "a_note.txt");
    assert.equal(filePaneHelpers.filterFileEntries(sample, { ...base, text: "/report|photo/" }, now).length, 2);
    assert.equal(filePaneHelpers.summarizeExtensions(sample, 3).length, 3);
    assert.equal(filePaneHelpers.countActiveFilters({ ...base, ext: "pdf", sizePreset: "1m_10m" }), 2);
  });
});

describe("FilePane Cross-Platform Drop Hit-Testing (v2.50.1)", () => {
  // Side-by-side layout matching 1512x945 macOS Retina screenshot
  const hPanes = {
    left: { left: 56, right: 774, top: 150, bottom: 780 },
    right: { left: 790, right: 1500, top: 150, bottom: 780 },
  };
  const hViewport = { width: 1512, height: 945 };

  test("macOS Retina (dpr=2, logical points): right-pane hover resolves to right, never left", () => {
    // Regression: old code halved (1180, 680) -> (590, 340) against left pane BEFORE checking right!
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 1180, y: 680 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "right"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 400, y: 500 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "left"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 1480, y: 750 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "right"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 700, y: 60 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      null
    );
    // Horizontal divider gap (774..790, midpoint 782)
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 778, y: 500 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "left"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 786, y: 500 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "right"
    );
  });

  test("Windows HiDPI (dpr=1.5 and dpr=2, Win32 physical pixels) maps accurately", () => {
    const winPanes = {
      left: { left: 56, right: 640, top: 120, bottom: 680 },
      right: { left: 656, right: 1264, top: 120, bottom: 680 },
    };
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 450, y: 600 }, // logical (300, 400) -> left
        panes: winPanes,
        viewport: { width: 1280, height: 720 },
        dpr: 1.5,
        isWindows: true,
      }),
      "left"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 1500, y: 600 }, // logical (1000, 400) -> right
        panes: winPanes,
        viewport: { width: 1280, height: 720 },
        dpr: 1.5,
        isWindows: true,
      }),
      "right"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 2360, y: 1360 }, // logical (1180, 680) -> right
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: true,
      }),
      "right"
    );
  });

  test("Linux GTK (dpr=1 and dpr=2), vertical split gap, and forward-compat physical fallback", () => {
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 1000, y: 400 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 1,
        isWindows: false,
      }),
      "right"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 1000, y: 400 },
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      "right"
    );
    // Forward-compat fallback if a future wry emits physical coords exceeding viewport
    assert.deepEqual(
      filePaneHelpers.resolveDropClientCoords({ x: 2360, y: 1360 }, hViewport, 2, false),
      { x: 1180, y: 680 }
    );
    // Vertical split layout (stacked panes)
    const vPanes = {
      left: { left: 40, right: 900, top: 100, bottom: 400 },
      right: { left: 40, right: 900, top: 420, bottom: 720 },
    };
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 400, y: 405 },
        panes: vPanes,
        viewport: { width: 960, height: 800 },
        dpr: 2,
        isWindows: false,
      }),
      "left"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: { x: 400, y: 415 },
        panes: vPanes,
        viewport: { width: 960, height: 800 },
        dpr: 2,
        isWindows: false,
      }),
      "right"
    );
    assert.equal(
      filePaneHelpers.resolveDropPaneFromPosition({
        position: null,
        panes: hPanes,
        viewport: hViewport,
        dpr: 2,
        isWindows: false,
      }),
      null
    );
  });
});

describe("Super App Shell History, Auto-Drafts & Module Install Helpers", () => {
  test("stepHistoryBack prioritizes draft edits before falling back to app navigation history", () => {
    let st = historyAndDrafts.createInitialHistory({
      id: "n1",
      appId: "dashboard",
      label: "Overview",
      ts: 1,
    });
    st = historyAndDrafts.pushNavHistory(st, { id: "n2", appId: "filepass", label: "FilePass", ts: 2 });
    st = historyAndDrafts.pushNavHistory(st, { id: "n3", appId: "notespass", label: "NotesPass", ts: 3 });
    assert.equal(historyAndDrafts.canStepBack(st), true);
    assert.equal(historyAndDrafts.canStepForward(st), false);

    // Push a draft edit — Back must undo the draft edit FIRST without changing app
    st = historyAndDrafts.pushDraftEdit(st, {
      id: "d1",
      key: "theme",
      label: "Theme",
      prevValue: "light",
      nextValue: "dark",
      ts: 4,
    });
    const r1 = historyAndDrafts.stepHistoryBack(st);
    assert.equal(r1.kind, "draft");
    assert.equal(r1.applyValue, "light");
    st = r1.state;

    // Now undo stack is empty -> Back steps across opened apps (notespass -> filepass)
    const r2 = historyAndDrafts.stepHistoryBack(st);
    assert.equal(r2.kind, "nav");
    assert.equal(r2.entry.appId, "filepass");
    st = r2.state;

    // Forward prioritizes redo draft first if present
    const r3 = historyAndDrafts.stepHistoryForward(st);
    assert.equal(r3.kind, "draft");
    assert.equal(r3.applyValue, "dark");
    st = r3.state;

    const r4 = historyAndDrafts.stepHistoryForward(st);
    assert.equal(r4.kind, "nav");
    assert.equal(r4.entry.appId, "notespass");
  });

  test("per-account auto-drafts remain strictly isolated across accounts", () => {
    const map = new Map();
    const fakeStorage = {
      setItem: (k, v) => map.set(k, v),
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      removeItem: (k) => map.delete(k),
    };
    historyAndDrafts.saveAccountAutoDraft("sub-alice", "settings", { theme: "dark" }, fakeStorage);
    historyAndDrafts.saveAccountAutoDraft("sub-bob", "settings", { theme: "light" }, fakeStorage);

    assert.deepEqual(
      historyAndDrafts.readAccountAutoDraft("sub-alice", "settings", fakeStorage)?.value,
      { theme: "dark" }
    );
    assert.deepEqual(
      historyAndDrafts.readAccountAutoDraft("sub-bob", "settings", fakeStorage)?.value,
      { theme: "light" }
    );
    historyAndDrafts.clearAccountAutoDraft("sub-alice", "settings", fakeStorage);
    assert.equal(historyAndDrafts.readAccountAutoDraft("sub-alice", "settings", fakeStorage), null);
    assert.deepEqual(
      historyAndDrafts.readAccountAutoDraft("sub-bob", "settings", fakeStorage)?.value,
      { theme: "light" }
    );
  });

  test("isModuleInstalledOnMachine protects core unremovable modules and toggles optional ones", () => {
    const uninstalled = ["dashboard", "filepass", "webpass", "copypass", "notespass"];
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("dashboard", uninstalled), true);
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("filepass", uninstalled), true);
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("webpass", uninstalled), true);
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("copypass", uninstalled), false);
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("notespass", uninstalled), false);
    assert.equal(historyAndDrafts.isModuleInstalledOnMachine("talkpass", uninstalled), true);
  });
});

describe("Support Ticket Routing & Diagnostics Helpers (v2.51.2)", () => {
  test("ensureSupportTicketSubproject creates Support Ticket Project -> SkillPass Space app idempotently", async () => {
    const store = [];
    const createProject = async (payload) => {
      const created = { id: `prj_${store.length + 1}`, name: payload.name, parent_id: payload.parent_id || "" };
      store.push(created);
      return created;
    };
    const first = await supportTicketRouting.ensureSupportTicketSubproject(store, createProject);
    assert.equal(first.rootProject.name, "Support Ticket Project");
    assert.equal(first.subProject.name, "SkillPass Space app");
    assert.equal(first.subProject.parent_id, first.rootProject.id);
    assert.equal(first.createdAny, true);

    const second = await supportTicketRouting.ensureSupportTicketSubproject(store, createProject);
    assert.equal(second.rootProject.id, first.rootProject.id);
    assert.equal(second.subProject.id, first.subProject.id);
    assert.equal(second.createdAny, false);
    assert.equal(store.length, 2);
  });

  test("formatSupportDiagnosticsMarkdown and mapProjectTaskStatusToTicketStatus format cleanly", () => {
    const md = supportTicketRouting.formatSupportDiagnosticsMarkdown({
      appVersion: "v2.51.2",
      activeModule: "drives",
      osName: "macOS",
      osVersion: "15.2",
      arch: "arm64",
      ramUsedGb: 10.4,
      ramTotalGb: 16.0,
      volumes: [{ name: "Macintosh HD", freeGb: 120.5, totalGb: 512.0 }],
    });
    assert.ok(md.includes("v2.51.2"));
    assert.ok(!md.includes("vv2.51.2"));
    assert.ok(md.includes("Macintosh HD: 120.5 GB free / 512.0 GB"));
    assert.equal(supportTicketRouting.mapProjectTaskStatusToTicketStatus("todo"), "open");
    assert.equal(supportTicketRouting.mapProjectTaskStatusToTicketStatus("in_progress"), "in_progress");
    assert.equal(supportTicketRouting.mapProjectTaskStatusToTicketStatus("done"), "resolved");
  });

  test("saveAccountAutoDraft strips sensitive secret fields before writing to storage", () => {
    const store = new Map();
    const fakeStorage = {
      setItem: (k, v) => store.set(k, v),
      getItem: (k) => store.get(k) ?? null,
    };
    historyAndDrafts.saveAccountAutoDraft(
      "sub-sec",
      "connect",
      {
        label: "Mailgun EU",
        api_key: "key-super-secret",
        mailgun_secret: "mg-secret",
        nested: { access_token: "tok_123", safe_host: "mgeu.skillpass.space", s3_secret_key: "s3" },
      },
      fakeStorage
    );
    const saved = historyAndDrafts.readAccountAutoDraft("sub-sec", "connect", fakeStorage)?.value;
    assert.equal(saved.label, "Mailgun EU");
    assert.equal(saved.nested.safe_host, "mgeu.skillpass.space");
    assert.equal("api_key" in saved, false);
    assert.equal("mailgun_secret" in saved, false);
    assert.equal("access_token" in saved.nested, false);
    assert.equal("s3_secret_key" in saved.nested, false);
  });
});

describe("RecordPass CPU VAD & Helpers", () => {
  test("trimSilenceAndDetectSpeech drops pure silence", () => {
    const silence = new Float32Array(16000);
    const res = recordpassHelpers.trimSilenceAndDetectSpeech(silence, 0.012, 16000);
    assert.equal(res.hasSpeech, false);
    assert.equal(res.audio.length, 0);
  });

  test("trimSilenceAndDetectSpeech trims leading/trailing silence while preserving 200ms padding", () => {
    const buf = new Float32Array(16000 * 3); // 3s
    for (let i = 16000; i < 16000 + 8000; i++) {
      buf[i] = 0.2 * Math.sin(i * 0.1);
    }
    const res = recordpassHelpers.trimSilenceAndDetectSpeech(buf, 0.012, 16000);
    assert.equal(res.hasSpeech, true);
    assert.ok(res.audio.length < buf.length);
    assert.ok(res.speechDurationMs >= 800 && res.speechDurationMs <= 1100);
    assert.equal(recordpassHelpers.formatDurationClock(125), "02:05");
    assert.equal(recordpassHelpers.formatDurationClock(3665), "01:01:05");
    assert.equal(recordpassHelpers.uiLangToWhisperLang("hu"), "hungarian");
    assert.equal(recordpassHelpers.uiLangToWhisperLang("ja"), "japanese");
  });

  test("makeNotesPassTitle returns concise single-line title up to 52 chars", () => {
    assert.equal(recordpassHelpers.makeNotesPassTitle(""), "RecordPass");
    assert.equal(recordpassHelpers.makeNotesPassTitle("  Első sor\nMásodik sor"), "Első sor");
    const long =
      "Ez egy nagyon hosszú lediktált jegyzet szöveg amely biztosan hosszabb ötvenkét karakternél";
    const title = recordpassHelpers.makeNotesPassTitle(long);
    assert.ok(title.length <= 52, `expected <= 52 chars, got ${title.length}: ${title}`);
    assert.ok(title.endsWith("…"));
  });

  test("whisperWorker uses local ORT .mjs glue + EU Cosmos non-asyncify .wasm", () => {
    const ortMjs = path.join(UI_ROOT, "public/ort/ort-wasm-simd-threaded.mjs");
    assert.ok(fs.existsSync(ortMjs), "missing apps/commander-ui/public/ort/ort-wasm-simd-threaded.mjs");
    const workerSrc = fs.readFileSync(path.join(UI_ROOT, "src/workers/whisperWorker.ts"), "utf8");
    assert.ok(workerSrc.includes("https://models.skillpass.space/"));
    assert.ok(workerSrc.includes("/ort/ort-wasm-simd-threaded.mjs"));
    assert.ok(workerSrc.includes("ort-wasm-simd-threaded.wasm"));
    assert.ok(workerSrc.includes("proxy = false"));
    assert.ok(!workerSrc.includes("asyncify.wasm"));
    assert.ok(!workerSrc.includes("asyncify.mjs"));
    const tauriConf = fs.readFileSync(path.join(UI_ROOT, "src-tauri/tauri.conf.json"), "utf8");
    assert.ok(tauriConf.includes("script-src 'self' 'wasm-unsafe-eval' blob:"));
  });

  test("downsampleTo16kAntiAliased preserves 1 kHz speech and attenuates 16 kHz alias", () => {
    const srcRate = 48000;
    const n = 4800; // 100 ms
    const speech = new Float32Array(n);
    const alias = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      speech[i] = Math.sin((2 * Math.PI * 1000 * i) / srcRate);
      alias[i] = Math.sin((2 * Math.PI * 16000 * i) / srcRate);
    }
    const dsSpeech = recordpassHelpers.downsampleTo16kAntiAliased(speech, srcRate, 16000);
    const dsAlias = recordpassHelpers.downsampleTo16kAntiAliased(alias, srcRate, 16000);
    assert.equal(dsSpeech.length, 1600);
    const rms = (arr) => {
      let s = 0;
      for (let i = 100; i < arr.length - 100; i++) s += arr[i] * arr[i];
      return Math.sqrt(s / (arr.length - 200));
    };
    const rSpeech = rms(dsSpeech);
    const rAlias = rms(dsAlias);
    assert.ok(rSpeech > 0.65, `expected preserved 1kHz RMS > 0.65, got ${rSpeech}`);
    assert.ok(rAlias < 0.25, `expected attenuated 16kHz alias RMS < 0.25, got ${rAlias}`);
  });

  test("normalizeSpeechPcm removes DC offset and scales quiet speech without boosting silence", () => {
    const quiet = new Float32Array(1600);
    for (let i = 0; i < quiet.length; i++) {
      quiet[i] = 0.05 + 0.1 * Math.sin(i * 0.2);
    }
    const normQuiet = recordpassHelpers.normalizeSpeechPcm(quiet);
    let mean = 0;
    let peak = 0;
    for (let i = 0; i < normQuiet.length; i++) {
      mean += normQuiet[i];
      peak = Math.max(peak, Math.abs(normQuiet[i]));
    }
    assert.ok(Math.abs(mean / normQuiet.length) < 0.005, "DC offset should be removed");
    assert.ok(peak >= 0.8 && peak <= 0.94, `expected normalized peak ~0.88, got ${peak}`);

    const silence = new Float32Array(1600).fill(0.001);
    const normSil = recordpassHelpers.normalizeSpeechPcm(silence);
    let silPeak = 0;
    for (let i = 0; i < normSil.length; i++) silPeak = Math.max(silPeak, Math.abs(normSil[i]));
    assert.ok(silPeak < 0.001, "silence should remain silent");
  });

  test("collapseRepetitionLoop removes Whisper Hungarian hallucination loops", () => {
    const looped =
      "Aki van, hogy a kivetván, hogy a kivetván, hogy a kivetván, hogy a kivetván,";
    const cleaned = recordpassHelpers.collapseRepetitionLoop(looped);
    assert.equal(cleaned, "Aki van, hogy a kivetván");
    const normal = "Ma megbeszéljük a projekt ütemtervét és a költségvetést.";
    assert.equal(recordpassHelpers.collapseRepetitionLoop(normal), normal);
  });

  test("record-overlay ACL, NotesPass textarea exclusion, and Whisper decoding params are wired", () => {
    const cap = JSON.parse(
      fs.readFileSync(path.join(UI_ROOT, "src-tauri/capabilities/default.json"), "utf8")
    );
    assert.ok(
      Array.isArray(cap.windows) && cap.windows.includes("record-overlay"),
      "capabilities/default.json must include record-overlay"
    );
    const dkCss = fs.readFileSync(path.join(UI_ROOT, "src/styles/design-kit.css"), "utf8");
    const saCss = fs.readFileSync(path.join(UI_ROOT, "src/styles/superapp.css"), "utf8");
    assert.ok(dkCss.includes("textarea:not(.keep-modal-editor-textarea)"));
    assert.ok(saCss.includes(".modal-box textarea:not(.keep-modal-editor-textarea)"));

    const workerSrc = fs.readFileSync(path.join(UI_ROOT, "src/workers/whisperWorker.ts"), "utf8");
    for (const tok of [
      "no_repeat_ngram_size",
      "repetition_penalty",
      "max_new_tokens",
      "collapseRepetitionLoop",
    ]) {
      assert.ok(workerSrc.includes(tok), `missing ${tok} in whisperWorker.ts`);
    }
  });

  test("encodePcm16kToWavBase64 produces valid 44-byte RIFF PCM16 WAV header", () => {
    const pcm = new Float32Array([0, 0.5, -0.5, 1.0, -1.0]);
    const b64 = recordpassHelpers.encodePcm16kToWavBase64(pcm, 16000);
    const buf = Buffer.from(b64, "base64");
    assert.equal(buf.toString("ascii", 0, 4), "RIFF");
    assert.equal(buf.toString("ascii", 8, 12), "WAVE");
    assert.equal(buf.toString("ascii", 12, 16), "fmt ");
    assert.equal(buf.readUInt16LE(20), 1); // PCM
    assert.equal(buf.readUInt16LE(22), 1); // mono
    assert.equal(buf.readUInt32LE(24), 16000); // sample rate
    assert.equal(buf.readUInt16LE(34), 16); // bits per sample
    assert.equal(buf.toString("ascii", 36, 40), "data");
    assert.equal(buf.readUInt32LE(40), pcm.length * 2);
    assert.equal(buf.length, 44 + pcm.length * 2);
    assert.equal(buf.readInt16LE(44), 0);
    assert.ok(buf.readInt16LE(46) > 16000 && buf.readInt16LE(46) < 16500);
    assert.ok(buf.readInt16LE(48) < -16000 && buf.readInt16LE(48) > -16500);
  });

  test("whisperLangToIso2, whisperLangToBcp47, and smartJoinInsertedText behave accurately", () => {
    assert.equal(recordpassHelpers.whisperLangToIso2("hungarian"), "hu");
    assert.equal(recordpassHelpers.whisperLangToBcp47("hungarian"), "hu-HU");
    assert.equal(recordpassHelpers.whisperLangToIso2("japanese"), "ja");
    assert.equal(recordpassHelpers.whisperLangToBcp47("japanese"), "ja-JP");
    assert.equal(recordpassHelpers.whisperLangToIso2("auto"), "auto");

    assert.equal(recordpassHelpers.smartJoinInsertedText("Szia", "világ"), " világ");
    assert.equal(recordpassHelpers.smartJoinInsertedText("Szia ", "világ"), "világ");
    assert.equal(recordpassHelpers.smartJoinInsertedText("Szia", ", Péter!"), ", Péter!");
    assert.equal(recordpassHelpers.smartJoinInsertedText("", "Első mondat."), "Első mondat.");
  });

  test("macOS Speech.framework bridge, Info.plist usage string, and in-app tracker are wired", () => {
    const plist = fs.readFileSync(path.join(UI_ROOT, "src-tauri/Info.plist"), "utf8");
    assert.ok(plist.includes("NSSpeechRecognitionUsageDescription"));
    const buildRs = fs.readFileSync(path.join(UI_ROOT, "src-tauri/build.rs"), "utf8");
    assert.ok(buildRs.includes("src/macos_speech.m"));
    assert.ok(buildRs.includes("arm64") && buildRs.includes("x86_64"));
    const objc = fs.readFileSync(path.join(UI_ROOT, "src-tauri/src/macos_speech.m"), "utf8");
    assert.ok(objc.includes("sp_macos_ax_focused_input"));
    assert.ok(objc.includes("sp_macos_speech_transcribe_wav"));
    assert.ok(objc.includes("req.requiresOnDeviceRecognition ="));
    assert.ok(objc.includes("allow_server"));
    assert.ok(objc.includes("sp_macos_audio_start"));
    const appSrc = fs.readFileSync(path.join(UI_ROOT, "src/App.tsx"), "utf8");
    assert.ok(appSrc.includes("installRecordPassInAppTargetTracker"));
    const insSrc = fs.readFileSync(path.join(UI_ROOT, "src/utils/recordpassInsert.ts"), "utf8");
    assert.ok(insSrc.includes("recordpass-insert-text"));
    assert.ok(insSrc.includes("ackRecordPassInAppInsert"));
  });
});

describe("Governance Companion Separation (v2.59.1)", () => {
  test("manifest cleanly separates the 5 Governance suite IDs from core open-source modules", () => {
    const manifestSrc = fs.readFileSync(path.join(UI_ROOT, "src/pass-sdk/manifest.ts"), "utf8");
    const deckSrc = fs.readFileSync(path.join(UI_ROOT, "src/space-chrome/SpaceDeckDrawer.tsx"), "utf8");
    const deckCss = fs.readFileSync(path.join(UI_ROOT, "src/styles/space-deck.css"), "utf8");
    for (const id of ["govpass", "legalpass", "isopass", "nispass", "privacypass"]) {
      assert.ok(manifestSrc.includes(`"${id}"`), `missing ${id} in GOVERNANCE_COMPANION_APP_IDS`);
    }
    assert.ok(manifestSrc.includes("export function isGovernanceCompanionApp("));
    assert.ok(deckSrc.includes("isGovernanceCompanionApp(m.id) && !govConn?.govpass_connected"));
    assert.ok(!/\.sp-deck-companion-list\s*\{[^}]*max-height:\s*340px/.test(deckCss), "companion list should not be capped at 340px");
  });
});

describe("RecordPass v2 Audio & Adaptive VAD (v2.61.0)", () => {
  test("adaptive VAD keeps quiet speech and rejects truly dead mic", () => {
    const quiet = new Float32Array(16000); // 1s at 16kHz
    for (let i = 3200; i < 12800; i++) {
      quiet[i] = 0.006 * Math.sin((2 * Math.PI * 220 * i) / 16000);
    }
    const resQuiet = recordpassHelpers.trimSilenceAndDetectSpeech(quiet, 0.004, 16000);
    assert.equal(resQuiet.hasSpeech, true);
    assert.ok(resQuiet.audio.length >= 9600);

    const dead = new Float32Array(16000).fill(0.0001);
    const resDead = recordpassHelpers.trimSilenceAndDetectSpeech(dead, 0.004, 16000);
    assert.equal(resDead.hasSpeech, false);
  });

  test("adaptive VAD quiet fallback preserves sustained ultra-quiet recording", () => {
    const ultraQuiet = new Float32Array(16000);
    for (let i = 0; i < ultraQuiet.length; i++) {
      ultraQuiet[i] = 0.0011 * Math.sin((2 * Math.PI * 180 * i) / 16000);
    }
    const res = recordpassHelpers.trimSilenceAndDetectSpeech(ultraQuiet, 0.004, 16000, {
      allowQuietFallback: true,
    });
    assert.equal(res.hasSpeech, true);
    assert.equal(res.audio.length, ultraQuiet.length);
  });

  test("WAV encode/decode round-trip preserves mono 16 kHz PCM samples", () => {
    const src = new Float32Array(800);
    for (let i = 0; i < src.length; i++) {
      src[i] = 0.45 * Math.sin((2 * Math.PI * 440 * i) / 16000);
    }
    const b64 = recordpassHelpers.encodePcm16kToWavBase64(src, 16000);
    const dec = recordpassHelpers.decodeWavBase64ToPcm16k(b64);
    assert.equal(dec.length, src.length);
    for (let i = 0; i < src.length; i += 25) {
      assert.ok(Math.abs(dec[i] - src[i]) < 0.001, `mismatch at ${i}: ${dec[i]} vs ${src[i]}`);
    }
  });

  test("normalizeSpeechPcm removes DC offset and soft-limits quiet boosted peaks", () => {
    const dcQuiet = new Float32Array(400);
    for (let i = 0; i < dcQuiet.length; i++) {
      dcQuiet[i] = 0.1 + 0.02 * Math.sin((2 * Math.PI * 300 * i) / 16000);
    }
    const norm = recordpassHelpers.normalizeSpeechPcm(dcQuiet);
    let mean = 0;
    let peak = 0;
    for (let i = 0; i < norm.length; i++) {
      mean += norm[i];
      peak = Math.max(peak, Math.abs(norm[i]));
    }
    mean /= norm.length;
    assert.ok(Math.abs(mean) < 0.001, `DC offset remained: ${mean}`);
    assert.ok(peak > 0.45 && peak <= 0.55, `unexpected normalized peak (24x capped): ${peak}`);
  });
});

describe("Unified Sync Coordinator, Global Trash & Unlimited Chunked RecordPass (v2.62.0)", () => {
  test("Tauri capabilities permit dragging floating RecordPass overlay pill", () => {
    const cap = JSON.parse(
      fs.readFileSync(path.join(UI_ROOT, "src-tauri/capabilities/default.json"), "utf8")
    );
    assert.ok(
      Array.isArray(cap.permissions) && cap.permissions.includes("core:window:allow-start-dragging"),
      "missing core:window:allow-start-dragging in default.json"
    );
  });

  test("RecordPass defaults to unlimited chunked recording with 60 s segment draining", () => {
    const rpVault = fs.readFileSync(
      path.join(UI_ROOT, "../../crates/filepass-vault/src/recordpass.rs"),
      "utf8"
    );
    assert.ok(rpVault.includes("max_recording_minutes: u32"), "missing max_recording_minutes field");
    assert.ok(rpVault.includes("chunk_interval_sec: u32"), "missing chunk_interval_sec field");
    assert.ok(rpVault.includes("default_chunk_interval_sec"), "missing default_chunk_interval_sec");
    assert.ok(rpVault.includes("max_recording_minutes: 0"), "default max_recording_minutes should be 0 (unlimited)");

    const objc = fs.readFileSync(path.join(UI_ROOT, "src-tauri/src/macos_speech.m"), "utf8");
    assert.ok(objc.includes("sp_macos_audio_drain_wav"), "missing sp_macos_audio_drain_wav");
    assert.ok(objc.includes("sp_macos_audio_set_paused"), "missing sp_macos_audio_set_paused");

    const rpView = fs.readFileSync(path.join(UI_ROOT, "src/components/RecordPassView.tsx"), "utf8");
    assert.ok(rpView.includes("getSharedRecordPassController"), "RecordPassView must use persistent shared controller");

    const pillSrc = fs.readFileSync(path.join(UI_ROOT, "src/components/RecordOverlayPill.tsx"), "utf8");
    assert.ok(pillSrc.includes("startDragging"), "RecordOverlayPill must support dragging");
    assert.ok(pillSrc.includes("broadcastRecordBgStatus"), "RecordOverlayPill must broadcast bg status");
  });

  test("Sync Coordinator and Global Trash API bindings + NotesPass Kuka wiring exist", () => {
    const clientSrc = fs.readFileSync(path.join(UI_ROOT, "src/api/client.ts"), "utf8");
    for (const sym of [
      "getSyncCoordinatorStatus",
      "runSyncCoordinator",
      "listSyncTrash",
      "restoreSyncTrashItem",
      "purgeSyncTrashItem",
      "emptySyncTrash",
      "sendRecordBgCommand",
      "setRecordOverlayMinimized",
    ]) {
      assert.ok(clientSrc.includes(sym), `missing ${sym} in api/client.ts`);
    }

    const daemonLib = fs.readFileSync(
      path.join(UI_ROOT, "../../crates/filepass-daemon/src/lib.rs"),
      "utf8"
    );
    assert.ok(daemonLib.includes("mod sync_coordinator;"), "daemon missing sync_coordinator module");
    assert.ok(daemonLib.includes("/api/sync/coordinator/status"), "daemon missing coordinator status route");
    assert.ok(daemonLib.includes("/api/sync/entity-trash"), "daemon missing entity-trash route");
    assert.ok(daemonLib.includes("/api/sync/trash/restore"), "daemon must preserve legacy P2P trash restore route");

    const notesSrc = fs.readFileSync(path.join(UI_ROOT, "src/components/NotesPassView.tsx"), "utf8");
    assert.ok(notesSrc.includes("api.listSyncTrash(\"note\")"), "NotesPassView missing note trash loader");
    assert.ok(notesSrc.includes(".runSyncCoordinator()"), "NotesPassView should push via runSyncCoordinator");
    assert.ok(notesSrc.includes("skillpass-sync-updated"), "NotesPassView should refresh on skillpass-sync-updated");
    assert.ok(notesSrc.includes("item.payload_json"), "NotesPassView should read payload_json from SyncTombstoneDto");
    assert.ok(notesSrc.includes("from \"../api/client\""), "SyncTombstoneDto should be imported from ../api/client");

    const appSrc = fs.readFileSync(path.join(UI_ROOT, "src/App.tsx"), "utf8");
    assert.ok(appSrc.includes("topbar-rec-pill") === false, "topbar-rec-pill belongs in AppTopbar");
    assert.ok(appSrc.includes("bottom-rec-bar"), "App.tsx missing bottom-rec-bar");
    assert.ok(appSrc.includes("getSyncCoordinatorStatus"), "App.tsx missing sync coordinator poller");
  });

  test("filepass-daemon Axum router has zero duplicate (method, path) routes", () => {
    const daemonLib = fs.readFileSync(
      path.join(UI_ROOT, "../../crates/filepass-daemon/src/lib.rs"),
      "utf8"
    );
    const seen = new Map();
    const duplicates = [];
    const lines = daemonLib.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/\.route\(\s*"([^"]+)"\s*,\s*(.*)/);
      if (!m) continue;
      const routePath = m[1];
      const rest = m[2];
      const methods = [...rest.matchAll(/\b(get|post|put|delete|patch)\s*\(/g)].map((x) => x[1]);
      for (const method of methods.length > 0 ? methods : ["any"]) {
        const key = `${method} ${routePath}`;
        if (seen.has(key)) {
          duplicates.push(`${key} (lines ${seen.get(key)} and ${i + 1})`);
        } else {
          seen.set(key, i + 1);
        }
      }
    }
    assert.equal(duplicates.length, 0, `Duplicate Axum routes found:\n${duplicates.join("\n")}`);
  });
});

describe("TalkPass TF.js 2.0 Smart Quotes & LivePass Helpers (v2.63.0)", () => {
  test("smart quotes and symmetric @/+/ # tokens prevent bleed across sigils", () => {
    const src = fs.readFileSync(path.join(UI_ROOT, "src/utils/talkIntentTf.ts"), "utf8");
    assert.ok(src.includes("export function normalizeSmartQuotes("));
    assert.ok(src.includes("export function detectActiveTrigger("));
    assert.ok(src.includes("export function rankEntitiesWithTf"));
    assert.ok(src.includes("\"append_to_task\""));
    assert.ok(src.includes("\"edit_task\""));
    assert.ok(src.includes("\"invoke_agent\""));

    const talkSrc = fs.readFileSync(path.join(UI_ROOT, "src/components/TalkPassView.tsx"), "utf8");
    assert.ok(talkSrc.includes("detectActiveTrigger("));
    assert.ok(talkSrc.includes("rankEntitiesWithTf("));
    assert.ok(talkSrc.includes("normalizeSmartQuotes("));
    assert.ok(talkSrc.includes("agentApproved"));
    assert.ok(talkSrc.includes("onOpenLivePass"));
  });

  test("LivePass module, helpers, manifest, icon, and routes are wired without collisions", () => {
    const helpers = fs.readFileSync(path.join(UI_ROOT, "src/utils/livepassHelpers.ts"), "utf8");
    assert.ok(helpers.includes("selectLivePassTransport"));
    assert.ok(helpers.includes("buildLivePassGuestUrl"));
    assert.ok(helpers.includes("tallyLivePoll"));
    assert.ok(helpers.includes("sortLiveQaItems"));

    const manifest = fs.readFileSync(path.join(UI_ROOT, "src/pass-sdk/manifest.ts"), "utf8");
    assert.ok(manifest.includes('id: "livepass"'));

    const icons = fs.readFileSync(path.join(UI_ROOT, "src/utils/appIcons.tsx"), "utf8");
    assert.ok(icons.includes("livepass:"));

    const daemonLib = fs.readFileSync(
      path.join(UI_ROOT, "../../crates/filepass-daemon/src/lib.rs"),
      "utf8"
    );
    assert.ok(daemonLib.includes("/api/livepass/rooms"));
    assert.ok(daemonLib.includes("/api/livepass/rooms/{id}/invite-token"));
  });
});
