import { Schema } from 'effect'
import { Tool } from 'effect/ai'
import type { AnyTool } from '@blob-1/llm'
import { ExtensionKind, Reasoning, SkillMode } from '@blob-1/contracts'

export const zoomTool = Tool.make('zoom', {
  description:
    "Open the line id+n of the view into the two lines of n/2 under it; n = 1 gives the message whole. With a task id, give that task's chat as stored, with older parts summarized if compacted. With an inbox id like i12, give that batch's full messages. Single-message zoom at offset zero also returns attached images. A long text comes in pages from character at, saying where to go on.",
  parameters: Schema.Struct({
    id: Schema.Union([Schema.Int, Schema.String]).annotate({
      description: 'Numeric memory id, task id, or inbox id like i12',
    }),
    n: Schema.optional(Schema.Int).annotate({
      description: 'Line span to open (1 for full message)',
    }),
    at: Schema.optional(Schema.Int).annotate({
      description: 'Character offset for long text paging',
    }),
  }),
})

export const dateTool = Tool.make('date', {
  description: 'The date and time of message id.',
  parameters: Schema.Struct({
    id: Schema.Int.annotate({ description: 'Numeric memory message id' }),
  }),
})

export const skillTool = Tool.make('skill', {
  description:
    "Load a skill's instructions by name from chat_skills. A long skill comes in parts; pass the offset it names to continue.",
  parameters: Schema.Struct({
    name: Schema.String.annotate({ description: 'Skill name from chat_skills' }),
    offset: Schema.optional(Schema.Int).annotate({
      description: '1-based line offset to continue',
    }),
  }),
})

export const sendTool = Tool.make('send', {
  description:
    'Send a short chat message (up to 300 characters) and/or workspace files. Supply exactly one of reply (m-token) or to (d-token). Use notify for Inbox notifications. Use thread: true to escalate an inline reply into a thread. Pass messenger user IDs in mention instead of writing <@id> in text.',
  parameters: Schema.Struct({
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(300))).annotate({
      description: 'Message text (at most 300 characters; optional when files are attached)',
    }),
    reply: Schema.optional(Schema.String).annotate({
      description: 'm-token of the message to reply to',
    }),
    to: Schema.optional(Schema.String).annotate({ description: 'A d-token destination' }),
    mention: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        'Messenger user IDs to mention (pass raw IDs here; do not write <@id> tags in text)',
    }),
    thread: Schema.optional(Schema.Boolean).annotate({
      description: 'Move an inline reply into a thread started from the replied message',
    }),
    files: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(10))).annotate({
      description:
        'Relative workspace file paths to attach (max 10 files, 10 MiB each, 25 MiB total)',
    }),
  }),
})

export const notifyTool = Tool.make('notify', {
  description:
    "Send a notification to the owner's Inbox and registered home extensions. No 300-character limit (supports full Markdown up to 20,000 characters and workspace file attachments). Use for untargeted check-ins, scheduled updates, digests, and background alerts.",
  parameters: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(120)).annotate({
      description: 'Short notification title shown in Inbox',
    }),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(20000))).annotate({
      description:
        'Notification body in Markdown (up to 20,000 characters; include text for registered home extensions; do not write <@id> mentions in text)',
    }),
    mention: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        'Messenger user IDs to mention in registered home extensions (pass raw IDs here; do not write <@id> in text — extensions format mentions automatically)',
    }),
    files: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(10))).annotate({
      description:
        'Relative workspace file paths to attach (max 10 files, 10 MiB each, 25 MiB total)',
    }),
  }),
})

const TaskSpec = Schema.Struct({
  task: Schema.String.annotate({ description: 'Task brief' }),
  for: Schema.optional(Schema.String).annotate({
    description: 'Originating message reply token',
  }),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  reasoning: Schema.optional(Reasoning),
})

export const taskToolSpec = Tool.make('task', {
  description:
    'Manage background tasks: spawn one or more tasks (tasks[]), list tasks, tell a task a message (task, text — restarts finished tasks), stop a running task (task, optional reason), or list available models (optional search). Never wait or poll for a task.',
  parameters: Schema.Struct({
    action: Schema.Literals(['spawn', 'list', 'tell', 'stop', 'models']).annotate({
      description: 'Operation to perform',
    }),
    tasks: Schema.optional(Schema.Array(TaskSpec)).annotate({
      description: 'Tasks to spawn (for action="spawn")',
    }),
    task: Schema.optional(Schema.String).annotate({
      description: 'Task id (for tell and stop)',
    }),
    text: Schema.optional(Schema.String).annotate({
      description: 'Message to send to the task (for tell)',
    }),
    reason: Schema.optional(Schema.String).annotate({
      description: 'Stop reason (for stop)',
    }),
    search: Schema.optional(Schema.String).annotate({
      description: 'Filter string for action="models"',
    }),
  }),
})

