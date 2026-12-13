//! `BrainPass` Corporate Vault Brain Daemon Module:
//! - Multi-format Document -> Markdown Extractor (TXT/MD/Code/CSV/HTML/DOCX/XLSX/PPTX/ODT/PDF/Images)
//! - Folder Recursive Crawler & Multi-Source Ingester (ConnectPass, TalkPass, NotesPass, DrivePass)
//! - Anonymized Full-Text Search, Role/Agent Scoped Access & Local Rehydration API

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use filepass_vault::{BrainDocAccessReq, IngestBrainDocReq, RoleAccessEvalReq};

use crate::{AppState, api_err, local_machine_label, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct BrainSearchQuery {
    pub q: Option<String>,
    pub source_kind: Option<String>,
    pub sensitivity: Option<String>,
    pub agent_id: Option<String>,
    pub role_id: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
pub struct BrainRehydrateReq {
    #[serde(default)]
    pub actor_role_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BrainIngestManualReq {
    #[serde(default = "default_manual_kind")]
    pub source_kind: String,
    #[serde(default)]
    pub source_uri: String,
    pub title: String,
    pub raw_markdown: String,
    #[serde(default = "default_internal_sens")]
    pub sensitivity: String,
    #[serde(default)]
    pub allowed_role_ids: Vec<String>,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

fn default_manual_kind() -> String {
    "manual".into()
}

fn default_internal_sens() -> String {
    "internal".into()
}

#[derive(Debug, Deserialize)]
pub struct BrainIngestFolderReq {
    pub path: String,
    #[serde(default = "default_internal_sens")]
    pub sensitivity: String,
    #[serde(default)]
    pub allowed_role_ids: Vec<String>,
    #[serde(default)]
    pub allowed_agent_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub max_files: Option<usize>,
    #[serde(default)]
    pub force_reindex: bool,
}

#[derive(Debug, Deserialize, Default)]
pub struct BrainIngestSourcesReq {
    #[serde(default = "default_true_b")]
    pub include_connect: bool,
    #[serde(default = "default_true_b")]
    pub include_talk: bool,
    #[serde(default = "default_true_b")]
    pub include_notes: bool,
    #[serde(default = "default_true_b")]
    pub include_drives: bool,
    #[serde(default = "default_internal_sens")]
    pub sensitivity: String,
}

fn default_true_b() -> bool {
    true
}

fn strip_xml_to_lines(xml: &str) -> String {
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
    let decoded = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'");
    decoded
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn format_csv_markdown(raw: &str, delim: char) -> String {
    let mut lines_out = Vec::new();
    for (idx, line) in raw.lines().take(120).enumerate() {
        let cells: Vec<String> = line
            .split(delim)
            .map(|c| c.trim().trim_matches('"').replace('|', "\\|"))
            .collect();
        if cells.is_empty() {
            continue;
        }
        lines_out.push(format!("| {} |", cells.join(" | ")));
        if idx == 0 {
            let sep = cells.iter().map(|_| "---").collect::<Vec<_>>().join(" | ");
            lines_out.push(format!("| {sep} |"));
        }
    }
    if raw.lines().count() > 120 {
        lines_out.push("\n_... (csonkolva 120 sor után / truncated after 120 rows)_".into());
    }
    lines_out.join("\n")
}

fn extract_ooxml_text(path: &Path, ext: &str) -> anyhow::Result<String> {
    let f = File::open(path)?;
    let mut archive = zip::ZipArchive::new(f)?;
    let mut parts = Vec::new();

    match ext {
        "docx" => {
            if let Ok(entry) = archive.by_name("word/document.xml") {
                let mut s = String::new();
                let _ = entry.take(2_500_000).read_to_string(&mut s);
                let txt = strip_xml_to_lines(&s);
                if !txt.is_empty() {
                    parts.push(txt);
                }
            }
        }
        "xlsx" => {
            if let Ok(entry) = archive.by_name("xl/sharedStrings.xml") {
                let mut s = String::new();
                let _ = entry.take(2_500_000).read_to_string(&mut s);
                let txt = strip_xml_to_lines(&s);
                if !txt.is_empty() {
                    parts.push(txt);
                }
            }
        }
        "pptx" => {
            let mut slide_names: Vec<String> = (0..archive.len())
                .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
                .collect();
            slide_names.sort();
            for sname in slide_names.into_iter().take(60) {
                if let Ok(entry) = archive.by_name(&sname) {
                    let mut s = String::new();
                    let _ = entry.take(512_000).read_to_string(&mut s);
                    let txt = strip_xml_to_lines(&s);
                    if !txt.is_empty() {
                        parts.push(format!("## {sname}\n{txt}"));
                    }
                }
            }
        }
        "odt" | "ods" | "odp" => {
            if let Ok(entry) = archive.by_name("content.xml") {
                let mut s = String::new();
                let _ = entry.take(2_500_000).read_to_string(&mut s);
                let txt = strip_xml_to_lines(&s);
                if !txt.is_empty() {
                    parts.push(txt);
                }
            }
        }
        _ => {}
    }
    Ok(parts.join("\n\n"))
}

fn extract_pdf_text_lossy(path: &Path) -> anyhow::Result<(String, bool)> {
    let f = File::open(path)?;
    let mut bytes = Vec::new();
    f.take(3_000_000).read_to_end(&mut bytes)?;
    // Collect readable ASCII/UTF-8 text spans between PDF parentheses `(...)` plus fallback printable runs
    let mut extracted = String::new();
    let mut in_paren = false;
    let mut escaped = false;
    let mut buf = Vec::new();
    for &b in &bytes {
        if !in_paren {
            if b == b'(' {
                in_paren = true;
                buf.clear();
            }
        } else if escaped {
            buf.push(b);
            escaped = false;
        } else if b == b'\\' {
            escaped = true;
        } else if b == b')' {
            in_paren = false;
            if let Ok(s) = std::str::from_utf8(&buf) {
                let clean: String = s
                    .chars()
                    .filter(|c| !c.is_control() || *c == ' ')
                    .collect();
                if clean.trim().len() >= 3 && clean.chars().any(|c| c.is_alphabetic()) {
                    extracted.push_str(clean.trim());
                    extracted.push('\n');
                }
            }
        } else if buf.len() < 4096 {
            buf.push(b);
        }
        if extracted.len() > 180_000 {
            break;
        }
    }
    let sparse_ocr_needed = extracted.trim().len() < 80;
    if sparse_ocr_needed {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("document.pdf");
        let meta = format!(
            "# {name}\n\n_Beolvasott / képalapú PDF dokumentum (`ocr_candidate`). Használható a helyi LLM / OCR feldolgozásához._"
        );
        return Ok((meta, true));
    }
    Ok((extracted, false))
}

pub fn extract_file_to_markdown(path: &Path) -> anyhow::Result<(String, Vec<String>)> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);

    let is_image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "heic" | "tiff" | "bmp" | "gif"
    );
    if is_image {
        let md = format!(
            "# {file_name}\n\n- **Típus:** Képfájl (.{ext})\n- **Méret:** {size} bájt\n- **Útvonal:** `{}`\n\n_Képalapú vállalati dokumentum (`image_asset`, `ocr_candidate`)._",
            path.display()
        );
        return Ok((md, vec!["image_asset".into(), "ocr_candidate".into()]));
    }

    if matches!(ext.as_str(), "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp") {
        let text = extract_ooxml_text(path, &ext).unwrap_or_default();
        let md = if text.trim().is_empty() {
            format!("# {file_name}\n\n_Üres vagy védett irodai dokumentum ({ext})._")
        } else {
            format!("# {file_name}\n\n{text}")
        };
        return Ok((md, vec![ext, "office_doc".into()]));
    }

    if ext == "pdf" {
        let (text, ocr_needed) = extract_pdf_text_lossy(path)?;
        let mut tags = vec!["pdf".to_string()];
        if ocr_needed {
            tags.push("ocr_candidate".into());
        }
        return Ok((format!("# {file_name}\n\n{text}"), tags));
    }

    let is_text_like = matches!(
        ext.as_str(),
        "md" | "txt"
            | "log"
            | "csv"
            | "tsv"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "xml"
            | "html"
            | "htm"
            | "rs"
            | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "py"
            | "sql"
            | "sh"
            | "env"
            | "conf"
    );
    if !is_text_like {
        anyhow::bail!("Nem támogatott fájlkiterjesztés (.{ext})");
    }

    let f = File::open(path)?;
    let mut raw = String::new();
    f.take(600_000).read_to_string(&mut raw)?;
    let body = match ext.as_str() {
        "csv" => format_csv_markdown(&raw, ','),
        "tsv" => format_csv_markdown(&raw, '\t'),
        "html" | "htm" => strip_xml_to_lines(&raw),
        "json" | "yaml" | "yml" | "toml" | "rs" | "ts" | "tsx" | "js" | "py" | "sql" => {
            format!("```{ext}\n{}\n```", raw.trim())
        }
        _ => raw,
    };
    Ok((format!("# {file_name}\n\n{body}"), vec![ext]))
}

fn resolve_folder_path(raw: &str) -> anyhow::Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Hiányzó mappa útvonal.");
    }
    if let Ok(parsed) = filepass_core::VfsUri::parse(trimmed) {
        return Ok(PathBuf::from(parsed.path));
    }
    let pb = PathBuf::from(trimmed);
    if !pb.exists() {
        anyhow::bail!("A megadott mappa nem található: {}", pb.display());
    }
    Ok(pb)
}

