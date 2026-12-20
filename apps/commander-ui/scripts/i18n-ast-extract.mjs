#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("../node_modules/typescript");

const BILINGUAL_OBJECT_PAIRS = [
  ["hu", "en"],
  ["labelHu", "labelEn"],
  ["nameHu", "nameEn"],
  ["descHu", "descEn"],
  ["descriptionHu", "descriptionEn"],
  ["titleHu", "titleEn"],
  ["shortHu", "shortEn"],
  ["badgeHu", "badgeEn"],
  ["unitHu", "unitEn"],
  ["qHu", "qEn"],
  ["aHu", "aEn"],
  ["defaultNameHu", "defaultNameEn"],
  ["tagHu", "tagEn"],
  ["tagHu", "tag"],
  ["passNameHu", "passNameEn"],
];

export const ALLOW_RAW_UI_TOKEN =
  /^(?:NotesPass|ProjectPass|FilePass|CopyPass|DrivePass|TalkPass|EditPass|CloudPass|AgentPass|ModelPass|AutoPass|ClipPass|ScreenPass|RemotePass|ContactsPass|OrganigramPass|MonitorPass|RolePass|ConnectPass|BrainPass|AnonimPass|QueuePass|WebPass|SpaceHub|Space Hub|SkillPass|SkillPass\.ID|SkillPass Space|SkillPass\.space|SkillPass Space Hub|SkillPass\.space:|SkillPass\.space Web Drive|Space Deck|SpaceSync|Space Network|Space Token|PassBridge|SafeCopy|NodePass|Vault|BLAKE3|BLAKE3:|Iroh|P2P|P2P Sync|LAN|LAN \/s\/|WAN|VPN|MCP|OIDC|PKCE|OAuth2|WebRTC|WebDAV|SFTP|FTP|FTPS|S3|SMB|AES-256-GCM|ML-KEM-768|SHA-256|HMAC|Ed25519|JSON|CSV|PDF|PSD|HTML|DOC|EXIF|IDE|Markdown|YAML|TOML|API|URL|URI|UUID|ID|OK|FAQ|RAM|GB RAM|CPU|GPU|SSD|HDD|USB|MAC|IP|OS|UI|UX|AI|LLM|MLX|GGUF|ONNX|Whisper|Tiny|Base|Small|Medium|Large|Pro|Dev|Beta|Early Alpha|EARLY ALPHA|Chrome|Chromium|WebKit|Windows|macOS|Android|iOS|Linux|GitHub|HuggingFace|Ollama|LM Studio|Apple MLX|Apple MLX URL|Apple MLX Server URL|Ollama URL|LM Studio URL|Diffusers|ComfyUI|PostgreSQL|SSH Node|Localhost|OpenRouter|Perplexity|Grok|Claude|Codex|Gemini|Antigravity|Microsoft|Apple|Google|Google Drive|OneDrive|Dropbox|Cloudflare R2|SuperSkiller Org|SuperSkiller\.com ZRt\.|Kerek István|1054 Budapest, Szabadság tér 7\.|support@skillpass\.id|github\.com\/superskiller|· github\.com\/superskiller|app\.skillpass\.space|shr\.link|Esc|Enter|↵ Enter|Tab|Ctrl|Cmd|Alt|Shift|Backspace|Space|Undo|Git|git init|Bearer Token|Endpoint URL|Hosted MCP|SPC|REC|RO|RW|EN|HU|DE|ES|TR|SK|SR|PNG|JPG|JPEG|SVG|MP4|WebM|WAV|MP3|ZIP|TAR|XZ|MSI|EXE|APK|AAB|DMG|AppImage|DEB|RPM|ms|fps|px|MB|MB ·|MB \/|GB|TB|KB|kB|MiB|GiB|B|Hz|kHz|v\d+.*|\.[a-z0-9]+|\(\.[a-z0-9]+\)|ZIP \(|\) vs|px\)|&gt;|&lt;|ms ·|hash ·|MCP ·|API ·|Tool ·|Skill|guardrail ·|eval ·|App ·|skill|session\/log|MCP:|bit-rot|Auto \(|Snapshot #|\d+.*|Esc · ⌘⇧Space|Ctrl\/Cmd\+S|Ctrl\/Cmd\+Shift\+S|Alt\+←|Alt\+→|Alt\+F5|Alt\+F9|Ctrl\+K|Ctrl\+R|⌘K|AGENTS\.md, CLAUDE\.md, GEMINI\.md, SKILL\.md|OpenRouter :free, Fal\.ai, Gemini|Codex, Claude, Antigravity, MLX, Ollama|\/Applications & ~\/Applications|\/Applications &amp; ~\/Applications|\/Applications\/SkillPass Space\.app|SharePass|SharePass · ContactsPass · TicketsPass · NewsPass \(aibootcamp\.hu\) · SkillPass\.space|ContactsPass CRM|ContactsPass ↗|MonitorPass ↗|RolePass ↗|AnonimPass ↗|BrainPass ↗|ConnectPass ↗|NotesPass ↗|OrganigramPass ↗|TicketsPass|NewsPass|SkillPass\.ID ✓|SkillPass\.ID \/ P2P Sync|SkillPass\.id Org ID|🔗 SkillPass\.id Org|🔗 Org|RemotePass & NodePass|EditPass IDE|AgentPass & MCP|CloudPass & FTP|QueuePass Mesh|ContactsPass|ModellPass|Kanban|TalkPass Session|vCard|vCard \(\.vcf\)|manifest\.json|skillpass-plugin\.json|docs\/MARKETPLACE_STANDARD\.md|docs\/MARKETPLACE_MANIFEST_SCHEMA\.json|CARGO_NET_OFFLINE|prevent_raw_export|ai_inference_only|encrypted_at_rest|watermark_queries|audit_reads|restricted_app|snake_case|kebab-case|HD \(1280px\)|Full HD \(1920px\)|1 FPS|2 FPS|4 FPS|25 MB\/s|50 MB\/s|100 MB\/s|250 MB\/s|filepass-node|sp-rem:\.\.\.|Magyar \(HU\)|English \(EN\)|HU:|\| EN:|.*GitHub|.*\/ 100 MB.*|.*Endpoint:|.*Bit-rot:|.*FP:|.*SN:|.*alias:|SafeCopy:|Hosted|Host:|.*\/.*|RemotePass —|CloudPass —|AutoPass —|ClipPass —|ClipPass ·|NotesPass|ProjectPass ↗|WebPass URL|SkillPass Space Control Deck|HTTP MCP Endpoint \(Streamable \/ JSON-RPC\)|\*\.jpg;\*\.md|\*\.tmp, node_modules|meta-llama\/.*|sub \/ email|Sales, Marketing|Sales, IT|PII ·|rust, code-review, dev|dev-team, family|default, studio)$/i;

const SKIP_I18N_FILES = new Set([
  "locales.ts",
  "extraLocales.ts",
  "extraPhrases.ts",
  "core.ts",
  "I18nContext.tsx",
]);

export function walkSrcFiles(srcDir) {
  const out = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "phrases") continue;
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        if (dir.endsWith(path.sep + "i18n") && SKIP_I18N_FILES.has(entry.name)) continue;
        out.push(full);
      }
    }
  }
  walk(srcDir);
  return out.sort();
}

