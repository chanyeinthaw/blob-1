//! Files compiled into the binary, read by name.

use crate::{ERR_INTERNAL, Failure, reply, slice, utf8};
use bytes::Bytes;
use flate2::Compression;
use flate2::write::GzEncoder;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{LazyLock, Mutex};

fn asset(name: &str) -> Option<&'static [u8]> {
    Some(match name {
        "schema.sql" => include_bytes!("../../packages/db/src/schema.sql"),
        "identity.txt" => include_bytes!("../../packages/db/src/identity.txt"),
        "memory.txt" => include_bytes!("../../packages/harness/src/prompts/memory.txt"),
        "task.txt" => include_bytes!("../../packages/harness/src/prompts/task.txt"),
        "codemode.txt" => include_bytes!("../../packages/harness/src/prompts/codemode.txt"),
        "codemode.js" => include_bytes!("../../packages/harness/src/prompts/codemode.js"),
        "tools.json" => include_bytes!("../../packages/harness/tools.json"),
        "features.json" => include_bytes!("../../apps/server/features.json"),
        "background.js" => include_bytes!("../../packages/browser/src/background.js"),
        "slack.js" => include_bytes!("../../packages/bridge/src/slack.js"),
        "page.js" => include_bytes!("../../packages/browser/src/page.js"),
        "install.sh" => include_bytes!("../../scripts/install.sh"),
        "update-app.sh" => include_bytes!("../../scripts/update-app.sh"),
        _ => return None,
    })
}

// `WEB: &[(&str, &[u8])]`, the built web app sorted by name. `build.rs` writes it.
include!(concat!(env!("OUT_DIR"), "/web.rs"));

pub struct WebFile {
    pub data: Bytes,
    pub encoding: Option<&'static str>,
}

/// Compressed web files by name and encoding, made on first use.
static COMPRESSED: LazyLock<Mutex<HashMap<(&'static str, &'static str), Bytes>>> = LazyLock::new(Default::default);

fn compress(data: &[u8], encoding: &str) -> std::io::Result<Vec<u8>> {
    if encoding == "br" {
        let mut out = Vec::new();
        brotli::CompressorReader::new(data, 4096, 9, 22).read_to_end(&mut out)?;
        return Ok(out);
    }
    let mut gzip = GzEncoder::new(Vec::new(), Compression::default());
    gzip.write_all(data)?;
    gzip.finish()
}

/// A file of the web app, compressed when the browser takes that and it helps.
pub fn web_file(name: &str, accepts: &str) -> Option<WebFile> {
    let (name, data) = WEB[WEB.binary_search_by(|(n, _)| (*n).cmp(name)).ok()?];
    let helps = [".html", ".js", ".css", ".svg", ".json"].iter().any(|e| name.ends_with(e));
    let takes = |wanted: &str| accepts.split(',').any(|e| e.split(';').next().is_some_and(|e| e.trim() == wanted));
    let encoding = match helps {
        true if takes("br") => "br",
        true if takes("gzip") => "gzip",
        _ => return Some(WebFile { data: Bytes::from_static(data), encoding: None }),
    };
    let mut cache = COMPRESSED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(data) = cache.get(&(name, encoding)) {
        return Some(WebFile { data: data.clone(), encoding: Some(encoding) });
    }
    let made = Bytes::from(compress(data, encoding).ok()?);
    cache.insert((name, encoding), made.clone());
    Some(WebFile { data: made, encoding: Some(encoding) })
}

/// # Safety
/// `name` must address `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_asset(name: *const u8, len: usize) -> u64 {
    let name = unsafe { slice(name, len) };
    reply(|| {
        let name = utf8(name)?;
        let data = asset(name).ok_or_else(|| Failure::new(ERR_INTERNAL, format!("no embedded file {name}")))?;
        Ok(data.to_vec())
    })
}

/// Answers `[encoding length: u8][encoding][data]` for a file of the web app. `accepts` is what the browser takes.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_web_file(
    name: *const u8, name_len: usize, accepts: *const u8, accepts_len: usize,
) -> u64 {
    let (name, accepts) = unsafe { (slice(name, name_len), slice(accepts, accepts_len)) };
    reply(|| {
        let file = web_file(utf8(name)?, utf8(accepts)?).ok_or_else(|| Failure::new(ERR_INTERNAL, "no such file"))?;
        let encoding = file.encoding.unwrap_or("");
        Ok([&[encoding.len() as u8][..], encoding.as_bytes(), &file.data].concat())
    })
}
