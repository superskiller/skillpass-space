//! Security & resource limits for MDPass (ArchiveLimits, PdfLimits, SSRF guard).

use std::io::Read;
use std::net::{IpAddr, ToSocketAddrs};
use std::path::Path;

use anyhow::{Context, Result, bail};
use thiserror::Error;
use url::Url;
use zip::ZipArchive;

#[derive(Debug, Error)]
pub enum LimitError {
    #[error("Archive limit exceeded: {0}")]
    Archive(String),
    #[error("PDF limit exceeded: {0}")]
    Pdf(String),
    #[error("SSRF policy blocked URL: {0}")]
    Ssrf(String),
    #[error("Unsafe archive path: {0}")]
    UnsafePath(String),
}

/// Finite bounds for ZIP / OOXML / ODF / EPUB reads within a single conversion.
#[derive(Debug, Clone)]
pub struct ArchiveLimits {
    pub max_member_bytes: u64,
    pub max_total_bytes: u64,
    pub max_entries: usize,
    pub max_depth: usize,
    pub max_compression_ratio: f64,
    pub ratio_grace_bytes: u64,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_member_bytes: 32 * 1024 * 1024,
            max_total_bytes: 128 * 1024 * 1024,
            max_entries: 10_000,
            max_depth: 16,
            max_compression_ratio: 100.0,
            ratio_grace_bytes: 1024 * 1024,
        }
    }
}

/// Mutable budget shared across nested archive conversions.
#[derive(Debug, Clone)]
pub struct ArchiveBudget {
    pub limits: ArchiveLimits,
    pub bytes_read: u64,
    pub entries: usize,
    pub depth: usize,
}

impl ArchiveBudget {
    pub fn new(limits: ArchiveLimits) -> Self {
        Self {
            limits,
            bytes_read: 0,
            entries: 0,
            depth: 0,
        }
    }

    pub fn enter_depth(&mut self) -> Result<()> {
        if self.depth >= self.limits.max_depth {
            return Err(LimitError::Archive(format!(
                "max nesting depth {} exceeded",
                self.limits.max_depth
            ))
            .into());
        }
        self.depth += 1;
        Ok(())
    }

