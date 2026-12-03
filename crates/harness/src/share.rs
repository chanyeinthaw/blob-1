use std::borrow::Cow;
use std::ffi::CString;
use std::fs::File;
use std::io::Write;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use environment::ToolSpec;
use serde::Deserialize;
use storage::{ConfigStore, PublicFile, PublicFileStore};

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Maximum file size served or published via `share` and `/p/{id}` (25 MiB).
pub const MAX_PUBLIC_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_NAMED_URL_CHARS: usize = 160;
const MAX_ENCODED_NAME_LEN: usize = 80;

pub const TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("share"),
    description: Cow::Borrowed(
        "Create a public link to a workspace file, so people can read long replies, reports or other generated files without chat length limits. Give path, an existing file in the workspace, or content, written under shares/ as Markdown unless filename has another extension. Pass id (a bare share id or existing /p/ URL) with path or content to update that publication in place, keeping the same URL, or pass id with remove true to unpublish it. Returns the public URL when creating or updating.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"path":{"type":"string","description":"Relative path to an existing file inside the workspace"},"content":{"type":"string","description":"File content to write into workspace/shares/ and publish"},"filename":{"type":"string","description":"Optional filename when passing content (defaults to .md when no extension is given, e.g. report.md or chart.html)"},"id":{"type":"string","description":"Existing 22-character share id or /p/ URL to update or remove"},"remove":{"type":"boolean","description":"With id, unpublish the share and delete its owned shares/ snapshot"}}}"#,
    ),
};

#[derive(Deserialize)]
struct ShareArgs {
    path: Option<String>,
    content: Option<String>,
    filename: Option<String>,
    id: Option<String>,
    #[serde(default)]
    remove: bool,
}

/// A workspace root directory pinned once at startup via an open directory
/// descriptor plus its canonical path string. All `share` and `/p/{id}` file
/// operations anchor on this descriptor so root/ancestor swaps cannot redirect
/// opens outside the workspace.
#[derive(Clone)]
pub struct PinnedWorkspace {
    dir: Arc<OwnedFd>,
    canonical_path: Arc<str>,
}

impl PinnedWorkspace {
    pub fn open(workspace: &Path) -> std::io::Result<Self> {
        let canon = std::fs::canonicalize(workspace)?;
        let canonical_path = encode_workspace_id(&canon);
        let dir = open_dir_fd(&canon)?;
        Ok(Self {
            dir: Arc::new(dir),
            canonical_path: Arc::from(canonical_path),
        })
    }

    pub fn canonical_path(&self) -> &str {
        &self.canonical_path
    }

    /// Opens a regular file relative to this pinned workspace without following
    /// any symlinks or blocking on FIFOs (`O_NOFOLLOW | O_NONBLOCK`).
    pub fn open_file_nofollow(&self, rel_path: &str) -> std::io::Result<File> {
        let segments = parse_relative_segments(rel_path).map_err(|err| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, err.to_string())
        })?;
        let (file_name, parents) = segments
            .split_last()
            .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "empty path"))?;
        let mut owned_parent: Option<OwnedFd> = None;
        for segment in parents {
            let parent_fd = owned_parent.as_ref().unwrap_or(&self.dir);
            owned_parent = Some(openat_fd(
                parent_fd,
                segment,
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0,
            )?);
        }
        let final_dir = owned_parent.as_ref().unwrap_or(&self.dir);
        let file_fd = openat_fd(
            final_dir,
            file_name,
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            0,
        )?;
        let file = File::from(file_fd);
        if !file.metadata()?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "not a regular file",
            ));
        }
        Ok(file)
    }

    /// Creates a new file under `shares/<stored_name>` anchored on this pinned
    /// workspace descriptor with `O_CREAT | O_EXCL | O_NOFOLLOW`.
    pub fn create_shared_file(&self, stored_name: &str, bytes: &[u8]) -> std::io::Result<()> {
        let shares_fd = self.ensure_shares_dir()?;
        let file_fd = openat_fd(
            &shares_fd,
            stored_name,
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o644,
        )?;
        let mut file = File::from(file_fd);
        file.write_all(bytes)?;
        file.flush()?;
        Ok(())
    }

    /// Removes `shares/<stored_name>` without following symlinks on the shares
    /// directory. A missing file is already removed.
    pub fn remove_shared_file(&self, stored_name: &str) -> std::io::Result<()> {
        validate_shared_file_name(stored_name)?;
        let shares_fd = match self.open_shares_dir() {
            Ok(fd) => fd,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err),
        };
        let c_name = CString::new(stored_name)
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid name"))?;
        let rc = unsafe { libc::unlinkat(shares_fd.as_raw_fd(), c_name.as_ptr(), 0) };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() != std::io::ErrorKind::NotFound {
                return Err(err);
            }
        }
        Ok(())
    }

    fn ensure_shares_dir(&self) -> std::io::Result<OwnedFd> {
        let c_shares = CString::new("shares").expect("static cstr");
        let rc = unsafe { libc::mkdirat(self.dir.as_raw_fd(), c_shares.as_ptr(), 0o755) };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(err);
            }
        }
        self.open_shares_dir()
    }

    fn open_shares_dir(&self) -> std::io::Result<OwnedFd> {
        openat_fd(
            &self.dir,
            "shares",
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0,
        )
    }
}

