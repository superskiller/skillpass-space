//! Post-Quantum Encrypted P2P File Transfer Tunnel (`SP-PQT1`).
//!
//! Combines an ephemeral hybrid **NIST FIPS 203 `ML-KEM-768` + RFC 7748 `X25519`** handshake
//! with domain-separated **`BLAKE3`** key derivation, deterministic epoch key ratcheting
//! every 1 GiB, and per-block **`ChaCha20-Poly1305`** AEAD encryption with bound AAD.
//! Also provides adaptive compression (skipping already-compressed media/archives).

use std::io::{Read, Write};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result, bail};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use curve25519_dalek::constants::X25519_BASEPOINT;
use curve25519_dalek::montgomery::MontgomeryPoint;
use fips203::ml_kem_768::{self, CT_LEN, CipherText, DecapsKey, EK_LEN, EncapsKey, KG};
use fips203::traits::{Decaps, Encaps, KeyGen, SerDes};
use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const PQ_TUNNEL_ALG: &str = "SP-PQT1:ML-KEM-768+X25519+ChaCha20-Poly1305";
pub const PQ_REKEY_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB deterministic key ratchet
pub const PQ_SESSION_TTL_MS: u64 = 30 * 60 * 1000; // 30 minutes
const MAX_DECOMPRESSED_BLOCK_BYTES: usize = 16 * 1024 * 1024;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PqTunnelServerHello {
    pub session_id: String,
    pub alg: String,
    pub mlkem768_ek_hex: String,
    pub x25519_pk_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PqTunnelClientFinish {
    pub session_id: String,
    pub mlkem768_ct_hex: String,
    pub x25519_pk_hex: String,
}

pub struct PqTunnelPendingServer {
    pub session_id: String,
    pub caller_node_id: String,
    pub created_at_ms: u64,
    mlkem_dk: DecapsKey,
    x25519_sk: Zeroizing<[u8; 32]>,
    mlkem_ek_bytes: Vec<u8>,
    x25519_pk: [u8; 32],
}

#[derive(Clone)]
pub struct PqTunnelSession {
    pub session_id: String,
    pub alg: String,
    pub caller_node_id: String,
    pub target_node_id: String,
    pub created_at_ms: u64,
    pub last_used_ms: u64,
    pub bytes_transferred: u64,
    base_key: Zeroizing<[u8; 32]>,
}

impl PqTunnelSession {
    pub fn is_expired(&self, now: u64) -> bool {
        now.saturating_sub(self.last_used_ms) > PQ_SESSION_TTL_MS
    }

    pub fn current_epoch(&self) -> u32 {
        (self.bytes_transferred / PQ_REKEY_BYTES) as u32
    }
}

fn is_low_order_x25519(pk: &[u8; 32]) -> bool {
    const LOW_ORDER: &[[u8; 32]] = &[
        [0u8; 32],
        [
            1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            0, 0, 0,
        ],
    ];
    LOW_ORDER.iter().any(|p| p == pk)
}

fn derive_session_key(
    session_id: &str,
    caller_node_id: &str,
    target_node_id: &str,
    pq_ssk: &[u8; fips203::SSK_LEN],
    ecdh_ss: &[u8; 32],
    ek_bytes: &[u8],
    ct_bytes: &[u8],
    server_x25519_pk: &[u8; 32],
    client_x25519_pk: &[u8; 32],
) -> Zeroizing<[u8; 32]> {
    let mut h = blake3::Hasher::new();
    h.update(b"skillpass-pq-tunnel/v1/session-key|");
    h.update(PQ_TUNNEL_ALG.as_bytes());
    h.update(b"|");
    h.update(session_id.as_bytes());
    h.update(b"|");
    h.update(caller_node_id.as_bytes());
    h.update(b"|");
    h.update(target_node_id.as_bytes());
    h.update(b"|");
    h.update(pq_ssk);
    h.update(ecdh_ss);
    h.update(ek_bytes);
    h.update(ct_bytes);
    h.update(server_x25519_pk);
    h.update(client_x25519_pk);
    Zeroizing::new(*h.finalize().as_bytes())
}

pub fn derive_epoch_key(base_key: &[u8; 32], epoch: u32) -> Zeroizing<[u8; 32]> {
    let mut h = blake3::Hasher::new_keyed(base_key);
    h.update(b"sp-pqt1/epoch/");
    h.update(&epoch.to_be_bytes());
    Zeroizing::new(*h.finalize().as_bytes())
}

pub fn server_init_handshake(
    session_id: String,
    caller_node_id: String,
) -> Result<(PqTunnelPendingServer, PqTunnelServerHello)> {
    let mut d = Zeroizing::new([0u8; 32]);
    let mut z = Zeroizing::new([0u8; 32]);
    let mut x_sk = Zeroizing::new([0u8; 32]);
    rand::rng().fill_bytes(&mut *d);
    rand::rng().fill_bytes(&mut *z);
    rand::rng().fill_bytes(&mut *x_sk);

    let (mlkem_ek, mlkem_dk) = KG::keygen_from_seed(*d, *z);
    let mlkem_ek_bytes = mlkem_ek.into_bytes().to_vec();
    let x25519_pk = X25519_BASEPOINT.mul_clamped(*x_sk).to_bytes();

    let hello = PqTunnelServerHello {
        session_id: session_id.clone(),
        alg: PQ_TUNNEL_ALG.to_string(),
        mlkem768_ek_hex: hex::encode(&mlkem_ek_bytes),
        x25519_pk_hex: hex::encode(x25519_pk),
    };
    let pending = PqTunnelPendingServer {
        session_id,
        caller_node_id,
        created_at_ms: now_ms(),
        mlkem_dk,
        x25519_sk: x_sk,
        mlkem_ek_bytes,
        x25519_pk,
    };
    Ok((pending, hello))
}

pub fn client_finish_handshake(
    hello: &PqTunnelServerHello,
    caller_node_id: &str,
    target_node_id: &str,
) -> Result<(PqTunnelSession, PqTunnelClientFinish)> {
    if hello.alg != PQ_TUNNEL_ALG {
        bail!("Unsupported PQ tunnel algorithm: {}", hello.alg);
    }
    let ek_vec = hex::decode(&hello.mlkem768_ek_hex).context("Invalid ML-KEM-768 ek hex")?;
    let ek_arr: [u8; EK_LEN] = ek_vec
        .clone()
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid ML-KEM-768 ek length"))?;
    let ek = EncapsKey::try_from_bytes(ek_arr)
        .map_err(|_| anyhow::anyhow!("Invalid ML-KEM-768 encapsulation key"))?;

    let srv_pk_vec = hex::decode(&hello.x25519_pk_hex).context("Invalid server X25519 pk hex")?;
    let srv_pk: [u8; 32] = srv_pk_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid server X25519 pk length"))?;
    if is_low_order_x25519(&srv_pk) {
        bail!("Rejected low-order server X25519 public key");
    }

    let (pq_ssk, ct) = ek
        .try_encaps()
        .map_err(|_| anyhow::anyhow!("ML-KEM-768 encapsulation failed"))?;
    let pq_ssk_bytes: [u8; fips203::SSK_LEN] = pq_ssk.into_bytes();
    let ct_bytes: [u8; CT_LEN] = ct.into_bytes();

    let mut cli_sk = Zeroizing::new([0u8; 32]);
    rand::rng().fill_bytes(&mut *cli_sk);
    let cli_pk = X25519_BASEPOINT.mul_clamped(*cli_sk).to_bytes();
    let ecdh_ss = Zeroizing::new(MontgomeryPoint(srv_pk).mul_clamped(*cli_sk).to_bytes());
    if ecdh_ss.iter().all(|&b| b == 0) {
        bail!("Rejected degenerate X25519 shared secret");
    }

    let base_key = derive_session_key(
        &hello.session_id,
        caller_node_id,
        target_node_id,
        &pq_ssk_bytes,
        &ecdh_ss,
        &ek_vec,
        &ct_bytes,
        &srv_pk,
        &cli_pk,
    );
    let ts = now_ms();
    let session = PqTunnelSession {
        session_id: hello.session_id.clone(),
        alg: PQ_TUNNEL_ALG.to_string(),
        caller_node_id: caller_node_id.to_string(),
        target_node_id: target_node_id.to_string(),
        created_at_ms: ts,
        last_used_ms: ts,
        bytes_transferred: 0,
        base_key,
    };
    let finish = PqTunnelClientFinish {
        session_id: hello.session_id.clone(),
        mlkem768_ct_hex: hex::encode(ct_bytes),
        x25519_pk_hex: hex::encode(cli_pk),
    };
    Ok((session, finish))
}

pub fn server_complete_handshake(
    pending: PqTunnelPendingServer,
    finish: &PqTunnelClientFinish,
    target_node_id: &str,
) -> Result<PqTunnelSession> {
    if pending.session_id != finish.session_id {
        bail!("PQ tunnel session ID mismatch");
    }
    let ct_vec = hex::decode(&finish.mlkem768_ct_hex).context("Invalid ML-KEM-768 ct hex")?;
    let ct_arr: [u8; CT_LEN] = ct_vec
        .clone()
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid ML-KEM-768 ct length"))?;
    let ct = CipherText::try_from_bytes(ct_arr)
        .map_err(|_| anyhow::anyhow!("Invalid ML-KEM-768 ciphertext"))?;

    let cli_pk_vec = hex::decode(&finish.x25519_pk_hex).context("Invalid client X25519 pk hex")?;
    let cli_pk: [u8; 32] = cli_pk_vec
        .try_into()
        .map_err(|_| anyhow::anyhow!("Invalid client X25519 pk length"))?;
    if is_low_order_x25519(&cli_pk) {
        bail!("Rejected low-order client X25519 public key");
    }

    let pq_ssk = pending
        .mlkem_dk
        .try_decaps(&ct)
        .map_err(|_| anyhow::anyhow!("ML-KEM-768 decapsulation failed"))?;
    let pq_ssk_bytes: [u8; fips203::SSK_LEN] = pq_ssk.into_bytes();

    let ecdh_ss = Zeroizing::new(
        MontgomeryPoint(cli_pk)
            .mul_clamped(*pending.x25519_sk)
            .to_bytes(),
    );
    if ecdh_ss.iter().all(|&b| b == 0) {
        bail!("Rejected degenerate X25519 shared secret");
    }

    let base_key = derive_session_key(
        &pending.session_id,
        &pending.caller_node_id,
        target_node_id,
        &pq_ssk_bytes,
        &ecdh_ss,
        &pending.mlkem_ek_bytes,
        &ct_vec,
        &pending.x25519_pk,
        &cli_pk,
    );
    let ts = now_ms();
    Ok(PqTunnelSession {
        session_id: pending.session_id,
        alg: PQ_TUNNEL_ALG.to_string(),
        caller_node_id: pending.caller_node_id,
        target_node_id: target_node_id.to_string(),
        created_at_ms: pending.created_at_ms,
        last_used_ms: ts,
        bytes_transferred: 0,
        base_key,
    })
}

fn build_block_nonce(epoch: u32, counter: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[0..4].copy_from_slice(&epoch.to_be_bytes());
    n[4..12].copy_from_slice(&counter.to_be_bytes());
    n
}

fn build_block_aad(
    session_id: &str,
    path_hash: &str,
    offset: u64,
    uncompressed_len: u32,
    compressed: bool,
    epoch: u32,
    counter: u64,
) -> Vec<u8> {
    let mut aad = Vec::with_capacity(session_id.len() + path_hash.len() + 48);
    aad.extend_from_slice(b"SP-PQT1|");
    aad.extend_from_slice(session_id.as_bytes());
    aad.push(b'|');
    aad.extend_from_slice(path_hash.as_bytes());
    aad.push(b'|');
    aad.extend_from_slice(&offset.to_be_bytes());
    aad.extend_from_slice(&uncompressed_len.to_be_bytes());
    aad.push(if compressed { 1 } else { 0 });
    aad.extend_from_slice(&epoch.to_be_bytes());
    aad.extend_from_slice(&counter.to_be_bytes());
    aad
}

pub fn seal_tunnel_block(
    session: &PqTunnelSession,
    path_hash: &str,
    offset: u64,
    uncompressed_len: u32,
    compressed: bool,
    epoch: u32,
    counter: u64,
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    let ekey = derive_epoch_key(&session.base_key, epoch);
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*ekey));
    let nonce_bytes = build_block_nonce(epoch, counter);
    let aad = build_block_aad(
        &session.session_id,
        path_hash,
        offset,
        uncompressed_len,
        compressed,
        epoch,
        counter,
    );
    cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| anyhow::anyhow!("SP-PQT1 ChaCha20-Poly1305 encrypt failed"))
}

