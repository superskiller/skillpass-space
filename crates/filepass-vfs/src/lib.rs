use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result, bail};
use filepass_core::{
    EntryBadges, FileEntry, ListDirResponse, PreviewPayload, VfsScheme, VfsUri, VolumeInfo,
    VolumeKind,
};
use flate2::read::GzDecoder;
use sysinfo::Disks;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const PREVIEW_MAX_BYTES: usize = 256 * 1024;
const DEFAULT_RAW_MAX_BYTES: usize = 20 * 1024 * 1024;

fn is_hidden_entry(name: &str, _path: Option<&Path>) -> bool {
    name.starts_with('.')
}

pub fn mime_type_for_name(name: &str) -> String {
    let ext = extension_of(name, false);
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "json" => "application/json; charset=utf-8",
        "md" | "markdown" => "text/markdown; charset=utf-8",
        "txt" | "log" | "rs" | "ts" | "tsx" | "js" | "jsx" | "css" | "html" | "xml" | "yaml"
        | "yml" | "toml" | "ini" | "sh" | "ps1" | "py" | "sql" | "csv" | "tsv" => {
            "text/plain; charset=utf-8"
        }
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub fn is_supported_archive(path: &Path) -> bool {
    let lower = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    lower.ends_with(".zip")
        || lower.ends_with(".tar")
        || lower.ends_with(".tar.gz")
        || lower.ends_with(".tgz")
}

fn system_time_to_ms(st: Option<std::time::SystemTime>) -> u64 {
    st.and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn extension_of(name: &str, is_dir: bool) -> String {
    if is_dir {
        return String::new();
    }
    Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn home_dir_opt() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| p.exists())
}

/// Lists mounted physical/logical volumes plus quick home entry (desktop / Linux / macOS / Windows).
#[cfg(not(target_os = "android"))]
pub fn list_volumes() -> Vec<VolumeInfo> {
    let disks = Disks::new_with_refreshed_list();
    let mut volumes = Vec::new();
    let mut seen_mounts = BTreeSet::new();

    if let Some(home) = home_dir_opt() {
        let mount_str = home.to_string_lossy().to_string();
        seen_mounts.insert(mount_str.clone());
        volumes.push(VolumeInfo {
            id: "home".to_string(),
            label: "Saját mappa".to_string(),
            mount_path: mount_str,
            uri: VfsUri::local(&home).raw,
            kind: VolumeKind::LocalDisk,
            fs_type: "home".to_string(),
            total_bytes: 0,
            available_bytes: 0,
            is_online: true,
            is_removable: false,
        });
    }

    for (idx, disk) in disks.iter().enumerate() {
        let mount = disk.mount_point().to_path_buf();
        let mount_str = mount.to_string_lossy().to_string();
        if mount_str.is_empty() || !seen_mounts.insert(mount_str.clone()) {
            continue;
        }
        // Skip pseudo/system/duplicate mounts across desktop OSes
        #[cfg(target_os = "macos")]
        if mount_str.starts_with("/System/Volumes/") {
            continue;
        }
        #[cfg(target_os = "linux")]
        if mount_str.starts_with("/snap/")
            || mount_str.starts_with("/var/snap")
            || mount_str.starts_with("/sys")
            || mount_str.starts_with("/proc")
            || mount_str.starts_with("/boot")
            || mount_str.starts_with("/run/credentials")
        {
            continue;
        }

        let name_raw = disk.name().to_string_lossy().trim().to_string();
        let label = if !name_raw.is_empty() {
            name_raw
        } else if mount_str == "/" {
            "Rendszerlemez (/)".to_string()
        } else {
            mount_str.clone()
        };

        let is_ext = disk.is_removable()
            || mount_str.starts_with("/Volumes/")
            || mount_str.starts_with("/media/")
            || mount_str.starts_with("/run/media/");
        let kind = if is_ext {
            VolumeKind::RemovableUsb
        } else {
            VolumeKind::LocalDisk
        };

        volumes.push(VolumeInfo {
            id: format!("disk-{idx}"),
            label,
            mount_path: mount_str,
            uri: VfsUri::local(&mount).raw,
            kind,
            fs_type: disk.file_system().to_string_lossy().to_string(),
            total_bytes: disk.total_space(),
            available_bytes: disk.available_space(),
            is_online: true,
            is_removable: is_ext,
        });
    }

    // macOS fallback: surface every mounted volume under /Volumes (excluding symlink to /)
    #[cfg(target_os = "macos")]
    if let Ok(rd) = fs::read_dir("/Volumes") {
        for (i, entry) in rd.flatten().enumerate() {
            let p = entry.path();
            let mount_str = p.to_string_lossy().to_string();
            if seen_mounts.contains(&mount_str) {
                continue;
            }
            if fs::read_link(&p).is_ok_and(|t| t == Path::new("/")) {
                continue;
            }
            if !entry.file_type().is_ok_and(|ft| ft.is_dir()) {
                continue;
            }
            seen_mounts.insert(mount_str.clone());
            let label = entry.file_name().to_string_lossy().to_string();
            let matching_disk = disks
                .iter()
                .find(|d| d.mount_point() == p.as_path());
            volumes.push(VolumeInfo {
                id: format!("macos-vol-{i}"),
                label,
                mount_path: mount_str,
                uri: VfsUri::local(&p).raw,
                kind: VolumeKind::RemovableUsb,
                fs_type: matching_disk
                    .map(|d| d.file_system().to_string_lossy().to_string())
                    .unwrap_or_else(|| "external".to_string()),
                total_bytes: matching_disk.map(|d| d.total_space()).unwrap_or(0),
                available_bytes: matching_disk.map(|d| d.available_space()).unwrap_or(0),
                is_online: true,
                is_removable: true,
            });
        }
    }

    // Linux desktop fallback: check /media/$USER and /run/media/$USER for removable USB mounts
    #[cfg(target_os = "linux")]
    if let Ok(user) = std::env::var("USER") {
        for base in [
            PathBuf::from("/media").join(&user),
            PathBuf::from("/run/media").join(&user),
        ] {
            if let Ok(rd) = fs::read_dir(&base) {
                for (i, entry) in rd.flatten().enumerate() {
                    let p = entry.path();
                    let mount_str = p.to_string_lossy().to_string();
                    if !p.is_dir() || !seen_mounts.insert(mount_str.clone()) {
                        continue;
                    }
                    let label = entry.file_name().to_string_lossy().to_string();
                    volumes.push(VolumeInfo {
                        id: format!("linux-ext-{i}"),
                        label,
                        mount_path: mount_str,
                        uri: VfsUri::local(&p).raw,
                        kind: VolumeKind::RemovableUsb,
                        fs_type: "external".to_string(),
                        total_bytes: 0,
                        available_bytes: 0,
                        is_online: true,
                        is_removable: true,
                    });
                }
            }
        }
    }

    volumes
}

/// Lists clean user-facing storage roots on Android (internal + external USB/SD via StorageManager).
#[cfg(target_os = "android")]
pub fn list_volumes() -> Vec<VolumeInfo> {
    let disks = Disks::new_with_refreshed_list();
    let (storage_total, storage_avail) = disks
        .iter()
        .find(|d| {
            let mp = d.mount_point().to_string_lossy();
            mp == "/storage/emulated/0" || mp == "/storage/emulated" || mp == "/data"
        })
        .or_else(|| disks.iter().max_by_key(|d| d.total_space()))
        .map(|d| (d.total_space(), d.available_space()))
        .unwrap_or((0, 0));

    let mobile_home = std::env::var_os("FILEPASS_MOBILE_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("FILEPASS_CONFIG_DIR")
                .map(PathBuf::from)
                .and_then(|p| p.parent().map(|pp| pp.join("SkillPassFiles")))
        });
    if let Some(ref mh) = mobile_home {
        let _ = fs::create_dir_all(mh);
    }

    let internal_root = PathBuf::from("/storage/emulated/0");
    let has_storage_access = fs::read_dir(&internal_root).is_ok();
    let ext_volumes = filepass_core::discover_android_external_volumes();

    let mut volumes = Vec::new();
    let push_path = |out: &mut Vec<VolumeInfo>,
                     id: &str,
                     label: &str,
                     path: &Path,
                     removable: bool,
                     tot: u64,
                     avail: u64| {
        let mount_str = path.to_string_lossy().to_string();
        out.push(VolumeInfo {
            id: id.to_string(),
            label: label.to_string(),
            mount_path: mount_str,
            uri: VfsUri::local(path).raw,
            kind: if removable {
                VolumeKind::RemovableUsb
            } else {
                VolumeKind::LocalDisk
            },
            fs_type: "android".to_string(),
            total_bytes: tot,
            available_bytes: avail,
            is_online: true,
            is_removable: removable,
        });
    };

    let push_ext = |out: &mut Vec<VolumeInfo>| {
        for (idx, ev) in ext_volumes.iter().enumerate() {
            let p = Path::new(&ev.mount_path);
            let matching_disk = disks.iter().find(|d| d.mount_point() == p);
            let tot = if ev.total_bytes > 0 {
                ev.total_bytes
            } else {
                matching_disk.map(|d| d.total_space()).unwrap_or(0)
            };
            let avail = if ev.available_bytes > 0 {
                ev.available_bytes
            } else {
                matching_disk.map(|d| d.available_space()).unwrap_or(0)
            };
            let id = if ev.uuid.is_empty() {
                format!("usb-{idx}")
            } else {
                format!("usb-{}", ev.uuid)
            };
            push_path(out, &id, &ev.label, p, true, tot, avail);
        }
    };

    if has_storage_access {
        push_path(
            &mut volumes,
            "internal",
            "Belső tárhely",
            &internal_root,
            false,
            storage_total,
            storage_avail,
        );
        // External USB/SD drives right after Internal Storage so they are immediately visible!
        push_ext(&mut volumes);
        for (id, label, sub) in [
            ("downloads", "Letöltések", "Download"),
            ("documents", "Dokumentumok", "Documents"),
            ("dcim", "Képek (DCIM)", "DCIM"),
        ] {
            let p = internal_root.join(sub);
            if p.exists() {
                push_path(&mut volumes, id, label, &p, false, 0, 0);
            }
        }
        if let Some(ref mh) = mobile_home {
            push_path(&mut volumes, "skillpass-app", "SkillPass Mappa", mh, false, 0, 0);
        }
    } else {
        // Put guaranteed-readable app workspace + external mounts first until "All Files Access" is granted
        if let Some(ref mh) = mobile_home {
            push_path(&mut volumes, "skillpass-app", "SkillPass Mappa", mh, false, 0, 0);
        }
        push_ext(&mut volumes);
        push_path(
            &mut volumes,
            "internal",
            "Belső tárhely",
            &internal_root,
            false,
            storage_total,
            storage_avail,
        );
    }

    volumes
}

