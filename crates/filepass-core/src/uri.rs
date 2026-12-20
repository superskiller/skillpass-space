use std::fmt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VfsScheme {
    Local,
    Catalog,
    Peer,
    Sftp,
    Ftp,
    GDrive,
    OneDrive,
    S3,
    Archive,
}

impl VfsScheme {
    pub fn as_str(&self) -> &'static str {
        match self {
            VfsScheme::Local => "local",
            VfsScheme::Catalog => "catalog",
            VfsScheme::Peer => "peer",
            VfsScheme::Sftp => "sftp",
            VfsScheme::Ftp => "ftp",
            VfsScheme::GDrive => "gdrive",
            VfsScheme::OneDrive => "onedrive",
            VfsScheme::S3 => "s3",
            VfsScheme::Archive => "archive",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, UriError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "local" => Ok(VfsScheme::Local),
            "catalog" => Ok(VfsScheme::Catalog),
            "peer" => Ok(VfsScheme::Peer),
            "sftp" => Ok(VfsScheme::Sftp),
            "ftp" => Ok(VfsScheme::Ftp),
            "gdrive" => Ok(VfsScheme::GDrive),
            "onedrive" => Ok(VfsScheme::OneDrive),
            "s3" => Ok(VfsScheme::S3),
            "archive" => Ok(VfsScheme::Archive),
            other => Err(UriError::UnsupportedScheme(other.to_string())),
        }
    }
}

#[derive(Debug, Error)]
pub enum UriError {
    #[error("Empty VFS URI")]
    Empty,
    #[error("Missing '://' separator in VFS URI: {0}")]
    MissingScheme(String),
    #[error("Unsupported VFS scheme: {0}")]
    UnsupportedScheme(String),
    #[error("Invalid archive URI (expected archive://<path>!/<inner>): {0}")]
    InvalidArchive(String),
}

/// Unified virtual filesystem URI across local disks, archives, peers, servers, and clouds.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct VfsUri {
    pub scheme: VfsScheme,
    pub path: String,
    pub raw: String,
}

impl VfsUri {
    /// Parses either an explicit `scheme://path` URI or treats a bare filesystem path as `local://`.
    pub fn parse(input: &str) -> Result<Self, UriError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(UriError::Empty);
        }

        if let Some((scheme_str, rest)) = trimmed.split_once("://") {
            let scheme = VfsScheme::parse(scheme_str)?;
            let norm_path = normalize_slashes(rest);
            let raw = format!("{}://{}", scheme.as_str(), norm_path);
            Ok(Self {
                scheme,
                path: norm_path,
                raw,
            })
        } else {
            // Convenience: bare OS path maps directly to local://
            Ok(Self::local(Path::new(trimmed)))
        }
    }

    pub fn local(path: &Path) -> Self {
        let s = normalize_slashes(&path.to_string_lossy());
        let raw = format!("local://{s}");
        Self {
            scheme: VfsScheme::Local,
            path: s,
            raw,
        }
    }

    pub fn archive(archive_path: &Path, inner_path: &str) -> Self {
        let arch = normalize_slashes(&archive_path.to_string_lossy());
        let inner = normalize_slashes(inner_path).trim_start_matches('/').to_string();
        let combined = if inner.is_empty() {
            format!("{arch}!/")
        } else {
            format!("{arch}!/{inner}")
        };
        let raw = format!("archive://{combined}");
        Self {
            scheme: VfsScheme::Archive,
            path: combined,
            raw,
        }
    }

    pub fn as_local_path(&self) -> Option<PathBuf> {
        if self.scheme != VfsScheme::Local {
            return None;
        }
        Some(local_string_to_path(&self.path))
    }

    pub fn parse_archive_parts(&self) -> Result<(PathBuf, String), UriError> {
        if self.scheme != VfsScheme::Archive {
            return Err(UriError::InvalidArchive(self.raw.clone()));
        }
        let (arch_raw, inner_raw) = self
            .path
            .split_once("!/")
            .unwrap_or((self.path.as_str(), ""));
        if arch_raw.trim().is_empty() {
            return Err(UriError::InvalidArchive(self.raw.clone()));
        }
        let archive_path = local_string_to_path(arch_raw);
        let inner = inner_raw.trim_matches('/').to_string();
        Ok((archive_path, inner))
    }

    pub fn join_child(&self, name: &str) -> Self {
        let clean = name.trim_matches('/');
        if self.scheme == VfsScheme::Archive
            && let Ok((arch, inner)) = self.parse_archive_parts() {
                let next_inner = if inner.is_empty() {
                    clean.to_string()
                } else {
                    format!("{inner}/{clean}")
                };
                return Self::archive(&arch, &next_inner);
            }
        let base = self.path.trim_end_matches('/');
        let joined = if base.is_empty() {
            format!("/{clean}")
        } else {
            format!("{base}/{clean}")
        };
        Self {
            scheme: self.scheme,
            raw: format!("{}://{}", self.scheme.as_str(), joined),
            path: joined,
        }
    }
}

