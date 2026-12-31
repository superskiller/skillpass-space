use serde::{Deserialize, Serialize};
use std::time::Instant;

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct RecordPassPermissionsDto {
    pub platform: String,
    pub accessibility_granted: bool,
    pub supports_global_hotkey: bool,
    pub supports_auto_paste: bool,
    pub supports_floating_overlay: bool,
    pub wayland_limited: bool,
    pub paste_tool_available: bool,
    pub detail: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct FocusedAppContextDto {
    pub app_name: String,
    pub bundle_id: String,
    pub window_title: String,
    pub browser_url: String,
    pub has_focused_text_input: bool,
    pub focused_role: String,
    pub is_skillpass_frontmost: bool,
    pub in_app_editable_active: bool,
    pub in_app_context_hint: String,
    pub ax_role_unknown: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct MacosSpeechStatusDto {
    pub supported_platform: bool,
    pub available: bool,
    pub on_device: bool,
    pub locale: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct NativeTranscribeResultDto {
    pub ok: bool,
    pub text: String,
    pub elapsed_ms: u64,
    pub engine: String,
    pub model: String,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct NativeMicRecordingDto {
    pub ok: bool,
    pub wav_base64: String,
    pub peak_rms: f32,
    pub duration_ms: u64,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct InAppInsertEventPayload {
    request_id: String,
    text: String,
}

fn inapp_editable_slot() -> &'static std::sync::Mutex<(bool, String)> {
    static SLOT: std::sync::OnceLock<std::sync::Mutex<(bool, String)>> = std::sync::OnceLock::new();
    SLOT.get_or_init(|| std::sync::Mutex::new((false, String::new())))
}

#[cfg(not(mobile))]
fn inapp_insert_waiters(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>
{
    static MAP: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>,
    > = std::sync::OnceLock::new();
    MAP.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sp_macos_ax_focused_input(
        role_buf: *mut std::ffi::c_char,
        role_cap: usize,
        out_editable: *mut i32,
    ) -> i32;
    fn sp_macos_speech_status(
        locale_id: *const std::ffi::c_char,
        out_available: *mut i32,
        out_on_device: *mut i32,
    );
    fn sp_macos_speech_transcribe_wav(
        wav_path: *const std::ffi::c_char,
        locale_id: *const std::ffi::c_char,
        hints_nl: *const std::ffi::c_char,
        allow_server: i32,
        out_buf: *mut std::ffi::c_char,
        out_cap: usize,
        err_buf: *mut std::ffi::c_char,
        err_cap: usize,
    ) -> i32;
    fn sp_macos_audio_start(err_buf: *mut std::ffi::c_char, err_cap: usize) -> i32;
    fn sp_macos_audio_set_paused(paused: i32);
    fn sp_macos_audio_level() -> f32;
    fn sp_macos_audio_drain_wav(
        wav_out_path: *const std::ffi::c_char,
        out_peak_rms: *mut f32,
        out_duration_ms: *mut i32,
        err_buf: *mut std::ffi::c_char,
        err_cap: usize,
    ) -> i32;
    fn sp_macos_audio_stop_wav(
        wav_out_path: *const std::ffi::c_char,
        out_peak_rms: *mut f32,
        out_duration_ms: *mut i32,
        err_buf: *mut std::ffi::c_char,
        err_cap: usize,
    ) -> i32;
    fn sp_macos_audio_cancel();
}

#[cfg(target_os = "macos")]
fn encode_base64_std(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(target_os = "macos")]
fn decode_base64_std(input: &str) -> Result<Vec<u8>, String> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".into());
    }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let a = val(chunk[0]).ok_or_else(|| "Invalid base64 char".to_string())?;
        let b = val(chunk[1]).ok_or_else(|| "Invalid base64 char".to_string())?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| "Invalid base64 char".to_string())?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| "Invalid base64 char".to_string())?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RecordPassPasteResultDto {
    pub pasted: bool,
    pub method: String,
    pub accessibility_missing: bool,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RecordPassOverlayTriggerPayload {
    pub mode: String,
    pub context: FocusedAppContextDto,
}

#[cfg(target_os = "macos")]
fn macos_ax_trusted() -> bool {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    unsafe { AXIsProcessTrusted() }
}

#[cfg(target_os = "macos")]
fn macos_read_clipboard() -> Option<String> {
    let out = std::process::Command::new("pbpaste").output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn macos_write_clipboard(text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = Command::new("pbcopy")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("pbcopy spawn failed: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|e| format!("pbcopy write failed: {e}"))?;
    }
    let st = child
        .wait()
        .map_err(|e| format!("pbcopy wait failed: {e}"))?;
    if st.success() {
        Ok(())
    } else {
        Err(format!("pbcopy exited with {st}"))
    }
}

#[cfg(target_os = "macos")]
fn macos_run_static_osascript_timeout(script: &str, timeout_ms: u64) -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let mut child = Command::new("osascript")
        .args(["-e", script])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let mut buf = String::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_string(&mut buf);
                }
                return Some(buf.trim().to_string());
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn macos_run_static_osascript(script: &str) -> Option<String> {
    macos_run_static_osascript_timeout(script, 1200)
}

#[cfg(target_os = "macos")]
fn macos_capture_context(capture_url: bool) -> FocusedAppContextDto {
    // Sub-millisecond native AXUIElement probe first (avoids slow/unreliable System Events AX queries)
    let mut role_buf = vec![0u8; 128];
    let mut ax_editable: i32 = 0;
    let got_ax = unsafe {
        sp_macos_ax_focused_input(
            role_buf.as_mut_ptr() as *mut std::ffi::c_char,
            role_buf.len(),
            &mut ax_editable,
        )
    };
    let native_role = if got_ax != 0 {
        unsafe {
            std::ffi::CStr::from_ptr(role_buf.as_ptr() as *const std::ffi::c_char)
                .to_string_lossy()
                .trim()
                .to_string()
        }
    } else {
        String::new()
    };

    let raw = macos_run_static_osascript_timeout(
        r#"tell application "System Events"
set fp to first application process whose frontmost is true
set aname to name of fp
set bid to ""
try
set bid to bundle identifier of fp
end try
set wt to ""
try
set wt to name of front window of fp
end try
return aname & "|||" & bid & "|||" & wt
end tell"#,
        500,
    )
    .unwrap_or_default();
    let mut parts = raw.split("|||");
    let app_name = parts.next().unwrap_or("").trim().to_string();
    let bundle_id = parts.next().unwrap_or("").trim().to_string();
    let window_title = parts.next().unwrap_or("").trim().to_string();
    let focused_role = native_role;

    let low_app = app_name.to_lowercase();
    let is_desktop_shell = matches!(low_app.as_str(), "finder" | "dock" | "loginwindow");
    let is_skillpass_frontmost =
        bundle_id == "space.skillpass.desktop" || low_app.contains("skillpass");
    let has_focused_text_input = !is_desktop_shell
        && (ax_editable != 0
            || matches!(
                focused_role.as_str(),
                "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField" | "AXWebArea"
            ));
    let ax_role_unknown = focused_role.is_empty();

    let (in_app_editable_active, in_app_context_hint) = inapp_editable_slot()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    let mut browser_url = String::new();
    if capture_url {
        let url_script = if low_app.contains("chrome") {
            Some(r#"tell application "Google Chrome" to get URL of active tab of front window"#)
        } else if low_app.contains("safari") {
            Some(r#"tell application "Safari" to get URL of current tab of front window"#)
        } else if low_app.contains("arc") {
            Some(r#"tell application "Arc" to get URL of active tab of front window"#)
        } else {
            None
        };
        if let Some(s) = url_script {
            browser_url = macos_run_static_osascript_timeout(s, 650).unwrap_or_default();
        }
    }

    FocusedAppContextDto {
        app_name,
        bundle_id,
        window_title,
        browser_url,
        has_focused_text_input,
        focused_role,
        is_skillpass_frontmost,
        in_app_editable_active,
        in_app_context_hint,
        ax_role_unknown,
    }
}

#[cfg(target_os = "windows")]
fn win_write_clipboard(text: &str) -> Result<(), String> {
    use std::ffi::c_void;
    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(h_wnd: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(u_format: u32, h_mem: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = wide.len() * std::mem::size_of::<u16>();

    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return Err("OpenClipboard failed".into());
        }
        EmptyClipboard();
        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if hmem.is_null() {
            CloseClipboard();
            return Err("GlobalAlloc failed".into());
        }
        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("GlobalLock failed".into());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        GlobalUnlock(hmem);
        if SetClipboardData(CF_UNICODETEXT, hmem).is_null() {
            GlobalFree(hmem);
            CloseClipboard();
            return Err("SetClipboardData failed".into());
        }
        CloseClipboard();
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn win_read_clipboard() -> Option<String> {
    use std::ffi::c_void;
    const CF_UNICODETEXT: u32 = 13;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(h_wnd: *mut c_void) -> i32;
        fn GetClipboardData(u_format: u32) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
    }
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return None;
        }
        let hmem = GetClipboardData(CF_UNICODETEXT);
        if hmem.is_null() {
            CloseClipboard();
            return None;
        }
        let ptr = GlobalLock(hmem) as *const u16;
        if ptr.is_null() {
            CloseClipboard();
            return None;
        }
        let mut len = 0usize;
        while *ptr.add(len) != 0 && len < 200_000 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        GlobalUnlock(hmem);
        CloseClipboard();
        Some(text)
    }
}

#[cfg(target_os = "windows")]
fn win_send_ctrl_key(vk_key: u16) -> Result<(), String> {
    const INPUT_KEYBOARD: u32 = 1;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const VK_CONTROL: u16 = 0x11;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KeybdInput {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    union InputUnion {
        ki: KeybdInput,
        pad: [u8; 32],
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Input {
        input_type: u32,
        u: InputUnion,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
    }

    let mk = |vk: u16, flags: u32| Input {
        input_type: INPUT_KEYBOARD,
        u: InputUnion {
            ki: KeybdInput {
                w_vk: vk,
                w_scan: 0,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    let inputs = [
        mk(VK_CONTROL, 0),
        mk(vk_key, 0),
        mk(vk_key, KEYEVENTF_KEYUP),
        mk(VK_CONTROL, KEYEVENTF_KEYUP),
    ];
    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<Input>() as i32,
        )
    };
    if sent == inputs.len() as u32 {
        Ok(())
    } else {
        Err(format!("SendInput sent {sent}/{} events", inputs.len()))
    }
}

#[cfg(target_os = "windows")]
fn win_capture_context() -> FocusedAppContextDto {
    use std::ffi::c_void;
    #[repr(C)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct GuiThreadInfo {
        cb_size: u32,
        flags: u32,
        hwnd_active: *mut c_void,
        hwnd_focus: *mut c_void,
        hwnd_capture: *mut c_void,
        hwnd_menu_owner: *mut c_void,
        hwnd_move_size: *mut c_void,
        hwnd_caret: *mut c_void,
        rc_caret: Rect,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowTextW(h_wnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowThreadProcessId(h_wnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
        fn GetGUIThreadInfo(id_thread: u32, pgui: *mut GuiThreadInfo) -> i32;
    }
    let hwnd = unsafe { GetForegroundWindow() };
    let mut title = String::new();
    let mut has_caret = false;
    let mut focused_role = String::new();
    if !hwnd.is_null() {
        let mut buf = vec![0u16; 512];
        let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if n > 0 {
            title = String::from_utf16_lossy(&buf[..n as usize]);
        }
        let mut pid: u32 = 0;
        let tid = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if tid != 0 {
            let mut gti = GuiThreadInfo {
                cb_size: std::mem::size_of::<GuiThreadInfo>() as u32,
                flags: 0,
                hwnd_active: std::ptr::null_mut(),
                hwnd_focus: std::ptr::null_mut(),
                hwnd_capture: std::ptr::null_mut(),
                hwnd_menu_owner: std::ptr::null_mut(),
                hwnd_move_size: std::ptr::null_mut(),
                hwnd_caret: std::ptr::null_mut(),
                rc_caret: Rect {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                },
            };
            if unsafe { GetGUIThreadInfo(tid, &mut gti) } != 0 && !gti.hwnd_caret.is_null() {
                has_caret = true;
                focused_role = "Win32Caret".into();
            }
        }
    }
    let app_name = title
        .rsplit(" - ")
        .next()
        .unwrap_or(&title)
        .trim()
        .to_string();
    let (in_app_editable_active, in_app_context_hint) = inapp_editable_slot()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let is_skillpass_frontmost = title.to_lowercase().contains("skillpass");
    FocusedAppContextDto {
        app_name,
        bundle_id: String::new(),
        window_title: title,
        browser_url: String::new(),
        has_focused_text_input: has_caret,
        focused_role: focused_role.clone(),
        is_skillpass_frontmost,
        in_app_editable_active,
        in_app_context_hint,
        ax_role_unknown: focused_role.is_empty(),
    }
}

#[cfg(all(
    not(mobile),
    not(target_os = "macos"),
    not(target_os = "windows")
))]
fn linux_has_bin(name: &str) -> bool {
    std::process::Command::new("which")
        .arg(name)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(all(
    not(mobile),
    not(target_os = "macos"),
    not(target_os = "windows")
))]
fn linux_write_clipboard(text: &str) -> Result<String, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    if is_wayland && linux_has_bin("wl-copy") {
        let mut child = Command::new("wl-copy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
        return Ok("wl-copy".into());
    }
    if linux_has_bin("xclip") {
        let mut child = Command::new("xclip")
            .args(["-selection", "clipboard"])
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
        return Ok("xclip".into());
    }
    Err("No clipboard helper (wl-copy / xclip) found".into())
}

#[tauri::command]
pub fn get_recordpass_native_permissions() -> RecordPassPermissionsDto {
    #[cfg(target_os = "macos")]
    {
        let ax = macos_ax_trusted();
        return RecordPassPermissionsDto {
            platform: "macos".into(),
            accessibility_granted: ax,
            supports_global_hotkey: true,
            supports_auto_paste: ax,
            supports_floating_overlay: true,
            wayland_limited: false,
            paste_tool_available: true,
            detail: if ax {
                "macOS Accessibility engedélyezve — a bárhová diktálás aktív.".into()
            } else {
                "Accessibility jogosultság szükséges az automatikus beillesztéshez (addig vágólapra másol).".into()
            },
        };
    }
    #[cfg(target_os = "windows")]
    {
        return RecordPassPermissionsDto {
            platform: "windows".into(),
            accessibility_granted: true,
            supports_global_hotkey: true,
            supports_auto_paste: true,
            supports_floating_overlay: true,
            wayland_limited: false,
            paste_tool_available: true,
            detail: "Windows Win32 clipboard + SendInput kész.".into(),
        };
    }
    #[cfg(all(
        not(mobile),
        not(target_os = "macos"),
        not(target_os = "windows")
    ))]
    {
        let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let has_paste = if is_wayland {
            linux_has_bin("wl-copy") && linux_has_bin("wtype")
        } else {
            linux_has_bin("xclip") && linux_has_bin("xdotool")
        };
        return RecordPassPermissionsDto {
            platform: "linux".into(),
            accessibility_granted: has_paste,
            supports_global_hotkey: !is_wayland,
            supports_auto_paste: has_paste,
            supports_floating_overlay: true,
            wayland_limited: is_wayland,
            paste_tool_available: has_paste,
            detail: if has_paste {
                "Linux vágólap + billentyű-beillesztő elérhető.".into()
            } else {
                "Telepítsd a wl-copy + wtype (Wayland) vagy xclip + xdotool (X11) csomagokat.".into()
            },
        };
    }
    #[cfg(mobile)]
    {
        RecordPassPermissionsDto {
            platform: if cfg!(target_os = "android") {
                "android".into()
            } else {
                "ios".into()
            },
            accessibility_granted: false,
            supports_global_hotkey: false,
            supports_auto_paste: false,
            supports_floating_overlay: false,
            wayland_limited: false,
            paste_tool_available: false,
            detail: "Mobil módban az alkalmazáson belüli diktálás érhető el.".into(),
        }
    }
}

#[tauri::command]
pub fn open_accessibility_settings(section: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = match section.as_deref().unwrap_or("accessibility") {
            "microphone" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            "screen" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        };
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let uri = match section.as_deref().unwrap_or("accessibility") {
            "microphone" => "ms-settings:privacy-microphone",
            _ => "ms-settings:easeofaccess-keyboard",
        };
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", uri])
            .spawn();
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = section;
        Ok(())
    }
}

#[tauri::command]
pub fn capture_focused_app_context(capture_url: Option<bool>) -> FocusedAppContextDto {
    let want_url = capture_url.unwrap_or(false);
    #[cfg(target_os = "macos")]
    {
        return macos_capture_context(want_url);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = want_url;
        return win_capture_context();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = want_url;
        FocusedAppContextDto::default()
    }
}

#[tauri::command]
pub async fn paste_text_anywhere(
    text: String,
    target_app: Option<String>,
    restore_clipboard: Option<bool>,
) -> RecordPassPasteResultDto {
    let t0 = Instant::now();
    let restore = restore_clipboard.unwrap_or(true);
    let _ = target_app;

    if text.is_empty() {
        return RecordPassPasteResultDto {
            pasted: false,
            method: "noop".into(),
            accessibility_missing: false,
            latency_ms: 0,
            error: Some("Empty text".into()),
        };
    }

    #[cfg(target_os = "macos")]
    {
        let prev = if restore { macos_read_clipboard() } else { None };
        if let Err(e) = macos_write_clipboard(&text) {
            return RecordPassPasteResultDto {
                pasted: false,
                method: "clipboard_error".into(),
                accessibility_missing: false,
                latency_ms: t0.elapsed().as_millis() as u64,
                error: Some(e),
            };
        }
        if !macos_ax_trusted() {
            return RecordPassPasteResultDto {
                pasted: false,
                method: "clipboard_only".into(),
                accessibility_missing: true,
                latency_ms: t0.elapsed().as_millis() as u64,
                error: Some("Accessibility permission missing — copied to clipboard".into()),
            };
        }
        let ok = macos_run_static_osascript(
            r#"tell application "System Events" to keystroke "v" using {command down}"#,
        )
        .is_some();
        if restore
            && let Some(old_txt) = prev
        {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(160));
                let _ = macos_write_clipboard(&old_txt);
            });
        }
        return RecordPassPasteResultDto {
            pasted: ok,
            method: if ok {
                "macos_ax_cmd_v".into()
            } else {
                "clipboard_only".into()
            },
            accessibility_missing: !ok,
            latency_ms: t0.elapsed().as_millis() as u64,
            error: if ok {
                None
            } else {
                Some("Apple Events paste failed — text stays on clipboard".into())
            },
        };
    }

    #[cfg(target_os = "windows")]
    {
        let prev = if restore { win_read_clipboard() } else { None };
        if let Err(e) = win_write_clipboard(&text) {
            return RecordPassPasteResultDto {
                pasted: false,
                method: "clipboard_error".into(),
                accessibility_missing: false,
                latency_ms: t0.elapsed().as_millis() as u64,
                error: Some(e),
            };
        }
        let res = win_send_ctrl_key(0x56); // 'V'
        if restore
            && let Some(old_txt) = prev
        {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(160));
                let _ = win_write_clipboard(&old_txt);
            });
        }
        return RecordPassPasteResultDto {
            pasted: res.is_ok(),
            method: if res.is_ok() {
                "win32_sendinput_ctrl_v".into()
            } else {
                "clipboard_only".into()
            },
            accessibility_missing: false,
            latency_ms: t0.elapsed().as_millis() as u64,
            error: res.err(),
        };
    }

    #[cfg(all(
        not(mobile),
        not(target_os = "macos"),
        not(target_os = "windows")
    ))]
    {
        let _ = restore;
        match linux_write_clipboard(&text) {
            Ok(clip_tool) => {
                let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
                let pasted = if is_wayland && linux_has_bin("wtype") {
                    std::process::Command::new("wtype")
                        .args(["-M", "ctrl", "-k", "v", "-m", "ctrl"])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false)
                } else if !is_wayland && linux_has_bin("xdotool") {
                    std::process::Command::new("xdotool")
                        .args(["key", "--clearmodifiers", "ctrl+v"])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false)
                } else {
                    false
                };
                RecordPassPasteResultDto {
                    pasted,
                    method: if pasted {
                        format!("linux_{clip_tool}_paste")
                    } else {
                        "clipboard_only".into()
                    },
                    accessibility_missing: !pasted,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    error: if pasted {
                        None
                    } else {
                        Some("Copied to clipboard (install wtype/xdotool for auto-paste)".into())
                    },
                }
            }
            Err(e) => RecordPassPasteResultDto {
                pasted: false,
                method: "clipboard_error".into(),
                accessibility_missing: true,
                latency_ms: t0.elapsed().as_millis() as u64,
                error: Some(e),
            },
        }
    }

    #[cfg(mobile)]
    {
        let _ = restore;
        RecordPassPasteResultDto {
            pasted: false,
            method: "mobile_unsupported".into(),
            accessibility_missing: false,
            latency_ms: t0.elapsed().as_millis() as u64,
            error: Some("Global paste not supported on mobile".into()),
        }
    }
}

