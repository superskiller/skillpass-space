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
