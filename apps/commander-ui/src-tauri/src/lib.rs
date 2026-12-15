#[cfg(not(mobile))]
mod autostart;
mod talk_overlay;

#[cfg(not(mobile))]
use std::path::Path;
use std::sync::Mutex;

use filepass_daemon::{
    DaemonConfig, DaemonHandle, DaemonTrayControl, generate_session_token, start_daemon,
};
use serde::Serialize;
#[cfg(not(mobile))]
use tauri::Emitter;
use tauri::{Manager, State};

#[derive(Clone, Serialize)]
struct DaemonConnectionDto {
    url: String,
    token: String,
}

#[derive(Clone, Serialize)]
struct DaemonProxyResponse {
    status: u16,
    body: String,
}

#[cfg(not(mobile))]
#[derive(Clone, Serialize)]
struct TrayNavigatePayload {
    app: Option<String>,
    #[serde(rename = "vaultTab")]
    vault_tab: Option<String>,
    #[serde(rename = "settingsTab")]
    settings_tab: Option<String>,
    #[serde(rename = "channelId")]
    channel_id: Option<String>,
}

struct DaemonState {
    conn: DaemonConnectionDto,
    #[allow(dead_code)]
    handle: Mutex<Option<DaemonHandle>>,
    #[allow(dead_code)]
    tray: DaemonTrayControl,
    #[allow(dead_code)]
    rt: tokio::runtime::Runtime,
}

#[tauri::command]
fn get_daemon_connection(state: State<'_, DaemonState>) -> DaemonConnectionDto {
    state.conn.clone()
}

#[tauri::command]
async fn daemon_api_proxy(
    state: State<'_, DaemonState>,
    method: String,
    path: String,
    body: Option<String>,
) -> Result<DaemonProxyResponse, String> {
    let url = state.conn.url.clone();
    let token = state.conn.token.clone();
    let (status, resp_body) =
        filepass_daemon::proxy_local_api(&url, &token, &method, &path, body).await?;
    Ok(DaemonProxyResponse {
        status,
        body: resp_body,
    })
}

#[cfg(not(mobile))]
fn show_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.show();
        if std::process::Command::new("open")
            .args(["-b", "space.skillpass.desktop"])
            .spawn()
            .is_err()
            && let Ok(exe) = std::env::current_exe()
            && let Some(bundle) = exe
                .ancestors()
                .find(|p| p.extension().and_then(|e| e.to_str()) == Some("app"))
        {
            let _ = std::process::Command::new("open").arg(bundle).spawn();
        }
        let _ = std::process::Command::new("osascript")
            .args(["-e", r#"tell application id "space.skillpass.desktop" to activate"#])
            .spawn();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        #[cfg(target_os = "windows")]
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
        #[cfg(target_os = "windows")]
        let _ = win.set_always_on_top(false);
    }
}

#[cfg(not(mobile))]
#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) {
    show_main_window(&app);
}

#[cfg(mobile)]
#[tauri::command]
fn focus_main_window(_app: tauri::AppHandle) {}

#[cfg(not(mobile))]
pub(crate) fn navigate_in_app(app: &tauri::AppHandle, payload: TrayNavigatePayload) {
    show_main_window(app);
    let _ = app.emit("tray-navigate", payload);
}

