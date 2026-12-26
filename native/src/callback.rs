//! Hears one browser redirect to `127.0.0.1` for the Mac app: how a sign-in in the browser gets back to it.

use crate::{ERR_INTERNAL, Failure, job, reply};
use std::net::Ipv4Addr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PAGE: &str = "<!doctype html><meta charset=utf-8><title>Blob-1</title><body style=\"font:16px -apple-system,sans-serif;display:grid;place-items:center;height:90vh;margin:0\"><p>You can close this page and go back to Blob-1.</p>";

/// The target of a request's first line, such as `/auth/callback?code=1`.
async fn target(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut piece = [0; 2048];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let read = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut piece)).await.ok()?.ok()?;
        if read == 0 || head.len() > 32768 {
            return None;
        }
        head.extend_from_slice(&piece[..read]);
    }
    let text = String::from_utf8_lossy(&head);
    let mut words = text.lines().next()?.split(' ');
    (words.next()? == "GET").then(|| words.next().map(str::to_owned))?
}

async fn answer(stream: &mut TcpStream, status: &str, page: &str) {
    let text = format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{page}",
        page.len()
    );
    let _ = stream.write_all(text.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Listens on a free port for `/auth/callback`, for 15 minutes. Answers like any started job, with the port as
/// two more bytes. The job's reply is the whole address the browser was sent to.
#[unsafe(no_mangle)]
pub extern "C" fn blob_callback_start() -> u64 {
    reply(|| {
        let failed = |e: std::io::Error| Failure::new(ERR_INTERNAL, format!("Cannot wait for the browser: {e}"));
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(failed)?;
        listener.set_nonblocking(true).map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        let mut out = job::start(async move {
            let listener = TcpListener::from_std(listener).map_err(failed)?;
            let heard = async {
                loop {
                    let Ok((mut stream, _)) = listener.accept().await else { continue };
                    let Some(target) = target(&mut stream).await else { continue };
                    if target.starts_with("/auth/callback?") {
                        answer(&mut stream, "200 OK", PAGE).await;
                        return format!("http://127.0.0.1:{port}{target}").into_bytes();
                    }
                    answer(&mut stream, "404 Not Found", "").await;
                }
            };
            tokio::time::timeout(Duration::from_secs(900), heard)
                .await
                .map_err(|_| Failure::new(ERR_INTERNAL, "The sign-in took too long"))
        })?;
        out.extend_from_slice(&port.to_le_bytes());
        Ok(out)
    })
}
