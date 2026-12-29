//! `mdpass` — Pure-Rust MarkItDown document-to-Markdown conversion engine.
//!
//! Standalone crate with zero `filepass-*` dependencies. Provides:
//! - 17 built-in converters matching `microsoft/markitdown` + `markitdown-ocr`
//! - Extensible `DocumentConverter` plugin trait
//! - `ArchiveLimits` (ZIP-bomb & traversal protection), `PdfLimits`, SSRF IP-blocklist
//! - Zero silent cloud calls: OCR/Vision/Audio/Network are opt-in

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result, bail};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use url::Url;

pub mod converters;
pub mod limits;
pub mod ocr;

pub use limits::{ArchiveBudget, ArchiveLimits, LimitError, PdfLimits, validate_url_ssrf};
pub use ocr::{LocalBackends, probe_local_backends};

/// Describes the input stream for converter selection.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StreamInfo {
    pub extension: Option<String>,
    pub mimetype: Option<String>,
    pub charset: Option<String>,
    pub filename: Option<String>,
    pub url: Option<String>,
}

impl StreamInfo {
    pub fn from_path(path: &Path) -> Self {
        let extension = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| format!(".{}", s.trim_start_matches('.').to_ascii_lowercase()));
        let filename = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string());
        let mimetype = extension
            .as_deref()
            .and_then(guess_mimetype_from_ext)
            .map(str::to_string);
        Self {
            extension,
            mimetype,
            charset: None,
            filename,
            url: None,
        }
    }

    pub fn from_ext(ext: &str) -> Self {
        let clean = ext.trim().trim_start_matches('.').to_ascii_lowercase();
        if clean.is_empty() {
            return Self::default();
        }
        let extension = format!(".{clean}");
        let mimetype = guess_mimetype_from_ext(&extension).map(str::to_string);
        Self {
            extension: Some(extension),
            mimetype,
            charset: None,
            filename: None,
            url: None,
        }
    }

    pub fn ext_clean(&self) -> String {
        self.extension
            .as_deref()
            .unwrap_or("")
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase()
    }

    pub fn mime_clean(&self) -> String {
        self.mimetype
            .as_deref()
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase()
    }

    pub fn display_name(&self) -> &str {
        self.filename
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| self.url.as_deref().filter(|s| !s.is_empty()))
            .unwrap_or("document")
    }
}

/// Configuration for `MdPass` conversions.
#[derive(Debug, Clone)]
pub struct MdPassOptions {
    pub archive_limits: ArchiveLimits,
    pub pdf_limits: PdfLimits,
    pub allow_network: bool,
    pub enable_ocr: bool,
    pub vision_model: Option<String>,
    pub ollama_url: Option<String>,
    pub openai_compat_url: Option<String>,
    pub openai_compat_key: Option<String>,
    pub enable_audio_transcription: bool,
    pub keep_data_uris: bool,
    pub recurse_zip: bool,
    pub max_table_rows: usize,
    pub max_output_chars: usize,
}

impl Default for MdPassOptions {
    fn default() -> Self {
        Self {
            archive_limits: ArchiveLimits::default(),
            pdf_limits: PdfLimits::default(),
            allow_network: false,
            enable_ocr: false,
            vision_model: None,
            ollama_url: None,
            openai_compat_url: None,
            openai_compat_key: None,
            enable_audio_transcription: false,
            keep_data_uris: false,
            recurse_zip: true,
            max_table_rows: 5000,
            max_output_chars: 10_000_000,
        }
    }
}

/// Output of a successful conversion.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ConversionResult {
    pub markdown: String,
    pub title: Option<String>,
    pub converter: String,
    pub metadata: BTreeMap<String, String>,
    pub tags: Vec<String>,
    pub ocr_candidate: bool,
    pub warnings: Vec<String>,
    pub elapsed_ms: u64,
    pub char_count: usize,
    pub token_estimate: usize,
}

