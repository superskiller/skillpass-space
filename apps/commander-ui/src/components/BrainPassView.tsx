import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Brain,
  Clock,
  Copy,
  Database,
  Eye,
  EyeOff,
  FileSearch,
  FolderKanban,
  FolderOpen,
  HardDrive,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AppIconBadge } from "../utils/appIcons";
import type {
  AgentDto,
  BrainComplianceReportDto,
  BrainDocDto,
  BrainStatsDto,
  BrainWatchRuleDto,
  RoleDefinitionDto,
} from "../types/api";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal } from "./FolderPickerModal";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";
import { BrainMemoryInstinctsPanel } from "./BrainMemoryInstinctsPanel";

interface BrainPassViewProps {
  isMobile?: boolean;
  defaultFolderPath?: string;
  onShowToast?: (msg: string) => void;
  onOpenSourceUri?: (uri: string) => void;
  onSendToQueuePass?: () => void;
  onCreateProjectTask?: (doc: {
    title: string;
    source_uri: string;
    markdown_anonymized: string;
  }) => void;
}

type BrainTab = "search" | "ingest" | "memory" | "instincts" | "scope" | "automation";
type SourceFilter =
  | "all"
  | "local_file"
  | "notespass"
  | "talkpass"
  | "connectpass"
  | "drivepass"
  | "cloudpass"
  | "queuepass"
  | "contract"
  | "manual";
type SensitivityLevel = "public" | "internal" | "confidential" | "restricted";


