import { apiFetch } from "./client";

export interface GovTagDto {
  tag_id: string;
  namespace: string;
  code: string;
  label_hu: string;
  label_en: string;
  source_status: string;
  propagates_upward: boolean;
  copy_on_export: boolean;
  blocks_ingestion: "NONE" | "WARN_APPROVAL" | "HARD_BLOCK_INDEX";
  source_ref: string;
}

export interface GovComplianceReqDto {
  req_id: string;
  framework: string;
  article_ref: string;
  title: string;
  fine_summary: string;
  source_status: string;
  effective_from: string;
  is_live: boolean;
  official_source_url: string;
  last_verified_at: string;
}

export interface GovOverviewDto {
  canon_version: string;
  date_anchor: string;
  systems_count: number;
  legacy_migration_count: number;
  passports_total: number;
  passports_active: number;
  controls_total: number;
  controls_verified: number;
  controls_degraded: number;
  u27_total: number;
  u27_verified: number;
  evidence_count: number;
  open_red_bin_count: number;
  decision_logs_count: number;
  tags_count: number;
  compliance_requirements: GovComplianceReqDto[];
  encryption: {
    mode: "sqlcipher_aes256" | "plaintext_user_opted_out";
    sec01_status: "PASS" | "DEGRADED";
    residual_risk_warning: string;
  };
  store_build: boolean;
  legal_disclaimer: string;
}

export interface GovAiSystemDto {
  system_id: string;
  system_code: string;
  system_name: string;
  system_type: string;
  intended_purpose: string;
  prohibited_uses: string;
  business_owner_id: string;
  technical_owner_id: string;
  risk_owner_id: string;
  vendor_name: string;
  hosting_type: string;
  deployment_regions: string;
  enforcement_mode: "ENFORCED" | "HYBRID" | "OBSERVE_ONLY";
  lifecycle_status: string;
  legacy_migration: boolean;
  ai_act_role: string;
  ai_act_category: string;
  r_level: string;
  d_eff: string;
  p_eff: string;
  a_level: string;
  reversibility_max: string;
  ap_profile: string;
  active_modules: string[];
  active_passport_id: string | null;
  has_email_mailbox: boolean;
  updated_at_ms: number;
}

export interface GovAgentPassportDto {
  passport_id: string;
  system_id: string;
  passport_version: string;
  certification_status: string;
  p1_human: Record<string, unknown>;
  p2_prompt_goal: Record<string, unknown>;
  p3_context_data_memory: Record<string, unknown>;
  p4_skills: Record<string, unknown>;
  p5_tools_mcp: Record<string, unknown>;
  p6_orchestration: Record<string, unknown>;
  p7_governance: Record<string, unknown>;
  passport_hash: string;
  signpass_signature_ref: string;
  audit_chain_hash: string;
  approved_at_ms: number | null;
  valid_until_ms: number | null;
  updated_at_ms: number;
}

export interface GovControlDto {
  control_code: string;
  family: string;
  title: string;
  objective: string;
  is_u27: boolean;
  u27_pack: number | null;
  conditional_module: string | null;
  default_evidence_level: string;
  iso42001_annex_a_ref: string;
  iso27001_annex_a_ref: string;
  nist_ai_rmf_ref: string;
  owasp_asi_refs: string[];
  nis2_ref: string;
  cra_ref: string;
  dora_ref: string;
  gdpr_ref: string;
  kisokos_page_ref: string;
  status: string;
  enforcement_mode: string;
  evidence_level_achieved: string;
  effectiveness_status: "PASS" | "DEGRADED" | "FAIL" | "UNVERIFIED" | "NO_DATA";
  evidence_id: string | null;
  exception_expires_at_ms: number | null;
  exception_reason: string | null;
}

export interface GovStageGateDto {
  decision_id: string;
  system_id: string;
  gate: string;
  book_gate_ref: string;
  outcome: string;
  conditions: string[];
  approver_id: string;
  signpass_ref: string;
  rationale: string;
  decided_at_ms: number;
}

export interface GovEvidenceDto {
  evidence_id: string;
  title: string;
  control_code: string;
  system_id: string;
  assurance_level: string;
  content_hash: string;
  storage_ref: string;
  legal_hold: boolean;
  status: string;
  created_at_ms: number;
}

export interface GovRaciDto {
  assignment_id: string;
  resource_type: string;
  resource_id: string;
  activity_type: string;
  user_id: string;
  role_id: string;
  actor_type: string;
  raci_type: string;
  rapid_role: string;
  risk_tier: string;
  maker_user_id: string;
  approver_user_id: string;
  substitute_user_id: string;
}

export interface GovRedBinDto {
  red_bin_id: string;
  system_id: string;
  session_id: string;
  event_id: string;
  category: string;
  quarantined_reason: string;
  allow_training_use: boolean;
  status: string;
  created_at_ms: number;
}

export interface GovDecisionLogDto {
  log_id: string;
  parent_log_id: string | null;
  version: number;
  title: string;
  gate_tag: "gate:green_try" | "gate:yellow_consult" | "gate:red_stop";
  b1_purpose: string;
  b2_data_fields: string;
  b3_legal_basis_ip: string;
  b4_tool_region_deletion: string;
  b5_harm_reversibility: string;
  b6_human_control: string;
  b7_decision_evidence: string;
  b8_owner_review: string;
  locked_after_gate: boolean;
  created_by: string;
  created_at_ms: number;
}

