//! One HTTPS client for everything that calls out: models, messengers, MCP, backups and downloads.

use crate::{ERR_NETWORK, ERR_TIMEOUT, Failure, Reply, job, reply, slice};
use reqwest::redirect::Policy;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::error::Error;
use std::sync::LazyLock;
use std::time::Duration;

#[derive(Deserialize)]
struct Request {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    /// Covers the whole exchange. 0 waits forever.
    timeout_ms: u64,
    follow: bool,
    max_bytes: usize,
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

/// Answers `[head length: u32][head as JSON][body]`.
async fn send(request: Request, body: Vec<u8>) -> Reply {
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
    if !body.is_empty() {
        builder = builder.body(body);
    }
    let mut response = builder.send().await.map_err(failure)?;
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
