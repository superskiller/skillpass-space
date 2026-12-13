import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Building2,
  Check,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FolderOpen,
  Globe,
  Laptop,
  LayoutGrid,
  LayoutList,
  Link2,
  Mail,
  MessageSquare,
  Network,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Smartphone,
  Star,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { api, openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type {
  AgentDirectoryEntryDto,
  CompanyDto,
  ContactsDirectoryDto,
  DeviceDirectoryDto,
  PersonDirectoryDto,
  SkillPassOrgRefDto,
} from "../types/api";

interface ContactsPassViewProps {
  onOpenTalkPass?: () => void;
  onOpenAgentPass?: () => void;
  onShowToast: (msg: string) => void;
}

type EntityKind = "company" | "person" | "agent";
type SelectedEntityRef = { kind: EntityKind; id: string } | null;
type QuickView = "all" | "starred" | "companies" | "people" | "agents" | "orgs" | "devices";
type DirectoryLayout = "list" | "cards" | "tree";
type SortMode = "starred" | "alpha" | "kind";

const STARRED_STORAGE_KEY = "skillpass_contacts_starred_v1";

const COMPANY_TYPE_LABELS: Record<string, { labelHu: string; labelEn: string }> = {
  client: { labelHu: "Ügyfél", labelEn: "Client" },
  supplier: { labelHu: "Beszállító", labelEn: "Supplier" },
  group: { labelHu: "Cégcsoport / Holding", labelEn: "Group / Holding" },
  partner: { labelHu: "Partner", labelEn: "Partner" },
  own: { labelHu: "Saját cég", labelEn: "Own Company" },
};

const PERSON_ROLE_LABELS: Record<string, { labelHu: string; labelEn: string }> = {
  colleague: { labelHu: "Munkatárs", labelEn: "Colleague" },
  client: { labelHu: "Ügyfél", labelEn: "Client" },
  partner: { labelHu: "Partner", labelEn: "Partner" },
  supplier: { labelHu: "Beszállító", labelEn: "Supplier" },
};

function starKey(kind: EntityKind, id: string): string {
  return `${kind}:${id}`;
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

function toggleCsvToken(csv: string, token: string): string {
  const list = splitCsv(csv);
  const idx = list.indexOf(token);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(token);
  }
  return list.join(", ");
}

function buildCsvCell(val: string): string {
  const safe = val.replace(/"/g, '""');
  return `"${safe}"`;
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
  onOpenTalkPass,
  onOpenAgentPass,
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
        skillpassOrgs: SkillPassOrgRefDto[];
        devices: DeviceDirectoryDto[];
      }>("contactspass_v1"),
    []
  );
  const [dir, setDir] = useState<ContactsDirectoryDto | null>(() => initialCache?.dir ?? null);
  const [devices, setDevices] = useState<DeviceDirectoryDto[]>(() => initialCache?.devices ?? []);
  const [editingDevice, setEditingDevice] = useState<DeviceDirectoryDto | null>(null);
  const [devCustomName, setDevCustomName] = useState("");
  const [devColor, setDevColor] = useState("#1d6fe0");
  const [devNotes, setDevNotes] = useState("");
  const [skillpassOrgs, setSkillpassOrgs] = useState<SkillPassOrgRefDto[]>(
    () => initialCache?.skillpassOrgs ?? []
  );
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));

  // Navigation, filters, sorting & 3-pane selection
  const [quickView, setQuickView] = useState<QuickView>("all");
  const [companyTypeFilter, setCompanyTypeFilter] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [selectedGroup, setSelectedGroup] = useState<string>("all");
  const [selectedCompanyFilter, setSelectedCompanyFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [layout, setLayout] = useState<DirectoryLayout>("list");
  const [sortBy, setSortBy] = useState<SortMode>("starred");
  const [selected, setSelected] = useState<SelectedEntityRef>(null);
  const [starred, setStarred] = useState<Set<string>>(() => loadStarredSet());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Inline quick tag/group adder in Inspector
  const [inlineTagText, setInlineTagText] = useState("");
  const [inlineGroupText, setInlineGroupText] = useState("");

  // Company modal (grouped tabs for clean editing)
  const [companyModalOpen, setCompanyModalOpen] = useState(false);
  const [companyModalTab, setCompanyModalTab] = useState<"basic" | "billing" | "org">("basic");
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null);
  const [coName, setCoName] = useState("");
  const [coType, setCoType] = useState("client");
  const [coParentId, setCoParentId] = useState("");
  const [coTax, setCoTax] = useState("");
  const [coReg, setCoReg] = useState("");
  const [coIndustry, setCoIndustry] = useState("");
  const [coWebsite, setCoWebsite] = useState("");
  const [coEmail, setCoEmail] = useState("");
  const [coPhone, setCoPhone] = useState("");
  const [coAddress, setCoAddress] = useState("");
  const [coBilling, setCoBilling] = useState("");
  const [coIban, setCoIban] = useState("");
  const [coSpOrgId, setCoSpOrgId] = useState("");
  const [coSpOrgName, setCoSpOrgName] = useState("");
  const [coTags, setCoTags] = useState("");
  const [coGroups, setCoGroups] = useState("");
  const [coNotes, setCoNotes] = useState("");

  // Person modal
  const [personModalOpen, setPersonModalOpen] = useState(false);
  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [pName, setPName] = useState("");
  const [pTitle, setPTitle] = useState("");
  const [pEmail, setPEmail] = useState("");
  const [pPhone, setPPhone] = useState("");
  const [pRole, setPRole] = useState("colleague");
  const [pSkillPassId, setPSkillPassId] = useState("");
  const [pCompanyId, setPCompanyId] = useState("");
  const [pOrgIds, setPOrgIds] = useState("");
  const [pTags, setPTags] = useState("");
  const [pGroups, setPGroups] = useState("");
  const [pNotes, setPNotes] = useState("");

  // Agent meta modal
  const [editingAgent, setEditingAgent] = useState<AgentDirectoryEntryDto | null>(null);
  const [agCompanyId, setAgCompanyId] = useState("");
  const [agOrgIds, setAgOrgIds] = useState("");
  const [agTags, setAgTags] = useState("");
  const [agGroups, setAgGroups] = useState("");
  const [agNotes, setAgNotes] = useState("");

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [d, orgs, devs] = await Promise.all([
        api.getContactsDirectory(),
        api.listSkillPassOrgs().catch(() => [] as SkillPassOrgRefDto[]),
        api.listDevices().catch(() => [] as DeviceDirectoryDto[]),
      ]);
      setDir(d);
      setSkillpassOrgs(orgs);
      setDevices(devs);
      hasCacheRef.current = true;
      writeViewCache("contactspass_v1", { dir: d, skillpassOrgs: orgs, devices: devs });
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const companies = useMemo(() => dir?.companies ?? [], [dir]);
  const people = useMemo(() => dir?.people ?? [], [dir]);
  const agents = useMemo(() => dir?.agents ?? [], [dir]);
  const allTags = useMemo(() => dir?.all_tags ?? [], [dir]);
  const allGroups = useMemo(() => dir?.all_groups ?? [], [dir]);

  const companyById = useMemo(() => {
    const map = new Map<string, CompanyDto>();
    for (const c of companies) map.set(c.id, c);
    return map;
  }, [companies]);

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

  // Unified items for scanning & KPI math
  const allUnified = useMemo<UnifiedRow[]>(() => {
    const list: UnifiedRow[] = [];
    for (const c of companies) {
      list.push({
        kind: "company",
        id: c.id,
        name: c.name,
        subtitle:
          [companyTypeLabel(c.company_type), c.industry]
            .filter(Boolean)
            .join(" · ") || tr("Cégprofil", "Company Profile"),
        companyId: c.id,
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
          [p.title || personRoleLabel(p.role_tag), coName]
            .filter(Boolean)
            .join(" · ") || p.email,
        companyId: p.company_id,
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
        orgIds: a.organization_ids,
        tags: a.tags,
        groups: a.groups,
        agent: a,
      });
    }
    return list;
  }, [companies, people, agents, companyById, companyTypeLabel, personRoleLabel, tr]);

  const kpiCounts = useMemo(() => {
    const starredCount = allUnified.filter((u) => starred.has(starKey(u.kind, u.id))).length;
    const clientsCount = companies.filter((c) => c.company_type === "client").length;
    const suppliersCount = companies.filter((c) => c.company_type === "supplier").length;
    const orgLinkedCount = allUnified.filter((u) => u.orgIds.length > 0).length;
    return {
      total: allUnified.length,
      starredCount,
      companiesCount: companies.length,
      clientsCount,
      suppliersCount,
      peopleCount: people.length,
      agentsCount: agents.length,
      orgLinkedCount,
    };
  }, [allUnified, starred, companies, people.length, agents.length]);

  const tagCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of allUnified) {
      for (const t of u.tags) m.set(t, (m.get(t) || 0) + 1);
    }
    return m;
  }, [allUnified]);

  const groupCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of allUnified) {
      for (const g of u.groups) m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  }, [allUnified]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = allUnified.filter((u) => {
      if (quickView === "companies" && u.kind !== "company") return false;
      if (quickView === "people" && u.kind !== "person") return false;
      if (quickView === "agents" && u.kind !== "agent") return false;
      if (quickView === "starred" && !starred.has(starKey(u.kind, u.id))) return false;
      if (quickView === "orgs" && u.orgIds.length === 0) return false;

      if (companyTypeFilter !== "all") {
        if (u.kind !== "company" || u.companyType !== companyTypeFilter) return false;
      }
      if (selectedTag !== "all" && !u.tags.includes(selectedTag)) return false;
      if (selectedGroup !== "all" && !u.groups.includes(selectedGroup)) return false;
      if (selectedCompanyFilter !== "all") {
        const matchesCo =
          u.companyId === selectedCompanyFilter || u.orgIds.includes(selectedCompanyFilter);
        if (!matchesCo) return false;
      }
      if (!q) return true;

      const haystack = [
        u.name,
        u.subtitle,
        u.email || "",
        u.phone || "",
        u.tags.join(" "),
        u.groups.join(" "),
        u.orgIds.join(" "),
        u.company?.tax_number || "",
        u.company?.registration_number || "",
        u.company?.bank_iban || "",
        u.company?.skillpass_org_name || "",
        u.person?.skillpass_id || "",
        u.person?.notes || u.company?.notes || u.agent?.notes || "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    out.sort((a, b) => {
      if (sortBy === "starred") {
        const sa = starred.has(starKey(a.kind, a.id)) ? 0 : 1;
        const sb = starred.has(starKey(b.kind, b.id)) ? 0 : 1;
        if (sa !== sb) return sa - sb;
      } else if (sortBy === "kind") {
        const order: Record<EntityKind, number> = { company: 0, person: 1, agent: 2 };
        if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
      }
      return a.name.localeCompare(b.name, bcp47);
    });

    return out;
  }, [
    allUnified,
    quickView,
    starred,
    companyTypeFilter,
    selectedTag,
    selectedGroup,
    selectedCompanyFilter,
    search,
    sortBy,
    bcp47,
  ]);

  // Keep inspector selection valid & responsive when directory reloads
  useEffect(() => {
    if (filteredRows.length === 0) {
      return;
    }
    const stillVisible =
      selected && filteredRows.some((r) => r.kind === selected.kind && r.id === selected.id);
    if (!stillVisible) {
      setSelected({ kind: filteredRows[0].kind, id: filteredRows[0].id });
    }
  }, [filteredRows, selected]);

  useEffect(() => {
    setInlineTagText("");
    setInlineGroupText("");
  }, [selected]);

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

  // Modals openers & save handlers
  const openCompanyEditor = (c?: CompanyDto) => {
    setEditingCompanyId(c?.id || null);
    setCompanyModalTab("basic");
    setCoName(c?.name || "");
    setCoType(c?.company_type || "client");
    setCoParentId(c?.parent_company_id || "");
    setCoTax(c?.tax_number || "");
    setCoReg(c?.registration_number || "");
    setCoIndustry(c?.industry || "");
    setCoWebsite(c?.website || "");
    setCoEmail(c?.email || "");
    setCoPhone(c?.phone || "");
    setCoAddress(c?.address || "");
    setCoBilling(c?.billing_address || "");
    setCoIban(c?.bank_iban || "");
    setCoSpOrgId(c?.skillpass_org_id || "");
    setCoSpOrgName(c?.skillpass_org_name || "");
    setCoTags((c?.tags || []).join(", "));
    setCoGroups((c?.groups || []).join(", "));
    setCoNotes(c?.notes || "");
    setCompanyModalOpen(true);
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!coName.trim()) return;
    try {
      const saved = await api.upsertCompany({
        id: editingCompanyId || undefined,
        name: coName.trim(),
        company_type: coType,
        parent_company_id: coParentId,
        tax_number: coTax.trim(),
        registration_number: coReg.trim(),
        industry: coIndustry.trim(),
        website: coWebsite.trim(),
        email: coEmail.trim(),
        phone: coPhone.trim(),
        address: coAddress.trim(),
        billing_address: coBilling.trim(),
        bank_iban: coIban.trim(),
        skillpass_org_id: coSpOrgId.trim(),
        skillpass_org_name: coSpOrgName.trim(),
        tags: splitCsv(coTags),
        groups: splitCsv(coGroups),
        notes: coNotes,
      });
      setCompanyModalOpen(false);
      await loadAll();
      setSelected({ kind: "company", id: saved.id });
      onShowToast(
        editingCompanyId
          ? tr("Cégprofil frissítve.", "Company profile updated.")
          : tr("Új cég létrehozva.", "New company created.")
      );
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const openPersonEditor = (p?: PersonDirectoryDto, prefillCompanyId?: string) => {
    setEditingPersonId(p?.id || null);
    setPName(p?.name || "");
    setPTitle(p?.title || "");
    setPEmail(p?.email || "");
    setPPhone(p?.phone || "");
    setPRole(p?.role_tag || "colleague");
    setPSkillPassId(p?.skillpass_id || "");
    setPCompanyId(p?.company_id || prefillCompanyId || "");
    setPOrgIds((p?.organization_ids || []).join(", "));
    setPTags((p?.tags || []).join(", "));
    setPGroups((p?.groups || []).join(", "));
    setPNotes(p?.notes || "");
    setPersonModalOpen(true);
  };

  const handleSavePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pName.trim()) return;
    try {
      const saved = await api.upsertPersonDirectory({
        id: editingPersonId || undefined,
        name: pName.trim(),
        title: pTitle.trim(),
        email: pEmail.trim(),
        phone: pPhone.trim(),
        role_tag: pRole,
        skillpass_id: pSkillPassId.trim(),
        company_id: pCompanyId,
        company: companyById.get(pCompanyId)?.name || "",
        organization_ids: splitCsv(pOrgIds),
        tags: splitCsv(pTags),
        groups: splitCsv(pGroups),
        notes: pNotes,
      });
      setPersonModalOpen(false);
      await loadAll();
      setSelected({ kind: "person", id: saved.id });
      onShowToast(
        editingPersonId
          ? tr("Kapcsolat frissítve.", "Contact updated.")
          : tr("Új személy mentve.", "New person saved.")
      );
    } catch (err) {
      onShowToast(String(err));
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
      setSelected({ kind: "agent", id: agentId });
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

  // Inline quick tag/group persistence right inside the 360 Inspector
  const mutateEntityTagsGroups = async (
    mode: "tags" | "groups",
    action: "add" | "remove",
    token: string
  ) => {
    const clean = token.trim().replace(/^#/, "");
    if (!clean || !selected) return;

    try {
      if (selected.kind === "company" && activeCompany) {
        const curTags = [...activeCompany.tags];
        const curGroups = [...activeCompany.groups];
        const target = mode === "tags" ? curTags : curGroups;
        const nextList =
          action === "add"
            ? Array.from(new Set([...target, clean]))
            : target.filter((x) => x !== clean);
        await api.upsertCompany({
          id: activeCompany.id,
          name: activeCompany.name,
          company_type: activeCompany.company_type,
          parent_company_id: activeCompany.parent_company_id,
          tax_number: activeCompany.tax_number,
          registration_number: activeCompany.registration_number,
          industry: activeCompany.industry,
          website: activeCompany.website,
          email: activeCompany.email,
          phone: activeCompany.phone,
          address: activeCompany.address,
          billing_address: activeCompany.billing_address,
          bank_iban: activeCompany.bank_iban,
          skillpass_org_id: activeCompany.skillpass_org_id,
          skillpass_org_name: activeCompany.skillpass_org_name,
          tags: mode === "tags" ? nextList : curTags,
          groups: mode === "groups" ? nextList : curGroups,
          notes: activeCompany.notes,
        });
      } else if (selected.kind === "person" && activePerson) {
        const curTags = [...activePerson.tags];
        const curGroups = [...activePerson.groups];
        const target = mode === "tags" ? curTags : curGroups;
        const nextList =
          action === "add"
            ? Array.from(new Set([...target, clean]))
            : target.filter((x) => x !== clean);
        await api.upsertPersonDirectory({
          id: activePerson.id,
          name: activePerson.name,
          email: activePerson.email,
          phone: activePerson.phone,
          company: activePerson.company,
          role_tag: activePerson.role_tag,
          skillpass_id: activePerson.skillpass_id,
          notes: activePerson.notes,
          title: activePerson.title,
          company_id: activePerson.company_id,
          organization_ids: activePerson.organization_ids,
          tags: mode === "tags" ? nextList : curTags,
          groups: mode === "groups" ? nextList : curGroups,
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

  // Export utilities (CSV & vCard)
  const exportFilteredCsv = () => {
    const header = [
      tr("Típus", "Type"),
      tr("Név", "Name"),
      tr("Alcím / Szerep", "Subtitle / Role"),
      tr("E-mail", "Email"),
      tr("Telefon", "Phone"),
      tr("Címkék", "Tags"),
      tr("Csoportok", "Groups"),
    ].join(",");
    const lines = filteredRows.map((r) =>
      [
        buildCsvCell(r.kind),
        buildCsvCell(r.name),
        buildCsvCell(r.subtitle),
        buildCsvCell(r.email || ""),
        buildCsvCell(r.phone || ""),
        buildCsvCell(r.tags.join("; ")),
        buildCsvCell(r.groups.join("; ")),
      ].join(",")
    );
    const blob = new Blob(["\uFEFF" + [header, ...lines].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "contactspass-export.csv";
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(
      trf("CSV exportálva ({0} elem).", "CSV exported ({0} items).", [filteredRows.length])
    );
  };

  const exportPersonVcard = (p: PersonDirectoryDto) => {
    const coName = p.company_id ? companyById.get(p.company_id)?.name || p.company : p.company;
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${p.name}`,
      coName ? `ORG:${coName}` : "",
      p.title ? `TITLE:${p.title}` : "",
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

  const resetAllFilters = () => {
    setQuickView("all");
    setCompanyTypeFilter("all");
    setSelectedTag("all");
    setSelectedGroup("all");
    setSelectedCompanyFilter("all");
    setSearch("");
  };

  const hasActiveFilter =
    quickView !== "all" ||
    companyTypeFilter !== "all" ||
    selectedTag !== "all" ||
    selectedGroup !== "all" ||
    selectedCompanyFilter !== "all" ||
    search.trim() !== "";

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
    const linkedAgents = agents.filter((a) => a.company_id === c.id).length;
    const isSel = selected?.kind === "company" && selected.id === c.id;
    return (
      <div key={c.id} className="crm-tree-branch" style={{ marginLeft: depth > 0 ? 18 : 0 }}>
        <button
          type="button"
          className={`crm-tree-node ${isSel ? "selected" : ""}`}
          onClick={() => setSelected({ kind: "company", id: c.id })}
        >
          <span className="crm-avatar" style={{ background: avatarGradient("company", c.name) }}>
            {avatarInitials(c.name)}
          </span>
          <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
            <div className="crm-row-title">{c.name}</div>
            <div className="crm-row-sub">
              {companyTypeLabel(c.company_type)}
              {c.skillpass_org_id ? ` · 🔗 ${c.skillpass_org_name || c.skillpass_org_id}` : ""}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className="pill-badge">👤 {linkedPeople}</span>
            <span className="pill-badge">🤖 {linkedAgents}</span>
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

  return (
    <div className="suite-page">
      {/* Header + Search + Primary Creation Actions */}
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="crm-brand-icon">
            <Users size={20} color="#fff" />
          </div>
          <div>
            <h2 style={{ margin: 0 }}>ContactsPass CRM</h2>
            <div className="muted-sm">
              {tr(
                "Egységes cég-, személy- és AI agent címtár · 360°-os profil, cégfa, gyors címkézés és SkillPass.id szervezet kapcsolat",
                "Unified company, person, and AI agent directory · 360° profile, company tree, quick tagging, and SkillPass.id organization links"
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div className="superapp-search" style={{ minWidth: 230 }}>
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Keresés (név, adószám, IBAN, #címke)...", "Search (name, tax ID, IBAN, #tag)...")}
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
          <button type="button" className="btn-sm primary" onClick={() => openCompanyEditor()}>
            <Building2 size={14} /> {tr("+ Új cég", "+ New Company")}
          </button>
          <button type="button" className="btn-sm primary" onClick={() => openPersonEditor()}>
            <UserPlus size={14} /> {tr("+ Új személy", "+ New Person")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={exportFilteredCsv}
            title={tr("Szűrt névjegyek exportálása CSV-be", "Export filtered contacts to CSV")}
          >
            <Download size={13} /> CSV
          </button>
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

      {/* Clickable Smart KPI Filter Strip */}
      <div className="crm-kpi-strip">
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "all" && companyTypeFilter === "all" ? "active" : ""}`}
          onClick={() => {
            setQuickView("all");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("Összes kapcsolat", "All Contacts")}</span>
          <strong>{kpiCounts.total}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "starred" ? "active" : ""}`}
          onClick={() => {
            setQuickView("starred");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("⭐ Kedvencek", "⭐ Starred")}</span>
          <strong>{kpiCounts.starredCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "companies" && companyTypeFilter === "all" ? "active" : ""}`}
          onClick={() => {
            setQuickView("companies");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("🏢 Cégek", "🏢 Companies")}</span>
          <strong>{kpiCounts.companiesCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${companyTypeFilter === "client" ? "active" : ""}`}
          onClick={() => {
            setQuickView("companies");
            setCompanyTypeFilter(companyTypeFilter === "client" ? "all" : "client");
          }}
        >
          <span>{tr("🤝 Ügyfelek", "🤝 Clients")}</span>
          <strong>{kpiCounts.clientsCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${companyTypeFilter === "supplier" ? "active" : ""}`}
          onClick={() => {
            setQuickView("companies");
            setCompanyTypeFilter(companyTypeFilter === "supplier" ? "all" : "supplier");
          }}
        >
          <span>{tr("🚚 Beszállítók", "🚚 Suppliers")}</span>
          <strong>{kpiCounts.suppliersCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "people" ? "active" : ""}`}
          onClick={() => {
            setQuickView("people");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("👤 Emberek", "👤 People")}</span>
          <strong>{kpiCounts.peopleCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "agents" ? "active" : ""}`}
          onClick={() => {
            setQuickView("agents");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("🤖 AI Agentek", "🤖 AI Agents")}</span>
          <strong>{kpiCounts.agentsCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "orgs" ? "active" : ""}`}
          onClick={() => {
            setQuickView("orgs");
            setCompanyTypeFilter("all");
          }}
        >
          <span>🔗 SkillPass.id Org</span>
          <strong>{kpiCounts.orgLinkedCount}</strong>
        </button>
        <button
          type="button"
          className={`crm-kpi-pill ${quickView === "devices" ? "active" : ""}`}
          onClick={() => {
            setQuickView("devices");
            setCompanyTypeFilter("all");
          }}
        >
          <span>{tr("💻 SkillPass.ID Gépek", "💻 SkillPass.ID Devices")}</span>
          <strong>{devices.length}</strong>
        </button>
      </div>

      {/* 3-Pane CRM Workspace: Navigation | Directory | 360 Inspector */}
      <div className="crm-workspace">
        {/* LEFT PANE: Smart Navigation, Companies, Groups & Tags */}
        <aside className="crm-nav-pane">
          <div className="crm-nav-section">
            <div className="crm-nav-label">{tr("CÉGEK GYORSSZŰRŐ", "COMPANY QUICK FILTER")}</div>
            <button
              type="button"
              className={`crm-nav-btn ${selectedCompanyFilter === "all" ? "active" : ""}`}
              onClick={() => setSelectedCompanyFilter("all")}
            >
              <span>{tr("Minden cég & szervezet", "All companies & organizations")}</span>
              <span className="pill-badge">{companies.length}</span>
            </button>
            {companies.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`crm-nav-btn ${selectedCompanyFilter === c.id ? "active" : ""}`}
                onClick={() =>
                  setSelectedCompanyFilter(selectedCompanyFilter === c.id ? "all" : c.id)
                }
              >
                <span className="truncate">{c.name}</span>
                <span className="pill-badge">
                  {companyTypeLabel(c.company_type).split(" ")[0]}
                </span>
              </button>
            ))}
          </div>

          <div className="crm-nav-section">
            <div className="crm-nav-label">{tr("CSOPORTOK", "GROUPS")}</div>
            <div className="crm-chip-cloud">
              <button
                type="button"
                className={`prj-preset-chip ${selectedGroup === "all" ? "active" : ""}`}
                onClick={() => setSelectedGroup("all")}
              >
                {tr("Mind", "All")}
              </button>
              {allGroups.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={`prj-preset-chip ${selectedGroup === g ? "active" : ""}`}
                  onClick={() => setSelectedGroup(selectedGroup === g ? "all" : g)}
                >
                  👥 {g} ({groupCounts.get(g) || 0})
                </button>
              ))}
            </div>
          </div>

          <div className="crm-nav-section">
            <div className="crm-nav-label">{tr("CÍMKÉK", "TAGS")}</div>
            <div className="crm-chip-cloud">
              <button
                type="button"
                className={`prj-preset-chip ${selectedTag === "all" ? "active" : ""}`}
                onClick={() => setSelectedTag("all")}
              >
                {tr("Mind", "All")}
              </button>
              {allTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`prj-preset-chip ${selectedTag === t ? "active" : ""}`}
                  onClick={() => setSelectedTag(selectedTag === t ? "all" : t)}
                >
                  #{t} ({tagCounts.get(t) || 0})
                </button>
              ))}
            </div>
          </div>

          {hasActiveFilter && (
            <button type="button" className="btn-xs danger" onClick={resetAllFilters}>
              <X size={12} /> {tr("Összes szűrő törlése", "Clear all filters")}
            </button>
          )}
        </aside>

        {/* CENTER PANE: Scannable Directory (List / Cards / Tree) */}
        <section className="crm-list-pane">
          <div className="crm-list-toolbar">
            <span className="muted-sm">
              <strong>{filteredRows.length}</strong> {tr("találat", "results")}
            </span>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <select
                className="lang-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortMode)}
                title={tr("Rendezés", "Sort by")}
              >
                <option value="starred">{tr("Kedvencek elöl", "Starred first")}</option>
                <option value="alpha">{tr("Név (A–Z)", "Name (A–Z)")}</option>
                <option value="kind">{tr("Típus szerint", "By type")}</option>
              </select>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${layout === "list" ? "active" : ""}`}
                  onClick={() => setLayout("list")}
                  title={tr("Lista nézet", "List view")}
                >
                  <LayoutList size={13} /> {tr("Lista", "List")}
                </button>
                <button
                  type="button"
                  className={`seg-btn ${layout === "cards" ? "active" : ""}`}
                  onClick={() => setLayout("cards")}
                  title={tr("Kártya nézet", "Cards view")}
                >
                  <LayoutGrid size={13} /> {tr("Kártyák", "Cards")}
                </button>
                <button
                  type="button"
                  className={`seg-btn ${layout === "tree" ? "active" : ""}`}
                  onClick={() => setLayout("tree")}
                  title={tr("Cégcsoport hierarchia", "Company group hierarchy")}
                >
                  <Network size={13} /> {tr("Cégfa", "Org Tree")}
                </button>
              </div>
            </div>
          </div>

          {loading && !dir ? (
            <ModuleSkeleton variant="list" />
          ) : quickView === "devices" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "4px 0" }}>
              {devices.length === 0 ? (
                <div className="superapp-empty">
                  {tr(
                    "Még nincs regisztrált SkillPass.ID gép ebben a címtárban. Lépj be SkillPass.ID-vel a felső sávban!",
                    "No SkillPass.ID devices registered in this directory yet. Sign in with SkillPass.ID in the top bar!"
                  )}
                </div>
              ) : (
                Object.entries(
                  devices.reduce<Record<string, { title: string; subtitle: string; items: DeviceDirectoryDto[] }>>(
                    (acc, dev) => {
                      const groupKey = dev.owner_sub || dev.owner_email || "skillpass-owner";
                      if (!acc[groupKey]) {
                        acc[groupKey] = {
                          title: dev.owner_name || dev.owner_email || tr("SkillPass.ID fiók", "SkillPass.ID Account"),
                          subtitle: dev.owner_email && dev.owner_name ? dev.owner_email : dev.owner_sub,
                          items: [],
                        };
                      }
                      acc[groupKey].items.push(dev);
                      return acc;
                    },
                    {}
                  )
                ).map(([groupKey, group]) => (
                  <div
                    key={groupKey}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 10,
                      padding: 12,
                      background: "var(--surface)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <div>
                        <strong>🔑 {group.title}</strong>
                        {group.subtitle && <div className="muted-sm">{group.subtitle}</div>}
                      </div>
                      <span className="pill-badge ok">
                        {group.items.length}{" "}
                        {group.items.length === 1 ? tr("gép", "device") : tr("gép", "devices")}
                      </span>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 12 }}>
                      {group.items.map((dev) => {
                        const distinctSubs = Array.from(
                          new Set(dev.logged_in_users.map((u) => u.user_sub).filter(Boolean))
                        );
                        const hasOtherLogin =
                          distinctSubs.length > 1 ||
                          dev.logged_in_users.some(
                            (u) => dev.owner_sub && u.user_sub && u.user_sub !== dev.owner_sub
                          );
                        const isMobileOs = dev.os.toLowerCase().includes("android") || dev.os.toLowerCase().includes("ios");
                        const isEditing = editingDevice?.id === dev.id;
                        return (
                          <div
                            key={dev.id}
                            style={{
                              border: "1px solid var(--border)",
                              borderLeft: `4px solid ${dev.color || "#1d6fe0"}`,
                              borderRadius: 8,
                              padding: 10,
                              background: "var(--panel)",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
                              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                                <span style={{ color: dev.color || "#1d6fe0", display: "inline-flex" }}>
                                  {isMobileOs ? <Smartphone size={18} /> : <Laptop size={18} />}
                                </span>
                                <div>
                                  <div style={{ fontWeight: 600 }}>
                                    {dev.custom_name?.trim() ? dev.custom_name : dev.device_name}
                                  </div>
                                  <div className="muted-sm">
                                    {dev.device_name} · {dev.os || tr("ismeretlen OS", "unknown OS")}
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
                                    setDevCustomName(dev.custom_name || "");
                                    setDevColor(dev.color || "#1d6fe0");
                                    setDevNotes(dev.notes || "");
                                  }
                                }}
                              >
                                <Edit3 size={12} />{" "}
                                {isEditing ? tr("Bezárás", "Close") : tr("Név / Szín", "Name / Color")}
                              </button>
                            </div>

                            {hasOtherLogin && (
                              <div
                                style={{
                                  marginTop: 8,
                                  padding: "6px 8px",
                                  borderRadius: 6,
                                  background: "rgba(245, 158, 11, 0.14)",
                                  border: "1px solid rgba(245, 158, 11, 0.45)",
                                  fontSize: 12,
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <ShieldAlert size={14} style={{ color: "#d97706", flexShrink: 0 }} />
                                <strong>
                                  {tr(
                                    "Más SkillPass.ID is belépett erre a gépre:",
                                    "Another SkillPass.ID also signed in on this device:"
                                  )}
                                </strong>
                                <span>
                                  {dev.logged_in_users
                                    .map((u) => u.user_email || u.user_name || u.user_sub)
                                    .join(", ")}
                                </span>
                              </div>
                            )}

                            {isEditing && (
                              <div
                                style={{
                                  marginTop: 10,
                                  paddingTop: 10,
                                  borderTop: "1px solid var(--border)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 8,
                                }}
                              >
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                                  <input
                                    type="text"
                                    className="filter-input"
                                    style={{ flex: 1, minWidth: 160 }}
                                    value={devCustomName}
                                    onChange={(e) => setDevCustomName(e.target.value)}
                                    placeholder={tr("Egyéni gépnév (pl. Fő Stúdió)", "Custom device name (e.g. Main Studio)")}
                                  />
                                  <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                                    {["#1d6fe0", "#0d9488", "#059669", "#7c3aed", "#ea580c", "#dc2626"].map((c) => (
                                      <button
                                        key={c}
                                        type="button"
                                        onClick={() => setDevColor(c)}
                                        style={{
                                          width: 18,
                                          height: 18,
                                          borderRadius: "999px",
                                          background: c,
                                          border: devColor === c ? "2px solid var(--text)" : "1px solid var(--border)",
                                          cursor: "pointer",
                                        }}
                                        title={c}
                                      />
                                    ))}
                                    <input
                                      type="color"
                                      value={devColor}
                                      onChange={(e) => setDevColor(e.target.value)}
                                      style={{ width: 26, height: 22, padding: 0, border: "none", background: "transparent" }}
                                    />
                                  </div>
                                </div>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                  <input
                                    type="text"
                                    className="filter-input"
                                    style={{ flex: 1 }}
                                    value={devNotes}
                                    onChange={(e) => setDevNotes(e.target.value)}
                                    placeholder={tr("Megjegyzés (opcionális)", "Notes (optional)")}
                                  />
                                  <button
                                    type="button"
                                    className="btn-sm primary"
                                    onClick={async () => {
                                      try {
                                        await api.saveDevice({
                                          id: dev.id,
                                          device_name: dev.device_name,
                                          custom_name: devCustomName,
                                          color: devColor,
                                          notes: devNotes,
                                        });
                                        setEditingDevice(null);
                                        await loadAll();
                                        onShowToast(tr("Gép név és szín elmentve.", "Device name and color saved."));
                                      } catch (err) {
                                        onShowToast(String(err));
                                      }
                                    }}
                                  >
                                    <Check size={13} /> {tr("Mentés", "Save")}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : layout === "tree" ? (
            <div className="crm-tree-list">
              {treeRoots.roots.length === 0 ? (
                <div className="superapp-empty">
                  {tr(
                    "Még nincs cég felvéve a cégfához. Kattints a „+ Új cég” gombra!",
                    "No companies added to the org tree yet. Click \"+ New Company\"!"
                  )}
                </div>
              ) : (
                treeRoots.roots.map((r) => renderCompanyTreeNode(r, 0))
              )}
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="superapp-empty">
              {tr("Nincs találat a jelenlegi szűréssel.", "No results match the current filter.")}
              {hasActiveFilter && (
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn-sm" onClick={resetAllFilters}>
                    {tr("Szűrők törlése", "Clear filters")}
                  </button>
                </div>
              )}
            </div>
          ) : layout === "list" ? (
            <div className="crm-list-rows">
              {filteredRows.map((row) => {
                const isSel = selected?.kind === row.kind && selected.id === row.id;
                const isFav = starred.has(starKey(row.kind, row.id));
                return (
                  <div
                    key={`${row.kind}-${row.id}`}
                    className={`crm-row ${isSel ? "selected" : ""}`}
                    onClick={() => setSelected({ kind: row.kind, id: row.id })}
                  >
                    <div
                      className="crm-avatar"
                      style={{ background: avatarGradient(row.kind, row.name) }}
                    >
                      {row.kind === "agent" ? <Bot size={15} /> : avatarInitials(row.name)}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span className="crm-row-title">{row.name}</span>
                        <span className={`crm-kind-tag ${row.kind}`}>
                          {row.kind === "company"
                            ? tr("Cég", "Company")
                            : row.kind === "person"
                            ? tr("Személy", "Person")
                            : "AI Agent"}
                        </span>
                        {row.orgIds.length > 0 && (
                          <span className="pill-badge online">🔗 Org</span>
                        )}
                      </div>
                      <div className="crm-row-sub truncate">{row.subtitle}</div>
                    </div>
                    <div className="crm-row-actions">
                      {row.email && (
                        <button
                          type="button"
                          className="icon-btn"
                          title={trf("E-mail másolása: {0}", "Copy email: {0}", [row.email])}
                          onClick={(e) => {
                            e.stopPropagation();
                            void copyText(row.email || "", tr("E-mail cím", "Email address"));
                          }}
                        >
                          <Mail size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={`icon-btn ${isFav ? "crm-star-active" : ""}`}
                        title={
                          isFav
                            ? tr("Eltávolítás a kedvencekből", "Remove from starred")
                            : tr("Kedvencnek jelölés", "Add to starred")
                        }
                        onClick={(e) => toggleStar(row.kind, row.id, e)}
                      >
                        <Star size={13} fill={isFav ? "#f59e0b" : "none"} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="crm-cards-grid">
              {filteredRows.map((row) => {
                const isSel = selected?.kind === row.kind && selected.id === row.id;
                const isFav = starred.has(starKey(row.kind, row.id));
                return (
                  <article
                    key={`${row.kind}-${row.id}`}
                    className={`crm-card ${isSel ? "selected" : ""}`}
                    onClick={() => setSelected({ kind: row.kind, id: row.id })}
                  >
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <div
                        className="crm-avatar"
                        style={{ background: avatarGradient(row.kind, row.name) }}
                      >
                        {row.kind === "agent" ? <Bot size={15} /> : avatarInitials(row.name)}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="crm-row-title truncate">{row.name}</div>
                        <div className="crm-row-sub truncate">{row.subtitle}</div>
                      </div>
                      <button
                        type="button"
                        className={`icon-btn ${isFav ? "crm-star-active" : ""}`}
                        onClick={(e) => toggleStar(row.kind, row.id, e)}
                      >
                        <Star size={13} fill={isFav ? "#f59e0b" : "none"} />
                      </button>
                    </div>
                    {(row.groups.length > 0 || row.tags.length > 0) && (
                      <div className="keep-labels">
                        {row.groups.slice(0, 2).map((g) => (
                          <span key={g} className="pill-badge">
                            👥 {g}
                          </span>
                        ))}
                        {row.tags.slice(0, 3).map((t) => (
                          <span key={t} className="keep-chip">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* RIGHT PANE: 360-Degree Inspector & Inline Tagging */}
        <aside className="crm-inspector-pane">
          {activeCompany ? (
            <>
              <div className="crm-inspector-hero">
                <div
                  className="crm-avatar lg"
                  style={{ background: avatarGradient("company", activeCompany.name) }}
                >
                  {avatarInitials(activeCompany.name)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3 style={{ margin: "0 0 4px" }}>{activeCompany.name}</h3>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span className="pill-badge">
                      {companyTypeLabel(activeCompany.company_type)}
                    </span>
                    {activeCompany.skillpass_org_id && (
                      <button
                        type="button"
                        className="pill-badge online"
                        style={{ cursor: "pointer" }}
                        onClick={() =>
                          openExternalBrowserUrl(
                            `https://skillpass.id/${tr("hu", "en")}/account/dashboard`
                          )
                        }
                        title={tr("SkillPass.id Szervezet megnyitása", "Open SkillPass.id Organization")}
                      >
                        🔗 {activeCompany.skillpass_org_name || activeCompany.skillpass_org_id}
                      </button>
                    )}
                  </div>
                  {activeCompany.parent_company_id &&
                    companyById.get(activeCompany.parent_company_id) && (
                      <button
                        type="button"
                        className="crm-link-btn"
                        onClick={() =>
                          setSelected({ kind: "company", id: activeCompany.parent_company_id })
                        }
                      >
                        ↳ {tr("Cégcsoport:", "Parent group:")}{" "}
                        {companyById.get(activeCompany.parent_company_id)?.name}
                      </button>
                    )}
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    className={`icon-btn ${
                      starred.has(starKey("company", activeCompany.id)) ? "crm-star-active" : ""
                    }`}
                    onClick={(e) => toggleStar("company", activeCompany.id, e)}
                  >
                    <Star
                      size={14}
                      fill={
                        starred.has(starKey("company", activeCompany.id)) ? "#f59e0b" : "none"
                      }
                    />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => openCompanyEditor(activeCompany)}
                    title={tr("Cégprofil szerkesztése", "Edit company profile")}
                  >
                    <Edit3 size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={async () => {
                      await api.deleteCompany(activeCompany.id);
                      setSelected(null);
                      await loadAll();
                      onShowToast(tr("Cég törölve.", "Company deleted."));
                    }}
                    title={tr("Törlés", "Delete")}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              {/* 1-Click Company Actions */}
              <div className="crm-inspector-actions">
                <button
                  type="button"
                  className="btn-xs primary"
                  onClick={() => openPersonEditor(undefined, activeCompany.id)}
                >
                  <UserPlus size={12} /> {tr("+ Személy ehhez a céghez", "+ Add Person to Company")}
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => {
                    const block = [
                      activeCompany.name,
                      activeCompany.tax_number
                        ? `${tr("Adószám", "Tax ID")}: ${activeCompany.tax_number}`
                        : "",
                      activeCompany.registration_number
                        ? `${tr("Cgj.", "Reg. No.")}: ${activeCompany.registration_number}`
                        : "",
                      activeCompany.billing_address || activeCompany.address
                        ? `${tr("Számlázási cím", "Billing address")}: ${
                            activeCompany.billing_address || activeCompany.address
                          }`
                        : "",
                      activeCompany.bank_iban ? `IBAN: ${activeCompany.bank_iban}` : "",
                    ]
                      .filter(Boolean)
                      .join("\n");
                    void copyText(block, tr("Számlázási adatok", "Billing details"), "billing");
                  }}
                >
                  {copiedKey === "billing" ? <Check size={12} /> : <Copy size={12} />}{" "}
                  {tr("Számlázási blokk", "Billing Block")}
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
              </div>

              {/* Structured Info Grid with 1-Click Copy */}
              <div className="crm-info-grid">
                {[
                  { label: tr("Adószám", "Tax ID"), value: activeCompany.tax_number, key: "tax" },
                  {
                    label: tr("Cégjegyzékszám", "Registration No."),
                    value: activeCompany.registration_number,
                    key: "reg",
                  },
                  { label: tr("Iparág", "Industry"), value: activeCompany.industry, key: "ind" },
                  { label: tr("E-mail", "Email"), value: activeCompany.email, key: "mail" },
                  { label: tr("Telefon", "Phone"), value: activeCompany.phone, key: "tel" },
                  { label: "IBAN", value: activeCompany.bank_iban, key: "iban" },
                  { label: tr("Székhely", "Address"), value: activeCompany.address, key: "addr" },
                  {
                    label: tr("Számlázási cím", "Billing Address"),
                    value: activeCompany.billing_address,
                    key: "bill",
                  },
                ]
                  .filter((f) => f.value.trim() !== "")
                  .map((field) => (
                    <div key={field.key} className="crm-info-cell">
                      <span className="crm-info-label">{field.label}</span>
                      <div className="crm-info-val-row">
                        <span className="truncate">{field.value}</span>
                        <button
                          type="button"
                          className="crm-copy-btn"
                          onClick={() => void copyText(field.value, field.label, field.key)}
                          title={trf("{0} másolása", "Copy {0}", [field.label])}
                        >
                          {copiedKey === field.key ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                      </div>
                    </div>
                  ))}
              </div>

              {/* Inline Tag & Group Editor */}
              <div className="crm-rel-section">
                <div className="crm-nav-label">
                  {tr("CSOPORTOK & CÍMKÉK (GYORSSZERKESZTÉS)", "GROUPS & TAGS (QUICK EDIT)")}
                </div>
                <div className="crm-inline-tagger">
                  {activeCompany.groups.map((g) => (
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
                  {activeCompany.tags.map((t) => (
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
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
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

              {/* Linked People & Agents */}
              <div className="crm-rel-section">
                <div className="crm-nav-label">
                  {tr("CÉGHEZ TARTOZÓ EMBEREK", "PEOPLE AT THIS COMPANY")} (
                  {people.filter((p) => p.company_id === activeCompany.id).length})
                </div>
                {people.filter((p) => p.company_id === activeCompany.id).length === 0 ? (
                  <div className="muted-sm">
                    {tr("Még nincs hozzárendelt személy.", "No people assigned yet.")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {people
                      .filter((p) => p.company_id === activeCompany.id)
                      .map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="crm-rel-item"
                          onClick={() => setSelected({ kind: "person", id: p.id })}
                        >
                          <span
                            className="crm-avatar sm"
                            style={{ background: avatarGradient("person", p.name) }}
                          >
                            {avatarInitials(p.name)}
                          </span>
                          <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                            <div className="crm-row-title">{p.name}</div>
                            <div className="crm-row-sub">
                              {p.title || personRoleLabel(p.role_tag)}
                            </div>
                          </div>
                        </button>
                      ))}
                  </div>
                )}
              </div>

              <div className="crm-rel-section">
                <div className="crm-nav-label">
                  {tr("AI AGENTEK ENNÉL A CÉGNÉL", "AI AGENTS AT THIS COMPANY")} (
                  {agents.filter((a) => a.company_id === activeCompany.id).length})
                </div>
                {agents.filter((a) => a.company_id === activeCompany.id).length === 0 ? (
                  <div className="muted-sm">
                    {tr("Nincs hozzárendelt AgentPass agent.", "No AgentPass agents assigned.")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {agents
                      .filter((a) => a.company_id === activeCompany.id)
                      .map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          className="crm-rel-item"
                          onClick={() => setSelected({ kind: "agent", id: a.id })}
                        >
                          <span
                            className="crm-avatar sm"
                            style={{ background: avatarGradient("agent", a.name) }}
                          >
                            <Bot size={12} />
                          </span>
                          <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                            <div className="crm-row-title">{a.name}</div>
                            <div className="crm-row-sub">
                              {a.provider} · {a.model_name || tr("alapmodell", "default model")}
                            </div>
                          </div>
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {activeCompany.notes && (
                <div className="crm-rel-section">
                  <div className="crm-nav-label">{tr("MEGJEGYZÉS", "NOTES")}</div>
                  <div className="crm-notes-box">{activeCompany.notes}</div>
                </div>
              )}
            </>
          ) : activePerson ? (
            <>
              <div className="crm-inspector-hero">
                <div
                  className="crm-avatar lg"
                  style={{ background: avatarGradient("person", activePerson.name) }}
                >
                  {avatarInitials(activePerson.name)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3 style={{ margin: "0 0 4px" }}>{activePerson.name}</h3>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span className="pill-badge">
                      {personRoleLabel(activePerson.role_tag)}
                    </span>
                    {activePerson.title && (
                      <span className="muted-sm">{activePerson.title}</span>
                    )}
                  </div>
                  {(activePerson.company_id && companyById.get(activePerson.company_id)) ? (
                    <button
                      type="button"
                      className="crm-link-btn"
                      onClick={() =>
                        setSelected({ kind: "company", id: activePerson.company_id })
                      }
                    >
                      🏢 {companyById.get(activePerson.company_id)?.name} →
                    </button>
                  ) : (
                    activePerson.company && (
                      <div className="muted-sm" style={{ marginTop: 3 }}>
                        🏢 {activePerson.company}
                      </div>
                    )
                  )}
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    className={`icon-btn ${
                      starred.has(starKey("person", activePerson.id)) ? "crm-star-active" : ""
                    }`}
                    onClick={(e) => toggleStar("person", activePerson.id, e)}
                  >
                    <Star
                      size={14}
                      fill={
                        starred.has(starKey("person", activePerson.id)) ? "#f59e0b" : "none"
                      }
                    />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => openPersonEditor(activePerson)}
                  >
                    <Edit3 size={14} />
                  </button>
                  {activePerson.source === "manual" && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={async () => {
                        await api.deleteContact(activePerson.id);
                        setSelected(null);
                        await loadAll();
                        onShowToast(tr("Személy törölve.", "Person deleted."));
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>

              <div className="crm-inspector-actions">
                {onOpenTalkPass && (
                  <button type="button" className="btn-xs primary" onClick={onOpenTalkPass}>
                    <MessageSquare size={12} /> {tr("Chat TalkPass-ban", "Chat in TalkPass")}
                  </button>
                )}
                {activePerson.email && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void copyText(activePerson.email, tr("E-mail", "Email"), "pmail")}
                  >
                    {copiedKey === "pmail" ? <Check size={12} /> : <Mail size={12} />}{" "}
                    {tr("E-mail", "Email")}
                  </button>
                )}
                {activePerson.phone && (
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void copyText(activePerson.phone, tr("Telefon", "Phone"), "ptel")}
                  >
                    {copiedKey === "ptel" ? <Check size={12} /> : <Phone size={12} />}{" "}
                    {tr("Telefon", "Phone")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => exportPersonVcard(activePerson)}
                >
                  <Download size={12} /> vCard (.vcf)
                </button>
              </div>

              <div className="crm-info-grid">
                {[
                  { label: tr("E-mail", "Email"), value: activePerson.email, key: "email" },
                  { label: tr("Telefon", "Phone"), value: activePerson.phone, key: "phone" },
                  { label: "SkillPass.ID", value: activePerson.skillpass_id, key: "spid" },
                  { label: tr("Forrás", "Source"), value: activePerson.source, key: "src" },
                ]
                  .filter((f) => f.value.trim() !== "")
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

              {activePerson.organization_ids.length > 0 && (
                <div className="crm-rel-section">
                  <div className="crm-nav-label">{tr("SZERVEZETEK", "ORGANIZATIONS")}</div>
                  <div className="keep-labels">
                    {activePerson.organization_ids.map((o) => (
                      <span key={o} className="pill-badge online">
                        🔗 {o}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="crm-rel-section">
                <div className="crm-nav-label">{tr("CSOPORTOK & CÍMKÉK", "GROUPS & TAGS")}</div>
                <div className="crm-inline-tagger">
                  {activePerson.groups.map((g) => (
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
                  {activePerson.tags.map((t) => (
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
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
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

              {activePerson.notes && (
                <div className="crm-rel-section">
                  <div className="crm-nav-label">{tr("MEGJEGYZÉS", "NOTES")}</div>
                  <div className="crm-notes-box">{activePerson.notes}</div>
                </div>
              )}
            </>
          ) : activeAgent ? (
            <>
              <div className="crm-inspector-hero">
                <div
                  className="crm-avatar lg"
                  style={{ background: avatarGradient("agent", activeAgent.name) }}
                >
                  <Bot size={20} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <h3 style={{ margin: "0 0 4px" }}>{activeAgent.name}</h3>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span className="pill-badge">{activeAgent.provider}</span>
                    <span
                      className={`pill-badge ${
                        activeAgent.status === "ready" || activeAgent.status === "detected"
                          ? "online"
                          : ""
                      }`}
                    >
                      {activeAgent.status}
                    </span>
                  </div>
                  {activeAgent.company_id && companyById.get(activeAgent.company_id) && (
                    <button
                      type="button"
                      className="crm-link-btn"
                      onClick={() =>
                        setSelected({ kind: "company", id: activeAgent.company_id })
                      }
                    >
                      🏢 {companyById.get(activeAgent.company_id)?.name} →
                    </button>
                  )}
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    className={`icon-btn ${
                      starred.has(starKey("agent", activeAgent.id)) ? "crm-star-active" : ""
                    }`}
                    onClick={(e) => toggleStar("agent", activeAgent.id, e)}
                  >
                    <Star
                      size={14}
                      fill={
                        starred.has(starKey("agent", activeAgent.id)) ? "#f59e0b" : "none"
                      }
                    />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => openAgentMetaEditor(activeAgent)}
                  >
                    <Edit3 size={14} />
                  </button>
                </div>
              </div>

              <div className="crm-inspector-actions">
                {onOpenAgentPass && (
                  <button type="button" className="btn-xs primary" onClick={onOpenAgentPass}>
                    <FolderOpen size={12} /> {tr("Megnyitás AgentPass-ban", "Open in AgentPass")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => openAgentMetaEditor(activeAgent)}
                >
                  <Tag size={12} /> {tr("Cég / Szervezet hozzárendelése", "Assign Company / Org")}
                </button>
              </div>

              <div className="crm-info-grid">
                <div className="crm-info-cell">
                  <span className="crm-info-label">{tr("Modell", "Model")}</span>
                  <div className="crm-info-val-row">
                    <span>{activeAgent.model_name || tr("Alapértelmezett", "Default")}</span>
                  </div>
                </div>
                <div className="crm-info-cell">
                  <span className="crm-info-label">{tr("Típus", "Type")}</span>
                  <div className="crm-info-val-row">
                    <span>{activeAgent.kind || "agent"}</span>
                  </div>
                </div>
              </div>

              {activeAgent.capabilities.length > 0 && (
                <div className="crm-rel-section">
                  <div className="crm-nav-label">{tr("KÉPESSÉGEK", "CAPABILITIES")}</div>
                  <div className="keep-labels">
                    {activeAgent.capabilities.map((cap) => (
                      <span key={cap} className="keep-chip">
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="crm-rel-section">
                <div className="crm-nav-label">
                  {tr("CSOPORTOK / SQUAD & CÍMKÉK", "GROUPS / SQUAD & TAGS")}
                </div>
                <div className="crm-inline-tagger">
                  {activeAgent.groups.map((g) => (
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
                  {activeAgent.tags.map((t) => (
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
                <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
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
                    placeholder={tr("+ squad / csoport (Enter)", "+ squad / group (Enter)")}
                  />
                </div>
              </div>

              {activeAgent.notes && (
                <div className="crm-rel-section">
                  <div className="crm-nav-label">{tr("MEGJEGYZÉS", "NOTES")}</div>
                  <div className="crm-notes-box">{activeAgent.notes}</div>
                </div>
              )}
            </>
          ) : (
            <div className="superapp-empty" style={{ padding: 28 }}>
              <Users size={28} color="var(--muted)" />
              <div style={{ fontWeight: 600, marginTop: 8 }}>
                {tr("360°-os Névjegy Felügyelő", "360° Contact Inspector")}
              </div>
              <p className="muted-sm">
                {tr(
                  "Válassz ki balról egy céget, személyt vagy AI agentet a teljes profilhoz, gyors adat-másoláshoz és helyben címkézéshez.",
                  "Select a company, person, or AI agent on the left for the full profile, quick data copy, and inline tagging."
                )}
              </p>
              <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 8 }}>
                <button type="button" className="btn-sm primary" onClick={() => openCompanyEditor()}>
                  {tr("+ Új cég", "+ New Company")}
                </button>
                <button type="button" className="btn-sm" onClick={() => openPersonEditor()}>
                  {tr("+ Új személy", "+ New Person")}
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Company Full Profile Modal (Clean Tabbed Sections + Quick Chips) */}
      {companyModalOpen && (
        <div className="modal-backdrop" onClick={() => setCompanyModalOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {editingCompanyId
                  ? tr("Cégprofil szerkesztése", "Edit Company Profile")
                  : tr("Új cég / szervezet", "New Company / Organization")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setCompanyModalOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="seg-group" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className={`seg-btn ${companyModalTab === "basic" ? "active" : ""}`}
                onClick={() => setCompanyModalTab("basic")}
              >
                {tr("1. Alapadatok", "1. Basic Info")}
              </button>
              <button
                type="button"
                className={`seg-btn ${companyModalTab === "billing" ? "active" : ""}`}
                onClick={() => setCompanyModalTab("billing")}
              >
                {tr("2. Számlázás & Elérhetőség", "2. Billing & Contact")}
              </button>
              <button
                type="button"
                className={`seg-btn ${companyModalTab === "org" ? "active" : ""}`}
                onClick={() => setCompanyModalTab("org")}
              >
                {tr("3. SkillPass.id Org & Címkék", "3. SkillPass.id Org & Tags")}
              </button>
            </div>

            <form onSubmit={handleSaveCompany} className="task-modal-form">
              {companyModalTab === "basic" && (
                <div className="prj-datasheet-grid">
                  <label className="task-modal-field">
                    <span>{tr("Cégnév *", "Company Name *")}</span>
                    <input required value={coName} onChange={(e) => setCoName(e.target.value)} />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Típus", "Type")}</span>
                    <select value={coType} onChange={(e) => setCoType(e.target.value)}>
                      <option value="client">{tr("Ügyfél", "Client")}</option>
                      <option value="supplier">{tr("Beszállító", "Supplier")}</option>
                      <option value="group">{tr("Cégcsoport / Holding", "Group / Holding")}</option>
                      <option value="partner">{tr("Partner", "Partner")}</option>
                      <option value="own">{tr("Saját vállalkozás", "Own Business")}</option>
                    </select>
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Szülő Cégcsoport (opcionális)", "Parent Group (optional)")}</span>
                    <select value={coParentId} onChange={(e) => setCoParentId(e.target.value)}>
                      <option value="">{tr("— Önálló cég —", "— Standalone company —")}</option>
                      {companies
                        .filter((x) => x.id !== editingCompanyId)
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Iparág", "Industry")}</span>
                    <input
                      value={coIndustry}
                      onChange={(e) => setCoIndustry(e.target.value)}
                      placeholder={tr("pl. AI / Szoftver / Gyártás", "e.g. AI / Software / Manufacturing")}
                    />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Weboldal", "Website")}</span>
                    <input
                      value={coWebsite}
                      onChange={(e) => setCoWebsite(e.target.value)}
                      placeholder="https://..."
                    />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Megjegyzés", "Notes")}</span>
                    <input value={coNotes} onChange={(e) => setCoNotes(e.target.value)} />
                  </label>
                </div>
              )}

              {companyModalTab === "billing" && (
                <div className="prj-datasheet-grid">
                  <label className="task-modal-field">
                    <span>{tr("Adószám", "Tax ID")}</span>
                    <input value={coTax} onChange={(e) => setCoTax(e.target.value)} placeholder="12345678-2-41" />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Cégjegyzékszám", "Registration No.")}</span>
                    <input value={coReg} onChange={(e) => setCoReg(e.target.value)} placeholder="01-09-..." />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("E-mail", "Email")}</span>
                    <input value={coEmail} onChange={(e) => setCoEmail(e.target.value)} />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Telefon", "Phone")}</span>
                    <input value={coPhone} onChange={(e) => setCoPhone(e.target.value)} />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Bankszámla / IBAN", "Bank Account / IBAN")}</span>
                    <input value={coIban} onChange={(e) => setCoIban(e.target.value)} />
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Székhely cím", "Registered Address")}</span>
                    <input value={coAddress} onChange={(e) => setCoAddress(e.target.value)} />
                  </label>
                  <label className="task-modal-field" style={{ gridColumn: "1 / -1" }}>
                    <span>{tr("Számlázási cím", "Billing Address")}</span>
                    <input value={coBilling} onChange={(e) => setCoBilling(e.target.value)} />
                  </label>
                </div>
              )}

              {companyModalTab === "org" && (
                <>
                  <div className="studio-pillar-box">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 12.5 }}>
                        <Link2 size={13} style={{ verticalAlign: "middle" }} />{" "}
                        {tr(
                          "Összekötés SkillPass.id Szervezet profillal",
                          "Link with SkillPass.id Organization Profile"
                        )}
                      </strong>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() =>
                          openExternalBrowserUrl(
                            `https://skillpass.id/${tr("hu", "en")}/account/dashboard`
                          )
                        }
                      >
                        <ExternalLink size={12} />{" "}
                        {tr("SkillPass.id Szervezetek", "SkillPass.id Organizations")}
                      </button>
                    </div>
                    {skillpassOrgs.length > 0 && (
                      <div className="prj-preset-chips">
                        {skillpassOrgs.map((o) => (
                          <button
                            key={o.org_id}
                            type="button"
                            className={`prj-preset-chip ${coSpOrgId === o.org_id ? "active" : ""}`}
                            onClick={() => {
                              setCoSpOrgId(o.org_id);
                              setCoSpOrgName(o.org_name);
                            }}
                          >
                            🔗 {o.org_name}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="task-meta-grid">
                      <label className="task-modal-field">
                        <span>SkillPass.id Org ID</span>
                        <input value={coSpOrgId} onChange={(e) => setCoSpOrgId(e.target.value)} placeholder="org_..." />
                      </label>
                      <label className="task-modal-field">
                        <span>{tr("Szervezet neve", "Organization Name")}</span>
                        <input value={coSpOrgName} onChange={(e) => setCoSpOrgName(e.target.value)} placeholder="SuperSkiller Org" />
                      </label>
                    </div>
                  </div>

                  <div className="task-meta-grid">
                    <div className="task-modal-field">
                      <span>{tr("Címkék (vesszővel)", "Tags (comma-separated)")}</span>
                      <input
                        value={coTags}
                        onChange={(e) => setCoTags(e.target.value)}
                        placeholder={tr("VIP, szerződött, B2B", "VIP, contracted, B2B")}
                      />
                      {allTags.length > 0 && (
                        <div className="prj-preset-chips">
                          {allTags.map((t) => (
                            <button
                              key={t}
                              type="button"
                              className={`prj-preset-chip ${splitCsv(coTags).includes(t) ? "active" : ""}`}
                              onClick={() => setCoTags((prev) => toggleCsvToken(prev, t))}
                            >
                              #{t}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="task-modal-field">
                      <span>{tr("Csoportok (vesszővel)", "Groups (comma-separated)")}</span>
                      <input
                        value={coGroups}
                        onChange={(e) => setCoGroups(e.target.value)}
                        placeholder={tr("Beszállítók, Kiemelt Ügyfelek", "Suppliers, Key Clients")}
                      />
                      {allGroups.length > 0 && (
                        <div className="prj-preset-chips">
                          {allGroups.map((g) => (
                            <button
                              key={g}
                              type="button"
                              className={`prj-preset-chip ${splitCsv(coGroups).includes(g) ? "active" : ""}`}
                              onClick={() => setCoGroups((prev) => toggleCsvToken(prev, g))}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}

              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setCompanyModalOpen(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  {tr("Cégprofil mentése", "Save Company Profile")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Person Modal with Quick Tag/Group Chips */}
      {personModalOpen && (
        <div className="modal-backdrop" onClick={() => setPersonModalOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {editingPersonId
                  ? tr("Kapcsolat szerkesztése", "Edit Contact")
                  : tr("Új személy hozzáadása", "Add New Person")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setPersonModalOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSavePerson} className="task-modal-form">
              <div className="task-meta-grid">
                <label className="task-modal-field">
                  <span>{tr("Teljes név *", "Full Name *")}</span>
                  <input required value={pName} onChange={(e) => setPName(e.target.value)} />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Beosztás", "Title / Position")}</span>
                  <input
                    value={pTitle}
                    onChange={(e) => setPTitle(e.target.value)}
                    placeholder={tr("pl. Ügyvezető / CTO", "e.g. CEO / CTO")}
                  />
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
                  <span>{tr("Cég hozzárendelése", "Assign Company")}</span>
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
                  <span>{tr("Szerepkör", "Role")}</span>
                  <select value={pRole} onChange={(e) => setPRole(e.target.value)}>
                    <option value="colleague">{tr("Munkatárs", "Colleague")}</option>
                    <option value="client">{tr("Ügyfél", "Client")}</option>
                    <option value="partner">{tr("Partner", "Partner")}</option>
                    <option value="supplier">{tr("Beszállító", "Supplier")}</option>
                  </select>
                </label>
                <label className="task-modal-field">
                  <span>SkillPass.ID</span>
                  <input value={pSkillPassId} onChange={(e) => setPSkillPassId(e.target.value)} placeholder="sub / email" />
                </label>
                <label className="task-modal-field">
                  <span>{tr("Szervezet ID-k (vesszővel)", "Organization IDs (comma-separated)")}</span>
                  <input value={pOrgIds} onChange={(e) => setPOrgIds(e.target.value)} placeholder="org_..." />
                </label>
              </div>
              <div className="task-meta-grid">
                <div className="task-modal-field">
                  <span>{tr("Címkék", "Tags")}</span>
                  <input
                    value={pTags}
                    onChange={(e) => setPTags(e.target.value)}
                    placeholder={tr("VIP, döntéshozó", "VIP, decision-maker")}
                  />
                  {allTags.length > 0 && (
                    <div className="prj-preset-chips">
                      {allTags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`prj-preset-chip ${splitCsv(pTags).includes(t) ? "active" : ""}`}
                          onClick={() => setPTags((prev) => toggleCsvToken(prev, t))}
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="task-modal-field">
                  <span>{tr("Csoportok", "Groups")}</span>
                  <input value={pGroups} onChange={(e) => setPGroups(e.target.value)} placeholder="Sales, Marketing" />
                  {allGroups.length > 0 && (
                    <div className="prj-preset-chips">
                      {allGroups.map((g) => (
                        <button
                          key={g}
                          type="button"
                          className={`prj-preset-chip ${splitCsv(pGroups).includes(g) ? "active" : ""}`}
                          onClick={() => setPGroups((prev) => toggleCsvToken(prev, g))}
                        >
                          {g}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <label className="task-modal-field">
                <span>{tr("Megjegyzés", "Notes")}</span>
                <textarea rows={2} value={pNotes} onChange={(e) => setPNotes(e.target.value)} />
              </label>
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

      {/* Agent Meta Tagging Modal with Quick Tag/Group Chips */}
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
              <div className="task-modal-field">
                <span>{tr("Címkék (vesszővel)", "Tags (comma-separated)")}</span>
                <input value={agTags} onChange={(e) => setAgTags(e.target.value)} placeholder="rust, code-review, dev" />
                {allTags.length > 0 && (
                  <div className="prj-preset-chips">
                    {allTags.map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`prj-preset-chip ${splitCsv(agTags).includes(t) ? "active" : ""}`}
                        onClick={() => setAgTags((prev) => toggleCsvToken(prev, t))}
                      >
                        #{t}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="task-modal-field">
                <span>{tr("Csoportok / Squad (vesszővel)", "Groups / Squad (comma-separated)")}</span>
                <input
                  value={agGroups}
                  onChange={(e) => setAgGroups(e.target.value)}
                  placeholder={tr("Fejlesztés, Ügyfélszolgálat", "Engineering, Customer Support")}
                />
                {allGroups.length > 0 && (
                  <div className="prj-preset-chips">
                    {allGroups.map((g) => (
                      <button
                        key={g}
                        type="button"
                        className={`prj-preset-chip ${splitCsv(agGroups).includes(g) ? "active" : ""}`}
                        onClick={() => setAgGroups((prev) => toggleCsvToken(prev, g))}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                )}
              </div>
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
