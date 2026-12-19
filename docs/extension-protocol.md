# Blob-1 Extension Protocol

Extensions add tools, callable functions, HTTP endpoints, events, inbox feeds, scoped key/value storage, secret access, and model calls. Thread, local and remote backends share the same messages. A UI-only extension has no backend connection.

## 1. Extension kinds

### Mini Apps

A registered extension can ship a browser UI, with or without a backend. Use kind `ui` to skip backend startup. Place the files under `<data-dir>/extensions/<id>/` on the core host. Backups include editable source and built UI files.

```json
{
  "id": "notes",
  "name": "Notes",
  "version": "1",
  "protocol": 1,
  "ui": {"title": "Notes", "entry": "ui/index.html", "icon": "ui/icon.svg", "iconBackground": "#2563eb"}
}
```

Each extension can provide one Mini App. Opening it reuses its tab. Chat can pass a JSON `params` object. Stopping or removing an extension closes its tab. Removing it deletes its registration and private KV, preserving files and App KV.

Set `iconBackground` on a UI entry to a solid hex color (`#RGB` or `#RRGGBB`). The app launcher uses it behind the icon. A transparent SVG or PNG lets the color show through.

HTML entries can use local `script[src]`, `link[href]` and `img[src]` files under `ui/`. Core embeds these assets in the document. A standalone `.js` or `.mjs` entry loads as a module with a `<div id="root">`. Use a single browser bundle per script and embed nested assets such as CSS fonts and images as data URLs. The sandbox allows scripts, with an opaque origin and no direct network calls. The parent owns the authenticated connection and binds extension and Mini App identity to the frame’s MessageChannel.

The host injects CSS variables, Latin variable fonts and a dashboard kit into the frame in the `blob1` cascade layer before app styles. Unlayered app CSS overrides the layer. The kit styles `body`, headings, `button`, `input`, `select` and `textarea` to match the dashboard. Button modifiers are `primary`, `ghost`, `destructive`, `sm` and `icon`. Layout classes are `toolbar` (a top bar with a bottom border), `page` (a padded 720px column), `section`, `field` (a 104px label column beside its control), `row`, `grow`, `card`, `list` (divided `li` rows), `empty`, `muted`, `mono`, `error`, `badge` and `dot` (with `ok`, `warn` or `bad`). For a searchable picker, wrap an `input[role=combobox]` and a `.popover[role=listbox]` of `[role=option]` items in `.combobox`. Mark the highlighted option `.active` and the chosen one `aria-selected="true"`, and use `.group-label` for group headings. Use inline Lucide SVG paths for icons. Use CSS fallbacks for standalone previews, such as `background: var(--background, white)`.

- Typography and shape — `--app-sans`, `--app-mono`, `--radius`
- Color pairs — `--background` and `--foreground`, plus `--card`, `--popover`, `--primary`, `--secondary`, `--muted` and `--accent` with their respective `-foreground` variants
- Surfaces and states — `--shelf`, `--border`, `--input`, `--ring`, `--ok`, `--destructive`


The SDK is available immediately as `window.blob1`. Calls return promises except for `onChange`.

| Member | Behavior |
|---|---|
| `params` | Launch parameters, defaulting to an empty object |
| `kv.get(key)` | Returns `{found, value}` |
| `kv.list(prefix?)` | Returns `{entries}` with key, value and updated_at |
| `kv.set(key, value)` | Writes a JSON value to App KV in the extension ID namespace |
| `kv.delete(key)` | Returns `{deleted}` |
| `functions.list(extension?)` | Returns `{functions}` for connected extensions |
| `functions.call(extension, name, args?, timeout?)` | Calls any registered function and returns its JSON result |
| `onChange(listener)` | Listener receives `kv` or `functions` when data changes. Returns an unsubscribe function |
| `window.setTitle(title)`, `window.minimize()`, `window.close()` | Rename the tab or close it (minimize also closes it) |

App KV uses the extension ID as its namespace. Refresh reads when notified. Use functions for service calls and keep credentials in the backend.

### Thread

Core runs each trusted `thread` extension in a Bun worker thread using the `node:worker_threads` API. Threads have separate JavaScript heaps and full access to the host filesystem. Core starts it with `BLOB_EXTENSION_ID`, `BLOB_EXTENSION_DATA_DIR`, and `BLOB_EXECUTABLE`, with no inherited application credentials.

