/**
 * Unified Undo/Redo & App Navigation History + Google-Drive-style Per-Account Auto-Draft store.
 */

export interface AppNavHistoryEntry {
  id: string;
  appId: string;
  label: string;
  webUrl?: string;
  webAppId?: string;
  ts: number;
}

export interface DraftEditEntry {
  id: string;
  key: string;
  label: string;
  prevValue: unknown;
  nextValue: unknown;
  ts: number;
}

export interface UnifiedHistoryState {
  navEntries: AppNavHistoryEntry[];
  navIndex: number;
  undoDrafts: DraftEditEntry[];
  redoDrafts: DraftEditEntry[];
}

const MAX_NAV_HISTORY = 32;
const MAX_DRAFT_STACK = 40;

export function createInitialHistory(entry?: AppNavHistoryEntry): UnifiedHistoryState {
  return {
    navEntries: entry ? [entry] : [],
    navIndex: entry ? 0 : -1,
    undoDrafts: [],
    redoDrafts: [],
  };
}

export function pushNavHistory(
  state: UnifiedHistoryState,
  entry: Omit<AppNavHistoryEntry, "id" | "ts"> & { id?: string; ts?: number }
): UnifiedHistoryState {
  const cur = state.navEntries[state.navIndex];
  if (
    cur &&
    cur.appId === entry.appId &&
    (cur.webUrl || "") === (entry.webUrl || "") &&
    (cur.webAppId || "") === (entry.webAppId || "")
  ) {
    return state;
  }
  const full: AppNavHistoryEntry = {
    id: entry.id || `nav-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    appId: entry.appId,
    label: entry.label,
    webUrl: entry.webUrl,
    webAppId: entry.webAppId,
    ts: entry.ts ?? Date.now(),
  };
  const base = state.navEntries.slice(0, state.navIndex + 1);
  base.push(full);
  const trimmed = base.length > MAX_NAV_HISTORY ? base.slice(base.length - MAX_NAV_HISTORY) : base;
  return {
    ...state,
    navEntries: trimmed,
    navIndex: trimmed.length - 1,
  };
}

export function pushDraftEdit(
  state: UnifiedHistoryState,
  edit: Omit<DraftEditEntry, "id" | "ts"> & { id?: string; ts?: number }
): UnifiedHistoryState {
  const full: DraftEditEntry = {
    id: edit.id || `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    key: edit.key,
    label: edit.label,
    prevValue: edit.prevValue,
    nextValue: edit.nextValue,
    ts: edit.ts ?? Date.now(),
  };
  const nextUndo = [...state.undoDrafts, full];
  const trimmed =
    nextUndo.length > MAX_DRAFT_STACK
      ? nextUndo.slice(nextUndo.length - MAX_DRAFT_STACK)
      : nextUndo;
  return {
    ...state,
    undoDrafts: trimmed,
    redoDrafts: [],
  };
}

export type HistoryStepResult =
  | { kind: "none"; state: UnifiedHistoryState }
  | { kind: "draft"; state: UnifiedHistoryState; edit: DraftEditEntry; applyValue: unknown }
  | { kind: "nav"; state: UnifiedHistoryState; entry: AppNavHistoryEntry };

/**
 * Undo last draft/setting change if one exists; otherwise navigate back to previous opened app/page.
 */
export function stepHistoryBack(state: UnifiedHistoryState): HistoryStepResult {
  if (state.undoDrafts.length > 0) {
    const edit = state.undoDrafts[state.undoDrafts.length - 1];
    return {
      kind: "draft",
      edit,
      applyValue: edit.prevValue,
      state: {
        ...state,
        undoDrafts: state.undoDrafts.slice(0, -1),
        redoDrafts: [...state.redoDrafts, edit],
      },
    };
  }
  if (state.navIndex > 0) {
    const nextIdx = state.navIndex - 1;
    return {
      kind: "nav",
      entry: state.navEntries[nextIdx],
      state: {
        ...state,
        navIndex: nextIdx,
      },
    };
  }
  return { kind: "none", state };
}