#[tauri::command]
pub async fn capture_selected_text_anywhere() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        if !macos_ax_trusted() {
            return Err("Accessibility permission required".into());
        }
        let prev = macos_read_clipboard();
        let _ = macos_run_static_osascript(
            r#"tell application "System Events" to keystroke "c" using {command down}"#,
        );
        std::thread::sleep(std::time::Duration::from_millis(120));
        let selected = macos_read_clipboard().unwrap_or_default();
        if let Some(old_txt) = prev {
            let _ = macos_write_clipboard(&old_txt);
        }
        return Ok(selected);
    }
    #[cfg(target_os = "windows")]
    {
        let prev = win_read_clipboard();
        let _ = win_send_ctrl_key(0x43); // 'C'
        std::thread::sleep(std::time::Duration::from_millis(120));
        let selected = win_read_clipboard().unwrap_or_default();
        if let Some(old_txt) = prev {
            let _ = win_write_clipboard(&old_txt);
        }
        return Ok(selected);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Selection capture unsupported on this platform".into())
    }
}

#[cfg(not(mobile))]
const RECORD_OVERLAY_LABEL: &str = "record-overlay";

#[cfg(not(mobile))]
fn pending_overlay_slot(
) -> &'static std::sync::Mutex<Option<RecordPassOverlayTriggerPayload>> {
    static PENDING_OVERLAY_TRIGGER: std::sync::OnceLock<
        std::sync::Mutex<Option<RecordPassOverlayTriggerPayload>>,
    > = std::sync::OnceLock::new();
    PENDING_OVERLAY_TRIGGER.get_or_init(|| std::sync::Mutex::new(None))
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn take_pending_record_overlay_trigger() -> Option<RecordPassOverlayTriggerPayload> {
    pending_overlay_slot().lock().ok().and_then(|mut g| g.take())
}

