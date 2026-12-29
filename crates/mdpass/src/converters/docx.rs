//! Rich DOCX converter via bounded `zip` + XXE-immune `quick-xml`.
//! Supports headings, bold/italic/strike, links, lists, GFM tables, OMML->LaTeX math,
//! footnotes/endnotes, and optional local OCR on embedded `word/media/*` images.

use std::collections::HashMap;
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

pub struct DocxConverter;

impl DocumentConverter for DocxConverter {
    fn name(&self) -> &'static str {
        "docx"
    }

    fn priority(&self) -> i32 {
        100
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        info.ext_clean() == "docx"
            || info.mime_clean()
                == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut archive = ZipArchive::new(Cursor::new(data))?;
        let rels = read_optional_xml(&mut archive, "word/_rels/document.xml.rels", ctx)
            .map(|x| parse_relationships(&x))
            .unwrap_or_default();
        let num_kinds = read_optional_xml(&mut archive, "word/numbering.xml", ctx)
            .map(|x| parse_numbering_kinds(&x))
            .unwrap_or_default();

        let doc_xml = ctx
            .with_budget(|b| read_zip_entry_bounded(&mut archive, "word/document.xml", b))?;
        let doc_str = String::from_utf8_lossy(&doc_xml);
        let mut body_md = parse_word_xml(&doc_str, &rels, &num_kinds, ctx.options.max_table_rows);

        if let Some(fn_xml) = read_optional_xml(&mut archive, "word/footnotes.xml", ctx) {
            let fn_md = parse_notes_xml(&fn_xml, "Footnote");
            if !fn_md.is_empty() {
                body_md.push_str("\n\n## Footnotes\n\n");
                body_md.push_str(&fn_md);
            }
        }
        if let Some(en_xml) = read_optional_xml(&mut archive, "word/endnotes.xml", ctx) {
            let en_md = parse_notes_xml(&en_xml, "Endnote");
            if !en_md.is_empty() {
                body_md.push_str("\n\n## Endnotes\n\n");
                body_md.push_str(&en_md);
            }
        }

        let mut warnings = Vec::new();
        let mut ocr_sections = Vec::new();
        if ctx.options.enable_ocr {
            let mut media_names: Vec<String> = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("word/media/") && !n.ends_with('/'))
                .collect();
            media_names.sort();
            for mname in media_names.into_iter().take(20) {
                if let Ok(bytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &mname, b)) {
                    let ext = Path::new(&mname)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("png");
                    if let Some((txt, eng)) = extract_image_text_optional(&bytes, ext, ctx.options) {
                        ocr_sections.push(format!("### Embedded Image: `{mname}` ({eng})\n\n{txt}"));
                    }
                }
            }
        } else {
            let media_count = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("word/media/") && !n.ends_with('/'))
                .count();
            if media_count > 0 {
                warnings.push(format!(
                    "DOCX contains {media_count} embedded image(s); enable OCR to extract text from them"
                ));
            }
        }
        if !ocr_sections.is_empty() {
            body_md.push_str("\n\n");
            body_md.push_str(&ocr_sections.join("\n\n"));
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&body_md));
        res.title = info.filename.clone();
        res.warnings = warnings;
        res.tags = vec!["docx".into(), "office_doc".into()];
        Ok(res)
    }
}

fn read_optional_xml(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    name: &str,
    ctx: &ConversionContext<'_>,
) -> Option<String> {
    let bytes = ctx
        .with_budget(|b| read_zip_entry_bounded(archive, name, b))
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn attr_val(e: &quick_xml::events::BytesStart<'_>, target: &str) -> Option<String> {
    for a in e.attributes().flatten() {
        let key = a.key.as_ref();
        if key == target || key.ends_with(target) {
            return a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned());
        }
    }
    None
}

