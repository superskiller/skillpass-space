import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plug as SuitePlugIcon,
  Layers as SuiteLayersIcon,
  Users as SuiteUsersIcon,
  Workflow as SuiteWorkflowIcon,
} from "lucide-react";
import {
  AgentProvidersPanel,
  AgentStudioPanel,
  AgentSquadsPanel,
  AgentWorkflowsProtocolsPanel,
} from "./AgentPassProTabs";
import { AgentShieldPanel } from "./AgentShieldPanel";
import {
  AiActAnnexIiiHitlBar,
  AiActArt50Badge,
  AiActArt50Banner,
} from "./AiActComplianceKit";
import {
  AppWindow,
  Bot,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  HardDrive,
  KeyRound,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import { getActiveUiLang, translatePair, useI18n } from "../i18n/I18nContext";
import type {
  AgentDto,
  AgentGovernanceResponseDto,
  AgentSessionDto,
  MachineAgentScanDto,
  McpConfigSnippetsDto,
  ProjectDto,
  ScannedLocalModelDto,
} from "../types/api";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal, normalizeToLocalUri } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface AgentPassViewProps {
  onOpenProjectPass?: (projectId?: string) => void;
  onOpenTalkPass?: () => void;
  onOpenUriInFilePass?: (uri: string) => void;
  onOpenUriInEditPass?: (uri: string, name?: string) => void;
  onShowToast: (msg: string) => void;
}

type AgentPassTab =
  | "overview"
  | "providers"
  | "studio"
  | "squads"
  | "workflows"
  | "models"
  | "files"
  | "sessions"
  | "governance"
  | "mcp";

const CUSTOM_ROOTS_STORAGE_KEY = "skillpass.agentpass.scanRoots";

const PROVIDER_META: Record<
  string,
  { label: string; labelHu: string; labelEn: string; color: string; short: string }
> = {
  codex: { label: "OpenAI Codex", labelHu: "CLI & Desktop", labelEn: "CLI & Desktop", color: "#10a37f", short: "CX" },
  claude: { label: "Anthropic Claude", labelHu: "CLI & Desktop", labelEn: "CLI & Desktop", color: "#d97706", short: "CL" },
  antigravity: { label: "Antigravity IDE", labelHu: "AI IDE Agent", labelEn: "AI IDE Agent", color: "#2563eb", short: "AG" },
  gemini: { label: "Google Gemini", labelHu: "App / CLI", labelEn: "App / CLI", color: "#4285f4", short: "GM" },
  ollama: { label: "Ollama", labelHu: "Helyi LLM", labelEn: "Local LLM", color: "#0f766e", short: "OL" },
  mlx: { label: "Apple MLX", labelHu: "Apple Silicon", labelEn: "Apple Silicon", color: "#7c3aed", short: "MX" },
  lmstudio: { label: "LM Studio", labelHu: "Helyi GGUF", labelEn: "Local GGUF", color: "#4f46e5", short: "LM" },
  huggingface: { label: "HuggingFace Cache", labelHu: "Modell cache", labelEn: "Model Cache", color: "#ca8a04", short: "HF" },
  perplexity: { label: "Perplexity", labelHu: "AI Kereső / MCP", labelEn: "AI Search / MCP", color: "#0891b2", short: "PX" },
  grok: { label: "xAI Grok", labelHu: "LLM / MCP", labelEn: "LLM / MCP", color: "#64748b", short: "GK" },
  pinokio: { label: "Pinokio AI", labelHu: "Helyi indító", labelEn: "Local Launcher", color: "#ec4899", short: "PK" },
  agents: { label: "Global Skills", labelHu: ".agents", labelEn: ".agents", color: "#0ea5e9", short: "SK" },
  cursor: { label: "Cursor", labelHu: "AI IDE", labelEn: "AI IDE", color: "#334155", short: "CU" },
  windsurf: { label: "Windsurf", labelHu: "AI IDE", labelEn: "AI IDE", color: "#06b6d4", short: "WS" },
};

function statusStyle(status: string): { label: string; dot: string; bg: string; fg: string } {
  const l = getActiveUiLang();
  switch (status) {
    case "online":
    case "available":
      return {
        label: translatePair(l, "Aktív (Live)", "Active (Live)"),
        dot: "online",
        bg: "rgba(16,185,129,0.14)",
        fg: "#10b981",
      };
    case "detected":
    case "installed":
      return {
        label: translatePair(l, "Telepítve a gépen", "Installed on Machine"),
        dot: "detected",
        bg: "rgba(59,130,246,0.14)",
        fg: "#3b82f6",
      };
    case "cached":
      return {
        label: translatePair(l, "Lemezre töltve", "Cached on Disk"),
        dot: "cached",
        bg: "rgba(139,92,246,0.14)",
        fg: "#8b5cf6",
      };
    case "mcp_ready":
      return {
        label: translatePair(l, "MCP Kész", "MCP Ready"),
        dot: "muted",
        bg: "rgba(14,165,233,0.12)",
        fg: "#0ea5e9",
      };
    default:
      return {
        label: status || "Offline",
        dot: "muted",
        bg: "rgba(100,116,139,0.14)",
        fg: "var(--text-muted)",
      };
  }
}

function parentDirPath(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  if (idx <= 0) return "/";
  return norm.slice(0, idx);
}

function fileNameFromPath(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/");
  return norm.split("/").pop() || norm;
}

