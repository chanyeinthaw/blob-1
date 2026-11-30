//! Supervision of the `blob-1-browser` companion: one shared child process
//! per `serve`, connected over a Unix socket speaking `browser_protocol`.
//! Serve enforces tab ownership here: task tabs belong to one task session,
//! while kept tabs belong to a bot and are leased to one task at a time.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use browser_protocol::{
    ClientFrame, InputEvent, Page, Reply, ReplyResult, Request, ServerFrame, PROTOCOL_VERSION,
};
use rand::RngCore;
use storage::BotStore;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, watch};

pub type SocketId = u64;
/// Enqueues one binary live-view frame. `false` means the socket cannot take
/// it (full or closed), so serve drops that viewer from the stream.
pub type FrameSink = Arc<dyn Fn(Vec<u8>) -> bool + Send + Sync>;

const MAX_KEPT_TABS_PER_BOT: usize = 5;
const MAX_STREAM_WIDTH: u32 = 1920;
const MAX_STREAM_HEIGHT: u32 = 1200;
pub const USER_CONTROL_ERROR: &str = "The user is controlling this tab. Wait until they release it.";
pub const LEASED_TAB_ERROR: &str =
    "Another task is using this tab. Try again later, or open your own tab.";
const KEPT_TAB_CAP_ERROR: &str = "a bot can keep at most 5 browser tabs open";

/// Companion state the web UI shows.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum StateKind {
    Unavailable,
    Starting,
    Ready,
    Error,
}

impl StateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            StateKind::Unavailable => "unavailable",
            StateKind::Starting => "starting",
            StateKind::Ready => "ready",
            StateKind::Error => "error",
        }
    }
}

/// User control of a tab, rendered relative to the requesting web socket.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TabControl {
    Agent,
    You,
    Another,
    Unclaimed,
}

impl TabControl {
    pub fn as_str(self) -> &'static str {
        match self {
            TabControl::Agent => "agent",
            TabControl::You => "you",
            TabControl::Another => "another",
            TabControl::Unclaimed => "unclaimed",
        }
    }
}

/// A tab as the web API and task tools see it. `task` is the owning task
/// session for a task tab, or the lease holder for a kept tab.
#[derive(Clone, Debug)]
pub struct BrowserTab {
    pub tab: String,
    pub profile: String,
    pub page: Page,
    pub kept: bool,
    pub task: Option<String>,
    pub control: TabControl,
    pub generation: u64,
    /// Whether the requesting socket is a live viewer of this tab. It turns
    /// false when serve drops the viewer (backpressure), which is how the web
    /// view learns its stream stopped.
    pub watching: bool,
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Reply, String>>>>>;
type ChangeHandler = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Clone)]
enum TabKind {
    Task { owner: String },
    Kept { kept_id: String },
}

struct UserControl {
    socket: SocketId,
}

#[derive(Clone)]
struct RelayFrame {
    frame: u64,
    jpeg: Arc<Vec<u8>>,
    width: u32,
    height: u32,
}

struct Viewer {
    sink: FrameSink,
    /// Frame bytes already handed to the socket and awaiting `browser.ack`.
    in_flight: Option<u64>,
    /// Newest frame waiting for the in-flight one. Older pending frames are
    /// dropped and acknowledged to the companion immediately.
    pending: Option<RelayFrame>,
}

/// A live-view toolbar button.
#[derive(Debug, Clone, Copy)]
pub enum HistoryAction {
    Back,
    Forward,
    Reload,
}

struct TabState {
    bot_id: String,
    profile: String,
    page: Page,
    kind: TabKind,
    lease: Option<String>,
    control: Option<UserControl>,
    /// Per-tab control version; bumps on take and release.
    generation: u64,
    viewers: HashMap<SocketId, Viewer>,
    /// Screencast frame -> viewers still holding it as pending. A frame is
    /// acknowledged to the companion when this set becomes empty; frames that
    /// were handed to every viewer immediately never enter the map.
    frame_waiters: HashMap<u64, HashSet<SocketId>>,
    /// Newest streamed JPEG, served as the thumbnail while the tab streams:
    /// a clipped, scaled screenshot makes Chromium re-render the page at
    /// thumbnail size, which shows up as flicker in the live stream.
    last_frame: Option<Arc<Vec<u8>>>,
}

impl TabState {
    fn view(&self, tab: &str, socket: SocketId) -> BrowserTab {
        let control = match &self.control {
            Some(control) if control.socket == socket => TabControl::You,
            Some(_) => TabControl::Another,
            None if self.lease.is_some() || matches!(self.kind, TabKind::Task { .. }) => {
                TabControl::Agent
            }
            None => TabControl::Unclaimed,
        };
        let (kept, task) = match &self.kind {
            TabKind::Task { owner } => (false, Some(owner.clone())),
            TabKind::Kept { .. } => (true, self.lease.clone()),
        };
        BrowserTab {
            tab: tab.to_owned(),
            profile: self.profile.clone(),
            page: self.page.clone(),
            kept,
            task,
            control,
            generation: self.generation,
            watching: self.viewers.contains_key(&socket),
        }
    }
}

struct Inner {
    state: Mutex<(StateKind, Option<String>)>,
    conn: Mutex<Option<Arc<Conn>>>,
    /// tab id -> serve-side ownership and live-view state; cleared when the
    /// companion restarts.
    tabs: Mutex<HashMap<String, TabState>>,
    /// owner -> (opens in flight, closed meanwhile). A task tab whose open
    /// finishes after its owner's close is closed on arrival; a kept tab
    /// survives but starts without a lease.
    opening: Mutex<HashMap<String, (u32, bool)>>,
    /// Owners whose task cleanup is in flight. `browser.keep` must not convert
    /// one of their tabs after cleanup has already chosen which tabs to close.
    closing_owners: Mutex<HashSet<String>>,
    /// Live web sockets. Viewer and control registration checks this under the
    /// same critical section so a closed socket can't register after cleanup.
    sockets: Mutex<HashSet<SocketId>>,
    /// `<data>/browser/profiles`, shared with the companion.
    profiles: PathBuf,
    store: Arc<storage_sqlite::SqliteStorage>,
    /// Serializes kept-tab creation and conversion so the five-tab cap holds
    /// across concurrent tasks and web requests.
    kept_lock: tokio::sync::Mutex<()>,
    change_handler: Mutex<Option<ChangeHandler>>,
    shutdown: watch::Sender<bool>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

struct Conn {
    tx: tokio::sync::mpsc::UnboundedSender<ClientFrame>,
    pending: Pending,
    next: AtomicU64,
}

/// Shared browser companion handle. Cloning is cheap; all clones supervise
/// the same child process.
#[derive(Clone)]
pub struct Browser {
    inner: Arc<Inner>,
}

impl Browser {
    /// Starts the supervisor. Without a companion binary (env `BLOB_1_BROWSER`,
    /// or `browser/blob-1-browser` / `blob-1-browser` next to the current
    /// executable) the feature is off:
    /// state stays `unavailable` and no tools appear.
    pub fn start(data_dir: &Path, store: Arc<storage_sqlite::SqliteStorage>) -> Self {
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let inner = Arc::new(Inner {
            state: Mutex::new((StateKind::Unavailable, None)),
            conn: Mutex::new(None),
            tabs: Mutex::new(HashMap::new()),
            opening: Mutex::new(HashMap::new()),
            closing_owners: Mutex::new(HashSet::new()),
            sockets: Mutex::new(HashSet::new()),
            profiles: data_dir.join("browser").join("profiles"),
            store,
            kept_lock: tokio::sync::Mutex::new(()),
            change_handler: Mutex::new(None),
            shutdown: shutdown_tx,
            task: Mutex::new(None),
        });
        let Some(exe) = find_binary() else {
            return Self { inner };
        };
        let runtime = data_dir.join("runtime");
        let profiles = data_dir.join("browser").join("profiles");
        let socket = runtime.join("browser.sock");
        match (
            std::fs::create_dir_all(&runtime),
            std::fs::create_dir_all(&profiles),
        ) {
            (Ok(()), Ok(())) => {}
            (Err(error), _) | (_, Err(error)) => {
                set_state(
                    &inner,
                    StateKind::Error,
                    Some(format!("browser directories: {error}")),
                );
                return Self { inner };
            }
        }
        // A leftover socket from a killed serve is dead; the companion unlinks
        // before binding, and removing it here keeps connects from hitting a
        // stale listener.
        let _ = std::fs::remove_file(&socket);
        set_state(&inner, StateKind::Starting, None);
        let task = tokio::spawn(supervise(inner.clone(), exe, socket, profiles, shutdown_rx));
        *inner.task.lock().expect("browser task mutex poisoned") = Some(task);
        Self { inner }
    }

