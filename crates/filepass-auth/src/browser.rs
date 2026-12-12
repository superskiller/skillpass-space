#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::process::Command;

use anyhow::{Result, bail};
use url::Url;

/// Launches URLs in the OS default browser (never inside an embedded WebView).
pub trait BrowserOpener: Send + Sync {
    fn open(&self, url: &str) -> Result<()>;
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
}
