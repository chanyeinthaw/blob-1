# AGENTS.md

Bun + Effect. The agent lives in `apps/core`, its web UI in `apps/web`, shared schemas in `packages/plugin-protocol` and `packages/contracts`, and plugins in `packages/plugin-template` and `plugins/*`.

## Commands

- `pnpm -r typecheck`, `pnpm lint`, `pnpm fmt`, `pnpm knip`
- `bun apps/core/src/main.ts serve|rekey|restore|import`
- `pnpm build` builds the single binary to `dist/blob-1`
- `bun scripts/sync-plugins.ts` after changing `packages/plugin-template`

## Rules

- Use Effect primitives (sql, http, rpc, cli, process, FileSystem, Path, Clock, Random) over Bun or Node APIs.
- No code comments; directives and `SAFETY:` before a type assertion are the exceptions. `.d.ts` files may document APIs.
- Infer return types. Use `Effect.fn` for named effectful functions. Service keys are deterministic, like `@blob-1/core/loops/ChatLoop`.
- In plugins, `src/agent/**`, `src/run.ts` and `scripts/sync-protocol.ts` are generated from `packages/plugin-template`.
- Do not create test files without approval.