    /// Installs the bot change publisher used for the web `browser` topic.
    pub fn set_change_handler(&self, handler: ChangeHandler) {
        *self
            .inner
            .change_handler
            .lock()
            .expect("browser change mutex poisoned") = Some(handler);
    }

    pub fn state(&self) -> (StateKind, Option<String>) {
        self.inner
            .state
            .lock()
            .expect("browser state mutex poisoned")
            .clone()
    }

    pub fn ready(&self) -> bool {
        self.inner
            .conn
            .lock()
            .expect("browser conn mutex poisoned")
            .is_some()
    }

    /// Registers a connected web socket before it may watch or control tabs.
    pub fn socket_open(&self, socket: SocketId) {
        self.inner
            .sockets
            .lock()
            .expect("browser sockets mutex poisoned")
            .insert(socket);
    }

    /// Every tab belonging to `bot`, with control rendered relative to
    /// `socket`.
    pub fn tabs_for_bot(&self, bot_id: &str, socket: SocketId) -> Vec<BrowserTab> {
        let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
        let mut views = tabs
            .iter()
            .filter(|(_, state)| state.bot_id == bot_id)
            .map(|(tab, state)| state.view(tab, socket))
            .collect::<Vec<_>>();
        views.sort_by(|a, b| a.tab.cmp(&b.tab));
        views
    }

    /// Tabs a task may use: its own tabs plus its bot's kept tabs.
    pub fn tabs_for_task(&self, bot_id: &str, owner: &str) -> Vec<BrowserTab> {
        let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
        let mut views = tabs
            .iter()
            .filter(|(_, state)| {
                state.bot_id == bot_id
                    && match &state.kind {
                        TabKind::Task { owner: tab_owner } => tab_owner == owner,
                        TabKind::Kept { .. } => true,
                    }
            })
            .map(|(tab, state)| state.view(tab, 0))
            .collect::<Vec<_>>();
        views.sort_by(|a, b| a.tab.cmp(&b.tab));
        views
    }

    fn tab_view(&self, bot_id: &str, socket: SocketId, tab: &str) -> Result<BrowserTab, String> {
        let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
        let state = tabs
            .get(tab)
            .filter(|state| state.bot_id == bot_id)
            .ok_or_else(|| format!("unknown tab '{tab}'"))?;
        Ok(state.view(tab, socket))
    }

    fn bot_profile(&self, bot_id: &str) -> Result<String, String> {
        self.inner
            .store
            .bot(bot_id)
            .map_err(|error| error.to_string())?
            .and_then(|bot| bot.browser_profile)
            .ok_or_else(|| "this bot has no browser profile".to_owned())
    }

    /// Opens a task tab, or a kept tab leased to the opening task when `keep`
    /// is set. The open finishes in its own task: when a stopped task drops
    /// this future, a task tab created afterwards is still recorded or closed.
    pub async fn open_task(
        &self,
        bot_id: &str,
        owner: &str,
        profile: String,
        url: Option<String>,
        keep: bool,
    ) -> Result<Reply, String> {
        self.opening().entry(owner.to_owned()).or_default().0 += 1;
        let this = self.clone();
        let bot_id = bot_id.to_owned();
        let owner = owner.to_owned();
        tokio::spawn(async move { this.finish_open(&bot_id, &owner, profile, url, keep).await })
            .await
            .map_err(|error| format!("browser open failed: {error}"))?
    }

    async fn finish_open(
        &self,
        bot_id: &str,
        owner: &str,
        profile: String,
        url: Option<String>,
        keep: bool,
    ) -> Result<Reply, String> {
        if !keep {
            let request = Request::Open {
                profile,
                owner: owner.to_owned(),
                url,
            };
            let reply = self.request(&request).await;
            // Finishing the open and registering its tab are one critical
            // section: owner cleanup either sees the tab or marks the open,
            // in which case the late tab is closed instead of leaking.
            let close_late = {
                let mut opening = self.opening();
                let closed_meanwhile = Self::complete_opening_locked(&mut opening, owner);
                match &reply {
                    Ok(Reply::Opened { tab, page }) => {
                        if closed_meanwhile {
                            Some(tab.clone())
                        } else {
                            self.insert_tab(
                                tab.clone(),
                                TabState::task(
                                    bot_id,
                                    owner,
                                    page.clone(),
                                    self.profile_of(&request),
                                ),
                            );
                            None
                        }
                    }
                    _ => None,
                }
            };
            let reply = reply?;
            let Reply::Opened { .. } = &reply else {
                return Ok(reply);
            };
            if let Some(tab) = close_late {
                let _ = self.request(&Request::Close { tab }).await;
                return Err("the task's browser tabs were closed".into());
            }
            self.push_change(bot_id);
            return Ok(reply);
        }

        let _guard = self.inner.kept_lock.lock().await;
        let count = match self.kept_count(bot_id) {
            Ok(count) => count,
            Err(error) => {
                self.complete_opening(owner);
                return Err(error);
            }
        };
        if count >= MAX_KEPT_TABS_PER_BOT {
            self.complete_opening(owner);
            return Err(KEPT_TAB_CAP_ERROR.into());
        }
        let request = Request::Open {
            profile: profile.clone(),
            owner: kept_owner(bot_id),
            url,
        };
        let reply = self.request(&request).await;
        // Kept opens use the same opening critical section. If cleanup already
        // won the race the tab starts unleased; otherwise cleanup sees the new
        // lease and releases it itself.
        let insert = {
            let mut opening = self.opening();
            let closed_meanwhile = Self::complete_opening_locked(&mut opening, owner);
            match &reply {
                Ok(Reply::Opened { tab, page }) => {
                    let lease = (!closed_meanwhile).then(|| owner.to_owned());
                    Some(
                        self.insert_kept_row(bot_id, &profile, tab, page.clone(), lease)
                            .map(|_| ())
                            .map_err(|error| (tab.clone(), error)),
                    )
                }
                _ => None,
            }
        };
        let reply = reply?;
        let Reply::Opened { .. } = &reply else {
            return Ok(reply);
        };
        if let Some(Err((tab, error))) = insert {
            let _ = self.request(&Request::Close { tab }).await;
            return Err(error);
        }
        self.push_change(bot_id);
        Ok(reply)
    }

    fn profile_of(&self, request: &Request) -> String {
        match request {
            Request::Open { profile, .. } => profile.clone(),
            _ => String::new(),
        }
    }

    fn insert_kept_row(
        &self,
        bot_id: &str,
        profile: &str,
        tab: &str,
        page: Page,
        lease: Option<String>,
    ) -> Result<String, String> {
        let row = storage::BrowserKeptTab {
            id: new_kept_id(),
            bot_id: bot_id.to_owned(),
            profile: profile.to_owned(),
            url: page.url.clone(),
            created_at: now(),
        };
        if !self
            .inner
            .store
            .add_browser_kept_tab(&row)
            .map_err(|error| error.to_string())?
        {
            return Err("could not create kept tab".into());
        }
        self.insert_tab(
            tab.to_owned(),
            TabState::kept(bot_id, profile, page, row.id.clone(), lease),
        );
        Ok(row.id)
    }

    fn kept_count(&self, bot_id: &str) -> Result<usize, String> {
        self.inner
            .store
            .browser_kept_tabs(Some(bot_id))
            .map(|tabs| tabs.len())
            .map_err(|error| error.to_string())
    }

    fn insert_tab(&self, tab: String, state: TabState) {
        self.inner
            .tabs
            .lock()
            .expect("browser tabs mutex poisoned")
            .insert(tab, state);
    }

