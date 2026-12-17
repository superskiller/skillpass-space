use anyhow::{Result, bail};
use sha2::{Digest, Sha256};

use crate::models::{
    EnvelopeDto, EnvelopeStatus, LegalCapacity, ProviderKind, SignPassAuditEntry, SignatureLevel,
};

pub const DAP_COMPANY_BLOCK_HU: &str = "A DÁP eAláírás céges és vállalkozói aláírásra nem használható. A Digitális Állampolgárság Program (DÁP) eAláírása a Dáptv. alapján kizárólag magánszemélyként, magáncélú jognyilatkozatokhoz használható. Cégképviseleti, szervezeti vagy egyéni vállalkozói minőségben történő aláíráshoz válassz üzleti bizalmi szolgáltatót (Netlock, Microsec e-Szignó vagy FlintSign) — a másik fél ettől függetlenül továbbra is aláírhat magánszemélyként DÁP-pal.";

pub fn can_transition(from: &EnvelopeStatus, to: &EnvelopeStatus) -> bool {
    if from == to {
        return true;
    }
    match (from, to) {
        (EnvelopeStatus::Draft, EnvelopeStatus::ReadyForReview)
        | (EnvelopeStatus::Draft, EnvelopeStatus::Sent)
        | (EnvelopeStatus::Draft, EnvelopeStatus::Voided)
        | (EnvelopeStatus::ReadyForReview, EnvelopeStatus::Draft)
        | (EnvelopeStatus::ReadyForReview, EnvelopeStatus::Sent)
        | (EnvelopeStatus::ReadyForReview, EnvelopeStatus::Voided)
        | (EnvelopeStatus::Sent, EnvelopeStatus::InProgress)
        | (EnvelopeStatus::Sent, EnvelopeStatus::PartiallySigned)
        | (EnvelopeStatus::Sent, EnvelopeStatus::Completed)
        | (EnvelopeStatus::Sent, EnvelopeStatus::Declined)
        | (EnvelopeStatus::Sent, EnvelopeStatus::Voided)
        | (EnvelopeStatus::Sent, EnvelopeStatus::Expired)
        | (EnvelopeStatus::InProgress, EnvelopeStatus::PartiallySigned)
        | (EnvelopeStatus::InProgress, EnvelopeStatus::Completed)
        | (EnvelopeStatus::InProgress, EnvelopeStatus::Declined)
        | (EnvelopeStatus::InProgress, EnvelopeStatus::Voided)
        | (EnvelopeStatus::InProgress, EnvelopeStatus::Expired)
        | (EnvelopeStatus::PartiallySigned, EnvelopeStatus::Completed)
        | (EnvelopeStatus::PartiallySigned, EnvelopeStatus::Declined)
        | (EnvelopeStatus::PartiallySigned, EnvelopeStatus::Voided)
        | (EnvelopeStatus::PartiallySigned, EnvelopeStatus::Expired)
        | (EnvelopeStatus::Failed, EnvelopeStatus::Draft)
        | (EnvelopeStatus::Failed, EnvelopeStatus::Sent) => true,
        _ => false,
    }
}

pub fn transition_envelope(env: &mut EnvelopeDto, next: EnvelopeStatus, now_ms: u64) -> Result<()> {
    if !can_transition(&env.status, &next) {
        bail!(
            "Érvénytelen SignPass állapotátmenet: '{}' -> '{}'",
            env.status.as_str(),
            next.as_str()
        );
    }
    env.status = next.clone();
    env.updated_at_ms = now_ms;
    if next == EnvelopeStatus::Completed {
        env.completed_at_ms = Some(now_ms);
    }
    Ok(())
}

/// Enforces Hungarian Dáptv. legal constraint: DÁP eAláírás is strictly QES for natural
/// persons acting in a private personal capacity and cannot be selected for company/EV signers.
pub fn validate_signer_provider_legal_capacity(
    provider: &ProviderKind,
    legal_capacity: &LegalCapacity,
) -> Result<()> {
    if *provider == ProviderKind::DapB2c && *legal_capacity == LegalCapacity::Company {
        bail!("{DAP_COMPANY_BLOCK_HU}");
    }
    Ok(())
}

pub fn validate_envelope_ready_to_send(env: &EnvelopeDto) -> Result<()> {
    if env.title.trim().is_empty() {
        bail!("A boríték címe nem lehet üres.");
    }
    if env.signers.is_empty() {
        bail!("Legalább egy címzettet / aláírót meg kell adni küldés előtt.");
    }
    for s in &env.signers {
        if s.name.trim().is_empty() || s.email.trim().is_empty() {
            bail!("Minden szereplőhöz kötelező a név és az e-mail cím megadása.");
        }
        validate_signer_provider_legal_capacity(&env.provider_kind, &s.legal_capacity)?;
    }
    Ok(())
}

