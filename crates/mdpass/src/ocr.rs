//! Local-first OCR, Vision LLM captioning, and audio transcription hooks.
//!
//! Zero silent cloud calls: nothing runs unless explicitly enabled via `MdPassOptions`,
//! and remote endpoints are never contacted unless explicitly configured by the caller.

use std::fs;
use std::path::Path;
use std::process::Command;

use base64::Engine as _;
use serde::Serialize;

use crate::MdPassOptions;
use crate::limits::{build_http_client, is_loopback_http_url, validate_url_ssrf};

#[derive(Debug, Clone, Serialize, Default)]
pub struct LocalBackends {
    pub has_tesseract: bool,
    pub has_ffmpeg: bool,
    pub has_whisper: bool,
    pub has_pdftoppm: bool,
    pub has_textutil: bool,
}

fn cli_exists(bin: &str) -> bool {
    let checker = if cfg!(target_os = "windows") {
        "where"
    } else {
        "which"
    };
    if let Ok(out) = Command::new(checker).arg(bin).output()
        && out.status.success()
    {
        return true;
    }
    if !cfg!(target_os = "windows") {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            if Path::new(dir).join(bin).is_file() {
                return true;
            }
        }
    }
    false
}

pub fn probe_local_backends() -> LocalBackends {
    LocalBackends {
        has_tesseract: cli_exists("tesseract"),
        has_ffmpeg: cli_exists("ffmpeg"),
        has_whisper: cli_exists("whisper") || cli_exists("whisper-cli"),
        has_pdftoppm: cli_exists("pdftoppm"),
        has_textutil: cfg!(target_os = "macos") && cli_exists("textutil"),
    }
}

fn temp_file_path(ext: &str) -> std::path::PathBuf {
    let safe_ext = ext
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect::<String>();
    let e = if safe_ext.is_empty() { "bin" } else { &safe_ext };
    std::env::temp_dir().join(format!("mdpass_{}_{}.{e}", std::process::id(), uuid::Uuid::new_v4()))
}

struct TempFileGuard(std::path::PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Runs local `tesseract` CLI on image bytes (`hun+eng` with fallback to `eng`).
pub fn run_tesseract_bytes(image_bytes: &[u8], ext: &str) -> Option<String> {
    if !cli_exists("tesseract") || image_bytes.is_empty() {
        return None;
    }
    let tmp = temp_file_path(ext);
    fs::write(&tmp, image_bytes).ok()?;
    let _guard = TempFileGuard(tmp.clone());

    for lang in ["hun+eng", "eng"] {
        if let Ok(out) = Command::new("tesseract")
            .arg(&tmp)
            .arg("stdout")
            .args(["-l", lang, "--psm", "3"])
            .output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !txt.is_empty() {
                return Some(txt);
            }
        }
    }
    None
}

/// Runs local Ollama Vision model captioning/OCR when `vision_model` is set.
pub fn run_ollama_vision_bytes(
    image_bytes: &[u8],
    ollama_url: &str,
    model: &str,
) -> Option<String> {
    let base = ollama_url.trim().trim_end_matches('/');
    if model.trim().is_empty() || base.is_empty() || image_bytes.is_empty() {
        return None;
    }
    if !is_loopback_http_url(base) && validate_url_ssrf(base).is_err() {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
    let client = build_http_client(45, false).ok()?;
    let payload = serde_json::json!({
        "model": model.trim(),
        "prompt": "Transcribe all visible text accurately in its original language, then briefly describe non-text visual content. Output clean Markdown only.",
        "images": [b64],
        "stream": false
    });
    let url = format!("{base}/api/generate");
    let resp = client.post(url).json(&payload).send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().ok()?;
    let text = val.get("response")?.as_str()?.trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

/// Runs an explicitly configured OpenAI-compatible Vision endpoint.
pub fn run_openai_compat_vision(
    image_bytes: &[u8],
    ext: &str,
    endpoint_url: &str,
    api_key: Option<&str>,
    model: &str,
) -> Option<String> {
    let base = endpoint_url.trim().trim_end_matches('/');
    if base.is_empty() || model.trim().is_empty() || image_bytes.is_empty() {
        return None;
    }
    if !is_loopback_http_url(base) && validate_url_ssrf(base).is_err() {
        return None;
    }
    let mime = match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        _ => "image/jpeg",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
    let data_uri = format!("data:{mime};base64,{b64}");
    let target = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };
    let client = build_http_client(45, false).ok()?;
    let mut req = client.post(target).json(&serde_json::json!({
        "model": model.trim(),
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": "Transcribe all visible text accurately in its original language and concisely describe the image in Markdown." },
                { "type": "image_url", "image_url": { "url": data_uri } }
            ]
        }]
    }));
    if let Some(key) = api_key
        && !key.trim().is_empty()
    {
        req = req.bearer_auth(key.trim());
    }
    let resp = req.send().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().ok()?;
    let content = val
        .get("choices")?
        .get(0)?
        .get("message")?
        .get("content")?
        .as_str()?
        .trim()
        .to_string();
    if content.is_empty() { None } else { Some(content) }
}

