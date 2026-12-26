import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Cloud,
  Copy,
  Download,
  FolderOpen,
  HardDrive,
  History,
  Layers,
  Minimize2,
  MoveRight,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import { consumeAndroidCopyPassPayload } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { estimateTransferEtaSeconds, formatTransferEta } from "../utils/transferEta";
import {
  type AutoFitStrategy,
  CapacityPlannerList,
  type PassHostBridge,
  PassWindowShell,
  TransferPresetBar,
  usePassHost,
} from "../pass-sdk";
import type {
  ConflictPolicy,
  CopyPassInboxPayload,
  CopyPassOsIntegrationStatus,
  CopyPassPlanItem,
  CopyPassPlanResponse,
  CopyPassPreset,
  TransferAuditEntry,
  TransferJob,
  TransferJobCloudSnapshot,
  TransferMode,
  VolumeInfo,
} from "../types/api";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal, normalizeToLocalUri } from "./FolderPickerModal";
import { HelpTip } from "./HelpTip";

export type CopyPassTab = "copy" | "move" | "queue" | "history";

export interface CopyPassViewProps {
  presentation?: "app" | "modal" | "popout";
  hostBridge?: PassHostBridge;
  initialMode?: TransferMode;
  initialTab?: CopyPassTab;
  initialSources?: string[];
  initialDestDir?: string;
  initialVerify?: boolean;
  initialConflict?: ConflictPolicy;
  volumes: VolumeInfo[];
  jobs: TransferJob[];
  authAuthenticated: boolean;
  cloudSyncEnabled: boolean;
  onJobCreated?: (job: TransferJob) => void;
  onJobUpdated?: (job: TransferJob) => void;
  onPauseJob?: (id: string) => void;
  onResumeJob?: (id: string) => void;
  onCancelJob?: (id: string) => void;
  onRestartJob?: (id: string) => void;
  onDeleteJob?: (id: string) => void;
  onRetryFailedJob?: (id: string) => void;
  onDockToBottom?: () => void;
  onClose?: () => void;
  onShowToast?: (msg: string) => void;
}

