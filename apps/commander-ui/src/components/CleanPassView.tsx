import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  History,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CleanPassDiskStatusDto,
  CleanPassExecuteRes,
  CleanPassHistoryEntryDto,
  CleanPassItemDto,
  CleanPassRiskLevel,
  CleanPassScanResponseDto,
} from "../types/api";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import {
  KitCard,
  KitEmptyState,
  KitOptionToggleCard,
  KitTruncate,
  KitWizardStepper,
} from "./DesignKit";
import { ModuleSkeleton } from "./ModuleSkeleton";

interface CleanPassViewProps {
  isMobile?: boolean;
  onOpenInFilePass?: (uri: string) => void;
  onOpenUpdates?: () => void;
  onShowToast?: (msg: string) => void;
}

type CleanPassTab = "scanner" | "history";
type RiskFilter = "all" | CleanPassRiskLevel;

const CACHE_KEY_DISK = "cleanpass_disk_status_v1";
const CACHE_KEY_SCAN = "cleanpass_last_scan_v1";
const CACHE_KEY_HIST = "cleanpass_history_v1";
const LEGAL_VERSION = "2026.12-cleanpass-v1";

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= kb) return `${Math.round(bytes / kb)} KB`;
  return `${bytes} B`;
}

function riskAccent(level: string): string {
  switch (level) {
    case "safe":
      return "#10b981";
    case "dev":
      return "#2563eb";
    case "medium":
      return "#f59e0b";
    default:
      return "#ef4444";
  }
}

