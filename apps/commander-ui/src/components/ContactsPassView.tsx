import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  Filter,
  GitMerge,
  Globe,
  History,
  KeyRound,
  Landmark,
  Laptop,
  LayoutList,
  Mail,
  MessageSquare,
  Network,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Star,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { api, openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { ContactFormModal } from "./contacts/ContactFormModal";
import { CompanyFormModal } from "./contacts/CompanyFormModal";
import { ContactQrVcardModal } from "./contacts/ContactQrVcardModal";
import { ContactCrmTimelineTab } from "./contacts/ContactCrmTimelineTab";
import {
  ContactDuplicatesModal,
  ContactGroupManagerModal,
  ContactImportExportModal,
  ContactMergeModal,
  CustomFieldManagerModal,
} from "./contacts/ContactCrmModals";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";
import { exportContactsCsv } from "../utils/vcard";
import type {
  AgentDirectoryEntryDto,
  CompanyDto,
  ContactActivityDto,
  ContactsDirectoryDto,
  DeviceDirectoryDto,
  DuplicateContactClusterDto,
  PersonDirectoryDto,
  RoleAssignmentDto,
  RoleDefinitionDto,
  UpsertCompanyReq,
  UpsertPersonDirectoryReq,
} from "../types/api";

interface ContactsPassViewProps {
  isMobile?: boolean;
  focusTarget?: { kind: "company" | "person" | "agent"; id: string } | null;
  onOpenTalkPass?: () => void;
  onOpenAgentPass?: () => void;
  onOpenRolePass?: () => void;
  onOpenOrganigramPass?: () => void;
  onOpenMonitorPass?: (deviceKey?: string) => void;
  onOpenAnonimPass?: () => void;
  onOpenBrainPass?: () => void;
  onOpenConnectPass?: () => void;
  onOpenProjectPass?: () => void;
  onOpenNotesPass?: () => void;
  onOpenAutoPass?: () => void;
  onShowToast: (msg: string) => void;
}

type EntityKind = "company" | "person" | "agent";
type SelectedEntityRef = { kind: EntityKind; id: string } | null;
type PrimaryTab = "people" | "companies" | "agents" | "starred" | "devices" | "all";
type DirectoryLayout = "list" | "tree";
type SortMode = "alpha" | "starred" | "kind";
type DossierTab = "overview" | "crm" | "devices" | "permissions" | "anonim" | "history";

const STARRED_STORAGE_KEY = "skillpass_contacts_starred_v1";

const ALPHA_SCALE = [
  "★",
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "I",
  "J",
  "K",
  "L",
  "M",
  "N",
  "O",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "U",
  "V",
  "W",
  "X",
  "Y",
  "Z",
  "#",
] as const;

const COMPANY_TYPE_LABELS: Record<string, { labelHu: string; labelEn: string }> = {
  own: { labelHu: "Saját cég", labelEn: "Own Company" },
  group: { labelHu: "Cégcsoport / Holding", labelEn: "Group / Holding" },
  supplier: { labelHu: "Beszállító", labelEn: "Supplier" },
  client: { labelHu: "Ügyfél", labelEn: "Client" },
  partner: { labelHu: "Partner", labelEn: "Partner" },
};

const PERSON_ROLE_LABELS: Record<string, { labelHu: string; labelEn: string }> = {
  owner: { labelHu: "Tulajdonos", labelEn: "Owner" },
  colleague: { labelHu: "Munkatárs", labelEn: "Colleague" },
  supplier: { labelHu: "Beszállító", labelEn: "Supplier" },
  client: { labelHu: "Ügyfél", labelEn: "Client" },
  partner: { labelHu: "Partner", labelEn: "Partner" },
};

const MACHINE_ACCESS_SHORT: Record<string, { hu: string; en: string }> = {
  full_remote: { hu: "Teljes irányítás bárhol", en: "Full Control Anywhere" },
  full_lan_only: { hu: "Teljes LAN-on", en: "Full Control LAN" },
  read_all: { hu: "Csak olvasás", en: "Read Only" },
  presence_only: { hu: "Jelenlét", en: "Presence Only" },
  hidden: { hu: "Rejtett", en: "Hidden" },
};

const STORAGE_SCOPE_SHORT: Record<string, { hu: string; en: string }> = {
  all_drives: { hu: "Összes meghajtó", en: "All Drives" },
  specific_drives: { hu: "Kijelölt meghajtók", en: "Specific Drives" },
  single_folder: { hu: "Egy mappa", en: "Single Folder" },
  multi_folder: { hu: "Több mappa", en: "Multiple Folders" },
  single_file: { hu: "Egy fájl", en: "Single File" },
  multi_file: { hu: "Kijelölt fájlok", en: "Multiple Files" },
  none: { hu: "Nincs fájlelérés", en: "No File Access" },
};

function starKey(kind: EntityKind, id: string): string {
  return `${kind}:${id}`;
}

function alphaBucket(name: string): string {
  const clean = name
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  if (!clean) return "#";
  const ch = clean[0];
  return ch >= "A" && ch <= "Z" ? ch : "#";
}

function avatarInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ""}${parts[1][0] || ""}`.toUpperCase();
}

function avatarGradient(kind: EntityKind, name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  if (kind === "company") {
    const palettes = [
      "linear-gradient(135deg, #2563eb, #4f46e5)",
      "linear-gradient(135deg, #0284c7, #2563eb)",
      "linear-gradient(135deg, #1d4ed8, #0f766e)",
    ];
    return palettes[hash % palettes.length];
  }
  if (kind === "agent") {
    const palettes = [
      "linear-gradient(135deg, #7c3aed, #db2777)",
      "linear-gradient(135deg, #6d28d9, #2563eb)",
      "linear-gradient(135deg, #9333ea, #e11d48)",
    ];
    return palettes[hash % palettes.length];
  }
  const palettes = [
    "linear-gradient(135deg, #059669, #0d9488)",
    "linear-gradient(135deg, #10b981, #0284c7)",
    "linear-gradient(135deg, #0d9488, #2563eb)",
  ];
  return palettes[hash % palettes.length];
}

function splitCsv(s: string): string[] {
  return Array.from(
    new Set(
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    )
  );
}

function loadStarredSet(): Set<string> {
  try {
    const raw = window.localStorage.getItem(STARRED_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

interface UnifiedRow {
  kind: EntityKind;
  id: string;
  name: string;
  subtitle: string;
  companyId: string;
  department: string;
  orgPosition: string;
  roleTag: string;
  orgIds: string[];
  tags: string[];
  groups: string[];
  companyType?: string;
  email?: string;
  phone?: string;
  company?: CompanyDto;
  person?: PersonDirectoryDto;
  agent?: AgentDirectoryEntryDto;
}

export const ContactsPassView: React.FC<ContactsPassViewProps> = ({
  isMobile = false,
  focusTarget = null,
  onOpenTalkPass,
  onOpenAgentPass,
  onOpenRolePass,
  onOpenOrganigramPass,
  onOpenMonitorPass,
  onOpenAnonimPass,
  onOpenBrainPass,
  onOpenConnectPass,
  onOpenProjectPass,
  onOpenNotesPass,
  onOpenAutoPass,
  onShowToast,
}) => {
  const { tr, bcp47, trf } = useI18n();

  const companyTypeLabel = useCallback(
    (t: string) => {
      const m = COMPANY_TYPE_LABELS[t];
      return m ? tr(m.labelHu, m.labelEn) : t;
    },
    [tr]
  );

  const personRoleLabel = useCallback(
    (r: string) => {
      const m = PERSON_ROLE_LABELS[r];
      return m ? tr(m.labelHu, m.labelEn) : r;
    },
    [tr]
  );

  const initialCache = useMemo(
    () =>
      readViewCache<{
        dir: ContactsDirectoryDto | null;
        devices: DeviceDirectoryDto[];
        roles: RoleDefinitionDto[];
        assignments: RoleAssignmentDto[];
      }>("contactspass_v2"),
    []
  );

  const [dir, setDir] = useState<ContactsDirectoryDto | null>(() => initialCache?.dir ?? null);
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>(() => initialCache?.devices ?? []);
  const [roles, setRoles] = useState<RoleDefinitionDto[]>(() => initialCache?.roles ?? []);
  const [assignments, setAssignments] = useState<RoleAssignmentDto[]>(
    () => initialCache?.assignments ?? []
  );
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));

  // Top Tabs, Collapsible Filter Drawer & Search
  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>("people");
  const [personRoleFilter, setPersonRoleFilter] = useState<string>("all");
  const [companyTypeFilter, setCompanyTypeFilter] = useState<string>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedCompanyFilter, setSelectedCompanyFilter] = useState<string>("all");
  const [selectedDeptFilter, setSelectedDeptFilter] = useState<string>("all");
  const [selectedRoleFilter, setSelectedRoleFilter] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [selectedGroup, setSelectedGroup] = useState<string>("all");
  const [selectedCrmStage, setSelectedCrmStage] = useState<string>("all");
  const [onlyOverdueFollowup, setOnlyOverdueFollowup] = useState(false);
  const [onlyOrgLinked, setOnlyOrgLinked] = useState(false);
  const [search, setSearch] = useState("");
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  const [layout, setLayout] = useState<DirectoryLayout>("list");
  const [sortBy, setSortBy] = useState<SortMode>("alpha");

  // Selection, Mobile Detail Back & 360 Activity
  const [selected, setSelected] = useState<SelectedEntityRef>(() => focusTarget ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(Boolean(focusTarget));
  const [dossierTab, setDossierTab] = useState<DossierTab>("overview");
  const [activity, setActivity] = useState<ContactActivityDto | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [starred, setStarred] = useState<Set<string>>(() => loadStarredSet());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Quick inline actions in Dossier
  const [inlineTagText, setInlineTagText] = useState("");
  const [inlineGroupText, setInlineGroupText] = useState("");
  const [assignRoleId, setAssignRoleId] = useState("");
  const [assignDeviceKey, setAssignDeviceKey] = useState("");
  const [historyFilter, setHistoryFilter] = useState<
    "all" | "conversations" | "projects" | "notes" | "shares" | "audit"
  >("all");

  // Device customization modal
  const [editingDevice, setEditingDevice] = useState<DeviceDirectoryDto | null>(null);
  const [devCustomName, setDevCustomName] = useState("");
  const [devColor, setDevColor] = useState("#1d6fe0");
  const [devNotes, setDevNotes] = useState("");

  // Enterprise CRM Modals, Bulk Selection & Secrets Reveal
  const [companyDraft, setCompanyDraft] = useState<{ initial: CompanyDto | null } | null>(null);
  const [personDraft, setPersonDraft] = useState<{
    initial: PersonDirectoryDto | null;
    prefillCompanyId?: string;
    prefillManagerId?: string;
  } | null>(null);
  const [qrTarget, setQrTarget] = useState<{
    person?: PersonDirectoryDto | null;
    company?: CompanyDto | null;
  } | null>(null);
  const [customFieldsOpen, setCustomFieldsOpen] = useState(false);
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const [mergeModalIds, setMergeModalIds] = useState<string[] | null>(null);
  const [duplicatesList, setDuplicatesList] = useState<DuplicateContactClusterDto[] | null>(null);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [revealedSecrets, setRevealedSecrets] = useState<Set<string>>(() => new Set());

  // Agent meta modal
  const [editingAgent, setEditingAgent] = useState<AgentDirectoryEntryDto | null>(null);
  const [agCompanyId, setAgCompanyId] = useState("");
  const [agOrgIds, setAgOrgIds] = useState("");
  const [agTags, setAgTags] = useState("");
  const [agGroups, setAgGroups] = useState("");
  const [agNotes, setAgNotes] = useState("");

  const letterRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [d, devs, rls, asgns] = await Promise.all([
        api.getContactsDirectory(),
        api.listDevices().catch(() => [] as DeviceDirectoryDto[]),
        api.listRoles().catch(() => [] as RoleDefinitionDto[]),
        api.listRoleAssignments().catch(() => [] as RoleAssignmentDto[]),
      ]);
      setDir(d);
      setDevices(devs);
      setRoles(rls);
      setAssignments(asgns);
      hasCacheRef.current = true;
      writeViewCache("contactspass_v2", {
        dir: d,
        devices: devs,
        roles: rls,
        assignments: asgns,
      });
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel("skillpass-contacts-sync");
      bc.onmessage = () => {
        void loadAll();
      };
    } catch {
      // BroadcastChannel unavailable
    }
    return () => {
      bc?.close();
    };
  }, [loadAll]);

  useEffect(() => {
    if (!focusTarget) return;
    setSelected(focusTarget);
    if (focusTarget.kind === "company") setPrimaryTab("companies");
    else if (focusTarget.kind === "agent") setPrimaryTab("agents");
    else setPrimaryTab("people");
    setActiveLetter(null);
    setMobileDetailOpen(true);
  }, [focusTarget]);

  const allCompanies = useMemo(() => dir?.companies ?? [], [dir]);
  const allPeople = useMemo(() => dir?.people ?? [], [dir]);
  const companies = useMemo(() => allCompanies.filter((c) => !c.merged_into_id), [allCompanies]);
  const people = useMemo(() => allPeople.filter((p) => !p.merged_into_id), [allPeople]);
  const agents = useMemo(() => dir?.agents ?? [], [dir]);
  const allTags = useMemo(() => dir?.all_tags ?? [], [dir]);
  const allGroups = useMemo(() => dir?.all_groups ?? [], [dir]);
  const customFieldDefs = useMemo(() => dir?.custom_field_defs ?? [], [dir]);
  const groupCatalog = useMemo(() => dir?.group_catalog ?? [], [dir]);
  const duplicatesCount = dir?.duplicates_count ?? 0;

  const companyById = useMemo(() => {
    const map = new Map<string, CompanyDto>();
    for (const c of allCompanies) map.set(c.id, c);
    return map;
  }, [allCompanies]);

  const personById = useMemo(() => {
    const map = new Map<string, PersonDirectoryDto>();
    for (const p of allPeople) map.set(p.id, p);
    return map;
  }, [allPeople]);

  const allDepartments = useMemo(() => {
    const s = new Set<string>();
    for (const p of people) {
      if (p.department?.trim()) s.add(p.department.trim());
    }
    for (const c of companies) {
      if (c.org_department?.trim()) s.add(c.org_department.trim());
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b, bcp47));
  }, [people, companies, bcp47]);

  const subjectRoleMap = useMemo(() => {
    const bySubject = new Map<string, Set<string>>();
    for (const a of assignments) {
      const keys = [a.subject_id, a.subject_label]
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      for (const k of keys) {
        let s = bySubject.get(k);
        if (!s) {
          s = new Set<string>();
          bySubject.set(k, s);
        }
        s.add(a.role_id);
      }
    }
    return bySubject;
  }, [assignments]);

  const loadActivity = useCallback(async (sel: SelectedEntityRef) => {
    if (!sel) {
      setActivity(null);
      return;
    }
    setActivityLoading(true);
    try {
      const res = await api.getContactActivity(sel.kind, sel.id);
      setActivity(res);
    } catch {
      setActivity(null);
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    setInlineTagText("");
    setInlineGroupText("");
    void loadActivity(selected);
  }, [selected, loadActivity]);

  const toggleStar = (kind: EntityKind, id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const k = starKey(kind, id);
    setStarred((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      try {
        window.localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const copyText = async (value: string, label: string, badgeKey?: string) => {
    if (!value.trim()) return;
    try {
      await navigator.clipboard?.writeText(value);
      if (badgeKey) {
        setCopiedKey(badgeKey);
        window.setTimeout(() => setCopiedKey(null), 1400);
      }
      onShowToast(trf("{0} vágólapra másolva.", "{0} copied to clipboard.", [label]));
    } catch {
      onShowToast(trf("Nem sikerült másolni: {0}", "Failed to copy: {0}", [label]));
    }
  };

  const allUnified = useMemo<UnifiedRow[]>(() => {
    const list: UnifiedRow[] = [];
    for (const c of companies) {
      list.push({
        kind: "company",
        id: c.id,
        name: c.name,
        subtitle:
          [companyTypeLabel(c.company_type), c.org_department || c.industry]
            .filter(Boolean)
            .join(" · ") || tr("Cégprofil", "Company Profile"),
        companyId: c.id,
        department: c.org_department || "",
        orgPosition: "",
        roleTag: c.company_type,
        orgIds: c.skillpass_org_id ? [c.skillpass_org_id] : [],
        tags: c.tags,
        groups: c.groups,
        companyType: c.company_type,
        email: c.email,
        phone: c.phone,
        company: c,
      });
    }
    for (const p of people) {
      const coName = p.company_id ? companyById.get(p.company_id)?.name || p.company : p.company;
      list.push({
        kind: "person",
        id: p.id,
        name: p.name,
        subtitle:
          [p.org_position || p.title || personRoleLabel(p.role_tag), coName || p.department]
            .filter(Boolean)
            .join(" · ") || p.email,
        companyId: p.company_id,
        department: p.department || "",
        orgPosition: p.org_position || p.title || "",
        roleTag: p.role_tag,
        orgIds: p.organization_ids,
        tags: p.tags,
        groups: p.groups,
        email: p.email,
        phone: p.phone,
        person: p,
      });
    }
    for (const a of agents) {
      const coName = a.company_id ? companyById.get(a.company_id)?.name : "";
      list.push({
        kind: "agent",
        id: a.id,
        name: a.name,
        subtitle:
          [a.provider, a.model_name || tr("alapmodell", "default model"), coName]
            .filter(Boolean)
            .join(" · ") || "AgentPass AI",
        companyId: a.company_id,
        department: "",
        orgPosition: "",
        roleTag: "agent",
        orgIds: a.organization_ids,
        tags: a.tags,
        groups: a.groups,
        agent: a,
      });
    }
    return list;
  }, [companies, people, agents, companyById, companyTypeLabel, personRoleLabel, tr]);

  const tabCounts = useMemo(() => {
    const starredCount = allUnified.filter((u) => starred.has(starKey(u.kind, u.id))).length;
    return {
      people: people.length,
      companies: companies.length,
      agents: agents.length,
      starred: starredCount,
      devices: devices.length,
      all: allUnified.length,
    };
  }, [allUnified, people.length, companies.length, agents.length, devices.length, starred]);

  // Base filtered rows BEFORE single-letter isolation (so A–Z scale knows every available letter!)
  const preLetterRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allUnified.filter((u) => {
      if (primaryTab === "people" && u.kind !== "person") return false;
      if (primaryTab === "companies" && u.kind !== "company") return false;
      if (primaryTab === "agents" && u.kind !== "agent") return false;
      if (primaryTab === "starred" && !starred.has(starKey(u.kind, u.id))) return false;

      if (primaryTab === "people" && personRoleFilter !== "all") {
        if (u.kind !== "person" || u.roleTag !== personRoleFilter) return false;
      }
      if (primaryTab === "companies" && companyTypeFilter !== "all") {
        if (u.kind !== "company" || u.companyType !== companyTypeFilter) return false;
      }
      if (selectedCompanyFilter !== "all" && u.companyId !== selectedCompanyFilter) return false;
      if (selectedDeptFilter !== "all" && u.department !== selectedDeptFilter) return false;
      if (selectedTag !== "all" && !u.tags.includes(selectedTag)) return false;
      if (selectedGroup !== "all" && !u.groups.includes(selectedGroup)) return false;
      if (selectedCrmStage !== "all") {
        const st = u.person?.crm_stage || u.company?.crm_stage || "active";
        if (st !== selectedCrmStage) return false;
      }
      if (onlyOverdueFollowup) {
        const due = u.person?.next_followup_ms || u.company?.next_followup_ms || 0;
        if (!due || due > Date.now()) return false;
      }
      if (onlyOrgLinked && u.orgIds.length === 0) return false;

      if (selectedRoleFilter !== "all") {
        const candidateKeys = [u.id, u.email || "", u.name, u.person?.skillpass_id || ""]
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean);
        const matchesRole = candidateKeys.some((k) => subjectRoleMap.get(k)?.has(selectedRoleFilter));
        if (!matchesRole) return false;
      }

      if (!q) return true;
      const haystack = [
        u.name,
        u.subtitle,
        u.department,
        u.orgPosition,
        u.email || "",
        u.phone || "",
        u.tags.join(" "),
        u.groups.join(" "),
        u.orgIds.join(" "),
        u.company?.short_name || "",
        u.company?.tax_number || "",
        u.company?.eu_vat_number || "",
        u.company?.registration_number || "",
        u.company?.teaor_primary || "",
        u.company?.bank_iban || "",
        u.company?.skillpass_org_name || "",
        u.person?.skillpass_id || "",
        (u.person?.extra_emails || []).join(" "),
        (u.person?.extra_phones || []).join(" "),
        u.person?.whatsapp || "",
        u.person?.telegram || "",
        u.person?.notes || u.company?.notes || u.agent?.notes || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [
    allUnified,
    primaryTab,
    personRoleFilter,
    companyTypeFilter,
    selectedCompanyFilter,
    selectedDeptFilter,
    selectedTag,
    selectedGroup,
    selectedCrmStage,
    onlyOverdueFollowup,
    onlyOrgLinked,
    selectedRoleFilter,
    subjectRoleMap,
    starred,
    search,
  ]);

  const availableLetters = useMemo(() => {
    const s = new Set<string>();
    for (const r of preLetterRows) {
      if (starred.has(starKey(r.kind, r.id))) s.add("★");
      s.add(alphaBucket(r.name));
    }
    return s;
  }, [preLetterRows, starred]);

  const filteredRows = useMemo(() => {
    let out = [...preLetterRows];
    if (activeLetter === "★") {
      out = out.filter((u) => starred.has(starKey(u.kind, u.id)));
    } else if (activeLetter) {
      out = out.filter((u) => alphaBucket(u.name) === activeLetter);
    }

    out.sort((a, b) => {
      if (sortBy === "starred") {
        const sa = starred.has(starKey(a.kind, a.id)) ? 0 : 1;
        const sb = starred.has(starKey(b.kind, b.id)) ? 0 : 1;
        if (sa !== sb) return sa - sb;
      } else if (sortBy === "kind") {
        const order: Record<EntityKind, number> = { person: 0, company: 1, agent: 2 };
        if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
      }
      return a.name.localeCompare(b.name, bcp47);
    });
    return out;
  }, [preLetterRows, activeLetter, sortBy, starred, bcp47]);

  // Group sorted rows by initial letter for phone-book section dividers
  const letterGroups = useMemo(() => {
    const groups: Array<{ letter: string; rows: UnifiedRow[] }> = [];
    const byLetter = new Map<string, UnifiedRow[]>();
    for (const r of filteredRows) {
      const b = alphaBucket(r.name);
      const arr = byLetter.get(b);
      if (arr) arr.push(r);
      else {
        const next = [r];
        byLetter.set(b, next);
        groups.push({ letter: b, rows: next });
      }
    }
    if (sortBy === "alpha") {
      groups.sort((a, b) => {
        if (a.letter === "#") return 1;
        if (b.letter === "#") return -1;
        return a.letter.localeCompare(b.letter, "en");
      });
    }
    return groups;
  }, [filteredRows, sortBy]);

  useEffect(() => {
    if (filteredRows.length === 0) return;
    const stillVisible =
      selected && filteredRows.some((r) => r.kind === selected.kind && r.id === selected.id);
    if (!stillVisible && !isMobile) {
      setSelected({ kind: filteredRows[0].kind, id: filteredRows[0].id });
    }
  }, [filteredRows, selected, isMobile]);

  const activeCompany = useMemo(
    () => (selected?.kind === "company" ? companies.find((c) => c.id === selected.id) || null : null),
    [selected, companies]
  );
  const activePerson = useMemo(
    () => (selected?.kind === "person" ? people.find((p) => p.id === selected.id) || null : null),
    [selected, people]
  );
  const activeAgent = useMemo(
    () => (selected?.kind === "agent" ? agents.find((a) => a.id === selected.id) || null : null),
    [selected, agents]
  );

  const selectEntity = (kind: EntityKind, id: string) => {
    setSelected({ kind, id });
    setMobileDetailOpen(true);
  };

  const handleScaleClick = (letter: string) => {
    if (activeLetter === letter) {
      setActiveLetter(null);
      return;
    }
    if (!availableLetters.has(letter)) return;
    setActiveLetter(letter);
    const node = letterRefs.current[letter];
    if (node) node.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const activeAdvancedFilterCount = useMemo(() => {
    let n = 0;
    if (selectedCompanyFilter !== "all") n += 1;
    if (selectedDeptFilter !== "all") n += 1;
    if (selectedRoleFilter !== "all") n += 1;
    if (selectedTag !== "all") n += 1;
    if (selectedGroup !== "all") n += 1;
    if (selectedCrmStage !== "all") n += 1;
    if (onlyOverdueFollowup) n += 1;
    if (onlyOrgLinked) n += 1;
    if (activeLetter) n += 1;
    return n;
  }, [
    selectedCompanyFilter,
    selectedDeptFilter,
    selectedRoleFilter,
    selectedTag,
    selectedGroup,
    selectedCrmStage,
    onlyOverdueFollowup,
    onlyOrgLinked,
    activeLetter,
  ]);

  const resetAllFilters = () => {
    setPersonRoleFilter("all");
    setCompanyTypeFilter("all");
    setSelectedCompanyFilter("all");
    setSelectedDeptFilter("all");
    setSelectedRoleFilter("all");
    setSelectedTag("all");
    setSelectedGroup("all");
    setSelectedCrmStage("all");
    setOnlyOverdueFollowup(false);
    setOnlyOrgLinked(false);
    setActiveLetter(null);
    setSearch("");
  };

  // Modals openers & save handlers
  const openCompanyEditor = (c?: CompanyDto) => {
    setCompanyDraft({ initial: c || null });
  };

  const handleSaveCompanyFromModal = async (req: UpsertCompanyReq) => {
    try {
      const saved = await api.upsertCompany(req);
      await loadAll();
      selectEntity("company", saved.id);
      onShowToast(
        req.id
          ? tr("Cégprofil frissítve.", "Company profile updated.")
          : tr("Új cég létrehozva.", "New company created.")
      );
    } catch (err) {
      onShowToast(String(err));
      throw err;
    }
  };

  const openPersonEditor = (
    p?: PersonDirectoryDto,
    prefillCompanyId?: string,
    prefillManagerId?: string
  ) => {
    setPersonDraft({ initial: p || null, prefillCompanyId, prefillManagerId });
  };

  const handleSavePersonFromModal = async (req: UpsertPersonDirectoryReq) => {
    try {
      const saved = await api.upsertPersonDirectory(req);
      await loadAll();
      selectEntity("person", saved.id);
      onShowToast(
        req.id
          ? tr("Kapcsolat frissítve.", "Contact updated.")
          : tr("Új személy mentve.", "New person saved.")
      );
    } catch (err) {
      onShowToast(String(err));
      throw err;
    }
  };

  const openAgentMetaEditor = (a: AgentDirectoryEntryDto) => {
    setEditingAgent(a);
    setAgCompanyId(a.company_id || "");
    setAgOrgIds((a.organization_ids || []).join(", "));
    setAgTags((a.tags || []).join(", "));
    setAgGroups((a.groups || []).join(", "));
    setAgNotes(a.notes || "");
  };

  const handleSaveAgentMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAgent) return;
    try {
      await api.saveAgentContactMeta(editingAgent.id, {
        company_id: agCompanyId,
        organization_ids: splitCsv(agOrgIds),
        tags: splitCsv(agTags),
        groups: splitCsv(agGroups),
        notes: agNotes,
      });
      const agentId = editingAgent.id;
      setEditingAgent(null);
      await loadAll();
      selectEntity("agent", agentId);
      onShowToast(
        tr(
          "Agent címkék és szervezeti hozzárendelés mentve.",
          "Agent tags and organization assignment saved."
        )
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const mutateEntityTagsGroups = async (
    mode: "tags" | "groups",
    action: "add" | "remove",
    token: string
  ) => {
    const clean = token.trim().replace(/^#/, "");
    if (!clean || !selected) return;

    try {
      if (selected.kind === "company" && activeCompany) {
        await api.bulkUpdateContacts({
          entity_kind: "company",
          ids: [activeCompany.id],
          add_tags: mode === "tags" && action === "add" ? [clean] : [],
          remove_tags: mode === "tags" && action === "remove" ? [clean] : [],
          add_groups: mode === "groups" && action === "add" ? [clean] : [],
          remove_groups: mode === "groups" && action === "remove" ? [clean] : [],
        });
      } else if (selected.kind === "person" && activePerson) {
        await api.bulkUpdateContacts({
          entity_kind: "person",
          ids: [activePerson.id],
          add_tags: mode === "tags" && action === "add" ? [clean] : [],
          remove_tags: mode === "tags" && action === "remove" ? [clean] : [],
          add_groups: mode === "groups" && action === "add" ? [clean] : [],
          remove_groups: mode === "groups" && action === "remove" ? [clean] : [],
        });
      } else if (selected.kind === "agent" && activeAgent) {
        const curTags = [...activeAgent.tags];
        const curGroups = [...activeAgent.groups];
        const target = mode === "tags" ? curTags : curGroups;
        const nextList =
          action === "add"
            ? Array.from(new Set([...target, clean]))
            : target.filter((x) => x !== clean);
        await api.saveAgentContactMeta(activeAgent.id, {
          company_id: activeAgent.company_id,
          organization_ids: activeAgent.organization_ids,
          tags: mode === "tags" ? nextList : curTags,
          groups: mode === "groups" ? nextList : curGroups,
          notes: activeAgent.notes,
        });
      }
      if (mode === "tags") setInlineTagText("");
      else setInlineGroupText("");
      await loadAll();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleAssignRoleToSelected = async () => {
    if (!selected || !assignRoleId) return;
    const roleDef = roles.find((r) => r.id === assignRoleId);
    const subjectLabel =
      activePerson?.name || activeCompany?.name || activeAgent?.name || selected.id;
    const subjectType =
      selected.kind === "agent"
        ? "ai_agent"
        : selected.kind === "company"
          ? activeCompany?.company_type === "supplier"
            ? "supplier"
            : activeCompany?.company_type === "own"
              ? "owner_company"
              : "client"
          : activePerson?.role_tag === "owner"
            ? "owner_user"
            : activePerson?.role_tag === "supplier"
              ? "supplier"
              : activePerson?.role_tag === "client"
                ? "client"
                : "employee";
    try {
      await api.saveRoleAssignment({
        role_id: assignRoleId,
        subject_type: roleDef?.subject_type || subjectType,
        subject_id: selected.id,
        subject_label: subjectLabel,
        machine_ids: [],
        workspace_ids: [],
        channel_ids: [],
      });
      setAssignRoleId("");
      await Promise.all([loadAll(), loadActivity(selected)]);
      onShowToast(tr("RolePass szerepkör hozzárendelve.", "RolePass role assigned."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleAssignDeviceToSelected = async () => {
    if (!selected || !assignDeviceKey) return;
    const dev = devices.find(
      (d) => d.id === assignDeviceKey || d.device_name === assignDeviceKey
    );
    if (!dev) return;
    try {
      await api.organigramAssignDevice({
        id: dev.id,
        device_name: dev.device_name,
        owner_contact_id: selected.kind === "person" ? selected.id : "",
        owner_company_id:
          selected.kind === "company"
            ? selected.id
            : activePerson?.company_id || "",
        owner_name: activePerson?.name || activeCompany?.name || dev.owner_name,
      });
      setAssignDeviceKey("");
      await Promise.all([loadAll(), loadActivity(selected)]);
      onShowToast(
        trf("Gép hozzárendelve: {0}", "Device assigned: {0}", [
          dev.custom_name || dev.device_name,
        ])
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  // Export utilities (vCard)

  const exportPersonVcard = (p: PersonDirectoryDto) => {
    const coName = p.company_id ? companyById.get(p.company_id)?.name || p.company : p.company;
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${p.name}`,
      coName ? `ORG:${coName}` : "",
      p.org_position || p.title ? `TITLE:${p.org_position || p.title}` : "",
      p.email ? `EMAIL;TYPE=INTERNET:${p.email}` : "",
      p.phone ? `TEL;TYPE=CELL:${p.phone}` : "",
      p.notes ? `NOTE:${p.notes.replace(/\r?\n/g, "\\n")}` : "",
      "END:VCARD",
    ]
      .filter(Boolean)
      .join("\r\n");
    const blob = new Blob([vcf], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${p.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "contact"}.vcf`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(trf("vCard (.vcf) letöltve: {0}", "vCard (.vcf) downloaded: {0}", [p.name]));
  };

  // Hierarchical tree roots for "Cégfa" layout
  const treeRoots = useMemo(() => {
    const childMap = new Map<string, CompanyDto[]>();
    const roots: CompanyDto[] = [];
    for (const c of companies) {
      if (c.parent_company_id && companyById.has(c.parent_company_id)) {
        const arr = childMap.get(c.parent_company_id) || [];
        arr.push(c);
        childMap.set(c.parent_company_id, arr);
      } else {
        roots.push(c);
      }
    }
    return { roots, childMap };
  }, [companies, companyById]);

  const renderCompanyTreeNode = (c: CompanyDto, depth = 0): React.ReactNode => {
    const children = treeRoots.childMap.get(c.id) || [];
    const linkedPeople = people.filter((p) => p.company_id === c.id).length;
    const isSel = selected?.kind === "company" && selected.id === c.id;
    return (
      <div key={c.id} className="crm-tree-branch" style={{ marginLeft: depth > 0 ? 14 : 0 }}>
        <button
          type="button"
          className={`crm-tree-node ${isSel ? "selected" : ""}`}
          onClick={() => selectEntity("company", c.id)}
        >
          <span className="crm-avatar sm" style={{ background: avatarGradient("company", c.name) }}>
            {avatarInitials(c.name)}
          </span>
          <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
            <div className="crm-row-title">{c.name}</div>
            <div className="crm-row-sub">
              {companyTypeLabel(c.company_type)} · {linkedPeople}
            </div>
          </div>
        </button>
        {children.length > 0 && (
          <div className="crm-tree-children">
            {children.map((ch) => renderCompanyTreeNode(ch, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const formatTs = (ms: number) =>
    ms > 0 ? new Date(ms).toLocaleString(bcp47, { dateStyle: "short", timeStyle: "short" }) : "—";

  const showDirectoryPane = !isMobile || !mobileDetailOpen;
  const showDossierPane = !isMobile || mobileDetailOpen;

  const activeName =
    activeCompany?.name || activePerson?.name || activeAgent?.name || "";
  const activeManager =
    activePerson?.manager_contact_id ? personById.get(activePerson.manager_contact_id) : undefined;
  const activeSubordinates = useMemo(
    () =>
      activePerson ? people.filter((p) => p.manager_contact_id === activePerson.id) : [],
    [activePerson, people]
  );

  const openAppForId = (appId: string) => {
    if (appId === "monitorpass") onOpenMonitorPass?.();
    else if (appId === "rolepass") onOpenRolePass?.();
    else if (appId === "anonimpass") onOpenAnonimPass?.();
    else if (appId === "brainpass") onOpenBrainPass?.();
    else if (appId === "talkpass") onOpenTalkPass?.();
    else if (appId === "connectpass") onOpenConnectPass?.();
    else if (appId === "projectpass") onOpenProjectPass?.();
    else if (appId === "notespass") onOpenNotesPass?.();
    else if (appId === "agentpass") onOpenAgentPass?.();
    else if (appId === "organigrampass") onOpenOrganigramPass?.();
  };

  return (
    <div className="suite-page">
      {/* Unified Header + Top Search + Collapsible Filter Trigger */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="contactspass" size="lg" />
          <div>
            <h2>ContactsPass</h2>
            <p className="muted-sm">
              {tr(
                "A–Z telefonkönyv, 360°-os partner/munkatárs adatlap, RolePass jogosultságok, gépek, anonimizált szerződések és app-előzmények",
                "A–Z directory, 360° people & company dossier, RolePass permissions, devices, anonymized contracts & app history"
              )}
            </p>
          </div>
        </div>

        <div className="sp-mod-actions">
          <div className="superapp-search" style={{ minWidth: isMobile ? 160 : 210 }}>
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Keresés név, cég, pozíció...", "Search name, company, position...")}
            />
            {search && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSearch("")}
                title={tr("Keresés törlése", "Clear search")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={`btn-sm ${filtersOpen || activeAdvancedFilterCount > 0 ? "primary" : ""}`}
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <Filter size={13} /> {tr("Szűrők", "Filters")}
            {activeAdvancedFilterCount > 0 && (
              <span className="pill-badge">{activeAdvancedFilterCount}</span>
            )}
            {filtersOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          <button type="button" className="btn-sm primary" onClick={() => openPersonEditor()}>
            <UserPlus size={14} /> {tr("+ Személy", "+ Person")}
          </button>
          <button type="button" className="btn-sm" onClick={() => openCompanyEditor()}>
            <Building2 size={14} /> {tr("+ Cég", "+ Company")}
          </button>
          <button type="button" className="btn-sm" onClick={() => setGroupsModalOpen(true)}>
            <Users size={13} /> {tr("Csoportok", "Groups")}
          </button>
          <button type="button" className="btn-sm" onClick={() => setCustomFieldsOpen(true)}>
            <SlidersHorizontal size={13} /> {tr("Egyedi mezők", "Custom Fields")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={async () => {
              try {
                const dups = await api.detectContactDuplicates();
                setDuplicatesList(dups);
              } catch (err) {
                onShowToast(String(err));
              }
            }}
          >
            <GitMerge size={13} /> {tr("Duplikátumok", "Duplicates")}
            {duplicatesCount > 0 && <span className="pill-badge">{duplicatesCount}</span>}
          </button>
          <button type="button" className="btn-sm" onClick={() => setImportExportOpen(true)}>
            <Upload size={13} /> {tr("Import/Export", "Import/Export")}
          </button>
          {onOpenOrganigramPass && (
            <button type="button" className="btn-sm" onClick={onOpenOrganigramPass}>
              <Network size={14} /> OrganigramPass
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={loadAll}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* Top Entity Tabs + Sub-Filter Role/Company Chips */}
      <div className="crm-top-tabs-row">
        <div className="sp-pill-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "people"}
            className={`sp-pill-tab ${primaryTab === "people" ? "active" : ""}`}
            onClick={() => {
              setPrimaryTab("people");
              setActiveLetter(null);
            }}
          >
            <Users size={14} /> {tr("Személyek", "People")}{" "}
            <span className="sp-pill-count">{tabCounts.people}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "companies"}
            className={`sp-pill-tab ${primaryTab === "companies" ? "active" : ""}`}
            onClick={() => {
              setPrimaryTab("companies");
              setActiveLetter(null);
            }}
          >
            <Building2 size={14} /> {tr("Cégek", "Companies")}{" "}
            <span className="sp-pill-count">{tabCounts.companies}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "agents"}
            className={`sp-pill-tab ${primaryTab === "agents" ? "active" : ""}`}
            onClick={() => {
              setPrimaryTab("agents");
              setActiveLetter(null);
            }}
          >
            <Bot size={14} /> {tr("AI Agentek", "AI Agents")}{" "}
            <span className="sp-pill-count">{tabCounts.agents}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "starred"}
            className={`sp-pill-tab ${primaryTab === "starred" ? "active" : ""}`}
            onClick={() => {
              setPrimaryTab("starred");
              setActiveLetter(null);
            }}
          >
            <Star size={14} /> {tr("Kedvencek", "Starred")}{" "}
            <span className="sp-pill-count">{tabCounts.starred}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "devices"}
            className={`sp-pill-tab ${primaryTab === "devices" ? "active" : ""}`}
            onClick={() => setPrimaryTab("devices")}
          >
            <Laptop size={14} /> {tr("Gépek", "Devices")}{" "}
            <span className="sp-pill-count">{tabCounts.devices}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={primaryTab === "all"}
            className={`sp-pill-tab ${primaryTab === "all" ? "active" : ""}`}
            onClick={() => {
              setPrimaryTab("all");
              setActiveLetter(null);
            }}
          >
            {tr("Mind", "All")} <span className="sp-pill-count">{tabCounts.all}</span>
          </button>
        </div>

        {/* Instant Role / Company-Type Pills */}
        {primaryTab === "people" && (
          <div className="crm-subrole-chips">
            {[
              { id: "all", hu: "Minden szerep", en: "All roles" },
              { id: "owner", hu: "Tulajdonos", en: "Owner" },
              { id: "colleague", hu: "Munkatárs", en: "Colleague" },
              { id: "supplier", hu: "Beszállító", en: "Supplier" },
              { id: "client", hu: "Ügyfél", en: "Client" },
              { id: "partner", hu: "Partner", en: "Partner" },
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                className={`prj-preset-chip ${personRoleFilter === chip.id ? "active" : ""}`}
                onClick={() =>
                  setPersonRoleFilter(
                    chip.id === "all" || personRoleFilter === chip.id ? "all" : chip.id
                  )
                }
              >
                {tr(chip.hu, chip.en)}
              </button>
            ))}
          </div>
        )}

        {primaryTab === "companies" && (
          <div className="crm-subrole-chips">
            {[
              { id: "all", hu: "Minden típus", en: "All types" },
              { id: "own", hu: "Saját cég", en: "Own" },
              { id: "group", hu: "Cégcsoport", en: "Group" },
              { id: "supplier", hu: "Beszállító", en: "Supplier" },
              { id: "client", hu: "Ügyfél", en: "Client" },
              { id: "partner", hu: "Partner", en: "Partner" },
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                className={`prj-preset-chip ${companyTypeFilter === chip.id ? "active" : ""}`}
                onClick={() =>
                  setCompanyTypeFilter(
                    chip.id === "all" || companyTypeFilter === chip.id ? "all" : chip.id
                  )
                }
              >
                {tr(chip.hu, chip.en)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Collapsible Top Filter Drawer */}
      {filtersOpen && (
        <div className="crm-filter-drawer sp-surface-card">
          <div className="crm-filter-grid">
            <label className="task-modal-field">
              <span>{tr("Cég szerinti szűrés", "Filter by Company")}</span>
              <select
                value={selectedCompanyFilter}
                onChange={(e) => setSelectedCompanyFilter(e.target.value)}
              >
                <option value="all">{tr("Minden cég", "All companies")}</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="task-modal-field">
              <span>{tr("Organigram osztály", "Organigram Department")}</span>
              <select
                value={selectedDeptFilter}
                onChange={(e) => setSelectedDeptFilter(e.target.value)}
              >
                <option value="all">{tr("Minden osztály", "All departments")}</option>
                {allDepartments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="task-modal-field">
              <span>{tr("RolePass szerepkör", "RolePass Role")}</span>
              <select
                value={selectedRoleFilter}
                onChange={(e) => setSelectedRoleFilter(e.target.value)}
              >
                <option value="all">{tr("Minden szerepkör", "All roles")}</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="task-modal-field">
              <span>{tr("Rendezés", "Sort by")}</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortMode)}
              >
                <option value="alpha">{tr("Név (A–Z skála)", "Name (A–Z scale)")}</option>
                <option value="starred">{tr("Kedvencek elöl", "Starred first")}</option>
                <option value="kind">{tr("Típus szerint", "By type")}</option>
              </select>
            </label>
            <label className="task-modal-field">
              <span>{tr("CRM Státusz", "CRM Stage")}</span>
              <select
                value={selectedCrmStage}
                onChange={(e) => setSelectedCrmStage(e.target.value)}
              >
                <option value="all">{tr("Minden CRM fázis", "All CRM stages")}</option>
                <option value="lead">{tr("Érdeklődő (Lead)", "Lead")}</option>
                <option value="proposal">{tr("Ajánlat", "Proposal")}</option>
                <option value="active">{tr("Aktív", "Active")}</option>
                <option value="vip">{tr("VIP kiemelt", "VIP")}</option>
                <option value="inactive">{tr("Inaktív", "Inactive")}</option>
              </select>
            </label>
          </div>

          <div className="crm-filter-chips-row">
            <label className="crm-org-toggle">
              <input
                type="checkbox"
                checked={onlyOverdueFollowup}
                onChange={(e) => setOnlyOverdueFollowup(e.target.checked)}
              />
              <span>{tr("Csak lejárt követések", "Overdue follow-ups")}</span>
            </label>
            {allGroups.length > 0 && (
              <div className="crm-chip-cloud">
                <span className="muted-sm">{tr("Csoportok:", "Groups:")}</span>
                {allGroups.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`prj-preset-chip ${selectedGroup === g ? "active" : ""}`}
                    onClick={() => setSelectedGroup(selectedGroup === g ? "all" : g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            {allTags.length > 0 && (
              <div className="crm-chip-cloud">
                <span className="muted-sm">{tr("Címkék:", "Tags:")}</span>
                {allTags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`prj-preset-chip ${selectedTag === t ? "active" : ""}`}
                    onClick={() => setSelectedTag(selectedTag === t ? "all" : t)}
                  >
                    #{t}
                  </button>
                ))}
              </div>
            )}
            <label className="crm-org-toggle">
              <input
                type="checkbox"
                checked={onlyOrgLinked}
                onChange={(e) => setOnlyOrgLinked(e.target.checked)}
              />
              <span>{tr("Csak SkillPass.id Org", "Only SkillPass.id Org")}</span>
            </label>
            <button type="button" className="btn-xs danger" onClick={resetAllFilters}>
              <X size={12} /> {tr("Összes szűrő törlése", "Clear all filters")}
            </button>
          </div>
        </div>
      )}

      {/* Devices Standalone View when primaryTab === "devices" */}
      {primaryTab === "devices" ? (
        <div className="sp-surface-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <h3 style={{ margin: 0 }}>
              {tr("Regisztrált SkillPass.ID gépek és tulajdonosok", "Registered SkillPass.ID Devices & Owners")} ({devices.length})
            </h3>
            <div style={{ display: "flex", gap: 8 }}>
              {onOpenOrganigramPass && (
                <button type="button" className="btn-sm primary" onClick={onOpenOrganigramPass}>
                  <Network size={13} /> {tr("Kiosztás OrganigramPass-ban", "Assign in OrganigramPass")}
                </button>
              )}
              {onOpenMonitorPass && (
                <button type="button" className="btn-sm" onClick={() => onOpenMonitorPass()}>
                  MonitorPass ↗
                </button>
              )}
            </div>
          </div>
          {devices.length === 0 ? (
            <div className="superapp-empty">
              {tr(
                "Még nincs regisztrált SkillPass.ID gép ebben a címtárban.",
                "No SkillPass.ID devices registered in this directory yet."
              )}
            </div>
          ) : (
            <div className="crm-devices-grid">
              {devices.map((dev) => {
                const ownerPerson = dev.owner_contact_id
                  ? personById.get(dev.owner_contact_id)
                  : undefined;
                const ownerCo = dev.owner_company_id
                  ? companyById.get(dev.owner_company_id)
                  : undefined;
                const isMobileOs =
                  dev.os.toLowerCase().includes("android") || dev.os.toLowerCase().includes("ios");
                const isEditing = editingDevice?.id === dev.id;
                return (
                  <div
                    key={dev.id}
                    className="sp-surface-card"
                    style={{ borderLeft: `4px solid ${dev.color || "#1d6fe0"}` }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        {isMobileOs ? <Smartphone size={17} /> : <Laptop size={17} />}
                        <div>
                          <div style={{ fontWeight: 700 }}>{dev.custom_name || dev.device_name}</div>
                          <div className="muted-sm">
                            {dev.device_name} · {dev.os || "OS"}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          if (isEditing) {
                            setEditingDevice(null);
                          } else {
                            setEditingDevice(dev);
                            setDevCustomName(dev.custom_name);
                            setDevColor(dev.color || "#1d6fe0");
                            setDevNotes(dev.notes || "");
                          }
                        }}
                      >
                        <Edit3 size={12} /> {tr("Szerkesztés", "Edit")}
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {ownerPerson && (
                        <button
                          type="button"
                          className="prj-preset-chip active"
                          onClick={() => {
                            setPrimaryTab("people");
                            selectEntity("person", ownerPerson.id);
                          }}
                        >
                          👤 {ownerPerson.name}
                        </button>
                      )}
                      {ownerCo && (
                        <button
                          type="button"
                          className="prj-preset-chip"
                          onClick={() => {
                            setPrimaryTab("companies");
                            selectEntity("company", ownerCo.id);
                          }}
                        >
                          🏢 {ownerCo.name}
                        </button>
                      )}
                      {!ownerPerson && !ownerCo && (
                        <span className="pill-badge">
                          {dev.owner_name || dev.owner_email || tr("Nincs kijelölt tulajdonos", "No owner assigned")}
                        </span>
                      )}
                    </div>
                    {isEditing && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <input
                          value={devCustomName}
                          onChange={(e) => setDevCustomName(e.target.value)}
                          placeholder={tr("Gép neve", "Device name")}
                        />
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          <input
                            type="color"
                            value={devColor}
                            onChange={(e) => setDevColor(e.target.value)}
                            style={{ width: 40, height: 30, padding: 2 }}
                          />
                          <input
                            value={devNotes}
                            onChange={(e) => setDevNotes(e.target.value)}
                            placeholder={tr("Megjegyzés...", "Notes...")}
                            style={{ flex: 1 }}
                          />
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={async () => {
                              await api.saveDevice({
                                id: dev.id,
                                device_name: dev.device_name,
                                custom_name: devCustomName,
                                color: devColor,
                                notes: devNotes,
                              });
                              setEditingDevice(null);
                              await loadAll();
                              onShowToast(tr("Gép adatai mentve.", "Device updated."));
                            }}
                          >
                            {tr("Mentés", "Save")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Main 2-Pane Split: Left Phone-Book (A–Z Rail + Narrow List) | Right Strong Wide 360° Dossier */
        <div className={`crm-v2-workspace ${isMobile ? "is-mobile" : ""}`}>
          {showDirectoryPane && (
            <section className="crm-v2-directory-wrap">
              {/* Vertical Phone-Style A–Z Scale on Left */}
              <nav
                className="crm-abc-rail"
                aria-label={tr("A–Z gyorsugró skála", "A–Z quick index")}
              >
                {ALPHA_SCALE.map((letter) => {
                  const has = availableLetters.has(letter);
                  const active = activeLetter === letter;
                  return (
                    <button
                      key={letter}
                      type="button"
                      disabled={!has}
                      className={`crm-abc-btn ${active ? "active" : ""} ${!has ? "empty" : ""}`}
                      onClick={() => handleScaleClick(letter)}
                      title={letter}
                    >
                      {letter}
                    </button>
                  );
                })}
              </nav>

              {/* Narrow Scrollable List */}
              <div className="crm-v2-list-col">
                <div className="crm-list-toolbar">
                  <span className="muted-sm">
                    <strong>{filteredRows.length}</strong> {tr("találat", "results")}
                    {activeLetter ? ` · ${activeLetter}` : ""}
                  </span>
                  <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    {activeLetter && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setActiveLetter(null)}
                      >
                        {tr("Mind", "All")}
                      </button>
                    )}
                    <div className="seg-group">
                      <button
                        type="button"
                        className={`seg-btn ${layout === "list" ? "active" : ""}`}
                        onClick={() => setLayout("list")}
                        title={tr("Lista nézet", "List view")}
                      >
                        <LayoutList size={13} />
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${layout === "tree" ? "active" : ""}`}
                        onClick={() => setLayout("tree")}
                        title={tr("Cégfa", "Org Tree")}
                      >
                        <Network size={13} />
                      </button>
                    </div>
                  </div>
                </div>

                {loading && !dir ? (
                  <ModuleSkeleton variant="list" />
                ) : layout === "tree" ? (
                  <div className="crm-tree-wrap">
                    {treeRoots.roots.length === 0 ? (
                      <div className="superapp-empty">
                        {tr("Még nincs cég a hierarchiában.", "No companies in hierarchy yet.")}
                      </div>
                    ) : (
                      treeRoots.roots.map((r) => renderCompanyTreeNode(r, 0))
                    )}
                  </div>
                ) : filteredRows.length === 0 ? (
                  <div className="superapp-empty">
                    {tr("Nincs a szűrésnek megfelelő névjegy.", "No contacts match the active filters.")}
                  </div>
                ) : (
                  <div className="crm-v2-scroll">
                    {checkedKeys.size > 0 && (
                      <div
                        style={{
                          padding: 8,
                          marginBottom: 8,
                          borderRadius: 8,
                          border: "1px solid var(--accent, #2563eb)",
                          background: "var(--panel-alt)",
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 6,
                          alignItems: "center",
                        }}
                      >
                        <strong style={{ fontSize: 12 }}>
                          {checkedKeys.size} {tr("kijelölve", "selected")}
                        </strong>
                        <input
                          value={bulkTagInput}
                          onChange={(e) => setBulkTagInput(e.target.value)}
                          placeholder={tr("+Címke...", "+Tag...")}
                          style={{ width: 92, fontSize: 12 }}
                        />
                        <button
                          type="button"
                          className="btn-xs"
                          disabled={!bulkTagInput.trim()}
                          onClick={async () => {
                            const tag = bulkTagInput.trim();
                            const personIds = Array.from(checkedKeys)
                              .filter((k) => k.startsWith("person:"))
                              .map((k) => k.slice(7));
                            const companyIds = Array.from(checkedKeys)
                              .filter((k) => k.startsWith("company:"))
                              .map((k) => k.slice(8));
                            if (personIds.length)
                              await api.bulkUpdateContacts({ entity_kind: "person", ids: personIds, add_tags: [tag] });
                            if (companyIds.length)
                              await api.bulkUpdateContacts({ entity_kind: "company", ids: companyIds, add_tags: [tag] });
                            setBulkTagInput("");
                            await loadAll();
                            onShowToast(tr("Tömeges címke mentve.", "Bulk tag applied."));
                          }}
                        >
                          {tr("Címke +", "Tag +")}
                        </button>
                        {checkedKeys.size >= 2 &&
                          (() => {
                            const keys = Array.from(checkedKeys);
                            const allSamePerson = keys.every((k) => k.startsWith("person:"));
                            const allSameCompany = keys.every((k) => k.startsWith("company:"));
                            if (!allSamePerson && !allSameCompany) return null;
                            return (
                              <button
                                type="button"
                                className="btn-xs primary"
                                onClick={() =>
                                  setMergeModalIds(keys.map((k) => k.split(":")[1]))
                                }
                              >
                                <GitMerge size={11} /> {tr("Összevonás", "Merge")}
                              </button>
                            );
                          })()}
                        <SaveActionButton
                          fileName="selected-contacts.csv"
                          label="CSV"
                          size="xs"
                          defaultSubdir="SkillPass-Contacts"
                          onSaveToDir={(destDir, chosenName, overwrite) => {
                            const selSet = checkedKeys;
                            const pSel = people.filter((p) => selSet.has(`person:${p.id}`));
                            const cSel = companies.filter((c) => selSet.has(`company:${c.id}`));
                            const csv = exportContactsCsv(pSel, cSel);
                            return saveContentToDisk({
                              destDir,
                              filename: chosenName,
                              contentText: csv,
                              overwrite,
                              defaultSubdir: "SkillPass-Contacts",
                              fallbackBlobMime: "text/csv;charset=utf-8",
                            });
                          }}
                          onShowToast={onShowToast}
                        />
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => setCheckedKeys(new Set())}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    )}
                    {letterGroups.map((grp) => (
                      <div
                        key={grp.letter}
                        ref={(el) => {
                          letterRefs.current[grp.letter] = el;
                        }}
                      >
                        <div className="crm-letter-divider">{grp.letter}</div>
                        <div className="crm-list-rows">
                          {grp.rows.map((r) => {
                            const isSel = selected?.kind === r.kind && selected.id === r.id;
                            const isStar = starred.has(starKey(r.kind, r.id));
                            const rowKey = `${r.kind}:${r.id}`;
                            const isChecked = checkedKeys.has(rowKey);
                            const mergedCount =
                              r.person?.merged_children?.length ||
                              r.company?.merged_children?.length ||
                              0;
                            const crmStage = r.person?.crm_stage || r.company?.crm_stage || "";
                            const dueMs = r.person?.next_followup_ms || r.company?.next_followup_ms || 0;
                            const dueOverdue = dueMs > 0 && dueMs < Date.now();
                            return (
                              <div
                                key={rowKey}
                                role="button"
                                tabIndex={0}
                                className={`crm-v2-row ${isSel ? "selected" : ""}`}
                                onClick={() => selectEntity(r.kind, r.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    selectEntity(r.kind, r.id);
                                  }
                                }}
                              >
                                {r.kind !== "agent" && (
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    aria-label={r.name}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      setCheckedKeys((prev) => {
                                        const next = new Set(prev);
                                        if (e.target.checked) next.add(rowKey);
                                        else next.delete(rowKey);
                                        return next;
                                      });
                                    }}
                                  />
                                )}
                                <span
                                  className="crm-avatar sm"
                                  style={{ background: avatarGradient(r.kind, r.name) }}
                                >
                                  {r.kind === "agent" ? <Bot size={13} /> : avatarInitials(r.name)}
                                </span>
                                <div className="crm-v2-row-body">
                                  <div className="crm-v2-row-top">
                                    <span className="crm-row-title">{r.name}</span>
                                    {crmStage && crmStage !== "active" && (
                                      <span className="pill-badge" style={{ fontSize: 10 }}>
                                        {crmStage.toUpperCase()}
                                      </span>
                                    )}
                                    {mergedCount > 0 && (
                                      <span
                                        className="pill-badge"
                                        style={{ fontSize: 10 }}
                                        title={tr("Összevont profilok száma", "Merged sub-profiles")}
                                      >
                                        +{mergedCount}
                                      </span>
                                    )}
                                    {dueOverdue && (
                                      <span
                                        className="pill-badge"
                                        style={{ fontSize: 10, color: "#dc2626" }}
                                        title={tr("Lejárt követés", "Overdue follow-up")}
                                      >
                                        !
                                      </span>
                                    )}
                                  </div>
                                  <div className="crm-row-sub">{r.subtitle}</div>
                                </div>
                                <button
                                  type="button"
                                  className={`crm-star-btn ${isStar ? "active" : ""}`}
                                  onClick={(e) => toggleStar(r.kind, r.id, e)}
                                  title={tr("Kedvenc", "Star")}
                                >
                                  <Star size={12} fill={isStar ? "#f59e0b" : "none"} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* RIGHT WIDE STRONG 360° DOSSIER */}
          {showDossierPane && (
            <aside className="crm-v2-dossier">
              {isMobile && mobileDetailOpen && (
                <button
                  type="button"
                  data-mobile-back="1"
                  className="btn-sm"
                  style={{ alignSelf: "flex-start" }}
                  onClick={() => setMobileDetailOpen(false)}
                >
                  <ArrowLeft size={14} /> {tr("Vissza az A–Z listához", "Back to A–Z directory")}
                </button>
              )}

              {!selected || (!activeCompany && !activePerson && !activeAgent) ? (
                <div className="superapp-empty">
                  {tr(
                    "Válassz egy személyt, céget vagy AI agentet a bal oldali A–Z listából a teljes 360°-os adatlap megjelenítéséhez.",
                    "Select any person, company, or AI agent from the left A–Z list to inspect their full 360° dossier."
                  )}
                </div>
              ) : (
                <>
                  {/* Hero Header */}
                  <div className="crm-dossier-hero">
                    <div
                      className="crm-avatar lg"
                      style={{
                        background: avatarGradient(
                          selected.kind,
                          activeName
                        ),
                      }}
                    >
                      {selected.kind === "agent" ? <Bot size={22} /> : avatarInitials(activeName)}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <h3 style={{ margin: 0, fontSize: 19 }}>{activeName}</h3>
                        {activePerson && (
                          <span className="pill-badge ok">
                            {personRoleLabel(activePerson.role_tag)}
                          </span>
                        )}
                        {activeCompany && (
                          <span className="pill-badge ok">
                            {companyTypeLabel(activeCompany.company_type)}
                          </span>
                        )}
                        {activeAgent && (
                          <span className="pill-badge">
                            {activeAgent.provider} · {activeAgent.status}
                          </span>
                        )}
                      </div>

                      <div className="crm-dossier-submeta">
                        {activePerson && (activePerson.org_position || activePerson.title) && (
                          <span>
                            💼 {activePerson.org_position || activePerson.title}
                          </span>
                        )}
                        {activePerson?.department && (
                          <span>🏛 {activePerson.department}</span>
                        )}
                        {activeCompany?.org_department && (
                          <span>🏛 {activeCompany.org_department}</span>
                        )}
                        {activePerson && activePerson.company_id && companyById.get(activePerson.company_id) && (
                          <button
                            type="button"
                            className="crm-link-btn"
                            onClick={() => selectEntity("company", activePerson.company_id)}
                          >
                            🏢 {companyById.get(activePerson.company_id)?.name} →
                          </button>
                        )}
                        {activeManager && (
                          <button
                            type="button"
                            className="crm-link-btn"
                            onClick={() => selectEntity("person", activeManager.id)}
                          >
                            ↑ {tr("Felettes:", "Manager:")} {activeManager.name} →
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="crm-dossier-hero-btns">
                      {(activePerson || activeCompany) && (
                        <>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() =>
                              setQrTarget(
                                activePerson ? { person: activePerson, company: companyById.get(activePerson.company_id) || null } : { company: activeCompany }
                              )
                            }
                            title={tr("QR vCard névjegy megjelenítése (offline)", "Show offline QR vCard")}
                          >
                            <QrCode size={12} /> {tr("QR vCard", "QR vCard")}
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => setMergeModalIds([selected.id])}
                            title={tr("Összevonás másik profillal", "Merge with another profile")}
                          >
                            <GitMerge size={12} /> {tr("Összevonás", "Merge")}
                          </button>
                        </>
                      )}
                      {onOpenTalkPass && (
                        <button type="button" className="btn-xs primary" onClick={onOpenTalkPass}>
                          <MessageSquare size={12} /> TalkPass
                        </button>
                      )}
                      {onOpenOrganigramPass && (
                        <button type="button" className="btn-xs" onClick={onOpenOrganigramPass}>
                          <Network size={12} /> {tr("Szervezet", "Organigram")}
                        </button>
                      )}
                      {onOpenRolePass && (
                        <button type="button" className="btn-xs" onClick={onOpenRolePass}>
                          <ShieldCheck size={12} /> RolePass
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => {
                          if (activeCompany) openCompanyEditor(activeCompany);
                          else if (activePerson) openPersonEditor(activePerson);
                          else if (activeAgent) openAgentMetaEditor(activeAgent);
                        }}
                        title={tr("Szerkesztés", "Edit")}
                      >
                        <Edit3 size={14} />
                      </button>
                      <button
                        type="button"
                        className={`icon-btn ${
                          starred.has(starKey(selected.kind, selected.id)) ? "crm-star-active" : ""
                        }`}
                        onClick={(e) => toggleStar(selected.kind, selected.id, e)}
                      >
                        <Star
                          size={14}
                          fill={starred.has(starKey(selected.kind, selected.id)) ? "#f59e0b" : "none"}
                        />
                      </button>
                      {(activeCompany || (activePerson && activePerson.source === "manual")) && (
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={async () => {
                            if (activeCompany) {
                              await api.deleteCompany(activeCompany.id);
                              onShowToast(tr("Cég törölve.", "Company deleted."));
                            } else if (activePerson) {
                              await api.deleteContact(activePerson.id);
                              onShowToast(tr("Személy törölve.", "Person deleted."));
                            }
                            setSelected(null);
                            setMobileDetailOpen(false);
                            await loadAll();
                          }}
                          title={tr("Törlés", "Delete")}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Touched Apps Strip (Minden app, amivel kapcsolatba került) */}
                  <div className="crm-touched-apps-bar">
                    <span className="crm-nav-label" style={{ marginBottom: 0 }}>
                      {tr("ÉRINTETT SKILLPASS APPOK:", "CONNECTED SKILLPASS APPS:")}
                    </span>
                    {activityLoading && !activity ? (
                      <span className="muted-sm">{tr("Elemzés...", "Scanning...")}</span>
                    ) : !activity || activity.touched_apps.length === 0 ? (
                      <span className="muted-sm">
                        {tr("ContactsPass alapadatlap (még nincs más app-aktivitás)", "ContactsPass profile (no other app activity yet)")}
                      </span>
                    ) : (
                      activity.touched_apps.map((app) => (
                        <button
                          key={app.app_id}
                          type="button"
                          className="prj-preset-chip active"
                          onClick={() => openAppForId(app.app_id)}
                          title={trf("{0} megnyitása", "Open {0}", [app.label])}
                        >
                          {app.label} <strong>({app.count})</strong> ↗
                        </button>
                      ))
                    )}
                  </div>

                  {/* 5 Dossier Sub-Tabs */}
                  <div className="sp-pill-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dossierTab === "overview"}
                      className={`sp-pill-tab ${dossierTab === "overview" ? "active" : ""}`}
                      onClick={() => setDossierTab("overview")}
                    >
                      <Users size={13} /> {tr("Áttekintés", "Overview")}
                    </button>
                    {selected.kind !== "agent" && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={dossierTab === "crm"}
                        className={`sp-pill-tab ${dossierTab === "crm" ? "active" : ""}`}
                        onClick={() => setDossierTab("crm")}
                      >
                        <Calendar size={13} /> {tr("CRM & Napló", "CRM & Timeline")}{" "}
                        <span className="sp-pill-count">{activity?.interactions?.length || 0}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dossierTab === "devices"}
                      className={`sp-pill-tab ${dossierTab === "devices" ? "active" : ""}`}
                      onClick={() => setDossierTab("devices")}
                    >
                      <Laptop size={13} /> {tr("Gépek & Programok", "Devices & Programs")}{" "}
                      <span className="sp-pill-count">
                        {(activity?.devices.length || 0) + (activity?.allowed_programs.length || 0)}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dossierTab === "permissions"}
                      className={`sp-pill-tab ${dossierTab === "permissions" ? "active" : ""}`}
                      onClick={() => setDossierTab("permissions")}
                    >
                      <ShieldCheck size={13} /> {tr("Jogosultságok", "Permissions")}{" "}
                      <span className="sp-pill-count">{activity?.roles.length || 0}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dossierTab === "anonim"}
                      className={`sp-pill-tab ${dossierTab === "anonim" ? "active" : ""}`}
                      onClick={() => setDossierTab("anonim")}
                    >
                      <FileText size={13} /> {tr("Anonimizálás & Fájlok", "Anonymized & Files")}{" "}
                      <span className="sp-pill-count">
                        {(activity?.anonymized_docs.length || 0) + (activity?.brain_docs.length || 0)}
                      </span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dossierTab === "history"}
                      className={`sp-pill-tab ${dossierTab === "history" ? "active" : ""}`}
                      onClick={() => setDossierTab("history")}
                    >
                      <History size={13} /> {tr("Előzmények", "History")}{" "}
                      <span className="sp-pill-count">
                        {(activity?.conversations.length || 0) +
                          (activity?.projects.length || 0) +
                          (activity?.notes.length || 0) +
                          (activity?.audit_history.length || 0)}
                      </span>
                    </button>
                  </div>

                  {/* TAB 1: OVERVIEW */}
                  {dossierTab === "overview" && (
                    <div className="crm-dossier-tab-body">
                      {/* Contact Fields */}
                      <div className="crm-info-grid">
                        {(activeCompany
                          ? [
                              { label: tr("Adószám", "Tax ID"), value: activeCompany.tax_number, key: "tax" },
                              { label: tr("Cégjegyzékszám", "Registration No."), value: activeCompany.registration_number, key: "reg" },
                              { label: tr("Iparág", "Industry"), value: activeCompany.industry, key: "ind" },
                              { label: tr("E-mail", "Email"), value: activeCompany.email, key: "mail" },
                              { label: tr("Telefon", "Phone"), value: activeCompany.phone, key: "tel" },
                              { label: "IBAN", value: activeCompany.bank_iban, key: "iban" },
                              { label: tr("Székhely", "Address"), value: activeCompany.address, key: "addr" },
                              { label: tr("Számlázási cím", "Billing Address"), value: activeCompany.billing_address, key: "bill" },
                              { label: tr("Weboldal", "Website"), value: activeCompany.website, key: "web" },
                            ]
                          : activePerson
                            ? [
                                { label: tr("E-mail", "Email"), value: activePerson.email, key: "email" },
                                { label: tr("Telefon", "Phone"), value: activePerson.phone, key: "phone" },
                                { label: tr("Osztály", "Department"), value: activePerson.department || "", key: "dept" },
                                { label: tr("Pozíció", "Position"), value: activePerson.org_position || activePerson.title, key: "pos" },
                                { label: "SkillPass.ID", value: activePerson.skillpass_id, key: "spid" },
                              ]
                            : activeAgent
                              ? [
                                  { label: tr("Szolgáltató", "Provider"), value: activeAgent.provider, key: "prov" },
                                  { label: tr("Modell", "Model"), value: activeAgent.model_name, key: "mod" },
                                  { label: tr("Típus", "Kind"), value: activeAgent.kind, key: "kind" },
                                ]
                              : []
                        )
                          .filter((f) => f.value && f.value.trim() !== "")
                          .map((field) => (
                            <div key={field.key} className="crm-info-cell">
                              <span className="crm-info-label">{field.label}</span>
                              <div className="crm-info-val-row">
                                <span className="truncate">{field.value}</span>
                                <button
                                  type="button"
                                  className="crm-copy-btn"
                                  onClick={() => void copyText(field.value, field.label, field.key)}
                                >
                                  {copiedKey === field.key ? <Check size={11} /> : <Copy size={11} />}
                                </button>
                              </div>
                            </div>
                          ))}
                      </div>

                      {/* Quick Action Row */}
                      <div className="crm-inspector-actions">
                        {activePerson && (
                          <>
                            {activePerson.email && (
                              <a href={`mailto:${activePerson.email}`} className="btn-xs">
                                <Mail size={12} /> {tr("E-mail", "Email")}
                              </a>
                            )}
                            {activePerson.phone && (
                              <a href={`tel:${activePerson.phone}`} className="btn-xs">
                                <Phone size={12} /> {tr("Hívás", "Call")}
                              </a>
                            )}
                            <SaveActionButton
                              fileName={`${activePerson.name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "contact"}.vcf`}
                              label="vCard"
                              size="xs"
                              defaultSubdir="SkillPass-Contacts"
                              onSaveToDir={(destDir, chosenName, overwrite) => {
                                const p = activePerson;
                                const vcf = [
                                  "BEGIN:VCARD",
                                  "VERSION:3.0",
                                  `FN:${p.name}`,
                                  p.company ? `ORG:${p.company}` : "",
                                  p.org_position || p.title ? `TITLE:${p.org_position || p.title}` : "",
                                  p.email ? `EMAIL;TYPE=INTERNET:${p.email}` : "",
                                  p.phone ? `TEL;TYPE=CELL:${p.phone}` : "",
                                  p.notes ? `NOTE:${p.notes.replace(/\r?\n/g, "\\n")}` : "",
                                  "END:VCARD",
                                ]
                                  .filter(Boolean)
                                  .join("\r\n");
                                return saveContentToDisk({
                                  destDir,
                                  filename: chosenName,
                                  contentText: vcf,
                                  overwrite,
                                  defaultSubdir: "SkillPass-Contacts",
                                  fallbackBlobMime: "text/vcard;charset=utf-8",
                                });
                              }}
                              onShowToast={onShowToast}
                              fallbackBrowserDownload={() => exportPersonVcard(activePerson)}
                            />
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => openPersonEditor(undefined, activePerson.company_id, activePerson.id)}
                            >
                              <UserPlus size={12} /> {tr("+ Beosztott felvétele", "+ Add Direct Report")}
                            </button>
                          </>
                        )}
                        {activeCompany && (
                          <>
                            <button
                              type="button"
                              className="btn-xs primary"
                              onClick={() => openPersonEditor(undefined, activeCompany.id)}
                            >
                              <UserPlus size={12} /> {tr("+ Személy ehhez a céghez", "+ Add Person")}
                            </button>
                            {activeCompany.website && (
                              <button
                                type="button"
                                className="btn-xs"
                                onClick={() => openExternalBrowserUrl(activeCompany.website)}
                              >
                                <Globe size={12} /> {tr("Weboldal", "Website")}
                              </button>
                            )}
                          </>
                        )}
                      </div>

                      {/* Organigram Reporting Line & Company Links */}
                      {(activePerson || activeCompany) && (
                        <div className="sp-surface-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <strong style={{ fontSize: 13 }}>
                              <Network size={14} style={{ verticalAlign: "middle" }} />{" "}
                              {tr("Organigram pozíció & csapat", "Organigram Seat & Team")}
                            </strong>
                            {onOpenOrganigramPass && (
                              <button type="button" className="btn-xs" onClick={onOpenOrganigramPass}>
                                {tr("OrganigramPass megnyitása ↗", "Open in OrganigramPass ↗")}
                              </button>
                            )}
                          </div>

                          {activePerson && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                              <div className="muted-sm">
                                {tr("Szerep:", "Role:")}{" "}
                                <strong>{personRoleLabel(activePerson.role_tag)}</strong> ·{" "}
                                {tr("Osztály:", "Department:")}{" "}
                                <strong>{activePerson.department || tr("Nincs megadva", "Unassigned")}</strong> ·{" "}
                                {tr("Pozíció:", "Position:")}{" "}
                                <strong>{activePerson.org_position || activePerson.title || "—"}</strong>
                              </div>
                              {activeSubordinates.length > 0 && (
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                                  <span className="muted-sm">{tr("Beosztottak:", "Direct reports:")}</span>
                                  {activeSubordinates.map((sub) => (
                                    <button
                                      key={sub.id}
                                      type="button"
                                      className="prj-preset-chip"
                                      onClick={() => selectEntity("person", sub.id)}
                                    >
                                      {sub.name} {sub.org_position ? `(${sub.org_position})` : ""}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          {activeCompany && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              <div className="muted-sm">
                                {tr("Kapcsolódó emberek:", "Linked people:")}{" "}
                                <strong>{people.filter((p) => p.company_id === activeCompany.id).length}</strong> ·{" "}
                                {tr("Belső osztály:", "Internal department:")}{" "}
                                <strong>{activeCompany.org_department || "—"}</strong>
                              </div>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                {people
                                  .filter((p) => p.company_id === activeCompany.id)
                                  .map((p) => (
                                    <button
                                      key={p.id}
                                      type="button"
                                      className="prj-preset-chip"
                                      onClick={() => selectEntity("person", p.id)}
                                    >
                                      👤 {p.name} ({personRoleLabel(p.role_tag)})
                                    </button>
                                  ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Tags & Groups Quick Edit */}
                      <div className="crm-rel-section">
                        <div className="crm-nav-label">
                          {tr("CSOPORTOK & CÍMKÉK (GYORSSZERKESZTÉS)", "GROUPS & TAGS (QUICK EDIT)")}
                        </div>
                        <div className="crm-inline-tagger">
                          {(activeCompany?.groups || activePerson?.groups || activeAgent?.groups || []).map((g) => (
                            <span key={g} className="crm-tag-pill group">
                              👥 {g}
                              <button
                                type="button"
                                className="crm-tag-remove"
                                onClick={() => void mutateEntityTagsGroups("groups", "remove", g)}
                              >
                                <X size={10} />
                              </button>
                            </span>
                          ))}
                          {(activeCompany?.tags || activePerson?.tags || activeAgent?.tags || []).map((t) => (
                            <span key={t} className="crm-tag-pill">
                              #{t}
                              <button
                                type="button"
                                className="crm-tag-remove"
                                onClick={() => void mutateEntityTagsGroups("tags", "remove", t)}
                              >
                                <X size={10} />
                              </button>
                            </span>
                          ))}
                        </div>
                        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                          <input
                            className="crm-quick-input"
                            value={inlineTagText}
                            onChange={(e) => setInlineTagText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                              if (e.key === "Enter" && inlineTagText.trim()) {
                                e.preventDefault();
                                void mutateEntityTagsGroups("tags", "add", inlineTagText);
                              }
                            }}
                            placeholder={tr("+ #címke (Enter)", "+ #tag (Enter)")}
                          />
                          <input
                            className="crm-quick-input"
                            value={inlineGroupText}
                            onChange={(e) => setInlineGroupText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                              if (e.key === "Enter" && inlineGroupText.trim()) {
                                e.preventDefault();
                                void mutateEntityTagsGroups("groups", "add", inlineGroupText);
                              }
                            }}
                            placeholder={tr("+ csoport (Enter)", "+ group (Enter)")}
                          />
                        </div>
                      </div>

                      {(activeCompany || activePerson) && (
                        <>
                          {activeCompany &&
                            (activeCompany.short_name ||
                              activeCompany.legal_form ||
                              activeCompany.eu_vat_number ||
                              activeCompany.ksh_stat_code ||
                              activeCompany.teaor_primary ||
                              (activeCompany.authorized_signatories?.length || 0) > 0 ||
                              (activeCompany.bank_accounts?.length || 0) > 0) && (
                              <div className="sp-surface-card" style={{ display: "grid", gap: 8 }}>
                                <strong style={{ fontSize: 13 }}>
                                  <Landmark size={14} style={{ verticalAlign: "middle" }} />{" "}
                                  {tr("e-Cégjegyzék & Gazdasági Adatlap", "Official Registry & Governance")}
                                </strong>
                                <div className="crm-info-grid">
                                  {activeCompany.short_name && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("Rövidített név", "Short Name")}</span>
                                      <span>{activeCompany.short_name}</span>
                                    </div>
                                  )}
                                  {activeCompany.legal_form && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("Cégforma / Státusz", "Legal Form / Status")}</span>
                                      <span>{activeCompany.legal_form} · {activeCompany.company_status || "active"}</span>
                                    </div>
                                  )}
                                  {activeCompany.eu_vat_number && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("EU VAT adószám", "EU VAT")}</span>
                                      <span>{activeCompany.eu_vat_number}</span>
                                    </div>
                                  )}
                                  {activeCompany.ksh_stat_code && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("KSH számjel", "KSH Code")}</span>
                                      <span>{activeCompany.ksh_stat_code}</span>
                                    </div>
                                  )}
                                  {activeCompany.teaor_primary && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("Fő TEÁOR", "Primary TEÁOR")}</span>
                                      <span>{activeCompany.teaor_primary}</span>
                                    </div>
                                  )}
                                  {activeCompany.registered_capital && (
                                    <div className="crm-info-cell">
                                      <span className="crm-info-label">{tr("Jegyzett tőke", "Registered Capital")}</span>
                                      <span>{activeCompany.registered_capital} {activeCompany.currency || "HUF"}</span>
                                    </div>
                                  )}
                                </div>
                                {(activeCompany.authorized_signatories?.length || 0) > 0 && (
                                  <div className="muted-sm">
                                    <strong>{tr("Aláírásra jogosultak:", "Signatories:")}</strong>{" "}
                                    {activeCompany.authorized_signatories!
                                      .map((s) => `${s.name} (${s.role || s.signing_mode})`)
                                      .join(" · ")}
                                  </div>
                                )}
                                {(activeCompany.owners_ubo?.length || 0) > 0 && (
                                  <div className="muted-sm">
                                    <strong>{tr("Tulajdonosok (UBO):", "Owners (UBO):")}</strong>{" "}
                                    {activeCompany.owners_ubo!
                                      .map((u) => `${u.name} (${u.ownership_pct}%)`)
                                      .join(" · ")}
                                  </div>
                                )}
                                {(activeCompany.bank_accounts?.length || 0) > 0 && (
                                  <div className="muted-sm">
                                    <strong>{tr("Bankszámlák:", "Bank Accounts:")}</strong>{" "}
                                    {activeCompany.bank_accounts!
                                      .map((b) => `${b.bank_name}: ${b.iban} ${b.swift_bic ? `(${b.swift_bic})` : ""}`)
                                      .join(" · ")}
                                  </div>
                                )}
                              </div>
                            )}

                          {customFieldDefs.some(
                            (d) =>
                              (d.entity_scope === "both" ||
                                d.entity_scope === (activeCompany ? "company" : "person")) &&
                              ((activeCompany?.custom_fields || activePerson?.custom_fields)?.[d.key] !== undefined &&
                                (activeCompany?.custom_fields || activePerson?.custom_fields)?.[d.key] !== "")
                          ) && (
                            <div className="sp-surface-card" style={{ display: "grid", gap: 8 }}>
                              <strong style={{ fontSize: 13 }}>{tr("Egyedi mezők", "Custom Fields")}</strong>
                              <div className="crm-info-grid">
                                {customFieldDefs
                                  .filter(
                                    (d) =>
                                      d.entity_scope === "both" ||
                                      d.entity_scope === (activeCompany ? "company" : "person")
                                  )
                                  .map((d) => {
                                    const raw = (activeCompany?.custom_fields || activePerson?.custom_fields || {})[d.key];
                                    if (raw === undefined || raw === null || raw === "") return null;
                                    const revealed = revealedSecrets.has(d.key);
                                    const display =
                                      d.field_type === "secret" && !revealed ? "••••••••" : String(raw);
                                    return (
                                      <div key={d.id} className="crm-info-cell">
                                        <span className="crm-info-label">{d.label}</span>
                                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                          <span>{display}</span>
                                          {d.field_type === "secret" && (
                                            <button
                                              type="button"
                                              className="icon-btn"
                                              onClick={() =>
                                                setRevealedSecrets((prev) => {
                                                  const n = new Set(prev);
                                                  if (n.has(d.key)) n.delete(d.key);
                                                  else n.add(d.key);
                                                  return n;
                                                })
                                              }
                                            >
                                              {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                              </div>
                            </div>
                          )}

                          {(() => {
                            const mergedKids =
                              activePerson?.merged_children ||
                              activeCompany?.merged_children ||
                              activity?.merged_children ||
                              [];
                            if (mergedKids.length === 0) return null;
                            return (
                              <div className="sp-surface-card" style={{ display: "grid", gap: 6 }}>
                                <strong style={{ fontSize: 13 }}>
                                  <GitMerge size={14} style={{ verticalAlign: "middle" }} />{" "}
                                  {tr("Összevont alprofilok", "Merged Sub-Profiles")} ({mergedKids.length})
                                </strong>
                                <div className="muted-sm">
                                  {tr(
                                    "Ezek az eredeti kontaktok össze lettek vonva ebbe a fő profilba (felelősök közt már csak ez látszik).",
                                    "Original profiles merged into this canonical record (only canonical appears in pickers)."
                                  )}
                                </div>
                                {mergedKids.map((ch) => (
                                  <div
                                    key={ch.id}
                                    style={{
                                      display: "flex",
                                      justifyContent: "space-between",
                                      alignItems: "center",
                                      padding: "6px 8px",
                                      border: "1px solid var(--border)",
                                      borderRadius: 6,
                                      gap: 8,
                                      flexWrap: "wrap",
                                    }}
                                  >
                                    <div>
                                      <strong>{ch.name}</strong>{" "}
                                      {ch.email && <span className="muted-sm">{ch.email}</span>}{" "}
                                      {ch.phone && <span className="muted-sm">· {ch.phone}</span>}
                                      <span className="pill-badge" style={{ marginLeft: 6 }}>
                                        {ch.source}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="btn-xs"
                                      onClick={async () => {
                                        await api.unmergeContact({
                                          entity_kind: activeCompany ? "company" : "person",
                                          child_id: ch.id,
                                        });
                                        await loadAll();
                                        await loadActivity(selected);
                                        onShowToast(tr("Összevonás feloldva.", "Sub-profile unmerged."));
                                      }}
                                    >
                                      {tr("Szétválasztás", "Unmerge")}
                                    </button>
                                  </div>
                                ))}
                              </div>
                            );
                          })()}
                        </>
                      )}

                      {(activeCompany?.notes || activePerson?.notes || activeAgent?.notes) && (
                        <div className="crm-rel-section">
                          <div className="crm-nav-label">{tr("MEGJEGYZÉS", "NOTES")}</div>
                          <div className="crm-notes-box">
                            {activeCompany?.notes || activePerson?.notes || activeAgent?.notes}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {dossierTab === "crm" && selected.kind !== "agent" && (
                    <div className="crm-dossier-tab-body">
                      <ContactCrmTimelineTab
                        entityKind={selected.kind}
                        entityId={selected.id}
                        crmStage={activePerson?.crm_stage || activeCompany?.crm_stage || "active"}
                        dealValue={activePerson?.deal_value || activeCompany?.deal_value || 0}
                        dealCurrency={activePerson?.deal_currency || activeCompany?.deal_currency || "HUF"}
                        nextFollowupMs={activePerson?.next_followup_ms || activeCompany?.next_followup_ms || 0}
                        interactions={activity?.interactions || []}
                        onRefresh={() => {
                          void loadAll();
                          void loadActivity(selected);
                        }}
                        onUpdateStage={async (nextStage) => {
                          await api.bulkUpdateContacts({
                            entity_kind: selected.kind,
                            ids: [selected.id],
                            crm_stage: nextStage,
                          });
                          await loadAll();
                          onShowToast(tr("CRM státusz frissítve.", "CRM stage updated."));
                        }}
                        onShowToast={onShowToast}
                      />
                    </div>
                  )}

                  {/* TAB 2: DEVICES & ALLOWED PROGRAMS */}
                  {dossierTab === "devices" && (
                    <div className="crm-dossier-tab-body">
                      <div className="sp-surface-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>
                            <Laptop size={14} style={{ verticalAlign: "middle" }} />{" "}
                            {tr("Hozzárendelt gépek", "Assigned Machines")} ({activity?.devices.length || 0})
                          </strong>
                          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                            <select
                              value={assignDeviceKey}
                              onChange={(e) => setAssignDeviceKey(e.target.value)}
                              style={{ minWidth: 160 }}
                            >
                              <option value="">{tr("— Gép kiválasztása —", "— Select machine —")}</option>
                              {devices.map((d) => (
                                <option key={d.id} value={d.id || d.device_name}>
                                  {d.custom_name || d.device_name} ({d.os || "OS"})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn-xs primary"
                              disabled={!assignDeviceKey}
                              onClick={() => void handleAssignDeviceToSelected()}
                            >
                              <Plus size={12} /> {tr("Hozzárendelés", "Assign")}
                            </button>
                          </div>
                        </div>

                        {!activity || activity.devices.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Nincs még ehhez a kapcsolathoz rendelt gép.",
                              "No machines assigned to this contact yet."
                            )}
                          </div>
                        ) : (
                          <div className="crm-devices-grid">
                            {activity.devices.map((d) => (
                              <div
                                key={d.id}
                                className="crm-rel-card"
                                style={{ borderLeft: `4px solid ${d.color || "#2563eb"}` }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                                  <strong>{d.custom_name || d.device_name}</strong>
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
                                <div className="muted-sm">
                                  {d.os || "OS"} · {d.group_name || d.physical_location || tr("Helyi gép", "Host")}
                                </div>
                                <div className="muted-sm">
                                  {tr("Tulajdonos:", "Owner:")} {d.owner_name || d.owner_email || "—"}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="sp-surface-card">
                        <strong>
                          {tr("Engedélyezett SkillPass programok (RolePass alapján)", "Allowed SkillPass Programs (via RolePass)")}
                        </strong>
                        {!activity || activity.allowed_programs.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Még nincs RolePass szerepkör rendelve ehhez a kapcsolathoz.",
                              "No RolePass role assigned to this contact yet."
                            )}
                          </div>
                        ) : (
                          <div className="crm-chip-cloud">
                            {activity.allowed_programs.map((prog) => (
                              <button
                                key={prog}
                                type="button"
                                className="prj-preset-chip active"
                                onClick={() => openAppForId(prog)}
                              >
                                {prog} ↗
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* TAB 3: ROLEPASS PERMISSIONS */}
                  {dossierTab === "permissions" && (
                    <div className="crm-dossier-tab-body">
                      <div className="sp-surface-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>
                            <KeyRound size={14} style={{ verticalAlign: "middle" }} />{" "}
                            {tr("RolePass jogosultsági mátrix", "RolePass Permission Matrix")}
                          </strong>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            <select
                              value={assignRoleId}
                              onChange={(e) => setAssignRoleId(e.target.value)}
                              style={{ minWidth: 165 }}
                            >
                              <option value="">{tr("— Szerepkör választása —", "— Pick RolePass role —")}</option>
                              {roles.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn-xs primary"
                              disabled={!assignRoleId}
                              onClick={() => void handleAssignRoleToSelected()}
                            >
                              <Plus size={12} /> {tr("Kiosztás", "Assign")}
                            </button>
                            {onOpenRolePass && (
                              <button type="button" className="btn-xs" onClick={onOpenRolePass}>
                                RolePass ↗
                              </button>
                            )}
                          </div>
                        </div>

                        {!activity || activity.roles.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Nincs kiosztott RolePass szerepkör. Válassz fentről egy szerepkört a jogosultságok megadásához.",
                              "No RolePass roles assigned yet. Pick a role above to grant permissions."
                            )}
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {activity.roles.map((r) => {
                              const machMeta = MACHINE_ACCESS_SHORT[r.machine_access_level];
                              const storMeta = STORAGE_SCOPE_SHORT[r.storage_scope_kind];
                              return (
                                <div
                                  key={r.assignment_id}
                                  className="crm-rel-card"
                                  style={{ borderLeft: `4px solid ${r.role_color || "#2563eb"}` }}
                                >
                                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                                      <strong>{r.role_name}</strong>
                                      <span className="pill-badge">{r.subject_type}</span>
                                    </div>
                                    <button
                                      type="button"
                                      className="btn-xs danger"
                                      onClick={async () => {
                                        await api.deleteRoleAssignment(r.assignment_id);
                                        if (selected) await Promise.all([loadAll(), loadActivity(selected)]);
                                        onShowToast(tr("Jogosultság visszavonva.", "Role assignment revoked."));
                                      }}
                                    >
                                      {tr("Visszavonás", "Revoke")}
                                    </button>
                                  </div>
                                  <div className="crm-role-kv-grid">
                                    <div>
                                      <span className="muted-sm">{tr("Gép hozzáférés:", "Machine access:")}</span>{" "}
                                      <strong>{machMeta ? tr(machMeta.hu, machMeta.en) : r.machine_access_level}</strong>
                                    </div>
                                    <div>
                                      <span className="muted-sm">{tr("Tárhely kör:", "Storage scope:")}</span>{" "}
                                      <strong>{storMeta ? tr(storMeta.hu, storMeta.en) : r.storage_scope_kind}</strong>
                                    </div>
                                    <div>
                                      <span className="muted-sm">{tr("AI keret:", "AI quota:")}</span>{" "}
                                      <strong>
                                        {r.ai_model_allowed
                                          ? `${r.ai_daily_token_limit.toLocaleString(bcp47)} ${tr("token/nap", "tok/day")}`
                                          : tr("Tiltva", "Disabled")}
                                      </strong>
                                    </div>
                                    <div>
                                      <span className="muted-sm">{tr("Csatorna jogok:", "Channel perms:")}</span>{" "}
                                      <strong>
                                        {[
                                          r.channel_perms.read ? tr("Olvas", "Read") : "",
                                          r.channel_perms.draft ? tr("Piszkozat", "Draft") : "",
                                          r.channel_perms.reply ? tr("Válasz", "Reply") : "",
                                          r.channel_perms.edit ? tr("Szerkeszt", "Edit") : "",
                                          r.channel_perms.delete ? tr("Töröl", "Delete") : "",
                                        ]
                                          .filter(Boolean)
                                          .join(" · ") || "—"}
                                      </strong>
                                    </div>
                                  </div>
                                  {r.allowed_modules.length > 0 && (
                                    <div className="crm-chip-cloud">
                                      {r.allowed_modules.map((m) => (
                                        <span key={m} className="crm-tag-pill">
                                          {m}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* TAB 4: ANONIMIZED CONTRACTS & VAULT BRAIN FILES */}
                  {dossierTab === "anonim" && (
                    <div className="crm-dossier-tab-body">
                      <div className="sp-surface-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <strong>
                            {tr("AnonimPass szerződések és fájlok", "AnonimPass Contracts & Files")} (
                            {activity?.anonymized_docs.length || 0})
                          </strong>
                          {onOpenAnonimPass && (
                            <button type="button" className="btn-xs" onClick={onOpenAnonimPass}>
                              AnonimPass ↗
                            </button>
                          )}
                        </div>
                        {!activity || activity.anonymized_docs.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Ez a kapcsolat még nem szerepel anonimizált szerződésben vagy médiában.",
                              "No anonymized contracts or media referencing this contact yet."
                            )}
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            {activity.anonymized_docs.map((doc) => (
                              <div key={doc.item_id} className="crm-rel-card">
                                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                                  <strong>📄 {doc.file_name}</strong>
                                  <span className="pill-badge">
                                    {doc.pii_tokens_count} PII · {doc.secrets_redacted_count} {tr("titok", "secret")}
                                  </span>
                                </div>
                                <div className="muted-sm truncate" title={doc.source_path}>
                                  {tr("Eredeti fájl:", "Source file:")} {doc.source_path}
                                </div>
                                {doc.output_md_path && (
                                  <div className="muted-sm truncate" title={doc.output_md_path}>
                                    {tr("Anonimizált .md:", "Anonymized .md:")} {doc.output_md_path}
                                  </div>
                                )}
                                {doc.anon_tokens.length > 0 && (
                                  <div className="crm-chip-cloud">
                                    {doc.anon_tokens.map((tok) => (
                                      <span key={tok} className="crm-tag-pill">
                                        {tok}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="sp-surface-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <strong>
                            {tr("BrainPass tudásbázis dokumentumok", "BrainPass Knowledge Base Docs")} (
                            {activity?.brain_docs.length || 0})
                          </strong>
                          {onOpenBrainPass && (
                            <button type="button" className="btn-xs" onClick={onOpenBrainPass}>
                              BrainPass ↗
                            </button>
                          )}
                        </div>
                        {!activity || activity.brain_docs.length === 0 ? (
                          <div className="muted-sm">
                            {tr(
                              "Nincs BrainPass dokumentum hivatkozás.",
                              "No BrainPass document references."
                            )}
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {activity.brain_docs.map((bd) => (
                              <div key={bd.id} className="crm-rel-card">
                                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                  <strong>{bd.title}</strong>
                                  <span className="pill-badge">{bd.sensitivity}</span>
                                </div>
                                <div className="muted-sm truncate">
                                  {bd.source_kind} · {bd.source_uri}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* TAB 5: CROSS-APP HISTORY & CONVERSATIONS */}
                  {dossierTab === "history" && (
                    <div className="crm-dossier-tab-body">
                      <div className="crm-subrole-chips">
                        {[
                          { id: "all", hu: "Minden előzmény", en: "All Activity" },
                          { id: "conversations", hu: "Beszélgetések", en: "Conversations" },
                          { id: "projects", hu: "Projektek", en: "Projects" },
                          { id: "notes", hu: "Jegyzetek", en: "Notes" },
                          { id: "shares", hu: "Megosztások", en: "Share Links" },
                          { id: "audit", hu: "Audit napló", en: "Audit Log" },
                        ].map((hf) => (
                          <button
                            key={hf.id}
                            type="button"
                            className={`prj-preset-chip ${historyFilter === hf.id ? "active" : ""}`}
                            onClick={() => setHistoryFilter(hf.id as typeof historyFilter)}
                          >
                            {tr(hf.hu, hf.en)}
                          </button>
                        ))}
                      </div>

                      {(historyFilter === "all" || historyFilter === "conversations") && (
                        <div className="sp-surface-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <strong>
                              <MessageSquare size={14} style={{ verticalAlign: "middle" }} />{" "}
                              {tr("TalkPass & ConnectPass beszélgetések", "TalkPass & ConnectPass Conversations")} (
                              {activity?.conversations.length || 0})
                            </strong>
                            {onOpenConnectPass && (
                              <button type="button" className="btn-xs" onClick={onOpenConnectPass}>
                                ConnectPass ↗
                              </button>
                            )}
                          </div>
                          {!activity || activity.conversations.length === 0 ? (
                            <div className="muted-sm">
                              {tr("Nincs még rögzített üzenetváltás.", "No conversation history recorded yet.")}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {activity.conversations.map((c, idx) => (
                                <div key={`${c.channel_id}:${idx}`} className="crm-rel-card">
                                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                    <strong>
                                      {c.source_app === "connectpass" ? `ConnectPass (${c.provider})` : "TalkPass"} ·{" "}
                                      {c.channel_name}
                                    </strong>
                                    <span className="muted-sm">{formatTs(c.created_at_ms)}</span>
                                  </div>
                                  <div className="muted-sm">
                                    <strong>{c.sender}:</strong> {c.preview}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {(historyFilter === "all" || historyFilter === "projects") && (
                        <div className="sp-surface-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <strong>
                              {tr("ProjectPass projektek & feladatok", "ProjectPass Projects & Tasks")} (
                              {activity?.projects.length || 0})
                            </strong>
                            {onOpenProjectPass && (
                              <button type="button" className="btn-xs" onClick={onOpenProjectPass}>
                                ProjectPass ↗
                              </button>
                            )}
                          </div>
                          {!activity || activity.projects.length === 0 ? (
                            <div className="muted-sm">
                              {tr("Nincs kapcsolódó projekt vagy feladat.", "No linked projects or tasks.")}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {activity.projects.map((p, idx) => (
                                <div key={`${p.project_id}:${p.task_id}:${idx}`} className="crm-rel-card">
                                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                    <strong>
                                      {p.project_name}
                                      {p.task_title ? ` — ${p.task_title}` : ""}
                                    </strong>
                                    <span className="pill-badge">{p.status}</span>
                                  </div>
                                  <div className="muted-sm">
                                    {p.role_hint} · {formatTs(p.updated_at_ms)}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {(historyFilter === "all" || historyFilter === "notes") && (
                        <div className="sp-surface-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                            <strong>
                              {tr("NotesPass jegyzetek", "NotesPass Notes")} ({activity?.notes.length || 0})
                            </strong>
                            {onOpenNotesPass && (
                              <button type="button" className="btn-xs" onClick={onOpenNotesPass}>
                                NotesPass ↗
                              </button>
                            )}
                          </div>
                          {!activity || activity.notes.length === 0 ? (
                            <div className="muted-sm">
                              {tr("Nincs említés NotesPass jegyzetekben.", "No NotesPass mentions.")}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {activity.notes.map((n) => (
                                <div key={n.id} className="crm-rel-card">
                                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                    <strong>{n.title || tr("Cím nélküli jegyzet", "Untitled note")}</strong>
                                    <span className="muted-sm">{formatTs(n.updated_at_ms)}</span>
                                  </div>
                                  <div className="muted-sm">{n.preview}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {(historyFilter === "all" || historyFilter === "shares") &&
                        (activity?.share_links.length || 0) > 0 && (
                          <div className="sp-surface-card">
                            <strong>
                              {tr("SharePass megosztási linkek", "SharePass Links")} (
                              {activity?.share_links.length || 0})
                            </strong>
                            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                              {activity?.share_links.map((s) => (
                                <div key={s.id} className="crm-rel-card">
                                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                    <strong>🔗 {s.target_name}</strong>
                                    <span className="pill-badge">
                                      {s.permission} · {s.download_count}×
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                      {(historyFilter === "all" || historyFilter === "audit") && (
                        <div className="sp-surface-card">
                          <strong>
                            {tr("BLAKE3 Audit Napló", "BLAKE3 Audit Log")} (
                            {activity?.audit_history.length || 0})
                          </strong>
                          {!activity || activity.audit_history.length === 0 ? (
                            <div className="muted-sm">
                              {tr("Még nincs audit bejegyzés ehhez a névjegyhez.", "No audit trail entries yet.")}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              {activity.audit_history.map((a) => (
                                <div key={a.seq} className="crm-rel-card">
                                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                                    <strong>
                                      #{a.seq} · {a.action}
                                    </strong>
                                    <span className="muted-sm">{formatTs(a.ts_ms)}</span>
                                  </div>
                                  <div className="muted-sm">
                                    {a.actor} → {a.target}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </aside>
          )}
        </div>
      )}

      {/* Tabbed Enterprise Modals */}
      {companyDraft && (
        <CompanyFormModal
          initial={companyDraft.initial}
          companies={companies}
          canonicalPeople={people}
          groupCatalog={groupCatalog}
          customFieldDefs={customFieldDefs}
          onClose={() => setCompanyDraft(null)}
          onSave={handleSaveCompanyFromModal}
        />
      )}

      {personDraft && (
        <ContactFormModal
          initial={
            personDraft.initial ||
            (personDraft.prefillCompanyId || personDraft.prefillManagerId
              ? ({
                  id: "",
                  name: "",
                  email: "",
                  phone: "",
                  company: companyById.get(personDraft.prefillCompanyId || "")?.name || "",
                  role_tag: "colleague",
                  skillpass_id: "",
                  source: "manual",
                  notes: "",
                  created_at_ms: 0,
                  title: "",
                  company_id: personDraft.prefillCompanyId || "",
                  organization_ids: [],
                  tags: [],
                  groups: [],
                  manager_contact_id: personDraft.prefillManagerId || "",
                } as PersonDirectoryDto)
              : null)
          }
          companies={companies}
          canonicalPeople={people}
          groupCatalog={groupCatalog}
          customFieldDefs={customFieldDefs}
          onClose={() => setPersonDraft(null)}
          onSave={handleSavePersonFromModal}
        />
      )}

      {qrTarget && (
        <ContactQrVcardModal
          person={qrTarget.person}
          company={qrTarget.company}
          onClose={() => setQrTarget(null)}
          onShowToast={onShowToast}
        />
      )}

      {customFieldsOpen && (
        <CustomFieldManagerModal
          defs={customFieldDefs}
          onClose={() => setCustomFieldsOpen(false)}
          onChanged={() => void loadAll()}
          onShowToast={onShowToast}
        />
      )}

      {groupsModalOpen && (
        <ContactGroupManagerModal
          groups={groupCatalog}
          onClose={() => setGroupsModalOpen(false)}
          onChanged={() => void loadAll()}
          onOpenAutoPass={onOpenAutoPass}
          onShowToast={onShowToast}
        />
      )}

      {mergeModalIds && (selected?.kind === "company" || selected?.kind === "person" || primaryTab === "companies" || primaryTab === "people") && (
        <ContactMergeModal
          entityKind={selected?.kind === "company" || primaryTab === "companies" ? "company" : "person"}
          candidates={
            selected?.kind === "company" || primaryTab === "companies"
              ? companies.map((c) => ({ id: c.id, name: c.name, email: c.email, source: c.company_type }))
              : people.map((p) => ({ id: p.id, name: p.name, email: p.email, source: p.source }))
          }
          initialIds={mergeModalIds}
          onClose={() => setMergeModalIds(null)}
          onMerged={async (cid) => {
            setCheckedKeys(new Set());
            await loadAll();
            selectEntity(
              selected?.kind === "company" || primaryTab === "companies" ? "company" : "person",
              cid
            );
          }}
          onShowToast={onShowToast}
        />
      )}

      {duplicatesList && (
        <ContactDuplicatesModal
          clusters={duplicatesList}
          onClose={() => setDuplicatesList(null)}
          onMerged={async () => {
            await loadAll();
            const refreshed = await api.detectContactDuplicates().catch(() => []);
            setDuplicatesList(refreshed);
          }}
          onShowToast={onShowToast}
        />
      )}

      {importExportOpen && (
        <ContactImportExportModal
          people={people}
          companies={companies}
          onClose={() => setImportExportOpen(false)}
          onImported={() => void loadAll()}
          onShowToast={onShowToast}
        />
      )}

      {/* Agent Meta Modal */}
      {editingAgent && (
        <div className="modal-backdrop" onClick={() => setEditingAgent(null)}>
          <div className="modal-box" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{trf("Agent besorolása: {0}", "Assign Agent: {0}", [editingAgent.name])}</h3>
              <button type="button" className="icon-btn" onClick={() => setEditingAgent(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveAgentMeta} className="task-modal-form">
              <label className="task-modal-field">
                <span>{tr("Cég hozzárendelése", "Assign Company")}</span>
                <select value={agCompanyId} onChange={(e) => setAgCompanyId(e.target.value)}>
                  <option value="">{tr("— Nincs cég —", "— No company —")}</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="task-modal-field">
                <span>{tr("Szervezet ID-k (vesszővel)", "Organization IDs (comma-separated)")}</span>
                <input value={agOrgIds} onChange={(e) => setAgOrgIds(e.target.value)} placeholder="org_..." />
              </label>
              <label className="task-modal-field">
                <span>{tr("Címkék (vesszővel)", "Tags (comma-separated)")}</span>
                <input value={agTags} onChange={(e) => setAgTags(e.target.value)} />
              </label>
              <label className="task-modal-field">
                <span>{tr("Csoportok (vesszővel)", "Groups (comma-separated)")}</span>
                <input value={agGroups} onChange={(e) => setAgGroups(e.target.value)} />
              </label>
              <label className="task-modal-field">
                <span>{tr("Megjegyzés", "Notes")}</span>
                <textarea rows={2} value={agNotes} onChange={(e) => setAgNotes(e.target.value)} />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setEditingAgent(null)}>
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
    </div>
  );
};
