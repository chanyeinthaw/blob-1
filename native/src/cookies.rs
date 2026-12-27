//! Reads the cookies of the browsers on this Mac, so the owner can take their sign-ins to the
//! server's browser. macOS asks the owner before it hands over a browser's key.

use crate::{ERR_INTERNAL, Failure, job, reply, slice};
use aes::Aes128;
use aes::cipher::{BlockDecrypt, KeyInit, generic_array::GenericArray};
use rusqlite::{Connection, OpenFlags, types::ValueRef};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, DirBuilder};
use std::num::NonZeroU32;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Browsers built on Chrome: the name, the folder and what the Keychain calls the key.
const CHROMES: &[(&str, &str, &str)] = &[
    ("Chrome", "Google/Chrome", "Chrome Safe Storage"),
    ("Arc", "Arc/User Data", "Arc Safe Storage"),
    ("Ardia", "com.ardia.browser/Chromium", "Ardia Safe Storage"),
    ("Brave", "BraveSoftware/Brave-Browser", "Brave Safe Storage"),
    ("Chromium", "Chromium", "Chromium Safe Storage"),
    ("Dia", "Dia/User Data", "Dia Safe Storage"),
    ("Edge", "Microsoft Edge", "Microsoft Edge Safe Storage"),
    ("Helium", "net.imput.helium", "Helium Storage Key"),
    ("Vivaldi", "Vivaldi", "Vivaldi Safe Storage"),
];
/// Browsers built on Firefox, whose cookies are not encrypted.
const FIREFOXES: &[(&str, &str)] = &[("Firefox", "Firefox/Profiles"), ("Zen", "zen/Profiles")];

/// Chrome drops cookies of its own choosing past about 3,300, so only the last used ones go over.
const MOST: usize = 3000;

/// A profile of a browser on this Mac.
#[derive(Serialize)]
struct Source {
    label: String,
    path: String,
    /// What the Keychain calls its key, or "" when it has none.
    service: String,
    sites: BTreeSet<String>,
}

#[derive(Deserialize)]
struct Wanted {
    path: String,
    service: String,
    /// Which sites, or empty for all.
    sites: BTreeSet<String>,
}

