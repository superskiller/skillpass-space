import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  Clock,
  Database,
  FolderLock,
  HardDrive,
  Laptop,
  Lock,
  Monitor,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Usb,
  Wifi,
  X,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { FilePaneMeshDevice } from "./FilePane";

interface MachinePickerModalProps {
  open: boolean;
  side: "left" | "right";
  currentUri: string;
  machines: FilePaneMeshDevice[];
  refreshing?: boolean;
  onRefresh?: () => void;
  onSelectDrive: (uri: string) => void;
  onOpenRolePass?: () => void;
  onOpenMonitorPass?: () => void;
  onClose: () => void;
}

type FilterMode = "all" | "online" | "self_id" | "rolepass";

function fmtSizeShort(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function osIcon(os?: string) {
  const s = (os || "").toLowerCase();
  if (s.includes("android") || s.includes("ios")) return <Smartphone size={16} />;
  if (s.includes("linux")) return <Server size={16} />;
  if (s.includes("win")) return <Monitor size={16} />;
  return <Laptop size={16} />;
}

export const MachinePickerModal: React.FC<MachinePickerModalProps> = ({
  open,
  side,
  currentUri,
  machines,
  refreshing = false,
  onRefresh,
  onSelectDrive,
  onOpenRolePass,
  onOpenMonitorPass,
  onClose,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return machines.filter((m) => {
      if (filter === "online" && !m.online) return false;
      if (
        filter === "self_id" &&
        !m.isSelf &&
        m.accessKind &&
        m.accessKind !== "same_skillpass_id"
      ) {
        return false;
      }
      if (filter === "rolepass" && m.accessKind !== "rolepass_grant") {
        return false;
      }
      if (!q) return true;
      const inName =
        m.name.toLowerCase().includes(q) ||
        (m.hostname || "").toLowerCase().includes(q) ||
        (m.os || "").toLowerCase().includes(q);
      const inDrives = m.drives.some(
        (d) =>
          d.label.toLowerCase().includes(q) ||
          d.uri.toLowerCase().includes(q)
      );
      return inName || inDrives;
    });
  }, [machines, query, filter]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const sideLabel =
    side === "left" ? tr("Bal panel", "Left pane") : tr("Jobb panel", "Right pane");

  const connLabel = (m: FilePaneMeshDevice) => {
    if (m.isSelf) return tr("Helyi gép", "This machine");
    if (!m.online) return tr("Offline", "Offline");
    const kind =
      m.connectionKind === "lan"
        ? tr("LAN közvetlen", "LAN Direct")
        : m.connectionKind === "relay"
          ? tr("Titkosított Relay", "Encrypted Relay")
          : tr("WAN P2P", "WAN P2P");
    return m.rttMs != null ? `${kind} · ${m.rttMs} ms` : kind;
  };

  const modalNode = (
    <div
      className="modal-backdrop mpick-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={tr("Gépek és meghajtók kiválasztása", "Select Machine & Drive")}
      onClick={onClose}
    >
      <div
        className="modal-card mpick-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mpick-head">
          <div style={{ minWidth: 0 }}>
            <h3 className="mpick-title">
              <Laptop size={18} />
              <span>{tr("Gépek és meghajtók", "Machines & Drives")}</span>
              <span className="pill-badge">{sideLabel}</span>
            </h3>
            <p className="muted-sm" style={{ margin: "2px 0 0" }}>
              {tr(
                "Kvantumtitkosított (SP-PQT2: ML-KEM-768 + X25519 + LZ4 + FastCDC) P2P alagút és tartalom-alapú delta másolás.",
                "Quantum-encrypted (SP-PQT2: ML-KEM-768 + X25519 + LZ4 + FastCDC) P2P tunnel with content-defined delta copy."
              )}
            </p>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {onRefresh && (
              <button
                type="button"
                className="btn-sm"
                onClick={onRefresh}
                disabled={refreshing}
                title={tr("Gépek és jogok frissítése", "Refresh machines & permissions")}
              >
                <RefreshCw size={13} className={refreshing ? "spin" : ""} />
                <span>{tr("Frissítés", "Refresh")}</span>
              </button>
            )}
            <button
              type="button"
              className="btn-sm"
              onClick={onClose}
              aria-label={tr("Bezárás", "Close")}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="mpick-toolbar">
          <div className="mpick-search">
            <Search size={14} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("Keresés gépnévre, OS-re vagy meghajtóra…", "Search machine, OS or drive…")}
              autoFocus
            />
          </div>
          <div className="mpick-tabs">
            {(
              [
                ["all", tr("Mind", "All")],
                ["online", tr("Online", "Online")],
                ["self_id", tr("Saját ID", "My ID")],
                ["rolepass", tr("RolePass", "RolePass")],
              ] as [FilterMode, string][]
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                className={`btn-xs ${filter === id ? "primary" : ""}`}
                onClick={() => setFilter(id)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="mpick-body">
          {filtered.length === 0 ? (
            <div className="mpick-empty muted-sm">
              {tr(
                "Nincs a szűrésnek megfelelő elérhető gép. Ellenőrizd a MonitorPass kapcsolatot vagy a RolePass jogosultságokat.",
                "No matching machines found. Check MonitorPass connectivity or RolePass grants."
              )}
            </div>
          ) : (
            filtered.map((m) => (
              <div
                key={m.key}
                className={`mpick-card ${m.online ? "is-online" : "is-offline"}`}
              >
                <div className="mpick-card-head">
                  <div className="mpick-card-id">
                    <span className={`mpick-os-ico ${m.online ? "online" : ""}`}>
                      {osIcon(m.os)}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div className="mpick-name-row">
                        <span className={`rdot ${m.online ? "green" : "red"}`} />
                        <strong className="truncate">{m.name}</strong>
                        {m.isSelf ? (
                          <span className="pill-badge ok">{tr("Helyi", "Local")}</span>
                        ) : m.accessKind === "rolepass_grant" ? (
                          <span className="pill-badge primary">
                            <FolderLock size={10} /> {tr("RolePass", "RolePass")}
                          </span>
                        ) : (
                          <span className="pill-badge ok">
                            <ShieldCheck size={10} /> {tr("SkillPass.ID", "SkillPass.ID")}
                          </span>
                        )}
                      </div>
                      <div className="muted-sm mpick-sub-row">
                        <span>{m.os || "—"}</span>
                        <span>·</span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                          {!m.isSelf && m.online && <Wifi size={10} />}
                          {connLabel(m)}
                        </span>
                        {!m.isSelf && m.online && (
                          <>
                            <span>·</span>
                            <span className="pq-chip">
                              <Lock size={9} /> {tr("PQ ML-KEM-768", "PQ ML-KEM-768")}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mpick-drives">
                  {m.drives.length === 0 ? (
                    <div className="muted-sm" style={{ padding: "4px 6px" }}>
                      {m.online
                        ? tr("Nincs megosztott meghajtó vagy mappa.", "No shared drives or folders.")
                        : tr("A gép offline — katalógus vagy későbbi csatlakozás után elérhető.", "Machine is offline.")}
                    </div>
                  ) : (
                    m.drives.map((d) => {
                      const active = currentUri.startsWith(d.uri);
                      const usedPct =
                        d.totalBytes && d.freeBytes != null && d.totalBytes > 0
                          ? Math.min(100, Math.max(0, Math.round(((d.totalBytes - d.freeBytes) / d.totalBytes) * 100)))
                          : null;
                      const actions = d.allowedActions ?? [];
                      const canWrite = m.isSelf || actions.includes("write") || actions.includes("*");
                      const canRead = m.isSelf || actions.includes("read") || actions.includes("*");
                      const isPeer = d.uri.startsWith("peer://");
                      return (
                        <button
                          key={`${m.key}-${d.id}`}
                          type="button"
                          className={`mpick-drive-row ${active ? "active" : ""}`}
                          onClick={() => {
                            onSelectDrive(d.uri);
                            onClose();
                          }}
                          title={d.uri}
                        >
                          <div className="mpick-drive-main">
                            {d.uri.startsWith("catalog://") ? (
                              <Database size={14} />
                            ) : d.isFolderGrant ? (
                              <FolderLock size={14} />
                            ) : d.isRemovable ? (
                              <Usb size={14} />
                            ) : (
                              <HardDrive size={14} />
                            )}
                            <span className="truncate mpick-drive-label">{d.label}</span>
                            {isPeer && (
                              <span className="pill-badge pq-chip" style={{ fontSize: 9.5 }}>
                                <Lock size={9} /> {"PQ"}
                              </span>
                            )}
                            {d.isFolderGrant && (
                              <span className="pill-badge" style={{ fontSize: 9.5 }}>
                                {tr("Mappa", "Folder")}
                              </span>
                            )}
                            {canWrite ? (
                              <span className="pill-badge ok" style={{ fontSize: 9.5 }}>
                                {tr("Írás/Olvasás", "Read/Write")}
                              </span>
                            ) : canRead ? (
                              <span className="pill-badge" style={{ fontSize: 9.5 }}>
                                {tr("Csak olvasás", "Read-only")}
                              </span>
                            ) : null}
                            {d.expiresAtMs && d.expiresAtMs > 0 ? (
                              <span className="pill-badge warn" style={{ fontSize: 9.5 }}>
                                <Clock size={9} />{" "}
                                {trf("Lejár: {0}", "Expires: {0}", [
                                  new Date(d.expiresAtMs).toLocaleDateString(bcp47),
                                ])}
                              </span>
                            ) : null}
                          </div>
                          <div className="mpick-drive-cap">
                            {usedPct != null && (
                              <span className="mpick-bar">
                                <span style={{ width: `${usedPct}%` }} />
                              </span>
                            )}
                            <span className="muted-sm mono-num">
                              {d.totalBytes && d.freeBytes != null
                                ? `${fmtSizeShort(d.freeBytes)} ${tr("szabad", "free")}`
                                : d.isOnline
                                  ? tr("Online", "Online")
                                  : tr("Katalógus", "Catalog")}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="mpick-foot">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {onOpenRolePass && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenRolePass();
                }}
              >
                <ShieldCheck size={12} /> {tr("Jogosultságok (RolePass)", "Permissions (RolePass)")}
              </button>
            )}
            {onOpenMonitorPass && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  onClose();
                  onOpenMonitorPass();
                }}
              >
                <Activity size={12} /> {tr("Gépek (MonitorPass)", "Machines (MonitorPass)")}
              </button>
            )}
          </div>
          <button type="button" className="btn-sm" onClick={onClose}>
            {tr("Bezárás", "Close")}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modalNode, document.body)
    : modalNode;
};
