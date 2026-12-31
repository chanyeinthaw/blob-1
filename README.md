# Blob-1

A self-hosted personal agent. One `blob-1` executable runs the agent, a web dashboard, and built-in Discord, webhooks and a place for your files.

The server is written in [Blood](https://blood-lang.org), with one Rust library for SQLite, crypto and outgoing connections. The dashboard is TypeScript.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh
```

The installer puts the newest stable release in `~/.blob-1` and links `blob-1` into `~/.local/bin`. For every build instead, or for one version:

```sh
curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh -s -- --channel latest
curl -fsSL https://raw.githubusercontent.com/chanyeinthaw/blob-1/main/scripts/install.sh | sh -s -- 0.1.0
```

See [scripts/install.sh](scripts/install.sh) for all options.

## Mac app

Releases carry Blob-1 (`Blob-1-<version>-arm64.zip`), a native app written in Blood, for Apple silicon. It is not signed by Apple. After unzipping it into `/Applications`, allow it once:

```sh
xattr -dr com.apple.quarantine "/Applications/Blob-1.app"
```

On first launch it connects to a server elsewhere, or runs one on the Mac itself. That one goes on in the menu bar when the window is closed.

## Run

```sh
blob-1 serve --web 127.0.0.1:7878
```

Open the address in a browser, set the encryption key and password, then add a model provider.

| Command | Purpose |
| --- | --- |
| `blob-1 serve` | Run the agent and dashboard |
| `blob-1 service install` | Run as a background service |
| `blob-1 update [version]` | Update, or switch to a version. `--channel latest` or `stable` changes the channel |
| `blob-1 connect <url> --code <code>` | Let the agent of a Blob-1 elsewhere work on this computer. The app gives the whole command under Devices |
| `blob-1 disconnect` | End that |
| `blob-1 backup [file]` | Write an encrypted backup |
| `blob-1 restore <file>` | Restore a backup |
| `blob-1 rekey` | Change the encryption key |

Data lives in `$XDG_DATA_HOME/blob-1` (default `~/.local/share/blob-1`). Override it with `--data-dir`. Logs are written to `<data-dir>/logs`.

To connect Discord, paste the bot's token in Settings → Discord.

## Usage data

While "Share anonymous usage data" is on, the server sends one report a day to PostHog in the US. The first setup asks, and Settings → General changes it. A server set up before this existed sends nothing until it is turned on there. `BLOB_1_TELEMETRY=off` in the server's environment turns it off for good.

| Sent | Example |
| --- | --- |
| A random id, made at setup | `4f1c…` |
| Version, system and days since setup | `0.2.0`, `linux`, `12` |
| Whether a main model is chosen | `true` |
| Kinds of apps that connected | `web`, `pwa`, `mac`, `iphone` |
| Which of these are connected | Discord, Slack, webhooks, MCP, devices, backups |
| Kinds of providers | `openai`, or `other` for one it does not know |
| Counts of the last day, rounded down to 1, 2 or 5 and zeros | messages in the apps, model calls, tasks, background commands |
| Counts of what there is, rounded the same way | schedules, files |
| Failed model calls | how many, and kinds such as `openai rate_limit` |

It never has messages, names, addresses, file names, accounts or error texts. The code is in [telemetry.blood](apps/server/src/telemetry.blood).

## Develop

Requirements: Rust (see `native/rust-toolchain.toml`), Node.js 26 and pnpm. The Blood compiler installs itself into `.toolchain`.

```sh
pnpm install
pnpm check                 # format, lint and typecheck the dashboard
pnpm build                 # build apps/server/bin/blob-1 for this platform
pnpm server --data-dir /tmp/blob-1-dev --skills-dir /tmp/blob-1-skills serve
pnpm dev                   # web dashboard with hot reload
```

`docker compose up -d --build` runs a development instance on `127.0.0.1:7888`.

## Layout

| Path | Contents |
| --- | --- |
| `apps/server` | Command line, HTTP and dashboard calls, service wiring |
| `apps/web` | Dashboard |
| `apps/desktop` | Mac app, built by `scripts/native-app.sh` |
| `packages/*` | One Blood package per domain, plus `contracts` and `client` for the dashboard |
| `native` | The Rust library that links into the binary |

## License

[MIT](LICENSE)
