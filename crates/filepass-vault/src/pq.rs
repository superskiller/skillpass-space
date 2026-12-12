//! NIST FIPS 203 Hybrid Post-Quantum Cryptography (`filepass-vault::pq`).
//!
//! Combines:
//! - **NIST FIPS 203 `ML-KEM-768`** (lattice post-quantum key encapsulation, IND-CCA2)
//! - **RFC 7748 `X25519`** (classical ECDH key exchange with low-order point rejection)
//! - **`BLAKE3`** domain-separated transcript KDF
//! - **`ChaCha20-Poly1305`** AEAD with Authenticated Associated Data (AAD)
//!
//! Security property: recovering encapsulated keys or breaking ciphertext confidentiality
//! requires breaking **both** ML-KEM-768 (quantum-resistant) and X25519.

use anyhow::{Context, Result, bail};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use curve25519_dalek::{constants::X25519_BASEPOINT, montgomery::MontgomeryPoint};
use fips203::ml_kem_768::{
    self, CT_LEN, CipherText, DK_LEN, DecapsKey, EK_LEN, EncapsKey, KG,
};
use fips203::traits::{Decaps, Encaps, KeyGen, SerDes};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const PQ_HYBRID_ALG: &str = "mlkem768_x25519_blake3_chacha20";
pub const VAULT_CONTAINER_MAGIC: &[u8; 8] = b"SPPQV1\0\0";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HybridPqPublicKeyDto {
    pub alg: String,
    pub key_id: String,
    pub mlkem768_ek_hex: String,
    pub x25519_pk_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HybridPqEnvelope {
    pub version: u8,
    pub alg: String,
    pub key_id: String,
    pub aad: String,
    pub mlkem768_ct_hex: String,
    pub x25519_epk_hex: String,
    pub nonce_hex: String,
    pub ciphertext_hex: String,
    pub payload_commitment_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultContainerMetaDto {
    pub id: String,
    pub label: String,
    pub original_name: String,
    pub original_path: String,
    pub original_size: u64,
    pub original_blake3: String,
    pub container_path: String,
    pub container_size: u64,
    pub pq_alg: String,
    pub pq_key_id: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultContainerOpenDto {
    pub id: String,
    pub dest_path: String,
    pub bytes_written: u64,
    pub blake3_verified: bool,
    pub blake3: String,
}

pub struct HybridPqKeypair {
    pub mlkem_ek: EncapsKey,
    pub mlkem_dk: DecapsKey,
    pub x25519_sk: Zeroizing<[u8; 32]>,
    pub x25519_pk: [u8; 32],
    pub key_id: String,
}

impl HybridPqKeypair {
    /// Deterministically derives an `ML-KEM-768` + `X25519` hybrid keypair from a 32-byte Vault DEK.
    pub fn derive_from_seed(seed: &[u8; 32]) -> Self {
        let d = Zeroizing::new(blake3::derive_key("skillpass-pq/v1/mlkem768-seed-d", seed));
        let z = Zeroizing::new(blake3::derive_key("skillpass-pq/v1/mlkem768-seed-z", seed));
        let (mlkem_ek, mlkem_dk) = KG::keygen_from_seed(*d, *z);

        let x25519_sk = Zeroizing::new(blake3::derive_key("skillpass-pq/v1/x25519-sk", seed));
        let x25519_pk = X25519_BASEPOINT.mul_clamped(*x25519_sk).to_bytes();

        let ek_bytes = mlkem_ek.clone().into_bytes();
        let mut h = blake3::Hasher::new();
        h.update(b"skillpass-pq/v1/key-id|");
        h.update(&ek_bytes);
        h.update(&x25519_pk);
        let key_id = format!("sppq_{}", &h.finalize().to_hex()[..16]);

        Self {
            mlkem_ek,
            mlkem_dk,
            x25519_sk,
            x25519_pk,
            key_id,
        }
    }

    pub fn public_dto(&self) -> HybridPqPublicKeyDto {
        let ek_bytes = self.mlkem_ek.clone().into_bytes();
        HybridPqPublicKeyDto {
            alg: PQ_HYBRID_ALG.to_string(),
            key_id: self.key_id.clone(),
            mlkem768_ek_hex: hex::encode(ek_bytes),
            x25519_pk_hex: hex::encode(self.x25519_pk),
        }
    }

    pub fn from_raw_x25519_and_dk(dk_bytes: &[u8; DK_LEN], x25519_sk: [u8; 32]) -> Result<Self> {
        let mlkem_dk = DecapsKey::try_from_bytes(*dk_bytes)
            .map_err(|e| anyhow::anyhow!("Invalid ML-KEM-768 decapsulation key: {e}"))?;
        let ek_start = DK_LEN - EK_LEN - 64;
        let ek_arr: [u8; EK_LEN] = dk_bytes[ek_start..ek_start + EK_LEN]
            .try_into()
            .map_err(|_| anyhow::anyhow!("Invalid embedded ML-KEM-768 encaps key slice"))?;
        let mlkem_ek = EncapsKey::try_from_bytes(ek_arr)
            .map_err(|e| anyhow::anyhow!("Invalid embedded ML-KEM-768 encaps key: {e}"))?;
        let ek_bytes = mlkem_ek.clone().into_bytes();
        let x25519_sk = Zeroizing::new(x25519_sk);
        let x25519_pk = X25519_BASEPOINT.mul_clamped(*x25519_sk).to_bytes();
        let mut h = blake3::Hasher::new();
        h.update(b"skillpass-pq/v1/key-id|");
        h.update(&ek_bytes);
        h.update(&x25519_pk);
        let key_id = format!("sppq_{}", &h.finalize().to_hex()[..16]);
        Ok(Self {
            mlkem_ek,
            mlkem_dk,
            x25519_sk,
            x25519_pk,
            key_id,
        })
    }
}

fn derive_hybrid_symmetric_key(
    pq_ssk: &[u8; fips203::SSK_LEN],
    ecdh_ssk: &[u8; 32],
    pq_ct: &[u8; CT_LEN],
    epk: &[u8; 32],
    ek: &[u8; EK_LEN],
    recipient_x25519_pk: &[u8; 32],
) -> Zeroizing<[u8; 32]> {
    let mut ikm = Zeroizing::new(Vec::with_capacity(
        fips203::SSK_LEN + 32 + CT_LEN + 32 + EK_LEN + 32,
    ));
    ikm.extend_from_slice(pq_ssk);
    ikm.extend_from_slice(ecdh_ssk);
    ikm.extend_from_slice(pq_ct);
    ikm.extend_from_slice(epk);
    ikm.extend_from_slice(ek);
    ikm.extend_from_slice(recipient_x25519_pk);
    Zeroizing::new(blake3::derive_key(
        "skillpass-pq/v1/hybrid-mlkem768-x25519-chacha20",
        &ikm,
    ))
}

/// Seals `plaintext` using hybrid `ML-KEM-768 + X25519` + `ChaCha20-Poly1305` bound to `aad`.
pub fn seal_hybrid_pq_envelope(
    recipient: &HybridPqPublicKeyDto,
    aad: &str,
    plaintext: &[u8],
) -> Result<HybridPqEnvelope> {
    let ek_vec = hex::decode(&recipient.mlkem768_ek_hex).context("Invalid mlkem768_ek_hex")?;
    let ek_arr: [u8; EK_LEN] = ek_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("mlkem768_ek_hex must be {EK_LEN} bytes"))?;
    let ek = EncapsKey::try_from_bytes(ek_arr)
        .map_err(|e| anyhow::anyhow!("Invalid ML-KEM-768 encapsulation key: {e}"))?;

    let pk_vec = hex::decode(&recipient.x25519_pk_hex).context("Invalid x25519_pk_hex")?;
    let recipient_x25519_pk: [u8; 32] = pk_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("x25519_pk_hex must be 32 bytes"))?;

    let (pq_ssk, pq_ct) = ek
        .try_encaps()
        .map_err(|e| anyhow::anyhow!("ML-KEM-768 encapsulation failed: {e}"))?;
    let pq_ssk_bytes: [u8; fips203::SSK_LEN] = pq_ssk.into_bytes();
    let pq_ct_bytes: [u8; CT_LEN] = pq_ct.into_bytes();

    let mut esk = Zeroizing::new([0u8; 32]);
    rand::rng().fill_bytes(&mut *esk);
    let epk = X25519_BASEPOINT.mul_clamped(*esk).to_bytes();
    let ecdh_ssk = Zeroizing::new(MontgomeryPoint(recipient_x25519_pk).mul_clamped(*esk).to_bytes());
    if *ecdh_ssk == [0u8; 32] {
        bail!("Invalid X25519 recipient public key (low-order point rejected)");
    }

    let sym_key = derive_hybrid_symmetric_key(
        &pq_ssk_bytes,
        &ecdh_ssk,
        &pq_ct_bytes,
        &epk,
        &ek_arr,
        &recipient_x25519_pk,
    );

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*sym_key));
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("Hybrid PQ AEAD encryption failed"))?;
    let commitment = blake3::hash(&ciphertext).to_hex().to_string();

    Ok(HybridPqEnvelope {
        version: 2,
        alg: PQ_HYBRID_ALG.to_string(),
        key_id: recipient.key_id.clone(),
        aad: aad.to_string(),
        mlkem768_ct_hex: hex::encode(pq_ct_bytes),
        x25519_epk_hex: hex::encode(epk),
        nonce_hex: hex::encode(nonce_bytes),
        ciphertext_hex: hex::encode(&ciphertext),
        payload_commitment_hex: commitment,
    })
}