export const AgentPassView: React.FC<AgentPassViewProps> = ({
  onOpenProjectPass,
  onOpenTalkPass,
  onOpenUriInFilePass,
  onOpenUriInEditPass,
  onShowToast,
}) => {
  const { tr, t, bcp47, trf } = useI18n();

  const initialCache = useMemo(
    () =>
      readViewCache<{
        agents: AgentDto[];
        sessions: AgentSessionDto[];
        projects: ProjectDto[];
        mcpConfig: McpConfigSnippetsDto | null;
        machineScan: MachineAgentScanDto | null;
        governance: AgentGovernanceResponseDto | null;
      }>("agentpass_v1"),
    []
  );
  const [tab, setTab] = useState<AgentPassTab>("overview");
  const [agents, setAgents] = useState<AgentDto[]>(() => initialCache?.agents ?? []);
  const [sessions, setSessions] = useState<AgentSessionDto[]>(() => initialCache?.sessions ?? []);
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [mcpConfig, setMcpConfig] = useState<McpConfigSnippetsDto | null>(
    () => initialCache?.mcpConfig ?? null
  );
  const [machineScan, setMachineScan] = useState<MachineAgentScanDto | null>(
    () => initialCache?.machineScan ?? null
  );

  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [scanning, setScanning] = useState(false);

  const [ollamaUrl, setOllamaUrl] = useState("http://127.0.0.1:11434");
  const [mlxUrl, setMlxUrl] = useState("http://127.0.0.1:8080");
  const [lmstudioUrl, setLmstudioUrl] = useState("http://127.0.0.1:1234");

  const [customScanRoots, setCustomScanRoots] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_ROOTS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [folderPickerTarget, setFolderPickerTarget] = useState<"scan" | "policy">("scan");

  // Vault Brain Governance state
  const [governance, setGovernance] = useState<AgentGovernanceResponseDto | null>(
    () => initialCache?.governance ?? null
  );
  const [polAgentId, setPolAgentId] = useState("");
  const [polAgentName, setPolAgentName] = useState("");
  const [polRootsDraft, setPolRootsDraft] = useState("");
  const [polAllowWrite, setPolAllowWrite] = useState(false);
  const [polRequireApproval, setPolRequireApproval] = useState(true);
  const [polPiiEnforced, setPolPiiEnforced] = useState(true);
  const [govBusy, setGovBusy] = useState(false);

  // Overview filters
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<
    "all" | "ready" | "cli" | "local_llm" | "mcp_client"
  >("all");
  const [providerFilter, setProviderFilter] = useState("all");

  // Models filters
  const [modelSearch, setModelSearch] = useState("");
  const [modelCatFilter, setModelCatFilter] = useState<
    "all" | "llm" | "vision" | "audio" | "image_video"
  >("all");
  const [modelRuntimeFilter, setModelRuntimeFilter] = useState("all");
  const [onlyRecommendedModels, setOnlyRecommendedModels] = useState(false);
  const [hostRamGb, setHostRamGb] = useState<number>(32);

  // Files filters
  const [fileSearch, setFileSearch] = useState("");
  const [fileKindFilter, setFileKindFilter] = useState<
    "all" | "instructions" | "skill" | "mcp_config" | "agent_dir"
  >("all");

  // Add custom agent drawer
  const [showAddAgent, setShowAddAgent] = useState(false);
  const [newName, setNewName] = useState("");
  const [newProvider, setNewProvider] = useState("ollama");
  const [newKind, setNewKind] = useState("local_llm");
  const [newModelName, setNewModelName] = useState("");
  const [newEndpoint, setNewEndpoint] = useState("http://127.0.0.1:11434");
  const [newBinaryPath, setNewBinaryPath] = useState("");
  const [newNotes, setNewNotes] = useState("");

  // Dispatch form
  const [dispatchAgentId, setDispatchAgentId] = useState("");
  const [dispatchProjectId, setDispatchProjectId] = useState("");
  const [dispatchTitle, setDispatchTitle] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatchLive, setDispatchLive] = useState(true);
  const [dispatching, setDispatching] = useState(false);
  const [ingestTexts, setIngestTexts] = useState<Record<string, string>>({});

  // MCP
  const [selectedClientId, setSelectedClientId] = useState("antigravity");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);

  const persistCustomRoots = useCallback((next: string[]) => {
    setCustomScanRoots(next);
    try {
      localStorage.setItem(CUSTOM_ROOTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const runMachineScan = useCallback(
    async (rootsOverride?: string[], silent = false) => {
      setScanning(true);
      try {
        const res = await api.scanMachineAgents({
          ollama_url: ollamaUrl.trim() || undefined,
          mlx_url: mlxUrl.trim() || undefined,
          lmstudio_url: lmstudioUrl.trim() || undefined,
          scan_roots: rootsOverride ?? customScanRoots,
        });
        setMachineScan(res);
        setAgents(res.agents);
        setDispatchAgentId((cur) => {
          if (cur && res.agents.some((a) => a.id === cur)) return cur;
          const preferred =
            res.agents.find((a) => a.status === "online" || a.status === "detected") ||
            res.agents[0];
          return preferred?.id || "";
        });
        if (!silent) {
          onShowToast(
            trf("Gép szkennelve: {0} agent, {1} helyi modell, {2} agent fájl.", "Scan complete: {0} agents, {1} local models, {2} workspace files.", [res.agents.length, res.local_models.length, res.workspace_files.length])
          );
        }
      } catch (err) {
        if (!silent) onShowToast(String(err));
      } finally {
        setScanning(false);
      }
    },
    [customScanRoots, lmstudioUrl, mlxUrl, ollamaUrl, onShowToast, tr]
  );

  const loadInitial = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [scanRes, sess, prjs, mcp, gov, hw] = await Promise.all([
        api
          .scanMachineAgents({
            ollama_url: ollamaUrl.trim() || undefined,
            mlx_url: mlxUrl.trim() || undefined,
            lmstudio_url: lmstudioUrl.trim() || undefined,
            scan_roots: customScanRoots,
          })
          .catch(() => null),
        api.listAgentSessions().catch(() => [] as AgentSessionDto[]),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.mcpConfig().catch(() => null),
        api.getAgentGovernance().catch(() => null),
        api.getModelHardware().catch(() => null),
      ]);
      if (hw && typeof hw.total_ram_gb === "number" && hw.total_ram_gb > 0) {
        setHostRamGb(hw.total_ram_gb);
      }
      let nextAgents: AgentDto[] = [];
      if (gov && Array.isArray(gov.approvals)) setGovernance(gov);
      if (scanRes && Array.isArray(scanRes.agents)) {
        nextAgents = scanRes.agents;
        setMachineScan(scanRes);
        setAgents(scanRes.agents);
        if (scanRes.agents.length > 0) {
          const preferred =
            scanRes.agents.find((a) => a.status === "online" || a.status === "detected") ||
            scanRes.agents[0];
          setDispatchAgentId((cur) => cur || preferred.id);
        }
      } else {
        const ags = await api.listAgents().catch(() => [] as AgentDto[]);
        const safeAgs = Array.isArray(ags) ? ags : [];
        nextAgents = safeAgs;
        setAgents(safeAgs);
        if (safeAgs.length > 0) setDispatchAgentId((cur) => cur || safeAgs[0].id);
      }
      const safeSess = Array.isArray(sess) ? sess : [];
      const safePrjs = Array.isArray(prjs) ? prjs : [];
      setSessions(safeSess);
      setProjects(safePrjs);
      if (safePrjs.length > 0) {
        setDispatchProjectId((cur) => cur || safePrjs[0].id);
      }
      if (mcp && Array.isArray(mcp.clients)) {
        setMcpConfig(mcp);
        if (mcp.clients.length > 0 && !mcp.clients.some((c) => c.id === selectedClientId)) {
          setSelectedClientId(mcp.clients[0].id);
        }
      }
      hasCacheRef.current = true;
      writeViewCache("agentpass_v1", {
        agents: nextAgents,
        sessions: sess,
        projects: prjs,
        mcpConfig: mcp,
        machineScan: scanRes,
        governance: gov,
      });
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const handleAddAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const saved = await api.upsertAgent({
        name: newName.trim(),
        provider: newProvider,
        kind: newKind,
        model_name: newModelName.trim(),
        endpoint_url: newEndpoint.trim(),
        binary_path: newBinaryPath.trim(),
        status: "available",
        notes: newNotes.trim(),
      });
      setAgents((prev) => [saved, ...prev.filter((a) => a.id !== saved.id)]);
      setShowAddAgent(false);
      setNewName("");
      setNewModelName("");
      setNewBinaryPath("");
      setNewNotes("");
      onShowToast(trf("Agent mentve: {0}", "Saved agent: {0}", [saved.name]));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDeleteAgent = async (a: AgentDto) => {
    if (!window.confirm(trf("Törlöd a(z) \"{0}\" agentet?", "Delete agent \"{0}\"?", [a.name]))) {
      return;
    }
    try {
      await api.deleteAgent(a.id);
      setAgents((prev) => prev.filter((x) => x.id !== a.id));
      onShowToast(tr("Agent eltávolítva.", "Agent deleted."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchAgentId || !dispatchPrompt.trim()) return;
    setDispatching(true);
    try {
      const res = await api.dispatchAgentSession({
        agent_id: dispatchAgentId,
        project_id: dispatchProjectId || undefined,
        title: dispatchTitle.trim() || undefined,
        prompt: dispatchPrompt.trim(),
        execute_live: dispatchLive,
      });
      setSessions((prev) => [res.session, ...prev]);
      setDispatchTitle("");
      setDispatchPrompt("");
      setTab("sessions");
      onShowToast(
        trf("Session rögzítve ({0}) és naplózva a TalkPass-ban!", "Session dispatched ({0}) and logged in TalkPass!", [res.session.status])
      );
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setDispatching(false);
    }
  };

  const handleIngestTasks = async (sess: AgentSessionDto) => {
    const raw = (ingestTexts[sess.id] ?? sess.response_text) || "";
    if (!raw.trim()) {
      onShowToast(tr("Adj meg legalább egy feladat-sort a bevételhez.", "Enter at least one line."));
      return;
    }
    try {
      const res = await api.ingestAgentTasks(sess.id, { raw_text: raw });
      setSessions((prev) => prev.map((s) => (s.id === sess.id ? res.session : s)));
      onShowToast(
        trf("{0} feladat bevéve a ProjectPass-ba és rögzítve a TalkPass-ban!", "{0} tasks ingested into ProjectPass and logged in TalkPass!", [res.created_tasks.length])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const dispatchWithLocalModel = async (m: ScannedLocalModelDto) => {
    const existing = agents.find(
      (a) =>
        a.model_name === m.name ||
        (m.runtime === "mlx" && a.provider === "mlx" && a.name.includes(m.name))
    );
    if (existing) {
      setDispatchAgentId(existing.id);
      setTab("sessions");
      return;
    }
    try {
      const created = await api.upsertAgent({
        id: `agent_${m.runtime}_${m.name.replace(/[^a-zA-Z0-9]/g, "_")}`,
        name: `${m.runtime.toUpperCase()} · ${fileNameFromPath(m.name)}`,
        provider: m.runtime === "huggingface" ? "mlx" : m.runtime,
        kind: "local_llm",
        model_name: m.name,
        endpoint_url: m.endpoint_url || (m.runtime === "ollama" ? ollamaUrl : mlxUrl),
        status: m.is_running ? "online" : "cached",
        notes: trf("Lokális {0} modell ({1})", "Local {0} model ({1})", [m.runtime, m.category]),
      });
      setAgents((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
      setDispatchAgentId(created.id);
      setTab("sessions");
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const copyText = async (id: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      onShowToast(tr("Vágólapra másolva.", "Copied to clipboard."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openFolderInFilePass = (path: string) => {
    if (!onOpenUriInFilePass || !path) return;
    onOpenUriInFilePass(normalizeToLocalUri(path));
  };

  const openFileInEditPass = (path: string) => {
    if (!onOpenUriInEditPass || !path) return;
    onOpenUriInEditPass(normalizeToLocalUri(path), fileNameFromPath(path));
  };

  const filteredAgents = useMemo(() => {
    return agents
      .filter((a) => {
        if (providerFilter !== "all" && a.provider !== providerFilter) return false;
        if (categoryFilter === "ready") {
          if (!["online", "detected", "installed", "cached", "available"].includes(a.status)) {
            return false;
          }
        } else if (categoryFilter !== "all" && a.kind !== categoryFilter) {
          return false;
        }
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          a.name.toLowerCase().includes(q) ||
          a.provider.toLowerCase().includes(q) ||
          (a.model_name || "").toLowerCase().includes(q) ||
          (a.binary_path || "").toLowerCase().includes(q) ||
          a.endpoint_url.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const rank = (s: string) =>
          s === "online" ? 0 : s === "detected" || s === "installed" ? 1 : s === "cached" ? 2 : 3;
        return rank(a.status) - rank(b.status) || a.name.localeCompare(b.name, bcp47);
      });
  }, [agents, bcp47, categoryFilter, providerFilter, search]);

  const modelFitVerdict = useCallback(
    (m: ScannedLocalModelDto): "optimal" | "tight" | "incompatible" => {
      const sizeGb = (m.size_bytes || 0) / (1024 * 1024 * 1024);
      const estRamGb = Math.max(0.5, sizeGb * 1.25);
      if (estRamGb <= hostRamGb * 0.6) return "optimal";
      if (estRamGb <= hostRamGb * 0.92) return "tight";
      return "incompatible";
    },
    [hostRamGb]
  );

  const filteredModels = useMemo(() => {
    const list = machineScan?.local_models || [];
    return list.filter((m) => {
      if (modelCatFilter !== "all" && m.category !== modelCatFilter) return false;
      if (modelRuntimeFilter !== "all" && m.runtime !== modelRuntimeFilter) return false;
      if (onlyRecommendedModels && modelFitVerdict(m) === "incompatible") return false;
      if (!modelSearch.trim()) return true;
      const q = modelSearch.toLowerCase();
      return m.name.toLowerCase().includes(q) || m.path.toLowerCase().includes(q);
    });
  }, [machineScan, modelCatFilter, modelRuntimeFilter, modelSearch, onlyRecommendedModels, modelFitVerdict]);

  const filteredFiles = useMemo(() => {
    const list = machineScan?.workspace_files || [];
    return list.filter((f) => {
      if (fileKindFilter !== "all" && f.kind !== fileKindFilter) return false;
      if (!fileSearch.trim()) return true;
      const q = fileSearch.toLowerCase();
      return (
        f.name.toLowerCase().includes(q) ||
        f.path.toLowerCase().includes(q) ||
        f.parent_project.toLowerCase().includes(q)
      );
    });
  }, [fileKindFilter, fileSearch, machineScan]);

  const readyAgentsCount = useMemo(
    () =>
      agents.filter((a) =>
        ["online", "detected", "installed", "cached", "available"].includes(a.status)
      ).length,
    [agents]
  );

  const totalModelBytes = useMemo(
    () => (machineScan?.local_models || []).reduce((acc, m) => acc + (m.size_bytes || 0), 0),
    [machineScan]
  );

  const activeClient =
    mcpConfig?.clients?.find((c) => c.id === selectedClientId) || mcpConfig?.clients?.[0];

  const projectNameById = (pid: string) =>
    projects.find((p) => p.id === pid)?.name || (pid ? pid : tr("Általános", "General"));

  return (
    <div className="superapp-view" style={{ flexDirection: "column" }}>
      {/* Header */}
      <div
        className="superapp-header"
        style={{
          padding: "12px 20px",
          borderBottom: "1px solid var(--border)",
          marginBottom: 0,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Bot size={22} />
            <h2 style={{ margin: 0 }}>{t("agentpass.title")}</h2>
            <span className="pill-badge ok">
              {readyAgentsCount} {tr("elérhető", "available")}
            </span>
            {machineScan && (
              <>
                <span className="pill-badge">
                  {machineScan.local_models.length} {tr("helyi modell", "local models")}
                </span>
                <span className="pill-badge">
                  {machineScan.workspace_files.length} {tr("fájl", "files")}
                </span>
              </>
            )}
            {mcpConfig && <span className="pill-badge">{trf("{0} MCP eszköz", "{0} MCP tool", [mcpConfig.tool_count])}</span>}
          </div>
          <p className="muted-sm" style={{ margin: "4px 0 0" }}>
            {machineScan
              ? trf("Lokális rendszer-leltár ({0} · {1}) — CLI agentek, asztali AI appok, MLX/Ollama modellek, mappák és MCP", "Local system inventory ({0} · {1}) — CLI agents, desktop AI apps, MLX/Ollama models, folders & MCP", [machineScan.host_os.toUpperCase(), machineScan.home_dir])
              : t("agentpass.subtitle")}
          </p>
          <p className="muted-sm" style={{ margin: "4px 0 0", color: "#b45309" }}>
            {tr(
              "Nyilvántartási / audit mód (OBSERVE_ONLY) — még nem blokkol futásidőben minden agent-indítást.",
              "Registry / audit mode (OBSERVE_ONLY) — does not yet enforce runtime blocking on all agent launches."
            )}
          </p>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg-group">
            <button
              type="button"
              className={`seg-btn ${tab === "overview" ? "active" : ""}`}
              onClick={() => setTab("overview")}
            >
              <Sparkles size={14} /> {tr("Gépen elérhető", "On Machine")}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "models" ? "active" : ""}`}
              onClick={() => setTab("models")}
            >
              <Cpu size={14} /> {tr("Helyi Modellek", "Local Models")} ({machineScan?.local_models.length ?? 0})
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "files" ? "active" : ""}`}
              onClick={() => setTab("files")}
            >
              <FolderOpen size={14} /> {tr("Mappák & Fájlok", "Folders & Files")} ({machineScan?.workspace_files.length ?? 0})
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "sessions" ? "active" : ""}`}
              onClick={() => setTab("sessions")}
            >
              <MessageSquare size={14} /> {t("agentpass.tab_sessions")} ({sessions.length})
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "governance" ? "active" : ""}`}
              onClick={() => setTab("governance")}
            >
              <ShieldCheck size={14} />{" "}
              {tr("Jogosultság & Jóváhagyás", "Governance & Approvals")}
              {((governance?.approvals ?? []).filter((a) => a.status === "pending").length) > 0
                ? ` (${(governance?.approvals ?? []).filter((a) => a.status === "pending").length})`
                : ""}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "mcp" ? "active" : ""}`}
              onClick={() => setTab("mcp")}
            >
              <Server size={14} /> {t("agentpass.tab_mcp")}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "providers" ? "active" : ""}`}
              onClick={() => setTab("providers")}
            >
              <SuitePlugIcon size={14} /> {tr("Free & API", "Free & API")}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "studio" ? "active" : ""}`}
              onClick={() => setTab("studio")}
            >
              <SuiteLayersIcon size={14} /> {tr("Studio & Piactér", "Studio & Marketplace")}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "squads" ? "active" : ""}`}
              onClick={() => setTab("squads")}
            >
              <SuiteUsersIcon size={14} /> {tr("Csapatok", "Squads")}
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "workflows" ? "active" : ""}`}
              onClick={() => setTab("workflows")}
            >
              <SuiteWorkflowIcon size={14} /> {tr("Workflow & Protokoll", "Workflows & Protocols")}
            </button>
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void runMachineScan()}
            disabled={scanning || loading}
          >
            <RefreshCw size={14} className={scanning ? "spin" : ""} />
            <span>{scanning ? tr("Szkennelés…", "Scanning…") : tr("Teljes gép szkennelése", "Scan Full Machine")}</span>
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="agp-scroll">
        {loading && !machineScan && (
          <ModuleSkeleton variant="cards" />
        )}

        {/* ===== TAB 1: OVERVIEW (ON THIS MACHINE) ===== */}
        {tab === "overview" && (
          <>
            {/* Visual 4-Step AgentPass Architecture Flow */}
            <div className="agent-flow-diagram">
              <button
                type="button"
                className="agent-flow-step active"
                onClick={() => void runMachineScan()}
              >
                <span className="agent-flow-num">1</span>
                <div>
                  <strong>{tr("Felfedezés a gépen", "Machine Discovery")}</strong>
                  <span className="muted-sm">
                    {agents.length} {tr("agent", "agents")} · {machineScan?.local_models.length ?? 0} {tr("modell", "models")}
                  </span>
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className="agent-flow-step"
                onClick={() => setTab("providers")}
              >
                <span className="agent-flow-num">2</span>
                <div>
                  <strong>{tr("Free & API Modellek", "Free & API Models")}</strong>
                  <span className="muted-sm">OpenRouter :free, Fal.ai, Gemini</span>
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className="agent-flow-step"
                onClick={() => setTab("studio")}
              >
                <span className="agent-flow-num">3</span>
                <div>
                  <strong>{tr("12 Pillér Studio", "12-Pillar Studio")}</strong>
                  <span className="muted-sm">
                    {tr("Memória, Gráf, MCP, Skillek, Guardrails", "Memory, Graph, MCP, Skills, Guardrails")}
                  </span>
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className="agent-flow-step"
                onClick={() => setTab("squads")}
              >
                <span className="agent-flow-num">4</span>
                <div>
                  <strong>{tr("Csapatok & Workflow", "Squads & Workflows")}</strong>
                  <span className="muted-sm">
                    {tr("Squadok, Folyamatok, Protokollok", "Squads, Workflows, Protocols")}
                  </span>
                </div>
              </button>
            </div>

            {/* KPI Summary Row */}
            <div className="agp-kpi-grid">
              <button
                type="button"
                className="agp-kpi-card"
                onClick={() => setCategoryFilter("ready")}
              >
                <div
                  className="agp-kpi-icon"
                  style={{ background: "rgba(16,185,129,0.14)", color: "#10b981" }}
                >
                  <Bot size={19} />
                </div>
                <div>
                  <div className="agp-kpi-val">{readyAgentsCount} / {agents.length}</div>
                  <div className="agp-kpi-label">{tr("Elérhető Agent & Runtime", "Available Agents & Runtimes")}</div>
                  <div className="agp-kpi-sub">Codex, Claude, Antigravity, MLX, Ollama</div>
                </div>
              </button>

              <button
                type="button"
                className="agp-kpi-card"
                onClick={() => setTab("models")}
              >
                <div
                  className="agp-kpi-icon"
                  style={{ background: "rgba(124,58,237,0.14)", color: "#7c3aed" }}
                >
                  <HardDrive size={19} />
                </div>
                <div>
                  <div className="agp-kpi-val">{machineScan?.local_models.length ?? 0}</div>
                  <div className="agp-kpi-label">{tr("Helyi Modellek a lemezen", "Local Models on Disk")}</div>
                  <div className="agp-kpi-sub">
                    {totalModelBytes > 0
                      ? `${fmtBytes(totalModelBytes)} ${tr("gyorsítótárazva", "cached")}`
                      : "MLX / Ollama / GGUF"}
                  </div>
                </div>
              </button>

              <button
                type="button"
                className="agp-kpi-card"
                onClick={() => setTab("files")}
              >
                <div
                  className="agp-kpi-icon"
                  style={{ background: "rgba(37,99,235,0.14)", color: "#2563eb" }}
                >
                  <AppWindow size={19} />
                </div>
                <div>
                  <div className="agp-kpi-val">
                    {trf("{0} app · {1} mappa", "{0} App · {1} Home", [machineScan?.installed_apps.length ?? 0, machineScan?.agent_homes.length ?? 0])}
                  </div>
                  <div className="agp-kpi-label">{tr("Asztali Appok & Mappák", "Desktop Apps & Folders")}</div>
                  <div className="agp-kpi-sub">
                    {tr("Telepített IDE-k, .claude, .codex, .gemini", "Installed IDEs, .claude, .codex, .gemini")}
                  </div>
                </div>
              </button>

              <button
                type="button"
                className="agp-kpi-card"
                onClick={() => setTab("files")}
              >
                <div
                  className="agp-kpi-icon"
                  style={{ background: "rgba(217,119,6,0.14)", color: "#d97706" }}
                >
                  <FileCode2 size={19} />
                </div>
                <div>
                  <div className="agp-kpi-val">{machineScan?.workspace_files.length ?? 0}</div>
                  <div className="agp-kpi-label">{tr("Projekt & Skill Fájlok", "Project & Skill Files")}</div>
                  <div className="agp-kpi-sub">AGENTS.md, CLAUDE.md, GEMINI.md, SKILL.md</div>
                </div>
              </button>
            </div>

            {/* Live Servers Strip */}
            {machineScan && (
              <div className="agp-srv-strip">
                {machineScan.live_servers.map((srv) => (
                  <div key={srv.id} className="agp-srv-pill">
                    <span className={`agp-dot ${srv.online ? "online" : "muted"}`} />
                    <strong>{srv.name}</strong>
                    <span className="muted-sm" style={{ fontFamily: "monospace" }}>
                      {srv.url}
                    </span>
                    <span className={`pill-badge ${srv.online ? "ok" : ""}`}>
                      {srv.online
                        ? trf("Fut · {0} modell", "Running · {0} models", [srv.model_count])
                        : trf("Áll · {0} lemezen", "Stopped · {0} on disk", [srv.model_count])}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Filter & Quick Search Toolbar */}
            <div className="agp-toolbar">
              <div className="agp-chips">
                {(
                  [
                    ["all", `${tr("Összes", "All")} (${agents.length})`],
                    ["ready", `${tr("Gépen elérhető", "Ready on Machine")} (${readyAgentsCount})`],
                    ["cli", "CLI & IDE"],
                    ["local_llm", tr("Helyi MLX / Ollama", "Local MLX / Ollama")],
                    ["mcp_client", tr("MCP Kliensek", "MCP Clients")],
                  ] as const
                ).map(([key, lbl]) => (
                  <button
                    key={key}
                    type="button"
                    className={`agp-chip ${categoryFilter === key ? "active" : ""}`}
                    onClick={() => setCategoryFilter(key)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap", alignItems: "center" }}>
                <div className="superapp-search agp-search-field">
                  <Search size={14} />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={tr("Keresés (codex, claude, qwen...)", "Search (codex, claude, qwen...)")}
                  />
                </div>
                <select
                  className="lang-select"
                  value={providerFilter}
                  onChange={(e) => setProviderFilter(e.target.value)}
                >
                  <option value="all">{tr("Minden provider", "All Providers")}</option>
                  {Object.entries(PROVIDER_META).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setShowAddAgent((v) => !v)}
                >
                  <Plus size={14} />
                  <span>{t("agentpass.add_agent")}</span>
                </button>
              </div>
            </div>

            {showAddAgent && (
              <form className="prj-overview-card" onSubmit={handleAddAgent}>
                <strong style={{ display: "block", marginBottom: 10 }}>
                  {tr("Új egyéni agent vagy lokális modell felvétele", "Add Custom Agent or Local Model")}
                </strong>
                <div className="prj-datasheet-grid">
                  <div className="task-modal-field">
                    <label>{tr("Név *", "Name *")}</label>
                    <input
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder={tr("pl. Ollama Qwen3 Coder", "e.g. Ollama Qwen3 Coder")}
                      required
                    />
                  </div>
                  <div className="task-modal-field">
                    <label>{tr("Szolgáltató", "Provider")}</label>
                    <select value={newProvider} onChange={(e) => setNewProvider(e.target.value)}>
                      {Object.entries(PROVIDER_META).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="task-modal-field">
                    <label>{tr("Kategória", "Category")}</label>
                    <select value={newKind} onChange={(e) => setNewKind(e.target.value)}>
                      <option value="local_llm">{tr("Helyi LLM (Ollama / MLX)", "Local LLM (Ollama / MLX)")}</option>
                      <option value="cli">{tr("CLI / Desktop Agent", "CLI / Desktop Agent")}</option>
                      <option value="mcp_client">{tr("MCP Kliens", "MCP Client")}</option>
                    </select>
                  </div>
                  <div className="task-modal-field">
                    <label>{tr("Modell azonosító", "Model Identifier")}</label>
                    <input
                      value={newModelName}
                      onChange={(e) => setNewModelName(e.target.value)}
                      placeholder={tr("pl. mlx-community/Qwen3-14B-4bit", "e.g. mlx-community/Qwen3-14B-4bit")}
                    />
                  </div>
                  <div className="task-modal-field">
                    <label>{tr("Végpont URL", "Endpoint URL")}</label>
                    <input
                      value={newEndpoint}
                      onChange={(e) => setNewEndpoint(e.target.value)}
                      placeholder="http://127.0.0.1:11434"
                    />
                  </div>
                  <div className="task-modal-field">
                    <label>{tr("Bináris / App útvonal (opcionális)", "Binary / App Path (optional)")}</label>
                    <input
                      value={newBinaryPath}
                      onChange={(e) => setNewBinaryPath(e.target.value)}
                      placeholder="/Users/.../.local/bin/codex"
                    />
                  </div>
                  <div className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
                    <label>{tr("Megjegyzés", "Notes")}</label>
                    <input
                      value={newNotes}
                      onChange={(e) => setNewNotes(e.target.value)}
                      placeholder={tr("Szerepkör, context ablak...", "Role, context window...")}
                    />
                  </div>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                  <button type="button" className="btn-sm" onClick={() => setShowAddAgent(false)}>
                    {tr("Mégse", "Cancel")}
                  </button>
                  <button type="submit" className="btn-primary">
                    {tr("Mentés", "Save")}
                  </button>
                </div>
              </form>
            )}

            {/* Agent Cards */}
            <div className="agp-grid">
              {filteredAgents.map((agent) => {
                const meta = PROVIDER_META[agent.provider] || {
                  label: agent.provider,
                  labelHu: agent.kind,
                  labelEn: agent.kind,
                  color: "#475569",
                  short: agent.provider.slice(0, 2).toUpperCase(),
                };
                const st = statusStyle(agent.status);
                const modelVal = agent.model_name || agent.model || "";
                const binVal = agent.binary_path || agent.command || "";
                return (
                  <div
                    key={agent.id}
                    className="agp-card"
                    style={{ "--sp-card-stripe": meta.color } as React.CSSProperties}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                        <div
                          style={{
                            width: 34,
                            height: 34,
                            borderRadius: 9,
                            background: `${meta.color}20`,
                            color: meta.color,
                            fontWeight: 700,
                            fontSize: 12,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {meta.short}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {agent.name}
                          </div>
                          <div className="muted-sm" style={{ display: "flex", gap: 5, marginTop: 2, flexWrap: "wrap" }}>
                            <span>{meta.label}</span>
                            <span>·</span>
                            <span>{tr(meta.labelHu, meta.labelEn)}</span>
                          </div>
                        </div>
                      </div>
                      <span
                        className="pill-badge"
                        style={{ background: st.bg, color: st.fg, display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0 }}
                      >
                        <span className={`agp-dot ${st.dot}`} />
                        {st.label}
                      </span>
                    </div>

                    {modelVal && (
                      <div className="agp-path-chip" title={modelVal}>
                        <Cpu size={12} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{modelVal}</span>
                      </div>
                    )}

                    {(binVal || agent.endpoint_url) && (
                      <div className="agp-path-chip" title={binVal || agent.endpoint_url}>
                        <Terminal size={12} style={{ flexShrink: 0 }} />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                          {binVal || agent.endpoint_url}
                        </span>
                      </div>
                    )}

                    {agent.capabilities.length > 0 && (
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {agent.capabilities.map((cap) => (
                          <span key={cap} className="pill-badge" style={{ fontSize: 10.5 }}>
                            {cap}
                          </span>
                        ))}
                      </div>
                    )}

                    {agent.notes && <div className="muted-sm">{agent.notes}</div>}

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "auto", paddingTop: 4 }}>
                      <button
                        type="button"
                        className="btn-sm primary"
                        onClick={() => {
                          setDispatchAgentId(agent.id);
                          setTab("sessions");
                        }}
                      >
                        <Play size={12} /> {t("agentpass.dispatch")}
                      </button>
                      {binVal && binVal.startsWith("/") && onOpenUriInFilePass && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => openFolderInFilePass(parentDirPath(binVal))}
                        >
                          <Folder size={12} /> {tr("Mappa", "Folder")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setTab("mcp")}
                      >
                        <Server size={12} /> MCP
                      </button>
                      <button
                        type="button"
                        className="btn-xs danger"
                        style={{ marginLeft: "auto" }}
                        onClick={() => void handleDeleteAgent(agent)}
                        title={tr("Törlés", "Delete")}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Installed Desktop AI Apps Section */}
            {machineScan && machineScan.installed_apps.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 4 }}>
                <div className="agp-section-head">
                  <h3>
                    <AppWindow size={16} />{" "}
                    {tr("Telepített Asztali AI Alkalmazások", "Installed Desktop AI Apps")} ({machineScan.installed_apps.length})
                  </h3>
                  <span className="muted-sm">/Applications &amp; ~/Applications</span>
                </div>
                <div className="agp-app-grid">
                  {machineScan.installed_apps.map((app) => {
                    const meta = PROVIDER_META[app.provider] || {
                      label: app.provider,
                      color: "#475569",
                      short: "AI",
                    };
                    return (
                      <div key={app.path} className="agp-app-tile">
                        <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                          <span
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: 7,
                              background: `${meta.color}20`,
                              color: meta.color,
                              fontWeight: 700,
                              fontSize: 11,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            {meta.short}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {app.name}
                            </div>
                            <div className="muted-sm" style={{ fontSize: 11 }}>
                              {app.category}
                            </div>
                          </div>
                        </div>
                        {onOpenUriInFilePass && (
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => openFolderInFilePass(parentDirPath(app.path))}
                            title={app.path}
                          >
                            <Folder size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {/* ===== TAB 2: LOCAL MODELS ===== */}
        {tab === "models" && (
          <>
            <div className="agp-toolbar">
              <div className="agp-endpoint-field">
                <label className="muted-sm" style={{ display: "block", marginBottom: 3 }}>Ollama URL</label>
                <input value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} />
              </div>
              <div className="agp-endpoint-field">
                <label className="muted-sm" style={{ display: "block", marginBottom: 3 }}>Apple MLX URL</label>
                <input value={mlxUrl} onChange={(e) => setMlxUrl(e.target.value)} />
              </div>
              <div className="agp-endpoint-field">
                <label className="muted-sm" style={{ display: "block", marginBottom: 3 }}>LM Studio URL</label>
                <input value={lmstudioUrl} onChange={(e) => setLmstudioUrl(e.target.value)} />
              </div>
              <button
                type="button"
                className="btn-primary"
                style={{ alignSelf: "flex-end" }}
                onClick={() => void runMachineScan()}
                disabled={scanning}
              >
                <RefreshCw size={14} /> {tr("Tesztelés & Szkennelés", "Test & Scan")}
              </button>
            </div>

            <div className="agp-toolbar">
              <div className="agp-chips">
                {(
                  [
                    ["all", tr("Összes kategória", "All Categories")],
                    ["llm", tr("LLM Szöveges", "LLM Text")],
                    ["vision", "Vision (VLM)"],
                    ["audio", tr("Hang / TTS / STT", "Audio / TTS / STT")],
                    ["image_video", tr("Kép / Videó", "Image / Video")],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={`agp-chip ${modelCatFilter === k ? "active" : ""}`}
                    onClick={() => setModelCatFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className={`agp-chip ${onlyRecommendedModels ? "active" : ""}`}
                  onClick={() => setOnlyRecommendedModels((v) => !v)}
                >
                  <CheckCircle2 size={12} />{" "}
                  {trf("Ajánlott ehhez a géphez ({0} GB)", "Recommended for this machine ({0} GB)", [Math.round(hostRamGb)])}
                </button>
                <select
                  className="lang-select"
                  value={modelRuntimeFilter}
                  onChange={(e) => setModelRuntimeFilter(e.target.value)}
                >
                  <option value="all">{tr("Minden runtime", "All Runtimes")}</option>
                  <option value="mlx">Apple MLX</option>
                  <option value="ollama">Ollama</option>
                  <option value="lmstudio">LM Studio</option>
                  <option value="huggingface">HuggingFace</option>
                </select>
                <div className="superapp-search agp-search-field">
                  <Search size={14} />
                  <input
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                    placeholder={tr("Modell név (Qwen, DeepSeek...)", "Model name (Qwen, DeepSeek...)")}
                  />
                </div>
              </div>
            </div>

            {filteredModels.length === 0 ? (
              <div className="superapp-empty">
                <Cpu size={34} strokeWidth={1.4} />
                <h3>{tr("Nincs a szűrésnek megfelelő helyi modell", "No matching local models")}</h3>
                <p className="muted-sm">
                  {tr(
                    "Tölts le MLX vagy Ollama modelleket, vagy futtass újra szkennelést.",
                    "Download MLX or Ollama models, or run a machine scan."
                  )}
                </p>
              </div>
            ) : (
              <div className="sync-table-wrap">
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>{tr("Modell", "Model")}</th>
                      <th>{tr("Futtatókörnyezet", "Runtime")}</th>
                      <th>{tr("Kategória", "Category")}</th>
                      <th>{tr("Gép kompatibilitás", "Machine Fit")}</th>
                      <th>{tr("Méret a lemezen", "Size on Disk")}</th>
                      <th>{tr("Állapot", "Status")}</th>
                      <th>{tr("Művelet", "Action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredModels.map((m) => {
                      const fit = modelFitVerdict(m);
                      return (
                      <tr key={m.id}>
                        <td>
                          <strong className="sp-ellipsis" title={m.name}>{m.name}</strong>
                          <div className="muted-sm sp-ellipsis" title={m.path} style={{ fontFamily: "monospace", fontSize: 11, maxWidth: 320 }}>
                            {m.path}
                          </div>
                        </td>
                        <td>
                          <span className="pill-badge">{m.runtime.toUpperCase()}</span>
                        </td>
                        <td>
                          <span className="pill-badge">{m.category}</span>
                        </td>
                        <td>
                          <span className={`sp-suit-badge ${fit}`}>
                            {fit === "optimal" ? <CheckCircle2 size={11} /> : fit === "tight" ? <ShieldAlert size={11} /> : <XCircle size={11} />}
                            {fit === "optimal"
                              ? tr("Ajánlott", "Optimal")
                              : fit === "tight"
                                ? tr("Szűkös", "Tight")
                                : tr("Túl nagy", "Too Large")}
                          </span>
                        </td>
                        <td className="mono-num">{m.size_bytes > 0 ? fmtBytes(m.size_bytes) : "—"}</td>
                        <td>
                          <span
                            className="pill-badge"
                            style={{
                              background: m.is_running ? "rgba(16,185,129,0.14)" : "rgba(139,92,246,0.14)",
                              color: m.is_running ? "#10b981" : "#8b5cf6",
                            }}
                          >
                            {m.is_running ? tr("Aktív (Live)", "Active (Live)") : tr("Lemezre töltve", "Cached on Disk")}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {(m.category === "llm" || m.category === "vision") && (
                              <button
                                type="button"
                                className="btn-xs primary"
                                onClick={() => void dispatchWithLocalModel(m)}
                              >
                                <Play size={11} /> {tr("Kiosztás", "Dispatch")}
                              </button>
                            )}
                            {onOpenUriInFilePass && m.path && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => openFolderInFilePass(m.path)}
                              >
                                <Folder size={11} /> {tr("Mappa", "Folder")}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* ===== TAB 3: FOLDERS & FILES ===== */}
        {tab === "files" && (
          <>
            {/* Scanned Roots + Folder Picker */}
            <div className="prj-overview-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="agp-section-head">
                <h3>
                  <FolderOpen size={16} /> {tr("Szkennelt mappák", "Scanned Folders")} ({machineScan?.scan_roots.length ?? 0})
                </h3>
                <button
                  type="button"
                  className="btn-sm primary"
                  onClick={() => setShowFolderPicker(true)}
                >
                  <FolderPlus size={14} /> {tr("+ Mappa hozzáadása…", "+ Add Folder…")}
                </button>
              </div>
              <div className="agp-chips">
                {(machineScan?.scan_roots || []).map((root) => {
                  const isCustom = customScanRoots.includes(root);
                  return (
                    <span key={root} className="agp-path-chip" style={{ paddingRight: isCustom ? 5 : 8 }}>
                      <Folder size={12} />
                      <span>{root}</span>
                      {isCustom && (
                        <button
                          type="button"
                          className="btn-xs"
                          style={{ padding: "1px 4px", border: "none", background: "transparent" }}
                          onClick={() => {
                            const next = customScanRoots.filter((r) => r !== root);
                            persistCustomRoots(next);
                            void runMachineScan(next);
                          }}
                          title={tr("Eltávolítás", "Remove")}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Agent Config Homes */}
            {machineScan && machineScan.agent_homes.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="agp-section-head">
                  <h3>
                    <Bot size={16} />{" "}
                    {tr("Gépen talált Agent Konfigurációs Mappák", "Agent Config Directories Found")} ({machineScan.agent_homes.length})
                  </h3>
                  <span className="muted-sm">
                    {tr("Skillek, sessionök és biztonságos MCP szerver nevek", "Skills, sessions & safe MCP server names")}
                  </span>
                </div>
                <div className="agp-grid">
                  {machineScan.agent_homes.map((hm) => {
                    const meta = PROVIDER_META[hm.provider] || {
                      label: hm.provider,
                      color: "#475569",
                      short: hm.provider.slice(0, 2).toUpperCase(),
                    };
                    return (
                      <div
                        key={hm.path}
                        className="agp-card"
                        style={{ borderLeft: `3px solid ${meta.color}`, gap: 8 }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <strong style={{ fontSize: 13.5 }}>{hm.name}</strong>
                          <span className="pill-badge">
                            {hm.entry_count} {tr("elem", "items")}
                          </span>
                        </div>
                        <div className="agp-path-chip" title={hm.path}>
                          <Folder size={12} />
                          <span>{hm.path}</span>
                        </div>
                        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                          {hm.skills_count > 0 && (
                            <span className="pill-badge ok">{trf("{0} készség", "{0} skill", [hm.skills_count])}</span>
                          )}
                          {hm.sessions_count > 0 && (
                            <span className="pill-badge">{trf("{0} munkamenet/napló", "{0} session/log", [hm.sessions_count])}</span>
                          )}
                          {hm.mcp_servers.map((srv) => (
                            <span key={srv} className="pill-badge" style={{ background: "rgba(37,99,235,0.12)", color: "#2563eb" }}>
                              MCP: {srv}
                            </span>
                          ))}
                        </div>
                        {hm.config_files.length > 0 && (
                          <div className="muted-sm" style={{ fontSize: 11 }}>
                            {tr("Konfigok:", "Configs:")} {hm.config_files.join(", ")}
                          </div>
                        )}
                        {onOpenUriInFilePass && (
                          <div style={{ marginTop: "auto", paddingTop: 4 }}>
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => openFolderInFilePass(hm.path)}
                            >
                              <FolderOpen size={12} /> {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Workspace Agent Files Table */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="agp-toolbar">
                <div className="agp-chips">
                  {(
                    [
                      ["all", `${tr("Összes", "All")} (${machineScan?.workspace_files.length ?? 0})`],
                      ["instructions", tr("Utasítások (AGENTS/CLAUDE/GEMINI.md)", "Instructions (AGENTS/CLAUDE/GEMINI.md)")],
                      ["skill", tr("Skillek (SKILL.md)", "Skills (SKILL.md)")],
                      ["mcp_config", tr("MCP Konfigok", "MCP Configs")],
                      ["agent_dir", tr(".agent / .claude / .codex mappák", ".agent / .claude / .codex folders")],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={`agp-chip ${fileKindFilter === k ? "active" : ""}`}
                      onClick={() => setFileKindFilter(k)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <div className="superapp-search agp-search-field" style={{ marginLeft: "auto" }}>
                  <Search size={14} />
                  <input
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder={tr("Keresés projekt vagy fájl nevére...", "Search project or filename...")}
                  />
                </div>
              </div>

              <div className="sync-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>{tr("Fájl / Mappa", "File / Folder")}</th>
                      <th>{tr("Típus", "Type")}</th>
                      <th>{tr("Projekt / Gyökér", "Project / Root")}</th>
                      <th>{tr("Méret", "Size")}</th>
                      <th>{tr("Művelet", "Action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredFiles.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted-sm">
                          {tr(
                            "Nincs találat ebben a szűrésben. Adj hozzá projektmappát a „+ Mappa hozzáadása…” gombbal!",
                            "No matches in this filter. Add a project folder using \"+ Add Folder…\"!"
                          )}
                        </td>
                      </tr>
                    ) : (
                      filteredFiles.map((f) => (
                        <tr key={f.path}>
                          <td>
                            <strong>{f.name}</strong>
                            <div className="muted-sm" style={{ fontFamily: "monospace", fontSize: 11 }}>
                              {f.path}
                            </div>
                          </td>
                          <td>
                            <span className="pill-badge">{f.kind}</span>
                          </td>
                          <td>{f.parent_project}</td>
                          <td className="mono-num">
                            {f.kind === "agent_dir" ? tr("Mappa", "Folder") : fmtBytes(f.size_bytes)}
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              {f.kind !== "agent_dir" && onOpenUriInEditPass && (
                                <button
                                  type="button"
                                  className="btn-xs primary"
                                  onClick={() => openFileInEditPass(f.path)}
                                >
                                  <Edit3 size={11} /> EditPass
                                </button>
                              )}
                              {onOpenUriInFilePass && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  onClick={() =>
                                    openFolderInFilePass(
                                      f.kind === "agent_dir" ? f.path : parentDirPath(f.path)
                                    )
                                  }
                                >
                                  <Folder size={11} /> FilePass
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ===== TAB 4: SESSIONS & DISPATCH ===== */}
        {tab === "sessions" && (
          <div className="agp-split">
            {/* Left: Composer */}
            <form className="prj-overview-card" style={{ marginBottom: 0 }} onSubmit={handleDispatch}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <Send size={16} />
                <strong style={{ fontSize: 14.5 }}>{tr("Feladat / Prompt kiosztása Agentnek", "Dispatch Task / Prompt to Agent")}</strong>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="task-modal-field">
                  <label>{tr("Cél Agent / Modell", "Target Agent / Model")}</label>
                  <select
                    value={dispatchAgentId}
                    onChange={(e) => setDispatchAgentId(e.target.value)}
                    required
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({statusStyle(a.status).label})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="task-modal-field">
                  <label>{tr("ProjectPass Projekt", "ProjectPass Project")}</label>
                  <select
                    value={dispatchProjectId}
                    onChange={(e) => setDispatchProjectId(e.target.value)}
                  >
                    <option value="">{tr("Általános / Projekt nélkül", "General / No Project")}</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="task-modal-field">
                  <label>{tr("Munkamenet címe (opcionális)", "Session Title (optional)")}</label>
                  <input
                    value={dispatchTitle}
                    onChange={(e) => setDispatchTitle(e.target.value)}
                    placeholder={tr("pl. Architektúra áttekintés & teendők", "e.g. Architecture review & action items")}
                  />
                </div>

                <div>
                  <span className="muted-sm" style={{ display: "block", marginBottom: 5 }}>
                    {tr("Gyors sablonok:", "Quick templates:")}
                  </span>
                  <div className="agp-chips">
                    {[
                      [
                        tr("Feladatlista (- [ ])", "Task list (- [ ])"),
                        tr(
                          "Elemezd a projektet és adj vissza végrehajtható - [ ] feladatlistát prioritás szerint.",
                          "Analyze the project and return an actionable - [ ] task list sorted by priority."
                        ),
                      ],
                      [
                        tr("Kód audit", "Code audit"),
                        tr(
                          "Vizsgáld át a legutóbbi változásokat biztonsági és teljesítmény szempontból, majd sorold fel a teendőket (- [ ]).",
                          "Review recent changes for security and performance issues, then list action items (- [ ])."
                        ),
                      ],
                      [
                        tr("Összefoglaló + Teszt terv", "Summary + Test plan"),
                        tr(
                          "Készíts rövid technikai összefoglalót és - [ ] formátumú teszttervet.",
                          "Write a concise technical summary and a - [ ] formatted test plan."
                        ),
                      ],
                    ].map(([lbl, promptTpl]) => (
                      <button
                        key={lbl}
                        type="button"
                        className="agp-chip"
                        onClick={() => setDispatchPrompt(promptTpl)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="task-modal-field">
                  <label>{tr("Utasítás / Prompt", "Instruction / Prompt")}</label>
                  <textarea
                    rows={5}
                    value={dispatchPrompt}
                    onChange={(e) => setDispatchPrompt(e.target.value)}
                    placeholder={tr(
                      "Írd le mit végezzen el az agent (- [ ] sorokkal közvetlenül bevehető a ProjectPass-ba)...",
                      "Describe what the agent should do (- [ ] lines can be ingested directly into ProjectPass)..."
                    )}
                    required
                  />
                </div>

                <label className="checkbox-inline" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={dispatchLive}
                    onChange={(e) => setDispatchLive(e.target.checked)}
                  />
                  <span>
                    {tr(
                      "Élő végrehajtás (Ollama / MLX élő válasz, CLI agentnél MCP várólista)",
                      "Live execution (Ollama / MLX live reply, CLI agent via MCP queue)"
                    )}
                  </span>
                </label>

                <button type="submit" className="btn-primary" disabled={dispatching}>
                  <Send size={14} />
                  <span>
                    {dispatching
                      ? tr("Küldés…", "Sending…")
                      : tr("Kiosztás + TalkPass rögzítés", "Dispatch + Log to TalkPass")}
                  </span>
                </button>
              </div>
            </form>

            {/* Right: Timeline */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {sessions.length === 0 ? (
                <div className="superapp-empty">
                  <Bot size={36} strokeWidth={1.4} />
                  <h3>{tr("Még nincs agent munkamenet", "No agent sessions yet")}</h3>
                  <p className="muted-sm">
                    {tr(
                      "Küldj egy feladatot bal oldalon, vagy csatlakozz külső AI kliensből MCP-n át!",
                      "Send a task on the left, or connect from an external AI client via MCP!"
                    )}
                  </p>
                </div>
              ) : (
                sessions.map((sess) => {
                  const draftText = ingestTexts[sess.id] ?? (sess.response_text || "");
                  const ingestedCount = sess.ingested_tasks?.length ?? 0;
                  return (
                    <div key={sess.id} className="prj-overview-card" style={{ marginBottom: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                        <div>
                          <strong style={{ fontSize: 14.5 }}>{sess.title}</strong>
                          <div className="muted-sm" style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                            <span className="pill-badge">{sess.agent_name}</span>
                            <span className="pill-badge">{sess.status}</span>
                            <span className="pill-badge">
                              {tr("Projekt:", "Project:")} {projectNameById(sess.project_id)}
                            </span>
                            {ingestedCount > 0 && (
                              <span className="pill-badge ok">
                                {ingestedCount} {tr("bevett feladat", "tasks ingested")}
                              </span>
                            )}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          {sess.project_id && onOpenProjectPass && (
                            <button
                              type="button"
                              className="btn-sm"
                              onClick={() => onOpenProjectPass(sess.project_id)}
                            >
                              <FolderKanban size={13} /> ProjectPass
                            </button>
                          )}
                          {onOpenTalkPass && (
                            <button type="button" className="btn-sm" onClick={onOpenTalkPass}>
                              <MessageSquare size={13} /> TalkPass
                            </button>
                          )}
                        </div>
                      </div>

                      <div style={{ marginTop: 10 }}>
                        <span className="muted-sm">{tr("Kiosztott Prompt:", "Dispatched Prompt:")}</span>
                        <pre
                          style={{
                            margin: "4px 0 8px",
                            padding: 10,
                            borderRadius: 8,
                            background: "var(--bg-elevated)",
                            whiteSpace: "pre-wrap",
                            fontSize: 12,
                          }}
                        >
                          {sess.prompt}
                        </pre>
                      </div>

                      <div>
                        <span className="muted-sm">
                          {tr(
                            "Válasz / Feladatlisták (- [ ] sorok 1 kattintással bevehetők):",
                            "Response / Task lists (- [ ] lines can be ingested in 1 click):"
                          )}
                        </span>
                        <textarea
                          rows={4}
                          style={{ width: "100%", marginTop: 4 }}
                          value={draftText}
                          onChange={(e) =>
                            setIngestTexts((prev) => ({ ...prev, [sess.id]: e.target.value }))
                          }
                          placeholder={tr(
                            "- [ ] Példa feladat 1\n- [ ] Példa feladat 2",
                            "- [ ] Example task 1\n- [ ] Example task 2"
                          )}
                        />
                        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}>
                          <button
                            type="button"
                            className="btn-sm primary"
                            onClick={() => void handleIngestTasks(sess)}
                          >
                            <CheckSquare size={13} />
                            <span>{t("agentpass.ingest_tasks")}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* ===== TAB 5: MCP SERVER ===== */}
        {tab === "mcp" && mcpConfig && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="prj-overview-card" style={{ marginBottom: 0 }}>
              <strong style={{ display: "block", marginBottom: 6, fontSize: 14.5 }}>
                {trf("SkillPass Space Beépített MCP Szerver — 1 kattintásos összekapcsolás ({0} tool)", "SkillPass Space Built-in MCP Server — 1-click integration ({0} tools)", [mcpConfig.tool_count])}
              </strong>
              <p className="muted-sm" style={{ marginTop: 0 }}>
                {tr(
                  "Bármelyik külső AI vagy lokális modell közvetlenül eléri a FilePass fájlokat, ProjectPass feladatokat, TalkPass csatornákat és az AgentPass-t.",
                  "Any external AI or local model can directly access FilePass files, ProjectPass tasks, TalkPass channels, and AgentPass."
                )}
              </p>
              <div className="prj-datasheet-grid">
                <div className="task-modal-field">
                  <label>HTTP MCP Endpoint (Streamable / JSON-RPC)</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input value={mcpConfig.http_url} readOnly />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => void copyText("http", mcpConfig.http_url)}
                    >
                      {copiedId === "http" ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
                <div className="task-modal-field">
                  <label>{tr("Stdio CLI parancs", "Stdio CLI command")}</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input value={`${mcpConfig.stdio_command} mcp`} readOnly />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => void copyText("stdio", `${mcpConfig.stdio_command} mcp`)}
                    >
                      {copiedId === "stdio" ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
                <div className="task-modal-field">
                  <label>
                    <KeyRound size={12} /> {tr("Bearer token", "Bearer Token")}
                  </label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      type={showToken ? "text" : "password"}
                      value={mcpConfig.bearer_token}
                      readOnly
                    />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setShowToken((v) => !v)}
                      title={showToken ? tr("Elrejtés", "Hide") : tr("Mutatás", "Show")}
                    >
                      {showToken ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => void copyText("tok", mcpConfig.bearer_token)}
                    >
                      {copiedId === "tok" ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="prj-overview-card" style={{ marginBottom: 0 }}>
              <div className="agp-chips" style={{ marginBottom: 12 }}>
                {mcpConfig.clients.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`agp-chip ${activeClient?.id === c.id ? "active" : ""}`}
                    onClick={() => setSelectedClientId(c.id)}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              {activeClient && (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                    <div>
                      <strong>{activeClient.name}</strong>
                      <div className="muted-sm">{activeClient.description}</div>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void copyText(activeClient.id, activeClient.config_json)}
                    >
                      {copiedId === activeClient.id ? <Check size={14} /> : <Copy size={14} />}
                      <span>{copiedId === activeClient.id ? t("agentpass.copied") : t("agentpass.copy_config")}</span>
                    </button>
                  </div>
                  <pre
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border)",
                      overflowX: "auto",
                      fontSize: 12,
                      lineHeight: 1.45,
                      margin: 0,
                    }}
                  >
                    {activeClient.config_json}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "providers" && (
          <AgentProvidersPanel
            onAgentConnected={(agent) =>
              setAgents((prev) => [agent, ...prev.filter((a) => a.id !== agent.id)])
            }
            onShowToast={onShowToast}
          />
        )}

        {tab === "studio" && (
          <AgentStudioPanel
            agents={agents}
            onShowToast={onShowToast}
          />
        )}

        {tab === "squads" && (
          <AgentSquadsPanel agents={agents} onShowToast={onShowToast} />
        )}

        {tab === "workflows" && (
          <AgentWorkflowsProtocolsPanel onShowToast={onShowToast} />
        )}

        {tab === "governance" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div
              className="prj-overview-card"
              style={{
                marginBottom: 0,
                borderLeft: "3px solid #2563eb",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <div>
                <strong style={{ fontSize: 13 }}>
                  {tr(
                    "Corporate Agent Passport (7 pillér · AGENT-GOV 360 v4.1)",
                    "Corporate Agent Passport (7 pillars · AGENT-GOV 360 v4.1)"
                  )}
                </strong>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                  {tr(
                    "Új agentek SANDBOX_READONLY módban indulnak; A3/A4/ACTIVE emelés előtt publikált Passport szükséges.",
                    "New agents start in SANDBOX_READONLY; a published Passport is required before A3/A4/ACTIVE."
                  )}
                </div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 6, background: "#fffbeb", border: "1px solid #fcd34d", color: "#b45309" }}>
                {"OBSERVE_ONLY · LEGACY_MIGRATION"}
              </span>
            </div>
            <AgentShieldPanel
              mode="full"
              agents={agents}
              policies={governance?.policies ?? []}
              onRefreshGovernance={async () => {
                const g = await api.getAgentGovernance().catch(() => null);
                if (g) setGovernance(g);
              }}
              onShowToast={onShowToast}
            />
            <div className="prj-overview-card" style={{ marginBottom: 0, borderLeft: "4px solid #059669" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <ShieldCheck size={16} color="#059669" />
                  <strong>
                    {tr("Vault Agy — Vállalati Sandbox & Tiltott Zónák", "Vault Brain — Enterprise Sandbox & Blocked Zones")}
                  </strong>
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={async () => {
                    const g = await api.getAgentGovernance().catch(() => null);
                    if (g) setGovernance(g);
                  }}
                >
                  <RefreshCw size={12} /> {tr("Frissítés", "Refresh")}
                </button>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                <span className="muted-sm">{tr("Engedélyezett gyökerek:", "Permitted roots:")}</span>
                {(governance?.effective_sandbox_roots ?? []).length === 0 ? (
                  <span className="muted-sm">{tr("Még nincs regisztrált projektmappa.", "No registered project roots yet.")}</span>
                ) : (
                  governance!.effective_sandbox_roots.map((r) => (
                    <code key={r} className="dict-ref">{r}</code>
                  ))
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <span className="muted-sm">{tr("Mindig tiltott titkos kulcsok:", "Always blocked secret paths:")}</span>
                {(governance?.blocked_patterns ?? [".ssh", ".gnupg", "master.key", "catalog.db", "*.spvault"]).map((bp) => (
                  <span key={bp} className="pill-badge danger">{bp}</span>
                ))}
              </div>
            </div>

            <div className="prj-overview-card" style={{ marginBottom: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <strong>
                  <ShieldAlert size={15} style={{ verticalAlign: "middle", marginRight: 6, color: "#D97706" }} />
                  {tr("Emberi Jóváhagyási Sor (Human-in-the-Loop)", "Human Approval Gate Queue")}
                </strong>
                <AiActArt50Badge variant="chat" compact />
              </div>
              <AiActArt50Banner variant="chat" />
              <AiActAnnexIiiHitlBar
                agentName={governance?.approvals?.[0]?.agent_name || "AgentPass"}
                approvalId={governance?.approvals?.[0]?.id}
                decisionSummary={governance?.approvals?.[0]?.summary || governance?.approvals?.[0]?.target_uri}
              />
              {(governance?.approvals ?? []).length === 0 ? (
                <div className="muted-sm">
                  {tr(
                    "Nincs függőben lévő agent írási kérelem. Ha egy agent „Emberi jóváhagyás szükséges” szabállyal MCP írást kér, itt jelenik meg jóváhagyásra.",
                    "No agent write approval requests yet. When a scoped agent requests MCP file write access, it will appear here for approval."
                  )}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {governance!.approvals.map((ap) => (
                    <div
                      key={ap.id}
                      className="ws-card"
                      style={{
                        borderLeft: `4px solid ${
                          ap.status === "approved"
                            ? "#059669"
                            : ap.status === "rejected"
                              ? "#DC2626"
                              : "#D97706"
                        }`,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{ap.agent_name}</strong>
                          <code className="dict-ref">{ap.tool}</code>
                          <span className={`pill-badge ${ap.status === "approved" ? "ok" : ap.status === "rejected" ? "danger" : ""}`}>
                            {ap.status}
                          </span>
                        </div>
                        <div className="muted-sm" style={{ marginTop: 4, wordBreak: "break-all" }}>
                          {ap.target_uri}
                        </div>
                        {ap.summary && <div className="muted-sm">{ap.summary}</div>}
                      </div>
                      {ap.status === "pending" && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn-xs primary"
                            disabled={govBusy}
                            onClick={async () => {
                              setGovBusy(true);
                              try {
                                const res = await api.decideAgentApproval(ap.id, "approved");
                                setGovernance((prev) =>
                                  prev ? { ...prev, approvals: res.approvals } : prev
                                );
                                onShowToast(tr("Agent művelet jóváhagyva!", "Agent action approved!"));
                              } finally {
                                setGovBusy(false);
                              }
                            }}
                          >
                            <CheckCircle2 size={12} /> {tr("Jóváhagyás", "Approve")}
                          </button>
                          <button
                            type="button"
                            className="btn-xs danger"
                            disabled={govBusy}
                            onClick={async () => {
                              setGovBusy(true);
                              try {
                                const res = await api.decideAgentApproval(ap.id, "rejected");
                                setGovernance((prev) =>
                                  prev ? { ...prev, approvals: res.approvals } : prev
                                );
                                onShowToast(tr("Agent művelet elutasítva!", "Agent action rejected!"));
                              } finally {
                                setGovBusy(false);
                              }
                            }}
                          >
                            <XCircle size={12} /> {tr("Elutasítás", "Reject")}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <form
              className="prj-overview-card"
              style={{ marginBottom: 0, display: "grid", gap: 10 }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!polAgentId.trim()) return;
                setGovBusy(true);
                try {
                  const chosenAgent = agents.find((a) => a.id === polAgentId.trim());
                  const roots = polRootsDraft
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const res = await api.upsertAgentPolicy({
                    agent_id: polAgentId.trim(),
                    agent_name: polAgentName.trim() || chosenAgent?.name || polAgentId.trim(),
                    allowed_roots: roots,
                    allow_write: polAllowWrite,
                    require_human_approval: polRequireApproval,
                    pii_redaction_enforced: polPiiEnforced,
                  });
                  setGovernance((prev) =>
                    prev ? { ...prev, policies: res.policies } : prev
                  );
                  onShowToast(tr("Agent hozzáférési szabály elmentve!", "Agent scope policy saved!"));
                } catch (err) {
                  onShowToast(String(err));
                } finally {
                  setGovBusy(false);
                }
              }}
            >
              <strong>{tr("Agent Mappa-jogosultsági Szabály Hozzáadása", "Set Per-Agent Folder Scope Policy")}</strong>
              <div className="prj-datasheet-grid">
                <div className="task-modal-field">
                  <label>{tr("Agent ID vagy választás*", "Agent ID or Pick*")}</label>
                  <input
                    required
                    value={polAgentId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPolAgentId(val);
                      const matched = agents.find((a) => a.id === val);
                      if (matched) setPolAgentName(matched.name);
                    }}
                    placeholder={tr("pl. agent-cfo vagy válassz lent", "e.g. agent-cfo")}
                    list="agent-governance-id-list"
                  />
                  <datalist id="agent-governance-id-list">
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </datalist>
                </div>
                <div className="task-modal-field">
                  <label>{tr("Engedélyezett mappák (vesszővel elválasztva)", "Allowed folder URIs (comma-separated)")}</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      style={{ flex: 1, minWidth: 0 }}
                      value={polRootsDraft}
                      onChange={(e) => setPolRootsDraft(e.target.value)}
                      placeholder="local:///Users/.../Project"
                    />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => {
                        setFolderPickerTarget("policy");
                        setShowFolderPicker(true);
                      }}
                    >
                      <FolderOpen size={13} /> {tr("Tallózás", "Browse")}
                    </button>
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={polAllowWrite}
                    onChange={(e) => setPolAllowWrite(e.target.checked)}
                  />
                  <span>{tr("Írás engedélyezése (fájlmódosítás)", "Allow file writes")}</span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={polRequireApproval}
                    onChange={(e) => setPolRequireApproval(e.target.checked)}
                  />
                  <span>{tr("Emberi jóváhagyás kötelező íráskor", "Require human approval for writes")}</span>
                </label>
                <label className="modal-check">
                  <input
                    type="checkbox"
                    checked={polPiiEnforced}
                    onChange={(e) => setPolPiiEnforced(e.target.checked)}
                  />
                  <span>{tr("Automatikus PII titokkitakarás", "Enforce PII redaction")}</span>
                </label>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="submit" className="btn-sm primary" disabled={govBusy || !polAgentId.trim()}>
                  <Plus size={13} /> {tr("Szabály mentése", "Save Scope Policy")}
                </button>
              </div>

              {(governance?.policies ?? []).length > 0 && (
                <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                  {governance!.policies.map((pol) => (
                    <div
                      key={pol.agent_id}
                      className="ws-card"
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                          <strong>{pol.agent_name}</strong>
                          <code className="dict-ref">{pol.agent_id}</code>
                          <span className={`pill-badge ${pol.allow_write ? "ok" : "muted"}`}>
                            {pol.allow_write ? tr("Írás + Olvasás", "Read + Write") : tr("Csak olvasás", "Read Only")}
                          </span>
                          {pol.require_human_approval && (
                            <span className="pill-badge">{tr("Jóváhagyásos kapu", "Approval Gate")}</span>
                          )}
                          {pol.pii_redaction_enforced && (
                            <span className="pill-badge ok">{tr("PII Védelem", "PII Redacted")}</span>
                          )}
                        </div>
                        <div className="muted-sm" style={{ marginTop: 4 }}>
                          {pol.allowed_roots.length > 0
                            ? pol.allowed_roots.join(", ")
                            : tr("Minden projekt gyökér", "All project roots")}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-xs"
                        aria-label={trf("Szabály törlése: {0}", "Delete policy: {0}", [pol.agent_name])}
                        onClick={async () => {
                          const res = await api.deleteAgentPolicy(pol.agent_id);
                          setGovernance((prev) =>
                            prev ? { ...prev, policies: res.policies } : prev
                          );
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </form>
          </div>
        )}
      </div>

      {showFolderPicker && (
        <FolderPickerModal
          title={
            folderPickerTarget === "policy"
              ? tr("Agent engedélyezett mappa kiválasztása", "Select Agent Permitted Folder")
              : tr("Agent / Projekt mappa hozzáadása a szkenneléshez", "Add Agent / Project Folder to Scan")
          }
          initialUri={machineScan?.home_dir || "/"}
          returnFormat="path"
          onSelect={(chosenPath) => {
            setShowFolderPicker(false);
            const clean = chosenPath.trim();
            if (!clean) return;
            if (folderPickerTarget === "policy") {
              const uri = normalizeToLocalUri(clean);
              setPolRootsDraft((prev) =>
                prev.trim() ? `${prev.trim()}, ${uri}` : uri
              );
              setFolderPickerTarget("scan");
              return;
            }
            const next = customScanRoots.includes(clean)
              ? customScanRoots
              : [...customScanRoots, clean];
            persistCustomRoots(next);
            void runMachineScan(next);
          }}
          onClose={() => {
            setFolderPickerTarget("scan");
            setShowFolderPicker(false);
          }}
        />
      )}
    </div>
  );
};
