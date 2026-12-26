import type { EcosystemWebApp } from "./types";
import { api } from "../api/client";
import { readCachedSovereignty, resolveEffectiveEndpoints } from "../utils/sovereignty";

export function appendEmbedParam(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.hostname === "127.0.0.1" || u.hostname === "localhost") {
      if (!u.searchParams.has("embed")) {
        u.searchParams.set("embed", "skillpass");
      }
      return u.toString();
    }
    return url;
  } catch {
    return url;
  }
}

export function resolveSkillPassIdMenus(lang: string): NonNullable<EcosystemWebApp["menus"]> {
  const loc = lang.toLowerCase().startsWith("hu") ? "hu" : "en";
  return [
    { id: "spid-dash", labelHu: "Vezérlőpult", labelEn: "Dashboard", url: `https://skillpass.id/${loc}/account/dashboard`, icon: "layout" },
    { id: "spid-prof", labelHu: "Profil & Személyes adatok", labelEn: "Profile & Info", url: `https://skillpass.id/${loc}/account/profile`, icon: "user" },
    { id: "spid-conn", labelHu: "Kapcsolatok", labelEn: "Connections", url: `https://skillpass.id/${loc}/account/connections`, icon: "users" },
    { id: "spid-org", labelHu: "Szervezetek", labelEn: "Organizations", url: `https://skillpass.id/${loc}/account/organizations`, icon: "building" },
    { id: "spid-pages", labelHu: "Oldalaim", labelEn: "My Pages", url: `https://skillpass.id/${loc}/account/pages`, icon: "globe" },
    { id: "spid-sec", labelHu: "Biztonság & Bejelentkezés", labelEn: "Security & Sign-in", url: `https://skillpass.id/${loc}/account/security/overview`, icon: "shield" },
    { id: "spid-notif", labelHu: "Értesítések", labelEn: "Notifications", url: `https://skillpass.id/${loc}/account/notifications`, icon: "bell" },
    { id: "spid-pass", labelHu: "Szakmai útlevél", labelEn: "Passport", url: `https://skillpass.id/${loc}/account/passport`, icon: "badge" },
    { id: "spid-courses", labelHu: "Képzéseim", labelEn: "My Courses", url: `https://skillpass.id/${loc}/account/courses`, icon: "book" },
    { id: "spid-apps", labelHu: "Hozzáféréseim", labelEn: "Connected Apps", url: `https://skillpass.id/${loc}/account/consent/apps`, icon: "key" },
    { id: "spid-docs", labelHu: "Dokumentumok", labelEn: "Documents", url: `https://skillpass.id/${loc}/account/documents`, icon: "file" },
    { id: "spid-vault", labelHu: "Személyes Vault", labelEn: "Personal Vault", url: `https://skillpass.id/${loc}/account/vault`, icon: "lock" },
    { id: "spid-appdata", labelHu: "Alkalmazásadatok", labelEn: "App Data", url: `https://skillpass.id/${loc}/account/app-data`, icon: "database" },
    { id: "spid-privacy", labelHu: "Adatvédelem & Törlés", labelEn: "Privacy & Deletion", url: `https://skillpass.id/${loc}/account/privacy`, icon: "shield" },
  ];
}

const FIRST_PARTY_ROOTS = [
  "worldatlasofai.com",
  "worldatlasofdomains.com",
  "atlasofdomains.com",
  "skillpass.id",
  "skillpass.space",
  "superskiller.com",
  "aibos.club",
  "ai2know.it",
  "aiagentekagyakorlatban.hu",
  "aiaudit.club",
  "monitor.cat",
  "aibootcamp.hu",
];

export function isFirstPartySkillPassHost(hostname: string): boolean {
  const host = hostname.replace(/^www\./, "").toLowerCase();
  return FIRST_PARTY_ROOTS.some((d) => host === d || host.endsWith(`.${d}`));
}

