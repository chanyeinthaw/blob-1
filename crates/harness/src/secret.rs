use std::borrow::Cow;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use environment::{Environment, ToolSpec};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use storage::{ConfigStore, SecretStore};

type Error = Box<dyn std::error::Error + Send + Sync>;

/// How long a request link stays open.
pub const REQUEST_TTL_SECS: i64 = 600;
const MAX_LABEL_LEN: usize = 200;
const DEFAULT_FILE_TTL_MINUTES: u64 = 15;
const MAX_FILE_TTL_MINUTES: u64 = 60;
const DEFAULT_SHARE_TTL_MINUTES: u64 = 5;
const MAX_SHARE_TTL_MINUTES: u64 = 1440;

pub const REQUEST: ToolSpec = ToolSpec {
    name: Cow::Borrowed("request_secret"),
    description: Cow::Borrowed(
        "Create a one-time link, valid 10 minutes, where the user enters a secret (an API key, token or password) instead of sending it in chat. Give the link to the user. When they submit it, an event tells you the secret is stored; a task can then read it with the secret tool. Submitting under an existing name replaces it. Returns the link.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"name":{"type":"string","pattern":"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$","description":"Name to store the secret under (e.g. github_token)"},"label":{"type":"string","description":"What to ask for, shown on the form"}},"required":["name"]}"#,
    ),
};

pub const READ: ToolSpec = ToolSpec {
    name: Cow::Borrowed("secret"),
    description: Cow::Borrowed(
        "Put a stored secret in a private file and get the file's path; the value never enters this conversation. Use it from the file (e.g. `gh auth login --with-token < PATH`), and never print, echo or cat it. The file is deleted after ttl_minutes (default 15, max 60). An unknown name lists the stored names; ask the user for a missing one with request_secret.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"name":{"type":"string","description":"The secret's name"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":60,"description":"Minutes until the file is deleted (default 15)"}},"required":["name"]}"#,
    ),
};

/// `share_secret` for tasks: a stored secret or a workspace file.
pub const SHARE: ToolSpec = ToolSpec {
    name: Cow::Borrowed("share_secret"),
    description: Cow::Borrowed(
        "Create a one-time link that shows the user a secret, such as a password, an API key or a whole .env file, instead of putting it in chat. Share a stored secret by name, or a text file by path; the file is deleted once it is in the link, so write a generated credential straight to a file and never print it. The link works once and expires after ttl_minutes (default 5, max 1440). Returns a share handle, not the link: put [share:<handle>] in your report, and the chat sends the user the link. Never put the value in a report. An event tells the chat when the link is opened.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"name":{"type":"string","description":"A stored secret to share"},"path":{"type":"string","description":"A text file to share instead (at most 64 KiB); deleted once shared"},"label":{"type":"string","description":"What it is, shown on the page"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":1440,"description":"Minutes until the link expires (default 5)"}}}"#,
    ),
};

/// `share_secret` for chat, which has no files: stored secrets only.
pub const SHARE_STORED: ToolSpec = ToolSpec {
    name: Cow::Borrowed("share_secret"),
    description: Cow::Borrowed(
        "Create a one-time link that shows the user a stored secret instead of putting it in chat. The link works once and expires after ttl_minutes (default 5, max 1440). Returns a share handle: put [share:<handle>] in a send and the system replaces it with the link. Never send the value. An event tells you when the link is opened. To share a file, such as a generated .env, ask a task to do it.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"name":{"type":"string","description":"The stored secret to share"},"label":{"type":"string","description":"What it is, shown on the page"},"ttl_minutes":{"type":"integer","minimum":1,"maximum":1440,"description":"Minutes until the link expires (default 5)"}},"required":["name"]}"#,
    ),
};

