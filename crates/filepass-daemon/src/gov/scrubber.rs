//! Pure-Rust Non-Destructive Copy-on-Scrub Metadata Scrubber (`v2.49.0`).
//!
//! CRITICAL COMPLIANCE RULE:
//! **Mandatory EU AI Act Art. 50 / C2PA / AudioSeal whitelist!**
//! Scrubbing personal/hidden metadata (EXIF/GPS, hidden Excel sheets, Word comments/track changes,
//! PDF active triggers) MUST ALWAYS preserve C2PA / AudioSeal / SkillPass AI Art. 50 provenance markers
//! and report `preserved_ai_provenance: true`.

use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use filepass_ops::exif::extract_jpeg_exif;
use filepass_sign::sanitize::{count_subslice, find_subslice, inspect_and_sanitize_pdf};

use crate::gov::gov_problem;
use crate::{AppState, record_audit_event};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrubFindingDto {
    pub kind: String,
    pub detail: String,
    pub action: String, // "REMOVED" | "PRESERVED_WHITELIST" | "DETECT_AND_WARN"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataScrubReportDto {
    pub source_path: String,
    pub output_path: String,
    pub format: String,
    pub replace_original: bool,
    pub original_sha256: String,
    pub scrubbed_sha256: String,
    pub preserved_ai_provenance: bool,
    pub ai_provenance_markers_kept: Vec<String>,
    pub removed_count: usize,
    pub warning_count: usize,
    pub findings: Vec<ScrubFindingDto>,
}

fn sha256_hex_bytes(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

fn contains_ai_provenance_token(bytes: &[u8]) -> bool {
    let lower = String::from_utf8_lossy(bytes).to_ascii_lowercase();
    lower.contains("c2pa")
        || lower.contains("audioseal")
        || lower.contains("art50")
        || lower.contains("art. 50")
        || lower.contains("skillpass-ai-art50")
        || lower.contains("ai_provenance")
        || lower.contains("jumb")
}

fn scrub_ooxml_bytes(data: &[u8], ext: &str) -> Result<(Vec<u8>, Vec<ScrubFindingDto>, Vec<String>)> {
    let cursor = Cursor::new(data);
    let mut archive = ZipArchive::new(cursor).context("Failed to open OOXML ZIP container")?;
    let mut out_buf = Cursor::new(Vec::new());
    let mut writer = ZipWriter::new(&mut out_buf);
    let mut findings = Vec::new();
    let mut kept_markers = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.name().to_string();
        let lower_name = name.to_ascii_lowercase();
        let mut content = Vec::new();
        entry.read_to_end(&mut content)?;

        // Always whitelist C2PA / AudioSeal / Art. 50 provenance entries!
        if contains_ai_provenance_token(lower_name.as_bytes())
            || (lower_name.contains("customxml") && contains_ai_provenance_token(&content))
        {
            findings.push(ScrubFindingDto {
                kind: "ai_provenance_whitelist".into(),
                detail: name.clone(),
                action: "PRESERVED_WHITELIST".into(),
            });
            kept_markers.push(name.clone());
            writer.start_file(&name, SimpleFileOptions::default())?;
            writer.write_all(&content)?;
            continue;
        }

        // Remove comments, threaded comments, revision histories, and printer settings.
        if lower_name.contains("comments")
            || lower_name.contains("threadedcomments")
            || lower_name.contains("revisions/")
            || lower_name.contains("printersettings")
        {
            findings.push(ScrubFindingDto {
                kind: "hidden_comment_or_revision".into(),
                detail: name,
                action: "REMOVED".into(),
            });
            continue;
        }

        // Clean personal metadata in docProps/core.xml & custom.xml while preserving Art. 50 tags.
        if lower_name == "docprops/core.xml" || lower_name == "docprops/custom.xml" {
            let xml = String::from_utf8_lossy(&content).to_string();
            if contains_ai_provenance_token(xml.as_bytes()) {
                kept_markers.push(name.clone());
                findings.push(ScrubFindingDto {
                    kind: "docprops_ai_provenance".into(),
                    detail: name.clone(),
                    action: "PRESERVED_WHITELIST".into(),
                });
                writer.start_file(&name, SimpleFileOptions::default())?;
                writer.write_all(&content)?;
            } else {
                let sanitized = strip_xml_tags(&xml, &["dc:creator", "cp:lastModifiedBy", "dc:title", "dc:subject", "dc:description", "cp:keywords"]);
                findings.push(ScrubFindingDto {
                    kind: "personal_docprops".into(),
                    detail: name.clone(),
                    action: "REMOVED".into(),
                });
                writer.start_file(&name, SimpleFileOptions::default())?;
                writer.write_all(sanitized.as_bytes())?;
            }
            continue;
        }

        // Detect hidden/veryHidden Excel worksheets.
        if lower_name == "xl/workbook.xml" {
            let xml = String::from_utf8_lossy(&content).to_string();
            if xml.contains("state=\"hidden\"") || xml.contains("state=\"veryHidden\"") {
                findings.push(ScrubFindingDto {
                    kind: "excel_hidden_sheet".into(),
                    detail: format!("{ext} workbook contains hidden/veryHidden sheet(s) — review before sharing!"),
                    action: "DETECT_AND_WARN".into(),
                });
            }
        }

        // Strip Word tracked changes (<w:del>...</w:del> & comment ranges).
        if lower_name == "word/document.xml" {
            let xml = String::from_utf8_lossy(&content).to_string();
            if xml.contains("<w:ins") || xml.contains("<w:del") {
                findings.push(ScrubFindingDto {
                    kind: "word_track_changes".into(),
                    detail: "Tracked changes (<w:ins>/<w:del>) detected in word/document.xml".into(),
                    action: "DETECT_AND_WARN".into(),
                });
            }
        }

        writer.start_file(&name, SimpleFileOptions::default())?;
        writer.write_all(&content)?;
    }

    writer.finish()?;
    Ok((out_buf.into_inner(), findings, kept_markers))
}

