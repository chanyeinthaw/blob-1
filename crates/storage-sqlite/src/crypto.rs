use std::path::Path;

use argon2::password_hash::rand_core::{OsRng, RngCore};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chacha20poly1305::{
    aead::{Aead, AeadCore, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use rusqlite::{params, Connection, OptionalExtension};
use storage::StoreError;

use crate::{backend, SqliteStorage};

const PREFIX: &str = "enc:v1:";
/// Fixed plaintext encrypted into `app_key.canary`; decrypting it proves the
/// passphrase matches this database.
const CANARY: &[u8] = b"blob-1 app key";
const NO_KEY: &str = "set BLOB_1_APP_KEY";
/// Whole-archive format: `BLOB1BAK` + version byte, then salt, nonce,
/// ciphertext+tag — see [`AppKey::seal_archive`].
const ARCHIVE_MAGIC: &[u8] = b"BLOB1BAK\x01";
/// Smallest possible sealed archive: magic + salt + nonce + tag-only body.
const ARCHIVE_MIN_LEN: usize = ARCHIVE_MAGIC.len() + 16 + 24 + 16;

/// The `BLOB_1_APP_KEY` passphrase; any non-empty string. It derives a
/// per-database key (argon2id over a random stored salt) that encrypts
/// secrets at rest; the passphrase itself is never stored.
#[derive(Clone, PartialEq, Eq)]
pub struct AppKey(String);

/// Summary returned by [`SqliteStorage::rekey_file`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RekeyReport {
    pub reencrypted_rows: usize,
}

impl AppKey {
    pub fn new(passphrase: String) -> Self {
        Self(passphrase)
    }

    /// Rejects keys that cannot be passed back via `BLOB_1_APP_KEY` env var.
    pub fn validate(&self) -> Result<(), StoreError> {
        if self.0.is_empty() {
            return Err(StoreError::Invalid(
                "BLOB_1_APP_KEY cannot be empty".into(),
            ));
        }
        if self.0.contains('\0') {
            return Err(StoreError::Invalid(
                "BLOB_1_APP_KEY cannot contain NUL bytes".into(),
            ));
        }
        Ok(())
    }

    fn derive(&self, salt: &[u8]) -> Result<[u8; 32], StoreError> {
        let mut key = [0u8; 32];
        Argon2::default()
            .hash_password_into(self.0.as_bytes(), salt, &mut key)
            .map_err(|error| StoreError::Backend(error.to_string().into()))?;
        Ok(key)
    }

    /// Seals a whole backup archive with a fresh random salt: argon2id key →
    /// XChaCha20-Poly1305. Layout is magic || salt || nonce || ciphertext+tag.
    pub fn seal_archive(&self, plaintext: &[u8]) -> Result<Vec<u8>, StoreError> {
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let sealed = encrypt(&cipher(&self.derive(&salt)?), plaintext)?;
        let mut archive = Vec::with_capacity(ARCHIVE_MAGIC.len() + 16 + sealed.len());
        archive.extend_from_slice(ARCHIVE_MAGIC);
        archive.extend_from_slice(&salt);
        archive.extend_from_slice(&sealed);
        Ok(archive)
    }

    /// Opens an archive sealed by [`AppKey::seal_archive`]. Fails on the wrong
    /// passphrase or any corruption — the Poly1305 tag covers the whole body.
    pub fn open_archive(&self, sealed: &[u8]) -> Result<Vec<u8>, StoreError> {
        if !sealed.starts_with(ARCHIVE_MAGIC) {
            return Err(StoreError::Backend("not a blob-1 backup archive".into()));
        }
        if sealed.len() < ARCHIVE_MIN_LEN {
            return Err(StoreError::Backend("backup archive is truncated".into()));
        }
        let salt = &sealed[ARCHIVE_MAGIC.len()..ARCHIVE_MAGIC.len() + 16];
        let body = &sealed[ARCHIVE_MAGIC.len() + 16..];
        decrypt(&cipher(&self.derive(salt)?), body).map_err(|_| {
            StoreError::Backend(
                "cannot decrypt backup archive (wrong BLOB_1_APP_KEY or corrupted data)".into(),
            )
        })
    }
}

fn cipher(key: &[u8; 32]) -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new_from_slice(key).expect("key is 32 bytes")
}

