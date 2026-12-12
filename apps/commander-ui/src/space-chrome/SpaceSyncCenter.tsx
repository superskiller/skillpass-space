import React, { useMemo, useState } from "react";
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
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import {
  decryptJsonWithPassphrase,
  encryptJsonWithPassphrase,
} from "../utils/cryptoBackup";
import type {
  CloudPushConflictDto,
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
  const { lang, bcp47, tr } = useI18n();
  const isHu = lang === "hu";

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
        <div className="sp-sync-promo-card">
          <div className="sp-sync-promo-left">
            <div className="sp-sync-promo-badge">
              <ShieldCheck size={16} /> SkillPass.ID
            </div>
            <div>
              <h4>
                {isHu
                  ? "Kapcsold össze SkillPass.ID-vel"
                  : "Connect with SkillPass.ID"}
              </h4>
              <p className="muted-sm">
                {isHu
                  ? "100 MB ingyenes felhőtárhely, gépközi szinkron (Mac ↔ Windows ↔ Mobil) és verziókövetett visszaállítás 1 kattintással."
                  : "Unlock 100 MB free cloud storage, cross-device sync, and versioned restore in 1 click."}
              </p>
              <div className="muted-sm" style={{ marginTop: 4 }}>
                {isHu
                  ? "Helyi módban is teljes értékű — adataid csak jóváhagyásoddal szinkronizálódnak."
                  : "Local mode works standalone — your data syncs only when you approve."}
              </div>
            </div>
          </div>
          <div className="sp-sync-promo-actions">
            <button type="button" className="btn-primary" onClick={onStartLogin}>
              <LogIn size={14} />
              <span>{isHu ? "Belépés SkillPass.ID-vel" : "Sign in with SkillPass.ID"}</span>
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
                {isHu ? "Helyi módban maradok" : "Stay in Local Mode"}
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
        <div className="sp-sync-wizard-card">
          <div className="sp-sync-wizard-head">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Sparkles size={16} color="#2563eb" />
                <strong>
                  {isHu
                    ? "Szinkronizáld be a munkateredet — válaszd ki 10 mp alatt"
                    : "Set up SkillPass.space Cloud Sync in 10s"}
                </strong>
              </div>
              <div className="muted-sm">
                {isHu
                  ? "Te döntöd el pontosan, mi kerüljön felhőbe. Bármikor módosítható."
                  : "Choose what syncs to SkillPass.space. You can adjust anytime."}
              </div>
            </div>
            <div className="sp-sync-quota-pill">
              <Cloud size={13} />
              <span>
                {isHu ? "Becsült:" : "Estimated:"} <strong>~{estMb} MB</strong> / {quotaMb} MB
              </span>
            </div>
          </div>

          <div className="sp-sync-preset-row">
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => applyPreset("recommended")}
            >
              {isHu ? "Ajánlott (Minden modul)" : "Recommended (All)"}
            </button>
            {isDesktop && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => applyPreset("drives_only")}
              >
                {isHu ? "Csak DrivePass leltár & munkatér" : "DrivePass Inventory & Workspaces"}
              </button>
            )}
            <button
              type="button"
              className="btn-xs"
              onClick={() => applyPreset("prefs_only")}
            >
              {isHu ? "Csak beállítások (kímélő)" : "Preferences Only"}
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
                <span>{isHu ? "Csak Wi-Fi-n" : "Wi-Fi only"}</span>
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
                <span>{isHu ? item.labelHu : item.labelEn}</span>
                <span className="muted-sm">~{item.estKb} KB</span>
              </label>
            ))}
          </div>

          <div className="sp-sync-wizard-foot">
            <span className="muted-sm">
              {isHu
                ? "Nagy fotók/videók nem töltődnek fel automatikusan, csak metaadatok és beállítások."
                : "Large raw media is never uploaded automatically — only metadata & configs."}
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
                  ? isHu
                    ? "Szinkron indul…"
                    : "Syncing…"
                  : isHu
                    ? "Szinkron indítása"
                    : "Enable Sync & Push"}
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
      {/* Top Status & Quick Action Bar */}
      <div className="sp-sync-active-bar">
        <div className="sp-sync-status-info">
          <span className="pill-badge ok">
            <CheckCircle2 size={12} /> {isHu ? "SkillPass Cloud Aktív" : "Cloud Sync Active"}
          </span>
          <span className="muted-sm">
            {usedMb} MB / {quotaMb} MB
            {profileConfig?.etag ? ` · ETag ${profileConfig.etag.replace(/"/g, "").slice(0, 8)}` : ""}
          </span>
        </div>

        <div className="sp-sync-action-btns">
          <button
            type="button"
            className="btn-sm primary"
            disabled={busy || !profileConfig}
            onClick={() => profileConfig && void onCloudPush(profileConfig)}
          >
            <CloudUpload size={13} />
            <span>{isHu ? "Mentés felhőbe" : "Push Now"}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={busy || !profileConfig}
            onClick={() => profileConfig && void onCloudPull(profileConfig)}
          >
            <CloudDownload size={13} />
            <span>{isHu ? "Frissítés felhőből" : "Pull Now"}</span>
          </button>
          <button
            type="button"
            className={`btn-sm ${showMaskEditor ? "primary" : ""}`}
            onClick={() => setShowMaskEditor((v) => !v)}
          >
            <SlidersHorizontal size={13} />
            <span>{isHu ? "Mit szinkronizáljak?" : "Sync Scope"}</span>
          </button>
          {onOpenSettingsSync && (
            <button type="button" className="btn-xs" onClick={onOpenSettingsSync}>
              {isHu ? "Teljes beállítások" : "Full Settings"}
            </button>
          )}
        </div>
      </div>

      {/* Inline Conflict Resolver */}
      {pendingConflict && profileConfig && (
        <div className="sp-sync-conflict-box">
          <div className="sp-sync-conflict-head">
            <AlertTriangle size={16} />
            <div>
              <strong>
                {isHu
                  ? "Verzióütközés észlelve — Adatvesztés elleni védelem"
                  : "Sync Conflict Detected — Overwrite Protection Active"}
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
                {isHu
                  ? "Mindkettő megőrzése (Biztonságos összefésülés)"
                  : "Keep Both (Pull & Merge Safely)"}
              </span>
            </button>
            <button
              type="button"
              className="btn-sm"
              disabled={busy}
              onClick={() => void onCloudPush(profileConfig, { force: true })}
            >
              <CloudUpload size={13} />
              <span>{isHu ? "Helyi megtartása (Force Push)" : "Keep Local (Force Push)"}</span>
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
                <span>{isHu ? item.labelHu : item.labelEn}</span>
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
                ? isHu
                  ? "Git Verziógráf & Pillanatképek"
                  : "Git Version Graph & Commits"
                : isHu
                  ? "Változásnapló & 1-kattintásos Visszaállítás"
                  : "Change Timeline & 1-Click Restore"}
            </strong>
          </div>

          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <input
              type="text"
              className="filter-input"
              style={{ minWidth: 140, fontSize: 12, padding: "4px 8px" }}
              value={checkpointLabel}
              onChange={(e) => setCheckpointLabel(e.target.value)}
              placeholder={isHu ? "Mentési pont neve..." : "Checkpoint name..."}
            />
            <button
              type="button"
              className="btn-xs primary"
              disabled={busy}
              onClick={async () => {
                const lbl = checkpointLabel.trim() || (isHu ? "Kézi mentési pont" : "Manual checkpoint");
                setCheckpointLabel("");
                await onCreateCheckpoint(lbl);
              }}
            >
              + {isHu ? "Mentési pont" : "Checkpoint"}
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
              {isHu ? "Frissítés" : "Refresh"}
            </button>
          </div>
        </div>

        {profileHistory.length === 0 ? (
          <div className="muted-sm" style={{ padding: 12 }}>
            {isHu
              ? "Még nincs mentési pont — kattints a 'Mentési pont' vagy 'Mentés felhőbe' gombra az első verzió rögzítéséhez."
              : "No snapshots yet — create a checkpoint or push to cloud to start version history."}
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
                      <span>{isHu ? "Visszaállítás" : "Restore"}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={busy}
                      onClick={() => void onDeleteCheckpoint(entry.id)}
                      title={isHu ? "Törlés" : "Delete"}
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
                  ? isHu
                    ? "Kevesebb megjelenítése"
                    : "Show less"
                  : isHu
                    ? `Összes (${profileHistory.length}) verzió mutatása`
                    : `Show all (${profileHistory.length})`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
