//! Database backup & restore: snapshots every `agent.db` under the data dir
//! (root plus `bots/<id>/`) with `VACUUM INTO`, packs them with a manifest
//! into a `.tar.gz`, seals the whole archive with `AppKey`, and stores it on
//! S3. Restore verifies every hash before touching `data_dir`, then swaps
//! databases into place atomically with rollback.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use storage::{BackupStore, DEFAULT_BOT_ID};
use storage_sqlite::{AppKey, SqliteStorage};

use crate::run::valid_bot_id;
use crate::s3::{amz_timestamp, normalize_prefix, S3Client, S3Object};

/// `manifest.json` inside every backup archive.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupManifest {
    pub version: u32,
    pub created_at: i64,
    pub app_version: String,
    pub databases: Vec<BackupDatabase>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupDatabase {
    /// Archive-relative path: `agent.db` or `bots/<id>/agent.db`.
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug)]
pub struct BackupRunResult {
    /// Object key the encrypted archive was uploaded to.
    pub key: String,
    /// Encrypted archive size in bytes.
    pub size: u64,
    pub databases: usize,
    /// Backup objects deleted by retention pruning.
    pub pruned: usize,
    /// Retention failure after a successful upload. Upload success is still
    /// recorded so the scheduler does not re-upload every minute.
    pub prune_error: Option<String>,
}

/// Temporary directory removed on drop. The directory itself is always
/// owner-only because database snapshots and extracted plaintext live inside.
struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Result<Self, String> {
        Self::at(&std::env::temp_dir(), prefix)
    }

    /// Creates a fresh owner-only directory directly under `base`.
    fn at(base: &Path, prefix: &str) -> Result<Self, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        for _ in 0..100 {
            let dir = base.join(format!(
                "{prefix}{}-{nanos}-{}",
                std::process::id(),
                random_hex8()
            ));
            match DirBuilder::new().mode(0o700).create(&dir) {
                Ok(()) => return Ok(Self(dir)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!("cannot create {}: {error}", dir.display()));
                }
            }
        }
        Err(format!(
            "cannot create a unique temporary directory in {}",
            base.display()
        ))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn random_hex8() -> String {
    let mut bytes = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Recursive directory creation for sensitive staging trees: every newly
/// created component is owner-only, and symlinks are never followed.
fn create_dir_all_secure(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
                return Err(format!("{} is not a plain directory", path.display()));
            }
            return Ok(());
        }
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return Err(format!("cannot inspect {}: {error}", path.display()));
        }
        _ => {}
    }
    let parent = path
        .parent()
        .ok_or_else(|| format!("cannot create {}: no parent", path.display()))?;
    create_dir_all_secure(parent)?;
    match DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let metadata = fs::symlink_metadata(path)
                .map_err(|e| format!("cannot inspect {}: {e}", path.display()))?;
            if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
                Err(format!("{} is not a plain directory", path.display()))
            } else {
                Ok(())
            }
        }
        Err(error) => Err(format!("cannot create {}: {error}", path.display())),
    }
}

fn chmod_private(path: &Path) -> Result<(), String> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("cannot chmod {}: {e}", path.display()))
}

fn require_plain_file(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|e| format!("cannot inspect {}: {e}", path.display()))?;
    if metadata.file_type().is_symlink() {
        return Err(format!("{} is a symlink", path.display()));
    }
    if !metadata.file_type().is_file() {
        return Err(format!("{} is not a regular file", path.display()));
    }
    Ok(())
}

/// Checks `bots/` without following symlinks. Returns `Ok(false)` only when the
/// directory does not exist.
fn check_bots_dir(bots: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(bots) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
                return Err(format!("{} is not a plain directory", bots.display()));
            }
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("cannot inspect {}: {error}", bots.display())),
    }
}

/// Lists valid bot ids under `data_dir/bots/`. Invalid names (such as
/// `.trash-*`) are ignored; symlinked or unreadable valid bot directories and
/// database files fail instead of being silently skipped.
fn disk_bot_ids(data_dir: &Path, require_db: bool) -> Result<BTreeSet<String>, String> {
    let bots = data_dir.join("bots");
    if !check_bots_dir(&bots)? {
        return Ok(BTreeSet::new());
    }
    let mut entries = fs::read_dir(&bots)
        .map_err(|e| format!("cannot list {}: {e}", bots.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("cannot list {}: {e}", bots.display()))?;
    entries.sort_by_key(|e| e.file_name());
    let mut ids = BTreeSet::new();
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !valid_bot_id(&name) {
            continue;
        }
        let dir = entry.path();
        let metadata = fs::symlink_metadata(&dir)
            .map_err(|e| format!("cannot inspect {}: {e}", dir.display()))?;
        if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
            return Err(format!("{} is not a plain directory", dir.display()));
        }
        let db = dir.join("agent.db");
        match fs::symlink_metadata(&db) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("{} is a symlink", db.display()));
                }
                if !meta.file_type().is_file() {
                    return Err(format!("{} is not a regular file", db.display()));
                }
                ids.insert(name);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if !require_db {
                    ids.insert(name);
                }
            }
            Err(error) => return Err(format!("cannot inspect {}: {error}", db.display())),
        }
    }
    Ok(ids)
}

fn wait_for_roster_bot_db(bot_dir: &Path, db: &Path) -> Result<(), String> {
    // BotRegistry::create inserts the bots row right before opening the bot's
    // agent.db; give an in-progress creation a brief moment before failing.
    for attempt in 0..5 {
        match fs::symlink_metadata(bot_dir) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                    return Err(format!("{} is not a plain directory", bot_dir.display()));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && attempt < 4 => {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(error) => return Err(format!("cannot inspect {}: {error}", bot_dir.display())),
        }
        match fs::symlink_metadata(db) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("{} is a symlink", db.display()));
                }
                if !meta.file_type().is_file() {
                    return Err(format!("{} is not a regular file", db.display()));
                }
                return Ok(());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && attempt < 4 => {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            Err(error) => return Err(format!("cannot inspect {}: {error}", db.display())),
        }
    }
    require_plain_file(db)
}

fn snapshot_one(src: &Path, dest: &Path, rel: &str) -> Result<BackupDatabase, String> {
    if let Some(parent) = dest.parent() {
        create_dir_all_secure(parent)?;
    }
    SqliteStorage::snapshot_file(src, dest).map_err(|e| e.to_string())?;
    chmod_private(dest)?;
    File::open(dest)
        .and_then(|file| file.sync_all())
        .map_err(|e| format!("cannot fsync {}: {e}", dest.display()))?;
    let (sha256, size) = sha256_file(dest)?;
    Ok(BackupDatabase {
        path: rel.to_owned(),
        sha256,
        size,
    })
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Streams a file through SHA-256, returning (hex digest, byte size).
fn sha256_file(path: &Path) -> Result<(String, u64), String> {
    let mut file = File::open(path).map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 256 * 1024];
    let mut size = 0u64;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), size))
}

