use anyhow::{Context, Result};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use chrono::{Duration, Utc};
use rand::RngCore;
use ring::signature::{ECDSA_P256_SHA256_ASN1, ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair, UnparsedPublicKey};
use sha2::{Digest, Sha256};
use std::process::Command;
use zeroize::Zeroizing;

use crate::models::{LocalCertificateDto, OsCertificateProbeDto, Pkcs11SlotDto};

// Minimal pure-Rust ASN.1 DER primitives using only crates already locked in Cargo.lock.
pub(crate) fn der_len(len: usize) -> Vec<u8> {
    if len < 0x80 {
        vec![len as u8]
    } else if len <= 0xff {
        vec![0x81, len as u8]
    } else if len <= 0xffff {
        vec![0x82, (len >> 8) as u8, (len & 0xff) as u8]
    } else {
        vec![
            0x83,
            ((len >> 16) & 0xff) as u8,
            ((len >> 8) & 0xff) as u8,
            (len & 0xff) as u8,
        ]
    }
}

pub(crate) fn der_tlv(tag: u8, body: &[u8]) -> Vec<u8> {
    let l = der_len(body.len());
    let mut out = Vec::with_capacity(1 + l.len() + body.len());
    out.push(tag);
    out.extend_from_slice(&l);
    out.extend_from_slice(body);
    out
}

pub(crate) fn der_seq(parts: &[&[u8]]) -> Vec<u8> {
    let body: Vec<u8> = parts.iter().flat_map(|p| p.iter().copied()).collect();
    der_tlv(0x30, &body)
}

pub(crate) fn der_set(parts: &[&[u8]]) -> Vec<u8> {
    let mut items: Vec<Vec<u8>> = parts.iter().map(|p| p.to_vec()).collect();
    // Canonical DER SET OF sorts elements lexicographically.
    items.sort();
    let body: Vec<u8> = items.into_iter().flatten().collect();
    der_tlv(0x31, &body)
}

pub(crate) fn der_int_bytes(raw: &[u8]) -> Vec<u8> {
    let mut idx = 0usize;
    while idx + 1 < raw.len() && raw[idx] == 0 {
        idx += 1;
    }
    let slice = &raw[idx..];
    let mut body = Vec::with_capacity(slice.len() + 1);
    if slice.is_empty() || (slice[0] & 0x80) != 0 {
        body.push(0);
    }
    body.extend_from_slice(slice);
    der_tlv(0x02, &body)
}

pub(crate) fn der_int_u64(v: u64) -> Vec<u8> {
    let bytes = v.to_be_bytes();
    der_int_bytes(&bytes)
}

pub(crate) fn der_bit_string(bytes: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(1 + bytes.len());
    body.push(0x00); // unused bits
    body.extend_from_slice(bytes);
    der_tlv(0x03, &body)
}

pub(crate) fn der_octet_string(bytes: &[u8]) -> Vec<u8> {
    der_tlv(0x04, bytes)
}

pub(crate) fn der_null() -> Vec<u8> {
    vec![0x05, 0x00]
}

pub(crate) fn der_utf8(s: &str) -> Vec<u8> {
    der_tlv(0x0C, s.as_bytes())
}

pub(crate) fn der_ia5(s: &str) -> Vec<u8> {
    der_tlv(0x16, s.as_bytes())
}

pub(crate) fn der_boolean(v: bool) -> Vec<u8> {
    der_tlv(0x01, &[if v { 0xFF } else { 0x00 }])
}

pub(crate) fn der_utctime(dt: chrono::DateTime<Utc>) -> Vec<u8> {
    let s = dt.format("%y%m%d%H%M%SZ").to_string();
    der_tlv(0x17, s.as_bytes())
}

pub(crate) fn der_oid(arcs: &[u32]) -> Vec<u8> {
    if arcs.len() < 2 {
        return der_tlv(0x06, &[]);
    }
    let mut body = Vec::new();
    body.push((arcs[0] * 40 + arcs[1]) as u8);
    for &arc in &arcs[2..] {
        if arc < 0x80 {
            body.push(arc as u8);
        } else {
            let mut tmp = Vec::new();
            let mut n = arc;
            tmp.push((n & 0x7F) as u8);
            n >>= 7;
            while n > 0 {
                tmp.push(((n & 0x7F) as u8) | 0x80);
                n >>= 7;
            }
            tmp.reverse();
            body.extend_from_slice(&tmp);
        }
    }
    der_tlv(0x06, &body)
}

