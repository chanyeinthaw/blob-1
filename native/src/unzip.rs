//! Unpacks a zip straight to disk, since what it holds can be hundreds of megabytes.

use crate::{ERR_INTERNAL, Failure, job, reply, slice, utf8};
use flate2::read::DeflateDecoder;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Component, Path};

fn bad(text: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, text)
}

fn u16_at(raw: &[u8], at: usize) -> io::Result<u64> {
    raw.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]).into()).ok_or_else(|| bad("the zip is cut short"))
}

fn u32_at(raw: &[u8], at: usize) -> io::Result<u64> {
    Ok(u16_at(raw, at)? | u16_at(raw, at + 2)? << 16)
}

/// Unpacks what lies inside the zip's single top folder into `folder`.
fn unzip(zip: &Path, folder: &Path) -> io::Result<()> {
    let mut file = File::open(zip)?;
    let size = file.metadata()?.len();
    // The end record is last, before a comment of up to 64 KB.
    let tail_at = size.saturating_sub(66_000);
    let mut tail = Vec::new();
    file.seek(SeekFrom::Start(tail_at))?;
    file.read_to_end(&mut tail)?;
    let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06").ok_or_else(|| bad("not a zip"))?;
    let (count, length, start) = (u16_at(&tail, end + 10)?, u32_at(&tail, end + 12)?, u32_at(&tail, end + 16)?);
    if start + length > size {
        return Err(bad("the zip is cut short"));
    }
    let mut list = vec![0; length as usize];
    file.seek(SeekFrom::Start(start))?;
    file.read_exact(&mut list)?;
    let mut at = 0;
    for _ in 0..count {
        let entry = list.get(at..).filter(|e| e.starts_with(b"PK\x01\x02")).ok_or_else(|| bad("the zip's list is broken"))?;
        let (method, packed, unpacked) = (u16_at(entry, 10)?, u32_at(entry, 20)?, u32_at(entry, 24)?);
        let (name_len, extra, comment) = (u16_at(entry, 28)?, u16_at(entry, 30)?, u16_at(entry, 32)?);
        let (mode, header) = (u32_at(entry, 38)? >> 16, u32_at(entry, 42)?);
        let name = entry.get(46..46 + name_len as usize).and_then(|n| std::str::from_utf8(n).ok()).ok_or_else(|| bad("a name in the zip is broken"))?;
        at += 46 + (name_len + extra + comment) as usize;
        let Some((_, inside)) = name.split_once('/') else { return Err(bad("the zip has no top folder")) };
        if !Path::new(inside).components().all(|c| matches!(c, Component::Normal(_))) {
            return Err(bad("a name in the zip leads outside it"));
        }
        let to = folder.join(inside);
        if inside.is_empty() || name.ends_with('/') {
            fs::create_dir_all(&to)?;
            continue;
        }
        if mode & 0o170000 == 0o120000 {
            return Err(bad("the zip holds a link"));
        }
        fs::create_dir_all(to.parent().unwrap_or(folder))?;
        let mut local = [0; 30];
        file.seek(SeekFrom::Start(header))?;
        file.read_exact(&mut local)?;
        file.seek_relative((u16_at(&local, 26)? + u16_at(&local, 28)?) as i64)?;
        let mode = if mode & 0o111 != 0 { 0o755 } else { 0o644 };
        let mut out = OpenOptions::new().write(true).create_new(true).mode(mode).open(&to)?;
        let raw = (&mut file).take(packed);
        let written = match method {
            0 => io::copy(&mut { raw }, &mut out)?,
            8 => io::copy(&mut DeflateDecoder::new(raw).take(unpacked + 1), &mut out)?,
            _ => return Err(bad("the zip is packed in an unknown way")),
        };
        if written != unpacked {
            return Err(bad("a file in the zip is damaged"));
        }
    }
    Ok(())
}

/// Job: unpacks the zip at `zip` into `folder`, without its top folder.
///
/// # Safety
/// `zip` and `folder` must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_unzip(zip: *const u8, zip_len: usize, folder: *const u8, folder_len: usize) -> u64 {
    let (zip, folder) = unsafe { (slice(zip, zip_len), slice(folder, folder_len)) };
    reply(|| {
        let (zip, folder) = (utf8(zip)?.to_owned(), utf8(folder)?.to_owned());
        job::start(async move {
            let done = tokio::task::spawn_blocking(move || unzip(Path::new(&zip), Path::new(&folder))).await;
            let failed = |e: String| Failure::new(ERR_INTERNAL, e);
            done.map_err(|e| failed(e.to_string()))?.map_err(|e| failed(e.to_string()))?;
            Ok(Vec::new())
        })
    })
}
