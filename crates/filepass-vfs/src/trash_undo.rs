//! Safe Trash / Recycle Bin deletion with Android & cross-mount recoverable staging fallback.

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use filepass_core::VfsUri;
use uuid::Uuid;

#[derive(Debug, Clone, Default)]
pub struct StagedTrashItem {
    pub original_path: String,
    pub staged_path: String,
}

#[derive(Debug, Clone, Default)]
pub struct TrashDeleteResult {
    pub deleted_count: usize,
    pub used_os_trash: bool,
    pub staged_items: Vec<StagedTrashItem>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn move_to_staging(src: &PathBuf, staging_dir: &PathBuf) -> Result<StagedTrashItem> {
    fs::create_dir_all(staging_dir)?;
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "item".to_string());
    let dst_name = format!("{}_{}_{}", now_ms(), &Uuid::new_v4().simple().to_string()[..8], name);
    let dst = staging_dir.join(dst_name);
    if fs::rename(src, &dst).is_err() {
        // Cross-device fallback: copy + remove
        if src.is_dir() {
            copy_dir_recursive(src, &dst)?;
            fs::remove_dir_all(src)?;
        } else {
            fs::copy(src, &dst)?;
            fs::remove_file(src)?;
        }
    }
    Ok(StagedTrashItem {
        original_path: src.display().to_string(),
        staged_path: dst.display().to_string(),
    })
}

fn copy_dir_recursive(src: &PathBuf, dst: &PathBuf) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let p = entry.path();
        let target = dst.join(entry.file_name());
        if p.is_dir() {
            copy_dir_recursive(&p, &target)?;
        } else {
            fs::copy(&p, &target)?;
        }
    }
    Ok(())
}

/// Synchronously attempts to move a single local path to the OS Trash / Recycle Bin.
/// Returns `Err` on Android or when the OS Trash is unavailable so callers can stage safely.
pub fn try_os_trash_delete_sync(path: &std::path::Path) -> Result<()> {
    #[cfg(not(target_os = "android"))]
    {
        trash::delete(path)
            .map_err(|e| anyhow::anyhow!("OS Trash move failed for {}: {e}", path.display()))
    }
    #[cfg(target_os = "android")]
    {
        let _ = path;
        anyhow::bail!("OS Trash is not available on Android")
    }
}

pub async fn delete_with_mode(
    uris: Vec<String>,
    use_trash: bool,
    trash_fallback_dir: Option<PathBuf>,
) -> Result<TrashDeleteResult> {
    tokio::task::spawn_blocking(move || {
        let mut paths = Vec::new();
        for raw in uris {
            let uri = VfsUri::parse(&raw)?;
            let path = uri
                .as_local_path()
                .context("delete currently supports local:// paths")?;
            if path.exists() || path.symlink_metadata().is_ok() {
                paths.push(path);
            }
        }
        if paths.is_empty() {
            return Ok(TrashDeleteResult::default());
        }

        if !use_trash {
            let mut deleted = 0usize;
            for path in paths {
                if path.is_dir() && !path.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(false) {
                    fs::remove_dir_all(&path)
                        .with_context(|| format!("Failed to delete dir {}", path.display()))?;
                } else {
                    fs::remove_file(&path)
                        .with_context(|| format!("Failed to delete file {}", path.display()))?;
                }
                deleted += 1;
            }
            return Ok(TrashDeleteResult {
                deleted_count: deleted,
                used_os_trash: false,
                staged_items: vec![],
            });
        }

        // If an explicit staging fallback dir is supplied and we're running in recoverable mode on Android
        // or OS trash fails (e.g. headless CI / removable mount), stage safely so Undo can restore!
        #[cfg(not(target_os = "android"))]
        {
            if let Ok(()) = trash::delete_all(&paths) {
                return Ok(TrashDeleteResult {
                    deleted_count: paths.len(),
                    used_os_trash: true,
                    staged_items: vec![],
                });
            }
        }

        if let Some(ref stage_dir) = trash_fallback_dir {
            let mut staged = Vec::new();
            for p in &paths {
                staged.push(move_to_staging(p, stage_dir)?);
            }
            return Ok(TrashDeleteResult {
                deleted_count: staged.len(),
                used_os_trash: false,
                staged_items: staged,
            });
        }

        anyhow::bail!("OS Trash is unavailable and no staging fallback directory was provided")
    })
    .await?
}
