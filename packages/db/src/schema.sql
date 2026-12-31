CREATE TABLE IF NOT EXISTS web_password (id INTEGER PRIMARY KEY CHECK (id = 1), hash TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS web_sessions (hash BLOB PRIMARY KEY, expires INTEGER NOT NULL, renewed INTEGER NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS watches (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, to_dest INTEGER, reply TEXT, until INTEGER) STRICT;

CREATE TABLE IF NOT EXISTS checkin (id INTEGER PRIMARY KEY CHECK (id = 1), every INTEGER NOT NULL, days TEXT NOT NULL, start_hour INTEGER NOT NULL, end_hour INTEGER NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS inbox_pending (
    messenger TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    location TEXT NOT NULL,
    url TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author TEXT NOT NULL,
    date TEXT NOT NULL,
    text TEXT NOT NULL,
    attachments TEXT NOT NULL,
    server TEXT NOT NULL DEFAULT '',
    seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
    created_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE (messenger, channel_id, message_id)
) STRICT;

CREATE TABLE IF NOT EXISTS inbox_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    messenger TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    location TEXT NOT NULL,
    url TEXT NOT NULL,
    message_count INTEGER NOT NULL,
    first_date TEXT NOT NULL,
    last_date TEXT NOT NULL,
    summary TEXT NOT NULL,
    messages TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    guild_id TEXT NOT NULL DEFAULT '',
    server TEXT NOT NULL DEFAULT '',
    woke INTEGER NOT NULL DEFAULT 0 CHECK (woke IN (0, 1)),
    heard INTEGER NOT NULL DEFAULT 1 CHECK (heard IN (0, 1)),
    told_id INTEGER,
    read_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY CHECK (id = 1), timezone TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS web_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, bot INTEGER NOT NULL CHECK (bot IN (0, 1)), text TEXT NOT NULL, created_at INTEGER NOT NULL, thread_id INTEGER REFERENCES web_messages(id) ON DELETE CASCADE, home INTEGER NOT NULL DEFAULT 0 CHECK (home IN (0, 1)), read_at INTEGER, seen_at INTEGER, quote_id INTEGER REFERENCES web_messages(id) ON DELETE SET NULL, title TEXT) STRICT;

CREATE TABLE IF NOT EXISTS web_images (
  message_id INTEGER PRIMARY KEY REFERENCES web_messages(id) ON DELETE CASCADE,
  names TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS web_attachments (
  message_id INTEGER PRIMARY KEY REFERENCES web_messages(id) ON DELETE CASCADE,
  files TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS web_surfaces (
    message_id INTEGER PRIMARY KEY REFERENCES web_messages(id) ON DELETE CASCADE,
    descriptor TEXT NOT NULL,
    content TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS schedules (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, at TEXT, cron TEXT, timezone TEXT NOT NULL, to_dest INTEGER, reply TEXT, next_due INTEGER NOT NULL, CHECK ((at IS NULL) != (cron IS NULL))) STRICT;

CREATE TABLE IF NOT EXISTS memory_messages (i INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('user','assistant','tool','echo','work')), text TEXT NOT NULL, size INTEGER NOT NULL, date TEXT NOT NULL, more INTEGER NOT NULL CHECK (more IN (0,1)), meta TEXT) STRICT;

CREATE TABLE IF NOT EXISTS memory_nodes (l INTEGER NOT NULL, i INTEGER NOT NULL, text TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (l, i)) STRICT;

CREATE TABLE IF NOT EXISTS memory_views (name TEXT PRIMARY KEY CHECK (name IN ('chat','seen')), batch INTEGER NOT NULL CHECK (batch IN (0,1))) STRICT;

CREATE TABLE IF NOT EXISTS memory_view_parts (view TEXT NOT NULL CHECK (view IN ('chat','seen')), start INTEGER NOT NULL, l INTEGER NOT NULL, i INTEGER NOT NULL, PRIMARY KEY (view, start)) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    usage_tokens INTEGER,
    usage_boundary INTEGER
) STRICT;

-- How each task's latest run went. `ended` is null while it runs.
CREATE TABLE IF NOT EXISTS task_log (id TEXT PRIMARY KEY, status TEXT NOT NULL, tokens INTEGER NOT NULL, started INTEGER NOT NULL, ended INTEGER) STRICT;

-- Background commands, for the owner to see. `machine` is '' for the server, `ended` is null while it runs, and
-- `output` is the end of what it said.
CREATE TABLE IF NOT EXISTS job_log (id TEXT PRIMARY KEY, title TEXT NOT NULL, command TEXT NOT NULL, machine TEXT NOT NULL, status TEXT NOT NULL, output TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER) STRICT;

CREATE TABLE IF NOT EXISTS task_titles (id TEXT PRIMARY KEY, title TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS task_runs (id TEXT PRIMARY KEY, reply TEXT) STRICT;

CREATE TABLE IF NOT EXISTS task_views (id TEXT PRIMARY KEY, view TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS task_texts (id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, text TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS task_machines (id TEXT PRIMARY KEY, machine TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS task_choices (id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, reasoning TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS messages (
    session_id TEXT NOT NULL REFERENCES sessions (id),
    position INTEGER NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('summary', 'user', 'assistant', 'tool_call', 'tool_result')),
    content TEXT NOT NULL,
    tool_call_id TEXT,
    tool_name TEXT,
    details TEXT,
    PRIMARY KEY (session_id, position),
    CHECK ((role IN ('tool_call', 'tool_result')) = (tool_call_id IS NOT NULL AND tool_name IS NOT NULL)),
    CHECK ((role = 'summary') = (details IS NOT NULL))
) STRICT;

CREATE INDEX IF NOT EXISTS messages_summary_idx ON messages (session_id, position) WHERE role='summary';

CREATE TABLE IF NOT EXISTS message_images (session_id TEXT NOT NULL, position INTEGER NOT NULL, idx INTEGER NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (session_id, position, idx), FOREIGN KEY (session_id, position) REFERENCES messages (session_id, position)) STRICT;

CREATE TABLE IF NOT EXISTS skills (name TEXT PRIMARY KEY, description TEXT NOT NULL, hash TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS skill_files (skill TEXT NOT NULL REFERENCES skills (name) ON DELETE CASCADE, path TEXT NOT NULL, mode INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY (skill, path)) STRICT;

CREATE TABLE IF NOT EXISTS destinations (id INTEGER PRIMARY KEY, messenger TEXT NOT NULL, channel TEXT NOT NULL, thread TEXT NOT NULL, dm INTEGER NOT NULL CHECK (dm IN (0,1)), UNIQUE (messenger, channel, thread)) STRICT;

CREATE TABLE IF NOT EXISTS instructions (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('chat', 'task', 'utility', 'compaction')),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    cached_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS usage_events_ts_idx ON usage_events (ts);

-- Whether the owner shares usage data. There is no row until they were asked.
CREATE TABLE IF NOT EXISTS telemetry (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    install_id TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    sent_day TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE IF NOT EXISTS model_failures (ts INTEGER NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS webhooks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token TEXT NOT NULL,
    token_hash BLOB NOT NULL UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    last_triggered_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS secrets (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS secret_requests (
    token_hash BLOB PRIMARY KEY,
    name TEXT NOT NULL,
    label TEXT,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS secret_shares (
    token_hash BLOB PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL,
    name TEXT NOT NULL,
    label TEXT,
    value TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    sent_to TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE IF NOT EXISTS secret_asks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL,
    url TEXT NOT NULL,
    fields TEXT NOT NULL,
    for_token TEXT,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    hash TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('you', 'agent')),
    created_at INTEGER NOT NULL,
    copy_key TEXT NOT NULL,
    copied_at INTEGER,
    deleted_at INTEGER,
    read_at INTEGER,
    about TEXT NOT NULL DEFAULT '',
    facts TEXT NOT NULL DEFAULT '[]',
    original TEXT NOT NULL DEFAULT '',
    is_named INTEGER NOT NULL DEFAULT 0 CHECK (is_named IN (0, 1)),
    text TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX IF NOT EXISTS files_created_idx ON files (created_at DESC);

CREATE TABLE IF NOT EXISTS file_uses (
    file TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'task')),
    ref TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (file, kind, ref)
) STRICT;

CREATE TABLE IF NOT EXISTS file_links (
    id TEXT PRIMARY KEY,
    file TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS machines (
    name TEXT PRIMARY KEY,
    token_hash BLOB NOT NULL UNIQUE,
    system TEXT NOT NULL,
    home TEXT NOT NULL,
    version TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bridge_browsers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bridge_codes (code_hash BLOB PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS bridge_accounts (
    id TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    me TEXT NOT NULL,
    config TEXT NOT NULL,
    last_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS machine_asks (
    id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    for_token TEXT,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS machine_codes (
    code_hash BLOB PRIMARY KEY,
    ask TEXT REFERENCES machine_asks (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    for_token TEXT,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pending_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    name TEXT NOT NULL,
    for_token TEXT,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    api TEXT NOT NULL CHECK (api IN ('openai-responses', 'openai-completions', 'opencode-go', 'decision')),
    base_url TEXT NOT NULL,
    api_key TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS models (
    provider TEXT NOT NULL REFERENCES providers (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    context_window INTEGER,
    context_limit INTEGER CHECK (context_limit > 0),
    name TEXT,
    PRIMARY KEY (provider, id)
) STRICT;

CREATE TABLE IF NOT EXISTS browser_profiles (
    name TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    generation INTEGER NOT NULL DEFAULT 0,
    environment TEXT NOT NULL DEFAULT 'local',
    browser_profile TEXT REFERENCES browser_profiles (name) ON DELETE SET NULL
) STRICT;

INSERT OR IGNORE INTO bots (id, name, enabled, created_at) VALUES ('default', 'Blob-1', 1, 0);

CREATE TABLE IF NOT EXISTS bot_models (
    bot_id TEXT PRIMARY KEY REFERENCES bots (id) ON DELETE CASCADE,
    default_provider TEXT,
    default_model TEXT,
    reasoning TEXT NOT NULL DEFAULT 'medium' CHECK (reasoning IN ('off','low','medium','high','xhigh','max')),
    compaction_provider TEXT,
    compaction_model TEXT,
    compaction_reasoning TEXT CHECK (compaction_reasoning IN ('off','low','medium','high','xhigh','max')),
    utility_provider TEXT,
    utility_model TEXT,
    utility_reasoning TEXT CHECK (utility_reasoning IN ('off','low','medium','high','xhigh','max')),
    decision_provider TEXT,
    decision_model TEXT,
    FOREIGN KEY (default_provider, default_model) REFERENCES models (provider, id) ON DELETE SET NULL,
    FOREIGN KEY (compaction_provider, compaction_model) REFERENCES models (provider, id) ON DELETE SET NULL,
    FOREIGN KEY (utility_provider, utility_model) REFERENCES models (provider, id) ON DELETE SET NULL,
    FOREIGN KEY (decision_provider, decision_model) REFERENCES models (provider, id) ON DELETE SET NULL
) STRICT;

-- Skills whose whole text is in the instructions, for whoever may use them.
CREATE TABLE IF NOT EXISTS always_skills (name TEXT PRIMARY KEY) STRICT;

CREATE TABLE IF NOT EXISTS bot_skill_modes (
    bot_id TEXT NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('chat','task','off')),
    PRIMARY KEY (bot_id, name)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    transport TEXT NOT NULL CHECK (transport IN ('stdio','http')),
    command TEXT,
    args TEXT NOT NULL DEFAULT '[]',
    env TEXT NOT NULL DEFAULT '{}',
    url TEXT,
    headers TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    codemode INTEGER CHECK (codemode IN (0,1)),
    CHECK ((transport = 'stdio') = (command IS NOT NULL)),
    CHECK ((transport = 'http') = (url IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS mcp_tokens (
    server TEXT PRIMARY KEY REFERENCES mcp_servers (id) ON DELETE CASCADE,
    credentials TEXT,
    registration TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS mcp_oauth_states (
    csrf TEXT PRIMARY KEY,
    server TEXT NOT NULL REFERENCES mcp_servers (id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    created INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS app_key (id INTEGER PRIMARY KEY CHECK (id = 1), salt BLOB NOT NULL, canary BLOB NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS messenger_tokens (messenger TEXT PRIMARY KEY, token TEXT NOT NULL) STRICT;

CREATE TABLE IF NOT EXISTS model_images (provider TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY (provider, model), FOREIGN KEY (provider, model) REFERENCES models (provider, id) ON DELETE CASCADE) STRICT;

CREATE TABLE IF NOT EXISTS backup_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    endpoint TEXT NOT NULL,
    region TEXT NOT NULL,
    bucket TEXT NOT NULL,
    prefix TEXT NOT NULL DEFAULT '',
    access_key_id TEXT NOT NULL,
    secret_access_key TEXT NOT NULL,
    path_style INTEGER NOT NULL DEFAULT 0 CHECK (path_style IN (0, 1)),
    every INTEGER NOT NULL DEFAULT 86400 CHECK (every >= 3600),
    keep INTEGER NOT NULL DEFAULT 14 CHECK (keep >= 0),
    last_backup_at INTEGER,
    last_backup_key TEXT,
    last_backup_size INTEGER,
    last_error TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    default_provider TEXT,
    default_model TEXT,
    reasoning TEXT NOT NULL DEFAULT 'medium' CHECK (reasoning IN ('off', 'low', 'medium', 'high', 'xhigh', 'max')),
    compaction_provider TEXT,
    compaction_model TEXT,
    compaction_reasoning TEXT CHECK (compaction_reasoning IN ('off', 'low', 'medium', 'high', 'xhigh', 'max')),
    auto_respond INTEGER NOT NULL DEFAULT 1 CHECK (auto_respond IN (0, 1)),
    attention TEXT NOT NULL DEFAULT '',
    code_mode INTEGER NOT NULL DEFAULT 0 CHECK (code_mode IN (0, 1)),
    FOREIGN KEY (default_provider, default_model) REFERENCES models (provider, id) ON DELETE SET NULL,
    FOREIGN KEY (compaction_provider, compaction_model) REFERENCES models (provider, id) ON DELETE SET NULL
) STRICT;

INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS extensions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('local', 'remote', 'thread')),
    origin TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('builtin', 'agent')),
    builtin_hash TEXT,
    command TEXT,
    args TEXT NOT NULL DEFAULT '[]',
    cwd TEXT,
    token_hash BLOB UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    auto_restart INTEGER NOT NULL DEFAULT 1 CHECK (auto_restart IN (0, 1)),
    http_enabled INTEGER NOT NULL DEFAULT 0 CHECK (http_enabled IN (0, 1)),
    allowed_secrets TEXT NOT NULL DEFAULT '[]',
    last_seen INTEGER,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS extension_kv (
    extension_id TEXT NOT NULL REFERENCES extensions (id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (extension_id, key)
) STRICT;

CREATE TABLE IF NOT EXISTS model_enabled (
                 provider TEXT NOT NULL,
                 model TEXT NOT NULL,
                 PRIMARY KEY (provider, model),
                 FOREIGN KEY (provider, model) REFERENCES models (provider, id) ON DELETE CASCADE
             ) STRICT;

CREATE TABLE IF NOT EXISTS pinned (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    until INTEGER
) STRICT;

-- The servers and workspaces that the owner folded in Catch Up.
CREATE TABLE IF NOT EXISTS catchup_folds (
    id TEXT PRIMARY KEY
) STRICT;

CREATE TABLE IF NOT EXISTS messenger_cursors (
    destination INTEGER PRIMARY KEY REFERENCES destinations(id) ON DELETE CASCADE,
    message TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS web_reads (
    thread_id INTEGER PRIMARY KEY,
    last_read_id INTEGER NOT NULL,
    dismissed_id INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS push_vapid (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS push_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    inactive_timeout_seconds INTEGER NOT NULL DEFAULT 60
) STRICT;

INSERT OR IGNORE INTO push_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS slack_workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('socket', 'webhook')),
    bot_id TEXT NOT NULL,
    bot_user TEXT NOT NULL,
    config TEXT NOT NULL,
    bot_token TEXT NOT NULL,
    user_token TEXT,
    secret TEXT NOT NULL,
    last_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS chatgpt (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    host_id TEXT NOT NULL,
    issuer TEXT NOT NULL DEFAULT '',
    pending TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS chatgpt_accounts (
    provider TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT NOT NULL,
    access_token TEXT,
    refresh_token TEXT,
    expires_at INTEGER NOT NULL DEFAULT 0,
    renewing_at INTEGER NOT NULL DEFAULT 0
) STRICT;