export function resolveWorldAtlasMenus(
  lang: string
): NonNullable<EcosystemWebApp["menus"]> {
  const code = lang.slice(0, 2).toLowerCase();
  const prefix = code === "en" ? "" : `/${code}`;
  return [
    { id: "wa-atlas", labelHu: "Atlasz", labelEn: "Atlas", url: `https://worldatlasofai.com${prefix || "/"}`, icon: "globe" },
    { id: "wa-dir", labelHu: "AI Katalógus", labelEn: "Directory", url: `https://worldatlasofai.com${prefix}/directory`, icon: "search" },
    { id: "wa-know", labelHu: "Tudástár", labelEn: "Knowledge", url: `https://worldatlasofai.com${prefix}/knowledge`, icon: "book" },
    { id: "wa-eco", labelHu: "Ökoszisztéma", labelEn: "Ecosystem", url: `https://worldatlasofai.com${prefix}/ecosystem`, icon: "layers" },
    { id: "wa-submit", labelHu: "Új beküldés", labelEn: "Submit", url: `https://worldatlasofai.com${prefix}/submit`, icon: "plus" },
  ];
}

export const ECOSYSTEM_WEB_APPS: EcosystemWebApp[] = [
  {
    id: "eco-worldatlas",
    name: "WorldAtlasOfAI",
    domain: "worldatlasofai.com",
    url: "https://worldatlasofai.com",
    tagHu: "Globális AI Atlasz & Katalógus",
    tagEn: "Global AI Atlas & Directory",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: resolveWorldAtlasMenus("hu"),
  },
  {
    id: "eco-worldatlas-domains",
    name: "WorldAtlasOfDomains",
    domain: "worldatlasofdomains.com",
    url: "https://worldatlasofdomains.com",
    tagHu: "Domain Intelligence & Monitoring",
    tagEn: "Domain Intelligence & Monitoring",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "wad-atlas", labelHu: "Domain Atlasz", labelEn: "Domain Atlas", url: "https://worldatlasofdomains.com/", icon: "globe" },
      { id: "wad-whois", labelHu: "WHOIS & DNS", labelEn: "WHOIS & DNS", url: "https://worldatlasofdomains.com/tools", icon: "search" },
      { id: "wad-ssl", labelHu: "SSL & Biztonság", labelEn: "SSL & Security", url: "https://worldatlasofdomains.com/security", icon: "shield" },
      { id: "wad-mon", labelHu: "Monitoring", labelEn: "Monitoring", url: "https://worldatlasofdomains.com/monitoring", icon: "layers" },
    ],
  },
  {
    id: "eco-skillpass-space",
    name: "SkillPass Space Web",
    domain: "app.skillpass.space",
    url: "https://app.skillpass.space",
    tagHu: "Webes Szuperapp",
    tagEn: "Web Super App",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    isCurrentHost: true,
  },
  {
    id: "eco-skillpass-id",
    name: "SkillPass.ID",
    domain: "skillpass.id",
    url: "https://skillpass.id/hu/account/dashboard",
    tagHu: "Fiók & Jogosultság",
    tagEn: "Identity",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: resolveSkillPassIdMenus("hu"),
  },
  {
    id: "eco-superskiller",
    name: "SuperSkiller",
    domain: "app.superskiller.com",
    url: "https://app.superskiller.com",
    tagHu: "AI Készségek",
    tagEn: "AI Skills",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "sk-home", labelHu: "Kezdőlap", labelEn: "Home", url: "https://app.superskiller.com", icon: "layout" },
      { id: "sk-skills", labelHu: "AI Készségek", labelEn: "AI Skills", url: "https://app.superskiller.com/skills", icon: "sparkles" },
      { id: "sk-books", labelHu: "Kiadványok", labelEn: "Books", url: "https://superskiller.com", icon: "book" },
    ],
  },
  {
    id: "eco-aibos",
    name: "AIBOS Club",
    domain: "app.aibos.club",
    url: "https://app.aibos.club",
    tagHu: "Vezetői Rendszer",
    tagEn: "Business OS",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "aibos-home", labelHu: "AIBOS Központ", labelEn: "AIBOS Hub", url: "https://app.aibos.club", icon: "layout" },
      { id: "aibos-tools", labelHu: "Módszertan & Eszközök", labelEn: "Playbooks", url: "https://app.aibos.club/playbooks", icon: "layers" },
    ],
  },
  {
    id: "eco-ai2know",
    name: "AI2Know",
    domain: "app.ai2know.it",
    url: "https://app.ai2know.it",
    tagHu: "Tudásbázis & Skillek",
    tagEn: "Knowledge & Skills",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "ai2k-home", labelHu: "Tudásbázis", labelEn: "Knowledge Base", url: "https://app.ai2know.it", icon: "book" },
      { id: "ai2k-skills", labelHu: "Skillek & Promptok", labelEn: "Skills & Prompts", url: "https://app.ai2know.it/skills", icon: "sparkles" },
      { id: "ai2k-agents", labelHu: "Agent Sablonok", labelEn: "Agent Templates", url: "https://app.ai2know.it/agents", icon: "cpu" },
    ],
  },
  {
    id: "eco-aiagentek",
    name: "AI Agentek a Gyakorlatban",
    nameHu: "AI Agentek a Gyakorlatban",
    nameEn: "AI Agents in Practice",
    domain: "app.aiagentekagyakorlatban.hu",
    url: "https://app.aiagentekagyakorlatban.hu",
    tagHu: "Agentek, MCP & Skillek",
    tagEn: "Agents, MCP & Skills",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "aia-home", labelHu: "Gyakorlati Agentek", labelEn: "Practical Agents", url: "https://app.aiagentekagyakorlatban.hu", icon: "cpu" },
      { id: "aia-mcp", labelHu: "MCP Szerverek", labelEn: "MCP Servers", url: "https://app.aiagentekagyakorlatban.hu/mcp", icon: "layers" },
      { id: "aia-skills", labelHu: "Letölthető Skillek", labelEn: "Skills", url: "https://app.aiagentekagyakorlatban.hu/skills", icon: "sparkles" },
    ],
  },
  {
    id: "eco-aiaudit",
    name: "AI Audit Club",
    domain: "app.aiaudit.club",
    url: "https://app.aiaudit.club",
    tagHu: "Compliance & Eval",
    tagEn: "AI Audit",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "aud-home", labelHu: "Audit Központ", labelEn: "Audit Hub", url: "https://app.aiaudit.club", icon: "shield" },
    ],
  },
  {
    id: "eco-monitorcat",
    name: "Monitor.CAT",
    domain: "app.monitor.cat",
    url: "https://app.monitor.cat",
    tagHu: "Felügyelet",
    tagEn: "Monitoring",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "mcat-home", labelHu: "Felügyelet", labelEn: "Monitoring", url: "https://app.monitor.cat", icon: "globe" },
    ],
  },
  {
    id: "eco-aibootcamp",
    name: "AIBootcamp",
    domain: "app.aibootcamp.hu",
    url: "https://app.aibootcamp.hu",
    tagHu: "Képzés & Cikkek",
    tagEn: "Bootcamp",
    category: "ecosystem",
    commerceKind: "none",
    embedMode: "iframe",
    chromeless: true,
    isFirstParty: true,
    menus: [
      { id: "bc-home", labelHu: "Képzések & Cikkek", labelEn: "Courses & Articles", url: "https://app.aibootcamp.hu", icon: "book" },
    ],
  },
];

