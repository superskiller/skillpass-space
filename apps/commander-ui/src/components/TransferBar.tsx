import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Cloud,
  Copy,
  Download,
  FolderOutput,
  HardDrive,
  ListFilter,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ConflictPolicy,
  TransferAuditEntry,
  TransferJob,
  TransferJobCloudSnapshot,
  TransferJobItemsPage,
  VolumeInfo,
} from "../types/api";
import { fmtBytes } from "./FilePane";
import { estimateTransferEtaSeconds, formatTransferEta } from "../utils/transferEta";
import { formatDisplayPath } from "../utils/pathSanitize";

interface TransferBarProps {
  jobs: TransferJob[];
  volumes?: VolumeInfo[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRestart: (id: string) => void;
  onDelete: (id: string) => void;
  onRetryFailed: (id: string) => void;
  onJobUpdated?: (job: TransferJob) => void;
  onOpenCopyPass?: () => void;
  onOpenHistory?: () => void;
}

export const TransferBar: React.FC<TransferBarProps> = ({
  jobs,
  volumes = [],
  onPause,
  onResume,
  onCancel,
  onRestart,
  onDelete,
  onRetryFailed,
  onJobUpdated,
  onOpenCopyPass,
  onOpenHistory,
}) => {
  const { tr, t, bcp47, trf } = useI18n();

  const [collapsed, setCollapsed] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [inspectorJobId, setInspectorJobId] = useState<string | null>(null);
  const [itemFilter, setItemFilter] = useState<string>("failed");
  const [itemQuery, setItemQuery] = useState<string>("");
  const [itemOffset, setItemOffset] = useState<number>(0);
  const [itemsPage, setItemsPage] = useState<TransferJobItemsPage | null>(null);
  const [itemsLoading, setItemsLoading] = useState<boolean>(false);

  const [continueDest, setContinueDest] = useState<string>("");
  const [continueConflict, setContinueConflict] = useState<ConflictPolicy>("overwrite_newer");
  const [recoveryBusy, setRecoveryBusy] = useState<boolean>(false);
  const [recoveryMsg, setRecoveryMsg] = useState<string | null>(null);
  const [recoveryErr, setRecoveryErr] = useState<string | null>(null);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditTab, setAuditTab] = useState<"audit" | "cloud">("audit");
  const [auditEntries, setAuditEntries] = useState<TransferAuditEntry[]>([]);
  const [cloudBackups, setCloudBackups] = useState<TransferJobCloudSnapshot[]>([]);
  const [cloudBusyId, setCloudBusyId] = useState<string | null>(null);
  const highWaterPctRef = useRef<Record<string, number>>({});

  const latest =
    (selectedJobId ? jobs.find((j) => j.id === selectedJobId) : null) || jobs[0];
  const inspectorJob = inspectorJobId
    ? jobs.find((j) => j.id === inspectorJobId) || null
    : null;

  const fetchItemsPage = useCallback(
    async (jobId: string, statusFilter: string, q: string, offset: number) => {
      setItemsLoading(true);
      try {
        const res = await api.transferItems(jobId, {
          status: statusFilter,
          q: q.trim() || undefined,
          offset,
          limit: 50,
        });
        setItemsPage(res);
      } catch {
        setItemsPage(null);
      } finally {
        setItemsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!inspectorJob) return;
    void fetchItemsPage(inspectorJob.id, itemFilter, itemQuery, itemOffset);
  }, [
    inspectorJob?.id,
    inspectorJob?.completed_files,
    inspectorJob?.failed_files,
    inspectorJob?.status,
    itemFilter,
    itemQuery,
    itemOffset,
    fetchItemsPage,
  ]);

  const openInspector = (job: TransferJob, defaultFilter: "failed" | "all") => {
    setInspectorJobId(job.id);
    setItemFilter(defaultFilter);
    setItemQuery("");
    setItemOffset(0);
    setContinueDest(job.dest_dir ? `local://${job.dest_dir}` : "");
    setContinueConflict(job.conflict_policy);
    setRecoveryMsg(null);
    setRecoveryErr(null);
  };

  const openAudit = async (initialTab: "audit" | "cloud" = "audit") => {
    setAuditTab(initialTab);
    setAuditOpen(true);
    try {
      const [aud, backups] = await Promise.all([
        api.transferAuditLog(100),
        api.listCloudTransferBackups().catch(() => []),
      ]);
      setAuditEntries(aud.entries);
      setCloudBackups(backups);
    } catch {
      setAuditEntries([]);
    }
  };

  if (jobs.length === 0) return null;