pub struct VfsRouter;

impl VfsRouter {
    pub async fn list_dir(uri_str: &str, show_hidden: bool) -> Result<ListDirResponse> {
        let uri = VfsUri::parse(uri_str)?;
        match uri.scheme {
            VfsScheme::Local => {
                let path = uri
                    .as_local_path()
                    .context("Invalid local path in VfsUri")?;
                tokio::task::spawn_blocking(move || LocalFsProvider::list_dir(&path, show_hidden))
                    .await?
            }
            VfsScheme::Archive => {
                let (arch_path, inner) = uri.parse_archive_parts()?;
                tokio::task::spawn_blocking(move || {
                    ArchiveVfsProvider::list_dir(&arch_path, &inner, show_hidden)
                })
                .await?
            }
            other => bail!("VFS scheme '{}' is planned for a later phase", other.as_str()),
        }
    }

    pub async fn read_raw_bytes(uri_str: &str, max_bytes: Option<usize>) -> Result<(Vec<u8>, String)> {
        let limit = max_bytes.unwrap_or(DEFAULT_RAW_MAX_BYTES);
        let uri = VfsUri::parse(uri_str)?;
        match uri.scheme {
            VfsScheme::Local => {
                let path = uri
                    .as_local_path()
                    .context("Invalid local path in VfsUri")?;
                tokio::task::spawn_blocking(move || LocalFsProvider::read_raw(&path, limit))
                    .await?
            }
            VfsScheme::Archive => {
                let (arch_path, inner) = uri.parse_archive_parts()?;
                tokio::task::spawn_blocking(move || {
                    ArchiveVfsProvider::read_raw(&arch_path, &inner, limit)
                })
                .await?
            }
            other => bail!("Raw read for '{}' is not implemented yet", other.as_str()),
        }
    }