fn validate_shared_file_name(stored_name: &str) -> std::io::Result<()> {
    if stored_name.is_empty()
        || stored_name == "."
        || stored_name == ".."
        || stored_name.starts_with('.')
        || stored_name.contains('/')
        || stored_name.contains('\0')
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid shared file name",
        ));
    }
    Ok(())
}

/// Shared handle for the `share` tool used by background tasks.
#[derive(Clone)]
pub struct ShareTools {
    files: Arc<dyn PublicFileStore>,
    config: Arc<dyn ConfigStore>,
    workspace: PinnedWorkspace,
    lock: Arc<Mutex<()>>,
}

impl ShareTools {
    pub fn new(
        files: Arc<dyn PublicFileStore>,
        config: Arc<dyn ConfigStore>,
        workspace: PinnedWorkspace,
    ) -> Self {
        Self {
            files,
            config,
            workspace,
            lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn execute(&self, arguments: &str) -> Result<String, Error> {
        let args: ShareArgs = serde_json::from_str(arguments)?;
        let ShareArgs {
            path,
            content,
            filename,
            id,
            remove,
        } = args;

        if remove {
            let Some(raw_id) = id else {
                return Err("id is required to remove a share".into());
            };
            if path.is_some() || content.is_some() || filename.is_some() {
                return Err("remove cannot be combined with path, content, or filename".into());
            }
            let id = parse_share_id(&raw_id)?;
            return self.remove_share(&id);
        }

        match id {
            Some(raw_id) => {
                let id = parse_share_id(&raw_id)?;
                self.update_share(&id, path, content, filename)
            }
            None => self.create_share(path, content, filename),
        }
    }

    fn public_base_url(&self) -> Result<String, Error> {
        let Some(base_url) = self.config.public_url()? else {
            return Err(
                "public URL is not configured; start agent serve with --public-url to share files"
                    .into(),
            );
        };
        Ok(base_url.trim_end_matches('/').to_owned())
    }

    fn path_share(&self, raw_path: &str) -> Result<(String, String), Error> {
        let segments = parse_relative_segments(raw_path)?;
        let file = self
            .workspace
            .open_file_nofollow(raw_path)
            .map_err(|err| format!("cannot share '{raw_path}': {err}"))?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err("path must be a regular file".into());
        }
        if meta.len() > MAX_PUBLIC_FILE_BYTES {
            return Err(format!(
                "file exceeds {} MiB limit",
                MAX_PUBLIC_FILE_BYTES / (1024 * 1024)
            )
            .into());
        }
        let display = segments.last().ok_or("path must name a file")?.to_owned();
        Ok((segments.join("/"), display))
    }

    fn create_share(
        &self,
        path: Option<String>,
        content: Option<String>,
        filename: Option<String>,
    ) -> Result<String, Error> {
        let base_url = self.public_base_url()?;
        let id = nanoid::nanoid!(22);

        let (rel_path, display_name, owned_snapshot, created_snapshot) = match (path, content) {
            (Some(raw_path), None) => {
                if filename.is_some() {
                    return Err("filename can only be used with content, not path".into());
                }
                let (rel_path, display) = self.path_share(&raw_path)?;
                (rel_path, display, false, None)
            }
            (None, Some(content)) => {
                if content.len() as u64 > MAX_PUBLIC_FILE_BYTES {
                    return Err(format!(
                        "content exceeds {} MiB limit",
                        MAX_PUBLIC_FILE_BYTES / (1024 * 1024)
                    )
                    .into());
                }
                let safe_name = normalize_filename(filename.as_deref());
                let stored_name = format!("{id}--rev-{}-{safe_name}", nanoid::nanoid!(8));
                self.workspace
                    .create_shared_file(&stored_name, content.as_bytes())?;
                (
                    format!("shares/{stored_name}"),
                    safe_name,
                    true,
                    Some(stored_name),
                )
            }
            (Some(_), Some(_)) => {
                return Err("provide either path or content, not both".into());
            }
            (None, None) => {
                return Err("provide either path (existing file) or content".into());
            }
        };

        let content_type = content_type_for_path(Path::new(&rel_path)).to_owned();
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before epoch")
            .as_secs() as i64;
        let record = PublicFile {
            id: id.clone(),
            workspace: self.workspace.canonical_path().to_owned(),
            path: rel_path,
            content_type,
            created_at,
            owned_snapshot,
        };
        if let Err(error) = self.files.create_public_file(&record) {
            if let Some(stored_name) = created_snapshot {
                let _ = self.workspace.remove_shared_file(&stored_name);
            }
            return Err(error.into());
        }
        Ok(format_public_url(&base_url, &id, &display_name))
    }

    fn update_share(
        &self,
        id: &str,
        path: Option<String>,
        content: Option<String>,
        filename: Option<String>,
    ) -> Result<String, Error> {
        let base_url = self.public_base_url()?;
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(existing) = self.files.public_file(id)? else {
            return Err(unknown_share(id));
        };
        if existing.workspace != self.workspace.canonical_path() {
            return Err(unknown_share(id));
        }

        let (new_path, display_name, owned_snapshot, created_snapshot) = match (path, content) {
            (Some(raw_path), None) => {
                if filename.is_some() {
                    return Err("filename can only be used with content, not path".into());
                }
                let (new_path, display) = self.path_share(&raw_path)?;
                (new_path, display, false, None)
            }
            (None, Some(content)) => {
                if content.len() as u64 > MAX_PUBLIC_FILE_BYTES {
                    return Err(format!(
                        "content exceeds {} MiB limit",
                        MAX_PUBLIC_FILE_BYTES / (1024 * 1024)
                    )
                    .into());
                }
                let safe_name = if filename.is_some() {
                    normalize_filename(filename.as_deref())
                } else if let Some(old) = snapshot_display_name(&existing.path, id) {
                    normalize_filename(Some(old))
                } else {
                    let base = Path::new(&existing.path)
                        .file_name()
                        .and_then(|name| name.to_str());
                    normalize_filename(Some(base.unwrap_or("share.md")))
                };
                let stored_name = format!("{id}--rev-{}-{safe_name}", nanoid::nanoid!(8));
                let new_path = format!("shares/{stored_name}");
                self.workspace
                    .create_shared_file(&stored_name, content.as_bytes())?;
                (new_path, safe_name, true, Some(stored_name))
            }
            (Some(_), Some(_)) => {
                return Err("provide either path or content, not both".into());
            }
            (None, None) => {
                return Err("provide either path (existing file) or content".into());
            }
        };

        let path_changed = new_path != existing.path;
        let content_type = content_type_for_path(Path::new(&new_path)).to_owned();
        let updated = PublicFile {
            id: id.to_owned(),
            workspace: existing.workspace.clone(),
            path: new_path,
            content_type,
            created_at: existing.created_at,
            owned_snapshot,
        };
        match self.files.update_public_file(&updated) {
            Ok(true) => {}
            Ok(false) => {
                if let Some(stored_name) = &created_snapshot {
                    let _ = self.workspace.remove_shared_file(stored_name);
                }
                return Err(unknown_share(id));
            }
            Err(error) => {
                if let Some(stored_name) = &created_snapshot {
                    let _ = self.workspace.remove_shared_file(stored_name);
                }
                return Err(error.into());
            }
        }
        if existing.owned_snapshot && path_changed {
            if let Some(old) = shared_snapshot_name(&existing.path) {
                let _ = self.workspace.remove_shared_file(old);
            }
        }
        Ok(format_public_url(&base_url, id, &display_name))
    }

    fn remove_share(&self, id: &str) -> Result<String, Error> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(record) = self
            .files
            .remove_public_file(id, self.workspace.canonical_path())?
        else {
            return Err(unknown_share(id));
        };
        if record.owned_snapshot {
            if let Some(stored_name) = shared_snapshot_name(&record.path) {
                let _ = self.workspace.remove_shared_file(stored_name);
            }
        }
        Ok(format!("removed share {id}"))
    }
}