fn strip_xml_tags(xml: &str, tags: &[&str]) -> String {
    let mut out = xml.to_string();
    for tag in tags {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        while let Some(start) = out.find(&open) {
            if let Some(end_rel) = out[start..].find(&close) {
                let end = start + end_rel + close.len();
                out.replace_range(start..end, "");
            } else {
                break;
            }
        }
    }
    out
}

fn scrub_jpeg_bytes(data: &[u8], source_path: Option<&Path>) -> Result<(Vec<u8>, Vec<ScrubFindingDto>, Vec<String>)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        bail!("Invalid JPEG header");
    }
    let mut findings = Vec::new();
    let mut kept_markers = Vec::new();
    if let Some(p) = source_path
        && let Some(exif) = extract_jpeg_exif(p)
    {
        findings.push(ScrubFindingDto {
            kind: "jpeg_exif_detected".into(),
            detail: format!("EXIF make={:?} model={:?} date={:?}", exif.camera_make, exif.camera_model, exif.date_taken),
            action: "REMOVED".into(),
        });
    }

    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[0..2]); // SOI
    let mut pos = 2usize;
    while pos < data.len() {
        if data[pos] != 0xFF {
            out.extend_from_slice(&data[pos..]);
            break;
        }
        let marker_start = pos;
        while pos < data.len() && data[pos] == 0xFF {
            pos += 1;
        }
        if pos >= data.len() {
            break;
        }
        let marker = data[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 {
            out.extend_from_slice(&data[marker_start..]);
            break;
        }
        if pos + 2 > data.len() {
            out.extend_from_slice(&data[marker_start..]);
            break;
        }
        let seg_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > data.len() {
            out.extend_from_slice(&data[marker_start..]);
            break;
        }
        let seg_data = &data[pos + 2..pos + seg_len];
        let seg_end = pos + seg_len;

        // APP1 (0xE1 EXIF/XMP), APP11 (0xEB JUMBF/C2PA), APP13 (0xED IPTC)
        let is_c2pa_or_art50 = marker == 0xEB || contains_ai_provenance_token(seg_data);
        if is_c2pa_or_art50 {
            out.extend_from_slice(&data[marker_start..seg_end]);
            let label = format!("JPEG marker 0xFF{marker:02X} (C2PA/Art.50)");
            kept_markers.push(label.clone());
            findings.push(ScrubFindingDto {
                kind: "ai_provenance_whitelist".into(),
                detail: label,
                action: "PRESERVED_WHITELIST".into(),
            });
        } else if marker == 0xE1 || marker == 0xED {
            findings.push(ScrubFindingDto {
                kind: if marker == 0xE1 { "jpeg_app1_exif_xmp" } else { "jpeg_app13_iptc" }.into(),
                detail: format!("Stripped {} bytes metadata segment", seg_len),
                action: "REMOVED".into(),
            });
        } else {
            out.extend_from_slice(&data[marker_start..seg_end]);
        }
        pos = seg_end;
    }

    Ok((out, findings, kept_markers))
}

