use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::Json;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use filepass_vault::{
    AgentDto, AgentSessionDto, CreateAgentSessionReq, CreateProjectTaskReq,
    CreateTalkChannelReq, CreateTalkMessageReq, ProjectTaskDto, UpdateAgentSessionReq,
    UpsertAgentReq, VaultManager,
};
use serde::{Deserialize, Serialize};

use crate::{AppState, CURRENT_VERSION, api_err};

#[derive(Deserialize)]
pub struct DiscoverAgentsReq {
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    #[serde(default = "default_mlx_url")]
    pub mlx_url: String,
}

#[derive(Deserialize)]
pub struct AgentSessionsQuery {
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DispatchAgentReq {
    pub agent_id: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub talk_channel_id: String,
    #[serde(default)]
    pub title: String,
    pub prompt: String,
    #[serde(default = "default_true")]
    pub execute_live: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DispatchAgentResultDto {
    pub session: AgentSessionDto,
    pub talk_channel_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct IngestTaskInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_prio")]
    pub priority: String,
    #[serde(default)]
    pub assignee: String,
    #[serde(default)]
    pub due_date: String,
    #[serde(default)]
    pub folder_uri: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct IngestAgentTasksReq {
    #[serde(default)]
    pub tasks: Vec<IngestTaskInput>,
    #[serde(default)]
    pub raw_text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IngestAgentTasksResultDto {
    pub session: AgentSessionDto,
    pub created_tasks: Vec<ProjectTaskDto>,
    pub talk_channel_id: String,
}

fn default_ollama_url() -> String {
    "http://127.0.0.1:11434".to_string()
}

fn default_mlx_url() -> String {
    "http://127.0.0.1:8080".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize, Default)]
pub struct ScanMachineAgentsReq {
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    #[serde(default = "default_mlx_url")]
    pub mlx_url: String,
    #[serde(default = "default_lmstudio_url")]
    pub lmstudio_url: String,
    #[serde(default)]
    pub scan_roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveServerStatusDto {
    pub id: String,
    pub name: String,
    pub url: String,
    pub online: bool,
    pub model_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedDesktopAppDto {
    pub name: String,
    pub provider: String,
    pub path: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedLocalModelDto {
    pub id: String,
    pub name: String,
    pub runtime: String,
    pub category: String,
    pub path: String,
    pub size_bytes: u64,
    pub is_running: bool,
    pub endpoint_url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedAgentHomeDto {
    pub name: String,
    pub provider: String,
    pub path: String,
    pub entry_count: usize,
    pub skills_count: usize,
    pub sessions_count: usize,
    pub mcp_servers: Vec<String>,
    pub config_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedAgentFileDto {
    pub name: String,
    pub kind: String,
    pub provider: String,
    pub path: String,
    pub parent_project: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MachineAgentScanDto {
    pub scanned_at_ms: u64,
    pub host_os: String,
    pub home_dir: String,
    pub scan_roots: Vec<String>,
    pub live_servers: Vec<LiveServerStatusDto>,
    pub agents: Vec<AgentDto>,
    pub installed_apps: Vec<ScannedDesktopAppDto>,
    pub local_models: Vec<ScannedLocalModelDto>,
    pub agent_homes: Vec<ScannedAgentHomeDto>,
    pub workspace_files: Vec<ScannedAgentFileDto>,
}

fn default_lmstudio_url() -> String {
    "http://127.0.0.1:1234".to_string()
}

fn default_prio() -> String {
    "medium".to_string()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn user_home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn find_binary(names: &[&str], extra_paths: &[&str]) -> Option<String> {
    for name in names {
        if let Some(p) = crate::monitor::resolve_command_path(name) {
            return Some(p.to_string_lossy().to_string());
        }
    }
    let home = user_home_dir();
    let mut search_dirs: Vec<PathBuf> = vec![
        home.join(".local/bin"),
        home.join(".cargo/bin"),
        home.join(".gemini/bin"),
        home.join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Ok(nvm_versions) = std::fs::read_dir(home.join(".nvm/versions/node")) {
        let mut bins: Vec<PathBuf> = nvm_versions
            .flatten()
            .map(|e| e.path().join("bin"))
            .filter(|p| p.is_dir())
            .collect();
        bins.sort();
        if let Some(latest) = bins.pop() {
            search_dirs.push(latest);
        }
    }

    for dir in search_dirs {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
    }
    for raw in extra_paths {
        let p = Path::new(raw);
        if p.is_file() {
            return Some(raw.to_string());
        }
    }
    None
}

async fn probe_ollama_models(base_url: &str) -> (bool, Vec<String>) {
    let clean = base_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return (false, Vec::new());
    }
    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{CURRENT_VERSION}")),
        Duration::from_millis(850),
    );
    let url = format!("{clean}/api/tags");
    let Ok(resp) = client.get(&url).send().await else {
        return (false, Vec::new());
    };
    if !resp.status().is_success() {
        return (false, Vec::new());
    }
    let Ok(bytes) = resp.bytes().await else {
        return (true, Vec::new());
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return (true, Vec::new());
    };
    let models = val
        .get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_string))
                .take(32)
                .collect()
        })
        .unwrap_or_default();
    (true, models)
}

async fn probe_openai_models(base_url: &str) -> (bool, Vec<String>) {
    let clean = base_url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return (false, Vec::new());
    }
    let client = filepass_auth::net::build_http_client(
        Some(&format!("SkillPass/{CURRENT_VERSION}")),
        Duration::from_millis(850),
    );
    let url = format!("{clean}/v1/models");
    let Ok(resp) = client.get(&url).send().await else {
        return (false, Vec::new());
    };
    if !resp.status().is_success() {
        return (false, Vec::new());
    }
    let Ok(bytes) = resp.bytes().await else {
        return (true, Vec::new());
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return (true, Vec::new());
    };
    let models = val
        .get("data")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("id").and_then(|n| n.as_str()).map(str::to_string))
                .take(32)
                .collect()
        })
        .unwrap_or_default();
    (true, models)
}

pub(crate) fn parse_hf_model_dir_name(dir_name: &str) -> Option<String> {
    let rest = dir_name.strip_prefix("models--")?;
    let mut parts = rest.splitn(2, "--");
    let org = parts.next()?.trim();
    let repo = parts.next()?.trim();
    if org.is_empty() || repo.is_empty() {
        return None;
    }
    Some(format!("{org}/{repo}"))
}

pub(crate) fn classify_local_model(name: &str) -> (&'static str, &'static str) {
    let lower = name.to_lowercase();
    let runtime = if lower.contains("mlx") || lower.contains("mflux") {
        "mlx"
    } else {
        "huggingface"
    };
    let category = if lower.contains("tts")
        || lower.contains("whisper")
        || lower.contains("kokoro")
        || lower.contains("voice")
        || lower.contains("chatterbox")
        || lower.contains("ace-step")
    {
        "audio"
    } else if lower.contains("flux")
        || lower.contains("wan2")
        || lower.contains("z-image")
        || lower.contains("portrait")
        || lower.contains("musetalk")
    {
        "image_video"
    } else if lower.contains("-vl-") || lower.contains("vision") {
        "vision"
    } else {
        "llm"
    };
    (runtime, category)
}

fn dir_regular_bytes(root: &Path, max_depth: usize) -> u64 {
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut total = 0u64;
    let mut seen_files = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if depth > max_depth || seen_files > 1500 {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_file() {
                seen_files += 1;
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            } else if ft.is_dir() && depth < max_depth {
                stack.push((entry.path(), depth + 1));
            }
        }
    }
    total
}

