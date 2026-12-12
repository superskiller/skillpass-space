import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  HardDrive,
  Laptop,
  Network,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  MonitorAlertRuleConfig,
  MonitorSnapshotDto,
  MonitorSpeedTestResultDto,
} from "../types/api";
import { fmtBytes } from "./FilePane";

interface MonitorPassViewProps {
  onShowToast?: (msg: string) => void;
  onOpenSync?: () => void;
}

type MonitorTab = "live" | "fleet" | "alerts" | "security";

function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export const MonitorPassView: React.FC<MonitorPassViewProps> = ({
  onShowToast,
  onOpenSync,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [tab, setTab] = useState<MonitorTab>("live");
  const [snapshot, setSnapshot] = useState<MonitorSnapshotDto | null>(null);
  const [speedResult, setSpeedResult] = useState<MonitorSpeedTestResultDto | null>(null);
  const [rulesDraft, setRulesDraft] = useState<MonitorAlertRuleConfig>({
    alerts_enabled: true,
    audit_on_trigger: true,
    disk_free_pct_min: 10,
    ram_used_pct_max: 88,
    cpu_used_pct_max: 92,
    lan_rtt_ms_max: 50,
    internet_mbps_min: 10,
  });
  const [rulesDirty, setRulesDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busySpeed, setBusySpeed] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const next = await api.getMonitorSnapshot();
      setSnapshot(next);
      if (next.last_speed_test) {
        setSpeedResult(next.last_speed_test);
      }
      if (!rulesDirty) {
        setRulesDraft(next.rules);
      }
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [rulesDirty]);

  useEffect(() => {
    loadSnapshot();
    const timer = window.setInterval(loadSnapshot, 6000);
    return () => window.clearInterval(timer);
  }, [loadSnapshot]);

  const handleSpeedTest = async () => {
    setBusySpeed(true);
    try {
      const res = await api.runMonitorSpeedTest();
      setSpeedResult(res);
      onShowToast?.(tr("Sebességteszt befejezve", "Speed test finished"));
      await loadSnapshot();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErrMsg(msg);
      onShowToast?.(msg);
    } finally {
      setBusySpeed(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const res = await api.saveMonitorRules({
        ...rulesDraft,
        disk_free_pct_min: Number(rulesDraft.disk_free_pct_min) || 0,
        ram_used_pct_max: Number(rulesDraft.ram_used_pct_max) || 0,
        cpu_used_pct_max: Number(rulesDraft.cpu_used_pct_max) || 0,
        lan_rtt_ms_max: Math.max(1, Number(rulesDraft.lan_rtt_ms_max) || 1),
        internet_mbps_min: Number(rulesDraft.internet_mbps_min) || 0,
      });
      setRulesDraft(res.rules);
      setRulesDirty(false);
      onShowToast?.(tr("Riasztási szabályok elmentve", "Alert rules saved"));
      await loadSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrMsg(msg);
      onShowToast?.(msg);
    } finally {
      setSavingRules(false);
    }
  };

  const alertsCount = snapshot?.active_alerts.length ?? 0;
  const onlinePeers = (snapshot?.peers ?? []).filter((p) => p.online && !p.is_self).length;
  const activeSpeed = speedResult ?? snapshot?.last_speed_test ?? null;

  return (
    <div className="vault-view">
      <div className="vault-header">
        <div className="vault-title">
          <Activity size={20} color="#0284C7" />
          <div>
            <h2>{"MonitorPass"}</h2>
            <p className="muted-sm">
              {snapshot
                ? `${snapshot.hostname} · ${snapshot.os_name} ${snapshot.os_version} (${snapshot.arch}) · ${formatUptime(snapshot.uptime_secs)}`
                : tr(
                    "Gépállapot, hálózati sebesség, riasztások és biztonsági szenzorok",
                    "Machine telemetry, network speed, alert rules & security sensors"
                  )}
            </p>
          </div>
        </div>
        <div className="vault-actions" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <span className={`pill-badge ${alertsCount > 0 ? "danger" : "ok"}`}>
            {alertsCount > 0
              ? trf("{0} riasztás", "{0} alerts", [alertsCount])
              : tr("Minden normál", "All nominal")}
          </span>
          <button
            type="button"
            className="btn-sm primary"
            disabled={busySpeed}
            onClick={handleSpeedTest}
          >
            <Gauge size={13} />
            <span>
              {busySpeed
                ? tr("Mérés folyamatban…", "Testing speed…")
                : tr("Sebességteszt", "Speed Test")}
            </span>
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => loadSnapshot()}
            aria-label={tr("Telemetria frissítése", "Refresh telemetry")}
            title={tr("Telemetria frissítése", "Refresh telemetry")}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {errMsg && <div className="viewer-warn">{errMsg}</div>}

      <div className="settings-tabs">
        {(
          [
            ["live", tr("Élő telemetria", "Live Telemetry")],
            ["fleet", trf("Gépek & Sebesség ({0})", "Machines & Links ({0})", [onlinePeers])],
            ["alerts", trf("Riasztások ({0})", "Alerts ({0})", [alertsCount])],
            [
              "security",
              trf("Biztonság & AV ({0})", "Security & AV ({0})", [
                snapshot?.security_sensors.length ?? 0,
              ]),
            ],
          ] as [MonitorTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? "active" : ""}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="vault-body">
        {loading && !snapshot ? (
          <div className="pane-empty">{tr("Betöltés…", "Loading…")}</div>
        ) : !snapshot ? (
          <div className="pane-empty">
            {tr("Nem érhető el a gépi telemetria.", "Machine telemetry unavailable.")}
          </div>
        ) : tab === "live" ? (
          <div className="vault-list">
            <div className="ws-card" style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <Cpu size={16} color="#2563EB" />
                  <strong style={{ wordBreak: "break-word" }}>{snapshot.cpu_brand}</strong>
                </div>
                <span className="pill-badge muted">{snapshot.metal_or_gpu}</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span className="pill-badge">
                  {trf("{0} fizikai / {1} logikai mag", "{0} physical / {1} logical cores", [
                    snapshot.cpu_physical_cores,
                    snapshot.cpu_logical_cores,
                  ])}
                </span>
                <span className="pill-badge muted">
                  {trf("Kernel: {0}", "Kernel: {0}", [snapshot.kernel_version || snapshot.os_name])}
                </span>
                <span className="pill-badge muted">
                  {trf("Load avg: {0}", "Load avg: {0}", [
                    snapshot.load_avg.map((v) => v.toFixed(2)).join(" / "),
                  ])}
                </span>
                {snapshot.apple_silicon && <span className="pill-badge ok">{"Apple Silicon"}</span>}
              </div>
              {snapshot.runtimes.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <span className="muted-sm">{tr("Észlelt futtatók:", "Detected runtimes:")}</span>
                  {snapshot.runtimes.map((rt) => (
                    <code key={rt} className="dict-ref">
                      {rt}
                    </code>
                  ))}
                </div>
              )}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: 10,
              }}
            >
              <div className="ws-card">
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                  <strong>{tr("CPU terhelés", "CPU Load")}</strong>
                  <span>{`${snapshot.cpu_usage_pct.toFixed(1)}%`}</span>
                </div>
                <div style={{ height: 8, background: "rgba(148,163,184,0.22)", borderRadius: 6, overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.min(100, Math.max(2, snapshot.cpu_usage_pct))}%`,
                      height: "100%",
                      background:
                        snapshot.cpu_usage_pct >= snapshot.rules.cpu_used_pct_max
                          ? "#DC2626"
                          : "#2563EB",
                    }}
                  />
                </div>
              </div>

              <div className="ws-card">
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                  <strong>{tr("Memória (RAM)", "Memory (RAM)")}</strong>
                  <span>{`${snapshot.ram_used_pct.toFixed(1)}%`}</span>
                </div>
                <div style={{ height: 8, background: "rgba(148,163,184,0.22)", borderRadius: 6, overflow: "hidden", marginBottom: 6 }}>
                  <div
                    style={{
                      width: `${Math.min(100, Math.max(2, snapshot.ram_used_pct))}%`,
                      height: "100%",
                      background:
                        snapshot.ram_used_pct >= snapshot.rules.ram_used_pct_max
                          ? "#DC2626"
                          : "#059669",
                    }}
                  />
                </div>
                <div className="muted-sm">
                  {`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}
                  {snapshot.swap_total_bytes > 0
                    ? ` · Swap ${fmtBytes(snapshot.swap_used_bytes)} / ${fmtBytes(snapshot.swap_total_bytes)}`
                    : ""}
                </div>
              </div>
            </div>

            {activeSpeed && (
              <div className="ws-card" style={{ borderLeft: "4px solid #0284C7" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  <strong>
                    <Gauge size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {tr("Utolsó sebességteszt", "Latest Speed Test")}
                  </strong>
                  <span className="muted-sm">
                    {new Date(activeSpeed.tested_at_ms).toLocaleTimeString(bcp47)}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                  <span className="pill-badge">
                    {trf("Lemez írás/olvasás: {0} MB/s", "Disk throughput: {0} MB/s", [
                      activeSpeed.local_disk_mbps.toFixed(1),
                    ])}
                  </span>
                  <span className="pill-badge">
                    {activeSpeed.lan_best_rtt_ms != null
                      ? trf("LAN legjobb ping: {0} ms ({1} gép)", "LAN best ping: {0} ms ({1} peers)", [
                          activeSpeed.lan_best_rtt_ms,
                          activeSpeed.lan_peers_tested,
                        ])
                      : trf("LAN tesztelt gépek: {0}", "LAN peers tested: {0}", [
                          activeSpeed.lan_peers_tested,
                        ])}
                  </span>
                  <span className={`pill-badge ${activeSpeed.internet_tested ? "ok" : "muted"}`}>
                    {activeSpeed.internet_tested
                      ? trf("Internet: {0} Mbps ({1} ms)", "Internet: {0} Mbps ({1} ms)", [
                          (activeSpeed.internet_download_mbps ?? 0).toFixed(1),
                          activeSpeed.internet_latency_ms ?? 0,
                        ])
                      : tr("Offline mód — internet teszt tiltva", "Offline mode — internet test skipped")}
                  </span>
                </div>
                {activeSpeed.note && (
                  <div className="muted-sm" style={{ marginTop: 6 }}>
                    {activeSpeed.note}
                  </div>
                )}
              </div>
            )}

            <div className="ws-card">
              <strong style={{ display: "block", marginBottom: 8 }}>
                <HardDrive size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                {tr("Meghajtók és szabad terület", "Disks & Free Space")}
              </strong>
              <div style={{ display: "grid", gap: 8 }}>
                {snapshot.disks.map((d) => {
                  const freePct = Math.max(0, 100 - d.used_pct);
                  const low = freePct < snapshot.rules.disk_free_pct_min;
                  return (
                    <div
                      key={`${d.mount_point}-${d.name}`}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        flexWrap: "wrap",
                        borderBottom: "1px solid rgba(148,163,184,0.16)",
                        paddingBottom: 6,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{d.name || d.mount_point}</strong>
                          <code className="dict-ref">{d.mount_point}</code>
                          <span className="pill-badge muted">{d.fs_type}</span>
                          {d.is_removable && (
                            <span className="pill-badge">{tr("Külső", "Removable")}</span>
                          )}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span className="muted-sm">
                          {trf("{0} szabad / {1}", "{0} free / {1}", [
                            fmtBytes(d.available_bytes),
                            fmtBytes(d.total_bytes),
                          ])}
                        </span>
                        <span className={`pill-badge ${low ? "danger" : "ok"}`}>
                          {`${d.used_pct.toFixed(1)}%`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="ws-card">
              <strong style={{ display: "block", marginBottom: 8 }}>
                <Network size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                {tr("Hálózati interfészek", "Network Interfaces")}
              </strong>
              <div style={{ display: "grid", gap: 6 }}>
                {snapshot.networks.length === 0 ? (
                  <span className="muted-sm">
                    {tr("Nincs aktív hálózati forgalom.", "No active network traffic.")}
                  </span>
                ) : (
                  snapshot.networks.map((n) => (
                    <div
                      key={n.name}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <code>{n.name}</code>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <span className="pill-badge">{`↓ ${n.rx_kbps.toFixed(1)} KB/s`}</span>
                        <span className="pill-badge">{`↑ ${n.tx_kbps.toFixed(1)} KB/s`}</span>
                        <span className="muted-sm">
                          {`Σ ${fmtBytes(n.rx_bytes_total)} / ${fmtBytes(n.tx_bytes_total)}`}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : tab === "fleet" ? (
          <div className="vault-list">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <span className="muted-sm">
                {tr(
                  "Élő LAN / WAN / Relay / VPN útvonalak és mért késleltetés (RTT).",
                  "Live LAN / WAN / Relay / VPN transport paths and measured RTT."
                )}
              </span>
              {onOpenSync && (
                <button type="button" className="btn-sm primary" onClick={onOpenSync}>
                  <Wifi size={13} />
                  <span>{tr("P2P Gépek csatlakoztatása", "Pair P2P Machines")}</span>
                </button>
              )}
            </div>
            {snapshot.peers.map((p) => (
              <div
                key={`${p.source}-${p.id}`}
                className="ws-card"
                style={{
                  borderLeft: `4px solid ${p.online ? "#059669" : "#94A3B8"}`,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className={`rdot ${p.online ? "green" : "red"}`} />
                    <Laptop size={14} />
                    <strong>{p.name}</strong>
                    {p.is_self && <span className="pill-badge ok">{tr("Ez a gép", "This machine")}</span>}
                    <span className="pill-badge muted">{p.os}</span>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                    <code className="dict-ref">{p.id}</code>
                    {p.remote_addr && <code className="dict-ref">{p.remote_addr}</code>}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <span className={`pill-badge ${p.online ? "ok" : "muted"}`}>
                    {p.connection_kind}
                  </span>
                  {p.rtt_ms != null && (
                    <span className="pill-badge">{trf("{0} ms", "{0} ms", [p.rtt_ms])}</span>
                  )}
                  <span className="pill-badge muted">{p.source}</span>
                </div>
              </div>
            ))}
          </div>
        ) : tab === "alerts" ? (
          <div className="vault-list">
            {snapshot.active_alerts.length === 0 ? (
              <div className="ws-card" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={16} color="#059669" />
                <span>
                  {tr(
                    "Jelenleg nincs túllépett küszöbérték. Minden gépmetrika egészséges.",
                    "No active threshold violations. All machine metrics are healthy."
                  )}
                </span>
              </div>
            ) : (
              snapshot.active_alerts.map((al) => (
                <div
                  key={al.id}
                  className="ws-card"
                  style={{ borderLeft: "4px solid #DC2626" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <AlertTriangle size={15} color="#DC2626" />
                      <strong>{al.message}</strong>
                    </div>
                    <span className="pill-badge danger">{al.severity}</span>
                  </div>
                  <div className="muted-sm" style={{ marginTop: 4 }}>
                    {trf("Mért: {0} · Küszöb: {1}", "Current: {0} · Threshold: {1}", [
                      al.current_value,
                      al.threshold_value,
                    ])}
                  </div>
                </div>
              ))
            )}

            <form className="ws-card" onSubmit={handleSaveRules} style={{ display: "grid", gap: 10 }}>
              <strong>{tr("Eseményriasztási szabályok", "Event & Threshold Rules")}</strong>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={rulesDraft.alerts_enabled}
                  onChange={(e) => {
                    setRulesDirty(true);
                    setRulesDraft({ ...rulesDraft, alerts_enabled: e.target.checked });
                  }}
                />
                <span>{tr("Küszöbriasztások engedélyezése", "Enable threshold monitoring alerts")}</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={rulesDraft.audit_on_trigger}
                  onChange={(e) => {
                    setRulesDirty(true);
                    setRulesDraft({ ...rulesDraft, audit_on_trigger: e.target.checked });
                  }}
                />
                <span>
                  {tr(
                    "Riasztások naplózása a BLAKE3 audit láncba",
                    "Record triggered alerts into BLAKE3 audit chain"
                  )}
                </span>
              </label>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  gap: 10,
                }}
              >
                <label className="modal-field">
                  <span>{tr("Minimum szabad lemez (%)", "Min free disk (%)")}</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    className="path-input"
                    value={rulesDraft.disk_free_pct_min}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, disk_free_pct_min: Number(e.target.value) });
                    }}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Max RAM használat (%)", "Max RAM usage (%)")}</span>
                  <input
                    type="number"
                    min={10}
                    max={99}
                    className="path-input"
                    value={rulesDraft.ram_used_pct_max}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, ram_used_pct_max: Number(e.target.value) });
                    }}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Max CPU terhelés (%)", "Max CPU usage (%)")}</span>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    className="path-input"
                    value={rulesDraft.cpu_used_pct_max}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, cpu_used_pct_max: Number(e.target.value) });
                    }}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Max LAN késleltetés (ms)", "Max LAN RTT (ms)")}</span>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    className="path-input"
                    value={rulesDraft.lan_rtt_ms_max}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, lan_rtt_ms_max: Number(e.target.value) });
                    }}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Min internet sávszélesség (Mbps)", "Min internet speed (Mbps)")}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    className="path-input"
                    value={rulesDraft.internet_mbps_min}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, internet_mbps_min: Number(e.target.value) });
                    }}
                  />
                </label>
              </div>
              <div>
                <button type="submit" className="btn-sm primary" disabled={savingRules}>
                  <Save size={13} />
                  <span>
                    {savingRules
                      ? tr("Mentés…", "Saving…")
                      : tr("Szabályok mentése", "Save Alert Rules")}
                  </span>
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="vault-list">
            <div className="ws-card">
              <span className="muted-sm">
                {tr(
                  "Beépített SkillPass kvantumvédelem, operációs rendszer tűzfal/titkosítás és külső bővíthető AV szenzorhelyek (ESET, ClamAV).",
                  "Built-in SkillPass post-quantum defense, OS firewall/encryption telemetry, and pluggable AV sensor slots (ESET, ClamAV)."
                )}
              </span>
            </div>
            {snapshot.security_sensors.map((s) => {
              const isOk = s.status === "active";
              const isWarn = s.status === "warning";
              return (
                <div
                  key={s.id}
                  className="ws-card"
                  style={{
                    borderLeft: `4px solid ${isOk ? "#059669" : isWarn ? "#D97706" : "#64748B"}`,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      {isOk ? (
                        <ShieldCheck size={16} color="#059669" />
                      ) : isWarn ? (
                        <ShieldAlert size={16} color="#D97706" />
                      ) : (
                        <Shield size={16} color="#64748B" />
                      )}
                      <strong>{s.name}</strong>
                      <span className="pill-badge muted">{s.category}</span>
                      {s.version && <code className="dict-ref">{s.version}</code>}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {s.installable_plugin && (
                        <span className="pill-badge">
                          {tr("Telepíthető bővítményhely", "Installable plugin slot")}
                        </span>
                      )}
                      <span className={`pill-badge ${isOk ? "ok" : isWarn ? "danger" : "muted"}`}>
                        {s.status}
                      </span>
                    </div>
                  </div>
                  <div className="muted-sm" style={{ marginTop: 6 }}>
                    {s.detail}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
