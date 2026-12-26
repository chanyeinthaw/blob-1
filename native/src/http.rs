//! One HTTPS client for everything that calls out: models, messengers, MCP, backups and downloads.

use crate::{ERR_INTERNAL, ERR_NETWORK, ERR_TIMEOUT, Failure, Reply, job, next_handle, reply, slice};
use reqwest::header::CONTENT_LENGTH;
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Response};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::error::Error;
use std::sync::{Arc, LazyLock, Mutex as Lock};
use std::time::Duration;
use tokio::sync::Mutex;

#[derive(Deserialize)]
struct Request {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    /// Covers the whole exchange. 0 waits forever.
    timeout_ms: u64,
    follow: bool,
    max_bytes: usize,
    /// A file to send as the body, read while it is sent.
    body_file: Option<String>,
    /// Whether to send the body compressed with zstd.
    #[serde(default)]
    compress: bool,
}

#[derive(Serialize)]
struct Head {
    status: u16,
    /// Where redirects ended.
    url: String,
    headers: Vec<(String, String)>,
}

fn client(policy: Policy) -> Client {
    Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(30))
        .user_agent("blob-1")
        .build()
        .expect("TLS settings are valid")
}

static FOLLOWING: LazyLock<Client> = LazyLock::new(|| client(Policy::limited(20)));
static DIRECT: LazyLock<Client> = LazyLock::new(|| client(Policy::none()));

/// The error with its causes, and without the URL, which can hold a token.
fn failure(e: reqwest::Error) -> Failure {
    let code = if e.is_timeout() { ERR_TIMEOUT } else { ERR_NETWORK };
    let e = e.without_url();
    let mut message = e.to_string();
    let mut source = e.source();
    while let Some(cause) = source {
        message = format!("{message}: {cause}");
        source = cause.source();
    }
    Failure::new(code, message)
}

/// Sends a request and waits for the start of the answer.
async fn open(request: &Request, body: Vec<u8>) -> Result<(Vec<u8>, Response), Failure> {
    let method = Method::from_bytes(request.method.as_bytes())
        .map_err(|_| Failure::new(ERR_NETWORK, "invalid HTTP method"))?;
    let client = if request.follow { &*FOLLOWING } else { &*DIRECT };
    let mut builder = client.request(method, &request.url);
    if request.timeout_ms > 0 {
        builder = builder.timeout(Duration::from_millis(request.timeout_ms));
    }
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    if request.compress {
        let small = zstd::encode_all(body.as_slice(), 3).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
        builder = builder.header("content-encoding", "zstd").body(small);
    } else if !body.is_empty() {
        builder = builder.body(body);
    }
    if let Some(path) = &request.body_file {
        let unread = |e: std::io::Error| Failure::new(ERR_INTERNAL, e.to_string());
        let file = tokio::fs::File::open(path).await.map_err(unread)?;
        let size = file.metadata().await.map_err(unread)?.len();
        builder = builder.header(CONTENT_LENGTH, size).body(file);
    }
    let response = builder.send().await.map_err(failure)?;
    let head = Head {
        status: response.status().as_u16(),
        url: response.url().to_string(),
        headers: response
            .headers()
            .iter()
            .map(|(name, value)| (name.to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned()))
            .collect(),
    };
    let head = serde_json::to_vec(&head).map_err(|e| Failure::new(ERR_NETWORK, e.to_string()))?;
    Ok((head, response))
}

/// Answers `[head length: u32][head as JSON][body]`.
async fn send(request: Request, body: Vec<u8>) -> Reply {
    let (head, mut response) = open(&request, body).await?;
    let mut out = (head.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(&head);
    let limit = out.len() + request.max_bytes;
    while let Some(chunk) = response.chunk().await.map_err(failure)? {
        if out.len() + chunk.len() > limit {
            return Err(Failure::new(ERR_NETWORK, "response is too large"));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

static STREAMS: LazyLock<Lock<HashMap<u64, Arc<Mutex<Response>>>>> = LazyLock::new(Default::default);

fn streams() -> std::sync::MutexGuard<'static, HashMap<u64, Arc<Mutex<Response>>>> {
    STREAMS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Job: sends a request and answers `[stream: u64][head as JSON]`, leaving the body to `blob_http_chunk`.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_http_open(head: *const u8, head_len: usize, body: *const u8, body_len: usize) -> u64 {
    let (head, body) = unsafe { (slice(head, head_len), slice(body, body_len)) };
    reply(|| {
        let request: Request =
            serde_json::from_slice(head).map_err(|e| Failure::new(ERR_NETWORK, e.to_string()))?;
        let body = body.to_vec();
        job::start(async move {
            let (head, response) = open(&request, body).await?;
            let id = next_handle();
            streams().insert(id, Arc::new(Mutex::new(response)));
            let mut out = id.to_le_bytes().to_vec();
            out.extend_from_slice(&head);
            Ok(out)
        })
    })
}

/// Job: the next piece of a body. Empty at the end.
#[unsafe(no_mangle)]
pub extern "C" fn blob_http_chunk(id: u64) -> u64 {
    reply(|| {
        let stream = streams().get(&id).cloned().ok_or_else(|| Failure::new(ERR_NETWORK, "closed stream"))?;
        job::start(async move {
            let mut response = stream.lock().await;
            while let Some(chunk) = response.chunk().await.map_err(failure)? {
                if !chunk.is_empty() {
                    return Ok(chunk.to_vec());
                }
            }
            Ok(Vec::new())
        })
    })
}

/// Drops a response, and its connection if the body was not finished.
#[unsafe(no_mangle)]
pub extern "C" fn blob_http_close(id: u64) {
    streams().remove(&id);
}

/// Starts a request described by JSON. See `job::start` for the answer.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_http_start(head: *const u8, head_len: usize, body: *const u8, body_len: usize) -> u64 {
    let (head, body) = unsafe { (slice(head, head_len), slice(body, body_len)) };
    reply(|| {
        let request: Request =
            serde_json::from_slice(head).map_err(|e| Failure::new(ERR_NETWORK, e.to_string()))?;
        let body = body.to_vec();
        job::start(send(request, body))
    })
}
