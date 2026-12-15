use crate::{
    cef_layer::{
        cancel_creation_on_ui, close_browser, create_tab_on_ui, post_ui, take_profile, take_tab,
        take_tabs_matching, PendingCdp, SharedState,
    },
    snapshot::render_ax_tree,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use browser_protocol::{
    valid_profile_name, Action, InputEvent, KeyAction, MouseAction, Page, Reply, Request,
    ServerFrame, TabInfo,
};
use cef::{ImplBrowser, ImplBrowserHost};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    sync::{
        atomic::{AtomicI32, Ordering},
        Mutex as StdMutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, oneshot, Mutex as AsyncMutex},
    time::sleep,
};

const UI_TIMEOUT: Duration = Duration::from_secs(10);
const CDP_TIMEOUT: Duration = Duration::from_secs(30);
const LOAD_TIMEOUT: Duration = Duration::from_secs(30);

static NEXT_CDP_ID: AtomicI32 = AtomicI32::new(1);
static CREATION_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn creation_lock() -> &'static AsyncMutex<()> {
    CREATION_LOCK.get_or_init(|| AsyncMutex::new(()))
}

pub async fn handle_request(shared: SharedState, request: Request) -> Result<Reply, String> {
    match request {
        Request::Open {
            profile,
            owner,
            url,
        } => open(shared, profile, owner, url).await,
        Request::Navigate { tab, url } => navigate(&shared, &tab, url, LOAD_TIMEOUT)
            .await
            .map(|page| Reply::Navigated { page }),
        Request::Snapshot { tab } => snapshot(shared, tab).await,
        Request::Act {
            tab,
            element,
            action,
        } => act(shared, tab, element, action).await,
        Request::Evaluate { tab, expression } => evaluate(&shared, &tab, &expression)
            .await
            .map(|value| Reply::Evaluated { value }),
        Request::Screenshot { tab, full_page } => screenshot(shared, tab, full_page).await,
        Request::Tabs { owner } => tabs(shared, owner).await,
        Request::Close { tab } => close(shared, tab).await,
        Request::CloseOwner { owner } => close_owner(shared, owner).await,
        Request::DeleteProfile { profile } => delete_profile(shared, profile).await,
        Request::StartStream {
            tab,
            max_width,
            max_height,
        } => start_stream(shared, tab, max_width, max_height).await,
        Request::StopStream { tab } => stop_stream(shared, tab).await,
        Request::Thumbnail { tab, max_width } => thumbnail(shared, tab, max_width).await,
        Request::Input { tab, event } => input(shared, tab, event).await,
        Request::ReleaseInput { tab } => release_input_request(shared, tab).await,
        Request::Resize { tab, width, height } => resize(shared, tab, width, height).await,
    }
}

async fn ui_call<T>(job: impl FnOnce() -> T + Send + 'static) -> Result<T, String>
where
    T: Send + 'static,
{
    let (sender, receiver) = oneshot::channel();
    post_ui(move || {
        let _ = sender.send(job());
    })?;
    let receiver = tokio::time::timeout(UI_TIMEOUT, receiver)
        .await
        .map_err(|_| "timed out waiting for the CEF UI thread".to_owned())?;
    receiver.map_err(|_| "CEF UI thread finished without answering".to_owned())
}

fn tab_missing(tab: &str) -> String {
    format!("unknown tab '{tab}'")
}

async fn cdp(
    shared: &SharedState,
    tab: &str,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let message_id = NEXT_CDP_ID.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = oneshot::channel();
    let tab_name = tab.to_owned();
    let method_name = method.to_owned();
    let shared_for_dispatch = shared.clone();

    ui_call(move || {
        let host = {
            let mut state = shared_for_dispatch.lock().expect("browser state poisoned");
            let Some(tab_state) = state.tabs.get(&tab_name) else {
                return Err(tab_missing(&tab_name));
            };
            let Some(host) = tab_state.browser.host() else {
                return Err(format!("tab '{tab_name}' has no browser host"));
            };
            state.pending_cdp.insert(
                message_id,
                PendingCdp {
                    tab: tab_name.clone(),
                    sender,
                },
            );
            host
        };

        let message = json!({
            "id": message_id,
            "method": method_name,
            "params": params,
        })
        .to_string();
        if host.send_dev_tools_message(Some(message.as_bytes())) == 0 {
            let pending = shared_for_dispatch
                .lock()
                .expect("browser state poisoned")
                .pending_cdp
                .remove(&message_id);
            drop(pending);
            Err("failed to submit CDP message".to_owned())
        } else {
            Ok(())
        }
    })
    .await??;

    match tokio::time::timeout(CDP_TIMEOUT, receiver).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(_)) => Err(format!("CDP {method} finished without a reply")),
        Err(_) => {
            let shared_for_cleanup = shared.clone();
            let _ = post_ui(move || {
                shared_for_cleanup
                    .lock()
                    .expect("browser state poisoned")
                    .pending_cdp
                    .remove(&message_id);
            });
            Err(format!("CDP {method} timed out"))
        }
    }
}

async fn load_position(shared: &SharedState, tab: &str) -> Result<(i32, u64), String> {
    let tab = tab.to_owned();
    let shared_for_call = shared.clone();
    ui_call(move || {
        let state = shared_for_call.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get(&tab) else {
            return Err(tab_missing(&tab));
        };
        Ok((tab_state.browser_id, state.load_seq))
    })
    .await?
}

async fn prepare_navigation(shared: &SharedState, tab: &str) -> Result<(i32, u64), String> {
    let tab = tab.to_owned();
    let shared_for_call = shared.clone();
    ui_call(move || {
        let mut state = shared_for_call.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(&tab) else {
            return Err(tab_missing(&tab));
        };
        tab_state.refs.clear();
        Ok((tab_state.browser_id, state.load_seq))
    })
    .await?
}

async fn wait_for_load(
    shared: &SharedState,
    browser_id: i32,
    since: u64,
    timeout: Duration,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let shared_for_call = shared.clone();
        let status = ui_call(move || {
            let state = shared_for_call.lock().expect("browser state poisoned");
            let Some(tab_state) = state.tabs.values().find(|tab| tab.browser_id == browser_id)
            else {
                return Err("tab closed while waiting for the page load".to_owned());
            };
            let load_error = state
                .load_errors
                .get(&browser_id)
                .filter(|(sequence, _)| *sequence > since)
                .map(|(_, error)| error.clone());
            let end_sequence = state.load_ends.get(&browser_id).copied().unwrap_or(0);
            Ok((
                end_sequence,
                tab_state.browser.is_loading() != 0,
                load_error,
            ))
        })
        .await??;

        let (end_sequence, is_loading, load_error) = status;
        if let Some(error) = load_error {
            return Err(error);
        }
        if end_sequence > since && !is_loading {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("timed out waiting for the page load".to_owned());
        }
        sleep(Duration::from_millis(100)).await;
    }
}

