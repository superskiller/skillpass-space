use anyhow::{Context, Result, bail};
use chrono::Utc;
use ring::signature::{ECDSA_P256_SHA256_ASN1, ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, UnparsedPublicKey};
use sha2::{Digest, Sha256};

use crate::appearance::build_signature_appearance_stream;
use crate::digital_id::{
    der_int_u64, der_null, der_octet_string, der_oid, der_seq,
    der_set, der_tlv, der_utctime, pem_decode,
};
use crate::models::{
    DocMdpMode, EnvelopeDto, PadesVerifyReport, SignPassAuditEntry, VerifiedSignatureItem,
};
use crate::sanitize::inspect_and_sanitize_pdf;

const SIG_PLACEHOLDER_HEX_BYTES: usize = 4096; // 8192 hex chars reserved for CMS/PKCS#7 DER

/// Creates a clean starter valid single-page PDF if a draft doesn't have an attached PDF yet.
pub fn build_minimal_pdf(title: &str, body_lines: &[String]) -> Vec<u8> {
    let safe_title = crate::appearance::pdf_escape_ascii(title);
    let mut stream_str = format!(
        "BT\n/F1 14 Tf\n50 760 Td\n({safe_title}) Tj\n/F1 10 Tf\n0 -24 Td\n"
    );
    for line in body_lines.iter().take(36) {
        let esc = crate::appearance::pdf_escape_ascii(line);
        stream_str.push_str(&format!("({esc}) Tj\n0 -16 Td\n"));
    }
    stream_str.push_str("ET\n");
    let stream_bytes = stream_str.as_bytes();

    let mut pdf = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = vec![0usize; 6];

    offsets[1] = pdf.len();
    pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    offsets[2] = pdf.len();
    pdf.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

    offsets[3] = pdf.len();
    pdf.extend_from_slice(
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    );

    offsets[4] = pdf.len();
    pdf.extend_from_slice(
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    );

    offsets[5] = pdf.len();
    pdf.extend_from_slice(format!("5 0 obj\n<< /Length {} >>\nstream\n", stream_bytes.len()).as_bytes());
    pdf.extend_from_slice(stream_bytes);
    pdf.extend_from_slice(b"\nendstream\nendobj\n");

    let xref_pos = pdf.len();
    pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for off in &offsets[1..] {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n").as_bytes(),
    );
    pdf
}

/// Generates a standalone, printable PDF Audit Certificate (BLAKE3 chain + hashes + signers).
pub fn generate_audit_certificate_pdf(
    env: &EnvelopeDto,
    audit_entries: &[SignPassAuditEntry],
) -> Vec<u8> {
    let mut lines = vec![
        format!("Envelope ID: {}", env.id),
        format!("Provider: {} | Level: {:?}", env.provider_kind.as_str(), env.requested_level),
        format!("DocMDP Closing: {:?} | Source SHA-256: {}", env.doc_mdp_mode, env.source_sha256),
        format!("Signed SHA-256: {}", env.signed_sha256),
        "--- Signers ---".to_string(),
    ];
    for s in &env.signers {
        lines.push(format!(
            "- {} <{}> [{:?}] status={} at={:?}",
            s.name, s.email, s.role, s.status, s.signed_at_ms
        ));
    }
    lines.push("--- BLAKE3 Audit Chain ---".to_string());
    for entry in audit_entries.iter().filter(|a| a.envelope_id == env.id).take(18) {
        lines.push(format!(
            "{} | {} | hash={}",
            entry.action,
            entry.actor,
            &entry.entry_hash[..entry.entry_hash.len().min(16)]
        ));
    }
    build_minimal_pdf(&format!("SignPass Audit Certificate - {}", env.title), &lines)
}

