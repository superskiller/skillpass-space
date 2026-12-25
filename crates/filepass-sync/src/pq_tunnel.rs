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
use ring::hmac;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const PQ_TUNNEL_ALG: &str = "SP-PQT1:ML-KEM-768+X25519+ChaCha20-Poly1305";
pub const PQ_TUNNEL_V2_ALG: &str = "SP-PQT2:ML-KEM-768+X25519+ChaCha20-Poly1305+LZ4+FastCDC";
pub const PQ_REKEY_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB deterministic key ratchet
pub const PQ_SESSION_TTL_MS: u64 = 30 * 60 * 1000; // 30 minutes
pub const NODE_CERT_TTL_MS: u64 = 24 * 60 * 60 * 1000; // 24 hours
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
    #[serde(default)]
    pub supported_codecs: Vec<String>,
    #[serde(default)]
    pub node_cert_sig: String,
    #[serde(default)]
    pub node_cert_exp_ms: u64,
    #[serde(default)]
    pub node_cert_device: String,
}

/// Signs a SkillPass.ID Node-Cert binding `node_id + device_label + exp_ms`
/// under the shared account secret hash (domain-separated HMAC-SHA256).
pub fn sign_node_cert(
    account_secret_hash: &str,
    node_id: &str,
    device_label: &str,
    exp_ms: u64,
) -> String {
    if account_secret_hash.trim().is_empty() || node_id.trim().is_empty() {
        return String::new();
    }
    let key = hmac::Key::new(hmac::HMAC_SHA256, account_secret_hash.trim().as_bytes());
    let msg = format!("skillpass:node-cert:v2:{}:{}:{}", node_id.trim(), device_label.trim(), exp_ms);
    hex::encode(hmac::sign(&key, msg.as_bytes()).as_ref())
}

/// Verifies a SkillPass.ID Node-Cert signature and checks expiration.
pub fn verify_node_cert(
    account_secret_hash: &str,
    node_id: &str,
    device_label: &str,
    exp_ms: u64,
    sig_hex: &str,
    now: u64,
) -> bool {
    if account_secret_hash.trim().is_empty()
        || node_id.trim().is_empty()
        || sig_hex.trim().is_empty()
        || exp_ms <= now
    {
        return false;
    }
    let Ok(sig_bytes) = hex::decode(sig_hex.trim()) else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, account_secret_hash.trim().as_bytes());
    let msg = format!("skillpass:node-cert:v2:{}:{}:{}", node_id.trim(), device_label.trim(), exp_ms);
    hmac::verify(&key, msg.as_bytes(), &sig_bytes).is_ok()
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
    pub base_key: Zeroizing<[u8; 32]>,
    pub negotiated_codec: String,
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
        supported_codecs: vec!["lz4".to_string(), "deflate".to_string()],
        node_cert_sig: String::new(),
        node_cert_exp_ms: 0,
        node_cert_device: String::new(),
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
    if hello.alg != PQ_TUNNEL_ALG && hello.alg != PQ_TUNNEL_V2_ALG {
        bail!("Unsupported PQ tunnel algorithm: {}", hello.alg);
    }
    let negotiated_codec = if hello.supported_codecs.iter().any(|c| c.eq_ignore_ascii_case("lz4")) {
        "lz4".to_string()
    } else {
        "deflate".to_string()
    };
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
        alg: if negotiated_codec == "lz4" {
            PQ_TUNNEL_V2_ALG.to_string()
        } else {
            PQ_TUNNEL_ALG.to_string()
        },
        caller_node_id: caller_node_id.to_string(),
        target_node_id: target_node_id.to_string(),
        created_at_ms: ts,
        last_used_ms: ts,
        bytes_transferred: 0,
        base_key,
        negotiated_codec,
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
        alg: PQ_TUNNEL_V2_ALG.to_string(),
        caller_node_id: pending.caller_node_id,
        target_node_id: target_node_id.to_string(),
        created_at_ms: pending.created_at_ms,
        last_used_ms: ts,
        bytes_transferred: 0,
        base_key,
        negotiated_codec: "lz4".to_string(),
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

pub fn compress_block_v2(path: &str, raw: &[u8], prefer_lz4: bool) -> (Vec<u8>, bool, &'static str) {
    if raw.len() < 128 || !should_compress_filename(path) {
        return (raw.to_vec(), false, "none");
    }
    if prefer_lz4 {
        let out = lz4_flex::block::compress_prepend_size(raw);
        if out.len() + 16 < raw.len() {
            return (out, true, "lz4");
        }
        return (raw.to_vec(), false, "none");
    }
    let (out, was_comp) = compress_block_adaptive(path, raw);
    if was_comp {
        (out, true, "deflate")
    } else {
        (out, false, "none")
    }
}