export function isStringLiteralNode(node) {
  return Boolean(node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)));
}

export const INTERNATIONAL_COGNATE_TRANSLATIONS = new Set([
  "Monitor #{0}",
  "Mikrofon:",
  "Mikrofon ({0})",
  "Kamera ({0})",
  "Lista (- )",
  "Kategória",
  "Kód (`kód`)",
  "E-mail / SkillPass.ID…",
  "Tabulátor",
  "1/3 Hardver",
  "E-mail (Mailgun / SMTP)",
  "Referencia",
  "Kábel / Ethernet",
  "Min. RAM (GB)",
  "Bearer token",
]);

export function isHungarianLeak(enKey, huVal, val) {
  if (/[őűŐŰ]/.test(val)) return true;
  if (INTERNATIONAL_COGNATE_TRANSLATIONS.has(val)) return false;
  return huVal !== enKey && val === huVal && huVal.length > 8;
}

export function extractPlaceholders(str) {
  return [...new Set([...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]))].sort();
}

export function classifyModuleGroup(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  if (/CopyPass/i.test(norm)) return "CopyPass";
  if (/ProjectPass/i.test(norm)) return "ProjectPass";
  if (/TalkPass|webrtcCall|whisper/i.test(norm)) return "TalkPass & AI";
  if (/DrivesView|DrivePass/i.test(norm)) return "DrivePass";
  if (/NotesPass/i.test(norm)) return "NotesPass";
  if (/EditPass|ViewerEditor/i.test(norm)) return "EditPass";
  if (/AgentPass/i.test(norm)) return "AgentPass";
  if (/RemotePass/i.test(norm)) return "RemotePass";
  if (/ScreenPass/i.test(norm)) return "ScreenPass";
  if (/CloudPass/i.test(norm)) return "CloudPass";
  if (/AutoPass/i.test(norm)) return "AutoPass";
  if (/ClipPass/i.test(norm)) return "ClipPass";
  if (/ContactsPass/i.test(norm)) return "ContactsPass";
  if (/OrganigramPass/i.test(norm)) return "OrganigramPass";
  if (/ModelPass/i.test(norm)) return "ModelPass";
  if (/QueuePass/i.test(norm)) return "QueuePass";
  if (/SpaceHub/i.test(norm)) return "SpaceHub";
  if (/space-chrome|WebPass|SpaceDeck|StoreModal/i.test(norm)) return "SpaceDeck & Store";
  if (/SettingsModal|Language|AccountMenu|Auth|EarlyAlpha|sovereignty/i.test(norm)) {
    return "Settings & Auth";
  }
  return "Core UI";
}

