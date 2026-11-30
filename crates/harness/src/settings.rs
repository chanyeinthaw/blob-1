use std::borrow::Cow;
use std::sync::Arc;

use environment::ToolSpec;
use serde::Deserialize;
use storage::{
    Checkin, CheckinStore, ConfigStore, InboxStore, InteractionMode, InteractionScope,
    MessengerStore, ReplyMode, ReplyScope,
};

type Error = Box<dyn std::error::Error + Send + Sync>;

pub const CHECKIN_TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("checkin"),
    description: Cow::Borrowed(
        "Show, configure, or turn off the recurring check-in. Intervals are at least 5 minutes; days use comma-separated day names, daily, or weekdays; hours use HH-HH in local time. Updates are partial when a check-in already exists, so omitted fields keep their current values. Turning discord_inbox off clears pending Discord inbox messages. Only run set or off when asked from a DM, web chat, or the bot's home channel.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"action":{"type":"string","enum":["show","set","off"],"description":"What to do"},"every":{"oneOf":[{"type":"string","description":"Interval such as 30m, 1h or 4h (minimum 5m)"},{"type":"integer","minimum":300,"description":"Interval in seconds (minimum 300)"}]},"days":{"type":"string","description":"Comma-separated days (mon,tue,...), daily, or weekdays"},"hours":{"type":"string","description":"Active local hours as HH-HH, such as 09-22"},"discord_inbox":{"type":"boolean","description":"Whether check-ins summarize the Discord inbox (default true for a new check-in)"}},"required":["action"]}"#,
    ),
};

pub const SETTINGS_TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("settings"),
    description: Cow::Borrowed(
        "Show or change bot settings: timezone, home destinations, Auto-respond, Discord interaction modes, and Discord reply modes. A d-token such as d12 from a <message> can identify the place for home, interaction, or reply settings. Discord homes are a numeric channel id or dm:<numeric user id>; because a DM destination token identifies its DM channel rather than the user, use explicit target dm:<user id> for a DM home. Interaction scope default sets the messenger-wide default; user scope requires guild_id. Only run mutation actions (set_* or clear_*) when asked from a DM, web chat, or the bot's home channel.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"action":{"type":"string","enum":["show","set_timezone","set_home","clear_home","set_auto_respond","set_interaction_mode","clear_interaction_mode","set_reply_mode","clear_reply_mode"],"description":"What to do"},"timezone":{"type":"string","description":"IANA timezone such as Asia/Tokyo or UTC"},"messenger":{"type":"string","enum":["discord","web"],"description":"Messenger to change (default discord)"},"to":{"type":"string","description":"Destination token like d12 from a <message>; resolves to a thread/channel for interaction mode or a channel for reply mode"},"target":{"type":"string","description":"Explicit channel id, dm:<user id> for a Discord home, or target id for interaction/reply mode"},"scope":{"type":"string","enum":["default","server","channel","user"],"description":"Scope for interaction/reply mode; default sets the messenger-wide default, user is interaction-mode only and requires guild_id"},"guild_id":{"type":"string","description":"Discord server id (required for scope user interaction mode)"},"mode":{"type":"string","description":"mention-only, always or auto for interaction mode; auto, thread or direct for reply mode"},"enabled":{"type":"boolean","description":"Whether Auto-respond is enabled (for set_auto_respond)"}},"required":["action"]}"#,
    ),
};

pub const STATUS_TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("status"),
    description: Cow::Borrowed(
        "Show this bot's recent status, activity, usage and problems over the requested lookback window.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"since_hours":{"type":"integer","minimum":1,"maximum":8760,"description":"Lookback window in hours (default 24, maximum 8760 = one year)"}}}"#,
    ),
};

/// The stores needed by the settings and check-in tools.
pub trait SettingsStore: ConfigStore + CheckinStore + InboxStore + MessengerStore {}

impl<T: ConfigStore + CheckinStore + InboxStore + MessengerStore> SettingsStore for T {}

