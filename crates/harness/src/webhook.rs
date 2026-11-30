use std::borrow::Cow;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use environment::ToolSpec;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use storage::{ConfigStore, WebhookStore};

type Error = Box<dyn std::error::Error + Send + Sync>;

const MAX_NAME_LEN: usize = 80;

pub const TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("webhook"),
    description: Cow::Borrowed(
        "Manage persistent inbound webhooks for this bot. Incoming POSTs wake chat as <event source=\"webhook\">. Webhooks are capability URLs owned by this bot: listing and creating returns their URLs, like callback. Only run create, enable, disable, or remove when asked from a DM, web chat, or the bot's home channel.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"action":{"type":"string","enum":["list","create","enable","disable","remove"],"description":"What to do"},"name":{"type":"string","minLength":1,"maxLength":80,"description":"Webhook name (required for create)"},"id":{"type":"string","description":"Webhook id (required for enable, disable and remove)"}},"required":["action"]}"#,
    ),
};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    List,
    Create,
    Enable,
    Disable,
    Remove,
}

#[derive(Deserialize)]
struct Args {
    action: Action,
    name: Option<String>,
    id: Option<String>,
}

/// The per-bot `webhook` tool for persistent inbound capability URLs.
#[derive(Clone)]
pub struct WebhookTools {
    webhooks: Arc<dyn WebhookStore>,
    config: Arc<dyn ConfigStore>,
}

impl WebhookTools {
    pub fn new(webhooks: Arc<dyn WebhookStore>, config: Arc<dyn ConfigStore>) -> Self {
        Self { webhooks, config }
    }

    pub fn execute(&self, arguments: &str) -> Result<String, Error> {
        let args: Args = serde_json::from_str(arguments)?;
        match args.action {
            Action::List => self.list(),
            Action::Create => self.create(args.name.as_deref()),
            Action::Enable => self.set_enabled(args.id.as_deref(), true),
            Action::Disable => self.set_enabled(args.id.as_deref(), false),
            Action::Remove => self.remove(args.id.as_deref()),
        }
    }

    fn list(&self) -> Result<String, Error> {
        let base = self.config.public_url()?;
        let hooks = self.webhooks.webhooks()?;
        if hooks.is_empty() {
            return Ok("no webhooks".into());
        }
        Ok(hooks
            .into_iter()
            .map(|hook| {
                let url = webhook_url(base.as_deref(), &hook.token);
                let state = if hook.enabled { "enabled" } else { "disabled" };
                let last = hook
                    .last_triggered_at
                    .map(format_timestamp)
                    .unwrap_or_else(|| "never".into());
                format!(
                    "{} {} {} url={} last_triggered_at={}",
                    hook.id, hook.name, state, url, last
                )
            })
            .collect::<Vec<_>>()
            .join("\n"))
    }

    fn create(&self, name: Option<&str>) -> Result<String, Error> {
        let name = name.map(str::trim).filter(|name| !name.is_empty());
        let Some(name) = name else {
            return Err("name is required for create".into());
        };
        if name.chars().count() > MAX_NAME_LEN {
            return Err(format!("name must be at most {MAX_NAME_LEN} characters").into());
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before epoch")
            .as_secs() as i64;
        let id = nanoid::nanoid!(16);
        let token = nanoid::nanoid!(43);
        let token_hash = Sha256::digest(token.as_bytes());
        let hook = self
            .webhooks
            .create_webhook(&id, name, &token, &token_hash, now)?;
        let base = self.config.public_url()?;
        let url = webhook_url(base.as_deref(), &hook.token);
        let warning = if base.is_none() {
            "\nwarning: --public-url is not configured; the URL is relative to the agent's public address"
        } else {
            ""
        };
        Ok(format!(
            "id: {}\nname: {}\nurl: {url}{warning}",
            hook.id, hook.name
        ))
    }

    fn set_enabled(&self, id: Option<&str>, enabled: bool) -> Result<String, Error> {
        let id = required_id(id)?;
        if !self.webhooks.set_webhook_enabled(id, enabled)? {
            return Err("webhook not found".into());
        }
        Ok(format!(
            "webhook {} {}",
            id,
            if enabled { "enabled" } else { "disabled" }
        ))
    }

    fn remove(&self, id: Option<&str>) -> Result<String, Error> {
        let id = required_id(id)?;
        if !self.webhooks.remove_webhook(id)? {
            return Err("webhook not found".into());
        }
        Ok(format!("webhook {id} removed"))
    }
}

fn required_id(id: Option<&str>) -> Result<&str, Error> {
    id.map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "id is required".into())
}

fn webhook_url(base: Option<&str>, token: &str) -> String {
    match base {
        Some(base) => format!("{}/hooks/{token}", base.trim_end_matches('/')),
        None => format!("/hooks/{token}"),
    }
}

