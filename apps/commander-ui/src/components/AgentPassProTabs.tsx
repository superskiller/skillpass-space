import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  Database,
  KeyRound,
  Play,
  Plus,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  AgentBlueprintDto,
  AgentDto,
  AgentMarketplaceItemDto,
  AgentProtocolDto,
  AgentSquadDto,
  AgentWorkflowDto,
  ProtocolActionDto,
  WorkflowStepDto,
} from "../types/api";

const PILLAR_FIELDS: Array<{
  key: keyof Pick<
    AgentBlueprintDto,
    | "files"
    | "folders"
    | "memory"
    | "graph"
    | "mcps"
    | "apis"
    | "tools"
    | "skills"
    | "guardrails"
    | "evals"
    | "orchestration"
    | "subagents"
  >;
  labelHu: string;
  labelEn: string;
  mktCat: string;
}> = [
  { key: "files", labelHu: "Fájlok", labelEn: "Files", mktCat: "files" },
  { key: "folders", labelHu: "Mappák", labelEn: "Folders", mktCat: "folders" },
  { key: "memory", labelHu: "Memória", labelEn: "Memory", mktCat: "memory" },
  { key: "graph", labelHu: "Graph", labelEn: "Graph", mktCat: "graph" },
  { key: "mcps", labelHu: "MCP-k", labelEn: "MCPs", mktCat: "mcps" },
  { key: "apis", labelHu: "API-k", labelEn: "APIs", mktCat: "apis" },
  { key: "tools", labelHu: "Determinisztikus Toolok", labelEn: "Deterministic Tools", mktCat: "tools" },
  { key: "skills", labelHu: "Skillek", labelEn: "Skills", mktCat: "skills" },
  { key: "guardrails", labelHu: "Guardrails", labelEn: "Guardrails", mktCat: "guardrails" },
  { key: "evals", labelHu: "Evalok", labelEn: "Evals", mktCat: "evals" },
  { key: "orchestration", labelHu: "Orkesztráció", labelEn: "Orchestration", mktCat: "orchestration" },
  { key: "subagents", labelHu: "Subagentek", labelEn: "Subagents", mktCat: "subagents" },
];