/// Snapshots root `agent.db` first, reads the bot roster from that snapshot
/// (unioned with any valid on-disk bot databases), snapshots every bot
/// database into an owner-only temp dir, packs them with `manifest.json` into
/// a `.tar.gz`, and seals the archive with `app_key`. Fails rather than
/// uploading a partial archive if the root or any expected bot database is
/// missing, symlinked, or unreadable.
pub fn build_encrypted_backup(
    data_dir: &Path,
    app_key: &AppKey,
    app_version: &str,
) -> Result<(Vec<u8>, BackupManifest), String> {
    let staging = TempDir::new("blob-1-backup-src-")?;
    let root_src = data_dir.join("agent.db");
    require_plain_file(&root_src)?;
    let root_dest = staging.path().join("agent.db");
    let mut databases = vec![snapshot_one(&root_src, &root_dest, "agent.db")?];

    let roster_bots: BTreeSet<String> = SqliteStorage::snapshot_bot_ids(&root_dest)
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|id| id != DEFAULT_BOT_ID)
        .collect();

    let mut bot_ids = disk_bot_ids(data_dir, true)?;
    bot_ids.extend(roster_bots.iter().cloned());

    if !bot_ids.is_empty() && !check_bots_dir(&data_dir.join("bots"))? {
        // Retry once in case the first non-default bot is mid-creation.
        std::thread::sleep(Duration::from_millis(50));
        if !check_bots_dir(&data_dir.join("bots"))? {
            return Err(format!(
                "bot directory {} is missing for registered bot(s)",
                data_dir.join("bots").display()
            ));
        }
    }

    for bot_id in bot_ids {
        if !valid_bot_id(&bot_id) {
            return Err(format!("invalid bot id in roster: {bot_id:?}"));
        }
        let bot_dir = data_dir.join("bots").join(&bot_id);
        let db = bot_dir.join("agent.db");
        if roster_bots.contains(&bot_id) {
            wait_for_roster_bot_db(&bot_dir, &db)?;
        } else {
            require_plain_file(&db)?;
        }
        let rel = format!("bots/{bot_id}/agent.db");
        let dest = staging.path().join(&rel);
        databases.push(snapshot_one(&db, &dest, &rel)?);
    }

    let manifest = BackupManifest {
        version: 1,
        created_at: unix_now(),
        app_version: app_version.to_owned(),
        databases,
    };
    let manifest_json =
        serde_json::to_vec(&manifest).map_err(|e| format!("cannot serialize manifest: {e}"))?;
    let manifest_path = staging.path().join("manifest.json");
    fs::write(&manifest_path, &manifest_json)
        .map_err(|e| format!("cannot write manifest.json: {e}"))?;
    chmod_private(&manifest_path)?;

    let gz = GzEncoder::new(Vec::new(), flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    tar.append_path_with_name(&manifest_path, "manifest.json")
        .map_err(|e| format!("cannot archive manifest.json: {e}"))?;
    for db in &manifest.databases {
        tar.append_path_with_name(staging.path().join(&db.path), db.path.as_str())
            .map_err(|e| format!("cannot archive {}: {e}", db.path))?;
    }
    let gz = tar
        .into_inner()
        .map_err(|e| format!("cannot finish tar archive: {e}"))?;
    let tarball = gz
        .finish()
        .map_err(|e| format!("cannot finish gzip: {e}"))?;
    let sealed = app_key.seal_archive(&tarball).map_err(|e| e.to_string())?;
    Ok((sealed, manifest))
}

/// Cross-process backup serialization. The lock file itself is not a backup
/// object; it only keeps CLI, web, and scheduler runs in different processes
/// from overlapping.
struct BackupFileLock(File);

impl Drop for BackupFileLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

fn backup_file_lock(data_dir: &Path) -> Result<BackupFileLock, String> {
    let path = data_dir.join(".backup.lock");
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .mode(0o600)
        .open(&path)
        .map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    match file.try_lock() {
        Ok(()) => Ok(BackupFileLock(file)),
        Err(std::fs::TryLockError::WouldBlock) => Err("A backup is already in progress".to_owned()),
        Err(std::fs::TryLockError::Error(error)) => {
            Err(format!("cannot lock {}: {error}", path.display()))
        }
    }
}

/// Builds, encrypts, and uploads a backup to `<prefix>/blob-1-backup-
/// <timestamp>-<random>.tar.gz.enc`, then deletes the oldest backups beyond
/// `keep` (0 disables pruning). Non-backup objects under `prefix` are
/// untouched. Retention failures are non-fatal once the upload succeeded.
pub async fn run_backup(
    s3: &S3Client,
    prefix: &str,
    keep: usize,
    data_dir: &Path,
    app_key: &AppKey,
    app_version: &str,
) -> Result<BackupRunResult, String> {
    let _process_lock = backup_file_lock(data_dir)?;
    let data_dir = data_dir.to_path_buf();
    let app_key = app_key.clone();
    let app_version = app_version.to_owned();
    let (sealed, manifest) = tokio::task::spawn_blocking(move || {
        build_encrypted_backup(&data_dir, &app_key, &app_version)
    })
    .await
    .map_err(|e| format!("backup task failed: {e}"))??;

    let scope = normalize_prefix(prefix);
    let stamp = amz_timestamp().0;
    let key = format!("{scope}blob-1-backup-{stamp}-{}.tar.gz.enc", random_hex8());
    s3.put_object(&key, sealed.clone(), "application/octet-stream")
        .await?;
    let size = sealed.len() as u64;
    let mut pruned = 0;
    let mut prune_error = None;
    if keep > 0 {
        match s3.list_objects(&scope).await {
            Ok(objects) => {
                for doomed in backups_to_delete(&objects, keep, &scope, Some(&key)) {
                    match s3.delete_object(&doomed).await {
                        Ok(()) => pruned += 1,
                        Err(error) => {
                            prune_error = Some(error);
                            break;
                        }
                    }
                }
            }
            Err(error) => prune_error = Some(error),
        }
    }
    Ok(BackupRunResult {
        key,
        size,
        databases: manifest.databases.len(),
        pruned,
        prune_error,
    })
}

/// Backup objects under `prefix`, newest first.
pub async fn list_backups(s3: &S3Client, prefix: &str) -> Result<Vec<S3Object>, String> {
    let scope = backup_scope(prefix);
    let mut backups: Vec<S3Object> = s3
        .list_objects(&scope)
        .await?
        .into_iter()
        .filter(|o| is_scoped_backup(&o.key, &scope))
        .collect();
    backups.sort_by(|a, b| backup_order(a, b, None));
    Ok(backups)
}

/// Reads the backup config from a consistent `VACUUM INTO` copy while the
/// caller holds the live root database locks. Reading a copy lets restore
/// acquire both real maintenance locks before touching the config at all —
/// opening the live `SqliteStorage` would itself need the shared maintenance
/// lock that restore must exclusively own.
pub(crate) fn read_backup_config_root_locked(
    data_dir: &Path,
    app_key: &AppKey,
) -> Result<Option<storage::BackupConfig>, String> {
    let src = data_dir.join("agent.db");
    match fs::symlink_metadata(&src) {
        Ok(_) => require_plain_file(&src)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("cannot inspect {}: {error}", src.display())),
    }
    let snapshot = TempDir::new("blob-1-restore-config-")?;
    let copy = snapshot.path().join("agent.db");
    SqliteStorage::snapshot_file(&src, &copy).map_err(|e| e.to_string())?;
    chmod_private(&copy)?;
    let store = SqliteStorage::open(&copy, Some(app_key.clone())).map_err(|e| e.to_string())?;
    store.backup_config().map_err(|e| e.to_string())
}

