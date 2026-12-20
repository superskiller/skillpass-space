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

use filepass_vault::{
    BrainDocAccessReq, BrainWatchRuleDto, IngestBrainDocReq, RoleAccessEvalReq,
    UpsertBrainWatchRuleReq, VaultManager,
};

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
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub paths: Vec<String>,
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
    #[serde(default = "default_true_b")]
    pub include_cloud: bool,
    #[serde(default = "default_internal_sens")]
    pub sensitivity: String,
}

#[derive(Debug, Deserialize)]
pub struct BrainIngestQueueReq {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default = "default_queue_dist")]
    pub distribution_mode: String,
    #[serde(default)]
    pub title: String,
    #[serde(default = "default_internal_sens")]
    pub sensitivity: String,
    #[serde(default)]
    pub max_files: Option<usize>,
    #[serde(default)]
    pub execute_now: bool,
}

fn default_queue_dist() -> String {
    "own_machines".into()
}

#[derive(Debug, Deserialize, Default)]
pub struct BrainEnrichReq {
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub actor_role_id: Option<String>,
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

fn run_paths_ingest_blocking(
    vault: &VaultManager,
    machine: &str,
    roots: &[PathBuf],
    sens: &str,
    roles: &[String],
    agents: &[String],
    base_tags: &[String],
    max_files: usize,
    force_reindex: bool,
) -> (usize, usize, usize, usize, Vec<String>) {
    let mut ingested = 0usize;
    let mut skipped = 0usize;
    let mut pii_total = 0usize;
    let mut secrets_total = 0usize;
    let mut errors = Vec::new();
    let mut seen_files = std::collections::HashSet::<PathBuf>::new();

    for root in roots {
        if ingested >= max_files {
            break;
        }
        let entries: Vec<PathBuf> = if root.is_file() {
            vec![root.clone()]
        } else {
            walkdir::WalkDir::new(root)
                .follow_links(false)
                .max_depth(8)
                .into_iter()
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    name != ".git"
                        && name != "node_modules"
                        && name != "target"
                        && !name.starts_with(".DS_Store")
                })
                .flatten()
                .filter(|e| e.file_type().is_file())
                .map(|e| e.into_path())
                .collect()
        };

