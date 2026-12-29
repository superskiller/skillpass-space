//! EPUB e-book converter: `META-INF/container.xml` -> OPF metadata & spine -> XHTML chapters.

use std::collections::HashMap;
use std::io::Cursor;

use anyhow::{Context, Result};
use quick_xml::Reader;
use quick_xml::events::Event;
use zip::ZipArchive;

use crate::converters::html::convert_html_str;
use crate::converters::normalize_blank_lines;
use crate::limits::read_zip_entry_bounded;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct EpubConverter;

impl DocumentConverter for EpubConverter {
    fn name(&self) -> &'static str {
        "epub"
    }

    fn priority(&self) -> i32 {
        140
    }

    fn accepts(&self, info: &StreamInfo, _head: &[u8]) -> bool {
        info.ext_clean() == "epub" || info.mime_clean() == "application/epub+zip"
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut archive = ZipArchive::new(Cursor::new(data))?;
        let container_bytes = ctx
            .with_budget(|b| read_zip_entry_bounded(&mut archive, "META-INF/container.xml", b))
            .context("EPUB missing META-INF/container.xml")?;
        let opf_path = parse_container_opf(&String::from_utf8_lossy(&container_bytes))
            .ok_or_else(|| anyhow::anyhow!("EPUB container.xml missing rootfile full-path"))?;
        let opf_dir = opf_path
            .rsplit_once('/')
            .map(|(d, _)| d.to_string())
            .unwrap_or_default();

        let opf_bytes = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &opf_path, b))?;
        let opf = parse_opf(&String::from_utf8_lossy(&opf_bytes));

        let mut sections = Vec::new();
        let mut meta_lines = Vec::new();
        if let Some(ref t) = opf.title {
            sections.push(format!("# {t}"));
            meta_lines.push(format!("- **Title:** {t}"));
        }
        if let Some(ref c) = opf.creator {
            meta_lines.push(format!("- **Author:** {c}"));
        }
        if let Some(ref l) = opf.language {
            meta_lines.push(format!("- **Language:** {l}"));
        }
        if let Some(ref p) = opf.publisher {
            meta_lines.push(format!("- **Publisher:** {p}"));
        }
        if !meta_lines.is_empty() {
            sections.push(meta_lines.join("\n"));
        }

        let mut chapters = 0usize;
        for idref in &opf.spine {
            let Some(href) = opf.manifest.get(idref) else {
                continue;
            };
            let full = join_zip_path(&opf_dir, href);
            let Ok(ch_bytes) = ctx.with_budget(|b| read_zip_entry_bounded(&mut archive, &full, b)) else {
                continue;
            };
            let html = String::from_utf8_lossy(&ch_bytes);
            let ch_md = convert_html_str(&html);
            if !ch_md.trim().is_empty() {
                chapters += 1;
                sections.push(ch_md);
            }
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&sections.join("\n\n")));
        res.title = opf.title.clone().or_else(|| info.filename.clone());
        if let Some(c) = opf.creator {
            res.metadata.insert("author".into(), c);
        }
        if let Some(l) = opf.language {
            res.metadata.insert("language".into(), l);
        }
        res.metadata.insert("chapters".into(), chapters.to_string());
        res.tags = vec!["epub".into(), "ebook".into()];
        Ok(res)
    }
}

fn local_tag(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_ascii_lowercase()
}

fn parse_container_opf(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(ref e)) | Ok(Event::Start(ref e))
                if local_tag(e.name().as_ref()) == "rootfile" =>
            {
                for a in e.attributes().flatten() {
                    if a.key.as_ref() == "full-path"
                        && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    {
                        return Some(v.into_owned());
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    None
}

#[derive(Default)]
struct OpfData {
    title: Option<String>,
    creator: Option<String>,
    language: Option<String>,
    publisher: Option<String>,
    manifest: HashMap<String, String>,
    spine: Vec<String>,
}

fn parse_opf(xml: &str) -> OpfData {
    let mut out = OpfData::default();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_tag = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                cur_tag = local_tag(e.name().as_ref());
            }
            Ok(Event::Empty(ref e)) => {
                let n = local_tag(e.name().as_ref());
                if n == "item" {
                    let mut id = None;
                    let mut href = None;
                    for a in e.attributes().flatten() {
                        match a.key.as_ref() {
                            "id" => id = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()),
                            "href" => href = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()),
                            _ => {}
                        }
                    }
                    if let (Some(i), Some(h)) = (id, href) {
                        out.manifest.insert(i, h);
                    }
                } else if n == "itemref" {
                    for a in e.attributes().flatten() {
                        if a.key.as_ref() == "idref"
                            && let Ok(v) = a.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                        {
                            out.spine.push(v.into_owned());
                        }
                    }
                }
            }
            Ok(Event::Text(ref e)) => {
                let txt = e.as_ref().trim().to_string();
                if !txt.is_empty() {
                    match cur_tag.as_str() {
                        "title" if out.title.is_none() => out.title = Some(txt),
                        "creator" if out.creator.is_none() => out.creator = Some(txt),
                        "language" if out.language.is_none() => out.language = Some(txt),
                        "publisher" if out.publisher.is_none() => out.publisher = Some(txt),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(_)) => cur_tag.clear(),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn join_zip_path(dir: &str, href: &str) -> String {
    let clean_href = href.split('#').next().unwrap_or(href).trim_start_matches('/');
    if dir.is_empty() {
        clean_href.to_string()
    } else {
        format!("{dir}/{clean_href}")
    }
}