    /// Opens a kept tab from the web panel. It starts unleased; the first task
    /// op that touches it borrows it.
    pub async fn open_kept(
        &self,
        bot_id: &str,
        socket: SocketId,
        url: Option<String>,
    ) -> Result<BrowserTab, String> {
        let profile = self.bot_profile(bot_id)?;
        let _guard = self.inner.kept_lock.lock().await;
        if self.kept_count(bot_id)? >= MAX_KEPT_TABS_PER_BOT {
            return Err(KEPT_TAB_CAP_ERROR.into());
        }
        let reply = self
            .request(&Request::Open {
                profile: profile.clone(),
                owner: kept_owner(bot_id),
                url,
            })
            .await?;
        let Reply::Opened { tab, page } = reply else {
            return Err("browser companion returned an unexpected reply for open".into());
        };
        if let Err(error) = self.insert_kept_row(bot_id, &profile, &tab, page, None) {
            let _ = self.request(&Request::Close { tab: tab.clone() }).await;
            return Err(error);
        }
        self.push_change(bot_id);
        self.tab_view(bot_id, socket, &tab)
    }

    /// Converts a task tab into a kept tab and returns the page url. When
    /// `owner` is given, the tab must belong to that task owner. The owning
    /// task keeps a lease so it can finish the work it already started on
    /// the page.
    async fn convert_to_kept(
        &self,
        bot_id: &str,
        tab: &str,
        owner: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self.inner.kept_lock.lock().await;
        let (profile, page, tab_owner) = {
            let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let state = tabs
                .get(tab)
                .filter(|state| state.bot_id == bot_id)
                .ok_or_else(|| format!("unknown tab '{tab}'"))?;
            match &state.kind {
                TabKind::Task { owner: tab_owner } => {
                    if let Some(owner) = owner {
                        if tab_owner != owner {
                            return Err("tab belongs to another task".into());
                        }
                    }
                    (state.profile.clone(), state.page.clone(), tab_owner.clone())
                }
                TabKind::Kept { .. } => return Err("tab is already kept".into()),
            }
        };
        if self.kept_count(bot_id)? >= MAX_KEPT_TABS_PER_BOT {
            return Err(KEPT_TAB_CAP_ERROR.into());
        }
        let row = storage::BrowserKeptTab {
            id: new_kept_id(),
            bot_id: bot_id.to_owned(),
            profile: profile.clone(),
            url: page.url.clone(),
            created_at: now(),
        };
        if !self
            .inner
            .store
            .add_browser_kept_tab(&row)
            .map_err(|error| error.to_string())?
        {
            return Err("could not create kept tab".into());
        }
        {
            // Keep the owner guard held through the conversion: cleanup cannot
            // select this task tab for closure in the gap before the tabs lock.
            let closing = self
                .inner
                .closing_owners
                .lock()
                .expect("browser closing mutex poisoned");
            if closing.contains(&tab_owner) {
                let _ = self.inner.store.remove_browser_kept_tab(&row.id);
                return Err("the tab's owning task is ending; open a kept tab instead".into());
            }
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let Some(state) = tabs.get_mut(tab).filter(|state| state.bot_id == bot_id) else {
                let _ = self.inner.store.remove_browser_kept_tab(&row.id);
                return Err(format!("unknown tab '{tab}'"));
            };
            if matches!(state.kind, TabKind::Kept { .. }) {
                let _ = self.inner.store.remove_browser_kept_tab(&row.id);
                return Err("tab is already kept".into());
            }
            state.kind = TabKind::Kept {
                kept_id: row.id.clone(),
            };
            state.lease = Some(tab_owner);
        }
        self.push_change(bot_id);
        Ok(page.url)
    }

    /// Turns a task tab into a kept tab. The owning task keeps a lease so it
    /// can finish the work it already started on the page.
    pub async fn keep_tab(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
    ) -> Result<BrowserTab, String> {
        self.convert_to_kept(bot_id, tab, None).await?;
        self.tab_view(bot_id, socket, tab)
    }

    /// Turns a task's own tab into a kept tab, for the task's browser_keep
    /// tool. Returns a short confirmation for the task to report.
    pub async fn keep_task_tab(
        &self,
        bot_id: &str,
        owner: &str,
        tab: &str,
    ) -> Result<String, String> {
        let url = self.convert_to_kept(bot_id, tab, Some(owner)).await?;
        Ok(format!("kept tab {tab} ({url})"))
    }

    /// Runs one task request, enforcing task ownership, kept-tab leases, and
    /// user control. `Open` goes through `open_task` because it needs separate
    /// kept-tab bookkeeping.
    pub async fn execute_task(
        &self,
        bot_id: &str,
        owner: &str,
        request: Request,
    ) -> Result<Reply, String> {
        if let Request::CloseOwner { owner: close } = &request {
            if close != owner {
                return Err("cannot close another owner's tabs".into());
            }
            return self.close_owner(owner).await;
        }
        if matches!(request, Request::Open { .. }) {
            return Err("browser_open is not a tab operation".into());
        }
        let tab = match &request {
            Request::Navigate { tab, .. }
            | Request::Snapshot { tab }
            | Request::Act { tab, .. }
            | Request::Evaluate { tab, .. }
            | Request::Screenshot { tab, .. }
            | Request::Close { tab } => Some(tab.clone()),
            _ => None,
        };
        if let Some(tab) = &tab {
            if self.borrow_tab(bot_id, owner, tab)? {
                self.push_change(bot_id);
            }
        }
        let reply = self.request(&request).await?;
        match (&request, &reply) {
            (Request::Close { tab }, Reply::Closed) => {
                self.finish_close(tab);
                self.push_change(bot_id);
            }
            (Request::Navigate { tab, .. }, Reply::Navigated { page })
            | (Request::Snapshot { tab }, Reply::Snapshot { page, .. })
            | (Request::Act { tab, .. }, Reply::Acted { page }) => {
                self.note_page(tab, page.clone());
            }
            _ => {}
        }
        Ok(reply)
    }

    /// Validates access to a task-targeted tab. A free kept tab is leased to
    /// the first task that touches it. Returns true when that lease changed.
    fn borrow_tab(&self, bot_id: &str, owner: &str, tab: &str) -> Result<bool, String> {
        let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
        let state = tabs
            .get_mut(tab)
            .filter(|state| state.bot_id == bot_id)
            .ok_or_else(|| format!("unknown tab '{tab}'"))?;
        match &state.kind {
            TabKind::Task { owner: tab_owner } => {
                if tab_owner != owner {
                    return Err(format!("unknown tab '{tab}'"));
                }
            }
            TabKind::Kept { .. } => {
                if state.lease.as_deref().is_some_and(|lease| lease != owner) {
                    return Err(LEASED_TAB_ERROR.into());
                }
                if state.control.is_some() {
                    return Err(USER_CONTROL_ERROR.into());
                }
                if state.lease.is_none() {
                    state.lease = Some(owner.to_owned());
                    return Ok(true);
                }
            }
        }
        if state.control.is_some() {
            return Err(USER_CONTROL_ERROR.into());
        }
        Ok(false)
    }

    /// Task cleanup: close this owner's task tabs one by one (kept tabs are
    /// deliberately skipped) and release every kept-tab lease it held.
    async fn close_owner(&self, owner: &str) -> Result<Reply, String> {
        self.inner
            .closing_owners
            .lock()
            .expect("browser closing mutex poisoned")
            .insert(owner.to_owned());
        let (close, released_bots) = {
            // Marking in-flight opens and choosing tabs to close is atomic
            // with open completion inserting a tab (opening -> tabs lock order).
            let mut opening = self.opening();
            if let Some(entry) = opening.get_mut(owner) {
                entry.1 = true;
            }
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let mut close = Vec::new();
            let mut released = HashSet::new();
            for (tab, state) in tabs.iter_mut() {
                match &state.kind {
                    TabKind::Task { owner: tab_owner } if tab_owner == owner => {
                        close.push((tab.clone(), state.bot_id.clone()));
                    }
                    TabKind::Kept { .. } if state.lease.as_deref() == Some(owner) => {
                        state.lease = None;
                        released.insert(state.bot_id.clone());
                    }
                    _ => {}
                }
            }
            (close, released)
        };
        for bot_id in released_bots {
            self.push_change(&bot_id);
        }
        let mut first_error = None;
        let mut changed = HashSet::new();
        for (tab, bot_id) in close {
            match self.request(&Request::Close { tab: tab.clone() }).await {
                Ok(_) => {
                    self.finish_close(&tab);
                    changed.insert(bot_id);
                }
                Err(error) => {
                    if first_error.is_none() {
                        first_error = Some(error);
                    }
                }
            }
        }
        for bot_id in changed {
            self.push_change(&bot_id);
        }
        self.inner
            .closing_owners
            .lock()
            .expect("browser closing mutex poisoned")
            .remove(owner);
        match first_error {
            Some(error) => Err(error),
            None => Ok(Reply::Closed),
        }
    }