/// Builds an RFC 5652 CMS SignedData DER structure (detached SHA-256 messageDigest + ECDSA-P256-SHA256)
/// compatible with Adobe Acrobat Reader, macOS Preview, and standard PAdES validators.
fn build_cms_signed_data_ecdsa(
    pkcs8_der: &[u8],
    cert_der: &[u8],
    pdf_digest: &[u8; 32],
    signer_cn: &str,
) -> Result<Vec<u8>> {
    let rng = ring::rand::SystemRandom::new();
    let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8_der, &rng)
        .map_err(|e| anyhow::anyhow!("Nem tölthető be az ECDSA P-256 PKCS#8 kulcs: {e:?}"))?;

    let oid_signed_data = der_oid(&[1, 2, 840, 113549, 1, 7, 2]);
    let oid_data = der_oid(&[1, 2, 840, 113549, 1, 7, 1]);
    let oid_sha256 = der_oid(&[2, 16, 840, 1, 101, 3, 4, 2, 1]);
    let oid_ecdsa_sha256 = der_oid(&[1, 2, 840, 10045, 4, 3, 2]);
    let oid_content_type = der_oid(&[1, 2, 840, 113549, 1, 9, 3]);
    let oid_message_digest = der_oid(&[1, 2, 840, 113549, 1, 9, 4]);
    let oid_signing_time = der_oid(&[1, 2, 840, 113549, 1, 9, 5]);
    // Custom friendly tag in signedAttrs (or omitted); stick to canonical 3 signedAttrs for strict interoperability
    let _ = signer_cn;

    let attr_ct = der_seq(&[&oid_content_type, &der_set(&[&oid_data])]);
    let attr_st = der_seq(&[&oid_signing_time, &der_set(&[&der_utctime(Utc::now())])]);
    let attr_md = der_seq(&[&oid_message_digest, &der_set(&[&der_octet_string(pdf_digest)])]);

    // To sign, signedAttrs is encoded as SET OF (tag 0x31), sorted in DER!
    let signed_attrs_set = der_set(&[&attr_ct, &attr_st, &attr_md]);
    let signature = key_pair
        .sign(&rng, &signed_attrs_set)
        .map_err(|e| anyhow::anyhow!("CMS aláírási hiba: {e:?}"))?;

    // Inside SignerInfo, signedAttrs uses IMPLICIT [0] (tag 0xA0) wrapping the exact sorted SET contents
    let signed_attrs_body = strip_tlv_header(&signed_attrs_set)?;
    let signed_attrs_implicit = der_tlv(0xA0, signed_attrs_body);

    // Extract exact Issuer Name & SerialNumber from TBSCertificate inside cert_der
    let (issuer_der, serial_der) = extract_cert_issuer_and_serial(cert_der)?;
    let sid = der_seq(&[issuer_der, serial_der]);

    let alg_sha256 = der_seq(&[&oid_sha256, &der_null()]);
    let alg_sig = der_seq(&[&oid_ecdsa_sha256]);
    let signer_info = der_seq(&[
        &der_int_u64(1),
        &sid,
        &alg_sha256,
        &signed_attrs_implicit,
        &alg_sig,
        &der_octet_string(signature.as_ref()),
    ]);

    let digest_algs = der_set(&[&alg_sha256]);
    let encap_ci = der_seq(&[&oid_data]);
    let certs_implicit = der_tlv(0xA0, cert_der);
    let signer_infos = der_set(&[&signer_info]);

    let signed_data = der_seq(&[
        &der_int_u64(1),
        &digest_algs,
        &encap_ci,
        &certs_implicit,
        &signer_infos,
    ]);
    let content_info = der_seq(&[&oid_signed_data, &der_tlv(0xA0, &signed_data)]);
    Ok(content_info)
}

