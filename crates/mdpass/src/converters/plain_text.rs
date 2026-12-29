//! Plain text, JSON, YAML, TOML, XML, SQL, and source-code converter.

use anyhow::Result;

use crate::converters::{decode_text_smart, normalize_blank_lines};
use crate::{ConversionContext, ConversionResult, DocumentConverter, StreamInfo};

pub struct PlainTextConverter;

const TEXT_EXTS: &[&str] = &[
    "txt", "md", "markdown", "json", "yaml", "yml", "toml", "xml", "ini", "conf", "log", "sql",
    "rs", "ts", "tsx", "js", "jsx", "py", "go", "sh", "c", "h", "cpp", "java", "kt", "swift",
    "css", "scss",
];

fn code_lang_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "json" => Some("json"),
        "yaml" | "yml" => Some("yaml"),
        "toml" => Some("toml"),
        "xml" => Some("xml"),
        "sql" => Some("sql"),
        "rs" => Some("rust"),
        "ts" | "tsx" => Some("typescript"),
        "js" | "jsx" => Some("javascript"),
        "py" => Some("python"),
        "go" => Some("go"),
        "sh" => Some("bash"),
        "c" | "h" => Some("c"),
        "cpp" => Some("cpp"),
        "java" => Some("java"),
        "kt" => Some("kotlin"),
        "swift" => Some("swift"),
        "css" => Some("css"),
        "scss" => Some("scss"),
        _ => None,
    }
}

impl DocumentConverter for PlainTextConverter {
    fn name(&self) -> &'static str {
        "plain_text"
    }

    fn priority(&self) -> i32 {
        900
    }

    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool {
        let ext = info.ext_clean();
        let mime = info.mime_clean();
        if TEXT_EXTS.contains(&ext.as_str()) {
            return true;
        }
        if mime.starts_with("text/")
            || matches!(
                mime.as_str(),
                "application/json" | "application/xml" | "application/x-yaml" | "application/toml"
            )
        {
            return true;
        }
        // Fallback: accept if looks like UTF-8 / text with no NUL bytes in first 1 KiB.
        ext.is_empty() && !head.is_empty() && !head.iter().take(1024).any(|&b| b == 0)
    }

    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        _ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let ext = info.ext_clean();
        let decoded = decode_text_smart(data, info.charset.as_deref());
        let markdown = if ext == "json" {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&decoded) {
                let pretty = serde_json::to_string_pretty(&val).unwrap_or(decoded);
                format!("```json\n{pretty}\n```")
            } else {
                format!("```json\n{}\n```", decoded.trim())
            }
        } else if matches!(ext.as_str(), "md" | "markdown" | "txt" | "log" | "ini" | "conf" | "") {
            normalize_blank_lines(&decoded)
        } else if let Some(lang) = code_lang_for_ext(&ext) {
            format!("```{lang}\n{}\n```", decoded.trim_end())
        } else {
            normalize_blank_lines(&decoded)
        };

        let mut res = ConversionResult::new(self.name(), markdown);
        res.title = info.filename.clone();
        res.tags.push(if ext.is_empty() { "text".into() } else { ext });
        Ok(res)
    }
}
