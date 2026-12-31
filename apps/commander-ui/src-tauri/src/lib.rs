#[cfg(not(mobile))]
mod autostart;
#[cfg(not(mobile))]
mod global_hotkeys;
mod recordpass_native;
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

#[cfg(target_os = "windows")]
fn is_windows_light_taskbar() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = std::process::Command::new("reg");
    cmd.args([
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        "/v",
        "SystemUsesLightTheme",
    ]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    if let Ok(out) = cmd.output()
        && out.status.success()
    {
        let txt = String::from_utf8_lossy(&out.stdout);
        return txt.contains("0x1");
    }
    // Windows 11 default is Light when not explicitly set to 0x0
    !std::env::var("SYSTEM_THEME")
        .map(|s| s.eq_ignore_ascii_case("dark"))
        .unwrap_or(false)
}

#[cfg(all(not(mobile), not(target_os = "macos"), not(target_os = "windows")))]
fn is_linux_light_panel() -> bool {
    if let Ok(out) = std::process::Command::new("gsettings")
        .args(["get", "org.gnome.desktop.interface", "color-scheme"])
        .output()
        && out.status.success()
    {
        let s = String::from_utf8_lossy(&out.stdout).to_lowercase();
        if s.contains("prefer-dark") {
            return false;
        }
        if s.contains("prefer-light") || s.contains("default") {
            return true;
        }
    }
    !std::env::var("GTK_THEME")
        .map(|t| t.to_ascii_lowercase().contains("dark"))
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
struct WinSingleInstanceGuard(*mut std::ffi::c_void);

#[cfg(target_os = "windows")]
impl Drop for WinSingleInstanceGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
            }
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn acquire_windows_single_instance_or_focus() -> Option<WinSingleInstanceGuard> {
    use std::ffi::c_void;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateMutexW(lp_mutex_attributes: *const c_void, b_initial_owner: i32, lp_name: *const u16) -> *mut c_void;
        fn GetLastError() -> u32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> *mut c_void;
        fn ShowWindow(h_wnd: *mut c_void, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(h_wnd: *mut c_void) -> i32;
    }
    let name: Vec<u16> = "Local\\SkillPassSpaceSingleInstanceV1"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Some(WinSingleInstanceGuard(std::ptr::null_mut()));
    }
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        let title: Vec<u16> = "SkillPass Space"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let hwnd = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if !hwnd.is_null() {
            unsafe {
                ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
        }
        unsafe {
            CloseHandle(handle);
        }
        return None;
    }
    Some(WinSingleInstanceGuard(handle))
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
    #[cfg(target_os = "macos")]
    let hub_menu_label = "💬 TalkPass Gyors Chat (⌥⇧Space)";
    #[cfg(not(target_os = "macos"))]
    let hub_menu_label = "💬 TalkPass Gyors Chat (Alt+Shift+Space)";
    let toggle_talk_hub_menu = MenuItem::with_id(
        app,
        "toggle_talk_hub",
        hub_menu_label,
        true,
        None::<&str>,
    )?;
    let toggle_talk_bubble = MenuItem::with_id(
        app,
        "toggle_talk_bubble",
        "🫧 TalkPass Lebegő Fejek (Megjelenítés / Elrejtés)",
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
    #[cfg(target_os = "macos")]
    let rp_menu_label = "RecordPass — Diktálás bárhol (⌥⇧D)";
    #[cfg(not(target_os = "macos"))]
    let rp_menu_label = "RecordPass — Diktálás bárhol (Alt+Shift+D)";
    let recordpass_dictate_menu = MenuItem::with_id(
        app,
        "recordpass_dictate",
        rp_menu_label,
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
            &toggle_talk_hub_menu,
            &toggle_talk_bubble,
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
            &nav_nodepass,
            &nav_copypass,
            &nav_screenpass,
            &recordpass_dictate_menu,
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
    #[cfg(target_os = "windows")]
    let (tray_builder, initial_win_light) = {
        let light = is_windows_light_taskbar();
        let bytes: &[u8] = if light {
            include_bytes!("../icons/tray-icon.png")
        } else {
            include_bytes!("../icons/tray-icon-white.png")
        };
        let tray_icon = tauri::image::Image::from_bytes(bytes)?;
        (
            TrayIconBuilder::with_id("skillpass-space-tray").icon(tray_icon),
            light,
        )
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let tray_builder = {
        let bytes: &[u8] = if is_linux_light_panel() {
            include_bytes!("../icons/tray-icon.png")
        } else {
            include_bytes!("../icons/tray-icon-white.png")
        };
        let tray_icon = tauri::image::Image::from_bytes(bytes)?;
        TrayIconBuilder::with_id("skillpass-space-tray").icon(tray_icon)
    };

    let tray_builder = tray_builder
        .tooltip("SkillPass Space")
        .menu(&menu)
        .show_menu_on_left_click(true);

    let tray_handle = tray_builder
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
                "toggle_talk_hub" => {
                    let app_cl = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = talk_overlay::toggle_talk_quick_hub(app_cl, None).await;
                    });
                }
                "toggle_talk_bubble" => {
                    let app_cl = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(bub) = app_cl.get_webview_window("talk-bubble")
                            && bub.is_visible().unwrap_or(false)
                        {
                            let _ = talk_overlay::hide_talk_bubble(app_cl).await;
                        } else {
                            let _ = talk_overlay::show_talk_bubble(app_cl).await;
                        }
                    });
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
                "recordpass_dictate" => {
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = recordpass_native::toggle_record_overlay(
                            app_clone,
                            Some("dictate".to_string()),
                        )
                        .await;
                    });
                }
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

    #[cfg(target_os = "windows")]
    {
        std::thread::spawn(move || {
            let mut last_light = initial_win_light;
            loop {
                std::thread::sleep(std::time::Duration::from_secs(5));
                let cur_light = is_windows_light_taskbar();
                if cur_light != last_light {
                    last_light = cur_light;
                    let bytes: &[u8] = if cur_light {
                        include_bytes!("../icons/tray-icon.png")
                    } else {
                        include_bytes!("../icons/tray-icon-white.png")
                    };
                    if let Ok(img) = tauri::image::Image::from_bytes(bytes) {
                        let _ = tray_handle.set_icon(Some(img));
                    }
                }
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = tray_handle;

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

#[derive(Clone, Serialize)]
struct GlobalShortcutsDto {
    talk_hub: String,
    clippass: String,
    screenpass: String,
    recordpass_dictate: String,
    recordpass_polish: String,
}

#[tauri::command]
fn get_global_shortcuts() -> GlobalShortcutsDto {
    #[cfg(target_os = "macos")]
    {
        GlobalShortcutsDto {
            talk_hub: "⌥⇧Space".to_string(),
            clippass: "⌥⇧C".to_string(),
            screenpass: "⌥⇧R".to_string(),
            recordpass_dictate: "⌥⇧D".to_string(),
            recordpass_polish: "⌥⇧P".to_string(),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        GlobalShortcutsDto {
            talk_hub: "Alt+Shift+Space".to_string(),
            clippass: "Alt+Shift+C".to_string(),
            screenpass: "Alt+Shift+R".to_string(),
            recordpass_dictate: "Alt+Shift+D".to_string(),
            recordpass_polish: "Alt+Shift+P".to_string(),
        }
    }
}

#[cfg(not(mobile))]
#[tauri::command]
async fn open_app_window(app: tauri::AppHandle, app_id: String, title: String) -> Result<(), String> {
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
        .accept_first_mouse(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_app_window(_app: tauri::AppHandle, _app_id: String, _title: String) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn open_note_window(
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
        .accept_first_mouse(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_note_window(
    _app: tauri::AppHandle,
    _note_id: String,
    _title: String,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn open_webpass_window(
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
        .accept_first_mouse(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_webpass_window(_app: tauri::AppHandle, _url: String, _title: String) -> Result<(), String> {
    Err("WebPass child windows are only supported on desktop; use system browser on mobile.".to_string())
}

#[cfg(not(mobile))]
fn validate_embedded_webpass_url(url: &str) -> Result<tauri::Url, String> {
    let trimmed = url.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|e| format!("Érvénytelen URL: {e}"))?;
    let host = parsed.host_str().unwrap_or("");
    let ok = parsed.scheme() == "https"
        || (parsed.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost"));
    if !ok {
        return Err("Csak biztonságos HTTPS (vagy helyi loopback) oldal nyitható meg a WebPass nézetben.".into());
    }
    Ok(parsed)
}

#[cfg(not(mobile))]
#[derive(Debug, Clone, serde::Deserialize, Default)]
struct WebPassShellContext {
    #[serde(default)]
    authenticated: bool,
    #[serde(default)]
    sub: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    theme: String,
    #[serde(default)]
    lang: String,
}

#[cfg(not(mobile))]
fn webpass_context_store() -> &'static std::sync::Mutex<WebPassShellContext> {
    static STORE: std::sync::OnceLock<std::sync::Mutex<WebPassShellContext>> =
        std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(WebPassShellContext::default()))
}

#[cfg(not(mobile))]
fn compute_child_webview_rect(
    app: &tauri::AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> (tauri::LogicalPosition<f64>, tauri::LogicalSize<f64>) {
    let mut offset_x = 0.0_f64;
    let mut offset_y = 0.0_f64;
    if let (Some(main_wv), Some(main_win)) = (app.get_webview("main"), app.get_window("main")) {
        let scale = main_win.scale_factor().unwrap_or(1.0).max(0.5);
        if let Ok(b) = main_wv.bounds() {
            let pos = b.position.to_logical::<f64>(scale);
            if pos.x.is_finite() && pos.x >= 0.0 && pos.x < 120.0 {
                offset_x = pos.x;
            }
            if pos.y.is_finite() && pos.y >= 0.0 && pos.y < 120.0 {
                offset_y = pos.y;
            }
        }
    }
    (
        tauri::LogicalPosition::new((x + offset_x).max(0.0), (y + offset_y).max(0.0)),
        tauri::LogicalSize::new(width.max(1.0), height.max(1.0)),
    )
}

#[cfg(not(mobile))]
fn is_first_party_skillpass_host(host: &str) -> bool {
    let clean = host
        .trim()
        .to_ascii_lowercase();
    let clean = clean.strip_prefix("www.").unwrap_or(&clean);
    const FIRST_PARTY_ROOTS: &[&str] = &[
        "worldatlasofai.com",
        "skillpass.id",
        "skillpass.space",
        "superskiller.com",
        "aibos.club",
        "ai2know.it",
        "aiagentekagyakorlatban.hu",
        "aiaudit.club",
        "monitor.cat",
        "aibootcamp.hu",
    ];
    FIRST_PARTY_ROOTS
        .iter()
        .any(|d| clean == *d || clean.ends_with(&format!(".{d}")))
}

#[cfg(not(mobile))]
fn build_webpass_shell_script(
    ctx: &WebPassShellContext,
    target_url: Option<&tauri::Url>,
    force_sso: bool,
) -> String {
    let rust_is_first_party = target_url
        .and_then(|u| u.host_str())
        .map(is_first_party_skillpass_host)
        .unwrap_or(false);
    let safe_sub = if rust_is_first_party {
        ctx.sub.as_str()
    } else {
        ""
    };
    let safe_email = if rust_is_first_party {
        ctx.email.as_str()
    } else {
        ""
    };
    let ctx_json = serde_json::json!({
        "authenticated": ctx.authenticated && rust_is_first_party,
        "sub": safe_sub,
        "email": safe_email,
        "theme": ctx.theme,
        "lang": ctx.lang,
        "forceSso": force_sso && rust_is_first_party,
    })
    .to_string();
    format!(
        r#"(function() {{
  try {{
    var __spCtx = {ctx_json};
    var __spHost = (window.location.hostname || "").toLowerCase().replace(/^www\./, "");
    var __spFirstPartyRoots = [
      "worldatlasofai.com",
      "skillpass.id",
      "skillpass.space",
      "superskiller.com",
      "aibos.club",
      "ai2know.it",
      "aiagentekagyakorlatban.hu",
      "aiaudit.club",
      "monitor.cat",
      "aibootcamp.hu"
    ];
    var __spIsFirstParty = __spFirstPartyRoots.some(function(d) {{
      return __spHost === d || __spHost.endsWith("." + d);
    }});
    var __spHasEmbedParam = window.location.search.indexOf("embed=skillpass") !== -1 || window.location.search.indexOf("sp_mode=workspace") !== -1;
    if (__spHasEmbedParam || __spIsFirstParty) {{
      try {{ sessionStorage.setItem("sp_embed_shell", "1"); }} catch (_e) {{}}
    }}
    var __spEmbedded = __spIsFirstParty || __spHasEmbedParam;
    try {{ if (sessionStorage.getItem("sp_embed_shell") === "1") __spEmbedded = true; }} catch (_e) {{}}

    if (__spEmbedded) {{
      document.documentElement.dataset.skillpassEmbed = "1";
      var __spStyleId = "sp-embed-chromeless-css";
      var __spStyle = document.getElementById(__spStyleId);
      if (!__spStyle) {{
        __spStyle = document.createElement("style");
        __spStyle.id = __spStyleId;
        __spStyle.textContent = [
          "html[data-skillpass-embed='1'] header.sp-hide-embed,",
          "html[data-skillpass-embed='1'] .sp-hide-embed,",
          "html[data-skillpass-embed='1'] nav[data-embed-hide],",
          "html[data-skillpass-embed='1'] header[data-sp-global-nav],",
          "html[data-skillpass-embed='1'] #root > div > header.sticky.top-0,",
          "html[data-skillpass-embed='1'] #root > div > header:first-of-type,",
          "html[data-skillpass-embed='1'] body > div > header.sticky.top-0 {{ display: none !important; }}",
          "html[data-skillpass-embed='1'] {{ --sp-nav-h: 0px; }}"
        ].join("\n");
        (document.head || document.documentElement).appendChild(__spStyle);
      }}
      if (__spCtx.theme === "dark" || __spCtx.theme === "light") {{
        try {{
          document.documentElement.dataset.theme = __spCtx.theme;
          document.documentElement.classList.toggle("dark", __spCtx.theme === "dark");
          localStorage.setItem("sp-theme", __spCtx.theme);
          localStorage.setItem("theme", __spCtx.theme);
        }} catch (_e) {{}}
      }}
    }}

    // Seamless first-party SkillPass.ID OIDC SSO & multi-account sync
    if (!__spIsFirstParty) return;
    var __spPath = window.location.pathname || "/";
    if (__spHost === "skillpass.id" || __spHost.endsWith(".skillpass.id")) {{
      // React-safe email pre-fill + 1-time SSO activation notice when desktop authenticated externally
      if (__spCtx.email && __spPath.indexOf("login") !== -1) {{
        var applySkillPassHint = function() {{
          var inp = document.querySelector("input[type='email'], input[name='identifier'], input[name='email']");
          if (inp && !inp.value) {{
            var nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
            if (nativeSetter && nativeSetter.set) {{
              nativeSetter.set.call(inp, __spCtx.email);
            }} else {{
              inp.value = __spCtx.email;
            }}
            inp.dispatchEvent(new Event("input", {{ bubbles: true }}));
            inp.dispatchEvent(new Event("change", {{ bubbles: true }}));
          }}
          if (__spCtx.authenticated && !document.getElementById("sp-webpass-sso-banner")) {{
            var form = document.querySelector("form");
            if (form && form.parentNode) {{
              var isHu = String(__spCtx.lang || "hu").toLowerCase().indexOf("hu") === 0;
              var banner = document.createElement("div");
              banner.id = "sp-webpass-sso-banner";
              banner.style.cssText = "margin:0 auto 12px;max-width:420px;padding:10px 12px;border-radius:10px;border:1px solid rgba(37,99,235,0.28);background:rgba(37,99,235,0.08);color:#1e3a8a;font-size:12px;line-height:1.45;font-family:system-ui,-apple-system,sans-serif;";
              banner.textContent = isHu
                ? "Egyszeri WebPass SSO aktiválás: a korábbi belépés külső böngészőben történt. Jelentkezz be itt egyszer — utána a SkillPass.ID, WorldAtlasOfAI és minden beágyazott portál automatikusan belépve marad."
                : "One-time WebPass SSO activation: your earlier sign-in happened in an external browser. Sign in once here and SkillPass.ID, WorldAtlasOfAI, and all embedded portals stay logged in automatically.";
              form.parentNode.insertBefore(banner, form);
            }}
          }}
        }};
        if (document.readyState === "loading") {{
          document.addEventListener("DOMContentLoaded", applySkillPassHint, {{ once: true }});
        }} else {{
          applySkillPassHint();
        }}
        if (!window.__spLoginObserver && typeof MutationObserver !== "undefined") {{
          var __spObs = new MutationObserver(applySkillPassHint);
          __spObs.observe(document.documentElement, {{ childList: true, subtree: true }});
          window.__spLoginObserver = __spObs;
          setTimeout(function() {{ try {{ __spObs.disconnect(); }} catch (_e) {{}} }}, 8000);
        }}
      }}
      return;
    }}
    if (
      __spPath.indexOf("/auth/") === 0 ||
      __spPath.indexOf("/api/auth/") === 0 ||
      __spPath.indexOf("/login") !== -1
    ) {{
      return;
    }}
    if (window.__spSsoCheckInFlight) return;
    window.__spSsoCheckInFlight = true;
    fetch("/api/auth/me", {{ credentials: "include", cache: "no-store" }})
      .then(function(r) {{
        if (!r.ok) return null;
        var ct = (r.headers.get("content-type") || "").toLowerCase();
        if (ct.indexOf("application/json") === -1) return null;
        return r.json();
      }})
      .then(function(me) {{
        if (!me || typeof me.authenticated !== "boolean") return;
        var ret = encodeURIComponent(window.location.pathname + window.location.search);
        var hint = __spCtx.email ? "&login_hint=" + encodeURIComponent(__spCtx.email) : "";
        if (__spCtx.authenticated && __spCtx.sub) {{
          if (me.authenticated && me.user && me.user.sub && me.user.sub !== __spCtx.sub) {{
            return fetch("/api/auth/logout", {{ method: "POST", credentials: "include" }})
              .catch(function() {{}})
              .then(function() {{
                try {{ sessionStorage.setItem("sp_sso_try_" + __spCtx.sub, String(Date.now())); }} catch (_e) {{}}
                window.location.replace("/api/auth/login?returnTo=" + ret + hint);
              }});
          }}
          if (!me.authenticated) {{
            var key = "sp_sso_try_" + __spCtx.sub;
            var alreadyTried = false;
            try {{ alreadyTried = Boolean(sessionStorage.getItem(key)); }} catch (_e) {{}}
            if (__spCtx.forceSso || !alreadyTried) {{
              try {{ sessionStorage.setItem(key, String(Date.now())); }} catch (_e) {{}}
              window.location.replace("/api/auth/login?returnTo=" + ret + hint);
            }}
          }} else {{
            try {{ sessionStorage.removeItem("sp_sso_logged_out"); }} catch (_e) {{}}
          }}
        }} else if (!__spCtx.authenticated && me.authenticated) {{
          var loKey = "sp_sso_logged_out";
          var loDone = false;
          try {{ loDone = Boolean(sessionStorage.getItem(loKey)); }} catch (_e) {{}}
          if (!loDone) {{
            try {{ sessionStorage.setItem(loKey, "1"); }} catch (_e) {{}}
            return fetch("/api/auth/logout", {{ method: "POST", credentials: "include" }})
              .catch(function() {{}})
              .then(function() {{ window.location.reload(); }});
          }}
        }}
      }})
      .catch(function() {{}})
      .finally(function() {{
        window.__spSsoCheckInFlight = false;
      }});
  }} catch (_e) {{}}
}})();"#
    )
}

#[cfg(not(mobile))]
#[tauri::command]
async fn mount_embedded_webpass(
    app: tauri::AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    context: Option<WebPassShellContext>,
) -> Result<(), String> {
    use tauri::WebviewUrl;
    let parsed = validate_embedded_webpass_url(&url)?;
    let ctx = if let Some(c) = context {
        if let Ok(mut g) = webpass_context_store().lock() {
            *g = c.clone();
        }
        c
    } else {
        webpass_context_store()
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    };
    let show = visible && width > 24.0 && height > 24.0;
    let (pos, sz) = compute_child_webview_rect(&app, x, y, width, height);

    if let Some(existing) = app.get_webview("webpass-inline") {
        let same_url = existing
            .url()
            .ok()
            .map(|u| u.as_str().trim_end_matches('/') == parsed.as_str().trim_end_matches('/'))
            .unwrap_or(false);
        if !same_url {
            let _ = existing.navigate(parsed.clone());
        }
        let _ = existing.set_bounds(tauri::Rect {
            position: pos.into(),
            size: sz.into(),
        });
        let _ = existing.eval(&build_webpass_shell_script(&ctx, Some(&parsed), false));
        if show {
            let _ = existing.show();
        } else {
            let _ = existing.hide();
        }
        return Ok(());
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    // Label "webpass-inline" is deliberately excluded from capabilities/default.json -> ZERO Tauri IPC privilege
    let init_js = build_webpass_shell_script(&ctx, Some(&parsed), false);
    let builder = tauri::webview::WebviewBuilder::new("webpass-inline", WebviewUrl::External(parsed))
        .initialization_script(&init_js)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let latest_ctx = webpass_context_store()
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let current_url = webview.url().ok();
                let _ = webview.eval(&build_webpass_shell_script(&latest_ctx, current_url.as_ref(), false));
            }
        })
        .focused(false);
    let child = main_win
        .add_child(builder, pos, sz)
        .map_err(|e| format!("Failed to mount embedded WebPass view: {e}"))?;
    if !show {
        let _ = child.hide();
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn mount_embedded_webpass(
    _app: tauri::AppHandle,
    _url: String,
    _x: f64,
    _y: f64,
    _width: f64,
    _height: f64,
    _visible: bool,
    _context: Option<serde_json::Value>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn sync_embedded_webpass_bounds(
    app: tauri::AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview("webpass-inline") {
        let show = visible && width > 24.0 && height > 24.0;
        if show {
            let (pos, sz) = compute_child_webview_rect(&app, x, y, width, height);
            let _ = existing.set_bounds(tauri::Rect {
                position: pos.into(),
                size: sz.into(),
            });
            let _ = existing.show();
        } else {
            let _ = existing.hide();
        }
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn sync_embedded_webpass_bounds(
    _app: tauri::AppHandle,
    _x: f64,
    _y: f64,
    _width: f64,
    _height: f64,
    _visible: bool,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn sync_embedded_webpass_context(
    app: tauri::AppHandle,
    context: WebPassShellContext,
) -> Result<(), String> {
    if let Ok(mut g) = webpass_context_store().lock() {
        *g = context.clone();
    }
    if let Some(existing) = app.get_webview("webpass-inline") {
        let current_url = existing.url().ok();
        let _ = existing.eval(&build_webpass_shell_script(&context, current_url.as_ref(), false));
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn sync_embedded_webpass_context(
    _app: tauri::AppHandle,
    _context: serde_json::Value,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn trigger_embedded_webpass_sso_login(
    app: tauri::AppHandle,
    context: Option<WebPassShellContext>,
) -> Result<bool, String> {
    let ctx = if let Some(c) = context {
        if let Ok(mut g) = webpass_context_store().lock() {
            *g = c.clone();
        }
        c
    } else {
        webpass_context_store()
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    };
    if let Some(existing) = app.get_webview("webpass-inline") {
        let current_url = existing.url().ok();
        let _ = existing.eval(&build_webpass_shell_script(&ctx, current_url.as_ref(), true));
        return Ok(true);
    }
    Ok(false)
}

#[cfg(mobile)]
#[tauri::command]
async fn trigger_embedded_webpass_sso_login(
    _app: tauri::AppHandle,
    _context: Option<serde_json::Value>,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(mobile))]
#[tauri::command]
async fn reload_embedded_webpass(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview("webpass-inline") {
        let _ = existing.eval("window.location.reload()");
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn reload_embedded_webpass(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn open_skillpass_id_auth_window(
    app: tauri::AppHandle,
    url: String,
    title: Option<String>,
) -> Result<(), String> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    let parsed = validate_embedded_webpass_url(&url)?;
    let label = "skillpass-id-auth";
    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.navigate(parsed);
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    let win_title = title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| "SkillPass.ID — Bejelentkezés".to_string());
    // Label "skillpass-id-auth" is excluded from capabilities/default.json -> 0 Tauri IPC access
    // Uses the default shared WKWebsiteDataStore / WebView2 cookie jar so all WebPass ecosystem
    // portals inherit the SkillPass.ID IdP session automatically!
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(parsed))
        .title(win_title)
        .inner_size(480.0, 700.0)
        .min_inner_size(380.0, 520.0)
        .center()
        .focused(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_skillpass_id_auth_window(
    _app: tauri::AppHandle,
    _url: String,
    _title: Option<String>,
) -> Result<(), String> {
    Err("Supported on desktop only.".to_string())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn close_webpass_auth_windows(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("skillpass-id-auth") {
        let _ = existing.close();
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn close_webpass_auth_windows(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn hide_embedded_webpass(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview("webpass-inline") {
        let _ = existing.hide();
    }
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn hide_embedded_webpass(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
async fn open_orbit_space_deck(app: tauri::AppHandle) -> Result<(), String> {
    show_main_window(&app);
    let _ = app.emit_to("main", "talk-overlay:open-space-deck", serde_json::json!({ "tab": "apps" }));
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
async fn open_orbit_space_deck(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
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
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(base) = std::env::var_os("FILEPASS_CONFIG_DIR")
            .or_else(|| std::env::var_os("XDG_CONFIG_HOME"))
            .or_else(|| std::env::var_os("LOCALAPPDATA"))
            .or_else(|| std::env::var_os("HOME"))
            .or_else(|| std::env::var_os("USERPROFILE"))
        {
            let log_dir = std::path::PathBuf::from(base).join("skillpass-crash");
            let _ = std::fs::create_dir_all(&log_dir);
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let loc = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_else(|| "unknown".to_string());
            let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                s.to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "non-string panic payload".to_string()
            };
            let entry = format!(
                "timestamp_s={ts}\nos={}/{}\nlocation={loc}\npayload={payload}\n",
                std::env::consts::OS,
                std::env::consts::ARCH
            );
            let _ = std::fs::write(log_dir.join("last_crash.log"), entry);
        }
        default_hook(info);
    }));

    #[cfg(target_os = "windows")]
    let _single_instance_guard = match acquire_windows_single_instance_or_focus() {
        Some(g) => g,
        None => return,
    };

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

            app.manage(talk_overlay::PendingTalkBubblesState::default());
            app.manage(talk_overlay::TalkActiveViewState::default());

            #[cfg(not(mobile))]
            {
                let app_notify = app.handle().clone();
                let init_prefs = filepass_daemon::load_talk_notification_prefs(&talk_vault_dir);
                if init_prefs.bubble_enabled && !init_prefs.notify_dnd {
                    let app_boot_bub = app_notify.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
                        if talk_overlay::show_talk_bubble(app_boot_bub.clone())
                            .await
                            .is_err()
                        {
                            tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
                            let _ = talk_overlay::show_talk_bubble(app_boot_bub).await;
                        }
                    });
                }
                global_hotkeys::register_global_hotkeys(app.handle().clone());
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
                                if !msg_id.is_empty() && !seen_ids.insert(msg_id.clone()) {
                                    continue;
                                }
                                if seen_ids.len() > 2000 {
                                    seen_ids.clear();
                                }
                                let channel_id = payload
                                    .get("channel_id")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let channel_name = ev
                                    .get("channel_name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let sender_name = payload
                                    .get("sender")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("TalkPass")
                                    .to_string();
                                let body_text = payload
                                    .get("translated_body")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.trim().is_empty())
                                    .or_else(|| payload.get("body").and_then(|v| v.as_str()))
                                    .unwrap_or("")
                                    .to_string();
                                let created_at_ms = payload
                                    .get("created_at_ms")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0);

                                talk_overlay::push_pending_bubble_msg(
                                    &app_notify,
                                    talk_overlay::PendingBubbleMsg {
                                        id: msg_id,
                                        channel_id: channel_id.clone(),
                                        channel_name: channel_name.clone(),
                                        sender: sender_name,
                                        body: body_text,
                                        created_at_ms,
                                    },
                                );
                                let _ = app_notify.emit("talk-incoming-message", payload);
                                let prefs = filepass_daemon::load_talk_notification_prefs(&vdir_bg);
                                if prefs.notify_dnd {
                                    continue;
                                }
                                let actively_viewed =
                                    talk_overlay::is_channel_actively_viewed(&app_notify, &channel_id);
                                if prefs.notify_enabled
                                    && prefs.notify_scope != "none"
                                    && !actively_viewed
                                {
                                    let (title, body) = talk_overlay::format_desktop_notification(
                                        payload,
                                        &channel_name,
                                        &prefs.notify_preview,
                                    );
                                    talk_overlay::dispatch_desktop_notification_direct(
                                        title,
                                        body,
                                        Some(channel_id.clone()),
                                        prefs.notify_sound,
                                    );
                                }
                                if prefs.bubble_enabled && !actively_viewed {
                                    let app_bub = app_notify.clone();
                                    tauri::async_runtime::spawn(async move {
                                        let _ = talk_overlay::show_talk_bubble(app_bub).await;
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
            if matches!(window.label(), "main" | "talk-bubble" | "talk-popover" | "record-overlay")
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
            mount_embedded_webpass,
            sync_embedded_webpass_bounds,
            sync_embedded_webpass_context,
            trigger_embedded_webpass_sso_login,
            reload_embedded_webpass,
            open_skillpass_id_auth_window,
            close_webpass_auth_windows,
            hide_embedded_webpass,
            open_orbit_space_deck,
            focus_main_window,
            get_autostart_enabled,
            set_autostart_enabled,
            get_global_shortcuts,
            talk_overlay::get_talk_overlay_capabilities,
            talk_overlay::get_talk_overlay_state,
            talk_overlay::show_talk_bubble,
            talk_overlay::hide_talk_bubble,
            talk_overlay::move_talk_bubble_by,
            talk_overlay::snap_talk_bubble_to_edge,
            talk_overlay::set_talk_bubble_expanded,
            talk_overlay::toggle_talk_popover,
            talk_overlay::toggle_talk_quick_hub,
            talk_overlay::open_talk_quick_hub,
            talk_overlay::open_pass_app_in_main,
            talk_overlay::open_talk_channel_in_main,
            talk_overlay::send_talk_native_notification,
            talk_overlay::get_pending_talk_bubbles,
            talk_overlay::clear_pending_talk_bubble,
            talk_overlay::mark_talk_channel_read,
            talk_overlay::set_talk_active_view,
            recordpass_native::get_recordpass_native_permissions,
            recordpass_native::open_accessibility_settings,
            recordpass_native::capture_focused_app_context,
            recordpass_native::paste_text_anywhere,
            recordpass_native::capture_selected_text_anywhere,
            recordpass_native::toggle_record_overlay,
            recordpass_native::take_pending_record_overlay_trigger,
            recordpass_native::hide_record_overlay,
            recordpass_native::set_recordpass_inapp_editable,
            recordpass_native::insert_text_in_main_window,
            recordpass_native::ack_recordpass_inapp_insert,
            recordpass_native::get_macos_speech_status,
            recordpass_native::transcribe_macos_speech_wav,
            recordpass_native::start_native_mic_recording,
            recordpass_native::get_native_mic_level,
            recordpass_native::stop_native_mic_recording,
            recordpass_native::cancel_native_mic_recording,
            recordpass_native::drain_native_mic_chunk,
            recordpass_native::set_native_mic_paused,
            recordpass_native::set_record_overlay_minimized,
            recordpass_native::broadcast_record_bg_status,
            recordpass_native::send_record_bg_command,
            recordpass_native::open_dictation_settings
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