pub const LIST: ToolSpec = ToolSpec {
    name: Cow::Borrowed("secrets"),
    description: Cow::Borrowed(
        "List the names of stored secrets for this bot (never returns secret values).",
    ),
    input_schema: Cow::Borrowed(r#"{"type":"object","properties":{}}"#),
};

#[derive(Deserialize)]
struct RequestArgs {
    name: String,
    label: Option<String>,
}

#[derive(Deserialize)]
struct ShareArgs {
    name: Option<String>,
    path: Option<String>,
    label: Option<String>,
    ttl_minutes: Option<u64>,
}

#[derive(Deserialize)]
struct ReadArgs {
    name: String,
    ttl_minutes: Option<u64>,
}

/// The per-bot `request_secret` (chat and tasks) and `secret` (tasks) tools.
#[derive(Clone)]
pub struct SecretTools {
    secrets: Arc<dyn SecretStore>,
    config: Arc<dyn ConfigStore>,
}

impl SecretTools {
    pub fn new(secrets: Arc<dyn SecretStore>, config: Arc<dyn ConfigStore>) -> Self {
        Self { secrets, config }
    }

    /// `secrets`: lists secret names and update times, never their values.
    pub fn list(&self) -> Result<String, Error> {
        let secrets = self.secrets.secrets()?;
        if secrets.is_empty() {
            return Ok("no secrets stored".into());
        }
        Ok(secrets
            .into_iter()
            .map(|secret| {
                let updated = chrono::DateTime::from_timestamp(secret.updated_at, 0)
                    .map(|time| time.to_rfc3339())
                    .unwrap_or_else(|| secret.updated_at.to_string());
                format!("{} (updated {updated})", secret.name)
            })
            .collect::<Vec<_>>()
            .join("\n"))
    }

    /// `request_secret`: opens a one-time request and returns its link.
    pub fn request(&self, arguments: &str) -> Result<String, Error> {
        let args: RequestArgs = serde_json::from_str(arguments)?;
        let label = args
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty());
        let link = create_request(
            self.secrets.as_ref(),
            self.config.as_ref(),
            args.name.trim(),
            label,
        )?;
        Ok(format!(
            "url: {}\nexpires_in_minutes: {}",
            link.url,
            REQUEST_TTL_SECS / 60
        ))
    }

    /// `secret`: writes the value to a file in `environment` and returns its path.
    pub async fn read<E: Environment + ?Sized>(
        &self,
        environment: &E,
        arguments: &str,
    ) -> Result<String, Error> {
        let args: ReadArgs = serde_json::from_str(arguments)?;
        let name = args.name.trim();
        let minutes = args.ttl_minutes.unwrap_or(DEFAULT_FILE_TTL_MINUTES);
        if !(1..=MAX_FILE_TTL_MINUTES).contains(&minutes) {
            return Err(format!("ttl_minutes must be between 1 and {MAX_FILE_TTL_MINUTES}").into());
        }
        let Some(value) = self.secrets.secret_value(name)? else {
            let names: Vec<String> = self
                .secrets
                .secrets()?
                .into_iter()
                .map(|secret| secret.name)
                .collect();
            return Err(if names.is_empty() {
                format!("no secret named '{name}', and none are stored").into()
            } else {
                format!("no secret named '{name}'; stored: {}", names.join(", ")).into()
            });
        };
        let path = environment
            .write_secret(name, &value, Duration::from_secs(minutes * 60))
            .await?;
        Ok(format!("path: {path}\ndeleted_in_minutes: {minutes}"))
    }
}

impl SecretTools {
    /// `share_secret`: puts a stored secret, or a file taken from
    /// `environment`, behind a one-time link. Chat passes no environment.
    pub async fn share<E: Environment + ?Sized>(
        &self,
        environment: Option<&E>,
        arguments: &str,
    ) -> Result<String, Error> {
        let args: ShareArgs = serde_json::from_str(arguments)?;
        let minutes = args.ttl_minutes.unwrap_or(DEFAULT_SHARE_TTL_MINUTES);
        if !(1..=MAX_SHARE_TTL_MINUTES).contains(&minutes) {
            return Err(
                format!("ttl_minutes must be between 1 and {MAX_SHARE_TTL_MINUTES}").into(),
            );
        }
        let label = args
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty());
        if label.is_some_and(|label| label.chars().count() > MAX_LABEL_LEN) {
            return Err(format!("label must be at most {MAX_LABEL_LEN} characters").into());
        }
        if self.config.public_url()?.is_none() {
            return Err(
                "public URL is not configured; start agent serve with --public-url to share secrets"
                    .into(),
            );
        }
        // Checked before a file is taken, since taking deletes it.
        let (name, value) = match (args.name.as_deref().map(str::trim), args.path.as_deref()) {
            (Some(name), None) => {
                let value = self
                    .secrets
                    .secret_value(name)?
                    .ok_or_else(|| format!("no secret named '{name}'"))?;
                (name.to_owned(), value)
            }
            (None, Some(path)) => {
                let environment =
                    environment.ok_or("only a task can share a file; share a stored secret by name")?;
                let name = std::path::Path::new(path)
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .ok_or_else(|| format!("{path} is not a file"))?;
                (name, environment.take_file(path).await?)
            }
            _ => return Err("give exactly one of name or path".into()),
        };
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before epoch")
            .as_secs() as i64;
        let id = format!("shr_{}", nanoid::nanoid!(16, &HANDLE_ALPHABET));
        let token = format!("sec_{}", nanoid::nanoid!(43));
        self.secrets.create_secret_share(
            &storage::NewSecretShare {
                id: &id,
                token: &token,
                token_hash: &Sha256::digest(token.as_bytes()),
                name: &name,
                label,
                value: &value,
                expires_at: now + minutes as i64 * 60,
            },
            now,
        )?;
        Ok(format!(
            "share: {id}\nsend_as: [share:{id}]\nexpires_in_minutes: {minutes}"
        ))
    }

    /// Replaces each `[share:shr_…]` in a `send` call's `text` with its live
    /// reveal URL and returns the call's arguments. Fails on a share that is
    /// unknown, used or expired, so a dead link is never sent.
    pub fn expand_send_shares(&self, arguments: &str) -> Result<String, Error> {
        let mut args: serde_json::Value = serde_json::from_str(arguments)?;
        let Some(text) = args.get("text").and_then(serde_json::Value::as_str) else {
            return Ok(arguments.to_owned());
        };
        if find_handle(text).is_none() {
            return Ok(arguments.to_owned());
        }
        let expanded = self.expand_shares(text)?;
        args["text"] = serde_json::Value::String(expanded);
        Ok(args.to_string())
    }

    fn expand_shares(&self, text: &str) -> Result<String, Error> {
        let base_url = self
            .config
            .public_url()?
            .ok_or("public URL is not configured")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before epoch")
            .as_secs() as i64;
        expand_share_placeholders(text, base_url.trim_end_matches('/'), |id| {
            Ok(self.secrets.secret_share_token(id, now)?)
        })
    }
}