export const jobTool = Tool.make('job', {
  description:
    'Manage background shell commands in the workspace. start runs command and returns its job id (reports once on exit, or wakes on every stdout line when stream is true; stops after 1 hour or >30 lines/min when streaming). list shows running jobs; stop kills a job by id.',
  parameters: Schema.Struct({
    action: Schema.Literals(['start', 'list', 'stop']).annotate({
      description: 'Operation to perform',
    }),
    command: Schema.optional(Schema.String).annotate({
      description: 'Shell command to run (for start)',
    }),
    description: Schema.optional(Schema.String).annotate({
      description: 'What this job does or watches for (for start)',
    }),
    stream: Schema.optional(Schema.Boolean).annotate({
      description: 'Wake on every stdout line instead of once at exit (for start)',
    }),
    id: Schema.optional(Schema.String).annotate({
      description: 'Job id (for stop)',
    }),
  }),
})

export const scheduleTool = Tool.make('schedule', {
  description:
    'Manage scheduled reminders/messages: add (text with at or cron, optional tz), list, or remove (id).',
  parameters: Schema.Struct({
    action: Schema.Literals(['add', 'list', 'remove']).annotate({
      description: 'Operation to perform',
    }),
    text: Schema.optional(Schema.String).annotate({ description: 'Schedule text (for add)' }),
    at: Schema.optional(Schema.String).annotate({
      description: 'One-shot ISO timestamp (for add)',
    }),
    cron: Schema.optional(Schema.String).annotate({
      description: 'Cron expression (for add)',
    }),
    tz: Schema.optional(Schema.String).annotate({
      description: 'Optional IANA timezone (for add)',
    }),
    id: Schema.optional(Schema.String).annotate({ description: 'Schedule id (for remove)' }),
  }),
})

export const watchTool = Tool.make('watch', {
  description:
    'Manage passive watches checked during check-ins: add (text, optional until), list, or remove (id).',
  parameters: Schema.Struct({
    action: Schema.Literals(['add', 'list', 'remove']).annotate({
      description: 'Operation to perform',
    }),
    text: Schema.optional(Schema.String).annotate({
      description: 'What to watch for (for add)',
    }),
    until: Schema.optional(Schema.String).annotate({
      description: 'Optional ISO expiry timestamp (for add)',
    }),
    id: Schema.optional(Schema.String).annotate({ description: 'Watch id (for remove)' }),
  }),
})

export const pinTool = Tool.make('pin', {
  description:
    'Pin, list or remove temporary owner instructions. Pins appear in <pinned> on every turn until removed or until their expiry passes. Only add or remove pins when the owner asks.',
  parameters: Schema.Struct({
    action: Schema.Literals(['add', 'list', 'remove']),
    text: Schema.optional(Schema.String).annotate({
      description: 'Instruction to pin for add, such as interruption preferences',
    }),
    until: Schema.optional(Schema.String).annotate({
      description: 'Optional ISO timestamp with offset. Omit for no expiry.',
    }),
    ids: Schema.optional(Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)))).annotate(
      {
        description: 'Pin IDs to remove',
      },
    ),
  }),
})