    pub fn leave_depth(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    pub fn count_entry(&mut self) -> Result<()> {
        if self.entries >= self.limits.max_entries {
            return Err(LimitError::Archive(format!(
                "max archive entry count {} exceeded",
                self.limits.max_entries
            ))
            .into());
        }
        self.entries += 1;
        Ok(())
    }

    pub fn check_ratio(&self, compressed: u64, uncompressed: u64, name: &str) -> Result<()> {
        if uncompressed > self.limits.max_member_bytes {
            return Err(LimitError::Archive(format!(
                "member '{name}' uncompressed size {uncompressed} exceeds limit {}",
                self.limits.max_member_bytes
            ))
            .into());
        }
        if uncompressed > self.limits.ratio_grace_bytes {
            let denom = compressed.max(1) as f64;
            let ratio = uncompressed as f64 / denom;
            if ratio > self.limits.max_compression_ratio {
                return Err(LimitError::Archive(format!(
                    "member '{name}' compression ratio {ratio:.1}x exceeds limit {:.1}x",
                    self.limits.max_compression_ratio
                ))
                .into());
            }
        }
        Ok(())
    }

    pub fn reserve_bytes(&mut self, amount: u64, name: &str) -> Result<()> {
        if amount > self.limits.max_member_bytes {
            return Err(LimitError::Archive(format!(
                "member '{name}' exceeds max member bytes {}",
                self.limits.max_member_bytes
            ))
            .into());
        }
        let next = self.bytes_read.saturating_add(amount);
        if next > self.limits.max_total_bytes {
            return Err(LimitError::Archive(format!(
                "total extracted bytes {next} exceeds limit {}",
                self.limits.max_total_bytes
            ))
            .into());
        }
        self.bytes_read = next;
        Ok(())
    }
}

/// Rejects path traversal (`..`), absolute paths, drive prefixes, and NUL bytes inside archives.
pub fn validate_archive_entry_path(name: &str) -> Result<()> {
    if name.contains('\0') {
        return Err(LimitError::UnsafePath(format!("NUL byte in entry name: {name}")).into());
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return Err(LimitError::UnsafePath(format!("absolute path in archive: {name}")).into());
    }
    if name.len() >= 2 && name.as_bytes()[0].is_ascii_alphabetic() && name.as_bytes()[1] == b':' {
        return Err(LimitError::UnsafePath(format!("drive prefix in archive: {name}")).into());
    }
    for seg in name.split(['/', '\\']) {
        if seg == ".." {
            return Err(LimitError::UnsafePath(format!("parent traversal in archive: {name}")).into());
        }
    }
    if Path::new(name).is_absolute() {
        return Err(LimitError::UnsafePath(format!("absolute path in archive: {name}")).into());
    }
    Ok(())
}

/// Reads a ZIP entry safely while enforcing entry path safety, compression ratio, member size, and total budget.
pub fn read_zip_entry_bounded<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
    budget: &mut ArchiveBudget,
) -> Result<Vec<u8>> {
    validate_archive_entry_path(name)?;
    budget.count_entry()?;
    let entry = archive
        .by_name(name)
        .with_context(|| format!("missing archive entry '{name}'"))?;
    let compressed = entry.compressed_size();
    let declared = entry.size();
    budget.check_ratio(compressed, declared, name)?;

    let hard_cap = budget
        .limits
        .max_member_bytes
        .min(budget.limits.max_total_bytes.saturating_sub(budget.bytes_read));
    let mut out = Vec::new();
    let mut limited = entry.take(hard_cap.saturating_add(1));
    limited
        .read_to_end(&mut out)
        .with_context(|| format!("failed reading archive entry '{name}'"))?;
    let actual = out.len() as u64;
    if actual > hard_cap {
        return Err(LimitError::Archive(format!(
            "member '{name}' exceeded hard read cap {hard_cap}"
        ))
        .into());
    }
    budget.check_ratio(compressed, actual, name)?;
    budget.reserve_bytes(actual, name)?;
    Ok(out)
}

/// Reads a ZIP entry by index safely with the same budget and path checks.
pub fn read_zip_index_bounded<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    index: usize,
    budget: &mut ArchiveBudget,
) -> Result<(String, Vec<u8>, bool)> {
    budget.count_entry()?;
    let entry = archive
        .by_index(index)
        .with_context(|| format!("missing archive index {index}"))?;
    let name = entry.name().to_string();
    validate_archive_entry_path(&name)?;
    if entry.is_dir() {
        return Ok((name, Vec::new(), true));
    }
    let compressed = entry.compressed_size();
    let declared = entry.size();
    budget.check_ratio(compressed, declared, &name)?;

    let hard_cap = budget
        .limits
        .max_member_bytes
        .min(budget.limits.max_total_bytes.saturating_sub(budget.bytes_read));
    let mut out = Vec::new();
    let mut limited = entry.take(hard_cap.saturating_add(1));
    limited
        .read_to_end(&mut out)
        .with_context(|| format!("failed reading archive entry '{name}'"))?;
    let actual = out.len() as u64;
    if actual > hard_cap {
        return Err(LimitError::Archive(format!(
            "member '{name}' exceeded hard read cap {hard_cap}"
        ))
        .into());
    }
    budget.check_ratio(compressed, actual, &name)?;
    budget.reserve_bytes(actual, &name)?;
    Ok((name, out, false))
}

/// Finite bounds for PDF extraction.
#[derive(Debug, Clone)]
pub struct PdfLimits {
    pub max_input_bytes: usize,
    pub max_chars_per_page: usize,
    pub max_total_chars: usize,
    pub max_output_chars: usize,
}

