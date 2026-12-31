import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  GitBranch,
  History,
  KeyRound,
  Lock,
  LogIn,
  Monitor,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
} from "lucide-react";
import { api, type SyncCoordinatorStatusDto, type SyncTombstoneDto } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  decryptJsonWithPassphrase,
  encryptJsonWithPassphrase,
} from "../utils/cryptoBackup";
import type {
  CloudPushConflictDto,
  FleetDeviceDto,
  ProfileHistoryEntryDto,
  ProfileSyncMask,
  SkillPassSessionStatusDto,
  SpaceProfileConfig,
} from "../types/api";

interface SpaceSyncCenterProps {
  authStatus: SkillPassSessionStatusDto | null;
  profileConfig: SpaceProfileConfig | null;
  profileHistory: ProfileHistoryEntryDto[];
  pendingConflict: CloudPushConflictDto | null;
  cloudTotalBytes: number;
  cloudUsedBytes: number;
  busy: boolean;
  isMobile: boolean;
  isDesktop: boolean;
  onStartLogin: () => void;
  onSaveProfile: (cfg: SpaceProfileConfig) => Promise<void>;
  onCloudPush: (cfg: SpaceProfileConfig, opts?: { force?: boolean }) => Promise<void>;
  onCloudPull: (cfg: SpaceProfileConfig) => Promise<void>;
  onCreateCheckpoint: (label: string) => Promise<void>;
  onRestoreCheckpoint: (id: string) => Promise<void>;
  onDeleteCheckpoint: (id: string) => Promise<void>;
  onRefreshHistory: () => void;
  onOpenSettingsSync?: () => void;
}

const DEFAULT_SYNC_MASK: ProfileSyncMask = {
  general: true,
  workspaces: true,
  hotlist: true,
  locales: true,
  sync_prefs: true,
  editor_prefs: true,
  app_settings: true,
  projects: true,
  talkpass: true,
  contacts: true,
  drives: true,
  agents: true,
  remote_hosts: true,
  shares_tickets: true,
  notes: true,
  automations: true,
  cloud_sync_enabled: false,
};

interface SyncItemDef {
  key: keyof ProfileSyncMask;
  labelHu: string;
  labelEn: string;
  estKb: number;
  group: "prefs" | "data";
}

const SYNC_ITEM_DEFS: SyncItemDef[] = [
  { key: "general", labelHu: "Téma, nyelv & elrendezés", labelEn: "Theme, language & layout", estKb: 12, group: "prefs" },
  { key: "workspaces", labelHu: "Munkaterek & Kitűzött appok", labelEn: "Workspaces & pinned apps", estKb: 28, group: "prefs" },
  { key: "hotlist", labelHu: "Kedvenc mappák (Hotlist)", labelEn: "Starred folders", estKb: 16, group: "prefs" },
  { key: "editor_prefs", labelHu: "EditPass IDE beállítások", labelEn: "EditPass IDE prefs", estKb: 14, group: "prefs" },
  { key: "app_settings", labelHu: "Alkalmazás-szabályok", labelEn: "App settings", estKb: 24, group: "prefs" },
  { key: "projects", labelHu: "ProjectPass projektek & feladatok", labelEn: "Projects & tasks", estKb: 420, group: "data" },
  { key: "notes", labelHu: "NotesPass jegyzetek", labelEn: "NotesPass notes", estKb: 360, group: "data" },
  { key: "contacts", labelHu: "ContactsPass névjegyek & cégek", labelEn: "Contacts directory", estKb: 180, group: "data" },
  { key: "talkpass", labelHu: "TalkPass szobák & üzenetek", labelEn: "TalkPass messages", estKb: 540, group: "data" },
  { key: "agents", labelHu: "AgentPass agentek & sablonok", labelEn: "Agents & prompts", estKb: 150, group: "data" },
  { key: "drives", labelHu: "DrivePass meghajtó-leltár", labelEn: "DrivePass inventory", estKb: 680, group: "data" },
  { key: "automations", labelHu: "AutoPass automatizmusok", labelEn: "Automations", estKb: 65, group: "data" },
  { key: "shares_tickets", labelHu: "Megosztási linkek & Vault", labelEn: "Share links & Vault", estKb: 120, group: "data" },
  { key: "remote_hosts", labelHu: "RemotePass / NodePass gépek", labelEn: "Remote hosts", estKb: 45, group: "data" },
];

const WIFI_ONLY_STORAGE_KEY = "skillpass-mobile-wifi-only-sync";
const LOGIN_NUDGE_DISMISS_KEY = "skillpass-login-nudge-dismissed-at";