    pub async fn write_text(uri_str: &str, content: String) -> Result<u64> {
        let uri = VfsUri::parse(uri_str)?;
        let path = uri
            .as_local_path()
            .context("write_text currently supports local:// files")?;
        tokio::task::spawn_blocking(move || LocalFsProvider::write_text(&path, &content)).await?
    }

    pub async fn preview(uri_str: &str) -> Result<PreviewPayload> {
        let uri = VfsUri::parse(uri_str)?;
        match uri.scheme {
            VfsScheme::Local => {
                let path = uri
                    .as_local_path()
                    .context("Invalid local path in VfsUri")?;
                tokio::task::spawn_blocking(move || LocalFsProvider::preview(&path)).await?
            }
            VfsScheme::Archive => {
                let (arch_path, inner) = uri.parse_archive_parts()?;
                tokio::task::spawn_blocking(move || {
                    ArchiveVfsProvider::preview(&arch_path, &inner)
                })
                .await?
            }
            other => bail!("Preview for '{}' is not implemented yet", other.as_str()),
        }
    }

    pub async fn mkdir(parent_uri: &str, name: &str) -> Result<String> {
        let uri = VfsUri::parse(parent_uri)?;
        let parent = uri
            .as_local_path()
            .context("mkdir currently supports local:// destinations")?;
        let clean_name = sanitize_single_segment(name)?;
        let target = parent.join(&clean_name);
        tokio::task::spawn_blocking(move || {
            fs::create_dir_all(&target)
                .with_context(|| format!("Failed to create directory {}", target.display()))?;
            Ok(VfsUri::local(&target).raw)
        })
        .await?
    }

