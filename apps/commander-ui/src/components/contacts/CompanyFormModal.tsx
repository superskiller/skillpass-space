import React, { useState } from "react";
import { Building2, FileText, Landmark, MapPin, Plus, Tags, Trash2, X } from "lucide-react";
import { useI18n } from "../../i18n/I18nContext";
import type {
  CompanyBankAccountDto,
  CompanyDto,
  CompanySignatoryDto,
  CompanyUboDto,
  ContactCustomFieldDefDto,
  ContactGroupCatalogDto,
  PersonDirectoryDto,
  UpsertCompanyReq,
} from "../../types/api";

type CompanyFormTab = "basic" | "registry" | "governance" | "finance" | "sites" | "crm";

interface CompanyFormModalProps {
  initial?: CompanyDto | null;
  companies: CompanyDto[];
  canonicalPeople: PersonDirectoryDto[];
  groupCatalog: ContactGroupCatalogDto[];
  customFieldDefs: ContactCustomFieldDefDto[];
  onClose: () => void;
  onSave: (req: UpsertCompanyReq) => Promise<void>;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function msToDateInput(ms?: number): string {
  if (!ms || ms <= 0) return "";
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

export const CompanyFormModal: React.FC<CompanyFormModalProps> = ({
  initial,
  companies,
  canonicalPeople,
  groupCatalog,
  customFieldDefs,
  onClose,
  onSave,
}) => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<CompanyFormTab>("basic");
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(initial?.name || "");
  const [shortName, setShortName] = useState(initial?.short_name || "");
  const [legalForm, setLegalForm] = useState(initial?.legal_form || "");
  const [companyType, setCompanyType] = useState(initial?.company_type || "client");
  const [companyStatus, setCompanyStatus] = useState(initial?.company_status || "active");
  const [parentId, setParentId] = useState(initial?.parent_company_id || "");

  // e-Cégjegyzék
  const [taxNumber, setTaxNumber] = useState(initial?.tax_number || "");
  const [euVatNumber, setEuVatNumber] = useState(initial?.eu_vat_number || "");
  const [regNumber, setRegNumber] = useState(initial?.registration_number || "");
  const [kshCode, setKshCode] = useState(initial?.ksh_stat_code || "");
  const [foundingDate, setFoundingDate] = useState(initial?.founding_date || "");
  const [teaorPrimary, setTeaorPrimary] = useState(initial?.teaor_primary || "");
  const [teaorSecondaryText, setTeaorSecondaryText] = useState(
    (initial?.teaor_secondary || []).join(", ")
  );
  const [registeredCapital, setRegisteredCapital] = useState(initial?.registered_capital || "");
  const [currency, setCurrency] = useState(initial?.currency || "HUF");
  const [industry, setIndustry] = useState(initial?.industry || "");
  const [headcountTier, setHeadcountTier] = useState(initial?.headcount_tier || "");
  const [revenueTier, setRevenueTier] = useState(initial?.annual_revenue_tier || "");

  // Governance
  const [signatories, setSignatories] = useState<CompanySignatoryDto[]>(
    initial?.authorized_signatories || []
  );
  const [ubos, setUbos] = useState<CompanyUboDto[]>(initial?.owners_ubo || []);

  // Finance
  const [billingAddress, setBillingAddress] = useState(initial?.billing_address || "");
  const [billingEmail, setBillingEmail] = useState(initial?.billing_email || "");
  const [paymentTermsDays, setPaymentTermsDays] = useState(
    String(initial?.payment_terms_days ?? 30)
  );
  const [bankIban, setBankIban] = useState(initial?.bank_iban || "");
  const [bankAccounts, setBankAccounts] = useState<CompanyBankAccountDto[]>(
    initial?.bank_accounts || []
  );

  // Sites & Org
  const [address, setAddress] = useState(initial?.address || "");
  const [sitesBranches, setSitesBranches] = useState<string[]>(initial?.sites_branches || []);
  const [newBranch, setNewBranch] = useState("");
  const [email, setEmail] = useState(initial?.email || "");
  const [phone, setPhone] = useState(initial?.phone || "");
  const [website, setWebsite] = useState(initial?.website || "");
  const [linkedinUrl, setLinkedinUrl] = useState(initial?.linkedin_url || "");
  const [orgDepartment, setOrgDepartment] = useState(initial?.org_department || "");
  const [slaLevel, setSlaLevel] = useState(initial?.sla_level || "");
  const [spOrgId, setSpOrgId] = useState(initial?.skillpass_org_id || "");
  const [spOrgName, setSpOrgName] = useState(initial?.skillpass_org_name || "");

  // CRM & Custom
  const [crmStage, setCrmStage] = useState(initial?.crm_stage || "active");
  const [dealValue, setDealValue] = useState(initial?.deal_value ? String(initial.deal_value) : "");
  const [dealCurrency, setDealCurrency] = useState(initial?.deal_currency || "HUF");
  const [ownerContactId, setOwnerContactId] = useState(initial?.owner_contact_id || "");
  const [nextFollowupDate, setNextFollowupDate] = useState(msToDateInput(initial?.next_followup_ms));
  const [tagsText, setTagsText] = useState((initial?.tags || []).join(", "));
  const [groups, setGroups] = useState<string[]>(initial?.groups || []);
  const [newGroupText, setNewGroupText] = useState("");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [customFields, setCustomFields] = useState<Record<string, unknown>>(
    () => ({ ...(initial?.custom_fields || {}) })
  );

  const applicableDefs = customFieldDefs.filter(
    (d) => d.entity_scope === "company" || d.entity_scope === "both"
  );

  const toggleGroup = (gName: string) => {
    setGroups((prev) =>
      prev.some((g) => g.toLowerCase() === gName.toLowerCase())
        ? prev.filter((g) => g.toLowerCase() !== gName.toLowerCase())
        : [...prev, gName]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const nextFollowupMs = nextFollowupDate ? new Date(nextFollowupDate).getTime() || 0 : 0;
      const primaryIban =
        bankIban.trim() ||
        bankAccounts.find((b) => b.is_primary)?.iban ||
        bankAccounts[0]?.iban ||
        "";
      await onSave({
        id: initial?.id,
        name: name.trim(),
        short_name: shortName.trim(),
        legal_form: legalForm.trim(),
        company_type: companyType,
        company_status: companyStatus,
        parent_company_id: parentId,
        tax_number: taxNumber.trim(),
        eu_vat_number: euVatNumber.trim(),
        registration_number: regNumber.trim(),
        ksh_stat_code: kshCode.trim(),
        founding_date: foundingDate.trim(),
        teaor_primary: teaorPrimary.trim(),
        teaor_secondary: splitCsv(teaorSecondaryText),
        registered_capital: registeredCapital.trim(),
        currency,
        industry: industry.trim(),
        headcount_tier: headcountTier,
        annual_revenue_tier: revenueTier,
        authorized_signatories: signatories.filter((s) => s.name.trim()),
        owners_ubo: ubos.filter((u) => u.name.trim()),
        billing_address: billingAddress.trim(),
        billing_email: billingEmail.trim(),
        payment_terms_days: Number(paymentTermsDays) || 30,
        bank_iban: primaryIban,
        bank_accounts: bankAccounts.filter((b) => b.iban.trim() || b.bank_name.trim()),
        address: address.trim(),
        sites_branches: sitesBranches.filter((s) => s.trim()),
        email: email.trim(),
        phone: phone.trim(),
        website: website.trim(),
        linkedin_url: linkedinUrl.trim(),
        org_department: orgDepartment.trim(),
        sla_level: slaLevel.trim(),
        skillpass_org_id: spOrgId.trim(),
        skillpass_org_name: spOrgName.trim(),
        crm_stage: crmStage,
        deal_value: Number(dealValue) || 0,
        deal_currency: dealCurrency,
        owner_contact_id: ownerContactId,
        next_followup_ms: nextFollowupMs,
        tags: splitCsv(tagsText),
        groups,
        custom_fields: customFields,
        notes,
        merged_into_id: initial?.merged_into_id || "",
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: "min(840px, 96vw)", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Building2 size={16} />
            <strong>
              {initial?.id
                ? tr("Cég & e-Cégjegyzék adatlap szerkesztése", "Edit Company & Official Registry")
                : tr("Új cég / szervezet felvétele", "New Company / Organization")}
            </strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Bezárás", "Close")}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "8px 16px", borderBottom: "1px solid var(--border)" }}>
          <button type="button" className={`sp-pill-tab ${tab === "basic" ? "active" : ""}`} onClick={() => setTab("basic")}>
            {tr("Alapadatok*", "Basic*")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "registry" ? "active" : ""}`} onClick={() => setTab("registry")}>
            <FileText size={12} /> {tr("e-Cégjegyzék", "Official Registry")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "governance" ? "active" : ""}`} onClick={() => setTab("governance")}>
            {tr("Képviselők & UBO", "Signatories & UBO")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "finance" ? "active" : ""}`} onClick={() => setTab("finance")}>
            <Landmark size={12} /> {tr("Pénzügy & Bank", "Finance & Bank")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "sites" ? "active" : ""}`} onClick={() => setTab("sites")}>
            <MapPin size={12} /> {tr("Telephelyek & Web", "Sites & Web")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "crm" ? "active" : ""}`} onClick={() => setTab("crm")}>
            <Tags size={12} /> {tr("CRM & Egyedi mezők", "CRM & Custom")}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="task-modal-form" style={{ overflowY: "auto", padding: 16 }}>
          {tab === "basic" && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("Hivatalos cégnév *", "Official Company Name *")}</span>
                  <input
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={tr("pl. Omega Mérnöki Kft.", "e.g. Omega Engineering Ltd.")}
                  />
                </label>
                <label>
                  <span>{tr("Rövidített név", "Short Name")}</span>
                  <input value={shortName} onChange={(e) => setShortName(e.target.value)} placeholder={tr("pl. Omega Kft.", "e.g. Omega Ltd.")} />
                </label>
                <label>
                  <span>{tr("Cégforma", "Legal Form")}</span>
                  <input value={legalForm} onChange={(e) => setLegalForm(e.target.value)} placeholder={"Kft. / Zrt. / Bt. / GmbH / LLC"} />
                </label>
                <label>
                  <span>{tr("Üzleti kapcsolat típusa", "Relationship Type")}</span>
                  <select value={companyType} onChange={(e) => setCompanyType(e.target.value)}>
                    <option value="client">{tr("Ügyfél", "Client")}</option>
                    <option value="supplier">{tr("Beszállító", "Supplier")}</option>
                    <option value="partner">{tr("Partner", "Partner")}</option>
                    <option value="group">{tr("Cégcsoport / Holding", "Group / Holding")}</option>
                    <option value="own">{tr("Saját cég", "Own Company")}</option>
                  </select>
                </label>
                <label>
                  <span>{tr("Cégjegyzék státusz", "Registry Status")}</span>
                  <select value={companyStatus} onChange={(e) => setCompanyStatus(e.target.value)}>
                    <option value="active">{tr("Működő / Aktív", "Active")}</option>
                    <option value="under_liquidation">{tr("Felszámolás / Végelszámolás alatt", "Under Liquidation")}</option>
                    <option value="suspended">{tr("Adószám felfüggesztve", "Suspended")}</option>
                    <option value="dissolved">{tr("Törölt / Megszűnt", "Dissolved")}</option>
                  </select>
                </label>
                <label>
                  <span>{tr("Anyavállalat / Holding", "Parent Company")}</span>
                  <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
                    <option value="">{tr("— Önálló cég —", "— Standalone —")}</option>
                    {companies
                      .filter((c) => c.id !== initial?.id && !c.merged_into_id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.short_name || c.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  <span>{tr("Központi e-mail", "General Email")}</span>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Központi telefon", "General Phone")}</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} />
                </label>
              </div>
            </div>
          )}

          {tab === "registry" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
              <label>
                <span>{tr("Adószám", "Tax Number")}</span>
                <input value={taxNumber} onChange={(e) => setTaxNumber(e.target.value)} placeholder="12345678-2-41" />
              </label>
              <label>
                <span>{tr("Közösségi (EU VAT) adószám", "EU VAT Number")}</span>
                <input value={euVatNumber} onChange={(e) => setEuVatNumber(e.target.value)} placeholder="HU12345678" />
              </label>
              <label>
                <span>{tr("Cégjegyzékszám", "Company Reg. Number")}</span>
                <input value={regNumber} onChange={(e) => setRegNumber(e.target.value)} placeholder="01-09-123456" />
              </label>
              <label>
                <span>{tr("KSH statisztikai számjel", "KSH Statistical Code")}</span>
                <input value={kshCode} onChange={(e) => setKshCode(e.target.value)} placeholder="12345678-6201-113-01" />
              </label>
              <label>
                <span>{tr("Alapítás dátuma", "Founding Date")}</span>
                <input type="date" value={foundingDate} onChange={(e) => setFoundingDate(e.target.value)} />
              </label>
              <label>
                <span>{tr("Főtevékenység (TEÁOR / NACE)", "Primary Activity (TEÁOR/NACE)")}</span>
                <input value={teaorPrimary} onChange={(e) => setTeaorPrimary(e.target.value)} placeholder="6201 - Számítógépes programozás" />
              </label>
              <label>
                <span>{tr("További TEÁOR kódok (vesszővel)", "Secondary TEÁOR Codes")}</span>
                <input value={teaorSecondaryText} onChange={(e) => setTeaorSecondaryText(e.target.value)} placeholder="6202, 7112" />
              </label>
              <label>
                <span>{tr("Jegyzett tőke", "Registered Capital")}</span>
                <input value={registeredCapital} onChange={(e) => setRegisteredCapital(e.target.value)} placeholder="3 000 000" />
              </label>
              <label>
                <span>{tr("Tőke pénznem", "Capital Currency")}</span>
                <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {["HUF", "EUR", "USD", "GBP"].map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>{tr("Iparág", "Industry")}</span>
                <input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder={tr("Szoftverfejlesztés / Logisztika", "Software / Logistics")} />
              </label>
              <label>
                <span>{tr("Létszám kategória", "Headcount Tier")}</span>
                <select value={headcountTier} onChange={(e) => setHeadcountTier(e.target.value)}>
                  <option value="">{tr("— Nincs megadva —", "— Unspecified —")}</option>
                  <option value="1-9">1–9</option>
                  <option value="10-49">10–49</option>
                  <option value="50-249">50–249</option>
                  <option value="250+">250+</option>
                </select>
              </label>
              <label>
                <span>{tr("Éves árbevétel sáv", "Annual Revenue Tier")}</span>
                <input value={revenueTier} onChange={(e) => setRevenueTier(e.target.value)} placeholder="100M - 1B HUF" />
              </label>
            </div>
          )}

          {tab === "governance" && (
            <div style={{ display: "grid", gap: 14 }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <strong>{tr("Cégjegyzésre jogosultak (Képviselők)", "Authorized Signatories")}</strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      setSignatories((p) => [
                        ...p,
                        { name: "", role: "", signing_mode: "individual", email: "", phone: "" },
                      ])
                    }
                  >
                    <Plus size={12} /> {tr("Képviselő hozzáadása", "Add Signatory")}
                  </button>
                </div>
                {signatories.length === 0 && (
                  <p className="muted-sm">{tr("Még nincs képviselő felvéve.", "No signatories added yet.")}</p>
                )}
                {signatories.map((sig, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
                      gap: 6,
                      padding: 8,
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      marginBottom: 6,
                    }}
                  >
                    <input
                      value={sig.name}
                      onChange={(e) =>
                        setSignatories((p) => p.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      placeholder={tr("Név", "Name")}
                    />
                    <input
                      value={sig.role}
                      onChange={(e) =>
                        setSignatories((p) => p.map((x, i) => (i === idx ? { ...x, role: e.target.value } : x)))
                      }
                      placeholder={tr("Titulus (ügyvezető)", "Role")}
                    />
                    <select
                      value={sig.signing_mode || "individual"}
                      onChange={(e) =>
                        setSignatories((p) => p.map((x, i) => (i === idx ? { ...x, signing_mode: e.target.value } : x)))
                      }
                    >
                      <option value="individual">{tr("Önálló aláírás", "Individual")}</option>
                      <option value="joint">{tr("Együttes aláírás", "Joint")}</option>
                    </select>
                    <input
                      value={sig.email}
                      onChange={(e) =>
                        setSignatories((p) => p.map((x, i) => (i === idx ? { ...x, email: e.target.value } : x)))
                      }
                      placeholder="Email"
                    />
                    <div style={{ display: "flex", gap: 4 }}>
                      <input
                        value={sig.phone}
                        onChange={(e) =>
                          setSignatories((p) => p.map((x, i) => (i === idx ? { ...x, phone: e.target.value } : x)))
                        }
                        placeholder={tr("Telefon", "Phone")}
                        style={{ flex: 1 }}
                      />
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setSignatories((p) => p.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <strong>{tr("Tulajdonosok / Tényleges tulajdonos (UBO)", "Owners & UBOs")}</strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      setUbos((p) => [...p, { name: "", ownership_pct: 50, tax_or_id: "", role_note: "" }])
                    }
                  >
                    <Plus size={12} /> {tr("Tulajdonos hozzáadása", "Add Owner / UBO")}
                  </button>
                </div>
                {ubos.map((ubo, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                      gap: 6,
                      padding: 8,
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      marginBottom: 6,
                    }}
                  >
                    <input
                      value={ubo.name}
                      onChange={(e) =>
                        setUbos((p) => p.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      placeholder={tr("Tulajdonos neve", "Owner Name")}
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={ubo.ownership_pct}
                      onChange={(e) =>
                        setUbos((p) =>
                          p.map((x, i) => (i === idx ? { ...x, ownership_pct: Number(e.target.value) || 0 } : x))
                        )
                      }
                      placeholder="%"
                    />
                    <input
                      value={ubo.tax_or_id}
                      onChange={(e) =>
                        setUbos((p) => p.map((x, i) => (i === idx ? { ...x, tax_or_id: e.target.value } : x)))
                      }
                      placeholder={tr("Azonosító / Székhely", "ID / Domicile")}
                    />
                    <div style={{ display: "flex", gap: 4 }}>
                      <input
                        value={ubo.role_note}
                        onChange={(e) =>
                          setUbos((p) => p.map((x, i) => (i === idx ? { ...x, role_note: e.target.value } : x)))
                        }
                        placeholder={tr("Megjegyzés", "Note")}
                        style={{ flex: 1 }}
                      />
                      <button type="button" className="btn-xs" onClick={() => setUbos((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "finance" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("Számlázási cím", "Billing Address")}</span>
                  <input value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Számlázási e-mail (e-számla)", "Billing Email")}</span>
                  <input type="email" value={billingEmail} onChange={(e) => setBillingEmail(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Fizetési határidő (nap)", "Payment Terms (days)")}</span>
                  <input type="number" value={paymentTermsDays} onChange={(e) => setPaymentTermsDays(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Elsődleges IBAN / Számlaszám", "Primary IBAN")}</span>
                  <input value={bankIban} onChange={(e) => setBankIban(e.target.value)} placeholder="HU..." />
                </label>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <strong>{tr("Bankszámlák & SWIFT/BIC", "Bank Accounts & SWIFT/BIC")}</strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      setBankAccounts((p) => [
                        ...p,
                        { bank_name: "", iban: "", swift_bic: "", currency: "HUF", is_primary: p.length === 0 },
                      ])
                    }
                  >
                    <Plus size={12} /> {tr("Számla hozzáadása", "Add Bank Account")}
                  </button>
                </div>
                {bankAccounts.map((ba, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
                      gap: 6,
                      padding: 8,
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      marginBottom: 6,
                    }}
                  >
                    <input
                      value={ba.bank_name}
                      onChange={(e) =>
                        setBankAccounts((p) => p.map((x, i) => (i === idx ? { ...x, bank_name: e.target.value } : x)))
                      }
                      placeholder={tr("Bank neve", "Bank Name")}
                    />
                    <input
                      value={ba.iban}
                      onChange={(e) =>
                        setBankAccounts((p) => p.map((x, i) => (i === idx ? { ...x, iban: e.target.value } : x)))
                      }
                      placeholder="IBAN"
                    />
                    <input
                      value={ba.swift_bic}
                      onChange={(e) =>
                        setBankAccounts((p) => p.map((x, i) => (i === idx ? { ...x, swift_bic: e.target.value } : x)))
                      }
                      placeholder="SWIFT/BIC"
                    />
                    <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                      <input
                        value={ba.currency}
                        onChange={(e) =>
                          setBankAccounts((p) => p.map((x, i) => (i === idx ? { ...x, currency: e.target.value } : x)))
                        }
                        placeholder="HUF"
                        style={{ width: 64 }}
                      />
                      <button type="button" className="btn-xs" onClick={() => setBankAccounts((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "sites" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("Székhely címe", "Headquarters Address")}</span>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Weboldal", "Website")}</span>
                  <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://..." />
                </label>
                <label>
                  <span>{"LinkedIn URL"}</span>
                  <input value={linkedinUrl} onChange={(e) => setLinkedinUrl(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Részleg / Szervezeti egység", "Org Department")}</span>
                  <input value={orgDepartment} onChange={(e) => setOrgDepartment(e.target.value)} />
                </label>
                <label>
                  <span>{tr("SLA / Szerződéses szint", "SLA Tier")}</span>
                  <input value={slaLevel} onChange={(e) => setSlaLevel(e.target.value)} placeholder={tr("Arany 24/7, Standard NBD", "Gold 24/7, Standard NBD")} />
                </label>
                <label>
                  <span>{"SkillPass Org ID"}</span>
                  <input value={spOrgId} onChange={(e) => setSpOrgId(e.target.value)} />
                </label>
                <label>
                  <span>{tr("SkillPass Szervezet neve", "SkillPass Org Name")}</span>
                  <input value={spOrgName} onChange={(e) => setSpOrgName(e.target.value)} />
                </label>
              </div>
              <div>
                <span className="muted-sm">{tr("Telephelyek és fióktelepek", "Branches & Sites")}</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                  {sitesBranches.map((br, idx) => (
                    <span key={idx} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      {br}
                      <button type="button" className="icon-btn" onClick={() => setSitesBranches((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      value={newBranch}
                      onChange={(e) => setNewBranch(e.target.value)}
                      placeholder={tr("Új telephely címe...", "Add site address...")}
                      style={{ width: 220 }}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        if (newBranch.trim()) {
                          setSitesBranches((p) => [...p, newBranch.trim()]);
                          setNewBranch("");
                        }
                      }}
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "crm" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("CRM Státusz", "CRM Stage")}</span>
                  <select value={crmStage} onChange={(e) => setCrmStage(e.target.value)}>
                    <option value="lead">{tr("Érdeklődő (Lead)", "Lead")}</option>
                    <option value="proposal">{tr("Ajánlat fázis", "Proposal")}</option>
                    <option value="active">{tr("Aktív partner", "Active")}</option>
                    <option value="vip">{tr("VIP kiemelt", "VIP")}</option>
                    <option value="inactive">{tr("Inaktív", "Inactive")}</option>
                  </select>
                </label>
                <label>
                  <span>{tr("Ügylet érték", "Deal Value")}</span>
                  <input type="number" step="any" value={dealValue} onChange={(e) => setDealValue(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Pénznem", "Currency")}</span>
                  <select value={dealCurrency} onChange={(e) => setDealCurrency(e.target.value)}>
                    {["HUF", "EUR", "USD"].map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{tr("Account felelős", "Account Owner")}</span>
                  <select value={ownerContactId} onChange={(e) => setOwnerContactId(e.target.value)}>
                    <option value="">{tr("— Nincs kijelölve —", "— Unassigned —")}</option>
                    {canonicalPeople
                      .filter((p) => !p.merged_into_id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  <span>{tr("Következő teendő", "Next Follow-up")}</span>
                  <input type="date" value={nextFollowupDate} onChange={(e) => setNextFollowupDate(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Címkék (vesszővel)", "Tags (comma-sep)")}</span>
                  <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
                </label>
              </div>

              <div>
                <strong>{tr("Csoportok", "Groups")}</strong>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "6px 0" }}>
                  {groupCatalog.map((g) => {
                    const active = groups.some((x) => x.toLowerCase() === g.name.toLowerCase());
                    return (
                      <button
                        key={g.id}
                        type="button"
                        className={`btn-xs ${active ? "primary" : ""}`}
                        onClick={() => toggleGroup(g.name)}
                      >
                        {g.name}
                      </button>
                    );
                  })}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={newGroupText}
                    onChange={(e) => setNewGroupText(e.target.value)}
                    placeholder={tr("Egyéni csoport...", "Custom group...")}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      if (newGroupText.trim()) {
                        toggleGroup(newGroupText.trim());
                        setNewGroupText("");
                      }
                    }}
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>

              {applicableDefs.length > 0 && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                  {applicableDefs.map((def) => {
                    const val = customFields[def.key];
                    const str = val === undefined || val === null ? "" : String(val);
                    return (
                      <label key={def.id}>
                        <span>{def.label}</span>
                        <input
                          type={def.field_type === "number" ? "number" : def.field_type === "date" ? "date" : "text"}
                          value={str}
                          onChange={(e) => setCustomFields((p) => ({ ...p, [def.key]: e.target.value }))}
                        />
                      </label>
                    );
                  })}
                </div>
              )}

              <label>
                <span>{tr("Jegyzetek", "Notes")}</span>
                <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>
          )}

          <div className="modal-actions" style={{ marginTop: 14 }}>
            <button type="button" className="btn-sm" onClick={onClose}>
              {tr("Mégse", "Cancel")}
            </button>
            <button type="submit" className="btn-sm primary" disabled={saving || !name.trim()}>
              {saving ? tr("Mentés...", "Saving...") : tr("Cég mentése", "Save Company")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
