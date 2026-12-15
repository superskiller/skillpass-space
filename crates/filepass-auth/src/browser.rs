#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::process::Command;

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DetectedBrowserDto {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub is_default: bool,
}

#[cfg(target_os = "windows")]
fn probe_windows_browser_exe(id: &str) -> Option<std::path::PathBuf> {
    let pf = std::env::var_os("ProgramFiles").map(std::path::PathBuf::from);
    let pf86 = std::env::var_os("ProgramFiles(x86)").map(std::path::PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
    let rels: &[&str] = match id {
        "edge" => &[r"Microsoft\Edge\Application\msedge.exe"],
        "chrome" => &[r"Google\Chrome\Application\chrome.exe"],
        "firefox" => &[r"Mozilla Firefox\firefox.exe"],
        "brave" => &[r"BraveSoftware\Brave-Browser\Application\brave.exe"],
        "opera" => &[r"Programs\Opera\opera.exe", r"Opera\opera.exe"],
        "vivaldi" => &[r"Vivaldi\Application\vivaldi.exe"],
        _ => &[],
    };
    for base in [pf, pf86, local].into_iter().flatten() {
        for rel in rels {
            let p = base.join(rel);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn probe_macos_browser_app(id: &str) -> Option<(&'static str, std::path::PathBuf)> {
    let app_name = match id {
        "safari" => "Safari",
        "chrome" => "Google Chrome",
        "edge" => "Microsoft Edge",
        "firefox" => "Firefox",
        "brave" => "Brave Browser",
        "arc" => "Arc",
        "vivaldi" => "Vivaldi",
        _ => return None,
    };
    let sys_app = std::path::PathBuf::from(format!("/Applications/{app_name}.app"));
    if sys_app.exists() {
        return Some((app_name, sys_app));
    }
    if let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
        let user_app = home.join("Applications").join(format!("{app_name}.app"));
        if user_app.exists() {
            return Some((app_name, user_app));
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn probe_linux_browser_bin(id: &str) -> Option<&'static str> {
    let candidates: &[&str] = match id {
        "chrome" => &["google-chrome", "google-chrome-stable"],
        "chromium" => &["chromium", "chromium-browser"],
        "firefox" => &["firefox"],
        "brave" => &["brave-browser", "brave"],
        "edge" => &["microsoft-edge", "microsoft-edge-stable"],
        _ => &[],
    };
    let path_var = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path_var) {
        for bin in candidates {
            if dir.join(bin).is_file() {
                return Some(*bin);
            }
        }
    }
    None
}

pub fn detect_installed_browsers() -> Vec<DetectedBrowserDto> {
    let mut out = vec![DetectedBrowserDto {
        id: "default".to_string(),
        name: "System Default".to_string(),
        available: true,
        is_default: true,
    }];

    #[cfg(target_os = "windows")]
    {
        for (id, name) in [
            ("edge", "Microsoft Edge"),
            ("chrome", "Google Chrome"),
            ("firefox", "Mozilla Firefox"),
            ("brave", "Brave"),
            ("opera", "Opera"),
            ("vivaldi", "Vivaldi"),
        ] {
            if probe_windows_browser_exe(id).is_some() {
                out.push(DetectedBrowserDto {
                    id: id.to_string(),
                    name: name.to_string(),
                    available: true,
                    is_default: false,
                });
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for (id, name) in [
            ("safari", "Safari"),
            ("chrome", "Google Chrome"),
            ("edge", "Microsoft Edge"),
            ("firefox", "Firefox"),
            ("brave", "Brave Browser"),
            ("arc", "Arc"),
            ("vivaldi", "Vivaldi"),
        ] {
            if probe_macos_browser_app(id).is_some() {
                out.push(DetectedBrowserDto {
                    id: id.to_string(),
                    name: name.to_string(),
                    available: true,
                    is_default: false,
                });
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        for (id, name) in [
            ("chrome", "Google Chrome"),
            ("chromium", "Chromium"),
            ("firefox", "Firefox"),
            ("brave", "Brave"),
            ("edge", "Microsoft Edge"),
        ] {
            if probe_linux_browser_bin(id).is_some() {
                out.push(DetectedBrowserDto {
                    id: id.to_string(),
                    name: name.to_string(),
                    available: true,
                    is_default: false,
                });
            }
        }
    }

    out.push(DetectedBrowserDto {
        id: "copy_only".to_string(),
        name: "Copy Link Only (Manual)".to_string(),
        available: true,
        is_default: false,
    });
    out
}

/// Launches URLs in the OS default browser (never inside an embedded WebView).
pub trait BrowserOpener: Send + Sync {
    fn open(&self, url: &str) -> Result<()>;

    fn open_with_browser(&self, url: &str, browser_id: Option<&str>) -> Result<()> {
        let _ = browser_id;
        self.open(url)
    }
}

pub struct SystemBrowserOpener;

pub fn validate_browser_url(raw: &str) -> Result<Url> {
    let parsed = Url::parse(raw)?;
    match parsed.scheme() {
        "https" => Ok(parsed),
        "http" => {
            let host = parsed.host_str().unwrap_or_default();
            if host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]" {
                Ok(parsed)
            } else {
                bail!("Refusing to open non-loopback HTTP auth URL in system browser: {host}");
            }
        }
        other => bail!("Unsupported browser URL scheme: {other}"),
    }
}

impl BrowserOpener for SystemBrowserOpener {
    fn open(&self, url: &str) -> Result<()> {
        let parsed = validate_browser_url(url)?;
        let safe_url = parsed.as_str();

        #[cfg(target_os = "macos")]
        {
            Command::new("open").arg(safe_url).spawn()?;
            Ok(())
        }

        #[cfg(target_os = "windows")]
        {
            use std::ffi::c_void;
            use std::ptr;

            #[link(name = "shell32")]
            unsafe extern "system" {
                fn ShellExecuteW(
                    hwnd: *mut c_void,
                    lp_operation: *const u16,
                    lp_file: *const u16,
                    lp_parameters: *const u16,
                    lp_directory: *const u16,
                    n_show_cmd: i32,
                ) -> isize;
            }

            let op: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
            let target: Vec<u16> = safe_url.encode_utf16().chain(std::iter::once(0)).collect();
            // SAFETY: Valid Win32 ShellExecuteW invocation with NUL-terminated UTF-16 URL.
            let rc = unsafe {
                ShellExecuteW(
                    ptr::null_mut(),
                    op.as_ptr(),
                    target.as_ptr(),
                    ptr::null(),
                    ptr::null(),
                    1, // SW_SHOWNORMAL
                )
            };
            if rc <= 32 {
                bail!("ShellExecuteW failed to launch system browser (code {rc})");
            }
            return Ok(());
        }

        #[cfg(target_os = "linux")]
        {
            Command::new("xdg-open").arg(safe_url).spawn()?;
            return Ok(());
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            let _ = safe_url;
            bail!("System browser launch is not supported on this platform");
        }
    }

    fn open_with_browser(&self, url: &str, browser_id: Option<&str>) -> Result<()> {
        let parsed = validate_browser_url(url)?;
        let safe_url = parsed.as_str();
        let bid = browser_id.unwrap_or("default").trim();
        if bid == "copy_only" {
            return Ok(());
        }
        if bid.is_empty() || bid == "default" {
            return self.open(safe_url);
        }

        #[cfg(target_os = "windows")]
        if let Some(exe) = probe_windows_browser_exe(bid) {
            if Command::new(exe).arg(safe_url).spawn().is_ok() {
                return Ok(());
            }
        }

        #[cfg(target_os = "macos")]
        if let Some((app_name, _)) = probe_macos_browser_app(bid) {
            if Command::new("open").args(["-a", app_name, safe_url]).spawn().is_ok() {
                return Ok(());
            }
        }

        #[cfg(target_os = "linux")]
        if let Some(bin) = probe_linux_browser_bin(bid) {
            if Command::new(bin).arg(safe_url).spawn().is_ok() {
                return Ok(());
            }
        }

        self.open(safe_url)
    }
}
