import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  Cpu,
  Edit3,
  History,
  KeyRound,
  Laptop,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AppIconBadge } from "../utils/appIcons";
import type {
  RoleChannelPermsDto,
  RoleDefinitionDto,
  RoleAssignmentDto,
  RoleHistoryEntryDto,
  MonitorSnapshotDto,
  UpsertRoleReq,
} from "../types/api";

interface RolePassViewProps {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
  onCreateRoleWorkspace?: (
    name: string,
    allowedModules: string[],
    allowedWidgets: string[]
  ) => Promise<void>;
}

type RoleTab = "matrix" | "assignments" | "workspaces" | "history";


const SUBJECT_TYPES: Array<{ id: string; hu: string; en: string }> = [
  { id: "owner_company", hu: "Tulajdonos cég", en: "Owner Company" },
  { id: "owner_user", hu: "Tulajdonos személy", en: "Owner User" },
  { id: "user", hu: "Felhasználó", en: "User" },
  { id: "workspace", hu: "Munkatér", en: "Workspace" },
  { id: "employee", hu: "Munkavállaló", en: "Employee" },
  { id: "supplier", hu: "Beszállító / Alvállalkozó", en: "Supplier / Contractor" },
  { id: "client", hu: "Ügyfél", en: "Client" },
  { id: "ai_agent", hu: "AI Agent", en: "AI Agent" },
];

const MACHINE_ACCESS_LEVELS: Array<{ id: string; hu: string; en: string }> = [
  { id: "full_remote", hu: "Egész gépet lát & módosít bárhol", en: "Full Machine View & Edit Anywhere" },
  { id: "full_lan_only", hu: "Egész gépet lát & módosít csak helyi LAN-on", en: "Full View & Edit on Local LAN Only" },
  { id: "read_all", hu: "Csak olvas minden adatot", en: "Read All Data Only" },
  { id: "presence_only", hu: "Csak a gép jelenlétét látja", en: "Machine Presence Only" },
  { id: "hidden", hu: "A gépet sem látja", en: "Hidden from Machine" },
];

const STORAGE_SCOPE_KINDS: Array<{ id: string; hu: string; en: string }> = [
  { id: "all_drives", hu: "Összes meghajtó", en: "All Drives" },
  { id: "specific_drives", hu: "Kiválasztott meghajtó(k)", en: "Specific Drive(s)" },
  { id: "single_folder", hu: "Csak egy adott mappa", en: "Single Folder" },
  { id: "multi_folder", hu: "Több kijelölt mappa", en: "Multiple Folders" },
  { id: "single_file", hu: "Csak egy adott fájl", en: "Single File" },
  { id: "multi_file", hu: "Kijelölt fájlok", en: "Multiple Files" },
  { id: "none", hu: "Nincs fájlelérés", en: "No Storage Access" },
];

const AVAILABLE_MODULES: Array<{ id: string; label: string }> = [
  { id: "filepass", label: "FilePass" },
  { id: "copypass", label: "CopyPass" },
  { id: "projectpass", label: "ProjectPass" },
  { id: "signpass", label: "SignPass" },
  { id: "notespass", label: "NotesPass" },
  { id: "recordpass", label: "RecordPass" },
  { id: "livepass", label: "LivePass" },
  { id: "talkpass", label: "TalkPass" },
  { id: "drives", label: "DrivePass" },
  { id: "cloudpass", label: "CloudPass" },
  { id: "monitorpass", label: "MonitorPass" },
  { id: "connectpass", label: "ConnectPass" },
  { id: "rolepass", label: "RolePass" },
  { id: "contactspass", label: "ContactsPass" },
  { id: "organigrampass", label: "OrganigramPass" },
  { id: "brainpass", label: "BrainPass" },
  { id: "anonimpass", label: "AnonimPass" },
  { id: "mdpass", label: "MDPass" },
  { id: "cleanpass", label: "CleanPass" },
  { id: "govpass", label: "GovPass" },
  { id: "legalpass", label: "LegalPass" },
  { id: "isopass", label: "ISOPass" },
  { id: "nispass", label: "NISPass" },
  { id: "privacypass", label: "PrivacyPass" },
  { id: "queuepass", label: "QueuePass" },
  { id: "agentpass", label: "AgentPass" },
  { id: "modelpass", label: "ModellPass" },
  { id: "remotepass", label: "RemotePass" },
  { id: "sync", label: "P2P Sync" },
  { id: "vault", label: "PQ Vault" },
];

