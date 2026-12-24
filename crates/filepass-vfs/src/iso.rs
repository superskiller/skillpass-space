//! Pure-Rust bounded ISO-9660 (+ Joliet UTF-16BE Supplementary Volume Descriptor) reader.
//! Zero external dependencies, strict bounds checks, recursion depth cap <= 32.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use anyhow::{Context, Result, bail};

const SECTOR_SIZE: u64 = 2048;
const MAX_DEPTH: usize = 32;
const MAX_ENTRIES: usize = 20_000;

#[derive(Debug, Clone)]
pub struct IsoEntry {
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub extent_lba: u32,
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let b: [u8; 4] = buf.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(b))
}

fn read_sector(f: &mut File, lba: u32) -> Result<[u8; 2048]> {
    let mut buf = [0u8; 2048];
    f.seek(SeekFrom::Start(u64::from(lba) * SECTOR_SIZE))?;
    f.read_exact(&mut buf)?;
    Ok(buf)
}

fn decode_iso_name(raw: &[u8], joliet: bool) -> String {
    let s = if joliet {
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        raw.iter()
            .map(|&b| if b.is_ascii() { b as char } else { char::from(b) })
            .collect()
    };
    // Strip ISO-9660 version suffix `;1`
    let stripped = s.split(';').next().unwrap_or(&s).trim_end_matches('.');
    stripped.trim().to_string()
}

fn is_joliet_escape(esc: &[u8]) -> bool {
    if esc.len() < 3 {
        return false;
    }
    matches!(&esc[..3], [0x25, 0x2F, 0x40] | [0x25, 0x2F, 0x43] | [0x25, 0x2F, 0x45])
}

fn find_root_record(f: &mut File) -> Result<(u32, u32, bool)> {
    let mut pvd_root: Option<(u32, u32)> = None;
    let mut joliet_root: Option<(u32, u32)> = None;

    for lba in 16u32..48u32 {
        let Ok(sec) = read_sector(f, lba) else {
            break;
        };
        if &sec[1..6] != b"CD001" {
            break;
        }
        let vtype = sec[0];
        if vtype == 255 {
            break;
        }
        if vtype == 1 && pvd_root.is_none() {
            // Root Directory Record starts at byte 156 (34 bytes)
            let extent = read_u32_le(&sec, 156 + 2).unwrap_or(0);
            let data_len = read_u32_le(&sec, 156 + 10).unwrap_or(0);
            pvd_root = Some((extent, data_len));
        } else if vtype == 2 && is_joliet_escape(&sec[88..91]) && joliet_root.is_none() {
            let extent = read_u32_le(&sec, 156 + 2).unwrap_or(0);
            let data_len = read_u32_le(&sec, 156 + 10).unwrap_or(0);
            joliet_root = Some((extent, data_len));
        }
    }

    if let Some((e, l)) = joliet_root {
        Ok((e, l, true))
    } else if let Some((e, l)) = pvd_root {
        Ok((e, l, false))
    } else {
        bail!("Not a valid ISO-9660 image (missing CD001 volume descriptor)")
    }
}

fn walk_dir(
    f: &mut File,
    extent: u32,
    data_len: u32,
    prefix: &str,
    joliet: bool,
    depth: usize,
    out: &mut Vec<IsoEntry>,
) -> Result<()> {
    if depth > MAX_DEPTH || out.len() >= MAX_ENTRIES || data_len == 0 {
        return Ok(());
    }
    let capped_len = (data_len as usize).min(4 * 1024 * 1024);
    let mut buf = vec![0u8; capped_len];
    f.seek(SeekFrom::Start(u64::from(extent) * SECTOR_SIZE))?;
    f.read_exact(&mut buf)?;

    let mut pos = 0usize;
    let mut subdirs: Vec<(String, u32, u32)> = Vec::new();
    while pos < buf.len() && out.len() < MAX_ENTRIES {
        let rec_len = buf[pos] as usize;
        if rec_len == 0 {
            // Skip to next 2048-byte sector boundary
            let next_sec = ((pos / SECTOR_SIZE as usize) + 1) * SECTOR_SIZE as usize;
            if next_sec <= pos || next_sec >= buf.len() {
                break;
            }
            pos = next_sec;
            continue;
        }
        if rec_len < 34 || pos + rec_len > buf.len() {
            break;
        }
        let rec = &buf[pos..pos + rec_len];
        let id_len = rec[32] as usize;
        if 33 + id_len > rec_len {
            pos += rec_len;
            continue;
        }
        let id_bytes = &rec[33..33 + id_len];
        // Skip `.` (0x00) and `..` (0x01)
        if id_bytes == [0x00] || id_bytes == [0x01] {
            pos += rec_len;
            continue;
        }
        let child_extent = read_u32_le(rec, 2).unwrap_or(0);
        let child_size = read_u32_le(rec, 10).unwrap_or(0);
        let flags = rec[25];
        let is_dir = (flags & 0x02) != 0;
        let name = decode_iso_name(id_bytes, joliet);
        if !name.is_empty() && name != "." && name != ".." {
            let full = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            out.push(IsoEntry {
                path: full.clone(),
                is_dir,
                size: u64::from(child_size),
                extent_lba: child_extent,
            });
            if is_dir && child_extent != extent {
                subdirs.push((full, child_extent, child_size));
            }
        }
        pos += rec_len;
    }

    for (sub_prefix, sub_ext, sub_len) in subdirs {
        walk_dir(f, sub_ext, sub_len, &sub_prefix, joliet, depth + 1, out)?;
    }
    Ok(())
}