fn exception_message(details: &Value) -> String {
    details
        .get("exception")
        .and_then(|exception| exception.get("description"))
        .and_then(Value::as_str)
        .or_else(|| details.get("text").and_then(Value::as_str))
        .unwrap_or("unknown JavaScript exception")
        .to_owned()
}

fn evaluation_value(response: Value) -> Result<Value, String> {
    if let Some(details) = response.get("exceptionDetails") {
        return Err(format!(
            "JavaScript exception: {}",
            exception_message(details)
        ));
    }
    let Some(remote) = response.get("result") else {
        return Err("Runtime evaluation returned no result".to_owned());
    };
    if let Some(value) = remote.get("value") {
        return Ok(value.clone());
    }
    if let Some(description) = remote.get("description").and_then(Value::as_str) {
        return Ok(Value::String(description.to_owned()));
    }
    Ok(Value::Null)
}

async fn evaluate(shared: &SharedState, tab: &str, expression: &str) -> Result<Value, String> {
    let response = cdp(
        shared,
        tab,
        "Runtime.evaluate",
        json!({
            "expression": expression,
            "awaitPromise": true,
            "returnByValue": true,
        }),
    )
    .await?;
    evaluation_value(response)
}

async fn refresh_page(shared: &SharedState, tab: &str) -> Result<Page, String> {
    let value = evaluate(
        shared,
        tab,
        "({url: window.location.href, title: document.title})",
    )
    .await?;
    let page = Page {
        url: value
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        title: value
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
    };
    let tab_name = tab.to_owned();
    let page_for_state = page.clone();
    let shared_for_call = shared.clone();
    ui_call(move || {
        shared_for_call
            .lock()
            .expect("browser state poisoned")
            .note_page(&tab_name, page_for_state);
    })
    .await?;
    Ok(page)
}

async fn navigate(
    shared: &SharedState,
    tab: &str,
    url: String,
    timeout: Duration,
) -> Result<Page, String> {
    let (browser_id, since) = prepare_navigation(shared, tab).await?;
    let result = cdp(shared, tab, "Page.navigate", json!({ "url": url })).await?;
    if let Some(error) = result.get("errorText").and_then(Value::as_str) {
        return Err(format!("navigation failed: {error}"));
    }
    wait_for_load(shared, browser_id, since, timeout).await?;
    refresh_page(shared, tab).await
}

const STREAM_QUALITY: u32 = 70;
const STREAM_MOTION_QUALITY: u32 = 50;
const STREAM_IDLE_STILL_AFTER: Duration = Duration::from_millis(500);
const STREAM_SETTLE_AFTER: Duration = Duration::from_millis(200);
const STREAM_MOTION_WINDOW: Duration = Duration::from_millis(500);
const STREAM_MOTION_FRAMES: usize = 4;

static STREAM_LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();

fn stream_lock() -> &'static AsyncMutex<()> {
    STREAM_LOCK.get_or_init(|| AsyncMutex::new(()))
}

fn tab_viewport(shared: &SharedState, tab: &str) -> Result<(u32, u32), String> {
    let state = shared.lock().expect("browser state poisoned");
    state
        .tabs
        .get(tab)
        .map(|tab| tab.viewport)
        .ok_or_else(|| tab_missing(tab))
}

fn decode_jpeg_result(result: Value, method: &str) -> Result<Vec<u8>, String> {
    let data = result
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{method} returned no data"))?;
    STANDARD
        .decode(data)
        .map_err(|error| format!("{method} returned invalid base64: {error}"))
}

async fn restart_stream(shared: &SharedState, tab: &str, scale: f64) -> Result<(), String> {
    let _permit = stream_lock().lock().await;
    let (max_width, max_height) = {
        let state = shared.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get(tab) else {
            return Err(tab_missing(tab));
        };
        if !tab_state.stream.active {
            return Err("stream is stopped".to_owned());
        }
        (tab_state.stream.max_width, tab_state.stream.max_height)
    };

    let _ = cdp(shared, tab, "Page.stopScreencast", json!({})).await;
    cdp(
        shared,
        tab,
        "Page.startScreencast",
        json!({
            "format": "jpeg",
            "quality": if scale < 1.0 { STREAM_MOTION_QUALITY } else { STREAM_QUALITY },
            "maxWidth": ((max_width as f64) * scale).round().max(1.0) as u32,
            "maxHeight": ((max_height as f64) * scale).round().max(1.0) as u32,
        }),
    )
    .await?;
    let mut state = shared.lock().expect("browser state poisoned");
    if let Some(tab_state) = state.tabs.get_mut(tab) {
        tab_state.stream.scale = scale;
    }
    Ok(())
}

async fn send_still_frame(shared: &SharedState, tab: &str) {
    let Ok((width, height)) = tab_viewport(shared, tab) else {
        return;
    };
    let result = cdp(
        shared,
        tab,
        "Page.captureScreenshot",
        json!({ "format": "jpeg", "quality": STREAM_QUALITY }),
    )
    .await;
    let jpeg = result.and_then(|result| decode_jpeg_result(result, "Page.captureScreenshot"));
    let Ok(jpeg) = jpeg else {
        return;
    };

    let outgoing = {
        let mut state = shared.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(tab) else {
            return;
        };
        if !tab_state.stream.active {
            return;
        }
        tab_state.stream.next_frame += 1;
        let frame = tab_state.stream.next_frame;
        state.client.as_ref().map(|client| {
            (
                client.sender.clone(),
                ServerFrame::Frame {
                    tab: tab.to_owned(),
                    frame,
                    jpeg,
                    width,
                    height,
                },
            )
        })
    };
    if let Some((sender, frame)) = outgoing {
        let _ = sender.try_send(frame);
    }
}

