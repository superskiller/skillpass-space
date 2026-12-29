//! Email converter: RFC822 `.eml` via `mail-parser` and OLE2 Outlook `.msg` via `cfb`.

use std::io::{Cursor, Read};

use anyhow::Result;
use cfb::CompoundFile;
use mail_parser::{AddressList, MessageParser};

use crate::converters::html::convert_html_str;
use crate::converters::normalize_blank_lines;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo, is_ole2_magic};

pub struct EmailConverter;

impl DocumentConverter for EmailConverter {
    fn name(&self) -> &'static str {
        "email"
    }

    fn priority(&self) -> i32 {
        200
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        matches!(ext.as_str(), "eml" | "msg")
            || matches!(mime.as_str(), "message/rfc822" | "application/vnd.ms-outlook")
            || (ext == "msg" && is_ole2_magic(head))
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        _ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let ext = info.ext_clean();
        if ext == "msg" || (is_ole2_magic(data) && info.mime_clean() == "application/vnd.ms-outlook") {
            return parse_msg_ole2(data, info);
        }
        parse_eml(data, info)
    }
}

fn format_addr_list(list: Option<AddressList<'_>>) -> String {
    let Some(addr) = list else {
        return String::new();
    };
    let mut parts = Vec::new();
    for a in addr.iter() {
        match a {
            mail_parser::Address::Mailbox(m) => match (m.name(), m.address()) {
                (Some(n), Some(e)) => parts.push(format!("{n} <{e}>")),
                (None, Some(e)) => parts.push(e.to_string()),
                (Some(n), None) => parts.push(n.to_string()),
                (None, None) => {}
            },
            mail_parser::Address::Group(g) => {
                if let Some(name) = g.name() {
                    parts.push(name.to_string());
                }
            }
        }
    }
    parts.join(", ")
}

fn parse_eml(data: &[u8], info: &StreamInfo) -> Result<ConversionResult> {
    let msg = MessageParser::default()
        .parse(data)
        .ok_or_else(|| anyhow::anyhow!("failed to parse RFC822 .eml message"))?;
    let subject = msg.subject().unwrap_or("(No Subject)").to_string();
    let from = format_addr_list(msg.from());
    let to = format_addr_list(msg.to());
    let cc = format_addr_list(msg.cc());
    let date = msg
        .date()
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();

    let mut headers = Vec::new();
    if !from.is_empty() {
        headers.push(format!("- **From:** {from}"));
    }
    if !to.is_empty() {
        headers.push(format!("- **To:** {to}"));
    }
    if !cc.is_empty() {
        headers.push(format!("- **Cc:** {cc}"));
    }
    if !date.is_empty() {
        headers.push(format!("- **Date:** {date}"));
    }

    let body = if let Some(html) = msg.body_html(0) {
        convert_html_str(&html)
    } else if let Some(txt) = msg.body_text(0) {
        txt.trim().to_string()
    } else {
        String::new()
    };

    let mut sections = vec![format!("# {subject}")];
    if !headers.is_empty() {
        sections.push(headers.join("\n"));
    }
    if !body.is_empty() {
        sections.push(body);
    }

    let attachments: Vec<String> = msg
        .attachments()
        .filter_map(|att| att.attachment_name().map(|n| format!("- `{n}`")))
        .collect();
    if !attachments.is_empty() {
        sections.push(format!("## Attachments\n\n{}", attachments.join("\n")));
    }

    let mut res = ConversionResult::new("eml", normalize_blank_lines(&sections.join("\n\n")));
    res.title = Some(subject);
    if !from.is_empty() {
        res.metadata.insert("from".into(), from);
    }
    res.metadata
        .insert("attachments".into(), attachments.len().to_string());
    res.tags = vec!["eml".into(), "email".into()];
    let _ = info;
    Ok(res)
}

