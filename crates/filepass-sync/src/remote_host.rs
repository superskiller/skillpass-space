use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, UNIX_EPOCH};

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RemoteDisplayInfo {
    pub index: u32,
    pub display_id: u32,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub is_main: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RemoteInputEvent {
    #[serde(default = "default_display_one")]
    pub display_index: u32,
    #[serde(default)]
    pub action: String, // "move" | "click" | "dblclick" | "rightclick" | "scroll" | "key" | "text"
    #[serde(default)]
    pub x_pct: f64,
    #[serde(default)]
    pub y_pct: f64,
    #[serde(default)]
    pub delta_y: i32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub modifiers: Vec<String>,
}

fn default_display_one() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteInputResult {
    pub ok: bool,
    pub needs_accessibility: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostPermissionStatus {
    pub screen_recording: bool,
    pub accessibility: bool,
}

fn now_ms_local() -> u64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(target_os = "macos")]
mod mac_ffi {
    use std::ffi::c_void;

    pub type CGDirectDisplayID = u32;
    pub type CGError = i32;
    pub type CGEventRef = *mut c_void;
    pub type CGEventSourceRef = *mut c_void;

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    pub struct CGPoint {
        pub x: f64,
        pub y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    pub struct CGSize {
        pub width: f64,
        pub height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    pub struct CGRect {
        pub origin: CGPoint,
        pub size: CGSize,
    }

    pub const K_CG_HID_EVENT_TAP: u32 = 0;
    pub const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
    pub const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
    pub const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
    pub const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
    pub const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
    pub const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
    pub const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
    pub const K_CG_EVENT_FIELD_MOUSE_CLICK_STATE: u32 = 1;
    pub const K_CG_SCROLL_EVENT_UNIT_PIXEL: u32 = 0;

    pub const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 1 << 17;
    pub const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 1 << 18;
    pub const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 1 << 19;
    pub const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 1 << 20;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        pub fn CGGetActiveDisplayList(
            max_displays: u32,
            active_displays: *mut CGDirectDisplayID,
            display_count: *mut u32,
        ) -> CGError;
        pub fn CGDisplayBounds(display: CGDirectDisplayID) -> CGRect;
        pub fn CGDisplayPixelsWide(display: CGDirectDisplayID) -> usize;
        pub fn CGDisplayPixelsHigh(display: CGDirectDisplayID) -> usize;
        pub fn CGDisplayIsMain(display: CGDirectDisplayID) -> u32;
        pub fn CGDisplayIsAsleep(display: CGDirectDisplayID) -> u32;
        pub fn CGPreflightScreenCaptureAccess() -> bool;
        pub fn CGRequestScreenCaptureAccess() -> bool;
        pub fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> CGError;

        pub fn CGEventCreateMouseEvent(
            source: CGEventSourceRef,
            mouse_type: u32,
            mouse_cursor_position: CGPoint,
            mouse_button: u32,
        ) -> CGEventRef;
        pub fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
        pub fn CGEventCreateScrollWheelEvent(
            source: CGEventSourceRef,
            units: u32,
            wheel_count: u32,
            wheel1: i32,
            ...
        ) -> CGEventRef;
        pub fn CGEventCreateKeyboardEvent(
            source: CGEventSourceRef,
            virtual_key: u16,
            key_down: bool,
        ) -> CGEventRef;
        pub fn CGEventKeyboardSetUnicodeString(
            event: CGEventRef,
            string_length: usize,
            unicode_string: *const u16,
        );
        pub fn CGEventSetFlags(event: CGEventRef, flags: u64);
        pub fn CGEventPost(tap: u32, event: CGEventRef);
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        pub static kAXTrustedCheckOptionPrompt: *const c_void;
        pub fn AXIsProcessTrusted() -> bool;
        pub fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        pub static kCFBooleanTrue: *const c_void;
        pub static kCFTypeDictionaryKeyCallBacks: usize;
        pub static kCFTypeDictionaryValueCallBacks: usize;
        pub fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        pub fn CFRelease(cf: *const c_void);
    }
}

pub fn host_permissions() -> HostPermissionStatus {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: Stateless C queries from CoreGraphics and ApplicationServices frameworks.
        let screen_recording = unsafe { mac_ffi::CGPreflightScreenCaptureAccess() };
        let accessibility = unsafe { mac_ffi::AXIsProcessTrusted() };
        HostPermissionStatus {
            screen_recording,
            accessibility,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        HostPermissionStatus {
            screen_recording: true,
            accessibility: true,
        }
    }
}

pub fn request_host_permission(kind: &str) -> Result<HostPermissionStatus> {
    #[cfg(target_os = "macos")]
    {
        let norm = kind.trim().to_ascii_lowercase();
        let settings_url = if norm.contains("access") || norm.contains("control") {
            unsafe {
                let keys = [mac_ffi::kAXTrustedCheckOptionPrompt];
                let values = [mac_ffi::kCFBooleanTrue];
                let opts = mac_ffi::CFDictionaryCreate(
                    std::ptr::null(),
                    keys.as_ptr(),
                    values.as_ptr(),
                    1,
                    (&raw const mac_ffi::kCFTypeDictionaryKeyCallBacks) as *const std::ffi::c_void,
                    (&raw const mac_ffi::kCFTypeDictionaryValueCallBacks)
                        as *const std::ffi::c_void,
                );
                if !opts.is_null() {
                    let _ = mac_ffi::AXIsProcessTrustedWithOptions(opts);
                    mac_ffi::CFRelease(opts);
                } else {
                    let _ = mac_ffi::AXIsProcessTrusted();
                }
            }
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        } else {
            unsafe {
                let _ = mac_ffi::CGRequestScreenCaptureAccess();
            }
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        };

        let _ = Command::new("open").arg(settings_url).spawn();
        Ok(host_permissions())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        Ok(host_permissions())
    }
}

pub fn list_local_displays() -> Vec<RemoteDisplayInfo> {
    #[cfg(target_os = "macos")]
    {
        let mut ids = [0u32; 16];
        let mut count = 0u32;
        // SAFETY: Writes into stack buffer up to 16 display IDs.
        let rc = unsafe { mac_ffi::CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        if rc != 0 || count == 0 {
            return vec![RemoteDisplayInfo {
                index: 1,
                display_id: 1,
                name: "Monitor 1 (Fő)".to_string(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                pixel_width: 1920,
                pixel_height: 1080,
                is_main: true,
            }];
        }

        let slice = &mut ids[..count.min(16) as usize];
        // Match `screencapture -D 1..=N` ordering: main display first, remaining in active order
        if let Some(main_pos) = slice.iter().position(|&id| unsafe { mac_ffi::CGDisplayIsMain(id) } != 0)
            && main_pos != 0
        {
            slice.swap(0, main_pos);
        }

        slice
            .iter()
            .enumerate()
            .map(|(i, &did)| {
                // SAFETY: Valid active display ID returned by CGGetActiveDisplayList.
                let bounds = unsafe { mac_ffi::CGDisplayBounds(did) };
                let pw = unsafe { mac_ffi::CGDisplayPixelsWide(did) } as u32;
                let ph = unsafe { mac_ffi::CGDisplayPixelsHigh(did) } as u32;
                let is_main = unsafe { mac_ffi::CGDisplayIsMain(did) } != 0;
                RemoteDisplayInfo {
                    index: (i + 1) as u32,
                    display_id: did,
                    name: if is_main {
                        format!("Monitor {} (Fő)", i + 1)
                    } else {
                        format!("Monitor {}", i + 1)
                    },
                    x: bounds.origin.x.round() as i32,
                    y: bounds.origin.y.round() as i32,
                    width: bounds.size.width.round().max(1.0) as u32,
                    height: bounds.size.height.round().max(1.0) as u32,
                    pixel_width: pw.max(1),
                    pixel_height: ph.max(1),
                    is_main,
                }
            })
            .collect()
    }
    #[cfg(target_os = "windows")]
    {
        use std::ffi::c_void;

        #[repr(C)]
        #[derive(Clone, Copy, Default)]
        struct Rect {
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
        }

        #[repr(C)]
        struct MonitorInfoExW {
            cb_size: u32,
            rc_monitor: Rect,
            rc_work: Rect,
            dw_flags: u32,
            sz_device: [u16; 32],
        }

        #[link(name = "user32")]
        unsafe extern "system" {
            fn EnumDisplayMonitors(
                hdc: *mut c_void,
                lprc_clip: *const Rect,
                lpfn_enum: unsafe extern "system" fn(
                    *mut c_void,
                    *mut c_void,
                    *mut Rect,
                    isize,
                ) -> i32,
                dw_data: isize,
            ) -> i32;
            fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfoExW) -> i32;
        }

        unsafe extern "system" fn enum_proc(
            hmon: *mut c_void,
            _hdc: *mut c_void,
            _rc: *mut Rect,
            data: isize,
        ) -> i32 {
            let list = unsafe { &mut *(data as *mut Vec<(Rect, bool)>) };
            let mut info = MonitorInfoExW {
                cb_size: std::mem::size_of::<MonitorInfoExW>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
                sz_device: [0u16; 32],
            };
            if unsafe { GetMonitorInfoW(hmon, &mut info) } != 0 {
                let is_main = (info.dw_flags & 1) != 0;
                list.push((info.rc_monitor, is_main));
            }
            1
        }

        let mut raw: Vec<(Rect, bool)> = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                enum_proc,
                (&raw mut raw) as isize,
            );
        }
        if raw.is_empty() {
            return vec![RemoteDisplayInfo {
                index: 1,
                display_id: 1,
                name: "Monitor 1 (Fő)".to_string(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                pixel_width: 1920,
                pixel_height: 1080,
                is_main: true,
            }];
        }
        if let Some(main_pos) = raw.iter().position(|(_, is_main)| *is_main)
            && main_pos != 0
        {
            raw.swap(0, main_pos);
        }
        return raw
            .into_iter()
            .enumerate()
            .map(|(i, (r, is_main))| {
                let w = (r.right - r.left).max(1) as u32;
                let h = (r.bottom - r.top).max(1) as u32;
                RemoteDisplayInfo {
                    index: (i + 1) as u32,
                    display_id: (i + 1) as u32,
                    name: if is_main {
                        format!("Monitor {} (Fő)", i + 1)
                    } else {
                        format!("Monitor {}", i + 1)
                    },
                    x: r.left,
                    y: r.top,
                    width: w,
                    height: h,
                    pixel_width: w,
                    pixel_height: h,
                    is_main,
                }
            })
            .collect();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![RemoteDisplayInfo {
            index: 1,
            display_id: 1,
            name: "Monitor 1 (Fő)".to_string(),
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            pixel_width: 1920,
            pixel_height: 1080,
            is_main: true,
        }]
    }
}

fn capture_path_for(display_index: u32) -> PathBuf {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "skillpass_cap_{}_d{}_{}_{}.jpg",
        std::process::id(),
        display_index,
        now_ms_local(),
        seq
    ))
}