/// Decrypts `encrypted` and restores every database it contains into
/// `data_dir`. The root database is locked before decryption; existing bot
/// databases are locked before staging, and any additional manifest targets
/// are locked before the atomic install. Verified replacements stage in an
/// owner-only directory on the destination filesystem, original databases and
/// their WAL sidecars are moved aside intact, and any failure rolls completed
/// swaps back in reverse.
#[cfg(test)]
pub fn restore_encrypted_backup(
    data_dir: &Path,
    app_key: &AppKey,
    encrypted: &[u8],
) -> Result<BackupManifest, String> {
    let root_db = data_dir.join("agent.db");
    let _root_lock = crate::runtime::lock_db(&root_db)
        .map_err(|e| format!("cannot lock {}: {e}", root_db.display()))?;
    restore_encrypted_backup_root_locked(data_dir, app_key, encrypted)
}

/// Summary of a completed `rekey_databases` run.
#[derive(Debug)]
pub struct RekeySummary {
    /// `(archive-relative db path, reencrypted_rows)` for every rotated DB.
    pub databases: Vec<(String, usize)>,
}

/// Re-encrypts root `agent.db` and every `bots/<id>/agent.db` under `new_key`.
/// Holds the root and bot database locks, snapshots each database into
/// owner-only staging, rekeys and verifies every copy, then swaps them all in
/// with the same rollback as restore.
pub fn rekey_databases(
    data_dir: &Path,
    old_key: &AppKey,
    new_key: &AppKey,
) -> Result<RekeySummary, String> {
    new_key.validate().map_err(|e| e.to_string())?;
    if old_key == new_key {
        return Err("new BLOB_1_APP_KEY must differ from current BLOB_1_APP_KEY".into());
    }
    let root_db = data_dir.join("agent.db");
    let _root_lock = crate::runtime::lock_db(&root_db)
        .map_err(|e| format!("cannot lock {}: {e}", root_db.display()))?;
    let mut bot_locks = lock_existing_bots(data_dir)?;
    require_plain_file(&root_db)?;
    validate_target_files(&root_db)?;

    let staging = TempDir::at(data_dir, ".rekey-staging-")?;
    let root_staged = staging.path().join("agent.db");
    SqliteStorage::snapshot_file(&root_db, &root_staged).map_err(|e| e.to_string())?;

    let mut bot_ids = disk_bot_ids(data_dir, true)?;
    bot_ids.extend(
        SqliteStorage::snapshot_bot_ids(&root_staged)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|id| id != DEFAULT_BOT_ID),
    );
    let mut db_paths = vec!["agent.db".to_owned()];
    for bot_id in bot_ids {
        if !valid_bot_id(&bot_id) {
            return Err(format!("invalid bot id in roster: {bot_id:?}"));
        }
        let bot_db = data_dir.join("bots").join(&bot_id).join("agent.db");
        require_plain_file(&bot_db)?;
        validate_target_files(&bot_db)?;
        if !bot_locks.contains_key(&bot_id) {
            let lock = crate::runtime::lock_db(&bot_db)
                .map_err(|e| format!("cannot lock {}: {e}", bot_db.display()))?;
            bot_locks.insert(bot_id.clone(), lock);
        }
        let rel = format!("bots/{bot_id}/agent.db");
        let staged = staging.path().join(&rel);
        if let Some(parent) = staged.parent() {
            create_dir_all_secure(parent)?;
        }
        SqliteStorage::snapshot_file(&bot_db, &staged).map_err(|e| e.to_string())?;
        db_paths.push(rel);
    }

    // Rekey and verify every staged copy before touching a live file.
    let mut summary = Vec::with_capacity(db_paths.len());
    for rel in &db_paths {
        let staged = staging.path().join(rel);
        let report = SqliteStorage::rekey_file(&staged, old_key, new_key)
            .map_err(|e| format!("cannot rekey {rel}: {e}"))?;
        chmod_private(&staged)?;
        File::open(&staged)
            .and_then(|file| file.sync_all())
            .map_err(|e| format!("cannot fsync {}: {e}", staged.display()))?;
        summary.push((rel.clone(), report.reencrypted_rows));
    }
    install_databases(data_dir, staging.path(), &db_paths)?;
    Ok(RekeySummary { databases: summary })
}

/// Restore variant for the CLI, which acquires the root locks itself before
/// listing/downloading the archive. The caller must hold both `<db>.lock` and
/// `<db>.maint.lock` for `data_dir/agent.db` until this returns.
pub(crate) fn restore_encrypted_backup_root_locked(
    data_dir: &Path,
    app_key: &AppKey,
    encrypted: &[u8],
) -> Result<BackupManifest, String> {
    create_dir_all_secure(data_dir)?;
    // Lock every existing bot database before staging so untouched bots cannot
    // be opened concurrently during restore.
    let mut bot_locks = lock_existing_bots(data_dir)?;
    let prepared = prepare_restore(data_dir, app_key, encrypted)?;
    validate_restore_targets(data_dir, &prepared.manifest)?;
    lock_manifest_bots(data_dir, &prepared.manifest, &mut bot_locks)?;
    let paths: Vec<String> = prepared
        .manifest
        .databases
        .iter()
        .map(|db| db.path.clone())
        .collect();
    install_databases(data_dir, prepared.staging.path(), &paths)?;
    Ok(prepared.manifest)
}

struct PreparedRestore {
    staging: TempDir,
    manifest: BackupManifest,
}

/// Decrypts, extracts, and verifies an archive into owner-only staging on the
/// destination filesystem. No live database path is touched here.
fn prepare_restore(
    data_dir: &Path,
    app_key: &AppKey,
    encrypted: &[u8],
) -> Result<PreparedRestore, String> {
    let tarball = app_key.open_archive(encrypted).map_err(|e| e.to_string())?;
    let staging = TempDir::at(data_dir, ".restore-staging-")?;
    let mut extracted = unpack_tar_gz(&tarball, staging.path())?;
    extracted.retain(|path| path != "manifest.json");
    extracted.sort();
    if extracted.windows(2).any(|w| w[0] == w[1]) {
        return Err("backup archive contains duplicate entries".into());
    }

    let manifest_bytes = fs::read(staging.path().join("manifest.json"))
        .map_err(|_| "backup archive is missing manifest.json".to_owned())?;
    let manifest: BackupManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| format!("backup manifest is invalid: {e}"))?;
    if manifest.version != 1 {
        return Err(format!(
            "unsupported backup manifest version {}",
            manifest.version
        ));
    }
    let mut paths: Vec<&str> = manifest
        .databases
        .iter()
        .map(|db| db.path.as_str())
        .collect();
    paths.sort_unstable();
    if paths.windows(2).any(|w| w[0] == w[1]) {
        return Err("backup manifest lists a database twice".into());
    }

    // The archive must contain exactly the manifest's databases — nothing
    // more, so a planted file can never be restored unchecked.
    if extracted != paths {
        return Err("backup archive contents do not match its manifest".into());
    }
    for db in &manifest.databases {
        verify_database(staging.path(), db)?;
    }
    Ok(PreparedRestore { staging, manifest })
}

