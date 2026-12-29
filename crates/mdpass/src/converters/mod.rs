//! Built-in MDPass converters ordered by priority (lower runs first).

use std::sync::Arc;

use crate::DocumentConverter;

pub mod audio;
pub mod csv_tsv;
pub mod docx;
pub mod email;
pub mod epub;
pub mod html;
pub mod image_conv;
pub mod ipynb;
pub mod opendoc;
pub mod pdf;
pub mod plain_text;
pub mod pptx;
pub mod rss;
pub mod rtf_doc;
pub mod spreadsheet;
pub mod youtube;
pub mod zip_archive;

/// Shared helper to escape a table cell for GFM Markdown tables.
pub fn escape_md_cell(s: &str) -> String {
    s.replace('\r', " ")
        .replace('\n', " ")
        .replace('|', "\\|")
        .trim()
        .to_string()
}

/// Shared helper to format rows as a GFM Markdown table.
pub fn format_gfm_table(rows: &[Vec<String>], max_rows: usize) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let limit = max_rows.max(1);
    let shown = &rows[..rows.len().min(limit)];
    let cols = shown.iter().map(|r| r.len()).max().unwrap_or(1).max(1);
    let mut out = Vec::with_capacity(shown.len() + 2);
    for (i, r) in shown.iter().enumerate() {
        let mut padded: Vec<String> = r.iter().map(|c| escape_md_cell(c)).collect();
        padded.resize(cols, String::new());
        out.push(format!("| {} |", padded.join(" | ")));
        if i == 0 {
            let sep = vec!["---"; cols].join(" | ");
            out.push(format!("| {sep} |"));
        }
    }
    if rows.len() > limit {
        out.push(format!(
            "\n_... (truncated after {limit} of {} rows)_",
            rows.len()
        ));
    }
    out.join("\n")
}

/// Decode bytes as UTF-8, UTF-16LE/BE BOM, or Windows-1250 (Hungarian-friendly fallback).
pub fn decode_text_smart(bytes: &[u8], charset_hint: Option<&str>) -> String {
    if let Some(hint) = charset_hint
        && let Some(enc) = encoding_rs::Encoding::for_label(hint.trim().as_bytes())
    {
        let (cow, _, _) = enc.decode(bytes);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // Windows-1250 preserves Central European / Hungarian ő/ű/á/é/í/ó/ö/ú/ü properly.
    let (cow, _, had_errors) = encoding_rs::WINDOWS_1250.decode(bytes);
    if !had_errors {
        return cow.into_owned();
    }
    let (cow2, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
    cow2.into_owned()
}

/// Collapse excessive blank lines (max 2 consecutive newlines).
pub fn normalize_blank_lines(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut blank_run = 0usize;
    for line in input.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.is_empty() {
            blank_run += 1;
            if blank_run <= 1 && !out.is_empty() {
                out.push('\n');
            }
        } else {
            blank_run = 0;
            out.push_str(trimmed_end);
            out.push('\n');
        }
    }
    out.trim().to_string()
}

/// Returns the default ordered list of all built-in converters.
pub fn default_converters() -> Vec<Arc<dyn DocumentConverter>> {
    vec![
        // Specific container formats run BEFORE generic zip!
        Arc::new(docx::DocxConverter),
        Arc::new(pptx::PptxConverter),
        Arc::new(spreadsheet::SpreadsheetConverter),
        Arc::new(opendoc::OpenDocConverter),
        Arc::new(epub::EpubConverter),
        Arc::new(pdf::PdfConverter),
        Arc::new(email::EmailConverter),
        Arc::new(rtf_doc::RtfDocConverter),
        Arc::new(ipynb::IpynbConverter),
        Arc::new(rss::RssConverter),
        Arc::new(html::HtmlConverter),
        Arc::new(csv_tsv::CsvTsvConverter),
        Arc::new(image_conv::ImageConverter),
        Arc::new(audio::AudioConverter),
        Arc::new(zip_archive::ZipConverter),
        Arc::new(plain_text::PlainTextConverter),
    ]
}
