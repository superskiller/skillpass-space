use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VolumeKind {
    LocalDisk,
    RemovableUsb,
    NetworkMount,
    PeerDrive,
    RemoteServer,
    CloudDrive,
    OfflineCatalog,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeInfo {
    pub id: String,
    pub label: String,
    pub mount_path: String,
    pub uri: String,
    pub kind: VolumeKind,
    pub fs_type: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub is_online: bool,
    pub is_removable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RedundancyLevel {
    #[default]
    Unknown,
    /// Critical: stored on only 1 physical volume
    RedOneCopy,
    /// Warning: stored on 2 distinct physical volumes
    YellowTwoCopies,
    /// Safe: stored on 3+ distinct physical volumes
    GreenThreePlus,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EntryBadges {
    pub redundancy: RedundancyLevel,
    pub copy_count: u32,
    pub has_cloud: bool,
    pub has_ai_md: bool,
    pub has_par2: bool,
    pub is_offline: bool,
    pub share_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub uri: String,
    pub path: String,
    pub is_dir: bool,
    pub is_archive: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub extension: String,
    pub readonly: bool,
    pub blake3: Option<String>,
    pub badges: EntryBadges,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListDirResponse {
    pub uri: String,
    pub parent_uri: Option<String>,
    pub entries: Vec<FileEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewPayload {
    pub uri: String,
    pub name: String,
    pub size: u64,
    pub mime_hint: String,
    pub is_text: bool,
    pub text_preview: Option<String>,
    pub truncated: bool,
}