/// Extracts the 16-byte UTC timestamp (`YYYYMMDDTHHMMSSZ`) from a backup key
/// matching `blob-1-backup-YYYYMMDDTHHMMSSZ[-<8 lowercase hex>].tar.gz.enc`.
/// Validates purely on byte slices so multibyte UTF-8 keys can never panic.
fn backup_key_timestamp(key: &str) -> Option<&[u8]> {
    let name = key.rsplit('/').next().unwrap_or(key);
    let stamp = name
        .strip_prefix("blob-1-backup-")?
        .strip_suffix(".tar.gz.enc")?;
    let bytes = stamp.as_bytes();
    if bytes.len() != 16 && bytes.len() != 25 {
        return None;
    }
    if !bytes[..8].iter().all(u8::is_ascii_digit)
        || bytes[8] != b'T'
        || !bytes[9..15].iter().all(u8::is_ascii_digit)
        || bytes[15] != b'Z'
    {
        return None;
    }
    if bytes.len() == 25
        && (bytes[16] != b'-'
            || !bytes[17..]
                .iter()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b)))
    {
        return None;
    }
    Some(&bytes[..16])
}

/// Backup object keys look like `blob-1-backup-YYYYMMDDTHHMMSSZ` followed by
/// an optional `-<8 lowercase hex chars>` collision suffix and `.tar.gz.enc`.
fn is_backup_key(key: &str) -> bool {
    backup_key_timestamp(key).is_some()
}

/// The listing prefix that scopes backups to exactly `<prefix>/` — the
/// trailing slash keeps sibling prefixes like `pfx-other/` out of `pfx`'s
/// retention. Empty string means bucket root.
fn backup_scope(prefix: &str) -> String {
    normalize_prefix(prefix)
}

/// A backup key directly inside `scope` (`""` = bucket root): the filename
/// must match the backup pattern and no extra path segments may follow.
fn is_scoped_backup(key: &str, scope: &str) -> bool {
    match key.strip_prefix(scope) {
        Some(rest) => !rest.contains('/') && is_backup_key(rest),
        None => false,
    }
}

/// Newest-first order: compare the embedded UTC timestamp first, keep
/// `prefer_key` ahead of same-second peers so `keep=1` never deletes the
/// upload that just completed, then compare S3 `last_modified`, then full key.
fn backup_order(
    a: &S3Object,
    b: &S3Object,
    prefer_key: Option<&str>,
) -> std::cmp::Ordering {
    backup_key_timestamp(&b.key)
        .cmp(&backup_key_timestamp(&a.key))
        .then_with(|| match prefer_key {
            Some(key) => (b.key == key).cmp(&(a.key == key)),
            None => std::cmp::Ordering::Equal,
        })
        .then_with(|| b.last_modified.cmp(&a.last_modified))
        .then_with(|| b.key.cmp(&a.key))
}

/// Keys to delete for retention: everything past the newest `keep` backups
/// directly inside `scope`. Other objects are ignored.
fn backups_to_delete(
    objects: &[S3Object],
    keep: usize,
    scope: &str,
    current_key: Option<&str>,
) -> Vec<String> {
    let mut backups: Vec<&S3Object> = objects
        .iter()
        .filter(|o| is_scoped_backup(&o.key, scope))
        .collect();
    backups.sort_by(|a, b| backup_order(a, b, current_key));
    backups
        .into_iter()
        .skip(keep)
        .map(|o| o.key.clone())
        .collect()
}

/// Extracts a `.tar.gz` into `dest`, rejecting absolute paths, `..`,
/// backslashes, links, and anything that is not a file or directory.
/// Extracted files are owner-only and fsynced. Returns the relative paths of
/// extracted regular files.
fn unpack_tar_gz(bytes: &[u8], dest: &Path) -> Result<Vec<String>, String> {
    let decoder = GzDecoder::new(bytes);
    let mut archive = tar::Archive::new(decoder);
    let mut files = Vec::new();
    let entries = archive
        .entries()
        .map_err(|e| format!("cannot read backup archive: {e}"))?;
    for entry in entries {
        let mut entry = entry.map_err(|e| format!("cannot read backup archive: {e}"))?;
        let entry_type = entry.header().entry_type();
        if !matches!(
            entry_type,
            tar::EntryType::Regular | tar::EntryType::Directory
        ) {
            return Err(format!(
                "backup archive contains a non-file entry ({entry_type:?})"
            ));
        }
        let raw = entry
            .path()
            .map_err(|e| format!("cannot read archive path: {e}"))?;
        let rel = validate_archive_path(&raw)?;
        let out = dest.join(&rel);
        match entry_type {
            tar::EntryType::Directory => {
                create_dir_all_secure(&out)?;
            }
            _ => {
                if let Some(parent) = out.parent() {
                    create_dir_all_secure(parent)?;
                }
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&out)
                    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
                std::io::copy(&mut entry, &mut file)
                    .map_err(|e| format!("cannot extract {}: {e}", out.display()))?;
                file.sync_all()
                    .map_err(|e| format!("cannot fsync {}: {e}", out.display()))?;
                files.push(rel);
            }
        }
    }
    Ok(files)
}

/// Converts a tar path into a safe `/`-separated relative path.
fn validate_archive_path(path: &Path) -> Result<String, String> {
    let raw = path.to_str().ok_or("backup archive path is not UTF-8")?;
    if raw.contains('\\') || raw.contains('\0') {
        return Err(format!("unsafe path in backup archive: {raw:?}"));
    }
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                parts.push(part.to_str().ok_or("backup archive path is not UTF-8")?)
            }
            Component::CurDir => {}
            _ => return Err(format!("unsafe path in backup archive: {raw:?}")),
        }
    }
    if parts.is_empty() {
        return Err("empty path in backup archive".into());
    }
    Ok(parts.join("/"))
}

/// Archive path for a database: `agent.db` or `bots/<id>/agent.db`.
fn allowed_db_path(path: &str) -> bool {
    if path == "agent.db" {
        return true;
    }
    let Some(rest) = path.strip_prefix("bots/") else {
        return false;
    };
    let Some(id) = rest.strip_suffix("/agent.db") else {
        return false;
    };
    valid_bot_id(id)
}

fn bot_id_from_db_path(path: &str) -> Option<&str> {
    path.strip_prefix("bots/")?.strip_suffix("/agent.db")
}

/// Confirms the staged file for `db` sits at an allowed path and matches the
/// manifest's SHA-256 and size.
fn verify_database(staging: &Path, db: &BackupDatabase) -> Result<(), String> {
    if !allowed_db_path(&db.path) {
        return Err(format!(
            "backup manifest has an invalid database path {:?}",
            db.path
        ));
    }
    let file = staging.join(&db.path);
    let (sha256, size) =
        sha256_file(&file).map_err(|e| format!("cannot read {:?} from backup: {e}", db.path))?;
    if sha256 != db.sha256 || size != db.size {
        return Err(format!(
            "backup database {:?} failed integrity verification",
            db.path
        ));
    }
    Ok(())
}