impl Wanted {
    fn has(&self, host: &str) -> bool {
        self.sites.is_empty() || self.sites.contains(&site(host))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Cookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    http_only: bool,
    secure: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    same_site: Option<&'static str>,
    /// Seconds since 1970.
    expires: f64,
    session: bool,
}

fn failed(e: impl ToString) -> Failure {
    Failure::new(ERR_INTERNAL, e.to_string())
}

/// The site a host belongs to: `accounts.example.com` to `example.com`, and `a.example.co.uk` to
/// `example.co.uk`.
fn site(host: &str) -> String {
    let host = host.trim_start_matches('.');
    let parts: Vec<&str> = host.split('.').collect();
    let n = parts.len();
    if n < 3 || parts.iter().all(|p| p.parse::<u8>().is_ok()) {
        return host.to_owned();
    }
    let keep = if parts[n - 1].len() == 2 && parts[n - 2].len() <= 3 { 3 } else { 2 };
    parts[n - keep..].join(".")
}

/// A copy of a database that its browser may have open, gone once this is dropped.
struct Copy {
    folder: PathBuf,
    db: Connection,
}

impl Copy {
    fn of(path: &Path) -> Result<Self, Failure> {
        let mut mark = [0u8; 8];
        ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut mark).map_err(|_| failed("no random numbers"))?;
        let folder = std::env::temp_dir().join(format!("blob-1-{:016x}", u64::from_le_bytes(mark)));
        DirBuilder::new().mode(0o700).create(&folder).map_err(failed)?;
        let to = folder.join("db");
        let opened = fs::copy(path, &to).map_err(failed).and_then(|_| {
            for tail in ["-wal", "-journal"] {
                let beside = |p: &Path| PathBuf::from(format!("{}{tail}", p.display()));
                let _ = fs::copy(beside(path), beside(&to));
            }
            Connection::open_with_flags(&to, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(failed)
        });
        match opened {
            Ok(db) => Ok(Self { folder, db }),
            Err(e) => {
                let _ = fs::remove_dir_all(&folder);
                Err(e)
            }
        }
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

fn sites_of(path: &Path, is_firefox: bool) -> Result<BTreeSet<String>, Failure> {
    let copy = Copy::of(path)?;
    let hosts = if is_firefox { "SELECT DISTINCT host FROM moz_cookies" } else { "SELECT DISTINCT host_key FROM cookies" };
    let mut found = copy.db.prepare(hosts).map_err(failed)?;
    let rows = found.query_map([], |r| r.get::<_, String>(0)).map_err(failed)?;
    Ok(rows.flatten().map(|h| site(&h)).filter(|s| !s.is_empty()).collect())
}

fn folders(of: &Path) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = fs::read_dir(of).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    all.sort();
    all
}

/// Every profile of every browser here that has cookies.
fn sources() -> Vec<Source> {
    let Some(home) = std::env::var_os("HOME") else { return Vec::new() };
    let root = Path::new(&home).join("Library/Application Support");
    let mut all = Vec::new();
    for &(label, folder, service) in CHROMES {
        let folder = root.join(folder);
        let state: serde_json::Value = fs::read(folder.join("Local State")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default();
        for profile in folders(&folder) {
            let Some(path) = ["Cookies", "Network/Cookies"].map(|p| profile.join(p)).into_iter().find(|p| p.is_file()) else { continue };
            let id = profile.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let name = state["profile"]["info_cache"][&id]["name"].as_str().unwrap_or(&id).to_owned();
            add(&mut all, label, &name, &path, service);
        }
    }
    for &(label, folder) in FIREFOXES {
        for profile in folders(&root.join(folder)) {
            let path = profile.join("cookies.sqlite");
            let id = profile.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let name = id.split_once('.').map_or(id.as_str(), |(_, name)| name);
            if path.is_file() {
                add(&mut all, label, name, &path, "");
            }
        }
    }
    all
}

fn add(all: &mut Vec<Source>, label: &str, name: &str, path: &Path, service: &str) {
    // One that cannot be read has nothing to offer.
    let Ok(sites) = sites_of(path, service.is_empty()) else { return };
    if !sites.is_empty() {
        // Firefox names the one it made itself "default-release".
        let label = if name.starts_with("default") { label.to_owned() } else { format!("{label}, {name}") };
        all.push(Source { label, path: path.display().to_string(), service: service.to_owned(), sites });
    }
}

/// The key a browser keeps in the Keychain. macOS asks the owner first.
fn key_of(service: &str) -> Result<Aes128, Failure> {
    let done = Command::new("security")
        .args(["find-generic-password", "-w", "-s", service])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(failed)?;
    if !done.status.success() {
        return Err(failed("macOS did not hand over the browser's key"));
    }
    let secret = done.stdout.strip_suffix(b"\n").unwrap_or(&done.stdout);
    let mut key = [0u8; 16];
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA1, NonZeroU32::new(1003).expect("not zero"), b"saltysalt", secret, &mut key);
    Ok(Aes128::new(&GenericArray::from(key)))
}

/// Undoes AES-CBC and its padding.
fn decrypt(key: &Aes128, sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.is_empty() || !sealed.len().is_multiple_of(16) {
        return None;
    }
    let mut out = Vec::with_capacity(sealed.len());
    let mut before = [b' '; 16];
    for block in sealed.as_chunks::<16>().0 {
        let mut plain = GenericArray::from(*block);
        key.decrypt_block(&mut plain);
        out.extend(plain.iter().zip(before).map(|(a, b)| a ^ b));
        before = *block;
    }
    let padding = usize::from(*out.last()?);
    if !(1..=16).contains(&padding) {
        return None;
    }
    out.truncate(out.len() - padding);
    Some(out)
}

fn read_chrome(wanted: &Wanted) -> Result<Vec<Cookie>, Failure> {
    let key = key_of(&wanted.service)?;
    let copy = Copy::of(Path::new(&wanted.path))?;
    let version: i64 = copy
        .db
        .query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'version'", [], |r| r.get(0))
        .map_err(failed)?;
    // Since then the value follows a hash of its host.
    let hash = if version >= 24 { 32 } else { 0 };
    let mut found = copy
        .db
        .prepare("SELECT host_key, name, value, encrypted_value, path, is_httponly, is_secure, samesite, expires_utc, has_expires FROM cookies WHERE top_frame_site_key = '' ORDER BY last_access_utc DESC")
        .map_err(failed)?;
    let mut rows = found.query([]).map_err(failed)?;
    let mut all = Vec::new();
    while all.len() < MOST {
        let Some(r) = rows.next().map_err(failed)? else { break };
        let domain: String = r.get(0).map_err(failed)?;
        if !wanted.has(&domain) {
            continue;
        }
        let sealed = match r.get_ref(3).map_err(failed)? {
            ValueRef::Blob(b) | ValueRef::Text(b) => b,
            _ => &[],
        };
        let value = if let Some(sealed) = sealed.strip_prefix(b"v10") {
            decrypt(&key, sealed).and_then(|v| v.get(hash..).and_then(|v| String::from_utf8(v.to_vec()).ok()))
        } else {
            r.get(2).ok()
        };
        let Some(value) = value else { continue };
        let expires: i64 = r.get(8).map_err(failed)?;
        all.push(Cookie {
            name: r.get(1).map_err(failed)?,
            value,
            domain,
            path: r.get(4).map_err(failed)?,
            http_only: r.get(5).map_err(failed)?,
            secure: r.get(6).map_err(failed)?,
            same_site: match r.get::<_, i64>(7).map_err(failed)? {
                0 => Some("None"),
                1 => Some("Lax"),
                2 => Some("Strict"),
                _ => None,
            },
            // Chrome counts microseconds since 1601.
            expires: expires as f64 / 1e6 - 11_644_473_600.0,
            session: !r.get::<_, bool>(9).map_err(failed)?,
        });
    }
    Ok(all)
}

fn read_firefox(wanted: &Wanted) -> Result<Vec<Cookie>, Failure> {
    let copy = Copy::of(Path::new(&wanted.path))?;
    let mut found = copy
        .db
        .prepare("SELECT host, name, value, path, isHttpOnly, isSecure, sameSite, expiry FROM moz_cookies WHERE originAttributes = '' ORDER BY lastAccessed DESC")
        .map_err(failed)?;
    let mut rows = found.query([]).map_err(failed)?;
    let mut all = Vec::new();
    while all.len() < MOST {
        let Some(r) = rows.next().map_err(failed)? else { break };
        let domain: String = r.get(0).map_err(failed)?;
        if !wanted.has(&domain) {
            continue;
        }
        let expiry: i64 = r.get(7).map_err(failed)?;
        let secure: bool = r.get(5).map_err(failed)?;
        all.push(Cookie {
            name: r.get(1).map_err(failed)?,
            value: r.get(2).map_err(failed)?,
            domain,
            path: r.get(3).map_err(failed)?,
            http_only: r.get(4).map_err(failed)?,
            secure,
            same_site: match r.get::<_, i64>(6).map_err(failed)? {
                0 if secure => Some("None"),
                1 => Some("Lax"),
                2 => Some("Strict"),
                _ => None,
            },
            // Newer versions count milliseconds.
            expires: if expiry > 100_000_000_000 { expiry as f64 / 1000.0 } else { expiry as f64 },
            session: false,
        });
    }
    Ok(all)
}

/// Job: the browsers here and the sites each has cookies of, as JSON. With `head`, the cookies of
/// the sites it names in one of them.
///
/// # Safety
/// `head` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_cookies(head: *const u8, head_len: usize) -> u64 {
    let head = unsafe { slice(head, head_len) };
    reply(|| {
        let wanted: Option<Wanted> = if head.is_empty() { None } else { Some(serde_json::from_slice(head).map_err(failed)?) };
        job::start(async move {
            let work = move || {
                let Some(wanted) = wanted else { return serde_json::to_vec(&sources()).map_err(failed) };
                let cookies = if wanted.service.is_empty() { read_firefox(&wanted)? } else { read_chrome(&wanted)? };
                serde_json::to_vec(&cookies).map_err(failed)
            };
            tokio::task::spawn_blocking(work).await.map_err(failed)?
        })
    })
}