fn encrypt(cipher: &XChaCha20Poly1305, plaintext: &[u8]) -> Result<Vec<u8>, StoreError> {
    let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
    let ciphertext = cipher
        .encrypt(&nonce, plaintext)
        .map_err(|_| StoreError::Backend("encryption failed".into()))?;
    let mut value = nonce.to_vec();
    value.extend_from_slice(&ciphertext);
    Ok(value)
}

fn decrypt(cipher: &XChaCha20Poly1305, value: &[u8]) -> Result<Vec<u8>, StoreError> {
    if value.len() < 24 {
        return Err(StoreError::Backend("stored secret is malformed".into()));
    }
    let (nonce, ciphertext) = value.split_at(24);
    cipher
        .decrypt(XNonce::from_slice(nonce), ciphertext)
        .map_err(|_| StoreError::Backend("failed to decrypt a stored secret".into()))
}

pub(super) fn seal_with(cipher: &XChaCha20Poly1305, plaintext: &str) -> Result<String, StoreError> {
    Ok(format!(
        "{PREFIX}{}",
        BASE64.encode(encrypt(cipher, plaintext.as_bytes())?)
    ))
}

/// Secrets always encrypt; an empty JSON map carries none, so it stays
/// plaintext and `enc:` values are already sealed.
fn seal_secret_with(cipher: &XChaCha20Poly1305, stored: &str) -> Result<String, StoreError> {
    if stored.starts_with(PREFIX) {
        Ok(stored.to_owned())
    } else {
        seal_with(cipher, stored)
    }
}

fn seal_map_with(cipher: &XChaCha20Poly1305, json: &str) -> Result<String, StoreError> {
    if json == "{}" {
        Ok(json.to_owned())
    } else {
        seal_secret_with(cipher, json)
    }
}

/// Sets up `app_key` (a single-row salt + canary table) on first keyed open
/// and verifies the passphrase against it on every open.
pub(super) fn setup(
    connection: &Connection,
    app_key: &AppKey,
) -> Result<XChaCha20Poly1305, StoreError> {
    let row = connection
        .query_row("SELECT salt, canary FROM app_key WHERE id = 1", [], |row| {
            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?))
        })
        .optional()
        .map_err(backend)?;
    let (salt, canary) = match row {
        Some(row) => row,
        None => {
            let mut salt = [0u8; 16];
            OsRng.fill_bytes(&mut salt);
            let canary = encrypt(&cipher(&app_key.derive(&salt)?), CANARY)?;
            connection
                .execute(
                    "INSERT OR IGNORE INTO app_key (id, salt, canary) VALUES (1, ?1, ?2)",
                    params![salt.as_slice(), canary],
                )
                .map_err(backend)?;
            connection
                .query_row("SELECT salt, canary FROM app_key WHERE id = 1", [], |row| {
                    Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?))
                })
                .map_err(backend)?
        }
    };
    let cipher = cipher(&app_key.derive(&salt)?);
    match decrypt(&cipher, &canary) {
        Ok(canary) if canary == CANARY => Ok(cipher),
        _ => Err(StoreError::Backend(
            "BLOB_1_APP_KEY does not match this database".into(),
        )),
    }
}

/// Encrypts plaintext secrets left over from before the database was keyed.
/// Runs in one immediate transaction and only rewrites rows that still hold
/// plaintext, so it never overwrites a concurrent update. Freed plaintext is
/// zeroed, and `secret_scrub` stays set until a truncating checkpoint clears
/// the old pages out of the WAL; later opens retry it.
pub(super) fn migrate(
    connection: &Connection,
    cipher: &XChaCha20Poly1305,
) -> Result<(), StoreError> {
    connection
        .execute_batch("PRAGMA secure_delete = ON; BEGIN IMMEDIATE")
        .map_err(backend)?;
    let sealed = seal_plaintext(connection, cipher).and_then(|sealed| {
        if sealed > 0 {
            connection
                .execute("INSERT OR IGNORE INTO secret_scrub (id) VALUES (1)", [])
                .map_err(backend)?;
        }
        Ok(())
    });
    if let Err(error) = sealed {
        let _ = connection.execute_batch("ROLLBACK");
        return Err(error);
    }
    connection.execute_batch("COMMIT").map_err(backend)?;
    let pending = connection
        .query_row("SELECT 1 FROM secret_scrub", [], |_| Ok(()))
        .optional()
        .map_err(backend)?
        .is_some();
    if pending {
        let busy: i64 = connection
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
            .map_err(backend)?;
        if busy == 0 {
            connection
                .execute("DELETE FROM secret_scrub", [])
                .map_err(backend)?;
        }
    }
    Ok(())
}

