import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  FolderOpen,
  HardDrive,
  History,
  Info,
  Lock,
  RefreshCw,
  RotateCcw,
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
  CleanPassTrashEmptyRes,
  CleanPassTrashStatusDto,
} from "../types/api";
import { AppIconBadge } from "../utils/appIcons";
import {
  classifyCleanPassOutcome,
  recomputeSummaryByRisk,
} from "../utils/cleanpassHelpers";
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

type CleanPassTab = "scanner" | "trash" | "history";
type RiskFilter = "all" | CleanPassRiskLevel;

const CACHE_KEY_DISK = "cleanpass_disk_status_v1";
const CACHE_KEY_SCAN = "cleanpass_last_scan_v2";
const CACHE_KEY_HIST = "cleanpass_history_v1";
const CACHE_KEY_TRASH = "cleanpass_trash_v1";
const LEGAL_VERSION = "2026.12-cleanpass-v2";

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
  const [trashStatus, setTrashStatus] = useState<CleanPassTrashStatusDto | null>(() =>
    readViewCache<CleanPassTrashStatusDto>(CACHE_KEY_TRASH)
  );
  const [history, setHistory] = useState<CleanPassHistoryEntryDto[]>(
    () => readViewCache<CleanPassHistoryEntryDto[]>(CACHE_KEY_HIST) ?? []
  );

  const [loadingDisk, setLoadingDisk] = useState(false);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [emptyingTrash, setEmptyingTrash] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(() =>
    Boolean(readViewCache(CACHE_KEY_DISK))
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

  const [selectedTrashPaths, setSelectedTrashPaths] = useState<Set<string>>(new Set());
  const [trashLegalAccepted, setTrashLegalAccepted] = useState(false);
  const [lastTrashResult, setLastTrashResult] = useState<CleanPassTrashEmptyRes | null>(null);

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

  const refreshTrash = useCallback(async () => {
    setLoadingTrash(true);
    try {
      const ts = await api.getCleanPassTrash();
      setTrashStatus(ts);
      writeViewCache(CACHE_KEY_TRASH, ts);
    } catch {
      // keep cached trash status on transient error
    } finally {
      setLoadingTrash(false);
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
    void refreshTrash();
    void loadHistory();
  }, [refreshDiskStatus, refreshTrash, loadHistory]);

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
      if (res.trash_status) {
        setTrashStatus(res.trash_status);
        writeViewCache(CACHE_KEY_TRASH, res.trash_status);
      }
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

  const toggleTrashItem = useCallback((itemPath: string) => {
    setSelectedTrashPaths((prev) => {
      const next = new Set(prev);
      if (next.has(itemPath)) next.delete(itemPath);
      else next.add(itemPath);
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

  const handleExecute = useCallback(
    async (dryRun: boolean) => {
      if (!scanResult || selectedIds.size === 0 || executing) return;
      if (!dryRun && !legalAccepted) return;
      setExecuting(true);
      setErrorMsg(null);
      try {
        const res = await api.executeCleanPass({
          scan_id: scanResult.scan_id,
          item_ids: Array.from(selectedIds),
          delete_mode: deleteMode,
          dry_run: dryRun,
          legal_accepted: dryRun ? false : true,
          legal_version: scanResult.legal_version || LEGAL_VERSION,
        });
        setLastExecResult(res);
        if (res.trash_status) {
          setTrashStatus(res.trash_status);
          writeViewCache(CACHE_KEY_TRASH, res.trash_status);
        }
        if (!dryRun) {
          const failedSet = new Set(res.failed_items.map((f) => f.id));
          const removedSet = new Set(
            Array.from(selectedIds).filter((id) => !failedSet.has(id))
          );
          const remaining = scanResult.items.filter((i) => !removedSet.has(i.id));
          const updatedScan: CleanPassScanResponseDto = {
            ...scanResult,
            items: remaining,
            summary_by_risk: recomputeSummaryByRisk(remaining),
            total_reclaimable_bytes: remaining.reduce((s, i) => s + i.size_bytes, 0),
          };
          setScanResult(updatedScan);
          writeViewCache(CACHE_KEY_SCAN, updatedScan);
          setSelectedIds(new Set());
          setLegalAccepted(false);
          await Promise.all([refreshDiskStatus(), refreshTrash(), loadHistory()]);
          onShowToast?.(
            deleteMode === "permanent"
              ? trf(
                  "Tisztítás kész: {0} véglegesen felszabadítva ({1} tétel).",
                  "Cleanup complete: {0} permanently freed ({1} items).",
                  [formatSize(res.freed_immediately_bytes ?? res.reclaimed_bytes), res.deleted_count]
                )
              : trf(
                  "{0} áthelyezve a Kukába ({1} tétel). Ürítsd a Kukát a hely felszabadításához!",
                  "{0} moved to Trash ({1} items). Empty Trash to reclaim space!",
                  [formatSize(res.moved_to_trash_bytes ?? res.reclaimed_bytes), res.deleted_count]
                )
          );
        } else {
          onShowToast?.(
            trf(
              "Szimuláció kész: {0} érintett (semmi nem törlődött).",
              "Dry-run complete: {0} affected (nothing deleted).",
              [formatSize(res.reclaimed_bytes)]
            )
          );
        }
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      } finally {
        setExecuting(false);
      }
    },
    [
      deleteMode,
      executing,
      legalAccepted,
      loadHistory,
      onShowToast,
      refreshDiskStatus,
      refreshTrash,
      scanResult,
      selectedIds,
      trf,
    ]
  );

  const handleEmptyTrash = useCallback(
    async (dryRun: boolean) => {
      if (emptyingTrash) return;
      if (!dryRun && !trashLegalAccepted) return;
      setEmptyingTrash(true);
      setErrorMsg(null);
      try {
        const res = await api.emptyCleanPassTrash({
          item_paths: Array.from(selectedTrashPaths),
          dry_run: dryRun,
          legal_accepted: dryRun ? false : true,
          legal_version: LEGAL_VERSION,
        });
        setLastTrashResult(res);
        setTrashStatus(res.trash_status);
        writeViewCache(CACHE_KEY_TRASH, res.trash_status);
        if (!dryRun) {
          setSelectedTrashPaths(new Set());
          setTrashLegalAccepted(false);
          await refreshDiskStatus();
          onShowToast?.(
            trf(
              "Kuka ürítve: {0} felszabadítva ({1} elem).",
              "Trash emptied: {0} freed ({1} items).",
              [formatSize(res.freed_bytes), res.removed_count]
            )
          );
        }
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      } finally {
        setEmptyingTrash(false);
      }
    },
    [emptyingTrash, onShowToast, refreshDiskStatus, selectedTrashPaths, trashLegalAccepted, trf]
  );

  const handleRestoreTrashItem = useCallback(
    async (itemPath: string) => {
      setErrorMsg(null);
      try {
        const res = await api.restoreCleanPassTrashItem(itemPath);
        onShowToast?.(
          trf("Visszaállítva ide: {0}", "Restored to: {0}", [res.restored_to])
        );
        setSelectedTrashPaths((prev) => {
          const next = new Set(prev);
          next.delete(itemPath);
          return next;
        });
        await Promise.all([refreshTrash(), refreshDiskStatus()]);
      } catch (e) {
        setErrorMsg(e instanceof Error ? e.message : String(e));
      }
    },
    [onShowToast, refreshDiskStatus, refreshTrash, trf]
  );

  const outcome = useMemo(
    () => (lastExecResult ? classifyCleanPassOutcome(lastExecResult) : null),
    [lastExecResult]
  );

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
      hint: tr("Temp, régi naplók (tartalom), cache", "Temp, old logs (contents), cache"),
      color: "#10b981",
      icon: <ShieldCheck size={16} color="#10b981" />,
    },
    {
      id: "dev",
      label: tr("Fejlesztői Cache", "Build Caches"),
      hint: tr("target, node_modules (tartalom)", "target, node_modules (contents)"),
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
      hint: tr("Sütik, Firefox places, duplikátum", "Cookies, Firefox places, duplicates"),
      color: "#ef4444",
      icon: <ShieldAlert size={16} color="#dc2626" />,
    },
  ];

  const pad = isMobile ? "12px 12px 96px" : "20px 24px 96px";
  const orbSafeRight = isMobile ? 0 : 88;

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

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() => void Promise.all([refreshDiskStatus(), refreshTrash()])}
              disabled={loadingDisk}
            >
              <RefreshCw size={13} className={loadingDisk ? "spin" : ""} />
              <span>{tr("Szabad hely ellenőrzése", "Check Free Space")}</span>
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => void handleRunScan()}
              disabled={scanning}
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
                  {trf("{0}% foglalt", "{0}% used", [diskStatus.used_percent])}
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
                borderRadius: 99,
                background: "var(--bg-subtle, rgba(148,163,184,0.22))",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${Math.min(100, Math.max(0, diskStatus.used_percent))}%`,
                  borderRadius: 99,
                  background:
                    diskStatus.used_percent > 92
                      ? "#ef4444"
                      : diskStatus.used_percent > 80
                        ? "#f59e0b"
                        : "#0d9488",
                  transition: "width 0.3s ease",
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
              title: tr("Kockázati kijelölés", "Risk Selection"),
              subtitle: tr("Pipáld ki, mit törölhet", "Choose what to clean"),
            },
            {
              id: 3,
              title: tr("Szimuláció & Tisztítás", "Dry-Run & Clean"),
              subtitle: tr("Kuka vagy végleges törlés", "Trash or permanent"),
            },
          ]}
        />

        {/* Sub-tabs */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn-sm ${tab === "scanner" ? "primary" : ""}`}
            onClick={() => setTab("scanner")}
          >
            <Sparkles size={13} />
            <span>{tr("Tisztító", "Cleaner")}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${tab === "trash" ? "primary" : ""}`}
            onClick={() => {
              setTab("trash");
              void refreshTrash();
            }}
          >
            <Trash2 size={13} />
            <span>
              {trf("Kuka ({0})", "Trash ({0})", [
                trashStatus ? formatSize(trashStatus.total_bytes) : "0 B",
              ])}
            </span>
          </button>
          <button
            type="button"
            className={`btn-sm ${tab === "history" ? "primary" : ""}`}
            onClick={() => setTab("history")}
          >
            <History size={13} />
            <span>{trf("Előzmények ({0})", "History ({0})", [history.length])}</span>
          </button>

          {scanResult && scanResult.running_browsers.length > 0 && (
            <span className="pill-badge warn">
              <AlertTriangle size={12} />
              <span>
                {trf("Futó böngészők: {0}", "Running browsers: {0}", [
                  scanResult.running_browsers.join(", "),
                ])}
              </span>
            </span>
          )}
          {scanResult?.running_dev_tools && scanResult.running_dev_tools.length > 0 && (
            <span className="pill-badge warn">
              <Wrench size={12} />
              <span>
                {trf("Futó fejlesztői eszközök: {0}", "Running dev tools: {0}", [
                  scanResult.running_dev_tools.join(", "),
                ])}
              </span>
            </span>
          )}
        </div>

        {/* Error banner */}
        {errorMsg && (
          <KitCard accentColor="#ef4444" padding="10px 14px">
            <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#dc2626", fontSize: 13 }}>
              <ShieldAlert size={15} />
              <span>{errorMsg}</span>
            </div>
          </KitCard>
        )}

        {/* Execution result banner (Honest Trash vs Permanent vs Dry-Run) */}
        {lastExecResult && outcome && (
          <KitCard
            accentColor={
              outcome.kind === "freed_permanent"
                ? "#10b981"
                : outcome.kind === "dry_run"
                  ? "#2563eb"
                  : "#f59e0b"
            }
            padding="12px 14px"
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10, minWidth: 0, flex: 1 }}>
                {outcome.kind === "freed_permanent" ? (
                  <CheckCircle2 size={18} color="#10b981" style={{ flexShrink: 0, marginTop: 2 }} />
                ) : outcome.kind === "dry_run" ? (
                  <Eye size={18} color="#2563eb" style={{ flexShrink: 0, marginTop: 2 }} />
                ) : (
                  <Info size={18} color="#d97706" style={{ flexShrink: 0, marginTop: 2 }} />
                )}
                <div style={{ fontSize: 13, minWidth: 0 }}>
                  {outcome.kind === "dry_run" && (
                    <strong>
                      {trf(
                        "Szimuláció (Dry-Run): {0} érintett ({1} tétel, {2} belső elem) — semmi nem törlődött!",
                        "Dry-Run Simulation: {0} affected ({1} items, {2} inner entries) — nothing was deleted!",
                        [
                          formatSize(outcome.headlineBytes),
                          lastExecResult.deleted_count,
                          lastExecResult.processed_children_count ?? 0,
                        ]
                      )}
                    </strong>
                  )}
                  {outcome.kind === "moved_to_trash" && (
                    <strong>
                      {trf(
                        "{0} áthelyezve a Kukába ({1} tétel). A szabad tárhely csak a Kuka ürítése után nő meg!",
                        "{0} moved to Trash ({1} items). Disk space is only reclaimed after emptying Trash!",
                        [formatSize(outcome.headlineBytes), lastExecResult.deleted_count]
                      )}
                    </strong>
                  )}
                  {outcome.kind === "freed_permanent" && (
                    <strong>
                      {trf(
                        "Véglegesen felszabadítva: {0} ({1} tétel)",
                        "Permanently freed: {0} ({1} items)",
                        [formatSize(outcome.headlineBytes), lastExecResult.deleted_count]
                      )}
                    </strong>
                  )}
                  <div className="muted-sm" style={{ marginTop: 2 }}>
                    {trf(
                      "Szabad tárhely: {0} → {1} · Megőrzött mappák: {2} · Kihagyva: {3} · Hibás: {4}",
                      "Free space: {0} → {1} · Preserved folders: {2} · Skipped: {3} · Failed: {4}",
                      [
                        formatSize(lastExecResult.disk_before_bytes),
                        formatSize(lastExecResult.disk_after_bytes),
                        lastExecResult.preserved_containers?.length ?? 0,
                        lastExecResult.skipped_count,
                        lastExecResult.failed_items.length,
                      ]
                    )}
                  </div>
                  {outcome.showApfsSnapshotNote && (
                    <div className="muted-sm" style={{ marginTop: 3, color: "#b45309" }}>
                      {tr(
                        "Megjegyzés: macOS APFS helyi pillanatképek (Time Machine) miatt a felszabadított hely néha csak néhány perc múlva jelenik meg.",
                        "Note: On macOS, APFS local snapshots (Time Machine) may delay visible free-space recovery for a few minutes."
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {outcome.kind === "moved_to_trash" && (
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => {
                      setTab("trash");
                      void refreshTrash();
                    }}
                  >
                    <Trash2 size={13} />
                    <span>
                      {trf("Kuka megnyitása ({0})", "Open Trash ({0})", [
                        trashStatus ? formatSize(trashStatus.total_bytes) : "0 B",
                      ])}
                    </span>
                  </button>
                )}
                {onOpenUpdates && (
                  <button type="button" className="btn-sm" onClick={onOpenUpdates}>
                    <span>{tr("Ugrás a Frissítésekhez", "Go to Updates")}</span>
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>
            </div>
            {((lastExecResult.skipped_items?.length ?? 0) > 0 ||
              lastExecResult.failed_items.length > 0) && (
              <div style={{ marginTop: 8 }}>
                <AdvancedDisclosure
                  title={trf(
                    "Kihagyott és hibás elemek részletei ({0})",
                    "Skipped & failed item details ({0})",
                    [
                      (lastExecResult.skipped_items?.length ?? 0) +
                        lastExecResult.failed_items.length,
                    ]
                  )}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                    {(lastExecResult.skipped_items ?? []).map((sk, i) => (
                      <div key={`sk_${i}`} className="muted-sm">
                        <strong style={{ color: "#d97706" }}>{tr("Kihagyva:", "Skipped:")}</strong>{" "}
                        {sk.path} — {sk.reason}
                      </div>
                    ))}
                    {lastExecResult.failed_items.map((fi, i) => (
                      <div key={`fi_${i}`} className="muted-sm">
                        <strong style={{ color: "#dc2626" }}>{tr("Hiba:", "Error:")}</strong>{" "}
                        {fi.path} — {fi.error}
                      </div>
                    ))}
                  </div>
                </AdvancedDisclosure>
              </div>
            )}
          </KitCard>
        )}

        {tab === "scanner" ? (
          <>
            {/* 4 Risk KPI Cards */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: isMobile
                  ? "repeat(2, minmax(0, 1fr))"
                  : "repeat(4, minmax(0, 1fr))",
                gap: 10,
              }}
            >
              {riskCards.map((rc) => {
                const stats = scanResult?.summary_by_risk?.[rc.id] ?? { count: 0, bytes: 0 };
                const active = riskFilter === rc.id;
                return (
                  <button
                    key={rc.id}
                    type="button"
                    onClick={() => setRiskFilter(active ? "all" : rc.id)}
                    style={{
                      textAlign: "left",
                      padding: 0,
                      border: active ? `2px solid ${rc.color}` : "1px solid transparent",
                      borderRadius: 12,
                      background: "transparent",
                      cursor: "pointer",
                      minWidth: 0,
                    }}
                  >
                    <KitCard accentColor={rc.color} padding="12px 14px">
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          {rc.icon}
                          <KitTruncate text={rc.label} style={{ fontSize: 12, fontWeight: 700 }} />
                        </div>
                        <span className="pill-badge muted">{stats.count}</span>
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 6, color: "var(--text)" }}>
                        {formatSize(stats.bytes)}
                      </div>
                      <KitTruncate text={rc.hint} className="muted-sm" />
                    </KitCard>
                  </button>
                );
              })}
            </div>

            {/* Extra Scan Options */}
            <KitCard padding="12px 14px">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile ? "1fr" : "2fr 1fr 1fr",
                  gap: 10,
                  alignItems: "center",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                  <label className="muted-sm" style={{ fontWeight: 600 }}>
                    {tr("Extra projektmappák (vesszővel elválasztva)", "Extra project roots (comma-separated)")}
                  </label>
                  <input
                    className="input-std"
                    type="text"
                    value={projectRootInput}
                    onChange={(e) => setProjectRootInput(e.target.value)}
                    placeholder={tr("pl. ~/Documents/munka, ~/Projects", "e.g. ~/Documents/work, ~/Projects")}
                  />
                </div>
                <KitOptionToggleCard
                  checked={includeDuplicates}
                  onChange={setIncludeDuplicates}
                  icon={<RefreshCw size={14} color="#dc2626" />}
                  title={tr("Duplikátumok keresése (BLAKE3)", "Find duplicates (BLAKE3)")}
                  description={tr("Letöltések és Asztal bájt-azonos másolatai", "Byte-identical copies in Downloads & Desktop")}
                />
                <KitOptionToggleCard
                  checked={includeLargeFiles}
                  onChange={setIncludeLargeFiles}
                  icon={<HardDrive size={14} color="#d97706" />}
                  title={tr("Nagy fájlok (> 500 MB)", "Large files (> 500 MB)")}
                  description={tr("Soha nincs előre bepipálva", "Never pre-selected")}
                />
              </div>
            </KitCard>

            {!scanResult ? (
              <KitEmptyState
                icon={<Sparkles size={24} />}
                title={tr("Indítsd el az első elemzést", "Run your first scan")}
                description={tr(
                  "A CleanPass kockázati szint szerint listázza a biztonságos naplókat, Rust/Node build cache-t és böngésző előzményeket. A konténermappák (Logs, node_modules) érintetlenek maradnak.",
                  "CleanPass lists safe logs, Rust/Node build caches, and browser history by risk tier. Container folders (Logs, node_modules) stay intact."
                )}
              />
            ) : (
              <>
                {/* Presets & Search Bar */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`btn-sm ${riskFilter === "all" ? "primary" : ""}`}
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
                    <Search size={14} className="muted-ico" />
                    <input
                      className="input-std"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={tr("Szűrés névre vagy útvonalra…", "Filter by name or path…")}
                      style={{ flex: 1 }}
                    />
                  </div>
                </div>

                {/* Items List */}
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {filteredItems.map((it) => {
                    const checked = selectedIds.has(it.id);
                    const color = riskAccent(it.risk_level);
                    return (
                      <KitCard key={it.id} accentColor={color} padding="10px 14px">
                        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(it.id)}
                            style={{ marginTop: 4, width: 16, height: 16, flexShrink: 0, cursor: "pointer" }}
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <strong style={{ fontSize: 13 }}>{it.title}</strong>
                              <span
                                className="pill-badge"
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color,
                                  background: `${color}18`,
                                }}
                              >
                                {it.risk_level.toUpperCase()}
                              </span>
                              {it.clean_scope === "contents_only" && (
                                <span
                                  className="pill-badge muted"
                                  style={{ fontSize: 10 }}
                                >
                                  {tr("Tartalom (mappa megmarad)", "Contents only (folder kept)")}
                                </span>
                              )}
                              {it.locked_warning && (
                                <span className="pill-badge warn" style={{ fontSize: 10 }}>
                                  {tr("Folyamat fut", "Process running")}
                                </span>
                              )}
                            </div>
                            <div className="muted-sm" style={{ marginTop: 2 }}>
                              {it.description}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: it.risk_level === "high" ? "#dc2626" : "#b45309",
                                marginTop: 2,
                              }}
                            >
                              {it.consequence}
                            </div>
                            {it.active_process_warning && (
                              <div style={{ fontSize: 11, color: "#b45309", marginTop: 2 }}>
                                {it.active_process_warning}
                              </div>
                            )}
                            <KitTruncate
                              text={it.path}
                              className="muted-sm"
                              style={{ fontSize: 11, marginTop: 2, fontFamily: "monospace" }}
                            />
                          </div>
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              alignItems: "flex-end",
                              gap: 4,
                              flexShrink: 0,
                            }}
                          >
                            <strong style={{ fontSize: 13 }}>{formatSize(it.size_bytes)}</strong>
                            <span className="muted-sm" style={{ fontSize: 11 }}>
                              {trf("{0} fájl", "{0} files", [it.file_count])}
                            </span>
                            {onOpenInFilePass && (
                              <button
                                type="button"
                                className="btn-sm"
                                style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                                onClick={() => onOpenInFilePass(it.uri)}
                              >
                                <FolderOpen size={11} />
                                <span>{"FilePass"}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </KitCard>
                    );
                  })}
                </div>

                {/* Legal Consent & Execution Bar (Orb-safe right padding) */}
                <div style={{ paddingRight: orbSafeRight }}>
                  <KitCard
                    accentColor={hasHighRiskSelected || deleteMode === "permanent" ? "#ef4444" : "#0d9488"}
                    padding="14px 16px"
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div>
                          <strong style={{ fontSize: 14 }}>
                            {trf("Kijelölve: {0} tétel · {1}", "Selected: {0} items · {1}", [
                              selectedIds.size,
                              formatSize(selectedBytes),
                            ])}
                          </strong>
                          <div className="muted-sm">
                            {deleteMode === "trash"
                              ? tr(
                                  "Kukába helyezés: visszaállítható, a szabad tárhely csak a Kuka ürítése után nő meg.",
                                  "Move to Trash: recoverable; disk space is only freed after emptying Trash."
                                )
                              : tr(
                                  "Végleges törlés: azonnali helyfelszabadítás, nem vonható vissza!",
                                  "Permanent delete: frees space immediately and cannot be undone!"
                                )}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className={`btn-sm ${deleteMode === "trash" ? "primary" : ""}`}
                            onClick={() => setDeleteMode("trash")}
                          >
                            {tr("Kukába (visszaállítható)", "Move to Trash (recoverable)")}
                          </button>
                          <button
                            type="button"
                            className={`btn-sm ${deleteMode === "permanent" ? "primary" : ""}`}
                            onClick={() => setDeleteMode("permanent")}
                            style={
                              deleteMode === "permanent"
                                ? { background: "#dc2626", borderColor: "#dc2626" }
                                : undefined
                            }
                          >
                            {tr("Végleges törlés (azonnali hely)", "Permanent delete (instant space)")}
                          </button>
                        </div>
                      </div>

                      <KitOptionToggleCard
                        checked={legalAccepted}
                        onChange={setLegalAccepted}
                        icon={<ShieldCheck size={16} color={legalAccepted ? "#059669" : "#64748b"} />}
                        title={tr(
                          "Megértettem és elfogadom, hogy a kiválasztott elemek törléssel járnak",
                          "I understand and accept that cleaning deletes the selected items"
                        )}
                        description={trf(
                          "A művelet a SkillPass BLAKE3 audit naplójába kerül. Jogi verzió: {0}.",
                          "Recorded in the SkillPass BLAKE3 audit log. Legal version: {0}.",
                          [scanResult.legal_version || LEGAL_VERSION]
                        )}
                      />

                      <AdvancedDisclosure
                        title={tr("Teljes jogi és felelősségi nyilatkozat", "Full legal & liability notice")}
                      >
                        <div style={{ fontSize: 12, lineHeight: 1.55, color: "var(--text-muted)" }}>
                          <p style={{ margin: "0 0 6px" }}>
                            {tr(
                              "1. Konténer-megőrzés és mód: A CleanPass a Logs, node_modules, target és gyorsítótár mappák esetében csak a belső elemeket tisztítja, a mappákat és azok jogosultságait megtartja. A 'Kukába' mód visszaállítható, a hely csak a Kuka ürítése után szabadul fel.",
                              "1. Container preservation & mode: For Logs, node_modules, target, and cache folders, CleanPass cleans only inner contents and keeps folder ACLs intact. 'Move to Trash' stays recoverable; space is freed only when Trash is emptied."
                            )}
                          </p>
                          <p style={{ margin: "0 0 6px" }}>
                            {tr(
                              "2. Következmények kategóriánként: A böngésző előzmények törlése eltávolítja a meglátogatott oldalak naplóját. A Firefox places.sqlite könyvjelzőket is tartalmaz (MAGAS kockázat). A sütik törlése kijelentkeztet a webhelyekről.",
                              "2. Category impact: Deleting browser history clears visit logs. Firefox places.sqlite also stores bookmarks (HIGH risk). Deleting cookies signs you out of websites."
                            )}
                          </p>
                          <p style={{ margin: 0 }}>
                            {tr(
                              "3. Védelem és felelősség: A CleanPass szigorúan tiltja a rendszer-, Containers-, Keychains- és Vault-fájlok törlését, ellenőrzi a symlink/TOCTOU láncot és az aktív fájlfoglalásokat (lsof). A fontos adatokról készített 3-2-1 mentés a felhasználó felelőssége.",
                              "3. Protection & responsibility: CleanPass strictly blocks OS, Containers, Keychains, and Vault paths, checks symlink/TOCTOU safety and open handles (lsof). Maintaining 3-2-1 backups remains the user's responsibility."
                            )}
                          </p>
                        </div>
                      </AdvancedDisclosure>

                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={selectedIds.size === 0 || executing}
                          onClick={() => void handleExecute(true)}
                        >
                          <Eye size={14} />
                          <span>{tr("Szimuláció (Dry-Run)", "Simulate (Dry-Run)")}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={selectedIds.size === 0 || !legalAccepted || executing}
                          onClick={() => void handleExecute(false)}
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
                </div>
              </>
            )}
          </>
        ) : tab === "trash" ? (
          /* Integrated Trash Manager Tab */
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <KitCard accentColor="#d97706" padding="12px 14px">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 14 }}>
                    {trf(
                      "Kuka tartalma: {0} ({1} elem)",
                      "Trash contents: {0} ({1} items)",
                      [
                        trashStatus ? formatSize(trashStatus.total_bytes) : "0 B",
                        trashStatus?.item_count ?? 0,
                      ]
                    )}
                  </strong>
                  {trashStatus?.os_trash_path && (
                    <KitTruncate
                      text={trashStatus.os_trash_path}
                      className="muted-sm"
                      style={{ fontSize: 11, fontFamily: "monospace" }}
                    />
                  )}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={loadingTrash}
                    onClick={() => void refreshTrash()}
                  >
                    <RefreshCw size={13} className={loadingTrash ? "spin" : ""} />
                    <span>{tr("Frissítés", "Refresh")}</span>
                  </button>
                  {onOpenInFilePass && trashStatus?.os_trash_path && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() =>
                        onOpenInFilePass(`local://${trashStatus.os_trash_path}`)
                      }
                    >
                      <FolderOpen size={13} />
                      <span>{"FilePass"}</span>
                    </button>
                  )}
                </div>
              </div>
              {trashStatus?.permission_hint && (
                <div
                  style={{
                    marginTop: 8,
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: "rgba(245,158,11,0.12)",
                    fontSize: 12,
                    color: "#92400e",
                  }}
                >
                  {trashStatus.permission_hint}
                </div>
              )}
            </KitCard>

            {lastTrashResult && (
              <KitCard
                accentColor={lastTrashResult.blocked_items.length > 0 ? "#f59e0b" : "#10b981"}
                padding="10px 14px"
              >
                <div style={{ fontSize: 13 }}>
                  <strong>
                    {lastTrashResult.dry_run
                      ? trf(
                          "Kuka szimuláció: {0} üríthető ({1} elem), blokkolt: {2}.",
                          "Trash dry-run: {0} removable ({1} items), blocked: {2}.",
                          [
                            formatSize(lastTrashResult.freed_bytes),
                            lastTrashResult.removed_count,
                            lastTrashResult.blocked_items.length,
                          ]
                        )
                      : trf(
                          "Kuka ürítve: {0} felszabadítva ({1} elem), blokkolt: {2}.",
                          "Trash emptied: {0} freed ({1} items), blocked: {2}.",
                          [
                            formatSize(lastTrashResult.freed_bytes),
                            lastTrashResult.removed_count,
                            lastTrashResult.blocked_items.length,
                          ]
                        )}
                  </strong>
                  {lastTrashResult.blocked_items.length > 0 && (
                    <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
                      {lastTrashResult.blocked_items.map((b, i) => (
                        <div key={i} className="muted-sm" style={{ color: "#b45309" }}>
                          <strong>{b.name}:</strong> {b.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </KitCard>
            )}

            {!trashStatus || trashStatus.items.length === 0 ? (
              <KitEmptyState
                icon={<Trash2 size={22} />}
                title={tr("A Kuka üres (vagy nem olvasható)", "Trash is empty (or unreadable)")}
                description={tr(
                  "A CleanPass által Kukába helyezett elemek itt jelennek meg, innen visszaállíthatók vagy biztonságosan üríthetők.",
                  "Items moved to Trash by CleanPass appear here for inspection, restore, or safe emptying."
                )}
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {trashStatus.items.map((ti) => {
                  const checked = selectedTrashPaths.has(ti.path);
                  return (
                    <KitCard
                      key={ti.id}
                      accentColor={ti.locked_by ? "#ef4444" : "#d97706"}
                      padding="10px 14px"
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTrashItem(ti.path)}
                          style={{ marginTop: 4, width: 16, height: 16, flexShrink: 0, cursor: "pointer" }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 13 }}>{ti.name}</strong>
                            <span className="pill-badge muted" style={{ fontSize: 10 }}>
                              {ti.source === "skillpass_trash"
                                ? tr("SkillPass Kuka", "SkillPass Trash")
                                : tr("OS Kuka", "OS Trash")}
                            </span>
                            {ti.locked_by && (
                              <span
                                className="pill-badge"
                                style={{
                                  fontSize: 10,
                                  color: "#dc2626",
                                  background: "rgba(239,68,68,0.12)",
                                }}
                              >
                                <Lock size={10} />
                                <span>{ti.locked_by}</span>
                              </span>
                            )}
                          </div>
                          <KitTruncate
                            text={ti.original_path || ti.path}
                            className="muted-sm"
                            style={{ fontSize: 11, fontFamily: "monospace", marginTop: 2 }}
                          />
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "flex-end",
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          <strong style={{ fontSize: 13 }}>{formatSize(ti.size_bytes)}</strong>
                          <div style={{ display: "flex", gap: 4 }}>
                            {ti.original_path && (
                              <button
                                type="button"
                                className="btn-sm"
                                style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                                onClick={() => void handleRestoreTrashItem(ti.path)}
                              >
                                <RotateCcw size={11} />
                                <span>{tr("Visszaállítás", "Restore")}</span>
                              </button>
                            )}
                            {onOpenInFilePass && (
                              <button
                                type="button"
                                className="btn-sm"
                                style={{ height: 24, fontSize: 11, padding: "0 8px" }}
                                onClick={() => onOpenInFilePass(ti.uri)}
                              >
                                <FolderOpen size={11} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </KitCard>
                  );
                })}
              </div>
            )}

            <div style={{ paddingRight: orbSafeRight }}>
              <KitCard accentColor="#dc2626" padding="14px 16px">
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <KitOptionToggleCard
                    checked={trashLegalAccepted}
                    onChange={setTrashLegalAccepted}
                    icon={<ShieldAlert size={16} color={trashLegalAccepted ? "#dc2626" : "#64748b"} />}
                    title={tr(
                      "Megértettem, hogy a Kuka ürítése végleges és nem vonható vissza",
                      "I understand that emptying Trash is permanent and cannot be undone"
                    )}
                    description={tr(
                      "A CleanPass előbb ellenőrzi a nyitott fájlfoglalásokat (lsof) és feloldja a csak-olvasható biteket (pl. node_modules).",
                      "CleanPass checks open handles (lsof) and normalizes read-only bits (e.g. node_modules) before removal."
                    )}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={emptyingTrash}
                      onClick={() => void handleEmptyTrash(true)}
                    >
                      <Eye size={14} />
                      <span>{tr("Szimuláció (Dry-Run)", "Simulate (Dry-Run)")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!trashLegalAccepted || emptyingTrash}
                      onClick={() => void handleEmptyTrash(false)}
                      style={{
                        background: trashLegalAccepted ? "#dc2626" : undefined,
                      }}
                    >
                      {emptyingTrash ? (
                        <RefreshCw size={14} className="spin" />
                      ) : (
                        <Trash2 size={14} />
                      )}
                      <span>
                        {selectedTrashPaths.size > 0
                          ? trf(
                              "Kijelöltek végleges ürítése ({0})",
                              "Permanently delete selected ({0})",
                              [selectedTrashPaths.size]
                            )
                          : tr("Kuka teljes ürítése", "Empty entire Trash")}
                      </span>
                    </button>
                  </div>
                </div>
              </KitCard>
            </div>
          </div>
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
                      <strong style={{ fontSize: 13 }}>
                        {h.delete_mode === "permanent"
                          ? trf(
                              "{0} felszabadítva · {1} tétel",
                              "{0} freed · {1} items",
                              [formatSize(h.reclaimed_bytes), h.deleted_count]
                            )
                          : trf(
                              "{0} Kukába helyezve · {1} tétel",
                              "{0} moved to Trash · {1} items",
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