pub fn list_iso_entries(path: &Path) -> Result<Vec<IsoEntry>> {
    let mut f = File::open(path).with_context(|| format!("Cannot open ISO {}", path.display()))?;
    let (root_ext, root_len, joliet) = find_root_record(&mut f)?;
    let mut entries = Vec::new();
    walk_dir(&mut f, root_ext, root_len, "", joliet, 0, &mut entries)?;
    Ok(entries)
}

pub fn read_iso_entry(path: &Path, inner: &str, max_bytes: usize) -> Result<Vec<u8>> {
    let target = inner.trim_matches('/').replace('\\', "/");
    let entries = list_iso_entries(path)?;
    let entry = entries
        .into_iter()
        .find(|e| !e.is_dir && e.path == target)
        .with_context(|| format!("Entry '{target}' not found in ISO"))?;
    let to_read = (entry.size as usize).min(max_bytes);
    let mut f = File::open(path)?;
    f.seek(SeekFrom::Start(u64::from(entry.extent_lba) * SECTOR_SIZE))?;
    let mut buf = vec![0u8; to_read];
    f.read_exact(&mut buf)?;
    Ok(buf)
}

#[cfg(test)]
pub(crate) fn build_minimal_test_iso(file_name: &str, payload: &[u8]) -> Vec<u8> {
    // Minimal valid ISO-9660 with PVD at LBA 16, terminator at LBA 17, root dir at LBA 18, file at LBA 19
    let mut img = vec![0u8; 20 * SECTOR_SIZE as usize];
    let pvd = 16 * SECTOR_SIZE as usize;
    img[pvd] = 1; // Primary Volume Descriptor
    img[pvd + 1..pvd + 6].copy_from_slice(b"CD001");
    img[pvd + 6] = 1; // Version
    // Root directory record at offset 156 (34 bytes)
    let rr = pvd + 156;
    img[rr] = 34;
    img[rr + 2..rr + 6].copy_from_slice(&18u32.to_le_bytes());
    img[rr + 6..rr + 10].copy_from_slice(&18u32.to_be_bytes());
    img[rr + 10..rr + 14].copy_from_slice(&2048u32.to_le_bytes());
    img[rr + 14..rr + 18].copy_from_slice(&2048u32.to_be_bytes());
    img[rr + 25] = 0x02; // directory
    img[rr + 32] = 1;
    img[rr + 33] = 0x00; // `.`

    let term = 17 * SECTOR_SIZE as usize;
    img[term] = 255;
    img[term + 1..term + 6].copy_from_slice(b"CD001");
    img[term + 6] = 1;

    let rdir = 18 * SECTOR_SIZE as usize;
    let id = format!("{};1", file_name.to_ascii_uppercase());
    let id_b = id.as_bytes();
    let rec_len = 33 + id_b.len() + usize::from(id_b.len().is_multiple_of(2));
    img[rdir] = rec_len as u8;
    img[rdir + 2..rdir + 6].copy_from_slice(&19u32.to_le_bytes());
    img[rdir + 6..rdir + 10].copy_from_slice(&19u32.to_be_bytes());
    img[rdir + 10..rdir + 14].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    img[rdir + 14..rdir + 18].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    img[rdir + 25] = 0x00; // regular file
    img[rdir + 32] = id_b.len() as u8;
    img[rdir + 33..rdir + 33 + id_b.len()].copy_from_slice(id_b);

    let foff = 19 * SECTOR_SIZE as usize;
    img[foff..foff + payload.len()].copy_from_slice(payload);
    img
}
