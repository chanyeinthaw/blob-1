---
name: extension-dev
description: Extend your capabilities by developing, deploying, and debugging Blob-1 extensions and Mini Apps.
---

# Developing Blob-1 extensions

Read `references/protocol.md` for the messages, RPCs, limits, and timeouts. Use IDs of 1–64 lowercase letters, digits, or hyphens.

## Mini Apps

Each extension can expose one sandboxed Mini App. Use `kind="ui"` for a UI with no backend. A thread, local process or remote extension can ship the same UI alongside its backend. Build the UI on the core host for every kind.

1. Find `$BLOB_EXTENSIONS_DIR` in bash. Keep editable files in `<id>/source/` and built browser files in `<id>/ui/`.
2. Put `manifest.json` at the extension root. An example is `{"id":"notes","name":"Notes","protocol":1,"version":"1","ui":{"entry":"ui/index.html","icon":"ui/icon.svg","iconBackground":"#2563eb"}}`. Only entry is required inside ui. For a transparent icon, set `iconBackground` to a solid hex color (`#RGB` or `#RRGGBB`) for the app launcher. An extension can provide one Mini App.
3. Use any browser framework or plain HTML. From source, run `BUN_BE_BUN=1 "$BLOB_EXECUTABLE" build main.tsx --target=browser --outfile=../ui/main.js` for a bundled script. HTML can reference local scripts, stylesheets and images. Bundle dependencies into one script and inline assets inside CSS and JS. An entry ending in .js or .mjs receives a root div with id `root`.
4. Use the built-in `window.blob1` SDK. Read `references/protocol.md` for the method signatures. App KV uses the extension ID as its namespace. For network requests and privileged work call extension functions. Keep credentials out of all UI files and launch parameters.
5. Register once with `extension(action="register",id="notes",kind="ui")`, substituting the backend kind for a combined extension. Check `extension(action="list")` for the registered app and errors. After rebuilding UI files use `extension(action="reload",id="notes")`. Use `extension(action="open",id="notes")` to open or reuse its tab. Pass optional JSON input in `params`.

### Dashboard styling

Mini Apps receive CSS variables, fonts and a dashboard kit automatically, so plain elements already match the dashboard. Build with the kit classes from the Mini App section of the extension protocol (`toolbar`, `page`, `field`, `list`, `combobox`, and button modifiers such as `primary`, `ghost` and `icon`) and add only layout-specific CSS. Use inline Lucide SVG icons instead of text glyphs.

Pair `--background` with `--foreground` and `--primary` with `--primary-foreground`. Use `--muted-foreground` for secondary text, `--border` for dividers, `--ring` for focus, and `calc(var(--radius, 12px) - 4px)` for controls. The full list is in `references/protocol.md`. Custom designs can override or ignore these defaults.

## Portable thread extensions

1. Run `printf '%s\n' "$BLOB_EXTENSIONS_DIR"` in bash to find the absolute extension directory. Create `<id>/source/` there. Keep editable source, dependency manifests, lockfiles, and build instructions together in `source/`.
2. Write `<id>/manifest.json` with the matching ID, a version string, and protocol version 1. For example, `{"id":"calendar","version":"1.0.0","protocol":1}`. A display name is optional.
3. Build one self-contained ES module at `<id>/extension.mjs`. Bundle third-party dependencies for Bun. Keep runtime built-ins external.
4. For Effect extensions, add `"@blob-1/extensions": "file:../../.sdk/extensions.tgz"` in `<id>/source/package.json` and import `serve`, `tool`, `fn`, `http`, `messenger`, and `Extension` from `@blob-1/extensions/sdk` (the SDK handles thread and WebSocket transports, `welcome` registration, Schema JSON generation, and `tool.cancel`/`function.cancel` fiber interruption). Plain JavaScript extensions can also use `parentPort` from `node:worker_threads` directly. Threads run trusted code with host filesystem access.
5. Call `extension(action="register", id="calendar", kind="thread")`. After edits, rebuild and call `extension(action="restart", id="calendar")`.

### Built-in extensions

Extensions with `origin: "builtin"` are shipped with Blob-1 and updated automatically on core upgrades. Do not edit built-in directories in place. To customize one, clone it into a new agent-owned extension:

```text
extension(action="clone", id="discord", target="discord-custom")
```