async fn settle_stream(shared: SharedState, tab: String, activity_seq: u64) {
    sleep(STREAM_SETTLE_AFTER).await;
    let should_settle = {
        let mut state = shared.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(&tab) else {
            return;
        };
        tab_state.stream.active
            && tab_state.stream.motion
            && tab_state.stream.activity_seq == activity_seq
    };
    if !should_settle {
        return;
    }
    {
        let mut state = shared.lock().expect("browser state poisoned");
        if let Some(tab_state) = state.tabs.get_mut(&tab) {
            tab_state.stream.motion = false;
            tab_state.stream.recent_frames.clear();
        }
    }
    let _ = restart_stream(&shared, &tab, 1.0).await;
    send_still_frame(&shared, &tab).await;
}

async fn ack_screencast_session(shared: SharedState, tab: String, session_id: u64) {
    let _ = cdp(
        &shared,
        &tab,
        "Page.screencastFrameAck",
        json!({ "sessionId": session_id }),
    )
    .await;
}

/// Handles Chromium's screencast event on the CEF UI thread. The Chromium ack
/// is deliberately withheld until serve acknowledges the matching wire frame.
pub(crate) fn screencast_frame_event(shared: &SharedState, browser_id: i32, params: Option<&[u8]>) {
    let Some(params) = params else {
        return;
    };
    let Ok(params) = serde_json::from_slice::<Value>(params) else {
        return;
    };
    let Some(data) = params.get("data").and_then(Value::as_str) else {
        return;
    };
    let Some(session_id) = params.get("sessionId").and_then(Value::as_u64) else {
        return;
    };
    let Ok(jpeg) = STANDARD.decode(data) else {
        return;
    };
    let metadata = params.get("metadata");
    let metadata_width = metadata
        .and_then(|metadata| metadata.get("deviceWidth"))
        .and_then(Value::as_f64)
        .filter(|width| *width > 0.0)
        .map(|width| width.round() as u32);
    let metadata_height = metadata
        .and_then(|metadata| metadata.get("deviceHeight"))
        .and_then(Value::as_f64)
        .filter(|height| *height > 0.0)
        .map(|height| height.round() as u32);

    let now = Instant::now();
    let mut restart_motion = false;
    let outcome = {
        let mut state = shared.lock().expect("browser state poisoned");
        let tab_id = state
            .tabs
            .iter()
            .find_map(|(id, tab)| (tab.browser_id == browser_id).then_some(id.clone()));
        let Some(tab_id) = tab_id else {
            return;
        };
        let Some(tab_state) = state.tabs.get_mut(&tab_id) else {
            return;
        };
        if !tab_state.stream.active {
            return;
        }

        while tab_state
            .stream
            .recent_frames
            .front()
            .is_some_and(|arrived| now.duration_since(*arrived) > STREAM_MOTION_WINDOW)
        {
            tab_state.stream.recent_frames.pop_front();
        }
        tab_state.stream.recent_frames.push_back(now);
        if !tab_state.stream.motion && tab_state.stream.recent_frames.len() >= STREAM_MOTION_FRAMES
        {
            tab_state.stream.motion = true;
            tab_state.stream.scale = 0.5;
            restart_motion = true;
        }

        tab_state.stream.next_frame += 1;
        tab_state.stream.activity_seq += 1;
        let frame = tab_state.stream.next_frame;
        let activity_seq = tab_state.stream.activity_seq;
        tab_state.stream.pending_acks.insert(frame, session_id);
        let width = metadata_width.unwrap_or(tab_state.viewport.0);
        let height = metadata_height.unwrap_or(tab_state.viewport.1);
        state.client.as_ref().map(|client| {
            (
                client.sender.clone(),
                ServerFrame::Frame {
                    tab: tab_id.clone(),
                    frame,
                    jpeg,
                    width,
                    height,
                },
                frame,
                activity_seq,
                tab_id,
                state.runtime.clone(),
            )
        })
    };

    let Some((sender, server_frame, frame, activity_seq, tab, runtime)) = outcome else {
        return;
    };
    if let Err(error) = sender.try_send(server_frame) {
        if matches!(error, mpsc::error::TrySendError::Full(_))
            || matches!(error, mpsc::error::TrySendError::Closed(_))
        {
            let shared_for_ack = shared.clone();
            let tab_for_ack = tab.clone();
            if let Some(runtime) = &runtime {
                runtime.spawn(async move {
                    let session = {
                        let mut state = shared_for_ack.lock().expect("browser state poisoned");
                        state
                            .tabs
                            .get_mut(&tab_for_ack)
                            .and_then(|tab| tab.stream.pending_acks.remove(&frame))
                    };
                    if let Some(session) = session {
                        ack_screencast_session(shared_for_ack, tab_for_ack, session).await;
                    }
                });
            }
        }
        return;
    }

    if let Some(runtime) = runtime {
        if restart_motion {
            let shared_for_restart = shared.clone();
            let tab_for_restart = tab.clone();
            runtime.spawn(async move {
                let _ = restart_stream(&shared_for_restart, &tab_for_restart, 0.5).await;
            });
        }
        runtime.spawn(settle_stream(shared.clone(), tab, activity_seq));
    }
}

pub async fn ack_frame(shared: SharedState, tab: String, frame: u64) {
    let session = {
        let mut state = shared.lock().expect("browser state poisoned");
        state
            .tabs
            .get_mut(&tab)
            .and_then(|tab| tab.stream.pending_acks.remove(&frame))
    };
    if let Some(session) = session {
        ack_screencast_session(shared, tab, session).await;
    }
}

async fn start_stream(
    shared: SharedState,
    tab: String,
    max_width: u32,
    max_height: u32,
) -> Result<Reply, String> {
    let max_width = max_width.clamp(1, 3840);
    let max_height = max_height.clamp(1, 2160);
    let first_frame = {
        let mut state = shared.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(&tab) else {
            return Err(tab_missing(&tab));
        };
        tab_state.stream.active = true;
        tab_state.stream.max_width = max_width;
        tab_state.stream.max_height = max_height;
        tab_state.stream.motion = false;
        tab_state.stream.scale = 1.0;
        tab_state.stream.recent_frames.clear();
        tab_state.stream.pending_acks.clear();
        tab_state.stream.activity_seq += 1;
        tab_state.stream.next_frame
    };

    if let Err(error) = restart_stream(&shared, &tab, 1.0).await {
        let mut state = shared.lock().expect("browser state poisoned");
        if let Some(tab_state) = state.tabs.get_mut(&tab) {
            tab_state.stream.active = false;
            tab_state.stream.pending_acks.clear();
        }
        return Err(format!("cannot start screencast: {error}"));
    }

    let shared_for_idle = shared.clone();
    let tab_for_idle = tab.clone();
    tokio::spawn(async move {
        sleep(STREAM_IDLE_STILL_AFTER).await;
        let idle = {
            let state = shared_for_idle.lock().expect("browser state poisoned");
            state
                .tabs
                .get(&tab_for_idle)
                .is_some_and(|tab| tab.stream.active && tab.stream.next_frame == first_frame)
        };
        if idle {
            send_still_frame(&shared_for_idle, &tab_for_idle).await;
        }
    });
    Ok(Reply::Done)
}

