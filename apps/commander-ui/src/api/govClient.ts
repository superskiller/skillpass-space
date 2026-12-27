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
  runtime_enforcement_ready?: boolean;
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
  incidents_open_count?: number;
  iso_soa_count?: number;
  iso_audits_count?: number;
  nis_sbom_count?: number;
  ropa_count?: number;
  dpia_count?: number;
  dsar_open_count?: number;
  literacy_passed_count?: number;
  active_kill_switches_count?: number;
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
  rca_summary?: string;
  capa_ref?: string;
  allow_training_use: boolean;
  status: string;
  created_at_ms: number;
}

export interface GovKillSwitchDto {
  id: string;
  scope: string;
  target_id: string;
  reason: string;
  triggered_by: string;
  active: boolean;
  affected_sessions_count: number;
  created_at: string;
  lifted_at: string | null;
}

export interface GovRuntimeAuditEventDto {
  id: string;
  system_id: string;
  passport_hash: string;
  action_id: string;
  decision: string;
  reason_code: string;
  monotonic_guard_locked: boolean;
  event_hash_blake3: string;
  created_at: string;
}

export interface GovIncidentDto {
  incident_id: string;
  system_id: string;
  severity: string;
  summary: string;
  incident_type: string;
  status: string;
  nis2_immediate_phone_required: boolean;
  first_aid_checklist: Array<{ step: number; code: string; label: string; done: boolean }>;
  ai_act_art73_due_at: string | null;
  gdpr_72h_due_at: string | null;
  nis2_24h_due_at: string | null;
  nis2_72h_due_at: string | null;
  nis2_final_1m_due_at: string | null;
  cra_early_warning_24h_due_at: string | null;
  cra_notification_72h_due_at: string | null;
  cra_final_report_due_at: string | null;
  dora_notification_due_at: string | null;
  auto_submitted: boolean;
  created_at: string;
}

export interface GovIsoSoaDto {
  soa_id: string;
  standard: string;
  clause_ref: string;
  control_code: string;
  title: string;
  applicable: boolean;
  justification: string;
  implementation_status: string;
  evidence_id: string | null;
  updated_at: string;
}

export interface GovIsoAuditDto {
  audit_id: string;
  standard: string;
  audit_type: string;
  scope_summary: string;
  auditor_name: string;
  finding_severity: string;
  finding_summary: string;
  status: string;
  scheduled_at: string;
}

export interface GovIsoAuditorRoomDto {
  room_id: string;
  title: string;
  standards: string[];
  scope_summary: string;
  token_hash: string;
  expires_at: string;
  read_only: boolean;
  created_at: string;
}

export interface GovNisScopeDto {
  scope_id: string;
  sector_code: string;
  size_category: string;
  nis2_status: string;
  security_class: string;
  cra_in_scope: boolean;
  dora_in_scope: boolean;
  updated_at: string;
}

export interface GovNisSbomDto {
  sbom_id: string;
  component_name: string;
  version: string;
  format: string;
  cyclonedx_sha256: string;
  mcp_server_hash: string;
  vuln_critical: number;
  vuln_high: number;
  status: string;
  created_at: string;
}

export interface GovPrivacyRopaDto {
  ropa_id: string;
  activity_name: string;
  purpose: string;
  legal_basis: string;
  data_categories: string;
  third_country_transfers: string;
  retention_period: string;
  updated_at: string;
}

export interface GovPrivacyDpiaDto {
  dpia_id: string;
  assessment_type: string;
  title: string;
  naih_list_item: string;
  risk_level: string;
  reidentification_risk_score: number | null;
  dpo_consulted: boolean;
  status: string;
  updated_at: string;
}

export interface GovDsarDto {
  dsar_id: string;
  request_type: string;
  requester_ref: string;
  status: string;
  due_1m_at: string;
  extended_due_3m_at: string;
  propagation_verified: Record<string, { verified: boolean; hits: number; status: string }>;
  created_at: string;
}

export interface GovLiteracyCompletionDto {
  completion_id: string;
  user_id: string;
  scenario_pack_version: string;
  score: number;
  max_score: number;
  passed: boolean;
  completed_at: string;
  valid_until: string;
}

export interface GovVendorDto {
  vendor_id: string;
  name: string;
  country: string;
  dpa_signed: boolean;
  scc_module: string;
  status: string;
}

export interface GovValueScorecardDto {
  scorecard_id: string;
  system_id: string;
  period_label: string;
  p_factor: number;
  a_factor: number;
  q_factor: number;
  r_factor: number;
  c_cost: number;
  value_score: number;
  hours_saved_estimate: number;
  realized_cash_eur: number;
}