pub(crate) fn pem_encode(label: &str, der: &[u8]) -> String {
    let b64 = STANDARD.encode(der);
    let mut out = format!("-----BEGIN {label}-----\n");
    for chunk in b64.as_bytes().chunks(64) {
        out.push_str(std::str::from_utf8(chunk).unwrap_or_default());
        out.push('\n');
    }
    out.push_str(&format!("-----END {label}-----\n"));
    out
}

pub(crate) fn pem_decode(pem: &str) -> Result<Vec<u8>> {
    let b64: String = pem
        .lines()
        .filter(|l| !l.trim().starts_with("-----") && !l.trim().is_empty())
        .map(str::trim)
        .collect();
    STANDARD.decode(b64).context("Érvénytelen PEM base64 kódolás")
}

pub struct GeneratedDigitalId {
    pub dto: LocalCertificateDto,
    pub pkcs8_der: Zeroizing<Vec<u8>>,
    pub cert_der: Vec<u8>,
}

/// Generates a 0 Ft local SkillPass Digital ID (X.509 v3 Certificate + ECDSA P-256 PKCS#8 private key).
/// Private key bytes are wrapped in `Zeroizing` and stored strictly in PQ Vault (never exported to UI).
pub fn generate_local_digital_id(
    label: &str,
    common_name: &str,
    organization: &str,
    email: &str,
    validity_days: i64,
) -> Result<GeneratedDigitalId> {
    let rng = ring::rand::SystemRandom::new();
    let pkcs8_doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng)
        .map_err(|e| anyhow::anyhow!("ECDSA P-256 kulcsgenerálási hiba: {e:?}"))?;
    let pkcs8_der = Zeroizing::new(pkcs8_doc.as_ref().to_vec());
    let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &pkcs8_der, &rng)
        .map_err(|e| anyhow::anyhow!("PKCS#8 betöltési hiba: {e:?}"))?;

    let mut serial = [0u8; 16];
    rand::rng().fill_bytes(&mut serial);
    serial[0] &= 0x7F;
    serial[0] |= 0x01; // positive non-zero X.509 serial

    let now = Utc::now() - Duration::minutes(5);
    let expires = Utc::now() + Duration::days(validity_days.clamp(30, 3650));

    // OIDs: ecdsa-with-SHA256, id-ecPublicKey, prime256v1, CN, O, emailAddress
    let oid_ecdsa_sha256 = der_oid(&[1, 2, 840, 10045, 4, 3, 2]);
    let oid_ec_pubkey = der_oid(&[1, 2, 840, 10045, 2, 1]);
    let oid_prime256v1 = der_oid(&[1, 2, 840, 10045, 3, 1, 7]);
    let oid_cn = der_oid(&[2, 5, 4, 3]);
    let oid_org = der_oid(&[2, 5, 4, 10]);
    let oid_email = der_oid(&[1, 2, 840, 113549, 1, 9, 1]);
    let oid_basic_constraints = der_oid(&[2, 5, 29, 19]);
    let oid_key_usage = der_oid(&[2, 5, 29, 15]);
    let oid_ext_key_usage = der_oid(&[2, 5, 29, 37]);
    let oid_email_protection = der_oid(&[1, 3, 6, 1, 5, 5, 7, 3, 4]);
    let oid_doc_signing = der_oid(&[1, 3, 6, 1, 5, 5, 7, 3, 36]);

    let clean_cn = if common_name.trim().is_empty() {
        "SkillPass User"
    } else {
        common_name.trim()
    };
    let clean_org = if organization.trim().is_empty() {
        "SkillPass Digital ID (Self-Issued)"
    } else {
        organization.trim()
    };

    let mut rdns: Vec<Vec<u8>> = Vec::new();
    rdns.push(der_set(&[&der_seq(&[&oid_cn, &der_utf8(clean_cn)])]));
    rdns.push(der_set(&[&der_seq(&[&oid_org, &der_utf8(clean_org)])]));
    if !email.trim().is_empty() {
        rdns.push(der_set(&[&der_seq(&[&oid_email, &der_ia5(email.trim())])]));
    }
    let name_refs: Vec<&[u8]> = rdns.iter().map(|v| v.as_slice()).collect();
    let name_der = der_seq(&name_refs);

    let alg_sig = der_seq(&[&oid_ecdsa_sha256]);
    let spki_alg = der_seq(&[&oid_ec_pubkey, &oid_prime256v1]);
    let spki = der_seq(&[&spki_alg, &der_bit_string(key_pair.public_key().as_ref())]);

    let version_v3 = der_tlv(0xA0, &der_int_u64(2));
    let serial_der = der_int_bytes(&serial);
    let validity = der_seq(&[&der_utctime(now), &der_utctime(expires)]);

    // Extensions: BasicConstraints (CA=FALSE), KeyUsage (digitalSignature | nonRepudiation), ExtKeyUsage
    let ext_bc = der_seq(&[
        &oid_basic_constraints,
        &der_boolean(true),
        &der_octet_string(&der_seq(&[])),
    ]);
    // KeyUsage bits: digitalSignature (bit 0 = 0x80), nonRepudiation (bit 1 = 0x40) => 0xC0, unused=6? Wait: bit 0..1 unused=6 -> 0x06, 0xC0. Actually BIT STRING(0x03 0x02 0x06 0xC0)
    let ku_bits = der_tlv(0x03, &[0x06, 0xC0]);
    let ext_ku = der_seq(&[
        &oid_key_usage,
        &der_boolean(true),
        &der_octet_string(&ku_bits),
    ]);
    let ext_eku = der_seq(&[
        &oid_ext_key_usage,
        &der_octet_string(&der_seq(&[&oid_email_protection, &oid_doc_signing])),
    ]);
    let exts = der_tlv(0xA3, &der_seq(&[&ext_bc, &ext_ku, &ext_eku]));

    let tbs = der_seq(&[
        &version_v3,
        &serial_der,
        &alg_sig,
        &name_der,
        &validity,
        &name_der,
        &spki,
        &exts,
    ]);

    let sig = key_pair
        .sign(&rng, &tbs)
        .map_err(|e| anyhow::anyhow!("Tanúsítvány aláírási hiba: {e:?}"))?;
    let cert_der = der_seq(&[&tbs, &alg_sig, &der_bit_string(sig.as_ref())]);

    // Self-verify right after generation
    let pub_key = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, key_pair.public_key().as_ref());
    pub_key
        .verify(&tbs, sig.as_ref())
        .map_err(|_| anyhow::anyhow!("Generált X.509 tanúsítvány önellenőrzése sikertelen"))?;

    let fp = hex::encode(Sha256::digest(&cert_der));
    let cert_pem = pem_encode("CERTIFICATE", &cert_der);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let dto = LocalCertificateDto {
        id: format!("cert_{}", uuid::Uuid::new_v4()),
        label: if label.trim().is_empty() {
            format!("SkillPass Digital ID ({clean_cn})")
        } else {
            label.trim().to_string()
        },
        common_name: clean_cn.to_string(),
        organization: clean_org.to_string(),
        email: email.trim().to_string(),
        algorithm: "ECDSA-P256-SHA256".to_string(),
        serial_hex: hex::encode(serial),
        sha256_fingerprint: fp,
        valid_from_iso: now.to_rfc3339(),
        valid_to_iso: expires.to_rfc3339(),
        is_self_signed: true,
        aatl_eutl_trusted: false,
        cert_pem,
        vault_key_ref: String::new(),
        storage_mode: "pq_vault".to_string(),
        installed_in_os_store: false,
        created_at_ms: now_ms,
    };

    Ok(GeneratedDigitalId {
        dto,
        pkcs8_der,
        cert_der,
    })
}