fn format_timestamp(timestamp: i64) -> String {
    chrono::DateTime::from_timestamp(timestamp, 0)
        .map(|time| time.to_rfc3339())
        .unwrap_or_else(|| timestamp.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::Mutex;
    use storage::{
        DiscoveredModel, Home, Model, ModelRef, Provider, ProviderId, ReasoningLevel, Settings,
        StoreError, Webhook,
    };

    fn unsupported<T>() -> Result<T, StoreError> {
        Err(StoreError::Invalid("unsupported in test".into()))
    }

    struct TestConfig {
        public_url: Option<String>,
    }

    impl ConfigStore for TestConfig {
        fn timezone(&self) -> Result<String, StoreError> {
            unsupported()
        }
        fn set_timezone(&self, _timezone: &str) -> Result<(), StoreError> {
            unsupported()
        }
        fn homes(&self) -> Result<Vec<Home>, StoreError> {
            unsupported()
        }
        fn set_home(&self, _messenger: &str, _target: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn instructions(&self) -> Result<Option<String>, StoreError> {
            unsupported()
        }
        fn set_instructions(&self, _text: Option<&str>) -> Result<(), StoreError> {
            unsupported()
        }
        fn auto_respond(&self) -> Result<bool, StoreError> {
            unsupported()
        }
        fn set_auto_respond(&self, _enabled: bool) -> Result<(), StoreError> {
            unsupported()
        }
        fn public_url(&self) -> Result<Option<String>, StoreError> {
            Ok(self.public_url.clone())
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

    #[derive(Default)]
    struct TestWebhooks {
        hooks: Mutex<Vec<Webhook>>,
    }

    impl WebhookStore for TestWebhooks {
        fn webhooks(&self) -> Result<Vec<Webhook>, StoreError> {
            Ok(self.hooks.lock().unwrap().clone())
        }

        fn create_webhook(
            &self,
            id: &str,
            name: &str,
            token: &str,
            _token_hash: &[u8],
            created_at: i64,
        ) -> Result<Webhook, StoreError> {
            let hook = Webhook {
                id: id.into(),
                name: name.into(),
                token: token.into(),
                enabled: true,
                created_at,
                last_triggered_at: None,
            };
            self.hooks.lock().unwrap().push(hook.clone());
            Ok(hook)
        }

        fn set_webhook_enabled(&self, id: &str, enabled: bool) -> Result<bool, StoreError> {
            let mut hooks = self.hooks.lock().unwrap();
            let Some(hook) = hooks.iter_mut().find(|hook| hook.id == id) else {
                return Ok(false);
            };
            hook.enabled = enabled;
            Ok(true)
        }

        fn remove_webhook(&self, id: &str) -> Result<bool, StoreError> {
            let mut hooks = self.hooks.lock().unwrap();
            let len = hooks.len();
            hooks.retain(|hook| hook.id != id);
            Ok(hooks.len() != len)
        }

        fn webhook_by_token_hash(&self, _token_hash: &[u8]) -> Result<Option<Webhook>, StoreError> {
            unsupported()
        }
        fn touch_webhook(&self, _id: &str, _triggered_at: i64) -> Result<(), StoreError> {
            unsupported()
        }
        fn enqueue_webhook_event(
            &self,
            _token_hash: &[u8],
            _now: i64,
            _payload: &str,
        ) -> Result<Option<String>, StoreError> {
            unsupported()
        }
    }

    #[test]
    fn creates_lists_disables_enables_and_removes_webhooks() {
        let hooks = Arc::new(TestWebhooks::default());
        let config = Arc::new(TestConfig {
            public_url: Some("https://bot.example/".into()),
        });
        let tools = WebhookTools::new(hooks, config);

        let created = tools
            .execute(r#"{"action":"create","name":"builds"}"#)
            .unwrap();
        assert!(created.contains("name: builds"));
        assert!(created.contains("url: https://bot.example/hooks/"));
        let id = created
            .lines()
            .find_map(|line| line.strip_prefix("id: "))
            .unwrap()
            .to_owned();

        let listed = tools.execute(r#"{"action":"list"}"#).unwrap();
        assert!(listed.contains(&id));
        assert!(listed.contains("builds enabled"));
        assert!(listed.contains("url=https://bot.example/hooks/"));
        assert!(listed.contains("last_triggered_at=never"));

        let args = format!(r#"{{"action":"disable","id":"{id}"}}"#);
        assert!(tools.execute(&args).unwrap().contains("disabled"));
        assert!(tools
            .execute(r#"{"action":"list"}"#)
            .unwrap()
            .contains("disabled"));

        let args = format!(r#"{{"action":"enable","id":"{id}"}}"#);
        assert!(tools.execute(&args).unwrap().contains("enabled"));

        let args = format!(r#"{{"action":"remove","id":"{id}"}}"#);
        assert!(tools.execute(&args).unwrap().contains("removed"));
        assert_eq!(
            tools.execute(r#"{"action":"list"}"#).unwrap(),
            "no webhooks"
        );
        assert!(tools
            .execute(&args)
            .unwrap_err()
            .to_string()
            .contains("webhook not found"));
    }
}