fn seal_plaintext(
    connection: &Connection,
    cipher: &XChaCha20Poly1305,
) -> Result<usize, StoreError> {
    let mut sealed = 0;
    let servers = connection
        .prepare("SELECT id, env, headers FROM mcp_servers")
        .map_err(backend)?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    for (id, env, headers) in servers {
        let (new_env, new_headers) = (
            seal_map_with(cipher, &env)?,
            seal_map_with(cipher, &headers)?,
        );
        if new_env == env && new_headers == headers {
            continue;
        }
        sealed += 1;
        connection
            .execute(
                "UPDATE mcp_servers SET env = ?2, headers = ?3 WHERE id = ?1",
                params![id, new_env, new_headers],
            )
            .map_err(backend)?;
    }
    let tokens = connection
        .prepare("SELECT server, credentials, registration FROM mcp_tokens")
        .map_err(backend)?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    for (server, credentials, registration) in tokens {
        let seal = |value: &Option<String>| {
            value
                .as_deref()
                .map(|v| seal_secret_with(cipher, v))
                .transpose()
        };
        let (new_credentials, new_registration) = (seal(&credentials)?, seal(&registration)?);
        if new_credentials == credentials && new_registration == registration {
            continue;
        }
        sealed += 1;
        connection
            .execute(
                "UPDATE mcp_tokens SET credentials = ?2, registration = ?3 WHERE server = ?1",
                params![server, new_credentials, new_registration],
            )
            .map_err(backend)?;
    }
    let states = connection
        .prepare("SELECT csrf, state FROM mcp_oauth_states")
        .map_err(backend)?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    for (csrf, state) in states {
        if state.starts_with(PREFIX) {
            continue;
        }
        sealed += 1;
        connection
            .execute(
                "UPDATE mcp_oauth_states SET state = ?2 WHERE csrf = ?1",
                params![csrf, seal_secret_with(cipher, &state)?],
            )
            .map_err(backend)?;
    }
    let messengers = connection
        .prepare("SELECT messenger, token FROM messenger_tokens")
        .map_err(backend)?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    for (messenger, token) in messengers {
        if token.starts_with(PREFIX) {
            continue;
        }
        sealed += 1;
        connection
            .execute(
                "UPDATE messenger_tokens SET token = ?2 WHERE messenger = ?1",
                params![messenger, seal_secret_with(cipher, &token)?],
            )
            .map_err(backend)?;
    }
    let webhooks = connection
        .prepare("SELECT id, token FROM webhooks")
        .map_err(backend)?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    for (id, token) in webhooks {
        if token.starts_with(PREFIX) {
            continue;
        }
        sealed += 1;
        connection
            .execute(
                "UPDATE webhooks SET token = ?2 WHERE id = ?1",
                params![id, seal_secret_with(cipher, &token)?],
            )
            .map_err(backend)?;
    }
    Ok(sealed)
}

fn table_exists(connection: &Connection, name: &str) -> Result<bool, StoreError> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [name],
            |row| row.get(0),
        )
        .map_err(backend)
}

fn column_exists(connection: &Connection, table: &str, column: &str) -> Result<bool, StoreError> {
    if !table_exists(connection, table)? {
        return Ok(false);
    }
    let mut stmt = connection
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(backend)?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(backend)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(backend)?;
    Ok(names.iter().any(|name| name == column))
}

fn unseal_with(cipher: &XChaCha20Poly1305, stored: &str) -> Result<String, StoreError> {
    let data = stored
        .strip_prefix(PREFIX)
        .ok_or_else(|| StoreError::Backend("stored secret is not sealed".into()))?;
    let bytes = BASE64
        .decode(data)
        .map_err(|_| StoreError::Backend("stored secret is malformed".into()))?;
    String::from_utf8(decrypt(cipher, &bytes)?)
        .map_err(|_| StoreError::Backend("stored secret is malformed".into()))
}

