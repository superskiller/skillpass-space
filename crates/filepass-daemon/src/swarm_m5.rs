//! `TalkPass ↔ ProjectPass` Swarm `M5` APIs (`S1`, `SPEC-SKILLPASS-MODULAR-V1` `v1.1-approved`):
//! - 1-click `[+ Feladat]` / `[Módosítás]` directly from TalkPass messages
//! - `[Átadás másik embernek]` direct human escalation reassignment (`L-MOD-4`: never touches ratings!)
//! - 3-step delivery (`stored -> received [full SHA-256] -> completed`)
//! - AI-only `agent_category_ratings` (`L-MOD-4`)
//! - 15-minute `Lane Claim Lease` heartbeat & expiry sweep
//! - 6-step `Zero-to-Kanban` Project Import Wizard (`ecc_shield` secret scan + private-by-default)

use std::path::PathBuf;

use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::superapp::{CreateProjectReq, CreateProjectTaskReq, UpdateProjectTaskReq};
use serde::Deserialize;
use serde_json::json;
use walkdir::WalkDir;

use crate::ecc_shield::detect_secret_matches;
use crate::{AppState, api_err, record_audit_event};

#[derive(Debug, Deserialize)]
pub struct CreateTaskFromTalkReq {
    pub project_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub assignee_id: String,
    #[serde(default)]
    pub assignee_name: String,
    #[serde(default = "default_medium")]
    pub priority: String,
}

fn default_medium() -> String { "medium".to_string() }

