import type { UpdateStatusDto } from "../types/api";

export function shouldTriggerActiveUpdateCheck(
  status: UpdateStatusDto | null,
  nowMs: number,
  minStaleMs: number,
  sovereigntyMode?: string
): boolean {
  if (sovereigntyMode === "local_only") return false;
  if (!status) return true;
  if (status.repo === "local_only" || status.repo === "custom_disabled") return false;
  if (status.checking) return false;
  if (!status.last_checked_ms || status.last_checked_ms <= 0) return true;
  if (status.last_error) return nowMs - status.last_checked_ms >= Math.min(minStaleMs, 60_000);
  const lastOk =
    status.last_success_ms && status.last_success_ms > 0
      ? status.last_success_ms
      : status.last_checked_ms;
  return nowMs - lastOk >= minStaleMs;
}

export interface MonotonicUpdateProgressLike {
  active: boolean;
  phase: string;
  version?: string | null;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
}

export function clampMonotonicUpdateProgress<T extends MonotonicUpdateProgressLike>(
  prev: T | null,
  next: T
): T {
  if (!next.active || next.phase === "idle" || next.phase === "error") {
    return next;
  }
  if (!prev || !prev.active) {
    return next;
  }
  if (prev.version && next.version && prev.version !== next.version) {
    return next;
  }
  return {
    ...next,
    downloaded_bytes: Math.max(prev.downloaded_bytes || 0, next.downloaded_bytes || 0),
    total_bytes: Math.max(prev.total_bytes || 0, next.total_bytes || 0),
    percent: Math.min(100, Math.max(prev.percent || 0, next.percent || 0)),
  };
}

export interface TransferProgressLike {
  id: string;
  status: string;
  bytes_done: number;
  total_bytes: number;
}

export function clampMonotonicTransferBytes(
  prevJob: TransferProgressLike | undefined,
  nextJob: TransferProgressLike
): { bytes_done: number; monotonic_pct: number } {
  const rawPct =
    nextJob.total_bytes > 0
      ? Math.min(100, Math.round((nextJob.bytes_done / nextJob.total_bytes) * 100))
      : 0;
  if (!prevJob || prevJob.id !== nextJob.id || prevJob.status !== "running" || nextJob.status !== "running") {
    return { bytes_done: nextJob.bytes_done, monotonic_pct: rawPct };
  }
  const prevPct =
    prevJob.total_bytes > 0
      ? Math.min(100, Math.round((prevJob.bytes_done / prevJob.total_bytes) * 100))
      : 0;
  return {
    bytes_done: Math.max(prevJob.bytes_done || 0, nextJob.bytes_done || 0),
    monotonic_pct: Math.min(100, Math.max(prevPct, rawPct)),
  };
}