/// Embeds an incremental PDF PAdES `/Sig` revision + visual `/AP` stream + CMS/PKCS#7 signature
/// over exact `/ByteRange` slices. Compatible with Adobe Acrobat Reader & offline verification.
pub fn sign_pdf_bytes_local(
    raw_pdf: &[u8],
    pkcs8_der: &[u8],
    cert_pem: &str,
    signer_name: &str,
    level_badge: &str,
    doc_mdp: &DocMdpMode,
    is_final_signer: bool,
) -> Result<Vec<u8>> {
    let (clean_pdf, _rep) = inspect_and_sanitize_pdf(raw_pdf)?;
    let cert_der = pem_decode(cert_pem)?;
    let fp = hex::encode(Sha256::digest(&cert_der));
    let fp_short = &fp[..fp.len().min(12)];
    let now_iso = Utc::now().format("%Y-%m-%d %H:%MZ").to_string();

    // Determine highest object number & append an incremental PDF update cleanly
    let max_obj = find_highest_obj_num(&clean_pdf).max(10);
    let sig_obj_num = max_obj + 1;
    let ap_obj_num = max_obj + 2;
    let annot_obj_num = max_obj + 3;

    let doc_mdp_p = match doc_mdp {
        DocMdpMode::LockStrict => Some(1u8),
        DocMdpMode::LockOnFinal => {
            if is_final_signer {
                Some(1u8)
            } else {
                Some(2u8)
            }
        }
        DocMdpMode::Unlocked => None,
    };

    let ref_dict = if let Some(p) = doc_mdp_p {
        format!(
            " /Reference [ << /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P {p} /V /1.2 >> >> ]"
        )
    } else {
        String::new()
    };

    let placeholder_zeros = "0".repeat(SIG_PLACEHOLDER_HEX_BYTES * 2);
    // Reserve generous fixed-width ByteRange marker so overwriting digits keeps byte length 100% identical!
    let byte_range_marker = "/ByteRange [0 0000000000 0000000000 0000000000]";

    let mut out = clean_pdf.clone();
    if !out.ends_with(b"\n") {
        out.push(b'\n');
    }

    let sig_offset = out.len();
    let pdf_date = Utc::now().format("D:%Y%m%d%H%M%SZ").to_string();
    let safe_cn = crate::appearance::pdf_escape_ascii(signer_name);
    let sig_header = format!(
        "{sig_obj_num} 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached /Name ({safe_cn}) /M ({pdf_date}) /Reason (SkillPass SignPass Digital Signature){ref_dict} {byte_range_marker} /Contents <"
    );
    out.extend_from_slice(sig_header.as_bytes());
    let contents_hex_start = out.len();
    out.extend_from_slice(placeholder_zeros.as_bytes());
    let contents_hex_end = out.len();
    out.extend_from_slice(b"> >>\nendobj\n");

    let ap_stream = build_signature_appearance_stream(
        190.0,
        56.0,
        signer_name,
        fp_short,
        level_badge,
        &now_iso,
    );
    let ap_offset = out.len();
    out.extend_from_slice(
        format!(
            "{ap_obj_num} 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 190 56] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Length {} >>\nstream\n",
            ap_stream.len()
        )
        .as_bytes(),
    );
    out.extend_from_slice(&ap_stream);
    out.extend_from_slice(b"\nendstream\nendobj\n");

    let annot_offset = out.len();
    out.extend_from_slice(
        format!(
            "{annot_obj_num} 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /T (Signature_{sig_obj_num}) /V {sig_obj_num} 0 R /F 132 /Rect [36 36 226 92] /AP << /N {ap_obj_num} 0 R >> >>\nendobj\n"
        )
        .as_bytes(),
    );

    let xref_offset = out.len();
    out.extend_from_slice(
        format!(
            "xref\n{sig_obj_num} 3\n{sig_offset:010} 00000 n \n{ap_offset:010} 00000 n \n{annot_offset:010} 00000 n \n"
        )
        .as_bytes(),
    );
    let prev_xref = find_last_startxref(&clean_pdf);
    let prev_line = prev_xref.map(|p| format!(" /Prev {p}")).unwrap_or_default();
    let root_ref = find_root_ref(&clean_pdf).unwrap_or_else(|| "1 0 R".to_string());
    let size = annot_obj_num + 1;
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {size} /Root {root_ref}{prev_line} >>\nstartxref\n{xref_offset}\n%%EOF\n"
        )
        .as_bytes(),
    );

    // Exact /ByteRange covers [0 .. '<' inclusive?, excluding hex payload inside <...>]
    // Standard PDF spec: range1 ends at `<` byte (`contents_hex_start - 1`), range2 starts at `>` byte (`contents_hex_end + 1`).
    let r1_start = 0usize;
    let r1_len = contents_hex_start - 1;
    let r2_start = contents_hex_end + 1;
    let r2_len = out.len() - r2_start;

    let formatted_br = format!("/ByteRange [{r1_start} {r1_len} {r2_start} {r2_len}]");
    let padded_br = if formatted_br.len() <= byte_range_marker.len() {
        format!("{formatted_br}{}", " ".repeat(byte_range_marker.len() - formatted_br.len()))
    } else {
        bail!("PDF mérete meghaladta a ByteRange tartományt");
    };
    let br_pos = crate::sanitize::find_subslice(&out, byte_range_marker.as_bytes())
        .context("Nem található a ByteRange helyfoglaló")?;
    out[br_pos..br_pos + byte_range_marker.len()].copy_from_slice(padded_br.as_bytes());

    let mut hasher = Sha256::new();
    hasher.update(&out[r1_start..r1_start + r1_len]);
    hasher.update(&out[r2_start..r2_start + r2_len]);
    let digest_bytes: [u8; 32] = hasher.finalize().into();

    let cms_der = build_cms_signed_data_ecdsa(pkcs8_der, &cert_der, &digest_bytes, signer_name)?;
    let cms_hex = hex::encode(&cms_der);
    if cms_hex.len() > placeholder_zeros.len() {
        bail!("A generált CMS aláírás túl nagy a fenntartott /Contents mezőhöz");
    }
    out[contents_hex_start..contents_hex_start + cms_hex.len()].copy_from_slice(cms_hex.as_bytes());

    Ok(out)
}

