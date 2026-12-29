//! Work that takes a while. Blood starts a job, waits for its descriptor to become readable
//! without holding a thread, then takes the reply.

use crate::{ERR_INTERNAL, Failure, Reply, next_handle, reply};
use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::runtime::Runtime;
use tokio::task::AbortHandle;

struct Job {
    /// Readable once `result` is set.
    ready: UnixStream,
    result: Arc<Mutex<Option<Reply>>>,
    task: AbortHandle,
}

static JOBS: LazyLock<Mutex<HashMap<u64, Job>>> = LazyLock::new(Default::default);
pub static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("blob-net")
        .enable_all()
        .build()
        .expect("network threads start")
});

fn jobs() -> std::sync::MutexGuard<'static, HashMap<u64, Job>> {
    JOBS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Starts `work` and answers `[id: u64, descriptor: i32]`, little endian.
/// One descriptor that turns readable when any job finishes, for a caller with its own event loop,
/// as the native app's window has. Unused until `blob_bell` is first called.
struct Bell {
    heard: UnixStream,
    signal: UnixStream,
    done: Vec<u64>,
}

static BELL: Mutex<Option<Bell>> = Mutex::new(None);

fn bell() -> std::sync::MutexGuard<'static, Option<Bell>> {
    BELL.lock().unwrap_or_else(|e| e.into_inner())
}

/// Wakes the Mac app for something that is not a job: its window code calls this.
#[unsafe(no_mangle)]
pub extern "C" fn blob_ring() {
    ring(0);
}

/// Only the Mac window hears a trackpad's pinch.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_pinched() -> u32 {
    1000
}

/// Only the Mac window reports dragged files.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_dragged(_out: *mut u8, _cap: usize) -> u64 {
    0
}

/// Only on the Mac can files and pictures be pasted.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_pasted(_out: *mut u8, _cap: usize) -> u64 {
    0
}

/// Only macOS has a menu bar.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_menu(_text: *const u8, _len: usize) {}

#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_put_away() {}

#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_menu_take() -> u32 {
    0
}

/// Only the Mac app has right-click menus.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_context_menu(_lines: *const u8, _len: usize) -> u32 {
    0
}

/// Only the Mac app shows web pages.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_page(_data: *const u8, _len: usize, _is_pdf: u32) {}

#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_page_place(_x: f32, _y: f32, _w: f32, _h: f32, _left: f32, _right: f32) {}

fn ring(id: u64) {
    if let Some(bell) = bell().as_mut() {
        bell.done.push(id);
        let _ = bell.signal.write(&[1]);
    }
}

/// The descriptor to wait on. Call before starting any job it should announce.
#[unsafe(no_mangle)]
pub extern "C" fn blob_bell() -> i32 {
    let mut held = bell();
    if held.is_none() {
        let Ok((heard, signal)) = UnixStream::pair() else { return -1 };
        if heard.set_nonblocking(true).is_err() || signal.set_nonblocking(true).is_err() {
            return -1;
        }
        *held = Some(Bell { heard, signal, done: Vec::new() });
    }
    held.as_ref().map_or(-1, |bell| bell.heard.as_raw_fd())
}

/// The jobs finished since the last call, as little-endian ids.
#[unsafe(no_mangle)]
pub extern "C" fn blob_bell_take() -> u64 {
    reply(|| {
        let mut held = bell();
        let Some(bell) = held.as_mut() else { return Ok(Vec::new()) };
        let mut sink = [0; 256];
        while matches!(bell.heard.read(&mut sink), Ok(n) if n > 0) {}
        Ok(std::mem::take(&mut bell.done).into_iter().flat_map(u64::to_le_bytes).collect())
    })
}

pub fn start(work: impl Future<Output = Reply> + Send + 'static) -> Reply {
    let failed = |e: std::io::Error| Failure::new(ERR_INTERNAL, e.to_string());
    let (ready, mut signal) = UnixStream::pair().map_err(failed)?;
    let result = Arc::new(Mutex::new(None));
    let slot = result.clone();
    let id = next_handle();
    let task = RUNTIME.spawn(async move {
        let value = work.await;
        *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(value);
        let _ = signal.write_all(&[1]);
        ring(id);
    });
    let mut out = id.to_le_bytes().to_vec();
    out.extend_from_slice(&ready.as_raw_fd().to_le_bytes());
    jobs().insert(id, Job { ready, result, task: task.abort_handle() });
    Ok(out)
}

/// The finished job's reply. Taking an unfinished job cancels it.
#[unsafe(no_mangle)]
pub extern "C" fn blob_job_take(id: u64) -> u64 {
    reply(|| {
        let Some(mut job) = jobs().remove(&id) else {
            return Err(Failure::new(ERR_INTERNAL, "unknown job"));
        };
        job.task.abort();
        let value = job.result.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _ = job.ready.set_nonblocking(true);
        let _ = job.ready.read(&mut [0; 1]);
        value.unwrap_or_else(|| Err(Failure::new(ERR_INTERNAL, "cancelled")))
    })
}

/// The Mac app's window code answers this; elsewhere there is no full screen to report.
#[cfg(not(target_os = "macos"))]
#[unsafe(no_mangle)]
pub extern "C" fn blob_fullscreen() -> u32 {
    0
}
