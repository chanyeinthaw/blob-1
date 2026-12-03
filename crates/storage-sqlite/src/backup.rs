use rusqlite::{params, OptionalExtension};
use storage::{BackupConfig, BackupDestination, BackupStatus, BackupStore, StoreError};

use crate::{backend, SqliteStorage};

impl BackupStore for SqliteStorage {
    fn backup_config(&self) -> Result<Option<BackupConfig>, StoreError> {
        let row = self
            .lock()
            .query_row(
                "SELECT enabled, endpoint, region, bucket, prefix, access_key_id,
                        secret_access_key, path_style, every, keep
                 FROM backup_config WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, i64>(7)?,
                        row.get::<_, i64>(8)?,
                        row.get::<_, i64>(9)?,
                    ))
                },
            )
            .optional()
            .map_err(backend)?;
        let Some((
            enabled,
            endpoint,
            region,
            bucket,
            prefix,
            access_key_id,
            secret_access_key,
            path_style,
            every,
            keep,
        )) = row
        else {
            return Ok(None);
        };
        Ok(Some(BackupConfig {
            enabled: enabled != 0,
            endpoint,
            region,
            bucket,
            prefix,
            access_key_id,
            secret_access_key: self.unseal(&secret_access_key)?,
            path_style: path_style != 0,
            every,
            keep: u32::try_from(keep)
                .map_err(|_| StoreError::Backend("invalid backup keep".into()))?,
        }))
    }

    fn save_backup_config(&self, config: &BackupConfig) -> Result<(), StoreError> {
        let secret = self.seal(&config.secret_access_key)?;
        self.lock()
            .execute(
                "INSERT INTO backup_config
                     (id, enabled, endpoint, region, bucket, prefix,
                      access_key_id, secret_access_key, path_style, every, keep)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT (id) DO UPDATE SET
                     enabled = excluded.enabled,
                     endpoint = excluded.endpoint,
                     region = excluded.region,
                     bucket = excluded.bucket,
                     prefix = excluded.prefix,
                     access_key_id = excluded.access_key_id,
                     secret_access_key = excluded.secret_access_key,
                     path_style = excluded.path_style,
                     every = excluded.every,
                     keep = excluded.keep,
                     last_backup_at = CASE
                         WHEN endpoint != excluded.endpoint
                           OR region != excluded.region
                           OR bucket != excluded.bucket
                           OR trim(prefix, '/') != trim(excluded.prefix, '/')
                           OR path_style != excluded.path_style
                         THEN NULL ELSE last_backup_at END,
                     last_backup_key = CASE
                         WHEN endpoint != excluded.endpoint
                           OR region != excluded.region
                           OR bucket != excluded.bucket
                           OR trim(prefix, '/') != trim(excluded.prefix, '/')
                           OR path_style != excluded.path_style
                         THEN NULL ELSE last_backup_key END,
                     last_backup_size = CASE
                         WHEN endpoint != excluded.endpoint
                           OR region != excluded.region
                           OR bucket != excluded.bucket
                           OR trim(prefix, '/') != trim(excluded.prefix, '/')
                           OR path_style != excluded.path_style
                         THEN NULL ELSE last_backup_size END,
                     last_error = CASE
                         WHEN endpoint != excluded.endpoint
                           OR region != excluded.region
                           OR bucket != excluded.bucket
                           OR trim(prefix, '/') != trim(excluded.prefix, '/')
                           OR path_style != excluded.path_style
                         THEN NULL ELSE last_error END",
                params![
                    i64::from(config.enabled),
                    config.endpoint,
                    config.region,
                    config.bucket,
                    config.prefix,
                    config.access_key_id,
                    secret,
                    i64::from(config.path_style),
                    config.every,
                    i64::from(config.keep),
                ],
            )
            .map_err(backend)?;
        Ok(())
    }

    fn clear_backup_config(&self) -> Result<(), StoreError> {
        self.lock()
            .execute("DELETE FROM backup_config WHERE id = 1", [])
            .map_err(backend)?;
        Ok(())
    }

    fn backup_status(&self) -> Result<BackupStatus, StoreError> {
        let row = self
            .lock()
            .query_row(
                "SELECT last_backup_at, last_backup_key, last_backup_size, last_error
                 FROM backup_config WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<i64>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(backend)?;
        Ok(match row {
            Some((at, key, size, error)) => BackupStatus {
                last_backup_at: at,
                last_backup_key: key,
                last_backup_size: size.and_then(|size| u64::try_from(size).ok()),
                last_error: error,
            },
            None => BackupStatus::default(),
        })
    }

    fn record_backup_success(
        &self,
        destination: &BackupDestination,
        at: i64,
        key: &str,
        size: u64,
    ) -> Result<(), StoreError> {
        let size = i64::try_from(size)
            .map_err(|_| StoreError::Invalid("backup size overflow".into()))?;
        self.lock()
            .execute(
                "UPDATE backup_config
                 SET last_backup_at = ?1, last_backup_key = ?2, last_backup_size = ?3,
                     last_error = NULL
                 WHERE id = 1
                   AND endpoint = ?4
                   AND region = ?5
                   AND bucket = ?6
                   AND trim(prefix, '/') = ?7
                   AND path_style = ?8",
                params![
                    at,
                    key,
                    size,
                    destination.endpoint,
                    destination.region,
                    destination.bucket,
                    destination.prefix,
                    i64::from(destination.path_style),
                ],
            )
            .map_err(backend)?;
        Ok(())
    }

    fn record_backup_error(
        &self,
        destination: &BackupDestination,
        error: &str,
    ) -> Result<(), StoreError> {
        self.lock()
            .execute(
                "UPDATE backup_config
                 SET last_error = ?1
                 WHERE id = 1
                   AND endpoint = ?2
                   AND region = ?3
                   AND bucket = ?4
                   AND trim(prefix, '/') = ?5
                   AND path_style = ?6",
                params![
                    error,
                    destination.endpoint,
                    destination.region,
                    destination.bucket,
                    destination.prefix,
                    i64::from(destination.path_style),
                ],
            )
            .map_err(backend)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AppKey;

    fn temp_db(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "blob-1-backup-config-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("agent.db")
    }

    fn config(secret: &str) -> BackupConfig {
        BackupConfig {
            enabled: true,
            endpoint: "https://s3.example.com".into(),
            region: "auto".into(),
            bucket: "backups".into(),
            prefix: "blob-1/".into(),
            access_key_id: "AKID".into(),
            secret_access_key: secret.into(),
            path_style: true,
            every: 86400,
            keep: 14,
        }
    }

    #[test]
    fn save_read_update_preserves_status_and_clear() {
        let path = temp_db("roundtrip");
        let store = SqliteStorage::open(&path, Some(AppKey::new("test-key".into()))).unwrap();
        assert_eq!(store.backup_config().unwrap(), None);
        assert_eq!(store.backup_status().unwrap(), BackupStatus::default());

        store.save_backup_config(&config("s3cr3t")).unwrap();
        assert_eq!(store.backup_config().unwrap(), Some(config("s3cr3t")));

        // The secret is sealed at rest and never stored in plaintext.
        let raw: String = store
            .lock()
            .query_row(
                "SELECT secret_access_key FROM backup_config WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(raw.starts_with("enc:v1:"));
        assert!(!raw.contains("s3cr3t"));

        // Editing credentials or schedule keeps the recorded run status.
        let orig_dest = config("s3cr3t").destination();
        store
            .record_backup_success(&orig_dest, 1_700_000_000, "blob-1/x.tar.gz.enc", 4096)
            .unwrap();
        store.save_backup_config(&config("rotated")).unwrap();
        let status = store.backup_status().unwrap();
        assert_eq!(status.last_backup_at, Some(1_700_000_000));
        assert_eq!(
            status.last_backup_key.as_deref(),
            Some("blob-1/x.tar.gz.enc")
        );
        assert_eq!(status.last_backup_size, Some(4096));
        assert_eq!(status.last_error, None);
        assert_eq!(
            store.backup_config().unwrap().unwrap().secret_access_key,
            "rotated"
        );

        // A failure is recorded, then cleared by the next success.
        store
            .record_backup_error(&orig_dest, "upload failed")
            .unwrap();
        assert_eq!(
            store.backup_status().unwrap().last_error.as_deref(),
            Some("upload failed")
        );
        store
            .record_backup_success(&orig_dest, 1_700_000_060, "blob-1/y.tar.gz.enc", 8192)
            .unwrap();
        let status = store.backup_status().unwrap();
        assert_eq!(status.last_error, None);
        assert_eq!(status.last_backup_size, Some(8192));

        // Changing the bucket or prefix resets run status, and an in-flight
        // run for the old destination cannot overwrite the new one.
        let mut moved = config("rotated");
        moved.bucket = "backups-v2".into();
        store.save_backup_config(&moved).unwrap();
        assert_eq!(store.backup_status().unwrap(), BackupStatus::default());

        store
            .record_backup_success(&orig_dest, 1_700_000_120, "blob-1/stale.tar.gz.enc", 1024)
            .unwrap();
        store
            .record_backup_error(&orig_dest, "stale error")
            .unwrap();
        assert_eq!(store.backup_status().unwrap(), BackupStatus::default());

        let moved_dest = moved.destination();
        store
            .record_backup_success(&moved_dest, 1_700_000_180, "blob-1/new.tar.gz.enc", 2048)
            .unwrap();
        assert_eq!(store.backup_status().unwrap().last_backup_size, Some(2048));

        store.clear_backup_config().unwrap();
        assert_eq!(store.backup_config().unwrap(), None);
        assert_eq!(store.backup_status().unwrap(), BackupStatus::default());

        drop(store);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