impl ConversionResult {
    pub fn new(converter: impl Into<String>, markdown: String) -> Self {
        let char_count = markdown.chars().count();
        let token_estimate = estimate_tokens(&markdown);
        Self {
            markdown,
            title: None,
            converter: converter.into(),
            metadata: BTreeMap::new(),
            tags: Vec::new(),
            ocr_candidate: false,
            warnings: Vec::new(),
            elapsed_ms: 0,
            char_count,
            token_estimate,
        }
    }

    pub fn finalize(mut self, start: Instant, max_output_chars: usize) -> Self {
        if self.markdown.chars().count() > max_output_chars {
            let (cut, _) = limits::truncate_chars(&self.markdown, max_output_chars);
            self.markdown = format!("{cut}\n\n_... (output truncated at {max_output_chars} chars)_");
            self.warnings.push(format!("output truncated at {max_output_chars} chars"));
        }
        self.char_count = self.markdown.chars().count();
        self.token_estimate = estimate_tokens(&self.markdown);
        self.elapsed_ms = start.elapsed().as_millis() as u64;
        self
    }
}

pub fn estimate_tokens(text: &str) -> usize {
    let chars = text.chars().count();
    if chars == 0 { 0 } else { (chars + 3) / 4 }
}

/// Format descriptor returned by `MdPass::supported_formats()`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormatDescriptor {
    pub converter: String,
    pub extensions: Vec<String>,
    pub category: String,
    pub pure_rust: bool,
    pub notes: String,
}

/// Shared execution context passed to converters (supports nested archive conversion & shared budget).
pub struct ConversionContext<'a> {
    pub options: &'a MdPassOptions,
    pub engine: &'a MdPass,
    pub source_path: Option<&'a Path>,
    budget: RefCell<ArchiveBudget>,
}

impl<'a> ConversionContext<'a> {
    pub fn new(options: &'a MdPassOptions, engine: &'a MdPass, source_path: Option<&'a Path>) -> Self {
        Self {
            options,
            engine,
            source_path,
            budget: RefCell::new(ArchiveBudget::new(options.archive_limits.clone())),
        }
    }

    pub fn with_budget<R>(&self, f: impl FnOnce(&mut ArchiveBudget) -> R) -> R {
        let mut b = self.budget.borrow_mut();
        f(&mut b)
    }

    pub fn convert_nested(&self, data: &[u8], info: &StreamInfo) -> Result<ConversionResult> {
        self.with_budget(|b| b.enter_depth())?;
        let res = self.engine.convert_with_context(data, info, self);
        self.with_budget(|b| b.leave_depth());
        res
    }
}

/// Extensible plugin trait for converting a document format to Markdown.
pub trait DocumentConverter: Send + Sync {
    fn name(&self) -> &'static str;
    /// Lower value runs earlier (higher priority).
    fn priority(&self) -> i32;
    fn accepts(&self, info: &StreamInfo, head: &[u8]) -> bool;
    fn convert(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult>;
}

/// Main MDPass conversion engine.
pub struct MdPass {
    options: MdPassOptions,
    converters: Vec<Arc<dyn DocumentConverter>>,
}

impl Default for MdPass {
    fn default() -> Self {
        Self::new(MdPassOptions::default())
    }
}

impl MdPass {
    pub fn new(options: MdPassOptions) -> Self {
        let mut converters = converters::default_converters();
        converters.sort_by_key(|c| c.priority());
        Self {
            options,
            converters,
        }
    }

    pub fn options(&self) -> &MdPassOptions {
        &self.options
    }

    /// Registers a custom converter plugin, keeping converters sorted by priority.
    pub fn register_converter(&mut self, converter: Arc<dyn DocumentConverter>) {
        self.converters.push(converter);
        self.converters.sort_by_key(|c| c.priority());
    }