Use `<data-dir>/extensions/<id>/`. Agent shell commands receive the absolute parent directory in `BLOB_EXTENSIONS_DIR` and the executable path in `BLOB_EXECUTABLE`. Use `BUN_BE_BUN=1 "$BLOB_EXECUTABLE" build` to bundle for Bun. The ID must match `[a-z0-9-]{1,64}`.

| Path | Contents |
|---|---|
| `manifest.json` | Required `id`, nonempty string `version`, numeric `protocol` set to 1, optional display `name` |
| `extension.mjs` | Runnable ES module with third-party dependencies bundled |
| `source/` | Editable project including build configuration and lockfiles |

Use `parentPort.on('message', handler)` and `parentPort.postMessage(frame)` from `node:worker_threads`, or import the Effect SDK from `@blob-1/extensions/sdk` by referencing `"@blob-1/extensions": "file:../../.sdk/extensions.tgz"` in `source/package.json` (core keeps `<data-dir>/extensions/.sdk/` synchronized on startup). Pass JSON-compatible objects directly. Core sends `welcome` on this private channel. No handshake, token, or reconnect loop is needed. Thread lifecycle, logs, and restart backoff follow local extensions. Restart loads the current bundle from disk.

Built-in extensions (`origin: "builtin"`) are embedded in the Blob-1 executable, seeded disabled by default, and refreshed automatically when their content hash changes on core upgrades while preserving configuration, secrets, KV, and enabled state. To customize a built-in extension, call `extension(action="clone", id="<builtin>", target="<new-id>")` to unpack standalone source into a new agent-owned extension.

Backups capture regular files and directories under `extensions/` for agent-owned extensions, including unregistered projects. They skip `.sdk/`, built-in extension bundles (which core restores from the executable on startup), `node_modules`, `.git`, and symbolic links. Pause edits and finish builds before taking a backup that must capture a specific revision. Restore replaces this directory and the database after validation. A legacy database-only restore leaves existing extension files alone.

### WebSocket

- **`local` extension:** Supervised by core as a child process. Core manages `start`, `stop`, `restart`, captures stdout/stderr into a 200-line log ring buffer, and restarts exited processes with exponential backoff (1s -> 2s -> 4s -> ... up to 30s) when `auto_restart` is enabled.
  Core injects three environment variables into local extension processes:
  - `BLOB_EXTENSION_URL` — WebSocket endpoint URL (e.g. `ws://127.0.0.1:7878/ws/extension`)
  - `BLOB_EXTENSION_ID` — Extension identifier (`[a-z0-9-]`, up to 64 chars)
  - `BLOB_EXTENSION_TOKEN` — Bearer token for authenticating to `/ws/extension`
  Core explicitly removes `BLOB_1_APP_KEY` from the child environment.
- **`remote` extension:** Runs outside core (another container or host) and dials `/ws/extension` using the bearer token minted when registered or rotated. Core tracks online/offline status and routes calls, but cannot start, stop, or restart remote extensions.

## 2. WebSocket connection and authentication

Connect to:

```text
ws://<core-host>/ws/extension
```

Authenticate with a bearer token in the HTTP upgrade headers:

```text
Authorization: Bearer <extension_token>
```

On successful authentication, core immediately sends a `welcome` frame. If an extension reconnects with the same token, the new socket replaces the previous connection. On disconnect, core removes the connection’s tool and function catalogs. Register them again after reconnecting.

## 3. Wire Envelope

WebSockets carry UTF-8 JSON text. Threads exchange the corresponding objects.

### Requests and Responses (both directions)

Any request expecting a reply includes a string `id`:

```json
{ "type": "<method>", "id": "req-1", ... }
```

The receiver replies with a `response` frame carrying the same `id`:

```json
{ "type": "response", "id": "req-1", "ok": true, "result": { ... } }
```

or on error:

```json
{ "type": "response", "id": "req-1", "ok": false, "error": "human-readable message" }
```

- Extension -> core requests without an `id` execute without sending a `response` frame.
- Core handles `functions.call`, `llm.decide` and `llm.generate` asynchronously on separate tasks so in-flight model calls do not block `tool.call`, `http.request`, or other RPCs on the same socket.

## 4. Core -> Extension Frames

### `welcome`