impl Default for PdfLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: 128 * 1024 * 1024,
            max_chars_per_page: 100_000,
            max_total_chars: 2_000_000,
            max_output_chars: 10_000_000,
        }
    }
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                // CGNAT 100.64.0.0/10
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                // Documentation / benchmarking
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(mapped));
            }
            let segs = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique Local Address fc00::/7
                || (segs[0] & 0xfe00) == 0xfc00
                // Link-local fe80::/10
                || (segs[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Validates that a URL is safe against SSRF before any network fetch.
pub fn validate_url_ssrf(raw_url: &str) -> Result<Url> {
    let url = Url::parse(raw_url.trim())
        .with_context(|| format!("invalid URL: {raw_url}"))?;
    match url.scheme() {
        "http" | "https" => {}
        other => {
            return Err(LimitError::Ssrf(format!(
                "unsupported URL scheme '{other}'; only http/https allowed"
            ))
            .into());
        }
    }
    let host = url
        .host_str()
        .ok_or_else(|| LimitError::Ssrf("URL missing host".into()))?;
    let host_low = host.trim_end_matches('.').to_ascii_lowercase();
    if host_low == "localhost"
        || host_low.ends_with(".localhost")
        || host_low.ends_with(".local")
        || host_low.ends_with(".internal")
        || host_low == "metadata.google.internal"
    {
        return Err(LimitError::Ssrf(format!("blocked host '{host}'")).into());
    }

    // Literal IP check (without relying on DNS).
    let stripped = host_low.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = stripped.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(LimitError::Ssrf(format!("blocked IP literal '{ip}'")).into());
        }
        return Ok(url);
    }

    let port = url.port_or_known_default().unwrap_or(80);
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| LimitError::Ssrf(format!("DNS resolution failed for '{host}': {e}")))?;
    let mut resolved_any = false;
    for sa in addrs {
        resolved_any = true;
        if is_blocked_ip(sa.ip()) {
            return Err(LimitError::Ssrf(format!(
                "host '{host}' resolved to blocked IP '{}'",
                sa.ip()
            ))
            .into());
        }
    }
    if !resolved_any {
        return Err(LimitError::Ssrf(format!("host '{host}' did not resolve to any address")).into());
    }
    Ok(url)
}

/// Checks if a URL points strictly to loopback (used for explicit local Ollama endpoints).
pub fn is_loopback_http_url(raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    let stripped = h.trim_start_matches('[').trim_end_matches(']');
    h == "localhost"
        || stripped
            .parse::<IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

/// Ensure the ring CryptoProvider is installed once for rustls-no-provider reqwest usage.
pub fn ensure_rustls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// Builds a blocking HTTP client with redirect SSRF safety disabled for untrusted targets.
pub fn build_http_client(timeout_secs: u64, allow_redirects: bool) -> Result<reqwest::blocking::Client> {
    ensure_rustls_provider();
    let mut builder = reqwest::blocking::Client::builder()
        .user_agent("MDPass/1.0 (Pure-Rust Document Converter)")
        .timeout(std::time::Duration::from_secs(timeout_secs));
    if !allow_redirects {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    } else {
        builder = builder.redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.stop();
            }
            if validate_url_ssrf(attempt.url().as_str()).is_ok() {
                attempt.follow()
            } else {
                attempt.error(LimitError::Ssrf("redirect target blocked by SSRF policy".into()))
            }
        }));
    }
    Ok(builder.build()?)
}

pub fn truncate_chars(s: &str, max_chars: usize) -> (String, bool) {
    if max_chars == 0 {
        return (String::new(), !s.is_empty());
    }
    let mut iter = s.char_indices();
    if let Some((byte_idx, _)) = iter.nth(max_chars) {
        (s[..byte_idx].to_string(), true)
    } else {
        (s.to_string(), false)
    }
}

pub fn bail_if_output_too_large(len_chars: usize, max_chars: usize) -> Result<()> {
    if len_chars > max_chars {
        bail!(LimitError::Pdf(format!(
            "output length {len_chars} exceeds max {max_chars} chars"
        )));
    }
    Ok(())
}
