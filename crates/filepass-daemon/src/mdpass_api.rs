//! `MDPass` REST API handlers (`filepass-daemon::mdpass_api`).
//!
//! Exposes pure-Rust MarkItDown conversion standalone AND integrated with:
//! - `AnonimPass` (`anonymize: true` -> local PII/business-secret redaction + encrypted Vault token map)
//! - `BrainPass` (`index_in_brain: true` -> FTS5 Vault Brain ingestion)
//! - Safe `.md` / `.anon.md` disk export (`save_md: true`)

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::{IngestBrainDocReq, pii};
use mdpass::{FormatDescriptor, LocalBackends, MdPass, MdPassOptions, StreamInfo, probe_local_backends, supported_extensions, supported_formats};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::{AppState, api_err, local_machine_label, record_audit_event};

#[derive(Debug, Clone, Serialize)]
pub struct MdPassFormatsDto {
    pub engine: String,
    pub version: String,
    pub extensions_count: usize,
    pub extensions: Vec<String>,
    pub formats: Vec<FormatDescriptor>,
    pub local_backends: LocalBackends,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct MdPassConvertReq {
    pub source_path: String,
    pub source_uri: String,
    pub url: String,
    pub raw_content: String,
    pub ext_hint: String,
    pub filename_hint: String,
    pub enable_ocr: bool,
    pub vision_model: String,
    pub ollama_url: String,
    pub enable_audio_transcription: bool,
    pub allow_network: bool,
    pub recurse_zip: Option<bool>,
    pub max_table_rows: Option<usize>,
    pub save_md: bool,
    pub output_dir: String,
    pub anonymize: bool,
    pub index_in_brain: bool,
    pub sensitivity: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MdPassConvertRes {
    pub ok: bool,
    pub converter: String,
    pub title: Option<String>,
    pub markdown: String,
    pub markdown_anonymized: Option<String>,
    pub output_md_path: Option<String>,
    pub brain_doc_id: Option<String>,
    pub pii_session_id: Option<String>,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub metadata: BTreeMap<String, String>,
    pub tags: Vec<String>,
    pub ocr_candidate: bool,
    pub warnings: Vec<String>,
    pub elapsed_ms: u64,
    pub char_count: usize,
    pub token_estimate: usize,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct MdPassBatchReq {
    pub dir: String,
    pub paths: Vec<String>,
    pub recursive: bool,
    pub max_files: Option<usize>,
    pub output_dir: String,
    pub enable_ocr: bool,
    pub vision_model: String,
    pub anonymize: bool,
    pub index_in_brain: bool,
    pub sensitivity: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MdPassBatchItemRes {
    pub source_path: String,
    pub ok: bool,
    pub converter: String,
    pub output_md_path: Option<String>,
    pub brain_doc_id: Option<String>,
    pub pii_tokens_count: usize,
    pub secrets_redacted_count: usize,
    pub char_count: usize,
    pub token_estimate: usize,
    pub ocr_candidate: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MdPassBatchRes {
    pub ok: bool,
    pub total: usize,
    pub converted: usize,
    pub failed: usize,
    pub items: Vec<MdPassBatchItemRes>,
}

fn fresh_uid(prefix: &str) -> String {
    let mut b = [0u8; 16];
    rand::rng().fill_bytes(&mut b);
    format!("{prefix}_{}", hex::encode(b))
}

fn safe_md_filename(base: &str, anonymized: bool) -> String {
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(['.', '_']);
    let stem = if trimmed.is_empty() { "document" } else { trimmed };
    if anonymized {
        format!("{stem}.anon.md")
    } else {
        format!("{stem}.md")
    }
}

fn resolve_local_input(raw: &str) -> anyhow::Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Hiányzó forrásútvonal.");
    }
    if let Ok(parsed) = filepass_core::VfsUri::parse(trimmed)
        && let Some(p) = parsed.as_local_path()
    {
        return Ok(p);
    }
    let pb = PathBuf::from(trimmed);
    if !pb.exists() {
        anyhow::bail!("A fájl nem található: {}", pb.display());
    }
    Ok(pb)
}

fn build_mdpass_options(
    enable_ocr: bool,
    vision_model: &str,
    ollama_url: &str,
    enable_audio: bool,
    allow_network: bool,
    recurse_zip: bool,
    max_table_rows: usize,
) -> MdPassOptions {
    MdPassOptions {
        enable_ocr,
        vision_model: (!vision_model.trim().is_empty()).then(|| vision_model.trim().to_string()),
        ollama_url: Some(if ollama_url.trim().is_empty() {
            "http://127.0.0.1:11434".to_string()
        } else {
            ollama_url.trim().to_string()
        }),
        enable_audio_transcription: enable_audio,
        allow_network,
        recurse_zip,
        max_table_rows: max_table_rows.clamp(10, 50_000),
        ..Default::default()
    }
}

pub async fn mdpass_formats_handler() -> Response {
    let backends = tokio::task::spawn_blocking(probe_local_backends)
        .await
        .unwrap_or_default();
    let exts: Vec<String> = supported_extensions().into_iter().map(str::to_string).collect();
    Json(MdPassFormatsDto {
        engine: "mdpass-rust".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        extensions_count: exts.len(),
        extensions: exts,
        formats: supported_formats(),
        local_backends: backends,
    })
    .into_response()
}

pub(crate) async fn execute_single_convert(
    state: &AppState,
    req: MdPassConvertReq,
) -> anyhow::Result<MdPassConvertRes> {
    let opts = build_mdpass_options(
        req.enable_ocr,
        &req.vision_model,
        &req.ollama_url,
        req.enable_audio_transcription,
        req.allow_network,
        req.recurse_zip.unwrap_or(true),
        req.max_table_rows.unwrap_or(5000),
    );

    let source_path_opt: Option<PathBuf>;
    let conv_label: String;
    let conv = if !req.raw_content.is_empty() {
        source_path_opt = None;
        let raw = req.raw_content.clone();
        let ext = req.ext_hint.clone();
        let fname = req.filename_hint.clone();
        conv_label = if fname.is_empty() { "pasted".into() } else { fname.clone() };
        tokio::task::spawn_blocking(move || {
            let mut info = if ext.trim().is_empty() {
                StreamInfo::default()
            } else {
                StreamInfo::from_ext(&ext)
            };
            if !fname.trim().is_empty() {
                info.filename = Some(fname.trim().to_string());
            }
            MdPass::new(opts).convert_bytes(raw.as_bytes(), info)
        })
        .await??
    } else if !req.url.trim().is_empty() {
        source_path_opt = None;
        let url_str = req.url.trim().to_string();
        conv_label = url_str.clone();
        tokio::task::spawn_blocking(move || MdPass::new(opts).convert_uri(&url_str)).await??
    } else {
        let raw_target = if !req.source_path.trim().is_empty() {
            req.source_path.trim()
        } else {
            req.source_uri.trim()
        };
        let pb = resolve_local_input(raw_target)?;
        source_path_opt = Some(pb.clone());
        conv_label = pb.to_string_lossy().to_string();
        tokio::task::spawn_blocking(move || MdPass::new(opts).convert_path(&pb)).await??
    };

    let mut markdown_anonymized: Option<String> = None;
    let mut pii_session_id: Option<String> = None;
    let mut pii_tokens_count = 0usize;
    let mut secrets_redacted_count = 0usize;

    if req.anonymize {
        let sid = fresh_uid("mdpass_pii");
        let vault = state.vault.clone();
        let raw_md = conv.markdown.clone();
        let sid_c = sid.clone();
        let red_res = tokio::task::spawn_blocking(move || {
            let policy = pii::PiiRedactionPolicy::full_anonim();
            vault.redact_for_ai(&raw_md, &policy, Some(&sid_c))
        })
        .await?;
        if let Ok(red) = red_res {
            pii_tokens_count = red.pii_tokens_count;
            secrets_redacted_count = red.secrets_redacted_count;
            markdown_anonymized = Some(red.redacted_text);
            pii_session_id = Some(sid);
        } else {
            let salt = [0u8; 32];
            let fallback = pii::redact_text_locally(
                &conv.markdown,
                &pii::PiiRedactionPolicy::full_anonim(),
                &salt,
            );
            pii_tokens_count = fallback.pii_tokens_count;
            secrets_redacted_count = fallback.secrets_redacted_count;
            markdown_anonymized = Some(fallback.redacted_text);
            pii_session_id = Some(sid);
        }
    }

    let final_md_for_export = markdown_anonymized.as_deref().unwrap_or(&conv.markdown);
    let mut output_md_path: Option<String> = None;
    if req.save_md {
        let base_name = source_path_opt
            .as_deref()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .or(conv.title.as_deref())
            .unwrap_or("document");
        let out_name = safe_md_filename(base_name, req.anonymize);
        let out_dir = if !req.output_dir.trim().is_empty() {
            PathBuf::from(req.output_dir.trim())
        } else if let Some(ref sp) = source_path_opt {
            sp.parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| state.vault.vault_dir().join("mdpass_out"))
        } else {
            state.vault.vault_dir().join("mdpass_out")
        };
        fs::create_dir_all(&out_dir)?;
        let out_file = out_dir.join(out_name);
        let tmp = out_file.with_extension("md.part");
        fs::write(&tmp, final_md_for_export.as_bytes())?;
        fs::rename(&tmp, &out_file)?;
        output_md_path = Some(out_file.to_string_lossy().to_string());
    }

    let mut brain_doc_id: Option<String> = None;
    if req.index_in_brain {
        let vault = state.vault.clone();
        let title_str = conv
            .title
            .clone()
            .or_else(|| {
                source_path_opt
                    .as_deref()
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "MDPass Document".into());
        let mut tags = conv.tags.clone();
        tags.push("mdpass".into());
        if req.anonymize {
            tags.push("anonimpass".into());
        }
        tags.sort();
        tags.dedup();
        let sens = if req.sensitivity.trim().is_empty() {
            "internal".to_string()
        } else {
            req.sensitivity.trim().to_string()
        };
        let b_req = IngestBrainDocReq {
            source_kind: if req.anonymize { "anonimpass" } else { "mdpass" }.into(),
            source_uri: format!("mdpass://{}", conv_label.replace('\\', "/")),
            source_machine: local_machine_label(),
            title: format!("[MDPass] {title_str}"),
            mime_or_ext: "md".into(),
            raw_markdown: final_md_for_export.to_string(),
            sensitivity: sens,
            allowed_role_ids: Vec::new(),
            allowed_agent_ids: Vec::new(),
            tags,
            byte_size: conv.markdown.len() as u64,
            force_reindex: true,
        };
        if let Ok(Ok(doc)) = tokio::task::spawn_blocking(move || vault.ingest_brain_document(&b_req)).await {
            brain_doc_id = Some(doc.id);
        }
    }

    record_audit_event(
        state,
        "mdpass_convert",
        &conv_label,
        serde_json::json!({
            "converter": conv.converter,
            "chars": conv.char_count,
            "tokens": conv.token_estimate,
            "anonymized": req.anonymize,
            "ocr_candidate": conv.ocr_candidate,
            "saved_md": output_md_path,
            "brain_doc_id": brain_doc_id,
        }),
    )
    .await;

    Ok(MdPassConvertRes {
        ok: true,
        converter: conv.converter,
        title: conv.title,
        markdown: conv.markdown,
        markdown_anonymized,
        output_md_path,
        brain_doc_id,
        pii_session_id,
        pii_tokens_count,
        secrets_redacted_count,
        metadata: conv.metadata,
        tags: conv.tags,
        ocr_candidate: conv.ocr_candidate,
        warnings: conv.warnings,
        elapsed_ms: conv.elapsed_ms,
        char_count: conv.char_count,
        token_estimate: conv.token_estimate,
    })
}

pub async fn mdpass_convert_handler(
    State(state): State<AppState>,
    Json(req): Json<MdPassConvertReq>,
) -> Response {
    match execute_single_convert(&state, req).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub async fn mdpass_batch_handler(
    State(state): State<AppState>,
    Json(req): Json<MdPassBatchReq>,
) -> Response {
    let mut targets: Vec<PathBuf> = Vec::new();
    for p in &req.paths {
        if let Ok(pb) = resolve_local_input(p)
            && pb.is_file()
        {
            targets.push(pb);
        }
    }
    if !req.dir.trim().is_empty() {
        let dir = match resolve_local_input(&req.dir) {
            Ok(d) if d.is_dir() => d,
            Ok(d) => return api_err(StatusCode::BAD_REQUEST, format!("Nem mappa: {}", d.display())),
            Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        };
        let cap = req.max_files.unwrap_or(200).clamp(1, 500);
        let walker = WalkDir::new(&dir)
            .follow_links(false)
            .max_depth(if req.recursive { 6 } else { 1 })
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                n != ".git" && n != "node_modules" && n != "target" && !n.ends_with(".anon.md")
            });
        for entry in walker.flatten() {
            if targets.len() >= cap {
                break;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if mdpass::is_supported_extension(&ext) && !targets.contains(&p.to_path_buf()) {
                targets.push(p.to_path_buf());
            }
        }
    }

    if targets.is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Nincs feldolgozható fájl a megadott helyen.");
    }

    let mut items = Vec::new();
    let mut converted = 0usize;
    let mut failed = 0usize;
    let save_md = !req.output_dir.trim().is_empty();

    for tp in &targets {
        let single_req = MdPassConvertReq {
            source_path: tp.to_string_lossy().to_string(),
            enable_ocr: req.enable_ocr,
            vision_model: req.vision_model.clone(),
            allow_network: false,
            save_md,
            output_dir: req.output_dir.clone(),
            anonymize: req.anonymize,
            index_in_brain: req.index_in_brain,
            sensitivity: req.sensitivity.clone(),
            ..Default::default()
        };
        match execute_single_convert(&state, single_req).await {
            Ok(res) => {
                converted += 1;
                items.push(MdPassBatchItemRes {
                    source_path: tp.to_string_lossy().to_string(),
                    ok: true,
                    converter: res.converter,
                    output_md_path: res.output_md_path,
                    brain_doc_id: res.brain_doc_id,
                    pii_tokens_count: res.pii_tokens_count,
                    secrets_redacted_count: res.secrets_redacted_count,
                    char_count: res.char_count,
                    token_estimate: res.token_estimate,
                    ocr_candidate: res.ocr_candidate,
                    error: None,
                });
            }
            Err(e) => {
                failed += 1;
                items.push(MdPassBatchItemRes {
                    source_path: tp.to_string_lossy().to_string(),
                    ok: false,
                    converter: String::new(),
                    output_md_path: None,
                    brain_doc_id: None,
                    pii_tokens_count: 0,
                    secrets_redacted_count: 0,
                    char_count: 0,
                    token_estimate: 0,
                    ocr_candidate: false,
                    error: Some(format!("{e:#}")),
                });
            }
        }
    }

    Json(MdPassBatchRes {
        ok: failed == 0 || converted > 0,
        total: targets.len(),
        converted,
        failed,
        items,
    })
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_md_filename_strips_traversal_and_special_chars() {
        assert_eq!(safe_md_filename("../secret file?.pdf", false), "secret_file_.pdf.md");
        assert_eq!(safe_md_filename("contract.docx", true), "contract.docx.anon.md");
    }

    #[test]
    fn mdpass_options_respects_defaults() {
        let opts = build_mdpass_options(false, "", "", false, false, true, 5000);
        assert!(!opts.allow_network);
        assert!(!opts.enable_ocr);
        assert!(opts.recurse_zip);
    }

    #[test]
    fn mdpass_converts_and_anonymizes_via_vault() {
        let tmp = std::env::temp_dir().join(fresh_uid("mdpass_api_test"));
        let _ = fs::create_dir_all(&tmp);
        let vault = filepass_vault::VaultManager::open(tmp.join("vault")).unwrap();
        let conv = MdPass::new(build_mdpass_options(false, "", "", false, false, true, 5000))
            .convert_bytes(
                b"name,email\nAnna Kovacs,anna.kovacs@example.com\n",
                StreamInfo::from_ext("csv"),
            )
            .unwrap();
        assert_eq!(conv.converter, "csv_tsv");
        assert!(conv.markdown.contains("| Anna Kovacs |"));
        let red = vault
            .redact_for_ai(&conv.markdown, &pii::PiiRedactionPolicy::full_anonim(), Some("test_sid"))
            .unwrap();
        assert!(!red.redacted_text.contains("anna.kovacs@example.com"));
        assert!(red.pii_tokens_count >= 1);
        let _ = fs::remove_dir_all(&tmp);
    }
}
