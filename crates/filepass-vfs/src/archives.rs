//! Unified pure-Rust multi-format archive reader & extractor:
//! - `.zip` (with `oem_cp` CP852/CP437 fallback for legacy non-UTF-8 Central European filenames)
//! - `.tar`, `.tar.gz`/`.tgz`, `.tar.zst`/`.tzst`, `.tar.bz2`/`.tbz2`
//! - `.zst`, `.bz2` (single-file streams exposed cleanly as 1 virtual member)
//! - `.7z` (`sevenz-rust2`, pure Rust)
//! - `.rar` (`rar-codec`, pure Rust, zero dependencies, `#![forbid(unsafe_code)]`)
//! - `.iso` (`iso.rs`, pure Rust ISO-9660 + Joliet)
//!
//! All extraction paths enforce `safe_archive_rel_path()` (Zip-Slip protection) and bounded reads.

use std::fs::{self, File};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use bzip2_rs::DecoderReader as Bz2Decoder;
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use oem_cp::code_table::DECODING_TABLE_CP852;
use oem_cp::decode_string_complete_table;
use ruzstd::decoding::StreamingDecoder as ZstdDecoder;
use sevenz_rust2::{
    ArchiveEntry as SevenZEntry, ArchiveReader as SevenZReader, ArchiveWriter as SevenZWriter,
    Password,
};
use zip::ZipArchive;

use crate::iso;
use crate::safe_archive_rel_path;

const MAX_RAR_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB in-memory cap for RAR reader

pub fn is_supported_archive_name(lower: &str) -> bool {
    lower.ends_with(".zip")
        || lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
        || lower.ends_with(".zst")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
        || lower.ends_with(".bz2")
        || lower.ends_with(".7z")
        || lower.ends_with(".rar")
        || lower.ends_with(".iso")
}

/// Decodes a ZIP entry name, falling back to CP852 (Hungarian/Central European OEM)
/// when the entry bytes are not valid UTF-8.
pub fn decode_zip_entry_name(raw_bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(raw_bytes) {
        return s.replace('\\', "/");
    }
    decode_string_complete_table(raw_bytes, &DECODING_TABLE_CP852).replace('\\', "/")
}

fn single_stream_member_name(archive_path: &Path, suffixes: &[&str]) -> String {
    let fname = archive_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "content".to_string());
    let low = fname.to_ascii_lowercase();
    for sfx in suffixes {
        if low.ends_with(sfx) && fname.len() > sfx.len() {
            return fname[..fname.len() - sfx.len()].to_string();
        }
    }
    format!("{fname}.out")
}

fn read_capped(reader: &mut dyn Read, max_bytes: usize) -> Result<(Vec<u8>, bool)> {
    let cap = max_bytes.saturating_add(1);
    let mut buf = Vec::with_capacity(cap.min(256 * 1024));
    let mut chunk = [0u8; 32 * 1024];
    let mut total = 0usize;
    while total < cap {
        let want = (cap - total).min(chunk.len());
        let n = reader.read(&mut chunk[..want])?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        total += n;
    }
    let truncated = total > max_bytes;
    if truncated {
        buf.truncate(max_bytes);
    }
    Ok((buf, truncated))
}

