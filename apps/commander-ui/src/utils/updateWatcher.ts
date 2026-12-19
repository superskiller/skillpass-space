import { useEffect, useRef } from "react";
import { api } from "../api/client";
import type { UpdateStatusDto } from "../types/api";
import { readCachedSovereignty } from "./sovereignty";
import { shouldTriggerActiveUpdateCheck } from "./updateCheckPolicy";

export { shouldTriggerActiveUpdateCheck };

const ANNOUNCED_STORAGE_KEY = "skillpass_announced_update_ver";

export interface UseUpdateWatcherOptions {
  enabled: boolean;
  onStatus: (status: UpdateStatusDto) => void;
  onNewVersionFound?: (latestVersion: string) => void;
}

export function useUpdateWatcher({
  enabled,
  onStatus,
  onNewVersionFound,
}: UseUpdateWatcherOptions): void {
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onNewVersionRef = useRef(onNewVersionFound);
  onNewVersionRef.current = onNewVersionFound;
  const lastActiveCheckRef = useRef(0);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;

    const applyStatus = (st: UpdateStatusDto | null) => {
      if (disposed || !st) return;
      onStatusRef.current(st);
      if (st.update_available && st.latest_version) {
        let alreadyAnnounced = "";
        try {
          alreadyAnnounced = window.sessionStorage.getItem(ANNOUNCED_STORAGE_KEY) || "";
        } catch {
          // ignore storage access errors
        }
        if (alreadyAnnounced !== st.latest_version) {
          try {
            window.sessionStorage.setItem(ANNOUNCED_STORAGE_KEY, st.latest_version);
          } catch {
            // ignore storage access errors
          }
          onNewVersionRef.current?.(st.latest_version);
        }
      }
    };

    const runCheckIfNeeded = async (minStaleMs: number, forceBypassCooldown = false) => {
      if (disposed || inFlightRef.current) return;
      const sovMode = readCachedSovereignty().mode;
      if (sovMode === "local_only") return;
      const now = Date.now();
      if (!forceBypassCooldown && now - lastActiveCheckRef.current < 60_000) return;

      inFlightRef.current = true;
      try {
        const cur = await api.updatesStatus().catch(() => null);
        if (cur) applyStatus(cur);
        if (
          forceBypassCooldown ||
          shouldTriggerActiveUpdateCheck(cur, Date.now(), minStaleMs, sovMode)
        ) {
          lastActiveCheckRef.current = Date.now();
          const fresh = await api.checkUpdates().catch(() => null);
          if (fresh) applyStatus(fresh);
        }
      } finally {
        inFlightRef.current = false;
      }
    };

    // Fast status hydration on mount
    void api
      .updatesStatus()
      .then((st) => applyStatus(st))
      .catch(() => {});

    // Verify shortly after mount if cache is missing/stale/errored
    const startupTimer = window.setTimeout(() => {
      void runCheckIfNeeded(120_000);
    }, 4_000);

    // Continuous background poll every 5 minutes (daemon also polls continuously)
    const intervalId = window.setInterval(() => {
      if (document.hidden) return;
      void runCheckIfNeeded(600_000);
    }, 300_000);

    const onFocus = () => {
      void runCheckIfNeeded(600_000);
    };
    const onVisibility = () => {
      if (!document.hidden) void runCheckIfNeeded(600_000);
    };
    const onOnline = () => {
      void runCheckIfNeeded(0, true);
    };
    const onSovereigntyChanged = () => {
      void runCheckIfNeeded(0, true);
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("skillpass-sovereignty-changed", onSovereigntyChanged);

    return () => {
      disposed = true;
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("skillpass-sovereignty-changed", onSovereigntyChanged);
    };
  }, [enabled]);
}