export const AgentProvidersPanel: React.FC<{
  onAgentConnected: (agent: AgentDto) => void;
  onShowToast: (msg: string) => void;
}> = ({ onAgentConnected, onShowToast }) => {
  const { tr } = useI18n();

  const [provider, setProvider] = useState("openrouter");
  const [modelName, setModelName] = useState("meta-llama/llama-3.3-70b-instruct:free");
  const [apiKey, setApiKey] = useState("");
  const [syncSpace, setSyncSpace] = useState(true);
  const [busy, setBusy] = useState(false);
  const [modelsList, setModelsList] = useState<string[]>([]);
  const [lastNote, setLastNote] = useState<string | null>(null);

  const presets = [
    {
      id: "openrouter",
      nameHu: "OpenRouter (:free + Router)",
      nameEn: "OpenRouter (:free + Router)",
      descHu: "Ingyenes :free LLM modellek + egyetlen API kulcs több 100 modellhez.",
      descEn: "Free :free LLM models + single API key for 100+ models.",
      defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
      color: "#7c3aed",
    },
    {
      id: "fal_ai",
      nameHu: "Fal.ai (Flux / Kling Videó / Whisper)",
      nameEn: "Fal.ai (Flux / Kling Video / Whisper)",
      descHu: "Kép-, videó- és hang-generáló felhő API bekötése az agentekhez.",
      descEn: "Connect image, video & audio generation cloud APIs for agents.",
      defaultModel: "fal-ai/flux/schnell",
      color: "#ec4899",
    },
    {
      id: "gemini_free",
      nameHu: "Google Gemini ingyenes keret",
      nameEn: "Google Gemini Free Tier",
      descHu: "Ingyenes Gemini Flash/Pro kvóta Vault-tárolt kulccsal.",
      descEn: "Free Gemini Flash/Pro quota with Vault-stored key.",
      defaultModel: "gemini-2.5-flash",
      color: "#2563eb",
    },
    {
      id: "groq_free",
      nameHu: "Groq ingyenes keret",
      nameEn: "Groq Free Tier",
      descHu: "Ultragyors ingyenes Llama / Qwen LPU inferencia.",
      descEn: "Ultra-fast free Llama / Qwen LPU inference.",
      defaultModel: "llama-3.3-70b-versatile",
      color: "#ea580c",
    },
    {
      id: "huggingface_free",
      nameHu: "HuggingFace Inference (ingyenes)",
      nameEn: "HuggingFace Inference (Free)",
      descHu: "Nyílt súlyú modellek ingyenes Serverless API-val.",
      descEn: "Open-weight models via free Serverless API.",
      defaultModel: "Qwen/Qwen2.5-72B-Instruct",
      color: "#ca8a04",
    },
  ];

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.connectAgentProvider({
        provider,
        model_name: modelName.trim(),
        api_key: apiKey.trim(),
        sync_vault_to_space: syncSpace,
      });
      onAgentConnected(res.agent);
      setModelsList(res.available_models);
      setLastNote(res.vault_note);
      setApiKey("");
      onShowToast(`${res.agent.name} — ${res.vault_note}`);
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="prj-subprojects-grid">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            className="prj-subproject-card"
            style={{
              textAlign: "left",
              cursor: "pointer",
              borderTop: `3px solid ${p.color}`,
              borderColor: provider === p.id ? "var(--brand)" : undefined,
            }}
            onClick={() => {
              setProvider(p.id);
              setModelName(p.defaultModel);
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{tr(p.nameHu, p.nameEn)}</strong>
              {provider === p.id && <Check size={14} color="var(--brand)" />}
            </div>
            <div className="muted-sm">{tr(p.descHu, p.descEn)}</div>
            <code style={{ fontSize: 11 }}>{p.defaultModel}</code>
          </button>
        ))}
      </div>

      <form className="drive-detail-card" onSubmit={handleConnect}>
        <h4 style={{ margin: "0 0 10px", display: "flex", alignItems: "center", gap: 6 }}>
          <KeyRound size={16} color="#2563eb" />
          <span>
            {tr(
              "Modell & API Kulcs bekötése Vaulton keresztül (SkillPass.space kompatibilis)",
              "Connect Provider & Free Models via Vault"
            )}
          </span>
        </h4>
        <div className="prj-datasheet-grid">
          <div className="task-modal-field">
            <label>{tr("Szolgáltató", "Provider")}</label>
            <select
              value={provider}
              onChange={(e) => {
                const next = e.target.value;
                setProvider(next);
                const p = presets.find((x) => x.id === next);
                if (p) setModelName(p.defaultModel);
              }}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {tr(p.nameHu, p.nameEn)}
                </option>
              ))}
            </select>
          </div>
          <div className="task-modal-field">
            <label>{tr("Alapértelmezett modell", "Model Name")}</label>
            <input
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder="meta-llama/llama-3.3-70b-instruct:free"
            />
          </div>
          <div className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
            <label>
              {tr(
                "API Kulcs (Vaultba mentve, SkillPass.space fiókkal szinkronizálható)",
                "API Key (stored encrypted in Vault)"
              )}
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                provider === "openrouter"
                  ? tr("sk-or-v1-... (opcionális :free modellekhez)", "sk-or-v1-... (optional for :free models)")
                  : provider === "fal_ai"
                    ? "fal_key_..."
                    : "API Key..."
              }
            />
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
          <label className="modal-check">
            <input
              type="checkbox"
              checked={syncSpace}
              onChange={(e) => setSyncSpace(e.target.checked)}
            />
            <Database size={13} />
            <span>
              {tr(
                "Titkosított Vault referencia engedélyezése SkillPass.space felülethez",
                "Allow encrypted Vault binding for SkillPass.space"
              )}
            </span>
          </label>
          <button type="submit" className="btn-primary" disabled={busy}>
            <Plus size={14} />{" "}
            {busy
              ? tr("Bekötés...", "Connecting...")
              : tr("Bekötés & Mentés Vaultba", "Connect & Save to Vault")}
          </button>
        </div>
        {lastNote && (
          <div className="muted-sm" style={{ marginTop: 8, color: "#10b981" }}>
            ✓ {lastNote}
          </div>
        )}
        {modelsList.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <div className="muted-sm" style={{ marginBottom: 6 }}>
              {tr("Elérhető ingyenes / router modellek (kattints a választáshoz):", "Available models:")}
            </div>
            <div className="prj-preset-chips">
              {modelsList.map((mid) => (
                <button
                  key={mid}
                  type="button"
                  className={`prj-preset-chip ${modelName === mid ? "active" : ""}`}
                  onClick={() => setModelName(mid)}
                >
                  <span>{mid}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </div>
  );
};

export const AgentStudioPanel: React.FC<{
  agents: AgentDto[];
  onShowToast: (msg: string) => void;
}> = ({ agents, onShowToast }) => {
  const { tr } = useI18n();

  const [selectedAgentId, setSelectedAgentId] = useState(agents[0]?.id || "agt_codex");
  const [bp, setBp] = useState<AgentBlueprintDto | null>(null);
  const [mktCat, setMktCat] = useState("all");
  const [mktQuery, setMktQuery] = useState("");
  const [mktItems, setMktItems] = useState<AgentMarketplaceItemDto[]>([]);
  const [saving, setSaving] = useState(false);

  const loadBlueprint = useCallback(async (aid: string) => {
    try {
      const data = await api.getAgentBlueprint(aid);
      setBp(data);
    } catch (e) {
      onShowToast(String(e));
    }
  }, [onShowToast]);

  const loadMarketplace = useCallback(async (cat: string, q: string) => {
    try {
      setMktItems(await api.searchAgentMarketplace(cat, q));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (selectedAgentId) void loadBlueprint(selectedAgentId);
  }, [selectedAgentId, loadBlueprint]);

  useEffect(() => {
    void loadMarketplace(mktCat, mktQuery);
  }, [mktCat, mktQuery, loadMarketplace]);

  const addMarketplaceItemToBlueprint = (item: AgentMarketplaceItemDto) => {
    if (!bp) return;
    if (item.category === "prompts") {
      setBp({ ...bp, persona: item.name, system_prompt: item.spec_value });
      return;
    }
    if (item.category === "human_loop") {
      setBp({ ...bp, human_loop_mode: item.spec_value });
      return;
    }
    const pillar = PILLAR_FIELDS.find((p) => p.mktCat === item.category);
    if (!pillar) return;
    const cur = bp[pillar.key];
    if (!cur.includes(item.spec_value)) {
      setBp({ ...bp, [pillar.key]: [...cur, item.spec_value] });
    }
  };

  const handleSave = async () => {
    if (!bp) return;
    setSaving(true);
    try {
      const saved = await api.saveAgentBlueprint(bp.agent_id, bp);
      setBp(saved);
      onShowToast(tr("Agent Studio konfiguráció elmentve.", "Agent blueprint saved."));
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="agent-studio-split">
      {/* Left: 12-Pillar Agent Builder */}
      <div className="drive-detail-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Wrench size={17} color="#2563eb" />
            <strong>{tr("Agent Studio (12 pillér)", "Agent Studio (12 Pillars)")}</strong>
            <select
              className="lang-select"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className="btn-primary" onClick={handleSave} disabled={saving || !bp}>
            <Save size={13} /> {tr("Studio mentése", "Save Blueprint")}
          </button>
        </div>

        {bp && (
          <>
            {/* Visual Interactive Agent Anatomy Diagram */}
            <div className="agent-anatomy-board">
              <button
                type="button"
                className={`anatomy-node ${mktCat === "files" || mktCat === "memory" || mktCat === "graph" ? "active" : ""}`}
                onClick={() => setMktCat("memory")}
              >
                <strong>📂 {tr("Kontextus & Tudás", "Context & Knowledge")}</strong>
                <div className="muted-sm">
                  {bp.files.length} {tr("fájl", "files")} · {bp.folders.length} {tr("mappa", "folders")} · {bp.memory.length} {tr("memória", "memory")} · {bp.graph.length} {tr("gráf", "graph")}
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className={`anatomy-node brain ${mktCat === "prompts" ? "active" : ""}`}
                onClick={() => setMktCat("prompts")}
              >
                <strong>🧠 {tr("Agy & Személyiség", "Brain & Persona")}</strong>
                <div className="muted-sm">
                  {bp.persona || tr("Nincs persona megadva", "No persona set")}
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className={`anatomy-node ${mktCat === "mcps" || mktCat === "tools" || mktCat === "skills" ? "active" : ""}`}
                onClick={() => setMktCat("mcps")}
              >
                <strong>🔧 {tr("Képességek", "Capabilities")}</strong>
                <div className="muted-sm">
                  {bp.mcps.length} MCP · {bp.apis.length} API · {bp.tools.length} Tool · {bp.skills.length} Skill
                </div>
              </button>
              <span className="agent-flow-arrow">→</span>
              <button
                type="button"
                className={`anatomy-node ${mktCat === "guardrails" || mktCat === "evals" || mktCat === "human_loop" ? "active" : ""}`}
                onClick={() => setMktCat("guardrails")}
              >
                <strong>🛡️ {tr("Védelem & Human Loop", "Guardrails & Human Loop")}</strong>
                <div className="muted-sm">
                  {bp.guardrails.length} guardrail · {bp.evals.length} eval · {bp.human_loop_mode}
                </div>
              </button>
            </div>

            <div className="prj-datasheet-grid">
              <div className="task-modal-field">
                <label>{tr("Személyiség / Szerep (Persona)", "Persona")}</label>
                <input
                  value={bp.persona}
                  onChange={(e) => setBp({ ...bp, persona: e.target.value })}
                  placeholder={tr("Pl. Precíz Senior Architect", "e.g. Precise Senior Architect")}
                />
              </div>
              <div className="task-modal-field">
                <label>{tr("Emberi felügyelet (Human-in/on-the-Loop)", "Human Loop")}</label>
                <select
                  value={bp.human_loop_mode}
                  onChange={(e) => setBp({ ...bp, human_loop_mode: e.target.value })}
                >
                  <option value="in_the_loop">{tr("Ember a hurokban", "Human-in-the-Loop")} ({tr("Jóváhagyás lépésenként", "Step approval")})</option>
                  <option value="on_the_loop">{tr("Felügyelt autonómia", "Human-on-the-Loop")} ({tr("Eszkaláció hibánál", "Escalate on exception")})</option>
                  <option value="autonomous">{tr("Teljesen autonóm", "Autonomous")}</option>
                </select>
              </div>
              <div className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
                <label>{tr("Rendszer prompt", "System Prompt")}</label>
                <textarea
                  rows={2}
                  value={bp.system_prompt}
                  onChange={(e) => setBp({ ...bp, system_prompt: e.target.value })}
                  placeholder={tr("Agent alaputasítás és stílus...", "System prompt...")}
                />
              </div>
              <div className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
                <label>{tr("Emberi eszkalációs szabály", "Human Escalation Rule")}</label>
                <input
                  value={bp.escalation_rule}
                  onChange={(e) => setBp({ ...bp, escalation_rule: e.target.value })}
                />
              </div>
            </div>

            <div className="studio-pillars-grid">
              {PILLAR_FIELDS.map((p) => {
                const list = bp[p.key];
                return (
                  <div key={p.key} className="studio-pillar-box">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                      <strong style={{ fontSize: 12 }}>{tr(p.labelHu, p.labelEn)}</strong>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setMktCat(p.mktCat)}
                        title={tr("Szűrés Marketplace-ben", "Find in Marketplace")}
                      >
                        <Search size={10} /> {tr("Marketplace", "Marketplace")}
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {list.length === 0 ? (
                        <span className="muted-sm">{tr("Nincs elem — válassz jobbra!", "Empty — pick on the right")}</span>
                      ) : (
                        list.map((val) => (
                          <span key={val} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                            {val}
                            <button
                              type="button"
                              className="icon-btn"
                              onClick={() =>
                                setBp({ ...bp, [p.key]: list.filter((x) => x !== val) })
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Right: Live Searchable Marketplace */}
      <div className="drive-detail-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <strong style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Sparkles size={15} color="#7c3aed" /> {tr("Agent Marketplace", "Agent Marketplace")}
          </strong>
          <span className="pill-badge">{mktItems.length}</span>
        </div>
        <div className="superapp-search">
          <Search size={13} />
          <input
            value={mktQuery}
            onChange={(e) => setMktQuery(e.target.value)}
            placeholder={tr("Skill, MCP, tool, guardrail, eval...", "Search marketplace...")}
          />
        </div>
        <select
          className="lang-select"
          value={mktCat}
          onChange={(e) => setMktCat(e.target.value)}
        >
          <option value="all">{tr("Minden kategória", "All Categories")}</option>
          {PILLAR_FIELDS.map((p) => (
            <option key={p.mktCat} value={p.mktCat}>
              {tr(p.labelHu, p.labelEn)}
            </option>
          ))}
          <option value="prompts">{tr("System Promptok", "System Prompts")}</option>
          <option value="human_loop">{tr("Human Loop szabályok", "Human Loop")}</option>
        </select>

        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 520, overflowY: "auto" }}>
          {mktItems.map((it) => (
            <div key={it.id} className="mkt-item-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <strong style={{ fontSize: 12.5 }}>{it.name}</strong>
                <span className="pill-badge">{it.category}</span>
              </div>
              <div className="muted-sm">{it.description}</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginTop: 4 }}>
                <code style={{ fontSize: 10.5 }} className="truncate">
                  {it.spec_value}
                </code>
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() => addMarketplaceItemToBlueprint(it)}
                >
                  <Plus size={11} /> {tr("Hozzáad", "Add")}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const AgentSquadsPanel: React.FC<{
  agents: AgentDto[];
  onShowToast: (msg: string) => void;
}> = ({ agents, onShowToast }) => {
  const { tr, trf } = useI18n();

  const [squads, setSquads] = useState<AgentSquadDto[]>([]);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [leaderId, setLeaderId] = useState(agents[0]?.id || "");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [strategy, setStrategy] = useState("supervisor");
  const [sharedMemory, setSharedMemory] = useState("");
  const [dispatchPrompts, setDispatchPrompts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setSquads(await api.listAgentSquads());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <form
        className="drive-detail-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const saved = await api.upsertAgentSquad({
            name: name.trim(),
            description: desc.trim(),
            leader_agent_id: leaderId,
            member_agent_ids: memberIds,
            strategy,
            shared_memory: sharedMemory.trim(),
          });
          setSquads((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
          setName("");
          setDesc("");
          setMemberIds([]);
          onShowToast(trf("Squad létrehozva: {0}", "Squad saved: {0}", [saved.name]));
        }}
      >
        <h4 style={{ margin: "0 0 10px", display: "flex", alignItems: "center", gap: 6 }}>
          <Users size={16} color="#2563eb" />
          <span>{tr("Új Agent Squad (Csapat összeállítása)", "Assemble Agent Squad")}</span>
        </h4>
        <div className="prj-datasheet-grid">
          <div className="task-modal-field">
            <label>{tr("Squad neve*", "Squad Name*")}</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("Pl. Fullstack Dev & Security Squad", "e.g. Fullstack Dev & Security Squad")}
            />
          </div>
          <div className="task-modal-field">
            <label>{tr("Vezető Agent (Orchestrator)", "Leader Agent")}</label>
            <select value={leaderId} onChange={(e) => setLeaderId(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="task-modal-field">
            <label>{tr("Együttműködési stratégia", "Coordination Strategy")}</label>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
              <option value="supervisor">{tr("Felügyelő", "Supervisor")} ({tr("Vezető koordinál", "Leader delegates")})</option>
              <option value="sequential">{tr("Sorozatos", "Sequential")} ({tr("Lépcsőzetes lánc", "Pipeline")})</option>
              <option value="parallel">{tr("Párhuzamos", "Parallel")} ({tr("Párhuzamos elemzés", "Fan-out")})</option>
              <option value="debate">{tr("Vita", "Debate")} ({tr("Keresztellenőrzés", "Peer review")})</option>
            </select>
          </div>
          <div className="task-modal-field">
            <label>{tr("Megosztott memória / Kontextus", "Shared Memory")}</label>
            <input
              value={sharedMemory}
              onChange={(e) => setSharedMemory(e.target.value)}
              placeholder={tr("Közös célok, szabályok...", "Shared context...")}
            />
          </div>
        </div>
        <div style={{ marginTop: 10 }}>
          <div className="muted-sm" style={{ marginBottom: 6 }}>
            {tr("Csapattagok kiválasztása:", "Select Squad Members:")}
          </div>
          <div className="prj-preset-chips">
            {agents.map((a) => {
              const selected = memberIds.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  className={`prj-preset-chip ${selected ? "active" : ""}`}
                  onClick={() =>
                    setMemberIds((prev) =>
                      selected ? prev.filter((x) => x !== a.id) : [...prev, a.id]
                    )
                  }
                >
                  <Bot size={12} />
                  <span>{a.name}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
          <button type="submit" className="btn-primary">
            <Plus size={14} /> {tr("Squad mentése", "Save Squad")}
          </button>
        </div>
      </form>

      <div className="prj-subprojects-grid">
        {squads.map((sq) => {
          const leaderName =
            agents.find((a) => a.id === sq.leader_agent_id)?.name || sq.leader_agent_id || "Supervisor";
          return (
            <div key={sq.id} className="prj-subproject-card squad-org-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>{sq.name}</strong>
                <span className="pill-badge">{sq.strategy}</span>
              </div>
              <div className="squad-org-visual">
                <div className="squad-node leader">👑 {leaderName}</div>
                <span className="muted-sm">↓ {tr("koordinálja", "coordinates")}</span>
                <div className="squad-members-row">
                  {sq.member_agent_ids.length === 0 ? (
                    <span className="muted-sm">{tr("Önálló vezető", "Solo leader")}</span>
                  ) : (
                    sq.member_agent_ids.map((mid) => (
                      <span key={mid} className="squad-node member">
                        🤖 {agents.find((a) => a.id === mid)?.name || mid}
                      </span>
                    ))
                  )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
              <input
                value={dispatchPrompts[sq.id] || ""}
                onChange={(e) =>
                  setDispatchPrompts((prev) => ({ ...prev, [sq.id]: e.target.value }))
                }
                placeholder={tr("Feladat a squadnak...", "Prompt for squad...")}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn-sm primary"
                onClick={async () => {
                  const p = (dispatchPrompts[sq.id] || "").trim();
                  if (!p) return;
                  await api.dispatchAgentSquad(sq.id, { prompt: p });
                  setDispatchPrompts((prev) => ({ ...prev, [sq.id]: "" }));
                  onShowToast(trf("Squad elindítva: {0}", "Dispatched {0}", [sq.name]));
                }}
              >
                <Send size={12} />
              </button>
              <button
                type="button"
                className="btn-sm danger"
                onClick={async () => {
                  await api.deleteAgentSquad(sq.id);
                  setSquads((prev) => prev.filter((x) => x.id !== sq.id));
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
};

export const AgentWorkflowsProtocolsPanel: React.FC<{
  onShowToast: (msg: string) => void;
}> = ({ onShowToast }) => {
  const { tr, trf } = useI18n();

  const [workflows, setWorkflows] = useState<AgentWorkflowDto[]>([]);
  const [protocols, setProtocols] = useState<AgentProtocolDto[]>([]);

  const [wfName, setWfName] = useState("");
  const [wfSteps, setWfSteps] = useState<WorkflowStepDto[]>(() => [
    { id: "s1", name: tr("Kutatás & Tervezés", "Research & Planning"), kind: "agent", target_id: "agt_codex", instruction: "", on_fail: "retry" },
    { id: "s2", name: tr("Emberi jóváhagyás", "Human Approval"), kind: "human_gate", target_id: "", instruction: "", on_fail: "escalate" },
  ]);

  const [prtName, setPrtName] = useState("");
  const [prtTrigger, setPrtTrigger] = useState("on_guardrail_trip");
  const [prtSeverity, setPrtSeverity] = useState("high");
  const [prtActionKind, setPrtActionKind] = useState("escalate_human");
  const [prtActionTarget, setPrtActionTarget] = useState("owner");

  useEffect(() => {
    void api.listAgentWorkflows().then(setWorkflows);
    void api.listAgentProtocols().then(setProtocols);
  }, []);

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14 }}>
      {/* Workflows */}
      <div className="drive-detail-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h4 style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
          <Workflow size={16} color="#2563eb" />
          <span>{tr("Agent Workflowk (Hogyan dolgoznak)", "Agent Workflows")}</span>
        </h4>
        <form
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!wfName.trim()) return;
            const saved = await api.upsertAgentWorkflow({
              name: wfName.trim(),
              steps: wfSteps,
            });
            setWorkflows((prev) => [saved, ...prev]);
            setWfName("");
            onShowToast(trf("Workflow mentve: {0}", "Workflow saved: {0}", [saved.name]));
          }}
        >
          <input
            required
            value={wfName}
            onChange={(e) => setWfName(e.target.value)}
            placeholder={tr("Workflow neve (pl. PR Audit & Release)", "Workflow name (e.g. PR Audit & Release)")}
          />
          {wfSteps.map((s, idx) => (
            <div key={s.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className="pill-badge">{idx + 1}</span>
              <input
                value={s.name}
                onChange={(e) =>
                  setWfSteps((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                  )
                }
                style={{ flex: 1 }}
              />
              <select
                value={s.kind}
                onChange={(e) =>
                  setWfSteps((prev) =>
                    prev.map((x, i) => (i === idx ? { ...x, kind: e.target.value } : x))
                  )
                }
              >
                <option value="agent">{tr("Ügynök", "Agent")}</option>
                <option value="tool">{tr("Eszköz", "Tool")}</option>
                <option value="human_gate">{tr("Emberi jóváhagyás", "Human Gate")}</option>
                <option value="parallel">{tr("Párhuzamos", "Parallel")}</option>
              </select>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setWfSteps((prev) => prev.filter((_, i) => i !== idx))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() =>
                setWfSteps((prev) => [
                  ...prev,
                  {
                    id: `s_${Date.now()}`,
                    name: trf("Lépés {0}", "Step {0}", [prev.length + 1]),
                    kind: "agent",
                    target_id: "",
                    instruction: "",
                    on_fail: "escalate",
                  },
                ])
              }
            >
              <Plus size={12} /> {tr("Lépés", "Step")}
            </button>
            <button type="submit" className="btn-primary">
              <Save size={12} /> {tr("Workflow mentése", "Save")}
            </button>
          </div>
        </form>

        {workflows.map((wf) => (
          <div key={wf.id} className="mkt-item-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <strong>{wf.name}</strong>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={async () => {
                    const upd = await api.runAgentWorkflow(wf.id);
                    setWorkflows((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                    onShowToast(trf("Workflow lefutott (+TalkPass): {0}", "Ran {0}", [wf.name]));
                  }}
                >
                  <Play size={10} /> {tr("Futtatás", "Run")}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={async () => {
                    await api.deleteAgentWorkflow(wf.id);
                    setWorkflows((prev) => prev.filter((x) => x.id !== wf.id));
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
        <div className="wf-pipeline">
              {wf.steps.map((s, si) => (
                <React.Fragment key={s.id}>
                  <span className="wf-step-pill">
                    <b>{si + 1}.</b> {s.name} <em>({s.kind})</em>
                  </span>
                  {si < wf.steps.length - 1 && <span className="agent-flow-arrow">→</span>}
                </React.Fragment>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Incident Protocols */}
      <div className="drive-detail-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <h4 style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
          <ShieldAlert size={16} color="#dc2626" />
          <span>{tr("Protokollok (Ha valami történik)", "Incident Protocols")}</span>
        </h4>
        <form
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!prtName.trim()) return;
            const actions: ProtocolActionDto[] = [
              { kind: prtActionKind, target: prtActionTarget.trim(), params: "" },
            ];
            const saved = await api.upsertAgentProtocol({
              name: prtName.trim(),
              event_trigger: prtTrigger,
              severity: prtSeverity,
              actions,
            });
            setProtocols((prev) => [saved, ...prev]);
            setPrtName("");
            onShowToast(trf("Protokoll aktiválva: {0}", "Protocol saved: {0}", [saved.name]));
          }}
        >
          <input
            required
            value={prtName}
            onChange={(e) => setPrtName(e.target.value)}
            placeholder={tr("Protokoll neve (pl. Guardrail Riasztás)", "Protocol name")}
          />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <select value={prtTrigger} onChange={(e) => setPrtTrigger(e.target.value)} style={{ flex: 1 }}>
              <option value="on_error">{tr("Ha hiba történik (on_error)", "On Error")}</option>
              <option value="on_guardrail_trip">{tr("Ha guardrail sérül", "On Guardrail Trip")}</option>
              <option value="on_eval_fail">{tr("Ha eval elbukik", "On Eval Fail")}</option>
              <option value="on_timeout">{tr("Ha időtúllépés történik", "On Timeout")}</option>
              <option value="on_cost_limit">{tr("Ha költségkorlátot ér el", "On Cost Limit")}</option>
            </select>
            <select value={prtSeverity} onChange={(e) => setPrtSeverity(e.target.value)}>
              <option value="low">{tr("Alacsony", "Low")}</option>
              <option value="medium">{tr("Közepes", "Medium")}</option>
              <option value="high">{tr("Magas", "High")}</option>
              <option value="critical">{tr("Kritikus", "Critical")}</option>
            </select>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <select value={prtActionKind} onChange={(e) => setPrtActionKind(e.target.value)} style={{ flex: 1 }}>
              <option value="escalate_human">{tr("Eszkalálás embernek (HITL)", "Escalate to Human")}</option>
              <option value="pause_agent">{tr("Agent azonnali megállítása", "Pause Agent")}</option>
              <option value="notify_talkpass">{tr("TalkPass riasztás küldése", "Notify TalkPass")}</option>
              <option value="fallback_model">{tr("Átváltás fallback modellre", "Fallback Model")}</option>
              <option value="create_ticket">{tr("TicketsPass incidens nyitása", "Create Ticket")}</option>
            </select>
            <input
              value={prtActionTarget}
              onChange={(e) => setPrtActionTarget(e.target.value)}
              placeholder={tr("Címzett / Paraméter", "Target")}
              style={{ width: 130 }}
            />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="btn-primary">
              <AlertTriangle size={12} /> {tr("Protokoll mentése", "Save Protocol")}
            </button>
          </div>
        </form>

        {protocols.map((p) => (
          <div key={p.id} className="mkt-item-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <strong>{p.name}</strong>
              <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <span className="pill-badge">{p.severity}</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={async () => {
                    await api.deleteAgentProtocol(p.id);
                    setProtocols((prev) => prev.filter((x) => x.id !== p.id));
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            <div className="wf-pipeline">
              <span className="wf-step-pill trigger">⚡ {p.event_trigger}</span>
              <span className="agent-flow-arrow">→</span>
              {p.actions.map((a, idx) => (
                <span key={idx} className="wf-step-pill action">
                  🛡️ {a.kind}({a.target || "auto"})
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