    pub async fn rename(uri_str: &str, new_name: &str) -> Result<String> {
        let uri = VfsUri::parse(uri_str)?;
        let src = uri
            .as_local_path()
            .context("rename currently supports local:// paths")?;
        let clean = sanitize_single_segment(new_name)?;
        let parent = src.parent().context("Path has no parent directory")?;
        let dst = parent.join(&clean);
        tokio::task::spawn_blocking(move || {
            if dst.exists() {
                bail!("A destination with name '{}' already exists", dst.display());
            }
            fs::rename(&src, &dst)
                .with_context(|| format!("Failed to rename {} -> {}", src.display(), dst.display()))?;
            Ok(VfsUri::local(&dst).raw)
        })
        .await?
    }

    pub async fn delete(uris: Vec<String>) -> Result<usize> {
        tokio::task::spawn_blocking(move || {
            let mut deleted = 0usize;
            for raw in uris {
                let uri = VfsUri::parse(&raw)?;
                let path = uri
                    .as_local_path()
                    .context("delete currently supports local:// paths")?;
                if path.is_dir() {
                    fs::remove_dir_all(&path)
                        .with_context(|| format!("Failed to delete dir {}", path.display()))?;
                    deleted += 1;
                } else if path.exists() {
                    fs::remove_file(&path)
                        .with_context(|| format!("Failed to delete file {}", path.display()))?;
                    deleted += 1;
                }
            }
            Ok(deleted)
        })
        .await?
    }
}

fn sanitize_single_segment(name: &str) -> Result<String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
    {
        bail!("Invalid entry name: '{name}'");
    }
    Ok(trimmed.to_string())
}

pub struct LocalFsProvider;

impl LocalFsProvider {
    pub fn list_dir(path: &Path, show_hidden: bool) -> Result<ListDirResponse> {
        if !path.exists() {
            bail!("Directory does not exist: {}", path.display());
        }
        let (dir_path, focus_name): (&Path, Option<String>) = if path.is_dir() {
            (path, None)
        } else if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
            let fname = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .filter(|s| !s.is_empty());
            (parent, fname)
        } else {
            bail!("Path is not a directory: {}", path.display());
        };

        let mut entries = Vec::new();
        for item in fs::read_dir(dir_path)
            .with_context(|| format!("Failed to read directory {}", dir_path.display()))?
        {
            let Ok(dir_entry) = item else { continue };
            let entry_path = dir_entry.path();
            let name = dir_entry.file_name().to_string_lossy().to_string();
            if !show_hidden && is_hidden_entry(&name, Some(&entry_path)) {
                continue;
            }
            let meta = match fs::metadata(&entry_path) {
                Ok(m) => m,
                Err(_) => match fs::symlink_metadata(&entry_path) {
                    Ok(m) => m,
                    Err(_) => continue,
                },
            };

            let is_dir = meta.is_dir();
            let is_archive = !is_dir && is_supported_archive(&entry_path);
            let size = if is_dir { 0 } else { meta.len() };
            let modified_ms = system_time_to_ms(meta.modified().ok());
            let readonly = meta.permissions().readonly();
            let extension = extension_of(&name, is_dir);

            entries.push(FileEntry {
                name,
                uri: VfsUri::local(&entry_path).raw,
                path: entry_path.to_string_lossy().to_string(),
                is_dir,
                is_archive,
                size,
                modified_ms,
                extension,
                readonly,
                blake3: None,
                badges: EntryBadges::default(),
            });
        }

        sort_entries(&mut entries);

