//! RTF (pure-Rust Unicode / Windows-1250 parser) & legacy `.doc` (OLE2 `cfb` + macOS `textutil` fallback).

use std::io::{Cursor, Read};

use anyhow::Result;
use cfb::CompoundFile;

use crate::converters::normalize_blank_lines;
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo, is_ole2_magic};

pub struct RtfDocConverter;

impl DocumentConverter for RtfDocConverter {
    fn name(&self) -> &'static str {
        "rtf_doc"
    }

    fn priority(&self) -> i32 {
        220
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        let ext = info.ext_clean();
        matches!(ext.as_str(), "rtf" | "doc")
            || info.mime_clean() == "application/rtf"
            || info.mime_clean() == "application/msword"
            || head.starts_with(b"{\\rtf")
            || (ext == "doc" && is_ole2_magic(head))
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let ext = info.ext_clean();
        if ext == "rtf" || data.starts_with(b"{\\rtf") {
            let txt = parse_rtf_bytes(data);
            let mut res = ConversionResult::new("rtf", normalize_blank_lines(&txt));
            res.title = info.filename.clone();
            res.tags = vec!["rtf".into(), "office_doc".into()];
            return Ok(res);
        }

        // Legacy `.doc`: try macOS `textutil` when converting from an on-disk path.
        #[cfg(target_os = "macos")]
        {
            if let Some(p) = ctx.source_path
                && let Ok(out) = std::process::Command::new("textutil")
                    .args(["-convert", "txt", "-stdout"])
                    .arg(p)
                    .output()
                && out.status.success()
            {
                let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !txt.is_empty() {
                    let mut res = ConversionResult::new("doc_textutil", normalize_blank_lines(&txt));
                    res.title = info.filename.clone();
                    res.tags = vec!["doc".into(), "office_doc".into()];
                    return Ok(res);
                }
            }
        }
        let _ = ctx;

        let txt = extract_doc_ole2_text(data);
        let md = if txt.trim().is_empty() {
            format!("# {}\n\n_Empty or protected legacy Word (.doc) file._", info.display_name())
        } else {
            normalize_blank_lines(&txt)
        };
        let mut res = ConversionResult::new("doc_ole2", md);
        res.title = info.filename.clone();
        res.tags = vec!["doc".into(), "office_doc".into()];
        Ok(res)
    }
}

/// Pure-Rust RTF parser decoding `\par`, `\line`, `\tab`, Unicode `\uN`, and Win-1250/1252 `\'xx`.
pub fn parse_rtf_bytes(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() / 2);
    let mut i = 0usize;
    let len = bytes.len();
    let mut skip_depth: Option<usize> = None;
    let mut depth = 0usize;
    let mut unicode_skip = 1usize;
    let mut is_win1250 = false;

    while i < len {
        let b = bytes[i];
        match b {
            b'{' => {
                depth += 1;
                i += 1;
                if i + 2 <= len && bytes[i] == b'\\' && bytes[i + 1] == b'*' {
                    if skip_depth.is_none() {
                        skip_depth = Some(depth);
                    }
                    i += 2;
                }
            }
            b'}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= len {
                    break;
                }
                let next = bytes[i];
                if matches!(next, b'\\' | b'{' | b'}') {
                    if skip_depth.is_none() {
                        out.push(next as char);
                    }
                    i += 1;
                    continue;
                }
                if next == b'\'' && i + 2 < len {
                    let hex_slice = &bytes[i + 1..i + 3];
                    if let Ok(hex_str) = std::str::from_utf8(hex_slice)
                        && let Ok(code) = u8::from_str_radix(hex_str, 16)
                        && skip_depth.is_none()
                    {
                        let enc = if is_win1250 {
                            encoding_rs::WINDOWS_1250
                        } else {
                            encoding_rs::WINDOWS_1252
                        };
                        let single = [code];
                        let (cow, _, _) = enc.decode(&single);
                        out.push_str(&cow);
                    }
                    i += 3;
                    continue;
                }
                if next == b'~' {
                    if skip_depth.is_none() {
                        out.push(' ');
                    }
                    i += 1;
                    continue;
                }
                if next == b'\n' || next == b'\r' {
                    if skip_depth.is_none() {
                        out.push('\n');
                    }
                    i += 1;
                    continue;
                }

                // Read control word.
                let word_start = i;
                while i < len && bytes[i].is_ascii_alphabetic() {
                    i += 1;
                }
                let word = std::str::from_utf8(&bytes[word_start..i]).unwrap_or("");
                let neg = if i < len && bytes[i] == b'-' {
                    i += 1;
                    true
                } else {
                    false
                };
                let num_start = i;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                let num_opt: Option<i32> = if i > num_start {
                    std::str::from_utf8(&bytes[num_start..i])
                        .ok()
                        .and_then(|s| s.parse::<i32>().ok())
                        .map(|v| if neg { -v } else { v })
                } else {
                    None
                };
                if i < len && bytes[i] == b' ' {
                    i += 1;
                }

                match word {
                    "fonttbl" | "colortbl" | "stylesheet" | "info" | "pict" | "object"
                    | "header" | "footer" | "themedata" | "colorschememapping"
                    | "latentstyles" | "datastore" => {
                        if skip_depth.is_none() {
                            skip_depth = Some(depth);
                        }
                    }
                    "ansicpg" => {
                        if num_opt == Some(1250) {
                            is_win1250 = true;
                        }
                    }
                    "uc" => {
                        if let Some(n) = num_opt {
                            unicode_skip = n.max(0) as usize;
                        }
                    }
                    "u" => {
                        if let Some(n) = num_opt {
                            let cp = if n < 0 { (n + 65536) as u32 } else { n as u32 };
                            if skip_depth.is_none()
                                && let Some(ch) = char::from_u32(cp)
                            {
                                out.push(ch);
                            }
                            // Skip ANSI replacement characters.
                            let mut skipped = 0usize;
                            while skipped < unicode_skip && i < len {
                                if bytes[i] == b'\\' && i + 3 < len && bytes[i + 1] == b'\'' {
                                    i += 4;
                                } else {
                                    i += 1;
                                }
                                skipped += 1;
                            }
                        }
                    }
                    "par" | "line" => {
                        if skip_depth.is_none() {
                            out.push('\n');
                        }
                    }
                    "tab" => {
                        if skip_depth.is_none() {
                            out.push('\t');
                        }
                    }
                    _ => {}
                }
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            other => {
                if skip_depth.is_none() && other >= 0x20 {
                    out.push(other as char);
                }
                i += 1;
            }
        }
    }
    out
}

fn extract_doc_ole2_text(data: &[u8]) -> String {
    let mut raw_buf = Vec::new();
    if let Ok(mut comp) = CompoundFile::open(Cursor::new(data))
        && let Ok(stream) = comp.open_stream("WordDocument")
    {
        let _ = stream.take(4 * 1024 * 1024).read_to_end(&mut raw_buf);
    }
    let src = if raw_buf.is_empty() { data } else { &raw_buf };

    // Extract printable UTF-8/ASCII runs.
    let mut runs = Vec::new();
    let mut cur = Vec::new();
    for &b in src {
        if (0x20..=0x7E).contains(&b) || b == b'\t' {
            cur.push(b);
        } else {
            if cur.len() >= 10
                && let Ok(s) = std::str::from_utf8(&cur)
            {
                let trimmed = s.trim();
                if trimmed.chars().filter(|c| c.is_ascii_alphabetic()).count() >= 4 {
                    runs.push(trimmed.to_string());
                }
            }
            cur.clear();
        }
    }
    runs.join("\n")
}
