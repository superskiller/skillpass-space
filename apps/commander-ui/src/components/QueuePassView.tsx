import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  CheckCircle2,
  Coins,
  Cpu,
  FolderOpen,
  Lock,
  Network,
  Play,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ConfidentialEnclaveDto,
  QueueJobDto,
  QueueWorkerDto,
  SpaceCreditSummaryDto,
} from "../types/api";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface QueuePassViewProps {
  activeLocalUri?: string;
  onShowToast: (msg: string) => void;
  onOpenBrainPass?: () => void;
}

export const QueuePassView: React.FC<QueuePassViewProps> = ({
  activeLocalUri,
  onShowToast,
  onOpenBrainPass,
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
  const [pickerOpen, setPickerOpen] = useState(false);

  const [showEnclaveForm, setShowEnclaveForm] = useState(false);
  const [encName, setEncName] = useState("");
  const [encRegion, setEncRegion] = useState("EU-DE");
  const [encProvider, setEncProvider] = useState("skillpass_eu_enclave");
  const [encEndpoint, setEncEndpoint] = useState("");
  const [encRate, setEncRate] = useState(4.0);
  const [verifyingEncId, setVerifyingEncId] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [jobType, setJobType] = useState("photo_ai_batch");
  const [distributionMode, setDistributionMode] = useState<
    "own_machines" | "rented_enclave" | "space_network"
  >("own_machines");
  const [pqEncrypted, setPqEncrypted] = useState(true);
  const [sourceFolder, setSourceFolder] = useState(activeLocalUri || "");
  const [modelId, setModelId] = useState("sdxl-turbo-fp16");
  const [shardCount, setShardCount] = useState(4);
  const [rewardPerShard, setRewardPerShard] = useState(2.5);

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [jList, wList, cSum, encList] = await Promise.all([
        api.listQueueJobs(),
        api.listQueueWorkers(),
        api.getSpaceCredits(),
        api.listQueueEnclaves().catch(() => [] as ConfidentialEnclaveDto[]),
      ]);
      setJobs(jList);
      setWorkers(wList);
      setCredits(cSum);
      setEnclaves(encList);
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

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const created = await api.createQueueJob({
        title: title.trim(),
        job_type: jobType,
        distribution_mode: distributionMode,
        encryption_scheme: pqEncrypted ? "mlkem768_x25519_blake3_chacha20" : "none",
        zero_knowledge_blind: pqEncrypted,
        source_folder_uri: sourceFolder.trim(),
        model_id: modelId.trim(),
        shard_count: Math.max(1, Math.min(32, Number(shardCount) || 4)),
        reward_per_shard: Number(rewardPerShard) || 2.5,
      });
      setJobs((prev) => [created, ...prev]);
      setTitle("");
      const sum = await api.getSpaceCredits();
      setCredits(sum);
      onShowToast(
        trf("Feladat-sor létrehozva ({0} PQ-védett szelet).", "Queue job created ({0} shards).", [created.total_shards])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  return (
    <div className="suite-page">
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Network size={22} color="#7c3aed" />
          <div>
            <h2 style={{ margin: 0 }}>QueuePass</h2>
            <div className="muted-sm">
              {tr("Gépközi AI feladat-elosztás saját gépek és a kvantum-titkosított SkillPass Space Kredit hálózat között.", "Distributed cross-machine AI queues across your devices & PQ-blind Space Network.")}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {onOpenBrainPass && (
            <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
              <Brain size={13} /> <span>{"BrainPass"}</span>
            </button>
          )}
          <button type="button" className="icon-btn" onClick={loadAll}>
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {/* Space Credit & PQ Architecture KPI Strip */}
      <div className="agp-kpi-grid">
        <div className="agp-kpi-card">
          <div className="agp-kpi-icon" style={{ background: "rgba(124,58,237,0.14)", color: "#7c3aed" }}>
            <Coins size={18} />
          </div>
          <div>
            <div className="muted-sm">{tr("Elérhető Space Kredit", "Available Space Credits")}</div>
            <div className="agp-kpi-val">{(credits?.balance ?? 250).toFixed(1)} SPC</div>
            <div className="agp-kpi-sub">
              {trf("Letétben (Escrow): {0} SPC", "Escrow: {0}", [(credits?.escrow_held ?? 0).toFixed(1)])}
            </div>
          </div>
        </div>
        <div className="agp-kpi-card">
          <div className="agp-kpi-icon" style={{ background: "rgba(16,185,129,0.14)", color: "#10b981" }}>
            <Cpu size={18} />
          </div>
          <div>
            <div className="muted-sm">{tr("Elérhető gépek", "Available Workers")}</div>
            <div className="agp-kpi-val">{workers.filter((w) => w.online).length}</div>
            <div className="agp-kpi-sub">
              {workers.filter((w) => w.kind !== "space_community").length} {tr("saját", "own")} ·{" "}
              {workers.filter((w) => w.kind === "space_community").length} Space Network
            </div>
          </div>
        </div>
        <div className="agp-kpi-card">
          <div className="agp-kpi-icon" style={{ background: "rgba(37,99,235,0.14)", color: "#2563eb" }}>
            <ShieldCheck size={18} />
          </div>
          <div>
            <div className="muted-sm">{tr("NIST Kvantumbiztos boríték", "NIST Post-Quantum Enclave")}</div>
            <div className="agp-kpi-val">{"ML-KEM-768 + X25519"}</div>
            <div className="agp-kpi-sub">
              {tr("Nyers fájl rejtve marad a munkás gépén", "Worker never sees raw file contents")}
            </div>
          </div>
        </div>
      </div>

      {/* Create Queue Job */}
      <form className="drive-detail-card" onSubmit={handleCreateJob}>
        <h4 style={{ margin: "0 0 10px" }}>
          {tr("Új gépközi feladat-köteg kiadása", "Create Distributed Queue Job")}
        </h4>
        <div className="prj-datasheet-grid">
          <div className="task-modal-field">
            <label>{tr("Feladat neve*", "Job Title*")}</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr("Pl. 400 fotó AI felskálázás & címkézés", "e.g. 400 Photos AI upscale")}
            />
          </div>
          <div className="task-modal-field">
            <label>{tr("Munkatípus", "Job Type")}</label>
            <select value={jobType} onChange={(e) => setJobType(e.target.value)}>
              <option value="photo_ai_batch">{tr("Fotók feldolgozása Local AI-val", "Photo AI Batch")}</option>
              <option value="markdown_pii_anonymize">{tr("PII-anonimizált Markdown index", "PII-safe Markdown Index")}</option>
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
              <option value="own_machines">
                {tr("Csak saját gépeim (P2P Mesh)", "Own Machines Only (Mesh)")}
              </option>
              <option value="rented_enclave">
                {tr("Bérelt Kvantum Enklávé (Tier 2 · Blind RAM)", "Rented Confidential Enclave (Tier 2 · Blind RAM)")}
              </option>
              <option value="space_network">
                {tr("SkillPass Közösségi Hálózat (PQ-Vak + Space Kredit)", "SkillPass Space Network (PQ-Blind + Credits)")}
              </option>
            </select>
          </div>
          <div className="task-modal-field">
            <label>{tr("AI Modell", "Model")}</label>
            <input value={modelId} onChange={(e) => setModelId(e.target.value)} />
          </div>
          <div className="task-modal-field">
            <label>{tr("Szeletek száma (Shards)", "Shard Count")}</label>
            <input
              type="number"
              min={1}
              max={32}
              value={shardCount}
              onChange={(e) => setShardCount(Number(e.target.value))}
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
            <label>{tr("Forrás mappa", "Source Folder")}</label>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={sourceFolder}
                onChange={(e) => setSourceFolder(e.target.value)}
                placeholder="local:///Users/.../Photos"
                style={{ flex: 1 }}
              />
              <button type="button" className="btn-sm" onClick={() => setPickerOpen(true)}>
                <FolderOpen size={13} /> {tr("Tallózás", "Browse")}
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
          <label className="modal-check">
            <input
              type="checkbox"
              checked={pqEncrypted}
              onChange={(e) => setPqEncrypted(e.target.checked)}
            />
            <Lock size={13} />
            <span>
              {tr("NIST FIPS 203 ML-KEM-768 + X25519 + ChaCha20 vak szeletelés — a távoli gép nem látja a fájlokat, csak a számítási borítékot dolgozza fel", "NIST FIPS 203 ML-KEM-768 + X25519 + ChaCha20 blind sharding — worker cannot inspect raw files")}
            </span>
          </label>
          <button type="submit" className="btn-primary">
            <Plus size={14} />{" "}
            {distributionMode === "space_network"
              ? trf("Köteg kiadása ({0} SPC letét)", "Submit ({0} SPC escrow)", [(shardCount * rewardPerShard).toFixed(1)])
              : tr("Köteg létrehozása", "Create Job")}
          </button>
        </div>
      </form>

      {/* Active Workers Strip */}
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
            <span className="pill-badge">
              {w.risk_label || (w.kind === "space_community" ? "Tier 3 · Space" : "Tier 1 · Own")}
            </span>
          </div>
        ))}
      </div>

      {/* Confidential Compute Enclaves (Tier 2 · Blind RAM) */}
      <div className="drive-detail-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Server size={16} color="#2563EB" />
            <div>
              <strong>{tr("Bérelt Kvantum Enklávék (Tier 2 · Blind RAM)", "Confidential Compute Enclaves (Tier 2 · Blind RAM)")}</strong>
              <div className="muted-sm">
                {tr(
                  "ML-KEM-768 + X25519 hardveresen izolált számítási csomópontok nulla nyers-adat hozzáféréssel",
                  "NIST ML-KEM-768 + X25519 isolated compute nodes with zero raw plaintext retention"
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

      {/* Jobs */}
      {loading && jobs.length === 0 ? (
        <ModuleSkeleton variant="dashboard" />
      ) : (
        <div className="suite-card-list">
          {jobs.map((job) => {
            const pct = job.total_shards
              ? Math.round((job.completed_shards / job.total_shards) * 100)
              : 0;
            return (
              <div key={job.id} className="drive-detail-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{job.title}</strong>
                    <span className="pill-badge">{job.distribution_mode}</span>
                    {job.zero_knowledge_blind && (
                      <span className="pill-badge">
                        <Lock size={10} /> {job.encryption_scheme}
                      </span>
                    )}
                    <span className="pill-badge">
                      {job.completed_shards}/{job.total_shards} ({pct}%)
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={executingJobId === job.id || job.completed_shards >= job.total_shards}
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
                      {executingJobId === job.id
                        ? tr("Futtatás…", "Executing…")
                        : tr("Futtatás (P2P / Helyi)", "Execute on Mesh")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={async () => {
                        const upd = await api.dispatchQueueJob(job.id);
                        setJobs((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                        onShowToast(tr("Szeletek szétosztva a csomópontokra!", "Dispatched shards!"));
                      }}
                    >
                      <Send size={12} /> {tr("Kiosztás gépekre", "Dispatch Shards")}
                    </button>
                    {onOpenBrainPass &&
                      (job.job_type === "markdown_pii_anonymize" || job.job_type === "ocr_pdf_vision") && (
                        <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
                          <Brain size={12} /> <span>{tr("Megnyitás BrainPass-ban", "Open in BrainPass")}</span>
                        </button>
                      )}
                    <button
                      type="button"
                      className="btn-sm danger"
                      onClick={async () => {
                        await api.deleteQueueJob(job.id);
                        setJobs((prev) => prev.filter((x) => x.id !== job.id));
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="prj-progress-track" style={{ margin: "8px 0" }}>
                  <div className="prj-progress-fill" style={{ width: `${pct}%`, background: "#7c3aed" }} />
                </div>
                <div className="queue-shards-grid">
                  {job.shards.map((sh) => (
                    <div key={sh.id} className="queue-shard-card">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                        <strong>#{sh.shard_index + 1} · {sh.input_ref.split("/").pop()}</strong>
                        <span className="pill-badge">{sh.status}</span>
                      </div>
                      {sh.pq_envelope_id && (
                        <code style={{ fontSize: 10, color: "var(--muted)" }}>{sh.pq_envelope_id}</code>
                      )}
                      <div className="muted-sm">
                        {sh.assigned_node_name || (tr("Kiosztásra vár", "Unassigned"))}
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
                              ? tr("Kész (+Kredit jóváírás)", "Complete (+Credit)")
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
              </div>
            );
          })}
        </div>
      )}

      {pickerOpen && (
        <FolderPickerModal
          initialUri={sourceFolder || "local:///"}
          onSelect={(uri) => setSourceFolder(uri)}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  );
};