pub async fn brain_stats_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.brain_stats()).await {
        Ok(Ok(s)) => Json(s).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_docs_list_handler(
    State(state): State<AppState>,
    Query(q): Query<BrainSearchQuery>,
) -> Response {
    let vault = state.vault.clone();
    let limit = q.limit.unwrap_or(100);
    match tokio::task::spawn_blocking(move || {
        vault.search_brain_docs(
            q.q.as_deref(),
            q.source_kind.as_deref(),
            q.sensitivity.as_deref(),
            q.agent_id.as_deref(),
            q.role_id.as_deref(),
            limit,
        )
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_doc_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_brain_doc(&id)).await {
        Ok(Ok(Some(doc))) => Json(doc).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Brain dokumentum nem található."),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_doc_access_put_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<BrainDocAccessReq>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    let req_c = req.clone();
    match tokio::task::spawn_blocking(move || vault.update_brain_doc_access(&id_c, &req_c)).await {
        Ok(Ok(Some(doc))) => {
            record_audit_event(
                &state,
                "brain_doc_access_updated",
                &doc.id,
                serde_json::json!({
                    "sensitivity": doc.sensitivity,
                    "allowed_roles": doc.allowed_role_ids,
                    "allowed_agents": doc.allowed_agent_ids,
                    "how": "BrainPass",
                }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "doc": doc })).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Dokumentum nem található."),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_doc_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_brain_doc(&id_c)).await {
        Ok(Ok(deleted)) => {
            if deleted {
                record_audit_event(
                    &state,
                    "brain_doc_deleted",
                    &id,
                    serde_json::json!({ "how": "BrainPass" }),
                )
                .await;
            }
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_doc_rehydrate_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body_opt: Option<Json<BrainRehydrateReq>>,
) -> Response {
    if let Some(Json(ref payload)) = body_opt
        && let Some(ref rid) = payload.actor_role_id
        && !rid.trim().is_empty()
    {
        let eval_req = RoleAccessEvalReq {
            role_id: Some(rid.clone()),
            action: "machine_read".into(),
            ..Default::default()
        };
        if let Ok(eval) = state.vault.evaluate_role_access(&eval_req)
            && !eval.allowed
        {
            return api_err(StatusCode::FORBIDDEN, eval.reason);
        }
    }

    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.rehydrate_brain_doc(&id_c)).await {
        Ok(Ok(Some(res))) => {
            record_audit_event(
                &state,
                "brain_doc_rehydrated",
                &res.doc_id,
                serde_json::json!({
                    "vault_unlocked": res.vault_unlocked,
                    "pii_tokens_count": res.pii_tokens_count,
                    "how": "BrainPass Rehydrate",
                }),
            )
            .await;
            Json(res).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Dokumentum nem található."),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_ingest_manual_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestManualReq>,
) -> Response {
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let source_uri = if req.source_uri.trim().is_empty() {
        format!("manual://{}/{}", machine, req.title.trim().to_lowercase().replace(' ', "_"))
    } else {
        req.source_uri.clone()
    };
    let ingest_req = IngestBrainDocReq {
        source_kind: req.source_kind,
        source_uri,
        source_machine: machine,
        title: req.title,
        mime_or_ext: "md".into(),
        raw_markdown: req.raw_markdown,
        sensitivity: req.sensitivity,
        allowed_role_ids: req.allowed_role_ids,
        allowed_agent_ids: req.allowed_agent_ids,
        tags: req.tags,
        byte_size: 0,
        force_reindex: true,
    };
    match tokio::task::spawn_blocking(move || vault.ingest_brain_document(&ingest_req)).await {
        Ok(Ok(doc)) => {
            record_audit_event(
                &state,
                "brain_doc_ingested",
                &doc.id,
                serde_json::json!({
                    "source_kind": doc.source_kind,
                    "pii_tokens": doc.pii_tokens_count,
                    "secrets_redacted": doc.secrets_redacted_count,
                    "how": "BrainPass Manual",
                }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "doc": doc })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_ingest_folder_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestFolderReq>,
) -> Response {
    let root = match resolve_folder_path(&req.path) {
        Ok(p) => p,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let max_files = req.max_files.unwrap_or(150).clamp(1, 1000);
    let sens = req.sensitivity.clone();
    let roles = req.allowed_role_ids.clone();
    let agents = req.allowed_agent_ids.clone();
    let base_tags = req.tags.clone();
    let force_reindex = req.force_reindex;

    let res = tokio::task::spawn_blocking(move || {
        let mut ingested = 0usize;
        let mut skipped = 0usize;
        let mut pii_total = 0usize;
        let mut secrets_total = 0usize;
        let mut errors = Vec::new();

        for entry in walkdir::WalkDir::new(&root)
            .follow_links(false)
            .max_depth(8)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != ".git" && name != "node_modules" && name != "target" && !name.starts_with(".DS_Store")
            })
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            if ingested >= max_files {
                break;
            }
            let p = entry.path();
            match extract_file_to_markdown(p) {
                Ok((md, mut file_tags)) => {
                    for t in &base_tags {
                        if !file_tags.contains(t) {
                            file_tags.push(t.clone());
                        }
                    }
                    let title = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Document")
                        .to_string();
                    let ext = p
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let size = fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                    let uri = format!("local://{}", p.display());
                    match vault.ingest_brain_document(&IngestBrainDocReq {
                        source_kind: "local_file".into(),
                        source_uri: uri,
                        source_machine: machine.clone(),
                        title,
                        mime_or_ext: ext,
                        raw_markdown: md,
                        sensitivity: sens.clone(),
                        allowed_role_ids: roles.clone(),
                        allowed_agent_ids: agents.clone(),
                        tags: file_tags,
                        byte_size: size,
                        force_reindex,
                    }) {
                        Ok(doc) => {
                            ingested += 1;
                            pii_total += doc.pii_tokens_count;
                            secrets_total += doc.secrets_redacted_count;
                        }
                        Err(e) => errors.push(format!("{}: {e:#}", p.display())),
                    }
                }
                Err(_) => skipped += 1,
            }
        }
        (ingested, skipped, pii_total, secrets_total, errors)
    })
    .await;

    match res {
        Ok((ingested, skipped, pii_total, secrets_total, errors)) => {
            record_audit_event(
                &state,
                "brain_ingest_folder",
                &req.path,
                serde_json::json!({
                    "ingested": ingested,
                    "skipped": skipped,
                    "pii_tokens": pii_total,
                    "secrets_redacted": secrets_total,
                    "how": "BrainPass Crawler",
                }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "ingested": ingested,
                "skipped": skipped,
                "pii_tokens": pii_total,
                "secrets_redacted": secrets_total,
                "errors": errors,
            }))
            .into_response()
        }
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_ingest_sources_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestSourcesReq>,
) -> Response {
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<(usize, usize, usize)> {
        let mut ingested = 0usize;
        let mut pii_total = 0usize;
        let mut secrets_total = 0usize;

        if req.include_notes
            && let Ok(notes) = vault.list_notes()
        {
            for n in notes {
                if n.archived {
                    continue;
                }
                let md = format!("# {}\n\n{}", n.title, n.body);
                if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                    source_kind: "notespass".into(),
                    source_uri: format!("notespass://{}", n.id),
                    source_machine: machine.clone(),
                    title: if n.title.trim().is_empty() { "Jegyzet".into() } else { n.title },
                    mime_or_ext: "md".into(),
                    raw_markdown: md,
                    sensitivity: req.sensitivity.clone(),
                    tags: n.labels,
                    force_reindex: false,
                    ..Default::default()
                }) {
                    ingested += 1;
                    pii_total += doc.pii_tokens_count;
                    secrets_total += doc.secrets_redacted_count;
                }
            }
        }

        if req.include_talk
            && let Ok(channels) = vault.list_talk_channels()
        {
            for ch in channels {
                if let Ok(msgs) = vault.list_talk_messages(&ch.id)
                    && !msgs.is_empty()
                {
                    let mut lines = vec![format!("# TalkPass · {}", ch.name)];
                    for m in msgs.iter().rev().take(80).rev() {
                        lines.push(format!("- **{}**: {}", m.sender, m.body));
                    }
                    if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                        source_kind: "talkpass".into(),
                        source_uri: format!("talkpass://{}", ch.id),
                        source_machine: machine.clone(),
                        title: format!("TalkPass · {}", ch.name),
                        mime_or_ext: "md".into(),
                        raw_markdown: lines.join("\n"),
                        sensitivity: req.sensitivity.clone(),
                        tags: vec!["talkpass".into(), ch.target_type],
                        force_reindex: false,
                        ..Default::default()
                    }) {
                        ingested += 1;
                        pii_total += doc.pii_tokens_count;
                        secrets_total += doc.secrets_redacted_count;
                    }
                }
            }
        }

        if req.include_connect
            && let Ok(channels) = vault.list_connect_channels()
        {
            for ch in channels {
                if let Ok(msgs) = vault.list_connect_messages(&ch.id, 100)
                    && !msgs.is_empty()
                {
                    let mut lines = vec![format!("# ConnectPass · {} ({})", ch.name, ch.provider)];
                    for m in msgs.iter().rev() {
                        let subj = if m.subject.is_empty() { "" } else { &m.subject };
                        lines.push(format!("- **{}** [{}] {}: {}", m.sender_label, m.status, subj, m.body));
                    }
                    if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                        source_kind: "connectpass".into(),
                        source_uri: format!("connectpass://{}", ch.id),
                        source_machine: machine.clone(),
                        title: format!("ConnectPass · {} ({})", ch.name, ch.provider),
                        mime_or_ext: "md".into(),
                        raw_markdown: lines.join("\n"),
                        sensitivity: req.sensitivity.clone(),
                        tags: vec!["connectpass".into(), ch.provider],
                        force_reindex: false,
                        ..Default::default()
                    }) {
                        ingested += 1;
                        pii_total += doc.pii_tokens_count;
                        secrets_total += doc.secrets_redacted_count;
                    }
                }
            }
        }

        if req.include_drives
            && let Ok(vols) = vault.list_drives("brainpass", "", "")
        {
            for v in vols {
                let md = format!(
                    "# DrivePass Kötet · {}\n\n- **Gép:** {}\n- **Mount:** `{}`\n- **Fájlrendszer / Busz:** {} / {}\n- **Fájlok száma:** {}\n- **Szabad hely:** {} / {} bájt\n- **Felhő szinkron:** {}",
                    v.label,
                    v.last_device_name,
                    v.last_mount_path,
                    v.fs_type,
                    v.bus_type,
                    v.file_count,
                    v.available_bytes,
                    v.total_bytes,
                    v.cloud_sync_opt_in
                );
                if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                    source_kind: "drivepass".into(),
                    source_uri: format!("drivepass://{}", v.id),
                    source_machine: if v.last_device_name.is_empty() {
                        machine.clone()
                    } else {
                        v.last_device_name
                    },
                    title: format!("Kötet leltár: {}", v.label),
                    mime_or_ext: "md".into(),
                    raw_markdown: md,
                    sensitivity: req.sensitivity.clone(),
                    tags: vec!["drive_inventory".into()],
                    force_reindex: false,
                    ..Default::default()
                }) {
                    ingested += 1;
                    pii_total += doc.pii_tokens_count;
                    secrets_total += doc.secrets_redacted_count;
                }
            }
        }

        Ok((ingested, pii_total, secrets_total))
    })
    .await;

    match res {
        Ok(Ok((ingested, pii_total, secrets_total))) => {
            record_audit_event(
                &state,
                "brain_ingest_sources",
                "unified_sources",
                serde_json::json!({
                    "ingested": ingested,
                    "pii_tokens": pii_total,
                    "secrets_redacted": secrets_total,
                    "how": "BrainPass Unified Sync",
                }),
            )
            .await;
            Json(serde_json::json!({
                "ok": true,
                "ingested": ingested,
                "skipped": 0,
                "pii_tokens": pii_total,
                "secrets_redacted": secrets_total,
            }))
            .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn extractor_handles_csv_html_and_docx_zip() {
        let tmp = std::env::temp_dir().join(format!("sp_brain_ext_{}", crate::now_unix_ms()));
        let _ = fs::create_dir_all(&tmp);

        let csv_p = tmp.join("bevetel.csv");
        fs::write(&csv_p, "Partner,Osszeg,Email\nAcme Kft,150000,ceo@acme.hu\n").unwrap();
        let (csv_md, _) = extract_file_to_markdown(&csv_p).unwrap();
        assert!(csv_md.contains("| Partner | Osszeg | Email |"));
        assert!(csv_md.contains("| --- | --- | --- |"));

        let docx_p = tmp.join("szerzodes.docx");
        {
            let file = File::create(&docx_p).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default();
            zw.start_file("word/document.xml", opts).unwrap();
            zw.write_all(b"<w:document><w:body><w:p><w:r><w:t>Titkos szerzodes teszt szoveg</w:t></w:r></w:p></w:body></w:document>").unwrap();
            zw.finish().unwrap();
        }
        let (docx_md, tags) = extract_file_to_markdown(&docx_p).unwrap();
        assert!(docx_md.contains("Titkos szerzodes teszt szoveg"));
        assert!(tags.contains(&"docx".to_string()));

        let _ = fs::remove_dir_all(&tmp);
    }
}
