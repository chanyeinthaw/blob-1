//! Backup archives: a tar in gzip in encrypted frames, the format `packages/backup` reads and writes.
//!
//! `BLOB1BAK\x02`, a 16-byte salt, then frames of `[length: u32 BE][ciphertext + 16-byte tag]`. Each frame's
//! nonce is its index, the header is authenticated with every frame, and an empty frame marks the end.

use crate::{ERR_CRYPTO, ERR_INTERNAL, Failure, Reply, crypto, job, reply, slice, utf8};
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Cursor, ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use tar::{Archive, Builder, EntryType, Header};

const MAGIC: &[u8] = b"BLOB1BAK\x02";
const LEGACY: &[u8] = b"BLOB1BAK\x01";
const HEADER: usize = 25;
const FRAME: usize = 64 * 1024;
const MAX_FRAME: usize = 1024 * 1024;
const TAG: usize = 16;

fn bad(message: impl Into<String>) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, message.into())
}

fn failed(e: io::Error) -> Failure {
    Failure::new(ERR_INTERNAL, e.to_string())
}

fn nonce(index: u64) -> XNonce {
    let mut out = [0; 24];
    out[16..].copy_from_slice(&index.to_be_bytes());
    out.into()
}

fn cipher(pass: &str, salt: &[u8]) -> Result<XChaCha20Poly1305, Failure> {
    let key = crypto::derive(pass.as_bytes(), salt)?;
    XChaCha20Poly1305::new_from_slice(&key).map_err(|_| Failure::new(ERR_CRYPTO, "invalid key length"))
}

/// Encrypts what is written to it, a frame at a time.
struct Sealer<W: Write> {
    out: W,
    cipher: XChaCha20Poly1305,
    header: Vec<u8>,
    index: u64,
    waiting: Vec<u8>,
}

impl<W: Write> Sealer<W> {
    fn frame(&mut self, size: usize) -> io::Result<()> {
        let plain: Vec<u8> = self.waiting.drain(..size).collect();
        let sealed = self
            .cipher
            .encrypt(&nonce(self.index), Payload { msg: &plain, aad: &self.header })
            .map_err(|_| bad("Encryption failed"))?;
        self.index += 1;
        self.out.write_all(&(size as u32).to_be_bytes())?;
        self.out.write_all(&sealed)
    }

    fn finish(mut self) -> io::Result<W> {
        if !self.waiting.is_empty() {
            self.frame(self.waiting.len())?;
        }
        self.frame(0)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

impl<W: Write> Write for Sealer<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.waiting.extend_from_slice(data);
        while self.waiting.len() >= FRAME {
            self.frame(FRAME)?;
        }
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Reads the plain bytes back out of encrypted frames.
struct Opener<R: Read> {
    input: R,
    cipher: XChaCha20Poly1305,
    header: Vec<u8>,
    index: u64,
    plain: Cursor<Vec<u8>>,
    is_done: bool,
}

fn exact(input: &mut impl Read, size: usize) -> io::Result<Vec<u8>> {
    let mut out = vec![0; size];
    input.read_exact(&mut out).map_err(|e| if e.kind() == ErrorKind::UnexpectedEof { bad("Truncated backup") } else { e })?;
    Ok(out)
}

impl<R: Read> Opener<R> {
    fn next(&mut self) -> io::Result<()> {
        let length = exact(&mut self.input, 4)?;
        let length = u32::from_be_bytes([length[0], length[1], length[2], length[3]]) as usize;
        if length > MAX_FRAME {
            return Err(bad("Invalid encrypted frame length"));
        }
        let sealed = exact(&mut self.input, length + TAG)?;
        let plain = self
            .cipher
            .decrypt(&nonce(self.index), Payload { msg: &sealed, aad: &self.header })
            .map_err(|_| bad("Incorrect encryption key or corrupt backup"))?;
        self.index += 1;
        self.plain = Cursor::new(plain);
        if length == 0 {
            self.is_done = true;
            if self.input.read(&mut [0])? > 0 {
                return Err(bad("Trailing backup data"));
            }
        }
        Ok(())
    }
}

impl<R: Read> Read for Opener<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        loop {
            let count = self.plain.read(out)?;
            if count > 0 || self.is_done || out.is_empty() {
                return Ok(count);
            }
            self.next()?;
        }
    }
}

