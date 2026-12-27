import { useCallback, useEffect, useState } from "react";
import { AlertOctagon, FileSpreadsheet, Play, Power, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import {
  govApi,
  type GovKillSwitchDto,
  type GovRedBinDto,
  type GovRuntimeAuditEventDto,
  type GovValueScorecardDto,
} from "../api/govClient";
import { useI18n } from "../i18n/I18nContext";
import { KitCard, KitEmptyState } from "./DesignKit";
import { GovLegalDisclaimerBanner, GovStatusBadge } from "./GovSharedWidgets";

export function GovControlTowerPanel({ onShowToast }: { onShowToast?: (msg: string) => void }) {
  const { tr } = useI18n();
  const [killSwitches, setKillSwitches] = useState<GovKillSwitchDto[]>([]);
  const [scopes, setScopes] = useState<string[]>([]);
  const [audits, setAudits] = useState<GovRuntimeAuditEventDto[]>([]);
  const [shadowAgg, setShadowAgg] = useState<Array<{ tool_domain: string; risk_tier: string; event_count: number }>>([]);
  const [scorecards, setScorecards] = useState<GovValueScorecardDto[]>([]);
  const [ksScope, setKsScope] = useState("single_agent");
  const [ksTarget, setKsTarget] = useState("");
  const [ksReason, setKsReason] = useState("");
  const [boardPackOut, setBoardPackOut] = useState<string>("");

  const loadAll = useCallback(async () => {
    try {
      const [ks, au, sh, sc] = await Promise.all([
        govApi.killSwitches(),
        govApi.runtimeAudit(),
        govApi.shadowAi("AGGREGATED_ANONYMIZED"),
        govApi.valueScorecards(),
      ]);
      setKillSwitches(ks.items);
      setScopes(ks.scopes);
      setAudits(au.items);
      setShadowAgg(sh.aggregated || []);
      setScorecards(sc.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "12px 0 32px 0" }}>
      <GovLegalDisclaimerBanner />

      <KitCard accentColor="#dc2626">
        <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
          <Power size={15} color="#dc2626" />
          {tr("9-hatókörű Globális Kill Switch", "9-Scope Global Kill Switch")}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select value={ksScope} onChange={(e) => setKsScope(e.target.value)}>
            {(scopes.length ? scopes : ["single_run", "single_action", "single_integration", "single_agent", "agent_version", "workflow", "model", "vendor", "organization"]).map((sc) => (
              <option key={sc} value={sc}>{sc}</option>
            ))}
          </select>
          <input value={ksTarget} onChange={(e) => setKsTarget(e.target.value)} placeholder={tr("Cél azonosító (vagy *)", "Target ID (or *)")} style={{ width: 180 }} />
          <input value={ksReason} onChange={(e) => setKsReason(e.target.value)} placeholder={tr("Leállítás oka", "Stop reason")} style={{ flex: 1, minWidth: 180 }} />
          <button
            className="btn-sm danger"
            onClick={async () => {
              if (!ksTarget.trim() || !ksReason.trim()) return;
              await govApi.triggerKillSwitch({ scope: ksScope, target_id: ksTarget.trim(), reason: ksReason.trim() });
              setKsTarget("");
              setKsReason("");
              onShowToast?.(tr("Kill Switch aktiválva.", "Kill Switch activated."));
              await loadAll();
            }}
          >
            <AlertOctagon size={14} /> {tr("Leállítás", "Trigger")}
          </button>
          <button className="btn-sm" onClick={() => void loadAll()}>
            <RefreshCw size={14} />
          </button>
        </div>
        {killSwitches.length > 0 && (
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            {killSwitches.slice(0, 6).map((ks) => (
              <div key={ks.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "6px 8px", borderRadius: 6, background: "var(--panel-alt)", border: "1px solid var(--border)" }}>
                <span><strong>{ks.scope}</strong> → {ks.target_id} ({ks.reason})</span>
                {ks.active ? (
                  <button className="btn-xs" onClick={async () => { await govApi.liftKillSwitch(ks.id); await loadAll(); }}>
                    {tr("Feloldás", "Lift")}
                  </button>
                ) : (
                  <GovStatusBadge status="PASS" />
                )}
              </div>
            ))}
          </div>
        )}
      </KitCard>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
        <KitCard accentColor="#2563eb">
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
            <FileSpreadsheet size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
            {tr("Board Pack & Kereszt-mátrix", "Board Pack & Cross-Matrix")}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="btn-sm primary"
              onClick={async () => {
                const res = await govApi.boardPack("u27_sme", "json");
                setBoardPackOut(JSON.stringify(res.pack || res, null, 2).slice(0, 1200));
                onShowToast?.(tr("U27 Board Pack elkészült.", "U27 Board Pack generated."));
              }}
            >
              <Play size={13} /> {"U27 JSON"}
            </button>
            <button
              className="btn-sm"
              onClick={async () => {
                const res = await govApi.syncPush();
                setBoardPackOut(JSON.stringify(res, null, 2).slice(0, 1200));
                onShowToast?.(tr("Metaadat-only szinkron delta előkészítve.", "Metadata-only sync delta prepared."));
              }}
            >
              {tr("ZK Szinkron Delta", "ZK Sync Delta")}
            </button>
          </div>
          {boardPackOut && (
            <pre style={{ marginTop: 8, fontSize: 11, maxHeight: 160, overflow: "auto", background: "var(--panel-alt)", padding: 8, borderRadius: 6 }}>
              {boardPackOut}
            </pre>
          )}
        </KitCard>

        <KitCard accentColor="#d97706">
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
            <ShieldAlert size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
            {tr("Shadow AI (Mt. 11/A. § — aggregált alapmód)", "Shadow AI (aggregated by default)")}
          </div>
          {shadowAgg.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--muted)" }}>{tr("Nincs észlelt Shadow AI esemény.", "No Shadow AI events detected.")}</div>
          ) : (
            shadowAgg.map((s) => (
              <div key={`${s.tool_domain}-${s.risk_tier}`} style={{ fontSize: 12, display: "flex", justifyContent: "space-between" }}>
                <span>{s.tool_domain} ({s.risk_tier})</span>
                <strong>{s.event_count}</strong>
              </div>
            ))
          )}
        </KitCard>
      </div>

      <KitCard accentColor="#059669">
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
          {tr("Üzleti Érték Scorecard (V = P×A×Q×R - C)", "Business Value Scorecard (V = P×A×Q×R - C)")}
        </div>
        <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 8 }}>
          {tr("A felszabadított óra (becslés) NEM egyenlő a realizált pénzügyi bevétellel!", "Estimated hours saved do NOT equal realized cash revenue!")}
        </div>
        {scorecards.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted)" }}>{tr("Még nincs érték-scorecard.", "No value scorecards yet.")}</div>
        ) : (
          scorecards.map((sc) => (
            <div key={sc.scorecard_id} style={{ fontSize: 12, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, padding: "4px 0", borderBottom: "1px solid var(--border)" }}>
              <span>{sc.period_label} · {sc.system_id}</span>
              <span>V={sc.value_score.toFixed(2)} · {sc.hours_saved_estimate}h · {sc.realized_cash_eur} {"EUR"}</span>
            </div>
          ))
        )}
      </KitCard>

      <KitCard accentColor="#475569">
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
          {tr("11-lépéses Futásidejű Auditlánc (BLAKE3)", "11-Step Runtime Audit Chain (BLAKE3)")}
        </div>
        {audits.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted)" }}>{tr("Még nincs futásidejű értékelési bejegyzés.", "No runtime evaluations yet.")}</div>
        ) : (
          audits.slice(0, 8).map((ev) => (
            <div key={ev.id} style={{ fontSize: 11.5, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, padding: "4px 0", borderBottom: "1px solid var(--border)" }}>
              <span><strong>{ev.decision}</strong> · {ev.action_id} ({ev.reason_code})</span>
              <code>{ev.event_hash_blake3.slice(0, 12)}…</code>
            </div>
          ))
        )}
      </KitCard>
    </div>
  );
}