export interface GovCommitteeMeetingDto {
  meeting_id: string;
  title: string;
  meeting_date: string;
  attendees: string[];
  quorum_met: boolean;
  resolutions: Array<Record<string, unknown>>;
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
  createRedBin: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovRedBinDto }>("/api/v1/gov/red-bin", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateRedBin: (redBinId: string, body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovRedBinDto }>(
      `/api/v1/gov/red-bin/${encodeURIComponent(redBinId)}`,
      { method: "PATCH", body: JSON.stringify(body) }
    ),
  runtimeEvaluate: (body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>("/api/v1/gov/runtime/evaluate", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  runtimeAudit: () => apiFetch<{ items: GovRuntimeAuditEventDto[] }>("/api/v1/gov/runtime/audit"),
  killSwitches: () =>
    apiFetch<{ items: GovKillSwitchDto[]; scopes: string[] }>("/api/v1/gov/runtime/kill-switch"),
  triggerKillSwitch: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovKillSwitchDto }>("/api/v1/gov/runtime/kill-switch", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  liftKillSwitch: (id: string) =>
    apiFetch<{ ok: boolean; item: GovKillSwitchDto }>(
      `/api/v1/gov/runtime/kill-switch/${encodeURIComponent(id)}/lift`,
      { method: "POST" }
    ),
  incidents: () =>
    apiFetch<{ items: GovIncidentDto[]; auto_submit_supported: boolean }>("/api/v1/gov/incidents"),
  createIncident: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovIncidentDto }>("/api/v1/gov/incidents", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateIncident: (id: string, body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovIncidentDto }>(`/api/v1/gov/incidents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  nisScopes: () => apiFetch<{ items: GovNisScopeDto[] }>("/api/v1/gov/nis/scope"),
  saveNisScope: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovNisScopeDto }>("/api/v1/gov/nis/scope", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  nisSboms: () => apiFetch<{ items: GovNisSbomDto[] }>("/api/v1/gov/nis/sbom"),
  createNisSbom: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovNisSbomDto }>("/api/v1/gov/nis/sbom", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  isoSoa: (standard?: string) =>
    apiFetch<{ items: GovIsoSoaDto[] }>(
      standard ? `/api/v1/gov/iso/soa?standard=${encodeURIComponent(standard)}` : "/api/v1/gov/iso/soa"
    ),
  saveIsoSoa: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovIsoSoaDto }>("/api/v1/gov/iso/soa", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  isoAudits: () => apiFetch<{ items: GovIsoAuditDto[] }>("/api/v1/gov/iso/audits"),
  createIsoAudit: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovIsoAuditDto }>("/api/v1/gov/iso/audits", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  isoAuditorRooms: () => apiFetch<{ items: GovIsoAuditorRoomDto[] }>("/api/v1/gov/iso/auditor-room"),
  createIsoAuditorRoom: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovIsoAuditorRoomDto; share_token_once: string; portal_url_preview: string }>(
      "/api/v1/gov/iso/auditor-room",
      { method: "POST", body: JSON.stringify(body) }
    ),
  privacyRopa: () => apiFetch<{ items: GovPrivacyRopaDto[] }>("/api/v1/gov/privacy/ropa"),
  createPrivacyRopa: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovPrivacyRopaDto }>("/api/v1/gov/privacy/ropa", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  privacyDpia: () => apiFetch<{ items: GovPrivacyDpiaDto[] }>("/api/v1/gov/privacy/dpia"),
  createPrivacyDpia: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovPrivacyDpiaDto }>("/api/v1/gov/privacy/dpia", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  privacyDsar: () => apiFetch<{ items: GovDsarDto[] }>("/api/v1/gov/privacy/dsar"),
  createPrivacyDsar: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovDsarDto }>("/api/v1/gov/privacy/dsar", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  verifyPrivacyDsarCascade: (dsarId: string) =>
    apiFetch<{ ok: boolean; item: GovDsarDto }>(
      `/api/v1/gov/privacy/dsar/${encodeURIComponent(dsarId)}/verify-cascade`,
      { method: "POST" }
    ),
  privacyReidTest: (body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>("/api/v1/gov/privacy/reid-test", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  literacy: () =>
    apiFetch<{
      items: GovLiteracyCompletionDto[];
      pass_threshold_pct: number;
      scenarios: Array<{ id: string; question_hu: string; question_en: string; correct: string }>;
    }>("/api/v1/gov/literacy"),
  submitLiteracy: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovLiteracyCompletionDto }>("/api/v1/gov/literacy", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  commercialCheck: (text: string, channel = "web") =>
    apiFetch<{
      gate_tag: "gate:green_try" | "gate:yellow_consult" | "gate:red_stop";
      flags: Array<{ law: string; severity: string; message: string }>;
      disclaimer: string;
    }>("/api/v1/gov/legal/commercial-check", {
      method: "POST",
      body: JSON.stringify({ text, channel }),
    }),
  boardPack: (pack_type: string, format: "json" | "pdf" = "json") =>
    apiFetch<Record<string, unknown>>("/api/v1/gov/reports/board-pack", {
      method: "POST",
      body: JSON.stringify({ pack_type, format }),
    }),
  shadowAi: (aggregationMode: "AGGREGATED_ANONYMIZED" | "INDIVIDUAL" = "AGGREGATED_ANONYMIZED") =>
    apiFetch<{
      aggregation_mode: string;
      total_events?: number;
      aggregated?: Array<{ tool_domain: string; risk_tier: string; event_count: number }>;
      mt_11a_protection?: string;
    }>(`/api/v1/gov/shadow-ai?aggregation_mode=${aggregationMode}`),
  vendors: () => apiFetch<{ items: GovVendorDto[] }>("/api/v1/gov/vendors"),
  vendorImpactGraph: (vendorId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/gov/vendors/${encodeURIComponent(vendorId)}/impact-graph`),
  valueScorecards: () =>
    apiFetch<{ formula: string; warning: string; items: GovValueScorecardDto[] }>("/api/v1/gov/value-scorecards"),
  createValueScorecard: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovValueScorecardDto }>("/api/v1/gov/value-scorecards", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  committeeMeetings: () => apiFetch<{ items: GovCommitteeMeetingDto[] }>("/api/v1/gov/committee/meetings"),
  createCommitteeMeeting: (body: Record<string, unknown>) =>
    apiFetch<{ ok: boolean; item: GovCommitteeMeetingDto }>("/api/v1/gov/committee/meetings", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  syncPush: () => apiFetch<Record<string, unknown>>("/api/v1/gov/sync/push", { method: "POST" }),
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
