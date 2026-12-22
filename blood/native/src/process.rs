//! Child processes, each in its own process group so that everything it starts ends with it.

use crate::{ERR_INTERNAL, ERR_PROCESS, Failure, job, next_handle, reply, slice};
use serde::Deserialize;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex as Lock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{Mutex, watch};
use tokio::time::{Instant, sleep_until};

#[derive(Deserialize)]
struct Spec {
    program: String,
    args: Vec<String>,
    cwd: String,
    /// On top of this process's environment. `None` removes a variable.
    env: Vec<(String, Option<String>)>,
    stdin: bool,
    /// Output and waiting end after this long. 0 never does.
    timeout_ms: u64,
}

struct Output {
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
}

pub struct Process {
    group: i32,
    stdin: Mutex<Option<ChildStdin>>,
    output: Mutex<Output>,
    /// How the process ended: `(code, signal)`.
    ended: watch::Receiver<Option<(i32, i32)>>,
    deadline: Option<Instant>,
}

static PROCESSES: LazyLock<Lock<HashMap<u64, Arc<Process>>>> = LazyLock::new(Default::default);

fn processes() -> std::sync::MutexGuard<'static, HashMap<u64, Arc<Process>>> {
    PROCESSES.lock().unwrap_or_else(|e| e.into_inner())
}

fn find(id: u64) -> Result<Arc<Process>, Failure> {
    processes().get(&id).cloned().ok_or_else(|| Failure::new(ERR_INTERNAL, "unknown process"))
}

fn failed(e: std::io::Error) -> Failure {
    Failure::new(ERR_PROCESS, e.to_string())
}

impl Process {
    pub fn signal(&self, signal: i32) {
        // SAFETY: kill has no memory effects, and a group that is gone only fails with ESRCH.
        unsafe { libc::kill(-self.group, signal) };
    }

    pub async fn end(&self) -> (i32, i32) {
        let mut ended = self.ended.clone();
        ended.wait_for(Option::is_some).await.ok().and_then(|v| *v).unwrap_or((-1, 0))
    }

    async fn expire(&self) {
        match self.deadline {
            Some(at) => sleep_until(at).await,
            None => std::future::pending().await,
        }
    }

    /// Ends the group: `SIGTERM` first when there is time for it, then `SIGKILL`.
    pub async fn stop(&self, grace: Duration) {
        self.stdin.lock().await.take();
        if !grace.is_zero() && tokio::time::timeout(grace, self.end()).await.is_err() {
            self.signal(libc::SIGTERM);
            let _ = tokio::time::timeout(grace, self.end()).await;
        }
        self.signal(libc::SIGKILL);
        self.end().await;
    }
}

/// Reports the exit, and ends what is left of the group when the process failed.
async fn watch_exit(mut child: Child, group: i32, tell: watch::Sender<Option<(i32, i32)>>) {
    use std::os::unix::process::ExitStatusExt;
    let end = match child.wait().await {
        Ok(status) => (status.code().unwrap_or(-1), status.signal().unwrap_or(0)),
        Err(_) => (-1, 0),
    };
    if end.0 > 0 {
        // SAFETY: as in `Process::signal`.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    let _ = tell.send(Some(end));
}

pub fn spawn(spec: &[u8]) -> Result<(u64, Arc<Process>), Failure> {
    let spec: Spec = serde_json::from_slice(spec).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(if spec.stdin { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    for (name, value) in &spec.env {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    let _runtime = job::RUNTIME.enter();
    let mut child = command.spawn().map_err(failed)?;
    let group = child.id().map_or(0, |id| id as i32);
    let (tell, ended) = watch::channel(None);
    let process = Arc::new(Process {
        group,
        stdin: Mutex::new(child.stdin.take()),
        output: Mutex::new(Output { stdout: child.stdout.take(), stderr: child.stderr.take() }),
        ended,
        deadline: (spec.timeout_ms > 0).then(|| Instant::now() + Duration::from_millis(spec.timeout_ms)),
    });
    job::RUNTIME.spawn(watch_exit(child, group, tell));
    let id = next_handle();
    processes().insert(id, process.clone());
    Ok((id, process))
}

pub async fn write(process: &Process, data: &[u8]) -> Result<(), Failure> {
    let mut stdin = process.stdin.lock().await;
    let Some(pipe) = stdin.as_mut() else {
        return Err(Failure::new(ERR_PROCESS, "stdin is closed"));
    };
    pipe.write_all(data).await.map_err(failed)?;
    pipe.flush().await.map_err(failed)
}

async fn read_pipe(pipe: &mut Option<impl AsyncReadExt + Unpin>, buffer: &mut [u8]) -> usize {
    match pipe {
        Some(open) => match open.read(buffer).await {
            Ok(n) if n > 0 => n,
            _ => 0,
        },
        None => std::future::pending().await,
    }
}

/// The next output from either stream, or nothing once both are closed.
async fn read_any(process: &Process) -> Vec<u8> {
    let mut output = process.output.lock().await;
    let Output { stdout, stderr } = &mut *output;
    let (mut a, mut b) = (vec![0; 65536], vec![0; 65536]);
    while stdout.is_some() || stderr.is_some() {
        tokio::select! {
            n = read_pipe(stdout, &mut a) => if n > 0 { a.truncate(n); return a } else { *stdout = None },
            n = read_pipe(stderr, &mut b) => if n > 0 { b.truncate(n); return b } else { *stderr = None },
        }
    }
    Vec::new()
}

/// Takes both pipes, for a caller that reads them itself.
pub async fn take_output(process: &Process) -> (Option<ChildStdout>, Option<ChildStderr>) {
    let mut output = process.output.lock().await;
    (output.stdout.take(), output.stderr.take())
}

pub fn forget(id: u64) -> Option<Arc<Process>> {
    processes().remove(&id)
}

/// Starts a program described by JSON and answers its handle.
///
/// # Safety
/// `spec` must be readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_process_start(spec: *const u8, len: usize) -> u64 {
    let spec = unsafe { slice(spec, len) };
    reply(|| Ok(spawn(spec)?.0.to_le_bytes().to_vec()))
}

/// Job: the next output, stdout and stderr together. Empty at the end, or once time is up.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_read(id: u64) -> u64 {
    reply(|| {
        let process = find(id)?;
        job::start(async move {
            tokio::select! {
                biased;
                () = process.expire() => Ok(Vec::new()),
                chunk = read_any(&process) => Ok(chunk),
            }
        })
    })
}

/// Job: `[code: i32][signal: i32]` once the process ends. The code is -1 after a signal and -2 when time is up.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_wait(id: u64) -> u64 {
    reply(|| {
        let process = find(id)?;
        job::start(async move {
            let (code, signal) = tokio::select! {
                biased;
                () = process.expire() => (-2, 0),
                end = process.end() => end,
            };
            let mut out = code.to_le_bytes().to_vec();
            out.extend_from_slice(&signal.to_le_bytes());
            Ok(out)
        })
    })
}

/// How long a program that a finished command started gets to leave the group, as `setsid` does.
const DETACH: Duration = Duration::from_millis(100);

/// Kills the whole group and forgets the handle. After a command that succeeded, this happens a
/// moment later in the background, so that a server it started with `setsid … &` survives.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_kill(id: u64) {
    let Some(process) = forget(id) else { return };
    if !matches!(*process.ended.borrow(), Some((0, 0))) {
        return process.signal(libc::SIGKILL);
    }
    job::RUNTIME.spawn(async move {
        tokio::time::sleep(DETACH).await;
        process.signal(libc::SIGKILL);
    });
}

