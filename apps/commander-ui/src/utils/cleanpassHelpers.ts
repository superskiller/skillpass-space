export interface RiskSummaryBucket {
  count: number;
  bytes: number;
}

export interface MinimalCleanPassItem {
  id: string;
  risk_level: string;
  size_bytes: number;
}

export function recomputeSummaryByRisk(
  items: MinimalCleanPassItem[]
): Record<string, RiskSummaryBucket> {
  const out: Record<string, RiskSummaryBucket> = {
    safe: { count: 0, bytes: 0 },
    dev: { count: 0, bytes: 0 },
    medium: { count: 0, bytes: 0 },
    high: { count: 0, bytes: 0 },
  };
  for (const it of items) {
    const key = it.risk_level in out ? it.risk_level : "high";
    out[key].count += 1;
    out[key].bytes += Number.isFinite(it.size_bytes) && it.size_bytes > 0 ? it.size_bytes : 0;
  }
  return out;
}

export type ExecOutcomeKind = "dry_run" | "moved_to_trash" | "freed_permanent";

export function classifyCleanPassOutcome(res: {
  dry_run?: boolean;
  delete_mode: string;
  reclaimed_bytes: number;
  moved_to_trash_bytes?: number;
  freed_immediately_bytes?: number;
  disk_before_bytes: number;
  disk_after_bytes: number;
}): {
  kind: ExecOutcomeKind;
  headlineBytes: number;
  showApfsSnapshotNote: boolean;
} {
  if (res.dry_run) {
    return {
      kind: "dry_run",
      headlineBytes: res.reclaimed_bytes,
      showApfsSnapshotNote: false,
    };
  }
  if (res.delete_mode !== "permanent") {
    return {
      kind: "moved_to_trash",
      headlineBytes: res.moved_to_trash_bytes ?? res.reclaimed_bytes,
      showApfsSnapshotNote: false,
    };
  }
  const freed = res.freed_immediately_bytes ?? res.reclaimed_bytes;
  return {
    kind: "freed_permanent",
    headlineBytes: freed,
    showApfsSnapshotNote: freed > 0 && res.disk_after_bytes <= res.disk_before_bytes,
  };
}
