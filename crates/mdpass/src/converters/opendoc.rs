//! OpenDocument (`.odt`, `.odp`) converter via bounded `zip` + `quick-xml`.

use std::io::Cursor;

use anyhow::Result;
use quick_xml::Reader;
use quick_xml::events::Event;
use zip::ZipArchive;

use crate::converters::{format_gfm_table, normalize_blank_lines};
use crate::limits::read_zip_entry_bounded;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct OpenDocConverter;

impl DocumentConverter for OpenDocConverter {
    fn name(&self) -> &'static str {
        "opendoc"
    }

    fn priority(&self) -> i32 {
        130
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        matches!(ext.as_str(), "odt" | "odp")
            || matches!(
                mime.as_str(),
                "application/vnd.oasis.opendocument.text"
                    | "application/vnd.oasis.opendocument.presentation"
            )
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut archive = ZipArchive::new(Cursor::new(data))?;
        let title = ctx
            .with_budget(|b| read_zip_entry_bounded(&mut archive, "meta.xml", b))
            .ok()
            .and_then(|bytes| extract_meta_title(&String::from_utf8_lossy(&bytes)));

        let content_bytes =
            ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, "content.xml", b))?;
        let content_xml = String::from_utf8_lossy(&content_bytes);
        let md = parse_odf_content(&content_xml, info.ext_clean() == "odp", ctx.options.max_table_rows);

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&md));
        res.title = title.or_else(|| info.filename.clone());
        res.tags = vec![info.ext_clean(), "office_doc".into()];
        Ok(res)
    }
}

fn local_tag(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_string()
}

fn extract_meta_title(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_title = false;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) if local_tag(e.name().as_ref()) == "title" => in_title = true,
            Ok(Event::Text(ref e)) if in_title => {
                let s = e.as_ref().trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
            Ok(Event::End(ref e)) if local_tag(e.name().as_ref()) == "title" => in_title = false,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

fn parse_odf_content(xml: &str, is_presentation: bool, max_table_rows: usize) -> String {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut blocks = Vec::new();

    let mut page_num = 0usize;
    let mut in_heading = false;
    let mut heading_lvl = 1usize;
    let mut in_para = false;
    let mut cur_txt = String::new();
    let mut list_depth = 0usize;

    let mut in_table = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut cur_row: Vec<String> = Vec::new();
    let mut in_cell = false;
    let mut cell_buf = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let n = local_tag(e.name().as_ref());
                match n.as_str() {
                    "page" if is_presentation => {
                        page_num += 1;
                        blocks.push(format!("## Slide {page_num}"));
                    }
                    "list" => list_depth += 1,
                    "table" => {
                        in_table = true;
                        table_rows.clear();
                    }
                    "table-row" if in_table => cur_row.clear(),
                    "table-cell" if in_table => {
                        in_cell = true;
                        cell_buf.clear();
                    }
                    "h" => {
                        in_heading = true;
                        heading_lvl = 1;
                        for a in e.attributes().flatten() {
                            if a.key.as_ref().ends_with("outline-level")
                                && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            {
                                heading_lvl = v.parse::<usize>().unwrap_or(1).clamp(1, 6);
                            }
                        }
                        cur_txt.clear();
                    }
                    "p" => {
                        in_para = true;
                        cur_txt.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if (in_para || in_heading) && n == "s" {
                    cur_txt.push(' ');
                } else if (in_para || in_heading) && n == "line-break" {
                    cur_txt.push('\n');
                }
            }
            Ok(Event::Text(ref e)) if in_para || in_heading => {
                cur_txt.push_str(e.as_ref());
            }
            Ok(Event::End(ref e)) => {
                let n = local_tag(e.name().as_ref());
                match n.as_str() {
                    "list" => list_depth = list_depth.saturating_sub(1),
                    "h" => {
                        in_heading = false;
                        let t = cur_txt.trim();
                        if !t.is_empty() {
                            blocks.push(format!("{} {t}", "#".repeat(heading_lvl)));
                        }
                    }
                    "p" => {
                        in_para = false;
                        let t = cur_txt.trim();
                        if !t.is_empty() {
                            if in_cell {
                                if !cell_buf.is_empty() {
                                    cell_buf.push(' ');
                                }
                                cell_buf.push_str(t);
                            } else if list_depth > 0 {
                                let indent = "  ".repeat(list_depth.saturating_sub(1).min(5));
                                blocks.push(format!("{indent}- {t}"));
                            } else {
                                blocks.push(t.to_string());
                            }
                        }
                    }
                    "table-cell" if in_table => {
                        in_cell = false;
                        cur_row.push(cell_buf.trim().to_string());
                    }
                    "table-row" if in_table => {
                        if !cur_row.is_empty() {
                            table_rows.push(cur_row.clone());
                        }
                    }
                    "table" if in_table => {
                        in_table = false;
                        let tbl = format_gfm_table(&table_rows, max_table_rows);
                        if !tbl.is_empty() {
                            blocks.push(tbl);
                        }
                        table_rows.clear();
                    }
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