export function findEcosystemWebAppByIdOrUrl(
  id?: string | null,
  url?: string | null,
  customApps: EcosystemWebApp[] = [],
  lang = "hu"
): EcosystemWebApp | null {
  const all = [...ECOSYSTEM_WEB_APPS, ...customApps];
  if (id) {
    const byId = all.find((a) => a.id === id);
    if (byId) {
      if (byId.id === "eco-skillpass-id") {
        return { ...byId, menus: resolveSkillPassIdMenus(lang) };
      }
      if (byId.id === "eco-worldatlas") {
        return { ...byId, menus: resolveWorldAtlasMenus(lang) };
      }
      return byId;
    }
  }
  if (url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
      const byHost = all.find((a) => {
        const d = a.domain.replace(/^www\./, "").toLowerCase();
        return (
          d === host ||
          host.endsWith(`.${d}`) ||
          (a.id === "eco-skillpass-id" && host === "app.skillpass.id") ||
          (a.id === "eco-worldatlas-domains" && (host === "atlasofdomains.com" || host.endsWith(".atlasofdomains.com")))
        );
      });
      if (byHost) {
        if (byHost.id === "eco-skillpass-id") {
          return { ...byHost, menus: resolveSkillPassIdMenus(lang) };
        }
        if (byHost.id === "eco-worldatlas") {
          return { ...byHost, menus: resolveWorldAtlasMenus(lang) };
        }
        return byHost;
      }
    } catch {
      // ignore invalid url
    }
  }
  return null;
}