#[cfg(mobile)]
#[tauri::command]
pub fn take_pending_record_overlay_trigger() -> Option<RecordPassOverlayTriggerPayload> {
    None
}

#[cfg(not(mobile))]
fn record_overlay_position(app: &tauri::AppHandle, w: f64, h: f64) -> (f64, f64) {
    if let Some(m) = app.primary_monitor().ok().flatten() {
        let scale = m.scale_factor().max(1.0);
        let area = m.work_area();
        let ax = area.position.x as f64 / scale;
        let ay = area.position.y as f64 / scale;
        let aw = area.size.width as f64 / scale;
        let ah = area.size.height as f64 / scale;
        let x = ax + (aw - w) * 0.5;
        let y = ay + ah - h - 28.0;
        return (x.max(ax), y.max(ay));
    }
    (460.0, 720.0)
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn toggle_record_overlay(
    app: tauri::AppHandle,
    mode: Option<String>,
) -> Result<bool, String> {
    use tauri::{Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindowBuilder};
    let clean_mode = match mode.as_deref().unwrap_or("dictate") {
        "polish" => "polish".to_string(),
        _ => "dictate".to_string(),
    };
    // Capture focused app context FIRST off the async runtime thread before showing overlay window.
    let context = tokio::task::spawn_blocking(|| capture_focused_app_context(Some(false)))
        .await
        .unwrap_or_default();

    let payload = RecordPassOverlayTriggerPayload {
        mode: clean_mode.clone(),
        context,
    };

    let (win, was_created) = if let Some(existing) = app.get_webview_window(RECORD_OVERLAY_LABEL) {
        if existing.is_visible().unwrap_or(false) && mode.is_none() {
            let _ = existing.hide();
            return Ok(false);
        }
        (existing, false)
    } else {
        let (px, py) = record_overlay_position(&app, 476.0, 76.0);
        let url = WebviewUrl::App(format!("index.html?mode=record-overlay&action={clean_mode}").into());
        let built = WebviewWindowBuilder::new(&app, RECORD_OVERLAY_LABEL, url)
            .title("RecordPass")
            .inner_size(476.0, 76.0)
            .position(px, py)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .resizable(false)
            .skip_taskbar(true)
            .focused(false)
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?;
        let _ = built.set_position(LogicalPosition::new(px, py));
        (built, true)
    };

    if was_created {
        let (px, py) = record_overlay_position(&app, 476.0, 76.0);
        let _ = win.set_position(LogicalPosition::new(px, py));
    }
    let _ = win.set_size(tauri::LogicalSize::new(476.0, 76.0));
    let _ = win.show();
    if was_created {
        if let Ok(mut slot) = pending_overlay_slot().lock() {
            *slot = Some(payload);
        }
    } else {
        if let Ok(mut slot) = pending_overlay_slot().lock() {
            *slot = None;
        }
        let _ = win.emit("recordpass-overlay-trigger", payload);
    }
    Ok(true)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn toggle_record_overlay(
    _app: tauri::AppHandle,
    _mode: Option<String>,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn hide_record_overlay(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window(RECORD_OVERLAY_LABEL) {
        let _ = win.hide();
    }
}

#[cfg(mobile)]
#[tauri::command]
pub fn hide_record_overlay(_app: tauri::AppHandle) {}

#[tauri::command]
pub fn set_recordpass_inapp_editable(active: bool, context_hint: Option<String>) {
    if let Ok(mut slot) = inapp_editable_slot().lock() {
        let clean_hint = context_hint.unwrap_or_default();
        let tail = if clean_hint.chars().count() > 140 {
            let skip = clean_hint.chars().count() - 140;
            clean_hint.chars().skip(skip).collect::<String>()
        } else {
            clean_hint
        };
        *slot = (active, tail);
    }
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn insert_text_in_main_window(app: tauri::AppHandle, text: String) -> bool {
    use tauri::{Emitter, Manager};
    if text.is_empty() {
        return false;
    }
    let Some(main_win) = app.get_webview_window("main") else {
        return false;
    };
    let req_id = format!(
        "ins_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    if let Ok(mut map) = inapp_insert_waiters().lock() {
        map.insert(req_id.clone(), tx);
    }
    let emitted = main_win.emit(
        "recordpass-insert-text",
        InAppInsertEventPayload {
            request_id: req_id.clone(),
            text,
        },
    );
    if emitted.is_err() {
        if let Ok(mut map) = inapp_insert_waiters().lock() {
            map.remove(&req_id);
        }
        return false;
    }
    match tokio::time::timeout(std::time::Duration::from_millis(500), rx).await {
        Ok(Ok(inserted)) => inserted,
        _ => {
            if let Ok(mut map) = inapp_insert_waiters().lock() {
                map.remove(&req_id);
            }
            false
        }
    }
}

#[cfg(mobile)]
#[tauri::command]
pub async fn insert_text_in_main_window(_app: tauri::AppHandle, _text: String) -> bool {
    false
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn ack_recordpass_inapp_insert(request_id: String, inserted: bool) {
    if let Ok(mut map) = inapp_insert_waiters().lock()
        && let Some(tx) = map.remove(&request_id)
    {
        let _ = tx.send(inserted);
    }
}

#[cfg(mobile)]
#[tauri::command]
pub fn ack_recordpass_inapp_insert(_request_id: String, _inserted: bool) {}

#[tauri::command]
pub fn get_macos_speech_status(locale: String) -> MacosSpeechStatusDto {
    let clean_loc = if locale.trim().is_empty() {
        "hu-HU".to_string()
    } else {
        locale.trim().to_string()
    };
    #[cfg(target_os = "macos")]
    {
        let mut avail: i32 = 0;
        let mut on_dev: i32 = 0;
        if let Ok(c_loc) = std::ffi::CString::new(clean_loc.as_str()) {
            unsafe {
                sp_macos_speech_status(c_loc.as_ptr(), &mut avail, &mut on_dev);
            }
        }
        return MacosSpeechStatusDto {
            supported_platform: true,
            available: avail != 0,
            on_device: on_dev != 0,
            locale: clean_loc,
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        MacosSpeechStatusDto {
            supported_platform: false,
            available: false,
            on_device: false,
            locale: clean_loc,
        }
    }
}

#[tauri::command]
pub async fn transcribe_macos_speech_wav(
    wav_base64: String,
    locale: String,
    hints: Vec<String>,
    allow_server: Option<bool>,
) -> NativeTranscribeResultDto {
    let t0 = Instant::now();
    let clean_loc = if locale.trim().is_empty() {
        "hu-HU".to_string()
    } else {
        locale.trim().to_string()
    };
    let server_flag = if allow_server.unwrap_or(false) { 1 } else { 0 };
    #[cfg(target_os = "macos")]
    {
        let bytes = match decode_base64_std(&wav_base64) {
            Ok(b) if !b.is_empty() && b.len() <= 32 * 1024 * 1024 => b,
            Ok(_) => {
                return NativeTranscribeResultDto {
                    ok: false,
                    text: String::new(),
                    elapsed_ms: 0,
                    engine: "macos_speech".into(),
                    model: clean_loc,
                    error: Some("Invalid audio buffer size".into()),
                };
            }
            Err(e) => {
                return NativeTranscribeResultDto {
                    ok: false,
                    text: String::new(),
                    elapsed_ms: 0,
                    engine: "macos_speech".into(),
                    model: clean_loc,
                    error: Some(e),
                };
            }
        };
        let loc_copy = clean_loc.clone();
        let hints_joined = hints
            .into_iter()
            .map(|s| s.replace(['\n', '\r'], " ").trim().to_string())
            .filter(|s| !s.is_empty())
            .take(40)
            .collect::<Vec<_>>()
            .join("\n");
        let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let tmp = std::env::temp_dir().join(format!(
                "sp_apple_speech_{}_{}.wav",
                std::process::id(),
                stamp
            ));
            std::fs::write(&tmp, &bytes).map_err(|e| format!("temp wav write: {e}"))?;
            let c_path = std::ffi::CString::new(tmp.to_string_lossy().as_bytes())
                .map_err(|_| "invalid temp path".to_string())?;
            let c_loc = std::ffi::CString::new(loc_copy.as_str())
                .map_err(|_| "invalid locale".to_string())?;
            let c_hints = std::ffi::CString::new(hints_joined.as_str()).unwrap_or_default();
            let mut out_buf = vec![0u8; 65_536];
            let mut err_buf = vec![0u8; 1024];
            let ok = unsafe {
                sp_macos_speech_transcribe_wav(
                    c_path.as_ptr(),
                    c_loc.as_ptr(),
                    c_hints.as_ptr(),
                    server_flag,
                    out_buf.as_mut_ptr() as *mut std::ffi::c_char,
                    out_buf.len(),
                    err_buf.as_mut_ptr() as *mut std::ffi::c_char,
                    err_buf.len(),
                )
            };
            let _ = std::fs::remove_file(&tmp);
            if ok != 0 {
                let text = unsafe {
                    std::ffi::CStr::from_ptr(out_buf.as_ptr() as *const std::ffi::c_char)
                        .to_string_lossy()
                        .trim()
                        .to_string()
                };
                Ok(text)
            } else {
                let err = unsafe {
                    std::ffi::CStr::from_ptr(err_buf.as_ptr() as *const std::ffi::c_char)
                        .to_string_lossy()
                        .trim()
                        .to_string()
                };
                Err(if err.is_empty() {
                    "Apple Speech failed".into()
                } else {
                    err
                })
            }
        })
        .await;
        let elapsed_ms = t0.elapsed().as_millis() as u64;
        return match res {
            Ok(Ok(text)) => NativeTranscribeResultDto {
                ok: true,
                text,
                elapsed_ms,
                engine: "macos_speech".into(),
                model: clean_loc,
                error: None,
            },
            Ok(Err(e)) => NativeTranscribeResultDto {
                ok: false,
                text: String::new(),
                elapsed_ms,
                engine: "macos_speech".into(),
                model: clean_loc,
                error: Some(e),
            },
            Err(e) => NativeTranscribeResultDto {
                ok: false,
                text: String::new(),
                elapsed_ms,
                engine: "macos_speech".into(),
                model: clean_loc,
                error: Some(e.to_string()),
            },
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (wav_base64, hints, server_flag, t0);
        NativeTranscribeResultDto {
            ok: false,
            text: String::new(),
            elapsed_ms: 0,
            engine: "macos_speech".into(),
            model: clean_loc,
            error: Some("Apple Speech is only available on macOS".into()),
        }
    }
}

#[tauri::command]
pub async fn start_native_mic_recording() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(|| {
            let mut err_buf = vec![0u8; 512];
            let ok = unsafe {
                sp_macos_audio_start(err_buf.as_mut_ptr() as *mut std::ffi::c_char, err_buf.len())
            };
            if ok != 0 {
                Ok(true)
            } else {
                let err = unsafe {
                    std::ffi::CStr::from_ptr(err_buf.as_ptr() as *const std::ffi::c_char)
                        .to_string_lossy()
                        .trim()
                        .to_string()
                };
                Err(if err.is_empty() {
                    "Failed to start CoreAudio microphone".into()
                } else {
                    err
                })
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub fn get_native_mic_level() -> f32 {
    #[cfg(target_os = "macos")]
    {
        unsafe { sp_macos_audio_level() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        0.0
    }
}

#[tauri::command]
pub async fn stop_native_mic_recording() -> NativeMicRecordingDto {
    #[cfg(target_os = "macos")]
    {
        let res = tokio::task::spawn_blocking(|| -> Result<NativeMicRecordingDto, String> {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let tmp = std::env::temp_dir().join(format!(
                "sp_coreaudio_{}_{}.wav",
                std::process::id(),
                stamp
            ));
            let c_path = std::ffi::CString::new(tmp.to_string_lossy().as_bytes())
                .map_err(|_| "invalid temp wav path".to_string())?;
            let mut peak_rms: f32 = 0.0;
            let mut duration_ms: i32 = 0;
            let mut err_buf = vec![0u8; 512];
            let ok = unsafe {
                sp_macos_audio_stop_wav(
                    c_path.as_ptr(),
                    &mut peak_rms,
                    &mut duration_ms,
                    err_buf.as_mut_ptr() as *mut std::ffi::c_char,
                    err_buf.len(),
                )
            };
            if ok == 0 {
                let _ = std::fs::remove_file(&tmp);
                let err = unsafe {
                    std::ffi::CStr::from_ptr(err_buf.as_ptr() as *const std::ffi::c_char)
                        .to_string_lossy()
                        .trim()
                        .to_string()
                };
                return Err(if err.is_empty() {
                    "CoreAudio stop failed".into()
                } else {
                    err
                });
            }
            let bytes = std::fs::read(&tmp).map_err(|e| format!("read temp wav: {e}"))?;
            let _ = std::fs::remove_file(&tmp);
            Ok(NativeMicRecordingDto {
                ok: true,
                wav_base64: encode_base64_std(&bytes),
                peak_rms,
                duration_ms: duration_ms.max(0) as u64,
                error: None,
            })
        })
        .await;
        return match res {
            Ok(Ok(dto)) => dto,
            Ok(Err(e)) => NativeMicRecordingDto {
                ok: false,
                wav_base64: String::new(),
                peak_rms: 0.0,
                duration_ms: 0,
                error: Some(e),
            },
            Err(e) => NativeMicRecordingDto {
                ok: false,
                wav_base64: String::new(),
                peak_rms: 0.0,
                duration_ms: 0,
                error: Some(e.to_string()),
            },
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        NativeMicRecordingDto {
            ok: false,
            wav_base64: String::new(),
            peak_rms: 0.0,
            duration_ms: 0,
            error: Some("Native CoreAudio capture is macOS-only".into()),
        }
    }
}

#[tauri::command]
pub fn cancel_native_mic_recording() {
    #[cfg(target_os = "macos")]
    {
        unsafe { sp_macos_audio_cancel() };
    }
}

#[tauri::command]
pub fn set_native_mic_paused(paused: bool) {
    #[cfg(target_os = "macos")]
    {
        unsafe { sp_macos_audio_set_paused(if paused { 1 } else { 0 }) };
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = paused;
    }
}

#[tauri::command]
pub async fn drain_native_mic_chunk() -> NativeMicRecordingDto {
    #[cfg(target_os = "macos")]
    {
        let res = tokio::task::spawn_blocking(|| -> Result<NativeMicRecordingDto, String> {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let tmp = std::env::temp_dir().join(format!(
                "sp_coreaudio_chunk_{}_{}.wav",
                std::process::id(),
                stamp
            ));
            let c_path = std::ffi::CString::new(tmp.to_string_lossy().as_bytes())
                .map_err(|_| "invalid temp wav path".to_string())?;
            let mut peak_rms: f32 = 0.0;
            let mut duration_ms: i32 = 0;
            let mut err_buf = vec![0u8; 512];
            let ok = unsafe {
                sp_macos_audio_drain_wav(
                    c_path.as_ptr(),
                    &mut peak_rms,
                    &mut duration_ms,
                    err_buf.as_mut_ptr() as *mut std::ffi::c_char,
                    err_buf.len(),
                )
            };
            if ok == 0 {
                let _ = std::fs::remove_file(&tmp);
                let err = unsafe {
                    std::ffi::CStr::from_ptr(err_buf.as_ptr() as *const std::ffi::c_char)
                        .to_string_lossy()
                        .trim()
                        .to_string()
                };
                return Err(if err.is_empty() {
                    "CoreAudio drain failed".into()
                } else {
                    err
                });
            }
            let bytes = std::fs::read(&tmp).map_err(|e| format!("read temp wav: {e}"))?;
            let _ = std::fs::remove_file(&tmp);
            Ok(NativeMicRecordingDto {
                ok: true,
                wav_base64: encode_base64_std(&bytes),
                peak_rms,
                duration_ms: duration_ms.max(0) as u64,
                error: None,
            })
        })
        .await;
        return match res {
            Ok(Ok(dto)) => dto,
            Ok(Err(e)) => NativeMicRecordingDto {
                ok: false,
                wav_base64: String::new(),
                peak_rms: 0.0,
                duration_ms: 0,
                error: Some(e),
            },
            Err(e) => NativeMicRecordingDto {
                ok: false,
                wav_base64: String::new(),
                peak_rms: 0.0,
                duration_ms: 0,
                error: Some(e.to_string()),
            },
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        NativeMicRecordingDto {
            ok: false,
            wav_base64: String::new(),
            peak_rms: 0.0,
            duration_ms: 0,
            error: Some("Native CoreAudio capture is macOS-only".into()),
        }
    }
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn set_record_overlay_minimized(app: tauri::AppHandle, minimized: bool) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window(RECORD_OVERLAY_LABEL) {
        if minimized {
            let _ = win.hide();
        } else {
            let _ = win.show();
        }
    }
}

#[cfg(mobile)]
#[tauri::command]
pub fn set_record_overlay_minimized(_app: tauri::AppHandle, _minimized: bool) {}

#[cfg(not(mobile))]
#[tauri::command]
pub fn broadcast_record_bg_status(app: tauri::AppHandle, payload: serde_json::Value) {
    use tauri::Emitter;
    let _ = app.emit("recordpass-bg-status", payload);
}

#[cfg(mobile)]
#[tauri::command]
pub fn broadcast_record_bg_status(_app: tauri::AppHandle, _payload: serde_json::Value) {}

#[cfg(not(mobile))]
#[tauri::command]
pub fn send_record_bg_command(app: tauri::AppHandle, command: String) {
    use tauri::Emitter;
    let _ = app.emit_to(RECORD_OVERLAY_LABEL, "recordpass-bg-command", command);
}

#[cfg(mobile)]
#[tauri::command]
pub fn send_record_bg_command(_app: tauri::AppHandle, _command: String) {}

#[tauri::command]
pub fn open_dictation_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.Keyboard-Settings.extension")
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:speech"])
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        Ok(())
    }
}