fn read_cfb_string(comp: &mut CompoundFile<Cursor<&[u8]>>, base_id: &str) -> Option<String> {
    let utf16_name = format!("__substg1.0_{base_id}001F");
    if let Ok(mut s) = comp.open_stream(&utf16_name) {
        let mut buf = Vec::new();
        if s.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
            let (cow, _, _) = encoding_rs::UTF_16LE.decode(&buf);
            let clean = cow.trim_end_matches('\0').trim().to_string();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    let ansi_name = format!("__substg1.0_{base_id}001E");
    if let Ok(mut s) = comp.open_stream(&ansi_name) {
        let mut buf = Vec::new();
        if s.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
            let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(&buf);
            let clean = cow.trim_end_matches('\0').trim().to_string();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

fn parse_msg_ole2(data: &[u8], info: &StreamInfo) -> Result<ConversionResult> {
    let mut comp = CompoundFile::open(Cursor::new(data))?;
    let subject = read_cfb_string(&mut comp, "0037").unwrap_or_else(|| "(No Subject)".into());
    let sender_name = read_cfb_string(&mut comp, "0C1A").unwrap_or_default();
    let sender_email = read_cfb_string(&mut comp, "0C1F").unwrap_or_default();
    let to = read_cfb_string(&mut comp, "0E04").unwrap_or_default();
    let cc = read_cfb_string(&mut comp, "0E03").unwrap_or_default();
    let plain_body = read_cfb_string(&mut comp, "1000").unwrap_or_default();

    let html_body = {
        let mut raw = None;
        for name in ["__substg1.0_10130102", "__substg1.0_1013001F", "__substg1.0_1013001E"] {
            if let Ok(mut s) = comp.open_stream(name) {
                let mut buf = Vec::new();
                if s.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
                    raw = Some(if name.ends_with("001F") {
                        encoding_rs::UTF_16LE.decode(&buf).0.into_owned()
                    } else {
                        String::from_utf8_lossy(&buf).into_owned()
                    });
                    break;
                }
            }
        }
        raw
    };

    let mut attachments = Vec::new();
    let entry_names: Vec<String> = comp
        .walk()
        .filter(|e| e.is_storage() && e.name().starts_with("__attach_version1.0_"))
        .map(|e| e.path().to_string_lossy().to_string())
        .collect();
    for apath in entry_names {
        let long_name = format!("{apath}/__substg1.0_3707001F");
        let short_name = format!("{apath}/__substg1.0_3704001F");
        for cand in [long_name, short_name] {
            if let Ok(mut s) = comp.open_stream(&cand) {
                let mut buf = Vec::new();
                if s.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
                    let (cow, _, _) = encoding_rs::UTF_16LE.decode(&buf);
                    let clean = cow.trim_end_matches('\0').trim().to_string();
                    if !clean.is_empty() {
                        attachments.push(format!("- `{clean}`"));
                        break;
                    }
                }
            }
        }
    }

    let mut headers = Vec::new();
    if !sender_name.is_empty() || !sender_email.is_empty() {
        let from = if !sender_name.is_empty() && !sender_email.is_empty() {
            format!("{sender_name} <{sender_email}>")
        } else {
            format!("{sender_name}{sender_email}")
        };
        headers.push(format!("- **From:** {from}"));
    }
    if !to.is_empty() {
        headers.push(format!("- **To:** {to}"));
    }
    if !cc.is_empty() {
        headers.push(format!("- **Cc:** {cc}"));
    }

    let body = if !plain_body.trim().is_empty() {
        plain_body
    } else if let Some(ref html) = html_body {
        convert_html_str(html)
    } else {
        String::new()
    };

    let mut sections = vec![format!("# {subject}")];
    if !headers.is_empty() {
        sections.push(headers.join("\n"));
    }
    if !body.is_empty() {
        sections.push(body);
    }
    if !attachments.is_empty() {
        sections.push(format!("## Attachments\n\n{}", attachments.join("\n")));
    }

    let mut res = ConversionResult::new("outlook_msg", normalize_blank_lines(&sections.join("\n\n")));
    res.title = Some(subject).or_else(|| info.filename.clone());
    res.metadata
        .insert("attachments".into(), attachments.len().to_string());
    res.tags = vec!["msg".into(), "email".into(), "outlook".into()];
    Ok(res)
}
