import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Edit3,
  KeyRound,
  Laptop,
  Network,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type {
  CompanyDto,
  DeviceDirectoryDto,
  OrganigramSnapshotDto,
  PersonDirectoryDto,
  RoleAssignmentDto,
  RoleDefinitionDto,
} from "../types/api";

interface OrganigramPassViewProps {
  isMobile?: boolean;
  onShowToast: (msg: string) => void;
  onOpenContactsPass?: (target?: { kind: "company" | "person" | "agent"; id: string }) => void;
  onOpenRolePass?: () => void;
  onOpenMonitorPass?: (deviceKey?: string) => void;
}

type OrgTab = "chart" | "devices" | "suppliers" | "permissions";
type ChartMode = "hierarchy" | "departments";

const PERSON_ROLE_BADGES: Record<string, { hu: string; en: string }> = {
  owner: { hu: "Tulajdonos", en: "Owner" },
  colleague: { hu: "Munkatárs", en: "Employee" },
  supplier: { hu: "Beszállító", en: "Supplier" },
  client: { hu: "Ügyfél", en: "Client" },
  partner: { hu: "Partner", en: "Partner" },
};

const COMPANY_KIND_BADGES: Record<string, { hu: string; en: string }> = {
  own: { hu: "Saját cég", en: "Own Company" },
  group: { hu: "Cégcsoport", en: "Holding Group" },
  supplier: { hu: "Külső beszállító", en: "External Supplier" },
  partner: { hu: "Külső partner", en: "External Partner" },
  client: { hu: "Ügyfél", en: "Client" },
};

const MACHINE_LEVEL_LABELS: Record<string, { hu: string; en: string }> = {
  full_remote: { hu: "Teljes irányítás bárhol", en: "Full Remote Control" },
  full_lan_only: { hu: "Teljes LAN-on", en: "Full LAN Control" },
  read_all: { hu: "Csak olvasás", en: "Read Only" },
  presence_only: { hu: "Csak jelenlét", en: "Presence Only" },
  hidden: { hu: "Rejtett", en: "Hidden" },
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
}

