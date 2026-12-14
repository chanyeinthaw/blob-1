# AGENTS.md

Bun + TypeScript + Effect core in `apps/core` with React workspace tabs and chat in `apps/web`. Shared contracts live in `packages/contracts` and the dashboard client in `packages/client`.

## Commands

- Use the Bun version in `.bun-version` for core and Node.js 26 for pnpm and Vite+. Install and check with `pnpm install` and `pnpm check`.
- Run `pnpm build` to build the dashboard and package `apps/core/dist/blob-1` for the current OS and architecture. The executable includes the full Bun CLI, the dashboard, the SQL schema, and the built-in skills and extension protocol. In agent shell commands, use `BUN_BE_BUN=1 "$BLOB_EXECUTABLE"` for Bun. Keep this variable scoped to the command.
- Releases archive only `blob-1` at the root of the platform tarball.
- Run the core with `pnpm core serve`. Use an isolated `--data-dir` and `--skills-dir` for development checks.
- Run the web development server with `pnpm dev`.

## Core conventions

- Use Effect services, BunPlatform, Effect SQL, Effect AI, and Schema. Only use code comments for required directives and `SAFETY:` justifications of non-const type assertions.
- Preserve UTF-8 byte accounting in chat memory and UTF-16 token estimates in task checkpoints.

## Web conventions

- Render built-in and OpenUI surfaces from chat. Keep OpenUI content in web_surfaces and out of agent memory.

- Keep dashboard payloads and RPCs together in the feature files under `packages/contracts/src`. Compose the request registry in `protocol.ts` and bind handlers with `rpc` in the core.
- Routes in `apps/web/src/routes` stay thin; features live in `apps/web/src/features/<feature>` with `<name>Machine.ts` (React-free effect-machine) and `<name>State.ts`.
- Components are named functions with a named props interface. No native `title` tooltips; use `Tooltip`.
