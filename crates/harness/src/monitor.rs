use std::{
    borrow::Cow,
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};

use environment::{Environment, MonitorEvent, MonitorEvents, ToolSpec};
use serde::Deserialize;
use storage::CallbackStore;
use tokio::time::Instant;

type Error = Box<dyn std::error::Error + Send + Sync>;

const LIFETIME: Duration = Duration::from_secs(60 * 60);
const NOISE_WINDOW: Duration = Duration::from_secs(60);
const NOISE_LIMIT: usize = 30;

pub const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: Cow::Borrowed("monitor"),
        description: Cow::Borrowed(
            "Run any shell command in the background in the working directory and return its monitor id immediately. Every stdout line wakes you as an event, so the command itself must decide what is worth a line: never stream raw logs or whole API responses. Filter with grep --line-buffered, aggregate with awk per interval, or poll with while sleep N; do ...; done and print only on change or threshold. Use line-buffered output. Monitors stop after 1 hour (re-arm if still needed) or when they print more than 30 lines a minute. Stop monitors you no longer need with unmonitor. Prefer tasks for actual work and monitors for waiting or watching.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"command":{"type":"string","description":"Shell command to run in the background"},"description":{"type":"string","description":"What this monitor is watching for"}},"required":["command","description"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("monitors"),
        description: Cow::Borrowed(
            "List running monitors with id, description, command, age, and lines delivered.",
        ),
        input_schema: Cow::Borrowed(r#"{"type":"object","properties":{}}"#),
    },
    ToolSpec {
        name: Cow::Borrowed("unmonitor"),
        description: Cow::Borrowed("Stop a running monitor by id."),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}"#,
        ),
    },
];

#[derive(Deserialize)]
struct Start {
    command: String,
    description: String,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

struct Monitor {
    description: String,
    command: String,
    started: Instant,
    lines: u64,
}

#[derive(Default)]
struct State {
    next: u64,
    running: HashMap<String, Monitor>,
}

struct Shared {
    environment: Arc<dyn Environment>,
    store: Arc<dyn CallbackStore>,
    wake: Box<dyn Fn() + Send + Sync>,
    state: Mutex<State>,
    lifetime: Duration,
}

/// Chat-owned background shell monitors. Every stdout line is committed to
/// the bot's pending-events outbox before the chat loop is woken, so delivery
/// uses the same durable input path as webhooks and callbacks.
pub struct MonitorTools {
    shared: Arc<Shared>,
}

impl MonitorTools {
    pub fn new(
        environment: Arc<dyn Environment>,
        store: Arc<dyn CallbackStore>,
        wake: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        Self::with_lifetime(environment, store, wake, LIFETIME)
    }

    /// Test/verification entrypoint; production monitors always use `new`.
    #[doc(hidden)]
    pub fn with_lifetime(
        environment: Arc<dyn Environment>,
        store: Arc<dyn CallbackStore>,
        wake: impl Fn() + Send + Sync + 'static,
        lifetime: Duration,
    ) -> Self {
        Self {
            shared: Arc::new(Shared {
                environment,
                store,
                wake: Box::new(wake),
                state: Mutex::new(State::default()),
                lifetime,
            }),
        }
    }

    pub async fn execute(&self, name: &str, arguments: &str) -> Result<String, Error> {
        match name {
            "monitor" => self.start(serde_json::from_str(arguments)?).await,
            "monitors" => {
                let _: serde_json::Value = serde_json::from_str(arguments)?;
                Ok(self.list())
            }
            "unmonitor" => self.stop(&serde_json::from_str::<Id>(arguments)?.id).await,
            _ => Err("unknown monitor tool".into()),
        }
    }

    async fn start(&self, args: Start) -> Result<String, Error> {
        if args.command.trim().is_empty() {
            return Err("monitor command must not be blank".into());
        }
        if args.description.trim().is_empty() {
            return Err("monitor description must not be blank".into());
        }
        let id = {
            let mut state = self
                .shared
                .state
                .lock()
                .expect("monitor state mutex poisoned");
            state.next += 1;
            format!("mon-{}", state.next)
        };
        {
            let mut state = self
                .shared
                .state
                .lock()
                .expect("monitor state mutex poisoned");
            state.running.insert(
                id.clone(),
                Monitor {
                    description: args.description,
                    command: args.command.clone(),
                    started: Instant::now(),
                    lines: 0,
                },
            );
        }
        let events = match self
            .shared
            .environment
            .start_monitor(&id, &args.command)
            .await
        {
            Ok(events) => events,
            Err(error) => {
                take(&self.shared, &id);
                return Err(error.into());
            }
        };
        // Shutdown may have drained the registry while the environment was
        // starting the process. Stop that process now instead of leaving it
        // owned by a dead harness.
        if !self
            .shared
            .state
            .lock()
            .expect("monitor state mutex poisoned")
            .running
            .contains_key(&id)
        {
            self.shared.environment.stop_monitor(&id).await?;
            return Err("monitor stopped during startup".into());
        }
        tokio::spawn(run_monitor(self.shared.clone(), id.clone(), events));
        Ok(id)
    }

    pub(crate) fn has_running(&self) -> bool {
        !self
            .shared
            .state
            .lock()
            .expect("monitor state mutex poisoned")
            .running
            .is_empty()
    }

