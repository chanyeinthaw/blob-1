//! WebSocket connections to other servers, such as Discord's gateway.

use crate::{ERR_INTERNAL, ERR_NETWORK, Failure, Reply, job, next_handle, reply, slice, utf8};
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex as Lock, MutexGuard};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::{Mutex, Notify};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use zune_jpeg::JpegDecoder;
use zune_jpeg::zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async_with_config};

type Stream = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Link {
    source: Mutex<SplitStream<Stream>>,
    sink: Mutex<SplitSink<Stream, Message>>,
    /// Told when this side closes, because a dead server never answers a close.
    closing: Notify,
    /// Whether a quiet link is pinged and given up on, so that one that died in silence is noticed.
    heartbeat: bool,
}

/// How long a link with a heartbeat may be quiet before it is pinged, and again before it counts as dead.
const HEARTBEAT: Duration = Duration::from_secs(15);

static LINKS: LazyLock<Lock<HashMap<u64, Arc<Link>>>> = LazyLock::new(Default::default);

fn links() -> MutexGuard<'static, HashMap<u64, Arc<Link>>> {
    LINKS.lock().unwrap_or_else(|e| e.into_inner())
}

fn find(id: u64) -> Result<Arc<Link>, Failure> {
    links().get(&id).cloned().ok_or_else(|| Failure::new(ERR_NETWORK, "closed connection"))
}

fn failed(e: tokio_tungstenite::tungstenite::Error) -> Failure {
    Failure::new(ERR_NETWORK, e.to_string())
}

async fn open(url: String, token: Option<String>, heartbeat: bool) -> Reply {
    let mut request = url.into_client_request().map_err(failed)?;
    if let Some(token) = token {
        let value = format!("Bearer {token}").parse().map_err(|_| Failure::new(ERR_INTERNAL, "bad token"))?;
        request.headers_mut().insert("authorization", value);
    }
    let late = |_| Failure::new(ERR_NETWORK, "connection timed out");
    let (stream, _) = timeout(Duration::from_secs(30), connect_async_with_config(request, None, true)).await.map_err(late)?.map_err(failed)?;
    let (sink, source) = stream.split();
    let id = next_handle();
    links().insert(id, Arc::new(Link { source: Mutex::new(source), sink: Mutex::new(sink), closing: Notify::new(), heartbeat }));
    Ok(id.to_le_bytes().to_vec())
}

/// Answers `[1][text]`, or `[0][close code: u16]` once closed, where 0 means no code. Bytes are passed over
/// unless they are pictures of a page, which come as `[2]` and what `drawn` answers.
async fn read(link: Arc<Link>, has_pictures: bool) -> Reply {
    let closed = |code: u16| [&[0u8][..], &code.to_le_bytes()].concat();
    let mut source = link.source.lock().await;
    let mut pinged = false;
    loop {
        let message = tokio::select! {
            message = source.next() => message,
            _ = link.closing.notified() => return Ok(closed(0)),
            _ = sleep(HEARTBEAT), if link.heartbeat => {
                let ping = async { link.sink.lock().await.send(Message::Ping(Default::default())).await };
                if pinged || !matches!(timeout(HEARTBEAT, ping).await, Ok(Ok(()))) {
                    return Ok(closed(0));
                }
                pinged = true;
                continue;
            }
        };
        pinged = false;
        match message {
            Some(Ok(Message::Text(text))) => return Ok([&[1u8][..], text.as_bytes()].concat()),
            Some(Ok(Message::Close(frame))) => return Ok(closed(frame.map_or(0, |f| f.code.into()))),
            Some(Ok(Message::Binary(data))) if has_pictures => {
                return tokio::task::spawn_blocking(move || drawn(&data)).await.map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
            }
            Some(Ok(_)) => {}
            Some(Err(_)) | None => return Ok(closed(0)),
        }
    }
}

/// Job: connects and answers with a link.
///
/// # Safety
/// `url` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_websocket_open(url: *const u8, len: usize) -> u64 {
    let url = unsafe { slice(url, len) };
    reply(|| job::start(open(utf8(url)?.to_owned(), None, false)))
}

/// Job: like `blob_websocket_open`, signed in with a bearer token and kept alive by a heartbeat.
///
/// # Safety
/// `url` and `token` must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_websocket_open_as(url: *const u8, url_len: usize, token: *const u8, token_len: usize) -> u64 {
    let (url, token) = unsafe { (slice(url, url_len), slice(token, token_len)) };
    reply(|| job::start(open(utf8(url)?.to_owned(), Some(utf8(token)?.to_owned()), true)))
}

/// Job: waits for the next text message.
#[unsafe(no_mangle)]
pub extern "C" fn blob_websocket_read(id: u64) -> u64 {
    reply(|| job::start(read(find(id)?, false)))
}

/// Job: like `blob_websocket_read`, on a link that shows a page of the browser.
#[unsafe(no_mangle)]
pub extern "C" fn blob_page_read(id: u64) -> u64 {
    reply(|| job::start(read(find(id)?, true)))
}

/// A picture of a page as `[2][its width and height: u32][pixels: RGBA]`. It comes with the page's own width
/// and height, two bytes each, and then as a JPEG.
fn drawn(data: &[u8]) -> Reply {
    let bad = |e: String| Failure::new(ERR_INTERNAL, e);
    let jpeg = data.get(4..).ok_or_else(|| bad("a picture without a size".into()))?;
    let options = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGBA);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(jpeg), options);
    decoder.decode_headers().map_err(|e| bad(e.to_string()))?;
    let (w, h) = decoder.dimensions().ok_or_else(|| bad("a picture without a size".into()))?;
    let mut out = vec![0; 9 + w * h * 4];
    out[0] = 2;
    out[1..5].copy_from_slice(&(w as u32).to_le_bytes());
    out[5..9].copy_from_slice(&(h as u32).to_le_bytes());
    decoder.decode_into(&mut out[9..]).map_err(|e| bad(e.to_string()))?;
    Ok(out)
}

/// Job: sends a text message.
///
/// # Safety
/// `text` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_websocket_send(id: u64, text: *const u8, len: usize) -> u64 {
    let text = unsafe { slice(text, len) };
    reply(|| {
        let (link, text) = (find(id)?, utf8(text)?.to_owned());
        job::start(async move {
            let sent = timeout(Duration::from_secs(10), async { link.sink.lock().await.send(Message::text(text)).await });
            sent.await.map_err(|_| Failure::new(ERR_INTERNAL, "send timed out"))?.map_err(failed)?;
            Ok(Vec::new())
        })
    })
}

/// Closes a link with a code, without waiting. Its reader ends.
#[unsafe(no_mangle)]
pub extern "C" fn blob_websocket_close(id: u64, code: u32) {
    if let Some(link) = links().remove(&id) {
        link.closing.notify_one();
        job::RUNTIME.spawn(async move {
            let frame = CloseFrame { code: (code as u16).into(), reason: "".into() };
            let _ = timeout(Duration::from_secs(5), async { link.sink.lock().await.send(Message::Close(Some(frame))).await }).await;
        });
    }
}
