use std::collections::HashSet;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::VaultManager;

fn rp_now_ms() -> i64 {
    crate::now_unix_ms() as i64
}

fn bool_to_i64(b: bool) -> i64 {
    if b { 1 } else { 0 }
}

fn default_true() -> bool {
    true
}

fn default_model_id() -> String {
    "onnx-community/whisper-base".to_string()
}

fn default_language() -> String {
    "hungarian".to_string()
}

fn default_vad_threshold() -> f64 {
    0.004
}

fn default_idle_unload_sec() -> u64 {
    300
}

fn default_style() -> String {
    "natural".to_string()
}

fn default_retention_days() -> u32 {
    90
}

fn default_app_style_rules() -> Vec<RecordPassAppStyleRule> {
    vec![
        RecordPassAppStyleRule {
            app_pattern: "cursor".into(),
            style_preset: "developer".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "vs code".into(),
            style_preset: "developer".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "code".into(),
            style_preset: "developer".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "terminal".into(),
            style_preset: "developer".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "iterm".into(),
            style_preset: "developer".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "mail".into(),
            style_preset: "formal_email".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "gmail".into(),
            style_preset: "formal_email".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "outlook".into(),
            style_preset: "formal_email".into(),
        },
        RecordPassAppStyleRule {
            app_pattern: "thunderbird".into(),
            style_preset: "formal_email".into(),
        },
    ]
}

fn default_asr_engine() -> String {
    "auto".to_string()
}

fn default_native_whisper_model() -> String {
    "ggml-large-v3-turbo-q5_0.bin".to_string()
}

fn default_chunk_interval_sec() -> u32 {
    60
}

fn default_hotkey_dictate() -> String {
    if cfg!(target_os = "macos") {
        "Option+Shift+D".to_string()
    } else {
        "Alt+Shift+D".to_string()
    }
}