    pub fn convert_path(&self, path: &Path) -> Result<ConversionResult> {
        let start = Instant::now();
        if !path.is_file() {
            bail!("not a regular file: {}", path.display());
        }
        let max_read = self
            .options
            .pdf_limits
            .max_input_bytes
            .max(self.options.archive_limits.max_total_bytes as usize)
            .max(128 * 1024 * 1024);
        let meta = fs::metadata(path)?;
        if meta.len() as usize > max_read {
            bail!(
                "file size {} exceeds MDPass input cap {} bytes",
                meta.len(),
                max_read
            );
        }
        let data = fs::read(path).with_context(|| format!("failed to read {}", path.display()))?;
        let info = StreamInfo::from_path(path);
        let ctx = ConversionContext::new(&self.options, self, Some(path));
        let res = self.convert_with_context(&data, &info, &ctx)?;
        Ok(res.finalize(start, self.options.max_output_chars))
    }

    pub fn convert_bytes(&self, data: &[u8], info: StreamInfo) -> Result<ConversionResult> {
        let start = Instant::now();
        let ctx = ConversionContext::new(&self.options, self, None);
        let res = self.convert_with_context(data, &info, &ctx)?;
        Ok(res.finalize(start, self.options.max_output_chars))
    }

    /// Converts a local path, `file://`, `data:`, or (when `allow_network`) SSRF-checked `http(s)://` URI.
    pub fn convert_uri(&self, uri: &str) -> Result<ConversionResult> {
        let trimmed = uri.trim();
        if trimmed.is_empty() {
            bail!("empty URI or path");
        }
        if trimmed.starts_with("data:") {
            return self.convert_data_uri(trimmed);
        }
        if trimmed.starts_with("file://") || trimmed.starts_with("local://") {
            let stripped = trimmed
                .strip_prefix("local://")
                .or_else(|| trimmed.strip_prefix("file://"))
                .unwrap_or(trimmed);
            let decoded = url::form_urlencoded::parse(stripped.as_bytes())
                .map(|(k, v)| if v.is_empty() { k.into_owned() } else { format!("{k}={v}") })
                .collect::<Vec<_>>()
                .join("&");
            let p_direct = Path::new(stripped);
            if p_direct.exists() {
                return self.convert_path(p_direct);
            }
            if !decoded.is_empty() && Path::new(&decoded).exists() {
                return self.convert_path(Path::new(&decoded));
            }
            if let Ok(parsed) = Url::parse(trimmed)
                && let Ok(fp) = parsed.to_file_path()
            {
                return self.convert_path(&fp);
            }
            bail!("local file not found: {trimmed}");
        }
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            if !self.options.allow_network {
                bail!("network access is disabled (enable allow_network to fetch URLs)");
            }
            let valid = validate_url_ssrf(trimmed)?;
            if converters::youtube::is_youtube_url(valid.as_str()) {
                let start = Instant::now();
                let res = converters::youtube::fetch_youtube_markdown(valid.as_str(), &self.options)?;
                return Ok(res.finalize(start, self.options.max_output_chars));
            }
            let client = limits::build_http_client(30, true)?;
            let resp = client
                .get(valid.clone())
                .send()
                .with_context(|| format!("failed fetching {valid}"))?;
            if !resp.status().is_success() {
                bail!("HTTP {} fetching {}", resp.status(), valid);
            }
            let mimetype = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let final_url = resp.url().to_string();
            let bytes = resp.bytes()?;
            if bytes.len() > 64 * 1024 * 1024 {
                bail!("remote response exceeds 64 MiB limit");
            }
            let path_ext = valid
                .path_segments()
                .and_then(|mut s| s.next_back())
                .and_then(|seg| Path::new(seg).extension())
                .and_then(|e| e.to_str())
                .map(|e| format!(".{}", e.to_ascii_lowercase()));
            let filename = valid
                .path_segments()
                .and_then(|mut s| s.next_back())
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let info = StreamInfo {
                extension: path_ext,
                mimetype,
                charset: None,
                filename,
                url: Some(final_url),
            };
            return self.convert_bytes(&bytes, info);
        }
        self.convert_path(Path::new(trimmed))
    }