const AVAILABLE_WIDGETS: Array<{ id: string; hu: string; en: string }> = [
  { id: "storage-meter", hu: "Tárhely mérő", en: "Storage Meter" },
  { id: "sync-pulse", hu: "P2P Szinkron pulzus", en: "Sync Pulse" },
  { id: "blake3-quickcheck", hu: "SafeCopy BLAKE3 állapot", en: "SafeCopy BLAKE3 Status" },
];

const EMPTY_ROLE_REQ: UpsertRoleReq = {
  name: "",
  description: "",
  color: "#2563EB",
  subject_type: "employee",
  machine_access_level: "read_all",
  storage_scope_kind: "specific_drives",
  storage_targets: [],
  storage_actions: ["read"],
  ai_model_allowed: true,
  ai_allowed_models: [],
  ai_daily_token_limit: 50000,
  ai_monthly_token_limit: 1000000,
  channel_perms: { read: true, draft: true, reply: false, edit: false, delete: false },
  allowed_modules: ["filepass", "notespass", "projectpass", "talkpass"],
  allowed_widgets: ["storage-meter"],
};

function readCache(): { roles: RoleDefinitionDto[]; assignments: RoleAssignmentDto[] } | null {
  return readViewCache<{ roles: RoleDefinitionDto[]; assignments: RoleAssignmentDto[] }>("rolepass_v1");
}