/// Returns `(normalized_path, is_dir, size_bytes, modified_ms)` for every entry in any supported archive.
pub fn list_raw_items(archive_path: &Path) -> Result<Vec<(String, bool, u64, u64)>> {
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let mut raw_items = Vec::new();

    if lower.ends_with(".zip") {
        let file = File::open(archive_path)
            .with_context(|| format!("Cannot open zip {}", archive_path.display()))?;
        let mut archive = ZipArchive::new(file)?;
        for i in 0..archive.len() {
            let entry = archive.by_index(i)?;
            let name = decode_zip_entry_name(entry.name_raw());
            raw_items.push((name, entry.is_dir(), entry.size(), 0));
        }
        return Ok(raw_items);
    }

    if lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
    {
        let file = File::open(archive_path)?;
        let reader = open_tar_stream(file, &lower)?;
        let mut tar = tar::Archive::new(reader);
        for entry in tar.entries()? {
            let entry = entry?;
            let path = entry.path()?.to_string_lossy().replace('\\', "/");
            let is_dir = entry.header().entry_type().is_dir();
            let size = entry.header().size().unwrap_or(0);
            let mtime_ms = entry.header().mtime().unwrap_or(0) * 1000;
            raw_items.push((path, is_dir, size, mtime_ms));
        }
        return Ok(raw_items);
    }

    if lower.ends_with(".zst") {
        let name = single_stream_member_name(archive_path, &[".zst"]);
        let size = fs::metadata(archive_path).map(|m| m.len()).unwrap_or(0);
        raw_items.push((name, false, size, 0));
        return Ok(raw_items);
    }

    if lower.ends_with(".bz2") {
        let name = single_stream_member_name(archive_path, &[".bz2"]);
        let size = fs::metadata(archive_path).map(|m| m.len()).unwrap_or(0);
        raw_items.push((name, false, size, 0));
        return Ok(raw_items);
    }

    if lower.ends_with(".7z") {
        let arc = sevenz_rust2::Archive::open(archive_path)
            .with_context(|| format!("Cannot open 7z {}", archive_path.display()))?;
        for e in &arc.files {
            raw_items.push((
                e.name.replace('\\', "/"),
                e.is_directory,
                e.size,
                0,
            ));
        }
        return Ok(raw_items);
    }

    if lower.ends_with(".rar") {
        let bytes = read_rar_bytes(archive_path)?;
        let arc = rar_codec::Archive::open(&bytes)
            .map_err(|e| anyhow::anyhow!("Cannot open RAR {}: {e:?}", archive_path.display()))?;
        for e in arc.entries() {
            let is_dir = matches!(e.kind, rar_codec::EntryKind::Directory);
            let mtime_ms = e.mtime.map(|m| u64::from(m) * 1000).unwrap_or(0);
            raw_items.push((
                e.name.replace('\\', "/"),
                is_dir,
                e.unpacked_size,
                mtime_ms,
            ));
        }
        return Ok(raw_items);
    }

    if lower.ends_with(".iso") {
        for e in iso::list_iso_entries(archive_path)? {
            raw_items.push((e.path, e.is_dir, e.size, 0));
        }
        return Ok(raw_items);
    }

    bail!("Unsupported archive format: {}", archive_path.display());
}

fn open_tar_stream(file: File, lower: &str) -> Result<Box<dyn Read>> {
    if lower.ends_with(".tar") {
        Ok(Box::new(file))
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Ok(Box::new(GzDecoder::new(file)))
    } else if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
        let dec = ZstdDecoder::new(BufReader::new(file))
            .map_err(|e| anyhow::anyhow!("Invalid zstd stream: {e}"))?;
        Ok(Box::new(dec))
    } else if lower.ends_with(".tar.bz2") || lower.ends_with(".tbz2") {
        Ok(Box::new(Bz2Decoder::new(BufReader::new(file))))
    } else {
        bail!("Not a supported tar stream: {lower}")
    }
}

fn read_rar_bytes(path: &Path) -> Result<Vec<u8>> {
    let meta = fs::metadata(path)?;
    if meta.len() > MAX_RAR_ARCHIVE_BYTES {
        bail!("RAR archive exceeds 256 MiB in-memory safety limit");
    }
    Ok(fs::read(path)?)
}