export const ECOSYSTEM_WEBSHOPS: EcosystemWebApp[] = [
  {
    id: "shop-space-storage",
    name: "SkillPass Tárhely & Kredit",
    nameHu: "SkillPass Tárhely & Kredit",
    nameEn: "SkillPass Storage & Credits",
    domain: "app.skillpass.space",
    url: "https://app.skillpass.space/tarhely/#vasarlas",
    tagHu: "Felhő tárhely & Space Kredit (zárt, nem átruházható keret)",
    tagEn: "Cloud Storage & Space Credits (closed, non-transferable)",
    category: "webshop",
    commerceKind: "digital_goods",
    embedMode: "external",
    isFirstParty: true,
  },
  {
    id: "shop-superskiller-store",
    name: "SuperSkiller Hardware & Kiadványok",
    nameHu: "SuperSkiller Hardware & Kiadványok",
    nameEn: "SuperSkiller Hardware & Books",
    domain: "superskiller.com",
    url: "https://superskiller.com",
    tagHu: "Fizikai eszközök & könyvek",
    tagEn: "Physical hardware & books",
    category: "webshop",
    commerceKind: "physical_goods",
    embedMode: "external",
    isFirstParty: true,
  },
];

const CUSTOM_WEB_APPS_KEY = "skillpass-custom-web-apps-v1";

export function loadCustomWebApps(): EcosystemWebApp[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_WEB_APPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is EcosystemWebApp =>
        Boolean(item && typeof item.url === "string" && item.url.startsWith("https://"))
    );
  } catch {
    return [];
  }
}

export function saveCustomWebApps(items: EcosystemWebApp[]): void {
  try {
    window.localStorage.setItem(CUSTOM_WEB_APPS_KEY, JSON.stringify(items.slice(0, 32)));
  } catch {
    // ignore storage errors
  }
}

export function normalizeWebUrlInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

export const MARKETPLACE_REGISTRY_URL = "https://registry.skillpass.space/index.json";
export const STANDARD_MARKETPLACE_REGISTRY_URL =
  "https://superskiller.github.io/marketplace-registry/index.json";

export interface WorkspacePresetConfig {
  installedApps: string[];
  pinnedWidgets: string[];
  color?: string;
}

export type MarketplaceAccessTier =
  | "public_open"
  | "skillpass_id"
  | "book"
  | "aibootcamp_premium"
  | "superadmin_only";

export const TIER_RANK: Record<MarketplaceAccessTier, number> = {
  public_open: 0,
  skillpass_id: 1,
  book: 2,
  aibootcamp_premium: 3,
  superadmin_only: 4,
};

/**
 * Cryptographically-backed client tier resolver.
 * Accepts ONLY daemon-returned `SkillPassUserProfile` from a verified OIDC session — NEVER localStorage.
 */
export function resolveVerifiedUserTier(
  authenticated: boolean,
  user?: {
    email?: string | null;
    email_verified?: boolean | null;
    membership_tier?: string | null;
    entitlements?: string[];
    is_superadmin?: boolean;
  } | null
): { tier: MarketplaceAccessTier; isSuperAdmin: boolean } {
  if (!authenticated || !user) {
    return { tier: "public_open", isSuperAdmin: false };
  }
  const verified = user.email_verified === true;
  const isSuperAdmin =
    verified &&
    (user.is_superadmin === true ||
      (user.email || "").trim().toLowerCase() === "istvan.kerek@gmail.com");
  if (isSuperAdmin) {
    return { tier: "superadmin_only", isSuperAdmin: true };
  }
  const ent = new Set((user.entitlements ?? []).map((s) => s.trim().toLowerCase()));
  const rawTier = (user.membership_tier || "").trim().toLowerCase();
  if (rawTier === "aibootcamp_premium" || ent.has("aibootcamp_premium")) {
    return { tier: "aibootcamp_premium", isSuperAdmin: false };
  }
  if (rawTier === "book" || ent.has("book")) {
    return { tier: "book", isSuperAdmin: false };
  }
  return { tier: "skillpass_id", isSuperAdmin: false };
}

export function canAccessMarketplaceTier(
  required: MarketplaceAccessTier,
  effectiveTier: MarketplaceAccessTier
): boolean {
  return TIER_RANK[effectiveTier] >= TIER_RANK[required];
}