export function AiRedBinPanel({ onShowToast }: { onShowToast?: (msg: string) => void }) {
  const { tr } = useI18n();
  const [items, setItems] = useState<GovRedBinDto[]>([]);
  const [reason, setReason] = useState("");
  const [sysId, setSysId] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const res = await govApi.redBin();
      setItems(res.items);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "12px 0 32px 0" }}>
      <GovLegalDisclaimerBanner
        warning={tr(
          "AI Red Bin karantén: minden rekordnál allow_training_use = 0 kemény DB-kényszer; brain_instincts kinyerés HTTP 422-vel tiltva.",
          "AI Red Bin quarantine: allow_training_use = 0 DB constraint on every row; brain_instincts extraction blocked with HTTP 422."
        )}
      />
      <KitCard accentColor="#dc2626">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input value={sysId} onChange={(e) => setSysId(e.target.value)} placeholder={tr("Rendszer / Projekt ID", "System / Project ID")} style={{ width: 180 }} />
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("Karantén oka", "Quarantine reason")} style={{ flex: 1, minWidth: 200 }} />
          <button
            className="btn-sm danger"
            onClick={async () => {
              if (!reason.trim()) return;
              await govApi.createRedBin({ system_id: sysId.trim(), quarantined_reason: reason.trim() });
              setReason("");
              setSysId("");
              onShowToast?.(tr("Karanténozva az AI Red Bin-be.", "Quarantined in AI Red Bin."));
              await loadAll();
            }}
          >
            <Trash2 size={14} /> {tr("Karanténozás", "Quarantine")}
          </button>
          <button className="btn-sm" onClick={() => void loadAll()}>
            <RefreshCw size={14} />
          </button>
        </div>
      </KitCard>
      {items.length === 0 ? (
        <KitEmptyState icon={<Trash2 size={24} />} title={tr("Üres AI Red Bin", "Empty AI Red Bin")} description={tr("Nincs karanténozott futás.", "No quarantined runs.")} />
      ) : (
        items.map((rb) => (
          <KitCard key={rb.red_bin_id} accentColor="#dc2626">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong>{rb.category} · {rb.quarantined_reason}</strong>
              <GovStatusBadge status={rb.status === "CLOSED" ? "PASS" : "FAIL"} />
            </div>
            <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 4 }}>
              {"System:"} {rb.system_id || "—"} · {"allow_training_use = 0"}
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
              {["RCA", "CAPA", "CLOSED"].map((st) => (
                <button
                  key={st}
                  className="btn-xs"
                  onClick={async () => {
                    await govApi.updateRedBin(rb.red_bin_id, { status: st });
                    await loadAll();
                  }}
                >
                  {st}
                </button>
              ))}
            </div>
          </KitCard>
        ))
      )}
    </div>
  );
}
