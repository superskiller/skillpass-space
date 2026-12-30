import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Cpu,
  EyeOff,
  FolderOpen,
  Layers,
  Lock,
  Network,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  type LocalSchedulerStateDto,
} from "../api/client";
import { AppIconBadge } from "../utils/appIcons";
import { useI18n } from "../i18n/I18nContext";
import type {
  ConfidentialEnclaveDto,
  QueueJobDto,
  QueueWorkerDto,
  SpaceCreditSummaryDto,
} from "../types/api";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { KitOptionToggleCard } from "./DesignKit";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface QueuePassViewProps {
  isMobile?: boolean;
  activeLocalUri?: string;
  onShowToast: (msg: string) => void;
  onOpenBrainPass?: () => void;
  onOpenAnonimPass?: () => void;
}

type QueueTab = "jobs" | "create" | "workers";
type JobStatusFilter = "all" | "queued" | "running" | "paused" | "completed";

export const QueuePassView: React.FC<QueuePassViewProps> = ({
  isMobile = false,
  activeLocalUri,
  onShowToast,
  onOpenBrainPass,
  onOpenAnonimPass,
}) => {
  const { tr, trf, bcp47 } = useI18n();

  const initialCache = useMemo(
    () =>
      readViewCache<{
        jobs: QueueJobDto[];
        workers: QueueWorkerDto[];
        enclaves: ConfidentialEnclaveDto[];
        credits: SpaceCreditSummaryDto | null;
      }>("queuepass_v1"),
    []
  );
  const [tab, setTab] = useState<QueueTab>("jobs");
  const [jobs, setJobs] = useState<QueueJobDto[]>(() => initialCache?.jobs ?? []);
  const [workers, setWorkers] = useState<QueueWorkerDto[]>(() => initialCache?.workers ?? []);
  const [enclaves, setEnclaves] = useState<ConfidentialEnclaveDto[]>(
    () => initialCache?.enclaves ?? []
  );
  const [credits, setCredits] = useState<SpaceCreditSummaryDto | null>(
    () => initialCache?.credits ?? null
  );
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [executingJobId, setExecutingJobId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedShards, setExpandedShards] = useState<Record<string, boolean>>({});
  const [statusFilter, setStatusFilter] = useState<JobStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [localSched, setLocalSched] = useState<LocalSchedulerStateDto | null>(null);
  const [schedBusyId, setSchedBusyId] = useState<string | null>(null);

  const [showEnclaveForm, setShowEnclaveForm] = useState(false);
  const [encName, setEncName] = useState("");
  const [encRegion, setEncRegion] = useState("EU-DE");
  const [encProvider, setEncProvider] = useState("skillpass_eu_enclave");
  const [encEndpoint, setEncEndpoint] = useState("");
  const [encRate, setEncRate] = useState(4.0);
  const [verifyingEncId, setVerifyingEncId] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [jobType, setJobType] = useState("markdown_pii_anonymize");
  const [distributionMode, setDistributionMode] = useState<
    "own_machines" | "rented_enclave" | "space_network"
  >("own_machines");
  const [pqEncrypted, setPqEncrypted] = useState(true);
  const [sourceFolder, setSourceFolder] = useState(activeLocalUri || "");
  const [selectedSourceInputs, setSelectedSourceInputs] = useState<string[]>([]);
  const [modelId, setModelId] = useState("qwen2.5:3b");
  const [shardCount, setShardCount] = useState(4);
  const [rewardPerShard, setRewardPerShard] = useState(2.5);
  const [executeImmediately, setExecuteImmediately] = useState(true);

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [jList, wList, cSum, encList, lsState] = await Promise.all([
        api.listQueueJobs(),
        api.listQueueWorkers(),
        api.getSpaceCredits(),
        api.listQueueEnclaves().catch(() => [] as ConfidentialEnclaveDto[]),
        api.localSchedulerState().catch(() => null),
      ]);
      setJobs(jList);
      setWorkers(wList);
      setCredits(cSum);
      setEnclaves(encList);
      setLocalSched(lsState);
      hasCacheRef.current = true;
      writeViewCache("queuepass_v1", { jobs: jList, workers: wList, enclaves: encList, credits: cSum });
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const counts = useMemo(() => {
    let queued = 0;
    let running = 0;
    let paused = 0;
    let completed = 0;
    for (const j of jobs) {
      const isDone = j.status === "completed" || (j.total_shards > 0 && j.completed_shards >= j.total_shards);
      if (isDone) completed += 1;
      else if (j.status === "paused") paused += 1;
      else if (j.status === "running" || j.status === "dispatched") running += 1;
      else queued += 1;
    }
    return { all: jobs.length, queued, running, paused, completed };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((j) => {
      const isDone = j.status === "completed" || (j.total_shards > 0 && j.completed_shards >= j.total_shards);
      if (statusFilter === "completed" && !isDone) return false;
      if (statusFilter === "paused" && j.status !== "paused") return false;
      if (statusFilter === "running" && j.status !== "running" && j.status !== "dispatched") return false;
      if (statusFilter === "queued" && (isDone || j.status === "paused" || j.status === "running" || j.status === "dispatched")) return false;
      if (!q) return true;
      return (
        j.title.toLowerCase().includes(q) ||
        j.job_type.toLowerCase().includes(q) ||
        j.source_folder_uri.toLowerCase().includes(q)
      );
    });
  }, [jobs, searchQuery, statusFilter]);

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const shardInputs = selectedSourceInputs.length > 0 ? selectedSourceInputs : undefined;
      let created = await api.createQueueJob({
        title: title.trim(),
        job_type: jobType,
        distribution_mode: distributionMode,
        encryption_scheme: pqEncrypted ? "mlkem768_x25519_blake3_chacha20" : "none",
        zero_knowledge_blind: pqEncrypted,
        source_folder_uri: (selectedSourceInputs[0] || sourceFolder).trim(),
        model_id: modelId.trim(),
        shard_count: shardInputs ? shardInputs.length : Math.max(1, Math.min(32, Number(shardCount) || 4)),
        shard_inputs: shardInputs,
        reward_per_shard: Number(rewardPerShard) || 2.5,
      });
      if (executeImmediately) {
        const execRes = await api.executeQueueJob(created.id);
        created = execRes.job;
      }
      setJobs((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
      setTitle("");
      setSelectedSourceInputs([]);
      setTab("jobs");
      const sum = await api.getSpaceCredits();
      setCredits(sum);
      onShowToast(
        executeImmediately
          ? trf("Feladat-sor létrehozva és elindítva ({0}/{1} szelet kész).", "Queue job created & executed ({0}/{1} shards).", [
              created.completed_shards,
              created.total_shards,
            ])
          : trf("Feladat-sor létrehozva ({0} PQ-védett szelet).", "Queue job created ({0} shards).", [
              created.total_shards,
            ])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleRunAllQueued = async () => {
    const runnable = jobs.filter(
      (j) =>
        j.status !== "paused" &&
        j.status !== "completed" &&
        (j.total_shards === 0 || j.completed_shards < j.total_shards)
    );
    if (runnable.length === 0) {
      onShowToast(tr("Nincs indítható várakozó feladat.", "No pending jobs to run."));
      return;
    }
    setRunningAll(true);
    try {
      let ran = 0;
      for (const j of runnable) {
        const res = await api.executeQueueJob(j.id);
        setJobs((prev) => prev.map((x) => (x.id === res.job.id ? res.job : x)));
        ran += 1;
      }
      setCredits(await api.getSpaceCredits());
      onShowToast(trf("{0} feladat-köteg lefuttatva!", "Executed {0} queue jobs!", [ran]));
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setRunningAll(false);
    }
  };

  const handleClearCompleted = async () => {
    try {
      const resp = await api.clearCompletedQueueJobs();
      await loadAll();
      onShowToast(
        trf("{0} kész feladat törölve a sorból.", "Cleared {0} completed jobs.", [resp.removed])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  return (
    <div className="suite-page" data-mobile-view={isMobile ? "true" : undefined}>
      {/* Unified .sp-mod-header */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="queuepass" size="lg" />
          <div>
            <h2>{"QueuePass"}</h2>
            <div className="muted-sm">
              {tr(
                "Elosztott P2P & kvantumbiztos AI feladat-sor fájlokra, mappákra és AnonimPass/BrainPass kötegekre",
                "Distributed P2P & PQ-blind AI job queue for files, folders, BrainPass & AnonimPass batches"
              )}
            </div>
          </div>
        </div>
        <div className="sp-mod-actions">
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => setTab("create")}
          >
            <Plus size={14} /> <span>{tr("Új köteg", "New Job")}</span>
          </button>
          {onOpenAnonimPass && (
            <button type="button" className="btn-sm" onClick={onOpenAnonimPass}>
              <EyeOff size={13} /> <span>{"AnonimPass"}</span>
            </button>
          )}
          {onOpenBrainPass && (
            <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
              <Brain size={13} /> <span>{"BrainPass"}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadAll()}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {/* High-Contrast Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "jobs"}
          className={`sp-pill-tab ${tab === "jobs" ? "active" : ""}`}
          onClick={() => setTab("jobs")}
        >
          <Layers size={14} />
          <span>{trf("Feladat-sor ({0})", "Jobs ({0})", [counts.all])}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "create"}
          className={`sp-pill-tab ${tab === "create" ? "active" : ""}`}
          onClick={() => setTab("create")}
        >
          <Plus size={14} />
          <span>{tr("+ Új feladat-köteg", "+ Create Job")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "workers"}
          className={`sp-pill-tab ${tab === "workers" ? "active" : ""}`}
          onClick={() => setTab("workers")}
        >
          <Cpu size={14} />
          <span>{trf("Gépek & Enklávék ({0})", "Workers & Enclaves ({0})", [workers.filter((w) => w.online).length])}</span>
        </button>
      </div>

      {/* TAB 1: JOBS & CONTROLS */}
      {tab === "jobs" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Compact KPI Strip */}
          <div className="agp-kpi-grid">
            <div className="agp-kpi-card">
              <div className="agp-kpi-icon" style={{ background: "rgba(124,58,237,0.14)", color: "#7c3aed" }}>
                <Coins size={18} />
              </div>
              <div>
                <div className="muted-sm">{tr("Space Kredit", "Space Credits")}</div>
                <div className="agp-kpi-val">{`${(credits?.balance ?? 250).toFixed(1)} SPC`}</div>
                <div className="agp-kpi-sub">
                  {trf("Letét: {0} SPC", "Escrow: {0} SPC", [(credits?.escrow_held ?? 0).toFixed(1)])}
                </div>
              </div>
            </div>
            <div className="agp-kpi-card">
              <div className="agp-kpi-icon" style={{ background: "rgba(16,185,129,0.14)", color: "#10b981" }}>
                <Cpu size={18} />
              </div>
              <div>
                <div className="muted-sm">{tr("Aktív munkások", "Online Workers")}</div>
                <div className="agp-kpi-val">{workers.filter((w) => w.online).length}</div>
                <div className="agp-kpi-sub">
                  {trf("{0} saját · {1} Space", "{0} own · {1} Space", [
                    workers.filter((w) => w.kind !== "space_community").length,
                    workers.filter((w) => w.kind === "space_community").length,
                  ])}
                </div>
              </div>
            </div>
            <div className="agp-kpi-card">
              <div className="agp-kpi-icon" style={{ background: "rgba(37,99,235,0.14)", color: "#2563eb" }}>
                <ShieldCheck size={18} />
              </div>
              <div>
                <div className="muted-sm">{tr("Kvantumbiztos boríték", "Post-Quantum Enclave")}</div>
                <div className="agp-kpi-val">{"ML-KEM-768 + X25519"}</div>
                <div className="agp-kpi-sub">{tr("Zéró nyers-adat szivárgás", "Blind shard execution")}</div>
              </div>
            </div>
          </div>

          {/* S1: Local VRAM-Aware Scheduler (P0..P3 + L-MOD-6) */}
          {localSched && (
            <div className="drive-detail-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
                  <Cpu size={15} color="#2563eb" />
                  <strong>{tr("Lokális VRAM Ütemező (P0–P3)", "Local VRAM Scheduler (P0–P3)")}</strong>
                  <span className="pill-badge">
                    {trf("Szabad RAM: {0} / {1} MB", "Free RAM: {0} / {1} MB", [
                      localSched.ram_available_mb,
                      localSched.ram_total_mb,
                    ])}
                  </span>
                  <span className={`pill-badge ${localSched.thermal_throttled ? "danger" : "ok"}`}>
                    {localSched.thermal_throttled
                      ? tr("Hőmérséklet-korlát aktív", "Thermal throttle active")
                      : trf("Hőkorlát: {0}°C OK", "Thermal cap: {0}°C OK", [localSched.thermal_throttle_celsius])}
                  </span>
                </div>
                {localSched.active_model_id && (
                  <span className="muted-sm">
                    {tr("Aktív modell:", "Active model:")} <code>{localSched.active_model_id}</code>
                  </span>
                )}
              </div>
              <div className="muted-sm" style={{ fontSize: 11.5 }}>
                {tr(
                  "L-MOD-6: P3/P4, D3/NDA, local_only és ágazati feladatok kizárólag saját gépen (trust_tier <= 1) futhatnak.",
                  "L-MOD-6: P3/P4, D3/NDA, local_only, and sector:* jobs strictly run on own_machines (trust_tier <= 1)."
                )}
              </div>
              {Array.isArray(localSched?.slots) && localSched.slots.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {localSched.slots.slice(0, 6).map((slot) => (
                    <div
                      key={slot.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        padding: "6px 8px",
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                        <span className={`pill-badge ${slot.priority_tier === 0 ? "primary" : ""}`}>
                          {`P${slot.priority_tier}`}
                        </span>
                        <code style={{ fontSize: 12 }}>{slot.model_id}</code>
                        <span className="muted-sm">
                          {`ctx=${slot.num_ctx} · ${slot.est_vram_mb} MB · ${slot.node_id} · ${slot.state}`}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {slot.priority_tier > 0 && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={schedBusyId === slot.id}
                            onClick={async () => {
                              setSchedBusyId(slot.id);
                              try {
                                await api.boostLocalSlot(slot.id);
                                setLocalSched(await api.localSchedulerState());
                                onShowToast(tr("Prioritás P0-ra emelve.", "Priority boosted to P0."));
                              } catch (e) {
                                onShowToast(String(e));
                              } finally {
                                setSchedBusyId(null);
                              }
                            }}
                          >
                            {tr("Prioritás emelése", "Boost Priority")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-xs"
                          disabled={schedBusyId === slot.id}
                          onClick={async () => {
                            setSchedBusyId(slot.id);
                            try {
                              const ownCandidate = workers.find(
                                (w) =>
                                  w.online &&
                                  w.kind !== "space_community" &&
                                  ((w as { trust_tier?: number }).trust_tier ?? 0) <= 1 &&
                                  w.id !== slot.node_id
                              );
                              const targetNode = ownCandidate?.id || "local-backup";
                              await api.rerouteLocalSlot(slot.id, targetNode, 0);
                              setLocalSched(await api.localSchedulerState());
                              onShowToast(
                                trf("Átirányítva másik saját gépre: {0}", "Rerouted to own machine: {0}", [
                                  ownCandidate?.name || targetNode,
                                ])
                              );
                            } catch (e) {
                              onShowToast(String(e));
                            } finally {
                              setSchedBusyId(null);
                            }
                          }}
                        >
                          {tr("Átküldés másik gépre", "Reroute")}
                        </button>
                        {slot.state !== "released_pause" && slot.state !== "completed" && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={schedBusyId === slot.id}
                            onClick={async () => {
                              setSchedBusyId(slot.id);
                              try {
                                await api.releaseLocalSlotPause(slot.id);
                                setLocalSched(await api.localSchedulerState());
                                onShowToast(tr("0-GPU szünet felszabadítva.", "0-GPU pause released."));
                              } catch (e) {
                                onShowToast(String(e));
                              } finally {
                                setSchedBusyId(null);
                              }
                            }}
                          >
                            {tr("Szüneteltetés", "Pause (0-GPU)")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Search, Filter Pills & Bulk Controls */}
          <div className="queue-filter-bar">
            <div className="superapp-search" style={{ flex: "1 1 200px", minWidth: 0 }}>
              <Search size={14} />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr("Keresés feladatban vagy útvonalon...", "Search jobs or paths...")}
              />
            </div>

            <div className="auto-filter-strip">
              {(
                [
                  { id: "all", label: trf("Mind ({0})", "All ({0})", [counts.all]) },
                  { id: "queued", label: trf("Várakozik ({0})", "Queued ({0})", [counts.queued]) },
                  { id: "running", label: trf("Fut ({0})", "Running ({0})", [counts.running]) },
                  { id: "paused", label: trf("Szünetel ({0})", "Paused ({0})", [counts.paused]) },
                  { id: "completed", label: trf("Kész ({0})", "Done ({0})", [counts.completed]) },
                ] as Array<{ id: JobStatusFilter; label: string }>
              ).map((fp) => (
                <button
                  key={fp.id}
                  type="button"
                  className={`crm-kpi-pill ${statusFilter === fp.id ? "active" : ""}`}
                  onClick={() => setStatusFilter(fp.id)}
                >
                  {fp.label}
                </button>
              ))}
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-sm primary"
                disabled={runningAll || counts.queued + counts.running === 0}
                onClick={() => void handleRunAllQueued()}
              >
                <Play size={13} />{" "}
                <span>{runningAll ? tr("Futtatás…", "Running…") : tr("Összes indítása", "Run All Queued")}</span>
              </button>
              {counts.completed > 0 && (
                <button type="button" className="btn-sm" onClick={() => void handleClearCompleted()}>
                  <Trash2 size={13} /> <span>{tr("Kész törlése", "Clear Completed")}</span>
                </button>
              )}
            </div>
          </div>

          {loading && jobs.length === 0 ? (
            <ModuleSkeleton variant="dashboard" />
          ) : filteredJobs.length === 0 ? (
            <div className="sp-surface-card" style={{ alignItems: "center", textAlign: "center", padding: 30 }}>
              <Network size={28} color="#7c3aed" />
              <strong>{tr("Nincs megjeleníthető feladat a sorban", "No matching queue jobs")}</strong>
              <span className="muted-sm">
                {tr(
                  "Hozz létre új feladat-köteget fájlok vagy mappák kiválasztásával!",
                  "Create a new job batch by selecting files or folders!"
                )}
              </span>
              <button type="button" className="btn-primary btn-sm" onClick={() => setTab("create")}>
                <Plus size={14} /> <span>{tr("+ Új feladat-köteg", "+ Create Job")}</span>
              </button>
            </div>
          ) : (
            <div className="suite-card-list">
              {filteredJobs.map((job) => {
                const pct = job.total_shards
                  ? Math.round((job.completed_shards / job.total_shards) * 100)
                  : 0;
                const isDone = job.status === "completed" || (job.total_shards > 0 && job.completed_shards >= job.total_shards);
                const isPaused = job.status === "paused";
                const showShards = Boolean(expandedShards[job.id]);
                return (
                  <div key={job.id} className="drive-detail-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
                        <strong>{job.title}</strong>
                        <span className="pill-badge">{job.distribution_mode}</span>
                        <span className={`pill-badge ${isPaused ? "" : isDone ? "primary" : ""}`}>
                          {job.status}
                        </span>
                        {job.zero_knowledge_blind && (
                          <span className="pill-badge">
                            <Lock size={10} /> {job.encryption_scheme}
                          </span>
                        )}
                        <span className="pill-badge">
                          {`${job.completed_shards}/${job.total_shards} (${pct}%)`}
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {!isDone && !isPaused && (
                          <button
                            type="button"
                            className="btn-sm primary"
                            disabled={executingJobId === job.id}
                            onClick={async () => {
                              setExecutingJobId(job.id);
                              try {
                                const res = await api.executeQueueJob(job.id);
                                setJobs((prev) => prev.map((x) => (x.id === res.job.id ? res.job : x)));
                                setCredits(await api.getSpaceCredits());
                                const p2pCount = res.executions.filter(
                                  (e) => e.executed_via === "iroh_p2p"
                                ).length;
                                const localCount = res.executions.length - p2pCount;
                                onShowToast(
                                  trf(
                                    "{0} szelet lefuttatva ({1} P2P, {2} helyi).",
                                    "{0} shards executed ({1} P2P, {2} local).",
                                    [res.executions.length, p2pCount, localCount]
                                  )
                                );
                              } catch (err) {
                                onShowToast(String(err));
                              } finally {
                                setExecutingJobId(null);
                              }
                            }}
                          >
                            <Play size={12} />{" "}
                            <span>
                              {executingJobId === job.id
                                ? tr("Futtatás…", "Executing…")
                                : tr("Futtatás", "Run")}
                            </span>
                          </button>
                        )}

                        {!isDone && (
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={async () => {
                              try {
                                const upd = isPaused
                                  ? await api.resumeQueueJob(job.id)
                                  : await api.pauseQueueJob(job.id);
                                setJobs((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                                onShowToast(
                                  isPaused
                                    ? tr("Feladat folytatva.", "Job resumed.")
                                    : tr("Feladat szüneteltetve.", "Job paused.")
                                );
                              } catch (err) {
                                onShowToast(String(err));
                              }
                            }}
                          >
                            {isPaused ? <Play size={12} /> : <Pause size={12} />}
                            <span>{isPaused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}</span>
                          </button>
                        )}

                        {!isDone && (
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={async () => {
                              try {
                                const upd = await api.dispatchQueueJob(job.id);
                                setJobs((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                                onShowToast(tr("Szeletek szétosztva!", "Dispatched shards!"));
                              } catch (err) {
                                onShowToast(String(err));
                              }
                            }}
                          >
                            <Send size={12} /> <span>{tr("Kiosztás", "Dispatch")}</span>
                          </button>
                        )}

                        {!isDone && (
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={async () => {
                              try {
                                const upd = await api.retryQueueJob(job.id);
                                setJobs((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                                onShowToast(tr("Várakozó szeletek visszaállítva.", "Pending shards reset."));
                              } catch (err) {
                                onShowToast(String(err));
                              }
                            }}
                            title={tr("Újrapróbálás", "Retry")}
                          >
                            <RotateCcw size={12} />
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() =>
                            setExpandedShards((prev) => ({ ...prev, [job.id]: !prev[job.id] }))
                          }
                        >
                          {showShards ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          <span>{trf("Szeletek ({0})", "Shards ({0})", [job.shards.length])}</span>
                        </button>

                        {onOpenBrainPass &&
                          (job.job_type === "markdown_pii_anonymize" || job.job_type === "ocr_pdf_vision") && (
                            <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
                              <Brain size={12} /> <span>{"BrainPass"}</span>
                            </button>
                          )}

                        <button
                          type="button"
                          className="btn-sm danger"
                          onClick={async () => {
                            await api.deleteQueueJob(job.id);
                            setJobs((prev) => prev.filter((x) => x.id !== job.id));
                          }}
                          title={tr("Törlés", "Delete")}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    {job.source_folder_uri && (
                      <div className="muted-sm" style={{ marginTop: 4 }}>
                        {tr("Forrás:", "Source:")} <code>{job.source_folder_uri}</code>
                      </div>
                    )}

                    <div className="prj-progress-track" style={{ margin: "8px 0" }}>
                      <div className="prj-progress-fill" style={{ width: `${pct}%`, background: isPaused ? "#f59e0b" : "#7c3aed" }} />
                    </div>

                    {showShards && (
                      <div className="queue-shards-grid">
                        {job.shards.map((sh) => (
                          <div key={sh.id} className="queue-shard-card">
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                              <strong>{`#${sh.shard_index + 1} · ${sh.input_ref.split("/").pop()}`}</strong>
                              <span className="pill-badge">{sh.status}</span>
                            </div>
                            {sh.pq_envelope_id && (
                              <code style={{ fontSize: 10, color: "var(--muted)" }}>{sh.pq_envelope_id}</code>
                            )}
                            <div className="muted-sm">
                              {sh.assigned_node_name || tr("Kiosztásra vár", "Unassigned")}
                              {sh.reward_credits > 0 ? ` · ${sh.reward_credits.toFixed(1)} SPC` : ""}
                            </div>
                            {sh.status !== "completed" && (
                              <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                                <button
                                  type="button"
                                  className="btn-xs primary"
                                  onClick={async () => {
                                    const upd = await api.completeQueueShard(job.id, sh.id, {
                                      worker_is_self: sh.is_community_worker,
                                    });
                                    setJobs((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                                    setCredits(await api.getSpaceCredits());
                                  }}
                                >
                                  <Play size={10} />{" "}
                                  {sh.is_community_worker
                                    ? tr("Kész (+Kredit)", "Complete (+Credit)")
                                    : tr("Készre jelöl", "Mark Done")}
                                </button>
                              </div>
                            )}
                            {sh.status === "completed" && (
                              <div className="muted-sm" style={{ color: "#10b981", display: "flex", alignItems: "center", gap: 4 }}>
                                <CheckCircle2 size={11} /> {sh.result_summary}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CREATE JOB WITH MULTI-FILE & FOLDER BROWSER */}
      {tab === "create" && (
        <form className="drive-detail-card" onSubmit={handleCreateJob}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
            <h4 style={{ margin: 0 }}>
              {tr("Új gépközi feladat-köteg kiadása (Fájlok & Mappák)", "Create Distributed Queue Job (Files & Folders)")}
            </h4>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                { type: "markdown_pii_anonymize", titleHu: "AnonimPass PII & .md köteg", titleEn: "AnonimPass PII & .md Batch", model: "qwen2.5:3b" },
                { type: "photo_ai_batch", titleHu: "Fotó AI címkézés & arc-index", titleEn: "Photo AI Tagging & Face Scan", model: "qwen2.5vl:3b" },
                { type: "audio_transcribe", titleHu: "Videó / Hangátírás (Whisper)", titleEn: "Video / Audio Whisper", model: "whisper-small" },
              ].map((pr) => (
                <button
                  key={pr.type}
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    setJobType(pr.type);
                    setTitle(tr(pr.titleHu, pr.titleEn));
                    setModelId(pr.model);
                  }}
                >
                  <Sparkles size={11} /> <span>{tr(pr.titleHu, pr.titleEn)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="prj-datasheet-grid">
            <div className="task-modal-field">
              <label>{tr("Feladat neve *", "Job Title *")}</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tr("Pl. Szerződések anonimizálása .md-be", "e.g. Contracts PII Anonymize")}
              />
            </div>
            <div className="task-modal-field">
              <label>{tr("Munkatípus", "Job Type")}</label>
              <select value={jobType} onChange={(e) => setJobType(e.target.value)}>
                <option value="markdown_pii_anonymize">{tr("PII-anonimizált Markdown index", "PII-safe Markdown Index")}</option>
                <option value="photo_ai_batch">{tr("Fotók feldolgozása Local AI-val", "Photo AI Batch")}</option>
                <option value="video_transcode">{tr("Videó / Render feldolgozás", "Video Render")}</option>
                <option value="audio_transcribe">{tr("Hangátírás (Whisper)", "Audio Transcription")}</option>
                <option value="llm_batch">{tr("Dokumentum / LLM elemzés", "LLM Batch")}</option>
                <option value="embedding">{tr("Vektor / Index számítás", "Embeddings")}</option>
              </select>
            </div>
            <div className="task-modal-field">
              <label>{tr("Elosztási hálózat", "Distribution Mode")}</label>
              <select
                value={distributionMode}
                onChange={(e) => setDistributionMode(e.target.value as typeof distributionMode)}
              >
                <option value="own_machines">{tr("Tier 0 · Csak saját gépeim / Saját P2P", "Tier 0 · Own Device / Mesh Only")}</option>
                <option value="rented_enclave">{tr("Tier 2 · Verifikált TEE Enklávé (attestációhoz kötve)", "Tier 2 · Verified TEE Enclave (attestation required)")}</option>
                <option value="space_network">{tr("Tier 3 · Közösségi (Csak publikus — PII/bizalmas TILOS)", "Tier 3 · Community (Public Only — NO PII/confidential)")}</option>
              </select>
            </div>
            <div className="task-modal-field">
              <label>{tr("AI Modell", "Model")}</label>
              <input value={modelId} onChange={(e) => setModelId(e.target.value)} />
            </div>
            <div className="task-modal-field">
              <label>{tr("Szeletek száma (max. 32)", "Shard Count (max 32)")}</label>
              <input
                type="number"
                min={1}
                max={32}
                value={selectedSourceInputs.length > 0 ? selectedSourceInputs.length : shardCount}
                onChange={(e) => setShardCount(Number(e.target.value))}
                disabled={selectedSourceInputs.length > 0}
              />
            </div>
            {distributionMode === "space_network" && (
              <div className="task-modal-field">
                <label>{tr("Jutalom / szelet (SPC)", "Reward / Shard (SPC)")}</label>
                <input
                  type="number"
                  step="0.5"
                  min={0.5}
                  value={rewardPerShard}
                  onChange={(e) => setRewardPerShard(Number(e.target.value))}
                />
              </div>
            )}
            <div className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
              <label>{tr("Forrás mappa vagy kijelölt fájlok", "Source Folder or Selected Files")}</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <input
                  value={sourceFolder}
                  onChange={(e) => setSourceFolder(e.target.value)}
                  placeholder="local:///Users/.../Contracts"
                  style={{ flex: "1 1 200px", minWidth: 0 }}
                />
                <button type="button" className="btn-sm" onClick={() => setPickerOpen(true)}>
                  <FolderOpen size={13} /> <span>{tr("Tallózás (Fájl / Mappa)", "Browse (Files / Folders)")}</span>
                </button>
              </div>
              {selectedSourceInputs.length > 0 && (
                <div className="picker-chip-list">
                  <span className="muted-sm">
                    {trf("Kijelölt szelet-források ({0}):", "Selected shard sources ({0}):", [selectedSourceInputs.length])}
                  </span>
                  {selectedSourceInputs.map((uri) => (
                    <span key={uri} className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <span className="truncate" style={{ maxWidth: 200 }}>{uri.split("/").pop() || uri}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ padding: 0 }}
                        onClick={() => setSelectedSourceInputs((prev) => prev.filter((x) => x !== uri))}
                        aria-label={tr("Eltávolítás", "Remove")}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <button type="button" className="btn-xs" onClick={() => setSelectedSourceInputs([])}>
                    {tr("Mind törlése", "Clear all")}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 14 }}>
            <KitOptionToggleCard
              checked={pqEncrypted}
              onChange={setPqEncrypted}
              icon={<Lock size={15} />}
              iconBg="rgba(16, 185, 129, 0.12)"
              iconColor="#10b981"
              title={tr(
                "NIST FIPS 203 ML-KEM-768 + X25519 + ChaCha20 vak szeletelés",
                "NIST FIPS 203 ML-KEM-768 + X25519 + ChaCha20 blind sharding"
              )}
              description={tr(
                "A távoli gép nem látja a fájlok eredeti tartalmát, csak titkosított szeleteket dolgoz fel.",
                "Remote workers never see plaintext files — only encrypted blind shards."
              )}
            />
            <KitOptionToggleCard
              checked={executeImmediately}
              onChange={setExecuteImmediately}
              icon={<Play size={15} />}
              iconBg="rgba(37, 99, 235, 0.12)"
              iconColor="#2563eb"
              title={tr("Létrehozás után azonnali futtatás a hálózaton", "Execute immediately after creating job")}
              description={tr(
                "A köteg kiosztásra kerül a szabad P2P / Enklávé munkagép(ek)re a mentés pillanatában.",
                "Immediately dispatches shards to available P2P / Enclave workers on submit."
              )}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
              <button type="button" className="btn-sm" onClick={() => setTab("jobs")}>
                {tr("Mégse", "Cancel")}
              </button>
              <button type="submit" className="btn-primary">
                <Plus size={14} />{" "}
                {distributionMode === "space_network"
                  ? trf("Köteg kiadása ({0} SPC letét)", "Submit ({0} SPC escrow)", [(shardCount * rewardPerShard).toFixed(1)])
                  : tr("Köteg létrehozása & indítása", "Create & Queue Job")}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 3: WORKERS & ENCLAVES */}
      {tab === "workers" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {workers.map((w) => (
              <div key={w.id} className="agp-srv-pill" title={w.privacy_guarantee}>
                <span className={`auth-pill-dot ${w.online ? "online" : ""}`} />
                <div>
                  <strong style={{ fontSize: 12 }}>{w.name}</strong>
                  <div className="muted-sm">{w.hardware_label}</div>
                  {(w.rtt_ms != null || w.cpu_cores != null || (w.runtimes?.length ?? 0) > 0) && (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 3 }}>
                      {w.cpu_cores != null && w.ram_gb != null && (
                        <span className="pill-badge muted">
                          {trf("{0} mag · {1} GB RAM", "{0} cores · {1} GB RAM", [
                            w.cpu_cores,
                            Math.round(w.ram_gb),
                          ])}
                        </span>
                      )}
                      {w.rtt_ms != null && (
                        <span className="pill-badge">{trf("{0} ms", "{0} ms", [w.rtt_ms])}</span>
                      )}
                      {(w.runtimes ?? []).slice(0, 3).map((rt) => (
                        <code key={rt} className="dict-ref" style={{ fontSize: 10 }}>
                          {rt}
                        </code>
                      ))}
                    </div>
                  )}
                </div>
                <span
                  className="pill-badge"
                  title={
                    w.trust_tier === 0 || w.kind === "local" || w.kind === "lan_peer"
                      ? tr(
                          "Minden adatosztály engedélyezett. Az adat nem hagyja el a saját eszközeidet (végponttól végpontig titkosított Iroh QUIC + ML-KEM-768 hibrid csatorna).",
                          "All data classes allowed. Data stays on your own devices over end-to-end encrypted Iroh QUIC + ML-KEM-768 hybrid channels."
                        )
                      : w.trust_tier === 1 || w.kind === "org_partner"
                        ? tr(
                            "Confidential, internal és public adatokhoz — kizárólag érvényes adatfeldolgozói szerződéssel (DPA) és Zero-Trust alagúttal védett szervezeti/partner csomóponton.",
                            "For confidential, internal, and public data — strictly on organization or partner nodes covered by a signed DPA and Zero-Trust tunnel."
                          )
                        : w.trust_tier === 2 || w.kind === "rented_enclave"
                          ? tr(
                              "Kizárólag sikeres kriptográfiai távoli attestáció (AMD SEV-SNP / Intel TDX / NVIDIA CC Quote + reprodukálható hash + ML-KEM-768 kulcs-felszabadítás) után aktív. Attestáció nélkül TILOS bizalmas adatot küldeni.",
                              "Active ONLY after verified cryptographic remote attestation (AMD SEV-SNP / Intel TDX / NVIDIA CC quote + reproducible hash + ML-KEM-768 key release). Never send confidential data without valid attestation."
                            )
                          : tr(
                              "TILOS bizalmas (confidential / restricted) vagy személyes (PII) adatot futtatni! Hardveres TEE nélkül a gép gazdája elméletileg hozzáférhet a RAM-hoz. Csak publikus, szintetikus vagy AnonimPass-szal ellenőrzött feladathoz!",
                              "STRICTLY NO confidential, restricted, or personal (PII) data! Without hardware TEE, the host operator can theoretically inspect RAM. Public, synthetic, or verified anonymized tasks only."
                            )
                  }
                >
                  {w.risk_label ||
                    (w.trust_tier === 0
                      ? tr("Tier 0 · Saját gép / Saját P2P", "Tier 0 · Own Device / Mesh")
                      : w.trust_tier === 1 || w.kind === "org_partner"
                        ? tr("Tier 1 · Szerződött partner (DPA)", "Tier 1 · Partner Node (DPA)")
                        : w.trust_tier === 2 || w.kind === "rented_enclave"
                          ? tr("Tier 2 · Verifikált TEE Enklávé", "Tier 2 · Verified TEE Enclave")
                          : tr("Tier 3 · Közösségi (Csak publikus)", "Tier 3 · Community (Public Only)"))}
                </span>
              </div>
            ))}
          </div>

          <div className="drive-detail-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Server size={16} color="#2563EB" />
                <div>
                  <strong>{tr("Tier 2 · Verifikált TEE Enklávék (attestációhoz kötve)", "Tier 2 · Verified TEE Enclaves (attestation required)")}</strong>
                  <div className="muted-sm">
                    {tr(
                      "Kizárólag sikeres kriptográfiai távoli attestáció (AMD SEV-SNP / Intel TDX / NVIDIA CC Quote + ML-KEM-768) után aktív. Attestáció nélkül TILOS bizalmas adatot küldeni.",
                      "Active ONLY after verified cryptographic remote attestation (AMD SEV-SNP / Intel TDX / NVIDIA CC quote + ML-KEM-768). Never send confidential data without valid attestation."
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => setShowEnclaveForm((v) => !v)}
              >
                <Plus size={13} /> <span>{tr("Új Enklávé felvétele", "Add Enclave")}</span>
              </button>
            </div>

            {showEnclaveForm && (
              <div className="prj-datasheet-grid" style={{ marginTop: 10 }}>
                <div className="task-modal-field">
                  <label>{tr("Enklávé neve*", "Enclave Name*")}</label>
                  <input
                    value={encName}
                    onChange={(e) => setEncName(e.target.value)}
                    placeholder={tr("pl. EU-Frankfurt TDX Enklávé", "e.g. EU-Frankfurt TDX Node")}
                  />
                </div>
                <div className="task-modal-field">
                  <label>{tr("Régió / Zóna", "Region")}</label>
                  <select value={encRegion} onChange={(e) => setEncRegion(e.target.value)}>
                    <option value="EU-DE">{"EU-DE (Frankfurt)"}</option>
                    <option value="EU-HU">{"EU-HU (Budapest)"}</option>
                    <option value="EU-FI">{"EU-FI (Helsinki)"}</option>
                    <option value="LOCAL">{"LOCAL (LAN / On-Prem)"}</option>
                  </select>
                </div>
                <div className="task-modal-field">
                  <label>{tr("Szolgáltató típus", "Provider")}</label>
                  <select value={encProvider} onChange={(e) => setEncProvider(e.target.value)}>
                    <option value="skillpass_eu_enclave">{tr("SkillPass Szuverén EU Enklávé", "SkillPass Sovereign EU")}</option>
                    <option value="intel_tdx_self">{tr("Saját Intel TDX / SEV-SNP", "Self-hosted TDX / SEV-SNP")}</option>
                  </select>
                </div>
                <div className="task-modal-field">
                  <label>{tr("Végpont URL (opcionális)", "Endpoint URL (optional)")}</label>
                  <input
                    value={encEndpoint}
                    onChange={(e) => setEncEndpoint(e.target.value)}
                    placeholder={"https://enclave-01.skillpass.space"}
                  />
                </div>
                <div className="task-modal-field">
                  <label>{tr("Óradíj (SPC)", "Rate (SPC/h)")}</label>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    value={encRate}
                    onChange={(e) => setEncRate(Number(e.target.value))}
                  />
                </div>
                <div className="task-modal-field" style={{ justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={async () => {
                      if (!encName.trim()) return;
                      try {
                        await api.upsertQueueEnclave({
                          name: encName.trim(),
                          provider: encProvider,
                          region: encRegion,
                          endpoint_url: encEndpoint.trim(),
                          hourly_spc_rate: Number(encRate) || 4.0,
                          enabled: true,
                        });
                        setEncName("");
                        setEncEndpoint("");
                        setShowEnclaveForm(false);
                        onShowToast(tr("Enklávé PQ kulcspárral regisztrálva.", "Enclave registered with ML-KEM-768 keys."));
                        await loadAll();
                      } catch (err) {
                        onShowToast(String(err));
                      }
                    }}
                  >
                    <ShieldCheck size={13} /> <span>{tr("Regisztrálás & PQ Kulcsgenerálás", "Register & Generate PQ Keys")}</span>
                  </button>
                </div>
              </div>
            )}

            {enclaves.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10 }}>
                {enclaves.map((enc) => (
                  <div key={enc.id} className="sp-surface-card" style={{ padding: "8px 12px", gap: 4 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong>{enc.name}</strong>
                        <span className="pill-badge primary">{enc.region}</span>
                        <span className="pill-badge">{enc.pq_key_id}</span>
                        <span className="muted-sm">{`${enc.hourly_spc_rate} SPC/h`}</span>
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <button
                          type="button"
                          className="btn-xs primary"
                          disabled={verifyingEncId === enc.id}
                          onClick={async () => {
                            setVerifyingEncId(enc.id);
                            try {
                              const v = await api.verifyQueueEnclave(enc.id);
                              onShowToast(
                                trf("PQ Attestation sikeres ({0} · {1} B boríték).", "PQ Attestation verified ({0} · {1} B envelope).", [
                                  v.pq_key_id,
                                  v.ciphertext_bytes,
                                ])
                              );
                              await loadAll();
                            } catch (err) {
                              onShowToast(String(err));
                            } finally {
                              setVerifyingEncId(null);
                            }
                          }}
                        >
                          <ShieldCheck size={12} /> <span>{tr("PQ Attestation Teszt", "Verify PQ Seal")}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-xs danger"
                          onClick={async () => {
                            await api.deleteQueueEnclave(enc.id);
                            await loadAll();
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="muted-sm">
                      {tr("Attestáció:", "Attestation:")} <code>{enc.attestation_hash.slice(0, 18)}</code> ·{" "}
                      {enc.verified_at_ms > 0
                        ? trf("Igazolva: {0}", "Verified: {0}", [new Date(enc.verified_at_ms).toLocaleString(bcp47)])
                        : tr("Még nem hitelesítve", "Not verified yet")}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {pickerOpen && (
        <FolderPickerModal
          title={tr("Forrás fájlok vagy mappa kiválasztása QueuePass-ba", "Select Source Files or Folder for QueuePass")}
          initialUri={sourceFolder || "local:///"}
          allowFiles
          multiple
          onSelect={(uri) => {
            setSelectedSourceInputs([]);
            setSourceFolder(uri);
          }}
          onSelectMultiple={(uris) => {
            if (uris.length > 0) {
              setSelectedSourceInputs(uris);
              setSourceFolder(uris[0]);
              setShardCount(Math.min(32, uris.length));
            }
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
};