/// Handles use letters and digits only, so they never look like a
/// redactable `sec_` token and end cleanly at `]`.
const HANDLE_ALPHABET: [char; 62] = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r',
    's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J',
    'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '0', '1',
    '2', '3', '4', '5', '6', '7', '8', '9',
];
const SHARE_OPEN: &str = "[share:";

const HANDLE_LEN: usize = 16;

/// The first `[share:shr_<16 letters or digits>]` in `text`: its byte range
/// and the handle. Other bracketed text is left alone.
fn find_handle(text: &str) -> Option<(usize, usize, &str)> {
    let mut from = 0;
    while let Some(found) = text[from..].find(SHARE_OPEN) {
        let start = from + found;
        let id_start = start + SHARE_OPEN.len();
        let id_end = id_start + "shr_".len() + HANDLE_LEN;
        if text.get(id_start..id_end).is_some_and(|id| {
            id.starts_with("shr_") && id[4..].bytes().all(|b| b.is_ascii_alphanumeric())
        }) && text[id_end..].starts_with(']')
        {
            return Some((start, id_end + 1, &text[id_start..id_end]));
        }
        from = id_start;
    }
    None
}

/// Replaces every `[share:shr_…]` with `<base_url>/reveal/<token>`, looking
/// each token up by handle.
fn expand_share_placeholders(
    text: &str,
    base_url: &str,
    token: impl Fn(&str) -> Result<Option<String>, Error>,
) -> Result<String, Error> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((start, end, id)) = find_handle(rest) {
        let token = token(id)?.ok_or_else(|| {
            format!("share {id} has expired or was already opened; share the secret again")
        })?;
        out.push_str(&rest[..start]);
        out.push_str(&format!("{base_url}/reveal/{token}"));
        rest = &rest[end..];
    }
    out.push_str(rest);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_placeholders_expand_to_live_links_and_reject_dead_ones() {
        let token = |id: &str| -> Result<Option<String>, Error> {
            Ok((id == "shr_live000000000000").then(|| "sec_TOKEN".to_owned()))
        };
        assert_eq!(
            expand_share_placeholders(
                "AWS keys: [share:shr_live000000000000] (once) [share:<handle>]",
                "https://bot.example",
                token
            )
            .unwrap(),
            "AWS keys: https://bot.example/reveal/sec_TOKEN (once) [share:<handle>]"
        );
        assert!(expand_share_placeholders("[share:shr_gone000000000000]", "https://bot.example", token)
            .unwrap_err()
            .to_string()
            .contains("shr_gone000000000000"));
    }
}

/// A request link and when it stops working (Unix seconds).
pub struct RequestLink {
    pub url: String,
    pub expires_at: i64,
}

/// Opens a one-time secret request: shared by the `request_secret` tool, the
/// web page and the CLI. Needs the public URL, since the user opens the link.
pub fn create_request(
    secrets: &dyn SecretStore,
    config: &dyn ConfigStore,
    name: &str,
    label: Option<&str>,
) -> Result<RequestLink, Error> {
    let Some(base_url) = config.public_url()? else {
        return Err(
            "public URL is not configured; start agent serve with --public-url to request secrets"
                .into(),
        );
    };
    if !storage::valid_secret_name(name) {
        return Err(
            "name must be 1-64 of letters, digits, '_', '.' or '-', not starting with '.'".into(),
        );
    }
    if label.is_some_and(|label| label.chars().count() > MAX_LABEL_LEN) {
        return Err(format!("label must be at most {MAX_LABEL_LEN} characters").into());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time before epoch")
        .as_secs() as i64;
    let expires_at = now + REQUEST_TTL_SECS;
    let token = format!("sec_{}", nanoid::nanoid!(43));
    let token_hash = Sha256::digest(token.as_bytes());
    secrets.create_secret_request(&token_hash, name, label, expires_at, now)?;
    Ok(RequestLink {
        url: format!("{}/secret/{token}", base_url.trim_end_matches('/')),
        expires_at,
    })
}