Sent once immediately after WebSocket authentication succeeds.

```json
{
  "type": "welcome",
  "extension_id": "my-extension",
  "name": "my-extension",
  "kind": "local",
  "http_enabled": false,
  "public_url": "https://example.org",
  "workspace": null,
  "allowed_secrets": ["MY_API_KEY"]
}
```

`public_url` is the configured public base URL or null. Thread extensions also receive the absolute workspace path in `workspace`. Other transports receive null.

Extensions should re-send `tools.register`, `prompts.register`, `functions.register` and `secrets.declare` on every `welcome` (including reconnects).

### `function.call` and `function.cancel`

Core forwards a registered function invocation with a new request ID and the authenticated caller. Return the JSON result in a standard `response` frame. The result must satisfy the registered output schema.

```json
{"type":"function.call","id":"c_1","name":"total","arguments":{"week":4},"caller":{"type":"extension","id":"reports"}}
```

```json
{"type":"response","id":"c_1","ok":true,"result":{"hours":20}}
```

Caller types are `core`, `agent`, `extension` with the calling extension ID, `ui` with the numeric OpenUI message ID, and `app` with the extension `id`. Core sets the identity. All registered functions are callable from these sources. Keep private operations internal and never return secrets.

On timeout or interruption, core sends `{"type":"function.cancel","id":"c_1"}`. Stop the corresponding operation if possible. A cancellation cannot undo a completed side effect. Keep processing incoming frames while awaiting other extensions.

### `tool.call`

Sent when the chat or task harness invokes one of the extension's registered tools.

```json
{
  "type": "tool.call",
  "id": "c_a1b2c3d4e5f60708",
  "name": "my_tool",
  "arguments": { "query": "hello" },
  "task": "t1"
}
```

When invoked from a task session, core includes `task` with the task ID.

Reply with a `response` frame (default `300s` timeout, overridable per call by the model via `timeout`):

- `result` may be a plain string, `{ "content": "..." }`, `{ "content": "...", "images": [{ "mime": "image/png" | "image/jpeg" | "image/webp", "data_base64": "..." }] }`, or any JSON value (serialized to string).
- Return `"ok": false, "error": "..."` to surface a tool error to the model.
- Core automatically appends an optional `timeout` parameter (seconds, default `300`) to any registered tool whose `input_schema` does not already define `timeout`, and strips that injected `timeout` from `arguments` before sending `tool.call` to the extension. If your tool declares its own `timeout` property, core forwards it in `arguments` and enforces the same deadline.

### `tool.cancel`

Sent when core cancels an in-flight `tool.call` — either because the call exceeded its timeout or because the running task was stopped.

```json
{
  "type": "tool.cancel",
  "id": "c_a1b2c3d4e5f60708"
}
```

Extensions running long operations should abort any work or subprocesses associated with `id`. No response is expected.

### `task.end`

Sent to extensions with task-scoped tools when a task session finishes so they can release task-owned resources.

```json
{
  "type": "task.end",
  "task": "t1"
}
```

No response is expected.

### `http.request`

Sent when `http_enabled` is true and core receives an HTTP request at `/e/<extension_id>` or `/e/<extension_id>/<path>`.

```json
{
  "type": "http.request",
  "id": "c_a1b2c3d4e5f60708",
  "method": "POST",
  "path": "/webhook",
  "query": "x=1",
  "headers": { "content-type": "application/json" },
  "body_base64": "eyJvayI6dHJ1ZX0="
}
```

Reply with a `response` frame (`30s` timeout):

```json
{
  "type": "response",
  "id": "c_a1b2c3d4e5f60708",
  "ok": true,
  "result": {
    "status": 200,
    "headers": { "content-type": "application/json" },
    "body": "{\"received\":true}"
  }
}
```

- Provide either `body` (UTF-8 string) or `body_base64` (base64 bytes); `body_base64` takes precedence when both are present.
- Hop-by-hop headers (`connection`, `transfer-encoding`, `keep-alive`, `content-length`) are stripped by core.
- Requests and WebSocket extension responses are capped at 1 MiB. Thread extension responses can be up to 25 MiB.

### Messenger routing

After each welcome, send `{"type":"messenger.register","id":"r1"}`. The authenticated extension ID is the messenger name. Core reserves `web`. Registration lasts until disconnect or `messenger.unregister`. Home delivery is independent.

