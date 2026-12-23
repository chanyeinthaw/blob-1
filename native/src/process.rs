//! Child processes, each in its own process group so that everything it starts ends with it.

use crate::{ERR_INTERNAL, ERR_PROCESS, Failure, job, next_handle, reply, slice};
use serde::Deserialize;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex as Lock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::unix::pipe::Receiver;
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
    /// Writes to this process's own output, and gets the signals that ask this process to end.
    #[serde(default)]
    inherit: bool,
}

/// An environment variable of this process as `[1][value]`, or `[0]` when it is not set.
///
/// # Safety
/// `name` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_variable(name: *const u8, len: usize) -> u64 {
    let name = unsafe { slice(name, len) };
    reply(|| {
        Ok(match std::env::var(crate::utf8(name)?) {
            Ok(value) => [&[1u8][..], value.as_bytes()].concat(),
            Err(_) => vec![0],
        })
    })
}

/// Shows or hides what is typed on standard input's terminal. This process does it itself, because a terminal
/// pauses helpers in another process group that try.
#[unsafe(no_mangle)]
pub extern "C" fn blob_terminal_echo(on: u32) {
    // SAFETY: `state` is only read after tcgetattr filled it, and both calls just fail without a terminal.
    unsafe {
        let mut state = std::mem::zeroed::<libc::termios>();
        if libc::tcgetattr(0, &mut state) == 0 {
            if on != 0 { state.c_lflag |= libc::ECHO } else { state.c_lflag &= !libc::ECHO }
            libc::tcsetattr(0, libc::TCSANOW, &state);
        }
    }
}

/// The path of this program.
#[unsafe(no_mangle)]
pub extern "C" fn blob_executable() -> u64 {
    reply(|| Ok(std::env::current_exe().map_err(failed)?.to_string_lossy().into_owned().into_bytes()))
}

/// What a process writes.
enum Output {
    /// Both streams through one pipe, which keeps the order they were written in.
    Merged(Option<Receiver>),
    /// Separate pipes, for a caller that reads them itself.
    Split(Option<ChildStdout>, Option<ChildStderr>),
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

/// Ends the group when this process is asked to end, then this process.
async fn pass_signals(group: i32, mut ended: watch::Receiver<Option<(i32, i32)>>) {
    use tokio::signal::unix::{SignalKind, signal};
    let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
    tokio::select! {
        _ = term.recv() => {}
        _ = int.recv() => {}
        // Another child may still need the signal, so this one leaves it alone.
        _ = ended.wait_for(Option::is_some) => return,
    }
    // SAFETY: as in `Process::signal`.
    unsafe { libc::kill(-group, libc::SIGTERM) };
    let _ = tokio::time::timeout(Duration::from_secs(12), ended.wait_for(Option::is_some)).await;
    std::process::exit(0);
}

pub fn spawn(spec: &[u8]) -> Result<(u64, Arc<Process>), Failure> {
    let spec: Spec = serde_json::from_slice(spec).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(if spec.stdin { Stdio::piped() } else { Stdio::null() })
        .process_group(0);
    let _runtime = job::RUNTIME.enter();
    // A process with an input is a server that keeps its log apart from its answers.
    let merged = if spec.stdin {
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        None
    } else if spec.inherit {
        command.stdout(Stdio::inherit()).stderr(Stdio::inherit());
        None
    } else {
        let (reader, writer) = std::io::pipe().map_err(failed)?;
        command.stdout(writer.try_clone().map_err(failed)?).stderr(writer);
        Some(Receiver::from_owned_fd(reader.into()).map_err(failed)?)
    };
    for (name, value) in &spec.env {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    let mut child = command.spawn().map_err(failed)?;
    // The command still holds the write end, and reading only ends once every copy is closed.
    drop(command);
    let group = child.id().map_or(0, |id| id as i32);
    let (tell, ended) = watch::channel(None);
    if spec.inherit {
        job::RUNTIME.spawn(pass_signals(group, ended.clone()));
    }
    let process = Arc::new(Process {
        group,
        stdin: Mutex::new(child.stdin.take()),
        output: Mutex::new(match merged {
            Some(pipe) => Output::Merged(Some(pipe)),
            None => Output::Split(child.stdout.take(), child.stderr.take()),
        }),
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

/// The next output, or nothing once every copy of the pipe is closed.
async fn read_merged(process: &Process) -> Vec<u8> {
    let mut output = process.output.lock().await;
    let Output::Merged(pipe) = &mut *output else { return Vec::new() };
    let Some(open) = pipe else { return Vec::new() };
    let mut buffer = vec![0; 65536];
    match open.read(&mut buffer).await {
        Ok(n) if n > 0 => {
            buffer.truncate(n);
            buffer
        }
        _ => {
            *pipe = None;
            Vec::new()
        }
    }
}

/// Takes both pipes of a process that was started with an input.
pub async fn take_output(process: &Process) -> (Option<ChildStdout>, Option<ChildStderr>) {
    match &mut *process.output.lock().await {
        Output::Split(stdout, stderr) => (stdout.take(), stderr.take()),
        Output::Merged(_) => (None, None),
    }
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

/// Job: the next output, stdout and stderr in the order they were written. Empty at the end, or once time is up.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_read(id: u64) -> u64 {
    reply(|| {
        let process = find(id)?;
        job::start(async move {
            tokio::select! {
                biased;
                () = process.expire() => Ok(Vec::new()),
                chunk = read_merged(&process) => Ok(chunk),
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

/// 1 while a process runs, else 0.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_running(id: u64) -> u64 {
    find(id).is_ok_and(|p| p.ended.borrow().is_none()) as u64
}

/// Job: asks a process to end, kills it after five seconds, and forgets the handle.
#[unsafe(no_mangle)]
pub extern "C" fn blob_process_stop(id: u64) -> u64 {
    reply(|| {
        let process = forget(id);
        job::start(async move {
            if let Some(process) = process {
                process.signal(libc::SIGTERM);
                let _ = tokio::time::timeout(Duration::from_secs(5), process.end()).await;
                process.signal(libc::SIGKILL);
            }
            Ok(Vec::new())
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