    /// Closes any bot tab from the web. Closing a kept tab also deletes its
    /// durable row.
    pub async fn close_tab(&self, bot_id: &str, tab: &str) -> Result<(), String> {
        {
            let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            if !tabs.get(tab).is_some_and(|state| state.bot_id == bot_id) {
                return Err(format!("unknown tab '{tab}'"));
            }
        }
        self.request(&Request::Close {
            tab: tab.to_owned(),
        })
        .await?;
        self.finish_close(tab);
        self.push_change(bot_id);
        Ok(())
    }

    /// Removes local state after a close and deletes the kept row when there
    /// is one. Pending frames are dropped with the tab; their companion acks
    /// are irrelevant because the stream ends with the tab.
    fn finish_close(&self, tab: &str) {
        let removed = self
            .inner
            .tabs
            .lock()
            .expect("browser tabs mutex poisoned")
            .remove(tab);
        if let Some(state) = removed {
            let dropped = state.frame_waiters.keys().copied().collect::<Vec<_>>();
            self.ack_frames(tab, dropped);
            if let TabKind::Kept { kept_id } = state.kind {
                if let Err(error) = self.inner.store.remove_browser_kept_tab(&kept_id) {
                    eprintln!("browser kept tab {kept_id} delete: {error}");
                }
            }
        }
    }

    /// Returns a small JPEG thumbnail for the web panel.
    pub async fn thumbnail(&self, bot_id: &str, tab: &str) -> Result<Vec<u8>, String> {
        // While someone watches the tab, its newest frame is the thumbnail;
        // capturing one would make the live stream flicker.
        let streamed = {
            let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let state = tabs
                .get(tab)
                .filter(|state| state.bot_id == bot_id)
                .ok_or_else(|| format!("unknown tab '{tab}'"))?;
            (!state.viewers.is_empty())
                .then(|| state.last_frame.clone())
                .flatten()
        };
        if let Some(jpeg) = streamed {
            return Ok(jpeg.as_ref().clone());
        }
        let reply = self
            .request(&Request::Thumbnail {
                tab: tab.to_owned(),
                max_width: 320,
            })
            .await?;
        let Reply::Thumbnail { jpeg } = reply else {
            return Err("browser companion returned an unexpected reply for thumbnail".into());
        };
        Ok(jpeg)
    }

    /// Takes user control. The generation bumps even when the same socket
    /// retakes control, so clients can order control changes.
    pub fn control_take(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
    ) -> Result<BrowserTab, String> {
        {
            let sockets = self
                .inner
                .sockets
                .lock()
                .expect("browser sockets mutex poisoned");
            if !sockets.contains(&socket) {
                return Err("socket is closed".into());
            }
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let state = tabs
                .get_mut(tab)
                .filter(|state| state.bot_id == bot_id)
                .ok_or_else(|| format!("unknown tab '{tab}'"))?;
            state.control = Some(UserControl { socket });
            state.generation += 1;
        }
        self.push_change(bot_id);
        self.tab_view(bot_id, socket, tab)
    }

    /// Explicit user release. Only the controlling socket may release.
    pub async fn control_release(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
    ) -> Result<BrowserTab, String> {
        let released = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let state = tabs
                .get_mut(tab)
                .filter(|state| state.bot_id == bot_id)
                .ok_or_else(|| format!("unknown tab '{tab}'"))?;
            match &state.control {
                Some(control) if control.socket == socket => {
                    state.control = None;
                    state.generation += 1;
                    true
                }
                Some(_) => return Err("another user controls this tab".into()),
                None => false,
            }
        };
        if released {
            self.release_input(tab).await;
            self.push_change(bot_id);
        }
        self.tab_view(bot_id, socket, tab)
    }

    /// Forwards one human input event; only the controlling socket may send it.
    pub async fn input(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
        event: InputEvent,
    ) -> Result<(), String> {
        self.check_controller(bot_id, socket, tab)?;
        self.request(&Request::Input {
            tab: tab.to_owned(),
            event,
        })
        .await?;
        Ok(())
    }

    /// Loads `url` in the tab from the live view's address bar; only the
    /// controlling socket may navigate.
    pub async fn navigate(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
        url: String,
    ) -> Result<(), String> {
        self.check_controller(bot_id, socket, tab)?;
        self.request(&Request::Navigate {
            tab: tab.to_owned(),
            url,
        })
        .await?;
        Ok(())
    }

    /// Back, forward or reload from the live view's toolbar; only the
    /// controlling socket may use them.
    pub async fn history(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
        action: HistoryAction,
    ) -> Result<(), String> {
        self.check_controller(bot_id, socket, tab)?;
        let expression = match action {
            HistoryAction::Back => "history.back()",
            HistoryAction::Forward => "history.forward()",
            HistoryAction::Reload => "location.reload()",
        };
        self.request(&Request::Evaluate {
            tab: tab.to_owned(),
            expression: expression.to_owned(),
        })
        .await?;
        Ok(())
    }

    /// The page's selected text, for copying from the live view to the
    /// user's own clipboard; only the controlling socket may read it.
    pub async fn selection(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
    ) -> Result<String, String> {
        self.check_controller(bot_id, socket, tab)?;
        // Follows focus into same-origin iframes (cross-origin ones can't be
        // read from the page); text fields keep their selection out of
        // getSelection().
        let expression = "(() => { let d = document; while (d.activeElement && d.activeElement.tagName === 'IFRAME') { let inner = null; try { inner = d.activeElement.contentDocument; } catch (_) {} if (!inner) break; d = inner; } const a = d.activeElement; if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && typeof a.selectionStart === 'number') return a.value.slice(a.selectionStart, a.selectionEnd); return String(d.getSelection() ?? ''); })()";
        let reply = self
            .request(&Request::Evaluate {
                tab: tab.to_owned(),
                expression: expression.to_owned(),
            })
            .await?;
        match reply {
            Reply::Evaluated { value } => Ok(value.as_str().unwrap_or_default().to_owned()),
            _ => Err("browser companion returned an unexpected reply for copy".into()),
        }
    }

    /// Resizes the viewport; only the controlling socket may resize.
    pub async fn resize(
        &self,
        bot_id: &str,
        socket: SocketId,
        tab: &str,
        width: u32,
        height: u32,
    ) -> Result<(), String> {
        self.check_controller(bot_id, socket, tab)?;
        self.request(&Request::Resize {
            tab: tab.to_owned(),
            width,
            height,
        })
        .await?;
        Ok(())
    }

    fn check_controller(&self, bot_id: &str, socket: SocketId, tab: &str) -> Result<(), String> {
        let tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
        let state = tabs
            .get(tab)
            .filter(|state| state.bot_id == bot_id)
            .ok_or_else(|| format!("unknown tab '{tab}'"))?;
        match &state.control {
            Some(control) if control.socket == socket => Ok(()),
            _ => Err("only the controlling socket can drive this tab".into()),
        }
    }

    /// Registers a web socket as a live-view viewer and starts the companion
    /// stream. Dimensions cap the companion frame size at 1920x1200.
    pub async fn watch(
        &self,
        bot_id: &str,
        socket: SocketId,
        sink: FrameSink,
        tab: &str,
        width: u32,
        height: u32,
    ) -> Result<(), String> {
        if width == 0 || height == 0 {
            return Err("width and height must be positive".into());
        }
        let already = {
            let sockets = self
                .inner
                .sockets
                .lock()
                .expect("browser sockets mutex poisoned");
            if !sockets.contains(&socket) {
                return Err("socket is closed".into());
            }
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let state = tabs
                .get_mut(tab)
                .filter(|state| state.bot_id == bot_id)
                .ok_or_else(|| format!("unknown tab '{tab}'"))?;
            let already = state.viewers.contains_key(&socket);
            state.viewers.insert(
                socket,
                Viewer {
                    sink,
                    in_flight: None,
                    pending: None,
                },
            );
            already
        };
        let result = self
            .request(&Request::StartStream {
                tab: tab.to_owned(),
                max_width: width.min(MAX_STREAM_WIDTH),
                max_height: height.min(MAX_STREAM_HEIGHT),
            })
            .await;
        if let Err(error) = result {
            if !already {
                let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
                if let Some(state) = tabs.get_mut(tab) {
                    state.viewers.remove(&socket);
                }
            }
            return Err(error);
        }
        // The web view learns it is watching from `browser.tabs`; a push makes
        // it refetch, so a later removal (watching -> false) is noticed.
        if !already {
            self.push_change(bot_id);
        }
        Ok(())
    }

