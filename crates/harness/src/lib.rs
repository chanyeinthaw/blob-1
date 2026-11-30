pub mod browser;
pub mod callback;
pub mod chat;
pub mod inbox;
pub mod messenger;
pub mod monitor;
pub mod schedule;
pub mod secret;
pub mod settings;
pub mod share;
pub mod skill_manage;
pub mod watch;
pub mod webhook;
pub use browser::BrowserTools;
pub use callback::CallbackTools;
pub use messenger::Messengers;
pub use monitor::MonitorTools;
pub use secret::SecretTools;
pub use settings::{SettingsTools, StatusBackend, StatusTools};
pub use share::{PinnedWorkspace, ShareTools};
pub use skill_manage::{SkillManageBackend, SkillManageTools};
pub use webhook::WebhookTools;
mod compaction;
pub mod prompt;
pub mod session;
mod tasks;
mod utility;
pub use utility::{decide_inline, decide_respond, parse_inline, parse_respond, Utility};

pub use chat::{
    ChatHarness, Current, ModelSelection, Models, ZoomId, CHAT_PROMPT, DEFAULT_INSTRUCTIONS,
};
pub use llm::{CompletionRequest, CompletionResponse, Llm, LlmError, ToolCallRequest, Usage};
pub use prompt::SUB_PROMPT;
pub use session::{
    CompactionConfig, EnvironmentPaths, HarnessConfig, HarnessError, MemoryTools, SessionHarness,
    SkillModes, Step,
};

/// Stable FNV-1a 64-bit hash used to build compact (<= 64 char) upstream
/// `prompt_cache_key` values scoped per workspace / session.
pub(crate) fn prompt_cache_key(scope: &str, workspace: &std::path::Path, extra: &str) -> String {
    use std::os::unix::ffi::OsStrExt;
    let mut hash: u64 = 0xcbf29ce484222325;
    for chunk in [workspace.as_os_str().as_bytes(), b"\0", extra.as_bytes()] {
        for &byte in chunk {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    format!("blob-1:{scope}:{hash:016x}")
}
