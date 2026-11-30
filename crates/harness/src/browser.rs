use std::borrow::Cow;
use std::sync::Arc;

use browser_protocol::{Action, Reply, Request};
use environment::{Image, ToolSpec};
use serde::Deserialize;

/// Server-side browser access the harness exposes to task sessions. The
/// implementation lives in `agent`, which owns the companion process and the
/// tab ownership map.
#[async_trait::async_trait]
pub trait BrowserBackend: Send + Sync {
    /// Whether the companion is connected and ready right now.
    fn ready(&self) -> bool;
    /// The browser profile currently assigned to this bot.
    fn profile(&self) -> Result<Option<String>, String>;
    /// Resolves one of this bot's secrets. The value is only ever sent to the
    /// companion; tool results carry the secret's name, never the value.
    fn secret(&self, name: &str) -> Result<Option<String>, String>;
    /// Opens a tab for `owner` (the task session id), durable across tasks
    /// when `keep` is set.
    async fn open(
        &self,
        owner: &str,
        profile: String,
        url: Option<String>,
        keep: bool,
    ) -> Result<Reply, String>;
    /// Runs one companion request for `owner` (the task session id).
    async fn execute(&self, owner: &str, request: Request) -> Result<Reply, String>;
    /// Promotes a task-owned tab into a persistent kept tab leased to `owner`.
    async fn keep_tab(&self, owner: &str, tab: &str) -> Result<String, String>;
    /// Ends `owner`'s browser use: closes its task tabs and releases kept-tab leases.
    async fn close_owner(&self, owner: &str);
    /// The task's own tabs plus its bot's kept tabs.
    fn tabs(&self, owner: &str) -> Vec<TaskTab>;
}

/// One tab in `browser_tabs` output.
pub struct TaskTab {
    pub tab: String,
    pub url: String,
    pub title: String,
    pub kept: bool,
    pub leased_to_owner: bool,
    pub leased_to_other: bool,
    pub user_controlled: bool,
}

/// Text-plus-image result of a browser tool call.
pub struct BrowserOutcome {
    pub content: String,
    pub images: Vec<Image>,
}

impl BrowserOutcome {
    fn text(content: String) -> Self {
        Self {
            content,
            images: Vec::new(),
        }
    }
}

/// Dynamic task browser tools. `specs` is empty while the bot has no profile
/// or the companion is not ready, so tasks only see the tools when usable.
#[derive(Clone)]
pub struct BrowserTools {
    backend: Arc<dyn BrowserBackend>,
}

impl BrowserTools {
    pub fn new(backend: Arc<dyn BrowserBackend>) -> Self {
        Self { backend }
    }

    pub fn enabled(&self) -> bool {
        self.backend.ready() && self.backend.profile().ok().flatten().is_some()
    }

    pub fn specs(&self) -> Vec<ToolSpec> {
        if self.enabled() {
            TOOLS.to_vec()
        } else {
            Vec::new()
        }
    }

    /// Closes every tab owned by a finished task. Cleanup is best-effort: the
    /// companion exiting also closes its tabs, and a dead companion must not
    /// block task completion.
    pub async fn close_owner(&self, owner: &str) {
        self.backend.close_owner(owner).await;
    }