This unpacks standalone editable source in `$BLOB_EXTENSIONS_DIR/<target>/source/` (pre-wired to `file:../../.sdk/extensions.tgz`), registers `<target>` as a disabled agent extension, and leaves the built-in intact. Disable the built-in if only the clone should run, grant any required secrets to `<target>`, rebuild, and start it.

### Using the bundled Bun CLI

Agent shells provide `BLOB_EXECUTABLE`. Prefix each Bun invocation with `BUN_BE_BUN=1` to run the embedded Bun CLI. Keep the flag local to that command so normal Blob-1 commands still start core.

From the extension's `source/` directory, adapt the entry point and output path to the project.

```sh
BUN_BE_BUN=1 "$BLOB_EXECUTABLE" install --frozen-lockfile
BUN_BE_BUN=1 "$BLOB_EXECUTABLE" build src/index.ts --target=bun --outfile=../extension.mjs
```

Use `install` without the frozen flag to create the initial lockfile. The same CLI supports `add`, `run`, and `test`. A separate Bun installation is unnecessary.

Backups include regular files in the extensions directory, including source and the runnable bundle. They skip `node_modules`, `.git`, and symlinks. After restore, reinstall build dependencies from the lockfile only when editing. Keep secrets out of the source and bundle.

## Local and remote extensions

Choose any language or runtime that supports WebSocket and JSON. Keep source under the extension directory if you want it included in backups. External runtimes and files outside this directory must be provisioned separately.

- Local processes use `extension(action="register", id="...", kind="local", command="...", args=[...], cwd="...")`. The directory defaults to the workspace. Core provides `BLOB_EXTENSION_URL`, `BLOB_EXTENSION_ID`, and `BLOB_EXTENSION_TOKEN`.
- Remote processes use `extension(action="register", id="...", kind="remote")`. Provision the returned one-time token on the remote host.
- Connect to `/ws/extension` with `Authorization: Bearer <token>`. Reconnect with backoff and repeat registration on each welcome.

## Protocol and operations

- On `welcome`, send `tools.register`, `prompts.register`, `functions.register` and `secrets.declare` as needed. Use `prompts.register` for guidance the agent needs on every turn; keep it short because it is sent with every request. Register the action name alone. Core exposes `ext_<id>_<action>` with ID hyphens converted to underscores.
- Use `event.emit` for immediate events and `inbox.push` for passive observations to review during check-ins. If check-ins or inbox processing are disabled, core discards passive observations and returns `queued: false`.
- For two-way messaging, call `messenger.register` after each welcome. Submit admitted messages with `messenger.receive` and answer `messenger.send` requests after delivery. Handle `messenger.message`, `messenger.history`, `messenger.search`, `messenger.participants` and `messenger.channels` for task lookups. See the protocol for native IDs, URL origins and result shapes.
- To forward home updates, call `home.register` after each welcome once a destination is configured. Forward `home.message` text to that destination. Call `home.unregister` to stop.
- Reply to `tool.call`, `function.call` and `http.request` with `{"type":"response","id":"...","ok":true,"result":...}`. Handle `tool.cancel`, `function.cancel` and `secrets.updated`.
- Use `request_secret` for missing credentials, `extension(action="grant_secret", id="...", secret="...")` to authorize access, and `secrets.get` at runtime.
- Use private `kv.*` for extension state. Use `app.kv.*` for shared JSON data accessible to the agent, other extensions and windows in the matching namespace. Use dedicated files or a database for larger state. Use `llm.decide` and `llm.generate` for model access.
- Inspect `extension(action="list")` and `extension(action="logs", id="...")`. Exercise registered tools and any enabled HTTP endpoints under `/e/<id>/`.
- Removing an extension deletes its registration and KV store and leaves its files on disk.

## Functions

Register named queries for repeatable reads and mutations for writes. Include `description`, `kind`, `input_schema` and `output_schema`. Every registered function is callable from core, extensions, the agent and generated UIs. Keep secrets and private helpers internal. Only register a separate tool if its schema should always be in the model context.

Discover live functions with `functions.list`, then use `functions.call` with `extension`, `name` and `arguments`. Process incoming requests and responses concurrently. The agent uses `extension(action="functions", id="...")` and `extension(action="call", id="...", name="...", arguments={})`. For UI bindings, load `workspace-ui`.