#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn detect_installed_desktop_apps(home: &Path) -> Vec<ScannedDesktopAppDto> {
    #[cfg_attr(not(any(target_os = "macos", target_os = "windows", target_os = "linux")), allow(unused_mut))]
    let mut out = Vec::new();
    #[cfg_attr(not(any(target_os = "macos", target_os = "windows", target_os = "linux")), allow(unused_mut, unused_variables))]
    let mut seen_paths: std::collections::HashSet<String> = std::collections::HashSet::new();

    #[cfg(target_os = "macos")]
    {
        let candidates = [
            ("Antigravity IDE", "antigravity", "ai_ide", &["Antigravity.app", "Antigravity IDE.app"][..]),
            ("Claude Desktop", "claude", "ai_chat", &["Claude.app"]),
            ("ChatGPT / Codex", "codex", "ai_chat", &["ChatGPT.app", "ChatGPT Atlas.app", "ChatGPT Classic.app", "Codex.app"]),
            ("Google Gemini", "gemini", "ai_chat", &["Gemini.app"]),
            ("Pinokio AI Launcher", "pinokio", "local_hub", &["Pinokio.app"]),
            ("Cursor", "cursor", "ai_ide", &["Cursor.app"]),
            ("Windsurf", "windsurf", "ai_ide", &["Windsurf.app"]),
            ("Ollama", "ollama", "local_llm", &["Ollama.app"]),
            ("LM Studio", "lmstudio", "local_llm", &["LM Studio.app"]),
            ("Perplexity", "perplexity", "ai_search", &["Perplexity.app"]),
            ("Jan", "jan", "local_llm", &["Jan.app"]),
            ("Visual Studio Code", "vscode", "ide", &["Visual Studio Code.app"]),
        ];

        let app_dirs = [PathBuf::from("/Applications"), home.join("Applications")];
        for dir in &app_dirs {
            if !dir.is_dir() {
                continue;
            }
            for &(_label, provider, category, bundles) in &candidates {
                for bundle in bundles {
                    let p = dir.join(bundle);
                    if p.exists() {
                        let path_str = p.to_string_lossy().to_string();
                        if seen_paths.insert(path_str.clone()) {
                            out.push(ScannedDesktopAppDto {
                                name: bundle.trim_end_matches(".app").to_string(),
                                provider: provider.to_string(),
                                path: path_str,
                                category: category.to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let win_specs: [(&str, &str, &str, &[&str]); 12] = [
            ("Ollama", "ollama", "local_llm", &["Ollama\\ollama app.exe", "Ollama\\ollama.exe"]),
            ("LM Studio", "lmstudio", "local_llm", &["LM Studio\\LM Studio.exe", "LM-Studio\\LM Studio.exe"]),
            ("Cursor", "cursor", "ai_ide", &["cursor\\Cursor.exe", "Cursor\\Cursor.exe"]),
            ("Claude Desktop", "claude", "ai_chat", &["Claude\\claude.exe", "AnthropicClaude\\Claude.exe"]),
            ("Antigravity IDE", "antigravity", "ai_ide", &["Antigravity\\Antigravity.exe"]),
            ("Visual Studio Code", "vscode", "ide", &["Microsoft VS Code\\Code.exe"]),
            ("Windsurf", "windsurf", "ai_ide", &["Windsurf\\Windsurf.exe"]),
            ("Jan", "jan", "local_llm", &["Jan\\Jan.exe"]),
            ("Pinokio AI Launcher", "pinokio", "local_hub", &["Pinokio\\Pinokio.exe"]),
            ("GPT4All", "gpt4all", "local_llm", &["GPT4All\\bin\\chat.exe"]),
            ("Docker Desktop", "docker", "sandbox", &["Docker\\Docker\\Docker Desktop.exe"]),
            ("Podman Desktop", "podman", "sandbox", &["RedHat\\Podman Desktop\\Podman Desktop.exe"]),
        ];
        let mut bases: Vec<PathBuf> = Vec::new();
        for env_key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(val) = std::env::var_os(env_key) {
                let b = PathBuf::from(val);
                if env_key == "LOCALAPPDATA" {
                    bases.push(b.join("Programs"));
                }
                bases.push(b);
            }
        }
        bases.push(home.join("AppData").join("Local").join("Programs"));
        for &(label, provider, category, rels) in &win_specs {
            for base in &bases {
                for rel in rels {
                    let p = base.join(rel);
                    if p.is_file() {
                        let path_str = p.to_string_lossy().to_string();
                        if seen_paths.insert(path_str.clone()) {
                            out.push(ScannedDesktopAppDto {
                                name: label.to_string(),
                                provider: provider.to_string(),
                                path: path_str,
                                category: category.to_string(),
                            });
                            break;
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let linux_specs: [(&str, &str, &str, &[&str]); 10] = [
            ("Ollama", "ollama", "local_llm", &["ollama"]),
            ("LM Studio", "lmstudio", "local_llm", &["lm-studio", "lmstudio"]),
            ("Cursor", "cursor", "ai_ide", &["cursor"]),
            ("Antigravity IDE", "antigravity", "ai_ide", &["antigravity", "agy"]),
            ("Visual Studio Code", "vscode", "ide", &["code"]),
            ("Windsurf", "windsurf", "ai_ide", &["windsurf"]),
            ("Jan", "jan", "local_llm", &["jan"]),
            ("Pinokio AI Launcher", "pinokio", "local_hub", &["pinokio"]),
            ("Docker", "docker", "sandbox", &["docker"]),
            ("Podman", "podman", "sandbox", &["podman"]),
        ];
        let desktop_dirs = [
            PathBuf::from("/usr/share/applications"),
            home.join(".local/share/applications"),
        ];
        for &(label, provider, category, names) in &linux_specs {
            let mut matched = false;
            for name in names {
                if let Some(bin_path) = crate::monitor::resolve_command_path(name) {
                    let ps = bin_path.to_string_lossy().to_string();
                    if seen_paths.insert(ps.clone()) {
                        out.push(ScannedDesktopAppDto {
                            name: label.to_string(),
                            provider: provider.to_string(),
                            path: ps,
                            category: category.to_string(),
                        });
                        matched = true;
                        break;
                    }
                }
            }
            if !matched {
                for ddir in &desktop_dirs {
                    for name in names {
                        let df = ddir.join(format!("{name}.desktop"));
                        if df.is_file() {
                            let ps = df.to_string_lossy().to_string();
                            if seen_paths.insert(ps.clone()) {
                                out.push(ScannedDesktopAppDto {
                                    name: label.to_string(),
                                    provider: provider.to_string(),
                                    path: ps,
                                    category: category.to_string(),
                                });
                                matched = true;
                                break;
                            }
                        }
                    }
                    if matched {
                        break;
                    }
                }
            }
        }
    }

    out
}

#[allow(clippy::too_many_arguments)]
fn scan_local_models_on_disk(
    home: &Path,
    ollama_online: bool,
    live_ollama: &[String],
    mlx_online: bool,
    live_mlx: &[String],
    lmstudio_online: bool,
    live_lmstudio: &[String],
    ollama_url: &str,
    mlx_url: &str,
    lmstudio_url: &str,
) -> Vec<ScannedLocalModelDto> {
    let mut out = Vec::new();
    let mut seen_names = std::collections::HashSet::new();

    let clean_ollama = ollama_url.trim().trim_end_matches('/').to_string();
    let clean_mlx = mlx_url.trim().trim_end_matches('/').to_string();
    let clean_lm = lmstudio_url.trim().trim_end_matches('/').to_string();

    for m in live_ollama {
        if seen_names.insert(format!("ollama:{m}")) {
            out.push(ScannedLocalModelDto {
                id: format!("ollama:{m}"),
                name: m.clone(),
                runtime: "ollama".to_string(),
                category: classify_local_model(m).1.to_string(),
                path: home.join(".ollama/models").to_string_lossy().to_string(),
                size_bytes: 0,
                is_running: ollama_online,
                endpoint_url: clean_ollama.clone(),
            });
        }
    }

    for m in live_mlx {
        if seen_names.insert(format!("mlx:{m}")) {
            out.push(ScannedLocalModelDto {
                id: format!("mlx:{m}"),
                name: m.clone(),
                runtime: "mlx".to_string(),
                category: classify_local_model(m).1.to_string(),
                path: home.join(".cache/huggingface/hub").to_string_lossy().to_string(),
                size_bytes: 0,
                is_running: mlx_online,
                endpoint_url: clean_mlx.clone(),
            });
        }
    }

    for m in live_lmstudio {
        if seen_names.insert(format!("lmstudio:{m}")) {
            out.push(ScannedLocalModelDto {
                id: format!("lmstudio:{m}"),
                name: m.clone(),
                runtime: "lmstudio".to_string(),
                category: classify_local_model(m).1.to_string(),
                path: home.join(".lmstudio/models").to_string_lossy().to_string(),
                size_bytes: 0,
                is_running: lmstudio_online,
                endpoint_url: clean_lm.clone(),
            });
        }
    }

    let mut hf_roots = vec![home.join(".cache/huggingface/hub")];
    if let Some(hf_home) = std::env::var_os("HF_HOME") {
        hf_roots.push(PathBuf::from(hf_home).join("hub"));
    }
    for hf_hub in hf_roots {
        if let Ok(rd) = std::fs::read_dir(&hf_hub) {
            for entry in rd.flatten() {
                let dir_name = entry.file_name().to_string_lossy().to_string();
                let Some(repo_id) = parse_hf_model_dir_name(&dir_name) else {
                    continue;
                };
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let (runtime, category) = classify_local_model(&repo_id);
                let blobs = p.join("blobs");
                let size_bytes = if blobs.is_dir() {
                    dir_regular_bytes(&blobs, 1)
                } else {
                    dir_regular_bytes(&p, 2)
                };
                let is_live = runtime == "mlx" && live_mlx.iter().any(|m| m == &repo_id);
                let key = format!("{runtime}:{repo_id}");
                if seen_names.insert(key.clone()) {
                    out.push(ScannedLocalModelDto {
                        id: key,
                        name: repo_id,
                        runtime: runtime.to_string(),
                        category: category.to_string(),
                        path: p.to_string_lossy().to_string(),
                        size_bytes,
                        is_running: is_live && mlx_online,
                        endpoint_url: if runtime == "mlx" {
                            clean_mlx.clone()
                        } else {
                            String::new()
                        },
                    });
                }
            }
        }
    }

    let mut ollama_manifest_roots = vec![
        home.join(".ollama/models/manifests/registry.ollama.ai/library"),
        home.join("AppData/Local/Ollama/models/manifests/registry.ollama.ai/library"),
    ];
    if let Some(ollama_models_env) = std::env::var_os("OLLAMA_MODELS") {
        ollama_manifest_roots.push(
            PathBuf::from(ollama_models_env)
                .join("manifests")
                .join("registry.ollama.ai")
                .join("library"),
        );
    }
    for ollama_manifests in ollama_manifest_roots {
        if let Ok(models) = std::fs::read_dir(&ollama_manifests) {
            for model_dir in models.flatten() {
                let model_name = model_dir.file_name().to_string_lossy().to_string();
                if !model_dir.path().is_dir() {
                    continue;
                }
                if let Ok(tags) = std::fs::read_dir(model_dir.path()) {
                    for tag_entry in tags.flatten() {
                        if !tag_entry.path().is_file() {
                            continue;
                        }
                        let tag = tag_entry.file_name().to_string_lossy().to_string();
                        let full = format!("{model_name}:{tag}");
                        let key = format!("ollama:{full}");
                        if seen_names.insert(key.clone()) {
                            out.push(ScannedLocalModelDto {
                                id: key,
                                name: full,
                                runtime: "ollama".to_string(),
                                category: classify_local_model(&model_name).1.to_string(),
                                path: tag_entry.path().to_string_lossy().to_string(),
                                size_bytes: tag_entry.metadata().map(|m| m.len()).unwrap_or(0),
                                is_running: false,
                                endpoint_url: clean_ollama.clone(),
                            });
                        }
                    }
                }
            }
        }
    }

    let mut lm_roots = vec![
        home.join(".lmstudio/models"),
        home.join(".cache/lm-studio/models"),
        home.join("AppData/Roaming/LM Studio/models"),
        home.join(".cache/skillpass-models"),
    ];
    if let Some(local_app) = std::env::var_os("LOCALAPPDATA") {
        lm_roots.push(PathBuf::from(local_app).join("LM-Studio").join("models"));
    }
    for lm_root in lm_roots {
        if !lm_root.is_dir() {
            continue;
        }
        let is_sp_cache = lm_root.ends_with("skillpass-models");
        let mut stack = vec![(lm_root, 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if depth > 3 {
                continue;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    let lower_f = fname.to_ascii_lowercase();
                    if lower_f.ends_with(".gguf")
                        || lower_f.ends_with(".safetensors")
                        || lower_f.ends_with(".onnx")
                        || lower_f.ends_with(".hef")
                        || (is_sp_cache && lower_f == "model-manifest.json")
                    {
                        let rt = if is_sp_cache { "skillpass" } else { "lmstudio" };
                        let display = if is_sp_cache {
                            dir.file_name()
                                .map(|n| n.to_string_lossy().to_string())
                                .unwrap_or_else(|| fname.clone())
                        } else {
                            fname.clone()
                        };
                        let key = format!("{rt}:{display}");
                        if seen_names.insert(key.clone()) {
                            out.push(ScannedLocalModelDto {
                                id: key,
                                name: display,
                                runtime: rt.to_string(),
                                category: classify_local_model(&p.to_string_lossy()).1.to_string(),
                                path: p.to_string_lossy().to_string(),
                                size_bytes: entry.metadata().map(|m| m.len()).unwrap_or(0),
                                is_running: false,
                                endpoint_url: if is_sp_cache { String::new() } else { clean_lm.clone() },
                            });
                        }
                    }
                } else if p.is_dir() && depth < 3 {
                    stack.push((p, depth + 1));
                }
            }
        }
    }

    out.sort_by(|a, b| {
        b.is_running
            .cmp(&a.is_running)
            .then_with(|| a.runtime.cmp(&b.runtime))
            .then_with(|| b.size_bytes.cmp(&a.size_bytes))
            .then_with(|| a.name.cmp(&b.name))
    });
    out
}

pub(crate) fn extract_mcp_server_names_safely(json_bytes: &[u8]) -> Vec<String> {
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(json_bytes) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for key in ["mcpServers", "mcp_servers"] {
        if let Some(obj) = val.get(key).and_then(|v| v.as_object()) {
            for k in obj.keys() {
                if !names.contains(k) {
                    names.push(k.clone());
                }
            }
        }
    }
    names.sort();
    names
}

fn scan_agent_homes(home: &Path) -> Vec<ScannedAgentHomeDto> {
    let targets: [(&str, &str, PathBuf); 13] = [
        ("Claude Code Home", "claude", home.join(".claude")),
        ("Codex Home", "codex", home.join(".codex")),
        ("Gemini Home", "gemini", home.join(".gemini")),
        ("Antigravity Home", "antigravity", home.join(".gemini/antigravity")),
        ("Global Skills (.agents)", "agents", home.join(".agents")),
        ("Pinokio Workspace", "pinokio", home.join("pinokio")),
        ("Cursor Home", "cursor", home.join(".cursor")),
        ("Windsurf Home", "windsurf", home.join(".windsurf")),
        ("Ollama Models", "ollama", home.join(".ollama")),
        ("LM Studio", "lmstudio", home.join(".lmstudio")),
        (
            "Claude Desktop Support",
            "claude",
            home.join("Library/Application Support/Claude"),
        ),
        (
            "Codex App Support",
            "codex",
            home.join("Library/Application Support/Codex"),
        ),
        (
            "Antigravity App Support",
            "antigravity",
            home.join("Library/Application Support/Antigravity"),
        ),
    ];

    let safe_config_names = [
        "settings.json",
        "config.toml",
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
        "mcp_config.json",
        ".mcp.json",
        "claude_desktop_config.json",
    ];

    let mut out = Vec::new();
    for (name, provider, dir) in targets {
        if !dir.is_dir() {
            continue;
        }
        let entry_count = std::fs::read_dir(&dir)
            .map(|r| r.flatten().count())
            .unwrap_or(0);
        let skills_count = std::fs::read_dir(dir.join("skills"))
            .map(|r| r.flatten().count())
            .unwrap_or(0);
        let sessions_count = ["sessions", "conversations", "brain", "projects"]
            .iter()
            .filter_map(|sub| std::fs::read_dir(dir.join(sub)).ok())
            .map(|r| r.flatten().count())
            .sum();

        let mut mcp_servers = Vec::new();
        let mut config_files = Vec::new();
        for cfg_name in safe_config_names {
            let cfg_path = dir.join(cfg_name);
            if cfg_path.is_file() {
                config_files.push(cfg_name.to_string());
                if cfg_name.ends_with(".json")
                    && let Ok(meta) = std::fs::metadata(&cfg_path)
                    && meta.len() <= 512 * 1024
                    && let Ok(bytes) = std::fs::read(&cfg_path)
                {
                    for srv in extract_mcp_server_names_safely(&bytes) {
                        if !mcp_servers.contains(&srv) {
                            mcp_servers.push(srv);
                        }
                    }
                }
            }
        }

        out.push(ScannedAgentHomeDto {
            name: name.to_string(),
            provider: provider.to_string(),
            path: dir.to_string_lossy().to_string(),
            entry_count,
            skills_count,
            sessions_count,
            mcp_servers,
            config_files,
        });
    }
    out
}

fn classify_agent_file(file_name: &str) -> Option<(&'static str, &'static str)> {
    match file_name {
        "AGENTS.md" => Some(("instructions", "codex")),
        "CLAUDE.md" => Some(("instructions", "claude")),
        "GEMINI.md" => Some(("instructions", "gemini")),
        "SKILL.md" => Some(("skill", "agents")),
        ".mcp.json" | "mcp_config.json" | "mcp.json" | "claude_desktop_config.json" => {
            Some(("mcp_config", "mcp"))
        }
        ".cursorrules" => Some(("instructions", "cursor")),
        ".windsurfrules" => Some(("instructions", "windsurf")),
        _ => None,
    }
}

pub(crate) fn scan_workspace_agent_files(roots: &[PathBuf]) -> Vec<ScannedAgentFileDto> {
    let skip_dirs = [
        ".git",
        "node_modules",
        "target",
        ".next",
        "dist",
        "build",
        ".venv",
        "venv",
        "__pycache__",
        ".cache",
        "Library",
        "blobs",
        "Trash",
        ".Trash",
    ];
    let mut out = Vec::new();
    let mut seen_paths = std::collections::HashSet::new();

    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let mut stack: Vec<(PathBuf, usize, String)> = vec![(
            root.clone(),
            0,
            root.file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| root.to_string_lossy().to_string()),
        )];
        while let Some((dir, depth, project_label)) = stack.pop() {
            if out.len() >= 300 || depth > 4 {
                continue;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                if out.len() >= 300 {
                    break;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_string();
                let p = entry.path();
                if ft.is_file() {
                    if let Some((kind, provider)) = classify_agent_file(&fname) {
                        let path_str = p.to_string_lossy().to_string();
                        if seen_paths.insert(path_str.clone()) {
                            let meta = entry.metadata().ok();
                            let modified_ms = meta
                                .as_ref()
                                .and_then(|m| m.modified().ok())
                                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            out.push(ScannedAgentFileDto {
                                name: fname,
                                kind: kind.to_string(),
                                provider: provider.to_string(),
                                path: path_str,
                                parent_project: project_label.clone(),
                                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
                                modified_ms,
                            });
                        }
                    }
                } else if ft.is_dir() && depth < 4 {
                    if matches!(fname.as_str(), ".agents" | ".claude" | ".codex" | ".gemini")
                        && depth <= 3
                    {
                        let path_str = p.to_string_lossy().to_string();
                        if seen_paths.insert(path_str.clone()) {
                            out.push(ScannedAgentFileDto {
                                name: fname.clone(),
                                kind: "agent_dir".to_string(),
                                provider: fname.trim_start_matches('.').to_string(),
                                path: path_str,
                                parent_project: project_label.clone(),
                                size_bytes: 0,
                                modified_ms: 0,
                            });
                        }
                    }
                    if skip_dirs.contains(&fname.as_str()) {
                        continue;
                    }
                    let next_proj = if depth == 0 {
                        fname
                    } else {
                        project_label.clone()
                    };
                    stack.push((p, depth + 1, next_proj));
                }
            }
        }
    }

    out.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.path.cmp(&b.path)));
    out
}

fn local_uri_to_path(uri: &str) -> Option<PathBuf> {
    let trimmed = uri.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = if let Some(rest) = trimmed.strip_prefix("local://") {
        rest
    } else if !trimmed.contains("://") {
        trimmed
    } else {
        return None;
    };
    let p = PathBuf::from(raw);
    if p.is_dir() { Some(p) } else { None }
}

fn build_scan_roots(home: &Path, vault: &VaultManager, user_roots: &[String]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push_dir = |p: PathBuf| {
        if p.is_dir() {
            let key = p.to_string_lossy().to_string();
            if seen.insert(key) {
                roots.push(p);
            }
        }
    };

    for raw in user_roots {
        if let Some(p) = local_uri_to_path(raw) {
            push_dir(p);
        }
    }
    if let Ok(projects) = vault.list_projects() {
        for prj in projects {
            for f in prj.folders {
                if let Some(p) = local_uri_to_path(&f.uri) {
                    push_dir(p);
                }
            }
        }
    }
    for rel in [
        "Documents/dev",
        "Projects",
        "Code",
        ".agents",
        ".claude",
        ".codex",
        ".gemini/antigravity",
    ] {
        push_dir(home.join(rel));
    }
    roots
}

pub async fn scan_machine_agents_core(
    state: &AppState,
    req: ScanMachineAgentsReq,
) -> Result<MachineAgentScanDto> {
    let home = user_home_dir();
    let ollama_url = if req.ollama_url.trim().is_empty() {
        default_ollama_url()
    } else {
        req.ollama_url.trim().trim_end_matches('/').to_string()
    };
    let mlx_url = if req.mlx_url.trim().is_empty() {
        default_mlx_url()
    } else {
        req.mlx_url.trim().trim_end_matches('/').to_string()
    };
    let lmstudio_url = if req.lmstudio_url.trim().is_empty() {
        default_lmstudio_url()
    } else {
        req.lmstudio_url.trim().trim_end_matches('/').to_string()
    };

    let ((ollama_online, live_ollama), (mlx_online, live_mlx), (lm_online, live_lm)) =
        tokio::join!(
            probe_ollama_models(&ollama_url),
            probe_openai_models(&mlx_url),
            probe_openai_models(&lmstudio_url)
        );

    let home_scan = home.clone();
    let live_ollama_scan = live_ollama.clone();
    let live_mlx_scan = live_mlx.clone();
    let live_lm_scan = live_lm.clone();
    let ollama_url_scan = ollama_url.clone();
    let mlx_url_scan = mlx_url.clone();
    let lmstudio_url_scan = lmstudio_url.clone();
    let (apps, local_models, agent_homes) = tokio::task::spawn_blocking(move || {
        let apps = detect_installed_desktop_apps(&home_scan);
        let local_models = scan_local_models_on_disk(
            &home_scan,
            ollama_online,
            &live_ollama_scan,
            mlx_online,
            &live_mlx_scan,
            lm_online,
            &live_lm_scan,
            &ollama_url_scan,
            &mlx_url_scan,
            &lmstudio_url_scan,
        );
        let agent_homes = scan_agent_homes(&home_scan);
        (apps, local_models, agent_homes)
    })
    .await?;

    let vault = state.vault.clone();
    let user_roots = req.scan_roots.clone();
    let home_for_roots = home.clone();
    let scan_roots = tokio::task::spawn_blocking(move || {
        build_scan_roots(&home_for_roots, &vault, &user_roots)
    })
    .await?;

    let roots_clone = scan_roots.clone();
    let workspace_files =
        tokio::task::spawn_blocking(move || scan_workspace_agent_files(&roots_clone)).await?;

    let agents = discover_and_sync_agents_with_probes(
        state,
        &ollama_url,
        &mlx_url,
        &lmstudio_url,
        ollama_online,
        &live_ollama,
        mlx_online,
        &live_mlx,
        lm_online,
        &live_lm,
        &local_models,
        &apps,
    )
    .await?;

    let live_servers = vec![
        LiveServerStatusDto {
            id: "ollama".to_string(),
            name: "Ollama".to_string(),
            url: ollama_url,
            online: ollama_online,
            model_count: if ollama_online {
                live_ollama.len()
            } else {
                local_models.iter().filter(|m| m.runtime == "ollama").count()
            },
        },
        LiveServerStatusDto {
            id: "mlx".to_string(),
            name: "Apple MLX".to_string(),
            url: mlx_url,
            online: mlx_online,
            model_count: if mlx_online {
                live_mlx.len()
            } else {
                local_models.iter().filter(|m| m.runtime == "mlx").count()
            },
        },
        LiveServerStatusDto {
            id: "lmstudio".to_string(),
            name: "LM Studio".to_string(),
            url: lmstudio_url,
            online: lm_online,
            model_count: if lm_online {
                live_lm.len()
            } else {
                local_models.iter().filter(|m| m.runtime == "lmstudio").count()
            },
        },
    ];

    Ok(MachineAgentScanDto {
        scanned_at_ms: now_ms(),
        host_os: std::env::consts::OS.to_string(),
        home_dir: home.to_string_lossy().to_string(),
        scan_roots: scan_roots
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        live_servers,
        agents,
        installed_apps: apps,
        local_models,
        agent_homes,
        workspace_files,
    })
}

pub async fn discover_and_sync_agents(
    state: &AppState,
    ollama_url: &str,
    mlx_url: &str,
) -> Result<Vec<AgentDto>> {
    let home = user_home_dir();
    let lmstudio_url = default_lmstudio_url();
    let ((ollama_online, ollama_models), (mlx_online, mlx_models), (lm_online, lm_models)) =
        tokio::join!(
            probe_ollama_models(ollama_url),
            probe_openai_models(mlx_url),
            probe_openai_models(&lmstudio_url)
        );
    let apps = detect_installed_desktop_apps(&home);
    let local_models = scan_local_models_on_disk(
        &home,
        ollama_online,
        &ollama_models,
        mlx_online,
        &mlx_models,
        lm_online,
        &lm_models,
        ollama_url,
        mlx_url,
        &lmstudio_url,
    );
    discover_and_sync_agents_with_probes(
        state,
        ollama_url,
        mlx_url,
        &lmstudio_url,
        ollama_online,
        &ollama_models,
        mlx_online,
        &mlx_models,
        lm_online,
        &lm_models,
        &local_models,
        &apps,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn discover_and_sync_agents_with_probes(
    state: &AppState,
    ollama_url: &str,
    mlx_url: &str,
    lmstudio_url: &str,
    ollama_online: bool,
    ollama_models: &[String],
    mlx_online: bool,
    mlx_models: &[String],
    lm_online: bool,
    lm_models: &[String],
    local_models: &[ScannedLocalModelDto],
    apps: &[ScannedDesktopAppDto],
) -> Result<Vec<AgentDto>> {
    let home = user_home_dir();

    let codex_bin = find_binary(&["codex"], &["/opt/homebrew/bin/codex", "/usr/local/bin/codex"]);
    let claude_bin = find_binary(
        &["claude"],
        &["/opt/homebrew/bin/claude", "/usr/local/bin/claude"],
    );
    let agy_bin = find_binary(
        &["agy", "antigravity"],
        &[
            "/opt/homebrew/bin/agy",
            "/usr/local/bin/agy",
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
        ],
    );
    let gemini_bin = find_binary(
        &["gemini"],
        &["/opt/homebrew/bin/gemini", "/usr/local/bin/gemini"],
    );
    let ollama_bin = find_binary(
        &["ollama"],
        &["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"],
    );
    let mlx_bin = find_binary(
        &["mlx_lm.server", "mlx_lm.generate"],
        &["/opt/homebrew/bin/mlx_lm.server"],
    );

    let has_app = |prov: &str| apps.iter().find(|a| a.provider == prov);

    let mut presets = vec![
        UpsertAgentReq {
            id: Some("agent_codex".to_string()),
            name: "OpenAI Codex".to_string(),
            provider: "codex".to_string(),
            kind: "cli".to_string(),
            endpoint_url: String::new(),
            model_name: "codex".to_string(),
            binary_path: codex_bin
                .clone()
                .or_else(|| has_app("codex").map(|a| a.path.clone()))
                .unwrap_or_default(),
            status: if codex_bin.is_some() || home.join(".codex").exists() || has_app("codex").is_some() {
                "detected".to_string()
            } else {
                "mcp_ready".to_string()
            },
            capabilities: vec!["code".into(), "mcp".into(), "tasks".into()],
            notes: "Codex CLI / Desktop / MCP kliens csatlakoztatás a ProjectPass-hoz és EditPass-hoz.".into(),
        },
        UpsertAgentReq {
            id: Some("agent_claude".to_string()),
            name: "Anthropic Claude Code".to_string(),
            provider: "claude".to_string(),
            kind: "cli".to_string(),
            endpoint_url: String::new(),
            model_name: "claude-sonnet".to_string(),
            binary_path: claude_bin
                .clone()
                .or_else(|| has_app("claude").map(|a| a.path.clone()))
                .unwrap_or_default(),
            status: if claude_bin.is_some() || home.join(".claude").exists() || has_app("claude").is_some() {
                "detected".to_string()
            } else {
                "mcp_ready".to_string()
            },
            capabilities: vec!["code".into(), "mcp".into(), "tasks".into()],
            notes: "Claude Code CLI / Desktop MCP integráció.".into(),
        },
        UpsertAgentReq {
            id: Some("agent_antigravity".to_string()),
            name: "Antigravity Agent".to_string(),
            provider: "antigravity".to_string(),
            kind: "cli".to_string(),
            endpoint_url: String::new(),
            model_name: "antigravity".to_string(),
            binary_path: agy_bin
                .clone()
                .or_else(|| has_app("antigravity").map(|a| a.path.clone()))
                .unwrap_or_default(),
            status: if agy_bin.is_some()
                || home.join(".gemini/antigravity").exists()
                || has_app("antigravity").is_some()
            {
                "detected".to_string()
            } else {
                "mcp_ready".to_string()
            },
            capabilities: vec!["ide".into(), "mcp".into(), "workflows".into()],
            notes: "Google Antigravity IDE / CLI és natív MCP összeköttetés.".into(),
        },
        UpsertAgentReq {
            id: Some("agent_gemini".to_string()),
            name: "Google Gemini".to_string(),
            provider: "gemini".to_string(),
            kind: "cli".to_string(),
            endpoint_url: String::new(),
            model_name: "gemini-2.5-pro".to_string(),
            binary_path: gemini_bin
                .clone()
                .or_else(|| has_app("gemini").map(|a| a.path.clone()))
                .unwrap_or_default(),
            status: if gemini_bin.is_some() || home.join(".gemini").exists() || has_app("gemini").is_some() {
                "detected".to_string()
            } else {
                "mcp_ready".to_string()
            },
            capabilities: vec!["reasoning".into(), "mcp".into(), "tasks".into()],
            notes: "Gemini App / CLI és MCP bridge.".into(),
        },
        UpsertAgentReq {
            id: Some("agent_perplexity".to_string()),
            name: "Perplexity MCP".to_string(),
            provider: "perplexity".to_string(),
            kind: "mcp_client".to_string(),
            endpoint_url: "http://127.0.0.1:47832/mcp".to_string(),
            model_name: "sonar-pro".to_string(),
            binary_path: has_app("perplexity").map(|a| a.path.clone()).unwrap_or_default(),
            status: if has_app("perplexity").is_some() {
                "detected".to_string()
            } else {
                "mcp_ready".to_string()
            },
            capabilities: vec!["research".into(), "mcp".into()],
            notes: "Külső Perplexity App / MCP kliens csatlakoztatása a SkillPass Space MCP-hez.".into(),
        },
        UpsertAgentReq {
            id: Some("agent_grok".to_string()),
            name: "xAI Grok MCP".to_string(),
            provider: "grok".to_string(),
            kind: "mcp_client".to_string(),
            endpoint_url: "http://127.0.0.1:47832/mcp".to_string(),
            model_name: "grok-3".to_string(),
            binary_path: String::new(),
            status: "mcp_ready".to_string(),
            capabilities: vec!["reasoning".into(), "mcp".into()],
            notes: "Külső Grok / xAI kliens csatlakoztatása a SkillPass Space MCP-hez.".into(),
        },
    ];

    let clean_ollama_url = ollama_url.trim().trim_end_matches('/');
    let cached_ollama: Vec<String> = local_models
        .iter()
        .filter(|m| m.runtime == "ollama")
        .map(|m| m.name.clone())
        .collect();
    if ollama_models.is_empty() && cached_ollama.is_empty() {
        presets.push(UpsertAgentReq {
            id: Some("agent_ollama_default".to_string()),
            name: "Ollama (Helyi LLM)".to_string(),
            provider: "ollama".to_string(),
            kind: "local_llm".to_string(),
            endpoint_url: clean_ollama_url.to_string(),
            model_name: "llama3.2".to_string(),
            binary_path: ollama_bin.clone().unwrap_or_default(),
            status: if ollama_online {
                "online".to_string()
            } else if ollama_bin.is_some() {
                "installed".to_string()
            } else {
                "offline".to_string()
            },
            capabilities: vec!["local".into(), "live_dispatch".into()],
            notes: "Helyi Ollama szerver (http://127.0.0.1:11434). Indítsd el a modellek listázásához.".into(),
        });
    } else {
        let list: Vec<(String, bool)> = if !ollama_models.is_empty() {
            ollama_models.iter().cloned().map(|m| (m, true)).collect()
        } else {
            cached_ollama.into_iter().map(|m| (m, false)).collect()
        };
        for (model, is_live) in list.into_iter().take(12) {
            let safe_id = format!(
                "agent_ollama_{}",
                model
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                    .collect::<String>()
            );
            presets.push(UpsertAgentReq {
                id: Some(safe_id),
                name: format!("Ollama · {model}"),
                provider: "ollama".to_string(),
                kind: "local_llm".to_string(),
                endpoint_url: clean_ollama_url.to_string(),
                model_name: model,
                binary_path: ollama_bin.clone().unwrap_or_default(),
                status: if is_live && ollama_online {
                    "online".to_string()
                } else {
                    "cached".to_string()
                },
                capabilities: vec!["local".into(), "live_dispatch".into()],
                notes: if is_live {
                    "Aktív helyi Ollama modell közvetlen feladatkiosztáshoz.".into()
                } else {
                    "Gépen gyorsítótárazott Ollama modell (futtatható `ollama serve` indítása után).".into()
                },
            });
        }
    }

    let clean_mlx_url = mlx_url.trim().trim_end_matches('/');
    let is_apple_silicon = std::env::consts::OS == "macos" && std::env::consts::ARCH == "aarch64";
    let cached_mlx_llms: Vec<String> = local_models
        .iter()
        .filter(|m| m.runtime == "mlx" && (m.category == "llm" || m.category == "vision"))
        .map(|m| m.name.clone())
        .collect();
    if mlx_models.is_empty() && cached_mlx_llms.is_empty() {
        if is_apple_silicon {
            presets.push(UpsertAgentReq {
                id: Some("agent_mlx_default".to_string()),
                name: "Apple MLX Local Server".to_string(),
                provider: "mlx".to_string(),
                kind: "local_llm".to_string(),
                endpoint_url: clean_mlx_url.to_string(),
                model_name: "mlx-community/Qwen2.5-7B-Instruct-4bit".to_string(),
                binary_path: mlx_bin.clone().unwrap_or_default(),
                status: if mlx_bin.is_some() {
                    "installed".to_string()
                } else {
                    "offline".to_string()
                },
                capabilities: vec!["local".into(), "apple_silicon".into(), "live_dispatch".into()],
                notes: "Apple Silicon MLX LM OpenAI-kompatibilis szerver (pl. mlx_lm.server --port 8080).".into(),
            });
        }
    } else {
        let mut combined_mlx: Vec<(String, bool)> = Vec::new();
        for m in mlx_models {
            combined_mlx.push((m.clone(), true));
        }
        for m in cached_mlx_llms {
            if !mlx_models.iter().any(|x| x == &m) {
                combined_mlx.push((m, false));
            }
        }
        for (model, is_live) in combined_mlx.into_iter().take(16) {
            let safe_id = format!(
                "agent_mlx_{}",
                model
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                    .collect::<String>()
            );
            let short = model.split('/').next_back().unwrap_or(&model);
            presets.push(UpsertAgentReq {
                id: Some(safe_id),
                name: format!("MLX · {short}"),
                provider: "mlx".to_string(),
                kind: "local_llm".to_string(),
                endpoint_url: clean_mlx_url.to_string(),
                model_name: model,
                binary_path: mlx_bin.clone().unwrap_or_default(),
                status: if is_live && mlx_online {
                    "online".to_string()
                } else {
                    "cached".to_string()
                },
                capabilities: vec!["local".into(), "apple_silicon".into(), "live_dispatch".into()],
                notes: if is_live {
                    "Aktív Apple MLX modell közvetlen OpenAI-kompatibilis feladatkiosztáshoz.".into()
                } else {
                    "Lemezre letöltött Apple MLX modell (~/.cache/huggingface/hub) — futtatáshoz indítsd a mlx_lm.server-t.".into()
                },
            });
        }
    }

    let clean_lm_url = lmstudio_url.trim().trim_end_matches('/');
    let lm_app = has_app("lmstudio");
    let cached_lm: Vec<String> = local_models
        .iter()
        .filter(|m| m.runtime == "lmstudio")
        .map(|m| m.name.clone())
        .collect();
    if lm_models.is_empty() && cached_lm.is_empty() {
        presets.push(UpsertAgentReq {
            id: Some("agent_lmstudio_default".to_string()),
            name: "LM Studio (Windows / Cross-OS GGUF)".to_string(),
            provider: "lmstudio".to_string(),
            kind: "local_llm".to_string(),
            endpoint_url: clean_lm_url.to_string(),
            model_name: "local-gguf".to_string(),
            binary_path: lm_app.map(|a| a.path.clone()).unwrap_or_default(),
            status: if lm_online {
                "online".to_string()
            } else if lm_app.is_some() {
                "installed".to_string()
            } else {
                "offline".to_string()
            },
            capabilities: vec!["local".into(), "gguf".into(), "sandboxed".into(), "live_dispatch".into()],
            notes: "LM Studio helyi OpenAI-kompatibilis GGUF / CUDA / DirectML futtató (http://127.0.0.1:1234/v1).".into(),
        });
    } else {
        let mut combined_lm: Vec<(String, bool)> = Vec::new();
        for m in lm_models {
            combined_lm.push((m.clone(), true));
        }
        for m in cached_lm {
            if !lm_models.iter().any(|x| x == &m) {
                combined_lm.push((m, false));
            }
        }
        for (model, is_live) in combined_lm.into_iter().take(12) {
            let safe_id = format!(
                "agent_lmstudio_{}",
                model
                    .chars()
                    .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                    .collect::<String>()
            );
            presets.push(UpsertAgentReq {
                id: Some(safe_id),
                name: format!("LM Studio · {model}"),
                provider: "lmstudio".to_string(),
                kind: "local_llm".to_string(),
                endpoint_url: clean_lm_url.to_string(),
                model_name: model,
                binary_path: lm_app.map(|a| a.path.clone()).unwrap_or_default(),
                status: if is_live && lm_online {
                    "online".to_string()
                } else {
                    "cached".to_string()
                },
                capabilities: vec!["local".into(), "gguf".into(), "sandboxed".into(), "live_dispatch".into()],
                notes: "LM Studio GGUF modell lokális OpenAI-kompatibilis végponttal.".into(),
            });
        }
    }

    if let Some(llama_bin) = find_binary(&["llama-server", "llama-cli"], &[]) {
        presets.push(UpsertAgentReq {
            id: Some("agent_llamacpp_local".to_string()),
            name: "llama.cpp Server (Sandbox Ready)".to_string(),
            provider: "llamacpp".to_string(),
            kind: "local_llm".to_string(),
            endpoint_url: "http://127.0.0.1:8080/v1".to_string(),
            model_name: "local.gguf".to_string(),
            binary_path: llama_bin,
            status: "installed".to_string(),
            capabilities: vec!["local".into(), "gguf".into(), "sandboxed".into(), "live_dispatch".into()],
            notes: "Natív GGUF futtató CUDA / DirectML / Vulkan gyorsítással hálózatmentes sandboxban.".into(),
        });
    }

    let vault = state.vault.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<AgentDto>> {
        for preset in presets {
            vault.upsert_agent(preset)?;
        }
        vault.list_agents()
    })
    .await?
}

fn ensure_project_talk_channel(vault: &VaultManager, project_id: &str) -> Result<String> {
    let channels = vault.list_talk_channels()?;
    if !project_id.trim().is_empty()
        && let Some(existing) = channels.iter().find(|c| c.project_id == project_id)
    {
        return Ok(existing.id.clone());
    }

    let proj_name = vault
        .list_projects()?
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.name)
        .unwrap_or_else(|| "AgentPass".to_string());

    if project_id.trim().is_empty()
        && let Some(first) = channels.first()
    {
        return Ok(first.id.clone());
    }

    let ch = vault.create_talk_channel(CreateTalkChannelReq {
        name: format!("🤖 {proj_name} · Agentok"),
        topic: "ProjectPass <-> AgentPass & TalkPass munkanapló".to_string(),
        kind: "project".to_string(),
        project_id: project_id.to_string(),
        linked_folder_uri: String::new(),
        participants: vec!["SkillPass Space".to_string(), "AgentPass".to_string()],
        meeting_notes: String::new(),
        ..Default::default()
    })?;
    Ok(ch.id)
}

pub(crate) async fn dispatch_agent_session_core(
    state: &AppState,
    req: DispatchAgentReq,
) -> Result<DispatchAgentResultDto> {
    let prompt = req.prompt.trim().to_string();
    if prompt.is_empty() {
        anyhow::bail!("A feladat / prompt megadása kötelező.");
    }

    let vault = state.vault.clone();
    let agent_id = req.agent_id.clone();
    let project_id = req.project_id.clone();
    let task_id = req.task_id.clone();
    let req_channel_id = req.talk_channel_id.clone();
    let title_override = req.title.clone();
    let prompt_copy = prompt.clone();

    let local_id = crate::talk_mesh::resolve_local_identity(state).await;
    let id_for_dispatch = local_id.clone();

    let (agent, channel_id, session, mut dispatch_msg) = tokio::task::spawn_blocking(move || -> Result<_> {
        let agent = vault
            .get_agent(&agent_id)?
            .with_context(|| format!("Agent not found: {agent_id}"))?;
        if let Err(block_reason) = crate::gov::runtime::preflight_dispatch_gov_check(
            &vault,
            &agent.id,
            &project_id,
            &agent.provider,
        ) {
            anyhow::bail!("{block_reason}");
        }
        let ch_id = if !req_channel_id.trim().is_empty() {
            req_channel_id
        } else {
            ensure_project_talk_channel(&vault, &project_id)?
        };

        let sess_title = if !title_override.trim().is_empty() {
            title_override.trim().to_string()
        } else {
            let snippet: String = prompt_copy.chars().take(48).collect();
            format!("{} — {}", agent.name, snippet)
        };

        let session = vault.create_agent_session(CreateAgentSessionReq {
            agent_id: agent.id.clone(),
            agent_name: agent.name.clone(),
            provider: agent.provider.clone(),
            project_id: project_id.clone(),
            task_id: task_id.clone(),
            talk_channel_id: ch_id.clone(),
            title: sess_title,
            status: "dispatched".to_string(),
            prompt: prompt_copy.clone(),
            response_text: String::new(),
        })?;

        let log_body = if task_id.trim().is_empty() {
            format!("📤 [AgentPass -> {}] Feladat kiosztva:\n{}", agent.name, prompt_copy)
        } else {
            format!(
                "📤 [AgentPass -> {}] (#{} feladat) Feladat kiosztva:\n{}",
                agent.name, task_id, prompt_copy
            )
        };
        let mut d_req = CreateTalkMessageReq {
            sender: "ProjectPass".to_string(),
            kind: "agent_dispatch".to_string(),
            body: log_body,
            translated_body: String::new(),
            lang: "hu".to_string(),
            attachment_uri: String::new(),
            attachment_name: session.id.clone(),
            sender_type: "system".to_string(),
            sender_agent_id: agent.id.clone(),
            sender_agent_provider: agent.provider.clone(),
            sender_agent_model: agent.model_name.clone(),
            ..Default::default()
        };
        crate::talk_mesh::stamp_outgoing_message_req(&mut d_req, &id_for_dispatch);
        let dispatch_msg = vault.add_talk_message(&ch_id, d_req)?;

        Ok((agent, ch_id, session, dispatch_msg))
    })
    .await??;

    let prepare_ai_prompt = |base_url: &str, sess_id: &str, raw: &str| -> std::result::Result<(String, bool), String> {
        if crate::enforce_outbound_egress(state, "agent_ai_dispatch", base_url).is_err() {
            return Err(format!(
                "Offline / Air-Gapped mód aktív: külső AI végpont blokkolva ({base_url})."
            ));
        }
        let host = crate::extract_host_for_egress(base_url);
        if crate::is_private_or_vpn_host(&host) {
            return Ok((raw.to_string(), false));
        }
        match state.vault.redact_for_ai(
            raw,
            &filepass_vault::pii::PiiRedactionPolicy::default(),
            Some(sess_id),
        ) {
            Ok(res) => {
                if res.secrets_redacted_count > 0 || res.pii_tokens_count > 0 {
                    let _ = state.vault.append_audit_chain_entry(
                        "agent_guard",
                        "agent_ai_pii_redacted",
                        &host,
                        serde_json::json!({
                            "session_id": sess_id,
                            "secrets_redacted": res.secrets_redacted_count,
                            "pii_tokens": res.pii_tokens_count,
                        }),
                    );
                }
                Ok((res.redacted_text, true))
            }
            Err(_) => Ok((raw.to_string(), false)),
        }
    };

    // Live execution for Ollama / MLX if requested
    let mut final_status = if agent.provider == "ollama" || agent.provider == "mlx" {
        "completed".to_string()
    } else {
        "queued_mcp".to_string()
    };
    let response_text = if req.execute_live && agent.provider == "ollama" {
        let base = if agent.endpoint_url.trim().is_empty() {
            default_ollama_url()
        } else {
            agent.endpoint_url.trim().trim_end_matches('/').to_string()
        };
        let model = if agent.model_name.trim().is_empty() {
            "llama3.2".to_string()
        } else {
            agent.model_name.clone()
        };
        match prepare_ai_prompt(&base, &session.id, &prompt) {
            Err(blocked_msg) => {
                final_status = "blocked".to_string();
                blocked_msg
            }
            Ok((outbound_prompt, was_redacted)) => {
                let client = filepass_auth::net::build_http_client(
                    Some(&format!("SkillPass/{CURRENT_VERSION}")),
                    Duration::from_secs(30),
                );
                let body = serde_json::json!({
                    "model": model,
                    "prompt": outbound_prompt,
                    "stream": false
                });
                let body_bytes = serde_json::to_vec(&body).unwrap_or_default();
                match client
                    .post(format!("{base}/api/generate"))
                    .header("Content-Type", "application/json")
                    .body(body_bytes)
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        let raw_ans = resp
                            .bytes()
                            .await
                            .ok()
                            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                            .and_then(|v| v.get("response").and_then(|r| r.as_str()).map(str::to_string))
                            .unwrap_or_else(|| "Ollama üres választ adott.".to_string());
                        if was_redacted {
                            state
                                .vault
                                .rehydrate_from_ai(&raw_ans, None, Some(&session.id))
                                .unwrap_or(raw_ans)
                        } else {
                            raw_ans
                        }
                    }
                    Ok(resp) => {
                        final_status = "error".to_string();
                        format!("Ollama hiba ({})", resp.status())
                    }
                    Err(e) => {
                        final_status = "queued_mcp".to_string();
                        format!("Az Ollama szerver nem elérhető ({base}): {e}")
                    }
                }
            }
        }
    } else if req.execute_live && agent.provider == "mlx" {
        let base = if agent.endpoint_url.trim().is_empty() {
            default_mlx_url()
        } else {
            agent.endpoint_url.trim().trim_end_matches('/').to_string()
        };
        let model = if agent.model_name.trim().is_empty() {
            "default".to_string()
        } else {
            agent.model_name.clone()
        };
        match prepare_ai_prompt(&base, &session.id, &prompt) {
            Err(blocked_msg) => {
                final_status = "blocked".to_string();
                blocked_msg
            }
            Ok((outbound_prompt, was_redacted)) => {
                let client = filepass_auth::net::build_http_client(
                    Some(&format!("SkillPass/{CURRENT_VERSION}")),
                    Duration::from_secs(30),
                );
                let body = serde_json::json!({
                    "model": model,
                    "messages": [{"role": "user", "content": outbound_prompt}],
                    "temperature": 0.2
                });
                let body_bytes = serde_json::to_vec(&body).unwrap_or_default();
                match client
                    .post(format!("{base}/v1/chat/completions"))
                    .header("Content-Type", "application/json")
                    .body(body_bytes)
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        let raw_ans = resp
                            .bytes()
                            .await
                            .ok()
                            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                            .and_then(|v| {
                                v.get("choices")
                                    .and_then(|c| c.as_array())
                                    .and_then(|arr| arr.first())
                                    .and_then(|first| first.get("message"))
                                    .and_then(|msg| msg.get("content"))
                                    .and_then(|s| s.as_str())
                                    .map(str::to_string)
                            })
                            .unwrap_or_else(|| "MLX üres választ adott.".to_string());
                        if was_redacted {
                            state
                                .vault
                                .rehydrate_from_ai(&raw_ans, None, Some(&session.id))
                                .unwrap_or(raw_ans)
                        } else {
                            raw_ans
                        }
                    }
                    Ok(resp) => {
                        final_status = "error".to_string();
                        format!("MLX szerver hiba ({})", resp.status())
                    }
                    Err(e) => {
                        final_status = "queued_mcp".to_string();
                        format!("Az MLX szerver nem elérhető ({base}): {e}")
                    }
                }
            }
        }
    } else {
        format!(
            "MCP Session várólistán ({}). A csatlakoztatott CLI/MCP agent (`skillpass_list_tasks` / session `{}`) átveheti a feladatot és beküldheti a lépéseket a `skillpass_ingest_agent_tasks` toolon keresztül.",
            agent.provider, session.id
        )
    };

    let vault2 = state.vault.clone();
    let sess_id = session.id.clone();
    let ch_id_2 = channel_id.clone();
    let resp_copy = response_text.clone();
    let status_copy = final_status.clone();
    let agent_name_copy = agent.name.clone();
    let agent_id_2 = agent.id.clone();
    let agent_provider_2 = agent.provider.clone();
    let agent_model_2 = agent.model_name.clone();
    let id_for_resp = local_id;

    let (session, resp_msg) = tokio::task::spawn_blocking(move || -> Result<(AgentSessionDto, filepass_vault::TalkMessageDto)> {
        let upd = vault2.update_agent_session(
            &sess_id,
            UpdateAgentSessionReq {
                status: Some(status_copy),
                response_text: Some(resp_copy.clone()),
                talk_channel_id: Some(ch_id_2.clone()),
                ingested_tasks: None,
            },
        )?;
        let mut r_req = CreateTalkMessageReq {
            sender: agent_name_copy.clone(),
            kind: "agent_response".to_string(),
            body: resp_copy,
            translated_body: String::new(),
            lang: "hu".to_string(),
            attachment_uri: String::new(),
            attachment_name: upd.id.clone(),
            sender_type: "agent".to_string(),
            sender_agent_id: agent_id_2,
            sender_agent_provider: agent_provider_2,
            sender_agent_model: agent_model_2,
            ..Default::default()
        };
        crate::talk_mesh::stamp_outgoing_message_req(&mut r_req, &id_for_resp);
        let resp_msg = vault2.add_talk_message(&ch_id_2, r_req)?;
        Ok((upd, resp_msg))
    })
    .await??;
    dispatch_msg.channel_id = channel_id.clone();
    let st_bg1 = state.clone();
    tokio::spawn(async move {
        let _ = crate::talk_mesh::broadcast_talk_message(st_bg1.clone(), dispatch_msg).await;
        let _ = crate::talk_mesh::broadcast_talk_message(st_bg1, resp_msg).await;
    });

    Ok(DispatchAgentResultDto {
        session,
        talk_channel_id: channel_id,
    })
}

pub(crate) fn parse_tasks_from_raw_text(raw: &str) -> Vec<IngestTaskInput> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        let cleaned = trimmed
            .strip_prefix("- [ ] ")
            .or_else(|| trimmed.strip_prefix("- [x] "))
            .or_else(|| trimmed.strip_prefix("- "))
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| {
                let (num, rest) = trimmed.split_once(". ")?;
                
                
                if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
                    Some(rest)
                } else {
                    None
                }
            })
            .unwrap_or(trimmed)
            .trim();
        if cleaned.len() >= 3 && !cleaned.starts_with('#') {
            out.push(IngestTaskInput {
                title: cleaned.to_string(),
                description: String::new(),
                priority: "medium".to_string(),
                assignee: String::new(),
                due_date: String::new(),
                folder_uri: String::new(),
            });
        }
    }
    out
}

