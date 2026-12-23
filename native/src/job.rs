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
pub fn start(work: impl Future<Output = Reply> + Send + 'static) -> Reply {
    let failed = |e: std::io::Error| Failure::new(ERR_INTERNAL, e.to_string());
    let (ready, mut signal) = UnixStream::pair().map_err(failed)?;
    let result = Arc::new(Mutex::new(None));
    let slot = result.clone();
    let task = RUNTIME.spawn(async move {
        let value = work.await;
        *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(value);
        let _ = signal.write_all(&[1]);
    });
    let id = next_handle();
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
