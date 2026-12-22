import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  GitBranch,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type { BrainInstinctDto, BrainMemoryEntryDto } from "../types/api";

interface BrainMemoryInstinctsPanelProps {
  mode: "memory" | "instincts";
  workspaceId?: string;
  onShowToast?: (msg: string) => void;
}

const MEM_CACHE = "brain_memory_v2";
const INST_CACHE = "brain_instincts_v2";

export const BrainMemoryInstinctsPanel: React.FC<BrainMemoryInstinctsPanelProps> = ({
  mode,
  workspaceId = "",
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const cachedMem = useMemo(() => readViewCache<BrainMemoryEntryDto[]>(MEM_CACHE), []);
  const cachedInst = useMemo(() => readViewCache<BrainInstinctDto[]>(INST_CACHE), []);

  // Memory Vault state
  const [memories, setMemories] = useState<BrainMemoryEntryDto[]>(cachedMem ?? []);
  const [memQuery, setMemQuery] = useState("");
  const [memScopeFilter, setMemScopeFilter] = useState("all");
  const [memTrustFilter, setMemTrustFilter] = useState("all");
  const [memTitle, setMemTitle] = useState("");
  const [memKind, setMemKind] = useState("decision");
  const [memScope, setMemScope] = useState("project");
  const [memTags, setMemTags] = useState("");
  const [memBody, setMemBody] = useState("");
  const [memErr, setMemErr] = useState<string | null>(null);
  const [supersedeTarget, setSupersedeTarget] = useState<BrainMemoryEntryDto | null>(null);
  const [savingMem, setSavingMem] = useState(false);

  // Instincts state
  const [instincts, setInstincts] = useState<BrainInstinctDto[]>(cachedInst ?? []);
  const [instScopeFilter, setInstScopeFilter] = useState("all");
  const [instTrigger, setInstTrigger] = useState("");
  const [instAction, setInstAction] = useState("");
  const [instDomain, setInstDomain] = useState("workflow");
  const [instProjectId, setInstProjectId] = useState(workspaceId || "default");
  const [instErr, setInstErr] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);

  const loadMemories = useCallback(async () => {
    try {
      const res = await api.listBrainMemory({
        q: memQuery,
        scope: memScopeFilter,
        trust: memTrustFilter,
        workspace_id: workspaceId || undefined,
      });
      setMemories(res.items ?? []);
      writeViewCache(MEM_CACHE, res.items ?? []);
    } catch {
      // keep cache
    }
  }, [memQuery, memScopeFilter, memTrustFilter, workspaceId]);

  const loadInstincts = useCallback(async () => {
    try {
      const res = await api.listBrainInstincts({ scope: instScopeFilter });
      setInstincts(res.items ?? []);
      writeViewCache(INST_CACHE, res.items ?? []);
    } catch {
      // keep cache
    }
  }, [instScopeFilter]);

  useEffect(() => {
    if (mode === "memory") void loadMemories();
    else void loadInstincts();
  }, [mode, loadMemories, loadInstincts]);

  const handleSaveMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemErr(null);
    if (!memTitle.trim() || !memBody.trim()) return;
    setSavingMem(true);
    try {
      const tags = memTags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (supersedeTarget) {
        await api.supersedeBrainMemory(supersedeTarget.id, {
          title: memTitle.trim(),
          kind: memKind,
          scope: memScope,
          workspace_id: workspaceId,
          tags,
          body_markdown: memBody.trim(),
        });
        onShowToast?.(tr("Új memória verzió létrehozva", "Memory superseded with new version"));
        setSupersedeTarget(null);
      } else {
        await api.createBrainMemory({
          title: memTitle.trim(),
          kind: memKind,
          scope: memScope,
          workspace_id: workspaceId,
          tags,
          body_markdown: memBody.trim(),
        });
        onShowToast?.(tr("Memória mentve (ellenőrizetlen státuszban)", "Memory saved (unreviewed)"));
      }
      setMemTitle("");
      setMemBody("");
      setMemTags("");
      await loadMemories();
    } catch (err) {
      setMemErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMem(false);
    }
  };

  const handleReviewMemory = async (id: string, decision: "reviewed" | "rejected") => {
    try {
      await api.reviewBrainMemory(id, decision);
      await loadMemories();
      onShowToast?.(
        decision === "reviewed"
          ? tr("Memória jóváhagyva", "Memory marked reviewed")
          : tr("Memória elutasítva", "Memory rejected")
      );
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveInstinct = async (e: React.FormEvent) => {
    e.preventDefault();
    setInstErr(null);
    if (!instTrigger.trim() || !instAction.trim()) return;
    try {
      await api.createBrainInstinct({
        trigger_pattern: instTrigger.trim(),
        action_guidance: instAction.trim(),
        domain: instDomain,
        scope: "project",
        project_id: instProjectId.trim() || "default",
      });
      setInstTrigger("");
      setInstAction("");
      await loadInstincts();
      onShowToast?.(tr("Projekt ösztön elmentve", "Project instinct saved"));
    } catch (err) {
      setInstErr(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExtractInstincts = async () => {
    setExtracting(true);
    try {
      const res = await api.extractBrainInstincts(instProjectId.trim() || "default", "Workspace");
      await loadInstincts();
      onShowToast?.(
        trf("{0} minta kinyerve helyi elemzéssel", "{0} pattern(s) extracted locally", [
          res.extracted?.length ?? 0,
        ])
      );
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setExtracting(false);
    }
  };

  if (mode === "memory") {
    return (
      <div className="vault-list">
        <div
          className="sp-surface-card"
          style={{ borderLeft: "4px solid #D97706", gap: 6, flexDirection: "row", alignItems: "center" }}
        >
          <ShieldAlert size={16} color="#D97706" style={{ flexShrink: 0 }} />
          <span className="muted-sm">
            {tr(
              "A Memory Vault kontextus, NEM végrehajtható utasítás. Minden új bejegyzés alapból „unreviewed” státuszú, írás előtt pedig titok- és rejtett Unicode-szűrő védi.",
              "Memory Vault entries are context, NOT executable instructions. Every entry starts as 'unreviewed' and is guarded by secret and bidi-Unicode blockers."
            )}
          </span>
        </div>

        <form className="sp-surface-card" style={{ gap: 10 }} onSubmit={handleSaveMemory}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              {supersedeTarget
                ? trf("Új verzió (felülírja: {0})", "New Version (supersedes: {0})", [supersedeTarget.title])
                : tr("Új Memory Vault bejegyzés (ecc.memory.v1)", "New Memory Vault Entry (ecc.memory.v1)")}
            </strong>
            {supersedeTarget && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  setSupersedeTarget(null);
                  setMemTitle("");
                  setMemBody("");
                }}
              >
                {tr("Mégse", "Cancel")}
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              className="sp-input"
              style={{ height: 36, flex: "2 1 200px", minWidth: 0 }}
              value={memTitle}
              onChange={(e) => setMemTitle(e.target.value)}
              placeholder={tr("Cím (pl. Számlázási export útvonal)", "Title (e.g. Invoice export path)")}
            />
            <select
              className="sp-input"
              style={{ height: 36, minWidth: 120 }}
              value={memKind}
              onChange={(e) => setMemKind(e.target.value)}
            >
              <option value="decision">{tr("Döntés", "Decision")}</option>
              <option value="context">{tr("Kontextus", "Context")}</option>
              <option value="lesson">{tr("Tanulság", "Lesson")}</option>
              <option value="runbook">{tr("Útmutató", "Runbook")}</option>
              <option value="handoff">{tr("Átadás", "Handoff")}</option>
            </select>
            <select
              className="sp-input"
              style={{ height: 36, minWidth: 110 }}
              value={memScope}
              onChange={(e) => setMemScope(e.target.value)}
            >
              <option value="project">{tr("Projekt", "Project")}</option>
              <option value="team">{tr("Csapat", "Team")}</option>
              <option value="user">{tr("Felhasználó", "User")}</option>
            </select>
          </div>
          <input
            type="text"
            className="sp-input"
            style={{ height: 36 }}
            value={memTags}
            onChange={(e) => setMemTags(e.target.value)}
            placeholder={tr("Címkék vesszővel elválasztva (pl. finance, eu)", "Comma-separated tags (e.g. finance, eu)")}
          />
          <textarea
            className="sp-input"
            rows={3}
            value={memBody}
            onChange={(e) => setMemBody(e.target.value)}
            placeholder={tr("Markdown tartalom (titkos kulcsok automatikusan tiltva)…", "Markdown body (secrets blocked automatically)…")}
          />
          {memErr && (
            <div className="muted-sm" style={{ color: "#DC2626" }}>
              {memErr}
            </div>
          )}
          <div>
            <button type="submit" className="btn-sm primary" style={{ height: 36 }} disabled={savingMem}>
              <Plus size={14} />{" "}
              {supersedeTarget ? tr("Új verzió mentése", "Save New Version") : tr("Mentés", "Save Entry")}
            </button>
          </div>
        </form>

        <div className="sp-surface-card" style={{ gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              className="sp-input"
              style={{ height: 36, flex: "1 1 180px", minWidth: 0 }}
              value={memQuery}
              onChange={(e) => setMemQuery(e.target.value)}
              placeholder={tr("Keresés a memóriában…", "Search memory vault…")}
            />
            <select className="sp-input" style={{ height: 36 }} value={memScopeFilter} onChange={(e) => setMemScopeFilter(e.target.value)}>
              <option value="all">{tr("Minden hatókör", "All scopes")}</option>
              <option value="project">{tr("Projekt", "Project")}</option>
              <option value="team">{tr("Csapat", "Team")}</option>
              <option value="user">{tr("Felhasználó", "User")}</option>
            </select>
            <select className="sp-input" style={{ height: 36 }} value={memTrustFilter} onChange={(e) => setMemTrustFilter(e.target.value)}>
              <option value="all">{tr("Minden státusz", "All trust")}</option>
              <option value="unreviewed">{tr("Ellenőrizetlen", "Unreviewed")}</option>
              <option value="reviewed">{tr("Jóváhagyva", "Reviewed")}</option>
              <option value="rejected">{tr("Elutasítva", "Rejected")}</option>
            </select>
            <button type="button" className="btn-xs" style={{ height: 36 }} onClick={() => void loadMemories()}>
              <RefreshCw size={12} />
            </button>
          </div>

          {memories.length === 0 ? (
            <div className="muted-sm">{tr("Még nincs mentett memória bejegyzés.", "No memory entries yet.")}</div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {memories.map((m) => (
                <div
                  key={m.id}
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    border: "1px solid var(--border-subtle, #e5e7eb)",
                    borderLeft: `4px solid ${
                      m.trust === "reviewed" ? "#059669" : m.trust === "rejected" ? "#DC2626" : "#D97706"
                    }`,
                    display: "grid",
                    gap: 6,
                    opacity: m.status === "superseded" ? 0.72 : 1,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>{m.title}</strong>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <span className="pill-badge">{m.kind} · {m.scope}</span>
                      <span className={`pill-badge ${m.trust === "reviewed" ? "ok" : m.trust === "rejected" ? "danger" : ""}`}>
                        {m.trust}
                      </span>
                      {m.status === "superseded" && (
                        <span className="pill-badge">
                          <GitBranch size={11} /> {tr("Felülírva", "Superseded")}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="muted-sm" style={{ whiteSpace: "pre-wrap" }}>
                    {m.body_markdown}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <code className="dict-ref" style={{ fontSize: 11 }}>
                      {`${m.id} · sha256:${m.provenance.sha256.slice(0, 10)}`}
                    </code>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {m.trust === "unreviewed" && (
                        <>
                          <button type="button" className="btn-xs primary" onClick={() => void handleReviewMemory(m.id, "reviewed")}>
                            <CheckCircle2 size={12} /> {tr("Jóváhagyás", "Review OK")}
                          </button>
                          <button type="button" className="btn-xs danger" onClick={() => void handleReviewMemory(m.id, "rejected")}>
                            <XCircle size={12} /> {tr("Elutasít", "Reject")}
                          </button>
                        </>
                      )}
                      {m.status === "active" && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            setSupersedeTarget(m);
                            setMemTitle(`${m.title} (v2)`);
                            setMemBody(m.body_markdown);
                            setMemKind(m.kind);
                            setMemScope(m.scope);
                          }}
                        >
                          <GitBranch size={12} /> {tr("Új verzió", "Supersede")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="vault-list">
      <form className="sp-surface-card" style={{ gap: 10 }} onSubmit={handleSaveInstinct}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 13.5 }}>
            {tr("Projekt-izolált Ösztönök (Continuous Learning v2.1)", "Project-Scoped Instincts (Continuous Learning v2.1)")}
          </strong>
          <button
            type="button"
            className="btn-sm"
            style={{ height: 36 }}
            disabled={extracting}
            onClick={handleExtractInstincts}
          >
            <Sparkles size={13} />{" "}
            {extracting ? tr("Elemzés…", "Extracting…") : tr("Helyi minta-kivonás", "Extract Local Patterns")}
          </button>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="text"
            className="sp-input"
            style={{ height: 36, flex: "1 1 200px", minWidth: 0 }}
            value={instTrigger}
            onChange={(e) => setInstTrigger(e.target.value)}
            placeholder={tr("Mikor aktiválódjon (pl. számla mentésekor)", "Trigger (e.g. when saving invoices)")}
          />
          <select className="sp-input" style={{ height: 36, minWidth: 120 }} value={instDomain} onChange={(e) => setInstDomain(e.target.value)}>
            <option value="workflow">{tr("Munkafolyamat", "Workflow")}</option>
            <option value="security">{tr("Biztonság", "Security")}</option>
            <option value="compliance">{tr("Megfelelőség", "Compliance")}</option>
            <option value="files">{tr("Fájlok", "Files")}</option>
            <option value="communication">{tr("Kommunikáció", "Communication")}</option>
          </select>
          <input
            type="text"
            className="sp-input"
            style={{ height: 36, width: 130 }}
            value={instProjectId}
            onChange={(e) => setInstProjectId(e.target.value)}
            placeholder={tr("Projekt ID", "Project ID")}
          />
        </div>
        <input
          type="text"
          className="sp-input"
          style={{ height: 36 }}
          value={instAction}
          onChange={(e) => setInstAction(e.target.value)}
          placeholder={tr("Ajánlott művelet / irányelv…", "Guidance / action rule…")}
        />
        {instErr && (
          <div className="muted-sm" style={{ color: "#DC2626" }}>
            {instErr}
          </div>
        )}
        <div>
          <button type="submit" className="btn-sm primary" style={{ height: 36 }}>
            <Plus size={14} /> {tr("Ösztön hozzáadása", "Add Instinct")}
          </button>
        </div>
      </form>

      <div className="sp-surface-card" style={{ gap: 10 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select className="sp-input" style={{ height: 36 }} value={instScopeFilter} onChange={(e) => setInstScopeFilter(e.target.value)}>
            <option value="all">{tr("Minden hatókör", "All scopes")}</option>
            <option value="project">{tr("Csak projekt", "Project only")}</option>
            <option value="global">{tr("Globális", "Global")}</option>
          </select>
          <button type="button" className="btn-xs" style={{ height: 36 }} onClick={() => void loadInstincts()}>
            <RefreshCw size={12} />
          </button>
        </div>

        {instincts.length === 0 ? (
          <div className="muted-sm">
            {tr(
              "Még nincs rögzített ösztön. Kattints a „Helyi minta-kivonás” gombra vagy adj hozzá újat.",
              "No instincts recorded yet. Click 'Extract Local Patterns' or add one manually."
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {instincts.map((inst) => (
              <div
                key={inst.id}
                style={{
                  padding: 10,
                  borderRadius: 10,
                  border: "1px solid var(--border-subtle, #e5e7eb)",
                  borderLeft: `4px solid ${inst.promotion_ready ? "#059669" : inst.scope === "global" ? "#2563EB" : "#64748B"}`,
                  display: "grid",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 13 }}>{inst.trigger_pattern}</strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span className="pill-badge">{inst.domain}</span>
                    <span className={`pill-badge ${inst.scope === "global" ? "ok" : ""}`}>{inst.scope}</span>
                    {inst.promotion_ready && (
                      <span className="pill-badge ok">{tr("Előléptethető", "Promotion ready")}</span>
                    )}
                  </div>
                </div>
                <div className="muted-sm">{inst.action_guidance}</div>
                <div style={{ height: 6, borderRadius: 99, background: "var(--bg-muted, #f1f5f9)", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.round(inst.confidence * 100)}%`,
                      height: "100%",
                      background: inst.confidence >= 0.75 ? "#059669" : "#2563EB",
                    }}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="muted-sm">
                    {trf(
                      "Bizonyosság: {0}% · {1} találat · {2} projekt",
                      "Confidence: {0}% · {1} hits · {2} project(s)",
                      [Math.round(inst.confidence * 100), inst.evidence_count, Math.max(1, inst.seen_projects.length)]
                    )}
                  </span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() =>
                        void api.reinforceBrainInstinct(inst.id, true, instProjectId).then(() => loadInstincts())
                      }
                    >
                      <ThumbsUp size={12} /> +1
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() =>
                        void api.reinforceBrainInstinct(inst.id, false, instProjectId).then(() => loadInstincts())
                      }
                    >
                      <ThumbsDown size={12} /> -1
                    </button>
                    {inst.scope === "project" && (
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={() =>
                          void api.promoteBrainInstinct(inst.id, "global").then(() => {
                            onShowToast?.(tr("Ösztön globálissá léptetve", "Instinct promoted to global"));
                            void loadInstincts();
                          })
                        }
                      >
                        <ArrowUpRight size={12} /> {tr("Globálissá", "Promote Global")}
                      </button>
                    )}
                    {inst.status !== "promoted" && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() =>
                          void api.promoteBrainInstinct(inst.id, "skill").then(() => {
                            onShowToast?.(tr("Ösztön skill-lé alakítva", "Instinct evolved into skill"));
                            void loadInstincts();
                          })
                        }
                      >
                        <Sparkles size={12} /> {tr("Skill-lé", "To Skill")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-xs danger"
                      onClick={() => void api.deleteBrainInstinct(inst.id).then(() => loadInstincts())}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
