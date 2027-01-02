import type { SpaceAppId } from "../types/api";

export interface PassModuleManifest {
  id: SpaceAppId;
  passName: string;
  passNameHu?: string;
  passNameEn?: string;
  mobileTitle: string;
  descriptionHu: string;
  descriptionEn: string;
  permissions: string[];
  supportsPopout: boolean;
  supportsOsIntent: boolean;
  webSupported?: boolean;
  mobileSupported?: boolean;
  acceptedMimeTypes?: string[];
  intentActions?: string[];
}

export const PASS_MODULE_REGISTRY: Record<SpaceAppId, PassModuleManifest> = {
  dashboard: {
    id: "dashboard",
    passName: "Overview",
    passNameHu: "Áttekintés",
    passNameEn: "Overview",
    mobileTitle: "Overview",
    descriptionHu: "Projektek állapota, feladatok, szinkron és gyors elérés",
    descriptionEn: "Project progress, tasks, sync health and quick access",
    permissions: [],
    supportsPopout: false,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  filepass: {
    id: "filepass",
    passName: "FilePass",
    mobileTitle: "FilePass",
    descriptionHu: "Kétpaneles helyi, felhős és hálózati fájlkezelő",
    descriptionEn: "Dual-pane local, cloud, and remote file commander",
    permissions: ["vfs:read", "vfs:write"],
    supportsPopout: true,
    supportsOsIntent: true,
    webSupported: false,
    mobileSupported: true,
    intentActions: ["open", "browse"],
  },
  copypass: {
    id: "copypass",
    passName: "CopyPass",
    mobileTitle: "CopyPass",
    descriptionHu: "Kapacitás-tervező & BLAKE3 hitelesített másoló / áthelyező modul",
    descriptionEn: "Smart capacity planner & BLAKE3 verified copy/move module",
    permissions: ["vfs:read", "vfs:write", "transfer:run", "vault:catalog"],
    supportsPopout: true,
    supportsOsIntent: true,
    acceptedMimeTypes: ["*/*"],
    intentActions: ["copy", "move"],
  },
  drives: {
    id: "drives",
    passName: "DrivePass",
    mobileTitle: "DrivePass",
    descriptionHu: "Többgépes meghajtókezelő, bit-rot védelem & hardverleltár",
    descriptionEn: "Multi-machine drive inventory & bit-rot guard",
    permissions: ["vault:catalog", "vfs:read"],
    supportsPopout: true,
    supportsOsIntent: true,
    intentActions: ["scan", "inspect"],
  },
  editpass: {
    id: "editpass",
    passName: "EditPass",
    mobileTitle: "EditPass",
    descriptionHu: "Kód- és dokumentumstúdió Git és AI asszisztenssel",
    descriptionEn: "Code & document studio with Git and AI tools",
    permissions: ["vfs:read", "vfs:write"],
    supportsPopout: true,
    supportsOsIntent: true,
    intentActions: ["edit"],
  },
  signpass: {
    id: "signpass",
    passName: "SignPass",
    mobileTitle: "SignPass",
    descriptionHu: "0 Ft SkillPass Digital ID (PAdES), Adobe Sign, DÁP/QTSP, PDF szerkesztő & ProjectPass Kanban",
    descriptionEn: "0 Ft SkillPass Digital ID (PAdES), Adobe Sign, EU QTSP, Visual PDF Editor & ProjectPass Kanban",
    permissions: ["signpass:read", "signpass:write", "vault:secrets"],
    supportsPopout: true,
    supportsOsIntent: true,
    webSupported: true,
    mobileSupported: true,
    intentActions: ["sign", "verify", "prepare"],
  },
  projectpass: {
    id: "projectpass",
    passName: "ProjectPass",
    mobileTitle: "ProjectPass",
    descriptionHu: "Projektek, feladatok, Kanban és fájl-csatolások",
    descriptionEn: "Projects, tasks, Kanban boards and attachments",
    permissions: ["projects:read", "projects:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  notespass: {
    id: "notespass",
    passName: "NotesPass",
    mobileTitle: "NotesPass",
    descriptionHu: "Jegyzetek, checklistek és gyors rögzítés",
    descriptionEn: "Notes, checklists and quick capture",
    permissions: ["notes:read", "notes:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  screenpass: {
    id: "screenpass",
    passName: "ScreenPass",
    mobileTitle: "ScreenPass",
    descriptionHu: "Képernyőfotó, videó, rajzolás, rétegzett PSD és PDF export",
    descriptionEn: "Screenshots, video, canvas annotation, layered PSD and PDF",
    permissions: ["screen:capture", "vfs:write"],
    supportsPopout: true,
    supportsOsIntent: false,
  },
  clippass: {
    id: "clippass",
    passName: "ClipPass",
    mobileTitle: "ClipPass",
    descriptionHu: "Okos vágólap, promptok és gyorsvezérlő",
    descriptionEn: "Smart clipboard, prompts and quick launcher",
    permissions: ["clipboard:read", "clipboard:write"],
    supportsPopout: true,
    supportsOsIntent: false,
  },
  autopass: {
    id: "autopass",
    passName: "AutoPass",
    mobileTitle: "AutoPass",
    descriptionHu: "Ütemezett automatizmusok és esemény-triggerek",
    descriptionEn: "Scheduled automations and event triggers",
    permissions: ["automations:run"],
    supportsPopout: true,
    supportsOsIntent: false,
  },
  sync: {
    id: "sync",
    passName: "SyncPass",
    mobileTitle: "P2P Sync",
    descriptionHu: "Titkosított P2P mappaszinkron gépek között",
    descriptionEn: "Encrypted P2P folder synchronization",
    permissions: ["sync:read", "sync:write"],
    supportsPopout: true,
    supportsOsIntent: false,
  },
  vault: {
    id: "vault",
    passName: "VaultPass",
    mobileTitle: "Vault",
    descriptionHu: "3-2-1 katalógus, offline keresés és titkosított trezor",
    descriptionEn: "3-2-1 backup catalog & encrypted secrets vault",
    permissions: ["vault:read", "vault:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  cloudpass: {
    id: "cloudpass",
    passName: "CloudPass",
    mobileTitle: "CloudPass",
    descriptionHu: "Google Drive, OneDrive, S3, R2 és SFTP/FTP kapcsolatok",
    descriptionEn: "Cloud storage connectors (Drive, OneDrive, S3, SFTP)",
    permissions: ["cloud:read", "cloud:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  talkpass: {
    id: "talkpass",
    passName: "TalkPass",
    mobileTitle: "TalkPass",
    descriptionHu: "P2P hang- és videóhívások, képernyőmegosztás és csapatcsevegés",
    descriptionEn: "Audio/video calls, screen share and team chat",
    permissions: ["media:call", "chat:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  remotepass: {
    id: "remotepass",
    passName: "RemotePass",
    mobileTitle: "RemotePass",
    descriptionHu: "Távoli képernyővezérlés és NodePass VPS menedzsment",
    descriptionEn: "Remote desktop control and NodePass host management",
    permissions: ["remote:control"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: false,
    mobileSupported: true,
  },
  agentpass: {
    id: "agentpass",
    passName: "AgentPass",
    mobileTitle: "AgentPass",
    descriptionHu: "AI agentek, csapatok (Squads) és MCP integrációk",
    descriptionEn: "AI agents, squads and MCP tool integrations",
    permissions: ["agents:run", "mcp:call"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  contactspass: {
    id: "contactspass",
    passName: "ContactsPass",
    mobileTitle: "ContactsPass",
    descriptionHu: "A–Z telefonkönyv, 360°-os partner/cég adatlap, gépek, RolePass & előzmények",
    descriptionEn: "A–Z directory, 360° people & company dossier, devices, RolePass & history",
    permissions: ["contacts:read", "contacts:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  organigrampass: {
    id: "organigrampass",
    passName: "OrganigramPass",
    mobileTitle: "OrganigramPass",
    descriptionHu: "Szervezeti ábra, munkatársak, külső beszállítók, gépek és RolePass mátrix",
    descriptionEn: "Organization chart, staff, external suppliers, machine ownership & RolePass matrix",
    permissions: ["contacts:read", "contacts:write", "roles:read"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  queuepass: {
    id: "queuepass",
    passName: "QueuePass",
    mobileTitle: "QueuePass",
    descriptionHu: "Gépközi elosztott AI feladat-sorok és Space Kredit",
    descriptionEn: "Distributed AI compute queues and Space credits",
    permissions: ["queue:submit"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  modelpass: {
    id: "modelpass",
    passName: "ModelPass",
    passNameHu: "ModellPass",
    passNameEn: "ModelPass",
    mobileTitle: "ModelPass",
    descriptionHu: "Lokális LLM, képgeneráló és hangmodellek",
    descriptionEn: "Local LLM, vision and speech models",
    permissions: ["models:run"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: false,
    mobileSupported: false,
  },
  monitorpass: {
    id: "monitorpass",
    passName: "MonitorPass",
    mobileTitle: "MonitorPass",
    descriptionHu: "Valós idejű gépi erőforrások, sebességteszt, riasztások és biztonsági szenzorok",
    descriptionEn: "Live machine telemetry, speed test, threshold alerts and security sensors",
    permissions: ["monitor:read", "monitor:rules"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: false,
    mobileSupported: true,
  },
  rolepass: {
    id: "rolepass",
    passName: "RolePass",
    mobileTitle: "RolePass",
    descriptionHu: "4D jogosultsági mátrix, egyedi munkatér-sablonok, AI token-limitek és teljes audit napló",
    descriptionEn: "4D permission matrix, custom role workspaces, AI token quotas & full audit log",
    permissions: ["roles:read", "roles:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  connectpass: {
    id: "connectpass",
    passName: "ConnectPass",
    mobileTitle: "ConnectPass",
    descriptionHu: "Slack, Telegram, E-mail, WhatsApp, SMS, Hívás, MCP, API & Webhook összekötő Vault titkosítással",
    descriptionEn: "Slack, Telegram, Email, WhatsApp, SMS, Call, MCP, API & Webhooks with PQ Vault encryption",
    permissions: ["connect:read", "connect:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  brainpass: {
    id: "brainpass",
    passName: "BrainPass",
    mobileTitle: "BrainPass",
    descriptionHu: "Központi vállalati Vault tudásbázis, Markdown/PII-anonimizált kereső & agent hozzáférés",
    descriptionEn: "Corporate Vault knowledge brain, anonymized Markdown index & scoped agent search",
    permissions: ["brain:read", "brain:ingest", "brain:rehydrate"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  anonimpass: {
    id: "anonimpass",
    passName: "AnonimPass",
    mobileTitle: "AnonimPass",
    descriptionHu: "Lokális PII/üzleti titok anonimizáló (.md + ContactsPass ID), OCR/videó indexelő & fotó arc-kockázó",
    descriptionEn: "Local PII & trade-secret anonymizer (.md + ContactsPass IDs), media OCR indexer & face pixelator",
    permissions: ["anonim:scan", "anonim:process", "anonim:rehydrate"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  mdpass: {
    id: "mdpass",
    passName: "MDPass",
    mobileTitle: "MDPass",
    descriptionHu: "Tiszta Rust dokumentum → Markdown motor (PDF, DOCX, XLSX, PPTX, EPUB, EML/MSG, HTML, ZIP, OCR) & AnonimPass híd",
    descriptionEn: "Pure-Rust document-to-Markdown engine (PDF, DOCX, XLSX, PPTX, EPUB, EML/MSG, HTML, ZIP, OCR) & AnonimPass bridge",
    permissions: ["mdpass:convert", "mdpass:batch"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  cleanpass: {
    id: "cleanpass",
    passName: "CleanPass",
    mobileTitle: "CleanPass",
    descriptionHu: "Kockázati szintű tárhelytisztító: böngésző cache/előzmények, Rust/Node build cache, duplikátumok & jogi jóváhagyás",
    descriptionEn: "Risk-tiered disk cleaner: browser cache/history, Rust/Node build caches, duplicates & legal consent",
    permissions: ["cleanpass:scan", "cleanpass:execute"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  recordpass: {
    id: "recordpass",
    passName: "RecordPass",
    mobileTitle: "RecordPass",
    descriptionHu: "Alacsony erőforrású CPU diktálás bárhol, szöveg Polish, szótár, meeting rögzítő & lokális MCP",
    descriptionEn: "Low-resource CPU dictation anywhere, text Polish, dictionary, meeting recorder & local MCP",
    permissions: ["recordpass:read", "recordpass:write", "audio:mic"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  livepass: {
    id: "livepass",
    passName: "LivePass",
    mobileTitle: "LivePass",
    descriptionHu: "Előadás, webinárium & videómeeting (képernyőmegosztás, E2EE, böngészős nézés app nélkül — live.skillpass.space)",
    descriptionEn: "Presentations, webinars & video meetings (screen share, E2EE, watch in browser without app — live.skillpass.space)",
    permissions: ["livepass:read", "livepass:write", "audio:mic", "camera:video"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  govpass: {
    id: "govpass",
    passName: "GovPass",
    mobileTitle: "GovPass",
    descriptionHu: "AGENT-GOV 360 v4.1: AI-leltár, 7-pilléres Corporate Agent Passport, U27 & 72 kontroll",
    descriptionEn: "AGENT-GOV 360 v4.1: AI inventory, 7-pillar Corporate Agent Passport, U27 & 72 controls",
    permissions: ["govpass:read", "govpass:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  legalpass: {
    id: "legalpass",
    passName: "LegalPass",
    mobileTitle: "LegalPass",
    descriptionHu: "AI-jogi kisokos Core: 3-színű lámpa, 8-blokkos napló, RAG jogok, Metadata Scrubber, Art. 50 Stúdió & Art. 4 Zárópróba",
    descriptionEn: "AI Legal Guide Core: 3-color light, 8-block log, RAG rights, Metadata Scrubber, Art. 50 Studio & Art. 4 Quiz",
    permissions: ["legalpass:read", "legalpass:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  isopass: {
    id: "isopass",
    passName: "ISOPass",
    mobileTitle: "ISOPass",
    descriptionHu: "ISO/IEC 42001, 27001, 23894 & NIST AI RMF: élő SoA, belső audit & csak olvasható auditori szoba",
    descriptionEn: "ISO/IEC 42001, 27001, 23894 & NIST AI RMF: live SoA, internal audit & read-only auditor room",
    permissions: ["isopass:read", "isopass:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  nispass: {
    id: "nispass",
    passName: "NISPass",
    mobileTitle: "NISPass",
    descriptionHu: "NIS2 / CRA Art. 14 / DORA: 1-kattintásos Elsősegély, párhuzamos hatósági órák & SBOM",
    descriptionEn: "NIS2 / CRA Art. 14 / DORA: 1-click First Aid, parallel clocks & SBOM",
    permissions: ["nispass:read", "nispass:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  privacypass: {
    id: "privacypass",
    passName: "PrivacyPass",
    mobileTitle: "PrivacyPass",
    descriptionHu: "GDPR & Infotv.: ROPA (Art. 30), DPIA/LIA/TIA, DSAR 7-felületű kaszkád & k-anonimitás teszt",
    descriptionEn: "GDPR & Privacy: ROPA (Art. 30), DPIA/LIA/TIA, DSAR 7-surface cascade & k-anonymity test",
    permissions: ["privacypass:read", "privacypass:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  webpass: {
    id: "webpass",
    passName: "WebPass",
    mobileTitle: "WebPass",
    descriptionHu: "Beágyazott biztonságos ökoszisztéma- és web-böngésző keret",
    descriptionEn: "Embedded trusted ecosystem & web browser frame",
    permissions: ["web:browse"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
  hub: {
    id: "hub",
    passName: "SharePass",
    mobileTitle: "SharePass",
    descriptionHu: "Külső megosztások, jegyek és hírközpont",
    descriptionEn: "External sharing, tickets and updates hub",
    permissions: ["hub:read", "hub:write"],
    supportsPopout: true,
    supportsOsIntent: false,
    webSupported: true,
    mobileSupported: true,
  },
};

export function getLocalizedModuleName(
  mod: PassModuleManifest,
  tr: (hu: string, en: string) => string
): string {
  return mod.passNameHu && mod.passNameEn ? tr(mod.passNameHu, mod.passNameEn) : mod.passName;
}

export function getPassManifest(id: SpaceAppId): PassModuleManifest {
  return PASS_MODULE_REGISTRY[id];
}

export function isValidSpaceAppId(raw: string | null | undefined): raw is SpaceAppId {
  if (!raw) return false;
  return Object.prototype.hasOwnProperty.call(PASS_MODULE_REGISTRY, raw);
}

export function resolvePopoutSpaceAppId(raw: string | null | undefined): SpaceAppId | null {
  if (!raw) return null;
  if (isValidSpaceAppId(raw)) return raw;
  if (raw === "nodepass") return "remotepass";
  if (
    raw === "sharepass" ||
    raw === "ticketspass" ||
    raw === "newspass" ||
    raw === "cloud"
  ) {
    return "hub";
  }
  return null;
}

export const GOVERNANCE_COMPANION_APP_IDS: ReadonlySet<SpaceAppId> = new Set([
  "govpass",
  "legalpass",
  "isopass",
  "nispass",
  "privacypass",
]);

export function isGovernanceCompanionApp(id: SpaceAppId): boolean {
  return GOVERNANCE_COMPANION_APP_IDS.has(id);
}

export function getMobileAppTitlesMap(): Record<SpaceAppId, string> {
  const out = {} as Record<SpaceAppId, string>;
  for (const key of Object.keys(PASS_MODULE_REGISTRY) as SpaceAppId[]) {
    out[key] = PASS_MODULE_REGISTRY[key].mobileTitle;
  }
  return out;
}