#[derive(Deserialize)]
struct Single {
    name: String,
    path: PathBuf,
}

#[derive(Deserialize)]
struct Folder {
    name: String,
    /// Names directly inside the folder to leave out.
    skip: Vec<String>,
}

#[derive(Deserialize)]
struct Pack {
    out: PathBuf,
    /// Where `folders` are.
    directory: PathBuf,
    files: Vec<Single>,
    folders: Vec<Folder>,
}

fn add_file(tar: &mut Builder<impl Write>, name: &str, path: &Path, mode: u32) -> io::Result<()> {
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut header = Header::new_gnu();
    header.set_entry_type(EntryType::Regular);
    header.set_size(size);
    header.set_mode(mode);
    // The header promises this many bytes, even if the file grows meanwhile.
    tar.append_data(&mut header, name, file.take(size))
}

fn add_folder(tar: &mut Builder<impl Write>, root: &Path, folder: &Folder) -> io::Result<()> {
    if !root.join(&folder.name).exists() {
        return Ok(());
    }
    let mut pending = vec![folder.name.clone()];
    while let Some(name) = pending.pop() {
        let mut header = Header::new_gnu();
        header.set_entry_type(EntryType::Directory);
        header.set_size(0);
        header.set_mode(0o700);
        tar.append_data(&mut header, format!("{name}/"), io::empty())?;
        for entry in fs::read_dir(root.join(&name))? {
            let entry = entry?;
            let Ok(leaf) = entry.file_name().into_string() else { continue };
            if leaf == "node_modules" || leaf == ".git" || (name == folder.name && folder.skip.contains(&leaf)) {
                continue;
            }
            let info = entry.metadata()?;
            let relative = format!("{name}/{leaf}");
            if info.is_dir() {
                pending.push(relative);
            } else if info.is_file() {
                add_file(tar, &relative, &entry.path(), info.permissions().mode() & 0o777)?;
            }
        }
    }
    Ok(())
}

fn pack(spec: &Pack, pass: &str, salt: &[u8]) -> Reply {
    let header = [MAGIC, salt].concat();
    let cipher = cipher(pass, salt)?;
    let write = || -> io::Result<()> {
        let file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&spec.out)?;
        let mut out = BufWriter::new(file);
        out.write_all(&header)?;
        let sealer = Sealer { out, cipher, header, index: 0, waiting: Vec::new() };
        let mut tar = Builder::new(GzEncoder::new(sealer, Compression::default()));
        for f in &spec.files {
            add_file(&mut tar, &f.name, &f.path, 0o600)?;
        }
        for f in &spec.folders {
            add_folder(&mut tar, &spec.directory, f)?;
        }
        tar.into_inner()?.finish()?.finish()?;
        Ok(())
    };
    write().map_err(failed)?;
    Ok(Vec::new())
}

fn is_safe(name: &str) -> bool {
    !name.is_empty() && !name.contains('\\') && name.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
}

fn takes_file(name: &str) -> bool {
    matches!(name, "manifest.json" | "agent.db")
        || ["extensions/", "docs/images/", "docs/files/"].iter().any(|p| name.starts_with(p))
}

fn takes_folder(name: &str) -> bool {
    matches!(name, "extensions" | "docs/images" | "docs/files") || name.starts_with("extensions/")
}

fn make_folder(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}

/// Unpacks into `directory`, taking only what a backup may hold and only new files.
fn extract(mut input: impl Read, directory: &Path) -> io::Result<()> {
    let mut archive = Archive::new(GzDecoder::new(&mut input));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let name = String::from_utf8(entry.path_bytes().into_owned()).map_err(|_| bad("Unsafe backup path"))?;
        let kind = entry.header().entry_type();
        let is_folder = kind.is_dir();
        let relative = if is_folder { name.strip_suffix('/').unwrap_or(&name) } else { &name };
        if !is_safe(relative) {
            return Err(bad("Unsafe backup path"));
        }
        let target = directory.join(relative);
        if is_folder && takes_folder(relative) {
            make_folder(&target)?;
            continue;
        }
        if !kind.is_file() || !takes_file(&name) {
            return Err(bad(format!("Unexpected backup entry {name}")));
        }
        make_folder(target.parent().unwrap_or(directory))?;
        let mode = if name.starts_with("extensions/") { entry.header().mode()? & 0o777 } else { 0o600 };
        let mut file = OpenOptions::new().write(true).create_new(true).mode(mode).open(&target)?;
        let copied = io::copy(&mut entry, &mut file)?;
        if copied != entry.size() {
            return Err(bad("Truncated backup"));
        }
    }
    io::copy(&mut archive.into_inner(), &mut io::sink())?;
    // Frames after the gzip stream are still checked, up to the empty one.
    io::copy(&mut input, &mut io::sink())?;
    Ok(())
}

