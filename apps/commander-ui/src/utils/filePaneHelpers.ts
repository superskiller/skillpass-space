import type { FileEntry } from "../types/api";

export type FileSortField = "name" | "ext" | "size" | "modified" | "status";
export type FileSortDir = "asc" | "desc";
export type FileSizePreset = "any" | "lt1m" | "1m_10m" | "10m_100m" | "gt100m";
export type FileDatePreset = "any" | "today" | "7d" | "30d" | "1y";
export type FileKindFilter = "all" | "files" | "dirs";

export interface FilePaneFilterCriteria {
  text: string;
  kind: FileKindFilter;
  ext: string;
  sizePreset: FileSizePreset;
  datePreset: FileDatePreset;
}

export const DEFAULT_FILE_PANE_FILTER: FilePaneFilterCriteria = {
  text: "",
  kind: "all",
  ext: "",
  sizePreset: "any",
  datePreset: "any",
};

const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Click same column -> reverse direction.
 * Click `size` or `modified` from another column -> default `desc` (largest / newest first).
 * Click `name`, `ext`, or `status` from another column -> default `asc`.
 */
export function toggleSortState(
  currentField: FileSortField,
  currentDir: FileSortDir,
  clickedField: FileSortField
): { field: FileSortField; dir: FileSortDir } {
  if (currentField === clickedField) {
    return {
      field: clickedField,
      dir: currentDir === "asc" ? "desc" : "asc",
    };
  }
  const defaultDir: FileSortDir =
    clickedField === "size" || clickedField === "modified" ? "desc" : "asc";
  return { field: clickedField, dir: defaultDir };
}

function statusRank(entry: FileEntry): number {
  const shareBoost = entry.badges?.share_mode ? 100 : 0;
  const copyCount = entry.badges?.copy_count ?? 0;
  const aiBoost = entry.badges?.has_ai_md ? 2 : 0;
  const par2Boost = entry.badges?.has_par2 ? 1 : 0;
  return shareBoost + copyCount * 10 + aiBoost + par2Boost;
}

function compareName(a: FileEntry, b: FileEntry): number {
  return a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

/**
 * Sorts entries while keeping directories grouped above files (Total Commander / Finder convention).
 * When sorting directories by `size`, uses calculated `dirSizes` bytes when available.
 */
export function sortFileEntries(
  entries: FileEntry[],
  field: FileSortField,
  dir: FileSortDir,
  dirSizes?: Record<string, { bytes: number; loading?: boolean }>
): FileEntry[] {
  const mult = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) {
      return a.is_dir ? -1 : 1;
    }
    if (a.is_dir && b.is_dir) {
      if (field === "modified") {
        const diff = (a.modified_ms || 0) - (b.modified_ms || 0);
        if (diff !== 0) return diff * mult;
      } else if (field === "size" && dirSizes) {
        const sa = dirSizes[a.uri]?.bytes ?? -1;
        const sb = dirSizes[b.uri]?.bytes ?? -1;
        if (sa !== sb) return (sa - sb) * mult;
      } else if (field === "status") {
        const diff = statusRank(a) - statusRank(b);
        if (diff !== 0) return diff * mult;
      } else if (field === "name") {
        return compareName(a, b) * mult;
      }
      return compareName(a, b);
    }

    let diff = 0;
    switch (field) {
      case "name":
        diff = compareName(a, b);
        break;
      case "ext":
        diff = (a.extension || "").localeCompare(b.extension || "", undefined, {
          sensitivity: "base",
        });
        break;
      case "size":
        diff = (a.size || 0) - (b.size || 0);
        break;
      case "modified":
        diff = (a.modified_ms || 0) - (b.modified_ms || 0);
        break;
      case "status":
        diff = statusRank(a) - statusRank(b);
        break;
    }
    if (diff !== 0) return diff * mult;
    return compareName(a, b);
  });
}

