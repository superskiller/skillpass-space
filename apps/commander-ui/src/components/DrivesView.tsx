import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Cloud,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  HardDrive,
  HelpCircle,
  History,
  Laptop,
  Loader2,
  MapPin,
  Palette,
  RefreshCw,
  Search,
  Server,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Tag,
  Usb,
  User,
  X,
  XCircle,
} from "lucide-react";
import { api, isMobileStoreBuild, openExternalBrowserUrl } from "../api/client";
import { translatePair, useI18n } from "../i18n/I18nContext";
import type {
  AssetSafetyReportDto,
  CloudInventoryStatusDto,
  CompanyDto,
  ContactDto,
  DeviceDirectoryDto,
  DriveCloudBackupFileDto,
  DriveDetailDto,
  DriveFileEntryDto,
  DriveScanProgressDto,
  DriveScanStageStatus,
  DriveSharePolicy,
  DriveSummaryDto,
  SyncDashboardDto,
  TransferAuditEntry,
} from "../types/api";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { DriveTreemapPanel } from "./DriveTreemapPanel";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface DrivesViewProps {
  isMobile?: boolean;
  onOpenLocalPath?: (mountPath: string) => void;
  onOpenCopyPassWithPath?: (mountPath: string, destPath?: string) => void;
  onOpenMonitorPass?: (deviceKey: string) => void;
  focusDeviceKey?: string | null;
  focusMountPath?: string | null;
}

const CATEGORY_COLORS: Record<string, string> = {
  video: "#2563EB",
  images: "#059669",
  image: "#059669",
  documents: "#7C3AED",
  document: "#7C3AED",
  audio: "#D97706",
  code: "#0891B2",
  archive: "#DB2777",
  other: "#64748B",
};

const DRIVE_COLORS = [
  "#2563EB",
  "#059669",
  "#EA580C",
  "#7C3AED",
  "#0891B2",
  "#DB2777",
  "#D97706",
  "#475569",
];

function fmtScanElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const tenths = Math.floor((ms % 1000) / 100);
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  return `${String(mins).padStart(2, "0")}:${String(remSecs).padStart(2, "0")}.${tenths}`;
}

function isWindowsDriveList(drives: DriveSummaryDto[]): boolean {
  return drives.some((d) => /^[A-Za-z]:[\\/]/.test(d.last_mount_path || d.label));
}

function activeStageSummary(scan: DriveScanProgressDto, lang: string): string {
  if (scan.status === "failed") {
    return translatePair(lang, "Sikertelen", "Failed");
  }
  if (scan.status === "completed") {
    return translatePair(lang, "3/3 Kész", "3/3 Done");
  }
  if (scan.stage_hash.status === "running") {
    return translatePair(lang, "3/3 BLAKE3 hash", "3/3 BLAKE3");
  }
  if (scan.stage_tree.status === "running") {
    return translatePair(lang, "2/3 Könyvtárfa", "2/3 Tree Walk");
  }
  return translatePair(lang, "1/3 Hardver", "1/3 Hardware");
}

function StageStatusIcon({ status }: { status: string }) {
  if (status === "completed") {
    return <CheckCircle2 size={14} className="dp-stage-ico is-done" />;
  }
  if (status === "failed") {
    return <XCircle size={14} className="dp-stage-ico is-err" />;
  }
  if (status === "running") {
    return <Loader2 size={14} className="dp-stage-ico is-run spin" />;
  }
  return <span className="dp-stage-dot" />;
}

type DetailTab = "stats" | "files" | "treemap" | "changes" | "sightings" | "sharing" | "audit";

