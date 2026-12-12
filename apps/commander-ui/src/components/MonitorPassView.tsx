import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  AppWindow,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Edit3,
  Gauge,
  Globe,
  HardDrive,
  Laptop,
  Network,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CompanyDto,
  ContactDto,
  DeviceDirectoryDto,
  MonitorAlertRuleConfig,
  MonitorPeerLinkDto,
  MonitorSnapshotDto,
  MonitorSpeedTestResultDto,
} from "../types/api";
import { fmtBytes } from "./FilePane";

interface MonitorPassViewProps {
  isMobile?: boolean;
  focusDeviceKey?: string | null;
  onShowToast?: (msg: string) => void;
  onOpenSync?: () => void;
  onOpenDrivePass?: (deviceKey: string, mountPath?: string) => void;
}

type MonitorTab = "overview" | "software" | "alerts" | "security";
type FleetOwnershipFilter = "all" | "own" | "shared" | "lan" | "internet" | "offline";

const DEVICE_SWATCHES = [
  "#2563EB",
  "#059669",
  "#0284C7",
  "#7C3AED",
  "#D97706",
  "#EA580C",
  "#DB2777",
  "#475569",
];

function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function getReachabilityTheme(p: MonitorPeerLinkDto): {
  kind: "local" | "lan" | "internet" | "offline";
  border: string;
  badgeClass: string;
} {
  const r = p.reachability_kind || (p.is_self ? "local" : !p.online ? "offline" : p.connection_kind === "lan" ? "lan" : "internet");
  if (r === "local" || r === "lan") {
    return { kind: r === "local" ? "local" : "lan", border: "#10B981", badgeClass: "ok" };
  }
  if (r === "internet") {
    return { kind: "internet", border: "#0284C7", badgeClass: "primary" };
  }
  return { kind: "offline", border: "#94A3B8", badgeClass: "muted" };
}

