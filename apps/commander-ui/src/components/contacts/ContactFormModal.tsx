import React, { useState } from "react";
import { Plus, ShieldCheck, Tags, Trash2, User, Users, X } from "lucide-react";
import { useI18n } from "../../i18n/I18nContext";
import type {
  CompanyDto,
  ContactCustomFieldDefDto,
  ContactGroupCatalogDto,
  PersonDirectoryDto,
  UpsertPersonDirectoryReq,
} from "../../types/api";

type PersonFormTab = "basic" | "channels" | "org" | "crm" | "custom" | "gdpr";

interface ContactFormModalProps {
  initial?: PersonDirectoryDto | null;
  companies: CompanyDto[];
  canonicalPeople: PersonDirectoryDto[];
  groupCatalog: ContactGroupCatalogDto[];
  customFieldDefs: ContactCustomFieldDefDto[];
  onClose: () => void;
  onSave: (req: UpsertPersonDirectoryReq) => Promise<void>;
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

export const ContactFormModal: React.FC<ContactFormModalProps> = ({
  initial,
  companies,
  canonicalPeople,
  groupCatalog,
  customFieldDefs,
  onClose,
  onSave,
}) => {
  const { tr } = useI18n();
  const [tab, setTab] = useState<PersonFormTab>("basic");
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState(initial?.name || "");
  const [salutation, setSalutation] = useState(initial?.salutation || "");
  const [firstName, setFirstName] = useState(initial?.first_name || "");
  const [lastName, setLastName] = useState(initial?.last_name || "");
  const [title, setTitle] = useState(initial?.title || "");
  const [email, setEmail] = useState(initial?.email || "");
  const [extraEmails, setExtraEmails] = useState<string[]>(initial?.extra_emails || []);
  const [newEmail, setNewEmail] = useState("");
  const [phone, setPhone] = useState(initial?.phone || "");
  const [extraPhones, setExtraPhones] = useState<string[]>(initial?.extra_phones || []);
  const [newPhone, setNewPhone] = useState("");
  const [whatsapp, setWhatsapp] = useState(initial?.whatsapp || "");
  const [telegram, setTelegram] = useState(initial?.telegram || "");
  const [signalHandle, setSignalHandle] = useState(initial?.signal_handle || "");
  const [linkedinUrl, setLinkedinUrl] = useState(initial?.linkedin_url || "");
  const [website, setWebsite] = useState(initial?.website || "");
  const [address, setAddress] = useState(initial?.address || "");
  const [taxId, setTaxId] = useState(initial?.tax_id || "");
  const [preferredLanguage, setPreferredLanguage] = useState(initial?.preferred_language || "");
  const [timezone, setTimezone] = useState(initial?.timezone || "");
  const [birthday, setBirthday] = useState(initial?.birthday || "");
  const [nameday, setNameday] = useState(initial?.nameday || "");

  const [companyId, setCompanyId] = useState(initial?.company_id || "");
  const [companyText, setCompanyText] = useState(initial?.company || "");
  const [roleTag, setRoleTag] = useState(initial?.role_tag || "colleague");
  const [department, setDepartment] = useState(initial?.department || "");
  const [orgPosition, setOrgPosition] = useState(initial?.org_position || "");
  const [managerId, setManagerId] = useState(initial?.manager_contact_id || "");
  const [skillpassId, setSkillpassId] = useState(initial?.skillpass_id || "");
  const [orgIdsText, setOrgIdsText] = useState((initial?.organization_ids || []).join(", "));

  const [crmStage, setCrmStage] = useState(initial?.crm_stage || "active");
  const [dealValue, setDealValue] = useState(initial?.deal_value ? String(initial.deal_value) : "");
  const [dealCurrency, setDealCurrency] = useState(initial?.deal_currency || "HUF");
  const [ownerContactId, setOwnerContactId] = useState(initial?.owner_contact_id || "");
  const [nextFollowupDate, setNextFollowupDate] = useState(msToDateInput(initial?.next_followup_ms));
  const [tagsText, setTagsText] = useState((initial?.tags || []).join(", "));
  const [groups, setGroups] = useState<string[]>(initial?.groups || []);
  const [newGroupText, setNewGroupText] = useState("");
  const [notes, setNotes] = useState(initial?.notes || "");

  const [gdprStatus, setGdprStatus] = useState(initial?.gdpr_consent_status || "unknown");
  const [gdprBasis, setGdprBasis] = useState(initial?.gdpr_legal_basis || "");
  const [gdprDate, setGdprDate] = useState(initial?.gdpr_consent_date || "");

  const [customFields, setCustomFields] = useState<Record<string, unknown>>(
    () => ({ ...(initial?.custom_fields || {}) })
  );

  const applicableDefs = customFieldDefs.filter(
    (d) => d.entity_scope === "person" || d.entity_scope === "both"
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
      const matchedCo = companies.find((c) => c.id === companyId);
      const nextFollowupMs = nextFollowupDate ? new Date(nextFollowupDate).getTime() || 0 : 0;
      await onSave({
        id: initial?.id,
        name: name.trim(),
        salutation: salutation.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        title: title.trim(),
        email: email.trim(),
        extra_emails: extraEmails,
        phone: phone.trim(),
        extra_phones: extraPhones,
        whatsapp: whatsapp.trim(),
        telegram: telegram.trim(),
        signal_handle: signalHandle.trim(),
        linkedin_url: linkedinUrl.trim(),
        website: website.trim(),
        address: address.trim(),
        tax_id: taxId.trim(),
        preferred_language: preferredLanguage.trim(),
        timezone: timezone.trim(),
        birthday: birthday.trim(),
        nameday: nameday.trim(),
        company_id: companyId,
        company: matchedCo?.name || companyText.trim(),
        role_tag: roleTag,
        department: department.trim(),
        org_position: orgPosition.trim(),
        manager_contact_id: managerId,
        skillpass_id: skillpassId.trim(),
        organization_ids: splitCsv(orgIdsText),
        tags: splitCsv(tagsText),
        groups,
        crm_stage: crmStage,
        deal_value: Number(dealValue) || 0,
        deal_currency: dealCurrency,
        owner_contact_id: ownerContactId,
        next_followup_ms: nextFollowupMs,
        gdpr_consent_status: gdprStatus,
        gdpr_legal_basis: gdprBasis.trim(),
        gdpr_consent_date: gdprDate.trim(),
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
        style={{ width: "min(780px, 96vw)", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <User size={16} />
            <strong>
              {initial?.id
                ? tr("Kontakt adatlap szerkesztése", "Edit Contact Profile")
                : tr("Új személy felvétele", "New Person Contact")}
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
          <button type="button" className={`sp-pill-tab ${tab === "channels" ? "active" : ""}`} onClick={() => setTab("channels")}>
            {tr("Elérhetőségek", "Channels")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "org" ? "active" : ""}`} onClick={() => setTab("org")}>
            {tr("Szervezet", "Organization")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "crm" ? "active" : ""}`} onClick={() => setTab("crm")}>
            <Tags size={12} /> {tr("CRM & Csoportok", "CRM & Groups")}
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "custom" ? "active" : ""}`} onClick={() => setTab("custom")}>
            {tr("Egyedi mezők", "Custom Fields")} ({applicableDefs.length})
          </button>
          <button type="button" className={`sp-pill-tab ${tab === "gdpr" ? "active" : ""}`} onClick={() => setTab("gdpr")}>
            <ShieldCheck size={12} /> {tr("GDPR & Jegyzet", "GDPR & Notes")}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="task-modal-form" style={{ overflowY: "auto", padding: 16 }}>
          {tab === "basic" && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("Teljes név *", "Full Name *")}</span>
                  <input
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={tr("pl. Dr. Nagy Anna", "e.g. Anna Nagy")}
                  />
                </label>
                <label>
                  <span>{tr("Megszólítás / Titulus", "Salutation / Title")}</span>
                  <input
                    value={salutation}
                    onChange={(e) => setSalutation(e.target.value)}
                    placeholder={tr("Dr., Prof., Ms., Mr.", "Dr., Ms., Mr.")}
                  />
                </label>
                <label>
                  <span>{tr("Vezetéknév", "Last Name")}</span>
                  <input value={lastName} onChange={(e) => setLastName(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Keresztnév", "First Name")}</span>
                  <input value={firstName} onChange={(e) => setFirstName(e.target.value)} />
                </label>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("Elsődleges e-mail", "Primary Email")}</span>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={"anna@company.eu"} />
                </label>
                <label>
                  <span>{tr("Elsődleges telefon", "Primary Phone")}</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+36 30 123 4567" />
                </label>
                <label>
                  <span>{tr("Beosztás", "Job Title")}</span>
                  <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tr("Ügyvezető / Partner", "Director / Partner")} />
                </label>
                <label>
                  <span>{tr("Kapcsolat szerepe", "Contact Role")}</span>
                  <select value={roleTag} onChange={(e) => setRoleTag(e.target.value)}>
                    <option value="colleague">{tr("Munkatárs", "Colleague")}</option>
                    <option value="owner">{tr("Tulajdonos", "Owner")}</option>
                    <option value="client">{tr("Ügyfél", "Client")}</option>
                    <option value="supplier">{tr("Beszállító", "Supplier")}</option>
                    <option value="partner">{tr("Partner", "Partner")}</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {tab === "channels" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label>
                  <span>{"WhatsApp"}</span>
                  <input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder={"+3630..."} />
                </label>
                <label>
                  <span>{"Telegram"}</span>
                  <input value={telegram} onChange={(e) => setTelegram(e.target.value)} placeholder={"@username"} />
                </label>
                <label>
                  <span>{"Signal"}</span>
                  <input value={signalHandle} onChange={(e) => setSignalHandle(e.target.value)} placeholder={"@signal.01"} />
                </label>
                <label>
                  <span>{"LinkedIn URL"}</span>
                  <input value={linkedinUrl} onChange={(e) => setLinkedinUrl(e.target.value)} placeholder={"https://linkedin.com/in/..."} />
                </label>
                <label>
                  <span>{tr("Weboldal", "Website")}</span>
                  <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://..." />
                </label>
                <label>
                  <span>{tr("Cím / Székhely", "Address")}</span>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Preferált nyelv", "Preferred Language")}</span>
                  <input value={preferredLanguage} onChange={(e) => setPreferredLanguage(e.target.value)} placeholder={"hu, en, de"} />
                </label>
                <label>
                  <span>{tr("Időzóna", "Timezone")}</span>
                  <input value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="Europe/Budapest" />
                </label>
                <label>
                  <span>{tr("Születésnap", "Birthday")}</span>
                  <input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Névnap", "Name Day")}</span>
                  <input value={nameday} onChange={(e) => setNameday(e.target.value)} placeholder="07-26" />
                </label>
              </div>

              <div>
                <span className="muted-sm">{tr("További e-mail címek", "Additional Emails")}</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                  {extraEmails.map((em, idx) => (
                    <span key={idx} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      {em}
                      <button type="button" className="icon-btn" onClick={() => setExtraEmails((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder={tr("Új e-mail...", "Add email...")}
                      style={{ width: 180 }}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        if (newEmail.trim()) {
                          setExtraEmails((p) => [...p, newEmail.trim()]);
                          setNewEmail("");
                        }
                      }}
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <span className="muted-sm">{tr("További telefonszámok", "Additional Phones")}</span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                  {extraPhones.map((ph, idx) => (
                    <span key={idx} className="pill-badge" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      {ph}
                      <button type="button" className="icon-btn" onClick={() => setExtraPhones((p) => p.filter((_, i) => i !== idx))}>
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      placeholder={tr("Új telefonszám...", "Add phone...")}
                      style={{ width: 180 }}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        if (newPhone.trim()) {
                          setExtraPhones((p) => [...p, newPhone.trim()]);
                          setNewPhone("");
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

          {tab === "org" && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
              <label>
                <span>{tr("Cég kiválasztása", "Linked Company")}</span>
                <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
                  <option value="">{tr("— Nincs kiválasztva —", "— None —")}</option>
                  {companies
                    .filter((c) => !c.merged_into_id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.short_name || c.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                <span>{tr("Cégnév (szabad szöveg)", "Company Name (Text)")}</span>
                <input value={companyText} onChange={(e) => setCompanyText(e.target.value)} />
              </label>
              <label>
                <span>{tr("Részleg / Osztály", "Department")}</span>
                <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder={tr("IT / Pénzügy / Értékesítés", "IT / Finance / Sales")} />
              </label>
              <label>
                <span>{tr("Organigram pozíció", "Org Position")}</span>
                <input value={orgPosition} onChange={(e) => setOrgPosition(e.target.value)} placeholder={tr("Értékesítési igazgató / Vezető fejlesztő", "VP Sales / Lead Engineer")} />
              </label>
              <label>
                <span>{tr("Közvetlen felettes", "Direct Manager")}</span>
                <select value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                  <option value="">{tr("— Felsővezető / Nincs —", "— Top level / None —")}</option>
                  {canonicalPeople
                    .filter((p) => p.id !== initial?.id && !p.merged_into_id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                <span>{"SkillPass.ID Sub / P2P Node"}</span>
                <input value={skillpassId} onChange={(e) => setSkillpassId(e.target.value)} />
              </label>
              <label>
                <span>{tr("Adóazonosító jel / Adószám", "Tax ID")}</span>
                <input value={taxId} onChange={(e) => setTaxId(e.target.value)} />
              </label>
              <label>
                <span>{tr("Szervezet ID-k (vesszővel)", "Organization IDs (comma-sep)")}</span>
                <input value={orgIdsText} onChange={(e) => setOrgIdsText(e.target.value)} />
              </label>
            </div>
          )}

          {tab === "crm" && (
            <div style={{ display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("CRM Státusz / Pipeline", "CRM Stage")}</span>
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
                  <input type="number" step="any" value={dealValue} onChange={(e) => setDealValue(e.target.value)} placeholder="0" />
                </label>
                <label>
                  <span>{tr("Pénznem", "Currency")}</span>
                  <select value={dealCurrency} onChange={(e) => setDealCurrency(e.target.value)}>
                    {["HUF", "EUR", "USD", "GBP", "RON", "TRY"].map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{tr("Felelős kapcsolattartó", "Account Owner")}</span>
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
                  <span>{tr("Következő emlékeztető", "Next Follow-up")}</span>
                  <input type="date" value={nextFollowupDate} onChange={(e) => setNextFollowupDate(e.target.value)} />
                </label>
                <label>
                  <span>{tr("Címkék (vesszővel elválasztva)", "Tags (comma-separated)")}</span>
                  <input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder={tr("vip, szerződés, audit", "vip, contract, audit")} />
                </label>
              </div>

              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                  <Users size={13} />
                  <strong>{tr("Kontakt csoportok", "Contact Groups")}</strong>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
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
                  {groups
                    .filter((g) => !groupCatalog.some((c) => c.name.toLowerCase() === g.toLowerCase()))
                    .map((g) => (
                      <button key={g} type="button" className="btn-xs primary" onClick={() => toggleGroup(g)}>
                        {g} ×
                      </button>
                    ))}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={newGroupText}
                    onChange={(e) => setNewGroupText(e.target.value)}
                    placeholder={tr("Új csoport hozzáadása...", "Add group name...")}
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
                    <Plus size={12} /> {tr("Hozzáad", "Add")}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === "custom" && (
            <div style={{ display: "grid", gap: 10 }}>
              {applicableDefs.length === 0 ? (
                <p className="muted-sm">
                  {tr(
                    "Még nincs egyedi mező definiálva személyekhez. Hozz létre egyet az „Egyedi mezők” kezelőben!",
                    "No custom fields defined for people yet. Create them in Custom Fields Manager!"
                  )}
                </p>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
                  {applicableDefs.map((def) => {
                    const rawVal = customFields[def.key];
                    const strVal = rawVal === undefined || rawVal === null ? "" : String(rawVal);
                    if (def.field_type === "checkbox") {
                      return (
                        <label key={def.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(rawVal)}
                            onChange={(e) =>
                              setCustomFields((p) => ({ ...p, [def.key]: e.target.checked }))
                            }
                          />
                          <span>{def.label}</span>
                        </label>
                      );
                    }
                    if (def.field_type === "select" && def.options.length > 0) {
                      return (
                        <label key={def.id}>
                          <span>{def.label}</span>
                          <select
                            value={strVal}
                            onChange={(e) =>
                              setCustomFields((p) => ({ ...p, [def.key]: e.target.value }))
                            }
                          >
                            <option value="">{tr("— Válassz —", "— Select —")}</option>
                            {def.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    }
                    return (
                      <label key={def.id}>
                        <span>{def.label}</span>
                        <input
                          type={
                            def.field_type === "number"
                              ? "number"
                              : def.field_type === "date"
                                ? "date"
                                : def.field_type === "secret"
                                  ? "password"
                                  : "text"
                          }
                          value={strVal}
                          onChange={(e) =>
                            setCustomFields((p) => ({ ...p, [def.key]: e.target.value }))
                          }
                        />
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "gdpr" && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <label>
                  <span>{tr("GDPR hozzájárulás", "GDPR Consent Status")}</span>
                  <select value={gdprStatus} onChange={(e) => setGdprStatus(e.target.value)}>
                    <option value="unknown">{tr("Nincs rögzítve", "Not recorded")}</option>
                    <option value="granted">{tr("Megadva (Consent)", "Granted")}</option>
                    <option value="legitimate_interest">{tr("Jogos érdek", "Legitimate Interest")}</option>
                    <option value="contract">{tr("Szerződéses teljesítés", "Contract Performance")}</option>
                    <option value="withdrawn">{tr("Visszavonva", "Withdrawn")}</option>
                  </select>
                </label>
                <label>
                  <span>{tr("Jogalap részletezése", "GDPR Legal Basis")}</span>
                  <input value={gdprBasis} onChange={(e) => setGdprBasis(e.target.value)} placeholder={"GDPR Art. 6(1)(b)"} />
                </label>
                <label>
                  <span>{tr("Hozzájárulás dátuma", "Consent Date")}</span>
                  <input type="date" value={gdprDate} onChange={(e) => setGdprDate(e.target.value)} />
                </label>
              </div>
              <label>
                <span>{tr("Jegyzetek / Előzmények", "Notes & Background")}</span>
                <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </label>
            </div>
          )}

          <div className="modal-actions" style={{ marginTop: 14 }}>
            <button type="button" className="btn-sm" onClick={onClose}>
              {tr("Mégse", "Cancel")}
            </button>
            <button type="submit" className="btn-sm primary" disabled={saving || !name.trim()}>
              {saving ? tr("Mentés...", "Saving...") : tr("Kontakt mentése", "Save Contact")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