function parseExtFilter(rawExt: string): Set<string> {
  const out = new Set<string>();
  for (const part of rawExt.split(/[,;\s]+/)) {
    const clean = part.trim().replace(/^\./, "").toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

export function countActiveFilters(criteria: FilePaneFilterCriteria): number {
  let n = 0;
  if (criteria.kind !== "all") n += 1;
  if (criteria.ext.trim()) n += 1;
  if (criteria.sizePreset !== "any") n += 1;
  if (criteria.datePreset !== "any") n += 1;
  return n;
}

export function filterFileEntries(
  entries: FileEntry[],
  criteria: FilePaneFilterCriteria,
  nowMs: number = Date.now()
): FileEntry[] {
  const rawText = criteria.text.trim();
  const extSet = parseExtFilter(criteria.ext);
  let regex: RegExp | null = null;
  if (rawText.startsWith("/") && rawText.length > 1) {
    const pattern =
      rawText.endsWith("/") && rawText.length > 2
        ? rawText.slice(1, -1)
        : rawText.slice(1);
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      regex = null;
    }
  }
  const needle = regex ? "" : rawText.toLowerCase();

  let minDateMs = 0;
  switch (criteria.datePreset) {
    case "today":
      minDateMs = nowMs - DAY_MS;
      break;
    case "7d":
      minDateMs = nowMs - 7 * DAY_MS;
      break;
    case "30d":
      minDateMs = nowMs - 30 * DAY_MS;
      break;
    case "1y":
      minDateMs = nowMs - 365 * DAY_MS;
      break;
    default:
      minDateMs = 0;
  }

  return entries.filter((entry) => {
    if (criteria.kind === "files" && entry.is_dir) return false;
    if (criteria.kind === "dirs" && !entry.is_dir) return false;

    if (regex) {
      if (!regex.test(entry.name)) return false;
    } else if (needle) {
      if (!entry.name.toLowerCase().includes(needle)) return false;
    }

    if (extSet.size > 0) {
      if (entry.is_dir) return false;
      const eExt = (entry.extension || "").replace(/^\./, "").toLowerCase();
      if (!extSet.has(eExt)) return false;
    }

    if (criteria.sizePreset !== "any") {
      if (entry.is_dir) return false;
      const s = entry.size || 0;
      if (criteria.sizePreset === "lt1m" && s >= MB) return false;
      if (criteria.sizePreset === "1m_10m" && (s < MB || s > 10 * MB)) return false;
      if (criteria.sizePreset === "10m_100m" && (s < 10 * MB || s > 100 * MB)) return false;
      if (criteria.sizePreset === "gt100m" && s <= 100 * MB) return false;
    }

    if (minDateMs > 0) {
      if (!entry.modified_ms || entry.modified_ms < minDateMs) return false;
    }

    return true;
  });
}

export function summarizeExtensions(
  entries: FileEntry[],
  limit = 8
): Array<{ ext: string; count: number }> {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (e.is_dir) continue;
    const ext = (e.extension || "").replace(/^\./, "").toLowerCase();
    if (!ext) continue;
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([ext, count]) => ({ ext, count }))
    .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext))
    .slice(0, limit);
}

export interface PaneClientRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function resolveDropClientCoords(
  position: { x: number; y: number },
  viewport: { width: number; height: number },
  dpr: number,
  isWindows: boolean
): { x: number; y: number } {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (isWindows) {
    // wry webview2 uses Win32 ScreenToClient (physical pixels).
    return { x: position.x / safeDpr, y: position.y / safeDpr };
  }
  // wry wkwebview (macOS) & webkitgtk (Linux) emit logical CSS points.
  // Forward-compat guard only if a future wry emits physical coords exceeding viewport.
  if (safeDpr > 1 && (position.x > viewport.width + 4 || position.y > viewport.height + 4)) {
    return { x: position.x / safeDpr, y: position.y / safeDpr };
  }
  return { x: position.x, y: position.y };
}

export function resolveDropPaneFromPosition(opts: {
  position: { x: number; y: number } | undefined | null;
  panes: { left?: PaneClientRect | null; right?: PaneClientRect | null };
  viewport: { width: number; height: number };
  dpr: number;
  isWindows: boolean;
}): "left" | "right" | null {
  const { position, panes, viewport, dpr, isWindows } = opts;
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    return null;
  }
  const { x: cx, y: cy } = resolveDropClientCoords(position, viewport, dpr, isWindows);
  const inRect = (r: PaneClientRect | null | undefined) =>
    Boolean(r && r.right > r.left && r.bottom > r.top && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);

  if (inRect(panes.left)) return "left";
  if (inRect(panes.right)) return "right";

  // Smooth divider-gap snap when hovering the narrow split border between panes
  const L = panes.left;
  const R = panes.right;
  if (L && R && L.right > L.left && R.right > R.left) {
    const minTop = Math.min(L.top, R.top);
    const maxBottom = Math.max(L.bottom, R.bottom);
    const minLeft = Math.min(L.left, R.left);
    const maxRight = Math.max(L.right, R.right);
    // Horizontal split gap (side-by-side panes)
    if (cy >= minTop && cy <= maxBottom && cx > L.right && cx < R.left) {
      return cx < (L.right + R.left) / 2 ? "left" : "right";
    }
    // Vertical split gap (stacked panes)
    if (cx >= minLeft && cx <= maxRight && cy > L.bottom && cy < R.top) {
      return cy < (L.bottom + R.top) / 2 ? "left" : "right";
    }
  }
  return null;
}
