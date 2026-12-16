import type { CompanyDto, PersonDirectoryDto } from "../types/api";

function escapeVcardVal(raw: string): string {
  return (raw || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function unescapeVcardVal(raw: string): string {
  return (raw || "")
    .replace(/\\n/gi, "\n")
    .replace(/\\;/g, ";")
    .replace(/\\,/g, ",")
    .replace(/\\\\/g, "\\");
}

export function buildPersonVcard(
  person: PersonDirectoryDto,
  company?: CompanyDto | null,
  compact = false
): string {
  const fn = person.name.trim();
  const last = person.last_name?.trim() || fn.split(/\s+/).slice(-1)[0] || "";
  const first =
    person.first_name?.trim() ||
    (fn.includes(" ") ? fn.split(/\s+/).slice(0, -1).join(" ") : fn);
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${escapeVcardVal(fn)}`,
    `N:${escapeVcardVal(last)};${escapeVcardVal(first)};;${escapeVcardVal(person.salutation || "")};`,
  ];
  const orgName = company?.short_name || company?.name || person.company || "";
  if (orgName || person.department) {
    lines.push(
      `ORG:${escapeVcardVal(orgName)}${person.department ? `;${escapeVcardVal(person.department)}` : ""}`
    );
  }
  if (person.org_position || person.title) {
    lines.push(`TITLE:${escapeVcardVal(person.org_position || person.title)}`);
  }
  if (person.email) {
    lines.push(`EMAIL;TYPE=WORK,INTERNET:${person.email.trim()}`);
  }
  for (const extra of person.extra_emails || []) {
    if (extra.trim()) lines.push(`EMAIL;TYPE=OTHER:${extra.trim()}`);
  }
  if (person.phone) {
    lines.push(`TEL;TYPE=CELL:${person.phone.trim()}`);
  }
  for (const ep of person.extra_phones || []) {
    if (ep.trim()) lines.push(`TEL;TYPE=WORK:${ep.trim()}`);
  }
  if (!compact) {
    if (person.address) lines.push(`ADR;TYPE=WORK:;;${escapeVcardVal(person.address)};;;;`);
    if (person.website) lines.push(`URL:${person.website.trim()}`);
    if (person.linkedin_url) lines.push(`URL;TYPE=LinkedIn:${person.linkedin_url.trim()}`);
    if (person.birthday) lines.push(`BDAY:${person.birthday.trim()}`);
    if (person.whatsapp) lines.push(`X-WHATSAPP:${person.whatsapp.trim()}`);
    if (person.telegram) lines.push(`X-TELEGRAM:${person.telegram.trim()}`);
    if (person.notes) lines.push(`NOTE:${escapeVcardVal(person.notes.slice(0, 400))}`);
  }
  lines.push("END:VCARD");
  return lines.join("\r\n");
}

export function buildCompanyVcard(company: CompanyDto, compact = false): string {
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${escapeVcardVal(company.name)}`,
    `ORG:${escapeVcardVal(company.name)}${company.org_department ? `;${escapeVcardVal(company.org_department)}` : ""}`,
    "X-ABShowAs:COMPANY",
  ];
  if (company.email) lines.push(`EMAIL;TYPE=WORK:${company.email.trim()}`);
  if (company.phone) lines.push(`TEL;TYPE=WORK:${company.phone.trim()}`);
  if (company.address) lines.push(`ADR;TYPE=WORK:;;${escapeVcardVal(company.address)};;;;`);
  if (company.website) lines.push(`URL:${company.website.trim()}`);
  if (!compact) {
    const meta: string[] = [];
    if (company.tax_number) meta.push(`Adószám: ${company.tax_number}`);
    if (company.eu_vat_number) meta.push(`EU VAT: ${company.eu_vat_number}`);
    if (company.registration_number) meta.push(`Cégjegyzék: ${company.registration_number}`);
    if (company.bank_iban) meta.push(`IBAN: ${company.bank_iban}`);
    if (meta.length > 0) lines.push(`NOTE:${escapeVcardVal(meta.join(" | "))}`);
  }
  lines.push("END:VCARD");
  return lines.join("\r\n");
}

export interface ParsedImportContact {
  kind: "person" | "company";
  name: string;
  email: string;
  phone: string;
  company: string;
  title: string;
  address: string;
  website: string;
  tax_number?: string;
  tags: string[];
  notes: string;
}

export function parseVcardText(rawText: string): ParsedImportContact[] {
  const unfolded = rawText.replace(/\r?\n[ \t]/g, "");
  const blocks = unfolded.split(/END:VCARD/i);
  const out: ParsedImportContact[] = [];
  for (const blk of blocks) {
    if (!/BEGIN:VCARD/i.test(blk)) continue;
    const lines = blk.split(/\r?\n/);
    let fn = "";
    let email = "";
    let phone = "";
    let org = "";
    let title = "";
    let address = "";
    let website = "";
    let notes = "";
    let isCompany = false;
    for (const ln of lines) {
      const idx = ln.indexOf(":");
      if (idx < 0) continue;
      const keyPart = ln.slice(0, idx).toUpperCase();
      const val = unescapeVcardVal(ln.slice(idx + 1).trim());
      if (keyPart.startsWith("FN")) fn = val;
      else if (keyPart.startsWith("EMAIL") && !email) email = val;
      else if (keyPart.startsWith("TEL") && !phone) phone = val;
      else if (keyPart.startsWith("ORG")) org = val.split(";")[0]?.trim() || "";
      else if (keyPart.startsWith("TITLE")) title = val;
      else if (keyPart.startsWith("ADR") && !address) {
        address = val.split(";").filter(Boolean).join(", ");
      } else if (keyPart.startsWith("URL") && !website) website = val;
      else if (keyPart.startsWith("NOTE")) notes = val;
      else if (keyPart.includes("X-ABSHOWAS") && val.toUpperCase() === "COMPANY") {
        isCompany = true;
      }
    }
    const name = fn || org || email;
    if (!name) continue;
    out.push({
      kind: isCompany ? "company" : "person",
      name,
      email,
      phone,
      company: org,
      title,
      address,
      website,
      tags: ["vcard-import"],
      notes,
    });
  }
  return out;
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  if (/[",;\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportContactsCsv(
  people: PersonDirectoryDto[],
  companies: CompanyDto[]
): string {
  const headers = [
    "kind",
    "name",
    "email",
    "phone",
    "company",
    "title",
    "role_tag",
    "tax_number",
    "eu_vat_number",
    "registration_number",
    "crm_stage",
    "tags",
    "groups",
    "address",
    "website",
  ];
  const rows: string[] = [headers.join(",")];
  for (const p of people) {
    if (p.merged_into_id) continue;
    rows.push(
      [
        "person",
        p.name,
        p.email,
        p.phone,
        p.company,
        p.org_position || p.title,
        p.role_tag,
        p.tax_id,
        "",
        "",
        p.crm_stage || "active",
        (p.tags || []).join(";"),
        (p.groups || []).join(";"),
        p.address,
        p.website,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  for (const c of companies) {
    if (c.merged_into_id) continue;
    rows.push(
      [
        "company",
        c.name,
        c.email,
        c.phone,
        c.short_name || c.name,
        c.legal_form,
        c.company_type,
        c.tax_number,
        c.eu_vat_number,
        c.registration_number,
        c.crm_stage || "active",
        (c.tags || []).join(";"),
        (c.groups || []).join(";"),
        c.address,
        c.website,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return rows.join("\r\n");
}

function parseCsvLine(line: string, delim = ","): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseContactsCsv(csvText: string): ParsedImportContact[] {
  const lines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const delim = lines[0].includes(",") ? "," : lines[0].includes(";") ? ";" : ",";
  const header = parseCsvLine(lines[0], delim).map((h) => h.toLowerCase());
  const colIdx = (cands: string[]) => header.findIndex((h) => cands.includes(h));
  const iKind = colIdx(["kind", "type", "típus"]);
  const iName = colIdx(["name", "név", "fullname", "company_name"]);
  const iEmail = colIdx(["email", "e-mail"]);
  const iPhone = colIdx(["phone", "tel", "telefon"]);
  const iCompany = colIdx(["company", "cég", "org"]);
  const iTitle = colIdx(["title", "position", "beosztás", "legal_form"]);
  const iTax = colIdx(["tax_number", "adószám", "tax_id"]);
  const iAddr = colIdx(["address", "cím"]);
  const iWeb = colIdx(["website", "web"]);
  const iTags = colIdx(["tags", "címkék"]);

  const out: ParsedImportContact[] = [];
  for (let r = 1; r < lines.length; r++) {
    const cols = parseCsvLine(lines[r], delim);
    const name = (iName >= 0 ? cols[iName] : cols[0]) || "";
    if (!name) continue;
    const rawKind = iKind >= 0 ? (cols[iKind] || "").toLowerCase() : "";
    const kind: "person" | "company" =
      rawKind === "company" || rawKind === "cég" ? "company" : "person";
    out.push({
      kind,
      name,
      email: iEmail >= 0 ? cols[iEmail] || "" : "",
      phone: iPhone >= 0 ? cols[iPhone] || "" : "",
      company: iCompany >= 0 ? cols[iCompany] || "" : "",
      title: iTitle >= 0 ? cols[iTitle] || "" : "",
      tax_number: iTax >= 0 ? cols[iTax] || "" : "",
      address: iAddr >= 0 ? cols[iAddr] || "" : "",
      website: iWeb >= 0 ? cols[iWeb] || "" : "",
      tags:
        iTags >= 0 && cols[iTags]
          ? cols[iTags]
              .split(/[|;]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : ["csv-import"],
      notes: "",
    });
  }
  return out;
}