fn validate_restore_targets(data_dir: &Path, manifest: &BackupManifest) -> Result<(), String> {
    let bots = data_dir.join("bots");
    match fs::symlink_metadata(&bots) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
                return Err(format!("{} is not a plain directory", bots.display()));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("cannot inspect {}: {error}", bots.display())),
    }
    for db in &manifest.databases {
        let dest = data_dir.join(&db.path);
        if let Some(bot_id) = bot_id_from_db_path(&db.path) {
            let bot_dir = bots.join(bot_id);
            match fs::symlink_metadata(&bot_dir) {
                Ok(metadata) => {
                    if metadata.file_type().is_symlink() || !metadata.file_type().is_dir() {
                        return Err(format!("{} is not a plain directory", bot_dir.display()));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    create_dir_all_secure(&bot_dir)?;
                }
                Err(error) => {
                    return Err(format!("cannot inspect {}: {error}", bot_dir.display()));
                }
            }
        }
        validate_target_files(&dest)?;
    }
    Ok(())
}

/// The live database and its SQLite sidecars must be plain files when they
/// exist; restoring through a symlink or replacing a directory is rejected.
fn validate_target_files(dest: &Path) -> Result<(), String> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let path = suffixed(dest, suffix);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err(format!("{} is a symlink", path.display()));
                }
                if !metadata.file_type().is_file() {
                    return Err(format!("{} is not a regular file", path.display()));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("cannot inspect {}: {error}", path.display())),
        }
    }
    Ok(())
}

fn lock_existing_bots(data_dir: &Path) -> Result<BTreeMap<String, crate::runtime::DbLock>, String> {
    let mut locks = BTreeMap::new();
    for bot_id in disk_bot_ids(data_dir, false)? {
        let db = data_dir.join("bots").join(&bot_id).join("agent.db");
        let lock = crate::runtime::lock_db(&db)
            .map_err(|e| format!("cannot lock {}: {e}", db.display()))?;
        locks.insert(bot_id, lock);
    }
    Ok(locks)
}

fn lock_manifest_bots(
    data_dir: &Path,
    manifest: &BackupManifest,
    locks: &mut BTreeMap<String, crate::runtime::DbLock>,
) -> Result<(), String> {
    let bot_ids: BTreeSet<&str> = manifest
        .databases
        .iter()
        .filter_map(|db| bot_id_from_db_path(&db.path))
        .collect();
    for bot_id in bot_ids {
        if locks.contains_key(bot_id) {
            continue;
        }
        let db = data_dir.join("bots").join(bot_id).join("agent.db");
        let lock = crate::runtime::lock_db(&db)
            .map_err(|e| format!("cannot lock {}: {e}", db.display()))?;
        locks.insert(bot_id.to_owned(), lock);
    }
    Ok(())
}

fn suffixed(path: &Path, suffix: &str) -> PathBuf {
    let mut value = path.as_os_str().to_owned();
    value.push(suffix);
    PathBuf::from(value)
}

fn fsync_dir(path: &Path) -> Result<(), String> {
    File::open(path)
        .and_then(|file| file.sync_all())
        .map_err(|e| format!("cannot fsync {}: {e}", path.display()))
}

struct SwappedDb {
    dest: PathBuf,
    originals: Vec<(PathBuf, PathBuf)>,
    replacement_attempted: bool,
}

impl SwappedDb {
    fn new(dest: PathBuf) -> Self {
        Self {
            dest,
            originals: Vec::new(),
            replacement_attempted: false,
        }
    }
}

/// Moves `dest` and every SQLite sidecar into the mirror path under
/// `originals_dir`, then renames the staged replacement into place. Returning
/// the partial swap on error lets the caller roll back exactly what moved.
fn swap_database(
    data_dir: &Path,
    staging: &Path,
    originals_dir: &Path,
    rel_path: &str,
    fail_after_originals: bool,
) -> Result<SwappedDb, (String, SwappedDb)> {
    let src = staging.join(rel_path);
    let dest = data_dir.join(rel_path);
    let backup = originals_dir.join(rel_path);
    let mut swapped = SwappedDb::new(dest.clone());

    if let Some(parent) = backup.parent() {
        if let Err(error) = create_dir_all_secure(parent) {
            return Err((error, swapped));
        }
    }
    if let Some(parent) = src.parent() {
        if let Err(error) = fsync_dir(parent) {
            return Err((error, swapped));
        }
    }
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let original = suffixed(&dest, suffix);
        match fs::symlink_metadata(&original) {
            Ok(_) => {
                let preserved = suffixed(&backup, suffix);
                if let Err(error) = fs::rename(&original, &preserved) {
                    return Err((
                        format!("cannot preserve {}: {error}", original.display()),
                        swapped,
                    ));
                }
                swapped.originals.push((preserved, original));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err((
                    format!("cannot inspect {}: {error}", original.display()),
                    swapped,
                ));
            }
        }
    }
    if let Some(parent) = backup.parent() {
        if let Err(error) = fsync_dir(parent) {
            return Err((error, swapped));
        }
    }
    if fail_after_originals {
        return Err(("injected install failure".to_owned(), swapped));
    }

    swapped.replacement_attempted = true;
    if let Err(error) = fs::rename(&src, &dest) {
        return Err((
            format!("cannot restore {}: {error}", dest.display()),
            swapped,
        ));
    }
    if let Some(parent) = dest.parent() {
        if let Err(error) = fsync_dir(parent) {
            return Err((error, swapped));
        }
    }
    Ok(swapped)
}

fn remove_file_if_exists(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("cannot remove {}: {error}", path.display())),
    }
}

/// Rolls completed and partial swaps back in reverse order. Original `-wal`,
/// `-shm`, and `-journal` files are renamed back with their database so
/// committed WAL data is never discarded.
fn rollback_swapped(swapped: &[SwappedDb]) -> Result<(), String> {
    for swap in swapped.iter().rev() {
        if swap.replacement_attempted {
            for suffix in ["", "-wal", "-shm", "-journal"] {
                remove_file_if_exists(&suffixed(&swap.dest, suffix))?;
            }
        }
        for (preserved, original) in swap.originals.iter().rev() {
            if fs::symlink_metadata(preserved).is_err() {
                continue;
            }
            if fs::symlink_metadata(original).is_ok() {
                remove_file_if_exists(original)?;
            }
            fs::rename(preserved, original).map_err(|e| {
                format!(
                    "cannot roll back {} to {}: {e}",
                    preserved.display(),
                    original.display()
                )
            })?;
        }
        if let Some(parent) = swap.dest.parent() {
            let _ = fsync_dir(parent);
        }
    }
    Ok(())
}

fn install_databases(data_dir: &Path, staging: &Path, paths: &[String]) -> Result<(), String> {
    install_databases_inner(data_dir, staging, paths, None)
}

