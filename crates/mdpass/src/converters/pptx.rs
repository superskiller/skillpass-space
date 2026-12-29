//! PPTX converter: numerically sorted slides, bullet nesting, tables, speaker notes, optional image OCR.

use std::io::Cursor;
use std::path::Path;

use anyhow::Result;
use quick_xml::Reader;
use quick_xml::events::Event;
use zip::ZipArchive;

use crate::converters::{format_gfm_table, normalize_blank_lines};
use crate::limits::read_zip_entry_bounded;
use crate::ocr::extract_image_text_optional;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct PptxConverter;

fn slide_number(path: &str, prefix: &str) -> usize {
    path.strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(".xml"))
        .and_then(|n| n.parse::<usize>().ok())
        .unwrap_or(usize::MAX)
}

impl DocumentConverter for PptxConverter {
    fn name(&self) -> &'static str {
        "pptx"
    }

    fn priority(&self) -> i32 {
        110
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        info.ext_clean() == "pptx"
            || info.mime_clean()
                == "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut archive = ZipArchive::new(Cursor::new(data))?;
        let mut slide_names: Vec<String> = (0..archive.len())
            .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
            .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
            .collect();
        slide_names.sort_by_key(|n| slide_number(n, "ppt/slides/slide"));

        let mut sections = Vec::new();
        for sname in &slide_names {
            let num = slide_number(sname, "ppt/slides/slide");
            let Ok(bytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, sname, b)) else {
                continue;
            };
            let xml = String::from_utf8_lossy(&bytes);
            let mut slide_md = parse_slide_xml(&xml, ctx.options.max_table_rows);

            let notes_path = format!("ppt/notesSlides/notesSlide{num}.xml");
            if let Ok(nbytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &notes_path, b)) {
                let nxml = String::from_utf8_lossy(&nbytes);
                let notes_txt = parse_slide_xml(&nxml, ctx.options.max_table_rows);
                if !notes_txt.trim().is_empty() {
                    slide_md.push_str("\n\n### Notes\n\n");
                    slide_md.push_str(notes_txt.trim());
                }
            }

            sections.push(format!("<!-- Slide number: {num} -->\n\n## Slide {num}\n\n{slide_md}"));
        }

        let mut warnings = Vec::new();
        if ctx.options.enable_ocr {
            let mut media: Vec<String> = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("ppt/media/") && !n.ends_with('/'))
                .collect();
            media.sort();
            for mname in media.into_iter().take(20) {
                if let Ok(bytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &mname, b)) {
                    let ext = Path::new(&mname)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("png");
                    if let Some((txt, eng)) = extract_image_text_optional(&bytes, ext, ctx.options) {
                        sections.push(format!("### Embedded Image: `{mname}` ({eng})\n\n{txt}"));
                    }
                }
            }
        } else {
            let media_count = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("ppt/media/") && !n.ends_with('/'))
                .count();
            if media_count > 0 {
                warnings.push(format!(
                    "PPTX contains {media_count} embedded image(s); enable OCR to extract text from them"
                ));
            }
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&sections.join("\n\n")));
        res.title = info.filename.clone();
        res.metadata
            .insert("slides".into(), slide_names.len().to_string());
        res.warnings = warnings;
        res.tags = vec!["pptx".into(), "office_doc".into(), "presentation".into()];
        Ok(res)
    }
}

fn local_tag(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_string()
}

fn parse_slide_xml(xml: &str, max_table_rows: usize) -> String {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut blocks = Vec::new();

    let mut in_table = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut cur_row: Vec<String> = Vec::new();
    let mut in_cell = false;
    let mut cell_buf = String::new();

    let mut in_p = false;
    let mut p_txt = String::new();
    let mut p_lvl: usize = 0;
    let mut in_t = false;
    let mut is_title_shape = false;
    let mut has_bullet = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let n = local_tag(e.name().as_ref());
                match n.as_str() {
                    "sp" => is_title_shape = false,
                    "tbl" => {
                        in_table = true;
                        table_rows.clear();
                    }
                    "tr" if in_table => cur_row.clear(),
                    "tc" if in_table => {
                        in_cell = true;
                        cell_buf.clear();
                    }
                    "p" => {
                        in_p = true;
                        p_txt.clear();
                        p_lvl = 0;
                        has_bullet = false;
                    }
                    "pPr" if in_p => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref() == "lvl"
                                && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            {
                                p_lvl = v.parse().unwrap_or(0);
                            }
                        }
                    }
                    "t" => in_t = true,
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let n = local_tag(e.name().as_ref());
                match n.as_str() {
                    "ph" => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref() == "type"
                                && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                && matches!(v.as_ref(), "title" | "ctrTitle")
                            {
                                is_title_shape = true;
                            }
                        }
                    }
                    "pPr" if in_p => {
                        for a in e.attributes().flatten() {
                            if a.key.as_ref() == "lvl"
                                && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            {
                                p_lvl = v.parse().unwrap_or(0);
                            }
                        }
                    }
                    "buChar" | "buAutoNum" if in_p => has_bullet = true,
                    "br" if in_p => p_txt.push('\n'),
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) if in_t && in_p => {
                p_txt.push_str(e.as_ref());
            }
            Ok(Event::End(ref e)) => {
                let n = local_tag(e.name().as_ref());
                match n.as_str() {
                    "t" => in_t = false,
                    "p" => {
                        in_p = false;
                        let t = p_txt.trim();
                        if !t.is_empty() {
                            if in_cell {
                                if !cell_buf.is_empty() {
                                    cell_buf.push(' ');
                                }
                                cell_buf.push_str(t);
                            } else if is_title_shape && blocks.is_empty() {
                                blocks.push(format!("### {t}"));
                            } else if has_bullet || p_lvl > 0 {
                                let indent = "  ".repeat(p_lvl.min(5));
                                blocks.push(format!("{indent}- {t}"));
                            } else {
                                blocks.push(t.to_string());
                            }
                        }
                    }
                    "tc" if in_table => {
                        in_cell = false;
                        cur_row.push(cell_buf.trim().to_string());
                    }
                    "tr" if in_table => {
                        if !cur_row.is_empty() {
                            table_rows.push(cur_row.clone());
                        }
                    }
                    "tbl" if in_table => {
                        in_table = false;
                        let md_tbl = format_gfm_table(&table_rows, max_table_rows);
                        if !md_tbl.is_empty() {
                            blocks.push(md_tbl);
                        }
                        table_rows.clear();
                    }
                    "sp" => is_title_shape = false,
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    blocks.join("\n\n")
}