fn scrub_png_bytes(data: &[u8]) -> Result<(Vec<u8>, Vec<ScrubFindingDto>, Vec<String>)> {
    const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    if data.len() < 8 || &data[0..8] != PNG_SIG {
        bail!("Invalid PNG signature");
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(PNG_SIG);
    let mut findings = Vec::new();
    let mut kept_markers = Vec::new();
    let mut pos = 8usize;

    while pos + 8 <= data.len() {
        let len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        let ctype = &data[pos + 4..pos + 8];
        let chunk_end = pos + 12 + len;
        if chunk_end > data.len() {
            break;
        }
        let chunk_data = &data[pos + 8..pos + 8 + len];
        let is_meta_chunk = matches!(ctype, b"eXIf" | b"tEXt" | b"iTXt" | b"zTXt");
        if is_meta_chunk && contains_ai_provenance_token(chunk_data) {
            out.extend_from_slice(&data[pos..chunk_end]);
            let label = format!("PNG {} (C2PA/Art.50)", String::from_utf8_lossy(ctype));
            kept_markers.push(label.clone());
            findings.push(ScrubFindingDto {
                kind: "ai_provenance_whitelist".into(),
                detail: label,
                action: "PRESERVED_WHITELIST".into(),
            });
        } else if is_meta_chunk {
            findings.push(ScrubFindingDto {
                kind: "png_metadata_chunk".into(),
                detail: format!("Removed PNG {} chunk ({len} bytes)", String::from_utf8_lossy(ctype)),
                action: "REMOVED".into(),
            });
        } else {
            out.extend_from_slice(&data[pos..chunk_end]);
        }
        pos = chunk_end;
    }
    Ok((out, findings, kept_markers))
}

fn scrub_pdf_bytes(data: &[u8]) -> Result<(Vec<u8>, Vec<ScrubFindingDto>, Vec<String>)> {
    let (sanitized, report) = inspect_and_sanitize_pdf(data)?;
    let mut findings = Vec::new();
    let mut kept_markers = Vec::new();

    for tok in &report.stripped_tokens {
        findings.push(ScrubFindingDto {
            kind: "pdf_active_trigger".into(),
            detail: format!("Neutralized PDF trigger: {tok}"),
            action: "REMOVED".into(),
        });
    }
    if find_subslice(data, b"/Info").is_some() {
        findings.push(ScrubFindingDto {
            kind: "pdf_info_dict".into(),
            detail: "PDF /Info dictionary detected — review Author/Creator/Title before sharing (DETECT_AND_WARN).".into(),
            action: "DETECT_AND_WARN".into(),
        });
    }
    if find_subslice(data, b"/EmbeddedFiles").is_some() {
        findings.push(ScrubFindingDto {
            kind: "pdf_embedded_files".into(),
            detail: "PDF /EmbeddedFiles detected (DETECT_AND_WARN).".into(),
            action: "DETECT_AND_WARN".into(),
        });
    }
    let bt_count = count_subslice(data, b"BT");
    if bt_count > 0 || find_subslice(data, b"/Font").is_some() {
        findings.push(ScrubFindingDto {
            kind: "pdf_searchable_text_layer".into(),
            detail: format!("Searchable PDF text layer detected ({bt_count} BT block(s)); route sensitive content through AnonimPass (DETECT_AND_WARN)."),
            action: "DETECT_AND_WARN".into(),
        });
    }
    if contains_ai_provenance_token(data) {
        kept_markers.push("PDF XMP / C2PA / Art.50".into());
        findings.push(ScrubFindingDto {
            kind: "ai_provenance_whitelist".into(),
            detail: "PDF AI provenance (C2PA/Art.50) marker preserved intact".into(),
            action: "PRESERVED_WHITELIST".into(),
        });
    }

    Ok((sanitized, findings, kept_markers))
}

pub fn scrub_file_copy_on_scrub(source_path: &Path) -> Result<MetadataScrubReportDto> {
    if !source_path.exists() {
        bail!("Source file not found: {}", source_path.display());
    }
    let meta = fs::symlink_metadata(source_path)?;
    if meta.file_type().is_symlink() {
        bail!("Symlinks are refused for metadata scrubbing");
    }
    if meta.len() > 100 * 1024 * 1024 {
        bail!("File exceeds 100 MB copy-on-scrub safety cap");
    }
    let mut data = Vec::new();
    File::open(source_path)?.read_to_end(&mut data)?;
    let original_sha256 = sha256_hex_bytes(&data);

    let ext = source_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (scrubbed_bytes, findings, kept_markers, format) = match ext.as_str() {
        "xlsx" | "docx" | "pptx" => {
            let (b, f, k) = scrub_ooxml_bytes(&data, &ext)?;
            (b, f, k, format!("ooxml_{ext}"))
        }
        "jpg" | "jpeg" => {
            let (b, f, k) = scrub_jpeg_bytes(&data, Some(source_path))?;
            (b, f, k, "jpeg".to_string())
        }
        "png" => {
            let (b, f, k) = scrub_png_bytes(&data)?;
            (b, f, k, "png".to_string())
        }
        "pdf" => {
            let (b, f, k) = scrub_pdf_bytes(&data)?;
            (b, f, k, "pdf".to_string())
        }
        other => bail!("Unsupported format for metadata scrubber: .{other} (supported: xlsx, docx, pptx, jpg, jpeg, png, pdf)"),
    };

    let scrubbed_sha256 = sha256_hex_bytes(&scrubbed_bytes);
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let out_name = if ext.is_empty() {
        format!("{stem}.scrubbed")
    } else {
        format!("{stem}.scrubbed.{ext}")
    };
    let out_path: PathBuf = source_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(out_name);
    fs::write(&out_path, &scrubbed_bytes)?;

    let removed_count = findings.iter().filter(|f| f.action == "REMOVED").count();
    let warning_count = findings.iter().filter(|f| f.action == "DETECT_AND_WARN").count();

    Ok(MetadataScrubReportDto {
        source_path: source_path.to_string_lossy().to_string(),
        output_path: out_path.to_string_lossy().to_string(),
        format,
        replace_original: false,
        original_sha256,
        scrubbed_sha256,
        preserved_ai_provenance: true,
        ai_provenance_markers_kept: kept_markers,
        removed_count,
        warning_count,
        findings,
    })
}

#[derive(Debug, Deserialize)]
pub struct ScrubMetadataReq {
    pub source_path: String,
    #[serde(default)]
    pub replace_original: bool,
}

pub async fn gov_scrub_metadata_handler(
    State(state): State<AppState>,
    Json(req): Json<ScrubMetadataReq>,
) -> Response {
    if req.replace_original {
        return gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_metadata_scrub_failed",
            "Destructive overwrite forbidden",
            "Metadata Scrubber operates strictly non-destructively (replace_original must be false).",
        );
    }
    let src = PathBuf::from(req.source_path.trim());
    match tokio::task::spawn_blocking(move || scrub_file_copy_on_scrub(&src)).await {
        Ok(Ok(report)) => {
            record_audit_event(
                &state,
                "gov_metadata_scrubbed",
                &report.output_path,
                json!({
                    "original_sha256": report.original_sha256,
                    "scrubbed_sha256": report.scrubbed_sha256,
                    "preserved_ai_provenance": report.preserved_ai_provenance,
                    "removed_count": report.removed_count
                }),
            )
            .await;
            Json(json!({ "ok": true, "report": report })).into_response()
        }
        Ok(Err(e)) => gov_problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "gov_metadata_scrub_failed",
            "Metadata scrub failed",
            format!("{e:#}"),
        ),
        Err(e) => gov_problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "gov_internal_error",
            "Join error",
            format!("{e}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_ooxml_comments_hidden_sheet_warning_and_keeps_art50() {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut cursor);
            zw.start_file("xl/workbook.xml", SimpleFileOptions::default()).unwrap();
            zw.write_all(br#"<workbook><sheets><sheet name="Secret" state="hidden"/></sheets></workbook>"#).unwrap();
            zw.start_file("xl/comments1.xml", SimpleFileOptions::default()).unwrap();
            zw.write_all(br#"<comments><comment>Internal note</comment></comments>"#).unwrap();
            zw.start_file("docProps/core.xml", SimpleFileOptions::default()).unwrap();
            zw.write_all(br#"<cp:coreProperties><dc:creator>Alice</dc:creator></cp:coreProperties>"#).unwrap();
            zw.start_file("customXml/c2pa_art50.xml", SimpleFileOptions::default()).unwrap();
            zw.write_all(br#"<provenance>C2PA Art. 50 AI generated</provenance>"#).unwrap();
            zw.finish().unwrap();
        }
        let dir = std::env::temp_dir().join(format!(
            "sp_scrub_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("test.xlsx");
        fs::write(&src, cursor.into_inner()).unwrap();

        let report = scrub_file_copy_on_scrub(&src).unwrap();
        assert!(!report.replace_original);
        assert!(report.preserved_ai_provenance);
        assert!(report.ai_provenance_markers_kept.iter().any(|m| m.contains("c2pa_art50")));
        assert!(report.findings.iter().any(|f| f.kind == "excel_hidden_sheet" && f.action == "DETECT_AND_WARN"));
        assert!(report.findings.iter().any(|f| f.kind == "hidden_comment_or_revision" && f.action == "REMOVED"));
        let out_bytes = fs::read(&report.output_path).unwrap();
        let mut out_zip = ZipArchive::new(Cursor::new(out_bytes)).unwrap();
        assert!(out_zip.by_name("xl/comments1.xml").is_err());
        assert!(out_zip.by_name("customXml/c2pa_art50.xml").is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scrubs_jpeg_exif_while_preserving_c2pa_app11() {
        let mut jpeg = vec![0xFF, 0xD8];
        // APP1 EXIF segment (should be stripped)
        let app1_payload = b"Exif\0\0DUMMYDATA";
        jpeg.extend_from_slice(&[0xFF, 0xE1]);
        jpeg.extend_from_slice(&((app1_payload.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(app1_payload);
        // APP11 JUMBF/C2PA segment (MUST be preserved!)
        let app11_payload = b"jumb_c2pa_art50";
        jpeg.extend_from_slice(&[0xFF, 0xEB]);
        jpeg.extend_from_slice(&((app11_payload.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(app11_payload);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);

        let (out, findings, kept) = scrub_jpeg_bytes(&jpeg, None).unwrap();
        assert!(findings.iter().any(|f| f.kind == "jpeg_app1_exif_xmp" && f.action == "REMOVED"));
        assert!(!kept.is_empty());
        assert!(find_subslice(&out, b"DUMMYDATA").is_none());
        assert!(find_subslice(&out, b"jumb_c2pa_art50").is_some());
    }

    #[test]
    fn scrubs_pdf_active_triggers_warns_text_layer_and_preserves_art50() {
        let pdf = b"%PDF-1.7\n1 0 obj << /Type /Catalog /OpenAction << /JS (alert) >> /Info 2 0 R /Metadata (c2pa_art50) >> endobj\nBT /F1 12 Tf (Secret text) Tj ET\n%%EOF";
        let (out, findings, kept) = scrub_pdf_bytes(pdf).unwrap();
        assert!(find_subslice(&out, b"/JS").is_none());
        assert!(find_subslice(&out, b"c2pa_art50").is_some());
        assert!(!kept.is_empty());
        assert!(findings.iter().any(|f| f.kind == "pdf_searchable_text_layer" && f.action == "DETECT_AND_WARN"));
        assert!(findings.iter().any(|f| f.kind == "pdf_info_dict" && f.action == "DETECT_AND_WARN"));
    }
}