/// Offline PAdES PDF signature verifier: parses every `/ByteRange` + `/Contents` CMS block,
/// recomputes SHA-256 across the PDF slices, verifies ECDSA-P256-SHA256 SignerInfo signatures,
/// detects post-signature tampering, and runs Shadow Attack analysis.
pub fn verify_pdf_signatures(raw_pdf: &[u8]) -> Result<PadesVerifyReport> {
    let (_sanitized, sanitize_report) = inspect_and_sanitize_pdf(raw_pdf)?;
    let document_sha256 = hex::encode(Sha256::digest(raw_pdf));
    let mut signatures = Vec::new();
    let mut max_covered_end = 0usize;

    let mut search_from = 0usize;
    while let Some(rel) = crate::sanitize::find_subslice(&raw_pdf[search_from..], b"/ByteRange") {
        let br_idx = search_from + rel;
        search_from = br_idx + 10;
        let window_end = (br_idx + 512).min(raw_pdf.len());
        let header_slice = &raw_pdf[br_idx..window_end];
        let header_str = String::from_utf8_lossy(header_slice);
        let Some(br) = parse_byte_range(&header_str) else {
            continue;
        };
        let [a, b, c, d] = br;
        if a + b > raw_pdf.len() || c + d > raw_pdf.len() || a + b >= c {
            continue;
        }
        max_covered_end = max_covered_end.max(c + d);
        let covers_eof = c + d == raw_pdf.len();

        // Find `/Contents <hex>` around the same signature dictionary
        let sig_window_start = br_idx.saturating_sub(512);
        let sig_window_end = (br_idx + 24 * 1024).min(raw_pdf.len());
        let Some(hex_payload) = extract_contents_hex(&raw_pdf[sig_window_start..sig_window_end]) else {
            continue;
        };
        let cms_der = match hex::decode(&hex_payload) {
            Ok(bytes) => trim_der_padding(bytes),
            Err(_) => Vec::new(),
        };

        let mut hasher = Sha256::new();
        hasher.update(&raw_pdf[a..a + b]);
        hasher.update(&raw_pdf[c..c + d]);
        let computed_digest: [u8; 32] = hasher.finalize().into();

        let dict_str = String::from_utf8_lossy(&raw_pdf[sig_window_start..br_idx + 256.min(raw_pdf.len() - br_idx)]);
        let doc_mdp_permission = if dict_str.contains("/P 1") {
            Some(1)
        } else if dict_str.contains("/P 2") {
            Some(2)
        } else if dict_str.contains("/P 3") {
            Some(3)
        } else {
            None
        };
        let has_timestamp_token = dict_str.contains("ETSI.RFC3161")
            || find_oid_bytes(&cms_der, &[1, 2, 840, 113549, 1, 9, 16, 2, 14]);

        let mut notes = Vec::new();
        let (signer_cn, cert_fp, digest_matches, signature_valid) =
            verify_cms_signed_data_ecdsa(&cms_der, &computed_digest, &mut notes);

        signatures.push(VerifiedSignatureItem {
            field_name: format!("Signature_{}", signatures.len() + 1),
            signer_cn,
            cert_fingerprint_sha256: cert_fp,
            byte_range: br,
            byte_range_covers_eof: covers_eof,
            digest_matches,
            signature_valid,
            has_timestamp_token,
            doc_mdp_permission,
            self_signed_hint: true,
            notes,
        });
    }

    let post_signature_bytes = if signatures.is_empty() {
        0
    } else {
        raw_pdf.len().saturating_sub(max_covered_end)
    };
    let valid_all = !signatures.is_empty()
        && signatures.iter().all(|s| s.digest_matches && s.signature_valid);

    Ok(PadesVerifyReport {
        valid_all,
        signature_count: signatures.len(),
        document_sha256,
        post_signature_bytes,
        sanitize_report,
        signatures,
    })
}