fn rekey_value(
    old: Option<&XChaCha20Poly1305>,
    new: &XChaCha20Poly1305,
    stored: &str,
) -> Result<String, StoreError> {
    let plain = if stored.starts_with(PREFIX) {
        let old = old.ok_or_else(|| {
            StoreError::Backend("database contains sealed secrets without app_key metadata".into())
        })?;
        unseal_with(old, stored)?
    } else {
        stored.to_owned()
    };
    seal_with(new, &plain)
}

fn rekey_map(
    old: Option<&XChaCha20Poly1305>,
    new: &XChaCha20Poly1305,
    stored: &str,
) -> Result<Option<String>, StoreError> {
    if stored == "{}" {
        Ok(None)
    } else {
        rekey_value(old, new, stored).map(Some)
    }
}

fn rekey_all_tables(
    connection: &Connection,
    old: Option<&XChaCha20Poly1305>,
    new: &XChaCha20Poly1305,
) -> Result<usize, StoreError> {
    let mut rows_rekeyed = 0;

    if column_exists(connection, "providers", "api_key")? {
        let rows = connection
            .prepare("SELECT id, api_key FROM providers WHERE api_key IS NOT NULL")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (id, api_key) in rows {
            let sealed = rekey_value(old, new, &api_key)?;
            connection
                .execute(
                    "UPDATE providers SET api_key = ?2 WHERE id = ?1",
                    params![id, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "secrets")? {
        let rows = connection
            .prepare("SELECT name, value FROM secrets")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (name, value) in rows {
            let sealed = rekey_value(old, new, &value)?;
            connection
                .execute(
                    "UPDATE secrets SET value = ?2 WHERE name = ?1",
                    params![name, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "secret_shares")? {
        let rows = connection
            .prepare("SELECT token_hash, value FROM secret_shares")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (token_hash, value) in rows {
            let sealed = rekey_value(old, new, &value)?;
            connection
                .execute(
                    "UPDATE secret_shares SET value = ?2 WHERE token_hash = ?1",
                    params![token_hash, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "messenger_tokens")? {
        let rows = connection
            .prepare("SELECT messenger, token FROM messenger_tokens")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (messenger, token) in rows {
            let sealed = rekey_value(old, new, &token)?;
            connection
                .execute(
                    "UPDATE messenger_tokens SET token = ?2 WHERE messenger = ?1",
                    params![messenger, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "webhooks")? {
        let rows = connection
            .prepare("SELECT id, token FROM webhooks")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (id, token) in rows {
            let sealed = rekey_value(old, new, &token)?;
            connection
                .execute(
                    "UPDATE webhooks SET token = ?2 WHERE id = ?1",
                    params![id, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "mcp_servers")? {
        let rows = connection
            .prepare("SELECT id, env, headers FROM mcp_servers")
            .map_err(backend)?
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (id, env, headers) in rows {
            let new_env = rekey_map(old, new, &env)?;
            let new_headers = rekey_map(old, new, &headers)?;
            if new_env.is_none() && new_headers.is_none() {
                continue;
            }
            connection
                .execute(
                    "UPDATE mcp_servers SET env = ?2, headers = ?3 WHERE id = ?1",
                    params![id, new_env.unwrap_or(env), new_headers.unwrap_or(headers)],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "mcp_tokens")? {
        let rows = connection
            .prepare(
                "SELECT server, credentials, registration FROM mcp_tokens
                 WHERE credentials IS NOT NULL OR registration IS NOT NULL",
            )
            .map_err(backend)?
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (server, credentials, registration) in rows {
            let new_credentials = credentials
                .as_deref()
                .map(|v| rekey_value(old, new, v))
                .transpose()?;
            let new_registration = registration
                .as_deref()
                .map(|v| rekey_value(old, new, v))
                .transpose()?;
            connection
                .execute(
                    "UPDATE mcp_tokens SET credentials = ?2, registration = ?3 WHERE server = ?1",
                    params![server, new_credentials, new_registration],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "mcp_oauth_states")? {
        let rows = connection
            .prepare("SELECT csrf, state FROM mcp_oauth_states")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (csrf, state) in rows {
            let sealed = rekey_value(old, new, &state)?;
            connection
                .execute(
                    "UPDATE mcp_oauth_states SET state = ?2 WHERE csrf = ?1",
                    params![csrf, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    if table_exists(connection, "backup_config")? {
        let rows = connection
            .prepare("SELECT id, secret_access_key FROM backup_config")
            .map_err(backend)?
            .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for (id, secret) in rows {
            let sealed = rekey_value(old, new, &secret)?;
            connection
                .execute(
                    "UPDATE backup_config SET secret_access_key = ?2 WHERE id = ?1",
                    params![id, sealed],
                )
                .map_err(backend)?;
            rows_rekeyed += 1;
        }
    }

    Ok(rows_rekeyed)
}

fn verify_rekeyed_tables(
    connection: &Connection,
    new: &XChaCha20Poly1305,
) -> Result<(), StoreError> {
    let check_col = |table: &str, sql: &str| -> Result<(), StoreError> {
        if !table_exists(connection, table)? {
            return Ok(());
        }
        let values = connection
            .prepare(sql)
            .map_err(backend)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(backend)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(backend)?;
        for value in values {
            unseal_with(new, &value)?;
        }
        Ok(())
    };
    if column_exists(connection, "providers", "api_key")? {
        check_col(
            "providers",
            "SELECT api_key FROM providers WHERE api_key IS NOT NULL",
        )?;
    }
    check_col("secrets", "SELECT value FROM secrets")?;
    check_col("secret_shares", "SELECT value FROM secret_shares")?;
    check_col("messenger_tokens", "SELECT token FROM messenger_tokens")?;
    check_col("webhooks", "SELECT token FROM webhooks")?;
    check_col(
        "mcp_servers",
        "SELECT env FROM mcp_servers WHERE env != '{}'",
    )?;
    check_col(
        "mcp_servers",
        "SELECT headers FROM mcp_servers WHERE headers != '{}'",
    )?;
    check_col(
        "mcp_tokens",
        "SELECT credentials FROM mcp_tokens WHERE credentials IS NOT NULL",
    )?;
    check_col(
        "mcp_tokens",
        "SELECT registration FROM mcp_tokens WHERE registration IS NOT NULL",
    )?;
    check_col("mcp_oauth_states", "SELECT state FROM mcp_oauth_states")?;
    check_col(
        "backup_config",
        "SELECT secret_access_key FROM backup_config",
    )?;
    Ok(())
}

impl SqliteStorage {
    /// Re-encrypts every sealed secret and the `app_key` canary in the SQLite
    /// file at `path` from `old_key` to `new_key`, verifies every row decrypts
    /// under `new_key`, and runs `VACUUM` with `PRAGMA secure_delete = ON` so
    /// freed pages holding old ciphertexts are scrubbed.
    pub fn rekey_file(
        path: &Path,
        old_key: &AppKey,
        new_key: &AppKey,
    ) -> Result<RekeyReport, StoreError> {
        new_key.validate()?;
        if !path.is_file() {
            return Err(StoreError::Backend(
                format!("{} is not a file", path.display()).into(),
            ));
        }
        let connection = Connection::open(path).map_err(backend)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(backend)?;
        connection
            .execute_batch(
                "PRAGMA secure_delete = ON;
                 CREATE TABLE IF NOT EXISTS app_key (
                     id INTEGER PRIMARY KEY CHECK (id = 1),
                     salt BLOB NOT NULL,
                     canary BLOB NOT NULL
                 ) STRICT;
                 BEGIN IMMEDIATE;",
            )
            .map_err(backend)?;

        let result = (|| -> Result<usize, StoreError> {
            let existing = connection
                .query_row("SELECT salt, canary FROM app_key WHERE id = 1", [], |row| {
                    Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?))
                })
                .optional()
                .map_err(backend)?;
            let old_cipher = match existing {
                Some((old_salt, old_canary)) => {
                    let old_cipher = cipher(&old_key.derive(&old_salt)?);
                    match decrypt(&old_cipher, &old_canary) {
                        Ok(canary) if canary == CANARY => Some(old_cipher),
                        _ => {
                            return Err(StoreError::Backend(
                                "BLOB_1_APP_KEY does not match this database".into(),
                            ));
                        }
                    }
                }
                None => None,
            };

            let mut new_salt = [0u8; 16];
            OsRng.fill_bytes(&mut new_salt);
            let new_cipher = cipher(&new_key.derive(&new_salt)?);
            let new_canary = encrypt(&new_cipher, CANARY)?;

            let reencrypted_rows = rekey_all_tables(&connection, old_cipher.as_ref(), &new_cipher)?;
            connection
                .execute(
                    "INSERT INTO app_key (id, salt, canary) VALUES (1, ?1, ?2)
                     ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, canary = excluded.canary",
                    params![new_salt.as_slice(), new_canary],
                )
                .map_err(backend)?;
            if table_exists(&connection, "secret_scrub")? {
                connection
                    .execute("DELETE FROM secret_scrub", [])
                    .map_err(backend)?;
            }
            Ok(reencrypted_rows)
        })();

        let reencrypted_rows = match result {
            Ok(rows) => {
                connection.execute_batch("COMMIT").map_err(backend)?;
                rows
            }
            Err(error) => {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(error);
            }
        };

        // Scrub freed pages containing old ciphertexts.
        connection.execute_batch("VACUUM").map_err(backend)?;

        // Re-verify canary and every sealed column by re-deriving from the persisted salt.
        let verified = setup(&connection, new_key)?;
        verify_rekeyed_tables(&connection, &verified)?;
        Ok(RekeyReport { reencrypted_rows })
    }

    /// Writes a consistent snapshot of the SQLite file at `src` to `dest`
    /// with `VACUUM INTO`, so a live WAL database can be backed up while
    /// `serve` keeps it open.
    pub fn snapshot_file(src: &Path, dest: &Path) -> Result<(), StoreError> {
        if !src.is_file() {
            return Err(StoreError::Backend(
                format!("{} is not a file", src.display()).into(),
            ));
        }
        let connection = Connection::open(src).map_err(backend)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(backend)?;
        // VACUUM INTO refuses to overwrite a non-empty file.
        if dest.exists() {
            std::fs::remove_file(dest).map_err(|error| StoreError::Backend(Box::new(error)))?;
        }
        let dest = dest
            .to_str()
            .ok_or_else(|| StoreError::Backend("snapshot path is not UTF-8".into()))?
            .replace('\'', "''");
        connection
            .execute_batch(&format!("VACUUM INTO '{dest}'"))
            .map_err(backend)
    }

    /// Reads the `bots` roster from a snapshot file in read-only mode so the
    /// snapshot file's bytes (and SHA-256) are never mutated and no lock or
    /// WAL files are created beside it.
    pub fn snapshot_bot_ids(path: &Path) -> Result<Vec<String>, StoreError> {
        let connection = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(backend)?;
        let has_bots: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bots')",
                [],
                |row| row.get(0),
            )
            .map_err(backend)?;
        if !has_bots {
            return Ok(Vec::new());
        }
        let mut stmt = connection
            .prepare("SELECT id FROM bots ORDER BY id")
            .map_err(backend)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(backend)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(backend)
    }

    /// Fails with "set BLOB_1_APP_KEY" when the store was opened without a key.
    pub fn require_key(&self) -> Result<(), StoreError> {
        self.cipher().map(|_| ())
    }

    fn cipher(&self) -> Result<&XChaCha20Poly1305, StoreError> {
        self.key
            .as_ref()
            .ok_or_else(|| StoreError::Backend(NO_KEY.into()))
    }

    /// Encrypts a secret for storage; needs a key (`BLOB_1_APP_KEY` at open).
    pub(crate) fn seal(&self, plaintext: &str) -> Result<String, StoreError> {
        seal_with(self.cipher()?, plaintext)
    }

    /// Encrypts a serialized JSON map unless it is empty.
    pub(crate) fn seal_map(&self, json: &str) -> Result<String, StoreError> {
        if json == "{}" {
            Ok(json.to_owned())
        } else {
            self.seal(json)
        }
    }

    /// Decrypts a stored secret. Plaintext predating the key passes through on
    /// a keyed store (it is migrated at open); without a key it is an error.
    pub(crate) fn unseal(&self, stored: &str) -> Result<String, StoreError> {
        match stored.strip_prefix(PREFIX) {
            Some(data) => {
                let bytes = BASE64
                    .decode(data)
                    .map_err(|_| StoreError::Backend("stored secret is malformed".into()))?;
                String::from_utf8(decrypt(self.cipher()?, &bytes)?)
                    .map_err(|_| StoreError::Backend("stored secret is malformed".into()))
            }
            None if self.key.is_some() => Ok(stored.to_owned()),
            None => Err(StoreError::Backend(NO_KEY.into())),
        }
    }

    /// Decrypts a stored JSON map; "{}" is never encrypted.
    pub(crate) fn unseal_map(&self, stored: &str) -> Result<String, StoreError> {
        if stored == "{}" {
            Ok(stored.to_owned())
        } else {
            self.unseal(stored)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_unseal_and_wrong_key() {
        let salt = [7u8; 16];
        let right = cipher(&AppKey::new("correct".into()).derive(&salt).unwrap());
        let stored = seal_with(&right, "a secret").unwrap();
        assert!(stored.starts_with(PREFIX));
        let bytes = BASE64.decode(&stored[PREFIX.len()..]).unwrap();
        assert_eq!(decrypt(&right, &bytes).unwrap(), b"a secret");
        let wrong = cipher(&AppKey::new("wrong".into()).derive(&salt).unwrap());
        assert!(decrypt(&wrong, &bytes).is_err());
    }

    #[test]
    fn archive_round_trip_and_rejections() {
        let key = AppKey::new("backup passphrase".into());
        let sealed = key.seal_archive(b"whole archive").unwrap();
        assert!(sealed.starts_with(ARCHIVE_MAGIC));
        assert_eq!(key.open_archive(&sealed).unwrap(), b"whole archive");

        let wrong = AppKey::new("other passphrase".into());
        assert!(wrong.open_archive(&sealed).is_err());

        let mut bad_magic = sealed.clone();
        bad_magic[0] = b'X';
        assert!(key.open_archive(&bad_magic).is_err());

        assert!(key.open_archive(&sealed[..sealed.len() - 1]).is_err());
        assert!(key.open_archive(&sealed[..ARCHIVE_MIN_LEN - 1]).is_err());
        assert!(key.open_archive(b"BLOB1BAK\x01short").is_err());
    }

    #[test]
    fn rekey_file_rotates_all_secret_tables_and_rejects_wrong_old_key() {
        use std::collections::BTreeMap;
        use storage::{
            BackupConfig, BackupStore, ConfigStore, McpServer, McpStore, MessengerStore, Provider,
            ProviderApi, ProviderId, SecretStore, WebhookStore,
        };

        let dir = std::env::temp_dir().join(format!(
            "blob-1-rekey-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("agent.db");

        let old_key = AppKey::new("old-app-key-secret".into());
        let new_key = AppKey::new("new-app-key-secret".into());
        let wrong_key = AppKey::new("wrong-app-key".into());

        let store = SqliteStorage::open(&db, Some(old_key.clone())).unwrap();
        let provider_id = ProviderId("p1".into());
        store
            .save_provider(
                Provider {
                    id: provider_id.clone(),
                    api: ProviderApi::OpenAiCompletions,
                    base_url: "https://api.example.com".into(),
                    has_api_key: true,
                },
                Some("sk-old"),
            )
            .unwrap();
        store.set_secret("API_TOKEN", "top-secret-val", 1).unwrap();
        store
            .set_messenger_token("discord", Some("discord-tok"))
            .unwrap();
        let hook = store
            .create_webhook("wh-1", "gh", "wh-tok", b"hash-1", 2)
            .unwrap();
        let mut env = BTreeMap::new();
        env.insert("FOO".into(), "bar".into());
        let mut headers = BTreeMap::new();
        headers.insert("Authorization".into(), "Bearer xyz".into());
        store
            .save_mcp_server(&McpServer {
                id: "m1".into(),
                transport: storage::McpTransport::Http {
                    url: "https://mcp.example.com".into(),
                    headers,
                },
                enabled: true,
            })
            .unwrap();
        store
            .save_mcp_server(&McpServer {
                id: "m2".into(),
                transport: storage::McpTransport::Stdio {
                    command: "echo".into(),
                    args: vec![],
                    env,
                },
                enabled: true,
            })
            .unwrap();
        store
            .save_mcp_server(&McpServer {
                id: "m3".into(),
                transport: storage::McpTransport::Stdio {
                    command: "true".into(),
                    args: vec![],
                    env: BTreeMap::new(),
                },
                enabled: true,
            })
            .unwrap();
        let creds = serde_json::json!({"access_token": "oauth-access"});
        let reg = serde_json::json!({"client_id": "cid-1"});
        let oauth_state = serde_json::json!({"verifier": "pkce-123"});
        store.save_mcp_credentials("m1", Some(&creds)).unwrap();
        store.save_mcp_registration("m1", &reg).unwrap();
        store
            .save_mcp_oauth_state("m1", "csrf-1", &oauth_state, 3)
            .unwrap();
        store
            .save_backup_config(&BackupConfig {
                enabled: true,
                endpoint: "https://s3.example.com".into(),
                region: "auto".into(),
                bucket: "bkt".into(),
                prefix: "pfx".into(),
                access_key_id: "AK".into(),
                secret_access_key: "SK-BACKUP".into(),
                path_style: true,
                every: 86_400,
                keep: 14,
            })
            .unwrap();
        drop(store);

        // Wrong old key fails and leaves the DB untouched under old_key.
        assert!(SqliteStorage::rekey_file(&db, &wrong_key, &new_key).is_err());
        let check_old = SqliteStorage::open(&db, Some(old_key.clone())).unwrap();
        assert_eq!(
            check_old.secret_value("API_TOKEN").unwrap().as_deref(),
            Some("top-secret-val")
        );
        drop(check_old);

        let report = SqliteStorage::rekey_file(&db, &old_key, &new_key).unwrap();
        // 1 provider + 1 secret + 1 messenger + 1 webhook + 2 non-empty mcp_servers
        // + 1 mcp_tokens + 1 mcp_oauth_states + 1 backup_config = 9 rows.
        assert_eq!(report.reencrypted_rows, 9);

        // Old key can no longer open the rekeyed DB.
        assert!(SqliteStorage::open(&db, Some(old_key)).is_err());

        // New key opens cleanly and decrypts every secret intact across all 8 tables.
        let reopened = SqliteStorage::open(&db, Some(new_key)).unwrap();
        assert_eq!(
            reopened.provider_api_key(&provider_id).unwrap().as_deref(),
            Some("sk-old")
        );
        assert_eq!(
            reopened.secret_value("API_TOKEN").unwrap().as_deref(),
            Some("top-secret-val")
        );
        assert_eq!(
            reopened.messenger_token("discord").unwrap().as_deref(),
            Some("discord-tok")
        );
        assert_eq!(
            reopened
                .webhooks()
                .unwrap()
                .into_iter()
                .find(|w| w.id == hook.id)
                .unwrap()
                .token,
            "wh-tok"
        );
        let servers = reopened.mcp_servers().unwrap();
        let m1 = servers.iter().find(|s| s.id == "m1").unwrap();
        match &m1.transport {
            storage::McpTransport::Http { headers, .. } => {
                assert_eq!(
                    headers.get("Authorization").map(String::as_str),
                    Some("Bearer xyz")
                );
            }
            _ => panic!("expected http"),
        }
        let m2 = servers.iter().find(|s| s.id == "m2").unwrap();
        match &m2.transport {
            storage::McpTransport::Stdio { env, .. } => {
                assert_eq!(env.get("FOO").map(String::as_str), Some("bar"));
            }
            _ => panic!("expected stdio"),
        }
        // Empty map "{}" stays untouched plaintext.
        let raw_m3_env: String = reopened
            .lock()
            .query_row("SELECT env FROM mcp_servers WHERE id = 'm3'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(raw_m3_env, "{}");
        assert_eq!(reopened.mcp_oauth("m1").unwrap(), (Some(creds), Some(reg)));
        assert_eq!(
            reopened.mcp_oauth_state("csrf-1").unwrap(),
            Some(("m1".into(), oauth_state))
        );
        assert_eq!(
            reopened
                .backup_config()
                .unwrap()
                .unwrap()
                .secret_access_key,
            "SK-BACKUP"
        );

        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
