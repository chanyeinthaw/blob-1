//! The C ABI that Blood links against. Every call takes byte slices and returns a buffer handle
//! that Blood sizes with `blob_buf_len`, then copies out and frees with `blob_buf_take`.

mod assets;
mod callback;
mod cookies;
mod crypto;
mod http;
mod job;
mod program;
mod push;
mod sqlite;
mod unzip;
mod websocket;

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

/// Keep glibc from raising its mmap threshold after the first 19 MiB Argon2
/// allocation and then retaining large buffers in each worker's heap.
#[unsafe(no_mangle)]
pub extern "C" fn blob_configure_allocator() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        libc::mallopt(libc::M_MMAP_THRESHOLD, 128 * 1024);
    }
}

/// A failed call: `code` is one of the `ERR_*` values shared with `packages/native`.
pub struct Failure {
    pub code: u8,
    pub message: String,
}

pub const ERR_INTERNAL: u8 = 1;
pub const ERR_CRYPTO: u8 = 2;
pub const ERR_NETWORK: u8 = 3;
pub const ERR_TIMEOUT: u8 = 4;

impl Failure {
    pub fn new(code: u8, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

pub type Reply = Result<Vec<u8>, Failure>;

static BUFFERS: LazyLock<Mutex<HashMap<u64, Vec<u8>>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

pub fn next_handle() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn buffers() -> std::sync::MutexGuard<'static, HashMap<u64, Vec<u8>>> {
    BUFFERS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Runs `body`, turning a panic into an error, and stores `[status, payload..]` for Blood to take.
/// Status 0 is success; any other status is an error code followed by its UTF-8 message.
pub fn reply(body: impl FnOnce() -> Reply) -> u64 {
    let result = catch_unwind(AssertUnwindSafe(body))
        .unwrap_or_else(|_| Err(Failure::new(ERR_INTERNAL, "native call panicked")));
    let buffer = match result {
        Ok(payload) => {
            let mut out = Vec::with_capacity(payload.len() + 1);
            out.push(0);
            out.extend_from_slice(&payload);
            out
        }
        Err(e) => {
            let mut out = vec![e.code];
            out.extend_from_slice(e.message.as_bytes());
            out
        }
    };
    let handle = next_handle();
    buffers().insert(handle, buffer);
    handle
}

/// # Safety
/// `ptr` must point to `len` readable bytes, or `len` must be 0.
pub unsafe fn slice<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } }
}

pub fn utf8(bytes: &[u8]) -> Result<&str, Failure> {
    std::str::from_utf8(bytes).map_err(|_| Failure::new(ERR_INTERNAL, "expected UTF-8 text"))
}

/// The byte length of a reply, or 0 for an unknown handle.
#[unsafe(no_mangle)]
pub extern "C" fn blob_buf_len(handle: u64) -> u64 {
    buffers().get(&handle).map_or(0, |b| b.len() as u64)
}

/// Copies a reply into `out` and frees it. Returns the bytes copied, or 0 when `out` is too small.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_buf_take(handle: u64, out: *mut u8, cap: usize) -> u64 {
    let mut map = buffers();
    let Some(buffer) = map.get(&handle) else { return 0 };
    if buffer.len() > cap {
        return 0;
    }
    let len = buffer.len();
    unsafe { std::ptr::copy_nonoverlapping(buffer.as_ptr(), out, len) };
    map.remove(&handle);
    len as u64
}

/// Sets the directory of a program about to be spawned. Returns 0 or an errno.
///
/// # Safety
/// `actions` must be initialised file actions, and `path` readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_spawn_chdir(actions: *mut libc::posix_spawn_file_actions_t, path: *const u8, len: usize) -> i32 {
    let path = unsafe { std::slice::from_raw_parts(path, len) };
    match std::ffi::CString::new(path) {
        Ok(path) => unsafe { libc::posix_spawn_file_actions_addchdir_np(actions, path.as_ptr()) },
        Err(_) => libc::EINVAL,
    }
}