#[cfg(not(mobile))]
fn open_folder_in_os(path: &Path) {
    let _ = std::fs::create_dir_all(path);
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

#[cfg(not(mobile))]
fn build_system_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::TrayIconBuilder;

    let version_header = MenuItem::with_id(
        app,
        "header_version",
        format!("SkillPass Space — v{}", env!("CARGO_PKG_VERSION")),
        false,
        None::<&str>,
    )?;
    let open_space = MenuItem::with_id(
        app,
        "open_space",
        "SkillPass Space megnyitása",
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(app)?;

    let nav_filepass = MenuItem::with_id(
        app,
        "nav_filepass",
        "FilePass — Fájlkezelő",
        true,
        None::<&str>,
    )?;
    let nav_sync = MenuItem::with_id(
        app,
        "nav_sync",
        "FilePass Sync — Állapot és gépek",
        true,
        None::<&str>,
    )?;
    let sync_now = MenuItem::with_id(
        app,
        "sync_now",
        "FilePass Sync — Szinkronizálás most",
        true,
        None::<&str>,
    )?;
    let sync_pause = MenuItem::with_id(
        app,
        "sync_pause",
        "FilePass Sync — Szüneteltetés / Folytatás",
        true,
        None::<&str>,
    )?;
    let open_sync_folder = MenuItem::with_id(
        app,
        "open_sync_folder",
        "FilePass mappa megnyitása",
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;

    let nav_vault = MenuItem::with_id(
        app,
        "nav_vault",
        "Vault & 3-2-1 Katalógus",
        true,
        None::<&str>,
    )?;
    let nav_drives = MenuItem::with_id(
        app,
        "nav_drives",
        "DrivePass — Meghajtókezelő & Leltár",
        true,
        None::<&str>,
    )?;
    let nav_skillpass_id = MenuItem::with_id(
        app,
        "nav_skillpass_id",
        "SkillPass.ID Belépés / Fiók",
        true,
        None::<&str>,
    )?;
    let nav_talkpass = MenuItem::with_id(app, "nav_talkpass", "TalkPass", true, None::<&str>)?;
    let toggle_talk_bubble = MenuItem::with_id(
        app,
        "toggle_talk_bubble",
        "TalkPass — Lebegő buborék",
        true,
        None::<&str>,
    )?;
    let nav_nodepass = MenuItem::with_id(app, "nav_nodepass", "NodePass", true, None::<&str>)?;
    let nav_screenpass = MenuItem::with_id(
        app,
        "nav_screenpass",
        "ScreenPass — Képernyőfotó & Videó",
        true,
        None::<&str>,
    )?;
    let nav_copypass = MenuItem::with_id(
        app,
        "nav_copypass",
        "CopyPass — Okos Másoló & Tárhely-tervező",
        true,
        None::<&str>,
    )?;
    let nav_clippass = MenuItem::with_id(
        app,
        "nav_clippass",
        "ClipPass — Okos Vágólap & Promptok",
        true,
        None::<&str>,
    )?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let open_settings = MenuItem::with_id(
        app,
        "open_settings",
        "Beállítások és frissítés",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        "Kilépés a SkillPass Space-ből",
        true,
        None::<&str>,
    )?;

    let menu = Menu::with_items(
        app,
        &[
            &version_header,
            &open_space,
            &sep1,
            &nav_filepass,
            &nav_sync,
            &sync_now,
            &sync_pause,
            &open_sync_folder,
            &sep2,
            &nav_vault,
            &nav_drives,
            &nav_skillpass_id,
            &nav_talkpass,
            &toggle_talk_bubble,
            &nav_nodepass,
            &nav_copypass,
            &nav_screenpass,
            &nav_clippass,
            &sep3,
            &open_settings,
            &quit,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let tray_builder = {
        let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?;
        TrayIconBuilder::with_id("skillpass-space-tray").icon_templated(tray_icon)
    };
    #[cfg(not(target_os = "macos"))]
    let tray_builder = {
        let tray_icon =
            tauri::image::Image::from_bytes(include_bytes!("../icons/tray-icon-white.png"))?;
        TrayIconBuilder::with_id("skillpass-space-tray").icon(tray_icon)
    };

    let tray_builder = tray_builder
        .tooltip("SkillPass Space")
        .menu(&menu)
        .show_menu_on_left_click(true);

    tray_builder
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "open_space" => show_main_window(app),
                "nav_filepass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("filepass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_sync" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("sync".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "sync_now" => {
                    let st = app.state::<DaemonState>();
                    let tray = st.tray.clone();
                    st.rt.spawn(async move {
                        let _ = tray.sync_now().await;
                    });
                }
                "sync_pause" => {
                    let st = app.state::<DaemonState>();
                    let tray = st.tray.clone();
                    st.rt.spawn(async move {
                        let _ = tray.sync_toggle_pause().await;
                    });
                }
                "open_sync_folder" => {
                    let st = app.state::<DaemonState>();
                    let tray = st.tray.clone();
                    let folder = st
                        .rt
                        .block_on(async move { tray.sync_folder_path().await })
                        .unwrap_or_else(|| {
                            let home = std::env::var_os("HOME")
                                .or_else(|| std::env::var_os("USERPROFILE"))
                                .map(std::path::PathBuf::from)
                                .unwrap_or_else(|| std::path::PathBuf::from("."));
                            home.join("FilePass")
                        });
                    open_folder_in_os(&folder);
                }
                "nav_vault" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("vault".to_string()),
                        vault_tab: Some("catalog".to_string()),
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_drives" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("drives".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_skillpass_id" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("vault".to_string()),
                        vault_tab: Some("skillpass".to_string()),
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_talkpass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("talkpass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "toggle_talk_bubble" => {
                    if let Some(bub) = app.get_webview_window("talk-bubble")
                        && bub.is_visible().unwrap_or(false)
                    {
                        let _ = talk_overlay::hide_talk_bubble(app.clone());
                    } else {
                        let _ = talk_overlay::show_talk_bubble(app.clone());
                    }
                }
                "nav_nodepass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("nodepass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_screenpass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("screenpass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_copypass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("copypass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "nav_clippass" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: Some("clippass".to_string()),
                        vault_tab: None,
                        settings_tab: None,
                        channel_id: None,
                    },
                ),
                "open_settings" => navigate_in_app(
                    app,
                    TrayNavigatePayload {
                        app: None,
                        vault_tab: None,
                        settings_tab: Some("general".to_string()),
                        channel_id: None,
                    },
                ),
                "quit" => {
                    let st = app.state::<DaemonState>();
                    if let Ok(mut guard) = st.handle.lock()
                        && let Some(mut handle) = guard.take()
                    {
                        handle.shutdown();
                    }
                    app.exit(0);
                }
                _ => {}
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg(not(mobile))]
fn sanitize_pass_app_id(raw: &str) -> String {
    let clean: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() {
        "copypass".to_string()
    } else {
        clean
    }
}

#[cfg(not(mobile))]
fn dispatch_pass_intent(
    app: &tauri::AppHandle,
    app_id: &str,
    action: Option<&str>,
    sources: Vec<String>,
    dest_dir: Option<String>,
) {
    let target_app = sanitize_pass_app_id(app_id);
    if target_app == "auth" {
        show_main_window(app);
        return;
    }
    if target_app == "copypass" && sources.is_empty() && dest_dir.is_none() {
        return;
    }
    let eff_action = action
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("copy");
    let st = app.state::<DaemonState>();
    let url = st.conn.url.clone();
    let token = st.conn.token.clone();
    let pass_json = serde_json::json!({
        "app_id": target_app,
        "action": eff_action,
        "sources": sources,
        "dest_dir": dest_dir,
        "extra_json": "",
    });
    let body_str = pass_json.to_string();
    let endpoint = format!("/api/pass/inbox/{target_app}");
    st.rt.spawn(async move {
        let _ = filepass_daemon::proxy_local_api(
            &url,
            &token,
            "POST",
            &endpoint,
            Some(body_str),
        )
        .await;
    });
    let title = format!("SkillPass · {target_app}");
    let _ = open_app_window(app.clone(), target_app.clone(), title);
    let _ = app.emit("pass-intent", &pass_json);
    if target_app == "copypass" {
        let cp_json = serde_json::json!({
            "sources": sources,
            "dest_dir": dest_dir,
            "mode": if eff_action == "move" { "move" } else { "copy" },
        });
        let _ = app.emit("copypass-incoming", cp_json);
    }
}

#[cfg(not(mobile))]
#[tauri::command]
fn open_app_window(app: tauri::AppHandle, app_id: String, title: String) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let clean_id: String = app_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean_id.is_empty() {
        return Err("Invalid app_id".into());
    }
    let label = format!("app-{clean_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?app={clean_id}").into());
    WebviewWindowBuilder::new(&app, &label, url)
        .title(title)
        .inner_size(1120.0, 740.0)
        .min_inner_size(760.0, 520.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
fn open_app_window(_app: tauri::AppHandle, _app_id: String, _title: String) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
fn open_note_window(
    app: tauri::AppHandle,
    note_id: String,
    title: String,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let clean_id: String = note_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean_id.is_empty() {
        return Err("Invalid note_id".into());
    }
    let label = format!("note-{clean_id}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    let win_title = if title.trim().is_empty() {
        "NotesPass — Jegyzet".to_string()
    } else {
        format!("{} — NotesPass", title.trim())
    };
    let url = WebviewUrl::App(format!("index.html?app=notespass&note={clean_id}").into());
    WebviewWindowBuilder::new(&app, &label, url)
        .title(win_title)
        .inner_size(680.0, 640.0)
        .min_inner_size(400.0, 380.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
fn open_note_window(
    _app: tauri::AppHandle,
    _note_id: String,
    _title: String,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
fn open_webpass_window(
    app: tauri::AppHandle,
    url: String,
    title: String,
) -> Result<(), String> {
    use std::hash::{Hash, Hasher};
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let trimmed = url.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|e| format!("Érvénytelen URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("Csak biztonságos HTTPS weboldalak nyithatók meg a WebPass ablakban.".into());
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    trimmed.hash(&mut hasher);
    // Label prefix "web-" is deliberately excluded from capabilities/default.json -> 0 Tauri IPC access
    let label = format!("web-{:x}", hasher.finish());
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    let win_title = if title.trim().is_empty() {
        format!("WebPass — {}", parsed.host_str().unwrap_or("Web"))
    } else {
        format!("{} — WebPass", title.trim())
    };
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed))
        .title(win_title)
        .inner_size(1200.0, 800.0)
        .min_inner_size(720.0, 500.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
fn open_webpass_window(_app: tauri::AppHandle, _url: String, _title: String) -> Result<(), String> {
    Err("WebPass child windows are only supported on desktop; use system browser on mobile.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
fn get_autostart_enabled() -> Option<bool> {
    Some(autostart::is_enabled())
}

#[cfg(mobile)]
#[tauri::command]
fn get_autostart_enabled() -> Option<bool> {
    None
}

#[cfg(not(mobile))]
#[tauri::command]
fn set_autostart_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    autostart::set_enabled(&app, enabled)
}

#[cfg(mobile)]
#[tauri::command]
fn set_autostart_enabled(_app: tauri::AppHandle, _enabled: bool) -> Result<bool, String> {
    Err("Unsupported on mobile".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            #[allow(unused_mut)]
            let mut cfg = DaemonConfig {
                bind_addr: "127.0.0.1:0".to_string(),
                token: generate_session_token(),
                static_dir: None,
                enable_sync: true,
                ..DaemonConfig::default()
            };

            #[cfg(mobile)]
            if let Ok(data_dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                let mobile_home = data_dir.join("SkillPassFiles");
                let _ = std::fs::create_dir_all(&mobile_home);
                if std::env::var_os("FILEPASS_MOBILE_HOME").is_none() {
                    // SAFETY: invoked once during Tauri setup before spawning the async runtime.
                    unsafe { std::env::set_var("FILEPASS_MOBILE_HOME", &mobile_home) };
                }
                if std::env::var_os("HOME").is_none() {
                    // SAFETY: invoked once during Tauri setup before spawning the async runtime.
                    unsafe { std::env::set_var("HOME", &mobile_home) };
                }
                cfg.locales_dir = data_dir.join("locales");
                cfg.workspaces_dir = data_dir.join("workspaces");
                cfg.vault_dir = data_dir.join("vault");
                cfg.snapshots_dir = data_dir.join("snapshots");
                if std::env::var_os("FILEPASS_CONFIG_DIR").is_none() {
                    let sync_cfg = data_dir.join("filepass-sync");
                    // SAFETY: invoked once during Tauri setup before spawning the async runtime.
                    unsafe { std::env::set_var("FILEPASS_CONFIG_DIR", &sync_cfg) };
                }
            }

            let rt = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .expect("tokio runtime");

            let handle = rt
                .block_on(async { start_daemon(cfg).await })
                .expect("failed to start embedded skillpass-daemon");

            let conn = DaemonConnectionDto {
                url: handle.url.clone(),
                token: handle.token.clone(),
            };
            let tray = handle.tray_control();
            #[cfg(not(mobile))]
            let mut talk_rx = handle.subscribe_talk_events();
            #[cfg(not(mobile))]
            let local_node_id = handle.local_node_id().to_string();
            #[cfg(not(mobile))]
            let talk_vault_dir = handle.vault_dir().to_path_buf();

            #[cfg(not(mobile))]
            {
                let app_notify = app.handle().clone();
                let init_prefs = filepass_daemon::load_talk_notification_prefs(&talk_vault_dir);
                if init_prefs.bubble_enabled && !init_prefs.notify_dnd {
                    let _ = talk_overlay::show_talk_bubble(app_notify.clone());
                }
                let node_id_bg = local_node_id;
                let vdir_bg = talk_vault_dir;
                rt.spawn(async move {
                    let mut seen_ids = std::collections::HashSet::<String>::new();
                    loop {
                        match talk_rx.recv().await {
                            Ok(raw) => {
                                let Ok(ev) = serde_json::from_str::<serde_json::Value>(&raw) else {
                                    continue;
                                };
                                if ev.get("room").and_then(|v| v.as_str()) != Some("talk:__all__") {
                                    continue;
                                }
                                let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if ev_type != "talk_message" {
                                    continue;
                                }
                                let Some(payload) = ev.get("payload") else {
                                    continue;
                                };
                                let incoming = ev.get("incoming").and_then(|v| v.as_bool()).unwrap_or(false);
                                let sender_dev = payload
                                    .get("sender_device_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .trim();
                                let msg_id = payload
                                    .get("id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                if !incoming || (!node_id_bg.is_empty() && sender_dev == node_id_bg) {
                                    continue;
                                }
                                if !msg_id.is_empty() && !seen_ids.insert(msg_id) {
                                    continue;
                                }
                                if seen_ids.len() > 2000 {
                                    seen_ids.clear();
                                }
                                let _ = app_notify.emit("talk-incoming-message", payload);
                                let prefs = filepass_daemon::load_talk_notification_prefs(&vdir_bg);
                                if prefs.notify_dnd {
                                    continue;
                                }
                                let channel_id = payload
                                    .get("channel_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let channel_name = ev
                                    .get("channel_name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let main_focused = app_notify
                                    .get_webview_window("main")
                                    .and_then(|w| w.is_focused().ok())
                                    .unwrap_or(false);
                                if prefs.notify_enabled
                                    && prefs.notify_scope != "none"
                                    && !main_focused
                                {
                                    let (title, body) = talk_overlay::format_desktop_notification(
                                        payload,
                                        channel_name,
                                        &prefs.notify_preview,
                                    );
                                    talk_overlay::dispatch_desktop_notification_direct(
                                        title,
                                        body,
                                        Some(channel_id.clone()),
                                        prefs.notify_sound,
                                    );
                                }
                                if prefs.bubble_enabled {
                                    let app_bub = app_notify.clone();
                                    let _ = app_notify.run_on_main_thread(move || {
                                        let _ = talk_overlay::show_talk_bubble(app_bub);
                                    });
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        }
                    }
                });
            }

            app.manage(DaemonState {
                conn,
                handle: Mutex::new(Some(handle)),
                tray,
                rt,
            });

            #[cfg(not(mobile))]
            {
                build_system_tray(app)?;
                autostart::ensure_default_enabled(app.handle());
                if std::env::args().any(|a| a == "--autostart")
                    && let Some(win) = app.get_webview_window("main")
                {
                    let _ = win.hide();
                } else {
                    let args: Vec<String> = std::env::args().skip(1).collect();
                    let has_cp_flag = args.iter().any(|a| a == "--copypass" || a == "--copypass-dest");
                    let mut target_pass_app: Option<String> = if has_cp_flag {
                        Some("copypass".to_string())
                    } else {
                        None
                    };
                    let cp_mode = if args.iter().any(|a| a == "--move") {
                        Some("move".to_string())
                    } else {
                        Some("copy".to_string())
                    };
                    let mut cp_dest: Option<String> = None;
                    let mut cp_sources: Vec<String> = Vec::new();
                    let mut talk_channel_arg: Option<String> = None;
                    let mut expect_dest = false;
                    let mut expect_pass = false;
                    for a in args {
                        if expect_dest {
                            cp_dest = Some(a);
                            expect_dest = false;
                        } else if expect_pass {
                            target_pass_app = Some(a);
                            expect_pass = false;
                        } else if a == "--copypass-dest" {
                            expect_dest = true;
                        } else if a == "--pass" {
                            expect_pass = true;
                        } else if a.starts_with("space.skillpass.desktop://talkpass") {
                            target_pass_app = Some("talkpass".to_string());
                            if let Ok(parsed) = tauri::Url::parse(&a) {
                                for (k, v) in parsed.query_pairs() {
                                    if k == "channel" && !v.trim().is_empty() {
                                        talk_channel_arg = Some(v.into_owned());
                                    }
                                }
                            }
                        } else if a.starts_with("space.skillpass.desktop://auth") || a.starts_with("space.skillpass.desktop:/callback") {
                            continue;
                        } else if a.starts_with("--") {
                            continue;
                        } else if Path::new(&a).exists() || has_cp_flag || target_pass_app.is_some() {
                            cp_sources.push(a);
                        }
                    }
                    if target_pass_app.as_deref() == Some("talkpass") {
                        navigate_in_app(
                            app.handle(),
                            TrayNavigatePayload {
                                app: Some("talkpass".to_string()),
                                vault_tab: None,
                                settings_tab: None,
                                channel_id: talk_channel_arg,
                            },
                        );
                    } else if let Some(app_id) = target_pass_app {
                        dispatch_pass_intent(
                            app.handle(),
                            &app_id,
                            cp_mode.as_deref(),
                            cp_sources,
                            cp_dest,
                        );
                    } else if !cp_sources.is_empty() {
                        dispatch_pass_intent(
                            app.handle(),
                            "copypass",
                            cp_mode.as_deref(),
                            cp_sources,
                            cp_dest,
                        );
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(mobile))]
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_connection,
            daemon_api_proxy,
            open_app_window,
            open_note_window,
            open_webpass_window,
            focus_main_window,
            get_autostart_enabled,
            set_autostart_enabled,
            talk_overlay::get_talk_overlay_capabilities,
            talk_overlay::show_talk_bubble,
            talk_overlay::hide_talk_bubble,
            talk_overlay::move_talk_bubble_by,
            talk_overlay::snap_talk_bubble_to_edge,
            talk_overlay::toggle_talk_popover,
            talk_overlay::open_talk_channel_in_main,
            talk_overlay::send_talk_native_notification
        ])
        .build(tauri::generate_context!())
        .expect("error while building SkillPass Space");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        match event {
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } if !has_visible_windows => {
                show_main_window(app_handle);
            }
            tauri::RunEvent::Opened { urls } => {
                let mut file_sources: Vec<String> = Vec::new();
                let mut target_app: Option<String> = None;
                let mut cp_dest: Option<String> = None;
                let mut cp_action: Option<String> = None;
                let mut talk_channel: Option<String> = None;
                let mut is_auth_cb = false;
                for u in urls {
                    let scheme = u.scheme();
                    if scheme == "space.skillpass.desktop" {
                        let host_or_path = u
                            .host_str()
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| u.path().trim_start_matches('/'))
                            .split('/')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        if matches!(host_or_path.as_str(), "auth" | "auth-done" | "callback") {
                            is_auth_cb = true;
                            continue;
                        }
                        if !host_or_path.is_empty() {
                            target_app = Some(host_or_path);
                        }
                        for (k, v) in u.query_pairs() {
                            match k.as_ref() {
                                "path" | "source" if !v.trim().is_empty() => {
                                    file_sources.push(v.into_owned());
                                }
                                "dest" if !v.trim().is_empty() => {
                                    cp_dest = Some(v.into_owned());
                                }
                                "channel" if !v.trim().is_empty() => {
                                    talk_channel = Some(v.into_owned());
                                }
                                "mode" | "action" if !v.trim().is_empty() => {
                                    cp_action = Some(v.into_owned());
                                }
                                "paths" => {
                                    if let Ok(arr) = serde_json::from_str::<Vec<String>>(&v) {
                                        file_sources.extend(arr);
                                    }
                                }
                                _ => {}
                            }
                        }
                    } else if scheme == "file"
                        && let Ok(p) = u.to_file_path()
                    {
                        file_sources.push(p.to_string_lossy().to_string());
                    }
                }
                if is_auth_cb {
                    show_main_window(app_handle);
                    let _ = app_handle.emit("auth-resumed", ());
                } else if target_app.as_deref() == Some("talkpass") {
                    navigate_in_app(
                        app_handle,
                        TrayNavigatePayload {
                            app: Some("talkpass".to_string()),
                            vault_tab: None,
                            settings_tab: None,
                            channel_id: talk_channel,
                        },
                    );
                } else if let Some(app_id) = target_app {
                    dispatch_pass_intent(
                        app_handle,
                        &app_id,
                        cp_action.as_deref(),
                        file_sources,
                        cp_dest,
                    );
                } else if !file_sources.is_empty() || cp_dest.is_some() {
                    dispatch_pass_intent(
                        app_handle,
                        "copypass",
                        cp_action.as_deref(),
                        file_sources,
                        cp_dest,
                    );
                } else {
                    show_main_window(app_handle);
                }
            }
            _ => {}
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app_handle, event);
        }
    });
}
