//! The HTTP and WebSocket server. Blood takes what arrives from one queue and answers by id, so routing and
//! every decision stay there.

use crate::{ERR_INTERNAL, ERR_NETWORK, Failure, Reply, assets, job, next_handle, reply, slice, utf8};
use bytes::Bytes;
use futures_util::stream::{SplitSink, SplitStream, StreamExt};
use futures_util::{SinkExt, TryStreamExt};
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full, Limited, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{ACCEPT_ENCODING, CONNECTION, CONTENT_LENGTH, HeaderName, HeaderValue, SEC_WEBSOCKET_KEY, UPGRADE};
use hyper::service::service_fn;
use hyper::upgrade::Upgraded;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::convert::Infallible;
use std::io;
use std::sync::{LazyLock, Mutex as Lock, MutexGuard};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio::time::{Instant, interval};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};
use tokio_util::io::ReaderStream;

const MAX_BODY: usize = 32 * 1024 * 1024;
const PING: Duration = Duration::from_secs(30);
const SILENCE: Duration = Duration::from_secs(90);

type Body = BoxBody<Bytes, io::Error>;

/// What `blob_server_next` answers: `[kind: u8][id: u64][head length: u32][head as JSON][body]`.
enum Event {
    Request { id: u64, head: Vec<u8>, body: Bytes },
    Message { id: u64, text: String },
    Closed { id: u64 },
}

const STOPPED: u8 = 0;
const REQUEST: u8 = 1;
const MESSAGE: u8 = 2;
const CLOSED: u8 = 3;

#[derive(Serialize)]
struct RequestHead {
    method: String,
    /// The path and query, as sent.
    url: String,
    /// Names are lowercase.
    headers: Vec<(String, String)>,
}

#[derive(Deserialize)]
struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    /// A file to send instead of the body.
    file: Option<String>,
    /// A folder to delete once `file` was sent.
    cleanup: Option<String>,
    /// A file of the web app to send instead of the body.
    asset: Option<String>,
    /// Turns the request into a WebSocket, whose id is the request's.
    upgrade: bool,
}

struct State {
    events: Option<mpsc::UnboundedSender<Event>>,
    waiting: HashMap<u64, oneshot::Sender<(Answer, Vec<u8>)>>,
    sockets: HashMap<u64, mpsc::UnboundedSender<Message>>,
}

static STATE: LazyLock<Lock<State>> =
    LazyLock::new(|| Lock::new(State { events: None, waiting: HashMap::new(), sockets: HashMap::new() }));
static QUEUE: LazyLock<Mutex<Option<mpsc::UnboundedReceiver<Event>>>> = LazyLock::new(Default::default);

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// False once the server stops.
fn push(event: Event) -> bool {
    state().events.as_ref().is_some_and(|events| events.send(event).is_ok())
}

fn full(data: impl Into<Bytes>) -> Body {
    Full::new(data.into()).map_err(|e: Infallible| match e {}).boxed()
}

fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut out = Response::new(full(text));
    *out.status_mut() = status;
    out
}

/// Deletes a folder when dropped, which is after the response was sent or abandoned.
struct Cleanup(String);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn file_body(path: &str, cleanup: Option<String>) -> io::Result<(Body, u64)> {
    let guard = cleanup.map(Cleanup);
    let file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let stream = ReaderStream::with_capacity(file, 64 * 1024).map_ok(move |piece| {
        let _ = &guard;
        Frame::data(piece)
    });
    Ok((BodyExt::boxed(StreamBody::new(stream)), size))
}