/// Requests an RFC 3161 timestamp token (`TimeStampResp`) over a SHA-256 digest when an online TSA URL is configured.
pub async fn request_rfc3161_timestamp(tsa_url: &str, sha256_digest: &[u8; 32]) -> Result<Vec<u8>> {
    let clean = tsa_url.trim();
    if !clean.starts_with("https://") {
        bail!("Csak HTTPS RFC 3161 TSA szerver használható.");
    }
    let oid_sha256 = der_oid(&[2, 16, 840, 1, 101, 3, 4, 2, 1]);
    let alg = der_seq(&[&oid_sha256, &der_null()]);
    let msg_imprint = der_seq(&[&alg, &der_octet_string(sha256_digest)]);
    let nonce_val: u64 = rand::random();
    let ts_req = der_seq(&[
        &der_int_u64(1),
        &msg_imprint,
        &der_int_u64(nonce_val),
        &crate::digital_id::der_boolean(true),
    ]);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()?;
    let resp = client
        .post(clean)
        .header("Content-Type", "application/timestamp-query")
        .body(ts_req)
        .send()
        .await?;
    if !resp.status().is_success() {
        bail!("TSA HTTP hiba: {}", resp.status());
    }
    Ok(resp.bytes().await?.to_vec())
}

// ---------- Internal DER & PDF Parsing Helpers ----------

fn strip_tlv_header(tlv: &[u8]) -> Result<&[u8]> {
    let (_, len, hdr_len) = parse_tlv_meta(tlv)?;
    Ok(&tlv[hdr_len..hdr_len + len])
}

fn parse_tlv_meta(data: &[u8]) -> Result<(u8, usize, usize)> {
    if data.len() < 2 {
        bail!("Csonka DER elem");
    }
    let tag = data[0];
    let b1 = data[1];
    let (len, hdr_len) = if b1 < 0x80 {
        (b1 as usize, 2)
    } else {
        let count = (b1 & 0x7F) as usize;
        if count == 0 || count > 4 || data.len() < 2 + count {
            bail!("Érvénytelen DER hossz");
        }
        let mut l = 0usize;
        for i in 0..count {
            l = (l << 8) | (data[2 + i] as usize);
        }
        (l, 2 + count)
    };
    if hdr_len + len > data.len() {
        bail!("DER hossz túlmutat a pufferen");
    }
    Ok((tag, len, hdr_len))
}

fn split_der_children(body: &[u8]) -> Result<Vec<&[u8]>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < body.len() {
        let (_, len, hdr) = parse_tlv_meta(&body[pos..])?;
        let end = pos + hdr + len;
        out.push(&body[pos..end]);
        pos = end;
    }
    Ok(out)
}

fn extract_cert_issuer_and_serial(cert_der: &[u8]) -> Result<(&[u8], &[u8])> {
    let cert_body = strip_tlv_header(cert_der)?;
    let cert_kids = split_der_children(cert_body)?;
    if cert_kids.is_empty() {
        bail!("Érvénytelen X.509 tanúsítvány");
    }
    let tbs_body = strip_tlv_header(cert_kids[0])?;
    let tbs_kids = split_der_children(tbs_body)?;
    if tbs_kids.len() < 4 {
        bail!("Hiányos TBSCertificate");
    }
    let has_version = tbs_kids[0].first().copied() == Some(0xA0);
    let serial_idx = if has_version { 1 } else { 0 };
    let issuer_idx = serial_idx + 2;
    Ok((tbs_kids[issuer_idx], tbs_kids[serial_idx]))
}

