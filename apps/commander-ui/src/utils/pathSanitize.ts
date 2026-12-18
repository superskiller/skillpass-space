/**
 * OS-aware local URI detection and cross-OS synced path sanitization.
 * Prevents macOS `/Users/...` workspace paths from failing with
 * "Directory does not exist" on Windows, and vice versa.
 */

export function isWindowsBrowserHost(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
  return /Win/i.test(plat);
}

export function isMacBrowserHost(): boolean {
  if (typeof navigator === "undefined") return false;
  const plat = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
  return /Mac/i.test(plat) && !/iPhone|iPad|iPod/i.test(plat);
}

export function detectHostIsWindows(
  volumes: ReadonlyArray<{ uri?: string | null }>
): boolean {
  if (volumes.some((v) => /^local:\/\/\/?[A-Za-z]:(?:\/|$)/.test((v?.uri || "").trim()))) {
    return true;
  }
  if (volumes.length === 0) {
    return isWindowsBrowserHost();
  }
  return false;
}

export function isForeignOsLocalUri(
  uri: string | null | undefined,
  hostIsWindows: boolean
): boolean {
  const clean = (uri || "").trim();
  if (!clean.startsWith("local://")) return false;
  if (hostIsWindows) {
    return (
      clean.startsWith("local:///Users/") ||
      clean === "local:///Users" ||
      clean.startsWith("local:///home/") ||
      clean === "local:///home" ||
      clean.startsWith("local:///Volumes/") ||
      clean.startsWith("local:///Applications/") ||
      clean.startsWith("local:///storage/emulated/")
    );
  }
  return /^local:\/\/\/?[A-Za-z]:(?:\/|$)/.test(clean);
}

export function sanitizeSyncedLocalUriForHost(
  uri: string | null | undefined,
  fallbackHome: string,
  fallbackSync: string,
  hostIsWindows: boolean
): string {
  const clean = (uri || "").trim();
  if (!clean) return fallbackHome || "local:///";
  if (!clean.startsWith("local://")) return clean;
  if (!isForeignOsLocalUri(clean, hostIsWindows)) return clean;

  if (/(?:^|\/)FilePass(?:\/|$)/.test(clean)) {
    return fallbackSync || fallbackHome || "local:///";
  }
  return fallbackHome || "local:///";
}

/** Normalizes mixed `/` and `\` slashes on Windows drive paths for clean UI display. */
export function formatDisplayPath(raw: string | null | undefined): string {
  const text = (raw || "").trim();
  if (!text) return "";
  if (/^[A-Za-z]:[\\/]/.test(text) || /^\\\\/.test(text)) {
    return text.replace(/\//g, "\\").replace(/\\{2,}/g, (_m, offset) => (offset === 0 ? "\\\\" : "\\"));
  }
  return text;
}