    /// Removes one viewer. Unwatching also releases user control held by the
    /// socket, as control is tied to the live view.
    pub async fn unwatch(&self, socket: SocketId, tab: &str) -> Result<(), String> {
        let (stop, release, bot_id, acks) = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let mut acks = Vec::new();
            let Some(state) = tabs.get_mut(tab) else {
                return Ok(());
            };
            let (had_viewer, release) = remove_viewer(state, socket, &mut acks);
            (
                had_viewer && state.viewers.is_empty(),
                release,
                state.bot_id.clone(),
                acks,
            )
        };
        self.ack_frames(tab, acks);
        if release {
            self.release_input(tab).await;
            self.push_change(&bot_id);
        }
        if stop {
            self.stop_stream(tab).await;
        }
        Ok(())
    }

    /// A web socket vanished: drop all its stream registrations and release
    /// every control it held.
    pub async fn socket_closed(&self, socket: SocketId) {
        // Mark first: registration checks this same socket set while holding it
        // through the tabs update, so a late watch/take cannot slip past cleanup.
        self.inner
            .sockets
            .lock()
            .expect("browser sockets mutex poisoned")
            .remove(&socket);
        struct Cleanup {
            tab: String,
            bot_id: String,
            stop: bool,
            release: bool,
            acks: Vec<u64>,
        }
        let cleanups = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let mut cleanups = Vec::new();
            for (tab, state) in tabs.iter_mut() {
                let mut acks = Vec::new();
                let (had_viewer, release) = remove_viewer(state, socket, &mut acks);
                if release || had_viewer {
                    cleanups.push(Cleanup {
                        tab: tab.clone(),
                        bot_id: state.bot_id.clone(),
                        stop: had_viewer && state.viewers.is_empty(),
                        release,
                        acks,
                    });
                }
            }
            cleanups
        };
        let mut pushed = HashSet::new();
        for cleanup in cleanups {
            self.ack_frames(&cleanup.tab, cleanup.acks);
            if cleanup.release {
                self.release_input(&cleanup.tab).await;
                if pushed.insert(cleanup.bot_id.clone()) {
                    self.push_change(&cleanup.bot_id);
                }
            }
            if cleanup.stop {
                self.stop_stream(&cleanup.tab).await;
            }
        }
    }

    /// A viewer acknowledged its in-flight frame. The newest pending frame is
    /// then handed to the socket; older pending frames were already dropped.
    pub async fn ack(&self, socket: SocketId, tab: &str, frame: u64) {
        let (acks, stop, release_bot, removed_bot) = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let mut acks = Vec::new();
            let mut drop_failed = false;
            let mut had_viewer = false;
            let mut release_bot = None;
            let mut removed_bot: Option<String> = None;
            if let Some(state) = tabs.get_mut(tab) {
                let mut send_next = None;
                if let Some(viewer) = state.viewers.get_mut(&socket) {
                    had_viewer = true;
                    if viewer.in_flight == Some(frame) {
                        viewer.in_flight = None;
                        if let Some(next) = viewer.pending.take() {
                            send_next = Some((next, viewer.sink.clone()));
                        }
                    }
                }
                if let Some((next, sink)) = send_next {
                    // Whether the send below succeeds or fails, the frame is
                    // no longer pending for this viewer.
                    drop_frame_waiter(state, socket, next.frame, &mut acks);
                    let wire = wire_frame(tab, &next);
                    if sink(wire) {
                        if let Some(viewer) = state.viewers.get_mut(&socket) {
                            viewer.in_flight = Some(next.frame);
                        }
                    } else {
                        drop_failed = true;
                    }
                }
                if drop_failed {
                    let (_, release) = remove_viewer(state, socket, &mut acks);
                    removed_bot = Some(state.bot_id.clone());
                    if release {
                        release_bot = Some(state.bot_id.clone());
                    }
                }
                (
                    acks,
                    had_viewer && state.viewers.is_empty(),
                    release_bot,
                    removed_bot,
                )
            } else {
                (acks, false, release_bot, removed_bot)
            }
        };
        self.ack_frames(tab, acks);
        if release_bot.is_some() {
            self.release_input(tab).await;
        }
        // Any dropped viewer, controlling or not, is told through a tab change.
        if let Some(bot_id) = removed_bot {
            self.push_change(&bot_id);
        }
        if stop {
            self.stop_stream(tab).await;
        }
    }

    fn ack_frames(&self, tab: &str, frames: Vec<u64>) {
        if frames.is_empty() {
            return;
        }
        let conn = self
            .inner
            .conn
            .lock()
            .expect("browser conn mutex poisoned")
            .clone();
        if let Some(conn) = conn {
            for frame in frames {
                let _ = conn.tx.send(ClientFrame::FrameAck {
                    tab: tab.to_owned(),
                    frame,
                });
            }
        }
    }

    async fn stop_stream(&self, tab: &str) {
        let _ = self
            .request(&Request::StopStream {
                tab: tab.to_owned(),
            })
            .await;
    }

    async fn release_input(&self, tab: &str) {
        let _ = self
            .request(&Request::ReleaseInput {
                tab: tab.to_owned(),
            })
            .await;
    }

    /// Runs one request and awaits its reply, with a 45s timeout for opens
    /// and navigations (60s otherwise); a late reply is abandoned with
    /// `Cancel`. Frame contents are never logged: `type` actions can carry
    /// resolved secret values.
    async fn request(&self, request: &Request) -> Result<Reply, String> {
        let conn = self
            .inner
            .conn
            .lock()
            .expect("browser conn mutex poisoned")
            .clone()
            .ok_or_else(|| "browser companion is not connected".to_owned())?;
        self.request_on(&conn, request).await
    }

    async fn request_on(&self, conn: &Arc<Conn>, request: &Request) -> Result<Reply, String> {
        let id = conn.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        conn.pending
            .lock()
            .expect("browser pending mutex poisoned")
            .insert(id, tx);
        if conn
            .tx
            .send(ClientFrame::Request {
                id,
                request: request.clone(),
            })
            .is_err()
        {
            conn.pending
                .lock()
                .expect("browser pending mutex poisoned")
                .remove(&id);
            return Err("browser companion is not connected".into());
        }
        let timeout = match request {
            Request::Open { .. } | Request::Navigate { .. } => std::time::Duration::from_secs(45),
            _ => std::time::Duration::from_secs(60),
        };
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("browser companion connection lost".into()),
            Err(_) => {
                conn.pending
                    .lock()
                    .expect("browser pending mutex poisoned")
                    .remove(&id);
                let _ = conn.tx.send(ClientFrame::Cancel { id });
                Err("browser companion request timed out".into())
            }
        }
    }

    /// Deletes a profile's cookies and storage: `DeleteProfile` closes its tabs
    /// when the companion is running, then serve removes the directory itself
    /// (they share it), so a profile removed while the companion is down does
    /// not come back with its old logins.
    pub async fn delete_profile(&self, profile: &str) -> Result<(), String> {
        if !browser_protocol::valid_profile_name(profile) {
            return Err(format!("invalid profile name '{profile}'"));
        }
        let closed = match self.ready() {
            true => self
                .request(&Request::DeleteProfile {
                    profile: profile.to_owned(),
                })
                .await
                .map(|_| ()),
            false => Ok(()),
        };
        let removed_bots = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            let removed = tabs
                .iter()
                .filter(|(_, state)| state.profile == profile)
                .map(|(tab, state)| (tab.clone(), state.bot_id.clone(), state.kind.clone()))
                .collect::<Vec<_>>();
            for (tab, _, _) in &removed {
                tabs.remove(tab);
            }
            let bots = removed
                .iter()
                .map(|(_, bot_id, _)| bot_id.clone())
                .collect::<HashSet<_>>();
            for (_, _, kind) in removed {
                if let TabKind::Kept { kept_id } = kind {
                    if let Err(error) = self.inner.store.remove_browser_kept_tab(&kept_id) {
                        eprintln!("browser kept tab {kept_id} delete: {error}");
                    }
                }
            }
            bots
        };
        // Remove durable rows for this profile even when their tabs were not
        // currently open (for example while the companion was restarting).
        if let Ok(rows) = self.inner.store.browser_kept_tabs(None) {
            let mut bots = removed_bots;
            for row in rows.into_iter().filter(|row| row.profile == profile) {
                if let Err(error) = self.inner.store.remove_browser_kept_tab(&row.id) {
                    eprintln!("browser kept tab {} delete: {error}", row.id);
                }
                bots.insert(row.bot_id);
            }
            for bot_id in bots {
                self.push_change(&bot_id);
            }
        }
        match std::fs::remove_dir_all(self.inner.profiles.join(profile)) {
            Ok(()) => closed,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => closed,
            Err(error) => Err(format!("could not delete profile data: {error}")),
        }
    }

    /// Stops the supervisor and the companion. Closing the child's stdin asks
    /// it to exit; the kill afterwards is the deadline.
    pub async fn shutdown(&self) {
        let _ = self.inner.shutdown.send(true);
        let task = self
            .inner
            .task
            .lock()
            .expect("browser task mutex poisoned")
            .take();
        if let Some(task) = task {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), task).await;
        }
    }

    fn opening(&self) -> std::sync::MutexGuard<'_, HashMap<String, (u32, bool)>> {
        self.inner
            .opening
            .lock()
            .expect("browser opening mutex poisoned")
    }

    /// Marks one counted open complete and returns whether the owner was
    /// closed while it was in flight.
    fn complete_opening(&self, owner: &str) -> bool {
        let mut map = self.opening();
        Self::complete_opening_locked(&mut map, owner)
    }

    fn complete_opening_locked(map: &mut HashMap<String, (u32, bool)>, owner: &str) -> bool {
        let entry = map
            .get_mut(owner)
            .expect("open counted before the hand-off");
        entry.0 -= 1;
        let closed = entry.1;
        if entry.0 == 0 {
            map.remove(owner);
        }
        closed
    }

    /// Records a fresh page url/title, persisting kept-tab navigation so a
    /// companion restart reopens the current page.
    fn note_page(&self, tab: &str, page: Page) {
        let note = {
            let mut tabs = self.inner.tabs.lock().expect("browser tabs mutex poisoned");
            tabs.get_mut(tab).and_then(|state| {
                if state.page == page {
                    return None;
                }
                state.page = page.clone();
                let kept_id = match &state.kind {
                    TabKind::Kept { kept_id } => Some(kept_id.clone()),
                    TabKind::Task { .. } => None,
                };
                Some((state.bot_id.clone(), kept_id))
            })
        };
        if let Some((bot_id, kept_id)) = note {
            if let Some(kept_id) = kept_id {
                if let Err(error) = self
                    .inner
                    .store
                    .update_browser_kept_tab_url(&kept_id, &page.url)
                {
                    eprintln!("browser kept tab {kept_id} url update: {error}");
                }
            }
            self.push_change(&bot_id);
        }
    }

    fn push_change(&self, bot_id: &str) {
        let handler = self
            .inner
            .change_handler
            .lock()
            .expect("browser change mutex poisoned")
            .clone();
        if let Some(handler) = handler {
            handler(bot_id);
        }
    }
}

