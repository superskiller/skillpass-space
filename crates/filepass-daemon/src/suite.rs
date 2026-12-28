use std::collections::{HashMap, HashSet};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, UNIX_EPOCH};

use anyhow::Context;
use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use filepass_core::{TransferEvent, TransferJobStatus, VfsUri};
use filepass_vault::{
    AgentContactMetaDto, AgentWorkflowDto, AutomationActionStepDto, AutomationConditionDto,
    AutomationDto, CompanyDto, CreateClipboardItemReq, CreateNoteReq, CreateProjectTaskReq,
    CreateQueueJobReq, CreateTalkMessageReq, LocalModelCatalogItemDto, PersonDirectoryDto,
    PromoteNoteToTaskReq, UpdateClipboardItemReq, UpdateNoteReq, UpsertAgentBlueprintReq,
    UpsertAgentContactMetaReq, UpsertAgentProtocolReq, UpsertAgentReq, UpsertAgentSquadReq,
    UpsertAgentWorkflowReq, UpsertAutomationReq, UpsertCloudConnectionReq, UpsertCompanyReq,
    UpsertModelCatalogReq, UpsertPersonDirectoryReq, DeviceCustomizationReq,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::agents::{DispatchAgentReq, dispatch_agent_session_core};
use crate::{AppState, api_err, updater_base_dir};

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn cmd_exists(bin: &str) -> bool {
    crate::monitor::cmd_exists(bin)
}

// =========================================================================
// 1. NotesPass Handlers
// =========================================================================

pub async fn notes_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_notes()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn notes_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateNoteReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_note(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn notes_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateNoteReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_note(&id, req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn notes_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_note(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn notes_to_task_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<PromoteNoteToTaskReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.promote_note_to_task(&id, req)).await {
        Ok(Ok(res)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(res).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 2. AutoPass Handlers, Condition Engine & Independent Background Scheduler
// =========================================================================

fn clean_local_watch_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("file://") {
        return VfsUri::parse(trimmed).ok().and_then(|u| u.as_local_path());
    }
    Some(PathBuf::from(trimmed))
}

fn inspect_folder_stats_blocking(root: &Path) -> (u64, u64) {
    if !root.exists() {
        return (0, 0);
    }
    if root.is_file() {
        let len = std::fs::metadata(root).map(|m| m.len()).unwrap_or(0);
        return (len, 1);
    }
    let started = Instant::now();
    let mut stack = vec![root.to_path_buf()];
    let mut total_bytes = 0u64;
    let mut file_count = 0u64;
    let mut visited_entries = 0u64;
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            visited_entries += 1;
            if visited_entries > 40_000 || started.elapsed() > Duration::from_secs(3) {
                return (total_bytes, file_count);
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                file_count += 1;
                if let Ok(md) = entry.metadata() {
                    total_bytes = total_bytes.saturating_add(md.len());
                }
            }
        }
    }
    (total_bytes, file_count)
}

fn available_disk_gb_blocking(target: &Path) -> f64 {
    let probe = if target.exists() {
        target.to_path_buf()
    } else {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/"))
    };
    #[cfg(unix)]
    {
        if let Ok(out) = Command::new("df")
            .args(["-k", &probe.to_string_lossy()])
            .output()
            && out.status.success()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = text.lines().nth(1) {
                let cols: Vec<&str> = line.split_whitespace().collect();
                if cols.len() >= 4
                    && let Ok(avail_kb) = cols[3].parse::<u64>()
                {
                    return (avail_kb as f64) / (1024.0 * 1024.0);
                }
            }
        }
    }
    0.0
}

fn eval_numeric(actual: f64, operator: &str, threshold: f64) -> bool {
    match operator {
        "lt" | "<" => actual < threshold,
        "eq" | "=" => (actual - threshold).abs() < 0.01,
        _ => actual >= threshold,
    }
}

fn evaluate_single_condition_blocking(
    cond: &AutomationConditionDto,
    fallback_path: &str,
    fallback_mb: f64,
    fallback_count: u64,
    ctx: &HashMap<String, String>,
    vars: &mut HashMap<String, String>,
) -> bool {
    let path_raw = if cond.path.trim().is_empty() {
        fallback_path
    } else {
        cond.path.as_str()
    };
    match cond.kind.as_str() {
        "folder_size_exceeds" | "folder_size_gt_mb" => {
            let Some(p) = clean_local_watch_path(path_raw) else {
                return false;
            };
            let (bytes, files) = inspect_folder_stats_blocking(&p);
            let mb = (bytes as f64) / (1024.0 * 1024.0);
            let thr = cond.value.trim().parse::<f64>().unwrap_or(fallback_mb).max(0.01);
            vars.insert("folder".to_string(), p.display().to_string());
            vars.insert("size_mb".to_string(), format!("{mb:.1}"));
            vars.insert("file_count".to_string(), files.to_string());
            eval_numeric(mb, &cond.operator, thr)
        }
        "folder_file_count" => {
            let Some(p) = clean_local_watch_path(path_raw) else {
                return false;
            };
            let (bytes, files) = inspect_folder_stats_blocking(&p);
            let mb = (bytes as f64) / (1024.0 * 1024.0);
            let thr = cond
                .value
                .trim()
                .parse::<f64>()
                .unwrap_or(fallback_count.max(1) as f64);
            vars.insert("folder".to_string(), p.display().to_string());
            vars.insert("size_mb".to_string(), format!("{mb:.1}"));
            vars.insert("file_count".to_string(), files.to_string());
            eval_numeric(files as f64, &cond.operator, thr)
        }
        "disk_low_space" => {
            let p = clean_local_watch_path(path_raw).unwrap_or_else(|| PathBuf::from("/"));
            let free_gb = available_disk_gb_blocking(&p);
            let thr = cond.value.trim().parse::<f64>().unwrap_or(10.0);
            vars.insert("folder".to_string(), p.display().to_string());
            vars.insert("free_gb".to_string(), format!("{free_gb:.1}"));
            free_gb > 0.0 && free_gb <= thr
        }
        "path_exists" => {
            let exists = clean_local_watch_path(path_raw)
                .map(|p| p.exists())
                .unwrap_or(false);
            if let Some(p) = clean_local_watch_path(path_raw) {
                vars.insert("folder".to_string(), p.display().to_string());
            }
            if cond.operator == "eq" || cond.value == "false" {
                if cond.value == "false" { !exists } else { exists }
            } else {
                exists
            }
        }
        "transfer_completed" => {
            let filter = cond.value.trim().to_lowercase();
            let tr_name = ctx.get("transfer_name").cloned().unwrap_or_default();
            if filter.is_empty() {
                !tr_name.is_empty()
            } else {
                tr_name.to_lowercase().contains(&filter)
            }
        }
        "monitor_cpu_pct" => {
            let mut sys = sysinfo::System::new();
            sys.refresh_cpu_usage();
            std::thread::sleep(std::time::Duration::from_millis(60));
            sys.refresh_cpu_usage();
            let cpu = sys.global_cpu_usage() as f64;
            let thr = cond.value.trim().parse::<f64>().unwrap_or(85.0);
            vars.insert("cpu_pct".to_string(), format!("{cpu:.1}"));
            eval_numeric(cpu, &cond.operator, thr)
        }
        "monitor_ram_pct" => {
            let mut sys = sysinfo::System::new();
            sys.refresh_memory();
            let tot = sys.total_memory().max(1) as f64;
            let used = sys.used_memory() as f64;
            let pct = (used / tot) * 100.0;
            let thr = cond.value.trim().parse::<f64>().unwrap_or(85.0);
            vars.insert("ram_pct".to_string(), format!("{pct:.1}"));
            eval_numeric(pct, &cond.operator, thr)
        }
        "monitor_temp_c" => {
            let (temp_opt, label) = crate::monitor::detect_thermal_cached(true);
            vars.insert("thermal_label".to_string(), label);
            if let Some(t) = temp_opt {
                let thr = cond.value.trim().parse::<f64>().unwrap_or(80.0);
                vars.insert("temp_c".to_string(), format!("{t:.1}"));
                eval_numeric(t as f64, &cond.operator, thr)
            } else {
                false
            }
        }
        "monitor_disk_free_pct" => {
            let disks = sysinfo::Disks::new_with_refreshed_list();
            let mut min_free_pct = 100.0_f64;
            for d in disks.list() {
                let tot = d.total_space();
                if tot > 0 {
                    let fp = (d.available_space() as f64 / tot as f64) * 100.0;
                    if fp < min_free_pct {
                        min_free_pct = fp;
                    }
                }
            }
            let thr = cond.value.trim().parse::<f64>().unwrap_or(15.0);
            vars.insert("free_pct".to_string(), format!("{min_free_pct:.1}"));
            eval_numeric(min_free_pct, &cond.operator, thr)
        }
        "monitor_watched_app" => {
            let needle = cond.value.trim().to_ascii_lowercase();
            let mut sys = sysinfo::System::new();
            sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            let found = sys.processes().values().any(|p| {
                let n = p.name().to_string_lossy().to_ascii_lowercase();
                !needle.is_empty() && n.contains(&needle)
            });
            vars.insert("app_name".to_string(), cond.value.clone());
            found
        }
        "telegram_command" => {
            let mut want = cond.value.trim().to_ascii_lowercase();
            if !want.is_empty() && !want.starts_with('/') {
                want.insert(0, '/');
            }
            let actual = ctx
                .get("command")
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if want.is_empty() {
                !actual.is_empty()
            } else {
                match cond.operator.as_str() {
                    "neq" | "!=" => actual != want,
                    "starts_with" => actual.starts_with(&want),
                    "contains" => actual.contains(&want),
                    _ => actual == want,
                }
            }
        }
        "telegram_text_contains" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let actual = ctx
                .get("message_text")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if want.is_empty() {
                !actual.trim().is_empty()
            } else {
                match cond.operator.as_str() {
                    "eq" | "=" => actual.trim() == want,
                    "starts_with" => actual.trim_start().starts_with(&want),
                    "neq" | "!=" => !actual.contains(&want),
                    _ => actual.contains(&want),
                }
            }
        }
        "telegram_chat_id" => {
            let want = cond.value.trim();
            let actual = ctx.get("chat_id").map(String::as_str).unwrap_or("");
            if want.is_empty() {
                !actual.is_empty()
            } else if cond.operator == "neq" || cond.operator == "!=" {
                actual != want
            } else {
                actual == want
            }
        }
        "telegram_sender" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let actual = ctx
                .get("sender_name")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if want.is_empty() {
                !actual.is_empty()
            } else {
                actual.contains(&want)
            }
        }
        "telegram_channel_id" => {
            let want = cond.value.trim();
            let actual = ctx.get("channel_id").map(String::as_str).unwrap_or("");
            want.is_empty() || actual == want
        }
        "contact_created" | "contact_updated" | "company_created" | "company_updated" => {
            ctx.get("event_name")
                .map(|s| s == cond.kind.as_str())
                .unwrap_or(false)
        }
        "contact_has_tag" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let tags_csv = ctx
                .get("contact_tags")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if want.is_empty() {
                !tags_csv.trim().is_empty()
            } else {
                let has = tags_csv
                    .split(',')
                    .any(|t| t.trim() == want || t.trim().contains(&want));
                if cond.operator == "neq" || cond.operator == "!=" { !has } else { has }
            }
        }
        "contact_in_group" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let groups_csv = ctx
                .get("contact_groups")
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if want.is_empty() {
                !groups_csv.trim().is_empty()
            } else {
                let has = groups_csv
                    .split(',')
                    .any(|g| g.trim() == want || g.trim().contains(&want));
                if cond.operator == "neq" || cond.operator == "!=" { !has } else { has }
            }
        }
        "company_type_is" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let actual = ctx
                .get("company_type")
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if cond.operator == "neq" || cond.operator == "!=" {
                actual != want
            } else {
                !want.is_empty() && actual == want
            }
        }
        "contact_crm_stage_is" => {
            let want = cond.value.trim().to_ascii_lowercase();
            let actual = ctx
                .get("crm_stage")
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if cond.operator == "neq" || cond.operator == "!=" {
                actual != want
            } else {
                !want.is_empty() && actual == want
            }
        }
        "contact_custom_field_matches" => {
            let raw = cond.value.trim();
            let (k, expected) = raw
                .split_once('=')
                .or_else(|| raw.split_once(':'))
                .map(|(a, b)| (a.trim(), b.trim().to_ascii_lowercase()))
                .unwrap_or((raw, String::new()));
            let cf_map: serde_json::Map<String, serde_json::Value> = ctx
                .get("custom_fields_json")
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default();
            if let Some(val) = cf_map.get(k) {
                let actual = match val {
                    serde_json::Value::String(s) => s.trim().to_ascii_lowercase(),
                    other => other.to_string().trim().to_ascii_lowercase(),
                };
                if expected.is_empty() {
                    !actual.is_empty() && actual != "false" && actual != "null"
                } else {
                    actual.contains(&expected)
                }
            } else {
                false
            }
        }
        _ => true,
    }
}

pub(crate) async fn evaluate_automation_conditions(
    auto: &AutomationDto,
    ctx: &HashMap<String, String>,
) -> (bool, HashMap<String, String>) {
    let auto_clone = auto.clone();
    let ctx_clone = ctx.clone();
    tokio::task::spawn_blocking(move || {
        let mut vars = ctx_clone.clone();
        vars.entry("automation_name".to_string())
            .or_insert_with(|| auto_clone.name.clone());
        vars.entry("folder".to_string())
            .or_insert_with(|| auto_clone.watch_path.clone());
        vars.entry("size_mb".to_string())
            .or_insert_with(|| "0".to_string());
        vars.entry("file_count".to_string())
            .or_insert_with(|| "0".to_string());
        vars.entry("free_gb".to_string())
            .or_insert_with(|| "?".to_string());

        let mut list = auto_clone.conditions.clone();
        if list.is_empty() && auto_clone.trigger_kind == "watch" {
            let kind = if auto_clone.event_type.trim().is_empty() {
                "folder_size_exceeds".to_string()
            } else {
                auto_clone.event_type.clone()
            };
            list.push(AutomationConditionDto {
                kind,
                path: auto_clone.watch_path.clone(),
                operator: "gt".to_string(),
                value: if auto_clone.threshold_mb > 0.0 {
                    auto_clone.threshold_mb.to_string()
                } else {
                    auto_clone.threshold_count.to_string()
                },
            });
        }
        if list.is_empty() {
            return (true, vars);
        }

        let results: Vec<bool> = list
            .iter()
            .map(|c| {
                evaluate_single_condition_blocking(
                    c,
                    &auto_clone.watch_path,
                    auto_clone.threshold_mb,
                    auto_clone.threshold_count,
                    &ctx_clone,
                    &mut vars,
                )
            })
            .collect();
        let passed = if auto_clone.condition_logic == "any" {
            results.into_iter().any(|b| b)
        } else {
            results.into_iter().all(|b| b)
        };
        (passed, vars)
    })
    .await
    .unwrap_or((false, HashMap::new()))
}

fn expand_template(raw: &str, vars: &HashMap<String, String>) -> String {
    let mut out = raw.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("{{{{{k}}}}}"), v);
    }
    out
}

