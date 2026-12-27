import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Plus, RefreshCw, ShieldAlert } from "lucide-react";
import {
  govApi,
  type GovIncidentDto,
  type GovNisSbomDto,
  type GovNisScopeDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { KitCard, KitEmptyState } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge } from "./GovSharedWidgets";
import { ModuleSkeleton } from "./ModuleSkeleton";

type NisTab = "incidents" | "scope" | "sbom";

export function NISPassView({
  onShowToast,
}: {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<NisTab>("incidents");
  const [loading, setLoading] = useState(true);
  const [incidents, setIncidents] = useState<GovIncidentDto[]>([]);
  const [scopes, setScopes] = useState<GovNisScopeDto[]>([]);
  const [sboms, setSboms] = useState<GovNisSbomDto[]>([]);

  const [incSummary, setIncSummary] = useState("");
  const [incSeverity, setIncSeverity] = useState("SEV2");
  const [sectorCode, setSectorCode] = useState("IT / Digital");
  const [secClass, setSecClass] = useState("basic");
  const [sbomComp, setSbomComp] = useState("");
  const [sbomHash, setSbomHash] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [i, sc, sb] = await Promise.all([
        govApi.incidents(),
        govApi.nisScopes(),
        govApi.nisSboms(),
      ]);
      setIncidents(i.items);
      setScopes(sc.items);
      setSboms(sb.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleFirstAid = async () => {
    await govApi.createIncident({
      severity: "SEV1",
      summary: incSummary.trim() || tr("Téves feltöltés / érzékeny adat AI-ba másolva", "Accidental sensitive data upload to AI"),
      incident_type: "accidental_upload_first_aid",
      nis2_immediate_phone_required: true,
      nis2_in_scope: true,
      cra_in_scope: true,
      dora_in_scope: false,
      gdpr_affected: true,
      ai_act_high_risk: true,
    });
    setIncSummary("");
    onShowToast?.(tr("Elsősegély checklist & párhuzamos órák elindítva (0 automata hatósági küldés!).", "First-aid checklist & parallel clocks started (no auto regulatory submission!)."));
    await loadAll();
  };

  return (
    <div className="superapp-view" style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%", overflow: "hidden" }}>
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "20px 88px 96px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <AppIconBadge appId="nispass" size="lg" />
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{"NISPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "NIS2 / CRA Art. 14 / DORA · Téves feltöltés Elsősegély, Párhuzamos órák & SBOM",
                  "NIS2 / CRA Art. 14 / DORA · Accidental Upload First Aid, Parallel Clocks & SBOM"
                )}
              </div>
            </div>
          </div>
          <button className="btn-sm primary" onClick={() => void loadAll()} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <RefreshCw size={14} /> {tr("Frissítés", "Refresh")}
          </button>
        </div>

        <GovLegalDisclaimerBanner
          warning={tr(
            "A NISPass SOHA nem küld automatikusan bejelentést az NKI, NAIH vagy más hatóság felé — minden beküldés emberi döntést igényel!",
            "NISPass NEVER auto-submits reports to NKI, NAIH, or any authority — every submission requires human approval!"
          )}
        />

        <div className="seg-group" style={{ marginBottom: 14, flexWrap: "wrap" }}>
          {(
            [
              ["incidents", tr("Elsősegély & Incidensek", "First Aid & Incidents")],
              ["scope", tr("NIS2 / CRA / DORA Hatály", "NIS2 / CRA / DORA Scope")],
              ["sbom", tr("SBOM & MCP Hash Pin", "SBOM & MCP Hash Pin")],
            ] as Array<[NisTab, string]>
          ).map(([id, label]) => (
            <button key={id} className={`btn-sm ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {loading && incidents.length === 0 ? (
          <ModuleSkeleton />
        ) : tab === "incidents" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#dc2626">
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
                <AlertTriangle size={15} color="#dc2626" />
                {tr("1-kattintásos Téves Feltöltés Elsősegély", "1-Click Accidental Upload First Aid")}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={incSummary} onChange={(e) => setIncSummary(e.target.value)} placeholder={tr("Mi történt? (rövid összefoglaló)", "What happened? (brief summary)")} style={{ flex: 1, minWidth: 220 }} />
                <select value={incSeverity} onChange={(e) => setIncSeverity(e.target.value)}>
                  <option value="SEV1">{"SEV1"}</option>
                  <option value="SEV2">{"SEV2"}</option>
                  <option value="SEV3">{"SEV3"}</option>
                  <option value="SEV4">{"SEV4"}</option>
                </select>
                <button className="btn-sm danger" onClick={() => void handleFirstAid()}>
                  <ShieldAlert size={14} /> {tr("Elsősegély indítása", "Start First Aid")}
                </button>
                <button
                  className="btn-sm"
                  onClick={async () => {
                    if (!incSummary.trim()) return;
                    await govApi.createIncident({ severity: incSeverity, summary: incSummary.trim(), nis2_in_scope: true, cra_in_scope: true, gdpr_affected: true, ai_act_high_risk: true });
                    setIncSummary("");
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Incidens rögzítése", "Log Incident")}
                </button>
              </div>
            </KitCard>

            {incidents.length === 0 ? (
              <KitEmptyState icon={<CheckCircle2 size={24} />} title={tr("Nincs nyitott incidens", "No open incidents")} description={tr("Téves feltöltés vagy biztonsági anomália esetén indítsd az Elsősegélyt.", "Use First Aid if an accidental upload or anomaly occurs.")} />
            ) : (
              incidents.map((inc) => (
                <KitCard key={inc.incident_id} accentColor={inc.severity === "SEV1" ? "#dc2626" : "#d97706"}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{inc.severity} · {inc.summary}</strong>
                    <GovStatusBadge status={inc.status === "CLOSED" ? "PASS" : "DEGRADED"} />
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8, marginTop: 10, fontSize: 11.5 }}>
                    {inc.nis2_24h_due_at && <div><Clock size={12} style={{ verticalAlign: "middle" }} /> {"NIS2 24h:"} <strong>{inc.nis2_24h_due_at.slice(0, 16)}Z</strong></div>}
                    {inc.cra_early_warning_24h_due_at && <div><Clock size={12} style={{ verticalAlign: "middle" }} /> {"CRA Art. 14 (24h):"} <strong>{inc.cra_early_warning_24h_due_at.slice(0, 16)}Z</strong></div>}
                    {inc.gdpr_72h_due_at && <div><Clock size={12} style={{ verticalAlign: "middle" }} /> {"GDPR 72h:"} <strong>{inc.gdpr_72h_due_at.slice(0, 16)}Z</strong></div>}
                    {inc.ai_act_art73_due_at && <div><Clock size={12} style={{ verticalAlign: "middle" }} /> {"AI Act Art. 73:"} <strong>{inc.ai_act_art73_due_at.slice(0, 16)}Z</strong></div>}
                    {inc.dora_notification_due_at && <div><Clock size={12} style={{ verticalAlign: "middle" }} /> {"DORA:"} <strong>{inc.dora_notification_due_at.slice(0, 16)}Z</strong></div>}
                  </div>
                  {inc.first_aid_checklist?.length > 0 && (
                    <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 4 }}>
                      {inc.first_aid_checklist.map((step, idx) => (
                        <label key={step.code} style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={step.done}
                            onChange={async (e) => {
                              const next = inc.first_aid_checklist.map((s, i) => (i === idx ? { ...s, done: e.target.checked } : s));
                              await govApi.updateIncident(inc.incident_id, { first_aid_checklist: next });
                              await loadAll();
                            }}
                          />
                          <span>{step.step}. {step.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </KitCard>
              ))
            )}
          </div>
        ) : tab === "scope" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#0284c7">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={sectorCode} onChange={(e) => setSectorCode(e.target.value)} placeholder={tr("Ágazat", "Sector")} style={{ flex: 1, minWidth: 180 }} />
                <select value={secClass} onChange={(e) => setSecClass(e.target.value)}>
                  <option value="basic">{tr("alap", "basic")}</option>
                  <option value="significant">{tr("jelentős", "significant")}</option>
                  <option value="high">{tr("magas", "high")}</option>
                </select>
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    await govApi.saveNisScope({ sector_code: sectorCode, security_class: secClass, nis2_status: "REVIEW", cra_in_scope: true });
                    onShowToast?.(tr("Hatályvizsgálat elmentve.", "Scope assessment saved."));
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Mentés", "Save")}
                </button>
              </div>
            </KitCard>
            {scopes.map((sc) => (
              <KitCard key={sc.scope_id} accentColor="#0284c7">
                <strong>{sc.sector_code} · {sc.security_class}</strong>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                  {"NIS2:"} {sc.nis2_status} · {"CRA:"} {sc.cra_in_scope ? "ON" : "OFF"} · {"DORA:"} {sc.dora_in_scope ? "ON" : "OFF"}
                </div>
              </KitCard>
            ))}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#0f766e">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={sbomComp} onChange={(e) => setSbomComp(e.target.value)} placeholder={tr("Komponens / MCP szerver neve", "Component / MCP server name")} style={{ flex: 1, minWidth: 200 }} />
                <input value={sbomHash} onChange={(e) => setSbomHash(e.target.value)} placeholder={tr("SHA-256 hash pin (OWASP ASI04)", "SHA-256 hash pin (OWASP ASI04)")} style={{ flex: 1, minWidth: 200 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!sbomComp.trim()) return;
                    await govApi.createNisSbom({ component_name: sbomComp.trim(), mcp_server_hash: sbomHash.trim() });
                    setSbomComp("");
                    setSbomHash("");
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Rögzítés", "Record")}
                </button>
              </div>
            </KitCard>
            {sboms.map((sb) => (
              <KitCard key={sb.sbom_id} accentColor={sb.status === "VERIFIED" ? "#059669" : "#d97706"}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{sb.component_name} ({sb.version})</strong>
                  <GovStatusBadge status={sb.status === "VERIFIED" ? "PASS" : "DEGRADED"} />
                </div>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
                  {sb.format} · {"MCP Pin:"} <code>{sb.mcp_server_hash || "—"}</code>
                </div>
              </KitCard>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