Apply platform access rules and ignore your own messages before submitting a conversation message. Send structured fields and plain text. Core escapes the XML and assigns tokens.

```json
{"type":"messenger.receive","id":"r2","place":{"channel":"42","thread":"7","dm":false},"message":"812","author":{"id":"23","name":"Chan","bot":false},"where":"Team / General","text":"How did the build go?"}
```

Use native string IDs. Omit thread or use null outside a thread. Optional fields include `inline`, `unaddressed`, `attachments` (name, url, optional content_type and size), `quote` (author, message, text, optional attachments) and `missed` (quotes with date strings). Core acknowledges queueing with `{"queued":true,"to":"d5"}`. At memory admission the message gets its own reply token, for example `<message messenger="discord" reply="m12" to="d5" ...>`.

Core resolves `send(reply="m12")` to the original native message ID. A plain `send(to="d5")` uses the same place with `reply: null`. Both routes survive reconnects. Only the registered messenger receives the request.

```json
{"type":"messenger.send","id":"c_123","place":{"channel":"42","thread":"7","dm":false},"reply":"812","inline":false,"text":"The build passed."}
```

Deliver the text to the platform and respond with the same request ID within 30 seconds. Return an error on delivery failure. Core rejects unavailable destinations. Messages are limited to 300 characters and UI stays in web chat.

### Messenger lookups

The `@blob-1/extensions/protocol` export includes the TypeScript messenger contract and wire schemas. Implement the five read-only requests below alongside `messenger.send`. Use the regular response envelope with the request ID. Return an error when unsupported or unauthorized. Apply the same platform permissions to lookup results as to incoming messages.

| Core request | Fields | Response result |
|---|---|---|
| `messenger.message` | `link` alone or `place` and native `message` ID | One message |
| `messenger.history` | `place`, optional native `before` ID, `limit` | Earlier messages, oldest first |
| `messenger.search` | `place`, `query`, `limit` | Matching messages |
| `messenger.participants` | `place`, optional `query` | People with string `id`, `name`, optional boolean `bot` |
| `messenger.channels` | Optional `server` and `query` | Visible channels and threads |

A message contains string `message`, `date` and `text`, an `author` person and optional `attachments` as in inbound messages. Limits default to 20 and range from 1 to 50. For search and participants, null `place` means the whole messenger.

Registered messengers can use `messenger.resolve` with either `reply: "m12"` or `to: "d4"` to recover their own native `{place, message}`. The message ID is null for a destination. The SDK exposes `messenger.resolve(token)`.

For decimal message IDs that increase over time, include `ordered: true` and up to ten previous authorized messages in `missed`, oldest first, on `messenger.receive`. Core records the highest ID per destination alongside the memory append and filters previously seen history. Omit `ordered` on a failed history fetch so the next request can retry.

Core resolves a d-token to the native place. When the task asks for the parent channel, core clears the thread ID. To handle links, declare exact URL origins in the registration, for example `{"type":"messenger.register","id":"r1","origins":["https://discord.com","discord://-"]}`. For a URL lookup the extension receives the original URL as a string in `place` or `link`. Core rejects unknown and ambiguous origins.

Each channel has string `id`, `name`, `server`, `guild_id`, `url`, and boolean `thread`. Include a native `place` so core can supply a reusable d-token to the task.

```json
{"type":"messenger.history","id":"c_42","place":{"channel":"42","thread":"7","dm":false},"limit":20}
{"type":"response","id":"c_42","ok":true,"result":[{"message":"812","date":"2026-12-14T08:15:00Z","author":{"id":"23","name":"Chan"},"text":"How did the build go?"}]}
```

### Home destinations

Web chat always receives home updates. A connected extension can also forward them to a channel it manages. After each welcome, once the destination is configured, send `{"type":"home.register","id":"h1"}`. The result is `{"registered":true}`. Registration is idempotent and ends on disconnect or `home.unregister` (result `{"registered":false}`).

Core sends each registered connection a notification without a request ID. No response is required.

```json
{"type":"home.message","message_id":42,"text":"Your build finished.","mention":["435482941515104257"],"files":[{"name":"report.pdf","data_base64":"..."}]}
```

`mention` lists the user IDs the agent passed to `notify`. It's empty when the agent mentioned no one. Extensions should notify those users in their own service, for example Discord's `<@id>`. `files` is included when the agent attached workspace files (each with `name` and `data_base64`).