export const CopyPassView: React.FC<CopyPassViewProps> = ({
  presentation = "app",
  hostBridge,
  initialMode = "copy",
  initialTab,
  initialSources = [],
  initialDestDir = "",
  initialVerify = false,
  initialConflict = "overwrite_newer",
  volumes,
  jobs,
  authAuthenticated,
  cloudSyncEnabled,
  onJobCreated,
  onJobUpdated,
  onPauseJob,
  onResumeJob,
  onCancelJob,
  onRestartJob,
  onDeleteJob,
  onRetryFailedJob,
  onDockToBottom,
  onClose,
  onShowToast,
}) => {
  const { lang, tr, t, bcp47, trf } = useI18n();
  const isHu = lang === "hu";
  const contextBridge = usePassHost();
  const bridge = hostBridge ?? contextBridge;

  const [activeTab, setActiveTab] = useState<CopyPassTab>(initialTab ?? initialMode);
  const mode: TransferMode = activeTab === "move" ? "move" : "copy";

  const [sourceUris, setSourceUris] = useState<string[]>(initialSources);
  const [destDir, setDestDir] = useState<string>(
    initialDestDir || volumes.find((v) => v.uri.startsWith("local://"))?.uri || "local:///"
  );
  const [targetName, setTargetName] = useState<string>(() =>
    initialSources.length === 1
      ? initialSources[0].replace(/\/+$/, "").split("/").pop() || ""
      : ""
  );
  const [origName, setOrigName] = useState<string>(() =>
    initialSources.length === 1
      ? initialSources[0].replace(/\/+$/, "").split("/").pop() || ""
      : ""
  );

  // Planner items + green fit selection
  const [plan, setPlan] = useState<CopyPassPlanResponse | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planErr, setPlanErr] = useState<string | null>(null);
  const [selectedUris, setSelectedUris] = useState<Set<string>>(new Set());
  const [expandedDirs, setExpandedDirs] = useState<Record<string, CopyPassPlanItem[]>>({});
  const [expandingPath, setExpandingPath] = useState<string | null>(null);
  const [fitStrategy, setFitStrategy] = useState<AutoFitStrategy>("order");
  const [batchLaunchedLeftoverNotice, setBatchLaunchedLeftoverNotice] = useState(false);

  // Pickers
  const [destPickerOpen, setDestPickerOpen] = useState(false);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false);

  // Collapsible bottom drawer (Bővebb beállítások)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [verify, setVerify] = useState(initialVerify);
  const [conflict, setConflict] = useState<ConflictPolicy>(initialConflict);
  const [concurrency, setConcurrency] = useState<number>(4);
  const [queueMode, setQueueMode] = useState<"queued" | "parallel">(() => {
    try {
      return window.localStorage.getItem("skillpass_transfer_queue_mode") === "parallel"
        ? "parallel"
        : "queued";
    } catch {
      return "queued";
    }
  });
  const setAndSaveQueueMode = (next: "queued" | "parallel") => {
    setQueueMode(next);
    try {
      window.localStorage.setItem("skillpass_transfer_queue_mode", next);
    } catch {
      // ignore storage errors
    }
  };
  const [maxRetries, setMaxRetries] = useState<number>(1);
  const [stopOnError, setStopOnError] = useState(false);
  const [preserveTimestamps, setPreserveTimestamps] = useState(true);
  const [skipHiddenSystem, setSkipHiddenSystem] = useState(true);
  const [excludeText, setExcludeText] = useState("");
  const [bandwidthMbps, setBandwidthMbps] = useState<number>(0);
  const [syncStateToCloud, setSyncStateToCloud] = useState(
    Boolean(authAuthenticated && cloudSyncEnabled)
  );
  const [launchBehavior, setLaunchBehavior] = useState<"stay" | "dock">(
    presentation === "modal" ? "dock" : "stay"
  );

  // Presets & OS Integration
  const [presets, setPresets] = useState<CopyPassPreset[]>([]);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [osIntegration, setOsIntegration] = useState<CopyPassOsIntegrationStatus | null>(null);
  const [osInstalling, setOsInstalling] = useState(false);

  // Launch state
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Queue retarget state
  const [queueRetargetId, setQueueRetargetId] = useState<string | null>(null);
  const [queueRetargetDest, setQueueRetargetDest] = useState<string>("");

  // Előzmények & Felhő (Audit + Cloud Ledger) state
  const [historyEntries, setHistoryEntries] = useState<TransferAuditEntry[]>([]);
  const [historyCloudCount, setHistoryCloudCount] = useState(0);
  const [cloudSnapshots, setCloudSnapshots] = useState<TransferJobCloudSnapshot[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySyncBusy, setHistorySyncBusy] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<
    "all" | "completed" | "failed" | "deleted_cancelled" | "copy" | "move" | "pq" | "cloud"
  >("all");
  const [historyQuery, setHistoryQuery] = useState("");

  const parsePatterns = (raw: string) =>
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const initialSourcesKey = initialSources.join("\u0000");

  // Sync incoming sources/dest props if modal opens with new selection
  useEffect(() => {
    if (initialSources.length > 0) {
      setSourceUris(initialSources);
      const base =
        initialSources.length === 1
          ? initialSources[0].replace(/\/+$/, "").split("/").pop() || ""
          : "";
      setTargetName(base);
      setOrigName(base);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSourcesKey]);

  useEffect(() => {
    if (initialDestDir) {
      setDestDir(initialDestDir);
    } else if (!destDir && volumes.length > 0) {
      const firstLocal = volumes.find((v) => v.uri.startsWith("local://"));
      if (firstLocal) setDestDir(firstLocal.uri);
    }
  }, [initialDestDir, volumes]);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const refreshHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const [aud, snaps] = await Promise.all([
        bridge.listMergedTransferAudit(300),
        bridge.listCloudTransferBackups().catch(() => [] as TransferJobCloudSnapshot[]),
      ]);
      setHistoryEntries(aud.entries || []);
      setHistoryCloudCount(aud.cloud_count || 0);
      setCloudSnapshots(snaps || []);
    } catch {
      // ignore transient error
    } finally {
      setHistoryLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (activeTab === "history") {
      void refreshHistory();
    }
  }, [activeTab, jobs.length, refreshHistory]);

  // Consume inbox payload on mount / incoming OS right-click or Android Share event
  const ingestInboxPayload = useCallback((p: CopyPassInboxPayload | null | undefined) => {
    if (!p) return;
    if (Array.isArray(p.sources) && p.sources.length > 0) {
      setSourceUris(p.sources.map((s) => normalizeToLocalUri(s)));
      setExpandedDirs({});
    }
    if (p.dest_dir) {
      setDestDir(normalizeToLocalUri(p.dest_dir));
    }
    if (p.mode === "move" || p.mode === "copy") {
      setActiveTab(p.mode);
    }
  }, []);

  useEffect(() => {
    const androidPending = consumeAndroidCopyPassPayload();
    if (androidPending) ingestInboxPayload(androidPending);

    bridge
      .consumeCopyPassInbox(presentation === "modal")
      .then((res) => {
        if (res?.payload && presentation !== "modal") {
          ingestInboxPayload(res.payload);
        }
      })
      .catch(() => {});

    bridge.listPresets().then((list) => setPresets(Array.isArray(list) ? list : [])).catch(() => {});
    bridge.getOsIntegration().then(setOsIntegration).catch(() => {});

    const onAndroidShare = (ev: Event) => {
      const detail = (ev as CustomEvent<CopyPassInboxPayload>).detail;
      ingestInboxPayload(detail);
    };
    window.addEventListener("skillpass:copypass-incoming", onAndroidShare);

    let unlistenTauri: (() => void) | null = null;
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<CopyPassInboxPayload>("copypass-incoming", (ev) => {
            ingestInboxPayload(ev.payload);
          })
        )
        .then((fn) => {
          unlistenTauri = fn;
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("skillpass:copypass-incoming", onAndroidShare);
      unlistenTauri?.();
    };
  }, [bridge, ingestInboxPayload, presentation]);

  // Recalculate CopyPass plan whenever sources, destDir, or skip/exclude filters change
  const refreshPlan = useCallback(async () => {
    if (sourceUris.length === 0) {
      // Still query free space on destDir cleanly
      try {
        const res = await bridge.planCapacity({
          sources: [],
          dest_dir: destDir,
          expand_single_dir: false,
          skip_hidden_system: skipHiddenSystem,
          exclude_patterns: parsePatterns(excludeText),
        });
        const items = Array.isArray(res?.items) ? res.items : [];
        setPlan({ ...res, items });
      } catch {
        setPlan(null);
      }
      return;
    }

    setPlanLoading(true);
    setPlanErr(null);
    try {
      const res = await bridge.planCapacity({
        sources: sourceUris,
        dest_dir: destDir,
        expand_single_dir: false,
        skip_hidden_system: skipHiddenSystem,
        exclude_patterns: parsePatterns(excludeText),
      });
      const items = Array.isArray(res?.items) ? res.items : [];
      setPlan({ ...res, items });
      setSelectedUris((prev) => {
        const validUris = new Set(items.map((i) => i.uri));
        const kept = new Set(Array.from(prev).filter((u) => validUris.has(u)));
        // Preserve already-selected subfolder children too
        for (const children of Object.values(expandedDirs)) {
          for (const ch of children) {
            if (prev.has(ch.uri)) kept.add(ch.uri);
          }
        }
        if (kept.size === 0 && items.length > 0) {
          return new Set(items.map((i) => i.uri));
        }
        return kept;
      });
    } catch (err) {
      setPlanErr(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanLoading(false);
    }
  }, [bridge, sourceUris, destDir, skipHiddenSystem, excludeText]);

  useEffect(() => {
    const tmr = window.setTimeout(() => {
      void refreshPlan();
    }, 150);
    return () => window.clearTimeout(tmr);
  }, [refreshPlan]);

  // Compute flat list of selectable items (root items + currently expanded children replacing their parent if expanded cleanly, or kept hierarchical)
  const displayRows = useMemo(() => {
    const rows: Array<{ item: CopyPassPlanItem; depth: number; parentUri?: string }> = [];
    for (const item of plan?.items ?? []) {
      rows.push({ item, depth: 0 });
      const kids = expandedDirs[item.uri];
      if (kids) {
        for (const ch of kids) {
          rows.push({ item: ch, depth: 1, parentUri: item.uri });
        }
      }
    }
    return rows;
  }, [plan, expandedDirs]);

  // Effective leaf items to avoid double-counting parent + child:
  // If a parent folder is expanded and ANY of its children are toggled independently,
  // or if parent itself is unchecked while children are checked, derive the true selected URI list cleanly.
  const effectiveSelection = useMemo(() => {
    const urisToTransfer: string[] = [];
    const seen = new Set<string>();
    const perRowFit = new Map<
      string,
      { fitStatus: "fit" | "overflow" | "can_fit" | "too_big"; cumulativeAfter: number }
    >();

    const freeBytes =
      plan && plan.dest_total_bytes > 0 ? plan.dest_free_bytes : Number.MAX_SAFE_INTEGER;

    let selectedBytes = 0;
    let selectedFiles = 0;
    let fittingBytes = 0;
    let overflowBytes = 0;

    // First pass: collect checked top-level or expanded-child items without double-counting
    for (const it of plan?.items ?? []) {
      const kids = expandedDirs[it.uri];
      if (kids && kids.length > 0) {
        const someChildUnchecked = kids.some((k) => !selectedUris.has(k.uri));
        const someChildChecked = kids.some((k) => selectedUris.has(k.uri));
        if (selectedUris.has(it.uri) && !someChildUnchecked) {
          if (!seen.has(it.uri)) {
            seen.add(it.uri);
            urisToTransfer.push(it.uri);
            selectedBytes += it.size_bytes;
            selectedFiles += it.file_count;
            const prevBytes = fittingBytes + overflowBytes;
            if (prevBytes + it.size_bytes <= freeBytes) {
              fittingBytes += it.size_bytes;
              perRowFit.set(it.uri, { fitStatus: "fit", cumulativeAfter: fittingBytes });
              for (const k of kids) {
                perRowFit.set(k.uri, { fitStatus: "fit", cumulativeAfter: fittingBytes });
              }
            } else {
              overflowBytes += it.size_bytes;
              perRowFit.set(it.uri, {
                fitStatus: "overflow",
                cumulativeAfter: fittingBytes + overflowBytes,
              });
              for (const k of kids) {
                perRowFit.set(k.uri, {
                  fitStatus: "overflow",
                  cumulativeAfter: fittingBytes + overflowBytes,
                });
              }
            }
          }
          continue;
        }
        if (someChildChecked) {
          for (const k of kids) {
            if (selectedUris.has(k.uri) && !seen.has(k.uri)) {
              seen.add(k.uri);
              urisToTransfer.push(k.uri);
              selectedBytes += k.size_bytes;
              selectedFiles += k.file_count;
              if (fittingBytes + overflowBytes + k.size_bytes <= freeBytes) {
                fittingBytes += k.size_bytes;
                perRowFit.set(k.uri, { fitStatus: "fit", cumulativeAfter: fittingBytes });
              } else {
                overflowBytes += k.size_bytes;
                perRowFit.set(k.uri, {
                  fitStatus: "overflow",
                  cumulativeAfter: fittingBytes + overflowBytes,
                });
              }
            }
          }
          continue;
        }
      }

      if (selectedUris.has(it.uri) && !seen.has(it.uri)) {
        seen.add(it.uri);
        urisToTransfer.push(it.uri);
        selectedBytes += it.size_bytes;
        selectedFiles += it.file_count;
        if (fittingBytes + overflowBytes + it.size_bytes <= freeBytes) {
          fittingBytes += it.size_bytes;
          perRowFit.set(it.uri, { fitStatus: "fit", cumulativeAfter: fittingBytes });
        } else {
          overflowBytes += it.size_bytes;
          perRowFit.set(it.uri, {
            fitStatus: "overflow",
            cumulativeAfter: fittingBytes + overflowBytes,
          });
        }
      }
    }

    // Second pass: classify unchecked items as "can_fit" (Zöldíthető!) vs "too_big"
    const remainingFree = Math.max(0, freeBytes - selectedBytes);
    for (const row of displayRows) {
      if (!perRowFit.has(row.item.uri)) {
        const canFit = row.item.size_bytes <= remainingFree;
        perRowFit.set(row.item.uri, {
          fitStatus: canFit ? "can_fit" : "too_big",
          cumulativeAfter: selectedBytes + row.item.size_bytes,
        });
      }
    }

    const uncheckedRootItems = (plan?.items ?? []).filter((it) => {
      const kids = expandedDirs[it.uri];
      if (kids && kids.length > 0) {
        return kids.some((k) => !selectedUris.has(k.uri));
      }
      return !selectedUris.has(it.uri);
    });

    return {
      urisToTransfer,
      selectedBytes,
      selectedFiles,
      fittingBytes,
      overflowBytes,
      remainingFree:
        plan && plan.dest_total_bytes > 0 ? Math.max(0, plan.dest_free_bytes - selectedBytes) : 0,
      hasOverflow: overflowBytes > 0,
      perRowFit,
      uncheckedCount: uncheckedRootItems.length,
    };
  }, [plan, expandedDirs, selectedUris, displayRows]);

  const toggleItem = (item: CopyPassPlanItem, parentUri?: string) => {
    setBatchLaunchedLeftoverNotice(false);
    setSelectedUris((prev) => {
      const next = new Set(prev);
      const checked = next.has(item.uri);
      if (checked) {
        next.delete(item.uri);
        if (expandedDirs[item.uri]) {
          for (const k of expandedDirs[item.uri]) next.delete(k.uri);
        }
        if (parentUri) next.delete(parentUri);
      } else {
        next.add(item.uri);
        if (expandedDirs[item.uri]) {
          for (const k of expandedDirs[item.uri]) next.add(k.uri);
        }
        if (parentUri && expandedDirs[parentUri]?.every((k) => next.has(k.uri))) {
          next.add(parentUri);
        }
      }
      return next;
    });
  };

  const toggleExpandDir = async (item: CopyPassPlanItem) => {
    if (!item.is_dir) return;
    if (expandedDirs[item.uri]) {
      setExpandedDirs((prev) => {
        const next = { ...prev };
        delete next[item.uri];
        return next;
      });
      return;
    }
    setExpandingPath(item.uri);
    try {
      const sub = await bridge.planCapacity({
        sources: [item.uri],
        dest_dir: destDir,
        expand_single_dir: true,
        skip_hidden_system: skipHiddenSystem,
        exclude_patterns: parsePatterns(excludeText),
      });
      setExpandedDirs((prev) => ({ ...prev, [item.uri]: sub.items }));
      if (selectedUris.has(item.uri)) {
        setSelectedUris((prev) => {
          const next = new Set(prev);
          for (const ch of sub.items) next.add(ch.uri);
          return next;
        });
      }
    } finally {
      setExpandingPath(null);
    }
  };

  const handleAutoFitGreen = () => {
    if (!plan) return;
    setBatchLaunchedLeftoverNotice(false);
    const budget =
      plan.dest_total_bytes > 0 ? plan.dest_free_bytes : Number.MAX_SAFE_INTEGER;
    const pool = [...plan.items];
    if (fitStrategy === "most_files") {
      pool.sort((a, b) => a.size_bytes - b.size_bytes);
    } else if (fitStrategy === "largest_first") {
      pool.sort((a, b) => b.size_bytes - a.size_bytes);
    }
    let acc = 0;
    const picked = new Set<string>();
    for (const it of pool) {
      if (acc + it.size_bytes <= budget) {
        acc += it.size_bytes;
        picked.add(it.uri);
        if (expandedDirs[it.uri]) {
          for (const k of expandedDirs[it.uri]) picked.add(k.uri);
        }
      }
    }
    setSelectedUris(picked);
  };

  const handleKeepOnlyGreen = () => {
    if (!plan) return;
    const kept = new Set<string>();
    for (const [uri, info] of effectiveSelection.perRowFit.entries()) {
      if (selectedUris.has(uri) && info.fitStatus === "fit") {
        kept.add(uri);
      }
    }
    setSelectedUris(kept);
  };

  const handleSelectRemainingForNextDrive = () => {
    if (!plan) return;
    setBatchLaunchedLeftoverNotice(false);
    const next = new Set<string>();
    for (const it of plan.items) {
      const kids = expandedDirs[it.uri];
      if (kids && kids.length > 0) {
        let allKidsUnchecked = true;
        for (const k of kids) {
          if (!selectedUris.has(k.uri)) {
            next.add(k.uri);
          } else {
            allKidsUnchecked = false;
          }
        }
        if (allKidsUnchecked) next.add(it.uri);
      } else if (!selectedUris.has(it.uri)) {
        next.add(it.uri);
      }
    }
    setSelectedUris(next);
  };

  const handleStartTransfer = async (forceDock?: boolean) => {
    if (effectiveSelection.urisToTransfer.length === 0) {
      setPlanErr(
        tr(
          "Jelölj ki legalább 1 beleférő fájlt vagy mappát!",
          "Select at least 1 file or folder to transfer."
        )
      );
      return;
    }
    setSubmitting(true);
    setPlanErr(null);
    setStatusMsg(null);
    try {
      // Preserve selected root folder name when transferring a subset of children from a single expanded folder
      let effectiveDestDir = destDir.trim();
      if (
        sourceUris.length === 1 &&
        expandedDirs[sourceUris[0]] &&
        !effectiveSelection.urisToTransfer.includes(sourceUris[0])
      ) {
        const rootBase = sourceUris[0].replace(/[\\/]+$/, "").split(/[\\/]/).pop();
        if (rootBase && !effectiveDestDir.replace(/[\\/]+$/, "").endsWith(`/${rootBase}`)) {
          effectiveDestDir = `${effectiveDestDir.replace(/[\\/]+$/, "")}/${rootBase}`;
        }
      }
      const isSingleRenamed =
        effectiveSelection.urisToTransfer.length === 1 &&
        sourceUris.length === 1 &&
        targetName.trim() &&
        targetName.trim() !== origName;
      const job = await bridge.startTransfer({
        sources: effectiveSelection.urisToTransfer,
        dest_dir: effectiveDestDir,
        mode,
        verify_after_copy: verify,
        conflict_policy: conflict,
        target_name: isSingleRenamed ? targetName.trim() : undefined,
        options: {
          concurrency,
          max_retries: maxRetries,
          stop_on_error: stopOnError,
          preserve_timestamps: preserveTimestamps,
          skip_hidden_system: skipHiddenSystem,
          exclude_patterns: parsePatterns(excludeText),
          bandwidth_limit_mbps: bandwidthMbps,
          sync_state_to_cloud: syncStateToCloud,
          queue_mode: queueMode,
        },
      });
      onJobCreated?.(job);
      const shouldDock = forceDock ?? launchBehavior === "dock";
      if (shouldDock && onDockToBottom) {
        onDockToBottom();
        onShowToast?.(
          trf("{0} elindítva és letéve az alsó sávba!", "{0} started and docked to bottom bar!", [
            mode === "move" ? tr("Áthelyezés", "Move") : tr("Másolás", "Copy"),
          ])
        );
        return;
      }
      if (effectiveSelection.uncheckedCount > 0) {
        setBatchLaunchedLeftoverNotice(true);
      }
      setStatusMsg(
        trf("Elindítva ({0} fájl). Indíthatsz újabbat párhuzamosan más meghajtóra is!", "Started ({0} files). You can start another job in parallel!", [effectiveSelection.selectedFiles.toLocaleString(bcp47)])
      );
      setActiveTab("queue");
    } catch (err) {
      setPlanErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePopOutWindow = async () => {
    try {
      await bridge.pushCopyPassInbox({
        sources:
          effectiveSelection.urisToTransfer.length > 0
            ? effectiveSelection.urisToTransfer
            : sourceUris,
        dest_dir: destDir,
        mode,
      });
      await bridge.openStandaloneWindow("copypass", "SkillPass · CopyPass");
      if (presentation === "modal") onClose?.();
    } catch (err) {
      setPlanErr(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSavePreset = async () => {
    const cleanName = presetNameDraft.trim();
    if (!cleanName) return;
    try {
      const saved = await bridge.savePreset({
        id: `cp-${Date.now()}`,
        name: cleanName,
        mode,
        dest_dir: destDir,
        verify_after_copy: verify,
        conflict_policy: conflict,
        options: {
          concurrency,
          max_retries: maxRetries,
          stop_on_error: stopOnError,
          preserve_timestamps: preserveTimestamps,
          skip_hidden_system: skipHiddenSystem,
          exclude_patterns: parsePatterns(excludeText),
          bandwidth_limit_mbps: bandwidthMbps,
          sync_state_to_cloud: syncStateToCloud,
          queue_mode: queueMode,
        },
        updated_at_ms: Date.now(),
      });
      setPresets((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
      setPresetNameDraft("");
      setStatusMsg(trf("Sablon mentve: {0}", "Preset saved: {0}", [saved.name]));
    } catch (err) {
      setPlanErr(err instanceof Error ? err.message : String(err));
    }
  };

  const applyPreset = (p: CopyPassPreset) => {
    setActiveTab(p.mode === "move" ? "move" : "copy");
    if (p.dest_dir) setDestDir(p.dest_dir);
    setVerify(p.verify_after_copy);
    setConflict(p.conflict_policy);
    setConcurrency(p.options.concurrency ?? 4);
    setMaxRetries(p.options.max_retries ?? 1);
    setStopOnError(Boolean(p.options.stop_on_error));
    setPreserveTimestamps(p.options.preserve_timestamps ?? true);
    setSkipHiddenSystem(Boolean(p.options.skip_hidden_system));
    setExcludeText((p.options.exclude_patterns || []).join(", "));
    setBandwidthMbps(p.options.bandwidth_limit_mbps ?? 0);
    setSyncStateToCloud(Boolean(p.options.sync_state_to_cloud));
    setStatusMsg(trf("Sablon betöltve: {0}", "Loaded preset: {0}", [p.name]));
  };

  const localVolumes = volumes.filter((v) => v.uri.startsWith("local://"));
  const destTotal = plan?.dest_total_bytes || 0;
  const destUsed = destTotal > 0 ? Math.max(0, destTotal - (plan?.dest_free_bytes || 0)) : 0;
  const pctUsedBefore = destTotal > 0 ? (destUsed / destTotal) * 100 : 0;
  const pctFit =
    destTotal > 0
      ? Math.min(100 - pctUsedBefore, (effectiveSelection.fittingBytes / destTotal) * 100)
      : 0;
  const pctOverflow =
    destTotal > 0
      ? Math.min(
          Math.max(0, 100 - pctUsedBefore - pctFit),
          (effectiveSelection.overflowBytes / destTotal) * 100
        )
      : 0;

  const activeJobCount = jobs.filter(
    (j) => j.status === "running" || j.status === "queued" || j.status === "paused"
  ).length;

  const shellTabs = [
    { id: "copy", label: tr("Másolás", "Copy"), icon: <Copy size={13} /> },
    { id: "move", label: tr("Áthelyezés", "Move"), icon: <MoveRight size={13} /> },
    {
      id: "queue",
      label: trf("Aktív & Sor ({0})", "Queue & Jobs ({0})", [jobs.length]),
      icon: <Layers size={13} />,
      badge: activeJobCount,
    },
    {
      id: "history",
      label: tr("Előzmények & Felhő", "History & Cloud"),
      icon: <History size={13} />,
      badge: historyEntries.length > 0 ? historyEntries.length : undefined,
    },
  ];

  const isPlannerTab = activeTab === "copy" || activeTab === "move";

  return (
    <PassWindowShell
      presentation={presentation}
      title="CopyPass"
      badgeText={tr("Tárhely-tervező & SafeCopy BLAKE3", "Smart Capacity & SafeCopy")}
      subtitle={tr(
        "Zöld kijelöléssel előre megtervezheted mi fér rá a cél meghajtóra, újraindíthatod és felhőben követheted a mozgásokat.",
        "Plan what fits in green, restart/resume transfers, and trace every movement in cloud."
      )}
      icon={<Copy size={16} />}
      tabs={shellTabs}
      activeTabId={activeTab}
      onSelectTab={(tid) => setActiveTab(tid as CopyPassTab)}
      onPopOut={handlePopOutWindow}
      onDockToBottom={onDockToBottom}
      onClose={onClose}
      popOutLabel={tr("Külön ablak", "Pop out")}
      dockLabel={tr("Letétel alulra", "Dock bottom")}
      cancelLabel={t("modal.cancel")}
      footer={
        isPlannerTab ? (
          <div className="modal-footer">
            <div className="muted-sm">
              {effectiveSelection.selectedFiles.toLocaleString(bcp47)} {tr("fájl", "files")} ·{" "}
              {fmtBytes(effectiveSelection.selectedBytes)}
            </div>
            <div className="modal-actions">
              {presentation === "modal" && onClose && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={onClose}
                  disabled={submitting}
                >
                  {t("modal.cancel")}
                </button>
              )}
              {onDockToBottom && launchBehavior !== "dock" && (
                <button
                  type="button"
                  className="btn-sm"
                  disabled={submitting || effectiveSelection.urisToTransfer.length === 0}
                  onClick={() => void handleStartTransfer(true)}
                >
                  <Minimize2 size={12} />{" "}
                  {tr("Indítás & letétel alulra", "Start & Dock Bottom")}
                </button>
              )}
              <button
                type="button"
                className="btn-sm primary"
                disabled={submitting || effectiveSelection.urisToTransfer.length === 0}
                onClick={() => void handleStartTransfer()}
              >
                {submitting
                  ? tr("Indítás...", "Starting...")
                  : mode === "move"
                    ? tr("Áthelyezés indítása", "Start Move")
                    : tr("Másolás indítása", "Start Copy")}
              </button>
            </div>
          </div>
        ) : undefined
      }
    >

      {isPlannerTab ? (
        <div className="copypass-body">
          {/* Destination & Quick Volumes */}
          <div className="copypass-card">
            <div className="copypass-dest-row">
              <label className="modal-field" style={{ flex: "1 1 320px", marginBottom: 0 }}>
                <span>{tr("Cél meghajtó / mappa:", "Destination drive / folder:")}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    style={{ flex: 1, minWidth: 0 }}
                    value={destDir}
                    onChange={(e) => setDestDir(e.target.value)}
                    placeholder="local:///Volumes/..."
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => setDestPickerOpen(true)}
                  >
                    <FolderOpen size={13} /> {tr("Tallózás", "Browse")}
                  </button>
                </div>
              </label>

              {effectiveSelection.urisToTransfer.length === 1 &&
                sourceUris.length === 1 && (
                  <label className="modal-field" style={{ flex: "0 1 230px", marginBottom: 0 }}>
                    <span>{tr("Cél átnevezés (opcionális):", "Rename target:")}</span>
                    <input
                      value={targetName}
                      onChange={(e) => setTargetName(e.target.value)}
                    />
                  </label>
                )}
            </div>

            {localVolumes.length > 0 && (
              <div className="transfer-vol-chips" style={{ marginTop: 8 }}>
                {localVolumes.map((v) => {
                  const active = destDir === v.uri || destDir.startsWith(`${v.uri}/`);
                  const low = v.total_bytes > 0 && v.available_bytes < 1024 * 1024 * 100;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      className={`transfer-vol-chip ${active ? "active" : ""} ${low ? "low" : ""}`}
                      onClick={() => setDestDir(v.uri)}
                      title={v.mount_path}
                    >
                      <HardDrive size={12} />
                      <span>{v.label}</span>
                      <span className="muted-sm">{fmtBytes(v.available_bytes)}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Capacity Planner Meter */}
            <div className="copypass-cap-summary" style={{ marginTop: 10 }}>
              <div className="copypass-cap-numbers">
                <span>
                  {tr("Kijelölve:", "Selected:")}{" "}
                  <strong>
                    {effectiveSelection.selectedFiles.toLocaleString(bcp47)} {tr("fájl", "files")}
                  </strong>{" "}
                  · <strong>{fmtBytes(effectiveSelection.selectedBytes)}</strong>
                </span>
                <span>
                  {plan?.dest_volume_label || "?"}:{" "}
                  <strong className={effectiveSelection.hasOverflow ? "err-txt" : "ok-txt"}>
                    {fmtBytes(plan?.dest_free_bytes ?? 0)} {tr("szabad", "free")}
                  </strong>
                  {destTotal > 0 && (
                    <>
                      {" "}
                      · {tr("Marad:", "Remaining:")}{" "}
                      <strong>{fmtBytes(effectiveSelection.remainingFree)}</strong>
                    </>
                  )}
                </span>
              </div>

              {destTotal > 0 && (
                <div className="copypass-cap-track" title={`${pctFit.toFixed(1)}%`}>
                  <div
                    className="copypass-cap-seg used"
                    style={{ width: `${pctUsedBefore}%` }}
                  />
                  <div
                    className="copypass-cap-seg fit"
                    style={{ width: `${pctFit}%` }}
                  />
                  <div
                    className="copypass-cap-seg overflow"
                    style={{ width: `${pctOverflow}%` }}
                  />
                </div>
              )}

              {effectiveSelection.hasOverflow && (
                <div className="copypass-overflow-alert">
                  <AlertTriangle size={14} />
                  <span>
                    {trf(
                      "Túllépés: {0}-tal több van kijelölve, mint amennyi elfér ({1}). Kattints az „Automatikus kitöltés (ami belefér)” vagy „Csak a beleférők” gombra!",
                      'Overflow by {0} (free space: {1}). Click "Auto-Fill What Fits" or "Keep Green Only".',
                      [
                        fmtBytes(effectiveSelection.overflowBytes),
                        fmtBytes(plan?.dest_free_bytes ?? 0),
                      ]
                    )}
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Reusable Green/Overflow Capacity Planner List */}
          <CapacityPlannerList
            isHu={isHu}
            plan={plan}
            planLoading={planLoading}
            displayRows={displayRows}
            selectedUris={selectedUris}
            expandedDirs={expandedDirs}
            expandingPath={expandingPath}
            fitStrategy={fitStrategy}
            onChangeFitStrategy={setFitStrategy}
            hasOverflow={effectiveSelection.hasOverflow}
            uncheckedCount={effectiveSelection.uncheckedCount}
            perRowFit={effectiveSelection.perRowFit}
            batchLaunchedLeftoverNotice={batchLaunchedLeftoverNotice}
            onAutoFitGreen={handleAutoFitGreen}
            onKeepOnlyGreen={handleKeepOnlyGreen}
            onSelectAll={() =>
              setSelectedUris(new Set((plan?.items ?? []).map((i) => i.uri)))
            }
            onSelectNone={() => setSelectedUris(new Set())}
            onSelectRemainingForNextDrive={handleSelectRemainingForNextDrive}
            onAddSourcesClick={() => setSourcePickerOpen(true)}
            onRefreshPlan={() => void refreshPlan()}
            onToggleItem={toggleItem}
            onToggleExpandDir={(it) => void toggleExpandDir(it)}
            onRemoveRootSource={(uri) =>
              setSourceUris((prev) => prev.filter((u) => u !== uri))
            }
          />

          {/* Collapsible Bottom Drawer: Advanced Settings */}
          <div className="copypass-adv-drawer">
            <button
              type="button"
              className="copypass-adv-toggle"
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <SlidersHorizontal size={13} />
                <strong>
                  {tr("Bővebb beállítások, Sablonok & Jobbklikk integráció", "Advanced Settings, Presets & OS Integration")}
                </strong>
              </span>
              {advancedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {advancedOpen && (
              <div className="copypass-adv-content">
                <div className="transfer-options-grid">
                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {t("modal.conflict_label")}
                      <HelpTip text={t("help.conflict_policy")} />
                    </span>
                    <select
                      value={conflict}
                      onChange={(e) => setConflict(e.target.value as ConflictPolicy)}
                    >
                      <option value="overwrite_newer">{t("modal.conflict.overwrite_newer")}</option>
                      <option value="overwrite">{t("modal.conflict.overwrite")}</option>
                      <option value="skip">{t("modal.conflict.skip")}</option>
                      <option value="rename">{t("modal.conflict.rename")}</option>
                    </select>
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Hiba kezelése:", "On error:")}</span>
                    <select
                      value={stopOnError ? "stop" : "continue"}
                      onChange={(e) => setStopOnError(e.target.value === "stop")}
                    >
                      <option value="continue">
                        {tr(
                          "Folytatás (helyhiánynál automatikus szünet)",
                          "Continue (auto-pause on disk full)"
                        )}
                      </option>
                      <option value="stop">
                        {tr("Megállás első hibánál", "Pause on first error")}
                      </option>
                    </select>
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Párhuzamos szálak:", "Concurrency:")}</span>
                    <select
                      value={concurrency}
                      onChange={(e) => setConcurrency(Number(e.target.value))}
                    >
                      <option value={1}>1 ({tr("kímélő / USB", "gentle")})</option>
                      <option value={2}>2</option>
                      <option value={4}>4 ({tr("ajánlott", "recommended")})</option>
                      <option value={6}>6 ({tr("gyors NVMe", "fast NVMe")})</option>
                    </select>
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Automatikus újrapróbálás:", "Auto retries:")}</span>
                    <select
                      value={maxRetries}
                      onChange={(e) => setMaxRetries(Number(e.target.value))}
                    >
                      <option value={0}>0</option>
                      <option value={1}>1</option>
                      <option value={2}>2</option>
                      <option value={3}>3</option>
                    </select>
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Sebességkorlát:", "Bandwidth cap:")}</span>
                    <select
                      value={bandwidthMbps}
                      onChange={(e) => setBandwidthMbps(Number(e.target.value))}
                    >
                      <option value={0}>{tr("Korlátlan", "Unlimited")}</option>
                      <option value={25}>25 MB/s</option>
                      <option value={50}>50 MB/s</option>
                      <option value={100}>100 MB/s</option>
                      <option value={250}>250 MB/s</option>
                    </select>
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Kizárási minták:", "Exclude patterns:")}</span>
                    <input
                      value={excludeText}
                      onChange={(e) => setExcludeText(e.target.value)}
                      placeholder="*.tmp, node_modules"
                    />
                  </label>

                  <label className="modal-field" style={{ marginBottom: 0 }}>
                    <span>{tr("Indítás utáni ablak-mód:", "Window mode on start:")}</span>
                    <select
                      value={launchBehavior}
                      onChange={(e) => setLaunchBehavior(e.target.value as "stay" | "dock")}
                    >
                      <option value="stay">
                        {tr(
                          "Maradjon nyitva külön CopyPass ablakként (több feladat is futhat)",
                          "Stay open in CopyPass (multi-job ready)"
                        )}
                      </option>
                      <option value="dock">
                        {tr("Letétel alulra az átviteli sávba", "Dock to bottom transfer bar")}
                      </option>
                    </select>
                  </label>
                </div>

                <div
                  role="radiogroup"
                  aria-label={tr("Feladat ütemezése", "Transfer job scheduling")}
                  style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={queueMode === "queued"}
                    className={`btn-sm ${queueMode === "queued" ? "primary" : ""}`}
                    onClick={() => setAndSaveQueueMode("queued")}
                  >
                    {tr("Sorba állítás (egymás után)", "Queue (sequential)")}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={queueMode === "parallel"}
                    className={`btn-sm ${queueMode === "parallel" ? "primary" : ""}`}
                    onClick={() => setAndSaveQueueMode("parallel")}
                  >
                    {tr("Párhuzamos indítás", "Start in parallel")}
                  </button>
                </div>

                <div className="transfer-checks-grid" style={{ marginTop: 10 }}>
                  <label className="modal-check" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={verify}
                      onChange={(e) => setVerify(e.target.checked)}
                    />
                    <span>{t("modal.verify_check")}</span>
                    <HelpTip text={t("help.verify_blake3")} />
                  </label>
                  <label className="modal-check" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={preserveTimestamps}
                      onChange={(e) => setPreserveTimestamps(e.target.checked)}
                    />
                    <span>{tr("Időbélyegek megőrzése", "Preserve timestamps")}</span>
                  </label>
                  <label className="modal-check" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={skipHiddenSystem}
                      onChange={(e) => setSkipHiddenSystem(e.target.checked)}
                    />
                    <span>
                      {tr(
                        "Rendszerfájlok kihagyása (.DS_Store, ._*)",
                        "Skip hidden system junk (.DS_Store, ._*)"
                      )}
                    </span>
                  </label>
                  <label className="modal-check" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={syncStateToCloud}
                      onChange={(e) => setSyncStateToCloud(e.target.checked)}
                    />
                    <Cloud size={13} />
                    <span>
                      {tr(
                        "Állapot automatikus mentése SkillPass.space felhőbe",
                        "Auto-backup job state to SkillPass.space"
                      )}
                    </span>
                  </label>
                </div>

                {/* Reusable CopyPass Presets */}
                <TransferPresetBar
                  isHu={isHu}
                  presets={presets}
                  presetNameDraft={presetNameDraft}
                  onChangePresetNameDraft={setPresetNameDraft}
                  onSavePreset={() => void handleSavePreset()}
                  onApplyPreset={applyPreset}
                  onDeletePreset={(id) => {
                    void bridge.deletePreset(id).then(() => {
                      setPresets((prev) => prev.filter((x) => x.id !== id));
                    });
                  }}
                />

                {/* OS Right-Click / Share Integration */}
                {osIntegration && (
                  <div className="copypass-subpanel">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 12 }}>{osIntegration.label}</strong>
                        <div className="muted-sm">{osIntegration.detail}</div>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        {osIntegration.can_install && (
                          <button
                            type="button"
                            className={`btn-sm ${osIntegration.installed ? "" : "primary"}`}
                            disabled={osInstalling}
                            onClick={async () => {
                              setOsInstalling(true);
                              try {
                                await bridge.installOsIntegration();
                                const refreshed = await bridge.getOsIntegration();
                                setOsIntegration(refreshed);
                                setStatusMsg(
                                  tr("Rendszer jobbklikk menü telepítve!", "OS context menu installed!")
                                );
                              } catch (err) {
                                setPlanErr(err instanceof Error ? err.message : String(err));
                              } finally {
                                setOsInstalling(false);
                              }
                            }}
                          >
                            {osIntegration.installed
                              ? tr("✓ Telepítve (Újratelepítés)", "✓ Installed (Reinstall)")
                              : tr("Jobbklikk menü telepítése", "Install OS Right-Click")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => {
                            const regText = [
                              "Windows Registry Editor Version 5.00",
                              "",
                              '[HKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\SkillPassCopyPass]',
                              '@="Küldés CopyPass-be (SkillPass Space)"',
                              '"Icon"="%LOCALAPPDATA%\\\\SkillPass Space\\\\SkillPass Space.exe"',
                              '[HKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\SkillPassCopyPass\\command]',
                              '@="\\"%LOCALAPPDATA%\\\\SkillPass Space\\\\SkillPass Space.exe\\" --copypass \\"%1\\""',
                              "",
                              '[HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\SkillPassCopyPass]',
                              '@="Küldés CopyPass-be (SkillPass Space)"',
                              '[HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\SkillPassCopyPass\\command]',
                              '@="\\"%LOCALAPPDATA%\\\\SkillPass Space\\\\SkillPass Space.exe\\" --copypass \\"%1\\""',
                              "",
                            ].join("\n");
                            const blob = new Blob([regText], { type: "text/plain;charset=utf-8" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = "copypass-context-menu.reg";
                            a.click();
                            URL.revokeObjectURL(url);
                            setStatusMsg(
                              tr("Windows .reg fájl letöltve!", "Windows .reg file downloaded!")
                            );
                          }}
                        >
                          <Download size={12} /> {tr("Windows .reg", "Windows .reg")}
                        </button>
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={async () => {
                            const script = [
                              "#!/usr/bin/env bash",
                              "set -euo pipefail",
                              'if [ "$#" -eq 0 ]; then exit 0; fi',
                              'open -a "SkillPass Space" --args --copypass "$@"',
                              "",
                            ].join("\n");
                            try {
                              await navigator.clipboard.writeText(script);
                              setStatusMsg(
                                tr(
                                  "macOS Finder Quick Action szkript a vágólapra másolva!",
                                  "macOS Finder Quick Action script copied to clipboard!"
                                )
                              );
                            } catch (err) {
                              setPlanErr(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          <Copy size={12} /> {tr("macOS Quick Action", "macOS Quick Action")}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {planErr && <div className="pane-empty err">{planErr}</div>}
          {statusMsg && <div className="dict-status">{statusMsg}</div>}
        </div>
      ) : activeTab === "queue" ? (
        /* Aktív & Sor (Multi-Job Queue) */
        <div className="copypass-body">
          {jobs.length === 0 ? (
            <div className="pane-empty">
              {tr("Jelenleg nincs aktív vagy korábbi CopyPass feladat.", "No transfer jobs in queue yet.")}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {jobs.map((job) => {
                const pending =
                  job.pending_files ??
                  Math.max(
                    0,
                    job.total_files -
                      job.completed_files -
                      job.failed_files -
                      job.skipped_files
                  );
                const pct =
                  job.total_bytes > 0
                    ? Math.min(100, Math.round((job.bytes_done / job.total_bytes) * 100))
                    : job.completed_files > 0
                      ? 100
                      : 0;
                const active =
                  job.status === "running" ||
                  job.status === "queued" ||
                  job.status === "paused";
                const jobEta = formatTransferEta(estimateTransferEtaSeconds(job), tr, trf);
                return (
                  <div key={job.id} className="copypass-card">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong>
                          {job.label ||
                            (job.mode === "move" ? tr("Áthelyezés", "Move") : tr("Másolás", "Copy"))}
                        </strong>{" "}
                        <span className="pill-badge">{job.status}</span>
                        <div className="muted-sm">
                          {job.completed_files.toLocaleString(bcp47)}/
                          {job.total_files.toLocaleString(bcp47)} {tr("fájl", "files")} ·{" "}
                          {fmtBytes(job.bytes_done)} / {fmtBytes(job.total_bytes)} ({pct}%)
                          {job.failed_files > 0 &&
                            ` · ${job.failed_files.toLocaleString(bcp47)} ${tr("hiba", "failed")}`}
                          {pending > 0 &&
                            ` · ${pending.toLocaleString(bcp47)} ${tr("függőben", "pending")}`}
                          {job.speed_bps > 0 && ` · ${fmtBytes(job.speed_bps)}/s`}
                          {jobEta && ` · ${trf("{0} hátra", "{0} left", [jobEta])}`}
                        </div>
                        {job.dest_dir && (
                          <div className="muted-sm">
                            <code>{job.source_summary || "?"} → {job.dest_dir}</code>
                          </div>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {active &&
                          (job.status === "paused" ? (
                            <button
                              className="btn-sm primary"
                              onClick={() => onResumeJob?.(job.id)}
                            >
                              <Play size={12} /> {t("transfer.resume")}
                            </button>
                          ) : (
                            <button className="btn-sm" onClick={() => onPauseJob?.(job.id)}>
                              <Pause size={12} /> {t("transfer.pause")}
                            </button>
                          ))}
                        {active && (
                          <button
                            className="btn-sm danger"
                            onClick={() => onCancelJob?.(job.id)}
                          >
                            <XCircle size={12} /> {t("transfer.cancel")}
                          </button>
                        )}
                        {!active && (job.failed_files > 0 || pending > 0) && (
                          <button
                            className="btn-sm primary"
                            onClick={() => onRetryFailedJob?.(job.id)}
                          >
                            <RotateCcw size={12} /> {tr("Folytatás", "Continue")}
                          </button>
                        )}
                        <button
                          className="btn-sm"
                          onClick={() => {
                            if (onRestartJob) {
                              onRestartJob(job.id);
                            } else {
                              void bridge.restartTransfer(job.id).then((upd) => onJobUpdated?.(upd));
                            }
                          }}
                          title={tr("Teljes újraindítás 0%-ról (naplózva)", "Restart from 0%")}
                        >
                          <RefreshCw size={12} /> {tr("Újraindítás", "Restart")}
                        </button>
                        {(job.failed_files > 0 || pending > 0) && (
                          <button
                            className="btn-sm"
                            onClick={() => {
                              setQueueRetargetId(queueRetargetId === job.id ? null : job.id);
                              setQueueRetargetDest(
                                job.dest_dir ? `local://${job.dest_dir}` : ""
                              );
                            }}
                          >
                            {tr("Új célra irányítás", "Redirect Dest")}
                          </button>
                        )}
                        <button
                          className="btn-sm"
                          onClick={async () => {
                            const res = await bridge.backupTransferToCloud(job.id);
                            setStatusMsg(res.note || tr("Elmentve!", "Saved!"));
                          }}
                        >
                          <Cloud size={12} /> {tr("Felhőbe mentés", "Cloud Backup")}
                        </button>
                        {job.failed_files > 0 && (
                          <button
                            className="btn-sm"
                            onClick={async () => {
                              const url = await bridge.transferErrorsCsvUrl(job.id);
                              window.open(url, "_blank", "noopener,noreferrer");
                            }}
                          >
                            <Download size={12} /> CSV
                          </button>
                        )}
                        <button
                          className="btn-sm danger"
                          onClick={() => {
                            if (onDeleteJob) {
                              onDeleteJob(job.id);
                            } else {
                              void bridge.deleteTransfer(job.id).then(() => {
                                setStatusMsg(
                                  tr(
                                    "Eltávolítva az aktív listából (audit naplóban rögzítve).",
                                    "Removed (logged in audit trail)."
                                  )
                                );
                                void refreshHistory();
                              });
                            }
                          }}
                          title={tr("Törlés (audit naplóban rögzítve)", "Delete (logged)")}
                        >
                          <Trash2 size={12} /> {tr("Törlés", "Delete")}
                        </button>
                      </div>
                    </div>

                    <div className="transfer-progress-track" style={{ marginTop: 8 }}>
                      <div
                        className={`transfer-progress-fill ${
                          job.failed_files > 0 ? "has-err" : ""
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {job.pause_reason && (
                      <div className="copypass-overflow-alert" style={{ marginTop: 6 }}>
                        <AlertTriangle size={13} /> {job.pause_reason}
                      </div>
                    )}

                    {(job.error_groups?.length ?? 0) > 0 && (
                      <div className="muted-sm" style={{ marginTop: 6 }}>
                        {job.error_groups!.slice(0, 3).map((g, i) => (
                          <div key={i}>
                            <span className="pill-badge warn">{g.count.toLocaleString(bcp47)}x</span>{" "}
                            {g.message}
                          </div>
                        ))}
                      </div>
                    )}

                    {queueRetargetId === job.id && (
                      <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                        <input
                          style={{ flex: "1 1 260px" }}
                          value={queueRetargetDest}
                          onChange={(e) => setQueueRetargetDest(e.target.value)}
                          placeholder="local:///Volumes/..."
                        />
                        <button
                          className="btn-sm primary"
                          onClick={async () => {
                            const updated = await bridge.continueTransfer(job.id, {
                              new_dest_dir: queueRetargetDest.trim() || undefined,
                              include_failed: true,
                              include_pending: true,
                            });
                            onJobUpdated?.(updated);
                            setQueueRetargetId(null);
                          }}
                        >
                          <Play size={12} /> {tr("Folytatás az új célon", "Continue Here")}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Előzmények & Felhő — Sikeres másolások, mozgások nyomkövetése és felhő szinkron */
        <div className="copypass-body">
          {(() => {
            const q = historyQuery.trim().toLowerCase();
            const filteredEntries = historyEntries.filter((ev) => {
              if (historyFilter === "completed" && ev.status !== "completed") return false;
              if (
                historyFilter === "failed" &&
                ev.status !== "completed_with_errors" &&
                ev.failed_files === 0
              ) {
                return false;
              }
              if (
                historyFilter === "deleted_cancelled" &&
                ev.status !== "deleted" &&
                ev.status !== "cancelled"
              ) {
                return false;
              }
              if (historyFilter === "copy" && ev.mode !== "copy") return false;
              if (historyFilter === "move" && ev.mode !== "move") return false;
              if (historyFilter === "pq" && ev.transfer_kind !== "cross_machine_pq") return false;
              if (
                q &&
                !ev.label.toLowerCase().includes(q) &&
                !ev.source_summary.toLowerCase().includes(q) &&
                !ev.dest_summary.toLowerCase().includes(q) &&
                !ev.device_name.toLowerCase().includes(q) &&
                !ev.actor_sub.toLowerCase().includes(q) &&
                !ev.status.toLowerCase().includes(q)
              ) {
                return false;
              }
              return true;
            });

            const completedCount = historyEntries.filter((e) => e.status === "completed").length;
            const totalMovedBytes = historyEntries
              .filter((e) => e.status === "completed" || e.status === "completed_with_errors")
              .reduce((a, b) => a + (b.total_bytes || 0), 0);
            const verifiedCount = historyEntries.filter((e) => e.verified_blake3).length;

            const statusBadge = (st: string) => {
              if (st === "completed") return { cls: "ok", label: tr("Sikeres", "Completed") };
              if (st === "completed_with_errors")
                return { cls: "warn", label: tr("Hibával kész", "Partial") };
              if (st === "restarted")
                return { cls: "", label: tr("Újraindítva", "Restarted") };
              if (st === "paused") return { cls: "warn", label: tr("Megállítva", "Paused") };
              if (st === "resumed") return { cls: "ok", label: tr("Folytatva", "Resumed") };
              if (st === "cancelled")
                return { cls: "warn", label: tr("Megszakítva", "Cancelled") };
              if (st === "deleted") return { cls: "danger", label: tr("Törölve", "Deleted") };
              return { cls: "", label: st };
            };

            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {/* Summary & Cloud Backup Controls */}
                <div className="copypass-card">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <div className="dp-stat-pills">
                      <span className="dp-stat-pill">
                        <ClipboardList size={11} />{" "}
                        <strong>{historyEntries.length}</strong>{" "}
                        {tr("naplózott mozgás", "events")}
                      </span>
                      <span className="dp-stat-pill is-ok">
                        <CheckCircle2 size={11} /> <strong>{completedCount}</strong>{" "}
                        {tr("sikeres", "succeeded")}
                      </span>
                      <span className="dp-stat-pill">
                        <strong>{fmtBytes(totalMovedBytes)}</strong>{" "}
                        {tr("átmozgatva", "moved")}
                      </span>
                      <span className="dp-stat-pill">
                        BLAKE3: <strong>{verifiedCount}</strong>
                      </span>
                      <span className="dp-stat-pill">
                        <Cloud size={11} />{" "}
                        {trf("{0} mentés · {1} felhőbejegyzés", "{0} snapshots · {1} cloud logs", [cloudSnapshots.length, historyCloudCount])}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-sm primary"
                        disabled={historySyncBusy}
                        onClick={async () => {
                          setHistorySyncBusy(true);
                          setPlanErr(null);
                          try {
                            const res = await bridge.syncTransferAuditToCloud();
                            setStatusMsg(
                              res.note ||
                                trf(
                                  "Szinkronizálva ({0} naplóbejegyzés, {1} sikeres állapot).",
                                  "Synced {0} audit entries ({1} snapshots).",
                                  [res.count, res.snapshots_synced]
                                )
                            );
                            await refreshHistory();
                          } catch (e) {
                            setPlanErr(e instanceof Error ? e.message : String(e));
                          } finally {
                            setHistorySyncBusy(false);
                          }
                        }}
                      >
                        <UploadCloud size={13} />{" "}
                        {historySyncBusy
                          ? tr("Mentés...", "Syncing...")
                          : tr("Sikeresek & napló mentése felhőbe", "Sync History & Success to Cloud")}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={historyLoading}
                        onClick={() => void refreshHistory()}
                      >
                        <RefreshCw size={12} className={historyLoading ? "spin" : ""} />{" "}
                        {tr("Frissítés", "Refresh")}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={async () => {
                          const url = await bridge.transferAuditCsvUrl(500);
                          window.open(url, "_blank", "noopener,noreferrer");
                        }}
                      >
                        <Download size={12} /> CSV
                      </button>
                    </div>
                  </div>
                </div>

                {/* Filters & Search */}
                <div className="copypass-fit-toolbar">
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {(
                      [
                        ["all", tr("Összes mozgás", "All Events")],
                        ["completed", tr("Sikeres", "Completed")],
                        ["failed", tr("Hibás", "Errors")],
                        ["deleted_cancelled", tr("Törölt / Megszakított", "Deleted / Stopped")],
                        ["copy", tr("Másolás", "Copy")],
                        ["move", tr("Áthelyezés", "Move")],
                        ["pq", tr("Csak gépközi (PQ)", "Cross-machine (PQ) only")],
                        ["cloud", trf("Felhő mentések ({0})", "Cloud ({0})", [cloudSnapshots.length])],
                      ] as const
                    ).map(([id, lbl]) => (
                      <button
                        key={id}
                        type="button"
                        className={`btn-xs ${historyFilter === id ? "primary" : ""}`}
                        onClick={() => setHistoryFilter(id)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <div className="transfer-search-box">
                    <Search size={12} />
                    <input
                      value={historyQuery}
                      onChange={(e) => setHistoryQuery(e.target.value)}
                      placeholder={tr("Keresés útvonalra, gépre, státuszra...", "Filter ledger...")}
                    />
                  </div>
                </div>

                {/* Main Traceable Audit Table */}
                {historyFilter !== "cloud" && (
                  <div className="copypass-card" style={{ padding: 0, overflow: "hidden" }}>
                    <div className="sync-table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
                      <table className="sync-table">
                        <thead>
                          <tr>
                            <th>{tr("Időpont", "Time")}</th>
                            <th>{tr("Állapot", "State")}</th>
                            <th>{tr("Művelet & Útvonal (Honnan → Hova)", "Operation & Path")}</th>
                            <th>{tr("Méret", "Size")}</th>
                            <th>{tr("Gép / Fiók", "Host / User")}</th>
                            <th>BLAKE3</th>
                            <th>{tr("Műveletek", "Actions")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredEntries.length === 0 ? (
                            <tr>
                              <td colSpan={7} style={{ textAlign: "center", color: "var(--muted)" }}>
                                {historyLoading
                                  ? tr("Napló betöltése...", "Loading...")
                                  : tr("Nincs találat ebben a szűrőben.", "No matching history entries.")}
                              </td>
                            </tr>
                          ) : (
                            filteredEntries.map((ev) => {
                              const badge = statusBadge(ev.status);
                              const liveJob = jobs.find((j) => j.id === ev.job_id);
                              return (
                                <tr key={ev.id}>
                                  <td className="mono-num" style={{ whiteSpace: "nowrap" }}>
                                    {new Date(ev.finished_at_ms).toLocaleString(bcp47)}
                                  </td>
                                  <td>
                                    <span className={`pill-badge ${badge.cls}`}>{badge.label}</span>
                                  </td>
                                  <td style={{ maxWidth: 320 }}>
                                    <div>
                                      <strong>{ev.label}</strong>{" "}
                                      <span className="muted-sm">({ev.mode})</span>
                                      {ev.transfer_kind === "cross_machine_pq" && (
                                        <>
                                          {" "}
                                          <span className="pq-chip">
                                            {tr("PQ ML-KEM-768", "PQ ML-KEM-768")}
                                            {ev.transport_route ? ` · ${ev.transport_route.toUpperCase()}` : ""}
                                          </span>
                                        </>
                                      )}
                                      {ev.delta_saved_bytes && ev.delta_saved_bytes > 0 && ev.total_bytes > 0 ? (
                                        <>
                                          {" "}
                                          <span className="delta-chip">
                                            {trf("Delta -{0}%", "Delta -{0}%", [
                                              Math.min(99, Math.round((ev.delta_saved_bytes / ev.total_bytes) * 100)),
                                            ])}
                                          </span>
                                        </>
                                      ) : null}
                                    </div>
                                    <div
                                      className="muted-sm"
                                      style={{
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap",
                                      }}
                                      title={`${ev.source_summary} → ${ev.dest_summary}`}
                                    >
                                      <code>
                                        {ev.source_summary || "?"} → {ev.dest_summary || "?"}
                                      </code>
                                    </div>
                                  </td>
                                  <td className="mono-num" style={{ whiteSpace: "nowrap" }}>
                                    {ev.completed_files}/{ev.total_files} · {fmtBytes(ev.total_bytes)}
                                  </td>
                                  <td>
                                    {ev.device_name || "—"} · <code>{ev.actor_sub || "local"}</code>
                                  </td>
                                  <td>{ev.verified_blake3 ? "✅" : "—"}</td>
                                  <td>
                                    <div style={{ display: "flex", gap: 4, flexWrap: "nowrap" }}>
                                      {liveJob ? (
                                        <button
                                          type="button"
                                          className="btn-xs primary"
                                          onClick={() => {
                                            if (onRestartJob) {
                                              onRestartJob(liveJob.id);
                                            } else {
                                              void bridge
                                                .restartTransfer(liveJob.id)
                                                .then((upd) => onJobUpdated?.(upd));
                                            }
                                            setActiveTab("queue");
                                          }}
                                          title={tr("Eredeti feladat újraindítása", "Restart original job")}
                                        >
                                          <RefreshCw size={11} /> {tr("Újra", "Restart")}
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          className="btn-xs"
                                          onClick={() => {
                                            if (ev.source_summary) {
                                              setSourceUris([normalizeToLocalUri(ev.source_summary)]);
                                            }
                                            if (ev.dest_summary) {
                                              setDestDir(normalizeToLocalUri(ev.dest_summary));
                                            }
                                            setActiveTab(ev.mode === "move" ? "move" : "copy");
                                            setStatusMsg(
                                              tr(
                                                "Előzmény betöltve a CopyPass tervezőbe.",
                                                "Loaded from history."
                                              )
                                            );
                                          }}
                                          title={tr("Útvonalak betöltése új másoláshoz", "Load into planner")}
                                        >
                                          <Copy size={11} /> {tr("Betöltés", "Load")}
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Saved Cloud Transfer States (for cross-device resume / inspection) */}
                {(historyFilter === "cloud" || cloudSnapshots.length > 0) && (
                  <div className="copypass-card">
                    <strong style={{ fontSize: 12.5 }}>
                      <Cloud size={13} style={{ verticalAlign: "-2px" }} />{" "}
                      {trf("Felhőben & lokális profilban tárolt átviteli csomagok ({0})", "Cloud Saved Transfer Snapshots ({0})", [cloudSnapshots.length])}
                    </strong>
                    <div className="sync-table-wrap" style={{ maxHeight: 220, overflowY: "auto", marginTop: 6 }}>
                      <table className="sync-table">
                        <thead>
                          <tr>
                            <th>{tr("Mentve", "Saved")}</th>
                            <th>{tr("Honnan → Hova", "Source → Dest")}</th>
                            <th>{tr("Állapot", "Progress")}</th>
                            <th>{tr("Státusz", "Status")}</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {cloudSnapshots.length === 0 ? (
                            <tr>
                              <td colSpan={5} style={{ textAlign: "center", color: "var(--muted)" }}>
                                {tr(
                                  "Még nincs felhőbe mentett átviteli állapot.",
                                  "No cloud snapshots saved yet."
                                )}
                              </td>
                            </tr>
                          ) : (
                            cloudSnapshots.map((snap) => (
                              <tr key={snap.id}>
                                <td className="mono-num">
                                  {new Date(snap.updated_at_ms).toLocaleString(bcp47)}
                                </td>
                                <td>
                                  <code>
                                    {snap.source_summary || "?"} → {snap.dest_dir || "?"}
                                  </code>
                                </td>
                                <td className="mono-num">
                                  {snap.completed_files}/{snap.total_files} ·{" "}
                                  {fmtBytes(snap.bytes_done)} / {fmtBytes(snap.total_bytes)}
                                </td>
                                <td>
                                  <span className="pill-badge">{snap.status}</span>
                                </td>
                                <td style={{ display: "flex", gap: 4 }}>
                                  <button
                                    type="button"
                                    className="btn-xs primary"
                                    onClick={async () => {
                                      const restored = await bridge.restoreCloudTransferBackup(snap.id);
                                      onJobUpdated?.(restored);
                                      setActiveTab("queue");
                                    }}
                                  >
                                    <Play size={11} /> {tr("Betöltés", "Load")}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-xs danger"
                                    onClick={async () => {
                                      await bridge.deleteCloudTransferBackup(snap.id);
                                      setCloudSnapshots((prev) => prev.filter((x) => x.id !== snap.id));
                                    }}
                                    title={tr("Pillanatkép törlése (az audit napló megmarad)", "Delete snapshot")}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {planErr && <div className="pane-empty err">{planErr}</div>}
                {statusMsg && <div className="dict-status">{statusMsg}</div>}
              </div>
            );
          })()}
        </div>
      )}

      {destPickerOpen && (
        <FolderPickerModal
          title={tr("Cél mappa kiválasztása", "Pick Destination Folder")}
          initialUri={destDir}
          onSelect={(uri) => {
            setDestDir(uri);
            setDestPickerOpen(false);
          }}
          onClose={() => setDestPickerOpen(false)}
        />
      )}

      {sourcePickerOpen && (
        <FolderPickerModal
          title={tr("Forrás fájlok / mappák hozzáadása", "Add Source Files / Folders")}
          multiple
          allowFiles
          onSelect={(uri) => {
            setSourceUris((prev) => Array.from(new Set([...prev, uri])));
            setSourcePickerOpen(false);
          }}
          onSelectMultiple={(uris) => {
            setSourceUris((prev) => Array.from(new Set([...prev, ...uris])));
            setSourcePickerOpen(false);
          }}
          onClose={() => setSourcePickerOpen(false)}
        />
      )}
    </PassWindowShell>
  );
};