async fn build(answer: Answer, data: Vec<u8>, accepts: &str) -> Response<Body> {
    let mut headers = answer.headers;
    let (body, size) = if let Some(path) = &answer.file {
        match file_body(path, answer.cleanup).await {
            Ok((body, size)) => (body, Some(size)),
            Err(_) => return plain(StatusCode::NOT_FOUND, ""),
        }
    } else if let Some(name) = &answer.asset {
        let Some(found) = assets::web_file(name, accepts) else { return plain(StatusCode::NOT_FOUND, "") };
        if let Some(encoding) = found.encoding {
            headers.push(("content-encoding".into(), encoding.into()));
        }
        (full(found.data), None)
    } else {
        (full(data), None)
    };
    let mut out = Response::new(body);
    *out.status_mut() = StatusCode::from_u16(answer.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if let Some(size) = size {
        out.headers_mut().insert(CONTENT_LENGTH, size.into());
    }
    for (name, value) in headers {
        // Header text can hold names people chose, so bytes HTTP forbids are dropped instead of failing the answer.
        let clean: Vec<u8> = value.bytes().filter(|b| *b >= 32 && *b != 127).collect();
        if let (Ok(name), Ok(value)) = (HeaderName::try_from(name), HeaderValue::from_bytes(&clean)) {
            out.headers_mut().append(name, value);
        }
    }
    out
}

fn header(request: &Request<Incoming>, name: HeaderName) -> String {
    request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_owned()
}

async fn handle(mut request: Request<Incoming>) -> Result<Response<Body>, Infallible> {
    let accepts = header(&request, ACCEPT_ENCODING);
    let key = header(&request, SEC_WEBSOCKET_KEY);
    let is_socket = header(&request, UPGRADE).eq_ignore_ascii_case("websocket") && !key.is_empty();
    let upgrade = is_socket.then(|| hyper::upgrade::on(&mut request));
    let head = RequestHead {
        method: request.method().to_string(),
        url: request.uri().path_and_query().map_or("/", |p| p.as_str()).to_owned(),
        headers: request
            .headers()
            .iter()
            .map(|(name, value)| (name.to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned()))
            .collect(),
    };
    let Ok(body) = Limited::new(request.into_body(), MAX_BODY).collect().await else {
        return Ok(plain(StatusCode::PAYLOAD_TOO_LARGE, "Request is too large"));
    };
    let Ok(head) = serde_json::to_vec(&head) else { return Ok(plain(StatusCode::BAD_REQUEST, "")) };
    let id = next_handle();
    let (send, answered) = oneshot::channel();
    state().waiting.insert(id, send);
    if !push(Event::Request { id, head, body: body.to_bytes() }) {
        state().waiting.remove(&id);
        return Ok(plain(StatusCode::SERVICE_UNAVAILABLE, ""));
    }
    let Ok((answer, data)) = answered.await else { return Ok(plain(StatusCode::INTERNAL_SERVER_ERROR, "")) };
    if !answer.upgrade {
        return Ok(build(answer, data, &accepts).await);
    }
    let Some(upgrade) = upgrade else { return Ok(plain(StatusCode::UPGRADE_REQUIRED, "")) };
    // Registered before the browser knows, so nothing sent to it early is lost.
    let (outbox, messages) = mpsc::unbounded_channel();
    state().sockets.insert(id, outbox);
    tokio::spawn(async move {
        if let Ok(upgraded) = upgrade.await {
            let socket = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
            serve_socket(id, socket, messages).await;
        }
        state().sockets.remove(&id);
        push(Event::Closed { id });
    });
    let mut out = plain(StatusCode::SWITCHING_PROTOCOLS, "");
    out.headers_mut().insert(CONNECTION, HeaderValue::from_static("upgrade"));
    out.headers_mut().insert(UPGRADE, HeaderValue::from_static("websocket"));
    if let Ok(accept) = HeaderValue::from_str(&derive_accept_key(key.as_bytes())) {
        out.headers_mut().insert("sec-websocket-accept", accept);
    }
    Ok(out)
}

type Socket = WebSocketStream<TokioIo<Upgraded>>;

/// Passes messages both ways until either side closes. A browser that stops answering pings is gone.
async fn serve_socket(id: u64, socket: Socket, mut outbox: mpsc::UnboundedReceiver<Message>) {
    let (mut sink, mut source): (SplitSink<Socket, Message>, SplitStream<Socket>) = socket.split();
    let mut pings = interval(PING);
    let mut heard = Instant::now();
    loop {
        tokio::select! {
            out = outbox.recv() => {
                let Some(message) = out else { break };
                let is_last = message.is_close();
                if sink.send(message).await.is_err() || is_last { break }
            }
            got = source.next() => {
                let Some(Ok(message)) = got else { break };
                heard = Instant::now();
                match message {
                    Message::Text(text) => if !push(Event::Message { id, text: text.to_string() }) { break },
                    Message::Binary(data) => {
                        let text = String::from_utf8_lossy(&data).into_owned();
                        if !push(Event::Message { id, text }) { break }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            _ = pings.tick() => {
                if heard.elapsed() > SILENCE || sink.send(Message::Ping(Bytes::new())).await.is_err() { break }
            }
        }
    }
    let _ = sink.close().await;
}

async fn accept(listener: TcpListener) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let _ = stream.set_nodelay(true);
        tokio::spawn(async move {
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(30))
                .serve_connection(TokioIo::new(stream), service_fn(handle))
                .with_upgrades()
                .await;
        });
    }
}

/// Ends the queue on the first signal, so Blood can finish. A second one, or ten seconds, ends the process.
async fn watch_signals() {
    let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
    tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
    state().events = None;
    tokio::select! { _ = term.recv() => {}, _ = int.recv() => {}, _ = tokio::time::sleep(Duration::from_secs(10)) => {} }
    std::process::exit(0);
}

async fn listen(address: String) -> Reply {
    let listener = TcpListener::bind(&address)
        .await
        .map_err(|e| Failure::new(ERR_NETWORK, format!("Cannot listen on {address}: {e}")))?;
    let port = listener.local_addr().map_err(|e| Failure::new(ERR_NETWORK, e.to_string()))?.port();
    let (send, queue) = mpsc::unbounded_channel();
    state().events = Some(send);
    *QUEUE.lock().await = Some(queue);
    tokio::spawn(accept(listener));
    tokio::spawn(watch_signals());
    Ok((port as u64).to_le_bytes().to_vec())
}

async fn next() -> Reply {
    let event = match QUEUE.lock().await.as_mut() {
        Some(queue) => queue.recv().await,
        None => None,
    };
    let (kind, id, head, body) = match event {
        None => (STOPPED, 0, Vec::new(), Bytes::new()),
        Some(Event::Request { id, head, body }) => (REQUEST, id, head, body),
        Some(Event::Message { id, text }) => (MESSAGE, id, Vec::new(), text.into()),
        Some(Event::Closed { id }) => (CLOSED, id, Vec::new(), Bytes::new()),
    };
    let mut out = vec![kind];
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(&body);
    Ok(out)
}

/// Job: listens on an address such as `127.0.0.1:7878` and answers with the port. One server per process.
///
/// # Safety
/// `address` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_server_start(address: *const u8, len: usize) -> u64 {
    let address = unsafe { slice(address, len) };
    reply(|| job::start(listen(utf8(address)?.to_owned())))
}