pub fn open_tunnel_block(
    session: &PqTunnelSession,
    path_hash: &str,
    offset: u64,
    uncompressed_len: u32,
    compressed: bool,
    epoch: u32,
    counter: u64,
    ciphertext: &[u8],
) -> Result<Vec<u8>> {
    let ekey = derive_epoch_key(&session.base_key, epoch);
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&*ekey));
    let nonce_bytes = build_block_nonce(epoch, counter);
    let aad = build_block_aad(
        &session.session_id,
        path_hash,
        offset,
        uncompressed_len,
        compressed,
        epoch,
        counter,
    );
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| anyhow::anyhow!("SP-PQT1 authentication failed (tampered block or wrong key/AAD)"))
}

pub fn should_compress_filename(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let Some((_, ext)) = lower.rsplit_once('.') else {
        return true;
    };
    !matches!(
        ext,
        "mp4"
            | "mov"
            | "mkv"
            | "avi"
            | "m4v"
            | "webm"
            | "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "gif"
            | "heic"
            | "avif"
            | "zip"
            | "gz"
            | "tgz"
            | "bz2"
            | "xz"
            | "zst"
            | "7z"
            | "rar"
            | "dmg"
            | "apk"
            | "aab"
            | "mp3"
            | "aac"
            | "m4a"
            | "flac"
            | "ogg"
            | "opus"
            | "woff2"
            | "pdf"
    )
}

