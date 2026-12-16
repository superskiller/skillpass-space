export function normalizeToLocalUri(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "local:///";
  if (/^[a-zA-Z0-9+.-]+:\/\//.test(trimmed)) return trimmed;
  // Windows UNC share: \\server\share\path -> local:////server/share/path
  if (trimmed.startsWith("\\\\")) {
    const posix = trimmed.replace(/\\/g, "/");
    return `local://${posix}`;
  }
  const normalized = trimmed.replace(/\\/g, "/");
  // Windows drive letter path: C:\Users\foo or D:/Work -> local:///C:/Users/foo
  if (/^[A-Za-z]:(?:\/|$)/.test(normalized)) {
    return `local:///${normalized}`;
  }
  return normalized.startsWith("/") ? `local://${normalized}` : `local:///${normalized}`;
}

export function uriToOsPath(uri: string): string {
  const clean = (uri || "").trim();
  if (!clean.startsWith("local://")) return clean;
  const withoutScheme = clean.slice("local://".length);
  if (/^\/[A-Za-z]:\//.test(withoutScheme)) {
    return withoutScheme.slice(1);
  }
  return withoutScheme || "/";
}

export function formatBytesShort(bytes?: number | null): string {
  if (bytes == null || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatEtaDuration(seconds?: number | null): string {
  if (seconds == null || seconds <= 0) return "< 1 s";
  if (seconds < 60) return `~${Math.round(seconds)} s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return secs > 0 ? `~${mins} min ${secs} s` : `~${mins} min`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `~${hrs} h ${remMin} min`;
}

export interface BreadcrumbCrumb {
  label: string;
  uri: string;
}

export function splitBreadcrumbs(uri: string): BreadcrumbCrumb[] {
  const clean = normalizeToLocalUri(uri);
  if (clean.startsWith("catalog://")) {
    const rest = clean.slice("catalog://".length).replace(/\/+$/, "");
    const parts = rest.split("/").filter(Boolean);
    const out: BreadcrumbCrumb[] = [];
    let acc = "catalog://";
    for (let i = 0; i < parts.length; i++) {
      acc += (i === 0 ? "" : "/") + parts[i];
      out.push({ label: parts[i], uri: acc });
    }
    return out;
  }
  const rest = clean.startsWith("local://") ? clean.slice("local://".length) : clean;
  const trimmed = rest.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!trimmed) return [{ label: "/", uri: "local:///" }];
  const parts = trimmed.split("/").filter(Boolean);
  const isWinDrive = /^[A-Za-z]:$/.test(parts[0] || "");
  const out: BreadcrumbCrumb[] = isWinDrive ? [] : [{ label: "/", uri: "local:///" }];
  let acc = "";
  for (let i = 0; i < parts.length; i++) {
    acc += "/" + parts[i];
    out.push({ label: parts[i], uri: `local://${acc}` });
  }
  return out;
}

export function matchesAcceptExtensions(
  fileName: string,
  isDir: boolean,
  acceptExtensions?: string[]
): boolean {
  if (isDir || !acceptExtensions || acceptExtensions.length === 0) return true;
  const lower = fileName.toLowerCase();
  return acceptExtensions.some((ext) => {
    const norm = ext.trim().toLowerCase().replace(/^\*/, "");
    if (!norm) return true;
    return lower.endsWith(norm.startsWith(".") ? norm : `.${norm}`);
  });
}

export function getParentLocalUri(uri: string): string {
  const clean = normalizeToLocalUri(uri);
  if (clean.startsWith("catalog://")) {
    const trimmed = clean.replace(/\/+$/, "");
    const parts = trimmed.slice("catalog://".length).split("/").filter(Boolean);
    if (parts.length <= 1) return `catalog://${parts[0] || ""}/`;
    return `catalog://${parts.slice(0, -1).join("/")}`;
  }
  const rest = clean.startsWith("local://") ? clean.slice("local://".length) : clean;
  const trimmed = rest.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "local:///";
  const isWinRoot = /^\/?[A-Za-z]:$/.test(trimmed);
  if (isWinRoot) {
    return trimmed.startsWith("/") ? `local://${trimmed}/` : `local:///${trimmed}/`;
  }
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) {
    return /^\/[A-Za-z]:/.test(trimmed)
      ? `local://${trimmed.slice(0, 3)}/`
      : "local:///";
  }
  const parent = trimmed.slice(0, idx);
  if (/^\/?[A-Za-z]:$/.test(parent)) {
    return parent.startsWith("/") ? `local://${parent}/` : `local:///${parent}/`;
  }
  return parent.startsWith("/") ? `local://${parent}` : `local:///${parent}`;
}

export interface BrowseFavoriteFolder {
  uri: string;
  label: string;
  machineId?: string;
  addedAt?: number;
}

const BROWSE_FAV_STORAGE_KEY = "skillpass-browse-favorites";
const FILEPASS_HOTLIST_KEY = "skillpass-hotlist";
const DEFAULT_SAVE_DIR_KEY = "skillpass-default-save-dir";

export function folderLabelFromUri(uri: string): string {
  const osPath = uriToOsPath(uri).replace(/[\\/]+$/, "");
  if (!osPath || osPath === "/") return "/";
  const parts = osPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || osPath;
}

export function loadBrowseFavorites(): BrowseFavoriteFolder[] {
  if (typeof window === "undefined") return [];
  const merged = new Map<string, BrowseFavoriteFolder>();
  for (const key of [BROWSE_FAV_STORAGE_KEY, FILEPASS_HOTLIST_KEY]) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const arr = JSON.parse(raw) as Array<Partial<BrowseFavoriteFolder>>;
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (!item?.uri) continue;
        const normUri = normalizeToLocalUri(String(item.uri));
        if (!merged.has(normUri)) {
          merged.set(normUri, {
            uri: normUri,
            label: String(item.label || "").trim() || folderLabelFromUri(normUri),
            machineId: item.machineId ? String(item.machineId) : undefined,
            addedAt: typeof item.addedAt === "number" ? item.addedAt : undefined,
          });
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return Array.from(merged.values());
}

export function saveBrowseFavorites(items: BrowseFavoriteFolder[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BROWSE_FAV_STORAGE_KEY, JSON.stringify(items.slice(0, 30)));
    window.localStorage.setItem(
      FILEPASS_HOTLIST_KEY,
      JSON.stringify(items.slice(0, 20).map((f) => ({ uri: f.uri, label: f.label })))
    );
  } catch {
    // ignore quota errors
  }
}

export function toggleBrowseFavorite(
  uri: string,
  label?: string,
  machineId?: string
): { items: BrowseFavoriteFolder[]; added: boolean } {
  const normUri = normalizeToLocalUri(uri);
  const current = loadBrowseFavorites();
  const exists = current.some((f) => f.uri === normUri);
  const next = exists
    ? current.filter((f) => f.uri !== normUri)
    : [
        {
          uri: normUri,
          label: (label || "").trim() || folderLabelFromUri(normUri),
          machineId,
          addedAt: Date.now(),
        },
        ...current,
      ].slice(0, 30);
  saveBrowseFavorites(next);
  return { items: next, added: !exists };
}

export function loadDefaultSaveDir(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DEFAULT_SAVE_DIR_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveDefaultSaveDir(uri: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!uri || !uri.trim()) {
      window.localStorage.removeItem(DEFAULT_SAVE_DIR_KEY);
    } else {
      window.localStorage.setItem(DEFAULT_SAVE_DIR_KEY, normalizeToLocalUri(uri));
    }
  } catch {
    // ignore storage errors
  }
}