fn verify_cms_signed_data_ecdsa(
    cms_der: &[u8],
    computed_digest: &[u8; 32],
    notes: &mut Vec<String>,
) -> (String, String, bool, bool) {
    let parse = || -> Result<(String, String, bool, bool)> {
        let ci_body = strip_tlv_header(cms_der)?;
        let ci_kids = split_der_children(ci_body)?;
        if ci_kids.len() < 2 {
            bail!("Hiányos CMS ContentInfo");
        }
        let sd_wrap = strip_tlv_header(ci_kids[1])?;
        let sd_body = strip_tlv_header(sd_wrap)?;
        let sd_kids = split_der_children(sd_body)?;
        // Find certificates [0] and signerInfos SET
        let mut cert_der_opt: Option<&[u8]> = None;
        let mut signer_info_der_opt: Option<&[u8]> = None;
        for kid in &sd_kids {
            if kid.first().copied() == Some(0xA0) {
                let inner = strip_tlv_header(kid)?;
                let certs = split_der_children(inner)?;
                cert_der_opt = certs.first().copied();
            } else if kid.first().copied() == Some(0x31) && signer_info_der_opt.is_none() {
                // First SET is digestAlgorithms, last SET is signerInfos -> overwrite continuously
            }
        }
        if let Some(last) = sd_kids.last() {
            if last.first().copied() == Some(0x31) {
                let sis = split_der_children(strip_tlv_header(last)?)?;
                signer_info_der_opt = sis.first().copied();
            }
        }
        let cert_der = cert_der_opt.context("Hiányzik a tanúsítvány a CMS blokkból")?;
        let signer_info_der = signer_info_der_opt.context("Hiányzik a SignerInfo")?;

        let cert_fp = hex::encode(Sha256::digest(cert_der));
        let cn = extract_cert_cn(cert_der).unwrap_or_else(|| "Ismeretlen aláíró".to_string());
        let pub_bytes = extract_ecdsa_spki_point(cert_der)?;

        let si_kids = split_der_children(strip_tlv_header(signer_info_der)?)?;
        let mut signed_attrs_tlv: Option<&[u8]> = None;
        let mut sig_bytes: Option<&[u8]> = None;
        for kid in &si_kids {
            if kid.first().copied() == Some(0xA0) {
                signed_attrs_tlv = Some(*kid);
            } else if kid.first().copied() == Some(0x04) {
                sig_bytes = Some(strip_tlv_header(kid)?);
            }
        }
        let sa_tlv = signed_attrs_tlv.context("Hiányzik a signedAttrs mező")?;
        let sig = sig_bytes.context("Hiányzik az aláírás bájt")?;

        // Check messageDigest inside signedAttrs
        let sa_body = strip_tlv_header(sa_tlv)?;
        let attrs = split_der_children(sa_body)?;
        let oid_md = der_oid(&[1, 2, 840, 113549, 1, 9, 4]);
        let mut digest_ok = false;
        for attr in attrs {
            let attr_kids = split_der_children(strip_tlv_header(attr)?)?;
            if attr_kids.len() >= 2 && attr_kids[0] == oid_md.as_slice() {
                let set_kids = split_der_children(strip_tlv_header(attr_kids[1])?)?;
                if let Some(oct) = set_kids.first() {
                    let md = strip_tlv_header(oct)?;
                    digest_ok = md == computed_digest.as_slice();
                }
            }
        }

        // Rewrap signedAttrs as SET OF (tag 0x31) to verify signature
        let mut signed_attrs_set = vec![0x31];
        let sa_len = crate::digital_id::der_len(sa_body.len());
        signed_attrs_set.extend_from_slice(&sa_len);
        signed_attrs_set.extend_from_slice(sa_body);

        let pk = UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, pub_bytes);
        let sig_ok = pk.verify(&signed_attrs_set, sig).is_ok();
        Ok((cn, cert_fp, digest_ok, sig_ok))
    };

    match parse() {
        Ok(res) => res,
        Err(e) => {
            notes.push(format!("CMS feldolgozási figyelmeztetés: {e:#}"));
            ("Ismeretlen".to_string(), String::new(), false, false)
        }
    }
}

