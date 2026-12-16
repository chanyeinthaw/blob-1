# Blob-1

A self-hosted personal agent. One `blob-1` executable runs the agent, a web dashboard with chat and workspace tabs, and extensions such as Discord, a browser and webhooks.

Built with Bun, TypeScript and Effect.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh
```

The installer puts the release in `~/.blob-1` and links `blob-1` into `~/.local/bin`. Set `BLOB_1_CHANNEL=stable` for the stable channel, or `BLOB_1_INSTALL_BROWSER=1` to also install the browser companion. See [scripts/install.sh](scripts/install.sh) for all options.

## Run

```sh
blob-1 serve --web 127.0.0.1:7878
```

Open the address in a browser, set the encryption key and password, then add a model provider.

| Command | Purpose |
| --- | --- |
| `blob-1 serve` | Run the agent and dashboard |
| `blob-1 service install` | Run as a background service |
| `blob-1 update [version]` | Switch to another release |
| `blob-1 backup [file]` | Write an encrypted backup |
| `blob-1 restore <file>` | Restore a backup |
| `blob-1 rekey` | Change the encryption key |

Data lives in `$XDG_DATA_HOME/blob-1` (default `~/.local/share/blob-1`). Override it with `--data-dir`. Logs are written to `<data-dir>/logs`.

## Develop

Requirements: Bun (see `.bun-version`), Node.js 26 and pnpm.

```sh
pnpm install
pnpm check                 # format, lint and typecheck
pnpm server serve --data-dir /tmp/blob-1-dev --skills-dir /tmp/blob-1-skills
pnpm dev                   # web dashboard with hot reload
pnpm build                 # package apps/server/dist/blob-1 for this platform
```

`docker compose up -d --build` runs a development instance on `127.0.0.1:7888`.

## Layout

| Path | Contents |
| --- | --- |
| `apps/server` | CLI, HTTP and RPC server, service wiring |
| `apps/web` | React dashboard: chat, workspace tabs, Mini Apps |
| `packages/*` | Domain packages: harness, llm, memory, storage, extensions, messenger and others |
| `extensions/*` | Built-in extensions: Discord, browser, share, webhooks |
| `companions/browser` | Browser companion |
| `examples/reference-extension` | Minimal extension example |

## Extensions

Extensions connect over WebSocket or run as worker threads. They can register tools, functions, system prompt sections, Mini App UIs and messengers. See [docs/extension-protocol.md](docs/extension-protocol.md).

## License

[MIT](LICENSE)