        for p in entries {
            if ingested >= max_files {
                break;
            }
            if !seen_files.insert(p.clone()) {
                continue;
            }
            match extract_file_to_markdown(&p) {
                Ok((md, mut file_tags)) => {
                    for t in base_tags {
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
                    let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    let uri = format!("local://{}", p.display());
                    match vault.ingest_brain_document(&IngestBrainDocReq {
                        source_kind: "local_file".into(),
                        source_uri: uri,
                        source_machine: machine.to_string(),
                        title,
                        mime_or_ext: ext,
                        raw_markdown: md,
                        sensitivity: sens.to_string(),
                        allowed_role_ids: roles.to_vec(),
                        allowed_agent_ids: agents.to_vec(),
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
    }
    (ingested, skipped, pii_total, secrets_total, errors)
}

fn run_folder_ingest_blocking(
    vault: &VaultManager,
    machine: &str,
    root: &Path,
    sens: &str,
    roles: &[String],
    agents: &[String],
    base_tags: &[String],
    max_files: usize,
    force_reindex: bool,
) -> (usize, usize, usize, usize, Vec<String>) {
    run_paths_ingest_blocking(
        vault,
        machine,
        &[root.to_path_buf()],
        sens,
        roles,
        agents,
        base_tags,
        max_files,
        force_reindex,
    )
}

fn resolve_multi_roots(primary: &str, extra: &[String]) -> anyhow::Result<Vec<PathBuf>> {
    let mut roots = Vec::new();
    for raw in extra {
        if let Ok(p) = resolve_folder_path(raw)
            && !roots.contains(&p)
        {
            roots.push(p);
        }
    }
    if !primary.trim().is_empty()
        && let Ok(p) = resolve_folder_path(primary)
        && !roots.contains(&p)
    {
        roots.push(p);
    }
    if roots.is_empty() {
        return resolve_folder_path(primary).map(|p| vec![p]);
    }
    Ok(roots)
}

pub async fn brain_ingest_folder_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestFolderReq>,
) -> Response {
    let roots = match resolve_multi_roots(&req.path, &req.paths) {
        Ok(r) => r,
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
        run_paths_ingest_blocking(
            &vault,
            &machine,
            &roots,
            &sens,
            &roles,
            &agents,
            &base_tags,
            max_files,
            force_reindex,
        )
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

fn run_sources_ingest_blocking(
    vault: &VaultManager,
    machine: &str,
    req: &BrainIngestSourcesReq,
) -> (usize, usize, usize) {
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
                source_machine: machine.to_string(),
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
                    source_machine: machine.to_string(),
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
                    source_machine: machine.to_string(),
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
                    machine.to_string()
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

    if req.include_cloud
        && let Ok(conns) = vault.list_cloud_connections()
    {
        for conn in conns {
            let mut md = format!(
                "# CloudPass · {} ({})\n\n- **Host / Bucket:** {} / {}\n- **Sync Mód:** {} · **Mount:** `{}`\n- **Állapot:** {}",
                conn.name,
                conn.provider,
                conn.host,
                conn.bucket,
                conn.sync_mode,
                conn.mount_local_dir,
                conn.status
            );
            let mut cloud_files = Vec::new();
            if !conn.mount_local_dir.trim().is_empty() {
                let mdir = PathBuf::from(conn.mount_local_dir.trim());
                if mdir.is_dir() {
                    for entry in walkdir::WalkDir::new(&mdir)
                        .max_depth(3)
                        .into_iter()
                        .filter_map(|e| e.ok())
                    {
                        let fp = entry.path();
                        if fp.is_file() {
                            if let Some(name) = fp.file_name().and_then(|n| n.to_str()) {
                                cloud_files.push(format!("- `{name}`"));
                            }
                            if cloud_files.len() <= 25
                                && let Ok((f_md, mut f_tags)) = extract_file_to_markdown(fp)
                            {
                                let f_name = fp
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .unwrap_or("cloud-file")
                                    .to_string();
                                let f_ext = fp
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .unwrap_or("bin")
                                    .to_ascii_lowercase();
                                f_tags.push("cloudpass".into());
                                f_tags.push(conn.provider.clone());
                                let rel = fp
                                    .strip_prefix(&mdir)
                                    .unwrap_or(fp)
                                    .to_string_lossy()
                                    .replace('\\', "/");
                                let byte_size = fs::metadata(fp).map(|m| m.len()).unwrap_or(0);
                                if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                                    source_kind: "cloudpass".into(),
                                    source_uri: format!("cloudpass://{}/{}", conn.id, rel),
                                    source_machine: machine.to_string(),
                                    title: format!("{} · {}", conn.name, f_name),
                                    mime_or_ext: f_ext,
                                    raw_markdown: f_md,
                                    sensitivity: req.sensitivity.clone(),
                                    tags: f_tags,
                                    byte_size,
                                    force_reindex: false,
                                    ..Default::default()
                                }) {
                                    ingested += 1;
                                    pii_total += doc.pii_tokens_count;
                                    secrets_total += doc.secrets_redacted_count;
                                }
                            }
                        }
                        if cloud_files.len() >= 40 {
                            break;
                        }
                    }
                }
            }
            if !cloud_files.is_empty() {
                md.push_str("\n\n## Lokális szinkronizált fájlok\n");
                md.push_str(&cloud_files.join("\n"));
            }
            if let Ok(doc) = vault.ingest_brain_document(&IngestBrainDocReq {
                source_kind: "cloudpass".into(),
                source_uri: format!("cloudpass://{}", conn.id),
                source_machine: machine.to_string(),
                title: format!("CloudPass: {} ({})", conn.name, conn.provider),
                mime_or_ext: "md".into(),
                raw_markdown: md,
                sensitivity: req.sensitivity.clone(),
                tags: vec!["cloudpass".into(), conn.provider.clone()],
                force_reindex: false,
                ..Default::default()
            }) {
                ingested += 1;
                pii_total += doc.pii_tokens_count;
                secrets_total += doc.secrets_redacted_count;
            }
        }
    }

    (ingested, pii_total, secrets_total)
}

pub async fn brain_ingest_sources_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestSourcesReq>,
) -> Response {
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let res = tokio::task::spawn_blocking(move || run_sources_ingest_blocking(&vault, &machine, &req))
        .await;

    match res {
        Ok((ingested, pii_total, secrets_total)) => {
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
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_ingest_queue_handler(
    State(state): State<AppState>,
    Json(req): Json<BrainIngestQueueReq>,
) -> Response {
    let roots = match resolve_multi_roots(&req.path, &req.paths) {
        Ok(r) => r,
        Err(e) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    };
    let max_files = req.max_files.unwrap_or(24).clamp(1, 32);
    let mut shard_inputs = Vec::new();
    for dir in &roots {
        if shard_inputs.len() >= max_files {
            break;
        }
        if dir.is_file() {
            if extract_file_to_markdown(dir).is_ok() {
                let norm = dir.to_string_lossy().replace('\\', "/");
                let uri = format!("local://{norm}");
                if !shard_inputs.contains(&uri) {
                    shard_inputs.push(uri);
                }
            }
            continue;
        }
        for entry in walkdir::WalkDir::new(dir)
            .follow_links(false)
            .max_depth(4)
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
            let fp = entry.path();
            if extract_file_to_markdown(fp).is_ok() {
                let norm = fp.to_string_lossy().replace('\\', "/");
                let uri = format!("local://{norm}");
                if !shard_inputs.contains(&uri) {
                    shard_inputs.push(uri);
                }
                if shard_inputs.len() >= max_files {
                    break;
                }
            }
        }
    }
    if shard_inputs.is_empty() {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Nem található indexelhető fájl a megadott helyen.".to_string(),
        );
    }

    let file_count = shard_inputs.len();
    let first_dir = &roots[0];
    let title = if req.title.trim().is_empty() {
        format!(
            "BrainPass PII & Markdown Index ({})",
            first_dir
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Folder")
        )
    } else {
        req.title.trim().to_string()
    };
    let dist = if req.distribution_mode == "space_network" {
        "space_network".to_string()
    } else {
        "own_machines".to_string()
    };

    let vault = state.vault.clone();
    let src_uri = req.path.trim().to_string();
    let job_res = tokio::task::spawn_blocking(move || {
        vault.create_queue_job(filepass_vault::CreateQueueJobReq {
            title,
            job_type: "markdown_pii_anonymize".into(),
            distribution_mode: dist,
            encryption_scheme: "mlkem768_x25519_blake3_chacha20".into(),
            zero_knowledge_blind: true,
            source_folder_uri: src_uri,
            output_folder_uri: "brainpass://indexed".into(),
            model_id: "brainpass-pii-md-v1".into(),
            shard_count: file_count as u32,
            shard_inputs,
            reward_per_shard: 1.5,
        })
    })
    .await;

    let job = match job_res {
        Ok(Ok(j)) => j,
        Ok(Err(e)) => return api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };

    record_audit_event(
        &state,
        "brain_ingest_queue_created",
        &job.id,
        serde_json::json!({
            "file_count": file_count,
            "distribution_mode": job.distribution_mode,
            "sensitivity": req.sensitivity,
            "how": "BrainPass -> QueuePass",
        }),
    )
    .await;

    if req.execute_now {
        return crate::suite::queue_jobs_execute_handler(State(state), AxumPath(job.id)).await;
    }

    Json(serde_json::json!({
        "ok": true,
        "job": job,
        "file_count": file_count,
    }))
    .into_response()
}

pub(crate) fn build_deterministic_offline_summary(doc: &filepass_vault::BrainDocDto) -> String {
    let body = doc
        .markdown_anonymized
        .split("## AI Összefoglaló (Zero-Cloud)")
        .next()
        .unwrap_or(&doc.markdown_anonymized);
    let headings: Vec<String> = body
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with('#'))
        .take(5)
        .map(|l| l.trim_start_matches('#').trim().to_string())
        .collect();
    let highlights: Vec<String> = body
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("|-"))
        .take(4)
        .map(|l| format!("- {}", l.chars().take(160).collect::<String>()))
        .collect();
    let line_count = body.lines().count();
    let word_count = body.split_whitespace().count();
    let mut parts = vec![format!(
        "- **Forrás:** `{}` ({}) · **Titkosság:** `{}` · **Terjedelem:** {} sor / {} szó · **Védett PII kulcspár:** {} db",
        doc.source_kind,
        doc.mime_or_ext,
        doc.sensitivity,
        line_count,
        word_count,
        doc.pii_tokens_count
    )];
    if !headings.is_empty() {
        parts.push(format!("- **Fő fejezetek:** {}", headings.join(" · ")));
    }
    if !highlights.is_empty() {
        parts.push(highlights.join("\n"));
    }
    parts.join("\n")
}

async fn try_local_ollama_summary(anonymized_md: &str, model: &str) -> Option<String> {
    if std::env::var("SKILLPASS_DISABLE_LOCAL_OLLAMA").ok().as_deref() == Some("1") {
        return None;
    }
    let chosen_model = if model.trim().is_empty() {
        "qwen2.5:3b"
    } else {
        model.trim()
    };
    let excerpt: String = anonymized_md.chars().take(4500).collect();
    let prompt = format!(
        "Készíts 3-5 rövid magyar/angol pontból álló vezetői összefoglalót az alábbi ANONIMIZÁLT dokumentumról. A [[SP:...]] tokeneket hagyd érintetlenül:\n\n{excerpt}"
    );
    let client = filepass_auth::net::build_http_client(
        Some("SkillPass-BrainPass-LocalAI"),
        std::time::Duration::from_secs(4),
    );
    let payload = serde_json::to_vec(&serde_json::json!({
        "model": chosen_model,
        "prompt": prompt,
        "stream": false,
    }))
    .ok()?;
    let resp = client
        .post("http://127.0.0.1:11434/api/generate")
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
    let txt = val.get("response").and_then(|v| v.as_str())?.trim();
    if txt.is_empty() {
        None
    } else {
        Some(txt.to_string())
    }
}

pub async fn brain_doc_enrich_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Option<Json<BrainEnrichReq>>,
) -> Response {
    let req = body.map(|b| b.0).unwrap_or_default();
    let vault = state.vault.clone();
    let id_clone = id.clone();
    let role_opt = req.actor_role_id.clone();

    let lookup = tokio::task::spawn_blocking(move || -> anyhow::Result<(bool, String, Option<filepass_vault::BrainDocDto>)> {
        if let Some(ref rid) = role_opt
            && !rid.trim().is_empty()
        {
            let eval = vault.evaluate_role_access(&RoleAccessEvalReq {
                role_id: Some(rid.clone()),
                action: "ai_infer".into(),
                ..Default::default()
            })?;
            if !eval.allowed {
                return Ok((false, eval.reason, None));
            }
        }
        let doc = vault.get_brain_doc(&id_clone)?;
        Ok((true, String::new(), doc))
    })
    .await;

    let doc = match lookup {
        Ok(Ok((false, reason, _))) => return api_err(StatusCode::FORBIDDEN, reason),
        Ok(Ok((true, _, Some(d)))) => d,
        Ok(Ok((_, _, None))) | Ok(Err(_)) => return api_err(StatusCode::NOT_FOUND, "Dokumentum nem található."),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };

    let (summary, engine) = if let Some(ai_sum) = try_local_ollama_summary(&doc.markdown_anonymized, &req.model).await {
        (ai_sum, "local_ollama".to_string())
    } else {
        (build_deterministic_offline_summary(&doc), "offline_extractive".to_string())
    };

    let base_md = doc
        .markdown_anonymized
        .split("\n\n---\n## AI Összefoglaló (Zero-Cloud)")
        .next()
        .unwrap_or(&doc.markdown_anonymized)
        .to_string();
    let updated_md = format!("{base_md}\n\n---\n## AI Összefoglaló (Zero-Cloud)\n_Motor: {engine}_\n\n{summary}");

    let mut new_tags = doc.tags.clone();
    if !new_tags.iter().any(|t| t == "ai_summary") {
        new_tags.push("ai_summary".into());
    }

    let vault_save = state.vault.clone();
    let doc_save_req = IngestBrainDocReq {
        source_kind: doc.source_kind.clone(),
        source_uri: doc.source_uri.clone(),
        source_machine: doc.source_machine.clone(),
        title: doc.title.clone(),
        mime_or_ext: doc.mime_or_ext.clone(),
        raw_markdown: updated_md,
        sensitivity: doc.sensitivity.clone(),
        allowed_role_ids: doc.allowed_role_ids.clone(),
        allowed_agent_ids: doc.allowed_agent_ids.clone(),
        tags: new_tags,
        byte_size: doc.byte_size,
        force_reindex: true,
    };
    let updated_doc = match tokio::task::spawn_blocking(move || vault_save.ingest_brain_document(&doc_save_req)).await {
        Ok(Ok(d)) => d,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };

    record_audit_event(
        &state,
        "brain_doc_ai_enriched",
        &updated_doc.id,
        serde_json::json!({
            "engine": engine,
            "pii_tokens_count": updated_doc.pii_tokens_count,
            "how": "BrainPass Zero-Cloud AI Enrich",
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "doc": updated_doc,
        "summary": summary,
        "engine": engine,
    }))
    .into_response()
}

pub async fn execute_brain_watch_rule(
    state: &AppState,
    rule: &BrainWatchRuleDto,
) -> anyhow::Result<(usize, String)> {
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let rule_c = rule.clone();

    let (ingested, status) = tokio::task::spawn_blocking(move || -> (usize, String) {
        let mut count = 0usize;
        let status_str = match rule_c.source_kind.as_str() {
            "unified_sources" => {
                let req = BrainIngestSourcesReq {
                    include_connect: true,
                    include_talk: true,
                    include_notes: true,
                    include_drives: true,
                    include_cloud: true,
                    sensitivity: rule_c.sensitivity.clone(),
                };
                let (ing, _, _) = run_sources_ingest_blocking(&vault, &machine, &req);
                count = ing;
                "ok".to_string()
            }
            "cloud_mount" => {
                let req = BrainIngestSourcesReq {
                    include_connect: false,
                    include_talk: false,
                    include_notes: false,
                    include_drives: false,
                    include_cloud: true,
                    sensitivity: rule_c.sensitivity.clone(),
                };
                let (ing, _, _) = run_sources_ingest_blocking(&vault, &machine, &req);
                count = ing;
                "ok".to_string()
            }
            _ => match resolve_folder_path(&rule_c.target_path) {
                Ok(root) => {
                    let (ing, _, _, _, errs) = run_folder_ingest_blocking(
                        &vault,
                        &machine,
                        &root,
                        &rule_c.sensitivity,
                        &rule_c.allowed_role_ids,
                        &rule_c.allowed_agent_ids,
                        &["scheduled_crawler".to_string()],
                        100,
                        false,
                    );
                    count = ing;
                    if errs.is_empty() {
                        "ok".to_string()
                    } else {
                        "partial_error".to_string()
                    }
                }
                Err(e) => format!("error: {e}"),
            },
        };

        if rule_c.auto_enrich
            && let Ok(latest) = vault.search_brain_docs(None, None, None, None, None, 5)
        {
            for d in latest {
                if !d.tags.iter().any(|t| t == "ai_summary") {
                    let summary = build_deterministic_offline_summary(&d);
                    let updated_md = format!(
                        "{}\n\n---\n## AI Összefoglaló (Zero-Cloud)\n_Motor: offline_extractive_\n\n{}",
                        d.markdown_anonymized, summary
                    );
                    let mut tags = d.tags.clone();
                    tags.push("ai_summary".into());
                    let _ = vault.ingest_brain_document(&IngestBrainDocReq {
                        source_kind: d.source_kind,
                        source_uri: d.source_uri,
                        source_machine: d.source_machine,
                        title: d.title,
                        mime_or_ext: d.mime_or_ext,
                        raw_markdown: updated_md,
                        sensitivity: d.sensitivity,
                        allowed_role_ids: d.allowed_role_ids,
                        allowed_agent_ids: d.allowed_agent_ids,
                        tags,
                        byte_size: d.byte_size,
                        force_reindex: true,
                    });
                }
            }
        }

        let _ = vault.mark_brain_watch_run(&rule_c.id, count, &status_str);
        (count, status_str)
    })
    .await?;

    record_audit_event(
        state,
        "brain_watcher_executed",
        &rule.id,
        serde_json::json!({
            "name": rule.name,
            "source_kind": rule.source_kind,
            "ingested": ingested,
            "status": status,
            "how": "BrainPass Scheduled Crawler",
        }),
    )
    .await;

    Ok((ingested, status))
}

pub fn spawn_brain_crawler_loop(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // Consume initial immediate tick so daemon startup remains instantaneous.
        ticker.tick().await;
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    let vault = state.vault.clone();
                    let now_ms = crate::now_unix_ms();
                    if let Ok(Ok(due)) = tokio::task::spawn_blocking(move || vault.due_brain_watch_rules(now_ms)).await {
                        for rule in due {
                            let _ = execute_brain_watch_rule(&state, &rule).await;
                        }
                    }
                }
            }
        }
    });
}