export const BrainPassView: React.FC<BrainPassViewProps> = ({
  isMobile = false,
  defaultFolderPath = "",
  onShowToast,
  onOpenSourceUri,
  onSendToQueuePass,
  onCreateProjectTask,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [tab, setTab] = useState<BrainTab>("search");
  const initialCache = useMemo(
    () => readViewCache<{ stats: BrainStatsDto | null; docs: BrainDocDto[] }>("brainpass_v1"),
    []
  );
  const [stats, setStats] = useState<BrainStatsDto | null>(() => initialCache?.stats ?? null);
  const [docs, setDocs] = useState<BrainDocDto[]>(() => initialCache?.docs ?? []);
  const [roles, setRoles] = useState<RoleDefinitionDto[]>([]);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [loading, setLoading] = useState(docs.length === 0 && !stats);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Search & Preview
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [selectedDoc, setSelectedDoc] = useState<BrainDocDto | null>(null);
  const [rehydratedText, setRehydratedText] = useState<string | null>(null);
  const [rehydrating, setRehydrating] = useState(false);
  const [enrichingDoc, setEnrichingDoc] = useState(false);

  // Access edit modal
  const [accessDoc, setAccessDoc] = useState<BrainDocDto | null>(null);
  const [accessSens, setAccessSens] = useState<SensitivityLevel>("internal");
  const [accessRoles, setAccessRoles] = useState<string[]>([]);
  const [accessAgents, setAccessAgents] = useState<string[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);

  // Ingestion tab state
  const [folderPath, setFolderPath] = useState(defaultFolderPath);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [pickerTarget, setPickerTarget] = useState<"ingest" | "watcher" | null>(null);
  const [folderSens, setFolderSens] = useState<SensitivityLevel>("internal");
  const [ingestingFolder, setIngestingFolder] = useState(false);
  const [incNotes, setIncNotes] = useState(true);
  const [incTalk, setIncTalk] = useState(true);
  const [incConnect, setIncConnect] = useState(true);
  const [incDrives, setIncDrives] = useState(true);
  const [incCloud, setIncCloud] = useState(true);
  const [queueingFolder, setQueueingFolder] = useState(false);
  const [ingestingSources, setIngestingSources] = useState(false);
  const [manualTitle, setManualTitle] = useState("");
  const [manualKind, setManualKind] = useState<"contract" | "manual">("contract");
  const [manualSens, setManualSens] = useState<SensitivityLevel>("confidential");
  const [manualBody, setManualBody] = useState("");
  const [savingManual, setSavingManual] = useState(false);

  // Scope simulator tab
  const [simAgentId, setSimAgentId] = useState("");
  const [simRoleId, setSimRoleId] = useState("");
  const [simDocs, setSimDocs] = useState<BrainDocDto[]>([]);
  const [simLoading, setSimLoading] = useState(false);

  // Automation / Watchers & Compliance Report tab
  const [watchers, setWatchers] = useState<BrainWatchRuleDto[]>([]);
  const [compliance, setCompliance] = useState<BrainComplianceReportDto | null>(null);
  const [watchName, setWatchName] = useState("");
  const [watchKind, setWatchKind] = useState<"folder" | "unified_sources" | "cloud_mount">("folder");
  const [watchPath, setWatchPath] = useState(defaultFolderPath);
  const [watchInterval, setWatchInterval] = useState(60);
  const [watchSens, setWatchSens] = useState<SensitivityLevel>("internal");
  const [watchAutoEnrich, setWatchAutoEnrich] = useState(true);
  const [savingWatch, setSavingWatch] = useState(false);
  const [runningWatchId, setRunningWatchId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [st, d, r, ag, w, comp] = await Promise.all([
        api.getBrainStats(),
        api.listBrainDocs({ q: query, source_kind: sourceFilter, limit: 120 }),
        api.listRoles().catch(() => [] as RoleDefinitionDto[]),
        api.listAgents().catch(() => [] as AgentDto[]),
        api.listBrainWatchers().catch(() => [] as BrainWatchRuleDto[]),
        api.getBrainComplianceReport().catch(() => null),
      ]);
      setStats(st);
      setDocs(d);
      setRoles(r);
      setAgents(ag);
      setWatchers(w);
      if (comp) setCompliance(comp);
      writeViewCache("brainpass_v1", { stats: st, docs: d });
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [query, sourceFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (defaultFolderPath && !folderPath) {
      setFolderPath(defaultFolderPath);
    }
  }, [defaultFolderPath, folderPath]);

  const handleOpenDoc = (d: BrainDocDto) => {
    setSelectedDoc(d);
    setRehydratedText(null);
  };

  const handleToggleRehydrate = async () => {
    if (!selectedDoc) return;
    if (rehydratedText !== null) {
      setRehydratedText(null);
      return;
    }
    setRehydrating(true);
    try {
      const res = await api.rehydrateBrainDoc(selectedDoc.id);
      setRehydratedText(res.rehydrated_markdown);
      if (!res.vault_unlocked && selectedDoc.pii_tokens_count > 0) {
        onShowToast?.(
          tr(
            "A Vault zárolva van — a kulcspár visszafejtéséhez előbb oldd fel a Kvantum Vaultot.",
            "Vault is locked — unlock PQ Vault to rehydrate PII tokens."
          )
        );
      }
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setRehydrating(false);
    }
  };

  const openAccessModal = (d: BrainDocDto) => {
    setAccessDoc(d);
    setAccessSens((d.sensitivity as SensitivityLevel) || "internal");
    setAccessRoles(d.allowed_role_ids || []);
    setAccessAgents(d.allowed_agent_ids || []);
  };

  const handleSaveAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessDoc) return;
    setSavingAccess(true);
    try {
      const res = await api.updateBrainDocAccess(accessDoc.id, {
        sensitivity: accessSens,
        allowed_role_ids: accessRoles,
        allowed_agent_ids: accessAgents,
      });
      setAccessDoc(null);
      if (selectedDoc?.id === res.doc.id) {
        setSelectedDoc(res.doc);
      }
      onShowToast?.(tr("Hozzáférés és titkosság mentve", "Document scope saved"));
      await loadData();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingAccess(false);
    }
  };

  const handleIngestFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPath.trim() && selectedPaths.length === 0) return;
    setIngestingFolder(true);
    try {
      const res = await api.ingestBrainFolder({
        path: (selectedPaths[0] || folderPath).trim(),
        paths: selectedPaths.length > 0 ? selectedPaths : undefined,
        sensitivity: folderSens,
      });
      onShowToast?.(
        trf(
          "{0} fájl indexelve (PII token: {1}, kitakart titok: {2})",
          "Indexed {0} files ({1} PII tokens, {2} secrets redacted)",
          [res.ingested, res.pii_tokens, res.secrets_redacted]
        )
      );
      setTab("search");
      await loadData();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setIngestingFolder(false);
    }
  };

  const handleIngestSources = async () => {
    setIngestingSources(true);
    try {
      const res = await api.ingestBrainSources({
        include_connect: incConnect,
        include_talk: incTalk,
        include_notes: incNotes,
        include_drives: incDrives,
        include_cloud: incCloud,
        sensitivity: "internal",
      });
      onShowToast?.(
        trf(
          "{0} forrás elem beépítve a Vault agyba ({1} PII token)",
          "Ingested {0} source records into Vault Brain ({1} PII tokens)",
          [res.ingested, res.pii_tokens]
        )
      );
      setTab("search");
      await loadData();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setIngestingSources(false);
    }
  };

  const handleQueueFolder = async () => {
    if (!folderPath.trim() && selectedPaths.length === 0) {
      onShowToast?.(tr("Add meg a forrás mappát a QueuePass indításához.", "Enter a folder path first."));
      return;
    }
    setQueueingFolder(true);
    try {
      const res = await api.ingestBrainQueue({
        path: (selectedPaths[0] || folderPath).trim(),
        paths: selectedPaths.length > 0 ? selectedPaths : undefined,
        distribution_mode: "own_machines",
        sensitivity: folderSens,
        execute_now: true,
      });
      onShowToast?.(
        trf(
          "QueuePass elosztott indexelés lefutott ({0}/{1} szelet).",
          "QueuePass distributed indexing completed ({0}/{1} shards).",
          [res.job.completed_shards, res.job.total_shards]
        )
      );
      setTab("search");
      await loadData();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueingFolder(false);
    }
  };

  const handleEnrichSelectedDoc = async () => {
    if (!selectedDoc) return;
    setEnrichingDoc(true);
    try {
      const res = await api.enrichBrainDoc(selectedDoc.id);
      setSelectedDoc(res.doc);
      setRehydratedText(null);
      setDocs((prev) => prev.map((x) => (x.id === res.doc.id ? res.doc : x)));
      onShowToast?.(
        trf(
          "Lokális AI összefoglaló elkészült ({0}).",
          "Zero-Cloud AI summary appended ({0}).",
          [res.engine]
        )
      );
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setEnrichingDoc(false);
    }
  };

  const handleIngestManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim() || !manualBody.trim()) return;
    setSavingManual(true);
    try {
      const res = await api.ingestBrainManual({
        source_kind: manualKind,
        title: manualTitle.trim(),
        raw_markdown: manualBody.trim(),
        sensitivity: manualSens,
      });
      setManualTitle("");
      setManualBody("");
      onShowToast?.(
        trf(
          "Markdown anonimizálva: {0} PII token, {1} titok eltávolítva",
          "Markdown anonymized: {0} PII tokens, {1} secrets stripped",
          [res.doc.pii_tokens_count, res.doc.secrets_redacted_count]
        )
      );
      setTab("search");
      await loadData();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingManual(false);
    }
  };

  const runScopeSim = useCallback(async () => {
    setSimLoading(true);
    try {
      const list = await api.listBrainDocs({
        agent_id: simAgentId || undefined,
        role_id: simRoleId || undefined,
        limit: 100,
      });
      setSimDocs(list);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSimLoading(false);
    }
  }, [simAgentId, simRoleId, onShowToast]);

  useEffect(() => {
    if (tab === "scope") {
      void runScopeSim();
    }
  }, [tab, runScopeSim]);

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* NotesPass-grade Header */}
      <div className="vault-header mp-header-notes-style">
        <div className="vault-title">
          <AppIconBadge appId="brainpass" size="lg" />
          <div style={{ minWidth: 0 }}>
            <h2>{"BrainPass"}</h2>
            <p className="muted-sm">
              {tr(
                "Vállalati Vault Agy · Anonimizált Markdown index, PII kulcspár-visszafejtés & Agent jogosultság",
                "Corporate Vault Brain · Anonymized Markdown index, PII key-pair rehydration & Agent scopes"
              )}
            </p>
          </div>
        </div>
        <div className="vault-actions">
          {stats && (
            <span className={`pill-badge ${stats.vault_unlocked ? "ok" : "muted"}`}>
              {stats.vault_unlocked ? <Unlock size={11} /> : <Lock size={11} />}{" "}
              {stats.vault_unlocked
                ? tr("Vault kulcspár aktív", "Vault Key-Pairs Unlocked")
                : tr("Vault zárolva", "Vault Locked")}
            </span>
          )}
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => setTab("ingest")}
          >
            <Plus size={13} />
            <span>{tr("Új adatforrás / Begyűjtés", "Ingest Data")}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void loadData()}
            aria-label={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {errMsg && <div className="viewer-warn">{errMsg}</div>}

      {/* Summary KPI Bar */}
      {stats && (
        <div className="mp-spec-grid">
          <div className="mp-spec-tile">
            <span className="mp-spec-label">{tr("Indexelt dokumentumok", "Indexed Documents")}</span>
            <strong className="mp-spec-val">{`${stats.total_docs}`}</strong>
            <span className="muted-sm">{fmtBytes(stats.total_bytes)}</span>
          </div>
          <div className="mp-spec-tile">
            <span className="mp-spec-label">{tr("Anonimizált PII kulcspárok", "Anonymized PII Tokens")}</span>
            <strong className="mp-spec-val">{`${stats.total_pii_tokens}`}</strong>
            <span className="muted-sm">{tr("Visszafejthető zárt Vaultból", "Rehydratable in PQ Vault")}</span>
          </div>
          <div className="mp-spec-tile">
            <span className="mp-spec-label">{tr("Végleg eltávolított titkok", "Stripped Raw Secrets")}</span>
            <strong className="mp-spec-val">{`${stats.total_secrets_redacted}`}</strong>
            <span className="muted-sm">{tr("API kulcsok / privát kulcsok védve", "Zero plaintext leakage")}</span>
          </div>
        </div>
      )}

      {/* Prominent Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        {(
          [
            ["search", trf("Kereső & Tudásbázis ({0})", "Knowledge Search ({0})", [docs.length])],
            ["ingest", tr("Adatbegyűjtés (Ingest)", "Multi-Source Ingest")],
            ["memory", tr("Memory Vault", "Memory Vault")],
            ["instincts", tr("Ösztönök (Tanulás)", "Instincts (Learning)")],
            ["scope", tr("Agent & RolePass Szimulátor", "Agent & Role Scopes")],
            ["automation", tr("Ütemező & GDPR Audit", "Scheduler & GDPR Audit")],
          ] as [BrainTab, string][]
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`sp-pill-tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="vault-body">
        {loading && !stats ? (
          <div className="vault-list">
            <div className="sp-skeleton" style={{ height: 96 }} />
            <div className="sp-skeleton" style={{ height: 140 }} />
          </div>
        ) : tab === "search" ? (
          <div className="vault-list">
            <div className="sp-surface-card" style={{ gap: 10 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <div className="mp-search-box" style={{ flex: 1, minWidth: 220 }}>
                  <Search size={13} />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={tr(
                      "Keresés tartalom, szerződés, e-mail, projekt vagy OCR jegyzetben…",
                      "Full-text search inside anonymized Markdown docs…"
                    )}
                  />
                </div>
                <button type="button" className="btn-sm" onClick={() => void loadData()}>
                  <FileSearch size={13} />
                  <span>{tr("Keresés", "Search")}</span>
                </button>
              </div>
              <div className="mp-filter-pills">
                {(
                  [
                    ["all", tr("Minden forrás", "All Sources")],
                    ["local_file", tr("Helyi fájlok", "Local Files")],
                    ["contract", tr("Szerződések", "Contracts")],
                    ["notespass", "NotesPass"],
                    ["talkpass", "TalkPass"],
                    ["connectpass", "ConnectPass"],
                    ["drivepass", "DrivePass"],
                    ["cloudpass", "CloudPass"],
                    ["queuepass", "QueuePass"],
                  ] as [SourceFilter, string][]
                ).map(([sid, slbl]) => (
                  <button
                    key={sid}
                    type="button"
                    className={`mp-chip ${sourceFilter === sid ? "active" : ""}`}
                    onClick={() => setSourceFilter(sid)}
                  >
                    {slbl}
                  </button>
                ))}
              </div>
            </div>

            {docs.length === 0 ? (
              <div className="sp-surface-card">
                <span className="muted-sm">
                  {tr(
                    "Még nincs dokumentum a találatok között. Nyisd meg az „Adatbegyűjtés (Ingest)” fület mappák, szerződések, jegyzetek vagy csatornák indexeléséhez.",
                    "No indexed documents matched. Open the Multi-Source Ingest tab to index folders, contracts, notes, or channels."
                  )}
                </span>
              </div>
            ) : (
              docs.map((d) => (
                <div
                  key={d.id}
                  className="sp-surface-card"
                  style={{
                    borderLeft: `4px solid ${
                      d.sensitivity === "restricted"
                        ? "#DC2626"
                        : d.sensitivity === "confidential"
                        ? "#D97706"
                        : "#2563EB"
                    }`,
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong>{d.title}</strong>
                        <span className="pill-badge primary">{d.source_kind}</span>
                        <span className={`pill-badge ${d.sensitivity === "restricted" ? "danger" : "muted"}`}>
                          {d.sensitivity}
                        </span>
                        {d.pii_tokens_count > 0 && (
                          <span className="pill-badge ok">
                            <KeyRound size={11} />{" "}
                            {trf("{0} PII kulcspár", "{0} PII tokens", [d.pii_tokens_count])}
                          </span>
                        )}
                      </div>
                      <div className="muted-sm" style={{ marginTop: 4 }}>
                        <code>{d.source_uri}</code>
                        {d.source_machine ? ` · ${d.source_machine}` : ""} ·{" "}
                        {new Date(d.updated_at_ms).toLocaleDateString(bcp47)}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={() => handleOpenDoc(d)}
                      >
                        <Eye size={12} /> <span>{tr("Megtekintés", "Preview")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => openAccessModal(d)}
                      >
                        <ShieldCheck size={12} /> <span>{tr("Jogosultság", "Access")}</span>
                      </button>
                      {d.source_uri.startsWith("local://") && onOpenSourceUri && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => onOpenSourceUri(d.source_uri)}
                        >
                          <FolderOpen size={12} /> <span>{"FilePass"}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.deleteBrainDoc(d.id);
                          await loadData();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="muted-sm" style={{ maxHeight: 54, overflow: "hidden" }}>
                    {d.markdown_anonymized.slice(0, 220)}
                  </div>
                </div>
              ))
            )}
          </div>
        ) : tab === "ingest" ? (
          <div className="vault-list">
            {/* 1. Recursive Folder / Drive Extractor */}
            <form className="sp-surface-card" onSubmit={handleIngestFolder}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong>{tr("Helyi mappa / meghajtó feldolgozása Markdownba (DOCX, XLSX, PDF, CSV, Képek)", "Local Folder / Drive -> Anonymized Markdown Indexer")}</strong>
                {onSendToQueuePass && (
                  <button type="button" className="btn-xs" onClick={onSendToQueuePass}>
                    <Sparkles size={12} /> <span>{tr("Elosztás QueuePass-szal", "Distribute via QueuePass")}</span>
                  </button>
                )}
              </div>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Mappa vagy fájl(ok) útvonala", "Folder or file path(s)")}</span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <input
                      className="path-input"
                      style={{ flex: "1 1 220px", minWidth: 0 }}
                      value={folderPath}
                      onChange={(e) => setFolderPath(e.target.value)}
                      placeholder={"/Users/me/Documents/Contracts"}
                      required={selectedPaths.length === 0}
                    />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setPickerTarget("ingest")}
                    >
                      <FolderOpen size={13} /> <span>{tr("Tallózás (Fájl / Mappa)", "Browse (File / Folder)")}</span>
                    </button>
                  </div>
                </label>
                <label className="modal-field">
                  <span>{tr("Titkossági szint", "Sensitivity Level")}</span>
                  <select
                    className="path-input"
                    value={folderSens}
                    onChange={(e) => setFolderSens(e.target.value as SensitivityLevel)}
                  >
                    <option value="public">{tr("Nyilvános", "Public")}</option>
                    <option value="internal">{tr("Belső céges", "Internal")}</option>
                    <option value="confidential">{tr("Bizalmas", "Confidential")}</option>
                    <option value="restricted">{tr("Szigorúan korlátozott", "Restricted")}</option>
                  </select>
                </label>
              </div>
              {selectedPaths.length > 0 && (
                <div className="picker-chip-list">
                  <span className="muted-sm">{trf("Kijelölt elemek ({0}):", "Selected items ({0}):", [selectedPaths.length])}</span>
                  {selectedPaths.map((p) => (
                    <span key={p} className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <span className="truncate" style={{ maxWidth: 220 }}>{p.split("/").pop() || p}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ padding: 0 }}
                        onClick={() => setSelectedPaths((prev) => prev.filter((x) => x !== p))}
                        aria-label={tr("Eltávolítás", "Remove")}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <button type="button" className="btn-xs" onClick={() => setSelectedPaths([])}>
                    {tr("Mind törlése", "Clear all")}
                  </button>
                </div>
              )}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="submit" className="btn-sm primary" disabled={ingestingFolder || queueingFolder}>
                  <FolderOpen size={13} />
                  <span>
                    {ingestingFolder
                      ? tr("Feldolgozás és anonimizálás…", "Indexing & anonymizing…")
                      : tr("Mappa beolvasása a Vault agyba", "Index Folder into Brain")}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={queueingFolder || ingestingFolder}
                  onClick={() => void handleQueueFolder()}
                >
                  <Sparkles size={13} />
                  <span>
                    {queueingFolder
                      ? tr("QueuePass szeletelés…", "Dispatching shards…")
                      : tr("Elosztott QueuePass P2P indexelés", "Distribute via QueuePass Mesh")}
                  </span>
                </button>
              </div>
            </form>

            {/* 2. Unified App Sources Ingester */}
            <div className="sp-surface-card">
              <strong>{tr("Csatlakoztatott modulok egygombos adatgyűjtése", "Unified Internal & Channel Sync")}</strong>
              <div className="mp-rule-toggles">
                <label className="mp-check-item">
                  <input type="checkbox" checked={incNotes} onChange={(e) => setIncNotes(e.target.checked)} />
                  <span>{"NotesPass"}</span>
                </label>
                <label className="mp-check-item">
                  <input type="checkbox" checked={incTalk} onChange={(e) => setIncTalk(e.target.checked)} />
                  <span>{"TalkPass"}</span>
                </label>
                <label className="mp-check-item">
                  <input type="checkbox" checked={incConnect} onChange={(e) => setIncConnect(e.target.checked)} />
                  <span>{tr("ConnectPass (Slack, E-mail, Telegram, Webhook…)", "ConnectPass (All Channels)")}</span>
                </label>
                <label className="mp-check-item">
                  <input type="checkbox" checked={incDrives} onChange={(e) => setIncDrives(e.target.checked)} />
                  <span>{tr("DrivePass meghajtó leltár", "DrivePass Volume Inventory")}</span>
                </label>
                <label className="mp-check-item">
                  <input type="checkbox" checked={incCloud} onChange={(e) => setIncCloud(e.target.checked)} />
                  <span>{tr("CloudPass csatolt felhők", "CloudPass Mounts")}</span>
                </label>
              </div>
              <div>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={ingestingSources}
                  onClick={() => void handleIngestSources()}
                >
                  <Database size={13} />
                  <span>
                    {ingestingSources
                      ? tr("Begyűjtés folyamatban…", "Syncing sources…")
                      : tr("Kiválasztott források begyűjtése", "Ingest Selected Sources")}
                  </span>
                </button>
              </div>
            </div>

            {/* 3. Quick Contract / Document PII Anonymizer */}
            <form className="sp-surface-card" onSubmit={handleIngestManual}>
              <strong>{tr("Gyors szerződés / dokumentum PII anonimizálás és rögzítés", "Quick Contract / Document PII Anonymizer")}</strong>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Cím", "Document Title")}</span>
                  <input
                    className="path-input"
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder={tr("pl. 2026 Ügyvédi Megbízási Szerződés", "e.g. 2026 Vendor NDA")}
                    required
                  />
                </label>
                <div className="mp-modal-2col">
                  <label className="modal-field">
                    <span>{tr("Típus", "Type")}</span>
                    <select
                      className="path-input"
                      value={manualKind}
                      onChange={(e) => setManualKind(e.target.value as "contract" | "manual")}
                    >
                      <option value="contract">{tr("Szerződés", "Contract")}</option>
                      <option value="manual">{tr("Jegyzet / Szabályzat", "Policy / Manual")}</option>
                    </select>
                  </label>
                  <label className="modal-field">
                    <span>{tr("Titkosság", "Sensitivity")}</span>
                    <select
                      className="path-input"
                      value={manualSens}
                      onChange={(e) => setManualSens(e.target.value as SensitivityLevel)}
                    >
                      <option value="internal">{tr("Belső", "Internal")}</option>
                      <option value="confidential">{tr("Bizalmas", "Confidential")}</option>
                      <option value="restricted">{tr("Korlátozott", "Restricted")}</option>
                    </select>
                  </label>
                </div>
              </div>
              <textarea
                className="path-input"
                rows={4}
                value={manualBody}
                onChange={(e) => setManualBody(e.target.value)}
                placeholder={tr(
                  "Illeszd be a nyers szöveget (e-mail, IBAN, adószám, API kulcs automatikusan tokenizálva / kitakarva lesz)…",
                  "Paste raw text — emails, IBANs, tax IDs become reversible Vault tokens while API keys/secrets are redacted…"
                )}
                required
              />
              <div>
                <button type="submit" className="btn-sm primary" disabled={savingManual}>
                  <Save size={13} />
                  <span>
                    {savingManual
                      ? tr("Anonimizálás…", "Anonymizing…")
                      : tr("Anonimizálás & Mentés a Vaultba", "Anonymize & Save")}
                  </span>
                </button>
              </div>
            </form>
          </div>
        ) : tab === "memory" || tab === "instincts" ? (
          <BrainMemoryInstinctsPanel
            mode={tab}
            onShowToast={onShowToast}
          />
        ) : tab === "scope" ? (
          <div className="vault-list">
            <div className="sp-surface-card">
              <strong>{tr("AgentPass & RolePass MCP Láthatósági Szimulátor", "AgentPass & RolePass MCP Visibility Simulator")}</strong>
              <p className="muted-sm" style={{ margin: 0 }}>
                {tr(
                  "Ellenőrizd pontosan, mely anonimizált dokumentumokat érheti el egy kiválasztott AI Agent vagy Szerepkör kifelé (MCP eszközökön keresztül).",
                  "Inspect exactly which anonymized Markdown docs an AI Agent or RolePass role is allowed to see via MCP."
                )}
              </p>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Szimulált AI Agent", "Simulated AI Agent")}</span>
                  <select
                    className="path-input"
                    value={simAgentId}
                    onChange={(e) => setSimAgentId(e.target.value)}
                  >
                    <option value="">{tr("— Minden Agent / Nincs szűrés —", "— No Agent Filter —")}</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {`${a.name} (${a.provider})`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Szimulált RolePass Szerepkör", "Simulated RolePass Role")}</span>
                  <select
                    className="path-input"
                    value={simRoleId}
                    onChange={(e) => setSimRoleId(e.target.value)}
                  >
                    <option value="">{tr("— Nincs szerepkör szűrés —", "— No Role Filter —")}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {simLoading ? (
              <div className="sp-skeleton" style={{ height: 110 }} />
            ) : simDocs.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Ez a szerepkör/agent jelenleg egyetlen fájlt sem lát.", "This agent/role sees zero matching documents.")}
              </div>
            ) : (
              simDocs.map((d) => (
                <div key={d.id} className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", padding: "10px 14px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Bot size={14} color="#2563EB" />
                    <strong>{d.title}</strong>
                    <span className="pill-badge muted">{d.source_kind}</span>
                    <span className="pill-badge primary">{d.sensitivity}</span>
                  </div>
                  <button type="button" className="btn-xs" onClick={() => handleOpenDoc(d)}>
                    <Eye size={12} /> <span>{tr("Előnézet", "Preview")}</span>
                  </button>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="vault-list">
            {/* Scheduled Autonomous Crawler */}
            <form
              className="sp-surface-card"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!watchName.trim()) return;
                setSavingWatch(true);
                try {
                  await api.upsertBrainWatcher({
                    name: watchName.trim(),
                    source_kind: watchKind,
                    target_path: watchKind === "folder" ? (watchPath.trim() || folderPath.trim()) : "",
                    interval_minutes: watchInterval,
                    sensitivity: watchSens,
                    auto_enrich: watchAutoEnrich,
                    enabled: true,
                  });
                  setWatchName("");
                  onShowToast?.(tr("Ütemezett BrainPass szabály elmentve.", "Scheduled crawler rule saved."));
                  await loadData();
                } catch (err) {
                  onShowToast?.(err instanceof Error ? err.message : String(err));
                } finally {
                  setSavingWatch(false);
                }
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Clock size={15} color="#2563EB" />
                <strong>{tr("Ütemezett autonóm adatbegyűjtő (Crawler)", "Scheduled Autonomous Crawler")}</strong>
              </div>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Szabály neve*", "Rule Name*")}</span>
                  <input
                    className="path-input"
                    required
                    value={watchName}
                    onChange={(e) => setWatchName(e.target.value)}
                    placeholder={tr("pl. Óránkénti Szerződések Szinkron", "e.g. Hourly Contracts Index")}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Forrás típus", "Source Type")}</span>
                  <select
                    className="path-input"
                    value={watchKind}
                    onChange={(e) => setWatchKind(e.target.value as typeof watchKind)}
                  >
                    <option value="folder">{tr("Helyi mappa / meghajtó", "Local Folder / Drive")}</option>
                    <option value="unified_sources">{tr("Összes belső modul (Notes + Talk + Connect + Drive + Cloud)", "All Internal Modules")}</option>
                    <option value="cloud_mount">{tr("CloudPass csatolt tárhelyek", "CloudPass Mounts")}</option>
                  </select>
                </label>
                {watchKind === "folder" && (
                  <label className="modal-field">
                    <span>{tr("Figyelt mappa útvonala", "Watched Folder Path")}</span>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <input
                        className="path-input"
                        style={{ flex: "1 1 180px", minWidth: 0 }}
                        value={watchPath}
                        onChange={(e) => setWatchPath(e.target.value)}
                        placeholder={"/Users/me/Documents/Contracts"}
                      />
                      <button type="button" className="btn-sm" onClick={() => setPickerTarget("watcher")}>
                        <FolderOpen size={13} /> <span>{tr("Tallózás", "Browse")}</span>
                      </button>
                    </div>
                  </label>
                )}
                <label className="modal-field">
                  <span>{tr("Gyakoriság", "Interval")}</span>
                  <select
                    className="path-input"
                    value={watchInterval}
                    onChange={(e) => setWatchInterval(Number(e.target.value))}
                  >
                    <option value={15}>{tr("15 percenként", "Every 15 minutes")}</option>
                    <option value={60}>{tr("Óránként (60 perc)", "Hourly (60 min)")}</option>
                    <option value={360}>{tr("6 óránként", "Every 6 hours")}</option>
                    <option value={1440}>{tr("Naponta (24 óra)", "Daily (24h)")}</option>
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Titkosság", "Sensitivity")}</span>
                  <select
                    className="path-input"
                    value={watchSens}
                    onChange={(e) => setWatchSens(e.target.value as SensitivityLevel)}
                  >
                    <option value="internal">{tr("Belső", "Internal")}</option>
                    <option value="confidential">{tr("Bizalmas", "Confidential")}</option>
                    <option value="restricted">{tr("Korlátozott", "Restricted")}</option>
                  </select>
                </label>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={watchAutoEnrich}
                    onChange={(e) => setWatchAutoEnrich(e.target.checked)}
                  />
                  <span>{tr("Automatikus Zero-Cloud lokális AI összefoglaló futtatás után", "Auto Zero-Cloud local AI summary after crawl")}</span>
                </label>
                <button type="submit" className="btn-sm primary" disabled={savingWatch}>
                  <Plus size={13} />
                  <span>{savingWatch ? tr("Mentés…", "Saving…") : tr("Ütemezés hozzáadása", "Add Schedule")}</span>
                </button>
              </div>
            </form>

            {watchers.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Még nincs ütemezett háttér-crawler szabály.", "No scheduled crawler rules configured yet.")}
              </div>
            ) : (
              watchers.map((w) => (
                <div key={w.id} className="sp-surface-card" style={{ gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <strong>{w.name}</strong>
                      <span className="pill-badge primary">{w.source_kind}</span>
                      <span className="pill-badge muted">{trf("{0} perc", "{0} min", [w.interval_minutes])}</span>
                      <span className={`pill-badge ${w.enabled ? "ok" : "muted"}`}>
                        {w.enabled ? tr("Aktív", "Enabled") : tr("Szünetel", "Paused")}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-xs primary"
                        disabled={runningWatchId === w.id}
                        onClick={async () => {
                          setRunningWatchId(w.id);
                          try {
                            const r = await api.runBrainWatcher(w.id);
                            onShowToast?.(
                              trf("Ütemezett indexelés kész: {0} elem ({1}).", "Crawler finished: {0} ingested ({1}).", [r.ingested, r.status])
                            );
                            await loadData();
                          } catch (err) {
                            onShowToast?.(err instanceof Error ? err.message : String(err));
                          } finally {
                            setRunningWatchId(null);
                          }
                        }}
                      >
                        <Play size={12} /> <span>{tr("Futtatás most", "Run Now")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.updateBrainWatcher(w.id, {
                            name: w.name,
                            source_kind: w.source_kind as "folder" | "unified_sources" | "cloud_mount",
                            target_path: w.target_path,
                            interval_minutes: w.interval_minutes,
                            sensitivity: w.sensitivity,
                            auto_enrich: w.auto_enrich,
                            enabled: !w.enabled,
                          });
                          await loadData();
                        }}
                      >
                        <span>{w.enabled ? tr("Szüneteltetés", "Pause") : tr("Aktiválás", "Enable")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.deleteBrainWatcher(w.id);
                          await loadData();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div className="muted-sm">
                    {w.target_path ? <code>{w.target_path}</code> : tr("Belső / Felhő források", "Internal / Cloud sources")} ·{" "}
                    {w.last_run_ms > 0
                      ? trf("Utolsó futás: {0} ({1} elem)", "Last run: {0} ({1} items)", [
                          new Date(w.last_run_ms).toLocaleString(bcp47),
                          w.last_ingested_count,
                        ])
                      : tr("Még nem futott", "Never run yet")}
                  </div>
                </div>
              ))
            )}

            {/* EU GDPR & 3-2-1 Compliance Report Card */}
            {compliance && (
              <div className="sp-surface-card" style={{ borderLeft: "4px solid #10B981", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <ShieldCheck size={16} color="#10B981" />
                    <strong>{tr("EU GDPR & 3-2-1 Kriptográfiai Audit Riport", "EU GDPR & 3-2-1 Compliance Report")}</strong>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await navigator.clipboard.writeText(compliance.markdown_report);
                        onShowToast?.(tr("Audit riport a vágólapra másolva.", "Compliance report copied to clipboard."));
                      }}
                    >
                      <Copy size={12} /> <span>{tr("Riport másolása", "Copy Report")}</span>
                    </button>
                    <SaveActionButton
                      fileName={`skillpass-gdpr-audit-${new Date(compliance.generated_at_ms).toISOString().slice(0, 10)}.md`}
                      label={tr("Mentés (.md)", "Save (.md)")}
                      size="xs"
                      variant="primary"
                      defaultSubdir="SkillPass-Brain"
                      onSaveToDir={(destDir, chosenName, overwrite) =>
                        saveContentToDisk({
                          destDir,
                          filename: chosenName,
                          contentText: compliance.markdown_report,
                          overwrite,
                          defaultSubdir: "SkillPass-Brain",
                          fallbackBlobMime: "text/markdown;charset=utf-8",
                        })
                      }
                      onShowToast={onShowToast}
                    />
                  </div>
                </div>
                <div className="mp-spec-grid">
                  <div className="mp-spec-tile">
                    <span className="mp-spec-label">{tr("Audit lánc integritás", "Audit Chain Integrity")}</span>
                    <strong className="mp-spec-val">
                      {compliance.audit_chain_valid ? tr("Ép & Hiteles", "Valid") : tr("Hiba!", "Broken")}
                    </strong>
                    <span className="muted-sm">{trf("{0} bejegyzés", "{0} entries", [compliance.audit_total_entries])}</span>
                  </div>
                  <div className="mp-spec-tile">
                    <span className="mp-spec-label">{tr("3-2-1 Vállalati védelem", "3-2-1 Asset Safety")}</span>
                    <strong className="mp-spec-val">{`${compliance.safety_green_files}/${compliance.safety_total_files}`}</strong>
                    <span className="muted-sm">{trf("Red: {0} · Enklávék: {1}", "Red: {0} · Enclaves: {1}", [compliance.safety_red_files, compliance.enclaves_count])}</span>
                  </div>
                  <div className="mp-spec-tile">
                    <span className="mp-spec-label">{tr("Szuverenitási mód", "Sovereignty Mode")}</span>
                    <strong className="mp-spec-val">{compliance.network_mode}</strong>
                    <span className="muted-sm">{compliance.report_blake3.slice(0, 16)}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Document Anonymized / Rehydrated Preview Modal */}
      {selectedDoc && (
        <div className="modal-backdrop" onClick={() => setSelectedDoc(null)}>
          <div className="modal-box" style={{ maxWidth: 680, maxHeight: "90vh", display: "flex", flexDirection: "column" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <Brain size={16} style={{ verticalAlign: "middle" }} /> {selectedDoc.title}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setSelectedDoc(null)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", paddingBottom: 10 }}>
              <span className="pill-badge primary">{selectedDoc.source_kind}</span>
              <span className="pill-badge muted">{selectedDoc.sensitivity}</span>
              <button
                type="button"
                className={`btn-xs ${rehydratedText !== null ? "primary" : ""}`}
                onClick={() => void handleToggleRehydrate()}
                disabled={rehydrating}
              >
                {rehydratedText !== null ? <EyeOff size={12} /> : <KeyRound size={12} />}
                <span>
                  {rehydratedText !== null
                    ? tr("Vissza az anonimizálthoz", "Show Anonymized")
                    : tr("Helyi PII visszafejtés (Vault)", "Rehydrate PII Locally")}
                </span>
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => openAccessModal(selectedDoc)}
              >
                <ShieldCheck size={12} /> <span>{tr("Jogosultság", "Access")}</span>
              </button>
              <button
                type="button"
                className="btn-xs primary"
                disabled={enrichingDoc}
                onClick={() => void handleEnrichSelectedDoc()}
              >
                <Sparkles size={12} />
                <span>
                  {enrichingDoc
                    ? tr("AI elemzés…", "Summarizing…")
                    : tr("Lokális AI Összefoglaló (Zero-Cloud)", "Local AI Summary")}
                </span>
              </button>
            </div>
            <pre
              className="sov-endpoint-rows"
              style={{ flex: 1, overflow: "auto", padding: 12, whiteSpace: "pre-wrap", fontSize: 12.5, maxHeight: 420 }}
            >
              {rehydratedText ?? selectedDoc.markdown_anonymized}
            </pre>
            <div className="wizard-foot" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
              {onCreateProjectTask && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    onCreateProjectTask({
                      title: selectedDoc.title,
                      source_uri: selectedDoc.source_uri,
                      markdown_anonymized: selectedDoc.markdown_anonymized,
                    });
                    setSelectedDoc(null);
                  }}
                >
                  <FolderKanban size={13} />{" "}
                  <span>{tr("Feladat létrehozása (ProjectPass)", "Create Task in ProjectPass")}</span>
                </button>
              )}
              {selectedDoc.source_uri.startsWith("local://") && onOpenSourceUri && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    onOpenSourceUri(selectedDoc.source_uri);
                    setSelectedDoc(null);
                  }}
                >
                  <HardDrive size={13} /> <span>{tr("Eredeti fájl (FilePass)", "Open Original (FilePass)")}</span>
                </button>
              )}
              <button type="button" className="btn-sm primary" onClick={() => setSelectedDoc(null)}>
                {tr("Bezárás", "Close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scoped Access Control Modal */}
      {accessDoc && (
        <div className="modal-backdrop" onClick={() => setAccessDoc(null)}>
          <div className="modal-box" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <ShieldCheck size={16} style={{ verticalAlign: "middle" }} />{" "}
                {tr("Dokumentum Agent & RolePass Hozzáférés", "Document Agent & Role Scope")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setAccessDoc(null)}>
                <X size={16} />
              </button>
            </div>
            <form className="task-modal-form" onSubmit={handleSaveAccess}>
              <label className="modal-field">
                <span>{tr("Titkossági besorolás", "Sensitivity")}</span>
                <select
                  className="path-input"
                  value={accessSens}
                  onChange={(e) => setAccessSens(e.target.value as SensitivityLevel)}
                >
                  <option value="public">{tr("Nyilvános (minden agent láthatja)", "Public")}</option>
                  <option value="internal">{tr("Belső (ha nincs listázva agent, belső használatú)", "Internal")}</option>
                  <option value="confidential">{tr("Bizalmas (csak kijelölt szerepkör / agent)", "Confidential")}</option>
                  <option value="restricted">{tr("Szigorúan korlátozott", "Restricted")}</option>
                </select>
              </label>

              {roles.length > 0 && (
                <div className="modal-field">
                  <span>{tr("Engedélyezett RolePass szerepkörök", "Allowed Roles")}</span>
                  <div className="mp-allowed-users-list">
                    {roles.map((r) => (
                      <label key={r.id} className="mp-check-item">
                        <input
                          type="checkbox"
                          checked={accessRoles.includes(r.id)}
                          onChange={(e) =>
                            setAccessRoles((prev) =>
                              e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id)
                            )
                          }
                        />
                        <span>{r.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {agents.length > 0 && (
                <div className="modal-field">
                  <span>{tr("Engedélyezett AI Agentek", "Allowed AI Agents")}</span>
                  <div className="mp-allowed-users-list">
                    {agents.map((a) => (
                      <label key={a.id} className="mp-check-item">
                        <input
                          type="checkbox"
                          checked={accessAgents.includes(a.id)}
                          onChange={(e) =>
                            setAccessAgents((prev) =>
                              e.target.checked ? [...prev, a.id] : prev.filter((id) => id !== a.id)
                            )
                          }
                        />
                        <span>{a.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="wizard-foot">
                <button type="button" className="btn-sm" onClick={() => setAccessDoc(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-sm primary" disabled={savingAccess}>
                  <Save size={13} /> <span>{savingAccess ? tr("Mentés…", "Saving…") : tr("Mentés", "Save")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {pickerTarget !== null && (
        <FolderPickerModal
          title={
            pickerTarget === "watcher"
              ? tr("Figyelt mappa kiválasztása", "Select Watched Folder")
              : tr("Fájlok és mappák kiválasztása BrainPass-ba", "Select Files & Folders for BrainPass")
          }
          initialUri={pickerTarget === "watcher" ? watchPath || defaultFolderPath : folderPath || defaultFolderPath}
          allowFiles={pickerTarget === "ingest"}
          multiple={pickerTarget === "ingest"}
          onSelect={(uri) => {
            if (pickerTarget === "watcher") {
              setWatchPath(uri);
            } else {
              setFolderPath(uri);
              setSelectedPaths([]);
            }
          }}
          onSelectMultiple={(uris) => {
            if (uris.length > 0) {
              setSelectedPaths(uris);
              setFolderPath(uris[0]);
            }
          }}
          onClose={() => setPickerTarget(null)}
        />
      )}
    </div>
  );
};