export const OrganigramPassView: React.FC<OrganigramPassViewProps> = ({
  isMobile = false,
  onShowToast,
  onOpenContactsPass,
  onOpenRolePass,
  onOpenMonitorPass,
}) => {
  const { tr, trf, bcp47 } = useI18n();

  const initialCache = useMemo(
    () => readViewCache<OrganigramSnapshotDto>("organigrampass_v1"),
    []
  );
  const [snap, setSnap] = useState<OrganigramSnapshotDto | null>(initialCache);
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));

  const [activeTab, setActiveTab] = useState<OrgTab>("chart");
  const [chartMode, setChartMode] = useState<ChartMode>("hierarchy");
  const [search, setSearch] = useState("");
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [companyFilterTab, setCompanyFilterTab] = useState<"all" | "external" | "internal">("all");

  // Person Modal (Munkatárs / Tulajdonos / Külső kapcsolattartó felvétele + RolePass + Gép!)
  const [personModalOpen, setPersonModalOpen] = useState(false);
  const [editPersonId, setEditPersonId] = useState<string | null>(null);
  const [pName, setPName] = useState("");
  const [pRoleTag, setPRoleTag] = useState("colleague");
  const [pDepartment, setPDepartment] = useState("");
  const [pPosition, setPPosition] = useState("");
  const [pManagerId, setPManagerId] = useState("");
  const [pCompanyId, setPCompanyId] = useState("");
  const [pEmail, setPEmail] = useState("");
  const [pPhone, setPPhone] = useState("");
  const [pAssignRoleId, setPAssignRoleId] = useState("");
  const [pAssignDeviceKey, setPAssignDeviceKey] = useState("");

  // Supplier / Company Modal
  const [companyModalOpen, setCompanyModalOpen] = useState(false);
  const [editCompanyId, setEditCompanyId] = useState<string | null>(null);
  const [cName, setCName] = useState("");
  const [cType, setCType] = useState("supplier");
  const [cOrgDept, setCOrgDept] = useState("");
  const [cTax, setCTax] = useState("");
  const [cIndustry, setCIndustry] = useState("");
  const [cEmail, setCEmail] = useState("");
  const [cPhone, setCPhone] = useState("");
  const [cWebsite, setCWebsite] = useState("");
  const [cNotes, setCNotes] = useState("");

  // Quick Device Owner Assign Modal
  const [deviceModal, setDeviceModal] = useState<DeviceDirectoryDto | null>(null);
  const [devOwnerContactId, setDevOwnerContactId] = useState("");
  const [devOwnerCompanyId, setDevOwnerCompanyId] = useState("");
  const [devGroupName, setDevGroupName] = useState("");
  const [devLocation, setDevLocation] = useState("");

  // Quick RolePass Grant Modal
  const [roleModalSubject, setRoleModalSubject] = useState<{
    id: string;
    label: string;
    subjectType: string;
  } | null>(null);
  const [grantRoleId, setGrantRoleId] = useState("");
  const [grantNotes, setGrantNotes] = useState("");

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const res = await api.getOrganigram();
      setSnap(res);
      hasCacheRef.current = true;
      writeViewCache("organigrampass_v1", res);
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const companies = useMemo(
    () => (snap?.companies ?? []).filter((c) => !c.merged_into_id),
    [snap]
  );
  const people = useMemo(
    () => (snap?.people ?? []).filter((p) => !p.merged_into_id),
    [snap]
  );
  const devices = useMemo(() => snap?.devices ?? [], [snap]);
  const roles = useMemo(() => snap?.roles ?? [], [snap]);
  const assignments = useMemo(() => snap?.assignments ?? [], [snap]);
  const departments = useMemo(() => snap?.departments ?? [], [snap]);

  const companyById = useMemo(() => {
    const m = new Map<string, CompanyDto>();
    for (const c of companies) m.set(c.id, c);
    return m;
  }, [companies]);

  const personById = useMemo(() => {
    const m = new Map<string, PersonDirectoryDto>();
    for (const p of people) m.set(p.id, p);
    return m;
  }, [people]);

  const roleById = useMemo(() => {
    const m = new Map<string, RoleDefinitionDto>();
    for (const r of roles) m.set(r.id, r);
    return m;
  }, [roles]);

  // Helper: Resolve RolePass assignments matching a person or company
  const rolesForSubject = useCallback(
    (id: string, name: string, email?: string, skillpassId?: string) => {
      const keys = [id, name, email || "", skillpassId || ""]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      return assignments
        .filter(
          (a) =>
            keys.includes(a.subject_id.trim().toLowerCase()) ||
            keys.includes(a.subject_label.trim().toLowerCase())
        )
        .map((a) => ({ assignment: a, role: roleById.get(a.role_id) }))
        .filter((x): x is { assignment: RoleAssignmentDto; role: RoleDefinitionDto } =>
          Boolean(x.role)
        );
    },
    [assignments, roleById]
  );

  const devicesForPerson = useCallback(
    (p: PersonDirectoryDto) => {
      const pEmail = p.email.trim().toLowerCase();
      const pSp = p.skillpass_id.trim().toLowerCase();
      return devices.filter(
        (d) =>
          d.owner_contact_id === p.id ||
          (d.allowed_contact_ids || []).includes(p.id) ||
          (pEmail && d.owner_email.trim().toLowerCase() === pEmail) ||
          (pSp && d.owner_sub.trim().toLowerCase() === pSp) ||
          d.logged_in_users.some(
            (u) =>
              (pEmail && u.user_email.trim().toLowerCase() === pEmail) ||
              (pSp && u.user_sub.trim().toLowerCase() === pSp)
          )
      );
    },
    [devices]
  );

  const devicesForCompany = useCallback(
    (c: CompanyDto) => {
      const cmpPeople = new Set(people.filter((p) => p.company_id === c.id).map((p) => p.id));
      return devices.filter(
        (d) => d.owner_company_id === c.id || (d.owner_contact_id ? cmpPeople.has(d.owner_contact_id) : false)
      );
    },
    [devices, people]
  );

  const q = search.trim().toLowerCase();

  // Internal staff vs external people
  const internalPeople = useMemo(
    () =>
      people.filter((p) => {
        const co = p.company_id ? companyById.get(p.company_id) : undefined;
        const isExternalRole = p.role_tag === "supplier" || p.role_tag === "client";
        const isExternalCo = co?.company_type === "supplier" || co?.company_type === "client";
        return !isExternalRole && !isExternalCo;
      }),
    [people, companyById]
  );

  const externalSuppliers = useMemo(
    () =>
      companies.filter((c) => c.company_type === "supplier" || c.company_type === "partner"),
    [companies]
  );

  const filteredPeople = useMemo(
    () =>
      people.filter((p) => {
        if (deptFilter !== "all" && (p.department || "") !== deptFilter) return false;
        if (!q) return true;
        const coName = p.company_id ? companyById.get(p.company_id)?.name || "" : p.company;
        return [p.name, p.org_position || p.title, p.department, p.email, coName]
          .join(" ")
          .toLowerCase()
          .includes(q);
      }),
    [people, deptFilter, q, companyById]
  );

  const filteredInternalIds = useMemo(
    () => new Set(filteredPeople.map((p) => p.id)),
    [filteredPeople]
  );

  // Build hierarchical tree of internal employees/owners
  const orgTree = useMemo(() => {
    const childrenByManager = new Map<string, PersonDirectoryDto[]>();
    const roots: PersonDirectoryDto[] = [];
    const internalIds = new Set(internalPeople.map((p) => p.id));

    for (const p of internalPeople) {
      if (!filteredInternalIds.has(p.id)) continue;
      if (p.manager_contact_id && internalIds.has(p.manager_contact_id)) {
        const arr = childrenByManager.get(p.manager_contact_id) || [];
        arr.push(p);
        childrenByManager.set(p.manager_contact_id, arr);
      } else {
        roots.push(p);
      }
    }
    return { roots, childrenByManager };
  }, [internalPeople, filteredInternalIds]);

  const filteredDevices = useMemo(
    () =>
      devices.filter((d) => {
        if (!q) return true;
        const ownerP = d.owner_contact_id ? personById.get(d.owner_contact_id)?.name || "" : "";
        const ownerC = d.owner_company_id ? companyById.get(d.owner_company_id)?.name || "" : "";
        return [
          d.custom_name,
          d.device_name,
          d.os,
          d.owner_name,
          ownerP,
          ownerC,
          d.group_name,
          d.physical_location,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      }),
    [devices, q, personById, companyById]
  );

  const filteredCompanies = useMemo(
    () =>
      companies.filter((c) => {
        if (companyFilterTab === "external" && !["supplier", "partner", "client"].includes(c.company_type)) {
          return false;
        }
        if (companyFilterTab === "internal" && !["own", "group"].includes(c.company_type)) {
          return false;
        }
        if (deptFilter !== "all" && (c.org_department || "") !== deptFilter) return false;
        if (!q) return true;
        return [c.name, c.org_department, c.industry, c.tax_number, c.email]
          .join(" ")
          .toLowerCase()
          .includes(q);
      }),
    [companies, companyFilterTab, deptFilter, q]
  );

  // Modal Openers & Savers
  const openAddEmployeeModal = (opts?: {
    person?: PersonDirectoryDto;
    managerId?: string;
    department?: string;
    companyId?: string;
    roleTag?: string;
  }) => {
    const p = opts?.person;
    setEditPersonId(p?.id || null);
    setPName(p?.name || "");
    setPRoleTag(p?.role_tag || opts?.roleTag || "colleague");
    setPDepartment(p?.department || opts?.department || "");
    setPPosition(p?.org_position || p?.title || "");
    setPManagerId(p?.manager_contact_id || opts?.managerId || "");
    setPCompanyId(p?.company_id || opts?.companyId || "");
    setPEmail(p?.email || "");
    setPPhone(p?.phone || "");
    setPAssignRoleId("");
    setPAssignDeviceKey("");
    setPersonModalOpen(true);
  };

  const handleSavePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim()) return;
    try {
      const saved = await api.upsertPersonDirectory({
        id: editPersonId || undefined,
        name: pName.trim(),
        role_tag: pRoleTag,
        department: pDepartment.trim(),
        org_position: pPosition.trim(),
        title: pPosition.trim(),
        manager_contact_id: pManagerId,
        company_id: pCompanyId,
        company: pCompanyId ? companyById.get(pCompanyId)?.name || "" : "",
        email: pEmail.trim(),
        phone: pPhone.trim(),
      });

      if (pAssignRoleId) {
        const r = roleById.get(pAssignRoleId);
        await api.saveRoleAssignment({
          role_id: pAssignRoleId,
          subject_type:
            r?.subject_type ||
            (pRoleTag === "owner" ? "owner_user" : pRoleTag === "supplier" ? "supplier" : "employee"),
          subject_id: saved.id,
          subject_label: saved.name,
          machine_ids: [],
          workspace_ids: [],
          channel_ids: [],
        });
      }

      if (pAssignDeviceKey) {
        const dev = devices.find(
          (d) => d.id === pAssignDeviceKey || d.device_name === pAssignDeviceKey
        );
        if (dev) {
          await api.organigramAssignDevice({
            id: dev.id,
            device_name: dev.device_name,
            owner_contact_id: saved.id,
            owner_company_id: pCompanyId,
            owner_name: saved.name,
          });
        }
      }

      setPersonModalOpen(false);
      await loadAll();
      onShowToast(
        editPersonId
          ? tr("Organigram tag frissítve.", "Organigram member updated.")
          : tr("Új tag felvéve az organigramba.", "New member added to Organigram.")
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openCompanyModal = (c?: CompanyDto, defaultType = "supplier") => {
    setEditCompanyId(c?.id || null);
    setCName(c?.name || "");
    setCType(c?.company_type || defaultType);
    setCOrgDept(c?.org_department || "");
    setCTax(c?.tax_number || "");
    setCIndustry(c?.industry || "");
    setCEmail(c?.email || "");
    setCPhone(c?.phone || "");
    setCWebsite(c?.website || "");
    setCNotes(c?.notes || "");
    setCompanyModalOpen(true);
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cName.trim()) return;
    try {
      await api.upsertCompany({
        id: editCompanyId || undefined,
        name: cName.trim(),
        company_type: cType,
        org_department: cOrgDept.trim(),
        tax_number: cTax.trim(),
        industry: cIndustry.trim(),
        email: cEmail.trim(),
        phone: cPhone.trim(),
        website: cWebsite.trim(),
        notes: cNotes,
      });
      setCompanyModalOpen(false);
      await loadAll();
      onShowToast(
        editCompanyId
          ? tr("Cégadatok frissítve.", "Company profile updated.")
          : tr("Külső cég / beszállító felvéve.", "External company / supplier added.")
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openDeviceAssignModal = (d: DeviceDirectoryDto) => {
    setDeviceModal(d);
    setDevOwnerContactId(d.owner_contact_id || "");
    setDevOwnerCompanyId(d.owner_company_id || "");
    setDevGroupName(d.group_name || "");
    setDevLocation(d.physical_location || "");
  };

  const handleSaveDeviceOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceModal) return;
    try {
      await api.organigramAssignDevice({
        id: deviceModal.id,
        device_name: deviceModal.device_name,
        owner_contact_id: devOwnerContactId,
        owner_company_id: devOwnerCompanyId,
        group_name: devGroupName,
        physical_location: devLocation,
      });
      setDeviceModal(null);
      await loadAll();
      onShowToast(
        trf("Gép tulajdonosa mentve: {0}", "Device owner saved: {0}", [
          deviceModal.custom_name || deviceModal.device_name,
        ])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openGrantRoleModal = (id: string, label: string, subjectType: string) => {
    setRoleModalSubject({ id, label, subjectType });
    setGrantRoleId(roles[0]?.id || "");
    setGrantNotes("");
  };

  const handleGrantRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleModalSubject || !grantRoleId) return;
    const roleDef = roleById.get(grantRoleId);
    try {
      await api.saveRoleAssignment({
        role_id: grantRoleId,
        subject_type: roleDef?.subject_type || roleModalSubject.subjectType,
        subject_id: roleModalSubject.id,
        subject_label: roleModalSubject.label,
        machine_ids: [],
        workspace_ids: [],
        channel_ids: [],
        notes: grantNotes,
      });
      setRoleModalSubject(null);
      await loadAll();
      onShowToast(tr("RolePass szerepkör kiosztva.", "RolePass role granted."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const renderPersonNodeCard = (p: PersonDirectoryDto, depth = 0): React.ReactNode => {
    const children = orgTree.childrenByManager.get(p.id) || [];
    const matchedRoles = rolesForSubject(p.id, p.name, p.email, p.skillpass_id);
    const pDevices = devicesForPerson(p);
    const co = p.company_id ? companyById.get(p.company_id) : undefined;
    const roleMeta = PERSON_ROLE_BADGES[p.role_tag];

    return (
      <div
        key={p.id}
        className="org-tree-branch"
        style={{ marginLeft: !isMobile && depth > 0 ? Math.min(depth * 20, 60) : 0 }}
      >
        <div className="sp-surface-card org-person-card">
          <div className="org-card-top">
            <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0, flex: 1 }}>
              <div
                className="crm-avatar"
                style={{
                  background:
                    p.role_tag === "owner"
                      ? "linear-gradient(135deg, #2563eb, #7c3aed)"
                      : "linear-gradient(135deg, #059669, #0d9488)",
                }}
              >
                {initials(p.name)}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 14 }}>{p.name}</strong>
                  <span className="pill-badge ok">
                    {roleMeta ? tr(roleMeta.hu, roleMeta.en) : p.role_tag}
                  </span>
                  {p.department && <span className="pill-badge">🏛 {p.department}</span>}
                </div>
                <div className="muted-sm">
                  {p.org_position || p.title || tr("Munkakör nincs megadva", "No position set")}
                  {co ? ` · ${co.name}` : ""}
                </div>
              </div>
            </div>

            <div className="org-card-actions">
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  openAddEmployeeModal({
                    managerId: p.id,
                    department: p.department,
                    companyId: p.company_id,
                  })
                }
                title={tr("Beosztott hozzáadása", "Add direct report")}
              >
                <UserPlus size={12} /> {tr("+ Beosztott", "+ Report")}
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  openGrantRoleModal(
                    p.id,
                    p.name,
                    p.role_tag === "owner" ? "owner_user" : "employee"
                  )
                }
              >
                <KeyRound size={12} /> RolePass
              </button>
              {onOpenContactsPass && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => onOpenContactsPass({ kind: "person", id: p.id })}
                >
                  {tr("Adatlap", "Dossier")}{" "}
                  {(p.merged_children?.length || 0) > 0 && `+${p.merged_children!.length}`} ↗
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                onClick={() => openAddEmployeeModal({ person: p })}
                title={tr("Szerkesztés", "Edit")}
              >
                <Edit3 size={13} />
              </button>
            </div>
          </div>

          {/* Assigned Machines & RolePass Permissions Row */}
          <div className="org-card-meta-strip">
            <div className="org-meta-group">
              <span className="muted-sm">{tr("Gépek:", "Machines:")}</span>
              {pDevices.length === 0 ? (
                <span className="muted-sm">{tr("nincs", "none")}</span>
              ) : (
                pDevices.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="prj-preset-chip active"
                    onClick={() => onOpenMonitorPass?.(d.device_name)}
                    title={tr("Megnyitás MonitorPass-ban", "Open in MonitorPass")}
                  >
                    💻 {d.custom_name || d.device_name}
                  </button>
                ))
              )}
            </div>

            <div className="org-meta-group">
              <span className="muted-sm">{tr("RolePass:", "RolePass:")}</span>
              {matchedRoles.length === 0 ? (
                <button
                  type="button"
                  className="prj-preset-chip"
                  onClick={() =>
                    openGrantRoleModal(
                      p.id,
                      p.name,
                      p.role_tag === "owner" ? "owner_user" : "employee"
                    )
                  }
                >
                  + {tr("Jogosultság", "Grant Role")}
                </button>
              ) : (
                matchedRoles.map(({ assignment, role }) => {
                  const ml = MACHINE_LEVEL_LABELS[role.machine_access_level];
                  return (
                    <span
                      key={assignment.id}
                      className="pill-badge"
                      style={{ borderColor: role.color }}
                      title={ml ? tr(ml.hu, ml.en) : role.machine_access_level}
                    >
                      🛡 {role.name}
                    </span>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {children.length > 0 && (
          <div className="org-tree-children">
            {children.map((ch) => renderPersonNodeCard(ch, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="suite-page">
      {/* Unified Header */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="organigrampass" size="lg" />
          <div>
            <h2>OrganigramPass</h2>
            <p className="muted-sm">
              {tr(
                "Szervezeti felépítés, munkatársak, külső beszállító cégek, gép-tulajdonos kiosztás és RolePass jogosultságok",
                "Company hierarchy, employees, external suppliers, device ownership mapping & RolePass permissions"
              )}
            </p>
          </div>
        </div>

        <div className="sp-mod-actions">
          <div className="superapp-search" style={{ minWidth: isMobile ? 150 : 200 }}>
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Keresés név, gép, beszállító...", "Search member, device, supplier...")}
            />
            {search && (
              <button type="button" className="icon-btn" onClick={() => setSearch("")}>
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn-sm primary"
            onClick={() => openAddEmployeeModal({ roleTag: "colleague" })}
          >
            <UserPlus size={14} /> {tr("+ Munkatárs", "+ Employee")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => openCompanyModal(undefined, "supplier")}
          >
            <Building2 size={14} /> {tr("+ Beszállító cég", "+ Supplier Co.")}
          </button>
          {onOpenContactsPass && (
            <button type="button" className="btn-sm" onClick={() => onOpenContactsPass()}>
              <Users size={13} /> ContactsPass ↗
            </button>
          )}
          {onOpenRolePass && (
            <button type="button" className="btn-sm" onClick={onOpenRolePass}>
              <ShieldCheck size={13} /> RolePass ↗
            </button>
          )}
          <button type="button" className="icon-btn" onClick={loadAll} title={tr("Frissítés", "Refresh")}>
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="org-kpi-grid">
        <div className="sp-surface-card org-kpi-card">
          <span className="muted-sm">{tr("Osztályok", "Departments")}</span>
          <strong style={{ fontSize: 20 }}>{departments.length}</strong>
        </div>
        <div className="sp-surface-card org-kpi-card">
          <span className="muted-sm">{tr("Belső munkatársak", "Internal Staff")}</span>
          <strong style={{ fontSize: 20 }}>{internalPeople.length}</strong>
        </div>
        <div className="sp-surface-card org-kpi-card">
          <span className="muted-sm">{tr("Külső beszállítók / partnerek", "External Suppliers")}</span>
          <strong style={{ fontSize: 20 }}>{externalSuppliers.length}</strong>
        </div>
        <div className="sp-surface-card org-kpi-card">
          <span className="muted-sm">{tr("Gépek (kiosztatlan)", "Devices (Unassigned)")}</span>
          <strong style={{ fontSize: 20 }}>
            {devices.length}{" "}
            <span className="muted-sm" style={{ fontSize: 12 }}>
              ({snap?.unassigned_devices_count || 0})
            </span>
          </strong>
        </div>
        <div className="sp-surface-card org-kpi-card">
          <span className="muted-sm">{tr("RolePass kiosztások", "RolePass Grants")}</span>
          <strong style={{ fontSize: 20 }}>{assignments.length}</strong>
        </div>
      </div>

      {/* Main Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "chart"}
          className={`sp-pill-tab ${activeTab === "chart" ? "active" : ""}`}
          onClick={() => setActiveTab("chart")}
        >
          <Network size={14} /> {tr("Szervezeti ábra", "Org Chart")}{" "}
          <span className="sp-pill-count">{internalPeople.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "devices"}
          className={`sp-pill-tab ${activeTab === "devices" ? "active" : ""}`}
          onClick={() => setActiveTab("devices")}
        >
          <Laptop size={14} /> {tr("Gépek & Tulajdonosok", "Devices & Owners")}{" "}
          <span className="sp-pill-count">{devices.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "suppliers"}
          className={`sp-pill-tab ${activeTab === "suppliers" ? "active" : ""}`}
          onClick={() => setActiveTab("suppliers")}
        >
          <Building2 size={14} /> {tr("Beszállítók & Cégek", "Suppliers & Companies")}{" "}
          <span className="sp-pill-count">{companies.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "permissions"}
          className={`sp-pill-tab ${activeTab === "permissions" ? "active" : ""}`}
          onClick={() => setActiveTab("permissions")}
        >
          <ShieldCheck size={14} /> {tr("RolePass Jogosultságok", "RolePass Permissions")}{" "}
          <span className="sp-pill-count">{assignments.length}</span>
        </button>
      </div>

      {loading && !snap ? (
        <ModuleSkeleton variant="dashboard" />
      ) : (
        <>
          {/* TAB 1: ORG CHART + EXTERNAL SUPPLIERS */}
          {activeTab === "chart" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div className="seg-group">
                  <button
                    type="button"
                    className={`seg-btn ${chartMode === "hierarchy" ? "active" : ""}`}
                    onClick={() => setChartMode("hierarchy")}
                  >
                    {tr("Vezetői hierarchia", "Reporting Hierarchy")}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${chartMode === "departments" ? "active" : ""}`}
                    onClick={() => setChartMode("departments")}
                  >
                    {tr("Osztályok szerint", "By Department")}
                  </button>
                </div>

                {departments.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <button
                      type="button"
                      className={`prj-preset-chip ${deptFilter === "all" ? "active" : ""}`}
                      onClick={() => setDeptFilter("all")}
                    >
                      {tr("Minden osztály", "All departments")}
                    </button>
                    {departments.map((d) => (
                      <button
                        key={d}
                        type="button"
                        className={`prj-preset-chip ${deptFilter === d ? "active" : ""}`}
                        onClick={() => setDeptFilter(deptFilter === d ? "all" : d)}
                      >
                        🏛 {d}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {orgTree.roots.length === 0 ? (
                <div className="sp-surface-card">
                  <div className="superapp-empty">
                    {tr(
                      "Még nincs munkatárs vagy tulajdonos az organigramban. Vedd fel az első vezetőt vagy munkatársat a fenti '+ Munkatárs' gombbal!",
                      "No employees or owners in the organigram yet. Add your first leader or employee with '+ Employee' above!"
                    )}
                  </div>
                </div>
              ) : chartMode === "hierarchy" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {orgTree.roots.map((root) => renderPersonNodeCard(root, 0))}
                </div>
              ) : (
                <div className="org-dept-grid">
                  {Array.from(
                    filteredPeople
                      .filter((p) => internalPeople.some((ip) => ip.id === p.id))
                      .reduce<Map<string, PersonDirectoryDto[]>>((acc, p) => {
                        const key = (p.department || "").trim() || tr("Osztály nélküli", "Unassigned Department");
                        const list = acc.get(key) || [];
                        list.push(p);
                        acc.set(key, list);
                        return acc;
                      }, new Map())
                      .entries()
                  ).map(([deptName, members]) => (
                    <div key={deptName} className="sp-surface-card">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <Building2 size={14} color="#2563eb" />
                          <span className="sp-ellipsis" title={deptName}>{deptName}</span>
                        </strong>
                        <span className="pill-badge">{members.length}</span>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {members.map((m) => renderPersonNodeCard(m, 0))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* External Suppliers Connected to Organization */}
              <div className="sp-surface-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Building2 size={15} color="#2563eb" />
                    {tr("Külső beszállítók & Partnerek a szervezetben", "External Suppliers & Partners")} (
                    {externalSuppliers.length})
                  </strong>
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={() => openCompanyModal(undefined, "supplier")}
                  >
                    <Plus size={12} /> {tr("Külső beszállító felvétele", "Add External Supplier")}
                  </button>
                </div>
                {externalSuppliers.length === 0 ? (
                  <div className="muted-sm">
                    {tr(
                      "Még nincs felvett külső beszállító cég.",
                      "No external supplier companies registered yet."
                    )}
                  </div>
                ) : (
                  <div className="org-supplier-grid">
                    {externalSuppliers.map((sup) => {
                      const supPeople = people.filter((p) => p.company_id === sup.id);
                      const supDevs = devicesForCompany(sup);
                      const supRoles = rolesForSubject(sup.id, sup.name, sup.email);
                      return (
                        <div key={sup.id} className="crm-rel-card" style={{ borderLeft: "3px solid #2563eb" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, minWidth: 0 }}>
                            <strong className="sp-ellipsis" title={sup.name} style={{ flex: 1 }}>{sup.name}</strong>
                            {sup.org_department && (
                              <span className="pill-badge sp-ellipsis-inline" title={sup.org_department} style={{ maxWidth: 140 }}>
                                {sup.org_department}
                              </span>
                            )}
                          </div>
                          <div className="muted-sm sp-ellipsis" title={`${sup.industry || tr("Külső partner", "External Partner")}${sup.tax_number ? ` · ${sup.tax_number}` : ""}`}>
                            {sup.industry || tr("Külső partner", "External Partner")}
                            {sup.tax_number ? ` · ${sup.tax_number}` : ""}
                          </div>
                          <div className="crm-chip-cloud">
                            <span className="pill-badge"><Users size={11} /> {supPeople.length}</span>
                            <span className="pill-badge"><Laptop size={11} /> {supDevs.length}</span>
                            <span className="pill-badge"><ShieldCheck size={11} /> {supRoles.length}</span>
                          </div>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() =>
                                openAddEmployeeModal({ companyId: sup.id, roleTag: "supplier" })
                              }
                            >
                              + {tr("Kapcsolattartó", "Contact")}
                            </button>
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => openGrantRoleModal(sup.id, sup.name, "supplier")}
                            >
                              RolePass
                            </button>
                            {onOpenContactsPass && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => onOpenContactsPass({ kind: "company", id: sup.id })}
                              >
                                ContactsPass ↗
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
          )}

          {/* TAB 2: DEVICES -> PEOPLE / COMPANY OWNERSHIP */}
          {activeTab === "devices" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {(snap?.unassigned_devices_count || 0) > 0 && (
                <div className="sp-surface-card" style={{ borderLeft: "4px solid #f59e0b" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <AlertTriangle size={16} color="#f59e0b" />
                    <strong>
                      {trf(
                        "{0} géphez még nincs kijelölt felelős tulajdonos!",
                        "{0} device(s) have no assigned owner yet!",
                        [snap?.unassigned_devices_count || 0]
                      )}
                    </strong>
                  </div>
                </div>
              )}

              {filteredDevices.length === 0 ? (
                <div className="sp-surface-card">
                  <div className="superapp-empty">
                    {tr("Nincs megjeleníthető gép.", "No devices found.")}
                  </div>
                </div>
              ) : (
                <div className="org-device-grid">
                  {filteredDevices.map((d) => {
                    const ownerPerson = d.owner_contact_id
                      ? personById.get(d.owner_contact_id)
                      : undefined;
                    const ownerCompany = d.owner_company_id
                      ? companyById.get(d.owner_company_id)
                      : undefined;
                    const isMob =
                      d.os.toLowerCase().includes("android") || d.os.toLowerCase().includes("ios");
                    const ownerRoles = ownerPerson
                      ? rolesForSubject(
                          ownerPerson.id,
                          ownerPerson.name,
                          ownerPerson.email,
                          ownerPerson.skillpass_id
                        )
                      : [];
                    return (
                      <div
                        key={d.id}
                        className="sp-surface-card org-device-card"
                        style={{ borderLeft: `3px solid ${d.color || "#2563eb"}` }}
                      >
                        <div className="org-device-card-head">
                          <span
                            className="sp-kit-icon-badge"
                            style={{
                              background: "rgba(37, 99, 235, 0.1)",
                              color: d.color || "#2563eb",
                            }}
                          >
                            {isMob ? <Smartphone size={16} /> : <Laptop size={16} />}
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <strong
                              className="sp-ellipsis"
                              title={d.custom_name || d.device_name}
                              style={{ fontSize: 14, lineHeight: 1.3 }}
                            >
                              {d.custom_name || d.device_name}
                            </strong>
                            <div
                              className="muted-sm sp-ellipsis"
                              title={`${d.device_name} · ${d.os || "OS"}`}
                            >
                              {d.device_name} · {d.os || "OS"}
                            </div>
                          </div>
                        </div>
                        <div className="org-device-card-actions">
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() => openDeviceAssignModal(d)}
                          >
                            {tr("Kiosztás", "Assign")}
                          </button>
                          {onOpenMonitorPass && (
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => onOpenMonitorPass(d.device_name)}
                            >
                              MonitorPass ↗
                            </button>
                          )}
                        </div>

                        <div className="crm-role-kv-grid">
                          <div>
                            <span className="muted-sm">{tr("Felelős személy:", "Owner person:")}</span>{" "}
                            <strong>
                              {ownerPerson ? (
                                <button
                                  type="button"
                                  className="crm-link-btn"
                                  onClick={() =>
                                    onOpenContactsPass?.({ kind: "person", id: ownerPerson.id })
                                  }
                                >
                                  {ownerPerson.name} ↗
                                </button>
                              ) : (
                                d.owner_name || d.owner_email || tr("Nincs kijelölve", "Unassigned")
                              )}
                            </strong>
                          </div>
                          <div>
                            <span className="muted-sm">{tr("Cég:", "Company:")}</span>{" "}
                            <strong>{ownerCompany?.name || "—"}</strong>
                          </div>
                          <div>
                            <span className="muted-sm">{tr("Csoport / Hely:", "Group / Location:")}</span>{" "}
                            <strong>
                              {[d.group_name, d.physical_location].filter(Boolean).join(" · ") || "—"}
                            </strong>
                          </div>
                          <div>
                            <span className="muted-sm">{tr("Aktív szerep:", "Active roles:")}</span>{" "}
                            <strong>
                              {ownerRoles.length > 0
                                ? ownerRoles.map((r) => r.role.name).join(", ")
                                : "—"}
                            </strong>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SUPPLIERS & COMPANIES */}
          {activeTab === "suppliers" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div className="seg-group">
                  <button
                    type="button"
                    className={`seg-btn ${companyFilterTab === "all" ? "active" : ""}`}
                    onClick={() => setCompanyFilterTab("all")}
                  >
                    {tr("Mind", "All")}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${companyFilterTab === "external" ? "active" : ""}`}
                    onClick={() => setCompanyFilterTab("external")}
                  >
                    {tr("Külső beszállítók & ügyfelek", "External Suppliers & Clients")}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${companyFilterTab === "internal" ? "active" : ""}`}
                    onClick={() => setCompanyFilterTab("internal")}
                  >
                    {tr("Saját cégek & csoport", "Own & Holding")}
                  </button>
                </div>
                <button
                  type="button"
                  className="btn-sm primary"
                  onClick={() => openCompanyModal(undefined, "supplier")}
                >
                  <Plus size={13} /> {tr("Új cég / beszállító", "New Company / Supplier")}
                </button>
              </div>

              {filteredCompanies.length === 0 ? (
                <div className="sp-surface-card">
                  <div className="superapp-empty">
                    {tr("Nincs a szűrésnek megfelelő cég.", "No companies match filters.")}
                  </div>
                </div>
              ) : (
                <div className="org-supplier-grid">
                  {filteredCompanies.map((c) => {
                    const kindMeta = COMPANY_KIND_BADGES[c.company_type];
                    const linkedPeople = people.filter((p) => p.company_id === c.id);
                    const linkedDevs = devicesForCompany(c);
                    const cRoles = rolesForSubject(c.id, c.name, c.email);
                    return (
                      <div key={c.id} className="sp-surface-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                          <div>
                            <strong style={{ fontSize: 15 }}>{c.name}</strong>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                              <span className="pill-badge ok">
                                {kindMeta ? tr(kindMeta.hu, kindMeta.en) : c.company_type}
                              </span>
                              {c.org_department && (
                                <span className="pill-badge">🏛 {c.org_department}</span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => openCompanyModal(c)}
                            title={tr("Szerkesztés", "Edit")}
                          >
                            <Edit3 size={14} />
                          </button>
                        </div>

                        <div className="muted-sm">
                          {[c.industry, c.tax_number, c.email].filter(Boolean).join(" · ") || "—"}
                        </div>

                        <div className="crm-chip-cloud">
                          <span className="pill-badge">👤 {linkedPeople.length}</span>
                          <span className="pill-badge">💻 {linkedDevs.length}</span>
                          <span className="pill-badge">🛡 {cRoles.length}</span>
                        </div>

                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() =>
                              openAddEmployeeModal({
                                companyId: c.id,
                                department: c.org_department,
                                roleTag: c.company_type === "supplier" ? "supplier" : "colleague",
                              })
                            }
                          >
                            <UserPlus size={12} /> {tr("Személy hozzáadása", "Add Person")}
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() =>
                              openGrantRoleModal(
                                c.id,
                                c.name,
                                c.company_type === "supplier" ? "supplier" : "owner_company"
                              )
                            }
                          >
                            <KeyRound size={12} /> RolePass
                          </button>
                          {onOpenContactsPass && (
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => onOpenContactsPass({ kind: "company", id: c.id })}
                            >
                              ContactsPass ↗
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: ROLEPASS PERMISSION MATRIX */}
          {activeTab === "permissions" && (
            <div className="sp-surface-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <div>
                  <strong>
                    {tr("RolePass Jogosultsági Összesítő az Organigramban", "RolePass Permissions Across Organization")}
                  </strong>
                  <div className="muted-sm">
                    {tr(
                      "Minden munkatárs, tulajdonos és külső beszállító gép-, tárhely-, AI- és moduljogosultsága egy helyen.",
                      "Unified view of machine, storage, AI quota & module permissions per member or supplier."
                    )}
                  </div>
                </div>
                {onOpenRolePass && (
                  <button type="button" className="btn-sm primary" onClick={onOpenRolePass}>
                    <ShieldCheck size={14} /> {tr("RolePass mátrix szerkesztése ↗", "Edit RolePass Matrix ↗")}
                  </button>
                )}
              </div>

              {filteredPeople.length === 0 ? (
                <div className="superapp-empty">
                  {tr("Nincs szereplő a listában.", "No organization members to display.")}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {filteredPeople.map((p) => {
                    const matched = rolesForSubject(p.id, p.name, p.email, p.skillpass_id);
                    const pDevs = devicesForPerson(p);
                    return (
                      <div key={p.id} className="crm-rel-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <strong>{p.name}</strong>
                            <span className="pill-badge">
                              {PERSON_ROLE_BADGES[p.role_tag]
                                ? tr(PERSON_ROLE_BADGES[p.role_tag].hu, PERSON_ROLE_BADGES[p.role_tag].en)
                                : p.role_tag}
                            </span>
                            {p.department && <span className="muted-sm">🏛 {p.department}</span>}
                            <span className="muted-sm">💻 {pDevs.length}</span>
                          </div>
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() =>
                              openGrantRoleModal(
                                p.id,
                                p.name,
                                p.role_tag === "owner" ? "owner_user" : "employee"
                              )
                            }
                          >
                            <Plus size={12} /> {tr("Szerepkör adása", "Grant Role")}
                          </button>
                        </div>

                        {matched.length === 0 ? (
                          <div className="muted-sm">
                            {tr("Még nincs RolePass szerepkör kiosztva.", "No RolePass role granted yet.")}
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                            {matched.map(({ assignment, role }) => {
                              const ml = MACHINE_LEVEL_LABELS[role.machine_access_level];
                              return (
                                <div
                                  key={assignment.id}
                                  className="prj-preset-chip active"
                                  style={{ display: "inline-flex", gap: 6, alignItems: "center" }}
                                >
                                  <span>
                                    🛡 <strong>{role.name}</strong> ·{" "}
                                    {ml ? tr(ml.hu, ml.en) : role.machine_access_level} ·{" "}
                                    {role.ai_model_allowed
                                      ? `${role.ai_daily_token_limit.toLocaleString(bcp47)} tok`
                                      : tr("AI tiltva", "No AI")}
                                  </span>
                                  <button
                                    type="button"
                                    className="crm-tag-remove"
                                    onClick={async () => {
                                      await api.deleteRoleAssignment(assignment.id);
                                      await loadAll();
                                      onShowToast(tr("Jogosultság visszavonva.", "Role revoked."));
                                    }}
                                    title={tr("Visszavonás", "Revoke")}
                                  >
                                    <X size={11} />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Modal 1: Add / Edit Employee or Contact + Role + Device */}
      {personModalOpen && (
        <div className="modal-backdrop" onClick={() => setPersonModalOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 600 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {editPersonId
                  ? tr("Szervezeti tag szerkesztése", "Edit Organization Member")
                  : tr("Új munkatárs / kapcsolat felvétele", "Add Employee / Contact")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setPersonModalOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSavePerson} className="task-modal-form">
              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>{tr("Név *", "Name *")}</span>
                  <input required value={pName} onChange={(e) => setPName(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Kapcsolat szerepe", "Role Type")}</span>
                  <select value={pRoleTag} onChange={(e) => setPRoleTag(e.target.value)}>
                    <option value="owner">{tr("Tulajdonos", "Owner")}</option>
                    <option value="colleague">{tr("Munkatárs", "Employee / Colleague")}</option>
                    <option value="supplier">{tr("Külső beszállító", "External Supplier")}</option>
                    <option value="partner">{tr("Partner", "Partner")}</option>
                    <option value="client">{tr("Ügyfél", "Client")}</option>
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>{tr("Pozíció az organigramban", "Organigram Position")}</span>
                  <input
                    value={pPosition}
                    onChange={(e) => setPPosition(e.target.value)}
                    placeholder={tr("pl. CEO / Rendszergazda", "e.g. CEO / SysAdmin")}
                  />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Osztály / Részleg", "Department")}</span>
                  <input
                    value={pDepartment}
                    onChange={(e) => setPDepartment(e.target.value)}
                    placeholder={tr("pl. IT / Vezetés / Pénzügy", "e.g. IT / Executive / Finance")}
                  />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Közvetlen felettes", "Direct Manager")}</span>
                  <select value={pManagerId} onChange={(e) => setPManagerId(e.target.value)}>
                    <option value="">{tr("— Felső vezetés / Nincs —", "— Top level / None —")}</option>
                    {people
                      .filter((x) => x.id !== editPersonId)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name} {x.org_position ? `(${x.org_position})` : ""}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>{tr("Cég", "Company")}</span>
                  <select value={pCompanyId} onChange={(e) => setPCompanyId(e.target.value)}>
                    <option value="">{tr("— Nincs cég —", "— No company —")}</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>{tr("E-mail", "Email")}</span>
                  <input value={pEmail} onChange={(e) => setPEmail(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Telefon", "Phone")}</span>
                  <input value={pPhone} onChange={(e) => setPPhone(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Azonnali RolePass szerepkör (opcionális)", "Immediate RolePass Grant (optional)")}</span>
                  <select value={pAssignRoleId} onChange={(e) => setPAssignRoleId(e.target.value)}>
                    <option value="">{tr("— Ne adjon most —", "— None now —")}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>{tr("Gép hozzárendelése (opcionális)", "Assign Machine (optional)")}</span>
                  <select value={pAssignDeviceKey} onChange={(e) => setPAssignDeviceKey(e.target.value)}>
                    <option value="">{tr("— Ne rendeljen most —", "— None now —")}</option>
                    {devices.map((d) => (
                      <option key={d.id} value={d.id || d.device_name}>
                        {d.custom_name || d.device_name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setPersonModalOpen(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  {tr("Mentés", "Save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Add / Edit External Supplier or Company */}
      {companyModalOpen && (
        <div className="modal-backdrop" onClick={() => setCompanyModalOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {editCompanyId
                  ? tr("Cég szerkesztése", "Edit Company")
                  : tr("Külső beszállító / cég felvétele", "Add External Supplier / Company")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setCompanyModalOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveCompany} className="task-modal-form">
              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>{tr("Cégnév *", "Company Name *")}</span>
                  <input required value={cName} onChange={(e) => setCName(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Típus", "Type")}</span>
                  <select value={cType} onChange={(e) => setCType(e.target.value)}>
                    <option value="supplier">{tr("Külső beszállító", "External Supplier")}</option>
                    <option value="partner">{tr("Külső partner", "External Partner")}</option>
                    <option value="client">{tr("Ügyfél", "Client")}</option>
                    <option value="own">{tr("Saját cég", "Own Company")}</option>
                    <option value="group">{tr("Cégcsoport", "Holding Group")}</option>
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>{tr("Kapcsolódó belső osztály", "Connected Department")}</span>
                  <input
                    value={cOrgDept}
                    onChange={(e) => setCOrgDept(e.target.value)}
                    placeholder={tr("pl. Könyvelés / IT", "e.g. Finance / IT")}
                  />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Adószám", "Tax ID")}</span>
                  <input value={cTax} onChange={(e) => setCTax(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Iparág / Tevékenység", "Industry")}</span>
                  <input value={cIndustry} onChange={(e) => setCIndustry(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("E-mail", "Email")}</span>
                  <input value={cEmail} onChange={(e) => setCEmail(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Telefon", "Phone")}</span>
                  <input value={cPhone} onChange={(e) => setCPhone(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Weboldal", "Website")}</span>
                  <input value={cWebsite} onChange={(e) => setCWebsite(e.target.value)} />
                </label>
              </div>
              <label className="task-modal-field">
                <span>{tr("Megjegyzés", "Notes")}</span>
                <textarea rows={2} value={cNotes} onChange={(e) => setCNotes(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setCompanyModalOpen(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  {tr("Mentés", "Save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3: Assign Device Owner */}
      {deviceModal && (
        <div className="modal-backdrop" onClick={() => setDeviceModal(null)}>
          <div className="modal-box" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {trf("Gép tulajdonosának kijelölése: {0}", "Assign Device Owner: {0}", [
                  deviceModal.custom_name || deviceModal.device_name,
                ])}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setDeviceModal(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveDeviceOwner} className="task-modal-form">
              <label className="task-modal-field">
                <span>{tr("Felelős személy (ContactsPass / Organigram)", "Owner Person")}</span>
                <select
                  value={devOwnerContactId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setDevOwnerContactId(pid);
                    const p = personById.get(pid);
                    if (p?.company_id && !devOwnerCompanyId) setDevOwnerCompanyId(p.company_id);
                  }}
                >
                  <option value="">{tr("— Nincs kijelölt személy —", "— Unassigned —")}</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.org_position ? `(${p.org_position})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="task-modal-field">
                <span>{tr("Cég / Beszállító", "Company / Supplier")}</span>
                <select
                  value={devOwnerCompanyId}
                  onChange={(e) => setDevOwnerCompanyId(e.target.value)}
                >
                  <option value="">{tr("— Nincs cég —", "— None —")}</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>{tr("Osztály / Gépcsoport", "Group / Department")}</span>
                  <input value={devGroupName} onChange={(e) => setDevGroupName(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Fizikai helyszín", "Physical Location")}</span>
                  <input value={devLocation} onChange={(e) => setDevLocation(e.target.value)} />
                </label>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setDeviceModal(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  {tr("Mentés", "Save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Grant RolePass Role */}
      {roleModalSubject && (
        <div className="modal-backdrop" onClick={() => setRoleModalSubject(null)}>
          <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{trf("RolePass kiosztás: {0}", "Grant RolePass Role: {0}", [roleModalSubject.label])}</h3>
              <button type="button" className="icon-btn" onClick={() => setRoleModalSubject(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleGrantRole} className="task-modal-form">
              <label className="task-modal-field">
                <span>{tr("RolePass szerepkör", "RolePass Role")}</span>
                <select required value={grantRoleId} onChange={(e) => setGrantRoleId(e.target.value)}>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="task-modal-field">
                <span>{tr("Megjegyzés", "Notes")}</span>
                <input value={grantNotes} onChange={(e) => setGrantNotes(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setRoleModalSubject(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  {tr("Kiosztás", "Grant")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