pub(crate) async fn ingest_agent_tasks_core(
    state: &AppState,
    session_id: String,
    req: IngestAgentTasksReq,
) -> Result<IngestAgentTasksResultDto> {
    let vault = state.vault.clone();
    let local_id = crate::talk_mesh::resolve_local_identity(state).await;
    let (out_res, ingested_msg_opt) = tokio::task::spawn_blocking(move || -> Result<(IngestAgentTasksResultDto, Option<filepass_vault::TalkMessageDto>)> {
        let sess = vault
            .get_agent_session(&session_id)?
            .with_context(|| format!("Agent session {session_id} not found"))?;
        if sess.project_id.trim().is_empty() {
            anyhow::bail!("Ehhez az agent sessionhöz nincs ProjectPass projekt rendelve.");
        }

        let mut items = req.tasks;
        if items.is_empty() {
            let source = if !req.raw_text.trim().is_empty() {
                req.raw_text.as_str()
            } else {
                sess.response_text.as_str()
            };
            items = parse_tasks_from_raw_text(source);
        }
        if items.is_empty() {
            anyhow::bail!("Nem található bevehető feladat az agent válaszában.");
        }

        let mut created = Vec::new();
        let mut ingested_ids = sess.ingested_tasks.clone();
        for item in items {
            let task = vault.create_project_task(
                &sess.project_id,
                CreateProjectTaskReq {
                    title: item.title,
                    description: item.description,
                    status: "todo".to_string(),
                    priority: item.priority,
                    assignee: if item.assignee.trim().is_empty() {
                        sess.agent_name.clone()
                    } else {
                        item.assignee
                    },
                    due_date: item.due_date,
                    folder_uri: item.folder_uri,
                    checklist: Vec::new(),
                    attachments: Vec::new(),
                    source_ref: format!("agent-session:{}", sess.id),
                    ..Default::default()
                },
            )?;
            ingested_ids.push(task.id.clone());
            created.push(task);
        }

        let ch_id = if !sess.talk_channel_id.trim().is_empty() {
            sess.talk_channel_id.clone()
        } else {
            ensure_project_talk_channel(&vault, &sess.project_id)?
        };

        let summary_lines = created
            .iter()
            .map(|t| format!("• {} [{}]", t.title, t.id))
            .collect::<Vec<_>>()
            .join("\n");
        let mut ing_req = CreateTalkMessageReq {
            sender: sess.agent_name.clone(),
            kind: "agent_tasks_ingested".to_string(),
            body: format!(
                "{} db feladat bevéve a ProjectPass táblába:\n{}",
                created.len(),
                summary_lines
            ),
            translated_body: String::new(),
            lang: "hu".to_string(),
            attachment_uri: String::new(),
            attachment_name: sess.id.clone(),
            sender_type: "agent".to_string(),
            sender_agent_id: sess.agent_id.clone(),
            sender_agent_provider: sess.provider.clone(),
            ..Default::default()
        };
        crate::talk_mesh::stamp_outgoing_message_req(&mut ing_req, &local_id);
        let ingested_msg = vault.add_talk_message(&ch_id, ing_req)?;

        let updated_sess = vault.update_agent_session(
            &sess.id,
            UpdateAgentSessionReq {
                status: Some("ingested".to_string()),
                response_text: None,
                talk_channel_id: Some(ch_id.clone()),
                ingested_tasks: Some(ingested_ids),
            },
        )?;

        Ok((
            IngestAgentTasksResultDto {
                session: updated_sess,
                created_tasks: created,
                talk_channel_id: ch_id,
            },
            Some(ingested_msg),
        ))
    })
    .await??;
    if let Some(m) = ingested_msg_opt {
        let st_bg = state.clone();
        tokio::spawn(async move {
            let _ = crate::talk_mesh::broadcast_talk_message(st_bg, m).await;
        });
    }
    Ok(out_res)
}

