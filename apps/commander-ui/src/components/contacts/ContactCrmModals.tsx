import React, { useState } from "react";
import { GitMerge, Plus, SlidersHorizontal, Trash2, Upload, Users, X, Zap } from "lucide-react";
import { api } from "../../api/client";
import { useI18n } from "../../i18n/I18nContext";
import type {
  CompanyDto,
  ContactCustomFieldDefDto,
  ContactGroupCatalogDto,
  DuplicateContactClusterDto,
  PersonDirectoryDto,
} from "../../types/api";
import { buildCompanyVcard, buildPersonVcard, exportContactsCsv, parseContactsCsv, parseVcardText } from "../../utils/vcard";
import { SaveActionButton, saveContentToDisk } from "../SaveActionButton";

export const CustomFieldManagerModal: React.FC<{
  defs: ContactCustomFieldDefDto[];
  onClose: () => void;
  onChanged: () => void;
  onShowToast: (msg: string) => void;
}> = ({ defs, onClose, onChanged, onShowToast }) => {
  const { tr } = useI18n();
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState<"both" | "person" | "company">("both");
  const [fieldType, setFieldType] = useState("text");
  const [optionsText, setOptionsText] = useState("");
  const [required, setRequired] = useState(false);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    try {
      await api.upsertCustomFieldDef({
        label: label.trim(),
        entity_scope: scope,
        field_type: fieldType,
        options: optionsText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        required,
        sort_order: defs.length,
      });
      setLabel("");
      setOptionsText("");
      setRequired(false);
      onChanged();
      onShowToast(tr("Egyedi mező mentve.", "Custom field saved."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: "min(620px, 95vw)", maxHeight: "88vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <SlidersHorizontal size={16} />
            <strong>{tr("Egyedi kontakt mezők szerkesztője", "Custom Contact Fields Manager")}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ padding: 16, display: "grid", gap: 12 }}>
          <form onSubmit={handleAdd} style={{ display: "grid", gap: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={tr("Mező neve (pl. Hitelkeret)...", "Field label...")} required />
              <select value={scope} onChange={(e) => setScope(e.target.value as "both" | "person" | "company")}>
                <option value="both">{tr("Személy & Cég", "Person & Company")}</option>
                <option value="person">{tr("Csak személy", "People only")}</option>
                <option value="company">{tr("Csak cég", "Companies only")}</option>
              </select>
              <select value={fieldType} onChange={(e) => setFieldType(e.target.value)}>
                <option value="text">{tr("Szöveg", "Text")}</option>
                <option value="number">{tr("Szám", "Number")}</option>
                <option value="date">{tr("Dátum", "Date")}</option>
                <option value="select">{tr("Legördülő lista", "Dropdown")}</option>
                <option value="checkbox">{tr("Jelölőnégyzet", "Checkbox")}</option>
                <option value="url">URL</option>
                <option value="email">{tr("E-mail", "Email")}</option>
                <option value="secret">{tr("Titkosított / Rejtett", "Masked Secret")}</option>
              </select>
            </div>
            {fieldType === "select" && (
              <input value={optionsText} onChange={(e) => setOptionsText(e.target.value)} placeholder={tr("Opciók vesszővel (pl. Gold, Silver, Bronze)", "Comma-separated options...")} />
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
                <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
                <span>{tr("Kiemelt mező", "Highlighted field")}</span>
              </label>
              <button type="submit" className="btn-xs primary">
                <Plus size={12} /> {tr("Mező hozzáadása", "Add Field")}
              </button>
            </div>
          </form>

          {defs.length === 0 ? (
            <p className="muted-sm">{tr("Még nincs egyedi mező.", "No custom fields defined yet.")}</p>
          ) : (
            defs.map((d) => (
              <div key={d.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 8 }}>
                <div>
                  <strong>{d.label}</strong>{" "}
                  <span className="pill-badge">{d.entity_scope}</span>{" "}
                  <span className="pill-badge">{d.field_type}</span>
                  <div className="muted-sm"><code>{d.key}</code></div>
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={async () => {
                    await api.deleteCustomFieldDef(d.id);
                    onChanged();
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export const ContactGroupManagerModal: React.FC<{
  groups: ContactGroupCatalogDto[];
  onClose: () => void;
  onChanged: () => void;
  onOpenAutoPass?: () => void;
  onShowToast: (msg: string) => void;
}> = ({ groups, onClose, onChanged, onOpenAutoPass, onShowToast }) => {
  const { tr } = useI18n();
  const [name, setName] = useState("");
  const [color, setColor] = useState("#2563eb");
  const [description, setDescription] = useState("");

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await api.upsertContactGroup({ name: name.trim(), color, description: description.trim() });
      setName("");
      setDescription("");
      onChanged();
      onShowToast(tr("Csoport létrehozva.", "Group created."));
    } catch (err) {
      onShowToast(String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: "min(600px, 95vw)", maxHeight: "88vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Users size={16} />
            <strong>{tr("Kontakt csoportok & AutoPass szabályok", "Contact Groups & AutoPass Rules")}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ padding: 16, display: "grid", gap: 12 }}>
          <form onSubmit={handleSave} style={{ display: "grid", gap: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Csoport neve...", "Group name...")} style={{ flex: 1, minWidth: 160 }} required />
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ width: 42, height: 32, padding: 2 }} />
              <button type="submit" className="btn-xs primary"><Plus size={12} /> {tr("Létrehozás", "Create")}</button>
            </div>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={tr("Leírás (opcionális)...", "Description (optional)...")} />
          </form>

          {onOpenAutoPass && (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 10, borderRadius: 8, background: "var(--panel-alt)", border: "1px solid var(--border)" }}>
              <span className="muted-sm">{tr("Automatikus címke → csoport besorolás beállítása az AutoPass-ban", "Configure automatic tag → group rules in AutoPass")}</span>
              <button type="button" className="btn-xs primary" onClick={() => { onClose(); onOpenAutoPass(); }}>
                <Zap size={12} /> AutoPass
              </button>
            </div>
          )}

          {groups.map((g) => (
            <div key={g.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", border: "1px solid var(--border)", borderRadius: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 12, height: 12, borderRadius: "50%", background: g.color || "#2563eb", display: "inline-block" }} />
                <div>
                  <strong>{g.name}</strong>
                  {g.description && <div className="muted-sm">{g.description}</div>}
                </div>
              </div>
              <button type="button" className="btn-xs" onClick={async () => { await api.deleteContactGroup(g.id); onChanged(); }}>
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const ContactMergeModal: React.FC<{
  entityKind: "person" | "company";
  candidates: Array<{ id: string; name: string; email?: string; source?: string }>;
  initialIds: string[];
  onClose: () => void;
  onMerged: (canonicalId: string) => void;
  onShowToast: (msg: string) => void;
}> = ({ entityKind, candidates, initialIds, onClose, onMerged, onShowToast }) => {
  const { tr } = useI18n();
  const [targetId, setTargetId] = useState(initialIds[0] || candidates[0]?.id || "");
  const [sourceIds, setSourceIds] = useState<string[]>(initialIds.slice(1));
  const [busy, setBusy] = useState(false);

  const toggleSource = (id: string) => {
    if (id === targetId) return;
    setSourceIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  const handleMerge = async () => {
    if (!targetId || sourceIds.length === 0 || busy) return;
    setBusy(true);
    try {
      await api.mergeContacts({ entity_kind: entityKind, target_id: targetId, source_ids: sourceIds });
      onShowToast(tr("Profilok összevonva! A felelős-választókban mostantól az egységes profil látszik.", "Profiles merged into canonical contact."));
      onMerged(targetId);
      onClose();
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: "min(600px, 95vw)", maxHeight: "88vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <GitMerge size={16} />
            <strong>{tr("Kontaktok összevonása", "Merge Duplicate Contacts")}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ padding: 16, display: "grid", gap: 12 }}>
          <label>
            <strong>{tr("Fő (megmaradó) egységes profil:", "Canonical Target Profile:")}</strong>
            <select
              value={targetId}
              onChange={(e) => {
                const nxt = e.target.value;
                setTargetId(nxt);
                setSourceIds((p) => p.filter((x) => x !== nxt));
              }}
            >
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.email ? `(${c.email})` : ""} [{c.source || entityKind}]
                </option>
              ))}
            </select>
          </label>
          <div>
            <strong>{tr("Beolvasztandó másodlagos profilok (az adatlapon belül megmaradnak):", "Secondary profiles to merge:")}</strong>
            <div style={{ maxHeight: 240, overflowY: "auto", display: "grid", gap: 4, marginTop: 6 }}>
              {candidates
                .filter((c) => c.id !== targetId)
                .map((c) => {
                  const sel = sourceIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "6px 8px",
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    >
                      <input type="checkbox" checked={sel} onChange={() => toggleSource(c.id)} />
                      <span>{c.name}</span>
                      {c.email && <span className="muted-sm">{c.email}</span>}
                    </label>
                  );
                })}
            </div>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn-sm" onClick={onClose}>{tr("Mégse", "Cancel")}</button>
            <button type="button" className="btn-sm primary" disabled={busy || !targetId || sourceIds.length === 0} onClick={() => void handleMerge()}>
              <GitMerge size={13} /> {tr("Összevonás végrehajtása", "Merge Profiles")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ContactDuplicatesModal: React.FC<{
  clusters: DuplicateContactClusterDto[];
  onClose: () => void;
  onMerged: () => void;
  onShowToast: (msg: string) => void;
}> = ({ clusters, onClose, onMerged, onShowToast }) => {
  const { tr } = useI18n();
  const [busyIdx, setBusyIdx] = useState<number | null>(null);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: "min(640px, 95vw)", maxHeight: "88vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <GitMerge size={16} />
            <strong>{tr("Duplikátum-detektor", "Duplicate Detector")} ({clusters.length})</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ padding: 16, display: "grid", gap: 10 }}>
          {clusters.length === 0 ? (
            <p className="muted-sm">{tr("Nincs észlelt duplikált kontakt.", "No duplicate contacts detected.")}</p>
          ) : (
            clusters.map((cl, idx) => (
              <div key={idx} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 8, display: "grid", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <div>
                    <span className="pill-badge">{cl.entity_kind}</span>{" "}
                    <span className="pill-badge">{cl.match_reason}: {cl.match_value}</span>
                  </div>
                  <button
                    type="button"
                    className="btn-xs primary"
                    disabled={busyIdx === idx || cl.items.length < 2}
                    onClick={async () => {
                      setBusyIdx(idx);
                      try {
                        await api.mergeContacts({
                          entity_kind: cl.entity_kind === "company" ? "company" : "person",
                          target_id: cl.items[0].id,
                          source_ids: cl.items.slice(1).map((x) => x.id),
                        });
                        onShowToast(tr("Duplikátumok összevonva.", "Duplicates merged."));
                        onMerged();
                      } catch (err) {
                        onShowToast(String(err));
                      } finally {
                        setBusyIdx(null);
                      }
                    }}
                  >
                    <GitMerge size={12} /> {tr("Összevonás", "Merge")}
                  </button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {cl.items.map((it) => (
                    <span key={it.id} className="pill-badge">
                      {it.name} {it.email ? `(${it.email})` : ""} [{it.source}]
                    </span>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export const ContactImportExportModal: React.FC<{
  people: PersonDirectoryDto[];
  companies: CompanyDto[];
  onClose: () => void;
  onImported: () => void;
  onShowToast: (msg: string) => void;
}> = ({ people, companies, onClose, onImported, onShowToast }) => {
  const { tr, trf } = useI18n();
  const [rawText, setRawText] = useState("");
  const [dedup, setDedup] = useState(true);
  const [busy, setBusy] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRawText(await file.text());
  };

  const handleImport = async () => {
    if (!rawText.trim() || busy) return;
    setBusy(true);
    try {
      const parsed = /BEGIN:VCARD/i.test(rawText)
        ? parseVcardText(rawText)
        : parseContactsCsv(rawText);
      if (parsed.length === 0) {
        onShowToast(tr("Nem található importálható kontakt a szövegben.", "No valid contacts found in input."));
        return;
      }
      const res = await api.importContactsBatch({
        people: parsed
          .filter((x) => x.kind === "person")
          .map((x) => ({
            name: x.name,
            email: x.email,
            phone: x.phone,
            company: x.company,
            title: x.title,
            address: x.address,
            website: x.website,
            tags: x.tags,
            notes: x.notes,
          })),
        companies: parsed
          .filter((x) => x.kind === "company")
          .map((x) => ({
            name: x.name,
            email: x.email,
            phone: x.phone,
            legal_form: x.title,
            tax_number: x.tax_number,
            address: x.address,
            website: x.website,
            tags: x.tags,
            notes: x.notes,
          })),
        deduplicate: dedup,
      });
      onShowToast(
        trf(
          "Import kész: {0} új személy, {1} új cég, {2} frissítve.",
          "Import done: {0} new people, {1} new companies, {2} updated.",
          [res.people_created, res.companies_created, res.people_updated + res.companies_updated]
        )
      );
      onImported();
      onClose();
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setBusy(false);
    }
  };

  const downloadBlob = (content: string, mime: string, name: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ width: "min(620px, 95vw)", maxHeight: "88vh", overflowY: "auto" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Upload size={16} />
            <strong>{tr("CSV & vCard (.vcf) Import / Export", "CSV & vCard (.vcf) Import / Export")}</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ padding: 16, display: "grid", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <SaveActionButton
              fileName="skillpass_contacts.csv"
              label={tr("CSV mentése", "Save CSV")}
              size="sm"
              defaultSubdir="SkillPass-Contacts"
              onSaveToDir={(destDir, chosenName, overwrite) =>
                saveContentToDisk({
                  destDir,
                  filename: chosenName,
                  contentText: exportContactsCsv(people, companies),
                  overwrite,
                  defaultSubdir: "SkillPass-Contacts",
                  fallbackBlobMime: "text/csv;charset=utf-8",
                })
              }
              onShowToast={onShowToast}
              fallbackBrowserDownload={() =>
                downloadBlob(exportContactsCsv(people, companies), "text/csv;charset=utf-8", "skillpass_contacts.csv")
              }
            />
            <SaveActionButton
              fileName="skillpass_contacts.vcf"
              label={tr("Összes vCard (.vcf)", "All vCards (.vcf)")}
              size="sm"
              defaultSubdir="SkillPass-Contacts"
              onSaveToDir={(destDir, chosenName, overwrite) => {
                const vcards = [
                  ...people.filter((p) => !p.merged_into_id).map((p) => buildPersonVcard(p)),
                  ...companies.filter((c) => !c.merged_into_id).map((c) => buildCompanyVcard(c)),
                ].join("\r\n");
                return saveContentToDisk({
                  destDir,
                  filename: chosenName,
                  contentText: vcards,
                  overwrite,
                  defaultSubdir: "SkillPass-Contacts",
                  fallbackBlobMime: "text/vcard;charset=utf-8",
                });
              }}
              onShowToast={onShowToast}
              fallbackBrowserDownload={() => {
                const vcards = [
                  ...people.filter((p) => !p.merged_into_id).map((p) => buildPersonVcard(p)),
                  ...companies.filter((c) => !c.merged_into_id).map((c) => buildCompanyVcard(c)),
                ].join("\r\n");
                downloadBlob(vcards, "text/vcard;charset=utf-8", "skillpass_contacts.vcf");
              }}
            />
          </div>

          <label style={{ display: "grid", gap: 6 }}>
            <strong>{tr("CSV vagy .vcf fájl betöltése:", "Load CSV or .vcf file:")}</strong>
            <input type="file" accept=".csv,.vcf,.txt" onChange={handleFile} />
          </label>
          <textarea
            rows={6}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={tr("Vagy illeszd be a CSV / BEGIN:VCARD tartalmat ide...", "Or paste CSV / BEGIN:VCARD text here...")}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
            <input type="checkbox" checked={dedup} onChange={(e) => setDedup(e.target.checked)} />
            <span>{tr("Duplikátumok egyesítése meglévő e-mail/név alapján", "Deduplicate against existing email/name")}</span>
          </label>
          <div className="modal-actions">
            <button type="button" className="btn-sm" onClick={onClose}>{tr("Bezárás", "Close")}</button>
            <button type="button" className="btn-sm primary" disabled={busy || !rawText.trim()} onClick={() => void handleImport()}>
              <Upload size={13} /> {tr("Importálás", "Import Contacts")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
