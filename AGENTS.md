# AGENTS.md

`apps/server` is the `blob-1` program, written in [Blood](https://blood-lang.org). It wires together the domain packages in `packages/*`. `native` is the one Rust library that links into the binary. The dashboard (`apps/web`) is TypeScript and uses `packages/contracts` and `packages/client`. `apps/desktop` is the Mac app, written in Blood, that draws the dashboard itself. It also holds the whole server, so its one program can run Blob-1 on that Mac. `apps/ios` is the iPhone app, in SwiftUI; the installed web app gets its notifications and opens them there.

## Commands

- `pnpm build` builds the dashboard, the Rust library and `apps/server/bin/blob-1`. Set `BLOB_1_VERSION` for a release.
- `scripts/blood.sh check` checks all Blood code, and `scripts/blood.sh test --release packages/<name>` runs a package's tests. `scripts/lint.sh` lints it and has to stay clean, because releases run it. `scripts/setup.sh` installs the pinned compiler into `.toolchain`, with the source of psychoscript, which `scripts/psychoscript.patch` changes.
- `scripts/sim.sh` plays random moves against the real packages and checks rules after each. `SIM_NAME`, `SIM_RUNS` and `SIM_STEPS` choose what runs, and a failure prints the `SIM_SEED` command that replays it. Releases run it too.
- `scripts/native-app.sh` builds the native app in `apps/desktop`, and `scripts/native-app.sh shot out.png` draws its window with no display. On macOS it also wraps the program in `apps/desktop/bin/Blob-1.app`, which alerts need; releases attach it zipped. It has its own staged workspace, with a copy of the server in it, so `check` and `lint` here skip the app. `BLOB_1_PROFILE=dev` makes "Blob-1 Dev", which shares nothing with the real app. `apps/desktop/blood-ui.patch` holds our changes to Blood's UI package. `BLOB_1_SCRIPT` clicks and types for checks (see `apps/desktop/app/src/drive.blood`).
- `scripts/ios-app.sh` builds the iPhone app on a Mac with Xcode, as an unsigned `apps/ios/bin/Blob-1.ipa` for sideloading, and `scripts/ios-app.sh sim` builds it for the simulator. There is no Xcode project. `blob1://` links open its pages by the web app's paths (`apps/web/src/lib/iphoneApp.ts` sends them).
- `scripts/native.sh` rebuilds the Rust library. Run it after changing `native`, a prompt, `codemode.js`, `schema.sql`, `tools.json`, `features.json`, `page.js` or the dashboard, because the library embeds them. Lint with `cargo clippy --release` in `native`.
- `scripts/blood.sh pkg lock` updates `package.lock` after a `package.blood` changes.
- `.github/workflows/release.yml` publishes the Linux build first and adds the Mac files when a Mac machine is free. The Mac files are the server and the app.
- `film/render.sh` renders `film/blob-1.mp4`, the film about Blob-1, from `film/blob1.blood` with a pinned Bloodshot. It is outside `marketing`, because a push there deploys the website. Its messages are made up, too.
- `pnpm check` formats, lints and typechecks the TypeScript. `pnpm dev` runs the dashboard with hot reload.
- Run the server with an isolated `--data-dir` and `--skills-dir` for development checks.
- The tag `typescript-final` holds the last TypeScript server and the scripts that compared both versions.

## Blood

- `.agents/skills/blood` is Blood's own skill for the pinned compiler, copied from `skills/blood` in `anomalyco/blood`. Copy it again when the compiler changes.
- `docs/blood-workarounds.md` lists code we carry because of Blood bugs. When the compiler changes, check each entry and switch back to Blood's own call where it is fixed.
- `packages/harness` holds two agents. The memory harness (`memory.blood`, `memory.txt`) is the one conversation with the owner and works from long-term memory. The task harness (`tasks.blood`, `sessions.blood`, `task.txt`) runs background tasks on a transcript. With "Code mode for tasks" on, tasks run in `task_codemode.blood` instead, where the model writes JavaScript that `codemode.blood` runs on psychoscript; `prompts/codemode.js` is what programs find around them. Keep the two harnesses apart: a change to code mode must not change tasks for those who have it off. Stored values and API names still say `chat`.
- Sources are in `packages/<name>/src/*.blood`, one namespace per package, with `package.blood` listing dependencies and capabilities.
- Functions name the services they need. Wire concrete layers in `apps/server/src/main.blood`. Tests and tools provide their own.
- Each forked task opens the database for itself with `native.Sqlite(path, false)`. Rust shares one connection per path.
- Rust does SQLite, crypto, outgoing HTTPS and WebSockets, web push and embedded files. Everything else is Blood. `packages/native` holds both sides' services.
- A call into Rust holds a thread, so anything that waits is a job in `native/src/job.rs`, which Blood waits for without a thread.
- `Server.run` owns every connection in one task. Callers take requests with `Server.next` and answer by id. `Rpc.tend` must run a few times a second for local MCP servers.
- The Mac app runs its own server by starting itself with `local` (`apps/server/src/local.blood`), which answers in JSON and has launchd run the same program with `serve`. The screens are in `apps/desktop/app/src/local.blood`. `BLOB_1_LOCAL` names a stand-in for checks without a Mac.
- `command` holds back `SIGINT` and `SIGTERM` for `serve`, `launcher` and `update`, which wait for them with `std.sys.Signals`.
- `std.sys.Fs.stat` does not follow links. Use `resolve` first when a link is fine.
- When an error is dropped on purpose, use `?? value` or name the error, such as `catch { std.NotFound { .. } => return }`. Anything else is logged or passed on.
- Integer overflow and out-of-range indexes end the program. Check sizes that come from outside.
- Replies have one type each, in the package that makes them or in `apps/server/src/replies.blood`. The Mac app decodes those same types (`read`), so give no field a default to be lenient. An app and a server with another `PROTOCOL` do not work together but ask for an update: raise it when a call or reply changes for those already out there. `/api/session`, signing in and `updates.*` have to keep working across it.
- Keep SQL and row types in `packages/db`, model calls in `packages/llm`, and memory in `packages/memory`.
- What messengers saw that nobody sent to the agent goes to one inbox (`packages/db/src/inbox.blood`, `packages/automation/src/inbox.blood`), whichever messenger it came from. It is summarized per channel, shown to the owner as Catch Up (`catchup.*`), and kept for 180 days. A batch that woke the agent is linked to the notification that followed, so the owner is not told twice. `packages/attention` decides who gets every message (`attention.receive`): the agent, the owner or nobody. It knows no messenger; each hands over messages in one shape, `Arrival`, and answers `attention.Sources`. What holds for all of them, such as the wait times and what the owner calls important, is in its `Settings`, and how a server or workspace is watched is that messenger's own setting.
- `packages/slack` has one app per workspace, each a messenger of its own (`slack:T0123`). Events come over a socket, or by webhook at `/e/slack`, whose signature says which workspace sent it, when Slack can reach the server. The mode is part of the app, so it is chosen when the workspace is added. `BLOB_1_SLACK_API` names a stand-in for checks.
- Each ChatGPT account is a provider, `chatgpt`, `chatgpt-2` and so on (`packages/llm/src/chatgpt.blood`), by OpenAI's sign-in for open-source apps. Show a provider by the `name` and `account` the server sends, not by its id. The browser only comes back to `127.0.0.1` on the owner's computer: the Mac app listens there (`native/src/callback.rs`), and on the web the owner pastes the address. OpenAI takes each refresh token once, so one caller renews it while the others wait. `BLOB_1_CHATGPT_AUTH` and `BLOB_1_CHATGPT_API` name stand-ins for checks.
- A provider that has reached a limit is left alone by background work until the limit ends (`Language.Live`), and the owner is told once. The words by which providers say so are in `trouble.blood`.
- `packages/browser` runs Chrome's headless shell on the server for tasks, always with its sandbox. The owner works in a page over `/api/browser/view` (`view.blood`, and `page.js` inside the page). Only the Mac app imports sign-ins (`native/src/cookies.rs`), and the agent never sees cookies or creates profiles.
- `packages/machines` lets tasks and jobs work on other computers. One joins with a one-time code (`blob-1 connect`), then keeps a socket open to `/api/machines/link` and does what `environment.Environment` asks: `remote.blood` is the server's side, `runner.blood` the machine's. A task gets its machine when it is spawned, and `machines.On` then takes the place of `Environment.Local`, so tools do not know where they run. Anything in a task that touches files or commands has to go through `Environment`, not `std.sys.Fs`. Raise `PROTOCOL` in `wire.blood` when an order or a reply changes; `welcome` has to keep working across it, because it is how a machine learns which version to install. A result that a broken connection lost is reported as unknown and never retried.
- `packages/files` holds every file of the owner's: what they send (`you`), chat images among it, and what the agent sends or publishes (`agent`). A file is `DATA/files/<id>/<name>` and never changes, and one with the same name and content is stored once. Messages, the inbox and public links (`packages/share`) only point to files, by id. Secret links are apart. Files arrive in pieces at `/api/files`, up to 1 GB. The utility model describes new ones (`reading.blood`) unless "Read my files" is off. It writes in the language the owner mostly writes in, not the file's, and `files.describe` does it again when asked.
- A file opens as a preview on every platform, and only its arrow downloads it: `FilePreview.ts` on the web, `preview.blood` in the Mac app and `FileView.swift` on the iPhone. An HTML file runs its scripts but is sealed: it has no address, no storage and no way to the API, and its links open in the browser. Keep that when changing how it is shown. Which kinds show, and the icon and colour of each, are in one table per platform (`fileLook.ts`, `file_look` in `attach.blood`, `fileLook` in `FileView.swift`) that have to match.
- The Mac app shows pages and PDFs in a web view under its own drawing, which `blood-ui.patch` adds. What has to lie over the page is drawn as an overlay (`ui.Style { overlay: true }`).
- Backups leave files out, and the pictures in task transcripts (`drop_pictures`). `packages/backup/src/copies.blood` copies each to the backup storage, encrypted, and fetches back one that is missing here. Only deleting a file deletes its copy. "Back up files" turns off copying new ones, and the copies there are stay.
- Without a main model the apps show only the setup (`setup.blood`, `features/setup`), and phones say to finish it on a computer.
- A task's prompt starts with all that the agent remembers, which only running tasks have (`task_views`). It is written anew when an ended task goes on. Stored for every task, it was most of the database.
- The server says which topic changed (`topic_of`, `Changes.publish`), and each app fetches only what it shows of it: `reactivityKeys` on the web, `page_changed` in the Mac app and `server.revision("chat")` on the iPhone. `usage` changes with every model call, so nothing large may follow it.
- Built-in features (`discord`, `slack`, `webhooks`, `share`, `machine`) plug in through `harness.Features` and `messenger.Peers` in `apps/server/src/features.blood`. Their tools are described in `apps/server/features.json`.
- Each simulation is a folder in `packages/simulation/src`: `world` works out what should happen without calling the code under test, `moves` chooses, `rules` checks and `game` plays. Shared fakes and faults are in `fakes.blood`. Plant a bug to see a new rule fail before trusting it.
- Preserve UTF-8 byte accounting in chat memory and UTF-16 token estimates in task checkpoints.

## Interface

- What loads shows a skeleton, never "Loading…" or nothing. What is empty has an icon, a few words and its first action.
- Pictures in `marketing` hold made-up data. Never use real names or projects in them.

## Web conventions

- Keep dashboard payloads and calls together in the feature files under `packages/contracts/src`, compose them in `protocol.ts`, and answer them in `apps/server/src/calls.blood`.
- Features live in `apps/web/src/features/<feature>`. Queries are in `apps/web/src/lib/queries.ts`, and commands register in `main.ts`.
- No native `title` tooltips; use `Tooltip`.
