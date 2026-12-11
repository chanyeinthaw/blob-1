# TypeScript core: progress snapshot

This is the state of the work to replace the Rust runtime with a Bun + Effect core. Work stopped mid-flight, so parts of it are unfinished.

## Layout

| Path | What it is |
|---|---|
| `apps/core` | Server: launcher, serve child, agent loops, tools, store, plugins runtime, web API, CLI (`serve`, `rekey`, `restore`, `import`) |
| `apps/core/host` | Plugin host process; runs one Bun Worker per plugin and agent |
| `apps/web` | Web UI: React, TanStack Router, effect-machine, effect/rpc over `/ws` |
| `packages/contracts` | Web RPC schemas (`WebApiRpc`) |
| `packages/plugin-protocol` | Plugin and core RPC schemas |
| `packages/plugin-template` | Plugin template; `src/agent/**`, `src/run.ts` and `scripts/sync-protocol.ts` are generated into `plugins/*` by `bun scripts/sync-plugins.ts` |
| `plugins/*` | Built-in plugins: discord, webhooks, callbacks, share, backups |
| `scripts/build-agent.ts` | `pnpm build` compiles the single binary `dist/blob-1` |

The legacy Rust runtime (`crates/`, `Cargo.*`), the old web app and its packages are deleted in this branch. They are still in the parent commit `cf8fc7f` on `main`.

## Done and verified

Before the in-flight work below started, type check, lint, format and knip passed across the repository.

- **Core:**
  - chat and task loops, memory, compaction;
  - workspace tools, jobs, calendar (schedules, watches, check-ins);
  - secrets (request, reveal, share links), MCP (stdio, HTTP, OAuth), skills;
  - providers and models with per-agent roles, usage tracking;
  - backup archive creation, offline `restore`, `rekey`, `import`.
- **Access:**
  - the launcher holds the app key in memory;
  - serve runs as a child on a 0600 unix socket;
  - setup, sign-in and unlock;
  - the data directory is 0700 and the database files 0600.
- **Plugins:**
  - stored in the database and installed with `bun install`, effect-tsgo and `Bun.build`;
  - hot reload, crash rollback, KV, per-plugin secrets;
  - HTTP routes under `/x/<plugin>/<agent>/`;
  - a live status push to the web UI.
- **Plugin UI:**
  - a plugin can export `mount(root, ctx)` from `src/ui.ts`;
  - the installer builds it as `ui.js`, served at `/x/<plugin>/<agent>/__ui.js`;
  - the web UI shows it in a resizable right-panel card with tabs, a picker and a per-tab error guard;
  - `webhooks` ships an example view.
- **Web UI:**
  - chat;
  - Providers and Models pages from the rail;
  - per-agent settings: General (rename), Models (roles), Plugins (enable, rollback, reload).
- **Single binary:** the web UI, plugin template and built-in plugins are embedded, and the plugin host runs as the same executable.
- **Reviews:** a Sol review approved all five passes after fixes. An Effect style audit followed; its fixes are applied.
- **Rename:** the packages were renamed from `agent`, `agent-web`, `agent-contracts` and `protocol` to the names above.

## In flight when work stopped (unfinished, unverified)

Two workers were cancelled partway through. Their edits are in this commit as they were left.

1. **Settings parity backend.** Goal: full parity with the legacy web settings, plus backups moved into core.
   - New web API modules in `apps/core/src/web/api/`: `agents.ts`, `providers.ts`, `calendar.ts`, `secrets.ts`, `mcp.ts`, `skills.ts` and `backups.ts`, with matching contract changes in `packages/contracts/src/protocol.ts`.
   - Core backups with S3 in `apps/core/src/backups/`.
   - Migrations appended in `apps/core/src/store/migrations.ts`.
   - `plugins/backups` is not deleted yet.
2. **Self-update.** Its code is in `apps/core/src/update/` and `apps/core/src/version.ts`, with launcher changes in `apps/core/src/access/launcher.ts`.
   - Not finished: the release workflow version injection, Docker writable binary and end-to-end test.

Current check status:

- **Type check:** `apps/web` fails in `src/lib/client/{api,mock,ws}.ts`, because the client doesn't implement the new RPCs yet.
- **Lint:** fails, mostly in `apps/core/src/update/**`, `apps/core/src/backups/Backups.ts` and `apps/core/src/access/launcher.ts`.
- **Knip:** fails on unused exports in the new `web/api` modules and on the backups and update types. Nothing calls them yet.

## Remaining gaps against the legacy runtime

The parity audit found these gaps. Node environments and the browser companion were dropped by decision. The CLI was reduced on purpose.

- **P0:** Discord slow-inbox summaries (`checkin.discord_inbox` is stored but nothing collects or summarizes).
- **P0:** Self-update (in flight above).
- **P1:** Settings pages in the web UI for:
  - General (avatar upload, instructions, usage);
  - Schedules;
  - Secrets;
  - MCP, both global and per-agent;
  - Skills, which are per agent;
  - Backups, global.

  The backend for these is in flight above; no UI pages exist yet.
- **P1:** Provider and model parity in the UI:
  - refreshing a provider's model list;
  - editing a provider;
  - editing context limits;
  - image capability flags.
- **P1:** Web chat attachments: core supports file attachments, but the web messenger and UI do not.
- **P1:** Avatar storage, upload and sync to the Discord bot.
- **P2:** The `status` tool doesn't report Discord connection state. Web chat has no emoji reactions.
- **To verify:** that calendar jobs pause while an agent has no main model and fire late afterwards, as legacy did.

## Decisions on record

- Plugins are fully trusted: no sandbox and no approval.
- Plugin management tools are task scope, on web-origin turns only.
- Plugin UI is a mountable bundle in a shadow root, not an iframe.
- Skills are per agent.
- Backups are core, not a plugin.
- Package names: `core`, `web`, `contracts`, `plugin-protocol`, `plugin-template`.
- No code comments; directives and `SAFETY:` notes on type assertions are the exceptions. Prefer Effect primitives (see `AGENTS.md`).