/// Shared handle for the `checkin` and `settings` tools.
#[derive(Clone)]
pub struct SettingsTools {
    store: Arc<dyn SettingsStore>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum CheckinAction {
    Show,
    Set,
    Off,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Every {
    Text(String),
    Seconds(i64),
}

#[derive(Deserialize)]
struct CheckinArgs {
    action: CheckinAction,
    every: Option<Every>,
    days: Option<String>,
    hours: Option<String>,
    discord_inbox: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum SettingsAction {
    Show,
    SetTimezone,
    SetHome,
    ClearHome,
    SetAutoRespond,
    SetInteractionMode,
    ClearInteractionMode,
    SetReplyMode,
    ClearReplyMode,
}

#[derive(Deserialize)]
struct SettingsArgs {
    action: SettingsAction,
    timezone: Option<String>,
    messenger: Option<String>,
    to: Option<String>,
    target: Option<String>,
    scope: Option<String>,
    guild_id: Option<String>,
    mode: Option<String>,
    enabled: Option<bool>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ModeScope {
    Default,
    Server,
    Channel,
    User,
}

impl SettingsTools {
    pub fn new(store: Arc<dyn SettingsStore>) -> Self {
        Self { store }
    }

    pub fn checkin(&self, arguments: &str) -> Result<String, Error> {
        let args: CheckinArgs = serde_json::from_str(arguments)?;
        match args.action {
            CheckinAction::Show => Ok(match self.store.checkin()? {
                Some(checkin) => format_checkin(&checkin),
                None => "off".into(),
            }),
            CheckinAction::Set => {
                let current = self.store.checkin()?;
                let checkin = match current {
                    Some(current) => Checkin {
                        every: args
                            .every
                            .as_ref()
                            .map(parse_every)
                            .transpose()?
                            .unwrap_or(current.every),
                        days: args
                            .days
                            .as_deref()
                            .map(parse_days)
                            .transpose()?
                            .unwrap_or(current.days),
                        start_hour: current.start_hour,
                        end_hour: current.end_hour,
                        discord_inbox: args.discord_inbox.unwrap_or(current.discord_inbox),
                    }
                    .with_hours(args.hours.as_deref())?,
                    None => {
                        let every = args
                            .every
                            .as_ref()
                            .map(parse_every)
                            .transpose()?
                            .ok_or("every is required when creating a check-in")?;
                        let days = args
                            .days
                            .as_deref()
                            .map(parse_days)
                            .transpose()?
                            .ok_or("days is required when creating a check-in")?;
                        let (start_hour, end_hour) = parse_hours(
                            args.hours
                                .as_deref()
                                .ok_or("hours is required when creating a check-in")?,
                        )?;
                        Checkin {
                            every,
                            days,
                            start_hour,
                            end_hour,
                            discord_inbox: args.discord_inbox.unwrap_or(true),
                        }
                    }
                };
                self.store.set_checkin(&checkin)?;
                if args.discord_inbox == Some(false) {
                    self.store.clear_inbox_pending("discord")?;
                }
                Ok(format!("check-in set\n{}", format_checkin(&checkin)))
            }
            CheckinAction::Off => {
                self.store.clear_checkin()?;
                self.store.clear_inbox_pending("discord")?;
                Ok("check-in off".into())
            }
        }
    }

    pub fn settings(&self, arguments: &str) -> Result<String, Error> {
        let args: SettingsArgs = serde_json::from_str(arguments)?;
        match args.action {
            SettingsAction::Show => self.show_settings(&args),
            SettingsAction::SetTimezone => {
                let timezone = required(args.timezone.as_deref(), "timezone")?;
                let timezone = crate::schedule::validate_timezone(timezone)?;
                self.store.set_timezone(&timezone)?;
                Ok(format!("timezone: {timezone}"))
            }
            SettingsAction::SetHome => self.set_home(&args),
            SettingsAction::ClearHome => {
                let messenger = messenger_name(args.messenger.as_deref(), None)?;
                self.store.set_home(messenger, None)?;
                Ok(format!("home cleared: {messenger}"))
            }
            SettingsAction::SetAutoRespond => {
                let enabled = args
                    .enabled
                    .ok_or("enabled is required for set_auto_respond")?;
                self.store.set_auto_respond(enabled)?;
                Ok(format!("auto_respond: {enabled}"))
            }
            SettingsAction::SetInteractionMode => self.set_interaction_mode(&args),
            SettingsAction::ClearInteractionMode => self.clear_interaction_mode(&args),
            SettingsAction::SetReplyMode => self.set_reply_mode(&args),
            SettingsAction::ClearReplyMode => self.clear_reply_mode(&args),
        }
    }

    fn show_settings(&self, args: &SettingsArgs) -> Result<String, Error> {
        let messenger = messenger_name(args.messenger.as_deref(), None)?;
        let mut lines = vec![
            format!("timezone: {}", self.store.timezone()?),
            format!("auto_respond: {}", self.store.auto_respond()?),
        ];
        let homes = self.store.homes()?;
        if homes.is_empty() {
            lines.push("homes: none".into());
        } else {
            lines.push("homes:".into());
            lines.extend(
                homes
                    .into_iter()
                    .map(|home| format!("  {} {}", home.messenger, home.target)),
            );
        }
        let defaults = self.store.messenger_defaults(messenger)?;
        lines.push(format!(
            "interaction_mode default: {}",
            defaults.interaction_mode.as_str()
        ));
        let interaction = self.store.interaction_modes(messenger)?;
        if interaction.is_empty() {
            lines.push("interaction overrides: none".into());
        } else {
            lines.push("interaction overrides:".into());
            lines.extend(interaction.into_iter().map(|item| {
                let guild = item
                    .guild_id
                    .as_deref()
                    .map(|guild| format!(" guild={guild}"))
                    .unwrap_or_default();
                format!(
                    "  {} {}{} {}",
                    item.scope.as_str(),
                    item.target_id,
                    guild,
                    item.mode.as_str()
                )
            }));
        }
        lines.push(format!(
            "reply_mode default: {}",
            defaults.reply_mode.as_str()
        ));
        let replies = self.store.reply_modes(messenger)?;
        if replies.is_empty() {
            lines.push("reply overrides: none".into());
        } else {
            lines.push("reply overrides:".into());
            lines.extend(replies.into_iter().map(|item| {
                format!(
                    "  {} {} {}",
                    item.scope.as_str(),
                    item.target_id,
                    item.mode.as_str()
                )
            }));
        }
        Ok(lines.join("\n"))
    }

    fn set_home(&self, args: &SettingsArgs) -> Result<String, Error> {
        if clean(args.to.as_deref()).is_some() && clean(args.target.as_deref()).is_some() {
            return Err("specify at most one of to or target".into());
        }
        let place = args
            .to
            .as_deref()
            .map(|to| self.resolve_place(to))
            .transpose()?;
        let messenger = messenger_name(
            args.messenger.as_deref(),
            place.as_ref().map(|(messenger, _)| messenger.as_str()),
        )?
        .to_owned();
        if let Some((place_messenger, _)) = &place {
            if place_messenger != &messenger {
                return Err(format!("to belongs to {place_messenger}, not {messenger}").into());
            }
        }
        let target = match messenger.as_str() {
            "web" => "dm:owner".to_owned(),
            "discord" => {
                if let Some(target) = clean(args.target.as_deref()) {
                    validate_discord_home(target)?
                } else {
                    let Some((_, place)) = place else {
                        return Err("target or to is required for set_home".into());
                    };
                    if place.dm {
                        return Err(
                            "a DM destination does not identify the user; use target dm:<user id> for a DM home, or a numeric channel id"
                                .into(),
                        );
                    }
                    place.channel
                }
            }
            _ => return Err("home messenger must be discord or web".into()),
        };
        self.store.set_home(&messenger, Some(&target))?;
        Ok(format!("home: {messenger} {target}"))
    }

    fn set_interaction_mode(&self, args: &SettingsArgs) -> Result<String, Error> {
        let mode = interaction_mode(required(args.mode.as_deref(), "mode")?)?;
        let target = self.mode_target(args, ModeKind::Interaction)?;
        match target {
            ModeTarget::Default { messenger } => {
                self.store.set_default_interaction_mode(&messenger, mode)?;
                Ok(format!("interaction_mode: default {}", mode.as_str()))
            }
            ModeTarget::Scoped {
                messenger,
                scope,
                guild_id,
                target_id,
            } => {
                self.store.set_interaction_mode(
                    &messenger,
                    scope,
                    guild_id.as_deref(),
                    &target_id,
                    mode,
                )?;
                Ok(format!(
                    "interaction_mode: {} {} {}",
                    scope.as_str(),
                    target_id,
                    mode.as_str()
                ))
            }
        }
    }

    fn clear_interaction_mode(&self, args: &SettingsArgs) -> Result<String, Error> {
        let target = self.mode_target(args, ModeKind::Interaction)?;
        match target {
            ModeTarget::Default { messenger } => {
                self.store
                    .set_default_interaction_mode(&messenger, InteractionMode::Auto)?;
                Ok("interaction_mode: default auto".into())
            }
            ModeTarget::Scoped {
                messenger,
                scope,
                guild_id,
                target_id,
            } => {
                if !self.store.clear_interaction_mode(
                    &messenger,
                    scope,
                    guild_id.as_deref(),
                    &target_id,
                )? {
                    return Err("interaction mode not found".into());
                }
                Ok(format!(
                    "interaction_mode cleared: {} {}",
                    scope.as_str(),
                    target_id
                ))
            }
        }
    }

    fn set_reply_mode(&self, args: &SettingsArgs) -> Result<String, Error> {
        let mode = reply_mode(required(args.mode.as_deref(), "mode")?)?;
        let target = self.mode_target(args, ModeKind::Reply)?;
        match target {
            ModeTarget::Default { messenger } => {
                self.store.set_default_reply_mode(&messenger, mode)?;
                Ok(format!("reply_mode: default {}", mode.as_str()))
            }
            ModeTarget::Scoped {
                messenger,
                scope,
                target_id,
                ..
            } => {
                let scope = match scope {
                    InteractionScope::Channel => ReplyScope::Channel,
                    InteractionScope::Server => ReplyScope::Server,
                    InteractionScope::User => {
                        return Err("scope user is interaction-mode only".into())
                    }
                };
                self.store
                    .set_reply_mode(&messenger, scope, &target_id, mode)?;
                Ok(format!(
                    "reply_mode: {} {} {}",
                    scope.as_str(),
                    target_id,
                    mode.as_str()
                ))
            }
        }
    }

    fn clear_reply_mode(&self, args: &SettingsArgs) -> Result<String, Error> {
        let target = self.mode_target(args, ModeKind::Reply)?;
        match target {
            ModeTarget::Default { messenger } => {
                self.store
                    .set_default_reply_mode(&messenger, ReplyMode::Auto)?;
                Ok("reply_mode: default auto".into())
            }
            ModeTarget::Scoped {
                messenger,
                scope,
                target_id,
                ..
            } => {
                let scope = match scope {
                    InteractionScope::Channel => ReplyScope::Channel,
                    InteractionScope::Server => ReplyScope::Server,
                    InteractionScope::User => {
                        return Err("scope user is interaction-mode only".into())
                    }
                };
                if !self.store.clear_reply_mode(&messenger, scope, &target_id)? {
                    return Err("reply mode not found".into());
                }
                Ok(format!(
                    "reply_mode cleared: {} {}",
                    scope.as_str(),
                    target_id
                ))
            }
        }
    }

    fn resolve_place(&self, token: &str) -> Result<(String, storage::Place), Error> {
        let id = crate::schedule::token(token.trim(), 'd')?;
        Ok(self.store.place(id)?.ok_or("destination not found")?)
    }

    fn mode_target(&self, args: &SettingsArgs, kind: ModeKind) -> Result<ModeTarget, Error> {
        if kind == ModeKind::Reply && args.scope.as_deref() == Some("user") {
            return Err("scope user is interaction-mode only".into());
        }
        let scope = args
            .scope
            .as_deref()
            .map(str::trim)
            .filter(|scope| !scope.is_empty())
            .map(parse_mode_scope)
            .transpose()?;
        if clean(args.to.as_deref()).is_some() && clean(args.target.as_deref()).is_some() {
            return Err("specify at most one of to or target".into());
        }
        let place = args
            .to
            .as_deref()
            .map(|to| self.resolve_place(to))
            .transpose()?;
        let messenger = messenger_name(
            args.messenger.as_deref(),
            place.as_ref().map(|(messenger, _)| messenger.as_str()),
        )?
        .to_owned();
        if messenger != "discord" {
            return Err("interaction and reply modes apply only to discord".into());
        }
        if let Some((place_messenger, _)) = &place {
            if place_messenger != &messenger {
                return Err(format!("to belongs to {place_messenger}, not {messenger}").into());
            }
        }
        let guild_id = clean(args.guild_id.as_deref()).map(str::to_owned);
        if let Some((_, place)) = place {
            if scope.is_some_and(|scope| scope != ModeScope::Channel) {
                return Err(
                    "to resolves only channel or thread scope; use target for other scopes".into(),
                );
            }
            if guild_id.is_some() {
                return Err("guild_id applies only to user scope".into());
            }
            let target_id = match kind {
                ModeKind::Interaction => place.thread.unwrap_or(place.channel),
                ModeKind::Reply => place.channel,
            };
            return Ok(ModeTarget::Scoped {
                messenger: messenger.clone(),
                scope: InteractionScope::Channel,
                guild_id: None,
                target_id,
            });
        }
        if scope == Some(ModeScope::Default)
            || (scope.is_none() && clean(args.target.as_deref()).is_none())
        {
            if guild_id.is_some() {
                return Err("guild_id applies only to user scope".into());
            }
            return Ok(ModeTarget::Default { messenger });
        }
        let scope = scope.unwrap_or(ModeScope::Channel);
        let target_id = clean(args.target.as_deref())
            .ok_or("target is required for this scope")?
            .to_owned();
        let scope = match scope {
            ModeScope::Default => unreachable!("default scope returned above"),
            ModeScope::Server => {
                if guild_id.is_some() {
                    return Err("guild_id applies only to user scope".into());
                }
                InteractionScope::Server
            }
            ModeScope::Channel => {
                if guild_id.is_some() {
                    return Err("guild_id applies only to user scope".into());
                }
                InteractionScope::Channel
            }
            ModeScope::User => {
                if guild_id.is_none() {
                    return Err("guild_id is required for user scope".into());
                }
                InteractionScope::User
            }
        };
        Ok(ModeTarget::Scoped {
            messenger,
            scope,
            guild_id,
            target_id,
        })
    }
}

trait CheckinHours {
    fn with_hours(self, hours: Option<&str>) -> Result<Checkin, Error>;
}

impl CheckinHours for Checkin {
    fn with_hours(self, hours: Option<&str>) -> Result<Checkin, Error> {
        let Some(hours) = hours else {
            return Ok(self);
        };
        let (start_hour, end_hour) = parse_hours(hours)?;
        Ok(Checkin {
            start_hour,
            end_hour,
            ..self
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ModeKind {
    Interaction,
    Reply,
}

enum ModeTarget {
    Default {
        messenger: String,
    },
    Scoped {
        messenger: String,
        scope: InteractionScope,
        guild_id: Option<String>,
        target_id: String,
    },
}

fn format_checkin(checkin: &Checkin) -> String {
    format!(
        "every: {}s\ndays: {}\nhours: {:02}-{:02}\ndiscord_inbox: {}",
        checkin.every, checkin.days, checkin.start_hour, checkin.end_hour, checkin.discord_inbox
    )
}

fn parse_every(every: &Every) -> Result<i64, Error> {
    let seconds = match every {
        Every::Seconds(seconds) => *seconds,
        Every::Text(text) => {
            let text = text.trim();
            let (number, multiplier) = [("m", 60_i64), ("h", 3600), ("d", 86400)]
                .into_iter()
                .find_map(|(unit, seconds)| text.strip_suffix(unit).map(|number| (number, seconds)))
                .ok_or("invalid interval")?;
            number
                .parse::<i64>()?
                .checked_mul(multiplier)
                .ok_or("invalid interval")?
        }
    };
    if seconds < 300 {
        return Err("interval must be at least 5 minutes".into());
    }
    Ok(seconds)
}

fn parse_days(days: &str) -> Result<String, Error> {
    const ORDER: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    let days = days.trim().to_ascii_lowercase();
    let selected: Vec<&str> = match days.as_str() {
        "daily" => ORDER.to_vec(),
        "weekdays" => vec!["mon", "tue", "wed", "thu", "fri"],
        _ => {
            let mut selected = Vec::new();
            for day in days.split(',').map(str::trim) {
                if !ORDER.contains(&day) || selected.contains(&day) {
                    return Err("invalid days".into());
                }
                selected.push(day);
            }
            if selected.is_empty() {
                return Err("invalid days".into());
            }
            ORDER
                .into_iter()
                .filter(|day| selected.contains(day))
                .collect()
        }
    };
    Ok(selected.join(","))
}

fn parse_hours(hours: &str) -> Result<(u8, u8), Error> {
    let (start, end) = hours.trim().split_once('-').ok_or("invalid hours")?;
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
    Ok((start_hour, end_hour))
}

fn required<'a>(value: Option<&'a str>, field: &str) -> Result<&'a str, Error> {
    clean(value).ok_or_else(|| format!("{field} is required").into())
}

fn clean(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn messenger_name<'a>(
    requested: Option<&'a str>,
    resolved: Option<&'a str>,
) -> Result<&'a str, Error> {
    let messenger = clean(requested).or(resolved).unwrap_or("discord");
    if matches!(messenger, "discord" | "web") {
        Ok(messenger)
    } else {
        Err(format!("unknown messenger: {messenger}").into())
    }
}

fn validate_discord_home(target: &str) -> Result<String, Error> {
    let id = target.strip_prefix("dm:").unwrap_or(target);
    if id.is_empty()
        || !id.bytes().all(|b| b.is_ascii_digit())
        || id.parse::<u64>().map_or(true, |id| id == 0)
    {
        return Err("discord home must be a numeric channel id or dm:<numeric user id>".into());
    }
    Ok(target.to_owned())
}

fn parse_mode_scope(scope: &str) -> Result<ModeScope, Error> {
    match scope {
        "default" => Ok(ModeScope::Default),
        "server" => Ok(ModeScope::Server),
        "channel" => Ok(ModeScope::Channel),
        "user" => Ok(ModeScope::User),
        _ => Err("scope must be default, server, channel or user".into()),
    }
}

fn interaction_mode(mode: &str) -> Result<InteractionMode, Error> {
    InteractionMode::parse(mode.trim())
        .ok_or_else(|| "mode must be mention-only, always or auto".into())
}

fn reply_mode(mode: &str) -> Result<ReplyMode, Error> {
    ReplyMode::parse(mode.trim()).ok_or_else(|| "mode must be auto, thread or direct".into())
}

#[async_trait::async_trait]
pub trait StatusBackend: Send + Sync {
    async fn status(&self, since_hours: u32) -> Result<String, String>;
}

#[derive(Deserialize)]
struct StatusArgs {
    since_hours: Option<u32>,
}

/// Task-facing status tool, backed by the agent runtime.
#[derive(Clone)]
pub struct StatusTools {
    backend: Arc<dyn StatusBackend>,
}

impl StatusTools {
    pub fn new(backend: Arc<dyn StatusBackend>) -> Self {
        Self { backend }
    }

    pub async fn execute(&self, arguments: &str) -> Result<String, Error> {
        let args: StatusArgs = serde_json::from_str(arguments)?;
        let since_hours = args.since_hours.unwrap_or(24);
        if !(1..=8760).contains(&since_hours) {
            return Err("since_hours must be between 1 and 8760".into());
        }
        self.backend
            .status(since_hours)
            .await
            .map_err(|error| -> Error { error.into() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, HashMap};
    use std::sync::Mutex;
    use storage::{
        AccessEffect, AccessRule, AccessScope, DiscoveredModel, Home, InboxBatch, InboxMessage,
        InteractionOverride, MessengerDefaults, Model, ModelRef, Person, Place, Provider,
        ProviderId, ReasoningLevel, ReplyOverride, Settings, StoreError,
    };

    fn unsupported<T>() -> Result<T, StoreError> {
        Err(StoreError::Invalid("unsupported in test".into()))
    }

    struct MockStore {
        timezone: Mutex<String>,
        homes: Mutex<Vec<Home>>,
        auto_respond: Mutex<bool>,
        checkin: Mutex<Option<Checkin>>,
        inbox: Mutex<Vec<InboxMessage>>,
        places: Mutex<HashMap<u64, (String, Place)>>,
        interaction: Mutex<Vec<InteractionOverride>>,
        replies: Mutex<Vec<ReplyOverride>>,
        defaults: Mutex<MessengerDefaults>,
    }

    impl MockStore {
        fn new() -> Self {
            Self {
                timezone: Mutex::new("UTC".into()),
                homes: Mutex::new(Vec::new()),
                auto_respond: Mutex::new(true),
                checkin: Mutex::new(None),
                inbox: Mutex::new(Vec::new()),
                places: Mutex::new(HashMap::new()),
                interaction: Mutex::new(Vec::new()),
                replies: Mutex::new(Vec::new()),
                defaults: Mutex::new(MessengerDefaults::default()),
            }
        }

        fn add_place(&self, id: u64, messenger: &str, place: Place) {
            self.places
                .lock()
                .unwrap()
                .insert(id, (messenger.into(), place));
        }
    }

    impl ConfigStore for MockStore {
        fn timezone(&self) -> Result<String, StoreError> {
            Ok(self.timezone.lock().unwrap().clone())
        }
        fn set_timezone(&self, timezone: &str) -> Result<(), StoreError> {
            *self.timezone.lock().unwrap() = timezone.into();
            Ok(())
        }
        fn homes(&self) -> Result<Vec<Home>, StoreError> {
            Ok(self.homes.lock().unwrap().clone())
        }
        fn set_home(&self, messenger: &str, target: Option<&str>) -> Result<(), StoreError> {
            let mut homes = self.homes.lock().unwrap();
            homes.retain(|home| home.messenger != messenger);
            if let Some(target) = target {
                homes.push(Home {
                    messenger: messenger.into(),
                    target: target.into(),
                });
            }
            Ok(())
        }
        fn instructions(&self) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn set_instructions(&self, _text: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn auto_respond(&self) -> Result<bool, StoreError> {
            Ok(*self.auto_respond.lock().unwrap())
        }
        fn set_auto_respond(&self, enabled: bool) -> Result<(), StoreError> {
            *self.auto_respond.lock().unwrap() = enabled;
            Ok(())
        }
        fn public_url(&self) -> Result<Option<String>, StoreError> {
            Ok(None)
        }
        fn set_public_url(&self, _url: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn providers(&self) -> Result<Vec<Provider>, StoreError> {
            unsupported()
        }
        fn save_provider(
            &self,
            _provider: Provider,
            _api_key: Option<&str>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn provider_api_key(&self, _id: &ProviderId) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn provider_key_fingerprint(&self, _id: &ProviderId) -> Result<Option<u64>, StoreError> {
            unsupported()
        }
        fn set_provider_api_key(
            &self,
            _id: &ProviderId,
            _api_key: Option<&str>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn remove_provider(&self, _id: &ProviderId) -> Result<(), StoreError> {
            unsupported()
        }
        fn models(&self, _provider: &ProviderId) -> Result<Vec<Model>, StoreError> {
            unsupported()
        }
        fn set_images(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _images: bool,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_enabled(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _enabled: bool,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn replace_models(
            &self,
            _provider: &ProviderId,
            _models: Vec<DiscoveredModel>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_context_limit(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _limit: Option<u32>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn set_reasoning_map(
            &self,
            _provider: &ProviderId,
            _model: &str,
            _map: BTreeMap<ReasoningLevel, Option<String>>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn utility_model(&self) -> Result<Option<(ModelRef, Option<ReasoningLevel>)>, StoreError> {
            unsupported()
        }
        fn set_utility_model(
            &self,
            _model: Option<(ModelRef, Option<ReasoningLevel>)>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn decision_model(&self) -> Result<Option<ModelRef>, StoreError> {
            unsupported()
        }
        fn set_decision_model(&self, _model: Option<&ModelRef>) -> Result<(), StoreError> {
            unsupported()
        }
        fn settings(&self) -> Result<Settings, StoreError> {
            unsupported()
        }
        fn save_settings(&self, _settings: Settings) -> Result<(), StoreError> {
            unsupported()
        }
    }

    impl CheckinStore for MockStore {
        fn checkin(&self) -> Result<Option<Checkin>, StoreError> {
            Ok(self.checkin.lock().unwrap().clone())
        }
        fn set_checkin(&self, checkin: &Checkin) -> Result<(), StoreError> {
            *self.checkin.lock().unwrap() = Some(checkin.clone());
            Ok(())
        }
        fn clear_checkin(&self) -> Result<(), StoreError> {
            *self.checkin.lock().unwrap() = None;
            Ok(())
        }
    }

    impl InboxStore for MockStore {
        fn push_inbox_pending(&self, message: &InboxMessage) -> Result<(), StoreError> {
            self.inbox.lock().unwrap().push(message.clone());
            Ok(())
        }
        fn mark_inbox_seen(
            &self,
            _messenger: &str,
            _channel_id: &str,
            _message_ids: &[&str],
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn list_inbox_pending(&self, _messenger: &str) -> Result<Vec<InboxMessage>, StoreError> {
            Ok(self.inbox.lock().unwrap().clone())
        }
        fn commit_inbox_batch(
            &self,
            _batch: &InboxBatch,
            _consumed_message_ids: &[&str],
        ) -> Result<Option<u64>, StoreError> {
            unsupported()
        }
        fn inbox_batch(&self, _id: u64) -> Result<Option<InboxBatch>, StoreError> {
            unsupported()
        }
        fn clear_inbox_pending(&self, _messenger: &str) -> Result<(), StoreError> {
            self.inbox.lock().unwrap().clear();
            Ok(())
        }
    }

    impl MessengerStore for MockStore {
        fn destination(&self, _messenger: &str, _place: &Place) -> Result<u64, StoreError> {
            unsupported()
        }
        fn place_id(&self, _messenger: &str, _place: &Place) -> Result<Option<u64>, StoreError> {
            unsupported()
        }
        fn place(&self, id: u64) -> Result<Option<(String, Place)>, StoreError> {
            Ok(self.places.lock().unwrap().get(&id).cloned())
        }
        fn allowed_users(&self, _messenger: &str) -> Result<Vec<String>, StoreError> {
            unsupported()
        }
        fn allow_user(&self, _messenger: &str, _user: &str) -> Result<(), StoreError> {
            unsupported()
        }
        fn disallow_user(&self, _messenger: &str, _user: &str) -> Result<bool, StoreError> {
            unsupported()
        }
        fn default_access(&self, _messenger: &str) -> Result<AccessEffect, StoreError> {
            unsupported()
        }
        fn set_default_access(
            &self,
            _messenger: &str,
            _effect: AccessEffect,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn access_rules(&self, _messenger: &str) -> Result<Vec<AccessRule>, StoreError> {
            unsupported()
        }
        fn set_access_rule(
            &self,
            _messenger: &str,
            _user_id: Option<&str>,
            _scope: AccessScope,
            _scope_id: Option<&str>,
            _effect: AccessEffect,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn remove_access_rule(
            &self,
            _messenger: &str,
            _user_id: Option<&str>,
            _scope: AccessScope,
            _scope_id: Option<&str>,
        ) -> Result<bool, StoreError> {
            unsupported()
        }
        fn messenger_token(&self, _messenger: &str) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn set_messenger_token(
            &self,
            _messenger: &str,
            _token: Option<&str>,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn interaction_modes(
            &self,
            _messenger: &str,
        ) -> Result<Vec<InteractionOverride>, StoreError> {
            Ok(self.interaction.lock().unwrap().clone())
        }
        fn set_interaction_mode(
            &self,
            _messenger: &str,
            scope: InteractionScope,
            guild_id: Option<&str>,
            target_id: &str,
            mode: InteractionMode,
        ) -> Result<(), StoreError> {
            let mut modes = self.interaction.lock().unwrap();
            modes.retain(|item| {
                !(item.scope == scope
                    && item.guild_id.as_deref() == guild_id
                    && item.target_id == target_id)
            });
            modes.push(InteractionOverride {
                scope,
                guild_id: guild_id.map(str::to_owned),
                target_id: target_id.into(),
                mode,
            });
            Ok(())
        }
        fn clear_interaction_mode(
            &self,
            _messenger: &str,
            scope: InteractionScope,
            guild_id: Option<&str>,
            target_id: &str,
        ) -> Result<bool, StoreError> {
            let mut modes = self.interaction.lock().unwrap();
            let len = modes.len();
            modes.retain(|item| {
                !(item.scope == scope
                    && item.guild_id.as_deref() == guild_id
                    && item.target_id == target_id)
            });
            Ok(modes.len() != len)
        }
        fn reply_modes(&self, _messenger: &str) -> Result<Vec<ReplyOverride>, StoreError> {
            Ok(self.replies.lock().unwrap().clone())
        }
        fn set_reply_mode(
            &self,
            _messenger: &str,
            scope: ReplyScope,
            target_id: &str,
            mode: ReplyMode,
        ) -> Result<(), StoreError> {
            let mut modes = self.replies.lock().unwrap();
            modes.retain(|item| !(item.scope == scope && item.target_id == target_id));
            modes.push(ReplyOverride {
                scope,
                target_id: target_id.into(),
                mode,
            });
            Ok(())
        }
        fn clear_reply_mode(
            &self,
            _messenger: &str,
            scope: ReplyScope,
            target_id: &str,
        ) -> Result<bool, StoreError> {
            let mut modes = self.replies.lock().unwrap();
            let len = modes.len();
            modes.retain(|item| !(item.scope == scope && item.target_id == target_id));
            Ok(modes.len() != len)
        }
        fn messenger_defaults(&self, _messenger: &str) -> Result<MessengerDefaults, StoreError> {
            Ok(*self.defaults.lock().unwrap())
        }
        fn set_default_interaction_mode(
            &self,
            _messenger: &str,
            mode: InteractionMode,
        ) -> Result<(), StoreError> {
            self.defaults.lock().unwrap().interaction_mode = mode;
            Ok(())
        }
        fn set_default_reply_mode(
            &self,
            _messenger: &str,
            mode: ReplyMode,
        ) -> Result<(), StoreError> {
            self.defaults.lock().unwrap().reply_mode = mode;
            Ok(())
        }
        fn mark_pending_thread(&self, _destination: u64) -> Result<(), StoreError> {
            unsupported()
        }
        fn clear_pending_thread(&self, _destination: u64) -> Result<(), StoreError> {
            unsupported()
        }
        fn clear_pending_thread_by_place(
            &self,
            _messenger: &str,
            _channel: &str,
            _thread: &str,
        ) -> Result<(), StoreError> {
            unsupported()
        }
        fn is_pending_thread(&self, _destination: u64) -> Result<bool, StoreError> {
            unsupported()
        }
        fn last_seen_message(
            &self,
            _messenger: &str,
            _place: &Place,
        ) -> Result<Option<String>, StoreError> {
            unsupported()
        }
    }

    fn pending_message() -> InboxMessage {
        InboxMessage {
            messenger: "discord".into(),
            guild_id: "g1".into(),
            channel_id: "c1".into(),
            location: "#general".into(),
            url: "https://example.test/message".into(),
            message_id: "m1".into(),
            author: Person {
                id: "u1".into(),
                name: "Chan".into(),
                bot: false,
            },
            date: "2026-11-30T12:00:00Z".into(),
            text: "hello".into(),
            attachments: Vec::new(),
        }
    }

    #[test]
    fn checkin_sets_updates_partially_and_turns_off() {
        let store = Arc::new(MockStore::new());
        let tools = SettingsTools::new(store.clone());

        assert_eq!(tools.checkin(r#"{"action":"show"}"#).unwrap(), "off");
        let set = tools
            .checkin(r#"{"action":"set","every":"30m","days":"weekdays","hours":"09-22"}"#)
            .unwrap();
        assert!(set.contains("every: 1800s"));
        assert!(set.contains("days: mon,tue,wed,thu,fri"));
        assert!(set.contains("discord_inbox: true"));

        store.push_inbox_pending(&pending_message()).unwrap();
        let updated = tools
            .checkin(r#"{"action":"set","discord_inbox":false}"#)
            .unwrap();
        assert!(updated.contains("every: 1800s"));
        assert!(updated.contains("days: mon,tue,wed,thu,fri"));
        assert!(updated.contains("hours: 09-22"));
        assert!(updated.contains("discord_inbox: false"));
        assert!(store.inbox.lock().unwrap().is_empty());

        let current = store.checkin().unwrap().unwrap();
        assert_eq!(current.every, 1800);
        assert!(!current.discord_inbox);

        store.push_inbox_pending(&pending_message()).unwrap();
        assert_eq!(
            tools.checkin(r#"{"action":"off"}"#).unwrap(),
            "check-in off"
        );
        assert!(store.checkin().unwrap().is_none());
        assert!(store.inbox.lock().unwrap().is_empty());
    }

    #[test]
    fn checkin_accepts_integer_seconds_and_normalizes_days() {
        let store = Arc::new(MockStore::new());
        let tools = SettingsTools::new(store);
        tools
            .checkin(r#"{"action":"set","every":600,"days":"fri,mon,wed","hours":"08-20"}"#)
            .unwrap();
        let shown = tools.checkin(r#"{"action":"show"}"#).unwrap();
        assert!(shown.contains("every: 600s"));
        assert!(shown.contains("days: mon,wed,fri"));
        assert!(tools
            .checkin(r#"{"action":"set","every":120,"days":"daily","hours":"08-20"}"#)
            .is_err());
    }

    #[test]
    fn settings_validates_timezone_and_sets_home_from_destination() {
        let store = Arc::new(MockStore::new());
        store.add_place(
            12,
            "discord",
            Place {
                channel: "123456789012345678".into(),
                thread: None,
                dm: false,
            },
        );
        let tools = SettingsTools::new(store.clone());

        assert!(tools
            .settings(r#"{"action":"set_timezone","timezone":"not/a-zone"}"#)
            .is_err());
        assert_eq!(
            tools
                .settings(r#"{"action":"set_timezone","timezone":"Asia/Tokyo"}"#)
                .unwrap(),
            "timezone: Asia/Tokyo"
        );
        assert_eq!(store.timezone().unwrap(), "Asia/Tokyo");

        let home = tools
            .settings(r#"{"action":"set_home","to":"d12"}"#)
            .unwrap();
        assert_eq!(home, "home: discord 123456789012345678");
        assert_eq!(store.homes().unwrap()[0].target, "123456789012345678");

        tools.settings(r#"{"action":"clear_home"}"#).unwrap();
        assert!(store.homes().unwrap().is_empty());
    }

    #[test]
    fn settings_sets_modes_from_destination_and_defaults() {
        let store = Arc::new(MockStore::new());
        store.add_place(
            7,
            "discord",
            Place {
                channel: "100000000000000000".into(),
                thread: Some("200000000000000000".into()),
                dm: false,
            },
        );
        let tools = SettingsTools::new(store.clone());

        tools
            .settings(r#"{"action":"set_interaction_mode","to":"d7","mode":"always"}"#)
            .unwrap();
        let interaction = store.interaction_modes("discord").unwrap();
        assert_eq!(interaction.len(), 1);
        assert_eq!(interaction[0].scope, InteractionScope::Channel);
        assert_eq!(interaction[0].target_id, "200000000000000000");
        assert_eq!(interaction[0].mode, InteractionMode::Always);

        tools
            .settings(r#"{"action":"clear_interaction_mode","to":"d7"}"#)
            .unwrap();
        assert!(store.interaction_modes("discord").unwrap().is_empty());

        tools
            .settings(r#"{"action":"set_reply_mode","to":"d7","mode":"direct"}"#)
            .unwrap();
        let replies = store.reply_modes("discord").unwrap();
        assert_eq!(replies.len(), 1);
        assert_eq!(replies[0].scope, ReplyScope::Channel);
        assert_eq!(replies[0].target_id, "100000000000000000");
        assert_eq!(replies[0].mode, ReplyMode::Direct);

        tools
            .settings(
                r#"{"action":"set_interaction_mode","scope":"default","mode":"mention-only"}"#,
            )
            .unwrap();
        tools
            .settings(r#"{"action":"set_reply_mode","scope":"default","mode":"thread"}"#)
            .unwrap();
        let defaults = store.messenger_defaults("discord").unwrap();
        assert_eq!(defaults.interaction_mode, InteractionMode::MentionOnly);
        assert_eq!(defaults.reply_mode, ReplyMode::Thread);

        tools
            .settings(r#"{"action":"clear_interaction_mode","scope":"default"}"#)
            .unwrap();
        tools
            .settings(r#"{"action":"clear_reply_mode","scope":"default"}"#)
            .unwrap();
        let defaults = store.messenger_defaults("discord").unwrap();
        assert_eq!(defaults.interaction_mode, InteractionMode::Auto);
        assert_eq!(defaults.reply_mode, ReplyMode::Auto);
    }
}