fn extract_ecdsa_spki_point(cert_der: &[u8]) -> Result<&[u8]> {
    let cert_body = strip_tlv_header(cert_der)?;
    let cert_kids = split_der_children(cert_body)?;
    let tbs_kids = split_der_children(strip_tlv_header(cert_kids[0])?)?;
    let has_version = tbs_kids[0].first().copied() == Some(0xA0);
    let spki_idx = if has_version { 6 } else { 5 };
    let spki_kids = split_der_children(strip_tlv_header(tbs_kids[spki_idx])?)?;
    let bit_body = strip_tlv_header(spki_kids[1])?;
    if bit_body.len() < 2 {
        bail!("Üres nyilvános kulcs");
    }
    Ok(&bit_body[1..]) // skip unused-bits byte
}

fn extract_cert_cn(cert_der: &[u8]) -> Option<String> {
    let cert_body = strip_tlv_header(cert_der).ok()?;
    let cert_kids = split_der_children(cert_body).ok()?;
    let tbs_kids = split_der_children(strip_tlv_header(cert_kids[0]).ok()?).ok()?;
    let has_version = tbs_kids[0].first().copied() == Some(0xA0);
    let subj_idx = if has_version { 5 } else { 4 };
    let subj_rdns = split_der_children(strip_tlv_header(tbs_kids.get(subj_idx)?).ok()?).ok()?;
    let oid_cn = der_oid(&[2, 5, 4, 3]);
    for rdn in subj_rdns {
        let pairs = split_der_children(strip_tlv_header(rdn).ok()?).ok()?;
        for pair in pairs {
            let kv = split_der_children(strip_tlv_header(pair).ok()?).ok()?;
            if kv.len() == 2 && kv[0] == oid_cn.as_slice() {
                if let Ok(val) = strip_tlv_header(kv[1]) {
                    return String::from_utf8(val.to_vec()).ok();
                }
            }
        }
    }
    None
}

fn trim_der_padding(bytes: Vec<u8>) -> Vec<u8> {
    if let Ok((_, len, hdr)) = parse_tlv_meta(&bytes) {
        bytes[..hdr + len].to_vec()
    } else {
        bytes
    }
}

fn find_oid_bytes(haystack: &[u8], oid_arcs: &[u32]) -> bool {
    let oid = der_oid(oid_arcs);
    crate::sanitize::find_subslice(haystack, &oid).is_some()
}

fn parse_byte_range(text: &str) -> Option<[usize; 4]> {
    let start = text.find('[')? + 1;
    let end = text[start..].find(']')?;
    let nums: Vec<usize> = text[start..start + end]
        .split_whitespace()
        .filter_map(|p| p.parse::<usize>().ok())
        .collect();
    if nums.len() == 4 {
        Some([nums[0], nums[1], nums[2], nums[3]])
    } else {
        None
    }
}

fn extract_contents_hex(window: &[u8]) -> Option<String> {
    let pos = crate::sanitize::find_subslice(window, b"/Contents")?;
    let after = &window[pos + 9..];
    let lt = after.iter().position(|&b| b == b'<')? + 1;
    let rest = &after[lt..];
    let gt = rest.iter().position(|&b| b == b'>')?;
    let raw = String::from_utf8_lossy(&rest[..gt]);
    let clean: String = raw.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.is_empty() { None } else { Some(clean) }
}

fn find_highest_obj_num(pdf: &[u8]) -> usize {
    let text = String::from_utf8_lossy(pdf);
    let mut best = 1usize;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.ends_with(" obj") {
            if let Some(num_str) = trimmed.split_whitespace().next() {
                if let Ok(n) = num_str.parse::<usize>() {
                    best = best.max(n);
                }
            }
        }
    }
    best
}

fn find_last_startxref(pdf: &[u8]) -> Option<usize> {
    let text = String::from_utf8_lossy(pdf);
    let idx = text.rfind("startxref")?;
    let tail = &text[idx + 9..];
    tail.split_whitespace().next()?.parse::<usize>().ok()
}

fn find_root_ref(pdf: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(pdf);
    let idx = text.rfind("/Root")?;
    let tail = &text[idx + 5..];
    let parts: Vec<&str> = tail.split_whitespace().take(3).collect();
    if parts.len() == 3 && parts[2].starts_with('R') {
        Some(format!("{} {} R", parts[0], parts[1]))
    } else {
        None
    }
}