export const MonitorPassView: React.FC<MonitorPassViewProps> = ({
  isMobile = false,
  focusDeviceKey = null,
  onShowToast,
  onOpenSync,
  onOpenDrivePass,
}) => {
  const { tr, trf } = useI18n();
  const [tab, setTab] = useState<MonitorTab>("overview");
  const [snapshot, setSnapshot] = useState<MonitorSnapshotDto | null>(null);
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>([]);
  const [companies, setCompanies] = useState<CompanyDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [speedResult, setSpeedResult] = useState<MonitorSpeedTestResultDto | null>(null);
  const [rulesDraft, setRulesDraft] = useState<MonitorAlertRuleConfig>({
    alerts_enabled: true,
    audit_on_trigger: true,
    disk_free_pct_min: 10,
    ram_used_pct_max: 88,
    cpu_used_pct_max: 92,
    lan_rtt_ms_max: 50,
    internet_mbps_min: 10,
    notify_in_app: true,
    notify_talkpass: false,
    notify_os_badge: true,
    alert_on_peer_offline: false,
    security_section_enabled: true,
    enabled_security_plugins: {},
  });
  const [rulesDirty, setRulesDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busySpeed, setBusySpeed] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Filters & software search
  const [fleetFilter, setFleetFilter] = useState<FleetOwnershipFilter>("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [fleetQuery, setFleetQuery] = useState("");
  const [softwareQuery, setSoftwareQuery] = useState("");

  // Machine edit modal (writes to canonical devices DB via api.saveDevice)
  const [editingPeer, setEditingPeer] = useState<{
    id: string;
    device_name: string;
    custom_name: string;
    color: string;
    group_name: string;
    physical_location: string;
    owner_company_id: string;
    owner_contact_id: string;
    owner_name: string;
    allowed_contact_ids: string[];
    notes: string;
  } | null>(null);
  const [savingMachine, setSavingMachine] = useState(false);

  const loadSnapshot = useCallback(async () => {
    try {
      const [next, devs, comps, cnts] = await Promise.all([
        api.getMonitorSnapshot(),
        api.listDevices().catch(() => [] as DeviceDirectoryDto[]),
        api.listCompanies().catch(() => [] as CompanyDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
      ]);
      setSnapshot(next);
      setDevices(devs);
      setCompanies(comps);
      setContacts(cnts);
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

  useEffect(() => {
    if (focusDeviceKey) {
      setTab("overview");
    }
  }, [focusDeviceKey]);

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

  const persistRulesNow = async (nextRules: MonitorAlertRuleConfig, toastMsg: string) => {
    setSavingRules(true);
    try {
      const res = await api.saveMonitorRules(nextRules);
      setRulesDraft(res.rules);
      setRulesDirty(false);
      onShowToast?.(toastMsg);
      await loadSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrMsg(msg);
      onShowToast?.(msg);
    } finally {
      setSavingRules(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistRulesNow(
      {
        ...rulesDraft,
        disk_free_pct_min: Number(rulesDraft.disk_free_pct_min) || 0,
        ram_used_pct_max: Number(rulesDraft.ram_used_pct_max) || 0,
        cpu_used_pct_max: Number(rulesDraft.cpu_used_pct_max) || 0,
        lan_rtt_ms_max: Math.max(1, Number(rulesDraft.lan_rtt_ms_max) || 1),
        internet_mbps_min: Number(rulesDraft.internet_mbps_min) || 0,
      },
      tr("Riasztási szabályok elmentve", "Alert rules saved")
    );
  };

  const openEditMachine = (peer: MonitorPeerLinkDto | null) => {
    const devMatch = devices.find(
      (d) =>
        (peer?.device_id && d.id === peer.device_id) ||
        (peer && (d.peer_id === peer.id || d.device_name.toLowerCase() === peer.name.toLowerCase())) ||
        (!peer && snapshot && d.device_name.toLowerCase() === snapshot.hostname.toLowerCase())
    );
    const rawHost = peer?.name || snapshot?.hostname || "local-host";
    setEditingPeer({
      id: devMatch?.id || peer?.device_id || "",
      device_name: devMatch?.device_name || rawHost,
      custom_name: devMatch?.custom_name || peer?.custom_name || "",
      color: devMatch?.color || peer?.color || "#2563EB",
      group_name: devMatch?.group_name || peer?.group_name || "",
      physical_location: devMatch?.physical_location || "",
      owner_company_id: devMatch?.owner_company_id || peer?.owner_company_id || "",
      owner_contact_id: devMatch?.owner_contact_id || peer?.owner_contact_id || "",
      owner_name: devMatch?.owner_name || peer?.owner_name || "",
      allowed_contact_ids: devMatch?.allowed_contact_ids || peer?.allowed_contact_ids || [],
      notes: devMatch?.notes || "",
    });
  };

  const handleSaveMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPeer) return;
    setSavingMachine(true);
    try {
      const selectedContact = contacts.find((c) => c.id === editingPeer.owner_contact_id);
      const selectedCompany = companies.find((c) => c.id === editingPeer.owner_company_id);
      const resolvedOwnerName =
        editingPeer.owner_name.trim() ||
        selectedContact?.name ||
        selectedCompany?.name ||
        "";
      await api.saveDevice({
        id: editingPeer.id || undefined,
        device_name: editingPeer.device_name,
        custom_name: editingPeer.custom_name,
        color: editingPeer.color,
        group_name: editingPeer.group_name,
        physical_location: editingPeer.physical_location,
        owner_company_id: editingPeer.owner_company_id,
        owner_contact_id: editingPeer.owner_contact_id,
        owner_name: resolvedOwnerName,
        allowed_contact_ids: editingPeer.allowed_contact_ids,
        notes: editingPeer.notes,
        description: editingPeer.notes,
      });
      setEditingPeer(null);
      onShowToast?.(tr("Gép beállításai elmentve", "Machine settings saved"));
      await loadSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast?.(msg);
    } finally {
      setSavingMachine(false);
    }
  };

  const alertsCount = snapshot?.active_alerts.length ?? 0;
  const peers = snapshot?.peers ?? [];
  const selfPeer = useMemo(
    () => peers.find((p) => p.is_self) ?? null,
    [peers]
  );
  const remotePeers = useMemo(
    () => peers.filter((p) => !p.is_self),
    [peers]
  );
  const onlinePeersCount = useMemo(
    () => remotePeers.filter((p) => p.online).length,
    [remotePeers]
  );

  const distinctGroups = useMemo(() => {
    const s = new Set<string>();
    for (const p of peers) {
      if (p.group_name && p.group_name.trim()) {
        s.add(p.group_name.trim());
      }
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [peers]);

  const filteredRemotePeers = useMemo(() => {
    const q = fleetQuery.trim().toLowerCase();
    return remotePeers.filter((p) => {
      if (groupFilter !== "all" && (p.group_name || "").trim() !== groupFilter) {
        return false;
      }
      const theme = getReachabilityTheme(p);
      if (fleetFilter === "own" && p.ownership_kind === "shared") return false;
      if (fleetFilter === "shared" && p.ownership_kind !== "shared") return false;
      if (fleetFilter === "lan" && theme.kind !== "lan" && theme.kind !== "local") return false;
      if (fleetFilter === "internet" && theme.kind !== "internet") return false;
      if (fleetFilter === "offline" && theme.kind !== "offline") return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.custom_name || "").toLowerCase().includes(q) ||
        (p.group_name || "").toLowerCase().includes(q) ||
        (p.owner_name || "").toLowerCase().includes(q) ||
        (p.remote_addr || "").toLowerCase().includes(q) ||
        p.os.toLowerCase().includes(q)
      );
    });
  }, [remotePeers, groupFilter, fleetFilter, fleetQuery]);

  const filteredSoftware = useMemo(() => {
    const list = snapshot?.installed_software ?? [];
    const q = softwareQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.publisher.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
    );
  }, [snapshot?.installed_software, softwareQuery]);

  const activeSpeed = speedResult ?? snapshot?.last_speed_test ?? null;
  const selfDisplayName =
    selfPeer?.custom_name?.trim() || snapshot?.hostname || tr("Ez a gép", "This Machine");
  const selfDeviceKey = selfPeer?.device_id || snapshot?.hostname || "localhost";
  const selfCompany = companies.find((c) => c.id === selfPeer?.owner_company_id);
  const selfContact = contacts.find((c) => c.id === selfPeer?.owner_contact_id);

  const copyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      onShowToast?.(trf("IP másolva: {0}", "IP copied: {0}", [ip]));
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* Clean Header */}
      <div className="vault-header mp-header">
        <div className="vault-title">
          <Activity size={20} color="#0284C7" />
          <div style={{ minWidth: 0 }}>
            <h2>{"MonitorPass"}</h2>
            <p className="muted-sm">
              {snapshot
                ? `${selfDisplayName} · ${snapshot.os_name} ${snapshot.os_version} (${snapshot.arch})`
                : tr(
                    "Gépállapot, hálózati sebesség, szoftverek és biztonsági bővítmények",
                    "Machine telemetry, network speed, software & security plugins"
                  )}
            </p>
          </div>
        </div>
        <div className="vault-actions mp-header-actions">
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
                ? tr("Mérés…", "Testing…")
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

      {/* Scrollable clean tabs */}
      <div className="settings-tabs mp-tabs">
        {(
          [
            [
              "overview",
              trf("Áttekintés & Gépek ({0})", "Overview & Fleet ({0})", [remotePeers.length + 1]),
            ],
            [
              "software",
              trf("Szoftverek ({0})", "Software ({0})", [snapshot?.installed_software_count ?? 0]),
            ],
            ["alerts", trf("Riasztások ({0})", "Alerts ({0})", [alertsCount])],
            [
              "security",
              trf("Biztonság & Pluginok ({0})", "Security & Plugins ({0})", [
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
        ) : tab === "overview" ? (
          <div className="mp-overview-stack">
            {/* 1. HERO CARD: EZ A GÉP */}
            <div
              className="ws-card mp-hero-card"
              style={{ borderTop: `4px solid ${selfPeer?.color || "#2563EB"}` }}
            >
              <div className="mp-hero-top">
                <div className="mp-hero-title-group">
                  <span className="mp-hero-icon" style={{ background: `${selfPeer?.color || "#2563EB"}18`, color: selfPeer?.color || "#2563EB" }}>
                    <Laptop size={20} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="mp-hero-title-row">
                      <h3 className="mp-hero-name">{selfDisplayName}</h3>
                      <span className="pill-badge ok">{tr("Ez a gép", "This machine")}</span>
                      {selfPeer?.group_name && (
                        <span className="pill-badge muted">{selfPeer.group_name}</span>
                      )}
                    </div>
                    <div className="mp-hero-sub">
                      <code>{snapshot.hostname}</code>
                      <span>·</span>
                      <span>{`${snapshot.os_name} ${snapshot.os_version}`}</span>
                      <span>·</span>
                      <span>{trf("Kernel: {0}", "Kernel: {0}", [snapshot.kernel_version || snapshot.arch])}</span>
                      <span>·</span>
                      <span>{trf("Üzemidő: {0}", "Uptime: {0}", [formatUptime(snapshot.uptime_secs)])}</span>
                    </div>
                  </div>
                </div>
                <div className="mp-hero-actions">
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => openEditMachine(selfPeer)}
                  >
                    <Edit3 size={13} />
                    <span>{tr("Elnevezés / Tulajdonos", "Rename / Owner")}</span>
                  </button>
                  {onOpenDrivePass && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => onOpenDrivePass(selfDeviceKey)}
                    >
                      <HardDrive size={13} />
                      <span>{"DrivePass"}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Owner / Company / Authorized Users strip */}
              {(selfCompany || selfContact || selfPeer?.owner_name || (selfPeer?.allowed_contact_ids?.length ?? 0) > 0) && (
                <div className="mp-ownership-row">
                  {(selfCompany || selfContact || selfPeer?.owner_name) && (
                    <span className="pill-badge muted">
                      <Building2 size={12} />{" "}
                      {selfCompany?.name || selfContact?.name || selfPeer?.owner_name}
                    </span>
                  )}
                  {(selfPeer?.allowed_contact_ids?.length ?? 0) > 0 && (
                    <span className="pill-badge">
                      <Users size={12} />{" "}
                      {trf("{0} engedélyezett felhasználó", "{0} authorized users", [
                        selfPeer?.allowed_contact_ids?.length ?? 0,
                      ])}
                    </span>
                  )}
                </div>
              )}

              {/* Hardware Specs & Network Identity Bar */}
              <div className="mp-spec-grid">
                <div className="mp-spec-tile">
                  <span className="mp-spec-label">
                    <Cpu size={12} /> {tr("Processzor & GPU", "Processor & GPU")}
                  </span>
                  <strong className="mp-spec-val">{snapshot.cpu_brand}</strong>
                  <span className="muted-sm">
                    {trf("{0} fizikai / {1} logikai mag · {2}", "{0} physical / {1} logical · {2}", [
                      snapshot.cpu_physical_cores,
                      snapshot.cpu_logical_cores,
                      snapshot.metal_or_gpu,
                    ])}
                  </span>
                </div>

                <div className="mp-spec-tile">
                  <span className="mp-spec-label">
                    <Network size={12} /> {tr("Helyi IP & Hálózati azonosító", "Local IP & Network")}
                  </span>
                  <div className="mp-ip-row">
                    <strong>{snapshot.primary_lan_ip || "127.0.0.1"}</strong>
                    {snapshot.primary_lan_ip && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => copyIp(snapshot.primary_lan_ip!)}
                        title={tr("IP cím másolása", "Copy IP address")}
                      >
                        <Copy size={11} />
                      </button>
                    )}
                  </div>
                  <span className="muted-sm">
                    {snapshot.local_ips && snapshot.local_ips.length > 1
                      ? trf("{0} aktív helyi IP", "{0} local IPs", [snapshot.local_ips.length])
                      : tr("Helyi hálózati (LAN) IPv4 cím", "Local area network IPv4")}
                  </span>
                </div>

                <div className="mp-spec-tile">
                  <span className="mp-spec-label">
                    <Gauge size={12} /> {tr("LAN & Internet sebesség", "LAN & Internet Speed")}
                  </span>
                  <strong className="mp-spec-val">
                    {activeSpeed?.internet_tested && activeSpeed.internet_download_mbps != null
                      ? `${activeSpeed.internet_download_mbps.toFixed(1)} Mbps`
                      : activeSpeed
                      ? tr("Offline / Mérésre vár", "Offline / Waiting")
                      : tr("Kattints a Sebességtesztre", "Click Speed Test")}
                  </strong>
                  <span className="muted-sm">
                    {activeSpeed
                      ? trf("LAN: {0} ms · Lemez: {1} MB/s · Net ping: {2} ms", "LAN: {0} ms · Disk: {1} MB/s · Net ping: {2} ms", [
                          activeSpeed.lan_best_rtt_ms ?? "—",
                          activeSpeed.local_disk_mbps.toFixed(0),
                          activeSpeed.internet_latency_ms ?? "—",
                        ])
                      : trf("{0} aktív hálózati peer", "{0} active mesh peers", [onlinePeersCount])}
                  </span>
                </div>
              </div>

              {/* CPU / RAM / Active NIC Live Gauges */}
              <div className="mp-gauge-grid">
                <div className="mp-gauge-box">
                  <div className="mp-gauge-head">
                    <span>{tr("CPU terhelés", "CPU Load")}</span>
                    <strong>{`${snapshot.cpu_usage_pct.toFixed(1)}%`}</strong>
                  </div>
                  <div className="mp-bar-track">
                    <div
                      className="mp-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.max(2, snapshot.cpu_usage_pct))}%`,
                        background: snapshot.cpu_usage_pct >= snapshot.rules.cpu_used_pct_max ? "#DC2626" : "#2563EB",
                      }}
                    />
                  </div>
                  <span className="muted-sm">
                    {trf("Load avg: {0}", "Load avg: {0}", [
                      snapshot.load_avg.map((v) => v.toFixed(2)).join(" / "),
                    ])}
                  </span>
                </div>

                <div className="mp-gauge-box">
                  <div className="mp-gauge-head">
                    <span>{tr("Memória (RAM)", "Memory (RAM)")}</span>
                    <strong>{`${snapshot.ram_used_pct.toFixed(1)}%`}</strong>
                  </div>
                  <div className="mp-bar-track">
                    <div
                      className="mp-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.max(2, snapshot.ram_used_pct))}%`,
                        background: snapshot.ram_used_pct >= snapshot.rules.ram_used_pct_max ? "#DC2626" : "#059669",
                      }}
                    />
                  </div>
                  <span className="muted-sm">
                    {`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}
                    {snapshot.swap_total_bytes > 0 ? ` · Swap ${fmtBytes(snapshot.swap_used_bytes)}` : ""}
                  </span>
                </div>

                <div className="mp-gauge-box">
                  <div className="mp-gauge-head">
                    <span>{tr("Aktív hálózati forgalom", "Live Network I/O")}</span>
                    <strong>{snapshot.networks[0]?.name || "—"}</strong>
                  </div>
                  {snapshot.networks.length > 0 ? (
                    <div className="mp-nic-mini">
                      {snapshot.networks.slice(0, 2).map((n) => (
                        <div key={n.name} className="mp-nic-row">
                          <code>{n.name}</code>
                          <span>{n.ipv4_addrs?.[0] || ""}</span>
                          <span>{`↓${n.rx_kbps.toFixed(0)} ↑${n.tx_kbps.toFixed(0)} KB/s`}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <span className="muted-sm">{tr("Nincs aktív forgalom", "No active traffic")}</span>
                  )}
                </div>
              </div>

              {snapshot.runtimes.length > 0 && (
                <div className="mp-runtime-strip">
                  <span className="muted-sm">{tr("AI & Fejlesztői futtatók:", "AI & Dev runtimes:")}</span>
                  {snapshot.runtimes.map((rt) => (
                    <code key={rt} className="dict-ref">
                      {rt}
                    </code>
                  ))}
                </div>
              )}

              {/* Local Drives linking directly to DrivePass */}
              <div className="mp-local-drives">
                <div className="mp-section-subhead">
                  <strong>
                    <HardDrive size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {tr("Gép meghajtói (kattints a DrivePass megnyitásához)", "Machine Drives (click to open in DrivePass)")}
                  </strong>
                  <span className="muted-sm">{trf("{0} kötet", "{0} volumes", [snapshot.disks.length])}</span>
                </div>
                <div className="mp-drive-chips">
                  {snapshot.disks.map((d) => {
                    const freePct = Math.max(0, 100 - d.used_pct);
                    const low = freePct < snapshot.rules.disk_free_pct_min;
                    return (
                      <button
                        key={`${d.mount_point}-${d.name}`}
                        type="button"
                        className={`mp-drive-card ${low ? "is-warn" : ""}`}
                        onClick={() => onOpenDrivePass?.(selfDeviceKey, d.mount_point)}
                        disabled={!onOpenDrivePass}
                      >
                        <div className="mp-drive-card-top">
                          <strong>{d.name || d.mount_point}</strong>
                          <span className={`pill-badge ${low ? "danger" : "ok"}`}>
                            {`${d.used_pct.toFixed(0)}%`}
                          </span>
                        </div>
                        <div className="mp-bar-track" style={{ height: 5 }}>
                          <div
                            className="mp-bar-fill"
                            style={{
                              width: `${Math.min(100, Math.max(3, d.used_pct))}%`,
                              background: low ? "#DC2626" : "#0284C7",
                            }}
                          />
                        </div>
                        <div className="mp-drive-card-meta">
                          <code>{d.mount_point}</code>
                          <span>{trf("{0} szabad", "{0} free", [fmtBytes(d.available_bytes)])}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 2. COLOR-CODED FLEET LIST BELOW HERO */}
            <div className="ws-card mp-fleet-section">
              <div className="mp-fleet-header">
                <div>
                  <h3 style={{ margin: 0, fontSize: 15 }}>
                    <Server size={15} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {tr("Csoportosított géplista (Hálózati & Felhasználói állapot)", "Grouped Machine Fleet (Reachability & Ownership)")}
                  </h3>
                  <div className="mp-legend-row">
                    <span className="mp-legend-dot is-lan">{tr("Zöld = Helyi hálózat (LAN)", "Green = Local LAN")}</span>
                    <span className="mp-legend-dot is-inet">{tr("Kék = Internet / P2P", "Blue = Internet / P2P")}</span>
                    <span className="mp-legend-dot is-off">{tr("Szürke = Offline", "Gray = Offline")}</span>
                  </div>
                </div>
                {onOpenSync && (
                  <button type="button" className="btn-sm primary" onClick={onOpenSync}>
                    <Wifi size={13} />
                    <span>{tr("Új gép / P2P párosítás", "Pair Machine")}</span>
                  </button>
                )}
              </div>

              <div className="mp-fleet-filters">
                <div className="mp-search-box">
                  <Search size={13} />
                  <input
                    type="text"
                    value={fleetQuery}
                    onChange={(e) => setFleetQuery(e.target.value)}
                    placeholder={tr("Gép, csoport, tulajdonos vagy IP keresése…", "Search machine, group, owner or IP…")}
                  />
                </div>
                <div className="mp-filter-pills">
                  {(
                    [
                      ["all", tr("Mind", "All")],
                      ["lan", tr("Helyi LAN", "LAN")],
                      ["internet", tr("Internet", "Internet")],
                      ["own", tr("Saját gépek", "My Machines")],
                      ["shared", tr("Megosztott", "Shared")],
                      ["offline", tr("Offline", "Offline")],
                    ] as [FleetOwnershipFilter, string][]
                  ).map(([fid, flabel]) => (
                    <button
                      key={fid}
                      type="button"
                      className={`mp-chip ${fleetFilter === fid ? "active" : ""}`}
                      onClick={() => setFleetFilter(fid)}
                    >
                      {flabel}
                    </button>
                  ))}
                  {distinctGroups.map((g) => (
                    <button
                      key={`grp-${g}`}
                      type="button"
                      className={`mp-chip is-group ${groupFilter === g ? "active" : ""}`}
                      onClick={() => setGroupFilter((prev) => (prev === g ? "all" : g))}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              {filteredRemotePeers.length === 0 ? (
                <div className="pane-empty" style={{ padding: 18 }}>
                  {tr(
                    "Nincs a szűrőnek megfelelő távoli gép. Csatlakoztass egy második gépet P2P-vel vagy böngészd a saját fiókod eszközeit.",
                    "No remote machines match this filter. Pair another device via P2P or link your account."
                  )}
                </div>
              ) : (
                <div className="mp-fleet-grid">
                  {filteredRemotePeers.map((p) => {
                    const theme = getReachabilityTheme(p);
                    const comp = companies.find((c) => c.id === p.owner_company_id);
                    const ownerC = contacts.find((c) => c.id === p.owner_contact_id);
                    const allowedNames = (p.allowed_contact_ids || [])
                      .map((cid) => contacts.find((c) => c.id === cid)?.name)
                      .filter(Boolean) as string[];
                    const dispName = p.custom_name?.trim() || p.name;
                    const devKey = p.device_id || p.name || p.id;
                    return (
                      <div
                        key={`${p.source}-${p.id}`}
                        className={`mp-peer-card is-${theme.kind}`}
                        style={{ borderLeftColor: theme.border }}
                      >
                        <div className="mp-peer-top">
                          <div className="mp-peer-title">
                            <span className={`rdot ${p.online ? "green" : "red"}`} />
                            <div style={{ minWidth: 0 }}>
                              <div className="mp-peer-name-row">
                                <strong>{dispName}</strong>
                                {p.custom_name?.trim() && (
                                  <code className="dict-ref">{p.name}</code>
                                )}
                              </div>
                              <span className="muted-sm">{p.os || "SkillPass Peer"}</span>
                            </div>
                          </div>
                          <div className="mp-peer-badges">
                            <span className={`pill-badge ${theme.badgeClass}`}>
                              {theme.kind === "lan" ? (
                                <>
                                  <Wifi size={11} /> {p.rtt_ms != null ? `LAN · ${p.rtt_ms} ms` : "LAN"}
                                </>
                              ) : theme.kind === "internet" ? (
                                <>
                                  <Globe size={11} /> {tr("Internet / P2P", "Internet / P2P")}
                                </>
                              ) : (
                                tr("Offline", "Offline")
                              )}
                            </span>
                            <span className="pill-badge muted">
                              {p.ownership_kind === "shared"
                                ? tr("Megosztott", "Shared")
                                : tr("Saját gép", "Own")}
                            </span>
                            {p.group_name && <span className="pill-badge">{p.group_name}</span>}
                          </div>
                        </div>

                        <div className="mp-peer-meta">
                          {p.remote_addr && <code className="dict-ref">{p.remote_addr}</code>}
                          {(comp || ownerC || p.owner_name) && (
                            <span className="muted-sm">
                              <Building2 size={11} style={{ verticalAlign: "middle", marginRight: 3 }} />
                              {comp?.name || ownerC?.name || p.owner_name}
                            </span>
                          )}
                          {allowedNames.length > 0 && (
                            <span className="muted-sm">
                              <Users size={11} style={{ verticalAlign: "middle", marginRight: 3 }} />
                              {allowedNames.join(", ")}
                            </span>
                          )}
                        </div>

                        <div className="mp-peer-actions">
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => openEditMachine(p)}
                          >
                            <Edit3 size={12} />{" "}
                            <span>{tr("Csoport / Tulajdonos", "Group / Owner")}</span>
                          </button>
                          {onOpenDrivePass && (
                            <button
                              type="button"
                              className="btn-xs primary"
                              onClick={() => onOpenDrivePass(devKey)}
                            >
                              <HardDrive size={12} /> <span>{"DrivePass"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : tab === "software" ? (
          <div className="vault-list">
            <div className="ws-card mp-software-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <AppWindow size={16} color="#2563EB" />
                <strong>
                  {trf("Telepített szoftverek ({0})", "Installed Software ({0})", [
                    snapshot.installed_software_count ?? 0,
                  ])}
                </strong>
              </div>
              <div className="mp-search-box">
                <Search size={13} />
                <input
                  type="text"
                  value={softwareQuery}
                  onChange={(e) => setSoftwareQuery(e.target.value)}
                  placeholder={tr("Szoftver, kiadó vagy kategória keresése…", "Search app, publisher or category…")}
                />
              </div>
            </div>

            {filteredSoftware.length === 0 ? (
              <div className="ws-card muted-sm">
                {tr("Nincs találat a telepített szoftverek között.", "No installed software matched your query.")}
              </div>
            ) : (
              <div className="mp-software-grid">
                {filteredSoftware.map((sw, idx) => (
                  <div key={`${sw.name}-${idx}`} className="mp-sw-card">
                    <div className="mp-sw-top">
                      <strong>{sw.name}</strong>
                      {sw.version && <code className="dict-ref">{`v${sw.version}`}</code>}
                    </div>
                    <div className="mp-sw-meta">
                      {sw.publisher && <span className="pill-badge muted">{sw.publisher}</span>}
                      {sw.category && <span className="pill-badge">{sw.category}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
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

            <form className="ws-card" onSubmit={handleSaveRules} style={{ display: "grid", gap: 12 }}>
              <strong>{tr("Mikor és hogyan riasztson a rendszer?", "When & How Should Alerts Trigger?")}</strong>
              <div className="mp-rule-toggles">
                <label className="mp-check-item">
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
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={Boolean(rulesDraft.alert_on_peer_offline)}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, alert_on_peer_offline: e.target.checked });
                    }}
                  />
                  <span>{tr("Riasztás, ha egy gép offline lesz", "Alert when a machine goes offline")}</span>
                </label>
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={rulesDraft.notify_in_app !== false}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, notify_in_app: e.target.checked });
                    }}
                  />
                  <span>{tr("Alkalmazáson belüli jelzés & banner", "In-app notification & banner")}</span>
                </label>
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={rulesDraft.audit_on_trigger}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, audit_on_trigger: e.target.checked });
                    }}
                  />
                  <span>{tr("Naplózás a BLAKE3 Audit láncba", "Record into BLAKE3 Audit Chain")}</span>
                </label>
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={Boolean(rulesDraft.notify_talkpass)}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, notify_talkpass: e.target.checked });
                    }}
                  />
                  <span>{tr("Értesítés küldése a TalkPass csatornára", "Send alert message to TalkPass")}</span>
                </label>
                <label className="mp-check-item">
                  <input
                    type="checkbox"
                    checked={rulesDraft.notify_os_badge !== false}
                    onChange={(e) => {
                      setRulesDirty(true);
                      setRulesDraft({ ...rulesDraft, notify_os_badge: e.target.checked });
                    }}
                  />
                  <span>{tr("Jelvény megjelenítése a fejlécben", "Show topbar status badge")}</span>
                </label>
              </div>

              <div className="mp-threshold-grid">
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
            <div className="ws-card mp-security-master">
              <div>
                <strong>{tr("Biztonsági & Vírusvédelmi Plugin Központ", "Security & Antivirus Plugin Hub")}</strong>
                <div className="muted-sm">
                  {tr(
                    "Kapcsold be vagy ki a biztonsági modulokat pluginként (SkillPass Guard, OS védelem, ESET, ClamAV).",
                    "Enable or disable modular security & AV sensors per plugin (SkillPass Guard, OS security, ESET, ClamAV)."
                  )}
                </div>
              </div>
              <label className="mp-switch-label">
                <input
                  type="checkbox"
                  checked={rulesDraft.security_section_enabled !== false}
                  disabled={savingRules}
                  onChange={(e) => {
                    const nextRules = {
                      ...rulesDraft,
                      security_section_enabled: e.target.checked,
                    };
                    setRulesDraft(nextRules);
                    void persistRulesNow(
                      nextRules,
                      e.target.checked
                        ? tr("Biztonsági pluginok engedélyezve", "Security plugins enabled")
                        : tr("Biztonsági szekció szüneteltetve", "Security section paused")
                    );
                  }}
                />
                <span>
                  {rulesDraft.security_section_enabled !== false
                    ? tr("Biztonsági modul aktív", "Security Module Active")
                    : tr("Kikapcsolva", "Disabled")}
                </span>
              </label>
            </div>

            {snapshot.security_sensors.map((s) => {
              const isEnabled = s.enabled !== false && rulesDraft.security_section_enabled !== false;
              const isOk = isEnabled && s.status === "active";
              const isWarn = isEnabled && s.status === "warning";
              return (
                <div
                  key={s.id}
                  className="ws-card"
                  style={{
                    borderLeft: `4px solid ${!isEnabled ? "#CBD5E1" : isOk ? "#059669" : isWarn ? "#D97706" : "#64748B"}`,
                    opacity: isEnabled ? 1 : 0.72,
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
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      {s.installable_plugin && (
                        <span className="pill-badge">
                          {tr("Plugin bővíthető", "Pluggable slot")}
                        </span>
                      )}
                      <span className={`pill-badge ${isOk ? "ok" : isWarn ? "danger" : "muted"}`}>
                        {s.status}
                      </span>
                      <label className="mp-switch-label">
                        <input
                          type="checkbox"
                          checked={s.enabled !== false}
                          disabled={savingRules || rulesDraft.security_section_enabled === false}
                          onChange={(e) => {
                            const nextMap = {
                              ...(rulesDraft.enabled_security_plugins || {}),
                              [s.id]: e.target.checked,
                            };
                            const nextRules = {
                              ...rulesDraft,
                              enabled_security_plugins: nextMap,
                            };
                            setRulesDraft(nextRules);
                            void persistRulesNow(
                              nextRules,
                              trf("{0}: {1}", "{0}: {1}", [
                                s.name,
                                e.target.checked ? tr("Bekapcsolva", "Enabled") : tr("Kikapcsolva", "Disabled"),
                              ])
                            );
                          }}
                        />
                        <span>{s.enabled !== false ? tr("Be", "On") : tr("Ki", "Off")}</span>
                      </label>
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

      {/* Machine Naming / Grouping / Company & Contact Ownership Modal */}
      {editingPeer && (
        <div className="modal-backdrop" onClick={() => setEditingPeer(null)}>
          <div className="modal-box" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <Laptop size={16} style={{ verticalAlign: "middle" }} />{" "}
                {tr("Gép elnevezése, csoportja és tulajdonosa", "Machine Name, Group & Ownership")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setEditingPeer(null)}>
                <X size={16} />
              </button>
            </div>
            <form className="task-modal-form" onSubmit={handleSaveMachine}>
              <label className="modal-field">
                <span>{tr("Host név (rendszer)", "System Hostname")}</span>
                <input className="path-input" value={editingPeer.device_name} disabled />
              </label>
              <label className="modal-field">
                <span>{tr("Egyedi megjelenített név", "Custom Display Name")}</span>
                <input
                  className="path-input"
                  value={editingPeer.custom_name}
                  onChange={(e) => setEditingPeer({ ...editingPeer, custom_name: e.target.value })}
                  placeholder={tr("pl. Fő Vágó Gép", "e.g. Main Studio Workstation")}
                />
              </label>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Csoport", "Group")}</span>
                  <input
                    className="path-input"
                    value={editingPeer.group_name}
                    onChange={(e) => setEditingPeer({ ...editingPeer, group_name: e.target.value })}
                    placeholder={tr("pl. Iroda, Stúdió, Szerverek", "e.g. Office, Studio, Servers")}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Fizikai hely", "Physical Location")}</span>
                  <input
                    className="path-input"
                    value={editingPeer.physical_location}
                    onChange={(e) =>
                      setEditingPeer({ ...editingPeer, physical_location: e.target.value })
                    }
                    placeholder={tr("pl. 2. emelet szerverszekrény", "e.g. Floor 2 Rack")}
                  />
                </label>
              </div>
              <div className="modal-field">
                <span>{tr("Kártya színe", "Card Accent Color")}</span>
                <div className="mp-swatch-row">
                  {DEVICE_SWATCHES.map((col) => (
                    <button
                      key={col}
                      type="button"
                      className={`mp-swatch ${editingPeer.color === col ? "active" : ""}`}
                      style={{ background: col }}
                      onClick={() => setEditingPeer({ ...editingPeer, color: col })}
                      aria-label={col}
                    >
                      {editingPeer.color === col && <Check size={12} color="#fff" />}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Tulajdonos cég (ContactsPass)", "Owner Company")}</span>
                  <select
                    className="path-input"
                    value={editingPeer.owner_company_id}
                    onChange={(e) =>
                      setEditingPeer({ ...editingPeer, owner_company_id: e.target.value })
                    }
                  >
                    <option value="">{tr("— Nincs cég megadva —", "— No company —")}</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Felelős / Tulajdonos személy", "Owner Contact")}</span>
                  <select
                    className="path-input"
                    value={editingPeer.owner_contact_id}
                    onChange={(e) =>
                      setEditingPeer({ ...editingPeer, owner_contact_id: e.target.value })
                    }
                  >
                    <option value="">{tr("— Válassz személyt —", "— Select contact —")}</option>
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {contacts.length > 0 && (
                <div className="modal-field">
                  <span>{tr("Használatra jogosult felhasználók", "Authorized Users (Contacts)")}</span>
                  <div className="mp-allowed-users-list">
                    {contacts.map((c) => {
                      const checked = editingPeer.allowed_contact_ids.includes(c.id);
                      return (
                        <label key={c.id} className="mp-check-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...editingPeer.allowed_contact_ids, c.id]
                                : editingPeer.allowed_contact_ids.filter((id) => id !== c.id);
                              setEditingPeer({ ...editingPeer, allowed_contact_ids: next });
                            }}
                          />
                          <span>{c.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="wizard-foot">
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setEditingPeer(null)}
                >
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-sm primary" disabled={savingMachine}>
                  <Save size={13} />
                  <span>{savingMachine ? tr("Mentés…", "Saving…") : tr("Mentés", "Save")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