async fn stop_stream(shared: SharedState, tab: String) -> Result<Reply, String> {
    let _permit = stream_lock().lock().await;
    let known = {
        let mut state = shared.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(&tab) else {
            return Err(tab_missing(&tab));
        };
        tab_state.stream.active = false;
        tab_state.stream.motion = false;
        tab_state.stream.pending_acks.clear();
        tab_state.stream.recent_frames.clear();
        tab_state.stream.activity_seq += 1;
        true
    };
    if known {
        let _ = cdp(&shared, &tab, "Page.stopScreencast", json!({})).await;
    }
    Ok(Reply::Done)
}

/// Stops every screencast when the sole protocol client disconnects.
pub async fn stop_all_streams(shared: SharedState) {
    let _permit = stream_lock().lock().await;
    let tabs = {
        let mut state = shared.lock().expect("browser state poisoned");
        let mut tabs = Vec::new();
        for (id, tab) in &mut state.tabs {
            if tab.stream.active {
                tab.stream.active = false;
                tab.stream.motion = false;
                tab.stream.pending_acks.clear();
                tab.stream.activity_seq += 1;
                tabs.push(id.clone());
            }
        }
        tabs
    };
    for tab in tabs {
        let _ = cdp(&shared, &tab, "Page.stopScreencast", json!({})).await;
    }
}

async fn thumbnail(shared: SharedState, tab: String, max_width: u32) -> Result<Reply, String> {
    let max_width = max_width.clamp(1, 3840);
    let (width, height) = tab_viewport(&shared, &tab)?;
    let scale = (max_width as f64 / width as f64).min(1.0);
    let result = cdp(
        &shared,
        &tab,
        "Page.captureScreenshot",
        json!({
            "format": "jpeg",
            "quality": 60,
            "clip": {
                "x": 0,
                "y": 0,
                "width": width,
                "height": height,
                "scale": scale,
            },
        }),
    )
    .await?;
    let jpeg = decode_jpeg_result(result, "Page.captureScreenshot")?;
    Ok(Reply::Thumbnail { jpeg })
}

async fn resize(
    shared: SharedState,
    tab: String,
    width: u32,
    height: u32,
) -> Result<Reply, String> {
    let width = width.clamp(1, 3840);
    let height = height.clamp(1, 2160);
    ui_call(move || {
        let host = {
            let mut state = shared.lock().expect("browser state poisoned");
            let Some(tab_state) = state.tabs.get_mut(&tab) else {
                return Err(tab_missing(&tab));
            };
            tab_state.viewport = (width, height);
            tab_state.browser.host()
        };
        if let Some(host) = host {
            host.was_resized();
            Ok(())
        } else {
            Err(format!("tab '{tab}' has no browser host"))
        }
    })
    .await??;
    Ok(Reply::Done)
}

#[derive(Clone)]
struct HeldButton {
    x: f64,
    y: f64,
    modifiers: u32,
}

#[derive(Clone)]
struct HeldKey {
    key: String,
    code: String,
    key_code: u32,
    modifiers: u32,
}

#[derive(Default)]
struct HeldInput {
    buttons: HashMap<String, HeldButton>,
    keys: HashMap<String, HeldKey>,
}

enum InputCommand {
    Event(InputEvent),
    Release,
}

struct InputJob {
    command: InputCommand,
    reply: oneshot::Sender<Result<(), String>>,
}

static INPUT_SENDERS: OnceLock<StdMutex<HashMap<String, mpsc::Sender<InputJob>>>> = OnceLock::new();

fn input_senders() -> &'static StdMutex<HashMap<String, mpsc::Sender<InputJob>>> {
    INPUT_SENDERS.get_or_init(|| StdMutex::new(HashMap::new()))
}

pub(crate) fn remove_input_queue(tab: &str) {
    input_senders()
        .lock()
        .expect("input queue state poisoned")
        .remove(tab);
}

fn tab_exists(shared: &SharedState, tab: &str) -> bool {
    shared
        .lock()
        .expect("browser state poisoned")
        .tabs
        .contains_key(tab)
}

async fn input_sender(shared: &SharedState, tab: &str) -> Result<mpsc::Sender<InputJob>, String> {
    if !tab_exists(shared, tab) {
        return Err(tab_missing(tab));
    }
    let mut senders = input_senders().lock().expect("input queue state poisoned");
    if let Some(sender) = senders.get(tab) {
        if !sender.is_closed() {
            return Ok(sender.clone());
        }
    }
    let (sender, receiver) = mpsc::channel(128);
    tokio::spawn(input_worker(shared.clone(), tab.to_owned(), receiver));
    senders.insert(tab.to_owned(), sender.clone());
    Ok(sender)
}

async fn enqueue_input(
    shared: SharedState,
    tab: String,
    command: InputCommand,
) -> Result<oneshot::Receiver<Result<(), String>>, String> {
    let sender = input_sender(&shared, &tab).await?;
    let (reply, outcome) = oneshot::channel();
    sender
        .send(InputJob { command, reply })
        .await
        .map_err(|_| "input queue closed".to_owned())?;
    Ok(outcome)
}

/// Queues mouse, key, or text input in the order the socket read it. The
/// caller receives a channel that resolves after the input reaches Chromium.
pub async fn queue_input_event(
    shared: SharedState,
    tab: String,
    event: InputEvent,
) -> Result<oneshot::Receiver<Result<(), String>>, String> {
    enqueue_input(shared, tab, InputCommand::Event(event)).await
}

/// Queues input release behind prior input for the same tab.
pub async fn queue_input_release(
    shared: SharedState,
    tab: String,
) -> Result<oneshot::Receiver<Result<(), String>>, String> {
    enqueue_input(shared, tab, InputCommand::Release).await
}

async fn input(shared: SharedState, tab: String, event: InputEvent) -> Result<Reply, String> {
    let outcome = queue_input_event(shared, tab, event).await?;
    outcome
        .await
        .map_err(|_| "input worker finished without answering".to_owned())??;
    Ok(Reply::Done)
}

