import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Download,
  Pause,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Square,
  Upload,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import type {
  AgentBundleDto,
  AgentControlSessionDto,
  AgentDto,
  AgentHarnessEvalDto,
  AgentScopePolicyDto,
  AgentSessionLogDto,
  AgentShieldReportDto,
  ToolRiskAssessmentDto,
  ToolRiskEventDto,
} from "../types/api";

type ShieldSubTab = "audit" | "risk" | "control" | "bundles";

interface AgentShieldPanelProps {
  mode?: "full" | "monitor";
  agents?: AgentDto[];
  policies?: AgentScopePolicyDto[];
  onRefreshGovernance?: () => void;
  onShowToast?: (msg: string) => void;
}

const CACHE_KEY = "agentshield_panel_v1";

function gradeColor(grade: string): string {
  switch (grade) {
    case "A":
      return "#059669";
    case "B":
      return "#0284C7";
    case "C":
      return "#D97706";
    case "D":
      return "#EA580C";
    default:
      return "#DC2626";
  }
}

export const AgentShieldPanel: React.FC<AgentShieldPanelProps> = ({
  mode = "full",
  agents = [],
  policies = [],
  onRefreshGovernance,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const cached = useMemo(
    () =>
      readViewCache<{
        report: AgentShieldReportDto | null;
        events: ToolRiskEventDto[];
      }>(CACHE_KEY),
    []
  );

  const [subTab, setSubTab] = useState<ShieldSubTab>("audit");
  const [report, setReport] = useState<AgentShieldReportDto | null>(cached?.report ?? null);
  const [riskEvents, setRiskEvents] = useState<ToolRiskEventDto[]>(cached?.events ?? []);
  const [scanning, setScanning] = useState(false);

  // Risk simulator state
  const [simTool, setSimTool] = useState("skillpass_write_file");
  const [simArgs, setSimArgs] = useState("local:///Users/demo/project/report.md");
  const [simProfile, setSimProfile] = useState<"minimal" | "standard" | "strict">("standard");
  const [simResult, setSimResult] = useState<ToolRiskAssessmentDto | null>(null);
  const [savingProfileFor, setSavingProfileFor] = useState<string | null>(null);

  // Control-plane sessions state
  const [sessions, setSessions] = useState<AgentControlSessionDto[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionLogs, setSessionLogs] = useState<AgentSessionLogDto[]>([]);
  const [logCursor, setLogCursor] = useState(0);
  const [newSessTitle, setNewSessTitle] = useState("");
  const [newSessHook, setNewSessHook] = useState<"minimal" | "standard" | "strict">("standard");
  const [newSessCtx, setNewSessCtx] = useState<"lean" | "full">("lean");

  // Harness evals state
  const [evals, setEvals] = useState<AgentHarnessEvalDto[]>([]);
  const [evalCfg, setEvalCfg] = useState('{"temperature":0.2,"hook_profile":"strict"}');
  const [evalCandScore, setEvalCandScore] = useState("92");
  const [evalBaseScore, setEvalBaseScore] = useState("85");

  // Bundle export/import state
  const [bundleName, setBundleName] = useState("skillpass-safe-reviewer");
  const [bundleInstructions, setBundleInstructions] = useState(
    "Verify RolePass policies, redact PII via AnonimPass, and request human approval before writes."
  );
  const [exportedBundle, setExportedBundle] = useState<AgentBundleDto | null>(null);
  const [importSkillMd, setImportSkillMd] = useState("");
  const [importYaml, setImportYaml] = useState("");
  const [importErr, setImportErr] = useState<string | null>(null);

  const loadShield = useCallback(async () => {
    try {
      const res = await api.getAgentShieldLast();
      setReport(res.report);
      setRiskEvents(res.recent_risk_events ?? []);
      writeViewCache(CACHE_KEY, { report: res.report, events: res.recent_risk_events ?? [] });
    } catch {
      // Keep warm cache visible if daemon briefly busy
    }
  }, []);

  const loadControl = useCallback(async () => {
    try {
      const [sRes, eRes] = await Promise.all([
        api.listAgentControlSessions(),
        api.listAgentHarnessEvals(),
      ]);
      setSessions(sRes.sessions ?? []);
      setEvals(eRes.evals ?? []);
      if (!selectedSessionId && sRes.sessions?.length > 0) {
        setSelectedSessionId(sRes.sessions[0].id);
      }
    } catch {
      // ignore transient errors
    }
  }, [selectedSessionId]);

  useEffect(() => {
    void loadShield();
  }, [loadShield]);

  useEffect(() => {
    if (mode === "full" && subTab === "control") {
      void loadControl();
    }
  }, [mode, subTab, loadControl]);

  useEffect(() => {
    if (!selectedSessionId || subTab !== "control") return;
    let cancelled = false;
    setSessionLogs([]);
    setLogCursor(0);
    api
      .getAgentControlSessionLogs(selectedSessionId, 0, 100)
      .then((res) => {
        if (!cancelled) {
          setSessionLogs(res.logs ?? []);
          setLogCursor(res.next_cursor ?? 0);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, subTab]);

  const handleScan = async () => {
    setScanning(true);
    try {
      const next = await api.runAgentShieldScan();
      setReport(next);
      writeViewCache(CACHE_KEY, { report: next, events: riskEvents });
      onShowToast?.(
        trf("AgentShield audit kész — {0}/100 ({1})", "AgentShield scan done — {0}/100 ({1})", [
          next.score,
          next.grade,
        ])
      );
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const handleSimulateRisk = async () => {
    try {
      const res = await api.evaluateAgentToolRisk({
        tool_name: simTool,
        args_summary: simArgs,
        hook_profile: simProfile,
        record: true,
      });
      setSimResult(res.assessment);
      if (res.event) {
        setRiskEvents((prev) => [res.event!, ...prev].slice(0, 40));
      }
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleUpdatePolicyProfile = async (
    pol: AgentScopePolicyDto,
    hook_profile: string,
    context_profile: string
  ) => {
    setSavingProfileFor(pol.agent_id);
    try {
      await api.upsertAgentPolicy({
        agent_id: pol.agent_id,
        agent_name: pol.agent_name,
        allowed_roots: pol.allowed_roots,
        allow_write: pol.allow_write,
        require_human_approval: pol.require_human_approval,
        pii_redaction_enforced: pol.pii_redaction_enforced,
        hook_profile,
        context_profile,
        max_context_skills: pol.max_context_skills ?? 8,
        role_id: pol.role_id ?? "",
      });
      onRefreshGovernance?.();
      onShowToast?.(tr("Agent profil elmentve", "Agent profile saved"));
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingProfileFor(null);
    }
  };

  const handleCreateSession = async () => {
    const title = newSessTitle.trim();
    if (!title) return;
    const ag = agents[0];
    try {
      const res = await api.createAgentControlSession({
        agent_id: ag?.id || "local-agent",
        agent_name: ag?.name || "Local Agent",
        title,
        hook_profile: newSessHook,
        context_profile: newSessCtx,
        config_json: JSON.stringify({ hook_profile: newSessHook, context_profile: newSessCtx }),
      });
      setSessions((prev) => [res.session, ...prev]);
      setSelectedSessionId(res.session.id);
      setNewSessTitle("");
      onShowToast?.(tr("Vezérlőmunkamenet elindítva", "Control session started"));
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSessionAction = async (id: string, action: "pause" | "resume" | "stop") => {
    try {
      const res = await api.controlSessionAction(id, { action });
      if (res.session) {
        setSessions((prev) => prev.map((s) => (s.id === id ? res.session! : s)));
      }
      if (selectedSessionId === id) {
        const logs = await api.getAgentControlSessionLogs(id, logCursor, 50);
        if (logs.logs?.length) {
          setSessionLogs((prev) => [...prev, ...logs.logs]);
          setLogCursor(logs.next_cursor);
        }
      }
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePollLogs = async () => {
    if (!selectedSessionId) return;
    try {
      const res = await api.getAgentControlSessionLogs(selectedSessionId, logCursor, 100);
      if (res.logs?.length) {
        setSessionLogs((prev) => [...prev, ...res.logs]);
        setLogCursor(res.next_cursor);
      }
    } catch {
      // ignore
    }
  };

  const handleRecordEval = async () => {
    try {
      const ag = agents[0];
      const res = await api.recordAgentHarnessEval({
        agent_id: ag?.id || "local-agent",
        config_json: evalCfg,
        score_candidate: Number(evalCandScore) || 0,
        score_baseline: Number(evalBaseScore) || 0,
        trace_ref: "local://trace/manual",
        evidence_ref: "local://evidence/manual",
      });
      setEvals((prev) => [res.eval, ...prev]);
      onShowToast?.(tr("Konfigurációs teszt rögzítve", "Harness eval recorded"));
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleActivateEval = async (id: string) => {
    try {
      await api.activateAgentHarnessEval(id);
      await loadControl();
      onShowToast?.(tr("Aktív konfiguráció frissítve", "Active config promoted"));
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportBundle = async () => {
    try {
      const b = await api.exportAgentBundle({
        agent_id: agents[0]?.id || "local-agent",
        name: bundleName,
        instructions: bundleInstructions,
        hook_profile: simProfile,
        context_profile: "lean",
      });
      setExportedBundle(b);
      setImportSkillMd(b.skill_md);
      setImportYaml(b.agent_yaml);
      setImportErr(null);
      onShowToast?.(tr("SKILL.md csomag exportálva", "SKILL.md bundle exported"));
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleImportBundle = async () => {
    setImportErr(null);
    try {
      const res = await api.importAgentBundle({
        name: bundleName,
        skill_md: importSkillMd,
        agent_yaml: importYaml,
      });
      onShowToast?.(
        trf("Csomag biztonságosan importálva (Pontszám: {0})", "Bundle safely imported (Score: {0})", [
          res.shield_report.score,
        ])
      );
    } catch (e) {
      setImportErr(e instanceof Error ? e.message : String(e));
    }
  };

  const summaryHeader = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", width: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 10,
            background: report ? gradeColor(report.grade) : "#059669",
            color: "#fff",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontWeight: 700,
            fontSize: 16,
            flexShrink: 0,
          }}
        >
          {report ? report.grade : <ShieldCheck size={18} />}
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {tr("AgentShield AI Biztonsági Audit", "AgentShield AI Security Audit")}
          </div>
          <div className="muted-sm" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {report
              ? trf(
                  "{0}/100 · {1} fájl vizsgálva · {2} kritikus · {3} magas",
                  "{0}/100 · {1} files scanned · {2} critical · {3} high",
                  [report.score, report.files_scanned, report.critical_count, report.high_count]
                )
              : tr(
                  "Ellenőrzi az AI konfigurációkat, MCP szervereket, titok-szivárgásokat és prompt injectionöket (100% helyi).",
                  "Scans AI configs, MCP servers, secret leaks, and prompt injections (100% local)."
                )}
          </div>
        </div>
      </div>
      <button
        type="button"
        className="btn-sm primary"
        style={{ height: 36, flexShrink: 0 }}
        disabled={scanning}
        onClick={handleScan}
      >
        <RefreshCw size={14} className={scanning ? "spin" : ""} />
        <span>{scanning ? tr("Vizsgálat…", "Scanning…") : tr("Biztonsági vizsgálat", "Run Shield Scan")}</span>
      </button>
    </div>
  );

  if (mode === "monitor") {
    return (
      <div className="sp-surface-card" style={{ gap: 10 }}>
        {summaryHeader}
        {report && report.findings.length > 0 && (
          <div style={{ display: "grid", gap: 6, width: "100%" }}>
            {report.findings.slice(0, 4).map((f) => (
              <div
                key={f.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 10px",
                  borderRadius: 8,
                  border: "1px solid var(--border-subtle, #e5e7eb)",
                  fontSize: 12.5,
                  minWidth: 0,
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }} title={f.summary}>
                  {f.summary}
                </span>
                <span className={`pill-badge ${f.severity === "critical" || f.severity === "high" ? "danger" : ""}`}>
                  {f.severity}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="sp-surface-card" style={{ gap: 12 }}>
      {summaryHeader}

      <div className="sp-pill-tabs" role="tablist">
        {(
          [
            ["audit", tr("Audit & MCP", "Audit & MCP")],
            ["risk", tr("Profilok & Kockázat", "Profiles & Risk")],
            ["control", tr("Vezérlő & Eval", "Control & Eval")],
            ["bundles", tr("SKILL.md Csomagok", "SKILL.md Bundles")],
          ] as [ShieldSubTab, string][]
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={subTab === id}
            className={`sp-pill-tab ${subTab === id ? "active" : ""}`}
            onClick={() => setSubTab(id)}
          >
            {lbl}
          </button>
        ))}
      </div>

      {subTab === "audit" && (
        <div style={{ display: "grid", gap: 12, width: "100%" }}>
          {report && (
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ height: 8, borderRadius: 99, background: "var(--bg-muted, #f1f5f9)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${Math.max(0, Math.min(100, report.score))}%`,
                    height: "100%",
                    background: gradeColor(report.grade),
                    transition: "width 0.25s ease",
                  }}
                />
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                <span className="pill-badge ok">{trf("Átvizsgálva: {0}", "Scanned: {0}", [report.files_scanned])}</span>
                <span className="pill-badge">{trf("Symlink kihagyva: {0}", "Symlinks skipped: {0}", [report.symlinks_skipped])}</span>
                <span className="pill-badge danger">{trf("Kritikus: {0}", "Critical: {0}", [report.critical_count])}</span>
                <span className="pill-badge">{trf("Magas: {0}", "High: {0}", [report.high_count])}</span>
              </div>
            </div>
          )}

          {report && report.mcp_health.length > 0 && (
            <div style={{ display: "grid", gap: 6 }}>
              <strong style={{ fontSize: 13 }}>
                <Server size={13} style={{ verticalAlign: "middle", marginRight: 6 }} />
                {tr("MCP szerver állapot", "MCP Server Health")}
              </strong>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {report.mcp_health.map((m) => (
                  <span
                    key={`${m.name}-${m.endpoint}`}
                    className={`pill-badge ${m.healthy ? "ok" : "danger"}`}
                    title={`${m.transport}: ${m.endpoint} (${m.detail})`}
                  >
                    {m.healthy ? <CheckCircle2 size={11} /> : <ShieldAlert size={11} />} {m.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {!report ? (
            <div className="muted-sm">
              {tr(
                "Indíts egy lokális biztonsági vizsgálatot a gépen lévő AI agent és MCP konfigurációk áttekintéséhez.",
                "Run a local security scan to inspect AI agent and MCP configurations on this machine."
              )}
            </div>
          ) : report.findings.length === 0 ? (
            <div className="muted-sm" style={{ color: "#059669" }}>
              {tr("Nem található biztonsági probléma a vizsgált fájlokban.", "No security issues found in scanned files.")}
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {report.findings.slice(0, 20).map((f) => (
                <div
                  key={f.id}
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                    display: "grid",
                    gap: 4,
                    minWidth: 0,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }} title={f.summary}>
                      {f.summary}
                    </strong>
                    <span className={`pill-badge ${f.severity === "critical" || f.severity === "high" ? "danger" : ""}`}>
                      {f.severity} · {f.category}
                    </span>
                  </div>
                  <div className="muted-sm" style={{ wordBreak: "break-all" }}>
                    {f.source_path} · <code>{f.redacted_preview}</code>
                  </div>
                  <div className="muted-sm">{f.remediation}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "risk" && (
        <div style={{ display: "grid", gap: 12, width: "100%" }}>
          {policies.length > 0 && (
            <div style={{ display: "grid", gap: 8 }}>
              <strong style={{ fontSize: 13 }}>
                {tr("Agent Hook & Kontextus Profilok", "Agent Hook & Context Profiles")}
              </strong>
              {policies.map((pol) => (
                <div
                  key={pol.agent_id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                    padding: 8,
                    borderRadius: 10,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                  }}
                >
                  <span style={{ fontWeight: 500, fontSize: 13 }}>{pol.agent_name}</span>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <select
                      className="sp-input"
                      style={{ height: 36, minWidth: 120 }}
                      value={pol.hook_profile || "standard"}
                      disabled={savingProfileFor === pol.agent_id}
                      onChange={(e) =>
                        void handleUpdatePolicyProfile(pol, e.target.value, pol.context_profile || "lean")
                      }
                    >
                      <option value="minimal">{tr("Minimális őr", "Minimal")}</option>
                      <option value="standard">{tr("Standard őr", "Standard")}</option>
                      <option value="strict">{tr("Szigorú őr", "Strict")}</option>
                    </select>
                    <select
                      className="sp-input"
                      style={{ height: 36, minWidth: 120 }}
                      value={pol.context_profile || "lean"}
                      disabled={savingProfileFor === pol.agent_id}
                      onChange={(e) =>
                        void handleUpdatePolicyProfile(pol, pol.hook_profile || "standard", e.target.value)
                      }
                    >
                      <option value="lean">{tr("Lean kontextus", "Lean context")}</option>
                      <option value="full">{tr("Teljes kontextus", "Full context")}</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "grid", gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              <Activity size={13} style={{ verticalAlign: "middle", marginRight: 6 }} />
              {tr("Kockázat-szimulátor", "Risk Gate Simulator")}
            </strong>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="text"
                className="sp-input"
                style={{ height: 36, flex: "1 1 180px", minWidth: 0 }}
                value={simTool}
                onChange={(e) => setSimTool(e.target.value)}
                placeholder={tr("Tool neve (pl. bash_exec)", "Tool name (e.g. bash_exec)")}
              />
              <input
                type="text"
                className="sp-input"
                style={{ height: 36, flex: "2 1 220px", minWidth: 0 }}
                value={simArgs}
                onChange={(e) => setSimArgs(e.target.value)}
                placeholder={tr("Paraméterek / útvonal", "Arguments / path")}
              />
              <select
                className="sp-input"
                style={{ height: 36, minWidth: 115 }}
                value={simProfile}
                onChange={(e) => setSimProfile(e.target.value as "minimal" | "standard" | "strict")}
              >
                <option value="minimal">{tr("Minimális", "Minimal")}</option>
                <option value="standard">{tr("Standard", "Standard")}</option>
                <option value="strict">{tr("Szigorú", "Strict")}</option>
              </select>
              <button type="button" className="btn-sm primary" style={{ height: 36 }} onClick={handleSimulateRisk}>
                {tr("Teszt", "Evaluate")}
              </button>
            </div>
            {simResult && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12.5 }}>
                <span className={`pill-badge ${simResult.suggested_action === "block" ? "danger" : simResult.suggested_action === "allow" ? "ok" : ""}`}>
                  {simResult.suggested_action} · {Math.round(simResult.score * 100)}%
                </span>
                <span className="muted-sm">{simResult.reasons.join(", ")}</span>
              </div>
            )}
          </div>

          {riskEvents.length > 0 && (
            <div style={{ display: "grid", gap: 6 }}>
              <strong style={{ fontSize: 13 }}>{tr("Legutóbbi kockázati események", "Recent Risk Events")}</strong>
              {riskEvents.slice(0, 12).map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                    fontSize: 12,
                    minWidth: 0,
                  }}
                >
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={ev.args_preview}>
                    <code>{ev.tool_name}</code> · {ev.agent_id}
                  </span>
                  <span className={`pill-badge ${ev.suggested_action === "block" ? "danger" : ev.suggested_action === "allow" ? "ok" : ""}`}>
                    {ev.suggested_action} ({Math.round(ev.score * 100)}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "control" && (
        <div style={{ display: "grid", gap: 12, width: "100%" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              className="sp-input"
              style={{ height: 36, flex: "1 1 200px", minWidth: 0 }}
              value={newSessTitle}
              onChange={(e) => setNewSessTitle(e.target.value)}
              placeholder={tr("Új agent munkamenet címe…", "New agent session title…")}
            />
            <select
              className="sp-input"
              style={{ height: 36, minWidth: 115 }}
              value={newSessHook}
              onChange={(e) => setNewSessHook(e.target.value as "minimal" | "standard" | "strict")}
            >
              <option value="minimal">{tr("Minimális", "Minimal")}</option>
              <option value="standard">{tr("Standard", "Standard")}</option>
              <option value="strict">{tr("Szigorú", "Strict")}</option>
            </select>
            <select
              className="sp-input"
              style={{ height: 36, minWidth: 105 }}
              value={newSessCtx}
              onChange={(e) => setNewSessCtx(e.target.value as "lean" | "full")}
            >
              <option value="lean">{tr("Lean", "Lean")}</option>
              <option value="full">{tr("Teljes", "Full")}</option>
            </select>
            <button type="button" className="btn-sm primary" style={{ height: 36 }} onClick={handleCreateSession}>
              <Play size={13} /> {tr("Indítás", "Start")}
            </button>
          </div>

          {sessions.length === 0 ? (
            <div className="muted-sm">{tr("Még nincs aktív vezérlőmunkamenet.", "No control-plane sessions yet.")}</div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {sessions.slice(0, 8).map((s) => (
                <div
                  key={s.id}
                  onClick={() => setSelectedSessionId(s.id)}
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    cursor: "pointer",
                    border: `1px solid ${selectedSessionId === s.id ? "var(--accent, #2563EB)" : "var(--border-subtle, #e5e7eb)"}`,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{s.title}</div>
                    <div className="muted-sm">
                      {s.status} · {s.hook_profile}/{s.context_profile} · {trf("Csúcs kockázat: {0}%", "Peak risk: {0}%", [Math.round(s.risk_peak * 100)])}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                    {s.status === "running" ? (
                      <button type="button" className="btn-xs" onClick={() => void handleSessionAction(s.id, "pause")}>
                        <Pause size={12} /> {tr("Szünet", "Pause")}
                      </button>
                    ) : (
                      <button type="button" className="btn-xs" onClick={() => void handleSessionAction(s.id, "resume")}>
                        <Play size={12} /> {tr("Folytat", "Resume")}
                      </button>
                    )}
                    <button type="button" className="btn-xs danger" onClick={() => void handleSessionAction(s.id, "stop")}>
                      <Square size={12} /> {tr("Leállít", "Stop")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {selectedSessionId && (
            <div style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 12.5 }}>{trf("Napló kurzor (#{0})", "Log Stream (cursor #{0})", [logCursor])}</strong>
                <button type="button" className="btn-xs" onClick={() => void handlePollLogs()}>
                  <RefreshCw size={11} /> {tr("Új sorok", "Sync logs")}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 8,
                  background: "var(--bg-muted, #f8fafc)",
                  fontSize: 11.5,
                  maxHeight: 160,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                }}
              >
                {sessionLogs.length === 0
                  ? tr("Nincs naplóbejegyzés.", "No log lines yet.")
                  : sessionLogs.map((l) => `[#${l.seq} ${l.kind}] ${l.content}`).join("\n")}
              </pre>
            </div>
          )}

          <AdvancedDisclosure title={tr("Determinisztikus Harness Eval & Előléptetés", "Deterministic Harness Eval & Promotion")}>
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  type="text"
                  className="sp-input"
                  style={{ height: 36, flex: "2 1 240px", minWidth: 0 }}
                  value={evalCfg}
                  onChange={(e) => setEvalCfg(e.target.value)}
                />
                <input
                  type="number"
                  className="sp-input"
                  style={{ height: 36, width: 90 }}
                  value={evalCandScore}
                  onChange={(e) => setEvalCandScore(e.target.value)}
                  title={tr("Jelölt pontszám", "Candidate score")}
                />
                <input
                  type="number"
                  className="sp-input"
                  style={{ height: 36, width: 90 }}
                  value={evalBaseScore}
                  onChange={(e) => setEvalBaseScore(e.target.value)}
                  title={tr("Alap pontszám", "Baseline score")}
                />
                <button type="button" className="btn-sm primary" style={{ height: 36 }} onClick={handleRecordEval}>
                  {tr("Rögzítés", "Record")}
                </button>
              </div>
              {evals.map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                    fontSize: 12,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    <code>{ev.config_sha256.slice(0, 12)}</code>{" "}
                    {`${ev.score_candidate} / ${ev.score_baseline}`}
                  </span>
                  {ev.status === "active" ? (
                    <span className="pill-badge ok">{tr("Aktív", "Active")}</span>
                  ) : (
                    <button type="button" className="btn-xs" onClick={() => void handleActivateEval(ev.id)}>
                      {tr("Aktiválás", "Promote")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </AdvancedDisclosure>
        </div>
      )}

      {subTab === "bundles" && (
        <div style={{ display: "grid", gap: 12, width: "100%" }}>
          <div style={{ display: "grid", gap: 8 }}>
            <strong style={{ fontSize: 13 }}>{tr("Exportálás (SKILL.md + agent.yaml)", "Export (SKILL.md + agent.yaml)")}</strong>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="text"
                className="sp-input"
                style={{ height: 36, flex: "1 1 180px", minWidth: 0 }}
                value={bundleName}
                onChange={(e) => setBundleName(e.target.value)}
                placeholder={tr("Csomag neve", "Bundle name")}
              />
              <button type="button" className="btn-sm primary" style={{ height: 36 }} onClick={handleExportBundle}>
                <Download size={13} /> {tr("Csomag generálása", "Generate Bundle")}
              </button>
            </div>
            <textarea
              className="sp-input"
              rows={2}
              value={bundleInstructions}
              onChange={(e) => setBundleInstructions(e.target.value)}
              placeholder={tr("Agent utasítások…", "Agent instructions…")}
            />
            {exportedBundle && (
              <div className="muted-sm">
                {trf("SHA-256: {0}", "SHA-256: {0}", [exportedBundle.sha256.slice(0, 20) + "…"])}
              </div>
            )}
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <strong style={{ fontSize: 13 }}>
              {tr("Importálás (AgentShield ellenőrzéssel)", "Import (Gated by AgentShield)")}
            </strong>
            <textarea
              className="sp-input"
              rows={4}
              value={importSkillMd}
              onChange={(e) => setImportSkillMd(e.target.value)}
              placeholder={tr("Illeszd be a SKILL.md tartalmát…", "Paste SKILL.md content…")}
            />
            <textarea
              className="sp-input"
              rows={2}
              value={importYaml}
              onChange={(e) => setImportYaml(e.target.value)}
              placeholder={tr("Opcionális agent.yaml…", "Optional agent.yaml…")}
            />
            {importErr && (
              <div className="muted-sm" style={{ color: "#DC2626" }}>
                {importErr}
              </div>
            )}
            <div>
              <button type="button" className="btn-sm primary" style={{ height: 36 }} onClick={handleImportBundle}>
                <Upload size={13} /> {tr("Ellenőrzés és importálás", "Scan & Import")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
