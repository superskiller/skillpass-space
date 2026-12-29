//! RSS 2.0 and Atom feed converter using XXE-immune `quick-xml`.

use anyhow::Result;
use quick_xml::Reader;
use quick_xml::events::Event;

use crate::converters::html::convert_html_str;
use crate::converters::{decode_text_smart, normalize_blank_lines};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct RssConverter;

#[derive(Default)]
struct FeedEntry {
    title: String,
    link: String,
    date: String,
    summary: String,
}

fn local_name(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_ascii_lowercase()
}

impl DocumentConverter for RssConverter {
    fn name(&self) -> &'static str {
        "rss"
    }

    fn priority(&self) -> i32 {
        320
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        if matches!(ext.as_str(), "rss" | "atom")
            || matches!(mime.as_str(), "application/rss+xml" | "application/atom+xml")
        {
            return true;
        }
        let s = std::str::from_utf8(head)
            .unwrap_or("")
            .trim_start()
            .to_ascii_lowercase();
        (s.starts_with("<?xml") && (s.contains("<rss") || s.contains("<feed")))
            || s.starts_with("<rss")
            || s.starts_with("<feed")
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        _ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let xml = decode_text_smart(data, info.charset.as_deref());
        let mut reader = Reader::from_str(&xml);
        reader.config_mut().trim_text(true);

        let mut feed_title = String::new();
        let mut feed_desc = String::new();
        let mut entries: Vec<FeedEntry> = Vec::new();
        let mut cur_entry: Option<FeedEntry> = None;
        let mut cur_tag = String::new();
        let mut buf = Vec::new();

        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(ref e)) => {
                    let name = local_name(e.name().as_ref());
                    if name == "item" || name == "entry" {
                        cur_entry = Some(FeedEntry::default());
                    } else if name == "link"
                        && let Some(ref mut entry) = cur_entry
                    {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == "href"
                                && let Ok(v) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                && entry.link.is_empty()
                            {
                                entry.link = v.into_owned();
                            }
                        }
                    }
                    cur_tag = name;
                }
                Ok(Event::Empty(ref e)) => {
                    let name = local_name(e.name().as_ref());
                    if name == "link"
                        && let Some(ref mut entry) = cur_entry
                    {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == "href"
                                && let Ok(v) = attr.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                                && entry.link.is_empty()
                            {
                                entry.link = v.into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(e)) => {
                    let txt = e.as_ref().to_string();
                    assign_feed_text(&mut cur_entry, &cur_tag, &txt, &mut feed_title, &mut feed_desc);
                }
                Ok(Event::CData(e)) => {
                    let txt = e.as_ref().to_string();
                    assign_feed_text(&mut cur_entry, &cur_tag, &txt, &mut feed_title, &mut feed_desc);
                }
                Ok(Event::End(ref e)) => {
                    let name = local_name(e.name().as_ref());
                    if (name == "item" || name == "entry")
                        && let Some(entry) = cur_entry.take()
                    {
                        entries.push(entry);
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
            buf.clear();
        }

        let mut parts = Vec::new();
        if !feed_title.is_empty() {
            parts.push(format!("# {}", feed_title.trim()));
        }
        if !feed_desc.is_empty() {
            parts.push(convert_html_str(&feed_desc));
        }
        for entry in &entries {
            let mut block = Vec::new();
            let title = if entry.title.is_empty() { "Untitled" } else { entry.title.trim() };
            if !entry.link.is_empty() {
                block.push(format!("## [{title}]({})", entry.link.trim()));
            } else {
                block.push(format!("## {title}"));
            }
            if !entry.date.is_empty() {
                block.push(format!("*Published:* {}", entry.date.trim()));
            }
            if !entry.summary.is_empty() {
                block.push(convert_html_str(&entry.summary));
            }
            parts.push(block.join("\n\n"));
        }

        let mut res = ConversionResult::new(self.name(), normalize_blank_lines(&parts.join("\n\n")));
        res.title = (!feed_title.is_empty()).then_some(feed_title.trim().to_string());
        res.metadata.insert("entries".into(), entries.len().to_string());
        res.tags = vec!["feed".into(), "rss".into()];
        Ok(res)
    }
}

fn assign_feed_text(
    cur_entry: &mut Option<FeedEntry>,
    cur_tag: &str,
    txt: &str,
    feed_title: &mut String,
    feed_desc: &mut String,
) {
    if txt.trim().is_empty() {
        return;
    }
    if let Some(entry) = cur_entry.as_mut() {
        match cur_tag {
            "title" => entry.title.push_str(txt),
            "link" => entry.link.push_str(txt),
            "pubdate" | "published" | "updated" => {
                if entry.date.is_empty() {
                    entry.date.push_str(txt);
                }
            }
            "description" | "summary" | "content" | "encoded" => {
                if !entry.summary.is_empty() {
                    entry.summary.push('\n');
                }
                entry.summary.push_str(txt);
            }
            _ => {}
        }
    } else {
        match cur_tag {
            "title" => {
                if feed_title.is_empty() {
                    feed_title.push_str(txt);
                }
            }
            "description" | "subtitle" => {
                if feed_desc.is_empty() {
                    feed_desc.push_str(txt);
                }
            }
            _ => {}
        }
    }
}