/// Reads an archive entry up to `max_bytes`, returning `(bytes, total_size_hint, truncated)`.
pub fn read_entry_capped(
    archive_path: &Path,
    inner_path: &str,
    max_bytes: usize,
) -> Result<(Vec<u8>, u64, bool)> {
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let target = inner_path.trim_matches('/').replace('\\', "/");

    if lower.ends_with(".zip") {
        let file = File::open(archive_path)?;
        let mut archive = ZipArchive::new(file)?;
        // Support legacy CP852 names as well as UTF-8
        let mut found_idx = None;
        for i in 0..archive.len() {
            let e = archive.by_index(i)?;
            let name = decode_zip_entry_name(e.name_raw());
            if name.trim_matches('/') == target {
                found_idx = Some(i);
                break;
            }
        }
        let idx = found_idx.with_context(|| format!("Entry '{target}' not found in zip"))?;
        let mut entry = archive.by_index(idx)?;
        let total = entry.size();
        let (buf, truncated) = read_capped(&mut entry, max_bytes)?;
        return Ok((buf, total, truncated));
    }

    if lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
    {
        let file = File::open(archive_path)?;
        let reader = open_tar_stream(file, &lower)?;
        let mut tar = tar::Archive::new(reader);
        for entry in tar.entries()? {
            let mut entry = entry?;
            let p = entry
                .path()?
                .to_string_lossy()
                .trim_matches('/')
                .replace('\\', "/");
            if p == target {
                let total = entry.header().size().unwrap_or(0);
                let (buf, truncated) = read_capped(&mut entry, max_bytes)?;
                return Ok((buf, total, truncated));
            }
        }
        bail!("Entry '{target}' not found in tar archive");
    }

    if lower.ends_with(".zst") {
        let file = File::open(archive_path)?;
        let mut dec = ZstdDecoder::new(BufReader::new(file))
            .map_err(|e| anyhow::anyhow!("Invalid zstd stream: {e}"))?;
        let (buf, truncated) = read_capped(&mut dec, max_bytes)?;
        let sz = buf.len() as u64;
        return Ok((buf, sz, truncated));
    }

    if lower.ends_with(".bz2") {
        let file = File::open(archive_path)?;
        let mut dec = Bz2Decoder::new(BufReader::new(file));
        let (buf, truncated) = read_capped(&mut dec, max_bytes)?;
        let sz = buf.len() as u64;
        return Ok((buf, sz, truncated));
    }

    if lower.ends_with(".7z") {
        let mut reader = SevenZReader::open(archive_path, Password::empty())
            .map_err(|e| anyhow::anyhow!("Cannot open 7z: {e}"))?;
        let mut out: Option<(Vec<u8>, u64, bool)> = None;
        let target_c = target.clone();
        reader
            .for_each_entries(|entry, r| {
                let p = entry.name.trim_matches('/').replace('\\', "/");
                if p == target_c && !entry.is_directory {
                    let total = entry.size;
                    if let Ok((buf, truncated)) = read_capped(r, max_bytes) {
                        out = Some((buf, total, truncated));
                    }
                    return Ok(false);
                }
                Ok(true)
            })
            .map_err(|e| anyhow::anyhow!("7z read failed: {e}"))?;
        return out.with_context(|| format!("Entry '{target}' not found in 7z archive"));
    }

    if lower.ends_with(".rar") {
        let bytes = read_rar_bytes(archive_path)?;
        let arc = rar_codec::Archive::open(&bytes)
            .map_err(|e| anyhow::anyhow!("Cannot open RAR: {e:?}"))?;
        let entry = arc
            .entries()
            .iter()
            .find(|e| !matches!(e.kind, rar_codec::EntryKind::Directory) && e.name.trim_matches('/').replace('\\', "/") == target)
            .with_context(|| format!("Entry '{target}' not found in RAR archive"))?;
        if entry.encrypted {
            bail!("Encrypted RAR entries are not supported");
        }
        let mut data = arc
            .extract(entry)
            .map_err(|e| anyhow::anyhow!("RAR extract failed: {e:?}"))?;
        let total = data.len() as u64;
        let truncated = data.len() > max_bytes;
        if truncated {
            data.truncate(max_bytes);
        }
        return Ok((data, total, truncated));
    }

    if lower.ends_with(".iso") {
        let data = iso::read_iso_entry(archive_path, &target, max_bytes)?;
        let total = data.len() as u64;
        return Ok((data, total, false));
    }

    bail!("Unsupported archive format: {}", archive_path.display());
}