  const failedCount = latest.failed_files;
  const pendingCount =
    latest.pending_files ??
    Math.max(
      0,
      latest.total_files -
        latest.completed_files -
        latest.failed_files -
        latest.skipped_files
    );
  const rawPct =
    latest.total_bytes > 0
      ? Math.min(100, Math.round((latest.bytes_done / latest.total_bytes) * 100))
      : latest.completed_files > 0
        ? Math.min(
            100,
            Math.round(
              ((latest.completed_files + latest.skipped_files) /
                Math.max(1, latest.total_files)) *
                100
            )
          )
        : 0;
  let pct = rawPct;
  if (latest.status === "running") {
    const prevHigh = highWaterPctRef.current[latest.id] ?? 0;
    pct = Math.max(prevHigh, rawPct);
    highWaterPctRef.current[latest.id] = pct;
  } else {
    delete highWaterPctRef.current[latest.id];
  }
  const failedPct =
    latest.total_files > 0
      ? Math.min(100 - pct, Math.round((failedCount / latest.total_files) * 100))
      : 0;

  const isActive =
    latest.status === "running" ||
    latest.status === "queued" ||
    latest.status === "paused";
  const hasRemainingOrFailed = failedCount > 0 || pendingCount > 0;
  const localVolumes = volumes.filter((v) => v.uri.startsWith("local://"));
  const etaLabel = formatTransferEta(estimateTransferEtaSeconds(latest), tr, trf);
  const inspectorEtaLabel = inspectorJob
    ? formatTransferEta(estimateTransferEtaSeconds(inspectorJob), tr, trf)
    : null;

  const statusLineText = latest.pause_reason
    ? latest.pause_reason
    : latest.current_file
      ? formatDisplayPath(latest.current_file)
      : latest.source_summary && latest.dest_dir
        ? `${formatDisplayPath(latest.source_summary)} → ${formatDisplayPath(latest.dest_dir)}`
        : "";

