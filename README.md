# Blob-1

A self-hosted personal agent. One `blob-1` executable runs the agent, a web dashboard, and built-in Discord, webhooks and file sharing.

The server is written in [Blood](https://blood-lang.org), with one Rust library for SQLite, crypto, networking, processes and images. The dashboard and desktop app are TypeScript.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh
```

The installer puts the release in `~/.blob-1` and links `blob-1` into `~/.local/bin`. Set `BLOB_1_CHANNEL=stable` for the stable channel. See [scripts/install.sh](scripts/install.sh) for all options.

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

To connect Discord, save the bot's token as the secret `DISCORD_BOT_TOKEN` and open Settings → Discord.

## Develop

Requirements: Rust (see `native/rust-toolchain.toml`), Node.js 26 and pnpm. The Blood compiler installs itself into `.toolchain`.

```sh
pnpm install
pnpm check                 # format, lint and typecheck the dashboard and desktop app
pnpm build                 # build apps/server/bin/blob-1 for this platform
pnpm server --data-dir /tmp/blob-1-dev --skills-dir /tmp/blob-1-skills serve
pnpm dev                   # web dashboard with hot reload
```

`docker compose up -d --build` runs a development instance on `127.0.0.1:7888`.

## Layout

| Path | Contents |
| --- | --- |
| `apps/server` | Command line, HTTP and dashboard calls, service wiring |
| `apps/web`, `apps/desktop` | Dashboard and desktop app |
| `packages/*` | One Blood package per domain, plus `contracts` and `client` for the dashboard |
| `native` | The Rust library that links into the binary |

## License

[MIT](LICENSE)
