use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Local};
use filepass_core::VfsUri;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::exif::extract_jpeg_exif;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RenameCaseMode {
    #[default]
    Unchanged,
    Lower,
    Upper,
    Title,
    Snake,
    Kebab,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiRenameRequest {
    pub uris: Vec<String>,
    #[serde(default = "default_mask")]
    pub mask: String,
    #[serde(default)]
    pub find: String,
    #[serde(default)]
    pub replace: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default = "default_counter_start")]
    pub counter_start: i64,
    #[serde(default = "default_counter_step")]
    pub counter_step: i64,
    #[serde(default = "default_counter_pad")]
    pub counter_pad: usize,
    #[serde(default)]
    pub case_mode: RenameCaseMode,
    #[serde(default)]
    pub strip_accents: bool,
}

fn default_mask() -> String {
    "[N].[E]".to_string()
}

fn default_counter_start() -> i64 {
    1
}

fn default_counter_step() -> i64 {
    1
}

fn default_counter_pad() -> usize {
    3
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenamePreviewItem {
    pub source_uri: String,
    pub source_path: String,
    pub old_name: String,
    pub new_name: String,
    pub dest_path: String,
    pub changed: bool,
    pub conflict: Option<String>,
    pub exif_date: Option<String>,
    pub exif_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiRenamePreview {
    pub items: Vec<RenamePreviewItem>,
    pub changed_count: usize,
    pub conflict_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameSnapshotEntry {
    pub old_path: String,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameSnapshot {
    pub id: String,
    pub created_at_ms: u64,
    pub count: usize,
    pub entries: Vec<RenameSnapshotEntry>,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn fold_accents(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let rep = match ch {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'Á' | 'À' | 'Â' | 'Ä' | 'Ã' | 'Å' => 'A',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'É' | 'È' | 'Ê' | 'Ë' => 'E',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'Í' | 'Ì' | 'Î' | 'Ï' => 'I',
            'ó' | 'ò' | 'ô' | 'ö' | 'ő' | 'õ' | 'ø' => 'o',
            'Ó' | 'Ò' | 'Ô' | 'Ö' | 'Ő' | 'Õ' | 'Ø' => 'O',
            'ú' | 'ù' | 'û' | 'ü' | 'ű' => 'u',
            'Ú' | 'Ù' | 'Û' | 'Ü' | 'Ű' => 'U',
            'ç' => 'c',
            'Ç' => 'C',
            'ñ' => 'n',
            'Ñ' => 'N',
            _ => {
                out.push(ch);
                continue;
            }
        };
        out.push(rep);
    }
    out
}

fn apply_case_mode(input: &str, mode: RenameCaseMode) -> String {
    match mode {
        RenameCaseMode::Unchanged => input.to_string(),
        RenameCaseMode::Lower => input.to_lowercase(),
        RenameCaseMode::Upper => input.to_uppercase(),
        RenameCaseMode::Title => {
            let mut out = String::with_capacity(input.len());
            let mut cap_next = true;
            for ch in input.chars() {
                if !ch.is_alphanumeric() {
                    cap_next = true;
                    out.push(ch);
                } else if cap_next {
                    for u in ch.to_uppercase() {
                        out.push(u);
                    }
                    cap_next = false;
                } else {
                    for l in ch.to_lowercase() {
                        out.push(l);
                    }
                }
            }
            out
        }
        RenameCaseMode::Snake | RenameCaseMode::Kebab => {
            let sep = if mode == RenameCaseMode::Snake {
                '_'
            } else {
                '-'
            };
            let mut out = String::with_capacity(input.len());
            let mut prev_sep = false;
            for ch in input.chars() {
                if ch.is_alphanumeric() || ch == '.' {
                    for l in ch.to_lowercase() {
                        out.push(l);
                    }
                    prev_sep = false;
                } else if !prev_sep && !out.is_empty() {
                    out.push(sep);
                    prev_sep = true;
                }
            }
            out.trim_matches(sep).to_string()
        }
    }
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return haystack.to_string();
    }
    let hay_lower = haystack.to_lowercase();
    let needle_lower = needle.to_lowercase();
    if hay_lower.len() != haystack.len() || needle_lower.len() != needle.len() {
        // Fallback char-aligned search for Unicode strings with byte length changes
        let mut out = String::new();
        let mut idx = 0;
        let hay_chars: Vec<(usize, char)> = haystack.char_indices().collect();
        let needle_chars: Vec<char> = needle_lower.chars().collect();
        while idx < hay_chars.len() {
            if idx + needle_chars.len() <= hay_chars.len()
                && hay_chars[idx..idx + needle_chars.len()]
                    .iter()
                    .zip(&needle_chars)
                    .all(|((_, hc), nc)| hc.to_lowercase().next() == Some(*nc))
            {
                out.push_str(replacement);
                idx += needle_chars.len();
            } else {
                out.push(hay_chars[idx].1);
                idx += 1;
            }
        }
        return out;
    }
    let mut out = String::with_capacity(haystack.len());
    let mut i = 0;
    while i < haystack.len() {
        if hay_lower[i..].starts_with(&needle_lower) {
            out.push_str(replacement);
            i += needle.len();
        } else {
            let ch = haystack[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn expand_mask(
    mask: &str,
    stem: &str,
    ext: &str,
    parent_name: &str,
    counter: i64,
    pad: usize,
    ymd: &str,
    hms: &str,
    exif_date: &str,
    exif_model: &str,
) -> String {
    let mut out = String::with_capacity(mask.len() + stem.len());
    let bytes = mask.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'['
            && let Some(rel_end) = mask[i + 1..].find(']')
        {
            let token = &mask[i + 1..i + 1 + rel_end];
            if token == "N" {
                out.push_str(stem);
            } else if let Some(range_str) = token.strip_prefix('N')
                && let Some((a_s, b_s)) = range_str.split_once('-')
                && let (Ok(a), Ok(b)) = (a_s.parse::<usize>(), b_s.parse::<usize>())
                && a >= 1
                && b >= a
            {
                let sub: String = stem.chars().skip(a - 1).take(b - a + 1).collect();
                out.push_str(&sub);
            } else if token == "E" {
                out.push_str(ext);
            } else if token == "P" {
                out.push_str(parent_name);
            } else if token == "C" {
                let width = pad.clamp(1, 10);
                if counter < 0 {
                    out.push_str(&counter.to_string());
                } else {
                    out.push_str(&format!("{counter:0width$}"));
                }
            } else if token == "YMD" {
                out.push_str(ymd);
            } else if token == "hms" {
                out.push_str(hms);
            } else if token == "EXIF_DATE" {
                out.push_str(if exif_date.is_empty() { ymd } else { exif_date });
            } else if token == "EXIF_MODEL" {
                out.push_str(exif_model);
            } else {
                out.push('[');
                out.push_str(token);
                out.push(']');
            }
            i += rel_end + 2;
            continue;
        }
        let ch = mask[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    
    out.trim().trim_end_matches('.').to_string()
}

fn sanitize_filename(raw: &str) -> String {
    raw.chars()
        .map(|c| match c {
            '/' | '\\' | '\0' => '_',
            _ => c,
        })
        .collect()
}

pub fn preview_multi_rename(req: &MultiRenameRequest) -> Result<MultiRenamePreview> {
    let mut items = Vec::with_capacity(req.uris.len());
    let mut source_paths_set: HashSet<PathBuf> = HashSet::new();
    let mut resolved: Vec<(String, PathBuf)> = Vec::with_capacity(req.uris.len());

    for raw_uri in &req.uris {
        let parsed = VfsUri::parse(raw_uri)?;
        let Some(p) = parsed.as_local_path() else {
            bail!("Multi-rename currently supports local:// entries only ({raw_uri})");
        };
        if !p.exists() {
            bail!("File not found: {}", p.display());
        }
        source_paths_set.insert(p.clone());
        resolved.push((raw_uri.clone(), p));
    }

    let mask = if req.mask.trim().is_empty() {
        "[N].[E]"
    } else {
        req.mask.as_str()
    };

    let mut counter = req.counter_start;
    let mut target_counts: BTreeMap<PathBuf, usize> = BTreeMap::new();

    for (raw_uri, src_path) in &resolved {
        let old_name = src_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let is_dir = src_path.is_dir();
        let (stem, ext) = if is_dir {
            (old_name.as_str(), "")
        } else {
            match old_name.rsplit_once('.') {
                Some((s, e)) if !s.is_empty() => (s, e),
                _ => (old_name.as_str(), ""),
            }
        };

        let parent = src_path.parent().unwrap_or_else(|| Path::new("."));
        let parent_name = parent.file_name().and_then(|s| s.to_str()).unwrap_or("");

        let meta = fs::symlink_metadata(src_path).ok();
        let mtime = meta
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::now());
        let dt: DateTime<Local> = mtime.into();
        let ymd = dt.format("%Y-%m-%d").to_string();
        let hms = dt.format("%H%M%S").to_string();

        let exif = if !is_dir {
            extract_jpeg_exif(src_path)
        } else {
            None
        };
        let exif_date = exif.as_ref().and_then(|e| e.date_taken.clone());
        let exif_model = exif
            .as_ref()
            .and_then(|e| e.camera_model.clone())
            .map(|m| m.replace([' ', '/'], "_"));

        let mut candidate = expand_mask(
            mask,
            stem,
            ext,
            parent_name,
            counter,
            req.counter_pad,
            &ymd,
            &hms,
            exif_date.as_deref().unwrap_or(""),
            exif_model.as_deref().unwrap_or(""),
        );
        counter = counter.saturating_add(req.counter_step);

        if !req.find.is_empty() {
            if req.case_sensitive {
                candidate = candidate.replace(&req.find, &req.replace);
            } else {
                candidate = replace_case_insensitive(&candidate, &req.find, &req.replace);
            }
        }
        if req.strip_accents {
            candidate = fold_accents(&candidate);
        }
        candidate = apply_case_mode(&candidate, req.case_mode);
        candidate = sanitize_filename(&candidate);

        let dest_path = parent.join(&candidate);
        *target_counts.entry(dest_path.clone()).or_insert(0) += 1;

        items.push(RenamePreviewItem {
            source_uri: raw_uri.clone(),
            source_path: src_path.display().to_string(),
            old_name: old_name.clone(),
            new_name: candidate.clone(),
            dest_path: dest_path.display().to_string(),
            changed: old_name != candidate,
            conflict: None,
            exif_date,
            exif_model,
        });
    }

    let mut changed_count = 0usize;
    let mut conflict_count = 0usize;
    for item in &mut items {
        let dest = PathBuf::from(&item.dest_path);
        let src = PathBuf::from(&item.source_path);
        if item.new_name.is_empty() {
            item.conflict = Some("Üres fájlnév".to_string());
        } else if target_counts.get(&dest).copied().unwrap_or(0) > 1 {
            item.conflict = Some("Ütköző célfájlnév a kijelölésen belül".to_string());
        } else if dest != src && dest.exists() && !source_paths_set.contains(&dest) {
            item.conflict = Some("A célfájl már létezik".to_string());
        }
        if item.conflict.is_some() {
            conflict_count += 1;
        }
        if item.changed {
            changed_count += 1;
        }
    }

    Ok(MultiRenamePreview {
        items,
        changed_count,
        conflict_count,
    })
}

fn execute_two_phase_renames(pairs: &[(PathBuf, PathBuf)]) -> Result<()> {
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(pairs.len());
    let mut completed_temps: Vec<(PathBuf, PathBuf)> = Vec::new();

    for (src, dst) in pairs {
        if src == dst {
            continue;
        }
        let parent = src.parent().unwrap_or_else(|| Path::new("."));
        let tmp = parent.join(format!(".fp_rename_tmp_{}", Uuid::new_v4()));
        if let Err(e) = fs::rename(src, &tmp) {
            // Rollback any prior temp renames best-effort
            for (orig, prev_tmp) in &completed_temps {
                let _ = fs::rename(prev_tmp, orig);
            }
            return Err(e).with_context(|| format!("Failed to stage rename {}", src.display()));
        }
        completed_temps.push((src.clone(), tmp.clone()));
        staged.push((tmp, dst.clone()));
    }

    for (tmp, dst) in staged {
        fs::rename(&tmp, &dst)
            .with_context(|| format!("Failed to finalize rename -> {}", dst.display()))?;
    }
    Ok(())
}

pub fn apply_multi_rename(
    req: &MultiRenameRequest,
    snapshots_dir: &Path,
) -> Result<RenameSnapshot> {
    let preview = preview_multi_rename(req)?;
    if preview.conflict_count > 0 {
        bail!(
            "Nem hajtható végre: {} névütközés van az előnézetben.",
            preview.conflict_count
        );
    }

    let pairs: Vec<(PathBuf, PathBuf)> = preview
        .items
        .iter()
        .filter(|i| i.changed)
        .map(|i| (PathBuf::from(&i.source_path), PathBuf::from(&i.dest_path)))
        .collect();

    if pairs.is_empty() {
        bail!("Nincs módosuló fájlnév a kijelölésben.");
    }

    execute_two_phase_renames(&pairs)?;

    fs::create_dir_all(snapshots_dir)?;
    let id = Uuid::new_v4().simple().to_string()[..10].to_string();
    let entries: Vec<RenameSnapshotEntry> = pairs
        .into_iter()
        .map(|(old_p, new_p)| RenameSnapshotEntry {
            old_path: old_p.display().to_string(),
            new_path: new_p.display().to_string(),
        })
        .collect();
    let snap = RenameSnapshot {
        id: id.clone(),
        created_at_ms: now_unix_ms(),
        count: entries.len(),
        entries,
    };

    let snap_path = snapshots_dir.join(format!("rename-{id}.json"));
    let tmp = snap_path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(&snap)?)?;
    fs::rename(&tmp, &snap_path)?;

    Ok(snap)
}

fn validate_snapshot_id(id: &str) -> Result<String> {
    let clean = id.trim();
    if clean.is_empty()
        || clean.len() > 40
        || !clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        bail!("Érvénytelen snapshot azonosító");
    }
    Ok(clean.to_string())
}

pub fn list_rename_snapshots(snapshots_dir: &Path) -> Result<Vec<RenameSnapshot>> {
    if !snapshots_dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(snapshots_dir)?.filter_map(Result::ok) {
        let p = entry.path();
        if let Some(name) = p.file_name().and_then(|s| s.to_str())
            && name.starts_with("rename-")
            && name.ends_with(".json")
            && let Ok(raw) = fs::read_to_string(&p)
            && let Ok(snap) = serde_json::from_str::<RenameSnapshot>(&raw)
        {
            out.push(snap);
        }
    }
    out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
    out.truncate(30);
    Ok(out)
}

pub fn undo_rename_snapshot(id: &str, snapshots_dir: &Path) -> Result<usize> {
    let clean = validate_snapshot_id(id)?;
    let snap_path = snapshots_dir.join(format!("rename-{clean}.json"));
    if !snap_path.exists() {
        bail!("Snapshot nem található: {clean}");
    }
    let raw = fs::read_to_string(&snap_path)?;
    let snap: RenameSnapshot = serde_json::from_str(&raw)?;

    let reverse_pairs: Vec<(PathBuf, PathBuf)> = snap
        .entries
        .iter()
        .map(|e| (PathBuf::from(&e.new_path), PathBuf::from(&e.old_path)))
        .collect();

    for (cur, _) in &reverse_pairs {
        if !cur.exists() {
            bail!("A visszaállítandó fájl már nem található: {}", cur.display());
        }
    }

    let reverted = reverse_pairs.len();
    execute_two_phase_renames(&reverse_pairs)?;
    let _ = fs::remove_file(&snap_path);
    Ok(reverted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multi_rename_preview_handles_masks_accents_and_swap_undo() {
        let base = std::env::temp_dir().join(format!(
            "skillpass_ops_rename_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let files_dir = base.join("files");
        let snaps_dir = base.join("snapshots");
        fs::create_dir_all(&files_dir).unwrap();

        let p1 = files_dir.join("Árvíztűrő Kép.JPG");
        let p2 = files_dir.join("Második Fotó.JPG");
        fs::write(&p1, b"one").unwrap();
        fs::write(&p2, b"two").unwrap();

        let preview = preview_multi_rename(&MultiRenameRequest {
            uris: vec![VfsUri::local(&p1).raw, VfsUri::local(&p2).raw],
            mask: "[C]_[N].[E]".to_string(),
            find: " ".to_string(),
            replace: "_".to_string(),
            case_sensitive: false,
            counter_start: 1,
            counter_step: 1,
            counter_pad: 2,
            case_mode: RenameCaseMode::Lower,
            strip_accents: true,
        })
        .unwrap();

        assert_eq!(preview.conflict_count, 0);
        assert_eq!(preview.changed_count, 2);
        assert_eq!(preview.items[0].new_name, "01_arvizturo_kep.jpg");
        assert_eq!(preview.items[1].new_name, "02_masodik_foto.jpg");

        // Test swap two-phase rename + Snapshot Undo
        let swap_a = files_dir.join("a.txt");
        let swap_b = files_dir.join("b.txt");
        fs::write(&swap_a, b"ALPHA").unwrap();
        fs::write(&swap_b, b"BETA").unwrap();

        let snap = apply_multi_rename(
            &MultiRenameRequest {
                uris: vec![VfsUri::local(&swap_a).raw, VfsUri::local(&swap_b).raw],
                mask: "[C]".to_string(),
                find: String::new(),
                replace: String::new(),
                case_sensitive: false,
                counter_start: 1,
                counter_step: 1,
                counter_pad: 1,
                case_mode: RenameCaseMode::Unchanged,
                strip_accents: false,
            },
            &snaps_dir,
        )
        .unwrap();
        assert!(files_dir.join("1").exists());
        assert!(files_dir.join("2").exists());
        assert!(!swap_a.exists());

        let snaps = list_rename_snapshots(&snaps_dir).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].id, snap.id);

        let reverted = undo_rename_snapshot(&snap.id, &snaps_dir).unwrap();
        assert_eq!(reverted, 2);
        assert_eq!(fs::read(&swap_a).unwrap(), b"ALPHA");
        assert_eq!(fs::read(&swap_b).unwrap(), b"BETA");
        assert!(list_rename_snapshots(&snaps_dir).unwrap().is_empty());

        let _ = fs::remove_dir_all(&base);
    }
}