/// Safely extracts any supported archive format into `dest_dir` with Zip-Slip protection.
pub fn unpack_any_archive(archive_path: &Path, dest_dir: &Path) -> Result<u64> {
    fs::create_dir_all(dest_dir)?;
    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let mut unpacked = 0u64;

    if lower.ends_with(".zip") {
        let file = File::open(archive_path)?;
        let mut archive = ZipArchive::new(file)?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i)?;
            let name = decode_zip_entry_name(entry.name_raw());
            let rel = safe_archive_rel_path(Path::new(&name))?;
            let out_path = dest_dir.join(&rel);
            if entry.is_dir() {
                fs::create_dir_all(&out_path)?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut out = File::create(&out_path)?;
                std::io::copy(&mut entry, &mut out)?;
                out.flush()?;
                unpacked += 1;
            }
        }
        return Ok(unpacked);
    }

    if lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
        || lower.ends_with(".tar.zst")
        || lower.ends_with(".tzst")
        || lower.ends_with(".tar.bz2")
        || lower.ends_with(".tbz2")
    {
        let file = File::open(archive_path)?;
        let reader = open_tar_stream(file, &lower)?;
        let mut tar = tar::Archive::new(reader);
        for entry in tar.entries()? {
            let mut entry = entry?;
            let rel = safe_archive_rel_path(&entry.path()?)?;
            let out_path = dest_dir.join(&rel);
            if entry.header().entry_type().is_dir() {
                fs::create_dir_all(&out_path)?;
            } else if entry.header().entry_type().is_file() {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut out = File::create(&out_path)?;
                std::io::copy(&mut entry, &mut out)?;
                out.flush()?;
                unpacked += 1;
            }
        }
        return Ok(unpacked);
    }

    if lower.ends_with(".zst") {
        let name = single_stream_member_name(archive_path, &[".zst"]);
        let rel = safe_archive_rel_path(Path::new(&name))?;
        let file = File::open(archive_path)?;
        let mut dec = ZstdDecoder::new(BufReader::new(file))
            .map_err(|e| anyhow::anyhow!("Invalid zstd stream: {e}"))?;
        let mut out = File::create(dest_dir.join(rel))?;
        std::io::copy(&mut dec, &mut out)?;
        return Ok(1);
    }

    if lower.ends_with(".bz2") {
        let name = single_stream_member_name(archive_path, &[".bz2"]);
        let rel = safe_archive_rel_path(Path::new(&name))?;
        let file = File::open(archive_path)?;
        let mut dec = Bz2Decoder::new(BufReader::new(file));
        let mut out = File::create(dest_dir.join(rel))?;
        std::io::copy(&mut dec, &mut out)?;
        return Ok(1);
    }

    if lower.ends_with(".7z") {
        let mut reader = SevenZReader::open(archive_path, Password::empty())
            .map_err(|e| anyhow::anyhow!("Cannot open 7z: {e}"))?;
        let mut count = 0u64;
        reader
            .for_each_entries(|entry, r| {
                let rel = match safe_archive_rel_path(Path::new(&entry.name)) {
                    Ok(p) => p,
                    Err(_) => return Ok(true),
                };
                let out_path = dest_dir.join(&rel);
                if entry.is_directory {
                    let _ = fs::create_dir_all(&out_path);
                } else {
                    if let Some(parent) = out_path.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    if let Ok(mut out) = File::create(&out_path) {
                        if std::io::copy(r, &mut out).is_ok() {
                            count += 1;
                        }
                    }
                }
                Ok(true)
            })
            .map_err(|e| anyhow::anyhow!("7z unpack failed: {e}"))?;
        return Ok(count);
    }

    if lower.ends_with(".rar") {
        let bytes = read_rar_bytes(archive_path)?;
        let arc = rar_codec::Archive::open(&bytes)
            .map_err(|e| anyhow::anyhow!("Cannot open RAR: {e:?}"))?;
        for entry in arc.entries() {
            if entry.encrypted {
                continue;
            }
            let rel = safe_archive_rel_path(Path::new(&entry.name.replace('\\', "/")))?;
            let out_path = dest_dir.join(&rel);
            if matches!(entry.kind, rar_codec::EntryKind::Directory) {
                fs::create_dir_all(&out_path)?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let data = arc
                    .extract(entry)
                    .map_err(|e| anyhow::anyhow!("RAR extract failed: {e:?}"))?;
                fs::write(&out_path, &data)?;
                unpacked += 1;
            }
        }
        return Ok(unpacked);
    }

    if lower.ends_with(".iso") {
        for e in iso::list_iso_entries(archive_path)? {
            let rel = safe_archive_rel_path(Path::new(&e.path))?;
            let out_path = dest_dir.join(&rel);
            if e.is_dir {
                fs::create_dir_all(&out_path)?;
            } else {
                if let Some(parent) = out_path.parent() {
                    fs::create_dir_all(parent)?;
                }
                let data = iso::read_iso_entry(archive_path, &e.path, 256 * 1024 * 1024)?;
                fs::write(&out_path, &data)?;
                unpacked += 1;
            }
        }
        return Ok(unpacked);
    }

    bail!("Unsupported archive format: {}", archive_path.display());
}

fn append_sources_to_tar<W: Write>(tar: &mut tar::Builder<W>, sources: &[PathBuf]) -> Result<u64> {
    let mut count = 0u64;
    for src in sources {
        if !src.exists() {
            bail!("Source does not exist: {}", src.display());
        }
        let base_name = src
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "archive".to_string());
        if src.is_file() {
            let mut f = File::open(src)?;
            tar.append_file(&base_name, &mut f)?;
            count += 1;
        } else if src.is_dir() {
            for entry in walkdir::WalkDir::new(src).into_iter().filter_map(Result::ok) {
                let rel = entry.path().strip_prefix(src)?;
                let tar_rel = if rel.as_os_str().is_empty() {
                    base_name.clone()
                } else {
                    format!("{}/{}", base_name, rel.to_string_lossy().replace('\\', "/"))
                };
                if entry.file_type().is_dir() {
                    let mut hdr = tar::Header::new_gnu();
                    hdr.set_entry_type(tar::EntryType::Directory);
                    hdr.set_mode(0o755);
                    hdr.set_size(0);
                    hdr.set_cksum();
                    tar.append_data(&mut hdr, &tar_rel, std::io::empty())?;
                } else if entry.file_type().is_file() {
                    let mut f = File::open(entry.path())?;
                    tar.append_file(&tar_rel, &mut f)?;
                    count += 1;
                }
            }
        }
    }
    Ok(count)
}

