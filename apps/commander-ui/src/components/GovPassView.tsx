import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileBadge2,
  FileCheck2,
  Layers,
  Plus,
  RefreshCw,
  Scale,
  Shield,
} from "lucide-react";
import { api, type GovConnectorStatusDto } from "../api/client";
import {
  govApi,
  type GovAgentPassportDto,
  type GovAiSystemDto,
  type GovControlDto,
  type GovEvidenceDto,
  type GovOverviewDto,
  type GovStageGateDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { MinimalToggleSwitch } from "./AdvancedDisclosure";
import { KitCard, KitEmptyState, KitTruncate } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge, GovTagBar } from "./GovSharedWidgets";
import { ModuleSkeleton } from "./ModuleSkeleton";

type GovTab = "overview" | "inventory" | "passports" | "controls" | "gates" | "missions";

const U27_PACK_NAMES: Record<number, { hu: string; en: string }> = {
  1: { hu: "Irányítás & Felelősök Csomag", en: "Governance & Owners Pack" },
  2: { hu: "Leltár & Passport Csomag", en: "Inventory & Passport Pack" },
  3: { hu: "Adat & Modell Csomag", en: "Data & Model Pack" },
  4: { hu: "Biztonság & Futásidő Csomag", en: "Security & Runtime Pack" },
  5: { hu: "Teszt, Üzemeltetés & Incidens Csomag", en: "Test, Ops & Incident Pack" },
};

