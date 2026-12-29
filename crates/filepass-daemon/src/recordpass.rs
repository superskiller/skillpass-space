use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::{
    CreateNoteReq, CreateRecordPassCalendarEventReq, CreateRecordPassHistoryReq,
    CreateRecordPassMeetingReq, CreateRecordPassNoteReq, CreateRecordPassPolishReq,
    RecordPassMetricsDto, RecordPassSettingsDto, UpdateRecordPassDictionaryReq,
    UpdateRecordPassHistoryReq, UpdateRecordPassLinkReq, UpdateRecordPassMeetingReq,
    UpdateRecordPassNoteReq, UpdateRecordPassPolishReq, UpsertRecordPassDictionaryReq,
    UpsertRecordPassLinkReq, extract_meeting_summary_local, format_dictation_local, parse_ics_events,
    polish_text_local,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sysinfo::System;

use crate::{AppState, api_err, record_audit_event};

#[derive(Debug, Clone, Serialize)]
pub struct RecordPassCpuStatusDto {
    pub cpu_cores: usize,
    pub total_ram_mb: u64,
    pub available_ram_mb: u64,
    pub recommended_model_id: String,
    pub has_whisper_cli: bool,
    pub has_ollama: bool,
    pub settings: RecordPassSettingsDto,
    pub metrics: RecordPassMetricsDto,
    pub mcp_http_url: String,
    pub mcp_tools: Vec<String>,
}

fn probe_cli_exists(bin: &str) -> bool {
    let checker = if cfg!(target_os = "windows") { "where" } else { "which" };
    std::process::Command::new(checker)
        .arg(bin)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn recommend_cpu_whisper_model(cpu_cores: usize, total_ram_mb: u64) -> String {
    if total_ram_mb >= 16_384 && cpu_cores >= 8 {
        "onnx-community/whisper-base".to_string()
    } else {
        "Xenova/whisper-tiny".to_string()
    }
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
        let has_whisper_cli = probe_cli_exists("whisper") || probe_cli_exists("whisper-cli");
        let has_ollama = probe_cli_exists("ollama");
        let settings = vault.get_recordpass_settings()?;
        let metrics = vault.recordpass_metrics()?;
        Ok(RecordPassCpuStatusDto {
            cpu_cores,
            total_ram_mb,
            available_ram_mb,
            recommended_model_id,
            has_whisper_cli,
            has_ollama,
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
    let req_copy = req.clone();
    match tokio::task::spawn_blocking(move || vault.save_recordpass_settings(&req_copy)).await {
        Ok(Ok(saved)) => {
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
                }),
            )
            .await;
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
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_recordpass_history(req)).await {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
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
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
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
        Ok(Ok(ok)) => Json(json!({ "updated": ok })).into_response(),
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
        Ok(Ok(deleted)) => Json(json!({ "deleted": deleted })).into_response(),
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
        Ok(Ok(item)) => (StatusCode::CREATED, Json(item)).into_response(),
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
        Ok(Ok(deleted)) => Json(json!({ "deleted": deleted })).into_response(),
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