impl TabState {
    fn task(bot_id: &str, owner: &str, page: Page, profile: String) -> Self {
        Self {
            bot_id: bot_id.to_owned(),
            profile,
            page,
            kind: TabKind::Task {
                owner: owner.to_owned(),
            },
            lease: None,
            control: None,
            generation: 0,
            viewers: HashMap::new(),
            frame_waiters: HashMap::new(),
            last_frame: None,
        }
    }

    fn kept(
        bot_id: &str,
        profile: &str,
        page: Page,
        kept_id: String,
        lease: Option<String>,
    ) -> Self {
        Self {
            bot_id: bot_id.to_owned(),
            profile: profile.to_owned(),
            page,
            kind: TabKind::Kept { kept_id },
            lease,
            control: None,
            generation: 0,
            viewers: HashMap::new(),
            frame_waiters: HashMap::new(),
            last_frame: None,
        }
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("system time before epoch")
        .as_secs() as i64
}

fn new_kept_id() -> String {
    let mut bytes = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn kept_owner(bot_id: &str) -> String {
    format!("kept:{bot_id}")
}

fn set_state(inner: &Inner, kind: StateKind, message: Option<String>) {
    *inner.state.lock().expect("browser state mutex poisoned") = (kind, message);
}

fn find_binary() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("BLOB_1_BROWSER") {
        let path = PathBuf::from(path.trim());
        if path.is_file() {
            return Some(path);
        }
    }
    // `blob-1 update --browser` unpacks the companion into `browser/` beside
    // the server binary; a plain sibling works for local builds.
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    [
        dir.join("browser").join("blob-1-browser"),
        dir.join("blob-1-browser"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

/// Reads one newline-terminated frame, refusing frames over
/// `MAX_FRAME_BYTES` so a broken companion can't grow serve's memory.
async fn next_frame<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<String>> {
    use tokio::io::AsyncReadExt;
    let limit = browser_protocol::MAX_FRAME_BYTES;
    let mut buf = Vec::new();
    let read = (&mut *reader)
        .take(limit as u64 + 1)
        .read_until(b'\n', &mut buf)
        .await?;
    if read == 0 {
        return Ok(None);
    }
    if buf.last() == Some(&b'\n') {
        buf.pop();
    } else if buf.len() > limit {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "companion frame exceeds the size limit",
        ));
    }
    String::from_utf8(buf)
        .map(Some)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))
}

enum Exit {
    Shutdown,
    Failed(String),
}

async fn supervise(
    inner: Arc<Inner>,
    exe: PathBuf,
    socket: PathBuf,
    profiles: PathBuf,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut backoff = std::time::Duration::from_secs(1);
    loop {
        set_state(&inner, StateKind::Starting, None);
        match run_once(&inner, &exe, &socket, &profiles, &mut shutdown).await {
            Exit::Shutdown => break,
            Exit::Failed(message) => {
                eprintln!("browser companion: {message}");
                set_state(&inner, StateKind::Error, Some(message));
                tokio::select! {
                    _ = tokio::time::sleep(backoff) => {}
                    _ = shutdown.changed() => break,
                }
                backoff = (backoff * 2).min(std::time::Duration::from_secs(15));
            }
        }
    }
    *inner.conn.lock().expect("browser conn mutex poisoned") = None;
    inner
        .tabs
        .lock()
        .expect("browser tabs mutex poisoned")
        .clear();
    set_state(&inner, StateKind::Unavailable, None);
}

/// One child lifetime: spawn, handshake, serve until the child exits, the
/// connection breaks, or serve shuts down.
async fn run_once(
    inner: &Arc<Inner>,
    exe: &Path,
    socket: &Path,
    profiles: &Path,
    shutdown: &mut watch::Receiver<bool>,
) -> Exit {
    let spawned = tokio::process::Command::new(exe)
        .arg("--socket")
        .arg(socket)
        .arg("--profiles-dir")
        .arg(profiles)
        .stdin(std::process::Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => return Exit::Failed(format!("spawn {}: {error}", exe.display())),
    };
    // `Child::wait` drops the child's stdin (deadlock avoidance), and the
    // maintenance loop waits on the child for its whole lifetime — so stdin
    // must live outside the child, or the companion would read its stop
    // signal immediately. It closes in the teardown below.
    let stdin = child.stdin.take();
    let result = connect_and_run(inner, socket, &mut child, shutdown).await;
    // Closing stdin is the companion's stop signal; give it a moment before
    // the kill so profile data flushes cleanly.
    drop(stdin);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
    let _ = child.start_kill();
    let _ = child.wait().await;
    result
}