    fn convert_data_uri(&self, uri: &str) -> Result<ConversionResult> {
        let rest = uri
            .strip_prefix("data:")
            .ok_or_else(|| anyhow::anyhow!("invalid data URI"))?;
        let (meta, payload) = rest
            .split_once(',')
            .ok_or_else(|| anyhow::anyhow!("malformed data URI (missing comma)"))?;
        let is_base64 = meta.to_ascii_lowercase().ends_with(";base64");
        let mime = meta
            .trim_end_matches(";base64")
            .split(';')
            .next()
            .unwrap_or("text/plain")
            .trim()
            .to_ascii_lowercase();
        let bytes = if is_base64 {
            base64::engine::general_purpose::STANDARD
                .decode(payload.trim())
                .context("invalid base64 in data URI")?
        } else {
            payload.as_bytes().to_vec()
        };
        let info = StreamInfo {
            extension: guess_ext_from_mime(&mime).map(str::to_string),
            mimetype: Some(mime),
            charset: None,
            filename: Some("data_uri".into()),
            url: None,
        };
        self.convert_bytes(&bytes, info)
    }

    pub(crate) fn convert_with_context(
        &self,
        data: &[u8],
        info: &StreamInfo,
        ctx: &ConversionContext<'_>,
    ) -> Result<ConversionResult> {
        let mut enriched = info.clone();
        let head_len = data.len().min(4096);
        let head = &data[..head_len];
        enrich_stream_info_from_magic(&mut enriched, head);

        let mut last_err: Option<anyhow::Error> = None;
        for conv in &self.converters {
            if conv.accepts(&enriched, head) {
                match conv.convert(data, &enriched, ctx) {
                    Ok(res) => return Ok(res),
                    Err(e) => {
                        // Never swallow hard security/limit errors.
                        if e.downcast_ref::<LimitError>().is_some() {
                            return Err(e);
                        }
                        last_err = Some(e);
                    }
                }
            }
        }
        if let Some(err) = last_err {
            Err(err)
        } else {
            bail!(
                "unsupported format (ext='{}', mime='{}')",
                enriched.ext_clean(),
                enriched.mime_clean()
            )
        }
    }

    pub fn supported_formats(&self) -> Vec<FormatDescriptor> {
        supported_formats()
    }
}

