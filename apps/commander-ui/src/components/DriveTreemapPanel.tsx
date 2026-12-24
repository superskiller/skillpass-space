import React, { useCallback, useEffect, useState } from "react";
import { ArrowUp, Copy, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { DriveTreemapResponseDto, DuplicateScanResponse } from "../types/api";
import { fmtBytes } from "./FilePane";

interface DriveTreemapPanelProps {
  rootPath: string;
  onShowToast?: (msg: string) => void;
}

const PALETTE = [
  "#2563EB",
  "#059669",
  "#D97706",
  "#7C3AED",
  "#0891B2",
  "#DC2626",
  "#4F46E5",
  "#0D9488",
];

export const DriveTreemapPanel: React.FC<DriveTreemapPanelProps> = ({
  rootPath,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const [curPath, setCurPath] = useState(rootPath);
  const [history, setHistory] = useState<string[]>([]);
  const [mapData, setMapData] = useState<DriveTreemapResponseDto | null>(null);
  const [loadingMap, setLoadingMap] = useState(false);
  const [mapErr, setMapErr] = useState<string | null>(null);

  const [dups, setDups] = useState<DuplicateScanResponse | null>(null);
  const [loadingDups, setLoadingDups] = useState(false);

  const loadMap = useCallback(async (pathToScan: string) => {
    if (!pathToScan) return;
    setLoadingMap(true);
    setMapErr(null);
    try {
      const res = await api.getDriveTreemap(pathToScan, 36);
      setMapData(res);
    } catch (e) {
      setMapErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMap(false);
    }
  }, []);

  useEffect(() => {
    setCurPath(rootPath);
    setHistory([]);
    void loadMap(rootPath);
  }, [rootPath, loadMap]);

  const handleDrill = (nextPath: string, isDir: boolean) => {
    if (!isDir) return;
    setHistory((h) => [...h, curPath]);
    setCurPath(nextPath);
    void loadMap(nextPath);
  };

  const handleBack = () => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setCurPath(prev);
    void loadMap(prev);
  };

  const handleScanDuplicates = async () => {
    if (!mapData?.root_uri) return;
    setLoadingDups(true);
    try {
      const res = await api.opsCompareDuplicates({
        root_uri: mapData.root_uri,
        min_size: 1024,
        show_hidden: false,
      });
      setDups(res);
      onShowToast?.(
        trf("{0} duplikátum-csoport találva", "{0} duplicate group(s) found", [
          res.groups?.length ?? 0,
        ])
      );
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDups(false);
    }
  };

  const handleTrashDuplicate = async (uri: string) => {
    try {
      await api.deleteUris([uri], true);
      onShowToast?.(tr("Duplikátum lomtárba helyezve", "Duplicate moved to Trash"));
      void handleScanDuplicates();
      void loadMap(curPath);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div className="sp-surface-card" style={{ gap: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <HardDrive size={16} />
            <strong style={{ fontSize: 13.5 }}>
              {tr("Vizuális Tárhelytérkép (Treemap)", "Visual Storage Treemap")}
            </strong>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {history.length > 0 && (
              <button type="button" className="btn-xs" onClick={handleBack}>
                <ArrowUp size={12} /> {tr("Feljebb", "Up")}
              </button>
            )}
            <button type="button" className="btn-xs" disabled={loadingMap} onClick={() => void loadMap(curPath)}>
              <RefreshCw size={12} className={loadingMap ? "spin" : ""} /> {tr("Újraszkennelés", "Rescan")}
            </button>
            <button type="button" className="btn-xs primary" disabled={loadingDups} onClick={handleScanDuplicates}>
              <Copy size={12} />{" "}
              {loadingDups
                ? tr("Keresés…", "Scanning…")
                : tr("Duplikátumok (BLAKE3)", "Find Duplicates (BLAKE3)")}
            </button>
          </div>
        </div>

        <div className="muted-sm" style={{ wordBreak: "break-all" }}>
          {mapData
            ? trf("{0} · {1} · {2} fájl", "{0} · {1} · {2} files", [
                curPath,
                fmtBytes(mapData.total_bytes),
                mapData.scanned_files,
              ])
            : curPath}
        </div>

        {mapErr && <div className="pane-empty err">{mapErr}</div>}

        {mapData && mapData.items.length > 0 ? (
          <svg
            viewBox="0 0 1000 600"
            style={{ width: "100%", height: "auto", maxHeight: 380, borderRadius: 10, overflow: "hidden", display: "block" }}
          >
            {mapData.items.map((item, idx) => {
              const color = PALETTE[idx % PALETTE.length];
              const showText = item.rect.w > 90 && item.rect.h > 40;
              return (
                <g
                  key={item.path}
                  style={{ cursor: item.is_dir ? "pointer" : "default" }}
                  onClick={() => handleDrill(item.path, item.is_dir)}
                >
                  <title>{`${item.name} — ${fmtBytes(item.bytes)} (${item.pct}%)`}</title>
                  <rect
                    x={item.rect.x + 1}
                    y={item.rect.y + 1}
                    width={Math.max(0, item.rect.w - 2)}
                    height={Math.max(0, item.rect.h - 2)}
                    rx={6}
                    fill={color}
                    fillOpacity={item.is_dir ? 0.88 : 0.65}
                  />
                  {showText && (
                    <>
                      <text
                        x={item.rect.x + 10}
                        y={item.rect.y + 22}
                        fill="#ffffff"
                        fontSize={13}
                        fontWeight={600}
                      >
                        {item.name.slice(0, Math.max(4, Math.floor((item.rect.w - 18) / 8)))}
                      </text>
                      <text
                        x={item.rect.x + 10}
                        y={item.rect.y + 39}
                        fill="#e2e8f0"
                        fontSize={11}
                      >
                        {`${fmtBytes(item.bytes)} (${item.pct}%)`}
                      </text>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        ) : (
          !loadingMap && <div className="muted-sm">{tr("Nincs megjeleníthető tárhely-adat.", "No storage entries found.")}</div>
        )}
      </div>

      {dups && (
        <div className="sp-surface-card" style={{ gap: 8 }}>
          <strong style={{ fontSize: 13.5 }}>
            {trf(
              "Talált duplikátumok ({0} csoport · {1} megtakarítható)",
              "Duplicate Files ({0} group(s) · {1} reclaimable)",
              [dups.groups?.length ?? 0, fmtBytes(dups.total_wasted_bytes ?? 0)]
            )}
          </strong>
          {(dups.groups ?? []).length === 0 ? (
            <div className="muted-sm">{tr("Nem található duplikált fájl ebben a mappában.", "No duplicate files found in this folder.")}</div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {dups.groups.slice(0, 15).map((g) => (
                <div
                  key={g.blake3}
                  style={{
                    padding: 8,
                    borderRadius: 8,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                    display: "grid",
                    gap: 4,
                  }}
                >
                  <div className="muted-sm">
                    {`${fmtBytes(g.size)} × ${g.files.length} · ${g.blake3.slice(0, 12)}`}
                  </div>
                  {g.files.map((f, fidx) => (
                    <div
                      key={f.uri}
                      style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
                    >
                      <span className="muted-sm" style={{ wordBreak: "break-all" }}>
                        {f.path}
                      </span>
                      {fidx > 0 && (
                        <button
                          type="button"
                          className="btn-xs danger"
                          onClick={() => void handleTrashDuplicate(f.uri)}
                        >
                          <Trash2 size={11} /> {tr("Lomtárba", "Trash")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
