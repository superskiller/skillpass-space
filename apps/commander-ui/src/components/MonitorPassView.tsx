import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AgentShieldPanel } from "./AgentShieldPanel";
import {
  AlertTriangle,
  AppWindow,
  Bell,
  Bug,
  Building2,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Cpu,
  Edit3,
  Eye,
  Flame,
  Gauge,
  Globe,
  HardDrive,
  Laptop,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Monitor,
  Network,
  OctagonX,
  Power,
  Radar,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Store,
  Thermometer,
  Users,
  Wifi,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AppIconBadge as PassAppIconBadge } from "../utils/appIcons";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import { AiRedBinPanel, GovControlTowerPanel } from "./GovControlTowerPanel";
import type {
  AutomationDto,
  CompanyDto,
  ConnectChannelDto,
  ContactDto,
  DeviceDirectoryDto,
  MonitorAlertRuleConfig,
  MonitorPeerLinkDto,
  MonitorProcessesResponseDto,
  MonitorSnapshotDto,
  MonitorSoftwareItemDto,
  MonitorSpeedTestResultDto,
  RemoteMachineTelemetryDto,
} from "../types/api";
import { fmtBytes } from "./FilePane";

interface MonitorPassViewProps {
  isMobile?: boolean;
  focusDeviceKey?: string | null;
  onShowToast?: (msg: string) => void;
  onOpenSync?: () => void;
  onOpenDrivePass?: (deviceKey: string, mountPath?: string) => void;
  onOpenRemotePass?: (deviceKey: string) => void;
  onOpenStore?: () => void;
  onOpenConnectPass?: () => void;
  onOpenAutoPass?: () => void;
}

type MonitorTab = "overview" | "software" | "alerts" | "security" | "control_tower" | "red_bin";
type FleetOwnershipFilter = "all" | "own" | "shared" | "lan" | "internet" | "offline";
type DrillTab = "cpu" | "ram" | "net" | null;
type SoftwareViewMode = "grid" | "list";
type SoftwareFilter = "all" | "running" | "watched";
type SoftwareSort = "running" | "cpu" | "ram" | "name";
type SecurityFilter = "all" | "active" | "warning" | "inactive";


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

function readCachedSnapshot(): MonitorSnapshotDto | null {
  return readViewCache<MonitorSnapshotDto>("monitorpass_v2", 5 * 60_000);
}

function writeCachedSnapshot(data: MonitorSnapshotDto): void {
  writeViewCache("monitorpass_v2", data);
}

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
  const r =
    p.reachability_kind ||
    (p.is_self ? "local" : !p.online ? "offline" : p.connection_kind === "lan" ? "lan" : "internet");
  if (r === "local" || r === "lan") {
    return { kind: r === "local" ? "local" : "lan", border: "#10B981", badgeClass: "ok" };
  }
  if (r === "internet") {
    return { kind: "internet", border: "#0284C7", badgeClass: "primary" };
  }
  return { kind: "offline", border: "#94A3B8", badgeClass: "muted" };
}

