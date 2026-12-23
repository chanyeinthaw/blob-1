# AGENTS.md

`apps/server` assembles the Bun + TypeScript + Effect backend from domain packages. React workspace tabs and chat live in `apps/web`. Shared contracts live in `packages/contracts` and the dashboard client in `packages/client`.

## Commands

- Use the Bun version in `.bun-version` for core and Node.js 26 for pnpm and Vite+. Install and check with `pnpm install` and `pnpm check`.
- Run `pnpm build` to build the dashboard and package `apps/server/dist/blob-1` for the current OS and architecture. The executable includes the full Bun CLI, the dashboard, the SQL schema, and the built-in skills and extension protocol. In agent shell commands, use `BUN_BE_BUN=1 "$BLOB_EXECUTABLE"` for Bun. Keep this variable scoped to the command.
- Releases archive only `blob-1` at the root of the platform tarball.
- Run the server with `pnpm server serve` (`pnpm core serve` remains an alias). Use an isolated `--data-dir` and `--skills-dir` for development checks.
- Run the web development server with `pnpm dev`.

## Blood port

The server is being rewritten in [Blood](https://blood-lang.org). TypeScript is the reference until the port is complete, and is deleted then.

- Blood code sits next to the TypeScript it replaces: `packages/<name>/package.blood` with sources in `packages/<name>/src/*.blood`. One Rust library in `native/` covers SQLite, crypto, HTTPS, processes, images and archives, and links into the one Blood binary.
- `scripts/setup.sh` installs the pinned compiler, `scripts/native.sh` builds the Rust library, and `scripts/blood.sh check` checks everything.
- `scripts/verify.sh` compares both versions on random data. Each script in `verify/` drives TypeScript and the `apps/verify` tool with the same calls and must report 0 differences.

## Backend packages

- Keep the CLI, service setup, HTTP endpoints, RPC bindings and Effect composition in `apps/server`. Domain packages depend on public package exports and never import from apps.
- Keep SQL, storage contracts and SQLite implementations together in `packages/storage`. Keep memory tree logic and task checkpoints in `packages/memory`.
- The harness consumes Effect services. Wire concrete layers in the server. `packages/environment` owns execution and `packages/llm` owns generation.
- Keep Mini App presentation in `packages/workspace`. The server provides `MiniAppHost` using the extension registry and manifest reader.
- Web and extension messengers share the registry in `packages/messenger`. Import wire schemas from `@blob-1/extensions/protocol` without loading the extension runtime.
- Keep backend compiler settings in `tsconfig.backend.json` and package-specific settings in the package tsconfig.

## Core conventions

- Use Effect services, BunPlatform, Effect SQL, Effect AI, and Schema. Only use code comments for required directives and `SAFETY:` justifications of non-const type assertions.
- Preserve UTF-8 byte accounting in chat memory and UTF-16 token estimates in task checkpoints.

## Web conventions

- Keep dashboard payloads and RPCs together in the feature files under `packages/contracts/src`. Compose the request registry in `protocol.ts` and bind handlers with `rpc` in `apps/server/src/runtime.ts`.
- Routes in `apps/web/src/routes` stay thin; features live in `apps/web/src/features/<feature>` with `<name>Machine.ts` (React-free effect-machine) and `<name>State.ts`.
- Components are named functions with a named props interface. No native `title` tooltips; use `Tooltip`.