/// Job: waits for the next request, message or closed socket.
#[unsafe(no_mangle)]
pub extern "C" fn blob_server_next() -> u64 {
    reply(|| job::start(next()))
}

/// Answers a request with a JSON `Answer` and a body.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_server_answer(
    id: u64, head: *const u8, head_len: usize, body: *const u8, body_len: usize,
) -> u64 {
    let (head, body) = unsafe { (slice(head, head_len), slice(body, body_len)) };
    reply(|| {
        let answer: Answer = serde_json::from_slice(head).map_err(|e| Failure::new(ERR_INTERNAL, e.to_string()))?;
        if let Some(waiting) = state().waiting.remove(&id) {
            let _ = waiting.send((answer, body.to_vec()));
        }
        Ok(Vec::new())
    })
}

/// Sends text to a browser. A closed socket ignores it.
///
/// # Safety
/// `text` must be readable for its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_socket_send(id: u64, text: *const u8, len: usize) {
    let text = String::from_utf8_lossy(unsafe { slice(text, len) }).into_owned();
    if let Some(socket) = state().sockets.get(&id) {
        let _ = socket.send(Message::text(text));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn blob_socket_close(id: u64, code: u32) {
    if let Some(socket) = state().sockets.remove(&id) {
        let frame = CloseFrame { code: (code as u16).into(), reason: "".into() };
        let _ = socket.send(Message::Close(Some(frame)));
    }
}
