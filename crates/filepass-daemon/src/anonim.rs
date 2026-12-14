//! `AnonimPass` Corporate Document/Image/Video Anonymization Engine (`filepass-daemon::anonim`).
//!
//! - Universal File/Folder/Subfolder Scanner (`POST /api/anonim/scan`)
//! - Hardware & Local AI Runtime Readiness Probe (`GET /api/anonim/capabilities`)
//! - Office/PDF/TXT/CSV -> Markdown Converter + ContactsPass ID Auto-Linker + Business Secret Redactor
//! - Local Image OCR / Vision Captioning & Video Keyframe / Transcript Search Indexer
//! - Client-side Face-Redacted Image Saver & Secure Media Preview Endpoint

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use filepass_vault::{
    AnonimEntityMapping, AnonimItemDto, ExtractedEntityInput, IngestBrainDocReq,
    UpsertAnonimItemReq, UpsertAnonimJobReq, VaultManager, pii,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sysinfo::System;

use crate::{AppState, api_err, local_machine_label, record_audit_event};

fn fresh_anon_uid(prefix: &str) -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    format!("{prefix}_{}", hex::encode(bytes))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonimCapabilityWarning {
    pub code: String,
    pub severity: String, // "info" | "warn" | "error"
    pub title_hu: String,
    pub title_en: String,
    pub detail_hu: String,
    pub detail_en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonimCapabilitiesDto {
    pub os: String,
    pub arch: String,
    pub is_mobile: bool,
    pub total_ram_gb: f64,
    pub available_ram_gb: f64,
    pub cpu_cores: usize,
    pub ollama_online: bool,
    pub ollama_url: String,
    pub text_models: Vec<String>,
    pub vision_models: Vec<String>,
    pub has_tesseract: bool,
    pub has_ffmpeg: bool,
    pub has_ffprobe: bool,
    pub has_whisper_cli: bool,
    pub has_textutil: bool,
    pub local_llm_supported: bool,
    pub warnings: Vec<AnonimCapabilityWarning>,
}

#[derive(Debug, Deserialize)]
pub struct AnonimScanReq {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default = "default_true")]
    pub include_subfolders: bool,
    #[serde(default)]
    pub max_files: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AnonimScanFileDto {
    pub path: String,
    pub rel_path: String,
    pub file_name: String,
    pub ext: String,
    pub media_kind: String, // "document" | "image" | "video" | "other"
    pub byte_size: u64,
    pub supported: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AnonimScanResultDto {
    pub root_path: String,
    pub is_single_file: bool,
    pub include_subfolders: bool,
    pub total_files: usize,
    pub docs_count: usize,
    pub images_count: usize,
    pub videos_count: usize,
    pub other_count: usize,
    pub total_bytes: u64,
    pub truncated: bool,
    pub files: Vec<AnonimScanFileDto>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct AnonimProcessReq {
    pub path: String,
    pub paths: Vec<String>,
    pub include_subfolders: bool,
    pub max_files: Option<usize>,
    pub output_dir: String,
    pub write_md_files: bool,
    pub index_in_brain: bool,
    pub sync_to_contacts: bool,
    pub use_local_llm: bool,
    pub text_model: String,
    pub vision_model: String,
    pub redact_names: bool,
    pub redact_titles: bool,
    pub redact_phones: bool,
    pub redact_emails: bool,
    pub redact_addresses: bool,
    pub redact_websites: bool,
    pub redact_companies: bool,
    pub redact_ibans: bool,
    pub redact_tax_ids: bool,
    pub redact_cards: bool,
    pub redact_secrets: bool,
    pub redact_business_secrets: bool,
    pub custom_secret_terms: Vec<String>,
    pub sensitivity: String,
}

#[derive(Debug, Deserialize)]
pub struct AnonimItemsQuery {
    pub q: Option<String>,
    pub media_kind: Option<String>,
    pub job_id: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct AnonimMediaPreviewQuery {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct AnonimSaveRedactedImageReq {
    pub item_id: Option<String>,
    pub source_path: String,
    pub output_dir: Option<String>,
    pub image_base64_png: String,
    pub face_count: usize,
    pub faces_redacted_count: usize,
    pub face_mode: String, // "all_faces" | "target_person" | "manual"
}

fn default_true() -> bool {
    true
}

#[derive(Clone)]
struct CachedToolProbes {
    captured_at: Instant,
    has_tesseract: bool,
    has_ffmpeg: bool,
    has_ffprobe: bool,
    has_whisper_cli: bool,
    has_textutil: bool,
}

static TOOL_PROBE_CACHE: OnceLock<Mutex<Option<CachedToolProbes>>> = OnceLock::new();

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn probe_cli_exists(bin: &str) -> bool {
    let checker = if cfg!(target_os = "windows") {
        "where"
    } else {
        "which"
    };
    if let Ok(status) = std::process::Command::new(checker).arg(bin).output()
        && status.status.success()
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

#[cfg(any(target_os = "android", target_os = "ios"))]
fn probe_cli_exists(_bin: &str) -> bool {
    false
}

fn get_tool_probes() -> (bool, bool, bool, bool, bool) {
    let lock = TOOL_PROBE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock()
        && let Some(ref c) = *guard
        && c.captured_at.elapsed() < Duration::from_secs(30)
    {
        return (
            c.has_tesseract,
            c.has_ffmpeg,
            c.has_ffprobe,
            c.has_whisper_cli,
            c.has_textutil,
        );
    }
    let has_tesseract = probe_cli_exists("tesseract");
    let has_ffmpeg = probe_cli_exists("ffmpeg");
    let has_ffprobe = probe_cli_exists("ffprobe");
    let has_whisper_cli = probe_cli_exists("whisper") || probe_cli_exists("whisper-cli");
    let has_textutil = cfg!(target_os = "macos") && probe_cli_exists("textutil");
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(CachedToolProbes {
            captured_at: Instant::now(),
            has_tesseract,
            has_ffmpeg,
            has_ffprobe,
            has_whisper_cli,
            has_textutil,
        });
    }
    (
        has_tesseract,
        has_ffmpeg,
        has_ffprobe,
        has_whisper_cli,
        has_textutil,
    )
}

fn is_vision_model_name(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low.contains("vision")
        || low.contains("llava")
        || low.contains("vl")
        || low.contains("minicpm")
        || low.contains("moondream")
        || low.contains("bakllava")
        || low.contains("gemma3")
}

async fn probe_local_ollama_models(base_url: &str) -> (bool, Vec<String>, Vec<String>) {
    let client = filepass_auth::net::build_http_client(
        Some("SkillPass-AnonimPass-Probe"),
        Duration::from_millis(1400),
    );
    let url = format!("{}/api/tags", base_url.trim_end_matches('/'));
    let Ok(resp) = client.get(&url).send().await else {
        return (false, Vec::new(), Vec::new());
    };
    if !resp.status().is_success() {
        return (false, Vec::new(), Vec::new());
    }
    let Ok(bytes) = resp.bytes().await else {
        return (false, Vec::new(), Vec::new());
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return (true, Vec::new(), Vec::new());
    };
    let mut text_models = Vec::new();
    let mut vision_models = Vec::new();
    if let Some(arr) = json.get("models").and_then(|m| m.as_array()) {
        for item in arr {
            if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                let s = name.to_string();
                if is_vision_model_name(&s) {
                    vision_models.push(s.clone());
                }
                text_models.push(s);
            }
        }
    }
    (true, text_models, vision_models)
}

pub fn build_capabilities_warnings(
    is_mobile: bool,
    total_ram_gb: f64,
    ollama_online: bool,
    text_models: &[String],
    vision_models: &[String],
    has_tesseract: bool,
    has_ffmpeg: bool,
) -> Vec<AnonimCapabilityWarning> {
    let mut warnings = Vec::new();
    if is_mobile || total_ram_gb < 6.0 {
        warnings.push(AnonimCapabilityWarning {
            code: "low_ram_or_mobile".into(),
            severity: "warn".into(),
            title_hu: "Korlátozott hardver a nagy lokális AI modellekhez".into(),
            title_en: "Limited hardware for large local AI models".into(),
            detail_hu: format!(
                "Észlelt memória: {:.1} GB{}. A nagy helyi LLM/VLM modellek (pl. Ollama 7B+) ezen az eszközön nem vagy nagyon lassan futnak — a beépített determinisztikus Rust anonimizáló és a böngészős arc-kockázó viszont teljes sebességgel működik.",
                total_ram_gb,
                if is_mobile { " (mobil platform)" } else { "" }
            ),
            detail_en: format!(
                "Detected memory: {:.1} GB{}. Large local LLM/VLM models (e.g. Ollama 7B+) may not fit on this device — built-in deterministic Rust anonymization and in-app face redaction still run offline at full speed.",
                total_ram_gb,
                if is_mobile { " (mobile platform)" } else { "" }
            ),
        });
    }
    if !ollama_online || text_models.is_empty() {
        warnings.push(AnonimCapabilityWarning {
            code: "ollama_unavailable".into(),
            severity: if ollama_online { "info" } else { "warn" }.into(),
            title_hu: "Lokális Ollama szövegmodell nem fut".into(),
            title_en: "Local Ollama text LLM not running".into(),
            detail_hu: "Nem érhető el futó Ollama szövegmodell a 127.0.0.1:11434 címen. A szöveges anonimizálás a gyors helyi Rust szabálymotorral fut tovább; szemantikus AI-felismeréshez tölts le pl. `qwen2.5:3b` modellt a ModellPass-ban.".into(),
            detail_en: "No running Ollama text model detected on 127.0.0.1:11434. Text anonymization continues via the fast local Rust rule engine; install e.g. `qwen2.5:3b` in ModelPass for local LLM NER.".into(),
        });
    }
    if vision_models.is_empty() && !has_tesseract {
        warnings.push(AnonimCapabilityWarning {
            code: "vision_ocr_unavailable".into(),
            severity: "warn".into(),
            title_hu: "Nincs telepített lokális kép-OCR / Vision modell".into(),
            title_en: "No local Image OCR / Vision LLM installed".into(),
            detail_hu: "Sem `tesseract` OCR bináris, sem lokális Vision LLM (`qwen2.5vl`, `llava`) nem található. A képek metaadatai és az arckockázó továbbra is működik, de képszöveg-átíráshoz telepítsd a `tesseract`-ot vagy egy Ollama Vision modellt.".into(),
            detail_en: "Neither `tesseract` OCR nor a local Vision LLM (`qwen2.5vl`, `llava`) was found. Image metadata & face redaction work, but install `tesseract` or an Ollama Vision model for OCR & visual captioning.".into(),
        });
    }
    if !has_ffmpeg {
        warnings.push(AnonimCapabilityWarning {
            code: "video_ffmpeg_unavailable".into(),
            severity: "info".into(),
            title_hu: "Videó kulcskocka- és hangsáv-kinyerő (`ffmpeg`) nincs telepítve".into(),
            title_en: "Video frame & audio extractor (`ffmpeg`) not installed".into(),
            detail_hu: "Az `ffmpeg` hiánya miatt a videók képkockái és hangsávja nem bontható ki helyben. Telepítsd az `ffmpeg` + `whisper` csomagokat a teljes videó-átíráshoz.".into(),
            detail_en: "Without `ffmpeg`, video keyframes and audio tracks cannot be extracted locally. Install `ffmpeg` + `whisper` for full offline video indexing.".into(),
        });
    }
    warnings
}

pub async fn anonim_capabilities_handler() -> Response {
    let is_mobile = cfg!(any(target_os = "android", target_os = "ios"));
    let (total_ram_gb, available_ram_gb, cpu_cores) = tokio::task::spawn_blocking(|| {
        let mut sys = System::new();
        sys.refresh_memory();
        let total = sys.total_memory() as f64 / (1024.0 * 1024.0 * 1024.0);
        let avail = sys.available_memory() as f64 / (1024.0 * 1024.0 * 1024.0);
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        (total, avail, cores)
    })
    .await
    .unwrap_or((0.0, 0.0, 1));

    let ollama_url = "http://127.0.0.1:11434".to_string();
    let (ollama_online, text_models, vision_models) = if is_mobile {
        (false, Vec::new(), Vec::new())
    } else {
        probe_local_ollama_models(&ollama_url).await
    };
    let (has_tesseract, has_ffmpeg, has_ffprobe, has_whisper_cli, has_textutil) =
        tokio::task::spawn_blocking(get_tool_probes)
            .await
            .unwrap_or((false, false, false, false, false));

    let local_llm_supported = !is_mobile && total_ram_gb >= 6.0;
    let warnings = build_capabilities_warnings(
        is_mobile,
        total_ram_gb,
        ollama_online,
        &text_models,
        &vision_models,
        has_tesseract,
        has_ffmpeg,
    );

    Json(AnonimCapabilitiesDto {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        is_mobile,
        total_ram_gb: (total_ram_gb * 10.0).round() / 10.0,
        available_ram_gb: (available_ram_gb * 10.0).round() / 10.0,
        cpu_cores,
        ollama_online,
        ollama_url,
        text_models,
        vision_models,
        has_tesseract,
        has_ffmpeg,
        has_ffprobe,
        has_whisper_cli,
        has_textutil,
        local_llm_supported,
        warnings,
    })
    .into_response()
}

fn resolve_target_path(raw: &str) -> anyhow::Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Hiányzó fájl vagy mappa útvonal.");
    }
    if let Ok(parsed) = filepass_core::VfsUri::parse(trimmed) {
        let p = PathBuf::from(parsed.path);
        if p.exists() {
            return Ok(p);
        }
    }
    let pb = PathBuf::from(trimmed);
    if !pb.exists() {
        anyhow::bail!("A megadott fájl vagy mappa nem található: {}", pb.display());
    }
    Ok(pb)
}

fn classify_media_kind(ext: &str) -> (&'static str, bool) {
    match ext {
        "txt" | "md" | "markdown" | "doc" | "docx" | "xls" | "xlsx" | "csv" | "tsv" | "ppt"
        | "pptx" | "odt" | "ods" | "odp" | "rtf" | "pdf" | "html" | "htm" | "xml" | "json"
        | "yaml" | "yml" | "toml" | "log" | "eml" | "sql" | "ini" | "conf" => ("document", true),
        "png" | "jpg" | "jpeg" | "webp" | "heic" | "tiff" | "tif" | "bmp" | "gif" => {
            ("image", true)
        }
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "mpg" | "mpeg" => ("video", true),
        _ => ("other", false),
    }
}

fn collect_scan_files(
    root: &Path,
    include_subfolders: bool,
    max_files: usize,
) -> (Vec<AnonimScanFileDto>, bool) {
    let cap = max_files.clamp(1, 500);
    let mut files = Vec::new();
    let mut truncated = false;

    if root.is_file() {
        let ext = root
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let file_name = root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string();
        let (media_kind, supported) = classify_media_kind(&ext);
        let byte_size = fs::metadata(root).map(|m| m.len()).unwrap_or(0);
        files.push(AnonimScanFileDto {
            path: root.to_string_lossy().to_string(),
            rel_path: file_name.clone(),
            file_name,
            ext,
            media_kind: media_kind.to_string(),
            byte_size,
            supported,
        });
        return (files, false);
    }

    let walker = walkdir::WalkDir::new(root)
        .follow_links(false)
        .max_depth(if include_subfolders { 6 } else { 1 })
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".git"
                && name != "node_modules"
                && name != "target"
                && name != "anonim_md"
                && !name.starts_with(".DS_Store")
                && !name.ends_with(".anon.md")
                && !name.ends_with(".anon.png")
        });

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let fp = entry.path();
        let fname = fp
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string();
        if fname.ends_with(".anon.md") || fname.ends_with(".anon.png") {
            continue;
        }
        let ext = fp
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let (media_kind, supported) = classify_media_kind(&ext);
        let rel_path = fp
            .strip_prefix(root)
            .unwrap_or(fp)
            .to_string_lossy()
            .replace('\\', "/");
        let byte_size = fs::metadata(fp).map(|m| m.len()).unwrap_or(0);
        if files.len() >= cap {
            truncated = true;
            break;
        }
        files.push(AnonimScanFileDto {
            path: fp.to_string_lossy().to_string(),
            rel_path,
            file_name: fname,
            ext,
            media_kind: media_kind.to_string(),
            byte_size,
            supported,
        });
    }
    (files, truncated)
}

