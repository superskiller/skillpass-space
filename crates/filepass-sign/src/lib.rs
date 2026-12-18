pub mod adapters;
pub mod appearance;
pub mod craft_bridge;
pub mod digital_id;
pub mod models;
pub mod pades;
pub mod sanitize;
pub mod state_machine;

pub use adapters::{
    AdapterDispatchResult, build_adobe_oauth_authorize_url, dispatch_envelope_via_provider,
    ensure_provider_ready, validate_adobe_api_access_point,
};
pub use craft_bridge::{CraftAppStatusDto, CraftEcosystemProbeDto, open_pdf_in_external_craft, probe_craft_ecosystem};
pub use digital_id::{
    GeneratedDigitalId, generate_local_digital_id, install_public_cert_to_os_store,
    probe_os_certificates, probe_pkcs11_modules,
};
pub use models::*;
pub use pades::{
    build_minimal_pdf, generate_audit_certificate_pdf, request_rfc3161_timestamp,
    sign_pdf_bytes_local, verify_pdf_signatures,
};
pub use sanitize::inspect_and_sanitize_pdf;
pub use state_machine::{
    DAP_COMPANY_BLOCK_HU, append_audit_chain, can_transition, hash_signer_token_sha256,
    reconcile_after_signer_signed, transition_envelope, validate_envelope_ready_to_send,
    validate_signer_provider_legal_capacity, verify_audit_chain,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn sample_envelope(provider: ProviderKind, capacity: LegalCapacity) -> EnvelopeDto {
        EnvelopeDto {
            id: "env_test_1".to_string(),
            title: "Megbízási szerződés teszt".to_string(),
            description: String::new(),
            status: EnvelopeStatus::Draft,
            provider_id: "prov_1".to_string(),
            provider_kind: provider,
            requested_level: SignatureLevel::Ades,
            doc_mdp_mode: DocMdpMode::LockOnFinal,
            auth_policy: AuthPolicy::SkillpassPreferred,
            sequential_order: true,
            retention_days: 30,
            archive_years: 5,
            source_file_name: "contract.pdf".to_string(),
            source_sha256: String::new(),
            signed_sha256: String::new(),
            local_pdf_path: String::new(),
            local_signed_pdf_path: String::new(),
            local_audit_pdf_path: String::new(),
            remote_s3_key: String::new(),
            project_id: "proj_1".to_string(),
            project_task_id: "task_1".to_string(),
            template_id: String::new(),
            template_vars: BTreeMap::new(),
            signers: vec![SignerRecord {
                id: "s1".to_string(),
                name: "Kovács Anna".to_string(),
                email: "anna@example.hu".to_string(),
                phone: String::new(),
                role: SignerRole::Signer,
                legal_capacity: capacity,
                signing_order: 1,
                company_id: String::new(),
                company_name: String::new(),
                contact_id: String::new(),
                skillpass_sub: String::new(),
                signing_mode: "sole".to_string(),
                status: "pending".to_string(),
                signed_at_ms: None,
                token_hash_sha256: String::new(),
                signature_level_applied: None,
                provider_used: None,
            }],
            fields: Vec::new(),
            review_summary: None,
            sanitize_report: None,
            external_agreement_id: String::new(),
            created_by: "tester".to_string(),
            created_at_ms: 1000,
            updated_at_ms: 1000,
            expires_at_ms: None,
            completed_at_ms: None,
            last_reminded_at_ms: None,
            reminder_count: 0,
        }
    }

    #[test]
    fn digital_id_pades_sign_verify_and_tamper_detection() {
        let generated = generate_local_digital_id(
            "Test ID",
            "Kerek István",
            "SuperSkiller ZRt.",
            "istvan@example.hu",
            365,
        )
        .expect("generate digital id");
        assert!(generated.dto.cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(!generated.dto.sha256_fingerprint.is_empty());

        let pdf = build_minimal_pdf("Teszt Szerződés", &["1. pont: Szolgáltatás".into()]);
        let signed = sign_pdf_bytes_local(
            &pdf,
            &generated.pkcs8_der,
            &generated.dto.cert_pem,
            "Kerek István",
            "AdES (Local Digital ID)",
            &DocMdpMode::LockStrict,
            true,
        )
        .expect("sign pdf locally");

        let report = verify_pdf_signatures(&signed).expect("verify signed pdf");
        assert!(report.valid_all);
        assert_eq!(report.signature_count, 1);
        assert!(report.signatures[0].digest_matches);
        assert!(report.signatures[0].signature_valid);
        assert_eq!(report.signatures[0].doc_mdp_permission, Some(1));
        assert_eq!(report.post_signature_bytes, 0);

        // Tamper a byte inside signed content before ByteRange end -> digest must fail!
        let mut tampered = signed.clone();
        tampered[25] ^= 0xFF;
        let bad_rep = verify_pdf_signatures(&tampered).expect("verify tampered");
        assert!(!bad_rep.valid_all);
        assert!(!bad_rep.signatures[0].digest_matches);
    }

    #[test]
    fn shadow_attack_sanitizer_neutralizes_active_pdf_triggers() {
        let evil = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /OpenAction 2 0 R /AA << /O 3 0 R >> /XFA 4 0 R /OCProperties << >> >>\nendobj\n2 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj\n%%EOF\n";
        let (clean, rep) = inspect_and_sanitize_pdf(evil).expect("sanitize");
        assert!(rep.has_javascript);
        assert!(rep.has_open_action);
        assert!(rep.has_aa);
        assert!(rep.has_xfa);
        assert!(rep.has_ocg_layers);
        assert!(!rep.is_clean);
        assert_eq!(clean.len(), evil.len()); // Byte offsets strictly preserved!
        assert!(sanitize::find_subslice(&clean, b"/JavaScript").is_none());
        assert!(sanitize::find_subslice(&clean, b"/OpenAction").is_none());
    }

    #[test]
    fn dap_company_guardrail_and_adobe_ssrf_allowlist_work() {
        let company_env = sample_envelope(ProviderKind::DapB2c, LegalCapacity::Company);
        let err = validate_envelope_ready_to_send(&company_env).unwrap_err();
        assert!(err.to_string().contains("céges és vállalkozói aláírásra nem használható"));

        let personal_env = sample_envelope(ProviderKind::DapB2c, LegalCapacity::Personal);
        assert!(validate_envelope_ready_to_send(&personal_env).is_ok());

        assert!(validate_adobe_api_access_point("https://api.eu1.adobesign.com/").is_ok());
        assert!(validate_adobe_api_access_point("https://api.eu2.echosign.com/api/rest/v6").is_ok());
        assert!(validate_adobe_api_access_point("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_adobe_api_access_point("https://evil.adobesign.com.attacker.tld/").is_err());
        assert!(validate_adobe_api_access_point("http://api.eu1.adobesign.com/").is_err());
    }

    #[test]
    fn state_machine_audit_chain_and_sequential_signing() {
        let mut chain = Vec::new();
        append_audit_chain(&mut chain, "env_1", "istvan", "created", "draft", "abc", 100);
        append_audit_chain(&mut chain, "env_1", "anna", "signed", "local", "def", 200);
        assert!(verify_audit_chain(&chain));
        chain[0].details = "tampered".to_string();
        assert!(!verify_audit_chain(&chain));

        let mut env = sample_envelope(ProviderKind::SkillpassDigitalId, LegalCapacity::Personal);
        env.signers.push(SignerRecord {
            id: "s2".to_string(),
            name: "Második Aláíró".to_string(),
            email: "s2@example.hu".to_string(),
            phone: String::new(),
            role: SignerRole::Signer,
            legal_capacity: LegalCapacity::Personal,
            signing_order: 2,
            company_id: String::new(),
            company_name: String::new(),
            contact_id: String::new(),
            skillpass_sub: String::new(),
            signing_mode: "sole".to_string(),
            status: "pending".to_string(),
            signed_at_ms: None,
            token_hash_sha256: String::new(),
            signature_level_applied: None,
            provider_used: None,
        });
        assert!(reconcile_after_signer_signed(&mut env, "s2", SignatureLevel::Ades, "local", 300).is_err());
        reconcile_after_signer_signed(&mut env, "s1", SignatureLevel::Ades, "local", 301).unwrap();
        assert_eq!(env.status, EnvelopeStatus::PartiallySigned);
        reconcile_after_signer_signed(&mut env, "s2", SignatureLevel::Ades, "local", 302).unwrap();
        assert_eq!(env.status, EnvelopeStatus::Completed);

        // Single-signer direct self-sign from Draft -> Completed must succeed
        let mut draft_single = sample_envelope(ProviderKind::SkillpassDigitalId, LegalCapacity::Personal);
        assert_eq!(draft_single.status, EnvelopeStatus::Draft);
        reconcile_after_signer_signed(&mut draft_single, "s1", SignatureLevel::Ades, "local", 400).unwrap();
        assert_eq!(draft_single.status, EnvelopeStatus::Completed);
    }
}