Only explicit `notify` calls with text (or title) or files are forwarded. The numeric ID identifies the saved web message. UI data stays in web chat and secret share placeholders become `[private]`. Delivery is best effort with no offline replay. The extension owns channel selection and delivery to its external service.

### `secrets.updated`

Pushed by core whenever a secret is created, updated, deleted, or granted/revoked for an extension that has called `secrets.declare`.

```json
{
  "type": "secrets.updated",
  "ready": true,
  "missing": [],
  "unauthorized": []
}
```

When `ready` transitions to `true`, the extension can call `secrets.get` without restarting.

## 5. Extension -> Core RPCs

### `tools.register`

Replaces the extension's live tool catalog for the current connection.

```json
{
  "type": "tools.register",
  "id": "1",
  "tools": [
    {
      "name": "search",
      "description": "Search items",
      "input_schema": {
        "type": "object",
        "properties": { "query": { "type": "string" } },
        "required": ["query"]
      },
      "scope": "both"
    }
  ]
}
```

- `scope`: `"chat"`, `"task"`, or `"both"` (default `"both"`).
- `input_schema`: JSON Schema object forwarded to the model provider (core injects an optional `timeout` property if absent).
- Core exposes each tool to the model as `ext_<extension_id>_<name>` (hyphens in `extension_id` become underscores) and sends the original `name` in `tool.call`.
- Result: `{ "registered": 1 }`.

### `prompts.register`

Replaces the extension's system prompt sections for the current connection. Core appends each section to the chat or task agent's system prompt while the extension stays connected.

```json
{
  "type": "prompts.register",
  "id": "2",
  "prompts": [
    { "text": "Format replies for Discord with short paragraphs.", "scope": "chat" }
  ]
}
```

- `text`: 1 to 8000 characters.
- `scope`: `"chat"`, `"task"`, or `"both"` (default `"both"`).
- Core wraps each section in `<extension_instructions extension="<extension_id>">` and orders sections by extension ID. Changes apply from the next model request.
- Send an empty `prompts` array to remove all sections.
- Result: `{ "registered": 1 }`.

### `log`

Sends one log line to core without a response. Omit `id`.

```json
{ "type": "log", "line": "{\"message\":\"Gateway connected\",\"level\":\"INFO\",\"timestamp\":\"2026-12-16T10:00:00.000Z\"}" }
```

- Core appends `line` to `<data-dir>/logs/extensions/<extension_id>.ndjson`. JSON lines are written as-is. Other text is wrapped as `{ "timestamp", "message" }`.
- Core also writes stdout and stderr from thread and local extensions to the same file.
- The SDK sends every `Effect.log*` call this way. Extensions that core starts log only to core. Remote extensions also keep their console output.

### `functions.register`, `functions.list` and `functions.call`

Register a complete catalog on each connection. Names must be unique within the extension and use letters, digits, hyphens or underscores. Use `query` for repeatable reads that a UI can run automatically. Use `mutation` for changes triggered by a user action, agent, extension or core.

```json
{
  "type": "functions.register",
  "id": "f1",
  "functions": [{
    "name": "total",
    "description": "Hours recorded in a week",
    "kind": "query",
    "input_schema": {
      "type": "object",
      "properties": {"week": {"type": "integer"}},
      "required": ["week"],
      "additionalProperties": false
    },
    "output_schema": {
      "type": "object",
      "properties": {"hours": {"type": "number"}},
      "required": ["hours"]
    }
  }]
}
```

Core compiles the JSON Schema Draft 2020-12 subset supported by Effect Schema at registration and validates arguments and results. Unsupported translations such as regex patterns fail registration. A failed replacement retains the previous catalog. Sending an empty array clears it.

```json
{"type":"functions.list","id":"f2","extension":"time"}
```

The result contains a `functions` array of descriptors with their `extension` IDs. Omit `extension` to discover all connected extensions. Function catalogs are loaded on demand by the agent via `extension(action="functions", id="time")`.

```json
{"type":"functions.call","id":"f3","extension":"time","name":"total","arguments":{"week":4},"timeout":30}
```