export function scanCodebaseI18n(uiRoot) {
  const srcDir = path.join(uiRoot, "src");
  const files = walkSrcFiles(srcDir);

  const phrases = new Map(); // en -> hu
  const phraseGroups = new Map(); // en -> module group
  const isHuTernaries = [];
  const dynamicTrCalls = [];
  const mismatchedTrfCalls = [];
  const hardcodedJsxTexts = [];
  const hardcodedAttrs = [];
  const hardcodedHuHuCalls = [];
  const missingLocaleArgCalls = [];
  const strayHungarianStrings = [];

  function isInsideLocalizedContext(node, sf) {
    let cur = node.parent;
    while (cur) {
      if (ts.isCallExpression(cur)) {
        const fn = cur.expression.getText(sf);
        if (fn === "tr" || fn === "trf" || fn === "translatePair" || fn === "translateTemplate") {
          return true;
        }
      }
      if (ts.isPropertyAssignment(cur)) {
        const k = ts.isIdentifier(cur.name) || ts.isStringLiteral(cur.name) ? cur.name.text : "";
        if (/(Hu|^hu)$/.test(k)) return true;
      }
      if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name) && /_HU$/.test(cur.name.text)) {
        return true;
      }
      cur = cur.parent;
    }
    return false;
  }

  for (const file of files) {
    const rel = path.relative(uiRoot, file);
    const modGroup = classifyModuleGroup(rel);
    const code = fs.readFileSync(file, "utf8");
    const lines = code.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (/["']hu-HU["']/.test(lines[i])) {
        hardcodedHuHuCalls.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 100)}`);
      }
    }

    const sf = ts.createSourceFile(
      file,
      code,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );

    function visit(node) {
      if (ts.isConditionalExpression(node)) {
        const condTxt = node.condition.getText(sf);
        if (/\bisHu\b|lang\s*[!=]==\s*["']hu["']/.test(condTxt)) {
          const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          isHuTernaries.push(`${rel}:${ln}: ${node.getText(sf).replace(/\s+/g, " ").slice(0, 100)}`);
        }
      } else if (ts.isCallExpression(node)) {
        const fn = node.expression.getText(sf);
        const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if ((fn === "tr" || fn === "translatePair") && node.arguments.length >= 2) {
          const offset = fn === "translatePair" ? 1 : 0;
          const huArg = node.arguments[offset];
          const enArg = node.arguments[offset + 1];
          if (isStringLiteralNode(huArg) && isStringLiteralNode(enArg)) {
            if (enArg.text) {
              if (!phrases.has(enArg.text)) phrases.set(enArg.text, huArg.text);
              if (!phraseGroups.has(enArg.text) || (phraseGroups.get(enArg.text) === "Core UI" && modGroup !== "Core UI")) {
                phraseGroups.set(enArg.text, modGroup);
              }
            }
          } else {
            const okDyn =
              (x) =>
                ts.isPropertyAccessExpression(x) ||
                ts.isIdentifier(x) ||
                ts.isBinaryExpression(x);
            if (!okDyn(huArg) || !okDyn(enArg)) {
              dynamicTrCalls.push(`${rel}:${ln}: ${node.getText(sf).replace(/\s+/g, " ").slice(0, 100)}`);
            }
          }
        } else if ((fn === "trf" || fn === "translateTemplate") && node.arguments.length >= 3) {
          const offset = fn === "translateTemplate" ? 1 : 0;
          const huArg = node.arguments[offset];
          const enArg = node.arguments[offset + 1];
          if (isStringLiteralNode(huArg) && isStringLiteralNode(enArg)) {
            const phHu = extractPlaceholders(huArg.text);
            const phEn = extractPlaceholders(enArg.text);
            if (phHu.join(",") !== phEn.join(",")) {
              mismatchedTrfCalls.push(
                `${rel}:${ln}: hu={${phHu.join(",")}} en={${phEn.join(",")}} | "${enArg.text}"`
              );
            }
            if (enArg.text) {
              if (!phrases.has(enArg.text)) phrases.set(enArg.text, huArg.text);
              if (!phraseGroups.has(enArg.text) || (phraseGroups.get(enArg.text) === "Core UI" && modGroup !== "Core UI")) {
                phraseGroups.set(enArg.text, modGroup);
              }
            }
          } else if (
            !(
              ts.isIdentifier(huArg) &&
              ts.isIdentifier(enArg) &&
              huArg.text === "huTpl" &&
              enArg.text === "enTpl"
            )
          ) {
            mismatchedTrfCalls.push(
              `${rel}:${ln}: non-literal trf template: ${node.getText(sf).replace(/\s+/g, " ").slice(0, 100)}`
            );
          }
        }
      } else if (ts.isObjectLiteralExpression(node)) {
        const props = new Map();
        for (const p of node.properties) {
          if (ts.isPropertyAssignment(p) && isStringLiteralNode(p.initializer)) {
            const keyName = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
            if (keyName) props.set(keyName, p.initializer.text);
          }
        }
        for (const [huKey, enKey] of BILINGUAL_OBJECT_PAIRS) {
          if (props.has(huKey) && props.has(enKey)) {
            const enVal = props.get(enKey);
            const huVal = props.get(huKey);
            if (enVal) {
              if (!phrases.has(enVal)) phrases.set(enVal, huVal);
              if (!phraseGroups.has(enVal) || (phraseGroups.get(enVal) === "Core UI" && modGroup !== "Core UI")) {
                phraseGroups.set(enVal, modGroup);
              }
            }
          }
        }
      } else if (ts.isJsxText(node)) {
        const txt = node.getText(sf).replace(/\s+/g, " ").trim();
        if (/[A-Za-z]{2,}/.test(txt) && !ALLOW_RAW_UI_TOKEN.test(txt)) {
          const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          hardcodedJsxTexts.push(`${rel}:${ln}: "${txt}"`);
        }
      } else if (ts.isJsxAttribute(node)) {
        const attrName = node.name.getText(sf);
        if (
          ["placeholder", "title", "aria-label", "alt"].includes(attrName) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        ) {
          const txt = node.initializer.text.replace(/\s+/g, " ").trim();
          if (
            /[A-Za-z]{2,}/.test(txt) &&
            !ALLOW_RAW_UI_TOKEN.test(txt) &&
            !/^(https?:|mailto:|\/|#|@|[a-z0-9._/*-]+|\{.*\})$/i.test(txt) &&
            !/^(?:local:\/\/\/|https?:\/\/)/.test(txt)
          ) {
            const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            hardcodedAttrs.push(`${rel}:${ln}: ${attrName}="${txt}"`);
          }
        }
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const m = node.expression.name.text;
        if (
          (m === "toLocaleString" || m === "toLocaleTimeString" || m === "toLocaleDateString") &&
          node.arguments.length === 0
        ) {
          const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          missingLocaleArgCalls.push(`${rel}:${ln}: .${m}()`);
        }
      }
      if (
        isStringLiteralNode(node) &&
        /[őűŐŰ]/.test(node.text) &&
        !isInsideLocalizedContext(node, sf) &&
        !/builtinNames\.ts|LanguageSwitcher\.tsx|LanguageStudio\.tsx/.test(rel) &&
        !/^@=/.test(node.text.trim()) &&
        !/Küldés CopyPass-be/.test(node.text)
      ) {
        const ln = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        strayHungarianStrings.push(`${rel}:${ln}: ${JSON.stringify(node.text.slice(0, 80))}`);
      }
      ts.forEachChild(node, visit);
    }

    visit(sf);
  }

  return {
    filesCount: files.length,
    phrases,
    phraseGroups,
    isHuTernaries,
    dynamicTrCalls,
    mismatchedTrfCalls,
    hardcodedJsxTexts,
    hardcodedAttrs,
    hardcodedHuHuCalls,
    missingLocaleArgCalls,
    strayHungarianStrings,
  };
}