export const SpaceSyncCenter: React.FC<SpaceSyncCenterProps> = ({
  authStatus,
  profileConfig,
  profileHistory,
  pendingConflict,
  cloudTotalBytes,
  cloudUsedBytes,
  busy,
  isMobile,
  isDesktop,
  onStartLogin,
  onSaveProfile,
  onCloudPush,
  onCloudPull,
  onCreateCheckpoint,
  onRestoreCheckpoint,
  onDeleteCheckpoint,
  onRefreshHistory,
  onOpenSettingsSync,
}) => {
  const { bcp47, tr, trf } = useI18n();

  const [loginDismissed, setLoginDismissed] = useState<boolean>(() => {
    try {
      const raw = Number(window.localStorage.getItem(LOGIN_NUDGE_DISMISS_KEY) || "0");
      return raw > 0 && Date.now() - raw < 7 * 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  });
  const [wifiOnly, setWifiOnly] = useState<boolean>(() => {
    try {
      const v = window.localStorage.getItem(WIFI_ONLY_STORAGE_KEY);
      return v === null ? isMobile : v === "true";
    } catch {
      return isMobile;
    }
  });
  const [maskDraft, setMaskDraft] = useState<ProfileSyncMask>(
    profileConfig?.sync_mask ?? DEFAULT_SYNC_MASK
  );
  const [showMaskEditor, setShowMaskEditor] = useState(false);
  const [devGitView, setDevGitView] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState("");
  const [showAllPrefs, setShowAllPrefs] = useState(false);
  const [showConflictJsonDiff, setShowConflictJsonDiff] = useState(false);
  const [showZkBox, setShowZkBox] = useState(false);
  const [zkPassphrase, setZkPassphrase] = useState("");
  const [zkBusy, setZkBusy] = useState(false);
  const [zkStatus, setZkStatus] = useState<string | null>(null);
  const [zkError, setZkError] = useState<string | null>(null);
  const [fleetDevices, setFleetDevices] = useState<FleetDeviceDto[]>([]);
  const [fleetLoading, setFleetLoading] = useState(false);
  const [fleetBusyKey, setFleetBusyKey] = useState<string | null>(null);
  const [fleetNotice, setFleetNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const [coordStatus, setCoordStatus] = useState<SyncCoordinatorStatusDto | null>(null);
  const [coordBusy, setCoordBusy] = useState(false);
  const [trashItems, setTrashItems] = useState<SyncTombstoneDto[]>([]);
  const [showGlobalTrash, setShowGlobalTrash] = useState(false);

  const loadCoordAndTrash = useCallback(async () => {
    try {
      const [cs, trRes] = await Promise.all([
        api.getSyncCoordinatorStatus().catch(() => null),
        api.listSyncTrash().catch(() => ({ items: [] as SyncTombstoneDto[] })),
      ]);
      if (cs) setCoordStatus(cs);
      setTrashItems(trRes.items || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadCoordAndTrash();
  }, [loadCoordAndTrash]);

  const handleRunUnifiedCoordinator = async () => {
    setCoordBusy(true);
    setFleetNotice(null);
    try {
      const dto = await api.runSyncCoordinator();
      setCoordStatus(dto);
      await loadCoordAndTrash();
      window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
      setFleetNotice({
        text:
          dto.phase === "idle"
            ? tr("Teljes szinkron kész (Felhő + Kuka + P2P).", "Full sync complete (Cloud + Trash + P2P).")
            : dto.last_error || dto.phase,
        isError: dto.phase === "error" || dto.phase === "zk_locked",
      });
    } catch (err) {
      setFleetNotice({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setCoordBusy(false);
    }
  };

  const fmtVer = (v?: string) => {
    const clean = (v || "").trim().replace(/^v+/i, "");
    return clean ? `v${clean}` : "—";
  };

  const loadFleetDevices = useCallback(async () => {
    setFleetLoading(true);
    try {
      const list = await api.shellFleetDevices();
      if (Array.isArray(list)) setFleetDevices(list);
    } catch {
      // ignore in standalone preview
    } finally {
      setFleetLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFleetDevices();
  }, [loadFleetDevices]);

  const handleFleetAction = async (
    device: FleetDeviceDto,
    action: "sync_now" | "remote_update"
  ) => {
    const key = `${device.device_id}:${action}`;
    setFleetBusyKey(key);
    setFleetNotice(null);
    try {
      const res = await api.shellFleetAction({
        device_id: device.device_id,
        endpoint_id: device.endpoint_id,
        action,
      });
      setFleetNotice({
        text: tr(
          res.message_hu || (action === "sync_now" ? "Szinkron elindítva." : "Távoli frissítés ütemezve."),
          res.message_en || (action === "sync_now" ? "Sync triggered." : "Remote update queued.")
        ),
        isError: false,
      });
      void loadFleetDevices();
    } catch (err) {
      setFleetNotice({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setFleetBusyKey(null);
    }
  };

  const syncLevelLabel = (lvl: FleetDeviceDto["sync_level"]) => {
    if (lvl === "full_cloud_p2p") return tr("Teljes felhő + P2P", "Full Cloud + P2P");
    if (lvl === "cloud_profile") return tr("Felhő profil", "Cloud Profile");
    if (lvl === "p2p_lan") return tr("P2P Mesh", "P2P Mesh");
    return tr("Csak helyi", "Local only");
  };

  const renderFleetCard = () => (
    <div className="sp-fleet-card" data-testid="space-sync-fleet-card">
      <div className="sp-fleet-head">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Monitor size={15} color="#2563eb" />
          <strong>{tr("Elérhető Számítógépek & Verziók", "Connected Computers & Versions")}</strong>
          <span className="pill-badge ok">
            {fleetDevices.filter((d) => d.online).length}/{fleetDevices.length} {tr("online", "online")}
          </span>
        </div>
        <button
          type="button"
          className="btn-xs"
          disabled={fleetLoading}
          onClick={() => void loadFleetDevices()}
        >
          <RefreshCw size={11} className={fleetLoading ? "spin" : ""} />
          <span>{tr("Frissítés", "Refresh")}</span>
        </button>
      </div>
      {fleetNotice && (
        <div
          className="muted-sm sp-fleet-notice"
          style={
            fleetNotice.isError
              ? { background: "rgba(220,38,38,0.1)", color: "#dc2626", border: "1px solid rgba(220,38,38,0.28)" }
              : { background: "rgba(16,185,129,0.1)", color: "#059669", border: "1px solid rgba(16,185,129,0.28)" }
          }
        >
          {fleetNotice.text}
        </div>
      )}
      {fleetDevices.length === 0 ? (
        <div className="muted-sm" style={{ padding: "6px 0" }}>
          {tr(
            "Jelenleg csak ez az eszköz érhető el — a helyi hálózaton és SkillPass.ID fiókon keresztül csatlakozó gépek automatikusan megjelennek itt.",
            "Only this device is currently visible — machines connected over LAN or SkillPass.ID will appear here automatically."
          )}
        </div>
      ) : (
        <div className="sp-fleet-list">
          {fleetDevices.map((dev) => (
            <div key={dev.device_id} className="sp-fleet-row">
              <div className="sp-fleet-main">
                <span className={`sp-fleet-dot ${dev.online ? "online" : "offline"}`} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <strong className="truncate">{dev.device_name}</strong>
                    {dev.is_current && (
                      <span className="pill-badge">{tr("Ez a gép", "This device")}</span>
                    )}
                    <span className={`pill-badge ${dev.update_available ? "warn" : dev.app_version ? "ok" : ""}`}>
                      {fmtVer(dev.app_version)}
                      {dev.update_available && dev.latest_version
                        ? ` → ${fmtVer(dev.latest_version)}`
                        : ""}
                    </span>
                  </div>
                  <div className="muted-sm" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <span>{dev.os}</span>
                    <span>· {syncLevelLabel(dev.sync_level)}</span>
                    {typeof dev.rtt_ms === "number" && dev.online && <span>· {dev.rtt_ms} ms</span>}
                  </div>
                </div>
              </div>
              <div className="sp-fleet-actions">
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!dev.online || fleetBusyKey === `${dev.device_id}:sync_now`}
                  onClick={() => void handleFleetAction(dev, "sync_now")}
                >
                  <RefreshCw size={11} />
                  <span>{tr("Szinkron most", "Sync now")}</span>
                </button>
                <button
                  type="button"
                  className={`btn-xs${dev.update_available ? " primary" : ""}`}
                  disabled={!dev.online || fleetBusyKey === `${dev.device_id}:remote_update`}
                  onClick={() => void handleFleetAction(dev, "remote_update")}
                >
                  <Download size={11} />
                  <span>{tr("Távoli frissítés", "Remote update")}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const effectiveMask = profileConfig?.sync_mask ?? maskDraft;
  const isAuth = Boolean(authStatus?.authenticated);
  const syncEnabled = Boolean(effectiveMask.cloud_sync_enabled);

  const estimatedSelectedKb = useMemo(
    () =>
      SYNC_ITEM_DEFS.reduce(
        (acc, item) => (effectiveMask[item.key] ? acc + item.estKb : acc),
        0
      ),
    [effectiveMask]
  );

  const applyPreset = (preset: "recommended" | "drives_only" | "prefs_only") => {
    const next: ProfileSyncMask = { ...maskDraft, cloud_sync_enabled: true };
    for (const def of SYNC_ITEM_DEFS) {
      if (preset === "recommended") {
        next[def.key] = true;
      } else if (preset === "drives_only") {
        next[def.key] = def.key === "drives" || def.key === "workspaces" || def.key === "general";
      } else {
        next[def.key] = def.group === "prefs";
      }
    }
    setMaskDraft(next);
  };

  const handleEnableInitialSync = async () => {
    if (!profileConfig) return;
    const updated: SpaceProfileConfig = {
      ...profileConfig,
      sync_mask: { ...maskDraft, cloud_sync_enabled: true },
    };
    await onSaveProfile(updated);
    await onCloudPush(updated);
  };

  const handleToggleMaskKey = async (key: keyof ProfileSyncMask, value: boolean) => {
    const nextMask: ProfileSyncMask = { ...effectiveMask, [key]: value };
    setMaskDraft(nextMask);
    if (profileConfig) {
      await onSaveProfile({ ...profileConfig, sync_mask: nextMask });
    }
  };

  const quotaMb = cloudTotalBytes > 0 ? Math.round(cloudTotalBytes / (1024 * 1024)) : 100;
  const usedMb = (cloudUsedBytes / (1024 * 1024)).toFixed(1);
  const estMb = (estimatedSelectedKb / 1024).toFixed(1);

  // State A: Logged Out — gentle, dismissible SkillPass.ID connect prompt
  if (!isAuth) {
    return (
      <div className="sp-sync-center">
        {renderFleetCard()}
        <div className="sp-sync-promo-card">
          <div className="sp-sync-promo-left">
            <div className="sp-sync-promo-badge">
              <ShieldCheck size={16} /> SkillPass.ID
            </div>
            <div>
              <h4>
                {tr("Kapcsold össze SkillPass.ID-vel", "Connect with SkillPass.ID")}
              </h4>
              <p className="muted-sm">
                {tr("100 MB ingyenes felhőtárhely, gépközi szinkron (Mac ↔ Windows ↔ Mobil) és verziókövetett visszaállítás 1 kattintással.", "Unlock 100 MB free cloud storage, cross-device sync, and versioned restore in 1 click.")}
              </p>
              <div className="muted-sm" style={{ marginTop: 4 }}>
                {tr("Helyi módban is teljes értékű — adataid csak jóváhagyásoddal szinkronizálódnak.", "Local mode works standalone — your data syncs only when you approve.")}
              </div>
            </div>
          </div>
          <div className="sp-sync-promo-actions">
            <button type="button" className="btn-primary" onClick={onStartLogin}>
              <LogIn size={14} />
              <span>{tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}</span>
            </button>
            {!loginDismissed && (
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  setLoginDismissed(true);
                  try {
                    window.localStorage.setItem(LOGIN_NUDGE_DISMISS_KEY, String(Date.now()));
                  } catch {
                    // ignore
                  }
                }}
              >
                {tr("Helyi módban maradok", "Stay in Local Mode")}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // State B: Signed In, First-Time Selective Sync Wizard
  if (!syncEnabled) {
    return (
      <div className="sp-sync-center">
        {renderFleetCard()}
        <div className="sp-sync-wizard-card">
          <div className="sp-sync-wizard-head">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Sparkles size={16} color="#2563eb" />
                <strong>
                  {tr("Szinkronizáld be a munkateredet — válaszd ki 10 mp alatt", "Set up SkillPass.space Cloud Sync in 10s")}
                </strong>
              </div>
              <div className="muted-sm">
                {tr("Te döntöd el pontosan, mi kerüljön felhőbe. Bármikor módosítható.", "Choose what syncs to SkillPass.space. You can adjust anytime.")}
              </div>
            </div>
            <div className="sp-sync-quota-pill">
              <Cloud size={13} />
              <span>
                {tr("Becsült:", "Estimated:")} <strong>~{estMb} MB</strong> / {quotaMb} MB
              </span>
            </div>
          </div>

          <div className="sp-sync-preset-row">
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => applyPreset("recommended")}
            >
              {tr("Ajánlott (Minden modul)", "Recommended (All)")}
            </button>
            {isDesktop && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => applyPreset("drives_only")}
              >
                {tr("Csak DrivePass leltár & munkatér", "DrivePass Inventory & Workspaces")}
              </button>
            )}
            <button
              type="button"
              className="btn-xs"
              onClick={() => applyPreset("prefs_only")}
            >
              {tr("Csak beállítások (kímélő)", "Preferences Only")}
            </button>
            {isMobile && (
              <label className="sp-sync-wifi-toggle">
                <input
                  type="checkbox"
                  checked={wifiOnly}
                  onChange={(e) => {
                    setWifiOnly(e.target.checked);
                    try {
                      window.localStorage.setItem(WIFI_ONLY_STORAGE_KEY, String(e.target.checked));
                    } catch {
                      // ignore
                    }
                  }}
                />
                <Wifi size={12} />
                <span>{tr("Csak Wi-Fi-n", "Wi-Fi only")}</span>
              </label>
            )}
          </div>

          <div className="sp-sync-check-grid">
            {SYNC_ITEM_DEFS.filter((d) => isDesktop || d.key !== "drives").map((item) => (
              <label key={item.key} className="sp-sync-check-item">
                <input
                  type="checkbox"
                  checked={Boolean(maskDraft[item.key])}
                  onChange={(e) =>
                    setMaskDraft((prev) => ({ ...prev, [item.key]: e.target.checked }))
                  }
                />
                <span>{tr(item.labelHu, item.labelEn)}</span>
                <span className="muted-sm">~{item.estKb} KB</span>
              </label>
            ))}
          </div>

          <div className="sp-sync-wizard-foot">
            <span className="muted-sm">
              {tr("Nagy fotók/videók nem töltődnek fel automatikusan, csak metaadatok és beállítások.", "Large raw media is never uploaded automatically — only metadata & configs.")}
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !profileConfig}
              onClick={() => void handleEnableInitialSync()}
            >
              <CloudUpload size={14} />
              <span>
                {busy
                  ? tr("Szinkron indul…", "Syncing…")
                  : tr("Szinkron indítása", "Enable Sync & Push")}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // State C: Active Sync Center + Inline Conflict Diff + Dual-View Timeline
  const displayHistory = showAllPrefs ? profileHistory : profileHistory.slice(0, 8);

  return (
    <div className="sp-sync-center">
      {renderFleetCard()}
      {/* Top Status & Quick Action Bar */}
      <div className="sp-sync-active-bar">
        <div className="sp-sync-status-info">
          <span
            className={`pill-badge ${
              coordStatus?.phase === "error" || coordStatus?.phase === "zk_locked"
                ? "danger"
                : coordStatus?.phase === "offline_queued"
                  ? "warn"
                  : "ok"
            }`}
          >
            <CheckCircle2 size={12} />{" "}
            {coordStatus?.phase === "syncing"
              ? tr("Szinkronizálás…", "Syncing…")
              : coordStatus?.phase === "offline_queued"
                ? tr("Offline sorban áll", "Offline queued")
                : coordStatus?.phase === "zk_locked"
                  ? tr("ZK zárolva", "ZK locked")
                  : tr("SkillPass Cloud Aktív", "Cloud Sync Active")}
          </span>
          <span className="muted-sm">
            {usedMb} MB / {quotaMb} MB
            {profileConfig?.etag ? ` · ETag ${profileConfig.etag.replace(/"/g, "").slice(0, 8)}` : ""}
            {coordStatus && coordStatus.pending_changes > 0
              ? ` · ${coordStatus.pending_changes} ${tr("függőben", "pending")}`
              : ""}
          </span>
        </div>

        <div className="sp-sync-action-btns">
          <button
            type="button"
            className="btn-sm primary"
            disabled={busy || coordBusy}
            onClick={() => void handleRunUnifiedCoordinator()}
          >
            <RefreshCw size={13} className={coordBusy ? "spin" : ""} />
            <span>{tr("Teljes szinkron most", "Sync All Now")}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={busy || !profileConfig}
            onClick={() => profileConfig && void onCloudPush(profileConfig)}
          >
            <CloudUpload size={13} />
            <span>{tr("Mentés felhőbe", "Push Now")}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={busy || !profileConfig}
            onClick={() => profileConfig && void onCloudPull(profileConfig)}
          >
            <CloudDownload size={13} />
            <span>{tr("Frissítés felhőből", "Pull Now")}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${showGlobalTrash ? "danger" : ""}`}
            onClick={() => {
              setShowGlobalTrash((v) => !v);
              void loadCoordAndTrash();
            }}
          >
            <Trash2 size={13} />
            <span>{trf("Kuka ({0})", "Trash ({0})", [trashItems.length])}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${showMaskEditor ? "primary" : ""}`}
            onClick={() => setShowMaskEditor((v) => !v)}
          >
            <SlidersHorizontal size={13} />
            <span>{tr("Mit szinkronizáljak?", "Sync Scope")}</span>
          </button>
          {onOpenSettingsSync && (
            <button type="button" className="btn-xs" onClick={onOpenSettingsSync}>
              {tr("Teljes beállítások", "Full Settings")}
            </button>
          )}
        </div>
      </div>

      {showGlobalTrash && (
        <div className="sp-fleet-card" style={{ marginTop: 10 }}>
          <div className="sp-fleet-head">
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Trash2 size={14} color="#dc2626" />
              <strong>{tr("Közös Kuka (minden szinkronizált modul)", "Global Synced Trash")}</strong>
              <span className="pill-badge">{trashItems.length}</span>
            </div>
            {trashItems.length > 0 && (
              <button
                type="button"
                className="btn-xs danger"
                onClick={async () => {
                  await api.emptySyncTrash();
                  await loadCoordAndTrash();
                  window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
                }}
              >
                <Trash2 size={11} />
                <span>{tr("Kuka ürítése", "Empty trash")}</span>
              </button>
            )}
          </div>
          {trashItems.length === 0 ? (
            <div className="muted-sm" style={{ padding: "8px 0" }}>
              {tr("Nincs törölt elem a szinkronizált kukában.", "No trashed items across synced modules.")}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
              {trashItems.map((it) => (
                <div
                  key={`${it.entity_type}:${it.entity_id}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "6px 8px",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <span className="pill-badge">{it.entity_type}</span>
                    <strong style={{ fontSize: 12.5 }}>{it.title || it.entity_id}</strong>
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="btn-xs primary"
                      onClick={async () => {
                        await api.restoreSyncTrashItem(it.entity_type, it.entity_id);
                        await loadCoordAndTrash();
                        window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
                      }}
                    >
                      <RotateCcw size={11} />
                      <span>{tr("Visszaállítás", "Restore")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-xs danger"
                      onClick={async () => {
                        await api.purgeSyncTrashItem(it.entity_type, it.entity_id);
                        await loadCoordAndTrash();
                        window.dispatchEvent(new CustomEvent("skillpass-sync-updated"));
                      }}
                    >
                      <Trash2 size={11} />
                      <span>{tr("Törlés", "Purge")}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Inline Conflict Resolver */}
      {pendingConflict && profileConfig && (
        <div className="sp-sync-conflict-box">
          <div className="sp-sync-conflict-head">
            <AlertTriangle size={16} />
            <div>
              <strong>
                {tr("Verzióütközés észlelve — Adatvesztés elleni védelem", "Sync Conflict Detected — Overwrite Protection Active")}
              </strong>
              <div className="muted-sm">{pendingConflict.reason}</div>
            </div>
          </div>

          <div className="sp-sync-diff-table">
            <div className="sp-sync-diff-row header" style={{ gridTemplateColumns: "1.4fr 0.7fr 0.7fr 0.6fr" }}>
              <span>{tr("Kategória", "Category")}</span>
              <span>{tr("Helyi gép", "This Device")}</span>
              <span>{tr("SkillPass.space Felhő", "Cloud")}</span>
              <span>Δ</span>
            </div>
            {(
              [
                [tr("Munkaterek", "Workspaces"), pendingConflict.local_summary.workspaces, pendingConflict.remote_summary.workspaces],
                [tr("Projektek", "Projects"), pendingConflict.local_summary.projects, pendingConflict.remote_summary.projects],
                [tr("Jegyzetek", "Notes"), pendingConflict.local_summary.notes, pendingConflict.remote_summary.notes],
                [tr("Meghajtók", "Drives"), pendingConflict.local_summary.drives, pendingConflict.remote_summary.drives],
                [tr("Agentek", "Agents"), pendingConflict.local_summary.agents, pendingConflict.remote_summary.agents],
                [tr("Összes elem", "Total Items"), pendingConflict.local_summary.total_items, pendingConflict.remote_summary.total_items],
              ] as Array<[string, number, number]>
            ).map(([label, loc, rem]) => {
              const delta = loc - rem;
              const deltaText = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : "=";
              const deltaColor = delta > 0 ? "#059669" : delta < 0 ? "#dc2626" : "inherit";
              return (
                <div key={label} className="sp-sync-diff-row" style={{ gridTemplateColumns: "1.4fr 0.7fr 0.7fr 0.6fr" }}>
                  <span>{label}</span>
                  <strong>{loc}</strong>
                  <strong>{rem}</strong>
                  <strong style={{ color: deltaColor }}>{deltaText}</strong>
                </div>
              );
            })}
          </div>

          <div>
            <button
              type="button"
              className="btn-xs"
              onClick={() => setShowConflictJsonDiff((v) => !v)}
            >
              {showConflictJsonDiff
                ? tr("Metaadat Diff elrejtése", "Hide Metadata Diff")
                : tr("Részletes JSON / Metaadat Diff", "Detailed Metadata Diff")}
            </button>
            {showConflictJsonDiff && (
              <pre
                style={{
                  marginTop: 6,
                  padding: 8,
                  borderRadius: 8,
                  background: "rgba(15, 23, 42, 0.06)",
                  fontSize: 11,
                  overflowX: "auto",
                }}
              >
                {JSON.stringify(
                  {
                    reason: pendingConflict.reason,
                    local_summary: pendingConflict.local_summary,
                    remote_summary: pendingConflict.remote_summary,
                    local_etag: profileConfig.etag || null,
                    local_updated_at_ms: profileConfig.updated_at_ms,
                  },
                  null,
                  2
                )}
              </pre>
            )}
          </div>

          <div className="sp-sync-conflict-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void onCloudPull(profileConfig)}
            >
              <Check size={13} />
              <span>
                {tr("Mindkettő megőrzése (Biztonságos összefésülés)", "Keep Both (Pull & Merge Safely)")}
              </span>
            </button>
            <button
              type="button"
              className="btn-sm"
              disabled={busy}
              onClick={() => void onCloudPush(profileConfig, { force: true })}
            >
              <CloudUpload size={13} />
              <span>{tr("Helyi megtartása (Force Push)", "Keep Local (Force Push)")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Selective Sync Editor */}
      {showMaskEditor && (
        <div className="sp-sync-wizard-card">
          <div className="sp-sync-check-grid">
            {SYNC_ITEM_DEFS.filter((d) => isDesktop || d.key !== "drives").map((item) => (
              <label key={item.key} className="sp-sync-check-item">
                <input
                  type="checkbox"
                  checked={Boolean(effectiveMask[item.key])}
                  onChange={(e) => void handleToggleMaskKey(item.key, e.target.checked)}
                />
                <span>{tr(item.labelHu, item.labelEn)}</span>
                <span className="muted-sm">~{item.estKb} KB</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {/* Zero-Knowledge AES-256-GCM Encrypted Backup & Restore */}
      {profileConfig && (
        <div className="sp-sync-wizard-card" style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <Lock size={13} />{" "}
              {tr(
                "Zero-Knowledge Titkosított Mentés (AES-256-GCM)",
                "Zero-Knowledge Encrypted Backup (AES-256-GCM)"
              )}
            </strong>
            <button
              type="button"
              className="btn-xs"
              onClick={() => setShowZkBox((v) => !v)}
            >
              <KeyRound size={11} />{" "}
              {showZkBox ? tr("Elrejt", "Hide") : tr("Megnyitás", "Open")}
            </button>
          </div>
          {showZkBox && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              <div className="muted-sm">
                {tr(
                  "A böngésző / eszköz helyben PBKDF2-SHA256 (250k) + AES-256-GCM kulccsal titkosítja a profilod, így a jelszavad soha nem hagyja el a géped.",
                  "Encrypted locally with PBKDF2-SHA256 (250k) + AES-256-GCM so your passphrase never leaves your device."
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  type="password"
                  value={zkPassphrase}
                  onChange={(e) => setZkPassphrase(e.target.value)}
                  placeholder={tr("Titkosító jelszó (min. 6 karakter)…", "Encryption passphrase (min 6 chars)…")}
                  style={{ flex: "1 1 200px", padding: "5px 8px", borderRadius: 6, border: "1px solid var(--border, #cbd5e1)" }}
                />
                <button
                  type="button"
                  className="btn-xs primary"
                  disabled={zkBusy || busy}
                  onClick={async () => {
                    setZkBusy(true);
                    setZkError(null);
                    setZkStatus(null);
                    try {
                      const cipherJson = await encryptJsonWithPassphrase(profileConfig, zkPassphrase);
                      const blob = new Blob([cipherJson], { type: "application/json" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `skillpass-zk-backup-${new Date().toISOString().slice(0, 10)}.spvault.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      setZkStatus(
                        tr(
                          "Titkosított Zero-Knowledge mentés letöltve!",
                          "Encrypted Zero-Knowledge backup downloaded!"
                        )
                      );
                    } catch (err) {
                      setZkError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setZkBusy(false);
                    }
                  }}
                >
                  <Download size={11} />{" "}
                  {tr("Titkosított export (.spvault.json)", "Encrypted Export (.spvault.json)")}
                </button>
                <label className="btn-xs" style={{ cursor: "pointer" }}>
                  <Upload size={11} />{" "}
                  {tr("Titkosított import", "Encrypted Import")}
                  <input
                    type="file"
                    accept=".json,.spvault.json"
                    style={{ display: "none" }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setZkBusy(true);
                      setZkError(null);
                      setZkStatus(null);
                      try {
                        const raw = await file.text();
                        const restored = await decryptJsonWithPassphrase<SpaceProfileConfig>(raw, zkPassphrase);
                        await onSaveProfile(restored);
                        setZkStatus(
                          tr(
                            "Zero-Knowledge mentés sikeresen visszafejtve és betöltve!",
                            "Zero-Knowledge backup decrypted and restored!"
                          )
                        );
                      } catch (err) {
                        setZkError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setZkBusy(false);
                      }
                    }}
                  />
                </label>
              </div>
              {zkStatus && <div className="dict-status">{zkStatus}</div>}
              {zkError && <div className="viewer-warn">{zkError}</div>}
            </div>
          )}
        </div>
      )}

      {/* Dual-View Version Timeline (Human Change Log + Toggleable Git Dev View) */}
      <div className="sp-sync-timeline-card">
        <div className="sp-sync-timeline-head">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {devGitView ? <GitBranch size={14} color="#7c3aed" /> : <History size={14} color="#2563eb" />}
            <strong>
              {devGitView
                ? tr("Git Verziógráf & Pillanatképek", "Git Version Graph & Commits")
                : tr("Változásnapló & 1-kattintásos Visszaállítás", "Change Timeline & 1-Click Restore")}
            </strong>
          </div>

          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="text"
              className="filter-input"
              style={{ minWidth: 140, fontSize: 12, padding: "4px 8px" }}
              value={checkpointLabel}
              onChange={(e) => setCheckpointLabel(e.target.value)}
              placeholder={tr("Mentési pont neve...", "Checkpoint name...")}
            />
            <button
              type="button"
              className="btn-xs primary"
              disabled={busy}
              onClick={async () => {
                const lbl = checkpointLabel.trim() || (tr("Kézi mentési pont", "Manual checkpoint"));
                setCheckpointLabel("");
                await onCreateCheckpoint(lbl);
              }}
            >
              + {tr("Mentési pont", "Checkpoint")}
            </button>
            <button
              type="button"
              className={`btn-xs ${devGitView ? "primary" : ""}`}
              onClick={() => setDevGitView((v) => !v)}
              title={tr(
                "Emberi idővonal / Fejlesztői Git nézet váltása",
                "Toggle Human Timeline / Developer Git View"
              )}
            >
              <GitBranch size={11} />
              <span>
                {devGitView
                  ? tr("Git nézet ON", "Git View ON")
                  : tr("Fejlesztői nézet", "Developer View")}
              </span>
            </button>
            <button type="button" className="btn-xs" onClick={onRefreshHistory}>
              {tr("Frissítés", "Refresh")}
            </button>
          </div>
        </div>

        {profileHistory.length === 0 ? (
          <div className="muted-sm" style={{ padding: 12 }}>
            {tr("Még nincs mentési pont — kattints a 'Mentési pont' vagy 'Mentés felhőbe' gombra az első verzió rögzítéséhez.", "No snapshots yet — create a checkpoint or push to cloud to start version history.")}
          </div>
        ) : (
          <div className="sp-sync-timeline-list">
            {displayHistory.map((entry, idx) => {
              const isCloud =
                entry.source.includes("cloud") ||
                entry.source.includes("push") ||
                entry.source.includes("pull");
              return (
                <div key={entry.id} className="sp-sync-timeline-row">
                  <div className={`sp-sync-graph-lane ${isCloud ? "cloud" : "local"}`}>
                    <span className={`sp-sync-commit-dot ${idx === 0 ? "head" : ""}`} />
                  </div>
                  <div className="sp-sync-commit-body">
                    <div className="sp-sync-commit-top">
                      <strong>{entry.label}</strong>
                      <span className="pill-badge">{entry.source}</span>
                      {devGitView && (
                        <code className="sp-sync-commit-hash">{entry.id.slice(0, 10)}</code>
                      )}
                      <span className="muted-sm" style={{ marginLeft: "auto" }}>
                        <Clock size={10} /> {new Date(entry.created_at_ms).toLocaleString(bcp47)}
                      </span>
                    </div>
                    <div className="muted-sm sp-sync-commit-meta">
                      <span>{entry.summary.total_items} {tr("elem", "items")}</span>
                      <span>· {entry.summary.workspaces} {tr("munkatér", "workspaces")}</span>
                      <span>· {entry.summary.projects} {tr("projekt", "projects")}</span>
                      <span>· {entry.summary.notes} {tr("jegyzet", "notes")}</span>
                      {devGitView && (
                        <span>· {(entry.size_bytes / 1024).toFixed(1)} KB</span>
                      )}
                    </div>
                  </div>
                  <div className="sp-sync-commit-actions">
                    <button
                      type="button"
                      className="btn-xs"
                      disabled={busy}
                      onClick={() => void onRestoreCheckpoint(entry.id)}
                    >
                      <RotateCcw size={11} />
                      <span>{tr("Visszaállítás", "Restore")}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={busy}
                      onClick={() => void onDeleteCheckpoint(entry.id)}
                      title={tr("Törlés", "Delete")}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
            {profileHistory.length > 8 && (
              <button
                type="button"
                className="btn-xs"
                style={{ alignSelf: "center", marginTop: 4 }}
                onClick={() => setShowAllPrefs((v) => !v)}
              >
                {showAllPrefs
                  ? tr("Kevesebb megjelenítése", "Show less")
                  : trf("Összes ({0}) verzió mutatása", "Show all ({0})", [profileHistory.length])}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