        let parent_uri = dir_path.parent().map(|p| VfsUri::local(p).raw);
        Ok(ListDirResponse {
            uri: VfsUri::local(dir_path).raw,
            parent_uri,
            entries,
            focus_name,
        })
    }

    pub fn preview(path: &Path) -> Result<PreviewPayload> {
        let meta = fs::metadata(path)
            .with_context(|| format!("Cannot stat {}", path.display()))?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        if meta.is_dir() {
            return Ok(PreviewPayload {
                uri: VfsUri::local(path).raw,
                name,
                size: 0,
                mime_hint: "inode/directory".to_string(),
                is_text: false,
                text_preview: None,
                truncated: false,
            });
        }

        let mut file = File::open(path)?;
        let mut buf = vec![0u8; PREVIEW_MAX_BYTES + 1];
        let n = file.read(&mut buf)?;
        let truncated = n > PREVIEW_MAX_BYTES;
        let slice = &buf[..n.min(PREVIEW_MAX_BYTES)];

        Ok(build_preview_payload(
            VfsUri::local(path).raw,
            name,
            meta.len(),
            slice,
            truncated,
        ))
    }

    pub fn read_raw(path: &Path, max_bytes: usize) -> Result<(Vec<u8>, String)> {
        let meta = fs::metadata(path)
            .with_context(|| format!("Cannot stat {}", path.display()))?;
        if meta.is_dir() {
            bail!("Cannot read directory as raw file: {}", path.display());
        }
        if meta.len() as usize > max_bytes {
            bail!(
                "File '{}' exceeds the {} MB raw view limit",
                path.display(),
                max_bytes / (1024 * 1024)
            );
        }
        let bytes = fs::read(path)
            .with_context(|| format!("Failed to read {}", path.display()))?;
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        Ok((bytes, mime_type_for_name(name)))
    }

    pub fn write_text(path: &Path, content: &str) -> Result<u64> {
        if path.is_dir() {
            bail!("Cannot overwrite a directory: {}", path.display());
        }
        let parent = path
            .parent()
            .context("Target file has no parent directory")?;
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
        let tmp_name = format!(
            ".filepass-edit-{}.tmp",
            system_time_to_ms(Some(std::time::SystemTime::now()))
        );
        let tmp_path = parent.join(tmp_name);
        {
            let mut f = File::create(&tmp_path)
                .with_context(|| format!("Failed to create temp file {}", tmp_path.display()))?;
            f.write_all(content.as_bytes())?;
            f.flush()?;
        }
        if let Ok(orig_meta) = fs::metadata(path) {
            let _ = fs::set_permissions(&tmp_path, orig_meta.permissions());
        }
        fs::rename(&tmp_path, path)
            .with_context(|| format!("Failed to save edited file {}", path.display()))?;
        Ok(content.len() as u64)
    }
}

fn build_preview_payload(
    uri: String,
    name: String,
    size: u64,
    bytes: &[u8],
    truncated: bool,
) -> PreviewPayload {
    let ext = extension_of(&name, false);
    let is_binary_nul = bytes.contains(&0);
    let text_preview = if !is_binary_nul {
        std::str::from_utf8(bytes).ok().map(str::to_string)
    } else {
        None
    };

    let mime_hint = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => format!("image/{ext}"),
        "pdf" => "application/pdf".to_string(),
        "zip" | "tar" | "gz" | "tgz" | "7z" => "application/archive".to_string(),
        _ if text_preview.is_some() => "text/plain".to_string(),
        _ => "application/octet-stream".to_string(),
    };

    PreviewPayload {
        uri,
        name,
        size,
        mime_hint,
        is_text: text_preview.is_some(),
        text_preview,
        truncated,
    }
}

fn sort_entries(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
}

pub struct ArchiveVfsProvider;

impl ArchiveVfsProvider {
    pub fn list_dir(archive_path: &Path, inner_dir: &str, show_hidden: bool) -> Result<ListDirResponse> {
        let lower = archive_path.to_string_lossy().to_ascii_lowercase();
        let norm_inner = inner_dir.trim_matches('/').replace('\\', "/");

        let mut raw_items: Vec<(String, bool, u64, u64)> = Vec::new();
        if lower.ends_with(".zip") {
            let file = File::open(archive_path)
                .with_context(|| format!("Cannot open zip {}", archive_path.display()))?;
            let mut archive = ZipArchive::new(file)?;
            for i in 0..archive.len() {
                let entry = archive.by_index(i)?;
                let name = entry.name().replace('\\', "/");
                raw_items.push((name, entry.is_dir(), entry.size(), 0));
            }
        } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
            let file = File::open(archive_path)?;
            let gz = GzDecoder::new(file);
            let mut tar = tar::Archive::new(gz);
            for entry in tar.entries()? {
                let entry = entry?;
                let path = entry.path()?.to_string_lossy().replace('\\', "/");
                let is_dir = entry.header().entry_type().is_dir();
                let size = entry.header().size().unwrap_or(0);
                let mtime_ms = entry.header().mtime().unwrap_or(0) * 1000;
                raw_items.push((path, is_dir, size, mtime_ms));
            }
        } else if lower.ends_with(".tar") {
            let file = File::open(archive_path)?;
            let mut tar = tar::Archive::new(file);
            for entry in tar.entries()? {
                let entry = entry?;
                let path = entry.path()?.to_string_lossy().replace('\\', "/");
                let is_dir = entry.header().entry_type().is_dir();
                let size = entry.header().size().unwrap_or(0);
                let mtime_ms = entry.header().mtime().unwrap_or(0) * 1000;
                raw_items.push((path, is_dir, size, mtime_ms));
            }
        } else {
            bail!("Unsupported archive format: {}", archive_path.display());
        }