    fn list(&self) -> String {
        let state = self
            .shared
            .state
            .lock()
            .expect("monitor state mutex poisoned");
        if state.running.is_empty() {
            return "no monitors".into();
        }
        let mut running: Vec<_> = state.running.iter().collect();
        running.sort_by_key(|(_, monitor)| monitor.started);
        running
            .into_iter()
            .map(|(id, monitor)| {
                format!(
                    "{id}  age {}  lines {}  description: {}  command: {}",
                    age(monitor.started),
                    monitor.lines,
                    monitor.description.escape_default(),
                    monitor.command.escape_default()
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    async fn stop(&self, id: &str) -> Result<String, Error> {
        if take(&self.shared, id).is_none() {
            return Err("monitor not found".into());
        }
        self.shared.environment.stop_monitor(id).await?;
        Ok(format!("stopped {id}"))
    }

    /// Stops every running monitor. Called before memory shutdown so no line
    /// can be queued into a harness whose owner is already going away.
    pub async fn shutdown(&self) {
        let monitors = drain(&self.shared);
        for (id, _) in monitors {
            if let Err(error) = self.shared.environment.stop_monitor(&id).await {
                eprintln!("monitor {id} stop failed during shutdown: {error}");
            }
        }
    }

    /// Best-effort synchronous termination for harness drop. `shutdown` is
    /// the awaited path; this backup also runs when an inner reference keeps
    /// the harness state alive past its owner.
    pub(crate) fn terminate(&self) {
        let monitors = drain(&self.shared);
        if monitors.is_empty() || tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        for (id, _) in monitors {
            let environment = self.shared.environment.clone();
            tokio::spawn(async move {
                let _ = environment.stop_monitor(&id).await;
            });
        }
    }
}

impl Drop for MonitorTools {
    fn drop(&mut self) {
        self.terminate();
    }
}

fn age(started: Instant) -> String {
    let seconds = started.elapsed().as_secs();
    if seconds >= 60 {
        format!("{}m {:02}s", seconds / 60, seconds % 60)
    } else {
        format!("{seconds}s")
    }
}

fn take(shared: &Shared, id: &str) -> Option<Monitor> {
    shared
        .state
        .lock()
        .expect("monitor state mutex poisoned")
        .running
        .remove(id)
}

fn drain(shared: &Shared) -> Vec<(String, Monitor)> {
    std::mem::take(
        &mut shared
            .state
            .lock()
            .expect("monitor state mutex poisoned")
            .running,
    )
    .into_iter()
    .collect()
}

fn emit(shared: &Shared, id: &str, payload: String) -> bool {
    let created_at = chrono::Utc::now().timestamp();
    match shared
        .store
        .add_pending_event("monitor", id, None, &payload, created_at)
    {
        Ok(_) => {
            (shared.wake)();
            true
        }
        Err(error) => {
            eprintln!("monitor {id} event could not be queued: {error}");
            false
        }
    }
}

fn running(shared: &Shared, id: &str) -> bool {
    shared
        .state
        .lock()
        .expect("monitor state mutex poisoned")
        .running
        .contains_key(id)
}

fn count_line(shared: &Shared, id: &str) {
    if let Some(monitor) = shared
        .state
        .lock()
        .expect("monitor state mutex poisoned")
        .running
        .get_mut(id)
    {
        monitor.lines += 1;
    }
}

async fn stop_with_event(shared: &Shared, id: &str, payload: String) {
    if let Err(error) = shared.environment.stop_monitor(id).await {
        eprintln!("monitor {id} stop failed: {error}");
    }
    emit(shared, id, payload);
}

async fn run_monitor(shared: Arc<Shared>, id: String, mut events: MonitorEvents) {
    let expires = tokio::time::sleep(shared.lifetime);
    tokio::pin!(expires);
    let mut recent = VecDeque::new();
    loop {
        tokio::select! {
            _ = &mut expires => {
                if let Some(monitor) = take(&shared, &id) {
                    let payload = format!(
                        "[expired after 1h] command: {}",
                        monitor.command.escape_default()
                    );
                    stop_with_event(&shared, &id, payload).await;
                }
                return;
            }
            event = events.recv() => {
                match event {
                    Some(MonitorEvent::Line { line }) => {
                        // unmonitor/shutdown remove the monitor before stopping
                        // the process; lines emitted during that stop are silent.
                        if !running(&shared, &id) {
                            return;
                        }
                        let now = Instant::now();
                        while recent
                            .front()
                            .is_some_and(|at| now.duration_since(*at) >= NOISE_WINDOW)
                        {
                            recent.pop_front();
                        }
                        recent.push_back(now);
                        if recent.len() > NOISE_LIMIT {
                            if take(&shared, &id).is_some() {
                                stop_with_event(
                                    &shared,
                                    &id,
                                    "[stopped: too noisy] more than 30 lines in 60 seconds; rewrite it with a tighter filter (grep --line-buffered, awk aggregation, or print only on change/threshold)".into(),
                                )
                                .await;
                            }
                            return;
                        }
                        if emit(&shared, &id, line) {
                            count_line(&shared, &id);
                        }
                    }
                    Some(MonitorEvent::Exit { code, stderr_tail }) => {
                        if take(&shared, &id).is_some() {
                            emit(&shared, &id, exit_event(code, &stderr_tail));
                        }
                        return;
                    }
                    None => {
                        if take(&shared, &id).is_some() {
                            emit(&shared, &id, "[killed]".into());
                        }
                        return;
                    }
                }
            }
        }
    }
}

fn exit_event(code: Option<i32>, stderr_tail: &str) -> String {
    match code {
        Some(0) => "[exit 0]".into(),
        Some(code) => {
            let tail = stderr_tail.trim_end();
            if tail.is_empty() {
                format!("[exit {code}]")
            } else {
                format!("[exit {code}]\nstderr tail:\n{tail}")
            }
        }
        None => "[killed]".into(),
    }
}
