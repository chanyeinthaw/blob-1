//! JSON-RPC with a child process, one message per line. This is how MCP servers run locally.

use crate::process::{self, Process};
use crate::{ERR_INTERNAL, ERR_PROCESS, ERR_TIMEOUT, Failure, Reply, job, reply, slice};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::oneshot;

/// How long a server gets to exit, first after its input closes and then after `SIGTERM`.
const GRACE: Duration = Duration::from_secs(5);

struct Link {
    process: Arc<Process>,
    waiting: Mutex<HashMap<i64, oneshot::Sender<String>>>,
    /// Why no more answers will come.
    closed: Mutex<Option<String>>,
}

static LINKS: LazyLock<Mutex<HashMap<u64, Arc<Link>>>> = LazyLock::new(Default::default);

fn guard<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

fn find(id: u64) -> Result<Arc<Link>, Failure> {
    guard(&LINKS).get(&id).cloned().ok_or_else(|| Failure::new(ERR_INTERNAL, "unknown connection"))
}

impl Link {
    fn close(&self, why: &str) {
        guard(&self.closed).get_or_insert_with(|| why.to_string());
        guard(&self.waiting).clear();
    }

    fn failure(&self) -> Failure {
        let why = guard(&self.closed).clone();
        Failure::new(ERR_PROCESS, why.unwrap_or_else(|| "MCP server closed stdout".into()))
    }

    async fn send(&self, line: &str) -> Result<(), Failure> {
        process::write(&self.process, format!("{line}\n").as_bytes())
            .await
            .map_err(|_| Failure::new(ERR_PROCESS, "MCP stdin failed"))
    }

    /// Hands an answer to its caller, or answers a request from the server. False for a bad message.
    async fn receive(&self, line: &str) -> Result<(), &'static str> {
        let message: Value = serde_json::from_str(line).map_err(|_| "Invalid MCP JSON")?;
        let id = message.get("id").filter(|id| !id.is_null());
        match (message.get("method").and_then(Value::as_str), id) {
            (Some(method), Some(id)) => {
                let _ = self.send(&answer(method, id).to_string()).await;
            }
            (Some(_), None) => {}
            (None, Some(id)) => {
                let caller = id.as_i64().and_then(|id| guard(&self.waiting).remove(&id));
                if let Some(caller) = caller {
                    let _ = caller.send(line.to_string());
                }
            }
            (None, None) => return Err("Server returned an uncorrelated JSON-RPC error"),
        }
        Ok(())
    }
}

/// This client offers servers nothing, so it only answers pings.
fn answer(method: &str, id: &Value) -> Value {
    if method == "ping" {
        return json!({ "jsonrpc": "2.0", "id": id, "result": {} });
    }
    let message = format!("Unsupported MCP method: {method}");
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": message } })
}

async fn listen(link: Arc<Link>) {
    let (stdout, stderr) = process::take_output(&link.process).await;
    if let Some(mut stderr) = stderr {
        tokio::spawn(async move {
            let mut sink = [0; 4096];
            while matches!(stderr.read(&mut sink).await, Ok(n) if n > 0) {}
        });
    }
    let Some(stdout) = stdout else { return };
    let mut lines = BufReader::new(stdout).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        if let Err(why) = link.receive(&line).await {
            return link.close(why);
        }
    }
    link.close("MCP server closed stdout");
}

/// Tells the server when a caller stops waiting for its answer.
struct Pending {
    link: Arc<Link>,
    id: i64,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if guard(&self.link.waiting).remove(&self.id).is_none() {
            return;
        }
        let (link, id) = (self.link.clone(), self.id);
        job::RUNTIME.spawn(async move {
            let note = json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": id } });
            let _ = link.send(&note.to_string()).await;
        });
    }
}

async fn request(link: Arc<Link>, id: i64, line: String) -> Reply {
    if guard(&link.closed).is_some() {
        return Err(link.failure());
    }
    let (tell, answer) = oneshot::channel();
    guard(&link.waiting).insert(id, tell);
    let pending = Pending { link: link.clone(), id };
    link.send(&line).await?;
    let result = answer.await.map(String::into_bytes).map_err(|_| link.failure());
    drop(pending);
    result
}

/// Starts a server from the same JSON as `blob_process_start` and answers the connection's handle.
///
/// # Safety
/// `spec` must be readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_rpc_open(spec: *const u8, len: usize) -> u64 {
    let spec = unsafe { slice(spec, len) };
    reply(|| {
        let (id, process) = process::spawn(spec)?;
        let link = Arc::new(Link { process, waiting: Default::default(), closed: Default::default() });
        guard(&LINKS).insert(id, link.clone());
        job::RUNTIME.spawn(listen(link));
        Ok(id.to_le_bytes().to_vec())
    })
}

/// Job: sends one line, then answers with the response to request `id`. A line sent with id 0 gets no answer.
/// A `timeout_ms` of 0 waits forever.
///
/// # Safety
/// `line` must be readable for `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_rpc_send(link: u64, id: i64, timeout_ms: u64, line: *const u8, len: usize) -> u64 {
    let line = String::from_utf8_lossy(unsafe { slice(line, len) }).into_owned();
    reply(|| {
        let link = find(link)?;
        job::start(async move {
            if id == 0 {
                link.send(&line).await?;
                return Ok(Vec::new());
            }
            if timeout_ms == 0 {
                return request(link, id, line).await;
            }
            tokio::time::timeout(Duration::from_millis(timeout_ms), request(link, id, line))
                .await
                .unwrap_or_else(|_| Err(Failure::new(ERR_TIMEOUT, "timed out")))
        })
    })
}

/// Closes the connection. The server ends in the background.
#[unsafe(no_mangle)]
pub extern "C" fn blob_rpc_close(id: u64) {
    let link = guard(&LINKS).remove(&id);
    if let (Some(link), Some(process)) = (link, process::forget(id)) {
        link.close("MCP transport closed");
        job::RUNTIME.spawn(async move { process.stop(GRACE).await });
    }
}
