# Blob-1 Extension Protocol

Extensions add tools, HTTP endpoints, events, inbox feeds, scoped key/value storage, secret access, and model calls. All three kinds use the same messages.

## 1. Extension kinds

### Thread

Core runs each trusted `thread` extension in a Bun worker thread using the `node:worker_threads` API. Threads have separate JavaScript heaps and full access to the host filesystem. Core starts it with `BLOB_EXTENSION_ID` and no inherited application credentials.

Use `<data-dir>/extensions/<id>/`. Agent shell commands receive the absolute parent directory in `BLOB_EXTENSIONS_DIR` and the executable path in `BLOB_EXECUTABLE`. Use `BUN_BE_BUN=1 "$BLOB_EXECUTABLE" build` to bundle for Bun. The ID must match `[a-z0-9-]{1,64}`.

| Path | Contents |
|---|---|
| `manifest.json` | Required `id`, nonempty string `version`, numeric `protocol` set to 1, optional display `name` |
| `extension.mjs` | Runnable ES module with third-party dependencies bundled |
| `source/` | Editable project including build configuration and lockfiles |

Use `parentPort.on('message', handler)` and `parentPort.postMessage(frame)` from `node:worker_threads`. Pass JSON-compatible objects directly. Core sends `welcome` on this private channel. No handshake, token, or reconnect loop is needed. Thread lifecycle, logs, and restart backoff follow local extensions. Restart loads the current bundle from disk.

Backups capture regular files and directories under `extensions/`, including unregistered projects. They skip `node_modules`, `.git`, and symbolic links. Pause edits and finish builds before taking a backup that must capture a specific revision. Restore replaces this directory and the database after validation. A legacy database-only restore leaves existing extension files alone.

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

On successful authentication, core immediately sends a `welcome` frame. If an extension reconnects with the same token, the new socket replaces the previous connection. On disconnect, core unregisters the extension's dynamic tools until it reconnects and sends `tools.register` again.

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
- Core handles `llm.decide` and `llm.generate` asynchronously on separate tasks so in-flight model calls do not block `tool.call`, `http.request`, or other RPCs on the same socket.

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
  "allowed_secrets": ["MY_API_KEY"]
}
```

Extensions should re-send `tools.register` and `secrets.declare` on every `welcome` (including reconnects).

### `tool.call`

Sent when the chat or task harness invokes one of the extension's registered tools.

```json
{
  "type": "tool.call",
  "id": "c_a1b2c3d4e5f60708",
  "name": "my_tool",
  "arguments": { "query": "hello" }
}
```

Reply with a `response` frame (default `300s` timeout, overridable per call by the model via `timeout`):

- `result` may be a plain string, `{ "content": "..." }`, or any JSON value (serialized to string).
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
- Both request and response bodies are capped at `1 MiB` (`1048576` bytes).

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

### `agent.wake` and `agent.steer`

Queues a durable pending event in SQLite and wakes the agent loop immediately.

```json
{
  "type": "agent.wake",
  "id": "2",
  "name": "mention",
  "text": "User Alice mentioned you in #general: ...",
  "for": "optional-reply-token"
}
```

- `text` (required): event payload delivered to the agent.
- `name` (optional): event name (defaults to `"wake"` or `"steer"`).
- `for` (optional): originating reply token to correlate the turn.
- Result: `{ "event_id": 42 }`.
- Rate limit: `30` wake/steer events per `60s` sliding window per connection.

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
- Result: `{ "queued": true }`.

### Durable Key/Value Storage (`kv.*`)

All keys are isolated per `extension_id` in core's SQLite database.

- **`kv.get`**: `{ "type": "kv.get", "id": "4", "key": "cursor" }` -> `{ "value": "..." | null }`
- **`kv.set`**: `{ "type": "kv.set", "id": "5", "key": "cursor", "value": "12345" }` -> `{ "ok": true }` (non-string JSON values are stored as their JSON string)
- **`kv.delete`**: `{ "type": "kv.delete", "id": "6", "key": "cursor" }` -> `{ "deleted": true }`
- **`kv.list`**: `{ "type": "kv.list", "id": "7", "prefix": "ch:" }` (`prefix` optional) -> `{ "entries": [{ "key": "...", "value": "...", "updated_at": 1700000000 }] }`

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
| `agent.wake` / `agent.steer` rate limit | `30` per `60s` per extension connection |
| `tool.call` timeout | `300s` default; model can override per call via `timeout` (up to `86400s`); sends `tool.cancel` on timeout or stop |
| `http.request` proxy timeout | `30s` |
| HTTP request / response body cap | `1 MiB` (`1048576` bytes) |
| Local and thread stdout/stderr log buffer | Last `200` lines |
| Local and thread crash restart backoff | `1s` doubling up to `30s` |

- Core omits `BLOB_1_APP_KEY` from thread and local process environments.
- Secret reads are strictly gated by each extension's `allowed_secrets` allowlist.
- `kv.*` storage is strictly scoped by `extension_id`; extensions cannot read another extension's keys.
- Remote extensions authenticate solely with their per-extension bearer token (stored hashed in core; rotatable via `extension(action="rotate_token")`).