/// Decapsulates and verifies a hybrid `ML-KEM-768 + X25519` envelope.
pub fn open_hybrid_pq_envelope(
    kp: &HybridPqKeypair,
    expected_aad: &str,
    env: &HybridPqEnvelope,
) -> Result<Vec<u8>> {
    if env.version != 2 {
        bail!("Unsupported hybrid PQ envelope version: {}", env.version);
    }
    if env.alg != PQ_HYBRID_ALG {
        bail!("Unsupported hybrid PQ algorithm: {}", env.alg);
    }
    if env.aad != expected_aad {
        bail!("Hybrid PQ envelope AAD mismatch");
    }

    let ct_vec = hex::decode(&env.mlkem768_ct_hex).context("Invalid mlkem768_ct_hex")?;
    let ct_arr: [u8; CT_LEN] = ct_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("mlkem768_ct_hex must be {CT_LEN} bytes"))?;
    let pq_ct = CipherText::try_from_bytes(ct_arr)
        .map_err(|e| anyhow::anyhow!("Invalid ML-KEM-768 ciphertext: {e}"))?;
    let pq_ssk = kp
        .mlkem_dk
        .try_decaps(&pq_ct)
        .map_err(|e| anyhow::anyhow!("ML-KEM-768 decapsulation failed: {e}"))?;
    let pq_ssk_bytes: [u8; fips203::SSK_LEN] = pq_ssk.into_bytes();

    let epk_vec = hex::decode(&env.x25519_epk_hex).context("Invalid x25519_epk_hex")?;
    let epk: [u8; 32] = epk_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("x25519_epk_hex must be 32 bytes"))?;
    let ecdh_ssk = Zeroizing::new(MontgomeryPoint(epk).mul_clamped(*kp.x25519_sk).to_bytes());
    if *ecdh_ssk == [0u8; 32] {
        bail!("Invalid X25519 ephemeral public key (low-order point rejected)");
    }

    let ek_arr = kp.mlkem_ek.clone().into_bytes();
    let sym_key = derive_hybrid_symmetric_key(
        &pq_ssk_bytes,
        &ecdh_ssk,
        &ct_arr,
        &epk,
        &ek_arr,
        &kp.x25519_pk,
    );

    let nonce_vec = hex::decode(&env.nonce_hex).context("Invalid nonce_hex")?;
    if nonce_vec.len() != 12 {
        bail!("nonce_hex must be 12 bytes");
    }
    let ct_payload = hex::decode(&env.ciphertext_hex).context("Invalid ciphertext_hex")?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*sym_key));
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_vec),
            Payload {
                msg: ct_payload.as_slice(),
                aad: expected_aad.as_bytes(),
            },
        )
        .map_err(|_| anyhow::anyhow!("Hybrid ML-KEM-768 + X25519 AEAD verification failed"))
}