export const RolePassView: React.FC<RolePassViewProps> = ({
  isMobile = false,
  onShowToast,
  onCreateRoleWorkspace,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const cached = useMemo(() => readCache(), []);
  const [tab, setTab] = useState<RoleTab>("matrix");
  const [roles, setRoles] = useState<RoleDefinitionDto[]>(cached?.roles ?? []);
  const [assignments, setAssignments] = useState<RoleAssignmentDto[]>(cached?.assignments ?? []);
  const [history, setHistory] = useState<RoleHistoryEntryDto[]>([]);
  const [snapshot, setSnapshot] = useState<MonitorSnapshotDto | null>(null);
  const [loading, setLoading] = useState(!cached);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Role modal / editor
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [roleDraft, setRoleDraft] = useState<UpsertRoleReq | null>(null);
  const [targetsText, setTargetsText] = useState("");
  const [savingRole, setSavingRole] = useState(false);

  // Assignment form
  const [asgnRoleId, setAsgnRoleId] = useState("");
  const [asgnSubjectType, setAsgnSubjectType] = useState("employee");
  const [asgnSubjectId, setAsgnSubjectId] = useState("");
  const [asgnSubjectLabel, setAsgnSubjectLabel] = useState("");
  const [asgnMachines, setAsgnMachines] = useState("");
  const [asgnDrivePaths, setAsgnDrivePaths] = useState("");
  const [asgnActions, setAsgnActions] = useState<string[]>(["list", "read", "write", "mkdir"]);
  const [asgnTtlHours, setAsgnTtlHours] = useState("0");
  const [savingAsgn, setSavingAsgn] = useState(false);

  // History filter
  const [historyQuery, setHistoryQuery] = useState("");

  const loadAll = useCallback(async () => {
    try {
      const [r, a, h, snap] = await Promise.all([
        api.listRoles(),
        api.listRoleAssignments(),
        api.getRoleHistory(150).catch(() => [] as RoleHistoryEntryDto[]),
        api.getMonitorSnapshot().catch(() => null),
      ]);
      setRoles(r);
      setAssignments(a);
      setHistory(h);
      if (snap) setSnapshot(snap);
      if (!asgnRoleId && r[0]) setAsgnRoleId(r[0].id);
      writeViewCache("rolepass_v1", { roles: r, assignments: a });
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [asgnRoleId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openNewRole = () => {
    setEditingRoleId(null);
    setRoleDraft({ ...EMPTY_ROLE_REQ });
    setTargetsText("");
  };

  const openEditRole = (r: RoleDefinitionDto) => {
    setEditingRoleId(r.id);
    setRoleDraft({
      name: r.name,
      description: r.description,
      color: r.color,
      subject_type: r.subject_type,
      machine_access_level: r.machine_access_level,
      storage_scope_kind: r.storage_scope_kind,
      storage_targets: r.storage_targets,
      storage_actions: r.storage_actions,
      ai_model_allowed: r.ai_model_allowed,
      ai_allowed_models: r.ai_allowed_models,
      ai_daily_token_limit: r.ai_daily_token_limit,
      ai_monthly_token_limit: r.ai_monthly_token_limit,
      channel_perms: r.channel_perms,
      allowed_modules: r.allowed_modules,
      allowed_widgets: r.allowed_widgets,
    });
    setTargetsText(r.storage_targets.join("\n"));
  };

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleDraft) return;
    setSavingRole(true);
    try {
      const targets = targetsText
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.saveRole({ ...roleDraft, storage_targets: targets }, editingRoleId ?? undefined);
      setRoleDraft(null);
      onShowToast?.(tr("Szerepkör elmentve", "Role saved"));
      await loadAll();
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (r: RoleDefinitionDto) => {
    try {
      await api.deleteRole(r.id);
      onShowToast?.(trf("Szerepkör törölve: {0}", "Role deleted: {0}", [r.name]));
      await loadAll();
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!asgnRoleId || !asgnSubjectId.trim()) return;
    setSavingAsgn(true);
    const ttlH = Number(asgnTtlHours) || 0;
    const expiresAtMs = ttlH > 0 ? Date.now() + ttlH * 3600 * 1000 : 0;
    try {
      await api.saveRoleAssignment({
        role_id: asgnRoleId,
        subject_type: asgnSubjectType,
        subject_id: asgnSubjectId.trim(),
        subject_label: asgnSubjectLabel.trim() || asgnSubjectId.trim(),
        machine_ids: asgnMachines
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        workspace_ids: [],
        channel_ids: [],
        drive_paths: asgnDrivePaths
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        actions_override: asgnActions,
        expires_at_ms: expiresAtMs,
      });
      setAsgnSubjectId("");
      setAsgnSubjectLabel("");
      setAsgnMachines("");
      setAsgnDrivePaths("");
      setAsgnTtlHours("0");
      onShowToast?.(tr("Hozzárendelés mentve", "Role assignment saved"));
      await loadAll();
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAsgn(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.who.toLowerCase().includes(q) ||
        h.what.toLowerCase().includes(q) ||
        h.where_host.toLowerCase().includes(q) ||
        h.target.toLowerCase().includes(q) ||
        h.how.toLowerCase().includes(q)
    );
  }, [history, historyQuery]);

  const toggleRoleWorkspaceModule = async (r: RoleDefinitionDto, modId: string) => {
    const exists = r.allowed_modules.includes(modId);
    const nextMods = exists
      ? r.allowed_modules.filter((m) => m !== modId)
      : [...r.allowed_modules, modId];
    await api.saveRole({ ...r, allowed_modules: nextMods }, r.id);
    await loadAll();
  };

  const toggleRoleWorkspaceWidget = async (r: RoleDefinitionDto, wid: string) => {
    const exists = r.allowed_widgets.includes(wid);
    const nextW = exists
      ? r.allowed_widgets.filter((w) => w !== wid)
      : [...r.allowed_widgets, wid];
    await api.saveRole({ ...r, allowed_widgets: nextW }, r.id);
    await loadAll();
  };

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* NotesPass-grade Header */}
      <div className="vault-header mp-header-notes-style">
        <div className="vault-title">
          <AppIconBadge appId="rolepass" size="lg" />
          <div style={{ minWidth: 0 }}>
            <h2>{"RolePass"}</h2>
            <p className="muted-sm">
              {tr(
                "4D jogosultsági mátrix · gép & tárhely korlátok · egyedi munkatér-sablonok · audit napló",
                "4D permission matrix · machine & storage scopes · focused workspaces · audit trail"
              )}
            </p>
          </div>
        </div>
        <div className="vault-actions">
          <button type="button" className="btn-sm primary" onClick={openNewRole}>
            <Plus size={13} />
            <span>{tr("Új szerepkör", "New Role")}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void loadAll()}
            aria-label={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {errMsg && <div className="viewer-warn">{errMsg}</div>}

      {/* MonitorPass Hardware Capacity Hint Banner */}
      {snapshot && (
        <div className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", padding: "10px 14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Cpu size={15} color="#2563EB" />
            <span className="muted-sm">
              {trf(
                "Gazdagép kapacitás (MonitorPass): {0} · {1} GB RAM · {2}",
                "Host capacity (MonitorPass): {0} · {1} GB RAM · {2}",
                [
                  snapshot.cpu_brand,
                  (snapshot.ram_total_bytes / (1024 * 1024 * 1024)).toFixed(0),
                  snapshot.ssid_or_adapter || snapshot.primary_lan_ip || "LAN",
                ]
              )}
            </span>
          </div>
          <span className="pill-badge muted">
            {trf("{0} szerepkör · {1} hozzárendelés", "{0} roles · {1} assignments", [
              roles.length,
              assignments.length,
            ])}
          </span>
        </div>
      )}

      {/* Prominent Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        {(
          [
            ["matrix", trf("Szerepkör Mátrix ({0})", "Role Matrix ({0})", [roles.length])],
            ["assignments", trf("Hozzárendelések ({0})", "Assignments ({0})", [assignments.length])],
            ["workspaces", tr("Munkatér Sablonok", "Role Workspaces")],
            ["history", trf("Napló: Ki/Mit/Hol ({0})", "History Audit ({0})", [history.length])],
          ] as [RoleTab, string][]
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
        {loading && roles.length === 0 ? (
          <div className="vault-list">
            <div className="sp-skeleton" style={{ height: 110 }} />
            <div className="sp-skeleton" style={{ height: 110 }} />
          </div>
        ) : tab === "matrix" ? (
          <div className="vault-list">
            {roles.map((r) => {
              const subjMeta = SUBJECT_TYPES.find((s) => s.id === r.subject_type);
              const machMeta = MACHINE_ACCESS_LEVELS.find((m) => m.id === r.machine_access_level);
              const scopeMeta = STORAGE_SCOPE_KINDS.find((k) => k.id === r.storage_scope_kind);
              const chFlags = [
                r.channel_perms.read && tr("Olvas", "Read"),
                r.channel_perms.draft && tr("Piszkozat", "Draft"),
                r.channel_perms.reply && tr("Válaszol", "Reply"),
                r.channel_perms.edit && tr("Szerkeszt", "Edit"),
                r.channel_perms.delete && tr("Töröl", "Delete"),
              ].filter(Boolean) as string[];
              return (
                <div
                  key={r.id}
                  className="sp-surface-card"
                  style={{ borderLeft: `4px solid ${r.color || "#2563EB"}` }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>{r.name}</strong>
                        <span className="pill-badge primary">
                          {subjMeta ? tr(subjMeta.hu, subjMeta.en) : r.subject_type}
                        </span>
                        <span className="pill-badge muted">
                          {machMeta ? tr(machMeta.hu, machMeta.en) : r.machine_access_level}
                        </span>
                      </div>
                      {r.description && <p className="muted-sm" style={{ margin: "4px 0 0" }}>{r.description}</p>}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn-xs" onClick={() => openEditRole(r)}>
                        <Edit3 size={12} /> <span>{tr("Szerkesztés", "Edit")}</span>
                      </button>
                      <button type="button" className="btn-xs" onClick={() => void handleDeleteRole(r)}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="mp-spec-grid">
                    <div className="mp-spec-tile">
                      <span className="mp-spec-label">{tr("Tárhely hatókör", "Storage Scope")}</span>
                      <strong>{scopeMeta ? tr(scopeMeta.hu, scopeMeta.en) : r.storage_scope_kind}</strong>
                      <span className="muted-sm">
                        {r.storage_actions.join(", ") || tr("Csak olvasás", "Read")}
                        {r.storage_targets.length > 0 ? ` · ${r.storage_targets.length} útvonal` : ""}
                      </span>
                    </div>
                    <div className="mp-spec-tile">
                      <span className="mp-spec-label">{tr("AI Modell & Token Limit", "AI Model & Quota")}</span>
                      <strong>
                        {r.ai_model_allowed
                          ? r.ai_daily_token_limit > 0
                            ? trf("{0} token / nap", "{0} tokens / day", [r.ai_daily_token_limit.toLocaleString(bcp47)])
                            : tr("Korlátlan AI", "Unlimited AI")
                          : tr("AI letiltva", "AI Disabled")}
                      </strong>
                      <span className="muted-sm">
                        {r.ai_model_allowed && r.ai_monthly_token_limit > 0
                          ? trf("Havi max: {0}", "Monthly max: {0}", [r.ai_monthly_token_limit.toLocaleString(bcp47)])
                          : tr("Gazdagép MonitorPass alapján", "Bound by MonitorPass host")}
                      </span>
                    </div>
                    <div className="mp-spec-tile">
                      <span className="mp-spec-label">{tr("ConnectPass csatornák", "Channel Actions")}</span>
                      <strong>{chFlags.join(" · ") || tr("Tiltva", "None")}</strong>
                      <span className="muted-sm">
                        {trf("{0} látható modul", "{0} visible modules", [r.allowed_modules.length])}
                      </span>
                    </div>
                    <div className="mp-spec-tile">
                      <span className="mp-spec-label">{tr("AgentShield Hook Profil", "AgentShield Hook Profile")}</span>
                      <strong>
                        {r.id === "owner" || r.name.toLowerCase().includes("tulaj")
                          ? tr("Standard / Egyéni", "Standard / Custom")
                          : r.storage_actions.includes("write") || r.storage_actions.includes("delete")
                            ? tr("Standard őr (HITL)", "Standard Guard (HITL)")
                            : tr("Szigorú őr (Strict)", "Strict Guard")}
                      </strong>
                      <span className="muted-sm">
                        {r.ai_model_allowed
                          ? tr("Lean kontextus alapértelmezett", "Lean context default")
                          : tr("AI végrehajtás tiltva", "AI execution disabled")}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : tab === "assignments" ? (
          <div className="vault-list">
            <form className="sp-surface-card" onSubmit={handleAddAssignment}>
              <strong>{tr("Alany hozzárendelése szerepkörhöz", "Assign Role to Subject / Machine")}</strong>
              <div className="mp-threshold-grid">
                <label className="modal-field">
                  <span>{tr("Szerepkör", "Role")}</span>
                  <select
                    className="path-input"
                    value={asgnRoleId}
                    onChange={(e) => setAsgnRoleId(e.target.value)}
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Alany típusa", "Subject Type")}</span>
                  <select
                    className="path-input"
                    value={asgnSubjectType}
                    onChange={(e) => setAsgnSubjectType(e.target.value)}
                  >
                    {SUBJECT_TYPES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {tr(s.hu, s.en)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Azonosító (email / SkillPass ID / Agent ID)", "Subject ID")}</span>
                  <input
                    className="path-input"
                    value={asgnSubjectId}
                    onChange={(e) => setAsgnSubjectId(e.target.value)}
                    placeholder={tr("pl. beszerzes@ceg.hu / agent-coder", "e.g. vendor@company.com / agent-coder")}
                    required
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Megjelenített név", "Display Label")}</span>
                  <input
                    className="path-input"
                    value={asgnSubjectLabel}
                    onChange={(e) => setAsgnSubjectLabel(e.target.value)}
                    placeholder={tr("pl. Könyvelő Partner", "e.g. External CPA")}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Gépek (vesszővel, üres = mind)", "Machines (comma sep, blank = all)")}</span>
                  <input
                    className="path-input"
                    value={asgnMachines}
                    onChange={(e) => setAsgnMachines(e.target.value)}
                    placeholder={"Kerek-Mac-Studio, filepass-node"}
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Lejárat (TTL)", "Expiration (TTL)")}</span>
                  <select
                    className="path-input"
                    value={asgnTtlHours}
                    onChange={(e) => setAsgnTtlHours(e.target.value)}
                  >
                    <option value="0">{tr("Soha (állandó)", "Never (permanent)")}</option>
                    <option value="24">{tr("24 óra", "24 hours")}</option>
                    <option value="168">{tr("7 nap", "7 days")}</option>
                    <option value="720">{tr("30 nap", "30 days")}</option>
                  </select>
                </label>
              </div>
              <label className="modal-field">
                <span>
                  {tr(
                    "Engedélyezett meghajtók / mappák (soronként egy, üres = szerepkör alapértelmezett)",
                    "Allowed drives / folders (one per line, blank = role default)"
                  )}
                </span>
                <textarea
                  className="path-input"
                  rows={2}
                  value={asgnDrivePaths}
                  onChange={(e) => setAsgnDrivePaths(e.target.value)}
                  placeholder={"/Volumes/EVERAI2601\nD:\\Projects"}
                />
              </label>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <span className="muted-sm">{tr("Műveletek:", "Actions:")}</span>
                {(
                  [
                    ["list", tr("Listázás", "List")],
                    ["read", tr("Olvasás", "Read")],
                    ["write", tr("Írás", "Write")],
                    ["mkdir", tr("Új mappa", "Mkdir")],
                    ["delete", tr("Törlés", "Delete")],
                    ["delta_sync", tr("Delta Sync", "Delta Sync")],
                  ] as [string, string][]
                ).map(([act, lbl]) => (
                  <label key={act} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={asgnActions.includes(act)}
                      onChange={(e) =>
                        setAsgnActions((prev) =>
                          e.target.checked
                            ? Array.from(new Set([...prev, act]))
                            : prev.filter((x) => x !== act)
                        )
                      }
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>
              <div>
                <button type="submit" className="btn-sm primary" disabled={savingAsgn}>
                  <UserCheck size={13} />
                  <span>{tr("Hozzárendelés mentése", "Assign Role")}</span>
                </button>
              </div>
            </form>

            {assignments.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Még nincs egyedi hozzárendelés. A fenti űrlapon köthetsz felhasználót, céget vagy AI agentet szerepkörhöz.", "No assignments yet. Bind a user, supplier, client or AI agent above.")}
              </div>
            ) : (
              assignments.map((a) => {
                const role = roles.find((r) => r.id === a.role_id);
                return (
                  <div key={a.id} className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        {a.subject_type === "ai_agent" ? <Bot size={14} /> : <Users size={14} />}
                        <strong>{a.subject_label || a.subject_id}</strong>
                        <code className="dict-ref">{a.subject_id}</code>
                        {role && <span className="pill-badge primary">{role.name}</span>}
                      </div>
                      <div className="muted-sm" style={{ marginTop: 4, display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        <span>
                          {a.machine_ids.length > 0
                            ? trf("Gépek: {0}", "Machines: {0}", [a.machine_ids.join(", ")])
                            : tr("Összes engedélyezett gépre érvényes", "Applies across allowed machines")}
                        </span>
                        {a.drive_paths && a.drive_paths.length > 0 && (
                          <span className="pill-badge">
                            {a.drive_paths.join(", ")}
                          </span>
                        )}
                        {a.expires_at_ms && a.expires_at_ms > 0 ? (
                          <span className={`pill-badge ${a.expires_at_ms > Date.now() ? "warn" : "danger"}`}>
                            {a.expires_at_ms > Date.now()
                              ? trf("Lejár: {0}", "Expires: {0}", [
                                  new Date(a.expires_at_ms).toLocaleDateString(bcp47),
                                ])
                              : tr("Lejárt", "Expired")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.deleteRoleAssignment(a.id);
                        await loadAll();
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        ) : tab === "workspaces" ? (
          <div className="vault-list">
            <div className="sp-surface-card">
              <strong>{tr("Szerepkör-alapú Fókuszált Munkaterek", "Role-Based Focused Workspaces")}</strong>
              <p className="muted-sm" style={{ margin: 0 }}>
                {tr(
                  "Állítsd be szerepkörönként, pontosan mely modulok és widgetek jelenjenek meg, így a kezdő vagy részfeladatot végző munkatársak letisztult felületet kapnak.",
                  "Pick exactly which modules & widgets are visible per role so focused staff never get overwhelmed by unused tools."
                )}
              </p>
            </div>
            {roles.map((r) => (
              <div key={r.id} className="sp-surface-card" style={{ borderLeft: `4px solid ${r.color || "#2563EB"}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Layers size={15} color={r.color || "#2563EB"} />
                    <strong>{r.name}</strong>
                    <span className="pill-badge muted">
                      {trf("{0} modul · {1} widget", "{0} modules · {1} widgets", [
                        r.allowed_modules.length,
                        r.allowed_widgets.length,
                      ])}
                    </span>
                  </div>
                  {onCreateRoleWorkspace && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() =>
                        void onCreateRoleWorkspace(
                          `${r.name}`,
                          r.allowed_modules,
                          r.allowed_widgets
                        )
                      }
                    >
                      <Check size={13} />
                      <span>{tr("Fókuszált Munkatér létrehozása", "Create Focused Workspace")}</span>
                    </button>
                  )}
                </div>

                <div>
                  <span className="mp-spec-label">{tr("Engedélyezett modulok:", "Allowed Modules:")}</span>
                  <div className="mp-filter-pills" style={{ marginTop: 6 }}>
                    {AVAILABLE_MODULES.map((m) => {
                      const on = r.allowed_modules.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className={`mp-chip ${on ? "active" : ""}`}
                          onClick={() => void toggleRoleWorkspaceModule(r, m.id)}
                        >
                          {on ? "✓ " : ""}{m.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <span className="mp-spec-label">{tr("Engedélyezett widgetek:", "Allowed Widgets:")}</span>
                  <div className="mp-filter-pills" style={{ marginTop: 6 }}>
                    {AVAILABLE_WIDGETS.map((w) => {
                      const on = r.allowed_widgets.includes(w.id);
                      return (
                        <button
                          key={w.id}
                          type="button"
                          className={`mp-chip ${on ? "active" : ""}`}
                          onClick={() => void toggleRoleWorkspaceWidget(r, w.id)}
                        >
                          {on ? "✓ " : ""}{tr(w.hu, w.en)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="vault-list">
            <div className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <History size={16} color="#2563EB" />
                <strong>{tr("Teljes Audit Napló (Mikor · Ki · Mit · Hol · Hogyan)", "Tamper-Evident History (When · Who · What · Where · How)")}</strong>
              </div>
              <input
                className="path-input"
                style={{ width: 250 }}
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder={tr("Keresés ki, mit, gép vagy csatorna szerint…", "Filter by who, action, host…")}
              />
            </div>

            {filteredHistory.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Nincs megjeleníthető naplóbejegyzés.", "No audit history entries matched.")}
              </div>
            ) : (
              filteredHistory.map((h) => (
                <div key={h.seq} className="sp-surface-card" style={{ gap: 4, padding: "10px 14px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <code className="dict-ref">{`#${h.seq}`}</code>
                      <strong>{h.what}</strong>
                      {h.target && <code className="dict-ref">{h.target}</code>}
                    </div>
                    <span className="muted-sm">
                      {new Date(h.ts_ms).toLocaleString(bcp47)}
                    </span>
                  </div>
                  <div className="muted-sm" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                    <span>{`${tr("Ki:", "Who:")} ${h.who}`}</span>
                    <span>{`${tr("Hol:", "Where:")} ${h.where_host || "local"}`}</span>
                    <span>{`${tr("Hogyan:", "How:")} ${h.how}`}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Role 4D Matrix Editor Modal */}
      {roleDraft && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 640, maxHeight: "90vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <KeyRound size={16} style={{ verticalAlign: "middle" }} />{" "}
                {editingRoleId
                  ? tr("Szerepkör 4D mátrix szerkesztése", "Edit Role 4D Matrix")
                  : tr("Új szerepkör létrehozása", "Create Role")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setRoleDraft(null)}>
                <X size={16} />
              </button>
            </div>
            <form className="task-modal-form" onSubmit={handleSaveRole}>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Szerepkör neve", "Role Name")}</span>
                  <input
                    className="path-input"
                    value={roleDraft.name}
                    onChange={(e) => setRoleDraft({ ...roleDraft, name: e.target.value })}
                    required
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Alany típusa", "Subject Type")}</span>
                  <select
                    className="path-input"
                    value={roleDraft.subject_type}
                    onChange={(e) => setRoleDraft({ ...roleDraft, subject_type: e.target.value })}
                  >
                    {SUBJECT_TYPES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {tr(s.hu, s.en)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="modal-field">
                <span>{tr("Leírás", "Description")}</span>
                <input
                  className="path-input"
                  value={roleDraft.description ?? ""}
                  onChange={(e) => setRoleDraft({ ...roleDraft, description: e.target.value })}
                />
              </label>

              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>
                    <Laptop size={12} /> {tr("Gép hozzáférési szint", "Machine Access Level")}
                  </span>
                  <select
                    className="path-input"
                    value={roleDraft.machine_access_level}
                    onChange={(e) =>
                      setRoleDraft({ ...roleDraft, machine_access_level: e.target.value })
                    }
                  >
                    {MACHINE_ACCESS_LEVELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {tr(m.hu, m.en)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="modal-field">
                  <span>{tr("Tárhely hatókör", "Storage Scope")}</span>
                  <select
                    className="path-input"
                    value={roleDraft.storage_scope_kind}
                    onChange={(e) =>
                      setRoleDraft({ ...roleDraft, storage_scope_kind: e.target.value })
                    }
                  >
                    {STORAGE_SCOPE_KINDS.map((k) => (
                      <option key={k.id} value={k.id}>
                        {tr(k.hu, k.en)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="modal-field">
                <span>{tr("Cél meghajtók / mappák / fájlok (soronként 1)", "Target Drives / Folders / Files (1 per line)")}</span>
                <textarea
                  className="path-input"
                  rows={2}
                  value={targetsText}
                  onChange={(e) => setTargetsText(e.target.value)}
                  placeholder={"/Volumes/Studio, /Users/shared/contracts"}
                />
              </label>

              <div className="modal-field">
                <span>
                  <Activity size={12} /> {tr("AI Modell & Token kvóta", "AI Model & Token Limits")}
                </span>
                <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
                  <label className="mp-check-item">
                    <input
                      type="checkbox"
                      checked={roleDraft.ai_model_allowed}
                      onChange={(e) =>
                        setRoleDraft({ ...roleDraft, ai_model_allowed: e.target.checked })
                      }
                    />
                    <span>{tr("Használhat AI modellt", "AI Models Allowed")}</span>
                  </label>
                  <label className="modal-field" style={{ flex: 1, minWidth: 140 }}>
                    <span style={{ fontSize: 11 }}>{tr("Napi token limit (0 = korlátlan)", "Daily Token Limit")}</span>
                    <input
                      type="number"
                      min={0}
                      className="path-input"
                      value={roleDraft.ai_daily_token_limit}
                      onChange={(e) =>
                        setRoleDraft({
                          ...roleDraft,
                          ai_daily_token_limit: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </label>
                  <label className="modal-field" style={{ flex: 1, minWidth: 140 }}>
                    <span style={{ fontSize: 11 }}>{tr("Havi token limit", "Monthly Token Limit")}</span>
                    <input
                      type="number"
                      min={0}
                      className="path-input"
                      value={roleDraft.ai_monthly_token_limit}
                      onChange={(e) =>
                        setRoleDraft({
                          ...roleDraft,
                          ai_monthly_token_limit: Number(e.target.value) || 0,
                        })
                      }
                    />
                  </label>
                </div>
              </div>

              <div className="modal-field">
                <span>{tr("Csatorna jogosultságok (ConnectPass)", "ConnectPass Channel Permissions")}</span>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 4 }}>
                  {(
                    [
                      ["read", tr("Olvas", "Read")],
                      ["draft", tr("Piszkozat", "Draft")],
                      ["reply", tr("Válaszol", "Reply")],
                      ["edit", tr("Szerkeszt", "Edit")],
                      ["delete", tr("Töröl", "Delete")],
                    ] as Array<[keyof RoleChannelPermsDto, string]>
                  ).map(([k, lbl]) => (
                    <label key={k} className="mp-check-item">
                      <input
                        type="checkbox"
                        checked={Boolean(roleDraft.channel_perms[k])}
                        onChange={(e) =>
                          setRoleDraft({
                            ...roleDraft,
                            channel_perms: {
                              ...roleDraft.channel_perms,
                              [k]: e.target.checked,
                            },
                          })
                        }
                      />
                      <span>{lbl}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="wizard-foot">
                <button type="button" className="btn-sm" onClick={() => setRoleDraft(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-sm primary" disabled={savingRole}>
                  <Save size={13} />
                  <span>{savingRole ? tr("Mentés…", "Saving…") : tr("Mentés", "Save Role")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