async fn connect_and_run(
    inner: &Arc<Inner>,
    socket: &Path,
    child: &mut tokio::process::Child,
    shutdown: &mut watch::Receiver<bool>,
) -> Exit {
    // The companion creates its socket after startup; poll briefly, bailing
    // out early when the child dies before listening.
    let stream = {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                return Exit::Failed(format!("companion exited before listening ({status})"));
            }
            match tokio::net::UnixStream::connect(socket).await {
                Ok(stream) => break stream,
                Err(_) if tokio::time::Instant::now() < deadline => {
                    tokio::select! {
                        _ = tokio::time::sleep(std::time::Duration::from_millis(100)) => {}
                        _ = shutdown.changed() => return Exit::Shutdown,
                    }
                }
                Err(error) => {
                    return Exit::Failed(format!("connect {}: {error}", socket.display()));
                }
            }
        }
    };
    let (read, mut write) = stream.into_split();
    let hello = serde_json::to_string(&ClientFrame::Hello {
        protocol: PROTOCOL_VERSION,
    })
    .expect("hello frame serializes");
    if write
        .write_all(format!("{hello}\n").as_bytes())
        .await
        .is_err()
    {
        return Exit::Failed("companion hello write failed".into());
    }
    let mut lines = BufReader::new(read);
    let ready =
        tokio::time::timeout(std::time::Duration::from_secs(10), next_frame(&mut lines)).await;
    match ready {
        Ok(Ok(Some(line))) => match serde_json::from_str::<ServerFrame>(&line) {
            Ok(ServerFrame::Ready { .. }) => {}
            _ => return Exit::Failed("companion did not answer Hello with Ready".into()),
        },
        Ok(Ok(None)) => return Exit::Failed("companion closed the connection during hello".into()),
        Ok(Err(error)) => return Exit::Failed(format!("companion read: {error}")),
        Err(_) => return Exit::Failed("companion hello timed out".into()),
    }

    // Connection established: a writer task serializes frames, a reader task
    // routes replies to their waiters and tab/stream events to serve state.
    // Neither ever logs frame contents.
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<ClientFrame>();
    let (lost_tx, mut lost) = watch::channel(false);
    {
        let lost_tx = lost_tx.clone();
        tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                let Ok(mut text) = serde_json::to_string(&frame) else {
                    continue;
                };
                text.push('\n');
                if write.write_all(text.as_bytes()).await.is_err() {
                    break;
                }
            }
            let _ = lost_tx.send(true);
        });
    }
    {
        let pending = pending.clone();
        let lost_tx = lost_tx.clone();
        let inner = inner.clone();
        let event_tx = tx.clone();
        tokio::spawn(async move {
            while let Ok(Some(line)) = next_frame(&mut lines).await {
                let Ok(frame) = serde_json::from_str::<ServerFrame>(&line) else {
                    continue;
                };
                match frame {
                    ServerFrame::Reply { id, result } => {
                        let waiter = pending
                            .lock()
                            .expect("browser pending mutex poisoned")
                            .remove(&id);
                        if let Some(waiter) = waiter {
                            let result = match result {
                                ReplyResult::Ok(reply) => Ok(reply),
                                ReplyResult::Error(error) => Err(error),
                            };
                            let _ = waiter.send(result);
                        }
                    }
                    ServerFrame::Frame {
                        tab,
                        frame,
                        jpeg,
                        width,
                        height,
                    } => handle_frame(&inner, &event_tx, tab, frame, jpeg, width, height),
                    ServerFrame::TabUpdated { tab, page } => {
                        Browser {
                            inner: inner.clone(),
                        }
                        .note_page(&tab, page);
                    }
                    ServerFrame::TabClosed { tab } => {
                        handle_tab_closed(&inner, &event_tx, &tab);
                    }
                    ServerFrame::Ready { .. } | ServerFrame::Pong => {}
                }
            }
            let _ = lost_tx.send(true);
        });
    }

    let conn = Arc::new(Conn {
        tx,
        pending: pending.clone(),
        next: AtomicU64::new(1),
    });
    *inner.conn.lock().expect("browser conn mutex poisoned") = Some(conn.clone());
    spawn_restore_kept(inner.clone(), conn.clone());
    set_state(inner, StateKind::Ready, None);

    // Serve until shutdown, child exit, or a broken connection. A ping every
    // 15s keeps dead-but-quiet connections visible through the write error.
    let mut ping = tokio::time::interval(std::time::Duration::from_secs(15));
    ping.tick().await;
    let exit = loop {
        tokio::select! {
            _ = shutdown.changed() => break Exit::Shutdown,
            status = child.wait() => {
                break match status {
                    Ok(status) => Exit::Failed(format!("companion exited ({status})")),
                    Err(error) => Exit::Failed(format!("companion wait: {error}")),
                };
            }
            result = lost.changed() => {
                if result.is_err() || *lost.borrow() {
                    break Exit::Failed("companion connection lost".into());
                }
            }
            _ = ping.tick() => {
                if conn.tx.send(ClientFrame::Ping).is_err() {
                    break Exit::Failed("companion connection lost".into());
                }
            }
        }
    };

    // Teardown: fail every pending request by dropping the connection, and
    // forget tab ownership since all tabs die with the companion.
    let mut guard = inner.conn.lock().expect("browser conn mutex poisoned");
    if guard
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, &conn))
    {
        *guard = None;
    }
    drop(guard);
    // Dropping the senders fails every in-flight request with
    // "connection lost" on the waiting side.
    conn.pending
        .lock()
        .expect("browser pending mutex poisoned")
        .clear();
    let bots = {
        let mut tabs = inner.tabs.lock().expect("browser tabs mutex poisoned");
        let bots = tabs
            .values()
            .map(|state| state.bot_id.clone())
            .collect::<HashSet<_>>();
        tabs.clear();
        bots
    };
    for bot_id in bots {
        let handler = inner
            .change_handler
            .lock()
            .expect("browser change mutex poisoned")
            .clone();
        if let Some(handler) = handler {
            handler(&bot_id);
        }
    }
    exit
}

/// Reopens durable kept tabs after every companion (re)connect. Companion tab
/// ids are ephemeral; the stable row id stays in storage while serve maps it
/// to the current tab id in memory.
fn spawn_restore_kept(inner: Arc<Inner>, conn: Arc<Conn>) {
    tokio::spawn(async move {
        let browser = Browser {
            inner: inner.clone(),
        };
        let rows = match inner.store.browser_kept_tabs(None) {
            Ok(rows) => rows,
            Err(error) => {
                eprintln!("browser kept tabs restore: {error}");
                return;
            }
        };
        for row in rows {
            if !inner
                .conn
                .lock()
                .expect("browser conn mutex poisoned")
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &conn))
            {
                return;
            }
            let reply = browser
                .request_on(
                    &conn,
                    &Request::Open {
                        profile: row.profile.clone(),
                        owner: kept_owner(&row.bot_id),
                        url: Some(row.url.clone()),
                    },
                )
                .await;
            let Ok(Reply::Opened { tab, page }) = reply else {
                if let Err(error) = reply {
                    eprintln!("browser kept tab {} restore: {error}", row.id);
                }
                continue;
            };
            // A close/delete that raced the restore wins: the tab it created
            // is closed again instead of resurrecting the row.
            match inner.store.browser_kept_tab(&row.id) {
                Ok(Some(current)) => {
                    if current.url != page.url {
                        if let Err(error) =
                            inner.store.update_browser_kept_tab_url(&row.id, &page.url)
                        {
                            eprintln!("browser kept tab {} url update: {error}", row.id);
                        }
                    }
                    browser.insert_tab(
                        tab,
                        TabState::kept(&row.bot_id, &row.profile, page, row.id.clone(), None),
                    );
                    browser.push_change(&row.bot_id);
                }
                Ok(None) => {
                    let _ = browser
                        .request_on(&conn, &Request::Close { tab: tab.clone() })
                        .await;
                }
                Err(error) => {
                    eprintln!("browser kept tab {} restore check: {error}", row.id);
                    let _ = browser
                        .request_on(&conn, &Request::Close { tab: tab.clone() })
                        .await;
                }
            }
        }
    });
}

fn wire_frame(tab: &str, frame: &RelayFrame) -> Vec<u8> {
    let header = serde_json::to_vec(&serde_json::json!({
        "tab": tab,
        "frame": frame.frame,
        "width": frame.width,
        "height": frame.height,
    }))
    .expect("frame header serializes");
    let mut out = Vec::with_capacity(4 + header.len() + frame.jpeg.len());
    out.extend_from_slice(&(header.len() as u32).to_be_bytes());
    out.extend_from_slice(&header);
    out.extend_from_slice(&frame.jpeg);
    out
}