export interface GovRagSourceRightDto {
  source_id: string;
  title: string;
  source_ref: string;
  version: string;
  owner_id: string;
  license_or_exception: string;
  ip_tag: string;
  machine_opt_out_status: string;
  allowed_ops: string;
  verbatim_output_cap: number;
  hr_excluded: boolean;
  created_at_ms: number;
}

export interface GovProviderAccountDto {
  account_id: string;
  provider: string;
  account_label: string;
  account_tier: "personal" | "business" | "enterprise" | "api";
  credential_ref: string;
  training_opt_out_verified: boolean;
  retention_days: number;
  access_scope: string;
  transfer_countries: string;
  created_at_ms: number;
}

export interface GovScrubReportDto {
  source_path: string;
  output_path: string;
  format: string;
  replace_original: boolean;
  original_sha256: string;
  scrubbed_sha256: string;
  preserved_ai_provenance: boolean;
  ai_provenance_markers_kept: string[];
  removed_count: number;
  warning_count: number;
  findings: Array<{
    kind: string;
    detail: string;
    action: "REMOVED" | "PRESERVED_WHITELIST" | "DETECT_AND_WARN";
  }>;
}

export const govApi = {
  overview: () => apiFetch<GovOverviewDto>("/api/v1/gov/overview"),
  tags: () => apiFetch<{ items: GovTagDto[] }>("/api/v1/gov/tags"),
  systems: () => apiFetch<{ items: GovAiSystemDto[] }>("/api/v1/gov/systems"),
  createSystem: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovAiSystemDto }>("/api/v1/gov/systems", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  classifyRdpa: (body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>("/api/v1/gov/rdpa/classify", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  passports: (systemId?: string) =>
    apiFetch<{ items: GovAgentPassportDto[] }>(
      systemId ? `/api/v1/gov/passports?system_id=${encodeURIComponent(systemId)}` : "/api/v1/gov/passports"
    ),
  createPassportDraft: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovAgentPassportDto }>("/api/v1/gov/passports", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  publishPassport: (passportId: string, signpassSignatureRef: string) =>
    apiFetch<{ ok: boolean; item: GovAgentPassportDto }>(
      `/api/v1/gov/passports/${encodeURIComponent(passportId)}/snapshot`,
      {
        method: "POST",
        body: JSON.stringify({ signpass_signature_ref: signpassSignatureRef, valid_days: 180 }),
      }
    ),
  verifyPassport: (passportId: string) =>
    apiFetch<{ passport: GovAgentPassportDto; computed_sha256: string; integrity_status: string }>(
      `/api/v1/gov/passports/${encodeURIComponent(passportId)}/verify`,
      { method: "POST" }
    ),
  controls: (systemId?: string) =>
    apiFetch<{ items: GovControlDto[]; sqlcipher_opted_out: boolean }>(
      systemId ? `/api/v1/gov/controls?system_id=${encodeURIComponent(systemId)}` : "/api/v1/gov/controls"
    ),
  gates: (systemId?: string) =>
    apiFetch<{ items: GovStageGateDto[] }>(
      systemId ? `/api/v1/gov/gates?system_id=${encodeURIComponent(systemId)}` : "/api/v1/gov/gates"
    ),
  createGate: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovStageGateDto }>("/api/v1/gov/gates", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  raci: () => apiFetch<{ items: GovRaciDto[] }>("/api/v1/gov/raci"),
  evidence: () => apiFetch<{ items: GovEvidenceDto[] }>("/api/v1/gov/evidence"),
  createEvidence: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovEvidenceDto }>("/api/v1/gov/evidence", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  redBin: () => apiFetch<{ items: GovRedBinDto[] }>("/api/v1/gov/red-bin"),
  decisionLogs: () => apiFetch<{ items: GovDecisionLogDto[] }>("/api/v1/gov/decision-logs"),
  createDecisionLog: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovDecisionLogDto }>("/api/v1/gov/decision-logs", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  cloneDecisionLog: (logId: string) =>
    apiFetch<{ ok: boolean; item: GovDecisionLogDto }>(
      `/api/v1/gov/decision-logs/${encodeURIComponent(logId)}/clone`,
      { method: "POST", body: JSON.stringify({ created_by: "user" }) }
    ),
  fictionalize: (prompt: string) =>
    apiFetch<{ fictional_prompt: string; warnings: { secret_detected: boolean; possible_email_detected: boolean }; next_step: string }>(
      "/api/v1/gov/decision-logs/fictionalize",
      { method: "POST", body: JSON.stringify({ prompt }) }
    ),
  ragRights: () =>
    apiFetch<{ items: GovRagSourceRightDto[]; anti_oracle_active: boolean }>("/api/v1/gov/rag-rights"),
  createRagRight: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovRagSourceRightDto }>("/api/v1/gov/rag-rights", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  providerAccounts: () => apiFetch<{ items: GovProviderAccountDto[] }>("/api/v1/gov/provider-accounts"),
  createProviderAccount: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovProviderAccountDto }>("/api/v1/gov/provider-accounts", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  scrubMetadata: (sourcePath: string) =>
    apiFetch<{ ok: boolean; report: GovScrubReportDto }>("/api/v1/gov/files/scrub-metadata", {
      method: "POST",
      body: JSON.stringify({ source_path: sourcePath, replace_original: false }),
    }),
};
