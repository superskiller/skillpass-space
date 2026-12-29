//! PDF converter using `lopdf` + `pdf-extract` guarded by `PdfLimits`.
//! Extracts metadata, per-page text, detects scanned/sparse PDFs (`ocr_candidate`),
//! and optionally runs local OCR (`pdftoppm` or embedded JPEG/PNG streams).

use anyhow::Result;
use lopdf::{Document, Object};

use crate::converters::normalize_blank_lines;
use crate::limits::{LimitError, truncate_chars};
use crate::ocr::{extract_image_text_optional, render_pdf_pages_png};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo, is_pdf_magic};

pub struct PdfConverter;

impl DocumentConverter for PdfConverter {
    fn name(&self) -> &'static str {
        "pdf"
    }

    fn priority(&self) -> i32 {
        150
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        info.ext_clean() == "pdf"
            || matches!(info.mime_clean().as_str(), "application/pdf" | "application/x-pdf")
            || is_pdf_magic(head)
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let lim = &ctx.options.pdf_limits;
        if data.len() > lim.max_input_bytes {
            return Err(LimitError::Pdf(format!(
                "input size {} exceeds limit {} bytes",
                data.len(),
                lim.max_input_bytes
            ))
            .into());
        }

        let mut title: Option<String> = None;
        let mut metadata = std::collections::BTreeMap::new();
        let mut warnings = Vec::new();
        let mut page_texts: Vec<String> = Vec::new();
        let mut total_chars = 0usize;
        let mut page_count = 0usize;
        let mut embedded_images: Vec<(Vec<u8>, &'static str)> = Vec::new();

        if let Ok(doc) = Document::load_mem(data) {
            let pages = doc.get_pages();
            page_count = pages.len();
            metadata.insert("pages".into(), page_count.to_string());

            if let Ok(info_dict) = doc
                .trailer
                .get(b"Info")
                .and_then(|o| doc.dereference(o))
                .and_then(|(_, o)| o.as_dict())
            {
                for (key, label) in [
                    (b"Title".as_slice(), "title"),
                    (b"Author".as_slice(), "author"),
                    (b"Subject".as_slice(), "subject"),
                    (b"Creator".as_slice(), "creator"),
                ] {
                    if let Ok(val) = info_dict.get(key)
                        && let Some(s) = pdf_obj_to_string(val)
                        && !s.trim().is_empty()
                    {
                        if label == "title" {
                            title = Some(s.trim().to_string());
                        }
                        metadata.insert(label.into(), s.trim().to_string());
                    }
                }
            }

            let mut page_nums: Vec<u32> = pages.keys().copied().collect();
            page_nums.sort();

            for pnum in page_nums {
                if total_chars >= lim.max_total_chars {
                    warnings.push(format!(
                        "PDF total character limit ({}) reached; remaining pages omitted",
                        lim.max_total_chars
                    ));
                    break;
                }
                if let Ok(raw_txt) = doc.extract_text(&[pnum]) {
                    let trimmed = raw_txt.trim();
                    if !trimmed.is_empty() {
                        let (bounded, was_cut) = truncate_chars(trimmed, lim.max_chars_per_page);
                        if was_cut {
                            warnings.push(format!(
                                "Page {pnum} truncated at {} chars",
                                lim.max_chars_per_page
                            ));
                        }
                        let rem = lim.max_total_chars.saturating_sub(total_chars);
                        let (final_p, _) = truncate_chars(&bounded, rem);
                        total_chars += final_p.chars().count();
                        page_texts.push(final_p);
                    }
                }
            }

            if ctx.options.enable_ocr {
                for obj in doc.objects.values() {
                    if embedded_images.len() >= 12 {
                        break;
                    }
                    if let Object::Stream(stream) = obj
                        && let Ok(sub) = stream.dict.get(b"Subtype")
                        && sub.as_name().ok() == Some(b"Image".as_slice())
                        && let Ok(filter) = stream.dict.get(b"Filter")
                        && filter.as_name().ok() == Some(b"DCTDecode".as_slice())
                        && stream.content.len() >= 1024
                    {
                        embedded_images.push((stream.content.clone(), "jpg"));
                    }
                }
            }
        }

        // If lopdf extracted sparse/garbled text (common with complex CMap/ToUnicode Hungarian fonts),
        // try `pdf-extract` cleanly (catching panics from malformed PDFs).
        let threshold = 40 * page_count.clamp(1, 5);
        if total_chars < threshold {
            let data_copy = data.to_vec();
            let fallback = std::panic::catch_unwind(move || {
                pdf_extract::extract_text_from_mem(&data_copy).ok()
            })
            .ok()
            .flatten();
            if let Some(txt) = fallback {
                let clean = txt.trim();
                if clean.chars().count() > total_chars {
                    let (bounded, cut) = truncate_chars(clean, lim.max_total_chars);
                    if cut {
                        warnings.push(format!(
                            "pdf-extract output truncated at {} chars",
                            lim.max_total_chars
                        ));
                    }
                    total_chars = bounded.chars().count();
                    page_texts = vec![bounded];
                }
            }
        }

        let mut ocr_candidate = total_chars < 40 * page_count.clamp(1, 5);
        let mut ocr_blocks = Vec::new();
        if ocr_candidate && ctx.options.enable_ocr {
            // Try rendering pages via pdftoppm first for highest fidelity.
            let rendered = render_pdf_pages_png(data, page_count.clamp(1, 10));
            if !rendered.is_empty() {
                for (i, png) in rendered.iter().enumerate() {
                    if let Some((txt, eng)) = extract_image_text_optional(png, "png", ctx.options) {
                        ocr_blocks.push(format!("### OCR Page {} ({eng})\n\n{txt}", i + 1));
                    }
                }
            } else {
                for (i, (img, ext)) in embedded_images.iter().enumerate() {
                    if let Some((txt, eng)) = extract_image_text_optional(img, ext, ctx.options) {
                        ocr_blocks.push(format!("### Embedded Image OCR {} ({eng})\n\n{txt}", i + 1));
                    }
                }
            }
            if !ocr_blocks.is_empty() {
                ocr_candidate = false;
            }
        }

        let mut sections = Vec::new();
        let display_title = title
            .clone()
            .unwrap_or_else(|| info.display_name().to_string());
        if !display_title.is_empty() {
            sections.push(format!("# {display_title}"));
        }

        if !page_texts.is_empty() {
            if page_texts.len() == 1 {
                sections.push(page_texts[0].clone());
            } else {
                for (i, pt) in page_texts.iter().enumerate() {
                    sections.push(format!("## Page {}\n\n{pt}", i + 1));
                }
            }
        }
        if !ocr_blocks.is_empty() {
            sections.push(ocr_blocks.join("\n\n"));
        }
        if page_texts.is_empty() && ocr_blocks.is_empty() {
            sections.push(
                "_Scanned or image-based PDF (`ocr_candidate`). Enable local OCR (Tesseract / Ollama Vision) to transcribe._"
                    .into(),
            );
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&sections.join("\n\n")));
        res.title = title.or_else(|| info.filename.clone());
        res.metadata = metadata;
        res.warnings = warnings;
        res.ocr_candidate = ocr_candidate;
        res.tags = vec!["pdf".into()];
        if ocr_candidate {
            res.tags.push("ocr_candidate".into());
        }
        Ok(res)
    }
}

fn pdf_obj_to_string(obj: &Object) -> Option<String> {
    match obj {
        Object::String(bytes, _) => {
            if bytes.starts_with(&[0xFE, 0xFF]) {
                let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
                Some(cow.into_owned())
            } else if let Ok(s) = std::str::from_utf8(bytes) {
                Some(s.to_string())
            } else {
                let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
                Some(cow.into_owned())
            }
        }
        _ => None,
    }
}