pub fn decompress_block_v2(
    data: &[u8],
    compressed: bool,
    codec: &str,
    expected_len: usize,
) -> Result<Vec<u8>> {
    if !compressed || codec.eq_ignore_ascii_case("none") {
        return Ok(data.to_vec());
    }
    if codec.eq_ignore_ascii_case("lz4") {
        if data.len() < 4 {
            bail!("SP-PQT2 lz4 block too short (missing prepended size)");
        }
        let declared = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
        let cap = expected_len.clamp(1, MAX_DECOMPRESSED_BLOCK_BYTES);
        if declared > cap {
            bail!("SP-PQT2 lz4 declared length ({declared}) exceeds expected cap ({cap})");
        }
        let out = lz4_flex::block::decompress_size_prepended(data)
            .map_err(|e| anyhow::anyhow!("SP-PQT2 lz4 decompress failed: {e}"))?;
        if out.len() > cap {
            bail!("SP-PQT2 lz4 decompressed length ({}) exceeded cap ({cap})", out.len());
        }
        return Ok(out);
    }
    decompress_block_adaptive(data, true, expected_len)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FastCdcChunk {
    pub index: u64,
    pub offset: u64,
    pub len: u32,
    pub blake3: String,
}

fn fastcdc_bounds(avg_size: u32) -> (u32, u32, u32) {
    let avg = avg_size.clamp(32 * 1024, 1024 * 1024);
    let min_sz = (avg / 4).max(16 * 1024);
    let max_sz = (avg.saturating_mul(2)).min(2 * 1024 * 1024);
    (min_sz, avg, max_sz)
}

pub fn compute_fastcdc_chunks_bytes(data: &[u8], avg_size: u32) -> Vec<FastCdcChunk> {
    if data.is_empty() {
        return Vec::new();
    }
    let (min_sz, avg, max_sz) = fastcdc_bounds(avg_size);
    let chunker = fastcdc::v2020::FastCDC::new(data, min_sz, avg, max_sz);
    let mut chunks = Vec::new();
    for (i, c) in chunker.enumerate() {
        let slice = &data[c.offset..c.offset + c.length];
        chunks.push(FastCdcChunk {
            index: i as u64,
            offset: c.offset as u64,
            len: c.length as u32,
            blake3: blake3::hash(slice).to_hex().to_string(),
        });
    }
    chunks
}

pub fn compute_fastcdc_file_chunks(
    path: &std::path::Path,
    avg_size: u32,
) -> Result<(Vec<FastCdcChunk>, String, String)> {
    let (min_sz, avg, max_sz) = fastcdc_bounds(avg_size);
    let file = std::fs::File::open(path)
        .with_context(|| format!("Cannot open file for FastCDC scan: {}", path.display()))?;
    let mut full_hasher = blake3::Hasher::new();
    let mut chunks = Vec::new();
    let chunker = fastcdc::v2020::StreamCDC::new(file, min_sz, avg, max_sz);
    for (i, res) in chunker.enumerate() {
        let c = res.context("FastCDC stream chunk error")?;
        full_hasher.update(&c.data);
        chunks.push(FastCdcChunk {
            index: i as u64,
            offset: c.offset,
            len: c.length as u32,
            blake3: blake3::hash(&c.data).to_hex().to_string(),
        });
    }
    let full_hex = full_hasher.finalize().to_hex().to_string();
    let merkle_root = compute_chunk_merkle_root(&chunks);
    Ok((chunks, full_hex, merkle_root))
}

fn merkle_leaf_hash(chunk: &FastCdcChunk) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(&[0x00]);
    h.update(&chunk.offset.to_le_bytes());
    h.update(&chunk.len.to_le_bytes());
    if let Ok(b) = hex::decode(&chunk.blake3) {
        h.update(&b);
    } else {
        h.update(chunk.blake3.as_bytes());
    }
    *h.finalize().as_bytes()
}

fn merkle_internal_hash(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut h = blake3::Hasher::new();
    h.update(&[0x01]);
    h.update(left);
    h.update(right);
    *h.finalize().as_bytes()
}

pub fn compute_chunk_merkle_root(chunks: &[FastCdcChunk]) -> String {
    if chunks.is_empty() {
        return blake3::hash(b"empty").to_hex().to_string();
    }
    let mut level: Vec<[u8; 32]> = chunks.iter().map(merkle_leaf_hash).collect();
    while level.len() > 1 {
        let mut next = Vec::with_capacity(level.len().div_ceil(2));
        for pair in level.chunks(2) {
            let l = &pair[0];
            let r = if pair.len() == 2 { &pair[1] } else { &pair[0] };
            next.push(merkle_internal_hash(l, r));
        }
        level = next;
    }
    hex::encode(level[0])
}

/// Returns sibling hashes paired with `is_right` (true if sibling is on the right side).
pub fn compute_merkle_proof(chunks: &[FastCdcChunk], target_index: usize) -> Option<Vec<(String, bool)>> {
    if target_index >= chunks.len() {
        return None;
    }
    let mut level: Vec<[u8; 32]> = chunks.iter().map(merkle_leaf_hash).collect();
    let mut idx = target_index;
    let mut proof = Vec::new();
    while level.len() > 1 {
        let (sib_idx, sib_is_right) = if idx % 2 == 0 {
            let r = if idx + 1 < level.len() { idx + 1 } else { idx };
            (r, true)
        } else {
            (idx - 1, false)
        };
        proof.push((hex::encode(level[sib_idx]), sib_is_right));
        let mut next = Vec::with_capacity(level.len().div_ceil(2));
        for pair in level.chunks(2) {
            let l = &pair[0];
            let r = if pair.len() == 2 { &pair[1] } else { &pair[0] };
            next.push(merkle_internal_hash(l, r));
        }
        level = next;
        idx /= 2;
    }
    Some(proof)
}