pub fn compress_block_adaptive(path: &str, raw: &[u8]) -> (Vec<u8>, bool) {
    if raw.len() < 128 || !should_compress_filename(path) {
        return (raw.to_vec(), false);
    }
    let mut enc = DeflateEncoder::new(Vec::new(), Compression::fast());
    if enc.write_all(raw).is_err() {
        return (raw.to_vec(), false);
    }
    let Ok(out) = enc.finish() else {
        return (raw.to_vec(), false);
    };
    if out.len() + 16 < raw.len() {
        (out, true)
    } else {
        (raw.to_vec(), false)
    }
}

pub fn decompress_block_adaptive(
    data: &[u8],
    compressed: bool,
    expected_len: usize,
) -> Result<Vec<u8>> {
    if !compressed {
        return Ok(data.to_vec());
    }
    let cap = expected_len.clamp(1, MAX_DECOMPRESSED_BLOCK_BYTES) as u64;
    let dec = DeflateDecoder::new(data);
    let mut limited = dec.take(cap + 1);
    let mut out = Vec::with_capacity(expected_len.min(MAX_DECOMPRESSED_BLOCK_BYTES));
    limited
        .read_to_end(&mut out)
        .context("SP-PQT1 deflate decompress failed")?;
    if out.len() as u64 > cap {
        bail!("SP-PQT1 decompressed block exceeded expected length cap");
    }
    Ok(out)
}