/// Seals raw file bytes into a self-contained binary `.spvault` container (`SPPQV1\0\0`).
pub fn encode_vault_container_blob(
    kp: &HybridPqKeypair,
    aad: &str,
    plaintext: &[u8],
) -> Result<(Vec<u8>, HybridPqEnvelope)> {
    let pub_dto = kp.public_dto();
    let env = seal_hybrid_pq_envelope(&pub_dto, aad, plaintext)?;
    let env_json = serde_json::to_vec(&env)?;
    let len_u32 = u32::try_from(env_json.len()).context("Container envelope too large")?;
    let mut out = Vec::with_capacity(VAULT_CONTAINER_MAGIC.len() + 4 + env_json.len());
    out.extend_from_slice(VAULT_CONTAINER_MAGIC);
    out.extend_from_slice(&len_u32.to_le_bytes());
    out.extend_from_slice(&env_json);
    Ok((out, env))
}

/// Decodes and verifies a binary `.spvault` container (`SPPQV1\0\0`).
pub fn decode_vault_container_blob(
    kp: &HybridPqKeypair,
    expected_aad: &str,
    blob: &[u8],
) -> Result<Vec<u8>> {
    if blob.len() < VAULT_CONTAINER_MAGIC.len() + 4 || !blob.starts_with(VAULT_CONTAINER_MAGIC) {
        bail!("Invalid encrypted vault container header (expected SPPQV1)");
    }
    let len_bytes: [u8; 4] = blob[VAULT_CONTAINER_MAGIC.len()..VAULT_CONTAINER_MAGIC.len() + 4]
        .try_into()
        .unwrap();
    let json_len = u32::from_le_bytes(len_bytes) as usize;
    let start = VAULT_CONTAINER_MAGIC.len() + 4;
    let end = start + json_len;
    if end > blob.len() {
        bail!("Truncated encrypted vault container payload");
    }
    let env: HybridPqEnvelope =
        serde_json::from_slice(&blob[start..end]).context("Corrupt vault container JSON envelope")?;
    open_hybrid_pq_envelope(kp, expected_aad, &env)
}