fn resolve_target_paths_multi(primary: &str, extra: &[String]) -> anyhow::Result<Vec<PathBuf>> {
    let mut roots = Vec::new();
    for raw in extra {
        if let Ok(p) = resolve_target_path(raw)
            && !roots.contains(&p)
        {
            roots.push(p);
        }
    }
    if !primary.trim().is_empty()
        && let Ok(p) = resolve_target_path(primary)
        && !roots.contains(&p)
    {
        roots.push(p);
    }
    if roots.is_empty() {
        return resolve_target_path(primary).map(|p| vec![p]);
    }
    Ok(roots)
}

fn collect_scan_files_multi(
    roots: &[PathBuf],
    include_subfolders: bool,
    max_files: usize,
) -> (Vec<AnonimScanFileDto>, bool) {
    let cap = max_files.clamp(1, 500);
    let mut files = Vec::new();
    let mut seen = HashSet::<String>::new();
    let mut truncated = false;
    for root in roots {
        if files.len() >= cap {
            truncated = true;
            break;
        }
        let (part, part_trunc) = collect_scan_files(root, include_subfolders, cap - files.len());
        if part_trunc {
            truncated = true;
        }
        for f in part {
            if seen.insert(f.path.clone()) {
                files.push(f);
            }
        }
    }
    (files, truncated)
}