  return (
    <div className={`transfer-panel ${collapsed ? "is-collapsed" : ""}`}>
      {collapsed ? (
        <div className="transfer-row is-compact">
          <div className="transfer-info">
            {latest.status === "completed" ? (
              <CheckCircle2 size={14} className="ok-ico" style={{ flexShrink: 0 }} />
            ) : failedCount > 0 || latest.pause_reason ? (
              <AlertTriangle size={14} className="warn-ico" style={{ flexShrink: 0 }} />
            ) : (
              <span className="pulse-dot" style={{ flexShrink: 0 }} />
            )}
            <strong style={{ whiteSpace: "nowrap" }}>
              {latest.label ||
                (latest.mode === "move" ? t("transfer.move") : t("transfer.copy"))}
            </strong>
            {latest.transfer_kind === "cross_machine_pq" && (
              <span className="pq-chip">
                {tr("PQ ML-KEM-768", "PQ ML-KEM-768")}
                {latest.transport_route ? ` · ${latest.transport_route.toUpperCase()}` : ""}
              </span>
            )}
            {latest.delta_saved_bytes && latest.delta_saved_bytes > 0 && latest.total_bytes > 0 ? (
              <span className="delta-chip">
                {trf("Delta -{0}%", "Delta -{0}%", [
                  Math.min(99, Math.round((latest.delta_saved_bytes / latest.total_bytes) * 100)),
                ])}
              </span>
            ) : null}
            <span className="transfer-meta">
              {pct}% · {latest.completed_files.toLocaleString(bcp47)}/
              {latest.total_files.toLocaleString(bcp47)} {t("transfer.files")}
              {etaLabel ? ` · ${etaLabel}` : ""}
              {jobs.length > 1 ? ` · 1/${jobs.length}` : ""}
            </span>
          </div>
          <div className="transfer-actions">
            {isActive ? (
              latest.status === "paused" ? (
                <button className="btn-xs primary" onClick={() => onResume(latest.id)}>
                  <Play size={11} /> {t("transfer.resume")}
                </button>
              ) : (
                <button className="btn-xs" onClick={() => onPause(latest.id)}>
                  <Pause size={11} /> {tr("Megállítás", "Pause")}
                </button>
              )
            ) : (
              <button
                className="btn-xs"
                onClick={() => {
                  delete highWaterPctRef.current[latest.id];
                  onRestart(latest.id);
                }}
                title={tr("Másolás teljes újraindítása", "Restart job from 0%")}
              >
                <RefreshCw size={11} /> {tr("Újraindítás", "Restart")}
              </button>
            )}
            {onOpenHistory && (
              <button className="btn-xs" onClick={onOpenHistory}>
                <ClipboardList size={11} /> {tr("Előzmények", "History")}
              </button>
            )}
            <button
              className="btn-xs"
              onClick={() => setCollapsed(false)}
              title={tr("Lábléc felnyitása", "Expand transfer footer")}
            >
              <ChevronUp size={12} /> {tr("Felnyitás", "Expand")}
            </button>
            <button
              className="btn-xs danger"
              onClick={() => onDelete(latest.id)}
              title={tr("Eltávolítás a sávról (naplózva marad)", "Remove (keeps audit log)")}
            >
              <Trash2 size={11} />
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="transfer-row">
            <div className="transfer-info">
              {latest.status === "completed" ? (
                <CheckCircle2 size={15} className="ok-ico" style={{ flexShrink: 0 }} />
              ) : failedCount > 0 || latest.pause_reason ? (
                <AlertTriangle size={15} className="warn-ico" style={{ flexShrink: 0 }} />
              ) : (
                <span className="pulse-dot" style={{ flexShrink: 0 }} />
              )}
              <strong style={{ whiteSpace: "nowrap" }}>
                {latest.label ||
                  (latest.mode === "move" ? t("transfer.move") : t("transfer.copy"))}
                {latest.verify_after_copy ? ` (${t("transfer.verified")})` : ""}
              </strong>
              {latest.status === "paused" && (
                <span className="pill-badge warn" style={{ whiteSpace: "nowrap" }}>
                  {tr("Megállítva", "Paused")}
                </span>
              )}
              {latest.status === "queued" && (
                <span className="pill-badge" style={{ whiteSpace: "nowrap" }}>
                  {tr("Sorban várakozik…", "Waiting in queue…")}
                </span>
              )}
              <span className="transfer-meta">
                {latest.completed_files.toLocaleString(bcp47)}/
                {latest.total_files.toLocaleString(bcp47)} {t("transfer.files")} ·{" "}
                {fmtBytes(latest.bytes_done)} / {fmtBytes(latest.total_bytes)} ({pct}%)
                {latest.speed_bps > 0 ? ` · ${fmtBytes(latest.speed_bps)}/s` : ""}
                {etaLabel
                  ? ` · ${trf("{0} hátra", "{0} left", [etaLabel])}`
                  : latest.status === "running" &&
                      latest.total_bytes > 0 &&
                      latest.bytes_done < latest.total_bytes
                    ? ` · ${tr("Idő becslése…", "Estimating time…")}`
                    : ""}
              </span>
            </div>

            <div className="transfer-actions">
              {isActive && (
                <>
                  {latest.status === "queued" && (
                    <button
                      className="btn-sm primary"
                      onClick={() => {
                        void api.startTransferNow(latest.id).then((upd) => {
                          onJobUpdated?.(upd);
                        });
                      }}
                      title={tr("Várólista megkerülése és azonnali párhuzamos indítás", "Bypass queue and start immediately in parallel")}
                    >
                      <Play size={12} /> {tr("Indítás most", "Start now")}
                    </button>
                  )}
                  {latest.status === "paused" ? (
                    <button
                      className="btn-sm primary"
                      onClick={() => onResume(latest.id)}
                    >
                      <Play size={12} /> {t("transfer.resume")}
                    </button>
                  ) : (
                    <button className="btn-sm" onClick={() => onPause(latest.id)}>
                      <Pause size={12} /> {t("transfer.pause")}
                    </button>
                  )}
                  <button
                    className="btn-sm"
                    onClick={() => onCancel(latest.id)}
                    title={tr("Művelet megszakítása (előzménybe kerül)", "Stop / Cancel")}
                  >
                    <XCircle size={12} /> {t("transfer.cancel")}
                  </button>
                </>
              )}
              {!isActive && hasRemainingOrFailed && (
                <button
                  className="btn-sm primary"
                  onClick={() => onRetryFailed(latest.id)}
                >
                  <RotateCcw size={12} />{" "}
                  {pendingCount > 0 && failedCount === 0
                    ? tr("Folytatás", "Continue")
                    : t("transfer.retry_failed")}
                </button>
              )}
              <button
                className="btn-sm"
                onClick={() => onRestart(latest.id)}
                title={tr("Másolás újraindítása elölről (naplózva)", "Restart from 0%")}
              >
                <RefreshCw size={12} /> {tr("Újraindítás", "Restart")}
              </button>
              {failedCount > 0 && (
                <button
                  className="btn-sm warn"
                  onClick={() => openInspector(latest, "failed")}
                >
                  <AlertTriangle size={12} /> {t("transfer.errors")} (
                  {failedCount.toLocaleString(bcp47)})
                </button>
              )}
              {jobs.length > 1 && (
                <button
                  className="btn-sm"
                  onClick={() => {
                    const curIdx = jobs.findIndex((j) => j.id === latest.id);
                    const next = jobs[(curIdx + 1) % jobs.length];
                    if (next) setSelectedJobId(next.id);
                  }}
                  title={tr("Váltás a párhuzamos feladatok között", "Switch between active jobs")}
                >
                  {jobs.findIndex((j) => j.id === latest.id) + 1}/{jobs.length}
                </button>
              )}
              {onOpenCopyPass && (
                <button
                  className="btn-sm"
                  onClick={onOpenCopyPass}
                  title={tr("Megnyitás CopyPass-ben", "Open in CopyPass")}
                >
                  <Copy size={12} /> CopyPass
                </button>
              )}
              <button
                className="btn-sm"
                onClick={() =>
                  openInspector(latest, failedCount > 0 ? "failed" : "all")
                }
                title={tr("Részletek és helyreállítás", "Details & Recovery")}
              >
                <ListFilter size={12} /> {tr("Részletek", "Details")}
              </button>
              <button
                className="btn-sm"
                onClick={() => {
                  if (onOpenHistory) {
                    onOpenHistory();
                  } else {
                    void openAudit("audit");
                  }
                }}
                title={tr(
                  "Sikeres másolások, mozgások nyomkövetése és felhő mentések",
                  "Transfer History & Cloud Backups"
                )}
              >
                <ClipboardList size={12} /> {tr("Előzmények", "Audit")}
              </button>
              <button
                className="btn-sm danger"
                onClick={() => onDelete(latest.id)}
                title={tr(
                  "Törlés a sávról (minden előzmény megmarad az audit naplóban)",
                  "Delete job (preserved in audit log)"
                )}
              >
                <Trash2 size={12} /> {tr("Törlés", "Delete")}
              </button>
              <button
                className="btn-sm"
                onClick={() => setCollapsed(true)}
                title={tr("Lábléc összecsukása / bezárása", "Collapse footer")}
              >
                <ChevronDown size={13} />
              </button>
            </div>
          </div>

          {/* Dedicated non-jumping 1-line status / path strip */}
          <div
            className={`transfer-current-line ${latest.pause_reason ? "is-warn" : ""}`}
            title={statusLineText}
          >
            {statusLineText ||
              trf("{0} fájl várakozik · {1} kihagyva", "{0} pending · {1} skipped", [pendingCount.toLocaleString(bcp47), latest.skipped_files.toLocaleString(bcp47)])}
          </div>

          <div className="transfer-progress-track">
            <div
              className={`transfer-progress-fill ${failedCount > 0 ? "has-err" : ""}`}
              style={{ width: `${pct}%` }}
            />
            {failedPct > 0 && (
              <div
                className="transfer-progress-err-seg"
                style={{ width: `${failedPct}%` }}
              />
            )}
          </div>
        </>
      )}

      {/* Rich Transfer Inspector & Recovery Modal */}
      {inspectorJob && (
        <div
          className="modal-backdrop"
        >
          <div
            className="modal-box modal-xl transfer-inspector-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <div>
                <h3 style={{ margin: 0 }}>
                  {inspectorJob.label ||
                    (inspectorJob.mode === "move"
                      ? t("transfer.move")
                      : t("transfer.copy"))}{" "}
                  — {tr("Átvitel részletei és helyreállítás", "Inspector & Recovery")}
                </h3>
                <div className="muted-sm">
                  {formatDisplayPath(inspectorJob.source_summary) || "?"} →{" "}
                  <code>{formatDisplayPath(inspectorJob.dest_dir) || "?"}</code>
                </div>
              </div>
              <button
                className="icon-btn"
                onClick={() => setInspectorJobId(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="modal-body">
              {/* Counters strip */}
              <div className="transfer-stat-strip">
                <div className="transfer-stat-chip">
                  <span>{tr("Összes", "Total")}</span>
                  <strong>{inspectorJob.total_files.toLocaleString(bcp47)}</strong>
                </div>
                <div className="transfer-stat-chip ok">
                  <span>{tr("Kész", "Done")}</span>
                  <strong>{inspectorJob.completed_files.toLocaleString(bcp47)}</strong>
                </div>
                <div className="transfer-stat-chip err">
                  <span>{tr("Hibás", "Failed")}</span>
                  <strong>{inspectorJob.failed_files.toLocaleString(bcp47)}</strong>
                </div>
                <div className="transfer-stat-chip warn">
                  <span>{tr("Függőben", "Pending")}</span>
                  <strong>
                    {(
                      inspectorJob.pending_files ??
                      Math.max(
                        0,
                        inspectorJob.total_files -
                          inspectorJob.completed_files -
                          inspectorJob.failed_files -
                          inspectorJob.skipped_files
                      )
                    ).toLocaleString(bcp47)}
                  </strong>
                </div>
                <div className="transfer-stat-chip">
                  <span>{tr("Átvitt adat", "Transferred")}</span>
                  <strong>
                    {fmtBytes(inspectorJob.bytes_done)} /{" "}
                    {fmtBytes(inspectorJob.total_bytes)}
                  </strong>
                </div>
                {(inspectorJob.status === "running" || inspectorJob.status === "queued") && (
                  <div className="transfer-stat-chip">
                    <span>{tr("Becsült idő", "Est. Time Left")}</span>
                    <strong>
                      {inspectorEtaLabel || tr("Számítás…", "Calculating…")}
                    </strong>
                  </div>
                )}
              </div>

              {inspectorJob.pause_reason && (
                <div className="transfer-pause-banner">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>{tr("Automatikus szünet oka:", "Auto-Pause Reason:")}</strong>{" "}
                    {inspectorJob.pause_reason}
                  </div>
                </div>
              )}

              {/* Grouped root-cause summary */}
              {(inspectorJob.error_groups?.length ?? 0) > 0 && (
                <div className="faq-card">
                  <strong style={{ fontSize: 12.5 }}>
                    {tr("Csoportosított hibaokok", "Grouped Error Root Causes")}
                  </strong>
                  <div className="transfer-err-groups">
                    {inspectorJob.error_groups!.map((grp, i) => (
                      <div key={i} className="transfer-err-group-row">
                        <div>
                          <span className="pill-badge warn">{grp.count.toLocaleString(bcp47)}x</span>{" "}
                          <strong style={{ fontSize: 12 }}>{grp.message}</strong>
                          {grp.sample_paths.length > 0 && (
                            <div className="muted-sm" style={{ marginTop: 2 }}>
                              {tr("Példa:", "Sample:")}{" "}
                              <code>{grp.sample_paths[0]}</code>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Continuation / Retarget Destination & Cloud Backup */}
              {(inspectorJob.failed_files > 0 ||
                (inspectorJob.pending_files ?? 0) > 0 ||
                inspectorJob.status === "paused") && (
                <div className="faq-card">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong style={{ fontSize: 12.5 }}>
                      <FolderOutput size={13} style={{ verticalAlign: "-2px" }} />{" "}
                      {tr(
                        "Folytatás vagy átirányítás másik meghajtóra",
                        "Continue or Redirect to Another Destination"
                      )}
                    </strong>
                    <button
                      className="btn-sm"
                      disabled={recoveryBusy}
                      onClick={async () => {
                        setRecoveryBusy(true);
                        setRecoveryMsg(null);
                        setRecoveryErr(null);
                        try {
                          const res = await api.backupTransferToCloud(inspectorJob.id);
                          setRecoveryMsg(
                            res.note ||
                              tr("Állapot elmentve!", "Transfer state backed up!")
                          );
                        } catch (err) {
                          setRecoveryErr(
                            err instanceof Error ? err.message : String(err)
                          );
                        } finally {
                          setRecoveryBusy(false);
                        }
                      }}
                    >
                      <Cloud size={12} />{" "}
                      {tr("Állapot mentése felhőbe", "Backup State to Cloud")}
                    </button>
                  </div>

                  <div className="transfer-options-grid" style={{ marginTop: 8 }}>
                    <label className="modal-field" style={{ marginBottom: 0 }}>
                      <span>
                        {tr(
                          "Cél mappa folytatáshoz (válthatsz új meghajtóra is):",
                          "Destination for continuation (can pick another drive):"
                        )}
                      </span>
                      <input
                        value={continueDest}
                        onChange={(e) => setContinueDest(e.target.value)}
                        placeholder="local:///Volumes/..."
                      />
                    </label>
                    <label className="modal-field" style={{ marginBottom: 0 }}>
                      <span>{t("modal.conflict_label")}</span>
                      <select
                        value={continueConflict}
                        onChange={(e) =>
                          setContinueConflict(e.target.value as ConflictPolicy)
                        }
                      >
                        <option value="overwrite_newer">
                          {t("modal.conflict.overwrite_newer")}
                        </option>
                        <option value="overwrite">
                          {t("modal.conflict.overwrite")}
                        </option>
                        <option value="skip">{t("modal.conflict.skip")}</option>
                        <option value="rename">
                          {t("modal.conflict.rename")}
                        </option>
                      </select>
                    </label>
                  </div>

                  {localVolumes.length > 0 && (
                    <div className="transfer-vol-chips" style={{ marginTop: 6 }}>
                      {localVolumes.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          className={`transfer-vol-chip ${
                            continueDest === v.uri ? "active" : ""
                          }`}
                          onClick={() => setContinueDest(v.uri)}
                        >
                          <HardDrive size={12} />
                          <span>{v.label}</span>
                          <span className="muted-sm">
                            {fmtBytes(v.available_bytes)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div
                    style={{
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                      marginTop: 8,
                    }}
                  >
                    <button
                      className="btn-sm primary"
                      disabled={recoveryBusy || inspectorJob.status === "running"}
                      onClick={async () => {
                        setRecoveryBusy(true);
                        setRecoveryMsg(null);
                        setRecoveryErr(null);
                        try {
                          const updated = await api.continueTransfer(inspectorJob.id, {
                            new_dest_dir: continueDest.trim() || undefined,
                            conflict_policy: continueConflict,
                            include_failed: true,
                            include_pending: true,
                          });
                          onJobUpdated?.(updated);
                          setRecoveryMsg(
                            tr(
                              "Folytatás elindítva a megmaradt és hibás fájlokra!",
                              "Continuation started for pending & failed files!"
                            )
                          );
                        } catch (err) {
                          setRecoveryErr(
                            err instanceof Error ? err.message : String(err)
                          );
                        } finally {
                          setRecoveryBusy(false);
                        }
                      }}
                    >
                      <Play size={12} />{" "}
                      {tr(
                        "Folytatás (Hibás + Függőben lévő fájlok)",
                        "Continue (Failed + Pending Files)"
                      )}
                    </button>

                    {(inspectorJob.pending_files ?? 0) > 0 &&
                      inspectorJob.failed_files > 0 && (
                        <button
                          className="btn-sm"
                          disabled={recoveryBusy || inspectorJob.status === "running"}
                          onClick={async () => {
                            setRecoveryBusy(true);
                            setRecoveryMsg(null);
                            setRecoveryErr(null);
                            try {
                              const updated = await api.continueTransfer(
                                inspectorJob.id,
                                {
                                  new_dest_dir: continueDest.trim() || undefined,
                                  conflict_policy: continueConflict,
                                  include_failed: false,
                                  include_pending: true,
                                }
                              );
                              onJobUpdated?.(updated);
                              setRecoveryMsg(
                                tr(
                                  "Csak a még el nem indított fájlok folytatása elindítva!",
                                  "Continuing pending items only!"
                                )
                              );
                            } catch (err) {
                              setRecoveryErr(
                                err instanceof Error ? err.message : String(err)
                              );
                            } finally {
                              setRecoveryBusy(false);
                            }
                          }}
                        >
                          {tr("Csak a függőben lévők folytatása", "Continue Pending Only")}
                        </button>
                      )}
                  </div>

                  {recoveryMsg && (
                    <div className="dict-status" style={{ marginTop: 6 }}>
                      {recoveryMsg}
                    </div>
                  )}
                  {recoveryErr && (
                    <div className="pane-empty err" style={{ marginTop: 6 }}>
                      {recoveryErr}
                    </div>
                  )}
                </div>
              )}

              {/* Search & Filter paginated items list */}
              <div className="transfer-items-toolbar">
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {(
                    [
                      ["failed", tr("Hibás", "Failed")],
                      ["pending", tr("Függőben", "Pending")],
                      ["done", tr("Kész", "Done")],
                      ["skipped", tr("Kihagyva", "Skipped")],
                      ["all", tr("Összes", "All")],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      className={`btn-sm ${itemFilter === val ? "primary" : ""}`}
                      onClick={() => {
                        setItemFilter(val);
                        setItemOffset(0);
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <div className="transfer-search-box">
                    <Search size={12} />
                    <input
                      value={itemQuery}
                      onChange={(e) => {
                        setItemQuery(e.target.value);
                        setItemOffset(0);
                      }}
                      placeholder={tr("Keresés fájlnévre vagy hibára...", "Filter files or errors...")}
                    />
                  </div>
                  {inspectorJob.failed_files > 0 && (
                    <button
                      className="btn-sm"
                      onClick={async () => {
                        const url = await api.transferErrorsCsvUrl(inspectorJob.id);
                        window.open(url, "_blank", "noopener,noreferrer");
                      }}
                    >
                      <Download size={12} /> {tr("Hibák CSV", "Errors CSV")}
                    </button>
                  )}
                </div>
              </div>

              <div className="sync-table-wrap" style={{ maxHeight: 240, overflowY: "auto" }}>
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>{tr("Forrás", "Source")}</th>
                      <th>{tr("Állapot", "Status")}</th>
                      <th>{tr("Méret", "Size")}</th>
                      <th>{tr("Hiba / Üzenet", "Error / Message")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {itemsLoading ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: "center" }}>
                          {tr("Betöltés...", "Loading...")}
                        </td>
                      </tr>
                    ) : !itemsPage || itemsPage.items.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: "center", color: "var(--muted)" }}>
                          {tr("Nincs találat ebben a szűrőben.", "No matching files in this filter.")}
                        </td>
                      </tr>
                    ) : (
                      itemsPage.items.map((it) => (
                        <tr key={it.id}>
                          <td
                            style={{
                              maxWidth: 280,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                            title={it.source_path}
                          >
                            <code>{it.source_path}</code>
                          </td>
                          <td>
                            <span
                              className={`pill-badge ${
                                it.status === "failed"
                                  ? "warn"
                                  : it.status === "done"
                                    ? "ok"
                                    : ""
                              }`}
                            >
                              {it.status}
                            </span>
                          </td>
                          <td className="mono-num">{fmtBytes(it.total_bytes)}</td>
                          <td className="transfer-err-cell">
                            {it.error || "—"}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {itemsPage && itemsPage.total > 50 && (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: 12,
                  }}
                >
                  <span className="muted-sm">
                    {itemOffset + 1}–
                    {Math.min(itemOffset + itemsPage.items.length, itemsPage.total)}{" "}
                    / {itemsPage.total.toLocaleString(bcp47)}
                  </span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      className="btn-sm"
                      disabled={itemOffset === 0}
                      onClick={() => setItemOffset(Math.max(0, itemOffset - 50))}
                    >
                      {tr("Előző", "Prev")}
                    </button>
                    <button
                      className="btn-sm"
                      disabled={itemOffset + 50 >= itemsPage.total}
                      onClick={() => setItemOffset(itemOffset + 50)}
                    >
                      {tr("Következő", "Next")}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="modal-actions" style={{ marginTop: 10 }}>
              <button
                className="btn-sm"
                onClick={() => {
                  const id = inspectorJob.id;
                  setInspectorJobId(null);
                  onRestart(id);
                }}
              >
                <RefreshCw size={12} /> {tr("Teljes újraindítás", "Restart")}
              </button>
              <button
                className="btn-sm"
                disabled={recoveryBusy}
                onClick={async () => {
                  setRecoveryBusy(true);
                  try {
                    const res = await api.backupTransferToCloud(inspectorJob.id);
                    setRecoveryMsg(res.note || tr("Felhőbe mentve!", "Backed up!"));
                  } catch (e) {
                    setRecoveryErr(e instanceof Error ? e.message : String(e));
                  } finally {
                    setRecoveryBusy(false);
                  }
                }}
              >
                <Cloud size={12} /> {tr("Mentés felhőbe", "Cloud Backup")}
              </button>
              <button
                className="btn-sm danger"
                onClick={() => {
                  const id = inspectorJob.id;
                  setInspectorJobId(null);
                  onDelete(id);
                }}
              >
                <Trash2 size={12} /> {tr("Törlés (naplózva)", "Delete (Logged)")}
              </button>
              <button
                className="btn-sm primary"
                onClick={() => setInspectorJobId(null)}
              >
                {tr("Bezárás", "Close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Audit Log & Cloud Backups Modal */}
      {auditOpen && (
        <div className="modal-backdrop">
          <div
            className="modal-box modal-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3>
                {tr(
                  "SafeCopy Átviteli Napló és Felhő Állapotmentések",
                  "SafeCopy Audit Log & Cloud Transfer Backups"
                )}
              </h3>
              <button
                className="icon-btn"
                onClick={() => setAuditOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="settings-tabs" style={{ marginBottom: 10 }}>
              <button
                className={`tab-btn ${auditTab === "audit" ? "active" : ""}`}
                onClick={() => setAuditTab("audit")}
              >
                <ClipboardList size={13} />{" "}
                {tr("Helyi Audit Napló", "Local Audit Log")}
              </button>
              <button
                className={`tab-btn ${auditTab === "cloud" ? "active" : ""}`}
                onClick={() => setAuditTab("cloud")}
              >
                <Cloud size={13} />{" "}
                {trf("Felhőbe mentett átvitelek ({0})", "Cloud Saved Transfers ({0})", [cloudBackups.length])}
              </button>
            </div>

            {auditTab === "audit" ? (
              <div
                className="sync-table-wrap"
                style={{ maxHeight: 360, overflowY: "auto" }}
              >
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>{tr("Időpont", "Finished")}</th>
                      <th>{tr("Művelet", "Operation")}</th>
                      <th>{tr("Gép / Fiók", "Device / User")}</th>
                      <th>{tr("Honnan → Hova", "Source → Dest")}</th>
                      <th>{tr("Méret", "Size")}</th>
                      <th>BLAKE3</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditEntries.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          style={{ textAlign: "center", color: "var(--muted)" }}
                        >
                          {tr(
                            "Még nincs rögzített átviteli audit bejegyzés.",
                            "No recorded transfers yet."
                          )}
                        </td>
                      </tr>
                    ) : (
                      auditEntries.map((ev) => (
                        <tr key={ev.id}>
                          <td className="mono-num">
                            {new Date(ev.finished_at_ms).toLocaleString(bcp47)}
                          </td>
                          <td>
                            <strong>{ev.label}</strong>{" "}
                            <span className="pill-badge">{ev.status}</span>
                            {ev.transfer_kind === "cross_machine_pq" && (
                              <>
                                {" "}
                                <span className="pq-chip">
                                  {`PQ${ev.transport_route ? ` · ${ev.transport_route.toUpperCase()}` : ""}`}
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
                          </td>
                          <td>
                            {ev.device_name} · <code>{ev.actor_sub}</code>
                          </td>
                          <td
                            style={{
                              maxWidth: 260,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            <code>
                              {ev.source_summary} → {ev.dest_summary}
                            </code>
                          </td>
                          <td className="mono-num">
                            {ev.completed_files}/{ev.total_files} ·{" "}
                            {fmtBytes(ev.total_bytes)}
                          </td>
                          <td>{ev.verified_blake3 ? "✅" : "—"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div
                className="sync-table-wrap"
                style={{ maxHeight: 360, overflowY: "auto" }}
              >
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>{tr("Mentve", "Saved")}</th>
                      <th>{tr("Honnan → Hova", "Source → Dest")}</th>
                      <th>{tr("Állapot", "Progress")}</th>
                      <th>{tr("Megjegyzés", "Note")}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {cloudBackups.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          style={{ textAlign: "center", color: "var(--muted)" }}
                        >
                          {tr(
                            "Még nincs felhőbe mentett átviteli állapot. A Részletek ablakból vagy a másolási opcióknál kapcsolható be.",
                            "No saved cloud transfer states yet."
                          )}
                        </td>
                      </tr>
                    ) : (
                      cloudBackups.map((snap) => (
                        <tr key={snap.id}>
                          <td className="mono-num">
                            {new Date(snap.updated_at_ms).toLocaleString(bcp47)}
                          </td>
                          <td>
                            <code>
                              {snap.source_summary || "?"} →{" "}
                              {snap.dest_dir || "?"}
                            </code>
                          </td>
                          <td className="mono-num">
                            {snap.completed_files}/{snap.total_files} ·{" "}
                            {fmtBytes(snap.bytes_done)} /{" "}
                            {fmtBytes(snap.total_bytes)}
                          </td>
                          <td>
                            {snap.pause_reason || snap.status}
                          </td>
                          <td>
                            <button
                              className="btn-sm primary"
                              disabled={cloudBusyId === snap.id}
                              onClick={async () => {
                                setCloudBusyId(snap.id);
                                try {
                                  const restored =
                                    await api.restoreCloudTransferBackup(
                                      snap.id
                                    );
                                  onJobUpdated?.(restored);
                                  setAuditOpen(false);
                                  openInspector(restored, "all");
                                } finally {
                                  setCloudBusyId(null);
                                }
                              }}
                            >
                              <Play size={12} />{" "}
                              {tr("Betöltés / Folytatás", "Restore")}
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            <div className="modal-actions" style={{ marginTop: 10 }}>
              {auditTab === "audit" && (
                <button
                  className="btn-sm"
                  onClick={async () => {
                    const url = await api.transferAuditCsvUrl(250);
                    window.open(url, "_blank", "noopener,noreferrer");
                  }}
                >
                  <Download size={12} /> CSV
                </button>
              )}
              <button
                className="btn-sm primary"
                onClick={() => setAuditOpen(false)}
              >
                {tr("Bezárás", "Close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