export const settingsTool = Tool.make('settings', {
  description:
    'Show or update bot settings, recurring check-ins, and recent usage status. Actions: show, set_timezone (timezone), set_auto_respond (enabled), checkin_show, checkin_set (every, days, hours, discord_inbox), checkin_off, status (since_hours). Only mutate when requested from a DM, web chat, or the bot home channel.',
  parameters: Schema.Struct({
    action: Schema.Literals([
      'show',
      'set_timezone',
      'set_auto_respond',
      'checkin_show',
      'checkin_set',
      'checkin_off',
      'status',
    ]).annotate({ description: 'What to do' }),
    timezone: Schema.optional(Schema.String).annotate({
      description: 'IANA timezone such as Asia/Tokyo or UTC (for set_timezone)',
    }),
    enabled: Schema.optional(Schema.Boolean).annotate({
      description: 'Whether Auto-respond is enabled (for set_auto_respond)',
    }),
    every: Schema.optional(
      Schema.Union([Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(300))]),
    ).annotate({
      description: 'Check-in interval such as 30m, 1h, or seconds >= 300 (for checkin_set)',
    }),
    days: Schema.optional(Schema.String).annotate({
      description: 'Comma-separated days (mon,tue,...), daily, or weekdays (for checkin_set)',
    }),
    hours: Schema.optional(Schema.String).annotate({
      description: 'Active local hours as HH-HH, such as 09-22 (for checkin_set)',
    }),
    discord_inbox: Schema.optional(Schema.Boolean).annotate({
      description: 'Include passive extension inbox (for checkin_set)',
    }),
    since_hours: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8760 })),
    ).annotate({
      description: 'Lookback window in hours for status (default 24, max 8760)',
    }),
  }),
})

export const chatSecretTool = Tool.make('secret', {
  description:
    'Manage secrets without exposing values in chat. list returns stored secret names. request asks the user for a secret (posts an inline form in web chat or returns a 60-minute link elsewhere). share creates a one-time link for a stored secret and returns a [share:<handle>] placeholder to include in send; delegate file sharing to a task.',
  parameters: Schema.Struct({
    action: Schema.Literals(['list', 'request', 'share']).annotate({
      description: 'Operation to perform',
    }),
    name: Schema.optional(Schema.String).annotate({
      description: 'Secret name (required for request and share)',
    }),
    label: Schema.optional(Schema.String).annotate({
      description: 'Human-readable label shown on the form or share page',
    }),
    ttl_minutes: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
    ).annotate({
      description: 'Minutes until a share link expires (default 5, max 1440)',
    }),
  }),
})

export const taskSecretTool = Tool.make('secret', {
  description:
    'Manage secrets without values entering conversation. list returns stored names. read writes a stored secret to a short-lived 0600 temp file and returns its path (ttl_minutes default 15, max 60; never echo/cat it). request returns a one-time link for the user to submit a secret. share creates a one-time link for a stored secret (name) or text file (path, deleted once shared) and returns a [share:<handle>] placeholder.',
  parameters: Schema.Struct({
    action: Schema.Literals(['list', 'read', 'request', 'share']).annotate({
      description: 'Operation to perform',
    }),
    name: Schema.optional(Schema.String).annotate({
      description: 'Secret name (for read, request, or sharing a stored secret)',
    }),
    path: Schema.optional(Schema.String).annotate({
      description: 'Text file path to share instead of name (<= 64 KiB; deleted once shared)',
    }),
    label: Schema.optional(Schema.String).annotate({
      description: 'Human-readable label shown on the form or share page',
    }),
    ttl_minutes: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
    ).annotate({
      description: 'Minutes until expiry (read: default 15, max 60; share: default 5, max 1440)',
    }),
  }),
})

export const extSearchTool = Tool.make('ext_search', {
  description:
    'Search tools exposed by connected extensions. Returns up to 10 matching tools per page with extension id, tool name, description, and JSON input schema (use offset for pagination); call tools with ext_execute.',
  parameters: Schema.Struct({
    extension: Schema.optional(Schema.String).annotate({
      description: 'Extension id; omit to search all connected extensions',
    }),
    query: Schema.optional(Schema.String).annotate({
      description: 'Keywords matched against extension, tool name, and description',
    }),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'Zero-based match offset for pagination (default 0)',
    }),
  }),
})

export const extExecuteTool = Tool.make('ext_execute', {
  description:
    'Execute a tool exposed by a connected extension. Use ext_search first to discover extension id, tool name, and arguments.',
  parameters: Schema.Struct({
    extension: Schema.String.annotate({ description: 'Extension id' }),
    tool: Schema.String.annotate({ description: 'Exact tool name from ext_search' }),
    arguments: Schema.optional(Schema.JsonObject).annotate({
      description: 'Tool input arguments as a JSON object',
    }),
    timeout: Schema.optional(
      Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(86400)),
    ).annotate({
      description: 'Timeout in seconds (default 300, max 86400)',
    }),
  }),
})

