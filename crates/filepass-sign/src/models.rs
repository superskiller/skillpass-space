use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const DEFAULT_SIGNPASS_DATA_LIMIT_BYTES: usize = 64 * 1024 * 1024;
pub const PUBLIC_SIGNPASS_SIGN_LIMIT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EnvelopeStatus {
    Draft,
    ReadyForReview,
    Sent,
    InProgress,
    PartiallySigned,
    Completed,
    Declined,
    Voided,
    Expired,
    Failed,
}

impl Default for EnvelopeStatus {
    fn default() -> Self {
        Self::Draft
    }
}

impl EnvelopeStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::ReadyForReview => "ready_for_review",
            Self::Sent => "sent",
            Self::InProgress => "in_progress",
            Self::PartiallySigned => "partially_signed",
            Self::Completed => "completed",
            Self::Declined => "declined",
            Self::Voided => "voided",
            Self::Expired => "expired",
            Self::Failed => "failed",
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Declined | Self::Voided | Self::Expired
        )
    }

    pub fn default_kanban_column(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::ReadyForReview => "review",
            Self::Sent | Self::InProgress => "sent",
            Self::PartiallySigned => "partial",
            Self::Completed => "signed",
            Self::Declined | Self::Voided | Self::Expired | Self::Failed => "declined_void",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignatureLevel {
    Ses,
    Ades,
    AdesQc,
    Qes,
    Qseal,
}

impl Default for SignatureLevel {
    fn default() -> Self {
        Self::Ades
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LegalLevelMeta {
    pub level: SignatureLevel,
    pub badge_hu: &'static str,
    pub badge_en: &'static str,
    pub tooltip_hu: &'static str,
    pub tooltip_en: &'static str,
    pub full_probative_hu: bool,
}

pub fn legal_level_meta(level: &SignatureLevel) -> LegalLevelMeta {
    match level {
        SignatureLevel::Ses => LegalLevelMeta {
            level: SignatureLevel::Ses,
            badge_hu: "Egyszerű (SES)",
            badge_en: "Simple (SES)",
            tooltip_hu: "Bizonyíték (szabad bizonyítás), NEM teljes bizonyító erejű magánokirat. Belső jóváhagyásokhoz, átvételi visszaigazolásokhoz ajánlott.",
            tooltip_en: "Free-evaluation evidence, NOT a full probative private deed under Hungarian Pp. 325. §. Recommended for internal approvals and confirmations.",
            full_probative_hu: false,
        },
        SignatureLevel::Ades => LegalLevelMeta {
            level: SignatureLevel::Ades,
            badge_hu: "Fokozott + Időbélyeg (AdES)",
            badge_en: "Advanced + Timestamp (AdES)",
            tooltip_hu: "Technikailag hitelesített, időbélyegzett okirat, DE nem QTSP minősített tanúsítványon alapul — vitás esetben nem teljes bizonyító erejű magánokirat, a bíróság szabad bizonyítás keretében értékeli.",
            tooltip_en: "Cryptographically verified and timestamped document, NOT backed by an EU QTSP qualified certificate — evaluated as free evidence in court.",
            full_probative_hu: false,
        },
        SignatureLevel::AdesQc => LegalLevelMeta {
            level: SignatureLevel::AdesQc,
            badge_hu: "Fokozott + Minősített Tanúsítvány (AdES-QC)",
            badge_en: "AdES-QC (Qualified Certificate)",
            tooltip_hu: "Teljes bizonyító erejű magánokirat lehet (Pp. 325. § (1) f)), ha jogszabály kifejezetten nem ír elő QES-t (szerződések, teljesítésigazolások, megbízások).",
            tooltip_en: "Qualifies as a full probative private deed under Hungarian Pp. 325. § (1) f) where QES is not mandated by statute.",
            full_probative_hu: true,
        },
        SignatureLevel::Qes => LegalLevelMeta {
            level: SignatureLevel::Qes,
            badge_hu: "Minősített aláírás (QES)",
            badge_en: "Qualified Signature (QES)",
            tooltip_hu: "A saját kezű aláírással teljes mértékben egyenértékű az egész EU-ban (eIDAS 25. cikk (2), Pp. 325. § (1) f)).",
            tooltip_en: "Legally equivalent to a handwritten signature across the EU (eIDAS Art. 25(2), Pp. 325. § (1) f)).",
            full_probative_hu: true,
        },
        SignatureLevel::Qseal => LegalLevelMeta {
            level: SignatureLevel::Qseal,
            badge_hu: "Minősített céges bélyegző (QSeal)",
            badge_en: "Qualified Org Seal (QSeal)",
            tooltip_hu: "Jogi személy elektronikus bélyegzője, az eredet és sértetlenség jogi vélelmével (eIDAS 35. cikk (2)), nem természetes személyi aláírás.",
            tooltip_en: "Legal person electronic seal with presumption of origin and integrity (eIDAS Art. 35(2)).",
            full_probative_hu: true,
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DocMdpMode {
    LockStrict,
    LockOnFinal,
    Unlocked,
}

impl Default for DocMdpMode {
    fn default() -> Self {
        Self::LockOnFinal
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthPolicy {
    GuestEmailOtp,
    SkillpassRequired,
    SkillpassPreferred,
}

impl AuthPolicy {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::GuestEmailOtp => "guest_email_otp",
            Self::SkillpassRequired => "skillpass_required",
            Self::SkillpassPreferred => "skillpass_preferred",
        }
    }
}

impl Default for AuthPolicy {
    fn default() -> Self {
        Self::SkillpassPreferred
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SignerRole {
    Preparer,
    Approver,
    Signer,
    Witness,
    Observer,
}

impl Default for SignerRole {
    fn default() -> Self {
        Self::Signer
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LegalCapacity {
    Personal,
    Company,
}

impl Default for LegalCapacity {
    fn default() -> Self {
        Self::Personal
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    SkillpassDigitalId,
    LocalOsStore,
    Pkcs11Token,
    AdobeSign,
    DapB2c,
    Netlock,
    Microsec,
    Flintsign,
    Ittirdala,
    OdooSign,
    CscV2,
}

impl Default for ProviderKind {
    fn default() -> Self {
        Self::SkillpassDigitalId
    }
}

impl ProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SkillpassDigitalId => "skillpass_digital_id",
            Self::LocalOsStore => "local_os_store",
            Self::Pkcs11Token => "pkcs11_token",
            Self::AdobeSign => "adobe_sign",
            Self::DapB2c => "dap_b2c",
            Self::Netlock => "netlock",
            Self::Microsec => "microsec",
            Self::Flintsign => "flintsign",
            Self::Ittirdala => "ittirdala",
            Self::OdooSign => "odoo_sign",
            Self::CscV2 => "csc_v2",
        }
    }

    pub fn is_eu_native_or_local(&self) -> bool {
        !matches!(self, Self::AdobeSign)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignerRecord {
    pub id: String,
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub role: SignerRole,
    #[serde(default)]
    pub legal_capacity: LegalCapacity,
    #[serde(default)]
    pub signing_order: u32,
    #[serde(default)]
    pub company_id: String,
    #[serde(default)]
    pub company_name: String,
    #[serde(default)]
    pub contact_id: String,
    #[serde(default)]
    pub skillpass_sub: String,
    #[serde(default)]
    pub signing_mode: String, // "sole" | "joint" | ""
    #[serde(default = "default_pending")]
    pub status: String, // "pending" | "signed" | "declined"
    #[serde(default)]
    pub signed_at_ms: Option<u64>,
    #[serde(default)]
    pub token_hash_sha256: String,
    #[serde(default)]
    pub signature_level_applied: Option<SignatureLevel>,
    #[serde(default)]
    pub provider_used: Option<String>,
}

fn default_pending() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FieldType {
    Signature,
    Initials,
    DateSigned,
    Text,
    Checkbox,
    Radio,
    Dropdown,
    CompanyStamp,
    AttachmentRequest,
    VariableToken,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignFieldRecord {
    pub id: String,
    pub signer_id: String,
    pub field_type: FieldType,
    pub page_index: u32, // 0-based
    pub x_norm: f64,     // 0.0..1.0
    pub y_norm: f64,     // 0.0..1.0
    pub w_norm: f64,     // 0.0..1.0
    pub h_norm: f64,     // 0.0..1.0
    #[serde(default)]
    pub label: String,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub regex_pattern: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub variable_key: String,
    #[serde(default)]
    pub locked_by_sign: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PreparedReviewSummary {
    #[serde(default)]
    pub summary_points: Vec<String>,
    #[serde(default)]
    pub risk_flags: Vec<String>,
    #[serde(default)]
    pub closing_mode: DocMdpMode,
    #[serde(default)]
    pub retention_days: u32,
    #[serde(default)]
    pub prepared_by: String,
    #[serde(default)]
    pub prepared_at_ms: u64,
    #[serde(default)]
    pub anonim_checked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfSanitizeReport {
    pub is_clean: bool,
    pub has_javascript: bool,
    pub has_open_action: bool,
    pub has_aa: bool,
    pub has_launch: bool,
    pub has_xfa: bool,
    pub has_rich_media: bool,
    pub has_ocg_layers: bool,
    pub has_embedded_files: bool,
    pub missing_ap_widgets: usize,
    pub revision_count: usize,
    pub stripped_tokens: Vec<String>,
    pub shadow_risks: Vec<String>,
    pub pre_sha256: String,
    pub post_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvelopeDto {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub status: EnvelopeStatus,
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub provider_kind: ProviderKind,
    #[serde(default)]
    pub requested_level: SignatureLevel,
    #[serde(default)]
    pub doc_mdp_mode: DocMdpMode,
    #[serde(default)]
    pub auth_policy: AuthPolicy,
    #[serde(default)]
    pub sequential_order: bool,
    #[serde(default = "default_retention_days")]
    pub retention_days: u32,
    #[serde(default)]
    pub archive_years: u8, // 1, 5, 8
    #[serde(default)]
    pub source_file_name: String,
    #[serde(default)]
    pub source_sha256: String,
    #[serde(default)]
    pub signed_sha256: String,
    #[serde(default)]
    pub local_pdf_path: String,
    #[serde(default)]
    pub local_signed_pdf_path: String,
    #[serde(default)]
    pub local_audit_pdf_path: String,
    #[serde(default)]
    pub remote_s3_key: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub project_task_id: String,
    #[serde(default)]
    pub template_id: String,
    #[serde(default)]
    pub template_vars: BTreeMap<String, String>,
    #[serde(default)]
    pub signers: Vec<SignerRecord>,
    #[serde(default)]
    pub fields: Vec<SignFieldRecord>,
    #[serde(default)]
    pub review_summary: Option<PreparedReviewSummary>,
    #[serde(default)]
    pub sanitize_report: Option<PdfSanitizeReport>,
    #[serde(default)]
    pub external_agreement_id: String,
    #[serde(default)]
    pub created_by: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default)]
    pub expires_at_ms: Option<u64>,
    #[serde(default)]
    pub completed_at_ms: Option<u64>,
    #[serde(default)]
    pub last_reminded_at_ms: Option<u64>,
    #[serde(default)]
    pub reminder_count: u32,
}

fn default_retention_days() -> u32 {
    30
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvelopeSummaryDto {
    pub id: String,
    pub title: String,
    pub status: EnvelopeStatus,
    pub provider_kind: ProviderKind,
    pub requested_level: SignatureLevel,
    pub doc_mdp_mode: DocMdpMode,
    pub signed_count: usize,
    pub total_signers: usize,
    pub project_id: String,
    pub project_task_id: String,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignTemplateDto {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub provider_kind: ProviderKind,
    #[serde(default)]
    pub requested_level: SignatureLevel,
    #[serde(default)]
    pub doc_mdp_mode: DocMdpMode,
    #[serde(default)]
    pub variables: Vec<String>,
    #[serde(default)]
    pub body_markdown: String,
    #[serde(default)]
    pub source_pdf_path: String,
    #[serde(default)]
    pub fields: Vec<SignFieldRecord>,
    #[serde(default)]
    pub default_roles: Vec<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfigDto {
    pub id: String,
    pub kind: ProviderKind,
    pub display_name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub priority_rank: u32,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub region_shard: String, // e.g. "eu1" | "eu2" for Adobe Sign
    #[serde(default)]
    pub environment: String, // "local" | "sandbox" | "production"
    #[serde(default)]
    pub oauth_client_id: String,
    #[serde(default)]
    pub database_name: String, // Odoo DB
    #[serde(default)]
    pub account_label: String,
    #[serde(default)]
    pub tsa_url: String,
    #[serde(default)]
    pub gdpr_external_opt_in: bool,
    #[serde(default)]
    pub gdpr_opt_in_at_ms: Option<u64>,
    #[serde(default)]
    pub vault_secret_ref: String,
    #[serde(default)]
    pub has_secret: bool,
    #[serde(default)]
    pub secret_storage_mode: String, // "" | "pq_vault" | "device_sealed"
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalCertificateDto {
    pub id: String,
    pub label: String,
    pub common_name: String,
    pub organization: String,
    pub email: String,
    pub algorithm: String, // "ECDSA-P256-SHA256" | "RSA-PKCS8"
    pub serial_hex: String,
    pub sha256_fingerprint: String,
    pub valid_from_iso: String,
    pub valid_to_iso: String,
    pub is_self_signed: bool,
    pub aatl_eutl_trusted: bool,
    pub cert_pem: String,
    pub vault_key_ref: String,
    pub storage_mode: String,
    pub installed_in_os_store: bool,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OsCertificateProbeDto {
    pub os_name: String,
    pub store_name: String,
    pub subject: String,
    pub issuer: String,
    pub is_hardware_token: bool,
    pub is_qualified_hint: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pkcs11SlotDto {
    pub module_path: String,
    pub label: String,
    pub kind: String, // "e_szemelyi" | "netlock_microsec" | "yubikey_piv" | "opensc"
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignatureStampDto {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub kind: String, // "handwritten_svg" | "company_stamp" | "craft_import"
    #[serde(default)]
    pub svg_data: String,
    #[serde(default)]
    pub png_data_url: String,
    #[serde(default)]
    pub source_app: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignPassAuditEntry {
    pub id: String,
    pub envelope_id: String,
    pub actor: String,
    pub action: String,
    pub details: String,
    pub doc_sha256: String,
    pub prev_hash: String,
    pub entry_hash: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VerifiedSignatureItem {
    pub field_name: String,
    pub signer_cn: String,
    pub cert_fingerprint_sha256: String,
    pub byte_range: [usize; 4],
    pub byte_range_covers_eof: bool,
    pub digest_matches: bool,
    pub signature_valid: bool,
    pub has_timestamp_token: bool,
    pub doc_mdp_permission: Option<u8>,
    pub self_signed_hint: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PadesVerifyReport {
    pub valid_all: bool,
    pub signature_count: usize,
    pub document_sha256: String,
    pub post_signature_bytes: usize,
    pub sanitize_report: PdfSanitizeReport,
    pub signatures: Vec<VerifiedSignatureItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignPassReminderConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_remind_after_hours")]
    pub remind_after_hours: u32,
    #[serde(default = "default_max_reminders")]
    pub max_reminders: u32,
    #[serde(default)]
    pub connect_channel_id: String,
    #[serde(default)]
    pub custom_message: String,
}

fn default_remind_after_hours() -> u32 {
    48
}
fn default_max_reminders() -> u32 {
    3
}

impl Default for SignPassReminderConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            remind_after_hours: default_remind_after_hours(),
            max_reminders: default_max_reminders(),
            connect_channel_id: String::new(),
            custom_message: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SignPassStoreFile {
    #[serde(default)]
    pub envelopes: Vec<EnvelopeDto>,
    #[serde(default)]
    pub templates: Vec<SignTemplateDto>,
    #[serde(default)]
    pub providers: Vec<ProviderConfigDto>,
    #[serde(default)]
    pub local_certs: Vec<LocalCertificateDto>,
    #[serde(default)]
    pub stamps: Vec<SignatureStampDto>,
    #[serde(default)]
    pub audit_chain: Vec<SignPassAuditEntry>,
    #[serde(default)]
    pub last_event_cursor: u64,
    #[serde(default)]
    pub reminder_config: SignPassReminderConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkSendRow {
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub legal_capacity: LegalCapacity,
    #[serde(default)]
    pub company_name: String,
    #[serde(default)]
    pub variables: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkSendResult {
    pub created_count: usize,
    pub failed_rows: Vec<String>,
    pub envelope_ids: Vec<String>,
}