/**
 * Redo last undone draft/setting change if one exists; otherwise navigate forward to next opened app/page.
 */
export function stepHistoryForward(state: UnifiedHistoryState): HistoryStepResult {
  if (state.redoDrafts.length > 0) {
    const edit = state.redoDrafts[state.redoDrafts.length - 1];
    return {
      kind: "draft",
      edit,
      applyValue: edit.nextValue,
      state: {
        ...state,
        redoDrafts: state.redoDrafts.slice(0, -1),
        undoDrafts: [...state.undoDrafts, edit],
      },
    };
  }
  if (state.navIndex >= 0 && state.navIndex < state.navEntries.length - 1) {
    const nextIdx = state.navIndex + 1;
    return {
      kind: "nav",
      entry: state.navEntries[nextIdx],
      state: {
        ...state,
        navIndex: nextIdx,
      },
    };
  }
  return { kind: "none", state };
}

export function canStepBack(state: UnifiedHistoryState): boolean {
  return state.undoDrafts.length > 0 || state.navIndex > 0;
}

export function canStepForward(state: UnifiedHistoryState): boolean {
  return (
    state.redoDrafts.length > 0 ||
    (state.navIndex >= 0 && state.navIndex < state.navEntries.length - 1)
  );
}

/** Core modules that cannot be uninstalled from SkillPass Space Shell. */
export const CORE_UNREMOVABLE_MODULES = new Set<string>(["dashboard", "filepass", "webpass"]);

/**
 * Resolves whether a *Pass module is considered installed on the machine.
 * Core modules (dashboard, filepass, webpass) are always installed.
 */
export function isModuleInstalledOnMachine(
  moduleId: string,
  uninstalledIds: string[] | Set<string>
): boolean {
  if (CORE_UNREMOVABLE_MODULES.has(moduleId)) return true;
  if (uninstalledIds instanceof Set) return !uninstalledIds.has(moduleId);
  return !uninstalledIds.includes(moduleId);
}

function accountDraftStorageKey(accountSub: string | null | undefined, formKey: string): string {
  const cleanSub = (accountSub || "local").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  const cleanForm = formKey.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 64);
  return `skillpass.draft.v1.${cleanSub}.${cleanForm}`;
}

const SENSITIVE_DRAFT_KEY_RE =
  /api_?key|secret|token|password|passwd|mailgun|s3_|private_?key|bearer|credential/i;

export function stripSensitiveDraftFields<T>(input: T): T {
  if (input === null || typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.map((item) => stripSensitiveDraftFields(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_DRAFT_KEY_RE.test(k)) continue;
    out[k] = stripSensitiveDraftFields(v);
  }
  return out as T;
}

export function saveAccountAutoDraft<T>(
  accountSub: string | null | undefined,
  formKey: string,
  value: T,
  storage?: Pick<Storage, "setItem">
): { savedAtMs: number; key: string } {
  const key = accountDraftStorageKey(accountSub, formKey);
  const savedAtMs = Date.now();
  const safeValue = stripSensitiveDraftFields(value);
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (target) {
    try {
      target.setItem(key, JSON.stringify({ savedAtMs, value: safeValue }));
    } catch {
      // ignore storage quota errors
    }
  }
  return { savedAtMs, key };
}

export function readAccountAutoDraft<T>(
  accountSub: string | null | undefined,
  formKey: string,
  storage?: Pick<Storage, "getItem">
): { savedAtMs: number; value: T } | null {
  const key = accountDraftStorageKey(accountSub, formKey);
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) return null;
  try {
    const raw = target.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAtMs?: number; value?: T };
    if (parsed && typeof parsed.savedAtMs === "number" && "value" in parsed) {
      return { savedAtMs: parsed.savedAtMs, value: parsed.value as T };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearAccountAutoDraft(
  accountSub: string | null | undefined,
  formKey: string,
  storage?: Pick<Storage, "removeItem">
): void {
  const key = accountDraftStorageKey(accountSub, formKey);
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (target) {
    try {
      target.removeItem(key);
    } catch {
      // ignore
    }
  }
}