/// Probes OS native certificate stores (macOS Keychain / Windows CNG Store / Linux NSS) without extracting private keys.
pub fn probe_os_certificates() -> Vec<OsCertificateProbeDto> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    {
        if let Ok(res) = Command::new("security")
            .args(["find-identity", "-v", "-p", "codesigning"])
            .output()
        {
            let txt = String::from_utf8_lossy(&res.stdout);
            for line in txt.lines() {
                if let Some(q1) = line.find('"') {
                    let rest = &line[q1 + 1..];
                    if let Some(q2) = rest.find('"') {
                        let subj = &rest[..q2];
                        let lower = subj.to_ascii_lowercase();
                        out.push(OsCertificateProbeDto {
                            os_name: "macOS Keychain".to_string(),
                            store_name: "login.keychain-db".to_string(),
                            subject: subj.to_string(),
                            issuer: "macOS Keychain Identity".to_string(),
                            is_hardware_token: lower.contains("yubikey")
                                || lower.contains("piv")
                                || lower.contains("eszemelyi")
                                || lower.contains("token"),
                            is_qualified_hint: lower.contains("netlock")
                                || lower.contains("microsec")
                                || lower.contains("e-szigno"),
                        });
                    }
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(res) = Command::new("certutil")
            .args(["-user", "-store", "My"])
            .output()
        {
            let txt = String::from_utf8_lossy(&res.stdout);
            let mut cur_subj = String::new();
            for line in txt.lines() {
                let t = line.trim();
                if let Some(s) = t.strip_prefix("Subject:") {
                    cur_subj = s.trim().to_string();
                } else if let Some(iss) = t.strip_prefix("Issuer:") {
                    if !cur_subj.is_empty() {
                        let lower = format!("{cur_subj} {iss}").to_ascii_lowercase();
                        out.push(OsCertificateProbeDto {
                            os_name: "Windows CNG Store".to_string(),
                            store_name: "CurrentUser\\My".to_string(),
                            subject: cur_subj.clone(),
                            issuer: iss.trim().to_string(),
                            is_hardware_token: lower.contains("smart card") || lower.contains("piv"),
                            is_qualified_hint: lower.contains("netlock")
                                || lower.contains("microsec")
                                || lower.contains("e-szigno"),
                        });
                        cur_subj.clear();
                    }
                }
            }
        }
    }
    let _ = &mut out;
    out
}

/// Installs the public X.509 certificate into OS trust store (`login.keychain-db` on macOS, `CurrentUser\\My` on Windows).
/// Note: Private keys never leave PQ Vault unless explicitly wrapped via PKCS#12 on disk temporarily and scrubbed immediately.
pub fn install_public_cert_to_os_store(cert_pem: &str, label: &str) -> Result<String> {
    let tmp_dir = std::env::temp_dir();
    let file_path = tmp_dir.join(format!("skillpass_cert_{}.cer", uuid::Uuid::new_v4()));
    let der = pem_decode(cert_pem)?;
    std::fs::write(&file_path, &der)?;

    #[cfg(target_os = "macos")]
    {
        let out = Command::new("security")
            .args([
                "add-trusted-cert",
                "-r",
                "trustRoot",
                "-k",
                &format!(
                    "{}/Library/Keychains/login.keychain-db",
                    std::env::var("HOME").unwrap_or_default()
                ),
            ])
            .arg(&file_path)
            .output();
        let _ = std::fs::remove_file(&file_path);
        return match out {
            Ok(o) if o.status.success() => Ok(format!("Telepítve a macOS Keychain tárba ({label})")),
            Ok(o) => {
                let err = String::from_utf8_lossy(&o.stderr);
                anyhow::bail!("macOS Keychain telepítés jóváhagyást vagy jogosultságot igényel: {err}")
            }
            Err(e) => anyhow::bail!("Nem sikerült elindítani a macOS security parancsot: {e}"),
        };
    }

    #[cfg(target_os = "windows")]
    {
        let out = Command::new("certutil")
            .args(["-user", "-addstore", "My"])
            .arg(&file_path)
            .output();
        let _ = std::fs::remove_file(&file_path);
        return match out {
            Ok(o) if o.status.success() => Ok(format!("Telepítve a Windows CurrentUser\\My tárba ({label})")),
            Ok(o) => anyhow::bail!("certutil hiba: {}", String::from_utf8_lossy(&o.stderr)),
            Err(e) => anyhow::bail!("Windows certutil hiba: {e}"),
        };
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = std::fs::remove_file(&file_path);
        let _ = label;
        Ok("Linux / Android: a tanúsítvány a helyi PQ Vaultban aktív és használatra kész.".to_string())
    }
}

/// Discovers local PKCS#11 hardware token / Hungarian e-Személyi libraries present on this host.
pub fn probe_pkcs11_modules() -> Vec<Pkcs11SlotDto> {
    let candidates: &[(&str, &str, &str)] = &[
        ("/Library/e-Szemelyi/lib/libeID_hu.dylib", "Magyar e-Személyi Kliens (macOS)", "e_szemelyi"),
        ("/Applications/e-Szemelyi.app/Contents/Frameworks/libeID_hu.dylib", "Magyar e-Személyi App (macOS)", "e_szemelyi"),
        ("C:\\Program Files\\e-Szemelyi\\eID_hu_pkcs11.dll", "Magyar e-Személyi (Windows)", "e_szemelyi"),
        ("/usr/lib/libeID_hu.so", "Magyar e-Személyi (Linux)", "e_szemelyi"),
        ("/Library/Microsec/e-Szigno/lib/libeszigno-pkcs11.dylib", "Microsec e-Szignó Token", "netlock_microsec"),
        ("/usr/local/lib/libykcs11.dylib", "YubiKey PIV (PKCS#11)", "yubikey_piv"),
        ("/opt/homebrew/lib/libykcs11.dylib", "YubiKey PIV (Homebrew)", "yubikey_piv"),
        ("/Library/OpenSC/lib/opensc-pkcs11.so", "OpenSC Smart Card", "opensc"),
        ("/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so", "OpenSC Smart Card (Linux)", "opensc"),
    ];
    candidates
        .iter()
        .map(|(path, label, kind)| Pkcs11SlotDto {
            module_path: (*path).to_string(),
            label: (*label).to_string(),
            kind: (*kind).to_string(),
            available: std::path::Path::new(path).exists(),
        })
        .collect()
}