    pub async fn execute(
        &self,
        owner: &str,
        name: &str,
        arguments: &str,
    ) -> Result<BrowserOutcome, String> {
        if !self.backend.ready() {
            return Err("browser is not ready".into());
        }
        let profile = self
            .backend
            .profile()?
            .ok_or_else(|| "this bot has no browser profile".to_owned())?;
        match name {
            "browser_open" => {
                let args: OpenArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .open(owner, profile, args.url, args.keep.unwrap_or(false))
                    .await?;
                let Reply::Opened { tab, page } = reply else {
                    return Err(unexpected("browser_open"));
                };
                Ok(BrowserOutcome::text(format!(
                    "tab: {tab}\n{}",
                    page_text(&page)
                )))
            }
            "browser_keep" => {
                let args: TabArgs = parse(arguments)?;
                let message = self.backend.keep_tab(owner, &args.tab).await?;
                Ok(BrowserOutcome::text(message))
            }
            "browser_navigate" => {
                let args: NavigateArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .execute(
                        owner,
                        Request::Navigate {
                            tab: args.tab,
                            url: args.url,
                        },
                    )
                    .await?;
                let Reply::Navigated { page } = reply else {
                    return Err(unexpected("browser_navigate"));
                };
                Ok(BrowserOutcome::text(page_text(&page)))
            }
            "browser_nav" => {
                let args: NavArgs = parse(arguments)?;
                let expression = match args.action.as_str() {
                    "back" => "history.back()",
                    "forward" => "history.forward()",
                    "reload" => "location.reload()",
                    action => return Err(format!("unknown browser navigation '{action}'")),
                };
                self.backend
                    .execute(
                        owner,
                        Request::Evaluate {
                            tab: args.tab,
                            expression: expression.into(),
                        },
                    )
                    .await?;
                Ok(BrowserOutcome::text(format!("navigated {}", args.action)))
            }
            "browser_snapshot" => {
                let args: TabArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .execute(owner, Request::Snapshot { tab: args.tab })
                    .await?;
                let Reply::Snapshot { page, tree } = reply else {
                    return Err(unexpected("browser_snapshot"));
                };
                Ok(BrowserOutcome::text(format!(
                    "{}\n\n{tree}",
                    page_text(&page)
                )))
            }
            "browser_act" => {
                let args: ActArgs = parse(arguments)?;
                let mut secret_name = None;
                let action = match args.action.as_str() {
                    "click" => Action::Click,
                    "type" => {
                        let text = match (args.text, args.secret) {
                            (Some(text), None) => text,
                            (None, Some(name)) => {
                                let name = name.trim().to_owned();
                                if !storage::valid_secret_name(&name) {
                                    return Err(format!("invalid secret name '{name}'"));
                                }
                                let value = self
                                    .backend
                                    .secret(&name)?
                                    .ok_or_else(|| format!("no secret named '{name}'"))?;
                                secret_name = Some(name);
                                value
                            }
                            _ => {
                                return Err(
                                    "type requires exactly one of 'text' or 'secret'".into()
                                );
                            }
                        };
                        Action::Type {
                            text,
                            submit: args.submit.unwrap_or(false),
                        }
                    }
                    "press" => Action::Press {
                        key: args.key.ok_or("press requires 'key'")?,
                    },
                    "select" => Action::Select {
                        value: args.value.ok_or("select requires 'value'")?,
                    },
                    "hover" => Action::Hover,
                    action => return Err(format!("unknown browser action '{action}'")),
                };
                let reply = self
                    .backend
                    .execute(
                        owner,
                        Request::Act {
                            tab: args.tab,
                            element: args.element,
                            action,
                        },
                    )
                    .await?;
                let Reply::Acted { page } = reply else {
                    return Err(unexpected("browser_act"));
                };
                let action = match secret_name {
                    Some(name) => format!("typed secret {name}"),
                    None => format!("action: {}", args.action),
                };
                Ok(BrowserOutcome::text(format!(
                    "{action}\n{}",
                    page_text(&page)
                )))
            }
            "browser_evaluate" => {
                let args: EvaluateArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .execute(
                        owner,
                        Request::Evaluate {
                            tab: args.tab,
                            expression: args.expression,
                        },
                    )
                    .await?;
                let Reply::Evaluated { value } = reply else {
                    return Err(unexpected("browser_evaluate"));
                };
                Ok(BrowserOutcome::text(
                    serde_json::to_string(&value).map_err(|error| error.to_string())?,
                ))
            }
            "browser_screenshot" => {
                let args: ScreenshotArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .execute(
                        owner,
                        Request::Screenshot {
                            tab: args.tab,
                            full_page: args.full_page.unwrap_or(false),
                        },
                    )
                    .await?;
                let Reply::Screenshot { png } = reply else {
                    return Err(unexpected("browser_screenshot"));
                };
                Ok(BrowserOutcome {
                    content: "Screenshot [image/png]".into(),
                    images: vec![Image {
                        mime: "image/png".into(),
                        data: png,
                    }],
                })
            }
            "browser_tabs" => {
                let tabs = self.backend.tabs(owner);
                if tabs.is_empty() {
                    return Ok(BrowserOutcome::text("No open tabs.".into()));
                }
                Ok(BrowserOutcome::text(
                    tabs.into_iter()
                        .map(|tab| {
                            let status = if tab.user_controlled {
                                "user-controlled"
                            } else if !tab.kept {
                                "task tab"
                            } else if tab.leased_to_owner {
                                "kept, in use by this task"
                            } else if tab.leased_to_other {
                                "kept, in use by another task"
                            } else {
                                "kept, free"
                            };
                            format!(
                                "tab: {}\nurl: {}\ntitle: {}\nstatus: {status}",
                                tab.tab, tab.url, tab.title
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                ))
            }
            "browser_close" => {
                let args: TabArgs = parse(arguments)?;
                let reply = self
                    .backend
                    .execute(owner, Request::Close { tab: args.tab })
                    .await?;
                let Reply::Closed = reply else {
                    return Err(unexpected("browser_close"));
                };
                Ok(BrowserOutcome::text("closed".into()))
            }
            _ => Err(format!("unknown tool: {name}")),
        }
    }
}

fn parse<'a, T: Deserialize<'a>>(arguments: &'a str) -> Result<T, String> {
    serde_json::from_str(arguments).map_err(|error| error.to_string())
}

fn unexpected(tool: &str) -> String {
    format!("browser companion returned an unexpected reply for {tool}")
}

fn page_text(page: &browser_protocol::Page) -> String {
    format!("url: {}\ntitle: {}", page.url, page.title)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenArgs {
    url: Option<String>,
    keep: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NavigateArgs {
    tab: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NavArgs {
    tab: String,
    action: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TabArgs {
    tab: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActArgs {
    tab: String,
    #[serde(rename = "ref")]
    element: String,
    action: String,
    text: Option<String>,
    secret: Option<String>,
    submit: Option<bool>,
    key: Option<String>,
    value: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EvaluateArgs {
    tab: String,
    expression: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenshotArgs {
    tab: String,
    #[serde(rename = "fullPage")]
    full_page: Option<bool>,
}

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: Cow::Borrowed("browser_open"),
        description: Cow::Borrowed(
            "Open a tab in this bot's browser profile, at url if given. Returns the tab id, url and title. The tab closes when this task ends. Set keep only for a page that should outlive the task, such as a dashboard or a logged-in app you will come back to. A kept tab stays open until someone closes it, and other tasks can use it. Each open tab costs memory, so keep only a few.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"url":{"type":"string","description":"URL to load; omit for a blank tab"},"keep":{"type":"boolean","description":"Keep the tab open across tasks"}}}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_keep"),
        description: Cow::Borrowed(
            "Promote one of this task's own tabs to a kept tab that stays open after the task ends. Use it when a flow reaches a login, 2FA, captcha, or payment page a person or later task must finish.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"}},"required":["tab"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_navigate"),
        description: Cow::Borrowed(
            "Load a URL in a tab you can use and wait for the page to finish loading.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"},"url":{"type":"string"}},"required":["tab","url"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_nav"),
        description: Cow::Borrowed(
            "Navigate a tab's browser history back or forward, or reload the page.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"},"action":{"type":"string","enum":["back","forward","reload"]}},"required":["tab","action"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_snapshot"),
        description: Cow::Borrowed(
            "Read a tab as an indented text tree. Elements you can act on carry refs for browser_act. Take a new snapshot after a navigation or any change on the page, since old refs stop working.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"}},"required":["tab"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_act"),
        description: Cow::Borrowed(
            "Click, type, press a key, select an option or hover on a snapshot ref. To type, give text or secret, never both. A secret is the name of one of this bot's secrets; its value is typed without appearing in the conversation.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"},"ref":{"type":"string"},"action":{"type":"string","enum":["click","type","press","select","hover"]},"text":{"type":"string","description":"Text to type"},"secret":{"type":"string","description":"Name of a stored secret to type"},"submit":{"type":"boolean","description":"Press Enter after typing"},"key":{"type":"string","description":"Key for press, such as Enter, Tab, Escape, ArrowDown"},"value":{"type":"string","description":"Option value or label for select"}},"required":["tab","ref","action"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_evaluate"),
        description: Cow::Borrowed(
            "Run a JavaScript expression in a tab's main frame and return its JSON value.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"},"expression":{"type":"string"}},"required":["tab","expression"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_screenshot"),
        description: Cow::Borrowed(
            "Take a PNG of a tab. Set fullPage to include the whole page, not just what fits on screen.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"},"fullPage":{"type":"boolean"}},"required":["tab"]}"#,
        ),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_tabs"),
        description: Cow::Borrowed(
            "List the tabs you can use. That means your own tabs and the bot's kept tabs, with id, url and title. A kept tab also shows whether it is free, used by another task, or controlled by the user.",
        ),
        input_schema: Cow::Borrowed(r#"{"type":"object","properties":{}}"#),
    },
    ToolSpec {
        name: Cow::Borrowed("browser_close"),
        description: Cow::Borrowed(
            "Close a tab. Close a kept tab only when nobody needs it anymore, since other tasks may rely on it.",
        ),
        input_schema: Cow::Borrowed(
            r#"{"type":"object","properties":{"tab":{"type":"string"}},"required":["tab"]}"#,
        ),
    },
];