async fn release_input_request(shared: SharedState, tab: String) -> Result<Reply, String> {
    let outcome = queue_input_release(shared, tab).await?;
    outcome
        .await
        .map_err(|_| "input worker finished without answering".to_owned())??;
    Ok(Reply::Done)
}

fn button_bit(button: &str) -> Result<i32, String> {
    match button {
        "none" => Ok(0),
        "left" => Ok(1),
        "right" => Ok(2),
        "middle" => Ok(4),
        _ => Err(format!("unknown mouse button '{button}'")),
    }
}

fn held_button_mask(held: &HeldInput) -> i32 {
    held.buttons
        .keys()
        .map(|button| button_bit(button).unwrap_or(0))
        .sum()
}

async fn send_mouse(
    shared: &SharedState,
    tab: &str,
    kind: &str,
    x: f64,
    y: f64,
    button: &str,
    buttons: i32,
    click_count: u32,
    modifiers: u32,
) -> Result<(), String> {
    cdp(
        shared,
        tab,
        "Input.dispatchMouseEvent",
        json!({
            "type": kind,
            "x": x,
            "y": y,
            "button": button,
            "buttons": buttons,
            "clickCount": click_count,
            "modifiers": modifiers,
        }),
    )
    .await?;
    Ok(())
}

async fn send_key_event(
    shared: &SharedState,
    tab: &str,
    action: KeyAction,
    key: &str,
    code: &str,
    key_code: u32,
    text: Option<&str>,
    modifiers: u32,
) -> Result<(), String> {
    let fallback_code = if key.chars().count() == 1 {
        key.chars()
            .next()
            .expect("single-character key")
            .to_ascii_uppercase() as u32
    } else {
        0
    };
    let windows_code = if key_code == 0 {
        fallback_code
    } else {
        key_code
    };
    let kind = match action {
        KeyAction::Down if text.is_some_and(|text| !text.is_empty()) => "keyDown",
        KeyAction::Down => "rawKeyDown",
        KeyAction::Up => "keyUp",
    };
    let mut params = json!({
        "type": kind,
        "key": key,
        "code": code,
        "windowsVirtualKeyCode": windows_code,
        "modifiers": modifiers,
    });
    if action == KeyAction::Down {
        if let Some(text) = text.filter(|text| !text.is_empty()) {
            params["text"] = json!(text);
            params["unmodifiedText"] = json!(text);
        }
    }
    cdp(shared, tab, "Input.dispatchKeyEvent", params).await?;
    Ok(())
}

async fn dispatch_input_event(
    shared: &SharedState,
    tab: &str,
    held: &mut HeldInput,
    event: InputEvent,
) -> Result<(), String> {
    match event {
        InputEvent::Mouse {
            action,
            x,
            y,
            button,
            click_count,
            modifiers,
        } => {
            button_bit(&button)?;
            match action {
                MouseAction::Down => {
                    if button != "none" {
                        held.buttons
                            .insert(button.clone(), HeldButton { x, y, modifiers });
                    }
                    send_mouse(
                        shared,
                        tab,
                        "mousePressed",
                        x,
                        y,
                        &button,
                        held_button_mask(held),
                        click_count,
                        modifiers,
                    )
                    .await
                }
                MouseAction::Up => {
                    if button != "none" {
                        held.buttons.remove(&button);
                    }
                    send_mouse(
                        shared,
                        tab,
                        "mouseReleased",
                        x,
                        y,
                        &button,
                        held_button_mask(held),
                        click_count,
                        modifiers,
                    )
                    .await
                }
                MouseAction::Move => {
                    for held_button in held.buttons.values_mut() {
                        held_button.x = x;
                        held_button.y = y;
                        held_button.modifiers = modifiers;
                    }
                    send_mouse(
                        shared,
                        tab,
                        "mouseMoved",
                        x,
                        y,
                        &button,
                        held_button_mask(held),
                        0,
                        modifiers,
                    )
                    .await
                }
            }
        }
        InputEvent::Wheel {
            x,
            y,
            delta_x,
            delta_y,
            modifiers,
        } => {
            cdp(
                shared,
                tab,
                "Input.dispatchMouseEvent",
                json!({
                    "type": "mouseWheel",
                    "x": x,
                    "y": y,
                    "deltaX": delta_x,
                    "deltaY": delta_y,
                    "modifiers": modifiers,
                }),
            )
            .await?;
            Ok(())
        }
        InputEvent::Key {
            action,
            key,
            code,
            key_code,
            text,
            modifiers,
        } => {
            send_key_event(
                shared,
                tab,
                action,
                &key,
                &code,
                key_code,
                text.as_deref(),
                modifiers,
            )
            .await?;
            let pressed_id = if code.is_empty() {
                key.clone()
            } else {
                code.clone()
            };
            match action {
                KeyAction::Down => {
                    held.keys.insert(
                        pressed_id,
                        HeldKey {
                            key,
                            code,
                            key_code,
                            modifiers,
                        },
                    );
                }
                KeyAction::Up => {
                    held.keys.remove(&pressed_id);
                }
            }
            Ok(())
        }
        InputEvent::Text { text } => {
            let text = text.chars().take(10_000).collect::<String>();
            if text.is_empty() {
                return Ok(());
            }
            cdp(shared, tab, "Input.insertText", json!({ "text": text })).await?;
            Ok(())
        }
    }
}