pub fn verify_merkle_proof(
    chunk: &FastCdcChunk,
    proof: &[(String, bool)],
    expected_root: &str,
) -> bool {
    let mut cur = merkle_leaf_hash(chunk);
    for (sib_hex, sib_is_right) in proof {
        let Ok(sib_vec) = hex::decode(sib_hex) else {
            return false;
        };
        let Ok(sib) = <[u8; 32]>::try_from(sib_vec.as_slice()) else {
            return false;
        };
        cur = if *sib_is_right {
            merkle_internal_hash(&cur, &sib)
        } else {
            merkle_internal_hash(&sib, &cur)
        };
    }
    hex::encode(cur).eq_ignore_ascii_case(expected_root.trim())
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
        assert_eq!(cli_sess.alg, PQ_TUNNEL_V2_ALG);
        assert_eq!(cli_sess.negotiated_codec, "lz4");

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

    #[test]
    fn test_sp_pqt2_lz4_roundtrip_and_bomb_rejection() {
        let raw = b"SkillPass SP-PQT2 LZ4 compression benchmark line.\n".repeat(400);
        let (comp, was_comp, codec) = compress_block_v2("report.md", &raw, true);
        assert!(was_comp && codec == "lz4" && comp.len() < raw.len());
        let restored = decompress_block_v2(&comp, true, "lz4", raw.len()).unwrap();
        assert_eq!(restored, raw);

        // Deflate fallback compatibility
        let (d_comp, d_was, d_codec) = compress_block_v2("report.md", &raw, false);
        assert!(d_was && d_codec == "deflate");
        assert_eq!(decompress_block_v2(&d_comp, true, "deflate", raw.len()).unwrap(), raw);

        // Declared size bomb rejection before decompress
        let mut fake = comp.clone();
        fake[..4].copy_from_slice(&(u32::MAX).to_le_bytes());
        assert!(decompress_block_v2(&fake, true, "lz4", raw.len()).is_err());
    }

    #[test]
    fn test_fastcdc_1_byte_insertion_reuses_over_90_percent_chunks() {
        let size = 2 * 1024 * 1024;
        let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut data_a = Vec::with_capacity(size);
        for _ in 0..size {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            data_a.push((state & 0xFF) as u8);
        }
        let mut data_b = Vec::with_capacity(size + 1);
        data_b.push(0xAB);
        data_b.extend_from_slice(&data_a);

        let chunks_a = compute_fastcdc_chunks_bytes(&data_a, 64 * 1024);
        let chunks_b = compute_fastcdc_chunks_bytes(&data_b, 64 * 1024);
        assert!(chunks_a.len() > 8 && chunks_b.len() > 8);

        let hashes_a: std::collections::HashSet<&str> =
            chunks_a.iter().map(|c| c.blake3.as_str()).collect();
        let reused_bytes: u64 = chunks_b
            .iter()
            .filter(|c| hashes_a.contains(c.blake3.as_str()))
            .map(|c| c.len as u64)
            .sum();
        let ratio = reused_bytes as f64 / data_b.len() as f64;
        assert!(ratio > 0.90, "expected >90% FastCDC reuse, got {:.2}%", ratio * 100.0);
    }

    #[test]
    fn test_merkle_proof_verifies_and_rejects_tampered_chunk() {
        let data = vec![0x5Au8; 512 * 1024];
        let chunks = compute_fastcdc_chunks_bytes(&data, 64 * 1024);
        let root = compute_chunk_merkle_root(&chunks);
        let target_idx = chunks.len() / 2;
        let proof = compute_merkle_proof(&chunks, target_idx).unwrap();
        assert!(verify_merkle_proof(&chunks[target_idx], &proof, &root));

        let mut tampered = chunks[target_idx].clone();
        tampered.len += 1;
        assert!(!verify_merkle_proof(&tampered, &proof, &root));
        assert!(!verify_merkle_proof(&chunks[target_idx], &proof, "0000"));
    }

    #[test]
    fn test_node_cert_pinning_sign_verify_and_expiry() {
        let now = now_ms();
        let exp = now + NODE_CERT_TTL_MS;
        let sig = sign_node_cert("acct_secret_abc", "node_1234", "MacBook-Air", exp);
        assert!(!sig.is_empty());
        assert!(verify_node_cert("acct_secret_abc", "node_1234", "MacBook-Air", exp, &sig, now));
        assert!(!verify_node_cert("wrong_secret", "node_1234", "MacBook-Air", exp, &sig, now));
        assert!(!verify_node_cert("acct_secret_abc", "node_9999", "MacBook-Air", exp, &sig, now));
        assert!(!verify_node_cert("acct_secret_abc", "node_1234", "MacBook-Air", exp, &sig, exp + 1));
    }
}