fn parse_share_id(raw: &str) -> Result<String, Error> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("share id must not be empty".into());
    }
    if valid_share_id(trimmed) {
        return Ok(trimmed.to_owned());
    }

    let end = trimmed
        .find(|c| c == '?' || c == '#')
        .unwrap_or(trimmed.len());
    let path = &trimmed[..end];
    let Some(pos) = path.find("/p/") else {
        return Err("invalid share id or /p/ URL".into());
    };
    let id = path[pos + 3..].split('/').next().unwrap_or("");
    if valid_share_id(id) {
        Ok(id.to_owned())
    } else {
        Err("invalid share id or /p/ URL".into())
    }
}

fn valid_share_id(id: &str) -> bool {
    !id.is_empty()
        && !id
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '/' | '?' | '#'))
}

fn shared_snapshot_name(path: &str) -> Option<&str> {
    let stored_name = path.strip_prefix("shares/")?;
    if !stored_name.is_empty() && !stored_name.contains('/') {
        Some(stored_name)
    } else {
        None
    }
}

fn snapshot_display_name<'a>(path: &'a str, id: &str) -> Option<&'a str> {
    let stored_name = shared_snapshot_name(path)?;
    let rev_prefix = format!("{id}--rev-");
    if let Some(rest) = stored_name.strip_prefix(&rev_prefix) {
        let bytes = rest.as_bytes();
        if bytes.len() > 9 && bytes[..8].iter().all(u8::is_ascii) && bytes[8] == b'-' {
            return Some(&rest[9..]);
        }
    }
    let legacy_prefix = format!("{id}-");
    stored_name.strip_prefix(&legacy_prefix)
}

