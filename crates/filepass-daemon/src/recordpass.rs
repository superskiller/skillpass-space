use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use filepass_vault::{
    CreateNoteReq, CreateRecordPassCalendarEventReq, CreateRecordPassHistoryReq,
    CreateRecordPassMeetingReq, CreateRecordPassNoteReq, CreateRecordPassPolishReq,
    RecordPassMetricsDto, RecordPassSettingsDto, UpdateRecordPassDictionaryReq,
    UpdateRecordPassHistoryReq, UpdateRecordPassLinkReq, UpdateRecordPassMeetingReq,
    UpdateRecordPassNoteReq, UpdateRecordPassPolishReq, UpsertRecordPassDictionaryReq,
    UpsertRecordPassLinkReq, build_asr_initial_prompt, extract_meeting_summary_local,
    format_dictation_local, parse_ics_events, polish_text_local, validate_qa_polish_output,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use sysinfo::System;

use crate::{AppState, api_err, record_audit_event};

pub const ALLOWED_GGML_MODELS: &[(&str, u64)] = &[
    ("ggml-large-v3-turbo-q5_0.bin", 574_041_195),
    ("ggml-small-q5_1.bin", 190_085_487),
    ("ggml-base-q5_1.bin", 59_707_625),
];

#[derive(Debug, Clone, Serialize)]
pub struct NativeModelDownloadProgress {
    pub model_file: String,
    pub status: String,
    pub bytes_downloaded: u64,
    pub total_bytes: u64,
    pub pct: u8,
    pub source: String,
    pub error: Option<String>,
}

fn model_downloads_map() -> &'static Mutex<HashMap<String, NativeModelDownloadProgress>> {
    static MAP: OnceLock<Mutex<HashMap<String, NativeModelDownloadProgress>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
pub struct RecordPassCpuStatusDto {
    pub cpu_cores: usize,
    pub total_ram_mb: u64,
    pub available_ram_mb: u64,
    pub recommended_model_id: String,
    pub has_whisper_cli: bool,
    pub whisper_cli_path: String,
    pub native_models_dir: String,
    pub native_models_installed: Vec<String>,
    pub has_ollama: bool,
    pub ollama_running: bool,
    pub ollama_models: Vec<String>,
    pub recommended_qa_model: String,
    pub cloud_asr_configured: bool,
    pub cloud_asr_provider: String,
    pub settings: RecordPassSettingsDto,
    pub metrics: RecordPassMetricsDto,
    pub mcp_http_url: String,
    pub mcp_tools: Vec<String>,
}

fn skillpass_recordpass_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("SkillPass")
                .join("recordpass");
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("SkillPass").join("recordpass");
        }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
            && !xdg.trim().is_empty()
        {
            return PathBuf::from(xdg).join("SkillPass").join("recordpass");
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("SkillPass")
                .join("recordpass");
        }
    }
    std::env::temp_dir().join("SkillPass").join("recordpass")
}

pub fn recordpass_native_models_dir() -> PathBuf {
    skillpass_recordpass_data_dir().join("models")
}

fn recordpass_native_bin_dir() -> PathBuf {
    skillpass_recordpass_data_dir().join("bin")
}

fn is_executable_file(p: &Path) -> bool {
    if !p.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        p.metadata()
            .map(|m| m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_cli_in_path(bin: &str) -> Option<PathBuf> {
    let checker = if cfg!(target_os = "windows") { "where" } else { "which" };
    let out = std::process::Command::new(checker)
        .arg(bin)
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    if first.is_empty() {
        return None;
    }
    let p = PathBuf::from(first);
    if is_executable_file(&p) { Some(p) } else { None }
}

fn probe_cli_exists(bin: &str) -> bool {
    find_cli_in_path(bin).is_some()
}

pub fn resolve_whisper_cli_path(configured: &str) -> Option<PathBuf> {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        let p = PathBuf::from(trimmed);
        if is_executable_file(&p) {
            return Some(p);
        }
    }
    let bin_name = if cfg!(target_os = "windows") {
        "whisper-cli.exe"
    } else {
        "whisper-cli"
    };
    let app_bin = recordpass_native_bin_dir().join(bin_name);
    if is_executable_file(&app_bin) {
        return Some(app_bin);
    }
    #[cfg(target_os = "macos")]
    for cand in [
        "/opt/homebrew/bin/whisper-cli",
        "/usr/local/bin/whisper-cli",
        "/opt/homebrew/bin/whisper-cpp",
        "/usr/local/bin/whisper-cpp",
    ] {
        let p = PathBuf::from(cand);
        if is_executable_file(&p) {
            return Some(p);
        }
    }
    for name in ["whisper-cli", "whisper-cpp", "whisper"] {
        if let Some(p) = find_cli_in_path(name) {
            return Some(p);
        }
    }
    None
}

fn list_installed_ggml_models(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for (fname, _) in ALLOWED_GGML_MODELS {
        let p = dir.join(fname);
        if let Ok(meta) = p.metadata()
            && meta.is_file()
            && meta.len() > 1_000_000
        {
            out.push((*fname).to_string());
        }
    }
    out
}

fn pick_recommended_qa_model(models: &[String]) -> String {
    let preferred = [
        "qwen3:1.7b",
        "qwen3:4b",
        "qwen2.5:3b",
        "qwen2.5:1.5b",
        "gemma3:4b",
        "gemma3:1b",
        "gemma2:2b",
        "llama3.2:3b",
    ];
    for p in preferred {
        if let Some(hit) = models.iter().find(|m| m.eq_ignore_ascii_case(p)) {
            return hit.clone();
        }
    }
    for p in ["qwen3", "qwen2.5", "gemma3", "gemma2", "llama3.2"] {
        if let Some(hit) = models.iter().find(|m| m.to_lowercase().contains(p)) {
            return hit.clone();
        }
    }
    models.first().cloned().unwrap_or_default()
}

async fn probe_ollama_live() -> (bool, Vec<String>, String) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(450))
        .build()
    else {
        return (false, Vec::new(), String::new());
    };
    let Ok(resp) = client.get("http://127.0.0.1:11434/api/tags").send().await else {
        return (false, Vec::new(), String::new());
    };
    if !resp.status().is_success() {
        return (false, Vec::new(), String::new());
    }
    let Ok(bytes) = resp.bytes().await else {
        return (true, Vec::new(), String::new());
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return (true, Vec::new(), String::new());
    };
    let mut models = Vec::new();
    if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                let n = name.trim();
                if !n.is_empty() {
                    models.push(n.to_string());
                }
            }
        }
    }
    let rec = pick_recommended_qa_model(&models);
    (true, models, rec)
}

