use std::borrow::Cow;
use std::sync::Arc;

use environment::ToolSpec;
use serde::Deserialize;

type Error = Box<dyn std::error::Error + Send + Sync>;

#[async_trait::async_trait]
pub trait SkillManageBackend: Send + Sync {
    async fn list(&self) -> Result<String, String>;
    async fn read(&self, name: &str) -> Result<String, String>;
    /// Imports or updates a managed skill from a workspace folder containing `SKILL.md`.
    async fn save(&self, path: &str) -> Result<String, String>;
    async fn adopt(&self, name: &str) -> Result<String, String>;
    async fn remove(&self, name: &str) -> Result<String, String>;
    async fn set_mode(&self, name: &str, mode: storage::SkillMode) -> Result<String, String>;
    async fn github_preview(&self, url: &str, subpath: Option<&str>) -> Result<String, String>;
    async fn github_import(
        &self,
        url: &str,
        subpath: Option<&str>,
        skills: Option<Vec<String>>,
    ) -> Result<String, String>;
}

pub const TOOL: ToolSpec = ToolSpec {
    name: Cow::Borrowed("manage_skills"),
    description: Cow::Borrowed(
        "Manage this bot's skills: list or read them, save a workspace folder containing SKILL.md as a managed skill, adopt a detected skill, remove one, set where it may be used, or preview/import skills from GitHub. Mutations (save, adopt, remove, set_mode, github_import) should only be performed when requested from a DM, web chat, or the bot's home channel.",
    ),
    input_schema: Cow::Borrowed(
        r#"{"type":"object","properties":{"action":{"type":"string","enum":["list","read","save","adopt","remove","set_mode","github_preview","github_import"],"description":"What to do"},"name":{"type":"string","description":"Skill name (for read, adopt, remove and set_mode)"},"path":{"type":"string","description":"Workspace folder path containing SKILL.md (for save)"},"mode":{"type":"string","enum":["both","chat","task","off"],"description":"Where the skill may be used (for set_mode)"},"url":{"type":"string","description":"GitHub repo, tree or blob URL (for github_preview and github_import)"},"subpath":{"type":"string","description":"Optional subdirectory for a GitHub import"},"skills":{"type":"array","items":{"type":"string"},"description":"Skill names to import with github_import; omit to import all found"}},"required":["action"]}"#,
    ),
};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    List,
    Read,
    Save,
    Adopt,
    Remove,
    SetMode,
    GithubPreview,
    GithubImport,
}

#[derive(Deserialize)]
struct Args {
    action: Action,
    name: Option<String>,
    path: Option<String>,
    mode: Option<String>,
    url: Option<String>,
    subpath: Option<String>,
    skills: Option<Vec<String>>,
}

/// Task-facing grouped skill-management tool, backed by the agent runtime.
#[derive(Clone)]
pub struct SkillManageTools {
    backend: Arc<dyn SkillManageBackend>,
}

impl SkillManageTools {
    pub fn new(backend: Arc<dyn SkillManageBackend>) -> Self {
        Self { backend }
    }

    pub async fn execute(&self, arguments: &str) -> Result<String, Error> {
        let args: Args = serde_json::from_str(arguments)?;
        let result = match args.action {
            Action::List => self.backend.list().await,
            Action::Read => {
                self.backend
                    .read(required(args.name.as_deref(), "name")?)
                    .await
            }
            Action::Save => {
                self.backend
                    .save(required(args.path.as_deref(), "path")?)
                    .await
            }
            Action::Adopt => {
                self.backend
                    .adopt(required(args.name.as_deref(), "name")?)
                    .await
            }
            Action::Remove => {
                self.backend
                    .remove(required(args.name.as_deref(), "name")?)
                    .await
            }
            Action::SetMode => {
                let name = required(args.name.as_deref(), "name")?;
                let mode = required(args.mode.as_deref(), "mode")?;
                let mode = storage::SkillMode::parse(mode)
                    .ok_or("mode must be one of both, chat, task or off")?;
                self.backend.set_mode(name, mode).await
            }
            Action::GithubPreview => {
                self.backend
                    .github_preview(
                        required(args.url.as_deref(), "url")?,
                        clean(args.subpath.as_deref()),
                    )
                    .await
            }
            Action::GithubImport => {
                let skills = args.skills.map(|skills| {
                    skills
                        .into_iter()
                        .map(|skill| skill.trim().to_owned())
                        .filter(|skill| !skill.is_empty())
                        .collect::<Vec<_>>()
                });
                self.backend
                    .github_import(
                        required(args.url.as_deref(), "url")?,
                        clean(args.subpath.as_deref()),
                        skills,
                    )
                    .await
            }
        };
        result.map_err(|error| -> Error { error.into() })
    }
}

fn required<'a>(value: Option<&'a str>, field: &str) -> Result<&'a str, Error> {
    clean(value).ok_or_else(|| format!("{field} is required").into())
}

fn clean(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}