        let prefix = if norm_inner.is_empty() {
            String::new()
        } else {
            format!("{norm_inner}/")
        };

        let mut children: BTreeMap<String, FileEntry> = BTreeMap::new();

        for (raw_name, raw_is_dir, size, modified_ms) in raw_items {
            let clean = raw_name.trim_matches('/');
            if clean.is_empty() {
                continue;
            }
            let rel = if prefix.is_empty() {
                clean
            } else if let Some(rest) = clean.strip_prefix(&prefix) {
                rest
            } else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            let first_seg = rel.split('/').next().unwrap_or(rel);
            if !show_hidden && is_hidden_entry(first_seg, None) {
                continue;
            }

            if let Some((dir_name, _rest)) = rel.split_once('/') {
                let full_inner = if norm_inner.is_empty() {
                    dir_name.to_string()
                } else {
                    format!("{norm_inner}/{dir_name}")
                };
                children
                    .entry(dir_name.to_string())
                    .or_insert_with(|| FileEntry {
                        name: dir_name.to_string(),
                        uri: VfsUri::archive(archive_path, &full_inner).raw,
                        path: full_inner,
                        is_dir: true,
                        is_archive: false,
                        size: 0,
                        modified_ms,
                        extension: String::new(),
                        readonly: true,
                        blake3: None,
                        badges: EntryBadges::default(),
                    });
            } else {
                let full_inner = if norm_inner.is_empty() {
                    rel.to_string()
                } else {
                    format!("{norm_inner}/{rel}")
                };
                let is_dir = raw_is_dir;
                children.insert(
                    rel.to_string(),
                    FileEntry {
                        name: rel.to_string(),
                        uri: VfsUri::archive(archive_path, &full_inner).raw,
                        path: full_inner,
                        is_dir,
                        is_archive: false,
                        size: if is_dir { 0 } else { size },
                        modified_ms,
                        extension: extension_of(rel, is_dir),
                        readonly: true,
                        blake3: None,
                        badges: EntryBadges::default(),
                    },
                );
            }
        }

        let mut entries: Vec<FileEntry> = children.into_values().collect();
        sort_entries(&mut entries);

        let parent_uri = if norm_inner.is_empty() {
            archive_path.parent().map(|p| VfsUri::local(p).raw)
        } else {
            let parent_inner = norm_inner
                .rsplit_once('/')
                .map(|(p, _)| p)
                .unwrap_or("");
            Some(VfsUri::archive(archive_path, parent_inner).raw)
        };

