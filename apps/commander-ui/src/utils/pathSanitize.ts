/**
 * OS-aware local URI detection and cross-OS synced path sanitization.
 * Prevents macOS `/Users/...` workspace paths from failing with
 * "Directory does not exist" on Windows, and vice versa.
 */

export function detectHostIsWindows(
  volumes: ReadonlyArray<{ uri?: string | null }>
): boolean {
  return volumes.some((v) =>
    /^local:\/\/\/[A-Za-z]:\//.test((v?.uri || "").trim())
  );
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
  return /^local:\/\/\/[A-Za-z]:(?:\/|$)/.test(clean);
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