export const readTool = Tool.make('read', {
  description:
    'Read a text or image file. Text output is truncated to 2000 lines or 50KB (whichever is hit first). Use offset/limit for large text files. When you need the full file, continue with offset until complete.',
  parameters: Schema.Struct({
    path: Schema.String.annotate({
      description: 'Path to the file to read (relative or absolute)',
    }),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
      description: 'Line number to start reading from (1-indexed)',
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'Maximum number of lines to read',
    }),
  }),
})

export const writeTool = Tool.make('write', {
  description:
    "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
  parameters: Schema.Struct({
    path: Schema.String.annotate({
      description: 'Path to the file to write (relative or absolute)',
    }),
    content: Schema.String.annotate({ description: 'Content to write to the file' }),
  }),
})

export const editTool = Tool.make('edit', {
  description:
    'Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.',
  parameters: Schema.Struct({
    path: Schema.String.annotate({
      description: 'Path to the file to edit (relative or absolute)',
    }),
    edits: Schema.Array(
      Schema.Struct({
        oldText: Schema.String.annotate({
          description:
            'Exact text for one targeted replacement. Must be unique in the original file and non-overlapping.',
        }),
        newText: Schema.String.annotate({
          description: 'Replacement text for this targeted edit.',
        }),
      }),
    ).annotate({
      description:
        'One or more targeted replacements matched against the original file, not incrementally.',
    }),
  }),
})

export const bashTool = Tool.make('bash', {
  description:
    'Execute a bash command in the workspace directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). Optionally provide a timeout in seconds.',
  parameters: Schema.Struct({
    command: Schema.String.annotate({ description: 'Shell command to execute' }),
    timeout: Schema.optional(Schema.Finite).annotate({
      description: 'Timeout in seconds (optional, no default timeout)',
    }),
  }),
})

export const messengerTool = Tool.make('messenger', {
  description:
    'Read-only messenger lookups. message: read one message by link or by to + message id. history: read earlier messages of a conversation (to, optional before/limit 1-50). search: search messages (query, plus to or messenger, optional limit). participants: list users and ids (to, or messenger + query). channels: list visible servers/channels/threads (optional messenger, server, query). Set channel: true to target the parent channel of a d-token thread.',
  parameters: Schema.Struct({
    action: Schema.Literals(['message', 'history', 'search', 'participants', 'channels']).annotate({
      description: 'Lookup operation',
    }),
    link: Schema.optional(Schema.String).annotate({ description: 'Message URL (for message)' }),
    to: Schema.optional(Schema.String).annotate({
      description: 'Conversation destination d-token or messenger URL',
    }),
    message: Schema.optional(Schema.String).annotate({
      description: 'Message id (for action="message" with to)',
    }),
    channel: Schema.optional(Schema.Boolean).annotate({
      description: 'Use the parent channel instead of the thread (d-token to only)',
    }),
    before: Schema.optional(Schema.String).annotate({
      description: 'Message id to page before (for history)',
    }),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
    ).annotate({
      description: 'Result limit 1-50 (default 20)',
    }),
    query: Schema.optional(Schema.String).annotate({
      description: 'Search text or name fragment',
    }),
    messenger: Schema.optional(Schema.String).annotate({
      description: 'Messenger name for messenger-wide lookups',
    }),
    server: Schema.optional(Schema.String).annotate({
      description: 'Server name fragment or exact server id (for channels)',
    }),
  }),
})

export const mcpSearchTool = Tool.make('mcp_search', {
  description:
    'Search tools, resources, or prompts exposed by connected MCP servers (default kind="tools"). Returns up to 10 matches per page with server, name/uri, description, and schema; invoke with mcp_execute.',
  parameters: Schema.Struct({
    server: Schema.optional(Schema.String).annotate({
      description: 'MCP server id; omit to search all connected servers',
    }),
    query: Schema.optional(Schema.String).annotate({
      description: 'Keywords to filter matches',
    }),
    kind: Schema.optional(Schema.Literals(['tools', 'resources', 'prompts'])).annotate({
      description: 'What to list/search (default "tools")',
    }),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'Zero-based match offset for pagination (default 0)',
    }),
  }),
})