        Ok(ListDirResponse {
            uri: VfsUri::archive(archive_path, &norm_inner).raw,
            parent_uri,
            entries,
            focus_name: None,
        })
    }

    pub fn preview(archive_path: &Path, inner_path: &str) -> Result<PreviewPayload> {
        let lower = archive_path.to_string_lossy().to_ascii_lowercase();
        let target = inner_path.trim_matches('/').replace('\\', "/");
        let name = target
            .rsplit('/')
            .next()
            .unwrap_or(&target)
            .to_string();

        if lower.ends_with(".zip") {
            let file = File::open(archive_path)?;
            let mut archive = ZipArchive::new(file)?;
            let mut entry = archive
                .by_name(&target)
                .with_context(|| format!("Entry '{target}' not found in zip"))?;
            let total_size = entry.size();
            let mut buf = vec![0u8; PREVIEW_MAX_BYTES + 1];
            let mut read_total = 0usize;
            while read_total < buf.len() {
                let n = entry.read(&mut buf[read_total..])?;
                if n == 0 {
                    break;
                }
                read_total += n;
            }
            let truncated = read_total > PREVIEW_MAX_BYTES;
            return Ok(build_preview_payload(
                VfsUri::archive(archive_path, &target).raw,
                name,
                total_size,
                &buf[..read_total.min(PREVIEW_MAX_BYTES)],
                truncated,
            ));
        }

        if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
            let file = File::open(archive_path)?;
            let reader: Box<dyn Read> = if lower.ends_with(".tar") {
                Box::new(file)
            } else {
                Box::new(GzDecoder::new(file))
            };
            let mut tar = tar::Archive::new(reader);
            for entry in tar.entries()? {
                let mut entry = entry?;
                let p = entry
                    .path()?
                    .to_string_lossy()
                    .trim_matches('/')
                    .replace('\\', "/");
                if p == target {
                    let total_size = entry.header().size().unwrap_or(0);
                    let mut buf = vec![0u8; PREVIEW_MAX_BYTES + 1];
                    let mut read_total = 0usize;
                    while read_total < buf.len() {
                        let n = entry.read(&mut buf[read_total..])?;
                        if n == 0 {
                            break;
                        }
                        read_total += n;
                    }
                    let truncated = read_total > PREVIEW_MAX_BYTES;
                    return Ok(build_preview_payload(
                        VfsUri::archive(archive_path, &target).raw,
                        name,
                        total_size,
                        &buf[..read_total.min(PREVIEW_MAX_BYTES)],
                        truncated,
                    ));
                }
            }
            bail!("Entry '{target}' not found in tar archive");
        }

        bail!("Unsupported archive format: {}", archive_path.display());
    }

    pub fn read_raw(archive_path: &Path, inner_path: &str, max_bytes: usize) -> Result<(Vec<u8>, String)> {
        let lower = archive_path.to_string_lossy().to_ascii_lowercase();
        let target = inner_path.trim_matches('/').replace('\\', "/");
        let name = target.rsplit('/').next().unwrap_or(&target).to_string();

        if lower.ends_with(".zip") {
            let file = File::open(archive_path)?;
            let mut archive = ZipArchive::new(file)?;
            let mut entry = archive
                .by_name(&target)
                .with_context(|| format!("Entry '{target}' not found in zip"))?;
            if entry.size() as usize > max_bytes {
                bail!("Archive entry '{target}' exceeds raw view limit");
            }
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf)?;
            return Ok((buf, mime_type_for_name(&name)));
        }

        if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
            let file = File::open(archive_path)?;
            let reader: Box<dyn Read> = if lower.ends_with(".tar") {
                Box::new(file)
            } else {
                Box::new(GzDecoder::new(file))
            };
            let mut tar = tar::Archive::new(reader);
            for entry in tar.entries()? {
                let mut entry = entry?;
                let p = entry
                    .path()?
                    .to_string_lossy()
                    .trim_matches('/')
                    .replace('\\', "/");
                if p == target {
                    if entry.header().size().unwrap_or(0) as usize > max_bytes {
                        bail!("Archive entry '{target}' exceeds raw view limit");
                    }
                    let mut buf = Vec::new();
                    entry.read_to_end(&mut buf)?;
                    return Ok((buf, mime_type_for_name(&name)));
                }
            }
            bail!("Entry '{target}' not found in tar archive");
        }

        bail!("Unsupported archive format: {}", archive_path.display());
    }

    pub fn pack_zip(sources: &[PathBuf], dest_zip: &Path) -> Result<u64> {
        if let Some(parent) = dest_zip.parent() {
            fs::create_dir_all(parent)?;
        }
        let file = File::create(dest_zip)
            .with_context(|| format!("Failed to create zip {}", dest_zip.display()))?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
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
                writer.start_file(&base_name, options)?;
                let mut f = File::open(src)?;
                std::io::copy(&mut f, &mut writer)?;
                count += 1;
            } else if src.is_dir() {
                for entry in WalkDir::new(src).into_iter().filter_map(Result::ok) {
                    let rel = entry.path().strip_prefix(src)?;
                    let zip_rel = if rel.as_os_str().is_empty() {
                        base_name.clone()
                    } else {
                        format!("{}/{}", base_name, rel.to_string_lossy().replace('\\', "/"))
                    };
                    if entry.file_type().is_dir() {
                        let dir_name = format!("{zip_rel}/");
                        writer.add_directory(dir_name, options)?;
                    } else if entry.file_type().is_file() {
                        writer.start_file(&zip_rel, options)?;
                        let mut f = File::open(entry.path())?;
                        std::io::copy(&mut f, &mut writer)?;
                        count += 1;
                    }
                }
            }
        }

        writer.finish()?;
        Ok(count)
    }

    pub fn unpack_archive(archive_path: &Path, dest_dir: &Path) -> Result<u64> {
        fs::create_dir_all(dest_dir)?;
        let lower = archive_path.to_string_lossy().to_ascii_lowercase();
        let mut unpacked = 0u64;

        if lower.ends_with(".zip") {
            let file = File::open(archive_path)?;
            let mut archive = ZipArchive::new(file)?;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i)?;
                let rel = safe_archive_rel_path(Path::new(entry.name()))?;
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

        if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
            let file = File::open(archive_path)?;
            let reader: Box<dyn Read> = if lower.ends_with(".tar") {
                Box::new(file)
            } else {
                Box::new(GzDecoder::new(file))
            };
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

        bail!("Unsupported archive format: {}", archive_path.display());
    }
}

