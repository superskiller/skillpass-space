//! HTML, XHTML, MHTML, Wikipedia & Bing SERP converter via `htmd`.

use anyhow::Result;

use crate::converters::{decode_text_smart, normalize_blank_lines};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct HtmlConverter;

fn extract_tag_text(html: &str, tag: &str) -> Option<String> {
    let low = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let start = low.find(&open)?;
    let after_open = html[start..].find('>')? + start + 1;
    let close = format!("</{tag}>");
    let end = low[after_open..].find(&close)? + after_open;
    let raw = html[after_open..end].trim();
    let cleaned = strip_html_tags(raw);
    if cleaned.is_empty() { None } else { Some(cleaned) }
}

pub fn strip_html_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    decode_html_entities(&out).trim().to_string()
}

pub fn decode_html_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

/// Extracts balanced inner HTML of a container starting at `open_marker` (e.g. `id="mw-content-text"`).
fn extract_element_by_marker<'a>(html: &'a str, marker: &str) -> Option<&'a str> {
    let pos = html.find(marker)?;
    let tag_start = html[..pos].rfind('<')?;
    let rest = &html[tag_start..];
    let after_gt = rest.find('>')? + 1;
    let tag_name = rest[1..]
        .split(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
        .next()
        .unwrap_or("div")
        .to_ascii_lowercase();
    let open_pat = format!("<{tag_name}");
    let close_pat = format!("</{tag_name}>");
    let body = &rest[after_gt..];
    let body_low = body.to_ascii_lowercase();
    let mut depth = 1usize;
    let mut idx = 0usize;
    while idx < body_low.len() {
        let next_open = body_low[idx..].find(&open_pat).map(|o| idx + o);
        let next_close = body_low[idx..].find(&close_pat).map(|c| idx + c);
        match (next_open, next_close) {
            (Some(o), Some(c)) if o < c => {
                let ch_after = body_low.as_bytes().get(o + open_pat.len()).copied();
                if matches!(ch_after, Some(b' ' | b'\t' | b'\n' | b'\r' | b'>' | b'/')) {
                    depth += 1;
                }
                idx = o + open_pat.len();
            }
            (_, Some(c)) => {
                depth -= 1;
                if depth == 0 {
                    return Some(&body[..c]);
                }
                idx = c + close_pat.len();
            }
            _ => break,
        }
    }
    Some(body)
}

fn is_wikipedia(html: &str, info: &StreamInfo) -> bool {
    if let Some(u) = &info.url
        && u.to_ascii_lowercase().contains("wikipedia.org/wiki/")
    {
        return true;
    }
    html.contains("id=\"mw-content-text\"") && html.contains("mw-parser-output")
}

fn is_bing_serp(html: &str, info: &StreamInfo) -> bool {
    if let Some(u) = &info.url
        && u.to_ascii_lowercase().contains("bing.com/search")
    {
        return true;
    }
    html.contains("id=\"b_results\"") && html.contains("class=\"b_algo\"")
}

fn extract_bing_serp_md(html: &str) -> Option<String> {
    let container = extract_element_by_marker(html, "id=\"b_results\"")?;
    let mut out = vec!["# Bing Search Results".to_string()];
    let mut idx = 0usize;
    for chunk in container.split("class=\"b_algo\"").skip(1).take(25) {
        let h2_html = extract_tag_text(chunk, "h2").unwrap_or_default();
        let href = chunk
            .find("href=\"")
            .and_then(|s| {
                let r = &chunk[s + 6..];
                r.find('"').map(|e| &r[..e])
            })
            .unwrap_or("");
        let snippet = extract_tag_text(chunk, "p").unwrap_or_default();
        if !h2_html.is_empty() {
            idx += 1;
            if href.starts_with("http") {
                out.push(format!("{idx}. **[{h2_html}]({href})**\n   {snippet}"));
            } else {
                out.push(format!("{idx}. **{h2_html}**\n   {snippet}"));
            }
        }
    }
    if idx == 0 { None } else { Some(out.join("\n\n")) }
}

fn extract_mhtml_html_part(raw: &str) -> &str {
    // Simple MIME multipart extractor for MHTML files.
    let low = raw.to_ascii_lowercase();
    if let Some(pos) = low.find("content-type: text/html") {
        let after = &raw[pos..];
        if let Some(sep) = after.find("\r\n\r\n") {
            let body = &after[sep + 4..];
            if let Some(end) = body.find("\r\n--") {
                return &body[..end];
            }
            return body;
        }
        if let Some(sep) = after.find("\n\n") {
            let body = &after[sep + 2..];
            if let Some(end) = body.find("\n--") {
                return &body[..end];
            }
            return body;
        }
    }
    raw
}

/// Public helper reused by EPUB, RSS, and Email HTML body conversion.
pub fn convert_html_str(html: &str) -> String {
    let converter = htmd::HtmlToMarkdown::builder()
        .skip_tags(vec!["script", "style", "noscript", "svg", "template"])
        .build();
    let md = converter
        .convert(html)
        .unwrap_or_else(|_| strip_html_tags(html));
    normalize_blank_lines(&md)
}

impl DocumentConverter for HtmlConverter {
    fn name(&self) -> &'static str {
        "html"
    }

    fn priority(&self) -> i32 {
        350
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        if matches!(ext.as_str(), "html" | "htm" | "xhtml" | "mhtml") {
            return true;
        }
        if matches!(
            mime.as_str(),
            "text/html" | "application/xhtml+xml" | "multipart/related"
        ) {
            return true;
        }
        let s = std::str::from_utf8(head)
            .unwrap_or("")
            .trim_start_matches('\u{feff}')
            .trim_start()
            .to_ascii_lowercase();
        s.starts_with("<!doctype html") || s.starts_with("<html")
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        _ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let raw = decode_text_smart(data, info.charset.as_deref());
        let html = if info.ext_clean() == "mhtml" {
            extract_mhtml_html_part(&raw)
        } else {
            &raw
        };
        let title = extract_tag_text(html, "title");

        if is_bing_serp(html, info)
            && let Some(serp_md) = extract_bing_serp_md(html)
        {
            let mut res = ConversionResult::new("bing_serp", serp_md);
            res.title = title;
            res.tags = vec!["html".into(), "bing_serp".into()];
            return Ok(res);
        }

        if is_wikipedia(html, info)
            && let Some(wiki_body) = extract_element_by_marker(html, "id=\"mw-content-text\"")
        {
            let mut body_md = convert_html_str(wiki_body);
            if let Some(ref t) = title {
                body_md = format!("# {t}\n\n{body_md}");
            }
            let mut res = ConversionResult::new("wikipedia", body_md);
            res.title = title;
            res.tags = vec!["html".into(), "wikipedia".into()];
            return Ok(res);
        }

        let body_html = extract_element_by_marker(html, "<body").unwrap_or(html);
        let mut md = convert_html_str(body_html);
        if let Some(ref t) = title
            && !md.starts_with(&format!("# {t}"))
            && !t.is_empty()
        {
            md = format!("# {t}\n\n{md}");
        }
        let mut res = ConversionResult::new(self.name(), md);
        res.title = title;
        res.tags.push("html".into());
        Ok(res)
    }
}
