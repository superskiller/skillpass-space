import type { PaneTab } from "../components/FilePane";
import { translatePair } from "../i18n/core";
import type { FileEntry, VolumeInfo } from "../types/api";

export interface PaneState {
  tabs: PaneTab[];
  activeTabId: string;
  entries: FileEntry[];
  parentUri?: string | null;
  loading: boolean;
  error?: string | null;
  cursor: number;
  selected: Set<string>;
  history: string[];
  historyIdx: number;
}

function safeUiLang(): string {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem("filepass2-lang") || "hu";
    }
  } catch {
    // ignore in Node/test contexts
  }
  return "hu";
}

export function emptyPane(initialUri: string, title: string): PaneState {
  return {
    tabs: [{ id: "tab-1", title, uri: initialUri }],
    activeTabId: "tab-1",
    entries: [],
    parentUri: null,
    loading: false,
    error: null,
    cursor: 0,
    selected: new Set(),
    history: [initialUri],
    historyIdx: 0,
  };
}

export function tabTitleFromUri(
  uri: string,
  volumes?: VolumeInfo[],
  langOverride?: string
): string {
  const clean = uri.replace(/\/+$/, "");
  if (volumes?.length) {
    const exact = volumes.find((v) => v.uri.replace(/\/+$/, "") === clean);
    if (exact) return exact.label;
  }
  if (clean === "local:///storage/emulated/0") {
    return translatePair(langOverride ?? safeUiLang(), "Belső tárhely", "Internal Storage");
  }
  const last = clean.split("/").pop() || clean;
  return last.length > 18 ? `${last.slice(0, 17)}…` : last || "/";
}

export function isArchiveUriOrName(uri: string): boolean {
  const low = uri.toLowerCase();
  return (
    low.endsWith(".zip") ||
    low.endsWith(".tar") ||
    low.endsWith(".tar.gz") ||
    low.endsWith(".tgz")
  );
}