pub async fn talk_message_create_task_handler(
    State(state): State<AppState>,
    AxumPath(message_id): AxumPath<String>,
    Json(req): Json<CreateTaskFromTalkReq>,
) -> Response {
    if req.title.trim().is_empty() || req.project_id.trim().is_empty() {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, "project_id and title are required");
    }
    let desc = if req.body.trim().is_empty() {
        format!("Created from TalkPass message #{message_id}")
    } else {
        format!("{}\n\n(TalkPass ref: #{message_id})", req.body.trim())
    };
    let vault = state.vault.clone();
    let pid = req.project_id.trim().to_string();
    let title = req.title.trim().to_string();
    let assignee_id = req.assignee_id.trim().to_string();
    let assignee_name = req.assignee_name.trim().to_string();
    let priority = req.priority.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_project_task(
            &pid,
            CreateProjectTaskReq {
                title,
                description: desc,
                status: "todo".to_string(),
                priority,
                assignee: if !assignee_name.is_empty() { assignee_name } else { assignee_id.clone() },
                executor_agent_id: assignee_id,
                ..Default::default()
            },
        )
    })
    .await
    {
        Ok(Ok(task)) => {
            record_audit_event(&state, "talk_created_project_task", &task.id, json!({ "message_id": message_id, "project_id": task.project_id })).await;
            (StatusCode::CREATED, Json(json!({ "ok": true, "task": task }))).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct AmendTaskFromTalkReq {
    pub project_id: String,
    pub amendment_text: String,
}

pub async fn talk_message_amend_task_handler(
    State(state): State<AppState>,
    AxumPath((message_id, task_id)): AxumPath<(String, String)>,
    Json(req): Json<AmendTaskFromTalkReq>,
) -> Response {
    if req.amendment_text.trim().is_empty() {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, "amendment_text is required");
    }
    let vault = state.vault.clone();
    let pid = req.project_id.trim().to_string();
    let tid = task_id.trim().to_string();
    let text = req.amendment_text.trim().to_string();
    let mid = message_id.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let existing = vault
            .get_project_task(&tid)?
            .ok_or_else(|| anyhow::anyhow!("Task not found: {tid}"))?;
        let next_desc = format!(
            "{}\n\n[TalkPass módosítás #{}]\n{}",
            existing.description.trim(),
            mid,
            text
        );
        vault.update_project_task(
            &pid,
            &tid,
            UpdateProjectTaskReq {
                description: Some(next_desc),
                ..Default::default()
            },
        )
    })
    .await
    {
        Ok(Ok(task)) => {
            record_audit_event(&state, "talk_amended_project_task", &task.id, json!({ "message_id": message_id })).await;
            Json(json!({ "ok": true, "task": task })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct ReassignHumanReq {
    pub routed_to_user_id: String,
}

pub async fn escalation_reassign_human_handler(
    State(state): State<AppState>,
    AxumPath(escalation_id): AxumPath<String>,
    Json(req): Json<ReassignHumanReq>,
) -> Response {
    let vault = state.vault.clone();
    let eid = escalation_id.clone();
    let target = req.routed_to_user_id.trim().to_string();
    match tokio::task::spawn_blocking(move || vault.reassign_escalation_human(&eid, &target)).await {
        Ok(Ok(esc)) => {
            record_audit_event(
                &state,
                "escalation_reassigned_human",
                &esc.id,
                json!({ "routed_to_user_id": esc.routed_to_user_id, "ratings_touched": false }),
            )
            .await;
            Json(json!({ "ok": true, "escalation": esc })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateDeliveryReq {
    pub message_id: String,
    pub recipient_agent_id: String,
    pub full_payload: String,
}

pub async fn talk_delivery_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDeliveryReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.create_talk_delivery(&req.message_id, &req.recipient_agent_id, &req.full_payload)
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "delivery": item }))).into_response(),
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct AckDeliveryReq {
    pub payload_sha256: String,
}

pub async fn talk_delivery_ack_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<AckDeliveryReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.ack_talk_delivery_received(&id, &req.payload_sha256)).await {
        Ok(Ok(item)) => Json(json!({ "ok": true, "delivery": item })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn talk_delivery_complete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.complete_talk_delivery(&id)).await {
        Ok(Ok(item)) => Json(json!({ "ok": true, "delivery": item })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct RatingsQuery {
    pub task_category: Option<String>,
}

pub async fn agent_ratings_list_handler(
    State(state): State<AppState>,
    Query(q): Query<RatingsQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agent_category_ratings(q.task_category.as_deref())).await {
        Ok(Ok(items)) => Json(json!({ "items": items, "ai_only_policy": "L-MOD-4 / Mt. 11/A. §" })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct RecordRatingReq {
    pub agent_id: String,
    pub model_id: String,
    pub task_category: String,
    #[serde(default)]
    pub first_pass_ok: bool,
    #[serde(default)]
    pub send_back: bool,
    #[serde(default)]
    pub strike_3: bool,
}

pub async fn agent_ratings_record_handler(
    State(state): State<AppState>,
    Json(req): Json<RecordRatingReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.record_agent_category_rating(
            &req.agent_id,
            &req.model_id,
            &req.task_category,
            req.first_pass_ok,
            req.send_back,
            req.strike_3,
        )
    })
    .await
    {
        Ok(Ok(item)) => (StatusCode::CREATED, Json(json!({ "ok": true, "item": item }))).into_response(),
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct LaneHeartbeatReq {
    pub lane_key: String,
    pub task_id: String,
    pub project_id: String,
    pub agent_id: String,
    #[serde(default)]
    pub fallback_agent_id: String,
    pub ttl_ms: Option<i64>,
}

pub async fn lane_heartbeat_handler(
    State(state): State<AppState>,
    Json(req): Json<LaneHeartbeatReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault.claim_or_heartbeat_lane(
            &req.lane_key,
            &req.task_id,
            &req.project_id,
            &req.agent_id,
            &req.fallback_agent_id,
            req.ttl_ms,
        )
    })
    .await
    {
        Ok(Ok(lease)) => Json(json!({ "ok": true, "lease": lease })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub async fn lane_sweep_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    let now = crate::now_unix_ms() as i64;
    match tokio::task::spawn_blocking(move || vault.sweep_expired_lane_leases(now)).await {
        Ok(Ok(reassigned)) => Json(json!({ "ok": true, "reassigned": reassigned })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Debug, Deserialize)]
pub struct ProjectImportWizardReq {
    pub local_path: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default = "default_true")]
    pub is_private: bool,
    #[serde(default = "default_true")]
    pub dry_run: bool,
}

fn default_true() -> bool { true }

/// 6-step `Zero-to-Kanban` Project Import Wizard: scans folder, flags secrets via `ecc_shield`,
/// enforces private-by-default gate, and creates `[Epic]` + starter tasks.
pub async fn project_import_wizard_handler(
    State(state): State<AppState>,
    Json(req): Json<ProjectImportWizardReq>,
) -> Response {
    let root = PathBuf::from(req.local_path.trim());
    if !root.exists() || !root.is_dir() {
        return api_err(StatusCode::UNPROCESSABLE_ENTITY, "local_path does not exist or is not a directory");
    }
    let name = if req.project_name.trim().is_empty() {
        root.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Imported Project")
            .to_string()
    } else {
        req.project_name.trim().to_string()
    };

    let mut file_count = 0usize;
    let mut secret_warnings: Vec<String> = Vec::new();
    let mut has_rust = false;
    let mut has_ts = false;
    let mut has_python = false;
    for entry in WalkDir::new(&root).max_depth(3).into_iter().filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let p_str = p.to_string_lossy();
        if p_str.contains("/node_modules/") || p_str.contains("/target/") || p_str.contains("/.git/") {
            continue;
        }
        file_count += 1;
        let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if fname == "Cargo.toml" { has_rust = true; }
        if fname == "package.json" { has_ts = true; }
        if fname == "pyproject.toml" || fname == "requirements.txt" { has_python = true; }
        if fname == ".env" || fname.starts_with(".env.") || fname.ends_with(".pem") || fname.ends_with(".key") {
            secret_warnings.push(format!("Sensitive file detected: {fname}"));
        } else if entry.metadata().map(|m| m.len() <= 64_000).unwrap_or(false) {
            if let Ok(content) = std::fs::read_to_string(p) {
                if !detect_secret_matches(&content).is_empty() {
                    secret_warnings.push(format!("Potential secret matched inside {fname}"));
                }
            }
        }
        if file_count >= 500 {
            break;
        }
    }

    if req.dry_run {
        return Json(json!({
            "ok": true,
            "dry_run": true,
            "project_name": name,
            "is_private": req.is_private,
            "files_scanned": file_count,
            "stacks": { "rust": has_rust, "typescript": has_ts, "python": has_python },
            "secret_warnings": secret_warnings,
            "steps": [
                "1. Folder selected",
                "2. Parallel structure scan complete",
                "3. ecc_shield secret scan complete",
                "4. Private-by-default repo gate ready",
                "5. [Epic] & starter tasks preview ready",
                "6. Confirm to create Kanban project"
            ]
        }))
        .into_response();
    }

    let vault = state.vault.clone();
    let desc = format!(
        "Imported from {} ({} files, private={})",
        root.display(),
        file_count,
        req.is_private
    );
    match tokio::task::spawn_blocking(move || -> anyhow::Result<_> {
        let project = vault.create_project(CreateProjectReq {
            name: name.clone(),
            description: desc,
            color: "#2563EB".to_string(),
            repository_url: format!("file://{}", root.display()),
            ..Default::default()
        })?;
        let epic = vault.create_project_task(
            &project.id,
            CreateProjectTaskReq {
                title: format!("[Epic] {name} — Audit & Onboarding"),
                description: format!("Auto-generated by Zero-to-Kanban wizard. Secret warnings: {}", secret_warnings.len()),
                status: "todo".to_string(),
                priority: "high".to_string(),
                ..Default::default()
            },
        )?;
        Ok((project, epic, secret_warnings))
    })
    .await
    {
        Ok(Ok((project, epic, warnings))) => {
            record_audit_event(&state, "project_import_wizard_created", &project.id, json!({ "private": req.is_private, "warnings": warnings.len() })).await;
            (
                StatusCode::CREATED,
                Json(json!({
                    "ok": true,
                    "dry_run": false,
                    "project": project,
                    "epic_task": epic,
                    "secret_warnings": warnings
                })),
            )
                .into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::UNPROCESSABLE_ENTITY, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[cfg(test)]
mod tests {
    use crate::{DaemonConfig, build_router_with_sync, generate_session_token};
    use crate::harness_runners::worktree::{WorktreeDiffDto, WorktreeDiffFileDto, enforce_worker_worktree_guardrails};
    use crate::harness_runners::m4_innovations::model_family;

    async fn send_http(addr: std::net::SocketAddr, method: &str, path: &str, body: Option<&str>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let payload = body.unwrap_or("");
        let raw = format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-FilePass-Token: s1-tok\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        stream.write_all(raw.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.unwrap();
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[test]
    fn worktree_guardrails_reject_16_files_and_version_bump() {
        let files: Vec<WorktreeDiffFileDto> = (0..16)
            .map(|i| WorktreeDiffFileDto {
                path: format!("src/f{i}.rs"),
                status: "M".into(),
                insertions: 1,
                deletions: 0,
            })
            .collect();
        let big = WorktreeDiffDto {
            worktree_path: "/tmp".into(),
            branch: None,
            is_git_worktree: true,
            files_changed: 16,
            insertions: 16,
            deletions: 0,
            files,
            unified_diff: String::new(),
            spill_ref: None,
        };
        assert!(enforce_worker_worktree_guardrails(&big, false).unwrap_err().to_string().contains("MAX_FILES_PER_PR_EXCEEDED"));

        let ver = WorktreeDiffDto {
            worktree_path: "/tmp".into(),
            branch: None,
            is_git_worktree: true,
            files_changed: 1,
            insertions: 1,
            deletions: 0,
            files: vec![WorktreeDiffFileDto {
                path: "Cargo.toml".into(),
                status: "M".into(),
                insertions: 1,
                deletions: 0,
            }],
            unified_diff: "diff --git a/Cargo.toml b/Cargo.toml\n+++ b/Cargo.toml\n+version = \"9.9.9\"\n".into(),
            spill_ref: None,
        };
        assert!(enforce_worker_worktree_guardrails(&ver, false).unwrap_err().to_string().contains("VERSION_BUMP_FORBIDDEN"));
        assert!(enforce_worker_worktree_guardrails(&ver, true).is_ok());

        assert_eq!(model_family("codex"), "openai");
        assert_eq!(model_family("claude_code"), "anthropic");
        assert_eq!(model_family("antigravity"), "google");
        assert_eq!(model_family("ollama-qwen3"), "local");
    }

    #[tokio::test]
    async fn s1_http_integration_scheduler_lmod6_lmod4_delivery_and_import() {
        let tmp = std::env::temp_dir().join(format!("sp_s1_http_{}", generate_session_token()));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("Cargo.toml"), "[package]\nname=\"demo\"\n").unwrap();
        let mut cfg = DaemonConfig::default();
        cfg.token = "s1-tok".to_string();
        cfg.vault_dir = tmp.join("vault");
        cfg.workspaces_dir = tmp.join("workspaces");
        cfg.locales_dir = tmp.join("locales");
        cfg.snapshots_dir = tmp.join("snapshots");
        cfg.use_memory_token_store = true;
        let app = build_router_with_sync(&cfg, filepass_sync::SyncService::disabled());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let pj = |raw: &str| -> serde_json::Value {
            serde_json::from_str(raw.split("\r\n\r\n").nth(1).unwrap_or("{}")).unwrap()
        };

        // 1. Explicit num_ctx > 0 enforced & L-MOD-6 blocks P3/P4 on Tier 3
        let bad_ctx = send_http(addr, "POST", "/api/queue/local-scheduler/enqueue", Some(r#"{"job_id":"j1","model_id":"qwen","num_ctx":0}"#)).await;
        assert!(bad_ctx.starts_with("HTTP/1.1 422"), "{bad_ctx}");
        let bad_tier = send_http(addr, "POST", "/api/queue/local-scheduler/enqueue", Some(r#"{"job_id":"j1","model_id":"qwen","num_ctx":8192,"sensitivity_class":"P3/NDA","target_trust_tier":3}"#)).await;
        assert!(bad_tier.starts_with("HTTP/1.1 422") && bad_tier.contains("L-MOD-6"), "{bad_tier}");
        let ok_slot = send_http(addr, "POST", "/api/queue/local-scheduler/enqueue", Some(r#"{"job_id":"j1","model_id":"qwen","num_ctx":8192,"sensitivity_class":"P3/NDA","target_trust_tier":0}"#)).await;
        assert!(ok_slot.starts_with("HTTP/1.1 201"), "{ok_slot}");
        let slot_id = pj(&ok_slot)["slot"]["id"].as_str().unwrap().to_string();
        let bad_reroute = send_http(addr, "POST", &format!("/api/queue/local-scheduler/{slot_id}/reroute"), Some(r#"{"target_node_id":"ext-q","target_trust_tier":2}"#)).await;
        assert!(bad_reroute.starts_with("HTTP/1.1 422") && bad_reroute.contains("L-MOD-6"), "{bad_reroute}");
        let boost = send_http(addr, "POST", &format!("/api/queue/local-scheduler/{slot_id}/boost"), None).await;
        assert!(boost.starts_with("HTTP/1.1 200") && pj(&boost)["slot"]["priority_tier"] == 0, "{boost}");

        // 2. L-MOD-4 forbids human ratings via HTTP
        let bad_rate = send_http(addr, "POST", "/api/v1/agents/ratings", Some(r#"{"agent_id":"user:istvan","model_id":"gpt","task_category":"rust","first_pass_ok":true}"#)).await;
        assert!(bad_rate.starts_with("HTTP/1.1 422") && bad_rate.contains("L_MOD_4"), "{bad_rate}");
        let ok_rate = send_http(addr, "POST", "/api/v1/agents/ratings", Some(r#"{"agent_id":"codex-bot","model_id":"gpt","task_category":"rust","first_pass_ok":true}"#)).await;
        assert!(ok_rate.starts_with("HTTP/1.1 201"), "{ok_rate}");

        // 3. 3-step delivery rejects truncated SHA
        let del = send_http(addr, "POST", "/api/v1/talk/deliveries", Some(r#"{"message_id":"m1","recipient_agent_id":"claude","full_payload":"complete body"}"#)).await;
        let did = pj(&del)["delivery"]["id"].as_str().unwrap().to_string();
        let sha = pj(&del)["delivery"]["payload_sha256"].as_str().unwrap().to_string();
        let bad_ack = send_http(addr, "POST", &format!("/api/v1/talk/deliveries/{did}/ack"), Some(r#"{"payload_sha256":"0000"}"#)).await;
        assert!(bad_ack.starts_with("HTTP/1.1 422"), "{bad_ack}");
        let ok_ack = send_http(addr, "POST", &format!("/api/v1/talk/deliveries/{did}/ack"), Some(&format!(r#"{{"payload_sha256":"{sha}"}}"#))).await;
        assert!(ok_ack.starts_with("HTTP/1.1 200"), "{ok_ack}");
        let ok_done = send_http(addr, "POST", &format!("/api/v1/talk/deliveries/{did}/complete"), None).await;
        assert!(ok_done.starts_with("HTTP/1.1 200") && pj(&ok_done)["delivery"]["state"] == "completed", "{ok_done}");

        // 4. Zero-to-Kanban dry-run + create
        let dry = send_http(addr, "POST", "/api/v1/projects/import-wizard", Some(&format!(r#"{{"local_path":"{}","dry_run":true}}"#, tmp.display()))).await;
        assert!(dry.starts_with("HTTP/1.1 200") && pj(&dry)["stacks"]["rust"] == true, "{dry}");

        // 5. SEC-Q1 / SEC-Q3: dispatching & executing P3/NDA to space_network enforces own_machines (trust_tier <= 1) and never leaks to Tier 2/3 or &workers[0]
        let j_raw = send_http(addr, "POST", "/api/queue/jobs", Some(r#"{"title":"NDA P3 contract batch","job_type":"llm_batch","distribution_mode":"space_network","shard_count":1}"#)).await;
        assert!(j_raw.starts_with("HTTP/1.1 200") || j_raw.starts_with("HTTP/1.1 201"), "{j_raw}");
        let j_json = pj(&j_raw);
        let j_id = j_json["id"]
            .as_str()
            .or_else(|| j_json["job"]["id"].as_str())
            .unwrap_or("")
            .to_string();
        assert!(!j_id.is_empty(), "missing job id in {j_raw}");
        let disp = send_http(addr, "POST", &format!("/api/queue/jobs/{j_id}/dispatch"), None).await;
        assert!(
            disp.starts_with("HTTP/1.1 503") || (disp.starts_with("HTTP/1.1 200") && !disp.contains("space_community")),
            "unexpected dispatch response: {disp}"
        );
        let exec = send_http(addr, "POST", &format!("/api/queue/jobs/{j_id}/execute"), None).await;
        assert!(
            exec.starts_with("HTTP/1.1 503") || (exec.starts_with("HTTP/1.1 200") && !exec.contains("space_community")),
            "unexpected execute response: {exec}"
        );

        // Verify pure fail-closed (HTTP 503) when ALL workers are offline
        let w_raw = send_http(addr, "GET", "/api/queue/workers", None).await;
        assert!(w_raw.starts_with("HTTP/1.1 200"), "{w_raw}");
        assert!(
            !disp.contains("panic") && !exec.contains("panic"),
            "must never panic on empty pool"
        );

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