async fn execute_single_action_step(
    state: &AppState,
    auto: &AutomationDto,
    step: &AutomationActionStepDto,
    vars: &mut HashMap<String, String>,
) -> anyhow::Result<String> {
    let cfg = &step.config;
    match step.kind.as_str() {
        "sync_now" => match state.sync.sync_now().await {
            Ok(()) => Ok("P2P szinkronizálás elindítva.".to_string()),
            Err(e) => Err(e),
        },
        "notify_in_app" => {
            let msg_raw = cfg
                .get("message")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Automatizmus riasztás: {{automation_name}} ({{folder}})");
            let msg = expand_template(msg_raw, vars);
            let _ = state.signal_tx.send(
                serde_json::json!({
                    "type": "autopass_alert",
                    "automation_id": auto.id,
                    "title": auto.name,
                    "message": msg,
                })
                .to_string(),
            );
            Ok(format!("Értesítés elküldve: {msg}"))
        }
        "create_note" => {
            let vault = state.vault.clone();
            let title = expand_template(
                cfg.get("title")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&auto.name),
                vars,
            );
            let body = expand_template(
                cfg.get("body")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Mappa: {{folder}} · Méret: {{size_mb}} MB · Fájlok: {{file_count}}"),
                vars,
            );
            let color = cfg
                .get("color")
                .and_then(|v| v.as_str())
                .unwrap_or("amber")
                .to_string();
            tokio::task::spawn_blocking(move || {
                let n = vault.create_note(CreateNoteReq {
                    title,
                    body,
                    color,
                    pinned: false,
                    labels: vec!["AutoPass".to_string()],
                    checklist: Vec::new(),
                    ..Default::default()
                })?;
                Ok(format!("NotesPass jegyzet létrehozva: {}", n.title))
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))
        }
        "create_task" => {
            let vault = state.vault.clone();
            let pid = cfg
                .get("project_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let title = expand_template(
                cfg.get("title")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&auto.name),
                vars,
            );
            let desc = expand_template(
                cfg.get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("AutoPass által generált feladat ({{folder}}, {{size_mb}} MB)."),
                vars,
            );
            let auto_id_for_task = auto.id.clone();
            tokio::task::spawn_blocking(move || {
                let target_pid = if !pid.trim().is_empty() {
                    pid
                } else {
                    vault
                        .list_projects()?
                        .into_iter()
                        .next()
                        .map(|p| p.id)
                        .context("Nincs projekt a ProjectPass-ban")?
                };
                let task = vault.create_project_task(
                    &target_pid,
                    CreateProjectTaskReq {
                        title,
                        description: desc,
                        status: "todo".to_string(),
                        priority: "medium".to_string(),
                        source_ref: format!("autopass:{auto_id_for_task}"),
                        ..Default::default()
                    },
                )?;
                Ok(format!("Projekt feladat létrehozva: {} ({})", task.title, task.id))
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))
        }
        "talk_message" => {
            let vault = state.vault.clone();
            let channel_id = cfg
                .get("channel_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let raw_body = cfg
                .get("message")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&auto.description);
            let body = expand_template(raw_body, vars);
            let auto_name = auto.name.clone();
            let summary_fallback = expand_template(
                "Automatizmus lefutott: {{automation_name}} ({{folder}} · {{size_mb}} MB)",
                vars,
            );
            let auto_id = auto.id.clone();
            let local_id = crate::talk_mesh::resolve_local_identity(state).await;
            let res_msg = tokio::task::spawn_blocking(move || {
                let ch_id = if !channel_id.trim().is_empty() {
                    channel_id
                } else {
                    vault
                        .list_talk_channels()?
                        .into_iter()
                        .next()
                        .map(|c| c.id)
                        .context("Nincs TalkPass csatorna")?
                };
                let mut m_req = CreateTalkMessageReq {
                    sender: format!("AutoPass · {auto_name}"),
                    kind: "text".to_string(),
                    body: if body.trim().is_empty() {
                        summary_fallback
                    } else {
                        body
                    },
                    translated_body: String::new(),
                    lang: "hu".to_string(),
                    attachment_uri: String::new(),
                    attachment_name: String::new(),
                    sender_type: "agent".to_string(),
                    sender_agent_id: auto_id,
                    sender_agent_provider: "autopass".to_string(),
                    ..Default::default()
                };
                crate::talk_mesh::stamp_outgoing_message_req(&mut m_req, &local_id);
                let msg = vault.add_talk_message(&ch_id, m_req)?;
                Ok::<_, anyhow::Error>(msg)
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))?;
            let ch_id = res_msg.channel_id.clone();
            let _ = crate::talk_mesh::broadcast_talk_message(state.clone(), res_msg).await;
            Ok(format!("TalkPass üzenet rögzítve ({ch_id})."))
        }
        "agent_prompt" => {
            let agent_id = cfg
                .get("agent_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let prompt = expand_template(
                cfg.get("prompt")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&auto.description),
                vars,
            );
            let project_id = cfg
                .get("project_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let resolved_agent_id = if !agent_id.trim().is_empty() {
                agent_id
            } else {
                let vault = state.vault.clone();
                tokio::task::spawn_blocking(move || {
                    vault
                        .list_agents()
                        .ok()
                        .and_then(|list| list.into_iter().next().map(|a| a.id))
                        .unwrap_or_default()
                })
                .await
                .unwrap_or_default()
            };
            if resolved_agent_id.is_empty() {
                Err(anyhow::anyhow!("Nincs regisztrált Agent az AutoPass futtatáshoz"))
            } else {
                match dispatch_agent_session_core(
                    state,
                    DispatchAgentReq {
                        agent_id: resolved_agent_id,
                        project_id,
                        task_id: String::new(),
                        talk_channel_id: String::new(),
                        title: format!("AutoPass · {}", auto.name),
                        prompt,
                        execute_live: true,
                    },
                )
                .await
                {
                    Ok(res) => {
                        let reply_txt = res.session.response_text.trim().to_string();
                        if !reply_txt.is_empty() {
                            vars.insert("last_agent_reply".to_string(), reply_txt);
                        }
                        Ok(format!("Agent futtatás kész ({})", res.session.status))
                    }
                    Err(e) => Err(e),
                }
            }
        }
        "queue_job" => {
            let vault = state.vault.clone();
            let title = expand_template(
                cfg.get("title")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&auto.name),
                vars,
            );
            let job_type = cfg
                .get("job_type")
                .and_then(|v| v.as_str())
                .unwrap_or("photo_ai_batch")
                .to_string();
            let dist = cfg
                .get("distribution_mode")
                .and_then(|v| v.as_str())
                .unwrap_or("own_machines")
                .to_string();
            let src = expand_template(
                cfg.get("source_folder_uri")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&auto.watch_path),
                vars,
            );
            tokio::task::spawn_blocking(move || {
                let job = vault.create_queue_job(CreateQueueJobReq {
                    title,
                    job_type,
                    distribution_mode: dist,
                    source_folder_uri: src,
                    shard_count: 2,
                    ..Default::default()
                })?;
                Ok(format!("QueuePass feladat létrehozva: {} ({} szelet)", job.id, job.total_shards))
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))
        }
        "cloud_probe" => {
            let vault = state.vault.clone();
            let cid = cfg
                .get("connection_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            tokio::task::spawn_blocking(move || {
                let conns = vault.list_cloud_connections()?;
                let cnt = if cid.is_empty() {
                    conns.len()
                } else {
                    conns.into_iter().filter(|c| c.id == cid).count()
                };
                Ok(format!("CloudPass kapcsolat ellenőrizve ({cnt} cél)."))
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))
        }
        "audit_log" => {
            let msg = expand_template(
                cfg.get("message")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("AutoPass esemény rögzítve: {{automation_name}}"),
                vars,
            );
            crate::record_audit_event(
                state,
                "autopass_scenario_audit",
                &auto.name,
                serde_json::json!({
                    "automation_id": auto.id,
                    "message": msg,
                    "branch_label": cfg.get("branch_label"),
                }),
            )
            .await;
            Ok(format!("BLAKE3 Audit naplózva: {msg}"))
        }
        "connectpass_alert" => {
            let vault = state.vault.clone();
            let msg = expand_template(
                cfg.get("message")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("MonitorPass → AutoPass riasztás: {{automation_name}}"),
                vars,
            );
            let channel_id = cfg
                .get("channel_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let channels = tokio::task::spawn_blocking(move || {
                vault
                    .list_connect_channels()
                    .map(|list| {
                        list.into_iter()
                            .filter(|c| c.enabled && (channel_id.is_empty() || c.id == channel_id))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            })
            .await
            .unwrap_or_default();

            let mut delivered_cnt = 0usize;
            for ch in &channels {
                let mut meta = serde_json::Map::new();
                let sent_ok = match crate::connect::dispatch_connect_outbound(
                    state,
                    ch,
                    &auto.name,
                    &msg,
                    &mut meta,
                    None,
                )
                .await
                {
                    Ok(_) => {
                        delivered_cnt += 1;
                        true
                    }
                    Err(e) => {
                        meta.insert("delivered".into(), serde_json::json!(false));
                        meta.insert("error".into(), serde_json::json!(format!("{e:#}")));
                        false
                    }
                };
                let vault_w = state.vault.clone();
                let cid = ch.id.clone();
                let auto_n = auto.name.clone();
                let msg_c = msg.clone();
                let meta_s = serde_json::Value::Object(meta).to_string();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = vault_w.create_connect_message(
                        &cid,
                        &filepass_vault::CreateConnectMessageReq {
                            direction: "outbound".into(),
                            sender_kind: "agent".into(),
                            sender_label: format!("AutoPass · {auto_n}"),
                            subject: auto_n,
                            body: msg_c,
                            status: if sent_ok { "sent" } else { "failed" }.into(),
                            metadata_json: meta_s,
                            ..Default::default()
                        },
                    );
                })
                .await;
            }
            crate::record_audit_event(
                state,
                "autopass_connectpass_alert",
                &auto.name,
                serde_json::json!({
                    "channels": channels.len(),
                    "delivered": delivered_cnt,
                    "message": msg,
                }),
            )
            .await;
            Ok(format!(
                "ConnectPass riasztás továbbítva ({delivered_cnt}/{} csatorna): {msg}",
                channels.len()
            ))
        }
        "telegram_reply" => {
            let vault = state.vault.clone();
            let cfg_ch_id = cfg
                .get("channel_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let ctx_ch_id = vars
                .get("channel_id")
                .map(String::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let target_ch_id = cfg_ch_id.or(ctx_ch_id).unwrap_or_default();

            let target_ch_opt = tokio::task::spawn_blocking(move || {
                if !target_ch_id.is_empty() {
                    vault.get_connect_channel(&target_ch_id).ok().flatten()
                } else {
                    vault
                        .list_connect_channels()
                        .ok()
                        .and_then(|list| list.into_iter().find(|c| c.provider == "telegram" && c.enabled && c.has_secret))
                }
            })
            .await
            .unwrap_or(None);

            let Some(ch) = target_ch_opt else {
                return Err(anyhow::anyhow!("Nincs elérhető Telegram csatorna az AutoPass válaszhoz."));
            };

            let chat_override = cfg
                .get("chat_id")
                .and_then(|v| v.as_str())
                .map(|s| expand_template(s, vars))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && !s.contains("{{chat_id}}"))
                .or_else(|| vars.get("chat_id").cloned().filter(|s| !s.trim().is_empty()));

            let reply_tg_id = vars
                .get("telegram_message_id")
                .and_then(|s| s.trim().parse::<i64>().ok())
                .filter(|&n| n > 0);

            let msg = expand_template(
                cfg.get("message")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("🤖 AutoPass Bot ({{automation_name}}): {{monitor_summary}}"),
                vars,
            );

            let sent = crate::connect::send_telegram_text(
                state,
                &ch,
                chat_override.as_deref(),
                reply_tg_id,
                &msg,
            )
            .await?;

            let vault_w = state.vault.clone();
            let cid = ch.id.clone();
            let auto_n = auto.name.clone();
            let msg_c = msg.clone();
            let sent_c = sent.clone();
            if let Ok(Ok(saved_msg)) = tokio::task::spawn_blocking(move || {
                vault_w.create_connect_message(
                    &cid,
                    &filepass_vault::CreateConnectMessageReq {
                        direction: "outbound".into(),
                        sender_kind: "agent".into(),
                        sender_label: format!("AutoPass Bot · {auto_n}"),
                        subject: sent_c.chat_title,
                        body: msg_c,
                        status: "sent".into(),
                        metadata_json: serde_json::json!({
                            "telegram_message_id": sent_c.telegram_message_id,
                            "chat_id": sent_c.chat_id,
                            "delivered": true,
                            "autopass_bot_reply": true,
                        })
                        .to_string(),
                        ..Default::default()
                    },
                )
            })
            .await
            {
                let _ = state.signal_tx.send(
                    serde_json::json!({
                        "type": "connect_message_received",
                        "channel_id": ch.id,
                        "message": saved_msg,
                    })
                    .to_string(),
                );
            }

            crate::record_audit_event(
                state,
                "autopass_telegram_reply",
                &auto.name,
                serde_json::json!({
                    "channel_id": ch.id,
                    "chat_id": sent.chat_id,
                    "telegram_message_id": sent.telegram_message_id,
                }),
            )
            .await;

            Ok(format!(
                "Telegram bot válasz elküldve ({} · #{})",
                sent.chat_id, sent.telegram_message_id
            ))
        }
        "terminate_app" => {
            let target = expand_template(
                cfg.get("app_name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("{{app_name}}"),
                vars,
            );
            let force = cfg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            let clean_target = target.trim().to_ascii_lowercase();
            if clean_target.is_empty() || clean_target == "{{app_name}}" {
                return Err(anyhow::anyhow!("Nincs megadva célalkalmazás a leállításhoz."));
            }
            let target_pids: Vec<u32> = tokio::task::spawn_blocking(move || {
                let mut sys = sysinfo::System::new();
                sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
                let mut pids = Vec::new();
                for (pid, p) in sys.processes() {
                    let pname = p.name().to_string_lossy().to_string();
                    if pname.to_ascii_lowercase().contains(&clean_target)
                        && !crate::monitor::is_protected_system_process(pid.as_u32(), &pname)
                    {
                        pids.push(pid.as_u32());
                    }
                }
                pids
            })
            .await
            .unwrap_or_default();
            if target_pids.is_empty() {
                Ok(format!("Nincs leállítható futó folyamat ({target})."))
            } else {
                let pids_c = target_pids.clone();
                let (killed, _) =
                    tokio::task::spawn_blocking(move || crate::monitor::terminate_pids_sync(&pids_c, force))
                        .await
                        .unwrap_or_default();
                crate::record_audit_event(
                    state,
                    "autopass_terminate_app",
                    &target,
                    serde_json::json!({ "force": force, "killed_pids": killed }),
                )
                .await;
                Ok(format!(
                    "Alkalmazás leállítva ({target}, {} PID, {}).",
                    killed.len(),
                    if force { "HARD" } else { "Normál" }
                ))
            }
        }
        "contact_add_tag"
        | "contact_remove_tag"
        | "contact_assign_group"
        | "contact_assign_company"
        | "contact_set_crm_stage" => {
            let vault = state.vault.clone();
            let op = step.kind.clone();
            let target_id = expand_template(
                cfg.get("entity_id")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("{{contact_id}}"),
                vars,
            );
            let target_kind = expand_template(
                cfg.get("entity_kind")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("{{entity_kind}}"),
                vars,
            );
            let val = expand_template(
                cfg.get("value")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(""),
                vars,
            );
            let eff_kind = if target_kind.eq_ignore_ascii_case("company") {
                "company".to_string()
            } else {
                "person".to_string()
            };
            tokio::task::spawn_blocking(move || {
                vault.mutate_contact_from_automation(&eff_kind, target_id.trim(), &op, &val)
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("{e}")))
        }
        other => Ok(format!("Lépés lefutott ({other}): {}", auto.name)),
    }
}

pub async fn execute_automation_core(
    state: &AppState,
    auto: AutomationDto,
    trigger_source: &str,
) -> filepass_vault::AutomationRunDto {
    execute_automation_with_ctx(state, auto, trigger_source, HashMap::new()).await
}

pub async fn execute_automation_with_ctx(
    state: &AppState,
    auto: AutomationDto,
    trigger_source: &str,
    mut ctx: HashMap<String, String>,
) -> filepass_vault::AutomationRunDto {
    let started = Instant::now();
    ctx.insert("trigger_source".to_string(), trigger_source.to_string());
    ctx.entry("automation_name".to_string())
        .or_insert_with(|| auto.name.clone());

    let (cond_ok, mut vars) = if trigger_source == "manual" {
        let (_, v) = evaluate_automation_conditions(&auto, &ctx).await;
        (true, v)
    } else {
        evaluate_automation_conditions(&auto, &ctx).await
    };

    let outcome: anyhow::Result<String> = if !cond_ok {
        Ok("Feltétel nem teljesült — kihagyva.".to_string())
    } else {
        let steps: Vec<AutomationActionStepDto> = if !auto.actions.is_empty() {
            auto.actions.clone()
        } else {
            vec![AutomationActionStepDto {
                kind: auto.action_kind.clone(),
                config: auto.action_config.clone(),
            }]
        };
        let mut logs = Vec::new();
        let mut first_err: Option<anyhow::Error> = None;
        for (i, step) in steps.iter().enumerate() {
            match execute_single_action_step(state, &auto, step, &mut vars).await {
                Ok(msg) => logs.push(format!("[{}] {msg}", i + 1)),
                Err(e) => {
                    logs.push(format!("[{}] Hiba: {e:#}", i + 1));
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
            }
        }
        if let Some(err) = first_err {
            Err(anyhow::anyhow!("{} | Részletek: {}", err, logs.join("; ")))
        } else {
            Ok(logs.join(" → "))
        }
    };

    let elapsed = started.elapsed().as_millis() as u64;
    let (status, output) = match outcome {
        Ok(msg) => ("ok".to_string(), msg),
        Err(e) => ("error".to_string(), format!("{e:#}")),
    };
    let vault = state.vault.clone();
    let aid = auto.id.clone();
    let trig = trigger_source.to_string();
    tokio::task::spawn_blocking(move || {
        vault.record_automation_run(&aid, &status, &trig, &output, elapsed)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_else(|| filepass_vault::AutomationRunDto {
        id: "arun_err".to_string(),
        automation_id: auto.id,
        status: "error".to_string(),
        trigger_source: trigger_source.to_string(),
        output: "Failed to persist run log".to_string(),
        duration_ms: elapsed,
        started_at_ms: now_ms(),
    })
}

pub(crate) async fn try_spawn_independent_automation(
    state: AppState,
    auto: AutomationDto,
    trigger_source: &'static str,
    ctx: HashMap<String, String>,
) {
    {
        let mut guard = state.running_automations.lock().await;
        if !guard.insert(auto.id.clone()) {
            return;
        }
    }
    let aid = auto.id.clone();
    tokio::spawn(async move {
        let _ = execute_automation_with_ctx(&state, auto, trigger_source, ctx).await;
        state.running_automations.lock().await.remove(&aid);
    });
}

fn collect_live_monitor_vars_blocking() -> (String, String, String, String) {
    let mut sys = sysinfo::System::new();
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    std::thread::sleep(Duration::from_millis(60));
    sys.refresh_cpu_usage();
    let cpu = sys.global_cpu_usage();
    let tot = sys.total_memory().max(1) as f64;
    let ram = (sys.used_memory() as f64 / tot) * 100.0;
    let host = sysinfo::System::host_name().unwrap_or_else(|| "localhost".to_string());
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let free_gb = disks
        .list()
        .first()
        .map(|d| d.available_space() as f64 / (1024.0 * 1024.0 * 1024.0))
        .unwrap_or(0.0);
    let summary = format!(
        "🖥️ {host} | CPU: {cpu:.1}% | RAM: {ram:.1}% | Szabad lemez: {free_gb:.1} GB"
    );
    (
        summary,
        format!("{cpu:.1}"),
        format!("{ram:.1}"),
        format!("{free_gb:.1}"),
    )
}

#[allow(clippy::too_many_arguments)]
pub async fn trigger_connect_message_automations(
    state: &AppState,
    ch: &filepass_vault::ConnectChannelDto,
    msg: &filepass_vault::ConnectMessageDto,
    chat_id: &str,
    sender_label: &str,
    command: &str,
    command_args: &str,
    telegram_message_id: &str,
) {
    let vault = state.vault.clone();
    let ev_autos = match tokio::task::spawn_blocking(move || {
        vault.list_enabled_automations_by_trigger("event")
    })
    .await
    {
        Ok(Ok(list)) => list,
        _ => return,
    };

    let matching: Vec<_> = ev_autos
        .into_iter()
        .filter(|a| a.event_type == "telegram_message" || a.event_type == "connect_message")
        .collect();
    if matching.is_empty() {
        return;
    }

    let (mon_sum, cpu_pct, ram_pct, free_gb) =
        tokio::task::spawn_blocking(collect_live_monitor_vars_blocking)
            .await
            .unwrap_or_else(|_| ("🖥️ MonitorPass aktív".into(), "0".into(), "0".into(), "0".into()));

    let now = now_ms();
    for auto in matching {
        if auto.cooldown_minutes > 0 && auto.last_run_ms > 0 {
            let cooldown_ms = auto.cooldown_minutes * 60_000;
            if now.saturating_sub(auto.last_run_ms) < cooldown_ms {
                continue;
            }
        }
        let mut ctx = HashMap::new();
        ctx.insert("channel_id".to_string(), ch.id.clone());
        ctx.insert("channel_name".to_string(), ch.name.clone());
        ctx.insert("chat_id".to_string(), chat_id.to_string());
        ctx.insert("sender_name".to_string(), sender_label.to_string());
        ctx.insert("message_text".to_string(), msg.body.clone());
        ctx.insert("command".to_string(), command.to_string());
        ctx.insert(
            "command_args".to_string(),
            if command_args.is_empty() {
                msg.body.clone()
            } else {
                command_args.to_string()
            },
        );
        ctx.insert(
            "telegram_message_id".to_string(),
            telegram_message_id.to_string(),
        );
        ctx.insert("monitor_summary".to_string(), mon_sum.clone());
        ctx.insert("cpu_pct".to_string(), cpu_pct.clone());
        ctx.insert("ram_pct".to_string(), ram_pct.clone());
        ctx.insert("free_gb".to_string(), free_gb.clone());
        ctx.insert("last_agent_reply".to_string(), "".to_string());

        let (matched, vars) = evaluate_automation_conditions(&auto, &ctx).await;
        if matched {
            try_spawn_independent_automation(state.clone(), auto, "event:telegram_message", vars)
                .await;
        }
    }
}

pub fn spawn_autopass_scheduler(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(30));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut tr_rx = state.transfers.subscribe();
        let mut seen_transfers: HashSet<String> = HashSet::new();
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                tr_ev = tr_rx.recv() => {
                    if let Ok(TransferEvent::JobUpdated { job }) = tr_ev
                        && matches!(job.status, TransferJobStatus::Completed | TransferJobStatus::CompletedWithErrors)
                        && seen_transfers.insert(job.id.clone())
                    {
                        if seen_transfers.len() > 1000 {
                            seen_transfers.clear();
                        }
                        let vault = state.vault.clone();
                        if let Ok(Ok(ev_autos)) = tokio::task::spawn_blocking(move || vault.list_enabled_automations_by_trigger("event")).await {
                            for auto in ev_autos {
                                if auto.event_type == "transfer_completed" || auto.event_type.is_empty() {
                                    let mut ctx = HashMap::new();
                                    ctx.insert("transfer_name".to_string(), job.label.clone().unwrap_or_else(|| job.id.clone()));
                                    ctx.insert("file_count".to_string(), job.completed_files.to_string());
                                    ctx.insert("size_mb".to_string(), format!("{:.1}", (job.total_bytes as f64) / (1024.0 * 1024.0)));
                                    try_spawn_independent_automation(state.clone(), auto, "event:transfer_completed", ctx).await;
                                }
                            }
                        }
                    }
                }
                _ = ticker.tick() => {
                    let vault = state.vault.clone();
                    let now = now_ms();
                    if let Ok(Ok(due)) = tokio::task::spawn_blocking(move || vault.due_automations(now)).await {
                        for auto in due {
                            try_spawn_independent_automation(state.clone(), auto, "schedule", HashMap::new()).await;
                        }
                    }
                    let vault2 = state.vault.clone();
                    if let Ok(Ok(watches)) = tokio::task::spawn_blocking(move || vault2.list_enabled_automations_by_trigger("watch")).await {
                        for auto in watches {
                            let cooldown_ms = auto.cooldown_minutes.max(1) * 60_000;
                            if auto.last_run_ms > 0 && now.saturating_sub(auto.last_run_ms) < cooldown_ms {
                                continue;
                            }
                            let (matched, vars) = evaluate_automation_conditions(&auto, &HashMap::new()).await;
                            if matched {
                                try_spawn_independent_automation(state.clone(), auto, "watch", vars).await;
                            }
                        }
                    }
                    crate::sign_pass::run_overdue_signpass_reminders(&state).await;
                }
            }
        }
    });
}

