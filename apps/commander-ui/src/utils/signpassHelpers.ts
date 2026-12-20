import type {
  SignPassBulkRow,
  SignPassLegalCapacity,
  SignPassProviderKind,
  SignPassSignerDto,
} from "../types/api";

export const DAP_COMPANY_BLOCK_TITLE_HU =
  "A DÁP eAláírás céges és vállalkozói aláírásra nem használható";
export const DAP_COMPANY_BLOCK_TITLE_EN =
  "DÁP eSignature cannot be used for company or business signing";
export const DAP_COMPANY_BLOCK_TEXT_HU =
  "A Digitális Állampolgárság Program (DÁP) eAláírása a Dáptv. alapján kizárólag magánszemélyként, magáncélú jognyilatkozatokhoz használható. Cégképviseleti, szervezeti vagy egyéni vállalkozói minőségben történő aláíráshoz válassz üzleti bizalmi szolgáltatót (Netlock, Microsec e-Szignó vagy FlintSign) — a másik fél ettől függetlenül továbbra is aláírhat magánszemélyként DÁP-pal.";
export const DAP_COMPANY_BLOCK_TEXT_EN =
  "Under the Hungarian DÁP Act (Dáptv.), DÁP eSignature may only be used by private individuals for personal legal statements. For company, organizational, or sole-proprietor signing, choose a business trust service provider (Netlock, Microsec e-Szignó, or FlintSign) — the counterparty may still sign as a private individual with DÁP.";

export function clampNormCoord(v: number, min = 0, max = 1): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, Number(v.toFixed(4))));
}

export function normalizeFieldRect(
  xNorm: number,
  yNorm: number,
  wNorm: number,
  hNorm: number
): { x_norm: number; y_norm: number; w_norm: number; h_norm: number } {
  const w = clampNormCoord(wNorm, 0.04, 0.9);
  const h = clampNormCoord(hNorm, 0.025, 0.4);
  const x = clampNormCoord(xNorm, 0, Math.max(0, 1 - w));
  const y = clampNormCoord(yNorm, 0, Math.max(0, 1 - h));
  return { x_norm: x, y_norm: y, w_norm: w, h_norm: h };
}

export function interpolateSignTemplate(
  templateBody: string,
  vars: Record<string, string>
): string {
  return String(templateBody || "").replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (full, key) => {
    const k = String(key).trim();
    if (Object.prototype.hasOwnProperty.call(vars, k) && vars[k] !== undefined) {
      return String(vars[k]);
    }
    return full;
  });
}

export function extractTemplateVariables(templateBody: string): string[] {
  const found = new Set<string>();
  const re = /\{\{([a-zA-Z0-9_.-]+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(templateBody || ""))) !== null) {
    found.add(m[1].trim());
  }
  return Array.from(found);
}

/**
 * Hungarian Dáptv. guardrail check: returns true if the chosen provider + signer list
 * contains a company / EV capacity signer combined with DÁP B2C.
 */
export function hasDapCompanyConflict(
  providerKind: SignPassProviderKind,
  signers: Array<Pick<SignPassSignerDto, "legal_capacity">>
): boolean {
  if (providerKind !== "dap_b2c") return false;
  return signers.some((s) => s.legal_capacity === "company");
}

/**
 * Parses CSV or semicolon-separated Bulk Send lines (`name,email,capacity[,company,var=val]`).
 */
export function parseBulkSignersCsv(rawText: string): SignPassBulkRow[] {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const delim = lines[0].includes(";") ? ";" : lines[0].includes("\t") ? "\t" : ",";
  const firstCols = lines[0].split(delim).map((s) => s.trim().toLowerCase());
  const hasHeader =
    firstCols.some((c) => c === "name" || c === "nev" || c === "név") &&
    firstCols.some((c) => c.includes("mail"));
  const headers = hasHeader ? firstCols : ["name", "email", "legal_capacity", "company_name"];
  const startIdx = hasHeader ? 1 : 0;

  const rows: SignPassBulkRow[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i].split(delim).map((c) => c.trim().replace(/^"|"$/g, ""));
    let name = "";
    let email = "";
    let legal_capacity: SignPassLegalCapacity = "personal";
    let company_name = "";
    const variables: Record<string, string> = {};

    for (let cIdx = 0; cIdx < cols.length; cIdx++) {
      const h = headers[cIdx] || `col_${cIdx + 1}`;
      const val = cols[cIdx] || "";
      if (h === "name" || h === "nev" || h === "név") {
        name = val;
      } else if (h === "email" || h === "e-mail") {
        email = val;
      } else if (h === "legal_capacity" || h === "capacity" || h === "tipus" || h === "típus") {
        const low = val.toLowerCase();
        legal_capacity =
          low === "company" || low === "ceg" || low === "cég" || low === "ceges" || low === "céges"
            ? "company"
            : "personal";
      } else if (h === "company" || h === "company_name" || h === "cegnev" || h === "cégnév") {
        company_name = val;
      } else if (val) {
        variables[h] = val;
      }
    }
    if (name || email) {
      rows.push({ name, email, legal_capacity, company_name, variables });
    }
  }
  return rows;
}