pub fn supported_formats() -> Vec<FormatDescriptor> {
    vec![
        FormatDescriptor {
            converter: "docx".into(),
            extensions: vec!["docx".into()],
            category: "office".into(),
            pure_rust: true,
            notes: "Headings, inline styles, links, lists, GFM tables, OMML->LaTeX math, footnotes, optional image OCR".into(),
        },
        FormatDescriptor {
            converter: "pptx".into(),
            extensions: vec!["pptx".into()],
            category: "office".into(),
            pure_rust: true,
            notes: "Numerically sorted slides, bullet nesting, tables, speaker notes, optional image OCR".into(),
        },
        FormatDescriptor {
            converter: "spreadsheet".into(),
            extensions: vec!["xlsx".into(), "xlsm".into(), "xls".into(), "xlsb".into(), "ods".into()],
            category: "office".into(),
            pure_rust: true,
            notes: "Multi-sheet GFM tables via calamine, optional xlsx/xlsm embedded image OCR".into(),
        },
        FormatDescriptor {
            converter: "opendoc".into(),
            extensions: vec!["odt".into(), "odp".into()],
            category: "office".into(),
            pure_rust: true,
            notes: "Headings, paragraphs, lists, tables, presentation slides".into(),
        },
        FormatDescriptor {
            converter: "pdf".into(),
            extensions: vec!["pdf".into()],
            category: "document".into(),
            pure_rust: true,
            notes: "lopdf + pdf-extract with PdfLimits, metadata, ocr_candidate detection, optional local OCR".into(),
        },
        FormatDescriptor {
            converter: "epub".into(),
            extensions: vec!["epub".into()],
            category: "ebook".into(),
            pure_rust: true,
            notes: "OPF Dublin Core metadata and spine-ordered XHTML chapter conversion".into(),
        },
        FormatDescriptor {
            converter: "email".into(),
            extensions: vec!["eml".into(), "msg".into()],
            category: "email".into(),
            pure_rust: true,
            notes: "RFC822 .eml via mail-parser and OLE2 .msg via cfb".into(),
        },
        FormatDescriptor {
            converter: "rtf_doc".into(),
            extensions: vec!["rtf".into(), "doc".into()],
            category: "office".into(),
            pure_rust: true,
            notes: "RTF Unicode/Win-1250 parser & OLE2 .doc extractor (macOS textutil fallback)".into(),
        },
        FormatDescriptor {
            converter: "html".into(),
            extensions: vec!["html".into(), "htm".into(), "xhtml".into(), "mhtml".into()],
            category: "web".into(),
            pure_rust: true,
            notes: "htmd HTML->MD with script/style stripping, Wikipedia & Bing SERP extractors".into(),
        },
        FormatDescriptor {
            converter: "rss".into(),
            extensions: vec!["rss".into(), "atom".into()],
            category: "web".into(),
            pure_rust: true,
            notes: "RSS 2.0 & Atom feeds with HTML summaries converted to Markdown".into(),
        },
        FormatDescriptor {
            converter: "ipynb".into(),
            extensions: vec!["ipynb".into()],
            category: "code".into(),
            pure_rust: true,
            notes: "Jupyter notebooks: Markdown, fenced code cells, concise stdout/errors".into(),
        },
        FormatDescriptor {
            converter: "csv_tsv".into(),
            extensions: vec!["csv".into(), "tsv".into()],
            category: "data".into(),
            pure_rust: true,
            notes: "Auto-delimiter (,/;/tab) GFM Markdown tables".into(),
        },
        FormatDescriptor {
            converter: "image".into(),
            extensions: vec!["png".into(), "jpg".into(), "jpeg".into(), "webp".into(), "gif".into(), "bmp".into(), "tiff".into(), "tif".into(), "heic".into()],
            category: "media".into(),
            pure_rust: true,
            notes: "Dimensions, EXIF metadata, optional local Tesseract / Ollama Vision OCR".into(),
        },
        FormatDescriptor {
            converter: "audio".into(),
            extensions: vec!["mp3".into(), "wav".into(), "flac".into(), "ogg".into(), "m4a".into(), "aac".into(), "opus".into()],
            category: "media".into(),
            pure_rust: true,
            notes: "lofty tags/duration/bitrate, optional local whisper/ffmpeg transcription".into(),
        },
        FormatDescriptor {
            converter: "zip".into(),
            extensions: vec!["zip".into()],
            category: "archive".into(),
            pure_rust: true,
            notes: "Recursive bounded archive conversion with ZIP-bomb & traversal protection".into(),
        },
        FormatDescriptor {
            converter: "plain_text".into(),
            extensions: vec![
                "txt".into(), "md".into(), "markdown".into(), "json".into(), "yaml".into(),
                "yml".into(), "toml".into(), "xml".into(), "ini".into(), "conf".into(),
                "log".into(), "sql".into(), "rs".into(), "ts".into(), "tsx".into(),
                "js".into(), "jsx".into(), "py".into(), "go".into(), "sh".into(),
            ],
            category: "text".into(),
            pure_rust: true,
            notes: "UTF-8/UTF-16 BOM + Windows-1250 Hungarian charset fallback".into(),
        },
        FormatDescriptor {
            converter: "youtube".into(),
            extensions: vec!["url".into()],
            category: "web".into(),
            pure_rust: true,
            notes: "YouTube metadata & captions (only when allow_network=true & SSRF-verified)".into(),
        },
    ]
}

