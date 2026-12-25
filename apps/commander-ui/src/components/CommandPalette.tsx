import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Command, CornerDownLeft, File, Folder, RefreshCw, Search, X } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { FastSearchHitDto } from "../types/api";

export interface PaletteCommand {
  id: string;
  title: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  commands: PaletteCommand[];
  onClose: () => void;
  onOpenFastSearchHit?: (hit: FastSearchHitDto) => void;
}

type SearchKind = "all" | "files" | "dirs";

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  commands,
  onClose,
  onOpenFastSearchHit,
}) => {
  const { t, tr, trf } = useI18n();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [kindFilter, setKindFilter] = useState<SearchKind>("all");
  const [hits, setHits] = useState<FastSearchHitDto[]>([]);
  const [indexedTotal, setIndexedTotal] = useState<number | null>(null);
  const [liveWatcherActive, setLiveWatcherActive] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const reqSeqRef = useRef(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        (c.shortcut && c.shortcut.toLowerCase().includes(q))
    );
  }, [commands, query]);

  const runFastSearch = useCallback(
    async (rawQuery: string, kind: SearchKind) => {
      if (!onOpenFastSearchHit) return;
      const q = rawQuery.trim();
      if (q.length < 2) {
        setHits([]);
        setElapsedMs(null);
        setSearching(false);
        return;
      }
      const seq = ++reqSeqRef.current;
      const t0 = performance.now();
      setSearching(true);
      try {
        const res = await api.fastSearchFiles(q, kind, 25);
        if (seq !== reqSeqRef.current) return;
        setHits(res.hits ?? []);
        setIndexedTotal(res.indexed_count ?? 0);
        setLiveWatcherActive(Boolean(res.live_watcher_active));
        setElapsedMs(Math.max(1, Math.round(performance.now() - t0)));
      } catch {
        if (seq !== reqSeqRef.current) return;
        setHits([]);
      } finally {
        if (seq === reqSeqRef.current) setSearching(false);
      }
    },
    [onOpenFastSearchHit]
  );

  useEffect(() => {
    if (!onOpenFastSearchHit) return;
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setElapsedMs(null);
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void runFastSearch(q, kindFilter);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [query, kindFilter, onOpenFastSearchHit, runFastSearch]);

  const handleRefreshIndex = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await api.refreshFileIndex();
      setIndexedTotal(res.indexed_count ?? 0);
      if (query.trim().length >= 2) {
        await runFastSearch(query, kindFilter);
      }
    } catch {
      // Ignore transient daemon errors in palette
    } finally {
      setRefreshing(false);
    }
  }, [kindFilter, query, refreshing, runFastSearch]);

  const totalItems = filtered.length + (onOpenFastSearchHit ? hits.length : 0);

  useEffect(() => {
    setCursor(0);
  }, [query, kindFilter]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(Math.max(0, totalItems - 1), c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (cursor < filtered.length) {
        const target = filtered[cursor];
        if (target) {
          onClose();
          target.run();
        }
      } else if (onOpenFastSearchHit) {
        const hit = hits[cursor - filtered.length];
        if (hit) {
          onClose();
          onOpenFastSearchHit(hit);
        }
      }
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="palette-box"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="palette-search-row">
          <Search size={16} />
          <input
            autoFocus
            className="palette-input"
            placeholder={t("cmd.placeholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="icon-btn" onClick={onClose} title="Esc">
            <X size={15} />
          </button>
        </div>

        <div className="palette-list">
          {filtered.length === 0 && (!onOpenFastSearchHit || query.trim().length < 2) ? (
            <div className="pane-empty">{t("cmd.empty")}</div>
          ) : (
            filtered.map((cmd, idx) => (
              <button
                key={cmd.id}
                className={`palette-item ${idx === cursor ? "active" : ""}`}
                onMouseEnter={() => setCursor(idx)}
                onClick={() => {
                  onClose();
                  cmd.run();
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <Command size={13} className="muted-ico" />
                  <span className="pill-badge muted">{cmd.category}</span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {cmd.title}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                  {idx === cursor && <CornerDownLeft size={12} />}
                </div>
              </button>
            ))
          )}

          {onOpenFastSearchHit && (
            <div
              style={{
                borderTop: "1px solid var(--border-subtle, #e2e8f0)",
                marginTop: 6,
                paddingTop: 8,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                  padding: "0 8px 6px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="pill-badge muted" style={{ fontWeight: 600 }}>
                    {tr("Gyors fájlnév-keresés", "Fast Filename Search")}
                  </span>
                  {liveWatcherActive && (
                    <span
                      className="pill-badge"
                      style={{
                        fontSize: 10,
                        background: "rgba(16, 185, 129, 0.14)",
                        color: "#059669",
                        fontWeight: 600,
                      }}
                    >
                      {tr("Élő index", "Live Index")}
                    </span>
                  )}
                  {(["all", "files", "dirs"] as SearchKind[]).map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`btn btn-sm ${kindFilter === k ? "primary" : "ghost"}`}
                      style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                      onClick={() => setKindFilter(k)}
                    >
                      {k === "all"
                        ? tr("Mind", "All")
                        : k === "files"
                          ? tr("Fájlok", "Files")
                          : tr("Mappák", "Folders")}
                    </button>
                  ))}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {indexedTotal !== null && (
                    <span className="pill-badge muted" style={{ fontSize: 11 }}>
                      {trf("{0} fájl • {1} ms", "{0} files • {1} ms", [
                        indexedTotal,
                        elapsedMs ?? 0,
                      ])}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                    disabled={refreshing}
                    onClick={() => void handleRefreshIndex()}
                  >
                    <RefreshCw size={11} className={refreshing ? "spin" : ""} />
                    <span>{tr("Index frissítése", "Refresh Index")}</span>
                  </button>
                </div>
              </div>

              {query.trim().length < 2 ? (
                <div
                  style={{
                    padding: "6px 10px 8px",
                    fontSize: 12,
                    color: "var(--text-muted, #64748b)",
                  }}
                >
                  {tr(
                    "Írj be legalább 2 karaktert a helyi fájlok kereséséhez.",
                    "Type at least 2 characters to search local files."
                  )}
                </div>
              ) : searching && hits.length === 0 ? (
                <div
                  style={{
                    padding: "6px 10px 8px",
                    fontSize: 12,
                    color: "var(--text-muted, #64748b)",
                  }}
                >
                  {tr("Keresés az indexben…", "Searching index…")}
                </div>
              ) : hits.length === 0 ? (
                <div
                  style={{
                    padding: "6px 10px 8px",
                    fontSize: 12,
                    color: "var(--text-muted, #64748b)",
                  }}
                >
                  {tr(
                    "Nincs találat a gyors indexben. Próbáld meg frissíteni az indexet.",
                    "No matches in the fast index. Try refreshing the index."
                  )}
                </div>
              ) : (
                hits.map((hit, i) => {
                  const combinedIdx = filtered.length + i;
                  return (
                    <button
                      key={`${hit.uri}-${i}`}
                      className={`palette-item ${combinedIdx === cursor ? "active" : ""}`}
                      onMouseEnter={() => setCursor(combinedIdx)}
                      onClick={() => {
                        onClose();
                        onOpenFastSearchHit(hit);
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        {hit.is_dir ? (
                          <Folder size={13} className="muted-ico" />
                        ) : (
                          <File size={13} className="muted-ico" />
                        )}
                        <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
                          <div
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              fontWeight: 500,
                            }}
                            title={hit.name}
                          >
                            {hit.name}
                          </div>
                          <div
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              fontSize: 11,
                              color: "var(--text-muted, #64748b)",
                            }}
                            title={hit.path}
                          >
                            {hit.path}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {combinedIdx === cursor && <CornerDownLeft size={12} />}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