/// Removes a viewer while the caller holds the tabs lock. Control is tied to
/// viewing, so the same removal also releases control held by that socket.
/// Returns (had viewer, released control).
fn remove_viewer(state: &mut TabState, socket: SocketId, acks: &mut Vec<u64>) -> (bool, bool) {
    let removed_viewer = state.viewers.remove(&socket);
    let had_viewer = removed_viewer.is_some();
    if let Some(mut viewer) = removed_viewer {
        if let Some(pending) = viewer.pending.take() {
            drop_frame_waiter(state, socket, pending.frame, acks);
        }
    }
    let release = match &state.control {
        Some(control) if control.socket == socket => {
            state.control = None;
            state.generation += 1;
            true
        }
        _ => false,
    };
    (had_viewer, release)
}

fn drop_frame_waiter(state: &mut TabState, socket: SocketId, frame: u64, acks: &mut Vec<u64>) {
    let Some(waiters) = state.frame_waiters.get_mut(&frame) else {
        return;
    };
    waiters.remove(&socket);
    if waiters.is_empty() {
        state.frame_waiters.remove(&frame);
        acks.push(frame);
    }
}

/// Relays one companion screencast frame to the tab's viewers. Every viewer
/// has at most one frame in flight; while it is busy, only the newest pending
/// frame is retained and older pending frames are acknowledged as dropped.
fn handle_frame(
    inner: &Arc<Inner>,
    tx: &tokio::sync::mpsc::UnboundedSender<ClientFrame>,
    tab: String,
    frame: u64,
    jpeg: Vec<u8>,
    width: u32,
    height: u32,
) {
    let relay = RelayFrame {
        frame,
        jpeg: Arc::new(jpeg),
        width,
        height,
    };
    let wire = wire_frame(&tab, &relay);
    let mut acks = Vec::new();
    let mut stop_stream = false;
    let mut release_bot = None;
    let mut removed_bot: Option<String> = None;
    {
        let mut tabs = inner.tabs.lock().expect("browser tabs mutex poisoned");
        let Some(state) = tabs.get_mut(&tab) else {
            let _ = tx.send(ClientFrame::FrameAck { tab, frame });
            return;
        };
        state.last_frame = Some(relay.jpeg.clone());
        if state.viewers.is_empty() {
            acks.push(frame);
        } else {
            let viewer_ids = state.viewers.keys().copied().collect::<Vec<_>>();
            let mut remove = Vec::new();
            for socket in viewer_ids {
                // Every viewer owes either delivery or a drop for this frame.
                // Pending viewers stay in the waiter set; immediately handled
                // ones are removed again below.
                state.frame_waiters.entry(frame).or_default().insert(socket);
                let busy = state
                    .viewers
                    .get(&socket)
                    .is_some_and(|viewer| viewer.in_flight.is_some());
                if busy {
                    let old = state
                        .viewers
                        .get_mut(&socket)
                        .and_then(|viewer| viewer.pending.replace(relay.clone()));
                    if let Some(old) = old {
                        drop_frame_waiter(state, socket, old.frame, &mut acks);
                    }
                    continue;
                }

                let old = state
                    .viewers
                    .get_mut(&socket)
                    .and_then(|viewer| viewer.pending.take());
                if let Some(old) = old {
                    drop_frame_waiter(state, socket, old.frame, &mut acks);
                }
                let sink = state.viewers.get(&socket).map(|viewer| viewer.sink.clone());
                let sent = sink.is_some_and(|sink| sink(wire.clone()));
                if sent {
                    if let Some(viewer) = state.viewers.get_mut(&socket) {
                        viewer.in_flight = Some(frame);
                    }
                } else {
                    remove.push(socket);
                }
                // Both a successful hand-off and a send failure complete this
                // viewer's share of the companion frame.
                drop_frame_waiter(state, socket, frame, &mut acks);
            }
            for socket in remove {
                let (_, release) = remove_viewer(state, socket, &mut acks);
                removed_bot = Some(state.bot_id.clone());
                if release {
                    release_bot = Some(state.bot_id.clone());
                }
            }
            stop_stream = state.viewers.is_empty();
        }
    }
    for ack in acks {
        let _ = tx.send(ClientFrame::FrameAck {
            tab: tab.clone(),
            frame: ack,
        });
    }
    if release_bot.is_some() || removed_bot.is_some() || stop_stream {
        let browser = Browser {
            inner: inner.clone(),
        };
        tokio::spawn(async move {
            if release_bot.is_some() {
                browser.release_input(&tab).await;
            }
            // Any dropped viewer, controlling or not, is told through a tab change.
            if let Some(bot_id) = removed_bot {
                browser.push_change(&bot_id);
            }
            if stop_stream {
                browser.stop_stream(&tab).await;
            }
        });
    }
}

/// A tab closed on the companion side. A kept tab is gone for good, so its
/// durable row goes with it; task tabs simply leave the ownership map.
fn handle_tab_closed(
    inner: &Arc<Inner>,
    tx: &tokio::sync::mpsc::UnboundedSender<ClientFrame>,
    tab: &str,
) {
    let removed = inner
        .tabs
        .lock()
        .expect("browser tabs mutex poisoned")
        .remove(tab);
    let Some(state) = removed else {
        return;
    };
    for frame in state.frame_waiters.keys() {
        let _ = tx.send(ClientFrame::FrameAck {
            tab: tab.to_owned(),
            frame: *frame,
        });
    }
    if let TabKind::Kept { kept_id } = state.kind {
        if let Err(error) = inner.store.remove_browser_kept_tab(&kept_id) {
            eprintln!("browser kept tab {kept_id} delete: {error}");
        }
    }
    let handler = inner
        .change_handler
        .lock()
        .expect("browser change mutex poisoned")
        .clone();
    if let Some(handler) = handler {
        handler(&state.bot_id);
    }
}

/// Per-bot harness backend: resolves the bot's profile from the roster and
/// its secrets from the bot store, and routes requests through the shared
/// supervised companion with the task as owner.
pub struct BotBrowser {
    browser: Browser,
    secrets: Arc<dyn storage::SecretStore>,
    bots: Arc<storage_sqlite::SqliteStorage>,
    bot_id: String,
}

impl BotBrowser {
    pub fn tools(
        browser: &Browser,
        secrets: Arc<dyn storage::SecretStore>,
        bots: Arc<storage_sqlite::SqliteStorage>,
        bot_id: String,
    ) -> harness::BrowserTools {
        harness::BrowserTools::new(Arc::new(Self {
            browser: browser.clone(),
            secrets,
            bots,
            bot_id,
        }))
    }
}

#[async_trait::async_trait]
impl harness::browser::BrowserBackend for BotBrowser {
    fn ready(&self) -> bool {
        self.browser.ready()
    }

    fn profile(&self) -> Result<Option<String>, String> {
        self.bots
            .bot(&self.bot_id)
            .map(|bot| bot.and_then(|bot| bot.browser_profile))
            .map_err(|error| error.to_string())
    }

    fn secret(&self, name: &str) -> Result<Option<String>, String> {
        self.secrets
            .secret_value(name)
            .map_err(|error| error.to_string())
    }

    async fn open(
        &self,
        owner: &str,
        profile: String,
        url: Option<String>,
        keep: bool,
    ) -> Result<Reply, String> {
        self.browser
            .open_task(&self.bot_id, owner, profile, url, keep)
            .await
    }

    async fn execute(&self, owner: &str, request: Request) -> Result<Reply, String> {
        self.browser
            .execute_task(&self.bot_id, owner, request)
            .await
    }

    async fn keep_tab(&self, owner: &str, tab: &str) -> Result<String, String> {
        self.browser
            .keep_task_tab(&self.bot_id, owner, tab)
            .await
    }

    async fn close_owner(&self, owner: &str) {
        let _ = self
            .browser
            .execute_task(
                &self.bot_id,
                owner,
                Request::CloseOwner {
                    owner: owner.to_owned(),
                },
            )
            .await;
    }

    fn tabs(&self, owner: &str) -> Vec<harness::browser::TaskTab> {
        self.browser
            .tabs_for_task(&self.bot_id, owner)
            .into_iter()
            .map(|tab| harness::browser::TaskTab {
                tab: tab.tab,
                url: tab.page.url,
                title: tab.page.title,
                kept: tab.kept,
                leased_to_owner: tab.kept && tab.task.as_deref() == Some(owner),
                leased_to_other: tab.kept && tab.task.as_ref().is_some_and(|task| task != owner),
                user_controlled: matches!(tab.control, TabControl::You | TabControl::Another),
            })
            .collect()
    }
}
