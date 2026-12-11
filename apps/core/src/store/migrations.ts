export interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

const coreSchema = `
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  environment TEXT NOT NULL DEFAULT 'local'
) STRICT;
INSERT OR IGNORE INTO agents (id, name, enabled, created_at) VALUES ('default', 'Blob-1', 1, 0);

CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  api TEXT NOT NULL CHECK (api IN ('openai-responses', 'openai-completions', 'opencode-go', 'decision')),
  base_url TEXT NOT NULL,
  api_key TEXT
) STRICT;

CREATE TABLE models (
  provider TEXT NOT NULL REFERENCES providers (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  context_window INTEGER,
  context_limit INTEGER CHECK (context_limit > 0),
  PRIMARY KEY (provider, id)
) STRICT;

CREATE TABLE model_images (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY (provider, model),
  FOREIGN KEY (provider, model) REFERENCES models (provider, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE model_reasoning (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('off', 'low', 'medium', 'high', 'xhigh', 'max')),
  value TEXT,
  PRIMARY KEY (provider, model, level),
  FOREIGN KEY (provider, model) REFERENCES models (provider, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE model_enabled (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  PRIMARY KEY (provider, model),
  FOREIGN KEY (provider, model) REFERENCES models (provider, id) ON DELETE CASCADE
) STRICT;

CREATE TABLE agent_models (
  agent_id TEXT PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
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

CREATE TABLE memory_messages (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  i INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user','assistant','tool','echo','work')),
  text TEXT NOT NULL,
  size INTEGER NOT NULL,
  date TEXT NOT NULL,
  more INTEGER NOT NULL CHECK (more IN (0,1)),
  meta TEXT,
  PRIMARY KEY (agent_id, i)
) STRICT;

CREATE TABLE memory_nodes (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  l INTEGER NOT NULL,
  i INTEGER NOT NULL,
  text TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (agent_id, l, i)
) STRICT;

CREATE TABLE memory_views (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN ('chat','seen')),
  batch INTEGER NOT NULL CHECK (batch IN (0,1)),
  PRIMARY KEY (agent_id, name)
) STRICT;

CREATE TABLE memory_view_parts (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  view TEXT NOT NULL CHECK (view IN ('chat','seen')),
  start INTEGER NOT NULL,
  l INTEGER NOT NULL,
  i INTEGER NOT NULL,
  PRIMARY KEY (agent_id, view, start)
) STRICT, WITHOUT ROWID;

CREATE TABLE sessions (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  usage_tokens INTEGER,
  usage_boundary INTEGER,
  PRIMARY KEY (agent_id, id)
) STRICT;

CREATE TABLE messages (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('summary', 'user', 'assistant', 'tool_call', 'tool_result')),
  content TEXT NOT NULL,
  tool_call_id TEXT,
  tool_name TEXT,
  details TEXT,
  PRIMARY KEY (agent_id, session_id, position),
  FOREIGN KEY (agent_id, session_id) REFERENCES sessions (agent_id, id) ON DELETE CASCADE,
  CHECK ((role IN ('tool_call', 'tool_result')) = (tool_call_id IS NOT NULL AND tool_name IS NOT NULL)),
  CHECK ((role = 'summary') = (details IS NOT NULL))
) STRICT;

CREATE TABLE message_images (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (agent_id, session_id, position, idx),
  FOREIGN KEY (agent_id, session_id, position) REFERENCES messages (agent_id, session_id, position) ON DELETE CASCADE
) STRICT;

CREATE TABLE task_choices (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  PRIMARY KEY (agent_id, id)
) STRICT;

CREATE TABLE destinations (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER NOT NULL,
  messenger TEXT NOT NULL,
  channel TEXT NOT NULL,
  thread TEXT NOT NULL,
  dm INTEGER NOT NULL CHECK (dm IN (0,1)),
  PRIMARY KEY (agent_id, id),
  UNIQUE (agent_id, messenger, channel, thread)
) STRICT;

CREATE TABLE homes (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  messenger TEXT NOT NULL,
  target TEXT NOT NULL,
  PRIMARY KEY (agent_id, messenger)
) STRICT;
INSERT OR IGNORE INTO homes (agent_id, messenger, target) VALUES ('default', 'web', 'dm:owner');

CREATE TABLE schedules (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  at TEXT,
  cron TEXT,
  timezone TEXT NOT NULL,
  to_dest INTEGER,
  reply TEXT,
  next_due INTEGER NOT NULL,
  CHECK ((at IS NULL) != (cron IS NULL))
) STRICT;
CREATE INDEX schedules_agent_idx ON schedules (agent_id, id);

CREATE TABLE watches (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  to_dest INTEGER,
  reply TEXT,
  until INTEGER
) STRICT;
CREATE INDEX watches_agent_idx ON watches (agent_id, id);

CREATE TABLE checkin (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER NOT NULL CHECK (id = 1),
  every INTEGER NOT NULL,
  days TEXT NOT NULL,
  start_hour INTEGER NOT NULL,
  end_hour INTEGER NOT NULL,
  discord_inbox INTEGER NOT NULL DEFAULT 1 CHECK (discord_inbox IN (0, 1)),
  PRIMARY KEY (agent_id, id)
) STRICT;

CREATE TABLE clock (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER NOT NULL CHECK (id = 1),
  timezone TEXT NOT NULL,
  PRIMARY KEY (agent_id, id)
) STRICT;

CREATE TABLE pending_events (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  name TEXT NOT NULL,
  for_token TEXT,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX pending_events_agent_idx ON pending_events (agent_id, id);

CREATE TABLE skills (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (agent_id, name)
) STRICT;

CREATE TABLE skill_files (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  skill TEXT NOT NULL,
  path TEXT NOT NULL,
  mode INTEGER NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY (agent_id, skill, path),
  FOREIGN KEY (agent_id, skill) REFERENCES skills (agent_id, name) ON DELETE CASCADE
) STRICT;

CREATE TABLE agent_skill_modes (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('chat','task','off')),
  PRIMARY KEY (agent_id, name)
) STRICT, WITHOUT ROWID;

CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  transport TEXT NOT NULL CHECK (transport IN ('stdio','http')),
  command TEXT,
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  url TEXT,
  headers TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  CHECK ((transport = 'stdio') = (command IS NOT NULL)),
  CHECK ((transport = 'http') = (url IS NOT NULL))
) STRICT;

CREATE TABLE mcp_tokens (
  server TEXT PRIMARY KEY REFERENCES mcp_servers (id) ON DELETE CASCADE,
  credentials TEXT,
  registration TEXT
) STRICT;

CREATE TABLE mcp_oauth_states (
  csrf TEXT PRIMARY KEY,
  server TEXT NOT NULL REFERENCES mcp_servers (id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  created INTEGER NOT NULL
) STRICT;

CREATE TABLE agent_mcp_disabled (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  server_id TEXT NOT NULL REFERENCES mcp_servers (id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, server_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE secrets (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, name)
) STRICT;

CREATE TABLE secret_requests (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  token_hash BLOB NOT NULL,
  name TEXT NOT NULL,
  plugin TEXT,
  label TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, token_hash)
) STRICT;
CREATE INDEX secret_requests_token_hash_idx ON secret_requests (token_hash);

CREATE TABLE secret_shares (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  token_hash BLOB NOT NULL,
  id TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL,
  name TEXT NOT NULL,
  label TEXT,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, token_hash)
) STRICT;
CREATE INDEX secret_shares_token_hash_idx ON secret_shares (token_hash);

CREATE TABLE app_key (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt BLOB NOT NULL,
  canary BLOB NOT NULL
) STRICT;

CREATE TABLE secret_scrub (
  id INTEGER PRIMARY KEY CHECK (id = 1)
) STRICT;

CREATE TABLE web_password (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  hash TEXT NOT NULL
) STRICT;

CREATE TABLE web_sessions (
  hash BLOB PRIMARY KEY,
  expires INTEGER NOT NULL,
  renewed INTEGER NOT NULL
) STRICT;

CREATE TABLE web_messages (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot INTEGER NOT NULL CHECK (bot IN (0, 1)),
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX web_messages_agent_idx ON web_messages (agent_id, id);

CREATE TABLE usage_events (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'task', 'utility', 'compaction')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_events_ts_idx ON usage_events (agent_id, ts);

CREATE TABLE instructions (
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  id INTEGER NOT NULL CHECK (id = 1),
  text TEXT NOT NULL,
  PRIMARY KEY (agent_id, id)
) STRICT;

CREATE TABLE public_url (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  url TEXT NOT NULL
) STRICT;

CREATE TABLE plugins (
  name TEXT PRIMARY KEY,
  current_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE plugin_versions (
  plugin TEXT NOT NULL REFERENCES plugins (name) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  hash TEXT NOT NULL,
  manifest TEXT NOT NULL,
  source BLOB NOT NULL,
  bundle BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (plugin, version)
) STRICT;

CREATE TABLE plugin_agents (
  plugin TEXT NOT NULL REFERENCES plugins (name) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  PRIMARY KEY (plugin, agent_id)
) STRICT;

CREATE TABLE plugin_kv (
  plugin TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (plugin, agent_id, key),
  FOREIGN KEY (plugin, agent_id) REFERENCES plugin_agents (plugin, agent_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE plugin_secrets (
  plugin TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (plugin, agent_id, name),
  FOREIGN KEY (plugin, agent_id) REFERENCES plugin_agents (plugin, agent_id) ON DELETE CASCADE
) STRICT;
`

const pluginVersionUi = `
ALTER TABLE plugin_versions ADD COLUMN ui BLOB;
`

const settingsParity = `
CREATE TABLE agent_avatars (
  agent_id TEXT PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  data BLOB NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE backup_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  endpoint TEXT NOT NULL,
  region TEXT NOT NULL,
  bucket TEXT NOT NULL,
  prefix TEXT NOT NULL,
  access_key_id TEXT NOT NULL,
  secret_access_key TEXT NOT NULL,
  path_style INTEGER NOT NULL CHECK (path_style IN (0, 1)),
  every INTEGER NOT NULL,
  keep INTEGER NOT NULL,
  last_backup_at INTEGER,
  last_backup_key TEXT,
  last_backup_size INTEGER,
  last_error TEXT
) STRICT;
`

export const migrations: ReadonlyArray<Migration> = [
  { version: 1, name: 'core-schema', sql: coreSchema },
  { version: 2, name: 'plugin-version-ui', sql: pluginVersionUi },
  { version: 3, name: 'settings-parity', sql: settingsParity },
]