fn unknown_share(id: &str) -> Error {
    format!("unknown share '{id}'").into()
}

fn format_public_url(base_url: &str, id: &str, display_name: &str) -> String {
    let short = format!("{base_url}/p/{id}");
    let encoded = percent_encode_segment(display_name);
    if encoded.is_empty() || encoded.len() > MAX_ENCODED_NAME_LEN {
        return short;
    }
    let named = format!("{short}/{encoded}");
    if named.chars().count() <= MAX_NAMED_URL_CHARS {
        named
    } else {
        short
    }
}

fn parse_relative_segments(raw: &str) -> Result<Vec<String>, Error> {
    if raw.is_empty() {
        return Err("path must not be empty".into());
    }
    if raw == "." || raw.ends_with('/') || raw.ends_with("/.") {
        return Err("path must name a file, not a directory".into());
    }
    let candidate = Path::new(raw);
    if candidate.is_absolute() {
        return Err("path must be relative to the workspace".into());
    }
    let mut segments = Vec::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => {
                let s = part.to_str().ok_or("path must be valid UTF-8")?;
                if s.contains('\0') {
                    return Err("path must not contain null bytes".into());
                }
                segments.push(s.to_owned());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("path must stay inside the workspace".into());
            }
        }
    }
    if segments.is_empty() {
        return Err("path must name a file".into());
    }
    Ok(segments)
}

fn encode_workspace_id(path: &Path) -> String {
    match path.to_str() {
        Some(utf8) => format!("utf8:{utf8}"),
        None => {
            let bytes = path.as_os_str().as_bytes();
            let mut out = String::with_capacity(4 + bytes.len() * 2);
            out.push_str("hex:");
            for b in bytes {
                out.push_str(&format!("{b:02x}"));
            }
            out
        }
    }
}

