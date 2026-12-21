use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

use anyhow::{Result, bail};
use filepass_core::VfsUri;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::exif::{ExifMeta, extract_jpeg_exif};

const DIR_COMPARE_CAP: usize = 10_000;
const DIFF_MAX_TEXT_BYTES: usize = 512 * 1024;
const DIFF_MAX_LINES: usize = 1_500;
const HEX_MAX_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareMode {
    #[default]
    Metadata,
    Blake3,
    ByteExact,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DirCompareRequest {
    pub left_uri: String,
    pub right_uri: String,
    #[serde(default)]
    pub mode: CompareMode,
    #[serde(default = "default_true")]
    pub recursive: bool,
    #[serde(default)]
    pub show_hidden: bool,
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default)]
    pub ignore_date: bool,
    #[serde(default)]
    pub selected_rel_paths: Option<Vec<String>>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareEntryStatus {
    OnlyLeft,
    OnlyRight,
    NewerLeft,
    NewerRight,
    Different,
    Equal,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirCompareItem {
    pub rel_path: String,
    pub is_dir: bool,
    pub status: CompareEntryStatus,
    pub left_uri: Option<String>,
    pub right_uri: Option<String>,
    pub left_size: Option<u64>,
    pub right_size: Option<u64>,
    pub left_modified_ms: Option<u64>,
    pub right_modified_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct CompareSummary {
    pub only_left: usize,
    pub only_right: usize,
    pub different: usize,
    pub equal: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct DirCompareResponse {
    pub left_uri: String,
    pub right_uri: String,
    pub mode: CompareMode,
    pub truncated: bool,
    pub items: Vec<DirCompareItem>,
    pub summary: CompareSummary,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileDiffLine {
    pub kind: String,
    pub left_line: Option<usize>,
    pub right_line: Option<usize>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HexDiffRow {
    pub offset: usize,
    pub left_hex: String,
    pub right_hex: String,
    pub left_ascii: String,
    pub right_ascii: String,
    pub differs: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileDiffResponse {
    pub left_name: String,
    pub right_name: String,
    pub left_size: u64,
    pub right_size: u64,
    pub identical: bool,
    pub is_binary: bool,
    pub left_blake3: String,
    pub right_blake3: String,
    pub text_lines: Vec<FileDiffLine>,
    pub hex_rows: Vec<HexDiffRow>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DuplicateFileEntry {
    pub uri: String,
    pub path: String,
    pub name: String,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DuplicateGroup {
    pub blake3: String,
    pub size: u64,
    pub wasted_bytes: u64,
    pub files: Vec<DuplicateFileEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DuplicateScanResponse {
    pub root_uri: String,
    pub scanned_files: usize,
    pub total_groups: usize,
    pub total_wasted_bytes: u64,
    pub groups: Vec<DuplicateGroup>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileInspectResponse {
    pub uri: String,
    pub name: String,
    pub size: u64,
    pub modified_ms: u64,
    pub is_dir: bool,
    pub blake3: Option<String>,
    pub exif: Option<ExifMeta>,
    pub line_count: Option<usize>,
}

struct ScannedEntry {
    abs_path: std::path::PathBuf,
    is_dir: bool,
    size: u64,
    modified_ms: u64,
}

fn system_time_to_ms(st: Option<std::time::SystemTime>) -> u64 {
    st.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn hash_file_blake3(path: &Path) -> Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn bytes_equal(a: &Path, b: &Path) -> Result<bool> {
    let mut fa = File::open(a)?;
    let mut fb = File::open(b)?;
    let mut ba = vec![0u8; 128 * 1024];
    let mut bb = vec![0u8; 128 * 1024];
    loop {
        let na = fa.read(&mut ba)?;
        let nb = fb.read(&mut bb)?;
        if na != nb || ba[..na] != bb[..nb] {
            return Ok(false);
        }
        if na == 0 {
            return Ok(true);
        }
    }
}

fn scan_side(
    root: &Path,
    recursive: bool,
    show_hidden: bool,
) -> Result<(BTreeMap<String, ScannedEntry>, bool)> {
    let mut map = BTreeMap::new();
    let mut truncated = false;
    let walker = if recursive {
        WalkDir::new(root).min_depth(1)
    } else {
        WalkDir::new(root).min_depth(1).max_depth(1)
    };
    for entry in walker.into_iter().filter_entry(|e| {
        if show_hidden {
            return true;
        }
        let name = e.file_name().to_string_lossy();
        !name.starts_with('.')
    }) {
        let Ok(entry) = entry else { continue };
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        map.insert(
            rel_str,
            ScannedEntry {
                abs_path: entry.path().to_path_buf(),
                is_dir: meta.is_dir(),
                size: if meta.is_dir() { 0 } else { meta.len() },
                modified_ms: system_time_to_ms(meta.modified().ok()),
            },
        );
        if map.len() >= DIR_COMPARE_CAP {
            truncated = true;
            break;
        }
    }
    Ok((map, truncated))
}

fn matches_glob(text: &str, pat: &str) -> bool {
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let p: Vec<char> = pat.to_lowercase().chars().collect();
    let (mut ti, mut pi) = (0usize, 0usize);
    let (mut star_pi, mut star_ti) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            ti += 1;
            pi += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn matches_glob_pattern(rel_path: &str, is_dir: bool, pattern: Option<&str>) -> bool {
    if is_dir {
        return true;
    }
    let Some(raw) = pattern else {
        return true;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "*" || trimmed == "*.*" {
        return true;
    }
    let file_name = Path::new(rel_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(rel_path);
    trimmed
        .split([';', ','])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .any(|pat| matches_glob(file_name, pat) || matches_glob(rel_path, pat))
}

fn matches_selected_filter(rel_path: &str, selected: Option<&Vec<String>>) -> bool {
    let Some(sel) = selected else {
        return true;
    };
    if sel.is_empty() {
        return true;
    }
    sel.iter().any(|prefix| {
        let p = prefix.trim_matches('/');
        !p.is_empty() && (rel_path == p || rel_path.starts_with(&format!("{p}/")))
    })
}

pub fn compare_directories(req: &DirCompareRequest) -> Result<DirCompareResponse> {
    let left_root = VfsUri::parse(&req.left_uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Left directory must be local://"))?;
    let right_root = VfsUri::parse(&req.right_uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Right directory must be local://"))?;

    if !left_root.is_dir() || !right_root.is_dir() {
        bail!("Mindkét összehasonlítandó útvonalnak létező mappának kell lennie.");
    }

    let (left_map, trunc_l) = scan_side(&left_root, req.recursive, req.show_hidden)?;
    let (right_map, trunc_r) = scan_side(&right_root, req.recursive, req.show_hidden)?;

    let mut all_keys: BTreeSet<String> = left_map.keys().cloned().collect();
    all_keys.extend(right_map.keys().cloned());

    let mut summary = CompareSummary::default();
    let mut items = Vec::with_capacity(all_keys.len());

    for rel in all_keys {
        if !matches_selected_filter(&rel, req.selected_rel_paths.as_ref()) {
            continue;
        }
        let is_dir_candidate = left_map
            .get(&rel)
            .or_else(|| right_map.get(&rel))
            .is_some_and(|e| e.is_dir);
        if !matches_glob_pattern(&rel, is_dir_candidate, req.pattern.as_deref()) {
            continue;
        }
        match (left_map.get(&rel), right_map.get(&rel)) {
            (Some(l), None) => {
                summary.only_left += 1;
                items.push(DirCompareItem {
                    rel_path: rel,
                    is_dir: l.is_dir,
                    status: CompareEntryStatus::OnlyLeft,
                    left_uri: Some(VfsUri::local(&l.abs_path).raw),
                    right_uri: Some(VfsUri::local(&right_root).raw),
                    left_size: Some(l.size),
                    right_size: None,
                    left_modified_ms: Some(l.modified_ms),
                    right_modified_ms: None,
                });
            }
            (None, Some(r)) => {
                summary.only_right += 1;
                items.push(DirCompareItem {
                    rel_path: rel,
                    is_dir: r.is_dir,
                    status: CompareEntryStatus::OnlyRight,
                    left_uri: Some(VfsUri::local(&left_root).raw),
                    right_uri: Some(VfsUri::local(&r.abs_path).raw),
                    left_size: None,
                    right_size: Some(r.size),
                    left_modified_ms: None,
                    right_modified_ms: Some(r.modified_ms),
                });
            }
            (Some(l), Some(r)) => {
                let status = if l.is_dir && r.is_dir {
                    CompareEntryStatus::Equal
                } else if l.is_dir != r.is_dir {
                    CompareEntryStatus::Different
                } else {
                    match req.mode {
                        CompareMode::Metadata => {
                            if req.ignore_date {
                                if l.size == r.size {
                                    CompareEntryStatus::Equal
                                } else {
                                    CompareEntryStatus::Different
                                }
                            } else if l.size == r.size
                                && l.modified_ms.abs_diff(r.modified_ms) <= 2000
                            {
                                CompareEntryStatus::Equal
                            } else if l.modified_ms > r.modified_ms + 2000 {
                                CompareEntryStatus::NewerLeft
                            } else if r.modified_ms > l.modified_ms + 2000 {
                                CompareEntryStatus::NewerRight
                            } else {
                                CompareEntryStatus::Different
                            }
                        }
                        CompareMode::Blake3 => {
                            if l.size != r.size {
                                CompareEntryStatus::Different
                            } else {
                                let hl = hash_file_blake3(&l.abs_path)?;
                                let hr = hash_file_blake3(&r.abs_path)?;
                                if hl == hr {
                                    CompareEntryStatus::Equal
                                } else {
                                    CompareEntryStatus::Different
                                }
                            }
                        }
                        CompareMode::ByteExact => {
                            if l.size != r.size {
                                CompareEntryStatus::Different
                            } else if bytes_equal(&l.abs_path, &r.abs_path)? {
                                CompareEntryStatus::Equal
                            } else {
                                CompareEntryStatus::Different
                            }
                        }
                    }
                };
                match status {
                    CompareEntryStatus::Equal => summary.equal += 1,
                    _ => summary.different += 1,
                }
                items.push(DirCompareItem {
                    rel_path: rel,
                    is_dir: l.is_dir && r.is_dir,
                    status,
                    left_uri: Some(VfsUri::local(&l.abs_path).raw),
                    right_uri: Some(VfsUri::local(&r.abs_path).raw),
                    left_size: Some(l.size),
                    right_size: Some(r.size),
                    left_modified_ms: Some(l.modified_ms),
                    right_modified_ms: Some(r.modified_ms),
                });
            }
            (None, None) => {}
        }
    }

    Ok(DirCompareResponse {
        left_uri: req.left_uri.clone(),
        right_uri: req.right_uri.clone(),
        mode: req.mode,
        truncated: trunc_l || trunc_r,
        items,
        summary,
    })
}

fn read_prefix_bytes(path: &Path, max: usize) -> Result<(Vec<u8>, u64, bool)> {
    let meta = fs::metadata(path)?;
    let size = meta.len();
    let mut f = File::open(path)?;
    let mut buf = vec![0u8; max.min(size as usize)];
    f.read_exact(&mut buf)?;
    Ok((buf, size, size as usize > max))
}

fn build_hex_rows(left: &[u8], right: &[u8]) -> Vec<HexDiffRow> {
    let max_len = left.len().max(right.len()).min(HEX_MAX_BYTES);
    let mut rows = Vec::with_capacity(max_len.div_ceil(16));
    for offset in (0..max_len).step_by(16) {
        let l_slice = if offset < left.len() {
            &left[offset..left.len().min(offset + 16)]
        } else {
            &[]
        };
        let r_slice = if offset < right.len() {
            &right[offset..right.len().min(offset + 16)]
        } else {
            &[]
        };
        let fmt_hex = |s: &[u8]| -> String {
            s.iter()
                .map(|b| format!("{b:02X}"))
                .collect::<Vec<_>>()
                .join(" ")
        };
        let fmt_ascii = |s: &[u8]| -> String {
            s.iter()
                .map(|b| {
                    if b.is_ascii_graphic() || *b == b' ' {
                        *b as char
                    } else {
                        '.'
                    }
                })
                .collect()
        };
        rows.push(HexDiffRow {
            offset,
            left_hex: fmt_hex(l_slice),
            right_hex: fmt_hex(r_slice),
            left_ascii: fmt_ascii(l_slice),
            right_ascii: fmt_ascii(r_slice),
            differs: l_slice != r_slice,
        });
    }
    rows
}

fn build_lcs_diff(left_lines: &[&str], right_lines: &[&str]) -> (Vec<FileDiffLine>, bool) {
    let n = left_lines.len().min(DIFF_MAX_LINES);
    let m = right_lines.len().min(DIFF_MAX_LINES);
    let truncated = left_lines.len() > DIFF_MAX_LINES || right_lines.len() > DIFF_MAX_LINES;

    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if left_lines[i] == right_lines[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }

    let mut out = Vec::with_capacity(n + m);
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if left_lines[i] == right_lines[j] {
            out.push(FileDiffLine {
                kind: "same".to_string(),
                left_line: Some(i + 1),
                right_line: Some(j + 1),
                text: left_lines[i].to_string(),
            });
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            out.push(FileDiffLine {
                kind: "del".to_string(),
                left_line: Some(i + 1),
                right_line: None,
                text: left_lines[i].to_string(),
            });
            i += 1;
        } else {
            out.push(FileDiffLine {
                kind: "add".to_string(),
                left_line: None,
                right_line: Some(j + 1),
                text: right_lines[j].to_string(),
            });
            j += 1;
        }
    }
    while i < n {
        out.push(FileDiffLine {
            kind: "del".to_string(),
            left_line: Some(i + 1),
            right_line: None,
            text: left_lines[i].to_string(),
        });
        i += 1;
    }
    while j < m {
        out.push(FileDiffLine {
            kind: "add".to_string(),
            left_line: None,
            right_line: Some(j + 1),
            text: right_lines[j].to_string(),
        });
        j += 1;
    }
    (out, truncated)
}

pub fn diff_files(left_uri: &str, right_uri: &str, force_hex: bool) -> Result<FileDiffResponse> {
    let left_path = VfsUri::parse(left_uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Left file must be local://"))?;
    let right_path = VfsUri::parse(right_uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Right file must be local://"))?;

    if !left_path.is_file() || !right_path.is_file() {
        bail!("Mindkét kijelölt elemnek létező fájlnak kell lennie az összehasonlításhoz.");
    }

    let left_blake3 = hash_file_blake3(&left_path)?;
    let right_blake3 = hash_file_blake3(&right_path)?;
    let identical = left_blake3 == right_blake3;

    let (l_bytes, left_size, trunc_l) = read_prefix_bytes(&left_path, DIFF_MAX_TEXT_BYTES)?;
    let (r_bytes, right_size, trunc_r) = read_prefix_bytes(&right_path, DIFF_MAX_TEXT_BYTES)?;

    let looks_binary = l_bytes.contains(&0)
        || r_bytes.contains(&0)
        || std::str::from_utf8(&l_bytes).is_err()
        || std::str::from_utf8(&r_bytes).is_err();
    let is_binary = force_hex || looks_binary;

    let hex_rows = build_hex_rows(&l_bytes, &r_bytes);
    let (text_lines, trunc_lines) = if !is_binary {
        let lt = String::from_utf8_lossy(&l_bytes);
        let rt = String::from_utf8_lossy(&r_bytes);
        let ll: Vec<&str> = lt.lines().collect();
        let rl: Vec<&str> = rt.lines().collect();
        build_lcs_diff(&ll, &rl)
    } else {
        (Vec::new(), false)
    };

    Ok(FileDiffResponse {
        left_name: left_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string(),
        right_name: right_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string(),
        left_size,
        right_size,
        identical,
        is_binary,
        left_blake3,
        right_blake3,
        text_lines,
        hex_rows,
        truncated: trunc_l || trunc_r || trunc_lines,
    })
}

pub fn find_duplicates(
    root_uri: &str,
    min_size: u64,
    show_hidden: bool,
) -> Result<DuplicateScanResponse> {
    let root = VfsUri::parse(root_uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Duplicate scan requires local:// path"))?;
    if !root.is_dir() {
        bail!("A célútvonal nem létező mappa: {}", root.display());
    }

    let mut by_size: BTreeMap<u64, Vec<(std::path::PathBuf, u64)>> = BTreeMap::new();
    let mut scanned_files = 0usize;

    for entry in WalkDir::new(&root)
        .into_iter()
        .filter_entry(|e| show_hidden || !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        scanned_files += 1;
        let size = meta.len();
        if size < min_size.max(1) {
            continue;
        }
        by_size.entry(size).or_default().push((
            entry.path().to_path_buf(),
            system_time_to_ms(meta.modified().ok()),
        ));
    }

    let mut groups = Vec::new();
    let mut total_wasted_bytes = 0u64;

    for (size, candidates) in by_size {
        if candidates.len() < 2 {
            continue;
        }
        let mut by_hash: BTreeMap<String, Vec<DuplicateFileEntry>> = BTreeMap::new();
        for (p, mtime) in candidates {
            if let Ok(h) = hash_file_blake3(&p) {
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string();
                by_hash.entry(h).or_default().push(DuplicateFileEntry {
                    uri: VfsUri::local(&p).raw,
                    path: p.display().to_string(),
                    name,
                    modified_ms: mtime,
                });
            }
        }
        for (hash, files) in by_hash {
            if files.len() >= 2 {
                let wasted = size.saturating_mul((files.len() as u64).saturating_sub(1));
                total_wasted_bytes = total_wasted_bytes.saturating_add(wasted);
                groups.push(DuplicateGroup {
                    blake3: hash,
                    size,
                    wasted_bytes: wasted,
                    files,
                });
            }
        }
    }

    groups.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes));
    let total_groups = groups.len();
    Ok(DuplicateScanResponse {
        root_uri: root_uri.to_string(),
        scanned_files,
        total_groups,
        total_wasted_bytes,
        groups,
    })
}

pub fn inspect_file(uri: &str, compute_hash: bool) -> Result<FileInspectResponse> {
    let path = VfsUri::parse(uri)?
        .as_local_path()
        .ok_or_else(|| anyhow::anyhow!("Inspect requires local:// path"))?;
    let meta = fs::metadata(&path).or_else(|_| fs::symlink_metadata(&path))?;
    let is_dir = meta.is_dir();
    let size = if is_dir {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
        let mut total = 0u64;
        let mut seen = 0usize;
        for ent in WalkDir::new(&path).follow_links(false).into_iter().filter_map(Result::ok) {
            seen += 1;
            if seen > 50_000 || std::time::Instant::now() >= deadline {
                break;
            }
            if ent.file_type().is_file()
                && let Ok(em) = ent.metadata()
            {
                total = total.saturating_add(em.len());
            }
        }
        total
    } else {
        meta.len()
    };
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let modified_ms = system_time_to_ms(meta.modified().ok());

    let exif = if !is_dir {
        extract_jpeg_exif(&path)
    } else {
        None
    };

    let blake3 = if !is_dir && (compute_hash || size <= 16 * 1024 * 1024) {
        hash_file_blake3(&path).ok()
    } else {
        None
    };

    let line_count = if !is_dir && size <= 512 * 1024 {
        fs::read(&path)
            .ok()
            .and_then(|b| if b.contains(&0) { None } else { String::from_utf8(b).ok() })
            .map(|s| s.lines().count())
    } else {
        None
    };

    Ok(FileInspectResponse {
        uri: uri.to_string(),
        name,
        size,
        modified_ms,
        is_dir,
        blake3,
        exif,
        line_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compare_dirs_diff_files_and_duplicates_work() {
        let base = std::env::temp_dir().join(format!(
            "skillpass_ops_cmp_test_{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let left = base.join("left");
        let right = base.join("right");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();

        fs::write(left.join("same.txt"), b"hello\nworld\n").unwrap();
        fs::write(right.join("same.txt"), b"hello\nworld\n").unwrap();
        fs::write(left.join("only_l.txt"), b"left").unwrap();
        fs::write(right.join("only_r.txt"), b"right").unwrap();
        fs::write(left.join("diff.txt"), b"a\nb\nc\n").unwrap();
        fs::write(right.join("diff.txt"), b"a\nB\nc\n").unwrap();
        fs::write(left.join("dup_copy.txt"), b"hello\nworld\n").unwrap();

        let cmp = compare_directories(&DirCompareRequest {
            left_uri: VfsUri::local(&left).raw,
            right_uri: VfsUri::local(&right).raw,
            mode: CompareMode::Blake3,
            recursive: true,
            show_hidden: false,
            pattern: None,
            ignore_date: false,
            selected_rel_paths: None,
        })
        .unwrap();

        assert_eq!(cmp.summary.equal, 1);
        assert_eq!(cmp.summary.only_left, 2); // only_l.txt + dup_copy.txt
        assert_eq!(cmp.summary.only_right, 1);
        assert_eq!(cmp.summary.different, 1);

        // Pattern & selected_rel_paths filter test
        fs::create_dir_all(left.join("docs")).unwrap();
        fs::write(left.join("docs/readme.md"), b"# hello").unwrap();
        let filtered = compare_directories(&DirCompareRequest {
            left_uri: VfsUri::local(&left).raw,
            right_uri: VfsUri::local(&right).raw,
            mode: CompareMode::Metadata,
            recursive: true,
            show_hidden: false,
            pattern: Some("*.md".to_string()),
            ignore_date: true,
            selected_rel_paths: Some(vec!["docs".to_string()]),
        })
        .unwrap();
        assert_eq!(filtered.summary.only_left, 2); // docs/ + docs/readme.md
        assert_eq!(filtered.summary.only_right, 0);

        let fdiff = diff_files(
            &VfsUri::local(&left.join("diff.txt")).raw,
            &VfsUri::local(&right.join("diff.txt")).raw,
            false,
        )
        .unwrap();
        assert!(!fdiff.identical);
        assert!(!fdiff.is_binary);
        assert!(fdiff.text_lines.iter().any(|l| l.kind == "del" && l.text == "b"));
        assert!(fdiff.text_lines.iter().any(|l| l.kind == "add" && l.text == "B"));
        assert!(!fdiff.hex_rows.is_empty());

        let dups = find_duplicates(&VfsUri::local(&left).raw, 1, false).unwrap();
        assert_eq!(dups.total_groups, 1);
        assert_eq!(dups.groups[0].files.len(), 2);

        let dir_info = inspect_file(&VfsUri::local(&left).raw, false).unwrap();
        assert!(dir_info.is_dir);
        let expected_size = "hello\nworld\n".len() * 2
            + "left".len()
            + "a\nb\nc\n".len()
            + "# hello".len();
        assert_eq!(dir_info.size as usize, expected_size);

        let _ = fs::remove_dir_all(&base);
    }
}