impl fmt::Display for VfsUri {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.raw)
    }
}

fn normalize_slashes(raw: &str) -> String {
    raw.replace('\\', "/")
}

fn local_string_to_path(s: &str) -> PathBuf {
    // Handle `/C:/...` or `/C:` accidentally formed in URI strings on Windows, and bare `C:` drive letters
    let trimmed = {
        let bytes = s.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'/'
            && bytes[2] == b':'
            && bytes[1].is_ascii_alphabetic()
        {
            &s[1..]
        } else {
            s
        }
    };
    let tbytes = trimmed.as_bytes();
    if tbytes.len() == 2 && tbytes[0].is_ascii_alphabetic() && tbytes[1] == b':' {
        #[cfg(target_os = "windows")]
        return PathBuf::from(format!("{trimmed}\\"));
        #[cfg(not(target_os = "windows"))]
        return PathBuf::from(format!("{trimmed}/"));
    }
    #[cfg(target_os = "windows")]
    {
        return PathBuf::from(trimmed.replace('/', "\\"));
    }
    #[cfg(not(target_os = "windows"))]
    PathBuf::from(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_unix_and_windows_paths_roundtrip() {
        let u1 = VfsUri::local(Path::new("/Users/everengine/FilePass"));
        assert_eq!(u1.scheme, VfsScheme::Local);
        assert_eq!(u1.raw, "local:///Users/everengine/FilePass");
        assert_eq!(
            u1.as_local_path().unwrap(),
            PathBuf::from("/Users/everengine/FilePass")
        );

        let u2 = VfsUri::parse(r"C:\Users\Everengine\FilePass").unwrap();
        assert_eq!(u2.scheme, VfsScheme::Local);
        assert_eq!(u2.raw, "local://C:/Users/Everengine/FilePass");
        assert_eq!(
            u2.as_local_path().unwrap(),
            PathBuf::from("C:/Users/Everengine/FilePass")
        );

        let u3 = VfsUri::parse("local:///C:").unwrap();
        assert_eq!(u3.as_local_path().unwrap(), PathBuf::from("C:/"));
        let u4 = VfsUri::parse("local://C:").unwrap();
        assert_eq!(u4.as_local_path().unwrap(), PathBuf::from("C:/"));
        let u5 = VfsUri::parse("local:///C:/Users/test.md").unwrap();
        assert_eq!(u5.as_local_path().unwrap(), PathBuf::from("C:/Users/test.md"));
    }

    #[test]
    fn archive_uri_parses_and_joins_children() {
        let arch = VfsUri::archive(Path::new("/tmp/backup.zip"), "");
        assert_eq!(arch.raw, "archive:///tmp/backup.zip!/");
        let (p, inner) = arch.parse_archive_parts().unwrap();
        assert_eq!(p, PathBuf::from("/tmp/backup.zip"));
        assert_eq!(inner, "");

        let child = arch.join_child("docs").join_child("readme.md");
        assert_eq!(child.raw, "archive:///tmp/backup.zip!/docs/readme.md");
        let (p2, inner2) = child.parse_archive_parts().unwrap();
        assert_eq!(p2, PathBuf::from("/tmp/backup.zip"));
        assert_eq!(inner2, "docs/readme.md");
    }
}