export const DrivesView: React.FC<DrivesViewProps> = ({
  isMobile = false,
  onOpenLocalPath,
  onOpenCopyPassWithPath,
  onOpenMonitorPass,
  focusDeviceKey,
  focusMountPath,
}) => {
  const { lang, tr, bcp47, trf } = useI18n();
  const isHu = lang === "hu";

  const initialCache = useMemo(
    () =>
      readViewCache<{
        drives: DriveSummaryDto[];
        devices: DeviceDirectoryDto[];
        companies: CompanyDto[];
        contacts: ContactDto[];
        syncDash: SyncDashboardDto | null;
        cloudStatus: CloudInventoryStatusDto | null;
      }>("drivepass_v1"),
    []
  );
  const [drives, setDrives] = useState<DriveSummaryDto[]>(() => initialCache?.drives ?? []);
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>(() => initialCache?.devices ?? []);
  const [companies, setCompanies] = useState<CompanyDto[]>(() => initialCache?.companies ?? []);
  const [contacts, setContacts] = useState<ContactDto[]>(() => initialCache?.contacts ?? []);
  const [syncDash, setSyncDash] = useState<SyncDashboardDto | null>(
    () => initialCache?.syncDash ?? null
  );
  const [drivesLoading, setDrivesLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [selectedId, setSelectedId] = useState<string | null>(() => initialCache?.drives?.[0]?.id ?? null);
  const [detail, setDetail] = useState<DriveDetailDto | null>(null);
  const [cloudStatus, setCloudStatus] = useState<CloudInventoryStatusDto | null>(
    () => initialCache?.cloudStatus ?? null
  );
  const [auditEntries, setAuditEntries] = useState<TransferAuditEntry[]>([]);
  const [tab, setTab] = useState<DetailTab>("stats");
  const [collapsedMachines, setCollapsedMachines] = useState<Record<string, boolean>>({});
  const [driveFilter, setDriveFilter] = useState("");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [onlyOnline, setOnlyOnline] = useState(false);

  // Compact UI panels
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [showMeshHint, setShowMeshHint] = useState(false);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [mobileTopToolsOpen, setMobileTopToolsOpen] = useState(false);
  const [mobileDetailMoreOpen, setMobileDetailMoreOpen] = useState(false);
  const [mobileUuidHintOpen, setMobileUuidHintOpen] = useState(false);

  // Independent, multi-drive concurrent Scan Center state
  const [serverScans, setServerScans] = useState<DriveScanProgressDto[]>([]);
  const [safetyReport, setSafetyReport] = useState<AssetSafetyReportDto | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [safetyFilter, setSafetyFilter] = useState<"red" | "yellow" | "green" | "all">("red");
  const [safetyLoading, setSafetyLoading] = useState(false);
  const [activeScanDriveIds, setActiveScanDriveIds] = useState<Set<string>>(new Set());
  const [scanCenterOpen, setScanCenterOpen] = useState(false);
  const [expandedScanIds, setExpandedScanIds] = useState<Record<string, boolean>>({});
  const [clockTickMs, setClockTickMs] = useState<number>(() => Date.now());

  // Machine / Drive customization modal state
  const [editingMachine, setEditingMachine] = useState<{
    id: string;
    device_name: string;
    custom_name: string;
    color: string;
    group_name: string;
    physical_location: string;
    owner_contact_id: string;
    owner_name: string;
    description: string;
  } | null>(null);
  const [editingDriveMeta, setEditingDriveMeta] = useState<{
    id: string;
    rawLabel: string;
    custom_name: string;
    color: string;
    group_name: string;
    physical_location: string;
    owner_contact_id: string;
    owner_name: string;
    description: string;
  } | null>(null);

  const [customMount, setCustomMount] = useState("");
  const [customLabel, setCustomLabel] = useState("");
  const [writeMarker, setWriteMarker] = useState(false);

  const [shareDraft, setShareDraft] = useState<DriveSharePolicy | null>(null);
  const [friendsText, setFriendsText] = useState("");
  const [groupsText, setGroupsText] = useState("");
  const [orgsText, setOrgsText] = useState("");
  const [workspacesText, setWorkspacesText] = useState("");

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileEntryDto[]>([]);
  const [fileQuery, setFileQuery] = useState("");
  const [browseFolder, setBrowseFolder] = useState("");
  const [backupTargetDriveId, setBackupTargetDriveId] = useState("");
  const [backupTargetMachineKey, setBackupTargetMachineKey] = useState("");
  const [cloudFiles, setCloudFiles] = useState<DriveCloudBackupFileDto[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudLoaded, setCloudLoaded] = useState(false);
  const [restorePicker, setRestorePicker] = useState<null | {
    relPath?: string;
    title: string;
    initialPath: string;
  }>(null);

  const loadSafety321 = useCallback(async (f: "red" | "yellow" | "green" | "all") => {
    setSafetyLoading(true);
    try {
      const rep = await api.getAssetSafety321(f, 80);
      setSafetyReport(rep);
    } catch {
      // keep previous safetyReport if endpoint unavailable in lightweight mocks
    } finally {
      setSafetyLoading(false);
    }
  }, []);

  const loadDrives = useCallback(async () => {
    if (!hasCacheRef.current) setDrivesLoading(true);
    try {
      const [list, cloud, dash, devs, comps, cnts, scans, safety] = await Promise.all([
        api.drivesList(),
        api.cloudInventoryStatus().catch(() => null),
        api.syncDashboard().catch(() => null),
        api.listDevices().catch(() => []),
        api.listCompanies().catch(() => []),
        api.listContacts().catch(() => []),
        api.drivesScans().catch(() => [] as DriveScanProgressDto[]),
        api.getAssetSafety321(safetyFilter, 80).catch(() => null),
      ]);
      setDrives(list);
      setDevices(devs);
      setCompanies(comps);
      setContacts(cnts);
      setServerScans(scans);
      hasCacheRef.current = true;
      writeViewCache("drivepass_v1", {
        drives: list,
        devices: devs,
        companies: comps,
        contacts: cnts,
        syncDash: dash,
        cloudStatus: cloud,
      });
      if (safety) setSafetyReport(safety);
      if (scans.some((s) => s.status === "running")) {
        setScanCenterOpen(true);
      }
      if (cloud) setCloudStatus(cloud);
      if (dash) setSyncDash(dash);
      setSelectedId((prev) =>
        prev && list.some((d) => d.id === prev) ? prev : list[0]?.id ?? null
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDrivesLoading(false);
    }
  }, [safetyFilter]);

  const loadDetails = useCallback(async (id: string) => {
    try {
      const d = await api.driveDetails(id);
      setDetail(d);
      const pol = d.summary.share_policy;
      setShareDraft(pol);
      setFriendsText((pol.shared_friend_subs || []).join(", "));
      setGroupsText((pol.shared_group_ids || []).join(", "));
      setOrgsText((pol.shared_org_ids || []).join(", "));
      setWorkspacesText((pol.shared_workspace_ids || []).join(", "));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const res = await api.transferAuditLog(100);
      setAuditEntries(res.entries);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadDrives();
    void loadAudit();
    const onVolumesChanged = () => {
      void loadDrives();
    };
    window.addEventListener("skillpass:volumes-changed", onVolumesChanged);
    return () => {
      window.removeEventListener("skillpass:volumes-changed", onVolumesChanged);
    };
  }, [loadDrives, loadAudit]);

  useEffect(() => {
    if (selectedId) {
      void loadDetails(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetails]);

  const hasRunningScans =
    activeScanDriveIds.size > 0 || serverScans.some((s) => s.status === "running");

  // Live poll 3-stage scan progress from daemon whenever any scan is running
  useEffect(() => {
    if (!hasRunningScans) return;
    const pollTimer = window.setInterval(() => {
      setClockTickMs(Date.now());
      api
        .drivesScans()
        .then((scans) => {
          setServerScans(scans);
        })
        .catch(() => {});
    }, 600);
    return () => window.clearInterval(pollTimer);
  }, [hasRunningScans]);

  const handleScanDrive = async (driveId: string, forceRehash: boolean) => {
    setErr(null);
    setMsg(null);
    setScanCenterOpen(true);
    setActiveScanDriveIds((prev) => new Set(prev).add(driveId));
    // Trigger an immediate initial poll shortly after starting
    window.setTimeout(() => {
      api
        .drivesScans()
        .then((scans) => setServerScans(scans))
        .catch(() => {});
    }, 180);
    try {
      const res = await api.drivesScan({
        drive_id: driveId,
        force_rehash: forceRehash,
        write_marker: writeMarker,
      });
      setMsg(
        trf(
          "Szkennelés kész ({0}): {1} fájl ({2} BLAKE3 hash) · Bit-rot: {3}",
          "Scan complete ({0}): {1} files ({2} hashed) · Bit-rot: {3}",
          [
            res.summary.custom_name || res.summary.label,
            res.summary.file_count.toLocaleString(bcp47),
            res.hashed_files.toLocaleString(bcp47),
            res.snapshot.bitrot_count,
          ]
        )
      );
      await loadDrives();
      if (selectedId === res.summary.id) {
        await loadDetails(res.summary.id);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setActiveScanDriveIds((prev) => {
        const next = new Set(prev);
        next.delete(driveId);
        return next;
      });
    }
  };

  const handleScanCustomPath = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customMount.trim()) return;
    const customKey = `custom:${customMount.trim()}`;
    setErr(null);
    setMsg(null);
    setScanCenterOpen(true);
    setActiveScanDriveIds((prev) => new Set(prev).add(customKey));
    try {
      const res = await api.drivesScan({
        mount_path: customMount.trim(),
        label: customLabel.trim() || undefined,
        force_rehash: false,
        write_marker: writeMarker,
      });
      setCustomMount("");
      setCustomLabel("");
      setShowCustomForm(false);
      setSelectedId(res.summary.id);
      await loadDrives();
      await loadDetails(res.summary.id);
      setMsg(
        trf("Tároló indexelve: {0} ({1} fájl)", "Indexed storage: {0} ({1} files)", [
          res.summary.label,
          res.summary.file_count.toLocaleString(bcp47),
        ])
      );
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setActiveScanDriveIds((prev) => {
        const next = new Set(prev);
        next.delete(customKey);
        return next;
      });
    }
  };

  const loadCloudFiles = useCallback(async (driveId: string) => {
    if (!driveId || driveId.startsWith("remote::")) {
      setCloudFiles([]);
      setCloudLoaded(false);
      return;
    }
    setCloudLoading(true);
    try {
      const res = await api.driveCloudFiles(driveId);
      setCloudFiles(res.files || []);
      setCloudLoaded(true);
    } catch {
      setCloudFiles([]);
      setCloudLoaded(false);
    } finally {
      setCloudLoading(false);
    }
  }, []);

  const cloudFileByRelPath = useMemo(() => {
    const map = new Map<string, DriveCloudBackupFileDto>();
    for (const cf of cloudFiles) {
      map.set(cf.rel_path, cf);
    }
    return map;
  }, [cloudFiles]);

  const runCloudRestore = useCallback(
    async (relPath?: string, targetDir?: string) => {
      if (!detail) return;
      setBusy(true);
      setErr(null);
      setMsg(null);
      try {
        const res = await api.driveCloudRestore(detail.summary.id, {
          rel_path: relPath,
          target_dir: targetDir,
          overwrite: true,
        });
        const warnTxt =
          res.errors.length > 0 ? ` (${res.errors.slice(0, 2).join("; ")})` : "";
        setMsg(
          trf("Visszaállítás kész: {0} fájl ({1}) ide: {2}{3}", "Restore complete: {0} files ({1}) to {2}{3}", [res.restored_files, fmtBytes(res.restored_bytes), res.target_dir, warnTxt])
        );
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [detail, tr]
  );

  useEffect(() => {
    setCloudFiles([]);
    setCloudLoaded(false);
    setBrowseFolder("");
    setBackupTargetDriveId("");
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId || (tab !== "files" && tab !== "stats") || selectedId.startsWith("remote::")) {
      return;
    }
    api
      .driveFiles(selectedId, fileQuery.trim() || undefined, 400)
      .then(setDriveFiles)
      .catch(() => setDriveFiles([]));
  }, [fileQuery, selectedId, tab, detail?.summary.last_scan_ms]);

  const handleSaveSharing = async () => {
    if (!detail || !shareDraft) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    const splitCsv = (s: string) =>
      s
        .split(/[,\n]/)
        .map((x) => x.trim())
        .filter(Boolean);
    const updated: DriveSharePolicy = {
      ...shareDraft,
      shared_friend_subs: splitCsv(friendsText),
      shared_group_ids: splitCsv(groupsText),
      shared_org_ids: splitCsv(orgsText),
      shared_workspace_ids: splitCsv(workspacesText),
    };
    try {
      await api.driveUpdateSharing(detail.summary.id, updated);
      const cloud = await api.cloudInventoryExport(true);
      setCloudStatus(cloud);
      await loadDrives();
      await loadDetails(detail.summary.id);
      setMsg(
        updated.cloud_sync_opt_in
          ? tr("Megosztás és app.skillpass.space S3 opt-in csomag mentve!", "Sharing & cloud opt-in inventory bundle updated!")
          : tr("Megosztási szabályzat mentve (csak lokális tárolás).", "Sharing rules saved (local-only mode).")
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onlineCount = drives.filter((d) => d.is_online).length;
  const totalUsedBytes = drives.reduce((a, d) => a + (d.used_bytes || 0), 0);
  const totalFilesCount = drives.reduce((a, d) => a + (d.file_count || 0), 0);
  const bitrotAlerts = drives.reduce((a, d) => a + (d.last_bitrot_count || 0), 0);

  const localMachineName = useMemo(() => {
    const syncDev = syncDash?.device_name?.trim();
    if (syncDev && syncDev.toLowerCase() !== "filepass-node") {
      return syncDev;
    }
    const onlineLocal = drives.find(
      (d) =>
        !d.id.startsWith("remote::") &&
        d.is_online &&
        d.last_device_name?.trim() &&
        d.last_device_name.trim().toLowerCase() !== "filepass-node"
    );
    if (onlineLocal) return onlineLocal.last_device_name.trim();
    const anyLocal = drives.find(
      (d) =>
        !d.id.startsWith("remote::") &&
        d.last_device_name?.trim() &&
        d.last_device_name.trim().toLowerCase() !== "filepass-node"
    );
    if (anyLocal) return anyLocal.last_device_name.trim();
    return tr("Ez a gép", "This Device");
  }, [drives, isHu, syncDash?.device_name]);

  const matchDeviceRecord = useCallback(
    (rawName: string, peerId?: string): DeviceDirectoryDto | undefined => {
      const cleanRaw = rawName.trim().toLowerCase();
      if (peerId) {
        const byPeer = devices.find((d) => d.peer_id && d.peer_id === peerId);
        if (byPeer) return byPeer;
      }
      return devices.find(
        (d) =>
          d.device_name.trim().toLowerCase() === cleanRaw ||
          d.id.trim().toLowerCase() === cleanRaw
      );
    },
    [devices]
  );

  interface MachineGroup {
    key: string;
    name: string;
    legacyAlias?: string;
    peerId?: string;
    osHint?: string;
    isLocal: boolean;
    isOnline: boolean;
    connectionKind?: string;
    users: string[];
    drives: DriveSummaryDto[];
    device?: DeviceDirectoryDto;
  }

  const allMachineGroups = useMemo<MachineGroup[]>(() => {
    const map = new Map<string, MachineGroup>();

    const ensureMachine = (rawName: string, isLocal: boolean, peerId?: string) => {
      const cleanName = rawName.trim() || localMachineName;
      const key = isLocal ? "__local__" : cleanName.toLowerCase();
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          name: cleanName,
          peerId,
          isLocal,
          isOnline: isLocal,
          users: [],
          drives: [],
          device: matchDeviceRecord(cleanName, peerId),
        };
        map.set(key, g);
      } else {
        if (!g.peerId && peerId) g.peerId = peerId;
        if (!g.device) g.device = matchDeviceRecord(cleanName, peerId);
      }
      return g;
    };

    ensureMachine(localMachineName, true, syncDash?.status.endpoint_id);

    // 1. Place each drive under its actual machine (NEVER lump another machine's offline C:\ or D:\ onto local!)
    for (const d of drives) {
      const isRemoteMesh = d.id.startsWith("remote::");
      const driveDev = d.last_device_name?.trim() || "";
      const belongsToLocal =
        !isRemoteMesh &&
        (d.is_online ||
          !driveDev ||
          driveDev.toLowerCase() === localMachineName.toLowerCase());
      const machineName = belongsToLocal
        ? localMachineName
        : driveDev || (tr("Távoli gép", "Remote Machine"));
      const grp = ensureMachine(machineName, belongsToLocal);
      if (d.is_online) grp.isOnline = true;
      const usr = d.last_user_label?.trim();
      if (usr && !grp.users.includes(usr)) grp.users.push(usr);
      if (!grp.osHint && isWindowsDriveList([d])) grp.osHint = "windows";
      grp.drives.push(d);
    }

    // Helper: find matching Windows host group when peer announces legacy "filepass-node"
    const findWindowsReconcileTarget = (): MachineGroup | undefined => {
      for (const g of map.values()) {
        if (!g.isLocal && isWindowsDriveList(g.drives)) {
          return g;
        }
      }
      return undefined;
    };

    // 2. Attach P2P peers, reconciling legacy "filepass-node" Windows node with Windows drives host
    for (const peer of syncDash?.peers || []) {
      const rawPeerName = (peer.device_name || peer.short_id || "").trim();
      const matchedDev = matchDeviceRecord(rawPeerName, peer.endpoint_id);
      const devOs = (matchedDev?.os || "").toLowerCase();
      if (rawPeerName.toLowerCase() === "filepass-node") {
        const winTarget = findWindowsReconcileTarget();
        if (winTarget && (!devOs || devOs.includes("windows"))) {
          if (peer.online) winTarget.isOnline = true;
          winTarget.peerId = winTarget.peerId || peer.endpoint_id;
          winTarget.legacyAlias = "filepass-node";
          winTarget.osHint = winTarget.osHint || matchedDev?.os || "windows";
          if (peer.connection_kind) winTarget.connectionKind = peer.connection_kind;
          if (!winTarget.device && matchedDev) winTarget.device = matchedDev;
          continue;
        }
      }
      const grp = ensureMachine(rawPeerName, false, peer.endpoint_id);
      if (peer.online) grp.isOnline = true;
      if (peer.connection_kind) grp.connectionKind = peer.connection_kind;
      if (!grp.osHint && matchedDev?.os) grp.osHint = matchedDev.os;
    }

    // 3. Ensure directory devices not yet present (and skip standalone empty "filepass-node" if already reconciled)
    for (const dev of devices) {
      const low = dev.device_name.trim().toLowerCase();
      if (!low || low === localMachineName.toLowerCase()) continue;
      if (low === "filepass-node") {
        const alreadyReconciled = Array.from(map.values()).some(
          (g) => g.legacyAlias === "filepass-node" || g.peerId === dev.peer_id
        );
        if (alreadyReconciled) continue;
      }
      if (!map.has(low)) {
        const g = ensureMachine(dev.device_name, false, dev.peer_id);
        g.device = dev;
        g.isOnline = false;
        g.osHint = dev.os || g.osHint;
      }
    }

    const list = Array.from(map.values());
    for (const grp of list) {
      grp.drives.sort((a, b) => {
        if (a.is_online !== b.is_online) return a.is_online ? -1 : 1;
        if (a.is_removable !== b.is_removable) return a.is_removable ? 1 : -1;
        return (a.custom_name || a.label).localeCompare(b.custom_name || b.label);
      });
    }
    list.sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return (a.device?.custom_name || a.name).localeCompare(b.device?.custom_name || b.name);
    });
    return list;
  }, [devices, drives, isHu, localMachineName, matchDeviceRecord, syncDash]);

  useEffect(() => {
    if ((!focusDeviceKey && !focusMountPath) || allMachineGroups.length === 0) return;
    if (focusMountPath) {
      const mpNorm = focusMountPath.trim().replace(/\\/g, "/");
      const driveMatch = drives.find(
        (d) =>
          d.last_mount_path.replace(/\\/g, "/") === mpNorm ||
          (mpNorm !== "/" && d.last_mount_path.replace(/\\/g, "/").startsWith(mpNorm))
      );
      if (driveMatch) {
        setSelectedId(driveMatch.id);
        return;
      }
    }
    if (!focusDeviceKey) return;
    const fk = focusDeviceKey.trim().toLowerCase();
    const target = allMachineGroups.find(
      (g) =>
        g.key === fk ||
        g.name.toLowerCase() === fk ||
        g.legacyAlias?.toLowerCase() === fk ||
        g.peerId?.toLowerCase() === fk ||
        g.device?.id.toLowerCase() === fk ||
        g.device?.device_name.toLowerCase() === fk ||
        (g.device?.custom_name || "").toLowerCase() === fk
    );
    if (target) {
      setCollapsedMachines((prev) => ({ ...prev, [target.key]: false }));
      if (target.drives[0]) {
        setSelectedId(target.drives[0].id);
      }
    }
  }, [focusDeviceKey, focusMountPath, drives, allMachineGroups]);

  const virtualExplorer = useMemo(() => {
    const prefix = browseFolder ? `${browseFolder.replace(/\/+$/, "")}/` : "";
    const folderAgg = new Map<string, { name: string; fullPath: string; totalBytes: number; fileCount: number }>();
    const directFiles: DriveFileEntryDto[] = [];
    for (const f of driveFiles) {
      const norm = f.rel_path.replace(/\\/g, "/").replace(/^\/+/, "");
      if (prefix && !norm.startsWith(prefix)) continue;
      const rest = norm.slice(prefix.length);
      if (!rest) continue;
      const slashIdx = rest.indexOf("/");
      if (slashIdx >= 0) {
        const subName = rest.slice(0, slashIdx);
        const fullPath = prefix ? `${browseFolder.replace(/\/+$/, "")}/${subName}` : subName;
        const cur = folderAgg.get(fullPath) || { name: subName, fullPath, totalBytes: 0, fileCount: 0 };
        if (!f.is_dir) {
          cur.totalBytes += f.size || 0;
          cur.fileCount += 1;
        }
        folderAgg.set(fullPath, cur);
      } else if (f.is_dir) {
        const fullPath = prefix ? `${browseFolder.replace(/\/+$/, "")}/${rest}` : rest;
        if (!folderAgg.has(fullPath)) {
          folderAgg.set(fullPath, { name: rest, fullPath, totalBytes: 0, fileCount: 0 });
        }
      } else {
        directFiles.push(f);
      }
    }
    const folders = Array.from(folderAgg.values()).sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name));
    directFiles.sort((a, b) => (b.size || 0) - (a.size || 0));
    const maxBytes = Math.max(1, folders[0]?.totalBytes || directFiles[0]?.size || 1);
    return { folders, directFiles, maxBytes };
  }, [driveFiles, browseFolder]);

  const allGroupsList = useMemo(() => {
    const s = new Set<string>();
    for (const dev of devices) {
      if (dev.group_name?.trim()) s.add(dev.group_name.trim());
    }
    for (const d of drives) {
      if (d.group_name?.trim()) s.add(d.group_name.trim());
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [devices, drives]);

  const ownerOptions = useMemo(() => {
    const list: Array<{ id: string; label: string; kind: "company" | "person" }> = [];
    for (const c of companies) {
      list.push({ id: `cmp:${c.id}`, label: c.name, kind: "company" });
    }
    for (const p of contacts) {
      const lbl = p.company ? `${p.name} (${p.company})` : p.name;
      list.push({ id: `per:${p.id}`, label: lbl, kind: "person" });
    }
    return list;
  }, [companies, contacts]);

  const filteredMachineGroups = useMemo(() => {
    const q = driveFilter.trim().toLowerCase();
    return allMachineGroups
      .map((grp) => {
        const grpTag = grp.device?.group_name?.trim() || "";
        const grpMatchesFilter = groupFilter === "all" || grpTag === groupFilter;
        const machineMatch =
          !q ||
          grp.name.toLowerCase().includes(q) ||
          (grp.legacyAlias || "").toLowerCase().includes(q) ||
          (grp.device?.custom_name || "").toLowerCase().includes(q) ||
          grpTag.toLowerCase().includes(q) ||
          (grp.device?.physical_location || "").toLowerCase().includes(q) ||
          (grp.device?.owner_name || "").toLowerCase().includes(q);
        const matchingDrives = grp.drives.filter((d) => {
          if (onlyOnline && !d.is_online) return false;
          if (groupFilter !== "all") {
            const dg = (d.group_name || grpTag).trim();
            if (dg !== groupFilter) return false;
          }
          if (machineMatch && grpMatchesFilter) return true;
          return (
            d.label.toLowerCase().includes(q) ||
            (d.custom_name || "").toLowerCase().includes(q) ||
            (d.group_name || "").toLowerCase().includes(q) ||
            (d.physical_location || "").toLowerCase().includes(q) ||
            (d.owner_name || "").toLowerCase().includes(q) ||
            d.model.toLowerCase().includes(q) ||
            d.manufacturer.toLowerCase().includes(q) ||
            d.last_mount_path.toLowerCase().includes(q) ||
            d.serial_masked.toLowerCase().includes(q)
          );
        });
        if (groupFilter !== "all" && !grpMatchesFilter && matchingDrives.length === 0) return null;
        if (onlyOnline && matchingDrives.length === 0) return null;
        if (q && !machineMatch && matchingDrives.length === 0) return null;
        return { ...grp, drives: matchingDrives };
      })
      .filter((x): x is MachineGroup => x !== null);
  }, [allMachineGroups, driveFilter, groupFilter, onlyOnline]);

  const onlineMachinesCount = allMachineGroups.filter((g) => g.isOnline).length;
  const allExpanded = allMachineGroups.every((g) => !collapsedMachines[g.key]);

  const cloudPct = cloudStatus
    ? Math.min(
        100,
        Math.round(
          (cloudStatus.estimated_bundle_bytes / Math.max(1, cloudStatus.free_quota_bytes)) * 100
        )
      )
    : 0;

  const runningScanCount = serverScans.filter((s) => s.status === "running").length;

  const renderStageRow = (
    stepNum: number,
    title: string,
    stage: DriveScanStageStatus,
    extraMetrics: React.ReactNode
  ) => (
    <div className={`dp-scan-stage-row is-${stage.status}`}>
      <div className="dp-scan-stage-head">
        <StageStatusIcon status={stage.status} />
        <span className="dp-scan-stage-title">
          {stepNum}. {title}
        </span>
        {stage.elapsed_ms > 0 && (
          <span className="mono-num muted-sm">{(stage.elapsed_ms / 1000).toFixed(1)}s</span>
        )}
      </div>
      <div className="dp-scan-stage-body">
        <span className="muted-sm">{stage.detail}</span>
        {extraMetrics}
        {stage.current_path && (
          <div className="dp-scan-stage-path" title={stage.current_path}>
            <code>{stage.current_path}</code>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      className={`drives-workspace dp-v2 ${isMobile ? `is-mobile dp-mobile-${mobilePane}` : ""}`}
    >
      {/* Compact Header + Inline Metric Pills */}
      <div className="dp-topbar">
        <div className="dp-topbar-title">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <AppIconBadge appId="drives" size="md" />
            <strong style={{ fontSize: 16 }}>DrivePass</strong>
            {(!isMobile || mobileTopToolsOpen) && (
              <div className="dp-stat-pills">
                <span className="dp-stat-pill">
                  <Server size={11} />{" "}
                  <strong>
                    {onlineMachinesCount}/{allMachineGroups.length}
                  </strong>{" "}
                  {tr("gép", "hosts")}
                </span>
                <span className="dp-stat-pill">
                  <HardDrive size={11} />{" "}
                  <strong>
                    {onlineCount}/{drives.length}
                  </strong>{" "}
                  {tr("meghajtó", "drives")}
                </span>
                <span className="dp-stat-pill">
                  <strong>{fmtBytes(totalUsedBytes)}</strong> · {totalFilesCount.toLocaleString(bcp47)}{" "}
                  {tr("fájl", "files")}
                </span>
                <span className={`dp-stat-pill ${bitrotAlerts > 0 ? "is-danger" : "is-ok"}`}>
                  {bitrotAlerts > 0
                    ? `⚠ ${bitrotAlerts} bit-rot`
                    : tr("✓ Bit-rot: 0", "✓ Healthy")}
                </span>
                <span className="dp-stat-pill">
                  <Cloud size={11} />{" "}
                  {cloudStatus ? fmtBytes(cloudStatus.estimated_bundle_bytes) : "0 B"} / 100 MB
                </span>
                {safetyReport && (
                  <span className={`dp-stat-pill ${safetyReport.red_files > 0 ? "is-danger" : "is-ok"}`}>
                    <ShieldCheck size={11} />{" "}
                    {trf("3-2-1: {0}/100", "3-2-1: {0}/100", [safetyReport.overall_score])}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="dp-topbar-actions">
          {(!isMobile || mobileTopToolsOpen) && (
            <>
              <button
                type="button"
                className={`btn-sm ${showMeshHint ? "primary" : ""}`}
                onClick={() => setShowMeshHint((v) => !v)}
                title={tr("Többgépes szinkron súgó", "Multi-device help")}
              >
                <HelpCircle size={13} />
              </button>
              <button
                type="button"
                className={`btn-sm ${showCustomForm ? "primary" : ""}`}
                onClick={() => setShowCustomForm((v) => !v)}
              >
                <FolderPlus size={13} /> {tr("Egyéni mappa", "Add Path")}
              </button>
              <button
                type="button"
                className={`btn-sm ${scanCenterOpen ? "primary" : ""}`}
                onClick={() => setScanCenterOpen((v) => !v)}
              >
                <Activity size={13} className={runningScanCount > 0 ? "spin" : ""} />{" "}
                {runningScanCount > 0
                  ? trf("Szkennelések ({0} aktív)", "Scans ({0} active)", [runningScanCount])
                  : trf("Szkennelések ({0})", "Scans ({0})", [serverScans.length])}
              </button>
              <button
                type="button"
                className={`btn-sm ${safetyOpen ? "primary" : ""}`}
                onClick={() => setSafetyOpen((v) => !v)}
              >
                <ShieldCheck size={13} />{" "}
                {safetyReport
                  ? trf("3-2-1 Védelem ({0}%)", "3-2-1 Safety ({0}%)", [safetyReport.overall_score])
                  : tr("3-2-1 Vagyonbiztonság", "3-2-1 Safety")}
              </button>
            </>
          )}
          {isMobile && (
            <button
              type="button"
              className={`btn-sm ${mobileTopToolsOpen ? "primary" : ""}`}
              onClick={() => setMobileTopToolsOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} /> {tr("Eszközök", "Tools")}
            </button>
          )}
          <button type="button" className="btn-sm primary" disabled={busy} onClick={loadDrives}>
            <RefreshCw size={13} /> {tr("Frissítés", "Refresh")}
          </button>
        </div>
      </div>

      {err && <div className="viewer-warn">{err}</div>}
      {msg && <div className="dict-status">{msg}</div>}

      {/* Beginner-Friendly Sync Mode Summary Bar */}
      {drives.length > 0 && (() => {
        const localOnly = drives.filter((d) => {
          const m = d.share_policy?.cloud_sync_mode || (d.cloud_sync_opt_in ? "structure_only" : "off");
          return m === "off" && !d.share_policy?.own_devices;
        }).length;
        const treeOnly = drives.filter((d) => {
          const m = d.share_policy?.cloud_sync_mode || (d.cloud_sync_opt_in ? "structure_only" : "off");
          return m === "structure_only";
        }).length;
        const fullCloud = drives.filter((d) => {
          const m = d.share_policy?.cloud_sync_mode || "off";
          return m === "backup" || m === "backup_3x";
        }).length;
        const p2pShared = drives.filter((d) => Boolean(d.share_policy?.own_devices)).length;
        return (
          <div className="dp-sync-summary-bar" role="status" aria-label={tr("Meghajtók szinkron állapota", "Drive sync summary")}>
            <span className="dp-sync-summary-pill is-local">
              <HardDrive size={12} />
              <strong>{localOnly}</strong> {tr("Csak helyben", "Local only")}
            </span>
            <span className="dp-sync-summary-pill is-tree">
              <ClipboardList size={12} />
              <strong>{treeOnly}</strong> {tr("Csak fájlstruktúra (Felhő)", "File list only")}
            </span>
            <span className="dp-sync-summary-pill is-cloud">
              <Cloud size={12} />
              <strong>{fullCloud}</strong> {tr("Teljes felhő mentés", "Full cloud backup")}
            </span>
            <span className="dp-sync-summary-pill is-p2p">
              <Share2 size={12} />
              <strong>{p2pShared}</strong> {tr("Gép ↔ Gép (P2P)", "Device ↔ Device (P2P)")}
            </span>
          </div>
        );
      })()}

      {/* Optional Info Banner (collapsible instead of permanently eating vertical space) */}
      {showMeshHint && (
        <div className="drives-mesh-banner">
          <Laptop size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            {tr("Több eszköz (Mac, Windows, Android) meghajtóinak közös megjelenítése: engedélyezd a meghajtónál a „Megosztás a saját bejelentkezett gépeim között” kapcsolót és párosítsd a gépeket a P2P Sync fülön. A Windows vagy más gépek offline meghajtói a saját gépük kártyája alatt jelennek meg.", "Cross-device inventory: enable 'Share across my own signed-in devices' on drives and pair devices in P2P Sync.")}
          </div>
          <label className="modal-check" style={{ margin: 0, whiteSpace: "nowrap" }}>
            <input
              type="checkbox"
              checked={writeMarker}
              onChange={(e) => setWriteMarker(e.target.checked)}
            />
            <span>{tr(".skillpass-drive.json írása", "Write marker")}</span>
          </label>
        </div>
      )}

      {/* Optional Add Custom Path Form (collapsible) */}
      {showCustomForm && (
        <form className="drives-custom-form" onSubmit={handleScanCustomPath}>
          <input
            className="path-input"
            style={{ flex: "2 1 200px", minWidth: 0 }}
            value={customMount}
            onChange={(e) => setCustomMount(e.target.value)}
            placeholder={
              tr("Egyéni meghajtó vagy mappa útvonala (pl. /Volumes/T7 vagy D:\\Backups)", "Mount path or folder to index")
            }
          />
          <input
            className="path-input"
            style={{ flex: "1 1 140px", minWidth: 0 }}
            value={customLabel}
            onChange={(e) => setCustomLabel(e.target.value)}
            placeholder={tr("Címke (pl. Piros Samsung T7)", "Label")}
          />
          <button
            className="btn-sm primary"
            type="submit"
            disabled={!customMount.trim()}
          >
            <Sparkles size={13} /> {tr("Indexelés & Felvétel", "Index Path")}
          </button>
        </form>
      )}

      {/* Independent, Expandable 3-Stage Scan Center */}
      {scanCenterOpen && (
        <div className="dp-scan-center">
          <div className="dp-scan-center-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Activity size={14} style={{ color: "var(--brand)" }} />
              <strong>
                {tr("Szkennelési folyamatok (3 független fázis · egyenként lenyitható)", "Drive Scans (Independent · Expandable 3-Stage Pipeline)")}
              </strong>
            </div>
            <button
              type="button"
              className="btn-xs"
              onClick={() => setScanCenterOpen(false)}
            >
              {tr("Elrejtés", "Hide")}
            </button>
          </div>

          {serverScans.length === 0 ? (
            <div className="muted-sm" style={{ padding: "6px 2px" }}>
              {tr("Jelenleg nincs rögzített szkennelés. Indíts egy „Gyors index” vagy „Bit-rot ellenőrzés” folyamatot bármely online meghajtón — egyszerre több is futhat.", "No scans recorded yet. Start Quick Scan or Bit-Rot Check on any online drive.")}
            </div>
          ) : (
            <div className="dp-scan-list">
              {serverScans.map((scan) => {
                const isRunning = scan.status === "running";
                const isExpanded = expandedScanIds[scan.scan_id] ?? isRunning;
                const elapsedMs =
                  (scan.finished_at_ms ?? clockTickMs) - scan.started_at_ms;
                return (
                  <div
                    key={scan.scan_id}
                    className={`dp-scan-card is-${scan.status}`}
                  >
                    <button
                      type="button"
                      className="dp-scan-card-summary"
                      onClick={() =>
                        setExpandedScanIds((prev) => ({
                          ...prev,
                          [scan.scan_id]: !isExpanded,
                        }))
                      }
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {isRunning ? (
                          <Loader2 size={14} className="spin" style={{ color: "var(--brand)" }} />
                        ) : scan.status === "completed" ? (
                          <CheckCircle2 size={14} className="ok-ico" />
                        ) : (
                          <XCircle size={14} style={{ color: "var(--danger, #ef4444)" }} />
                        )}
                        <strong className="truncate">{scan.label}</strong>
                        <span className="pill-badge">
                          {scan.force_rehash
                            ? tr("Teljes BLAKE3 Bit-rot", "Full Bit-Rot")
                            : tr("Gyors index", "Quick Index")}
                        </span>
                        <span
                          className={`pill-badge ${
                            scan.status === "completed"
                              ? "ok"
                              : scan.status === "failed"
                                ? "danger"
                                : ""
                          }`}
                        >
                          {activeStageSummary(scan, lang)}
                        </span>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                        {scan.stage_tree.files_seen > 0 && (
                          <span className="muted-sm mono-num">
                            {scan.stage_tree.files_seen.toLocaleString(bcp47)}{" "}
                            {tr("fájl", "files")} · {fmtBytes(scan.stage_tree.bytes_seen)}
                          </span>
                        )}
                        <span className="dp-scan-timer mono-num">
                          ⏱ {fmtScanElapsed(elapsedMs)}
                        </span>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="dp-scan-stages-grid">
                        {renderStageRow(
                          1,
                          tr("Hardver & kötet ellenőrzés", "Hardware & Volume Verification"),
                          scan.stage_hardware,
                          null
                        )}
                        {renderStageRow(
                          2,
                          tr("Könyvtárfa & fájlméretek", "Directory Tree & File Sizes"),
                          scan.stage_tree,
                          scan.stage_tree.files_seen > 0 ? (
                            <span className="mono-num muted-sm">
                              {" "}
                              · {scan.stage_tree.files_seen.toLocaleString(bcp47)}{" "}
                              {tr("fájl", "files")} ·{" "}
                              {scan.stage_tree.folders_seen.toLocaleString(bcp47)}{" "}
                              {tr("mappa", "dirs")} · {fmtBytes(scan.stage_tree.bytes_seen)}
                            </span>
                          ) : null
                        )}
                        {renderStageRow(
                          3,
                          tr("BLAKE3 indexelés & Bit-rot ellenőrzés", "BLAKE3 Hashing & Bit-Rot"),
                          scan.stage_hash,
                          scan.stage_hash.hashed_files > 0 || scan.stage_hash.skipped_unchanged > 0 ? (
                            <span className="mono-num muted-sm">
                              {" "}
                              · {scan.stage_hash.hashed_files.toLocaleString(bcp47)} hash ·{" "}
                              {scan.stage_hash.skipped_unchanged.toLocaleString(bcp47)}{" "}
                              {tr("változatlan", "unchanged")} · bit-rot:{" "}
                              {scan.stage_hash.bitrot_count}
                            </span>
                          ) : null
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Expandable 3-2-1 Enterprise Asset Safety Center */}
      {safetyOpen && safetyReport && (
        <div className="dp-scan-center" style={{ borderLeft: "4px solid #7C3AED" }}>
          <div className="dp-scan-center-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <ShieldCheck size={15} color="#7C3AED" />
              <strong>{tr("3-2-1 Vagyonbiztonsági Központ", "3-2-1 Enterprise Asset Safety Center")}</strong>
              <span className={`pill-badge ${safetyReport.overall_score >= 80 ? "ok" : safetyReport.red_files > 0 ? "danger" : ""}`}>
                {trf("{0}/100 pont", "{0}/100 score", [safetyReport.overall_score])}
              </span>
              <span className="pill-badge muted">
                {trf("3 másolat: {0}%", "3 copies: {0}%", [safetyReport.rule_3_copies_pct.toFixed(1)])}
              </span>
              <span className={`pill-badge ${safetyReport.rule_2_media_ok ? "ok" : "danger"}`}>
                {trf("2 adathordozó ({0})", "2 media ({0})", [safetyReport.distinct_media_count])}
              </span>
              <span className={`pill-badge ${safetyReport.rule_1_offsite_ok ? "ok" : "danger"}`}>
                {trf("1 külső/felhő ({0})", "1 off-site/cloud ({0})", [safetyReport.offsite_or_cloud_volumes])}
              </span>
            </div>
            <button
              type="button"
              className="btn-xs"
              onClick={() => loadSafety321(safetyFilter)}
              disabled={safetyLoading}
            >
              <RefreshCw size={12} className={safetyLoading ? "spin" : ""} />{" "}
              {tr("Újraszámolás", "Recalculate")}
            </button>
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
            {(
              [
                ["red", trf("Kockázatos 1 példány ({0} · {1})", "Risk 1 copy ({0} · {1})", [safetyReport.red_files, fmtBytes(safetyReport.red_bytes)])],
                ["yellow", trf("Figyelem 2 példány ({0} · {1})", "Warn 2 copies ({0} · {1})", [safetyReport.yellow_files, fmtBytes(safetyReport.yellow_bytes)])],
                ["green", trf("Biztonságos 3+ ({0} · {1})", "Safe 3+ ({0} · {1})", [safetyReport.green_files, fmtBytes(safetyReport.green_bytes)])],
                ["all", trf("Mind ({0})", "All ({0})", [safetyReport.unique_content_hashes])],
              ] as ["red" | "yellow" | "green" | "all", string][]
            ).map(([fId, fLabel]) => (
              <button
                key={fId}
                type="button"
                className={`btn-xs ${safetyFilter === fId ? "primary" : ""}`}
                onClick={() => {
                  setSafetyFilter(fId);
                  loadSafety321(fId);
                }}
              >
                {fLabel}
              </button>
            ))}
          </div>

          <div style={{ display: "grid", gap: 6, marginTop: 8, maxHeight: 280, overflowY: "auto" }}>
            {safetyReport.items.length === 0 ? (
              <div className="muted-sm" style={{ padding: "6px 2px" }}>
                {tr("Nincs fájl ebben a kategóriában — futtass Gyors indexet vagy Bit-rot ellenőrzést a meghajtókon.", "No files match this filter yet — run Quick Index on your drives.")}
              </div>
            ) : (
              safetyReport.items.map((item) => {
                const firstOnlineMount = item.locations.find((l) => Boolean(l.mount_path))?.mount_path || "";
                const color =
                  item.copy_count >= 3
                    ? "#059669"
                    : item.copy_count === 2
                      ? "#D97706"
                      : "#DC2626";
                return (
                  <div
                    key={`${item.blake3_short}-${item.rel_path}`}
                    className="ws-card"
                    style={{
                      borderLeft: `4px solid ${color}`,
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong>{item.name}</strong>
                        <span className="muted-sm">{fmtBytes(item.size)}</span>
                        <span className={`pill-badge ${item.copy_count >= 3 ? "ok" : item.copy_count <= 1 ? "danger" : ""}`}>
                          {trf("{0} példány", "{0} copies", [item.copy_count])}
                        </span>
                        {item.has_offsite && (
                          <span className="pill-badge ok">{tr("Van off-site", "Has off-site")}</span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                        <code className="dict-ref" style={{ fontSize: 10 }}>{item.rel_path}</code>
                        {item.locations.map((loc) => (
                          <span key={loc.volume_id} className="pill-badge muted">
                            {`${loc.volume_label}${loc.host_name ? ` (${loc.host_name})` : ""}`}
                          </span>
                        ))}
                      </div>
                    </div>
                    {onOpenCopyPassWithPath && firstOnlineMount && (
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={() => onOpenCopyPassWithPath(firstOnlineMount)}
                      >
                        <Copy size={11} />{" "}
                        {tr("Mentés CopyPass-szal", "Back up with CopyPass")}
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="drives-layout dp-split">
        {/* Left Compact Machines -> Drives Sidebar */}
        <div className="drive-list">
          <div className="dp-filter-row">
            <div className="machine-search-wrap" style={{ flex: 1 }}>
              <Search size={13} />
              <input
                value={driveFilter}
                onChange={(e) => setDriveFilter(e.target.value)}
                placeholder={tr("Gép, meghajtó, SN…", "Filter machines or drives…")}
              />
            </div>
            <button
              type="button"
              className={`btn-xs ${onlyOnline ? "primary" : ""}`}
              onClick={() => setOnlyOnline((v) => !v)}
              title={tr("Csak online meghajtók", "Online only")}
            >
              {tr("Online", "Online")}
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                if (allExpanded) {
                  const next: Record<string, boolean> = {};
                  for (const g of allMachineGroups) next[g.key] = true;
                  setCollapsedMachines(next);
                } else {
                  setCollapsedMachines({});
                }
              }}
            >
              {allExpanded ? (tr("Becsuk", "Collapse")) : tr("Kinyit", "Expand")}
            </button>
          </div>

          {allGroupsList.length > 0 && (
            <div className="drive-group-filter-bar">
              <button
                type="button"
                className={`btn-xs ${groupFilter === "all" ? "primary" : ""}`}
                onClick={() => setGroupFilter("all")}
              >
                {tr("Mind", "All")}
              </button>
              {allGroupsList.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={`btn-xs ${groupFilter === g ? "primary" : ""}`}
                  onClick={() => setGroupFilter(groupFilter === g ? "all" : g)}
                >
                  <Tag size={10} /> {g}
                </button>
              ))}
            </div>
          )}

          {drivesLoading && filteredMachineGroups.length === 0 ? (
            <ModuleSkeleton variant="list" />
          ) : (
            filteredMachineGroups.map((grp) => {
            const isCollapsed = Boolean(collapsedMachines[grp.key]);
            const displayMachineName = grp.device?.custom_name?.trim() || grp.name;
            const machineColor = grp.device?.color || (grp.isLocal ? "#2563EB" : "#0891B2");
            const isMobileName = /android|galaxy|pixel|phone|iphone|ipad/i.test(grp.name);
            const grpOnlineDrives = grp.drives.filter((d) => d.is_online).length;
            const latestMachineScan = serverScans.find((s) =>
              grp.drives.some((d) => d.id === s.drive_id && s.status === "running")
            );
            return (
              <div
                key={grp.key}
                className="dp-machine-card"
                style={{ borderLeft: `3px solid ${machineColor}` }}
              >
                <div className="dp-machine-head-row">
                  <button
                    type="button"
                    className="dp-machine-head"
                    onClick={() =>
                      setCollapsedMachines((prev) => ({
                        ...prev,
                        [grp.key]: !prev[grp.key],
                      }))
                    }
                  >
                    <div className="dp-machine-title">
                      {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      {isMobileName ? (
                        <Smartphone size={14} color={machineColor} />
                      ) : grp.isLocal ? (
                        <Laptop size={14} color={machineColor} />
                      ) : (
                        <Server size={14} color={machineColor} />
                      )}
                      <strong className="truncate">{displayMachineName}</strong>
                      {grp.isLocal ? (
                        <span className="pill-badge ok">{tr("Ez a gép", "Local")}</span>
                      ) : (
                        <span className={`pill-badge ${grp.isOnline ? "ok" : "muted"}`}>
                          {grp.isOnline ? tr("Online", "Online") : tr("Offline", "Offline")}
                        </span>
                      )}
                      {grp.legacyAlias && (
                        <span
                          className="pill-badge"
                          title={
                            trf("Korábbi P2P névről ({0}) egyesítve", "Merged from legacy P2P name ({0})", [grp.legacyAlias])
                          }
                        >
                          alias: {grp.legacyAlias}
                        </span>
                      )}
                      {latestMachineScan && (
                        <Loader2 size={12} className="spin" style={{ color: "var(--brand)" }} />
                      )}
                    </div>
                    <div className="dp-machine-sub">
                      <span>
                        {grpOnlineDrives}/{grp.drives.length} {tr("meghajtó", "drives")}
                        {grp.osHint ? ` · ${grp.osHint}` : ""}
                        {grp.device?.group_name ? ` · ${grp.device.group_name}` : ""}
                        {grp.device?.owner_name
                          ? ` · ${grp.device.owner_name}`
                          : grp.users.length > 0
                            ? ` · ${grp.users[0]}`
                            : ""}
                      </span>
                    </div>
                  </button>
                  {onOpenMonitorPass && (
                    <button
                      type="button"
                      className="btn-xs"
                      title={tr("Megnyitás MonitorPass-ban", "Open in MonitorPass")}
                      onClick={() => onOpenMonitorPass(grp.device?.id || grp.name)}
                    >
                      <Activity size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-xs"
                    title={tr("Gép testreszabása", "Customize machine")}
                    onClick={() =>
                      setEditingMachine({
                        id: grp.device?.id || (grp.isLocal ? "dev-local" : ""),
                        device_name: grp.device?.device_name || grp.name,
                        custom_name: grp.device?.custom_name || "",
                        color: machineColor,
                        group_name: grp.device?.group_name || "",
                        physical_location: grp.device?.physical_location || "",
                        owner_contact_id: grp.device?.owner_contact_id || "",
                        owner_name: grp.device?.owner_name || "",
                        description: grp.device?.description || grp.device?.notes || "",
                      })
                    }
                  >
                    <Edit3 size={12} />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="dp-machine-drives">
                    {grp.drives.length === 0 ? (
                      <div className="dp-empty-drives">
                        {tr("Nincs megosztott meghajtó erről a gépről.", "No shared drives yet.")}
                      </div>
                    ) : (
                      grp.drives.map((d) => {
                        const active = d.id === selectedId;
                        const isRemote = d.id.startsWith("remote::");
                        const driveAccent = d.color?.trim() || "";
                        const liveScan = serverScans.find(
                          (s) => s.drive_id === d.id && s.status === "running"
                        );
                        const isDriveScanning =
                          activeScanDriveIds.has(d.id) || Boolean(liveScan);
                        const capPct =
                          d.total_bytes > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  ((d.total_bytes - d.available_bytes) / d.total_bytes) * 100
                                )
                              )
                            : 0;
                        return (
                          <div
                            key={d.id}
                            className={`dp-drive-row ${active ? "active" : ""} ${
                              isDriveScanning ? "scanning" : ""
                            }`}
                            style={
                              driveAccent ? { borderLeft: `3px solid ${driveAccent}` } : undefined
                            }
                            onClick={() => {
                              setSelectedId(d.id);
                              if (isMobile) setMobilePane("detail");
                            }}
                          >
                            <div className="dp-drive-row-top">
                              <div className="dp-drive-name-wrap">
                                {driveAccent && (
                                  <span
                                    className="dp-accent-dot"
                                    style={{ background: driveAccent }}
                                  />
                                )}
                                {d.is_removable ? (
                                  <Usb size={13} style={{ flexShrink: 0 }} />
                                ) : (
                                  <HardDrive size={13} style={{ flexShrink: 0 }} />
                                )}
                                <strong className="truncate">
                                  {d.custom_name?.trim() || d.label}
                                </strong>
                              </div>
                              <div style={{ display: "flex", gap: 4, alignItems: "center", flexShrink: 0 }}>
                                {isRemote && <span className="pill-badge">P2P</span>}
                                {(() => {
                                  const dMode =
                                    d.share_policy?.cloud_sync_mode ||
                                    (d.cloud_sync_opt_in ? "structure_only" : "off");
                                  if (dMode === "backup" || dMode === "backup_3x") {
                                    return (
                                      <span className="pill-badge ok" title={tr("Teljes mentés felhőbe", "Full cloud backup")}>
                                        {dMode === "backup_3x" ? tr("Felhő 3×", "Cloud 3×") : tr("Felhő", "Cloud")}
                                      </span>
                                    );
                                  }
                                  if (dMode === "structure_only") {
                                    return (
                                      <span className="pill-badge" title={tr("Csak fájllista szinkronizálva", "File list only synced")}>
                                        {tr("Lista", "List")}
                                      </span>
                                    );
                                  }
                                  return (
                                    <span className="pill-badge muted" title={tr("Csak ezen a gépen tárolva", "Stored only on this machine")}>
                                      {tr("Helyi", "Local")}
                                    </span>
                                  );
                                })()}
                                {d.last_bitrot_count > 0 && (
                                  <span className="pill-badge danger">⚠ {d.last_bitrot_count}</span>
                                )}
                                <span
                                  className={`pill-badge ${
                                    isDriveScanning ? "ok" : d.is_online ? "ok" : "muted"
                                  }`}
                                >
                                  {isDriveScanning
                                    ? liveScan
                                      ? activeStageSummary(liveScan, lang)
                                      : "…"
                                    : d.is_online
                                      ? "Online"
                                      : "Offline"}
                                </span>
                              </div>
                            </div>

                            <div className="dp-drive-meta">
                              <span className="truncate">
                                {d.model || d.manufacturer} · <code>{d.bus_type}</code> ·{" "}
                                <code>{d.last_mount_path}</code>
                              </span>
                              <span className="mono-num" style={{ flexShrink: 0 }}>
                                {d.file_count > 0
                                  ? `${d.file_count.toLocaleString(bcp47)}f`
                                  : "0f"}
                              </span>
                            </div>

                            {d.total_bytes > 0 && (
                              <div className="dp-drive-cap">
                                <div className="transfer-progress-track" style={{ height: 4, flex: 1 }}>
                                  <div
                                    className="transfer-progress-fill"
                                    style={{ width: `${capPct}%` }}
                                  />
                                </div>
                                <span className="mono-num">
                                  {fmtBytes(d.total_bytes - d.available_bytes)} /{" "}
                                  {fmtBytes(d.total_bytes)}
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
          )}
        </div>

        {/* Right Detail Panel */}
        <div className="drive-detail-card">
          {!detail ? (
            <div className="muted" style={{ padding: 24, textAlign: "center" }}>
              {tr("Válassz egy meghajtót a részletes statisztikákhoz és műveletekhez.", "Select a drive to inspect inventory and sharing.")}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {isMobile && mobilePane === "detail" && (
                <div className="dp-mobile-back-bar">
                  <button
                    type="button"
                    className="btn-sm"
                    data-mobile-back
                    onClick={() => setMobilePane("list")}
                  >
                    <ArrowLeft size={14} />
                    <span>{tr("Meghajtók", "Drives")}</span>
                  </button>
                  <strong className="truncate" style={{ flex: 1, fontSize: 13 }}>
                    {detail.summary.custom_name?.trim() || detail.summary.label}
                  </strong>
                  <button
                    type="button"
                    className={`btn-sm ${mobileDetailMoreOpen ? "primary" : ""}`}
                    onClick={() => setMobileDetailMoreOpen((v) => !v)}
                  >
                    <SlidersHorizontal size={13} />
                    <span>{tr("Bővebb", "More")}</span>
                  </button>
                </div>
              )}
              <div className="dp-detail-header">
                <div style={{ minWidth: 0, flex: "1 1 280px" }}>
                  <div className="drive-breadcrumb">
                    <Laptop size={12} />
                    <span>{detail.summary.last_device_name || localMachineName}</span>
                    <span>›</span>
                    <strong>{detail.summary.label}</strong>
                    <span className={`pill-badge ${detail.summary.is_online ? "ok" : ""}`}>
                      {detail.summary.id.startsWith("remote::")
                        ? tr("Távoli gép", "Remote")
                        : detail.summary.is_online
                          ? tr("Elérhető", "Online")
                          : "Offline"}
                    </span>
                    {detail.summary.last_user_label && (
                      <span className="muted-sm">· {detail.summary.last_user_label}</span>
                    )}
                  </div>
                  <h3 style={{ margin: "2px 0 0", display: "flex", alignItems: "center", gap: 8 }}>
                    {detail.summary.color && (
                      <span
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: 4,
                          background: detail.summary.color,
                          display: "inline-block",
                        }}
                      />
                    )}
                    <span>{detail.summary.custom_name?.trim() || detail.summary.label}</span>
                  </h3>
                  <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                    <code>{detail.summary.id}</code> · FP:{" "}
                    <code>{detail.summary.hardware_fingerprint.slice(0, 16)}…</code> ·{" "}
                    <code>{detail.summary.last_mount_path}</code> · SN:{" "}
                    <code>{detail.summary.serial_masked}</code>
                  </div>
                  {(detail.summary.group_name ||
                    detail.summary.physical_location ||
                    detail.summary.owner_name ||
                    detail.summary.description) && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                      {detail.summary.group_name && (
                        <span className="pill-badge">
                          <Tag size={11} /> {detail.summary.group_name}
                        </span>
                      )}
                      {detail.summary.physical_location && (
                        <span className="pill-badge">
                          <MapPin size={11} /> {detail.summary.physical_location}
                        </span>
                      )}
                      {detail.summary.owner_name && (
                        <span className="pill-badge">
                          <User size={11} /> {detail.summary.owner_name}
                        </span>
                      )}
                      {detail.summary.description && (
                        <span className="muted-sm">{detail.summary.description}</span>
                      )}
                    </div>
                  )}
                  {detail.summary.generic_bridge_warning && (
                    isMobile ? (
                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => setMobileUuidHintOpen((v) => !v)}
                        >
                          <ShieldAlert size={12} />{" "}
                          {tr("UUID-alapú azonosítás (részletek)", "Volume UUID identification (details)")}{" "}
                          <ChevronDown size={12} />
                        </button>
                        {mobileUuidHintOpen && (
                          <div
                            className="viewer-warn"
                            style={{ marginTop: 6, padding: "6px 10px", fontSize: 12 }}
                          >
                            {tr("Ez a vezérlő nem ad át egyedi sorozatszámot, kötet-UUID alapú azonosítást használunk. Pontosabb nyomkövetéshez kapcsold be a `.skillpass-drive.json` jelölőt a súgó menüben.", "Adapter uses Volume UUID fallback.")}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        className="viewer-warn"
                        style={{ marginTop: 6, padding: "6px 10px", fontSize: 12 }}
                      >
                        {tr("Ez a vezérlő nem ad át egyedi sorozatszámot, kötet-UUID alapú azonosítást használunk. Pontosabb nyomkövetéshez kapcsold be a `.skillpass-drive.json` jelölőt a súgó menüben.", "Adapter uses Volume UUID fallback.")}
                      </div>
                    )
                  )}
                </div>

                <div className="dp-detail-actions">
                  <button
                    className="btn-sm primary"
                    disabled={
                      activeScanDriveIds.has(detail.summary.id) ||
                      !detail.summary.is_online ||
                      detail.summary.id.startsWith("remote::")
                    }
                    onClick={() => void handleScanDrive(detail.summary.id, false)}
                  >
                    <RefreshCw
                      size={13}
                      className={activeScanDriveIds.has(detail.summary.id) ? "spin" : ""}
                    />{" "}
                    {tr("Gyors index", "Quick Scan")}
                  </button>
                  {onOpenMonitorPass && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() =>
                        onOpenMonitorPass(detail.summary.last_device_name || detail.summary.id)
                      }
                      title={tr("Gép állapotának megnyitása MonitorPass-ban", "View host in MonitorPass")}
                    >
                      <Activity size={13} /> {"MonitorPass"}
                    </button>
                  )}
                  {onOpenLocalPath &&
                    detail.summary.is_online &&
                    !detail.summary.id.startsWith("remote::") && (
                      <button
                        className="btn-sm"
                        onClick={() => onOpenLocalPath(detail.summary.last_mount_path)}
                      >
                        <FolderOpen size={13} /> FilePass
                      </button>
                    )}
                  {(!isMobile || mobileDetailMoreOpen) && (
                    <>
                      {!detail.summary.id.startsWith("remote::") && (
                        <button
                          className="btn-sm"
                          onClick={() =>
                            setEditingDriveMeta({
                              id: detail.summary.id,
                              rawLabel: detail.summary.label,
                              custom_name: detail.summary.custom_name || "",
                              color: detail.summary.color || "#2563EB",
                              group_name: detail.summary.group_name || "",
                              physical_location: detail.summary.physical_location || "",
                              owner_contact_id: detail.summary.owner_contact_id || "",
                              owner_name: detail.summary.owner_name || "",
                              description: detail.summary.description || "",
                            })
                          }
                        >
                          <Edit3 size={13} /> {tr("Tulajdonságok", "Customize")}
                        </button>
                      )}
                      {onOpenCopyPassWithPath &&
                        detail.summary.is_online &&
                        !detail.summary.id.startsWith("remote::") && (
                          <button
                            className="btn-sm"
                            onClick={() => onOpenCopyPassWithPath(detail.summary.last_mount_path)}
                          >
                            <Copy size={13} /> CopyPass
                          </button>
                        )}
                      <button
                        className="btn-sm"
                        disabled={
                          activeScanDriveIds.has(detail.summary.id) ||
                          !detail.summary.is_online ||
                          detail.summary.id.startsWith("remote::")
                        }
                        onClick={() => void handleScanDrive(detail.summary.id, true)}
                      >
                        <ShieldCheck size={13} /> {tr("Bit-rot ellenőrzés", "Verify Bit-Rot")}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {shareDraft && !detail.summary.id.startsWith("remote::") && (
                <div className="dp-mode-banner">
                  <div className="dp-mode-banner-head">
                    <strong>{tr("Hol legyen tárolva ez a meghajtó?", "Where should this drive be stored?")}</strong>
                    <div className="dp-mode-head-actions">
                      {(shareDraft.cloud_sync_mode === "backup" || shareDraft.cloud_sync_mode === "backup_3x") && (
                        <button
                          type="button"
                          className="btn-xs primary"
                          disabled={busy || !detail.summary.is_online}
                          onClick={async () => {
                            setBusy(true);
                            setErr(null);
                            setMsg(null);
                            try {
                              const res = await api.driveCloudSync(detail.summary.id);
                              setMsg(
                                trf(
                                  "Teljes mentés kész: {0} fájl ({1}) titkosítva feltöltve.",
                                  "Full backup complete: {0} files ({1}) encrypted and uploaded.",
                                  [res.uploaded_files, fmtBytes(res.uploaded_bytes)]
                                )
                              );
                              await loadCloudFiles(detail.summary.id);
                            } catch (e) {
                              setErr(e instanceof Error ? e.message : String(e));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Cloud size={12} /> {tr("Teljes mentés indítása most", "Run Full Backup Now")}
                        </button>
                      )}
                      {shareDraft.cloud_sync_mode === "structure_only" && (
                        <button
                          type="button"
                          className="btn-xs primary"
                          disabled={busy || !detail.summary.is_online}
                          onClick={() => void handleScanDrive(detail.summary.id, false)}
                        >
                          <RefreshCw size={12} /> {tr("Fájllista frissítése most", "Refresh File List Now")}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="dp-mode-cards" role="radiogroup" aria-label={tr("Meghajtó tárolási módja", "Drive storage mode")}>
                    {(
                      [
                        {
                          mode: "off",
                          active: !shareDraft.cloud_sync_opt_in || (shareDraft.cloud_sync_mode || "off") === "off",
                          icon: <HardDrive size={15} />,
                          title: tr("Csak ezen a gépen", "This Machine Only"),
                          desc: tr(
                            "Semmilyen fájladat vagy fájlnév nem hagyja el a gépedet.",
                            "No files or file names leave this computer."
                          ),
                        },
                        {
                          mode: "structure_only",
                          active: shareDraft.cloud_sync_mode === "structure_only" || (shareDraft.cloud_sync_opt_in && !shareDraft.cloud_sync_mode),
                          icon: <ClipboardList size={15} />,
                          title: tr("Csak fájllista (struktúra)", "File List Only (Structure)"),
                          desc: tr(
                            "A mappák és fájlnevek láthatók más gépekről és mobilról, a fájlok maradnak itt.",
                            "Folders & names are searchable across machines & mobile; file contents stay here."
                          ),
                        },
                        {
                          mode: "backup",
                          active: shareDraft.cloud_sync_mode === "backup" || shareDraft.cloud_sync_mode === "backup_3x",
                          icon: <Cloud size={15} />,
                          title: tr("Teljes mentés felhőbe", "Full Cloud Backup"),
                          desc: tr(
                            "Titkosított (E2E) biztonsági másolat a SkillPass.space felhőbe.",
                            "End-to-end encrypted full backup to SkillPass.space cloud."
                          ),
                        },
                        {
                          mode: "p2p_sync",
                          active: Boolean(shareDraft.own_devices),
                          icon: <Share2 size={15} />,
                          title: tr("Gép ↔ Gép (P2P Sync)", "Device ↔ Device (P2P)"),
                          desc: tr(
                            "Közvetlen szinkronizálás a saját gépeid között felhő közvetítő nélkül.",
                            "Direct encrypted sync between your own devices without cloud relay."
                          ),
                        },
                      ] as const
                    ).map((card) => (
                      <button
                        key={card.mode}
                        type="button"
                        role="radio"
                        aria-checked={card.active}
                        disabled={busy}
                        className={`dp-mode-card ${card.active ? "active" : ""}`}
                        onClick={async () => {
                          setBusy(true);
                          setErr(null);
                          setMsg(null);
                          try {
                            const nextPol: DriveSharePolicy =
                              card.mode === "p2p_sync"
                                ? {
                                    ...shareDraft,
                                    own_devices: !shareDraft.own_devices,
                                  }
                                : {
                                    ...shareDraft,
                                    cloud_sync_mode: card.mode,
                                    cloud_sync_opt_in: card.mode !== "off",
                                  };
                            setShareDraft(nextPol);
                            const saved = await api.driveUpdateSharing(detail.summary.id, nextPol);
                            setShareDraft(saved);
                            await loadDrives();
                            setMsg(
                              card.mode === "p2p_sync"
                                ? nextPol.own_devices
                                  ? tr("Gép ↔ Gép (P2P) szinkron engedélyezve.", "Device-to-device P2P sync enabled.")
                                  : tr("Gép ↔ Gép (P2P) szinkron kikapcsolva.", "Device-to-device P2P sync disabled.")
                                : card.mode === "off"
                                  ? tr("Mód mentve: Csak ezen a gépen tárolva.", "Saved: Stored on this machine only.")
                                  : card.mode === "structure_only"
                                    ? tr("Mód mentve: Csak a fájllista szinkronizálva.", "Saved: File list & structure synced.")
                                    : tr("Mód mentve: Teljes E2E felhő mentés engedélyezve.", "Saved: Full E2E cloud backup enabled.")
                            );
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : String(e));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <div className="dp-mode-card-head">
                          {card.icon}
                          <span>{card.title}</span>
                          {card.active && <Check size={13} style={{ marginLeft: "auto" }} />}
                        </div>
                        <span className="muted-sm">{card.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="settings-tabs">
                <button
                  className={`btn-sm ${tab === "stats" ? "primary" : ""}`}
                  onClick={() => setTab("stats")}
                >
                  {tr("Statisztika & Top fájlok", "Stats & Largest")}
                </button>
                <button
                  className={`btn-sm ${tab === "files" ? "primary" : ""}`}
                  onClick={() => setTab("files")}
                >
                  <Cloud size={13} /> {tr("Fájlok & Felhő szabályok", "Files & Cloud Rules")}
                </button>
                <button
                  className={`btn-sm ${tab === "treemap" ? "primary" : ""}`}
                  onClick={() => setTab("treemap")}
                >
                  <HardDrive size={13} /> {tr("Tárhelytérkép & Duplikátumok", "Treemap & Duplicates")}
                </button>
                <button
                  className={`btn-sm ${tab === "changes" ? "primary" : ""}`}
                  onClick={() => setTab("changes")}
                >
                  <History size={13} />{" "}
                  {trf("Változások ({0})", "Changes ({0})", [detail.change_events.length])}
                </button>
                <button
                  className={`btn-sm ${tab === "sightings" ? "primary" : ""}`}
                  onClick={() => setTab("sightings")}
                >
                  <Laptop size={13} />{" "}
                  {trf("Gépek & Fiókok ({0})", "Sightings ({0})", [detail.sightings.length])}
                </button>
                <button
                  className={`btn-sm ${tab === "sharing" ? "primary" : ""}`}
                  onClick={() => setTab("sharing")}
                >
                  <Share2 size={13} /> {tr("Megosztás & 100 MB Felhő", "Sharing & Cloud")}
                </button>
                <button
                  className={`btn-sm ${tab === "audit" ? "primary" : ""}`}
                  onClick={() => setTab("audit")}
                >
                  <ClipboardList size={13} /> {tr("Átviteli Audit", "Transfer Audit")}
                </button>
              </div>

              {tab === "stats" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div>
                    <strong style={{ fontSize: 12.5 }}>
                      {tr("Fájltípus megoszlás", "File Types Breakdown")}
                    </strong>
                    {detail.type_breakdown.length > 0 && detail.summary.used_bytes > 0 && (
                      <div className="dp-cat-bar" title={tr("Meghajtó kategória arányok", "Storage category proportions")}>
                        {detail.type_breakdown.map((tb) => {
                          const pct = Math.max(
                            2,
                            Math.round((tb.total_bytes / Math.max(1, detail.summary.used_bytes)) * 100)
                          );
                          const col = CATEGORY_COLORS[tb.category.toLowerCase()] || "#64748B";
                          return (
                            <div
                              key={`seg-${tb.category}`}
                              className="dp-cat-seg"
                              style={{ width: `${pct}%`, background: col }}
                              title={`${tb.category}: ${fmtBytes(tb.total_bytes)} (${pct}%)`}
                            />
                          );
                        })}
                      </div>
                    )}
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                      {detail.type_breakdown.length === 0 ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {tr("Még nincs indexelt adat — kattints a Gyors index gombra!", "No indexed scan yet.")}
                        </span>
                      ) : (
                        detail.type_breakdown.map((tb) => {
                          const p =
                            detail.summary.used_bytes > 0
                              ? Math.round((tb.total_bytes / detail.summary.used_bytes) * 100)
                              : 0;
                          return (
                            <div key={tb.category} style={{ fontSize: 12 }}>
                              <div style={{ display: "flex", justifyContent: "space-between" }}>
                                <span>
                                  {tb.category} ({tb.file_count.toLocaleString(bcp47)} {tr("db", "files")})
                                </span>
                                <span className="mono-num">
                                  {fmtBytes(tb.total_bytes)} ({p}%)
                                </span>
                              </div>
                              <div className="transfer-progress-track" style={{ height: 5 }}>
                                <div
                                  className="transfer-progress-fill"
                                  style={{ width: `${Math.max(2, p)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  <div className="drive-top-tables">
                    <div>
                      <strong style={{ fontSize: 12.5 }}>
                        {tr("Legnagyobb fájlok (Top 50)", "Largest Files")}
                      </strong>
                      <div
                        className="sync-table-wrap"
                        style={{ maxHeight: 240, overflowY: "auto", marginTop: 6 }}
                      >
                        <table className="sync-table">
                          <tbody>
                            {detail.largest_files.map((f) => (
                              <tr key={f.rel_path}>
                                <td title={f.rel_path}>
                                  <code>{f.rel_path}</code>
                                </td>
                                <td className="mono-num" style={{ textAlign: "right" }}>
                                  {fmtBytes(f.size)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div>
                      <strong style={{ fontSize: 12.5 }}>
                        {tr("Legnagyobb mappák (Top 25)", "Largest Folders")}
                      </strong>
                      <div
                        className="sync-table-wrap"
                        style={{ maxHeight: 240, overflowY: "auto", marginTop: 6 }}
                      >
                        <table className="sync-table">
                          <tbody>
                            {detail.largest_folders.map((fo) => (
                              <tr key={fo.folder_path}>
                                <td>
                                  <code>{fo.folder_path}</code> ({fo.file_count} {tr("db", "files")})
                                </td>
                                <td className="mono-num" style={{ textAlign: "right" }}>
                                  {fmtBytes(fo.total_bytes)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {tab === "files" && detail && shareDraft && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {/* 1. CLEARLY SEPARATED: FULL DRIVE BACKUP (S3 Cloud / Network Machine P2P / Local Drive) */}
                  <div className="sp-auth-session-card" style={{ marginTop: 0, display: "grid", gap: 10 }}>
                    <div>
                      <strong>
                        <ShieldCheck size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                        {tr("Teljes meghajtó mentése", "Full Drive Backup")}
                      </strong>
                      <div className="muted-sm">
                        {tr(
                          "Válaszd ki, hogy az egész meghajtó tartalma S3 / SkillPass felhőbe, egy másik hálózati gépre (P2P) vagy egy másik meghajtóra kerüljön mentésre.",
                          "Back up this entire drive to S3 / SkillPass cloud, another machine on your network (P2P), or another attached drive."
                        )}
                      </div>
                    </div>

                    <div className="dp-backup-grid">
                      {/* Destination 1: S3 / SkillPass Cloud */}
                      <div className="dp-backup-card">
                        <strong>
                          <Cloud size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />
                          {tr("1. S3 / Szuverén Felhő mentés", "1. S3 / Sovereign Cloud")}
                        </strong>
                        <select
                          value={
                            shareDraft.cloud_sync_mode ||
                            (shareDraft.cloud_sync_opt_in ? "structure_only" : "off")
                          }
                          onChange={async (e) => {
                            const mode = e.target.value;
                            const nextPol: DriveSharePolicy = {
                              ...shareDraft,
                              cloud_sync_mode: mode,
                              cloud_sync_opt_in: mode !== "off",
                            };
                            setShareDraft(nextPol);
                            const saved = await api.driveUpdateSharing(detail.summary.id, nextPol);
                            setShareDraft(saved);
                            await loadDrives();
                            const refreshed = await api.driveFiles(
                              detail.summary.id,
                              fileQuery.trim() || undefined,
                              400
                            );
                            setDriveFiles(refreshed);
                            const modeLabel =
                              mode === "backup_3x"
                                ? tr("Hetzner 3× biztonság (dupla Space Kredit)", "Hetzner 3× redundancy (2× Space Credits)")
                                : mode === "backup"
                                  ? tr("Felhő 2× biztonság (1× Space Kredit)", "Cloud 2× redundancy (1× Space Credits)")
                                  : mode === "structure_only"
                                    ? tr("Csak struktúra (0× kredit)", "Structure only (0× credits)")
                                    : tr("Local / Kikapcsolva (0× kredit)", "Local / Off (0× credits)");
                            setMsg(trf("Meghajtó mód frissítve: {0}", "Drive mode updated: {0}", [modeLabel]));
                          }}
                        >
                          <option value="off">{tr("Local · Kikapcsolva (0× kredit)", "Local · Off (0× credits)")}</option>
                          <option value="structure_only">{tr("Csak a fájl struktúra (0× kredit)", "Structure only (0× credits)")}</option>
                          <option value="backup">{tr("Felhő 2× biztonság (1× Space Kredit)", "Cloud 2× redundancy (1× Space Credits)")}</option>
                          <option value="backup_3x">{tr("Hetzner 3× biztonság (dupla Space Kredit)", "Hetzner 3× redundancy (2× Space Credits)")}</option>
                        </select>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn-sm primary"
                            disabled={
                              busy ||
                              !detail.summary.is_online ||
                              detail.summary.id.startsWith("remote::")
                            }
                            onClick={async () => {
                              setBusy(true);
                              setErr(null);
                              setMsg(null);
                              try {
                                const res = await api.driveCloudSync(detail.summary.id);
                                setMsg(
                                  trf(
                                    "Feltöltés kész: {0} struktúra elem, {1} fájl ({2}) feltöltve SkillPass.space-re.{3}",
                                    "Upload complete: {0} structure entries, {1} files ({2}) uploaded to SkillPass.space.{3}",
                                    [
                                      res.structure_entries,
                                      res.uploaded_files,
                                      fmtBytes(res.uploaded_bytes),
                                      res.skipped_files > 0
                                        ? trf(" ({0} kihagyva)", " ({0} skipped)", [res.skipped_files])
                                        : "",
                                    ]
                                  )
                                );
                                await loadCloudFiles(detail.summary.id);
                              } catch (e) {
                                setErr(e instanceof Error ? e.message : String(e));
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            <Cloud size={13} /> {tr("Feltöltés S3 / Felhőbe", "Upload to S3 / Cloud")}
                          </button>
                          <button
                            type="button"
                            className="btn-sm"
                            disabled={busy || detail.summary.id.startsWith("remote::")}
                            onClick={() =>
                              setRestorePicker({
                                title: trf("{0} · Összes felhő mentés visszaállítása mappába", "{0} · Restore all cloud backups to folder", [detail.summary.label]),
                                initialPath: detail.summary.is_online
                                  ? detail.summary.last_mount_path
                                  : "/",
                              })
                            }
                          >
                            <Download size={13} /> {tr("Visszaállítás…", "Restore…")}
                          </button>
                        </div>
                      </div>

                      {/* Destination 2: Other P2P Network Machine */}
                      <div className="dp-backup-card">
                        <strong>
                          <Server size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />
                          {tr("2. Másik gép a hálózaton (P2P)", "2. Another Network Machine (P2P)")}
                        </strong>
                        <select
                          value={backupTargetMachineKey}
                          onChange={(e) => setBackupTargetMachineKey(e.target.value)}
                        >
                          <option value="">
                            {tr("— Válassz hálózati gépet —", "— Select target machine —")}
                          </option>
                          {allMachineGroups
                            .filter((g) => !g.isLocal)
                            .map((g) => (
                              <option key={g.key} value={g.key}>
                                {(g.device?.custom_name || g.name) +
                                  (g.isOnline ? " (Online)" : " (Offline)")}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={
                            !onOpenCopyPassWithPath ||
                            !detail.summary.is_online ||
                            detail.summary.id.startsWith("remote::")
                          }
                          onClick={() => {
                            if (!onOpenCopyPassWithPath) return;
                            const chosen = allMachineGroups.find(
                              (g) => g.key === backupTargetMachineKey
                            );
                            const destPath =
                              chosen?.drives.find((d) => d.is_online)?.last_mount_path ||
                              undefined;
                            onOpenCopyPassWithPath(detail.summary.last_mount_path, destPath);
                          }}
                        >
                          <Copy size={13} />{" "}
                          {tr("Teljes mentés indítása CopyPass-szal", "Start P2P Copy via CopyPass")}
                        </button>
                      </div>

                      {/* Destination 3: Another Attached Drive */}
                      <div className="dp-backup-card">
                        <strong>
                          <HardDrive size={13} style={{ verticalAlign: "middle", marginRight: 5 }} />
                          {tr("3. Másik helyi / külső meghajtó", "3. Another Local / USB Drive")}
                        </strong>
                        <select
                          value={backupTargetDriveId}
                          onChange={(e) => setBackupTargetDriveId(e.target.value)}
                        >
                          <option value="">
                            {tr("— Válassz célmeghajtót —", "— Select destination drive —")}
                          </option>
                          {drives
                            .filter(
                              (d) =>
                                d.id !== detail.summary.id &&
                                d.is_online &&
                                !d.id.startsWith("remote::") &&
                                d.last_mount_path
                            )
                            .map((d) => (
                              <option key={d.id} value={d.id}>
                                {(d.custom_name || d.label) + ` (${d.last_mount_path})`}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={
                            !onOpenCopyPassWithPath ||
                            !detail.summary.is_online ||
                            detail.summary.id.startsWith("remote::")
                          }
                          onClick={() => {
                            if (!onOpenCopyPassWithPath) return;
                            const dst = drives.find((d) => d.id === backupTargetDriveId);
                            onOpenCopyPassWithPath(
                              detail.summary.last_mount_path,
                              dst?.last_mount_path || undefined
                            );
                          }}
                        >
                          <Copy size={13} />{" "}
                          {tr("Meghajtó tükrözése CopyPass-szal", "Mirror Drive with CopyPass")}
                        </button>
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={busy || detail.summary.id.startsWith("remote::")}
                        onClick={async () => {
                          setBusy(true);
                          setErr(null);
                          setMsg(null);
                          try {
                            const pollRes = await api.pollSpaceRemoteCommands();
                            await loadDrives();
                            const refreshed = await api.driveFiles(
                              detail.summary.id,
                              fileQuery.trim() || undefined,
                              400
                            );
                            setDriveFiles(refreshed);
                            setMsg(
                              pollRes.processed > 0
                                ? trf(
                                    "Webes parancsok végrehajtva: {0}/{1} kész{2}.",
                                    "Web commands executed: {0}/{1} done{2}.",
                                    [
                                      pollRes.completed,
                                      pollRes.processed,
                                      pollRes.failed > 0
                                        ? trf(", {0} hibás", ", {0} failed", [pollRes.failed])
                                        : "",
                                    ]
                                  )
                                : tr(
                                    "Nincs függő webes parancs a SkillPass.space várólistán.",
                                    "No pending web commands in SkillPass.space queue."
                                  )
                            );
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : String(e));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <RefreshCw size={13} /> {tr("Webes parancsok lekérése", "Fetch Web Commands")}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={cloudLoading || detail.summary.id.startsWith("remote::")}
                        onClick={() => loadCloudFiles(detail.summary.id)}
                      >
                        <RefreshCw size={13} />{" "}
                        {cloudLoading
                          ? tr("Felhő ellenőrzés…", "Checking cloud…")
                          : cloudLoaded
                            ? trf("Felhő mentések ({0})", "Cloud Backups ({0})", [cloudFiles.length])
                            : tr("Felhő mentések betöltése", "Load Cloud Backups")}
                      </button>
                    </div>
                  </div>

                  {/* 2. VISUAL FILE-SYSTEM EXPLORER + PER-ITEM BACKUP RULES */}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <strong>
                      <FolderOpen size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                      {tr("Egyedi fájlok & mappák böngészője", "Visual File-System Explorer & Per-Item Backup")}
                    </strong>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flex: "1 1 220px", maxWidth: 380 }}>
                      <Search size={14} />
                      <input
                        className="filter-input"
                        style={{ flex: 1 }}
                        value={fileQuery}
                        onChange={(e) => setFileQuery(e.target.value)}
                        placeholder={tr(
                          "Keresés fájl vagy mappa nevére…",
                          "Filter by file or folder name…"
                        )}
                      />
                    </div>
                  </div>

                  {!fileQuery.trim() && driveFiles.length > 0 && (
                    <div style={{ display: "grid", gap: 8 }}>
                      <div className="dp-explorer-breadcrumbs">
                        <button
                          type="button"
                          className={`btn-xs ${!browseFolder ? "primary" : ""}`}
                          onClick={() => setBrowseFolder("")}
                        >
                          {detail.summary.label || "/"}
                        </button>
                        {browseFolder
                          .split("/")
                          .filter(Boolean)
                          .map((seg, idx, arr) => {
                            const target = arr.slice(0, idx + 1).join("/");
                            return (
                              <React.Fragment key={target}>
                                <ChevronRight size={12} />
                                <button
                                  type="button"
                                  className={`btn-xs ${idx === arr.length - 1 ? "primary" : ""}`}
                                  onClick={() => setBrowseFolder(target)}
                                >
                                  {seg}
                                </button>
                              </React.Fragment>
                            );
                          })}
                      </div>

                      <div className="dp-explorer-list">
                        {virtualExplorer.folders.map((fo) => {
                          const barPct = Math.max(
                            3,
                            Math.round((fo.totalBytes / virtualExplorer.maxBytes) * 100)
                          );
                          const sep = detail.summary.last_mount_path.includes("\\") ? "\\" : "/";
                          const folderFull = `${detail.summary.last_mount_path.replace(/[\\/]+$/, "")}${sep}${fo.fullPath.replace(/\//g, sep)}`;
                          return (
                            <div key={`exp-dir-${fo.fullPath}`} className="dp-explorer-row">
                              <button
                                type="button"
                                className="btn-xs"
                                style={{ textAlign: "left", flex: "1 1 200px", justifyContent: "flex-start" }}
                                onClick={() => setBrowseFolder(fo.fullPath)}
                              >
                                <FolderOpen size={13} color="#2563EB" />{" "}
                                <strong>{fo.name}</strong>{" "}
                                <span className="muted-sm">({fo.fileCount})</span>
                              </button>
                              <div style={{ flex: "1 1 120px", maxWidth: 180 }}>
                                <div className="mp-bar-track" style={{ height: 6 }}>
                                  <div
                                    className="mp-bar-fill"
                                    style={{ width: `${barPct}%`, background: "#2563EB" }}
                                  />
                                </div>
                              </div>
                              <span className="mono-num muted-sm">{fmtBytes(fo.totalBytes)}</span>
                              {onOpenCopyPassWithPath &&
                                detail.summary.is_online &&
                                !detail.summary.id.startsWith("remote::") && (
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    onClick={() => onOpenCopyPassWithPath(folderFull)}
                                  >
                                    <Copy size={11} /> CopyPass
                                  </button>
                                )}
                            </div>
                          );
                        })}
                        {virtualExplorer.folders.length === 0 &&
                          virtualExplorer.directFiles.length === 0 && (
                            <div className="muted-sm" style={{ padding: 6 }}>
                              {tr("Üres mappa.", "Empty folder.")}
                            </div>
                          )}
                      </div>
                    </div>
                  )}

                  <div className="sync-table-wrap" style={{ maxHeight: 330, overflowY: "auto" }}>
                    <table className="sync-table">
                      <thead>
                        <tr>
                          <th>{tr("Útvonal (Mappa / Fájl)", "Path (Folder / File)")}</th>
                          <th>{tr("Méret", "Size")}</th>
                          <th>{tr("Aktív mód", "Active Mode")}</th>
                          <th>{tr("Egyedi szabály", "Custom Rule")}</th>
                          <th>{tr("Visszaállítás", "Restore")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {driveFiles.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="muted-sm">
                              {tr(
                                "Nincs indexelt bejegyzés (kattints a Gyors index gombra).",
                                "No indexed entries (click Quick Scan)."
                              )}
                            </td>
                          </tr>
                        ) : (
                          driveFiles.map((f) => {
                            const cloudBackup = !f.is_dir
                              ? cloudFileByRelPath.get(f.rel_path)
                              : undefined;
                            return (
                              <tr key={f.rel_path}>
                                <td>
                                  {f.is_dir ? "📁" : "📄"} <code>{f.rel_path}</code>
                                  {cloudBackup && (
                                    <span
                                      className="pill-badge ok"
                                      style={{ marginLeft: 6, fontSize: 10 }}
                                    >
                                      ☁️ {tr("Felhőben", "In Cloud")}
                                    </span>
                                  )}
                                </td>
                                <td className="mono-num">
                                  {f.is_dir ? "—" : fmtBytes(f.size)}
                                </td>
                                <td>
                                  <span
                                    className={`pill-badge ${
                                      f.effective_mode === "backup_3x" ||
                                      f.effective_mode === "backup"
                                        ? "ok"
                                        : ""
                                    }`}
                                  >
                                    {f.effective_mode === "backup_3x"
                                      ? tr("Hetzner 3× (2× token)", "Hetzner 3× (2× token)")
                                      : f.effective_mode === "backup"
                                        ? tr("Felhő 2× (1× token)", "Cloud 2× (1× token)")
                                        : f.effective_mode === "structure_only"
                                          ? tr("Struktúra (0×)", "Structure (0×)")
                                          : "Local (0×)"}
                                  </span>
                                </td>
                                <td>
                                  <select
                                    value={f.explicit_rule || "inherit"}
                                    disabled={detail.summary.id.startsWith("remote::")}
                                    onChange={async (e) => {
                                      const pol = await api.driveSetFileRule(
                                        detail.summary.id,
                                        f.rel_path,
                                        e.target.value
                                      );
                                      setShareDraft(pol);
                                      const refreshed = await api.driveFiles(
                                        detail.summary.id,
                                        fileQuery.trim() || undefined,
                                        400
                                      );
                                      setDriveFiles(refreshed);
                                      await loadDrives();
                                    }}
                                  >
                                    <option value="inherit">{tr("Örökölt", "Inherited")}</option>
                                    <option value="off">{tr("Helyi (0× token)", "Local (0× token)")}</option>
                                    <option value="structure_only">{tr("Csak struktúra (0×)", "Structure only (0×)")}</option>
                                    <option value="backup">{tr("Felhő 2× (1× token)", "Cloud 2× (1× token)")}</option>
                                    <option value="backup_3x">{tr("Hetzner 3× (2× token)", "Hetzner 3× (2× token)")}</option>
                                  </select>
                                </td>
                                <td>
                                  {!f.is_dir &&
                                  (cloudBackup ||
                                    f.effective_mode === "backup" ||
                                    f.effective_mode === "backup_3x") ? (
                                    <button
                                      type="button"
                                      className="btn-sm"
                                      disabled={busy}
                                      onClick={() => {
                                        if (detail.summary.is_online && detail.summary.last_mount_path) {
                                          void runCloudRestore(f.rel_path);
                                        } else {
                                          setRestorePicker({
                                            relPath: f.rel_path,
                                            title: trf("{0} visszaállítása mappába", "Restore {0} to folder", [f.rel_path]),
                                            initialPath: "/",
                                          });
                                        }
                                      }}
                                    >
                                      <Download size={12} /> {tr("Visszaállítás", "Restore")}
                                    </button>
                                  ) : (
                                    <span className="muted-sm">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {cloudFiles.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        ☁️{" "}
                        {trf("Felhőben tárolt mentések (SkillPass.space · {0} fájl)", "Cloud Backups (SkillPass.space · {0} files)", [cloudFiles.length])}
                      </strong>
                      <div className="sync-table-wrap" style={{ maxHeight: 220, overflowY: "auto" }}>
                        <table className="sync-table">
                          <thead>
                            <tr>
                              <th>{tr("Relatív útvonal", "Relative Path")}</th>
                              <th>{tr("Méret", "Size")}</th>
                              <th>{tr("Feltöltve", "Uploaded")}</th>
                              <th>{tr("Művelet", "Action")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {cloudFiles.map((cf) => (
                              <tr key={cf.key}>
                                <td>
                                  <code>{cf.rel_path}</code>
                                </td>
                                <td className="mono-num">{fmtBytes(cf.size)}</td>
                                <td className="mono-num">
                                  {cf.last_modified
                                    ? new Date(cf.last_modified).toLocaleString(bcp47)
                                    : "—"}
                                </td>
                                <td style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                  {detail.summary.is_online && (
                                    <button
                                      type="button"
                                      className="btn-sm primary"
                                      disabled={busy}
                                      onClick={() => void runCloudRestore(cf.rel_path)}
                                    >
                                      <Download size={12} /> {tr("Meghajtóra", "To Drive")}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn-sm"
                                    disabled={busy}
                                    onClick={() =>
                                      setRestorePicker({
                                        relPath: cf.rel_path,
                                        title: trf("{0} visszaállítása célmappába", "Restore {0} to target folder", [cf.name]),
                                        initialPath: detail.summary.is_online
                                          ? detail.summary.last_mount_path
                                          : "/",
                                      })
                                    }
                                  >
                                    {tr("Mentés mappába…", "Save to Folder…")}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === "changes" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {detail.snapshots.length > 0 && (
                    <div className="dict-ref">
                      {tr("Utolsó pillanatkép", "Latest snapshot")} (
                      {new Date(detail.snapshots[0].scanned_at_ms).toLocaleString(bcp47)}): +
                      {detail.snapshots[0].added_count} {tr("új", "added")} · ~
                      {detail.snapshots[0].modified_count} {tr("módosított", "modified")} · -
                      {detail.snapshots[0].deleted_count} {tr("törölt", "deleted")} · ↪
                      {detail.snapshots[0].renamed_count} {tr("átnevezett", "renamed")} · ⚠
                      {detail.snapshots[0].bitrot_count} bit-rot
                    </div>
                  )}
                  <div className="sync-table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
                    <table className="sync-table">
                      <thead>
                        <tr>
                          <th>{tr("Típus", "Event")}</th>
                          <th>{tr("Fájl útvonal", "Path")}</th>
                          <th>{tr("Méret", "Size")}</th>
                          <th>{tr("Időpont", "Time")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.change_events.map((ev) => (
                          <tr key={ev.id}>
                            <td>
                              <span
                                className={`pill-badge ${
                                  ev.event_type === "bitrot"
                                    ? "danger"
                                    : ev.event_type === "added"
                                      ? "ok"
                                      : ev.event_type === "deleted"
                                        ? "warn"
                                        : ""
                                }`}
                              >
                                {ev.event_type}
                              </span>
                            </td>
                            <td>
                              <code>{ev.rel_path}</code>
                              {ev.old_rel_path && (
                                <span className="muted"> ← {ev.old_rel_path}</span>
                              )}
                            </td>
                            <td className="mono-num">{fmtBytes(ev.size)}</td>
                            <td className="mono-num">
                              {new Date(ev.detected_at_ms).toLocaleString(bcp47)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {tab === "sightings" && (
                <div className="sync-table-wrap" style={{ maxHeight: 320, overflowY: "auto" }}>
                  <table className="sync-table">
                    <thead>
                      <tr>
                        <th>{tr("Időpont", "Seen")}</th>
                        <th>{tr("Gép / OS", "Machine / OS")}</th>
                        <th>{tr("SkillPass.ID Felhasználó", "User")}</th>
                        <th>{tr("Csatolási út", "Mount")}</th>
                        <th>{tr("Állapot", "State")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.sightings.map((sg) => (
                        <tr key={sg.id}>
                          <td className="mono-num">
                            {new Date(sg.seen_at_ms).toLocaleString(bcp47)}
                          </td>
                          <td>
                            <strong>{sg.device_name}</strong> ({sg.os})
                          </td>
                          <td>
                            {sg.user_label} (<code>{sg.user_sub}</code>)
                          </td>
                          <td>
                            <code>{sg.mount_path}</code>
                          </td>
                          <td>
                            {sg.was_wiped_or_reformatted ? (
                              <span className="pill-badge danger">
                                🧹 {tr("Formázva / Letörölve!", "Formatted / Wiped!")}
                              </span>
                            ) : (
                              <span className="pill-badge ok">
                                <CheckCircle2 size={11} /> OK
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === "sharing" && shareDraft && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="sp-auth-session-card" style={{ marginTop: 0 }}>
                    <label className="modal-check" style={{ margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={shareDraft.cloud_sync_opt_in}
                        onChange={(e) =>
                          setShareDraft({
                            ...shareDraft,
                            cloud_sync_opt_in: e.target.checked,
                            cloud_sync_mode: e.target.checked
                              ? shareDraft.cloud_sync_mode &&
                                shareDraft.cloud_sync_mode !== "off"
                                ? shareDraft.cloud_sync_mode
                                : "structure_only"
                              : "off",
                          })
                        }
                      />
                      <Cloud size={15} />
                      <span>
                        <strong>
                          {tr("Opt-In S3 felhős szinkron engedélyezése (app.skillpass.space · 100 MB ingyenes)", "Enable Opt-In S3 Cloud Sync (app.skillpass.space · 100 MB Free)")}
                        </strong>
                      </span>
                    </label>
                    <label className="modal-field" style={{ marginTop: 8, marginBottom: 4 }}>
                      <span>{tr("Szinkronizálás módja ezen a meghajtón", "Sync mode for this drive")}</span>
                      <select
                        value={
                          shareDraft.cloud_sync_mode ||
                          (shareDraft.cloud_sync_opt_in ? "structure_only" : "off")
                        }
                        onChange={(e) => {
                          const mode = e.target.value;
                          setShareDraft({
                            ...shareDraft,
                            cloud_sync_mode: mode,
                            cloud_sync_opt_in: mode !== "off",
                          });
                        }}
                      >
                        <option value="off">{tr("Kikapcsolva (nem kerül fel)", "Off (not synced)")}</option>
                        <option value="structure_only">{tr("Csak a fájl struktúra", "File structure only")}</option>
                        <option value="backup">{tr("Biztonsági mentés (fájlokkal együtt)", "Backup (including files)")}</option>
                      </select>
                    </label>
                    <p className="muted" style={{ fontSize: 12, margin: "6px 0 6px" }}>
                      {tr("Csak akkor kerül fel az adatleltár az S3 bucketbe a SkillPass.ID fiókodhoz, ha itt kifejezetten engedélyezed.", "Inventory stays local unless explicitly opted in.")}
                    </p>
                    <div className="transfer-progress-track" style={{ height: 6 }}>
                      <div className="transfer-progress-fill" style={{ width: `${cloudPct}%` }} />
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: 11.5,
                        marginTop: 4,
                      }}
                    >
                      <span>
                        {fmtBytes(cloudStatus?.estimated_bundle_bytes ?? 0)} / 100 MB ({cloudPct}
                        %)
                      </span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => openExternalBrowserUrl("https://app.skillpass.space")}
                        >
                          <ExternalLink size={11} /> app.skillpass.space
                        </button>
                        {!isMobileStoreBuild() && (
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={() =>
                              openExternalBrowserUrl("https://skillpass.id/hu/account/credits")
                            }
                          >
                            <ShieldAlert size={11} />{" "}
                            {tr("Kredit főkönyv (bővítés)", "Credits Ledger")}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <label className="modal-check">
                    <input
                      type="checkbox"
                      checked={shareDraft.own_devices}
                      onChange={(e) =>
                        setShareDraft({ ...shareDraft, own_devices: e.target.checked })
                      }
                    />
                    <span>
                      {tr("Megosztás a saját bejelentkezett gépeim között", "Share across my own signed-in devices")}
                    </span>
                  </label>

                  <label className="modal-field">
                    <span>
                      {tr("SkillPass.ID ismerősök (sub / @handle, vesszővel elválasztva)", "SkillPass.ID Friends (comma-separated)")}
                    </span>
                    <input
                      className="path-input"
                      value={friendsText}
                      onChange={(e) => setFriendsText(e.target.value)}
                      placeholder={tr("@barat1, user_uuid...", "@friend1, user_uuid...")}
                    />
                  </label>
                  <label className="modal-field">
                    <span>{tr("Csoportok (Group IDs)", "Groups")}</span>
                    <input
                      className="path-input"
                      value={groupsText}
                      onChange={(e) => setGroupsText(e.target.value)}
                      placeholder="dev-team, family"
                    />
                  </label>
                  <label className="modal-field">
                    <span>{tr("Szervezetek (Organization IDs)", "Organizations")}</span>
                    <input
                      className="path-input"
                      value={orgsText}
                      onChange={(e) => setOrgsText(e.target.value)}
                      placeholder="superskiller"
                    />
                  </label>
                  <label className="modal-field">
                    <span>{tr("Munkaterületek (Workspaces)", "Workspaces")}</span>
                    <input
                      className="path-input"
                      value={workspacesText}
                      onChange={(e) => setWorkspacesText(e.target.value)}
                      placeholder="default, studio"
                    />
                  </label>

                  <div className="modal-actions">
                    <button
                      className="btn-sm primary"
                      disabled={busy || detail.summary.id.startsWith("remote::")}
                      onClick={handleSaveSharing}
                    >
                      {tr("Megosztás & S3 Csomag Mentése", "Save Sharing & Export Bundle")}
                    </button>
                  </div>
                </div>
              )}

              {tab === "treemap" && detail && (
                <DriveTreemapPanel
                  rootPath={detail.summary.last_mount_path || "/"}
                />
              )}

              {tab === "audit" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span className="muted" style={{ fontSize: 12 }}>
                      {tr("SafeCopy nagy másolások és szinkron műveletek teljes audit naplója.", "Asset Transfer Audit Log")}
                    </span>
                    <button
                      className="btn-sm"
                      onClick={async () => {
                        const url = await api.transferAuditCsvUrl(250);
                        openExternalBrowserUrl(url);
                      }}
                    >
                      <Download size={12} /> CSV
                    </button>
                  </div>
                  <div className="sync-table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
                    <table className="sync-table">
                      <thead>
                        <tr>
                          <th>{tr("Időpont", "Time")}</th>
                          <th>{tr("Művelet", "Action")}</th>
                          <th>{tr("Gép / Fiók", "Device / User")}</th>
                          <th>{tr("Méret", "Size")}</th>
                          <th>BLAKE3</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditEntries.map((ev) => (
                          <tr key={ev.id}>
                            <td className="mono-num">
                              {new Date(ev.finished_at_ms).toLocaleString(bcp47)}
                            </td>
                            <td>
                              <strong>{ev.label}</strong> ({ev.status})
                            </td>
                            <td>
                              {ev.device_name} · <code>{ev.actor_sub}</code>
                            </td>
                            <td className="mono-num">
                              {ev.completed_files}/{ev.total_files} · {fmtBytes(ev.total_bytes)}
                            </td>
                            <td>{ev.verified_blake3 ? "✅" : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {restorePicker && (
        <FolderPickerModal
          title={restorePicker.title}
          initialUri={restorePicker.initialPath}
          returnFormat="path"
          onSelect={(chosenPath) => {
            const relPath = restorePicker.relPath;
            setRestorePicker(null);
            void runCloudRestore(relPath, chosenPath);
          }}
          onClose={() => setRestorePicker(null)}
        />
      )}

      {/* Machine Customization Modal */}
      {editingMachine && (
        <div className="modal-backdrop" onClick={() => setEditingMachine(null)}>
          <div className="modal-box" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <Laptop size={16} style={{ verticalAlign: "middle" }} />{" "}
                {tr("Gép tulajdonságai (DrivePass & P2P Sync)", "Machine Properties")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setEditingMachine(null)}>
                <X size={16} />
              </button>
            </div>
            <form
              className="task-modal-form"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  await api.saveDevice({
                    id: editingMachine.id || undefined,
                    device_name: editingMachine.device_name,
                    custom_name: editingMachine.custom_name,
                    color: editingMachine.color,
                    notes: editingMachine.description,
                    description: editingMachine.description,
                    physical_location: editingMachine.physical_location,
                    group_name: editingMachine.group_name,
                    owner_contact_id: editingMachine.owner_contact_id,
                    owner_name: editingMachine.owner_name,
                  });
                  setEditingMachine(null);
                  await loadDrives();
                  setMsg(tr("Gép adatai frissítve (DrivePass & P2P Sync).", "Machine updated."));
                } catch (err2) {
                  setErr(String(err2));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label className="task-modal-field">
                <span>
                  {trf("Egyedi név (eredeti: {0})", "Custom Name ({0})", [editingMachine.device_name])}
                </span>
                <input
                  value={editingMachine.custom_name}
                  onChange={(e) =>
                    setEditingMachine({ ...editingMachine, custom_name: e.target.value })
                  }
                  placeholder={editingMachine.device_name}
                  autoFocus
                />
              </label>

              <div className="task-modal-field">
                <span>
                  <Palette size={12} /> {tr("Színkód", "Color")}
                </span>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  {DRIVE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`sp-ws-color-dot ${
                        editingMachine.color.toUpperCase() === c ? "active" : ""
                      }`}
                      style={{ background: c }}
                      onClick={() => setEditingMachine({ ...editingMachine, color: c })}
                    />
                  ))}
                  <input
                    type="color"
                    value={editingMachine.color || "#2563EB"}
                    onChange={(e) =>
                      setEditingMachine({
                        ...editingMachine,
                        color: e.target.value.toUpperCase(),
                      })
                    }
                    style={{
                      width: 28,
                      height: 26,
                      borderRadius: 6,
                      border: "1px solid var(--border)",
                      padding: 1,
                    }}
                  />
                </div>
              </div>

              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>
                    <Tag size={12} /> {tr("Csoport", "Group")}
                  </span>
                  <input
                    list="drive-groups-datalist"
                    value={editingMachine.group_name}
                    onChange={(e) =>
                      setEditingMachine({ ...editingMachine, group_name: e.target.value })
                    }
                    placeholder={tr("pl. Stúdió, Iroda, Szerverek", "Group...")}
                  />
                </label>

                <label className="task-modal-field">
                  <span>
                    <MapPin size={12} /> {tr("Fizikai hely", "Physical Location")}
                  </span>
                  <input
                    value={editingMachine.physical_location}
                    onChange={(e) =>
                      setEditingMachine({ ...editingMachine, physical_location: e.target.value })
                    }
                    placeholder={tr("pl. 2. emelet rack / Otthoni íróasztal", "Location...")}
                  />
                </label>
              </div>

              <label className="task-modal-field">
                <span>
                  <Building2 size={12} /> {tr("Tulajdonos (Céglistából / Kapcsolatokból)", "Owner")}
                </span>
                <select
                  value={editingMachine.owner_contact_id}
                  onChange={(e) => {
                    const oid = e.target.value;
                    const found = ownerOptions.find((o) => o.id === oid);
                    setEditingMachine({
                      ...editingMachine,
                      owner_contact_id: oid,
                      owner_name: found ? found.label : editingMachine.owner_name,
                    });
                  }}
                >
                  <option value="">
                    {tr("— Válassz a ContactsPass listából —", "— Select from ContactsPass —")}
                  </option>
                  {ownerOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.kind === "company" ? "🏢 " : "👤 "}
                      {o.label}
                    </option>
                  ))}
                </select>
                <input
                  value={editingMachine.owner_name}
                  onChange={(e) =>
                    setEditingMachine({ ...editingMachine, owner_name: e.target.value })
                  }
                  placeholder={tr("Vagy írj be tulajdonos nevet...", "Or enter owner name...")}
                />
              </label>

              <label className="task-modal-field">
                <span>{tr("Leírás / Megjegyzés", "Description")}</span>
                <textarea
                  rows={2}
                  value={editingMachine.description}
                  onChange={(e) =>
                    setEditingMachine({ ...editingMachine, description: e.target.value })
                  }
                  placeholder={tr("Mire használjuk ezt a gépet...", "Machine description...")}
                />
              </label>

              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setEditingMachine(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary" disabled={busy}>
                  <Check size={14} /> {tr("Mentés", "Save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Drive Metadata Customization Modal */}
      {editingDriveMeta && (
        <div className="modal-backdrop" onClick={() => setEditingDriveMeta(null)}>
          <div className="modal-box" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <HardDrive size={16} style={{ verticalAlign: "middle" }} />{" "}
                {tr("Meghajtó testreszabása", "Customize Drive")}
              </h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setEditingDriveMeta(null)}
              >
                <X size={16} />
              </button>
            </div>
            <form
              className="task-modal-form"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  await api.driveUpdateMetadata(editingDriveMeta.id, {
                    custom_name: editingDriveMeta.custom_name,
                    color: editingDriveMeta.color,
                    group_name: editingDriveMeta.group_name,
                    physical_location: editingDriveMeta.physical_location,
                    owner_contact_id: editingDriveMeta.owner_contact_id,
                    owner_name: editingDriveMeta.owner_name,
                    description: editingDriveMeta.description,
                  });
                  const did = editingDriveMeta.id;
                  setEditingDriveMeta(null);
                  await loadDrives();
                  await loadDetails(did);
                  setMsg(tr("Meghajtó adatai elmentve.", "Drive metadata saved."));
                } catch (err2) {
                  setErr(String(err2));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label className="task-modal-field">
                <span>
                  {trf("Egyedi név (eredeti: {0})", "Custom Name ({0})", [editingDriveMeta.rawLabel])}
                </span>
                <input
                  value={editingDriveMeta.custom_name}
                  onChange={(e) =>
                    setEditingDriveMeta({ ...editingDriveMeta, custom_name: e.target.value })
                  }
                  placeholder={editingDriveMeta.rawLabel}
                  autoFocus
                />
              </label>

              <div className="task-modal-field">
                <span>
                  <Palette size={12} /> {tr("Meghajtó színe", "Drive Color")}
                </span>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  {DRIVE_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`sp-ws-color-dot ${
                        editingDriveMeta.color.toUpperCase() === c ? "active" : ""
                      }`}
                      style={{ background: c }}
                      onClick={() => setEditingDriveMeta({ ...editingDriveMeta, color: c })}
                    />
                  ))}
                  <input
                    type="color"
                    value={editingDriveMeta.color || "#2563EB"}
                    onChange={(e) =>
                      setEditingDriveMeta({
                        ...editingDriveMeta,
                        color: e.target.value.toUpperCase(),
                      })
                    }
                    style={{
                      width: 28,
                      height: 26,
                      borderRadius: 6,
                      border: "1px solid var(--border)",
                      padding: 1,
                    }}
                  />
                </div>
              </div>

              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>
                    <Tag size={12} /> {tr("Csoport", "Group")}
                  </span>
                  <input
                    list="drive-groups-datalist"
                    value={editingDriveMeta.group_name}
                    onChange={(e) =>
                      setEditingDriveMeta({ ...editingDriveMeta, group_name: e.target.value })
                    }
                    placeholder={tr("pl. Archívum, Cold Backup, Videó", "Group...")}
                  />
                </label>

                <label className="task-modal-field">
                  <span>
                    <MapPin size={12} /> {tr("Fizikai tárolási hely", "Physical Location")}
                  </span>
                  <input
                    value={editingDriveMeta.physical_location}
                    onChange={(e) =>
                      setEditingDriveMeta({
                        ...editingDriveMeta,
                        physical_location: e.target.value,
                      })
                    }
                    placeholder={tr("pl. Páncélszekrény #1 / Táska", "Where is it stored...")}
                  />
                </label>
              </div>

              <label className="task-modal-field">
                <span>
                  <Building2 size={12} /> {tr("Tulajdonos (Céglistából / Kapcsolatokból)", "Owner")}
                </span>
                <select
                  value={editingDriveMeta.owner_contact_id}
                  onChange={(e) => {
                    const oid = e.target.value;
                    const found = ownerOptions.find((o) => o.id === oid);
                    setEditingDriveMeta({
                      ...editingDriveMeta,
                      owner_contact_id: oid,
                      owner_name: found ? found.label : editingDriveMeta.owner_name,
                    });
                  }}
                >
                  <option value="">
                    {tr("— Válassz a ContactsPass listából —", "— Select from ContactsPass —")}
                  </option>
                  {ownerOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.kind === "company" ? "🏢 " : "👤 "}
                      {o.label}
                    </option>
                  ))}
                </select>
                <input
                  value={editingDriveMeta.owner_name}
                  onChange={(e) =>
                    setEditingDriveMeta({ ...editingDriveMeta, owner_name: e.target.value })
                  }
                  placeholder={tr("Vagy írj be tulajdonos nevet...", "Or enter owner name...")}
                />
              </label>

              <label className="task-modal-field">
                <span>{tr("Leírás", "Description")}</span>
                <textarea
                  rows={2}
                  value={editingDriveMeta.description}
                  onChange={(e) =>
                    setEditingDriveMeta({ ...editingDriveMeta, description: e.target.value })
                  }
                  placeholder={tr("Mi található ezen a lemezen...", "Drive description...")}
                />
              </label>

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setEditingDriveMeta(null)}
                >
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary" disabled={busy}>
                  <Check size={14} /> {tr("Mentés", "Save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <datalist id="drive-groups-datalist">
        {allGroupsList.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
    </div>
  );
};