/// Computes SHA-256 hex of an opaque signer token (never store raw tokens on disk/DB).
pub fn hash_signer_token_sha256(raw_token: &str) -> String {
    let digest = Sha256::digest(raw_token.as_bytes());
    hex::encode(digest)
}

/// Recomputes aggregate envelope status after a signer signs.
pub fn reconcile_after_signer_signed(
    env: &mut EnvelopeDto,
    signer_id: &str,
    applied_level: SignatureLevel,
    provider_label: &str,
    now_ms: u64,
) -> Result<()> {
    if env.status.is_terminal() {
        bail!("A lezárt vagy visszavont boríték már nem írható alá.");
    }
    let signer_idx = env
        .signers
        .iter()
        .position(|s| s.id == signer_id)
        .ok_or_else(|| anyhow::anyhow!("Ismeretlen aláíró ID: {signer_id}"))?;

    if env.sequential_order {
        let my_order = env.signers[signer_idx].signing_order;
        let blocked_by_prior = env.signers.iter().any(|other| {
            other.id != signer_id
                && matches!(
                    other.role,
                    crate::models::SignerRole::Signer
                        | crate::models::SignerRole::Approver
                        | crate::models::SignerRole::Witness
                )
                && other.signing_order < my_order
                && other.status != "signed"
        });
        if blocked_by_prior {
            bail!("Szekvenciális aláírási lánc: egy korábbi aláíró még nem véglegesítette az aláírását.");
        }
    }

    {
        let signer = &mut env.signers[signer_idx];
        signer.status = "signed".to_string();
        signer.signed_at_ms = Some(now_ms);
        signer.signature_level_applied = Some(applied_level);
        signer.provider_used = Some(provider_label.to_string());
    }

    let action_signers_done = env
        .signers
        .iter()
        .filter(|s| {
            !matches!(
                s.role,
                crate::models::SignerRole::Preparer | crate::models::SignerRole::Observer
            )
        })
        .all(|s| s.status == "signed");

    if action_signers_done {
        transition_envelope(env, EnvelopeStatus::Completed, now_ms)?;
    } else {
        let next = if env.status == EnvelopeStatus::Draft || env.status == EnvelopeStatus::ReadyForReview {
            // Allow direct local signing from Draft -> Completed or PartiallySigned seamlessly
            env.status = EnvelopeStatus::Sent;
            EnvelopeStatus::PartiallySigned
        } else {
            EnvelopeStatus::PartiallySigned
        };
        transition_envelope(env, next, now_ms)?;
    }
    Ok(())
}

/// Appends a tamper-evident BLAKE3 hash-chained audit entry to the SignPass ledger.
pub fn append_audit_chain(
    chain: &mut Vec<SignPassAuditEntry>,
    envelope_id: &str,
    actor: &str,
    action: &str,
    details: &str,
    doc_sha256: &str,
    now_ms: u64,
) -> SignPassAuditEntry {
    let prev_hash = chain
        .last()
        .map(|e| e.entry_hash.clone())
        .unwrap_or_else(|| "GENESIS".to_string());
    let id = format!("siglog_{}", uuid::Uuid::new_v4());
    let payload = format!("{id}|{envelope_id}|{actor}|{action}|{details}|{doc_sha256}|{prev_hash}|{now_ms}");
    let entry_hash = blake3::hash(payload.as_bytes()).to_hex().to_string();
    let entry = SignPassAuditEntry {
        id,
        envelope_id: envelope_id.to_string(),
        actor: actor.to_string(),
        action: action.to_string(),
        details: details.to_string(),
        doc_sha256: doc_sha256.to_string(),
        prev_hash,
        entry_hash,
        created_at_ms: now_ms,
    };
    chain.push(entry.clone());
    if chain.len() > 2000 {
        let drain = chain.len() - 2000;
        chain.drain(0..drain);
    }
    entry
}

pub fn verify_audit_chain(chain: &[SignPassAuditEntry]) -> bool {
    let mut expected_prev = "GENESIS".to_string();
    for item in chain {
        if item.prev_hash != expected_prev {
            return false;
        }
        let payload = format!(
            "{}|{}|{}|{}|{}|{}|{}|{}",
            item.id,
            item.envelope_id,
            item.actor,
            item.action,
            item.details,
            item.doc_sha256,
            item.prev_hash,
            item.created_at_ms
        );
        let actual = blake3::hash(payload.as_bytes()).to_hex().to_string();
        if actual != item.entry_hash {
            return false;
        }
        expected_prev = item.entry_hash.clone();
    }
    true
}
