use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use clap::{CommandFactory, FromArgMatches, Parser, Subcommand, ValueEnum};
use storage::{
    BackupStore, Checkin, CheckinStore, ConfigStore, InboxStore, McpStore, MessengerStore,
    ModelRef, Provider, ProviderApi, ProviderId, ReasoningLevel, SkillStore,
};
use storage_sqlite::{AppKey, SqliteStorage};

mod backup;
mod browser;
mod github;
mod import;
mod nodes;
mod run;
mod runtime;
mod s3;
mod service;
mod webchat;
mod web;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Release builds stamp BLOB_1_VERSION; workspace builds report 0.0.0.
const VERSION: &str = match option_env!("BLOB_1_VERSION") {
    Some(v) if !v.is_empty() => v,
    _ => env!("CARGO_PKG_VERSION"),
};

#[derive(Parser)]
#[command(name = "blob-1")]
struct Cli {
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    #[arg(long, global = true)]
    workspace: Option<PathBuf>,
    #[arg(long, global = true)]
    skills_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Serve {
        #[arg(long, default_value = "127.0.0.1:7878")]
        web: std::net::SocketAddr,
        /// Absolute http(s) URL the web app is publicly reached at (e.g. via
        /// Tailscale Serve); OAuth callbacks and WebSocket origins use it
        /// instead of the Host header.
        #[arg(long)]
        public_url: Option<String>,
    },
    Web {
        #[command(subcommand)]
        command: WebCommand,
    },
    Watch {
        #[command(subcommand)]
        command: WatchCommand,
    },
    Checkin {
        #[command(subcommand)]
        command: CheckinCommand,
    },
    Schedule {
        #[command(subcommand)]
        command: ScheduleCommand,
    },
    Timezone {
        #[command(subcommand)]
        command: TimezoneCommand,
    },
    Home {
        #[command(subcommand)]
        command: HomeCommand,
    },
    Instructions {
        #[command(subcommand)]
        command: InstructionsCommand,
    },
    AutoRespond {
        #[command(subcommand)]
        command: AutoRespondCommand,
    },
    Mcp {
        #[command(subcommand)]
        command: McpCommand,
    },
    Messenger {
        #[command(subcommand)]
        command: MessengerCommand,
    },
    Provider {
        #[command(subcommand)]
        command: ProviderCommand,
    },
    Models {
        #[command(subcommand)]
        command: ModelsCommand,
    },
    Model {
        #[command(subcommand)]
        command: ModelCommand,
    },
    Reasoning {
        #[command(subcommand)]
        command: ReasoningCommand,
    },
    Skill {
        #[command(subcommand)]
        command: SkillCommand,
    },
    Chat {
        message: String,
    },
    /// Run as a remote executor node, dialing into a primary `serve`.
    Node {
        /// WebSocket URL of the primary, e.g. wss://host/ws/node.
        #[arg(long)]
        url: String,
        /// Root directory for bot workspaces (default ~/.blob-1/workspaces).
        #[arg(long)]
        workspaces: Option<PathBuf>,
    },
    /// Manage execution environments (remote nodes).
    Environment {
        #[command(subcommand)]
        command: EnvironmentCommand,
    },
    /// Run blob-1 as a per-user background service that starts at boot
    /// (systemd user unit on Linux, LaunchAgent on macOS).
    Service {
        #[command(subcommand)]
        command: ServiceCommand,
    },
    /// Manage a bot's secrets.
    Secret {
        /// Bot whose secrets to manage.
        #[arg(long, default_value = storage::DEFAULT_BOT_ID)]
        bot: String,
        #[command(subcommand)]
        command: SecretCommand,
    },
    /// Configure and manage encrypted S3 database backups.
    Backup {
        #[command(subcommand)]
        command: BackupCommand,
    },
    /// Re-encrypt all database secrets and app-key canaries under a new
    /// BLOB_1_APP_KEY; needs exclusive access — stop `serve` first.
    Rekey {
        /// Read the new BLOB_1_APP_KEY from stdin instead of prompting.
        #[arg(long)]
        new_key_stdin: bool,
    },
    /// Download a release and switch to it.
    Update {
        /// Version to install (default: newest on --channel).
        version: Option<String>,
        /// Channel to resolve the newest version from.
        #[arg(long, value_enum, default_value_t = runtime::Channel::Latest)]
        channel: runtime::Channel,
        /// Allow switching to an older version.
        #[arg(long)]
        allow_downgrade: bool,
        /// Repoint launcher symlinks without asking a running launcher to restart.
        #[arg(long)]
        no_restart: bool,
        /// Also install the browser companion (kept on later updates once installed).
        #[arg(long)]
        browser: bool,
    },
    /// Supervise `serve`, applying updates with database rollback.
    Launcher {
        #[arg(long, default_value = "127.0.0.1:7878")]
        web: std::net::SocketAddr,
        /// Absolute http(s) URL the web app is publicly reached at (e.g. via
        /// Tailscale Serve); OAuth callbacks and WebSocket origins use it
        /// instead of the Host header.
        #[arg(long)]
        public_url: Option<String>,
    },
}

#[derive(Subcommand)]
enum WebCommand {
    Password {
        #[command(subcommand)]
        command: WebPasswordCommand,
    },
}

#[derive(Subcommand)]
enum WebPasswordCommand {
    Set,
}

#[derive(Subcommand)]
enum WatchCommand {
    List,
    Remove { id: String },
}

#[derive(Subcommand)]
enum CheckinCommand {
    Show,
    Set {
        #[arg(long)]
        every: String,
        #[arg(long)]
        days: String,
        #[arg(long)]
        hours: String,
        #[arg(long)]
        no_discord_inbox: bool,
    },
    Off,
}

fn parse_checkin(every: &str, days: String, hours: &str, discord_inbox: bool) -> Result<Checkin> {
    let (number, multiplier) = [("m", 60_i64), ("h", 3600), ("d", 86400)]
        .into_iter()
        .find_map(|(unit, seconds)| every.strip_suffix(unit).map(|number| (number, seconds)))
        .ok_or("invalid interval")?;
    let every = number
        .parse::<i64>()?
        .checked_mul(multiplier)
        .ok_or("invalid interval")?;
    if every < 300 {
        return Err("interval must be at least 5 minutes".into());
    }
    let mut seen = std::collections::HashSet::new();
    for day in days.split(',') {
        if !matches!(day, "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat")
            || !seen.insert(day)
        {
            return Err("invalid days".into());
        }
    }
    let (start, end) = hours.split_once('-').ok_or("invalid hours")?;
    if start.len() != 2
        || end.len() != 2
        || !start.bytes().chain(end.bytes()).all(|b| b.is_ascii_digit())
    {
        return Err("invalid hours".into());
    }
    let start_hour: u8 = start.parse()?;
    let end_hour: u8 = end.parse()?;
    if start_hour >= end_hour || end_hour > 24 {
        return Err("invalid hours".into());
    }
    Ok(Checkin {
        every,
        days,
        start_hour,
        end_hour,
        discord_inbox,
    })
}

#[derive(Subcommand)]
enum ScheduleCommand {
    Add {
        #[arg(long, conflicts_with = "cron", required_unless_present = "cron")]
        at: Option<String>,
        #[arg(long, conflicts_with = "at", required_unless_present = "at")]
        cron: Option<String>,
        #[arg(long)]
        tz: Option<String>,
        #[arg(long, conflicts_with = "reply")]
        to: Option<String>,
        #[arg(long, conflicts_with = "to")]
        reply: Option<String>,
        text: String,
    },
    List,
    Remove {
        id: String,
    },
}

#[derive(Subcommand)]
enum TimezoneCommand {
    Show,
    Set { timezone: String },
}

#[derive(Subcommand)]
enum HomeCommand {
    /// List home destinations, one per messenger.
    Show,
    /// Set a messenger's home: a Discord channel id or dm:<user id>, or `web`.
    Set { messenger: String, target: Option<String> },
    /// Clear a messenger's home.
    Clear { messenger: String },
}

#[derive(Subcommand)]
enum AutoRespondCommand {
    Show,
    On,
    Off,
}

#[derive(Subcommand)]
enum InstructionsCommand {
    Show,
    Set { file: PathBuf },
    Reset,
}

#[derive(Subcommand)]
enum MessengerCommand {
    Allow {
        messenger: String,
        user_id: String,
    },
    Disallow {
        messenger: String,
        user_id: String,
    },
    List {
        messenger: String,
    },
    Token {
        #[command(subcommand)]
        command: MessengerTokenCommand,
    },
    Mode {
        #[command(subcommand)]
        command: MessengerModeCommand,
    },
    Reply {
        #[command(subcommand)]
        command: MessengerReplyCommand,
    },
    Access {
        #[command(subcommand)]
        command: MessengerAccessCommand,
    },
}