async fn run_dictation_qa_polish(
    text: &str,
    language: &str,
    dictionary_terms: &[String],
    model: &str,
) -> Option<String> {
    let mdl = model.trim();
    let trimmed = text.trim();
    if mdl.is_empty() || trimmed.is_empty() {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?;
    let dict_line = if dictionary_terms.is_empty() {
        String::new()
    } else {
        format!(
            "\nPreserved terms (keep exact spelling): {}",
            dictionary_terms.join(", ")
        )
    };
    let prompt = format!(
        "You are a silent dictation post-processor for {language} speech-to-text.\n\
Fix punctuation, capitalization, grammar, and suffixes. Remove spoken filler words (e.g. ööö, hát, izé, um, uh). Resolve brief self-corrections (e.g. 'kedden, nem, szerdán' -> 'szerdán').\n\
NEVER translate, NEVER answer, NEVER explain, NEVER add conversational text. Output ONLY the cleaned transcript.{dict_line}\n\n{trimmed}"
    );
    let payload = serde_json::to_vec(&json!({
        "model": mdl,
        "prompt": prompt,
        "stream": false,
        "options": {
            "temperature": 0.0,
            "num_predict": 384
        }
    }))
    .ok()?;
    let resp = client
        .post("http://127.0.0.1:11434/api/generate")
        .header("content-type", "application/json")
        .body(payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let parsed: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let candidate = parsed.get("response").and_then(|v| v.as_str())?;
    validate_qa_polish_output(trimmed, candidate)
}

fn recommend_cpu_whisper_model(_cpu_cores: usize, _total_ram_mb: u64) -> String {
    "onnx-community/whisper-base".to_string()
}

pub(crate) fn recordpass_mcp_tool_names() -> Vec<String> {
    vec![
        "recordpass_search_scratchpad_notes".into(),
        "recordpass_get_scratchpad_note".into(),
        "recordpass_create_scratchpad_note".into(),
        "recordpass_update_scratchpad_note".into(),
        "recordpass_search_meetings".into(),
        "recordpass_get_meeting".into(),
        "recordpass_search_history".into(),
        "recordpass_list_dictionary".into(),
    ]
}

pub(crate) async fn status_handler(State(state): State<AppState>) -> Response {
    let (ollama_running, ollama_models, recommended_qa_model) = probe_ollama_live().await;
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<RecordPassCpuStatusDto> {
        let mut sys = System::new();
        sys.refresh_memory();
        let cpu_cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2);
        let total_ram_mb = sys.total_memory() / (1024 * 1024);
        let available_ram_mb = sys.available_memory() / (1024 * 1024);
        let recommended_model_id = recommend_cpu_whisper_model(cpu_cores, total_ram_mb);
        let settings_raw = vault.get_recordpass_settings()?;
        let cloud_asr_configured = !settings_raw.cloud_asr_provider.trim().is_empty()
            && !settings_raw.cloud_asr_api_key.trim().is_empty();
        let cloud_asr_provider = settings_raw.cloud_asr_provider.trim().to_lowercase();
        let cli_path = resolve_whisper_cli_path(&settings_raw.whisper_cli_path);
        let has_whisper_cli = cli_path.is_some();
        let whisper_cli_path = cli_path
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let models_dir = recordpass_native_models_dir();
        let native_models_installed = list_installed_ggml_models(&models_dir);
        let has_ollama = ollama_running || probe_cli_exists("ollama");
        let metrics = vault.recordpass_metrics()?;
        let mut settings = settings_raw;
        if !settings.cloud_asr_api_key.is_empty() {
            settings.cloud_asr_api_key = "__KEEP__".to_string();
        }
        Ok(RecordPassCpuStatusDto {
            cpu_cores,
            total_ram_mb,
            available_ram_mb,
            recommended_model_id,
            has_whisper_cli,
            whisper_cli_path,
            native_models_dir: models_dir.to_string_lossy().into_owned(),
            native_models_installed,
            has_ollama,
            ollama_running,
            ollama_models,
            recommended_qa_model,
            cloud_asr_configured,
            cloud_asr_provider,
            settings,
            metrics,
            mcp_http_url: "http://127.0.0.1:47832/mcp".to_string(),
            mcp_tools: recordpass_mcp_tool_names(),
        })
    })
    .await;
    match res {
        Ok(Ok(dto)) => Json(dto).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn save_settings_handler(
    State(state): State<AppState>,
    Json(req): Json<RecordPassSettingsDto>,
) -> Response {
    let vault = state.vault.clone();
    let mut req_copy = req.clone();
    match tokio::task::spawn_blocking(move || {
        if req_copy.cloud_asr_api_key == "__KEEP__" {
            let existing = vault.get_recordpass_settings().unwrap_or_default();
            req_copy.cloud_asr_api_key = existing.cloud_asr_api_key;
        }
        req_copy.cloud_asr_provider = req_copy.cloud_asr_provider.trim().to_lowercase();
        req_copy.cloud_asr_model = req_copy.cloud_asr_model.trim().to_string();
        vault.save_recordpass_settings(&req_copy)
    })
    .await
    {
        Ok(Ok(mut saved)) => {
            record_audit_event(
                &state,
                "recordpass_settings_updated",
                "recordpass",
                json!({
                    "model_id": saved.model_id,
                    "language": saved.language,
                    "auto_paste": saved.auto_paste,
                    "capture_browser_url": saved.capture_browser_url,
                    "local_only_formatting": saved.local_only_formatting,
                    "retention_days": saved.retention_days,
                    "cloud_asr_provider": saved.cloud_asr_provider,
                    "cloud_asr_configured": !saved.cloud_asr_api_key.is_empty(),
                    "macos_speech_allow_server": saved.macos_speech_allow_server,
                }),
            )
            .await;
            if !saved.cloud_asr_api_key.is_empty() {
                saved.cloud_asr_api_key = "__KEEP__".to_string();
            }
            Json(saved).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct SearchQuery {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub include_deleted: Option<bool>,
}

pub(crate) async fn list_history_handler(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let limit = q.limit.unwrap_or(100);
    let query = q.q;
    match tokio::task::spawn_blocking(move || vault.list_recordpass_history(&query, limit)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn create_history_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRecordPassHistoryReq>,
) -> Response {
    let want_qa = req.apply_formatting;
    let vault = state.vault.clone();
    let created = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let item = vault.create_recordpass_history(req)?;
        let settings = vault.get_recordpass_settings()?;
        let dict = vault.list_recordpass_dictionary("", false).unwrap_or_default();
        Ok((item, settings, dict))
    })
    .await;

    let (mut item, settings, dict) = match created {
        Ok(Ok(tuple)) => tuple,
        Ok(Err(e)) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if want_qa && settings.auto_qa_polish {
        let mut qa_model = if !settings.qa_ollama_model.trim().is_empty() {
            settings.qa_ollama_model.trim().to_string()
        } else if !settings.ollama_model.trim().is_empty() {
            settings.ollama_model.trim().to_string()
        } else {
            String::new()
        };
        let (running, _models, rec) = probe_ollama_live().await;
        if running {
            if qa_model.is_empty() {
                qa_model = rec;
            }
            if !qa_model.is_empty() {
                let terms: Vec<String> = dict
                    .iter()
                    .filter(|d| !d.is_deleted && !d.replacement.trim().is_empty())
                    .take(20)
                    .map(|d| d.replacement.trim().to_string())
                    .collect();
                let source_text = if item.tone_matched_text.trim().is_empty() {
                    item.formatted_text.clone()
                } else {
                    item.tone_matched_text.clone()
                };
                if let Some(polished) =
                    run_dictation_qa_polish(&source_text, &item.language, &terms, &qa_model).await
                {
                    let vault2 = state.vault.clone();
                    let hist_id = item.id.clone();
                    let polished_clone = polished.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        vault2.set_recordpass_history_tone_matched(&hist_id, &polished_clone)
                    })
                    .await;
                    item.tone_matched_text = polished;
                }
            }
        }
    }

    (StatusCode::CREATED, Json(item)).into_response()
}

pub(crate) async fn update_history_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassHistoryReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_history(&id, req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_history_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_log = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_history(&id)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "recordpass_history_deleted",
                    &id_log,
                    json!({}),
                )
                .await;
            }
            Json(json!({ "deleted": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct PurgeHistoryReq {
    #[serde(default)]
    pub older_than_days: Option<u32>,
}

pub(crate) async fn purge_history_handler(
    State(state): State<AppState>,
    Json(req): Json<PurgeHistoryReq>,
) -> Response {
    let vault = state.vault.clone();
    let days = req.older_than_days;
    match tokio::task::spawn_blocking(move || vault.purge_recordpass_history(days)).await {
        Ok(Ok(removed)) => {
            record_audit_event(
                &state,
                "recordpass_history_purged",
                "recordpass",
                json!({ "removed": removed, "older_than_days": days }),
            )
            .await;
            Json(json!({ "removed": removed })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct FormatPreviewReq {
    #[serde(default)]
    pub raw_text: String,
    #[serde(default)]
    pub style_preset: String,
    #[serde(default)]
    pub app_name: String,
}

pub(crate) async fn format_preview_handler(
    State(state): State<AppState>,
    Json(req): Json<FormatPreviewReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let settings = vault.get_recordpass_settings()?;
        let entries = vault.list_recordpass_dictionary("", false)?;
        Ok(format_dictation_local(
            &req.raw_text,
            &req.style_preset,
            &req.app_name,
            &settings,
            &entries,
        ))
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct PolishRunReq {
    #[serde(default)]
    pub initial_text: String,
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub instruction: String,
    #[serde(default)]
    pub prompt_name: String,
    #[serde(default)]
    pub shortcut_key: String,
    #[serde(default)]
    pub use_ollama: bool,
    #[serde(default)]
    pub ollama_model: String,
}

async fn try_ollama_polish(text: &str, instruction: &str, model: &str) -> Option<String> {
    let mdl = model.trim();
    if mdl.is_empty() {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .ok()?;
    let prompt = if instruction.trim().is_empty() {
        format!("Javítsd ki és fogalmazd meg tisztán, röviden a következő szöveget. Csak az új szöveget add vissza:\n\n{text}")
    } else {
        format!("Utasítás: {instruction}\nCsak a végeredmény szöveget add vissza:\n\n{text}")
    };
    let payload = serde_json::to_vec(&json!({
        "model": mdl,
        "prompt": prompt,
        "stream": false
    }))
    .ok()?;
    let resp = client
        .post("http://127.0.0.1:11434/api/generate")
        .header("content-type", "application/json")
        .body(payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let parsed: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let out = parsed.get("response").and_then(|v| v.as_str())?.trim();
    if out.is_empty() { None } else { Some(out.to_string()) }
}

pub(crate) async fn list_polish_handler(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let lim = q.limit.unwrap_or(60);
    match tokio::task::spawn_blocking(move || vault.list_recordpass_polish(lim)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn create_polish_handler(
    State(state): State<AppState>,
    Json(req): Json<PolishRunReq>,
) -> Response {
    let t0 = std::time::Instant::now();
    let mut polished_text = String::new();
    let mut provider = "local".to_string();
    let mut model_ver = "local-rules-v1".to_string();

    if req.use_ollama && !req.ollama_model.trim().is_empty() {
        if let Some(out) = try_ollama_polish(&req.initial_text, &req.instruction, &req.ollama_model).await {
            polished_text = out;
            provider = "ollama_local".to_string();
            model_ver = req.ollama_model.trim().to_string();
        }
    }
    if polished_text.is_empty() {
        let (local_out, _) = polish_text_local(&req.initial_text, &req.instruction, &req.prompt_name);
        polished_text = local_out;
    }
    let processing_ms = t0.elapsed().as_millis() as i64;
    let create_req = CreateRecordPassPolishReq {
        initial_text: req.initial_text,
        polished_text,
        app_name: req.app_name,
        instruction: req.instruction,
        prompt_name: req.prompt_name,
        shortcut_key: req.shortcut_key,
        model_version: model_ver,
        used_provider: provider,
        processing_ms,
    };
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_recordpass_polish(create_req)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn update_polish_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassPolishReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_polish(&id, req)).await {
        Ok(Ok(ok)) => Json(json!({ "updated": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_dictionary_handler(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let inc_del = q.include_deleted.unwrap_or(false);
    let query = q.q;
    match tokio::task::spawn_blocking(move || vault.list_recordpass_dictionary(&query, inc_del)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn upsert_dictionary_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertRecordPassDictionaryReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_recordpass_dictionary(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            (StatusCode::CREATED, Json(item)).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn update_dictionary_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassDictionaryReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_dictionary(&id, req)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(json!({ "updated": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_dictionary_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_dictionary(&id)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(json!({ "deleted": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_notes_handler(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let inc = q.include_deleted.unwrap_or(false);
    let query = q.q;
    match tokio::task::spawn_blocking(move || vault.list_recordpass_notes(&query, inc)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn create_note_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRecordPassNoteReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_recordpass_note(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            (StatusCode::CREATED, Json(item)).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn update_note_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassNoteReq>,
) -> Response {
    let was_final = req.finalized == Some(true);
    let vault = state.vault.clone();
    let id_log = id.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_note(&id, req)).await {
        Ok(Ok(item)) => {
            if was_final {
                record_audit_event(
                    &state,
                    "recordpass_note_finalized",
                    &id_log,
                    json!({ "title": item.title }),
                )
                .await;
            }
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_note_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_note(&id, false)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(json!({ "deleted": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_note_versions_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_recordpass_note_versions(&id)).await {
        Ok(Ok(vers)) => Json(vers).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn restore_note_version_handler(
    State(state): State<AppState>,
    AxumPath((id, version_id)): AxumPath<(String, String)>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.restore_recordpass_note_version(&id, &version_id)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn note_to_notespass_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_log = id.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let rp_note = vault
            .get_recordpass_note(&id)?
            .ok_or_else(|| anyhow::anyhow!("RecordPass note not found"))?;
        let created = vault.create_note(CreateNoteReq {
            title: rp_note.title.clone(),
            body: rp_note.content.clone(),
            labels: vec!["recordpass".to_string()],
            ..Default::default()
        })?;
        let _ = vault.update_recordpass_note(
            &id,
            UpdateRecordPassNoteReq {
                linked_notespass_id: Some(created.id.clone()),
                change_reason: Some("export_notespass".into()),
                ..Default::default()
            },
        )?;
        Ok(created)
    })
    .await;
    match res {
        Ok(Ok(note)) => {
            record_audit_event(
                &state,
                "recordpass_note_exported_to_notespass",
                &id_log,
                json!({ "notespass_id": note.id }),
            )
            .await;
            Json(note).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_meetings_handler(
    State(state): State<AppState>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let inc = q.include_deleted.unwrap_or(false);
    let query = q.q;
    match tokio::task::spawn_blocking(move || vault.list_recordpass_meetings(&query, inc)).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn create_meeting_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRecordPassMeetingReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_recordpass_meeting(req)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn update_meeting_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassMeetingReq>,
) -> Response {
    let was_final = req.finalized == Some(true);
    let vault = state.vault.clone();
    let id_log = id.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_meeting(&id, req)).await {
        Ok(Ok(item)) => {
            if was_final {
                record_audit_event(
                    &state,
                    "recordpass_meeting_finalized",
                    &id_log,
                    json!({ "title": item.title }),
                )
                .await;
            }
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_meeting_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_meeting(&id, false)).await {
        Ok(Ok(deleted)) => Json(json!({ "deleted": deleted })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_meeting_versions_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_recordpass_meeting_versions(&id)).await {
        Ok(Ok(vers)) => Json(vers).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn extract_meeting_summary_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let m = vault
            .get_recordpass_meeting(&id)?
            .ok_or_else(|| anyhow::anyhow!("RecordPass meeting not found"))?;
        let transcript = if !m.refined_transcript.trim().is_empty() {
            &m.refined_transcript
        } else {
            &m.live_transcript
        };
        let (summary, actions) = extract_meeting_summary_local(&m.title, &m.content, transcript);
        vault.update_recordpass_meeting(
            &id,
            UpdateRecordPassMeetingReq {
                summary: Some(summary),
                action_items: Some(actions),
                ..Default::default()
            },
        )
    })
    .await
    {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_links_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_recordpass_links()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn upsert_link_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertRecordPassLinkReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_recordpass_link(req)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn update_link_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateRecordPassLinkReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_recordpass_link(&id, req)).await {
        Ok(Ok(ok)) => Json(json!({ "updated": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_link_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_link(&id)).await {
        Ok(Ok(deleted)) => Json(json!({ "deleted": deleted })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn list_calendar_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_recordpass_calendar_events()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn create_calendar_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateRecordPassCalendarEventReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_recordpass_calendar_event(req)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ImportIcsReq {
    #[serde(default)]
    pub ics_text: String,
}

pub(crate) async fn import_ics_handler(
    State(state): State<AppState>,
    Json(req): Json<ImportIcsReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<_>> {
        let events = parse_ics_events(&req.ics_text);
        let mut out = Vec::new();
        for ev in events {
            out.push(vault.create_recordpass_calendar_event(ev)?);
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(imported)) => Json(json!({ "imported": imported.len(), "events": imported })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn delete_calendar_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_recordpass_calendar_event(&id)).await {
        Ok(Ok(deleted)) => Json(json!({ "deleted": deleted })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn export_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.export_recordpass_all()).await {
        Ok(Ok(dto)) => {
            record_audit_event(
                &state,
                "recordpass_data_exported",
                "recordpass",
                json!({
                    "history": dto.history.len(),
                    "notes": dto.notes.len(),
                    "meetings": dto.meetings.len(),
                }),
            )
            .await;
            Json(dto).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct TranscribeNativeReq {
    #[serde(default)]
    pub wav_base64: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub model_file: String,
    #[serde(default)]
    pub context_hint: String,
}

fn strip_whisper_artifacts(text: &str) -> String {
    let mut s = text.trim().to_string();
    for tok in [
        "[BLANK_AUDIO]",
        "(silence)",
        "[silence]",
        "[Music]",
        "(music)",
        "[MUSIC]",
    ] {
        s = s.replace(tok, " ");
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_allowlisted_ggml_model(name: &str) -> Option<u64> {
    ALLOWED_GGML_MODELS
        .iter()
        .find(|(f, _)| *f == name)
        .map(|(_, sz)| *sz)
}

pub(crate) async fn transcribe_native_handler(
    State(state): State<AppState>,
    Json(req): Json<TranscribeNativeReq>,
) -> Response {
    let t0 = std::time::Instant::now();
    let wav_b64 = req.wav_base64.trim();
    if wav_b64.is_empty() {
        return Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": 0,
            "engine": "whisper-cli",
            "model": req.model_file,
            "error": "Empty audio buffer"
        }))
        .into_response();
    }
    let wav_bytes = match base64::engine::general_purpose::STANDARD.decode(wav_b64) {
        Ok(b) if b.len() <= 32 * 1024 * 1024 => b,
        Ok(_) => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": 0,
                "engine": "whisper-cli",
                "model": req.model_file,
                "error": "Audio buffer exceeds 32 MB limit"
            }))
            .into_response();
        }
        Err(e) => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": 0,
                "engine": "whisper-cli",
                "model": req.model_file,
                "error": format!("Invalid base64 WAV: {e}")
            }))
            .into_response();
        }
    };

    let model_file = if req.model_file.trim().is_empty() {
        "ggml-large-v3-turbo-q5_0.bin".to_string()
    } else {
        req.model_file.trim().to_string()
    };
    if is_allowlisted_ggml_model(&model_file).is_none() {
        return Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": 0,
            "engine": "whisper-cli",
            "model": model_file,
            "error": "Disallowed GGML model filename"
        }))
        .into_response();
    }

    let vault = state.vault.clone();
    let context_hint = req.context_hint.clone();
    let lang = req.language.trim().to_lowercase();
    let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let settings = vault.get_recordpass_settings().map_err(|e| e.to_string())?;
        let cli = resolve_whisper_cli_path(&settings.whisper_cli_path)
            .ok_or_else(|| "whisper-cli binary not found".to_string())?;
        let model_path = recordpass_native_models_dir().join(&model_file);
        if !model_path.is_file() {
            return Err(format!("Model not installed: {model_file}"));
        }
        let entries = vault.list_recordpass_dictionary("", false).unwrap_or_default();
        let prompt = build_asr_initial_prompt(&entries, &context_hint);

        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_wav = std::env::temp_dir().join(format!(
            "sp_rp_{}_{}.wav",
            std::process::id(),
            stamp
        ));
        std::fs::write(&temp_wav, &wav_bytes).map_err(|e| format!("temp wav write: {e}"))?;

        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4);
        let mut cmd = std::process::Command::new(&cli);
        cmd.arg("-m")
            .arg(&model_path)
            .arg("-f")
            .arg(&temp_wav)
            .arg("--no-timestamps")
            .arg("-nt")
            .arg("-t")
            .arg(threads.to_string())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        if !lang.is_empty() && lang != "auto" {
            let iso = if lang.len() > 2 { &lang[..2] } else { &lang };
            cmd.arg("-l").arg(iso);
        }
        if !prompt.is_empty() {
            cmd.arg("--prompt").arg(&prompt);
        }

        let spawn_res = cmd.spawn();
        let mut child = match spawn_res {
            Ok(c) => c,
            Err(e) => {
                let _ = std::fs::remove_file(&temp_wav);
                return Err(format!("whisper-cli spawn failed: {e}"));
            }
        };

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let exit_status = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Ok(st),
                Ok(None) => {
                    if std::time::Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        break Err("whisper-cli timed out (30 s)".to_string());
                    }
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(format!("whisper-cli wait failed: {e}"));
                }
            }
        };

        let mut stdout_buf = String::new();
        if let Some(mut out) = child.stdout.take() {
            use std::io::Read;
            let _ = out.read_to_string(&mut stdout_buf);
        }
        let _ = std::fs::remove_file(&temp_wav);

        let st = exit_status?;
        if !st.success() {
            return Err(format!("whisper-cli exited with {st}"));
        }
        Ok(strip_whisper_artifacts(&stdout_buf))
    })
    .await;

    let elapsed_ms = t0.elapsed().as_millis() as u64;
    match res {
        Ok(Ok(text)) => Json(json!({
            "ok": true,
            "text": text,
            "elapsed_ms": elapsed_ms,
            "engine": "whisper-cli",
            "model": req.model_file,
            "error": serde_json::Value::Null
        }))
        .into_response(),
        Ok(Err(err)) => Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": elapsed_ms,
            "engine": "whisper-cli",
            "model": req.model_file,
            "error": err
        }))
        .into_response(),
        Err(e) => Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": elapsed_ms,
            "engine": "whisper-cli",
            "model": req.model_file,
            "error": e.to_string()
        }))
        .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct DownloadNativeModelReq {
    #[serde(default)]
    pub model_file: String,
    #[serde(default)]
    pub allow_hf_fallback: bool,
}

fn update_dl_progress(entry: NativeModelDownloadProgress) {
    if let Ok(mut map) = model_downloads_map().lock() {
        map.insert(entry.model_file.clone(), entry);
    }
}

pub(crate) async fn download_native_model_handler(
    Json(req): Json<DownloadNativeModelReq>,
) -> Response {
    let model_file = req.model_file.trim().to_string();
    let Some(expected_bytes) = is_allowlisted_ggml_model(&model_file) else {
        return api_err(StatusCode::BAD_REQUEST, "Ismeretlen vagy nem engedélyezett GGML modell.");
    };
    let models_dir = recordpass_native_models_dir();
    if let Err(e) = std::fs::create_dir_all(&models_dir) {
        return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("mkdir failed: {e}"));
    }
    let dest = models_dir.join(&model_file);
    if dest.metadata().map(|m| m.len() > 1_000_000).unwrap_or(false) {
        update_dl_progress(NativeModelDownloadProgress {
            model_file: model_file.clone(),
            status: "done".into(),
            bytes_downloaded: expected_bytes,
            total_bytes: expected_bytes,
            pct: 100,
            source: "local".into(),
            error: None,
        });
        return Json(json!({ "ok": true, "status": "done", "model_file": model_file })).into_response();
    }

    let already_running = model_downloads_map()
        .lock()
        .ok()
        .and_then(|m| m.get(&model_file).map(|p| p.status == "downloading"))
        .unwrap_or(false);
    if already_running {
        return Json(json!({ "ok": true, "status": "downloading", "model_file": model_file })).into_response();
    }

    update_dl_progress(NativeModelDownloadProgress {
        model_file: model_file.clone(),
        status: "downloading".into(),
        bytes_downloaded: 0,
        total_bytes: expected_bytes,
        pct: 0,
        source: "eu_cosmos".into(),
        error: None,
    });

    let allow_hf = req.allow_hf_fallback;
    let model_bg = model_file.clone();
    tokio::spawn(async move {
        let mut sources = vec![(
            "eu_cosmos",
            format!("https://models.skillpass.space/hf/ggerganov/whisper.cpp/resolve/main/{model_bg}"),
        )];
        if allow_hf {
            sources.push((
                "huggingface",
                format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{model_bg}"),
            ));
        }

        let client = match reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(600))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                update_dl_progress(NativeModelDownloadProgress {
                    model_file: model_bg,
                    status: "error".into(),
                    bytes_downloaded: 0,
                    total_bytes: expected_bytes,
                    pct: 0,
                    source: "eu_cosmos".into(),
                    error: Some(e.to_string()),
                });
                return;
            }
        };

        let mut last_err = String::from("Download failed");
        let part_path = models_dir.join(format!("{model_bg}.part"));
        for (src_name, url) in sources {
            match client.get(&url).send().await {
                Ok(mut resp) if resp.status().is_success() => {
                    let total = resp.content_length().unwrap_or(expected_bytes);
                    let mut file = match tokio::fs::File::create(&part_path).await {
                        Ok(f) => f,
                        Err(e) => {
                            last_err = e.to_string();
                            continue;
                        }
                    };
                    let mut downloaded: u64 = 0;
                    let mut write_err: Option<String> = None;
                    use tokio::io::AsyncWriteExt;
                    loop {
                        match resp.chunk().await {
                            Ok(Some(chunk)) => {
                                if let Err(e) = file.write_all(&chunk).await {
                                    write_err = Some(e.to_string());
                                    break;
                                }
                                downloaded += chunk.len() as u64;
                                let pct = if total > 0 {
                                    ((downloaded.saturating_mul(100)) / total).min(99) as u8
                                } else {
                                    0
                                };
                                update_dl_progress(NativeModelDownloadProgress {
                                    model_file: model_bg.clone(),
                                    status: "downloading".into(),
                                    bytes_downloaded: downloaded,
                                    total_bytes: total,
                                    pct,
                                    source: src_name.into(),
                                    error: None,
                                });
                            }
                            Ok(None) => break,
                            Err(e) => {
                                write_err = Some(e.to_string());
                                break;
                            }
                        }
                    }
                    let _ = file.flush().await;
                    drop(file);
                    if let Some(e) = write_err {
                        let _ = tokio::fs::remove_file(&part_path).await;
                        last_err = e;
                        continue;
                    }
                    if downloaded < 1_000_000 {
                        let _ = tokio::fs::remove_file(&part_path).await;
                        last_err = "Downloaded file too small".into();
                        continue;
                    }
                    if let Err(e) = tokio::fs::rename(&part_path, &dest).await {
                        last_err = e.to_string();
                        continue;
                    }
                    update_dl_progress(NativeModelDownloadProgress {
                        model_file: model_bg,
                        status: "done".into(),
                        bytes_downloaded: downloaded,
                        total_bytes: downloaded,
                        pct: 100,
                        source: src_name.into(),
                        error: None,
                    });
                    return;
                }
                Ok(resp) => {
                    last_err = format!("HTTP {} from {src_name}", resp.status());
                }
                Err(e) => {
                    last_err = format!("{src_name}: {e}");
                }
            }
        }
        update_dl_progress(NativeModelDownloadProgress {
            model_file: model_bg,
            status: "error".into(),
            bytes_downloaded: 0,
            total_bytes: expected_bytes,
            pct: 0,
            source: "eu_cosmos".into(),
            error: Some(last_err),
        });
    });

    Json(json!({ "ok": true, "status": "downloading", "model_file": model_file })).into_response()
}

pub(crate) async fn native_model_progress_handler() -> Response {
    let list: Vec<NativeModelDownloadProgress> = model_downloads_map()
        .lock()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default();
    Json(json!({ "downloads": list })).into_response()
}

pub(crate) async fn install_native_engine_handler() -> Response {
    if let Some(existing) = resolve_whisper_cli_path("") {
        return Json(json!({
            "ok": true,
            "started": false,
            "detail": "whisper-cli már telepítve van.",
            "cli_path": existing.to_string_lossy()
        }))
        .into_response();
    }
    #[cfg(target_os = "macos")]
    {
        let brew = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"]
            .into_iter()
            .find(|p| is_executable_file(Path::new(p)));
        if let Some(brew_bin) = brew {
            let brew_bin = brew_bin.to_string();
            let spawned = std::process::Command::new(&brew_bin)
                .args(["install", "whisper-cpp"])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
            return match spawned {
                Ok(_) => Json(json!({
                    "ok": true,
                    "started": true,
                    "detail": "Homebrew telepítés elindult a háttérben (brew install whisper-cpp). ~30-60 mp múlva frissítsd az állapotot.",
                    "cli_path": ""
                }))
                .into_response(),
                Err(e) => Json(json!({
                    "ok": false,
                    "started": false,
                    "detail": format!("Homebrew hiba: {e}"),
                    "cli_path": ""
                }))
                .into_response(),
            };
        }
        return Json(json!({
            "ok": false,
            "started": false,
            "detail": "Homebrew nem található. Telepítsd a whisper-cpp binárist, vagy add meg az elérési útját lent.",
            "cli_path": ""
        }))
        .into_response();
    }
    #[cfg(not(target_os = "macos"))]
    {
        Json(json!({
            "ok": false,
            "started": false,
            "detail": "Másold a whisper-cli binárist a PATH-ba vagy a SkillPass/recordpass/bin mappába, vagy add meg a teljes útvonalát lent.",
            "cli_path": ""
        }))
        .into_response()
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CloudTranscribeReq {
    #[serde(default)]
    pub wav_base64: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub context_hint: Option<String>,
}

fn sanitize_cloud_model_name(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(64)
        .collect::<String>()
        .replace("..", "");
    if clean.is_empty() || clean.starts_with('.') {
        fallback.to_string()
    } else {
        clean
    }
}

fn build_multipart_wav(
    boundary: &str,
    fields: &[(&str, &str)],
    file_field: &str,
    filename: &str,
    wav_bytes: &[u8],
) -> Vec<u8> {
    let mut body = Vec::with_capacity(wav_bytes.len() + 512);
    for (k, v) in fields {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{k}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(v.as_bytes());
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"{file_field}\"; filename=\"{filename}\"\r\nContent-Type: audio/wav\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(wav_bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

pub(crate) async fn transcribe_cloud_handler(
    State(state): State<AppState>,
    Json(req): Json<CloudTranscribeReq>,
) -> Response {
    let t0 = std::time::Instant::now();
    let wav_bytes = match base64::engine::general_purpose::STANDARD.decode(req.wav_base64.trim()) {
        Ok(b) if !b.is_empty() && b.len() <= 24 * 1024 * 1024 => b,
        _ => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": 0,
                "engine": "cloud_byok",
                "model": "",
                "error": "Érvénytelen audio buffer méret."
            }))
            .into_response();
        }
    };

    let vault = state.vault.clone();
    let context_hint = req.context_hint.clone().unwrap_or_default();
    let (settings, prompt_hint) = match tokio::task::spawn_blocking(move || {
        let st = vault.get_recordpass_settings().unwrap_or_default();
        let dict = vault.list_recordpass_dictionary("", false).unwrap_or_default();
        let prompt = build_asr_initial_prompt(&dict, &context_hint);
        (st, prompt)
    })
    .await
    {
        Ok(v) => v,
        Err(e) => {
            return api_err(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    };

    let provider = req
        .provider
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.cloud_asr_provider.as_str())
        .trim()
        .to_lowercase();
    let api_key = settings.cloud_asr_api_key.trim().to_string();
    if provider.is_empty() || api_key.is_empty() {
        return Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": 0,
            "engine": "cloud_byok",
            "model": provider,
            "error": "Cloud Pro BYOK nincs konfigurálva (szolgáltató / API kulcs hiányzik)."
        }))
        .into_response();
    }

    let raw_model = req
        .model
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(settings.cloud_asr_model.as_str());
    let lang_iso = req.language.trim().to_lowercase();
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(25))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": t0.elapsed().as_millis() as u64,
                "engine": "cloud_byok",
                "model": provider,
                "error": format!("HTTP client error: {e}")
            }))
            .into_response();
        }
    };

    let boundary = format!(
        "----SkillPassRP{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let (model_used, resp_res) = match provider.as_str() {
        "groq" => {
            let model = sanitize_cloud_model_name(raw_model, "whisper-large-v3-turbo");
            let mut fields: Vec<(&str, &str)> = vec![
                ("model", model.as_str()),
                ("response_format", "json"),
                ("temperature", "0"),
            ];
            if !lang_iso.is_empty() && lang_iso != "auto" {
                fields.push(("language", lang_iso.as_str()));
            }
            if !prompt_hint.is_empty() {
                fields.push(("prompt", prompt_hint.as_str()));
            }
            let body = build_multipart_wav(&boundary, &fields, "file", "dictation.wav", &wav_bytes);
            let r = client
                .post("https://api.groq.com/openai/v1/audio/transcriptions")
                .header("Authorization", format!("Bearer {api_key}"))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
                .send()
                .await;
            (format!("groq:{model}"), r)
        }
        "openai" => {
            let model = sanitize_cloud_model_name(raw_model, "gpt-4o-transcribe");
            let mut fields: Vec<(&str, &str)> = vec![
                ("model", model.as_str()),
                ("response_format", "json"),
                ("temperature", "0"),
            ];
            if !lang_iso.is_empty() && lang_iso != "auto" {
                fields.push(("language", lang_iso.as_str()));
            }
            if !prompt_hint.is_empty() {
                fields.push(("prompt", prompt_hint.as_str()));
            }
            let body = build_multipart_wav(&boundary, &fields, "file", "dictation.wav", &wav_bytes);
            let r = client
                .post("https://api.openai.com/openai/v1/audio/transcriptions")
                .header("Authorization", format!("Bearer {api_key}"))
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
                .send()
                .await;
            (format!("openai:{model}"), r)
        }
        "elevenlabs" => {
            let model = sanitize_cloud_model_name(raw_model, "scribe_v1");
            let mut fields: Vec<(&str, &str)> = vec![("model_id", model.as_str())];
            if !lang_iso.is_empty() && lang_iso != "auto" {
                fields.push(("language_code", lang_iso.as_str()));
            }
            let body = build_multipart_wav(&boundary, &fields, "file", "dictation.wav", &wav_bytes);
            let r = client
                .post("https://api.elevenlabs.io/v1/speech-to-text")
                .header("xi-api-key", api_key)
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body)
                .send()
                .await;
            (format!("elevenlabs:{model}"), r)
        }
        "gemini" => {
            let model = sanitize_cloud_model_name(raw_model, "gemini-2.5-flash");
            let lang_label = if !lang_iso.is_empty() && lang_iso != "auto" {
                lang_iso.as_str()
            } else {
                "the spoken language"
            };
            let hint_line = if prompt_hint.is_empty() {
                String::new()
            } else {
                format!(" Vocabulary/context hints: {prompt_hint}.")
            };
            let instruction = format!(
                "Transcribe the spoken audio verbatim in {lang_label} with accurate punctuation, capitalization, and diacritics.{hint_line} Output ONLY the transcript text with no explanations or quotes."
            );
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            );
            let payload = serde_json::to_vec(&json!({
                "contents": [{
                    "parts": [
                        { "text": instruction },
                        { "inline_data": { "mime_type": "audio/wav", "data": req.wav_base64.trim() } }
                    ]
                }],
                "generationConfig": { "temperature": 0.0 }
            }))
            .unwrap_or_default();
            let r = client
                .post(url)
                .header("x-goog-api-key", api_key)
                .header("content-type", "application/json")
                .body(payload)
                .send()
                .await;
            (format!("gemini:{model}"), r)
        }
        other => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": 0,
                "engine": "cloud_byok",
                "model": other,
                "error": format!("Nem támogatott Cloud ASR szolgáltató: {other}")
            }))
            .into_response();
        }
    };

    let elapsed_ms = t0.elapsed().as_millis() as u64;
    let resp = match resp_res {
        Ok(r) => r,
        Err(e) => {
            return Json(json!({
                "ok": false,
                "text": "",
                "elapsed_ms": elapsed_ms,
                "engine": "cloud_byok",
                "model": model_used,
                "error": format!("Hálózati hiba: {e}")
            }))
            .into_response();
        }
    };
    let status = resp.status();
    let body_bytes = resp.bytes().await.unwrap_or_default();
    if !status.is_success() {
        let snippet = String::from_utf8_lossy(&body_bytes)
            .chars()
            .take(180)
            .collect::<String>();
        return Json(json!({
            "ok": false,
            "text": "",
            "elapsed_ms": elapsed_ms,
            "engine": "cloud_byok",
            "model": model_used,
            "error": format!("HTTP {status}: {snippet}")
        }))
        .into_response();
    }
    let parsed: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap_or_default();
    let raw_text = if provider == "gemini" {
        parsed
            .pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    } else {
        parsed
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let text = strip_whisper_artifacts(&raw_text);
    Json(json!({
        "ok": true,
        "text": text,
        "elapsed_ms": elapsed_ms,
        "engine": "cloud_byok",
        "model": model_used,
        "error": null
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_artifacts_and_allowlist_work() {
        assert_eq!(strip_whisper_artifacts("  [BLANK_AUDIO] Szia világ (silence) "), "Szia világ");
        assert!(is_allowlisted_ggml_model("ggml-large-v3-turbo-q5_0.bin").is_some());
        assert!(is_allowlisted_ggml_model("../evil.bin").is_none());
        assert_eq!(
            pick_recommended_qa_model(&["llama3:8b".into(), "qwen2.5:3b".into()]),
            "qwen2.5:3b"
        );
    }

    #[test]
    fn cloud_multipart_and_model_sanitizer_work() {
        assert_eq!(
            sanitize_cloud_model_name("../bad model?x=1", "whisper-large-v3-turbo"),
            "badmodelx1"
        );
        assert_eq!(sanitize_cloud_model_name("   ", "scribe_v1"), "scribe_v1");
        let body = build_multipart_wav(
            "BND123",
            &[("model", "whisper-large-v3-turbo"), ("language", "hu")],
            "file",
            "dictation.wav",
            b"RIFFWAVE",
        );
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("--BND123\r\n"));
        assert!(s.contains("name=\"model\"\r\n\r\nwhisper-large-v3-turbo"));
        assert!(s.contains("name=\"file\"; filename=\"dictation.wav\""));
        assert!(s.contains("RIFFWAVE"));
        assert!(s.ends_with("--BND123--\r\n"));
    }
}
