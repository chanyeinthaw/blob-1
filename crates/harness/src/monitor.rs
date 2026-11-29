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

/// Lines kept for a job's exit event when it does not stream.
const OUTPUT_TAIL_LINES: usize = 20;

pub const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: Cow::Borrowed("job"),
        description: Cow::Borrowed(
            "Run a shell command in the background in the working directory; returns its job id at once. By default you hear back once, when it exits, with the exit code and the last lines of its output. Set stream to true to watch something live instead: then every stdout line wakes you as an event, so the command must decide what is worth a line. Filter with grep --line-buffered, aggregate with awk per interval, or poll with while sleep N; do ...; done and print only on change or threshold. Use line-buffered output, or lines arrive only at exit. A streaming job is stopped if it prints more than 30 lines a minute. Every job stops after 1 hour; start it again if still needed. Stop jobs you no longer need with stop_job. Use tasks for work that needs reasoning or tools; use jobs to run or watch commands.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"command":{"type":"string","description":"Shell command to run in the background"},"description":{"type":"string","description":"What this job does or watches for"},"stream":{"type":"boolean","description":"Wake on every stdout line instead of once at exit"}},"required":["command","description"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("jobs"),
        description: Cow::Borrowed(
            "List running jobs with id, description, command, whether they stream, age, and lines delivered.",
        ),
        input_schema: Cow::Borrowed(r#"{"type":"object","properties":{}}"#),
    },
    ToolSpec {
        name: Cow::Borrowed("stop_job"),
        description: Cow::Borrowed("Stop a running job by id."),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}"#,
        ),
    },
];

#[derive(Deserialize)]
struct Start {
    command: String,
    description: String,
    #[serde(default)]
    stream: bool,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

struct Monitor {
    description: String,
    command: String,
    stream: bool,
    /// Last stdout lines of a job that does not stream, for its terminal result.
    output_tail: VecDeque<String>,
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

/// Chat-owned background shell jobs. A streaming job commits every stdout
/// line, and every job its exit, to the bot's pending-events outbox before
/// waking the chat loop, the same durable input path webhooks and callbacks
/// use.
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
            "job" => self.start(serde_json::from_str(arguments)?).await,
            "jobs" => {
                let _: serde_json::Value = serde_json::from_str(arguments)?;
                Ok(self.list())
            }
            "stop_job" => self.stop(&serde_json::from_str::<Id>(arguments)?.id).await,
            _ => Err("unknown job tool".into()),
        }
    }

    async fn start(&self, args: Start) -> Result<String, Error> {
        if args.command.trim().is_empty() {
            return Err("job command must not be blank".into());
        }
        if args.description.trim().is_empty() {
            return Err("job description must not be blank".into());
        }
        let id = {
            let mut state = self
                .shared
                .state
                .lock()
                .expect("monitor state mutex poisoned");
            state.next += 1;
            format!("job-{}", state.next)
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
                    stream: args.stream,
                    output_tail: VecDeque::new(),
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
            return Err("job stopped during startup".into());
        }
        tokio::spawn(run_monitor(
            self.shared.clone(),
            id.clone(),
            args.stream,
            events,
        ));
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
            return "no jobs".into();
        }
        let mut running: Vec<_> = state.running.iter().collect();
        running.sort_by_key(|(_, monitor)| monitor.started);
        running
            .into_iter()
            .map(|(id, monitor)| {
                format!(
                    "{id}  {}  age {}  lines {}  description: {}  command: {}",
                    if monitor.stream { "streaming" } else { "at exit" },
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
        let Some(job) = take(&self.shared, id) else {
            return Err("job not found".into());
        };
        self.shared.environment.stop_monitor(id).await?;
        Ok(with_output(format!("stopped {id}"), &job.output_tail))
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
        .add_pending_event("job", id, None, &payload, created_at)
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

async fn run_monitor(shared: Arc<Shared>, id: String, stream: bool, mut events: MonitorEvents) {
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
                    stop_with_event(&shared, &id, with_output(payload, &monitor.output_tail)).await;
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
                        if !stream {
                            keep_output(&shared, &id, line);
                            continue;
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
                        if let Some(job) = take(&shared, &id) {
                            emit(&shared, &id, exit_event(code, &job.output_tail, &stderr_tail));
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

/// `[exit N]` (`[killed]` without a code), then the job's last output lines
/// when it did not stream, and the stderr tail when it failed.
fn exit_event(code: Option<i32>, output_tail: &VecDeque<String>, stderr_tail: &str) -> String {
    let event = with_output(
        match code {
            Some(code) => format!("[exit {code}]"),
            None => "[killed]".into(),
        },
        output_tail,
    );
    let stderr = stderr_tail.trim_end();
    if code.is_some_and(|code| code != 0) && !stderr.is_empty() {
        format!("{event}\nstderr tail:\n{stderr}")
    } else {
        event
    }
}

/// Appends a non-streaming job's buffered output to a terminal message.
fn with_output(message: String, output_tail: &VecDeque<String>) -> String {
    if output_tail.is_empty() {
        return message;
    }
    let lines = Vec::from_iter(output_tail.iter().map(String::as_str)).join("\n");
    format!("{message}\noutput tail:\n{lines}")
}

/// Buffers a non-streaming job's stdout line in its registry entry, so the
/// exit, expiry and stop_job results can all report it.
fn keep_output(shared: &Shared, id: &str, line: String) {
    if let Some(job) = shared
        .state
        .lock()
        .expect("monitor state mutex poisoned")
        .running
        .get_mut(id)
    {
        if job.output_tail.len() == OUTPUT_TAIL_LINES {
            job.output_tail.pop_front();
        }
        job.output_tail.push_back(line);
        job.lines += 1;
    }
}
