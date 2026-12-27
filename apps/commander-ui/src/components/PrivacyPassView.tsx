import { useCallback, useEffect, useState } from "react";
import { Fingerprint, Plus, RefreshCw, ShieldCheck, UserCheck } from "lucide-react";
import {
  govApi,
  type GovDsarDto,
  type GovPrivacyDpiaDto,
  type GovPrivacyRopaDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { KitCard, KitEmptyState } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge } from "./GovSharedWidgets";
import { ModuleSkeleton } from "./ModuleSkeleton";

type PrivacyTab = "ropa" | "dpia" | "dsar" | "reid";

export function PrivacyPassView({
  onShowToast,
}: {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<PrivacyTab>("ropa");
  const [loading, setLoading] = useState(true);
  const [ropa, setRopa] = useState<GovPrivacyRopaDto[]>([]);
  const [dpias, setDpias] = useState<GovPrivacyDpiaDto[]>([]);
  const [dsars, setDsars] = useState<GovDsarDto[]>([]);

  const [ropaName, setRopaName] = useState("");
  const [ropaBasis, setRopaBasis] = useState("GDPR Art. 6(1)(b)");
  const [dpiaTitle, setDpiaTitle] = useState("");
  const [dpiaType, setDpiaType] = useState("DPIA");
  const [dsarRef, setDsarRef] = useState("");
  const [reidCols, setReidCols] = useState("zip,age");
  const [reidRows, setReidRows] = useState('[{"zip":"1011","age":"30"},{"zip":"1011","age":"30"},{"zip":"1022","age":"45"}]');
  const [reidResult, setReidResult] = useState<Record<string, unknown> | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ro, dp, ds] = await Promise.all([
        govApi.privacyRopa(),
        govApi.privacyDpia(),
        govApi.privacyDsar(),
      ]);
      setRopa(ro.items);
      setDpias(dp.items);
      setDsars(ds.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="superapp-view" style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%", overflow: "hidden" }}>
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "20px 88px 96px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <AppIconBadge appId="privacypass" size="lg" />
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{"PrivacyPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "GDPR & Infotv. · ROPA (Art. 30), DPIA/LIA/TIA, DSAR kaszkád & Újraazonosítási teszt",
                  "GDPR & Privacy · ROPA (Art. 30), DPIA/LIA/TIA, DSAR Cascade & Re-id Test"
                )}
              </div>
            </div>
          </div>
          <button className="btn-sm primary" onClick={() => void loadAll()} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <RefreshCw size={14} /> {tr("Frissítés", "Refresh")}
          </button>
        </div>

        <GovLegalDisclaimerBanner />

        <div className="seg-group" style={{ marginBottom: 14, flexWrap: "wrap" }}>
          {(
            [
              ["ropa", tr("ROPA (Art. 30)", "ROPA (Art. 30)")],
              ["dpia", tr("DPIA / LIA / TIA", "DPIA / LIA / TIA")],
              ["dsar", tr("DSAR & Kaszkád", "DSAR & Cascade")],
              ["reid", tr("Újraazonosítás (EDPB 28/2024)", "Re-id Risk (EDPB 28/2024)")],
            ] as Array<[PrivacyTab, string]>
          ).map(([id, label]) => (
            <button key={id} className={`btn-sm ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {loading && ropa.length === 0 && dpias.length === 0 && dsars.length === 0 ? (
          <ModuleSkeleton />
        ) : tab === "ropa" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#7c3aed">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={ropaName} onChange={(e) => setRopaName(e.target.value)} placeholder={tr("Adatkezelési tevékenység neve", "Processing activity name")} style={{ flex: 1, minWidth: 200 }} />
                <input value={ropaBasis} onChange={(e) => setRopaBasis(e.target.value)} placeholder={tr("Jogalap", "Legal basis")} style={{ width: 180 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!ropaName.trim()) return;
                    await govApi.createPrivacyRopa({ activity_name: ropaName.trim(), purpose: ropaName.trim(), legal_basis: ropaBasis.trim() });
                    setRopaName("");
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Hozzáadás", "Add")}
                </button>
              </div>
            </KitCard>
            {ropa.length === 0 ? (
              <KitEmptyState icon={<UserCheck size={24} />} title={tr("Még nincs ROPA bejegyzés", "No ROPA entries yet")} description={tr("Rögzítsd a GDPR Art. 30 szerinti adatkezelési tevékenységeket.", "Record GDPR Art. 30 processing activities.")} />
            ) : (
              ropa.map((r) => (
                <KitCard key={r.ropa_id} accentColor="#7c3aed">
                  <strong>{r.activity_name}</strong>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{r.legal_basis} · {r.third_country_transfers}</div>
                </KitCard>
              ))
            )}
          </div>
        ) : tab === "dpia" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#2563eb">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <select value={dpiaType} onChange={(e) => setDpiaType(e.target.value)}>
                  <option value="DPIA">{"DPIA"}</option>
                  <option value="LIA">{"LIA"}</option>
                  <option value="TIA">{"TIA"}</option>
                </select>
                <input value={dpiaTitle} onChange={(e) => setDpiaTitle(e.target.value)} placeholder={tr("Hatásvizsgálat címe", "Assessment title")} style={{ flex: 1, minWidth: 220 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!dpiaTitle.trim()) return;
                    await govApi.createPrivacyDpia({ assessment_type: dpiaType, title: dpiaTitle.trim() });
                    setDpiaTitle("");
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Létrehozás", "Create")}
                </button>
              </div>
            </KitCard>
            {dpias.map((d) => (
              <KitCard key={d.dpia_id} accentColor={d.risk_level === "HIGH" || d.risk_level === "CRITICAL" ? "#dc2626" : "#2563eb"}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>{d.assessment_type} · {d.title}</strong>
                  <GovStatusBadge status={d.status === "APPROVED" ? "PASS" : "UNVERIFIED"} />
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{d.risk_level} · {d.naih_list_item || "—"}</div>
              </KitCard>
            ))}
          </div>
        ) : tab === "dsar" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#059669">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={dsarRef} onChange={(e) => setDsarRef(e.target.value)} placeholder={tr("Érintett e-mail vagy azonosító", "Data subject email or identifier")} style={{ flex: 1, minWidth: 220 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!dsarRef.trim()) return;
                    await govApi.createPrivacyDsar({ request_type: "erasure_art17", requester_ref: dsarRef.trim() });
                    setDsarRef("");
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("DSAR indítása", "Start DSAR")}
                </button>
              </div>
            </KitCard>
            {dsars.map((d) => (
              <KitCard key={d.dsar_id} accentColor="#059669">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>{d.request_type} · {d.requester_ref}</strong>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <GovStatusBadge status={d.status === "VERIFIED" ? "PASS" : "UNVERIFIED"} />
                    <button
                      className="btn-xs primary"
                      onClick={async () => {
                        await govApi.verifyPrivacyDsarCascade(d.dsar_id);
                        onShowToast?.(tr("7-felületű kaszkád ellenőrzés kész.", "7-surface cascade check complete."));
                        await loadAll();
                      }}
                    >
                      <ShieldCheck size={12} /> {tr("Kaszkád ellenőrzés", "Verify Cascade")}
                    </button>
                  </div>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                  {Object.entries(d.propagation_verified || {}).map(([surface, info]) => (
                    <span
                      key={surface}
                      style={{
                        fontSize: 11,
                        padding: "3px 8px",
                        borderRadius: 6,
                        border: "1px solid var(--border)",
                        background: "var(--panel-alt)",
                      }}
                    >
                      {surface}: {info.status} ({info.hits})
                    </span>
                  ))}
                </div>
              </KitCard>
            ))}
          </div>
        ) : (
          <KitCard accentColor="#7c3aed">
            <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
              <Fingerprint size={15} /> {tr("Lokális k-anonimitás & újraazonosítási teszt", "Local k-anonymity & re-identification risk test")}
            </div>
            <input value={reidCols} onChange={(e) => setReidCols(e.target.value)} placeholder={"zip,age"} style={{ width: "100%", marginBottom: 8 }} />
            <textarea value={reidRows} onChange={(e) => setReidRows(e.target.value)} rows={4} style={{ width: "100%", marginBottom: 8, fontFamily: "monospace", fontSize: 12 }} />
            <button
              className="btn-sm primary"
              onClick={async () => {
                try {
                  const rows = JSON.parse(reidRows);
                  const res = await govApi.privacyReidTest({
                    quasi_identifiers: reidCols.split(",").map((c) => c.trim()).filter(Boolean),
                    rows,
                    target_k: 5,
                  });
                  setReidResult(res);
                } catch (e) {
                  onShowToast?.(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              {tr("Teszt futtatása", "Run Risk Test")}
            </button>
            {reidResult && (
              <pre style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--panel-alt)", border: "1px solid var(--border)", fontSize: 12, overflowX: "auto" }}>
                {JSON.stringify(reidResult, null, 2)}
              </pre>
            )}
          </KitCard>
        )}
      </div>
    </div>
  );
}
