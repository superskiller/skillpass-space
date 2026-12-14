export interface TransferEtaInput {
  status: string;
  total_bytes: number;
  bytes_done: number;
  speed_bps: number;
  created_at_ms?: number;
}

/**
 * Estimates remaining transfer time in seconds using smoothed throughput
 * (blending instantaneous speed_bps and overall job average after 2s elapsed).
 */
export function estimateTransferEtaSeconds(
  job: TransferEtaInput,
  nowMs: number = Date.now()
): number | null {
  if (
    (job.status !== "running" && job.status !== "queued") ||
    job.total_bytes <= 0 ||
    job.bytes_done >= job.total_bytes
  ) {
    return null;
  }

  const remainingBytes = job.total_bytes - job.bytes_done;
  const elapsedSec =
    job.created_at_ms && nowMs > job.created_at_ms
      ? (nowMs - job.created_at_ms) / 1000
      : 0;
  const avgBps = job.bytes_done > 0 && elapsedSec >= 2 ? job.bytes_done / elapsedSec : 0;

  let effectiveBps = 0;
  if (job.speed_bps > 0 && avgBps > 0) {
    effectiveBps = job.speed_bps * 0.65 + avgBps * 0.35;
  } else if (job.speed_bps > 0) {
    effectiveBps = job.speed_bps;
  } else if (avgBps > 0) {
    effectiveBps = avgBps;
  } else {
    return null;
  }

  if (effectiveBps <= 0 || !Number.isFinite(effectiveBps)) {
    return null;
  }
  return Math.max(1, Math.round(remainingBytes / effectiveBps));
}

/**
 * Formats estimated remaining seconds with app i18n helpers.
 */
export function formatTransferEta(
  seconds: number | null,
  tr: (hu: string, en: string) => string,
  trf: (hu: string, en: string, args: Array<string | number>) => string
): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  if (seconds < 5) {
    return tr("< 5 mp", "< 5s");
  }
  if (seconds < 60) {
    return trf("~{0} mp", "~{0}s", [seconds]);
  }
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins >= 10 || secs === 0) {
      return trf("~{0} perc", "~{0} min", [mins]);
    }
    return trf("~{0} p {1} mp", "~{0}m {1}s", [mins, secs]);
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (mins === 0) {
    return trf("~{0} óra", "~{0}h", [hrs]);
  }
  return trf("~{0} ó {1} p", "~{0}h {1}m", [hrs, mins]);
}