pub async fn brain_watchers_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_brain_watch_rules()).await {
        Ok(Ok(rules)) => Json(rules).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_watchers_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertBrainWatchRuleReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_brain_watch_rule(&req)).await {
        Ok(Ok(rule)) => {
            record_audit_event(
                &state,
                "brain_watcher_saved",
                &rule.id,
                serde_json::json!({ "name": rule.name, "interval_minutes": rule.interval_minutes }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "rule": rule })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_watchers_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertBrainWatchRuleReq>,
) -> Response {
    req.id = Some(id);
    brain_watchers_upsert_handler(State(state), Json(req)).await
}

pub async fn brain_watchers_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_brain_watch_rule(&id_c)).await {
        Ok(Ok(deleted)) => {
            record_audit_event(&state, "brain_watcher_deleted", &id, serde_json::json!({ "deleted": deleted })).await;
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn brain_watchers_run_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    let rule = match tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>(vault.list_brain_watch_rules()?.into_iter().find(|r| r.id == id_c))
    })
    .await
    {
        Ok(Ok(Some(r))) => r,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Ütemezési szabály nem található."),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    };
    match execute_brain_watch_rule(&state, &rule).await {
        Ok((ingested, status)) => Json(serde_json::json!({
            "ok": status != "error",
            "ingested": ingested,
            "status": status,
        }))
        .into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub(crate) fn build_compliance_report_payload(
    machine: &str,
    network_mode: &str,
    stats: &filepass_vault::BrainStatsDto,
    watchers_count: usize,
    enclaves_count: usize,
    roles_count: usize,
    channels_count: usize,
    safety: &filepass_vault::AssetSafetyReportDto,
    audit: &filepass_vault::AuditChainVerifyDto,
) -> serde_json::Value {
    let generated_at_ms = crate::now_unix_ms();
    let markdown_report = format!(
        "# SkillPass Space · EU GDPR & Vállalati Adatvagyon Audit Riport\n\
        \n\
        - **Gép:** {machine}\n\
        - **Hálózati Szuverenitási Mód:** `{network_mode}`\n\
        - **Generálva (UNIX ms):** `{generated_at_ms}`\n\
        \n\
        ## 1. Kriptográfiai Integritás & Tamper-Evident Audit Lánc\n\
        - **Audit lánc állapota:** {}\n\
        - **Audit bejegyzések száma:** {} (`{}`)\n\
        - **Post-Quantum védelem:** `NIST FIPS 203 ML-KEM-768 + X25519 + ChaCha20-Poly1305` · Konfigurált TEE enklávék (attestációhoz kötve): {}\n\
        \n\
        ## 2. BrainPass Vállalati Adatvagyon & PII Védelem\n\
        - **Indexelt dokumentumok:** {} db ({} bájt)\n\
        - **Tokenizált PII kulcspárok (visszafejthető zárt Vaultból):** {} db\n\
        - **Végleg eltávolított titkok (API kulcsok / jelszavak):** {} db\n\
        - **Ütemezett háttér-crawler szabályok:** {} db\n\
        - **RolePass szerepkörök / ConnectPass csatornák:** {} szerepkör · {} csatorna\n\
        \n\
        ## 3. 3-2-1 Vállalati Adatbiztonsági Mérés\n\
        - **Összes leltározott fájl:** {} db (Red: {} · Yellow: {} · Green 3-2-1 védett: {})\n\
        - **Csatlakoztatott kötetek / Független médiák:** {} kötet · {} adathordozó\n",
        if audit.valid { "HITELESÍTETT (Ép BLAKE3 lánc)" } else { "FIGYELMEZTETÉS (Lánctörés észlelve)" },
        audit.total_entries,
        audit.head_hash,
        enclaves_count,
        stats.total_docs,
        stats.total_bytes,
        stats.total_pii_tokens,
        stats.total_secrets_redacted,
        watchers_count,
        roles_count,
        channels_count,
        safety.total_files,
        safety.red_files,
        safety.yellow_files,
        safety.green_files,
        safety.total_volumes,
        safety.distinct_media_count,
    );
    let report_blake3 = blake3::hash(markdown_report.as_bytes()).to_hex().to_string();
    serde_json::json!({
        "generated_at_ms": generated_at_ms,
        "machine": machine,
        "network_mode": network_mode,
        "vault_unlocked": stats.vault_unlocked,
        "audit_chain_valid": audit.valid,
        "audit_total_entries": audit.total_entries,
        "audit_head_hash": audit.head_hash,
        "total_docs": stats.total_docs,
        "total_bytes": stats.total_bytes,
        "total_pii_tokens": stats.total_pii_tokens,
        "total_secrets_redacted": stats.total_secrets_redacted,
        "watchers_count": watchers_count,
        "enclaves_count": enclaves_count,
        "roles_count": roles_count,
        "channels_count": channels_count,
        "safety_total_files": safety.total_files,
        "safety_red_files": safety.red_files,
        "safety_yellow_files": safety.yellow_files,
        "safety_green_files": safety.green_files,
        "report_blake3": report_blake3,
        "markdown_report": markdown_report,
    })
}

pub async fn brain_compliance_report_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    let machine = local_machine_label();
    let profile = filepass_sync::load_network_sovereignty_profile(&crate::updater_base_dir(&state));
    let mode_str = format!("{:?}", profile.mode);

    match tokio::task::spawn_blocking(move || -> anyhow::Result<serde_json::Value> {
        let stats = vault.brain_stats()?;
        let watchers = vault.list_brain_watch_rules().unwrap_or_default();
        let enclaves = vault.list_confidential_enclaves().unwrap_or_default();
        let roles = vault.list_roles().unwrap_or_default();
        let channels = vault.list_connect_channels().unwrap_or_default();
        let safety = vault.asset_safety_report(Some("all"), 200)?;
        let audit = vault.verify_audit_chain()?;
        Ok(build_compliance_report_payload(
            &machine,
            &mode_str,
            &stats,
            watchers.len(),
            enclaves.len(),
            roles.len(),
            channels.len(),
            &safety,
            &audit,
        ))
    })
    .await
    {
        Ok(Ok(val)) => Json(val).into_response(),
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

    #[test]
    fn offline_enrichment_preserves_pii_tokens() {
        let sample = filepass_vault::BrainDocDto {
            id: "bdoc_test_1".into(),
            source_kind: "contract".into(),
            source_uri: "manual://test".into(),
            source_machine: "MacBook-Pro".into(),
            title: "NDA".into(),
            mime_or_ext: "md".into(),
            content_blake3: "deadbeef".into(),
            markdown_anonymized: "# Titoktartási Megállapodás\nKapcsolattartó: [[SP:EMAIL:ABCDEF12]]\nÖsszeg: 150000 EUR".into(),
            pii_session_id: "bp_1".into(),
            pii_tokens_count: 1,
            secrets_redacted_count: 0,
            sensitivity: "confidential".into(),
            allowed_role_ids: vec![],
            allowed_agent_ids: vec![],
            tags: vec![],
            byte_size: 128,
            indexed_at_ms: 1,
            updated_at_ms: 1,
        };
        let summary = build_deterministic_offline_summary(&sample);
        assert!(summary.contains("[[SP:EMAIL:ABCDEF12]]"));
        assert!(summary.contains("Fő fejezetek"));
        assert!(summary.contains("1 db"));
    }

    #[test]
    fn compliance_report_contains_gdpr_and_321_metrics() {
        let stats = filepass_vault::BrainStatsDto {
            total_docs: 12,
            total_bytes: 4096,
            total_pii_tokens: 9,
            total_secrets_redacted: 3,
            vault_unlocked: true,
            ..Default::default()
        };
        let safety = filepass_vault::AssetSafetyReportDto {
            total_files: 20,
            total_hashed_files: 20,
            unhashed_files: 0,
            unique_content_hashes: 15,
            red_files: 2,
            yellow_files: 3,
            green_files: 15,
            red_bytes: 200,
            yellow_bytes: 300,
            green_bytes: 3596,
            total_volumes: 3,
            distinct_media_count: 2,
            offsite_or_cloud_volumes: 1,
            distinct_hosts: 2,
            rule_3_copies_pct: 75.0,
            rule_2_media_ok: true,
            rule_1_offsite_ok: true,
            overall_score: 85,
            filter: "all".into(),
            items: Vec::new(),
        };
        let audit = filepass_vault::AuditChainVerifyDto {
            valid: true,
            total_entries: 42,
            broken_at_seq: None,
            head_hash: "blake3head001".into(),
            detail: "OK".into(),
        };
        let payload = build_compliance_report_payload(
            "MacBook-Pro",
            "LocalOnly",
            &stats,
            2,
            1,
            4,
            3,
            &safety,
            &audit,
        );
        let md = payload["markdown_report"].as_str().unwrap();
        assert!(md.contains("EU GDPR"));
        assert!(md.contains("Green 3-2-1 védett: 15"));
        assert_eq!(payload["audit_chain_valid"], true);
        assert_eq!(payload["report_blake3"].as_str().unwrap().len(), 64);
    }
}