/// Installs databases in sorted order inside one owner-only originals dir on
/// the destination filesystem. `fail_after_originals` is test-only fault
/// injection used to exercise rollback of a later database.
fn install_databases_inner(
    data_dir: &Path,
    staging: &Path,
    paths: &[String],
    fail_after_originals: Option<usize>,
) -> Result<(), String> {
    let originals = TempDir::at(data_dir, ".restore-orig-")?;
    let mut ordered: Vec<&String> = paths.iter().collect();
    ordered.sort();
    let mut swapped = Vec::new();
    for (index, path) in ordered.into_iter().enumerate() {
        match swap_database(
            data_dir,
            staging,
            originals.path(),
            path,
            fail_after_originals == Some(index),
        ) {
            Ok(swap) => swapped.push(swap),
            Err((error, partial)) => {
                swapped.push(partial);
                return Err(match rollback_swapped(&swapped) {
                    Ok(()) => error,
                    Err(rollback) => {
                        // Rollback failure is the one case where the originals
                        // must survive: deleting this directory would destroy
                        // the only intact copies of the pre-restore databases.
                        let preserved = originals.path().to_path_buf();
                        std::mem::forget(originals);
                        return Err(format!(
                            "{error}; rollback also failed: {rollback}; originals preserved at {}",
                            preserved.display()
                        ));
                    }
                });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use storage::{BotStore, SecretStore};

    fn temp_dir(tag: &str) -> TempDir {
        TempDir::new(tag).unwrap()
    }

    /// Builds a data dir with a root `agent.db` and `bots/sunday/agent.db`,
    /// each holding a distinguishable secret.
    fn seeded_data_dir(tag: &str) -> (TempDir, AppKey) {
        let dir = temp_dir(tag);
        let key = AppKey::new("backup test passphrase".into());
        let root = SqliteStorage::open(dir.path().join("agent.db"), Some(key.clone())).unwrap();
        root.set_secret("ROOT_SECRET", "root-value", 1).unwrap();
        drop(root);
        let bot_dir = dir.path().join("bots").join("sunday");
        fs::create_dir_all(&bot_dir).unwrap();
        let bot = SqliteStorage::open(bot_dir.join("agent.db"), Some(key.clone())).unwrap();
        bot.set_secret("BOT_SECRET", "bot-value", 2).unwrap();
        drop(bot);
        (dir, key)
    }

    #[test]
    fn backup_restore_round_trip() {
        let (dir, key) = seeded_data_dir("blob-1-backup-rt-");
        let (sealed, manifest) = build_encrypted_backup(dir.path(), &key, "0.0.0-test").unwrap();
        assert_eq!(manifest.version, 1);
        assert_eq!(
            manifest
                .databases
                .iter()
                .map(|db| db.path.as_str())
                .collect::<Vec<_>>(),
            ["agent.db", "bots/sunday/agent.db"]
        );

        let restored = temp_dir("blob-1-restore-rt-");
        let manifest = restore_encrypted_backup(restored.path(), &key, &sealed).unwrap();
        assert_eq!(manifest.databases.len(), 2);

        let root =
            SqliteStorage::open(restored.path().join("agent.db"), Some(key.clone())).unwrap();
        assert_eq!(
            root.secret_value("ROOT_SECRET").unwrap().as_deref(),
            Some("root-value")
        );
        drop(root);
        let bot = SqliteStorage::open(
            restored.path().join("bots").join("sunday").join("agent.db"),
            Some(key.clone()),
        )
        .unwrap();
        assert_eq!(
            bot.secret_value("BOT_SECRET").unwrap().as_deref(),
            Some("bot-value")
        );
        drop(bot);

        // Repeat restores replace atomically without leaving legacy backup files.
        restore_encrypted_backup(restored.path(), &key, &sealed).unwrap();
        assert!(!restored.path().join("agent.db.pre-restore").exists());
    }

    #[test]
    fn locked_config_snapshot_reads_sealed_backup_config() {
        let dir = temp_dir("blob-1-config-snapshot-");
        let key = AppKey::new("backup test passphrase".into());
        let store = SqliteStorage::open(dir.path().join("agent.db"), Some(key.clone())).unwrap();
        let config = storage::BackupConfig {
            enabled: true,
            endpoint: "https://s3.example.com".into(),
            region: "auto".into(),
            bucket: "bucket".into(),
            prefix: "pfx".into(),
            access_key_id: "access".into(),
            secret_access_key: "secret".into(),
            path_style: true,
            every: 3_600,
            keep: 7,
        };
        store.save_backup_config(&config).unwrap();

        let read = read_backup_config_root_locked(dir.path(), &key)
            .unwrap()
            .unwrap();
        assert_eq!(read, config);
    }

    #[test]
    fn restore_requires_root_database_lock() {
        let (source, key) = seeded_data_dir("blob-1-backup-lock-src-");
        let (sealed, _) = build_encrypted_backup(source.path(), &key, "0.0.0-test").unwrap();
        let target = temp_dir("blob-1-restore-lock-");
        let shared =
            SqliteStorage::open_shared(target.path().join("agent.db"), Some(key.clone())).unwrap();
        assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_err());
        drop(shared);
        assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_ok());
    }

    #[test]
    fn restore_rejects_wrong_key_without_touching_target() {
        let (dir, key) = seeded_data_dir("blob-1-backup-wk-");
        let (sealed, _) = build_encrypted_backup(dir.path(), &key, "0.0.0-test").unwrap();
        let wrong = AppKey::new("wrong passphrase".into());
        let target = temp_dir("blob-1-restore-wk-");
        assert!(restore_encrypted_backup(target.path(), &wrong, &sealed).is_err());
        assert!(!target.path().join("agent.db").exists());
        assert!(!target.path().join("bots").exists());
    }

    /// Packs `files` into a .tar.gz and seals it with `key`.
    fn sealed_archive(key: &AppKey, files: &[(&str, &[u8])]) -> Vec<u8> {
        let gz = GzEncoder::new(Vec::new(), flate2::Compression::default());
        let mut tar = tar::Builder::new(gz);
        for (name, data) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, *name, *data).unwrap();
        }
        let tarball = tar.into_inner().unwrap().finish().unwrap();
        key.seal_archive(&tarball).unwrap()
    }

    /// Packs a single entry whose tar name is written verbatim, bypassing the
    /// tar crate's `..` validation — for hostile-input tests.
    fn sealed_archive_raw_name(key: &AppKey, name: &str, data: &[u8]) -> Vec<u8> {
        let gz = GzEncoder::new(Vec::new(), flate2::Compression::default());
        let mut tar = tar::Builder::new(gz);
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Regular);
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
        header.set_cksum();
        tar.append(&header, data).unwrap();
        let tarball = tar.into_inner().unwrap().finish().unwrap();
        key.seal_archive(&tarball).unwrap()
    }

    #[test]
    fn restore_rejects_tampered_and_unsafe_archives() {
        let key = AppKey::new("tamper passphrase".into());
        let manifest = BackupManifest {
            version: 1,
            created_at: 1,
            app_version: "test".into(),
            databases: vec![BackupDatabase {
                path: "agent.db".into(),
                sha256: "00".repeat(32),
                size: 4,
            }],
        };
        let manifest_json = serde_json::to_vec(&manifest).unwrap();
        let sealed = sealed_archive(
            &key,
            &[("manifest.json", &manifest_json), ("agent.db", b"data")],
        );
        let target = temp_dir("blob-1-restore-tamper-");
        let error = restore_encrypted_backup(target.path(), &key, &sealed).unwrap_err();
        assert!(error.contains("integrity"), "{error}");
        assert!(!target.path().join("agent.db").exists());

        // Path traversal entries are rejected during unpack.
        let sealed = sealed_archive_raw_name(&key, "../evil", b"x");
        assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_err());
        // A database path outside the allowed shapes is rejected too.
        for path in ["etc/agent.db", "bots/.trash-sunday/agent.db"] {
            let bad_manifest = BackupManifest {
                databases: vec![BackupDatabase {
                    path: path.into(),
                    sha256: "00".repeat(32),
                    size: 1,
                }],
                ..manifest.clone()
            };
            let bad_json = serde_json::to_vec(&bad_manifest).unwrap();
            let sealed = sealed_archive(&key, &[("manifest.json", &bad_json), (path, b"x")]);
            assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_err());
        }
    }

    #[test]
    fn backup_scan_rejects_symlinks_and_missing_root_while_skipping_trash() {
        let dir = temp_dir("blob-1-backup-scan-");
        let key = AppKey::new("scan passphrase".into());
        // Missing root DB fails instead of producing a partial archive.
        assert!(build_encrypted_backup(dir.path(), &key, "0.0.0-test").is_err());

        let root = SqliteStorage::open(dir.path().join("agent.db"), Some(key.clone())).unwrap();
        root.create_bot("sunday", "Sunday", 1).unwrap();
        drop(root);
        let sunday = dir.path().join("bots").join("sunday");
        fs::create_dir_all(&sunday).unwrap();
        // Registered bot without its agent.db fails instead of silently omitting it.
        assert!(build_encrypted_backup(dir.path(), &key, "0.0.0-test").is_err());

        let bot = SqliteStorage::open(sunday.join("agent.db"), Some(key.clone())).unwrap();
        drop(bot);
        // .trash-* directories are ignored cleanly.
        let trash = dir.path().join("bots").join(".trash-sunday");
        fs::create_dir_all(&trash).unwrap();
        fs::write(trash.join("agent.db"), b"trash").unwrap();
        let (_, manifest) = build_encrypted_backup(dir.path(), &key, "0.0.0-test").unwrap();
        assert_eq!(
            manifest
                .databases
                .iter()
                .map(|db| db.path.as_str())
                .collect::<Vec<_>>(),
            ["agent.db", "bots/sunday/agent.db"]
        );

        // A symlinked valid bot directory or DB fails the backup instead of being skipped.
        let bot_symlink = dir.path().join("bots").join("linked");
        std::os::unix::fs::symlink(&sunday, &bot_symlink).unwrap();
        assert!(build_encrypted_backup(dir.path(), &key, "0.0.0-test").is_err());
        fs::remove_file(&bot_symlink).unwrap();

        let linked_db_dir = dir.path().join("bots").join("linked-db");
        fs::create_dir_all(&linked_db_dir).unwrap();
        let outside = dir.path().join("outside.db");
        fs::write(&outside, b"outside").unwrap();
        std::os::unix::fs::symlink(&outside, linked_db_dir.join("agent.db")).unwrap();
        assert!(build_encrypted_backup(dir.path(), &key, "0.0.0-test").is_err());
    }

    #[test]
    fn restore_locks_existing_bots_absent_from_archive() {
        let source = temp_dir("blob-1-backup-root-only-");
        let key = AppKey::new("root only passphrase".into());
        let root = SqliteStorage::open(source.path().join("agent.db"), Some(key.clone())).unwrap();
        drop(root);
        let (sealed, _) = build_encrypted_backup(source.path(), &key, "0.0.0-test").unwrap();

        let target = temp_dir("blob-1-restore-other-bot-");
        let other_dir = target.path().join("bots").join("other");
        fs::create_dir_all(&other_dir).unwrap();
        let shared =
            SqliteStorage::open_shared(other_dir.join("agent.db"), Some(key.clone())).unwrap();
        assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_err());
        drop(shared);
        assert!(restore_encrypted_backup(target.path(), &key, &sealed).is_ok());
    }

    #[test]
    fn restore_rejects_symlinked_bot_directory() {
        let (dir, key) = seeded_data_dir("blob-1-backup-symlink-src-");
        let (sealed, _) = build_encrypted_backup(dir.path(), &key, "0.0.0-test").unwrap();
        let target = temp_dir("blob-1-restore-symlink-");
        let elsewhere = temp_dir("blob-1-restore-elsewhere-");
        std::os::unix::fs::symlink(elsewhere.path(), target.path().join("bots")).unwrap();

        let error = restore_encrypted_backup(target.path(), &key, &sealed).unwrap_err();
        assert!(error.contains("not a plain directory"), "{error}");
        assert!(!target.path().join("agent.db").exists());
    }

    #[test]
    fn failed_later_install_rolls_back_original_databases_and_wal_sidecars() {
        let (source, key) = seeded_data_dir("blob-1-backup-rb-src-");
        let (sealed, _) = build_encrypted_backup(source.path(), &key, "0.0.0-test").unwrap();
        let target = temp_dir("blob-1-restore-rb-");
        fs::write(target.path().join("agent.db"), b"original-root").unwrap();
        fs::write(target.path().join("agent.db-wal"), b"root-wal").unwrap();
        fs::write(target.path().join("agent.db-shm"), b"root-shm").unwrap();
        let bot_dir = target.path().join("bots").join("sunday");
        fs::create_dir_all(&bot_dir).unwrap();
        fs::write(bot_dir.join("agent.db"), b"original-bot").unwrap();
        fs::write(bot_dir.join("agent.db-wal"), b"bot-wal").unwrap();

        let prepared = prepare_restore(target.path(), &key, &sealed).unwrap();
        let paths: Vec<String> = prepared
            .manifest
            .databases
            .iter()
            .map(|db| db.path.clone())
            .collect();
        let error = install_databases_inner(
            target.path(),
            prepared.staging.path(),
            &paths,
            Some(1),
        )
        .unwrap_err();
        assert!(error.contains("injected install failure"), "{error}");

        assert_eq!(
            fs::read(target.path().join("agent.db")).unwrap(),
            b"original-root"
        );
        assert_eq!(
            fs::read(target.path().join("agent.db-wal")).unwrap(),
            b"root-wal"
        );
        assert_eq!(
            fs::read(target.path().join("agent.db-shm")).unwrap(),
            b"root-shm"
        );
        assert_eq!(fs::read(bot_dir.join("agent.db")).unwrap(), b"original-bot");
        assert_eq!(fs::read(bot_dir.join("agent.db-wal")).unwrap(), b"bot-wal");
        assert!(
            !fs::read_dir(target.path())
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".restore-orig-")),
            "originals staging dir was not cleaned up"
        );
    }

    #[test]
    fn backup_file_lock_serializes_processes() {
        let dir = temp_dir("blob-1-backup-lock-");
        let first = backup_file_lock(dir.path()).unwrap();
        assert!(backup_file_lock(dir.path()).is_err());
        drop(first);
        assert!(backup_file_lock(dir.path()).is_ok());
    }

    #[test]
    fn temp_dirs_are_owner_only() {
        let dir = temp_dir("blob-1-backup-mode-");
        let mode = fs::metadata(dir.path()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }

    #[test]
    fn backup_key_pattern_requires_timestamp_and_lowercase_hex_suffix() {
        assert!(is_backup_key("blob-1-backup-20260101T000000Z.tar.gz.enc"));
        assert!(is_backup_key(
            "blob-1-backup-20260101T000000Z-deadbeef.tar.gz.enc"
        ));
        assert!(!is_backup_key("blob-1-backup-manual.tar.gz.enc"));
        assert!(!is_backup_key(
            "blob-1-backup-20260101T000000Z-DEADBEEF.tar.gz.enc"
        ));
        assert!(!is_backup_key(
            "blob-1-backup-20260101T000000Z-deadbee.tar.gz.enc"
        ));
        assert!(!is_backup_key("blob-1-backup-20260101000000Z.tar.gz.enc"));
        // Multibyte UTF-8 across the 16-byte boundary must return false without panicking.
        assert!(!is_backup_key(
            "blob-1-backup-20260101T00000\u{00e9}a-deadbeef.tar.gz.enc"
        ));
    }

    #[test]
    fn retention_keeps_newest_and_ignores_other_objects() {
        let object = |key: &str| S3Object {
            key: key.to_owned(),
            size: 1,
            last_modified: None,
        };
        let objects = vec![
            object("pfx/blob-1-backup-20260101T000000Z.tar.gz.enc"),
            object("pfx/blob-1-backup-20260103T000000Z.tar.gz.enc"),
            object("pfx/notes.txt"),
            object("pfx/blob-1-backup-20260102T000000Z.tar.gz.enc"),
            object("pfx/blob-1-backup-20260104T000000Z-deadbeef.tar.gz.enc"),
            object("pfx/blob-1-backup-notes.txt"),
            object("pfx/blob-1-backup-manual.tar.gz.enc"),
            // Sibling prefix and nested dir lookalikes are not ours.
            object("pfx-other/blob-1-backup-20260104T000000Z.tar.gz.enc"),
            object("pfx/nested/blob-1-backup-20260105T000000Z.tar.gz.enc"),
        ];
        let scope = "pfx/";
        assert_eq!(
            backups_to_delete(&objects, 2, scope, None),
            [
                "pfx/blob-1-backup-20260102T000000Z.tar.gz.enc",
                "pfx/blob-1-backup-20260101T000000Z.tar.gz.enc"
            ]
        );
        assert_eq!(backups_to_delete(&objects, 0, scope, None).len(), 4);
        assert!(backups_to_delete(&objects, 10, scope, None).is_empty());

        // Same-second tie: keep=1 preserves the current upload even when its
        // random suffix sorts below an older same-second backup.
        let same_second = vec![
            S3Object {
                key: "pfx/blob-1-backup-20260104T000000Z-ffffffff.tar.gz.enc".into(),
                size: 1,
                last_modified: Some("2026-01-04T00:00:00.100Z".into()),
            },
            S3Object {
                key: "pfx/blob-1-backup-20260104T000000Z-00000001.tar.gz.enc".into(),
                size: 1,
                last_modified: Some("2026-01-04T00:00:00.900Z".into()),
            },
        ];
        assert_eq!(
            backups_to_delete(
                &same_second,
                1,
                scope,
                Some("pfx/blob-1-backup-20260104T000000Z-00000001.tar.gz.enc")
            ),
            ["pfx/blob-1-backup-20260104T000000Z-ffffffff.tar.gz.enc"]
        );
        // Without a current_key hint, newer last_modified still wins over the random suffix.
        assert_eq!(
            backups_to_delete(&same_second, 1, scope, None),
            ["pfx/blob-1-backup-20260104T000000Z-ffffffff.tar.gz.enc"]
        );

        // At bucket root only top-level backup keys count.
        let root_objects = vec![
            object("blob-1-backup-20260101T000000Z.tar.gz.enc"),
            object("sub/blob-1-backup-20260102T000000Z.tar.gz.enc"),
        ];
        assert_eq!(
            backups_to_delete(&root_objects, 0, "", None),
            ["blob-1-backup-20260101T000000Z.tar.gz.enc"]
        );
    }

    #[test]
    fn rekey_databases_rotates_root_and_bots_and_enforces_locks() {
        let (dir, old_key) = seeded_data_dir("blob-1-rekey-multi-");
        let new_key = AppKey::new("rotated multi-db passphrase".into());

        // Identical keys are rejected without touching the DBs.
        assert!(rekey_databases(dir.path(), &old_key, &old_key).is_err());

        // Refuses to run while a shared reader/serve holds any database.
        let shared =
            SqliteStorage::open_shared(dir.path().join("agent.db"), Some(old_key.clone())).unwrap();
        assert!(rekey_databases(dir.path(), &old_key, &new_key).is_err());
        drop(shared);

        let summary = rekey_databases(dir.path(), &old_key, &new_key).unwrap();
        assert_eq!(
            summary
                .databases
                .iter()
                .map(|(path, _)| path.as_str())
                .collect::<Vec<_>>(),
            ["agent.db", "bots/sunday/agent.db"]
        );

        // Old key can no longer open either DB; new key reads both secrets intact.
        assert!(SqliteStorage::open(dir.path().join("agent.db"), Some(old_key.clone())).is_err());
        assert!(SqliteStorage::open(
            dir.path().join("bots").join("sunday").join("agent.db"),
            Some(old_key),
        )
        .is_err());

        let root = SqliteStorage::open(dir.path().join("agent.db"), Some(new_key.clone())).unwrap();
        assert_eq!(
            root.secret_value("ROOT_SECRET").unwrap().as_deref(),
            Some("root-value")
        );
        drop(root);
        let bot = SqliteStorage::open(
            dir.path().join("bots").join("sunday").join("agent.db"),
            Some(new_key),
        )
        .unwrap();
        assert_eq!(
            bot.secret_value("BOT_SECRET").unwrap().as_deref(),
            Some("bot-value")
        );
    }

    #[test]
    fn rekey_databases_leaves_root_untouched_when_bot_key_mismatches() {
        let dir = temp_dir("blob-1-rekey-abort-");
        let old_key = AppKey::new("root-old-key".into());
        let different_bot_key = AppKey::new("different-bot-key".into());
        let new_key = AppKey::new("new-key".into());

        let root = SqliteStorage::open(dir.path().join("agent.db"), Some(old_key.clone())).unwrap();
        root.set_secret("ROOT_SECRET", "root-val", 1).unwrap();
        drop(root);
        let bot_dir = dir.path().join("bots").join("sunday");
        fs::create_dir_all(&bot_dir).unwrap();
        let bot = SqliteStorage::open(bot_dir.join("agent.db"), Some(different_bot_key)).unwrap();
        bot.set_secret("BOT_SECRET", "bot-val", 2).unwrap();
        drop(bot);

        assert!(rekey_databases(dir.path(), &old_key, &new_key).is_err());
        // Root DB must remain untouched under old_key.
        let root = SqliteStorage::open(dir.path().join("agent.db"), Some(old_key)).unwrap();
        assert_eq!(
            root.secret_value("ROOT_SECRET").unwrap().as_deref(),
            Some("root-val")
        );
    }
}