fn unpack(file: &str, directory: &Path, pass: &str) -> Reply {
    let mut input = BufReader::new(File::open(file).map_err(failed)?);
    let header = exact(&mut input, HEADER).map_err(failed)?;
    let salt = &header[MAGIC.len()..];
    match &header[..MAGIC.len()] {
        MAGIC => {
            let cipher = cipher(pass, salt)?;
            let opener = Opener { input, cipher, header: header.clone(), index: 0, plain: Cursor::default(), is_done: false };
            extract(opener, directory).map_err(failed)?;
        }
        // The first format was one sealed message: a nonce, then everything.
        LEGACY => {
            let mut sealed = Vec::new();
            input.read_to_end(&mut sealed).map_err(failed)?;
            let wrong = || Failure::new(ERR_CRYPTO, "Incorrect encryption key or corrupt data");
            let (iv, data) = sealed.split_at_checked(24).ok_or_else(wrong)?;
            let plain = cipher(pass, salt)?.decrypt(XNonce::from_slice(iv), data).map_err(|_| wrong())?;
            extract(plain.as_slice(), directory).map_err(failed)?;
        }
        _ => return Err(Failure::new(ERR_INTERNAL, "Invalid backup format")),
    }
    Ok(Vec::new())
}

/// The SHA-256 of a file, in hex.
fn digest(path: &str) -> Reply {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path).map_err(failed)?, &mut hash).map_err(failed)?;
    Ok(hash.finalize().iter().flat_map(|b| format!("{b:02x}").into_bytes()).collect())
}

/// Runs file work on its own thread.
fn start(work: impl FnOnce() -> Reply + Send + 'static) -> Reply {
    job::start(async move {
        tokio::task::spawn_blocking(work)
            .await
            .unwrap_or_else(|_| Err(Failure::new(ERR_INTERNAL, "backup work panicked")))
    })
}

/// Job: writes the archive a JSON `Pack` describes.
///
/// # Safety
/// Every pointer must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_backup_pack(
    spec: *const u8, spec_len: usize, pass: *const u8, pass_len: usize, salt: *const u8, salt_len: usize,
) -> u64 {
    let (spec, pass, salt) = unsafe { (slice(spec, spec_len), slice(pass, pass_len), slice(salt, salt_len)) };
    reply(|| {
        let spec: Pack = serde_json::from_slice(spec).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
        let (pass, salt) = (utf8(pass)?.to_owned(), salt.to_vec());
        start(move || pack(&spec, &pass, &salt))
    })
}

/// Job: unpacks an archive of either format into a folder.
///
/// # Safety
/// Every pointer must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_backup_unpack(
    file: *const u8, file_len: usize, folder: *const u8, folder_len: usize, pass: *const u8, pass_len: usize,
) -> u64 {
    let (file, folder, pass) = unsafe { (slice(file, file_len), slice(folder, folder_len), slice(pass, pass_len)) };
    reply(|| {
        let (file, folder, pass) = (utf8(file)?.to_owned(), PathBuf::from(utf8(folder)?), utf8(pass)?.to_owned());
        start(move || unpack(&file, &folder, &pass))
    })
}

/// Job: a file's SHA-256 in hex.
///
/// # Safety
/// `path` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_file_digest(path: *const u8, path_len: usize) -> u64 {
    let path = unsafe { slice(path, path_len) };
    reply(|| {
        let path = utf8(path)?.to_owned();
        start(move || digest(&path))
    })
}