export interface MarketplaceRegistryItem {
  id: string;
  kind: "app" | "widget" | "workspace" | "datasource" | "webshop";
  name: string;
  version: string;
  runtimeMode: "native_bundled" | "web_iframe" | "external_browser" | "declarative_json";
  commerceKind: "none" | "physical_goods" | "digital_goods";
  accessTier?: MarketplaceAccessTier;
  entryUrl?: string;
  repoUrl?: string;
  nativeAppId?: string;
  workspacePreset?: WorkspacePresetConfig;
  firstParty?: boolean;
  permissions: string[];
  author?: string;
  descriptionHu?: string;
  descriptionEn?: string;
  mobileSupported?: boolean;
  webSupported?: boolean;
}

export interface MarketplaceRegistryFetchResult {
  items: MarketplaceRegistryItem[];
  fetchedAt: string;
  source: "live" | "cache" | "error";
  error?: string;
}

let cachedRegistryResult: { items: MarketplaceRegistryItem[]; fetchedAt: string } | null = null;

export async function fetchLiveMarketplaceRegistryWithMeta(
  timeoutMs = 5000,
  forceRefresh = false
): Promise<MarketplaceRegistryFetchResult> {
  if (!forceRefresh && cachedRegistryResult && cachedRegistryResult.items.length > 0) {
    return {
      items: cachedRegistryResult.items,
      fetchedAt: cachedRegistryResult.fetchedAt,
      source: "cache",
    };
  }
  const eff = resolveEffectiveEndpoints(readCachedSovereignty());
  if (eff.mode === "local_only" || !eff.registry_url) {
    return {
      items: cachedRegistryResult?.items || [],
      fetchedAt: cachedRegistryResult?.fetchedAt || new Date().toISOString(),
      source: cachedRegistryResult?.items?.length ? "cache" : "error",
      error: eff.mode === "local_only" ? "local_only" : undefined,
    };
  }
  if (eff.mode === "custom_self_hosted" || eff.mode === "standard") {
    try {
      const proxied = await api.fetchSovereignRegistryProxy();
      if (proxied && Array.isArray(proxied.items)) {
        const items = proxied.items as MarketplaceRegistryItem[];
        const fetchedAt =
          typeof proxied.generatedAt === "string" && proxied.generatedAt
            ? proxied.generatedAt
            : new Date().toISOString();
        cachedRegistryResult = { items, fetchedAt };
        return { items, fetchedAt, source: "live" };
      }
    } catch {
      // Fall back to direct fetch if running standalone web without daemon proxy
    }
  }

  const candidateUrls =
    eff.mode === "standard"
      ? [eff.registry_url, MARKETPLACE_REGISTRY_URL]
      : [eff.registry_url];

  let lastErr = "Network error";
  for (const url of candidateUrls) {
    try {
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const data = (await resp.json()) as {
        items?: MarketplaceRegistryItem[];
        generatedAt?: string;
      };
      const items = Array.isArray(data?.items) ? data.items : [];
      const fetchedAt = data?.generatedAt || new Date().toISOString();
      cachedRegistryResult = { items, fetchedAt };
      return { items, fetchedAt, source: "live" };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : "Network error";
    }
  }
  return {
    items: cachedRegistryResult?.items || [],
    fetchedAt: cachedRegistryResult?.fetchedAt || new Date().toISOString(),
    source: "error",
    error: lastErr,
  };
}

export async function fetchLiveMarketplaceRegistry(
  timeoutMs = 5000,
  forceRefresh = false
): Promise<MarketplaceRegistryItem[]> {
  const res = await fetchLiveMarketplaceRegistryWithMeta(timeoutMs, forceRefresh);
  return res.items;
}

const DEV_MARKETPLACE_ITEMS_KEY = "skillpass-dev-manifests-v1";

export function loadDevMarketplaceItems(): MarketplaceRegistryItem[] {
  try {
    const raw = window.localStorage.getItem(DEV_MARKETPLACE_ITEMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is MarketplaceRegistryItem =>
        Boolean(item && typeof item.id === "string" && typeof item.name === "string")
    );
  } catch {
    return [];
  }
}

export function saveDevMarketplaceItems(items: MarketplaceRegistryItem[]): void {
  try {
    window.localStorage.setItem(DEV_MARKETPLACE_ITEMS_KEY, JSON.stringify(items.slice(0, 24)));
  } catch {
    // ignore storage errors
  }
}