pub async fn anonim_scan_handler(Json(req): Json<AnonimScanReq>) -> Response {
    let targets = match resolve_target_paths_multi(&req.path, &req.paths) {
        Ok(p) => p,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let max_files = req.max_files.unwrap_or(250);
    let include_subfolders = req.include_subfolders;
    let is_single_file = targets.len() == 1 && targets[0].is_file();
    let root_str = if targets.len() == 1 {
        targets[0].to_string_lossy().to_string()
    } else {
        format!("{} kijelölt elem", targets.len())
    };

    let (files, truncated) = tokio::task::spawn_blocking(move || {
        collect_scan_files_multi(&targets, include_subfolders, max_files)
    })
    .await
    .unwrap_or_default();

    let docs_count = files.iter().filter(|f| f.media_kind == "document").count();
    let images_count = files.iter().filter(|f| f.media_kind == "image").count();
    let videos_count = files.iter().filter(|f| f.media_kind == "video").count();
    let other_count = files.iter().filter(|f| f.media_kind == "other").count();
    let total_bytes = files.iter().map(|f| f.byte_size).sum();

    Json(AnonimScanResultDto {
        root_path: root_str,
        is_single_file,
        include_subfolders,
        total_files: files.len(),
        docs_count,
        images_count,
        videos_count,
        other_count,
        total_bytes,
        truncated,
        files,
    })
    .into_response()
}

fn strip_xml_simple(xml: &str) -> String {
    let mut normalized = xml
        .replace("</w:p>", "\n")
        .replace("</w:tr>", "\n")
        .replace("</p>", "\n")
        .replace("<br/>", "\n")
        .replace("<br>", "\n")
        .replace("</t>", " ")
        .replace("</text:p>", "\n")
        .replace("</a:p>", "\n")
        .replace("</si>", "\n");
    let mut out = String::with_capacity(normalized.len() / 2);
    let mut in_tag = false;
    for ch in normalized.drain(..) {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
}

fn parse_xlsx_worksheets_markdown(path: &Path) -> Option<String> {
    let f = File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(f).ok()?;
    let mut shared_strings: Vec<String> = Vec::new();
    if let Ok(entry) = archive.by_name("xl/sharedStrings.xml") {
        let mut s = String::new();
        let _ = entry.take(2_500_000).read_to_string(&mut s);
        for chunk in s.split("<si>").skip(1) {
            let block = chunk.split("</si>").next().unwrap_or("");
            let txt = strip_xml_simple(block)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            shared_strings.push(txt);
        }
    }

    let mut sheet_names: Vec<String> = (0..archive.len())
        .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
        .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
        .collect();
    sheet_names.sort();

    if sheet_names.is_empty() && !shared_strings.is_empty() {
        return Some(shared_strings.join("\n"));
    }

    let mut md_sections = Vec::new();
    for (si, sname) in sheet_names.into_iter().take(12).enumerate() {
        let Ok(entry) = archive.by_name(&sname) else {
            continue;
        };
        let mut xml = String::new();
        let _ = entry.take(2_500_000).read_to_string(&mut xml);
        let mut rows_out: Vec<Vec<String>> = Vec::new();
        for row_chunk in xml.split("<row").skip(1).take(120) {
            let row_body = row_chunk.split("</row>").next().unwrap_or("");
            let mut cells = Vec::new();
            for c_chunk in row_body.split("<c ").skip(1) {
                let c_header = c_chunk.split('>').next().unwrap_or("");
                let is_shared = c_header.contains("t=\"s\"");
                let is_inline = c_header.contains("t=\"inlineStr\"");
                let c_body = c_chunk.split("</c>").next().unwrap_or("");
                let val = if is_inline {
                    strip_xml_simple(c_body).trim().to_string()
                } else if let Some(vs) = c_body.split("<v>").nth(1) {
                    let raw_v = vs.split("</v>").next().unwrap_or("").trim();
                    if is_shared {
                        if let Ok(idx) = raw_v.parse::<usize>() {
                            shared_strings.get(idx).cloned().unwrap_or_default()
                        } else {
                            raw_v.to_string()
                        }
                    } else {
                        raw_v.to_string()
                    }
                } else {
                    String::new()
                };
                if !val.is_empty() {
                    cells.push(val.replace('|', "\\|").replace('\n', " "));
                }
            }
            if !cells.is_empty() {
                rows_out.push(cells);
            }
        }
        if !rows_out.is_empty() {
            let mut tbl = vec![format!("## Sheet {}", si + 1)];
            let max_cols = rows_out.iter().map(|r| r.len()).max().unwrap_or(1).clamp(1, 20);
            for (ridx, r) in rows_out.into_iter().enumerate() {
                let mut padded = r;
                padded.resize(max_cols, String::new());
                tbl.push(format!("| {} |", padded.join(" | ")));
                if ridx == 0 {
                    let sep = (0..max_cols).map(|_| "---").collect::<Vec<_>>().join(" | ");
                    tbl.push(format!("| {sep} |"));
                }
            }
            md_sections.push(tbl.join("\n"));
        }
    }
    if md_sections.is_empty() && !shared_strings.is_empty() {
        return Some(shared_strings.join("\n"));
    }
    if md_sections.is_empty() {
        None
    } else {
        Some(md_sections.join("\n\n"))
    }
}

fn extract_legacy_doc_or_rtf(path: &Path, ext: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        if matches!(ext, "doc" | "docx" | "rtf")
            && let Ok(out) = std::process::Command::new("textutil")
                .args(["-convert", "txt", "-stdout"])
                .arg(path)
                .output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !txt.is_empty() {
                return txt;
            }
        }
    }
    let Ok(f) = File::open(path) else {
        return String::new();
    };
    let mut bytes = Vec::new();
    let _ = f.take(2_000_000).read_to_end(&mut bytes);
    if ext == "rtf" {
        let s = String::from_utf8_lossy(&bytes);
        let mut out = String::new();
        let mut in_ctrl = false;
        let mut skip_group = 0usize;
        for ch in s.chars() {
            match ch {
                '{' => {
                    if skip_group > 0 {
                        skip_group += 1;
                    }
                    in_ctrl = false;
                }
                '}' => {
                    skip_group = skip_group.saturating_sub(1);
                    in_ctrl = false;
                }
                '\\' => in_ctrl = true,
                ' ' | '\n' | '\r' => {
                    if in_ctrl {
                        in_ctrl = false;
                    } else if skip_group == 0 {
                        out.push(ch);
                    }
                }
                c if !in_ctrl && skip_group == 0 && (!c.is_control()) => out.push(c),
                _ => {}
            }
        }
        return out
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
    }

    // Extract printable UTF-8/ASCII text runs from legacy binary .doc/.xls streams
    let mut runs = Vec::new();
    let mut cur = Vec::new();
    for &b in &bytes {
        if (0x20..=0x7E).contains(&b) || b >= 0xC0 {
            cur.push(b);
        } else {
            if cur.len() >= 8 {
                if let Ok(s) = std::str::from_utf8(&cur) {
                    let trimmed = s.trim();
                    if trimmed.chars().filter(|c| c.is_alphabetic()).count() >= 4 {
                        runs.push(trimmed.to_string());
                    }
                }
            }
            cur.clear();
        }
    }
    runs.join("\n")
}