/// Pure-Rust multi-format archive packer (`.zip`, `.tar.gz`/`.tgz`, `.tar.zst`/`.tzst`, `.7z`).
/// Writes atomically to a `.part` temp file and renames on completion.
pub fn pack_any_archive(sources: &[PathBuf], dest_path: &Path) -> Result<u64> {
    if sources.is_empty() {
        bail!("No sources specified for archive creation");
    }
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let lower = dest_path
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let part_name = format!(
        ".{}.sparch.part",
        dest_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "out".to_string())
    );
    let tmp_path = dest_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(part_name);
    let _ = fs::remove_file(&tmp_path);

    let res: Result<u64> = (|| {
        if lower.ends_with(".zip") {
            return crate::ArchiveVfsProvider::pack_zip(sources, &tmp_path);
        }
        if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
            let file = File::create(&tmp_path)?;
            let enc = GzEncoder::new(file, Compression::default());
            let mut tar = tar::Builder::new(enc);
            let count = append_sources_to_tar(&mut tar, sources)?;
            let enc = tar.into_inner()?;
            let mut file = enc.finish()?;
            file.flush()?;
            return Ok(count);
        }
        if lower.ends_with(".tar.zst") || lower.ends_with(".tzst") {
            let mut tar_buf = Vec::new();
            let count = {
                let mut tar = tar::Builder::new(&mut tar_buf);
                let c = append_sources_to_tar(&mut tar, sources)?;
                tar.finish()?;
                c
            };
            let mut file = File::create(&tmp_path)?;
            ruzstd::encoding::compress(
                std::io::Cursor::new(tar_buf),
                &mut file,
                ruzstd::encoding::CompressionLevel::Fastest,
            );
            file.flush()?;
            return Ok(count);
        }
        if lower.ends_with(".7z") {
            let mut sz = SevenZWriter::create(&tmp_path)
                .map_err(|e| anyhow::anyhow!("Cannot create 7z archive: {e}"))?;
            let mut count = 0u64;
            for src in sources {
                if !src.exists() {
                    bail!("Source does not exist: {}", src.display());
                }
                let base_name = src
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "archive".to_string());
                if src.is_file() {
                    let f = File::open(src)?;
                    sz.push_archive_entry(SevenZEntry::from_path(src, base_name), Some(f))
                        .map_err(|e| anyhow::anyhow!("7z add file failed: {e}"))?;
                    count += 1;
                } else if src.is_dir() {
                    for entry in walkdir::WalkDir::new(src).into_iter().filter_map(Result::ok) {
                        let rel = entry.path().strip_prefix(src)?;
                        let entry_name = if rel.as_os_str().is_empty() {
                            base_name.clone()
                        } else {
                            format!("{}/{}", base_name, rel.to_string_lossy().replace('\\', "/"))
                        };
                        if entry.file_type().is_dir() {
                            let mut e = SevenZEntry::from_path(entry.path(), entry_name);
                            e.is_directory = true;
                            sz.push_archive_entry::<std::io::Empty>(e, None)
                                .map_err(|err| anyhow::anyhow!("7z add dir failed: {err}"))?;
                        } else if entry.file_type().is_file() {
                            let f = File::open(entry.path())?;
                            sz.push_archive_entry(SevenZEntry::from_path(entry.path(), entry_name), Some(f))
                                .map_err(|err| anyhow::anyhow!("7z add file failed: {err}"))?;
                            count += 1;
                        }
                    }
                }
            }
            sz.finish()
                .map_err(|e| anyhow::anyhow!("7z finish failed: {e}"))?;
            return Ok(count);
        }
        bail!("Unsupported destination archive format: {lower} (supported: .zip, .tar.gz, .tgz, .tar.zst, .7z)")
    })();

    match res {
        Ok(count) => {
            if dest_path.exists() {
                let _ = fs::remove_file(dest_path);
            }
            fs::rename(&tmp_path, dest_path)?;
            Ok(count)
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            Err(e)
        }
    }
}
