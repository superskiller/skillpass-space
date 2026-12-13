/* Two-tier (L1 memory + L2 sessionStorage) Stale-While-Revalidate view cache
   so every *Pass module renders in < 16 ms without blocking on API calls. */

interface CacheEntry<T> {
  ts: number;
  data: T;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
const STORAGE_PREFIX = "sp_vc_";
const DEFAULT_MAX_AGE_MS = 10 * 60_000;

export function readViewCache<T>(key: string, maxAgeMs = DEFAULT_MAX_AGE_MS): T | null {
  const now = Date.now();
  const mem = memoryCache.get(key);
  if (mem) {
    if (now - mem.ts <= maxAgeMs) {
      return mem.data as T;
    }
    memoryCache.delete(key);
  }
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEntry<T>>;
    if (!parsed || parsed.data === undefined || typeof parsed.ts !== "number") {
      return null;
    }
    if (now - parsed.ts > maxAgeMs) {
      sessionStorage.removeItem(`${STORAGE_PREFIX}${key}`);
      return null;
    }
    memoryCache.set(key, { ts: parsed.ts, data: parsed.data });
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeViewCache<T>(key: string, data: T): void {
  const entry: CacheEntry<T> = { ts: Date.now(), data };
  memoryCache.set(key, entry);
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(entry));
  } catch {
    // ignore storage quota errors
  }
}

export function invalidateViewCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    if (typeof sessionStorage !== "undefined") {
      try {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(STORAGE_PREFIX)) sessionStorage.removeItem(k);
        }
      } catch {
        // ignore
      }
    }
    return;
  }
  for (const k of Array.from(memoryCache.keys())) {
    if (k.startsWith(prefix)) memoryCache.delete(k);
  }
  if (typeof sessionStorage !== "undefined") {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(`${STORAGE_PREFIX}${prefix}`)) sessionStorage.removeItem(k);
      }
    } catch {
      // ignore
    }
  }
}