// =========================================================================
// HTTP Handlers
// =========================================================================

pub(crate) async fn agents_list_handler(State(state): State<AppState>) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agents()).await {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn agents_discover_handler(
    State(state): State<AppState>,
    req_opt: Option<Json<DiscoverAgentsReq>>,
) -> Response {
    let (ollama_url, mlx_url) = match req_opt {
        Some(Json(r)) => (r.ollama_url, r.mlx_url),
        None => (default_ollama_url(), default_mlx_url()),
    };
    match discover_and_sync_agents(&state, &ollama_url, &mlx_url).await {
        Ok(items) => Json(items).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

pub(crate) async fn agents_upsert_handler(
    State(state): State<AppState>,
    Json(req): Json<UpsertAgentReq>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn agents_update_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(mut req): Json<UpsertAgentReq>,
) -> Response {
    req.id = Some(id);
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.upsert_agent(req)).await {
        Ok(Ok(item)) => Json(item).into_response(),
        Ok(Err(e)) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn agents_delete_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.delete_agent(&id)).await {
        Ok(Ok(deleted)) => Json(serde_json::json!({ "ok": true, "deleted": deleted })).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn agent_sessions_list_handler(
    State(state): State<AppState>,
    Query(q): Query<AgentSessionsQuery>,
) -> Response {
    let vault = state.vault.clone();
    match tokio::task::spawn_blocking(move || vault.list_agent_sessions(q.project_id.as_deref()))
        .await
    {
        Ok(Ok(items)) => Json(items).into_response(),
        Ok(Err(e)) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

pub(crate) async fn agent_sessions_dispatch_handler(
    State(state): State<AppState>,
    Json(req): Json<DispatchAgentReq>,
) -> Response {
    match dispatch_agent_session_core(&state, req).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub(crate) async fn agent_sessions_ingest_tasks_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<IngestAgentTasksReq>,
) -> Response {
    match ingest_agent_tasks_core(&state, id, req).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub(crate) async fn agents_scan_machine_handler(
    State(state): State<AppState>,
    req_opt: Option<Json<ScanMachineAgentsReq>>,
) -> Response {
    let req = req_opt.map(|Json(r)| r).unwrap_or_default();
    match scan_machine_agents_core(&state, req).await {
        Ok(res) => Json(res).into_response(),
        Err(e) => api_err(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hf_model_dir_and_category_classification_work() {
        assert_eq!(
            parse_hf_model_dir_name("models--mlx-community--Qwen3-14B-4bit").as_deref(),
            Some("mlx-community/Qwen3-14B-4bit")
        );
        assert!(parse_hf_model_dir_name("invalid-dir").is_none());

        assert_eq!(classify_local_model("mlx-community/Qwen3.5-9B-MLX-4bit"), ("mlx", "llm"));
        assert_eq!(classify_local_model("mlx-community/Qwen2.5-VL-7B-Instruct-4bit"), ("mlx", "vision"));
        assert_eq!(classify_local_model("mlx-community/whisper-large-v3-turbo"), ("mlx", "audio"));
        assert_eq!(classify_local_model("mflux-community/z-image-turbo-mflux-q4"), ("mlx", "image_video"));
    }

    #[test]
    fn extract_mcp_server_names_only_reads_keys_not_secrets() {
        let json = br#"{"mcpServers":{"skillpass-space":{"env":{"SKILLPASS_MCP_TOKEN":"secret-123"}},"github":{}}}"#;
        let names = extract_mcp_server_names_safely(json);
        assert_eq!(names, vec!["github", "skillpass-space"]);
        assert!(!names.iter().any(|n| n.contains("secret-123")));
    }

    #[test]
    fn workspace_agent_file_scanner_finds_agent_docs_and_skips_node_modules() {
        let tmp = std::env::temp_dir().join(format!("skillpass-agent-scan-{}", now_ms()));
        let proj = tmp.join("demo-proj");
        let nm = proj.join("node_modules/pkg");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::create_dir_all(&nm).unwrap();
        std::fs::write(proj.join("AGENTS.md"), "# Agent rules").unwrap();
        std::fs::write(proj.join("CLAUDE.md"), "# Claude rules").unwrap();
        std::fs::write(nm.join("AGENTS.md"), "# Should be skipped").unwrap();

        let found = scan_workspace_agent_files(std::slice::from_ref(&tmp));
        let paths: Vec<String> = found.into_iter().map(|f| f.path).collect();
        assert!(paths.iter().any(|p| p.ends_with("demo-proj/AGENTS.md") || p.ends_with("demo-proj\\AGENTS.md")));
        assert!(paths.iter().any(|p| p.ends_with("demo-proj/CLAUDE.md") || p.ends_with("demo-proj\\CLAUDE.md")));
        assert!(!paths.iter().any(|p| p.contains("node_modules")));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cross_os_disk_model_scanner_detects_ollama_lmstudio_and_skillpass_cache() {
        let tmp = std::env::temp_dir().join(format!("skillpass-model-scan-{}", now_ms()));
        let ollama_tag = tmp.join(".ollama/models/manifests/registry.ollama.ai/library/qwen2.5/7b");
        let lms_gguf = tmp.join(".lmstudio/models/qwen2.5-coder-7b-q4_k_m.gguf");
        let sp_manifest = tmp.join(".cache/skillpass-models/audio/whisper-large-v3-turbo-onnx/model-manifest.json");
        std::fs::create_dir_all(ollama_tag.parent().unwrap()).unwrap();
        std::fs::create_dir_all(lms_gguf.parent().unwrap()).unwrap();
        std::fs::create_dir_all(sp_manifest.parent().unwrap()).unwrap();
        std::fs::write(&ollama_tag, b"{}").unwrap();
        std::fs::write(&lms_gguf, b"GGUF").unwrap();
        std::fs::write(&sp_manifest, b"{}").unwrap();

        let scanned = scan_local_models_on_disk(
            &tmp,
            false,
            &[],
            false,
            &[],
            false,
            &[],
            "http://127.0.0.1:11434",
            "http://127.0.0.1:8080",
            "http://127.0.0.1:1234",
        );
        assert!(scanned.iter().any(|m| m.runtime == "ollama" && m.name == "qwen2.5:7b"));
        assert!(scanned.iter().any(|m| m.runtime == "lmstudio" && m.name.ends_with(".gguf")));
        assert!(scanned.iter().any(|m| m.runtime == "skillpass" && m.name == "whisper-large-v3-turbo-onnx"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