The caller receives the function result directly in the response’s `result`. Arguments default to an empty object. The optional timeout is in seconds and stays outside the arguments. Offline extensions and invalid calls return errors. The agent equivalent is `extension(action="call", id="time", name="total", arguments={"week":4})`.

### `event.emit`

Queues a durable event in SQLite. Core wakes an idle agent or delivers it to the active turn.

```json
{
  "type": "event.emit",
  "id": "2",
  "name": "build_finished",
  "text": "Build 42 passed.",
  "for": "optional-reply-token"
}
```

- `text` (required): event payload delivered to the agent.
- `name` (optional): event name (defaults to `"event"`).
- `for` (optional): originating reply token to correlate the turn.
- Result: `{ "event_id": 42 }`.
- Rate limit: `30` events per `60s` sliding window per connection.

### `inbox.push`

Appends a passive message to core's durable inbox without waking the agent immediately. Pending inbox items are batched and summarized during scheduled check-ins.

```json
{
  "type": "inbox.push",
  "id": "3",
  "channel": "general",
  "channel_name": "#general",
  "author": "alice",
  "bot": false,
  "text": "deploy finished"
}
```

- `text` (required).
- `channel` (optional, default `"default"`), `channel_name` (optional, defaults to `channel`), `author` (optional, defaults to `extension_id`), `bot` (optional boolean, default `false`).
- `message` (optional): the messenger's message ID. When the same message later reaches the agent through `messenger.receive`, directly or in `missed`, core drops it from the pending inbox so the agent sees it once.
- Returns `{ "queued": true }` when stored. If check-ins or inbox processing are disabled, core discards the message and returns `{ "queued": false }`. Disabling either clears pending messages. Outside scheduled hours, messages still queue for the next check-in.

### Durable Key/Value Storage (`kv.*`)

All keys are isolated per `extension_id` in core's SQLite database.

- **`kv.get`**: `{ "type": "kv.get", "id": "4", "key": "cursor" }` -> `{ "value": "..." | null }`
- **`kv.set`**: `{ "type": "kv.set", "id": "5", "key": "cursor", "value": "12345" }` -> `{ "ok": true }` (non-string JSON values are stored as their JSON string)
- **`kv.delete`**: `{ "type": "kv.delete", "id": "6", "key": "cursor" }` -> `{ "deleted": true }`
- **`kv.list`**: `{ "type": "kv.list", "id": "7", "prefix": "ch:" }` (`prefix` optional) -> `{ "entries": [{ "key": "...", "value": "...", "updated_at": 1700000000 }] }`

### Shared App KV (`app.kv.*`)

App KV stores JSON in the agent database and travels with backups. The agent and every extension can access all namespaces. A generated UI uses its stored `ui.storage` namespace, defaulting to `surface:<message_id>`. A write refreshes matching open UI queries. Removing an extension leaves shared data intact. Keep credentials out of App KV.

| Request type | Fields | Result |
|---|---|---|
| `app.kv.namespaces` | None | `{"namespaces":["goals"]}` |
| `app.kv.list` | `namespace`, optional `prefix` | `{"entries":[{"key":"daily","value":3,"updated_at":1700000000}]}` |
| `app.kv.get` | `namespace`, `key` | `{"found":true,"value":3}` or `{"found":false,"value":null}` |
| `app.kv.set` | `namespace`, `key`, `value` | `{"ok":true}` |
| `app.kv.delete` | `namespace`, `key` | `{"deleted":true}` if the key existed |

```json
{"type":"app.kv.set","id":"k1","namespace":"goals","key":"daily","value":{"hours":3,"active":true}}
```

### Secrets (`secrets.declare`, `secrets.get`)

- **`secrets.declare`**: Declares secret names the extension needs to operate.
  ```json
  { "type": "secrets.declare", "id": "8", "secrets": ["DISCORD_TOKEN"] }
  ```
  Result:
  ```json
  { "ready": false, "missing": ["DISCORD_TOKEN"], "unauthorized": [] }
  ```
  If any secret is missing or not in the extension's `allowed_secrets`, the extension's status becomes `waiting_for_secrets` and core wakes the agent so it can request/grant the secret. Core pushes `secrets.updated` when the state changes.

- **`secrets.get`**: Reads one secret value. Fails unless the secret name is in the extension's `allowed_secrets` AND exists in core's secret store.
  ```json
  { "type": "secrets.get", "id": "9", "name": "DISCORD_TOKEN" }
  ```
  Result: `{ "name": "DISCORD_TOKEN", "value": "..." }`.

