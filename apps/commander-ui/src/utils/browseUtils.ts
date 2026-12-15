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