fn parse_relationships(xml: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(ref e)) | Ok(Event::Start(ref e))
                if e.name().as_ref().ends_with("Relationship") =>
            {
                if let (Some(id), Some(target)) = (attr_val(e, "Id"), attr_val(e, "Target")) {
                    map.insert(id, target);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    map
}

fn parse_numbering_kinds(xml: &str) -> HashMap<String, bool> {
    // Maps numId -> is_ordered
    let mut abstract_fmt: HashMap<String, bool> = HashMap::new();
    let mut num_to_abs: HashMap<String, String> = HashMap::new();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_abs = String::new();
    let mut cur_num = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let name = e.name();
                if name.as_ref().ends_with("abstractNum") {
                    cur_abs = attr_val(e, "abstractNumId").unwrap_or_default();
                } else if name.as_ref().ends_with("num")
                    && !name.as_ref().ends_with("abstractNum")
                {
                    cur_num = attr_val(e, "numId").unwrap_or_default();
                }
            }
            Ok(Event::Empty(ref e)) => {
                let name = e.name();
                if name.as_ref().ends_with("numFmt") && !cur_abs.is_empty() {
                    let v = attr_val(e, "val").unwrap_or_default();
                    let ordered = matches!(v.as_str(), "decimal" | "lowerLetter" | "upperLetter" | "lowerRoman" | "upperRoman");
                    abstract_fmt.entry(cur_abs.clone()).or_insert(ordered);
                } else if name.as_ref().ends_with("abstractNumId") && !cur_num.is_empty() {
                    if let Some(aid) = attr_val(e, "val") {
                        num_to_abs.insert(cur_num.clone(), aid);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let name = e.name();
                if name.as_ref().ends_with("abstractNum") {
                    cur_abs.clear();
                } else if name.as_ref().ends_with("num")
                    && !name.as_ref().ends_with("abstractNum")
                {
                    cur_num.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    num_to_abs
        .into_iter()
        .map(|(nid, aid)| (nid, *abstract_fmt.get(&aid).unwrap_or(&false)))
        .collect()
}

fn parse_word_xml(
    xml: &str,
    rels: &HashMap<String, String>,
    num_kinds: &HashMap<String, bool>,
    max_table_rows: usize,
) -> String {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut blocks: Vec<String> = Vec::new();

    let mut in_table = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut cur_row: Vec<String> = Vec::new();
    let mut cur_cell_buf = String::new();
    let mut in_cell = false;

    let mut in_p = false;
    let mut p_text = String::new();
    let mut p_style = String::new();
    let mut p_num_id = String::new();
    let mut p_ilvl: usize = 0;

    let mut in_rpr = false;
    let mut r_bold = false;
    let mut r_italic = false;
    let mut r_strike = false;
    let mut r_code = false;
    let mut in_t = false;

    let mut cur_link_url: Option<String> = None;
    let mut cur_link_text = String::new();

    // OMML math stack
    let mut math_depth = 0usize;
    let mut math_is_block = false;
    let mut math_raw_xml = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if math_depth > 0 {
                    math_depth += 1;
                    math_raw_xml.push('<');
                    math_raw_xml.push_str(&n);
                    math_raw_xml.push('>');
                    buf.clear();
                    continue;
                }
                match n.as_str() {
                    "oMathPara" => {
                        math_depth = 1;
                        math_is_block = true;
                        math_raw_xml.clear();
                    }
                    "oMath" => {
                        math_depth = 1;
                        math_is_block = false;
                        math_raw_xml.clear();
                    }
                    "tbl" => {
                        in_table = true;
                        table_rows.clear();
                    }
                    "tr" if in_table => {
                        cur_row.clear();
                    }
                    "tc" if in_table => {
                        in_cell = true;
                        cur_cell_buf.clear();
                    }
                    "p" => {
                        in_p = true;
                        p_text.clear();
                        p_style.clear();
                        p_num_id.clear();
                        p_ilvl = 0;
                    }
                    "rPr" => {
                        in_rpr = true;
                        r_bold = false;
                        r_italic = false;
                        r_strike = false;
                        r_code = false;
                    }
                    "r" => {
                        r_bold = false;
                        r_italic = false;
                        r_strike = false;
                        r_code = false;
                    }
                    "hyperlink" => {
                        if let Some(rid) = attr_val(e, "id")
                            && let Some(target) = rels.get(&rid)
                        {
                            cur_link_url = Some(target.clone());
                            cur_link_text.clear();
                        }
                    }
                    "t" => {
                        in_t = true;
                    }
                    "footnoteReference" | "endnoteReference" => {
                        if let Some(id) = attr_val(e, "id") {
                            p_text.push_str(&format!("[^{id}]"));
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if math_depth > 0 {
                    buf.clear();
                    continue;
                }
                match n.as_str() {
                    "pStyle" if in_p => {
                        p_style = attr_val(e, "val").unwrap_or_default();
                    }
                    "numId" if in_p => {
                        p_num_id = attr_val(e, "val").unwrap_or_default();
                    }
                    "ilvl" if in_p => {
                        p_ilvl = attr_val(e, "val")
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0);
                    }
                    "b" | "bCs" if in_rpr => {
                        let v = attr_val(e, "val").unwrap_or_default();
                        r_bold = !matches!(v.as_str(), "0" | "false");
                    }
                    "i" | "iCs" if in_rpr => {
                        let v = attr_val(e, "val").unwrap_or_default();
                        r_italic = !matches!(v.as_str(), "0" | "false");
                    }
                    "strike" | "dstrike" if in_rpr => {
                        let v = attr_val(e, "val").unwrap_or_default();
                        r_strike = !matches!(v.as_str(), "0" | "false");
                    }
                    "rFonts" if in_rpr => {
                        let f = attr_val(e, "ascii").unwrap_or_default().to_ascii_lowercase();
                        if f.contains("mono") || f.contains("courier") || f.contains("consolas") {
                            r_code = true;
                        }
                    }
                    "br" if in_p => {
                        p_text.push('\n');
                    }
                    "tab" if in_p => {
                        p_text.push('\t');
                    }
                    "footnoteReference" | "endnoteReference" if in_p => {
                        if let Some(id) = attr_val(e, "id") {
                            p_text.push_str(&format!("[^{id}]"));
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) => {
                let txt = e.as_ref().to_string();
                if math_depth > 0 {
                    math_raw_xml.push_str(&txt);
                } else if in_t && in_p {
                    let formatted = style_run(&txt, r_bold, r_italic, r_strike, r_code);
                    if cur_link_url.is_some() {
                        cur_link_text.push_str(&txt);
                    } else {
                        p_text.push_str(&formatted);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if math_depth > 0 {
                    math_depth -= 1;
                    if math_depth == 0 {
                        let latex = omml_to_latex(&math_raw_xml);
                        if !latex.is_empty() {
                            if math_is_block {
                                p_text.push_str(&format!("\n$$\n{latex}\n$$\n"));
                            } else {
                                p_text.push_str(&format!("${latex}$"));
                            }
                        }
                        math_raw_xml.clear();
                    } else {
                        math_raw_xml.push_str("</");
                        math_raw_xml.push_str(&n);
                        math_raw_xml.push('>');
                    }
                    buf.clear();
                    continue;
                }
                match n.as_str() {
                    "t" => in_t = false,
                    "rPr" => in_rpr = false,
                    "hyperlink" => {
                        if let Some(url) = cur_link_url.take() {
                            let label = if cur_link_text.trim().is_empty() {
                                url.clone()
                            } else {
                                cur_link_text.trim().to_string()
                            };
                            p_text.push_str(&format!("[{label}]({url})"));
                            cur_link_text.clear();
                        }
                    }
                    "p" => {
                        in_p = false;
                        let line = format_paragraph(&p_text, &p_style, &p_num_id, p_ilvl, num_kinds);
                        if in_cell {
                            if !line.is_empty() {
                                if !cur_cell_buf.is_empty() {
                                    cur_cell_buf.push(' ');
                                }
                                cur_cell_buf.push_str(line.trim());
                            }
                        } else if !line.is_empty() {
                            blocks.push(line);
                        }
                    }
                    "tc" if in_table => {
                        in_cell = false;
                        cur_row.push(cur_cell_buf.trim().to_string());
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

fn parse_notes_xml(xml: &str, _kind: &str) -> String {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut notes = Vec::new();
    let mut cur_id = String::new();
    let mut cur_txt = String::new();
    let mut in_t = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if n == "footnote" || n == "endnote" {
                    let id = attr_val(e, "id").unwrap_or_default();
                    if id != "-1" && id != "0" {
                        cur_id = id;
                        cur_txt.clear();
                    }
                } else if n == "t" {
                    in_t = true;
                }
            }
            Ok(Event::Text(ref e)) if in_t && !cur_id.is_empty() => {
                cur_txt.push_str(e.as_ref());
            }
            Ok(Event::End(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if n == "t" {
                    in_t = false;
                } else if (n == "footnote" || n == "endnote") && !cur_id.is_empty() {
                    let t = cur_txt.trim();
                    if !t.is_empty() {
                        notes.push(format!("[^{cur_id}]: {t}"));
                    }
                    cur_id.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    notes.join("\n")
}

fn local_tag(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_string()
}

fn style_run(txt: &str, bold: bool, italic: bool, strike: bool, code: bool) -> String {
    let trimmed = txt.trim();
    if trimmed.is_empty() {
        return txt.to_string();
    }
    let lead_ws = &txt[..txt.len() - txt.trim_start().len()];
    let trail_ws = &txt[txt.trim_end().len()..];
    let mut inner = trimmed.to_string();
    if code {
        inner = format!("`{inner}`");
    } else {
        if strike {
            inner = format!("~~{inner}~~");
        }
        if bold && italic {
            inner = format!("***{inner}***");
        } else if bold {
            inner = format!("**{inner}**");
        } else if italic {
            inner = format!("*{inner}*");
        }
    }
    format!("{lead_ws}{inner}{trail_ws}")
}

fn format_paragraph(
    raw: &str,
    style: &str,
    num_id: &str,
    ilvl: usize,
    num_kinds: &HashMap<String, bool>,
) -> String {
    let txt = raw.trim();
    if txt.is_empty() {
        return String::new();
    }
    let s_low = style.to_ascii_lowercase();
    let heading_level = if s_low == "title" || s_low == "heading1" || s_low == "cmsheading1" || s_low == "1" {
        Some(1)
    } else if s_low == "subtitle" || s_low == "heading2" || s_low == "2" {
        Some(2)
    } else if s_low == "heading3" || s_low == "3" {
        Some(3)
    } else if s_low == "heading4" || s_low == "4" {
        Some(4)
    } else if s_low == "heading5" || s_low == "5" {
        Some(5)
    } else if s_low == "heading6" || s_low == "6" {
        Some(6)
    } else {
        None
    };

    if let Some(lvl) = heading_level {
        let hashes = "#".repeat(lvl);
        return format!("{hashes} {txt}");
    }
    if !num_id.is_empty() && num_id != "0" {
        let indent = "  ".repeat(ilvl.min(6));
        let ordered = *num_kinds.get(num_id).unwrap_or(&false);
        return if ordered {
            format!("{indent}1. {txt}")
        } else {
            format!("{indent}- {txt}")
        };
    }
    txt.to_string()
}

/// Converts simplified stripped OMML XML (`<f><num>..</num><den>..</den></f>`, `<sSup>`, `<sSub>`, `<rad>`, `<t>`) to LaTeX.
pub fn omml_to_latex(raw: &str) -> String {
    let mut s = raw.to_string();
    // Fractions: <f>...<num>A</num><den>B</den></f>
    s = replace_omml_pair(&s, "f", "num", "den", |a, b| format!("\\frac{{{a}}}{{{b}}}"));
    // Superscripts: <sSup>...<e>A</e><sup>B</sup></sSup>
    s = replace_omml_pair(&s, "sSup", "e", "sup", |a, b| format!("{a}^{{{b}}}"));
    // Subscripts: <sSub>...<e>A</e><sub>B</sub></sSub>
    s = replace_omml_pair(&s, "sSub", "e", "sub", |a, b| format!("{a}_{{{b}}}"));
    // Radicals: <rad>...<e>A</e></rad>
    s = replace_omml_single(&s, "rad", "e", |a| format!("\\sqrt{{{a}}}"));
    // N-ary operators: <nary>...<sub>A</sub><sup>B</sup><e>C</e></nary>
    s = replace_omml_nary(&s);
    // Strip remaining tags.
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.trim().to_string()
}

fn extract_inner_tag<'a>(src: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = src.find(&open)? + open.len();
    let end = src[start..].find(&close)? + start;
    Some(&src[start..end])
}

fn replace_omml_pair(
    input: &str,
    outer: &str,
    first_tag: &str,
    second_tag: &str,
    fmt: impl Fn(&str, &str) -> String,
) -> String {
    let open = format!("<{outer}>");
    let close = format!("</{outer}>");
    let mut cur = input.to_string();
    for _ in 0..32 {
        let Some(start) = cur.find(&open) else { break };
        let Some(rel_end) = cur[start..].find(&close) else { break };
        let end = start + rel_end + close.len();
        let inner = &cur[start + open.len()..start + rel_end];
        let a = extract_inner_tag(inner, first_tag).unwrap_or("");
        let b = extract_inner_tag(inner, second_tag).unwrap_or("");
        let repl = fmt(a.trim(), b.trim());
        cur.replace_range(start..end, &repl);
    }
    cur
}

fn replace_omml_single(
    input: &str,
    outer: &str,
    inner_tag: &str,
    fmt: impl Fn(&str) -> String,
) -> String {
    let open = format!("<{outer}>");
    let close = format!("</{outer}>");
    let mut cur = input.to_string();
    for _ in 0..32 {
        let Some(start) = cur.find(&open) else { break };
        let Some(rel_end) = cur[start..].find(&close) else { break };
        let end = start + rel_end + close.len();
        let inner = &cur[start + open.len()..start + rel_end];
        let a = extract_inner_tag(inner, inner_tag).unwrap_or(inner);
        let repl = fmt(a.trim());
        cur.replace_range(start..end, &repl);
    }
    cur
}

fn replace_omml_nary(input: &str) -> String {
    let open = "<nary>";
    let close = "</nary>";
    let mut cur = input.to_string();
    for _ in 0..16 {
        let Some(start) = cur.find(open) else { break };
        let Some(rel_end) = cur[start..].find(close) else { break };
        let end = start + rel_end + close.len();
        let inner = &cur[start + open.len()..start + rel_end];
        let sub = extract_inner_tag(inner, "sub").unwrap_or("").trim();
        let sup = extract_inner_tag(inner, "sup").unwrap_or("").trim();
        let e = extract_inner_tag(inner, "e").unwrap_or("").trim();
        let mut repl = "\\sum".to_string();
        if !sub.is_empty() {
            repl.push_str(&format!("_{{{sub}}}"));
        }
        if !sup.is_empty() {
            repl.push_str(&format!("^{{{sup}}}"));
        }
        if !e.is_empty() {
            repl.push(' ');
            repl.push_str(e);
        }
        cur.replace_range(start..end, &repl);
    }
    cur
}
