import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, Lock, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import {
  govApi,
  type GovIsoAuditDto,
  type GovIsoAuditorRoomDto,
  type GovIsoSoaDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { KitCard, KitEmptyState, KitTruncate } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge } from "./GovSharedWidgets";
import { ModuleSkeleton } from "./ModuleSkeleton";

type IsoTab = "soa" | "audits" | "rooms";

export function ISOPassView({
  onShowToast,
}: {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const [tab, setTab] = useState<IsoTab>("soa");
  const [loading, setLoading] = useState(true);
  const [stdFilter, setStdFilter] = useState<string>("");
  const [soa, setSoa] = useState<GovIsoSoaDto[]>([]);
  const [audits, setAudits] = useState<GovIsoAuditDto[]>([]);
  const [rooms, setRooms] = useState<GovIsoAuditorRoomDto[]>([]);

  // Quick-add states
  const [soaStd, setSoaStd] = useState("ISO42001");
  const [soaClause, setSoaClause] = useState("");
  const [soaTitle, setSoaTitle] = useState("");
  const [auditScope, setAuditScope] = useState("");
  const [auditSev, setAuditSev] = useState("NONE");
  const [roomTitle, setRoomTitle] = useState("");
  const [lastToken, setLastToken] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [s, a, r] = await Promise.all([
        govApi.isoSoa(stdFilter || undefined),
        govApi.isoAudits(),
        govApi.isoAuditorRooms(),
      ]);
      setSoa(s.items);
      setAudits(a.items);
      setRooms(r.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [stdFilter, onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="superapp-view" style={{ display: "flex", flexDirection: "column", minHeight: 0, height: "100%", overflow: "hidden" }}>
      <div style={{ flex: "1 1 0%", minHeight: 0, overflowY: "auto", padding: "20px 88px 96px 24px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <AppIconBadge appId="isopass" size="lg" />
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{"ISOPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "ISO/IEC 42001, 27001, 23894 & NIST AI RMF · Élő SoA, Belső Audit & Auditori Szoba",
                  "ISO/IEC 42001, 27001, 23894 & NIST AI RMF · Live SoA, Internal Audit & Auditor Room"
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
              ["soa", tr("SoA Mátrix", "SoA Matrix")],
              ["audits", tr("Belső Audit & CAPA", "Internal Audits & CAPA")],
              ["rooms", tr("Auditori Szoba", "Auditor Room")],
            ] as Array<[IsoTab, string]>
          ).map(([id, label]) => (
            <button key={id} className={`btn-sm ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {loading && soa.length === 0 ? (
          <ModuleSkeleton />
        ) : tab === "soa" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="sp-toolbar-wrap" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {["", "ISO42001", "ISO27001", "ISO23894", "NIST_AI_RMF"].map((s) => (
                <button key={s || "all"} className={`btn-sm ${stdFilter === s ? "primary" : ""}`} onClick={() => setStdFilter(s)}>
                  {s || tr("Összes szabvány", "All standards")}
                </button>
              ))}
            </div>
            <KitCard accentColor="#0f766e">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <select value={soaStd} onChange={(e) => setSoaStd(e.target.value)}>
                  <option value="ISO42001">{"ISO42001"}</option>
                  <option value="ISO27001">{"ISO27001"}</option>
                  <option value="ISO23894">{"ISO23894"}</option>
                  <option value="NIST_AI_RMF">{"NIST_AI_RMF"}</option>
                </select>
                <input value={soaClause} onChange={(e) => setSoaClause(e.target.value)} placeholder={tr("Pont (pl. A.6.2)", "Clause (e.g. A.6.2)")} style={{ width: 150 }} />
                <input value={soaTitle} onChange={(e) => setSoaTitle(e.target.value)} placeholder={tr("Követelmény címe", "Requirement title")} style={{ flex: 1, minWidth: 200 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!soaClause.trim() || !soaTitle.trim()) return;
                    await govApi.saveIsoSoa({
                      standard: soaStd,
                      clause_ref: soaClause.trim(),
                      title: soaTitle.trim(),
                      applicable: true,
                      implementation_status: "PLANNED",
                    });
                    setSoaClause("");
                    setSoaTitle("");
                    onShowToast?.(tr("SoA bejegyzés mentve.", "SoA entry saved."));
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Mentés", "Save")}
                </button>
              </div>
            </KitCard>
            {soa.length === 0 ? (
              <KitEmptyState icon={<ClipboardCheck size={24} />} title={tr("Nincs SoA bejegyzés", "No SoA entries")} description={tr("Adj hozzá egy új szabvány-követelményt.", "Add a new standard clause.")} />
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10 }}>
                {soa.map((item) => (
                  <KitCard key={item.soa_id} accentColor={item.implementation_status === "IMPLEMENTED" ? "#059669" : item.implementation_status === "PARTIAL" ? "#d97706" : "#64748b"}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>{item.standard} · {item.clause_ref}</strong>
                      <GovStatusBadge status={item.implementation_status === "IMPLEMENTED" ? "PASS" : item.implementation_status === "PARTIAL" ? "DEGRADED" : "UNVERIFIED"} />
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 4 }}><KitTruncate text={item.title} /></div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>{item.control_code || "—"}</div>
                  </KitCard>
                ))}
              </div>
            )}
          </div>
        ) : tab === "audits" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#2563eb">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={auditScope} onChange={(e) => setAuditScope(e.target.value)} placeholder={tr("Audit hatóköre (pl. Q4 AI-irányítás)", "Audit scope (e.g. Q4 AI Governance)")} style={{ flex: 1, minWidth: 220 }} />
                <select value={auditSev} onChange={(e) => setAuditSev(e.target.value)}>
                  <option value="NONE">{"NONE"}</option>
                  <option value="OBS">{"OBS"}</option>
                  <option value="MINOR">{"MINOR"}</option>
                  <option value="MAJOR">{"MAJOR"}</option>
                </select>
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!auditScope.trim()) return;
                    await govApi.createIsoAudit({ standard: "ISO42001", scope_summary: auditScope.trim(), finding_severity: auditSev, status: "PLANNED" });
                    setAuditScope("");
                    onShowToast?.(tr("Belső audit létrehozva.", "Internal audit created."));
                    await loadAll();
                  }}
                >
                  <Plus size={14} /> {tr("Új audit", "New Audit")}
                </button>
              </div>
            </KitCard>
            {audits.length === 0 ? (
              <KitEmptyState icon={<ShieldCheck size={24} />} title={tr("Még nincs belső audit", "No internal audits yet")} description={tr("Tervezd meg az első ISO/IEC 42001 vagy 27001 belső auditot.", "Schedule your first internal audit.")} />
            ) : (
              audits.map((a) => (
                <KitCard key={a.audit_id} accentColor={a.finding_severity === "MAJOR" ? "#dc2626" : "#2563eb"}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <strong>{a.standard} · {a.scope_summary}</strong>
                    <GovStatusBadge status={a.finding_severity} />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>{a.status} · {a.scheduled_at}</div>
                </KitCard>
              ))
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <KitCard accentColor="#4f46e5">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input value={roomTitle} onChange={(e) => setRoomTitle(e.target.value)} placeholder={tr("Külső auditori szoba neve (csak olvasható)", "External auditor room title (read-only)")} style={{ flex: 1, minWidth: 220 }} />
                <button
                  className="btn-sm primary"
                  onClick={async () => {
                    if (!roomTitle.trim()) return;
                    const res = await govApi.createIsoAuditorRoom({ title: roomTitle.trim(), expires_days: 14 });
                    setLastToken(res.share_token_once);
                    setRoomTitle("");
                    onShowToast?.(tr("Csak olvasható auditori szoba létrehozva.", "Read-only auditor room created."));
                    await loadAll();
                  }}
                >
                  <Lock size={14} /> {tr("Szoba létrehozása", "Create Room")}
                </button>
              </div>
              {lastToken && (
                <div style={{ marginTop: 8, padding: 8, borderRadius: 8, background: "var(--panel-alt)", border: "1px solid var(--border)", fontSize: 12 }}>
                  {tr("Egyszeri hozzáférési token (biztonságosan továbbítsd):", "One-time access token (share securely):")} <code>{lastToken}</code>
                </div>
              )}
            </KitCard>
            {rooms.length === 0 ? (
              <KitEmptyState icon={<Lock size={24} />} title={tr("Nincs aktív auditori szoba", "No active auditor rooms")} description={tr("Időkorlátos, szigorúan csak-olvasható betekintés külső auditoroknak.", "Time-boxed, strictly read-only access for external auditors.")} />
            ) : (
              rooms.map((r) => (
                <KitCard key={r.room_id} accentColor="#4f46e5">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <strong>{r.title}</strong>
                    <span style={{ fontSize: 11.5, color: "#059669", fontWeight: 600 }}>{tr("CSAK OLVASHATÓ", "READ ONLY")}</span>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                    {r.standards.join(", ")} · {tr("Lejárat:", "Expires:")} {r.expires_at}
                  </div>
                </KitCard>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