async fn release_held_input(
    shared: &SharedState,
    tab: &str,
    held: &mut HeldInput,
) -> Result<(), String> {
    let mut first_error = None;
    let buttons = held
        .buttons
        .drain()
        .map(|(button, state)| (button, state))
        .collect::<Vec<_>>();
    for (button, state) in buttons {
        let result = send_mouse(
            shared,
            tab,
            "mouseReleased",
            state.x,
            state.y,
            &button,
            0,
            1,
            state.modifiers,
        )
        .await;
        if let Err(error) = result {
            first_error.get_or_insert(error);
        }
    }
    let keys = held
        .keys
        .drain()
        .map(|(_, state)| state)
        .collect::<Vec<_>>();
    for state in keys {
        let result = send_key_event(
            shared,
            tab,
            KeyAction::Up,
            &state.key,
            &state.code,
            state.key_code,
            None,
            state.modifiers,
        )
        .await;
        if let Err(error) = result {
            first_error.get_or_insert(error);
        }
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

fn wheel_direction(delta: f64) -> i32 {
    if delta > 0.0 {
        1
    } else if delta < 0.0 {
        -1
    } else {
        0
    }
}

fn merge_input_events(current: &InputEvent, next: &InputEvent) -> Option<InputEvent> {
    match (current, next) {
        (
            InputEvent::Mouse {
                action: MouseAction::Move,
                button,
                modifiers,
                ..
            },
            InputEvent::Mouse {
                action: MouseAction::Move,
                button: next_button,
                modifiers: next_modifiers,
                x,
                y,
                click_count,
                ..
            },
        ) if button == next_button && modifiers == next_modifiers => Some(InputEvent::Mouse {
            action: MouseAction::Move,
            x: *x,
            y: *y,
            button: next_button.clone(),
            click_count: *click_count,
            modifiers: *next_modifiers,
        }),
        (
            InputEvent::Wheel {
                x,
                y,
                delta_x,
                delta_y,
                modifiers,
            },
            InputEvent::Wheel {
                x: next_x,
                y: next_y,
                delta_x: next_delta_x,
                delta_y: next_delta_y,
                modifiers: next_modifiers,
            },
        ) if x == next_x
            && y == next_y
            && modifiers == next_modifiers
            && wheel_direction(*delta_x) == wheel_direction(*next_delta_x)
            && wheel_direction(*delta_y) == wheel_direction(*next_delta_y) =>
        {
            Some(InputEvent::Wheel {
                x: *next_x,
                y: *next_y,
                delta_x: delta_x + next_delta_x,
                delta_y: delta_y + next_delta_y,
                modifiers: *next_modifiers,
            })
        }
        _ => None,
    }
}

async fn dispatch_input_command(
    shared: &SharedState,
    tab: &str,
    held: &mut HeldInput,
    command: InputCommand,
) -> Result<(), String> {
    match command {
        InputCommand::Event(event) => dispatch_input_event(shared, tab, held, event).await,
        InputCommand::Release => release_held_input(shared, tab, held).await,
    }
}

async fn input_worker(shared: SharedState, tab: String, mut receiver: mpsc::Receiver<InputJob>) {
    let mut held = HeldInput::default();
    while let Some(first) = receiver.recv().await {
        let mut batch = VecDeque::from([first]);
        while batch.len() < 64 {
            match receiver.try_recv() {
                Ok(job) => batch.push_back(job),
                Err(_) => break,
            }
        }

        while let Some(job) = batch.pop_front() {
            let InputJob { command, reply } = job;
            let InputCommand::Event(event) = command else {
                let result = dispatch_input_command(&shared, &tab, &mut held, command).await;
                let _ = reply.send(result);
                continue;
            };

            let mut merged = event;
            let mut replies = vec![reply];
            while let Some(next) = batch.front() {
                let InputCommand::Event(next_event) = &next.command else {
                    break;
                };
                let Some(next_merged) = merge_input_events(&merged, next_event) else {
                    break;
                };
                merged = next_merged;
                let next = batch.pop_front().expect("front job exists");
                replies.push(next.reply);
            }
            let result = dispatch_input_event(&shared, &tab, &mut held, merged).await;
            for reply in replies {
                let _ = reply.send(result.clone());
            }
        }
    }
}

async fn open(
    shared: SharedState,
    profile: String,
    owner: String,
    url: Option<String>,
) -> Result<Reply, String> {
    if !valid_profile_name(&profile) {
        return Err(format!("invalid profile name '{profile}'"));
    }
    // Browser creation is correlated through CEF's creation callback order;
    // serialize it so concurrent Open requests cannot exchange identities.
    let _creation_permit = creation_lock().lock().await;
    let shared_for_create = shared.clone();
    let profile_for_create = profile.clone();
    let owner_for_create = owner.clone();
    let (tab, creation) = ui_call(move || {
        create_tab_on_ui(&shared_for_create, &profile_for_create, &owner_for_create)
    })
    .await??;

    let created = match tokio::time::timeout(Duration::from_secs(30), creation).await {
        Ok(Ok(created)) => created,
        Ok(Err(_)) => Err("CEF browser creation ended without a reply".to_owned()),
        Err(_) => {
            let shared_for_cancel = shared.clone();
            let tab_for_cancel = tab.clone();
            let cancelled =
                ui_call(move || cancel_creation_on_ui(&shared_for_cancel, &tab_for_cancel))
                    .await
                    .unwrap_or(false);
            if !cancelled {
                let _ = close(shared.clone(), tab.clone()).await;
            }
            Err("timed out waiting for browser creation".to_owned())
        }
    };
    if let Err(error) = created {
        return Err(error);
    }
    drop(_creation_permit);

    let result = match url {
        Some(url) => navigate(&shared, &tab, url, LOAD_TIMEOUT).await,
        None => refresh_page(&shared, &tab).await,
    };
    match result {
        Ok(page) => Ok(Reply::Opened { tab, page }),
        Err(error) => {
            let _ = close(shared.clone(), tab).await;
            Err(error)
        }
    }
}

async fn snapshot(shared: SharedState, tab: String) -> Result<Reply, String> {
    let page = refresh_page(&shared, &tab).await?;
    let result = cdp(&shared, &tab, "Accessibility.getFullAXTree", json!({})).await?;
    let (tree, refs) = render_ax_tree(&result)?;
    let tab_name = tab.clone();
    let shared_for_call = shared.clone();
    ui_call(move || {
        let mut state = shared_for_call.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get_mut(&tab_name) else {
            return Err(tab_missing(&tab_name));
        };
        tab_state.refs = refs;
        Ok(())
    })
    .await??;
    Ok(Reply::Snapshot { page, tree })
}

async fn resolve_ref(shared: &SharedState, tab: &str, reference: &str) -> Result<i64, String> {
    let tab = tab.to_owned();
    let reference = reference.to_owned();
    let shared_for_call = shared.clone();
    ui_call(move || {
        let state = shared_for_call.lock().expect("browser state poisoned");
        let Some(tab_state) = state.tabs.get(&tab) else {
            return Err(tab_missing(&tab));
        };
        tab_state
            .refs
            .get(&reference)
            .copied()
            .ok_or_else(|| format!("unknown ref '{reference}'; take a new snapshot"))
    })
    .await?
}

async fn scroll_and_center(
    shared: &SharedState,
    tab: &str,
    backend_node: i64,
    reference: &str,
) -> Result<(f64, f64), String> {
    cdp(
        shared,
        tab,
        "DOM.scrollIntoViewIfNeeded",
        json!({ "backendNodeId": backend_node }),
    )
    .await
    .map_err(|error| format!("cannot use ref '{reference}'; take a new snapshot ({error})"))?;
    let model = cdp(
        shared,
        tab,
        "DOM.getBoxModel",
        json!({ "backendNodeId": backend_node }),
    )
    .await
    .map_err(|error| format!("cannot use ref '{reference}'; take a new snapshot ({error})"))?;
    let content = model
        .get("model")
        .and_then(|model| model.get("content"))
        .and_then(Value::as_array)
        .ok_or_else(|| format!("element '{reference}' has no layout box"))?;
    if content.len() < 8 {
        return Err(format!("element '{reference}' has no layout box"));
    }
    let numbers = content
        .iter()
        .take(8)
        .map(Value::as_f64)
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| format!("element '{reference}' has an invalid layout box"))?;
    let x = (numbers[0] + numbers[2] + numbers[4] + numbers[6]) / 4.0;
    let y = (numbers[1] + numbers[3] + numbers[5] + numbers[7]) / 4.0;
    Ok((x, y))
}

async fn mouse_event(
    shared: &SharedState,
    tab: &str,
    kind: &str,
    x: f64,
    y: f64,
    button: &str,
    buttons: i32,
    click_count: i32,
) -> Result<(), String> {
    cdp(
        shared,
        tab,
        "Input.dispatchMouseEvent",
        json!({
            "type": kind,
            "x": x,
            "y": y,
            "button": button,
            "buttons": buttons,
            "clickCount": click_count,
        }),
    )
    .await?;
    Ok(())
}

struct KeyDef {
    key: String,
    code: String,
    windows_code: i32,
    text: Option<String>,
}

fn key_def(key: &str) -> Option<KeyDef> {
    let simple = |key: &str, code: &str, windows_code: i32, text: Option<&str>| KeyDef {
        key: key.to_owned(),
        code: code.to_owned(),
        windows_code,
        text: text.map(str::to_owned),
    };
    Some(match key {
        "Enter" => simple("Enter", "Enter", 13, Some("\r")),
        "Tab" => simple("Tab", "Tab", 9, None),
        "Escape" | "Esc" => simple("Escape", "Escape", 27, None),
        "Backspace" => simple("Backspace", "Backspace", 8, None),
        "Delete" => simple("Delete", "Delete", 46, None),
        "ArrowDown" => simple("ArrowDown", "ArrowDown", 40, None),
        "ArrowLeft" => simple("ArrowLeft", "ArrowLeft", 37, None),
        "ArrowRight" => simple("ArrowRight", "ArrowRight", 39, None),
        "ArrowUp" => simple("ArrowUp", "ArrowUp", 38, None),
        "Home" => simple("Home", "Home", 36, None),
        "End" => simple("End", "End", 35, None),
        "PageDown" => simple("PageDown", "PageDown", 34, None),
        "PageUp" => simple("PageUp", "PageUp", 33, None),
        "Space" | " " => simple(" ", "Space", 32, Some(" ")),
        _ if key.chars().count() == 1 => {
            let character = key.chars().next().expect("single-character key");
            if !character.is_ascii_alphanumeric() {
                return None;
            }
            let upper = character.to_ascii_uppercase();
            let code = if character.is_ascii_digit() {
                format!("Digit{upper}")
            } else {
                format!("Key{upper}")
            };
            KeyDef {
                key: character.to_string(),
                code,
                windows_code: upper as i32,
                text: Some(character.to_string()),
            }
        }
        _ => return None,
    })
}

async fn send_key(shared: &SharedState, tab: &str, key: &str) -> Result<(), String> {
    let definition = key_def(key).ok_or_else(|| {
        format!(
            "unsupported key '{key}' (expected a common key such as Enter, Tab, Escape, ArrowDown)"
        )
    })?;
    let down_type = if definition.text.is_some() {
        "keyDown"
    } else {
        "rawKeyDown"
    };
    for (kind, include_text) in [(down_type, true), ("keyUp", false)] {
        let mut params = json!({
            "type": kind,
            "key": definition.key,
            "code": definition.code,
            "windowsVirtualKeyCode": definition.windows_code,
        });
        if include_text {
            if let Some(text) = &definition.text {
                params["text"] = json!(text);
                params["unmodifiedText"] = json!(text);
            }
        }
        cdp(shared, tab, "Input.dispatchKeyEvent", params).await?;
    }
    Ok(())
}

async fn resolve_object(
    shared: &SharedState,
    tab: &str,
    backend_node: i64,
) -> Result<String, String> {
    let result = cdp(
        shared,
        tab,
        "DOM.resolveNode",
        json!({ "backendNodeId": backend_node }),
    )
    .await?;
    result
        .get("object")
        .and_then(|object| object.get("objectId"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| "DOM.resolveNode returned no object id".to_owned())
}

async fn call_function_on(
    shared: &SharedState,
    tab: &str,
    object_id: &str,
    function: &str,
    arguments: Vec<Value>,
) -> Result<Value, String> {
    let response = cdp(
        shared,
        tab,
        "Runtime.callFunctionOn",
        json!({
            "objectId": object_id,
            "functionDeclaration": function,
            "arguments": arguments,
            "awaitPromise": true,
            "returnByValue": true,
        }),
    )
    .await?;
    evaluation_value(response)
}

async fn focus_and_select(
    shared: &SharedState,
    tab: &str,
    backend_node: i64,
) -> Result<(), String> {
    let object = resolve_object(shared, tab, backend_node).await?;
    call_function_on(
        shared,
        tab,
        &object,
        r#"function() {
            this.focus();
            if (this.select) {
                this.select();
            } else if (this.isContentEditable) {
                const range = document.createRange();
                range.selectNodeContents(this);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }"#,
        Vec::new(),
    )
    .await?;
    Ok(())
}

async fn settle_after_action(shared: &SharedState, browser_id: i32, since: u64) {
    sleep(Duration::from_millis(350)).await;
    let started = tokio::time::Instant::now();
    loop {
        let shared_for_call = shared.clone();
        let status = ui_call(move || {
            let state = shared_for_call.lock().expect("browser state poisoned");
            let Some(tab_state) = state.tabs.values().find(|tab| tab.browser_id == browser_id)
            else {
                return (0, false, false);
            };
            (
                state.load_ends.get(&browser_id).copied().unwrap_or(0),
                tab_state.browser.is_loading() != 0,
                true,
            )
        })
        .await;
        let Ok((end_sequence, is_loading, exists)) = status else {
            return;
        };
        if !exists || (end_sequence > since && !is_loading) {
            return;
        }
        if end_sequence <= since && !is_loading && started.elapsed() > Duration::from_millis(500) {
            return;
        }
        if started.elapsed() > Duration::from_secs(5) {
            return;
        }
        sleep(Duration::from_millis(100)).await;
    }
}

async fn act(
    shared: SharedState,
    tab: String,
    reference: String,
    action: Action,
) -> Result<Reply, String> {
    let backend_node = resolve_ref(&shared, &tab, &reference).await?;
    let (browser_id, since) = load_position(&shared, &tab).await?;
    let (x, y) = scroll_and_center(&shared, &tab, backend_node, &reference).await?;

    match action {
        Action::Click => {
            mouse_event(&shared, &tab, "mouseMoved", x, y, "none", 0, 0).await?;
            mouse_event(&shared, &tab, "mousePressed", x, y, "left", 1, 1).await?;
            mouse_event(&shared, &tab, "mouseReleased", x, y, "left", 0, 1).await?;
        }
        Action::Hover => {
            mouse_event(&shared, &tab, "mouseMoved", x, y, "none", 0, 0).await?;
        }
        Action::Type { text, submit } => {
            focus_and_select(&shared, &tab, backend_node).await?;
            send_key(&shared, &tab, "Delete").await?;
            cdp(&shared, &tab, "Input.insertText", json!({ "text": text })).await?;
            if submit {
                send_key(&shared, &tab, "Enter").await?;
            }
        }
        Action::Press { key } => {
            focus_and_select(&shared, &tab, backend_node).await?;
            send_key(&shared, &tab, &key).await?;
        }
        Action::Select { value } => {
            let object = resolve_object(&shared, &tab, backend_node).await?;
            call_function_on(
                &shared,
                &tab,
                &object,
                r#"function(value) {
                    if (!(this instanceof HTMLSelectElement)) {
                        throw new Error('referenced element is not a select');
                    }
                    const options = Array.from(this.options);
                    const option = options.find((item) => item.value === value)
                        || options.find((item) => item.label === value)
                        || options.find((item) => item.text === value);
                    if (!option) {
                        throw new Error('select has no option matching ' + JSON.stringify(value));
                    }
                    this.value = option.value;
                    this.dispatchEvent(new Event('input', { bubbles: true }));
                    this.dispatchEvent(new Event('change', { bubbles: true }));
                }"#,
                vec![json!({ "value": value })],
            )
            .await?;
        }
    }

    settle_after_action(&shared, browser_id, since).await;
    let page = refresh_page(&shared, &tab).await?;
    Ok(Reply::Acted { page })
}

async fn screenshot(shared: SharedState, tab: String, full_page: bool) -> Result<Reply, String> {
    let mut params = json!({ "format": "png" });
    if full_page {
        let metrics = cdp(&shared, &tab, "Page.getLayoutMetrics", json!({})).await?;
        let size = metrics
            .get("cssContentSize")
            .or_else(|| metrics.get("contentSize"))
            .ok_or_else(|| "Page.getLayoutMetrics returned no content size".to_owned())?;
        let width = size
            .get("width")
            .and_then(Value::as_f64)
            .unwrap_or(1280.0)
            .ceil();
        let height = size
            .get("height")
            .and_then(Value::as_f64)
            .unwrap_or(800.0)
            .ceil();
        params = json!({
            "format": "png",
            "captureBeyondViewport": true,
            "clip": {
                "x": 0,
                "y": 0,
                "width": width,
                "height": height,
                "scale": 1,
            },
        });
    }
    let result = cdp(&shared, &tab, "Page.captureScreenshot", params).await?;
    let data = result
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| "Page.captureScreenshot returned no data".to_owned())?;
    let png = STANDARD
        .decode(data)
        .map_err(|error| format!("Page.captureScreenshot returned invalid base64: {error}"))?;
    Ok(Reply::Screenshot { png })
}

