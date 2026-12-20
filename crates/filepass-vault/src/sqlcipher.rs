//! SQLCipher (AES-256) at-rest encryption & atomic migration for `catalog.db`.
//!
//! Default for new installs and migrated legacy DBs is `"encrypted"`. Users may freely
//! opt out to `"plaintext_user_opted_out"` from Settings after explicit risk acceptance.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use rand::RngCore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const MODE_ENCRYPTED: &str = "encrypted";
pub const MODE_PLAINTEXT_OPT_OUT: &str = "plaintext_user_opted_out";
const SQLITE_PLAINTEXT_MAGIC: &[u8; 16] = b"SQLite format 3\0";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbEncryptionModeFile {
    pub mode: String,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbEncryptionStatusDto {
    pub encrypted: bool,
    pub mode: String,
    pub cipher: String,
    pub db_path: String,
    pub db_bytes: u64,
    pub on_disk_header_is_plaintext: bool,
    pub key_file_present: bool,
    pub last_blake3: Option<String>,
}

fn mode_file_path(vault_dir: &Path) -> PathBuf {
    vault_dir.join("db_encryption_mode.json")
}

fn key_file_path(vault_dir: &Path) -> PathBuf {
    vault_dir.join("catalog_db.key")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn load_db_encryption_mode(vault_dir: &Path) -> String {
    let p = mode_file_path(vault_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return MODE_ENCRYPTED.to_string();
    };
    let Ok(parsed) = serde_json::from_str::<DbEncryptionModeFile>(&raw) else {
        return MODE_ENCRYPTED.to_string();
    };
    if parsed.mode == MODE_PLAINTEXT_OPT_OUT {
        MODE_PLAINTEXT_OPT_OUT.to_string()
    } else {
        MODE_ENCRYPTED.to_string()
    }
}

pub fn save_db_encryption_mode(vault_dir: &Path, encrypted: bool) -> Result<String> {
    fs::create_dir_all(vault_dir)?;
    let mode = if encrypted {
        MODE_ENCRYPTED
    } else {
        MODE_PLAINTEXT_OPT_OUT
    };
    let payload = DbEncryptionModeFile {
        mode: mode.to_string(),
        updated_at_ms: now_ms(),
    };
    let p = mode_file_path(vault_dir);
    let tmp = vault_dir.join("db_encryption_mode.json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(&payload)?)?;
    fs::rename(&tmp, &p)?;
    Ok(mode.to_string())
}

pub fn load_or_create_db_key_hex(vault_dir: &Path) -> Result<Zeroizing<String>> {
    fs::create_dir_all(vault_dir)?;
    let kp = key_file_path(vault_dir);
    if kp.exists() {
        let raw = fs::read_to_string(&kp)
            .with_context(|| format!("Failed to read SQLCipher key {}", kp.display()))?;
        let trimmed = raw.trim().to_ascii_lowercase();
        if trimmed.len() == 64 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(Zeroizing::new(trimmed));
        }
    }
    let mut key_bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut key_bytes);
    let hex_key = Zeroizing::new(hex::encode(key_bytes));
    let tmp = vault_dir.join("catalog_db.key.tmp");
    fs::write(&tmp, hex_key.as_bytes())
        .with_context(|| format!("Failed to write SQLCipher key {}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, &kp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&kp, fs::Permissions::from_mode(0o600));
    }
    Ok(hex_key)
}

pub fn is_plaintext_sqlite_header(path: &Path) -> bool {
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 16];
    match f.read_exact(&mut buf) {
        Ok(()) => &buf == SQLITE_PLAINTEXT_MAGIC,
        Err(_) => false,
    }
}

fn file_size_bytes(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn compute_file_blake3(path: &Path) -> Result<String> {
    let mut f = fs::File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn escape_sql_path(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "''")
}

fn remove_wal_shm(db_path: &Path) {
    let base = db_path.to_string_lossy();
    let _ = fs::remove_file(PathBuf::from(format!("{base}-wal")));
    let _ = fs::remove_file(PathBuf::from(format!("{base}-shm")));
}

fn apply_key_pragma(conn: &Connection, key_hex: &str) -> Result<()> {
    conn.execute_batch(&format!("PRAGMA key = \"x'{key_hex}'\";"))
        .context("Failed to apply SQLCipher PRAGMA key")?;
    Ok(())
}

fn verify_integrity(conn: &Connection) -> Result<()> {
    let res: String = conn
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .context("Failed to run PRAGMA integrity_check")?;
    if !res.eq_ignore_ascii_case("ok") {
        bail!("SQLite integrity_check failed: {res}");
    }
    Ok(())
}

/// Atomically converts `db_path` between plaintext SQLite and SQLCipher AES-256.
/// Returns BLAKE3 hex digest of the newly swapped DB file.
pub fn migrate_db_file(db_path: &Path, to_encrypted: bool, key_hex: &str) -> Result<String> {
    if !db_path.exists() || file_size_bytes(db_path) == 0 {
        return Ok(String::new());
    }
    let tmp_path = db_path.with_extension("db.sqlcipher_tmp");
    let _ = fs::remove_file(&tmp_path);
    remove_wal_shm(&tmp_path);

    // 1. Open source DB with current key state and checkpoint WAL so all rows are inside db_path.
    let src = Connection::open(db_path)?;
    if !to_encrypted {
        apply_key_pragma(&src, key_hex)?;
    }
    let _ = src.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

    let escaped_tmp = escape_sql_path(&tmp_path);
    if to_encrypted {
        src.execute_batch(&format!(
            "ATTACH DATABASE '{escaped_tmp}' AS target_db KEY \"x'{key_hex}'\";
             SELECT sqlcipher_export('target_db');
             DETACH DATABASE target_db;"
        ))
        .context("sqlcipher_export (plaintext -> encrypted) failed")?;
    } else {
        src.execute_batch(&format!(
            "ATTACH DATABASE '{escaped_tmp}' AS target_db KEY '';
             SELECT sqlcipher_export('target_db');
             DETACH DATABASE target_db;"
        ))
        .context("sqlcipher_export (encrypted -> plaintext) failed")?;
    }
    drop(src);

    // 2. Reopen temporary output and verify integrity_check == "ok" before swapping.
    {
        let check_conn = Connection::open(&tmp_path)?;
        if to_encrypted {
            apply_key_pragma(&check_conn, key_hex)?;
        }
        verify_integrity(&check_conn)?;
    }
    remove_wal_shm(&tmp_path);

    let digest = compute_file_blake3(&tmp_path)?;

    // 3. Atomic swap into place.
    remove_wal_shm(db_path);
    fs::rename(&tmp_path, db_path)
        .with_context(|| format!("Failed to swap migrated DB {}", db_path.display()))?;
    Ok(digest)
}

/// Opens `catalog.db`, applying SQLCipher encryption by default (and migrating existing plaintext
/// DBs atomically unless the user explicitly opted out via `db_encryption_mode.json`).
pub fn open_catalog_connection(vault_dir: &Path, db_path: &Path) -> Result<(Connection, String)> {
    let mode = load_db_encryption_mode(vault_dir);
    let encrypted = mode == MODE_ENCRYPTED;
    let key_hex = load_or_create_db_key_hex(vault_dir)?;

    if db_path.exists() && file_size_bytes(db_path) > 0 {
        let on_disk_plain = is_plaintext_sqlite_header(db_path);
        if encrypted && on_disk_plain {
            let _ = migrate_db_file(db_path, true, &key_hex)?;
        } else if !encrypted && !on_disk_plain {
            let _ = migrate_db_file(db_path, false, &key_hex)?;
        }
    }

    let conn = Connection::open(db_path)
        .with_context(|| format!("Failed to open catalog DB {}", db_path.display()))?;
    if encrypted {
        apply_key_pragma(&conn, &key_hex)?;
    }
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;",
    )?;
    // Touch schema table count to confirm key validity early.
    let _: i64 = conn
        .query_row("SELECT count(*) FROM sqlite_master;", [], |r| r.get(0))
        .with_context(|| format!("Failed to unlock/read catalog DB ({mode})"))?;
    Ok((conn, mode))
}

pub fn build_status_dto(vault_dir: &Path, db_path: &Path, last_blake3: Option<String>) -> DbEncryptionStatusDto {
    let mode = load_db_encryption_mode(vault_dir);
    let db_bytes = file_size_bytes(db_path);
    let on_disk_plain = if db_bytes > 0 {
        is_plaintext_sqlite_header(db_path)
    } else {
        false
    };
    DbEncryptionStatusDto {
        encrypted: mode == MODE_ENCRYPTED,
        mode,
        cipher: "SQLCipher AES-256-CBC + HMAC-SHA512".to_string(),
        db_path: db_path.to_string_lossy().to_string(),
        db_bytes,
        on_disk_header_is_plaintext: on_disk_plain,
        key_file_present: key_file_path(vault_dir).exists(),
        last_blake3,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("skillpass_sqlcipher_{tag}_{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn new_db_is_encrypted_ciphertext_on_disk() {
        let dir = temp_dir("new");
        let db = dir.join("catalog.db");
        let (conn, mode) = open_catalog_connection(&dir, &db).unwrap();
        assert_eq!(mode, MODE_ENCRYPTED);
        conn.execute_batch("CREATE TABLE t (k TEXT PRIMARY KEY, v TEXT); INSERT INTO t VALUES ('a', 'secret');").unwrap();
        drop(conn);

        assert!(!is_plaintext_sqlite_header(&db), "New catalog.db must NOT have plaintext SQLite header");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plaintext_db_migrates_atomically_to_sqlcipher_and_toggles_both_ways() {
        let dir = temp_dir("migrate");
        let db = dir.join("catalog.db");

        // Create legacy plaintext SQLite DB
        {
            let plain = Connection::open(&db).unwrap();
            plain.execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES (1, 'alpha'), (2, 'beta');").unwrap();
        }
        assert!(is_plaintext_sqlite_header(&db));

        // 1. Opening with default mode migrates plaintext -> SQLCipher encrypted
        let (enc_conn, mode) = open_catalog_connection(&dir, &db).unwrap();
        assert_eq!(mode, MODE_ENCRYPTED);
        let cnt: i64 = enc_conn.query_row("SELECT count(*) FROM items;", [], |r| r.get(0)).unwrap();
        assert_eq!(cnt, 2);
        drop(enc_conn);
        assert!(!is_plaintext_sqlite_header(&db));

        // 2. Toggle to plaintext_user_opted_out
        save_db_encryption_mode(&dir, false).unwrap();
        let (plain_conn, mode2) = open_catalog_connection(&dir, &db).unwrap();
        assert_eq!(mode2, MODE_PLAINTEXT_OPT_OUT);
        let cnt2: i64 = plain_conn.query_row("SELECT count(*) FROM items;", [], |r| r.get(0)).unwrap();
        assert_eq!(cnt2, 2);
        drop(plain_conn);
        assert!(is_plaintext_sqlite_header(&db));

        // 3. Toggle back to encrypted
        save_db_encryption_mode(&dir, true).unwrap();
        let (enc_conn2, mode3) = open_catalog_connection(&dir, &db).unwrap();
        assert_eq!(mode3, MODE_ENCRYPTED);
        let cnt3: i64 = enc_conn2.query_row("SELECT count(*) FROM items;", [], |r| r.get(0)).unwrap();
        assert_eq!(cnt3, 2);
        drop(enc_conn2);
        assert!(!is_plaintext_sqlite_header(&db));

        let _ = fs::remove_dir_all(&dir);
    }
}