pub fn supported_extensions() -> Vec<&'static str> {
    vec![
        "docx", "pptx", "xlsx", "xlsm", "xls", "xlsb", "ods", "odt", "odp", "pdf", "epub", "eml",
        "msg", "rtf", "doc", "html", "htm", "xhtml", "mhtml", "rss", "atom", "ipynb", "csv",
        "tsv", "png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff", "tif", "heic", "mp3", "wav",
        "flac", "ogg", "m4a", "aac", "opus", "zip", "txt", "md", "markdown", "json", "yaml",
        "yml", "toml", "xml", "ini", "conf", "log", "sql", "rs", "ts", "tsx", "js", "jsx", "py",
        "go", "sh", "c", "h", "cpp", "java", "kt", "swift", "css", "scss",
    ]
}

pub fn is_supported_extension(ext: &str) -> bool {
    let clean = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    supported_extensions().iter().any(|e| *e == clean)
}

pub fn is_zip_magic(head: &[u8]) -> bool {
    head.starts_with(b"PK\x03\x04")
        || head.starts_with(b"PK\x05\x06")
        || head.starts_with(b"PK\x07\x08")
}

pub fn is_ole2_magic(head: &[u8]) -> bool {
    head.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
}

pub fn is_pdf_magic(head: &[u8]) -> bool {
    let trimmed = head.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(head);
    let trimmed = trimmed
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|i| &trimmed[i..])
        .unwrap_or(&[]);
    trimmed.starts_with(b"%PDF-")
}

fn enrich_stream_info_from_magic(info: &mut StreamInfo, head: &[u8]) {
    if is_pdf_magic(head) && info.extension.is_none() {
        info.extension = Some(".pdf".into());
        info.mimetype = Some("application/pdf".into());
        return;
    }
    if head.starts_with(b"\x89PNG\r\n\x1a\n") && info.extension.is_none() {
        info.extension = Some(".png".into());
        info.mimetype = Some("image/png".into());
        return;
    }
    if head.starts_with(&[0xFF, 0xD8, 0xFF]) && info.extension.is_none() {
        info.extension = Some(".jpg".into());
        info.mimetype = Some("image/jpeg".into());
        return;
    }
    if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" && info.extension.is_none() {
        info.extension = Some(".webp".into());
        info.mimetype = Some("image/webp".into());
        return;
    }
    if head.starts_with(b"GIF8") && info.extension.is_none() {
        info.extension = Some(".gif".into());
        info.mimetype = Some("image/gif".into());
        return;
    }
    if (head.starts_with(b"II*\0") || head.starts_with(b"MM\0*")) && info.extension.is_none() {
        info.extension = Some(".tiff".into());
        info.mimetype = Some("image/tiff".into());
        return;
    }
    if head.starts_with(b"BM") && info.extension.is_none() {
        info.extension = Some(".bmp".into());
        info.mimetype = Some("image/bmp".into());
        return;
    }
    if head.starts_with(b"fLaC") && info.extension.is_none() {
        info.extension = Some(".flac".into());
        info.mimetype = Some("audio/flac".into());
        return;
    }
    if head.starts_with(b"OggS") && info.extension.is_none() {
        info.extension = Some(".ogg".into());
        info.mimetype = Some("audio/ogg".into());
        return;
    }
    if head.starts_with(b"ID3") && info.extension.is_none() {
        info.extension = Some(".mp3".into());
        info.mimetype = Some("audio/mpeg".into());
        return;
    }
    if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WAVE" && info.extension.is_none() {
        info.extension = Some(".wav".into());
        info.mimetype = Some("audio/wav".into());
        return;
    }
    if head.starts_with(b"{\\rtf") && info.extension.is_none() {
        info.extension = Some(".rtf".into());
        info.mimetype = Some("application/rtf".into());
        return;
    }
    if info.extension.is_none() && info.mimetype.is_none() {
        let s = std::str::from_utf8(head).unwrap_or("");
        let lead = s.trim_start_matches('\u{feff}').trim_start().to_ascii_lowercase();
        if lead.starts_with("<!doctype html") || lead.starts_with("<html") {
            info.extension = Some(".html".into());
            info.mimetype = Some("text/html".into());
        } else if lead.starts_with("<rss") || lead.starts_with("<?xml") && lead.contains("<rss") {
            info.extension = Some(".rss".into());
            info.mimetype = Some("application/rss+xml".into());
        } else if lead.starts_with("<feed") || (lead.starts_with("<?xml") && lead.contains("<feed")) {
            info.extension = Some(".atom".into());
            info.mimetype = Some("application/atom+xml".into());
        } else if lead.starts_with("<?xml") {
            info.extension = Some(".xml".into());
            info.mimetype = Some("application/xml".into());
        } else if lead.starts_with('{') || lead.starts_with('[') {
            info.extension = Some(".json".into());
            info.mimetype = Some("application/json".into());
        }
    }
}