async fn tabs(shared: SharedState, owner: String) -> Result<Reply, String> {
    ui_call(move || {
        let state = shared.lock().expect("browser state poisoned");
        let mut tabs = state
            .tabs
            .iter()
            .filter_map(|(id, tab)| {
                (tab.owner == owner).then_some(TabInfo {
                    tab: id.clone(),
                    profile: tab.profile.clone(),
                    page: tab.page.clone(),
                })
            })
            .collect::<Vec<_>>();
        tabs.sort_by(|left, right| left.tab.cmp(&right.tab));
        Reply::Tabs { tabs }
    })
    .await
}

async fn close(shared: SharedState, tab: String) -> Result<Reply, String> {
    let found = ui_call(move || {
        let taken = take_tab(&shared, &tab);
        if let Some(taken) = taken {
            close_browser(taken);
            true
        } else {
            false
        }
    })
    .await?;
    if found {
        Ok(Reply::Closed)
    } else {
        Err("unknown tab".to_owned())
    }
}

async fn close_owner(shared: SharedState, owner: String) -> Result<Reply, String> {
    ui_call(move || {
        let tabs = take_tabs_matching(&shared, |tab| tab.owner == owner);
        for tab in tabs {
            close_browser(tab);
        }
        Reply::Closed
    })
    .await
}