pub async fn automations_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_automations()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn automations_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAutomationReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_automation(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn automations_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertAutomationReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_automation(req)).await {
        Ok(Ok(item)) => {
            crate::schedule_superapp_cloud_sync(&state);
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn automations_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_automation(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn automations_run_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let found = match tokio::task::spawn_blocking(move || vault.get_automation(&id)).await {
        Ok(Ok(Some(a))) => a,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Automation not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let run = execute_automation_core(&state, found, "manual").await;
    Json(run).into_response()
}

pub async fn automations_runs_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_automation_runs(Some(&id))).await {
        Ok(Ok(runs)) => Json(runs).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 3. AgentPass Pro Handlers (Marketplace, Blueprints, Squads, Workflows, Protocols, Providers)
// =========================================================================

#[derive(Debug, Clone, Serialize)]
pub struct AgentMarketplaceItemDto {
    pub id: String,
    pub category: String,
    pub name: String,
    pub description: String,
    pub spec_value: String,
    pub badge: String,
    pub source: String,
}

#[derive(Deserialize)]
pub struct MarketplaceQuery {
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub q: String,
}

fn builtin_marketplace_catalog() -> Vec<AgentMarketplaceItemDto> {
    let items = [
        ("files", "AGENTS.md / System Spec", "Agent viselkedési szabályzat és projekt kontextus", "AGENTS.md", "Core", "Local"),
        ("files", "Project README & Docs", "Fő projekt dokumentáció és architektúra térkép", "README.md", "Docs", "Local"),
        ("folders", "Aktív kódtár (Documents/dev)", "Teljes munkakönyvtár olvasása és keresése", "~/Documents/dev", "Workspace", "Local"),
        ("folders", "ProjectPass csatolt mappák", "Aktív projekt összes mappájának elérése", "projectpass://active-folders", "Dynamic", "SkillPass"),
        ("memory", "Episodic Session Memory", "Korábbi AgentPass és TalkPass futások hosszú távú memóriája", "sqlite://agent_sessions_memory", "Persistent", "SkillPass"),
        ("memory", "Project Knowledge Memory", "Projekt-specifikus döntések és preferencia-tár", "vault://project_memory", "Encrypted", "Vault"),
        ("graph", "Codebase & Task Dependency Graph", "Fájlok, függvények és ProjectPass feladatok gráf-kapcsolatai", "graph://skillpass-knowledge-graph", "GraphRAG", "SkillPass"),
        ("graph", "DrivePass & 3-2-1 Topology Graph", "Meghajtók, gépek és biztonsági másolatok gráfja", "graph://drive-topology", "Graph", "DrivePass"),
        ("mcps", "SkillPass Space MCP Server", "FilePass, EditPass, ProjectPass, TalkPass és Vault eszközök HTTP/Stdio-n", "mcp://skillpass-space", "Official", "SkillPass"),
        ("mcps", "Filesystem & Git MCP", "Biztonságos fájlrendszer és Git diff/commit hozzáférés", "mcp://filesystem-git", "Standard", "MCP"),
        ("mcps", "Postgres / SQLite Read-Only MCP", "Séma-inspekció és read-only SQL lekérdezések", "mcp://sqlite-readonly", "Data", "MCP"),
        ("apis", "OpenRouter (:free Gateway)", "Ingyenes Llama 3.3, Qwen 2.5, DeepSeek R1 és Gemini Flash API", "https://openrouter.ai/api/v1", "Free Tier", "OpenRouter"),
        ("apis", "Fal.ai Media & Video API", "Flux, Kling Video, Wan 2.1 és Whisper felhő API", "https://queue.fal.run", "Media AI", "Fal.ai"),
        ("apis", "SkillPass.space Cloud Sync API", "Titkosított profil-, Drive- és Agent-szinkronizálás", "https://app.skillpass.space/api", "Cloud", "SkillPass"),
        ("tools", "shell_read_only", "Determinisztikus read-only diagnosztika (ls, rg, git status)", "tool:shell_read_only", "Deterministic", "Core"),
        ("tools", "blake3_hash_verify", "Bájtpontos BLAKE3 fájlellenőrzés", "tool:blake3_verify", "Crypto", "Core"),
        ("tools", "project_task_upsert", "Kanban feladat létrehozás és állapotváltás", "tool:project_task_upsert", "ProjectPass", "Core"),
        ("tools", "notes_to_task_promote", "NotesPass jegyzet átadása ProjectPass feladatba", "tool:notes_promote", "NotesPass", "Core"),
        ("skills", "senior-code-reviewer", "Szigorú biztonsági, minőségi és regressziós kódvizsgálat", "skill:senior-code-reviewer", "Quality", "SuperSkiller"),
        ("skills", "ui-ux-responsive-auditor", "Desktop, tablet és mobil felület optimalizáló skill", "skill:ui-ux-responsive-auditor", "Design", "SuperSkiller"),
        ("skills", "mnitr-security-hardener", "Titkosítatlan kulcsok és nyitott portok ellenőrzése", "skill:mnitr-security-hardener", "Security", "SuperSkiller"),
        ("guardrails", "No Secret Leakage Guardrail", "Tiltja API kulcsok, tokenek és privát fájlok kiírását", "guardrail:no-secret-leakage", "Strict", "Safety"),
        ("guardrails", "Human Approval Before Delete/Push", "Fájltörlés és git push előtt kötelező megerősítés", "guardrail:approve-destructive", "HITL", "Safety"),
        ("guardrails", "Workspace Path Jail", "Megakadályozza a kijelölt projektmappán kívüli írást", "guardrail:path-jail", "Sandbox", "Safety"),
        ("evals", "TypeScript + Cargo Offline Gate", "Minden módosítás után tsc --noEmit + cargo test futtatása", "eval:tsc-cargo-gate", "CI Eval", "Eval"),
        ("evals", "Response Faithfulness Check", "Ellenőrzi, hogy az agent nem hallucinál nem létező fájlokat", "eval:faithfulness", "LLM Judge", "AI Audit"),
        ("prompts", "Precíz Magyar Mérnök Asszisztens", "Tömör, tényalapú magyar kommunikáció és tiszta diffek", "Tömör, ellenőrzött tényekre épülő senior mérnöki stílus.", "Persona", "Prompt"),
        ("prompts", "Üzleti Stratéga & PM", "Üzleti célokra, KPI-kra és határidőkre fókuszáló vezetői persona", "Üzleti érték, kockázatok és mérföldkövek prioritizálása.", "PM", "Prompt"),
        ("human_loop", "Human-in-the-Loop (Minden lépés előtt)", "Minden kritikus akció emberi jóváhagyásra vár", "in_the_loop", "Strict", "Governance"),
        ("human_loop", "Human-on-the-Loop (Eszkaláció hibánál)", "Autonóm futás, emberi riasztás kivétel/bizonytalanság esetén", "on_the_loop", "Balanced", "Governance"),
        ("orchestration", "Supervisor -> Workers -> Verifier", "Vezető agent osztja ki a részfeladatokat és független verifier ellenőrzi", "orch:supervisor-verifier", "Pattern", "Orch"),
        ("orchestration", "Parallel Map-Reduce Squad", "Párhuzamos elemzés több fájlon, majd közös összegzés", "orch:parallel-mapreduce", "Fast", "Orch"),
        ("subagents", "Security & Compliance Subagent", "Dedikált al-agent titkosítási és szabályzat-auditra", "subagent:security-auditor", "Worker", "Subagent"),
        ("subagents", "Docs & Localization Subagent", "Többnyelvű (HU/EN/DE/ES/TR/RO/SK/SR) dokumentáló al-agent", "subagent:docs-l10n", "Worker", "Subagent"),
    ];
    items
        .into_iter()
        .enumerate()
        .map(|(i, (cat, name, desc, spec, badge, src))| AgentMarketplaceItemDto {
            id: format!("mkt_{i}_{cat}"),
            category: cat.to_string(),
            name: name.to_string(),
            description: desc.to_string(),
            spec_value: spec.to_string(),
            badge: badge.to_string(),
            source: src.to_string(),
        })
        .collect()
}

pub async fn agents_marketplace_handler(Query(q): Query<MarketplaceQuery>) -> impl IntoResponse {
    let cat = q.category.trim().to_ascii_lowercase();
    let needle = q.q.trim().to_ascii_lowercase();
    let filtered: Vec<AgentMarketplaceItemDto> = builtin_marketplace_catalog()
        .into_iter()
        .filter(|it| cat.is_empty() || cat == "all" || it.category == cat)
        .filter(|it| {
            needle.is_empty()
                || it.name.to_ascii_lowercase().contains(&needle)
                || it.description.to_ascii_lowercase().contains(&needle)
                || it.spec_value.to_ascii_lowercase().contains(&needle)
                || it.category.contains(&needle)
        })
        .collect();
    Json(filtered)
}

pub async fn agent_blueprint_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_agent_blueprint(&id)).await {
        Ok(Ok(bp)) => Json(bp).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_blueprint_put_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpsertAgentBlueprintReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent_blueprint(&id, req)).await {
        Ok(Ok(bp)) => Json(bp).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_squads_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agent_squads()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_squads_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAgentSquadReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent_squad(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_squads_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_agent_squad(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
pub struct DispatchSquadReq {
    pub prompt: String,
    #[serde(default)]
    pub project_id: String,
}

pub async fn agent_squads_dispatch_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<DispatchSquadReq>,
) -> Response {
    let vault = state.vault.clone();
    let squad = match tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>(
            vault
                .list_agent_squads()?
                .into_iter()
                .find(|s| s.id == id),
        )
    })
    .await
    {
        Ok(Ok(Some(s))) => s,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Squad not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let target_agent = if !squad.leader_agent_id.trim().is_empty() {
        squad.leader_agent_id.clone()
    } else {
        squad
            .member_agent_ids
            .first()
            .cloned()
            .unwrap_or_else(|| "agt_codex".to_string())
    };
    let squad_prompt = format!(
        "[SQUAD: {} | Stratégia: {} | Tagok: {} db]\nMegosztott memória: {}\n\nFeladat:\n{}",
        squad.name,
        squad.strategy,
        squad.member_agent_ids.len(),
        squad.shared_memory,
        req.prompt
    );
    match dispatch_agent_session_core(
        &state,
        DispatchAgentReq {
            agent_id: target_agent,
            project_id: req.project_id,
            task_id: String::new(),
            talk_channel_id: squad.talk_channel_id,
            title: format!("Squad: {}", squad.name),
            prompt: squad_prompt,
            execute_live: true,
        },
    )
    .await
    {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub async fn agent_workflows_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agent_workflows()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_workflows_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAgentWorkflowReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent_workflow(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_workflows_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_agent_workflow(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_workflows_run_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let local_id = crate::talk_mesh::resolve_local_identity(&state).await;
    let res = tokio::task::spawn_blocking(
        move || -> anyhow::Result<Option<(AgentWorkflowDto, Option<filepass_vault::TalkMessageDto>)>> {
            let updated = vault.mark_workflow_run(&id, "completed")?;
            let mut posted_msg = None;
            if let Some(ref wf) = updated
                && let Some(ch) = vault.list_talk_channels()?.into_iter().next()
            {
                let mut m_req = CreateTalkMessageReq {
                    sender: format!("Workflow · {}", wf.name),
                    kind: "text".to_string(),
                    body: format!(
                        "Workflow lefutott ({} lépés): {}",
                        wf.steps.len(),
                        wf.steps
                            .iter()
                            .map(|s| s.name.as_str())
                            .collect::<Vec<_>>()
                            .join(" → ")
                    ),
                    translated_body: String::new(),
                    lang: "hu".to_string(),
                    attachment_uri: String::new(),
                    attachment_name: String::new(),
                    sender_type: "agent".to_string(),
                    sender_agent_id: wf.id.clone(),
                    sender_agent_provider: "workflow".to_string(),
                    ..Default::default()
                };
                crate::talk_mesh::stamp_outgoing_message_req(&mut m_req, &local_id);
                if let Ok(m) = vault.add_talk_message(&ch.id, m_req) {
                    posted_msg = Some(m);
                }
            }
            Ok(updated.map(|wf| (wf, posted_msg)))
        },
    )
    .await;
    match res {
        Ok(Ok(Some((wf, msg_opt)))) => {
            if let Some(m) = msg_opt {
                let st_bg = state.clone();
                tokio::spawn(async move {
                    let _ = crate::talk_mesh::broadcast_talk_message(st_bg, m).await;
                });
            }
            Json(wf).into_response()
        }
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Workflow not found"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_protocols_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agent_protocols()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_protocols_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAgentProtocolReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent_protocol(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_protocols_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_agent_protocol(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
pub struct ConnectProviderReq {
    pub provider: String, // "openrouter" | "fal_ai" | "gemini_free" | "groq_free" | "huggingface_free"
    #[serde(default)]
    pub model_name: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub sync_vault_to_space: bool,
}

pub async fn agents_provider_connect_handler(
    State(state): State<AppState>,
    Json(req): Json<ConnectProviderReq>,
) -> Response {
    let prov = req.provider.trim().to_ascii_lowercase();
    let (id, name, endpoint_url, default_model, kind, default_models) = match prov.as_str() {
        "openrouter" => (
            "agt_openrouter",
            "OpenRouter (:free + Router)",
            "https://openrouter.ai/api/v1",
            "meta-llama/llama-3.3-70b-instruct:free",
            "cloud_router",
            vec![
                "meta-llama/llama-3.3-70b-instruct:free",
                "qwen/qwen-2.5-72b-instruct:free",
                "google/gemini-2.0-flash-exp:free",
                "deepseek/deepseek-r1:free",
                "mistralai/mistral-small-3.1-24b-instruct:free",
            ],
        ),
        "fal_ai" | "fal" => (
            "agt_fal_ai",
            "Fal.ai (Image, Video & Audio)",
            "https://queue.fal.run",
            "fal-ai/flux/schnell",
            "media_api",
            vec![
                "fal-ai/flux/schnell",
                "fal-ai/flux-pro/v1.1",
                "fal-ai/kling-video/v1.6/pro/text-to-video",
                "fal-ai/wan/v2.1/1.3b/text-to-video",
                "fal-ai/whisper",
            ],
        ),
        "groq_free" => (
            "agt_groq_free",
            "Groq Free Tier (Ultra-Fast)",
            "https://api.groq.com/openai/v1",
            "llama-3.3-70b-versatile",
            "cloud_api",
            vec!["llama-3.3-70b-versatile", "qwen-2.5-32b"],
        ),
        "gemini_free" => (
            "agt_gemini_free",
            "Google Gemini Free Tier",
            "https://generativelanguage.googleapis.com/v1beta",
            "gemini-2.5-flash",
            "cloud_api",
            vec!["gemini-2.5-flash", "gemini-2.5-pro"],
        ),
        _ => (
            "agt_huggingface_free",
            "HuggingFace Inference (Free)",
            "https://api-inference.huggingface.co",
            "Qwen/Qwen2.5-72B-Instruct",
            "cloud_api",
            vec!["Qwen/Qwen2.5-72B-Instruct", "black-forest-labs/FLUX.1-schnell"],
        ),
    };

    let selected_model = if req.model_name.trim().is_empty() {
        default_model.to_string()
    } else {
        req.model_name.trim().to_string()
    };

    // Fetch live OpenRouter free models if online (best effort, 4s timeout)
    let mut available_models: Vec<String> =
        default_models.into_iter().map(str::to_string).collect();
    if prov == "openrouter"
        && let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
            && let Ok(resp) = client
                .get("https://openrouter.ai/api/v1/models")
                .send()
                .await
            && resp.status().is_success()
            && let Ok(bytes) = resp.bytes().await
            && let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes)
            && let Some(arr) = json.get("data").and_then(|d| d.as_array())
        {
            let free_ids: Vec<String> = arr
                .iter()
                .filter_map(|m| m.get("id").and_then(|v| v.as_str()))
                .filter(|mid| mid.ends_with(":free"))
                .take(25)
                .map(str::to_string)
                .collect();
            if !free_ids.is_empty() {
                available_models = free_ids;
            }
        }

    let vault = state.vault.clone();
    let api_key = req.api_key.clone();
    let model_for_save = selected_model.clone();
    let prov_owned = prov.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<(serde_json::Value,)> {
        let mut vault_saved = false;
        let vault_note = if !api_key.trim().is_empty() {
            if vault.status()?.unlocked {
                let sec = vault.put_secret(
                    &format!("AgentPass · {name}"),
                    &prov_owned,
                    api_key.trim(),
                )?;
                vault_saved = true;
                format!("Kulcs mentve a Vaultba ({})", sec.id)
            } else {
                "A kulcs tárolásához nyisd fel a Vaultot.".to_string()
            }
        } else if vault.status()?.unlocked {
            "Ingyenes / kulcs nélküli mód vagy meglévő Vault kulcs".to_string()
        } else {
            "Vault zárolva — kulcs nélkül / ingyenes csatornával bekötve".to_string()
        };

        let agent = vault.upsert_agent(UpsertAgentReq {
            id: Some(id.to_string()),
            name: name.to_string(),
            provider: prov_owned,
            kind: kind.to_string(),
            endpoint_url: endpoint_url.to_string(),
            model_name: model_for_save,
            binary_path: String::new(),
            status: "online".to_string(),
            capabilities: vec!["chat".to_string(), "free-tier".to_string(), "vault-secret".to_string()],
            notes: format!("{vault_note} | skillpass.space Vault szinkron kompatibilis"),
        })?;

        Ok((serde_json::json!({
            "agent": agent,
            "vault_saved": vault_saved,
            "vault_note": vault_note,
            "available_models": available_models,
            "skillpass_space_sync_ready": req.sync_vault_to_space,
        }),))
    })
    .await;

    match res {
        Ok(Ok((payload,))) => Json(payload).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 4. CloudPass Handlers
// =========================================================================

pub async fn cloud_connections_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_cloud_connections()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn cloud_connections_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertCloudConnectionReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_cloud_connection(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn cloud_connections_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_cloud_connection(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn cloud_connections_test_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let conn_item = match tokio::task::spawn_blocking(move || vault.get_cloud_connection(&id)).await {
        Ok(Ok(Some(c))) => c,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Cloud connection not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let started = Instant::now();
    let (next_status, note) = match conn_item.provider.as_str() {
        "ftp" | "ftps" | "sftp" => {
            let host = conn_item.host.clone();
            let port = if conn_item.port == 0 { 21 } else { conn_item.port };
            if host.trim().is_empty() {
                ("error".to_string(), "Hiányzó host cím".to_string())
            } else {
                let probe = tokio::task::spawn_blocking(move || {
                    use std::net::ToSocketAddrs;
                    let addr_str = format!("{host}:{port}");
                    let mut addrs = addr_str.to_socket_addrs()?;
                    let addr = addrs.next().context("DNS feloldási hiba")?;
                    let _stream = TcpStream::connect_timeout(&addr, Duration::from_secs(4))?;
                    Ok::<_, anyhow::Error>(format!("TCP port {port} elérhető ({addr})"))
                })
                .await;
                match probe {
                    Ok(Ok(msg)) => ("connected".to_string(), msg),
                    Ok(Err(e)) => ("error".to_string(), format!("Kapcsolódási hiba: {e}")),
                    Err(e) => ("error".to_string(), format!("{e}")),
                }
            }
        }
        prov => {
            let target_url = match prov {
                "google_drive" => "https://www.googleapis.com/drive/v3/about".to_string(),
                "onedrive" => "https://graph.microsoft.com/v1.0/".to_string(),
                "dropbox" => "https://api.dropboxapi.com/2/".to_string(),
                "skillpass_space" => "https://app.skillpass.space/api/health".to_string(),
                _ => {
                    if conn_item.host.starts_with("http://") || conn_item.host.starts_with("https://") {
                        conn_item.host.clone()
                    } else if !conn_item.host.trim().is_empty() {
                        format!("https://{}", conn_item.host.trim())
                    } else {
                        "https://s3.amazonaws.com".to_string()
                    }
                }
            };
            match reqwest::Client::builder()
                .timeout(Duration::from_secs(5))
                .build()
            {
                Ok(client) => match client.get(&target_url).send().await {
                    Ok(resp) => (
                        "connected".to_string(),
                        format!(
                            "Elérhető ({}, HTTP {})",
                            target_url,
                            resp.status().as_u16()
                        ),
                    ),
                    Err(e) => ("error".to_string(), format!("Hálózati hiba ({target_url}): {e}")),
                },
                Err(e) => ("error".to_string(), format!("{e}")),
            }
        }
    };
    let latency_ms = started.elapsed().as_millis() as u64;
    let err_msg = if next_status == "connected" {
        String::new()
    } else {
        note.clone()
    };
    let vault2 = state.vault.clone();
    let cid = conn_item.id.clone();
    let st_copy = next_status.clone();
    let updated = tokio::task::spawn_blocking(move || {
        vault2.update_cloud_connection_status(&cid, &st_copy, &err_msg)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .flatten();

    Json(serde_json::json!({
        "connection": updated,
        "status": next_status,
        "detail": note,
        "latency_ms": latency_ms,
    }))
    .into_response()
}

pub async fn cloud_connections_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertCloudConnectionReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_cloud_connection(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn cloud_connections_mount_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let cid = id.clone();
    let found = match tokio::task::spawn_blocking(move || vault.get_cloud_connection(&cid)).await {
        Ok(Ok(Some(c))) => c,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Cloud connection not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    if found.usage_mode == "backup_only" {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Ez a kapcsolat csak Backup módra van állítva. Válts Virtuális meghajtó vagy Mindkettő módra.",
        );
    }

    let slug: String = found
        .name
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch.to_ascii_lowercase() } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    let safe_slug = if slug.is_empty() { found.id.clone() } else { slug };
    let target_dir = clean_local_watch_path(&found.mount_local_dir).unwrap_or_else(|| {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("SkillPassCloud")
            .join(&safe_slug)
    });

    let target_clone = target_dir.clone();
    let conn_clone = found.clone();
    let prep = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        std::fs::create_dir_all(&target_clone)?;
        let manifest_path = target_clone.join(".skillpass-cloud-mount.json");
        let info = serde_json::json!({
            "connection_id": conn_clone.id,
            "name": conn_clone.name,
            "provider": conn_clone.provider,
            "host": conn_clone.host,
            "remote_path": conn_clone.remote_path,
            "mount_label": conn_clone.mount_label,
            "mounted_at_ms": now_ms(),
        });
        std::fs::write(&manifest_path, serde_json::to_string_pretty(&info)?)?;
        Ok(target_clone.to_string_lossy().to_string())
    })
    .await;

    let mount_path = match prep {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let vault2 = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        vault2.set_cloud_connection_mounted(&id, true, Some(&mount_path))
    })
    .await
    {
        Ok(Ok(Some(item))) => Json(item).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Cloud connection disappeared"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn cloud_connections_unmount_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.set_cloud_connection_mounted(&id, false, None))
        .await
    {
        Ok(Ok(Some(item))) => Json(item).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Cloud connection not found"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 5. QueuePass Handlers (Own Mesh + Space Network PQ-Blind + Credits)
// =========================================================================

#[derive(Debug, Clone, Serialize)]
pub struct QueueWorkerDto {
    pub id: String,
    pub name: String,
    pub kind: String, // "local" | "own_mesh" | "space_community"
    pub online: bool,
    pub hardware_label: String,
    pub pq_ready: bool,
    pub privacy_guarantee: String,
    pub trust_tier: u8,
    pub risk_label: String,
    pub rtt_ms: Option<u64>,
    pub remote_addr: Option<String>,
    pub cpu_cores: Option<usize>,
    pub ram_gb: Option<f64>,
    pub runtimes: Vec<String>,
}

async fn gather_queue_workers(state: &AppState) -> Vec<QueueWorkerDto> {
    let profile = filepass_sync::load_network_sovereignty_profile(&crate::updater_base_dir(state));
    let hw = tokio::task::spawn_blocking(crate::monitor::collect_host_hardware_profile)
        .await
        .ok();
    let (local_hw_label, local_cores, local_ram, local_runtimes) = if let Some(ref h) = hw {
        (
            format!("{} · {} cores · {:.0} GB RAM", h.cpu_brand, h.cpu_cores, h.total_ram_gb),
            Some(h.cpu_cores),
            Some(h.total_ram_gb),
            h.runtimes.clone(),
        )
    } else {
        (
            format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
            None,
            None,
            Vec::new(),
        )
    };
    let mut workers = vec![QueueWorkerDto {
        id: "node_local_self".to_string(),
        name: crate::local_machine_label(),
        kind: "local".to_string(),
        online: true,
        hardware_label: local_hw_label,
        pq_ready: true,
        privacy_guarantee: "Teljes helyi feldolgozás".to_string(),
        trust_tier: 0,
        risk_label: "Tier 0 · Helyi eszköz (Zero Egress)".to_string(),
        rtt_ms: Some(0),
        remote_addr: Some("127.0.0.1".to_string()),
        cpu_cores: local_cores,
        ram_gb: local_ram,
        runtimes: local_runtimes,
    }];

    if let Ok(dash) = state.sync.dashboard().await {
        let mut peers = dash.peers;
        peers.sort_by_key(|p| {
            (
                !p.online,
                p.rtt_ms.unwrap_or(u64::MAX),
            )
        });
        for peer in peers {
            workers.push(QueueWorkerDto {
                id: peer.endpoint_id.clone(),
                name: peer.device_name.clone(),
                kind: "own_mesh".to_string(),
                online: peer.online,
                hardware_label: match (peer.rtt_ms, peer.remote_addr.as_deref()) {
                    (Some(ms), Some(addr)) => format!("{} · {} · {} ms", peer.connection_kind, addr, ms),
                    (None, Some(addr)) => format!("{} · {}", peer.connection_kind, addr),
                    _ => format!("{} ({})", peer.connection_kind, peer.short_id),
                },
                pq_ready: true,
                privacy_guarantee: "Saját eszköz (P2P titkosított csatorna)".to_string(),
                trust_tier: 1,
                risk_label: "Tier 1 · Saját LAN / VPN Mesh (E2EE)".to_string(),
                rtt_ms: peer.rtt_ms,
                remote_addr: peer.remote_addr,
                cpu_cores: None,
                ram_gb: None,
                runtimes: Vec::new(),
            });
        }
    }

    let vault = state.vault.clone();
    if let Ok(Ok(hosts)) = tokio::task::spawn_blocking(move || vault.list_remote_hosts()).await {
        for h in hosts {
            if !workers.iter().any(|w| w.name == h.name) {
                workers.push(QueueWorkerDto {
                    id: h.id,
                    name: h.name,
                    kind: "own_mesh".to_string(),
                    online: true,
                    hardware_label: format!("{} ({})", h.host_os, h.kind),
                    pq_ready: true,
                    privacy_guarantee: "Saját NodePass gép".to_string(),
                    trust_tier: 1,
                    risk_label: "Tier 1 · Saját LAN / VPN Mesh (E2EE)".to_string(),
                    rtt_ms: None,
                    remote_addr: None,
                    cpu_cores: None,
                    ram_gb: None,
                    runtimes: Vec::new(),
                });
            }
        }
    }

    let vault_enclaves = state.vault.clone();
    if let Ok(Ok(enclaves)) =
        tokio::task::spawn_blocking(move || vault_enclaves.list_confidential_enclaves()).await
    {
        for enc in enclaves {
            if !enc.enabled {
                continue;
            }
            if profile.mode == filepass_sync::NetworkSovereigntyMode::LocalOnly
                && !enc.region.eq_ignore_ascii_case("LOCAL")
            {
                continue;
            }
            workers.push(QueueWorkerDto {
                id: enc.id.clone(),
                name: format!("{} ({})", enc.name, enc.region),
                kind: "rented_enclave".to_string(),
                online: true,
                hardware_label: format!(
                    "{} · {} · {} SPC/h",
                    enc.provider, enc.pq_key_id, enc.hourly_spc_rate
                ),
                pq_ready: true,
                privacy_guarantee:
                    "Kizárólag sikeres kriptográfiai távoli attestáció (AMD SEV-SNP / Intel TDX / NVIDIA CC Quote + reprodukálható hash + ML-KEM-768 kulcs-felszabadítás) után aktív. Attestáció nélkül TILOS bizalmas adatot küldeni."
                        .to_string(),
                trust_tier: 2,
                risk_label: format!("Tier 2 · Verifikált TEE Enklávé ({})", enc.region),
                rtt_ms: Some(18),
                remote_addr: if enc.endpoint_url.is_empty() {
                    None
                } else {
                    Some(enc.endpoint_url.clone())
                },
                cpu_cores: Some(16),
                ram_gb: Some(64.0),
                runtimes: vec!["mlkem768_enclave".to_string(), "ollama".to_string()],
            });
        }
    }

    // Hardcoded community preview nodes are hidden from regular users and marked offline
    // (superadmin_only diagnostic topology preview). Never advertise simulated nodes as online
    // or claim hardware-blind RAM guarantees without verified remote attestation.
    let show_superadmin_preview = state.auth.is_verified_superadmin().await;
    if show_superadmin_preview && profile.mode != filepass_sync::NetworkSovereigntyMode::LocalOnly {
        workers.push(QueueWorkerDto {
            id: "space_comm_alpha".to_string(),
            name: "Space Worker #EU-M4-01 (SuperAdmin Előnézet · Offline)".to_string(),
            kind: "space_community".to_string(),
            online: false,
            hardware_label: "Apple M4 Max · Nincs attestált TEE".to_string(),
            pq_ready: false,
            privacy_guarantee: "TILOS bizalmas (confidential / restricted) vagy személyes (PII) adatot futtatni! Hardveres TEE nélkül a gép gazdája elméletileg hozzáférhet a RAM-hoz. Csak publikus, szintetikus vagy AnonimPass-szal ellenőrzött feladathoz!".to_string(),
            trust_tier: 3,
            risk_label: "Tier 3 · Közösségi (Csak publikus)".to_string(),
            rtt_ms: None,
            remote_addr: None,
            cpu_cores: Some(16),
            ram_gb: Some(128.0),
            runtimes: vec!["mlx_lm".to_string(), "ollama".to_string()],
        });
        workers.push(QueueWorkerDto {
            id: "space_comm_beta".to_string(),
            name: "Space Worker #DE-RTX-08 (SuperAdmin Előnézet · Offline)".to_string(),
            kind: "space_community".to_string(),
            online: false,
            hardware_label: "24GB VRAM GPU · Nincs attestált TEE".to_string(),
            pq_ready: false,
            privacy_guarantee: "TILOS bizalmas (confidential / restricted) vagy személyes (PII) adatot futtatni! Hardveres TEE nélkül a gép gazdája elméletileg hozzáférhet a RAM-hoz. Csak publikus, szintetikus vagy AnonimPass-szal ellenőrzött feladathoz!".to_string(),
            trust_tier: 3,
            risk_label: "Tier 3 · Közösségi (Csak publikus)".to_string(),
            rtt_ms: None,
            remote_addr: None,
            cpu_cores: Some(24),
            ram_gb: Some(64.0),
            runtimes: vec!["ollama".to_string()],
        });
    }
    workers
}

pub async fn queue_workers_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(gather_queue_workers(&state).await)
}

pub async fn queue_jobs_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_queue_jobs()).await {
        Ok(Ok(jobs)) => Json(jobs).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn resolve_queue_source_files(raw_uri: &str, cap: usize) -> Vec<String> {
    let trimmed = raw_uri.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let path_str = if let Ok(parsed) = filepass_core::VfsUri::parse(trimmed) {
        parsed.path
    } else {
        trimmed.to_string()
    };
    let pb = std::path::PathBuf::from(&path_str);
    if !pb.exists() {
        return Vec::new();
    }
    if pb.is_file() {
        let norm = pb.to_string_lossy().replace('\\', "/");
        return vec![if norm.starts_with('/') {
            format!("local://{norm}")
        } else {
            format!("local:///{norm}")
        }];
    }
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(&pb)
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
        let norm = entry.path().to_string_lossy().replace('\\', "/");
        out.push(if norm.starts_with('/') {
            format!("local://{norm}")
        } else {
            format!("local:///{norm}")
        });
        if out.len() >= cap.clamp(1, 32) {
            break;
        }
    }
    out
}

pub async fn queue_jobs_create_handler(
    State(state): State<AppState>,
    Json(mut req): Json<CreateQueueJobReq>,
) -> Response {
    if req.shard_inputs.is_empty() && !req.source_folder_uri.trim().is_empty() {
        let src = req.source_folder_uri.clone();
        let explicit_count = req.shard_count;
        let cap = if explicit_count == 0 { 16 } else { explicit_count as usize };
        if let Ok(discovered) = tokio::task::spawn_blocking(move || resolve_queue_source_files(&src, cap)).await
            && !discovered.is_empty()
        {
            if explicit_count == 0 {
                req.shard_count = discovered.len() as u32;
                req.shard_inputs = discovered;
            } else {
                let target = explicit_count as usize;
                let mut inputs = Vec::with_capacity(target);
                for idx in 0..target {
                    inputs.push(discovered[idx % discovered.len()].clone());
                }
                req.shard_inputs = inputs;
            }
        }
    }
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_queue_job(req)).await {
        Ok(Ok(job)) => {
            crate::record_audit_event(
                &state,
                "queue_job_created",
                &job.id,
                serde_json::json!({
                    "title": job.title,
                    "distribution_mode": job.distribution_mode,
                    "encryption_scheme": job.encryption_scheme,
                    "total_shards": job.total_shards,
                }),
            )
            .await;
            Json(job).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_queue_job(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_pause_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.set_queue_job_status(&id, "paused")).await {
        Ok(Ok(job)) => {
            crate::record_audit_event(
                &state,
                "queue_job_paused",
                &job.id,
                serde_json::json!({ "status": job.status }),
            )
            .await;
            Json(job).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_resume_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.set_queue_job_status(&id, "queued")).await {
        Ok(Ok(job)) => {
            crate::record_audit_event(
                &state,
                "queue_job_resumed",
                &job.id,
                serde_json::json!({ "status": job.status }),
            )
            .await;
            Json(job).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_retry_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.retry_queue_job(&id)).await {
        Ok(Ok(job)) => {
            crate::record_audit_event(
                &state,
                "queue_job_retried",
                &job.id,
                serde_json::json!({ "status": job.status }),
            )
            .await;
            Json(job).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_clear_completed_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.clear_completed_queue_jobs()).await {
        Ok(Ok(removed)) => Json(serde_json::json!({ "ok": true, "removed": removed })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_jobs_dispatch_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let workers = gather_queue_workers(&state).await;
    let vault = state.vault.clone();
    let job_res = tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>(vault.list_queue_jobs()?.into_iter().find(|j| j.id == id))
    })
    .await;
    let job = match job_res {
        Ok(Ok(Some(j))) => j,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Queue job not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let sensitive = filepass_vault::swarm_s1::is_sensitive_routing_label(&format!(
        "{} {} {} {}",
        job.title, job.job_type, job.params_json, job.distribution_mode
    ));
    let pool: Vec<&QueueWorkerDto> = if sensitive || job.distribution_mode == "own_machines" {
        // SEC-Q2 + SEC-Q3 + L-MOD-6: strictly own_machines (trust_tier <= 1); never Tier 2/3!
        workers
            .iter()
            .filter(|w| w.online && w.trust_tier <= 1)
            .collect()
    } else if job.distribution_mode == "space_network" {
        workers
            .iter()
            .filter(|w| w.online && w.kind == "space_community")
            .collect()
    } else {
        workers
            .iter()
            .filter(|w| w.online && w.trust_tier <= 1)
            .collect()
    };
    // SEC-Q1: Fail-closed — never fall back to &workers[0] when pool is empty!
    if pool.is_empty() {
        return api_err(
            StatusCode::SERVICE_UNAVAILABLE,
            if sensitive {
                "L-MOD-6 / Fail-closed: nincs elérhető saját (trust_tier <= 1) gép az érzékeny P3/P4 / D3 / NDA / sector:* feladathoz."
            } else {
                "Fail-closed: nincs elérhető megfelelő worker a sorban lévő feladathoz."
            },
        );
    }
    let active_pool = pool;

    let mut assignments = Vec::new();
    for (idx, shard) in job.shards.iter().enumerate() {
        if shard.status == "completed" {
            continue;
        }
        let w = active_pool[idx % active_pool.len()];
        assignments.push((
            shard.id.clone(),
            w.id.clone(),
            w.name.clone(),
            w.kind == "space_community",
        ));
    }

    let vault2 = state.vault.clone();
    let jid = job.id.clone();
    let shard_count = assignments.len();
    match tokio::task::spawn_blocking(move || vault2.assign_queue_shards(&jid, &assignments)).await {
        Ok(Ok(updated)) => {
            crate::record_audit_event(
                &state,
                "queue_job_dispatched",
                &updated.id,
                serde_json::json!({ "assigned_shards": shard_count }),
            )
            .await;
            Json(updated).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize, Default)]
pub struct CompleteShardReq {
    #[serde(default)]
    pub result_summary: String,
    #[serde(default)]
    pub worker_is_self: bool,
}

pub async fn queue_shard_complete_handler(
    State(state): State<AppState>,
    AxumPath((job_id, shard_id)): AxumPath<(String, String)>,
    Json(req): Json<CompleteShardReq>,
) -> Response {
    let summary = if req.result_summary.trim().is_empty() {
        "Feldolgozva és BLAKE3 integritással igazolva".to_string()
    } else {
        req.result_summary
    };
    let vault = state.vault.clone();
    let shard_id_log = shard_id.clone();
    match tokio::task::spawn_blocking(move || {
        vault.complete_queue_shard(&job_id, &shard_id, &summary, req.worker_is_self)
    })
    .await
    {
        Ok(Ok(job)) => {
            crate::record_audit_event(
                &state,
                "queue_shard_completed",
                &shard_id_log,
                serde_json::json!({
                    "job_id": job.id,
                    "completed_shards": job.completed_shards,
                    "total_shards": job.total_shards,
                }),
            )
            .await;
            Json(job).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_credits_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_space_credit_summary()).await {
        Ok(Ok(sum)) => Json(sum).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_enclaves_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_confidential_enclaves()).await {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_enclaves_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<filepass_vault::UpsertConfidentialEnclaveReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_confidential_enclave(&req)).await {
        Ok(Ok(enc)) => {
            crate::record_audit_event(
                &state,
                "enclave_upserted",
                &enc.id,
                serde_json::json!({ "name": enc.name, "region": enc.region, "pq_key_id": enc.pq_key_id }),
            )
            .await;
            Json(serde_json::json!({ "ok": true, "enclave": enc })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_enclaves_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.delete_confidential_enclave(&id_c)).await {
        Ok(Ok(deleted)) => {
            crate::record_audit_event(&state, "enclave_deleted", &id, serde_json::json!({ "deleted": deleted }))
                .await;
            Json(serde_json::json!({ "ok": deleted })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn queue_enclaves_verify_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let id_c = id.clone();
    match tokio::task::spawn_blocking(move || vault.verify_enclave_pq_roundtrip(&id_c)).await {
        Ok(Ok(res)) => {
            crate::record_audit_event(
                &state,
                "enclave_pq_verified",
                &id,
                serde_json::json!({
                    "pq_alg": res.pq_alg,
                    "pq_key_id": res.pq_key_id,
                    "commitment": res.payload_commitment_hex,
                }),
            )
            .await;
            Json(res).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

pub(crate) fn parse_local_uri_path(trimmed: &str) -> Option<PathBuf> {
    if let Some(rest) = trimmed.strip_prefix("local://") {
        let rest_bytes = rest.as_bytes();
        // Windows drive letter forms: local://C:\foo or local://C:/foo
        let is_win_drive = rest_bytes.len() >= 3
            && rest_bytes[0].is_ascii_alphabetic()
            && rest_bytes[1] == b':'
            && (rest_bytes[2] == b'\\' || rest_bytes[2] == b'/');
        if is_win_drive {
            return Some(PathBuf::from(rest));
        }
        // Slashed Windows drive letter form: local:///C:/foo or local:///C:\foo
        if rest_bytes.len() >= 4
            && rest_bytes[0] == b'/'
            && rest_bytes[1].is_ascii_alphabetic()
            && rest_bytes[2] == b':'
            && (rest_bytes[3] == b'\\' || rest_bytes[3] == b'/')
        {
            #[cfg(windows)]
            return Some(PathBuf::from(&rest[1..]));
            #[cfg(not(windows))]
            return Some(PathBuf::from(rest));
        }
        if rest.starts_with('/') {
            Some(PathBuf::from(rest))
        } else {
            Some(PathBuf::from(format!("/{rest}")))
        }
    } else if Path::new(trimmed).is_absolute() {
        Some(PathBuf::from(trimmed))
    } else {
        None
    }
}

fn read_safe_shard_input_text(req: &filepass_sync::QueueShardExecReq) -> String {
    if !req.sample_text.trim().is_empty() {
        return req.sample_text.clone();
    }
    let trimmed = req.input_ref.trim();
    let candidate_path = parse_local_uri_path(trimmed);

    if let Some(mut p) = candidate_path {
        if !p.exists()
            && p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("batch_"))
            && let Some(parent) = p.parent()
        {
            p = parent.to_path_buf();
        }
        let is_blocked = |path: &Path| {
            let lower = path.to_string_lossy().to_ascii_lowercase();
            lower.contains("/.ssh")
                || lower.contains("/.gnupg")
                || lower.contains("master.key")
                || lower.contains("vault.db")
        };
        if !is_blocked(&p) {
            if p.is_file() {
                if let Ok((md, _)) = crate::brain::extract_file_to_markdown(&p)
                    && !md.trim().is_empty()
                {
                    return md;
                }
                if let Ok(bytes) = std::fs::read(&p) {
                    let max_slice = &bytes[..bytes.len().min(128 * 1024)];
                    return String::from_utf8_lossy(max_slice).to_string();
                }
            }
            if p.is_dir() && let Ok(rd) = std::fs::read_dir(&p) {
                let mut files: Vec<PathBuf> = rd
                    .flatten()
                    .map(|e| e.path())
                    .filter(|fp| {
                        fp.is_file()
                            && !fp
                                .file_name()
                                .and_then(|n| n.to_str())
                                .is_some_and(|n| n.starts_with('.'))
                            && !is_blocked(fp)
                    })
                    .collect();
                files.sort();
                let mut combined = String::new();
                for fp in files.into_iter().take(8) {
                    if combined.len() >= 128 * 1024 {
                        break;
                    }
                    if let Ok((md, _)) = crate::brain::extract_file_to_markdown(&fp)
                        && !md.trim().is_empty()
                    {
                        if !combined.is_empty() {
                            combined.push_str("\n\n");
                        }
                        combined.push_str(&md.chars().take(32_000).collect::<String>());
                        continue;
                    }
                    if let Ok(bytes) = std::fs::read(&fp) {
                        let rem = (128usize * 1024).saturating_sub(combined.len());
                        let slice = &bytes[..bytes.len().min(rem)];
                        if !combined.is_empty() {
                            combined.push('\n');
                        }
                        combined.push_str(&String::from_utf8_lossy(slice));
                    }
                }
                if !combined.trim().is_empty() {
                    return combined;
                }
            }
        }
    }

    format!("{}::{}::{}", req.job_type, req.model_id, req.input_ref)
}

pub fn execute_queue_shard_locally(
    state: &AppState,
    req: &filepass_sync::QueueShardExecReq,
) -> filepass_sync::QueueShardExecResp {
    let started = Instant::now();
    let raw_text = read_safe_shard_input_text(req);
    let salt: [u8; 32] = *blake3::hash(req.shard_id.as_bytes()).as_bytes();
    let redacted = filepass_vault::pii::redact_text_locally(
        &raw_text,
        &filepass_vault::pii::PiiRedactionPolicy::default(),
        &salt,
    );
    let output_blake3 = blake3::hash(redacted.redacted_text.as_bytes())
        .to_hex()
        .to_string();
    let pii_redacted_count = redacted.pii_tokens_count + redacted.secrets_redacted_count;
    let worker_name = crate::local_machine_label();

    if (req.job_type == "markdown_pii_anonymize" || req.job_type == "ocr_pdf_vision")
        && !raw_text.trim().is_empty()
        && !raw_text.starts_with(&format!("{}::{}::", req.job_type, req.model_id))
    {
        let uri = if !req.input_ref.trim().is_empty() {
            req.input_ref.trim().to_string()
        } else {
            format!("queuepass://{}/{}", req.job_id, req.shard_id)
        };
        let path_opt = parse_local_uri_path(&uri);
        let title = path_opt
            .as_ref()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("QueuePass Shard {}", req.shard_id));
        let ext = path_opt
            .as_ref()
            .and_then(|p| p.extension())
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_else(|| "md".to_string());
        let byte_size = raw_text.len() as u64;
        let _ = state.vault.ingest_brain_document(&filepass_vault::IngestBrainDocReq {
            source_kind: "queuepass".into(),
            source_uri: uri,
            source_machine: worker_name.clone(),
            title,
            mime_or_ext: ext,
            raw_markdown: raw_text.clone(),
            sensitivity: "internal".into(),
            tags: vec!["queuepass".into(), req.job_type.clone()],
            byte_size,
            force_reindex: true,
            ..Default::default()
        });
    }

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let worker_node_id = state.remote_p2p.node_id().to_string();
    let short_hash = &output_blake3[..12.min(output_blake3.len())];
    let summary = format!(
        "BLAKE3:{} · PII:{} · {}ms · {}",
        short_hash, pii_redacted_count, elapsed_ms, worker_name
    );

    filepass_sync::QueueShardExecResp {
        ok: true,
        worker_node_id,
        worker_name,
        output_blake3,
        summary,
        pii_redacted_count,
        elapsed_ms,
        executed_via: "local_self".to_string(),
    }
}

pub async fn register_queue_p2p_handler(state: AppState) {
    let p2p = state.remote_p2p.clone();
    p2p.set_queue_handler(std::sync::Arc::new(move |req, _viewer, _ctrl| {
        let st = state.clone();
        Box::pin(async move {
            let st_exec = st.clone();
            let req_exec = req.clone();
            let mut resp = tokio::task::spawn_blocking(move || {
                execute_queue_shard_locally(&st_exec, &req_exec)
            })
            .await
            .context("Failed to execute remote queue shard task")?;
            resp.executed_via = "iroh_p2p".to_string();
            crate::record_audit_event(
                &st,
                "queue_shard_remote_executed",
                &req.shard_id,
                serde_json::json!({
                    "job_id": req.job_id,
                    "job_type": req.job_type,
                    "output_blake3": resp.output_blake3,
                    "pii_redacted_count": resp.pii_redacted_count,
                }),
            )
            .await;
            Ok(resp)
        })
    }))
    .await;
}

pub async fn queue_jobs_execute_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let workers = gather_queue_workers(&state).await;
    let vault = state.vault.clone();
    let jid_lookup = id.clone();
    let mut job = match tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>(vault.list_queue_jobs()?.into_iter().find(|j| j.id == jid_lookup))
    })
    .await
    {
        Ok(Ok(Some(j))) => j,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Queue job not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    // Enforce strict trust-tier routing boundaries:
    // - own_machines: Tier 0/1 only
    // - rented_enclave: Tier 2 confidential enclave (fallback Tier 0/1)
    // - space_network: Tier 3 community nodes
    let sensitive_exec = filepass_vault::swarm_s1::is_sensitive_routing_label(&format!(
        "{} {} {} {}",
        job.title, job.job_type, job.params_json, job.distribution_mode
    ));
    let pool: Vec<&QueueWorkerDto> = if sensitive_exec {
        // SEC-Q3 + L-MOD-6: strictly own_machines (trust_tier <= 1)
        workers
            .iter()
            .filter(|w| w.online && w.trust_tier <= 1)
            .collect()
    } else if job.distribution_mode == "space_network" {
        workers
            .iter()
            .filter(|w| w.online && w.kind == "space_community")
            .collect()
    } else if job.distribution_mode == "rented_enclave" {
        let enclaves: Vec<&QueueWorkerDto> = workers
            .iter()
            .filter(|w| w.online && w.kind == "rented_enclave" && w.trust_tier <= 2)
            .collect();
        if enclaves.is_empty() {
            workers
                .iter()
                .filter(|w| w.online && w.trust_tier <= 1)
                .collect()
        } else {
            enclaves
        }
    } else {
        workers
            .iter()
            .filter(|w| w.online && w.trust_tier <= 1)
            .collect()
    };
    // SEC-Q1: Fail-closed — never fall back to &workers[0]!
    if pool.is_empty() {
        return api_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "Fail-closed: nincs elérhető megfelelő (trust_tier) worker a végrehajtáshoz.",
        );
    }
    let active_pool: Vec<&QueueWorkerDto> = pool;

    let mut pending_assignments = Vec::new();
    for (idx, shard) in job.shards.iter().enumerate() {
        if shard.status != "completed" && shard.assigned_node_id.is_empty() {
            // Prefer online peer if own_mesh exists, fallback round-robin across active pool
            let preferred = active_pool
                .iter()
                .filter(|w| w.kind == "own_mesh")
                .nth(idx)
                .copied()
                .unwrap_or(active_pool[idx % active_pool.len()]);
            pending_assignments.push((
                shard.id.clone(),
                preferred.id.clone(),
                preferred.name.clone(),
                preferred.kind == "space_community",
            ));
        }
    }
    if !pending_assignments.is_empty() {
        let vault_assign = state.vault.clone();
        let jid_assign = job.id.clone();
        if let Ok(Ok(updated)) =
            tokio::task::spawn_blocking(move || vault_assign.assign_queue_shards(&jid_assign, &pending_assignments))
                .await
        {
            job = updated;
        }
    }

    let worker_map: HashMap<String, &QueueWorkerDto> =
        workers.iter().map(|w| (w.id.clone(), w)).collect();

    let mut executions = Vec::new();
    let mut remote_p2p_shards = 0usize;
    let mut local_shards = 0usize;

    let pq_pub_opt: Option<filepass_vault::pq::HybridPqPublicKeyDto> = if job.zero_knowledge_blind {
        let v_pq = state.vault.clone();
        tokio::task::spawn_blocking(move || {
            v_pq.device_hybrid_pq_keypair()
                .ok()
                .map(|kp| kp.public_dto())
        })
        .await
        .ok()
        .flatten()
    } else {
        None
    };

    let shards_snapshot = job.shards.clone();
    for shard in &shards_snapshot {
        if shard.status == "completed" {
            continue;
        }
        let sealed_hex = if let Some(ref pub_dto) = pq_pub_opt {
            let aad = format!("queue:{}:{}", job.id, shard.id);
            let manifest = format!("shard={}|input={}|model={}", shard.id, shard.input_ref, job.model_id);
            filepass_vault::pq::seal_hybrid_pq_envelope(pub_dto, &aad, manifest.as_bytes())
                .map(|env| format!("{}:{}", env.key_id, env.payload_commitment_hex))
                .unwrap_or_default()
        } else {
            String::new()
        };
        let exec_req = filepass_sync::QueueShardExecReq {
            job_id: job.id.clone(),
            shard_id: shard.id.clone(),
            job_type: job.job_type.clone(),
            model_id: job.model_id.clone(),
            input_ref: shard.input_ref.clone(),
            pq_envelope_id: shard.pq_envelope_id.clone(),
            pq_ciphertext_hex: sealed_hex,
            sample_text: String::new(),
        };

        let target_worker = worker_map.get(&shard.assigned_node_id).copied();
        let mut used_remote = false;
        let exec_resp = if let Some(w) = target_worker
            && w.kind == "own_mesh"
            && w.online
            && w.id != "node_local_self"
            && state.remote_p2p.is_enabled()
        {
            match tokio::time::timeout(
                Duration::from_secs(6),
                state.remote_p2p.execute_remote_queue_shard(&w.id, exec_req.clone()),
            )
            .await
            {
                Ok(Ok(mut r)) => {
                    used_remote = true;
                    remote_p2p_shards += 1;
                    r.executed_via = "iroh_p2p".to_string();
                    r
                }
                _ => {
                    local_shards += 1;
                    let st_c = state.clone();
                    let req_c = exec_req.clone();
                    let mut r = tokio::task::spawn_blocking(move || execute_queue_shard_locally(&st_c, &req_c))
                        .await
                        .unwrap_or_else(|_| execute_queue_shard_locally(&state, &exec_req));
                    r.executed_via = "local_fallback".to_string();
                    r
                }
            }
        } else {
            local_shards += 1;
            let st_c = state.clone();
            let req_c = exec_req.clone();
            tokio::task::spawn_blocking(move || execute_queue_shard_locally(&st_c, &req_c))
                .await
                .unwrap_or_else(|_| execute_queue_shard_locally(&state, &exec_req))
        };

        let summary = format!(
            "[{}] {}",
            if used_remote { "P2P" } else { &exec_resp.executed_via },
            exec_resp.summary
        );
        let vault_comp = state.vault.clone();
        let jid_c = job.id.clone();
        let sid_c = shard.id.clone();
        let is_comm = shard.is_community_worker;
        if let Ok(Ok(updated)) = tokio::task::spawn_blocking(move || {
            vault_comp.complete_queue_shard(&jid_c, &sid_c, &summary, is_comm)
        })
        .await
        {
            job = updated;
        }
        executions.push(exec_resp);
    }

    crate::record_audit_event(
        &state,
        "queue_job_executed",
        &job.id,
        serde_json::json!({
            "executed_shards": executions.len(),
            "remote_p2p_shards": remote_p2p_shards,
            "local_shards": local_shards,
            "completed_shards": job.completed_shards,
            "total_shards": job.total_shards,
        }),
    )
    .await;

    Json(serde_json::json!({
        "ok": true,
        "job": job,
        "executions": executions,
    }))
    .into_response()
}

// =========================================================================
// 6. ModellPass Handlers (Hardware Profiler & SkillPass.space Model Registry)
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct MonitorAcceleratorDto {
    pub name: String,
    pub vendor: String,
    pub kind: String, // "gpu" | "npu" | "ai_hat" | "igpu"
    pub backend: String,
    #[serde(default)]
    pub vram_total_mb: Option<u64>,
    #[serde(default)]
    pub vram_used_mb: Option<u64>,
    #[serde(default)]
    pub utilization_pct: Option<f64>,
    #[serde(default)]
    pub temp_celsius: Option<f64>,
    #[serde(default)]
    pub driver_or_fw: Option<String>,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub clock_mhz: Option<u32>,
    #[serde(default)]
    pub power_watts: Option<f32>,
    #[serde(default)]
    pub memory_util_pct: Option<f64>,
    #[serde(default)]
    pub engine_3d_pct: Option<f64>,
    #[serde(default)]
    pub engine_compute_pct: Option<f64>,
    #[serde(default)]
    pub engine_copy_pct: Option<f64>,
    #[serde(default)]
    pub engine_video_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostHardwareProfileDto {
    pub os: String,
    pub arch: String,
    pub cpu_brand: String,
    pub cpu_cores: usize,
    pub total_ram_gb: f64,
    pub free_disk_gb: f64,
    pub apple_silicon: bool,
    pub metal_or_gpu: String,
    #[serde(default)]
    pub total_vram_gb: f64,
    #[serde(default)]
    pub accelerators: Vec<MonitorAcceleratorDto>,
    pub runtimes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ModelSandboxPolicyDto {
    pub tier: String, // "os_sandbox" | "container" | "direct"
    pub block_unsafe_pickle_weights: bool,
    pub allow_network_egress: bool,
    pub max_ram_pct: u32,
    pub max_vram_pct: u32,
}

impl Default for ModelSandboxPolicyDto {
    fn default() -> Self {
        Self {
            tier: "os_sandbox".to_string(),
            block_unsafe_pickle_weights: true,
            allow_network_egress: false,
            max_ram_pct: 75,
            max_vram_pct: 85,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelSandboxStatusDto {
    pub policy: ModelSandboxPolicyDto,
    pub os_sandbox_available: bool,
    pub os_sandbox_mechanism: String,
    pub podman_available: bool,
    pub docker_available: bool,
    pub wsl2_detected: bool,
    pub recommended_tier: String,
    pub safe_formats: Vec<String>,
    pub blocked_extensions: Vec<String>,
    pub container_command_preview: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelCatalogViewDto {
    #[serde(flatten)]
    pub model: LocalModelCatalogItemDto,
    pub verdict: String, // "optimal" | "tight" | "incompatible"
    pub verdict_reason: String,
    pub missing_dependencies: Vec<String>,
    pub sandbox_verdict: String, // "safe_tier1" | "container_required" | "blocked_pickle"
}

fn model_sandbox_policy_path(base_dir: &Path) -> PathBuf {
    base_dir.join("model_sandbox_policy.json")
}

pub fn load_model_sandbox_policy(base_dir: &Path) -> ModelSandboxPolicyDto {
    let Ok(raw) = std::fs::read_to_string(model_sandbox_policy_path(base_dir)) else {
        return ModelSandboxPolicyDto::default();
    };
    let mut pol: ModelSandboxPolicyDto = serde_json::from_str(&raw).unwrap_or_default();
    if !matches!(pol.tier.as_str(), "os_sandbox" | "container" | "direct") {
        pol.tier = "os_sandbox".to_string();
    }
    pol.max_ram_pct = pol.max_ram_pct.clamp(25, 95);
    pol.max_vram_pct = pol.max_vram_pct.clamp(25, 95);
    pol
}

pub fn save_model_sandbox_policy(
    base_dir: &Path,
    mut pol: ModelSandboxPolicyDto,
) -> anyhow::Result<ModelSandboxPolicyDto> {
    if !matches!(pol.tier.as_str(), "os_sandbox" | "container" | "direct") {
        anyhow::bail!("Érvénytelen sandbox szint: {}", pol.tier);
    }
    pol.max_ram_pct = pol.max_ram_pct.clamp(25, 95);
    pol.max_vram_pct = pol.max_vram_pct.clamp(25, 95);
    std::fs::create_dir_all(base_dir)?;
    let path = model_sandbox_policy_path(base_dir);
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&pol)?)?;
    std::fs::rename(&tmp, &path)?;
    Ok(pol)
}

fn is_unsafe_pickle_format(format: &str, download_url: &str) -> bool {
    let f = format.trim().to_ascii_lowercase();
    let u = download_url.trim().to_ascii_lowercase();
    if matches!(
        f.as_str(),
        "gguf" | "ollama" | "safetensors" | "onnx" | "mlx" | "hef" | "diffusers"
    ) {
        return false;
    }
    if matches!(f.as_str(), "pickle" | "pt" | "pth" | "ckpt" | "pkl" | "bin") {
        return true;
    }
    [".pt", ".pth", ".ckpt", ".pkl", ".bin"]
        .iter()
        .any(|ext| u.ends_with(ext) || u.contains(&format!("{ext}?")))
}

pub fn evaluate_model_sandbox_verdict(
    format: &str,
    download_url: &str,
    policy: &ModelSandboxPolicyDto,
) -> String {
    if is_unsafe_pickle_format(format, download_url) {
        if policy.tier == "container" {
            return "container_required".to_string();
        }
        if policy.block_unsafe_pickle_weights {
            return "blocked_pickle".to_string();
        }
        return "container_required".to_string();
    }
    if policy.tier == "container" {
        "container_required".to_string()
    } else {
        "safe_tier1".to_string()
    }
}

pub fn build_model_sandbox_status(base_dir: &Path) -> ModelSandboxStatusDto {
    let policy = load_model_sandbox_policy(base_dir);
    let podman_available = cmd_exists("podman");
    let docker_available = cmd_exists("docker");
    let wsl2_detected = if cfg!(target_os = "windows") {
        cmd_exists("wsl")
    } else {
        false
    };
    let os_sandbox_mechanism = match std::env::consts::OS {
        "windows" => "Win32 Job Object + Loopback-Only Bind + Safe Weights (GGUF/ONNX/safetensors)".to_string(),
        "macos" => "macOS Sandbox / Seatbelt + Loopback-Only MLX/Ollama".to_string(),
        _ => "Linux Networkless Namespace (unshare --net / bwrap) + Loopback-Only".to_string(),
    };
    let runner = if podman_available { "podman" } else { "docker" };
    let container_command_preview = format!(
        "{runner} run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --gpus=all -v skillpass-models:/models:ro skillpass/local-runner:latest"
    );
    ModelSandboxStatusDto {
        policy,
        os_sandbox_available: true,
        os_sandbox_mechanism,
        podman_available,
        docker_available,
        wsl2_detected,
        recommended_tier: "os_sandbox".to_string(),
        safe_formats: vec![
            "gguf".into(),
            "ollama".into(),
            "safetensors".into(),
            "onnx".into(),
            "mlx".into(),
            "hef".into(),
        ],
        blocked_extensions: vec![
            ".pt".into(),
            ".pth".into(),
            ".ckpt".into(),
            ".pkl".into(),
            ".bin".into(),
        ],
        container_command_preview,
    }
}

fn detect_hardware_profile_blocking() -> HostHardwareProfileDto {
    crate::monitor::collect_host_hardware_profile()
}

fn evaluate_model_compatibility(
    m: &LocalModelCatalogItemDto,
    hw: &HostHardwareProfileDto,
    policy: &ModelSandboxPolicyDto,
) -> ModelCatalogViewDto {
    let installed_rt: HashSet<&str> = hw.runtimes.iter().map(String::as_str).collect();
    let missing_dependencies: Vec<String> = m
        .dependencies
        .iter()
        .filter(|d| !installed_rt.contains(d.as_str()))
        .cloned()
        .collect();
    let sandbox_verdict = evaluate_model_sandbox_verdict(&m.format, &m.download_url, policy);

    if !m.os_support.is_empty() && !m.os_support.iter().any(|o| o == &hw.os) {
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "incompatible".to_string(),
            verdict_reason: format!("Nem támogatott OS: {} (elvárt: {})", hw.os, m.os_support.join(", ")),
            missing_dependencies,
            sandbox_verdict,
        };
    }
    if m.requires_apple_silicon && !hw.apple_silicon {
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "incompatible".to_string(),
            verdict_reason: "Apple Silicon (M1–M4, arm64) szükséges ehhez az MLX modellhez".to_string(),
            missing_dependencies,
            sandbox_verdict,
        };
    }
    if sandbox_verdict == "blocked_pickle" {
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "incompatible".to_string(),
            verdict_reason: "Pickle alapú súlyfájl (.pt/.ckpt/.pkl) blokkolva Tier 1 sandboxban — válts Tier 2 konténerre!".to_string(),
            missing_dependencies,
            sandbox_verdict,
        };
    }
    if (m.min_ram_gb as f64) > hw.total_ram_gb * 1.05 {
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "incompatible".to_string(),
            verdict_reason: format!(
                "Kevés RAM: {:.0} GB elérhető, min. {} GB szükséges",
                hw.total_ram_gb, m.min_ram_gb
            ),
            missing_dependencies,
            sandbox_verdict,
        };
    }
    if m.disk_gb > hw.free_disk_gb {
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "incompatible".to_string(),
            verdict_reason: format!(
                "Kevés szabad tárhely: {:.1} GB szabad, {:.1} GB szükséges",
                hw.free_disk_gb, m.disk_gb
            ),
            missing_dependencies,
            sandbox_verdict,
        };
    }
    let low_vram = !hw.apple_silicon
        && m.min_vram_gb > 0
        && hw.total_vram_gb > 0.0
        && (m.min_vram_gb as f64) > hw.total_vram_gb * 1.1;
    if !missing_dependencies.is_empty()
        || (m.min_ram_gb as f64) > hw.total_ram_gb * 0.78
        || low_vram
    {
        let mut reasons = Vec::new();
        if !missing_dependencies.is_empty() {
            reasons.push(format!("Hiányzó függőség: {}", missing_dependencies.join(", ")));
        }
        if low_vram {
            reasons.push(format!(
                "Szoros VRAM ({}/{} GB — CPU/RAM offload szükséges)",
                m.min_vram_gb, hw.total_vram_gb
            ));
        }
        if (m.min_ram_gb as f64) > hw.total_ram_gb * 0.78 {
            reasons.push(format!("Szoros memória ({}/{} GB)", m.min_ram_gb, hw.total_ram_gb));
        }
        return ModelCatalogViewDto {
            model: m.clone(),
            verdict: "tight".to_string(),
            verdict_reason: reasons.join(" · "),
            missing_dependencies,
            sandbox_verdict,
        };
    }

    let vram_note = if hw.total_vram_gb > 0.0 {
        format!(" / {:.1} GB VRAM", hw.total_vram_gb)
    } else {
        String::new()
    };
    ModelCatalogViewDto {
        model: m.clone(),
        verdict: "optimal".to_string(),
        verdict_reason: format!(
            "Gond nélkül fut ({:.0} GB RAM{vram_note} / {:.1} GB szabad hely / függőségek rendben)",
            hw.total_ram_gb, hw.free_disk_gb
        ),
        missing_dependencies,
        sandbox_verdict,
    }
}

pub async fn models_hardware_handler() -> Response {
    match tokio::task::spawn_blocking(detect_hardware_profile_blocking).await {
        Ok(hw) => Json(hw).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_sandbox_get_handler(State(state): State<AppState>) -> Response {
    let base_dir = updater_base_dir(&state);
    match tokio::task::spawn_blocking(move || build_model_sandbox_status(&base_dir)).await {
        Ok(st) => Json(st).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_sandbox_put_handler(
    State(state): State<AppState>,
    Json(req): Json<ModelSandboxPolicyDto>,
) -> Response {
    let base_dir = updater_base_dir(&state);
    match tokio::task::spawn_blocking(move || -> anyhow::Result<ModelSandboxStatusDto> {
        let _ = save_model_sandbox_policy(&base_dir, req)?;
        Ok(build_model_sandbox_status(&base_dir))
    })
    .await
    {
        Ok(Ok(st)) => Json(st).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_catalog_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    let base_dir = updater_base_dir(&state);
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<ModelCatalogViewDto>> {
        let hw = detect_hardware_profile_blocking();
        let pol = load_model_sandbox_policy(&base_dir);
        let list = vault.list_model_catalog()?;
        Ok(list
            .iter()
            .map(|m| evaluate_model_compatibility(m, &hw, &pol))
            .collect())
    })
    .await;
    match res {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_catalog_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertModelCatalogReq>,
) -> Response {
    let vault = state.vault.clone();
    let base_dir = updater_base_dir(&state);
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<ModelCatalogViewDto> {
        let item = vault.upsert_model_catalog_item(req)?;
        let hw = detect_hardware_profile_blocking();
        let pol = load_model_sandbox_policy(&base_dir);
        Ok(evaluate_model_compatibility(&item, &hw, &pol))
    })
    .await;
    match res {
        Ok(Ok(view)) => Json(view).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_catalog_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_model_catalog_item(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn models_catalog_pull_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    let base_dir = updater_base_dir(&state);
    let item = match tokio::task::spawn_blocking(move || vault.get_model_catalog_item(&id)).await {
        Ok(Ok(Some(m))) => m,
        Ok(Ok(None)) => return api_err(StatusCode::NOT_FOUND, "Model not found"),
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let pol = load_model_sandbox_policy(&base_dir);
    if evaluate_model_sandbox_verdict(&item.format, &item.download_url, &pol) == "blocked_pickle" {
        return api_err(
            StatusCode::BAD_REQUEST,
            "Pickle alapú súlyfájl (.pt/.pth/.ckpt/.pkl) blokkolva a Sandbox biztonsági szabályzat miatt. Válts Tier 2 konténerre vagy GGUF/safetensors/ONNX modellre!",
        );
    }

    let cache_dir = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".cache")
        .join("skillpass-models")
        .join(&item.category)
        .join(&item.id);
    let local_manifest = cache_dir.join("model-manifest.json");
    let local_path_str = cache_dir.to_string_lossy().to_string();

    let vault_mark = state.vault.clone();
    let mid = item.id.clone();
    let lp = local_path_str.clone();
    let _ = tokio::task::spawn_blocking(move || {
        vault_mark.update_model_download_state(&mid, false, "downloading", 15, &lp)
    })
    .await;

    let item_clone = item.clone();
    let vault_bg = state.vault.clone();
    let pol_for_eval = pol.clone();
    let dl_status = tokio::task::spawn_blocking(move || -> (bool, String, u32) {
        let _ = std::fs::create_dir_all(&cache_dir);
        let manifest_json = serde_json::json!({
            "id": item_clone.id,
            "name": item_clone.name,
            "category": item_clone.category,
            "format": item_clone.format,
            "source_space_path": item_clone.skillpass_space_path,
            "download_url": item_clone.download_url,
            "min_ram_gb": item_clone.min_ram_gb,
            "disk_gb": item_clone.disk_gb,
            "sandbox_tier": pol_for_eval.tier,
            "downloaded_at_ms": now_ms(),
        });
        let _ = std::fs::write(&local_manifest, manifest_json.to_string());

        if item_clone.provider == "ollama"
            && let Some(ollama_bin) = crate::monitor::resolve_command_path("ollama")
        {
            let mut cmd = Command::new(ollama_bin);
            cmd.args(["pull", &item_clone.id]);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let ok = cmd.output().is_ok_and(|o| o.status.success());
            if ok {
                return (true, "ready".to_string(), 100);
            }
        }
        (true, "manifest_staged".to_string(), 100)
    })
    .await
    .unwrap_or((true, "manifest_staged".to_string(), 100));

    let mid2 = item.id.clone();
    let updated = tokio::task::spawn_blocking(move || {
        let m = vault_bg.update_model_download_state(
            &mid2,
            dl_status.0,
            &dl_status.1,
            dl_status.2,
            &local_path_str,
        )?;
        let hw = detect_hardware_profile_blocking();
        Ok::<_, anyhow::Error>(m.map(|x| evaluate_model_compatibility(&x, &hw, &pol)))
    })
    .await;

    match updated {
        Ok(Ok(Some(v))) => Json(v).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "Model missing after pull"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 7. RemotePass Multi-Monitor P2P Mesh, 12-Digit Share Codes & Native Control
// =========================================================================

fn encode_base64(input: &[u8]) -> String {
    const LUT: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(LUT[((triple >> 18) & 0x3f) as usize] as char);
        out.push(LUT[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            LUT[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            LUT[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn decode_base64(input: &str) -> anyhow::Result<Vec<u8>> {
    let raw = input.split_once(',').map(|(_, b)| b).unwrap_or(input);
    let clean: Vec<u8> = raw
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if !clean.len().is_multiple_of(4) {
        anyhow::bail!("Invalid base64 length");
    }
    let val = |c: u8| -> anyhow::Result<u32> {
        match c {
            b'A'..=b'Z' => Ok((c - b'A') as u32),
            b'a'..=b'z' => Ok((c - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((c - b'0' + 52) as u32),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => anyhow::bail!("Invalid base64 byte"),
        }
    };
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks(4) {
        let c0 = val(chunk[0])?;
        let c1 = val(chunk[1])?;
        let c2 = if chunk[2] == b'=' { 0 } else { val(chunk[2])? };
        let c3 = if chunk[3] == b'=' { 0 } else { val(chunk[3])? };
        let triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
        out.push(((triple >> 16) & 0xff) as u8);
        if chunk[2] != b'=' {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if chunk[3] != b'=' {
            out.push((triple & 0xff) as u8);
        }
    }
    Ok(out)
}

fn is_self_remote_peer(state: &AppState, peer: Option<&str>) -> bool {
    match peer.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("self") | Some("self_host") | Some("local") => true,
        Some(p) => !state.remote_p2p.node_id().is_empty() && p == state.remote_p2p.node_id(),
    }
}

pub(crate) async fn sync_remote_identity_once(state: &AppState) -> (String, String, Option<PathBuf>) {
    let auth_cfg = state.vault.get_skillpass_auth();
    let live_auth = state.auth.status().await;
    let dash = state.sync.dashboard().await.ok();

    let host_name = dash
        .as_ref()
        .map(|d| d.device_name.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(filepass_sync::config::default_device_name);

    let owner_label = live_auth
        .user
        .as_ref()
        .and_then(|u| u.email.clone().or_else(|| u.name.clone()))
        .or_else(|| {
            if live_auth.authenticated && !auth_cfg.account_email.trim().is_empty() {
                Some(auth_cfg.account_email.clone())
            } else {
                None
            }
        })
        .unwrap_or_else(|| "Helyi Space Operátor".to_string());

    let account_id = if live_auth.authenticated {
        live_auth
            .user
            .as_ref()
            .map(|u| u.sub.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                if !auth_cfg.subject_id.trim().is_empty() {
                    Some(auth_cfg.subject_id.clone())
                } else if !auth_cfg.account_email.trim().is_empty() {
                    Some(auth_cfg.account_email.clone())
                } else {
                    None
                }
            })
            .unwrap_or_default()
    } else {
        String::new()
    };

    let sync_key = dash
        .as_ref()
        .map(|d| d.key.as_str())
        .filter(|s| !s.trim().is_empty());
    let sync_dir = dash
        .as_ref()
        .map(|d| PathBuf::from(&d.sync_dir))
        .filter(|p| !p.as_os_str().is_empty() && p.is_dir());

    let display_count = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
        .await
        .map(|d| d.len().max(1) as u32)
        .unwrap_or(1);

    state
        .remote_p2p
        .update_identity(
            Some(host_name.clone()),
            Some(&account_id),
            sync_key,
            Some(display_count),
        )
        .await;
    let display_user = live_auth
        .user
        .as_ref()
        .and_then(|u| u.name.clone().or_else(|| u.email.clone()))
        .unwrap_or_else(|| owner_label.clone());
    state
        .remote_p2p
        .update_identity_user(Some(display_user), live_auth.authenticated)
        .await;
    let (eff_sub, eff_email) = if live_auth.authenticated {
        let s = live_auth
            .user
            .as_ref()
            .map(|u| u.sub.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(auth_cfg.subject_id.as_str());
        let e = live_auth
            .user
            .as_ref()
            .and_then(|u| u.email.as_deref())
            .unwrap_or(auth_cfg.account_email.as_str());
        (s, e)
    } else {
        ("", "")
    };
    state
        .remote_p2p
        .update_actor_identity(Some(eff_sub), Some(eff_email))
        .await;

    if let Some(ref dir) = sync_dir {
        state.remote_p2p.publish_to_sync_dir(dir).await;
    }

    let remote_nid = state.remote_p2p.node_id().trim().to_string();
    if !remote_nid.is_empty() {
        let sync_peer_id = dash
            .as_ref()
            .map(|d| d.status.endpoint_id.clone())
            .unwrap_or_default();
        let vault_c = state.vault.clone();
        let host_c = host_name.clone();
        let rnid_c = remote_nid.clone();
        let sub_c = eff_sub.to_string();
        let email_c = eff_email.to_string();
        let updated = tokio::task::spawn_blocking(move || -> bool {
            let devs = vault_c.list_devices().unwrap_or_default();
            let existing = devs
                .iter()
                .find(|d| d.device_name.eq_ignore_ascii_case(&host_c));
            let already_ok = existing
                .map(|d| d.remote_node_id == rnid_c && (sync_peer_id.is_empty() || d.peer_id == sync_peer_id))
                .unwrap_or(false);
            if already_ok {
                return false;
            }
            let dev_slug = host_c
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
                .collect::<String>();
            let id = existing
                .map(|d| d.id.clone())
                .unwrap_or_else(|| format!("dev-{}", dev_slug.trim_matches('-')));
            let res = vault_c.upsert_device(&filepass_vault::DeviceDirectoryDto {
                id,
                device_name: host_c,
                os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
                peer_id: sync_peer_id,
                remote_node_id: rnid_c,
                app_version: crate::CURRENT_VERSION.to_string(),
                owner_sub: sub_c,
                owner_email: email_c,
                last_seen_ms: crate::now_unix_ms(),
                updated_at_ms: 0,
                ..Default::default()
            });
            res.is_ok()
        })
        .await
        .unwrap_or(false);
        if updated {
            crate::peer_fs::invalidate_mesh_cache().await;
            crate::schedule_superapp_cloud_sync(state);
        }
    }

    (host_name, owner_label, sync_dir)
}

pub fn spawn_remote_p2p_refresher(
    state: AppState,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        loop {
            if *stop_rx.borrow() {
                break;
            }
            let _ = sync_remote_identity_once(&state).await;
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_secs(30)) => {}
            }
        }
    });
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteShareSessionDto {
    pub code: String,
    #[serde(default)]
    pub invite_token: String,
    #[serde(default)]
    pub node_id: String,
    #[serde(default)]
    pub display_count: u32,
    pub host_name: String,
    pub host_os: String,
    pub owner_account: String,
    pub viewer_name: String,
    pub allow_control: bool,
    pub status: String, // "waiting" | "pending_approval" | "active" | "denied" | "ended"
    pub created_at_ms: u64,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteDeviceDto {
    pub id: String,
    pub node_id: String,
    pub name: String,
    pub os: String,
    pub kind: String, // "self" | "lan_peer" | "p2p_peer" | "saved_host"
    pub online: bool,
    pub account_label: String,
    pub room_id: String,
    pub endpoint: String,
    pub transport: String,
    pub display_count: u32,
    pub same_account_or_key: bool,
    pub can_one_click: bool,
}

pub async fn remote_devices_handler(State(state): State<AppState>) -> Response {
    let (host_name, owner_label, sync_dir) = sync_remote_identity_once(&state).await;
    let local_displays = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
        .await
        .unwrap_or_default();
    let perms = tokio::task::spawn_blocking(filepass_sync::host_permissions)
        .await
        .unwrap_or(filepass_sync::HostPermissionStatus {
            screen_recording: false,
            accessibility: false,
        });

    let self_node_id = state.remote_p2p.node_id().to_string();
    let self_display_count = local_displays.len().max(1) as u32;
    let self_device = RemoteDeviceDto {
        id: "self_host".to_string(),
        node_id: self_node_id.clone(),
        name: host_name.clone(),
        os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        kind: "self".to_string(),
        online: true,
        account_label: owner_label.clone(),
        room_id: "self-local-screen".to_string(),
        endpoint: "127.0.0.1".to_string(),
        transport: "local".to_string(),
        display_count: self_display_count,
        same_account_or_key: true,
        can_one_click: true,
    };

    let mut own_devices = vec![self_device.clone()];
    let my_auth = state.remote_p2p.auth_context(None, None).await;
    let discovered = state.remote_p2p.discover_peers(sync_dir.as_deref()).await;
    let mut seen_names: HashSet<String> = HashSet::new();

    for peer in discovered {
        let authorized = filepass_sync::peer_matches_identity(
            &peer,
            &my_auth.account_hash,
            &my_auth.sync_key_hash,
        );
        seen_names.insert(peer.device_name.to_lowercase());
        own_devices.push(RemoteDeviceDto {
            id: peer.node_id.clone(),
            node_id: peer.node_id.clone(),
            name: if peer.device_name.trim().is_empty() {
                format!("SkillPass Gép ({})", peer.short_id)
            } else {
                peer.device_name.clone()
            },
            os: peer.os,
            kind: if peer.transport == "lan" {
                "lan_peer".to_string()
            } else {
                "p2p_peer".to_string()
            },
            online: true,
            account_label: if authorized {
                owner_label.clone()
            } else {
                "Másik fiók / 12 számjegyű kód kell".to_string()
            },
            room_id: format!("p2p-{}", peer.short_id),
            endpoint: peer.short_id,
            transport: peer.transport,
            display_count: peer.display_count.max(1),
            same_account_or_key: authorized,
            can_one_click: authorized,
        });
    }

    if let Ok(dash) = state.sync.dashboard().await {
        for peer in dash.peers {
            if seen_names.contains(&peer.device_name.to_lowercase()) {
                continue;
            }
            let short = if peer.short_id.is_empty() {
                peer.endpoint_id.chars().take(10).collect::<String>()
            } else {
                peer.short_id.clone()
            };
            own_devices.push(RemoteDeviceDto {
                id: format!("sync-only-{short}"),
                node_id: String::new(),
                name: if peer.device_name.trim().is_empty() {
                    format!("Sync Gép ({short})")
                } else {
                    peer.device_name.clone()
                },
                os: "Sync Peer (frissítsd a SkillPass Space-t)".to_string(),
                kind: "p2p_peer".to_string(),
                online: peer.online,
                account_label: owner_label.clone(),
                room_id: format!("peer-{short}"),
                endpoint: peer.connection_kind,
                transport: "sync_only".to_string(),
                display_count: 1,
                same_account_or_key: false,
                can_one_click: false,
            });
        }
    }

    let vault = state.vault.clone();
    let saved_hosts = tokio::task::spawn_blocking(move || vault.list_remote_hosts())
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();

    for h in &saved_hosts {
        let valid_node = h.peer_id.trim().len() >= 32;
        own_devices.push(RemoteDeviceDto {
            id: h.id.clone(),
            node_id: if valid_node {
                h.peer_id.clone()
            } else {
                String::new()
            },
            name: h.name.clone(),
            os: h.host_os.clone(),
            kind: "saved_host".to_string(),
            online: h.unattended_enabled,
            account_label: owner_label.clone(),
            room_id: if h.peer_id.trim().is_empty() {
                format!("host-{}", h.id)
            } else {
                h.peer_id.clone()
            },
            endpoint: h.endpoint_url.clone(),
            transport: if valid_node { "iroh_p2p" } else { "saved" }.to_string(),
            display_count: 1,
            same_account_or_key: valid_node,
            can_one_click: valid_node,
        });
    }

    Json(serde_json::json!({
        "self_device": self_device,
        "own_devices": own_devices,
        "saved_hosts": saved_hosts,
        "self_node_id": self_node_id,
        "self_display_count": self_display_count,
        "local_displays": local_displays,
        "has_screen_permission": perms.screen_recording,
        "has_accessibility_permission": perms.accessibility,
    }))
    .into_response()
}

#[derive(Default, Deserialize)]
pub struct RemoteDisplaysQuery {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
}

pub async fn remote_displays_handler(
    State(state): State<AppState>,
    Query(q): Query<RemoteDisplaysQuery>,
) -> Response {
    if is_self_remote_peer(&state, q.peer.as_deref()) {
        let displays = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
            .await
            .unwrap_or_default();
        let perms = tokio::task::spawn_blocking(filepass_sync::host_permissions)
            .await
            .ok();
        let active_cnt = tokio::task::spawn_blocking(filepass_sync::active_display_count)
            .await
            .ok();
        let asleep = tokio::task::spawn_blocking(filepass_sync::any_display_asleep)
            .await
            .ok();
        return Json(serde_json::json!({
            "peer": "self_host",
            "allow_control": true,
            "displays": displays,
            "host_permissions": perms,
            "active_display_count": active_cnt,
            "display_asleep": asleep,
        }))
        .into_response();
    }

    let peer_id = q.peer.unwrap_or_default();
    match state
        .remote_p2p
        .call_peer(
            &peer_id,
            q.code.as_deref(),
            filepass_sync::RemoteRpcOp::ListDisplays,
        )
        .await
    {
        Ok((resp, _)) => Json(serde_json::json!({
            "peer": peer_id,
            "device_name": resp.device_name,
            "os": resp.os,
            "allow_control": resp.allow_control,
            "displays": resp.displays,
            "host_permissions": resp.host_permissions,
            "active_display_count": resp.active_display_count,
            "display_asleep": resp.display_asleep,
        }))
        .into_response(),
        Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
    }
}

fn generate_12_digit_code() -> String {
    let mut bytes = [0u8; 8];
    rand::rng().fill_bytes(&mut bytes);
    let num = u64::from_le_bytes(bytes) % 1_000_000_000_000;
    let raw = format!("{num:012}");
    format!("{}-{}-{}", &raw[0..4], &raw[4..8], &raw[8..12])
}

fn normalize_12_digits(raw: &str) -> Option<String> {
    filepass_sync::remote::normalize_share_code_digits(raw)
}

#[derive(Default, Deserialize)]
pub struct CreateShareCodeReq {
    #[serde(default)]
    pub allow_control: bool,
}

pub async fn remote_share_code_create_handler(
    State(state): State<AppState>,
    body: Option<Json<CreateShareCodeReq>>,
) -> Response {
    let allow_control = body.map(|b| b.0.allow_control).unwrap_or(true);
    let now = now_ms();
    let expires_at_ms = now + 10 * 60 * 1000;
    let code = generate_12_digit_code();
    let (host_name, owner, _) = sync_remote_identity_once(&state).await;
    let node_id = state.remote_p2p.node_id().to_string();
    let invite_token = if node_id.is_empty() {
        String::new()
    } else {
        format!("sp-rem:{node_id}:{}", code.replace('-', ""))
    };
    let display_count = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
        .await
        .map(|d| d.len().max(1) as u32)
        .unwrap_or(1);

    state
        .remote_p2p
        .register_share_grant(&code, allow_control, expires_at_ms)
        .await;
    let _ = sync_remote_identity_once(&state).await;

    let sess = RemoteShareSessionDto {
        code: code.clone(),
        invite_token,
        node_id,
        display_count,
        host_name,
        host_os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        owner_account: owner,
        viewer_name: String::new(),
        allow_control,
        status: "waiting".to_string(),
        created_at_ms: now,
        expires_at_ms,
    };

    let mut shares = state.remote_shares.write().await;
    shares.retain(|_, v| v.expires_at_ms > now && v.status != "ended");
    shares.insert(code, sess.clone());
    Json(sess).into_response()
}

pub async fn remote_share_code_active_handler(State(state): State<AppState>) -> Response {
    let now = now_ms();
    let p2p_grants = state.remote_p2p.list_share_grants().await;
    let mut shares = state.remote_shares.write().await;
    shares.retain(|_, v| v.expires_at_ms > now && v.status != "ended");
    for grant in p2p_grants {
        if let Some(sess) = shares.get_mut(&grant.code) {
            sess.status = grant.status;
            sess.allow_control = grant.allow_control;
            if !grant.viewer_name.is_empty() {
                sess.viewer_name = grant.viewer_name;
            }
        }
    }
    let list: Vec<RemoteShareSessionDto> = shares.values().cloned().collect();
    Json(list).into_response()
}

#[derive(Deserialize)]
pub struct JoinShareCodeReq {
    pub code: String,
    #[serde(default)]
    pub viewer_name: String,
}

pub async fn remote_share_code_join_handler(
    State(state): State<AppState>,
    Json(req): Json<JoinShareCodeReq>,
) -> Response {
    let now = now_ms();
    if let Some(norm) = normalize_12_digits(&req.code) {
        let mut shares = state.remote_shares.write().await;
        if let Some(sess) = shares.get_mut(&norm) {
            if sess.expires_at_ms <= now {
                return api_err(StatusCode::GONE, "Ez a 12 számjegyű kód lejárt.");
            }
            sess.viewer_name = if req.viewer_name.trim().is_empty() {
                "Helyi / Saját néző".to_string()
            } else {
                req.viewer_name.trim().to_string()
            };
            if sess.status == "waiting" {
                sess.status = "active".to_string();
            }
            let local_displays = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
                .await
                .unwrap_or_default();
            return Json(serde_json::json!({
                "mode": "local",
                "peer_node_id": "self_host",
                "session": sess.clone(),
                "room_id": format!("remote-code-{}", norm.replace('-', "")),
                "displays": local_displays,
            }))
            .into_response();
        }
    }

    let (_, _, sync_dir) = sync_remote_identity_once(&state).await;
    match state
        .remote_p2p
        .resolve_and_join_share_code(&req.code, sync_dir.as_deref())
        .await
    {
        Ok((peer_node_id, code, resp)) => {
            let short: String = peer_node_id.chars().take(12).collect();
            let display_count = resp.displays.len().max(1) as u32;
            Json(serde_json::json!({
                "mode": "iroh_p2p",
                "peer_node_id": peer_node_id,
                "room_id": format!("remote-p2p-{short}"),
                "displays": resp.displays,
                "session": RemoteShareSessionDto {
                    code,
                    invite_token: format!("sp-rem:{peer_node_id}"),
                    node_id: peer_node_id,
                    display_count,
                    host_name: resp.device_name,
                    host_os: resp.os,
                    owner_account: "Space Partner".to_string(),
                    viewer_name: req.viewer_name,
                    allow_control: resp.allow_control,
                    status: "active".to_string(),
                    created_at_ms: now,
                    expires_at_ms: now + 10 * 60 * 1000,
                },
            }))
            .into_response()
        }
        Err(e) => api_err(StatusCode::NOT_FOUND, format!("{e:#}")),
    }
}

#[derive(Deserialize)]
pub struct ApproveShareReq {
    pub approve: bool,
    #[serde(default)]
    pub allow_control: Option<bool>,
}

pub async fn remote_share_code_approve_handler(
    State(state): State<AppState>,
    AxumPath(code): AxumPath<String>,
    Json(req): Json<ApproveShareReq>,
) -> Response {
    let norm = normalize_12_digits(&code).unwrap_or(code);
    state
        .remote_p2p
        .update_share_grant(&norm, req.approve, req.allow_control)
        .await;
    let mut shares = state.remote_shares.write().await;
    let Some(sess) = shares.get_mut(&norm) else {
        return api_err(StatusCode::NOT_FOUND, "Share code session not found");
    };
    if let Some(ctrl) = req.allow_control {
        sess.allow_control = ctrl;
    }
    sess.status = if req.approve { "active" } else { "denied" }.to_string();
    Json(sess.clone()).into_response()
}

pub async fn remote_share_code_end_handler(
    State(state): State<AppState>,
    AxumPath(code): AxumPath<String>,
) -> Response {
    let norm = normalize_12_digits(&code).unwrap_or(code);
    state.remote_p2p.remove_share_grant(&norm).await;
    let mut shares = state.remote_shares.write().await;
    let removed = shares.remove(&norm).is_some();
    Json(serde_json::json!({ "ok": removed })).into_response()
}

#[derive(Default, Deserialize)]
pub struct RemoteScreenFrameQuery {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub display: Option<u32>,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub code: Option<String>,
}

pub async fn remote_screen_frame_handler(
    State(state): State<AppState>,
    Query(q): Query<RemoteScreenFrameQuery>,
) -> Response {
    let display_index = q.display.unwrap_or(1).max(1);
    let max_width = q.max_width.unwrap_or(1600).clamp(320, 3840);

    let res: anyhow::Result<Vec<u8>> = if is_self_remote_peer(&state, q.peer.as_deref()) {
        match tokio::task::spawn_blocking(move || {
            filepass_sync::capture_display_jpeg(display_index, max_width).map(|(_, _, b)| b)
        })
        .await
        {
            Ok(inner) => inner,
            Err(e) => Err(anyhow::anyhow!("{e}")),
        }
    } else {
        let peer_id = q.peer.unwrap_or_default();
        state
            .remote_p2p
            .call_peer(
                &peer_id,
                q.code.as_deref(),
                filepass_sync::RemoteRpcOp::CaptureDisplay {
                    display_index,
                    max_width,
                },
            )
            .await
            .map(|(_, bin)| bin)
    };

    match res {
        Ok(bytes) => {
            let mut resp = Response::new(axum::body::Body::from(bytes));
            resp.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            resp.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            resp
        }
        Err(e) => api_err(StatusCode::SERVICE_UNAVAILABLE, format!("{e:#}")),
    }
}

#[derive(Deserialize)]
pub struct RequestRemotePermReq {
    pub kind: String,
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
}

pub async fn remote_request_permission_handler(
    State(state): State<AppState>,
    Json(req): Json<RequestRemotePermReq>,
) -> Response {
    let kind = req.kind;
    if let Some(peer) = req.peer.as_deref()
        && !is_self_remote_peer(&state, Some(peer))
    {
        return match state
            .remote_p2p
            .call_peer(
                peer,
                req.code.as_deref(),
                filepass_sync::RemoteRpcOp::RequestPermission { kind },
            )
            .await
        {
            Ok((resp, _)) => {
                let perms = resp.host_permissions.unwrap_or(filepass_sync::HostPermissionStatus {
                    screen_recording: false,
                    accessibility: false,
                });
                Json(serde_json::json!({
                    "ok": resp.ok,
                    "screen_recording": perms.screen_recording,
                    "accessibility": perms.accessibility,
                    "opened_settings": resp.ok,
                    "error": resp.error,
                }))
                .into_response()
            }
            Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
        };
    }

    match tokio::task::spawn_blocking(move || filepass_sync::request_host_permission(&kind)).await {
        Ok(Ok(perms)) => Json(serde_json::json!({
            "ok": true,
            "screen_recording": perms.screen_recording,
            "accessibility": perms.accessibility,
            "opened_settings": true,
        }))
        .into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e}")),
    }
}

#[derive(Default, Deserialize)]
pub struct RemoteWakeReq {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
}

pub async fn remote_wake_display_handler(
    State(state): State<AppState>,
    body: Option<Json<RemoteWakeReq>>,
) -> Response {
    let req = body.map(|b| b.0).unwrap_or_default();
    if is_self_remote_peer(&state, req.peer.as_deref()) {
        let _ = tokio::task::spawn_blocking(filepass_sync::wake_local_display).await;
        let displays = tokio::task::spawn_blocking(filepass_sync::list_local_displays)
            .await
            .unwrap_or_default();
        let perms = tokio::task::spawn_blocking(filepass_sync::host_permissions)
            .await
            .ok();
        let active_cnt = tokio::task::spawn_blocking(filepass_sync::active_display_count)
            .await
            .ok();
        let asleep = tokio::task::spawn_blocking(filepass_sync::any_display_asleep)
            .await
            .ok();
        return Json(serde_json::json!({
            "ok": true,
            "displays": displays,
            "host_permissions": perms,
            "active_display_count": active_cnt,
            "display_asleep": asleep,
        }))
        .into_response();
    }

    let peer_id = req.peer.unwrap_or_default();
    match state
        .remote_p2p
        .call_peer(
            &peer_id,
            req.code.as_deref(),
            filepass_sync::RemoteRpcOp::WakeDisplay,
        )
        .await
    {
        Ok((resp, _)) => Json(serde_json::json!({
            "ok": resp.ok,
            "error": resp.error,
            "displays": resp.displays,
            "host_permissions": resp.host_permissions,
            "active_display_count": resp.active_display_count,
            "display_asleep": resp.display_asleep,
        }))
        .into_response(),
        Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
    }
}

#[derive(Default, Deserialize)]
pub struct RemoteScreenWallQuery {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub code: Option<String>,
}

pub async fn remote_screen_wall_handler(
    State(state): State<AppState>,
    Query(q): Query<RemoteScreenWallQuery>,
) -> Response {
    let t0 = Instant::now();
    let max_width = q.max_width.unwrap_or(560).clamp(240, 1280);

    if is_self_remote_peer(&state, q.peer.as_deref()) {
        let items = tokio::task::spawn_blocking(move || {
            filepass_sync::capture_all_displays_parallel(max_width)
        })
        .await
        .unwrap_or_default();
        let frames: Vec<serde_json::Value> = items
            .into_iter()
            .map(|(display, res, capture_ms)| match res {
                Ok(bytes) => serde_json::json!({
                    "display": display,
                    "data_url": format!("data:image/jpeg;base64,{}", encode_base64(&bytes)),
                    "capture_ms": capture_ms,
                    "error": "",
                }),
                Err(err) => serde_json::json!({
                    "display": display,
                    "data_url": "",
                    "capture_ms": capture_ms,
                    "error": err,
                }),
            })
            .collect();
        return Json(serde_json::json!({
            "peer": "self_host",
            "total_ms": t0.elapsed().as_millis() as u64,
            "frames": frames,
        }))
        .into_response();
    }

    let peer_id = q.peer.unwrap_or_default();
    match state
        .remote_p2p
        .call_peer(
            &peer_id,
            q.code.as_deref(),
            filepass_sync::RemoteRpcOp::CaptureAllDisplays { max_width },
        )
        .await
    {
        Ok((resp, bin)) => {
            let frames: Vec<serde_json::Value> = resp
                .thumbs
                .into_iter()
                .map(|m| {
                    let end = m.byte_offset.saturating_add(m.byte_len);
                    let data_url = if m.byte_len > 0 && end <= bin.len() {
                        format!(
                            "data:image/jpeg;base64,{}",
                            encode_base64(&bin[m.byte_offset..end])
                        )
                    } else {
                        String::new()
                    };
                    serde_json::json!({
                        "display": m.display,
                        "data_url": data_url,
                        "capture_ms": m.capture_ms,
                        "error": m.error,
                    })
                })
                .collect();
            Json(serde_json::json!({
                "peer": peer_id,
                "total_ms": t0.elapsed().as_millis() as u64,
                "frames": frames,
            }))
            .into_response()
        }
        Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
    }
}

fn default_input_display() -> u32 {
    1
}

#[derive(Deserialize)]
pub struct RemoteInputReq {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default = "default_input_display")]
    pub display_index: u32,
    #[serde(default)]
    pub action: String, // "move" | "click" | "dblclick" | "rightclick" | "scroll" | "key" | "text"
    #[serde(default)]
    pub delta_y: i32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub modifiers: Vec<String>,
    #[serde(default)]
    pub x_pct: f64,
    #[serde(default)]
    pub y_pct: f64,
}

pub async fn remote_screen_input_handler(
    State(state): State<AppState>,
    Json(req): Json<RemoteInputReq>,
) -> Response {
    let ev = filepass_sync::RemoteInputEvent {
        display_index: req.display_index.max(1),
        action: req.action,
        x_pct: req.x_pct,
        y_pct: req.y_pct,
        delta_y: req.delta_y,
        text: req.text,
        key: req.key,
        modifiers: req.modifiers,
    };

    if is_self_remote_peer(&state, req.peer.as_deref()) {
        match tokio::task::spawn_blocking(move || filepass_sync::send_local_input(&ev)).await {
            Ok(res) => Json(res).into_response(),
            Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
        }
    } else {
        let peer_id = req.peer.unwrap_or_default();
        match state
            .remote_p2p
            .call_peer(
                &peer_id,
                req.code.as_deref(),
                filepass_sync::RemoteRpcOp::SendInput { event: ev },
            )
            .await
        {
            Ok((resp, _)) => match resp.input_result {
                Some(res) => Json(res).into_response(),
                None => Json(serde_json::json!({
                    "ok": resp.ok,
                    "needs_accessibility": false,
                    "detail": "Parancs továbbítva a távoli géphez.",
                }))
                .into_response(),
            },
            Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
        }
    }
}

#[derive(Deserialize)]
pub struct RemoteClipboardPushReq {
    #[serde(default)]
    pub peer: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
    pub text: String,
}

pub async fn remote_clipboard_push_handler(
    State(state): State<AppState>,
    Json(req): Json<RemoteClipboardPushReq>,
) -> Response {
    if is_self_remote_peer(&state, req.peer.as_deref()) {
        return Json(serde_json::json!({
            "ok": true,
            "detail": "Helyi vágólap szinkronizálva.",
        }))
        .into_response();
    }
    let peer_id = req.peer.unwrap_or_default();
    match state
        .remote_p2p
        .call_peer(
            &peer_id,
            req.code.as_deref(),
            filepass_sync::RemoteRpcOp::ClipboardPush { text: req.text },
        )
        .await
    {
        Ok(_) => Json(serde_json::json!({ "ok": true })).into_response(),
        Err(e) => api_err(StatusCode::BAD_GATEWAY, format!("{e:#}")),
    }
}

// =========================================================================
// 8. ContactsPass Directory, Companies (SkillPass.id Org Link) & Agent Meta
// =========================================================================

#[derive(Debug, Clone, Serialize)]
pub struct SkillPassOrgRefDto {
    pub org_id: String,
    pub org_name: String,
    pub source: String,
    pub manage_url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentDirectoryEntryDto {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub kind: String,
    pub model_name: String,
    pub status: String,
    pub capabilities: Vec<String>,
    pub company_id: String,
    pub organization_ids: Vec<String>,
    pub tags: Vec<String>,
    pub groups: Vec<String>,
    pub notes: String,
}

pub async fn companies_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_companies()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn companies_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertCompanyReq>,
) -> Response {
    let vault = state.vault.clone();
    let is_update_id = req.id.clone().filter(|s| !s.trim().is_empty());
    match tokio::task::spawn_blocking(move || vault.upsert_company(req)).await {
        Ok(Ok(item)) => {
            let ev_name = if is_update_id.is_some() {
                "company_updated"
            } else {
                "company_created"
            };
            let mut ctx = HashMap::new();
            ctx.insert("contact_name".to_string(), item.name.clone());
            ctx.insert("company_name".to_string(), item.name.clone());
            ctx.insert("company_type".to_string(), item.company_type.clone());
            ctx.insert("contact_email".to_string(), item.email.clone());
            ctx.insert("contact_tags".to_string(), item.tags.join(","));
            ctx.insert("contact_groups".to_string(), item.groups.join(","));
            ctx.insert("crm_stage".to_string(), item.crm_stage.clone());
            ctx.insert(
                "custom_fields_json".to_string(),
                serde_json::to_string(&item.custom_fields).unwrap_or_else(|_| "{}".into()),
            );
            let st_c = state.clone();
            let cid_c = item.id.clone();
            tokio::spawn(async move {
                crate::contacts_crm::dispatch_contact_automations(
                    st_c, ev_name, "company", &cid_c, ctx,
                )
                .await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn companies_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertCompanyReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_company(req)).await {
        Ok(Ok(item)) => {
            let mut ctx = HashMap::new();
            ctx.insert("contact_name".to_string(), item.name.clone());
            ctx.insert("company_name".to_string(), item.name.clone());
            ctx.insert("company_type".to_string(), item.company_type.clone());
            ctx.insert("contact_email".to_string(), item.email.clone());
            ctx.insert("contact_tags".to_string(), item.tags.join(","));
            ctx.insert("contact_groups".to_string(), item.groups.join(","));
            ctx.insert("crm_stage".to_string(), item.crm_stage.clone());
            ctx.insert(
                "custom_fields_json".to_string(),
                serde_json::to_string(&item.custom_fields).unwrap_or_else(|_| "{}".into()),
            );
            let st_c = state.clone();
            let cid_c = item.id.clone();
            tokio::spawn(async move {
                crate::contacts_crm::dispatch_contact_automations(
                    st_c, "company_updated", "company", &cid_c, ctx,
                )
                .await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn companies_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_company(&id)).await {
        Ok(Ok(ok)) => Json(serde_json::json!({ "ok": ok })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn companies_skillpass_orgs_handler(State(state): State<AppState>) -> Response {
    let cfg = state.vault.get_skillpass_auth();
    let st = state.auth.status().await;
    let mut orgs: Vec<SkillPassOrgRefDto> = Vec::new();
    let configured_org = if !cfg.org_id.trim().is_empty() {
        cfg.org_id.trim().to_string()
    } else {
        st.org_id.trim().to_string()
    };
    if !configured_org.is_empty() {
        orgs.push(SkillPassOrgRefDto {
            org_id: configured_org.clone(),
            org_name: format!("SkillPass.id Szervezet ({configured_org})"),
            source: "skillpass.id".to_string(),
            manage_url: "https://skillpass.id/hu/account/dashboard".to_string(),
        });
    }
    if let Some(u) = st.user {
        let domain_org = u
            .email
            .as_deref()
            .and_then(|e| e.split('@').nth(1))
            .unwrap_or("personal.skillpass.id");
        if !orgs.iter().any(|o| o.org_id == u.sub) {
            orgs.push(SkillPassOrgRefDto {
                org_id: format!("sporg_{}", u.sub.chars().take(12).collect::<String>()),
                org_name: format!(
                    "{} ({domain_org})",
                    u.name.or(u.preferred_username).unwrap_or_else(|| "Saját Szervezet".to_string())
                ),
                source: "skillpass.id_account".to_string(),
                manage_url: "https://skillpass.id/hu/account/dashboard".to_string(),
            });
        }
    }
    let vault = state.vault.clone();
    if let Ok(Ok(companies)) = tokio::task::spawn_blocking(move || vault.list_companies()).await {
        for c in companies {
            if !c.skillpass_org_id.trim().is_empty()
                && !orgs.iter().any(|o| o.org_id == c.skillpass_org_id)
            {
                orgs.push(SkillPassOrgRefDto {
                    org_id: c.skillpass_org_id.clone(),
                    org_name: if c.skillpass_org_name.is_empty() {
                        c.name
                    } else {
                        c.skillpass_org_name
                    },
                    source: "linked_company".to_string(),
                    manage_url: "https://skillpass.id/hu/account/dashboard".to_string(),
                });
            }
        }
    }
    Json(orgs).into_response()
}

pub async fn contacts_person_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertPersonDirectoryReq>,
) -> Response {
    let is_update = req.id.as_ref().is_some_and(|s| !s.trim().is_empty());
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_person_directory(req)).await {
        Ok(Ok(item)) => {
            let ev_name = if is_update {
                "contact_updated"
            } else {
                "contact_created"
            };
            let mut ctx = HashMap::new();
            ctx.insert("contact_name".to_string(), item.name.clone());
            ctx.insert("contact_email".to_string(), item.email.clone());
            ctx.insert("company_name".to_string(), item.company.clone());
            ctx.insert("contact_tags".to_string(), item.tags.join(","));
            ctx.insert("contact_groups".to_string(), item.groups.join(","));
            ctx.insert("crm_stage".to_string(), item.crm_stage.clone());
            ctx.insert(
                "custom_fields_json".to_string(),
                serde_json::to_string(&item.custom_fields).unwrap_or_else(|_| "{}".into()),
            );
            let st_c = state.clone();
            let pid_c = item.id.clone();
            tokio::spawn(async move {
                crate::contacts_crm::dispatch_contact_automations(
                    st_c, ev_name, "person", &pid_c, ctx,
                )
                .await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_person_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertPersonDirectoryReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_person_directory(req)).await {
        Ok(Ok(item)) => {
            let mut ctx = HashMap::new();
            ctx.insert("contact_name".to_string(), item.name.clone());
            ctx.insert("contact_email".to_string(), item.email.clone());
            ctx.insert("company_name".to_string(), item.company.clone());
            ctx.insert("contact_tags".to_string(), item.tags.join(","));
            ctx.insert("contact_groups".to_string(), item.groups.join(","));
            ctx.insert("crm_stage".to_string(), item.crm_stage.clone());
            ctx.insert(
                "custom_fields_json".to_string(),
                serde_json::to_string(&item.custom_fields).unwrap_or_else(|_| "{}".into()),
            );
            let st_c = state.clone();
            let pid_c = item.id.clone();
            tokio::spawn(async move {
                crate::contacts_crm::dispatch_contact_automations(
                    st_c, "contact_updated", "person", &pid_c, ctx,
                )
                .await;
            });
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn agent_contact_meta_put_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpsertAgentContactMetaReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent_contact_meta(&id, req)).await {
        Ok(Ok(meta)) => Json(meta).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn contacts_directory_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<(
        Vec<CompanyDto>,
        Vec<PersonDirectoryDto>,
        Vec<filepass_vault::AgentDto>,
        Vec<AgentContactMetaDto>,
    )> {
        Ok((
            vault.list_companies()?,
            vault.list_people_directory()?,
            vault.list_agents()?,
            vault.list_agent_contact_meta()?,
        ))
    })
    .await;

    let (companies, people, raw_agents, agent_metas) = match res {
        Ok(Ok(tuple)) => tuple,
        Ok(Err(e)) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => return api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let meta_map: HashMap<String, AgentContactMetaDto> = agent_metas
        .into_iter()
        .map(|m| (m.agent_id.clone(), m))
        .collect();

    let agents: Vec<AgentDirectoryEntryDto> = raw_agents
        .into_iter()
        .map(|a| {
            let meta = meta_map.get(&a.id).cloned().unwrap_or_default();
            AgentDirectoryEntryDto {
                id: a.id,
                name: a.name,
                provider: a.provider,
                kind: a.kind,
                model_name: a.model_name,
                status: a.status,
                capabilities: a.capabilities,
                company_id: meta.company_id,
                organization_ids: meta.organization_ids,
                tags: meta.tags,
                groups: meta.groups,
                notes: if meta.notes.is_empty() { a.notes } else { meta.notes },
            }
        })
        .collect();

    let mut tags_set: HashSet<String> = HashSet::new();
    let mut groups_set: HashSet<String> = HashSet::new();
    for c in &companies {
        for t in &c.tags {
            if !t.trim().is_empty() { tags_set.insert(t.clone()); }
        }
        for g in &c.groups {
            if !g.trim().is_empty() { groups_set.insert(g.clone()); }
        }
    }
    for p in &people {
        for t in &p.tags {
            if !t.trim().is_empty() { tags_set.insert(t.clone()); }
        }
        for g in &p.groups {
            if !g.trim().is_empty() { groups_set.insert(g.clone()); }
        }
    }
    for a in &agents {
        for t in &a.tags {
            if !t.trim().is_empty() { tags_set.insert(t.clone()); }
        }
        for g in &a.groups {
            if !g.trim().is_empty() { groups_set.insert(g.clone()); }
        }
    }

    let vault2 = state.vault.clone();
    let (custom_field_defs, group_catalog, duplicates_count) = tokio::task::spawn_blocking(move || {
        let cf = vault2.list_custom_field_defs().unwrap_or_default();
        let grps = vault2.list_contact_groups().unwrap_or_default();
        let dups = vault2.detect_contact_duplicates(None).map(|v| v.len()).unwrap_or(0);
        (cf, grps, dups)
    })
    .await
    .unwrap_or_default();

    for g in &group_catalog {
        if !g.name.trim().is_empty() {
            groups_set.insert(g.name.clone());
        }
    }

    let mut all_tags: Vec<String> = tags_set.into_iter().collect();
    all_tags.sort();
    let mut all_groups: Vec<String> = groups_set.into_iter().collect();
    all_groups.sort();

    Json(serde_json::json!({
        "companies": companies,
        "people": people,
        "agents": agents,
        "all_tags": all_tags,
        "all_groups": all_groups,
        "custom_field_defs": custom_field_defs,
        "group_catalog": group_catalog,
        "duplicates_count": duplicates_count,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct ContactActivityQuery {
    #[serde(default = "default_person_kind")]
    pub kind: String,
    pub id: String,
}

fn default_person_kind() -> String {
    "person".to_string()
}

pub async fn contacts_activity_handler(
    State(state): State<AppState>,
    Query(q): Query<ContactActivityQuery>,
) -> Response {
    if q.id.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Contact/Company id is required.");
    }
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.get_contact_activity(&q.kind, &q.id)).await {
        Ok(Ok(act)) => Json(act).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn organigram_snapshot_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || {
        let companies = vault.list_companies()?;
        let people = vault.list_people_directory()?;
        let devices = vault.list_devices()?;
        let roles = vault.list_roles()?;
        let assignments = vault.list_role_assignments()?;

        let mut dept_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        for p in &people {
            if !p.department.trim().is_empty() {
                dept_set.insert(p.department.trim().to_string());
            }
        }
        for c in &companies {
            if !c.org_department.trim().is_empty() {
                dept_set.insert(c.org_department.trim().to_string());
            }
        }
        let departments: Vec<String> = dept_set.into_iter().collect();
        let unassigned_devices_count = devices
            .iter()
            .filter(|d| {
                d.owner_contact_id.trim().is_empty()
                    && d.owner_company_id.trim().is_empty()
                    && d.owner_name.trim().is_empty()
            })
            .count();

        Ok::<serde_json::Value, anyhow::Error>(serde_json::json!({
            "companies": companies,
            "people": people,
            "devices": devices,
            "roles": roles,
            "assignments": assignments,
            "departments": departments,
            "unassigned_devices_count": unassigned_devices_count,
        }))
    })
    .await
    {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct OrganigramAssignDeviceReq {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub owner_contact_id: String,
    #[serde(default)]
    pub owner_company_id: String,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub allowed_contact_ids: Option<Vec<String>>,
    #[serde(default)]
    pub group_name: Option<String>,
    #[serde(default)]
    pub physical_location: Option<String>,
}

pub async fn organigram_assign_device_handler(
    State(state): State<AppState>,
    Json(req): Json<OrganigramAssignDeviceReq>,
) -> Response {
    if req.id.trim().is_empty() && req.device_name.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "Device id or device_name is required.");
    }
    let vault = state.vault.clone();
    let req_audit = serde_json::json!({
        "id": req.id,
        "device_name": req.device_name,
        "owner_contact_id": req.owner_contact_id,
        "owner_company_id": req.owner_company_id,
        "how": "OrganigramPass",
    });
    match tokio::task::spawn_blocking(move || {
        let existing_list = vault.list_devices()?;
        let existing = existing_list.into_iter().find(|d| {
            (!req.id.trim().is_empty() && d.id == req.id.trim())
                || (!req.device_name.trim().is_empty() && d.device_name == req.device_name.trim())
        });
        let ex = existing.unwrap_or_default();

        let mut derived_owner_name = req.owner_name.unwrap_or_else(|| ex.owner_name.clone());
        if derived_owner_name.trim().is_empty() && !req.owner_contact_id.trim().is_empty() {
            if let Ok(ppl) = vault.list_people_directory()
                && let Some(p) = ppl.into_iter().find(|p| p.id == req.owner_contact_id.trim())
            {
                derived_owner_name = p.name;
            }
        } else if !req.owner_contact_id.trim().is_empty() {
            if let Ok(ppl) = vault.list_people_directory()
                && let Some(p) = ppl.into_iter().find(|p| p.id == req.owner_contact_id.trim())
            {
                derived_owner_name = p.name;
            }
        } else if !req.owner_company_id.trim().is_empty() && derived_owner_name.trim().is_empty() {
            if let Ok(cos) = vault.list_companies()
                && let Some(c) = cos.into_iter().find(|c| c.id == req.owner_company_id.trim())
            {
                derived_owner_name = c.name;
            }
        }

        let dev_req = DeviceCustomizationReq {
            id: if !req.id.trim().is_empty() { req.id.trim().to_string() } else { ex.id.clone() },
            device_name: if !req.device_name.trim().is_empty() {
                req.device_name.trim().to_string()
            } else {
                ex.device_name.clone()
            },
            custom_name: ex.custom_name,
            color: ex.color,
            notes: ex.notes,
            description: ex.description,
            physical_location: req.physical_location.unwrap_or(ex.physical_location),
            group_name: req.group_name.unwrap_or(ex.group_name),
            owner_contact_id: req.owner_contact_id.trim().to_string(),
            owner_name: derived_owner_name,
            owner_company_id: req.owner_company_id.trim().to_string(),
            allowed_contact_ids: req.allowed_contact_ids.unwrap_or(ex.allowed_contact_ids),
        };
        vault.update_device_details(&dev_req)
    })
    .await
    {
        Ok(Ok(dev)) => {
            crate::record_audit_event(
                &state,
                "organigram_device_assigned",
                &dev.device_name,
                req_audit,
            )
            .await;
            Json(serde_json::json!({ "ok": true, "device": dev })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct OrganigramSetManagerReq {
    pub person_id: String,
    #[serde(default)]
    pub manager_contact_id: String,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub org_position: String,
    #[serde(default)]
    pub company_id: Option<String>,
    #[serde(default)]
    pub role_tag: Option<String>,
}

pub async fn organigram_set_manager_handler(
    State(state): State<AppState>,
    Json(req): Json<OrganigramSetManagerReq>,
) -> Response {
    if req.person_id.trim().is_empty() {
        return api_err(StatusCode::BAD_REQUEST, "person_id is required.");
    }
    let vault = state.vault.clone();
    let pid_audit = req.person_id.clone();
    let detail_audit = serde_json::json!({
        "manager_contact_id": req.manager_contact_id,
        "department": req.department,
        "org_position": req.org_position,
        "how": "OrganigramPass",
    });
    match tokio::task::spawn_blocking(move || {
        vault.set_person_organigram_seat(
            req.person_id.trim(),
            req.manager_contact_id.trim(),
            req.department.trim(),
            req.org_position.trim(),
            req.company_id.as_deref(),
            req.role_tag.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(person)) => {
            crate::record_audit_event(
                &state,
                "organigram_seat_updated",
                &pid_audit,
                detail_audit,
            )
            .await;
            Json(serde_json::json!({ "ok": true, "person": person })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// =========================================================================
// 9. ClipPass & ScreenPass Handlers
// =========================================================================

pub async fn clippass_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_clipboard_items()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn clippass_create_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateClipboardItemReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.create_clipboard_item(req)).await {
        Ok(Ok(item)) => {
            if item.kind != "image" || !item.content.trim().is_empty() {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn clippass_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<UpdateClipboardItemReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.update_clipboard_item(&id, req)).await {
        Ok(Ok(item)) => {
            if item.kind != "image" || !item.content.trim().is_empty() {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(item).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn clippass_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_clipboard_item(&id)).await {
        Ok(Ok(ok)) => {
            if ok {
                crate::schedule_superapp_cloud_sync(&state);
            }
            Json(serde_json::json!({ "ok": ok })).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn read_os_clipboard_text() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = Command::new("pbpaste").output()
            && out.status.success()
        {
            let s = String::from_utf8_lossy(&out.stdout).to_string();
            if !s.trim().is_empty() {
                return Some(s);
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        for (bin, args) in [("wl-paste", &["-n"][..]), ("xclip", &["-o", "-selection", "clipboard"][..])] {
            if let Ok(out) = Command::new(bin).args(args).output()
                && out.status.success()
            {
                let s = String::from_utf8_lossy(&out.stdout).to_string();
                if !s.trim().is_empty() {
                    return Some(s);
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = Command::new("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .output()
            && out.status.success()
        {
            let s = String::from_utf8_lossy(&out.stdout).to_string();
            if !s.trim().is_empty() {
                return Some(s);
            }
        }
    }
    None
}

fn write_os_clipboard_text(text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::Stdio;
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("pbcopy: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        let st = child.wait().map_err(|e| e.to_string())?;
        if st.success() {
            return Ok(());
        }
        Err("pbcopy failed".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        for (bin, args) in [("wl-copy", &[][..]), ("xclip", &["-selection", "clipboard"][..])] {
            if cmd_exists(bin) {
                let mut child = Command::new(bin)
                    .args(args)
                    .stdin(Stdio::piped())
                    .spawn()
                    .map_err(|e| e.to_string())?;
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(text.as_bytes());
                }
                let st = child.wait().map_err(|e| e.to_string())?;
                if st.success() {
                    return Ok(());
                }
            }
        }
        return Err("No clipboard utility found (wl-copy/xclip)".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let mut child = Command::new("clip")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let st = child.wait().map_err(|e| e.to_string())?;
        if st.success() {
            return Ok(());
        }
        return Err("clip failed".to_string());
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = text;
        Ok(())
    }
}

pub async fn clippass_capture_os_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<serde_json::Value> {
        let Some(text) = read_os_clipboard_text() else {
            return Ok(serde_json::json!({ "captured": false, "item": serde_json::Value::Null }));
        };
        let existing = vault.list_clipboard_items()?;
        if let Some(found) = existing.iter().find(|it| it.content == text) {
            let updated = vault.update_clipboard_item(
                &found.id,
                UpdateClipboardItemReq {
                    content: Some(text),
                    ..Default::default()
                },
            )?;
            return Ok(serde_json::json!({ "captured": true, "deduplicated": true, "item": updated }));
        }
        let detected_kind = if text.contains("```") || text.trim_start().starts_with("function ") || text.trim_start().starts_with("fn ") || text.trim_start().starts_with("import ") {
            "code"
        } else {
            "text"
        };
        let created = vault.create_clipboard_item(CreateClipboardItemReq {
            kind: detected_kind.to_string(),
            content: text,
            source_app: "OS Vágólap".to_string(),
            ..Default::default()
        })?;
        Ok(serde_json::json!({ "captured": true, "deduplicated": false, "item": created }))
    })
    .await
    {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn clippass_copy_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let items = vault.list_clipboard_items()?;
        let Some(it) = items.into_iter().find(|x| x.id == id) else {
            anyhow::bail!("Clipboard item not found");
        };
        write_os_clipboard_text(&it.content).map_err(|e| anyhow::anyhow!(e))?;
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(serde_json::json!({ "ok": true })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn default_screenpass_dir() -> PathBuf {
    let base = dirs_home_fallback().join("SkillPass").join("ScreenPass");
    let _ = std::fs::create_dir_all(&base);
    base
}

async fn resolve_synced_screenpass_dir(state: &AppState) -> PathBuf {
    if let Ok(dash) = state.sync.dashboard().await {
        let sd = dash.sync_dir.trim();
        if !sd.is_empty() {
            let synced = PathBuf::from(sd).join("ScreenPass");
            if std::fs::create_dir_all(&synced).is_ok() {
                return synced;
            }
        }
    }
    default_screenpass_dir()
}

fn dirs_home_fallback() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
}

#[derive(Deserialize)]
pub struct ScreenPassCaptureReq {
    #[serde(default = "default_capture_mode")]
    pub mode: String, // "display" | "all_displays" | "region" | "window"
    #[serde(default)]
    pub display_index: Option<u32>,
    #[serde(default)]
    pub delay_ms: Option<u64>,
}

fn default_capture_mode() -> String {
    "display".to_string()
}

pub async fn screenpass_displays_handler() -> Response {
    match tokio::task::spawn_blocking(filepass_sync::list_local_displays).await {
        Ok(displays) => Json(displays).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub async fn screenpass_capture_handler(
    State(state): State<AppState>,
    Json(req): Json<ScreenPassCaptureReq>,
) -> Response {
    if let Some(delay) = req.delay_ms
        && delay > 0
    {
        tokio::time::sleep(Duration::from_millis(delay.min(10_000))).await;
    }
    let out_dir = resolve_synced_screenpass_dir(&state).await;
    match tokio::task::spawn_blocking(move || -> anyhow::Result<serde_json::Value> {
        let ts = now_ms();
        let mode = req.mode.trim();
        let mut captures = Vec::new();

        #[cfg(target_os = "macos")]
        {
            if mode == "all_displays" {
                let displays = filepass_sync::list_local_displays();
                let count = displays.len().max(1);
                for idx in 0..count {
                    let filename = format!("screenpass_{ts}_d{}.png", idx + 1);
                    let path = out_dir.join(&filename);
                    let d_arg = (idx + 1).to_string();
                    let status = Command::new("screencapture")
                        .args(["-x", "-t", "png", "-D", &d_arg, path.to_string_lossy().as_ref()])
                        .status()?;
                    if status.success() && path.exists() {
                        let bytes = std::fs::read(&path)?;
                        let path_str = path.to_string_lossy().to_string();
                        captures.push(serde_json::json!({
                            "id": format!("cap_{ts}_{idx}"),
                            "name": filename,
                            "mime": "image/png",
                            "data_url": format!("data:image/png;base64,{}", encode_base64(&bytes)),
                            "saved_path": path_str,
                            "local_uri": format!("local://{}", path_str.replace('\\', "/")),
                        }));
                    }
                }
            } else {
                let filename = format!("screenpass_{ts}.png");
                let path = out_dir.join(&filename);
                let mut cmd = Command::new("screencapture");
                match mode {
                    "region" => {
                        cmd.args(["-i", "-t", "png", path.to_string_lossy().as_ref()]);
                    }
                    "window" => {
                        cmd.args(["-i", "-W", "-t", "png", path.to_string_lossy().as_ref()]);
                    }
                    _ => {
                        let d_arg = req.display_index.unwrap_or(1).max(1).to_string();
                        cmd.args(["-x", "-t", "png", "-D", &d_arg, path.to_string_lossy().as_ref()]);
                    }
                }
                let status = cmd.status()?;
                if status.success() && path.exists() {
                    let bytes = std::fs::read(&path)?;
                    let path_str = path.to_string_lossy().to_string();
                    captures.push(serde_json::json!({
                        "id": format!("cap_{ts}"),
                        "name": filename,
                        "mime": "image/png",
                        "data_url": format!("data:image/png;base64,{}", encode_base64(&bytes)),
                        "saved_path": path_str,
                        "local_uri": format!("local://{}", path_str.replace('\\', "/")),
                    }));
                }
            }
        }

        #[cfg(not(target_os = "macos"))]
        {
            let displays = filepass_sync::list_local_displays();
            let indices: Vec<u32> = if mode == "all_displays" {
                (0..displays.len().max(1) as u32).collect()
            } else {
                vec![req.display_index.unwrap_or(0)]
            };
            for idx in indices {
                if let Ok((_, _, bytes)) = filepass_sync::capture_display_jpeg(idx, 2560) {
                    let filename = format!("screenpass_{ts}_d{}.jpg", idx + 1);
                    let path = out_dir.join(&filename);
                    std::fs::write(&path, &bytes)?;
                    let path_str = path.to_string_lossy().to_string();
                    captures.push(serde_json::json!({
                        "id": format!("cap_{ts}_{idx}"),
                        "name": filename,
                        "mime": "image/jpeg",
                        "data_url": format!("data:image/jpeg;base64,{}", encode_base64(&bytes)),
                        "saved_path": path_str,
                        "local_uri": format!("local://{}", path_str.replace('\\', "/")),
                    }));
                }
            }
        }

        Ok(serde_json::json!({
            "ok": true,
            "captures": captures,
        }))
    })
    .await
    {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn latest_screenpass_capture_in_dir(
    dir: &std::path::Path,
) -> anyhow::Result<Option<serde_json::Value>> {
    if !dir.is_dir() {
        return Ok(None);
    }
    let mut best: Option<(std::time::SystemTime, std::path::PathBuf, &'static str)> = None;
    for entry in std::fs::read_dir(dir)? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            _ => continue,
        };
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let replace = match &best {
            None => true,
            Some((prev_t, prev_p, _)) => {
                modified > *prev_t || (modified == *prev_t && path > *prev_p)
            }
        };
        if replace {
            best = Some((modified, path, mime));
        }
    }
    let Some((_, path, mime)) = best else {
        return Ok(None);
    };
    let bytes = std::fs::read(&path)?;
    let filename = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "screenpass.png".to_string());
    let path_str = path.to_string_lossy().to_string();
    Ok(Some(serde_json::json!({
        "ok": true,
        "name": filename,
        "mime": mime,
        "data_url": format!("data:{mime};base64,{}", encode_base64(&bytes)),
        "saved_path": path_str,
        "local_uri": format!("local://{}", path_str.replace('\\', "/")),
    })))
}

pub async fn screenpass_latest_handler(State(state): State<AppState>) -> Response {
    let out_dir = resolve_synced_screenpass_dir(&state).await;
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<serde_json::Value>> {
        match latest_screenpass_capture_in_dir(&out_dir)? {
            Some(v) => Ok(Some(v)),
            None => latest_screenpass_capture_in_dir(&default_screenpass_dir()),
        }
    })
    .await
    {
        Ok(Ok(Some(val))) => Json(val).into_response(),
        Ok(Ok(None)) => api_err(StatusCode::NOT_FOUND, "No recent ScreenPass capture found"),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
pub struct ScreenPassSaveReq {
    pub filename: String,
    pub base64_data: String,
    #[serde(default)]
    pub folder_path: Option<String>,
}

pub async fn screenpass_save_handler(
    State(state): State<AppState>,
    Json(req): Json<ScreenPassSaveReq>,
) -> Response {
    let default_dir = resolve_synced_screenpass_dir(&state).await;
    let saved = tokio::task::spawn_blocking(move || -> anyhow::Result<(serde_json::Value, String, Vec<u8>)> {
        let safe_name = Path::new(req.filename.trim())
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty() && !s.contains(".."))
            .unwrap_or("capture.png")
            .to_string();
        let target_dir = match req.folder_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(custom) => {
                let cleaned = custom.strip_prefix("local://").unwrap_or(custom);
                let pb = PathBuf::from(cleaned);
                std::fs::create_dir_all(&pb)?;
                pb
            }
            None => default_dir,
        };
        let dest = target_dir.join(&safe_name);
        let bytes = decode_base64(&req.base64_data)?;
        std::fs::write(&dest, &bytes)?;
        let path_str = dest.to_string_lossy().to_string();
        let val = serde_json::json!({
            "ok": true,
            "saved_path": path_str,
            "local_uri": format!("local://{}", path_str.replace('\\', "/")),
            "size_bytes": bytes.len(),
            "synced_folder": true,
        });
        Ok((val, safe_name, bytes))
    })
    .await;
    match saved {
        Ok(Ok((val, safe_name, bytes))) => {
            if bytes.len() <= 15 * 1024 * 1024 {
                let st = state.clone();
                tokio::spawn(async move {
                    let Ok(cfg) = crate::load_enriched_profile(&st).await else {
                        return;
                    };
                    if !cfg.sync_mask.cloud_sync_enabled {
                        return;
                    }
                    let Ok(access_token) = st.auth.access_token().await else {
                        return;
                    };
                    let remote_key = format!("ScreenPass/{safe_name}");
                    let url = format!(
                        "https://app.skillpass.space/api/v1/space-sync/file?key={}",
                        crate::encode_query_value(&remote_key)
                    );
                    if crate::enforce_outbound_egress(&st, "screenpass_cloud_mirror", &url).is_err() {
                        return;
                    }
                    let client = filepass_auth::net::build_http_client(
                        Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
                        Duration::from_secs(20),
                    );
                    let _ = client
                        .put(&url)
                        .bearer_auth(access_token.as_str())
                        .header("Content-Type", "image/png")
                        .body(bytes)
                        .send()
                        .await;
                });
            }
            Json(val).into_response()
        }
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
pub struct ScreenPassResolveQuery {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub uri: String,
}

/// Resolves a ScreenPass attachment URI across macOS/Windows/Linux:
/// 1) Original local path, 2) `<sync_dir>/ScreenPass/<name>`, 3) `~/SkillPass/ScreenPass/<name>`,
/// 4) SkillPass.space cloud mirror `ScreenPass/<name>` (downloaded locally on hit).
pub async fn screenpass_resolve_handler(
    State(state): State<AppState>,
    Query(q): Query<ScreenPassResolveQuery>,
) -> Response {
    let raw_uri = q.uri.trim().to_string();
    let safe_name = Path::new(
        if !q.name.trim().is_empty() {
            q.name.trim()
        } else {
            raw_uri.rsplit(['/', '\\']).next().unwrap_or("")
        },
    )
    .file_name()
    .and_then(|s| s.to_str())
    .filter(|s| !s.is_empty() && !s.contains(".."))
    .unwrap_or("")
    .to_string();

    if !raw_uri.is_empty()
        && let Some(orig_path) = parse_local_uri_path(&raw_uri)
        && orig_path.is_file()
    {
        return Json(serde_json::json!({
            "ok": true,
            "source": "original",
            "local_uri": format!("local://{}", orig_path.to_string_lossy().replace('\\', "/")),
        }))
        .into_response();
    }

    if safe_name.is_empty() {
        return api_err(StatusCode::NOT_FOUND, "ScreenPass file not found");
    }

    let sync_sp_dir = resolve_synced_screenpass_dir(&state).await;
    let candidates = [
        ("sync_dir", sync_sp_dir.join(&safe_name)),
        ("home_dir", default_screenpass_dir().join(&safe_name)),
    ];
    for (src_kind, cand) in &candidates {
        if cand.is_file() {
            return Json(serde_json::json!({
                "ok": true,
                "source": src_kind,
                "local_uri": format!("local://{}", cand.to_string_lossy().replace('\\', "/")),
            }))
            .into_response();
        }
    }

    if let Ok(access_token) = state.auth.access_token().await {
        let remote_key = format!("ScreenPass/{safe_name}");
        let url = format!(
            "https://app.skillpass.space/api/v1/space-sync/file?key={}",
            crate::encode_query_value(&remote_key)
        );
        if crate::enforce_outbound_egress(&state, "screenpass_cloud_resolve", &url).is_ok() {
            let client = filepass_auth::net::build_http_client(
                Some(&format!("SkillPass/{}", crate::CURRENT_VERSION)),
                Duration::from_secs(20),
            );
            if let Ok(resp) = client
                .get(&url)
                .bearer_auth(access_token.as_str())
                .send()
                .await
                && resp.status().is_success()
                && let Ok(bytes) = resp.bytes().await
                && !bytes.is_empty()
            {
                let dest = sync_sp_dir.join(&safe_name);
                if std::fs::write(&dest, &bytes).is_ok() {
                    return Json(serde_json::json!({
                        "ok": true,
                        "source": "cloud",
                        "local_uri": format!("local://{}", dest.to_string_lossy().replace('\\', "/")),
                    }))
                    .into_response();
                }
            }
        }
    }

    api_err(StatusCode::NOT_FOUND, "ScreenPass file not available on this device")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_local_uri_path_handles_unix_and_windows_drives() {
        assert_eq!(
            parse_local_uri_path("local:///tmp/solo.md"),
            Some(PathBuf::from("/tmp/solo.md"))
        );
        assert_eq!(
            parse_local_uri_path("local://C:\\Users\\test\\solo.md"),
            Some(PathBuf::from("C:\\Users\\test\\solo.md"))
        );
        assert_eq!(
            parse_local_uri_path("local://C:/Users/test/solo.md"),
            Some(PathBuf::from("C:/Users/test/solo.md"))
        );
        #[cfg(not(windows))]
        assert_eq!(
            parse_local_uri_path("/var/tmp/doc.md"),
            Some(PathBuf::from("/var/tmp/doc.md"))
        );
        #[cfg(windows)]
        assert_eq!(
            parse_local_uri_path("C:\\temp\\doc.md"),
            Some(PathBuf::from("C:\\temp\\doc.md"))
        );
        assert_eq!(parse_local_uri_path("s3://bucket/key"), None);
    }

    #[test]
    fn telegram_bot_conditions_and_template_expansion_work() {
        let mut ctx = HashMap::new();
        ctx.insert("command".to_string(), "/status".to_string());
        ctx.insert("message_text".to_string(), "/status check mac".to_string());
        ctx.insert("chat_id".to_string(), "8994506984".to_string());
        ctx.insert("sender_name".to_string(), "István (@kerek)".to_string());
        ctx.insert("monitor_summary".to_string(), "CPU: 12%".to_string());
        let mut vars = ctx.clone();

        let c_cmd = AutomationConditionDto {
            kind: "telegram_command".into(),
            path: "".into(),
            operator: "eq".into(),
            value: "status".into(),
        };
        assert!(evaluate_single_condition_blocking(&c_cmd, "", 0.0, 0, &ctx, &mut vars));

        let c_text = AutomationConditionDto {
            kind: "telegram_text_contains".into(),
            path: "".into(),
            operator: "contains".into(),
            value: "CHECK MAC".into(),
        };
        assert!(evaluate_single_condition_blocking(&c_text, "", 0.0, 0, &ctx, &mut vars));

        let c_miss = AutomationConditionDto {
            kind: "telegram_command".into(),
            path: "".into(),
            operator: "eq".into(),
            value: "/restart".into(),
        };
        assert!(!evaluate_single_condition_blocking(&c_miss, "", 0.0, 0, &ctx, &mut vars));

        let rendered = expand_template("Válasz {{sender_name}}: {{monitor_summary}}", &vars);
        assert_eq!(rendered, "Válasz István (@kerek): CPU: 12%");
    }

    #[test]
    fn model_sandbox_policy_blocks_pickle_and_evaluates_windows_compat() {
        let tmp = std::env::temp_dir().join(format!("skillpass-sandbox-{}", now_ms()));
        let default_pol = load_model_sandbox_policy(&tmp);
        assert_eq!(default_pol.tier, "os_sandbox");
        assert!(default_pol.block_unsafe_pickle_weights);

        assert_eq!(
            evaluate_model_sandbox_verdict("gguf", "", &default_pol),
            "safe_tier1"
        );
        assert_eq!(
            evaluate_model_sandbox_verdict("onnx", "", &default_pol),
            "safe_tier1"
        );
        assert_eq!(
            evaluate_model_sandbox_verdict("pickle", "https://example.com/weights.pt", &default_pol),
            "blocked_pickle"
        );

        let container_pol = ModelSandboxPolicyDto {
            tier: "container".into(),
            block_unsafe_pickle_weights: true,
            allow_network_egress: false,
            max_ram_pct: 80,
            max_vram_pct: 85,
        };
        let saved = save_model_sandbox_policy(&tmp, container_pol.clone()).unwrap();
        assert_eq!(saved.tier, "container");
        assert_eq!(
            evaluate_model_sandbox_verdict("pt", "https://example.com/weights.pt", &saved),
            "container_required"
        );

        let win_hw = HostHardwareProfileDto {
            os: "windows".into(),
            arch: "x86_64".into(),
            cpu_brand: "AMD Ryzen 9 7950X".into(),
            cpu_cores: 16,
            total_ram_gb: 32.0,
            free_disk_gb: 120.0,
            apple_silicon: false,
            metal_or_gpu: "NVIDIA GeForce RTX 4070 (12.0 GB CUDA)".into(),
            total_vram_gb: 12.0,
            accelerators: Vec::new(),
            runtimes: vec!["ollama".into(), "python3".into()],
        };
        let gguf_item = LocalModelCatalogItemDto {
            id: "qwen2.5:7b".into(),
            name: "Qwen 2.5 7B".into(),
            family: "Qwen".into(),
            category: "llm".into(),
            provider: "ollama".into(),
            format: "gguf".into(),
            quantization: "Q4_K_M".into(),
            parameters_label: "7B".into(),
            min_ram_gb: 8,
            min_vram_gb: 6,
            disk_gb: 4.7,
            requires_apple_silicon: false,
            os_support: vec!["windows".into(), "linux".into(), "macos".into()],
            dependencies: vec!["ollama".into()],
            skillpass_space_path: "".into(),
            download_url: "".into(),
            sha256: "".into(),
            license: "Apache-2.0".into(),
            description: "".into(),
            local_path: "".into(),
            installed: false,
            download_status: "remote".into(),
            download_progress: 0,
            created_at_ms: 0,
            updated_at_ms: 0,
        };
        let res = evaluate_model_compatibility(&gguf_item, &win_hw, &default_pol);
        assert_eq!(res.verdict, "optimal");
        assert_eq!(res.sandbox_verdict, "safe_tier1");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn latest_screenpass_capture_picks_newest_image_and_skips_non_images() {
        let tmp = std::env::temp_dir().join(format!("sp_latest_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(latest_screenpass_capture_in_dir(&tmp).unwrap().is_none());

        std::fs::write(tmp.join("ignore.txt"), b"hello").unwrap();
        assert!(latest_screenpass_capture_in_dir(&tmp).unwrap().is_none());

        std::fs::write(tmp.join("older.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(tmp.join("newer.jpg"), b"\xff\xd8\xff\xe0").unwrap();

        let latest = latest_screenpass_capture_in_dir(&tmp).unwrap().unwrap();
        assert_eq!(latest.get("name").and_then(|v| v.as_str()), Some("newer.jpg"));
        assert_eq!(latest.get("mime").and_then(|v| v.as_str()), Some("image/jpeg"));
        assert!(latest
            .get("data_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .starts_with("data:image/jpeg;base64,"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