fn open_dir_fd(path: &Path) -> std::io::Result<OwnedFd> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid path"))?;
    let fd = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn openat_fd(
    dir: &OwnedFd,
    name: &str,
    flags: libc::c_int,
    mode: libc::c_uint,
) -> std::io::Result<OwnedFd> {
    let c_name = CString::new(name)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid name"))?;
    let fd = unsafe { libc::openat(dir.as_raw_fd(), c_name.as_ptr(), flags, mode) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn normalize_filename(raw: Option<&str>) -> String {
    let base = raw
        .and_then(|s| Path::new(s.trim()).file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    let (raw_stem, raw_ext) = match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => (stem, Some(ext)),
        _ => (base, None),
    };
    let ext: String = raw_ext
        .map(|e| {
            e.chars()
                .filter(char::is_ascii_alphanumeric)
                .take(12)
                .map(|c| c.to_ascii_lowercase())
                .collect()
        })
        .filter(|s: &String| !s.is_empty())
        .unwrap_or_else(|| "md".into());
    let cleaned_stem: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed_stem = cleaned_stem.trim_matches(['.', '-']);
    let stem: String = if trimmed_stem.is_empty() {
        "note".into()
    } else {
        let capped: String = trimmed_stem.chars().take(60).collect();
        let capped = capped.trim_end_matches(['.', '-']);
        if capped.is_empty() {
            "note".into()
        } else {
            capped.to_owned()
        }
    };
    format!("{stem}.{ext}")
}

fn percent_encode_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Maps a file extension to its served `Content-Type`. Markdown defaults to
/// `text/plain; charset=utf-8` so browsers display raw Markdown inline instead
/// of forcing a file download.
pub fn content_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some(
            "md" | "markdown" | "txt" | "log" | "toml" | "yaml" | "yml" | "rs" | "ts" | "tsx"
            | "py" | "sh" | "sql" | "ini" | "conf",
        ) => "text/plain; charset=utf-8",
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("xml") => "application/xml; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use storage::{
        DiscoveredModel, Home, Model, ModelRef, Provider, ProviderId, ReasoningLevel, Settings,
        StoreError,
    };

    fn unsupported<T>() -> Result<T, StoreError> {
        Err(StoreError::Invalid("unsupported in test".into()))
    }

    struct TestConfig;

    impl ConfigStore for TestConfig {
        fn timezone(&self) -> Result<String, StoreError> {
            unsupported()
        }
        fn set_timezone(&self, _timezone: &str) -> Result<(), StoreError> {
            unsupported()
        }
        fn homes(&self) -> Result<Vec<Home>, StoreError> {
            unsupported()
        }
        fn set_home(&self, _messenger: &str, _target: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn instructions(&self) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn set_instructions(&self, _text: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn auto_respond(&self) -> Result<bool, StoreError> {
            unsupported()
        }
        fn set_auto_respond(&self, _enabled: bool) -> Result<(), StoreError> {
            unsupported()
        }
        fn public_url(&self) -> Result<Option<String>, StoreError> {
            Ok(Some("https://blob-1.example.com".into()))
        }
        fn set_public_url(&self, _url: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn providers(&self) -> Result<Vec<Provider>, StoreError> {
            unsupported()
        }
        fn save_provider(
            &self,
            _provider: Provider,
            _api_key: Option<&str>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn provider_api_key(&self, _id: &ProviderId) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn provider_key_fingerprint(&self, _id: &ProviderId) -> Result<Option<u64>, StoreError> {
            unsupported()
        }
        fn set_provider_api_key(
            &self,
            _id: &ProviderId,
            _api_key: Option<&str>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn remove_provider(&self, _id: &ProviderId) -> Result<(), StoreError> {
            unsupported()
        }
        fn models(&self, _provider: &ProviderId) -> Result<Vec<Model>, StoreError> {
            unsupported()
        }
        fn set_images(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _images: bool,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_enabled(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _enabled: bool,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn replace_models(
            &self,
            _provider: &ProviderId,
            _models: Vec<DiscoveredModel>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_context_limit(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _limit: Option<u32>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_reasoning_map(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _map: BTreeMap<ReasoningLevel, Option<String>>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn utility_model(&self) -> Result<Option<(ModelRef, Option<ReasoningLevel>)>, StoreError> {
            unsupported()
        }
        fn set_utility_model(
            &self,
            _model: Option<(ModelRef, Option<ReasoningLevel>)>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn decision_model(&self) -> Result<Option<ModelRef>, StoreError> {
            unsupported()
        }
        fn set_decision_model(&self, _model: Option<&ModelRef>) -> Result<(), StoreError> {
            unsupported()
        }
        fn settings(&self) -> Result<Settings, StoreError> {
            unsupported()
        }
        fn save_settings(&self, _settings: Settings) -> Result<(), StoreError> {
            unsupported()
        }
    }

    #[derive(Default)]
    struct TestFiles {
        files: Mutex<Vec<PublicFile>>,
        fail_create: AtomicBool,
        fail_update: AtomicBool,
    }

    impl PublicFileStore for TestFiles {
        fn create_public_file(&self, file: &PublicFile) -> Result<(), StoreError> {
            if self.fail_create.load(Ordering::SeqCst) {
                return Err(StoreError::Invalid("injected create failure".into()));
            }
            self.files.lock().unwrap().push(file.clone());
            Ok(())
        }

        fn public_file(&self, id: &str) -> Result<Option<PublicFile>, StoreError> {
            Ok(self
                .files
                .lock()
                .unwrap()
                .iter()
                .find(|file| file.id == id)
                .cloned())
        }

        fn update_public_file(&self, file: &PublicFile) -> Result<bool, StoreError> {
            if self.fail_update.load(Ordering::SeqCst) {
                return Err(StoreError::Invalid("injected update failure".into()));
            }
            let mut files = self.files.lock().unwrap();
            let Some(existing) = files
                .iter_mut()
                .find(|existing| existing.id == file.id && existing.workspace == file.workspace)
            else {
                return Ok(false);
            };
            existing.path = file.path.clone();
            existing.content_type = file.content_type.clone();
            existing.owned_snapshot = file.owned_snapshot;
            Ok(true)
        }

        fn remove_public_file(
            &self,
            id: &str,
            workspace: &str,
        ) -> Result<Option<PublicFile>, StoreError> {
            let mut files = self.files.lock().unwrap();
            let Some(position) = files
                .iter()
                .position(|file| file.id == id && file.workspace == workspace)
            else {
                return Ok(None);
            };
            Ok(Some(files.remove(position)))
        }
    }

    fn unique_workspace(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "blob-1-share-{name}-{}-{}",
            std::process::id(),
            nanoid::nanoid!(6)
        ));
        let workspace = dir.join("ws");
        std::fs::create_dir_all(&workspace).unwrap();
        (dir, workspace)
    }

    fn test_tools(workspace: &Path) -> (ShareTools, Arc<TestFiles>) {
        let files = Arc::new(TestFiles::default());
        let file_store: Arc<dyn PublicFileStore> = files.clone();
        let config_store: Arc<dyn ConfigStore> = Arc::new(TestConfig);
        let pinned = PinnedWorkspace::open(workspace).unwrap();
        (ShareTools::new(file_store, config_store, pinned), files)
    }

    #[test]
    fn normalizes_filenames_preserving_extension_and_bounds_url_length() {
        assert_eq!(normalize_filename(None), "note.md");
        assert_eq!(normalize_filename(Some("report")), "report.md");
        assert_eq!(normalize_filename(Some("dir/chart.html")), "chart.html");
        assert_eq!(normalize_filename(Some("../..")), "note.md");
        assert_eq!(normalize_filename(Some("日本語.html")), "note.html");
        let long_html = format!("{}.html", "a".repeat(100));
        assert!(normalize_filename(Some(&long_html)).ends_with(".html"));

        let jp_name = format!("{}.md", "あ".repeat(33));
        let url = format_public_url(
            "https://blob-1.p.si14.space",
            "1234567890123456789012",
            &jp_name,
        );
        assert_eq!(url, "https://blob-1.p.si14.space/p/1234567890123456789012");
        assert!(url.chars().count() < 160);
    }

    #[test]
    fn updating_content_share_swaps_snapshot_and_cleans_old_snapshot() {
        let (dir, workspace) = unique_workspace("update-content");
        let (tools, files) = test_tools(&workspace);

        let url = tools
            .execute(r#"{"content":"one","filename":"report.md"}"#)
            .unwrap();
        let id = parse_share_id(&url).unwrap();
        let first_record = files.public_file(&id).unwrap().unwrap();
        assert!(first_record.owned_snapshot);
        let first_path = workspace.join(&first_record.path);

        let updated = tools
            .execute(&serde_json::json!({"id": url.clone(), "content": "two"}).to_string())
            .unwrap();
        assert_eq!(updated, url);

        let record = files.public_file(&id).unwrap().unwrap();
        assert!(record.owned_snapshot);
        assert_ne!(record.path, first_record.path);
        assert!(!first_path.exists());
        let stored_path = workspace.join(&record.path);
        assert_eq!(std::fs::read_to_string(&stored_path).unwrap(), "two");
        let entries = std::fs::read_dir(workspace.join("shares"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            entries,
            vec![Path::new(&record.path)
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned()]
        );

        let renamed = tools
            .execute(
                &serde_json::json!({"id": id.clone(), "content": "three", "filename": "final.html"})
                    .to_string(),
            )
            .unwrap();
        assert!(renamed.ends_with(&format!("/p/{id}/final.html")));
        assert!(!stored_path.exists());
        let record = files.public_file(&id).unwrap().unwrap();
        assert!(record.path.starts_with(&format!("shares/{id}-")));
        assert!(record.path.ends_with("-final.html"));
        let final_path = workspace.join(&record.path);
        assert_eq!(std::fs::read_to_string(&final_path).unwrap(), "three");
        assert_eq!(record.content_type, "text/html; charset=utf-8");
        assert!(record.owned_snapshot);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn updating_path_share_with_content_then_path_replaces_owned_snapshot() {
        let (dir, workspace) = unique_workspace("update-path");
        let (tools, files) = test_tools(&workspace);
        let original_path = workspace.join("original.md");
        std::fs::write(&original_path, "original workspace bytes").unwrap();

        let url = tools.execute(r#"{"path":"original.md"}"#).unwrap();
        let id = parse_share_id(&url).unwrap();
        let updated = tools
            .execute(
                &serde_json::json!({"id": id.clone(), "content": "shared snapshot"}).to_string(),
            )
            .unwrap();
        assert_eq!(updated, url);
        assert_eq!(
            std::fs::read_to_string(&original_path).unwrap(),
            "original workspace bytes"
        );

        let record = files.public_file(&id).unwrap().unwrap();
        assert!(record.owned_snapshot);
        assert!(record.path.starts_with(&format!("shares/{id}-")));
        assert!(record.path.ends_with("-original.md"));
        let owned_path = workspace.join(&record.path);
        assert_eq!(
            std::fs::read_to_string(&owned_path).unwrap(),
            "shared snapshot"
        );

        std::fs::write(workspace.join("replacement.md"), "replacement").unwrap();
        let republished = tools
            .execute(&serde_json::json!({"id": id.clone(), "path": "replacement.md"}).to_string())
            .unwrap();
        assert!(republished.ends_with(&format!("/p/{id}/replacement.md")));
        assert!(!owned_path.exists());
        assert_eq!(
            std::fs::read_to_string(&original_path).unwrap(),
            "original workspace bytes"
        );
        let record = files.public_file(&id).unwrap().unwrap();
        assert_eq!(record.path, "replacement.md");
        assert!(!record.owned_snapshot);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unpublishing_removes_owned_snapshot_but_not_workspace_files() {
        let (dir, workspace) = unique_workspace("unpublish");
        let (tools, files) = test_tools(&workspace);

        let content_url = tools
            .execute(r#"{"content":"temporary","filename":"note.md"}"#)
            .unwrap();
        let content_id = parse_share_id(&content_url).unwrap();
        let record = files.public_file(&content_id).unwrap().unwrap();
        assert!(record.owned_snapshot);
        let owned_path = workspace.join(&record.path);
        assert!(owned_path.exists());
        let removed = tools
            .execute(&serde_json::json!({"id": content_id.clone(), "remove": true}).to_string())
            .unwrap();
        assert_eq!(removed, format!("removed share {content_id}"));
        assert!(files.public_file(&content_id).unwrap().is_none());
        assert!(!owned_path.exists());

        let workspace_file = workspace.join("keep.md");
        std::fs::write(&workspace_file, "keep me").unwrap();
        let path_url = tools.execute(r#"{"path":"keep.md"}"#).unwrap();
        let path_id = parse_share_id(&path_url).unwrap();
        let removed = tools
            .execute(&serde_json::json!({"id": path_url, "remove": true}).to_string())
            .unwrap();
        assert_eq!(removed, format!("removed share {path_id}"));
        assert!(files.public_file(&path_id).unwrap().is_none());
        assert_eq!(std::fs::read_to_string(&workspace_file).unwrap(), "keep me");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_share_under_shares_is_not_owned_deleted_or_overwritten() {
        let (dir, workspace) = unique_workspace("path-under-shares");
        let (tools, files) = test_tools(&workspace);
        std::fs::create_dir_all(workspace.join("shares")).unwrap();

        let mut ids = Vec::new();
        for label in ["liveupdate", "liveremove"] {
            let seed = format!("{label}-seed.md");
            std::fs::write(workspace.join(&seed), "seed").unwrap();
            let url = tools
                .execute(&serde_json::json!({"path": seed}).to_string())
                .unwrap();
            let id = parse_share_id(&url).unwrap();
            let rel_path = format!("shares/{id}-existing.md");
            std::fs::write(workspace.join(&rel_path), format!("live {label}")).unwrap();
            tools
                .execute(&serde_json::json!({"id": id, "path": rel_path}).to_string())
                .unwrap();
            ids.push((label, id));
        }

        let update_id = ids[0].1.clone();
        let update_path = format!("shares/{update_id}-existing.md");
        assert!(!files
            .public_file(&update_id)
            .unwrap()
            .unwrap()
            .owned_snapshot);
        tools
            .execute(&serde_json::json!({"id": update_id, "content": "replacement"}).to_string())
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(workspace.join(&update_path)).unwrap(),
            "live liveupdate"
        );
        let record = files.public_file(&update_id).unwrap().unwrap();
        assert!(record.owned_snapshot);
        assert_ne!(record.path, update_path);
        assert!(record.path.starts_with(&format!("shares/{update_id}-")));
        assert!(record.path.ends_with("-existing.md"));
        assert_eq!(
            std::fs::read_to_string(workspace.join(&record.path)).unwrap(),
            "replacement"
        );

        let remove_id = ids[1].1.clone();
        let remove_path = format!("shares/{remove_id}-existing.md");
        assert!(!files
            .public_file(&remove_id)
            .unwrap()
            .unwrap()
            .owned_snapshot);
        tools
            .execute(&serde_json::json!({"id": remove_id.clone(), "remove": true}).to_string())
            .unwrap();
        assert!(files.public_file(&remove_id).unwrap().is_none());
        assert_eq!(
            std::fs::read_to_string(workspace.join(remove_path)).unwrap(),
            "live liveremove"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_create_removes_new_snapshot() {
        let (dir, workspace) = unique_workspace("failed-create");
        let (tools, files) = test_tools(&workspace);
        files.fail_create.store(true, Ordering::SeqCst);

        let err = tools
            .execute(r#"{"content":"orphaned?","filename":"report.md"}"#)
            .unwrap_err();
        assert_eq!(err.to_string(), "injected create failure");
        assert_eq!(
            std::fs::read_dir(workspace.join("shares"))
                .unwrap()
                .count(),
            0
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_update_removes_new_snapshot_and_keeps_old_snapshot() {
        let (dir, workspace) = unique_workspace("failed-update");
        let (tools, files) = test_tools(&workspace);

        let url = tools
            .execute(r#"{"content":"one","filename":"report.md"}"#)
            .unwrap();
        let id = parse_share_id(&url).unwrap();
        let before = files.public_file(&id).unwrap().unwrap();
        let before_path = workspace.join(&before.path);
        files.fail_update.store(true, Ordering::SeqCst);

        let err = tools
            .execute(&serde_json::json!({"id": id.clone(), "content": "two"}).to_string())
            .unwrap_err();
        assert_eq!(err.to_string(), "injected update failure");

        let after = files.public_file(&id).unwrap().unwrap();
        assert_eq!(after, before);
        assert_eq!(std::fs::read_to_string(&before_path).unwrap(), "one");
        let entries = std::fs::read_dir(workspace.join("shares"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            entries,
            vec![Path::new(&before.path)
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned()]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unknown_share_id_errors_without_minting_a_new_share() {
        let (dir, workspace) = unique_workspace("unknown");
        let (tools, files) = test_tools(&workspace);

        let err = tools
            .execute(r#"{"id":"missing","content":"new content"}"#)
            .unwrap_err();
        assert_eq!(err.to_string(), "unknown share 'missing'");
        assert!(files.public_file("missing").unwrap().is_none());
        assert!(!workspace.join("shares").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pinned_workspace_blocks_symlinks_fifos_and_trailing_slashes() {
        use std::os::unix::fs::symlink;

        let dir = std::env::temp_dir().join(format!("blob-1-share-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ws = dir.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("ok.md"), "hi").unwrap();
        std::fs::write(dir.join("outside.txt"), "secret").unwrap();
        symlink(dir.join("outside.txt"), ws.join("link.txt")).unwrap();
        symlink(&dir, ws.join("linked_dir")).unwrap();

        let fifo_path = ws.join("pipe");
        let c_fifo = CString::new(fifo_path.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o644) }, 0);

        let pinned = PinnedWorkspace::open(&ws).unwrap();

        assert!(pinned.open_file_nofollow("ok.md").is_ok());
        // Trailing space and terminal directory markers are rejected.
        assert!(pinned.open_file_nofollow("ok.md ").is_err());
        assert!(pinned.open_file_nofollow("ok.md/").is_err());
        assert!(pinned.open_file_nofollow("ok.md/.").is_err());
        // Symlinks, escapes, and FIFOs fail immediately without blocking.
        assert!(pinned.open_file_nofollow("link.txt").is_err());
        assert!(pinned.open_file_nofollow("linked_dir/outside.txt").is_err());
        assert!(pinned.open_file_nofollow("pipe").is_err());
        assert!(pinned.open_file_nofollow("../outside.txt").is_err());
        assert!(pinned.open_file_nofollow("/etc/passwd").is_err());
        assert!(pinned.open_file_nofollow("").is_err());

        // Symlinked shares/ directory is rejected on inline create.
        symlink(&dir, ws.join("shares")).unwrap();
        assert!(pinned.create_shared_file("id-note.md", b"hello").is_err());

        // Non-UTF-8 Unix paths encode losslessly without failing startup.
        use std::ffi::OsStr;
        let non_utf8 = Path::new(OsStr::from_bytes(b"/tmp/\xff/ws"));
        let encoded_non_utf8 = encode_workspace_id(non_utf8);
        assert!(encoded_non_utf8.starts_with("hex:"));
        assert_ne!(encoded_non_utf8, encode_workspace_id(Path::new("/tmp/ws")));
        #[cfg(target_os = "linux")]
        {
            let non_utf8_dir = dir.join(OsStr::from_bytes(b"ws-\xff"));
            std::fs::create_dir_all(&non_utf8_dir).unwrap();
            let pinned_non_utf8 = PinnedWorkspace::open(&non_utf8_dir).unwrap();
            let expected = encode_workspace_id(&std::fs::canonicalize(&non_utf8_dir).unwrap());
            assert_eq!(pinned_non_utf8.canonical_path(), expected);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
