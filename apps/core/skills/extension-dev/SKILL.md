---
name: extension-dev
description: Extend your capabilities by developing, deploying, and debugging Blob-1 extensions.
---

# Developing Blob-1 extensions

Read `references/protocol.md` for the messages, RPCs, limits, and timeouts. Use IDs of 1–64 lowercase letters, digits, or hyphens.

## Portable thread extensions

1. Run `printf '%s\n' "$BLOB_EXTENSIONS_DIR"` in bash to find the absolute extension directory. Create `<id>/source/` there. Keep editable source, dependency manifests, lockfiles, and build instructions together in `source/`.
2. Write `<id>/manifest.json` with the matching ID, a version string, and protocol version 1. For example, `{"id":"calendar","version":"1.0.0","protocol":1}`. A display name is optional.
3. Build one self-contained ES module at `<id>/extension.mjs`. Bundle third-party dependencies for Bun. Keep runtime built-ins external.
4. Use `parentPort` from `node:worker_threads`. Send and receive plain JSON-compatible objects. Wait for `welcome` before registering tools. Threads run trusted code with host filesystem access.
5. Call `extension(action="register", id="calendar", kind="thread")`. After edits, rebuild and call `extension(action="restart", id="calendar")`.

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

- On `welcome`, send `tools.register` and `secrets.declare` as needed. Register the action name alone. Core exposes `ext_<id>_<action>` with ID hyphens converted to underscores.
- Reply to `tool.call` and `http.request` with `{"type":"response","id":"...","ok":true,"result":...}`. Handle `tool.cancel` and `secrets.updated`.
- Use `request_secret` for missing credentials, `extension(action="grant_secret", id="...", secret="...")` to authorize access, and `secrets.get` at runtime.
- Use scoped `kv.*` for small durable values. Use dedicated files or a database for larger state. Use `llm.decide` and `llm.generate` for model access.
- Inspect `extension(action="list")` and `extension(action="logs", id="...")`. Exercise registered tools and any enabled HTTP endpoints under `/e/<id>/`.
- Removing an extension deletes its registration and KV store and leaves its files on disk.