export const mcpExecuteTool = Tool.make('mcp_execute', {
  description:
    'Execute an MCP tool, read an MCP resource, or fetch an MCP prompt on a connected server. Use mcp_search first to discover server id, name/uri, and arguments.',
  parameters: Schema.Struct({
    server: Schema.String.annotate({ description: 'MCP server id' }),
    kind: Schema.optional(Schema.Literals(['tool', 'resource', 'prompt'])).annotate({
      description: 'Operation kind (default "tool", or "resource" when uri is given)',
    }),
    name: Schema.optional(Schema.String).annotate({
      description: 'Exact MCP tool or prompt name',
    }),
    uri: Schema.optional(Schema.String).annotate({
      description: 'MCP resource URI (for kind="resource")',
    }),
    arguments: Schema.optional(Schema.JsonObject).annotate({
      description: 'Tool or prompt input arguments as a JSON object',
    }),
  }),
})

export const manageSkillsTool = Tool.make('manage_skills', {
  description:
    "Manage this bot's skills: list or read them, save a workspace folder containing SKILL.md as a managed skill, adopt a detected skill, remove one, set where it may be used, or preview/import skills from GitHub. Mutations (save, adopt, remove, set_mode, github_import) should only be performed when requested from a DM, web chat, or the bot's home channel.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      'list',
      'read',
      'save',
      'adopt',
      'remove',
      'set_mode',
      'github_preview',
      'github_import',
    ]).annotate({ description: 'What to do' }),
    name: Schema.optional(Schema.String).annotate({
      description: 'Skill name (for read, adopt, remove and set_mode)',
    }),
    path: Schema.optional(Schema.String).annotate({
      description: 'Workspace folder path containing SKILL.md (for save)',
    }),
    mode: Schema.optional(SkillMode).annotate({
      description: 'Where the skill may be used (for set_mode)',
    }),
    url: Schema.optional(Schema.String).annotate({
      description: 'GitHub repo, tree or blob URL (for github_preview and github_import)',
    }),
    subpath: Schema.optional(Schema.String).annotate({
      description: 'Optional subdirectory for a GitHub import',
    }),
    skills: Schema.optional(Schema.Array(Schema.String)).annotate({
      description: 'Skill names to import with github_import; omit to import all found',
    }),
  }),
})

export const extensionTool = Tool.make('extension', {
  description:
    'Administer extensions and call registered extension functions. Use functions to discover, call with id/name/arguments, reload after UI updates, and clone with id/target to customize a built-in extension. Load extension-dev to develop.',
  parameters: Schema.Struct({
    action: Schema.Literals([
      'list',
      'register',
      'start',
      'stop',
      'restart',
      'logs',
      'grant_secret',
      'revoke_secret',
      'set_http',
      'rotate_token',
      'remove',
      'clone',
      'functions',
      'call',
      'reload',
    ]),
    id: Schema.optional(Schema.String),
    target: Schema.optional(Schema.String).annotate({
      description: 'Target ID when cloning a built-in extension',
    }),
    name: Schema.optional(Schema.String),
    kind: Schema.optional(ExtensionKind),
    command: Schema.optional(Schema.String).annotate({ description: 'Local executable' }),
    args: Schema.optional(Schema.Array(Schema.String)),
    cwd: Schema.optional(Schema.String).annotate({ description: 'Local working directory' }),
    auto_restart: Schema.optional(Schema.Boolean),
    http_enabled: Schema.optional(Schema.Boolean),
    allowed_secrets: Schema.optional(Schema.Array(Schema.String)),
    secret: Schema.optional(Schema.String),
    lines: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
    arguments: Schema.optional(Schema.JsonObject),
    timeout: Schema.optional(Schema.Finite).annotate({
      description: 'Function timeout in seconds',
    }),
  }),
})

export const chatTools: readonly AnyTool[] = [
  zoomTool,
  dateTool,
  sendTool,
  notifyTool,
  taskToolSpec,
  jobTool,
  scheduleTool,
  watchTool,
  chatSecretTool,
  pinTool,
  settingsTool,
  extSearchTool,
  extExecuteTool,
]

export const taskTools: readonly AnyTool[] = [
  zoomTool,
  dateTool,
  readTool,
  writeTool,
  editTool,
  bashTool,
  taskSecretTool,
  messengerTool,
  mcpSearchTool,
  mcpExecuteTool,
  manageSkillsTool,
  extensionTool,
  extSearchTool,
  extExecuteTool,
]

const compileDecoders = (tools: readonly AnyTool[]) =>
  new Map(tools.map(t => [t.name, Schema.decodeUnknownEffect(t.parametersSchema)] as const))

export const toolDecoders = {
  chat: compileDecoders([...chatTools, skillTool]),
  task: compileDecoders(taskTools),
} as const