/// Orchestrates OCR / Vision extraction according to `MdPassOptions`.
/// Returns `(extracted_markdown_text, engine_label)`.
pub fn extract_image_text_optional(
    image_bytes: &[u8],
    ext: &str,
    opts: &MdPassOptions,
) -> Option<(String, &'static str)> {
    if !opts.enable_ocr || image_bytes.is_empty() {
        return None;
    }
    // 1. Prefer explicit local Ollama Vision if configured.
    if let Some(ref model) = opts.vision_model
        && !model.trim().is_empty()
    {
        if let Some(ref oai_url) = opts.openai_compat_url
            && !oai_url.trim().is_empty()
            && let Some(txt) = run_openai_compat_vision(
                image_bytes,
                ext,
                oai_url,
                opts.openai_compat_key.as_deref(),
                model,
            )
        {
            return Some((txt, "openai-compat-vision"));
        }
        let ollama = opts
            .ollama_url
            .as_deref()
            .unwrap_or("http://127.0.0.1:11434");
        if let Some(txt) = run_ollama_vision_bytes(image_bytes, ollama, model) {
            return Some((txt, "ollama-vision"));
        }
    }
    // 2. Fallback to local Tesseract OCR binary.
    if let Some(txt) = run_tesseract_bytes(image_bytes, ext) {
        return Some((txt, "tesseract-local"));
    }
    None
}

/// Optional local `whisper` / `whisper-cli` + `ffmpeg` audio transcription.
pub fn transcribe_audio_optional(
    audio_bytes: &[u8],
    ext: &str,
    opts: &MdPassOptions,
) -> Option<(String, &'static str)> {
    if !opts.enable_audio_transcription || audio_bytes.is_empty() {
        return None;
    }
    let has_whisper = cli_exists("whisper");
    let has_whisper_cli = cli_exists("whisper-cli");
    if !has_whisper && !has_whisper_cli {
        return None;
    }
    let tmp_in = temp_file_path(ext);
    fs::write(&tmp_in, audio_bytes).ok()?;
    let _in_guard = TempFileGuard(tmp_in.clone());

    let wav_path = if ext.eq_ignore_ascii_case("wav") {
        tmp_in.clone()
    } else if cli_exists("ffmpeg") {
        let tmp_wav = temp_file_path("wav");
        let st = Command::new("ffmpeg")
            .args(["-y", "-i"])
            .arg(&tmp_in)
            .args(["-ar", "16000", "-ac", "1"])
            .arg(&tmp_wav)
            .output()
            .ok()?;
        if !st.status.success() || !tmp_wav.is_file() {
            let _ = fs::remove_file(&tmp_wav);
            return None;
        }
        tmp_wav
    } else {
        return None;
    };
    let _wav_guard = (wav_path != tmp_in).then(|| TempFileGuard(wav_path.clone()));

    let out_dir = std::env::temp_dir().join(format!("mdpass_wh_{}", uuid::Uuid::new_v4()));
    let _ = fs::create_dir_all(&out_dir);
    let result = if has_whisper {
        let st = Command::new("whisper")
            .arg(&wav_path)
            .args(["--model", "base", "--output_format", "txt", "--output_dir"])
            .arg(&out_dir)
            .output()
            .ok();
        if st.map(|o| o.status.success()).unwrap_or(false) {
            let stem = wav_path.file_stem()?.to_string_lossy().to_string();
            let txt_p = out_dir.join(format!("{stem}.txt"));
            fs::read_to_string(txt_p)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(|s| (s, "whisper-local"))
        } else {
            None
        }
    } else {
        None
    };
    let _ = fs::remove_dir_all(&out_dir);
    result
}

/// Optional `pdftoppm` rendering of PDF pages into PNG bytes for OCR of scanned PDFs.
pub fn render_pdf_pages_png(pdf_bytes: &[u8], max_pages: usize) -> Vec<Vec<u8>> {
    if !cli_exists("pdftoppm") || pdf_bytes.is_empty() {
        return Vec::new();
    }
    let tmp_pdf = temp_file_path("pdf");
    if fs::write(&tmp_pdf, pdf_bytes).is_err() {
        return Vec::new();
    }
    let _pdf_guard = TempFileGuard(tmp_pdf.clone());
    let out_dir = std::env::temp_dir().join(format!("mdpass_pdf_{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&out_dir).is_err() {
        return Vec::new();
    }
    let prefix = out_dir.join("page");
    let st = Command::new("pdftoppm")
        .args(["-png", "-r", "150", "-f", "1", "-l", &max_pages.clamp(1, 20).to_string()])
        .arg(&tmp_pdf)
        .arg(&prefix)
        .output();
    let mut pages = Vec::new();
    if st.map(|o| o.status.success()).unwrap_or(false)
        && let Ok(rd) = fs::read_dir(&out_dir)
    {
        let mut paths: Vec<_> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("png"))
            .collect();
        paths.sort();
        for p in paths {
            if let Ok(b) = fs::read(&p) {
                pages.push(b);
            }
        }
    }
    let _ = fs::remove_dir_all(&out_dir);
    pages
}
