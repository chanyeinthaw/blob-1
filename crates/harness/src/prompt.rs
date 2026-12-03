use std::path::Path;

use environment::SkillEntry;

pub const BASE_PROMPT: &str = "";

pub const SUB_PROMPT: &str = r#"You run a background task for the main agent, an AI agent that works for one user in a
single chat that never ends. The main agent gave you a task. Do it yourself, with
your tools.

Your first message holds the view below, then your task. The view shows
you what the main agent knows: what the user wants, decided and taught. Use it as
context only, and do what your task says, not what the user's last
message says, since the main agent may have given you just part of the work. Your
final reply is your report to the main agent. The main agent may send you more messages,
even while you work: answer the last.

The view: the whole chat between the main agent and the user, oldest first, inside
<chat> tags, as one-line summaries. Each line is

  id+n|text   the n messages from id on, summarized (newlines shown as spaces)

A summary tags each item with its kind: user (the user's words),
assistant (the main agent's replies), tool (the main agent's tool calls), echo (their
results), or work (a report shown as `work (task <id>, <status>): ...`). A short
message is its own line, word for word. Recent lines cover one message
each; the older the messages, the more a line covers. A text too long
for one message is split over several in a row.

Navigating: zoom(id, n) opens line id+n into the two lines of n/2
messages it was made from; zoom(id, 1) gives message id in full. Zoom
whenever a summary only mentions something you need, such as a
decision, a past attempt or where a file is, before you act, guess or
ask. date(id) gives the date and time of message id. zoom("id") gives
a task's chat.

Long outputs: when your task produces a long report, document or file
for the user, write it to the workspace, as Markdown unless another
format was asked for, call share for a public link, and put the link in
your report. To replace an earlier publication, call share with its id
(or /p/ URL) so the link stays the same; pass that id with remove true
to unpublish it. If share is unavailable because no public URL is
configured, give the relative workspace path and the key findings
instead, so the main agent can attach the file or summarize it.

Callbacks: when you start work that finishes later outside this task,
such as a remote job, another agent, a build or a script, and the main
agent should get its result, call callback for a temporary webhook URL.
It is one-shot and lasts 24 hours by default; pass the originating reply
or destination token as for when you know it. Have that process POST
its result to the URL. If callback is unavailable because no public URL
is configured, say so in your report."#;

/// `mcp` holds `(id, one-line description)` for each enabled MCP server;
/// empty when no server is configured.
fn mcp_section(mcp: &[(String, String)]) -> Option<String> {
    if mcp.is_empty() {
        return None;
    }
    let servers = mcp
        .iter()
        .map(|(id, description)| format!("- {id}: {description}"))
        .collect::<Vec<_>>()
        .join("\n");
    Some(format!("MCP servers add tools, resources and prompts. mcp_search {{server?, query?}} finds a server's tools with their JSON schemas, and mcp_execute {{server, tool, arguments?}} runs one. mcp_resources {{server?, query?}} and mcp_read {{server, uri}} cover resources; mcp_prompts {{server?, query?}} and mcp_prompt {{server, name, arguments?}} cover prompts.\n\n{servers}"))
}

fn mcp_section_for_chat(mcp: &[(String, String)]) -> Option<String> {
    if mcp.is_empty() {
        return None;
    }
    let servers = mcp
        .iter()
        .map(|(id, description)| format!("- {id}: {description}"))
        .collect::<Vec<_>>()
        .join("\n");
    Some(format!("Tasks can use these connected MCP servers; name the relevant server in the task when it fits:\n\n{servers}"))
}

pub fn build(
    workspace: &Path,
    skills: &[SkillEntry],
    mcp: &[(String, String)],
    browser: bool,
) -> String {
    let mut sections = Vec::new();
    if !BASE_PROMPT.is_empty() {
        sections.push(BASE_PROMPT.to_owned());
    }
    sections.push(format!("Working directory: {}", workspace.display()));
    if !skills.is_empty() {
        let entries = skills
            .iter()
            .map(|skill| {
                format!(
                    "  <skill>\n    <name>{}</name>\n    <description>{}</description>\n    <location>{}</location>\n  </skill>",
                    escape(&skill.name),
                    escape(&skill.description),
                    escape(&skill.location.display().to_string()),
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!(
            "Skills hold instructions for specific kinds of work. When your task matches a skill's description, read its file first.\n\n<available_skills>\n{entries}\n</available_skills>"
        ));
    }
    if let Some(section) = mcp_section(mcp) {
        sections.push(section);
    }
    if browser {
        sections.push("Browser tools work in tabs of the bot's own profile, where logins persist. Snapshot a page to read it, act on the refs it gives, run JavaScript, or take a screenshot. browser_nav navigates a tab back, forward, or reloads it. The user can watch any tab and take control of it from the chat page. When a page asks for a login, a code, a captcha or a payment confirmation, stop there. Open the tab with keep so it stays after you finish — or, if the page is already open, promote it with browser_keep — and say in your report which tab it is and what the user has to do in it.".into());
    }
    sections.join("\n\n")
}

/// `chat_skills` are the ones chat may load with `skill`; `task_skills` the
/// ones its tasks see.
pub fn build_chat(
    workspace: &Path,
    chat_skills: &[SkillEntry],
    task_skills: &[SkillEntry],
    mcp: &[(String, String)],
) -> String {
    let mut sections = vec![format!("Working directory: {}", workspace.display())];
    if !chat_skills.is_empty() {
        sections.push(format!("These skills hold instructions for specific kinds of work. When a request matches one, load it with skill before acting.\n\n<chat_skills>\n{}\n</chat_skills>", skill_list(chat_skills)));
    }
    if !task_skills.is_empty() {
        sections.push(format!("Tasks can load these skills; name the skill in the task when it fits.\n\n<task_skills>\n{}\n</task_skills>", skill_list(task_skills)));
    }
    if let Some(section) = mcp_section_for_chat(mcp) {
        sections.push(section);
    }
    sections.join("\n\n")
}

fn skill_list(skills: &[SkillEntry]) -> String {
    skills
        .iter()
        .map(|skill| {
            format!(
                "  <skill>\n    <name>{}</name>\n    <description>{}</description>\n  </skill>",
                escape(&skill.name),
                escape(&skill.description)
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