export const CleanPassView: React.FC<CleanPassViewProps> = ({
  isMobile = false,
  onOpenInFilePass,
  onOpenUpdates,
  onShowToast,
}) => {
  const { tr, trf, bcp47 } = useI18n();

  const [tab, setTab] = useState<CleanPassTab>("scanner");
  const [diskStatus, setDiskStatus] = useState<CleanPassDiskStatusDto | null>(() =>
    readViewCache<CleanPassDiskStatusDto>(CACHE_KEY_DISK)
  );
  const [scanResult, setScanResult] = useState<CleanPassScanResponseDto | null>(() =>
    readViewCache<CleanPassScanResponseDto>(CACHE_KEY_SCAN)
  );
  const [history, setHistory] = useState<CleanPassHistoryEntryDto[]>(
    () => readViewCache<CleanPassHistoryEntryDto[]>(CACHE_KEY_HIST) ?? []
  );

  const [loadingDisk, setLoadingDisk] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(
    () => Boolean(readViewCache(CACHE_KEY_DISK))
  );

  const [projectRootInput, setProjectRootInput] = useState("");
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [includeLargeFiles, setIncludeLargeFiles] = useState(false);

  const [riskFilter, setRiskFilter] = useState<RiskFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const cached = readViewCache<CleanPassScanResponseDto>(CACHE_KEY_SCAN);
    if (!cached) return new Set();
    return new Set(cached.items.filter((i) => i.default_selected).map((i) => i.id));
  });

  const [deleteMode, setDeleteMode] = useState<"trash" | "permanent">("trash");
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [lastExecResult, setLastExecResult] = useState<CleanPassExecuteRes | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refreshDiskStatus = useCallback(async () => {
    setLoadingDisk(true);
    try {
      const ds = await api.getCleanPassDiskStatus();
      setDiskStatus(ds);
      writeViewCache(CACHE_KEY_DISK, ds);
      setErrorMsg(null);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDisk(false);
      setInitialLoaded(true);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const rows = await api.getCleanPassHistory();
      setHistory(rows);
      writeViewCache(CACHE_KEY_HIST, rows);
    } catch {
      // keep cached history on transient failure
    }
  }, []);

  useEffect(() => {
    void refreshDiskStatus();
    void loadHistory();
  }, [refreshDiskStatus, loadHistory]);

  const handleRunScan = useCallback(async () => {
    if (scanning) return;
    setScanning(true);
    setErrorMsg(null);
    setLastExecResult(null);
    setLegalAccepted(false);
    try {
      const roots = projectRootInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.scanCleanPass({
        project_roots: roots,
        include_duplicates: includeDuplicates,
        include_large_files: includeLargeFiles,
      });
      setScanResult(res);
      setDiskStatus(res.disk_status);
      writeViewCache(CACHE_KEY_SCAN, res);
      writeViewCache(CACHE_KEY_DISK, res.disk_status);
      const defaults = new Set(
        res.items.filter((i) => i.default_selected).map((i) => i.id)
      );
      setSelectedIds(defaults);
      setTab("scanner");
      onShowToast?.(
        trf(
          "Elemzés kész: {0} tétel ({1} felszabadítható).",
          "Scan complete: {0} items ({1} reclaimable).",
          [res.items.length, formatSize(res.total_reclaimable_bytes)]
        )
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
      setInitialLoaded(true);
    }
  }, [
    includeDuplicates,
    includeLargeFiles,
    onShowToast,
    projectRootInput,
    scanning,
    trf,
  ]);

  const toggleItem = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const applyPreset = useCallback(
    (mode: "safe" | "dev" | "none") => {
      if (!scanResult) return;
      if (mode === "none") {
        setSelectedIds(new Set());
        return;
      }
      if (mode === "safe") {
        setSelectedIds(
          new Set(
            scanResult.items
              .filter((i) => i.risk_level === "safe")
              .map((i) => i.id)
          )
        );
        return;
      }
      setSelectedIds(
        new Set(
          scanResult.items
            .filter((i) => i.risk_level === "safe" || i.risk_level === "dev")
            .map((i) => i.id)
        )
      );
    },
    [scanResult]
  );

  const selectedItems = useMemo<CleanPassItemDto[]>(() => {
    if (!scanResult) return [];
    return scanResult.items.filter((i) => selectedIds.has(i.id));
  }, [scanResult, selectedIds]);

  const selectedBytes = useMemo(
    () => selectedItems.reduce((sum, i) => sum + i.size_bytes, 0),
    [selectedItems]
  );

  const hasHighRiskSelected = useMemo(
    () => selectedItems.some((i) => i.risk_level === "high"),
    [selectedItems]
  );

  const filteredItems = useMemo(() => {
    if (!scanResult) return [];
    const q = searchQuery.trim().toLowerCase();
    return scanResult.items.filter((it) => {
      if (riskFilter !== "all" && it.risk_level !== riskFilter) return false;
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.path.toLowerCase().includes(q) ||
        it.description.toLowerCase().includes(q)
      );
    });
  }, [riskFilter, scanResult, searchQuery]);

  const handleExecute = useCallback(async () => {
    if (!scanResult || selectedIds.size === 0 || !legalAccepted || executing) return;
    setExecuting(true);
    setErrorMsg(null);
    try {
      const res = await api.executeCleanPass({
        scan_id: scanResult.scan_id,
        item_ids: Array.from(selectedIds),
        delete_mode: deleteMode,
        legal_accepted: true,
        legal_version: scanResult.legal_version || LEGAL_VERSION,
      });
      setLastExecResult(res);
      const removedSet = new Set(
        Array.from(selectedIds).filter(
          (id) => !res.failed_items.some((f) => f.id === id)
        )
      );
      const remaining = scanResult.items.filter((i) => !removedSet.has(i.id));
      const updatedScan: CleanPassScanResponseDto = {
        ...scanResult,
        items: remaining,
        total_reclaimable_bytes: remaining.reduce((s, i) => s + i.size_bytes, 0),
      };
      setScanResult(updatedScan);
      writeViewCache(CACHE_KEY_SCAN, updatedScan);
      setSelectedIds(new Set());
      setLegalAccepted(false);
      await Promise.all([refreshDiskStatus(), loadHistory()]);
      onShowToast?.(
        trf(
          "Tisztítás kész: {0} felszabadítva ({1} tétel).",
          "Cleanup complete: {0} freed ({1} items).",
          [formatSize(res.reclaimed_bytes), res.deleted_count]
        )
      );
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setExecuting(false);
    }
  }, [
    deleteMode,
    executing,
    legalAccepted,
    loadHistory,
    onShowToast,
    refreshDiskStatus,
    scanResult,
    selectedIds,
    trf,
  ]);

  const activeStep = useMemo(() => {
    if (!scanResult) return 1;
    if (selectedIds.size === 0) return 2;
    return 3;
  }, [scanResult, selectedIds.size]);

  const riskCards: Array<{
    id: CleanPassRiskLevel;
    label: string;
    hint: string;
    color: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "safe",
      label: tr("Biztonságos", "Safe"),
      hint: tr("Temp, régi naplók, frissítési cache", "Temp, old logs, update cache"),
      color: "#10b981",
      icon: <ShieldCheck size={16} color="#10b981" />,
    },
    {
      id: "dev",
      label: tr("Fejlesztői Cache", "Build Caches"),
      hint: tr("Rust target, node_modules, npm, pip", "Rust target, node_modules, npm, pip"),
      color: "#2563eb",
      icon: <Wrench size={16} color="#2563eb" />,
    },
    {
      id: "medium",
      label: tr("Böngésző & Közepes", "Browser & Medium"),
      hint: tr("Cache, előzmények, régi telepítők", "Cache, history, old installers"),
      color: "#f59e0b",
      icon: <AlertTriangle size={16} color="#d97706" />,
    },
    {
      id: "high",
      label: tr("Magas kockázat", "High Risk"),
      hint: tr("Sütik, duplikátumok, >500 MB fájlok", "Cookies, duplicates, >500 MB files"),
      color: "#ef4444",
      icon: <ShieldAlert size={16} color="#dc2626" />,
    },
  ];

  const pad = isMobile ? "12px 12px 24px" : "20px 24px 32px";

  if (!initialLoaded && !diskStatus) {
    return (
      <div className="superapp-view" style={{ padding: pad }}>
        <ModuleSkeleton />
      </div>
    );
  }

  return (
    <div
      className="superapp-view"
      style={{
        display: "flex",
        flexDirection: "column",
        flex: "1 1 0%",
        minHeight: 0,
        height: "100%",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          flex: "1 1 0%",
          minHeight: 0,
          overflowY: "auto",
          padding: pad,
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        {/* Header */}
        <div
          className="sp-mod-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <AppIconBadge appId="cleanpass" size="lg" />
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "var(--text)" }}>
                {"CleanPass"}
              </h2>
              <div className="muted-sm">
                {tr(
                  "Kockázati szintű tárhelytisztító — böngésző előzmények, Rust/Node build cache és biztonságos helyfelszabadítás",
                  "Risk-tiered disk cleaner — browser history, Rust/Node build caches & safe space recovery"
                )}
              </div>
            </div>
          </div>

          <div className="sp-toolbar-wrap" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="btn-sm"
              disabled={loadingDisk}
              onClick={() => void refreshDiskStatus()}
            >
              <RefreshCw size={13} className={loadingDisk ? "spin" : ""} />
              <span>{tr("Szabad hely ellenőrzése", "Check free space")}</span>
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={scanning}
              onClick={() => void handleRunScan()}
            >
              {scanning ? <RefreshCw size={14} className="spin" /> : <Sparkles size={14} />}
              <span>
                {scanning
                  ? tr("Elemzés folyamatban…", "Scanning…")
                  : tr("Elemzés indítása", "Run Scan")}
              </span>
            </button>
          </div>
        </div>

        {/* Live Disk Space Bar */}
        {diskStatus && (
          <KitCard accentColor="#0d9488" padding="14px 16px">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
                marginBottom: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <HardDrive size={16} color="#0d9488" />
                <strong style={{ fontSize: 13 }}>
                  {trf("Kötet: {0}", "Volume: {0}", [diskStatus.mount_path])}
                </strong>
                <span className="pill-badge muted">
                  {trf("{0}% foglalt", "{0}% used", [diskStatus.used_percent.toFixed(1)])}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#059669" }}>
                  {trf("{0} szabad", "{0} free", [formatSize(diskStatus.available_bytes)])}
                </span>
                <span className="muted-sm">
                  {trf("/ {0} összesen", "/ {0} total", [formatSize(diskStatus.total_bytes)])}
                </span>
              </div>
            </div>
            <div
              style={{
                height: 8,
                width: "100%",
                background: "var(--panel-alt)",
                borderRadius: 999,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${Math.min(100, Math.max(0, diskStatus.used_percent))}%`,
                  background:
                    diskStatus.used_percent >= 92
                      ? "#ef4444"
                      : diskStatus.used_percent >= 80
                        ? "#f59e0b"
                        : "#0d9488",
                  transition: "width 240ms ease",
                }}
              />
            </div>
          </KitCard>
        )}

        {/* Wizard Stepper */}
        <KitWizardStepper
          activeStep={activeStep}
          steps={[
            {
              id: 1,
              title: tr("Elemzés", "Scan"),
              subtitle: tr("Biztonságos, dev & böngésző", "Safe, dev & browser"),
            },
            {
              id: 2,
              title: tr("Kockázati kijelölés", "Select by risk"),
              subtitle: tr("Pipáld ki, mit törölhet", "Check items to remove"),
            },
            {
              id: 3,
              title: tr("Jogi elfogadás & Tisztítás", "Legal consent & Clean"),
              subtitle: tr("Kuka vagy végleges törlés", "Trash or permanent delete"),
            },
          ]}
        />

        {/* Tabs */}
        <div className="sp-toolbar-wrap" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="seg-group">
            <button
              type="button"
              className={tab === "scanner" ? "active" : ""}
              onClick={() => setTab("scanner")}
            >
              <Sparkles size={13} />
              <span>{tr("Tisztító", "Cleaner")}</span>
            </button>
            <button
              type="button"
              className={tab === "history" ? "active" : ""}
              onClick={() => {
                setTab("history");
                void loadHistory();
              }}
            >
              <History size={13} />
              <span>{trf("Előzmények ({0})", "History ({0})", [history.length])}</span>
            </button>
          </div>
          {scanResult && scanResult.running_browsers.length > 0 && (
            <span className="pill-badge" style={{ background: "#fef3c7", color: "#92400e" }}>
              <AlertTriangle size={12} />
              <span>
                {trf("Futó böngészők: {0}", "Running browsers: {0}", [
                  scanResult.running_browsers.join(", "),
                ])}
              </span>
            </span>
          )}
        </div>

        {errorMsg && (
          <KitCard accentColor="#ef4444" padding="12px 14px">
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#dc2626", fontSize: 13 }}>
              <AlertTriangle size={16} />
              <span>{errorMsg}</span>
            </div>
          </KitCard>
        )}

        {lastExecResult && (
          <KitCard accentColor="#10b981" padding="14px 16px">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <CheckCircle2 size={18} color="#059669" />
                <div>
                  <strong style={{ fontSize: 13.5 }}>
                    {trf(
                      "Sikeresen felszabadítva: {0} ({1} tétel törölve)",
                      "Successfully freed: {0} ({1} items removed)",
                      [formatSize(lastExecResult.reclaimed_bytes), lastExecResult.deleted_count]
                    )}
                  </strong>
                  <div className="muted-sm">
                    {trf(
                      "Szabad tárhely: {0} → {1} · Kihagyva: {2} · Hibás: {3}",
                      "Free space: {0} → {1} · Skipped: {2} · Failed: {3}",
                      [
                        formatSize(lastExecResult.disk_before_bytes),
                        formatSize(lastExecResult.disk_after_bytes),
                        lastExecResult.skipped_count,
                        lastExecResult.failed_items.length,
                      ]
                    )}
                  </div>
                </div>
              </div>
              {onOpenUpdates && (
                <button type="button" className="btn-sm primary" onClick={onOpenUpdates}>
                  <span>{tr("Ugrás a Frissítésekhez", "Go to Updates")}</span>
                  <ArrowRight size={13} />
                </button>
              )}
            </div>
          </KitCard>
        )}

        {tab === "scanner" ? (
          <>
            {/* 4 Risk Tier KPI Cards */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                gap: 10,
              }}
            >
              {riskCards.map((rc) => {
                const stat = scanResult?.summary_by_risk?.[rc.id];
                const isSelected = riskFilter === rc.id;
                return (
                  <KitCard
                    key={rc.id}
                    accentColor={rc.color}
                    interactive
                    padding="12px 14px"
                    style={{
                      cursor: "pointer",
                      outline: isSelected ? `2px solid ${rc.color}` : "none",
                      outlineOffset: -1,
                    }}
                    onClick={() =>
                      setRiskFilter((prev) => (prev === rc.id ? "all" : rc.id))
                    }
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        {rc.icon}
                        <strong style={{ fontSize: 13 }}>{rc.label}</strong>
                      </div>
                      <span className="pill-badge muted">{stat?.count ?? 0}</span>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 700, marginTop: 6, color: "var(--text)" }}>
                      {formatSize(stat?.bytes ?? 0)}
                    </div>
                    <div className="muted-sm" style={{ marginTop: 2 }}>
                      {rc.hint}
                    </div>
                  </KitCard>
                );
              })}
            </div>

            {/* Scan Options */}
            <KitCard padding="12px 14px">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <label className="muted-sm" style={{ fontWeight: 600 }}>
                    {tr("Extra projektmappák (vesszővel elválasztva)", "Extra project folders (comma-separated)")}
                  </label>
                  <input
                    type="text"
                    value={projectRootInput}
                    onChange={(e) => setProjectRootInput(e.target.value)}
                    placeholder={tr("pl. ~/Documents/munka, ~/Projects", "e.g. ~/Documents/work, ~/Projects")}
                  />
                </div>
                <KitOptionToggleCard
                  checked={includeDuplicates}
                  onChange={setIncludeDuplicates}
                  icon={<RefreshCw size={15} />}
                  iconBg="rgba(239,68,68,0.12)"
                  iconColor="#dc2626"
                  title={tr("Duplikátumok keresése (BLAKE3)", "Find duplicates (BLAKE3)")}
                  description={tr("Letöltések és Asztal bájt-azonos másolatai", "Byte-identical copies in Downloads & Desktop")}
                />
                <KitOptionToggleCard
                  checked={includeLargeFiles}
                  onChange={setIncludeLargeFiles}
                  icon={<HardDrive size={15} />}
                  iconBg="rgba(245,158,11,0.14)"
                  iconColor="#d97706"
                  title={tr("Nagy fájlok (> 500 MB)", "Large files (> 500 MB)")}
                  description={tr("Soha nincs előre bepipálva", "Never pre-selected automatically")}
                />
              </div>
            </KitCard>

            {/* Item Controls & List */}
            {!scanResult ? (
              <KitEmptyState
                icon={<Sparkles size={22} />}
                iconBg="rgba(13, 148, 136, 0.12)"
                iconColor="#0d9488"
                title={tr("Készen áll a biztonságos tárhely-elemzésre", "Ready for a safe disk scan")}
                description={tr(
                  "A CleanPass csak elemzi a rendszert, semmit nem töröl automatikusan. A találatokat kockázati szint szerint láthatod, és csak a jogi nyilatkozat elfogadása után töröl.",
                  "CleanPass only inspects first and never deletes automatically. Findings are grouped by risk level and removed only after legal consent."
                )}
                action={
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={scanning}
                    onClick={() => void handleRunScan()}
                  >
                    <Sparkles size={14} />
                    <span>{tr("Elemzés indítása", "Run Scan")}</span>
                  </button>
                }
              />
            ) : (
              <>
                <div
                  className="sp-toolbar-wrap"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div className="sp-toolbar-wrap" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className={`btn-sm${riskFilter === "all" ? " primary" : ""}`}
                      onClick={() => setRiskFilter("all")}
                    >
                      {trf("Mind ({0})", "All ({0})", [scanResult.items.length])}
                    </button>
                    <button type="button" className="btn-sm" onClick={() => applyPreset("safe")}>
                      {tr("Csak biztonságos", "Safe only")}
                    </button>
                    <button type="button" className="btn-sm" onClick={() => applyPreset("dev")}>
                      {tr("Biztonságos + Dev cache", "Safe + Dev cache")}
                    </button>
                    <button type="button" className="btn-sm" onClick={() => applyPreset("none")}>
                      {tr("Kijelölés törlése", "Clear selection")}
                    </button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 200 }}>
                    <Search size={14} color="var(--muted)" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={tr("Szűrés névre vagy útvonalra…", "Filter by name or path…")}
                    />
                  </div>
                </div>

                {filteredItems.length === 0 ? (
                  <KitEmptyState
                    icon={<CheckCircle2 size={22} />}
                    iconBg="rgba(16, 185, 129, 0.12)"
                    iconColor="#059669"
                    title={tr("Nincs találat ebben a szűrőben", "No items match this filter")}
                  />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {filteredItems.map((it) => {
                      const checked = selectedIds.has(it.id);
                      const accent = riskAccent(it.risk_level);
                      return (
                        <KitCard
                          key={it.id}
                          accentColor={accent}
                          padding="10px 14px"
                          style={{
                            cursor: "pointer",
                            opacity: checked ? 1 : 0.92,
                          }}
                          onClick={() => toggleItem(it.id)}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              gap: 12,
                              flexWrap: "wrap",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleItem(it.id)}
                              onClick={(e) => e.stopPropagation()}
                              aria-label={it.title}
                              style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                            />
                            <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                <strong style={{ fontSize: 13 }}>{it.title}</strong>
                                <span
                                  className="pill-badge"
                                  style={{ background: `${accent}1A`, color: accent, fontWeight: 700 }}
                                >
                                  {it.risk_level.toUpperCase()}
                                </span>
                                {it.locked_warning && (
                                  <span className="pill-badge" style={{ background: "#fef3c7", color: "#92400e" }}>
                                    {tr("Böngésző fut", "Browser running")}
                                  </span>
                                )}
                              </div>
                              <div className="muted-sm" style={{ marginTop: 2 }}>
                                {it.description}
                              </div>
                              <div className="muted-sm" style={{ marginTop: 2, color: accent }}>
                                {it.consequence}
                              </div>
                              <div style={{ marginTop: 4, fontSize: 11, color: "var(--muted)" }}>
                                <KitTruncate text={it.path} as="code" />
                              </div>
                            </div>
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "flex-end",
                                gap: 6,
                                flexShrink: 0,
                              }}
                            >
                              <strong style={{ fontSize: 14, color: "var(--text)" }}>
                                {formatSize(it.size_bytes)}
                              </strong>
                              <span className="muted-sm">
                                {trf("{0} fájl", "{0} files", [it.file_count])}
                              </span>
                              {onOpenInFilePass && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenInFilePass(it.uri);
                                  }}
                                >
                                  <FolderOpen size={11} />
                                  <span>{tr("FilePass", "FilePass")}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </KitCard>
                      );
                    })}
                  </div>
                )}

                {/* Legal Consent & Execution Panel */}
                <KitCard
                  accentColor={hasHighRiskSelected || deleteMode === "permanent" ? "#ef4444" : "#0d9488"}
                  padding="16px"
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 14 }}>
                          {trf(
                            "Kijelölve: {0} tétel · {1}",
                            "Selected: {0} items · {1}",
                            [selectedIds.size, formatSize(selectedBytes)]
                          )}
                        </strong>
                        <div className="muted-sm">
                          {tr(
                            "Védett rendszerfájlok, Documents/Desktop/Pictures gyökér, SSH/GPG kulcsok és a SkillPass Vault sosem törölhetők.",
                            "Protected OS files, Documents/Desktop/Pictures roots, SSH/GPG keys and SkillPass Vault can never be deleted."
                          )}
                        </div>
                      </div>
                      <div className="seg-group">
                        <button
                          type="button"
                          className={deleteMode === "trash" ? "active" : ""}
                          onClick={() => setDeleteMode("trash")}
                        >
                          {tr("Kukába (visszaállítható)", "Move to Trash (recoverable)")}
                        </button>
                        <button
                          type="button"
                          className={deleteMode === "permanent" ? "active" : ""}
                          onClick={() => setDeleteMode("permanent")}
                        >
                          {tr("Végleges törlés (azonnali hely)", "Permanent delete (free now)")}
                        </button>
                      </div>
                    </div>

                    {(hasHighRiskSelected || deleteMode === "permanent") && (
                      <div
                        style={{
                          padding: "10px 12px",
                          borderRadius: 8,
                          background: "rgba(239, 68, 68, 0.08)",
                          border: "1px solid rgba(239, 68, 68, 0.25)",
                          fontSize: 12.5,
                          color: "#b91c1c",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <ShieldAlert size={16} />
                        <span>
                          {deleteMode === "permanent"
                            ? tr(
                                "Végleges törlés aktív: a kiválasztott elemek nem kerülnek a Kukába, azonnal helyet szabadítanak fel, és nem állíthatók vissza.",
                                "Permanent delete enabled: selected items bypass Trash to free disk space immediately and cannot be recovered."
                              )
                            : tr(
                                "Magas kockázatú tétel is ki van jelölve (sütik / duplikátum / nagy fájl). Ellenőrizd a listát jóváhagyás előtt.",
                                "High-risk items are selected (cookies / duplicates / large files). Review carefully before proceeding."
                              )}
                        </span>
                      </div>
                    )}

                    <KitOptionToggleCard
                      checked={legalAccepted}
                      onChange={setLegalAccepted}
                      icon={<ShieldCheck size={16} />}
                      iconBg={legalAccepted ? "rgba(16,185,129,0.14)" : "rgba(37,99,235,0.1)"}
                      iconColor={legalAccepted ? "#059669" : "#2563eb"}
                      title={tr(
                        "Megértettem és elfogadom, hogy a kiválasztott elemek törléssel járnak",
                        "I understand and accept that executing cleanup deletes the selected items"
                      )}
                      description={tr(
                        "A művelet a SkillPass BLAKE3 audit naplójába kerül. Jogi verzió: 2026.12-cleanpass-v1.",
                        "This action is logged in the SkillPass BLAKE3 audit chain. Legal version: 2026.12-cleanpass-v1."
                      )}
                    />

                    <AdvancedDisclosure
                      title={tr(
                        "Teljes jogi és felelősségi nyilatkozat (Bővebben)",
                        "Full legal & liability notice (More)"
                      )}
                    >
                      <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--muted)", paddingTop: 6 }}>
                        <p style={{ margin: "0 0 6px" }}>
                          {tr(
                            "1. Adattörlés és visszafordíthatatlanság: A 'Kukába helyezés' mód az operációs rendszer Kukájába mozgatja az elemeket (a lemezterület csak a Kuka ürítése után szabadul fel). A 'Végleges törlés' mód azonnal eltávolítja a fájlokat a fájlrendszerről és nem visszavonható.",
                            "1. Deletion & irreversibility: 'Move to Trash' keeps items recoverable in your OS Trash (space is reclaimed once Trash is emptied). 'Permanent delete' removes items immediately and cannot be undone."
                          )}
                        </p>
                        <p style={{ margin: "0 0 6px" }}>
                          {tr(
                            "2. Következmények kategóriánként: A böngésző előzmények törlése eltávolítja a meglátogatott oldalak naplóját (Firefox esetén a places.sqlite a könyvjelzőket is érintheti). A sütik törlése kijelentkeztet a webhelyekről. A fejlesztői build cache törlése után a következő fordítás/telepítés újra letölti a függőségeket.",
                            "2. Category impact: Deleting browser history clears visit logs (Firefox places.sqlite may also affect bookmarks). Deleting cookies signs you out of websites. Deleting build caches requires re-downloading/rebuilding on next run."
                          )}
                        </p>
                        <p style={{ margin: 0 }}>
                          {tr(
                            "3. Védelem és felelősség: A CleanPass kizárólag a szerveroldali elemzésben azonosított útvonalakat törli, és technikailag tiltja a rendszer- és Vault-fájlok törlését. A kijelölés ellenőrzése és a fontos adatokról készített biztonsági mentés (3-2-1) a felhasználó felelőssége.",
                            "3. Protection & responsibility: CleanPass only deletes server-validated scan paths and technically blocks OS and Vault files. Verifying your selection and maintaining 3-2-1 backups of important data remains the user's responsibility."
                          )}
                        </p>
                      </div>
                    </AdvancedDisclosure>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={selectedIds.size === 0 || !legalAccepted || executing}
                        onClick={() => void handleExecute()}
                        style={{
                          background:
                            selectedIds.size > 0 && legalAccepted && deleteMode === "permanent"
                              ? "#dc2626"
                              : undefined,
                        }}
                      >
                        {executing ? <RefreshCw size={14} className="spin" /> : <Trash2 size={14} />}
                        <span>
                          {trf("Kijelöltek tisztítása ({0})", "Clean selected ({0})", [
                            selectedIds.size,
                          ])}
                        </span>
                      </button>
                    </div>
                  </div>
                </KitCard>
              </>
            )}
          </>
        ) : (
          /* History Tab */
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {history.length === 0 ? (
              <KitEmptyState
                icon={<History size={22} />}
                title={tr("Még nincs tisztítási előzmény", "No cleanup history yet")}
                description={tr(
                  "Az elvégzett CleanPass műveletek itt jelennek meg időbélyeggel és felszabadított tárhellyel.",
                  "Completed CleanPass runs appear here with timestamps and reclaimed space."
                )}
              />
            ) : (
              history.map((h) => (
                <KitCard key={h.id} accentColor="#0d9488" padding="12px 14px">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <div>
                      <strong style={{ fontSize: 13 }}>
                        {trf(
                          "{0} felszabadítva · {1} tétel",
                          "{0} freed · {1} items",
                          [formatSize(h.reclaimed_bytes), h.deleted_count]
                        )}
                      </strong>
                      <div className="muted-sm">
                        {new Date(h.timestamp_ms).toLocaleString(bcp47)} ·{" "}
                        {h.delete_mode === "permanent"
                          ? tr("Végleges törlés", "Permanent delete")
                          : tr("Kukába", "Move to Trash")}{" "}
                        · {h.categories.join(", ")}
                      </div>
                    </div>
                    <span className="pill-badge muted">{h.legal_version}</span>
                  </div>
                </KitCard>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