export function GovPassView({
  onOpenLegalPass,
  onOpenIsoPass,
  onOpenNisPass,
  onOpenPrivacyPass,
  onOpenControlTower,
  onShowToast,
}: {
  isMobile?: boolean;
  onOpenLegalPass?: () => void;
  onOpenIsoPass?: () => void;
  onOpenNisPass?: () => void;
  onOpenPrivacyPass?: () => void;
  onOpenControlTower?: () => void;
  onShowToast?: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<GovTab>("overview");
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<GovOverviewDto | null>(() =>
    readViewCache<GovOverviewDto>("govpass_overview_v1")
  );
  const [systems, setSystems] = useState<GovAiSystemDto[]>([]);
  const [passports, setPassports] = useState<GovAgentPassportDto[]>([]);
  const [controls, setControls] = useState<GovControlDto[]>([]);
  const [gates, setGates] = useState<GovStageGateDto[]>([]);
  const [evidence, setEvidence] = useState<GovEvidenceDto[]>([]);
  const [newSysName, setNewSysName] = useState("");
  const [newSysCode, setNewSysCode] = useState("");
  const [newSysA, setNewSysA] = useState("A1");
  const [newSysCat, setNewSysCat] = useState("transparency_art50");
  const [hasMailbox, setHasMailbox] = useState(false);
  const [controlFilter, setControlFilter] = useState<"all" | "u27" | "degraded">("u27");
  const [search, setSearch] = useState("");
  const [connStatus, setConnStatus] = useState<GovConnectorStatusDto | null>(null);

  useEffect(() => {
    void api.getGovConnectorStatus().then(setConnStatus).catch(() => {});
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, sy, pa, co, ga, ev] = await Promise.all([
        govApi.overview(),
        govApi.systems(),
        govApi.passports(),
        govApi.controls(),
        govApi.gates(),
        govApi.evidence(),
      ]);
      setOverview(ov);
      writeViewCache("govpass_overview_v1", ov);
      setSystems(sy.items);
      setPassports(pa.items);
      setControls(co.items);
      setGates(ga.items);
      setEvidence(ev.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredControls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return controls.filter((c) => {
      if (controlFilter === "u27" && !c.is_u27) return false;
      if (controlFilter === "degraded" && c.effectiveness_status !== "DEGRADED") return false;
      if (q && !`${c.control_code} ${c.title} ${c.family}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [controls, controlFilter, search]);

  const handleCreateSystem = async () => {
    if (!newSysName.trim() || !newSysCode.trim()) return;
    try {
      await govApi.createSystem({
        system_code: newSysCode.trim(),
        system_name: newSysName.trim(),
        a_level: newSysA,
        ai_act_category: newSysCat,
        lifecycle_status: "SANDBOX_READONLY",
        enforcement_mode: "OBSERVE_ONLY",
        r_level: "R0",
        d_eff: "D1",
        p_eff: hasMailbox ? "P4" : "P1",
        has_email_mailbox: hasMailbox,
      });
      setNewSysName("");
      setNewSysCode("");
      setHasMailbox(false);
      onShowToast?.(tr("AI rendszer felvéve (SANDBOX_READONLY).", "AI system registered (SANDBOX_READONLY)."));
      await loadAll();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreatePassport = async (sys: GovAiSystemDto) => {
    try {
      const res = await govApi.createPassportDraft({
        system_id: sys.system_id,
        passport_version: "1.0.0",
        p1_human: { owner: sys.business_owner_id || "owner" },
        p2_prompt_goal: { intended_purpose: sys.intended_purpose || sys.system_name },
        p3_context_data_memory: { d_eff: sys.d_eff, p_eff: sys.p_eff },
        p4_skills: { list: [] },
        p5_tools_mcp: { reversibility_max: sys.reversibility_max },
        p6_orchestration: { max_iterations: 8 },
        p7_governance: { ap_profile: sys.ap_profile },
      });
      await govApi.publishPassport(res.item.passport_id, "signpass-local-v1");
      onShowToast?.(tr("7-pilléres Passport publikálva és zárolva!", "7-pillar Passport published and locked!"));
      await loadAll();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  };

  if (loading && !overview) {
    return (
      <div className="superapp-view" style={{ padding: "20px 24px 96px 24px" }}>
        <ModuleSkeleton />
      </div>
    );
  }

  return (
    <div className="superapp-view" style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%", overflow: "hidden" }}>
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "20px 88px 96px 24px" }}>
        {connStatus && !connStatus.govpass_connected && (
          <div
            className="muted-sm"
            style={{
              marginBottom: 10,
              padding: "8px 12px",
              borderRadius: 10,
              border: "1px solid rgba(245,158,11,0.45)",
              background: "rgba(245,158,11,0.08)",
              fontSize: 12,
            }}
          >
            {connStatus.fail_mode === "strict_lock"
              ? tr(
                  "GovernanceConnector: Strict Lock aktív (400 ms fail-closed, L-MOD-2). A GovPass társalkalmazás jelenleg nem elérhető.",
                  "GovernanceConnector: Strict Lock active (400 ms fail-closed, L-MOD-2). GovPass companion is currently unreachable."
                )
              : tr(
                  "GovernanceConnector: Alap biztonsági szint (Base Safety Floor) aktív — Art. 50, A5 és P3/P4 védelem GovPass társalkalmazás nélkül is működik (L-MOD-2).",
                  "GovernanceConnector: Base Safety Floor active — Art. 50, A5, and P3/P4 protections remain active without GovPass companion (L-MOD-2)."
                )}
          </div>
        )}
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <AppIconBadge appId="govpass" size="lg" />
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{"GovPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "AGENT-GOV 360 v4.1 · AI-leltár, Corporate Agent Passport & 72 kontroll",
                  "AGENT-GOV 360 v4.1 · AI Inventory, Corporate Agent Passport & 72 Controls"
                )}
              </div>
            </div>
          </div>
          <div className="sp-toolbar-wrap" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {onOpenLegalPass && (
              <button className="btn-sm" onClick={onOpenLegalPass} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Scale size={14} /> {tr("LegalPass Kisokos", "LegalPass Guide")}
              </button>
            )}
            {onOpenIsoPass && (
              <button className="btn-sm" onClick={onOpenIsoPass}>{"ISOPass"}</button>
            )}
            {onOpenNisPass && (
              <button className="btn-sm" onClick={onOpenNisPass}>{"NISPass"}</button>
            )}
            {onOpenPrivacyPass && (
              <button className="btn-sm" onClick={onOpenPrivacyPass}>{"PrivacyPass"}</button>
            )}
            {onOpenControlTower && (
              <button className="btn-sm" onClick={onOpenControlTower}>{"Control Tower"}</button>
            )}
            <button className="btn-sm primary" onClick={() => void loadAll()} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <RefreshCw size={14} /> {tr("Frissítés", "Refresh")}
            </button>
          </div>
        </div>
        <div
          className="sp-observe-only-banner"
          style={{
            marginBottom: 12,
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px solid var(--border)",
            borderLeft: overview?.runtime_enforcement_ready ? "3px solid #2563eb" : "3px solid #d97706",
            background: "var(--panel)",
            fontSize: 12,
            color: "var(--text)",
          }}
        >
          {overview?.runtime_enforcement_ready
            ? tr(
                "11-lépéses Fail-Closed Runtime Harness & 9-hatókörű Kill Switch kész — a régi/nem regisztrált agentek OBSERVE_ONLY módban maradnak, az ENFORCED jelölésű rendszerek futásidőben védettek.",
                "11-step Fail-Closed Runtime Harness & 9-scope Kill Switch active — legacy/unregistered agents stay OBSERVE_ONLY while ENFORCED systems are blocked at runtime."
              )
            : tr(
                "Nyilvántartási / audit mód (OBSERVE_ONLY) — még nem blokkol futásidőben minden agent-indítást.",
                "Registry / audit mode (OBSERVE_ONLY) — does not yet enforce runtime blocking on all agent launches."
              )}
        </div>

        <GovLegalDisclaimerBanner warning={overview?.encryption.residual_risk_warning || undefined} />

        {/* Tabs */}
        <div className="seg-group" style={{ marginBottom: 14, flexWrap: "wrap" }}>
          {(
            [
              ["overview", tr("Áttekintés & U27", "Overview & U27")],
              ["inventory", tr("AI-leltár & R-D-P-A", "Inventory & R-D-P-A")],
              ["passports", tr("Passport (7 pillér)", "Passport (7 pillars)")],
              ["controls", tr("72 Kontroll", "72 Controls")],
              ["gates", tr("Kapuk (G0–G7)", "Gates (G0–G7)")],
              ["missions", tr("M1–M7 & 78 küldetés", "M1–M7 & 78 missions")],
            ] as Array<[GovTab, string]>
          ).map(([id, label]) => (
            <button key={id} className={`btn-sm ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {/* OVERVIEW */}
        {tab === "overview" && overview && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
              <KitCard accentColor="#2563eb">
                <div style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{tr("U27 KKV-minimum", "U27 SME Minimum")}</div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                  {overview.u27_verified} / {overview.u27_total}
                </div>
                <div style={{ marginTop: 6 }}><GovStatusBadge status={overview.u27_verified === overview.u27_total ? "PASS" : "UNVERIFIED"} /></div>
              </KitCard>
              <KitCard accentColor="#059669">
                <div style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{tr("Aktív Passportok", "Active Passports")}</div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                  {overview.passports_active} / {overview.passports_total}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{tr("AI-rendszerek:", "AI systems:")} {overview.systems_count}</div>
              </KitCard>
              <KitCard accentColor={overview.controls_degraded > 0 ? "#d97706" : "#64748b"}>
                <div style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{tr("Bizonyíték lefedettség", "Evidence Coverage")}</div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>
                  {overview.controls_verified} / {overview.controls_total}
                </div>
                <div style={{ marginTop: 6 }}><GovStatusBadge status={overview.controls_degraded > 0 ? "DEGRADED" : overview.controls_verified > 0 ? "PASS" : "NO_DATA"} /></div>
              </KitCard>
              <KitCard accentColor="#dc2626">
                <div style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>{tr("AI Red Bin karantén", "AI Red Bin Quarantine")}</div>
                <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{overview.open_red_bin_count}</div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{tr("allow_training_use = 0", "allow_training_use = 0")}</div>
              </KitCard>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
              {[1, 2, 3, 4, 5].map((pack) => {
                const packControls = controls.filter((c) => c.u27_pack === pack);
                const passCnt = packControls.filter((c) => c.effectiveness_status === "PASS").length;
                const { hu, en } = U27_PACK_NAMES[pack];
                return (
                  <KitCard key={pack} accentColor="#4f46e5">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <strong style={{ fontSize: 12.5 }}>{tr(hu, en)}</strong>
                      <GovStatusBadge status={passCnt === packControls.length && packControls.length > 0 ? "PASS" : "UNVERIFIED"} />
                    </div>
                    <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6 }}>
                      {passCnt} / {packControls.length} {tr("ellenőrizve", "verified")}
                    </div>
                  </KitCard>
                );
              })}
            </div>

            <KitCard accentColor="#0284c7">
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                {tr("EU és magyar jogi időállapot (2026-12-26)", "EU & Hungarian Regulatory Status (2026-12-26)")}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {overview.compliance_requirements.map((r) => (
                  <div key={r.req_id} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {r.framework} · {r.article_ref} — <KitTruncate text={r.title} />
                      </div>
                      <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{r.fine_summary}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <GovStatusBadge status={r.source_status} />
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>{r.effective_from}</span>
                    </div>
                  </div>
                ))}
              </div>
            </KitCard>
          </div>
        )}

        {/* INVENTORY */}
        {tab === "inventory" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <KitCard accentColor="#2563eb">
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 10 }}>
                {tr("Új AI rendszer (SANDBOX_READONLY alapállapot)", "Register AI System (defaults to SANDBOX_READONLY)")}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <input value={newSysCode} onChange={(e) => setNewSysCode(e.target.value)} placeholder={tr("Kód (pl. AG-01)", "Code (e.g. AG-01)")} style={{ width: 140 }} />
                <input value={newSysName} onChange={(e) => setNewSysName(e.target.value)} placeholder={tr("Rendszer neve", "System name")} style={{ flex: 1, minWidth: 180 }} />
                <select value={newSysA} onChange={(e) => setNewSysA(e.target.value)}>
                  <option value="A0">A0</option>
                  <option value="A1">A1</option>
                  <option value="A2">A2</option>
                </select>
                <select value={newSysCat} onChange={(e) => setNewSysCat(e.target.value)}>
                  <option value="transparency_art50">{"transparency_art50"}</option>
                  <option value="other_ai">{"other_ai"}</option>
                  <option value="high_risk_annex_iii">{"high_risk_annex_iii"}</option>
                </select>
                <MinimalToggleSwitch
                  checked={hasMailbox}
                  onChange={setHasMailbox}
                  label={tr("E-mail postafiók (P4)", "Email mailbox (P4)")}
                />
                <button className="btn-sm primary" onClick={() => void handleCreateSystem()}>
                  <Plus size={14} /> {tr("Hozzáadás", "Add")}
                </button>
              </div>
            </KitCard>

            {systems.length === 0 ? (
              <KitEmptyState
                icon={<Shield size={24} />}
                title={tr("Még nincs AI-rendszer rögzítve", "No AI systems registered yet")}
                description={tr("Vedd fel az első AI-agentet SANDBOX_READONLY módban, majd publikálj 7-pilléres Passportot.", "Add your first AI agent in SANDBOX_READONLY mode, then publish a 7-pillar Passport.")}
              />
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 12 }}>
                {systems.map((s) => (
                  <KitCard key={s.system_id} accentColor={s.legacy_migration ? "#d97706" : s.active_passport_id ? "#059669" : "#2563eb"}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 13.5 }}><KitTruncate text={`${s.system_code} · ${s.system_name}`} /></strong>
                      <GovStatusBadge status={s.legacy_migration ? "OBSERVE_ONLY" : s.lifecycle_status} />
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <GovTagBar legalCategory={s.ai_act_category} dEff={s.d_eff} pEff={s.p_eff} aLevel={s.a_level} />
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 8 }}>
                      {tr("Profil:", "Profile:")} {s.ap_profile} · {tr("Végrehajtás:", "Enforcement:")} {s.enforcement_mode}
                    </div>
                    <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--border)", display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {!s.active_passport_id && (
                        <button className="btn-xs primary" onClick={() => void handleCreatePassport(s)}>
                          <FileBadge2 size={12} /> {tr("Passport létrehozása", "Create Passport")}
                        </button>
                      )}
                      {s.active_passport_id && <GovStatusBadge status="VERIFIED" />}
                    </div>
                  </KitCard>
                ))}
              </div>
            )}
          </div>
        )}

        {/* PASSPORTS */}
        {tab === "passports" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {passports.length === 0 ? (
              <KitEmptyState
                icon={<FileBadge2 size={24} />}
                title={tr("Nincs publikált Passport", "No published Passports")}
                description={tr("Hozz létre egyet az AI-leltár fülön.", "Create one from the AI Inventory tab.")}
              />
            ) : (
              passports.map((p) => (
                <KitCard key={p.passport_id} accentColor={p.certification_status === "ACTIVE" ? "#059669" : "#64748b"}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{p.passport_id} (v{p.passport_version})</strong>
                    <GovStatusBadge status={p.certification_status} />
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6, wordBreak: "break-all" }}>
                    {"SHA-256:"} <code>{p.passport_hash || "DRAFT"}</code>
                  </div>
                  <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      className="btn-xs"
                      onClick={async () => {
                        const r = await govApi.verifyPassport(p.passport_id);
                        onShowToast?.(`${tr("Integritás:", "Integrity:")} ${r.integrity_status}`);
                      }}
                    >
                      <CheckCircle2 size={12} /> {tr("Hash ellenőrzés", "Verify Hash")}
                    </button>
                  </div>
                </KitCard>
              ))
            )}
          </div>
        )}

        {/* CONTROLS */}
        {tab === "controls" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <button className={`btn-sm ${controlFilter === "u27" ? "primary" : ""}`} onClick={() => setControlFilter("u27")}>
                U27 (27)
              </button>
              <button className={`btn-sm ${controlFilter === "all" ? "primary" : ""}`} onClick={() => setControlFilter("all")}>
                {tr("Összes (72)", "All (72)")}
              </button>
              <button className={`btn-sm ${controlFilter === "degraded" ? "primary" : ""}`} onClick={() => setControlFilter("degraded")}>
                {"DEGRADED"}
              </button>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr("Keresés kódra vagy névre...", "Filter by code or title...")} style={{ flex: 1, minWidth: 200 }} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {filteredControls.map((c) => (
                <KitCard key={c.control_code} accentColor={c.effectiveness_status === "DEGRADED" ? "#d97706" : c.effectiveness_status === "PASS" ? "#059669" : "#64748b"}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>{c.control_code} · {c.title}</strong>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      {c.u27_pack && <span style={{ fontSize: 11, color: "var(--muted)" }}>U27 #{c.u27_pack}</span>}
                      <GovStatusBadge status={c.effectiveness_status} />
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{c.objective}</div>
                </KitCard>
              ))}
            </div>
          </div>
        )}

        {/* GATES */}
        {tab === "gates" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {gates.length === 0 ? (
              <KitEmptyState
                icon={<Layers size={24} />}
                title={tr("Nincs rögzített G0–G7 kapudöntés", "No G0–G7 gate decisions recorded")}
                description={tr("A bizonyítéktár száma:", "Evidence vault items:") + ` ${evidence.length}`}
              />
            ) : (
              gates.map((g) => (
                <KitCard key={g.decision_id} accentColor={g.outcome === "GO" ? "#059669" : g.outcome === "STOP" ? "#dc2626" : "#d97706"}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{g.gate} · {g.system_id}</strong>
                    <GovStatusBadge status={g.outcome} />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{g.rationale}</div>
                </KitCard>
              ))
            )}
          </div>
        )}

        {/* MISSIONS */}
        {tab === "missions" && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
            {[
              ["M1", "AI-érettségi felmérés", "AI Maturity Assessment"],
              ["M2", "Stratégia Canvas", "Strategy Canvas"],
              ["M3", "Érték–Kockázat Mátrix", "Value–Risk Matrix"],
              ["M4", "90 napos pilot terv", "90-day Pilot Plan"],
              ["M5", "Governance minimum (U27)", "Governance Minimum (U27)"],
              ["M6", "Élesítési csomag (G5)", "Go-Live Pack (G5)"],
              ["M7", "ROI / 13 CEO KPI", "ROI / 13 CEO KPIs"],
            ].map(([code, hu, en]) => (
              <KitCard key={code} accentColor="#4f46e5">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <FileCheck2 size={16} color="#4f46e5" />
                  <strong>{code} · {tr(hu, en)}</strong>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
                  {tr("Kapcsolódó szabvány: AGENT-GOV 360 v4.1 (78 küldetés).", "Mapped to AGENT-GOV 360 v4.1 (78 missions).")}
                </div>
              </KitCard>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