fn default_hotkey_polish() -> String {
    if cfg!(target_os = "macos") {
        "Option+Shift+P".to_string()
    } else {
        "Alt+Shift+P".to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassAppStyleRule {
    #[serde(default)]
    pub app_pattern: String,
    #[serde(default = "default_style")]
    pub style_preset: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassSettingsDto {
    #[serde(default = "default_model_id")]
    pub model_id: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_true")]
    pub vad_enabled: bool,
    #[serde(default = "default_vad_threshold")]
    pub vad_silence_threshold: f64,
    #[serde(default = "default_idle_unload_sec")]
    pub idle_unload_sec: u64,
    #[serde(default = "default_true")]
    pub auto_paste: bool,
    #[serde(default = "default_true")]
    pub restore_clipboard: bool,
    #[serde(default = "default_true")]
    pub sound_cues: bool,
    #[serde(default = "default_true")]
    pub capture_app_context: bool,
    #[serde(default)]
    pub capture_browser_url: bool,
    #[serde(default = "default_style")]
    pub default_style: String,
    #[serde(default = "default_app_style_rules")]
    pub app_style_rules: Vec<RecordPassAppStyleRule>,
    #[serde(default = "default_retention_days")]
    pub retention_days: u32,
    #[serde(default = "default_true")]
    pub local_only_formatting: bool,
    #[serde(default)]
    pub ollama_model: String,
    #[serde(default = "default_hotkey_dictate")]
    pub hotkey_dictate: String,
    #[serde(default = "default_hotkey_polish")]
    pub hotkey_polish: String,
    #[serde(default)]
    pub preferred_mic: String,
    #[serde(default)]
    pub wizard_completed: bool,
    #[serde(default = "default_asr_engine")]
    pub asr_engine: String,
    #[serde(default = "default_native_whisper_model")]
    pub native_whisper_model: String,
    #[serde(default)]
    pub whisper_cli_path: String,
    #[serde(default = "default_true")]
    pub auto_qa_polish: bool,
    #[serde(default)]
    pub qa_ollama_model: String,
    #[serde(default)]
    pub macos_speech_allow_server: bool,
    #[serde(default)]
    pub cloud_asr_provider: String,
    #[serde(default)]
    pub cloud_asr_model: String,
    #[serde(default)]
    pub cloud_asr_api_key: String,
    #[serde(default = "default_true")]
    pub use_native_mac_audio: bool,
    #[serde(default)]
    pub max_recording_minutes: u32,
    #[serde(default = "default_chunk_interval_sec")]
    pub chunk_interval_sec: u32,
}

impl Default for RecordPassSettingsDto {
    fn default() -> Self {
        Self {
            model_id: default_model_id(),
            language: default_language(),
            vad_enabled: true,
            vad_silence_threshold: default_vad_threshold(),
            idle_unload_sec: default_idle_unload_sec(),
            auto_paste: true,
            restore_clipboard: true,
            sound_cues: true,
            capture_app_context: true,
            capture_browser_url: false,
            default_style: default_style(),
            app_style_rules: default_app_style_rules(),
            retention_days: default_retention_days(),
            local_only_formatting: true,
            ollama_model: String::new(),
            hotkey_dictate: default_hotkey_dictate(),
            hotkey_polish: default_hotkey_polish(),
            preferred_mic: String::new(),
            wizard_completed: false,
            asr_engine: default_asr_engine(),
            native_whisper_model: default_native_whisper_model(),
            whisper_cli_path: String::new(),
            auto_qa_polish: true,
            qa_ollama_model: String::new(),
            macos_speech_allow_server: false,
            cloud_asr_provider: String::new(),
            cloud_asr_model: String::new(),
            cloud_asr_api_key: String::new(),
            use_native_mac_audio: true,
            max_recording_minutes: 0,
            chunk_interval_sec: default_chunk_interval_sec(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassHistoryDto {
    pub id: String,
    pub asr_text: String,
    pub formatted_text: String,
    pub edited_text: String,
    pub tone_matched_text: String,
    pub pasted_text: String,
    pub app_name: String,
    pub bundle_id: String,
    pub window_title: String,
    pub url: String,
    pub language: String,
    pub detected_language: String,
    pub model_id: String,
    pub style_preset: String,
    pub mic_device: String,
    pub duration_ms: i64,
    pub speech_duration_ms: i64,
    pub asr_latency_ms: i64,
    pub format_latency_ms: i64,
    pub paste_latency_ms: i64,
    pub word_count: i64,
    pub words_corrected: i64,
    pub dictionary_replacements: i64,
    pub paste_status: String,
    pub status: String,
    pub undone: bool,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateRecordPassHistoryReq {
    #[serde(default)]
    pub asr_text: String,
    #[serde(default)]
    pub formatted_text: String,
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub bundle_id: String,
    #[serde(default)]
    pub window_title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub detected_language: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub style_preset: String,
    #[serde(default)]
    pub mic_device: String,
    #[serde(default)]
    pub duration_ms: i64,
    #[serde(default)]
    pub speech_duration_ms: i64,
    #[serde(default)]
    pub asr_latency_ms: i64,
    #[serde(default)]
    pub paste_latency_ms: i64,
    #[serde(default)]
    pub paste_status: String,
    #[serde(default)]
    pub pasted_text: String,
    #[serde(default)]
    pub apply_formatting: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassHistoryReq {
    #[serde(default)]
    pub edited_text: Option<String>,
    #[serde(default)]
    pub pasted_text: Option<String>,
    #[serde(default)]
    pub paste_status: Option<String>,
    #[serde(default)]
    pub paste_latency_ms: Option<i64>,
    #[serde(default)]
    pub undone: Option<bool>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassPolishDto {
    pub id: String,
    pub initial_text: String,
    pub polished_text: String,
    pub initial_word_count: i64,
    pub polished_word_count: i64,
    pub app_name: String,
    pub instruction: String,
    pub prompt_name: String,
    pub shortcut_key: String,
    pub model_version: String,
    pub used_provider: String,
    pub processing_ms: i64,
    pub diff_count: i64,
    pub status: String,
    pub undone: bool,
    pub feedback: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateRecordPassPolishReq {
    #[serde(default)]
    pub initial_text: String,
    #[serde(default)]
    pub polished_text: String,
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub instruction: String,
    #[serde(default)]
    pub prompt_name: String,
    #[serde(default)]
    pub shortcut_key: String,
    #[serde(default)]
    pub model_version: String,
    #[serde(default)]
    pub used_provider: String,
    #[serde(default)]
    pub processing_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassPolishReq {
    #[serde(default)]
    pub undone: Option<bool>,
    #[serde(default)]
    pub feedback: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassDictionaryDto {
    pub id: String,
    pub phrase: String,
    pub replacement: String,
    pub team_dictionary_id: String,
    pub is_snippet: bool,
    pub manual_entry: bool,
    pub source: String,
    pub frequency_used: i64,
    pub last_used_ms: i64,
    pub starred: bool,
    pub is_deleted: bool,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertRecordPassDictionaryReq {
    #[serde(default)]
    pub phrase: String,
    #[serde(default)]
    pub replacement: String,
    #[serde(default)]
    pub team_dictionary_id: String,
    #[serde(default)]
    pub is_snippet: bool,
    #[serde(default = "default_true")]
    pub manual_entry: bool,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub starred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassDictionaryReq {
    #[serde(default)]
    pub phrase: Option<String>,
    #[serde(default)]
    pub replacement: Option<String>,
    #[serde(default)]
    pub team_dictionary_id: Option<String>,
    #[serde(default)]
    pub is_snippet: Option<bool>,
    #[serde(default)]
    pub starred: Option<bool>,
    #[serde(default)]
    pub is_deleted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassNoteDto {
    pub id: String,
    pub title: String,
    pub content: String,
    pub content_preview: String,
    pub searchable_content: String,
    pub pinned: bool,
    pub finalized: bool,
    pub is_deleted: bool,
    pub linked_notespass_id: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassNoteVersionDto {
    pub id: String,
    pub note_id: String,
    pub version_num: i64,
    pub title: String,
    pub content: String,
    pub change_reason: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateRecordPassNoteReq {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassNoteReq {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub finalized: Option<bool>,
    #[serde(default)]
    pub is_deleted: Option<bool>,
    #[serde(default)]
    pub linked_notespass_id: Option<String>,
    #[serde(default)]
    pub change_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassActionItemDto {
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassMeetingDto {
    pub id: String,
    pub title: String,
    pub content: String,
    pub live_transcript: String,
    pub refined_transcript: String,
    pub summary: String,
    pub action_items: Vec<RecordPassActionItemDto>,
    pub calendar_event_id: String,
    pub source_mode: String,
    pub duration_ms: i64,
    pub finalized: bool,
    pub is_deleted: bool,
    pub live_transcript_modified_at_ms: i64,
    pub refined_transcript_modified_at_ms: i64,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassMeetingVersionDto {
    pub id: String,
    pub meeting_id: String,
    pub version_num: i64,
    pub title: String,
    pub content: String,
    pub summary: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateRecordPassMeetingReq {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub live_transcript: String,
    #[serde(default)]
    pub calendar_event_id: String,
    #[serde(default)]
    pub source_mode: String,
    #[serde(default)]
    pub duration_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassMeetingReq {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub live_transcript: Option<String>,
    #[serde(default)]
    pub refined_transcript: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub action_items: Option<Vec<RecordPassActionItemDto>>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub finalized: Option<bool>,
    #[serde(default)]
    pub is_deleted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassLinkDto {
    pub id: String,
    pub url: String,
    pub domain: String,
    pub title: String,
    pub copy_count: i64,
    pub pinned: bool,
    pub first_copied_at_ms: i64,
    pub last_copied_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpsertRecordPassLinkReq {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateRecordPassLinkReq {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassCalendarEventDto {
    pub id: String,
    pub external_id: String,
    pub title: String,
    pub start_at_ms: i64,
    pub end_at_ms: i64,
    pub conference_url: String,
    pub status: String,
    pub summary: String,
    pub preread_title: String,
    pub preread_content: String,
    pub notified_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateRecordPassCalendarEventReq {
    #[serde(default)]
    pub external_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub start_at_ms: i64,
    #[serde(default)]
    pub end_at_ms: i64,
    #[serde(default)]
    pub conference_url: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub preread_title: String,
    #[serde(default)]
    pub preread_content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassFormatResultDto {
    pub formatted_text: String,
    pub tone_matched_text: String,
    pub resolved_style: String,
    pub dictionary_replacements: i64,
    pub matched_dictionary_ids: Vec<String>,
    pub word_count: i64,
    pub format_latency_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassMetricsDto {
    pub total_dictations: i64,
    pub total_words: i64,
    pub total_polish: i64,
    pub total_dictionary_entries: i64,
    pub total_notes: i64,
    pub total_meetings: i64,
    pub total_links: i64,
    pub total_calendar_events: i64,
    pub avg_asr_latency_ms: i64,
    pub avg_paste_latency_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPassExportDto {
    pub exported_at_ms: i64,
    pub settings: RecordPassSettingsDto,
    pub history: Vec<RecordPassHistoryDto>,
    pub polish: Vec<RecordPassPolishDto>,
    pub dictionary: Vec<RecordPassDictionaryDto>,
    pub notes: Vec<RecordPassNoteDto>,
    pub meetings: Vec<RecordPassMeetingDto>,
    pub links: Vec<RecordPassLinkDto>,
    pub calendar_events: Vec<RecordPassCalendarEventDto>,
}

pub fn init_recordpass_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS recordpass_history (
            id TEXT PRIMARY KEY,
            asr_text TEXT NOT NULL DEFAULT '',
            formatted_text TEXT NOT NULL DEFAULT '',
            edited_text TEXT NOT NULL DEFAULT '',
            tone_matched_text TEXT NOT NULL DEFAULT '',
            pasted_text TEXT NOT NULL DEFAULT '',
            app_name TEXT NOT NULL DEFAULT '',
            bundle_id TEXT NOT NULL DEFAULT '',
            window_title TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'hungarian',
            detected_language TEXT NOT NULL DEFAULT '',
            model_id TEXT NOT NULL DEFAULT 'onnx-community/whisper-base',
            style_preset TEXT NOT NULL DEFAULT 'natural',
            mic_device TEXT NOT NULL DEFAULT '',
            duration_ms INTEGER NOT NULL DEFAULT 0,
            speech_duration_ms INTEGER NOT NULL DEFAULT 0,
            asr_latency_ms INTEGER NOT NULL DEFAULT 0,
            format_latency_ms INTEGER NOT NULL DEFAULT 0,
            paste_latency_ms INTEGER NOT NULL DEFAULT 0,
            word_count INTEGER NOT NULL DEFAULT 0,
            words_corrected INTEGER NOT NULL DEFAULT 0,
            dictionary_replacements INTEGER NOT NULL DEFAULT 0,
            paste_status TEXT NOT NULL DEFAULT 'none',
            status TEXT NOT NULL DEFAULT 'completed',
            undone INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_history_created ON recordpass_history(created_at_ms DESC);

        CREATE TABLE IF NOT EXISTS recordpass_polish (
            id TEXT PRIMARY KEY,
            initial_text TEXT NOT NULL DEFAULT '',
            polished_text TEXT NOT NULL DEFAULT '',
            initial_word_count INTEGER NOT NULL DEFAULT 0,
            polished_word_count INTEGER NOT NULL DEFAULT 0,
            app_name TEXT NOT NULL DEFAULT '',
            instruction TEXT NOT NULL DEFAULT '',
            prompt_name TEXT NOT NULL DEFAULT 'cleanup',
            shortcut_key TEXT NOT NULL DEFAULT '',
            model_version TEXT NOT NULL DEFAULT 'local-rules-v1',
            used_provider TEXT NOT NULL DEFAULT 'local',
            processing_ms INTEGER NOT NULL DEFAULT 0,
            diff_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'completed',
            undone INTEGER NOT NULL DEFAULT 0,
            feedback TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_polish_created ON recordpass_polish(created_at_ms DESC);

        CREATE TABLE IF NOT EXISTS recordpass_dictionary (
            id TEXT PRIMARY KEY,
            phrase TEXT NOT NULL,
            replacement TEXT NOT NULL,
            team_dictionary_id TEXT NOT NULL DEFAULT '',
            is_snippet INTEGER NOT NULL DEFAULT 0,
            manual_entry INTEGER NOT NULL DEFAULT 1,
            source TEXT NOT NULL DEFAULT 'manual',
            frequency_used INTEGER NOT NULL DEFAULT 0,
            last_used_ms INTEGER NOT NULL DEFAULT 0,
            starred INTEGER NOT NULL DEFAULT 0,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL,
            UNIQUE(phrase, team_dictionary_id)
        );
        CREATE INDEX IF NOT EXISTS idx_rp_dict_active ON recordpass_dictionary(is_deleted, starred DESC, frequency_used DESC);

        CREATE TABLE IF NOT EXISTS recordpass_notes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            content_preview TEXT NOT NULL DEFAULT '',
            searchable_content TEXT NOT NULL DEFAULT '',
            pinned INTEGER NOT NULL DEFAULT 0,
            finalized INTEGER NOT NULL DEFAULT 0,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            linked_notespass_id TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_notes_updated ON recordpass_notes(is_deleted, pinned DESC, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS recordpass_note_versions (
            id TEXT PRIMARY KEY,
            note_id TEXT NOT NULL,
            version_num INTEGER NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            change_reason TEXT NOT NULL DEFAULT 'edit',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_note_vers ON recordpass_note_versions(note_id, version_num DESC);

        CREATE TABLE IF NOT EXISTS recordpass_meetings (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            live_transcript TEXT NOT NULL DEFAULT '',
            refined_transcript TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL DEFAULT '',
            action_items_json TEXT NOT NULL DEFAULT '[]',
            calendar_event_id TEXT NOT NULL DEFAULT '',
            source_mode TEXT NOT NULL DEFAULT 'mic_only',
            duration_ms INTEGER NOT NULL DEFAULT 0,
            finalized INTEGER NOT NULL DEFAULT 0,
            is_deleted INTEGER NOT NULL DEFAULT 0,
            live_transcript_modified_at_ms INTEGER NOT NULL DEFAULT 0,
            refined_transcript_modified_at_ms INTEGER NOT NULL DEFAULT 0,
            created_at_ms INTEGER NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_meetings_updated ON recordpass_meetings(is_deleted, updated_at_ms DESC);

        CREATE TABLE IF NOT EXISTS recordpass_meeting_versions (
            id TEXT PRIMARY KEY,
            meeting_id TEXT NOT NULL,
            version_num INTEGER NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL DEFAULT '',
            created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_meeting_vers ON recordpass_meeting_versions(meeting_id, version_num DESC);

        CREATE TABLE IF NOT EXISTS recordpass_links (
            id TEXT PRIMARY KEY,
            url TEXT NOT NULL UNIQUE,
            domain TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            copy_count INTEGER NOT NULL DEFAULT 1,
            pinned INTEGER NOT NULL DEFAULT 0,
            first_copied_at_ms INTEGER NOT NULL,
            last_copied_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_links_recent ON recordpass_links(pinned DESC, last_copied_at_ms DESC);

        CREATE TABLE IF NOT EXISTS recordpass_calendar_events (
            id TEXT PRIMARY KEY,
            external_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            start_at_ms INTEGER NOT NULL DEFAULT 0,
            end_at_ms INTEGER NOT NULL DEFAULT 0,
            conference_url TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'confirmed',
            summary TEXT NOT NULL DEFAULT '',
            preread_title TEXT NOT NULL DEFAULT '',
            preread_content TEXT NOT NULL DEFAULT '',
            notified_at_ms INTEGER NOT NULL DEFAULT 0,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rp_cal_start ON recordpass_calendar_events(start_at_ms ASC);

        CREATE TABLE IF NOT EXISTS recordpass_settings (
            id TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at_ms INTEGER NOT NULL
        );
        ",
    )?;
    Ok(())
}

fn count_words(text: &str) -> i64 {
    text.split_whitespace().count() as i64
}

fn word_diff_count(a: &str, b: &str) -> i64 {
    let aw: Vec<&str> = a.split_whitespace().collect();
    let bw: Vec<&str> = b.split_whitespace().collect();
    let a_set: HashSet<&str> = aw.iter().copied().collect();
    let b_set: HashSet<&str> = bw.iter().copied().collect();
    let removed = aw.iter().filter(|w| !b_set.contains(*w)).count();
    let added = bw.iter().filter(|w| !a_set.contains(*w)).count();
    (removed + added) as i64
}

fn make_preview(text: &str, max_chars: usize) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    for (i, ch) in compact.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn is_word_boundary_char(ch: char) -> bool {
    !(ch.is_alphanumeric() || ch == '_')
}

/// Case-insensitive whole-phrase dictionary & snippet expander (longest phrase wins).
pub fn apply_dictionary_and_snippets(
    text: &str,
    entries: &[RecordPassDictionaryDto],
) -> (String, i64, Vec<String>) {
    let mut active: Vec<&RecordPassDictionaryDto> = entries
        .iter()
        .filter(|e| !e.is_deleted && !e.phrase.trim().is_empty())
        .collect();
    if active.is_empty() || text.is_empty() {
        return (text.to_string(), 0, Vec::new());
    }
    // Longest phrase first so multi-word snippets override single words.
    active.sort_by(|a, b| b.phrase.chars().count().cmp(&a.phrase.chars().count()));

    let mut current = text.to_string();
    let mut total_replacements = 0i64;
    let mut matched_ids: Vec<String> = Vec::new();

    for entry in active {
        let needle = entry.phrase.trim().to_lowercase();
        if needle.is_empty() {
            continue;
        }
        let needle_chars: Vec<char> = needle.chars().collect();
        let src_chars: Vec<char> = current.chars().collect();
        let lower_chars: Vec<char> = current.chars().flat_map(|c| c.to_lowercase()).collect();
        // Fast path: when lowercasing doesn't change char count, match directly on char indices.
        if lower_chars.len() != src_chars.len() {
            let lower_str = current.to_lowercase();
            if lower_str.contains(&needle) {
                let mut rebuilt = String::with_capacity(current.len());
                let mut rest = current.as_str();
                let mut hit = false;
                while let Some(pos) = rest.to_lowercase().find(&needle) {
                    let end = pos + needle.len();
                    let before_ok = rest[..pos]
                        .chars()
                        .next_back()
                        .map(is_word_boundary_char)
                        .unwrap_or(true);
                    let after_ok = rest[end..]
                        .chars()
                        .next()
                        .map(is_word_boundary_char)
                        .unwrap_or(true);
                    if before_ok && after_ok {
                        rebuilt.push_str(&rest[..pos]);
                        rebuilt.push_str(&entry.replacement);
                        total_replacements += 1;
                        hit = true;
                        rest = &rest[end..];
                    } else {
                        let next_step = rest[pos..].chars().next().map(char::len_utf8).unwrap_or(1);
                        rebuilt.push_str(&rest[..pos + next_step]);
                        rest = &rest[pos + next_step..];
                    }
                }
                rebuilt.push_str(rest);
                if hit {
                    current = rebuilt;
                    matched_ids.push(entry.id.clone());
                }
            }
            continue;
        }

        let mut i = 0usize;
        let mut rebuilt = String::with_capacity(current.len());
        let mut hit = false;
        while i < src_chars.len() {
            if i + needle_chars.len() <= lower_chars.len()
                && lower_chars[i..i + needle_chars.len()] == needle_chars[..]
            {
                let before_ok = i == 0 || is_word_boundary_char(src_chars[i - 1]);
                let after_ok = i + needle_chars.len() == src_chars.len()
                    || is_word_boundary_char(src_chars[i + needle_chars.len()]);
                if before_ok && after_ok {
                    rebuilt.push_str(&entry.replacement);
                    total_replacements += 1;
                    hit = true;
                    i += needle_chars.len();
                    continue;
                }
            }
            rebuilt.push(src_chars[i]);
            i += 1;
        }
        if hit {
            current = rebuilt;
            matched_ids.push(entry.id.clone());
        }
    }

    (current, total_replacements, matched_ids)
}

fn resolve_style_for_app(
    requested_style: &str,
    default_style: &str,
    app_name: &str,
    rules: &[RecordPassAppStyleRule],
) -> String {
    let req = requested_style.trim().to_lowercase();
    if !req.is_empty() && req != "auto" {
        return req;
    }
    let app_low = app_name.trim().to_lowercase();
    if !app_low.is_empty() {
        for r in rules {
            let pat = r.app_pattern.trim().to_lowercase();
            if !pat.is_empty() && app_low.contains(&pat) {
                return r.style_preset.trim().to_lowercase();
            }
        }
    }
    let def = default_style.trim().to_lowercase();
    if def.is_empty() { "natural".into() } else { def }
}

fn strip_fillers(text: &str) -> String {
    let mut out = Vec::new();
    for tok in text.split_whitespace() {
        let stripped = tok
            .trim_matches(|c: char| matches!(c, ',' | '.' | ';' | '!' | '?'))
            .to_lowercase();
        let is_filler = matches!(
            stripped.as_str(),
            "őő" | "őőő" | "őőőő" | "öö" | "ööö" | "öööö" | "uh" | "uhh" | "um" | "umm" | "erm" | "hmm"
        );
        if !is_filler {
            out.push(tok);
        }
    }
    out.join(" ")
}

fn apply_spoken_commands(text: &str) -> String {
    let mut s = text.to_string();
    let replacements = [
        (" új bekezdés ", "\n\n"),
        (" új bekezdés.", "\n\n"),
        (" új bekezdés", "\n\n"),
        (" new paragraph ", "\n\n"),
        (" new paragraph.", "\n\n"),
        (" new paragraph", "\n\n"),
        (" új sor ", "\n"),
        (" új sor.", "\n"),
        (" új sor", "\n"),
        (" new line ", "\n"),
        (" new line.", "\n"),
        (" new line", "\n"),
        (" kérdőjel", "?"),
        (" question mark", "?"),
        (" felkiáltójel", "!"),
        (" exclamation mark", "!"),
        (" kettőspont", ":"),
        (" colon", ":"),
        (" pontosvessző", ";"),
    ];
    for (pat, rep) in replacements {
        loop {
            let low = s.to_lowercase();
            if let Some(pos) = low.find(pat) {
                let end = pos + pat.len();
                let mut next = String::with_capacity(s.len() + rep.len());
                next.push_str(&s[..pos]);
                next.push_str(rep);
                next.push_str(&s[end..]);
                s = next;
            } else {
                break;
            }
        }
    }
    // Collapse stray spaces before punctuation and around newlines.
    let mut clean = s
        .replace(" ,", ",")
        .replace(" .", ".")
        .replace(" ?", "?")
        .replace(" !", "!")
        .replace(" :", ":")
        .replace(" ;", ";")
        .replace(" \n", "\n")
        .replace("\n ", "\n");
    while clean.contains("  ") {
        clean = clean.replace("  ", " ");
    }
    clean.trim().to_string()
}

fn capitalize_sentences(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cap_next = true;
    for ch in text.chars() {
        if cap_next && ch.is_alphabetic() {
            for up in ch.to_uppercase() {
                out.push(up);
            }
            cap_next = false;
        } else {
            out.push(ch);
            if matches!(ch, '.' | '!' | '?' | '\n') {
                cap_next = true;
            }
        }
    }
    out
}

fn apply_style_preset(text: &str, style: &str) -> String {
    let t = text.trim();
    if t.is_empty() {
        return String::new();
    }
    match style {
        "bullet_list" => t
            .split(['\n', ';'])
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|line| {
                let body = line.trim_start_matches(['-', '•', '*']).trim();
                format!("- {}", capitalize_sentences(body))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        "formal_email" => {
            let mut body = capitalize_sentences(t);
            if !matches!(body.chars().last(), Some('.' | '!' | '?' | ':')) {
                body.push('.');
            }
            body
        }
        "developer" => {
            let body = t.replace(" nyitó zárójel", "(").replace(" záró zárójel", ")");
            body
        }
        "meeting_notes" => {
            let lines: Vec<String> = t
                .split('\n')
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(|l| format!("• {}", capitalize_sentences(l)))
                .collect();
            lines.join("\n")
        }
        _ => capitalize_sentences(t),
    }
}

/// Deterministic zero-network local dictation formatter (< 2 ms).
pub fn format_dictation_local(
    raw_text: &str,
    requested_style: &str,
    app_name: &str,
    settings: &RecordPassSettingsDto,
    entries: &[RecordPassDictionaryDto],
) -> RecordPassFormatResultDto {
    let t0 = std::time::Instant::now();
    let resolved_style = resolve_style_for_app(
        requested_style,
        &settings.default_style,
        app_name,
        &settings.app_style_rules,
    );
    let no_fillers = strip_fillers(raw_text);
    let with_cmds = apply_spoken_commands(&no_fillers);
    let (with_dict, replacements, matched_ids) = apply_dictionary_and_snippets(&with_cmds, entries);
    let formatted_text = capitalize_sentences(&with_dict);
    let tone_matched_text = apply_style_preset(&with_dict, &resolved_style);
    let word_count = count_words(&tone_matched_text);
    let format_latency_ms = t0.elapsed().as_millis() as i64;
    RecordPassFormatResultDto {
        formatted_text,
        tone_matched_text,
        resolved_style,
        dictionary_replacements: replacements,
        matched_dictionary_ids: matched_ids,
        word_count,
        format_latency_ms,
    }
}

/// Deterministic local Polish transformer for instant zero-latency offline text cleanup.
pub fn polish_text_local(
    initial_text: &str,
    instruction: &str,
    prompt_name: &str,
) -> (String, i64) {
    let base = capitalize_sentences(&apply_spoken_commands(&strip_fillers(initial_text)));
    let p = prompt_name.trim().to_lowercase();
    let inst = instruction.trim().to_lowercase();

    let polished = if p == "bullets" || inst.contains("list") || inst.contains("pont") {
        let parts: Vec<&str> = if base.contains('\n') {
            base.split('\n').collect()
        } else {
            base.split(['.', ';']).collect()
        };
        parts
            .into_iter()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("- {}", capitalize_sentences(s.trim_start_matches(['-', '•']).trim())))
            .collect::<Vec<_>>()
            .join("\n")
    } else if p == "concise" || inst.contains("rövid") || inst.contains("short") {
        let words: Vec<&str> = base.split_whitespace().collect();
        let trimmed = words
            .into_iter()
            .filter(|w| {
                let lw = w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
                !matches!(lw.as_str(), "igazából" | "alapvetően" | "tulajdonképpen" | "basically" | "actually" | "literally")
            })
            .collect::<Vec<_>>()
            .join(" ");
        ensure_sentence_period(&capitalize_sentences(&trimmed))
    } else if p == "email" || inst.contains("email") || inst.contains("levél") {
        let body = ensure_sentence_period(&base);
        if body.to_lowercase().starts_with("kedves") || body.to_lowercase().starts_with("szia") || body.to_lowercase().starts_with("hi ") || body.to_lowercase().starts_with("hello") {
            body
        } else {
            format!("Kedves Címzett,\n\n{body}\n\nÜdvözlettel,")
        }
    } else if p == "slack" || inst.contains("chat") || inst.contains("slack") {
        base.trim().to_string()
    } else {
        ensure_sentence_period(&base)
    };

    let diffs = word_diff_count(initial_text, &polished);
    (polished, diffs)
}

fn ensure_sentence_period(text: &str) -> String {
    let t = text.trim();
    if t.is_empty() {
        return String::new();
    }
    if matches!(t.chars().last(), Some('.' | '!' | '?' | ':' | '\n')) {
        t.to_string()
    } else {
        format!("{t}.")
    }
}

pub fn extract_meeting_summary_local(
    title: &str,
    content: &str,
    transcript: &str,
) -> (String, Vec<RecordPassActionItemDto>) {
    let source = if !transcript.trim().is_empty() {
        format!("{content}\n{transcript}")
    } else {
        content.to_string()
    };
    let mut bullets: Vec<String> = Vec::new();
    let mut actions: Vec<RecordPassActionItemDto> = Vec::new();
    let cues = [
        "teendő", "feladat", "határidő", "megcsinál", "elküld", "ellenőriz",
        "todo", "action item", "follow up", "deadline", "next step", "need to",
    ];
    for raw_line in source.lines().flat_map(|l| l.split(['.', '!'])) {
        let line = raw_line.trim().trim_start_matches(['-', '•', '*']).trim();
        if line.chars().count() < 12 {
            continue;
        }
        let low = line.to_lowercase();
        if cues.iter().any(|c| low.contains(c)) {
            if actions.len() < 12 {
                actions.push(RecordPassActionItemDto {
                    text: make_preview(line, 180),
                    done: false,
                });
            }
        } else if bullets.len() < 5 {
            bullets.push(format!("- {}", make_preview(line, 180)));
        }
    }
    let header = if title.trim().is_empty() {
        "Meeting összefoglaló".to_string()
    } else {
        format!("Összefoglaló — {}", title.trim())
    };
    let summary = if bullets.is_empty() && actions.is_empty() {
        format!("{header}\n\nNincs elegendő rögzített szöveg a kivonathoz.")
    } else if bullets.is_empty() {
        format!("{header}\n\n{} azonosított teendő.", actions.len())
    } else {
        format!("{header}\n\n{}", bullets.join("\n"))
    };
    (summary, actions)
}

fn extract_domain(raw_url: &str) -> String {
    let after_scheme = raw_url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(raw_url);
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, h)| h)
        .unwrap_or(authority);
    host_port
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase()
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_ics_datetime(raw: &str) -> i64 {
    let val = raw.trim().trim_end_matches('Z');
    let parse_u = |s: &str| s.parse::<i64>().ok();
    if val.len() >= 15 && val.as_bytes()[8] == b'T' {
        if let (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) = (
            parse_u(&val[0..4]),
            parse_u(&val[4..6]),
            parse_u(&val[6..8]),
            parse_u(&val[9..11]),
            parse_u(&val[11..13]),
            parse_u(&val[13..15]),
        ) {
            let days = days_from_civil(y, m, d);
            return (days * 86_400 + hh * 3_600 + mm * 60 + ss) * 1_000;
        }
    } else if val.len() >= 8 {
        if let (Some(y), Some(m), Some(d)) = (
            parse_u(&val[0..4]),
            parse_u(&val[4..6]),
            parse_u(&val[6..8]),
        ) {
            let days = days_from_civil(y, m, d);
            return (days * 86_400 + 9 * 3_600) * 1_000;
        }
    }
    0
}

fn extract_conference_url(text: &str) -> String {
    for tok in text.split_whitespace() {
        let cleaned = tok.trim_matches(|c: char| matches!(c, '<' | '>' | '"' | '\'' | ',' | ';'));
        if (cleaned.starts_with("https://") || cleaned.starts_with("http://"))
            && (cleaned.contains("meet.google.")
                || cleaned.contains("zoom.us")
                || cleaned.contains("teams.microsoft.")
                || cleaned.contains("skillpass.space")
                || cleaned.contains("whereby.com")
                || cleaned.contains("jitsi"))
        {
            return cleaned.to_string();
        }
    }
    String::new()
}

/// Lightweight RFC 5545 VEVENT parser for local `.ics` calendar import.
pub fn parse_ics_events(ics_text: &str) -> Vec<CreateRecordPassCalendarEventReq> {
    // Unfold RFC 5545 folded lines (CRLF/LF followed by space or tab)
    let normalized = ics_text.replace("\r\n", "\n");
    let mut unfolded: Vec<String> = Vec::new();
    for line in normalized.lines() {
        if (line.starts_with(' ') || line.starts_with('\t')) && !unfolded.is_empty() {
            if let Some(last) = unfolded.last_mut() {
                last.push_str(line.trim_start());
            }
        } else {
            unfolded.push(line.to_string());
        }
    }

    let mut events = Vec::new();
    let mut in_event = false;
    let mut cur = CreateRecordPassCalendarEventReq::default();
    let mut loc_or_desc = String::new();

    for line in unfolded {
        let t = line.trim();
        if t.eq_ignore_ascii_case("BEGIN:VEVENT") {
            in_event = true;
            cur = CreateRecordPassCalendarEventReq {
                status: "confirmed".into(),
                ..Default::default()
            };
            loc_or_desc.clear();
            continue;
        }
        if t.eq_ignore_ascii_case("END:VEVENT") {
            if in_event && !cur.title.trim().is_empty() {
                if cur.conference_url.is_empty() {
                    cur.conference_url = extract_conference_url(&loc_or_desc);
                }
                if cur.end_at_ms <= cur.start_at_ms && cur.start_at_ms > 0 {
                    cur.end_at_ms = cur.start_at_ms + 30 * 60 * 1000;
                }
                events.push(cur.clone());
            }
            in_event = false;
            continue;
        }
        if !in_event {
            continue;
        }
        if let Some((key_part, val_part)) = t.split_once(':') {
            let key = key_part.split(';').next().unwrap_or("").to_uppercase();
            let val = val_part
                .replace("\\n", "\n")
                .replace("\\,", ",")
                .replace("\\;", ";");
            match key.as_str() {
                "UID" => cur.external_id = val.trim().to_string(),
                "SUMMARY" => cur.title = val.trim().to_string(),
                "DTSTART" => cur.start_at_ms = parse_ics_datetime(&val),
                "DTEND" => cur.end_at_ms = parse_ics_datetime(&val),
                "STATUS" => cur.status = val.trim().to_lowercase(),
                "URL" => {
                    if cur.conference_url.is_empty() {
                        cur.conference_url = val.trim().to_string();
                    }
                }
                "LOCATION" => {
                    loc_or_desc.push(' ');
                    loc_or_desc.push_str(&val);
                }
                "DESCRIPTION" => {
                    loc_or_desc.push(' ');
                    loc_or_desc.push_str(&val);
                    if cur.summary.is_empty() {
                        cur.summary = make_preview(&val, 400);
                    }
                }
                _ => {}
            }
        }
    }
    events
}

impl VaultManager {
    pub fn get_recordpass_settings(&self) -> Result<RecordPassSettingsDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM recordpass_settings WHERE id = 'default'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let mut settings: RecordPassSettingsDto = raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        // One-time upgrade from legacy tiny default to whisper-base for much better Hungarian accuracy
        let migrated: Option<String> = conn
            .query_row(
                "SELECT id FROM recordpass_settings WHERE id = 'migration_whisper_base_v2593'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if migrated.is_none() {
            let now = rp_now_ms();
            if settings.model_id == "Xenova/whisper-tiny" {
                settings.model_id = "onnx-community/whisper-base".to_string();
                let json = serde_json::to_string(&settings).context("serialize recordpass settings")?;
                conn.execute(
                    "INSERT INTO recordpass_settings (id, payload_json, updated_at_ms)
                     VALUES ('default', ?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms",
                    params![json, now],
                )?;
            }
            conn.execute(
                "INSERT INTO recordpass_settings (id, payload_json, updated_at_ms)
                 VALUES ('migration_whisper_base_v2593', '{\"migrated\":true}', ?1)
                 ON CONFLICT(id) DO NOTHING",
                params![now],
            )?;
        }
        // One-time lowering of overly aggressive legacy VAD threshold (0.012 -> 0.004)
        let vad_migrated: Option<String> = conn
            .query_row(
                "SELECT id FROM recordpass_settings WHERE id = 'migration_vad_v2610'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if vad_migrated.is_none() {
            let now = rp_now_ms();
            if settings.vad_silence_threshold > 0.01 {
                settings.vad_silence_threshold = 0.004;
                let json = serde_json::to_string(&settings).context("serialize recordpass settings")?;
                conn.execute(
                    "INSERT INTO recordpass_settings (id, payload_json, updated_at_ms)
                     VALUES ('default', ?1, ?2)
                     ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms",
                    params![json, now],
                )?;
            }
            conn.execute(
                "INSERT INTO recordpass_settings (id, payload_json, updated_at_ms)
                 VALUES ('migration_vad_v2610', '{\"migrated\":true}', ?1)
                 ON CONFLICT(id) DO NOTHING",
                params![now],
            )?;
        }
        Ok(settings)
    }

    pub fn save_recordpass_settings(&self, settings: &RecordPassSettingsDto) -> Result<RecordPassSettingsDto> {
        let now = rp_now_ms();
        let json = serde_json::to_string(settings).context("serialize recordpass settings")?;
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_settings (id, payload_json, updated_at_ms)
             VALUES ('default', ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms",
            params![json, now],
        )?;
        Ok(settings.clone())
    }

    fn row_to_rp_history(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecordPassHistoryDto> {
        Ok(RecordPassHistoryDto {
            id: r.get(0)?,
            asr_text: r.get(1)?,
            formatted_text: r.get(2)?,
            edited_text: r.get(3)?,
            tone_matched_text: r.get(4)?,
            pasted_text: r.get(5)?,
            app_name: r.get(6)?,
            bundle_id: r.get(7)?,
            window_title: r.get(8)?,
            url: r.get(9)?,
            language: r.get(10)?,
            detected_language: r.get(11)?,
            model_id: r.get(12)?,
            style_preset: r.get(13)?,
            mic_device: r.get(14)?,
            duration_ms: r.get(15)?,
            speech_duration_ms: r.get(16)?,
            asr_latency_ms: r.get(17)?,
            format_latency_ms: r.get(18)?,
            paste_latency_ms: r.get(19)?,
            word_count: r.get(20)?,
            words_corrected: r.get(21)?,
            dictionary_replacements: r.get(22)?,
            paste_status: r.get(23)?,
            status: r.get(24)?,
            undone: r.get::<_, i64>(25)? != 0,
            created_at_ms: r.get(26)?,
            updated_at_ms: r.get(27)?,
        })
    }

    pub fn list_recordpass_history(&self, query: &str, limit: usize) -> Result<Vec<RecordPassHistoryDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let lim = limit.clamp(1, 500) as i64;
        let q = query.trim().to_lowercase();
        let sql = "SELECT id, asr_text, formatted_text, edited_text, tone_matched_text, pasted_text,
                          app_name, bundle_id, window_title, url, language, detected_language,
                          model_id, style_preset, mic_device, duration_ms, speech_duration_ms,
                          asr_latency_ms, format_latency_ms, paste_latency_ms, word_count,
                          words_corrected, dictionary_replacements, paste_status, status, undone,
                          created_at_ms, updated_at_ms
                   FROM recordpass_history ";
        if q.is_empty() {
            let mut stmt = conn.prepare(&format!("{sql} ORDER BY created_at_ms DESC LIMIT ?1"))?;
            let rows = stmt.query_map(params![lim], Self::row_to_rp_history)?;
            Ok(rows.filter_map(Result::ok).collect())
        } else {
            let like = format!("%{q}%");
            let mut stmt = conn.prepare(&format!(
                "{sql} WHERE lower(asr_text) LIKE ?1 OR lower(formatted_text) LIKE ?1 OR lower(edited_text) LIKE ?1 OR lower(app_name) LIKE ?1
                 ORDER BY created_at_ms DESC LIMIT ?2"
            ))?;
            let rows = stmt.query_map(params![like, lim], Self::row_to_rp_history)?;
            Ok(rows.filter_map(Result::ok).collect())
        }
    }

    pub fn create_recordpass_history(&self, req: CreateRecordPassHistoryReq) -> Result<RecordPassHistoryDto> {
        let settings = self.get_recordpass_settings().unwrap_or_default();
        let dict = self.list_recordpass_dictionary("", false).unwrap_or_default();
        let fmt = if req.apply_formatting || req.formatted_text.trim().is_empty() {
            format_dictation_local(&req.asr_text, &req.style_preset, &req.app_name, &settings, &dict)
        } else {
            let wc = count_words(&req.formatted_text);
            RecordPassFormatResultDto {
                formatted_text: req.formatted_text.clone(),
                tone_matched_text: req.formatted_text.clone(),
                resolved_style: if req.style_preset.trim().is_empty() {
                    settings.default_style.clone()
                } else {
                    req.style_preset.clone()
                },
                dictionary_replacements: 0,
                matched_dictionary_ids: Vec::new(),
                word_count: wc,
                format_latency_ms: 0,
            }
        };

        let id = format!("rph_{}", Uuid::new_v4().simple());
        let now = rp_now_ms();
        let language = if req.language.trim().is_empty() {
            settings.language.clone()
        } else {
            req.language.trim().to_string()
        };
        let model_id = if req.model_id.trim().is_empty() {
            settings.model_id.clone()
        } else {
            req.model_id.trim().to_string()
        };
        let paste_status = if req.paste_status.trim().is_empty() {
            "none".to_string()
        } else {
            req.paste_status.trim().to_string()
        };

        let item = RecordPassHistoryDto {
            id,
            asr_text: req.asr_text,
            formatted_text: fmt.formatted_text,
            edited_text: String::new(),
            tone_matched_text: fmt.tone_matched_text.clone(),
            pasted_text: if req.pasted_text.is_empty() {
                fmt.tone_matched_text.clone()
            } else {
                req.pasted_text
            },
            app_name: req.app_name,
            bundle_id: req.bundle_id,
            window_title: req.window_title,
            url: req.url,
            language,
            detected_language: req.detected_language,
            model_id,
            style_preset: fmt.resolved_style,
            mic_device: req.mic_device,
            duration_ms: req.duration_ms.max(0),
            speech_duration_ms: req.speech_duration_ms.max(0),
            asr_latency_ms: req.asr_latency_ms.max(0),
            format_latency_ms: fmt.format_latency_ms.max(0),
            paste_latency_ms: req.paste_latency_ms.max(0),
            word_count: fmt.word_count,
            words_corrected: 0,
            dictionary_replacements: fmt.dictionary_replacements,
            paste_status,
            status: "completed".to_string(),
            undone: false,
            created_at_ms: now,
            updated_at_ms: now,
        };

        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_history (
                id, asr_text, formatted_text, edited_text, tone_matched_text, pasted_text,
                app_name, bundle_id, window_title, url, language, detected_language,
                model_id, style_preset, mic_device, duration_ms, speech_duration_ms,
                asr_latency_ms, format_latency_ms, paste_latency_ms, word_count,
                words_corrected, dictionary_replacements, paste_status, status, undone,
                created_at_ms, updated_at_ms
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10, ?11, ?12,
                ?13, ?14, ?15, ?16, ?17,
                ?18, ?19, ?20, ?21,
                ?22, ?23, ?24, ?25, ?26,
                ?27, ?28
             )",
            params![
                item.id, item.asr_text, item.formatted_text, item.edited_text, item.tone_matched_text, item.pasted_text,
                item.app_name, item.bundle_id, item.window_title, item.url, item.language, item.detected_language,
                item.model_id, item.style_preset, item.mic_device, item.duration_ms, item.speech_duration_ms,
                item.asr_latency_ms, item.format_latency_ms, item.paste_latency_ms, item.word_count,
                item.words_corrected, item.dictionary_replacements, item.paste_status, item.status, bool_to_i64(item.undone),
                item.created_at_ms, item.updated_at_ms
            ],
        )?;
        for did in &fmt.matched_dictionary_ids {
            let _ = conn.execute(
                "UPDATE recordpass_dictionary SET frequency_used = frequency_used + 1, last_used_ms = ?1 WHERE id = ?2",
                params![now, did],
            );
        }
        Ok(item)
    }

    pub fn update_recordpass_history(&self, id: &str, req: UpdateRecordPassHistoryReq) -> Result<RecordPassHistoryDto> {
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut row: RecordPassHistoryDto = conn
            .query_row(
                "SELECT id, asr_text, formatted_text, edited_text, tone_matched_text, pasted_text,
                        app_name, bundle_id, window_title, url, language, detected_language,
                        model_id, style_preset, mic_device, duration_ms, speech_duration_ms,
                        asr_latency_ms, format_latency_ms, paste_latency_ms, word_count,
                        words_corrected, dictionary_replacements, paste_status, status, undone,
                        created_at_ms, updated_at_ms
                 FROM recordpass_history WHERE id = ?1",
                params![id],
                Self::row_to_rp_history,
            )
            .context("recordpass history entry not found")?;

        if let Some(ed) = req.edited_text {
            row.words_corrected = word_diff_count(&row.formatted_text, &ed);
            row.edited_text = ed;
        }
        if let Some(p) = req.pasted_text {
            row.pasted_text = p;
        }
        if let Some(ps) = req.paste_status {
            row.paste_status = ps;
        }
        if let Some(pl) = req.paste_latency_ms {
            row.paste_latency_ms = pl.max(0);
        }
        if let Some(u) = req.undone {
            row.undone = u;
        }
        if let Some(st) = req.status {
            row.status = st;
        }
        row.updated_at_ms = now;
        conn.execute(
            "UPDATE recordpass_history SET edited_text=?1, pasted_text=?2, paste_status=?3,
                    paste_latency_ms=?4, words_corrected=?5, undone=?6, status=?7, updated_at_ms=?8
             WHERE id=?9",
            params![
                row.edited_text, row.pasted_text, row.paste_status,
                row.paste_latency_ms, row.words_corrected, bool_to_i64(row.undone), row.status, row.updated_at_ms, id
            ],
        )?;
        Ok(row)
    }

    pub fn set_recordpass_history_tone_matched(&self, id: &str, tone_matched: &str) -> Result<bool> {
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        Ok(conn.execute(
            "UPDATE recordpass_history SET tone_matched_text = ?1, updated_at_ms = ?2 WHERE id = ?3",
            params![tone_matched, now, id],
        )? > 0)
    }

    pub fn delete_recordpass_history(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        Ok(conn.execute("DELETE FROM recordpass_history WHERE id = ?1", params![id])? > 0)
    }

    pub fn purge_recordpass_history(&self, older_than_days: Option<u32>) -> Result<usize> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        match older_than_days {
            Some(days) if days > 0 => {
                let cutoff = rp_now_ms() - (days as i64) * 86_400_000;
                Ok(conn.execute("DELETE FROM recordpass_history WHERE created_at_ms < ?1", params![cutoff])?)
            }
            _ => Ok(conn.execute("DELETE FROM recordpass_history", [])?),
        }
    }

    pub fn list_recordpass_polish(&self, limit: usize) -> Result<Vec<RecordPassPolishDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let lim = limit.clamp(1, 200) as i64;
        let mut stmt = conn.prepare(
            "SELECT id, initial_text, polished_text, initial_word_count, polished_word_count,
                    app_name, instruction, prompt_name, shortcut_key, model_version,
                    used_provider, processing_ms, diff_count, status, undone, feedback, created_at_ms
             FROM recordpass_polish ORDER BY created_at_ms DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![lim], |r| {
            Ok(RecordPassPolishDto {
                id: r.get(0)?,
                initial_text: r.get(1)?,
                polished_text: r.get(2)?,
                initial_word_count: r.get(3)?,
                polished_word_count: r.get(4)?,
                app_name: r.get(5)?,
                instruction: r.get(6)?,
                prompt_name: r.get(7)?,
                shortcut_key: r.get(8)?,
                model_version: r.get(9)?,
                used_provider: r.get(10)?,
                processing_ms: r.get(11)?,
                diff_count: r.get(12)?,
                status: r.get(13)?,
                undone: r.get::<_, i64>(14)? != 0,
                feedback: r.get(15)?,
                created_at_ms: r.get(16)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn create_recordpass_polish(&self, req: CreateRecordPassPolishReq) -> Result<RecordPassPolishDto> {
        if req.initial_text.trim().is_empty() {
            bail!("Polish bemeneti szöveg nem lehet üres.");
        }
        let t0 = std::time::Instant::now();
        let (polished_text, diff_count) = if req.polished_text.trim().is_empty() {
            polish_text_local(&req.initial_text, &req.instruction, &req.prompt_name)
        } else {
            let d = word_diff_count(&req.initial_text, &req.polished_text);
            (req.polished_text.clone(), d)
        };
        let proc_ms = if req.processing_ms > 0 {
            req.processing_ms
        } else {
            t0.elapsed().as_millis() as i64
        };
        let item = RecordPassPolishDto {
            id: format!("rpp_{}", Uuid::new_v4().simple()),
            initial_word_count: count_words(&req.initial_text),
            polished_word_count: count_words(&polished_text),
            initial_text: req.initial_text,
            polished_text,
            app_name: req.app_name,
            instruction: req.instruction,
            prompt_name: if req.prompt_name.trim().is_empty() {
                "cleanup".into()
            } else {
                req.prompt_name
            },
            shortcut_key: req.shortcut_key,
            model_version: if req.model_version.trim().is_empty() {
                "local-rules-v1".into()
            } else {
                req.model_version
            },
            used_provider: if req.used_provider.trim().is_empty() {
                "local".into()
            } else {
                req.used_provider
            },
            processing_ms: proc_ms,
            diff_count,
            status: "completed".into(),
            undone: false,
            feedback: String::new(),
            created_at_ms: rp_now_ms(),
        };
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_polish (
                id, initial_text, polished_text, initial_word_count, polished_word_count,
                app_name, instruction, prompt_name, shortcut_key, model_version,
                used_provider, processing_ms, diff_count, status, undone, feedback, created_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                item.id, item.initial_text, item.polished_text, item.initial_word_count, item.polished_word_count,
                item.app_name, item.instruction, item.prompt_name, item.shortcut_key, item.model_version,
                item.used_provider, item.processing_ms, item.diff_count, item.status, bool_to_i64(item.undone),
                item.feedback, item.created_at_ms
            ],
        )?;
        Ok(item)
    }

    pub fn update_recordpass_polish(&self, id: &str, req: UpdateRecordPassPolishReq) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut changed = 0usize;
        if let Some(u) = req.undone {
            changed += conn.execute(
                "UPDATE recordpass_polish SET undone = ?1 WHERE id = ?2",
                params![bool_to_i64(u), id],
            )?;
        }
        if let Some(fb) = req.feedback {
            changed += conn.execute(
                "UPDATE recordpass_polish SET feedback = ?1 WHERE id = ?2",
                params![fb, id],
            )?;
        }
        if let Some(st) = req.status {
            changed += conn.execute(
                "UPDATE recordpass_polish SET status = ?1 WHERE id = ?2",
                params![st, id],
            )?;
        }
        Ok(changed > 0)
    }

    pub fn list_recordpass_dictionary(&self, query: &str, include_deleted: bool) -> Result<Vec<RecordPassDictionaryDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let q = query.trim().to_lowercase();
        let mut clauses = Vec::new();
        if !include_deleted {
            clauses.push("is_deleted = 0");
        }
        if !q.is_empty() {
            clauses.push("(lower(phrase) LIKE ?1 OR lower(replacement) LIKE ?1)");
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT id, phrase, replacement, team_dictionary_id, is_snippet, manual_entry,
                    source, frequency_used, last_used_ms, starred, is_deleted, created_at_ms, updated_at_ms
             FROM recordpass_dictionary {where_sql}
             ORDER BY is_deleted ASC, starred DESC, frequency_used DESC, updated_at_ms DESC"
        );
        let map_row = |r: &rusqlite::Row<'_>| {
            Ok(RecordPassDictionaryDto {
                id: r.get(0)?,
                phrase: r.get(1)?,
                replacement: r.get(2)?,
                team_dictionary_id: r.get(3)?,
                is_snippet: r.get::<_, i64>(4)? != 0,
                manual_entry: r.get::<_, i64>(5)? != 0,
                source: r.get(6)?,
                frequency_used: r.get(7)?,
                last_used_ms: r.get(8)?,
                starred: r.get::<_, i64>(9)? != 0,
                is_deleted: r.get::<_, i64>(10)? != 0,
                created_at_ms: r.get(11)?,
                updated_at_ms: r.get(12)?,
            })
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = if q.is_empty() {
            stmt.query_map([], map_row)?.filter_map(Result::ok).collect()
        } else {
            stmt.query_map(params![format!("%{q}%")], map_row)?
                .filter_map(Result::ok)
                .collect()
        };
        Ok(rows)
    }

    pub fn upsert_recordpass_dictionary(&self, req: UpsertRecordPassDictionaryReq) -> Result<RecordPassDictionaryDto> {
        let phrase = req.phrase.trim();
        let replacement = req.replacement.trim();
        if phrase.is_empty() || replacement.is_empty() {
            bail!("Szótár kifejezés és csere mező kötelező.");
        }
        let now = rp_now_ms();
        let team_id = req.team_dictionary_id.trim();
        let source = if req.source.trim().is_empty() {
            "manual"
        } else {
            req.source.trim()
        };
        let id = format!("rpd_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_dictionary (
                id, phrase, replacement, team_dictionary_id, is_snippet, manual_entry,
                source, frequency_used, last_used_ms, starred, is_deleted, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 0, ?8, 0, ?9, ?9)
             ON CONFLICT(phrase, team_dictionary_id) DO UPDATE SET
                replacement = excluded.replacement,
                is_snippet = excluded.is_snippet,
                starred = excluded.starred,
                source = excluded.source,
                is_deleted = 0,
                updated_at_ms = excluded.updated_at_ms",
            params![
                id, phrase, replacement, team_id, bool_to_i64(req.is_snippet),
                bool_to_i64(req.manual_entry), source, bool_to_i64(req.starred), now
            ],
        )?;
        conn.query_row(
            "SELECT id, phrase, replacement, team_dictionary_id, is_snippet, manual_entry,
                    source, frequency_used, last_used_ms, starred, is_deleted, created_at_ms, updated_at_ms
             FROM recordpass_dictionary WHERE phrase = ?1 AND team_dictionary_id = ?2",
            params![phrase, team_id],
            |r| {
                Ok(RecordPassDictionaryDto {
                    id: r.get(0)?,
                    phrase: r.get(1)?,
                    replacement: r.get(2)?,
                    team_dictionary_id: r.get(3)?,
                    is_snippet: r.get::<_, i64>(4)? != 0,
                    manual_entry: r.get::<_, i64>(5)? != 0,
                    source: r.get(6)?,
                    frequency_used: r.get(7)?,
                    last_used_ms: r.get(8)?,
                    starred: r.get::<_, i64>(9)? != 0,
                    is_deleted: r.get::<_, i64>(10)? != 0,
                    created_at_ms: r.get(11)?,
                    updated_at_ms: r.get(12)?,
                })
            },
        )
        .map_err(Into::into)
    }

    pub fn update_recordpass_dictionary(&self, id: &str, req: UpdateRecordPassDictionaryReq) -> Result<bool> {
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut changed = 0usize;
        if let Some(p) = req.phrase {
            changed += conn.execute("UPDATE recordpass_dictionary SET phrase=?1, updated_at_ms=?2 WHERE id=?3", params![p.trim(), now, id])?;
        }
        if let Some(r) = req.replacement {
            changed += conn.execute("UPDATE recordpass_dictionary SET replacement=?1, updated_at_ms=?2 WHERE id=?3", params![r.trim(), now, id])?;
        }
        if let Some(t) = req.team_dictionary_id {
            changed += conn.execute("UPDATE recordpass_dictionary SET team_dictionary_id=?1, updated_at_ms=?2 WHERE id=?3", params![t.trim(), now, id])?;
        }
        if let Some(sn) = req.is_snippet {
            changed += conn.execute("UPDATE recordpass_dictionary SET is_snippet=?1, updated_at_ms=?2 WHERE id=?3", params![bool_to_i64(sn), now, id])?;
        }
        if let Some(st) = req.starred {
            changed += conn.execute("UPDATE recordpass_dictionary SET starred=?1, updated_at_ms=?2 WHERE id=?3", params![bool_to_i64(st), now, id])?;
        }
        if let Some(del) = req.is_deleted {
            changed += conn.execute("UPDATE recordpass_dictionary SET is_deleted=?1, updated_at_ms=?2 WHERE id=?3", params![bool_to_i64(del), now, id])?;
        }
        Ok(changed > 0)
    }

    pub fn delete_recordpass_dictionary(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        if let Ok(Some(phrase)) = conn
            .query_row(
                "SELECT phrase FROM recordpass_dictionary WHERE id = ?1",
                params![id],
                |r| r.get::<_, String>(0),
            )
            .optional()
        {
            let _ = Self::record_sync_tombstone_conn(
                &conn,
                "recordpass_dictionary",
                id,
                "purged",
                &phrase,
                "",
            );
        }
        Ok(conn.execute("DELETE FROM recordpass_dictionary WHERE id = ?1", params![id])? > 0)
    }

    fn row_to_rp_note(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecordPassNoteDto> {
        Ok(RecordPassNoteDto {
            id: r.get(0)?,
            title: r.get(1)?,
            content: r.get(2)?,
            content_preview: r.get(3)?,
            searchable_content: r.get(4)?,
            pinned: r.get::<_, i64>(5)? != 0,
            finalized: r.get::<_, i64>(6)? != 0,
            is_deleted: r.get::<_, i64>(7)? != 0,
            linked_notespass_id: r.get(8)?,
            created_at_ms: r.get(9)?,
            updated_at_ms: r.get(10)?,
        })
    }

    pub fn list_recordpass_notes(&self, query: &str, include_deleted: bool) -> Result<Vec<RecordPassNoteDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let q = query.trim().to_lowercase();
        let mut clauses = Vec::new();
        if !include_deleted {
            clauses.push("is_deleted = 0");
        }
        if !q.is_empty() {
            clauses.push("searchable_content LIKE ?1");
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT id, title, content, content_preview, searchable_content, pinned, finalized,
                    is_deleted, linked_notespass_id, created_at_ms, updated_at_ms
             FROM recordpass_notes {where_sql}
             ORDER BY is_deleted ASC, pinned DESC, updated_at_ms DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = if q.is_empty() {
            stmt.query_map([], Self::row_to_rp_note)?.filter_map(Result::ok).collect()
        } else {
            stmt.query_map(params![format!("%{q}%")], Self::row_to_rp_note)?
                .filter_map(Result::ok)
                .collect()
        };
        Ok(rows)
    }

    pub fn get_recordpass_note(&self, id: &str) -> Result<Option<RecordPassNoteDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.query_row(
            "SELECT id, title, content, content_preview, searchable_content, pinned, finalized,
                    is_deleted, linked_notespass_id, created_at_ms, updated_at_ms
             FROM recordpass_notes WHERE id = ?1",
            params![id],
            Self::row_to_rp_note,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn create_recordpass_note(&self, req: CreateRecordPassNoteReq) -> Result<RecordPassNoteDto> {
        let title = if req.title.trim().is_empty() {
            make_preview(&req.content, 48)
        } else {
            req.title.trim().to_string()
        };
        if title.is_empty() && req.content.trim().is_empty() {
            bail!("A jegyzet nem lehet teljesen üres.");
        }
        let now = rp_now_ms();
        let preview = make_preview(&req.content, 160);
        let searchable = format!("{} {}", title, req.content).to_lowercase();
        let id = format!("rpn_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_notes (
                id, title, content, content_preview, searchable_content, pinned, finalized,
                is_deleted, linked_notespass_id, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, '', ?7, ?7)",
            params![id, title, req.content, preview, searchable, bool_to_i64(req.pinned), now],
        )?;
        conn.execute(
            "INSERT INTO recordpass_note_versions (id, note_id, version_num, title, content, change_reason, created_at_ms)
             VALUES (?1, ?2, 1, ?3, ?4, 'create', ?5)",
            params![format!("rpnv_{}", Uuid::new_v4().simple()), id, title, req.content, now],
        )?;
        Ok(RecordPassNoteDto {
            id,
            title,
            content: req.content,
            content_preview: preview,
            searchable_content: searchable,
            pinned: req.pinned,
            finalized: false,
            is_deleted: false,
            linked_notespass_id: String::new(),
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_recordpass_note(&self, id: &str, req: UpdateRecordPassNoteReq) -> Result<RecordPassNoteDto> {
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut cur: RecordPassNoteDto = conn
            .query_row(
                "SELECT id, title, content, content_preview, searchable_content, pinned, finalized,
                        is_deleted, linked_notespass_id, created_at_ms, updated_at_ms
                 FROM recordpass_notes WHERE id = ?1",
                params![id],
                Self::row_to_rp_note,
            )
            .context("recordpass note not found")?;

        let content_changed = req.content.as_ref().map(|c| c != &cur.content).unwrap_or(false)
            || req.title.as_ref().map(|t| t != &cur.title).unwrap_or(false);
        if content_changed {
            let next_ver: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version_num), 0) + 1 FROM recordpass_note_versions WHERE note_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or(1);
            let reason = req.change_reason.clone().unwrap_or_else(|| "edit".into());
            conn.execute(
                "INSERT INTO recordpass_note_versions (id, note_id, version_num, title, content, change_reason, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    format!("rpnv_{}", Uuid::new_v4().simple()),
                    id,
                    next_ver,
                    req.title.as_deref().unwrap_or(&cur.title),
                    req.content.as_deref().unwrap_or(&cur.content),
                    reason,
                    now
                ],
            )?;
        }

        if let Some(t) = req.title {
            cur.title = t;
        }
        if let Some(c) = req.content {
            cur.content = c;
        }
        if let Some(p) = req.pinned {
            cur.pinned = p;
        }
        if let Some(f) = req.finalized {
            cur.finalized = f;
        }
        if let Some(d) = req.is_deleted {
            cur.is_deleted = d;
        }
        if let Some(link) = req.linked_notespass_id {
            cur.linked_notespass_id = link;
        }
        cur.content_preview = make_preview(&cur.content, 160);
        cur.searchable_content = format!("{} {}", cur.title, cur.content).to_lowercase();
        cur.updated_at_ms = now;

        conn.execute(
            "UPDATE recordpass_notes SET title=?1, content=?2, content_preview=?3, searchable_content=?4,
                    pinned=?5, finalized=?6, is_deleted=?7, linked_notespass_id=?8, updated_at_ms=?9
             WHERE id=?10",
            params![
                cur.title, cur.content, cur.content_preview, cur.searchable_content,
                bool_to_i64(cur.pinned), bool_to_i64(cur.finalized), bool_to_i64(cur.is_deleted),
                cur.linked_notespass_id, cur.updated_at_ms, id
            ],
        )?;
        Ok(cur)
    }

    pub fn delete_recordpass_note(&self, id: &str, hard: bool) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let title: String = conn
            .query_row(
                "SELECT title FROM recordpass_notes WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or_default();
        let _ = Self::record_sync_tombstone_conn(
            &conn,
            "recordpass_note",
            id,
            if hard { "purged" } else { "trashed" },
            &title,
            "",
        );
        if hard {
            let _ = conn.execute("DELETE FROM recordpass_note_versions WHERE note_id = ?1", params![id]);
            Ok(conn.execute("DELETE FROM recordpass_notes WHERE id = ?1", params![id])? > 0)
        } else {
            Ok(conn.execute(
                "UPDATE recordpass_notes SET is_deleted = 1, updated_at_ms = ?1 WHERE id = ?2",
                params![rp_now_ms(), id],
            )? > 0)
        }
    }

    pub fn list_recordpass_note_versions(&self, note_id: &str) -> Result<Vec<RecordPassNoteVersionDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, note_id, version_num, title, content, change_reason, created_at_ms
             FROM recordpass_note_versions WHERE note_id = ?1 ORDER BY version_num DESC",
        )?;
        let rows = stmt.query_map(params![note_id], |r| {
            Ok(RecordPassNoteVersionDto {
                id: r.get(0)?,
                note_id: r.get(1)?,
                version_num: r.get(2)?,
                title: r.get(3)?,
                content: r.get(4)?,
                change_reason: r.get(5)?,
                created_at_ms: r.get(6)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn restore_recordpass_note_version(&self, note_id: &str, version_id: &str) -> Result<RecordPassNoteDto> {
        let (title, content): (String, String) = {
            let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
            conn.query_row(
                "SELECT title, content FROM recordpass_note_versions WHERE note_id = ?1 AND id = ?2",
                params![note_id, version_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .context("note version not found")?
        };
        self.update_recordpass_note(
            note_id,
            UpdateRecordPassNoteReq {
                title: Some(title),
                content: Some(content),
                change_reason: Some("restore".into()),
                ..Default::default()
            },
        )
    }

    fn row_to_rp_meeting(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecordPassMeetingDto> {
        let raw_actions: String = r.get(6)?;
        let action_items: Vec<RecordPassActionItemDto> =
            serde_json::from_str(&raw_actions).unwrap_or_default();
        Ok(RecordPassMeetingDto {
            id: r.get(0)?,
            title: r.get(1)?,
            content: r.get(2)?,
            live_transcript: r.get(3)?,
            refined_transcript: r.get(4)?,
            summary: r.get(5)?,
            action_items,
            calendar_event_id: r.get(7)?,
            source_mode: r.get(8)?,
            duration_ms: r.get(9)?,
            finalized: r.get::<_, i64>(10)? != 0,
            is_deleted: r.get::<_, i64>(11)? != 0,
            live_transcript_modified_at_ms: r.get(12)?,
            refined_transcript_modified_at_ms: r.get(13)?,
            created_at_ms: r.get(14)?,
            updated_at_ms: r.get(15)?,
        })
    }

    pub fn list_recordpass_meetings(&self, query: &str, include_deleted: bool) -> Result<Vec<RecordPassMeetingDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let q = query.trim().to_lowercase();
        let mut clauses = Vec::new();
        if !include_deleted {
            clauses.push("is_deleted = 0");
        }
        if !q.is_empty() {
            clauses.push("(lower(title) LIKE ?1 OR lower(content) LIKE ?1 OR lower(summary) LIKE ?1 OR lower(live_transcript) LIKE ?1 OR lower(refined_transcript) LIKE ?1)");
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT id, title, content, live_transcript, refined_transcript, summary, action_items_json,
                    calendar_event_id, source_mode, duration_ms, finalized, is_deleted,
                    live_transcript_modified_at_ms, refined_transcript_modified_at_ms, created_at_ms, updated_at_ms
             FROM recordpass_meetings {where_sql}
             ORDER BY is_deleted ASC, updated_at_ms DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = if q.is_empty() {
            stmt.query_map([], Self::row_to_rp_meeting)?.filter_map(Result::ok).collect()
        } else {
            stmt.query_map(params![format!("%{q}%")], Self::row_to_rp_meeting)?
                .filter_map(Result::ok)
                .collect()
        };
        Ok(rows)
    }

    pub fn get_recordpass_meeting(&self, id: &str) -> Result<Option<RecordPassMeetingDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.query_row(
            "SELECT id, title, content, live_transcript, refined_transcript, summary, action_items_json,
                    calendar_event_id, source_mode, duration_ms, finalized, is_deleted,
                    live_transcript_modified_at_ms, refined_transcript_modified_at_ms, created_at_ms, updated_at_ms
             FROM recordpass_meetings WHERE id = ?1",
            params![id],
            Self::row_to_rp_meeting,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn create_recordpass_meeting(&self, req: CreateRecordPassMeetingReq) -> Result<RecordPassMeetingDto> {
        let now = rp_now_ms();
        let id = format!("rpm_{}", Uuid::new_v4().simple());
        let title = if req.title.trim().is_empty() {
            "Új meeting".to_string()
        } else {
            req.title.trim().to_string()
        };
        let source_mode = if req.source_mode.trim().is_empty() {
            "mic_only".to_string()
        } else {
            req.source_mode.trim().to_string()
        };
        let live_mod = if req.live_transcript.is_empty() { 0 } else { now };
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_meetings (
                id, title, content, live_transcript, refined_transcript, summary, action_items_json,
                calendar_event_id, source_mode, duration_ms, finalized, is_deleted,
                live_transcript_modified_at_ms, refined_transcript_modified_at_ms, created_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, '', '', '[]', ?5, ?6, ?7, 0, 0, ?8, 0, ?9, ?9)",
            params![
                id, title, req.content, req.live_transcript, req.calendar_event_id,
                source_mode, req.duration_ms.max(0), live_mod, now
            ],
        )?;
        conn.execute(
            "INSERT INTO recordpass_meeting_versions (id, meeting_id, version_num, title, content, summary, created_at_ms)
             VALUES (?1, ?2, 1, ?3, ?4, '', ?5)",
            params![format!("rpmv_{}", Uuid::new_v4().simple()), id, title, req.content, now],
        )?;
        Ok(RecordPassMeetingDto {
            id,
            title,
            content: req.content,
            live_transcript: req.live_transcript,
            refined_transcript: String::new(),
            summary: String::new(),
            action_items: Vec::new(),
            calendar_event_id: req.calendar_event_id,
            source_mode,
            duration_ms: req.duration_ms.max(0),
            finalized: false,
            is_deleted: false,
            live_transcript_modified_at_ms: live_mod,
            refined_transcript_modified_at_ms: 0,
            created_at_ms: now,
            updated_at_ms: now,
        })
    }

    pub fn update_recordpass_meeting(&self, id: &str, req: UpdateRecordPassMeetingReq) -> Result<RecordPassMeetingDto> {
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut cur: RecordPassMeetingDto = conn
            .query_row(
                "SELECT id, title, content, live_transcript, refined_transcript, summary, action_items_json,
                        calendar_event_id, source_mode, duration_ms, finalized, is_deleted,
                        live_transcript_modified_at_ms, refined_transcript_modified_at_ms, created_at_ms, updated_at_ms
                 FROM recordpass_meetings WHERE id = ?1",
                params![id],
                Self::row_to_rp_meeting,
            )
            .context("recordpass meeting not found")?;

        let version_dirty = req.title.as_ref().map(|t| t != &cur.title).unwrap_or(false)
            || req.content.as_ref().map(|c| c != &cur.content).unwrap_or(false)
            || req.summary.as_ref().map(|s| s != &cur.summary).unwrap_or(false);

        if let Some(t) = req.title {
            cur.title = t;
        }
        if let Some(c) = req.content {
            cur.content = c;
        }
        if let Some(lt) = req.live_transcript {
            if lt != cur.live_transcript {
                cur.live_transcript_modified_at_ms = now;
            }
            cur.live_transcript = lt;
        }
        if let Some(rt) = req.refined_transcript {
            if rt != cur.refined_transcript {
                cur.refined_transcript_modified_at_ms = now;
            }
            cur.refined_transcript = rt;
        }
        if let Some(s) = req.summary {
            cur.summary = s;
        }
        if let Some(ai) = req.action_items {
            cur.action_items = ai;
        }
        if let Some(d) = req.duration_ms {
            cur.duration_ms = d.max(0);
        }
        if let Some(f) = req.finalized {
            cur.finalized = f;
        }
        if let Some(del) = req.is_deleted {
            cur.is_deleted = del;
        }
        cur.updated_at_ms = now;

        if version_dirty {
            let next_ver: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version_num), 0) + 1 FROM recordpass_meeting_versions WHERE meeting_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .unwrap_or(1);
            conn.execute(
                "INSERT INTO recordpass_meeting_versions (id, meeting_id, version_num, title, content, summary, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![format!("rpmv_{}", Uuid::new_v4().simple()), id, next_ver, cur.title, cur.content, cur.summary, now],
            )?;
        }

        let actions_json = serde_json::to_string(&cur.action_items).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "UPDATE recordpass_meetings SET title=?1, content=?2, live_transcript=?3, refined_transcript=?4,
                    summary=?5, action_items_json=?6, duration_ms=?7, finalized=?8, is_deleted=?9,
                    live_transcript_modified_at_ms=?10, refined_transcript_modified_at_ms=?11, updated_at_ms=?12
             WHERE id=?13",
            params![
                cur.title, cur.content, cur.live_transcript, cur.refined_transcript,
                cur.summary, actions_json, cur.duration_ms, bool_to_i64(cur.finalized), bool_to_i64(cur.is_deleted),
                cur.live_transcript_modified_at_ms, cur.refined_transcript_modified_at_ms, cur.updated_at_ms, id
            ],
        )?;
        Ok(cur)
    }

    pub fn delete_recordpass_meeting(&self, id: &str, hard: bool) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let title: String = conn
            .query_row(
                "SELECT title FROM recordpass_meetings WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or_default();
        let _ = Self::record_sync_tombstone_conn(
            &conn,
            "recordpass_meeting",
            id,
            if hard { "purged" } else { "trashed" },
            &title,
            "",
        );
        if hard {
            let _ = conn.execute("DELETE FROM recordpass_meeting_versions WHERE meeting_id = ?1", params![id]);
            Ok(conn.execute("DELETE FROM recordpass_meetings WHERE id = ?1", params![id])? > 0)
        } else {
            Ok(conn.execute(
                "UPDATE recordpass_meetings SET is_deleted = 1, updated_at_ms = ?1 WHERE id = ?2",
                params![rp_now_ms(), id],
            )? > 0)
        }
    }

    pub fn list_recordpass_meeting_versions(&self, meeting_id: &str) -> Result<Vec<RecordPassMeetingVersionDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, meeting_id, version_num, title, content, summary, created_at_ms
             FROM recordpass_meeting_versions WHERE meeting_id = ?1 ORDER BY version_num DESC",
        )?;
        let rows = stmt.query_map(params![meeting_id], |r| {
            Ok(RecordPassMeetingVersionDto {
                id: r.get(0)?,
                meeting_id: r.get(1)?,
                version_num: r.get(2)?,
                title: r.get(3)?,
                content: r.get(4)?,
                summary: r.get(5)?,
                created_at_ms: r.get(6)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn list_recordpass_links(&self) -> Result<Vec<RecordPassLinkDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, url, domain, title, copy_count, pinned, first_copied_at_ms, last_copied_at_ms
             FROM recordpass_links ORDER BY pinned DESC, last_copied_at_ms DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(RecordPassLinkDto {
                id: r.get(0)?,
                url: r.get(1)?,
                domain: r.get(2)?,
                title: r.get(3)?,
                copy_count: r.get(4)?,
                pinned: r.get::<_, i64>(5)? != 0,
                first_copied_at_ms: r.get(6)?,
                last_copied_at_ms: r.get(7)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_recordpass_link(&self, req: UpsertRecordPassLinkReq) -> Result<RecordPassLinkDto> {
        let clean_url = req.url.trim();
        if !clean_url.starts_with("https://") && !clean_url.starts_with("http://") {
            bail!("Érvényes http:// vagy https:// URL szükséges.");
        }
        let domain = extract_domain(clean_url);
        let now = rp_now_ms();
        let id = format!("rpl_{}", Uuid::new_v4().simple());
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        conn.execute(
            "INSERT INTO recordpass_links (id, url, domain, title, copy_count, pinned, first_copied_at_ms, last_copied_at_ms)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?6)
             ON CONFLICT(url) DO UPDATE SET
                copy_count = recordpass_links.copy_count + 1,
                title = CASE WHEN excluded.title != '' THEN excluded.title ELSE recordpass_links.title END,
                pinned = CASE WHEN excluded.pinned = 1 THEN 1 ELSE recordpass_links.pinned END,
                last_copied_at_ms = excluded.last_copied_at_ms",
            params![id, clean_url, domain, req.title.trim(), bool_to_i64(req.pinned), now],
        )?;
        conn.query_row(
            "SELECT id, url, domain, title, copy_count, pinned, first_copied_at_ms, last_copied_at_ms
             FROM recordpass_links WHERE url = ?1",
            params![clean_url],
            |r| {
                Ok(RecordPassLinkDto {
                    id: r.get(0)?,
                    url: r.get(1)?,
                    domain: r.get(2)?,
                    title: r.get(3)?,
                    copy_count: r.get(4)?,
                    pinned: r.get::<_, i64>(5)? != 0,
                    first_copied_at_ms: r.get(6)?,
                    last_copied_at_ms: r.get(7)?,
                })
            },
        )
        .map_err(Into::into)
    }

    pub fn update_recordpass_link(&self, id: &str, req: UpdateRecordPassLinkReq) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut changed = 0usize;
        if let Some(t) = req.title {
            changed += conn.execute("UPDATE recordpass_links SET title = ?1 WHERE id = ?2", params![t.trim(), id])?;
        }
        if let Some(p) = req.pinned {
            changed += conn.execute("UPDATE recordpass_links SET pinned = ?1 WHERE id = ?2", params![bool_to_i64(p), id])?;
        }
        Ok(changed > 0)
    }

    pub fn delete_recordpass_link(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        Ok(conn.execute("DELETE FROM recordpass_links WHERE id = ?1", params![id])? > 0)
    }

    pub fn list_recordpass_calendar_events(&self) -> Result<Vec<RecordPassCalendarEventDto>> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let mut stmt = conn.prepare(
            "SELECT id, external_id, title, start_at_ms, end_at_ms, conference_url,
                    status, summary, preread_title, preread_content, notified_at_ms, updated_at_ms
             FROM recordpass_calendar_events ORDER BY start_at_ms ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(RecordPassCalendarEventDto {
                id: r.get(0)?,
                external_id: r.get(1)?,
                title: r.get(2)?,
                start_at_ms: r.get(3)?,
                end_at_ms: r.get(4)?,
                conference_url: r.get(5)?,
                status: r.get(6)?,
                summary: r.get(7)?,
                preread_title: r.get(8)?,
                preread_content: r.get(9)?,
                notified_at_ms: r.get(10)?,
                updated_at_ms: r.get(11)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn create_recordpass_calendar_event(
        &self,
        req: CreateRecordPassCalendarEventReq,
    ) -> Result<RecordPassCalendarEventDto> {
        if req.title.trim().is_empty() {
            bail!("Naptáresemény címe kötelező.");
        }
        let now = rp_now_ms();
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let ext = req.external_id.trim();
        let existing_id: Option<String> = if !ext.is_empty() {
            conn.query_row(
                "SELECT id FROM recordpass_calendar_events WHERE external_id = ?1",
                params![ext],
                |r| r.get(0),
            )
            .optional()?
        } else {
            None
        };
        let id = existing_id.unwrap_or_else(|| format!("rpc_{}", Uuid::new_v4().simple()));
        let status = if req.status.trim().is_empty() {
            "confirmed".to_string()
        } else {
            req.status.trim().to_string()
        };
        conn.execute(
            "INSERT INTO recordpass_calendar_events (
                id, external_id, title, start_at_ms, end_at_ms, conference_url,
                status, summary, preread_title, preread_content, notified_at_ms, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, ?11)
             ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, start_at_ms=excluded.start_at_ms, end_at_ms=excluded.end_at_ms,
                conference_url=excluded.conference_url, status=excluded.status, summary=excluded.summary,
                preread_title=excluded.preread_title, preread_content=excluded.preread_content, updated_at_ms=excluded.updated_at_ms",
            params![
                id, ext, req.title.trim(), req.start_at_ms, req.end_at_ms, req.conference_url.trim(),
                status, req.summary, req.preread_title, req.preread_content, now
            ],
        )?;
        Ok(RecordPassCalendarEventDto {
            id,
            external_id: ext.to_string(),
            title: req.title.trim().to_string(),
            start_at_ms: req.start_at_ms,
            end_at_ms: req.end_at_ms,
            conference_url: req.conference_url.trim().to_string(),
            status,
            summary: req.summary,
            preread_title: req.preread_title,
            preread_content: req.preread_content,
            notified_at_ms: 0,
            updated_at_ms: now,
        })
    }

    pub fn delete_recordpass_calendar_event(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        Ok(conn.execute("DELETE FROM recordpass_calendar_events WHERE id = ?1", params![id])? > 0)
    }

    pub fn recordpass_metrics(&self) -> Result<RecordPassMetricsDto> {
        let conn = self.conn.lock().map_err(|_| anyhow::anyhow!("Vault DB lock poisoned"))?;
        let (total_dictations, total_words, avg_asr, avg_paste): (i64, i64, f64, f64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(word_count), 0), COALESCE(AVG(NULLIF(asr_latency_ms, 0)), 0), COALESCE(AVG(NULLIF(paste_latency_ms, 0)), 0) FROM recordpass_history",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        let total_polish: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_polish", [], |r| r.get(0))?;
        let total_dictionary_entries: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_dictionary WHERE is_deleted = 0", [], |r| r.get(0))?;
        let total_notes: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_notes WHERE is_deleted = 0", [], |r| r.get(0))?;
        let total_meetings: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_meetings WHERE is_deleted = 0", [], |r| r.get(0))?;
        let total_links: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_links", [], |r| r.get(0))?;
        let total_calendar_events: i64 = conn.query_row("SELECT COUNT(*) FROM recordpass_calendar_events", [], |r| r.get(0))?;
        Ok(RecordPassMetricsDto {
            total_dictations,
            total_words,
            total_polish,
            total_dictionary_entries,
            total_notes,
            total_meetings,
            total_links,
            total_calendar_events,
            avg_asr_latency_ms: avg_asr.round() as i64,
            avg_paste_latency_ms: avg_paste.round() as i64,
        })
    }

    pub fn export_recordpass_all(&self) -> Result<RecordPassExportDto> {
        let mut settings = self.get_recordpass_settings()?;
        settings.cloud_asr_api_key.clear();
        Ok(RecordPassExportDto {
            exported_at_ms: rp_now_ms(),
            settings,
            history: self.list_recordpass_history("", 500)?,
            polish: self.list_recordpass_polish(200)?,
            dictionary: self.list_recordpass_dictionary("", true)?,
            notes: self.list_recordpass_notes("", true)?,
            meetings: self.list_recordpass_meetings("", true)?,
            links: self.list_recordpass_links()?,
            calendar_events: self.list_recordpass_calendar_events()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn test_vault() -> (VaultManager, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("rp-vault-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let vm = VaultManager::open(dir.clone()).unwrap();
        (vm, dir)
    }

    #[test]
    fn dictionary_snippets_and_app_formatting_work() {
        let (vm, dir) = test_vault();
        vm.upsert_recordpass_dictionary(UpsertRecordPassDictionaryReq {
            phrase: "szkillpassz".into(),
            replacement: "SkillPass".into(),
            ..Default::default()
        })
        .unwrap();
        vm.upsert_recordpass_dictionary(UpsertRecordPassDictionaryReq {
            phrase: "szignature snippet".into(),
            replacement: "Üdvözlettel, István".into(),
            is_snippet: true,
            ..Default::default()
        })
        .unwrap();

        let h = vm
            .create_recordpass_history(CreateRecordPassHistoryReq {
                asr_text: "őőő helló szkillpassz új bekezdés szignature snippet".into(),
                app_name: "Gmail".into(),
                apply_formatting: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(h.style_preset, "formal_email");
        assert!(h.formatted_text.contains("SkillPass"));
        assert!(h.formatted_text.contains("\n\nÜdvözlettel, István"));
        assert!(!h.formatted_text.to_lowercase().contains("őőő"));
        assert_eq!(h.dictionary_replacements, 2);

        let dict = vm.list_recordpass_dictionary("", false).unwrap();
        assert!(dict.iter().all(|d| d.frequency_used == 1));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn notes_meetings_links_calendar_and_purge_roundtrip() {
        let (vm, dir) = test_vault();

        // Scratchpad versioning + restore
        let n = vm
            .create_recordpass_note(CreateRecordPassNoteReq {
                title: "Első".into(),
                content: "v1 szöveg".into(),
                pinned: true,
            })
            .unwrap();
        let n2 = vm
            .update_recordpass_note(
                &n.id,
                UpdateRecordPassNoteReq {
                    content: Some("v2 frissített".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(n2.content, "v2 frissített");
        let vers = vm.list_recordpass_note_versions(&n.id).unwrap();
        assert_eq!(vers.len(), 2);
        let restored = vm.restore_recordpass_note_version(&n.id, &vers[1].id).unwrap();
        assert_eq!(restored.content, "v1 szöveg");

        // Polish + undo
        let p = vm
            .create_recordpass_polish(CreateRecordPassPolishReq {
                initial_text: "igazából ez egy rövid teszt".into(),
                prompt_name: "concise".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(!p.polished_text.to_lowercase().contains("igazából"));
        assert!(vm.update_recordpass_polish(&p.id, UpdateRecordPassPolishReq { undone: Some(true), feedback: Some("up".into()), status: None }).unwrap());

        // Meeting + local summary/action items
        let m = vm
            .create_recordpass_meeting(CreateRecordPassMeetingReq {
                title: "Q1 Sync".into(),
                live_transcript: "Megbeszéltük a v2.59 ütemtervet. Teendő: küldjük ki a teszt jelentést péntekig.".into(),
                ..Default::default()
            })
            .unwrap();
        let (sum, actions) = extract_meeting_summary_local(&m.title, &m.content, &m.live_transcript);
        assert!(sum.contains("Q1 Sync"));
        assert_eq!(actions.len(), 1);

        // Links upsert increments copy_count
        let l1 = vm.upsert_recordpass_link(UpsertRecordPassLinkReq { url: "https://skillpass.space/docs".into(), title: "Docs".into(), pinned: false }).unwrap();
        let l2 = vm.upsert_recordpass_link(UpsertRecordPassLinkReq { url: "https://skillpass.space/docs".into(), title: "".into(), pinned: true }).unwrap();
        assert_eq!(l1.id, l2.id);
        assert_eq!(l2.copy_count, 2);
        assert!(l2.pinned);

        // ICS parse & calendar insert
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:evt-1\r\nSUMMARY:Weekly Design\r\nDTSTART:20261230T090000Z\r\nDTEND:20261230T093000Z\r\nDESCRIPTION:Join https://meet.google.com/abc-defg-hij\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let parsed = parse_ics_events(ics);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].conference_url, "https://meet.google.com/abc-defg-hij");
        vm.create_recordpass_calendar_event(parsed[0].clone()).unwrap();

        let exp = vm.export_recordpass_all().unwrap();
        assert_eq!(exp.notes.len(), 1);
        assert_eq!(exp.meetings.len(), 1);
        assert_eq!(exp.calendar_events.len(), 1);

        // History purge
        vm.create_recordpass_history(CreateRecordPassHistoryReq { asr_text: "teszt".into(), ..Default::default() }).unwrap();
        assert_eq!(vm.purge_recordpass_history(None).unwrap(), 1);
        assert_eq!(vm.recordpass_metrics().unwrap().total_dictations, 0);

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn asr_initial_prompt_and_qa_guard_work() {
        let mk_entry = |id: &str, rep: &str, starred: bool, freq: i64, deleted: bool| RecordPassDictionaryDto {
            id: id.into(),
            phrase: rep.to_lowercase(),
            replacement: rep.into(),
            team_dictionary_id: String::new(),
            is_snippet: false,
            manual_entry: true,
            source: "manual".into(),
            frequency_used: freq,
            last_used_ms: 0,
            starred,
            is_deleted: deleted,
            created_at_ms: 0,
            updated_at_ms: 0,
        };
        let entries = vec![
            mk_entry("1", "NotesPass", false, 2, false),
            mk_entry("2", "SkillPass Space", true, 1, false),
            mk_entry("3", "DeletedTerm", true, 99, true),
        ];
        let prompt = build_asr_initial_prompt(&entries, "Ez az előző mondat vége: ütemterv");
        assert!(prompt.contains("SkillPass Space"));
        assert!(prompt.contains("NotesPass"));
        assert!(!prompt.contains("DeletedTerm"));
        assert!(prompt.contains("ütemterv"));
        assert!(prompt.chars().count() <= 220);

        // Valid cleanup passes
        assert_eq!(
            validate_qa_polish_output(
                "ööö hát holnap megbeszéljük a projekt ütemtervét",
                "Holnap megbeszéljük a projekt ütemtervét."
            ),
            Some("Holnap megbeszéljük a projekt ütemtervét.".into())
        );
        // Strip accidental quotes
        assert_eq!(
            validate_qa_polish_output("szia peter", "\"Szia, Péter!\""),
            Some("Szia, Péter!".into())
        );
        // Chatty meta-commentary rejected
        assert_eq!(
            validate_qa_polish_output("holnap megyek", "Természetesen! Íme a javított szöveg: Holnap megyek."),
            None
        );
        assert_eq!(
            validate_qa_polish_output("hello world test", "Here is the cleaned text: Hello world test."),
            None
        );
        // Excessive expansion / hallucination rejected (> 145% + 4 words slack)
        assert_eq!(
            validate_qa_polish_output(
                "holnap megyünk a meetingre",
                "Holnap megyünk a meetingre és közben még nagyon sok új részletet hozzáadtam ami eredetileg egyáltalán nem hangzott el ebben a diktálásban sajnos"
            ),
            None
        );
        // Excessive truncation rejected (< 50%)
        assert_eq!(
            validate_qa_polish_output(
                "egy kettő három négy öt hat hét nyolc",
                "egy kettő"
            ),
            None
        );
    }

    #[test]
    fn v2610_settings_defaults_and_export_redaction_work() {
        let dir = std::env::temp_dir().join(format!("rp_v2610_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let vault = VaultManager::open(dir.clone()).unwrap();
        let mut st = vault.get_recordpass_settings().unwrap();
        assert!((st.vad_silence_threshold - 0.004).abs() < 1e-6);
        assert!(!st.macos_speech_allow_server);
        assert!(st.use_native_mac_audio);
        st.cloud_asr_provider = "groq".into();
        st.cloud_asr_api_key = "gsk_super_secret_test".into();
        vault.save_recordpass_settings(&st).unwrap();
        let exp = vault.export_recordpass_all().unwrap();
        assert!(exp.settings.cloud_asr_api_key.is_empty());
        assert_eq!(exp.settings.cloud_asr_provider, "groq");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Builds a concise UTF-8-safe Whisper `initial_prompt` combining top dictionary terms
/// and the trailing context of the active text field (capped to 220 chars).
pub fn build_asr_initial_prompt(
    entries: &[RecordPassDictionaryDto],
    context_hint: &str,
) -> String {
    let mut active: Vec<&RecordPassDictionaryDto> = entries
        .iter()
        .filter(|e| !e.is_deleted && !e.replacement.trim().is_empty())
        .collect();
    active.sort_by(|a, b| {
        b.starred
            .cmp(&a.starred)
            .then_with(|| b.frequency_used.cmp(&a.frequency_used))
    });
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for e in active {
        let t = e.replacement.trim();
        let low = t.to_lowercase();
        if seen.insert(low) {
            terms.push(t);
            if terms.len() >= 20 {
                break;
            }
        }
    }
    let hint_trimmed = context_hint.trim();
    let hint_tail = if hint_trimmed.chars().count() > 100 {
        let skip = hint_trimmed.chars().count() - 100;
        hint_trimmed.chars().skip(skip).collect::<String>()
    } else {
        hint_trimmed.to_string()
    };

    let mut out = String::new();
    if !terms.is_empty() {
        out.push_str(&terms.join(", "));
    }
    if !hint_tail.is_empty() {
        if !out.is_empty() {
            out.push_str(". ");
        }
        out.push_str(hint_tail.trim());
    }
    if out.chars().count() > 220 {
        out.chars().take(220).collect::<String>().trim_end().to_string()
    } else {
        out
    }
}

/// Deterministic anti-drift QA guard for local LLM dictation cleanup.
/// Rejects empty output, chatty meta-commentary, or drastic word-count drift.
pub fn validate_qa_polish_output(original: &str, candidate: &str) -> Option<String> {
    let mut cleaned = candidate.trim().to_string();
    if cleaned.starts_with("```") {
        let mut lines: Vec<&str> = cleaned.lines().collect();
        if !lines.is_empty() && lines[0].trim_start().starts_with("```") {
            lines.remove(0);
        }
        if let Some(last) = lines.last()
            && last.trim() == "```"
        {
            lines.pop();
        }
        cleaned = lines.join("\n").trim().to_string();
    }
    if (cleaned.starts_with('"') && cleaned.ends_with('"'))
        || (cleaned.starts_with('„') && cleaned.ends_with('”'))
    {
        let chars: Vec<char> = cleaned.chars().collect();
        if chars.len() >= 2 {
            cleaned = chars[1..chars.len() - 1].iter().collect::<String>().trim().to_string();
        }
    }
    if cleaned.is_empty() {
        return None;
    }

    let low = cleaned.to_lowercase();
    for bad in [
        "íme",
        "persze",
        "természetesen",
        "here is",
        "sure,",
        "certainly",
        "of course",
    ] {
        if low.starts_with(bad) {
            return None;
        }
    }

    let orig_words = count_words(original).max(0) as usize;
    let cand_words = count_words(&cleaned).max(0) as usize;
    if orig_words >= 4 {
        if cand_words * 100 < orig_words * 50 {
            return None;
        }
        if cand_words * 100 > orig_words * 145 + 400 {
            return None;
        }
    }
    Some(cleaned)
}