pub fn _sanity_mlkem_key_sizes() -> (usize, usize, usize) {
    (EK_LEN, CT_LEN, ml_kem_768::DK_LEN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pq_tunnel_handshake_seal_open_and_tamper_rejection() {
        let (pending, hello) =
            server_init_handshake("sess_001".into(), "node_caller".into()).unwrap();
        let (cli_sess, finish) =
            client_finish_handshake(&hello, "node_caller", "node_target").unwrap();
        let srv_sess = server_complete_handshake(pending, &finish, "node_target").unwrap();

        assert_eq!(*cli_sess.base_key, *srv_sess.base_key);
        assert_eq!(cli_sess.alg, PQ_TUNNEL_ALG);

        let plaintext = b"SkillPass post-quantum block payload test!".repeat(20);
        let (comp, was_comp) = compress_block_adaptive("notes.txt", &plaintext);
        assert!(was_comp && comp.len() < plaintext.len());

        let ct = seal_tunnel_block(&cli_sess, "phash123", 0, plaintext.len() as u32, was_comp, 0, 1, &comp)
            .unwrap();
        let opened =
            open_tunnel_block(&srv_sess, "phash123", 0, plaintext.len() as u32, was_comp, 0, 1, &ct)
                .unwrap();
        let restored = decompress_block_adaptive(&opened, was_comp, plaintext.len()).unwrap();
        assert_eq!(restored, plaintext);

        // Tampered ciphertext must fail authentication
        let mut bad_ct = ct.clone();
        bad_ct[0] ^= 0xFF;
        assert!(
            open_tunnel_block(&srv_sess, "phash123", 0, plaintext.len() as u32, was_comp, 0, 1, &bad_ct)
                .is_err()
        );

        // Wrong AAD (offset/path_hash/epoch) must fail authentication
        assert!(
            open_tunnel_block(&srv_sess, "wrong_path", 0, plaintext.len() as u32, was_comp, 0, 1, &ct)
                .is_err()
        );
        assert!(
            open_tunnel_block(&srv_sess, "phash123", 4096, plaintext.len() as u32, was_comp, 0, 1, &ct)
                .is_err()
        );
        assert!(
            open_tunnel_block(&srv_sess, "phash123", 0, plaintext.len() as u32, was_comp, 1, 1, &ct)
                .is_err()
        );
    }

    #[test]
    fn test_epoch_key_ratchet_and_adaptive_compression() {
        let base = [7u8; 32];
        assert_ne!(*derive_epoch_key(&base, 0), *derive_epoch_key(&base, 1));
        assert!(!should_compress_filename("movie.MP4"));
        assert!(!should_compress_filename("photo.jpg"));
        assert!(!should_compress_filename("archive.zip"));
        assert!(should_compress_filename("project.rs"));
        let raw = vec![0x42u8; 1024];
        let (out, was_comp) = compress_block_adaptive("video.mp4", &raw);
        assert!(!was_comp);
        assert_eq!(out, raw);
    }
}