const AppIconBadge: React.FC<{ name: string; hasIcon?: boolean }> = ({ name, hasIcon }) => {
  const [failed, setFailed] = useState(false);
  const initials = useMemo(() => {
    const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase() || "AP";
  }, [name]);

  if (hasIcon && !failed) {
    return (
      <img
        src={api.getMonitorAppIconUrl(name)}
        alt={name}
        className="mp-app-icon-img"
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }
  return <span className="mp-app-icon-fallback">{initials}</span>;
};

function getSensorDescription(id: string, tr: (hu: string, en: string) => string): string {
  switch (id) {
    case "skillpass_pq_vault":
      return tr(
        "Poszt-kvantum ML-KEM-768 + X25519 hibrid kulcscserével titkosítja a jelszavakat, API kulcsokat és titkos vault konténereket.",
        "Protects secrets, API keys, and vault containers using post-quantum ML-KEM-768 + X25519 hybrid cryptography."
      );
    case "skillpass_egress_firewall":
      return tr(
        "Ellenőrzi a kimenő hálózati kéréseket. Local-Only (Air-Gapped) módban 100%-ban blokkolja a külső internetes kommunikációt.",
        "Enforces outbound network rules. In Local-Only (Air-Gapped) mode, completely blocks external internet traffic."
      );
    case "macos_xprotect":
      return tr(
        "Az Apple natív rendszerszintű kártevő- és aláírás-ellenőrző motorja, amely valós időben szűri az ismert fenyegetéseket.",
        "Apple native system malware scanner validating app signatures and blocking known malicious binaries in real time."
      );
    case "macos_filevault":
      return tr(
        "XTS-AES-256 teljes lemeztitkosítás a gépen lévő összes fájl, jegyzet és gyorsítótár fizikai eltulajdonítás elleni védelmére.",
        "Full-disk XTS-AES-256 encryption protecting all local files, notes, and caches against physical theft."
      );
    case "macos_firewall":
      return tr(
        "Bejövő hálózati kapcsolatok alkalmazásonkénti szűrése a nem kívánt portok és távoli hozzáférések blokkolására.",
        "Per-application incoming firewall blocking unauthorized ports and unexpected remote network connections."
      );
    case "eset_endpoint_plugin":
      return tr(
        "Vállalati ESET Endpoint / Cyber Security valós idejű vírusvédelmi szenzor — ha telepítve van, azonnal csatlakozik a riasztásokhoz.",
        "Enterprise ESET Endpoint / Cyber Security real-time antivirus sensor — integrates automatically when detected."
      );
    case "clamav_local_plugin":
      return tr(
        "100% offline, felhőmentes nyílt forrású víruskereső modul érzékeny dokumentumok és letöltések helyi ellenőrzésére.",
        "100% offline Zero-Cloud open-source malware engine for scanning sensitive documents and downloads locally."
      );
    default:
      return tr(
        "Rendszerszintű vagy bővíthető biztonsági szenzor valós idejű állapotfigyeléssel.",
        "System-level or pluggable security protection module with live status telemetry."
      );
  }
}

function getSensorVisual(
  id: string,
  isOk: boolean,
  isWarn: boolean
): { bg: string; color: string; Icon: React.ComponentType<{ size?: number; color?: string }> } {
  if (id === "skillpass_pq_vault") {
    return { bg: "rgba(124, 58, 237, 0.14)", color: "#7c3aed", Icon: Lock };
  }
  if (id === "skillpass_egress_firewall") {
    return { bg: "rgba(37, 99, 235, 0.14)", color: "#2563eb", Icon: Flame };
  }
  if (id === "macos_filevault") {
    return { bg: "rgba(13, 148, 136, 0.14)", color: "#0d9488", Icon: HardDrive };
  }
  if (id === "macos_firewall") {
    return { bg: "rgba(217, 119, 6, 0.14)", color: "#d97706", Icon: Radar };
  }
  if (id === "eset_endpoint_plugin" || id === "clamav_local_plugin") {
    return {
      bg: isOk ? "rgba(5, 150, 105, 0.14)" : "rgba(99, 102, 241, 0.14)",
      color: isOk ? "#059669" : "#6366f1",
      Icon: Bug,
    };
  }
  return {
    bg: isOk ? "rgba(5, 150, 105, 0.14)" : isWarn ? "rgba(217, 119, 6, 0.14)" : "rgba(100, 116, 139, 0.14)",
    color: isOk ? "#059669" : isWarn ? "#d97706" : "#64748b",
    Icon: isOk ? ShieldCheck : isWarn ? ShieldAlert : Shield,
  };
}

export const MonitorPassView: React.FC<MonitorPassViewProps> = ({
  isMobile = false,
  focusDeviceKey = null,
  onShowToast,
  onOpenSync,
  onOpenDrivePass,
  onOpenRemotePass,
  onOpenStore,
  onOpenConnectPass,
  onOpenAutoPass,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const initialCached = useMemo(() => readCachedSnapshot(), []);
  const [tab, setTab] = useState<MonitorTab>("overview");
  const [selectedDeviceKey, setSelectedDeviceKey] = useState<string>(focusDeviceKey || "self");
  const [remoteTelemetry, setRemoteTelemetry] = useState<RemoteMachineTelemetryDto | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [snapshot, setSnapshot] = useState<MonitorSnapshotDto | null>(initialCached);
  const [usingCache, setUsingCache] = useState<boolean>(Boolean(initialCached));
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>([]);
  const [companies, setCompanies] = useState<CompanyDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [connectChannels, setConnectChannels] = useState<ConnectChannelDto[]>([]);
  const [automations, setAutomations] = useState<AutomationDto[]>([]);
  const [speedResult, setSpeedResult] = useState<MonitorSpeedTestResultDto | null>(
    initialCached?.last_speed_test ?? null
  );
  const [rulesDraft, setRulesDraft] = useState<MonitorAlertRuleConfig>(
    initialCached?.rules ?? {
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
      watched_apps: [],
      alert_channel_ids: [],
    }
  );
  const [rulesDirty, setRulesDirty] = useState(false);
  const [loading, setLoading] = useState(!initialCached);
  const [busySpeed, setBusySpeed] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Drill-down CPU / RAM / Network processes & sockets
  const [drillTab, setDrillTab] = useState<DrillTab>(null);
  const [procsData, setProcsData] = useState<MonitorProcessesResponseDto | null>(null);
  const [procsLoading, setProcsLoading] = useState(false);

  // Task Manager-style rolling 60-sample live performance telemetry
  type PerfSample = {
    ts: number;
    cpu: number;
    ram: number;
    netKbps: number;
    gpus: number[];
  };
  const [perfHistory, setPerfHistory] = useState<PerfSample[]>([]);
  const [perfChannel, setPerfChannel] = useState<string>("gpu:0");

  // Filters & Software controls
  const [fleetFilter, setFleetFilter] = useState<FleetOwnershipFilter>("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [fleetQuery, setFleetQuery] = useState("");
  const [softwareQuery, setSoftwareQuery] = useState("");
  const [softwareView, setSoftwareView] = useState<SoftwareViewMode>("grid");
  const [softwareFilter, setSoftwareFilter] = useState<SoftwareFilter>("all");
  const [softwarePublisher, setSoftwarePublisher] = useState<string>("all");
  const [softwareSort, setSoftwareSort] = useState<SoftwareSort>("running");
  const [securityFilter, setSecurityFilter] = useState<SecurityFilter>("all");

  // Owner-gated process termination state & confirmation modal
  const [busyTerminateKey, setBusyTerminateKey] = useState<string | null>(null);
  const [confirmTerminateTarget, setConfirmTerminateTarget] = useState<{
    pids: number[];
    appName: string;
    mode: "graceful" | "force";
  } | null>(null);

  // Disable confirmation modal for security sensors
  const [confirmDisableTarget, setConfirmDisableTarget] = useState<{
    kind: "master" | "sensor";
    sensorId?: string;
    label: string;
  } | null>(null);

  // Machine edit modal
  const [editingPeer, setEditingPeer] = useState<{
    id: string;
    peer_id?: string;
    is_remote_lan?: boolean;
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
      const [next, devs, comps, cnts, chs, autos] = await Promise.all([
        api.getMonitorSnapshot(),
        api.listDevices().catch(() => [] as DeviceDirectoryDto[]),
        api.listCompanies().catch(() => [] as CompanyDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
        api.listConnectChannels().catch(() => [] as ConnectChannelDto[]),
        api.listAutomations().catch(() => [] as AutomationDto[]),
      ]);
      setSnapshot(next);
      writeCachedSnapshot(next);
      setUsingCache(false);
      setPerfHistory((prev) => {
        const netSum = (next.networks || []).reduce((acc, n) => acc + (n.rx_kbps || 0) + (n.tx_kbps || 0), 0);
        const gpuUtils = (next.accelerators || []).map((a) => {
          if (a.utilization_pct != null) return Math.max(0, Math.min(100, a.utilization_pct));
          if (a.vram_total_mb && a.vram_used_mb != null) {
            return Math.min(100, Math.round((a.vram_used_mb / a.vram_total_mb) * 100));
          }
          return 0;
        });
        const sample: PerfSample = {
          ts: Date.now(),
          cpu: Math.max(0, Math.min(100, next.cpu_usage_pct || 0)),
          ram: Math.max(0, Math.min(100, next.ram_used_pct || 0)),
          netKbps: netSum,
          gpus: gpuUtils,
        };
        const appended = [...prev, sample];
        return appended.length > 60 ? appended.slice(appended.length - 60) : appended;
      });
      if ((!next.accelerators || next.accelerators.length === 0) && perfChannel.startsWith("gpu:")) {
        setPerfChannel("cpu");
      }
      setDevices(devs);
      setCompanies(comps);
      setContacts(cnts);
      setConnectChannels(chs);
      setAutomations(autos);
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
    const timer = window.setInterval(loadSnapshot, tab === "overview" ? 2500 : 6000);
    return () => window.clearInterval(timer);
  }, [loadSnapshot, tab]);

  useEffect(() => {
    if (focusDeviceKey) {
      setTab("overview");
    }
  }, [focusDeviceKey]);

  const loadProcessesDrill = useCallback(async () => {
    setProcsLoading(true);
    try {
      const res = await api.getMonitorProcesses();
      setProcsData(res);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setProcsLoading(false);
    }
  }, [onShowToast]);

  const openDrill = (nextTab: Exclude<DrillTab, null>) => {
    if (drillTab === nextTab) {
      setDrillTab(null);
      return;
    }
    setDrillTab(nextTab);
    void loadProcessesDrill();
  };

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

  const toggleSmartWatchApp = (sw: MonitorSoftwareItemDto) => {
    const cur = rulesDraft.watched_apps || [];
    const exists = cur.some((w) => w.toLowerCase() === sw.name.toLowerCase());
    const nextWatched = exists
      ? cur.filter((w) => w.toLowerCase() !== sw.name.toLowerCase())
      : [...cur, sw.name];
    const nextRules = { ...rulesDraft, watched_apps: nextWatched };
    setRulesDraft(nextRules);
    void persistRulesNow(
      nextRules,
      exists
        ? trf("{0} figyelése leállítva", "Stopped smart watch for {0}", [sw.name])
        : trf("{0} okos figyelése aktív", "Smart watch active for {0}", [sw.name])
    );
  };

  const openEditMachine = (peer: MonitorPeerLinkDto | null, isRemoteLan = false) => {
    const devMatch = devices.find(
      (d) =>
        (peer?.device_id && d.id === peer.device_id) ||
        (peer && (d.peer_id === peer.id || d.device_name.toLowerCase() === peer.name.toLowerCase())) ||
        (!peer && snapshot && d.device_name.toLowerCase() === snapshot.hostname.toLowerCase())
    );
    const rawHost = peer?.name || snapshot?.hostname || "local-host";
    setEditingPeer({
      id: devMatch?.id || peer?.device_id || "",
      peer_id: peer?.id,
      is_remote_lan: isRemoteLan,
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
      if (editingPeer.is_remote_lan && editingPeer.peer_id) {
        const res = await api.remoteUpdateMonitorPeer(editingPeer.peer_id, {
          is_lan: true,
          device_id: editingPeer.id || undefined,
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
        });
        setEditingPeer(null);
        onShowToast?.(
          res.delivered_p2p
            ? tr("Távoli LAN gép frissítve (Iroh P2P)", "Remote LAN machine updated over Iroh P2P")
            : res.note || tr("Gép beállításai elmentve", "Machine settings saved")
        );
      } else {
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
      }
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
  const selfPeer = useMemo(() => peers.find((p) => p.is_self) ?? null, [peers]);
  const remotePeers = useMemo(() => peers.filter((p) => !p.is_self), [peers]);

  // Sync external focusDeviceKey into selector
  useEffect(() => {
    if (!focusDeviceKey) return;
    if (
      focusDeviceKey === "self" ||
      focusDeviceKey === snapshot?.hostname ||
      focusDeviceKey === selfPeer?.device_id
    ) {
      setSelectedDeviceKey("self");
    } else {
      setSelectedDeviceKey(focusDeviceKey);
    }
  }, [focusDeviceKey, selfPeer?.device_id, snapshot?.hostname]);

  // Live 3-second polling when viewing a remote machine's streamed telemetry
  useEffect(() => {
    if (selectedDeviceKey === "self") {
      setRemoteTelemetry(null);
      setRemoteLoading(false);
      return;
    }
    let cancelled = false;
    setRemoteLoading(true);
    const poll = async () => {
      try {
        const dto = await api.getMonitorPeerTelemetry(selectedDeviceKey);
        if (!cancelled) setRemoteTelemetry(dto);
      } catch {
        // keep last reading
      } finally {
        if (!cancelled) setRemoteLoading(false);
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedDeviceKey]);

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
      if ((p.name || "").trim().toLowerCase() === "localhost" && !p.online) {
        return false;
      }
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

  const distinctPublishers = useMemo(() => {
    const s = new Set<string>();
    for (const sw of snapshot?.installed_software ?? []) {
      if (sw.publisher && sw.publisher.trim()) {
        s.add(sw.publisher.trim());
      }
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [snapshot?.installed_software]);

  const watchedCount = useMemo(
    () => (snapshot?.installed_software ?? []).filter((s) => s.smart_watch).length,
    [snapshot?.installed_software]
  );

  const filteredSoftware = useMemo(() => {
    const list = snapshot?.installed_software ?? [];
    const q = softwareQuery.trim().toLowerCase();
    const filtered = list.filter((s) => {
      if (softwareFilter === "running" && !s.is_running) return false;
      if (softwareFilter === "watched" && !s.smart_watch) return false;
      if (softwarePublisher !== "all" && (s.publisher || "").trim() !== softwarePublisher) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.publisher.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (softwareSort === "cpu") {
        return (b.cpu_pct ?? 0) - (a.cpu_pct ?? 0) || a.name.localeCompare(b.name);
      }
      if (softwareSort === "ram") {
        return (b.memory_bytes ?? 0) - (a.memory_bytes ?? 0) || a.name.localeCompare(b.name);
      }
      if (softwareSort === "running") {
        const rDiff = Number(Boolean(b.is_running)) - Number(Boolean(a.is_running));
        if (rDiff !== 0) return rDiff;
        return (b.cpu_pct ?? 0) - (a.cpu_pct ?? 0) || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
    return sorted;
  }, [snapshot?.installed_software, softwareQuery, softwareFilter, softwarePublisher, softwareSort]);

  const executeTerminateProcess = async (
    pids: number[],
    appName: string,
    mode: "graceful" | "force"
  ) => {
    const key = `${appName}-${mode}`;
    setBusyTerminateKey(key);
    try {
      const res = await api.terminateMonitorProcess({
        pids,
        app_name: appName,
        mode,
      });
      onShowToast?.(res.message);
      await Promise.all([loadSnapshot(), drillTab ? loadProcessesDrill() : Promise.resolve()]);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyTerminateKey(null);
      setConfirmTerminateTarget(null);
    }
  };

  const filteredSensors = useMemo(() => {
    const sensors = snapshot?.security_sensors ?? [];
    return sensors.filter((s) => {
      const isEnabled = s.enabled !== false && rulesDraft.security_section_enabled !== false;
      if (securityFilter === "active") return isEnabled && s.status === "active";
      if (securityFilter === "warning") return isEnabled && s.status === "warning";
      if (securityFilter === "inactive") return !isEnabled || s.status === "not_installed" || s.status === "inactive";
      return true;
    });
  }, [snapshot?.security_sensors, securityFilter, rulesDraft.security_section_enabled]);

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

  const applyConfirmDisable = () => {
    if (!confirmDisableTarget) return;
    if (confirmDisableTarget.kind === "master") {
      const nextRules = { ...rulesDraft, security_section_enabled: false };
      setRulesDraft(nextRules);
      setConfirmDisableTarget(null);
      void persistRulesNow(
        nextRules,
        tr("Biztonsági szekció szüneteltetve", "Security section paused")
      );
    } else if (confirmDisableTarget.sensorId) {
      const nextMap = {
        ...(rulesDraft.enabled_security_plugins || {}),
        [confirmDisableTarget.sensorId]: false,
      };
      const nextRules = { ...rulesDraft, enabled_security_plugins: nextMap };
      setRulesDraft(nextRules);
      const label = confirmDisableTarget.label;
      setConfirmDisableTarget(null);
      void persistRulesNow(
        nextRules,
        trf("{0}: {1}", "{0}: {1}", [label, tr("Kikapcsolva", "Disabled")])
      );
    }
  };

  const connMedium = snapshot?.connection_medium || "lan";

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* NotesPass-grade Clean Header (NO top-right speed test) */}
      <div className="vault-header mp-header-notes-style">
        <div className="vault-title">
          <PassAppIconBadge appId="monitorpass" size="lg" />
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
          {usingCache && (
            <span className="pill-badge muted">
              {tr("Gyorsítótár", "Cached")}
            </span>
          )}
          <span className={`pill-badge ${alertsCount > 0 ? "danger" : "ok"}`}>
            {alertsCount > 0
              ? trf("{0} riasztás", "{0} alerts", [alertsCount])
              : tr("Minden normál", "All nominal")}
          </span>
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

      {/* Prominent NotesPass-style Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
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
            ["control_tower", tr("Control Tower", "Control Tower")],
            ["red_bin", tr("AI Red Bin", "AI Red Bin")],
          ] as [MonitorTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`sp-pill-tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="vault-body">
        {loading && !snapshot ? (
          /* Skeleton-First Loading Screen */
          <div className="mp-overview-stack" data-testid="monitor-skeleton">
            <div className="sp-surface-card">
              <div className="sp-skeleton" style={{ height: 28, width: "42%" }} />
              <div className="sp-skeleton" style={{ height: 16, width: "68%" }} />
              <div className="mp-spec-grid">
                <div className="sp-skeleton" style={{ height: 84 }} />
                <div className="sp-skeleton" style={{ height: 84 }} />
                <div className="sp-skeleton" style={{ height: 84 }} />
              </div>
              <div className="mp-gauge-grid">
                <div className="sp-skeleton" style={{ height: 74 }} />
                <div className="sp-skeleton" style={{ height: 74 }} />
                <div className="sp-skeleton" style={{ height: 74 }} />
              </div>
            </div>
            <div className="sp-surface-card">
              <div className="sp-skeleton" style={{ height: 24, width: "36%" }} />
              <div className="mp-fleet-grid">
                <div className="sp-skeleton" style={{ height: 96 }} />
                <div className="sp-skeleton" style={{ height: 96 }} />
              </div>
            </div>
          </div>
        ) : !snapshot ? (
          <div className="pane-empty">
            {tr("Nem érhető el a gépi telemetria.", "Machine telemetry unavailable.")}
          </div>
        ) : tab === "overview" ? (
          <div className="mp-overview-stack">
            {/* Machine Selector Strip (Switch seamlessly between This Machine & Remote Fleet Peers) */}
            <div className="mp-machine-strip" role="tablist" aria-label={tr("Gépek kiválasztása", "Select machine")}>
              <button
                type="button"
                role="tab"
                aria-selected={selectedDeviceKey === "self"}
                className={`mp-machine-chip ${selectedDeviceKey === "self" ? "active" : ""}`}
                onClick={() => setSelectedDeviceKey("self")}
              >
                <span className="mp-machine-dot online" />
                <Laptop size={13} />
                <span>{selfDisplayName}</span>
                <span className="pill-badge ok" style={{ fontSize: 10 }}>{tr("Ez a gép", "Local")}</span>
              </button>
              {remotePeers.map((rp) => {
                const key = rp.device_id || rp.name || rp.id;
                const active = selectedDeviceKey === key;
                const disp = rp.custom_name?.trim() || rp.name;
                return (
                  <button
                    key={rp.id || key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`mp-machine-chip ${active ? "active" : ""}`}
                    onClick={() => setSelectedDeviceKey(key)}
                  >
                    <span className={`mp-machine-dot ${rp.online ? "online" : ""}`} />
                    <Server size={13} />
                    <span>{disp}</span>
                  </button>
                );
              })}
            </div>

            {selectedDeviceKey !== "self" ? (
              (() => {
                const peerMeta =
                  remotePeers.find((p) => (p.device_id || p.name || p.id) === selectedDeviceKey) || null;
                const titleName =
                  peerMeta?.custom_name?.trim() || remoteTelemetry?.hostname || peerMeta?.name || selectedDeviceKey;
                const isLive = Boolean(remoteTelemetry?.live_telemetry);
                return (
                  <>
                    <div className="sp-surface-card mp-compact-bar">
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <PassAppIconBadge appId="remotepass" size="md" />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ fontSize: 15 }}>{titleName}</strong>
                            <span className={`pill-badge ${isLive ? "ok" : peerMeta?.online ? "primary" : "muted"}`}>
                              {isLive
                                ? tr("Élő telemetria stream", "Live Telemetry Stream")
                                : peerMeta?.online
                                  ? tr("Online · Alapadatok", "Online · Basic info")
                                  : tr("Offline", "Offline")}
                            </span>
                            <span
                              className="pill-badge warn"
                              title={tr(
                                "Mt. 11/A. § figyelmeztetés: távoli munkahelyi gépfigyelés kizárólag előzetes munkavállalói tájékoztatással, arányossági vizsgálattal és jogos célból végezhető.",
                                "Labor law notice (HU Mt. 11/A. § / GDPR): remote employee device monitoring requires prior notice, proportionality, and a lawful purpose."
                              )}
                            >
                              {tr("Mt. 11/A. § · Távoli figyelés", "Notice · Remote Monitoring")}
                            </span>
                          </div>
                          <div className="muted-sm">
                            {[
                              remoteTelemetry?.os_name || peerMeta?.os,
                              remoteTelemetry?.primary_lan_ip || peerMeta?.remote_addr || "",
                              remoteTelemetry?.uptime_secs ? formatUptime(remoteTelemetry.uptime_secs) : "",
                            ]
                              .filter(Boolean)
                              .join(" · ") || tr("Távoli gép adatok betöltése…", "Loading remote machine info…")}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {onOpenRemotePass && (
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => onOpenRemotePass(selectedDeviceKey)}
                          >
                            <Monitor size={13} />
                            <span>{tr("Távoli asztal (RemotePass)", "Remote Control")}</span>
                          </button>
                        )}
                        {onOpenDrivePass && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => onOpenDrivePass(peerMeta?.device_id || peerMeta?.name || selectedDeviceKey)}
                          >
                            <HardDrive size={13} />
                            <span>{tr("Meghajtók (DrivePass)", "Drives")}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mp-compact-stat-grid">
                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("CPU terhelés", "CPU")}</span>
                          <Cpu size={14} color="#2563EB" />
                        </div>
                        <div className="mp-compact-stat-val">
                          {isLive ? `${remoteTelemetry!.cpu_usage_pct.toFixed(1)}%` : "—"}
                        </div>
                        <div className="mp-bar-track">
                          <div
                            className="mp-bar-fill"
                            style={{
                              width: `${isLive ? Math.min(100, Math.max(2, remoteTelemetry!.cpu_usage_pct)) : 0}%`,
                              background: "#2563EB",
                            }}
                          />
                        </div>
                        <span className="muted-sm">
                          {remoteTelemetry?.cpu_brand || tr("Nincs még élő stream", "Awaiting stream")}
                        </span>
                      </div>

                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("Memória (RAM)", "Memory")}</span>
                          <Layers size={14} color="#059669" />
                        </div>
                        <div className="mp-compact-stat-val">
                          {isLive ? `${remoteTelemetry!.ram_used_pct.toFixed(1)}%` : "—"}
                        </div>
                        <div className="mp-bar-track">
                          <div
                            className="mp-bar-fill"
                            style={{
                              width: `${isLive ? Math.min(100, Math.max(2, remoteTelemetry!.ram_used_pct)) : 0}%`,
                              background: "#059669",
                            }}
                          />
                        </div>
                        <span className="muted-sm">
                          {isLive
                            ? `${fmtBytes(remoteTelemetry!.ram_used_bytes)} / ${fmtBytes(remoteTelemetry!.ram_total_bytes)}`
                            : "—"}
                        </span>
                      </div>

                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("GPU / AI Gyorsító", "GPU / AI")}</span>
                          <Zap size={14} color="#7C3AED" />
                        </div>
                        <div className="mp-compact-stat-val" style={{ fontSize: 15 }}>
                          {remoteTelemetry?.accelerators?.[0]?.utilization_pct != null
                            ? `${remoteTelemetry.accelerators[0].utilization_pct.toFixed(0)}%`
                            : remoteTelemetry?.metal_or_gpu
                              ? tr("Aktív", "Detected")
                              : "—"}
                        </div>
                        <span className="muted-sm">
                          {remoteTelemetry?.metal_or_gpu || tr("Nincs GPU adat", "No GPU data")}
                        </span>
                      </div>

                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("Hőmérséklet", "Thermal")}</span>
                          <Thermometer size={14} color="#D97706" />
                        </div>
                        <div className="mp-compact-stat-val">
                          {remoteTelemetry?.cpu_temp_celsius != null
                            ? `${remoteTelemetry.cpu_temp_celsius.toFixed(1)} °C`
                            : "—"}
                        </div>
                        <span className="muted-sm">
                          {remoteTelemetry?.gpu_temp_celsius != null
                            ? `GPU: ${remoteTelemetry.gpu_temp_celsius.toFixed(1)} °C`
                            : tr("Élő hűtési állapot", "Thermal sensor")}
                        </span>
                      </div>

                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("Hálózat", "Network")}</span>
                          <Network size={14} color="#0284C7" />
                        </div>
                        <div className="mp-compact-stat-val" style={{ fontSize: 16 }}>
                          {isLive
                            ? `↓${remoteTelemetry!.rx_kbps.toFixed(0)} ↑${remoteTelemetry!.tx_kbps.toFixed(0)} KB/s`
                            : peerMeta?.rtt_ms != null
                              ? `${peerMeta.rtt_ms} ms`
                              : "—"}
                        </div>
                        <span className="muted-sm">
                          {remoteTelemetry?.primary_lan_ip || peerMeta?.remote_addr || "LAN / P2P"}
                        </span>
                      </div>

                      <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                        <div className="mp-compact-stat-head">
                          <span>{tr("Meghajtók", "Drives")}</span>
                          <HardDrive size={14} color="#0891B2" />
                        </div>
                        <div className="mp-compact-stat-val">
                          {remoteTelemetry?.disks?.length ?? 0}
                        </div>
                        <span className="muted-sm">
                          {onOpenDrivePass
                            ? tr("Kattints fenn a DrivePass-ra a megnyitáshoz", "Click Drives above to open in DrivePass")
                            : tr("Csatolt kötetek", "Attached volumes")}
                        </span>
                      </div>
                    </div>

                    {!isLive && !remoteLoading && (
                      <div className="sp-surface-card muted-sm" style={{ padding: 12 }}>
                        {tr(
                          "A távoli gép még nem küldött friss telemetria-csomagot (frissítsd a távoli gépet v2.33.0+-ra és győződj meg róla, hogy a P2P szinkron aktív).",
                          "No fresh live telemetry received from this peer yet (update the remote host to v2.33.0+ with active P2P sync)."
                        )}
                      </div>
                    )}

                    {(remoteTelemetry?.disks?.length ?? 0) > 0 && (
                      <div className="sp-surface-card" style={{ padding: 14 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <strong style={{ fontSize: 13 }}>{tr("Távoli meghajtók", "Remote Drives")}</strong>
                          {onOpenDrivePass && (
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => onOpenDrivePass(peerMeta?.device_id || peerMeta?.name || selectedDeviceKey)}
                            >
                              {tr("Megnyitás DrivePass-ban →", "Open in DrivePass →")}
                            </button>
                          )}
                        </div>
                        <div className="mp-compact-stat-grid">
                          {remoteTelemetry!.disks.map((dk) => (
                            <div key={dk.mount_path || dk.name} className="mp-compact-stat-card" style={{ padding: 10 }}>
                              <div className="mp-compact-stat-head">
                                <span>{dk.name}</span>
                                <span>{`${dk.used_pct.toFixed(0)}%`}</span>
                              </div>
                              <div className="mp-bar-track">
                                <div className="mp-bar-fill" style={{ width: `${Math.min(100, Math.max(2, dk.used_pct))}%`, background: dk.used_pct >= 90 ? "#DC2626" : "#0891B2" }} />
                              </div>
                              <span className="muted-sm">{`${fmtBytes(dk.used_bytes)} / ${fmtBytes(dk.total_bytes)}`}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()
            ) : (
            <>
            {/* Compact Selected Machine Bar (Replaces oversized hero banner) */}
            <div className="sp-surface-card mp-compact-bar">
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <PassAppIconBadge appId="monitorpass" size="md" />
                <div style={{ minWidth: 0 }}>
                  <div className="mp-hero-title-row">
                    <strong style={{ fontSize: 15.5 }}>{selfDisplayName}</strong>
                    <span className="pill-badge ok">{tr("Ez a gép", "This machine")}</span>
                    {selfPeer?.group_name && <span className="pill-badge muted">{selfPeer.group_name}</span>}
                  </div>
                  <div className="mp-hero-sub">
                    <code>{snapshot.hostname}</code>
                    <span>·</span>
                    <span>{`${snapshot.os_name} ${snapshot.os_version}`}</span>
                    <span>·</span>
                    <span>{snapshot.primary_lan_ip || "127.0.0.1"}</span>
                    <span>·</span>
                    <span>{trf("Üzemidő: {0}", "Uptime: {0}", [formatUptime(snapshot.uptime_secs)])}</span>
                  </div>
                </div>
              </div>
              <div className="mp-hero-actions">
                <button type="button" className="btn-sm" onClick={() => openEditMachine(selfPeer, false)}>
                  <Edit3 size={13} />
                  <span>{tr("Elnevezés / Tulajdonos", "Rename / Owner")}</span>
                </button>
                {onOpenRemotePass && (
                  <button type="button" className="btn-sm" onClick={() => onOpenRemotePass(selfDeviceKey)}>
                    <Monitor size={13} />
                    <span>{"RemotePass"}</span>
                  </button>
                )}
                {onOpenDrivePass && (
                  <button type="button" className="btn-sm primary" onClick={() => onOpenDrivePass(selfDeviceKey)}>
                    <HardDrive size={13} />
                    <span>{"DrivePass"}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Compact Equal-Weight Telemetry Cards (GPU, CPU, RAM, Temp, Network, Drives) */}
            <div className="mp-compact-stat-grid">
              <button
                type="button"
                className={`mp-compact-stat-card ${drillTab === "cpu" ? "is-open" : ""}`}
                onClick={() => openDrill("cpu")}
              >
                <div className="mp-compact-stat-head">
                  <span>{tr("CPU terhelés", "CPU")}</span>
                  <Cpu size={14} color="#2563EB" />
                </div>
                <div className="mp-compact-stat-val">{`${snapshot.cpu_usage_pct.toFixed(1)}%`}</div>
                <div className="mp-bar-track">
                  <div
                    className="mp-bar-fill"
                    style={{
                      width: `${Math.min(100, Math.max(2, snapshot.cpu_usage_pct))}%`,
                      background: snapshot.cpu_usage_pct >= snapshot.rules.cpu_used_pct_max ? "#DC2626" : "#2563EB",
                    }}
                  />
                </div>
                <span className="muted-sm">{`${snapshot.cpu_physical_cores}C / ${snapshot.cpu_logical_cores}T${snapshot.cpu_freq_ghz ? ` · ${snapshot.cpu_freq_ghz.toFixed(2)} GHz` : ""}`}</span>
              </button>

              <button
                type="button"
                className={`mp-compact-stat-card ${drillTab === "ram" ? "is-open" : ""}`}
                onClick={() => openDrill("ram")}
              >
                <div className="mp-compact-stat-head">
                  <span>{tr("Memória (RAM)", "Memory")}</span>
                  <Layers size={14} color="#059669" />
                </div>
                <div className="mp-compact-stat-val">{`${snapshot.ram_used_pct.toFixed(1)}%`}</div>
                <div className="mp-bar-track">
                  <div
                    className="mp-bar-fill"
                    style={{
                      width: `${Math.min(100, Math.max(2, snapshot.ram_used_pct))}%`,
                      background: snapshot.ram_used_pct >= snapshot.rules.ram_used_pct_max ? "#DC2626" : "#059669",
                    }}
                  />
                </div>
                <span className="muted-sm">{`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}</span>
              </button>

              <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                <div className="mp-compact-stat-head">
                  <span>{tr("GPU / AI Gyorsító", "GPU / AI")}</span>
                  <Zap size={14} color="#7C3AED" />
                </div>
                <div className="mp-compact-stat-val">
                  {snapshot.accelerators?.[0]?.utilization_pct != null
                    ? `${snapshot.accelerators[0].utilization_pct.toFixed(0)}%`
                    : (snapshot.total_vram_gb ?? 0) > 0
                      ? `${(snapshot.total_vram_gb ?? 0).toFixed(0)} GB`
                      : tr("Aktív", "Ready")}
                </div>
                <div className="mp-bar-track">
                  <div
                    className="mp-bar-fill"
                    style={{
                      width: `${Math.min(100, Math.max(4, snapshot.accelerators?.[0]?.utilization_pct ?? 12))}%`,
                      background: "#7C3AED",
                    }}
                  />
                </div>
                <span className="muted-sm truncate">{snapshot.accelerators?.[0]?.name || snapshot.metal_or_gpu}</span>
              </div>

              <div className="mp-compact-stat-card" style={{ cursor: "default" }}>
                <div className="mp-compact-stat-head">
                  <span>{tr("Hőmérséklet", "Thermal")}</span>
                  <Thermometer size={14} color="#D97706" />
                </div>
                <div className="mp-compact-stat-val">
                  {snapshot.thermal_celsius != null
                    ? `${snapshot.thermal_celsius.toFixed(1)} °C`
                    : snapshot.thermal_label || tr("Normál", "Nominal")}
                </div>
                <div className="mp-bar-track">
                  <div
                    className="mp-bar-fill"
                    style={{
                      width: `${snapshot.thermal_celsius != null ? Math.min(100, Math.max(8, snapshot.thermal_celsius)) : 28}%`,
                      background: (snapshot.thermal_celsius ?? 0) >= 82 ? "#DC2626" : (snapshot.thermal_celsius ?? 0) >= 68 ? "#D97706" : "#10B981",
                    }}
                  />
                </div>
                <span className="muted-sm">{snapshot.thermal_label || tr("Hővédelem optimális", "Nominal envelope")}</span>
              </div>

              <button
                type="button"
                className={`mp-compact-stat-card ${drillTab === "net" ? "is-open" : ""}`}
                onClick={() => openDrill("net")}
              >
                <div className="mp-compact-stat-head">
                  <span>{tr("Hálózat & Sebesség", "Network")}</span>
                  <Network size={14} color="#0284C7" />
                </div>
                <div className="mp-compact-stat-val" style={{ fontSize: 16 }}>
                  {`↓${(snapshot.networks[0]?.rx_kbps ?? 0).toFixed(0)} ↑${(snapshot.networks[0]?.tx_kbps ?? 0).toFixed(0)} KB/s`}
                </div>
                <span className="muted-sm truncate">
                  {activeSpeed?.skillpass_space_mbps != null
                    ? `SkillPass.space: ${activeSpeed.skillpass_space_mbps.toFixed(0)} Mbps`
                    : `${snapshot.connection_medium === "wifi" ? "Wi-Fi" : "LAN"} · ${snapshot.primary_lan_ip || "—"}`}
                </span>
              </button>

              <button
                type="button"
                className="mp-compact-stat-card"
                onClick={() => onOpenDrivePass?.(selfDeviceKey)}
              >
                <div className="mp-compact-stat-head">
                  <span>{tr("Meghajtók", "Drives")}</span>
                  <HardDrive size={14} color="#0891B2" />
                </div>
                <div className="mp-compact-stat-val">{snapshot.disks.length}</div>
                <span className="muted-sm">
                  {snapshot.disks[0]
                    ? `${snapshot.disks[0].name} · ${snapshot.disks[0].used_pct.toFixed(0)}% → DrivePass`
                    : tr("Kattints a DrivePass megnyitásához", "Open DrivePass")}
                </span>
              </button>
            </div>

            {/* Progressive Disclosure: Detailed Hardware Specs, 3-Way Speed Test & Full Charts */}
            <AdvancedDisclosure
              title={tr(
                "Bővebben: Részletes grafikonok, 3-szintű sebességmérés és hardver adatok",
                "More: Detailed Charts, 3-Way Speed Test & Hardware Specs"
              )}
              badge={snapshot.accelerators?.length ? `${snapshot.accelerators.length} GPU/NPU` : undefined}
            >
            <div
              className="sp-surface-card mp-hero-card"
              style={{ borderTop: `3px solid ${selfPeer?.color || "#2563EB"}`, boxShadow: "none" }}
            >
              {(selfCompany ||
                selfContact ||
                selfPeer?.owner_name ||
                (selfPeer?.allowed_contact_ids?.length ?? 0) > 0) && (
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

              {/* Hardware Specs, Wi-Fi/LAN Link & Inline 3-Way Speed Test Card */}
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
                    {connMedium === "wifi" ? <Wifi size={12} /> : <Cable size={12} />}{" "}
                    {tr("Helyi IP & Kapcsolódás", "Local IP & Link Medium")}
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
                    <span className="pill-badge primary">
                      {connMedium === "wifi"
                        ? tr("Wi-Fi", "Wi-Fi")
                        : connMedium === "ethernet"
                        ? tr("Kábel / Ethernet", "Ethernet")
                        : connMedium === "offline"
                        ? tr("Offline", "Offline")
                        : "LAN"}
                    </span>
                  </div>
                  <span className="muted-sm">
                    {[
                      snapshot.ssid_or_adapter || snapshot.link_name,
                      snapshot.link_speed_mbps ? `${snapshot.link_speed_mbps} Mbps link` : "",
                      snapshot.local_ips && snapshot.local_ips.length > 1
                        ? trf("{0} IP", "{0} IPs", [snapshot.local_ips.length])
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>

                <div className="mp-speed-card" data-testid="monitor-inline-speedtest">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <span className="mp-spec-label">
                      <Gauge size={12} /> {tr("3-szintű Sebességmérés", "3-Way Speed Test")}
                    </span>
                    <button
                      type="button"
                      className="btn-xs primary"
                      disabled={busySpeed}
                      onClick={handleSpeedTest}
                    >
                      <Gauge size={11} />
                      <span>
                        {busySpeed
                          ? tr("Mérés…", "Testing…")
                          : activeSpeed
                          ? tr("Újramérés", "Re-test")
                          : tr("Mérés indítása", "Run Test")}
                      </span>
                    </button>
                  </div>
                  {activeSpeed ? (
                    <>
                      <strong className="mp-spec-val">
                        {activeSpeed.skillpass_space_mbps != null
                          ? `SkillPass.space: ${activeSpeed.skillpass_space_mbps.toFixed(1)} Mbps (${activeSpeed.skillpass_space_latency_ms ?? "—"} ms)`
                          : tr("Csak lokális mérés", "Local-only measurement")}
                      </strong>
                      <span className="muted-sm">
                        {trf(
                          "Lemez O/Í: {0}/{1} MB/s · LAN: {2} ms ({3} Mbps)",
                          "Disk R/W: {0}/{1} MB/s · LAN: {2} ms ({3} Mbps)",
                          [
                            (activeSpeed.local_disk_read_mbps ?? activeSpeed.local_disk_mbps).toFixed(0),
                            (activeSpeed.local_disk_write_mbps ?? activeSpeed.local_disk_mbps).toFixed(0),
                            activeSpeed.lan_best_rtt_ms ?? "—",
                            activeSpeed.lan_speed_mbps ? activeSpeed.lan_speed_mbps.toFixed(0) : "—",
                          ]
                        )}
                      </span>
                    </>
                  ) : (
                    <span className="muted-sm">
                      {tr(
                        "Kattints a Mérés indítására a LAN, Internet és SkillPass.space sebesség ellenőrzéséhez.",
                        "Click Run Test to benchmark local disk, LAN mesh, Internet & SkillPass.space speed."
                      )}
                    </span>
                  )}
                </div>
              </div>

              {/* GPU / NPU / Raspberry Pi AI HAT & Mobile SoC Accelerators */}
              {snapshot.accelerators && snapshot.accelerators.length > 0 && (
                <div className="mp-spec-grid" data-testid="monitor-accelerators-grid">
                  {snapshot.accelerators.map((acc, idx) => {
                    const kindLabel =
                      acc.kind === "ai_hat"
                        ? tr("AI HAT gyorsító", "AI HAT Accelerator")
                        : acc.kind === "npu"
                        ? tr("NPU gyorsító", "NPU Accelerator")
                        : acc.kind === "igpu"
                        ? tr("Integrált GPU", "Integrated GPU")
                        : tr("Dedikált GPU", "Discrete GPU");
                    const vramUsedGb =
                      acc.vram_used_mb != null ? (acc.vram_used_mb / 1024).toFixed(1) : null;
                    const vramTotalGb =
                      acc.vram_total_mb != null ? (acc.vram_total_mb / 1024).toFixed(1) : null;
                    return (
                      <div key={`${acc.name}-${idx}`} className="mp-spec-tile">
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <span className="mp-spec-label">
                            <Zap size={12} /> {acc.vendor} · {kindLabel}
                          </span>
                          <span className="pill-badge primary">{acc.backend}</span>
                        </div>
                        <strong className="mp-spec-val">{acc.name}</strong>
                        <span className="muted-sm">
                          {[
                            vramTotalGb != null
                              ? vramUsedGb != null
                                ? `VRAM ${vramUsedGb} / ${vramTotalGb} GB`
                                : `VRAM ${vramTotalGb} GB`
                              : "",
                            acc.utilization_pct != null ? `${acc.utilization_pct.toFixed(0)}%` : "",
                            acc.temp_celsius != null ? `${acc.temp_celsius.toFixed(1)} °C` : "",
                            acc.clock_mhz != null ? `${acc.clock_mhz} MHz` : "",
                            acc.power_watts != null ? `${acc.power_watts.toFixed(0)} W` : "",
                            acc.driver_or_fw ? `Driver ${acc.driver_or_fw}` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || acc.detail}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Task Manager-Style Live Performance & GPU Chart */}
              {(() => {
                const renderAreaChart = (
                  series: number[],
                  stroke: string,
                  fill: string,
                  maxVal = 100,
                  height = 128
                ) => {
                  const w = 420;
                  const h = height;
                  const pts = series.length > 1 ? series : [series[0] ?? 0, series[0] ?? 0];
                  const norm = pts.map((v, idx) => {
                    const x = (idx / Math.max(1, pts.length - 1)) * w;
                    const clamped = Math.max(0, Math.min(maxVal, v));
                    const y = h - (clamped / Math.max(1, maxVal)) * (h - 8) - 4;
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                  });
                  const linePath = `M ${norm.join(" L ")}`;
                  const areaPath = `${linePath} L ${w},${h} L 0,${h} Z`;
                  return (
                    <svg
                      viewBox={`0 0 ${w} ${h}`}
                      className="mp-tm-svg"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      {[0.25, 0.5, 0.75].map((pct) => (
                        <line
                          key={pct}
                          x1={0}
                          x2={w}
                          y1={h * pct}
                          y2={h * pct}
                          stroke="currentColor"
                          strokeOpacity={0.12}
                          strokeDasharray="4 4"
                        />
                      ))}
                      <path d={areaPath} fill={fill} />
                      <path d={linePath} fill="none" stroke={stroke} strokeWidth={2.2} strokeLinejoin="round" />
                    </svg>
                  );
                };

                const accels = snapshot.accelerators || [];
                const activeGpuIdx = perfChannel.startsWith("gpu:") ? Number(perfChannel.slice(4)) : -1;
                const activeGpu = activeGpuIdx >= 0 ? accels[activeGpuIdx] : undefined;
                const effectiveCh = perfChannel.startsWith("gpu:") && !activeGpu ? "cpu" : perfChannel;
                const cpuSeries = perfHistory.map((s) => s.cpu);
                const ramSeries = perfHistory.map((s) => s.ram);
                const netPeak = Math.max(100, ...perfHistory.map((s) => s.netKbps));
                const netSeries = perfHistory.map((s) => s.netKbps);
                const netCur = netSeries[netSeries.length - 1] ?? 0;

                return (
                  <div className="mp-tm-panel" data-testid="monitor-task-manager-gpu">
                    <div className="mp-tm-sidebar">
                      <button
                        type="button"
                        className={`mp-tm-item ${effectiveCh === "cpu" ? "active" : ""}`}
                        onClick={() => setPerfChannel("cpu")}
                      >
                        <div className="mp-tm-item-head">
                          <strong>CPU</strong>
                          <span>{`${snapshot.cpu_usage_pct.toFixed(0)}%`}</span>
                        </div>
                        <div className="mp-tm-item-sub">
                          {snapshot.cpu_freq_ghz != null
                            ? `${snapshot.cpu_freq_ghz.toFixed(2)} GHz · ${snapshot.cpu_logical_cores}T`
                            : `${snapshot.cpu_physical_cores}C / ${snapshot.cpu_logical_cores}T`}
                        </div>
                        {renderAreaChart(cpuSeries, "#2563EB", "rgba(37, 99, 235, 0.18)", 100, 32)}
                      </button>

                      <button
                        type="button"
                        className={`mp-tm-item ${effectiveCh === "ram" ? "active" : ""}`}
                        onClick={() => setPerfChannel("ram")}
                      >
                        <div className="mp-tm-item-head">
                          <strong>{tr("Memória", "Memory")}</strong>
                          <span>{`${snapshot.ram_used_pct.toFixed(0)}%`}</span>
                        </div>
                        <div className="mp-tm-item-sub">
                          {`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}
                        </div>
                        {renderAreaChart(ramSeries, "#059669", "rgba(5, 150, 105, 0.18)", 100, 32)}
                      </button>

                      {accels.map((acc, idx) => {
                        const chKey = `gpu:${idx}`;
                        const gSeries = perfHistory.map((s) => s.gpus[idx] ?? 0);
                        const util = acc.utilization_pct ?? gSeries[gSeries.length - 1] ?? 0;
                        return (
                          <button
                            key={`tm-${acc.name}-${idx}`}
                            type="button"
                            className={`mp-tm-item ${effectiveCh === chKey ? "active" : ""}`}
                            onClick={() => setPerfChannel(chKey)}
                          >
                            <div className="mp-tm-item-head">
                              <strong>{`GPU ${idx}`}</strong>
                              <span>{`${util.toFixed(0)}%`}</span>
                            </div>
                            <div className="mp-tm-item-sub">
                              {acc.temp_celsius != null ? `${acc.name} (${acc.temp_celsius.toFixed(0)} °C)` : acc.name}
                            </div>
                            {renderAreaChart(gSeries, "#7C3AED", "rgba(124, 58, 237, 0.18)", 100, 32)}
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        className={`mp-tm-item ${effectiveCh === "net" ? "active" : ""}`}
                        onClick={() => setPerfChannel("net")}
                      >
                        <div className="mp-tm-item-head">
                          <strong>{snapshot.link_name || tr("Hálózat", "Ethernet")}</strong>
                          <span>{`${(netCur / 1024).toFixed(1)} MB/s`}</span>
                        </div>
                        <div className="mp-tm-item-sub">{snapshot.primary_lan_ip || "LAN"}</div>
                        {renderAreaChart(netSeries, "#D97706", "rgba(217, 119, 6, 0.18)", netPeak, 32)}
                      </button>
                    </div>

                    <div className="mp-tm-detail">
                      {effectiveCh.startsWith("gpu:") && activeGpu ? (
                        (() => {
                          const gpuIdx = Number(effectiveCh.slice(4));
                          const gSeries = perfHistory.map((s) => s.gpus[gpuIdx] ?? 0);
                          const util = activeGpu.utilization_pct ?? gSeries[gSeries.length - 1] ?? 0;
                          const vTotGb = activeGpu.vram_total_mb != null ? (activeGpu.vram_total_mb / 1024).toFixed(1) : null;
                          const vUsedGb = activeGpu.vram_used_mb != null ? (activeGpu.vram_used_mb / 1024).toFixed(1) : null;
                          const vPct =
                            activeGpu.vram_total_mb && activeGpu.vram_used_mb != null
                              ? Math.min(100, (activeGpu.vram_used_mb / activeGpu.vram_total_mb) * 100)
                              : activeGpu.memory_util_pct ?? 0;
                          const engines: Array<[string, number | null | undefined]> = [
                            ["3D", activeGpu.engine_3d_pct],
                            ["Compute / CUDA", activeGpu.engine_compute_pct],
                            ["Copy", activeGpu.engine_copy_pct],
                            ["Video Decode", activeGpu.engine_video_pct],
                          ];
                          return (
                            <>
                              <div className="mp-tm-detail-head">
                                <div>
                                  <strong>{`GPU ${gpuIdx} · ${activeGpu.name}`}</strong>
                                  <div className="muted-sm">
                                    {activeGpu.vendor} · {activeGpu.backend}
                                    {activeGpu.driver_or_fw ? ` · Driver ${activeGpu.driver_or_fw}` : ""}
                                  </div>
                                </div>
                                <strong style={{ fontSize: 20, color: "#7C3AED" }}>{`${util.toFixed(0)}%`}</strong>
                              </div>
                              {renderAreaChart(gSeries, "#7C3AED", "rgba(124, 58, 237, 0.16)", 100, 128)}
                              <div className="mp-tm-engines">
                                {engines.map(([elbl, evalPct]) => (
                                  <div key={elbl} className="mp-tm-engine-tile">
                                    <div className="mp-tm-engine-head">
                                      <span>{elbl}</span>
                                      <strong>{evalPct != null ? `${evalPct.toFixed(0)}%` : "—"}</strong>
                                    </div>
                                    <div className="mp-bar-track" style={{ height: 5 }}>
                                      <div
                                        className="mp-bar-fill"
                                        style={{ width: `${Math.min(100, Math.max(0, evalPct ?? 0))}%`, background: "#7C3AED" }}
                                      />
                                    </div>
                                  </div>
                                ))}
                              </div>
                              <div className="mp-tm-kpis">
                                <div>
                                  <span className="muted-sm">{tr("Dedikált VRAM", "Dedicated VRAM")}</span>
                                  <strong>
                                    {vTotGb ? (vUsedGb ? `${vUsedGb} / ${vTotGb} GB (${vPct.toFixed(0)}%)` : `${vTotGb} GB`) : "—"}
                                  </strong>
                                </div>
                                <div>
                                  <span className="muted-sm">{tr("GPU Hőmérséklet", "GPU Temp")}</span>
                                  <strong>{activeGpu.temp_celsius != null ? `${activeGpu.temp_celsius.toFixed(1)} °C` : "—"}</strong>
                                </div>
                                <div>
                                  <span className="muted-sm">{tr("Órajel", "Clock")}</span>
                                  <strong>{activeGpu.clock_mhz != null ? `${activeGpu.clock_mhz} MHz` : "—"}</strong>
                                </div>
                                <div>
                                  <span className="muted-sm">{tr("Teljesítmény", "Power")}</span>
                                  <strong>{activeGpu.power_watts != null ? `${activeGpu.power_watts.toFixed(1)} W` : "—"}</strong>
                                </div>
                              </div>
                            </>
                          );
                        })()
                      ) : effectiveCh === "ram" ? (
                        <>
                          <div className="mp-tm-detail-head">
                            <div>
                              <strong>{tr("Memória (RAM)", "Memory (RAM)")}</strong>
                              <div className="muted-sm">{`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}</div>
                            </div>
                            <strong style={{ fontSize: 20, color: "#059669" }}>{`${snapshot.ram_used_pct.toFixed(1)}%`}</strong>
                          </div>
                          {renderAreaChart(ramSeries, "#059669", "rgba(5, 150, 105, 0.16)", 100, 128)}
                          <div className="mp-tm-kpis">
                            <div>
                              <span className="muted-sm">{tr("Használt", "In use")}</span>
                              <strong>{fmtBytes(snapshot.ram_used_bytes)}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Elérhető", "Available")}</span>
                              <strong>{fmtBytes(Math.max(0, snapshot.ram_total_bytes - snapshot.ram_used_bytes))}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Swap (lapozó)", "Swap")}</span>
                              <strong>{snapshot.swap_total_bytes > 0 ? `${fmtBytes(snapshot.swap_used_bytes)} / ${fmtBytes(snapshot.swap_total_bytes)}` : "—"}</strong>
                            </div>
                          </div>
                        </>
                      ) : effectiveCh === "net" ? (
                        <>
                          <div className="mp-tm-detail-head">
                            <div>
                              <strong>{snapshot.link_name || tr("Hálózati adapter", "Network Adapter")}</strong>
                              <div className="muted-sm">{snapshot.primary_lan_ip || "LAN"} · {snapshot.connection_medium || "Ethernet"}</div>
                            </div>
                            <strong style={{ fontSize: 18, color: "#D97706" }}>{`${(netCur / 1024).toFixed(2)} MB/s`}</strong>
                          </div>
                          {renderAreaChart(netSeries, "#D97706", "rgba(217, 119, 6, 0.16)", netPeak, 128)}
                          <div className="mp-tm-kpis">
                            <div>
                              <span className="muted-sm">{tr("Letöltés", "Receive")}</span>
                              <strong>{`${((snapshot.networks[0]?.rx_kbps ?? 0)).toFixed(0)} KB/s`}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Feltöltés", "Send")}</span>
                              <strong>{`${((snapshot.networks[0]?.tx_kbps ?? 0)).toFixed(0)} KB/s`}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Kapcsolat", "Link speed")}</span>
                              <strong>{snapshot.link_speed_mbps ? `${snapshot.link_speed_mbps} Mbps` : "LAN"}</strong>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="mp-tm-detail-head">
                            <div>
                              <strong>{`CPU · ${snapshot.cpu_brand}`}</strong>
                              <div className="muted-sm">
                                {trf("{0} fizikai / {1} logikai mag", "{0} physical / {1} logical cores", [
                                  snapshot.cpu_physical_cores,
                                  snapshot.cpu_logical_cores,
                                ])}
                              </div>
                            </div>
                            <strong style={{ fontSize: 20, color: "#2563EB" }}>{`${snapshot.cpu_usage_pct.toFixed(1)}%`}</strong>
                          </div>
                          {renderAreaChart(cpuSeries, "#2563EB", "rgba(37, 99, 235, 0.16)", 100, 128)}
                          <div className="mp-tm-kpis">
                            <div>
                              <span className="muted-sm">{tr("Sebesség", "Speed")}</span>
                              <strong>{snapshot.cpu_freq_ghz != null ? `${snapshot.cpu_freq_ghz.toFixed(2)} GHz` : "—"}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Folyamatok", "Processes")}</span>
                              <strong>{(snapshot.process_count ?? snapshot.running_apps_count ?? 0).toLocaleString(bcp47)}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Fizikai / Logikai", "Cores / Threads")}</span>
                              <strong>{`${snapshot.cpu_physical_cores} / ${snapshot.cpu_logical_cores}`}</strong>
                            </div>
                            <div>
                              <span className="muted-sm">{tr("Üzemidő", "Uptime")}</span>
                              <strong>{formatUptime(snapshot.uptime_secs)}</strong>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Clickable CPU / RAM / Thermal / Live Network Gauges */}
              <div className="mp-gauge-grid">
                <button
                  type="button"
                  className={`mp-gauge-box ${drillTab === "cpu" ? "is-open" : ""}`}
                  aria-expanded={drillTab === "cpu"}
                  onClick={() => openDrill("cpu")}
                >
                  <div className="mp-gauge-head">
                    <span className="mp-gauge-title-group">
                      <span className="mp-gauge-icon is-cpu">
                        <Cpu size={15} />
                      </span>
                      <span>{tr("CPU terhelés", "CPU Load")}</span>
                    </span>
                    <strong>{`${snapshot.cpu_usage_pct.toFixed(1)}%`}</strong>
                  </div>
                  <div className="mp-bar-track">
                    <div
                      className="mp-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.max(2, snapshot.cpu_usage_pct))}%`,
                        background:
                          snapshot.cpu_usage_pct >= snapshot.rules.cpu_used_pct_max
                            ? "#DC2626"
                            : "#2563EB",
                      }}
                    />
                  </div>
                  <span className="muted-sm">
                    {snapshot.os_name.toLowerCase().includes("windows")
                      ? trf("{0} · {1} folyamat · Kattints", "{0} · {1} processes · Click", [
                          snapshot.cpu_freq_ghz != null ? `${snapshot.cpu_freq_ghz.toFixed(2)} GHz` : `${snapshot.cpu_logical_cores}T`,
                          snapshot.process_count ?? snapshot.running_apps_count ?? 0,
                        ])
                      : trf("Load: {0} · Kattints a folyamatokhoz", "Load: {0} · Click for top processes", [
                          snapshot.load_avg.map((v) => v.toFixed(2)).join("/"),
                        ])}
                  </span>
                </button>

                <button
                  type="button"
                  className={`mp-gauge-box ${drillTab === "ram" ? "is-open" : ""}`}
                  aria-expanded={drillTab === "ram"}
                  onClick={() => openDrill("ram")}
                >
                  <div className="mp-gauge-head">
                    <span className="mp-gauge-title-group">
                      <span className="mp-gauge-icon is-ram">
                        <Layers size={15} />
                      </span>
                      <span>{tr("Memória (RAM)", "Memory (RAM)")}</span>
                    </span>
                    <strong>{`${snapshot.ram_used_pct.toFixed(1)}%`}</strong>
                  </div>
                  <div className="mp-bar-track">
                    <div
                      className="mp-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.max(2, snapshot.ram_used_pct))}%`,
                        background:
                          snapshot.ram_used_pct >= snapshot.rules.ram_used_pct_max
                            ? "#DC2626"
                            : "#059669",
                      }}
                    />
                  </div>
                  <span className="muted-sm">
                    {`${fmtBytes(snapshot.ram_used_bytes)} / ${fmtBytes(snapshot.ram_total_bytes)}`}
                    {snapshot.swap_total_bytes > 0
                      ? ` · Swap ${fmtBytes(snapshot.swap_used_bytes)}`
                      : ""}{" "}
                    · {tr("Kattints", "Click")}
                  </span>
                </button>

                <div className="mp-gauge-box" style={{ cursor: "default" }}>
                  <div className="mp-gauge-head">
                    <span className="mp-gauge-title-group">
                      <span
                        className={`mp-gauge-icon is-temp ${
                          (snapshot.thermal_celsius ?? 0) >= 82 ? "is-hot" : ""
                        }`}
                      >
                        <Thermometer size={15} />
                      </span>
                      <span>{tr("Hőmérséklet", "Thermal")}</span>
                    </span>
                    <strong>
                      {snapshot.thermal_celsius != null
                        ? `${snapshot.thermal_celsius.toFixed(1)} °C`
                        : snapshot.thermal_label || tr("Normál", "Nominal")}
                    </strong>
                  </div>
                  <div className="mp-bar-track">
                    <div
                      className="mp-bar-fill"
                      style={{
                        width: `${
                          snapshot.thermal_celsius != null
                            ? Math.min(100, Math.max(8, snapshot.thermal_celsius))
                            : 28
                        }%`,
                        background:
                          (snapshot.thermal_celsius ?? 0) >= 82
                            ? "#DC2626"
                            : (snapshot.thermal_celsius ?? 0) >= 68
                              ? "#D97706"
                              : "#10B981",
                      }}
                    />
                  </div>
                  <span className="muted-sm">
                    {snapshot.thermal_label
                      ? trf("Szenzor: {0}", "Sensor: {0}", [snapshot.thermal_label])
                      : tr("Hővédelmi szint optimális", "Thermal envelope nominal")}
                  </span>
                </div>

                <button
                  type="button"
                  className={`mp-gauge-box ${drillTab === "net" ? "is-open" : ""}`}
                  aria-expanded={drillTab === "net"}
                  onClick={() => openDrill("net")}
                >
                  <div className="mp-gauge-head">
                    <span className="mp-gauge-title-group">
                      <span className="mp-gauge-icon is-net">
                        <Network size={15} />
                      </span>
                      <span>{tr("Aktív hálózati forgalom", "Live Network I/O")}</span>
                    </span>
                    <span className="mp-gauge-title-group" style={{ gap: 6 }}>
                      <span
                        className="mp-net-radar"
                        title={tr("Élő hálózatfigyelés aktív", "Live network monitoring active")}
                      >
                        <span className="mp-net-radar-ring" />
                        <span className="mp-net-radar-core" />
                      </span>
                      <strong>{snapshot.networks[0]?.name || "—"}</strong>
                    </span>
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
                  <span className="muted-sm" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className="pill-badge ok" style={{ fontSize: 10 }}>
                      {tr("Élő figyelés", "Live monitor")}
                    </span>
                    <span>{tr("Kattints az appokhoz", "Click for active apps")}</span>
                  </span>
                </button>
              </div>

              {/* Inline Process & Network Consumer Drill-Down Drawer */}
              {drillTab && (
                <div className="mp-drill-drawer" data-testid="monitor-drill-drawer">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div className="mp-filter-pills">
                      <button
                        type="button"
                        className={`mp-chip ${drillTab === "cpu" ? "active" : ""}`}
                        onClick={() => setDrillTab("cpu")}
                      >
                        <Cpu size={12} /> {tr("Top CPU folyamatok", "Top CPU")}
                      </button>
                      <button
                        type="button"
                        className={`mp-chip ${drillTab === "ram" ? "active" : ""}`}
                        onClick={() => setDrillTab("ram")}
                      >
                        <Layers size={12} /> {tr("Top RAM fogyasztók", "Top RAM")}
                      </button>
                      <button
                        type="button"
                        className={`mp-chip ${drillTab === "net" ? "active" : ""}`}
                        onClick={() => setDrillTab("net")}
                      >
                        <span className="mp-net-radar" style={{ width: 11, height: 11, marginRight: 2 }}>
                          <span className="mp-net-radar-ring" />
                          <span className="mp-net-radar-core" style={{ width: 6, height: 6 }} />
                        </span>
                        {tr("Hálózatot használó appok", "Network Consumers")}
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => void loadProcessesDrill()}
                        disabled={procsLoading}
                        aria-label={tr("Folyamatok frissítése", "Refresh processes")}
                      >
                        <RefreshCw size={12} />
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setDrillTab(null)}
                        aria-label={tr("Bezárás", "Close")}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>

                  {procsLoading && !procsData ? (
                    <div className="sp-skeleton" style={{ height: 110 }} />
                  ) : drillTab === "net" ? (
                    <div className="mp-drill-table">
                      {(procsData?.network_consumers ?? []).length === 0 ? (
                        <div className="muted-sm">
                          {tr("Nincs aktív TCP/UDP kapcsolat észlelve.", "No active TCP/UDP sockets detected.")}
                        </div>
                      ) : (
                        (procsData?.network_consumers ?? []).map((nc, idx) => (
                          <div key={`${nc.process_name}-${nc.pid}-${idx}`} className="mp-drill-row">
                            <AppIconBadge
                              name={nc.app_icon_name || nc.process_name}
                              hasIcon={Boolean(nc.app_icon_name)}
                            />
                            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {nc.process_name}
                            </strong>
                            <code className="dict-ref">{`PID ${nc.pid}`}</code>
                            <span className="pill-badge muted">{`${nc.protocol} · ${nc.endpoint_count}`}</span>
                            <code className="muted-sm" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {nc.sample_remote}
                            </code>
                            <div className="mp-proc-stop-group">
                              {nc.pid > 1 && (
                                <>
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    disabled={busyTerminateKey === `${nc.process_name}-graceful`}
                                    onClick={() =>
                                      void executeTerminateProcess([nc.pid], nc.process_name, "graceful")
                                    }
                                    title={tr(
                                      "Normál leállítás (SIGTERM — Tulajdonosi jog)",
                                      "Graceful stop (SIGTERM — Owner permission)"
                                    )}
                                  >
                                    <Power size={11} />
                                    <span>{tr("Leállítás", "Stop")}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    style={{ color: "#DC2626" }}
                                    disabled={busyTerminateKey === `${nc.process_name}-force`}
                                    onClick={() =>
                                      setConfirmTerminateTarget({
                                        pids: [nc.pid],
                                        appName: nc.process_name,
                                        mode: "force",
                                      })
                                    }
                                    title={tr(
                                      "Azonnali Hard kényszerleállítás (SIGKILL — Tulajdonosi jog)",
                                      "Force Hard kill (SIGKILL — Owner permission)"
                                    )}
                                  >
                                    <OctagonX size={11} />
                                    <span>{tr("Hard", "Hard")}</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="mp-drill-table">
                      {((drillTab === "cpu" ? procsData?.top_cpu : procsData?.top_ram) ?? []).map(
                        (proc) => (
                          <div key={`${proc.pid}-${proc.name}`} className="mp-drill-row">
                            <AppIconBadge
                              name={proc.app_icon_name || proc.name}
                              hasIcon={Boolean(proc.app_icon_name)}
                            />
                            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {proc.name}
                            </strong>
                            <code className="dict-ref">{`PID ${proc.pid}`}</code>
                            <span className="pill-badge primary">{`CPU ${proc.cpu_pct.toFixed(1)}%`}</span>
                            <span className="muted-sm">{fmtBytes(proc.memory_bytes)}</span>
                            <div className="mp-proc-stop-group">
                              {proc.pid > 1 && (
                                <>
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    disabled={busyTerminateKey === `${proc.name}-graceful`}
                                    onClick={() =>
                                      void executeTerminateProcess([proc.pid], proc.name, "graceful")
                                    }
                                    title={tr(
                                      "Normál leállítás (SIGTERM — Tulajdonosi jog)",
                                      "Graceful stop (SIGTERM — Owner permission)"
                                    )}
                                  >
                                    <Power size={11} />
                                    <span>{tr("Leállítás", "Stop")}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    style={{ color: "#DC2626" }}
                                    disabled={busyTerminateKey === `${proc.name}-force`}
                                    onClick={() =>
                                      setConfirmTerminateTarget({
                                        pids: [proc.pid],
                                        appName: proc.name,
                                        mode: "force",
                                      })
                                    }
                                    title={tr(
                                      "Azonnali Hard kényszerleállítás (SIGKILL — Tulajdonosi jog)",
                                      "Force Hard kill (SIGKILL — Owner permission)"
                                    )}
                                  >
                                    <OctagonX size={11} />
                                    <span>{tr("Hard", "Hard")}</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              )}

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

              {/* Deduplicated Local Drives with Read/Write MB/s + DrivePass Link */}
              <div className="mp-local-drives">
                <div className="mp-section-subhead">
                  <strong>
                    <HardDrive size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {tr(
                      "Gép meghajtói (kattints a DrivePass megnyitásához)",
                      "Machine Drives (click to open in DrivePass)"
                    )}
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
                        {(d.read_mbps != null || d.write_mbps != null) && (
                          <div className="mp-drive-card-meta">
                            <span>{tr("Olvasás / Írás:", "Read / Write:")}</span>
                            <code>
                              {`${(d.read_mbps ?? 0).toFixed(0)} / ${(d.write_mbps ?? 0).toFixed(0)} MB/s`}
                            </code>
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            </AdvancedDisclosure>

            {/* 2. COLOR-CODED FLEET LIST BELOW HERO */}
            <div className="sp-surface-card mp-fleet-section">
              <div className="mp-fleet-header">
                <div>
                  <h3 style={{ margin: 0, fontSize: 15 }}>
                    <Server size={15} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {tr(
                      "Csoportosított géplista (Hálózati & Felhasználói állapot)",
                      "Grouped Machine Fleet (Reachability & Ownership)"
                    )}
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
                    placeholder={tr(
                      "Gép, csoport, tulajdonos vagy IP keresése…",
                      "Search machine, group, owner or IP…"
                    )}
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
                    const ownerLabel = comp?.name || ownerC?.name || p.owner_name || "";
                    const allowedNames = Array.from(
                      new Set(
                        (p.allowed_contact_ids || [])
                          .map((cid) => contacts.find((c) => c.id === cid)?.name)
                          .filter((n): n is string => Boolean(n) && n !== ownerLabel)
                      )
                    );
                    const dispName = p.custom_name?.trim() || p.name;
                    const devKey = p.device_id || p.name || p.id;
                    const isLanOnline = theme.kind === "lan" && p.online;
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
                              <span className="muted-sm">{p.os || tr("SkillPass gép", "SkillPass Peer")}</span>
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
                            onClick={() => openEditMachine(p, isLanOnline)}
                          >
                            <Edit3 size={12} />{" "}
                            <span>
                              {isLanOnline
                                ? tr("Távoli szerk. (LAN)", "Remote Edit (LAN)")
                                : tr("Csoport / Tulajdonos", "Group / Owner")}
                            </span>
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
            </>
            )}
          </div>
        ) : tab === "software" ? (
          <div className="vault-list">
            <div className="sp-surface-card mp-software-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <AppWindow size={16} color="#2563EB" />
                <strong>
                  {trf("Telepített szoftverek ({0})", "Installed Software ({0})", [
                    snapshot.installed_software_count ?? 0,
                  ])}
                </strong>
                {(snapshot.running_apps_count ?? 0) > 0 && (
                  <span className="pill-badge ok">
                    {trf("{0} fut most", "{0} running", [snapshot.running_apps_count ?? 0])}
                  </span>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div className="mp-filter-pills">
                  {(
                    [
                      ["all", tr("Mind", "All")],
                      ["running", tr("Csak futók", "Running")],
                      [
                        "watched",
                        watchedCount > 0
                          ? trf("Okos figyelés ({0})", "Smart Watch ({0})", [watchedCount])
                          : tr("Okos figyelés", "Smart Watch"),
                      ],
                    ] as [SoftwareFilter, string][]
                  ).map(([sf, slbl]) => (
                    <button
                      key={sf}
                      type="button"
                      className={`mp-chip ${softwareFilter === sf ? "active" : ""}`}
                      style={
                        sf === "watched" && watchedCount > 0 && softwareFilter !== "watched"
                          ? { borderColor: "#7C3AED", color: "#7C3AED", fontWeight: 700 }
                          : undefined
                      }
                      onClick={() => setSoftwareFilter(sf)}
                    >
                      {sf === "watched" && <Eye size={11} style={{ marginRight: 4, verticalAlign: "middle" }} />}
                      {slbl}
                    </button>
                  ))}
                </div>

                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 145, padding: "5px 8px" }}
                  value={softwarePublisher}
                  onChange={(e) => setSoftwarePublisher(e.target.value)}
                  aria-label={tr("Gyártó szűrő", "Publisher filter")}
                >
                  <option value="all">
                    {trf("Összes gyártó ({0})", "All publishers ({0})", [distinctPublishers.length])}
                  </option>
                  {distinctPublishers.map((pub) => (
                    <option key={pub} value={pub}>
                      {pub}
                    </option>
                  ))}
                </select>

                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 130, padding: "5px 8px" }}
                  value={softwareSort}
                  onChange={(e) => setSoftwareSort(e.target.value as SoftwareSort)}
                  aria-label={tr("Rendezés", "Sort")}
                >
                  <option value="running">{tr("Futók elöl", "Running first")}</option>
                  <option value="cpu">{tr("CPU szerint", "By CPU %")}</option>
                  <option value="ram">{tr("RAM szerint", "By RAM")}</option>
                  <option value="name">{tr("Név szerint", "By Name")}</option>
                </select>

                <div className="mp-filter-pills">
                  <button
                    type="button"
                    className={`mp-chip ${softwareView === "grid" ? "active" : ""}`}
                    onClick={() => setSoftwareView("grid")}
                    title={tr("Ikon / kártya nézet", "Icon grid view")}
                  >
                    <LayoutGrid size={12} />
                  </button>
                  <button
                    type="button"
                    className={`mp-chip ${softwareView === "list" ? "active" : ""}`}
                    onClick={() => setSoftwareView("list")}
                    title={tr("Lista nézet", "List view")}
                  >
                    <List size={12} />
                  </button>
                </div>

                <div className="mp-search-box">
                  <Search size={13} />
                  <input
                    type="text"
                    value={softwareQuery}
                    onChange={(e) => setSoftwareQuery(e.target.value)}
                    placeholder={tr("Szoftver, kiadó vagy kategória…", "Search app, publisher…")}
                  />
                </div>
              </div>
            </div>

            {filteredSoftware.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Nincs találat a telepített szoftverek között.", "No installed software matched your query.")}
              </div>
            ) : softwareView === "list" ? (
              <div className="mp-sw-list">
                {filteredSoftware.map((sw, idx) => {
                  const swPids = sw.pids && sw.pids.length > 0 ? sw.pids : sw.primary_pid ? [sw.primary_pid] : [];
                  return (
                    <div
                      key={`${sw.name}-${idx}`}
                      className={`mp-sw-row ${sw.is_running ? "is-running" : ""} ${
                        sw.smart_watch ? "is-watched" : ""
                      }`}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                        <AppIconBadge name={sw.name} hasIcon={sw.has_icon} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong>{sw.name}</strong>
                            {sw.smart_watch && (
                              <span className="mp-watched-pill">
                                <Eye size={10} />
                                <span>{tr("OKOS FIGYELÉS", "SMART WATCH")}</span>
                              </span>
                            )}
                            {sw.version && <code className="dict-ref">{`v${sw.version}`}</code>}
                            {sw.is_running && (
                              <span className="pill-badge ok">
                                {`${(sw.cpu_pct ?? 0).toFixed(1)}% CPU · ${fmtBytes(sw.memory_bytes ?? 0)}`}
                              </span>
                            )}
                            {sw.anomaly_status && sw.anomaly_status !== "normal" && (
                              <span className="pill-badge danger">{sw.anomaly_status}</span>
                            )}
                          </div>
                          <div className="muted-sm">
                            {[sw.publisher, sw.category].filter(Boolean).join(" · ")}
                          </div>
                        </div>
                      </div>
                      <div className="mp-proc-stop-group">
                        {sw.is_running && swPids.length > 0 && (
                          <>
                            <button
                              type="button"
                              className="btn-xs"
                              disabled={busyTerminateKey === `${sw.name}-graceful`}
                              onClick={() => void executeTerminateProcess(swPids, sw.name, "graceful")}
                              title={tr(
                                "Normál leállítás (SIGTERM — Tulajdonosi jog)",
                                "Graceful stop (SIGTERM — Owner permission)"
                              )}
                            >
                              <Power size={11} />
                              <span>{tr("Leállítás", "Stop")}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-xs"
                              style={{ color: "#DC2626" }}
                              disabled={busyTerminateKey === `${sw.name}-force`}
                              onClick={() =>
                                setConfirmTerminateTarget({
                                  pids: swPids,
                                  appName: sw.name,
                                  mode: "force",
                                })
                              }
                              title={tr(
                                "Azonnali Hard kényszerleállítás (SIGKILL — Tulajdonosi jog)",
                                "Force Hard kill (SIGKILL — Owner permission)"
                              )}
                            >
                              <OctagonX size={11} />
                              <span>{tr("Hard", "Hard")}</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className={`btn-xs ${sw.smart_watch ? "primary" : ""}`}
                          style={sw.smart_watch ? { background: "#7C3AED", borderColor: "#7C3AED" } : undefined}
                          onClick={() => toggleSmartWatchApp(sw)}
                        >
                          <Eye size={12} />
                          <span>
                            {sw.smart_watch
                              ? tr("Okos figyelve", "Watched")
                              : tr("Okos figyelés", "Smart Watch")}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mp-software-grid">
                {filteredSoftware.map((sw, idx) => {
                  const swPids = sw.pids && sw.pids.length > 0 ? sw.pids : sw.primary_pid ? [sw.primary_pid] : [];
                  return (
                    <div
                      key={`${sw.name}-${idx}`}
                      className={`mp-sw-card ${sw.is_running ? "is-running" : ""} ${
                        sw.smart_watch ? "is-watched" : ""
                      }`}
                    >
                      <div className="mp-sw-top">
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <AppIconBadge name={sw.name} hasIcon={sw.has_icon} />
                          <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {sw.name}
                          </strong>
                        </div>
                        {sw.smart_watch ? (
                          <span className="mp-watched-pill">
                            <Eye size={10} />
                            <span>{tr("FIGYELVE", "WATCHED")}</span>
                          </span>
                        ) : (
                          sw.version && <code className="dict-ref">{`v${sw.version}`}</code>
                        )}
                      </div>
                      <div className="mp-sw-meta">
                        {sw.is_running && (
                          <span className="pill-badge ok">
                            {`CPU ${(sw.cpu_pct ?? 0).toFixed(1)}% · ${fmtBytes(sw.memory_bytes ?? 0)}`}
                          </span>
                        )}
                        {sw.anomaly_status && sw.anomaly_status !== "normal" && (
                          <span className="pill-badge danger">{sw.anomaly_status}</span>
                        )}
                        {sw.publisher && <span className="pill-badge muted">{sw.publisher}</span>}
                        {sw.category && <span className="pill-badge">{sw.category}</span>}
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginTop: "auto", flexWrap: "wrap" }}>
                        <div className="mp-proc-stop-group">
                          {sw.is_running && swPids.length > 0 && (
                            <>
                              <button
                                type="button"
                                className="btn-xs"
                                disabled={busyTerminateKey === `${sw.name}-graceful`}
                                onClick={() => void executeTerminateProcess(swPids, sw.name, "graceful")}
                                title={tr(
                                  "Normál leállítás (SIGTERM — Tulajdonosi jog)",
                                  "Graceful stop (SIGTERM — Owner permission)"
                                )}
                              >
                                <Power size={11} />
                                <span>{tr("Leállítás", "Stop")}</span>
                              </button>
                              <button
                                type="button"
                                className="btn-xs"
                                style={{ color: "#DC2626" }}
                                disabled={busyTerminateKey === `${sw.name}-force`}
                                onClick={() =>
                                  setConfirmTerminateTarget({
                                    pids: swPids,
                                    appName: sw.name,
                                    mode: "force",
                                  })
                                }
                                title={tr(
                                  "Azonnali Hard kényszerleállítás (SIGKILL — Tulajdonosi jog)",
                                  "Force Hard kill (SIGKILL — Owner permission)"
                                )}
                              >
                                <OctagonX size={11} />
                                <span>{tr("Hard", "Hard")}</span>
                              </button>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`btn-xs ${sw.smart_watch ? "primary" : ""}`}
                          style={sw.smart_watch ? { background: "#7C3AED", borderColor: "#7C3AED" } : undefined}
                          onClick={() => toggleSmartWatchApp(sw)}
                        >
                          <Eye size={11} />
                          <span>
                            {sw.smart_watch
                              ? tr("Okos figyelve", "Watched")
                              : tr("Okos figyelés", "Smart Watch")}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : tab === "alerts" ? (
          <div className="vault-list">
            {snapshot.active_alerts.length === 0 ? (
              <div className="sp-surface-card" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
                  className="sp-surface-card"
                  style={{ borderLeft: "4px solid #DC2626" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <AlertTriangle size={15} color="#DC2626" />
                      <strong>{al.message}</strong>
                    </div>
                    <span className="pill-badge danger">{al.severity}</span>
                  </div>
                  <div className="muted-sm">
                    {trf("Mért: {0} · Küszöb: {1}", "Current: {0} · Threshold: {1}", [
                      al.current_value,
                      al.threshold_value,
                    ])}
                  </div>
                </div>
              ))
            )}

            {/* Make.com-style Automated Scenario Flows Card (AutoPass Deep-Link) */}
            <div className="sp-surface-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Workflow size={18} color="#7C3AED" />
                  <div>
                    <strong>
                      {tr(
                        "Automatizált riasztási folyamatok (AutoPass)",
                        "Automated Alert Scenarios (AutoPass)"
                      )}
                    </strong>
                    <div className="muted-sm">
                      {tr(
                        "ÉS / VAGY elágazásos vizuális szabályok a Make.com stílusú AutoPass folyamatstúdióban.",
                        "AND / OR branching alert workflows managed in the Make.com-style AutoPass visual studio."
                      )}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {onOpenConnectPass && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={onOpenConnectPass}
                    >
                      <Sparkles size={12} />
                      <span>{tr("ConnectPass csatornák", "ConnectPass Channels")}</span>
                    </button>
                  )}
                  {onOpenAutoPass && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={onOpenAutoPass}
                    >
                      <Zap size={13} />
                      <span>{tr("Folyamatok tervezése (AutoPass)", "Design Scenarios (AutoPass)")}</span>
                    </button>
                  )}
                </div>
              </div>

              {automations.length === 0 ? (
                <div className="muted-sm" style={{ padding: "6px 0" }}>
                  {tr(
                    "Még nincs rögzített vizuális riasztási folyamat. Hozz létre egy többlépcsős ÉS/VAGY szabályt az AutoPass-ban!",
                    "No visual alert scenarios saved yet. Create a multi-branch AND/OR rule in AutoPass!"
                  )}
                </div>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {automations.slice(0, 6).map((auto) => (
                    <div key={auto.id} className="auto-make-mini-flow">
                      <span className="auto-make-mini-node">
                        <span
                          className="auto-make-mini-dot"
                          style={{ background: "#7C3AED" }}
                        >
                          <Zap size={11} />
                        </span>
                        <span>{auto.name}</span>
                      </span>
                      <span className="auto-flow-arrow">{"→"}</span>
                      <span className="auto-make-mini-node">
                        <span
                          className="auto-make-mini-dot"
                          style={{
                            background: auto.condition_logic === "any" ? "#D97706" : "#059669",
                          }}
                        >
                          {auto.condition_logic === "any" ? tr("V", "O") : tr("É", "A")}
                        </span>
                        <span>
                          {auto.condition_logic === "any"
                            ? trf("VAGY ({0} feltétel)", "OR ({0} cond.)", [auto.conditions?.length ?? 0])
                            : trf("ÉS ({0} feltétel)", "AND ({0} cond.)", [auto.conditions?.length ?? 0])}
                        </span>
                      </span>
                      <span className="auto-flow-arrow">{"→"}</span>
                      <span className="auto-make-mini-node">
                        <span
                          className="auto-make-mini-dot"
                          style={{ background: "#0284C7" }}
                        >
                          <Bell size={11} />
                        </span>
                        <span>
                          {trf("{0} lépés", "{0} steps", [auto.actions?.length || 1])}
                        </span>
                      </span>
                      <span className={`pill-badge ${auto.enabled ? "ok" : "muted"}`} style={{ marginLeft: "auto" }}>
                        {auto.enabled ? tr("Aktív", "Active") : tr("Szünetel", "Paused")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <details className="mp-alerts-details">
              <summary>
                <span>{tr("Alap küszöbértékek és csatornák gyorsbeállítása", "Quick Thresholds & Channel Routing Settings")}</span>
                <ChevronDown size={15} />
              </summary>
              <form onSubmit={handleSaveRules} style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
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
                {connectChannels.length > 0 && (
                  <div className="modal-field">
                    <span>{tr("ConnectPass csatorna értesítések", "ConnectPass Alert Channels")}</span>
                    <div className="mp-rule-toggles" style={{ marginTop: 4 }}>
                      {connectChannels.map((ch) => {
                        const checked = (rulesDraft.alert_channel_ids || []).includes(ch.id);
                        return (
                          <label key={ch.id} className="mp-check-item">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setRulesDirty(true);
                                const cur = rulesDraft.alert_channel_ids || [];
                                const next = e.target.checked
                                  ? [...cur, ch.id]
                                  : cur.filter((id) => id !== ch.id);
                                setRulesDraft({ ...rulesDraft, alert_channel_ids: next });
                              }}
                            />
                            <span>{`${ch.name} (${ch.provider})`}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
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
            </details>
          </div>
        ) : tab === "control_tower" ? (
          <GovControlTowerPanel onShowToast={onShowToast} />
        ) : tab === "red_bin" ? (
          <AiRedBinPanel onShowToast={onShowToast} />
        ) : (
          <div className="vault-list">
            <AgentShieldPanel mode="monitor" onShowToast={onShowToast} />
            <div className="sp-surface-card mp-security-master">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", width: "100%" }}>
                <div>
                  <strong>{tr("Biztonsági & Vírusvédelmi Plugin Központ", "Security & Antivirus Plugin Hub")}</strong>
                  <div className="muted-sm">
                    {tr(
                      "Kapcsold be vagy ki a biztonsági modulokat pluginként, vagy válassz bővítményt a Marketplace-ről.",
                      "Toggle security sensors per plugin or install additional security apps from Marketplace."
                    )}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  {onOpenStore && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={onOpenStore}
                    >
                      <Store size={13} />
                      <span>{tr("Marketplace biztonsági appok", "Marketplace Security Apps")}</span>
                    </button>
                  )}
                  <label className="sp-switch">
                    <input
                      type="checkbox"
                      className="sp-switch-input"
                      checked={rulesDraft.security_section_enabled !== false}
                      disabled={savingRules}
                      onChange={(e) => {
                        if (!e.target.checked) {
                          setConfirmDisableTarget({
                            kind: "master",
                            label: tr("Biztonsági & Vírusvédelmi Központ", "Security Hub"),
                          });
                          return;
                        }
                        const nextRules = {
                          ...rulesDraft,
                          security_section_enabled: true,
                        };
                        setRulesDraft(nextRules);
                        void persistRulesNow(
                          nextRules,
                          tr("Biztonsági pluginok engedélyezve", "Security plugins enabled")
                        );
                      }}
                    />
                    <span className="sp-switch-track">
                      <span className="sp-switch-thumb" />
                    </span>
                    <span>
                      {rulesDraft.security_section_enabled !== false
                        ? tr("Aktív", "Active")
                        : tr("Kikapcsolva", "Disabled")}
                    </span>
                  </label>
                </div>
              </div>

              <div className="mp-filter-pills">
                {(
                  [
                    ["all", tr("Mind", "All")],
                    ["active", tr("Aktív védelem", "Active")],
                    ["warning", tr("Figyelmeztetés", "Warning")],
                    ["inactive", tr("Inaktív / Plugin", "Inactive / Plugin")],
                  ] as [SecurityFilter, string][]
                ).map(([sid, slbl]) => (
                  <button
                    key={sid}
                    type="button"
                    className={`mp-chip ${securityFilter === sid ? "active" : ""}`}
                    onClick={() => setSecurityFilter(sid)}
                  >
                    {slbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="mp-sec-grid">
              {filteredSensors.map((s) => {
                const isEnabled = s.enabled !== false && rulesDraft.security_section_enabled !== false;
                const isOk = isEnabled && s.status === "active";
                const isWarn = isEnabled && s.status === "warning";
                const visual = getSensorVisual(s.id, isOk, isWarn);
                const VisualIcon = visual.Icon;
                return (
                  <div
                    key={s.id}
                    className="mp-sec-card"
                    style={{
                      borderTop: `3px solid ${!isEnabled ? "#CBD5E1" : isOk ? "#059669" : isWarn ? "#D97706" : "#64748B"}`,
                      opacity: isEnabled ? 1 : 0.72,
                    }}
                  >
                    <div className="mp-sec-card-top">
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 12, minWidth: 0 }}>
                        <span
                          className="mp-sec-icon"
                          style={{ background: visual.bg, color: visual.color }}
                        >
                          <VisualIcon size={21} color={visual.color} />
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ display: "block", fontSize: 14, lineHeight: 1.3 }}>{s.name}</strong>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                            <span className="pill-badge muted">{s.category}</span>
                            {s.version && <code className="dict-ref">{s.version}</code>}
                            {s.installable_plugin && (
                              <span className="pill-badge">
                                {tr("Plugin bővíthető", "Pluggable slot")}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <label className="sp-switch" style={{ flexShrink: 0 }}>
                        <input
                          type="checkbox"
                          className="sp-switch-input"
                          checked={s.enabled !== false}
                          disabled={savingRules || rulesDraft.security_section_enabled === false}
                          onChange={(e) => {
                            if (!e.target.checked && s.status === "active") {
                              setConfirmDisableTarget({
                                kind: "sensor",
                                sensorId: s.id,
                                label: s.name,
                              });
                              return;
                            }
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
                        <span className="sp-switch-track">
                          <span className="sp-switch-thumb" />
                        </span>
                      </label>
                    </div>
                    <p className="mp-sec-desc">{getSensorDescription(s.id, tr)}</p>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: "auto", flexWrap: "wrap" }}>
                      <span className="muted-sm">{s.detail}</span>
                      <span className={`pill-badge ${isOk ? "ok" : isWarn ? "danger" : "muted"}`}>
                        {s.status === "active"
                          ? tr("Aktív védelem", "Active")
                          : s.status === "warning"
                            ? tr("Figyelmeztetés", "Warning")
                            : s.status === "disabled"
                              ? tr("Kikapcsolva", "Disabled")
                              : s.status === "not_installed"
                                ? tr("Nincs telepítve", "Not installed")
                                : tr("Inaktív", "Inactive")}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Confirmation Modal before Hard Kill (SIGKILL) Process Stop */}
      {confirmTerminateTarget && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <OctagonX size={16} color="#DC2626" style={{ verticalAlign: "middle" }} />{" "}
                {tr("Kényszerített folyamatleállítás (HARD)", "Confirm Hard Process Kill")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setConfirmTerminateTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: "8px 0 14px", fontSize: 13 }}>
              {trf(
                "Biztosan azonnal (HARD / SIGKILL) leállítod a(z) „{0}” alkalmazást ({1} folyamat)? A nem mentett munkák elveszhetnek. A művelet a BLAKE3 audit láncba is rögzítésre kerül.",
                "Are you sure you want to force kill (SIGKILL) “{0}” ({1} processes)? Unsaved work may be lost. This action is logged to the BLAKE3 audit chain.",
                [confirmTerminateTarget.appName, confirmTerminateTarget.pids.length]
              )}
            </div>
            <div className="wizard-foot">
              <button type="button" className="btn-sm" onClick={() => setConfirmTerminateTarget(null)}>
                {tr("Mégse", "Cancel")}
              </button>
              <button
                type="button"
                className="btn-sm primary"
                style={{ background: "#DC2626", borderColor: "#DC2626" }}
                disabled={busyTerminateKey !== null}
                onClick={() =>
                  void executeTerminateProcess(
                    confirmTerminateTarget.pids,
                    confirmTerminateTarget.appName,
                    confirmTerminateTarget.mode
                  )
                }
              >
                {tr("Igen, azonnali Hard leállítás", "Yes, Force Hard Kill")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal before disabling active protection */}
      {confirmDisableTarget && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <ShieldAlert size={16} color="#D97706" style={{ verticalAlign: "middle" }} />{" "}
                {tr("Védelem kikapcsolásának megerősítése", "Confirm Disabling Protection")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setConfirmDisableTarget(null)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: "8px 0 14px", fontSize: 13 }}>
              {trf(
                "Biztosan ki szeretnéd kapcsolni a(z) „{0}” biztonsági modult? Ez csökkentheti a gép védelmét.",
                "Are you sure you want to disable “{0}”? This may reduce machine protection.",
                [confirmDisableTarget.label]
              )}
            </div>
            <div className="wizard-foot">
              <button type="button" className="btn-sm" onClick={() => setConfirmDisableTarget(null)}>
                {tr("Mégse (Maradjon aktív)", "Cancel (Keep Active)")}
              </button>
              <button type="button" className="btn-sm primary" onClick={applyConfirmDisable}>
                {tr("Igen, kikapcsolom", "Yes, Disable")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Machine Naming / Grouping / Company & Contact Ownership Modal */}
      {editingPeer && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <Laptop size={16} style={{ verticalAlign: "middle" }} />{" "}
                {editingPeer.is_remote_lan
                  ? tr("Távoli LAN gép szerkesztése", "Remote LAN Machine Edit")
                  : tr("Gép elnevezése, csoportja és tulajdonosa", "Machine Name, Group & Ownership")}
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