#[derive(Subcommand)]
enum MessengerAccessCommand {
    /// Show the default access policy and all allow/block rules.
    Show { messenger: String },
    /// Set the default access policy (`block` or `allow`).
    Default {
        messenger: String,
        effect: AccessEffectSetting,
    },
    /// Set an access rule (`allow` or `block`) for a person (`--user`, optionally `--server`/`--channel`)
    /// or for everyone in a server (`--server`) or channel/thread (`--channel`).
    Set {
        messenger: String,
        effect: AccessEffectSetting,
        #[arg(long)]
        user: Option<String>,
        #[arg(long, conflicts_with = "channel")]
        server: Option<String>,
        #[arg(long, conflicts_with = "server")]
        channel: Option<String>,
    },
    /// Remove an access rule.
    Remove {
        messenger: String,
        #[arg(long)]
        user: Option<String>,
        #[arg(long, conflicts_with = "channel")]
        server: Option<String>,
        #[arg(long, conflicts_with = "server")]
        channel: Option<String>,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum AccessEffectSetting {
    Allow,
    Block,
}

impl From<AccessEffectSetting> for storage::AccessEffect {
    fn from(effect: AccessEffectSetting) -> Self {
        match effect {
            AccessEffectSetting::Allow => Self::Allow,
            AccessEffectSetting::Block => Self::Block,
        }
    }
}

#[derive(Subcommand)]
enum MessengerReplyCommand {
    List {
        messenger: String,
    },
    /// Show or set the Discord-wide default reply mode.
    Default {
        messenger: String,
        mode: Option<ReplyModeSetting>,
    },
    Set {
        messenger: String,
        scope: ReplyScopeSetting,
        id: String,
        mode: ReplyModeSetting,
    },
    Clear {
        messenger: String,
        scope: ReplyScopeSetting,
        id: String,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum ReplyScopeSetting {
    Channel,
    Server,
}

impl From<ReplyScopeSetting> for storage::ReplyScope {
    fn from(scope: ReplyScopeSetting) -> Self {
        match scope {
            ReplyScopeSetting::Channel => Self::Channel,
            ReplyScopeSetting::Server => Self::Server,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum ReplyModeSetting {
    Auto,
    Thread,
    Direct,
}

impl From<ReplyModeSetting> for storage::ReplyMode {
    fn from(mode: ReplyModeSetting) -> Self {
        match mode {
            ReplyModeSetting::Auto => Self::Auto,
            ReplyModeSetting::Thread => Self::Thread,
            ReplyModeSetting::Direct => Self::Direct,
        }
    }
}

#[derive(Subcommand)]
enum MessengerModeCommand {
    List {
        messenger: String,
    },
    /// Show or set the Discord-wide default interaction mode.
    Default {
        messenger: String,
        mode: Option<ModeSetting>,
    },
    Set {
        messenger: String,
        scope: ModeScope,
        id: String,
        mode: ModeSetting,
        /// Discord server (guild) id; required when scope is `user`.
        #[arg(long)]
        guild: Option<String>,
    },
    Clear {
        messenger: String,
        scope: ModeScope,
        id: String,
        /// Discord server (guild) id; pass for guild-scoped user overrides, or omit to clear a migrated unassigned user override.
        #[arg(long)]
        guild: Option<String>,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum ModeScope {
    Channel,
    User,
    Server,
}

impl From<ModeScope> for storage::InteractionScope {
    fn from(scope: ModeScope) -> Self {
        match scope {
            ModeScope::Channel => Self::Channel,
            ModeScope::User => Self::User,
            ModeScope::Server => Self::Server,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum ModeSetting {
    MentionOnly,
    Always,
    Auto,
}

impl From<ModeSetting> for storage::InteractionMode {
    fn from(mode: ModeSetting) -> Self {
        match mode {
            ModeSetting::MentionOnly => Self::MentionOnly,
            ModeSetting::Always => Self::Always,
            ModeSetting::Auto => Self::Auto,
        }
    }
}

#[derive(Subcommand)]
enum MessengerTokenCommand {
    /// Reads the token from stdin, never from argv.
    Set {
        messenger: String,
    },
    Clear {
        messenger: String,
    },
}

#[derive(Subcommand)]
enum McpCommand {
    List,
    /// stdio: `agent mcp add <id> [--env K=V] -- <command> [args]`;
    /// http: `agent mcp add <id> --url <url> [--header 'Name: value']`; a value
    /// is literal, and `${VAR}` in it reads that environment variable
    Add {
        id: String,
        #[arg(long)]
        env: Vec<String>,
        #[arg(long)]
        url: Option<String>,
        #[arg(long)]
        header: Vec<String>,
        #[arg(last = true)]
        command: Vec<String>,
    },
    Remove {
        id: String,
    },
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    /// Prints the URL to open in a logged-in browser.
    Login {
        id: String,
        #[arg(long, default_value = "127.0.0.1:7878")]
        web: String,
    },
    /// Connect to a server and list its tools.
    Tools {
        id: String,
    },
}

#[derive(Subcommand)]
enum ProviderCommand {
    /// Add a provider. Reads the API key from stdin unless `--no-key` is passed.
    Add {
        id: String,
        #[arg(long)]
        api: Api,
        /// Provider base URL; defaults to `https://opencode.ai/inference/go` for `--api opencode-go`.
        #[arg(long)]
        base_url: Option<String>,
        /// Save the provider without an API key (for local endpoints).
        #[arg(long)]
        no_key: bool,
        /// Explicit model IDs for generic decision providers (repeatable; optional for Cloudflare /ai/run which auto-seeds Clef).
        #[arg(long = "model")]
        models: Vec<String>,
    },
    Key {
        #[command(subcommand)]
        command: ProviderKeyCommand,
    },
    List,
    Remove {
        id: String,
    },
}

#[derive(Subcommand)]
enum ProviderKeyCommand {
    /// Reads the provider API key from stdin, never from argv.
    Set {
        id: String,
    },
    Clear {
        id: String,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum Api {
    Responses,
    Completions,
    OpencodeGo,
    Decision,
}

#[derive(Subcommand)]
enum ModelsCommand {
    Refresh { provider: Option<String> },
    List,
}

#[derive(Subcommand)]
enum ModelCommand {
    Input {
        model: String,
        input: InputKind,
    },
    Set {
        model: String,
    },
    Compaction {
        model: String,
        #[arg(long)]
        reasoning: Option<ReasoningLevel>,
    },
    Utility {
        model: String,
        #[arg(long)]
        reasoning: Option<ReasoningLevel>,
    },
    Decision {
        model: String,
    },
    Map {
        model: String,
        pairs: Vec<String>,
    },
    Context {
        model: String,
        tokens: String,
    },
}

#[derive(Clone, clap::ValueEnum)]
enum InputKind {
    Text,
    Image,
}

#[derive(Subcommand)]
enum ReasoningCommand {
    Set { level: ReasoningLevel },
}

#[derive(Subcommand)]
enum SkillCommand {
    Add { dir: PathBuf },
    List,
    Remove { name: String },
}

#[derive(Subcommand)]
enum ServiceCommand {
    /// Install (or reinstall) and start the service. The app key comes from
    /// BLOB_1_APP_KEY or a prompt and is kept in a 0600 env file.
    Install {
        #[arg(long, default_value = "127.0.0.1:7878")]
        web: std::net::SocketAddr,
        #[arg(long)]
        public_url: Option<String>,
        /// Install a node that dials this primary URL instead (wss://host/ws/node).
        #[arg(long, value_name = "URL", conflicts_with = "public_url")]
        node: Option<String>,
        /// Node workspaces root (with --node).
        #[arg(long, requires = "node")]
        workspaces: Option<PathBuf>,
    },
    /// Restart the service.
    Restart {
        /// The node service.
        #[arg(long)]
        node: bool,
    },
    /// Stop the service and remove it and its env file.
    Uninstall {
        /// The node service.
        #[arg(long)]
        node: bool,
    },
}

#[derive(Subcommand)]
enum SecretCommand {
    /// List secret names (values are never shown).
    List,
    /// Create or replace a secret; the value is read from stdin.
    Set { name: String },
    /// Delete a secret.
    Remove { name: String },
    /// Print a one-time link (valid 10 minutes) where someone can enter a secret.
    Request {
        name: String,
        /// What to ask for, shown on the form.
        #[arg(long)]
        label: Option<String>,
    },
}

#[derive(Subcommand)]
enum BackupCommand {
    /// Show the backup configuration and last run status.
    Show,
    /// Configure the S3 destination; omitted flags keep their stored values.
    Config {
        #[arg(long)]
        endpoint: Option<String>,
        #[arg(long)]
        region: Option<String>,
        #[arg(long)]
        bucket: Option<String>,
        #[arg(long)]
        prefix: Option<String>,
        #[arg(long)]
        access_key: Option<String>,
        /// Read the secret access key from stdin.
        #[arg(long)]
        secret_key_stdin: bool,
        /// Path-style URLs (`endpoint/bucket/key`); bare flag = true,
        /// `--path-style=false` = virtual-hosted. Omitted keeps the stored value.
        #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true")]
        path_style: Option<bool>,
        /// Interval between backups: 30m, 6h, 7d (minimum 1h, default 24h).
        /// Omitted keeps the stored value.
        #[arg(long)]
        every: Option<String>,
        /// Backups to keep in S3; 0 keeps all (default 14). Omitted keeps
        /// the stored value.
        #[arg(long)]
        keep: Option<u32>,
        /// Enable scheduled backups. Omitted keeps the stored state.
        #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true", conflicts_with = "disabled")]
        enabled: Option<bool>,
        /// Disable scheduled backups. Omitted keeps the stored state.
        #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true")]
        disabled: Option<bool>,
    },
    /// Remove the backup configuration.
    Clear,
    /// Test the S3 connection.
    Test,
    /// Run a backup immediately.
    Now,
    /// List backups stored in S3.
    List,
    /// Restore a backup (`<key>` or `latest`); needs exclusive access —
    /// stop `serve` first. S3 flags override the target database config so
    /// restore still works when the target `agent.db` is missing or corrupt.
    Restore {
        target: String,
        #[arg(long)]
        endpoint: Option<String>,
        #[arg(long)]
        region: Option<String>,
        #[arg(long)]
        bucket: Option<String>,
        #[arg(long)]
        prefix: Option<String>,
        #[arg(long)]
        access_key: Option<String>,
        /// Read the secret access key from stdin (when overriding S3 config).
        #[arg(long)]
        secret_key_stdin: bool,
        /// Path-style URLs (`endpoint/bucket/key`); bare flag = true,
        /// `--path-style=false` = virtual-hosted.
        #[arg(long, num_args = 0..=1, require_equals = true, default_missing_value = "true")]
        path_style: Option<bool>,
    },
}

#[derive(Subcommand)]
enum EnvironmentCommand {
    /// List pending nodes and accepted environments.
    List,
    /// Accept a pending node as a named environment.
    Accept {
        /// Node id from `environment list`.
        node_id: String,
        /// Environment name (default: node's hostname).
        #[arg(long)]
        name: Option<String>,
    },
    /// Revoke an environment; its node falls back to pending.
    Revoke { name: String },
    /// Discard a pending node (e.g. to clear a slot pinned by a stale key).
    Deny { node_id: String },
    /// Rename an environment; bound bots follow the new name.
    Rename { name: String, to: String },
}

#[tokio::main]
async fn main() -> Result<()> {
    let matches = Cli::command().version(VERSION).get_matches();
    let cli = Cli::from_arg_matches(&matches)?;
    let data_dir = match cli.data_dir {
        Some(dir) => dir,
        None => default_data_dir()?,
    };
    std::fs::create_dir_all(&data_dir)?;
    let data_dir = data_dir.canonicalize()?;
    let workspace = cli.workspace.unwrap_or_else(|| data_dir.join("workspace"));
    let skills_dir = match cli.skills_dir {
        Some(dir) if !dir.is_absolute() => Some(std::env::current_dir()?.join(dir)),
        dir => dir,
    };
    match &cli.command {
        Command::Update {
            version,
            channel,
            allow_downgrade,
            no_restart,
            browser,
        } => {
            return runtime::update(runtime::UpdateOpts {
                current: VERSION,
                channel: *channel,
                version: version.clone(),
                allow_downgrade: *allow_downgrade,
                no_restart: *no_restart,
                browser: *browser,
            })
            .await;
        }
        Command::Launcher { web, public_url } => {
            if let Some(url) = public_url {
                web::public_url(url)?;
            }
            return runtime::launch(runtime::LauncherOpts {
                current: VERSION,
                data_dir,
                workspace,
                skills_dir,
                web: *web,
                public_url: public_url.clone(),
            })
            .await;
        }
        Command::Service { command } => {
            return service_command(command, &data_dir, &workspace, skills_dir.as_deref());
        }
        Command::Node { url, workspaces } => {
            // A node is a pure executor: it dials out and never opens the
            // primary's agent.db (which must not exist on node machines).
            return environment_node::run(environment_node::NodeOptions {
                url: url.clone(),
                workspaces: workspaces.clone(),
            })
            .await
            .map_err(|error| error.to_string().into());
        }
        _ => {}
    }
    let path = data_dir.join("agent.db");
    let app_key = std::env::var("BLOB_1_APP_KEY")
        .ok()
        .filter(|key| !key.is_empty())
        .map(AppKey::new);
    let app_key = if matches!(cli.command, Command::Serve { .. }) {
        Some(app_key.ok_or("set BLOB_1_APP_KEY")?)
    } else {
        app_key
    };
    // Restore never opens the live store: it takes both root maintenance
    // locks first, reads the config from a consistent copy (or CLI flags when
    // recovering over a missing/corrupt DB), and keeps those locks through
    // download and installation.
    if let Command::Backup {
        command:
            BackupCommand::Restore {
                target,
                endpoint,
                region,
                bucket,
                prefix,
                access_key,
                secret_key_stdin,
                path_style,
            },
    } = &cli.command
    {
        return backup_restore_command(
            &data_dir,
            app_key.clone(),
            target.clone(),
            RestoreS3Flags {
                endpoint: endpoint.clone(),
                region: region.clone(),
                bucket: bucket.clone(),
                prefix: prefix.clone(),
                access_key: access_key.clone(),
                secret_key_stdin: *secret_key_stdin,
                path_style: *path_style,
            },
        )
        .await;
    }
    if let Command::Rekey { new_key_stdin } = &cli.command {
        return rekey_command(&data_dir, app_key.clone(), *new_key_stdin);
    }
    // Other `backup` commands share the store like `secret`/`model` so a live
    // `serve` keeps working.
    let store = Arc::new(
        if matches!(
            cli.command,
            Command::Model { .. }
                | Command::Models { .. }
                | Command::Provider { .. }
                | Command::Reasoning { .. }
                | Command::Web { .. }
                | Command::Messenger { .. }
                | Command::Mcp { .. }
                | Command::Environment { .. }
                | Command::Secret { .. }
                | Command::Instructions { .. }
                | Command::AutoRespond { .. }
                | Command::Timezone { .. }
                | Command::Home { .. }
                | Command::Schedule { .. }
                | Command::Watch { .. }
                | Command::Checkin { .. }
                | Command::Backup {
                    command: BackupCommand::Show
                        | BackupCommand::Config { .. }
                        | BackupCommand::Clear
                        | BackupCommand::Test
                        | BackupCommand::Now
                        | BackupCommand::List,
                }
        ) {
            SqliteStorage::open_shared(path, app_key.clone())?
        } else {
            SqliteStorage::open(path, app_key.clone())?
        },
    );

    match cli.command {
        Command::Watch { command } => {
            let output = match command {
                WatchCommand::List => harness::watch::list(&store, store.as_ref())?,
                WatchCommand::Remove { id } => harness::watch::remove(&store, &id)?,
            };
            println!("{output}");
            Ok(())
        }
        Command::Checkin { command } => {
            match command {
                CheckinCommand::Show => match store.checkin()? {
                    Some(c) => println!(
                        "every {}s days {} hours {:02}-{:02} discord-inbox {}",
                        c.every,
                        c.days,
                        c.start_hour,
                        c.end_hour,
                        if c.discord_inbox { "on" } else { "off" }
                    ),
                    None => println!("off"),
                },
                CheckinCommand::Set {
                    every,
                    days,
                    hours,
                    no_discord_inbox,
                } => {
                    let checkin = parse_checkin(&every, days, &hours, !no_discord_inbox)?;
                    store.set_checkin(&checkin)?;
                    if !checkin.discord_inbox {
                        store.clear_inbox_pending("discord")?;
                    }
                }
                CheckinCommand::Off => {
                    store.clear_checkin()?;
                    store.clear_inbox_pending("discord")?;
                }
            }
            Ok(())
        }
        Command::Schedule { command } => {
            let output = match command {
                ScheduleCommand::Add {
                    at,
                    cron,
                    tz,
                    to,
                    reply,
                    text,
                } => harness::schedule::add(
                    &store,
                    store.as_ref(),
                    harness::schedule::Add {
                        text,
                        at,
                        cron,
                        tz,
                        to,
                        reply,
                    },
                )?,
                ScheduleCommand::List => harness::schedule::list(&store)?,
                ScheduleCommand::Remove { id } => harness::schedule::remove(&store, &id)?,
            };
            println!("{output}");
            Ok(())
        }
        Command::Timezone { command } => {
            match command {
                TimezoneCommand::Show => println!("{}", store.timezone()?),
                TimezoneCommand::Set { timezone } => store.set_timezone(&timezone)?,
            }
            Ok(())
        }
        Command::Home { command } => {
            match command {
                HomeCommand::Show => {
                    for home in store.homes()? {
                        println!("{} {}", home.messenger, home.target);
                    }
                }
                HomeCommand::Set { messenger, target } => {
                    set_home(&store, &messenger, Some(target.as_deref().unwrap_or("")))?
                }
                HomeCommand::Clear { messenger } => set_home(&store, &messenger, None)?,
            }
            Ok(())
        }
        Command::Instructions { command } => instructions(&store, command),
        Command::AutoRespond { command } => {
            match command {
                AutoRespondCommand::Show => {
                    let enabled = store.auto_respond()?;
                    let has_gate =
                        store.utility_model()?.is_some() || store.decision_model()?.is_some();
                    if !enabled {
                        println!("off");
                    } else if has_gate {
                        println!("on");
                    } else {
                        println!("on (inactive: no decision or utility model configured)");
                    }
                }
                AutoRespondCommand::On => store.set_auto_respond(true)?,
                AutoRespondCommand::Off => store.set_auto_respond(false)?,
            }
            Ok(())
        }
        Command::Messenger { command } => messenger(&store, command).await,
        Command::Mcp { command } => mcp_command(&store, command).await,
        Command::Web {
            command:
                WebCommand::Password {
                    command: WebPasswordCommand::Set,
                },
        } => web::set_password(&store),
        Command::Serve {
            web: addr,
            public_url,
        } => {
            let public_url = public_url.map(|raw| web::public_url(&raw)).transpose()?;
            store.set_public_url(
                public_url
                    .as_ref()
                    .map(|url| url.as_str().trim_end_matches('/')),
            )?;
            let listener = tokio::net::TcpListener::bind(addr).await?;
            std::fs::create_dir_all(&workspace)?;
            let workspace = workspace.canonicalize()?;
            let pinned_workspace = harness::PinnedWorkspace::open(&workspace)?;
            let mcp = mcp::Mcp::new(store.clone());
            let mcp_for_web = mcp.clone();
            let mcp_shutdown = mcp.clone();
            let nodes = nodes::NodeRegistry::new(store.clone());
            let browser = browser::Browser::start(&data_dir, store.clone());
            let registry = run::BotRegistry::new(
                store.clone(),
                data_dir.clone(),
                app_key.clone(),
                workspace.clone(),
                pinned_workspace.clone(),
                skills_dir.clone(),
                mcp,
                nodes.clone(),
                browser.clone(),
            );
            registry.start_all().await?;
            runtime::mark_ready();
            let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
            let shutdown_tx = Arc::new(shutdown_tx);
            let mut interrupt =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
            let mut terminate =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
            let signal_tx = shutdown_tx.clone();
            tokio::spawn(async move {
                tokio::select! { _ = interrupt.recv() => {}, _ = terminate.recv() => {} }
                let _ = signal_tx.send(true);
            });
            // Scheduled backups share the web UI's run lock so a manual
            // `backup.run` and a due tick can't overlap.
            let backup_runner = Arc::new(web::BackupRunner::default());
            tokio::spawn(backup_scheduler(
                store.clone(),
                data_dir.clone(),
                app_key.clone(),
                backup_runner.clone(),
                shutdown_rx.clone(),
            ));
            let web_result = web::serve(
                listener,
                store,
                registry.clone(),
                nodes.clone(),
                mcp_for_web,
                shutdown_rx,
                public_url,
                browser.clone(),
                data_dir,
                app_key,
                backup_runner,
            )
            .await;
            browser.shutdown().await;
            registry.shutdown_all().await;
            mcp_shutdown.shutdown().await;
            web_result
        }
        Command::Provider { command } => provider(&store, command),
        Command::Models { command } => models(&store, command).await,
        Command::Model { command } => model_command(&store, command),
        Command::Reasoning {
            command: ReasoningCommand::Set { level },
        } => {
            let mut settings = store.settings()?;
            settings.reasoning = level;
            store.save_settings(settings)?;
            Ok(())
        }
        Command::Skill { command } => skill(&store, command),
        Command::Chat { message } => {
            std::fs::create_dir_all(&workspace)?;
            let workspace = workspace.canonicalize()?;
            run::chat(store, &workspace, data_dir.join("skills"), skills_dir.as_deref(), message).await
        }
        Command::Environment { command } => environment_command(&store, &command),
        Command::Secret { bot, command } => {
            secret_command(&store, &data_dir, app_key, &bot, &command)
        }
        Command::Backup { command } => backup_command(store, &data_dir, app_key, command).await,
        Command::Rekey { .. } => unreachable!("rekey is handled before opening the store"),
        Command::Update { .. }
        | Command::Launcher { .. }
        | Command::Node { .. }
        | Command::Service { .. } => unreachable!(),
    }
}

/// Sets or clears one messenger's home. Discord takes a numeric channel id
/// or `dm:<user id>`; the web chat has one conversation, so its target is
/// fixed.
fn set_home(store: &SqliteStorage, messenger: &str, target: Option<&str>) -> Result<()> {
    let target = match (messenger, target) {
        (_, None) => None,
        ("web", Some(_)) => Some(crate::webchat::HOME_TARGET),
        ("discord", Some(target)) => {
            let id = target.strip_prefix("dm:").unwrap_or(target);
            if !id.bytes().all(|b| b.is_ascii_digit()) || id.parse::<u64>().map_or(true, |id| id == 0)
            {
                return Err(
                    "discord home must be a numeric channel id or dm:<numeric user id>".into(),
                );
            }
            Some(target)
        }
        _ => return Err("home messenger must be discord or web".into()),
    };
    store.set_home(messenger, target)?;
    Ok(())
}

fn instructions(store: &SqliteStorage, command: InstructionsCommand) -> Result<()> {
    match command {
        InstructionsCommand::Show => print!(
            "{}",
            store
                .instructions()?
                .as_deref()
                .unwrap_or(harness::DEFAULT_INSTRUCTIONS)
        ),
        InstructionsCommand::Set { file } => {
            let text = if file == std::path::Path::new("-") {
                let mut text = String::new();
                std::io::stdin().read_to_string(&mut text)?;
                text
            } else {
                std::fs::read_to_string(file)?
            };
            set_instructions(store, &text)?;
        }
        InstructionsCommand::Reset => store.set_instructions(None)?,
    }
    Ok(())
}

fn set_instructions(store: &SqliteStorage, text: &str) -> Result<()> {
    if text.trim().is_empty() {
        return Err("Instructions cannot be blank".into());
    }
    store.set_instructions(Some(text))?;
    Ok(())
}

fn provider(store: &SqliteStorage, command: ProviderCommand) -> Result<()> {
    match command {
        ProviderCommand::Add {
            id,
            api,
            base_url,
            no_key,
            models,
        } => {
            if id.is_empty() || id.contains('/') {
                return Err(format!(
                    "invalid provider id: {id:?}; it must be non-empty and contain no '/'"
                )
                .into());
            }
            let provider_api = match api {
                Api::Responses => ProviderApi::OpenAiResponses,
                Api::Completions => ProviderApi::OpenAiCompletions,
                Api::OpencodeGo => ProviderApi::OpenCodeGo,
                Api::Decision => ProviderApi::Decision,
            };
            let base_url = match (provider_api, base_url) {
                (_, Some(base_url)) => base_url,
                (ProviderApi::OpenCodeGo, None) => "https://opencode.ai/inference/go".to_owned(),
                (_, None) => return Err("--base-url is required".into()),
            };
            let explicit_models: Vec<storage::DiscoveredModel> = models
                .into_iter()
                .map(|m| m.trim().to_owned())
                .filter(|m| !m.is_empty())
                .map(|id| storage::DiscoveredModel {
                    id,
                    context_window: None,
                })
                .collect();
            if provider_api.is_decision() && !run::valid_http_url(&base_url) {
                return Err("Base URL must be a valid http(s) URL".into());
            }
            if provider_api.is_decision()
                && !llm_rig::is_cloudflare_ai_url(&base_url)
                && explicit_models.is_empty()
            {
                return Err(
                    "non-Cloudflare decision providers require at least one --model <id>".into(),
                );
            }
            let api_key = if no_key {
                None
            } else {
                store.require_key()?;
                let mut key = String::new();
                std::io::stdin().read_to_string(&mut key)?;
                let key = key.trim().to_owned();
                if key.is_empty() {
                    return Err(
                        "provider API key is empty; pipe it on stdin or pass --no-key".into(),
                    );
                }
                Some(key)
            };
            let provider_id = ProviderId(id);
            if store
                .providers()?
                .iter()
                .any(|p| p.id == provider_id && (provider_api.is_decision() || p.api.is_decision()))
            {
                return Err(format!("provider {} already exists", provider_id.0).into());
            }
            store.save_provider(
                Provider {
                    id: provider_id.clone(),
                    api: provider_api,
                    base_url: base_url.clone(),
                    has_api_key: api_key.is_some(),
                },
                api_key.as_deref(),
            )?;
            if provider_api.is_decision() {
                let seeded = if !explicit_models.is_empty() {
                    explicit_models
                } else if llm_rig::is_cloudflare_ai_url(&base_url) {
                    llm_rig::cloudflare_decision_models()
                } else {
                    Vec::new()
                };
                if !seeded.is_empty() {
                    store.replace_models(&provider_id, seeded)?;
                }
            }
        }
        ProviderCommand::Key { command } => match command {
            ProviderKeyCommand::Set { id } => {
                store.require_key()?;
                let mut key = String::new();
                std::io::stdin().read_to_string(&mut key)?;
                let key = key.trim().to_owned();
                if key.is_empty() {
                    return Err("provider API key is empty".into());
                }
                store.set_provider_api_key(&ProviderId(id), Some(&key))?;
            }
            ProviderKeyCommand::Clear { id } => {
                store.set_provider_api_key(&ProviderId(id), None)?;
            }
        },
        ProviderCommand::List => {
            for provider in store.providers()? {
                let api = match provider.api {
                    ProviderApi::OpenAiResponses => "responses",
                    ProviderApi::OpenAiCompletions => "completions",
                    ProviderApi::OpenCodeGo => "opencode-go",
                    ProviderApi::Decision => "decision",
                };
                let key_status = if provider.has_api_key {
                    "key set"
                } else {
                    "no key"
                };
                println!(
                    "{}\t{api}\t{}\t{key_status}",
                    provider.id.0, provider.base_url
                );
            }
        }
        ProviderCommand::Remove { id } => store.remove_provider(&ProviderId(id))?,
    }
    Ok(())
}

async fn models(store: &SqliteStorage, command: ModelsCommand) -> Result<()> {
    match command {
        ModelsCommand::Refresh { provider } => {
            let providers = store.providers()?;
            let selected: Vec<&Provider> = match &provider {
                Some(id) => vec![providers
                    .iter()
                    .find(|candidate| &candidate.id.0 == id)
                    .ok_or_else(|| format!("unknown provider: {id}"))?],
                None => providers.iter().collect(),
            };
            for provider in selected {
                let count = refresh_provider(store, provider).await?;
                println!("{}: {} models", provider.id.0, count);
            }
        }
        ModelsCommand::List => {
            let settings = store.settings()?;
            println!("reasoning: {}", settings.reasoning.as_str());
            let default = settings.default_model;
            let compaction = settings.compaction_model;
            let utility = store.utility_model()?;
            for provider in store.providers()? {
                for model in store.models(&provider.id)? {
                    let marker = match &default {
                        Some(default)
                            if default.provider == model.provider && default.model == model.id =>
                        {
                            "*"
                        }
                        _ => " ",
                    };
                    let compaction_marker = if compaction.as_ref().is_some_and(|selected| {
                        selected.provider == model.provider && selected.model == model.id
                    }) {
                        "c"
                    } else {
                        " "
                    };
                    let utility_marker = if utility.as_ref().is_some_and(|(selected, _)| {
                        selected.provider == model.provider && selected.model == model.id
                    }) {
                        "u"
                    } else {
                        " "
                    };
                    let utility_reasoning = if utility_marker == "u" {
                        format!(
                            "\tutility reasoning: {}",
                            utility
                                .as_ref()
                                .and_then(|(_, level)| *level)
                                .unwrap_or(ReasoningLevel::Low)
                                .as_str()
                        )
                    } else {
                        String::new()
                    };
                    let override_level = if compaction_marker == "c" {
                        settings
                            .compaction_reasoning
                            .map(|level| format!("\tcompaction reasoning: {}", level.as_str()))
                            .unwrap_or_default()
                    } else {
                        String::new()
                    };
                    let context = match (model.effective_context(), model.context_window) {
                        (Some(limit), Some(window)) if limit < window => {
                            format!("\t{limit} (of {window})")
                        }
                        (Some(limit), _) => format!("\t{limit}"),
                        _ => String::new(),
                    };
                    let map = model
                        .reasoning_map
                        .iter()
                        .map(|(level, value)| {
                            format!("{}={}", level.as_str(), value.as_deref().unwrap_or("-"))
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    let map = if map.is_empty() {
                        String::new()
                    } else {
                        format!("\t{map}")
                    };
                    let images = if model.images { "\timage" } else { "" };
                    println!(
                        "{marker}{compaction_marker}{utility_marker} {}/{}{context}{map}{override_level}{utility_reasoning}{images}",
                        provider.id.0, model.id
                    );
                }
            }
        }
    }
    Ok(())
}

async fn refresh_provider(store: &SqliteStorage, provider: &Provider) -> Result<usize> {
    if provider.api.is_decision() {
        let existing = store.models(&provider.id)?;
        if !llm_rig::is_cloudflare_ai_url(&provider.base_url) {
            return Ok(existing.len());
        }
        // Merge built-in Cloudflare Clef models while preserving any explicitly
        // registered model IDs on this provider.
        let mut merged = llm_rig::cloudflare_decision_models();
        for model in existing {
            if !merged.iter().any(|m| m.id == model.id) {
                merged.push(storage::DiscoveredModel {
                    id: model.id,
                    context_window: model.context_window,
                });
            }
        }
        let count = merged.len();
        store.replace_models(&provider.id, merged)?;
        return Ok(count);
    }
    let key = api_key(store, provider)?;
    let models = llm_rig::discover(provider, &key).await?;
    let count = models.len();
    store.replace_models(&provider.id, models)?;
    Ok(count)
}

fn known_model(store: &SqliteStorage, model: &str) -> Result<storage::Model> {
    let (provider, id) = model.split_once('/').ok_or("expected <provider>/<model>")?;
    let provider = ProviderId(provider.to_owned());
    store
        .models(&provider)?
        .into_iter()
        .find(|known| known.id == id)
        .ok_or_else(|| {
            format!(
                "unknown model {}/{id}; run `agent models refresh` first",
                provider.0
            )
            .into()
        })
}

fn known_model_with_provider(
    store: &SqliteStorage,
    model: &str,
) -> Result<(storage::Provider, storage::Model)> {
    let model = known_model(store, model)?;
    let provider = store
        .providers()?
        .into_iter()
        .find(|p| p.id == model.provider)
        .ok_or_else(|| format!("unknown provider: {}", model.provider.0))?;
    Ok((provider, model))
}

fn model_command(store: &SqliteStorage, command: ModelCommand) -> Result<()> {
    match command {
        ModelCommand::Input { model, input } => {
            let images = matches!(input, InputKind::Image);
            if model.contains('/') {
                let model = known_model(store, &model)?;
                store.set_images(&model.provider, &model.id, images)?;
            } else {
                let provider = ProviderId(model);
                if !store.providers()?.iter().any(|item| item.id == provider) {
                    return Err(format!("unknown provider: {}", provider.0).into());
                }
                for model in store.models(&provider)? {
                    store.set_images(&provider, &model.id, images)?;
                }
            }
        }
        ModelCommand::Set { model } => {
            let (provider, model) = known_model_with_provider(store, &model)?;
            if provider.api.is_decision() {
                return Err("decision models can only be used in the Decision slot".into());
            }
            let mut settings = store.settings()?;
            settings.default_model = Some(ModelRef {
                provider: model.provider,
                model: model.id,
            });
            store.save_settings(settings)?;
        }
        ModelCommand::Compaction { model, reasoning } => {
            let mut settings = store.settings()?;
            if model == "-" {
                settings.compaction_model = None;
                settings.compaction_reasoning = None;
            } else {
                let (provider, model) = known_model_with_provider(store, &model)?;
                if provider.api.is_decision() {
                    return Err("decision models can only be used in the Decision slot".into());
                }
                settings.compaction_model = Some(ModelRef {
                    provider: model.provider,
                    model: model.id,
                });
                settings.compaction_reasoning = reasoning;
            }
            store.save_settings(settings)?;
        }
        ModelCommand::Utility { model, reasoning } => {
            let selected = if model == "off" {
                None
            } else {
                let (provider, model) = known_model_with_provider(store, &model)?;
                if provider.api.is_decision() {
                    return Err("decision models can only be used in the Decision slot".into());
                }
                Some((
                    ModelRef {
                        provider: model.provider,
                        model: model.id,
                    },
                    reasoning,
                ))
            };
            store.set_utility_model(selected)?;
        }
        ModelCommand::Decision { model } => {
            let selected = if model == "off" || model == "-" {
                None
            } else {
                let (provider, model) = known_model_with_provider(store, &model)?;
                if !provider.api.is_decision() {
                    return Err("only decision providers can be used in the Decision slot".into());
                }
                Some(ModelRef {
                    provider: model.provider,
                    model: model.id,
                })
            };
            store.set_decision_model(selected.as_ref())?;
        }
        ModelCommand::Map { model, pairs } => {
            let model = known_model(store, &model)?;
            let mut map = BTreeMap::new();
            for pair in pairs {
                let (level, value) = pair.split_once('=').ok_or("expected level=value")?;
                if value.is_empty() {
                    return Err("reasoning value cannot be empty".into());
                }
                map.insert(level.parse()?, (value != "-").then(|| value.to_owned()));
            }
            store.set_reasoning_map(&model.provider, &model.id, map)?;
        }
        ModelCommand::Context { model, tokens } => {
            let model = known_model(store, &model)?;
            let limit = if tokens == "-" {
                None
            } else {
                let value = tokens
                    .parse::<u32>()
                    .map_err(|_| "expected a positive token count or -")?;
                if value == 0 {
                    return Err("context limit must be greater than zero".into());
                }
                Some(value)
            };
            store.set_context_limit(&model.provider, &model.id, limit)?;
        }
    }
    Ok(())
}

fn skill(store: &SqliteStorage, command: SkillCommand) -> Result<()> {
    match command {
        SkillCommand::Add { dir } => {
            let name = import::add(store, &dir)?;
            println!("added {name}");
        }
        SkillCommand::List => {
            for skill in store.skills()? {
                println!("{}\t{}", skill.name, skill.description);
            }
        }
        SkillCommand::Remove { name } => import::remove(store, &name)?,
    }
    Ok(())
}

pub(crate) fn valid_discord_id(id: &str) -> bool {
    (17..=20).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

async fn messenger(store: &SqliteStorage, command: MessengerCommand) -> Result<()> {
    match command {
        MessengerCommand::Allow { messenger, user_id } => store.allow_user(&messenger, &user_id)?,
        MessengerCommand::Disallow { messenger, user_id } => {
            store.disallow_user(&messenger, &user_id)?;
        }
        MessengerCommand::List { messenger } => {
            for user in store.allowed_users(&messenger)? {
                println!("{user}");
            }
        }
        MessengerCommand::Token { command } => {
            if command.messenger() != "discord" {
                return Err(format!("unknown messenger: {}", command.messenger()).into());
            }
            store.require_key()?;
            match command {
                MessengerTokenCommand::Set { messenger } => {
                    let mut token = String::new();
                    std::io::stdin().read_to_string(&mut token)?;
                    let token = token.trim().to_owned();
                    if token.is_empty() {
                        return Err("token cannot be empty".into());
                    }
                    if let Err(error) = messenger_discord::validate_token(&token).await {
                        return Err(error.into());
                    }
                    store.set_messenger_token(&messenger, Some(&token))?;
                }
                MessengerTokenCommand::Clear { messenger } => {
                    store.set_messenger_token(&messenger, None)?;
                }
            }
        }
        MessengerCommand::Mode { command } => match command {
            MessengerModeCommand::List { messenger } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                println!(
                    "default {}",
                    store
                        .messenger_defaults(&messenger)?
                        .interaction_mode
                        .as_str()
                );
                for item in store.interaction_modes(&messenger)? {
                    match item.guild_id {
                        Some(guild) => println!(
                            "{} {} {} guild={guild}",
                            item.scope.as_str(),
                            item.target_id,
                            item.mode.as_str()
                        ),
                        None => println!(
                            "{} {} {}",
                            item.scope.as_str(),
                            item.target_id,
                            item.mode.as_str()
                        ),
                    }
                }
            }
            MessengerModeCommand::Set {
                messenger,
                scope,
                id,
                mode,
                guild,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if !valid_discord_id(&id) {
                    return Err("Discord IDs must be 17–20 digits".into());
                }
                let scope: storage::InteractionScope = scope.into();
                match (scope, guild.as_deref()) {
                    (
                        storage::InteractionScope::Channel | storage::InteractionScope::Server,
                        Some(_),
                    ) => {
                        return Err("--guild applies only to user overrides".into());
                    }
                    (storage::InteractionScope::User, None) => {
                        return Err("--guild <GUILD_ID> is required for user overrides".into());
                    }
                    (storage::InteractionScope::User, Some(g)) if !valid_discord_id(g) => {
                        return Err("Discord guild IDs must be 17–20 digits".into());
                    }
                    _ => {}
                }
                store.set_interaction_mode(
                    &messenger,
                    scope,
                    guild.as_deref(),
                    &id,
                    mode.into(),
                )?;
            }
            MessengerModeCommand::Clear {
                messenger,
                scope,
                id,
                guild,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if id.is_empty() {
                    return Err("target ID cannot be empty".into());
                }
                let scope: storage::InteractionScope = scope.into();
                if scope != storage::InteractionScope::User && guild.is_some() {
                    return Err("--guild applies only to user overrides".into());
                }
                let guild_ref = guild.as_deref().filter(|g| !g.is_empty());
                store.clear_interaction_mode(&messenger, scope, guild_ref, &id)?;
            }
            MessengerModeCommand::Default { messenger, mode } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                match mode {
                    Some(mode) => store.set_default_interaction_mode(&messenger, mode.into())?,
                    None => println!(
                        "{}",
                        store
                            .messenger_defaults(&messenger)?
                            .interaction_mode
                            .as_str()
                    ),
                }
            }
        },
        MessengerCommand::Reply { command } => match command {
            MessengerReplyCommand::List { messenger } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                println!(
                    "default {}",
                    store.messenger_defaults(&messenger)?.reply_mode.as_str()
                );
                for item in store.reply_modes(&messenger)? {
                    println!(
                        "{} {} {}",
                        item.scope.as_str(),
                        item.target_id,
                        item.mode.as_str()
                    );
                }
            }
            MessengerReplyCommand::Set {
                messenger,
                scope,
                id,
                mode,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if !valid_discord_id(&id) {
                    return Err("Discord IDs must be 17–20 digits".into());
                }
                store.set_reply_mode(&messenger, scope.into(), &id, mode.into())?;
            }
            MessengerReplyCommand::Clear {
                messenger,
                scope,
                id,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if id.is_empty() {
                    return Err("target ID cannot be empty".into());
                }
                store.clear_reply_mode(&messenger, scope.into(), &id)?;
            }
            MessengerReplyCommand::Default { messenger, mode } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                match mode {
                    Some(mode) => store.set_default_reply_mode(&messenger, mode.into())?,
                    None => println!(
                        "{}",
                        store.messenger_defaults(&messenger)?.reply_mode.as_str()
                    ),
                }
            }
        },
        MessengerCommand::Access { command } => match command {
            MessengerAccessCommand::Show { messenger } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                println!("default {}", store.default_access(&messenger)?.as_str());
                for rule in store.access_rules(&messenger)? {
                    let who = rule.user_id.as_deref().unwrap_or("everyone");
                    match rule.scope_id {
                        Some(scope_id) => println!(
                            "{} {} {} {}",
                            rule.effect.as_str(),
                            who,
                            rule.scope.as_str(),
                            scope_id
                        ),
                        None => {
                            println!("{} {} {}", rule.effect.as_str(), who, rule.scope.as_str())
                        }
                    }
                }
            }
            MessengerAccessCommand::Default { messenger, effect } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                store.set_default_access(&messenger, effect.into())?;
            }
            MessengerAccessCommand::Set {
                messenger,
                effect,
                user,
                server,
                channel,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if let Some(ref u) = user {
                    if !valid_discord_id(u) {
                        return Err("Discord user IDs must be 17–20 digits".into());
                    }
                }
                let (scope, scope_id) = match (server.as_deref(), channel.as_deref()) {
                    (None, None) => {
                        if user.is_none() {
                            return Err(
                                "specify --user, --server, or --channel (use `access default` for everyone globally)"
                                    .into(),
                            );
                        }
                        (storage::AccessScope::Global, None)
                    }
                    (Some(s), None) => {
                        if !valid_discord_id(s) {
                            return Err("Discord server IDs must be 17–20 digits".into());
                        }
                        (storage::AccessScope::Server, Some(s))
                    }
                    (None, Some(c)) => {
                        if !valid_discord_id(c) {
                            return Err("Discord channel IDs must be 17–20 digits".into());
                        }
                        (storage::AccessScope::Channel, Some(c))
                    }
                    (Some(_), Some(_)) => {
                        return Err("cannot specify both --server and --channel".into());
                    }
                };
                store.set_access_rule(
                    &messenger,
                    user.as_deref(),
                    scope,
                    scope_id,
                    effect.into(),
                )?;
            }
            MessengerAccessCommand::Remove {
                messenger,
                user,
                server,
                channel,
            } => {
                if messenger != "discord" {
                    return Err(format!("unknown messenger: {messenger}").into());
                }
                if user.as_deref() == Some("") {
                    return Err("user ID cannot be empty".into());
                }
                let (scope, scope_id) = match (server.as_deref(), channel.as_deref()) {
                    (None, None) => {
                        if user.is_none() {
                            return Err("specify --user, --server, or --channel".into());
                        }
                        (storage::AccessScope::Global, None)
                    }
                    (Some(s), None) if !s.is_empty() => (storage::AccessScope::Server, Some(s)),
                    (None, Some(c)) if !c.is_empty() => (storage::AccessScope::Channel, Some(c)),
                    (Some(_), Some(_)) => {
                        return Err("cannot specify both --server and --channel".into());
                    }
                    _ => return Err("scope ID cannot be empty".into()),
                };
                store.remove_access_rule(&messenger, user.as_deref(), scope, scope_id)?;
            }
        },
    }
    Ok(())
}

impl MessengerTokenCommand {
    fn messenger(&self) -> &str {
        match self {
            Self::Set { messenger } | Self::Clear { messenger } => messenger,
        }
    }
}

fn api_key(store: &SqliteStorage, provider: &Provider) -> Result<String> {
    Ok(store.provider_api_key(&provider.id)?.unwrap_or_default())
}

fn default_data_dir() -> Result<PathBuf> {
    if let Some(data) = std::env::var_os("XDG_DATA_HOME") {
        return Ok(PathBuf::from(data).join("agent"));
    }
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    Ok(PathBuf::from(home).join(".local/share/agent"))
}

async fn mcp_command(store: &Arc<SqliteStorage>, command: McpCommand) -> Result<()> {
    let find = |id: &str| -> Result<storage::McpServer> {
        store
            .mcp_servers()?
            .into_iter()
            .find(|server| server.id == id)
            .ok_or_else(|| format!("no MCP server '{id}'").into())
    };
    match command {
        McpCommand::List => {
            for server in store.mcp_servers()? {
                let (transport, detail) = match &server.transport {
                    storage::McpTransport::Stdio { command, args, .. } => (
                        "stdio",
                        std::iter::once(command.clone())
                            .chain(args.iter().cloned())
                            .collect::<Vec<_>>()
                            .join(" "),
                    ),
                    storage::McpTransport::Http { url, .. } => ("http", url.clone()),
                };
                println!(
                    "{}{}\t{transport}\t{detail}",
                    server.id,
                    if server.enabled { "" } else { " (disabled)" }
                );
            }
        }
        McpCommand::Add {
            id,
            env,
            url,
            header,
            command,
        } => {
            if !mcp::valid_id(&id) {
                return Err("Invalid id: use lowercase letters, digits and -".into());
            }
            let parse_pair = |pair: &str, what: &str| -> Result<(String, String)> {
                let (key, value) = pair
                    .split_once(':')
                    .or_else(|| pair.split_once('='))
                    .ok_or_else(|| format!("expected {what} as 'Name: VALUE'"))?;
                Ok((key.trim().to_string(), value.trim().to_string()))
            };
            let transport = match (url, command.is_empty()) {
                (Some(url), true) => storage::McpTransport::Http {
                    url,
                    headers: header
                        .iter()
                        .map(|h| parse_pair(h, "--header"))
                        .collect::<Result<_>>()?,
                },
                (None, false) => storage::McpTransport::Stdio {
                    command: command[0].clone(),
                    args: command[1..].to_vec(),
                    env: env
                        .iter()
                        .map(|e| {
                            e.split_once('=')
                                .map(|(k, v)| (k.to_string(), v.to_string()))
                                .ok_or_else(|| format!("expected --env K=V, got '{e}'").into())
                        })
                        .collect::<Result<_>>()?,
                },
                (Some(_), false) => {
                    return Err("give either --url or a command after --, not both".into())
                }
                (None, true) => return Err("give a command after -- or --url <url>".into()),
            };
            store.save_mcp_server(&storage::McpServer {
                id: id.clone(),
                transport,
                enabled: true,
            })?;
            println!("added {id}");
        }
        McpCommand::Remove { id } => {
            if !store.remove_mcp_server(&id)? {
                return Err(format!("no MCP server '{id}'").into());
            }
        }
        McpCommand::Enable { id } => {
            let mut server = find(&id)?;
            server.enabled = true;
            store.save_mcp_server(&server)?;
        }
        McpCommand::Disable { id } => {
            let mut server = find(&id)?;
            server.enabled = false;
            store.save_mcp_server(&server)?;
        }
        McpCommand::Login { id, web } => {
            let server = find(&id)?;
            if !matches!(server.transport, storage::McpTransport::Http { .. }) {
                return Err(format!("MCP server '{id}' is not an HTTP server").into());
            }
            match store.public_url()? {
                Some(base) => println!("{base}/api/mcp/login?id={id}"),
                None => println!("http://{web}/api/mcp/login?id={id}"),
            }
        }
        McpCommand::Tools { id } => {
            find(&id)?;
            let mcp = mcp::Mcp::new(store.clone());
            let result = mcp.tools(&id).await;
            mcp.shutdown().await;
            for (name, description) in result? {
                println!("{name}\t{description}");
            }
        }
    }
    Ok(())
}

/// `environment` subcommands operate on the shared store — a running `serve`
/// reconciles live node sessions on its next sweep.
/// `secret` subcommands on a bot's store; the default bot's is the main
/// `agent.db`, any other bot's is `bots/<id>/agent.db` (opened shared so a
/// running `serve` keeps working).
fn secret_command(
    store: &Arc<SqliteStorage>,
    data_dir: &Path,
    app_key: Option<AppKey>,
    bot: &str,
    command: &SecretCommand,
) -> Result<()> {
    use std::io::{IsTerminal, Read};
    use storage::{BotStore, SecretStore};
    let bot_store = if bot == storage::DEFAULT_BOT_ID {
        store.clone()
    } else {
        if !store.bots()?.iter().any(|known| known.id == bot) {
            return Err(format!("unknown bot '{bot}'").into());
        }
        Arc::new(SqliteStorage::open_shared(
            data_dir.join("bots").join(bot).join("agent.db"),
            app_key,
        )?)
    };
    match command {
        SecretCommand::List => {
            let secrets = bot_store.secrets()?;
            if secrets.is_empty() {
                println!("no secrets");
            }
            for secret in secrets {
                println!("{}\tupdated {}", secret.name, secret.updated_at);
            }
        }
        SecretCommand::Set { name } => {
            if !storage::valid_secret_name(name) {
                return Err(
                    "name must be 1-64 of letters, digits, '_', '.' or '-', not starting with '.'"
                        .into(),
                );
            }
            // Piped input is read whole (a PEM keeps every line); only the
            // final newline `echo` adds is dropped.
            let value = if std::io::stdin().is_terminal() {
                rpassword::prompt_password("Value: ")?
            } else {
                let mut all = String::new();
                std::io::stdin().read_to_string(&mut all)?;
                let end = all
                    .strip_suffix("\r\n")
                    .or_else(|| all.strip_suffix('\n'))
                    .map_or(all.len(), str::len);
                all.truncate(end);
                all
            };
            let value = value.as_str();
            if value.trim().is_empty() {
                return Err("value cannot be empty".into());
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_secs() as i64;
            bot_store.set_secret(name, value, now)?;
            println!("saved '{name}'");
        }
        SecretCommand::Remove { name } => {
            if !bot_store.remove_secret(name)? {
                return Err(format!("no secret named '{name}'").into());
            }
            println!("removed '{name}'");
        }
        SecretCommand::Request { name, label } => {
            let label = label.as_deref().map(str::trim).filter(|l| !l.is_empty());
            let link = harness::secret::create_request(
                bot_store.as_ref(),
                store.as_ref(),
                name,
                label,
            )
            .map_err(|error| error.to_string())?;
            println!("{}", link.url);
        }
    }
    Ok(())
}

/// `service` subcommands. A primary install checks the app key against the
/// existing database before writing anything.
fn service_command(
    command: &ServiceCommand,
    data_dir: &Path,
    workspace: &Path,
    skills_dir: Option<&Path>,
) -> Result<()> {
    match command {
        ServiceCommand::Install {
            node: Some(url),
            workspaces,
            ..
        } => service::install(service::Role::Node {
            url: url.clone(),
            workspaces: workspaces.clone(),
        }),
        ServiceCommand::Install {
            web, public_url, ..
        } => {
            if let Some(url) = public_url {
                web::public_url(url)?;
            }
            let app_key = match std::env::var("BLOB_1_APP_KEY") {
                Ok(key) if !key.is_empty() => key,
                _ if std::io::IsTerminal::is_terminal(&std::io::stdin()) => {
                    rpassword::prompt_password("BLOB_1_APP_KEY: ")?
                }
                _ => return Err("set BLOB_1_APP_KEY".into()),
            };
            if app_key.is_empty() {
                return Err("the app key cannot be empty".into());
            }
            let db = data_dir.join("agent.db");
            if db.exists() {
                SqliteStorage::open_shared(&db, Some(AppKey::new(app_key.clone())))?;
            }
            service::install(service::Role::Primary {
                data_dir: data_dir.to_path_buf(),
                workspace: workspace.to_path_buf(),
                skills_dir: skills_dir.map(Path::to_path_buf),
                web: *web,
                public_url: public_url.clone(),
                app_key,
            })
        }
        ServiceCommand::Restart { node } => service::restart(*node),
        ServiceCommand::Uninstall { node } => service::uninstall(*node),
    }
}

fn environment_command(store: &Arc<SqliteStorage>, command: &EnvironmentCommand) -> Result<()> {
    use storage::EnvironmentStore;
    match command {
        EnvironmentCommand::List => {
            let envs = store.environments()?;
            let (pending, accepted): (Vec<_>, Vec<_>) =
                envs.into_iter().partition(|e| e.credential.is_empty());
            if accepted.is_empty() {
                println!("no environments");
            }
            for env in &accepted {
                println!(
                    "{}\tnode {}\tlast seen {}",
                    env.name, env.node_id, env.last_seen
                );
            }
            if !pending.is_empty() {
                println!("pending:");
                for env in &pending {
                    println!("  {}\tseen {}", env.node_id, env.last_seen);
                }
            }
            Ok(())
        }
        EnvironmentCommand::Accept { node_id, name } => {
            let env = nodes::accept_row(store, node_id, name.as_deref())?;
            println!("accepted '{}' (node {})", env.name, env.node_id);
            Ok(())
        }
        EnvironmentCommand::Revoke { name } => {
            nodes::revoke_row(store, name)?;
            println!("revoked '{name}'");
            Ok(())
        }
        EnvironmentCommand::Deny { node_id } => {
            nodes::deny_row(store, node_id)?;
            println!("denied '{node_id}'");
            Ok(())
        }
        EnvironmentCommand::Rename { name, to } => {
            nodes::rename_row(store, name, to)?;
            println!("renamed '{name}' -> '{to}'");
            Ok(())
        }
    }
}

struct RestoreS3Flags {
    endpoint: Option<String>,
    region: Option<String>,
    bucket: Option<String>,
    prefix: Option<String>,
    access_key: Option<String>,
    secret_key_stdin: bool,
    path_style: Option<bool>,
}

impl RestoreS3Flags {
    fn any_provided(&self) -> bool {
        self.endpoint.is_some()
            || self.region.is_some()
            || self.bucket.is_some()
            || self.prefix.is_some()
            || self.access_key.is_some()
            || self.secret_key_stdin
            || self.path_style.is_some()
    }
}

fn read_secret_key(secret_key_stdin: bool) -> Result<String> {
    use std::io::IsTerminal;
    if !secret_key_stdin && std::io::stdin().is_terminal() {
        let key = rpassword::prompt_password("Secret access key: ")?;
        if key.is_empty() {
            return Err("secret access key cannot be empty".into());
        }
        Ok(key)
    } else {
        let mut key = String::new();
        std::io::stdin().read_to_string(&mut key)?;
        let key = key.trim().to_owned();
        if key.is_empty() {
            return Err("secret access key cannot be empty".into());
        }
        Ok(key)
    }
}

fn strip_one_trailing_newline(raw: &str) -> &str {
    raw.strip_suffix("\r\n")
        .or_else(|| raw.strip_suffix('\n'))
        .unwrap_or(raw)
}

fn validate_new_app_key(raw: &str) -> Result<()> {
    if raw.is_empty() {
        return Err("new BLOB_1_APP_KEY cannot be empty".into());
    }
    if raw.contains('\0') {
        return Err("new BLOB_1_APP_KEY cannot contain NUL bytes".into());
    }
    Ok(())
}

fn rekey_command(data_dir: &Path, old_key: Option<AppKey>, new_key_stdin: bool) -> Result<()> {
    use std::io::IsTerminal;
    let old_key = old_key.ok_or("set BLOB_1_APP_KEY to the current key")?;
    let raw = if !new_key_stdin && std::io::stdin().is_terminal() {
        let first = rpassword::prompt_password("New BLOB_1_APP_KEY: ")?;
        let confirm = rpassword::prompt_password("Confirm new BLOB_1_APP_KEY: ")?;
        if first != confirm {
            return Err("new BLOB_1_APP_KEY confirmation did not match".into());
        }
        first
    } else {
        let mut key = String::new();
        std::io::stdin().read_to_string(&mut key)?;
        strip_one_trailing_newline(&key).to_owned()
    };
    validate_new_app_key(&raw)?;
    let new_key = AppKey::new(raw);
    let summary = backup::rekey_databases(data_dir, &old_key, &new_key)?;
    println!("rekeyed {} database(s):", summary.databases.len());
    for (path, rows) in &summary.databases {
        println!("  {path} ({rows} secret row(s))");
    }
    println!("update BLOB_1_APP_KEY, restart serve, and run `blob-1 backup now`");
    Ok(())
}

/// Restore is deliberately separate from `backup_command`: it must not open
/// the live root store at all. Both root locks are taken before S3 config is
/// resolved (from CLI flags or a consistent copy of `agent.db`) and stay held
/// across S3 listing/downloading, decryption, installation, and any rollback.
async fn backup_restore_command(
    data_dir: &Path,
    app_key: Option<AppKey>,
    target: String,
    flags: RestoreS3Flags,
) -> Result<()> {
    let app_key = app_key.ok_or("set BLOB_1_APP_KEY")?;
    let root_db = data_dir.join("agent.db");
    let _root_lock = runtime::lock_db(&root_db)?;
    let config = if flags.any_provided() {
        // Explicit S3 flags let restore recover even when the target agent.db
        // is missing or corrupt.
        let required = |value: Option<String>, name: &str| -> Result<String> {
            match value {
                Some(v) if !v.trim().is_empty() => Ok(v.trim().to_owned()),
                Some(_) => Err(format!("--{name} cannot be empty").into()),
                None => Err(format!("--{name} is required when overriding S3 config").into()),
            }
        };
        let endpoint = required(flags.endpoint, "endpoint")?;
        let bucket = required(flags.bucket, "bucket")?;
        let access_key_id = required(flags.access_key, "access-key")?;
        let region = match flags.region {
            Some(v) if !v.trim().is_empty() => v.trim().to_owned(),
            Some(_) => return Err("--region cannot be empty".into()),
            None => "auto".into(),
        };
        let prefix = flags.prefix.unwrap_or_default().trim().to_owned();
        let secret_access_key = read_secret_key(flags.secret_key_stdin)?;
        storage::BackupConfig {
            enabled: true,
            endpoint,
            region,
            bucket,
            prefix,
            access_key_id,
            secret_access_key,
            path_style: flags.path_style.unwrap_or(false),
            every: 86_400,
            keep: 14,
        }
    } else {
        match backup::read_backup_config_root_locked(data_dir, &app_key) {
            Ok(Some(config)) => config,
            Ok(None) => {
                return Err(
                    "backup is not configured (pass --endpoint, --bucket, and --access-key to restore without a configured database)"
                        .into(),
                );
            }
            Err(error) => {
                return Err(format!(
                    "cannot read backup config from target database ({error}); pass --endpoint, --bucket, and --access-key to restore over a corrupt database"
                )
                .into());
            }
        }
    };
    let s3 = web::backup_s3_client(&config)?;
    let key = if target == "latest" {
        backup::list_backups(&s3, &config.prefix)
            .await?
            .into_iter()
            .next()
            .map(|object| object.key)
            .ok_or("no backups found in S3")?
    } else {
        target
    };
    let bytes = s3.get_object(&key).await?;
    let manifest = backup::restore_encrypted_backup_root_locked(data_dir, &app_key, &bytes)?;
    println!("restored {} from {key}", manifest.databases.len());
    for database in &manifest.databases {
        println!("  {}", database.path);
    }
    Ok(())
}

/// `backup` subcommands other than `restore` run on a shared store so a live
/// `serve` keeps working.
async fn backup_command(
    store: Arc<SqliteStorage>,
    data_dir: &Path,
    app_key: Option<AppKey>,
    command: BackupCommand,
) -> Result<()> {
    use std::io::IsTerminal;
    match command {
        BackupCommand::Show => {
            match store.backup_config()? {
                Some(config) => {
                    println!("enabled: {}", if config.enabled { "on" } else { "off" });
                    println!("endpoint: {}", config.endpoint);
                    println!("region: {}", config.region);
                    println!("bucket: {}", config.bucket);
                    println!("prefix: {}", config.prefix);
                    println!("access_key_id: {}", config.access_key_id);
                    println!(
                        "secret_key: {}",
                        if config.secret_access_key.is_empty() {
                            "unset"
                        } else {
                            "set"
                        }
                    );
                    println!(
                        "path_style: {}",
                        if config.path_style { "on" } else { "off" }
                    );
                    println!("every: {}s", config.every);
                    println!("keep: {}", config.keep);
                }
                None => println!("not configured"),
            }
            let status = store.backup_status()?;
            println!(
                "last_backup_at: {}",
                status
                    .last_backup_at
                    .map_or("never".into(), |at| at.to_string())
            );
            println!(
                "last_backup_key: {}",
                status.last_backup_key.as_deref().unwrap_or("-")
            );
            println!(
                "last_backup_size: {}",
                status
                    .last_backup_size
                    .map_or("-".into(), |size| size.to_string())
            );
            println!(
                "last_error: {}",
                status.last_error.as_deref().unwrap_or("-")
            );
            Ok(())
        }
        BackupCommand::Config {
            endpoint,
            region,
            bucket,
            prefix,
            access_key,
            secret_key_stdin,
            path_style,
            every,
            keep,
            enabled,
            disabled,
        } => {
            let base = store.backup_config()?.unwrap_or(storage::BackupConfig {
                enabled: true,
                endpoint: String::new(),
                region: String::new(),
                bucket: String::new(),
                prefix: String::new(),
                access_key_id: String::new(),
                secret_access_key: String::new(),
                path_style: false,
                every: 86_400,
                keep: 14,
            });
            let merged =
                merge_backup_config(&base, prefix, path_style, every, keep, enabled, disabled)?;
            // Omitted flags keep the stored value; endpoint, bucket and the
            // access key must come from a flag or the stored config.
            let field = |flag: Option<String>, stored: String, name: &str| -> Result<String> {
                match flag {
                    Some(value) if !value.trim().is_empty() => Ok(value.trim().to_owned()),
                    Some(_) => Err(format!("--{name} cannot be empty").into()),
                    None if !stored.trim().is_empty() => Ok(stored),
                    None => Err(format!("--{name} is required").into()),
                }
            };
            let endpoint = field(endpoint, base.endpoint, "endpoint")?;
            let bucket = field(bucket, base.bucket, "bucket")?;
            let access_key_id = field(access_key, base.access_key_id, "access-key")?;
            let region = match region {
                Some(value) if !value.trim().is_empty() => value.trim().to_owned(),
                Some(_) => return Err("--region cannot be empty".into()),
                None if !base.region.trim().is_empty() => base.region,
                None => "auto".into(),
            };
            let secret_access_key = if !secret_key_stdin && !base.secret_access_key.is_empty() {
                base.secret_access_key
            } else if !secret_key_stdin && std::io::stdin().is_terminal() {
                let key = rpassword::prompt_password("Secret access key: ")?;
                if key.is_empty() {
                    return Err("secret access key cannot be empty".into());
                }
                key
            } else {
                let mut key = String::new();
                std::io::stdin().read_to_string(&mut key)?;
                let key = key.trim().to_owned();
                if key.is_empty() {
                    return Err("secret access key cannot be empty".into());
                }
                key
            };
            let config = storage::BackupConfig {
                enabled: merged.enabled,
                endpoint,
                region,
                bucket,
                prefix: merged.prefix,
                access_key_id,
                secret_access_key,
                path_style: merged.path_style,
                every: merged.every,
                keep: merged.keep,
            };
            // Same validation `backup test`/`backup now` rely on.
            web::backup_s3_client(&config)?;
            store.save_backup_config(&config)?;
            println!("backup config saved");
            Ok(())
        }
        BackupCommand::Clear => {
            store.clear_backup_config()?;
            println!("backup config cleared");
            Ok(())
        }
        BackupCommand::Test => {
            let config = store
                .backup_config()?
                .ok_or("backup is not configured")?;
            web::backup_s3_client(&config)?.test_connection().await?;
            println!("ok");
            Ok(())
        }
        BackupCommand::Now => {
            let app_key = app_key.as_ref().ok_or("set BLOB_1_APP_KEY")?;
            let runner = Arc::new(web::BackupRunner::default());
            let run = web::run_backup_now(store.as_ref(), data_dir, Some(app_key), &runner).await?;
            println!(
                "uploaded {} ({} bytes, {} databases, {} pruned)",
                run.key, run.size, run.databases, run.pruned
            );
            Ok(())
        }
        BackupCommand::List => {
            let config = store
                .backup_config()?
                .ok_or("backup is not configured")?;
            let s3 = web::backup_s3_client(&config)?;
            let backups = backup::list_backups(&s3, &config.prefix).await?;
            if backups.is_empty() {
                println!("no backups");
            }
            for object in backups {
                println!(
                    "{}\t{}\t{}",
                    object.key,
                    object.size,
                    object.last_modified.as_deref().unwrap_or("-")
                );
            }
            Ok(())
        }
        BackupCommand::Restore { .. } => unreachable!("restore is handled before opening the store"),
    }
}

/// Merges optional `backup config` flags into the stored config. Defaults
/// live in the caller's brand-new base config, so omitted flags never reset
/// an existing installation back to them.
fn merge_backup_config(
    base: &storage::BackupConfig,
    prefix: Option<String>,
    path_style: Option<bool>,
    every: Option<String>,
    keep: Option<u32>,
    enabled: Option<bool>,
    disabled: Option<bool>,
) -> Result<storage::BackupConfig> {
    if enabled.is_some() && disabled.is_some() {
        return Err("--enabled conflicts with --disabled".into());
    }
    let mut merged = base.clone();
    if let Some(prefix) = prefix {
        merged.prefix = prefix.trim().to_owned();
    }
    if let Some(path_style) = path_style {
        merged.path_style = path_style;
    }
    if let Some(every) = every {
        merged.every = parse_backup_every(&every)?;
    }
    if let Some(keep) = keep {
        merged.keep = keep;
    }
    if let Some(enabled) = enabled {
        merged.enabled = enabled;
    }
    if let Some(disabled) = disabled {
        merged.enabled = !disabled;
    }
    Ok(merged)
}

/// Parses a backup interval like `30m`, `6h`, or `7d` into seconds.
fn parse_backup_every(raw: &str) -> Result<i64> {
    let (number, multiplier) = [("m", 60_i64), ("h", 3600), ("d", 86400)]
        .into_iter()
        .find_map(|(unit, seconds)| raw.strip_suffix(unit).map(|n| (n, seconds)))
        .ok_or("invalid interval")?;
    let every = number
        .parse::<i64>()?
        .checked_mul(multiplier)
        .ok_or("invalid interval")?;
    if every < 3600 {
        return Err("interval must be at least 1h".into());
    }
    Ok(every)
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("system time before epoch")
        .as_secs() as i64
}

/// `serve`'s scheduled-backup loop: every 60s, runs a backup when the stored
/// config is enabled and due. Failures are recorded on the store and logged
/// to stderr — the loop exits on shutdown and never takes `serve` down.
async fn backup_scheduler(
    store: Arc<SqliteStorage>,
    data_dir: PathBuf,
    app_key: Option<AppKey>,
    runner: Arc<web::BackupRunner>,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = shutdown.changed() => return,
            _ = tick.tick() => {}
        }
        let due = match store.backup_config() {
            Ok(Some(config)) if config.enabled => match store.backup_status() {
                Ok(status) => status
                    .last_backup_at
                    .is_none_or(|last| unix_now() - last >= config.every),
                Err(error) => {
                    eprintln!("backup: cannot read status: {error}");
                    false
                }
            },
            Ok(_) => false,
            Err(error) => {
                eprintln!("backup: cannot read config: {error}");
                false
            }
        };
        if !due || runner.is_running() {
            continue;
        }
        match web::run_backup_now(store.as_ref(), &data_dir, app_key.as_ref(), &runner).await {
            Ok(run) => eprintln!(
                "backup: uploaded {} ({} bytes, {} databases, {} pruned)",
                run.key, run.size, run.databases, run.pruned
            ),
            Err(error) => eprintln!("backup: {error}"),
        }
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    fn backup_config() -> storage::BackupConfig {
        storage::BackupConfig {
            enabled: false,
            endpoint: "https://s3.example.com".into(),
            region: "auto".into(),
            bucket: "bucket".into(),
            prefix: "stored".into(),
            access_key_id: "access".into(),
            secret_access_key: "secret".into(),
            path_style: true,
            every: 7_200,
            keep: 3,
        }
    }

    #[test]
    fn backup_config_merge_preserves_omitted_values() {
        let base = backup_config();
        let merged = merge_backup_config(&base, None, None, None, None, None, None).unwrap();
        assert_eq!(merged.prefix, "stored");
        assert!(merged.path_style);
        assert_eq!(merged.every, 7_200);
        assert_eq!(merged.keep, 3);
        assert!(!merged.enabled);
    }

    #[test]
    fn backup_config_merge_applies_explicit_values() {
        let base = backup_config();
        let merged = merge_backup_config(
            &base,
            Some(" new-prefix ".into()),
            Some(false),
            Some("3h".into()),
            Some(0),
            Some(true),
            None,
        )
        .unwrap();
        assert_eq!(merged.prefix, "new-prefix");
        assert!(!merged.path_style);
        assert_eq!(merged.every, 10_800);
        assert_eq!(merged.keep, 0);
        assert!(merged.enabled);

        let merged = merge_backup_config(&base, None, None, None, None, None, Some(true)).unwrap();
        assert!(!merged.enabled);
    }
}