async fn delete_profile(shared: SharedState, profile: String) -> Result<Reply, String> {
    if !valid_profile_name(&profile) {
        return Err(format!("invalid profile name '{profile}'"));
    }
    let profiles_dir = {
        let shared_for_call = shared.clone();
        ui_call(move || {
            shared_for_call
                .lock()
                .expect("browser state poisoned")
                .profiles_dir
                .clone()
        })
        .await?
    };
    let profile_for_close = profile.clone();
    ui_call(move || {
        let (tabs, _context) = take_profile(&shared, &profile_for_close);
        for tab in tabs {
            close_browser(tab);
        }
    })
    .await?;

    // CEF finishes some profile I/O asynchronously after the last browser in a
    // request context closes. Retry briefly so DeleteProfile is observably
    // idempotent to the caller instead of racing that flush.
    let dir = profiles_dir.join(&profile);
    let mut last_error = None;
    for attempt in 0..10 {
        match fs::remove_dir_all(&dir) {
            Ok(()) => return Ok(Reply::Closed),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Reply::Closed);
            }
            Err(error) => {
                last_error = Some(error);
                if attempt < 9 {
                    sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }
    Err(format!(
        "cannot delete profile directory '{}': {}",
        dir.display(),
        last_error.expect("delete loop records an error")
    ))
}
