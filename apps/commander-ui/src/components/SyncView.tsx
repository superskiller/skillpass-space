import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  HardDrive,
  KeyRound,
  Laptop,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Tag,
  Trash2,
  User,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { DeviceDirectoryDto, SyncDashboardDto, SyncFolderDto } from "../types/api";
import { fmtBytes } from "./FilePane";
import { FolderPickerModal, normalizeToLocalUri } from "./FolderPickerModal";

interface SyncViewProps {
  onOpenInCommander: (localUri: string) => void;
  onOpenDrivePass?: (deviceKey?: string) => void;
  isPopout?: boolean;
}

type SyncTab = "overview" | "folders" | "files" | "trash" | "settings";
type FileFilter = "all" | "synced" | "pending" | "local";

function toLocalUri(fsPath: string): string {
  const norm = fsPath.replace(/\\/g, "/");
  return norm.startsWith("/") ? `local://${norm}` : `local:///${norm}`;
}

export const SyncView: React.FC<SyncViewProps> = ({
  onOpenInCommander,
  onOpenDrivePass,
}) => {
  const { lang, t, tr } = useI18n();
  const [data, setData] = useState<SyncDashboardDto | null>(null);
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>([]);
  const [tab, setTab] = useState<SyncTab>("overview");
  const [syncPickerOpen, setSyncPickerOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Sync key state
  const [showKey, setShowKey] = useState(false);
  const [editingKey, setEditingKey] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [copiedKey, setCopiedKey] = useState(false);

  // Folders state
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderMode, setNewFolderMode] = useState<"shared_all" | "local_only" | "selected_peers">("shared_all");
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  // Files state
  const [fileFilter, setFileFilter] = useState<FileFilter>("all");
  const [fileQuery, setFileQuery] = useState("");

  // Settings form state
  const [syncDirDraft, setSyncDirDraft] = useState("");
  const [deviceNameDraft, setDeviceNameDraft] = useState("");
  const [intervalDraft, setIntervalDraft] = useState(15);
  const [settingsDirty, setSettingsDirty] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      const [next, devs] = await Promise.all([
        api.syncDashboard(),
        api.listDevices().catch(() => []),
      ]);
      setData(next);
      setDevices(devs);
      setErrMsg(next.last_error ?? null);
      if (!settingsDirty) {
        setSyncDirDraft(next.sync_dir);
        setDeviceNameDraft(next.device_name);
        setIntervalDraft(next.sync_interval_secs || 15);
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [settingsDirty]);

  const resolvePeerDevice = useCallback(
    (peerId?: string, rawName?: string): DeviceDirectoryDto | undefined => {
      if (peerId) {
        const byPeer = devices.find((d) => d.peer_id && d.peer_id === peerId);
        if (byPeer) return byPeer;
      }
      const clean = (rawName || "").trim().toLowerCase();
      if (!clean) return undefined;
      return devices.find(
        (d) =>
          d.device_name.trim().toLowerCase() === clean ||
          d.id.trim().toLowerCase() === clean
      );
    },
    [devices]
  );

  const localDeviceRecord = useMemo(
    () => resolvePeerDevice(data?.status.endpoint_id, data?.device_name),
    [data?.device_name, data?.status.endpoint_id, resolvePeerDevice]
  );

  useEffect(() => {
    loadDashboard();
    const id = window.setInterval(loadDashboard, 2500);
    return () => window.clearInterval(id);
  }, [loadDashboard]);

  const runAction = async (label: string, fn: () => Promise<unknown>) => {
    setBusyMsg(label);
    setErrMsg(null);
    try {
      await fn();
      await loadDashboard();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyMsg(null);
    }
  };

  const onlinePeers = useMemo(
    () => (data?.peers ?? []).filter((p) => p.online).length,
    [data]
  );

  const filteredFiles = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return (data?.files ?? []).filter((f) => {
      if (q && !f.path.toLowerCase().includes(q)) return false;
      if (fileFilter === "local") return f.local_only;
      if (fileFilter === "synced") return !f.local_only && f.synced_peers >= f.total_peers;
      if (fileFilter === "pending") return !f.local_only && f.synced_peers < f.total_peers;
      return true;
    });
  }, [data, fileFilter, fileQuery]);

  const renderFolderVisibility = (folder: SyncFolderDto) => {
    const peers = data?.peers ?? [];
    const curMode = folder.visibility.mode;
    const allowedSet = new Set(
      folder.visibility.mode === "selected_peers" ? folder.visibility.allowed_peers : []
    );
    const roSet = new Set(
      folder.visibility.mode === "selected_peers" ? folder.visibility.read_only_peers : []
    );

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select
            className="lang-select"
            value={curMode}
            onChange={(e) => {
              const mode = e.target.value;
              const defaultPeers =
                mode === "selected_peers"
                  ? allowedSet.size > 0
                    ? Array.from(allowedSet)
                    : peers.map((p) => p.endpoint_id)
                  : [];
              runAction(tr("Mentés…", "Saving…"), () =>
                api.syncSetPermission({
                  folder: folder.name,
                  mode,
                  allowed_peers: defaultPeers,
                  read_only_peers: Array.from(roSet),
                })
              );
            }}
          >
            <option value="shared_all">{t("sync.vis.shared_all")}</option>
            <option value="local_only">{t("sync.vis.local_only")}</option>
            <option value="selected_peers">{t("sync.vis.selected_peers")}</option>
          </select>

          <button
            className="btn-sm"
            onClick={() => {
              if (!data?.sync_dir) return;
              onOpenInCommander(toLocalUri(`${data.sync_dir}/${folder.name}`));
            }}
          >
            <FolderOpen size={12} />
            <span>{t("sync.open_commander")}</span>
          </button>

          {renamingFolder === folder.name ? (
            <form
              style={{ display: "flex", gap: 4, alignItems: "center" }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!renameDraft.trim()) return;
                runAction(tr("Átnevezés…", "Renaming…"), async () => {
                  await api.syncRenameFolder(folder.name, renameDraft.trim());
                  setRenamingFolder(null);
                });
              }}
            >
              <input
                className="filter-input"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                autoFocus
              />
              <button className="btn-sm primary" type="submit">
                OK
              </button>
              <button
                className="btn-sm"
                type="button"
                onClick={() => setRenamingFolder(null)}
              >
                ×
              </button>
            </form>
          ) : (
            <button
              className="btn-sm"
              onClick={() => {
                setRenamingFolder(folder.name);
                setRenameDraft(folder.name);
              }}
            >
              {lang === "hu" ? "Átnevezés" : "Rename"}
            </button>
          )}
        </div>

        {curMode === "selected_peers" && peers.length > 0 && (
          <div className="sync-peer-checks">
            {peers.map((peer) => {
              const checked = allowedSet.has(peer.endpoint_id);
              const isRo = roSet.has(peer.endpoint_id);
              const dev = resolvePeerDevice(peer.endpoint_id, peer.device_name);
              const peerDisplayName = dev?.custom_name?.trim() || peer.device_name;
              return (
                <div key={peer.endpoint_id} className="perm-pill" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <label style={{ display: "inline-flex", gap: 4, alignItems: "center", cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const nextAllowed = new Set(allowedSet);
                        if (checked) nextAllowed.delete(peer.endpoint_id);
                        else nextAllowed.add(peer.endpoint_id);
                        runAction(tr("Engedély mentése…", "Saving permissions…"), () =>
                          api.syncSetPermission({
                            folder: folder.name,
                            mode: "selected_peers",
                            allowed_peers: Array.from(nextAllowed),
                            read_only_peers: Array.from(roSet),
                          })
                        );
                      }}
                    />
                    {dev?.color && (
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: dev.color,
                          display: "inline-block",
                        }}
                      />
                    )}
                    <span>{peerDisplayName}</span>
                  </label>
                  {checked && (
                    <label style={{ display: "inline-flex", gap: 3, alignItems: "center", opacity: 0.85, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={isRo}
                        onChange={() => {
                          const nextRo = new Set(roSet);
                          if (isRo) nextRo.delete(peer.endpoint_id);
                          else nextRo.add(peer.endpoint_id);
                          runAction(tr("Csak olvasható…", "Updating read-only…"), () =>
                            api.syncSetPermission({
                              folder: folder.name,
                              mode: "selected_peers",
                              allowed_peers: Array.from(allowedSet),
                              read_only_peers: Array.from(nextRo),
                            })
                          );
                        }}
                      />
                      <span>RO</span>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  if (loading && !data) {
    return (
      <div className="vault-workspace">
        <div className="pane-empty">{t("pane.loading")}</div>
      </div>
    );
  }

  const transferPct =
    data?.active_transfer && data.active_transfer.total_bytes > 0
      ? Math.min(
          100,
          Math.round(
            (data.active_transfer.bytes_done / data.active_transfer.total_bytes) * 100
          )
        )
      : 0;

  return (
    <div className="vault-workspace">
      <header className="vault-header">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <RefreshCw size={18} />
            <h2 style={{ margin: 0 }}>{t("sync.title")}</h2>
            <span className={`pill-badge ${data?.status.paused ? "warn" : ""}`}>
              {data?.status.state_label || "—"}
            </span>
            <span className="pill-badge muted">
              {data?.engine_mode === "bridged_v056"
                ? t("sync.mode.bridged")
                : t("sync.mode.embedded")}
            </span>
          </div>
          <p className="dict-ref" style={{ margin: "4px 0 0" }}>
            {t("sync.subtitle")} ·{" "}
            <strong>
              {localDeviceRecord?.custom_name?.trim() || data?.device_name || tr("Ez a gép", "This Device")}
            </strong>{" "}
            · Endpoint: <code>{data?.status.endpoint_id || "—"}</code>
          </p>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {data?.engine_mode === "bridged_v056" && (
            <button
              className="btn-sm"
              onClick={() => runAction(tr("Átváltás…", "Switching…"), () => api.syncReload())}
            >
              <RefreshCw size={13} />
              <span>{t("sync.mode.switch_embedded")}</span>
            </button>
          )}
          {onOpenDrivePass && (
            <button
              className="btn-sm"
              onClick={() => onOpenDrivePass(localDeviceRecord?.id || "__local__")}
              title={lang === "hu" ? "Gép nevének & színének szerkesztése DrivePass-ban" : "Edit machine in DrivePass"}
            >
              <HardDrive size={13} />
              <span>{lang === "hu" ? "DrivePass gépek" : "DrivePass Machines"}</span>
            </button>
          )}
          <button
            className="btn-sm primary"
            onClick={() => runAction(tr("Szinkron…", "Syncing…"), () => api.syncNow())}
          >
            <RefreshCw size={13} />
            <span>{t("sync.now")}</span>
          </button>
          <button
            className="btn-sm"
            onClick={() => runAction(tr("Állapot…", "Updating…"), () => api.syncTogglePause())}
          >
            {data?.status.paused ? <Play size={13} /> : <Pause size={13} />}
            <span>{data?.status.paused ? t("sync.resume") : t("sync.pause")}</span>
          </button>
          {data?.sync_dir && (
            <button
              className="btn-sm"
              onClick={() => onOpenInCommander(toLocalUri(data.sync_dir))}
            >
              <FolderOpen size={13} />
              <span>{t("sync.open_commander")}</span>
            </button>
          )}
        </div>
      </header>

      {(errMsg || busyMsg) && (
        <div className={errMsg ? "viewer-warn" : "dict-status"}>
          {errMsg || busyMsg}
        </div>
      )}

      {data?.active_transfer && (
        <div className="sync-progress-wrap">
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
            <strong>
              {data.active_transfer.direction === "push"
                ? tr("↑ Küldés", "↑ Push")
                : tr("↓ Fogadás", "↓ Pull")}
              :{" "}
              {data.active_transfer.file_path} ({data.active_transfer.peer_name})
            </strong>
            <span>
              {fmtBytes(data.active_transfer.bytes_done)} /{" "}
              {fmtBytes(data.active_transfer.total_bytes)} ·{" "}
              {fmtBytes(data.active_transfer.speed_bps)}/s ({transferPct}%)
            </span>
          </div>
          <div className="sync-progress-track">
            <div className="sync-progress-fill" style={{ width: `${transferPct}%` }} />
          </div>
        </div>
      )}

      <div className="vault-kpi-grid">
        <div className="vault-kpi-card">
          <strong>
            {onlinePeers} / {data?.peers.length ?? 0}
          </strong>
          <span>{lang === "hu" ? "Online / Ismert gép" : "Online / Known Peers"}</span>
        </div>
        <div className="vault-kpi-card">
          <strong>{data?.folders.length ?? 0}</strong>
          <span>{lang === "hu" ? "Szinkronizált mappa" : "Synced Folders"}</span>
        </div>
        <div className="vault-kpi-card">
          <strong>{data?.files.length ?? 0}</strong>
          <span>{lang === "hu" ? "Követett fájl" : "Tracked Files"}</span>
        </div>
        <div className="vault-kpi-card">
          <strong>{data?.status.last_sync || "—"}</strong>
          <span>{lang === "hu" ? "Utolsó szinkron" : "Last Sync"}</span>
        </div>
      </div>

      {/* Sync Key Bar */}
      <div className="sync-key-bar">
        <KeyRound size={15} />
        <strong>{lang === "hu" ? "P2P Kulcs:" : "Sync Key:"}</strong>
        <code style={{ flex: 1 }}>
          {showKey
            ? data?.key || "—"
            : data?.key
              ? `${data.key.slice(0, 7)}••••••••••••${data.key.slice(-4)}`
              : "—"}
        </code>
        <button className="btn-sm" onClick={() => setShowKey((s) => !s)}>
          {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
        <button
          className="btn-sm"
          onClick={() => {
            if (!data?.key) return;
            navigator.clipboard?.writeText(data.key);
            setCopiedKey(true);
            window.setTimeout(() => setCopiedKey(false), 1800);
          }}
        >
          {copiedKey ? <Check size={13} /> : <Copy size={13} />}
          <span>{t("sync.copy_key")}</span>
        </button>
        <button className="btn-sm" onClick={() => setEditingKey((e) => !e)}>
          <span>{t("sync.set_key")}</span>
        </button>
        <button
          className="btn-sm"
          onClick={() =>
            runAction(tr("Új kulcs generálása…", "Generating new key…"), () =>
              api.syncSetKey({ generate: true })
            )
          }
        >
          <span>{t("sync.gen_key")}</span>
        </button>
      </div>

      {editingKey && (
        <form
          className="dict-add-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!keyInput.trim()) return;
            runAction(tr("Kulcs mentése…", "Saving key…"), async () => {
              await api.syncSetKey({ key: keyInput.trim(), generate: false });
              setEditingKey(false);
              setKeyInput("");
            });
          }}
        >
          <input
            className="path-input"
            placeholder="FP-XXXX-XXXX-XXXX-XXXX-XXXX"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            autoFocus
          />
          <button className="btn-sm primary" type="submit">
            {lang === "hu" ? "Mentés és újracsatlakozás" : "Save & Reconnect"}
          </button>
        </form>
      )}

      <div className="settings-tabs">
        {(
          [
            ["overview", t("sync.tab.overview")],
            ["folders", `${t("sync.tab.folders")} (${data?.folders.length ?? 0})`],
            ["files", `${t("sync.tab.files")} (${data?.files.length ?? 0})`],
            ["trash", `${t("sync.tab.trash")} (${data?.trash.length ?? 0})`],
            ["settings", t("sync.tab.settings")],
          ] as [SyncTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            className={tab === id ? "active" : ""}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="vault-body">
        {tab === "overview" && (
          <div className="vault-list">
            {(data?.peers ?? []).length === 0 ? (
              <div className="pane-empty">
                {lang === "hu"
                  ? "Még nincs társgép. Másold át a fenti FilePass kulcsot a másik gépedre!"
                  : "No peer devices yet. Copy the FilePass key above to your other machine!"}
              </div>
            ) : (
              data!.peers.map((peer) => {
                const dev = resolvePeerDevice(peer.endpoint_id, peer.device_name);
                const displayName = dev?.custom_name?.trim() || peer.device_name;
                const accent = dev?.color || (peer.online ? "#2563EB" : "#64748B");
                return (
                  <div
                    key={peer.endpoint_id}
                    className="ws-card"
                    style={{ borderLeft: `4px solid ${accent}` }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", width: "100%" }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span className={`rdot ${peer.online ? "green" : "red"}`} />
                          <Laptop size={14} color={accent} />
                          <strong>{displayName}</strong>
                          {dev?.custom_name && dev.custom_name !== peer.device_name && (
                            <span className="muted-sm">({peer.device_name})</span>
                          )}
                          <code className="dict-ref">{peer.short_id}</code>
                        </div>
                        {(dev?.group_name ||
                          dev?.physical_location ||
                          dev?.owner_name ||
                          dev?.description ||
                          dev?.notes) && (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5, alignItems: "center" }}>
                            {dev?.group_name && (
                              <span className="pill-badge">
                                <Tag size={10} /> {dev.group_name}
                              </span>
                            )}
                            {dev?.physical_location && (
                              <span className="pill-badge">
                                <MapPin size={10} /> {dev.physical_location}
                              </span>
                            )}
                            {dev?.owner_name && (
                              <span className="pill-badge">
                                <User size={10} /> {dev.owner_name}
                              </span>
                            )}
                            {(dev?.description || dev?.notes) && (
                              <span className="muted-sm">{dev.description || dev.notes}</span>
                            )}
                          </div>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="pill-badge muted">{peer.connection_kind}</span>
                        <span className="pill-badge muted">{peer.file_count} {tr("fájl", "files")}</span>
                        {onOpenDrivePass && (
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() =>
                              onOpenDrivePass(dev?.id || peer.endpoint_id || peer.device_name)
                            }
                            title={
                              lang === "hu"
                                ? "Gép adatainak szerkesztése és meghajtóinak megnyitása DrivePass-ban"
                                : "Open & edit machine in DrivePass"
                            }
                          >
                            <HardDrive size={11} />{" "}
                            {lang === "hu" ? "DrivePass részletek" : "DrivePass Details"}{" "}
                            <ArrowUpRight size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === "folders" && (
          <>
            <form
              className="ws-card"
              style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!newFolderName.trim()) return;
                runAction(tr("Mappa létrehozása…", "Creating folder…"), async () => {
                  await api.syncCreateFolder({
                    name: newFolderName.trim(),
                    mode: newFolderMode,
                    allowed_peers: [],
                  });
                  setNewFolderName("");
                });
              }}
            >
              <FolderPlus size={15} />
              <input
                className="filter-input"
                style={{ minWidth: 200 }}
                placeholder={lang === "hu" ? "Új mappa neve…" : "New folder name…"}
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
              />
              <select
                className="lang-select"
                value={newFolderMode}
                onChange={(e) => setNewFolderMode(e.target.value as any)}
              >
                <option value="shared_all">{t("sync.vis.shared_all")}</option>
                <option value="local_only">{t("sync.vis.local_only")}</option>
              </select>
              <button className="btn-sm primary" type="submit">
                {lang === "hu" ? "Létrehozás" : "Create"}
              </button>
            </form>

            <div className="vault-list">
              {(data?.folders ?? []).length === 0 ? (
                <div className="pane-empty">
                  {lang === "hu"
                    ? "Még nincsenek mappák a szinkron mappában."
                    : "No folders yet in sync directory."}
                </div>
              ) : (
                data!.folders.map((folder) => (
                  <div key={folder.name} className="ws-card">
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <Shield size={14} />
                        <strong>{folder.name}</strong>
                        <span className="pill-badge muted">
                          {folder.file_count} {tr("fájl", "files")} · {fmtBytes(folder.total_bytes)}
                        </span>
                      </div>
                      {folder.visible_on_peers.length > 0 && (
                        <span className="dict-ref">
                          {folder.visible_on_peers.join(", ")}
                        </span>
                      )}
                    </div>
                    {renderFolderVisibility(folder)}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "files" && (
          <>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              {(["all", "synced", "pending", "local"] as FileFilter[]).map((flt) => (
                <button
                  key={flt}
                  className={`btn-sm ${fileFilter === flt ? "primary" : ""}`}
                  onClick={() => setFileFilter(flt)}
                >
                  {flt === "all"
                    ? tr("Összes", "All")
                    : flt === "synced"
                      ? tr("Szinkronizált", "Synced")
                      : flt === "pending"
                        ? tr("Függőben", "Pending")
                        : tr("Csak helyi", "Local only")}
                </button>
              ))}
              <input
                type="search"
                className="filter-input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder={t("pane.filter")}
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
              />
            </div>

            <div className="sync-table-wrap">
              <table className="sync-table">
                <thead>
                  <tr>
                    <th>{t("pane.col.name")}</th>
                    <th>{t("pane.col.size")}</th>
                    <th>{t("pane.col.status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFiles.slice(0, 200).map((f) => (
                    <tr key={f.path}>
                      <td><code>{f.path}</code></td>
                      <td>{fmtBytes(f.size)}</td>
                      <td>
                        {f.local_only ? (
                          <span className="pill-badge muted">{t("sync.vis.local_only")}</span>
                        ) : (
                          <span
                            className={`pill-badge ${
                              f.synced_peers >= f.total_peers ? "" : "warn"
                            }`}
                          >
                            {f.synced_peers}/{f.total_peers} peer
                            {f.missing_peers.length > 0
                              ? ` (${tr("hiányzik:", "missing:")} ${f.missing_peers.join(", ")})`
                              : ""}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "trash" && (
          <div className="vault-list">
            {(data?.trash ?? []).length === 0 ? (
              <div className="pane-empty">
                <Trash2 size={16} />{" "}
                {lang === "hu" ? "A szinkron kuka üres." : "Sync trash is empty."}
              </div>
            ) : (
              data!.trash.map((item) => (
                <div
                  key={item.id}
                  className="ws-card"
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
                >
                  <div>
                    <strong>{item.rel_path}</strong>
                    <div className="dict-ref">
                      {item.stamp} · {fmtBytes(item.size)}
                    </div>
                  </div>
                  <button
                    className="btn-sm primary"
                    onClick={() =>
                      runAction(tr("Visszaállítás…", "Restoring…"), () =>
                        api.syncRestoreTrash(item.stamp, item.rel_path)
                      )
                    }
                  >
                    <RotateCcw size={13} />
                    <span>{lang === "hu" ? "Visszaállítás" : "Restore"}</span>
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "settings" && (
          <form
            className="faq-card"
            onSubmit={(e) => {
              e.preventDefault();
              runAction(tr("Beállítások mentése…", "Saving settings…"), async () => {
                await api.syncUpdateSettings({
                  sync_dir: syncDirDraft,
                  device_name: deviceNameDraft,
                  sync_interval_secs: Number(intervalDraft) || 15,
                });
                setSettingsDirty(false);
              });
            }}
          >
            {data?.engine_mode === "bridged_v056" && (
              <div className="viewer-warn" style={{ marginBottom: 8 }}>
                {lang === "hu"
                  ? "v0.5.6 híd módban a szinkron mappa és eszköz beállítások csak a régi folyamat leállítása és beágyazott motorra váltás után módosíthatók."
                  : "In v0.5.6 bridge mode, stop the legacy process and switch to the embedded engine to edit directory & device settings."}
              </div>
            )}
            <label className="modal-field">
              <span>{lang === "hu" ? "Szinkronizált mappa (FILEPASS_SYNC_DIR)" : "Sync directory"}</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  className="path-input"
                  style={{ flex: 1 }}
                  value={syncDirDraft}
                  disabled={data?.engine_mode === "bridged_v056"}
                  onChange={(e) => {
                    setSettingsDirty(true);
                    setSyncDirDraft(e.target.value);
                  }}
                />
                <button
                  type="button"
                  className="btn-sm"
                  disabled={data?.engine_mode === "bridged_v056"}
                  onClick={() => setSyncPickerOpen(true)}
                >
                  <FolderOpen size={13} /> {t("picker.browse")}
                </button>
              </div>
            </label>
            <label className="modal-field">
              <span>{lang === "hu" ? "Eszköz neve (FILEPASS_DEVICE_NAME)" : "Device name"}</span>
              <input
                className="path-input"
                value={deviceNameDraft}
                disabled={data?.engine_mode === "bridged_v056"}
                onChange={(e) => {
                  setSettingsDirty(true);
                  setDeviceNameDraft(e.target.value);
                }}
              />
            </label>
            <label className="modal-field">
              <span>{lang === "hu" ? "Szinkronizálási ciklus (mp)" : "Sync interval (secs)"}</span>
              <input
                type="number"
                min={3}
                className="path-input"
                value={intervalDraft}
                disabled={data?.engine_mode === "bridged_v056"}
                onChange={(e) => {
                  setSettingsDirty(true);
                  setIntervalDraft(Number(e.target.value));
                }}
              />
            </label>
            <button
              className="btn-sm primary"
              type="submit"
              disabled={data?.engine_mode === "bridged_v056"}
            >
              <Save size={13} />
              <span>{lang === "hu" ? "Mentés és motor újraindítása" : "Save & Reload Sync Engine"}</span>
            </button>
          </form>
        )}
      </div>
      {syncPickerOpen && (
        <FolderPickerModal
          returnFormat="path"
          initialUri={syncDirDraft ? normalizeToLocalUri(syncDirDraft) : "local:///"}
          onSelect={(path) => {
            setSyncDirDraft(path);
            setSettingsDirty(true);
          }}
          onClose={() => setSyncPickerOpen(false)}
        />
      )}
    </div>
  );
};