fn extract_document_markdown(path: &Path, ext: &str) -> anyhow::Result<(String, Vec<String>)> {
    let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    if ext == "xlsx"
        && let Some(tbl) = parse_xlsx_worksheets_markdown(path)
    {
        return Ok((format!("# {fname}\n\n{tbl}"), vec!["xlsx".into(), "spreadsheet".into()]));
    }
    if matches!(ext, "doc" | "xls" | "rtf") {
        let txt = extract_legacy_doc_or_rtf(path, ext);
        let md = if txt.trim().is_empty() {
            format!("# {fname}\n\n_Üres vagy védett irodai fájl (.{ext})._")
        } else {
            format!("# {fname}\n\n{txt}")
        };
        return Ok((md, vec![ext.to_string(), "office_doc".into()]));
    }
    if ext == "eml" || ext == "ini" {
        let mut raw = String::new();
        File::open(path)?.take(600_000).read_to_string(&mut raw)?;
        return Ok((format!("# {fname}\n\n{raw}"), vec![ext.to_string()]));
    }
    crate::brain::extract_file_to_markdown(path)
}

fn extract_heuristic_entities(text: &str) -> Vec<ExtractedEntityInput> {
    let policy = pii::PiiRedactionPolicy::full_anonim();
    let dummy_salt = [0u8; 32];
    let res = pii::redact_text_locally(text, &policy, &dummy_salt);

    // Group adjacent lines sharing PII spans into contact clusters
    let mut clusters: Vec<ExtractedEntityInput> = Vec::new();
    for para in text.split("\n\n") {
        let pres = pii::redact_text_locally(para, &policy, &dummy_salt);
        if pres.token_map.is_empty() {
            continue;
        }
        let mut ent = ExtractedEntityInput::default();
        for item in &pres.token_map {
            match item.kind.as_str() {
                "PERSON" if ent.name.is_empty() => ent.name = item.original.clone(),
                "TITLE" if ent.title.is_empty() => ent.title = item.original.clone(),
                "COMPANY" if ent.company.is_empty() => ent.company = item.original.clone(),
                "EMAIL" if ent.email.is_empty() => ent.email = item.original.clone(),
                "PHONE" if ent.phone.is_empty() => ent.phone = item.original.clone(),
                "ADDRESS" if ent.address.is_empty() => ent.address = item.original.clone(),
                "WEBSITE" if ent.website.is_empty() => ent.website = item.original.clone(),
                _ => {}
            }
        }
        if !ent.name.is_empty()
            || !ent.company.is_empty()
            || !ent.email.is_empty()
            || !ent.phone.is_empty()
        {
            clusters.push(ent);
        }
    }

    // Ensure every detected PERSON / COMPANY not yet clustered is also represented
    for item in &res.token_map {
        if item.kind == "PERSON"
            && !clusters.iter().any(|c| c.name.eq_ignore_ascii_case(&item.original))
        {
            clusters.push(ExtractedEntityInput {
                name: item.original.clone(),
                ..Default::default()
            });
        } else if item.kind == "COMPANY"
            && !clusters.iter().any(|c| c.company.eq_ignore_ascii_case(&item.original))
        {
            clusters.push(ExtractedEntityInput {
                company: item.original.clone(),
                ..Default::default()
            });
        }
    }
    clusters
}