/// Rejects absolute paths or `..` traversal components inside archives (Zip-Slip protection).
pub fn safe_archive_rel_path(raw: &Path) -> Result<PathBuf> {
    let mut clean = PathBuf::new();
    for comp in raw.components() {
        match comp {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                bail!("Unsafe archive entry path rejected: {}", raw.display());
            }
        }
    }
    if clean.as_os_str().is_empty() {
        bail!("Empty archive entry path");
    }
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_fs_crud_and_archive_vfs_roundtrip() {
        let root = std::env::temp_dir().join(format!("filepass2_vfs_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let src_dir = root.join("src");
        let sub_dir = src_dir.join("docs");
        fs::create_dir_all(&sub_dir).unwrap();
        fs::write(sub_dir.join("hello.txt"), b"Hello FilePass 2.0!").unwrap();
        fs::write(src_dir.join(".secret"), b"hidden").unwrap();

        let listed_visible = VfsRouter::list_dir(&VfsUri::local(&src_dir).raw, false)
            .await
            .unwrap();
        assert_eq!(listed_visible.entries.len(), 1);
        assert!(listed_visible.entries[0].is_dir);
        assert_eq!(listed_visible.entries[0].name, "docs");

        let listed_all = VfsRouter::list_dir(&VfsUri::local(&src_dir).raw, true)
            .await
            .unwrap();
        assert_eq!(listed_all.entries.len(), 2);

        let edit_target = sub_dir.join("hello.txt");
        let written = VfsRouter::write_text(
            &VfsUri::local(&edit_target).raw,
            "Updated via F4 Editor!".to_string(),
        )
        .await
        .unwrap();
        assert_eq!(written, 22);
        let (raw_bytes, mime) = VfsRouter::read_raw_bytes(&VfsUri::local(&edit_target).raw, None)
            .await
            .unwrap();
        assert_eq!(raw_bytes, b"Updated via F4 Editor!");
        assert!(mime.starts_with("text/plain"));

        let zip_path = root.join("bundle.zip");
        let packed = ArchiveVfsProvider::pack_zip(std::slice::from_ref(&src_dir), &zip_path).unwrap();
        assert_eq!(packed, 2);

        let arch_root = VfsRouter::list_dir(&VfsUri::archive(&zip_path, "").raw, true)
            .await
            .unwrap();
        assert_eq!(arch_root.entries.len(), 1);
        assert_eq!(arch_root.entries[0].name, "src");
        assert!(arch_root.entries[0].is_dir);

        let arch_docs = VfsRouter::list_dir(&VfsUri::archive(&zip_path, "src/docs").raw, true)
            .await
            .unwrap();
        assert_eq!(arch_docs.entries.len(), 1);
        assert_eq!(arch_docs.entries[0].name, "hello.txt");

        let preview = VfsRouter::preview(&arch_docs.entries[0].uri).await.unwrap();
        assert!(preview.is_text);
        assert_eq!(preview.text_preview.as_deref(), Some("Updated via F4 Editor!"));

        let extract_dir = root.join("extracted");
        let unpacked = ArchiveVfsProvider::unpack_archive(&zip_path, &extract_dir).unwrap();
        assert_eq!(unpacked, 2);
        assert_eq!(
            fs::read_to_string(extract_dir.join("src/docs/hello.txt")).unwrap(),
            "Updated via F4 Editor!"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zip_slip_paths_are_rejected() {
        assert!(safe_archive_rel_path(Path::new("../evil.txt")).is_err());
        assert!(safe_archive_rel_path(Path::new("/etc/passwd")).is_err());
        assert!(safe_archive_rel_path(Path::new("nested/ok.txt")).is_ok());
    }

    #[tokio::test]
    async fn list_dir_on_file_resolves_parent_and_sets_focus_name() {
        let root = std::env::temp_dir().join(format!("filepass2_vfs_filefocus_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let file_path = root.join("orchestrator.md");
        fs::write(&file_path, b"# Orchestrator").unwrap();

        let res = VfsRouter::list_dir(&VfsUri::local(&file_path).raw, false)
            .await
            .unwrap();
        assert_eq!(res.uri, VfsUri::local(&root).raw);
        assert_eq!(res.focus_name.as_deref(), Some("orchestrator.md"));
        assert_eq!(res.entries.len(), 1);
        assert_eq!(res.entries[0].name, "orchestrator.md");

        let _ = fs::remove_dir_all(&root);
    }
}