### `http.enable`

Toggles whether `/e/<extension_id>` and `/e/<extension_id>/<path>` proxy inbound HTTP traffic to this extension.

```json
{ "type": "http.enable", "id": "10", "enabled": true }
```

Result: `{ "http_enabled": true }`.

### Agent Instructions (`instructions.get`)

Returns the agent's current instructions, as set on the General page, so an extension can give its own model calls the owner's preferences. Read them before each call; the owner can change them at any time.

```json
{ "type": "instructions.get", "id": "10" }
```

Result: `{ "text": "..." }`. The SDK exposes this as `ext.instructions`.

### Recent Conversation (`chat.recent`)

Returns the last 20 messages between the owner and the agent across every messenger, including web chat, so an extension's decisions can follow a conversation that moved between channels.

```json
{ "type": "chat.recent", "id": "11" }
```

Result: `{ "messages": [{ "where": "web chat", "author": "Chan", "text": "..." }] }`, oldest first. `author` is `null` for the agent's own messages. Each text is clipped to 200 characters. The SDK exposes this as `ext.conversation`.

### LLM & Decision Calls (`llm.decide`, `llm.generate`)

Both use core's configured models and encrypted provider keys; token usage is recorded automatically in core's usage metrics.

- **`llm.decide`**: Classifies `state` into one of `criteria` (at least 2). Uses the configured `decision` model first; falls back to the configured `utility` text model if no decision model is configured.
  ```json
  {
    "type": "llm.decide",
    "id": "11",
    "state": "alice: hey bot can you check CI?\nbob: looks green now",
    "instructions": "Decide whether the assistant should respond.",
    "criteria": [
      { "label": "respond", "description": "The latest message needs a reply from the assistant." },
      { "label": "ignore", "description": "No reply from the assistant is needed." }
    ]
  }
  ```
  `criteria` entries may be `{ "label": "...", "description": "..." }` objects or plain label strings.
  Result:
  ```json
  { "choice": "respond", "probability": 0.94, "source": "decision" }
  ```
  On utility-LLM fallback, `probability` is `null` and `source` is `"utility"`.

- **`llm.generate`**: Runs a single-turn text completion on one of core's configured model roles.
  ```json
  {
    "type": "llm.generate",
    "id": "12",
    "role": "utility",
    "system": "Return a concise 3-6 word title.",
    "prompt": "We need to migrate the Postgres backups to R2 before Friday.",
    "fallback_main": false
  }
  ```
  - `prompt` (required).
  - `system` (optional, default `""`).
  - `role` (optional, default `"utility"`): `"utility"`, `"main"`, or `"compaction"`.
  - `fallback_main` (optional boolean, default `false`): when `role` is `"utility"` and no utility model is configured, fall back to `"main"`.
  - Result: `{ "text": "...", "role": "utility" }` (includes `"usage": { "input", "cached", "output" }` when served by `main` or `compaction`).

## 6. Limits, Timeouts & Security Boundaries

| Limit | Value |
|---|---|
| `prompts.register` section length | `8000` characters |
| `event.emit` rate limit | `30` per `60s` per extension connection |
| `tool.call` timeout | `300s` default; model can override per call via `timeout` (up to `86400s`); sends `tool.cancel` on timeout or stop |
| `function.call` timeout | `300s` default, positive up to `86400s`, sends `function.cancel` on timeout or interruption |
| `http.request` proxy timeout | `30s` |
| HTTP request / response body cap | 1 MiB, except 25 MiB for thread responses |
| Local and thread stdout/stderr log buffer | Last `200` lines |
| Log files (`logs/server.ndjson`, `logs/server.trace.ndjson`, `logs/extensions/<id>.ndjson`) | Rotate at 10 MB, keep 10 files |
| Local and thread crash restart backoff | `1s` doubling up to `30s` |

- Core omits `BLOB_1_APP_KEY` from thread and local process environments.
- Secret reads are strictly gated by each extension's `allowed_secrets` allowlist.
- `kv.*` storage is strictly scoped by `extension_id`; extensions cannot read another extension's keys.
- Remote extensions authenticate solely with their per-extension bearer token (stored hashed in core; rotatable via `extension(action="rotate_token")`).