async fn try_local_ollama_ner(
    text: &str,
    model: &str,
    ollama_url: &str,
) -> Option<Vec<ExtractedEntityInput>> {
    if model.trim().is_empty() || text.trim().is_empty() {
        return None;
    }
    let excerpt: String = text.chars().take(4500).collect();
    let prompt = format!(
        "Extract personal & corporate identifying entities from this document as a strict JSON array `[ {{\"name\":\"\",\"title\":\"\",\"company\":\"\",\"email\":\"\",\"phone\":\"\",\"address\":\"\",\"website\":\"\"}} ]`. Reply ONLY with valid JSON array:\n\n{excerpt}"
    );
    let client = filepass_auth::net::build_http_client(
        Some("SkillPass-AnonimPass-NER"),
        Duration::from_secs(12),
    );
    let payload = serde_json::to_vec(&serde_json::json!({
        "model": model.trim(),
        "prompt": prompt,
        "stream": false,
        "format": "json"
    }))
    .ok()?;
    let url = format!("{}/api/generate", ollama_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let raw_resp = val.get("response")?.as_str()?.trim();
    if let Ok(arr) = serde_json::from_str::<Vec<ExtractedEntityInput>>(raw_resp) {
        return Some(arr);
    }
    if let Ok(obj) = serde_json::from_str::<serde_json::Value>(raw_resp)
        && let Some(entities) = obj.get("entities")
        && let Ok(arr) = serde_json::from_value::<Vec<ExtractedEntityInput>>(entities.clone())
    {
        return Some(arr);
    }
    None
}

async fn try_local_ollama_vision(
    image_path: &Path,
    vision_model: &str,
    ollama_url: &str,
) -> Option<(String, Vec<String>, String)> {
    if vision_model.trim().is_empty() {
        return None;
    }
    let bytes = fs::read(image_path).ok()?;
    if bytes.len() > 16 * 1024 * 1024 {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let client = filepass_auth::net::build_http_client(
        Some("SkillPass-AnonimPass-Vision"),
        Duration::from_secs(20),
    );
    let payload = serde_json::to_vec(&serde_json::json!({
        "model": vision_model.trim(),
        "prompt": "Describe this image concisely in Hungarian and English for search indexing, extract visible text (OCR), and list 4-8 descriptive tags. Respond strictly as JSON: {\"description\":\"...\",\"tags\":[\"...\"],\"ocr_text\":\"...\"}",
        "images": [b64],
        "stream": false,
        "format": "json"
    }))
    .ok()?;
    let url = format!("{}/api/generate", ollama_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let rbytes = resp.bytes().await.ok()?;
    let outer: serde_json::Value = serde_json::from_slice(&rbytes).ok()?;
    let inner_str = outer.get("response")?.as_str()?.trim();
    let parsed: serde_json::Value = serde_json::from_str(inner_str).ok()?;
    let desc = parsed
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ocr = parsed
        .get("ocr_text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let tags = parsed
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    Some((desc, tags, ocr))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn run_tesseract_ocr(path: &Path) -> Option<String> {
    let out = std::process::Command::new("tesseract")
        .arg(path)
        .arg("stdout")
        .args(["-l", "hun+eng"])
        .output()
        .or_else(|_| {
            std::process::Command::new("tesseract")
                .arg(path)
                .arg("stdout")
                .output()
        })
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if txt.is_empty() { None } else { Some(txt) }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn run_tesseract_ocr(_path: &Path) -> Option<String> {
    None
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn probe_video_metadata(path: &Path) -> (String, Vec<String>) {
    let Ok(out) = std::process::Command::new("ffprobe")
        .args(["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .output()
    else {
        return (String::new(), Vec::new());
    };
    if !out.status.success() {
        return (String::new(), Vec::new());
    }
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return (String::new(), Vec::new());
    };
    let dur = v
        .pointer("/format/duration")
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .map(|d| format!("{:.1} mp", d))
        .unwrap_or_else(|| "ismeretlen".into());
    let mut dims = String::new();
    let mut tags = vec!["video".to_string()];
    if let Some(streams) = v.get("streams").and_then(|s| s.as_array()) {
        for st in streams {
            if st.get("codec_type").and_then(|c| c.as_str()) == Some("video") {
                let w = st.get("width").and_then(|x| x.as_u64()).unwrap_or(0);
                let h = st.get("height").and_then(|x| x.as_u64()).unwrap_or(0);
                let codec = st.get("codec_name").and_then(|x| x.as_str()).unwrap_or("");
                if w > 0 && h > 0 {
                    dims = format!("{w}x{h} ({codec})");
                }
                break;
            }
        }
    }
    let summary = format!("Videó hossz: {dur}, Felbontás: {dims}");
    if !dims.is_empty() {
        tags.push("indexed_video".into());
    }
    (summary, tags)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn probe_video_metadata(_path: &Path) -> (String, Vec<String>) {
    (String::new(), vec!["video".into()])
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn extract_video_keyframes_and_transcript(
    path: &Path,
    has_ffmpeg: bool,
    has_whisper_cli: bool,
) -> (Vec<PathBuf>, String, Option<PathBuf>) {
    if !has_ffmpeg {
        return (Vec::new(), String::new(), None);
    }
    let tmp_dir = std::env::temp_dir().join(fresh_anon_uid("sp_vid"));
    if fs::create_dir_all(&tmp_dir).is_err() {
        return (Vec::new(), String::new(), None);
    }
    let frame_pat = tmp_dir.join("frame_%02d.png");
    let _ = std::process::Command::new("ffmpeg")
        .args(["-y", "-i"])
        .arg(path)
        .args(["-vf", "fps=1/5,scale=768:-1", "-frames:v", "3"])
        .arg(&frame_pat)
        .output();

    let mut frames = Vec::new();
    if let Ok(rd) = fs::read_dir(&tmp_dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("png") {
                frames.push(p);
            }
        }
    }
    frames.sort();

    let mut transcript = String::new();
    if has_whisper_cli {
        let wav = tmp_dir.join("audio.wav");
        let audio_ok = std::process::Command::new("ffmpeg")
            .args(["-y", "-i"])
            .arg(path)
            .args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"])
            .arg(&wav)
            .output()
            .map(|o| o.status.success() && wav.is_file())
            .unwrap_or(false);
        if audio_ok {
            let w_out = std::process::Command::new("whisper")
                .arg(&wav)
                .args(["--output_format", "txt", "--output_dir"])
                .arg(&tmp_dir)
                .output()
                .ok();
            let txt_file = tmp_dir.join("audio.txt");
            if txt_file.is_file() {
                transcript = fs::read_to_string(&txt_file).unwrap_or_default();
            } else if let Some(wo) = w_out
                && wo.status.success()
            {
                transcript = String::from_utf8_lossy(&wo.stdout).to_string();
            }
        }
    }

    (frames, transcript.trim().to_string(), Some(tmp_dir))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn extract_video_keyframes_and_transcript(
    _path: &Path,
    _has_ffmpeg: bool,
    _has_whisper_cli: bool,
) -> (Vec<PathBuf>, String, Option<PathBuf>) {
    (Vec::new(), String::new(), None)
}

fn read_image_dimensions_lossy(path: &Path) -> Option<(u32, u32)> {
    let mut buf = [0u8; 32];
    let mut f = File::open(path).ok()?;
    let n = f.read(&mut buf).ok()?;
    if n >= 24 && &buf[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
        let h = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
        return Some((w, h));
    }
    if n >= 10 && (&buf[0..6] == b"GIF89a" || &buf[0..6] == b"GIF87a") {
        let w = u16::from_le_bytes([buf[6], buf[7]]) as u32;
        let h = u16::from_le_bytes([buf[8], buf[9]]) as u32;
        return Some((w, h));
    }
    None
}

fn build_policy_from_req(req: &AnonimProcessReq) -> pii::PiiRedactionPolicy {
    pii::PiiRedactionPolicy {
        redact_secrets: req.redact_secrets,
        redact_emails: req.redact_emails,
        redact_phones: req.redact_phones,
        redact_ibans: req.redact_ibans,
        redact_tax_ids: req.redact_tax_ids,
        redact_cards: req.redact_cards,
        redact_names: req.redact_names,
        redact_titles: req.redact_titles,
        redact_addresses: req.redact_addresses,
        redact_websites: req.redact_websites,
        redact_companies: req.redact_companies,
        redact_business_secrets: req.redact_business_secrets,
        custom_secret_terms: req.custom_secret_terms.clone(),
    }
}

fn apply_contact_mappings_and_redact(
    vault: &VaultManager,
    raw_text: &str,
    policy: &pii::PiiRedactionPolicy,
    mappings: &[AnonimEntityMapping],
    pii_session_id: &str,
) -> (String, usize, usize) {
    // 1. Replace longest explicit ContactsPass-synced PII strings with their unique SP-CID/SP-ORG tokens
    let mut sorted_maps: Vec<&AnonimEntityMapping> = mappings
        .iter()
        .filter(|m| !m.original.trim().is_empty() && !m.token.is_empty())
        .collect();
    sorted_maps.sort_by(|a, b| b.original.len().cmp(&a.original.len()));

    let mut stage1 = raw_text.to_string();
    let mut session_entries: Vec<pii::PiiRedactionEntry> = Vec::new();
    let mut mapped_hits = 0usize;

    for m in sorted_maps {
        if stage1.contains(&m.original) {
            stage1 = stage1.replace(&m.original, &m.token);
            mapped_hits += 1;
            session_entries.push(pii::PiiRedactionEntry {
                token: m.token.clone(),
                kind: m.field_kind.clone(),
                original: m.original.clone(),
            });
        }
    }

    let _ = vault.save_pii_session_tokens(pii_session_id, &session_entries);

    // 2. Run full local Rust PII & business-secret detector for any remaining entities
    if let Ok(red) = vault.redact_for_ai(&stage1, policy, Some(pii_session_id)) {
        (
            red.redacted_text,
            mapped_hits + red.pii_tokens_count,
            red.secrets_redacted_count,
        )
    } else {
        (stage1, mapped_hits, 0)
    }
}

fn resolve_safe_md_output_path(
    source: &Path,
    custom_output_dir: &str,
) -> Option<PathBuf> {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("anonim")
        .replace(['/', '\\'], "_");
    let fname = format!("{stem}.anon.md");
    let trimmed = custom_output_dir.trim();
    if !trimmed.is_empty() {
        let dir = PathBuf::from(trimmed);
        if fs::create_dir_all(&dir).is_ok() {
            return Some(dir.join(fname));
        }
    }
    let parent = source.parent()?;
    let sub = parent.join("anonim_md");
    if fs::create_dir_all(&sub).is_ok() {
        return Some(sub.join(fname));
    }
    None
}

pub async fn anonim_process_handler(
    State(state): State<AppState>,
    Json(req): Json<AnonimProcessReq>,
) -> Response {
    let targets = match resolve_target_paths_multi(&req.path, &req.paths) {
        Ok(p) => p,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let target = targets[0].clone();

    let vault = state.vault.clone();
    let machine = local_machine_label();
    let ollama_url = "http://127.0.0.1:11434".to_string();
    let is_mobile = cfg!(any(target_os = "android", target_os = "ios"));

    let (ollama_online, text_models, vision_models) = if is_mobile {
        (false, Vec::new(), Vec::new())
    } else {
        probe_local_ollama_models(&ollama_url).await
    };
    let (has_tesseract, has_ffmpeg, _has_ffprobe, has_whisper_cli, _has_textutil) =
        tokio::task::spawn_blocking(get_tool_probes)
            .await
            .unwrap_or((false, false, false, false, false));

    let chosen_text_model = if !req.text_model.trim().is_empty() {
        req.text_model.trim().to_string()
    } else {
        text_models.first().cloned().unwrap_or_default()
    };
    let chosen_vision_model = if !req.vision_model.trim().is_empty() {
        req.vision_model.trim().to_string()
    } else {
        vision_models.first().cloned().unwrap_or_default()
    };

    let max_files = req.max_files.unwrap_or(100);
    let include_subfolders = req.include_subfolders;
    let targets_c = targets.clone();
    let (scanned_files, _) = tokio::task::spawn_blocking(move || {
        collect_scan_files_multi(&targets_c, include_subfolders, max_files)
    })
    .await
    .unwrap_or_default();

    let supported_files: Vec<AnonimScanFileDto> =
        scanned_files.into_iter().filter(|f| f.supported).collect();
    if supported_files.is_empty() {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Nem található feldolgozható dokumentum, kép vagy videó a kijelölt helyen.",
        );
    }

    let job_id = fresh_anon_uid("ajob");
    let policy = build_policy_from_req(&req);
    let sens = if req.sensitivity.trim().is_empty() {
        "confidential".to_string()
    } else {
        req.sensitivity.trim().to_string()
    };

    let mut processed_items = Vec::new();
    let mut job_warnings: Vec<String> = Vec::new();
    let mut docs_count = 0usize;
    let mut images_count = 0usize;
    let mut videos_count = 0usize;
    let mut contacts_created_total = 0usize;
    let mut pii_tokens_total = 0usize;
    let mut secrets_total = 0usize;

    for scan in &supported_files {
        let fp = PathBuf::from(&scan.path);
        let pii_session_id = fresh_anon_uid("anon_pii");
        let raw_markdown: String;
        let mut ocr_text = String::new();
        let mut visual_description = String::new();
        let mut transcript_text = String::new();
        let mut tags = vec!["anonimpass".to_string(), scan.ext.clone()];
        let mut item_warnings = Vec::new();
        let mut engine_used = "rust_deterministic".to_string();

        match scan.media_kind.as_str() {
            "document" => {
                docs_count += 1;
                match extract_document_markdown(&fp, &scan.ext) {
                    Ok((md, mut extra_tags)) => {
                        raw_markdown = md;
                        tags.append(&mut extra_tags);
                    }
                    Err(e) => {
                        item_warnings.push(format!("Szövegkinyerési hiba: {e}"));
                        raw_markdown = format!("# {}\n\n_Feldolgozási hiba: {e}_", scan.file_name);
                    }
                }
            }
            "image" => {
                images_count += 1;
                let dims = read_image_dimensions_lossy(&fp)
                    .map(|(w, h)| format!("{w}x{h}"))
                    .unwrap_or_else(|| "ismeretlen".into());
                if has_tesseract && let Some(t_ocr) = run_tesseract_ocr(&fp) {
                    ocr_text = t_ocr;
                    tags.push("ocr_extracted".into());
                    engine_used = "tesseract_ocr+rust_pii".into();
                }
                if req.use_local_llm && ollama_online && !chosen_vision_model.is_empty() {
                    if let Some((v_desc, mut v_tags, v_ocr)) =
                        try_local_ollama_vision(&fp, &chosen_vision_model, &ollama_url).await
                    {
                        visual_description = v_desc;
                        tags.append(&mut v_tags);
                        if ocr_text.trim().is_empty() && !v_ocr.trim().is_empty() {
                            ocr_text = v_ocr;
                        }
                        engine_used = format!("ollama_vision:{chosen_vision_model}");
                    }
                } else {
                    if visual_description.is_empty() {
                        visual_description = format!(
                            "Kép ({}, méret: {}, kiterjesztés: .{}) — arc-kockázás és indexelés támogatott.",
                            scan.file_name, dims, scan.ext
                        );
                    }
                    if ocr_text.trim().is_empty() {
                        item_warnings.push(
                            "Lokális Vision LLM / Tesseract nem volt elérhető a képszöveg-átíráshoz."
                                .into(),
                        );
                    }
                }
                tags.push("image_indexed".into());
                raw_markdown = format!(
                    "# {}\n\n- **Típus:** Kép (.{})\n- **Felbontás:** {}\n\n## Vizuális leírás\n{}\n\n## Címkék\n{}\n\n## Képen talált szöveg (OCR)\n{}",
                    scan.file_name,
                    scan.ext,
                    dims,
                    visual_description,
                    tags.join(", "),
                    if ocr_text.trim().is_empty() {
                        "_Nem detektálható szöveg a képen._"
                    } else {
                        ocr_text.trim()
                    }
                );
            }
            "video" => {
                videos_count += 1;
                let (meta_summary, mut vtags) = probe_video_metadata(&fp);
                tags.append(&mut vtags);
                let (frames, tr_txt, tmp_dir) =
                    extract_video_keyframes_and_transcript(&fp, has_ffmpeg, has_whisper_cli);
                transcript_text = tr_txt;
                if !transcript_text.is_empty() {
                    tags.push("video_transcript".into());
                    engine_used = "ffmpeg+whisper+rust_pii".into();
                }
                if req.use_local_llm
                    && ollama_online
                    && !chosen_vision_model.is_empty()
                    && let Some(first_frame) = frames.first()
                {
                    if let Some((v_desc, mut ftags, _)) =
                        try_local_ollama_vision(first_frame, &chosen_vision_model, &ollama_url).await
                    {
                        visual_description = v_desc;
                        tags.append(&mut ftags);
                        engine_used = format!("ffmpeg+{chosen_vision_model}+rust_pii");
                    }
                }
                if let Some(td) = tmp_dir {
                    let _ = fs::remove_dir_all(td);
                }
                if visual_description.is_empty() {
                    visual_description = if meta_summary.is_empty() {
                        format!("Videófájl indexelve: {} (.{})", scan.file_name, scan.ext)
                    } else {
                        meta_summary
                    };
                }
                if transcript_text.is_empty() {
                    item_warnings.push(
                        "Videó hangsáv-átírásához `ffmpeg` + lokális `whisper` ajánlott.".into(),
                    );
                }
                raw_markdown = format!(
                    "# {}\n\n- **Típus:** Videó (.{})\n\n## Jelenetek & Vizuális leírás\n{}\n\n## Videó szöveges átirat\n{}",
                    scan.file_name,
                    scan.ext,
                    visual_description,
                    if transcript_text.trim().is_empty() {
                        "_Nincs helyben kinyert hangsáv-átirat._"
                    } else {
                        transcript_text.trim()
                    }
                );
            }
            _ => continue,
        }

        // Entity recognition (local Rust clusters + optional Ollama Text LLM)
        let mut extracted_entities = extract_heuristic_entities(&raw_markdown);
        if req.use_local_llm
            && ollama_online
            && !chosen_text_model.is_empty()
            && scan.media_kind == "document"
        {
            if let Some(llm_ents) =
                try_local_ollama_ner(&raw_markdown, &chosen_text_model, &ollama_url).await
            {
                for le in llm_ents {
                    if !extracted_entities
                        .iter()
                        .any(|e| !le.name.is_empty() && e.name.eq_ignore_ascii_case(&le.name))
                    {
                        extracted_entities.push(le);
                    }
                }
                engine_used = format!("ollama_ner:{chosen_text_model}+rust_pii");
            }
        } else if req.use_local_llm && (!ollama_online || chosen_text_model.is_empty()) {
            let w = "Lokális szövegmodell (Ollama) nem aktív — determinisztikus Rust anonimizáló futott.";
            if !job_warnings.iter().any(|x| x == w) {
                job_warnings.push(w.into());
            }
        }

        // Sync entities into ContactsPass if enabled
        let (entity_mappings, created_now) = if req.sync_to_contacts {
            let v_clone = vault.clone();
            let ents_clone = extracted_entities.clone();
            tokio::task::spawn_blocking(move || v_clone.sync_anonymized_entities_to_contacts(&ents_clone))
                .await
                .unwrap_or(Ok((Vec::new(), 0)))
                .unwrap_or_default()
        } else {
            (Vec::new(), 0)
        };
        contacts_created_total += created_now;

        let (anon_md, pii_cnt, sec_cnt) = apply_contact_mappings_and_redact(
            &vault,
            &raw_markdown,
            &policy,
            &entity_mappings,
            &pii_session_id,
        );
        let (anon_ocr, _, _) = if ocr_text.trim().is_empty() {
            (String::new(), 0, 0)
        } else {
            apply_contact_mappings_and_redact(&vault, &ocr_text, &policy, &entity_mappings, &pii_session_id)
        };
        let (anon_desc, _, _) = if visual_description.trim().is_empty() {
            (String::new(), 0, 0)
        } else {
            apply_contact_mappings_and_redact(
                &vault,
                &visual_description,
                &policy,
                &entity_mappings,
                &pii_session_id,
            )
        };
        let (anon_tr, _, _) = if transcript_text.trim().is_empty() {
            (String::new(), 0, 0)
        } else {
            apply_contact_mappings_and_redact(
                &vault,
                &transcript_text,
                &policy,
                &entity_mappings,
                &pii_session_id,
            )
        };

        pii_tokens_total += pii_cnt;
        secrets_total += sec_cnt;

        // Write .anon.md output file if requested
        let mut output_md_path = String::new();
        if req.write_md_files
            && let Some(out_p) = resolve_safe_md_output_path(&fp, &req.output_dir)
            && fs::write(&out_p, anon_md.as_bytes()).is_ok()
        {
            output_md_path = out_p.to_string_lossy().to_string();
        }

        // Index anonymized Markdown in BrainPass FTS5 if requested
        let mut brain_doc_id = String::new();
        if req.index_in_brain {
            let v_brain = vault.clone();
            let b_req = IngestBrainDocReq {
                source_kind: "anonimpass".into(),
                source_uri: format!("anonim://{}", scan.path.replace('\\', "/")),
                source_machine: machine.clone(),
                title: format!("[AnonimPass] {}", scan.file_name),
                mime_or_ext: "md".into(),
                raw_markdown: anon_md.clone(),
                sensitivity: sens.clone(),
                allowed_role_ids: Vec::new(),
                allowed_agent_ids: Vec::new(),
                tags: tags.clone(),
                byte_size: scan.byte_size,
                force_reindex: true,
            };
            if let Ok(Ok(bdoc)) = tokio::task::spawn_blocking(move || v_brain.ingest_brain_document(&b_req)).await {
                brain_doc_id = bdoc.id;
            }
        }

        tags.sort();
        tags.dedup();
        let linked_contact_ids: Vec<String> = entity_mappings
            .iter()
            .filter(|m| !m.contact_id.is_empty())
            .map(|m| m.contact_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();

        let item_req = UpsertAnonimItemReq {
            id: None,
            job_id: job_id.clone(),
            source_path: scan.path.clone(),
            file_name: scan.file_name.clone(),
            media_kind: scan.media_kind.clone(),
            ext: scan.ext.clone(),
            byte_size: scan.byte_size,
            markdown_anonymized: anon_md,
            output_md_path,
            brain_doc_id,
            pii_session_id,
            ocr_text: anon_ocr,
            visual_description: anon_desc,
            transcript_text: anon_tr,
            tags,
            redacted_image_path: String::new(),
            face_count: 0,
            faces_redacted_count: 0,
            face_mode: "none".into(),
            pii_tokens_count: pii_cnt,
            secrets_redacted_count: sec_cnt,
            linked_contact_ids,
            entity_mappings,
            engine_used,
            warnings: item_warnings,
        };
        let v_save = vault.clone();
        if let Ok(Ok(saved_item)) =
            tokio::task::spawn_blocking(move || v_save.upsert_anonim_item(&item_req)).await
        {
            processed_items.push(saved_item);
        }
    }

    let job_req = UpsertAnonimJobReq {
        id: Some(job_id.clone()),
        root_path: target.to_string_lossy().to_string(),
        include_subfolders: req.include_subfolders,
        status: "completed".into(),
        total_files: supported_files.len(),
        processed_files: processed_items.len(),
        docs_count,
        images_count,
        videos_count,
        contacts_created: contacts_created_total,
        pii_tokens_count: pii_tokens_total,
        secrets_redacted_count: secrets_total,
        output_dir: req.output_dir.trim().to_string(),
        local_model: chosen_text_model,
        warnings: job_warnings,
    };
    let v_job = vault.clone();
    let saved_job = tokio::task::spawn_blocking(move || v_job.upsert_anonim_job(&job_req))
        .await
        .ok()
        .and_then(|r| r.ok());

    record_audit_event(
        &state,
        "anonimpass_batch_processed",
        &job_id,
        serde_json::json!({
            "root_path": target.to_string_lossy(),
            "processed_files": processed_items.len(),
            "contacts_created": contacts_created_total,
            "pii_tokens": pii_tokens_total,
            "secrets_redacted": secrets_total,
            "how": "AnonimPass Local Vault Pipeline",
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "job": saved_job,
        "items": processed_items,
    }))
    .into_response()
}

pub async fn anonim_jobs_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_anonim_jobs(40)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_items_list_handler(
    State(state): State<AppState>,
    Query(q): Query<AnonimItemsQuery>,
) -> Response {
    let vault = state.vault.clone();
    let lim = q.limit.unwrap_or(150);
    match tokio::task::spawn_blocking(move || {
        vault.search_anonim_items(
            q.q.as_deref(),
            q.media_kind.as_deref(),
            q.job_id.as_deref(),
            lim,
        )
    })
    .await
    {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_item_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_anonim_item(&id)).await {
        Ok(Ok(Some(item))) => Json(item).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "AnonimPass elem nem található."),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_item_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_anonim_item(&id_c)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "anonimpass_item_deleted",
                    &id,
                    serde_json::json!({ "how": "AnonimPass" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_item_rehydrate_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.rehydrate_anonim_item(&id_c)).await {
        Ok(Ok(Some(markdown_rehydrated))) => {
            record_audit_event(
                &state,
                "anonimpass_item_rehydrated",
                &id,
                serde_json::json!({ "how": "AnonimPass Local Vault Rehydrate" }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "markdown_rehydrated": markdown_rehydrated }))
                .into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "AnonimPass elem nem található."),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_entity_links_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_anonim_entity_links(200)).await {
        Ok(Ok(links)) => Json(links).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn anonim_save_redacted_image_handler(
    State(state): State<AppState>,
    Json(req): Json<AnonimSaveRedactedImageReq>,
) -> Response {
    let raw_b64 = req
        .image_base64_png
        .split_once(",")
        .map(|(_, b)| b)
        .unwrap_or(&req.image_base64_png)
        .trim();
    let Ok(png_bytes) = base64::engine::general_purpose::STANDARD.decode(raw_b64) else {
        return api_err(StatusCode::BAD_REQUEST, "Érvénytelen PNG base64 képadat.");
    };
    if png_bytes.len() > 25 * 1024 * 1024 {
        return api_err(StatusCode::BAD_REQUEST, "A kép túl nagy (>25 MB).");
    }

    let source = PathBuf::from(req.source_path.trim());
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("photo")
        .replace(['/', '\\'], "_");
    let out_file_name = format!("{stem}.anon.png");

    let target_dir = req
        .output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| source.parent().map(|p| p.join("anonim_md")))
        .unwrap_or_else(|| state.vault.vault_dir().join("anonim_images"));

    if let Err(e) = fs::create_dir_all(&target_dir) {
        return api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Kimeneti mappa hiba: {e}"),
        );
    }
    let out_path = target_dir.join(&out_file_name);
    if let Err(e) = fs::write(&out_path, &png_bytes) {
        return api_err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Kép mentési hiba: {e}"),
        );
    }
    let out_str = out_path.to_string_lossy().to_string();
    let out_str_c = out_str.clone();
    let item_id_opt = req.item_id.clone().filter(|s| !s.trim().is_empty());
    let vault = state.vault.clone();
    let face_count = req.face_count;
    let faces_redacted_count = req.faces_redacted_count;
    let face_mode = req.face_mode.clone();

    let updated: Option<AnonimItemDto> = if let Some(ref iid) = item_id_opt {
        let iid_c = iid.clone();
        let fm_c = face_mode.clone();
        tokio::task::spawn_blocking(move || {
            vault.update_anonim_item_face_redaction(
                &iid_c,
                &out_str_c,
                face_count,
                faces_redacted_count,
                &fm_c,
            )
        })
        .await
        .ok()
        .and_then(|r| r.ok())
        .flatten()
    } else {
        None
    };

    record_audit_event(
        &state,
        "anonimpass_face_redacted",
        item_id_opt.as_deref().unwrap_or(&out_str),
        serde_json::json!({
            "redacted_image_path": out_str,
            "face_count": face_count,
            "faces_redacted_count": faces_redacted_count,
            "face_mode": face_mode,
            "how": "AnonimPass Local Face Redactor",
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "redacted_image_path": out_str,
        "item": updated,
    }))
    .into_response()
}

pub async fn anonim_media_preview_handler(Query(q): Query<AnonimMediaPreviewQuery>) -> Response {
    let pb = match resolve_target_path(&q.path) {
        Ok(p) if p.is_file() => p,
        _ => return api_err(StatusCode::NOT_FOUND, "Médiafájl nem található."),
    };
    let ext = pb
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => return api_err(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Nem támogatott előnézeti fájltípus."),
    };
    let Ok(meta) = fs::metadata(&pb) else {
        return api_err(StatusCode::NOT_FOUND, "Médiafájl nem olvasható.");
    };
    if meta.len() > 64 * 1024 * 1024 {
        return api_err(StatusCode::PAYLOAD_TOO_LARGE, "Az előnézeti fájl túl nagy (>64 MB).");
    }
    let Ok(bytes) = fs::read(&pb) else {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, "Médiafájl olvasási hiba.");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| api_err(StatusCode::INTERNAL_SERVER_ERROR, "HTTP response build error"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_warnings_trigger_for_low_ram_or_missing_local_tools() {
        let warns = build_capabilities_warnings(false, 4.0, false, &[], &[], false, false);
        let codes: Vec<&str> = warns.iter().map(|w| w.code.as_str()).collect();
        assert!(codes.contains(&"low_ram_or_mobile"));
        assert!(codes.contains(&"ollama_unavailable"));
        assert!(codes.contains(&"vision_ocr_unavailable"));
        assert!(codes.contains(&"video_ffmpeg_unavailable"));
    }

    #[test]
    fn heuristic_entities_extract_person_company_contact_fields() {
        let txt = "Szerződő: TechNova Solutions Kft.\nKapcsolattartó: Dr. Nagy Péter\nE-mail: peter.nagy@technova.hu | Tel: +36 70 111 2233\nWeb: https://technova.hu";
        let ents = extract_heuristic_entities(txt);
        assert!(ents.iter().any(|e| e.company.contains("TechNova Solutions Kft.")));
        assert!(ents.iter().any(|e| e.email == "peter.nagy@technova.hu"));
    }
}
