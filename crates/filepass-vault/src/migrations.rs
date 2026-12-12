use std::fs;
use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::Connection;

pub const CURRENT_SCHEMA_VERSION: u32 = 2;

pub fn get_schema_version(conn: &Connection) -> Result<u32> {
    let ver: u32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .context("Failed to read SQLite PRAGMA user_version")?;
    Ok(ver)
}

fn ensure_column(conn: &Connection, table: &str, col: &str, def: &str) -> Result<()> {
    let pragma = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&pragma)?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(std::result::Result::ok)
        .any(|name| name == col);
    if !exists {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"), [])?;
    }
    Ok(())
}

/// Runs forward SQLite schema migrations atomically using `PRAGMA user_version`.
/// When upgrading an existing non-zero schema version, saves a `.bak` copy first.
pub fn run_migrations(conn: &Connection, db_path: &Path) -> Result<()> {
    let mut version = get_schema_version(conn)?;
    if version >= CURRENT_SCHEMA_VERSION {
        return Ok(());
    }

    if version > 0 && db_path.exists() {
        let backup_name = format!(
            "{}.pre-v{}.bak",
            db_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("catalog.db"),
            CURRENT_SCHEMA_VERSION
        );
        let backup_path = db_path.with_file_name(backup_name);
        if !backup_path.exists() {
            let _ = fs::copy(db_path, &backup_path);
        }
    }

    if version < 1 {
        for (col, def) in [
            ("custom_name", "TEXT NOT NULL DEFAULT ''"),
            ("color", "TEXT NOT NULL DEFAULT ''"),
            ("description", "TEXT NOT NULL DEFAULT ''"),
            ("physical_location", "TEXT NOT NULL DEFAULT ''"),
            ("group_name", "TEXT NOT NULL DEFAULT ''"),
            ("owner_contact_id", "TEXT NOT NULL DEFAULT ''"),
            ("owner_name", "TEXT NOT NULL DEFAULT ''"),
        ] {
            ensure_column(conn, "drives", col, def)?;
        }
        conn.pragma_update(None, "user_version", 1)?;
        version = 1;
    }

    if version < 2 {
        conn.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_entries_volume_dir ON entries(volume_id, is_dir, name);
            CREATE INDEX IF NOT EXISTS idx_drive_changes_snapshot ON drive_change_events(snapshot_id);
            ",
        )?;
        conn.pragma_update(None, "user_version", 2)?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn temp_db_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("fp-vault-mig-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_legacy_tables(conn: &Connection) {
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS entries (
                volume_id TEXT NOT NULL,
                rel_path TEXT NOT NULL,
                name TEXT NOT NULL,
                is_dir INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (volume_id, rel_path)
            );
            CREATE TABLE IF NOT EXISTS drives (
                id TEXT PRIMARY KEY,
                hardware_fingerprint TEXT NOT NULL UNIQUE,
                fingerprint_confidence TEXT NOT NULL,
                label TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS drive_change_events (
                id TEXT PRIMARY KEY,
                snapshot_id TEXT NOT NULL,
                drive_id TEXT NOT NULL
            );
            ",
        )
        .unwrap();
    }

    #[test]
    fn fresh_db_reaches_current_version_and_is_idempotent() {
        let dir = temp_db_dir();
        let db_path = dir.join("catalog.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_legacy_tables(&conn);

        run_migrations(&conn, &db_path).unwrap();
        assert_eq!(get_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);

        // Second run must succeed cleanly and preserve version
        run_migrations(&conn, &db_path).unwrap();
        assert_eq!(get_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_v0_db_upgrades_preserving_existing_rows() {
        let dir = temp_db_dir();
        let db_path = dir.join("catalog.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_legacy_tables(&conn);
        conn.execute(
            "INSERT INTO drives (id, hardware_fingerprint, fingerprint_confidence, label) VALUES ('d1', 'fp1', 'high', 'MySSD')",
            [],
        )
        .unwrap();

        run_migrations(&conn, &db_path).unwrap();
        assert_eq!(get_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);

        let (label, custom_name): (String, String) = conn
            .query_row(
                "SELECT label, custom_name FROM drives WHERE id = 'd1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(label, "MySSD");
        assert_eq!(custom_name, "");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn v1_db_creates_backup_before_upgrading_to_v2() {
        let dir = temp_db_dir();
        let db_path = dir.join("catalog.db");
        let conn = Connection::open(&db_path).unwrap();
        seed_legacy_tables(&conn);
        conn.pragma_update(None, "user_version", 1).unwrap();

        run_migrations(&conn, &db_path).unwrap();
        assert_eq!(get_schema_version(&conn).unwrap(), CURRENT_SCHEMA_VERSION);
        let backup = dir.join(format!("catalog.db.pre-v{}.bak", CURRENT_SCHEMA_VERSION));
        assert!(backup.exists(), "Expected pre-migration backup at {}", backup.display());

        let _ = fs::remove_dir_all(&dir);
    }
}
