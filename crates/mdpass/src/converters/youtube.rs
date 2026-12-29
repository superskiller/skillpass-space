//! YouTube URL metadata & caption extractor (only invoked when `allow_network=true` & SSRF-checked).

use anyhow::{Result, bail};
use quick_xml::Reader;
use quick_xml::events::Event;
use url::Url;

use crate::converters::html::decode_html_entities;
use crate::limits::{build_http_client, validate_url_ssrf};
use crate::{ConversionResult, MdPassOptions};

pub fn is_youtube_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    h == "youtu.be" || h == "youtube.com" || h.ends_with(".youtube.com")
}

pub fn extract_video_id(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if host == "youtu.be" {
        return url
            .path_segments()?
            .next()
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    if let Some((_, v)) = url.query_pairs().find(|(k, _)| k == "v")
        && !v.is_empty()
    {
        return Some(v.into_owned());
    }
    let segs: Vec<_> = url.path_segments()?.collect();
    if segs.len() >= 2 && matches!(segs[0], "shorts" | "embed" | "live") {
        return Some(segs[1].to_string());
    }
    None
}

fn parse_caption_xml(xml: &str) -> String {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut lines = Vec::new();
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Text(e)) => {
                let dec = decode_html_entities(e.as_ref());
                let trimmed = dec.trim();
                if !trimmed.is_empty() {
                    lines.push(trimmed.to_string());
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    lines.join(" ")
}

pub fn fetch_youtube_markdown(raw_url: &str, opts: &MdPassOptions) -> Result<ConversionResult> {
    if !opts.allow_network {
        bail!("network access is disabled for YouTube fetch");
    }
    let valid = validate_url_ssrf(raw_url)?;
    let video_id = extract_video_id(valid.as_str())
        .ok_or_else(|| anyhow::anyhow!("could not extract YouTube video ID from {valid}"))?;
    let client = build_http_client(20, true)?;

    // Fetch public oEmbed metadata.
    let oembed_url = format!(
        "https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={video_id}&format=json"
    );
    let mut title = format!("YouTube Video ({video_id})");
    let mut author = String::new();
    if validate_url_ssrf(&oembed_url).is_ok()
        && let Ok(resp) = client.get(&oembed_url).send()
        && resp.status().is_success()
        && let Ok(v) = resp.json::<serde_json::Value>()
    {
        if let Some(t) = v.get("title").and_then(|x| x.as_str()) {
            title = t.to_string();
        }
        if let Some(a) = v.get("author_name").and_then(|x| x.as_str()) {
            author = a.to_string();
        }
    }

    // Attempt to fetch watch page and extract caption track URL if present.
    let mut transcript = String::new();
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    if validate_url_ssrf(&watch_url).is_ok()
        && let Ok(resp) = client.get(&watch_url).send()
        && resp.status().is_success()
        && let Ok(html) = resp.text()
        && let Some(pos) = html.find("\"captionTracks\":[")
        && let Some(url_start) = html[pos..].find("\"baseUrl\":\"")
    {
        let r = &html[pos + url_start + 11..];
        if let Some(url_end) = r.find('"') {
            let cap_url = r[..url_end]
                .replace("\\u0026", "&")
                .replace("\\/", "/");
            if validate_url_ssrf(&cap_url).is_ok()
                && let Ok(cresp) = client.get(&cap_url).send()
                && cresp.status().is_success()
                && let Ok(xml) = cresp.text()
            {
                transcript = parse_caption_xml(&xml);
            }
        }
    }

    let mut md = vec![format!("# {title}")];
    let mut meta = vec![format!("- **URL:** {watch_url}")];
    if !author.is_empty() {
        meta.push(format!("- **Author:** {author}"));
    }
    md.push(meta.join("\n"));
    if !transcript.is_empty() {
        md.push(format!("## Transcript\n\n{transcript}"));
    } else {
        md.push("_No public captions/transcript available for this video._".into());
    }

    let mut res = ConversionResult::new("youtube", md.join("\n\n"));
    res.title = Some(title);
    res.metadata.insert("video_id".into(), video_id);
    res.tags = vec!["youtube".into(), "video".into()];
    Ok(res)
}