#[cfg(target_os = "macos")]
fn scale_jpeg_in_place(tmp_path: &Path, max_width: u32) {
    if max_width == 0 {
        return;
    }
    let _ = Command::new("sips")
        .args([
            "-Z",
            &max_width.to_string(),
            "-s",
            "formatOptions",
            "68",
            &tmp_path.to_string_lossy(),
        ])
        .output();
}

pub fn active_display_count() -> u32 {
    #[cfg(target_os = "macos")]
    {
        let mut ids = [0u32; 16];
        let mut count = 0u32;
        // SAFETY: Writes up to 16 active display IDs into stack buffer.
        let rc = unsafe { mac_ffi::CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        if rc != 0 {
            return 0;
        }
        count
    }
    #[cfg(not(target_os = "macos"))]
    {
        list_local_displays().len() as u32
    }
}

pub fn any_display_asleep() -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut ids = [0u32; 16];
        let mut count = 0u32;
        let rc = unsafe { mac_ffi::CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        if rc != 0 || count == 0 {
            return false;
        }
        for &did in &ids[..count.min(16) as usize] {
            if unsafe { mac_ffi::CGDisplayIsAsleep(did) } != 0 {
                return true;
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

pub fn wake_local_display() -> Result<String> {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("caffeinate").args(["-u", "-t", "5"]).spawn();
        std::thread::sleep(std::time::Duration::from_millis(250));
        Ok("Display wake signal sent (caffeinate -u)".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok("ok".to_string())
    }
}

fn local_host_label() -> String {
    if let Ok(out) = Command::new("hostname").output() {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return s;
        }
    }
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "macOS host".to_string())
}

pub fn format_macos_capture_error(
    host_name: &str,
    idx: u32,
    perms: HostPermissionStatus,
    active_displays: u32,
    asleep: bool,
    is_app_bundle: bool,
    stderr: &str,
) -> String {
    let clean_err = stderr.trim();
    if !perms.screen_recording {
        let bundle_hint = if !is_app_bundle {
            " FIGYELEM: CLI/daemon bináris fut a /Applications/SkillPass Space.app helyett — az appot indítsd!"
        } else {
            ""
        };
        return format!(
            "A(z) {host_name} gépen nincs aktív macOS Képernyőfelvétel jogosultság (Monitor {idx}). Ha már engedélyezted a Rendszerbeállításokban, kapcsold KI → BE a SkillPass Space-t ezen a gépen ({host_name}), majd teljesen lépj ki (⌘Q) és indítsd újra!{bundle_hint}"
        );
    }
    if active_displays == 0 || asleep {
        let suffix = if clean_err.is_empty() {
            String::new()
        } else {
            format!(" [{clean_err}]")
        };
        return format!(
            "A(z) {host_name} gépen a Képernyőfelvétel OK, de a kijelző alszik, zárolva van, vagy nincs fizikai monitor csatlakoztatva (headless Mac). Nyomd meg az Ébresztés gombot vagy csatlakoztass monitort / HDMI dummy plugot!{suffix}"
        );
    }
    if !clean_err.is_empty() {
        return format!("Képernyőfelvétel hiba ezen: {host_name} (Monitor {idx}) — {clean_err}");
    }
    format!(
        "Képernyőfelvétel sikertelen ezen: {host_name} (Monitor {idx}). A jogosultság aktívnak látszik — zárd be (⌘Q) és indítsd újra a SkillPass Space-t a(z) {host_name} gépen."
    )
}

#[cfg(target_os = "macos")]
fn try_screencapture_to(tmp_path: &Path, args: &[&str]) -> (bool, String) {
    let _ = std::fs::remove_file(tmp_path);
    match Command::new("screencapture").args(args).output() {
        Ok(out) => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let ok = out.status.success()
                && tmp_path
                    .metadata()
                    .map(|m| m.is_file() && m.len() > 0)
                    .unwrap_or(false);
            (ok, err)
        }
        Err(e) => (false, e.to_string()),
    }
}

pub fn capture_display_jpeg(display_index: u32, max_width: u32) -> Result<(u32, u32, Vec<u8>)> {
    let idx = display_index.max(1);
    let displays = list_local_displays();
    let meta = displays
        .iter()
        .find(|d| d.index == idx)
        .or_else(|| displays.first())
        .cloned();
    let w = meta.as_ref().map(|d| d.width).unwrap_or(1920);
    let h = meta.as_ref().map(|d| d.height).unwrap_or(1080);

    #[cfg(target_os = "macos")]
    {
        let perms = host_permissions();
        let active_cnt = active_display_count();
        let asleep = any_display_asleep();
        if asleep || active_cnt == 0 {
            let _ = Command::new("caffeinate").args(["-u", "-t", "3"]).spawn();
            std::thread::sleep(std::time::Duration::from_millis(250));
        }

        let tmp_path = capture_path_for(idx);
        let tmp_str = tmp_path.to_string_lossy().into_owned();
        let d_arg = idx.to_string();

        let mut last_err = String::new();
        let (mut ok, e1) = try_screencapture_to(&tmp_path, &["-x", "-t", "jpg", "-C", "-D", &d_arg, &tmp_str]);
        if !e1.is_empty() {
            last_err = e1;
        }
        if !ok {
            let (ok2, e2) = try_screencapture_to(&tmp_path, &["-x", "-t", "jpg", "-D", &d_arg, &tmp_str]);
            ok = ok2;
            if !e2.is_empty() {
                last_err = e2;
            }
        }
        if !ok && idx == 1 {
            let (ok3, e3) = try_screencapture_to(&tmp_path, &["-x", "-t", "jpg", "-m", &tmp_str]);
            ok = ok3;
            if !e3.is_empty() {
                last_err = e3;
            }
        }
        if !ok {
            let _ = Command::new("caffeinate").args(["-u", "-t", "3"]).spawn();
            std::thread::sleep(std::time::Duration::from_millis(300));
            let (ok4, e4) = if idx == 1 {
                try_screencapture_to(&tmp_path, &["-x", "-t", "jpg", "-m", &tmp_str])
            } else {
                try_screencapture_to(&tmp_path, &["-x", "-t", "jpg", "-D", &d_arg, &tmp_str])
            };
            ok = ok4;
            if !e4.is_empty() {
                last_err = e4;
            }
        }
        if ok && tmp_path.is_file() {
            scale_jpeg_in_place(&tmp_path, max_width);
            let bytes = std::fs::read(&tmp_path)?;
            let _ = std::fs::remove_file(&tmp_path);
            if !bytes.is_empty() {
                return Ok((w, h, bytes));
            }
        }
        let _ = std::fs::remove_file(&tmp_path);
        let is_app_bundle = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
            .unwrap_or(false);
        let host_name = local_host_label();
        bail!(
            "{}",
            format_macos_capture_error(
                &host_name,
                idx,
                perms,
                active_display_count(),
                any_display_asleep(),
                is_app_bundle,
                &last_err,
            )
        );
    }

    #[cfg(target_os = "linux")]
    {
        let tmp_path = capture_path_for(idx);
        let ok = Command::new("scrot")
            .args(["-o", &tmp_path.to_string_lossy()])
            .output()
            .is_ok_and(|o| o.status.success())
            || Command::new("grim")
                .args(["-t", "jpeg", &tmp_path.to_string_lossy()])
                .output()
                .is_ok_and(|o| o.status.success());
        if ok && tmp_path.is_file() {
            let bytes = std::fs::read(&tmp_path)?;
            let _ = std::fs::remove_file(&tmp_path);
            return Ok((w, h, bytes));
        }
        let _ = std::fs::remove_file(&tmp_path);
        bail!("Képernyőfelvétel nem érhető el (scrot / grim hiányzik).");
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let x = meta.as_ref().map(|d| d.x).unwrap_or(0);
        let y = meta.as_ref().map(|d| d.y).unwrap_or(0);
        let tmp_path = capture_path_for(idx);
        let out_escaped = tmp_path.to_string_lossy().replace('\'', "''");
        let ps_script = format!(
            "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class DpiFix {{ [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); }}' -ErrorAction SilentlyContinue; \
             try {{ [DpiFix]::SetProcessDPIAware() | Out-Null }} catch {{}}; \
             Add-Type -AssemblyName System.Drawing; \
             $bmp = New-Object System.Drawing.Bitmap({w}, {h}); \
             $g = [System.Drawing.Graphics]::FromImage($bmp); \
             $g.CopyFromScreen({x}, {y}, 0, 0, $bmp.Size); \
             $g.Dispose(); \
             $target = $bmp; \
             if ({mw} -gt 0 -and $bmp.Width -gt {mw}) {{ \
               $nh = [Math]::Max(1, [int][Math]::Round($bmp.Height * ({mw} / $bmp.Width))); \
               $scaled = New-Object System.Drawing.Bitmap({mw}, $nh); \
               $sg = [System.Drawing.Graphics]::FromImage($scaled); \
               $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic; \
               $sg.DrawImage($bmp, 0, 0, {mw}, $nh); \
               $sg.Dispose(); \
               $bmp.Dispose(); \
               $target = $scaled; \
             }} \
             $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object {{ $_.MimeType -eq 'image/jpeg' }} | Select-Object -First 1; \
             $ep = New-Object System.Drawing.Imaging.EncoderParameters(1); \
             $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]70); \
             $target.Save('{out_escaped}', $codec, $ep); \
             $target.Dispose()",
            w = w,
            h = h,
            x = x,
            y = y,
            mw = max_width
        );

        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &ps_script]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let output = cmd.output()?;
        if output.status.success() && tmp_path.is_file() {
            let bytes = std::fs::read(&tmp_path)?;
            let _ = std::fs::remove_file(&tmp_path);
            if !bytes.is_empty() {
                return Ok((w, h, bytes));
            }
        }
        let _ = std::fs::remove_file(&tmp_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        bail!("Windows képernyőfelvétel hiba (Monitor {idx}): {stderr}");
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = max_width;
        bail!("Natív képernyőfelvétel nem támogatott ezen az operációs rendszeren.");
    }
}

pub fn capture_all_displays_parallel(
    max_width: u32,
) -> Vec<(RemoteDisplayInfo, Result<Vec<u8>, String>, u64)> {
    let displays = list_local_displays();
    std::thread::scope(|scope| {
        let handles: Vec<_> = displays
            .into_iter()
            .map(|d| {
                scope.spawn(move || {
                    let started = Instant::now();
                    let res = capture_display_jpeg(d.index, max_width)
                        .map(|(_, _, b)| b)
                        .map_err(|e| format!("{e:#}"));
                    let ms = started.elapsed().as_millis() as u64;
                    (d, res, ms)
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect()
    })
}

#[cfg(target_os = "macos")]
fn map_key_name_macos(key: &str) -> Option<u16> {
    match key.to_ascii_lowercase().as_str() {
        "return" | "enter" => Some(36),
        "tab" => Some(48),
        "space" | " " => Some(49),
        "backspace" | "delete" => Some(51),
        "escape" | "esc" => Some(53),
        "arrowleft" | "left" => Some(123),
        "arrowright" | "right" => Some(124),
        "arrowdown" | "down" => Some(125),
        "arrowup" | "up" => Some(126),
        "c" => Some(8),
        "v" => Some(9),
        "x" => Some(7),
        "a" => Some(0),
        "z" => Some(6),
        "s" => Some(1),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn compute_modifier_flags(mods: &[String]) -> u64 {
    let mut flags = 0u64;
    for m in mods {
        match m.to_ascii_lowercase().as_str() {
            "cmd" | "meta" | "command" => flags |= mac_ffi::K_CG_EVENT_FLAG_MASK_COMMAND,
            "ctrl" | "control" => flags |= mac_ffi::K_CG_EVENT_FLAG_MASK_CONTROL,
            "alt" | "option" => flags |= mac_ffi::K_CG_EVENT_FLAG_MASK_ALTERNATE,
            "shift" => flags |= mac_ffi::K_CG_EVENT_FLAG_MASK_SHIFT,
            _ => {}
        }
    }
    flags
}

pub fn send_local_input(ev: &RemoteInputEvent) -> RemoteInputResult {
    #[cfg(target_os = "macos")]
    {
        if !host_permissions().accessibility {
            return RemoteInputResult {
                ok: false,
                needs_accessibility: true,
                detail: "macOS Kisegítő lehetőségek (Accessibility) jogosultság szükséges a távoli egér/billentyűzet vezérléshez.".to_string(),
            };
        }
        let displays = list_local_displays();
        let target = displays
            .iter()
            .find(|d| d.index == ev.display_index.max(1))
            .or_else(|| displays.first())
            .cloned()
            .unwrap_or(RemoteDisplayInfo {
                index: 1,
                display_id: 1,
                name: "Monitor 1".to_string(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                pixel_width: 1920,
                pixel_height: 1080,
                is_main: true,
            });
        let pt = mac_ffi::CGPoint {
            x: target.x as f64 + (ev.x_pct.clamp(0.0, 100.0) / 100.0) * target.width as f64,
            y: target.y as f64 + (ev.y_pct.clamp(0.0, 100.0) / 100.0) * target.height as f64,
        };

        let warp_and_move = |p: mac_ffi::CGPoint| unsafe {
            let _ = mac_ffi::CGWarpMouseCursorPosition(p);
            let mv = mac_ffi::CGEventCreateMouseEvent(
                std::ptr::null_mut(),
                mac_ffi::K_CG_EVENT_MOUSE_MOVED,
                p,
                mac_ffi::K_CG_MOUSE_BUTTON_LEFT,
            );
            if !mv.is_null() {
                mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, mv);
                mac_ffi::CFRelease(mv);
            }
        };

        unsafe {
            match ev.action.as_str() {
                "move" => {
                    warp_and_move(pt);
                    return RemoteInputResult {
                        ok: true,
                        needs_accessibility: false,
                        detail: format!("Move ({:.1}%, {:.1}%) @ M{}", ev.x_pct, ev.y_pct, target.index),
                    };
                }
                "click" | "dblclick" => {
                    let clicks = if ev.action == "dblclick" { 2 } else { 1 };
                    warp_and_move(pt);
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    for c in 1..=clicks {
                        let down = mac_ffi::CGEventCreateMouseEvent(
                            std::ptr::null_mut(),
                            mac_ffi::K_CG_EVENT_LEFT_MOUSE_DOWN,
                            pt,
                            mac_ffi::K_CG_MOUSE_BUTTON_LEFT,
                        );
                        let up = mac_ffi::CGEventCreateMouseEvent(
                            std::ptr::null_mut(),
                            mac_ffi::K_CG_EVENT_LEFT_MOUSE_UP,
                            pt,
                            mac_ffi::K_CG_MOUSE_BUTTON_LEFT,
                        );
                        if !down.is_null() {
                            mac_ffi::CGEventSetIntegerValueField(
                                down,
                                mac_ffi::K_CG_EVENT_FIELD_MOUSE_CLICK_STATE,
                                c,
                            );
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, down);
                            mac_ffi::CFRelease(down);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(15));
                        if !up.is_null() {
                            mac_ffi::CGEventSetIntegerValueField(
                                up,
                                mac_ffi::K_CG_EVENT_FIELD_MOUSE_CLICK_STATE,
                                c,
                            );
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, up);
                            mac_ffi::CFRelease(up);
                        }
                        if c < clicks {
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                    }
                    return RemoteInputResult {
                        ok: true,
                        needs_accessibility: false,
                        detail: format!("{} ({:.1}%, {:.1}%) @ M{}", ev.action, ev.x_pct, ev.y_pct, target.index),
                    };
                }
                "rightclick" => {
                    warp_and_move(pt);
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    let down = mac_ffi::CGEventCreateMouseEvent(
                        std::ptr::null_mut(),
                        mac_ffi::K_CG_EVENT_RIGHT_MOUSE_DOWN,
                        pt,
                        mac_ffi::K_CG_MOUSE_BUTTON_RIGHT,
                    );
                    let up = mac_ffi::CGEventCreateMouseEvent(
                        std::ptr::null_mut(),
                        mac_ffi::K_CG_EVENT_RIGHT_MOUSE_UP,
                        pt,
                        mac_ffi::K_CG_MOUSE_BUTTON_RIGHT,
                    );
                    if !down.is_null() {
                        mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, down);
                        mac_ffi::CFRelease(down);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(15));
                    if !up.is_null() {
                        mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, up);
                        mac_ffi::CFRelease(up);
                    }
                    return RemoteInputResult {
                        ok: true,
                        needs_accessibility: false,
                        detail: format!("Jobb kattintás @ M{}", target.index),
                    };
                }
                "scroll" => {
                    warp_and_move(pt);
                    let sc = mac_ffi::CGEventCreateScrollWheelEvent(
                        std::ptr::null_mut(),
                        mac_ffi::K_CG_SCROLL_EVENT_UNIT_PIXEL,
                        1,
                        ev.delta_y,
                    );
                    if !sc.is_null() {
                        mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, sc);
                        mac_ffi::CFRelease(sc);
                    }
                    return RemoteInputResult {
                        ok: true,
                        needs_accessibility: false,
                        detail: "Görgetés elküldve".to_string(),
                    };
                }
                "text" if !ev.text.is_empty() => {
                    let utf16: Vec<u16> = ev.text.encode_utf16().collect();
                    for chunk in utf16.chunks(16) {
                        let down = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), 0, true);
                        let up = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), 0, false);
                        if !down.is_null() {
                            mac_ffi::CGEventKeyboardSetUnicodeString(down, chunk.len(), chunk.as_ptr());
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, down);
                            mac_ffi::CFRelease(down);
                        }
                        if !up.is_null() {
                            mac_ffi::CGEventKeyboardSetUnicodeString(up, chunk.len(), chunk.as_ptr());
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, up);
                            mac_ffi::CFRelease(up);
                        }
                    }
                    return RemoteInputResult {
                        ok: true,
                        needs_accessibility: false,
                        detail: "Szöveg elküldve".to_string(),
                    };
                }
                "key" if !ev.key.is_empty() => {
                    let flags = compute_modifier_flags(&ev.modifiers);
                    if let Some(vk) = map_key_name_macos(&ev.key) {
                        let down = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), vk, true);
                        let up = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), vk, false);
                        if !down.is_null() {
                            if flags != 0 {
                                mac_ffi::CGEventSetFlags(down, flags);
                            }
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, down);
                            mac_ffi::CFRelease(down);
                        }
                        if !up.is_null() {
                            if flags != 0 {
                                mac_ffi::CGEventSetFlags(up, flags);
                            }
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, up);
                            mac_ffi::CFRelease(up);
                        }
                        return RemoteInputResult {
                            ok: true,
                            needs_accessibility: false,
                            detail: format!("Billentyű: {}", ev.key),
                        };
                    } else if ev.key.chars().count() == 1 {
                        let utf16: Vec<u16> = ev.key.encode_utf16().collect();
                        let down = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), 0, true);
                        let up = mac_ffi::CGEventCreateKeyboardEvent(std::ptr::null_mut(), 0, false);
                        if !down.is_null() {
                            mac_ffi::CGEventKeyboardSetUnicodeString(down, utf16.len(), utf16.as_ptr());
                            if flags != 0 {
                                mac_ffi::CGEventSetFlags(down, flags);
                            }
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, down);
                            mac_ffi::CFRelease(down);
                        }
                        if !up.is_null() {
                            mac_ffi::CGEventKeyboardSetUnicodeString(up, utf16.len(), utf16.as_ptr());
                            if flags != 0 {
                                mac_ffi::CGEventSetFlags(up, flags);
                            }
                            mac_ffi::CGEventPost(mac_ffi::K_CG_HID_EVENT_TAP, up);
                            mac_ffi::CFRelease(up);
                        }
                        return RemoteInputResult {
                            ok: true,
                            needs_accessibility: false,
                            detail: format!("Karakter: {}", ev.key),
                        };
                    }
                }
                _ => {}
            }
        }
        RemoteInputResult {
            ok: false,
            needs_accessibility: false,
            detail: format!("Ismeretlen vagy üres bevitel: {}", ev.action),
        }
    }

    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        #[derive(Clone, Copy)]
        struct KeybdInput {
            w_vk: u16,
            w_scan: u16,
            dw_flags: u32,
            time: u32,
            dw_extra_info: usize,
        }

        #[allow(dead_code)]
        #[repr(C)]
        #[derive(Clone, Copy)]
        struct MouseInputPadding {
            dx: i32,
            dy: i32,
            mouse_data: u32,
            dw_flags: u32,
            time: u32,
            dw_extra_info: usize,
        }

        #[allow(dead_code)]
        #[repr(C)]
        union InputUnion {
            mi: MouseInputPadding,
            ki: KeybdInput,
        }

        #[repr(C)]
        struct Input {
            r#type: u32,
            u: InputUnion,
        }

        const INPUT_KEYBOARD: u32 = 1;
        const KEYEVENTF_KEYUP: u32 = 0x0002;
        const KEYEVENTF_UNICODE: u32 = 0x0004;
        const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
        const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
        const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
        const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
        const MOUSEEVENTF_WHEEL: u32 = 0x0800;

        #[link(name = "user32")]
        unsafe extern "system" {
            fn SetCursorPos(x: i32, y: i32) -> i32;
            fn mouse_event(dw_flags: u32, dx: i32, dy: i32, dw_data: u32, dw_extra_info: usize);
            fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
        }

        fn map_win_vk(key: &str) -> Option<u16> {
            match key.to_ascii_lowercase().as_str() {
                "return" | "enter" => Some(0x0D),
                "tab" => Some(0x09),
                "space" | " " => Some(0x20),
                "backspace" => Some(0x08),
                "delete" => Some(0x2E),
                "escape" | "esc" => Some(0x1B),
                "arrowleft" | "left" => Some(0x25),
                "arrowup" | "up" => Some(0x26),
                "arrowright" | "right" => Some(0x27),
                "arrowdown" | "down" => Some(0x28),
                "c" => Some(0x43),
                "v" => Some(0x56),
                "x" => Some(0x58),
                "a" => Some(0x41),
                "z" => Some(0x5A),
                "s" => Some(0x53),
                _ => None,
            }
        }

        fn send_vk(vk: u16, up: bool) {
            let inp = Input {
                r#type: INPUT_KEYBOARD,
                u: InputUnion {
                    ki: KeybdInput {
                        w_vk: vk,
                        w_scan: 0,
                        dw_flags: if up { KEYEVENTF_KEYUP } else { 0 },
                        time: 0,
                        dw_extra_info: 0,
                    },
                },
            };
            unsafe {
                SendInput(1, &inp, std::mem::size_of::<Input>() as i32);
            }
        }

        let displays = list_local_displays();
        let target = displays
            .iter()
            .find(|d| d.index == ev.display_index.max(1))
            .or_else(|| displays.first())
            .cloned()
            .unwrap_or(RemoteDisplayInfo {
                index: 1,
                display_id: 1,
                name: "Monitor 1".to_string(),
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
                pixel_width: 1920,
                pixel_height: 1080,
                is_main: true,
            });
        let px = target.x + ((ev.x_pct.clamp(0.0, 100.0) / 100.0) * target.width as f64) as i32;
        let py = target.y + ((ev.y_pct.clamp(0.0, 100.0) / 100.0) * target.height as f64) as i32;

        match ev.action.as_str() {
            "move" => {
                unsafe { SetCursorPos(px, py) };
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: "Move ok".to_string(),
                };
            }
            "click" | "dblclick" => {
                let count = if ev.action == "dblclick" { 2 } else { 1 };
                unsafe {
                    SetCursorPos(px, py);
                    for _ in 0..count {
                        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                    }
                }
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: format!("{} ({:.1}%, {:.1}%) @ M{}", ev.action, ev.x_pct, ev.y_pct, target.index),
                };
            }
            "rightclick" => {
                unsafe {
                    SetCursorPos(px, py);
                    mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0);
                    mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0);
                }
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: format!("Jobb kattintás @ M{}", target.index),
                };
            }
            "scroll" => {
                unsafe {
                    SetCursorPos(px, py);
                    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, (ev.delta_y * 30) as u32, 0);
                }
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: "Görgetés elküldve".to_string(),
                };
            }
            "text" if !ev.text.is_empty() => {
                for ch in ev.text.encode_utf16() {
                    let down = Input {
                        r#type: INPUT_KEYBOARD,
                        u: InputUnion {
                            ki: KeybdInput {
                                w_vk: 0,
                                w_scan: ch,
                                dw_flags: KEYEVENTF_UNICODE,
                                time: 0,
                                dw_extra_info: 0,
                            },
                        },
                    };
                    let up = Input {
                        r#type: INPUT_KEYBOARD,
                        u: InputUnion {
                            ki: KeybdInput {
                                w_vk: 0,
                                w_scan: ch,
                                dw_flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                                time: 0,
                                dw_extra_info: 0,
                            },
                        },
                    };
                    unsafe {
                        SendInput(1, &down, std::mem::size_of::<Input>() as i32);
                        SendInput(1, &up, std::mem::size_of::<Input>() as i32);
                    }
                }
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: "Szöveg elküldve".to_string(),
                };
            }
            "key" if !ev.key.is_empty() => {
                let mut mod_vks = Vec::new();
                for m in &ev.modifiers {
                    match m.to_ascii_lowercase().as_str() {
                        "ctrl" | "control" | "cmd" | "meta" | "command" => mod_vks.push(0x11),
                        "alt" | "option" => mod_vks.push(0x12),
                        "shift" => mod_vks.push(0x10),
                        _ => {}
                    }
                }
                for &vk in &mod_vks {
                    send_vk(vk, false);
                }
                if let Some(vk) = map_win_vk(&ev.key) {
                    send_vk(vk, false);
                    send_vk(vk, true);
                }
                for &vk in mod_vks.iter().rev() {
                    send_vk(vk, true);
                }
                return RemoteInputResult {
                    ok: true,
                    needs_accessibility: false,
                    detail: format!("Billentyű: {}", ev.key),
                };
            }
            _ => {}
        }
        return RemoteInputResult {
            ok: false,
            needs_accessibility: false,
            detail: format!("Ismeretlen vagy üres bevitel: {}", ev.action),
        };
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        RemoteInputResult {
            ok: true,
            needs_accessibility: false,
            detail: format!(
                "Bevitel továbbítva ({}, {:.1}%, {:.1}%)",
                ev.action, ev.x_pct, ev.y_pct
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_capture_error_reports_missing_permission_and_cli_warning() {
        let msg = format_macos_capture_error(
            "Kerek-Mac-Studio",
            1,
            HostPermissionStatus {
                screen_recording: false,
                accessibility: true,
            },
            1,
            false,
            false,
            "could not create image from display",
        );
        assert!(msg.contains("Kerek-Mac-Studio"));
        assert!(msg.contains("KI → BE"));
        assert!(msg.contains("CLI/daemon"));
    }

    #[test]
    fn macos_capture_error_reports_headless_or_asleep_display() {
        let msg = format_macos_capture_error(
            "Kerek-Mac-Studio",
            1,
            HostPermissionStatus {
                screen_recording: true,
                accessibility: true,
            },
            0,
            true,
            true,
            "no display",
        );
        assert!(msg.contains("Képernyőfelvétel OK"));
        assert!(msg.contains("HDMI dummy"));
        assert!(msg.contains("no display"));
    }

    #[test]
    fn macos_capture_error_passes_through_stderr() {
        let msg = format_macos_capture_error(
            "Kerek-Mac-Studio",
            2,
            HostPermissionStatus {
                screen_recording: true,
                accessibility: true,
            },
            2,
            false,
            true,
            "invalid display 2",
        );
        assert!(msg.contains("Monitor 2"));
        assert!(msg.contains("invalid display 2"));
    }
}