#[allow(dead_code)]
fn _fips203_dk_len_sanity() -> usize {
    ml_kem_768::DK_LEN
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hybrid_mlkem768_x25519_envelope_roundtrip_and_tamper_resistance() {
        let seed_a = [0x11u8; 32];
        let seed_b = [0x22u8; 32];
        let kp_a = HybridPqKeypair::derive_from_seed(&seed_a);
        let kp_b = HybridPqKeypair::derive_from_seed(&seed_b);
        let pub_a = kp_a.public_dto();

        assert_eq!(pub_a.alg, PQ_HYBRID_ALG);
        assert!(pub_a.key_id.starts_with("sppq_"));
        assert_eq!(pub_a.mlkem768_ek_hex.len(), EK_LEN * 2);
        assert_eq!(pub_a.x25519_pk_hex.len(), 64);

        let aad = "skillpass-pq/v1/test:shard0";
        let secret = b"Strict EU GDPR & Post-Quantum protected corporate asset";
        let env = seal_hybrid_pq_envelope(&pub_a, aad, secret).unwrap();
        assert_eq!(env.mlkem768_ct_hex.len(), CT_LEN * 2);

        // 1. Valid decrypt succeeds
        let opened = open_hybrid_pq_envelope(&kp_a, aad, &env).unwrap();
        assert_eq!(opened, secret);

        // 2. Wrong keypair fails
        assert!(open_hybrid_pq_envelope(&kp_b, aad, &env).is_err());

        // 3. Wrong AAD fails
        assert!(open_hybrid_pq_envelope(&kp_a, "wrong-aad", &env).is_err());

        // 4. Tampered ML-KEM-768 ciphertext triggers implicit rejection + AEAD failure
        let mut bad_kem = env.clone();
        let mut ct_raw = hex::decode(&bad_kem.mlkem768_ct_hex).unwrap();
        ct_raw[0] ^= 0xFF;
        bad_kem.mlkem768_ct_hex = hex::encode(ct_raw);
        assert!(open_hybrid_pq_envelope(&kp_a, aad, &bad_kem).is_err());

        // 5. Tampered AEAD ciphertext fails
        let mut bad_aead = env.clone();
        let mut body_raw = hex::decode(&bad_aead.ciphertext_hex).unwrap();
        body_raw[0] ^= 0x01;
        bad_aead.ciphertext_hex = hex::encode(body_raw);
        assert!(open_hybrid_pq_envelope(&kp_a, aad, &bad_aead).is_err());

        // 6. Binary container blob encode/decode
        let (blob, _) = encode_vault_container_blob(&kp_a, "container:doc.pdf", secret).unwrap();
        assert!(blob.starts_with(VAULT_CONTAINER_MAGIC));
        assert_eq!(
            decode_vault_container_blob(&kp_a, "container:doc.pdf", &blob).unwrap(),
            secret
        );
        assert!(decode_vault_container_blob(&kp_b, "container:doc.pdf", &blob).is_err());
    }
}