fn guess_mimetype_from_ext(ext: &str) -> Option<&'static str> {
    match ext.trim_start_matches('.') {
        "pdf" => Some("application/pdf"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "xlsx" | "xlsm" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "xls" => Some("application/vnd.ms-excel"),
        "xlsb" => Some("application/vnd.ms-excel.sheet.binary.macroEnabled.12"),
        "ods" => Some("application/vnd.oasis.opendocument.spreadsheet"),
        "odt" => Some("application/vnd.oasis.opendocument.text"),
        "odp" => Some("application/vnd.oasis.opendocument.presentation"),
        "doc" => Some("application/msword"),
        "rtf" => Some("application/rtf"),
        "epub" => Some("application/epub+zip"),
        "eml" => Some("message/rfc822"),
        "msg" => Some("application/vnd.ms-outlook"),
        "html" | "htm" => Some("text/html"),
        "xhtml" => Some("application/xhtml+xml"),
        "mhtml" => Some("multipart/related"),
        "rss" => Some("application/rss+xml"),
        "atom" => Some("application/atom+xml"),
        "ipynb" => Some("application/x-ipynb+json"),
        "csv" => Some("text/csv"),
        "tsv" => Some("text/tab-separated-values"),
        "json" => Some("application/json"),
        "xml" => Some("application/xml"),
        "yaml" | "yml" => Some("application/x-yaml"),
        "md" | "markdown" => Some("text/markdown"),
        "txt" | "log" => Some("text/plain"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "tiff" | "tif" => Some("image/tiff"),
        "heic" => Some("image/heic"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "ogg" | "opus" => Some("audio/ogg"),
        "m4a" | "aac" => Some("audio/mp4"),
        "zip" => Some("application/zip"),
        _ => None,
    }
}

fn guess_ext_from_mime(mime: &str) -> Option<&'static str> {
    match mime.split(';').next().unwrap_or("").trim() {
        "application/pdf" => Some(".pdf"),
        "text/html" => Some(".html"),
        "application/xhtml+xml" => Some(".xhtml"),
        "application/json" => Some(".json"),
        "text/csv" => Some(".csv"),
        "text/tab-separated-values" => Some(".tsv"),
        "text/markdown" => Some(".md"),
        "text/plain" => Some(".txt"),
        "application/xml" | "text/xml" => Some(".xml"),
        "application/rss+xml" => Some(".rss"),
        "application/atom+xml" => Some(".atom"),
        "application/zip" => Some(".zip"),
        "image/png" => Some(".png"),
        "image/jpeg" => Some(".jpg"),
        "image/webp" => Some(".webp"),
        "image/gif" => Some(".gif"),
        "audio/mpeg" => Some(".mp3"),
        "audio/wav" => Some(".wav"),
        "audio/flac" => Some(".flac"),
        _ => None,
    }
}

#[cfg(test)]
mod tests;
